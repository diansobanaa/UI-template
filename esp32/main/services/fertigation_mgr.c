#include "services/fertigation_mgr.h"
#include "services/scheduler.h"
#include "services/protocol_mixing.h"
#include "services/transfer_mgr.h"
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
#include <strings.h>
#include <stdio.h>
#include <stdlib.h>

static const char *TAG = "FERTIGATION_MGR";
#define READY_SLOTS_FILE "/spiffs/ready_slots.json"
#ifndef FERT_MAX_DOSING_CHANNELS
#define FERT_MAX_DOSING_CHANNELS 7
#endif

static SemaphoreHandle_t s_mutex = NULL;
static fertigation_state_t s_state = FERT_STATE_IDLE;
static volatile bool s_recovery_required = false;
static fertigation_batch_config_t s_batch;
static char s_last_rejection_code[48] = {0};
static char s_last_rejection_component[48] = {0};
static int64_t s_run_start_ms = 0;
static int64_t s_run_end_ms = 0;

static delivery_slot_t s_delivery_slots[FERT_MAX_DELIVERY_SLOTS] = {0};
static fertigation_last_terminal_t s_last_terminal = {0};
static fertigation_daily_stats_t s_daily_stats = {0};

typedef struct {
    char gh_id[32];
    char state_str[24];
    float liters;
} gh_tank_cache_t;

static gh_tank_cache_t s_tank_cache[FERT_MAX_DELIVERY_SLOTS] = {0};

static void safe_copy(char *dst, size_t dst_len, const char *src) {
    if (!dst || dst_len == 0) return;
    dst[0] = '\0';
    if (!src) return;
    strncpy(dst, src, dst_len - 1);
    dst[dst_len - 1] = '\0';
}

static char s_last_persisted_slots_json[2048] = "[]";
static bool s_ready_slots_file_exists = false;

static char *serialize_ready_slots_if_changed_locked(void) {
    cJSON *arr = cJSON_CreateArray();
    if (!arr) return NULL;
    for (size_t i = 0; i < FERT_MAX_DELIVERY_SLOTS; i++) {
        if (!s_delivery_slots[i].occupied ||
            s_delivery_slots[i].state != DELIVERY_SLOT_READY_TO_SEND) {
            continue;
        }
        cJSON *it = cJSON_CreateObject();
        if (!it) continue;
        cJSON_AddStringToObject(it, "ghId", s_delivery_slots[i].gh_id);
        cJSON_AddStringToObject(it, "occurrenceId", s_delivery_slots[i].occurrence_id);
        cJSON_AddStringToObject(it, "batchId", s_delivery_slots[i].batch_id);
        cJSON_AddStringToObject(it, "scheduleId", s_delivery_slots[i].schedule_id);
        cJSON_AddStringToObject(it, "scheduleName", s_delivery_slots[i].schedule_name);
        cJSON_AddStringToObject(it, "mixingPumpId", s_delivery_slots[i].mixing_pump_id);
        cJSON_AddStringToObject(it, "deliveryPumpId", s_delivery_slots[i].delivery_pump_id);
        cJSON_AddNumberToObject(it, "deliveryTargetMl", s_delivery_slots[i].delivery_target_ml);
        cJSON_AddNumberToObject(it, "dosingAml", s_delivery_slots[i].dosing_a_ml);
        cJSON_AddNumberToObject(it, "dosingBml", s_delivery_slots[i].dosing_b_ml);
        cJSON_AddNumberToObject(it, "thresholdPercent", s_delivery_slots[i].threshold_percent);
        cJSON_AddNumberToObject(it, "postMixDurationSec", s_delivery_slots[i].post_mix_duration_sec);
        cJSON_AddNumberToObject(it, "scheduledFertigationTs", (double)s_delivery_slots[i].scheduled_fertigation_ts);
        cJSON_AddNumberToObject(it, "actualRawWaterMl", (double)s_delivery_slots[i].actual_raw_water_ml);
        cJSON_AddNumberToObject(it, "mixingDurationSec", (double)s_delivery_slots[i].mixing_duration_sec);
        cJSON_AddBoolToObject(it, "rawVolumeMeasured", s_delivery_slots[i].raw_volume_measured);
        cJSON_AddItemToArray(arr, it);
    }
    char *s = cJSON_PrintUnformatted(arr);
    cJSON_Delete(arr);
    if (!s) return NULL;
    if (strcmp(s, s_last_persisted_slots_json) == 0) {
        free(s);
        return NULL;
    }
    safe_copy(s_last_persisted_slots_json, sizeof(s_last_persisted_slots_json), s);
    return s;
}

static void persist_ready_slots_outside_lock(char *json_str) {
    if (!json_str) return;
    if (strcmp(json_str, "[]") == 0) {
        if (s_ready_slots_file_exists) {
            remove(READY_SLOTS_FILE);
            s_ready_slots_file_exists = false;
        }
        free(json_str);
        return;
    }
    FILE *f = fopen(READY_SLOTS_FILE, "w");
    if (f) {
        fwrite(json_str, 1, strlen(json_str), f);
        fclose(f);
        s_ready_slots_file_exists = true;
    }
    free(json_str);
}

static void load_ready_slots_locked(void) {
    FILE *f = fopen(READY_SLOTS_FILE, "r");
    if (!f) {
        s_ready_slots_file_exists = false;
        safe_copy(s_last_persisted_slots_json, sizeof(s_last_persisted_slots_json), "[]");
        return;
    }
    s_ready_slots_file_exists = true;
    fseek(f, 0, SEEK_END);
    long sz = ftell(f);
    fseek(f, 0, SEEK_SET);
    if (sz <= 0 || sz > 4096) {
        fclose(f);
        remove(READY_SLOTS_FILE);
        s_ready_slots_file_exists = false;
        return;
    }
    char *buf = calloc(1, (size_t)sz + 1);
    if (!buf) {
        fclose(f);
        return;
    }
    (void)fread(buf, 1, (size_t)sz, f);
    fclose(f);

    cJSON *arr = cJSON_Parse(buf);
    if (!arr || !cJSON_IsArray(arr)) {
        ESP_LOGE(TAG, "Corrupted ready_slots.json detected; refusing untrusted slots and removing file");
        free(buf);
        if (arr) cJSON_Delete(arr);
        remove(READY_SLOTS_FILE);
        s_ready_slots_file_exists = false;
        safe_copy(s_last_persisted_slots_json, sizeof(s_last_persisted_slots_json), "[]");
        return;
    }
    safe_copy(s_last_persisted_slots_json, sizeof(s_last_persisted_slots_json), buf);
    free(buf);

    bool float_ok = (gpio_get_level(PIN_IN_FLOAT_LOWER) == FLOAT_LEVEL_OK);
    if (!float_ok) {
        ESP_LOGW(TAG, "Boot check: lower float is DRY — clearing stale persisted ready slots.");
        cJSON_Delete(arr);
        remove(READY_SLOTS_FILE);
        s_ready_slots_file_exists = false;
        safe_copy(s_last_persisted_slots_json, sizeof(s_last_persisted_slots_json), "[]");
        return;
    }

    size_t idx = 0;
    cJSON *it = NULL;
    cJSON_ArrayForEach(it, arr) {
        if (idx >= FERT_MAX_DELIVERY_SLOTS) break;
        cJSON *gh = cJSON_GetObjectItem(it, "ghId");
        if (!gh || !cJSON_IsString(gh) || !gh->valuestring[0]) continue;
        delivery_slot_t *slot = &s_delivery_slots[idx++];
        memset(slot, 0, sizeof(*slot));
        slot->occupied = true;
        slot->state = DELIVERY_SLOT_READY_TO_SEND;
        safe_copy(slot->gh_id, sizeof(slot->gh_id), gh->valuestring);
        cJSON *occ = cJSON_GetObjectItem(it, "occurrenceId");
        if (occ && cJSON_IsString(occ)) safe_copy(slot->occurrence_id, sizeof(slot->occurrence_id), occ->valuestring);
        cJSON *bat = cJSON_GetObjectItem(it, "batchId");
        if (bat && cJSON_IsString(bat)) {
            safe_copy(slot->batch_id, sizeof(slot->batch_id), bat->valuestring);
            safe_copy(slot->run_id, sizeof(slot->run_id), bat->valuestring);
        }
        cJSON *sch = cJSON_GetObjectItem(it, "scheduleId");
        if (sch && cJSON_IsString(sch)) safe_copy(slot->schedule_id, sizeof(slot->schedule_id), sch->valuestring);
        cJSON *mp = cJSON_GetObjectItem(it, "mixingPumpId");
        if (mp && cJSON_IsString(mp)) safe_copy(slot->mixing_pump_id, sizeof(slot->mixing_pump_id), mp->valuestring);
        cJSON *dp = cJSON_GetObjectItem(it, "deliveryPumpId");
        if (dp && cJSON_IsString(dp)) safe_copy(slot->delivery_pump_id, sizeof(slot->delivery_pump_id), dp->valuestring);
        cJSON *tm = cJSON_GetObjectItem(it, "deliveryTargetMl");
        if (tm && cJSON_IsNumber(tm)) slot->delivery_target_ml = tm->valueint;
        cJSON *sn = cJSON_GetObjectItem(it, "scheduleName");
        if (sn && cJSON_IsString(sn)) safe_copy(slot->schedule_name, sizeof(slot->schedule_name), sn->valuestring);
        cJSON *da = cJSON_GetObjectItem(it, "dosingAml");
        if (da && cJSON_IsNumber(da)) slot->dosing_a_ml = da->valueint;
        cJSON *db = cJSON_GetObjectItem(it, "dosingBml");
        if (db && cJSON_IsNumber(db)) slot->dosing_b_ml = db->valueint;
        cJSON *th = cJSON_GetObjectItem(it, "thresholdPercent");
        if (th && cJSON_IsNumber(th)) slot->threshold_percent = (uint8_t)th->valueint;
        cJSON *pm = cJSON_GetObjectItem(it, "postMixDurationSec");
        if (pm && cJSON_IsNumber(pm)) slot->post_mix_duration_sec = (uint32_t)pm->valuedouble;
        cJSON *sft = cJSON_GetObjectItem(it, "scheduledFertigationTs");
        if (sft && cJSON_IsNumber(sft)) slot->scheduled_fertigation_ts = (int64_t)sft->valuedouble;
        cJSON *arw = cJSON_GetObjectItem(it, "actualRawWaterMl");
        if (arw && cJSON_IsNumber(arw)) slot->actual_raw_water_ml = (uint32_t)arw->valuedouble;
        cJSON *mds = cJSON_GetObjectItem(it, "mixingDurationSec");
        if (mds && cJSON_IsNumber(mds)) slot->mixing_duration_sec = (uint32_t)mds->valuedouble;
        cJSON *rvm = cJSON_GetObjectItem(it, "rawVolumeMeasured");
        if (rvm) slot->raw_volume_measured = cJSON_IsTrue(rvm);
        ESP_LOGI(TAG, "Recovered ready batch slot on boot: gh=%s occ=%s batch=%s",
                 slot->gh_id, slot->occurrence_id, slot->batch_id);
    }
    cJSON_Delete(arr);
}

static delivery_slot_t *find_or_alloc_slot_locked(const char *gh_id) {
    if (!gh_id || !gh_id[0]) return NULL;
    int free_idx = -1;
    for (size_t i = 0; i < FERT_MAX_DELIVERY_SLOTS; i++) {
        if (s_delivery_slots[i].occupied &&
            strcasecmp(s_delivery_slots[i].gh_id, gh_id) == 0) {
            return &s_delivery_slots[i];
        }
        if (!s_delivery_slots[i].occupied && free_idx < 0) {
            free_idx = (int)i;
        }
    }
    if (free_idx >= 0) {
        memset(&s_delivery_slots[free_idx], 0, sizeof(delivery_slot_t));
        s_delivery_slots[free_idx].occupied = true;
        safe_copy(s_delivery_slots[free_idx].gh_id,
                  sizeof(s_delivery_slots[free_idx].gh_id), gh_id);
        return &s_delivery_slots[free_idx];
    }
    return &s_delivery_slots[0];
}

esp_err_t fertigation_mgr_init(void) {
    if (s_mutex) return ESP_OK;
    s_mutex = xSemaphoreCreateMutex();
    if (!s_mutex) return ESP_ERR_NO_MEM;

    memset(s_delivery_slots, 0, sizeof(s_delivery_slots));
    memset(&s_last_terminal, 0, sizeof(s_last_terminal));
    memset(&s_daily_stats, 0, sizeof(s_daily_stats));
    memset(s_tank_cache, 0, sizeof(s_tank_cache));

    xSemaphoreTake(s_mutex, portMAX_DELAY);
    load_ready_slots_locked();
    xSemaphoreGive(s_mutex);

    (void)mixing_pool_init_cache();
    if (mixing_pool_is_corrupted()) {
        ESP_LOGW(TAG, "Persisted mixing pool checkpoint is corrupted; refusing untrusted recovery batch");
    }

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
    if (s_batch.run_id[0] == '\0' && s_batch.batch_id[0] != '\0') {
        safe_copy(s_batch.run_id, sizeof(s_batch.run_id), s_batch.batch_id);
    }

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

esp_err_t fertigation_mgr_discard_target(const char *gh_id, const char *batch_id, const char *occurrence_id, const char *reason) {
    const char *err_code = (reason && reason[0]) ? reason : "DISCARDED_BY_OPERATOR";
    (void)scheduler_discard_batch(gh_id, batch_id, occurrence_id, err_code);
    if (gh_id && gh_id[0]) {
        (void)transfer_mgr_stop_gh(gh_id, err_code);
    } else {
        (void)transfer_mgr_stop_all(err_code);
    }
    (void)scheduler_abort_fertigation();
    (void)mixing_pool_delete();
    s_recovery_required = false;
    (void)actuator_hal_request_component("pump_dist", false, ACTUATOR_SOURCE_MANUAL, "discard_target");
    (void)actuator_hal_request_component("pump_mixing", false, ACTUATOR_SOURCE_MANUAL, "discard_target");
    (void)actuator_hal_release_component("pump_dist", ACTUATOR_OWNER_FERTIGATION);
    (void)actuator_hal_release_component("pump_mixing", ACTUATOR_OWNER_FERTIGATION);
    actuator_hal_set_dist_dry_run_bypass(false);
    (void)alarm_mgr_resolve("RAW_WATER_EMPTY", NULL);

    char *json_to_persist = NULL;
    bool all_cleared = false;
    if (s_mutex && xSemaphoreTake(s_mutex, portMAX_DELAY) == pdTRUE) {
        if (gh_id && gh_id[0]) {
            for (size_t i = 0; i < FERT_MAX_DELIVERY_SLOTS; i++) {
                if (s_delivery_slots[i].occupied && strcasecmp(s_delivery_slots[i].gh_id, gh_id) == 0) {
                    if (!occurrence_id || !occurrence_id[0] ||
                        s_delivery_slots[i].occurrence_id[0] == '\0' ||
                        strcmp(s_delivery_slots[i].occurrence_id, occurrence_id) == 0 ||
                        (batch_id && batch_id[0] && strcmp(s_delivery_slots[i].batch_id, batch_id) == 0)) {
                        memset(&s_delivery_slots[i], 0, sizeof(delivery_slot_t));
                        json_to_persist = serialize_ready_slots_if_changed_locked();
                        break;
                    }
                }
            }
            if (s_batch.gh_id[0] && strcasecmp(s_batch.gh_id, gh_id) == 0) {
                memset(&s_batch, 0, sizeof(s_batch));
                s_state = FERT_STATE_IDLE;
            }
        } else {
            memset(&s_batch, 0, sizeof(s_batch));
            memset(s_delivery_slots, 0, sizeof(s_delivery_slots));
            s_state = FERT_STATE_IDLE;
            all_cleared = true;
        }
        xSemaphoreGive(s_mutex);
    }
    if (all_cleared) {
        remove(READY_SLOTS_FILE);
    } else if (json_to_persist) {
        persist_ready_slots_outside_lock(json_to_persist);
    }
    return ESP_OK;
}

esp_err_t fertigation_mgr_cancel_target(const char *gh_id, const char *batch_id, const char *occurrence_id) {
    return fertigation_mgr_discard_target(gh_id, batch_id, occurrence_id, "CANCELLED_BY_OPERATOR");
}

esp_err_t fertigation_mgr_cancel_batch(void) {
    return fertigation_mgr_cancel_target(NULL, NULL, NULL);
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
    return fertigation_mgr_discard_target(NULL, NULL, NULL, "USER_DISCARD");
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
    out->state = fertigation_mgr_get_state();
    safe_copy(out->run_id, sizeof(out->run_id), s_batch.run_id);
    out->start_timestamp_ms = s_run_start_ms;
    out->end_timestamp_ms = s_run_end_ms;
    xSemaphoreGive(s_mutex);
    return ESP_OK;
}

fertigation_state_t fertigation_mgr_get_state(void) {
    if (scheduler_is_mixing_running()) return FERT_STATE_MIXING;
    if (transfer_mgr_is_fertigation_running() || scheduler_is_fertigation_running()) {
        return FERT_STATE_DELIVERING;
    }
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
    bool is_fert = transfer_mgr_is_fertigation_running() || scheduler_is_fertigation_running();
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
    uint8_t threshold_pct = 0;
    uint32_t post_mix_sec = 0;
    bool threshold_reached = false;
    bool raw_water_completed = false;
    bool all_dosing_completed = false;
    bool volume_measured = false;

    mixing_result_t mix_res = {0};
    mixing_protocol_config_t mix_cfg = {0};
    bool has_mix_res = (scheduler_get_active_mixing_result(&mix_res) == ESP_OK);
    bool has_mix_cfg = (scheduler_get_active_mixing_config(&mix_cfg) == ESP_OK);

    delivery_slot_t active_slot = {0};
    bool has_active_slot = false;
    if (s_mutex) xSemaphoreTake(s_mutex, portMAX_DELAY);
    for (size_t i = 0; i < FERT_MAX_DELIVERY_SLOTS; i++) {
        if (s_delivery_slots[i].occupied &&
            (s_delivery_slots[i].state == DELIVERY_SLOT_DISTRIBUTING ||
             s_delivery_slots[i].state == DELIVERY_SLOT_READY_TO_SEND)) {
            active_slot = s_delivery_slots[i];
            has_active_slot = true;
            if (s_delivery_slots[i].state == DELIVERY_SLOT_DISTRIBUTING) {
                break;
            }
        }
    }
    if (s_mutex) xSemaphoreGive(s_mutex);

    if (is_mix) {
        mix_elapsed = scheduler_get_mixing_elapsed_sec();
        if (has_mix_cfg) {
            target_water_ml = mix_cfg.raw_water_target_ml;
            threshold_pct = mix_cfg.threshold_percent;
            post_mix_sec = mix_cfg.post_mix_duration_sec;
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
            threshold_reached = mix_res.threshold_reached;
            raw_water_completed = mix_res.raw_water_completed;
            all_dosing_completed = mix_res.all_dosing_completed;
            volume_measured = mix_res.volume_measured;
        }
    } else if (rec_req) {
        mixing_pool_t rec_pool;
        if (mixing_pool_load(&rec_pool) == ESP_OK && rec_pool.is_active) {
            target_water_ml = rec_pool.target_raw_water_ml;
            actual_water_ml = rec_pool.actual_raw_water_ml;
            threshold_pct = rec_pool.threshold_percent;
            post_mix_sec = rec_pool.post_mix_duration_sec;
            threshold_reached = rec_pool.threshold_reached;
            raw_water_completed = rec_pool.raw_water_completed;
            all_dosing_completed = (rec_pool.channel_count > 0);
            for (uint32_t c = 0; c < rec_pool.channel_count && c < MAX_MIXING_DOSING_CHANNELS; c++) {
                if (!rec_pool.channels[c].completed) all_dosing_completed = false;
                if (c == 0) dosing_a_ml = rec_pool.channels[c].target_volume_ml;
                if (c == 1) dosing_b_ml = rec_pool.channels[c].target_volume_ml;
            }
            current_phase_str = "PAUSED";
        }
    } else if (has_active_slot) {
        mix_gh_id = active_slot.gh_id;
        mix_batch_id = active_slot.batch_id;
        if (active_slot.delivery_target_ml > 0) {
            target_water_ml = (uint32_t)active_slot.delivery_target_ml;
        }
        actual_water_ml = active_slot.actual_raw_water_ml > 0
                              ? active_slot.actual_raw_water_ml
                              : target_water_ml;
        dosing_a_ml = active_slot.dosing_a_ml > 0 ? (uint32_t)active_slot.dosing_a_ml : 0;
        dosing_b_ml = active_slot.dosing_b_ml > 0 ? (uint32_t)active_slot.dosing_b_ml : 0;
        threshold_pct = active_slot.threshold_percent;
        post_mix_sec = active_slot.post_mix_duration_sec;
        threshold_reached = true;
        raw_water_completed = true;
        all_dosing_completed = true;
        volume_measured = active_slot.raw_volume_measured;
        if (is_fert) {
            transfer_slot_status_t tstat = {0};
            if (transfer_mgr_get_gh_status(active_slot.gh_id, &tstat) == ESP_OK && tstat.active) {
                mix_elapsed = tstat.elapsed_sec;
            }
            current_phase_str = "FERTIGATING";
        } else {
            current_phase_str = "WAITING_FOR_FERTIGATE";
        }
    }

    const char *sched_id_out = has_active_slot && active_slot.schedule_id[0]
                                   ? active_slot.schedule_id
                                   : (s_batch.schedule_id[0] ? s_batch.schedule_id : "");
    const char *occ_id_out = has_active_slot && active_slot.occurrence_id[0]
                                 ? active_slot.occurrence_id
                                 : (s_batch.occurrence_id[0] ? s_batch.occurrence_id : "");

    cJSON_AddNumberToObject(root, "runtimeSec", mix_elapsed);
    cJSON_AddNumberToObject(root, "elapsedSec", mix_elapsed);
    cJSON_AddStringToObject(root, "runId", mix_batch_id);
    cJSON_AddStringToObject(root, "batchId", mix_batch_id);
    cJSON_AddStringToObject(root, "ghId", mix_gh_id);
    cJSON_AddStringToObject(root, "scheduleId", sched_id_out);
    cJSON_AddStringToObject(root, "occurrenceId", occ_id_out);
    cJSON_AddStringToObject(root, "recipeId", "");
    cJSON_AddNumberToObject(root, "configurationVersion", 0);
    cJSON_AddNumberToObject(root, "targetWaterMl", target_water_ml);
    cJSON_AddNumberToObject(root, "actualWaterMl", actual_water_ml);
    cJSON_AddNumberToObject(root, "rawWaterActualMl", actual_water_ml);
    cJSON_AddNumberToObject(root, "rawWaterPulses", raw_water_pulses);
    cJSON_AddNumberToObject(root, "flowRateLpm", flow_rate_lpm);
    cJSON_AddNumberToObject(root, "flowRateMlSec", flow_rate_ml_sec);
    cJSON_AddStringToObject(root, "currentPhase", current_phase_str);
    cJSON_AddBoolToObject(root, "thresholdReached", threshold_reached);
    cJSON_AddBoolToObject(root, "rawWaterCompleted", raw_water_completed);
    cJSON_AddBoolToObject(root, "allDosingCompleted", all_dosing_completed);
    cJSON_AddBoolToObject(root, "volumeMeasured", volume_measured);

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
                cJSON_AddNumberToObject(ch, "expectedRuntimeMs", mix_res.channels[i].expected_runtime_ms);
                cJSON_AddBoolToObject(ch, "completed", mix_res.channels[i].completed);
            }
            cJSON_AddItemToArray(ch_arr, ch);

            cJSON *dch = cJSON_Duplicate(ch, 1);
            cJSON_AddItemToArray(dosing_ch_arr, dch);

            if (i == 0) dosing_a_ml = mix_cfg.channels[i].target_volume_ml;
            if (i == 1) dosing_b_ml = mix_cfg.channels[i].target_volume_ml;
        }
    }
    if (dosing_a_ml > 0 || dosing_b_ml > 0 || threshold_pct > 0 || post_mix_sec > 0) {
        cJSON_AddNumberToObject(root, "dosingAml", dosing_a_ml);
        cJSON_AddNumberToObject(root, "dosingBml", dosing_b_ml);
        cJSON_AddNumberToObject(root, "thresholdPercent", threshold_pct);
        cJSON_AddNumberToObject(root, "postMixDurationSec", post_mix_sec);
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
        mt_level_pct = mt_target_l > 0.0f ? (mt_volume_l / mt_capacity_l) * 100.0f : 50.0f;
    } else if (has_active_slot || fertigation_mgr_is_batch_ready(mix_gh_id, NULL)) {
        mt_status = "READY_TO_FERTIGATE";
        mt_volume_l = (float)target_water_ml / 1000.0f;
        mt_level_pct = mt_volume_l > 0.0f ? (mt_volume_l / mt_capacity_l) * 100.0f : 0.0f;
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
    if (s_mutex) xSemaphoreTake(s_mutex, portMAX_DELAY);
    *out = s_last_terminal;
    bool found = (s_last_terminal.run_id[0] != '\0');
    if (s_mutex) xSemaphoreGive(s_mutex);
    return found ? ESP_OK : ESP_ERR_NOT_FOUND;
}

esp_err_t fertigation_mgr_get_last_terminal_for_run(const char *run_id, fertigation_last_terminal_t *out) {
    if (!out) return ESP_ERR_INVALID_ARG;
    memset(out, 0, sizeof(*out));
    out->state = FERT_STATE_IDLE;
    if (!run_id || !run_id[0]) return ESP_ERR_NOT_FOUND;
    if (s_mutex) xSemaphoreTake(s_mutex, portMAX_DELAY);
    bool found = false;
    if (s_last_terminal.run_id[0] != '\0' &&
        strcmp(s_last_terminal.run_id, run_id) == 0) {
        *out = s_last_terminal;
        found = true;
    } else {
        for (size_t i = 0; i < FERT_MAX_DELIVERY_SLOTS; i++) {
            if (s_delivery_slots[i].occupied &&
                (strcmp(s_delivery_slots[i].batch_id, run_id) == 0 ||
                 strcmp(s_delivery_slots[i].run_id, run_id) == 0)) {
                if (s_delivery_slots[i].state == DELIVERY_SLOT_COMPLETE ||
                    s_delivery_slots[i].state == DELIVERY_SLOT_FAULTED) {
                    safe_copy(out->run_id, sizeof(out->run_id), run_id);
                    out->state = (s_delivery_slots[i].state == DELIVERY_SLOT_COMPLETE)
                                     ? FERT_STATE_COMPLETE
                                     : FERT_STATE_FAULTED;
                    safe_copy(out->fault, sizeof(out->fault), s_delivery_slots[i].fault);
                    safe_copy(out->component_id, sizeof(out->component_id),
                              s_delivery_slots[i].delivery_pump_id);
                    out->completed_at_ms = s_delivery_slots[i].completed_at_ms;
                    found = true;
                    break;
                }
            }
        }
    }
    if (s_mutex) xSemaphoreGive(s_mutex);
    return found ? ESP_OK : ESP_ERR_NOT_FOUND;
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

void fertigation_mgr_register_ready_batch(const char *gh_id, const char *occurrence_id,
                                          const char *batch_id, const char *mixing_pump_id,
                                          const char *delivery_pump_id, uint32_t target_water_ml) {
    const char *gh = (gh_id && gh_id[0]) ? gh_id : "gh1";
    char *json_to_persist = NULL;
    if (s_mutex) xSemaphoreTake(s_mutex, portMAX_DELAY);
    delivery_slot_t *slot = find_or_alloc_slot_locked(gh);
    if (slot) {
        slot->occupied = true;
        slot->state = DELIVERY_SLOT_READY_TO_SEND;
        safe_copy(slot->gh_id, sizeof(slot->gh_id), gh);
        if (occurrence_id && occurrence_id[0]) {
            safe_copy(slot->occurrence_id, sizeof(slot->occurrence_id), occurrence_id);
        }
        if (batch_id && batch_id[0]) {
            safe_copy(slot->batch_id, sizeof(slot->batch_id), batch_id);
            safe_copy(slot->run_id, sizeof(slot->run_id), batch_id);
        }
        safe_copy(slot->mixing_pump_id, sizeof(slot->mixing_pump_id),
                  (mixing_pump_id && mixing_pump_id[0]) ? mixing_pump_id : "pump_mixing");
        safe_copy(slot->delivery_pump_id, sizeof(slot->delivery_pump_id),
                  (delivery_pump_id && delivery_pump_id[0]) ? delivery_pump_id : "pump_dist");
        slot->delivery_target_ml = (int32_t)target_water_ml;
        slot->agitation_active = false;
        slot->fault[0] = '\0';
        slot->completed_at_ms = 0;
        json_to_persist = serialize_ready_slots_if_changed_locked();
    }
    if (!scheduler_is_mixing_running() && !transfer_mgr_is_fertigation_running()) {
        s_state = FERT_STATE_IDLE;
    }
    if (s_mutex) xSemaphoreGive(s_mutex);
    persist_ready_slots_outside_lock(json_to_persist);
    fertigation_mgr_set_mixing_tank_state(gh, "ready", (float)target_water_ml / 1000.0f);
}

void fertigation_mgr_set_slot_metadata(const char *gh_id, int32_t dosing_a_ml, int32_t dosing_b_ml,
                                       uint8_t threshold_percent, uint32_t post_mix_sec,
                                       int64_t scheduled_fert_ts, uint32_t actual_raw_ml,
                                       uint32_t mix_dur_sec, bool raw_vol_measured,
                                       const char *schedule_name) {
    const char *gh = (gh_id && gh_id[0]) ? gh_id : "gh1";
    char *json_to_persist = NULL;
    if (s_mutex) xSemaphoreTake(s_mutex, portMAX_DELAY);
    delivery_slot_t *slot = find_or_alloc_slot_locked(gh);
    if (slot && slot->occupied) {
        slot->dosing_a_ml = dosing_a_ml;
        slot->dosing_b_ml = dosing_b_ml;
        slot->threshold_percent = threshold_percent;
        slot->post_mix_duration_sec = post_mix_sec;
        slot->scheduled_fertigation_ts = scheduled_fert_ts;
        slot->actual_raw_water_ml = actual_raw_ml;
        slot->mixing_duration_sec = mix_dur_sec;
        slot->raw_volume_measured = raw_vol_measured;
        if (schedule_name && schedule_name[0]) {
            safe_copy(slot->schedule_name, sizeof(slot->schedule_name), schedule_name);
        }
        json_to_persist = serialize_ready_slots_if_changed_locked();
    }
    if (s_mutex) xSemaphoreGive(s_mutex);
    persist_ready_slots_outside_lock(json_to_persist);
}

void fertigation_mgr_mark_delivering(const char *gh_id, const char *occurrence_id,
                                     const char *batch_id, const char *delivery_pump_id) {
    const char *gh = (gh_id && gh_id[0]) ? gh_id : "gh1";
    char *json_to_persist = NULL;
    if (s_mutex) xSemaphoreTake(s_mutex, portMAX_DELAY);
    delivery_slot_t *slot = find_or_alloc_slot_locked(gh);
    if (slot) {
        slot->occupied = true;
        slot->state = DELIVERY_SLOT_DISTRIBUTING;
        if (occurrence_id && occurrence_id[0]) {
            safe_copy(slot->occurrence_id, sizeof(slot->occurrence_id), occurrence_id);
        }
        if (batch_id && batch_id[0]) {
            safe_copy(slot->batch_id, sizeof(slot->batch_id), batch_id);
            safe_copy(slot->run_id, sizeof(slot->run_id), batch_id);
        }
        if (delivery_pump_id && delivery_pump_id[0]) {
            safe_copy(slot->delivery_pump_id, sizeof(slot->delivery_pump_id), delivery_pump_id);
        }
        slot->fault[0] = '\0';
        slot->delivery_start_ms = (uint32_t)(esp_timer_get_time() / 1000LL);
        json_to_persist = serialize_ready_slots_if_changed_locked();
    }
    s_state = FERT_STATE_DELIVERING;
    if (s_mutex) xSemaphoreGive(s_mutex);
    persist_ready_slots_outside_lock(json_to_persist);
}

void fertigation_mgr_complete_delivery(const char *gh_id, const char *occurrence_id,
                                       bool success, const char *fault_code) {
    const char *gh = (gh_id && gh_id[0]) ? gh_id : "gh1";
    int64_t now_ms = esp_timer_get_time() / 1000LL;
    char *json_to_persist = NULL;
    if (s_mutex) xSemaphoreTake(s_mutex, portMAX_DELAY);
    delivery_slot_t *slot = find_or_alloc_slot_locked(gh);
    if (slot) {
        if (occurrence_id && occurrence_id[0]) {
            safe_copy(slot->occurrence_id, sizeof(slot->occurrence_id), occurrence_id);
        }
        slot->state = success ? DELIVERY_SLOT_COMPLETE : DELIVERY_SLOT_FAULTED;
        slot->agitation_active = false;
        slot->completed_at_ms = now_ms;
        if (!success && fault_code && fault_code[0]) {
            safe_copy(slot->fault, sizeof(slot->fault), fault_code);
        } else {
            slot->fault[0] = '\0';
        }
        if (success) {
            s_daily_stats.run_count_today++;
            if (slot->delivery_target_ml > 0) {
                s_daily_stats.delivered_liters_today +=
                    (uint32_t)(slot->delivery_target_ml / 1000);
            }
        }
        safe_copy(s_last_terminal.run_id, sizeof(s_last_terminal.run_id),
                  slot->batch_id[0] ? slot->batch_id : slot->occurrence_id);
        s_last_terminal.state = success ? FERT_STATE_COMPLETE : FERT_STATE_FAULTED;
        safe_copy(s_last_terminal.fault, sizeof(s_last_terminal.fault), slot->fault);
        safe_copy(s_last_terminal.component_id, sizeof(s_last_terminal.component_id),
                  slot->delivery_pump_id);
        s_last_terminal.completed_at_ms = now_ms;
        json_to_persist = serialize_ready_slots_if_changed_locked();
    }
    if (!transfer_mgr_is_fertigation_running() && !scheduler_is_mixing_running()) {
        s_state = FERT_STATE_IDLE;
    }
    if (s_mutex) xSemaphoreGive(s_mutex);
    persist_ready_slots_outside_lock(json_to_persist);
}

bool fertigation_mgr_is_batch_ready(const char *gh_id, const char *occurrence_id) {
    const char *gh = (gh_id && gh_id[0]) ? gh_id : "gh1";
    if (s_mutex) xSemaphoreTake(s_mutex, portMAX_DELAY);
    for (size_t i = 0; i < FERT_MAX_DELIVERY_SLOTS; i++) {
        if (s_delivery_slots[i].occupied &&
            strcasecmp(s_delivery_slots[i].gh_id, gh) == 0 &&
            s_delivery_slots[i].state == DELIVERY_SLOT_READY_TO_SEND) {
            if (!occurrence_id || !occurrence_id[0] ||
                s_delivery_slots[i].occurrence_id[0] == '\0' ||
                strcmp(s_delivery_slots[i].occurrence_id, occurrence_id) == 0) {
                if (s_mutex) xSemaphoreGive(s_mutex);
                return true;
            }
        }
    }
    if (s_mutex) xSemaphoreGive(s_mutex);
    return scheduler_is_batch_ready(gh);
}

esp_err_t fertigation_mgr_trigger_distribution(const char *gh_id, const char *occurrence_id) {
    return scheduler_start_fertigation_worker(gh_id, occurrence_id);
}

esp_err_t fertigation_mgr_trigger_distribution_bypass(const char *gh_id, uint32_t duration_sec) {
    return transfer_mgr_start_fertigation_bypass(gh_id, duration_sec);
}

esp_err_t fertigation_mgr_get_last_rejection(char *out_code, size_t code_len, char *out_comp, size_t comp_len) {
    if (out_code && code_len > 0) safe_copy(out_code, code_len, s_last_rejection_code);
    if (out_comp && comp_len > 0) safe_copy(out_comp, comp_len, s_last_rejection_component);
    return ESP_OK;
}

esp_err_t fertigation_mgr_get_daily_stats(fertigation_daily_stats_t *out_stats) {
    if (!out_stats) return ESP_ERR_INVALID_ARG;
    if (s_mutex) xSemaphoreTake(s_mutex, portMAX_DELAY);
    *out_stats = s_daily_stats;
    if (s_mutex) xSemaphoreGive(s_mutex);
    return ESP_OK;
}

esp_err_t fertigation_mgr_get_queue_summary(fertigation_queue_summary_t *out_summary) {
    if (!out_summary) return ESP_ERR_INVALID_ARG;
    memset(out_summary, 0, sizeof(*out_summary));
    out_summary->is_active = scheduler_is_mixing_running();
    return ESP_OK;
}

void fertigation_mgr_set_mixing_tank_state(const char *gh_id, const char *state, float current_liters) {
    const char *gh = (gh_id && gh_id[0]) ? gh_id : "gh1";
    if (s_mutex) xSemaphoreTake(s_mutex, portMAX_DELAY);
    int free_idx = -1;
    for (size_t i = 0; i < FERT_MAX_DELIVERY_SLOTS; i++) {
        if (s_tank_cache[i].gh_id[0] != '\0' &&
            strcasecmp(s_tank_cache[i].gh_id, gh) == 0) {
            safe_copy(s_tank_cache[i].state_str, sizeof(s_tank_cache[i].state_str),
                      state ? state : "kosong");
            s_tank_cache[i].liters = current_liters;
            if (s_mutex) xSemaphoreGive(s_mutex);
            return;
        }
        if (s_tank_cache[i].gh_id[0] == '\0' && free_idx < 0) {
            free_idx = (int)i;
        }
    }
    if (free_idx >= 0) {
        safe_copy(s_tank_cache[free_idx].gh_id, sizeof(s_tank_cache[free_idx].gh_id), gh);
        safe_copy(s_tank_cache[free_idx].state_str, sizeof(s_tank_cache[free_idx].state_str),
                  state ? state : "kosong");
        s_tank_cache[free_idx].liters = current_liters;
    }
    if (s_mutex) xSemaphoreGive(s_mutex);
}

mixing_tank_state_t fertigation_mgr_get_mixing_tank_state(const char *gh_id) {
    bool float_lower_ok = (gpio_get_level(PIN_IN_FLOAT_LOWER) == FLOAT_LEVEL_OK);
    if (!float_lower_ok) {
        return MIXING_TANK_EMPTY;
    }
    if (scheduler_is_mixing_running()) {
        mixing_protocol_config_t mix_cfg = {0};
        if (scheduler_get_active_mixing_config(&mix_cfg) == ESP_OK) {
            if (!gh_id || !gh_id[0] || strcasecmp(mix_cfg.gh_id, gh_id) == 0) {
                return MIXING_TANK_FILLING;
            }
        } else {
            return MIXING_TANK_FILLING;
        }
    }
    if (fertigation_mgr_is_batch_ready(gh_id, NULL)) {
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
    const char *gh = (gh_id && gh_id[0]) ? gh_id : "gh1";
    if (transfer_mgr_is_gh_running(gh)) {
        return true;
    }
    if (scheduler_is_mixing_running()) {
        mixing_protocol_config_t mix_cfg = {0};
        if (scheduler_get_active_mixing_config(&mix_cfg) == ESP_OK &&
            strcasecmp(mix_cfg.gh_id, gh) == 0) {
            return true;
        }
    }
    if (s_mutex) xSemaphoreTake(s_mutex, portMAX_DELAY);
    bool busy = false;
    for (size_t i = 0; i < FERT_MAX_DELIVERY_SLOTS; i++) {
        if (s_delivery_slots[i].occupied &&
            strcasecmp(s_delivery_slots[i].gh_id, gh) == 0 &&
            s_delivery_slots[i].state == DELIVERY_SLOT_DISTRIBUTING) {
            busy = true;
            break;
        }
    }
    if (s_mutex) xSemaphoreGive(s_mutex);
    return busy;
}

esp_err_t fertigation_mgr_get_delivery_slot_status(const char *gh_id, const char *occurrence_id, delivery_slot_state_t *out_state) {
    if (!out_state) return ESP_ERR_INVALID_ARG;
    *out_state = DELIVERY_SLOT_FREE;
    if (!gh_id || !gh_id[0]) return ESP_ERR_INVALID_ARG;
    esp_err_t err = ESP_ERR_NOT_FOUND;
    if (s_mutex) xSemaphoreTake(s_mutex, portMAX_DELAY);
    for (size_t i = 0; i < FERT_MAX_DELIVERY_SLOTS; i++) {
        if (s_delivery_slots[i].occupied &&
            strcasecmp(s_delivery_slots[i].gh_id, gh_id) == 0) {
            if (!occurrence_id || !occurrence_id[0] ||
                s_delivery_slots[i].occurrence_id[0] == '\0' ||
                strcmp(s_delivery_slots[i].occurrence_id, occurrence_id) == 0) {
                *out_state = s_delivery_slots[i].state;
                err = ESP_OK;
                break;
            }
        }
    }
    if (s_mutex) xSemaphoreGive(s_mutex);
    return err;
}

esp_err_t fertigation_mgr_get_delivery_slot_fault(const char *gh_id, const char *occurrence_id,
                                                  char *out_fault, size_t fault_len,
                                                  char *out_pump, size_t pump_len) {
    if (out_fault && fault_len > 0) out_fault[0] = '\0';
    if (out_pump && pump_len > 0) out_pump[0] = '\0';
    if (!gh_id || !gh_id[0]) return ESP_ERR_INVALID_ARG;
    esp_err_t err = ESP_ERR_NOT_FOUND;
    if (s_mutex) xSemaphoreTake(s_mutex, portMAX_DELAY);
    for (size_t i = 0; i < FERT_MAX_DELIVERY_SLOTS; i++) {
        if (s_delivery_slots[i].occupied &&
            strcasecmp(s_delivery_slots[i].gh_id, gh_id) == 0) {
            if (!occurrence_id || !occurrence_id[0] ||
                s_delivery_slots[i].occurrence_id[0] == '\0' ||
                strcmp(s_delivery_slots[i].occurrence_id, occurrence_id) == 0) {
                if (out_fault && fault_len > 0) {
                    safe_copy(out_fault, fault_len, s_delivery_slots[i].fault);
                }
                if (out_pump && pump_len > 0) {
                    safe_copy(out_pump, pump_len, s_delivery_slots[i].delivery_pump_id);
                }
                err = ESP_OK;
                break;
            }
        }
    }
    if (s_mutex) xSemaphoreGive(s_mutex);
    return err;
}

esp_err_t fertigation_mgr_acknowledge_delivery(const char *gh_id, const char *occurrence_id) {
    if (!gh_id || !gh_id[0]) return ESP_ERR_INVALID_ARG;
    char *json_to_persist = NULL;
    if (s_mutex) xSemaphoreTake(s_mutex, portMAX_DELAY);
    for (size_t i = 0; i < FERT_MAX_DELIVERY_SLOTS; i++) {
        if (s_delivery_slots[i].occupied &&
            strcasecmp(s_delivery_slots[i].gh_id, gh_id) == 0) {
            if (!occurrence_id || !occurrence_id[0] ||
                s_delivery_slots[i].occurrence_id[0] == '\0' ||
                strcmp(s_delivery_slots[i].occurrence_id, occurrence_id) == 0) {
                memset(&s_delivery_slots[i], 0, sizeof(delivery_slot_t));
                json_to_persist = serialize_ready_slots_if_changed_locked();
                break;
            }
        }
    }
    if (s_mutex) xSemaphoreGive(s_mutex);
    persist_ready_slots_outside_lock(json_to_persist);
    return ESP_OK;
}

esp_err_t fertigation_mgr_link_delivery_slot(const char *gh_id, const char *occurrence_id, const char *schedule_id) {
    if (!gh_id || !gh_id[0]) return ESP_ERR_INVALID_ARG;
    esp_err_t err = ESP_ERR_NOT_FOUND;
    char *json_to_persist = NULL;
    if (s_mutex) xSemaphoreTake(s_mutex, portMAX_DELAY);
    for (size_t i = 0; i < FERT_MAX_DELIVERY_SLOTS; i++) {
        if (s_delivery_slots[i].occupied &&
            strcasecmp(s_delivery_slots[i].gh_id, gh_id) == 0 &&
            s_delivery_slots[i].state == DELIVERY_SLOT_READY_TO_SEND) {
            if (occurrence_id && occurrence_id[0]) {
                safe_copy(s_delivery_slots[i].occurrence_id,
                          sizeof(s_delivery_slots[i].occurrence_id), occurrence_id);
            }
            if (schedule_id && schedule_id[0]) {
                safe_copy(s_delivery_slots[i].schedule_id,
                          sizeof(s_delivery_slots[i].schedule_id), schedule_id);
            }
            json_to_persist = serialize_ready_slots_if_changed_locked();
            err = ESP_OK;
            break;
        }
    }
    if (s_mutex) xSemaphoreGive(s_mutex);
    persist_ready_slots_outside_lock(json_to_persist);
    return err;
}

size_t fertigation_mgr_get_active_delivery_count(void) {
    size_t count = 0;
    if (s_mutex) xSemaphoreTake(s_mutex, portMAX_DELAY);
    for (size_t i = 0; i < FERT_MAX_DELIVERY_SLOTS; i++) {
        if (s_delivery_slots[i].occupied &&
            s_delivery_slots[i].state == DELIVERY_SLOT_DISTRIBUTING) {
            count++;
        }
    }
    if (s_mutex) xSemaphoreGive(s_mutex);
    return count;
}

esp_err_t fertigation_mgr_get_delivery_slots(delivery_slot_t *out_slots, size_t max_count, size_t *out_count) {
    if (!out_count) return ESP_ERR_INVALID_ARG;
    *out_count = 0;
    if (!out_slots || max_count == 0) return ESP_OK;
    if (s_mutex) xSemaphoreTake(s_mutex, portMAX_DELAY);
    for (size_t i = 0; i < FERT_MAX_DELIVERY_SLOTS && *out_count < max_count; i++) {
        if (s_delivery_slots[i].occupied) {
            out_slots[(*out_count)++] = s_delivery_slots[i];
        }
    }
    if (s_mutex) xSemaphoreGive(s_mutex);
    return ESP_OK;
}

bool fertigation_mgr_get_slot_for_gh(const char *gh_id, delivery_slot_t *out_slot) {
    if (!gh_id || !out_slot) return false;
    bool found = false;
    if (s_mutex) xSemaphoreTake(s_mutex, portMAX_DELAY);
    for (size_t i = 0; i < FERT_MAX_DELIVERY_SLOTS; i++) {
        if (s_delivery_slots[i].occupied && strcasecmp(s_delivery_slots[i].gh_id, gh_id) == 0) {
            *out_slot = s_delivery_slots[i];
            found = true;
            break;
        }
    }
    if (s_mutex) xSemaphoreGive(s_mutex);
    return found;
}

esp_err_t fertigation_mgr_start_agitation(const char *gh_id, const char *occurrence_id) {
    (void)gh_id;
    (void)occurrence_id;
    return ESP_OK;
}

bool fertigation_mgr_is_agitation_active(const char *gh_id, const char *occurrence_id) {
    (void)occurrence_id;
    return transfer_mgr_is_gh_running(gh_id);
}

esp_err_t fertigation_mgr_stop_agitation(const char *gh_id, const char *occurrence_id) {
    (void)gh_id;
    (void)occurrence_id;
    return ESP_OK;
}
