#include "services/fertigation_mgr.h"
#include "services/scheduler.h"
#include "services/protocol_mixing.h"
#include "services/alarm_mgr.h"
#include "hal/actuator_hal.h"
#include "config/pin_config.h"
#include "driver/gpio.h"
#include "esp_log.h"
#include "esp_timer.h"
#include "freertos/FreeRTOS.h"
#include "freertos/semphr.h"
#include "cJSON.h"
#include <string.h>
#include <stdio.h>
#include <stdlib.h>

static const char *TAG = "FERTIGATION_MGR";

static SemaphoreHandle_t s_mutex = NULL;
static fertigation_state_t s_state = FERT_STATE_IDLE;
static volatile bool s_recovery_required = false;
static fertigation_batch_config_t s_batch;
static char s_last_rejection_code[48] = {0};
static char s_last_rejection_component[48] = {0};
static int64_t s_run_start_ms = 0;
static int64_t s_run_end_ms = 0;

static void safe_copy(char *dst, size_t dst_len, const char *src) {
    if (!dst || dst_len == 0) return;
    dst[0] = '\0';
    if (!src) return;
    strncpy(dst, src, dst_len - 1);
    dst[dst_len - 1] = '\0';
}

esp_err_t fertigation_mgr_init(void) {
    if (s_mutex) return ESP_OK;
    s_mutex = xSemaphoreCreateMutex();
    if (!s_mutex) return ESP_ERR_NO_MEM;

    mixing_pool_t pool;
    if (mixing_pool_load(&pool) == ESP_OK && pool.is_active && !pool.is_test) {
        s_recovery_required = true;
        s_state = FERT_STATE_RECOVERY_HOLD;
        safe_copy(s_batch.gh_id, sizeof(s_batch.gh_id), pool.gh_id);
        safe_copy(s_batch.run_id, sizeof(s_batch.run_id), pool.batch_id);
        safe_copy(s_batch.batch_id, sizeof(s_batch.batch_id), pool.batch_id);
        ESP_LOGI(TAG, "Fertigation manager recovered checkpoint on boot: gh=%s, batch=%s", pool.gh_id, pool.batch_id);
    } else {
        s_recovery_required = false;
        s_state = FERT_STATE_IDLE;
        memset(&s_batch, 0, sizeof(s_batch));
    }
    s_last_rejection_code[0] = '\0';
    s_last_rejection_component[0] = '\0';
    ESP_LOGI(TAG, "Fertigation manager initialized (state=%d, recovery=%d).", s_state, s_recovery_required);
    return ESP_OK;
}

esp_err_t fertigation_mgr_start_from_json(const char *json_payload) {
    if (!json_payload) return ESP_ERR_INVALID_ARG;
    if (!s_mutex) return ESP_ERR_INVALID_STATE;
    if (xSemaphoreTake(s_mutex, portMAX_DELAY) != pdTRUE) return ESP_FAIL;

    s_last_rejection_code[0] = '\0';
    s_last_rejection_component[0] = '\0';

    cJSON *root = cJSON_Parse(json_payload);
    if (!root) {
        xSemaphoreGive(s_mutex);
        return ESP_ERR_INVALID_ARG;
    }

    cJSON *p = cJSON_GetObjectItem(root, "parameters");
    if (!p || !cJSON_IsObject(p)) p = root;

    memset(&s_batch, 0, sizeof(s_batch));

    cJSON *v = cJSON_GetObjectItem(root, "runId");
    if (!v) v = cJSON_GetObjectItem(p, "runId");
    if (v && cJSON_IsString(v)) safe_copy(s_batch.run_id, sizeof(s_batch.run_id), v->valuestring);

    v = cJSON_GetObjectItem(root, "batchId");
    if (!v) v = cJSON_GetObjectItem(p, "batchId");
    if (v && cJSON_IsString(v)) safe_copy(s_batch.batch_id, sizeof(s_batch.batch_id), v->valuestring);

    v = cJSON_GetObjectItem(root, "ghId");
    if (!v) v = cJSON_GetObjectItem(root, "targetGhId");
    if (!v) v = cJSON_GetObjectItem(p, "ghId");
    if (!v) v = cJSON_GetObjectItem(p, "targetGhId");
    if (v && cJSON_IsString(v)) safe_copy(s_batch.gh_id, sizeof(s_batch.gh_id), v->valuestring);

    v = cJSON_GetObjectItem(root, "scheduleId");
    if (!v) v = cJSON_GetObjectItem(p, "scheduleId");
    if (v && cJSON_IsString(v)) safe_copy(s_batch.schedule_id, sizeof(s_batch.schedule_id), v->valuestring);

    v = cJSON_GetObjectItem(root, "queueId");
    if (!v) v = cJSON_GetObjectItem(p, "queueId");
    if (v && cJSON_IsString(v)) safe_copy(s_batch.queue_id, sizeof(s_batch.queue_id), v->valuestring);

    v = cJSON_GetObjectItem(root, "occurrenceId");
    if (!v) v = cJSON_GetObjectItem(p, "occurrenceId");
    if (v && cJSON_IsString(v)) safe_copy(s_batch.occurrence_id, sizeof(s_batch.occurrence_id), v->valuestring);

    cJSON_Delete(root);

    s_run_start_ms = esp_timer_get_time() / 1000LL;
    s_run_end_ms = s_run_start_ms;
    s_state = FERT_STATE_MIXING;

    ESP_LOGI(TAG, "Fertigation request accepted, starting mixing: gh=%s, batch=%s, run=%s",
             s_batch.gh_id, s_batch.batch_id, s_batch.run_id);

    xSemaphoreGive(s_mutex);

    esp_err_t err = scheduler_start_mixing_from_payload(json_payload);
    if (err != ESP_OK) {
        if (s_mutex && xSemaphoreTake(s_mutex, portMAX_DELAY) == pdTRUE) {
            s_state = FERT_STATE_IDLE;
            xSemaphoreGive(s_mutex);
        }
        return err;
    }
    return ESP_OK;
}

esp_err_t fertigation_mgr_cancel_batch(void) {
    (void)scheduler_abort_mixing();
    (void)scheduler_abort_fertigation();
    (void)mixing_pool_delete();
    s_recovery_required = false;
    (void)actuator_hal_request_component("pump_dist", false, ACTUATOR_SOURCE_MANUAL, "abort_batch");
    (void)actuator_hal_request_component("pump_mixing", false, ACTUATOR_SOURCE_MANUAL, "abort_batch");
    (void)actuator_hal_release_component("pump_dist", ACTUATOR_OWNER_FERTIGATION);
    (void)actuator_hal_release_component("pump_mixing", ACTUATOR_OWNER_FERTIGATION);
    actuator_hal_set_dist_dry_run_bypass(false);
    if (!s_mutex) return ESP_ERR_INVALID_STATE;
    if (xSemaphoreTake(s_mutex, portMAX_DELAY) != pdTRUE) return ESP_FAIL;
    s_state = FERT_STATE_IDLE;
    memset(&s_batch, 0, sizeof(s_batch));
    xSemaphoreGive(s_mutex);
    return ESP_OK;
}

esp_err_t fertigation_mgr_pause(void) {
    esp_err_t err = scheduler_pause_mixing();
    if (err == ESP_OK) {
        s_recovery_required = true;
        if (s_mutex && xSemaphoreTake(s_mutex, portMAX_DELAY) == pdTRUE) {
            s_state = FERT_STATE_RECOVERY_HOLD;
            xSemaphoreGive(s_mutex);
        }
    }
    return err;
}

esp_err_t fertigation_mgr_resume(void) {
    mixing_pool_t pool;
    if (mixing_pool_load(&pool) != ESP_OK || !pool.is_active || pool.is_test) {
        return ESP_ERR_INVALID_STATE;
    }
    esp_err_t err = scheduler_resume_mixing_from_pool(&pool);
    if (err == ESP_OK) {
        s_recovery_required = false;
        (void)alarm_mgr_resolve("RAW_WATER_EMPTY", NULL);
        if (s_mutex && xSemaphoreTake(s_mutex, portMAX_DELAY) == pdTRUE) {
            s_state = FERT_STATE_MIXING;
            xSemaphoreGive(s_mutex);
        }
    }
    return err;
}

esp_err_t fertigation_mgr_discard(void) {
    (void)scheduler_discard_mixing_batch();
    (void)scheduler_abort_fertigation();
    (void)mixing_pool_delete();
    s_recovery_required = false;
    (void)actuator_hal_request_component("pump_dist", false, ACTUATOR_SOURCE_MANUAL, "discard_batch");
    (void)actuator_hal_request_component("pump_mixing", false, ACTUATOR_SOURCE_MANUAL, "discard_batch");
    (void)actuator_hal_release_component("pump_dist", ACTUATOR_OWNER_FERTIGATION);
    (void)actuator_hal_release_component("pump_mixing", ACTUATOR_OWNER_FERTIGATION);
    actuator_hal_set_dist_dry_run_bypass(false);
    (void)alarm_mgr_resolve("RAW_WATER_EMPTY", NULL);
    if (s_mutex && xSemaphoreTake(s_mutex, portMAX_DELAY) == pdTRUE) {
        s_state = FERT_STATE_IDLE;
        memset(&s_batch, 0, sizeof(s_batch));
        xSemaphoreGive(s_mutex);
    }
    return ESP_OK;
}

bool fertigation_mgr_is_recovery_required(void) {
    return s_recovery_required;
}

void fertigation_mgr_set_recovery_required(bool required) {
    s_recovery_required = required;
    if (required) {
        if (s_mutex && xSemaphoreTake(s_mutex, pdMS_TO_TICKS(100)) == pdTRUE) {
            s_state = FERT_STATE_RECOVERY_HOLD;
            xSemaphoreGive(s_mutex);
        } else {
            s_state = FERT_STATE_RECOVERY_HOLD;
        }
    }
}

esp_err_t fertigation_mgr_get_status(fertigation_runtime_snapshot_t *out) {
    if (!out) return ESP_ERR_INVALID_ARG;
    if (!s_mutex) return ESP_ERR_INVALID_STATE;
    if (xSemaphoreTake(s_mutex, portMAX_DELAY) != pdTRUE) return ESP_FAIL;
    memset(out, 0, sizeof(*out));
    out->state = s_state;
    safe_copy(out->run_id, sizeof(out->run_id), s_batch.run_id);
    out->start_timestamp_ms = s_run_start_ms;
    out->end_timestamp_ms = s_run_end_ms;
    xSemaphoreGive(s_mutex);
    return ESP_OK;
}

fertigation_state_t fertigation_mgr_get_state(void) {
    if (scheduler_is_mixing_running()) return FERT_STATE_MIXING;
    if (scheduler_is_fertigation_running()) return FERT_STATE_DELIVERING;
    if (s_recovery_required) return FERT_STATE_RECOVERY_HOLD;
    if (s_state == FERT_STATE_MIXING || s_state == FERT_STATE_DELIVERING) {
        s_state = FERT_STATE_IDLE;
    }
    return s_state;
}

esp_err_t fertigation_mgr_get_active_snapshot(cJSON **out_json) {
    if (!out_json) return ESP_ERR_INVALID_ARG;
    cJSON *root = cJSON_CreateObject();
    if (!root) return ESP_ERR_NO_MEM;

    bool is_mix = scheduler_is_mixing_running();
    bool is_fert = scheduler_is_fertigation_running();
    bool rec_req = !is_mix && !is_fert && s_recovery_required;

    const char *st_str = is_mix ? "MIXING" : (is_fert ? "DELIVERING" : (rec_req ? "RECOVERY_HOLD" : "IDLE"));
    cJSON_AddStringToObject(root, "state", st_str);
    cJSON_AddStringToObject(root, "phase", st_str);
    cJSON_AddBoolToObject(root, "recoveryRequired", rec_req);

    uint32_t mix_elapsed = 0;
    uint32_t target_water_ml = 0;
    uint32_t actual_water_ml = 0;
    uint32_t raw_water_pulses = 0;
    float flow_rate_lpm = 0.0f;
    float flow_rate_ml_sec = 0.0f;
    const char *current_phase_str = st_str;
    const char *mix_gh_id = s_batch.gh_id;
    const char *mix_batch_id = s_batch.run_id;
    uint32_t dosing_a_ml = 0;
    uint32_t dosing_b_ml = 0;

    mixing_result_t mix_res = {0};
    mixing_protocol_config_t mix_cfg = {0};
    bool has_mix_res = (scheduler_get_active_mixing_result(&mix_res) == ESP_OK);
    bool has_mix_cfg = (scheduler_get_active_mixing_config(&mix_cfg) == ESP_OK);

    if (is_mix) {
        mix_elapsed = scheduler_get_mixing_elapsed_sec();
        if (has_mix_cfg) {
            target_water_ml = mix_cfg.raw_water_target_ml;
            if (mix_cfg.gh_id[0]) mix_gh_id = mix_cfg.gh_id;
            if (mix_cfg.batch_id[0]) mix_batch_id = mix_cfg.batch_id;
        }
        if (has_mix_res) {
            if (mix_res.target_raw_water_ml > 0) target_water_ml = mix_res.target_raw_water_ml;
            actual_water_ml = mix_res.actual_raw_water_ml;
            raw_water_pulses = mix_res.raw_water_pulses;
            flow_rate_lpm = mix_res.raw_water_flow_lpm;
            flow_rate_ml_sec = mix_res.raw_water_flow_ml_sec;
            current_phase_str = mixing_phase_to_string(mix_res.current_phase);
        }
    }

    cJSON_AddNumberToObject(root, "runtimeSec", mix_elapsed);
    cJSON_AddNumberToObject(root, "elapsedSec", mix_elapsed);
    cJSON_AddStringToObject(root, "runId", mix_batch_id);
    cJSON_AddStringToObject(root, "ghId", mix_gh_id);
    cJSON_AddStringToObject(root, "recipeId", "");
    cJSON_AddNumberToObject(root, "configurationVersion", 0);
    cJSON_AddNumberToObject(root, "targetWaterMl", target_water_ml);
    cJSON_AddNumberToObject(root, "actualWaterMl", actual_water_ml);
    cJSON_AddNumberToObject(root, "rawWaterActualMl", actual_water_ml);
    cJSON_AddNumberToObject(root, "rawWaterPulses", raw_water_pulses);
    cJSON_AddNumberToObject(root, "flowRateLpm", flow_rate_lpm);
    cJSON_AddNumberToObject(root, "flowRateMlSec", flow_rate_ml_sec);
    cJSON_AddStringToObject(root, "currentPhase", current_phase_str);

    time_t mix_epoch = scheduler_get_mixing_start_epoch();
    if (mix_epoch > 0) {
        cJSON_AddNumberToObject(root, "startEpoch", (double)mix_epoch);
    }

    cJSON *ch_arr = cJSON_AddArrayToObject(root, "channels");
    cJSON *dosing_ch_arr = cJSON_AddArrayToObject(root, "dosingChannels");
    if (has_mix_cfg) {
        for (uint32_t i = 0; i < mix_cfg.channel_count && i < MAX_MIXING_DOSING_CHANNELS; i++) {
            cJSON *ch = cJSON_CreateObject();
            cJSON_AddStringToObject(ch, "componentId", mix_cfg.channels[i].component_id);
            cJSON_AddNumberToObject(ch, "targetVolumeMl", mix_cfg.channels[i].target_volume_ml);
            if (has_mix_res && i < mix_res.channel_count) {
                cJSON_AddNumberToObject(ch, "actualRuntimeMs", mix_res.channels[i].actual_runtime_ms);
                cJSON_AddBoolToObject(ch, "completed", mix_res.channels[i].completed);
            }
            cJSON_AddItemToArray(ch_arr, ch);

            cJSON *dch = cJSON_Duplicate(ch, 1);
            cJSON_AddItemToArray(dosing_ch_arr, dch);

            if (i == 0) dosing_a_ml = mix_cfg.channels[i].target_volume_ml;
            if (i == 1) dosing_b_ml = mix_cfg.channels[i].target_volume_ml;
        }
        cJSON_AddNumberToObject(root, "dosingAml", dosing_a_ml);
        cJSON_AddNumberToObject(root, "dosingBml", dosing_b_ml);
        cJSON_AddNumberToObject(root, "thresholdPercent", mix_cfg.threshold_percent);
        cJSON_AddNumberToObject(root, "postMixDurationSec", mix_cfg.post_mix_duration_sec);
    }

    cJSON_AddArrayToObject(root, "todaySchedule");
    cJSON_AddArrayToObject(root, "queuedBatches");
    cJSON *act_delivs = cJSON_AddArrayToObject(root, "activeDeliveries");
    if (is_fert) {
        cJSON *ad = cJSON_CreateObject();
        cJSON_AddStringToObject(ad, "ghId", (mix_gh_id && mix_gh_id[0]) ? mix_gh_id : "gh1");
        cJSON_AddStringToObject(ad, "status", "DISTRIBUTING");
        cJSON_AddItemToArray(act_delivs, ad);
    }

    bool float_lower_ok = (gpio_get_level(PIN_IN_FLOAT_LOWER) == FLOAT_LEVEL_OK);
    bool is_dry = !float_lower_ok;
    cJSON_AddBoolToObject(root, "floatLowerOk", float_lower_ok);
    cJSON_AddBoolToObject(root, "isDry", is_dry);

    const char *mt_status = "EMPTY";
    float mt_volume_l = 0.0f;
    float mt_target_l = (float)target_water_ml / 1000.0f;
    float mt_capacity_l = 300.0f;
    float mt_level_pct = 0.0f;

    if (is_dry) {
        mt_status = "EMPTY";
        mt_volume_l = 0.0f;
        mt_level_pct = 0.0f;
    } else if (is_mix) {
        mt_status = "FILLING";
        mt_volume_l = (float)actual_water_ml / 1000.0f;
        if (target_water_ml > 0) {
            mt_level_pct = ((float)actual_water_ml / (float)target_water_ml) * 100.0f;
            if (mt_level_pct > 100.0f) mt_level_pct = 100.0f;
        }
    } else if (is_fert) {
        mt_status = "DISTRIBUTING";
        mt_volume_l = (float)actual_water_ml / 1000.0f;
        mt_level_pct = 50.0f;
    } else if (mix_gh_id && mix_gh_id[0] && scheduler_is_batch_ready(mix_gh_id)) {
        mt_status = "READY_TO_FERTIGATE";
        if (target_water_ml > 0) {
            mt_volume_l = (float)target_water_ml / 1000.0f;
        } else {
            mt_volume_l = 80.0f;
            mt_target_l = 80.0f;
        }
        mt_level_pct = (mt_volume_l / mt_capacity_l) * 100.0f;
    } else if (float_lower_ok) {
        mt_status = "STANDBY";
        mt_volume_l = (float)actual_water_ml / 1000.0f;
        mt_level_pct = (mt_volume_l / mt_capacity_l) * 100.0f;
    }

    cJSON *mt_obj = cJSON_AddObjectToObject(root, "mixingTank");
    cJSON_AddStringToObject(mt_obj, "status", mt_status);
    cJSON_AddNumberToObject(mt_obj, "volumeL", mt_volume_l);
    cJSON_AddNumberToObject(mt_obj, "actualWaterL", mt_volume_l);
    cJSON_AddNumberToObject(mt_obj, "targetWaterL", mt_target_l);
    cJSON_AddNumberToObject(mt_obj, "capacityL", mt_capacity_l);
    cJSON_AddNumberToObject(mt_obj, "levelPct", mt_level_pct);
    cJSON_AddBoolToObject(mt_obj, "floatLowerOk", float_lower_ok);
    cJSON_AddBoolToObject(mt_obj, "isDry", is_dry);
    cJSON_AddNumberToObject(mt_obj, "rawWaterPulses", raw_water_pulses);

    if (rec_req || is_mix) {
        cJSON *pool_json = NULL;
        if (mixing_pool_get_status_json(&pool_json) == ESP_OK && pool_json) {
            cJSON_AddItemToObject(root, is_mix ? "mixingPool" : "recoveryPool", pool_json);
        }
    }

    *out_json = root;
    return ESP_OK;
}

esp_err_t fertigation_mgr_get_last_terminal(fertigation_last_terminal_t *out) {
    if (!out) return ESP_ERR_INVALID_ARG;
    memset(out, 0, sizeof(*out));
    out->state = FERT_STATE_IDLE;
    return ESP_ERR_NOT_FOUND;
}

esp_err_t fertigation_mgr_get_last_terminal_for_run(const char *run_id, fertigation_last_terminal_t *out) {
    (void)run_id;
    if (!out) return ESP_ERR_INVALID_ARG;
    memset(out, 0, sizeof(*out));
    out->state = FERT_STATE_IDLE;
    return ESP_ERR_NOT_FOUND;
}

esp_err_t fertigation_mgr_get_correlation(char *out_queue_id, size_t queue_id_len,
                                          char *out_occurrence_id, size_t occ_id_len,
                                          char *out_batch_id, size_t batch_id_len,
                                          char *out_gh_id, size_t gh_id_len) {
    if (out_queue_id && queue_id_len > 0) safe_copy(out_queue_id, queue_id_len, s_batch.queue_id);
    if (out_occurrence_id && occ_id_len > 0) safe_copy(out_occurrence_id, occ_id_len, s_batch.occurrence_id);
    if (out_batch_id && batch_id_len > 0) safe_copy(out_batch_id, batch_id_len, s_batch.batch_id);
    if (out_gh_id && gh_id_len > 0) safe_copy(out_gh_id, gh_id_len, s_batch.gh_id);
    return ESP_OK;
}

bool fertigation_mgr_is_batch_ready(const char *gh_id, const char *occurrence_id) {
    (void)occurrence_id;
    return scheduler_is_batch_ready(gh_id);
}

esp_err_t fertigation_mgr_trigger_distribution(const char *gh_id, const char *occurrence_id) {
    return scheduler_start_fertigation_worker(gh_id, occurrence_id);
}

esp_err_t fertigation_mgr_trigger_distribution_bypass(const char *gh_id, uint32_t duration_sec) {
    return scheduler_start_fertigation_worker_bypass(gh_id, duration_sec);
}

esp_err_t fertigation_mgr_get_last_rejection(char *out_code, size_t code_len, char *out_comp, size_t comp_len) {
    if (out_code && code_len > 0) safe_copy(out_code, code_len, s_last_rejection_code);
    if (out_comp && comp_len > 0) safe_copy(out_comp, comp_len, s_last_rejection_component);
    return ESP_OK;
}

esp_err_t fertigation_mgr_get_daily_stats(fertigation_daily_stats_t *out_stats) {
    if (!out_stats) return ESP_ERR_INVALID_ARG;
    memset(out_stats, 0, sizeof(*out_stats));
    return ESP_OK;
}

esp_err_t fertigation_mgr_get_queue_summary(fertigation_queue_summary_t *out_summary) {
    if (!out_summary) return ESP_ERR_INVALID_ARG;
    memset(out_summary, 0, sizeof(*out_summary));
    out_summary->is_active = false;
    return ESP_OK;
}

mixing_tank_state_t fertigation_mgr_get_mixing_tank_state(const char *gh_id) {
    bool float_lower_ok = (gpio_get_level(PIN_IN_FLOAT_LOWER) == FLOAT_LEVEL_OK);
    if (!float_lower_ok) {
        return MIXING_TANK_EMPTY;
    }
    if (scheduler_is_mixing_running()) {
        return MIXING_TANK_FILLING;
    }
    if (gh_id && gh_id[0] && scheduler_is_batch_ready(gh_id)) {
        return MIXING_TANK_READY_TO_FERTIGATE;
    }
    return MIXING_TANK_EMPTY;
}

const char *fertigation_mgr_mixing_tank_state_to_str(mixing_tank_state_t st) {
    switch (st) {
    case MIXING_TANK_EMPTY:
        return "EMPTY";
    case MIXING_TANK_FILLING:
        return "FILLING";
    case MIXING_TANK_READY_TO_FERTIGATE:
        return "READY_TO_FERTIGATE";
    default:
        return "EMPTY";
    }
}

bool fertigation_mgr_is_gh_busy(const char *gh_id) {
    (void)gh_id;
    return false;
}

esp_err_t fertigation_mgr_get_delivery_slot_status(const char *gh_id, const char *occurrence_id, delivery_slot_state_t *out_state) {
    (void)gh_id;
    (void)occurrence_id;
    if (!out_state) return ESP_ERR_INVALID_ARG;
    *out_state = DELIVERY_SLOT_FREE;
    return ESP_ERR_NOT_FOUND;
}

esp_err_t fertigation_mgr_get_delivery_slot_fault(const char *gh_id, const char *occurrence_id,
                                                  char *out_fault, size_t fault_len,
                                                  char *out_pump, size_t pump_len) {
    (void)gh_id;
    (void)occurrence_id;
    if (out_fault && fault_len > 0) out_fault[0] = '\0';
    if (out_pump && pump_len > 0) out_pump[0] = '\0';
    return ESP_ERR_NOT_FOUND;
}

esp_err_t fertigation_mgr_acknowledge_delivery(const char *gh_id, const char *occurrence_id) {
    (void)gh_id;
    (void)occurrence_id;
    return ESP_OK;
}

esp_err_t fertigation_mgr_link_delivery_slot(const char *gh_id, const char *occurrence_id, const char *schedule_id) {
    (void)gh_id;
    (void)occurrence_id;
    (void)schedule_id;
    return ESP_OK;
}

size_t fertigation_mgr_get_active_delivery_count(void) {
    return 0;
}

esp_err_t fertigation_mgr_get_delivery_slots(delivery_slot_t *out_slots, size_t max_count, size_t *out_count) {
    (void)out_slots;
    (void)max_count;
    if (!out_count) return ESP_ERR_INVALID_ARG;
    *out_count = 0;
    return ESP_OK;
}

esp_err_t fertigation_mgr_start_agitation(const char *gh_id, const char *occurrence_id) {
    (void)gh_id;
    (void)occurrence_id;
    return ESP_OK;
}

bool fertigation_mgr_is_agitation_active(const char *gh_id, const char *occurrence_id) {
    (void)gh_id;
    (void)occurrence_id;
    return false;
}

esp_err_t fertigation_mgr_stop_agitation(const char *gh_id, const char *occurrence_id) {
    (void)gh_id;
    (void)occurrence_id;
    return ESP_OK;
}
