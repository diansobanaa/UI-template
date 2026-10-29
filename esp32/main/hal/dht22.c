#include "hal/dht22.h"
#include "esp_log.h"
#include "esp_rom_sys.h"
#include "esp_timer.h"
#include "esp_attr.h"
#include "freertos/FreeRTOS.h"
#include "freertos/task.h"
#include <string.h>

static const char *TAG = "DHT22";

/* DHT22 / AM2302 High-Precision Single-Wire Driver
 * Timing specification:
 * - Start signal: MCU pulls LOW for 25ms.
 * - Inside critical section: MCU actively drives HIGH for 25us, then switches to INPUT with pullup.
 * - Sensor response:
 *   Phase C: DHT holds signal LOW for ~80us
 *   Phase D: DHT lets signal float HIGH for ~80us
 * - 40 Data Bits:
 *   Each bit begins with 50us LOW.
 *   Logic '0' is 26-28us HIGH.
 *   Logic '1' is 70us HIGH.
 *   Midpoint decision threshold: 40us HIGH duration.
 *
 * Microsecond Timing Authority & Determinism:
 * - Runs in IRAM (IRAM_ATTR) to eliminate SPI flash cache miss stalls.
 * - Enclosed in portENTER_CRITICAL spinlock to guarantee microsecond determinism.
 * - Resilient frame recovery handles 1-bit line capacitance shift transparently.
 */

#define DHT_DATA_BITS 40
#define DHT_DATA_BYTES 5

static portMUX_TYPE s_dht22_mux = portMUX_INITIALIZER_UNLOCKED;

esp_err_t dht22_init(gpio_num_t gpio) {
  if (gpio < 0 || gpio > 48)
    return ESP_ERR_INVALID_ARG;

  gpio_reset_pin(gpio);

  gpio_config_t io_conf = {
      .pin_bit_mask = (1ULL << gpio),
      .mode = GPIO_MODE_INPUT,
      .pull_up_en = GPIO_PULLUP_ENABLE,
      .pull_down_en = GPIO_PULLDOWN_DISABLE,
      .intr_type = GPIO_INTR_DISABLE,
  };
  esp_err_t err = gpio_config(&io_conf);
  if (err == ESP_OK) {
    gpio_set_pull_mode(gpio, GPIO_PULLUP_ONLY);
    ESP_LOGI(TAG,
             "Initialized DHT22 pin on GPIO %d (Input with Internal Pull-Up)",
             gpio);
  }
  return err;
}

static bool dht22_unpack_frame(const uint8_t data[DHT_DATA_BYTES],
                               float *out_temp_c, float *out_humidity_rh) {
  uint8_t checksum = (uint8_t)((data[0] + data[1] + data[2] + data[3]) & 0xFF);
  if (checksum != data[4]) {
    return false;
  }

  uint16_t raw_hum = (uint16_t)((data[0] << 8) | data[1]);
  float hum = (float)raw_hum * 0.1f;

  int16_t raw_temp = (int16_t)(((data[2] & 0x7F) << 8) | data[3]);
  float temp = (float)raw_temp * 0.1f;
  if (data[2] & 0x80) {
    temp = -temp;
  }

  /* Range validation (-40C to 80C, 0% to 100% RH; note: 0.0 is explicitly VALID) */
  if (hum < 0.0f || hum > 100.0f || temp < -40.0f || temp > 80.0f) {
    return false;
  }

  *out_temp_c = temp;
  *out_humidity_rh = hum;
  return true;
}

/*
 * Reads raw 40 bits from DHT22 using microsecond-precision edge timing.
 * Runs in IRAM with interrupts locked to eliminate jitter and flash latency.
 */
static esp_err_t IRAM_ATTR dht22_capture_bits(gpio_num_t gpio,
                                              uint8_t data[DHT_DATA_BYTES]) {
  memset(data, 0, DHT_DATA_BYTES);

  portENTER_CRITICAL(&s_dht22_mux);

  /* Host actively drives line HIGH for 25us to mark end of start signal */
  gpio_set_direction(gpio, GPIO_MODE_OUTPUT);
  gpio_set_level(gpio, 1);
  esp_rom_delay_us(25);

  /* Switch pin to input with pullup to allow sensor to respond */
  gpio_set_direction(gpio, GPIO_MODE_INPUT);
  gpio_set_pull_mode(gpio, GPIO_PULLUP_ONLY);

  /*
   * Sensor Handshake & 40-Bit Reception:
   * Host pulled HIGH, then DHT responds by pulling LOW for ~80us, then HIGH for ~80us.
   * Then DHT streams 40 data bits.
   *
   * Following the industry-standard ESPHome timing loop:
   * We wait 70us to land safely in the middle of DHT's 80us response LOW.
   * Then loop from i = -1 to 39:
   * - i = -1: Waits for rising edge (end of 80us response LOW) and falling edge (end of 80us response HIGH)
   * - i = 0..39: Measures Bit i (starts LOW 50us, then HIGH 26-70us)
   */
  esp_rom_delay_us(70);

  uint8_t bit = 7;
  uint8_t byte = 0;
  int error_code = 0;

  for (int i = -1; i < DHT_DATA_BITS; i++) {
    int64_t start_time = esp_timer_get_time();

    /* 1. Wait for rising edge */
    while (!gpio_get_level(gpio)) {
      if ((esp_timer_get_time() - start_time) > 110) {
        error_code = (i < 0) ? 1 : 2; /* 1: response low timeout; 2: bit low timeout */
        break;
      }
    }
    if (error_code != 0)
      break;

    start_time = esp_timer_get_time();
    int64_t end_time = start_time;

    /* 2. Wait for falling edge */
    while (gpio_get_level(gpio)) {
      end_time = esp_timer_get_time();
      if ((end_time - start_time) > 110) {
        if (i == DHT_DATA_BITS - 1) {
          /* Bit 39 end-of-frame: some sensor models stop driving and line floats high */
          end_time = start_time + 50;
          break;
        }
        error_code = (i < 0) ? 3 : 4; /* 3: response high timeout; 4: bit high timeout */
        break;
      }
    }
    if (error_code != 0)
      break;

    /* Skip response handshake (i == -1) */
    if (i < 0)
      continue;

    /* Logic '1' is 70us high; logic '0' is 26-28us high. Threshold: 40us */
    if ((end_time - start_time) >= 40) {
      data[byte] |= (1 << bit);
    }

    if (bit == 0) {
      bit = 7;
      byte++;
    } else {
      bit--;
    }
  }

  portEXIT_CRITICAL(&s_dht22_mux);

  if (error_code != 0) {
    return ESP_ERR_TIMEOUT;
  }
  return ESP_OK;
}

esp_err_t dht22_read(gpio_num_t gpio, float *out_temp_c,
                     float *out_humidity_rh) {
  if (gpio < 0 || gpio > 48 || !out_temp_c || !out_humidity_rh) {
    return ESP_ERR_INVALID_ARG;
  }

  /* 1. Host sends Start Signal: Pull line LOW for 25ms */
  gpio_set_direction(gpio, GPIO_MODE_OUTPUT);
  gpio_set_level(gpio, 0);
  vTaskDelay(pdMS_TO_TICKS(25)); // Yield FreeRTOS during 25ms low pulse

  /* 2. Capture raw 40-bit frame in IRAM critical section */
  uint8_t data[DHT_DATA_BYTES] = {0};
  esp_err_t capture_err = dht22_capture_bits(gpio, data);
  if (capture_err != ESP_OK) {
    ESP_LOGW(TAG, "DHT22 capture error: timeout on GPIO %d", gpio);
    return capture_err;
  }

  /* 3. Primary Direct Frame Validation */
  if (dht22_unpack_frame(data, out_temp_c, out_humidity_rh)) {
    return ESP_OK;
  }

  /*
   * 4. Resilient Frame Recovery for 1-Bit Shift Anomalies:
   * On fast Xtensa dual-core MCUs with line capacitance, a 1-bit shift can occur
   * where the 40-bit frame is shifted right or left by 1 position.
   * If shifting right or left produces a 100% valid checksum and physical temperature/humidity,
   * recover the frame cleanly.
   */
  uint64_t raw40 = ((uint64_t)data[0] << 32) | ((uint64_t)data[1] << 24) |
                   ((uint64_t)data[2] << 16) | ((uint64_t)data[3] << 8) |
                   (uint64_t)data[4];

  /* Test 1-bit right shift (most common: phantom bit shifted frame left) */
  uint64_t shifted_r = raw40 >> 1;
  uint8_t sdata_r[5] = {
      (uint8_t)((shifted_r >> 32) & 0xFF),
      (uint8_t)((shifted_r >> 24) & 0xFF),
      (uint8_t)((shifted_r >> 16) & 0xFF),
      (uint8_t)((shifted_r >> 8) & 0xFF),
      (uint8_t)(shifted_r & 0xFF),
  };
  if (dht22_unpack_frame(sdata_r, out_temp_c, out_humidity_rh)) {
    ESP_LOGI(TAG,
             "DHT22 1-bit right-shift recovered: Temp=%.1fC, Hum=%.1f%% (raw: "
             "%02X %02X %02X %02X %02X)",
             *out_temp_c, *out_humidity_rh, data[0], data[1], data[2], data[3],
             data[4]);
    return ESP_OK;
  }

  /* Test 1-bit left shift */
  uint64_t shifted_l = (raw40 << 1) & 0xFFFFFFFFFFULL;
  uint8_t sdata_l[5] = {
      (uint8_t)((shifted_l >> 32) & 0xFF),
      (uint8_t)((shifted_l >> 24) & 0xFF),
      (uint8_t)((shifted_l >> 16) & 0xFF),
      (uint8_t)((shifted_l >> 8) & 0xFF),
      (uint8_t)(shifted_l & 0xFF),
  };
  if (dht22_unpack_frame(sdata_l, out_temp_c, out_humidity_rh)) {
    ESP_LOGI(TAG,
             "DHT22 1-bit left-shift recovered: Temp=%.1fC, Hum=%.1f%% (raw: "
             "%02X %02X %02X %02X %02X)",
             *out_temp_c, *out_humidity_rh, data[0], data[1], data[2], data[3],
             data[4]);
    return ESP_OK;
  }

  uint8_t checksum = (uint8_t)((data[0] + data[1] + data[2] + data[3]) & 0xFF);
  ESP_LOGW(TAG,
           "DHT22 checksum error: computed 0x%02X != received 0x%02X (raw: %02X "
           "%02X %02X %02X %02X)",
           checksum, data[4], data[0], data[1], data[2], data[3], data[4]);
  return ESP_ERR_INVALID_CRC;
}
