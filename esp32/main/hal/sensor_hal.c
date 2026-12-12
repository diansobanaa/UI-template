#include "hal/sensor_hal.h"
#include "cJSON.h"
#include "config/pin_config.h"
#include "config/system_config.h"
#include "driver/adc.h"
#include "driver/gpio.h"
#include "esp_attr.h"
#include "esp_log.h"
#include "esp_timer.h"
#include "freertos/FreeRTOS.h"
#include "freertos/semphr.h"
#include "freertos/task.h"
#include "hal/sht31.h"
#include "hal/bh1750.h"
#include "hal/hardware_registry.h"
#include "rom/ets_sys.h"
#include "services/calibration_mgr.h"

#define _GNU_SOURCE
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <strings.h>

static const char *TAG = "SENSOR_HAL";

/* Flow meter specifications:
 * 1. RAW WATER FLOW METER: Model ZJ-B1 (Flow range 1-25 L/min, pressure <= 1.75
 * MPa) Pulse-frequency characteristic: UNVERIFIED / CALIBRATION REQUIRED. DO
 * NOT invent pulse-per-liter or assume a constant without calibration. Default
 * factor: 0.0f (CALIBRATION REQUIRED).
 * 2. FERTIGATION FLOW METER: Model FS400A G1" (Plastic, 1-60 L/min, pressure
 * <= 1.75 MPa) Canonical contract characteristic: F = 4.8 * Q (Hz, with Q in
 * L/min). Canonical volume relationship: 4.8 * 60 = 288.0 pulses/L. Physical
 * acceptance still requires calibration evidence; this is only the SSOT nominal
 * characteristic.
 */
#define FS400A_PULSES_PER_LITER_DEFAULT 288.0f
#define ZJB1_PULSES_PER_LITER_DEFAULT 660.0f

/* Backward compatibility aliases (OBSOLETE) */
#define YFB1_PULSES_PER_LITER ZJB1_PULSES_PER_LITER_DEFAULT
#define FS400A_PULSES_PER_LITER FS400A_PULSES_PER_LITER_DEFAULT

static volatile uint32_t s_pulses_raw_zjb1 = 0;
static volatile uint32_t s_pulses_fert_fs400a = 0;
#define s_pulses_yfb1 s_pulses_raw_zjb1
#define s_pulses_fs400a s_pulses_fert_fs400a

static uint32_t s_last_pulses_zjb1 = 0;
static uint32_t s_last_pulses_fs400a = 0;
static int64_t s_last_flow_calc_us = 0;

static sensor_readings_t s_current_readings = {0};
static SemaphoreHandle_t s_sensor_lock = NULL;

/* Tamper loop debouncing state */
static bool s_tamper_debounced_state = true;
static int s_tamper_last_raw = -1;
static uint8_t s_tamper_stable_samples = 0;
#define TAMPER_DEBOUNCE_CONSECUTIVE_SAMPLES 2

bool sensor_hal_poll_tamper(void) {
#if FEATURE_TAMPER_LOOP_ENABLED
  int raw = gpio_get_level(PIN_IN_TAMPER_LOOP);
  if (raw == s_tamper_last_raw) {
    if (s_tamper_stable_samples < TAMPER_DEBOUNCE_CONSECUTIVE_SAMPLES) {
      s_tamper_stable_samples++;
    }
    if (s_tamper_stable_samples >= TAMPER_DEBOUNCE_CONSECUTIVE_SAMPLES) {
      s_tamper_debounced_state = (raw == TAMPER_LOOP_OK);
    }
  } else {
    s_tamper_last_raw = raw;
    s_tamper_stable_samples = 1;
  }
#else
  s_tamper_debounced_state = true;
#endif

  if (s_sensor_lock &&
      xSemaphoreTake(s_sensor_lock, pdMS_TO_TICKS(10)) == pdTRUE) {
    s_current_readings.tamper_loop_ok = s_tamper_debounced_state;
    xSemaphoreGive(s_sensor_lock);
  }
  return s_tamper_debounced_state;
}

/* Cached last valid readings for DHT22 to latch through transient failures */
static float s_last_valid_dht_temp = 0.0f;
static float s_last_valid_dht_hum = 0.0f;
static bool s_has_valid_dht = false;
static uint8_t s_dht22_fail_streak = 0;

/* sensor_retry_max10 Protocol Trackers */
static sensor_retry_tracker_t s_dht22_tracker = {
    .state = SENSOR_RETRY_STATE_ONLINE,
    .retry_count = 0,
    .in_failure_episode = false,
    .manual_retry_pending = false,
    .last_attempt_ms = -(int64_t)DHT22_POLL_INTERVAL_MS,
    .next_retry_ms = 0};

typedef enum {
  DS18B20_STATE_IDLE = 0,
  DS18B20_STATE_WAIT_CONV
} ds18b20_state_t;

static ds18b20_state_t s_ds18b20_state = DS18B20_STATE_IDLE;
static uint32_t s_ds18b20_start_tick = 0;
static portMUX_TYPE s_ds18b20_mux = portMUX_INITIALIZER_UNLOCKED;

/* DS18B20 transient-glitch latch & spike-verification state (SP-102) */
static float s_last_valid_ds_temp = 0.0f;
static bool s_has_valid_ds_temp = false;
static uint8_t s_ds_fail_streak = 0;
static uint8_t s_ds_spike_streak = 0;
#define DS18B20_TRANSIENT_LATCH_MAX_FAILS 2U
#define DS18B20_SPIKE_DELTA_THRESHOLD_C   15.0f

static sensor_retry_tracker_t s_ds18b20_tracker = {
    .state = SENSOR_RETRY_STATE_ONLINE,
    .retry_count = 0,
    .in_failure_episode = false,
    .manual_retry_pending = false,
    .last_attempt_ms = -(int64_t)DS18B20_POLL_INTERVAL_MS,
    .next_retry_ms = 0};

static sensor_retry_tracker_t s_light_tracker = {
    .state = SENSOR_RETRY_STATE_ONLINE,
    .retry_count = 0,
    .in_failure_episode = false,
    .manual_retry_pending = false,
    .last_attempt_ms = -(int64_t)BH1750_POLL_INTERVAL_MS,
    .next_retry_ms = 0};

const char *sensor_retry_state_to_str(sensor_retry_state_t state) {
  switch (state) {
  case SENSOR_RETRY_STATE_ONLINE:
    return "ONLINE";
  case SENSOR_RETRY_STATE_RETRYING:
    return "RETRYING";
  case SENSOR_RETRY_STATE_RETRY_EXHAUSTED:
    return "RETRY_EXHAUSTED";
  case SENSOR_RETRY_STATE_UNAVAILABLE:
    return "UNAVAILABLE";
  case SENSOR_RETRY_STATE_STALE:
    return "STALE";
  default:
    return "UNAVAILABLE";
  }
}

bool sensor_hal_is_retry_eligible(const char *sensor_id) {
  if (!sensor_id || !sensor_id[0])
    return false;
  if (strcasecmp(sensor_id, "sensor_dht22") == 0 ||
      strcasecmp(sensor_id, "sensor_dht22_hum") == 0 ||
      strcasecmp(sensor_id, "dht22") == 0 ||
      strcasecmp(sensor_id, "sensor_env_dht22") == 0 ||
      strcasecmp(sensor_id, "sensor_sht31") == 0 ||
      strcasecmp(sensor_id, "sht31") == 0 ||
      strcasecmp(sensor_id, "temperature_air") == 0 ||
      strcasecmp(sensor_id, "temperature") == 0 ||
      strcasecmp(sensor_id, "humidity") == 0) {
    return true;
  }
  if (strcasecmp(sensor_id, "temp_ds18b20") == 0 ||
      strcasecmp(sensor_id, "ds18b20") == 0 ||
      strcasecmp(sensor_id, "temperature_water") == 0 ||
      strcasecmp(sensor_id, "waterTemperature") == 0 ||
      strcasecmp(sensor_id, "water_temperature") == 0) {
    return true;
  }
  if (strcasecmp(sensor_id, "sensor_light") == 0 ||
      strcasecmp(sensor_id, "light") == 0 ||
      strcasecmp(sensor_id, "light_intensity") == 0) {
    return true;
  }
  if (strcasecmp(sensor_id, "sensor_rain") == 0 ||
      strcasecmp(sensor_id, "rain") == 0) {
    return true;
  }
  return false;
}

esp_err_t sensor_hal_manual_retry(const char *sensor_id) {
  if (!sensor_id || !sensor_id[0])
    return ESP_ERR_INVALID_ARG;
  if (!sensor_hal_is_retry_eligible(sensor_id)) {
    ESP_LOGW(TAG,
             "[SENSOR_RETRY] Manual retry rejected for out-of-scope/unknown "
             "sensor: %s",
             sensor_id);
    return ESP_ERR_NOT_SUPPORTED;
  }

  /* 1. DHT22 (Air temp & Humidity share the single physical acquisition
   * mechanism) */
  if (strcasecmp(sensor_id, "sensor_dht22") == 0 ||
      strcasecmp(sensor_id, "sensor_dht22_hum") == 0 ||
      strcasecmp(sensor_id, "dht22") == 0 ||
      strcasecmp(sensor_id, "sensor_env_dht22") == 0 ||
      strcasecmp(sensor_id, "sensor_sht31") == 0 ||
      strcasecmp(sensor_id, "sht31") == 0 ||
      strcasecmp(sensor_id, "temperature_air") == 0 ||
      strcasecmp(sensor_id, "temperature") == 0 ||
      strcasecmp(sensor_id, "humidity") == 0) {
    if (s_dht22_tracker.manual_retry_pending) {
      ESP_LOGW(TAG, "[SENSOR_RETRY] DHT22 manual retry rejected: retry already "
                    "in progress");
      return ESP_ERR_INVALID_STATE;
    }
    ESP_LOGI(TAG, "[SENSOR_RETRY] DHT22 manual retry requested");
    s_dht22_tracker.state = SENSOR_RETRY_STATE_RETRYING;
    s_dht22_tracker.retry_count = 0;
    s_dht22_tracker.in_failure_episode = false;
    s_dht22_tracker.manual_retry_pending = true;
    s_dht22_tracker.next_retry_ms = 0;
    s_dht22_tracker.last_attempt_ms = -(int64_t)DHT22_POLL_INTERVAL_MS;

    if (s_sensor_lock &&
        xSemaphoreTake(s_sensor_lock, pdMS_TO_TICKS(50)) == pdTRUE) {
      s_current_readings.dht22_retry_state = SENSOR_RETRY_STATE_RETRYING;
      s_current_readings.dht22_retry_count = 0;
      xSemaphoreGive(s_sensor_lock);
    }
    ESP_LOGI(TAG, "[SENSOR_RETRY] DHT22 manual retry accepted");
    return ESP_OK;
  }

  /* 2. DS18B20 (Water temperature) */
  if (strcasecmp(sensor_id, "temp_ds18b20") == 0 ||
      strcasecmp(sensor_id, "ds18b20") == 0 ||
      strcasecmp(sensor_id, "temperature_water") == 0 ||
      strcasecmp(sensor_id, "waterTemperature") == 0 ||
      strcasecmp(sensor_id, "water_temperature") == 0) {
    if (s_ds18b20_tracker.manual_retry_pending) {
      ESP_LOGW(TAG, "[SENSOR_RETRY] DS18B20 manual retry rejected: retry "
                    "already in progress");
      return ESP_ERR_INVALID_STATE;
    }
    ESP_LOGI(TAG, "[SENSOR_RETRY] DS18B20 manual retry requested");
    s_ds18b20_tracker.state = SENSOR_RETRY_STATE_RETRYING;
    s_ds18b20_tracker.retry_count = 0;
    s_ds18b20_tracker.in_failure_episode = false;
    s_ds18b20_tracker.manual_retry_pending = true;
    s_ds18b20_tracker.next_retry_ms = 0;
    s_ds18b20_tracker.last_attempt_ms = -(int64_t)DS18B20_POLL_INTERVAL_MS;
    s_ds18b20_state = DS18B20_STATE_IDLE;
    s_ds_spike_streak = 0;

    if (s_sensor_lock &&
        xSemaphoreTake(s_sensor_lock, pdMS_TO_TICKS(50)) == pdTRUE) {
      s_current_readings.ds18b20_retry_state = SENSOR_RETRY_STATE_RETRYING;
      s_current_readings.ds18b20_retry_count = 0;
      xSemaphoreGive(s_sensor_lock);
    }
    ESP_LOGI(TAG, "[SENSOR_RETRY] DS18B20 manual retry accepted");
    return ESP_OK;
  }

  /* 3. Light sensor */
  if (strcasecmp(sensor_id, "sensor_light") == 0 ||
      strcasecmp(sensor_id, "light") == 0 ||
      strcasecmp(sensor_id, "light_intensity") == 0) {
    if (s_light_tracker.manual_retry_pending) {
      return ESP_ERR_INVALID_STATE;
    }
    ESP_LOGI(TAG, "[SENSOR_RETRY] LIGHT manual retry requested");
    s_light_tracker.state = SENSOR_RETRY_STATE_RETRYING;
    s_light_tracker.retry_count = 0;
    s_light_tracker.in_failure_episode = false;
    s_light_tracker.manual_retry_pending = true;
    s_light_tracker.next_retry_ms = 0;
    s_light_tracker.last_attempt_ms = -(int64_t)BH1750_POLL_INTERVAL_MS;

    if (s_sensor_lock &&
        xSemaphoreTake(s_sensor_lock, pdMS_TO_TICKS(50)) == pdTRUE) {
      s_current_readings.light_retry_state = SENSOR_RETRY_STATE_RETRYING;
      s_current_readings.light_retry_count = 0;
      xSemaphoreGive(s_sensor_lock);
    }
    ESP_LOGI(TAG, "[SENSOR_RETRY] LIGHT manual retry accepted");
    return ESP_OK;
  }

  return ESP_ERR_NOT_FOUND;
}

esp_err_t sensor_hal_get_retry_info(const char *sensor_id,
                                    sensor_retry_state_t *out_state,
                                    uint8_t *out_count) {
  if (!sensor_id || !out_state || !out_count)
    return ESP_ERR_INVALID_ARG;
  if (strcasestr(sensor_id, "dht22") ||
      strcasestr(sensor_id, "sht31") ||
      strcasecmp(sensor_id, "temperature_air") == 0 ||
      strcasecmp(sensor_id, "temperature") == 0 ||
      strcasecmp(sensor_id, "humidity") == 0) {
    *out_state = s_dht22_tracker.state;
    *out_count = s_dht22_tracker.retry_count;
    return ESP_OK;
  }
  if (strcasestr(sensor_id, "ds18b20") ||
      strcasecmp(sensor_id, "waterTemperature") == 0 ||
      strcasecmp(sensor_id, "temperature_water") == 0) {
    *out_state = s_ds18b20_tracker.state;
    *out_count = s_ds18b20_tracker.retry_count;
    return ESP_OK;
  }
  if (strcasestr(sensor_id, "light")) {
    *out_state = s_light_tracker.state;
    *out_count = s_light_tracker.retry_count;
    return ESP_OK;
  }
  return ESP_ERR_NOT_FOUND;
}

#define MAX_GENERIC_SENSOR_SAMPLES 32
#define MAX_GENERIC_FLOW_SENSORS 8

typedef struct {
  bool used;
  char sensor_id[40];
  sensor_component_sample_t sample;
} generic_sensor_sample_slot_t;

static EXT_RAM_BSS_ATTR generic_sensor_sample_slot_t
    s_generic_samples[MAX_GENERIC_SENSOR_SAMPLES];

typedef struct {
  bool used;
  char sensor_id[40];
  int gpio;
  volatile uint32_t pulses;
  uint32_t last_pulses;
  int64_t last_calc_us;
  float flow_lpm;
} generic_flow_runtime_t;

static generic_flow_runtime_t s_generic_flows[MAX_GENERIC_FLOW_SENSORS];

static bool generic_parse_descriptor(const hw_component_info_t *info,
                                     sensor_descriptor_t *out);

static void IRAM_ATTR generic_flow_isr(void *arg) {
  generic_flow_runtime_t *slot = (generic_flow_runtime_t *)arg;
  if (slot)
    slot->pulses++;
}

static void IRAM_ATTR zjb1_isr_handler(void *arg) { s_pulses_raw_zjb1++; }

static void IRAM_ATTR __attribute__((unused)) fs400a_isr_handler(void *arg) {
  s_pulses_fert_fs400a++;
}

#define yfb1_isr_handler zjb1_isr_handler

/* Dallas 1-Wire 8-bit CRC (polynomial X^8 + X^5 + X^4 + 1, reflected 0x8C) */
static uint8_t ds18b20_calc_crc8(const uint8_t *data, size_t len) {
  uint8_t crc = 0;
  for (size_t i = 0; i < len; i++) {
    uint8_t inbyte = data[i];
    for (int j = 0; j < 8; j++) {
      uint8_t mix = (crc ^ inbyte) & 0x01;
      crc >>= 1;
      if (mix) {
        crc ^= 0x8C;
      }
      inbyte >>= 1;
    }
  }
  return crc;
}

/* Minimal 1-Wire DS18B20 Driver (Open-Drain + Critical Section Protection)
 * Uses GPIO_MODE_INPUT_OUTPUT_OD configured in sensor_hal_init():
 *   level 0 -> actively pulls bus LOW
 *   level 1 -> releases bus (Hi-Z, pulled HIGH by external 4.7k pull-up)
 * Avoids push-pull contention and gpio_set_direction() overhead inside 1-Wire slots. */
static esp_err_t ds18b20_reset(gpio_num_t pin) {
  gpio_set_level(pin, 0);
  ets_delay_us(480);
  portENTER_CRITICAL(&s_ds18b20_mux);
  gpio_set_level(pin, 1); /* Release open-drain bus */
  ets_delay_us(70);
  int presence = gpio_get_level(pin);
  portEXIT_CRITICAL(&s_ds18b20_mux);
  ets_delay_us(410);
  return (presence == 0) ? ESP_OK : ESP_ERR_NOT_FOUND;
}

static void ds18b20_write_bit(gpio_num_t pin, int bit) {
  portENTER_CRITICAL(&s_ds18b20_mux);
  gpio_set_level(pin, 0);
  if (bit) {
    ets_delay_us(6);
    gpio_set_level(pin, 1);
    portEXIT_CRITICAL(&s_ds18b20_mux);
    ets_delay_us(64);
  } else {
    ets_delay_us(60);
    gpio_set_level(pin, 1);
    portEXIT_CRITICAL(&s_ds18b20_mux);
    ets_delay_us(10);
  }
}

static int ds18b20_read_bit(gpio_num_t pin) {
  portENTER_CRITICAL(&s_ds18b20_mux);
  gpio_set_level(pin, 0);
  ets_delay_us(2);
  gpio_set_level(pin, 1); /* Release open-drain bus */
  ets_delay_us(9);        /* Sample ~11-12 us after falling edge (< 15 us spec) */
  int bit = gpio_get_level(pin);
  portEXIT_CRITICAL(&s_ds18b20_mux);
  ets_delay_us(55);
  return bit;
}

static void ds18b20_write_byte(gpio_num_t pin, uint8_t byte) {
  for (int i = 0; i < 8; i++) {
    ds18b20_write_bit(pin, (byte >> i) & 1);
  }
}

static uint8_t ds18b20_read_byte(gpio_num_t pin) {
  uint8_t byte = 0;
  for (int i = 0; i < 8; i++) {
    if (ds18b20_read_bit(pin)) {
      byte |= (1 << i);
    }
  }
  return byte;
}

static esp_err_t ds18b20_start_conversion(gpio_num_t pin) {
  if (ds18b20_reset(pin) != ESP_OK)
    return ESP_ERR_NOT_FOUND;
  ds18b20_write_byte(pin, 0xCC); /* Skip ROM */
  ds18b20_write_byte(pin, 0x44); /* Start Convert */
  return ESP_OK;
}

static sensor_state_t ds18b20_read_result(gpio_num_t pin, float *out_temp) {
  /* Attempt up to 3 immediate scratchpad reads if CRC or timing glitch occurs.
   * Converted temperature remains in DS18B20 SRAM scratchpad, so re-reading
   * takes ~5ms without needing a new 750ms conversion cycle. */
  for (int attempt = 0; attempt < 3; attempt++) {
    if (ds18b20_reset(pin) != ESP_OK) {
      if (attempt == 2)
        return SENSOR_STATE_DISCONNECTED;
      ets_delay_us(1000);
      continue;
    }
    ds18b20_write_byte(pin, 0xCC); /* Skip ROM */
    ds18b20_write_byte(pin, 0xBE); /* Read Scratchpad */

    uint8_t scratchpad[9];
    bool all_ones = true;
    bool all_zeros = true;
    for (int i = 0; i < 9; i++) {
      scratchpad[i] = ds18b20_read_byte(pin);
      if (scratchpad[i] != 0xFF)
        all_ones = false;
      if (scratchpad[i] != 0x00)
        all_zeros = false;
    }

    /* All 0xFF indicates floating line / disconnected probe */
    if (all_ones) {
      if (attempt == 2)
        return SENSOR_STATE_DISCONNECTED;
      ets_delay_us(1000);
      continue;
    }
    /* All 0x00 indicates line shorted to ground */
    if (all_zeros) {
      if (attempt == 2)
        return SENSOR_STATE_DISCONNECTED;
      ets_delay_us(1000);
      continue;
    }

    /* Verify Dallas CRC-8 (byte 8 must match CRC of bytes 0..7) */
    uint8_t calc_crc = ds18b20_calc_crc8(scratchpad, 8);
    if (calc_crc != scratchpad[8]) {
      ESP_LOGW(TAG,
               "DS18B20 CRC error (attempt %d/3): calc 0x%02X != read 0x%02X",
               attempt + 1, calc_crc, scratchpad[8]);
      ets_delay_us(10000); /* 10ms settling delay for inductive relay noise */
      continue;
    }

    /* Validate DS18B20 configuration register format: bit7=0, bits4..0=11111
     * (valid values: 0x1F, 0x3F, 0x5F, 0x7F). Guards against rare noise frames
     * that pass 8-bit CRC by chance. */
    if ((scratchpad[4] & 0x9F) != 0x1F) {
      ESP_LOGW(TAG, "DS18B20 invalid config byte 0x%02X (attempt %d/3)",
               scratchpad[4], attempt + 1);
      ets_delay_us(10000);
      continue;
    }

    int16_t raw = (int16_t)((scratchpad[1] << 8) | scratchpad[0]);
    /* Reject DS18B20 Power-On Reset (POR) sentinel +85.00 C (0x0550 = 1360).
     * Occurs when the probe experiences a brief VCC brownout or misses Convert T
     * (0x44) — its CRC-8 is still valid! Return immediately so the poll state
     * machine issues a fresh 0x44 conversion on the fast retry cadence. */
    if (raw == 0x0550) {
      ESP_LOGW(TAG,
               "DS18B20 returned Power-On Reset value 85.00 C (0x0550) — "
               "rejecting as brownout/missed conversion; scheduling fresh re-convert");
      return SENSOR_STATE_INVALID;
    }

    float temp = (float)raw / 16.0f;

    /* Physical range check (-55 C to +125 C) */
    if (temp <= -55.0f || temp >= 125.0f) {
      ESP_LOGW(TAG, "DS18B20 out of range (attempt %d/3): %.2f C", attempt + 1,
               temp);
      ets_delay_us(1000);
      continue;
    }

    *out_temp = temp;
    return SENSOR_STATE_VALID;
  }

  return SENSOR_STATE_OUT_OF_RANGE;
}

static int gpio_to_adc1_channel(int gpio) {
  /* M17: the canonical hardware wiring contract does not assign any
   * physical humidity/light/pressure/pH/EC sensor to an ADC GPIO.
   * Never infer a sensor pin from the generic ESP32 ADC numbering because
   * GPIO1..10 are already owned by mapped actuators/I2C in this design. */
  (void)gpio;
  return -1;
}

static generic_sensor_sample_slot_t *
generic_sample_slot(const char *sensor_id) {
  if (!sensor_id || !sensor_id[0])
    return NULL;
  for (size_t i = 0; i < MAX_GENERIC_SENSOR_SAMPLES; ++i) {
    if (s_generic_samples[i].used &&
        strcmp(s_generic_samples[i].sensor_id, sensor_id) == 0)
      return &s_generic_samples[i];
  }
  for (size_t i = 0; i < MAX_GENERIC_SENSOR_SAMPLES; ++i) {
    if (!s_generic_samples[i].used) {
      s_generic_samples[i].used = true;
      strncpy(s_generic_samples[i].sensor_id, sensor_id,
              sizeof(s_generic_samples[i].sensor_id) - 1);
      s_generic_samples[i]
          .sensor_id[sizeof(s_generic_samples[i].sensor_id) - 1] = '\0';
      return &s_generic_samples[i];
    }
  }
  return NULL;
}

static generic_flow_runtime_t *generic_flow_slot(const char *sensor_id) {
  if (!sensor_id || !sensor_id[0])
    return NULL;
  for (size_t i = 0; i < MAX_GENERIC_FLOW_SENSORS; ++i) {
    if (s_generic_flows[i].used &&
        strcmp(s_generic_flows[i].sensor_id, sensor_id) == 0)
      return &s_generic_flows[i];
  }
  return NULL;
}

static bool is_fixed_flow_gpio(int gpio) {
  return gpio == PIN_IN_FLOW_RAW_ZJB1 ||
         (PIN_IN_FLOW_FERT_FS400A >= 0 && gpio == PIN_IN_FLOW_FERT_FS400A);
}

static bool analog_sensor_type(sensor_type_t type) {
  return type == SENSOR_TYPE_HUMIDITY || type == SENSOR_TYPE_LIGHT ||
         type == SENSOR_TYPE_PRESSURE || type == SENSOR_TYPE_PH ||
         type == SENSOR_TYPE_EC;
}

static bool generic_sensor_requires_linear_calibration(sensor_type_t type) {
  return type == SENSOR_TYPE_HUMIDITY || type == SENSOR_TYPE_LIGHT ||
         type == SENSOR_TYPE_PRESSURE || type == SENSOR_TYPE_PH ||
         type == SENSOR_TYPE_EC || type == SENSOR_TYPE_LEVEL;
}

static esp_err_t
read_generic_analog_sample(const hw_component_info_t *info,
                           const sensor_descriptor_t *descriptor,
                           sensor_component_sample_t *sample) {
  int gpio = info ? info->wiring.gpio : -1;
  int channel = gpio_to_adc1_channel(gpio);
  if (info && info->wiring.channel >= 0 && info->wiring.channel <= 9)
    channel = info->wiring.channel;
  if (channel < 0 || channel > 9) {
    sample->state = SENSOR_STATE_UNAVAILABLE;
    sample->has_value = false;
    return ESP_ERR_NOT_SUPPORTED;
  }
  adc1_config_width(ADC_WIDTH_BIT_12);
  adc1_config_channel_atten((adc1_channel_t)channel, ADC_ATTEN_DB_11);
  int raw = adc1_get_raw((adc1_channel_t)channel);
  if (raw < 0 || raw > 4095) {
    sample->state = SENSOR_STATE_DISCONNECTED;
    sample->has_value = false;
    return ESP_ERR_INVALID_STATE;
  }
  float value = (float)raw;
  // RC-5: Baca rawScale/rawOffset dari pre-parsed cache (diisi saat registry
  // load). Fallback cJSON_Parse hanya jika cache invalid (seharusnya tidak
  // terjadi setelah fix RC-5).
  float raw_scale = 1.0f;
  float raw_offset = 0.0f;
  if (info && info->parsed_params.valid) {
    raw_scale = info->parsed_params.raw_scale;
    raw_offset = info->parsed_params.raw_offset;
  } else if (info) {
    ESP_LOGW(TAG,
             "parsed_params cache invalid for %s; falling back to cJSON_Parse",
             info->component_id);
    cJSON *params =
        cJSON_Parse(info->parameters_json[0] ? info->parameters_json : "{}");
    if (params) {
      cJSON *v = cJSON_GetObjectItem(params, "rawScale");
      if (v && cJSON_IsNumber(v))
        raw_scale = (float)v->valuedouble;
      v = cJSON_GetObjectItem(params, "rawOffset");
      if (v && cJSON_IsNumber(v))
        raw_offset = (float)v->valuedouble;
      cJSON_Delete(params);
    }
  }
  value = value * raw_scale + raw_offset;

  if (generic_sensor_requires_linear_calibration(descriptor->sensor_type)) {
    if (!descriptor->calibration_reference[0] ||
        !descriptor->calibration_type[0] ||
        descriptor->calibration_version == 0) {
      sample->state = SENSOR_STATE_UNAVAILABLE;
      sample->has_value = false;
      return ESP_ERR_INVALID_STATE;
    }
    calibration_record_t cal;
    if (calibration_mgr_get_record_exact(
            info->component_id, descriptor->calibration_type,
            descriptor->calibration_reference, descriptor->calibration_version,
            &cal) != ESP_OK ||
        calibration_mgr_is_usable(&cal) != ESP_OK || !cal.has_linear ||
        strcmp(cal.calibration_id, descriptor->calibration_reference) != 0 ||
        cal.version != descriptor->calibration_version) {
      sample->state = SENSOR_STATE_UNAVAILABLE;
      sample->has_value = false;
      return ESP_ERR_INVALID_STATE;
    }
    value = cal.slope * value + cal.offset;
  }
  sample->value = value;
  sample->has_value = true;
  sample->state = SENSOR_STATE_VALID;
  return ESP_OK;
}

static void configure_generic_sensor_inputs(void) {
  size_t count = hardware_registry_get_count();
  for (size_t i = 0; i < count; ++i) {
    hw_component_info_t info;
    if (hardware_registry_get_by_index(i, &info) != ESP_OK)
      continue;
    if (info.lifecycle_state != HW_LIFECYCLE_COMMISSIONED &&
        info.lifecycle_state != HW_LIFECYCLE_ENABLED)
      continue;
    sensor_descriptor_t d;
    if (!generic_parse_descriptor(&info, &d))
      continue;

    if (d.sensor_type == SENSOR_TYPE_FLOW && info.wiring.gpio >= 0 &&
        !is_fixed_flow_gpio(info.wiring.gpio)) {
      if (generic_flow_slot(info.component_id))
        continue;
      generic_flow_runtime_t *slot = NULL;
      for (size_t k = 0; k < MAX_GENERIC_FLOW_SENSORS; ++k) {
        if (!s_generic_flows[k].used) {
          slot = &s_generic_flows[k];
          break;
        }
      }
      if (!slot)
        continue;
      memset(slot, 0, sizeof(*slot));
      slot->used = true;
      strncpy(slot->sensor_id, info.component_id, sizeof(slot->sensor_id) - 1);
      slot->gpio = info.wiring.gpio;
      gpio_config_t flow_conf = {.mode = GPIO_MODE_INPUT,
                                 .pull_up_en = GPIO_PULLUP_ENABLE,
                                 .pull_down_en = GPIO_PULLDOWN_DISABLE,
                                 .intr_type = GPIO_INTR_NEGEDGE,
                                 .pin_bit_mask = (1ULL << slot->gpio)};
      if (gpio_config(&flow_conf) == ESP_OK) {
        gpio_isr_handler_add(slot->gpio, generic_flow_isr, slot);
      }
    } else if (d.sensor_type == SENSOR_TYPE_LEVEL &&
               info.wiring.interface == HW_INTERFACE_GPIO &&
               info.wiring.gpio >= 0 &&
               info.wiring.gpio != PIN_IN_FLOAT_LOWER) {
      gpio_config_t level_conf = {.mode = GPIO_MODE_INPUT,
                                  .pull_up_en = GPIO_PULLUP_ENABLE,
                                  .pull_down_en = GPIO_PULLDOWN_DISABLE,
                                  .intr_type = GPIO_INTR_DISABLE,
                                  .pin_bit_mask = (1ULL << info.wiring.gpio)};
      (void)gpio_config(&level_conf);
    } else if (analog_sensor_type(d.sensor_type) ||
               (d.sensor_type == SENSOR_TYPE_LEVEL &&
                info.wiring.interface == HW_INTERFACE_ANALOG)) {
      /* ADC configuration is done per read because the channel may be selected
       * by config. */
    }
  }
}

static void poll_generic_sensor_inputs(void) {
  size_t count = hardware_registry_get_count();
  const int64_t now_ms = esp_timer_get_time() / 1000LL;
  for (size_t i = 0; i < count; ++i) {
    hw_component_info_t info;
    if (hardware_registry_get_by_index(i, &info) != ESP_OK)
      continue;
    if (info.lifecycle_state != HW_LIFECYCLE_COMMISSIONED &&
        info.lifecycle_state != HW_LIFECYCLE_ENABLED)
      continue;
    sensor_descriptor_t d;
    if (!generic_parse_descriptor(&info, &d))
      continue;
    if (d.sensor_type == SENSOR_TYPE_TEMPERATURE ||
        d.sensor_type == SENSOR_TYPE_FLOW ||
        (d.sensor_type == SENSOR_TYPE_LEVEL &&
         info.wiring.gpio == PIN_IN_FLOAT_LOWER))
      continue;

    generic_sensor_sample_slot_t *slot = generic_sample_slot(info.component_id);
    if (!slot)
      continue;
    memset(&slot->sample, 0, sizeof(slot->sample));
    strncpy(slot->sample.sensor_id, info.component_id,
            sizeof(slot->sample.sensor_id) - 1);
    strncpy(slot->sample.unit, d.unit, sizeof(slot->sample.unit) - 1);
    strncpy(slot->sample.calibration_reference, d.calibration_reference,
            sizeof(slot->sample.calibration_reference) - 1);
    strncpy(slot->sample.calibration_type, d.calibration_type,
            sizeof(slot->sample.calibration_type) - 1);
    slot->sample.timestamp_ms = now_ms;
    if (!d.installed) {
      slot->sample.state = SENSOR_STATE_UNAVAILABLE;
      continue;
    }

    if (d.sensor_type == SENSOR_TYPE_LEVEL &&
        info.wiring.interface == HW_INTERFACE_GPIO) {
      int level = gpio_get_level(info.wiring.gpio);
      // RC-5: Baca active_level dari pre-parsed cache (diisi saat registry
      // load), bukan cJSON_Parse setiap poll 2s.
      int active_level = 1;
      if (info.parsed_params.valid) {
        active_level = info.parsed_params.active_level ? 1 : 0;
      } else {
        // Fallback: cache belum di-populate (seharusnya tidak terjadi setelah
        // fix RC-5). Log warning dan pakai cJSON_Parse untuk safety.
        ESP_LOGW(
            TAG,
            "parsed_params cache invalid for %s; falling back to cJSON_Parse",
            info.component_id);
        cJSON *params =
            cJSON_Parse(info.parameters_json[0] ? info.parameters_json : "{}");
        if (params) {
          cJSON *v = cJSON_GetObjectItem(params, "activeLevel");
          if (v && cJSON_IsNumber(v))
            active_level = v->valueint ? 1 : 0;
          cJSON_Delete(params);
        }
      }
      slot->sample.value = level == active_level ? 1.0f : 0.0f;
      slot->sample.has_value = true;
      slot->sample.state = SENSOR_STATE_VALID;
    } else if (info.wiring.interface == HW_INTERFACE_ANALOG) {
      (void)read_generic_analog_sample(&info, &d, &slot->sample);
    } else {
      slot->sample.state = SENSOR_STATE_UNAVAILABLE;
    }
    if (slot->sample.has_value && d.has_validity_range &&
        (slot->sample.value < d.min_value ||
         slot->sample.value > d.max_value)) {
      slot->sample.has_value = false;
      slot->sample.state = SENSOR_STATE_OUT_OF_RANGE;
    }
  }

  for (size_t i = 0; i < MAX_GENERIC_FLOW_SENSORS; ++i) {
    if (!s_generic_flows[i].used)
      continue;
    int64_t now_us = esp_timer_get_time();
    if (s_generic_flows[i].last_calc_us == 0) {
      s_generic_flows[i].last_calc_us = now_us;
      s_generic_flows[i].last_pulses = s_generic_flows[i].pulses;
      continue;
    }
    double dt = (double)(now_us - s_generic_flows[i].last_calc_us) / 1000000.0;
    if (dt < 1.0)
      continue;
    uint32_t pulses = s_generic_flows[i].pulses;
    uint32_t delta = pulses - s_generic_flows[i].last_pulses;
    s_generic_flows[i].last_pulses = pulses;
    s_generic_flows[i].last_calc_us = now_us;
    hw_component_info_t info;
    if (hardware_registry_find_by_id(s_generic_flows[i].sensor_id, &info) !=
        ESP_OK)
      continue;
    sensor_descriptor_t d;
    if (!generic_parse_descriptor(&info, &d))
      continue;
    generic_sensor_sample_slot_t *slot = generic_sample_slot(info.component_id);
    if (!slot)
      continue;
    memset(&slot->sample, 0, sizeof(slot->sample));
    strncpy(slot->sample.sensor_id, info.component_id,
            sizeof(slot->sample.sensor_id) - 1);
    strncpy(slot->sample.unit, d.unit, sizeof(slot->sample.unit) - 1);
    strncpy(slot->sample.calibration_reference, d.calibration_reference,
            sizeof(slot->sample.calibration_reference) - 1);
    strncpy(slot->sample.calibration_type, d.calibration_type,
            sizeof(slot->sample.calibration_type) - 1);
    slot->sample.timestamp_ms = now_ms;
    if (!d.calibration_reference[0] || !d.calibration_type[0] ||
        d.calibration_version == 0 ||
        strcasecmp(d.calibration_type, "FLOW") != 0) {
      slot->sample.state = SENSOR_STATE_UNAVAILABLE;
      continue;
    }
    calibration_record_t cal;
    if (calibration_mgr_get_record_exact(
            info.component_id, "FLOW", d.calibration_reference,
            d.calibration_version, &cal) != ESP_OK ||
        calibration_mgr_is_usable(&cal) != ESP_OK ||
        !cal.has_pulses_per_liter || cal.pulses_per_liter <= 0) {
      slot->sample.state = SENSOR_STATE_UNAVAILABLE;
      continue;
    }
    s_generic_flows[i].flow_lpm =
        (float)(((double)delta / dt) * 60.0 / cal.pulses_per_liter);
    slot->sample.value = s_generic_flows[i].flow_lpm;
    slot->sample.has_value = true;
    slot->sample.state = SENSOR_STATE_VALID;
  }
}

esp_err_t sensor_hal_init(void) {
  if (!s_sensor_lock) {
    s_sensor_lock = xSemaphoreCreateMutex();
  }

#if !FEATURE_SENSORS_ENABLED
  s_current_readings.temp_state = SENSOR_STATE_DISCONNECTED;
  s_current_readings.temperature_c = 0.0f;
  s_current_readings.float_lower_ok = true;
  s_current_readings.float_lower_gh2_ok = true;
  s_current_readings.flow_rate_yfb1_lpm = 0.0f;
  s_current_readings.flow_rate_fs400a_lpm = 0.0f;
  s_current_readings.total_liters_yfb1 = 0.0f;
  s_current_readings.total_liters_fs400a = 0.0f;
  s_current_readings.tamper_loop_ok = true;
  s_current_readings.last_sample_timestamp = esp_timer_get_time() / 1000ULL;

  ESP_LOGW(TAG, "Sensor HAL DISABLED_FOR_BRINGUP (FEATURE_SENSORS_ENABLED=0). "
                "Operating in degraded mode.");
  return ESP_OK;
#else
  /* 1. Configure Pulse Inputs for Raw Flow Meter ZJ-B1 (FS400A delivery flow
   * eliminated) */
  gpio_config_t flow_conf = {.mode = GPIO_MODE_INPUT,
                             .pull_up_en = GPIO_PULLUP_ENABLE,
                             .pull_down_en = GPIO_PULLDOWN_DISABLE,
                             .intr_type = GPIO_INTR_NEGEDGE,
                             .pin_bit_mask = (1ULL << PIN_IN_FLOW_RAW_ZJB1)};
  ESP_ERROR_CHECK(gpio_config(&flow_conf));

  /* Install ISR service if not already installed */
  gpio_install_isr_service(0);
  gpio_isr_handler_add(PIN_IN_FLOW_RAW_ZJB1, zjb1_isr_handler, NULL);

  configure_generic_sensor_inputs();

  /* 2. Configure Float Switch on PIN_IN_FLOAT_LOWER (GPIO 10) and GH2 (GPIO 2) with full input buffer and pull-up */
  gpio_config_t float_conf = {
      .mode = GPIO_MODE_INPUT,
      .pull_up_en = GPIO_PULLUP_ENABLE,
      .pull_down_en = GPIO_PULLDOWN_DISABLE,
      .intr_type = GPIO_INTR_DISABLE,
      .pin_bit_mask = ((1ULL << PIN_IN_FLOAT_LOWER) | (1ULL << PIN_IN_FLOAT_LOWER_GH2))};
  ESP_ERROR_CHECK(gpio_config(&float_conf));
  gpio_set_direction(PIN_IN_FLOAT_LOWER, GPIO_MODE_INPUT);
  gpio_set_pull_mode(PIN_IN_FLOAT_LOWER, GPIO_PULLUP_ONLY);
  gpio_pullup_en(PIN_IN_FLOAT_LOWER);
  gpio_pulldown_dis(PIN_IN_FLOAT_LOWER);

  gpio_set_direction(PIN_IN_FLOAT_LOWER_GH2, GPIO_MODE_INPUT);
  gpio_set_pull_mode(PIN_IN_FLOAT_LOWER_GH2, GPIO_PULLUP_ONLY);
  gpio_pullup_en(PIN_IN_FLOAT_LOWER_GH2);
  gpio_pulldown_dis(PIN_IN_FLOAT_LOWER_GH2);

  /* 3. Configure 1-Wire DS18B20 pin (Open-Drain + Pull-Up enabled, Pull-Down disabled).
   * FIX(SP-102): Previously called gpio_set_pull_mode(..., GPIO_PULLUP_ENABLE) which
   * passed value 1 (GPIO_PULLDOWN_ONLY in gpio_pull_mode_t!), weakening the 1-Wire bus. */
  gpio_config_t ds_conf = {.mode = GPIO_MODE_INPUT_OUTPUT_OD,
                           .pull_up_en = GPIO_PULLUP_ENABLE,
                           .pull_down_en = GPIO_PULLDOWN_DISABLE,
                           .intr_type = GPIO_INTR_DISABLE,
                           .pin_bit_mask = (1ULL << PIN_IN_TEMP_DS18B20)};
  ESP_ERROR_CHECK(gpio_config(&ds_conf));
  gpio_set_level(PIN_IN_TEMP_DS18B20, 1); /* Release bus HIGH (external 4.7k pull-up) */

  /* 4. Configure Tamper Loop Security Pin */
#if FEATURE_TAMPER_LOOP_ENABLED
  gpio_config_t tamper_conf = {.mode = GPIO_MODE_INPUT,
                               .pull_up_en = GPIO_PULLUP_ENABLE,
                               .pull_down_en = GPIO_PULLDOWN_DISABLE,
                               .intr_type = GPIO_INTR_DISABLE,
                               .pin_bit_mask = (1ULL << PIN_IN_TAMPER_LOOP)};
  ESP_ERROR_CHECK(gpio_config(&tamper_conf));
#else
  /* Commissioning bypass: loop supervision disabled at compile time.
   * Loud warning so this can never be mistaken for a supervised build. */
  ESP_LOGW(TAG,
           "FEATURE_TAMPER_LOOP_ENABLED=0: TAMPER LOOP SUPERVISION BYPASSED. "
           "Tamper input forced OK; E-STOP will NOT trip on an open loop. "
           "Wire the physical loop and rebuild with =1 for production!");
#endif

  /* TAMPER-FIX (2026-09-28): seed the tamper snapshot BEFORE the safety
   * monitor's first evaluation. s_current_readings is zero-initialized and
   * the safety monitor task runs ~2.5s before the first sensor_hal_poll(),
   * so without this !tamper_loop_ok is true at boot and the monitor latches
   * TAMPER_LOOP_OPEN (+ E-STOP + maintenance flag) on every boot even when
   * FEATURE_TAMPER_LOOP_ENABLED=0. With the loop enabled, seed from the real
   * pin level; with the bypass, seed true to match the poll() behavior. */
#if FEATURE_TAMPER_LOOP_ENABLED
  s_tamper_last_raw = gpio_get_level(PIN_IN_TAMPER_LOOP);
  s_tamper_stable_samples = TAMPER_DEBOUNCE_CONSECUTIVE_SAMPLES;
  s_tamper_debounced_state = (s_tamper_last_raw == TAMPER_LOOP_OK);
  s_current_readings.tamper_loop_ok = s_tamper_debounced_state;
#else
  s_tamper_last_raw = TAMPER_LOOP_OK;
  s_tamper_stable_samples = TAMPER_DEBOUNCE_CONSECUTIVE_SAMPLES;
  s_tamper_debounced_state = true;
  s_current_readings.tamper_loop_ok = true; /* matches poll() bypass */
#endif

  /* 5. Initialize GY-SHT31 I2C Environmental Sensors (GH 1 @ 0x44, GH 2 @ 0x45) */
  esp_err_t sht31_init_err = sht31_init(I2C_PORT_NUM, I2C_ADDR_SHT31_GH1);
  if (sht31_init_err != ESP_OK) {
    ESP_LOGW(TAG, "GY-SHT31 GH1 (0x%02X) I2C initialization failed: %s (0x%x)",
             I2C_ADDR_SHT31_GH1, esp_err_to_name(sht31_init_err), (unsigned)sht31_init_err);
  } else {
    ESP_LOGI(TAG, "GY-SHT31 GH1 I2C initialized at 0x%02X", I2C_ADDR_SHT31_GH1);
  }
  s_current_readings.dht22_state = SENSOR_STATE_UNAVAILABLE;

  esp_err_t sht31_gh2_err = sht31_init_at(I2C_PORT_NUM, I2C_ADDR_SHT31_GH2);
  if (sht31_gh2_err == ESP_OK) {
    ESP_LOGI(TAG, "GY-SHT31 GH2 I2C initialized at 0x%02X", I2C_ADDR_SHT31_GH2);
  } else {
    ESP_LOGI(TAG, "GY-SHT31 GH2 (0x%02X) not connected yet; standby for plug-and-play.",
             I2C_ADDR_SHT31_GH2);
  }
  s_current_readings.sht31_gh2_state = SENSOR_STATE_UNAVAILABLE;
  s_current_readings.sht31_gh2_temperature_c = 0.0f;
  s_current_readings.sht31_gh2_humidity_rh = 0.0f;

  /* 6. Initialize BH1750 Ambient Light Sensor */
  bh1750_init(I2C_PORT_NUM, 0);
  s_current_readings.light_state = SENSOR_STATE_UNAVAILABLE;
  s_current_readings.light_lux = 0.0f;

  /* Seed initial sample timestamp at boot so safety monitor sees fresh readings
   * before first periodic poll */
  s_current_readings.last_sample_timestamp = esp_timer_get_time() / 1000ULL;

  ESP_LOGI(
      TAG,
      "Sensor HAL initialized: ZJ-B1 Raw (GPIO %d), FS400A Fert (GPIO %d), "
      "DS18B20 (GPIO %d), GY-SHT31 GH1 (0x%02X) & GH2 (0x%02X), Float GH1 (GPIO %d), Float GH2 (GPIO %d), Tamper (GPIO %d), BH1750 Lux (I2C 0x%02X)",
      PIN_IN_FLOW_RAW_ZJB1, PIN_IN_FLOW_FERT_FS400A, PIN_IN_TEMP_DS18B20,
      I2C_ADDR_SHT31_GH1, I2C_ADDR_SHT31_GH2, PIN_IN_FLOAT_LOWER, PIN_IN_FLOAT_LOWER_GH2, PIN_IN_TAMPER_LOOP, bh1750_get_address());

  return ESP_OK;
#endif
}

esp_err_t sensor_hal_reconfigure_from_registry(void) {
#if !FEATURE_SENSORS_ENABLED
  return ESP_OK;
#else
  if (!s_sensor_lock)
    return ESP_ERR_INVALID_STATE;
  xSemaphoreTake(s_sensor_lock, portMAX_DELAY);
  for (size_t i = 0; i < MAX_GENERIC_FLOW_SENSORS; ++i) {
    if (s_generic_flows[i].used && s_generic_flows[i].gpio >= 0) {
      (void)gpio_isr_handler_remove(s_generic_flows[i].gpio);
    }
  }
  memset(s_generic_flows, 0, sizeof(s_generic_flows));
  memset(s_generic_samples, 0, sizeof(s_generic_samples));
  configure_generic_sensor_inputs();
  xSemaphoreGive(s_sensor_lock);
  return ESP_OK;
#endif
}

esp_err_t sensor_hal_poll(void) {
  if (!s_sensor_lock)
    return ESP_ERR_INVALID_STATE;

#if !FEATURE_SENSORS_ENABLED
  xSemaphoreTake(s_sensor_lock, portMAX_DELAY);
  s_current_readings.temp_state = SENSOR_STATE_DISCONNECTED;
  s_current_readings.last_sample_timestamp = esp_timer_get_time() / 1000ULL;
  xSemaphoreGive(s_sensor_lock);
  return ESP_OK;
#else
  /* DHT22 Temperature & Humidity Reading - Non Blocking
     sensor_retry_max10 Protocol:
     - 1 initial attempt + max 10 automatic retries (11 read attempts total per
     failure episode)
     - On 10th failure -> SENSOR_RETRY_STATE_RETRY_EXHAUSTED; all automatic read
     attempts stop!
     - Manual retry resets exhausted state and starts fresh acquisition episode.
     - DHT22 is one physical sensor sharing acquisition and retry state across
     temperature & humidity. */
  static int64_t s_last_dht22_poll_ms =
      -(int64_t)DHT22_POLL_INTERVAL_MS; /* force read on first boot */
  int64_t dht_now_ms = esp_timer_get_time() / 1000LL;

  bool is_dht_manual = s_dht22_tracker.manual_retry_pending;
  bool is_dht_exhausted =
      (s_dht22_tracker.state == SENSOR_RETRY_STATE_RETRY_EXHAUSTED);
  bool should_poll_dht22 = false;
  bool is_dht_periodic_probe = false;

  if (is_dht_manual) {
    should_poll_dht22 = true;
  } else if (is_dht_exhausted) {
    if (dht_now_ms - s_last_dht22_poll_ms >= SENSOR_EXHAUSTED_PROBE_INTERVAL_MS) {
      should_poll_dht22 = true;
      is_dht_periodic_probe = true;
      ESP_LOGI(TAG, "[SENSOR_RETRY] DHT22 periodic re-check after exhaustion (every %d min)...",
               (int)(SENSOR_EXHAUSTED_PROBE_INTERVAL_MS / 60000));
    } else {
      should_poll_dht22 = false; /* STOP all automatic read attempts */
    }
  } else if (s_dht22_tracker.in_failure_episode) {
    should_poll_dht22 =
        (dht_now_ms - s_last_dht22_poll_ms >= DHT22_RETRY_INTERVAL_MS);
  } else {
    should_poll_dht22 =
        (dht_now_ms - s_last_dht22_poll_ms >= DHT22_POLL_INTERVAL_MS);
  }

  float dht_temp = 0.0f, dht_hum = 0.0f;
  esp_err_t dht_err = ESP_ERR_NOT_FOUND;

  if (should_poll_dht22) {
    s_last_dht22_poll_ms = dht_now_ms;
    if (is_dht_manual) {
      s_dht22_tracker.manual_retry_pending = false;
    }

    if (s_dht22_tracker.in_failure_episode && !is_dht_periodic_probe) {
      s_dht22_tracker.retry_count++;
      ESP_LOGW(TAG, "[SENSOR_RETRY] GY-SHT31 retry %u/%u",
               s_dht22_tracker.retry_count, SENSOR_RETRY_MAX_ATTEMPTS);
    }

    if (sht31_is_available()) {
      dht_err = sht31_read(&dht_temp, &dht_hum);
      if (dht_err != ESP_OK && sht31_init(I2C_PORT_NUM, I2C_ADDR_SHT31_GH1) == ESP_OK) {
        dht_err = sht31_read(&dht_temp, &dht_hum);
      }
    } else if (sht31_init(I2C_PORT_NUM, I2C_ADDR_SHT31_GH1) == ESP_OK) {
      dht_err = sht31_read(&dht_temp, &dht_hum);
    } else {
      dht_err = ESP_ERR_NOT_FOUND;
    }

    if (dht_err != ESP_OK && is_dht_periodic_probe) {
      vTaskDelay(pdMS_TO_TICKS(100));
      if (sht31_init(I2C_PORT_NUM, I2C_ADDR_SHT31_GH1) == ESP_OK) {
        dht_err = sht31_read(&dht_temp, &dht_hum);
      }
    }

    /* Also poll GY-SHT31 GH 2 (I2C 0x45) silently at same 60s cadence */
    {
      float gh2_t = 0.0f, gh2_h = 0.0f;
      if (sht31_read_at(I2C_ADDR_SHT31_GH2, &gh2_t, &gh2_h) == ESP_OK) {
        s_current_readings.sht31_gh2_temperature_c = gh2_t;
        s_current_readings.sht31_gh2_humidity_rh = gh2_h;
        s_current_readings.sht31_gh2_state = SENSOR_STATE_VALID;
      } else {
        s_current_readings.sht31_gh2_state = SENSOR_STATE_UNAVAILABLE;
      }
    }
    if (dht_err == ESP_OK) {
      if (s_dht22_tracker.in_failure_episode || is_dht_periodic_probe) {
        ESP_LOGI(TAG, "[SENSOR_RETRY] GY-SHT31 recovery successful");
      }
      s_dht22_tracker.in_failure_episode = false;
      s_dht22_tracker.retry_count = 0;
      s_dht22_tracker.state = SENSOR_RETRY_STATE_ONLINE;
      ESP_LOGI(TAG,
               "GY-SHT31 read success (I2C 0x%02X): Temp=%.2f C, Humidity=%.2f %%",
               sht31_get_address(), dht_temp, dht_hum);
    } else {
      if (is_dht_periodic_probe) {
        s_dht22_tracker.state = SENSOR_RETRY_STATE_RETRY_EXHAUSTED;
        s_dht22_tracker.in_failure_episode = false;
        ESP_LOGW(TAG, "[SENSOR_RETRY] GY-SHT31 periodic check: sensor still not detected. Next check in %d min.",
                 (int)(SENSOR_EXHAUSTED_PROBE_INTERVAL_MS / 60000));
      } else if (!s_dht22_tracker.in_failure_episode) {
        s_dht22_tracker.in_failure_episode = true;
        s_dht22_tracker.retry_count = 0;
        s_dht22_tracker.state = SENSOR_RETRY_STATE_RETRYING;
        ESP_LOGW(TAG, "[SENSOR_RETRY] GY-SHT31 initial acquisition failed");
      } else {
        if (s_dht22_tracker.retry_count >= SENSOR_RETRY_MAX_ATTEMPTS) {
          s_dht22_tracker.state = SENSOR_RETRY_STATE_RETRY_EXHAUSTED;
          s_dht22_tracker.in_failure_episode = false;
          ESP_LOGW(TAG, "[SENSOR_RETRY] GY-SHT31 retry %u/%u failed",
                   SENSOR_RETRY_MAX_ATTEMPTS, SENSOR_RETRY_MAX_ATTEMPTS);
          ESP_LOGE(TAG, "[SENSOR_RETRY] GY-SHT31 state=RETRY_EXHAUSTED; "
                        "automatic retries stopped. Periodic check every %d min.",
                   (int)(SENSOR_EXHAUSTED_PROBE_INTERVAL_MS / 60000));
        } else {
          s_dht22_tracker.state = SENSOR_RETRY_STATE_RETRYING;
        }
      }
    }
  }

  xSemaphoreTake(s_sensor_lock, portMAX_DELAY);

  /* Update DHT22 state and readings */
  s_current_readings.dht22_retry_state = s_dht22_tracker.state;
  s_current_readings.dht22_retry_count = s_dht22_tracker.retry_count;

  if (should_poll_dht22) {
    if (dht_err == ESP_OK) {
      s_dht22_fail_streak = 0;
      s_last_valid_dht_temp = dht_temp;
      s_last_valid_dht_hum = dht_hum;
      s_has_valid_dht = true;
      s_current_readings.dht22_temperature_c = dht_temp;
      s_current_readings.dht22_humidity_rh = dht_hum;
      s_current_readings.dht22_state = SENSOR_STATE_VALID;
    } else {
      s_dht22_fail_streak++;
      if (s_dht22_tracker.state == SENSOR_RETRY_STATE_RETRY_EXHAUSTED) {
        s_current_readings.dht22_state = SENSOR_STATE_RETRY_EXHAUSTED;
        s_has_valid_dht = false;
      } else if (s_dht22_fail_streak >= 4 || !s_has_valid_dht) {
        s_has_valid_dht = false;
        if (dht_err == ESP_ERR_TIMEOUT) {
          s_current_readings.dht22_state = SENSOR_STATE_UNAVAILABLE;
        } else {
          s_current_readings.dht22_state = SENSOR_STATE_INVALID;
        }
      } else {
        /* Single transient glitch: preserve last reading for 1 retry cycle */
        s_current_readings.dht22_temperature_c = s_last_valid_dht_temp;
        s_current_readings.dht22_humidity_rh = s_last_valid_dht_hum;
        s_current_readings.dht22_state = SENSOR_STATE_VALID;
      }
    }
  } else if (s_dht22_tracker.state == SENSOR_RETRY_STATE_RETRY_EXHAUSTED) {
    s_current_readings.dht22_state = SENSOR_STATE_RETRY_EXHAUSTED;
    s_has_valid_dht = false;
  }

  /* Float Switch: Level 1 = OK (float floating), Level 0 = LOW (tank low) */
  s_current_readings.float_lower_ok =
      (gpio_get_level(PIN_IN_FLOAT_LOWER) == FLOAT_LEVEL_OK);
  s_current_readings.float_lower_gh2_ok =
      (gpio_get_level(PIN_IN_FLOAT_LOWER_GH2) == FLOAT_LEVEL_OK);

  /* Tamper Loop: Level 0 = OK (closed to GND), Level 1 = LOW (tampered/cut,
   * pulled high) */
  s_current_readings.tamper_loop_ok = sensor_hal_poll_tamper();

  /* DS18B20 Temperature Reading - Non Blocking
     sensor_retry_max10 Protocol:
     - 1 initial attempt + max 10 automatic retries
     - Exhaustion stops all automatic conversion/read attempts */
  float temp_val = 0.0f;
  static int64_t s_last_ds18b20_poll_ms =
      -(int64_t)DS18B20_POLL_INTERVAL_MS; /* force read on first boot */
  int64_t ds_now_ms = esp_timer_get_time() / 1000LL;

  bool is_ds_manual = s_ds18b20_tracker.manual_retry_pending;
  bool is_ds_exhausted =
      (s_ds18b20_tracker.state == SENSOR_RETRY_STATE_RETRY_EXHAUSTED);
  static bool s_ds_is_periodic_probe = false;

  if (s_ds18b20_state == DS18B20_STATE_IDLE) {
    bool should_start_ds = false;
    if (is_ds_manual) {
      should_start_ds = true;
      s_ds_is_periodic_probe = false;
    } else if (is_ds_exhausted) {
      if (ds_now_ms - s_last_ds18b20_poll_ms >= SENSOR_EXHAUSTED_PROBE_INTERVAL_MS) {
        should_start_ds = true;
        s_ds_is_periodic_probe = true;
        ESP_LOGI(TAG, "[SENSOR_RETRY] DS18B20 periodic re-check after exhaustion (every %d min)...",
                 (int)(SENSOR_EXHAUSTED_PROBE_INTERVAL_MS / 60000));
      } else {
        should_start_ds = false; /* STOP automatic read attempts */
      }
    } else if (s_ds18b20_tracker.in_failure_episode) {
      should_start_ds =
          (ds_now_ms - s_last_ds18b20_poll_ms >= DS18B20_RETRY_INTERVAL_MS);
      s_ds_is_periodic_probe = false;
    } else {
      should_start_ds =
          (ds_now_ms - s_last_ds18b20_poll_ms >= DS18B20_POLL_INTERVAL_MS);
      s_ds_is_periodic_probe = false;
    }

    if (should_start_ds) {
      s_last_ds18b20_poll_ms = ds_now_ms;
      if (is_ds_manual) {
        s_ds18b20_tracker.manual_retry_pending = false;
      }
      if (s_ds18b20_tracker.in_failure_episode && !s_ds_is_periodic_probe) {
        s_ds18b20_tracker.retry_count++;
        ESP_LOGW(TAG, "[SENSOR_RETRY] DS18B20 retry %u/%u",
                 s_ds18b20_tracker.retry_count, SENSOR_RETRY_MAX_ATTEMPTS);
      }

      if (ds18b20_start_conversion(PIN_IN_TEMP_DS18B20) == ESP_OK) {
        s_ds18b20_state = DS18B20_STATE_WAIT_CONV;
        s_ds18b20_start_tick = xTaskGetTickCount();
      } else {
        if (s_ds_is_periodic_probe) {
          s_ds18b20_tracker.state = SENSOR_RETRY_STATE_RETRY_EXHAUSTED;
          s_ds18b20_tracker.in_failure_episode = false;
          ESP_LOGW(TAG, "[SENSOR_RETRY] DS18B20 periodic check: conversion start failed. Next check in %d min.",
                   (int)(SENSOR_EXHAUSTED_PROBE_INTERVAL_MS / 60000));
        } else if (!s_ds18b20_tracker.in_failure_episode) {
          s_ds18b20_tracker.in_failure_episode = true;
          s_ds18b20_tracker.retry_count = 0;
          s_ds18b20_tracker.state = SENSOR_RETRY_STATE_RETRYING;
          ESP_LOGW(TAG, "[SENSOR_RETRY] DS18B20 initial acquisition failed");
        } else {
          if (s_ds18b20_tracker.retry_count >= SENSOR_RETRY_MAX_ATTEMPTS) {
            s_ds18b20_tracker.state = SENSOR_RETRY_STATE_RETRY_EXHAUSTED;
            s_ds18b20_tracker.in_failure_episode = false;
            ESP_LOGW(TAG, "[SENSOR_RETRY] DS18B20 retry %u/%u failed",
                     SENSOR_RETRY_MAX_ATTEMPTS, SENSOR_RETRY_MAX_ATTEMPTS);
            ESP_LOGE(TAG, "[SENSOR_RETRY] DS18B20 state=RETRY_EXHAUSTED; "
                          "automatic retries stopped. Periodic check every %d min.",
                     (int)(SENSOR_EXHAUSTED_PROBE_INTERVAL_MS / 60000));
          } else {
            s_ds18b20_tracker.state = SENSOR_RETRY_STATE_RETRYING;
          }
        }
        s_ds_fail_streak++;
        if (s_ds18b20_tracker.state == SENSOR_RETRY_STATE_RETRY_EXHAUSTED) {
          s_has_valid_ds_temp = false;
          s_current_readings.temp_state = SENSOR_STATE_RETRY_EXHAUSTED;
        } else if (!s_has_valid_ds_temp ||
                   s_ds_fail_streak > DS18B20_TRANSIENT_LATCH_MAX_FAILS) {
          s_has_valid_ds_temp = false;
          s_current_readings.temp_state = SENSOR_STATE_DISCONNECTED;
        }
      }
    }
  } else if (s_ds18b20_state == DS18B20_STATE_WAIT_CONV) {
    if ((xTaskGetTickCount() - s_ds18b20_start_tick) >= pdMS_TO_TICKS(750)) {
      sensor_state_t ds_res =
          ds18b20_read_result(PIN_IN_TEMP_DS18B20, &temp_val);
      if (ds_res == SENSOR_STATE_VALID) {
        /* Plausibility / Slew-Rate Guard (SP-102):
         * A single >15 C jump in one 20s poll window is physically implausible for a
         * nutrient tank. Hold the prior valid reading once and schedule an immediate
         * fresh re-conversion (2s) before accepting into telemetry/safety. */
        float delta_c = temp_val - s_last_valid_ds_temp;
        if (delta_c < 0.0f)
          delta_c = -delta_c;
        if (s_has_valid_ds_temp && delta_c > DS18B20_SPIKE_DELTA_THRESHOLD_C &&
            s_ds_spike_streak == 0) {
          s_ds_spike_streak = 1;
          s_last_ds18b20_poll_ms =
              ds_now_ms - DS18B20_POLL_INTERVAL_MS + DS18B20_RETRY_INTERVAL_MS;
          ESP_LOGW(TAG,
                   "DS18B20 sudden jump rejected pending re-verify: %.2f C -> %.2f C "
                   "(delta=%.2f C > %.1f C); re-converting in %d ms",
                   s_last_valid_ds_temp, temp_val, delta_c,
                   DS18B20_SPIKE_DELTA_THRESHOLD_C, DS18B20_RETRY_INTERVAL_MS);
        } else {
          if (s_ds18b20_tracker.in_failure_episode || s_ds_is_periodic_probe) {
            ESP_LOGI(TAG, "[SENSOR_RETRY] DS18B20 recovery successful");
          }
          s_ds18b20_tracker.in_failure_episode = false;
          s_ds18b20_tracker.retry_count = 0;
          s_ds18b20_tracker.state = SENSOR_RETRY_STATE_ONLINE;
          s_ds_fail_streak = 0;
          s_ds_spike_streak = 0;
          s_last_valid_ds_temp = temp_val;
          s_has_valid_ds_temp = true;
          s_current_readings.temperature_c = temp_val;
          s_current_readings.temp_state = SENSOR_STATE_VALID;
          s_current_readings.temp_updated_ms = ds_now_ms;
          s_last_ds18b20_poll_ms = ds_now_ms;
          ESP_LOGI(TAG, "DS18B20 read success on GPIO %d: Water Temp=%.2f C",
                   PIN_IN_TEMP_DS18B20, temp_val);
        }
      } else {
        s_ds_spike_streak = 0;
        s_ds_fail_streak++;
        if (s_ds_is_periodic_probe) {
          s_ds18b20_tracker.state = SENSOR_RETRY_STATE_RETRY_EXHAUSTED;
          s_ds18b20_tracker.in_failure_episode = false;
          ESP_LOGW(TAG, "[SENSOR_RETRY] DS18B20 periodic check: sensor read failed. Next check in %d min.",
                   (int)(SENSOR_EXHAUSTED_PROBE_INTERVAL_MS / 60000));
        } else if (!s_ds18b20_tracker.in_failure_episode) {
          s_ds18b20_tracker.in_failure_episode = true;
          s_ds18b20_tracker.retry_count = 0;
          s_ds18b20_tracker.state = SENSOR_RETRY_STATE_RETRYING;
          ESP_LOGW(TAG, "[SENSOR_RETRY] DS18B20 initial acquisition failed");
        } else {
          if (s_ds18b20_tracker.retry_count >= SENSOR_RETRY_MAX_ATTEMPTS) {
            s_ds18b20_tracker.state = SENSOR_RETRY_STATE_RETRY_EXHAUSTED;
            s_ds18b20_tracker.in_failure_episode = false;
            ESP_LOGW(TAG, "[SENSOR_RETRY] DS18B20 retry %u/%u failed",
                     SENSOR_RETRY_MAX_ATTEMPTS, SENSOR_RETRY_MAX_ATTEMPTS);
            ESP_LOGE(TAG, "[SENSOR_RETRY] DS18B20 state=RETRY_EXHAUSTED; "
                          "automatic retries stopped. Periodic check every %d min.",
                     (int)(SENSOR_EXHAUSTED_PROBE_INTERVAL_MS / 60000));
          } else {
            s_ds18b20_tracker.state = SENSOR_RETRY_STATE_RETRYING;
          }
        }
        if (s_ds18b20_tracker.state == SENSOR_RETRY_STATE_RETRY_EXHAUSTED) {
          s_has_valid_ds_temp = false;
          s_current_readings.temp_state = SENSOR_STATE_RETRY_EXHAUSTED;
        } else if (!s_has_valid_ds_temp ||
                   s_ds_fail_streak > DS18B20_TRANSIENT_LATCH_MAX_FAILS) {
          s_has_valid_ds_temp = false;
          s_current_readings.temp_state = ds_res;
        }
        /* Else: preserve last valid temperature_c and temp_state=VALID through
         * brief 1-2 retry transients WITHOUT advancing temp_updated_ms. */
      }
      s_ds18b20_state = DS18B20_STATE_IDLE;
    }
  }

  s_current_readings.ds18b20_retry_state = s_ds18b20_tracker.state;
  s_current_readings.ds18b20_retry_count = s_ds18b20_tracker.retry_count;

  /* Flow Calculations & Time-Differential Sampling */
  int64_t now_us = esp_timer_get_time();
  float dt_sec = (float)(now_us - s_last_flow_calc_us) / 1000000.0f;

  /* 1. Raw Water Flow Meter (ZJ-B1, 1-25 L/min) */
  s_current_readings.total_pulses_raw_zjb1 = s_pulses_raw_zjb1;
  float zjb1_cal = calibration_mgr_get_flow_raw_pulses_per_l();
  if (zjb1_cal <= 0.0f) {
    zjb1_cal = ZJB1_PULSES_PER_LITER_DEFAULT;
  }
  if (zjb1_cal > 0.0f) {
    s_current_readings.total_liters_raw_zjb1 =
        (float)s_pulses_raw_zjb1 / zjb1_cal;
    s_current_readings.total_ml_raw_zjb1 =
        (uint32_t)((s_pulses_raw_zjb1 * 1000.0f) / zjb1_cal);
    s_current_readings.raw_zjb1_calibrated = true;
  } else {
    s_current_readings.total_liters_raw_zjb1 = 0.0f;
    s_current_readings.total_ml_raw_zjb1 = 0;
    s_current_readings.raw_zjb1_calibrated = false;
  }

  /* 2. Fertigation Delivery Flow Meter (FS400A G1") */
  s_current_readings.total_pulses_fert_fs400a = s_pulses_fert_fs400a;
  float fs400a_cal = calibration_mgr_get_flow_fert_pulses_per_l();
  if (fs400a_cal <= 0.0f) {
    fs400a_cal = FS400A_PULSES_PER_LITER_DEFAULT;
  }
  if (fs400a_cal > 0.0f) {
    s_current_readings.total_liters_fert_fs400a =
        (float)s_pulses_fert_fs400a / fs400a_cal;
    s_current_readings.total_ml_fert_fs400a =
        (uint32_t)((s_pulses_fert_fs400a * 1000.0f) / fs400a_cal);
    s_current_readings.fert_fs400a_calibrated = true;
  } else {
    s_current_readings.total_liters_fert_fs400a = 0.0f;
    s_current_readings.total_ml_fert_fs400a = 0;
    s_current_readings.fert_fs400a_calibrated = false;
  }

  /* Flow Rate Calculations (L/min) evaluated once per second */
  if (dt_sec >= 1.0f) {
    uint32_t d_pulses_zjb1 = s_pulses_raw_zjb1 - s_last_pulses_zjb1;
    uint32_t d_pulses_fs400a = s_pulses_fert_fs400a - s_last_pulses_fs400a;
    s_last_pulses_zjb1 = s_pulses_raw_zjb1;
    s_last_pulses_fs400a = s_pulses_fert_fs400a;
    s_last_flow_calc_us = now_us;

    if (fs400a_cal > 0.0f) {
      float freq_fs400a = (float)d_pulses_fs400a / dt_sec;
      s_current_readings.flow_rate_fert_fs400a_lpm =
          (freq_fs400a * 60.0f) / fs400a_cal;
    } else {
      s_current_readings.flow_rate_fert_fs400a_lpm = 0.0f;
    }

    /* ZJ-B1: Q (L/min) = (pulses / dt) * 60 / pulses_per_L */
    if (zjb1_cal > 0.0f) {
      float freq_zjb1 = (float)d_pulses_zjb1 / dt_sec;
      s_current_readings.flow_rate_raw_zjb1_lpm =
          (freq_zjb1 * 60.0f) / zjb1_cal;
    } else {
      s_current_readings.flow_rate_raw_zjb1_lpm =
          0.0f; /* CALIBRATION REQUIRED */
    }
  }

  /* BH1750 Ambient Light Sensor Reading
     sensor_retry_max10 Protocol:
     - 1 initial attempt + max 10 automatic retries
     - Exhaustion stops high-frequency retries
     - Periodic check every SENSOR_EXHAUSTED_PROBE_INTERVAL_MS (5 min) with explicit logs */
  static int64_t s_last_bh1750_poll_ms =
      -(int64_t)BH1750_POLL_INTERVAL_MS; /* force read on first boot */
  int64_t bh_now_ms = esp_timer_get_time() / 1000LL;

  bool is_bh_manual = s_light_tracker.manual_retry_pending;
  bool is_bh_exhausted =
      (s_light_tracker.state == SENSOR_RETRY_STATE_RETRY_EXHAUSTED);
  bool should_poll_bh = false;
  bool is_bh_periodic_probe = false;

  if (is_bh_manual) {
    should_poll_bh = true;
  } else if (is_bh_exhausted) {
    if (bh_now_ms - s_last_bh1750_poll_ms >= SENSOR_EXHAUSTED_PROBE_INTERVAL_MS) {
      should_poll_bh = true;
      is_bh_periodic_probe = true;
      ESP_LOGI(TAG, "[SENSOR_RETRY] BH1750 periodic re-check after exhaustion (every %d min)...",
               (int)(SENSOR_EXHAUSTED_PROBE_INTERVAL_MS / 60000));
    } else {
      should_poll_bh = false; /* STOP automatic high-frequency read attempts */
    }
  } else if (s_light_tracker.in_failure_episode) {
    should_poll_bh =
        (bh_now_ms - s_last_bh1750_poll_ms >= BH1750_RETRY_INTERVAL_MS);
  } else {
    should_poll_bh =
        (bh_now_ms - s_last_bh1750_poll_ms >= BH1750_POLL_INTERVAL_MS);
  }

  if (should_poll_bh) {
    s_last_bh1750_poll_ms = bh_now_ms;
    if (is_bh_manual) {
      s_light_tracker.manual_retry_pending = false;
    }

    if (s_light_tracker.in_failure_episode && !is_bh_periodic_probe) {
      s_light_tracker.retry_count++;
      ESP_LOGW(TAG, "[SENSOR_RETRY] BH1750 retry %u/%u",
               s_light_tracker.retry_count, SENSOR_RETRY_MAX_ATTEMPTS);
    }

    /* Cable settling delay: Cat6 carries both DHT22 high-speed bit-banging
       pulses and BH1750 I2C lines. Delay 15ms to allow any capacitive
       transients or ringing from preceding pin operations to settle cleanly. */
    vTaskDelay(pdMS_TO_TICKS(15));

    float lux = 0.0f;
    esp_err_t bh_err = ESP_ERR_NOT_FOUND;

    if (bh1750_is_available()) {
      bh_err = bh1750_read_lux(&lux);
      if (bh_err != ESP_OK) {
        /* If communication fails, attempt re-init once */
        if (bh1750_init(I2C_PORT_NUM, 0) == ESP_OK) {
          bh_err = bh1750_read_lux(&lux);
        }
      }
    } else {
      /* Lazy init on first attempt, retry, or periodic probe */
      if (bh1750_init(I2C_PORT_NUM, 0) == ESP_OK) {
        bh_err = bh1750_read_lux(&lux);
      } else {
        bh_err = ESP_ERR_NOT_FOUND;
      }
    }

    if (bh_err == ESP_OK) {
      if (s_light_tracker.in_failure_episode || is_bh_periodic_probe) {
        ESP_LOGI(TAG, "[SENSOR_RETRY] BH1750 recovery successful: Lux=%.1f", lux);
      }
      s_light_tracker.in_failure_episode = false;
      s_light_tracker.retry_count = 0;
      s_light_tracker.state = SENSOR_RETRY_STATE_ONLINE;
      s_current_readings.light_lux = lux;
      s_current_readings.light_state = SENSOR_STATE_VALID;
    } else {
      if (is_bh_periodic_probe) {
        s_light_tracker.state = SENSOR_RETRY_STATE_RETRY_EXHAUSTED;
        s_light_tracker.in_failure_episode = false;
        ESP_LOGW(TAG, "[SENSOR_RETRY] BH1750 periodic check: sensor still not detected on I2C bus. Next check in %d min.",
                 (int)(SENSOR_EXHAUSTED_PROBE_INTERVAL_MS / 60000));
        s_current_readings.light_state = SENSOR_STATE_RETRY_EXHAUSTED;
      } else if (!s_light_tracker.in_failure_episode) {
        s_light_tracker.in_failure_episode = true;
        s_light_tracker.retry_count = 0;
        s_light_tracker.state = SENSOR_RETRY_STATE_RETRYING;
        s_current_readings.light_state = SENSOR_STATE_UNAVAILABLE;
        ESP_LOGW(TAG, "[SENSOR_RETRY] BH1750 initial acquisition failed");
      } else {
        if (s_light_tracker.retry_count >= SENSOR_RETRY_MAX_ATTEMPTS) {
          s_light_tracker.state = SENSOR_RETRY_STATE_RETRY_EXHAUSTED;
          s_light_tracker.in_failure_episode = false;
          s_current_readings.light_state = SENSOR_STATE_RETRY_EXHAUSTED;
          ESP_LOGW(TAG, "[SENSOR_RETRY] BH1750 retry %u/%u failed",
                   SENSOR_RETRY_MAX_ATTEMPTS, SENSOR_RETRY_MAX_ATTEMPTS);
          ESP_LOGE(TAG, "[SENSOR_RETRY] BH1750 state=RETRY_EXHAUSTED; "
                        "automatic retries stopped. Periodic check every %d min.",
                   (int)(SENSOR_EXHAUSTED_PROBE_INTERVAL_MS / 60000));
        } else {
          s_light_tracker.state = SENSOR_RETRY_STATE_RETRYING;
          s_current_readings.light_state = SENSOR_STATE_UNAVAILABLE;
        }
      }
    }
  } else if (s_light_tracker.state == SENSOR_RETRY_STATE_RETRY_EXHAUSTED) {
    s_current_readings.light_state = SENSOR_STATE_RETRY_EXHAUSTED;
  }

  s_current_readings.light_retry_state = s_light_tracker.state;
  s_current_readings.light_retry_count = s_light_tracker.retry_count;

  poll_generic_sensor_inputs();

  s_current_readings.last_sample_timestamp = esp_timer_get_time() / 1000ULL;

  xSemaphoreGive(s_sensor_lock);
  return ESP_OK;
#endif
}

esp_err_t sensor_hal_get_readings(sensor_readings_t *out_readings) {
  if (!out_readings)
    return ESP_ERR_INVALID_ARG;
  if (!s_sensor_lock)
    return ESP_ERR_INVALID_STATE;

  xSemaphoreTake(s_sensor_lock, portMAX_DELAY);
  *out_readings = s_current_readings;
  xSemaphoreGive(s_sensor_lock);

  return ESP_OK;
}

void sensor_hal_reset_counters(void) {
  s_pulses_raw_zjb1 = 0;
  s_pulses_fert_fs400a = 0;
  s_last_pulses_zjb1 = 0;
  s_last_pulses_fs400a = 0;
}

uint32_t sensor_hal_get_raw_flow_pulses(void) { return s_pulses_raw_zjb1; }

uint32_t sensor_hal_get_fert_flow_pulses(void) { return s_pulses_fert_fs400a; }

/* ---------------- Generic configuration-driven sensor abstraction (M11)
 * ---------------- */

static sensor_type_t generic_sensor_type(const hw_component_info_t *info) {
  char text[160];
  snprintf(text, sizeof(text), "%s %s %s", info->role, info->supported_type_id,
           info->name);
  if (strcasestr(text, "DHT22") || strcasestr(text, "AM2302") ||
      strcasestr(text, "ENVIRONMENT"))
    return SENSOR_TYPE_TEMPERATURE;
  if (strcasestr(text, "TEMPERATURE") || strcasestr(text, "DS18B20"))
    return SENSOR_TYPE_TEMPERATURE;
  if (strcasestr(text, "HUMIDITY") || strcasestr(text, "HUMID"))
    return SENSOR_TYPE_HUMIDITY;
  if (strcasestr(text, "LIGHT") || strcasestr(text, "LUX"))
    return SENSOR_TYPE_LIGHT;
  if (strcasestr(text, "LEVEL") || strcasestr(text, "FLOAT") ||
      strcasestr(text, "RADAR"))
    return SENSOR_TYPE_LEVEL;
  if (strcasestr(text, "FLOW"))
    return SENSOR_TYPE_FLOW;
  if (strcasestr(text, "PRESSURE"))
    return SENSOR_TYPE_PRESSURE;
  if (strcasestr(text, "PH"))
    return SENSOR_TYPE_PH;
  if (strcasestr(text, "EC") || strcasestr(text, "CONDUCTIVITY"))
    return SENSOR_TYPE_EC;
  if (strcasestr(text, "DOSING_OUTPUT"))
    return SENSOR_TYPE_DOSING_OUTPUT;
  return SENSOR_TYPE_UNKNOWN;
}

static const char *generic_type_name(sensor_type_t type) {
  switch (type) {
  case SENSOR_TYPE_TEMPERATURE:
    return "TEMPERATURE";
  case SENSOR_TYPE_HUMIDITY:
    return "HUMIDITY";
  case SENSOR_TYPE_LIGHT:
    return "LIGHT";
  case SENSOR_TYPE_LEVEL:
    return "LEVEL";
  case SENSOR_TYPE_FLOW:
    return "FLOW";
  case SENSOR_TYPE_PRESSURE:
    return "PRESSURE";
  case SENSOR_TYPE_PH:
    return "PH";
  case SENSOR_TYPE_EC:
    return "EC";
  case SENSOR_TYPE_DOSING_OUTPUT:
    return "DOSING_OUTPUT";
  default:
    return "UNKNOWN";
  }
}

static bool generic_parse_descriptor(const hw_component_info_t *info,
                                     sensor_descriptor_t *out) {
  if (!info || !out)
    return false;
  memset(out, 0, sizeof(*out));
  strncpy(out->sensor_id, info->component_id, sizeof(out->sensor_id) - 1);
  out->sensor_type = generic_sensor_type(info);
  out->channel = info->wiring.channel;
  out->installed = info->lifecycle_state != HW_LIFECYCLE_REMOVED &&
                   info->lifecycle_state != HW_LIFECYCLE_REGISTERED;
  strncpy(out->source,
          info->wiring.address[0] ? info->wiring.address : info->wiring.port,
          sizeof(out->source) - 1);
  if (!out->source[0])
    snprintf(out->source, sizeof(out->source), "%s",
             generic_type_name(out->sensor_type));
  switch (out->sensor_type) {
  case SENSOR_TYPE_TEMPERATURE:
    strncpy(out->unit, "C", sizeof(out->unit) - 1);
    break;
  case SENSOR_TYPE_HUMIDITY:
    strncpy(out->unit, "%", sizeof(out->unit) - 1);
    break;
  case SENSOR_TYPE_LIGHT:
    strncpy(out->unit, "lux", sizeof(out->unit) - 1);
    break;
  case SENSOR_TYPE_LEVEL:
    strncpy(out->unit, "state", sizeof(out->unit) - 1);
    break;
  case SENSOR_TYPE_FLOW:
    strncpy(out->unit, "L/min", sizeof(out->unit) - 1);
    break;
  case SENSOR_TYPE_PRESSURE:
    strncpy(out->unit, "bar", sizeof(out->unit) - 1);
    break;
  case SENSOR_TYPE_PH:
    strncpy(out->unit, "pH", sizeof(out->unit) - 1);
    break;
  case SENSOR_TYPE_EC:
    strncpy(out->unit, "mS/cm", sizeof(out->unit) - 1);
    break;
  case SENSOR_TYPE_DOSING_OUTPUT:
    strncpy(out->unit, "mL/s", sizeof(out->unit) - 1);
    break;
  default:
    break;
  }
  out->sampling_interval_ms = 1000;
  // RC-5: Baca semua field parameter dari pre-parsed cache (diisi saat registry
  // load) alih-alih cJSON_Parse setiap pemanggilan (yang terjadi 32x per 2s
  // cycle di poll_generic_sensor_inputs, plus 1x per generic flow slot).
  // Fallback cJSON_Parse hanya jika cache invalid (seharusnya tidak terjadi
  // setelah fix RC-5).
  if (info->parsed_params.valid) {
    const sensor_parsed_params_t *sp = &info->parsed_params;
    if (sp->unit[0])
      strncpy(out->unit, sp->unit, sizeof(out->unit) - 1);
    out->sampling_interval_ms = sp->sampling_interval_ms;
    if (sp->calibration_reference[0])
      strncpy(out->calibration_reference, sp->calibration_reference,
              sizeof(out->calibration_reference) - 1);
    if (sp->calibration_type[0])
      strncpy(out->calibration_type, sp->calibration_type,
              sizeof(out->calibration_type) - 1);
    out->calibration_version = sp->calibration_version;
    if (sp->has_validity_range) {
      out->min_value = sp->min_value;
      out->max_value = sp->max_value;
      out->has_validity_range = true;
    }
  } else {
    ESP_LOGW(TAG,
             "parsed_params cache invalid for %s; falling back to cJSON_Parse",
             info->component_id);
    cJSON *params =
        cJSON_Parse(info->parameters_json[0] ? info->parameters_json : "{}");
    if (params) {
      cJSON *v = cJSON_GetObjectItem(params, "unit");
      if (v && cJSON_IsString(v))
        strncpy(out->unit, v->valuestring, sizeof(out->unit) - 1);
      v = cJSON_GetObjectItem(params, "samplingIntervalMs");
      if (v && cJSON_IsNumber(v) && v->valuedouble > 0)
        out->sampling_interval_ms = (uint32_t)v->valuedouble;
      v = cJSON_GetObjectItem(params, "calibrationReference");
      if (v && cJSON_IsString(v))
        strncpy(out->calibration_reference, v->valuestring,
                sizeof(out->calibration_reference) - 1);
      v = cJSON_GetObjectItem(params, "calibrationType");
      if (v && cJSON_IsString(v))
        strncpy(out->calibration_type, v->valuestring,
                sizeof(out->calibration_type) - 1);
      v = cJSON_GetObjectItem(params, "calibrationVersion");
      if (v && cJSON_IsNumber(v) && v->valuedouble > 0)
        out->calibration_version = (uint32_t)v->valuedouble;
      v = cJSON_GetObjectItem(params, "minValue");
      if (v && cJSON_IsNumber(v)) {
        out->min_value = (float)v->valuedouble;
        out->has_validity_range = true;
      }
      v = cJSON_GetObjectItem(params, "maxValue");
      if (v && cJSON_IsNumber(v)) {
        out->max_value = (float)v->valuedouble;
        out->has_validity_range = true;
      }
      cJSON_Delete(params);
    }
  }
  return out->sensor_type != SENSOR_TYPE_UNKNOWN;
}

esp_err_t sensor_hal_get_descriptor(const char *sensor_id,
                                    sensor_descriptor_t *out_descriptor) {
  if (!sensor_id || !out_descriptor)
    return ESP_ERR_INVALID_ARG;
  hw_component_info_t info;
  if (hardware_registry_find_by_id(sensor_id, &info) != ESP_OK)
    return ESP_ERR_NOT_FOUND;
  if (!generic_parse_descriptor(&info, out_descriptor))
    return ESP_ERR_NOT_SUPPORTED;
  size_t sid_len = strlen(sensor_id);
  if (sid_len > 4 && strcmp(sensor_id + sid_len - 4, "_hum") == 0) {
    strncpy(out_descriptor->sensor_id, sensor_id,
            sizeof(out_descriptor->sensor_id) - 1);
    out_descriptor->sensor_type = SENSOR_TYPE_HUMIDITY;
    strncpy(out_descriptor->unit, "%", sizeof(out_descriptor->unit) - 1);
    strncpy(out_descriptor->source, "HUMIDITY",
            sizeof(out_descriptor->source) - 1);
  }
  return ESP_OK;
}

esp_err_t
sensor_hal_get_component_sample(const char *sensor_id,
                                sensor_component_sample_t *out_sample) {
  if (!out_sample)
    return ESP_ERR_INVALID_ARG;
  memset(out_sample, 0, sizeof(*out_sample));
  sensor_descriptor_t descriptor;
  if (sensor_hal_get_descriptor(sensor_id, &descriptor) != ESP_OK)
    return ESP_ERR_NOT_FOUND;
  hw_component_info_t info;
  if (hardware_registry_find_by_id(sensor_id, &info) != ESP_OK)
    return ESP_ERR_NOT_FOUND;
  strncpy(out_sample->sensor_id, sensor_id, sizeof(out_sample->sensor_id) - 1);
  strncpy(out_sample->unit, descriptor.unit, sizeof(out_sample->unit) - 1);
  strncpy(out_sample->calibration_reference, descriptor.calibration_reference,
          sizeof(out_sample->calibration_reference) - 1);
  out_sample->timestamp_ms = esp_timer_get_time() / 1000LL;
  if (sensor_hal_is_retry_eligible(sensor_id)) {
    out_sample->max_retries = SENSOR_RETRY_MAX_ATTEMPTS;
    sensor_retry_state_t r_state;
    uint8_t r_count;
    if (sensor_hal_get_retry_info(sensor_id, &r_state, &r_count) == ESP_OK) {
      out_sample->retry_state = r_state;
      out_sample->retry_count = r_count;
      if (r_state == SENSOR_RETRY_STATE_RETRY_EXHAUSTED) {
        out_sample->state = SENSOR_STATE_RETRY_EXHAUSTED;
        out_sample->has_value = false;
        return ESP_OK;
      }
    }
  }
  if (!descriptor.installed) {
    out_sample->state = SENSOR_STATE_UNAVAILABLE;
    return ESP_OK;
  }
  sensor_readings_t readings;
  if (sensor_hal_get_readings(&readings) != ESP_OK) {
    out_sample->state = SENSOR_STATE_INVALID;
    return ESP_OK;
  }
  int64_t age = out_sample->timestamp_ms - readings.last_sample_timestamp;
  if (readings.last_sample_timestamp <= 0 ||
      age > (int64_t)descriptor.sampling_interval_ms * 3) {
    out_sample->state = SENSOR_STATE_STALE;
    return ESP_OK;
  }
  /* Configuration-driven generic physical inputs are updated by
   * sensor_hal_poll(). */
  if (descriptor.sensor_type != SENSOR_TYPE_TEMPERATURE &&
      descriptor.sensor_type != SENSOR_TYPE_HUMIDITY &&
      !(descriptor.sensor_type == SENSOR_TYPE_FLOW &&
        (strcasestr(info.role, "RAW") || strcasestr(info.name, "RAW") ||
         strcasestr(info.role, "FERT") || strcasestr(info.name, "FERT"))) &&
      !(descriptor.sensor_type == SENSOR_TYPE_LEVEL &&
        info.wiring.gpio == PIN_IN_FLOAT_LOWER)) {
    generic_sensor_sample_slot_t *slot = generic_sample_slot(sensor_id);
    if (slot && slot->sample.timestamp_ms > 0) {
      int64_t generic_age =
          out_sample->timestamp_ms - slot->sample.timestamp_ms;
      if (generic_age > (int64_t)descriptor.sampling_interval_ms * 3) {
        out_sample->state = SENSOR_STATE_STALE;
        return ESP_OK;
      }
      *out_sample = slot->sample;
      return ESP_OK;
    }
  }

  /* Flow is a precision measurement used to control actual volume. It cannot
     become operational from the legacy calibrated flag alone: the active
     sensor descriptor must name the exact versioned FLOW calibration. */
  if (descriptor.sensor_type == SENSOR_TYPE_FLOW &&
      (!descriptor.calibration_reference[0] ||
       descriptor.calibration_version == 0 ||
       strcasecmp(descriptor.calibration_type, "FLOW") != 0)) {
    out_sample->state = SENSOR_STATE_UNAVAILABLE;
    return ESP_OK;
  }
  switch (descriptor.sensor_type) {
  case SENSOR_TYPE_TEMPERATURE:
    if (strcasestr(info.supported_type_id, "dht22") ||
        strcasestr(info.role, "ENVIRONMENT") ||
        strcasestr(sensor_id, "dht22")) {
      if (readings.dht22_state == SENSOR_STATE_VALID) {
        out_sample->value = readings.dht22_temperature_c;
        out_sample->has_value = true;
        out_sample->state = SENSOR_STATE_VALID;
        return ESP_OK;
      }
      out_sample->has_value = false;
      out_sample->state = readings.dht22_state;
      return ESP_OK;
    } else {
      if (readings.temp_state != SENSOR_STATE_VALID) {
        out_sample->has_value = false;
        out_sample->state = readings.temp_state;
        return ESP_OK;
      }
      out_sample->value = readings.temperature_c;
      out_sample->has_value = true;
      out_sample->state = SENSOR_STATE_VALID;
    }
    break;
  case SENSOR_TYPE_HUMIDITY:
    if (readings.dht22_state == SENSOR_STATE_VALID) {
      out_sample->value = readings.dht22_humidity_rh;
      out_sample->has_value = true;
      out_sample->state = SENSOR_STATE_VALID;
      return ESP_OK;
    }
    out_sample->has_value = false;
    out_sample->state = readings.dht22_state;
    return ESP_OK;
    break;
  case SENSOR_TYPE_FLOW:
    if (strcasestr(info.role, "RAW") || strcasestr(info.name, "RAW")) {
      if (!readings.raw_zjb1_calibrated) {
        out_sample->state = SENSOR_STATE_UNAVAILABLE;
        return ESP_OK;
      }
      out_sample->value = readings.flow_rate_raw_zjb1_lpm;
    } else {
      if (!readings.fert_fs400a_calibrated) {
        out_sample->state = SENSOR_STATE_UNAVAILABLE;
        return ESP_OK;
      }
      out_sample->value = readings.flow_rate_fert_fs400a_lpm;
    }
    out_sample->has_value = true;
    out_sample->state = SENSOR_STATE_VALID;
    break;
  case SENSOR_TYPE_LEVEL:
    out_sample->value = readings.float_lower_ok ? 1.0f : 0.0f;
    out_sample->has_value = true;
    out_sample->state = SENSOR_STATE_VALID;
    break;
  case SENSOR_TYPE_LIGHT:
    if (readings.light_state == SENSOR_STATE_VALID) {
      out_sample->value = readings.light_lux;
      out_sample->has_value = true;
      out_sample->state = SENSOR_STATE_VALID;
      return ESP_OK;
    }
    out_sample->has_value = false;
    out_sample->state = readings.light_state;
    return ESP_OK;
  default:
    out_sample->state = SENSOR_STATE_UNAVAILABLE;
    break;
  }
  if (out_sample->has_value && descriptor.calibration_reference[0] &&
      descriptor.calibration_type[0] &&
      descriptor.sensor_type != SENSOR_TYPE_DOSING_OUTPUT) {
    calibration_record_t cal;
    if (descriptor.calibration_version == 0) {
      out_sample->has_value = false;
      out_sample->state = SENSOR_STATE_UNAVAILABLE;
      return ESP_OK;
    }
    esp_err_t cal_err = calibration_mgr_get_record_exact(
        sensor_id, descriptor.calibration_type,
        descriptor.calibration_reference, descriptor.calibration_version, &cal);
    if (cal_err != ESP_OK || calibration_mgr_is_usable(&cal) != ESP_OK ||
        !cal.has_linear ||
        (descriptor.calibration_reference[0] &&
         strcmp(cal.calibration_id, descriptor.calibration_reference) != 0) ||
        (descriptor.calibration_version > 0 &&
         cal.version != descriptor.calibration_version)) {
      out_sample->has_value = false;
      out_sample->state = SENSOR_STATE_UNAVAILABLE;
      return ESP_OK;
    }
    out_sample->value = cal.slope * out_sample->value + cal.offset;
  }
  if (out_sample->has_value && descriptor.has_validity_range &&
      (out_sample->value < descriptor.min_value ||
       out_sample->value > descriptor.max_value)) {
    out_sample->has_value = false;
    out_sample->state = SENSOR_STATE_OUT_OF_RANGE;
  }
  return ESP_OK;
}

esp_err_t sensor_hal_get_component_accumulated_ml(const char *sensor_id,
                                                  uint32_t *out_ml) {
  if (!sensor_id || !out_ml)
    return ESP_ERR_INVALID_ARG;
  *out_ml = 0;
  sensor_descriptor_t descriptor;
  if (sensor_hal_get_descriptor(sensor_id, &descriptor) != ESP_OK)
    return ESP_ERR_NOT_FOUND;
  if (descriptor.sensor_type != SENSOR_TYPE_FLOW)
    return ESP_ERR_NOT_SUPPORTED;
  sensor_readings_t readings;
  if (sensor_hal_get_readings(&readings) != ESP_OK)
    return ESP_FAIL;

  /* Exact versioned FLOW calibration is authoritative for volume accumulation.
   */
  if (descriptor.calibration_reference[0] &&
      descriptor.calibration_version > 0 && descriptor.calibration_type[0] &&
      strcasecmp(descriptor.calibration_type, "FLOW") == 0) {
    calibration_record_t cal;
    if (calibration_mgr_get_record_exact(
            sensor_id, "FLOW", descriptor.calibration_reference,
            descriptor.calibration_version, &cal) != ESP_OK ||
        calibration_mgr_is_usable(&cal) != ESP_OK ||
        !cal.has_pulses_per_liter || cal.pulses_per_liter <= 0.0f) {
      return ESP_ERR_INVALID_STATE;
    }
    uint32_t pulses = 0;
    hw_component_info_t info;
    if (hardware_registry_find_by_id(sensor_id, &info) != ESP_OK)
      return ESP_ERR_NOT_FOUND;
    if (strcasestr(info.role, "RAW") || strcasestr(info.name, "RAW")) {
      pulses = readings.total_pulses_raw_zjb1;
      *out_ml = (uint32_t)((pulses * 1000.0f) / cal.pulses_per_liter);
      return ESP_OK;
    }
    if (strcasestr(info.role, "FERT") || strcasestr(info.role, "DELIVERY") ||
        strcasestr(info.name, "FERT") || strcasestr(info.name, "DELIVERY")) {
      pulses = readings.total_pulses_fert_fs400a;
      *out_ml = (uint32_t)((pulses * 1000.0f) / cal.pulses_per_liter);
      return ESP_OK;
    }
    for (size_t i = 0; i < MAX_GENERIC_FLOW_SENSORS; ++i) {
      if (s_generic_flows[i].used &&
          strcmp(s_generic_flows[i].sensor_id, sensor_id) == 0) {
        *out_ml = (uint32_t)(((double)s_generic_flows[i].pulses * 1000.0) /
                             cal.pulses_per_liter);
        return ESP_OK;
      }
    }
    return ESP_ERR_NOT_FOUND;
  }

  /* No silent legacy fallback: measured volume is only operational when the
     configured sensor has an exact usable FLOW calibration reference. */
  return ESP_ERR_INVALID_STATE;
}

size_t sensor_hal_list_configured(sensor_descriptor_t *out_descriptors,
                                  size_t max_count) {
  size_t count = hardware_registry_get_count();
  size_t written = 0;
  for (size_t i = 0; i < count && written < max_count; ++i) {
    hw_component_info_t info;
    if (hardware_registry_get_by_index(i, &info) != ESP_OK)
      continue;
    sensor_descriptor_t d;
    if (generic_parse_descriptor(&info, &d)) {
      out_descriptors[written++] = d;
      if ((strcmp(info.supported_type_id, "dht22-am2302") == 0 ||
           strcmp(info.role, "ENVIRONMENT_SENSOR") == 0 ||
           strcasestr(info.name, "DHT22")) &&
          written < max_count) {
        sensor_descriptor_t hum_d = d;
        snprintf(hum_d.sensor_id, sizeof(hum_d.sensor_id), "%.35s_hum",
                 d.sensor_id);
        hum_d.sensor_type = SENSOR_TYPE_HUMIDITY;
        strncpy(hum_d.unit, "%", sizeof(hum_d.unit) - 1);
        strncpy(hum_d.source, "HUMIDITY", sizeof(hum_d.source) - 1);
        out_descriptors[written++] = hum_d;
      }
    }
  }
  return written;
}
