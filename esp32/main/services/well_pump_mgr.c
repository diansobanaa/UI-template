#include "services/well_pump_mgr.h"
#include "services/well_pump_logger.h"
#include "services/scheduler.h"
#include "services/safety_monitor.h"
#include "services/event_mgr.h"
#include "hal/actuator_hal.h"
#include "hal/hardware_registry.h"
#include "config/pin_config.h"
#include "esp_log.h"
#include "esp_timer.h"
#include "nvs_flash.h"
#include "nvs.h"
#include "freertos/FreeRTOS.h"
#include "freertos/task.h"
#include "freertos/semphr.h"
#include "utils/psram_task.h"
#include <string.h>

static const char *TAG = "WELL_PUMP_MGR";
static SemaphoreHandle_t s_mutex = NULL;
static bool s_manual_session_active = false;
static bool s_manual_started_during_schedule = false;
static bool s_manual_schedule_suppression = false;
static bool s_schedule_inherited_manual_run = false;
static int64_t s_manual_start_us = 0;
static uint32_t s_max_runtime_sec = WELL_PUMP_DEFAULT_WEB_MANUAL_RUNTIME_SEC;
static well_pump_source_t s_session_source = WELL_PUMP_SOURCE_NONE;
static char s_stop_reason[48] = {0};
static char s_active_schedule_id[40] = {0};
/* P2.5: schedule-driven run tracking + 30-min cap latch */
static int64_t s_schedule_start_us = 0;
static bool s_schedule_cap_latched = false;
static bool s_initialized = false;

extern void telemetry_mgr_trigger_transition(const char *reason);

static esp_err_t well_pump_apply_relay(bool on, actuator_owner_t owner)
{
    /* Actuator HAL manages GPIO 1 (Relay Channel 1, Active LOW) */
    esp_err_t err = ESP_OK;
    if (on) {
        (void)actuator_hal_acquire_component("pump_well", owner);
        err = actuator_hal_request_component("pump_well", true, ACTUATOR_SOURCE_MANUAL, "well_pump_on");
        if (err != ESP_OK) {
            /* Fallback to direct actuator ID if component registry lookup differs */
            err = actuator_hal_request(ACTUATOR_WELL_PUMP, true, ACTUATOR_SOURCE_MANUAL, "well_pump_on_legacy");
        }
    } else {
        err = actuator_hal_request_component("pump_well", false, ACTUATOR_SOURCE_SAFETY, "well_pump_off");
        if (err != ESP_OK) {
            err = actuator_hal_request(ACTUATOR_WELL_PUMP, false, ACTUATOR_SOURCE_SAFETY, "well_pump_off_legacy");
        }
        (void)actuator_hal_release_component("pump_well", owner);
        if (err == ESP_OK) {
            well_pump_logger_stop_cycle(true);
        }
    }
    return err;
}

static void well_pump_monitor_task(void *pvParameters)
{
    (void)pvParameters;
    ESP_LOGI(TAG, "Well Pump monitor task active (250ms non-blocking check).");
    while (1) {
        vTaskDelay(pdMS_TO_TICKS(250));

        if (!s_mutex || xSemaphoreTake(s_mutex, portMAX_DELAY) != pdTRUE) {
            continue;
        }

        bool e_stopped = actuator_hal_is_emergency_stopped();
        bool safety_block = !safety_monitor_allows_commands();

        /* Safety Precedence Check (Priority 1) */
        if (e_stopped || safety_block) {
            if (actuator_hal_get_state(ACTUATOR_WELL_PUMP)) {
                well_pump_apply_relay(false, ACTUATOR_OWNER_SAFETY);
                if (s_manual_session_active) {
                    s_manual_session_active = false;
                    s_manual_started_during_schedule = false;
                    strncpy(s_stop_reason, e_stopped ? "SAFETY_ESTOP" : "SAFETY_LOCK", sizeof(s_stop_reason) - 1);
                }
                s_session_source = WELL_PUMP_SOURCE_NONE;
                s_active_schedule_id[0] = '\0';
                s_schedule_start_us = 0;
                s_schedule_cap_latched = false;
                s_max_runtime_sec = WELL_PUMP_DEFAULT_WEB_MANUAL_RUNTIME_SEC;
                ESP_LOGW(TAG, "Well Pump forced OFF by emergency stop / safety interlock.");
                telemetry_mgr_trigger_transition("WELL_PUMP_SAFETY_STOP");
            }
            xSemaphoreGive(s_mutex);
            continue;
        }

        /* 30-Minute Monotonic Runtime Limit Enforcement (Priority 2, P2.5) */
        if (s_manual_session_active) {
            if (!s_manual_started_during_schedule) {
                time_t wall_now;
                time(&wall_now);
                char schedule_id[40] = {0};
                if (scheduler_is_well_pump_schedule_active(wall_now, NULL, schedule_id, sizeof(schedule_id))) {
                    s_manual_session_active = false;
                    s_schedule_inherited_manual_run = true;
                    s_session_source = WELL_PUMP_SOURCE_SCHEDULE;
                    strncpy(s_active_schedule_id, schedule_id, sizeof(s_active_schedule_id) - 1);
                    ESP_LOGI(TAG, "Active schedule took over the stop boundary for the existing manual pump run.");
                }
            }
        }

        if (s_manual_session_active) {
            int64_t now_us = esp_timer_get_time();
            int64_t elapsed_us = now_us - s_manual_start_us;
            uint32_t elapsed_sec = (uint32_t)(elapsed_us / 1000000LL);

            if (elapsed_sec >= s_max_runtime_sec) {
                /* Configured continuous manual runtime reached */
                well_pump_apply_relay(false, ACTUATOR_OWNER_MANUAL);
                s_manual_session_active = false;
                s_manual_started_during_schedule = false;
                s_session_source = WELL_PUMP_SOURCE_NONE;
                strncpy(s_stop_reason, "MANUAL_RUNTIME_LIMIT_REACHED", sizeof(s_stop_reason) - 1);
                s_active_schedule_id[0] = '\0';
                uint32_t expired_limit = s_max_runtime_sec;
                s_max_runtime_sec = WELL_PUMP_DEFAULT_WEB_MANUAL_RUNTIME_SEC;

                ESP_LOGW(TAG, "MANUAL_RUNTIME_LIMIT_REACHED: Well Pump automatically stopped after %u seconds.",
                         (unsigned)expired_limit);
                (void)event_mgr_log(LOG_LEVEL_WARNING, "ACTUATOR", "MANUAL_RUNTIME_LIMIT_REACHED",
                                    "Well pump stopped: maximum manual runtime reached.", "pump_well");
                telemetry_mgr_trigger_transition("WELL_PUMP_TIMEOUT");
            }
        }

        /* P2.5: 30-minute cap untuk schedule-driven run (Priority 2b).
         * Latch mencegah reconcile menyalakan ulang pompa sampai window jadwal berakhir. */
        if (s_schedule_start_us != 0 && !s_manual_session_active &&
            actuator_hal_get_state(ACTUATOR_WELL_PUMP)) {
            int64_t now_us = esp_timer_get_time();
            uint32_t elapsed_sec = (uint32_t)((now_us - s_schedule_start_us) / 1000000LL);
            if (elapsed_sec >= WELL_PUMP_MAX_SCHEDULE_RUNTIME_SEC) {
                well_pump_apply_relay(false, ACTUATOR_OWNER_SCHEDULER);
                s_schedule_start_us = 0;
                s_schedule_cap_latched = true;
                s_active_schedule_id[0] = '\0';
                s_schedule_inherited_manual_run = false;
                s_session_source = WELL_PUMP_SOURCE_NONE;
                s_max_runtime_sec = WELL_PUMP_DEFAULT_WEB_MANUAL_RUNTIME_SEC;
                strncpy(s_stop_reason, "SCHEDULE_RUNTIME_LIMIT_REACHED", sizeof(s_stop_reason) - 1);
                ESP_LOGW(TAG, "SCHEDULE_RUNTIME_LIMIT_REACHED: Well Pump force-stopped after %u s (30-min schedule cap).",
                         (unsigned)elapsed_sec);
                (void)event_mgr_log(LOG_LEVEL_WARNING, "ACTUATOR", "SCHEDULE_RUNTIME_LIMIT_REACHED",
                                    "Well pump stopped: maximum schedule runtime of 30 minutes reached.", "pump_well");
                telemetry_mgr_trigger_transition("WELL_PUMP_TIMEOUT");
            }
        }

        xSemaphoreGive(s_mutex);
    }
}

esp_err_t well_pump_mgr_init(void)
{
    if (s_initialized) return ESP_OK;

    s_mutex = xSemaphoreCreateMutex();
    if (!s_mutex) return ESP_ERR_NO_MEM;

    /* Initialize relay to safe OFF state at boot */
    well_pump_apply_relay(false, ACTUATOR_OWNER_NONE);
    s_manual_session_active = false;
    s_manual_start_us = 0;
    s_max_runtime_sec = WELL_PUMP_DEFAULT_WEB_MANUAL_RUNTIME_SEC;
    s_session_source = WELL_PUMP_SOURCE_NONE;
    s_stop_reason[0] = '\0';
    s_active_schedule_id[0] = '\0';

    /* STACK-SAFETY: Allocated in internal RAM (4096 B) to prevent PSRAM cache-disable crashes
     * during event_mgr_log persistence / flash writes and provide generous headroom for actuator callbacks. */
    xTaskCreatePinnedToCore(well_pump_monitor_task, "well_pump_mon", 4096, NULL, 5, NULL, 1);
    s_initialized = true;
    (void)well_pump_logger_init();
    ESP_LOGI(TAG, "Well Pump Manager initialized (Safe OFF).");
    return ESP_OK;
}

esp_err_t well_pump_manual_start(uint32_t duration_sec)
{
    time_t now;
    time(&now);
    char schedule_id[40] = {0};
    bool schedule_active = scheduler_is_well_pump_schedule_active(now, NULL, schedule_id, sizeof(schedule_id));
    if (!s_mutex || xSemaphoreTake(s_mutex, portMAX_DELAY) != pdTRUE) return ESP_ERR_INVALID_STATE;

    /* Validate safety protections */
    if (actuator_hal_is_emergency_stopped() || !safety_monitor_allows_commands()) {
        xSemaphoreGive(s_mutex);
        ESP_LOGW(TAG, "Manual ON rejected: Emergency Stop or safety lock active.");
        return ESP_ERR_INVALID_STATE;
    }

    /* Clamp maximum runtime: default to 15 minutes (900s) if 0, clamped to global 30-min ceiling */
    if (duration_sec == 0) {
        duration_sec = WELL_PUMP_DEFAULT_WEB_MANUAL_RUNTIME_SEC;
    } else if (duration_sec > WELL_PUMP_MAX_MANUAL_RUNTIME_SEC) {
        duration_sec = WELL_PUMP_MAX_MANUAL_RUNTIME_SEC;
    }

    /* Idempotent check & source isolation:
     * If pump is already running (whether started by schedule, physical button, or previous manual command),
     * do NOT reset deadline, do NOT extend runtime, and do NOT alter session ownership. */
    if (actuator_hal_get_state(ACTUATOR_WELL_PUMP)) {
        ESP_LOGI(TAG, "Manual ON ignored: pump is already running (source=%d). Preserving active session and deadline.",
                 (int)s_session_source);
        xSemaphoreGive(s_mutex);
        return ESP_OK;
    }

    /* Energize relay and start bounded Web UI manual session */
    esp_err_t err = well_pump_apply_relay(true, ACTUATOR_OWNER_MANUAL);
    if (err == ESP_OK) {
        s_manual_session_active = true;
        s_session_source = WELL_PUMP_SOURCE_WEB_UI;
        s_manual_started_during_schedule = schedule_active;
        s_manual_schedule_suppression = false;
        s_manual_start_us = esp_timer_get_time();
        s_max_runtime_sec = duration_sec;
        s_stop_reason[0] = '\0';
        strncpy(s_active_schedule_id, schedule_active ? schedule_id : "", sizeof(s_active_schedule_id) - 1);
        well_pump_logger_start_cycle(WELL_PUMP_SOURCE_WEB_UI);
        ESP_LOGI(TAG, "Manual Well Pump turned ON via Web UI for up to %u seconds (source=WEB_UI).", (unsigned)duration_sec);
        telemetry_mgr_trigger_transition("WELL_PUMP_MANUAL_ON");
    } else {
        ESP_LOGE(TAG, "Failed to energize Well Pump relay: 0x%x", err);
    }

    xSemaphoreGive(s_mutex);
    return err;
}

esp_err_t well_pump_manual_stop(const char *reason)
{
    if (!s_mutex || xSemaphoreTake(s_mutex, portMAX_DELAY) != pdTRUE) return ESP_ERR_INVALID_STATE;

    time_t now;
    time(&now);
    bool schedule_active = scheduler_is_well_pump_schedule_active(now, NULL, NULL, 0);

    /* Immediate relay de-energization */
    esp_err_t err = well_pump_apply_relay(false, ACTUATOR_OWNER_MANUAL);
    s_manual_session_active = false;
    s_manual_started_during_schedule = false;
    s_manual_schedule_suppression = schedule_active;
    s_schedule_inherited_manual_run = false;
    s_session_source = WELL_PUMP_SOURCE_NONE;
    s_active_schedule_id[0] = '\0';
    s_max_runtime_sec = WELL_PUMP_DEFAULT_WEB_MANUAL_RUNTIME_SEC;
    if (reason && reason[0]) {
        strncpy(s_stop_reason, reason, sizeof(s_stop_reason) - 1);
    } else {
        strncpy(s_stop_reason, "OPERATOR_OFF", sizeof(s_stop_reason) - 1);
    }

    ESP_LOGI(TAG, "Manual Well Pump turned OFF (reason: %s). Manual timer cancelled.", s_stop_reason);
    telemetry_mgr_trigger_transition("WELL_PUMP_MANUAL_OFF");

    xSemaphoreGive(s_mutex);
    return err;
}

void well_pump_toggle_physical(void)
{
    time_t now;
    time(&now);
    char schedule_id[40] = {0};
    bool schedule_active = scheduler_is_well_pump_schedule_active(now, NULL, schedule_id, sizeof(schedule_id));
    if (!s_mutex || xSemaphoreTake(s_mutex, portMAX_DELAY) != pdTRUE) return;

    if (actuator_hal_is_emergency_stopped()) {
        ESP_LOGW(TAG, "Physical toggle ignored: System in EMERGENCY STOP.");
        xSemaphoreGive(s_mutex);
        return;
    }

    bool currently_on = actuator_hal_get_state(ACTUATOR_WELL_PUMP);

    if (!currently_on) {
        esp_err_t err = well_pump_apply_relay(true, ACTUATOR_OWNER_MANUAL);
        if (err == ESP_OK) {
            s_manual_session_active = true;
            s_session_source = WELL_PUMP_SOURCE_PHYSICAL_BTN;
            s_manual_started_during_schedule = schedule_active;
            s_manual_schedule_suppression = false;
            s_manual_start_us = esp_timer_get_time();
            s_max_runtime_sec = WELL_PUMP_MAX_MANUAL_RUNTIME_SEC; /* Physical button remains 30-min ceiling */
            s_stop_reason[0] = '\0';
            strncpy(s_active_schedule_id, schedule_active ? schedule_id : "", sizeof(s_active_schedule_id) - 1);
            well_pump_logger_start_cycle(WELL_PUMP_SOURCE_PHYSICAL_BTN);
            ESP_LOGI(TAG, "Physical Toggle -> ON: Started 30-minute manual session (source=PHYSICAL_BTN).");
            telemetry_mgr_trigger_transition("WELL_PUMP_PHYSICAL_ON");
        }
    } else {
        /* Physical toggle turning OFF */
        well_pump_apply_relay(false, ACTUATOR_OWNER_MANUAL);
        s_manual_session_active = false;
        s_manual_started_during_schedule = false;
        s_manual_schedule_suppression = schedule_active;
        s_schedule_inherited_manual_run = false;
        s_session_source = WELL_PUMP_SOURCE_NONE;
        s_max_runtime_sec = WELL_PUMP_DEFAULT_WEB_MANUAL_RUNTIME_SEC;
        if (!schedule_active) s_active_schedule_id[0] = '\0';
        strncpy(s_stop_reason, "PHYSICAL_TOGGLE_OFF", sizeof(s_stop_reason) - 1);
        ESP_LOGI(TAG, "Physical Toggle -> OFF: Stopped manually.");
        telemetry_mgr_trigger_transition("WELL_PUMP_PHYSICAL_OFF");
    }

    xSemaphoreGive(s_mutex);
}

void well_pump_emergency_stop(void)
{
    if (!s_mutex) return;
    if (xSemaphoreTake(s_mutex, portMAX_DELAY) == pdTRUE) {
        well_pump_apply_relay(false, ACTUATOR_OWNER_SAFETY);
        s_manual_session_active = false;
        s_manual_started_during_schedule = false;
        s_manual_schedule_suppression = false;
        s_schedule_inherited_manual_run = false;
        s_session_source = WELL_PUMP_SOURCE_NONE;
        s_active_schedule_id[0] = '\0';
        s_max_runtime_sec = WELL_PUMP_DEFAULT_WEB_MANUAL_RUNTIME_SEC;
        strncpy(s_stop_reason, "SAFETY_ESTOP", sizeof(s_stop_reason) - 1);
        xSemaphoreGive(s_mutex);
    }
}

esp_err_t well_pump_reconcile_schedule(time_t now)
{
    if (!s_mutex || xSemaphoreTake(s_mutex, portMAX_DELAY) != pdTRUE) return ESP_ERR_INVALID_STATE;

    bool currently_on = actuator_hal_get_state(ACTUATOR_WELL_PUMP);

    if (actuator_hal_is_emergency_stopped() || !safety_monitor_allows_commands()) {
        if (currently_on) {
            well_pump_apply_relay(false, ACTUATOR_OWNER_SAFETY);
            s_manual_session_active = false;
            s_manual_started_during_schedule = false;
            s_session_source = WELL_PUMP_SOURCE_NONE;
            s_active_schedule_id[0] = '\0';
            s_max_runtime_sec = WELL_PUMP_DEFAULT_WEB_MANUAL_RUNTIME_SEC;
        }
        xSemaphoreGive(s_mutex);
        return ESP_OK;
    }

    uint32_t rem_sec = 0;
    char sched_id[40] = {0};
    bool is_active = scheduler_is_well_pump_schedule_active(now, &rem_sec, sched_id, sizeof(sched_id));

    if (is_active) {
        if (s_manual_schedule_suppression) {
            xSemaphoreGive(s_mutex);
            return ESP_OK;
        }
        if (s_manual_session_active && !s_manual_started_during_schedule) {
            /* A schedule that starts during a manual run owns the stop boundary. */
            s_manual_session_active = false;
            s_manual_started_during_schedule = false;
            s_schedule_inherited_manual_run = true;
            s_session_source = WELL_PUMP_SOURCE_SCHEDULE;
        }
        if (s_schedule_cap_latched) {
            /* P2.5: cap 30 menit sudah tercapai utk window ini — jangan nyalakan ulang. */
            if (currently_on) {
                well_pump_apply_relay(false, ACTUATOR_OWNER_SCHEDULER);
            }
        } else if (!currently_on) {
            well_pump_apply_relay(true, ACTUATOR_OWNER_SCHEDULER);
            s_schedule_start_us = esp_timer_get_time();
            s_session_source = WELL_PUMP_SOURCE_SCHEDULE;
            well_pump_logger_start_cycle(WELL_PUMP_SOURCE_SCHEDULE);
            ESP_LOGI(TAG, "Schedule activated: '%s' ON (%u s remaining).", sched_id, (unsigned)rem_sec);
            telemetry_mgr_trigger_transition("WELL_PUMP_AUTO_ON");
        }
        strncpy(s_active_schedule_id, sched_id, sizeof(s_active_schedule_id) - 1);
    } else {
        s_manual_schedule_suppression = false;
        s_schedule_start_us = 0;
        s_schedule_cap_latched = false;
        if (currently_on && !s_manual_session_active && s_active_schedule_id[0] != '\0') {
            well_pump_apply_relay(false, s_schedule_inherited_manual_run ? ACTUATOR_OWNER_MANUAL : ACTUATOR_OWNER_SCHEDULER);
            s_active_schedule_id[0] = '\0';
            s_schedule_inherited_manual_run = false;
            s_session_source = WELL_PUMP_SOURCE_NONE;
            s_max_runtime_sec = WELL_PUMP_DEFAULT_WEB_MANUAL_RUNTIME_SEC;
            strncpy(s_stop_reason, "SCHEDULE_STOP", sizeof(s_stop_reason) - 1);
            ESP_LOGI(TAG, "Schedule window ended: Well Pump OFF.");
            telemetry_mgr_trigger_transition("WELL_PUMP_AUTO_OFF");
        } else if (s_active_schedule_id[0] != '\0') {
            s_active_schedule_id[0] = '\0';
            s_schedule_inherited_manual_run = false;
            s_session_source = WELL_PUMP_SOURCE_NONE;
            s_max_runtime_sec = WELL_PUMP_DEFAULT_WEB_MANUAL_RUNTIME_SEC;
        }
    }

    xSemaphoreGive(s_mutex);
    return ESP_OK;
}

esp_err_t well_pump_get_status(well_pump_status_t *out_status)
{
    if (!out_status) return ESP_ERR_INVALID_ARG;
    if (!s_mutex || xSemaphoreTake(s_mutex, portMAX_DELAY) != pdTRUE) return ESP_ERR_INVALID_STATE;

    out_status->on = actuator_hal_get_state(ACTUATOR_WELL_PUMP);
    out_status->is_manual_session_active = s_manual_session_active;
    out_status->max_runtime_sec = s_max_runtime_sec;

    if (s_manual_session_active && out_status->on) {
        int64_t now_us = esp_timer_get_time();
        uint32_t elapsed = (uint32_t)((now_us - s_manual_start_us) / 1000000LL);
        out_status->elapsed_sec = elapsed;
        out_status->remaining_sec = (elapsed < s_max_runtime_sec) ? (s_max_runtime_sec - elapsed) : 0;
    } else {
        out_status->elapsed_sec = 0;
        out_status->remaining_sec = 0;
    }

    strncpy(out_status->stop_reason, s_stop_reason, sizeof(out_status->stop_reason) - 1);
    out_status->stop_reason[sizeof(out_status->stop_reason) - 1] = '\0';

    strncpy(out_status->active_schedule_id, s_active_schedule_id, sizeof(out_status->active_schedule_id) - 1);
    out_status->active_schedule_id[sizeof(out_status->active_schedule_id) - 1] = '\0';

    switch (s_session_source) {
        case WELL_PUMP_SOURCE_WEB_UI:
            strncpy(out_status->source, "WEB_UI", sizeof(out_status->source) - 1);
            break;
        case WELL_PUMP_SOURCE_PHYSICAL_BTN:
            strncpy(out_status->source, "PHYSICAL_BTN", sizeof(out_status->source) - 1);
            break;
        case WELL_PUMP_SOURCE_SCHEDULE:
            strncpy(out_status->source, "SCHEDULE", sizeof(out_status->source) - 1);
            break;
        default:
            strncpy(out_status->source, "NONE", sizeof(out_status->source) - 1);
            break;
    }
    out_status->source[sizeof(out_status->source) - 1] = '\0';

    xSemaphoreGive(s_mutex);
    return ESP_OK;
}
