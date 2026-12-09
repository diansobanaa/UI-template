#include "cJSON.h"
#include "esp_chip_info.h"
#include "esp_event.h"
#include "esp_flash.h"
#include "esp_heap_caps.h"
#include "esp_log.h"
#include "esp_memory_utils.h"
#include "esp_netif.h"
#include "esp_system.h"
#include "esp_task_wdt.h"
#include "freertos/FreeRTOS.h"
#include "freertos/task.h"
#include "nvs_flash.h"
#include "utils/psram_task.h"
#include <stdio.h>
#include <string.h>

#include "config/pin_config.h"
#include "config/system_config.h"
#include "driver/gpio.h"
#include "hal/actuator_hal.h"
#include "hal/hardware_registry.h"
#include "hal/microsd_hal.h"
#include "hal/rtc_ds3231.h"
#include "hal/tft_hal.h"
#include "http/http_server.h"
#include "network/network_mgr.h"
#include "services/alarm_mgr.h"
#include "services/calibration_mgr.h"
#include "services/command_mgr.h"
#include "services/crop_cycle_mgr.h"
#include "services/event_mgr.h"
#include "services/fertigation_mgr.h"
#include "services/offline_sync_mgr.h"
#include "services/panel_button_mgr.h"
#include "services/safety_monitor.h"
#include "services/scheduler.h"
#include "services/telemetry_mgr.h"
#include "services/topology_pool.h"
#include "services/transfer_mgr.h"
#include "services/well_pump_mgr.h"
#include "services/ota_mgr.h"
#include "storage/recipe_storage.h"
#include "storage/storage_mgr.h"

static const char *TAG = "AGROTECH_MAIN";

/**
 * @brief Enforce immediate fail-safe state on all actuator GPIO outputs.
 *
 * This function executes BEFORE any network, storage, or runtime tasks start.
 * Ensures that reboot, brownout recovery, or crash cannot leave pumps or fans
 * ON.
 */
static void safe_boot_actuators(void) {
  ESP_LOGI(TAG,
           "Executing safe boot: initializing all outputs to OFF state...");
  esp_err_t err = actuator_hal_bootstrap_safe_off();
  if (err == ESP_OK) {
    ESP_LOGI(TAG,
             "Safe boot complete: actuator outputs locked in safe-off state.");
  } else {
    ESP_LOGE(TAG, "Safe boot completed with actuator GPIO errors (err=0x%x)",
             (unsigned)err);
  }
}

/**
 * @brief Initialize Non-Volatile Storage (NVS).
 */
static esp_err_t init_nvs(void) {
  esp_err_t ret = nvs_flash_init();
  if (ret == ESP_ERR_NVS_NO_FREE_PAGES ||
      ret == ESP_ERR_NVS_NEW_VERSION_FOUND) {
    ESP_LOGW(TAG,
             "NVS partition truncated or reformatted. Erasing and retrying...");
    ESP_ERROR_CHECK(nvs_flash_erase());
    ret = nvs_flash_init();
  }
  return ret;
}

/**
 * @brief Print chip hardware diagnostics and memory status.
 */
static void print_system_diagnostics(void) {
  esp_chip_info_t chip_info;
  esp_chip_info(&chip_info);

  uint32_t flash_size = 0;
  esp_flash_get_size(NULL, &flash_size);

  ESP_LOGI(TAG, "==================================================");
  ESP_LOGI(TAG, " %s v%s", FIRMWARE_NAME, FIRMWARE_VERSION);
  ESP_LOGI(TAG, " Target Hardware : %s", HARDWARE_MODEL);
  ESP_LOGI(TAG, " Contract Spec   : %s", CONTRACT_VERSION);
  ESP_LOGI(TAG, " Cores           : %d (rev %d)", chip_info.cores,
           chip_info.revision);
  ESP_LOGI(TAG, " Flash Size      : %lu MB",
           (unsigned long)(flash_size / (1024 * 1024)));
  ESP_LOGI(TAG, " Free Heap       : %lu bytes",
           (unsigned long)esp_get_free_heap_size());
  ESP_LOGI(TAG, " Min Free Heap   : %lu bytes",
           (unsigned long)esp_get_minimum_free_heap_size());
  ESP_LOGI(TAG, "==================================================");
}

/* BUILD-FIX: Forward declaration for diagnostics_task — called in app_main
 * before its definition. Without this, compiler warns about implicit
 * declaration and the function may not be linked correctly. */
static void diagnostics_task(void *arg);

static void *cjson_psram_malloc(size_t sz) {
  void *p = heap_caps_malloc(sz, MALLOC_CAP_SPIRAM | MALLOC_CAP_8BIT);
  if (!p) {
    p = malloc(sz);
  }
  return p;
}

static void cjson_psram_free(void *ptr) { free(ptr); }

void app_main(void) {
  /* Route all cJSON allocations to 8MB PSRAM to keep internal SRAM free */
  cJSON_Hooks cjson_hooks = {
      .malloc_fn = cjson_psram_malloc,
      .free_fn = cjson_psram_free,
  };
  cJSON_InitHooks(&cjson_hooks);

  /* 0. Extinguish onboard WS2812 RGB LED (flash) on GPIO 48 immediately at boot
   */
  microsd_hal_clear_onboard_led();

  /* 1. Safe boot first — outputs locked to safe OFF immediately */
  safe_boot_actuators();

  /* RC-7: Initialize Task Watchdog with 10s timeout (vs IDF default 5s).
   * This gives headroom for legitimate NVS/SD operations while still
   * catching true deadlocks. Critical tasks will register themselves
   * via esp_task_wdt_add(NULL) in their loops.
   *
   * BUILD-FIX: ESP-IDF 5.5.5 changed esp_task_wdt_init() to accept
   * esp_task_wdt_config_t* instead of (timeout, panic) two-arg form.
   * Use esp_task_wdt_reconfigure() which works on both fresh init and
   * already-initialized TWDT (IDF starts TWDT by default via menuconfig). */
  esp_task_wdt_config_t wdt_config = {
      .timeout_ms = 10000,
      .idle_core_mask =
          (1 << portNUM_PROCESSORS) - 1, /* watch IDLE on all cores */
      .trigger_panic = true,
  };
  esp_err_t wdt_err = esp_task_wdt_reconfigure(&wdt_config);
  if (wdt_err == ESP_OK) {
    ESP_LOGI(TAG, "Task Watchdog reconfigured (10s timeout, panic on trigger)");
  } else {
    ESP_LOGW(
        TAG,
        "Task Watchdog reconfigure failed (0x%x) — using IDF default config",
        wdt_err);
  }

  /* RC-7: Log reset reason immediately for post-mortem diagnostics.
   * This appears in serial output before any other subsystem logs,
   * making it easy to identify crash patterns. */
  esp_reset_reason_t rr = esp_reset_reason();
  const char *rr_str = "UNKNOWN";
  switch (rr) {
  case ESP_RST_POWERON:
    rr_str = "POWERON";
    break;
  case ESP_RST_EXT:
    rr_str = "EXTERNAL";
    break;
  case ESP_RST_SW:
    rr_str = "SOFTWARE_RESET";
    break;
  case ESP_RST_PANIC:
    rr_str = "PANIC/GURU_MEDITATION";
    break;
  case ESP_RST_INT_WDT:
    rr_str = "INT_WATCHDOG";
    break;
  case ESP_RST_TASK_WDT:
    rr_str = "TASK_WATCHDOG";
    break;
  case ESP_RST_WDT:
    rr_str = "WATCHDOG";
    break;
  case ESP_RST_BROWNOUT:
    rr_str = "BROWNOUT";
    break;
  case ESP_RST_SDIO:
    rr_str = "SDIO";
    break;
  default:
    break;
  }
  ESP_LOGI(TAG, "=== Boot reset reason: %s (0x%x) ===", rr_str, (int)rr);

  /* 2. Print boot banner and diagnostics */
  print_system_diagnostics();

  /* 3. Initialize core system services */
  ESP_ERROR_CHECK(init_nvs());
  ESP_ERROR_CHECK(esp_netif_init());
  ESP_ERROR_CHECK(esp_event_loop_create_default());
  esp_log_level_set("wifi", ESP_LOG_WARN);

  /* HEAP-FIX: WiFi init must happen EARLY — before heavy subsystem tasks
   * consume internal RAM. WiFi driver needs ~30KB internal RAM for static
   * RX buffers + LWIP structures. If WiFi init is last (after 18 tasks
   * consuming 66KB stack), internal heap is exhausted → ESP_ERR_NO_MEM
   * → abort() → restart loop.
   *
   * New init order: NVS → netif → event_loop → storage → WiFi → HAL →
   * runtime services → TFT → HTTP server.
   *
   * WiFi failure is handled gracefully (no ESP_ERROR_CHECK) — system
   * continues in offline mode with all actuators safe. */
  ESP_LOGI(TAG, "[HEAP] before storage_mgr_init: internal=%u, largest=%u",
           (unsigned)heap_caps_get_free_size(MALLOC_CAP_INTERNAL),
           (unsigned)heap_caps_get_largest_free_block(MALLOC_CAP_INTERNAL));

  ESP_ERROR_CHECK(storage_mgr_init());

  ESP_LOGI(TAG, "[HEAP] before WiFi init: internal=%u, largest=%u",
           (unsigned)heap_caps_get_free_size(MALLOC_CAP_INTERNAL),
           (unsigned)heap_caps_get_largest_free_block(MALLOC_CAP_INTERNAL));

  /* HEAP-FIX: Initialize WiFi EARLY — before task-heavy subsystems.
   * WiFi driver allocates ~30KB internal RAM for static RX buffers.
   * If we wait until after all 18 tasks are created (66KB stack),
   * internal heap is exhausted → wifi_nvs_load: no mem → ESP_ERR_NO_MEM.
   *
   * Graceful failure: if WiFi init fails, system continues in offline mode.
   * All actuators remain in safe-off state. Scheduler and fertigation
   * continue operating locally. HTTP server still starts (accessible
   * via direct IP if SoftAP is up, or via later WiFi recovery). */
  esp_err_t wifi_err = network_mgr_init();
  if (wifi_err != ESP_OK) {
    ESP_LOGE(TAG, "WiFi init FAILED (0x%x) — continuing in OFFLINE MODE.",
             wifi_err);
    ESP_LOGE(TAG, "All actuators remain safe-off. Local scheduler/fertigation "
                  "still active.");
    ESP_LOGE(
        TAG,
        "WiFi will retry via reconnect_task if it was partially initialized.");
    (void)event_mgr_log(LOG_LEVEL_WARNING, "NETWORK", "WIFI_INIT_FAILED",
                        "WiFi initialization failed — operating in offline "
                        "mode. All actuators remain safe.",
                        NULL);
    /* Do NOT abort — continue boot in offline mode */
  } else {
    ESP_LOGI(TAG, "WiFi initialized successfully.");
  }

  ESP_LOGI(TAG, "[HEAP] after WiFi init: internal=%u, largest=%u",
           (unsigned)heap_caps_get_free_size(MALLOC_CAP_INTERNAL),
           (unsigned)heap_caps_get_largest_free_block(MALLOC_CAP_INTERNAL));

  /* 4. Phase A & B: SPI2_HOST Preparation + MicroSD Mount (ZERO TFT SPI traffic yet) */
  ESP_ERROR_CHECK(hardware_hal_init_all());
  microsd_hal_init();
  if (microsd_hal_is_mounted()) {
    microsd_hal_set_state(SD_STATE_WARMING_UP);
  }
  recipe_storage_init();
  setenv("TZ", "WIB-7", 1);
  tzset();
  rtc_ds3231_init();
  rtc_ds3231_sync_to_system();

  /* 5. Initialize Runtime Services & Safety (SP-006) */
  ESP_ERROR_CHECK(event_mgr_init());
  switch (esp_reset_reason()) {
  case ESP_RST_BROWNOUT:
    (void)event_mgr_log(LOG_LEVEL_CRITICAL, "POWER", "POWER_FAILURE",
                        "Boot was caused by brownout/power interruption.",
                        NULL);
    (void)event_mgr_log(LOG_LEVEL_INFO, "POWER", "POWER_RESTORED",
                        "Controller restarted after power interruption and "
                        "outputs remain fail-safe.",
                        NULL);
    break;
#ifdef ESP_RST_INT_WDT
  case ESP_RST_INT_WDT:
    (void)event_mgr_log(LOG_LEVEL_CRITICAL, "SYSTEM", "WATCHDOG_RESET",
                        "Boot was caused by interrupt watchdog reset.", NULL);
    break;
#endif
#ifdef ESP_RST_TASK_WDT
  case ESP_RST_TASK_WDT:
    (void)event_mgr_log(LOG_LEVEL_CRITICAL, "SYSTEM", "WATCHDOG_RESET",
                        "Boot was caused by task watchdog reset.", NULL);
    break;
#endif
#ifdef ESP_RST_WDT
  case ESP_RST_WDT:
    (void)event_mgr_log(LOG_LEVEL_CRITICAL, "SYSTEM", "WATCHDOG_RESET",
                        "Boot was caused by watchdog reset.", NULL);
    break;
#endif
#ifdef ESP_RST_PANIC
  case ESP_RST_PANIC:
    (void)event_mgr_log(LOG_LEVEL_CRITICAL, "SYSTEM", "ABNORMAL_RESET",
                        "Boot followed a panic/abnormal reset.", NULL);
    break;
#endif
  default:
    break;
  }

  ESP_LOGI(TAG, "[HEAP] before runtime tasks: internal=%u, largest=%u",
           (unsigned)heap_caps_get_free_size(MALLOC_CAP_INTERNAL),
           (unsigned)heap_caps_get_largest_free_block(MALLOC_CAP_INTERNAL));

  ESP_ERROR_CHECK(topology_pool_init());
  ESP_ERROR_CHECK(command_mgr_init());
  ESP_ERROR_CHECK(well_pump_mgr_init());
  ESP_ERROR_CHECK(transfer_mgr_init());
  ESP_ERROR_CHECK(calibration_mgr_init());
  ESP_ERROR_CHECK(alarm_mgr_init());
  ESP_ERROR_CHECK(safety_monitor_init());
  ESP_ERROR_CHECK(scheduler_init());
  ESP_ERROR_CHECK(panel_button_mgr_init());
  ESP_ERROR_CHECK(fertigation_mgr_init());

  ESP_LOGI(TAG, "[HEAP] after runtime tasks: internal=%u, largest=%u",
           (unsigned)heap_caps_get_free_size(MALLOC_CAP_INTERNAL),
           (unsigned)heap_caps_get_largest_free_block(MALLOC_CAP_INTERNAL));

  ESP_ERROR_CHECK(storage_mgr_set_safe_boot_active(false));
  ESP_LOGI(TAG, "Safe boot active flag cleared in storage.");

  /* Phase C: Complete storage warm-up (crop history, telemetry history restore,
   * and R/W integrity check) BEFORE initializing TFT on shared SPI2_HOST. */
  ESP_ERROR_CHECK(crop_cycle_mgr_init());
  ESP_ERROR_CHECK(telemetry_mgr_init());

  if (microsd_hal_is_mounted()) {
    char sd_boot_log[160] = {0};
    esp_err_t sd_chk = microsd_hal_test_file_io(sd_boot_log, sizeof(sd_boot_log));
    ESP_LOGI(TAG, "Phase C MicroSD warm-up R/W check: %s (%s)",
             sd_chk == ESP_OK ? "PASS" : "FAIL", sd_boot_log);
    microsd_hal_set_state(sd_chk == ESP_OK ? SD_STATE_READY : SD_STATE_ERROR);
  }

  /* Phase D: TFT Lazy Initialization AFTER storage warm-up & SD_STATE_READY */
  if (tft_hal_init() == ESP_OK && tft_hal_is_available()) {
    tft_show_screen(TFT_SCREEN_HOME);
    bool tft_idle = tft_hal_wait_idle(2500);
    ESP_LOGI(TAG, "Phase D TFT first HOME frame complete: idle=%d, tft_cs=%d",
             tft_idle ? 1 : 0, gpio_get_level((gpio_num_t)PIN_TFT_CS));
    /* Perform immediate post-TFT 80-clock bus handover + R/W verification */
    if (microsd_hal_is_mounted()) {
      char sd_post_tft_log[160] = {0};
      esp_err_t post_chk =
          microsd_hal_test_file_io(sd_post_tft_log, sizeof(sd_post_tft_log));
      ESP_LOGI(TAG, "Phase D Post-TFT MicroSD R/W check: %s (%s)",
               post_chk == ESP_OK ? "PASS" : "FAIL", sd_post_tft_log);
    }
  } else {
    ESP_LOGW(TAG, "TFT ST7735 not present or unattached. Operating in degraded "
                  "headless mode.");
  }

  /* Phase E: Start HTTP Server & Offline Sync after storage + TFT are settled */
  ESP_LOGI(TAG, "[HEAP] before HTTP server: internal=%u, largest=%u",
           (unsigned)heap_caps_get_free_size(MALLOC_CAP_INTERNAL),
           (unsigned)heap_caps_get_largest_free_block(MALLOC_CAP_INTERNAL));
  esp_err_t http_err = http_server_start();
  if (http_err != ESP_OK) {
    ESP_LOGW(TAG,
             "HTTP server start failed (0x%x) — continuing without REST API.",
             http_err);
  } else {
    ESP_LOGI(TAG, "HTTP server started.");
  }

  ESP_LOGI(TAG, "[HEAP] before offline sync: internal=%u, largest=%u, PSRAM=%u",
           (unsigned)heap_caps_get_free_size(MALLOC_CAP_INTERNAL),
           (unsigned)heap_caps_get_largest_free_block(MALLOC_CAP_INTERNAL),
           (unsigned)heap_caps_get_free_size(MALLOC_CAP_SPIRAM));
  esp_err_t sync_err = offline_sync_mgr_init();
  if (sync_err != ESP_OK) {
    ESP_LOGW(TAG,
             "offline_sync_mgr_init non-fatal failure (0x%x) — continuing boot "
             "without background cloud sync.",
             sync_err);
  } else {
    ESP_LOGI(TAG, "Offline sync manager initialized.");
  }
  ESP_LOGI(TAG, "[HEAP] after offline sync: internal=%u, largest=%u, PSRAM=%u",
           (unsigned)heap_caps_get_free_size(MALLOC_CAP_INTERNAL),
           (unsigned)heap_caps_get_largest_free_block(MALLOC_CAP_INTERNAL),
           (unsigned)heap_caps_get_free_size(MALLOC_CAP_SPIRAM));

  ESP_LOGI(TAG, "[HEAP] final: internal=%u, largest=%u, PSRAM=%u",
           (unsigned)heap_caps_get_free_size(MALLOC_CAP_INTERNAL),
           (unsigned)heap_caps_get_largest_free_block(MALLOC_CAP_INTERNAL),
           (unsigned)heap_caps_get_free_size(MALLOC_CAP_SPIRAM));

  ESP_LOGI(TAG, "AgroTech ESP32-S3 Backend initialized. WiFi: %s",
           (wifi_err == ESP_OK) ? "ONLINE" : "OFFLINE MODE");

  /* Initialize application health check for OTA verification & rollback */
  ota_mgr_init_health_check();

  /* Trigger deferred power-loss recovery (lazy_start) for Well Pump &
   * Fan/Blower. This executes asynchronously in its own safe context once boot
   * stack unrolls. */
  scheduler_schedule_lazy_start();

  /* RC-7: Spawn a lightweight diagnostics task that logs heap stats + stack
   * high-water marks every 60 seconds. This helps identify memory leaks,
   * heap fragmentation, and stack exhaustion patterns over time.
   * Stack 3072, prio 1 (lowest non-idle), core 0 (to not compete with
   * safety/scheduler on core 1). */
  psram_task_create_pinned(diagnostics_task, "diag_task", 5120, NULL, 1, NULL,
                           0);
}

/**
 * @brief Periodic diagnostics task — logs heap + stack stats every 60s.
 *
 * RC-7: This task provides runtime visibility into:
 *   - Free internal heap + largest free block (fragmentation indicator)
 *   - Free PSRAM
 *   - Minimum free heap since boot
 *   - Heap integrity check
 *
 * Output appears in serial log as:
 *   I (60000) AGROTECH_MAIN: [DIAG] heap: internal=123456 free, largest=98765;
 *       PSRAM=7654321 free; min_free=110000; integrity=OK
 */
static void diagnostics_task(void *arg) {
  (void)arg;
  /* WDT-FIX: Do NOT register diagnostics_task to Task WDT.
   * This task sleeps 60s between checks. WDT timeout is 10s.
   * Registering would cause false WDT panic every 10s → restart loop.
   * Diagnostics is non-critical — if it hangs, system should NOT restart.
   * Only safety-critical tasks (scheduler, safety_monitor, fertigation,
   * command_worker, telemetry) are WDT-registered. */
  uint32_t cycle = 0;
  while (1) {
    vTaskDelay(pdMS_TO_TICKS(60000)); /* 60 second interval */

    /* MEM-AUDIT: per-task stack report on the 1st cycle, then every 5 min.
     * hwm = bytes of stack NEVER touched since task start (lower = closer to
     * overflow). INT = stack in internal RAM, PSRAM = stack in SPIRAM. */
    if (cycle++ % 5 == 0) {
      UBaseType_t n = uxTaskGetNumberOfTasks() + 4;
      TaskStatus_t *ts =
          heap_caps_malloc(n * sizeof(TaskStatus_t), MALLOC_CAP_SPIRAM);
      if (ts) {
        n = uxTaskGetSystemState(ts, n, NULL);
        for (UBaseType_t i = 0; i < n; i++) {
          ESP_LOGI(TAG, "[STACK] %-18s hwm=%5u B %s prio=%u", ts[i].pcTaskName,
                   (unsigned)(ts[i].usStackHighWaterMark * sizeof(StackType_t)),
                   esp_ptr_external_ram(ts[i].pxStackBase) ? "PSRAM" : "INT",
                   (unsigned)ts[i].uxCurrentPriority);
          if ((i + 1) % 4 == 0) {
            vTaskDelay(pdMS_TO_TICKS(5)); /* Yield to prevent UART / USB CDC TX FIFO overrun */
          }
        }
        heap_caps_free(ts);
      }
    }

    uint32_t free_internal = heap_caps_get_free_size(MALLOC_CAP_INTERNAL);
    uint32_t largest_internal =
        heap_caps_get_largest_free_block(MALLOC_CAP_INTERNAL);
    uint32_t free_psram = heap_caps_get_free_size(MALLOC_CAP_SPIRAM);
    uint32_t min_free = esp_get_minimum_free_heap_size();
    bool integrity = heap_caps_check_integrity_all(true);

    ESP_LOGI(TAG,
             "[DIAG] heap: internal=%u free, largest=%u; PSRAM=%u free; "
             "min_free=%u; integrity=%s",
             (unsigned)free_internal, (unsigned)largest_internal,
             (unsigned)free_psram, (unsigned)min_free,
             integrity ? "OK" : "CORRUPT");

    /* Warn if internal heap largest block is critically low (<16KB) */
    if (largest_internal < 16384) {
      ESP_LOGW(
          TAG,
          "[DIAG] Internal heap fragmented: largest block %u < 16KB critical threshold (free %u)",
          (unsigned)largest_internal, (unsigned)free_internal);
    } else if (free_internal > 0 && largest_internal < (free_internal * 6 / 10)) {
      ESP_LOGD(
          TAG,
          "[DIAG] Internal heap fragmented: largest block %u < 60%% of free %u",
          (unsigned)largest_internal, (unsigned)free_internal);
    }
    /* Warn if internal heap is low (<30KB) */
    if (free_internal < 30000) {
      ESP_LOGW(TAG, "[DIAG] Internal heap LOW: %u bytes free (<30KB threshold)",
               (unsigned)free_internal);
    }
  }
}
