import sys
import re

path = 'esp32/main/services/well_pump_mgr.c'
with open(path, 'r', encoding='utf-8') as f:
    content = f.read()

# 1. Update variables
old_vars = """static const char *TAG = "WELL_PUMP_MGR";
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
static bool s_initialized = false;"""

new_vars = """static const char *TAG = "WELL_PUMP_MGR";
static SemaphoreHandle_t s_mutex = NULL;
static bool s_manual_session_active = false;
static bool s_manual_schedule_suppression = false;
static int64_t s_manual_start_us = 0;
static uint32_t s_max_runtime_sec = WELL_PUMP_DEFAULT_WEB_MANUAL_RUNTIME_SEC;
static well_pump_source_t s_session_source = WELL_PUMP_SOURCE_NONE;
static char s_stop_reason[48] = {0};
static char s_active_schedule_id[40] = {0};
/* P2.5: schedule-driven run tracking + 30-min cap latch */
static int64_t s_schedule_start_us = 0;
static bool s_schedule_cap_latched = false;
static bool s_initialized = false;"""

# Normalize CRLF for matching
content = content.replace('\r\n', '\n')
old_vars = old_vars.replace('\r\n', '\n')
new_vars = new_vars.replace('\r\n', '\n')

assert old_vars in content, "old_vars not found!"
content = content.replace(old_vars, new_vars)

# 2. Update well_pump_monitor_task
old_mon = """        /* Safety Precedence Check (Priority 1) */
        if (e_stopped || safety_block) {
            if (actuator_hal_get_state(ACTUATOR_WELL_PUMP)) {
                well_pump_apply_relay(false, ACTUATOR_OWNER_SAFETY);
                if (s_manual_session_active) {
                    s_manual_session_active = false;
                    s_manual_started_during_schedule = false;
                    strncpy(s_stop_reason, e_stopped ? "SAFETY_ESTOP" : "SAFETY_LOCK", sizeof(s_stop_reason) - 1);
                }
                s_session_source = WELL_PUMP_SOURCE_NONE;
                s_active_schedule_id[0] = '\\0';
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
                s_active_schedule_id[0] = '\\0';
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
                s_active_schedule_id[0] = '\\0';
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
        }"""

new_mon = """        /* Safety Precedence Check (Priority 1) */
        if (e_stopped || safety_block) {
            if (actuator_hal_get_state(ACTUATOR_WELL_PUMP)) {
                well_pump_apply_relay(false, ACTUATOR_OWNER_SAFETY);
                if (s_manual_session_active) {
                    s_manual_session_active = false;
                    strncpy(s_stop_reason, e_stopped ? "SAFETY_ESTOP" : "SAFETY_LOCK", sizeof(s_stop_reason) - 1);
                }
                s_session_source = WELL_PUMP_SOURCE_NONE;
                s_active_schedule_id[0] = '\\0';
                s_schedule_start_us = 0;
                s_schedule_cap_latched = false;
                s_max_runtime_sec = WELL_PUMP_DEFAULT_WEB_MANUAL_RUNTIME_SEC;
                ESP_LOGW(TAG, "Well Pump forced OFF by emergency stop / safety interlock.");
                telemetry_mgr_trigger_transition("WELL_PUMP_SAFETY_STOP");
            }
            xSemaphoreGive(s_mutex);
            continue;
        }

        /* Manual Session Runtime Limit Enforcement (Priority 2) */
        if (s_manual_session_active) {
            int64_t now_us = esp_timer_get_time();
            int64_t elapsed_us = now_us - s_manual_start_us;
            uint32_t elapsed_sec = (uint32_t)(elapsed_us / 1000000LL);

            if (elapsed_sec >= s_max_runtime_sec) {
                /* Configured continuous manual runtime reached */
                s_manual_session_active = false;
                strncpy(s_stop_reason, "MANUAL_RUNTIME_LIMIT_REACHED", sizeof(s_stop_reason) - 1);
                uint32_t expired_limit = s_max_runtime_sec;
                s_max_runtime_sec = WELL_PUMP_DEFAULT_WEB_MANUAL_RUNTIME_SEC;

                time_t wall_now;
                time(&wall_now);
                uint32_t rem_sec = 0;
                char sched_id[40] = {0};
                bool sched_active = scheduler_is_well_pump_schedule_active(wall_now, &rem_sec, sched_id, sizeof(sched_id));

                if (sched_active && !s_schedule_cap_latched) {
                    /* Seamless transition to active schedule: prevents relay click OFF/ON chatter */
                    s_session_source = WELL_PUMP_SOURCE_SCHEDULE;
                    s_schedule_start_us = esp_timer_get_time();
                    strncpy(s_active_schedule_id, sched_id, sizeof(s_active_schedule_id) - 1);
                    well_pump_logger_start_cycle(WELL_PUMP_SOURCE_SCHEDULE);
                    ESP_LOGI(TAG, "Manual session expired (%u s), seamlessly returning to active schedule '%s' (%u s remaining).",
                             (unsigned)expired_limit, sched_id, (unsigned)rem_sec);
                    telemetry_mgr_trigger_transition("WELL_PUMP_AUTO_ON");
                } else {
                    /* Schedule is not active — de-energize pump immediately */
                    well_pump_apply_relay(false, ACTUATOR_OWNER_MANUAL);
                    s_session_source = WELL_PUMP_SOURCE_NONE;
                    s_active_schedule_id[0] = '\\0';
                    ESP_LOGW(TAG, "MANUAL_RUNTIME_LIMIT_REACHED: Well Pump automatically stopped after %u seconds.",
                             (unsigned)expired_limit);
                    (void)event_mgr_log(LOG_LEVEL_WARNING, "ACTUATOR", "MANUAL_RUNTIME_LIMIT_REACHED",
                                        "Well pump stopped: maximum manual runtime reached.", "pump_well");
                    telemetry_mgr_trigger_transition("WELL_PUMP_TIMEOUT");
                }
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
                s_active_schedule_id[0] = '\\0';
                s_session_source = WELL_PUMP_SOURCE_NONE;
                s_max_runtime_sec = WELL_PUMP_DEFAULT_WEB_MANUAL_RUNTIME_SEC;
                strncpy(s_stop_reason, "SCHEDULE_RUNTIME_LIMIT_REACHED", sizeof(s_stop_reason) - 1);
                ESP_LOGW(TAG, "SCHEDULE_RUNTIME_LIMIT_REACHED: Well Pump force-stopped after %u s (30-min schedule cap).",
                         (unsigned)elapsed_sec);
                (void)event_mgr_log(LOG_LEVEL_WARNING, "ACTUATOR", "SCHEDULE_RUNTIME_LIMIT_REACHED",
                                    "Well pump stopped: maximum schedule runtime of 30 minutes reached.", "pump_well");
                telemetry_mgr_trigger_transition("WELL_PUMP_TIMEOUT");
            }
        }"""

assert old_mon in content, "old_mon not found!"
content = content.replace(old_mon, new_mon)

# 3. Update well_pump_manual_start
old_start = """esp_err_t well_pump_manual_start(uint32_t duration_sec)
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
        s_stop_reason[0] = '\\0';
        strncpy(s_active_schedule_id, schedule_active ? schedule_id : "", sizeof(s_active_schedule_id) - 1);
        well_pump_logger_start_cycle(WELL_PUMP_SOURCE_WEB_UI);
        ESP_LOGI(TAG, "Manual Well Pump turned ON via Web UI for up to %u seconds (source=WEB_UI).", (unsigned)duration_sec);
        telemetry_mgr_trigger_transition("WELL_PUMP_MANUAL_ON");
    } else {
        ESP_LOGE(TAG, "Failed to energize Well Pump relay: 0x%x", err);
    }

    xSemaphoreGive(s_mutex);
    return err;
}"""

new_start = """esp_err_t well_pump_manual_start(uint32_t duration_sec)
{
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
     * If pump is already running in an active manual session,
     * do NOT reset deadline, do NOT extend runtime, and do NOT alter session ownership. */
    if (actuator_hal_get_state(ACTUATOR_WELL_PUMP)) {
        if (s_manual_session_active) {
            ESP_LOGI(TAG, "Manual ON ignored: pump is already running (source=%d). Preserving active session and deadline.",
                     (int)s_session_source);
            xSemaphoreGive(s_mutex);
            return ESP_OK;
        }
        /* If pump was running under schedule, manual command takes absolute priority! */
        ESP_LOGI(TAG, "Manual ON taking priority over running schedule. Upgrading to manual session for %u seconds.",
                 (unsigned)duration_sec);
    }

    /* Energize relay and start bounded Web UI manual session */
    esp_err_t err = well_pump_apply_relay(true, ACTUATOR_OWNER_MANUAL);
    if (err == ESP_OK) {
        s_manual_session_active = true;
        s_session_source = WELL_PUMP_SOURCE_WEB_UI;
        s_manual_schedule_suppression = false;
        s_manual_start_us = esp_timer_get_time();
        s_max_runtime_sec = duration_sec;
        s_stop_reason[0] = '\\0';
        s_active_schedule_id[0] = '\\0';
        s_schedule_start_us = 0;
        well_pump_logger_start_cycle(WELL_PUMP_SOURCE_WEB_UI);
        ESP_LOGI(TAG, "Manual Well Pump turned ON via Web UI for up to %u seconds (source=WEB_UI).", (unsigned)duration_sec);
        telemetry_mgr_trigger_transition("WELL_PUMP_MANUAL_ON");
    } else {
        ESP_LOGE(TAG, "Failed to energize Well Pump relay: 0x%x", err);
    }

    xSemaphoreGive(s_mutex);
    return err;
}"""

assert old_start in content, "old_start not found!"
content = content.replace(old_start, new_start)

# 4. Update well_pump_manual_stop
old_stop = """esp_err_t well_pump_manual_stop(const char *reason)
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
    s_active_schedule_id[0] = '\\0';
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
}"""

new_stop = """esp_err_t well_pump_manual_stop(const char *reason)
{
    if (!s_mutex || xSemaphoreTake(s_mutex, portMAX_DELAY) != pdTRUE) return ESP_ERR_INVALID_STATE;

    time_t now;
    time(&now);
    bool schedule_active = scheduler_is_well_pump_schedule_active(now, NULL, NULL, 0);

    /* Immediate relay de-energization */
    esp_err_t err = well_pump_apply_relay(false, ACTUATOR_OWNER_MANUAL);
    s_manual_session_active = false;
    s_manual_schedule_suppression = schedule_active;
    s_session_source = WELL_PUMP_SOURCE_NONE;
    s_active_schedule_id[0] = '\\0';
    s_schedule_start_us = 0;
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
}"""

assert old_stop in content, "old_stop not found!"
content = content.replace(old_stop, new_stop)

# 5. Update well_pump_toggle_physical
old_toggle = """void well_pump_toggle_physical(void)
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
            s_stop_reason[0] = '\\0';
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
        if (!schedule_active) s_active_schedule_id[0] = '\\0';
        strncpy(s_stop_reason, "PHYSICAL_TOGGLE_OFF", sizeof(s_stop_reason) - 1);
        ESP_LOGI(TAG, "Physical Toggle -> OFF: Stopped manually.");
        telemetry_mgr_trigger_transition("WELL_PUMP_PHYSICAL_OFF");
    }

    xSemaphoreGive(s_mutex);
}"""

new_toggle = """void well_pump_toggle_physical(void)
{
    time_t now;
    time(&now);
    bool schedule_active = scheduler_is_well_pump_schedule_active(now, NULL, NULL, 0);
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
            s_manual_schedule_suppression = false;
            s_manual_start_us = esp_timer_get_time();
            s_max_runtime_sec = WELL_PUMP_MAX_MANUAL_RUNTIME_SEC; /* Physical button remains 30-min ceiling */
            s_stop_reason[0] = '\\0';
            s_active_schedule_id[0] = '\\0';
            s_schedule_start_us = 0;
            well_pump_logger_start_cycle(WELL_PUMP_SOURCE_PHYSICAL_BTN);
            ESP_LOGI(TAG, "Physical Toggle -> ON: Started 30-minute manual session (source=PHYSICAL_BTN).");
            telemetry_mgr_trigger_transition("WELL_PUMP_PHYSICAL_ON");
        }
    } else {
        /* Physical toggle turning OFF */
        well_pump_apply_relay(false, ACTUATOR_OWNER_MANUAL);
        s_manual_session_active = false;
        s_manual_schedule_suppression = schedule_active;
        s_session_source = WELL_PUMP_SOURCE_NONE;
        s_max_runtime_sec = WELL_PUMP_DEFAULT_WEB_MANUAL_RUNTIME_SEC;
        s_active_schedule_id[0] = '\\0';
        s_schedule_start_us = 0;
        strncpy(s_stop_reason, "PHYSICAL_TOGGLE_OFF", sizeof(s_stop_reason) - 1);
        ESP_LOGI(TAG, "Physical Toggle -> OFF: Stopped manually.");
        telemetry_mgr_trigger_transition("WELL_PUMP_PHYSICAL_OFF");
    }

    xSemaphoreGive(s_mutex);
}"""

assert old_toggle in content, "old_toggle not found!"
content = content.replace(old_toggle, new_toggle)

# 6. Update well_pump_emergency_stop
old_estop = """void well_pump_emergency_stop(void)
{
    if (!s_mutex) return;
    if (xSemaphoreTake(s_mutex, portMAX_DELAY) == pdTRUE) {
        well_pump_apply_relay(false, ACTUATOR_OWNER_SAFETY);
        s_manual_session_active = false;
        s_manual_started_during_schedule = false;
        s_manual_schedule_suppression = false;
        s_schedule_inherited_manual_run = false;
        s_session_source = WELL_PUMP_SOURCE_NONE;
        s_active_schedule_id[0] = '\\0';
        s_max_runtime_sec = WELL_PUMP_DEFAULT_WEB_MANUAL_RUNTIME_SEC;
        strncpy(s_stop_reason, "SAFETY_ESTOP", sizeof(s_stop_reason) - 1);
        xSemaphoreGive(s_mutex);
    }
}"""

new_estop = """void well_pump_emergency_stop(void)
{
    if (!s_mutex) return;
    if (xSemaphoreTake(s_mutex, portMAX_DELAY) == pdTRUE) {
        well_pump_apply_relay(false, ACTUATOR_OWNER_SAFETY);
        s_manual_session_active = false;
        s_manual_schedule_suppression = false;
        s_session_source = WELL_PUMP_SOURCE_NONE;
        s_active_schedule_id[0] = '\\0';
        s_schedule_start_us = 0;
        s_schedule_cap_latched = false;
        s_max_runtime_sec = WELL_PUMP_DEFAULT_WEB_MANUAL_RUNTIME_SEC;
        strncpy(s_stop_reason, "SAFETY_ESTOP", sizeof(s_stop_reason) - 1);
        xSemaphoreGive(s_mutex);
    }
}"""

assert old_estop in content, "old_estop not found!"
content = content.replace(old_estop, new_estop)

# 7. Update well_pump_reconcile_schedule
old_rec = """esp_err_t well_pump_reconcile_schedule(time_t now)
{
    if (!s_mutex || xSemaphoreTake(s_mutex, portMAX_DELAY) != pdTRUE) return ESP_ERR_INVALID_STATE;

    bool currently_on = actuator_hal_get_state(ACTUATOR_WELL_PUMP);

    if (actuator_hal_is_emergency_stopped() || !safety_monitor_allows_commands()) {
        if (currently_on) {
            well_pump_apply_relay(false, ACTUATOR_OWNER_SAFETY);
            s_manual_session_active = false;
            s_manual_started_during_schedule = false;
            s_session_source = WELL_PUMP_SOURCE_NONE;
            s_active_schedule_id[0] = '\\0';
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
        if (currently_on && !s_manual_session_active && s_active_schedule_id[0] != '\\0') {
            well_pump_apply_relay(false, s_schedule_inherited_manual_run ? ACTUATOR_OWNER_MANUAL : ACTUATOR_OWNER_SCHEDULER);
            s_active_schedule_id[0] = '\\0';
            s_schedule_inherited_manual_run = false;
            s_session_source = WELL_PUMP_SOURCE_NONE;
            s_max_runtime_sec = WELL_PUMP_DEFAULT_WEB_MANUAL_RUNTIME_SEC;
            strncpy(s_stop_reason, "SCHEDULE_STOP", sizeof(s_stop_reason) - 1);
            ESP_LOGI(TAG, "Schedule window ended: Well Pump OFF.");
            telemetry_mgr_trigger_transition("WELL_PUMP_AUTO_OFF");
        } else if (s_active_schedule_id[0] != '\\0') {
            s_active_schedule_id[0] = '\\0';
            s_schedule_inherited_manual_run = false;
            s_session_source = WELL_PUMP_SOURCE_NONE;
            s_max_runtime_sec = WELL_PUMP_DEFAULT_WEB_MANUAL_RUNTIME_SEC;
        }
    }

    xSemaphoreGive(s_mutex);
    return ESP_OK;
}"""

new_rec = """esp_err_t well_pump_reconcile_schedule(time_t now)
{
    if (!s_mutex || xSemaphoreTake(s_mutex, portMAX_DELAY) != pdTRUE) return ESP_ERR_INVALID_STATE;

    bool currently_on = actuator_hal_get_state(ACTUATOR_WELL_PUMP);

    if (actuator_hal_is_emergency_stopped() || !safety_monitor_allows_commands()) {
        if (currently_on) {
            well_pump_apply_relay(false, ACTUATOR_OWNER_SAFETY);
            s_manual_session_active = false;
            s_session_source = WELL_PUMP_SOURCE_NONE;
            s_active_schedule_id[0] = '\\0';
            s_schedule_start_us = 0;
            s_schedule_cap_latched = false;
            s_max_runtime_sec = WELL_PUMP_DEFAULT_WEB_MANUAL_RUNTIME_SEC;
        }
        xSemaphoreGive(s_mutex);
        return ESP_OK;
    }

    /* CRITICAL: Manual Priority Protection
     * When a manual session is active (via Web UI or physical button),
     * manual control has absolute precedence over automated schedules.
     * The scheduler must NOT stop the pump, must NOT change s_session_source,
     * must NOT alter s_max_runtime_sec, and must NOT take over ownership. */
    if (s_manual_session_active) {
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
        if (currently_on && !s_manual_session_active && s_active_schedule_id[0] != '\\0') {
            well_pump_apply_relay(false, ACTUATOR_OWNER_SCHEDULER);
            s_active_schedule_id[0] = '\\0';
            s_session_source = WELL_PUMP_SOURCE_NONE;
            s_max_runtime_sec = WELL_PUMP_DEFAULT_WEB_MANUAL_RUNTIME_SEC;
            strncpy(s_stop_reason, "SCHEDULE_STOP", sizeof(s_stop_reason) - 1);
            ESP_LOGI(TAG, "Schedule window ended: Well Pump OFF.");
            telemetry_mgr_trigger_transition("WELL_PUMP_AUTO_OFF");
        } else if (s_active_schedule_id[0] != '\\0') {
            s_active_schedule_id[0] = '\\0';
            s_session_source = WELL_PUMP_SOURCE_NONE;
            s_max_runtime_sec = WELL_PUMP_DEFAULT_WEB_MANUAL_RUNTIME_SEC;
        }
    }

    xSemaphoreGive(s_mutex);
    return ESP_OK;
}"""

assert old_rec in content, "old_rec not found!"
content = content.replace(old_rec, new_rec)

with open(path, 'w', encoding='utf-8', newline='\r\n') as f:
    f.write(content)

print("Patch applied successfully!")

