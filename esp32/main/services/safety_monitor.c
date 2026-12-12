#include "services/safety_monitor.h"
#include "config/pin_config.h"
#include "services/command_mgr.h"
#include "services/event_mgr.h"
#include "services/transfer_mgr.h"
#include "services/fertigation_mgr.h"
#include "hal/sensor_hal.h"
#include "hal/actuator_hal.h"
#include "hal/hardware_registry.h"
#include "services/alarm_mgr.h"
#include "storage/storage_mgr.h"
#include "services/telemetry_mgr.h"
#include "config/system_config.h"
#include "esp_task_wdt.h"
#include "esp_log.h"
#include "esp_timer.h"
#include "freertos/FreeRTOS.h"
#include "freertos/task.h"
#include "freertos/semphr.h"
#include "cJSON.h"
#include <string.h>
#include <strings.h>
#include <stdio.h>
#include <stdlib.h>

static const char *TAG = "SAFETY_MONITOR";
#define SAFETY_SENSOR_STALE_MS                  15000ULL
#define SAFETY_WATER_TEMP_THRESHOLD_C           45.0f
#define SAFETY_WATER_TEMP_CONFIRM_COUNT         3U       /* 3 follow-up checks every 30s before E-Stop */
#define SAFETY_WATER_TEMP_CONFIRM_INTERVAL_MS   30000LL  /* 30s between confirmation checks (~90s total) */
#define SAFETY_WATER_TEMP_SAMPLE_STALE_MS       60000LL  /* Max age of DS18B20 reading for valid check */
#define SAFETY_DEFAULT_FLOW_TIMEOUT_SEC         30U
#define SAFETY_DEFAULT_PUMP_MAX_SEC     3600U  /* 60 minutes (Pompa Air / Distribusi / Sumur) */
#define SAFETY_DEFAULT_FAN_MAX_SEC      28800U /* 8 hours (Exhaust Fan / Blower) */
#define SAFETY_DEFAULT_DOSING_MAX_SEC   3600U  /* 60 minutes (Pompa Dosing Nutrisi / Asam) */
#define SAFETY_DEFAULT_VALVE_MAX_SEC    3600U  /* 60 minutes (Katup Solenoid) */
#define MAX_FLOW_WATCH 64

typedef struct {
    bool valid;
    char component_id[40];
    int64_t start_us;
    uint32_t baseline_pulses;
    uint32_t last_pulses;
    bool flow_seen;
} flow_watch_t;

static safety_state_t s_state = SAFETY_STATE_NORMAL;
static bool s_fault_latched = false;
static bool s_maintenance_required = false;
static char s_fault_code[48] = {0};
static char s_fault_message[128] = {0};
static SemaphoreHandle_t s_mutex = NULL;
static flow_watch_t s_flow_watch[MAX_FLOW_WATCH];
static bool s_tamper_is_open = false;
static bool s_tamper_latched = false;
static int64_t s_tamper_last_repeat_log_ms = 0;
static int64_t s_fert_dry_first_seen_us = 0;
static int64_t s_fert_dry_first_seen_us_gh2 = 0;
static bool s_tank_low_gh1_tripped = false;
static bool s_tank_low_gh2_tripped = false;

/* Water over-temperature 3x30s confirmation state (SP-102) */
static bool s_water_temp_pending = false;
static uint8_t s_water_temp_confirm_count = 0;
static int64_t s_water_temp_next_check_ms = 0;
static int64_t s_water_temp_last_sample_ms = 0;

static void copy_out(char *dst, size_t dst_len, const char *src)
{
    if (!dst || dst_len == 0) return;
    dst[0] = '\0';
    if (!src) return;
    strncpy(dst, src, dst_len - 1);
    dst[dst_len - 1] = '\0';
}

static bool is_pump_role(const hw_component_info_t *component)
{
    if (!component) return false;
    const char *r = component->role;
    const char *t = component->supported_type_id;
    return (r && (strcasestr(r, "PUMP") || strcasestr(r, "FERTIGATION"))) ||
           (t && strcasestr(t, "PUMP"));
}

static bool is_fan_role(const hw_component_info_t *component)
{
    if (!component) return false;
    return (component->role[0] && (strcasestr(component->role, "FAN") || strcasestr(component->role, "BLOWER"))) ||
           (component->supported_type_id[0] && (strcasestr(component->supported_type_id, "FAN") || strcasestr(component->supported_type_id, "BLOWER")));
}

static bool is_valve_role(const hw_component_info_t *component)
{
    if (!component) return false;
    return (component->role[0] && strcasestr(component->role, "VALVE")) ||
           (component->supported_type_id[0] && strcasestr(component->supported_type_id, "VALVE"));
}

static bool role_needs_flow(const hw_component_info_t *component)
{
    if (!component) return false;
    /* FS400A delivery flow watchdog eliminated per user mandate.
     * Only raw water filling uses flow verification via ZJ-B1. */
    return strcasestr(component->role, "RAW_SUBMERSIBLE") ||
           strcasestr(component->supported_type_id, "RAW_SUBMERSIBLE");
}

static bool role_needs_lower_float_protection(const hw_component_info_t *component)
{
    if (!component) return false;
    return strcasestr(component->role, "DISTRIBUTION_PUMP") ||
           strcasestr(component->role, "DELIVERY_PUMP") ||
           strcasestr(component->role, "FERTIGATION_PUMP") ||
           strcasestr(component->role, "FERTIGATION_GH2") ||
           strcasestr(component->role, "DIST_PUMP") ||
           strcasestr(component->supported_type_id, "DISTRIBUTION_PUMP") ||
           strcasestr(component->supported_type_id, "DIST_PUMP");
}

static bool component_is_gh2_dist(const hw_component_info_t *component)
{
    if (!component) return false;
    return strcasecmp(component->component_id, "pump_dist_gh2") == 0 ||
           strcasecmp(component->component_id, "pump_fert_gh2") == 0 ||
           strcasecmp(component->role, "DIST_PUMP_GH2") == 0 ||
           strcasecmp(component->role, "FERTIGATION_GH2") == 0 ||
           (component->wiring.interface == HW_INTERFACE_I2C &&
            component->wiring.channel == PCF_PIN_RELAY_CH3) ||
           hardware_registry_is_gh2(component->assignment.gh_id);
}

static uint32_t json_u32(const cJSON *obj, const char *key, uint32_t fallback)
{
    cJSON *item = obj ? cJSON_GetObjectItem(obj, key) : NULL;
    if (!item || !cJSON_IsNumber(item) || item->valuedouble < 0.0 || item->valuedouble > 4294967295.0) return fallback;
    return (uint32_t)item->valuedouble;
}

static bool json_bool(const cJSON *obj, const char *key, bool fallback)
{
    cJSON *item = obj ? cJSON_GetObjectItem(obj, key) : NULL;
    return item ? cJSON_IsTrue(item) : fallback;
}

static void component_safety_policy(const hw_component_info_t *component,
                                    uint32_t *out_max_runtime,
                                    uint32_t *out_flow_timeout,
                                    bool *out_high_level_required,
                                    bool *out_external_high_level_ok)
{
    uint32_t max_runtime = SAFETY_DEFAULT_PUMP_MAX_SEC;
    if (is_fan_role(component)) max_runtime = SAFETY_DEFAULT_FAN_MAX_SEC;
    else if (is_valve_role(component)) max_runtime = SAFETY_DEFAULT_VALVE_MAX_SEC;
    else if (strcasestr(component->role, "DOSING")) max_runtime = SAFETY_DEFAULT_DOSING_MAX_SEC;

    uint32_t flow_timeout = SAFETY_DEFAULT_FLOW_TIMEOUT_SEC;
    bool high_required = false;
    bool external_high_ok = false;

    // RC-8: Baca safety fields dari pre-parsed cache (diisi saat registry load)
    // alih-alih cJSON_Parse setiap 500ms untuk setiap aktuator (40+ cJSON_Parse
    // calls per second dengan 20 aktuator). Cache menyimpan nilai mentah dari
    // JSON; nilai 0 di sini berarti "tidak di-set di JSON, pakai default
    // role-based". Fallback cJSON_Parse hanya jika cache invalid.
    if (component->safety_params.valid) {
        if (component->safety_params.max_runtime_sec != 0)
            max_runtime = component->safety_params.max_runtime_sec;
        if (component->safety_params.flow_timeout_sec != 0)
            flow_timeout = component->safety_params.flow_timeout_sec;
        high_required = component->safety_params.require_high_level_protection;
        external_high_ok = component->safety_params.external_high_level_interlock;
    } else {
        cJSON *params = cJSON_Parse(component->parameters_json[0] ? component->parameters_json : "{}");
        if (params) {
            cJSON *safety = cJSON_GetObjectItem(params, "safety");
            if (!safety) safety = params; /* backward-compatible parameter placement */
            max_runtime = json_u32(safety, "maxRuntimeSec", max_runtime);
            flow_timeout = json_u32(safety, "flowTimeoutSec", flow_timeout);
            high_required = json_bool(safety, "requireHighLevelProtection", false);
            external_high_ok = json_bool(safety, "externalHighLevelInterlock", false);
            cJSON_Delete(params);
        }
    }

    if (max_runtime == 0) max_runtime = 1;
    if (flow_timeout == 0) flow_timeout = 1;
    if (out_max_runtime) *out_max_runtime = max_runtime;
    if (out_flow_timeout) *out_flow_timeout = flow_timeout;
    if (out_high_level_required) *out_high_level_required = high_required;
    if (out_external_high_level_ok) *out_external_high_level_ok = external_high_ok;
}

static flow_watch_t *flow_watch_find(const char *component_id, bool create)
{
    flow_watch_t *free_slot = NULL;
    for (size_t i = 0; i < MAX_FLOW_WATCH; ++i) {
        if (s_flow_watch[i].valid && strcmp(s_flow_watch[i].component_id, component_id) == 0) return &s_flow_watch[i];
        if (!s_flow_watch[i].valid && !free_slot) free_slot = &s_flow_watch[i];
    }
    if (!create || !free_slot) return NULL;
    memset(free_slot, 0, sizeof(*free_slot));
    free_slot->valid = true;
    strncpy(free_slot->component_id, component_id, sizeof(free_slot->component_id) - 1);
    return free_slot;
}

static void safety_set_fault(const char *code, const char *message, bool global_estop, bool maintenance_required)
{
    bool new_fault = false;
    if (xSemaphoreTake(s_mutex, portMAX_DELAY) != pdTRUE) return;
    const char *fault_code = code ? code : "SAFETY_FAULT";
    if (!s_fault_latched || strcmp(s_fault_code, fault_code) != 0) {
        copy_out(s_fault_code, sizeof(s_fault_code), fault_code);
        copy_out(s_fault_message, sizeof(s_fault_message), message ? message : "Safety fault");
        new_fault = true;
    }
    if (strcmp(fault_code, "TANK_LOW") == 0) {
        // TANK_LOW is dry-run protection for active distribution pumps, NOT a persistent system lock
        s_fault_latched = false;
        s_state = SAFETY_STATE_NORMAL;
    } else {
        s_fault_latched = true;
        if (maintenance_required) s_maintenance_required = true;
        s_state = global_estop ? SAFETY_STATE_EMERGENCY_STOP : SAFETY_STATE_FAULT;
    }
    xSemaphoreGive(s_mutex);

    if (global_estop) {
        if (!actuator_hal_is_emergency_stopped()) {
            actuator_hal_emergency_stop();
        }
        // Centralized Alarm Integration: raise critical fault alarm immediately after
        // actuator shutdown (before command_mgr notification) so fault timestamp aligns with E-Stop.
        (void)alarm_mgr_raise(ALARM_PRIO_CRITICAL, fault_code, message ? message : "Critical safety trip", NULL, NULL);
        (void)command_mgr_notify_safety_trip(fault_code, message ? message : "Safety fault");
    } else {
        if (strcmp(fault_code, "TANK_LOW") != 0) {
            (void)alarm_mgr_raise(ALARM_PRIO_SAFETY_FAULT, fault_code, message ? message : "Safety operational fault", NULL, NULL);
        }
    }

    if (new_fault) {
        const char *msg = message ? message : "Safety fault";
        (void)event_mgr_log(maintenance_required ? LOG_LEVEL_CRITICAL : LOG_LEVEL_ERROR,
                            "SAFETY", fault_code, msg, NULL);
        if (strstr(fault_code, "SENSOR") || strstr(fault_code, "FLOW_TIMEOUT")) {
            (void)event_mgr_log(LOG_LEVEL_ERROR, "SENSOR", "SENSOR_FAULT", msg, NULL);
        }
    }
}

static bool sensor_snapshot_fresh(const sensor_readings_t *sensors)
{
    if (!sensors) return false;
    const int64_t now_ms = esp_timer_get_time() / 1000LL;
    if (sensors->last_sample_timestamp <= 0) return false;
    return (now_ms - sensors->last_sample_timestamp) <= (int64_t)SAFETY_SENSOR_STALE_MS;
}

static void safety_monitor_task(void *arg)
{
    (void)arg;
    ESP_LOGI(TAG, "Safety monitor task running at priority %d", TASK_SAFETY_MONITOR_PRIO);
    // RC-7: Register to Task WDT for diagnostics.
    esp_task_wdt_add(NULL);
            while (1) {
                esp_task_wdt_reset();  // RC-7: Feed WDT each iteration
                sensor_readings_t sensors;
                if (sensor_hal_get_readings(&sensors) != ESP_OK) {
                    vTaskDelay(pdMS_TO_TICKS(500));
                    continue;
                }

                if (actuator_hal_is_emergency_stopped()) {
                    bool need_sync = false;
                    if (xSemaphoreTake(s_mutex, portMAX_DELAY) == pdTRUE) {
                        need_sync = (s_state != SAFETY_STATE_EMERGENCY_STOP || !s_fault_latched);
                        s_state = SAFETY_STATE_EMERGENCY_STOP;
                        s_fault_latched = true;
                        if (!s_fault_code[0]) copy_out(s_fault_code, sizeof(s_fault_code), "EMERGENCY_STOP_ACTIVE");
                        xSemaphoreGive(s_mutex);
                    }
                    if (need_sync) {
                        (void)command_mgr_notify_safety_trip("EMERGENCY_STOP_ACTIVE", "Physical emergency stop latch is active.");
                    }
                }

                /* Tamper Loop Supervision (Anti-theft Pump Security):
                 * Supervised security warning and alarm indication with Latching Alarm ("Acknowledge & Close").
                 * NOTE: Tamper OPEN does NOT trigger global emergency stop or shutdown actuators.
                 * It raises CRITICAL buzzer/visual alarm, notifies Web UI ("PERIKSA POMPA"),
                 * and latches the alarm state. If wire is reconnected, alarm remains LATCHED
                 * until operator explicitly acknowledges and closes it. */
#if FEATURE_TAMPER_LOOP_ENABLED
                bool tamper_ok = sensor_hal_poll_tamper();
                int64_t now_ms = esp_timer_get_time() / 1000LL;

                if (!tamper_ok) {
                    if (!s_tamper_is_open) {
                        /* Transition CLOSED -> OPEN */
                        s_tamper_is_open = true;
                        s_tamper_latched = true;
                        s_tamper_last_repeat_log_ms = now_ms;
                        ESP_LOGW(TAG, "Tamper loop opened: raising warning alarm (TAMPER OPEN)");
                        (void)event_mgr_log(LOG_LEVEL_CRITICAL, "SAFETY", "TAMPER_LOOP_OPEN",
                                            "⚠ TAMPER LOOP OPEN — PERIKSA POMPA", NULL);
                        (void)alarm_mgr_rearm("TAMPER_LOOP_OPEN");
                        (void)alarm_mgr_raise(ALARM_PRIO_CRITICAL, "TAMPER_LOOP_OPEN",
                                              "⚠ TAMPER LOOP OPEN — PERIKSA POMPA", NULL, NULL);
                        telemetry_mgr_trigger_transition("TAMPER_OPEN");
                    } else {
                        /* Tamper remains OPEN: Repeat warning every 30 seconds */
                        if ((now_ms - s_tamper_last_repeat_log_ms) >= 30000LL) {
                            s_tamper_last_repeat_log_ms = now_ms;
                            ESP_LOGW(TAG, "Tamper loop remains open: repeating warning (TAMPER OPEN)");
                            (void)event_mgr_log(LOG_LEVEL_WARNING, "SAFETY", "TAMPER_LOOP_OPEN",
                                                "⚠ TAMPER LOOP OPEN — PERIKSA POMPA", NULL);
                            (void)alarm_mgr_raise(ALARM_PRIO_CRITICAL, "TAMPER_LOOP_OPEN",
                                                  "⚠ TAMPER LOOP OPEN — PERIKSA POMPA", NULL, NULL);
                        }
                    }
                } else {
                    if (s_tamper_is_open) {
                        /* Transition OPEN -> CLOSED: physical loop intact, but alarm stays LATCHED */
                        s_tamper_is_open = false;
                        s_tamper_last_repeat_log_ms = 0;
                        ESP_LOGI(TAG, "Tamper loop physically closed: wire reconnected, alarm remains LATCHED until operator Acknowledge & Close");
                        (void)event_mgr_log(LOG_LEVEL_WARNING, "SAFETY", "TAMPER_RECONNECTED_LATCHED",
                                            "Kawat tamper loop tersambung kembali. Alarm tetap terkunci (LATCHED) sampai diverifikasi dan ditutup oleh operator.", NULL);
                        (void)alarm_mgr_raise(ALARM_PRIO_CRITICAL, "TAMPER_LOOP_OPEN",
                                              "⚠ TAMPER LOOP OPEN — PERIKSA POMPA (Kawat Tersambung, Menunggu Acknowledge & Close)", NULL, NULL);
                        telemetry_mgr_trigger_transition("TAMPER_RECONNECTED");
                    }
                }
#endif
                /* Water Over-Temperature Interlock with 3x 30-second Confirmation (SP-102):
                 * On initial anomaly (> 45.0 C), do NOT trigger immediate E-Stop.
                 * Wait and re-check 3 times spaced 30 seconds apart (~90s total), verifying
                 * that each check uses a fresh DS18B20 conversion (temp_updated_ms advanced).
                 * Only if all 3 checks confirm > 45.0 C does the system trigger WATER_TEMP_HIGH
                 * global Emergency Stop. Auto-cancels immediately if temperature drops <= 45.0 C
                 * or if sensor becomes unavailable/stale. */
                {
                    const int64_t temp_now_ms = esp_timer_get_time() / 1000LL;
                    const bool water_temp_valid =
                        (sensors.temp_state == SENSOR_STATE_VALID && sensors.temp_updated_ms > 0);
                    const bool water_temp_fresh =
                        water_temp_valid &&
                        ((temp_now_ms - sensors.temp_updated_ms) <= SAFETY_WATER_TEMP_SAMPLE_STALE_MS);

                    if (water_temp_fresh && sensors.temperature_c > SAFETY_WATER_TEMP_THRESHOLD_C) {
                        if (!s_water_temp_pending) {
                            s_water_temp_pending = true;
                            s_water_temp_confirm_count = 0;
                            s_water_temp_last_sample_ms = sensors.temp_updated_ms;
                            s_water_temp_next_check_ms = temp_now_ms + SAFETY_WATER_TEMP_CONFIRM_INTERVAL_MS;
                            char warn_msg[128];
                            snprintf(warn_msg, sizeof(warn_msg),
                                     "Water temp anomaly %.2f C (> %.1f C): confirming %ux every 30s before E-Stop.",
                                     sensors.temperature_c, SAFETY_WATER_TEMP_THRESHOLD_C,
                                     (unsigned)SAFETY_WATER_TEMP_CONFIRM_COUNT);
                            ESP_LOGW(TAG, "%s", warn_msg);
                            (void)event_mgr_log(LOG_LEVEL_WARNING, "SAFETY", "WATER_TEMP_ANOMALY_PENDING",
                                                warn_msg, "temp_ds18b20");
                        } else if (temp_now_ms >= s_water_temp_next_check_ms) {
                            if (sensors.temp_updated_ms > s_water_temp_last_sample_ms) {
                                s_water_temp_last_sample_ms = sensors.temp_updated_ms;
                                s_water_temp_next_check_ms = temp_now_ms + SAFETY_WATER_TEMP_CONFIRM_INTERVAL_MS;
                                if (s_water_temp_confirm_count < SAFETY_WATER_TEMP_CONFIRM_COUNT) {
                                    s_water_temp_confirm_count++;
                                }
                                if (s_water_temp_confirm_count >= SAFETY_WATER_TEMP_CONFIRM_COUNT) {
                                    char fault_msg[128];
                                    snprintf(fault_msg, sizeof(fault_msg),
                                             "Water temperature exceeded %.1f C (confirmed %u/%u every 30s, measured: %.2f C).",
                                             SAFETY_WATER_TEMP_THRESHOLD_C,
                                             (unsigned)SAFETY_WATER_TEMP_CONFIRM_COUNT,
                                             (unsigned)SAFETY_WATER_TEMP_CONFIRM_COUNT,
                                             sensors.temperature_c);
                                    safety_set_fault("WATER_TEMP_HIGH", fault_msg, true, false);
                                } else {
                                    char step_msg[128];
                                    snprintf(step_msg, sizeof(step_msg),
                                             "Water temp anomaly check %u/%u still high (%.2f C); next check in 30s.",
                                             (unsigned)s_water_temp_confirm_count,
                                             (unsigned)SAFETY_WATER_TEMP_CONFIRM_COUNT,
                                             sensors.temperature_c);
                                    ESP_LOGW(TAG, "%s", step_msg);
                                    (void)event_mgr_log(LOG_LEVEL_WARNING, "SAFETY", "WATER_TEMP_ANOMALY_CHECK",
                                                        step_msg, "temp_ds18b20");
                                }
                            }
                        }
                    } else if (s_water_temp_pending) {
                        if (water_temp_fresh) {
                            char clear_msg[128];
                            snprintf(clear_msg, sizeof(clear_msg),
                                     "Water temp anomaly cleared before E-Stop (%.2f C <= %.1f C at check %u/%u).",
                                     sensors.temperature_c, SAFETY_WATER_TEMP_THRESHOLD_C,
                                     (unsigned)s_water_temp_confirm_count,
                                     (unsigned)SAFETY_WATER_TEMP_CONFIRM_COUNT);
                            ESP_LOGI(TAG, "%s", clear_msg);
                            (void)event_mgr_log(LOG_LEVEL_INFO, "SAFETY", "WATER_TEMP_ANOMALY_CLEARED",
                                                clear_msg, "temp_ds18b20");
                        } else {
                            ESP_LOGW(TAG, "Water temp anomaly confirmation cancelled: DS18B20 unavailable/stale.");
                        }
                        s_water_temp_pending = false;
                        s_water_temp_confirm_count = 0;
                        s_water_temp_next_check_ms = 0;
                        s_water_temp_last_sample_ms = 0;
                    }
                }

                /* Per-GH Independent Low-Level Dry-Run Protection (SP-081):
                 * - GH 1 lower float (GPIO 10) protects ONLY GH 1 distribution pumps (pump_dist, P1).
                 * - GH 2 lower float (GPIO 2) protects ONLY GH 2 distribution pumps (pump_dist_gh2, P2).
                 * Raw water fill pumps (RAW_SUBMERSIBLE, WELL_PUMP) and calibration-owned pumps are exempt. */
                if (!sensors.float_lower_ok) {
                    if (!transfer_mgr_is_fertigation_running()) {
                        s_fert_dry_first_seen_us = 0;
                    }
                    const size_t count = hardware_registry_get_count();
                    for (size_t i = 0; i < count; ++i) {
                        hw_component_info_t info;
                        if (hardware_registry_get_by_index(i, &info) != ESP_OK || !hardware_registry_is_operational(info.component_id)) continue;
                        if (!role_needs_lower_float_protection(&info) || component_is_gh2_dist(&info)) continue;
                        bool on = false; actuator_owner_t owner; uint32_t runtime = 0;
                        if (actuator_hal_get_component_status(info.component_id, &on, &owner, &runtime) == ESP_OK && on) {
                            if (owner == ACTUATOR_OWNER_CALIBRATION) continue;
                            const bool is_transfer_owned = (owner == ACTUATOR_OWNER_FERTIGATION || owner == ACTUATOR_OWNER_TRANSFER);
                            if (is_transfer_owned && transfer_mgr_is_fertigation_running() && transfer_mgr_is_active_delivery_healthy()) {
                                if (s_fert_dry_first_seen_us == 0) {
                                    s_fert_dry_first_seen_us = esp_timer_get_time();
                                    ESP_LOGI(TAG, "GH1 lower float DRY on active transfer: granting 2.0s worker grace period for '%s'.",
                                             info.component_id);
                                }
                                if ((esp_timer_get_time() - s_fert_dry_first_seen_us) < 2000000LL) {
                                    continue;
                                }
                                ESP_LOGE(TAG, "GH1 transfer worker 2.0s grace period EXPIRED with pump '%s' still ON: safety failsafe taking over!",
                                         info.component_id);
                            }
                            (void)actuator_hal_force_off_component(info.component_id);
                            s_tank_low_gh1_tripped = true;
                            safety_set_fault("TANK_LOW", "GH1 lower-level protection stopped active distribution pump.", false, false);
                            (void)command_mgr_notify_component_safety_fault(info.component_id, "TANK_LOW", "GH1 lower-level protection stopped the component.");
                        }
                    }
                } else {
                    s_fert_dry_first_seen_us = 0;
                }

                if (!sensors.float_lower_gh2_ok) {
                    if (!transfer_mgr_is_fertigation_running()) {
                        s_fert_dry_first_seen_us_gh2 = 0;
                    }
                    const size_t count = hardware_registry_get_count();
                    bool handled_in_registry = false;
                    for (size_t i = 0; i < count; ++i) {
                        hw_component_info_t info;
                        if (hardware_registry_get_by_index(i, &info) != ESP_OK || !hardware_registry_is_operational(info.component_id)) continue;
                        if (!role_needs_lower_float_protection(&info) || !component_is_gh2_dist(&info)) continue;
                        handled_in_registry = true;
                        bool on = false; actuator_owner_t owner; uint32_t runtime = 0;
                        if (actuator_hal_get_component_status(info.component_id, &on, &owner, &runtime) == ESP_OK && on) {
                            if (owner == ACTUATOR_OWNER_CALIBRATION) continue;
                            const bool is_transfer_owned = (owner == ACTUATOR_OWNER_FERTIGATION || owner == ACTUATOR_OWNER_TRANSFER);
                            if (is_transfer_owned && transfer_mgr_is_fertigation_running() && transfer_mgr_is_active_delivery_healthy()) {
                                if (s_fert_dry_first_seen_us_gh2 == 0) {
                                    s_fert_dry_first_seen_us_gh2 = esp_timer_get_time();
                                    ESP_LOGI(TAG, "GH2 lower float DRY on active transfer: granting 2.0s worker grace period for '%s'.",
                                             info.component_id);
                                }
                                if ((esp_timer_get_time() - s_fert_dry_first_seen_us_gh2) < 2000000LL) {
                                    continue;
                                }
                                ESP_LOGE(TAG, "GH2 transfer worker 2.0s grace period EXPIRED with pump '%s' still ON: safety failsafe taking over!",
                                         info.component_id);
                            }
                            (void)actuator_hal_force_off_component(info.component_id);
                            s_tank_low_gh2_tripped = true;
                            safety_set_fault("TANK_LOW", "GH2 lower-level protection stopped active distribution pump.", false, false);
                            (void)command_mgr_notify_component_safety_fault(info.component_id, "TANK_LOW", "GH2 lower-level protection stopped the component.");
                        }
                    }
                    /* Direct HAL failsafe if pump_dist_gh2 is ON even when not yet in components.json */
                    if (!handled_in_registry) {
                        bool gh2_on = false;
                        actuator_owner_t gh2_owner = ACTUATOR_OWNER_NONE;
                        uint32_t gh2_rt = 0;
                        if (actuator_hal_get_component_status("pump_dist_gh2", &gh2_on, &gh2_owner, &gh2_rt) == ESP_OK && gh2_on) {
                            if (gh2_owner != ACTUATOR_OWNER_CALIBRATION) {
                                const bool is_transfer_owned = (gh2_owner == ACTUATOR_OWNER_FERTIGATION || gh2_owner == ACTUATOR_OWNER_TRANSFER);
                                bool in_grace = false;
                                if (is_transfer_owned && transfer_mgr_is_fertigation_running() && transfer_mgr_is_active_delivery_healthy()) {
                                    if (s_fert_dry_first_seen_us_gh2 == 0) {
                                        s_fert_dry_first_seen_us_gh2 = esp_timer_get_time();
                                    }
                                    if ((esp_timer_get_time() - s_fert_dry_first_seen_us_gh2) < 2000000LL) {
                                        in_grace = true;
                                    }
                                }
                                if (!in_grace) {
                                    (void)actuator_hal_force_off_component("pump_dist_gh2");
                                    s_tank_low_gh2_tripped = true;
                                    safety_set_fault("TANK_LOW", "GH2 lower-level protection stopped Fertigation GH 2 pump.", false, false);
                                }
                            }
                        }
                    }
                } else {
                    s_fert_dry_first_seen_us_gh2 = 0;
                }

                if (sensors.float_lower_ok) {
                    s_tank_low_gh1_tripped = false;
                    (void)actuator_hal_release_component("pump_dist", ACTUATOR_OWNER_SAFETY);
                }
                if (sensors.float_lower_gh2_ok) {
                    s_tank_low_gh2_tripped = false;
                    (void)actuator_hal_release_component("pump_dist_gh2", ACTUATOR_OWNER_SAFETY);
                }
                if (!s_tank_low_gh1_tripped && !s_tank_low_gh2_tripped) {
                    (void)alarm_mgr_resolve("TANK_LOW", NULL);
                    if (xSemaphoreTake(s_mutex, pdMS_TO_TICKS(50)) == pdTRUE) {
                        if (strcmp(s_fault_code, "TANK_LOW") == 0) {
                            s_fault_latched = false;
                            s_fault_code[0] = '\0';
                            s_fault_message[0] = '\0';
                            if (s_state == SAFETY_STATE_FAULT) {
                                s_state = SAFETY_STATE_NORMAL;
                            }
                        }
                        xSemaphoreGive(s_mutex);
                    }
                }

                const bool sensors_fresh = sensor_snapshot_fresh(&sensors);
                if (!sensors_fresh) {
                    /* Existing ON commands are failed safe. New commands are rejected by authorization. */
                    const size_t count = hardware_registry_get_count();
                    for (size_t i = 0; i < count; ++i) {
                        hw_component_info_t info;
                        if (hardware_registry_get_by_index(i, &info) != ESP_OK) continue;
                        if (!role_needs_flow(&info)) continue;
                        bool on = false; actuator_owner_t owner; uint32_t runtime = 0;
                        if (actuator_hal_get_component_status(info.component_id, &on, &owner, &runtime) == ESP_OK && on) {
                            if (owner == ACTUATOR_OWNER_CALIBRATION) continue;
                            (void)actuator_hal_force_off_component(info.component_id);
                            safety_set_fault("SAFETY_SENSOR_STALE", "Safety sensor sample is stale while a protected pump is running.", false, false);
                            (void)command_mgr_notify_component_safety_fault(info.component_id, "SAFETY_SENSOR_STALE", "Safety sensor became stale.");
                            (void)alarm_mgr_raise(ALARM_PRIO_SAFETY_FAULT, "SAFETY_SENSOR_STALE", "Safety sensor sample is stale while a protected pump is running.", info.component_id, info.assignment.gh_id);
                        }
                    }
                } else {
                    (void)alarm_mgr_resolve("SAFETY_SENSOR_STALE", NULL);
                }

                const size_t count = hardware_registry_get_count();
                for (size_t i = 0; i < count; ++i) {
                    hw_component_info_t info;
                    if (hardware_registry_get_by_index(i, &info) != ESP_OK || !hardware_registry_is_operational(info.component_id)) continue;
                    if (!is_pump_role(&info) && !is_valve_role(&info) && !is_fan_role(&info)) continue;

                    bool on = false; actuator_owner_t owner; uint32_t runtime_sec = 0;
                    if (actuator_hal_get_component_status(info.component_id, &on, &owner, &runtime_sec) != ESP_OK) continue;
                    uint32_t max_runtime = 0, flow_timeout = 0; bool high_required = false, external_high_ok = false;
                    component_safety_policy(&info, &max_runtime, &flow_timeout, &high_required, &external_high_ok);
                    (void)high_required; (void)external_high_ok;

                    if (on && runtime_sec > max_runtime) {
                        (void)actuator_hal_force_off_component(info.component_id);
                        safety_set_fault("ACTUATOR_MAX_RUNTIME", "Configured actuator maximum runtime exceeded; component forced OFF.", false, false);
                        (void)command_mgr_notify_component_safety_fault(info.component_id, "ACTUATOR_MAX_RUNTIME", "Maximum runtime exceeded.");
                        (void)alarm_mgr_raise(ALARM_PRIO_SAFETY_FAULT, "ACTUATOR_MAX_RUNTIME", "Configured actuator maximum runtime exceeded; component forced OFF.", info.component_id, info.assignment.gh_id);
                        continue;
                    }

                    if (on && role_needs_flow(&info) && sensors_fresh) {
                        if (owner == ACTUATOR_OWNER_CALIBRATION) {
                            // Flow watchdog during calibration is managed by calibration_mgr
                            continue;
                        }
                        flow_watch_t *watch = flow_watch_find(info.component_id, true);
                        if (!watch) continue;
                        uint32_t pulses = sensors.total_pulses_raw_zjb1;
                        if (watch->start_us == 0) {
                            watch->start_us = esp_timer_get_time();
                            watch->baseline_pulses = pulses;
                            watch->last_pulses = pulses;
                            watch->flow_seen = false;
                        } else if (pulses != watch->last_pulses) {
                            watch->flow_seen = true;
                            watch->last_pulses = pulses;
                        }
                        uint64_t elapsed_sec = (uint64_t)((esp_timer_get_time() - watch->start_us) / 1000000ULL);
                        if (!watch->flow_seen && elapsed_sec >= flow_timeout) {
                            (void)actuator_hal_force_off_component(info.component_id);
                            safety_set_fault("FLOW_TIMEOUT", "Expected flow was not detected before the configured timeout.", false, false);
                            (void)command_mgr_notify_component_safety_fault(info.component_id, "FLOW_TIMEOUT", "No expected flow detected.");
                            (void)alarm_mgr_raise(ALARM_PRIO_SAFETY_FAULT, "FLOW_TIMEOUT", "Expected flow was not detected before timeout; component forced OFF.", info.component_id, info.assignment.gh_id);
                            watch->start_us = 0;
                        }
                    } else if (!on) {
                        flow_watch_t *watch = flow_watch_find(info.component_id, false);
                        if (watch) memset(watch, 0, sizeof(*watch));
                    }
                }

                vTaskDelay(pdMS_TO_TICKS(500));
            }

}

esp_err_t safety_monitor_init(void)
{
    if (!s_mutex) s_mutex = xSemaphoreCreateMutex();
    if (!s_mutex) return ESP_ERR_NO_MEM;

    memset(s_flow_watch, 0, sizeof(s_flow_watch));
    s_tamper_is_open = false;
    s_tamper_last_repeat_log_ms = 0;
    if (storage_mgr_get_estop()) {
        s_state = SAFETY_STATE_EMERGENCY_STOP;
        s_fault_latched = true;
        copy_out(s_fault_code, sizeof(s_fault_code), "EMERGENCY_STOP_LATCHED");
        copy_out(s_fault_message, sizeof(s_fault_message), "Emergency stop remains latched from previous boot");
    }

    BaseType_t task_result = xTaskCreatePinnedToCore(
        safety_monitor_task,
        "safety_mon", TASK_SAFETY_MONITOR_STACK, NULL, TASK_SAFETY_MONITOR_PRIO, NULL, 1);


    if (task_result != pdPASS) return ESP_ERR_NO_MEM;
    ESP_LOGI(TAG, "Safety monitor task launched.");
    return ESP_OK;
}

bool safety_monitor_has_fault(void)
{
    if (!s_mutex) return s_fault_latched;
    xSemaphoreTake(s_mutex, portMAX_DELAY);
    bool value = s_fault_latched;
    xSemaphoreGive(s_mutex);
    return value;
}

bool safety_monitor_allows_commands(void)
{
    if (!s_mutex) return false;
    xSemaphoreTake(s_mutex, portMAX_DELAY);
    bool allowed = !s_fault_latched && !actuator_hal_is_emergency_stopped() && s_state == SAFETY_STATE_NORMAL;
    xSemaphoreGive(s_mutex);
    return allowed;
}

bool safety_monitor_allows_scheduler(void)
{
    return safety_monitor_allows_commands();
}

safety_state_t safety_monitor_get_state(void)
{
    if (!s_mutex) return SAFETY_STATE_RECOVERY;
    xSemaphoreTake(s_mutex, portMAX_DELAY);
    safety_state_t state = s_state;
    xSemaphoreGive(s_mutex);
    return state;
}

const char *safety_monitor_get_fault_code(void)
{
    return s_fault_code;
}

bool safety_monitor_is_tamper_open(void)
{
    return s_tamper_is_open;
}

bool safety_monitor_is_tamper_latched(void)
{
    return s_tamper_latched;
}

esp_err_t safety_monitor_tamper_clear_latch(void)
{
    if (s_tamper_is_open || !sensor_hal_poll_tamper()) {
        ESP_LOGW(TAG, "Cannot clear tamper latch: physical loop is still OPEN");
        return ESP_ERR_INVALID_STATE;
    }

    s_tamper_latched = false;
    (void)alarm_mgr_resolve("TAMPER_LOOP_OPEN", NULL);
    (void)event_mgr_log(LOG_LEVEL_INFO, "SAFETY", "TAMPER_RESOLVED",
                        "Operator menutup alarm tamper setelah verifikasi fisik pompa.", NULL);
    telemetry_mgr_trigger_transition("TAMPER_OK");
    ESP_LOGI(TAG, "Tamper alarm latch cleared by operator (TAMPER OK)");
    return ESP_OK;
}


esp_err_t safety_monitor_trigger_emergency_stop(const char *reason_code, const char *reason)
{
    if (!s_mutex) return ESP_ERR_INVALID_STATE;
    const char *code = reason_code && reason_code[0] ? reason_code : "EMERGENCY_STOP_ACTIVE";
    const char *message = reason && reason[0] ? reason : "Emergency stop activated by operator or safety policy.";

    if (xSemaphoreTake(s_mutex, portMAX_DELAY) != pdTRUE) return ESP_FAIL;
    s_state = SAFETY_STATE_EMERGENCY_STOP;
    s_fault_latched = true;
    s_maintenance_required = false;
    copy_out(s_fault_code, sizeof(s_fault_code), code);
    copy_out(s_fault_message, sizeof(s_fault_message), message);
    xSemaphoreGive(s_mutex);

    storage_mgr_set_estop(true);
    actuator_hal_emergency_stop();
    (void)command_mgr_notify_safety_trip(code, message);
    (void)event_mgr_log(LOG_LEVEL_CRITICAL, "SAFETY", code, message, NULL);
    (void)alarm_mgr_raise(ALARM_PRIO_CRITICAL, code, message, NULL, NULL);
    return ESP_OK;
}

esp_err_t safety_monitor_authorize_component(
    const char *component_id,
    const char *target_gh_id,
    uint32_t duration_sec,
    safety_command_class_t command_class,
    char *out_reason_code,
    size_t reason_code_len,
    char *out_reason,
    size_t reason_len)
{
    copy_out(out_reason_code, reason_code_len, "");
    copy_out(out_reason, reason_len, "");

    if (!component_id || !component_id[0]) {
        copy_out(out_reason_code, reason_code_len, "TARGET_COMPONENT_REQUIRED");
        copy_out(out_reason, reason_len, "Physical command requires a target component.");
        return ESP_ERR_INVALID_ARG;
    }
    if (!safety_monitor_allows_commands()) {
        copy_out(out_reason_code, reason_code_len, actuator_hal_is_emergency_stopped() ? "EMERGENCY_STOP_ACTIVE" : "SAFETY_FAULT_ACTIVE");
        copy_out(out_reason, reason_len, actuator_hal_is_emergency_stopped() ? "Emergency stop is latched." : "A safety fault is latched.");
        return ESP_ERR_INVALID_STATE;
    }

    hw_component_info_t info;
    esp_err_t err = hardware_registry_find_by_id(component_id, &info);
    if (err != ESP_OK) {
        copy_out(out_reason_code, reason_code_len, "UNKNOWN_COMPONENT");
        copy_out(out_reason, reason_len, "Target component is not present in the active registry.");
        return ESP_ERR_NOT_FOUND;
    }
    if (!hardware_registry_is_operational(component_id)) {
        copy_out(out_reason_code, reason_code_len, "COMPONENT_NOT_OPERATIONAL");
        copy_out(out_reason, reason_len, "Target component is not commissioned/enabled.");
        return ESP_ERR_INVALID_STATE;
    }
    if (target_gh_id && target_gh_id[0] && info.assignment.gh_id[0] && strcmp(target_gh_id, info.assignment.gh_id) != 0) {
        copy_out(out_reason_code, reason_code_len, "TARGET_GH_MISMATCH");
        copy_out(out_reason, reason_len, "Target GH does not match the component assignment.");
        return ESP_ERR_INVALID_STATE;
    }

    uint32_t max_runtime = 0, flow_timeout = 0; bool high_required = false, external_high_ok = false;
    component_safety_policy(&info, &max_runtime, &flow_timeout, &high_required, &external_high_ok);
    (void)flow_timeout;

    if (duration_sec == 0 && command_class != SAFETY_COMMAND_NORMAL) {
        copy_out(out_reason_code, reason_code_len, "DURATION_REQUIRED");
        copy_out(out_reason, reason_len, "A physical start command requires a positive duration.");
        return ESP_ERR_INVALID_ARG;
    }
    if (duration_sec > max_runtime) {
        copy_out(out_reason_code, reason_code_len, "MAX_RUNTIME_EXCEEDED");
        snprintf(out_reason, reason_len, "Requested runtime exceeds the component safety limit of %lu seconds.", (unsigned long)max_runtime);
        return ESP_ERR_INVALID_STATE;
    }

    if (role_needs_lower_float_protection(&info) && command_class != SAFETY_COMMAND_CALIBRATION) {
        sensor_readings_t sensors;
        if (sensor_hal_get_readings(&sensors) != ESP_OK || !sensor_snapshot_fresh(&sensors)) {
            copy_out(out_reason_code, reason_code_len, "SAFETY_SENSOR_STALE");
            copy_out(out_reason, reason_len, "Safety sensor data is stale/unavailable for this protected pump.");
            return ESP_ERR_INVALID_STATE;
        }
        if (!sensors.float_lower_ok) {
            copy_out(out_reason_code, reason_code_len, "TANK_LOW");
            copy_out(out_reason, reason_len, "Lower-level protection is active; water-moving pump is blocked.");
            return ESP_ERR_INVALID_STATE;
        }
    }

    if (high_required && !external_high_ok) {
        const char *msg = "High-level tank-full protection is required but no verified protection path is declared; start blocked.";
        copy_out(out_reason_code, reason_code_len, "HIGH_LEVEL_PROTECTION_UNAVAILABLE");
        copy_out(out_reason, reason_len, msg);
        (void)event_mgr_log_context(LOG_LEVEL_ERROR, "SAFETY", "TANK_FULL_PROTECTION", msg,
                                    info.assignment.complex_id, info.assignment.gh_id[0] ? info.assignment.gh_id : NULL,
                                    component_id, info.resource_id, storage_mgr_get_state() ? storage_mgr_get_state()->config_version : 0);
        return ESP_ERR_INVALID_STATE;
    }

    bool on = false; actuator_owner_t owner = ACTUATOR_OWNER_NONE; uint32_t runtime = 0;
    if (actuator_hal_get_component_status(component_id, &on, &owner, &runtime) == ESP_OK && on) {
        copy_out(out_reason_code, reason_code_len, "RESOURCE_BUSY");
        copy_out(out_reason, reason_len, "Target component is already running.");
        return ESP_ERR_INVALID_STATE;
    }
    if (owner == ACTUATOR_OWNER_SAFETY) {
        copy_out(out_reason_code, reason_code_len, "SAFETY_LOCK_ACTIVE");
        copy_out(out_reason, reason_len, "Target component is safety-locked until explicit recovery.");
        return ESP_ERR_INVALID_STATE;
    }

    return ESP_OK;
}

esp_err_t safety_monitor_request_recovery(char *out_reason_code, size_t reason_code_len,
                                          char *out_reason, size_t reason_len)
{
    copy_out(out_reason_code, reason_code_len, "");
    copy_out(out_reason, reason_len, "");

    sensor_readings_t sensors;
    (void)sensor_hal_poll();
    if (sensor_hal_get_readings(&sensors) != ESP_OK || !sensor_snapshot_fresh(&sensors)) {
        copy_out(out_reason_code, reason_code_len, "SAFETY_SENSOR_STALE");
        copy_out(out_reason, reason_len, "Safety sensors are not fresh enough for recovery.");
        return ESP_ERR_INVALID_STATE;
    }
    const int64_t rec_now_ms = esp_timer_get_time() / 1000LL;
    const bool rec_temp_fresh =
        (sensors.temp_state == SENSOR_STATE_VALID && sensors.temp_updated_ms > 0 &&
         (rec_now_ms - sensors.temp_updated_ms) <= SAFETY_WATER_TEMP_SAMPLE_STALE_MS);
    if (rec_temp_fresh && sensors.temperature_c > SAFETY_WATER_TEMP_THRESHOLD_C) {
        copy_out(out_reason_code, reason_code_len, "WATER_TEMP_HIGH");
        snprintf(out_reason, reason_len,
                 "Water temperature remains above the safety threshold (%.2f C > %.1f C).",
                 sensors.temperature_c, SAFETY_WATER_TEMP_THRESHOLD_C);
        return ESP_ERR_INVALID_STATE;
    }

    if (xSemaphoreTake(s_mutex, portMAX_DELAY) != pdTRUE) return ESP_FAIL;
    if (s_maintenance_required) {
        xSemaphoreGive(s_mutex);
        copy_out(out_reason_code, reason_code_len, "MAINTENANCE_REQUIRED");
        copy_out(out_reason, reason_len, "The safety fault requires maintenance/power-cycle before recovery.");
        return ESP_ERR_INVALID_STATE;
    }
    s_state = SAFETY_STATE_RECOVERY;
    s_fault_latched = false;
    s_fault_code[0] = '\0';
    s_fault_message[0] = '\0';
    s_maintenance_required = false;
    s_water_temp_pending = false;
    s_water_temp_confirm_count = 0;
    s_water_temp_next_check_ms = 0;
    s_water_temp_last_sample_ms = 0;
    (void)storage_mgr_set_estop(false);
    xSemaphoreGive(s_mutex);

    actuator_hal_resume();
    (void)actuator_hal_clear_safety_locks();
    (void)alarm_mgr_resolve("EMERGENCY_STOP_ACTIVE", NULL);
    (void)alarm_mgr_resolve("EMERGENCY_STOP_LATCHED", NULL);
    (void)alarm_mgr_resolve("WATER_TEMP_HIGH", NULL);
    (void)alarm_mgr_resolve("FLOW_TIMEOUT", NULL);
    (void)alarm_mgr_resolve("ACTUATOR_MAX_RUNTIME", NULL);
    (void)alarm_mgr_resolve("SAFETY_SENSOR_STALE", NULL);
    if (sensors.float_lower_ok) {
        (void)alarm_mgr_resolve("TANK_LOW", NULL);
    }
    if (sensors.tamper_loop_ok) {
        (void)alarm_mgr_resolve("TAMPER_LOOP_OPEN", NULL);
    }
    (void)event_mgr_log(LOG_LEVEL_WARNING, "SAFETY", "EMERGENCY_STOP_RELEASED", "Safety latch cleared after validated operator recovery.", NULL);

    if (xSemaphoreTake(s_mutex, portMAX_DELAY) == pdTRUE) {
        s_state = SAFETY_STATE_NORMAL;
        xSemaphoreGive(s_mutex);
    }
    return ESP_OK;
}

esp_err_t safety_monitor_recover_component(const char *component_id,
                                           char *out_reason_code, size_t reason_code_len,
                                           char *out_reason, size_t reason_len)
{
    copy_out(out_reason_code, reason_code_len, "");
    copy_out(out_reason, reason_len, "");

    if (!component_id || !component_id[0]) {
        copy_out(out_reason_code, reason_code_len, "COMPONENT_ID_REQUIRED");
        copy_out(out_reason, reason_len, "Target component is required for component recovery.");
        return ESP_ERR_INVALID_ARG;
    }

    sensor_readings_t sensors;
    (void)sensor_hal_poll();
    if (sensor_hal_get_readings(&sensors) != ESP_OK || !sensor_snapshot_fresh(&sensors)) {
        copy_out(out_reason_code, reason_code_len, "SAFETY_SENSOR_STALE");
        copy_out(out_reason, reason_len, "Safety sensors are not fresh enough for recovery.");
        return ESP_ERR_INVALID_STATE;
    }
    const int64_t comp_now_ms = esp_timer_get_time() / 1000LL;
    const bool comp_temp_fresh =
        (sensors.temp_state == SENSOR_STATE_VALID && sensors.temp_updated_ms > 0 &&
         (comp_now_ms - sensors.temp_updated_ms) <= SAFETY_WATER_TEMP_SAMPLE_STALE_MS);
    if (comp_temp_fresh && sensors.temperature_c > SAFETY_WATER_TEMP_THRESHOLD_C) {
        copy_out(out_reason_code, reason_code_len, "WATER_TEMP_HIGH");
        snprintf(out_reason, reason_len,
                 "Water temperature remains above the safety threshold (%.2f C > %.1f C).",
                 sensors.temperature_c, SAFETY_WATER_TEMP_THRESHOLD_C);
        return ESP_ERR_INVALID_STATE;
    }

    hw_component_info_t info;
    if (hardware_registry_find_by_id(component_id, &info) == ESP_OK) {
        if (role_needs_lower_float_protection(&info) && !sensors.float_lower_ok) {
            copy_out(out_reason_code, reason_code_len, "TANK_LOW");
            copy_out(out_reason, reason_len, "Lower-level protection remains active for this component.");
            return ESP_ERR_INVALID_STATE;
        }
    }

    /* Release safety lock for this specific component only */
    (void)actuator_hal_release_component(component_id, ACTUATOR_OWNER_SAFETY);

    /* Component-specific alarm resolution */
    (void)alarm_mgr_resolve("FLOW_TIMEOUT", component_id);
    (void)alarm_mgr_resolve("ACTUATOR_MAX_RUNTIME", component_id);
    (void)alarm_mgr_resolve("SAFETY_SENSOR_STALE", component_id);

    (void)event_mgr_log(LOG_LEVEL_INFO, "SAFETY", "COMPONENT_RECOVERED",
                        "Component safety lock cleared after validated operator recovery.", component_id);

    /* If system is in FAULT state and not emergency-stopped, check if other faults remain */
    if (xSemaphoreTake(s_mutex, portMAX_DELAY) == pdTRUE) {
        if (s_state == SAFETY_STATE_FAULT && !actuator_hal_is_emergency_stopped()) {
            s_state = SAFETY_STATE_NORMAL;
            s_fault_latched = false;
            s_fault_code[0] = '\0';
            s_fault_message[0] = '\0';
        }
        xSemaphoreGive(s_mutex);
    }
    return ESP_OK;
}
