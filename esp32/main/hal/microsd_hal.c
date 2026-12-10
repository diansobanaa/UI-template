#include "hal/microsd_hal.h"
#include "config/pin_config.h"
#include "config/system_config.h"
#include "driver/gpio.h"
#include "driver/sdspi_host.h"
#include "driver/spi_common.h"
#include "esp_err.h"
#include "esp_log.h"
#include "esp_system.h"
#include "esp_vfs_fat.h"
#include "hal/tft_hal.h"
#include "nvs.h"
#include "nvs_flash.h"
#include "sdmmc_cmd.h"

#include "esp_timer.h"
#include "freertos/FreeRTOS.h"
#include "freertos/queue.h"
#include "freertos/semphr.h"
#include "freertos/task.h"

#include <errno.h>
#include <stdio.h>
#include <string.h>
#include <sys/stat.h>
#include <unistd.h>

static const char *TAG = "MICROSD_HAL";
static bool s_microsd_mounted = false;
static bool s_microsd_detected = false;
static bool s_format_in_progress = false;
static volatile microsd_state_t s_sd_state = SD_STATE_UNINITIALIZED;
static int64_t s_last_flush_us = 0;
static esp_err_t s_last_flush_ret = ESP_OK;
static char s_last_format_result[16] = {0};
static char s_last_format_error[64] = {0};
static SemaphoreHandle_t s_microsd_lock = NULL;
static int s_sd_lock_depth = 0;

#if FEATURE_MICROSD_ENABLED
static sdmmc_card_t *s_card = NULL;
static spi_device_handle_t s_dummy_clk_dev = NULL;

/**
 * @brief Send 10 bytes (80 clocks) of 0xFF on SPI2_HOST with BOTH TFT_CS and
 * MICROSD_CS de-asserted (HIGH) so the SD card / EasyWare adapter cleanly
 * finishes any pending clock edge & tri-states before the next SDSPI command.
 */
static void microsd_flush_dummy_clocks(void) {
  if (!s_dummy_clk_dev)
    return;
  DMA_ATTR static uint8_t ff_buf[10] = {0xFF, 0xFF, 0xFF, 0xFF, 0xFF,
                                        0xFF, 0xFF, 0xFF, 0xFF, 0xFF};
  /* Static internal-SRAM transaction descriptor: never lives on PSRAM stack */
  static spi_transaction_t s_dummy_trans;
  memset(&s_dummy_trans, 0, sizeof(s_dummy_trans));
  s_dummy_trans.length = sizeof(ff_buf) * 8;
  s_dummy_trans.tx_buffer = ff_buf;
  s_last_flush_ret =
      spi_device_polling_transmit(s_dummy_clk_dev, &s_dummy_trans);
  s_last_flush_us = esp_timer_get_time();
}

/* SD-DIAG: linker --wrap of sdmmc_read/write_sectors (see main/CMakeLists.txt).
 * Every low-level sector failure is attributed (task, sector, lock depth, TFT
 * state, CS levels, elapsed time). The original ESP-IDF error lines are NOT
 * suppressed. One recovery attempt (80 dummy clocks + same sector re-issue) is
 * made and its result logged explicitly, so a retry is never hidden. */
esp_err_t __real_sdmmc_read_sectors(sdmmc_card_t *card, void *dst,
                                    size_t start_sector, size_t sector_count);
esp_err_t __real_sdmmc_write_sectors(sdmmc_card_t *card, const void *src,
                                     size_t start_sector, size_t sector_count);
static uint32_t s_diag_read_fail = 0, s_diag_write_fail = 0,
                s_diag_retry_ok = 0;

static void sd_diag_log(const char *op, esp_err_t r, size_t sector, size_t n,
                        int64_t dt_us) {
  ESP_LOGW(TAG,
           "[SD_DIAG] %s FAIL 0x%x sector=%u n=%u task=%s lock_depth=%d "
           "tft_state=%d cs_tft=%d cs_sd=%d dt_ms=%lld flush_age_ms=%lld "
           "totals r=%lu w=%lu retry_ok=%lu",
           op, r, (unsigned)sector, (unsigned)n, pcTaskGetName(NULL),
           s_sd_lock_depth, (int)tft_hal_get_state(),
           gpio_get_level((gpio_num_t)PIN_TFT_CS),
           gpio_get_level((gpio_num_t)PIN_MICROSD_CS),
           (long long)(dt_us / 1000),
           (long long)((esp_timer_get_time() - s_last_flush_us) / 1000),
           (unsigned long)s_diag_read_fail, (unsigned long)s_diag_write_fail,
           (unsigned long)s_diag_retry_ok);
}

esp_err_t __wrap_sdmmc_read_sectors(sdmmc_card_t *card, void *dst,
                                    size_t start_sector, size_t sector_count) {
  int64_t t0 = esp_timer_get_time();
  esp_err_t r =
      __real_sdmmc_read_sectors(card, dst, start_sector, sector_count);
  if (r == ESP_OK)
    return r;
  s_diag_read_fail++;
  sd_diag_log("READ", r, start_sector, sector_count, esp_timer_get_time() - t0);
  microsd_flush_dummy_clocks();
  r = __real_sdmmc_read_sectors(card, dst, start_sector, sector_count);
  if (r == ESP_OK)
    s_diag_retry_ok++;
  ESP_LOGW(TAG, "[SD_DIAG] READ RETRY sector=%u -> %s (0x%x)",
           (unsigned)start_sector, r == ESP_OK ? "RECOVERED" : "FAILED", r);
  return r;
}

esp_err_t __wrap_sdmmc_write_sectors(sdmmc_card_t *card, const void *src,
                                     size_t start_sector, size_t sector_count) {
  int64_t t0 = esp_timer_get_time();
  esp_err_t r =
      __real_sdmmc_write_sectors(card, src, start_sector, sector_count);
  if (r == ESP_OK)
    return r;
  s_diag_write_fail++;
  sd_diag_log("WRITE", r, start_sector, sector_count,
              esp_timer_get_time() - t0);
  microsd_flush_dummy_clocks();
  r = __real_sdmmc_write_sectors(card, src, start_sector, sector_count);
  if (r == ESP_OK)
    s_diag_retry_ok++;
  ESP_LOGW(TAG, "[SD_DIAG] WRITE RETRY sector=%u -> %s (0x%x)",
           (unsigned)start_sector, r == ESP_OK ? "RECOVERED" : "FAILED", r);
  return r;
}

microsd_state_t microsd_hal_get_state(void) { return s_sd_state; }
void microsd_hal_set_state(microsd_state_t state) { s_sd_state = state; }

typedef struct {
  microsd_owner_fn_t fn;
  void *ctx;
  esp_err_t result;
  SemaphoreHandle_t done_sem;
} sd_owner_req_t;

static QueueHandle_t s_sd_owner_queue = NULL;
static TaskHandle_t s_sd_owner_task = NULL;

static void sd_owner_worker_task(void *arg) {
  (void)arg;
  sd_owner_req_t *req = NULL;
  ESP_LOGI(TAG, "Single-owner SD worker task started on Core 0.");
  while (1) {
    if (xQueueReceive(s_sd_owner_queue, &req, portMAX_DELAY) == pdTRUE && req) {
      int64_t t0 = esp_timer_get_time();
      microsd_hal_lock();
      req->result = req->fn ? req->fn(req->ctx) : ESP_ERR_INVALID_ARG;
      microsd_hal_unlock();
      int64_t t1 = esp_timer_get_time();
      if (req->result != ESP_OK) {
        ESP_LOGW(TAG,
                 "[SD_OWNER] op failed (0x%x) task=%s sd_state=%d tft_state=%d "
                 "cs_tft=%d cs_sd=%d flush_ret=0x%x flush_us=%lld t0=%lld "
                 "t1=%lld dt=%lld",
                 req->result, pcTaskGetName(NULL), (int)s_sd_state,
                 (int)tft_hal_get_state(),
                 gpio_get_level((gpio_num_t)PIN_TFT_CS),
                 gpio_get_level((gpio_num_t)PIN_MICROSD_CS), s_last_flush_ret,
                 (long long)s_last_flush_us, (long long)t0, (long long)t1,
                 (long long)(t1 - t0));
      }
      if (req->done_sem) {
        xSemaphoreGive(req->done_sem);
      }
    }
  }
}

esp_err_t microsd_hal_exec_sync(microsd_owner_fn_t fn, void *ctx,
                                uint32_t timeout_ms) {
  if (!fn)
    return ESP_ERR_INVALID_ARG;
  if (!s_sd_owner_queue || xTaskGetCurrentTaskHandle() == s_sd_owner_task) {
    microsd_hal_lock();
    esp_err_t r = fn(ctx);
    microsd_hal_unlock();
    return r;
  }
  SemaphoreHandle_t sem = xSemaphoreCreateBinary();
  if (!sem)
    return ESP_ERR_NO_MEM;
  sd_owner_req_t req = {
      .fn = fn, .ctx = ctx, .result = ESP_FAIL, .done_sem = sem};
  sd_owner_req_t *req_ptr = &req;
  if (xQueueSend(s_sd_owner_queue, &req_ptr, pdMS_TO_TICKS(timeout_ms)) !=
      pdTRUE) {
    vSemaphoreDelete(sem);
    return ESP_ERR_TIMEOUT;
  }
  /* Once queued, MUST wait until sd_owner_worker_task finishes using &req on
   * our stack so &req and sem never dangle even if a prior format takes
   * >timeout_ms */
  (void)xSemaphoreTake(sem, portMAX_DELAY);
  vSemaphoreDelete(sem);
  return req.result;
}
#endif

#include "driver/rmt_encoder.h"
#include "driver/rmt_tx.h"

#define WS2812_RMT_RES_HZ 10000000 // 10MHz -> 1 tick = 0.1us

/**
 * @brief Send 24 exact hardware-timed zero-bits (RGB=0,0,0) to turn off onboard
 * WS2812 RGB LED. Uses ESP32-S3 RMT hardware peripheral at 10MHz resolution
 * (0.3us HIGH, 0.9us LOW). This eliminates all bus/CPU timing jitter and turns
 * the LED completely OFF.
 */
static void ws2812_clear(gpio_num_t pin) {
  if (pin < 0 || pin > 48)
    return;

  rmt_channel_handle_t chan = NULL;
  rmt_tx_channel_config_t tx_cfg = {
      .clk_src = RMT_CLK_SRC_DEFAULT,
      .gpio_num = pin,
      .mem_block_symbols = 64,
      .resolution_hz = WS2812_RMT_RES_HZ,
      .trans_queue_depth = 4,
  };

  if (rmt_new_tx_channel(&tx_cfg, &chan) != ESP_OK) {
    return;
  }

  rmt_encoder_handle_t encoder = NULL;
  rmt_copy_encoder_config_t copy_cfg = {};
  if (rmt_new_copy_encoder(&copy_cfg, &encoder) != ESP_OK) {
    rmt_del_channel(chan);
    return;
  }

  if (rmt_enable(chan) != ESP_OK) {
    rmt_del_encoder(encoder);
    rmt_del_channel(chan);
    return;
  }

  // 24 bits of '0' (RGB = 0, 0, 0) + Reset for WS2812
  rmt_symbol_word_t symbols[25];
  for (int i = 0; i < 24; i++) {
    symbols[i].level0 = 1;
    symbols[i].duration0 = 3; // 0.3us HIGH
    symbols[i].level1 = 0;
    symbols[i].duration1 = 9; // 0.9us LOW
  }
  // Latch / Reset (>280us LOW)
  symbols[24].level0 = 0;
  symbols[24].duration0 = 1500; // 150us LOW
  symbols[24].level1 = 0;
  symbols[24].duration1 = 1500; // 150us LOW (total 300us LOW)

  rmt_transmit_config_t tx_data_cfg = {
      .loop_count = 0,
  };

  rmt_transmit(chan, encoder, symbols, sizeof(symbols), &tx_data_cfg);
  rmt_tx_wait_all_done(chan, portMAX_DELAY);

  rmt_disable(chan);
  rmt_del_encoder(encoder);
  rmt_del_channel(chan);

  // Keep pin output in safe idle state
  gpio_reset_pin(pin);
  gpio_set_direction(pin, GPIO_MODE_OUTPUT);
  gpio_set_level(pin, (pin == (gpio_num_t)PIN_MICROSD_CS) ? 1 : 0);
}

void microsd_hal_clear_onboard_led(void) {
  /* SP-079: MicroSD CS moved to clean GPIO 16 (Left-9), so both GPIO 48 and
   * GPIO 38 (WS2812 RGB LED across DevKitC-1 revisions) can be cleared safely.
   */
  ws2812_clear((gpio_num_t)48);
  ws2812_clear((gpio_num_t)38);
}

esp_err_t microsd_hal_init(void) {
  if (!s_microsd_lock) {
    s_microsd_lock = xSemaphoreCreateRecursiveMutex();
  }
#if FEATURE_MICROSD_ENABLED
  if (!s_dummy_clk_dev) {
    spi_device_interface_config_t dummy_cfg = {
        .clock_speed_hz =
            400 * 1000, /* 400 kHz per SD SPI initialization spec */
        .mode = 0,
        .spics_io_num = -1, /* Both TFT_CS and MICROSD_CS remain HIGH */
        .queue_size = 1,
    };
    (void)spi_bus_add_device(SPI2_HOST, &dummy_cfg, &s_dummy_clk_dev);
  }
  if (!s_sd_owner_queue) {
    s_sd_owner_queue = xQueueCreate(16, sizeof(sd_owner_req_t *));
  }
  if (!s_sd_owner_task && s_sd_owner_queue) {
    xTaskCreatePinnedToCore(sd_owner_worker_task, "sd_owner_tsk", 8192, NULL, 4,
                            &s_sd_owner_task, 0);
  }
#endif

  // 1. Configure dedicated MicroSD_CS (GPIO 16) as output set HIGH (inactive).
  // TFT is now isolated on SPI3_HOST and does not share SPI2_HOST.
  gpio_config_t cs_cfg = {
      .pin_bit_mask = (1ULL << PIN_MICROSD_CS),
      .mode = GPIO_MODE_OUTPUT,
      .pull_up_en = GPIO_PULLUP_ENABLE,
      .pull_down_en = GPIO_PULLDOWN_DISABLE,
      .intr_type = GPIO_INTR_DISABLE,
  };
  gpio_config(&cs_cfg);
  gpio_set_level((gpio_num_t)PIN_MICROSD_CS, 1);

  // 2. Enable pull-ups on MISO, MOSI, and CS lines (do NOT alter SCK SPI
  // peripheral routing)
  gpio_pullup_en((gpio_num_t)PIN_MICROSD_MISO);
  gpio_pullup_en((gpio_num_t)PIN_MICROSD_MOSI);
  gpio_pullup_en((gpio_num_t)PIN_MICROSD_CS);

  ESP_LOGI(TAG,
           "MicroSD HAL: Using MicroSD Card Adapter Module (EasyWare EP000094) "
           "on dedicated SPI2_HOST (SCK=%d, MOSI=%d, MISO=%d, CS=%d)",
           PIN_MICROSD_SCK, PIN_MICROSD_MOSI, PIN_MICROSD_MISO, PIN_MICROSD_CS);

#if !FEATURE_MICROSD_ENABLED
  microsd_hal_lock();
  s_microsd_mounted = false;
  s_microsd_detected = false;
  microsd_hal_unlock();
  ESP_LOGW(TAG, "MicroSD Card not mounted (FEATURE_MICROSD_ENABLED=0). "
                "Operating in degraded mode.");
  return ESP_OK;
#else
  ESP_LOGI(TAG,
           "Mounting MicroSD Card Module (EasyWare EP000094, CS GPIO %d)...",
           PIN_MICROSD_CS);

  esp_vfs_fat_sdmmc_mount_config_t mount_config = {
      .format_if_mount_failed =
          false, /* Never format on boot to prevent accidental data loss */
      .max_files = 5,
      .allocation_unit_size = 32 * 1024};

  sdmmc_host_t host = SDSPI_HOST_DEFAULT();
  host.slot = SPI2_HOST;
  host.max_freq_khz = 1000; /* 1 MHz operating speed for EasyWare level-shifter
                               stability + fast format */
  host.command_timeout_ms = 2000;

  sdspi_device_config_t slot_config = SDSPI_DEVICE_CONFIG_DEFAULT();
  slot_config.gpio_cs = (gpio_num_t)PIN_MICROSD_CS;
  slot_config.host_id = host.slot;

  // Ensure MicroSD CS is de-asserted (HIGH) with settling time + 80 power-up
  // clocks @ 400 kHz plus a DMA-safe internal-SRAM CMD0 (GO_IDLE_STATE)
  // preamble so warm resets never fail attempt 1/2 with 0x102.
  gpio_set_level((gpio_num_t)PIN_MICROSD_CS, 1);
  s_sd_state = SD_STATE_BUS_READY;
  vTaskDelay(pdMS_TO_TICKS(100));
  microsd_flush_dummy_clocks();
  if (s_dummy_clk_dev) {
    /* MUST NOT be const — const puts buffer in Flash (.rodata), which is illegal for SPI DMA! */
    DMA_ATTR static uint8_t cmd0_pkt[8] = {0x40, 0x00, 0x00, 0x00,
                                           0x00, 0x95, 0xFF, 0xFF};
    static spi_transaction_t s_cmd0_trans;
    memset(&s_cmd0_trans, 0, sizeof(s_cmd0_trans));
    s_cmd0_trans.length = sizeof(cmd0_pkt) * 8;
    s_cmd0_trans.tx_buffer = cmd0_pkt;
    gpio_set_level((gpio_num_t)PIN_MICROSD_CS, 0);
    (void)spi_device_polling_transmit(s_dummy_clk_dev, &s_cmd0_trans);
    gpio_set_level((gpio_num_t)PIN_MICROSD_CS, 1);
    microsd_flush_dummy_clocks();
    vTaskDelay(pdMS_TO_TICKS(50));
  }

  esp_err_t ret = ESP_FAIL;
  for (int attempt = 1; attempt <= 2; ++attempt) {
    if (attempt > 1) {
      vTaskDelay(pdMS_TO_TICKS(150));
      gpio_set_level((gpio_num_t)PIN_MICROSD_CS, 1);
    }

    ESP_LOGI(TAG, "MicroSD mount attempt %d/2 (freq: %d kHz)...", attempt,
             host.max_freq_khz);
    ret = esp_vfs_fat_sdspi_mount("/sdcard", &host, &slot_config, &mount_config,
                                  &s_card);
    if (ret == ESP_OK)
      break;
    ESP_LOGW(TAG, "MicroSD mount attempt %d/2 failed: err=0x%x (%s)", attempt,
             ret, esp_err_to_name(ret));
  }

  if (ret == ESP_OK && s_card != NULL) {
    microsd_hal_lock();
    s_microsd_mounted = true;
    s_microsd_detected = true;
    s_sd_state = SD_STATE_MOUNTED;
    microsd_hal_unlock();

    uint64_t capacity_mb = ((uint64_t)s_card->csd.capacity) *
                           s_card->csd.sector_size / (1024 * 1024);
    ESP_LOGI(TAG,
             "MicroSD Card mounted successfully at /sdcard (Name: %s, "
             "Capacity: %llu MB / %llu GB)",
             s_card->cid.name, capacity_mb, capacity_mb / 1024);
  } else {
    microsd_hal_lock();
    s_microsd_mounted = false;
    /* Accurate hardware detection state: only mark detected if card responded
     * to low-level init */
    s_microsd_detected = (s_card != NULL);
    s_sd_state = SD_STATE_ERROR;
    microsd_hal_unlock();

    if (s_microsd_detected) {
      ESP_LOGW(TAG,
               "MicroSD Card detected via SPI but mount failed (err=0x%x). "
               "Card may need FAT32 format.",
               ret);
    } else {
      ESP_LOGW(TAG,
               "MicroSD Card absent, unpowered, or communication failed "
               "(err=0x%x). Operating in degraded mode.",
               ret);
    }
    /* Extinguish WS2812 LED on GPIO 48 / GPIO 38 triggered by failed SD SPI CS
     * pulses */
    microsd_hal_clear_onboard_led();
  }

  return ESP_OK;
#endif
}

bool microsd_hal_is_mounted(void) { return s_microsd_mounted; }

bool microsd_hal_is_detected(void) {
  return s_microsd_detected || s_microsd_mounted;
}

void microsd_hal_lock(void) {
  if (s_microsd_lock) {
    xSemaphoreTakeRecursive(s_microsd_lock, portMAX_DELAY);
  }
  s_sd_lock_depth++;
}

void microsd_hal_unlock(void) {
  if (s_sd_lock_depth > 0) {
    s_sd_lock_depth--;
  }
  if (s_microsd_lock) {
    xSemaphoreGiveRecursive(s_microsd_lock);
  }
}

void microsd_hal_get_card_info(microsd_card_info_t *out) {
  if (!out)
    return;
  memset(out, 0, sizeof(*out));
  out->format_in_progress = s_format_in_progress;
  out->mounted = s_microsd_mounted;
  out->detected = s_microsd_detected || s_microsd_mounted;
  strncpy(out->last_format_result, s_last_format_result,
          sizeof(out->last_format_result) - 1);
  strncpy(out->last_format_error, s_last_format_error,
          sizeof(out->last_format_error) - 1);

#if FEATURE_MICROSD_ENABLED
  if (s_card != NULL) {
    out->detected = true;
    out->capacity_mb = ((uint64_t)s_card->csd.capacity) *
                       s_card->csd.sector_size / (1024 * 1024);
    strncpy(out->card_name, s_card->cid.name, sizeof(out->card_name) - 1);
  }
#endif
}

#if FEATURE_MICROSD_ENABLED
/**
 * @brief Dedicated FreeRTOS background task for non-blocking FAT32 formatting.
 */
static void format_worker_task(void *arg) {
  (void)arg;
  ESP_LOGI(TAG, "FORMAT: Dedicated format task started.");
  s_last_format_result[0] = '\0';
  s_last_format_error[0] = '\0';

  /* Stage 6: Hold s_microsd_lock (which also pauses TFT) across the ENTIRE
   * format + verify sequence so zero concurrent writers can touch FatFS/SDSPI.
   */
  microsd_hal_lock();
  s_microsd_mounted = false;

  /* Allow in-flight disk operations to settle */
  vTaskDelay(pdMS_TO_TICKS(100));

  esp_err_t ret = ESP_FAIL;

  if (s_card != NULL) {
    /* Card is already mounted in SPI mode — format in-place first without
     * tearing down SPI device */
    ESP_LOGI(TAG, "FORMAT: Running in-place esp_vfs_fat_sdcard_format()...");
    ret = esp_vfs_fat_sdcard_format("/sdcard", s_card);
    ESP_LOGI(TAG,
             "FORMAT: in-place esp_vfs_fat_sdcard_format returned 0x%x (%s)",
             ret, esp_err_to_name(ret));
  }

  if (ret != ESP_OK || s_card == NULL) {
    /* Fallback: unmount (if needed) and mount with format_if_mount_failed=true
     */
    if (s_card != NULL) {
      ESP_LOGI(TAG, "FORMAT: Unmounting /sdcard for clean remount+format...");
      (void)esp_vfs_fat_sdcard_unmount("/sdcard", s_card);
      s_card = NULL;
      vTaskDelay(pdMS_TO_TICKS(100));
    }

    ESP_LOGI(TAG, "FORMAT: Mounting with format_if_mount_failed=true...");
    esp_vfs_fat_sdmmc_mount_config_t fmt_mount_config = {
        .format_if_mount_failed = true,
        .max_files = 5,
        .allocation_unit_size = 32 * 1024};

    sdmmc_host_t host = SDSPI_HOST_DEFAULT();
    host.slot = SPI2_HOST;
    host.max_freq_khz = 1000;
    host.command_timeout_ms = 2000;

    sdspi_device_config_t slot_config = SDSPI_DEVICE_CONFIG_DEFAULT();
    slot_config.gpio_cs = (gpio_num_t)PIN_MICROSD_CS;
    slot_config.host_id = host.slot;

    ret = esp_vfs_fat_sdspi_mount("/sdcard", &host, &slot_config,
                                  &fmt_mount_config, &s_card);
    if (ret == ESP_OK && s_card != NULL) {
      ESP_LOGI(TAG,
               "FORMAT: Running esp_vfs_fat_sdcard_format() after remount...");
      ret = esp_vfs_fat_sdcard_format("/sdcard", s_card);
      ESP_LOGI(TAG, "FORMAT: esp_vfs_fat_sdcard_format returned 0x%x (%s)", ret,
               esp_err_to_name(ret));
    }
  }

  if (ret == ESP_OK && s_card != NULL) {
    /* Recreate standard AgroTech directories on fresh FAT32 */
    (void)mkdir("/sdcard/agrotech", 0755);
    (void)mkdir("/sdcard/recipes", 0755);
    (void)mkdir("/sdcard/telemetry", 0755);

    /* Write + read verification test (8.3 safe filename) */
    static const char *test_path = "/sdcard/_fmttest.txt";
    static const char *test_data = "AgroTech MicroSD format verification OK";
    bool verify_ok = false;

    FILE *f = fopen(test_path, "w");
    if (f != NULL) {
      int w_res = fputs(test_data, f);
      int fl_res = fflush(f);
      int sy_res = fsync(fileno(f));
      int cl_res = fclose(f);
      ESP_LOGI(
          TAG,
          "FORMAT VERIFY: write test: fputs=%d, fflush=%d, fsync=%d, fclose=%d",
          w_res, fl_res, sy_res, cl_res);

      if (w_res >= 0 && fl_res == 0 && cl_res == 0) {
        f = fopen(test_path, "r");
        if (f != NULL) {
          char buf[64] = {0};
          if (fgets(buf, sizeof(buf), f) != NULL) {
            ESP_LOGI(TAG, "FORMAT VERIFY: read back: '%s'", buf);
            if (strcmp(buf, test_data) == 0) {
              verify_ok = true;
            } else {
              ESP_LOGE(
                  TAG,
                  "FORMAT VERIFY: content mismatch! Expected '%s', got '%s'",
                  test_data, buf);
              snprintf(s_last_format_error, sizeof(s_last_format_error),
                       "DATA_MISMATCH");
            }
          } else {
            int err = errno;
            ESP_LOGE(TAG, "FORMAT VERIFY: fgets failed! errno=%d (%s)", err,
                     strerror(err));
            snprintf(s_last_format_error, sizeof(s_last_format_error),
                     "FGETS_ERRNO_%d", err);
          }
          fclose(f);
        } else {
          int err = errno;
          ESP_LOGE(TAG, "FORMAT VERIFY: fopen('%s', 'r') failed! errno=%d (%s)",
                   test_path, err, strerror(err));
          snprintf(s_last_format_error, sizeof(s_last_format_error),
                   "FOPEN_READ_ERRNO_%d", err);
        }
      } else {
        int err = errno;
        snprintf(s_last_format_error, sizeof(s_last_format_error),
                 "WRITE_FLUSH_ERRNO_%d", err);
      }
      remove(test_path);
    } else {
      int err = errno;
      ESP_LOGE(TAG, "FORMAT VERIFY: fopen('%s', 'w') failed! errno=%d (%s)",
               test_path, err, strerror(err));
      snprintf(s_last_format_error, sizeof(s_last_format_error),
               "FOPEN_WRITE_ERRNO_%d", err);
    }

    if (verify_ok) {
      strncpy(s_last_format_result, "SUCCESS",
              sizeof(s_last_format_result) - 1);
      s_last_format_error[0] = '\0';
      s_microsd_mounted = true;
      s_microsd_detected = true;
      uint64_t cap = ((uint64_t)s_card->csd.capacity) *
                     s_card->csd.sector_size / (1024 * 1024);
      ESP_LOGI(
          TAG,
          "FORMAT COMPLETE: MicroSD card ready at /sdcard (Capacity: %llu MB)",
          cap);
    } else {
      strncpy(s_last_format_result, "FAILED", sizeof(s_last_format_result) - 1);
      if (s_last_format_error[0] == '\0') {
        snprintf(s_last_format_error, sizeof(s_last_format_error),
                 "VERIFY_FAILED");
      }
      ESP_LOGE(TAG, "FORMAT FAILED: Write+read verification failed (%s).",
               s_last_format_error);
    }
  } else {
    strncpy(s_last_format_result, "FAILED", sizeof(s_last_format_result) - 1);
    snprintf(s_last_format_error, sizeof(s_last_format_error),
             "MOUNT_FAILED_%s", esp_err_to_name(ret));
    ESP_LOGE(TAG, "FORMAT FAILED: Mount+format returned 0x%x (%s)", ret,
             esp_err_to_name(ret));
  }

  /* Release MicroSD lock and resume TFT display refresh */
  microsd_hal_unlock();

  s_format_in_progress = false;
  vTaskDelete(NULL);
}

typedef struct {
  char *out_log;
  size_t max_len;
} sd_test_io_ctx_t;

static esp_err_t microsd_hal_test_file_io_locked(void *arg) {
  sd_test_io_ctx_t *ctx = (sd_test_io_ctx_t *)arg;
  char *out_log = ctx->out_log;
  size_t max_len = ctx->max_len;
  out_log[0] = '\0';
  size_t off = 0;

  bool mounted = microsd_hal_is_mounted();
  off += snprintf(out_log + off, max_len - off, "TEST_A_MOUNT: %s; ",
                  mounted ? "PASS" : "FAIL (not mounted)");
  if (!mounted)
    return ESP_ERR_NOT_FOUND;

  const char *test_b_path = "/sdcard/_test_b.txt";
  const char *test_b_data = "TEST_B_NORMAL_IO_OK";
  FILE *f = fopen(test_b_path, "w");
  if (!f) {
    int err = errno;
    off += snprintf(out_log + off, max_len - off,
                    "TEST_B_WRITE: FAIL (fopen w errno=%d: %s); ", err,
                    strerror(err));
    return ESP_FAIL;
  }
  int wr = fputs(test_b_data, f);
  int fl = fflush(f);
  int sy = fsync(fileno(f));
  int cl = fclose(f);
  if (wr < 0 || fl != 0 || cl != 0) {
    int err = errno;
    off +=
        snprintf(out_log + off, max_len - off,
                 "TEST_B_WRITE: FAIL (wr=%d fl=%d sy=%d cl=%d errno=%d: %s); ",
                 wr, fl, sy, cl, err, strerror(err));
    remove(test_b_path);
    return ESP_FAIL;
  }

  f = fopen(test_b_path, "r");
  if (!f) {
    int err = errno;
    off += snprintf(out_log + off, max_len - off,
                    "TEST_B_READ: FAIL (fopen r errno=%d: %s); ", err,
                    strerror(err));
    remove(test_b_path);
    return ESP_FAIL;
  }
  char buf[64] = {0};
  fgets(buf, sizeof(buf), f);
  fclose(f);
  remove(test_b_path);

  if (strcmp(buf, test_b_data) != 0) {
    off += snprintf(out_log + off, max_len - off,
                    "TEST_B_VERIFY: FAIL (read '%s'); ", buf);
    return ESP_FAIL;
  }
  off += snprintf(out_log + off, max_len - off, "TEST_B_VERIFY: PASS; ");

  const char *test_c_path = "/sdcard/_test_c.txt";
  f = fopen(test_c_path, "w");
  if (!f) {
    int err = errno;
    off += snprintf(out_log + off, max_len - off,
                    "TEST_C_INIT: FAIL (fopen w errno=%d: %s); ", err,
                    strerror(err));
    return ESP_FAIL;
  }
  fputs("PART1_", f);
  fclose(f);

  f = fopen(test_c_path, "ab");
  if (!f) {
    int err = errno;
    off += snprintf(out_log + off, max_len - off,
                    "TEST_C_APPEND: FAIL (fopen ab errno=%d: %s); ", err,
                    strerror(err));
    remove(test_c_path);
    return ESP_FAIL;
  }
  fputs("PART2_OK", f);
  fflush(f);
  fclose(f);

  f = fopen(test_c_path, "r");
  if (!f) {
    int err = errno;
    off += snprintf(out_log + off, max_len - off,
                    "TEST_C_READ: FAIL (fopen r errno=%d: %s); ", err,
                    strerror(err));
    remove(test_c_path);
    return ESP_FAIL;
  }
  memset(buf, 0, sizeof(buf));
  fgets(buf, sizeof(buf), f);
  fclose(f);
  remove(test_c_path);

  if (strcmp(buf, "PART1_PART2_OK") != 0) {
    off += snprintf(out_log + off, max_len - off,
                    "TEST_C_VERIFY: FAIL (read '%s'); ", buf);
    return ESP_FAIL;
  }
  off +=
      snprintf(out_log + off, max_len - off, "TEST_C_VERIFY: PASS (append OK)");
  return ESP_OK;
}

esp_err_t microsd_hal_test_file_io(char *out_log, size_t max_len) {
  if (!out_log || max_len == 0)
    return ESP_ERR_INVALID_ARG;
  sd_test_io_ctx_t ctx = {.out_log = out_log, .max_len = max_len};
  return microsd_hal_exec_sync(microsd_hal_test_file_io_locked, &ctx, 10000);
}
#endif

esp_err_t microsd_hal_format_fat32(void) {
#if !FEATURE_MICROSD_ENABLED
  ESP_LOGE(TAG, "FORMAT: FEATURE_MICROSD_ENABLED=0. Cannot format.");
  return ESP_ERR_NOT_SUPPORTED;
#else
  if (s_format_in_progress) {
    ESP_LOGW(TAG, "FORMAT: Already in progress. Ignoring duplicate request.");
    return ESP_ERR_INVALID_STATE;
  }

  s_format_in_progress = true;

  ESP_LOGW(TAG, "============================================================");
  ESP_LOGW(TAG, "  RUNTIME MICROSD FAT32 FORMAT INITIATED VIA API");
  ESP_LOGW(TAG, "============================================================");

  /* Spawn dedicated worker task on Core 0 with 8KB stack for FatFS mkfs + VFS
   */
  BaseType_t res = xTaskCreatePinnedToCore(format_worker_task, "microsd_fmt",
                                           8192, NULL, 3, NULL, 0);

  if (res != pdPASS) {
    s_format_in_progress = false;
    ESP_LOGE(TAG, "FORMAT: Failed to spawn format worker task.");
    return ESP_ERR_NO_MEM;
  }

  return ESP_OK;
#endif
}
