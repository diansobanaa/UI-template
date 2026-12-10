#include "services/scheduler.h"
#include "cJSON.h"
#include "config/system_config.h"
#include "esp_attr.h"
#include "esp_log.h"
#include "esp_spiffs.h"
#include "esp_heap_caps.h"
#include "esp_task_wdt.h"
#include "esp_timer.h"
#include "freertos/FreeRTOS.h"
#include "freertos/semphr.h"
#include "freertos/task.h"
#include "hal/actuator_hal.h"
#include "hal/hardware_registry.h"
#include "hal/sensor_hal.h"
#include "hal/pcf8574.h"
#include "nvs.h"
#include "nvs_flash.h"
#include "services/alarm_mgr.h"
#include "services/calibration_mgr.h"
#include "services/command_mgr.h"
#include "services/event_mgr.h"
#include "services/fertigation_mgr.h"
#include "services/protocol_mixing.h"
#include "services/safety_monitor.h"
#include "services/topology_capability.h"
#include "services/transfer_mgr.h"
#include "services/well_pump_mgr.h"
#include "storage/storage_mgr.h"
#include "utils/psram_task.h"
#include <fcntl.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>
#include <sys/time.h>
#include <time.h>
#include <unistd.h>


#include "config/pin_config.h"
#include "driver/gpio.h"


static const char *TAG = "SCHEDULER";

static volatile bool s_mixing_running = false;
static TaskHandle_t s_mixing_task_handle = NULL;
static int64_t s_mixing_start_time_us = 0;
static time_t s_mixing_start_epoch = 0;
static mixing_result_t s_active_mixing_live_res = {0};
static mixing_protocol_config_t s_active_mixing_cfg = {0};
static volatile bool s_scheduled_mixing_abort_requested = false;
static volatile bool s_scheduled_mixing_pause_requested = false;

#define SCHEDULER_MIXING_WORKER_STACK_SIZE 14336
#define MAX_COMPILED_SCHEDULES 32
#define MAX_RUNTIME_COMPONENTS 16
#define MAX_RUNTIME_RESOURCES 16
#define MAX_COMPILED_JSON 12288
#define NVS_NAMESPACE "agrotech"
#define NVS_KEY_COMPILED "compiled_sched"
#define NVS_KEY_MARKERS "sched_marks"
#define SPIFFS_SCHEDULE_INTENTS_FILE "/spiffs/sched_intents.json"
#define SPIFFS_SCHEDULE_MARKERS_FILE "/spiffs/sched_markers.bin"
#define SPIFFS_SCHEDULE_MARKERS_TMP_FILE "/spiffs/sched_markers.bin.tmp"
#define MARKER_PERSIST_CHUNK_BYTES 512U
#define SCHEDULER_TICK_MS 1000U
#define CLOCK_VALID_YEAR 120

typedef enum {
  MARKER_EMPTY = 0,
  MARKER_PENDING,
  MARKER_RUNNING,
  MARKER_COMPLETE,
  MARKER_SKIPPED,
  MARKER_RECOVERY_HOLD,
  MARKER_MISSED /* P2.3-final: missed, menunggu keputusan operator */
} marker_state_t;

typedef struct {
  uint8_t valid;
  uint8_t state;
  uint16_t reserved;
  char compiled_id[72];
  uint32_t configuration_version;
  int64_t last_occurrence_timestamp;
  int64_t last_execution_timestamp;
  int64_t pending_occurrence_timestamp;
  char command_id[40];
} scheduler_marker_t;

typedef struct {
  char resource_id[40];
  bool shared;
} resource_claim_t;

typedef struct {
  bool valid;
  char resource_id[40];
  char exclusive_owner[72];
  uint16_t shared_count;
} scheduler_resource_lock_t;

typedef struct {
  bool valid;
  uint32_t configuration_version;
  char compiled_id[72];
  char schedule_id[40];
  char schedule_name[64];
  char owner_id[40];
  char complex_id[40];
  char gh_id[40];
  char action[24];
  uint32_t priority;
  time_t start_timestamp;
  time_t end_timestamp;
  schedule_type_t type;
  uint8_t hour;
  uint8_t minute;
  uint8_t days_of_week;
  uint32_t interval_min;
  bool has_end_time;
  uint8_t end_hour;
  uint8_t end_minute;
  int64_t once_timestamp;
  int32_t duration_sec;
  int32_t raw_water_ml;
  int32_t dosing_a_ml;
  int32_t dosing_b_ml;
  bool is_ppm_mode;
  uint32_t target_ppm;
  uint8_t threshold_percent;
  uint32_t post_mix_duration_sec;
  char timezone[64];
  char missed_policy[8];
  uint32_t recovery_window_sec;
  bool fallback_enabled;
  char fallback_schedule_id[40];
  char fertigation_payload_json[6144];
  char component_ids[MAX_RUNTIME_COMPONENTS][40];
  size_t component_count;
  resource_claim_t resources[MAX_RUNTIME_RESOURCES];
  size_t resource_count;
  bool running;
  bool pending;
  int64_t pending_occurrence_timestamp;
  int64_t last_occurrence_timestamp;
  int64_t last_execution_timestamp;
  uint16_t mixing_lead_time_min;
  int64_t last_mixing_timestamp;
  int64_t last_fertigation_timestamp;
  char linked_schedule_id[48];
  char target_fertigation_time[16];
  marker_state_t marker_state;
  char current_command_id[40];
} runtime_schedule_t;

static EXT_RAM_BSS_ATTR runtime_schedule_t s_runtime[MAX_COMPILED_SCHEDULES];
static size_t s_runtime_count = 0;
static EXT_RAM_BSS_ATTR scheduler_marker_t s_markers[MAX_COMPILED_SCHEDULES];
static EXT_RAM_BSS_ATTR scheduler_marker_t
    s_staged_markers[MAX_COMPILED_SCHEDULES];
static scheduler_resource_lock_t s_resource_locks[MAX_RUNTIME_RESOURCES];
static SemaphoreHandle_t s_mutex = NULL;
static bool s_initialized = false;

// RC-1: Decouple NVS marker persistence from s_mutex critical section.
// s_marker_persist_pending dilindungi oleh portENTER_CRITICAL singkat; persist
// task memproses tulisan NVS di luar s_mutex (NVS write 100-500ms tidak boleh
// memblok HTTP handler / scheduler_evaluate_at berikutnya).
// BUILD-FIX: ESP-IDF 5.5.5 (FreeRTOS SMP) memerlukan spinlock argumen pada
// portENTER_CRITICAL/portEXIT_CRITICAL. taskENTER_CRITICAL() tanpa argumen
// tidak valid di ESP-IDF 5.x.
static volatile bool s_marker_persist_pending = false;
static portMUX_TYPE s_marker_spinlock = portMUX_INITIALIZER_UNLOCKED;
static TaskHandle_t s_marker_persist_task_handle = NULL;
#define MARKER_PERSIST_TASK_STACK 3072
#define MARKER_PERSIST_TASK_PRIO 2
#define MARKER_PERSIST_NOTIFY_BIT 0x01

#define MAX_TODAY_OCCURRENCES 32
#define MAX_DOSING_QUEUE 8

static EXT_RAM_BSS_ATTR today_occurrence_t
    s_today_occurrences[MAX_TODAY_OCCURRENCES];
static EXT_RAM_BSS_ATTR today_occurrence_t
    s_preserved_occurrences[MAX_TODAY_OCCURRENCES];
static size_t s_today_occurrence_count = 0;
static int s_today_yday = -1;
static int s_daily_trigger_completed_yday = -1;
static int s_daily_trigger_completed_year = -1;

static EXT_RAM_BSS_ATTR dosing_queue_entry_t s_dosing_queue[MAX_DOSING_QUEUE];
static size_t s_dosing_queue_count = 0;
static uint32_t s_next_queue_seq = 1;

static void materialize_today_schedule(time_t now);
static void try_enqueue_pending_preparations(time_t now);
static void rebuild_dosing_queue_on_boot(time_t now);
static void
reconcile_dosing_queue_on_config_change(uint32_t new_config_version);
static void purge_disabled_or_removed_schedules_from_queue_locked(void);
// RC-1: Forward declaration untuk marker_persist_task (definisi di bawah).
static void marker_persist_task(void *pvParameters);
static esp_err_t persist_markers_from_buffer(const scheduler_marker_t *buf);

static void copy_string(char *dst, size_t dst_size, const char *src) {
  if (!dst || dst_size == 0)
    return;
  dst[0] = '\0';
  if (!src)
    return;
  strncpy(dst, src, dst_size - 1);
  dst[dst_size - 1] = '\0';
}

static bool contains_case_insensitive(const char *haystack, const char *needle) {
  if (!haystack || !needle) return false;
  size_t hlen = strlen(haystack);
  size_t nlen = strlen(needle);
  if (nlen > hlen) return false;
  for (size_t i = 0; i <= hlen - nlen; i++) {
    if (strncasecmp(&haystack[i], needle, nlen) == 0) return true;
  }
  return false;
}

static uint32_t stable_hash(const char *text) {
  uint32_t h = 2166136261u;
  if (!text)
    return h;
  while (*text) {
    h ^= (uint8_t)*text++;
    h *= 16777619u;
  }
  return h;
}

static bool local_clock_valid(time_t now) {
  struct tm tm_now;
  if (!localtime_r(&now, &tm_now))
    return false;
  return tm_now.tm_year >= CLOCK_VALID_YEAR;
}

static void apply_timezone_from_active_config(void) {
  char *cfg_buf = calloc(1, 8192);
  if (!cfg_buf)
    return;
  size_t len = 0;
  if (storage_mgr_load_config(cfg_buf, 8192, &len) == ESP_OK && len > 0) {
    cJSON *cfg = cJSON_ParseWithLength(cfg_buf, len);
    if (cfg) {
      cJSON *tz = cJSON_GetObjectItem(cfg, "timezone");
      if (tz && cJSON_IsString(tz) && tz->valuestring[0]) {
        (void)setenv("TZ", tz->valuestring, 1);
        tzset();
      }
      cJSON_Delete(cfg);
    }
  }
  free(cfg_buf);
}

static const char *json_string(cJSON *obj, const char *key) {
  cJSON *item = obj ? cJSON_GetObjectItem(obj, key) : NULL;
  return item && cJSON_IsString(item) ? item->valuestring : NULL;
}

static int64_t json_i64(cJSON *obj, const char *key, int64_t fallback) {
  cJSON *item = obj ? cJSON_GetObjectItem(obj, key) : NULL;
  return item && cJSON_IsNumber(item) ? (int64_t)item->valuedouble : fallback;
}

static uint32_t json_u32(cJSON *obj, const char *key, uint32_t fallback) {
  int64_t v = json_i64(obj, key, (int64_t)fallback);
  return (v >= 0 && v <= UINT32_MAX) ? (uint32_t)v : fallback;
}

/* Compiled Schedule Format v1 timestamps are Unix epoch milliseconds.
 * ESP32 scheduler clock/time_t operates in Unix epoch seconds. Normalize at the
 * boundary so recurrence comparisons and duration calculations use one unit. */
static int64_t normalize_epoch_seconds(int64_t timestamp) {
  if (timestamp >= 100000000000LL)
    return timestamp / 1000;
  return timestamp;
}

static bool json_bool(cJSON *obj, const char *key, bool fallback) {
  cJSON *item = obj ? cJSON_GetObjectItem(obj, key) : NULL;
  return item ? cJSON_IsTrue(item) : fallback;
}

static bool resource_is_operational(const char *resource_id) {
  if (!resource_id || !resource_id[0])
    return false;
  const size_t count = hardware_registry_get_count();
  for (size_t i = 0; i < count; ++i) {
    hw_component_info_t info;
    if (hardware_registry_get_by_index(i, &info) == ESP_OK &&
        info.resource_id[0] && strcmp(info.resource_id, resource_id) == 0 &&
        (info.lifecycle_state == HW_LIFECYCLE_COMMISSIONED ||
         info.lifecycle_state == HW_LIFECYCLE_ENABLED)) {
      return true;
    }
  }
  return false;
}

/* command_mgr + fertigation_mgr parse_payload require {"executionPlan":{...}}
 */
static bool store_fertigation_plan(runtime_schedule_t *out, cJSON *plan) {
  char *s = plan ? cJSON_PrintUnformatted(plan) : NULL;
  if (!s)
    return false;
  int n = snprintf(out->fertigation_payload_json,
                   sizeof(out->fertigation_payload_json),
                   "{\"executionPlan\":%s}", s);
  free(s);
  if (n <= 0 || (size_t)n >= sizeof(out->fertigation_payload_json)) {
    out->fertigation_payload_json[0] = '\0';
    return false;
  }
  return true;
}

static void extract_schedule_recipe_params(cJSON *root, int32_t *out_water_ml,
                                           int32_t *out_da_ml, int32_t *out_db_ml,
                                           uint8_t *out_thresh,
                                           uint32_t *out_post_mix_sec) {
  if (!root) return;
  cJSON *prm = cJSON_GetObjectItem(root, "parameters");
  cJSON *ep = cJSON_GetObjectItem(root, "executionPlan");
  if (!ep && prm && cJSON_IsObject(prm)) {
    ep = cJSON_GetObjectItem(prm, "executionPlan");
  }

  /* 1. Target water volume in mL (0 if genuinely unconfigured; never invent 50000) */
  int32_t tw_ml = (int32_t)json_i64(root, "targetWaterMl", 0);
  if (tw_ml <= 0) {
    cJSON *tw_l = cJSON_GetObjectItem(root, "targetWaterL");
    if (!tw_l) tw_l = cJSON_GetObjectItem(root, "waterL");
    if (tw_l && cJSON_IsNumber(tw_l) && tw_l->valuedouble > 0) {
      tw_ml = (int32_t)(tw_l->valuedouble * 1000.0 + 0.5);
    }
  }
  if (tw_ml <= 0 && prm && cJSON_IsObject(prm)) {
    tw_ml = (int32_t)json_i64(prm, "targetWaterMl", 0);
    if (tw_ml <= 0) tw_ml = (int32_t)json_i64(prm, "rawWaterVolumeMl", 0);
    if (tw_ml <= 0) {
      cJSON *tw_l = cJSON_GetObjectItem(prm, "targetWaterL");
      if (!tw_l) tw_l = cJSON_GetObjectItem(prm, "waterL");
      if (tw_l && cJSON_IsNumber(tw_l) && tw_l->valuedouble > 0) {
        tw_ml = (int32_t)(tw_l->valuedouble * 1000.0 + 0.5);
      }
    }
  }
  if (tw_ml <= 0 && ep && cJSON_IsObject(ep)) {
    tw_ml = (int32_t)json_i64(ep, "targetWaterMl", 0);
    if (tw_ml <= 0) {
      cJSON *tw_l = cJSON_GetObjectItem(ep, "targetWaterL");
      if (tw_l && cJSON_IsNumber(tw_l) && tw_l->valuedouble > 0) {
        tw_ml = (int32_t)(tw_l->valuedouble * 1000.0 + 0.5);
      }
    }
    if (tw_ml <= 0) {
      cJSON *rw = cJSON_GetObjectItem(ep, "rawWater");
      if (rw && cJSON_IsObject(rw)) {
        tw_ml = (int32_t)json_i64(rw, "targetMl", 0);
        if (tw_ml <= 0) tw_ml = (int32_t)json_i64(rw, "targetWaterMl", 0);
      }
    }
    if (tw_ml <= 0) {
      cJSON *dlv = cJSON_GetObjectItem(ep, "delivery");
      if (dlv && cJSON_IsObject(dlv)) {
        tw_ml = (int32_t)json_i64(dlv, "targetVolumeMl", 0);
      }
    }
  }
  if (out_water_ml && tw_ml > 0) *out_water_ml = tw_ml;

  /* 2. Dosing A & B in mL */
  int32_t da = (int32_t)json_i64(root, "dosingAml", 0);
  int32_t db = (int32_t)json_i64(root, "dosingBml", 0);
  if (da <= 0 && prm && cJSON_IsObject(prm)) da = (int32_t)json_i64(prm, "dosingAml", 0);
  if (db <= 0 && prm && cJSON_IsObject(prm)) db = (int32_t)json_i64(prm, "dosingBml", 0);
  if (da <= 0 && ep && cJSON_IsObject(ep)) da = (int32_t)json_i64(ep, "dosingAml", 0);
  if (db <= 0 && ep && cJSON_IsObject(ep)) db = (int32_t)json_i64(ep, "dosingBml", 0);

  cJSON *ch_arr = cJSON_GetObjectItem(root, "dosingChannels");
  if (!ch_arr && prm && cJSON_IsObject(prm)) ch_arr = cJSON_GetObjectItem(prm, "dosingChannels");
  if (!ch_arr && ep && cJSON_IsObject(ep)) ch_arr = cJSON_GetObjectItem(ep, "dosingChannels");
  if (ch_arr && cJSON_IsArray(ch_arr)) {
    int n_ch = cJSON_GetArraySize(ch_arr);
    for (int c = 0; c < n_ch; c++) {
      cJSON *ch = cJSON_GetArrayItem(ch_arr, c);
      if (!ch || !cJSON_IsObject(ch)) continue;
      int32_t v = (int32_t)json_i64(ch, "requestedMl", 0);
      if (v <= 0) v = (int32_t)json_i64(ch, "targetVolumeMl", 0);
      if (v <= 0) continue;
      const char *cid = json_string(ch, "componentId");
      if (cid && (contains_case_insensitive(cid, "dosing_a") || strcasecmp(cid, "dosingA") == 0)) {
        if (da <= 0) da = v;
      } else if (cid && (contains_case_insensitive(cid, "dosing_b") || strcasecmp(cid, "dosingB") == 0)) {
        if (db <= 0) db = v;
      } else if (c == 0 && da <= 0) {
        da = v;
      } else if (c == 1 && db <= 0) {
        db = v;
      }
    }
  }
  if (out_da_ml && da > 0) *out_da_ml = da;
  if (out_db_ml && db > 0) *out_db_ml = db;

  /* 3. Threshold % */
  int64_t thr = json_i64(root, "thresholdPercent", -1);
  if (thr < 0) thr = json_i64(root, "rawWaterStartThresholdPercent", -1);
  if (thr < 0 && prm && cJSON_IsObject(prm)) thr = json_i64(prm, "thresholdPercent", -1);
  if (thr < 0 && ep && cJSON_IsObject(ep)) {
    thr = json_i64(ep, "thresholdPercent", -1);
    if (thr < 0) thr = json_i64(ep, "rawWaterStartThresholdPercent", -1);
    if (thr < 0) {
      cJSON *rw = cJSON_GetObjectItem(ep, "rawWater");
      if (rw && cJSON_IsObject(rw)) thr = json_i64(rw, "thresholdPercent", -1);
    }
  }
  if (out_thresh) {
    *out_thresh = (thr >= 0 && thr <= 100) ? (uint8_t)thr : 20;
  }

  /* 4. Post-mix agitation duration (s) */
  int64_t pm = json_i64(root, "postMixDurationSec", 0);
  if (pm <= 0) pm = json_i64(root, "mixingDurationSec", 0);
  if (pm <= 0 && prm && cJSON_IsObject(prm)) pm = json_i64(prm, "postMixDurationSec", 0);
  if (pm <= 0 && ep && cJSON_IsObject(ep)) {
    pm = json_i64(ep, "postMixDurationSec", 0);
    if (pm <= 0) pm = json_i64(ep, "mixingDurationSec", 0);
  }
  if (out_post_mix_sec) {
    *out_post_mix_sec = pm > 0 ? (uint32_t)pm : 60;
  }
}

static void extract_schedule_ppm_params(cJSON *root, bool *out_is_ppm_mode,
                                        uint32_t *out_target_ppm) {
  if (!root) return;
  cJSON *prm = cJSON_GetObjectItem(root, "parameters");
  cJSON *ep = cJSON_GetObjectItem(root, "executionPlan");
  if (!ep && prm && cJSON_IsObject(prm)) {
    ep = cJSON_GetObjectItem(prm, "executionPlan");
  }

  const char *mode = json_string(root, "targetMode");
  if ((!mode || !mode[0]) && prm && cJSON_IsObject(prm)) mode = json_string(prm, "targetMode");
  if ((!mode || !mode[0]) && ep && cJSON_IsObject(ep)) mode = json_string(ep, "targetMode");

  int64_t t_ppm = json_i64(root, "targetPpm", 0);
  if (t_ppm <= 0 && prm && cJSON_IsObject(prm)) t_ppm = json_i64(prm, "targetPpm", 0);
  if (t_ppm <= 0 && ep && cJSON_IsObject(ep)) t_ppm = json_i64(ep, "targetPpm", 0);

  if (out_is_ppm_mode) {
    if (mode && strcasecmp(mode, "ppm") == 0) {
      *out_is_ppm_mode = true;
    }
  }
  if (out_target_ppm && t_ppm > 0) {
    *out_target_ppm = (uint32_t)t_ppm;
  }
}

static bool apply_ppm_resolution_to_mixing_cfg(mixing_protocol_config_t *cfg,
                                               bool is_ppm_mode,
                                               uint32_t target_ppm,
                                               const char *schedule_id) {
  if (!cfg || !is_ppm_mode) return true;
  uint32_t da_ml = 0, db_ml = 0;
  char err_code[40] = {0};
  esp_err_t err = calibration_mgr_resolve_ppm_dosing_ml(
      target_ppm, cfg->raw_water_target_ml, &da_ml, &db_ml,
      err_code, sizeof(err_code));
  if (err != ESP_OK) {
    char msg[160];
    snprintf(msg, sizeof(msg),
             "PPM Mode blocked for schedule '%s' (target=%u ppm, water=%lu mL): %s",
             schedule_id ? schedule_id : "unknown",
             (unsigned)target_ppm,
             (unsigned long)cfg->raw_water_target_ml,
             err_code[0] ? err_code : "PPM_RESOLUTION_FAILED");
    ESP_LOGE(TAG, "%s", msg);
    (void)event_mgr_log_context(LOG_LEVEL_ERROR, "FERTIGATION",
                                err_code[0] ? err_code : "PPM_RESOLUTION_FAILED",
                                msg, cfg->complex_id, cfg->gh_id, "nutrient_ppm",
                                cfg->batch_id, 0);
    return false;
  }

  /* Apply 1:1 AB Mix resolved volumes to Dosing A and Dosing B channels */
  if (cfg->channel_count < 2) {
    cfg->channel_count = 2;
  }
  if (!cfg->channels[0].component_id[0]) {
    strncpy(cfg->channels[0].component_id, "pump_dosing_a",
            sizeof(cfg->channels[0].component_id) - 1);
  }
  if (!cfg->channels[1].component_id[0]) {
    strncpy(cfg->channels[1].component_id, "pump_dosing_b",
            sizeof(cfg->channels[1].component_id) - 1);
  }
  cfg->channels[0].target_volume_ml = da_ml;
  cfg->channels[1].target_volume_ml = db_ml;

  nutrient_ppm_calibration_t cal;
  if (calibration_mgr_get_nutrient_ppm(&cal) == ESP_OK) {
    ESP_LOGI(TAG,
             "PPM Mode resolved dynamically for '%s': target=%u ppm, raw=%.0f ppm, k=%.1f, water=%lu mL -> A=%u mL, B=%u mL",
             schedule_id ? schedule_id : "unknown",
             (unsigned)target_ppm, cal.raw_water_ppm, cal.ppm_yield_factor,
             (unsigned long)cfg->raw_water_target_ml,
             (unsigned)da_ml, (unsigned)db_ml);
  }
  return true;
}

static bool parse_runtime_schedule(cJSON *item, runtime_schedule_t *out) {
  if (!item || !out || !cJSON_IsObject(item))
    return false;
  memset(out, 0, sizeof(*out));

  const char *status = json_string(item, "status");
  const char *activation = json_string(item, "activationState");
  const char *compiled_id = json_string(item, "compiledId");
  const char *schedule_id = json_string(item, "scheduleId");
  const char *complex_id = json_string(item, "complexId");
  const char *action = json_string(item, "action");
  const char *owner_id = json_string(item, "ownerId");
  if (!status || strcmp(status, "ACTIVE") != 0 || !activation ||
      strcmp(activation, "ACTIVE") != 0 || !compiled_id || !compiled_id[0] ||
      !schedule_id || !schedule_id[0] || !complex_id || !complex_id[0] ||
      !action || !action[0])
    return false;

  const system_storage_state_t *storage = storage_mgr_get_state();
  if (!storage || strcmp(complex_id, storage->complex_id) != 0)
    return false;

  copy_string(out->compiled_id, sizeof(out->compiled_id), compiled_id);
  copy_string(out->schedule_id, sizeof(out->schedule_id), schedule_id);
  const char *s_name = json_string(item, "name");
  if (!s_name) s_name = json_string(item, "scheduleName");
  if (!s_name) s_name = json_string(item, "title");
  copy_string(out->schedule_name, sizeof(out->schedule_name), s_name ? s_name : schedule_id);
  copy_string(out->owner_id, sizeof(out->owner_id),
              owner_id ? owner_id : schedule_id);
  copy_string(out->complex_id, sizeof(out->complex_id), complex_id);
  copy_string(out->gh_id, sizeof(out->gh_id), json_string(item, "ghId"));
  copy_string(out->action, sizeof(out->action), action);
  copy_string(out->missed_policy, sizeof(out->missed_policy),
              json_string(item, "missedRunPolicy")
                  ? json_string(item, "missedRunPolicy")
                  : "SKIP");
  out->recovery_window_sec = json_u32(item, "recoveryWindowSec", 7200);
  if (out->recovery_window_sec == 0)
    out->recovery_window_sec = 7200;
  copy_string(out->timezone, sizeof(out->timezone),
              json_string(item, "timezone"));
  out->priority = json_u32(item, "priority", 100);
  const int64_t raw_start_timestamp = json_i64(item, "startTimestamp", 0);
  const int64_t raw_end_timestamp = json_i64(item, "endTimestamp", 0);
  const int64_t normalized_start = normalize_epoch_seconds(raw_start_timestamp);
  const int64_t normalized_end = normalize_epoch_seconds(raw_end_timestamp);
  out->start_timestamp = (time_t)normalized_start;
  out->end_timestamp = (time_t)normalized_end;
  const int64_t duration_seconds = normalized_end - normalized_start;
  out->duration_sec = duration_seconds > 0 && duration_seconds <= INT32_MAX
                          ? (int32_t)duration_seconds
                          : 60;
  out->fallback_enabled = false;
  cJSON *fallback = cJSON_GetObjectItem(item, "fallback");
  if (fallback && cJSON_IsObject(fallback)) {
    out->fallback_enabled = json_bool(fallback, "enabled", false);
    copy_string(out->fallback_schedule_id, sizeof(out->fallback_schedule_id),
                json_string(fallback, "scheduleId"));
  }

  cJSON *trigger = cJSON_GetObjectItem(item, "trigger");
  if (!trigger || !cJSON_IsObject(trigger)) {
    trigger = cJSON_GetObjectItem(item, "recurrence");
  }
  const char *trigger_type = json_string(trigger, "type");
  if (!trigger_type)
    return false;
  if (strcmp(trigger_type, "DAILY") == 0) {
    out->type = SCHED_TYPE_DAILY;
    out->hour = (uint8_t)json_u32(trigger, "hour", 0);
    out->minute = (uint8_t)json_u32(trigger, "minute", 0);
    out->days_of_week = (uint8_t)json_u32(trigger, "daysOfWeek", 0);
    if (out->hour > 23 || out->minute > 59 || out->days_of_week == 0 ||
        out->days_of_week > 127)
      return false;
  } else if (strcmp(trigger_type, "INTERVAL") == 0) {
    out->type = SCHED_TYPE_INTERVAL;
    out->interval_min = json_u32(trigger, "intervalMin", 0);
    if (out->interval_min == 0)
      return false;
    const char *st = json_string(trigger, "startTime");
    if (st && strchr(st, ':')) {
      unsigned int sh = 0, sm = 0;
      if (sscanf(st, "%u:%u", &sh, &sm) == 2) {
        out->hour = (uint8_t)(sh % 24);
        out->minute = (uint8_t)(sm % 60);
      }
    }
    const char *et = json_string(trigger, "endTime");
    if (!et) et = json_string(trigger, "end_time");
    if (et && strchr(et, ':')) {
      unsigned int eh = 0, em = 0;
      if (sscanf(et, "%u:%u", &eh, &em) == 2) {
        out->has_end_time = true;
        out->end_hour = (uint8_t)(eh % 24);
        out->end_minute = (uint8_t)(em % 60);
      }
    }
  } else if (strcmp(trigger_type, "ONCE") == 0) {
    out->type = SCHED_TYPE_ONCE;
    out->once_timestamp =
        normalize_epoch_seconds(json_i64(item, "startTimestamp", 0));
    if (out->once_timestamp <= 0)
      return false;
  } else {
    return false;
  }

  if (strcmp(action, "FERTIGATION") == 0 || strcmp(action, "MIXING") == 0) {
    cJSON *ep = cJSON_GetObjectItem(item, "executionPlan");
    if (!ep && cJSON_IsObject(cJSON_GetObjectItem(item, "parameters"))) {
      ep = cJSON_GetObjectItem(cJSON_GetObjectItem(item, "parameters"),
                               "executionPlan");
    }
    if (ep && (out->schedule_name[0] == '\0' || strcmp(out->schedule_name, schedule_id) == 0)) {
      const char *ep_name = json_string(ep, "name");
      if (ep_name && ep_name[0]) {
        copy_string(out->schedule_name, sizeof(out->schedule_name), ep_name);
      }
    }
    if (!ep || !cJSON_IsObject(ep))
      return false;
    if (!store_fertigation_plan(out, ep))
      return false;
  }

  cJSON *params = cJSON_GetObjectItem(item, "parameters");
  if (params && cJSON_IsObject(params)) {
    out->duration_sec =
        (int32_t)json_i64(params, "durationSec", out->duration_sec);
    out->raw_water_ml = (int32_t)json_i64(params, "rawWaterVolumeMl", 0);
    if (strcmp(action, "FERTIGATION") != 0 && strcmp(action, "MIXING") != 0 &&
        out->duration_sec <= 0)
      out->duration_sec = 60;
  }
  extract_schedule_recipe_params(item, &out->raw_water_ml, &out->dosing_a_ml,
                                 &out->dosing_b_ml, &out->threshold_percent,
                                 &out->post_mix_duration_sec);
  extract_schedule_ppm_params(item, &out->is_ppm_mode, &out->target_ppm);

  const char *lsid = json_string(item, "linkedScheduleId");
  if (!lsid && params && cJSON_IsObject(params)) {
    lsid = json_string(params, "linkedScheduleId");
  }
  if (lsid && lsid[0]) {
    copy_string(out->linked_schedule_id, sizeof(out->linked_schedule_id), lsid);
  }
  const char *tft = json_string(item, "targetFertigationTime");
  if (!tft && params && cJSON_IsObject(params)) {
    tft = json_string(params, "targetFertigationTime");
  }
  if (tft && tft[0]) {
    copy_string(out->target_fertigation_time, sizeof(out->target_fertigation_time), tft);
  }

  cJSON *components = cJSON_GetObjectItem(item, "componentIds");
  if (components && cJSON_IsArray(components)) {
    cJSON *value = NULL;
    cJSON_ArrayForEach(value, components) {
      if (out->component_count >= MAX_RUNTIME_COMPONENTS ||
          !cJSON_IsString(value) || !value->valuestring[0])
        return false;
      copy_string(out->component_ids[out->component_count++],
                  sizeof(out->component_ids[0]), value->valuestring);
      if (!hardware_registry_is_operational(value->valuestring))
        return false;
    }
  }

  bool has_lighting_component = false;
  for (size_t c = 0; c < out->component_count; ++c) {
    if (strcasecmp(out->component_ids[c], "gh_lighting") == 0 ||
        strcasecmp(out->component_ids[c], "lighting") == 0 ||
        strcasecmp(out->component_ids[c], "gh_light") == 0) {
      has_lighting_component = true;
      break;
    }
  }
  if (strcasecmp(action, "LIGHTING_ON") == 0 ||
      strcasecmp(action, "LIGHT_ON") == 0 ||
      (has_lighting_component && (strcasecmp(action, "LIGHTING_OFF") != 0 &&
                                  strcasecmp(action, "LIGHT_OFF") != 0))) {
    ESP_LOGE(TAG, "Scheduled lighting ON is strictly forbidden (action=%s)",
             action);
    return false;
  }

  if ((strcasecmp(action, "LIGHTING_OFF") == 0 ||
       strcasecmp(action, "LIGHT_OFF") == 0) &&
      out->component_count == 0) {
    copy_string(out->component_ids[0], sizeof(out->component_ids[0]),
                "gh_lighting");
    out->component_count = 1;
  }

  cJSON *resources = cJSON_GetObjectItem(item, "resourceLocks");
  if (!resources)
    resources = cJSON_GetObjectItem(item, "resourceClaims");
  if (resources && cJSON_IsArray(resources)) {
    cJSON *claim = NULL;
    cJSON_ArrayForEach(claim, resources) {
      if (out->resource_count >= MAX_RUNTIME_RESOURCES ||
          !cJSON_IsObject(claim))
        return false;
      const char *rid = json_string(claim, "resourceId");
      if (!rid || !rid[0])
        return false;
      if (!resource_is_operational(rid))
        return false;
      for (size_t existing = 0; existing < out->resource_count; ++existing) {
        if (strcmp(out->resources[existing].resource_id, rid) == 0)
          return false;
      }
      copy_string(out->resources[out->resource_count].resource_id,
                  sizeof(out->resources[0].resource_id), rid);
      const char *lock_type = json_string(claim, "lockType");
      out->resources[out->resource_count].shared =
          lock_type && strcmp(lock_type, "SHARED") == 0;
      out->resource_count++;
    }
  } else {
    cJSON *ids = cJSON_GetObjectItem(item, "resourceIds");
    if (ids && cJSON_IsArray(ids)) {
      cJSON *rid = NULL;
      cJSON_ArrayForEach(rid, ids) {
        if (out->resource_count >= MAX_RUNTIME_RESOURCES ||
            !cJSON_IsString(rid) || !rid->valuestring[0])
          return false;
        if (!resource_is_operational(rid->valuestring))
          return false;
        for (size_t existing = 0; existing < out->resource_count; ++existing) {
          if (strcmp(out->resources[existing].resource_id, rid->valuestring) ==
              0)
            return false;
        }
        copy_string(out->resources[out->resource_count].resource_id,
                    sizeof(out->resources[0].resource_id), rid->valuestring);
        out->resources[out->resource_count].shared = false;
        out->resource_count++;
      }
    }
  }

  if ((strcasecmp(action, "LIGHTING_OFF") == 0 ||
       strcasecmp(action, "LIGHT_OFF") == 0) &&
      out->resource_count == 0 && (!resources || !cJSON_IsArray(resources))) {
    copy_string(out->resources[0].resource_id,
                sizeof(out->resources[0].resource_id), "LIGHTING_RELAY_CH3");
    out->resources[0].shared = false;
    out->resource_count = 1;
  }

  out->valid = true;
  return true;
}

static void extract_base_schedule_id(const char *compiled_id, char *out, size_t out_sz) {
  if (!out || out_sz == 0) return;
  out[0] = '\0';
  if (!compiled_id || !compiled_id[0]) return;
  const char *src = compiled_id;
  if (strncmp(src, "int-", 4) == 0) {
    src += 4;
  }
  const char *colon = strchr(src, ':');
  if (colon) {
    size_t len = (size_t)(colon - src);
    if (len >= out_sz) len = out_sz - 1;
    memcpy(out, src, len);
    out[len] = '\0';
  } else {
    copy_string(out, out_sz, src);
  }
}

static bool markers_match_schedule(const char *id1, const char *id2) {
  if (!id1 || !id2) return false;
  if (strcmp(id1, id2) == 0) return true;
  char b1[48] = {0}, b2[48] = {0};
  extract_base_schedule_id(id1, b1, sizeof(b1));
  extract_base_schedule_id(id2, b2, sizeof(b2));
  return (b1[0] && b2[0] && strcmp(b1, b2) == 0);
}

static int find_marker(const char *compiled_id) {
  if (!compiled_id || !compiled_id[0])
    return -1;
  /* 1. Exact match */
  for (size_t i = 0; i < MAX_COMPILED_SCHEDULES; ++i) {
    if (s_markers[i].valid &&
        strcmp(s_markers[i].compiled_id, compiled_id) == 0)
      return (int)i;
  }
  /* 2. Base schedule ID fallback (int- vs :v... vs bare scheduleId) */
  char target_base[48] = {0};
  extract_base_schedule_id(compiled_id, target_base, sizeof(target_base));
  if (target_base[0]) {
    for (size_t i = 0; i < MAX_COMPILED_SCHEDULES; ++i) {
      if (!s_markers[i].valid) continue;
      char cand_base[48] = {0};
      extract_base_schedule_id(s_markers[i].compiled_id, cand_base, sizeof(cand_base));
      if (cand_base[0] && strcmp(cand_base, target_base) == 0)
        return (int)i;
    }
  }
  return -1;
}

static int find_free_marker(void) {
  for (size_t i = 0; i < MAX_COMPILED_SCHEDULES; ++i) {
    if (!s_markers[i].valid)
      return (int)i;
  }
  return -1;
}

static void hydrate_runtime_markers(void) {
  for (size_t i = 0; i < s_runtime_count; ++i) {
    int idx = find_marker(s_runtime[i].compiled_id);
    if (idx < 0) {
      s_runtime[i].marker_state = MARKER_EMPTY;
      continue;
    }
    s_runtime[i].marker_state = (marker_state_t)s_markers[idx].state;
    s_runtime[i].last_occurrence_timestamp =
        s_markers[idx].last_occurrence_timestamp;
    s_runtime[i].last_execution_timestamp =
        s_markers[idx].last_execution_timestamp;
    s_runtime[i].pending_occurrence_timestamp =
        s_markers[idx].pending_occurrence_timestamp;
    copy_string(s_runtime[i].current_command_id,
                sizeof(s_runtime[i].current_command_id),
                s_markers[idx].command_id);
    s_runtime[i].pending = s_runtime[i].pending_occurrence_timestamp > 0 &&
                           s_runtime[i].marker_state == MARKER_PENDING;
    if (s_markers[idx].state == MARKER_COMPLETE) {
      s_runtime[i].last_mixing_timestamp = s_markers[idx].last_occurrence_timestamp;
      if (strcmp(s_runtime[i].action, "FERTIGATION") == 0) {
        s_runtime[i].last_fertigation_timestamp = s_markers[idx].last_occurrence_timestamp;
      }
    }
    if (s_runtime[i].marker_state == MARKER_RUNNING) {
      if (strcmp(s_runtime[i].action, "WATER_PUMP") == 0 ||
          strcmp(s_runtime[i].action, "FAN_TOGGLE") == 0 ||
          (s_runtime[i].component_count > 0 &&
           (strcmp(s_runtime[i].component_ids[0], "pump_well") == 0 ||
            strcasestr(s_runtime[i].component_ids[0], "fan") != NULL ||
            strcasestr(s_runtime[i].component_ids[0], "blower") != NULL))) {
        /* Well Pump and Fan/Blower are schedule-window driven; lazy_start
         * reconciles them. */
        s_runtime[i].marker_state = MARKER_EMPTY;
      } else {
        /* The command manager cache is RAM-only. After reboot we deliberately
         * do not replay an unknown in-flight physical command because that
         * could duplicate a real operation. The occurrence is considered
         * consumed and placed in a recovery hold until M14 reconciliation. */
        s_runtime[i].marker_state = MARKER_RECOVERY_HOLD;
      }
      s_runtime[i].running = false;
      s_runtime[i].pending = false;
    }
  }
}

// RC-1 & RC-NVS-BLOAT: Tulis snapshot marker ke SPIFFS (primary) dan scrub dari
// NVS agar partisi NVS 24KB tidak kehabisan halaman (0x1105).
static esp_err_t persist_markers_from_buffer(const scheduler_marker_t *buf) {
  if (!buf)
    return ESP_ERR_INVALID_ARG;

  /* Primary storage: SPIFFS (9MB) to avoid exhausting 24KB NVS */
  int fd = open(SPIFFS_SCHEDULE_MARKERS_TMP_FILE, O_WRONLY | O_CREAT | O_TRUNC,
                0644);
  if (fd >= 0) {
    size_t to_write = sizeof(scheduler_marker_t) * MAX_COMPILED_SCHEDULES;
    const uint8_t *data = (const uint8_t *)buf;
    size_t offset = 0;
    bool write_ok = true;
    while (offset < to_write) {
      size_t chunk = to_write - offset;
      if (chunk > MARKER_PERSIST_CHUNK_BYTES)
        chunk = MARKER_PERSIST_CHUNK_BYTES;
      ssize_t written = write(fd, data + offset, chunk);
      if (written <= 0) {
        write_ok = false;
        break;
      }
      offset += (size_t)written;
      /*
       * Each individual SPIFFS write is bounded. Feeding only between complete
       * VFS writes preserves the watchdog while avoiding interruption inside a
       * filesystem operation.
       */
      esp_task_wdt_reset();
    }
    if (write_ok && fsync(fd) != 0)
      write_ok = false;
    esp_task_wdt_reset();
    bool close_ok = close(fd) == 0;
    if (!close_ok)
      write_ok = false;
    esp_task_wdt_reset();
    if (write_ok && offset == to_write) {
      (void)unlink(SPIFFS_SCHEDULE_MARKERS_FILE);
      esp_task_wdt_reset();
      if (rename(SPIFFS_SCHEDULE_MARKERS_TMP_FILE,
                 SPIFFS_SCHEDULE_MARKERS_FILE) != 0) {
        /* Fallback direct rewrite to primary file */
        int pfd = open(SPIFFS_SCHEDULE_MARKERS_FILE,
                       O_WRONLY | O_CREAT | O_TRUNC, 0644);
        if (pfd >= 0) {
          (void)write(pfd, data, to_write);
          (void)fsync(pfd);
          (void)close(pfd);
        }
      }
      esp_task_wdt_reset();
      (void)unlink(SPIFFS_SCHEDULE_MARKERS_TMP_FILE);
      /* Ensure legacy sched_marks is scrubbed from NVS once */
      static bool s_legacy_nvs_scrubbed = false;
      if (!s_legacy_nvs_scrubbed) {
        s_legacy_nvs_scrubbed = true;
        nvs_handle_t handle;
        if (nvs_open(NVS_NAMESPACE, NVS_READWRITE, &handle) == ESP_OK) {
          (void)nvs_erase_key(handle, NVS_KEY_MARKERS);
          (void)nvs_commit(handle);
          nvs_close(handle);
        }
      }
      esp_task_wdt_reset();
      return ESP_OK;
    }
    (void)unlink(SPIFFS_SCHEDULE_MARKERS_TMP_FILE);
  }

  /* Fallback to NVS only if SPIFFS is unavailable */
  nvs_handle_t handle;
  esp_err_t err = nvs_open(NVS_NAMESPACE, NVS_READWRITE, &handle);
  if (err != ESP_OK)
    return err;
  err = nvs_set_blob(handle, NVS_KEY_MARKERS, buf,
                     sizeof(scheduler_marker_t) * MAX_COMPILED_SCHEDULES);
  if (err == ESP_ERR_NVS_NOT_ENOUGH_SPACE) {
    /* PATCH-10: NVS is log-structured — overwriting a key needs a free page
     * even when the stale blob could be reclaimed. Erase it first, then retry
     * the write once. */
    ESP_LOGW(TAG, "NVS full; erasing stale marker blob and retrying once");
    (void)nvs_erase_key(handle, NVS_KEY_MARKERS);
    (void)nvs_commit(handle);
    err = nvs_set_blob(handle, NVS_KEY_MARKERS, buf,
                       sizeof(scheduler_marker_t) * MAX_COMPILED_SCHEDULES);
  }
  if (err == ESP_OK)
    err = nvs_commit(handle);
  nvs_close(handle);
  return err;
}

// PATCH-10: one-shot, read-only NVS partition diagnostic. Logged when the
// marker NVS fallback fails with NOT_ENOUGH_SPACE so the field log shows
// exactly how full the partition is.
static void log_nvs_partition_stats(const char *reason) {
  nvs_stats_t st;
  if (nvs_get_stats("nvs", &st) == ESP_OK) {
    ESP_LOGW(TAG,
             "NVS partition stats (%s): used=%u free=%u total=%u namespaces=%u",
             reason, (unsigned)st.used_entries, (unsigned)st.free_entries,
             (unsigned)st.total_entries, (unsigned)st.namespace_count);
  }
}

// RC-1: Task terpisah yang menangani NVS write untuk s_markers. Marker data
// adalah reconciliation state yang toleran terhadap delay persist 100ms, jadi
// aman untuk memproses secara asynchronous. NVS write 100-500ms tidak boleh
// dijalankan di dalam s_mutex karena akan memblok HTTP handler dan menyebabkan
// IDLE Core 1 starvation -> TWDT reset.
static void marker_persist_task(void *pvParameters) {
  (void)pvParameters;
  ESP_LOGI(TAG, "marker_persist_task running (stack=%d, prio=%d, core=1)",
           MARKER_PERSIST_TASK_STACK, MARKER_PERSIST_TASK_PRIO);
  // P0-FIX: Register to WDT with bounded notification wait.
  // Previously portMAX_DELAY on xTaskNotifyWait → if no notification, task
  // blocks forever without WDT trigger (not registered). Now registered with
  // 5s bounded wait — feeds WDT even when idle.
  esp_task_wdt_add(NULL);
  // Buffer lokal snapshot
  static EXT_RAM_BSS_ATTR scheduler_marker_t
      s_marker_snapshot[MAX_COMPILED_SCHEDULES];
  // PATCH-10: exponential-backoff state for persist retries (D4).
  static uint32_t s_persist_fail_count = 0;
  while (1) {
    esp_task_wdt_reset();
    // P0-FIX: Bounded wait 5s instead of portMAX_DELAY — feeds WDT even when
    // idle. PATCH-10: skip the wait when a persist retry is already pending so
    // the backoff path below retries without an extra 5s stall.
    portENTER_CRITICAL(&s_marker_spinlock);
    bool retry_pending = s_marker_persist_pending;
    portEXIT_CRITICAL(&s_marker_spinlock);
    if (!retry_pending) {
      (void)xTaskNotifyWait(0x00, 0xFFFFFFFF, NULL, pdMS_TO_TICKS(5000));
    }

    // Loop untuk memproses multiple pending writes yang mungkin terjadi selama
    // satu siklus persist. Jika flag masih setelah snapshot, ulangi.
    for (;;) {
      esp_task_wdt_reset();
      if (!s_mutex) {
        break;
      }
      // Stage 1: Akuisisi s_mutex dengan timeout terbatas (200ms) agar
      // marker_persist_task tidak pernah terblokir tanpa batas waktu dan selalu
      // dapat mereset WDT.
      if (xSemaphoreTake(s_mutex, pdMS_TO_TICKS(200)) != pdTRUE) {
        esp_task_wdt_reset();
        vTaskDelay(pdMS_TO_TICKS(50));
        continue;
      }
      memcpy(s_marker_snapshot, s_markers, sizeof(s_markers));
      xSemaphoreGive(s_mutex);

      // Clear flag setelah snapshot diambil. Jika marker_update() menulis lagi
      // selama NVS I/O, flag akan kembali set dan loop akan mengulang.
      portENTER_CRITICAL(&s_marker_spinlock);
      s_marker_persist_pending = false;
      portEXIT_CRITICAL(&s_marker_spinlock);

      // Stage 2: Tulis SPIFFS/NVS di LUAR s_mutex.
      esp_task_wdt_reset();
      esp_err_t persist_err = persist_markers_from_buffer(s_marker_snapshot);
      esp_task_wdt_reset();
      if (persist_err != ESP_OK) {
        // PATCH-10 (D4): exponential backoff 5s/10s/20s/40s instead of the old
        // self-notify that retried every ~2s forever and spammed the log.
        if (s_persist_fail_count < 1000u)
          s_persist_fail_count++;
        uint32_t shift = s_persist_fail_count - 1u;
        if (shift > 3u)
          shift = 3u;
        uint32_t backoff_ms = 5000u << shift;
        if (persist_err == ESP_ERR_NVS_NOT_ENOUGH_SPACE &&
            s_persist_fail_count == 1u)
          log_nvs_partition_stats("marker persist");
        if (s_persist_fail_count == 1u) {
          ESP_LOGE(TAG,
                   "Marker persistence failed (%s); retaining pending state; "
                   "retry in %us",
                   esp_err_to_name(persist_err),
                   (unsigned)(backoff_ms / 1000u));
        } else {
          ESP_LOGW(TAG,
                   "Marker persistence still failing (%s); attempt %u, next "
                   "retry in %us",
                   esp_err_to_name(persist_err), (unsigned)s_persist_fail_count,
                   (unsigned)(backoff_ms / 1000u));
        }
        portENTER_CRITICAL(&s_marker_spinlock);
        s_marker_persist_pending = true;
        portEXIT_CRITICAL(&s_marker_spinlock);
        // PATCH-10: backoff wait in WDT-safe <=5s chunks; a fresh marker update
        // notifies the task and cuts the wait short for an early retry.
        uint32_t remaining_ms = backoff_ms;
        while (remaining_ms > 0u) {
          esp_task_wdt_reset();
          uint32_t chunk_ms = remaining_ms > 5000u ? 5000u : remaining_ms;
          if (xTaskNotifyWait(0x00, 0xFFFFFFFF, NULL,
                              pdMS_TO_TICKS(chunk_ms)) == pdTRUE)
            break; // fresh marker update arrived — retry now
          remaining_ms -= chunk_ms;
        }
        break;
      }
      s_persist_fail_count = 0;

      // Stage 3: Cek apakah ada update baru yang masuk selama Stage 2. Jika
      // ya, ulangi seluruh siklus; jika tidak, selesai dan tunggu notifikasi
      // berikutnya.
      portENTER_CRITICAL(&s_marker_spinlock);
      bool still_pending = s_marker_persist_pending;
      portEXIT_CRITICAL(&s_marker_spinlock);
      if (!still_pending)
        break;
    }
  }
}

static void load_markers(void) {
  memset(s_markers, 0, sizeof(s_markers));

  /* 1. Try SPIFFS primary storage */
  int fd = open(SPIFFS_SCHEDULE_MARKERS_FILE, O_RDONLY);
  if (fd >= 0) {
    size_t expected_len = sizeof(s_markers);
    ssize_t n = read(fd, s_markers, expected_len);
    close(fd);
    if ((size_t)n == expected_len) {
      ESP_LOGI(TAG, "Loaded schedule markers from SPIFFS (%u bytes)",
               (unsigned)n);
      return;
    }
    memset(s_markers, 0, sizeof(s_markers));
  }

  /* 2. Fallback to NVS (upgrade migration path) */
  nvs_handle_t handle;
  if (nvs_open(NVS_NAMESPACE, NVS_READONLY, &handle) != ESP_OK)
    return;
  size_t length = sizeof(s_markers);
  if (nvs_get_blob(handle, NVS_KEY_MARKERS, s_markers, &length) == ESP_OK &&
      length == sizeof(s_markers)) {
    ESP_LOGI(TAG,
             "Loaded legacy schedule markers from NVS (%u bytes), migrating to "
             "SPIFFS",
             (unsigned)length);
    (void)persist_markers_from_buffer(s_markers);
  } else {
    memset(s_markers, 0, sizeof(s_markers));
  }
  nvs_close(handle);
}

static esp_err_t load_compiled_runtime_json(char *out_buf, size_t max_len,
                                            size_t *out_len) {
  nvs_handle_t handle;
  esp_err_t err = nvs_open(NVS_NAMESPACE, NVS_READONLY, &handle);
  if (err != ESP_OK)
    return err;
  size_t length = 0;
  err = nvs_get_blob(handle, NVS_KEY_COMPILED, NULL, &length);
  if (err == ESP_OK) {
    if (length == 0 || length > max_len)
      err = ESP_ERR_NO_MEM;
    else
      err = nvs_get_blob(handle, NVS_KEY_COMPILED, out_buf, &length);
  }
  nvs_close(handle);
  if (err == ESP_OK && out_len)
    *out_len = length > 0 ? length - 1 : 0;
  return err;
}

static esp_err_t parse_runtime_set(const char *json_str,
                                   runtime_schedule_t *out_runtime,
                                   size_t *out_count) {
  if (!json_str || !out_runtime || !out_count)
    return ESP_ERR_INVALID_ARG;
  *out_count = 0;
  cJSON *root = cJSON_ParseWithLength(json_str, strlen(json_str));
  if (!root)
    return ESP_ERR_INVALID_ARG;
  cJSON *payload = cJSON_GetObjectItem(root, "payload");
  cJSON *target = payload && cJSON_IsObject(payload) ? payload : root;
  cJSON *items = cJSON_GetObjectItem(target, "compiled");
  cJSON *cfg_ver = cJSON_GetObjectItem(target, "configurationVersion");
  const system_storage_state_t *storage = storage_mgr_get_state();
  if (!items || !cJSON_IsArray(items) || !storage) {
    cJSON_Delete(root);
    return ESP_ERR_INVALID_ARG;
  }
  if (cfg_ver && cJSON_IsNumber(cfg_ver) &&
      (uint32_t)cfg_ver->valueint != storage->config_version) {
    cJSON_Delete(root);
    return ESP_ERR_INVALID_STATE;
  }
  int count = cJSON_GetArraySize(items);
  if (count < 0 || count > MAX_COMPILED_SCHEDULES) {
    cJSON_Delete(root);
    return ESP_ERR_INVALID_SIZE;
  }
  for (int i = 0; i < count; ++i) {
    if (!parse_runtime_schedule(cJSON_GetArrayItem(items, i),
                                &out_runtime[*out_count])) {
      cJSON_Delete(root);
      return ESP_ERR_INVALID_ARG;
    }
    out_runtime[*out_count].configuration_version =
        cfg_ver && cJSON_IsNumber(cfg_ver) ? (uint32_t)cfg_ver->valueint
                                           : storage->config_version;
    for (size_t j = 0; j < *out_count; ++j) {
      if (strcmp(out_runtime[j].compiled_id,
                 out_runtime[*out_count].compiled_id) == 0 ||
          strcmp(out_runtime[j].schedule_id,
                 out_runtime[*out_count].schedule_id) == 0) {
        cJSON_Delete(root);
        return ESP_ERR_INVALID_ARG;
      }
    }
    (*out_count)++;
  }
  cJSON_Delete(root);
  return ESP_OK;
}

static esp_err_t validate_compiled_payload(const char *json_str) {
  runtime_schedule_t *temp =
      calloc(MAX_COMPILED_SCHEDULES, sizeof(runtime_schedule_t));
  if (!temp)
    return ESP_ERR_NO_MEM;
  size_t count = 0;
  esp_err_t err = parse_runtime_set(json_str, temp, &count);
  free(temp);
  if (err != ESP_OK)
    return err;

  cJSON *root = cJSON_ParseWithLength(json_str, strlen(json_str));
  if (!root)
    return ESP_ERR_INVALID_ARG;
  cJSON *payload = cJSON_GetObjectItem(root, "payload");
  cJSON *target = payload && cJSON_IsObject(payload) ? payload : root;
  cJSON *items = cJSON_GetObjectItem(target, "compiled");
  cJSON *topology_view = NULL;
  err = topology_capability_build_json(&topology_view);
  if (err != ESP_OK || !topology_view) {
    cJSON_Delete(root);
    return ESP_ERR_INVALID_STATE;
  }
  cJSON *valid = cJSON_GetObjectItem(topology_view, "valid");
  if (valid && cJSON_IsFalse(valid)) {
    cJSON_Delete(topology_view);
    cJSON_Delete(root);
    return ESP_ERR_INVALID_STATE;
  }
  for (int i = 0; i < cJSON_GetArraySize(items); ++i) {
    cJSON *item = cJSON_GetArrayItem(items, i);
    const char *gh_id = json_string(item, "ghId");
    const char *action = json_string(item, "action");
    if (gh_id && gh_id[0]) {
      cJSON *by_gh = cJSON_GetObjectItem(topology_view, "byGh");
      cJSON *gh = by_gh ? cJSON_GetObjectItem(by_gh, gh_id) : NULL;
      cJSON *caps = gh ? cJSON_GetObjectItem(gh, "capabilities") : NULL;
      if (!caps) {
        err = ESP_ERR_NOT_FOUND;
        break;
      }
      const char *required = NULL;
      if (strcmp(action, "FERTIGATION") == 0 || strcmp(action, "MIXING") == 0)
        required = "CAN_RUN_AUTONOMOUSLY";
      else if (strcmp(action, "FAN_TOGGLE") == 0)
        required = "CAN_CLIMATE_CONTROL";
      if (required) {
        cJSON *cap = cJSON_GetObjectItem(caps, required);
        if (!cap || !cJSON_IsTrue(cap)) {
          err = ESP_ERR_NOT_SUPPORTED;
          break;
        }
      }
    }
  }
  cJSON_Delete(topology_view);
  cJSON_Delete(root);
  return err;
}

static void reset_runtime_from_new_set(runtime_schedule_t *fresh,
                                       size_t fresh_count) {
  s_runtime_count = fresh_count;
  memcpy(s_runtime, fresh, fresh_count * sizeof(runtime_schedule_t));
  memset(s_runtime + fresh_count, 0,
         sizeof(s_runtime) - fresh_count * sizeof(runtime_schedule_t));
  memset(s_resource_locks, 0, sizeof(s_resource_locks));
  hydrate_runtime_markers();
}

esp_err_t scheduler_deploy_compiled_json(const char *json_str) {
  if (!json_str)
    return ESP_ERR_INVALID_ARG;
  runtime_schedule_t *fresh =
      calloc(MAX_COMPILED_SCHEDULES, sizeof(runtime_schedule_t));
  if (!fresh)
    return ESP_ERR_NO_MEM;
  size_t fresh_count = 0;
  esp_err_t err = parse_runtime_set(json_str, fresh, &fresh_count);
  if (err != ESP_OK) {
    free(fresh);
    return err;
  }
  err = validate_compiled_payload(json_str);
  if (err != ESP_OK) {
    free(fresh);
    return err;
  }

  if (!s_mutex) {
    free(fresh);
    return ESP_ERR_INVALID_STATE;
  }
  if (xSemaphoreTake(s_mutex, portMAX_DELAY) != pdTRUE) {
    free(fresh);
    return ESP_FAIL;
  }

  for (size_t i = 0; i < s_runtime_count; ++i) {
    if (s_runtime[i].running) {
      (void)event_mgr_log(LOG_LEVEL_WARNING, "SCHEDULER",
                          "SCHEDULE_DEPLOY_BLOCKED_ACTIVE_RUN",
                          "Compiled schedule deployment is blocked while a "
                          "physical command is running",
                          NULL);
      xSemaphoreGive(s_mutex);
      free(fresh);
      return ESP_ERR_INVALID_STATE;
    }
  }

  cJSON *root = cJSON_ParseWithLength(json_str, strlen(json_str));
  if (!root) {
    xSemaphoreGive(s_mutex);
    return ESP_ERR_INVALID_ARG;
  }
  cJSON *payload = cJSON_GetObjectItem(root, "payload");
  cJSON *target = payload && cJSON_IsObject(payload) ? payload : root;
  cJSON *cfg_version =
      target ? cJSON_GetObjectItem(target, "configurationVersion") : NULL;
  const system_storage_state_t *storage = storage_mgr_get_state();
  const uint32_t cfg_ver = cfg_version && cJSON_IsNumber(cfg_version)
                               ? (uint32_t)cfg_version->valueint
                               : (storage ? storage->config_version : 0);
  cJSON_Delete(root);
  if (!storage) {
    xSemaphoreGive(s_mutex);
    return ESP_ERR_INVALID_STATE;
  }

  time_t now_check = time(NULL);
  struct tm tm_check;
  bool clock_valid = local_clock_valid(now_check) && (localtime_r(&now_check, &tm_check) != NULL);

  memcpy(s_staged_markers, s_markers, sizeof(s_staged_markers));
  for (size_t i = 0; i < MAX_COMPILED_SCHEDULES; ++i) {
    scheduler_marker_t *m = &s_staged_markers[i];
    if (!m->valid)
      continue;
    bool keep = false;
    for (size_t j = 0; j < fresh_count; ++j) {
      if (markers_match_schedule(m->compiled_id, fresh[j].compiled_id)) {
        keep = true;
        copy_string(m->compiled_id, sizeof(m->compiled_id), fresh[j].compiled_id);
        m->configuration_version = cfg_ver;
        break;
      }
    }
    if (!keep) {
      /* Replay guard: never wipe out a completed occurrence from today */
      bool completed_today = false;
      if (m->state == MARKER_COMPLETE && m->last_occurrence_timestamp > 0 && clock_valid) {
        time_t m_ts = (time_t)m->last_occurrence_timestamp;
        struct tm tm_m;
        if (localtime_r(&m_ts, &tm_m) && tm_m.tm_yday == tm_check.tm_yday && tm_m.tm_year == tm_check.tm_year) {
          completed_today = true;
        }
      }
      if (!completed_today) {
        memset(m, 0, sizeof(*m));
      }
    }
  }
  for (size_t i = 0; i < fresh_count; ++i) {
    int idx = -1;
    for (size_t j = 0; j < MAX_COMPILED_SCHEDULES; ++j) {
      if (s_staged_markers[j].valid &&
          markers_match_schedule(s_staged_markers[j].compiled_id, fresh[i].compiled_id)) {
        idx = (int)j;
        copy_string(s_staged_markers[j].compiled_id,
                    sizeof(s_staged_markers[j].compiled_id),
                    fresh[i].compiled_id);
        s_staged_markers[j].configuration_version = cfg_ver;
        break;
      }
    }
    if (idx < 0) {
      for (size_t j = 0; j < MAX_COMPILED_SCHEDULES; ++j) {
        if (!s_staged_markers[j].valid) {
          idx = (int)j;
          break;
        }
      }
    }
    if (idx >= 0 && !s_staged_markers[idx].valid) {
      memset(&s_staged_markers[idx], 0, sizeof(s_staged_markers[idx]));
      s_staged_markers[idx].valid = 1;
      s_staged_markers[idx].state = MARKER_EMPTY;
      copy_string(s_staged_markers[idx].compiled_id,
                  sizeof(s_staged_markers[idx].compiled_id),
                  fresh[i].compiled_id);
      s_staged_markers[idx].configuration_version = cfg_ver;
    }
  }

  nvs_handle_t handle;
  err = nvs_open(NVS_NAMESPACE, NVS_READWRITE, &handle);
  if (err == ESP_OK) {
    const size_t compiled_len = strlen(json_str) + 1;
    err = nvs_set_blob(handle, NVS_KEY_COMPILED, json_str, compiled_len);
    if (err == ESP_OK) {
      /* Erase legacy NVS markers; markers are persisted to SPIFFS */
      (void)nvs_erase_key(handle, NVS_KEY_MARKERS);
    }
    if (err == ESP_OK)
      err = nvs_commit(handle);
    nvs_close(handle);
    if (err == ESP_OK) {
      (void)persist_markers_from_buffer(s_staged_markers);
    }
  }
  if (err == ESP_OK) {
    memcpy(s_markers, s_staged_markers, sizeof(s_markers));
    reset_runtime_from_new_set(fresh, fresh_count);
    apply_timezone_from_active_config();
    time_t now_sec = time(NULL);
    if (local_clock_valid(now_sec)) {
      struct tm tm_dep;
      localtime_r(&now_sec, &tm_dep);
      reconcile_dosing_queue_on_config_change(cfg_ver);
      materialize_today_schedule(now_sec);
      try_enqueue_pending_preparations(now_sec);
      s_daily_trigger_completed_yday = tm_dep.tm_yday;
      s_daily_trigger_completed_year = tm_dep.tm_year;
      s_today_yday = tm_dep.tm_yday;
    }
  }

  free(fresh);
  xSemaphoreGive(s_mutex);
  return err;
}

typedef struct {
  hw_component_info_t mixing_tank;
  hw_component_info_t raw_water;
  hw_component_info_t raw_flow;
  hw_component_info_t level_sensor;
  hw_component_info_t delivery_pump;
  hw_component_info_t delivery_flow;
  hw_component_info_t mixing_pump;
  hw_component_info_t pressure_sensor;
  hw_component_info_t temp_info;
  sensor_descriptor_t sensor_desc;
  calibration_record_t dcal;
} fert_plan_hw_resolution_t;

static bool synthesize_fertigation_plan_from_intent(runtime_schedule_t *rs,
                                                    cJSON *it,
                                                    const char *sched_id) {
  const system_storage_state_t *ss = storage_mgr_get_state();
  if (!ss ||
      (ss->config_version == 0 && ss->config_crc == 0 && !ss->config_hash[0])) {
    ESP_LOGW(TAG, "Cannot synthesize plan for '%s': no active configuration",
             sched_id ? sched_id : "?");
    return false;
  }

  char active_hash[sizeof(ss->config_hash)];
  memset(active_hash, 0, sizeof(active_hash));
  if (ss->config_hash[0]) {
    snprintf(active_hash, sizeof(active_hash), "%s", ss->config_hash);
  } else if (ss->config_crc != 0) {
    snprintf(active_hash, sizeof(active_hash), "%08lx",
             (unsigned long)ss->config_crc);
  }

  cJSON *prm = cJSON_GetObjectItem(it, "parameters");
  cJSON *tw_item = cJSON_GetObjectItem(it, "targetWaterL");
  if (!tw_item && prm)
    tw_item = cJSON_GetObjectItem(prm, "targetWaterL");
  cJSON *tw_ml_item = cJSON_GetObjectItem(it, "targetWaterMl");
  if (!tw_ml_item && prm)
    tw_ml_item = cJSON_GetObjectItem(prm, "targetWaterMl");

  double water_ml = 80000.0;
  if (tw_ml_item && cJSON_IsNumber(tw_ml_item)) {
    water_ml = tw_ml_item->valuedouble;
  } else if (tw_item && cJSON_IsNumber(tw_item)) {
    water_ml = tw_item->valuedouble * 1000.0;
  }
  if (water_ml <= 0.0)
    water_ml = 80000.0;

  cJSON *da_item = cJSON_GetObjectItem(it, "dosingAml");
  if (!da_item && prm)
    da_item = cJSON_GetObjectItem(prm, "dosingAml");
  cJSON *db_item = cJSON_GetObjectItem(it, "dosingBml");
  if (!db_item && prm)
    db_item = cJSON_GetObjectItem(prm, "dosingBml");

  double da_ml =
      da_item && cJSON_IsNumber(da_item) ? da_item->valuedouble : 150.0;
  double db_ml =
      db_item && cJSON_IsNumber(db_item) ? db_item->valuedouble : 150.0;

  /* 1. Resolve required hardware components from authoritative registry.
   * HEAP-ALLOCATION: Allocate temporary resolution buffers on heap to protect
   * task stack. */
  fert_plan_hw_resolution_t *hw = calloc(1, sizeof(fert_plan_hw_resolution_t));
  if (!hw) {
    ESP_LOGE(TAG,
             "Cannot synthesize plan for '%s': out of memory for HW resolution",
             sched_id ? sched_id : "?");
    return false;
  }

  size_t total_comps = hardware_registry_get_count();
  for (size_t i = 0; i < total_comps; i++) {
    if (hardware_registry_get_by_index(i, &hw->temp_info) != ESP_OK)
      continue;
    if (!hardware_registry_is_operational(hw->temp_info.component_id))
      continue;

    // Mixing Tank
    if (!hw->mixing_tank.component_id[0] &&
        (strstr(hw->temp_info.role, "MIXING_TANK") != NULL ||
         strstr(hw->temp_info.supported_type_id, "mixing-tank") != NULL ||
         strstr(hw->temp_info.role, "TANK") != NULL ||
         strstr(hw->temp_info.component_id, "mix") != NULL)) {
      if (hw->temp_info.assignment.gh_id[0] == 0 ||
          strcasecmp(hw->temp_info.assignment.gh_id, rs->gh_id) == 0) {
        hw->mixing_tank = hw->temp_info;
      }
    }

    // Raw Water: MUST prioritize pump_submersible / RAW_SUBMERSIBLE for mixing
    // tank filling. The well pump (pump_well / WELL_PUMP) is a transfer pump to
    // raw storage, NOT mixing raw water!
    if (strstr(hw->temp_info.role, "RAW_SUBMERSIBLE") != NULL ||
        strstr(hw->temp_info.component_id, "submersible") != NULL ||
        strcmp(hw->temp_info.component_id, "pump_submersible") == 0) {
      hw->raw_water = hw->temp_info;
    } else if (!hw->raw_water.component_id[0] &&
               (strstr(hw->temp_info.role, "RAW_WATER") != NULL ||
                strstr(hw->temp_info.role, "PUMP_RAW") != NULL ||
                strcmp(hw->temp_info.component_id, "pump_raw") == 0)) {
      hw->raw_water = hw->temp_info;
    }

    // Raw Flow
    if (!hw->raw_flow.component_id[0] &&
        (strstr(hw->temp_info.role, "FLOW") != NULL ||
         strstr(hw->temp_info.supported_type_id, "flow") != NULL) &&
        (strstr(hw->temp_info.role, "RAW") != NULL ||
         strstr(hw->temp_info.component_id, "raw") != NULL)) {
      hw->raw_flow = hw->temp_info;
    }

    // Level Sensor
    if (!hw->level_sensor.component_id[0] &&
        (strstr(hw->temp_info.role, "LEVEL") != NULL ||
         strstr(hw->temp_info.role, "FLOAT") != NULL)) {
      if (hw->temp_info.assignment.gh_id[0] == 0 ||
          strcasecmp(hw->temp_info.assignment.gh_id, rs->gh_id) == 0) {
        hw->level_sensor = hw->temp_info;
      }
    }

    // Delivery Pump
    if (!hw->delivery_pump.component_id[0] &&
        (strstr(hw->temp_info.role, "DISTRIBUTION_PUMP") != NULL ||
         strstr(hw->temp_info.role, "DELIVERY_PUMP") != NULL ||
         strstr(hw->temp_info.component_id, "dist") != NULL)) {
      if (hw->temp_info.assignment.gh_id[0] == 0 ||
          strcasecmp(hw->temp_info.assignment.gh_id, rs->gh_id) == 0) {
        hw->delivery_pump = hw->temp_info;
      }
    }

    // Delivery Flow
    if (!hw->delivery_flow.component_id[0] &&
        (strstr(hw->temp_info.role, "FLOW") != NULL ||
         strstr(hw->temp_info.supported_type_id, "flow") != NULL) &&
        (strstr(hw->temp_info.component_id, "dist") != NULL ||
         strstr(hw->temp_info.component_id, "fert") != NULL ||
         strcasecmp(hw->temp_info.assignment.gh_id, rs->gh_id) == 0)) {
      hw->delivery_flow = hw->temp_info;
    }

    // Mixing Pump
    if (!hw->mixing_pump.component_id[0] &&
        (strstr(hw->temp_info.role, "MIXING_PUMP") != NULL ||
         strstr(hw->temp_info.component_id, "mix_pump") != NULL ||
         strstr(hw->temp_info.component_id, "pump_mixing") != NULL)) {
      if (hw->temp_info.assignment.gh_id[0] == 0 ||
          strcasecmp(hw->temp_info.assignment.gh_id, rs->gh_id) == 0) {
        hw->mixing_pump = hw->temp_info;
      }
    }

    // Pressure Sensor
    if (!hw->pressure_sensor.component_id[0] &&
        strstr(hw->temp_info.role, "PRESSURE") != NULL) {
      if (hw->temp_info.assignment.gh_id[0] == 0 ||
          strcasecmp(hw->temp_info.assignment.gh_id, rs->gh_id) == 0) {
        hw->pressure_sensor = hw->temp_info;
      }
    }
  }

  // Fallbacks if not uniquely matched by role
  if (!hw->mixing_tank.component_id[0]) {
    if (rs->gh_id[0]) {
      char expected_id[64];
      snprintf(expected_id, sizeof(expected_id), "mix-%s", rs->gh_id);
      (void)hardware_registry_find_by_id(expected_id, &hw->mixing_tank);
    }
    if (!hw->mixing_tank.component_id[0]) {
      (void)hardware_registry_find_by_id("tank_mixing", &hw->mixing_tank);
    }
    if (!hw->mixing_tank.component_id[0]) {
      (void)hardware_registry_find_by_id("mixing_pump", &hw->mixing_tank);
    }
  }
  if (!hw->delivery_pump.component_id[0]) {
    if (rs->gh_id[0]) {
      char expected_id[64];
      snprintf(expected_id, sizeof(expected_id), "dist-%s", rs->gh_id);
      (void)hardware_registry_find_by_id(expected_id, &hw->delivery_pump);
    }
    if (!hw->delivery_pump.component_id[0]) {
      (void)hardware_registry_find_by_id("pump_distribution",
                                         &hw->delivery_pump);
    }
    if (!hw->delivery_pump.component_id[0]) {
      (void)hardware_registry_find_by_id("pump_dist", &hw->delivery_pump);
    }
  }
  if (!hw->level_sensor.component_id[0]) {
    (void)hardware_registry_find_by_id("float_lower", &hw->level_sensor);
  }
  if (!hw->raw_water.component_id[0]) {
    (void)hardware_registry_find_by_id("pump_submersible", &hw->raw_water);
  }
  if (!hw->raw_water.component_id[0]) {
    (void)hardware_registry_find_by_id("pump_raw", &hw->raw_water);
  }
  if (!hw->raw_water.component_id[0]) {
    (void)hardware_registry_find_by_id("RAW_SUBMERSIBLE", &hw->raw_water);
  }
  if (!hw->raw_flow.component_id[0]) {
    (void)hardware_registry_find_by_id("flow_raw", &hw->raw_flow);
  }
  if (!hw->mixing_pump.component_id[0]) {
    (void)hardware_registry_find_by_id("pump_mixing", &hw->mixing_pump);
  }

  // Reject execution safely if mandatory hardware components are missing
  if (!hw->mixing_tank.component_id[0] || !hw->raw_water.component_id[0] ||
      !hw->raw_flow.component_id[0] || !hw->level_sensor.component_id[0] ||
      !hw->delivery_pump.component_id[0]) {
    ESP_LOGE(
        TAG,
        "Cannot synthesize plan for '%s': missing required hardware components "
        "for GH '%s' (tank=%s, rawWater=%s, rawFlow=%s, level=%s, distPump=%s)",
        sched_id ? sched_id : "?", rs->gh_id[0] ? rs->gh_id : "default",
        hw->mixing_tank.component_id[0] ? hw->mixing_tank.component_id
                                        : "MISSING",
        hw->raw_water.component_id[0] ? hw->raw_water.component_id : "MISSING",
        hw->raw_flow.component_id[0] ? hw->raw_flow.component_id : "MISSING",
        hw->level_sensor.component_id[0] ? hw->level_sensor.component_id
                                         : "MISSING",
        hw->delivery_pump.component_id[0] ? hw->delivery_pump.component_id
                                          : "MISSING");
    free(hw);
    return false;
  }

  cJSON *plan = cJSON_CreateObject();
  if (!plan) {
    free(hw);
    return false;
  }

  cJSON_AddNumberToObject(plan, "configurationVersion", ss->config_version);
  cJSON_AddStringToObject(plan, "configurationHash", active_hash);
  cJSON_AddNumberToObject(plan, "targetWaterMl", water_ml);

  // Phase 6: Post-mixing duration semantics (default to 0s: mixing completes
  // immediately after dosing)
  cJSON *md_item = cJSON_GetObjectItem(it, "mixingDurationSec");
  if (!md_item && prm)
    md_item = cJSON_GetObjectItem(prm, "mixingDurationSec");
  double mix_sec =
      (md_item && cJSON_IsNumber(md_item) && md_item->valuedouble > 0)
          ? md_item->valuedouble
          : 0.0;
  cJSON_AddNumberToObject(plan, "mixingDurationSec", mix_sec);
  cJSON_AddNumberToObject(plan, "rawWaterStartThresholdPercent", 20);

  cJSON *delivery = cJSON_CreateObject();
  cJSON_AddStringToObject(delivery, "mode", "DURATION");
  cJSON_AddNumberToObject(delivery, "targetDeliveredMl", water_ml);
  cJSON_AddNumberToObject(delivery, "toleranceMl", 2000);
  cJSON_AddNumberToObject(delivery, "durationSec", 900);
  cJSON_AddNumberToObject(delivery, "targetFlowLpm", 10.0);
  cJSON_AddNumberToObject(delivery, "targetPressureKpa", 100.0);
  cJSON_AddBoolToObject(delivery, "allowDurationFallback", true);
  cJSON_AddItemToObject(plan, "delivery", delivery);

  cJSON *timeouts = cJSON_CreateObject();
  cJSON_AddNumberToObject(timeouts, "maxRuntimeSec", 1800);
  cJSON_AddNumberToObject(timeouts, "minDosingRuntimeSec", 1);
  cJSON_AddNumberToObject(timeouts, "maxDosingRuntimeSec", 600);
  cJSON_AddNumberToObject(timeouts, "fillTimeoutSec", 600);
  cJSON_AddNumberToObject(timeouts, "deliveryTimeoutSec", 900);
  cJSON_AddItemToObject(plan, "timeouts", timeouts);

  cJSON *safety = cJSON_CreateObject();
  cJSON_AddBoolToObject(safety, "safetyAcknowledged", true);
  cJSON_AddBoolToObject(safety, "pressureReliefEnabled", true);
  cJSON_AddNumberToObject(safety, "maxContinuousSec", 1800);
  cJSON_AddItemToObject(plan, "safety", safety);

  /* Build components object */
  cJSON *components = cJSON_CreateObject();
  cJSON_AddStringToObject(components, "mixingTank",
                          hw->mixing_tank.component_id);
  cJSON_AddStringToObject(components, "rawWater", hw->raw_water.component_id);
  cJSON_AddStringToObject(components, "rawFlow", hw->raw_flow.component_id);
  cJSON_AddStringToObject(components, "level", hw->level_sensor.component_id);
  cJSON_AddStringToObject(components, "deliveryPump",
                          hw->delivery_pump.component_id);
  if (hw->delivery_flow.component_id[0]) {
    cJSON_AddStringToObject(components, "deliveryFlow",
                            hw->delivery_flow.component_id);
  }
  if (hw->mixing_pump.component_id[0]) {
    cJSON_AddStringToObject(components, "mixingPump",
                            hw->mixing_pump.component_id);
  }
  if (hw->pressure_sensor.component_id[0]) {
    cJSON_AddStringToObject(components, "pressure",
                            hw->pressure_sensor.component_id);
  }
  cJSON_AddItemToObject(plan, "components", components);

  /* Build resources array */
  cJSON *resources = cJSON_CreateArray();
  const hw_component_info_t *base_comps[] = {
      &hw->mixing_tank,
      &hw->raw_water,
      &hw->raw_flow,
      &hw->level_sensor,
      &hw->delivery_pump,
      hw->delivery_flow.component_id[0] ? &hw->delivery_flow : NULL,
      hw->mixing_pump.component_id[0] ? &hw->mixing_pump : NULL,
      hw->pressure_sensor.component_id[0] ? &hw->pressure_sensor : NULL,
  };
  for (size_t b = 0; b < sizeof(base_comps) / sizeof(base_comps[0]); b++) {
    if (!base_comps[b])
      continue;
    cJSON *r = cJSON_CreateObject();
    cJSON_AddStringToObject(r, "resourceId", base_comps[b]->resource_id);
    cJSON_AddStringToObject(r, "componentId", base_comps[b]->component_id);
    cJSON_AddItemToArray(resources, r);
  }

  /* Build sensor calibrations */
  cJSON *sensor_cals = cJSON_CreateObject();
  memset(&hw->sensor_desc, 0, sizeof(hw->sensor_desc));
  if (sensor_hal_get_descriptor(hw->raw_flow.component_id, &hw->sensor_desc) ==
      ESP_OK) {
    cJSON *rf = cJSON_CreateObject();
    cJSON_AddStringToObject(rf, "sensorId", hw->raw_flow.component_id);
    cJSON_AddStringToObject(rf, "calibrationId",
                            hw->sensor_desc.calibration_reference[0]
                                ? hw->sensor_desc.calibration_reference
                                : "CAL-RAW-FLOW-V1");
    cJSON_AddNumberToObject(rf, "version",
                            hw->sensor_desc.calibration_version > 0
                                ? hw->sensor_desc.calibration_version
                                : 1);
    cJSON_AddItemToObject(sensor_cals, "rawFlow", rf);
  }
  if (hw->delivery_flow.component_id[0]) {
    memset(&hw->sensor_desc, 0, sizeof(hw->sensor_desc));
    if (sensor_hal_get_descriptor(hw->delivery_flow.component_id,
                                  &hw->sensor_desc) == ESP_OK) {
      cJSON *df = cJSON_CreateObject();
      cJSON_AddStringToObject(df, "sensorId", hw->delivery_flow.component_id);
      cJSON_AddStringToObject(df, "calibrationId",
                              hw->sensor_desc.calibration_reference[0]
                                  ? hw->sensor_desc.calibration_reference
                                  : "CAL-DELIVERY-FLOW-V1");
      cJSON_AddNumberToObject(df, "version",
                              hw->sensor_desc.calibration_version > 0
                                  ? hw->sensor_desc.calibration_version
                                  : 1);
      cJSON_AddItemToObject(sensor_cals, "deliveryFlow", df);
    }
  }
  cJSON_AddItemToObject(plan, "sensorCalibrations", sensor_cals);

  /* Build dosing channels */
  cJSON *channels = cJSON_CreateArray();
  char dosing_ids[2][32] = {{0}, {0}};
  int found_dosing = 0;
  for (size_t i = 0; i < total_comps && found_dosing < 2; i++) {
    if (hardware_registry_get_by_index(i, &hw->temp_info) == ESP_OK) {
      if (strstr(hw->temp_info.role, "DOSING") != NULL ||
          strstr(hw->temp_info.supported_type_id, "DOSING") != NULL ||
          strstr(hw->temp_info.component_id, "dosing") != NULL) {
        if (hw->temp_info.lifecycle_state == HW_LIFECYCLE_COMMISSIONED ||
            hw->temp_info.lifecycle_state == HW_LIFECYCLE_ENABLED) {
          copy_string(dosing_ids[found_dosing++], 32,
                      hw->temp_info.component_id);
        }
      }
    }
  }
  if (found_dosing == 0) {
    copy_string(dosing_ids[0], 32, "dosing_pump_a");
    copy_string(dosing_ids[1], 32, "dosing_pump_b");
  } else if (found_dosing == 1) {
    copy_string(dosing_ids[1], 32, dosing_ids[0]);
  }

  cJSON *in_channels = cJSON_GetObjectItem(it, "dosingChannels");
  if (!in_channels && prm)
    in_channels = cJSON_GetObjectItem(prm, "dosingChannels");

  if (in_channels && cJSON_IsArray(in_channels) &&
      cJSON_GetArraySize(in_channels) > 0) {
    cJSON *ch_item = NULL;
    int idx = 0;
    cJSON_ArrayForEach(ch_item, in_channels) {
      const char *cid = json_string(ch_item, "componentId");
      if (!cid || !cid[0] || strcmp(cid, "dosing_a") == 0 ||
          strcmp(cid, "dosing_b") == 0) {
        cid = dosing_ids[idx < 2 ? idx : 0];
      }
      cJSON *vol = cJSON_GetObjectItem(ch_item, "requestedMl");
      if (!vol)
        vol = cJSON_GetObjectItem(ch_item, "targetVolumeMl");
      double vml = vol && cJSON_IsNumber(vol) ? vol->valuedouble
                                              : (idx == 0 ? da_ml : db_ml);

      float rate = 25.0f;
      char cal_id[40] = "CAL-DEFAULT-V1";
      uint32_t cal_ver = 1;
      memset(&hw->dcal, 0, sizeof(hw->dcal));
      if (calibration_mgr_get_record(cid, "DOSING_RATE", &hw->dcal) == ESP_OK &&
          calibration_mgr_is_usable(&hw->dcal) == ESP_OK &&
          hw->dcal.rate_ml_sec > 0.001f) {
        rate = hw->dcal.rate_ml_sec;
        copy_string(cal_id, sizeof(cal_id), hw->dcal.calibration_id);
        cal_ver = hw->dcal.version;
      }

      cJSON *new_ch = cJSON_CreateObject();
      cJSON_AddStringToObject(new_ch, "componentId", cid);
      cJSON_AddNumberToObject(new_ch, "requestedMl", vml);
      cJSON_AddNumberToObject(new_ch, "rateMlPerSec", rate);
      cJSON_AddStringToObject(new_ch, "calibrationId", cal_id);
      cJSON_AddNumberToObject(new_ch, "calibrationVersion", cal_ver);
      cJSON_AddItemToArray(channels, new_ch);

      // Add resource for dosing channel
      if (hardware_registry_find_by_id(cid, &hw->temp_info) == ESP_OK &&
          hw->temp_info.resource_id[0]) {
        cJSON *r = cJSON_CreateObject();
        cJSON_AddStringToObject(r, "resourceId", hw->temp_info.resource_id);
        cJSON_AddStringToObject(r, "componentId", hw->temp_info.component_id);
        cJSON_AddItemToArray(resources, r);
      }
      idx++;
    }
  } else {
    for (int k = 0; k < 2; k++) {
      const char *cid = dosing_ids[k];
      double vml = (k == 0) ? da_ml : db_ml;
      float rate = 25.0f;
      char cal_id[40] = "CAL-DEFAULT-V1";
      uint32_t cal_ver = 1;
      memset(&hw->dcal, 0, sizeof(hw->dcal));
      if (calibration_mgr_get_record(cid, "DOSING_RATE", &hw->dcal) == ESP_OK &&
          calibration_mgr_is_usable(&hw->dcal) == ESP_OK &&
          hw->dcal.rate_ml_sec > 0.001f) {
        rate = hw->dcal.rate_ml_sec;
        copy_string(cal_id, sizeof(cal_id), hw->dcal.calibration_id);
        cal_ver = hw->dcal.version;
      }

      cJSON *ch = cJSON_CreateObject();
      cJSON_AddStringToObject(ch, "componentId", cid);
      cJSON_AddNumberToObject(ch, "requestedMl", vml);
      cJSON_AddNumberToObject(ch, "rateMlPerSec", rate);
      cJSON_AddStringToObject(ch, "calibrationId", cal_id);
      cJSON_AddNumberToObject(ch, "calibrationVersion", cal_ver);
      cJSON_AddItemToArray(channels, ch);

      if (hardware_registry_find_by_id(cid, &hw->temp_info) == ESP_OK &&
          hw->temp_info.resource_id[0]) {
        cJSON *r = cJSON_CreateObject();
        cJSON_AddStringToObject(r, "resourceId", hw->temp_info.resource_id);
        cJSON_AddStringToObject(r, "componentId", hw->temp_info.component_id);
        cJSON_AddItemToArray(resources, r);
      }
    }
  }
  cJSON_AddItemToObject(plan, "dosingChannels", channels);
  cJSON_AddItemToObject(plan, "resources", resources);

  bool ok = store_fertigation_plan(rs, plan);
  cJSON_Delete(plan);
  free(hw);
  if (ok) {
    ESP_LOGI(TAG,
             "Synthesized fertigation plan for '%s': water=%.1fL, "
             "doseA=%.1fml, doseB=%.1fml",
             sched_id ? sched_id : "?", water_ml / 1000.0, da_ml, db_ml);
  }
  return ok;
}

static esp_err_t sync_intents_locked(void) {
  int fd = open(SPIFFS_SCHEDULE_INTENTS_FILE, O_RDONLY);
  if (fd < 0) {
    return ESP_ERR_NOT_FOUND;
  }
  struct stat st;
  if (fstat(fd, &st) != 0 || st.st_size <= 0 || st.st_size > 65536) {
    close(fd);
    return ESP_ERR_INVALID_SIZE;
  }
  char *buf = (char *)heap_caps_malloc(st.st_size + 1, MALLOC_CAP_SPIRAM | MALLOC_CAP_8BIT);
  if (!buf) {
    buf = (char *)malloc(st.st_size + 1);
  }
  if (!buf) {
    close(fd);
    return ESP_ERR_NO_MEM;
  }
  ssize_t n = read(fd, buf, st.st_size);
  close(fd);
  if (n <= 0) {
    free(buf);
    return ESP_FAIL;
  }
  buf[n] = '\0';

  cJSON *root = cJSON_Parse(buf);
  free(buf);
  if (!root)
    return ESP_ERR_INVALID_ARG;

  cJSON *items = cJSON_GetObjectItem(root, "items");
  if (!items || !cJSON_IsArray(items)) {
    cJSON_Delete(root);
    return ESP_ERR_INVALID_ARG;
  }

  const system_storage_state_t *storage = storage_mgr_get_state();
  const uint32_t cfg_ver = storage ? storage->config_version : 0;
  const char *default_complex_id =
      (storage && storage->complex_id[0]) ? storage->complex_id : "complex-01";

  runtime_schedule_t *fresh =
      calloc(MAX_COMPILED_SCHEDULES, sizeof(runtime_schedule_t));
  if (!fresh) {
    cJSON_Delete(root);
    return ESP_ERR_NO_MEM;
  }
  size_t fresh_count = 0;

  int total_items = cJSON_GetArraySize(items);
  for (int i = 0; i < total_items && fresh_count < MAX_COMPILED_SCHEDULES;
       i++) {
    cJSON *it = cJSON_GetArrayItem(items, i);
    if (!it || !cJSON_IsObject(it))
      continue;

    cJSON *en_item = cJSON_GetObjectItem(it, "enabled");
    bool enabled = en_item ? cJSON_IsTrue(en_item) : true;
    if (!enabled)
      continue;

    const char *sched_id = json_string(it, "id");
    if (!sched_id || !sched_id[0])
      sched_id = json_string(it, "scheduleId");
    if (!sched_id || !sched_id[0])
      continue;

    runtime_schedule_t *rs = &fresh[fresh_count];
    memset(rs, 0, sizeof(*rs));
    rs->valid = true;
    rs->configuration_version = cfg_ver;
    copy_string(rs->schedule_id, sizeof(rs->schedule_id), sched_id);
    snprintf(rs->compiled_id, sizeof(rs->compiled_id), "int-%s", sched_id);
    copy_string(rs->owner_id, sizeof(rs->owner_id), sched_id);

    const char *s_name = json_string(it, "name");
    if (!s_name || !s_name[0]) s_name = json_string(it, "scheduleName");
    if (s_name && s_name[0]) {
      copy_string(rs->schedule_name, sizeof(rs->schedule_name), s_name);
    }

    extract_schedule_recipe_params(it, &rs->raw_water_ml, &rs->dosing_a_ml,
                                   &rs->dosing_b_ml, &rs->threshold_percent,
                                   &rs->post_mix_duration_sec);
    extract_schedule_ppm_params(it, &rs->is_ppm_mode, &rs->target_ppm);

    char *printed = cJSON_PrintUnformatted(it);
    if (printed) {
      copy_string(rs->fertigation_payload_json, sizeof(rs->fertigation_payload_json), printed);
      free(printed);
    }

    const char *cid = json_string(it, "complexId");
    copy_string(rs->complex_id, sizeof(rs->complex_id),
                (cid && cid[0]) ? cid : default_complex_id);

    const char *gh = json_string(it, "ghId");
    if (gh && gh[0])
      copy_string(rs->gh_id, sizeof(rs->gh_id), gh);

    const char *act = json_string(it, "action");
    const char *kind = json_string(it, "kind");
    const char *type = json_string(it, "type");
    const char *task = json_string(it, "task");
    const char *comp_id = json_string(it, "componentId");
    if (!comp_id || !comp_id[0])
      comp_id = json_string(it, "pump");
    if (!comp_id || !comp_id[0])
      comp_id = json_string(it, "fan");
    if (comp_id && (strcmp(comp_id, "wp-main") == 0 ||
                    strcasecmp(comp_id, "well_pump") == 0)) {
      comp_id = "pump_well";
    } else if (comp_id && (strcasecmp(comp_id, "fan-blower") == 0 ||
                           strcasecmp(comp_id, "blower_fan") == 0 ||
                           strcasecmp(comp_id, "blower-fan") == 0 ||
                           strcasecmp(comp_id, "blower") == 0 ||
                           strcasecmp(comp_id, "fan_blower") == 0)) {
      comp_id = "fan_blower";
    }

    if (act && act[0]) {
      copy_string(rs->action, sizeof(rs->action), act);
      /* Normalisasi action ke format scheduler (UPPERCASE): UI mengirim
       * "fertigation"/"wellPump"/"fan", scheduler strcmp "FERTIGATION"/
       * "WATER_PUMP"/"FAN_TOGGLE" (case-sensitive). Tanpa ini, jadwal tidak
       * pernah materialize ke daily list. */
      if (strcasecmp(rs->action, "fertigation") == 0) {
        copy_string(rs->action, sizeof(rs->action), "FERTIGATION");
      } else if (strcasecmp(rs->action, "mixing") == 0) {
        copy_string(rs->action, sizeof(rs->action), "MIXING");
      } else if (strcasecmp(rs->action, "wellpump") == 0 ||
                 strcasecmp(rs->action, "well_pump") == 0 ||
                 strcasecmp(rs->action, "water_pump") == 0) {
        copy_string(rs->action, sizeof(rs->action), "WATER_PUMP");
      } else if (strcasecmp(rs->action, "fan") == 0 ||
                 strcasecmp(rs->action, "fan_toggle") == 0) {
        copy_string(rs->action, sizeof(rs->action), "FAN_TOGGLE");
      }
    } else if ((kind && strcasestr(kind, "mixing")) ||
               (type && strcasestr(type, "mixing"))) {
      copy_string(rs->action, sizeof(rs->action), "MIXING");
    } else if ((kind && strcasestr(kind, "well")) ||
               (type && strcasestr(type, "well")) ||
               (task && strcasestr(task, "well")) ||
               (comp_id && strcasestr(comp_id, "well"))) {
      copy_string(rs->action, sizeof(rs->action), "WATER_PUMP");
    } else if ((kind && strcasestr(kind, "fan")) ||
               (type && strcasestr(type, "fan")) ||
               (task && strcasestr(task, "fan")) ||
               (comp_id && strcasestr(comp_id, "fan"))) {
      copy_string(rs->action, sizeof(rs->action), "FAN_TOGGLE");
    } else if ((kind && strcasestr(kind, "fert")) ||
               (type && strcasestr(type, "fert"))) {
      copy_string(rs->action, sizeof(rs->action), "FERTIGATION");
    } else {
      copy_string(rs->action, sizeof(rs->action), "WATER_PUMP");
    }

    if (strcmp(rs->action, "FERTIGATION") == 0 ||
        strcmp(rs->action, "MIXING") == 0) {
      cJSON *ep = cJSON_GetObjectItem(it, "executionPlan");
      if (!ep || !cJSON_IsObject(ep)) {
        cJSON *prm = cJSON_GetObjectItem(it, "parameters");
        ep = prm ? cJSON_GetObjectItem(prm, "executionPlan") : NULL;
      }
      bool stored =
          (ep && cJSON_IsObject(ep) && store_fertigation_plan(rs, ep));
      if (!stored) {
        stored = synthesize_fertigation_plan_from_intent(rs, it, sched_id);
      }
      if (!stored) {
        ESP_LOGW(TAG,
                 "Fertigation/Mixing intent '%s' could not obtain valid "
                 "executionPlan; not executable",
                 sched_id);
        continue;
      }
    }

    if (comp_id && comp_id[0]) {
      copy_string(rs->component_ids[0], sizeof(rs->component_ids[0]), comp_id);
      rs->component_count = 1;
    } else if (strcmp(rs->action, "WATER_PUMP") == 0) {
      copy_string(rs->component_ids[0], sizeof(rs->component_ids[0]),
                  "pump_well");
      rs->component_count = 1;
    } else if (strcmp(rs->action, "FAN_TOGGLE") == 0) {
      copy_string(rs->component_ids[0], sizeof(rs->component_ids[0]),
                  "fan_blower");
      rs->component_count = 1;
    }

    if (rs->component_count > 0 && rs->resource_count < MAX_RUNTIME_RESOURCES) {
      char comp_temp[32] = {0};
      copy_string(comp_temp, sizeof(comp_temp), rs->component_ids[0]);
      snprintf(rs->resources[0].resource_id,
               sizeof(rs->resources[0].resource_id), "res-%.30s", comp_temp);
      rs->resources[0].shared = false;
      rs->resource_count = 1;
    }

    const char *trig = json_string(it, "trigger");
    /* FIX 2026-10-14: trigger bisa berupa OBJECT
     * {type:"ONCE"/"INTERVAL"/"DAILY",...}. json_string() return NULL untuk
     * object, baca type dari dalam object. */
    char trig_type_buf[16] = {0};
    cJSON *trig_obj_check = cJSON_GetObjectItem(it, "trigger");
    if (!trig && trig_obj_check && cJSON_IsObject(trig_obj_check)) {
      const char *tt = json_string(trig_obj_check, "type");
      if (tt && tt[0]) {
        strncpy(trig_type_buf, tt, sizeof(trig_type_buf) - 1);
        trig = trig_type_buf;
      }
    }
    const char *time_str = json_string(it, "time");
    if (!time_str || !time_str[0]) {
      cJSON *trig_obj = cJSON_GetObjectItem(it, "trigger");
      if (trig_obj && cJSON_IsObject(trig_obj)) {
        time_str = json_string(trig_obj, "time");
        if (!time_str || !time_str[0]) {
          time_str = json_string(trig_obj, "startTime");
        }
      }
    }
    if (!time_str || !time_str[0]) {
      time_str = json_string(it, "startTime");
    }

    int32_t dur_sec = (int32_t)json_i64(it, "durationSec", 0);
    if (dur_sec <= 0) {
      cJSON *params = cJSON_GetObjectItem(it, "parameters");
      if (params && cJSON_IsObject(params)) {
        dur_sec = (int32_t)json_i64(params, "durationSec", 0);
      }
    }
    if (dur_sec <= 0) {
      double dur_min = 0;
      cJSON *dm = cJSON_GetObjectItem(it, "durationMin");
      if (dm && cJSON_IsNumber(dm))
        dur_min = dm->valuedouble;
      if (dur_min <= 0) {
        cJSON *params = cJSON_GetObjectItem(it, "parameters");
        if (params && cJSON_IsObject(params)) {
          cJSON *pdm = cJSON_GetObjectItem(params, "durationMin");
          if (pdm && cJSON_IsNumber(pdm))
            dur_min = pdm->valuedouble;
        }
      }
      if (dur_min > 0)
        dur_sec = (int32_t)(dur_min * 60.0 + 0.5);
    }
    /* Parse to-time / endTime if explicit stop time is specified (e.g. time:
     * "06:00", to-time: "06:01") AND no explicit duration was provided,
     * and schedule is NOT an interval schedule (where endTime represents recurrence window end). */
    bool is_interval_sched = (trig && strcasecmp(trig, "interval") == 0);
    if (!is_interval_sched && dur_sec <= 0) {
      const char *to_time = json_string(it, "to-time");
      if (!to_time || !to_time[0])
        to_time = json_string(it, "toTime");
      if (!to_time || !to_time[0])
        to_time = json_string(it, "endTime");
      if (to_time && to_time[0] && time_str && time_str[0]) {
        unsigned int sh = 0, sm = 0, eh = 0, em = 0;
        if (sscanf(time_str, "%u:%u", &sh, &sm) == 2 &&
            sscanf(to_time, "%u:%u", &eh, &em) == 2) {
          int start_sec = (sh % 24) * 3600 + (sm % 60) * 60;
          int end_sec = (eh % 24) * 3600 + (em % 60) * 60;
          int diff = end_sec - start_sec;
          if (diff > 0) {
            dur_sec = diff;
          }
        }
      }
    }
    if (dur_sec <= 0)
      dur_sec = 60;
    rs->duration_sec = dur_sec;

    /* Parse days of week: support days array, daysOfWeek number/array */
    uint8_t dow_mask = 0;
    cJSON *days_arr = cJSON_GetObjectItem(it, "days");
    if (!days_arr)
      days_arr = cJSON_GetObjectItem(it, "daysOfWeek");
    if (days_arr && cJSON_IsArray(days_arr) &&
        cJSON_GetArraySize(days_arr) > 0) {
      int num_days = cJSON_GetArraySize(days_arr);
      for (int d = 0; d < num_days; d++) {
        cJSON *de = cJSON_GetArrayItem(days_arr, d);
        if (de && cJSON_IsString(de) && de->valuestring) {
          const char *ds = de->valuestring;
          if (strncasecmp(ds, "sun", 3) == 0 || strncasecmp(ds, "min", 3) == 0)
            dow_mask |= (1 << 0);
          else if (strncasecmp(ds, "mon", 3) == 0 ||
                   strncasecmp(ds, "sen", 3) == 0)
            dow_mask |= (1 << 1);
          else if (strncasecmp(ds, "tue", 3) == 0 ||
                   strncasecmp(ds, "sel", 3) == 0)
            dow_mask |= (1 << 2);
          else if (strncasecmp(ds, "wed", 3) == 0 ||
                   strncasecmp(ds, "rab", 3) == 0)
            dow_mask |= (1 << 3);
          else if (strncasecmp(ds, "thu", 3) == 0 ||
                   strncasecmp(ds, "kam", 3) == 0)
            dow_mask |= (1 << 4);
          else if (strncasecmp(ds, "fri", 3) == 0 ||
                   strncasecmp(ds, "jum", 3) == 0)
            dow_mask |= (1 << 5);
          else if (strncasecmp(ds, "sat", 3) == 0 ||
                   strncasecmp(ds, "sab", 3) == 0)
            dow_mask |= (1 << 6);
        } else if (de && cJSON_IsNumber(de)) {
          int dn = de->valueint;
          if (dn >= 0 && dn <= 6)
            dow_mask |= (1 << dn);
        }
      }
    } else if (days_arr && cJSON_IsNumber(days_arr)) {
      dow_mask = (uint8_t)days_arr->valueint;
    }
    rs->days_of_week = dow_mask ? dow_mask : 127;

    if (trig && strcasecmp(trig, "interval") == 0) {
      rs->type = SCHED_TYPE_INTERVAL;
      rs->interval_min = json_u32(it, "intervalMin", 0);
      /* FIX 2026-10-14: baca intervalMin dari dalam object trigger bila ada */
      if (rs->interval_min == 0 && trig_obj_check &&
          cJSON_IsObject(trig_obj_check)) {
        rs->interval_min = json_u32(trig_obj_check, "intervalMin", 0);
      }
      if (rs->interval_min == 0) {
        cJSON *params = cJSON_GetObjectItem(it, "parameters");
        if (params && cJSON_IsObject(params)) {
          rs->interval_min = json_u32(params, "intervalMin", 0);
        }
      }
      if (rs->interval_min == 0)
        rs->interval_min = 60;
      if (time_str && strchr(time_str, ':')) {
        unsigned int h = 0, m = 0;
        sscanf(time_str, "%u:%u", &h, &m);
        rs->hour = (uint8_t)(h % 24);
        rs->minute = (uint8_t)(m % 60);
      } else if (trig_obj_check && cJSON_IsObject(trig_obj_check)) {
        const char *st = json_string(trig_obj_check, "startTime");
        if (st && strchr(st, ':')) {
          unsigned int h = 0, m = 0;
          sscanf(st, "%u:%u", &h, &m);
          rs->hour = (uint8_t)(h % 24);
          rs->minute = (uint8_t)(m % 60);
        }
      }
      const char *end_time_str = json_string(it, "endTime");
      if (!end_time_str) end_time_str = json_string(it, "end_time");
      if (!end_time_str && trig_obj_check && cJSON_IsObject(trig_obj_check)) {
        end_time_str = json_string(trig_obj_check, "endTime");
        if (!end_time_str) end_time_str = json_string(trig_obj_check, "end_time");
      }
      if (!end_time_str) {
        cJSON *params = cJSON_GetObjectItem(it, "parameters");
        if (params && cJSON_IsObject(params)) {
          end_time_str = json_string(params, "endTime");
          if (!end_time_str) end_time_str = json_string(params, "end_time");
        }
      }
      if (end_time_str && strchr(end_time_str, ':')) {
        unsigned int eh = 0, em = 0;
        if (sscanf(end_time_str, "%u:%u", &eh, &em) == 2) {
          rs->has_end_time = true;
          rs->end_hour = (uint8_t)(eh % 24);
          rs->end_minute = (uint8_t)(em % 60);
        }
      }
    } else if (trig && strcasecmp(trig, "once") == 0) {
      rs->type = SCHED_TYPE_ONCE;
      /* FIX 2026-10-14: baca timestamp dari dalam object trigger bila ada */
      int64_t ts = json_i64(it, "timestamp", 0);
      if (ts == 0 && trig_obj_check && cJSON_IsObject(trig_obj_check)) {
        ts = json_i64(trig_obj_check, "timestamp", 0);
      }
      rs->once_timestamp = normalize_epoch_seconds(ts);
    } else {
      rs->type = SCHED_TYPE_DAILY;
      if (time_str && strchr(time_str, ':')) {
        unsigned int h = 0, m = 0;
        sscanf(time_str, "%u:%u", &h, &m);
        rs->hour = (uint8_t)(h % 24);
        rs->minute = (uint8_t)(m % 60);
      } else {
        cJSON *trig_obj = cJSON_GetObjectItem(it, "trigger");
        rs->hour = (uint8_t)json_u32(
            it, "hour", trig_obj ? json_u32(trig_obj, "hour", 0) : 0);
        rs->minute = (uint8_t)json_u32(
            it, "minute", trig_obj ? json_u32(trig_obj, "minute", 0) : 0);
      }
    }

    const char *mp = json_string(it, "missedPolicy");
    if (!mp || !mp[0])
      mp = json_string(it, "missedRunPolicy");
    copy_string(rs->missed_policy, sizeof(rs->missed_policy),
                (mp && strcasecmp(mp, "execute") == 0) ? "EXECUTE" : "SKIP");
    rs->recovery_window_sec = json_u32(it, "recoveryWindowSec", 7200);
    if (rs->recovery_window_sec == 0)
      rs->recovery_window_sec = 7200;

    rs->priority = json_u32(it, "priority", 100);

    cJSON *mlt = cJSON_GetObjectItem(it, "mixingLeadTimeMinutes");
    if (!mlt)
      mlt = cJSON_GetObjectItem(it, "mixingLeadTimeMin");
    rs->mixing_lead_time_min =
        (mlt && cJSON_IsNumber(mlt)) ? (uint16_t)mlt->valueint : 0;

    cJSON *prm_link = cJSON_GetObjectItem(it, "parameters");
    const char *lsid = json_string(it, "linkedScheduleId");
    if (!lsid && prm_link && cJSON_IsObject(prm_link)) {
      lsid = json_string(prm_link, "linkedScheduleId");
    }
    if (lsid && lsid[0]) {
      copy_string(rs->linked_schedule_id, sizeof(rs->linked_schedule_id), lsid);
    }
    const char *tft = json_string(it, "targetFertigationTime");
    if (!tft && prm_link && cJSON_IsObject(prm_link)) {
      tft = json_string(prm_link, "targetFertigationTime");
    }
    if (tft && tft[0]) {
      copy_string(rs->target_fertigation_time, sizeof(rs->target_fertigation_time), tft);
    }

    fresh_count++;
  }

  cJSON_Delete(root);

  reset_runtime_from_new_set(fresh, fresh_count);
  ESP_LOGI(TAG,
           "Synchronized %u schedule intent(s) from SPIFFS into active runtime "
           "scheduler",
           (unsigned)fresh_count);

  purge_disabled_or_removed_schedules_from_queue_locked();

  time_t now = time(NULL);
  if (local_clock_valid(now)) {
    materialize_today_schedule(now);
    try_enqueue_pending_preparations(now);
  }

  free(fresh);
  return ESP_OK;
}

esp_err_t scheduler_sync_intents(void) {
  if (!s_mutex)
    return ESP_ERR_INVALID_STATE;
  if (xSemaphoreTake(s_mutex, portMAX_DELAY) != pdTRUE)
    return ESP_FAIL;
  esp_err_t err = sync_intents_locked();
  xSemaphoreGive(s_mutex);
  return err;
}

esp_err_t scheduler_get_compiled_json(char *out_buf, size_t max_len,
                                      size_t *out_len) {
  if (!out_buf || max_len == 0)
    return ESP_ERR_INVALID_ARG;
  esp_err_t err = load_compiled_runtime_json(out_buf, max_len, out_len);
  if (err == ESP_OK && out_len && *out_len > 0) {
    return ESP_OK;
  }
  if (s_runtime_count > 0 && s_mutex) {
    if (xSemaphoreTake(s_mutex, pdMS_TO_TICKS(500)) == pdTRUE) {
      cJSON *root = cJSON_CreateObject();
      const system_storage_state_t *storage = storage_mgr_get_state();
      cJSON_AddNumberToObject(root, "configurationVersion",
                              storage ? storage->config_version : 0);
      cJSON *arr = cJSON_AddArrayToObject(root, "compiled");
      for (size_t i = 0; i < s_runtime_count; i++) {
        runtime_schedule_t *rs = &s_runtime[i];
        if (!rs->valid)
          continue;
        cJSON *item = cJSON_CreateObject();
        cJSON_AddStringToObject(item, "scheduleId", rs->schedule_id);
        cJSON_AddStringToObject(item, "compiledId", rs->compiled_id);
        cJSON_AddStringToObject(item, "complexId", rs->complex_id);
        if (rs->gh_id[0])
          cJSON_AddStringToObject(item, "ghId", rs->gh_id);
        cJSON_AddStringToObject(item, "action", rs->action);
        cJSON_AddNumberToObject(item, "priority", rs->priority);
        cJSON_AddStringToObject(item, "status", "ACTIVE");

        cJSON *trig = cJSON_AddObjectToObject(item, "trigger");
        if (rs->type == SCHED_TYPE_INTERVAL) {
          cJSON_AddStringToObject(trig, "type", "INTERVAL");
          cJSON_AddNumberToObject(trig, "intervalMin", rs->interval_min);
          char st_buf[16];
          snprintf(st_buf, sizeof(st_buf), "%02u:%02u", (unsigned)rs->hour, (unsigned)rs->minute);
          cJSON_AddStringToObject(trig, "startTime", st_buf);
          if (rs->has_end_time) {
            char et_buf[16];
            snprintf(et_buf, sizeof(et_buf), "%02u:%02u", (unsigned)rs->end_hour, (unsigned)rs->end_minute);
            cJSON_AddStringToObject(trig, "endTime", et_buf);
          }
        } else if (rs->type == SCHED_TYPE_ONCE) {
          cJSON_AddStringToObject(trig, "type", "ONCE");
          cJSON_AddNumberToObject(trig, "timestamp",
                                  (double)rs->once_timestamp);
        } else {
          cJSON_AddStringToObject(trig, "type", "DAILY");
          cJSON_AddNumberToObject(trig, "hour", rs->hour);
          cJSON_AddNumberToObject(trig, "minute", rs->minute);
          cJSON_AddNumberToObject(trig, "daysOfWeek", rs->days_of_week);
        }

        cJSON *params = cJSON_AddObjectToObject(item, "parameters");
        cJSON_AddNumberToObject(params, "durationSec", rs->duration_sec);

        if (rs->component_count > 0) {
          cJSON *comps = cJSON_AddArrayToObject(item, "componentIds");
          for (size_t c = 0; c < rs->component_count; c++) {
            cJSON_AddItemToArray(comps,
                                 cJSON_CreateString(rs->component_ids[c]));
          }
        }
        cJSON_AddItemToArray(arr, item);
      }
      xSemaphoreGive(s_mutex);
      char *printed = cJSON_PrintUnformatted(root);
      cJSON_Delete(root);
      if (printed) {
        size_t slen = strlen(printed);
        if (slen < max_len) {
          memcpy(out_buf, printed, slen + 1);
          if (out_len)
            *out_len = slen;
          free(printed);
          return ESP_OK;
        }
        free(printed);
      }
    }
  }
  return err;
}

esp_err_t scheduler_clear_compiled(void) {
  if (!s_mutex)
    return ESP_ERR_INVALID_STATE;
  if (xSemaphoreTake(s_mutex, portMAX_DELAY) != pdTRUE)
    return ESP_FAIL;
  nvs_handle_t handle;
  esp_err_t err = nvs_open(NVS_NAMESPACE, NVS_READWRITE, &handle);
  if (err == ESP_OK) {
    err = nvs_erase_key(handle, NVS_KEY_COMPILED);
    if (err == ESP_ERR_NVS_NOT_FOUND)
      err = ESP_OK;
    if (err == ESP_OK)
      err = nvs_commit(handle);
    nvs_close(handle);
  }
  if (err == ESP_OK) {
    time_t clr_now = time(NULL);
    struct tm tm_clr;
    bool clr_clock_ok = local_clock_valid(clr_now) && (localtime_r(&clr_now, &tm_clr) != NULL);

    memset(s_runtime, 0, sizeof(s_runtime));
    s_runtime_count = 0;
    memset(s_resource_locks, 0, sizeof(s_resource_locks));

    /* Preserve completed markers from today so clearing compiled plans does not replay finished runs */
    for (size_t i = 0; i < MAX_COMPILED_SCHEDULES; ++i) {
      if (!s_markers[i].valid) continue;
      bool keep_marker = false;
      if (s_markers[i].state == MARKER_COMPLETE && s_markers[i].last_occurrence_timestamp > 0) {
        if (clr_clock_ok) {
          time_t m_ts = (time_t)s_markers[i].last_occurrence_timestamp;
          struct tm tm_m;
          if (localtime_r(&m_ts, &tm_m) && tm_m.tm_yday == tm_clr.tm_yday && tm_m.tm_year == tm_clr.tm_year) {
            keep_marker = true;
          }
        } else {
          keep_marker = true;
        }
      }
      if (!keep_marker) {
        memset(&s_markers[i], 0, sizeof(s_markers[i]));
      }
    }
    (void)persist_markers_from_buffer(s_markers);

    /* Preserve completed occurrences from today */
    size_t kept_occ = 0;
    for (size_t i = 0; i < s_today_occurrence_count; ++i) {
      if (s_today_occurrences[i].state == OCC_STATE_COMPLETED) {
        if (kept_occ != i) {
          s_today_occurrences[kept_occ] = s_today_occurrences[i];
        }
        kept_occ++;
      }
    }
    s_today_occurrence_count = kept_occ;
    if (kept_occ < MAX_TODAY_OCCURRENCES) {
      memset(&s_today_occurrences[kept_occ], 0,
             sizeof(today_occurrence_t) * (MAX_TODAY_OCCURRENCES - kept_occ));
    }

    memset(s_dosing_queue, 0, sizeof(s_dosing_queue));
    s_dosing_queue_count = 0;
    // Resynchronize from authoritative schedule intents so the autonomous
    // controller continues running
    (void)sync_intents_locked();
  }
  xSemaphoreGive(s_mutex);
  return err;
}

esp_err_t scheduler_clear_all_intents_and_compiled(void) {
  if (!s_mutex)
    return ESP_ERR_INVALID_STATE;
  if (xSemaphoreTake(s_mutex, portMAX_DELAY) != pdTRUE)
    return ESP_FAIL;

  /* 1. Unlink schedule intents from SPIFFS */
  (void)unlink(SPIFFS_SCHEDULE_INTENTS_FILE);

  /* 2. Clear markers from SPIFFS and NVS */
  (void)unlink(SPIFFS_SCHEDULE_MARKERS_FILE);
  (void)unlink(SPIFFS_SCHEDULE_MARKERS_TMP_FILE);
  nvs_handle_t handle;
  if (nvs_open(NVS_NAMESPACE, NVS_READWRITE, &handle) == ESP_OK) {
    (void)nvs_erase_key(handle, NVS_KEY_COMPILED);
    (void)nvs_erase_key(handle, NVS_KEY_MARKERS);
    (void)nvs_erase_key(handle, "sched_intents");
    (void)nvs_commit(handle);
    nvs_close(handle);
  }

  /* 3. Reset all RAM runtime structures */
  memset(s_runtime, 0, sizeof(s_runtime));
  s_runtime_count = 0;
  memset(s_resource_locks, 0, sizeof(s_resource_locks));
  memset(s_markers, 0, sizeof(s_markers));
  memset(s_today_occurrences, 0, sizeof(s_today_occurrences));
  s_today_occurrence_count = 0;
  memset(s_dosing_queue, 0, sizeof(s_dosing_queue));
  s_dosing_queue_count = 0;
  s_daily_trigger_completed_yday = -1;
  s_daily_trigger_completed_year = -1;

  /* 4. Discard any in-flight or prepared batch in fertigation_mgr */
  (void)fertigation_mgr_cancel_batch();
  (void)fertigation_mgr_discard();
  (void)fertigation_mgr_acknowledge_delivery(NULL, NULL);

  xSemaphoreGive(s_mutex);
  ESP_LOGI(TAG, "All schedule intents, compiled schedules, today occurrences, "
                "and queues cleared!");
  return ESP_OK;
}

static inline bool sched_intent_id_matches(const char *candidate, const char *id1, const char *id2) {
  if (!candidate || !candidate[0]) return false;
  if (id1 && id1[0] && strcmp(candidate, id1) == 0) return true;
  if (id2 && id2[0] && strcmp(candidate, id2) == 0) return true;
  return false;
}

esp_err_t scheduler_purge_occurrences_for_schedule(const char *schedule_id, const char *linked_id) {
  if (!schedule_id || !schedule_id[0]) return ESP_ERR_INVALID_ARG;
  if (!s_mutex) return ESP_ERR_INVALID_STATE;
  if (xSemaphoreTake(s_mutex, pdMS_TO_TICKS(1000)) != pdTRUE) return ESP_FAIL;

  ESP_LOGI(TAG, "Super-user purge: purging occurrences, queues, and locks for schedule '%s' (linked='%s')",
           schedule_id, (linked_id && linked_id[0]) ? linked_id : "none");

  char comp_id1[80] = {0};
  char comp_id2[80] = {0};
  if (schedule_id && schedule_id[0]) snprintf(comp_id1, sizeof(comp_id1), "int-%s", schedule_id);
  if (linked_id && linked_id[0]) snprintf(comp_id2, sizeof(comp_id2), "int-%s", linked_id);

  /* 1. Purge unstarted/pending entries from dosing queue */
  size_t q_idx = 0;
  while (q_idx < s_dosing_queue_count) {
    dosing_queue_entry_t *q = &s_dosing_queue[q_idx];
    if (sched_intent_id_matches(q->schedule_id, schedule_id, linked_id)) {
      char cancel_cmd_id[48];
      snprintf(cancel_cmd_id, sizeof(cancel_cmd_id), "cmd-%.30s", q->queue_id);
      (void)command_mgr_cancel(cancel_cmd_id);
      for (size_t k = q_idx + 1; k < s_dosing_queue_count; k++) {
        s_dosing_queue[k - 1] = s_dosing_queue[k];
      }
      s_dosing_queue_count--;
    } else {
      q_idx++;
    }
  }

  /* 2. Purge uncompleted today occurrences */
  size_t occ_idx = 0;
  while (occ_idx < s_today_occurrence_count) {
    today_occurrence_t *occ = &s_today_occurrences[occ_idx];
    if (sched_intent_id_matches(occ->schedule_id, schedule_id, linked_id)) {
      if (occ->state != OCC_STATE_COMPLETED) {
        for (size_t k = occ_idx + 1; k < s_today_occurrence_count; k++) {
          s_today_occurrences[k - 1] = s_today_occurrences[k];
        }
        s_today_occurrence_count--;
        continue;
      }
    }
    occ_idx++;
  }

  /* 3. Invalidate resource locks belonging to this schedule */
  for (size_t i = 0; i < MAX_RUNTIME_RESOURCES; ++i) {
    if (s_resource_locks[i].valid) {
      if ((schedule_id && strcmp(s_resource_locks[i].exclusive_owner, schedule_id) == 0) ||
          (linked_id && linked_id[0] && strcmp(s_resource_locks[i].exclusive_owner, linked_id) == 0) ||
          (comp_id1[0] && strcmp(s_resource_locks[i].exclusive_owner, comp_id1) == 0) ||
          (comp_id2[0] && strcmp(s_resource_locks[i].exclusive_owner, comp_id2) == 0)) {
        s_resource_locks[i].valid = false;
        memset(&s_resource_locks[i], 0, sizeof(s_resource_locks[i]));
      }
    }
  }

  /* 4. Invalidate markers */
  for (size_t i = 0; i < MAX_COMPILED_SCHEDULES; i++) {
    if (s_markers[i].valid) {
      if ((comp_id1[0] && strcmp(s_markers[i].compiled_id, comp_id1) == 0) ||
          (comp_id2[0] && strcmp(s_markers[i].compiled_id, comp_id2) == 0)) {
        s_markers[i].valid = false;
        memset(&s_markers[i], 0, sizeof(s_markers[i]));
      }
    }
  }

  /* 5. Stop and discard active physical batch if currently executing */
  s_scheduled_mixing_abort_requested = true;
  s_mixing_running = false;
  (void)actuator_hal_request_component("pump_submersible", false, ACTUATOR_SOURCE_MANUAL, "purge_schedule");
  (void)actuator_hal_request_component("pump_dosing_a", false, ACTUATOR_SOURCE_MANUAL, "purge_schedule");
  (void)actuator_hal_request_component("pump_dosing_b", false, ACTUATOR_SOURCE_MANUAL, "purge_schedule");
  (void)actuator_hal_request_component("pump_mixing", false, ACTUATOR_SOURCE_MANUAL, "purge_schedule");
  (void)actuator_hal_release_component("pump_submersible", ACTUATOR_OWNER_SCHEDULER);
  (void)actuator_hal_release_component("pump_dosing_a", ACTUATOR_OWNER_SCHEDULER);
  (void)actuator_hal_release_component("pump_dosing_b", ACTUATOR_OWNER_SCHEDULER);
  (void)actuator_hal_release_component("pump_mixing", ACTUATOR_OWNER_SCHEDULER);
  (void)mixing_pool_delete();
  fertigation_mgr_set_recovery_required(false);

  fertigation_state_t f_st = fertigation_mgr_get_state();
  if (f_st != FERT_STATE_IDLE && f_st != FERT_STATE_COMPLETE &&
      f_st != FERT_STATE_FAULTED && f_st != FERT_STATE_ABORTED) {
    (void)fertigation_mgr_cancel_batch();
    (void)fertigation_mgr_discard();
  }

  xSemaphoreGive(s_mutex);
  return ESP_OK;
}

static scheduler_resource_lock_t *find_resource_lock(const char *resource_id) {
  if (!resource_id || !resource_id[0])
    return NULL;
  for (size_t i = 0; i < MAX_RUNTIME_RESOURCES; ++i) {
    if (s_resource_locks[i].valid &&
        strcmp(s_resource_locks[i].resource_id, resource_id) == 0)
      return &s_resource_locks[i];
  }
  return NULL;
}

static scheduler_resource_lock_t *find_free_resource_lock(void) {
  for (size_t i = 0; i < MAX_RUNTIME_RESOURCES; ++i) {
    if (!s_resource_locks[i].valid)
      return &s_resource_locks[i];
  }
  return NULL;
}

static bool resource_conflicts(const runtime_schedule_t *candidate) {
  if (!candidate)
    return true;
  for (size_t i = 0; i < candidate->resource_count; ++i) {
    const resource_claim_t *claim = &candidate->resources[i];
    scheduler_resource_lock_t *lock = find_resource_lock(claim->resource_id);
    if (!lock)
      continue;
    if (claim->shared) {
      if (lock->exclusive_owner[0])
        return true;
    } else if (lock->exclusive_owner[0] || lock->shared_count > 0) {
      return true;
    }
  }
  return false;
}

static bool acquire_resource_locks(const runtime_schedule_t *candidate) {
  if (!candidate || resource_conflicts(candidate))
    return false;

  for (size_t i = 0; i < candidate->resource_count; ++i) {
    const resource_claim_t *claim = &candidate->resources[i];
    scheduler_resource_lock_t *lock = find_resource_lock(claim->resource_id);
    if (!lock) {
      lock = find_free_resource_lock();
      if (!lock)
        return false;
      memset(lock, 0, sizeof(*lock));
      lock->valid = true;
      copy_string(lock->resource_id, sizeof(lock->resource_id),
                  claim->resource_id);
    }
    if (claim->shared) {
      lock->shared_count++;
    } else {
      copy_string(lock->exclusive_owner, sizeof(lock->exclusive_owner),
                  candidate->owner_id);
    }
  }
  return true;
}

static void release_resource_locks(const runtime_schedule_t *owner) {
  if (!owner)
    return;
  for (size_t i = 0; i < owner->resource_count; ++i) {
    const resource_claim_t *claim = &owner->resources[i];
    scheduler_resource_lock_t *lock = find_resource_lock(claim->resource_id);
    if (!lock)
      continue;
    if (claim->shared) {
      if (lock->shared_count > 0)
        lock->shared_count--;
    } else if (strcmp(lock->exclusive_owner, owner->owner_id) == 0) {
      lock->exclusive_owner[0] = '\0';
    }
    if (lock->shared_count == 0 && !lock->exclusive_owner[0])
      memset(lock, 0, sizeof(*lock));
  }
}

static bool schedule_day_selected(const runtime_schedule_t *sched,
                                  const struct tm *tm_value) {
  return sched && tm_value &&
         (sched->days_of_week & (uint8_t)(1U << tm_value->tm_wday)) != 0;
}

static time_t daily_occurrence_at_or_before(const runtime_schedule_t *sched,
                                            time_t now, bool *selected) {
  struct tm local_now;
  if (!sched || !localtime_r(&now, &local_now))
    return 0;
  for (int days_back = 0; days_back <= 7; ++days_back) {
    struct tm candidate = local_now;
    candidate.tm_hour = sched->hour;
    candidate.tm_min = sched->minute;
    candidate.tm_sec = 0;
    candidate.tm_mday -= days_back;
    time_t ts = mktime(&candidate);
    if (ts <= now && schedule_day_selected(sched, &candidate)) {
      if (selected)
        *selected = true;
      return ts;
    }
  }
  if (selected)
    *selected = false;
  return 0;
}

static bool occurrence_is_due(runtime_schedule_t *sched, time_t now,
                              int64_t *occurrence, bool *missed) {
  if (!sched || !occurrence || !missed)
    return false;
  *occurrence = 0;
  *missed = false;
  if (!local_clock_valid(now))
    return false;

  if (sched->type == SCHED_TYPE_ONCE) {
    const int64_t ts = sched->once_timestamp > 0
                           ? sched->once_timestamp
                           : (int64_t)sched->start_timestamp;
    if (ts <= 0 || (sched->last_occurrence_timestamp >= ts))
      return false;
    if ((int64_t)now >= ts) {
      *occurrence = ts;
      *missed = ((int64_t)now - ts) >= 60;
      return true;
    }
    return false;
  }

  if (sched->type == SCHED_TYPE_DAILY) {
    bool selected = false;
    const time_t ts = daily_occurrence_at_or_before(sched, now, &selected);
    if (!selected || ts <= 0)
      return false;
    if ((int64_t)ts < (int64_t)sched->start_timestamp)
      return false;
    if (sched->last_occurrence_timestamp >= (int64_t)ts)
      return false;
    *occurrence = ts;
    *missed = ((int64_t)now - (int64_t)ts) >= 60;
    return true;
  }

  const int64_t interval_sec = (int64_t)sched->interval_min * 60;
  if (interval_sec <= 0)
    return false;
  int64_t candidate = sched->last_execution_timestamp > 0
                          ? sched->last_execution_timestamp + interval_sec
                          : (int64_t)sched->start_timestamp;
  if (candidate <= 0 || (int64_t)now < candidate)
    return false;
  *occurrence = candidate;
  *missed = ((int64_t)now - candidate) >= 1;
  return true;
}

static void marker_update(runtime_schedule_t *sched, marker_state_t state,
                          int64_t occurrence, int64_t execution,
                          const char *command_id) {
  int idx = find_marker(sched->compiled_id);
  if (idx < 0)
    idx = find_free_marker();
  if (idx < 0)
    return;
  scheduler_marker_t *m = &s_markers[idx];
  uint32_t cfg_ver = storage_mgr_get_state()->config_version;
  int64_t occ_ts =
      occurrence > 0 ? occurrence : sched->last_occurrence_timestamp;
  int64_t exec_ts =
      execution > 0 ? execution : sched->last_execution_timestamp;
  int64_t pend_ts =
      sched->pending ? sched->pending_occurrence_timestamp : 0;
  const char *cmd_str =
      (command_id && command_id[0]) ? command_id : sched->current_command_id;

  /* Terminal state protection: never downgrade an already-COMPLETED marker for
   * the exact same occurrence timestamp into SKIPPED or MISSED. */
  if (m->valid == 1 && m->state == (uint8_t)MARKER_COMPLETE &&
      m->last_occurrence_timestamp == occ_ts && state != MARKER_COMPLETE) {
    ESP_LOGW(TAG,
             "Refusing to downgrade completed marker for '%s' (occ=%lld) to state %d",
             sched->compiled_id, (long long)occ_ts, (int)state);
    return;
  }

  /* Preserve same-day interval completion bitmask in m->reserved (bits 0..15) */
  uint16_t interval_mask = 0;
  if (m->valid == 1 && m->last_occurrence_timestamp > 0 && occ_ts > 0) {
    time_t prev_t = (time_t)m->last_occurrence_timestamp;
    time_t cur_t = (time_t)occ_ts;
    struct tm tm_prev, tm_cur;
    if (localtime_r(&prev_t, &tm_prev) && localtime_r(&cur_t, &tm_cur) &&
        tm_prev.tm_yday == tm_cur.tm_yday && tm_prev.tm_year == tm_cur.tm_year) {
      interval_mask = m->reserved;
    }
  }
  if (sched->type == SCHED_TYPE_INTERVAL && sched->interval_min > 0 &&
      state == MARKER_COMPLETE && occ_ts > 0) {
    time_t cur_t = (time_t)occ_ts;
    struct tm tm_sod;
    if (localtime_r(&cur_t, &tm_sod)) {
      tm_sod.tm_hour = (sched->hour <= 23) ? sched->hour : 0;
      tm_sod.tm_min = (sched->minute <= 59) ? sched->minute : 0;
      tm_sod.tm_sec = 0;
      int64_t sod_ts = (int64_t)mktime(&tm_sod);
      int64_t step_sec = (int64_t)sched->interval_min * 60;
      if (occ_ts >= sod_ts && step_sec > 0) {
        int64_t step_idx = (occ_ts - sod_ts) / step_sec;
        if (step_idx >= 0 && step_idx < 16) {
          interval_mask |= (uint16_t)(1U << step_idx);
        }
      }
    }
  }

  if (m->valid == 1 && m->state == (uint8_t)state &&
      m->reserved == interval_mask &&
      m->configuration_version == cfg_ver &&
      m->last_occurrence_timestamp == occ_ts &&
      m->last_execution_timestamp == exec_ts &&
      m->pending_occurrence_timestamp == pend_ts &&
      strcmp(m->compiled_id, sched->compiled_id) == 0 &&
      strncmp(m->command_id, cmd_str ? cmd_str : "", sizeof(m->command_id) - 1) == 0) {
    sched->marker_state = state;
    return;
  }

  memset(m, 0, sizeof(*m));
  m->valid = 1;
  m->state = (uint8_t)state;
  m->reserved = interval_mask;
  copy_string(m->compiled_id, sizeof(m->compiled_id), sched->compiled_id);
  m->configuration_version = cfg_ver;
  m->last_occurrence_timestamp = occ_ts;
  m->last_execution_timestamp = exec_ts;
  m->pending_occurrence_timestamp = pend_ts;
  copy_string(m->command_id, sizeof(m->command_id), cmd_str ? cmd_str : "");

  // RC-1: Jangan panggil persist_markers() (NVS write 100-500ms) di dalam
  // s_mutex. Set flag persist pending secara atomik dan kirim notifikasi ke
  // marker_persist_task yang akan melakukan NVS write di luar s_mutex.
  portENTER_CRITICAL(&s_marker_spinlock);
  s_marker_persist_pending = true;
  portEXIT_CRITICAL(&s_marker_spinlock);
  if (s_marker_persist_task_handle) {
    xTaskNotifyGive(s_marker_persist_task_handle);
  }

  sched->marker_state = state;
}

static void build_command_id(const runtime_schedule_t *sched,
                             int64_t occurrence, char out[40]) {
  const uint32_t hash = stable_hash(sched->compiled_id);
  snprintf(out, 40, "sch-%08lx-%lld", (unsigned long)hash,
           (long long)occurrence);
}

static esp_err_t dispatch_runtime_schedule(runtime_schedule_t *sched,
                                           int64_t occurrence, time_t now) {
  if (!sched)
    return ESP_ERR_INVALID_ARG;
  if (!safety_monitor_allows_scheduler())
    return ESP_ERR_INVALID_STATE;

  command_item_t *cmd = calloc(1, sizeof(command_item_t));
  if (!cmd)
    return ESP_ERR_NO_MEM;
  build_command_id(sched, occurrence, cmd->command_id);
  cmd->status = CMD_STATUS_PENDING;
  cmd->param_duration_sec = sched->duration_sec;
  cmd->param_raw_volume_ml = sched->raw_water_ml;
  cmd->configuration_version = storage_mgr_get_state()->config_version;
  copy_string(cmd->source, sizeof(cmd->source), "SCHEDULER");
  copy_string(cmd->target_complex_id, sizeof(cmd->target_complex_id),
              sched->complex_id);
  copy_string(cmd->target_gh_id, sizeof(cmd->target_gh_id), sched->gh_id);
  hw_component_info_t hinfo;
  if (sched->component_count > 0 &&
      hardware_registry_find_by_id(sched->component_ids[0], &hinfo) == ESP_OK &&
      hinfo.resource_id[0]) {
    copy_string(cmd->resource_id, sizeof(cmd->resource_id), hinfo.resource_id);
  }
  cmd->param_on = true;
  if (sched->component_count > 0)
    copy_string(cmd->component_id, sizeof(cmd->component_id),
                sched->component_ids[0]);
  cmd->submitted_at = (int64_t)now;

  if (strcmp(sched->action, "FERTIGATION") == 0 ||
      strcmp(sched->action, "MIXING") == 0) {
    if (!sched->fertigation_payload_json[0]) {
      free(cmd);
      return ESP_ERR_INVALID_ARG;
    }
    copy_string(cmd->fertigation_payload_json,
                sizeof(cmd->fertigation_payload_json),
                sched->fertigation_payload_json);
    cmd->type = CMD_TYPE_FERTIGATION_BATCH;
  } else if (strcmp(sched->action, "WATER_PUMP") == 0) {
    cmd->type = CMD_TYPE_COMPONENT_TIMED;
    if (!cmd->component_id[0]) {
      copy_string(cmd->component_id, sizeof(cmd->component_id), "pump_well");
    }
    cmd->param_duration_sec = sched->duration_sec;
  } else if (strcmp(sched->action, "FAN_TOGGLE") == 0) {
    cmd->type = CMD_TYPE_COMPONENT_TIMED;
  } else if (strcmp(sched->action, "LIGHTING_OFF") == 0 ||
             strcmp(sched->action, "LIGHT_OFF") == 0) {
    cmd->type = CMD_TYPE_COMPONENT_TIMED;
    cmd->param_on = false;
    if (!cmd->component_id[0]) {
      copy_string(cmd->component_id, sizeof(cmd->component_id), "gh_lighting");
    }
    cmd->param_duration_sec = 0;
  } else {
    free(cmd);
    return ESP_ERR_NOT_SUPPORTED;
  }

  /* Reserve the occurrence before submitting to the physical command queue so
   * a reboot or duplicate scheduler evaluation cannot generate a second ID. */
  sched->pending = true;
  sched->pending_occurrence_timestamp = occurrence;
  sched->current_command_id[0] = '\0';
  marker_update(sched, MARKER_PENDING, occurrence, 0, cmd->command_id);

  esp_err_t err = command_mgr_submit(cmd, NULL);
  if (err != ESP_OK) {
    /* Submission did not reach the command queue. Keep the occurrence pending
     * for the next evaluation rather than declaring it executed. */
    sched->marker_state = MARKER_PENDING;
    sched->pending = true;
    (void)marker_update(sched, MARKER_PENDING, sched->last_occurrence_timestamp,
                        sched->last_execution_timestamp, NULL);
    ESP_LOGE(TAG, "Schedule '%s' command_mgr_submit failed: %d",
             sched->schedule_id, err);
    free(cmd);
    return err;
  }

  sched->last_occurrence_timestamp = occurrence;
  sched->last_execution_timestamp = (int64_t)now;
  sched->pending = false;
  sched->pending_occurrence_timestamp = 0;
  sched->running = true;
  copy_string(sched->current_command_id, sizeof(sched->current_command_id),
              cmd->command_id);
  marker_update(sched, MARKER_RUNNING, occurrence, now, cmd->command_id);
  free(cmd);
  (void)event_mgr_log_command(
      LOG_LEVEL_INFO, "SCHEDULE_TRIGGERED",
      "Active schedule occurrence dispatched to command queue.",
      sched->current_command_id, sched->complex_id, sched->gh_id,
      sched->component_count > 0 ? sched->component_ids[0] : NULL,
      sched->resource_count > 0 ? sched->resources[0].resource_id : NULL,
      sched->configuration_version);
  if (strcmp(sched->action, "FERTIGATION") == 0 ||
      strcmp(sched->action, "MIXING") == 0) {
    (void)event_mgr_log_command(
        LOG_LEVEL_INFO, "MIXING_QUEUED",
        "Fertigation batch queued for execution.", sched->current_command_id,
        sched->complex_id, sched->gh_id,
        sched->component_count > 0 ? sched->component_ids[0] : NULL,
        sched->resource_count > 0 ? sched->resources[0].resource_id : NULL,
        sched->configuration_version);
  }
  ESP_LOGI(TAG,
           "Schedule '%s' dispatched: occurrence=%lld command=%s priority=%lu",
           sched->schedule_id, (long long)occurrence, sched->current_command_id,
           (unsigned long)sched->priority);
  return ESP_OK;
}

static runtime_schedule_t *find_schedule_by_id(const char *id) {
  if (!id || !id[0])
    return NULL;
  for (size_t i = 0; i < s_runtime_count; ++i) {
    if (strcmp(s_runtime[i].schedule_id, id) == 0 ||
        strcmp(s_runtime[i].compiled_id, id) == 0) {
      return &s_runtime[i];
    }
  }
  return NULL;
}

static void refresh_running_state(void) {
  bool changed = false;
  (void)changed;
  command_item_t *receipt = calloc(1, sizeof(command_item_t));
  if (!receipt)
    return;
  for (size_t i = 0; i < s_runtime_count; ++i) {
    runtime_schedule_t *sched = &s_runtime[i];
    if (!sched->running || !sched->current_command_id[0])
      continue;
    if (command_mgr_get(sched->current_command_id, receipt) != ESP_OK)
      continue;
    if (receipt->status == CMD_STATUS_COMPLETED ||
        receipt->status == CMD_STATUS_FAILED ||
        receipt->status == CMD_STATUS_REJECTED ||
        receipt->status == CMD_STATUS_CANCELLED) {
      release_resource_locks(sched);
      sched->running = false;
      marker_update(sched,
                    receipt->status == CMD_STATUS_COMPLETED ? MARKER_COMPLETE
                                                            : MARKER_SKIPPED,
                    sched->last_occurrence_timestamp,
                    sched->last_execution_timestamp, sched->current_command_id);
      changed = true;
      ESP_LOGI(TAG, "Schedule '%s' completed command=%s status=%d",
               sched->schedule_id, sched->current_command_id, receipt->status);

      if (receipt->status != CMD_STATUS_COMPLETED && sched->fallback_enabled &&
          sched->fallback_schedule_id[0]) {
        /* Anti-double-dosing: Never trigger fallback execution for FERTIGATION
         * or MIXING */
        if (strcmp(sched->action, "FERTIGATION") == 0 ||
            strcmp(sched->action, "MIXING") == 0) {
          ESP_LOGW(TAG,
                   "Anti-Double-Dosing: Fallback disabled for %s schedule '%s' "
                   "to eliminate double dosing",
                   sched->action, sched->schedule_id);
        } else {
          runtime_schedule_t *fb =
              find_schedule_by_id(sched->fallback_schedule_id);
          if (fb && !fb->running) {
            if (acquire_resource_locks(fb)) {
              time_t now_sec = time(NULL);
              esp_err_t fb_err =
                  dispatch_runtime_schedule(fb, (int64_t)now_sec, now_sec);
              if (fb_err != ESP_OK) {
                release_resource_locks(fb);
                ESP_LOGE(TAG, "Failed to dispatch fallback schedule '%s': %d",
                         fb->schedule_id, fb_err);
              } else {
                ESP_LOGW(
                    TAG,
                    "Triggered fallback schedule '%s' due to failure of '%s'",
                    fb->schedule_id, sched->schedule_id);
              }
            } else {
              ESP_LOGW(TAG,
                       "Could not acquire locks for fallback schedule '%s'",
                       fb->schedule_id);
            }
          }
        }
      }
    }
  }
  free(receipt);
}

static bool missed_policy_execute(const runtime_schedule_t *sched) {
  return sched && strcmp(sched->missed_policy, "EXECUTE") == 0;
}

static void mark_skipped(runtime_schedule_t *sched, int64_t occurrence,
                         const char *reason) {
  sched->last_occurrence_timestamp = occurrence;
  sched->pending = false;
  sched->pending_occurrence_timestamp = 0;
  marker_update(sched, MARKER_SKIPPED, occurrence, 0, "");
  (void)event_mgr_log_command(
      LOG_LEVEL_WARNING, "SCHEDULE_SKIPPED",
      reason ? reason : "Missed schedule skipped", sched->schedule_id,
      sched->complex_id, sched->gh_id,
      sched->component_count ? sched->component_ids[0] : NULL,
      sched->resource_count ? sched->resources[0].resource_id : NULL,
      sched->configuration_version);
}

static int compare_due_slots(const void *a, const void *b) {
  const runtime_schedule_t *const *sa = (const runtime_schedule_t *const *)a;
  const runtime_schedule_t *const *sb = (const runtime_schedule_t *const *)b;
  if ((*sa)->priority > (*sb)->priority)
    return -1;
  if ((*sa)->priority < (*sb)->priority)
    return 1;
  return strcmp((*sa)->schedule_id, (*sb)->schedule_id);
}

static bool is_gh_in_queue(const char *gh_id) {
  if (!gh_id || !gh_id[0])
    return false;
  for (size_t i = 0; i < s_dosing_queue_count; i++) {
    if (strcasecmp(s_dosing_queue[i].gh_id, gh_id) == 0 &&
        s_dosing_queue[i].state != QUEUE_STATE_COMPLETED &&
        s_dosing_queue[i].state != QUEUE_STATE_FAILED) {
      return true;
    }
  }
  return false;
}

static today_occurrence_t *
verify_batch_schedule_origin(const delivery_slot_t *slot) {
  if (!slot || !slot->occupied)
    return NULL;

  today_occurrence_t *cand = NULL;

  /* 1. Direct match by occurrence_id */
  if (slot->occurrence_id[0]) {
    for (size_t i = 0; i < s_today_occurrence_count; i++) {
      if (strcmp(s_today_occurrences[i].occurrence_id, slot->occurrence_id) ==
              0 &&
          strcasecmp(s_today_occurrences[i].gh_id, slot->gh_id) == 0) {
        cand = &s_today_occurrences[i];
        break;
      }
    }
  }

  /* 2. Direct match by batch_id */
  if (!cand && slot->batch_id[0]) {
    for (size_t i = 0; i < s_today_occurrence_count; i++) {
      if (strcmp(s_today_occurrences[i].batch_id, slot->batch_id) == 0 &&
          strcasecmp(s_today_occurrences[i].gh_id, slot->gh_id) == 0) {
        cand = &s_today_occurrences[i];
        break;
      }
    }
  }

  /* 3. Match by timestamp suffix in batch_id (e.g.
   * batch-gh-muii7dtg-1791961500) */
  if (!cand) {
    int64_t batch_ts = 0;
    const char *dash = strrchr(slot->batch_id, '-');
    if (dash) {
      batch_ts = atoll(dash + 1);
    }
    if (batch_ts > 0) {
      for (size_t i = 0; i < s_today_occurrence_count; i++) {
        if (strcasecmp(s_today_occurrences[i].gh_id, slot->gh_id) == 0 &&
            s_today_occurrences[i].scheduled_timestamp == batch_ts) {
          cand = &s_today_occurrences[i];
          break;
        }
      }
    }
  }

  /* 4. Match by schedule_id if unique for this GH today */
  if (!cand && slot->schedule_id[0]) {
    today_occurrence_t *candidate = NULL;
    int matches = 0;
    for (size_t i = 0; i < s_today_occurrence_count; i++) {
      if (strcasecmp(s_today_occurrences[i].gh_id, slot->gh_id) == 0 &&
          strcmp(s_today_occurrences[i].schedule_id, slot->schedule_id) == 0) {
        candidate = &s_today_occurrences[i];
        matches++;
      }
    }
    if (matches == 1) {
      cand = candidate;
    }
  }

  if (!cand)
    return NULL;

  /* If the candidate is a MIXING occurrence, resolve it to the paired
   * FERTIGATION occurrence */
  runtime_schedule_t *rs = find_schedule_by_id(cand->schedule_id);
  if (rs && strcmp(rs->action, "FERTIGATION") == 0) {
    return cand;
  }
  /* cand is MIXING: find the corresponding FERTIGATION occurrence for this GH
   */
  for (size_t i = 0; i < s_today_occurrence_count; i++) {
    if (strcasecmp(s_today_occurrences[i].gh_id, slot->gh_id) == 0) {
      runtime_schedule_t *frs =
          find_schedule_by_id(s_today_occurrences[i].schedule_id);
      if (frs && strcmp(frs->action, "FERTIGATION") == 0) {
        if (s_today_occurrences[i].scheduled_timestamp >=
            cand->scheduled_timestamp) {
          return &s_today_occurrences[i];
        }
      }
    }
  }

  return cand;
}

static bool is_gh_occupied(const char *gh_id) {
  if (!gh_id || !gh_id[0])
    return false;

  /* 1. Global Dosing Queue membership check */
  if (is_gh_in_queue(gh_id)) {
    return true;
  }

  /* 2. Today's occurrences active lifecycle states check: only actively
   * preparing or distributing occupies hardware */
  for (size_t i = 0; i < s_today_occurrence_count; i++) {
    if (strcasecmp(s_today_occurrences[i].gh_id, gh_id) == 0) {
      occurrence_state_t st = s_today_occurrences[i].state;
      if (st == OCC_STATE_PREPARING || st == OCC_STATE_DISTRIBUTING) {
        return true;
      }
    }
  }

  /* 3. AgroTech Mixing Tank State (EMPTY, FILLING, READY_TO_FERTIGATE) */
  mixing_tank_state_t tank_st = fertigation_mgr_get_mixing_tank_state(gh_id);
  if (tank_st != MIXING_TANK_EMPTY) {
    return true;
  }

  /* 4. Physical fertigation manager runtime check */
  if (fertigation_mgr_is_gh_busy(gh_id) ||
      fertigation_mgr_is_batch_ready(gh_id, NULL)) {
    return true;
  }
  fertigation_state_t f_st = fertigation_mgr_get_state();
  if (f_st != FERT_STATE_IDLE && f_st != FERT_STATE_COMPLETE &&
      f_st != FERT_STATE_FAULTED && f_st != FERT_STATE_ABORTED) {
    char q_id[48] = {0}, occ_id[48] = {0}, b_id[48] = {0}, target_gh[48] = {0};
    fertigation_mgr_get_correlation(q_id, sizeof(q_id), occ_id, sizeof(occ_id),
                                    b_id, sizeof(b_id), target_gh,
                                    sizeof(target_gh));
    if (strcasecmp(target_gh, gh_id) == 0) {
      return true;
    }
  }

  /* 5. Active runtime schedule */
  for (size_t i = 0; i < s_runtime_count; i++) {
    if (strcasecmp(s_runtime[i].gh_id, gh_id) == 0) {
      if (s_runtime[i].running) {
        return true;
      }
    }
  }

  return false;
}

static esp_err_t enqueue_preparation(today_occurrence_t *occ) {
  if (!occ)
    return ESP_ERR_INVALID_ARG;
  if (s_dosing_queue_count >= MAX_DOSING_QUEUE) {
    occ->state = OCC_STATE_PENDING;
    (void)event_mgr_log(LOG_LEVEL_WARNING, "SCHEDULER", "DOSING_QUEUE_FULL",
                        "Dosing queue capacity reached; occurrence held in "
                        "OCC_STATE_PENDING backpressure",
                        occ->gh_id);
    return ESP_ERR_NO_MEM;
  }
  /* Anti-double-dosing Gate 1: Never prepare if tank already has a
   * ready/distributing batch */
  if (fertigation_mgr_is_batch_ready(occ->gh_id, NULL)) {
    ESP_LOGW(TAG,
             "Anti-Double-Dosing: GH %s already has prepared batch in tank; "
             "enqueue_preparation REJECTED!",
             occ->gh_id);
    return ESP_ERR_INVALID_STATE;
  }

  /* Anti-double-dosing Gate 2: Never prepare if greenhouse is occupied or
   * already in queue */
  if (is_gh_occupied(occ->gh_id) || is_gh_in_queue(occ->gh_id)) {
    ESP_LOGW(TAG,
             "Anti-Double-Dosing: GH %s occupied or already in queue; "
             "enqueue_preparation REJECTED!",
             occ->gh_id);
    return ESP_ERR_INVALID_STATE;
  }

  /* Anti-double-dosing Gate 3: Occurrence must not already be in an active/done
   * state */
  if (occ->state == OCC_STATE_PREPARING ||
      occ->state == OCC_STATE_READY_TO_SEND ||
      occ->state == OCC_STATE_DISTRIBUTING ||
      occ->state == OCC_STATE_COMPLETED ||
      occ->completed_timestamp > 0) {
    ESP_LOGW(TAG,
             "Anti-Double-Dosing: Occ %s already in active/done state %d (completed_ts=%lld); "
             "enqueue_preparation REJECTED!",
             occ->occurrence_id, (int)occ->state, (long long)occ->completed_timestamp);
    return ESP_ERR_INVALID_STATE;
  }

  int m_idx = find_marker(occ->schedule_id);
  if (m_idx < 0) {
    runtime_schedule_t *rs_tmp = find_schedule_by_id(occ->schedule_id);
    if (rs_tmp) m_idx = find_marker(rs_tmp->compiled_id);
  }
  if (m_idx >= 0 && s_markers[m_idx].state == MARKER_COMPLETE && s_markers[m_idx].last_occurrence_timestamp > 0) {
    occ->state = OCC_STATE_COMPLETED;
    occ->completed_timestamp = s_markers[m_idx].last_execution_timestamp;
    ESP_LOGW(TAG,
             "Anti-Double-Dosing: Schedule %s marker already COMPLETE; "
             "enqueue_preparation REJECTED!",
             occ->schedule_id);
    return ESP_ERR_INVALID_STATE;
  }

  dosing_queue_entry_t *q = &s_dosing_queue[s_dosing_queue_count++];
  memset(q, 0, sizeof(*q));
  snprintf(q->queue_id, sizeof(q->queue_id), "q-%04lu",
           (unsigned long)s_next_queue_seq++);
  copy_string(q->occurrence_id, sizeof(q->occurrence_id), occ->occurrence_id);
  copy_string(q->schedule_id, sizeof(q->schedule_id), occ->schedule_id);
  copy_string(q->gh_id, sizeof(q->gh_id), occ->gh_id);
  snprintf(q->batch_id, sizeof(q->batch_id), "batch-%s-%lld", occ->gh_id,
           (long long)occ->scheduled_timestamp);
  q->state = QUEUE_STATE_PENDING;
  q->dispatched_at_ms = 0;
  const system_storage_state_t *st = storage_mgr_get_state();
  q->config_version = st ? st->config_version : 0;

  copy_string(occ->queue_id, sizeof(occ->queue_id), q->queue_id);
  copy_string(occ->batch_id, sizeof(occ->batch_id), q->batch_id);
  occ->state = OCC_STATE_PREPARING;

  ESP_LOGI(
      TAG,
      "Global Dosing Queue registered: queue_id=%s batch=%s gh=%s (count=%u)",
      q->queue_id, q->batch_id, q->gh_id, (unsigned)s_dosing_queue_count);
  (void)event_mgr_log(
      LOG_LEVEL_INFO, "SCHEDULER", "MIXING_QUEUED",
      "Fertigation preparation enqueued into Global Dosing Queue", q->batch_id);
  return ESP_OK;
}

static void
reconcile_dosing_queue_on_config_change(uint32_t new_config_version) {
  size_t i = 0;
  while (i < s_dosing_queue_count) {
    dosing_queue_entry_t *q = &s_dosing_queue[i];
    bool physically_started = (q->state == QUEUE_STATE_ACTIVE);

    fertigation_state_t f_st = fertigation_mgr_get_state();
    if (f_st != FERT_STATE_IDLE && f_st != FERT_STATE_COMPLETE &&
        f_st != FERT_STATE_FAULTED && f_st != FERT_STATE_ABORTED) {
      char q_id[48] = {0}, occ_id[48] = {0}, b_id[48] = {0}, gh[48] = {0};
      fertigation_mgr_get_correlation(q_id, sizeof(q_id), occ_id,
                                      sizeof(occ_id), b_id, sizeof(b_id), gh,
                                      sizeof(gh));
      if (strcmp(q_id, q->queue_id) == 0 ||
          strcmp(occ_id, q->occurrence_id) == 0) {
        physically_started = true;
      }
    }

    if (physically_started) {
      ESP_LOGI(TAG,
               "Config change: Preserving in-flight physical batch %s (gh=%s)",
               q->batch_id, q->gh_id);
      i++;
    } else {
      ESP_LOGI(TAG,
               "Config change: Invalidating unstarted queue entry %s for "
               "occurrence %s to re-evaluate under config v%lu",
               q->queue_id, q->occurrence_id,
               (unsigned long)new_config_version);
      char cancel_cmd_id[48];
      snprintf(cancel_cmd_id, sizeof(cancel_cmd_id), "cmd-%.30s", q->queue_id);
      (void)command_mgr_cancel(cancel_cmd_id);
      for (size_t j = 0; j < s_today_occurrence_count; j++) {
        if (strcmp(s_today_occurrences[j].occurrence_id, q->occurrence_id) ==
            0) {
          if (s_today_occurrences[j].state == OCC_STATE_PREPARING ||
              s_today_occurrences[j].state == OCC_STATE_WAITING_BATCH) {
            s_today_occurrences[j].state = OCC_STATE_PENDING;
            s_today_occurrences[j].queue_id[0] = '\0';
            s_today_occurrences[j].batch_id[0] = '\0';
          }
          break;
        }
      }
      for (size_t k = i + 1; k < s_dosing_queue_count; k++) {
        s_dosing_queue[k - 1] = s_dosing_queue[k];
      }
      s_dosing_queue_count--;
    }
  }
}

static void purge_disabled_or_removed_schedules_from_queue_locked(void) {
  /* 1. Purge from s_dosing_queue */
  size_t i = 0;
  while (i < s_dosing_queue_count) {
    dosing_queue_entry_t *q = &s_dosing_queue[i];
    runtime_schedule_t *rs = find_schedule_by_id(q->schedule_id);
    if (!rs || !rs->valid) {
      bool physically_started = (q->state == QUEUE_STATE_ACTIVE);
      fertigation_state_t f_st = fertigation_mgr_get_state();
      if (f_st != FERT_STATE_IDLE && f_st != FERT_STATE_COMPLETE &&
          f_st != FERT_STATE_FAULTED && f_st != FERT_STATE_ABORTED) {
        char q_id[48] = {0}, occ_id[48] = {0}, b_id[48] = {0}, gh[48] = {0};
        fertigation_mgr_get_correlation(q_id, sizeof(q_id), occ_id,
                                        sizeof(occ_id), b_id, sizeof(b_id), gh,
                                        sizeof(gh));
        if (strcmp(q_id, q->queue_id) == 0 ||
            strcmp(occ_id, q->occurrence_id) == 0) {
          physically_started = true;
        }
      }

      if (physically_started) {
        ESP_LOGI(TAG,
                 "Sync: Preserving physically active batch %s for disabled schedule %s",
                 q->batch_id, q->gh_id);
        i++;
      } else {
        ESP_LOGI(TAG,
                 "Sync: Purging unstarted queue entry %s for disabled/removed schedule %s",
                 q->queue_id, q->schedule_id);
        if (q->command_id[0]) {
          (void)command_mgr_cancel(q->command_id);
        }
        char cancel_cmd_id[48];
        snprintf(cancel_cmd_id, sizeof(cancel_cmd_id), "cmd-%.30s", q->queue_id);
        (void)command_mgr_cancel(cancel_cmd_id);

        for (size_t j = 0; j < s_today_occurrence_count; j++) {
          if (strcmp(s_today_occurrences[j].occurrence_id, q->occurrence_id) == 0) {
            s_today_occurrences[j].state = OCC_STATE_FAILED;
            copy_string(s_today_occurrences[j].error_code,
                        sizeof(s_today_occurrences[j].error_code),
                        "DISABLED_BY_OPERATOR");
            s_today_occurrences[j].queue_id[0] = '\0';
            s_today_occurrences[j].batch_id[0] = '\0';
            break;
          }
        }

        for (size_t k = i + 1; k < s_dosing_queue_count; k++) {
          s_dosing_queue[k - 1] = s_dosing_queue[k];
        }
        s_dosing_queue_count--;
      }
    } else {
      i++;
    }
  }

  /* 2. Mark uncompleted occurrences for disabled/removed schedules as FAILED */
  for (size_t j = 0; j < s_today_occurrence_count; j++) {
    today_occurrence_t *occ = &s_today_occurrences[j];
    if (occ->state == OCC_STATE_COMPLETED || occ->state == OCC_STATE_FAILED) {
      continue;
    }
    runtime_schedule_t *rs = find_schedule_by_id(occ->schedule_id);
    if (!rs || !rs->valid) {
      if (occ->state == OCC_STATE_DISTRIBUTING &&
          transfer_mgr_is_gh_running(occ->gh_id)) {
        continue;
      }
      ESP_LOGI(TAG,
               "Sync: Cancelling occurrence %s (state %d) for disabled schedule %s",
               occ->occurrence_id, (int)occ->state, occ->schedule_id);
      if (occ->state == OCC_STATE_READY_TO_SEND) {
        (void)fertigation_mgr_acknowledge_delivery(occ->gh_id, occ->occurrence_id);
      }
      occ->state = OCC_STATE_FAILED;
      copy_string(occ->error_code, sizeof(occ->error_code), "DISABLED_BY_OPERATOR");
      occ->queue_id[0] = '\0';
      occ->batch_id[0] = '\0';
    }
  }

  /* 3. Abort in-flight scheduled mixing ONLY if its specific schedule_id was disabled/removed */
  if (s_mixing_running && s_active_mixing_cfg.schedule_id[0] != '\0') {
    runtime_schedule_t *m_rs = find_schedule_by_id(s_active_mixing_cfg.schedule_id);
    if (!m_rs || !m_rs->valid) {
      ESP_LOGW(TAG,
               "Sync: Scheduled mixing task running for now-disabled schedule %s; requesting abort",
               s_active_mixing_cfg.schedule_id);
      s_scheduled_mixing_abort_requested = true;
    }
  }
}

static today_occurrence_t *
find_paired_fertigation_occurrence(const today_occurrence_t *mix_occ) {
  if (!mix_occ) return NULL;
  runtime_schedule_t *mrs = find_schedule_by_id(mix_occ->schedule_id);
  today_occurrence_t *best = NULL;
  int64_t best_diff = INT64_MAX;

  for (size_t i = 0; i < s_today_occurrence_count; i++) {
    today_occurrence_t *cand = &s_today_occurrences[i];
    if (cand == mix_occ) continue;
    if (mix_occ->gh_id[0] && cand->gh_id[0] &&
        strcasecmp(cand->gh_id, mix_occ->gh_id) != 0) {
      continue;
    }
    runtime_schedule_t *crs = find_schedule_by_id(cand->schedule_id);
    if (!crs || strcmp(crs->action, "FERTIGATION") != 0) continue;

    int64_t diff = cand->scheduled_timestamp - mix_occ->scheduled_timestamp;
    if (diff < 0 || diff > 7200) continue;

    if ((mrs && mrs->linked_schedule_id[0] &&
         strcmp(mrs->linked_schedule_id, crs->schedule_id) == 0) ||
        (crs->linked_schedule_id[0] &&
         strcmp(crs->linked_schedule_id, mix_occ->schedule_id) == 0)) {
      return cand;
    }

    if (mrs && mrs->target_fertigation_time[0]) {
      char f_hhmm[16];
      snprintf(f_hhmm, sizeof(f_hhmm), "%02u:%02u", (unsigned)crs->hour,
               (unsigned)crs->minute);
      if (strcmp(mrs->target_fertigation_time, f_hhmm) == 0) {
        return cand;
      }
    }

    if (diff < best_diff) {
      best = cand;
      best_diff = diff;
    }
  }
  return best;
}

static today_occurrence_t *
find_paired_mixing_occurrence(const today_occurrence_t *fert_occ) {
  if (!fert_occ) return NULL;
  for (size_t i = 0; i < s_today_occurrence_count; i++) {
    today_occurrence_t *cand = &s_today_occurrences[i];
    if (cand == fert_occ) continue;
    runtime_schedule_t *mrs = find_schedule_by_id(cand->schedule_id);
    if (!mrs || strcmp(mrs->action, "MIXING") != 0) continue;
    if (find_paired_fertigation_occurrence(cand) == fert_occ) {
      return cand;
    }
  }
  return NULL;
}

static bool has_paired_mixing_schedule_for_cycle(const runtime_schedule_t *fert_rs,
                                                 int64_t fert_occ_time) {
  if (!fert_rs || strcmp(fert_rs->action, "FERTIGATION") != 0) return false;
  for (size_t i = 0; i < s_today_occurrence_count; i++) {
    today_occurrence_t *occ = &s_today_occurrences[i];
    if (strcmp(occ->schedule_id, fert_rs->schedule_id) == 0 &&
        occ->scheduled_timestamp == fert_occ_time) {
      if (find_paired_mixing_occurrence(occ) != NULL) {
        return true;
      }
    }
  }
  time_t t = (time_t)fert_occ_time;
  struct tm tm_f;
  if (!localtime_r(&t, &tm_f)) return false;

  for (size_t i = 0; i < s_runtime_count; i++) {
    const runtime_schedule_t *mrs = &s_runtime[i];
    if (!mrs->valid || strcmp(mrs->action, "MIXING") != 0) continue;
    if (fert_rs->gh_id[0] && mrs->gh_id[0] &&
        strcasecmp(fert_rs->gh_id, mrs->gh_id) != 0) {
      continue;
    }
    if ((mrs->linked_schedule_id[0] &&
         strcmp(mrs->linked_schedule_id, fert_rs->schedule_id) == 0) ||
        (fert_rs->linked_schedule_id[0] &&
         strcmp(fert_rs->linked_schedule_id, mrs->schedule_id) == 0)) {
      return true;
    }
    if (mrs->type == SCHED_TYPE_DAILY) {
      struct tm tm_m = tm_f;
      tm_m.tm_hour = mrs->hour;
      tm_m.tm_min = mrs->minute;
      tm_m.tm_sec = 0;
      int64_t m_ts = (int64_t)mktime(&tm_m);
      if (fert_occ_time >= m_ts && (fert_occ_time - m_ts) <= 7200) {
        return true;
      }
    }
  }
  return false;
}

static void enforce_latest_missed_schedule_policy(time_t now);

int64_t scheduler_get_fertigation_execution_cutoff(const char *gh_id, int64_t occ_time) {
  if (occ_time <= 0) return 0;

  time_t t = (time_t)occ_time;
  struct tm tm_occ;
  if (!localtime_r(&t, &tm_occ)) {
    return occ_time + 7200;
  }

  /* If occ_time belongs to a MIXING schedule paired with a FERTIGATION schedule
   * in the same cycle (within 2h), use the paired FERTIGATION timestamp as the
   * cycle anchor so the paired FERTIGATION schedule is NOT treated as a
   * competing next cycle. */
  int64_t cycle_end_time = occ_time;
  for (size_t i = 0; i < s_today_occurrence_count; i++) {
    const today_occurrence_t *occ = &s_today_occurrences[i];
    if (gh_id && gh_id[0] && occ->gh_id[0] &&
        strcasecmp(occ->gh_id, gh_id) != 0) {
      continue;
    }
    if (occ->scheduled_timestamp == occ_time) {
      const runtime_schedule_t *rs = find_schedule_by_id(occ->schedule_id);
      if (rs && strcmp(rs->action, "MIXING") == 0) {
        today_occurrence_t *paired_f = find_paired_fertigation_occurrence(occ);
        if (paired_f && paired_f->scheduled_timestamp > cycle_end_time) {
          cycle_end_time = paired_f->scheduled_timestamp;
        }
      }
    }
  }
  if (cycle_end_time == occ_time) {
    /* Also check s_runtime in case s_today_occurrences is still being built */
    bool is_mix_at_occ = false;
    for (size_t i = 0; i < s_runtime_count; i++) {
      const runtime_schedule_t *rs = &s_runtime[i];
      if (!rs->valid || strcmp(rs->action, "MIXING") != 0) continue;
      if (gh_id && gh_id[0] && rs->gh_id[0] &&
          strcasecmp(rs->gh_id, gh_id) != 0) continue;
      if (rs->type == SCHED_TYPE_DAILY) {
        struct tm tm_m = tm_occ;
        tm_m.tm_hour = rs->hour;
        tm_m.tm_min = rs->minute;
        tm_m.tm_sec = 0;
        if ((int64_t)mktime(&tm_m) == occ_time) {
          is_mix_at_occ = true;
          break;
        }
      } else if (rs->type == SCHED_TYPE_ONCE && rs->once_timestamp == occ_time) {
        is_mix_at_occ = true;
        break;
      }
    }
    if (is_mix_at_occ) {
      int64_t best_fert = 0;
      for (size_t i = 0; i < s_runtime_count; i++) {
        const runtime_schedule_t *rs = &s_runtime[i];
        if (!rs->valid || strcmp(rs->action, "FERTIGATION") != 0) continue;
        if (gh_id && gh_id[0] && rs->gh_id[0] &&
            strcasecmp(rs->gh_id, gh_id) != 0) continue;
        int64_t f_cand = 0;
        if (rs->type == SCHED_TYPE_DAILY) {
          struct tm tm_f = tm_occ;
          tm_f.tm_hour = rs->hour;
          tm_f.tm_min = rs->minute;
          tm_f.tm_sec = 0;
          f_cand = (int64_t)mktime(&tm_f);
        } else if (rs->type == SCHED_TYPE_ONCE) {
          f_cand = rs->once_timestamp;
        }
        if (f_cand > occ_time && (f_cand - occ_time) <= 7200) {
          if (best_fert == 0 || f_cand < best_fert) {
            best_fert = f_cand;
          }
        }
      }
      if (best_fert > cycle_end_time) {
        cycle_end_time = best_fert;
      }
    }
  }

  int64_t next_occ_time = 0;

  /* 1. Periksa kejadian hari ini (s_today_occurrences) setelah cycle_end_time */
  for (size_t i = 0; i < s_today_occurrence_count; i++) {
    const today_occurrence_t *occ = &s_today_occurrences[i];
    if (gh_id && gh_id[0] && strcasecmp(occ->gh_id, gh_id) != 0) {
      continue;
    }
    if (occ->scheduled_timestamp > cycle_end_time) {
      if (next_occ_time == 0 || occ->scheduled_timestamp < next_occ_time) {
        next_occ_time = occ->scheduled_timestamp;
      }
    }
  }

  /* 2. Periksa definisi runtime jadwal (s_runtime) untuk mendeteksi slot berikutnya */
  for (size_t i = 0; i < s_runtime_count; i++) {
    const runtime_schedule_t *rs = &s_runtime[i];
    if (!rs->valid || (strcmp(rs->action, "FERTIGATION") != 0 && strcmp(rs->action, "MIXING") != 0)) {
      continue;
    }
    if (gh_id && gh_id[0] && strcasecmp(rs->gh_id, gh_id) != 0) {
      continue;
    }
    if (rs->type == SCHED_TYPE_DAILY) {
      struct tm next_tm = tm_occ;
      next_tm.tm_hour = rs->hour;
      next_tm.tm_min = rs->minute;
      next_tm.tm_sec = 0;
      int64_t candidate = (int64_t)mktime(&next_tm);
      if (candidate > cycle_end_time) {
        if (next_occ_time == 0 || candidate < next_occ_time) {
          next_occ_time = candidate;
        }
      }
    }
  }

  /* 3. Tentukan batas toleransi pemulihan (recovery window) maksimum untuk jadwal ini */
  int64_t max_recovery = 7200; /* Default 2 jam */
  for (size_t i = 0; i < s_runtime_count; i++) {
    const runtime_schedule_t *rs = &s_runtime[i];
    if (!rs->valid) continue;
    if (gh_id && gh_id[0] && strcasecmp(rs->gh_id, gh_id) != 0) continue;
    if (strcmp(rs->action, "FERTIGATION") != 0 && strcmp(rs->action, "MIXING") != 0) continue;
    if (rs->recovery_window_sec > 0) {
      max_recovery = (int64_t)rs->recovery_window_sec;
      break;
    }
  }
  if (max_recovery < 1800) max_recovery = 1800;
  if (max_recovery > 14400) max_recovery = 14400; /* Batasi maksimal 4 jam untuk keselamatan hardware */

  int64_t recovery_deadline = cycle_end_time + max_recovery;

  /* Cap deadline pada akhir hari (23:59:59) */
  struct tm eod = tm_occ;
  eod.tm_hour = 23;
  eod.tm_min = 59;
  eod.tm_sec = 59;
  int64_t eod_sec = (int64_t)mktime(&eod);
  if (recovery_deadline > eod_sec) {
    recovery_deadline = eod_sec;
  }

  if (next_occ_time > 0) {
    /* Ada siklus berikutnya: toleransi eksekusi sampai 30 menit sebelum siklus berikutnya (1800 detik),
     * atau 60 detik sebelum siklus berikutnya jika jarak antarsiklus < 30 menit */
    int64_t gap = next_occ_time - cycle_end_time;
    int64_t buffer_sec = (gap > 1800) ? 1800 : ((gap > 60) ? 60 : 0);
    int64_t next_buffer_cutoff = next_occ_time - buffer_sec;
    int64_t cutoff = (next_buffer_cutoff < recovery_deadline) ? next_buffer_cutoff : recovery_deadline;
    return (cutoff > cycle_end_time) ? cutoff : cycle_end_time;
  }

  /* Tidak ada jadwal berikutnya hari ini: batas eksekusi DIBATASI oleh recovery_deadline (bukan 23:59:59 tanpa batas!) */
  return recovery_deadline;
}

typedef struct {
  today_occurrence_t *mix_occ;
  today_occurrence_t *fert_occ;
  int64_t cycle_start_ts;
  int64_t cycle_fert_ts;
} gh_schedule_cycle_t;

/* Scratch buffers in external PSRAM BSS (exclusively accessed under s_mutex)
 * to keep stack usage tiny on main_task / scheduler_task. */
static EXT_RAM_BSS_ATTR char s_recovery_gh_list[MAX_TODAY_OCCURRENCES][40];
static EXT_RAM_BSS_ATTR gh_schedule_cycle_t s_recovery_cycles[MAX_TODAY_OCCURRENCES];
static EXT_RAM_BSS_ATTR mixing_pool_t s_scratch_pool;
static EXT_RAM_BSS_ATTR delivery_slot_t s_scratch_dslots[FERT_MAX_DELIVERY_SLOTS];

static void remove_occurrence_from_dosing_queue(const char *occurrence_id) {
  if (!occurrence_id || !occurrence_id[0]) return;
  size_t q = 0;
  while (q < s_dosing_queue_count) {
    if (strcmp(s_dosing_queue[q].occurrence_id, occurrence_id) == 0 &&
        s_dosing_queue[q].state != QUEUE_STATE_ACTIVE) {
      if (s_dosing_queue[q].command_id[0]) {
        (void)command_mgr_cancel(s_dosing_queue[q].command_id);
      }
      for (size_t k = q + 1; k < s_dosing_queue_count; k++) {
        s_dosing_queue[k - 1] = s_dosing_queue[k];
      }
      s_dosing_queue_count--;
    } else {
      q++;
    }
  }
}

static bool is_operator_cancelled_code(const char *code) {
  if (!code || !code[0]) return false;
  return strcmp(code, "SKIPPED_BY_OPERATOR") == 0 ||
         strcmp(code, "CANCELLED_BY_OPERATOR") == 0 ||
         strcmp(code, "DISCARDED_BY_OPERATOR") == 0 ||
         strcmp(code, "DISABLED_BY_OPERATOR") == 0 ||
         strcmp(code, "ABORTED_BY_OPERATOR") == 0 ||
         strcmp(code, "USER_DISCARD") == 0 ||
         strcmp(code, "USER_CANCEL") == 0;
}

/*
 * Missed Schedule Recovery — Latest-Only Policy:
 * 1. Groups each GH's today occurrences into chronological cycles (pairing
 *    MIXING + FERTIGATION schedules belonging to the same cycle).
 * 2. Identifies the single latest cycle L whose execution window has arrived
 *    (now >= cycle_start_ts).
 * 3. Supersedes all older uncompleted cycles (k < L) with
 *    SCHEDULE_MISSED_SUPERSEDED so they are never queued or executed in sequence.
 * 4. If the next cycle has already arrived, older missed cycles are superseded.
 * 5. Preserves Scenario C: if mixing for the latest cycle L already completed
 *    (OCC_STATE_COMPLETED / MARKER_COMPLETE / ready delivery slot), mixing is
 *    NOT repeated and the paired fertigation occurrence transitions to
 *    OCC_STATE_READY_TO_SEND for water transfer execution.
 */
static void enforce_latest_missed_schedule_policy(time_t now) {
  if (!local_clock_valid(now) || s_today_occurrence_count == 0) return;

  size_t gh_count = 0;
  for (size_t i = 0; i < s_today_occurrence_count; i++) {
    const char *gh = s_today_occurrences[i].gh_id[0]
                         ? s_today_occurrences[i].gh_id
                         : "gh1";
    bool seen = false;
    for (size_t g = 0; g < gh_count; g++) {
      if (strcasecmp(s_recovery_gh_list[g], gh) == 0) {
        seen = true;
        break;
      }
    }
    if (!seen && gh_count < MAX_TODAY_OCCURRENCES) {
      copy_string(s_recovery_gh_list[gh_count++], sizeof(s_recovery_gh_list[0]), gh);
    }
  }

  bool pool_loaded = (mixing_pool_load(&s_scratch_pool) == ESP_OK &&
                      s_scratch_pool.is_active && !s_scratch_pool.is_test);

  for (size_t g = 0; g < gh_count; g++) {
    const char *gh_id = s_recovery_gh_list[g];
    gh_schedule_cycle_t *cycles = s_recovery_cycles;
    bool grouped[MAX_TODAY_OCCURRENCES] = {false};
    size_t cycle_count = 0;

    /* Pass 1: Pair MIXING occurrences with their cycle's FERTIGATION occurrence */
    for (size_t i = 0; i < s_today_occurrence_count; i++) {
      if (grouped[i]) continue;
      today_occurrence_t *occ = &s_today_occurrences[i];
      const char *occ_gh = occ->gh_id[0] ? occ->gh_id : "gh1";
      if (strcasecmp(occ_gh, gh_id) != 0) continue;

      runtime_schedule_t *rs = find_schedule_by_id(occ->schedule_id);
      if (!rs || !rs->valid) continue;

      if (strcmp(rs->action, "MIXING") == 0) {
        today_occurrence_t *paired_f = find_paired_fertigation_occurrence(occ);
        grouped[i] = true;
        if (paired_f) {
          for (size_t j = 0; j < s_today_occurrence_count; j++) {
            if (&s_today_occurrences[j] == paired_f) {
              grouped[j] = true;
              break;
            }
          }
        }
        gh_schedule_cycle_t *c = &cycles[cycle_count++];
        memset(c, 0, sizeof(*c));
        c->mix_occ = occ;
        c->fert_occ = paired_f;
        c->cycle_start_ts = occ->scheduled_timestamp;
        c->cycle_fert_ts =
            paired_f ? paired_f->scheduled_timestamp : occ->scheduled_timestamp;
      }
    }

    /* Pass 2: Add remaining standalone FERTIGATION occurrences */
    for (size_t i = 0; i < s_today_occurrence_count; i++) {
      if (grouped[i]) continue;
      today_occurrence_t *occ = &s_today_occurrences[i];
      const char *occ_gh = occ->gh_id[0] ? occ->gh_id : "gh1";
      if (strcasecmp(occ_gh, gh_id) != 0) continue;

      runtime_schedule_t *rs = find_schedule_by_id(occ->schedule_id);
      if (!rs || !rs->valid || strcmp(rs->action, "FERTIGATION") != 0) continue;

      grouped[i] = true;
      int64_t lead_sec = (int64_t)rs->mixing_lead_time_min * 60;
      gh_schedule_cycle_t *c = &cycles[cycle_count++];
      memset(c, 0, sizeof(*c));
      c->mix_occ = NULL;
      c->fert_occ = occ;
      c->cycle_start_ts = occ->scheduled_timestamp - lead_sec;
      c->cycle_fert_ts = occ->scheduled_timestamp;
    }

    if (cycle_count == 0) continue;

    /* Sort cycles chronologically by cycle_start_ts, then cycle_fert_ts */
    for (size_t i = 0; i < cycle_count; i++) {
      for (size_t j = i + 1; j < cycle_count; j++) {
        if (cycles[i].cycle_start_ts > cycles[j].cycle_start_ts ||
            (cycles[i].cycle_start_ts == cycles[j].cycle_start_ts &&
             cycles[i].cycle_fert_ts > cycles[j].cycle_fert_ts)) {
          gh_schedule_cycle_t tmp = cycles[i];
          cycles[i] = cycles[j];
          cycles[j] = tmp;
        }
      }
    }

    /* Find the latest cycle index L whose execution time has arrived */
    int latest_due_idx = -1;
    for (size_t c = 0; c < cycle_count; c++) {
      if ((int64_t)now >= cycles[c].cycle_start_ts) {
        latest_due_idx = (int)c;
      }
    }

    if (latest_due_idx < 0) continue;

    /* Rule 1: Supersede all older uncompleted cycles (0 <= c < latest_due_idx) */
    for (int c = 0; c < latest_due_idx; c++) {
      gh_schedule_cycle_t *old_c = &cycles[c];
      bool active_hw = false;
      if (old_c->mix_occ && old_c->mix_occ->state == OCC_STATE_PREPARING &&
          s_mixing_running &&
          strcasecmp(s_active_mixing_cfg.gh_id, gh_id) == 0) {
        active_hw = true;
      }
      if (old_c->fert_occ && old_c->fert_occ->state == OCC_STATE_DISTRIBUTING &&
          transfer_mgr_is_gh_running(gh_id)) {
        active_hw = true;
      }
      if (active_hw) continue;

      if (old_c->mix_occ && old_c->mix_occ->state != OCC_STATE_COMPLETED &&
          old_c->mix_occ->state != OCC_STATE_FAILED) {
        remove_occurrence_from_dosing_queue(old_c->mix_occ->occurrence_id);
        old_c->mix_occ->state = OCC_STATE_FAILED;
        copy_string(old_c->mix_occ->error_code,
                    sizeof(old_c->mix_occ->error_code),
                    "SCHEDULE_MISSED_SUPERSEDED");
        runtime_schedule_t *mrs = find_schedule_by_id(old_c->mix_occ->schedule_id);
        if (mrs) {
          mrs->last_mixing_timestamp = old_c->mix_occ->scheduled_timestamp;
          mrs->last_fertigation_timestamp = old_c->mix_occ->scheduled_timestamp;
          marker_update(mrs, MARKER_SKIPPED, old_c->mix_occ->scheduled_timestamp,
                        now, "SCHEDULE_MISSED_SUPERSEDED");
        }
        ESP_LOGI(TAG,
                 "[MISSED-RECOVERY] Superseded older mixing occurrence %s (GH %s, sched=%lld) in favor of latest cycle",
                 old_c->mix_occ->occurrence_id, gh_id,
                 (long long)old_c->mix_occ->scheduled_timestamp);
      }

      if (old_c->fert_occ && old_c->fert_occ->state != OCC_STATE_COMPLETED &&
          old_c->fert_occ->state != OCC_STATE_FAILED) {
        remove_occurrence_from_dosing_queue(old_c->fert_occ->occurrence_id);
        if (old_c->fert_occ->state == OCC_STATE_READY_TO_SEND) {
          (void)fertigation_mgr_acknowledge_delivery(
              gh_id, old_c->fert_occ->occurrence_id);
        }
        old_c->fert_occ->state = OCC_STATE_FAILED;
        copy_string(old_c->fert_occ->error_code,
                    sizeof(old_c->fert_occ->error_code),
                    "SCHEDULE_MISSED_SUPERSEDED");
        runtime_schedule_t *frs = find_schedule_by_id(old_c->fert_occ->schedule_id);
        if (frs) {
          frs->last_mixing_timestamp = old_c->fert_occ->scheduled_timestamp;
          frs->last_fertigation_timestamp = old_c->fert_occ->scheduled_timestamp;
          marker_update(frs, MARKER_SKIPPED, old_c->fert_occ->scheduled_timestamp,
                        now, "SCHEDULE_MISSED_SUPERSEDED");
        }
        ESP_LOGI(TAG,
                 "[MISSED-RECOVERY] Superseded older fertigation occurrence %s (GH %s, sched=%lld) in favor of latest cycle",
                 old_c->fert_occ->occurrence_id, gh_id,
                 (long long)old_c->fert_occ->scheduled_timestamp);
      }
    }

    /* Rule 2: Reconcile the single latest due cycle L */
    gh_schedule_cycle_t *lat = &cycles[latest_due_idx];
    int64_t cutoff =
        scheduler_get_fertigation_execution_cutoff(gh_id, lat->cycle_fert_ts);
    bool has_gh_pool =
        (pool_loaded && strcasecmp(s_scratch_pool.gh_id, gh_id) == 0);

    /* Replay guard: Check if cycle occurrences or markers were already completed today */
    bool fert_done_today = (lat->fert_occ && (lat->fert_occ->state == OCC_STATE_COMPLETED || lat->fert_occ->completed_timestamp > 0));
    if (!fert_done_today && lat->fert_occ) {
      runtime_schedule_t *frs_chk = find_schedule_by_id(lat->fert_occ->schedule_id);
      int f_midx = frs_chk ? find_marker(frs_chk->compiled_id) : find_marker(lat->fert_occ->schedule_id);
      if (f_midx >= 0 && s_markers[f_midx].state == MARKER_COMPLETE && s_markers[f_midx].last_occurrence_timestamp > 0) {
        fert_done_today = true;
        lat->fert_occ->state = OCC_STATE_COMPLETED;
        lat->fert_occ->completed_timestamp = s_markers[f_midx].last_execution_timestamp;
      }
    }

    bool mix_done_today = (lat->mix_occ && (lat->mix_occ->state == OCC_STATE_COMPLETED || lat->mix_occ->completed_timestamp > 0));
    if (!mix_done_today && lat->mix_occ) {
      runtime_schedule_t *mrs_chk = find_schedule_by_id(lat->mix_occ->schedule_id);
      int m_midx = mrs_chk ? find_marker(mrs_chk->compiled_id) : find_marker(lat->mix_occ->schedule_id);
      if (m_midx >= 0 && s_markers[m_midx].state == MARKER_COMPLETE && s_markers[m_midx].last_occurrence_timestamp > 0) {
        mix_done_today = true;
        lat->mix_occ->state = OCC_STATE_COMPLETED;
        lat->mix_occ->completed_timestamp = s_markers[m_midx].last_execution_timestamp;
      }
    }

    if (fert_done_today) {
      if (lat->fert_occ) lat->fert_occ->state = OCC_STATE_COMPLETED;
      if (lat->mix_occ && lat->mix_occ->state != OCC_STATE_PREPARING) {
        lat->mix_occ->state = OCC_STATE_COMPLETED;
      }
    } else if ((int64_t)now <= cutoff) {
      /* Check Scenario C: Mixing for this cycle already completed, fertigation not yet run */
      bool mix_done = false;
      char ready_batch[48] = {0};

      if (lat->mix_occ) {
        runtime_schedule_t *mrs = find_schedule_by_id(lat->mix_occ->schedule_id);
        int m_idx = mrs ? find_marker(mrs->compiled_id) : -1;
        if ((lat->mix_occ->state == OCC_STATE_COMPLETED ||
             (m_idx >= 0 && s_markers[m_idx].state == MARKER_COMPLETE &&
              s_markers[m_idx].last_occurrence_timestamp ==
                  lat->mix_occ->scheduled_timestamp)) &&
            !is_operator_cancelled_code(lat->mix_occ->error_code) &&
            !(m_idx >= 0 && s_markers[m_idx].state == MARKER_SKIPPED)) {
          lat->mix_occ->state = OCC_STATE_COMPLETED;
          lat->mix_occ->error_code[0] = '\0';
          if (mrs) {
            mrs->last_mixing_timestamp = lat->mix_occ->scheduled_timestamp;
          }
          mix_done = true;
          if (lat->mix_occ->batch_id[0]) {
            copy_string(ready_batch, sizeof(ready_batch), lat->mix_occ->batch_id);
          } else if (m_idx >= 0 && s_markers[m_idx].command_id[0]) {
            copy_string(ready_batch, sizeof(ready_batch),
                        s_markers[m_idx].command_id);
          }
        }
      }

      if (!mix_done && lat->fert_occ) {
        size_t dcnt = 0;
        if (fertigation_mgr_get_delivery_slots(s_scratch_dslots, FERT_MAX_DELIVERY_SLOTS,
                                               &dcnt) == ESP_OK) {
          for (size_t s = 0; s < dcnt; s++) {
            if (s_scratch_dslots[s].occupied &&
                strcasecmp(s_scratch_dslots[s].gh_id, gh_id) == 0 &&
                s_scratch_dslots[s].state == DELIVERY_SLOT_READY_TO_SEND) {
              if (!s_scratch_dslots[s].occurrence_id[0] ||
                  strcmp(s_scratch_dslots[s].occurrence_id,
                         lat->fert_occ->occurrence_id) == 0 ||
                  (lat->mix_occ &&
                   strcmp(s_scratch_dslots[s].occurrence_id,
                          lat->mix_occ->occurrence_id) == 0)) {
                mix_done = true;
                copy_string(ready_batch, sizeof(ready_batch), s_scratch_dslots[s].batch_id);
                break;
              }
            }
          }
        }
      }

      if (mix_done && lat->fert_occ) {
        if (lat->fert_occ->state != OCC_STATE_COMPLETED &&
            lat->fert_occ->state != OCC_STATE_DISTRIBUTING &&
            lat->fert_occ->state != OCC_STATE_FAILED &&
            !is_operator_cancelled_code(lat->fert_occ->error_code)) {
          if (!ready_batch[0]) {
            snprintf(ready_batch, sizeof(ready_batch), "batch-%s-%lld", gh_id,
                     (long long)lat->fert_occ->scheduled_timestamp);
          }
          bool already_ready =
              (lat->fert_occ->state == OCC_STATE_READY_TO_SEND &&
               strcmp(lat->fert_occ->batch_id, ready_batch) == 0 &&
               fertigation_mgr_is_batch_ready(gh_id, lat->fert_occ->occurrence_id));
          if (!already_ready) {
            copy_string(lat->fert_occ->batch_id, sizeof(lat->fert_occ->batch_id),
                        ready_batch);
            fertigation_mgr_register_ready_batch(
                gh_id, lat->fert_occ->occurrence_id, ready_batch, "pump_mixing",
                "pump_dist", lat->fert_occ->target_water_ml);
            fertigation_mgr_link_delivery_slot(gh_id, lat->fert_occ->occurrence_id,
                                               lat->fert_occ->schedule_id);
            lat->fert_occ->state = OCC_STATE_READY_TO_SEND;
            lat->fert_occ->error_code[0] = '\0';
          }
          runtime_schedule_t *frs =
              find_schedule_by_id(lat->fert_occ->schedule_id);
          if (frs) {
            frs->last_mixing_timestamp = lat->fert_occ->scheduled_timestamp;
          }
        }
      } else if (!has_gh_pool) {
        /* Scenario A: Latest missed cycle has not mixed yet and is within valid cutoff */
        if (lat->mix_occ) {
          if (lat->mix_occ->state == OCC_STATE_AWAITING_DECISION) {
            lat->mix_occ->state = OCC_STATE_PENDING;
            lat->mix_occ->error_code[0] = '\0';
          }
          if (lat->mix_occ->state == OCC_STATE_PENDING ||
              lat->mix_occ->state == OCC_STATE_PREPARING) {
            if (lat->fert_occ &&
                (lat->fert_occ->state == OCC_STATE_PENDING ||
                 lat->fert_occ->state == OCC_STATE_AWAITING_DECISION)) {
              lat->fert_occ->state = OCC_STATE_WAITING_BATCH;
              lat->fert_occ->error_code[0] = '\0';
            }
          } else if (lat->mix_occ->state == OCC_STATE_FAILED && lat->fert_occ &&
                     (lat->fert_occ->state == OCC_STATE_PENDING ||
                      lat->fert_occ->state == OCC_STATE_WAITING_BATCH)) {
            lat->fert_occ->state = OCC_STATE_FAILED;
            copy_string(lat->fert_occ->error_code,
                        sizeof(lat->fert_occ->error_code),
                        lat->mix_occ->error_code[0] ? lat->mix_occ->error_code
                                                    : "MIXING_FAILED");
          }
        } else if (lat->fert_occ &&
                   lat->fert_occ->state == OCC_STATE_AWAITING_DECISION &&
                   !is_operator_cancelled_code(lat->fert_occ->error_code)) {
          lat->fert_occ->state = OCC_STATE_PENDING;
          lat->fert_occ->error_code[0] = '\0';
        }
      }
    } else if (!has_gh_pool) {
      /* Past execution cutoff without an active physical recovery checkpoint:
       * mark unexecuted occurrences as missed/stale instead of leaving them dangling. */
      if (lat->mix_occ &&
          (lat->mix_occ->state == OCC_STATE_PENDING ||
           lat->mix_occ->state == OCC_STATE_AWAITING_DECISION)) {
        remove_occurrence_from_dosing_queue(lat->mix_occ->occurrence_id);
        lat->mix_occ->state = OCC_STATE_FAILED;
        copy_string(lat->mix_occ->error_code, sizeof(lat->mix_occ->error_code),
                    "SCHEDULE_MISSED_STALE");
        runtime_schedule_t *mrs = find_schedule_by_id(lat->mix_occ->schedule_id);
        if (mrs) {
          marker_update(mrs, MARKER_SKIPPED, lat->mix_occ->scheduled_timestamp,
                        now, "SCHEDULE_MISSED_STALE");
        }
      }
      if (lat->fert_occ &&
          (lat->fert_occ->state == OCC_STATE_PENDING ||
           lat->fert_occ->state == OCC_STATE_WAITING_BATCH ||
           lat->fert_occ->state == OCC_STATE_AWAITING_DECISION)) {
        remove_occurrence_from_dosing_queue(lat->fert_occ->occurrence_id);
        lat->fert_occ->state = OCC_STATE_FAILED;
        copy_string(lat->fert_occ->error_code, sizeof(lat->fert_occ->error_code),
                    "SCHEDULE_MISSED_STALE");
        runtime_schedule_t *frs = find_schedule_by_id(lat->fert_occ->schedule_id);
        if (frs) {
          marker_update(frs, MARKER_SKIPPED, lat->fert_occ->scheduled_timestamp,
                        now, "SCHEDULE_MISSED_STALE");
        }
      }
    }
  }
}

static void restore_skipped_marker_code(const char *cmd_id, char *out,
                                        size_t out_sz) {
  if (!out || out_sz == 0) return;
  if (!cmd_id || !cmd_id[0] || strncasecmp(cmd_id, "Skipped", 7) == 0) {
    copy_string(out, out_sz, "SKIPPED_BY_OPERATOR");
  } else if (strncasecmp(cmd_id, "Superseded", 10) == 0) {
    copy_string(out, out_sz, "SCHEDULE_MISSED_SUPERSEDED");
  } else if (strncasecmp(cmd_id, "Schedule ", 9) == 0) {
    copy_string(out, out_sz, "SCHEDULE_MISSED_STALE");
  } else {
    copy_string(out, out_sz, cmd_id);
  }
}

/* is_operator_cancelled_code declared above enforce_latest_missed_schedule_policy */

static void populate_occurrence_from_runtime(today_occurrence_t *occ,
                                             const runtime_schedule_t *rs,
                                             bool refresh_targets) {
  if (!occ || !rs) return;
  copy_string(occ->action, sizeof(occ->action), rs->action);
  copy_string(occ->linked_schedule_id, sizeof(occ->linked_schedule_id),
              rs->linked_schedule_id);
  if (rs->schedule_name[0]) {
    copy_string(occ->schedule_name, sizeof(occ->schedule_name),
                rs->schedule_name);
  }
  if (refresh_targets) {
    occ->target_water_ml = rs->raw_water_ml > 0 ? rs->raw_water_ml : 0;
    occ->dosing_a_ml = rs->dosing_a_ml > 0 ? rs->dosing_a_ml : 0;
    occ->dosing_b_ml = rs->dosing_b_ml > 0 ? rs->dosing_b_ml : 0;
    occ->threshold_percent = rs->threshold_percent;
    occ->post_mix_duration_sec = rs->post_mix_duration_sec;
  }
}

static void materialize_today_schedule(time_t now) {
  struct tm tm_now;
  if (!localtime_r(&now, &tm_now))
    return;

  today_occurrence_t *preserved = s_preserved_occurrences;
  size_t preserved_count = 0;
  for (size_t i = 0; i < s_today_occurrence_count; i++) {
    today_occurrence_t *occ = &s_today_occurrences[i];
    struct tm occ_tm;
    time_t occ_sec = (time_t)occ->scheduled_timestamp;
    bool is_prev_day =
        (localtime_r(&occ_sec, &occ_tm) && (occ_tm.tm_yday != tm_now.tm_yday ||
                                            occ_tm.tm_year != tm_now.tm_year));

    if (is_prev_day) {
      /* Midnight / Day rollover semantics:
       * Case E: COMPLETED occurrences from yesterday retire and do not occupy
       * new day schedule. Case D: DELIVERY in progress -> PRESERVE under
       * original identity. Case C: READY_TO_SEND batch -> PRESERVE under
       * original identity. Case B: Active physical dosing -> PRESERVE under
       * original identity. Case A: Queued-but-not-started -> Purge from queue;
       * do not silently become new day occurrence.
       */
      bool keep_prev = false;
      if (occ->state == OCC_STATE_DISTRIBUTING) {
        if (transfer_mgr_is_gh_running(occ->gh_id)) {
          keep_prev = true;
        } else {
          occ->state = OCC_STATE_FAILED;
          copy_string(occ->error_code, sizeof(occ->error_code), "SCHEDULE_MISSED_STALE");
        }
      } else if (occ->state == OCC_STATE_READY_TO_SEND) {
        keep_prev = true;
      } else if (occ->state == OCC_STATE_PREPARING ||
                 occ->state == OCC_STATE_WAITING_BATCH) {
        for (size_t q = 0; q < s_dosing_queue_count; q++) {
          if (strcmp(s_dosing_queue[q].occurrence_id, occ->occurrence_id) ==
                  0 &&
              s_dosing_queue[q].state == QUEUE_STATE_ACTIVE) {
            keep_prev = true;
            break;
          }
        }
        fertigation_state_t f_st = fertigation_mgr_get_state();
        if (f_st != FERT_STATE_IDLE && f_st != FERT_STATE_COMPLETE &&
            f_st != FERT_STATE_FAULTED && f_st != FERT_STATE_ABORTED) {
          char q_id[48] = {0}, occ_id[48] = {0}, b_id[48] = {0}, gh[48] = {0};
          fertigation_mgr_get_correlation(q_id, sizeof(q_id), occ_id,
                                          sizeof(occ_id), b_id, sizeof(b_id),
                                          gh, sizeof(gh));
          if (strcmp(occ_id, occ->occurrence_id) == 0) {
            keep_prev = true;
          }
        }
      }

      if (keep_prev) {
        if (preserved_count < MAX_TODAY_OCCURRENCES) {
          preserved[preserved_count++] = *occ;
        }
      } else {
        /* Purge unstarted queue entry from yesterday */
        for (size_t q = 0; q < s_dosing_queue_count; q++) {
          if (strcmp(s_dosing_queue[q].occurrence_id, occ->occurrence_id) ==
                  0 &&
              s_dosing_queue[q].state != QUEUE_STATE_ACTIVE) {
            for (size_t k = q + 1; k < s_dosing_queue_count; k++) {
              s_dosing_queue[k - 1] = s_dosing_queue[k];
            }
            s_dosing_queue_count--;
            break;
          }
        }
      }
    } else {
      /* Same day: preserve completed, active, distributing, or holding
       * occurrences. If parent schedule was deleted, only preserve COMPLETED history. */
      if (occ->state == OCC_STATE_COMPLETED ||
          occ->state == OCC_STATE_DISTRIBUTING ||
          occ->state == OCC_STATE_READY_TO_SEND ||
          occ->state == OCC_STATE_WAITING_BATCH ||
          occ->state == OCC_STATE_PREPARING ||
          occ->state == OCC_STATE_AWAITING_DECISION ||
          occ->state == OCC_STATE_FAILED) {
        runtime_schedule_t *rs = find_schedule_by_id(occ->schedule_id);
        if (rs != NULL || occ->state == OCC_STATE_COMPLETED) {
          if (rs != NULL) {
            bool can_refresh_targets =
                (occ->state != OCC_STATE_COMPLETED &&
                 occ->state != OCC_STATE_DISTRIBUTING &&
                 occ->state != OCC_STATE_READY_TO_SEND &&
                 occ->state != OCC_STATE_PREPARING);
            populate_occurrence_from_runtime(occ, rs, can_refresh_targets);
          }
          if (preserved_count < MAX_TODAY_OCCURRENCES) {
            preserved[preserved_count++] = *occ;
          }
        }
      }
    }
  }

  s_today_occurrence_count = preserved_count;
  if (preserved_count > 0) {
    memcpy(s_today_occurrences, preserved,
           preserved_count * sizeof(today_occurrence_t));
  }

  for (size_t i = 0; i < s_runtime_count; i++) {
    runtime_schedule_t *rs = &s_runtime[i];
    if (!rs->valid || (strcmp(rs->action, "FERTIGATION") != 0 &&
                       strcmp(rs->action, "MIXING") != 0))
      continue;

    time_t occ_time = 0;
    if (rs->type == SCHED_TYPE_DAILY) {
      if (!schedule_day_selected(rs, &tm_now))
        continue;
      struct tm occ_tm = tm_now;
      occ_tm.tm_hour = rs->hour;
      occ_tm.tm_min = rs->minute;
      occ_tm.tm_sec = 0;
      occ_time = mktime(&occ_tm);
    } else if (rs->type == SCHED_TYPE_ONCE) {
      struct tm once_tm;
      time_t once_sec = (time_t)rs->once_timestamp;
      if (localtime_r(&once_sec, &once_tm) &&
          once_tm.tm_yday == tm_now.tm_yday &&
          once_tm.tm_year == tm_now.tm_year) {
        occ_time = once_sec;
      } else {
        continue;
      }
    } else if (rs->type == SCHED_TYPE_INTERVAL) {
      if (rs->interval_min == 0)
        continue;
      int64_t step_sec = (int64_t)rs->interval_min * 60;
      struct tm start_of_day = tm_now;
      start_of_day.tm_hour = (rs->hour <= 23) ? rs->hour : 0;
      start_of_day.tm_min = (rs->minute <= 59) ? rs->minute : 0;
      start_of_day.tm_sec = 0;
      time_t t_sod = mktime(&start_of_day);
      time_t t_cur = t_sod;

      struct tm end_of_day = tm_now;
      if (rs->has_end_time) {
        end_of_day.tm_hour = (rs->end_hour <= 23) ? rs->end_hour : 23;
        end_of_day.tm_min = (rs->end_minute <= 59) ? rs->end_minute : 59;
        end_of_day.tm_sec = 0;
      } else {
        end_of_day.tm_hour = 23;
        end_of_day.tm_min = 59;
        end_of_day.tm_sec = 59;
      }
      time_t t_end = mktime(&end_of_day);

      while (t_cur <= t_end) {
        if (rs->start_timestamp > 0 && t_cur < rs->start_timestamp) {
          t_cur += step_sec;
          continue;
        }
        if (rs->end_timestamp > 0 && t_cur > rs->end_timestamp) {
          break;
        }

        char occ_id[64];
        snprintf(occ_id, sizeof(occ_id), "occ-%s-%lld", rs->schedule_id,
                 (long long)t_cur);

        bool exists = false;
        for (size_t j = 0; j < s_today_occurrence_count; j++) {
          if (strcmp(s_today_occurrences[j].occurrence_id, occ_id) == 0) {
            exists = true;
            break;
          }
        }
        if (!exists && s_today_occurrence_count < MAX_TODAY_OCCURRENCES) {
          today_occurrence_t *new_occ =
              &s_today_occurrences[s_today_occurrence_count++];
          memset(new_occ, 0, sizeof(*new_occ));
          copy_string(new_occ->occurrence_id, sizeof(new_occ->occurrence_id),
                      occ_id);
          copy_string(new_occ->schedule_id, sizeof(new_occ->schedule_id),
                      rs->schedule_id);
          copy_string(new_occ->complex_id, sizeof(new_occ->complex_id),
                      rs->complex_id);
          copy_string(new_occ->gh_id, sizeof(new_occ->gh_id), rs->gh_id);
          new_occ->scheduled_timestamp = (int64_t)t_cur;
          populate_occurrence_from_runtime(new_occ, rs, true);

          int m_idx = find_marker(rs->compiled_id);
          bool interval_bit_done = false;
          if (m_idx >= 0 && s_markers[m_idx].last_occurrence_timestamp > 0 &&
              step_sec > 0 && (int64_t)t_cur >= (int64_t)t_sod) {
            time_t mk_t = (time_t)s_markers[m_idx].last_occurrence_timestamp;
            struct tm tm_mk;
            int64_t step_idx = ((int64_t)t_cur - (int64_t)t_sod) / step_sec;
            if (step_idx >= 0 && step_idx < 16 &&
                localtime_r(&mk_t, &tm_mk) &&
                tm_mk.tm_yday == tm_now.tm_yday &&
                tm_mk.tm_year == tm_now.tm_year &&
                (s_markers[m_idx].reserved & (uint16_t)(1U << step_idx)) != 0) {
              interval_bit_done = true;
            }
          }

          int64_t active_duration =
              rs->duration_sec > 0 ? rs->duration_sec : 3600;
          if ((strcmp(rs->action, "FERTIGATION") == 0 ||
               strcmp(rs->action, "MIXING") == 0) &&
              active_duration < 1800) {
            active_duration = 1800;
          }
          int64_t active_end_time = (int64_t)t_cur + active_duration;
          if (strcmp(rs->action, "FERTIGATION") == 0 ||
              strcmp(rs->action, "MIXING") == 0) {
            int64_t fert_cutoff = scheduler_get_fertigation_execution_cutoff(rs->gh_id, (int64_t)t_cur);
            if (fert_cutoff > active_end_time) {
              active_end_time = fert_cutoff;
            }
          }
          if (interval_bit_done ||
              (m_idx >= 0 && s_markers[m_idx].state == MARKER_COMPLETE &&
               s_markers[m_idx].last_occurrence_timestamp == (int64_t)t_cur)) {
            new_occ->state = OCC_STATE_COMPLETED;
            if (m_idx >= 0 && s_markers[m_idx].command_id[0] &&
                s_markers[m_idx].last_occurrence_timestamp == (int64_t)t_cur) {
              copy_string(new_occ->batch_id, sizeof(new_occ->batch_id),
                          s_markers[m_idx].command_id);
            }
            if (m_idx >= 0 && s_markers[m_idx].last_execution_timestamp > 0 &&
                s_markers[m_idx].last_occurrence_timestamp == (int64_t)t_cur) {
              new_occ->completed_timestamp =
                  s_markers[m_idx].last_execution_timestamp;
            }
          } else if (m_idx >= 0 && (s_markers[m_idx].state == MARKER_PENDING ||
                                    s_markers[m_idx].state == MARKER_RUNNING) &&
                     s_markers[m_idx].last_occurrence_timestamp == (int64_t)t_cur) {
            new_occ->state = OCC_STATE_PENDING;
            new_occ->error_code[0] = '\0';
          } else if (m_idx >= 0 && s_markers[m_idx].state == MARKER_SKIPPED &&
                     s_markers[m_idx].last_occurrence_timestamp == (int64_t)t_cur) {
            new_occ->state = OCC_STATE_FAILED;
            restore_skipped_marker_code(s_markers[m_idx].command_id,
                                        new_occ->error_code,
                                        sizeof(new_occ->error_code));
          } else if ((int64_t)now > active_end_time) {
            new_occ->state = OCC_STATE_FAILED;
            copy_string(new_occ->error_code, sizeof(new_occ->error_code),
                        "SCHEDULE_MISSED_STALE");
          } else {
            new_occ->state = OCC_STATE_PENDING;
          }
        }
        t_cur += step_sec;
      }
      continue;
    } else {
      continue;
    }

    if (occ_time <= 0)
      continue;

    char occ_id[64];
    snprintf(occ_id, sizeof(occ_id), "occ-%s-%lld", rs->schedule_id,
             (long long)occ_time);

    bool exists = false;
    for (size_t j = 0; j < s_today_occurrence_count; j++) {
      if (strcmp(s_today_occurrences[j].occurrence_id, occ_id) == 0) {
        exists = true;
        break;
      }
    }
    if (exists)
      continue;

    if (s_today_occurrence_count < MAX_TODAY_OCCURRENCES) {
      today_occurrence_t *new_occ =
          &s_today_occurrences[s_today_occurrence_count++];
      memset(new_occ, 0, sizeof(*new_occ));
      copy_string(new_occ->occurrence_id, sizeof(new_occ->occurrence_id),
                  occ_id);
      copy_string(new_occ->schedule_id, sizeof(new_occ->schedule_id),
                  rs->schedule_id);
      copy_string(new_occ->complex_id, sizeof(new_occ->complex_id),
                  rs->complex_id);
      copy_string(new_occ->gh_id, sizeof(new_occ->gh_id), rs->gh_id);
      new_occ->scheduled_timestamp = (int64_t)occ_time;
      populate_occurrence_from_runtime(new_occ, rs, true);

      int m_idx = find_marker(rs->compiled_id);
      int64_t active_duration = rs->duration_sec > 0 ? rs->duration_sec : 3600;
      if ((strcmp(rs->action, "FERTIGATION") == 0 ||
           strcmp(rs->action, "MIXING") == 0) &&
          active_duration < 1800) {
        active_duration = 1800;
      }
      int64_t active_end_time = (int64_t)occ_time + active_duration;
      if (strcmp(rs->action, "FERTIGATION") == 0 ||
          strcmp(rs->action, "MIXING") == 0) {
        int64_t fert_cutoff = scheduler_get_fertigation_execution_cutoff(rs->gh_id, (int64_t)occ_time);
        if (fert_cutoff > active_end_time) {
          active_end_time = fert_cutoff;
        }
      }
      bool marker_completed_for_occ = false;
      if (m_idx >= 0 && s_markers[m_idx].state == MARKER_COMPLETE && s_markers[m_idx].last_occurrence_timestamp > 0) {
        if (s_markers[m_idx].last_occurrence_timestamp == (int64_t)occ_time) {
          marker_completed_for_occ = true;
        } else if (rs->type == SCHED_TYPE_DAILY) {
          time_t m_ts = (time_t)s_markers[m_idx].last_occurrence_timestamp;
          struct tm tm_m;
          if (localtime_r(&m_ts, &tm_m) && tm_m.tm_yday == tm_now.tm_yday && tm_m.tm_year == tm_now.tm_year) {
            marker_completed_for_occ = true;
          }
        }
      }
      if (marker_completed_for_occ) {
        new_occ->state = OCC_STATE_COMPLETED;
        if (s_markers[m_idx].command_id[0]) {
          copy_string(new_occ->batch_id, sizeof(new_occ->batch_id),
                      s_markers[m_idx].command_id);
        }
        if (s_markers[m_idx].last_execution_timestamp > 0) {
          new_occ->completed_timestamp =
              s_markers[m_idx].last_execution_timestamp;
        }
      } else if (m_idx >= 0 && (s_markers[m_idx].state == MARKER_MISSED ||
                                s_markers[m_idx].state == MARKER_RECOVERY_HOLD) &&
                 s_markers[m_idx].last_occurrence_timestamp == (int64_t)occ_time) {
        new_occ->state = OCC_STATE_AWAITING_DECISION;
        copy_string(new_occ->error_code, sizeof(new_occ->error_code),
                    "MISSED_AWAITING_DECISION");
      } else if (m_idx >= 0 && s_markers[m_idx].state == MARKER_SKIPPED &&
                 s_markers[m_idx].last_occurrence_timestamp == (int64_t)occ_time) {
        new_occ->state = OCC_STATE_FAILED;
        restore_skipped_marker_code(s_markers[m_idx].command_id,
                                    new_occ->error_code,
                                    sizeof(new_occ->error_code));
      } else if ((int64_t)now > active_end_time) {
        bool has_pool =
            (strcmp(rs->action, "FERTIGATION") == 0 ||
             strcmp(rs->action, "MIXING") == 0) &&
            (mixing_pool_load(&s_scratch_pool) == ESP_OK &&
             s_scratch_pool.is_active && !s_scratch_pool.is_test &&
             strcasecmp(s_scratch_pool.gh_id, rs->gh_id) == 0);
        if (has_pool) {
          new_occ->state = OCC_STATE_AWAITING_DECISION;
          copy_string(new_occ->error_code, sizeof(new_occ->error_code),
                      "MISSED_AWAITING_DECISION");
          marker_update(rs, MARKER_MISSED, (int64_t)occ_time, now,
                        "MISSED_AWAITING_DECISION");
        } else {
          new_occ->state = OCC_STATE_FAILED;
          copy_string(new_occ->error_code, sizeof(new_occ->error_code),
                      "SCHEDULE_MISSED_STALE");
          if (m_idx < 0 || s_markers[m_idx].state != MARKER_COMPLETE ||
              s_markers[m_idx].last_occurrence_timestamp != (int64_t)occ_time) {
            marker_update(rs, MARKER_SKIPPED, (int64_t)occ_time, now,
                          "SCHEDULE_MISSED_STALE");
          }
        }
      } else {
        new_occ->state = OCC_STATE_PENDING;
      }
    }
  }

  for (size_t i = 0; i < s_today_occurrence_count; i++) {
    for (size_t j = i + 1; j < s_today_occurrence_count; j++) {
      bool swap = false;
      if (s_today_occurrences[i].scheduled_timestamp >
          s_today_occurrences[j].scheduled_timestamp) {
        swap = true;
      } else if (s_today_occurrences[i].scheduled_timestamp ==
                 s_today_occurrences[j].scheduled_timestamp) {
        if (strcmp(s_today_occurrences[i].gh_id, s_today_occurrences[j].gh_id) >
            0) {
          swap = true;
        }
      }
      if (swap) {
        today_occurrence_t temp = s_today_occurrences[i];
        s_today_occurrences[i] = s_today_occurrences[j];
        s_today_occurrences[j] = temp;
      }
    }
  }

  /* Synchronize paired MIXING <-> FERTIGATION timestamps and shared recipe targets */
  for (size_t i = 0; i < s_today_occurrence_count; i++) {
    today_occurrence_t *occ = &s_today_occurrences[i];
    if (strcmp(occ->action, "FERTIGATION") == 0) {
      occ->paired_fertigation_ts = occ->scheduled_timestamp;
    } else if (strcmp(occ->action, "MIXING") == 0) {
      today_occurrence_t *fert_p = find_paired_fertigation_occurrence(occ);
      if (fert_p) {
        occ->paired_fertigation_ts = fert_p->scheduled_timestamp;
        fert_p->paired_fertigation_ts = fert_p->scheduled_timestamp;
        if (!occ->linked_schedule_id[0]) {
          copy_string(occ->linked_schedule_id, sizeof(occ->linked_schedule_id),
                      fert_p->schedule_id);
        }
        if (!fert_p->linked_schedule_id[0]) {
          copy_string(fert_p->linked_schedule_id,
                      sizeof(fert_p->linked_schedule_id), occ->schedule_id);
        }
        if (fert_p->target_water_ml <= 0 && occ->target_water_ml > 0) {
          fert_p->target_water_ml = occ->target_water_ml;
        } else if (occ->target_water_ml <= 0 && fert_p->target_water_ml > 0) {
          occ->target_water_ml = fert_p->target_water_ml;
        }
        if (fert_p->dosing_a_ml <= 0 && occ->dosing_a_ml > 0) {
          fert_p->dosing_a_ml = occ->dosing_a_ml;
        } else if (occ->dosing_a_ml <= 0 && fert_p->dosing_a_ml > 0) {
          occ->dosing_a_ml = fert_p->dosing_a_ml;
        }
        if (fert_p->dosing_b_ml <= 0 && occ->dosing_b_ml > 0) {
          fert_p->dosing_b_ml = occ->dosing_b_ml;
        } else if (occ->dosing_b_ml <= 0 && fert_p->dosing_b_ml > 0) {
          occ->dosing_b_ml = fert_p->dosing_b_ml;
        }
        if (fert_p->threshold_percent == 0 && occ->threshold_percent > 0) {
          fert_p->threshold_percent = occ->threshold_percent;
        } else if (occ->threshold_percent == 0 && fert_p->threshold_percent > 0) {
          occ->threshold_percent = fert_p->threshold_percent;
        }
        if (fert_p->post_mix_duration_sec == 0 && occ->post_mix_duration_sec > 0) {
          fert_p->post_mix_duration_sec = occ->post_mix_duration_sec;
        } else if (occ->post_mix_duration_sec == 0 && fert_p->post_mix_duration_sec > 0) {
          occ->post_mix_duration_sec = fert_p->post_mix_duration_sec;
        }
      }
    }
  }

  enforce_latest_missed_schedule_policy(now);
}

static void try_enqueue_pending_preparations(time_t now) {
  const system_storage_state_t *st = storage_mgr_get_state();
  if (st && st->safe_boot_active) {
    return;
  }

  enforce_latest_missed_schedule_policy(now);

  /* FIX 2026-10-14: Reconcile ghost READY_TO_SEND occurrences.
   * Jika occurrence READY_TO_SEND tapi delivery slot-nya sudah tidak ada
   * (di-ack / di-clear / hilang), reset ke PENDING agar bisa di-mixing ulang.
   * Tanpa ini, ghost READY_TO_SEND memblokir GH selamanya (is_gh_occupied). */
  for (size_t i = 0; i < s_today_occurrence_count; i++) {
    today_occurrence_t *occ = &s_today_occurrences[i];
    if (occ->state == OCC_STATE_READY_TO_SEND) {
      bool ready = (occ->batch_id[0] != '\0') ||
          fertigation_mgr_is_batch_ready(occ->gh_id, occ->occurrence_id) ||
          fertigation_mgr_is_batch_ready(occ->gh_id, NULL);
      if (!ready) {
        size_t dslot_count = 0;
        if (fertigation_mgr_get_delivery_slots(s_scratch_dslots, FERT_MAX_DELIVERY_SLOTS,
                                               &dslot_count) == ESP_OK) {
          for (size_t s = 0; s < dslot_count; s++) {
            if (s_scratch_dslots[s].occupied &&
                strcasecmp(s_scratch_dslots[s].gh_id, occ->gh_id) == 0 &&
                (s_scratch_dslots[s].state == DELIVERY_SLOT_READY_TO_SEND ||
                 s_scratch_dslots[s].state == DELIVERY_SLOT_DISTRIBUTING)) {
              ready = true;
              break;
            }
          }
        }
      }
      if (!ready) {
        int64_t cutoff = scheduler_get_fertigation_execution_cutoff(occ->gh_id, occ->scheduled_timestamp);
        if (cutoff > 0 && (int64_t)now > cutoff) {
          ESP_LOGW(TAG,
                   "Ghost READY_TO_SEND occurrence %s (GH %s) slot cleared and past cutoff; marking FAILED (no re-mixing)",
                   occ->occurrence_id, occ->gh_id);
          occ->state = OCC_STATE_FAILED;
          copy_string(occ->error_code, sizeof(occ->error_code), "DISCARDED_OR_EXPIRED");
        } else {
          ESP_LOGW(TAG,
                   "Ghost READY_TO_SEND occurrence %s (GH %s) has no delivery "
                   "slot; reset to PENDING for re-mixing",
                   occ->occurrence_id, occ->gh_id);
          occ->state = OCC_STATE_PENDING;
          occ->batch_id[0] = '\0';
          occ->queue_id[0] = '\0';
        }
      }
    }
  }

  /* Reconcile future unstarted occurrences ((int64_t)now < occ->scheduled_timestamp):
   * An occurrence whose scheduled time is in the future must remain PENDING unless the schedule
   * itself was explicitly disabled by the user (DISABLED_BY_OPERATOR / rs->enabled == false).
   * Discarding a prior batch must NEVER kill future unstarted schedules! */
  for (size_t i = 0; i < s_today_occurrence_count; i++) {
    today_occurrence_t *occ = &s_today_occurrences[i];
    if (occ->state == OCC_STATE_FAILED &&
        (int64_t)now < occ->scheduled_timestamp) {
      runtime_schedule_t *rs = find_schedule_by_id(occ->schedule_id);
      if (rs && !rs->valid) {
        continue;
      }
      if (strcmp(occ->error_code, "DISABLED_BY_OPERATOR") == 0) {
        continue;
      }
      ESP_LOGI(TAG,
               "Reconciling future unstarted occurrence %s (sched %lld > %lld) to PENDING",
               occ->occurrence_id, (long long)occ->scheduled_timestamp,
               (long long)now);
      occ->state = OCC_STATE_PENDING;
      occ->queue_id[0] = '\0';
      occ->batch_id[0] = '\0';
      occ->error_code[0] = '\0';
      occ->affected_component_id[0] = '\0';
      if (rs && rs->marker_state == MARKER_SKIPPED) {
        rs->marker_state = MARKER_EMPTY;
        marker_update(rs, MARKER_EMPTY, 0, 0, NULL);
      }
    }
  }

  /* 0. Reconcile existing delivery slots per strict origin verification (Rule 1
   * & Rule 2) */
  delivery_slot_t *dslots = s_scratch_dslots;
  memset(dslots, 0, sizeof(s_scratch_dslots));
  {
    size_t dslot_count = 0;
    if (fertigation_mgr_get_delivery_slots(dslots, FERT_MAX_DELIVERY_SLOTS,
                                           &dslot_count) == ESP_OK) {
      for (size_t s = 0; s < dslot_count; s++) {
        if (!dslots[s].occupied ||
            dslots[s].state != DELIVERY_SLOT_READY_TO_SEND)
          continue;

        today_occurrence_t *occ = verify_batch_schedule_origin(&dslots[s]);
        if (occ) {
          /* Link slot and occurrence if missing */
          if (!dslots[s].occurrence_id[0] ||
              strcmp(dslots[s].occurrence_id, occ->occurrence_id) != 0) {
            fertigation_mgr_link_delivery_slot(occ->gh_id, occ->occurrence_id,
                                               occ->schedule_id);
          }
          if (!occ->batch_id[0] ||
              strcmp(occ->batch_id, dslots[s].batch_id) != 0) {
            copy_string(occ->batch_id, sizeof(occ->batch_id),
                        dslots[s].batch_id);
          }

          if ((int64_t)now >= occ->scheduled_timestamp) {
            /* Rule 1: Batch originates from past/due schedule -> immediately
             * distribute */
            runtime_schedule_t *rs = find_schedule_by_id(occ->schedule_id);
            if (!rs || !rs->valid || occ->state == OCC_STATE_FAILED) {
              static time_t s_last_skip_warn = 0;
              if (now - s_last_skip_warn >= 60) {
                s_last_skip_warn = now;
                ESP_LOGW(TAG,
                         "Slot %s for GH %s originates from disabled/failed schedule %s; skipping distribution",
                         dslots[s].batch_id, dslots[s].gh_id, occ->schedule_id);
              }
              continue;
            }
            int64_t cutoff = scheduler_get_fertigation_execution_cutoff(occ->gh_id, occ->scheduled_timestamp);
            if ((int64_t)now > cutoff) {
              continue;
            }
            if (occ->state != OCC_STATE_DISTRIBUTING) {
              ESP_LOGI(TAG,
                       "Rule 1: Slot %s for GH %s is from past/due schedule "
                       "(%lld <= %lld) -> distributing immediately",
                       dslots[s].batch_id, dslots[s].gh_id,
                       (long long)occ->scheduled_timestamp, (long long)now);
              esp_err_t err = fertigation_mgr_trigger_distribution(
                  dslots[s].gh_id, occ->occurrence_id);
              if (err == ESP_OK) {
                occ->state = OCC_STATE_DISTRIBUTING;
              }
            }
          } else {
            /* Rule 2: Batch originates from future premix schedule -> hold in
             * tank until scheduled timestamp */
            occ->state = OCC_STATE_READY_TO_SEND;
            ESP_LOGD(TAG,
                     "Rule 2: Slot %s for GH %s premixed for future schedule "
                     "(%lld > %lld) -> holding in tank",
                     dslots[s].batch_id, dslots[s].gh_id,
                     (long long)occ->scheduled_timestamp, (long long)now);
          }
        } else {
          /* Unverified origin: DO NOT discard, DO NOT purge, DO NOT distribute!
           * Hold safe in tank per Mandate. */
          ESP_LOGW(TAG,
                   "Delivery slot %s for GH %s origin UNVERIFIED; holding "
                   "safely in mixing tank pending operator verification",
                   dslots[s].batch_id, dslots[s].gh_id);
        }
      }
    }
  }

  /* Just-In-Time (JIT) Mixing Execution:
   * Only enqueue batch preparation when the occurrence's scheduled time has
   * arrived.
   */
  if (fertigation_mgr_is_recovery_required()) {
    return;
  }
  if (s_dosing_queue_count >= MAX_DOSING_QUEUE) {
    return;
  }
  for (size_t i = 0; i < s_today_occurrence_count; i++) {
    today_occurrence_t *occ = &s_today_occurrences[i];
    if (occ->state == OCC_STATE_PENDING ||
        occ->state == OCC_STATE_WAITING_BATCH) {
      /* Replay guard: Occurrence or its marker already completed */
      if (occ->completed_timestamp > 0) {
        occ->state = OCC_STATE_COMPLETED;
        continue;
      }
      int m_idx = find_marker(occ->schedule_id);
      if (m_idx < 0) {
        runtime_schedule_t *rs_tmp = find_schedule_by_id(occ->schedule_id);
        if (rs_tmp) m_idx = find_marker(rs_tmp->compiled_id);
      }
      if (m_idx >= 0 && s_markers[m_idx].state == MARKER_COMPLETE && s_markers[m_idx].last_occurrence_timestamp > 0) {
        occ->state = OCC_STATE_COMPLETED;
        occ->completed_timestamp = s_markers[m_idx].last_execution_timestamp;
        continue;
      }

      runtime_schedule_t *rs = find_schedule_by_id(occ->schedule_id);
      if (!rs)
        continue;

      today_occurrence_t *paired_mix_check =
          (strcmp(rs->action, "FERTIGATION") == 0)
              ? find_paired_mixing_occurrence(occ)
              : NULL;
      int64_t lead_sec =
          (rs->mixing_lead_time_min > 0 ? rs->mixing_lead_time_min : 15) * 60;
      int64_t prep_time =
          (strcmp(rs->action, "FERTIGATION") == 0 && !paired_mix_check)
              ? (occ->scheduled_timestamp - lead_sec)
              : occ->scheduled_timestamp;

      if ((int64_t)now < prep_time) {
        continue;
      }

      int64_t cutoff = scheduler_get_fertigation_execution_cutoff(occ->gh_id, occ->scheduled_timestamp);
      if (cutoff > 0 && (int64_t)now > cutoff) {
        ESP_LOGW(TAG,
                 "try_enqueue_pending_preparations: Occurrence %s (sched %lld) past execution cutoff %lld (now %lld); marking FAILED/STALE",
                 occ->occurrence_id, (long long)occ->scheduled_timestamp, (long long)cutoff, (long long)now);
        occ->state = OCC_STATE_FAILED;
        copy_string(occ->error_code, sizeof(occ->error_code), "SCHEDULE_MISSED_STALE");
        int m_idx = find_marker(rs->compiled_id);
        if (m_idx < 0 || s_markers[m_idx].state != MARKER_COMPLETE ||
            s_markers[m_idx].last_occurrence_timestamp != occ->scheduled_timestamp) {
          marker_update(rs, MARKER_SKIPPED, occ->scheduled_timestamp, now, "SCHEDULE_MISSED_STALE");
        }
        continue;
      }

      bool batch_ready = fertigation_mgr_is_batch_ready(occ->gh_id, NULL);
      if (!batch_ready) {
        for (size_t k = 0; k < s_today_occurrence_count; k++) {
          if (strcasecmp(s_today_occurrences[k].gh_id, occ->gh_id) == 0 &&
              s_today_occurrences[k].state == OCC_STATE_READY_TO_SEND &&
              s_today_occurrences[k].batch_id[0] != '\0') {
            batch_ready = true;
            break;
          }
        }
      }

      if (batch_ready) {
        if (strcmp(rs->action, "FERTIGATION") == 0) {
          if ((int64_t)now >= occ->scheduled_timestamp) {
            esp_err_t err = fertigation_mgr_trigger_distribution(
                occ->gh_id, occ->occurrence_id);
            if (err == ESP_OK) {
              occ->state = OCC_STATE_DISTRIBUTING;
              ESP_LOGI(TAG,
                       "JIT: Batch already ready for GH %s -> distributing "
                       "immediately",
                       occ->gh_id);
            }
          } else {
            occ->state = OCC_STATE_READY_TO_SEND;
          }
        }
        continue;
      }

      /* If a batch is already actively being prepared for this GH, or if a
       * paired MIXING occurrence owns preparation for this cycle, wait for it */
      if (strcmp(rs->action, "FERTIGATION") == 0) {
        today_occurrence_t *paired_mix = find_paired_mixing_occurrence(occ);
        if (paired_mix) {
          if (paired_mix->state == OCC_STATE_PENDING ||
              paired_mix->state == OCC_STATE_PREPARING ||
              paired_mix->state == OCC_STATE_WAITING_BATCH) {
            occ->state = OCC_STATE_WAITING_BATCH;
            continue;
          }
          if (paired_mix->state == OCC_STATE_FAILED) {
            occ->state = OCC_STATE_FAILED;
            copy_string(occ->error_code, sizeof(occ->error_code),
                        paired_mix->error_code[0] ? paired_mix->error_code
                                                  : "MIXING_FAILED");
            continue;
          }
          if (paired_mix->state == OCC_STATE_COMPLETED) {
            continue;
          }
        }
        bool is_preparing = false;
        for (size_t j = 0; j < s_today_occurrence_count; j++) {
          if (strcasecmp(s_today_occurrences[j].gh_id, occ->gh_id) == 0 &&
              s_today_occurrences[j].state == OCC_STATE_PREPARING) {
            is_preparing = true;
            break;
          }
        }
        if (is_preparing) {
          occ->state = OCC_STATE_WAITING_BATCH;
          continue;
        }
      }

      if (!is_gh_occupied(occ->gh_id) && !is_gh_in_queue(occ->gh_id)) {
        esp_err_t err = enqueue_preparation(occ);
        if (err == ESP_OK) {
          ESP_LOGI(TAG,
                   "JIT Mixing: Preparation enqueued for GH %s: occurrence %s "
                   "(sched timestamp %lld)",
                   occ->gh_id, occ->occurrence_id,
                   (long long)occ->scheduled_timestamp);
        }
        if (s_dosing_queue_count >= MAX_DOSING_QUEUE) {
          break;
        }
      }
    }
  }
}

static void force_due_fertigation_trigger(time_t now) { (void)now; }

static void rebuild_dosing_queue_on_boot(time_t now) {
  /* On boot, if any occurrence was stuck in PREPARING or WAITING_BATCH but
   * queue was lost in RAM, check if a mixing_pool checkpoint exists */
  bool pool_avail = (mixing_pool_load(&s_scratch_pool) == ESP_OK && s_scratch_pool.is_active && !s_scratch_pool.is_test);

  for (size_t i = 0; i < s_today_occurrence_count; i++) {
    if (s_today_occurrences[i].state == OCC_STATE_PREPARING ||
        s_today_occurrences[i].state == OCC_STATE_WAITING_BATCH) {
      runtime_schedule_t *rs = find_schedule_by_id(s_today_occurrences[i].schedule_id);
      if (!rs || !rs->valid) {
        s_today_occurrences[i].state = OCC_STATE_FAILED;
        copy_string(s_today_occurrences[i].error_code, sizeof(s_today_occurrences[i].error_code), "DISABLED_BY_OPERATOR");
        continue;
      }
      bool in_q = false;
      for (size_t q = 0; q < s_dosing_queue_count; q++) {
        if (strcmp(s_dosing_queue[q].occurrence_id,
                   s_today_occurrences[i].occurrence_id) == 0) {
          in_q = true;
          break;
        }
      }
      if (!in_q) {
        if (s_mixing_running) {
          /* Physical mixing is actively running; preserve active state */
          continue;
        }
        if (pool_avail && (strcasecmp(s_scratch_pool.gh_id, s_today_occurrences[i].gh_id) == 0 ||
                           (s_today_occurrences[i].batch_id[0] && strcmp(s_scratch_pool.batch_id, s_today_occurrences[i].batch_id) == 0))) {
          s_today_occurrences[i].state = OCC_STATE_AWAITING_DECISION;
          copy_string(s_today_occurrences[i].error_code, sizeof(s_today_occurrences[i].error_code), "MISSED_AWAITING_DECISION");
          runtime_schedule_t *rs = find_schedule_by_id(s_today_occurrences[i].schedule_id);
          if (rs) {
            marker_update(rs, MARKER_MISSED, s_today_occurrences[i].scheduled_timestamp, now, "Interrupted mixing awaiting operator decision");
          }
        } else {
          s_today_occurrences[i].state = OCC_STATE_PENDING;
          s_today_occurrences[i].queue_id[0] = '\0';
          s_today_occurrences[i].batch_id[0] = '\0';
        }
      }
    }
  }
  try_enqueue_pending_preparations(now);
}

static void process_dosing_queue(time_t now) {
  if (s_dosing_queue_count == 0)
    return;

  dosing_queue_entry_t *head = &s_dosing_queue[0];
  fertigation_state_t fert_st = fertigation_mgr_get_state();

  if (head->state == QUEUE_STATE_FAILED) {
    ESP_LOGE(TAG,
             "Queue head %s (GH %s) FAILED (code: %s); removing so next batch "
             "can run",
             head->queue_id, head->gh_id,
             head->error_code[0] ? head->error_code : "UNKNOWN");
    (void)event_mgr_log(
        LOG_LEVEL_ERROR, "SCHEDULER", "DOSING_QUEUE_HEAD_FAILED",
        head->error_code[0] ? head->error_code
                            : "Dosing batch could not be dispatched and was "
                              "removed from the queue",
        NULL);
    for (size_t i = 0; i < s_today_occurrence_count; i++) {
      if (strcmp(s_today_occurrences[i].occurrence_id, head->occurrence_id) ==
          0) {
        s_today_occurrences[i].state = OCC_STATE_FAILED;
        copy_string(s_today_occurrences[i].error_code,
                    sizeof(s_today_occurrences[i].error_code),
                    head->error_code[0] ? head->error_code : "DISPATCH_FAILED");
        copy_string(s_today_occurrences[i].affected_component_id,
                    sizeof(s_today_occurrences[i].affected_component_id),
                    head->affected_component_id);
        break;
      }
    }
    for (size_t i = 1; i < s_dosing_queue_count; i++) {
      s_dosing_queue[i - 1] = s_dosing_queue[i];
    }
    s_dosing_queue_count--;
    return;
  }

  if (head->state == QUEUE_STATE_PENDING) {
    const system_storage_state_t *st_check = storage_mgr_get_state();
    if (st_check && st_check->safe_boot_active) {
      return;
    }
    if (s_mixing_running) {
      if (strcasecmp(s_active_mixing_cfg.gh_id, head->gh_id) == 0) {
        head->state = QUEUE_STATE_ACTIVE;
        head->dispatched_at_ms = (int64_t)(esp_timer_get_time() / 1000ULL);
      }
      return;
    }
    if (fert_st == FERT_STATE_IDLE && !fertigation_mgr_is_recovery_required()) {
      runtime_schedule_t *sched = find_schedule_by_id(head->schedule_id);
      if (sched && sched->fertigation_payload_json[0]) {
        command_item_t *cmd = calloc(1, sizeof(command_item_t));
        if (cmd) {
          snprintf(cmd->command_id, sizeof(cmd->command_id), "cmd-%llu-%.15s",
                   (unsigned long long)(esp_timer_get_time() / 1000ULL),
                   head->queue_id);
          copy_string(head->command_id, sizeof(head->command_id),
                      cmd->command_id);
          cmd->type = CMD_TYPE_FERTIGATION_BATCH;
          cmd->status = CMD_STATUS_PENDING;
          cmd->param_on = true;
          const system_storage_state_t *st = storage_mgr_get_state();
          cmd->configuration_version = st ? st->config_version : 0;
          copy_string(cmd->source, sizeof(cmd->source), "SCHEDULER");
          copy_string(cmd->target_complex_id, sizeof(cmd->target_complex_id),
                      (st && st->complex_id[0]) ? st->complex_id
                                                : sched->complex_id);
          copy_string(cmd->target_gh_id, sizeof(cmd->target_gh_id),
                      head->gh_id);
          cmd->submitted_at = (int64_t)now;

          cJSON *root = cJSON_Parse(sched->fertigation_payload_json);
          if (root) {
            cJSON_AddStringToObject(root, "queueId", head->queue_id);
            cJSON_AddStringToObject(root, "occurrenceId", head->occurrence_id);
            if (!cJSON_GetObjectItem(root, "scheduleId")) {
              cJSON_AddStringToObject(root, "scheduleId", head->schedule_id);
            }
            cJSON_AddStringToObject(root, "batchId", head->batch_id);
            cJSON_AddStringToObject(root, "runId", head->batch_id);
            cJSON_AddStringToObject(root, "targetGhId", head->gh_id);
            cJSON_AddStringToObject(root, "source", "SCHEDULER");
            if (st) {
              cJSON_ReplaceItemInObject(root, "configurationVersion",
                                        cJSON_CreateNumber(st->config_version));
              char cur_hash[80] = {0};
              if (st->config_hash[0])
                copy_string(cur_hash, sizeof(cur_hash), st->config_hash);
              else if (st->config_crc != 0)
                snprintf(cur_hash, sizeof(cur_hash), "%08lx",
                         (unsigned long)st->config_crc);
              if (cur_hash[0])
                cJSON_ReplaceItemInObject(root, "configurationHash",
                                          cJSON_CreateString(cur_hash));
              cJSON *pl = cJSON_GetObjectItem(root, "executionPlan");
              if (!pl)
                pl = cJSON_GetObjectItem(root, "plan");
              if (!pl)
                pl = cJSON_GetObjectItem(root, "fertigationPlan");
              if (pl) {
                if (!cJSON_GetObjectItem(root, "executionPlan")) {
                  cJSON_AddItemToObject(root, "executionPlan",
                                        cJSON_Duplicate(pl, true));
                  pl = cJSON_GetObjectItem(root, "executionPlan");
                }
                cJSON_ReplaceItemInObject(
                    pl, "configurationVersion",
                    cJSON_CreateNumber(st->config_version));
                if (cur_hash[0])
                  cJSON_ReplaceItemInObject(pl, "configurationHash",
                                            cJSON_CreateString(cur_hash));
                cJSON *md = cJSON_GetObjectItem(pl, "mixingDurationSec");
                if (!md || !cJSON_IsNumber(md) || md->valuedouble < 0) {
                  cJSON_AddNumberToObject(pl, "mixingDurationSec", 0);
                }
                /* Enforce raw water pump for mixing: must be pump_submersible,
                 * never pump_well (pompa besar) */
                cJSON *comps = cJSON_GetObjectItem(pl, "components");
                if (comps) {
                  cJSON *rw = cJSON_GetObjectItem(comps, "rawWater");
                  if (!rw || !cJSON_IsString(rw) ||
                      strcmp(rw->valuestring, "pump_well") == 0) {
                    cJSON_ReplaceItemInObject(
                        comps, "rawWater",
                        cJSON_CreateString("pump_submersible"));
                  }
                }
                cJSON *res_arr = cJSON_GetObjectItem(pl, "resources");
                if (res_arr && cJSON_IsArray(res_arr)) {
                  cJSON *ritem = NULL;
                  cJSON_ArrayForEach(ritem, res_arr) {
                    cJSON *cid = cJSON_GetObjectItem(ritem, "componentId");
                    if (cid && cJSON_IsString(cid) &&
                        strcmp(cid->valuestring, "pump_well") == 0) {
                      cJSON_ReplaceItemInObject(
                          ritem, "componentId",
                          cJSON_CreateString("pump_submersible"));
                      cJSON_ReplaceItemInObject(
                          ritem, "resourceId",
                          cJSON_CreateString("pump_submersible"));
                    }
                  }
                }
              }
            }
            char *pstr = cJSON_PrintUnformatted(root);
            if (pstr) {
              copy_string(cmd->fertigation_payload_json,
                          sizeof(cmd->fertigation_payload_json), pstr);
              free(pstr);
            }
            cJSON_Delete(root);
          } else {
            copy_string(cmd->fertigation_payload_json,
                        sizeof(cmd->fertigation_payload_json),
                        sched->fertigation_payload_json);
          }

          esp_err_t err = command_mgr_submit(cmd, NULL);
          free(cmd);
          if (err == ESP_OK) {
            head->state = QUEUE_STATE_DISPATCHED;
            head->dispatched_at_ms = (int64_t)(esp_timer_get_time() / 1000ULL);
            ESP_LOGI(TAG, "Global Dosing Queue HEAD %s dispatched (cmd: %s)",
                     head->queue_id, head->command_id);
            if (s_mixing_running || transfer_mgr_is_fertigation_running()) {
              head->state = QUEUE_STATE_ACTIVE;
              ESP_LOGI(TAG, "Queue entry %s transitioned to ACTIVE immediately", head->queue_id);
            }
          } else {
            ESP_LOGE(TAG, "Global Dosing Queue HEAD %s dispatch rejected: %d",
                     head->queue_id, err);
            char rej_code[32] = {0}, rej_comp[32] = {0};
            fertigation_mgr_get_last_rejection(rej_code, sizeof(rej_code),
                                               rej_comp, sizeof(rej_comp));
            if (rej_code[0]) {
              copy_string(head->error_code, sizeof(head->error_code), rej_code);
              copy_string(head->affected_component_id,
                          sizeof(head->affected_component_id), rej_comp);
            } else {
              copy_string(head->error_code, sizeof(head->error_code),
                          "DISPATCH_REJECTED");
            }
            head->state = QUEUE_STATE_FAILED;
          }
        } else {
          copy_string(head->error_code, sizeof(head->error_code),
                      "MEMORY_ALLOC_FAILED");
          head->state = QUEUE_STATE_FAILED;
        }
      } else {
        copy_string(head->error_code, sizeof(head->error_code),
                    "INVALID_RECIPE_PARAMETERS");
        head->state = QUEUE_STATE_FAILED;
      }
    }
  } else if (head->state == QUEUE_STATE_DISPATCHED) {
    if (fert_st == FERT_STATE_PRECHECK || fert_st == FERT_STATE_MIXING ||
        fert_st == FERT_STATE_DELIVERING || s_mixing_running ||
        transfer_mgr_is_fertigation_running()) {
      char q_id[48] = {0}, occ_id[48] = {0}, b_id[48] = {0}, gh[48] = {0};
      fertigation_mgr_get_correlation(q_id, sizeof(q_id), occ_id,
                                      sizeof(occ_id), b_id, sizeof(b_id), gh,
                                      sizeof(gh));
      head->state = QUEUE_STATE_ACTIVE;
      ESP_LOGI(TAG,
               "Queue entry %s confirmed ACTIVE by physical execution",
               head->queue_id);
    }

    if (head->state == QUEUE_STATE_DISPATCHED) {
      const char *cmd_id =
          head->command_id[0] ? head->command_id : head->queue_id;
      cmd_status_enum_t c_status;
      char c_res_code[48] = {0};
      if (command_mgr_get_status(cmd_id, &c_status, c_res_code,
                                 sizeof(c_res_code)) == ESP_OK) {
        if ((c_status == CMD_STATUS_FAILED || c_status == CMD_STATUS_REJECTED) &&
            !(s_mixing_running &&
              strcasecmp(s_active_mixing_cfg.gh_id, head->gh_id) == 0)) {
          ESP_LOGW(
              TAG,
              "Queue entry %s command %s terminated early with status %d (%s)",
              head->queue_id, cmd_id, (int)c_status, c_res_code);
          head->state = QUEUE_STATE_FAILED;
          copy_string(head->error_code, sizeof(head->error_code),
                      c_res_code[0] ? c_res_code : "COMMAND_FAILED");
          for (size_t i = 0; i < s_today_occurrence_count; i++) {
            if (strcmp(s_today_occurrences[i].occurrence_id,
                       head->occurrence_id) == 0) {
              if ((int64_t)now < s_today_occurrences[i].scheduled_timestamp) {
                s_today_occurrences[i].state = OCC_STATE_PENDING;
                s_today_occurrences[i].queue_id[0] = '\0';
                s_today_occurrences[i].batch_id[0] = '\0';
                s_today_occurrences[i].error_code[0] = '\0';
                s_today_occurrences[i].affected_component_id[0] = '\0';
              } else {
                s_today_occurrences[i].state = OCC_STATE_FAILED;
                copy_string(s_today_occurrences[i].error_code,
                            sizeof(s_today_occurrences[i].error_code),
                            head->error_code);
              }
              break;
            }
          }
          for (size_t i = 1; i < s_dosing_queue_count; i++) {
            s_dosing_queue[i - 1] = s_dosing_queue[i];
          }
          s_dosing_queue_count--;
        }
      }
    }

    int64_t now_ms = (int64_t)(esp_timer_get_time() / 1000ULL);
    if (head->state == QUEUE_STATE_DISPATCHED &&
        (now_ms - head->dispatched_at_ms > 15000)) {
      if (s_mixing_running || transfer_mgr_is_fertigation_running()) {
        head->state = QUEUE_STATE_ACTIVE;
        ESP_LOGI(TAG,
                 "Queue entry %s transitioned to ACTIVE (%s in progress)",
                 head->queue_id, s_mixing_running ? "mixing" : "fertigation");
      } else {
        ESP_LOGE(TAG, "Queue entry %s physical start watchdog expired",
                 head->queue_id);
        head->state = QUEUE_STATE_FAILED;
        copy_string(head->error_code, sizeof(head->error_code),
                    "WATCHDOG_TIMEOUT");
        for (size_t i = 0; i < s_today_occurrence_count; i++) {
          if (strcmp(s_today_occurrences[i].occurrence_id,
                     head->occurrence_id) == 0) {
            if ((int64_t)now < s_today_occurrences[i].scheduled_timestamp) {
              s_today_occurrences[i].state = OCC_STATE_PENDING;
              s_today_occurrences[i].queue_id[0] = '\0';
              s_today_occurrences[i].batch_id[0] = '\0';
              s_today_occurrences[i].error_code[0] = '\0';
              s_today_occurrences[i].affected_component_id[0] = '\0';
            } else {
              s_today_occurrences[i].state = OCC_STATE_FAILED;
              copy_string(s_today_occurrences[i].error_code,
                          sizeof(s_today_occurrences[i].error_code),
                          "WATCHDOG_TIMEOUT");
            }
            break;
          }
        }
        for (size_t i = 1; i < s_dosing_queue_count; i++) {
          s_dosing_queue[i - 1] = s_dosing_queue[i];
        }
        s_dosing_queue_count--;
      }
    }
  } else if (head->state == QUEUE_STATE_ACTIVE) {
    char q_id[48] = {0}, occ_id[48] = {0}, b_id[48] = {0}, gh[48] = {0};
    fertigation_mgr_get_correlation(q_id, sizeof(q_id), occ_id, sizeof(occ_id),
                                    b_id, sizeof(b_id), gh, sizeof(gh));
    bool batch_is_ready =
        fertigation_mgr_is_batch_ready(head->gh_id, head->occurrence_id);
    if (!batch_is_ready) {
      /* Also check if any delivery slot for this GH has this batch ready */
      size_t dslot_count = 0;
      if (fertigation_mgr_get_delivery_slots(s_scratch_dslots, FERT_MAX_DELIVERY_SLOTS,
                                             &dslot_count) == ESP_OK) {
        for (size_t s = 0; s < dslot_count; s++) {
          if (s_scratch_dslots[s].occupied &&
              strcasecmp(s_scratch_dslots[s].gh_id, head->gh_id) == 0 &&
              (s_scratch_dslots[s].state == DELIVERY_SLOT_READY_TO_SEND ||
               s_scratch_dslots[s].state == DELIVERY_SLOT_DISTRIBUTING)) {
            if (strcmp(s_scratch_dslots[s].batch_id, head->batch_id) == 0 ||
                (s_scratch_dslots[s].occurrence_id[0] &&
                 strcmp(s_scratch_dslots[s].occurrence_id, head->occurrence_id) == 0)) {
              batch_is_ready = true;
              break;
            }
          }
        }
      }
    }

    if (batch_is_ready) {
      head->state = QUEUE_STATE_COMPLETED;
      ESP_LOGI(TAG,
               "Batch %s completed preparation, reached READY_TO_SEND (mixing "
               "tank READY_TO_FERTIGATE)",
               head->batch_id);

      /* Ensure delivery slot is linked */
      fertigation_mgr_link_delivery_slot(head->gh_id, head->occurrence_id,
                                         head->schedule_id);

      today_occurrence_t *occ = NULL;
      for (size_t i = 0; i < s_today_occurrence_count; i++) {
        if (strcmp(s_today_occurrences[i].occurrence_id, head->occurrence_id) ==
            0) {
          occ = &s_today_occurrences[i];
          break;
        }
      }

      if (occ) {
        runtime_schedule_t *rs = find_schedule_by_id(occ->schedule_id);
        if (rs && strcmp(rs->action, "MIXING") == 0) {
          /* Mixing occurrence is completed! */
          occ->state = OCC_STATE_COMPLETED;
          ESP_LOGI(TAG, "Mixing occurrence %s completed preparation for GH %s",
                   occ->occurrence_id, head->gh_id);
          marker_update(rs, MARKER_COMPLETE, occ->scheduled_timestamp,
                        (int64_t)now, head->batch_id);
          /* Find and link the paired upcoming FERTIGATION occurrence for this
           * GH */
          for (size_t j = 0; j < s_today_occurrence_count; j++) {
            if (strcasecmp(s_today_occurrences[j].gh_id, head->gh_id) == 0 &&
                (s_today_occurrences[j].state == OCC_STATE_PENDING ||
                 s_today_occurrences[j].state == OCC_STATE_WAITING_BATCH)) {
              runtime_schedule_t *frs =
                  find_schedule_by_id(s_today_occurrences[j].schedule_id);
              if (frs && strcmp(frs->action, "FERTIGATION") == 0) {
                copy_string(s_today_occurrences[j].batch_id,
                            sizeof(s_today_occurrences[j].batch_id),
                            head->batch_id);
                fertigation_mgr_link_delivery_slot(
                    head->gh_id, s_today_occurrences[j].occurrence_id,
                    s_today_occurrences[j].schedule_id);

                if ((int64_t)now >=
                    s_today_occurrences[j].scheduled_timestamp) {
                  /* Scheduled time has arrived or passed! Distribute
                   * immediately! */
                  esp_err_t err = fertigation_mgr_trigger_distribution(
                      head->gh_id, s_today_occurrences[j].occurrence_id);
                  if (err == ESP_OK) {
                    s_today_occurrences[j].state = OCC_STATE_DISTRIBUTING;
                    ESP_LOGI(TAG,
                             "Due FERTIGATION occurrence %s immediately "
                             "distributing upon mixing completion",
                             s_today_occurrences[j].occurrence_id);
                  } else {
                    s_today_occurrences[j].state = OCC_STATE_READY_TO_SEND;
                    ESP_LOGW(TAG,
                             "Fertigation trigger returned %d; holding occurrence %s in READY_TO_SEND",
                             (int)err, s_today_occurrences[j].occurrence_id);
                  }
                } else {
                  s_today_occurrences[j].state = OCC_STATE_READY_TO_SEND;
                  ESP_LOGI(TAG, "Linked prepared batch %s to upcoming FERTIGATION occurrence %s (sched timestamp %lld)",
                           head->batch_id, s_today_occurrences[j].occurrence_id,
                           (long long)s_today_occurrences[j].scheduled_timestamp);
                }
                break;
              }
            }
          }
        } else {
          if (occ->state == OCC_STATE_WAITING_BATCH ||
              (int64_t)now >= occ->scheduled_timestamp) {
            /* Rule 1: Scheduled time arrived or passed -> distribute
             * immediately */
            esp_err_t err = fertigation_mgr_trigger_distribution(head->gh_id,
                                                 head->occurrence_id);
            if (err == ESP_OK) {
              occ->state = OCC_STATE_DISTRIBUTING;
              ESP_LOGI(TAG, "Rule 1: Due occurrence %s immediately distributing!",
                       occ->occurrence_id);
            } else {
              occ->state = OCC_STATE_READY_TO_SEND;
              ESP_LOGW(TAG, "Rule 1: Trigger returned %d; holding occurrence %s in READY_TO_SEND",
                       (int)err, occ->occurrence_id);
            }
          } else {
            /* Rule 2: Scheduled time in future -> hold in READY_TO_SEND until
             * due time (pumps stay OFF) */
            occ->state = OCC_STATE_READY_TO_SEND;
            ESP_LOGI(TAG,
                     "Rule 2: Occurrence %s holding in READY_TO_SEND until due "
                     "time (%lld)",
                     occ->occurrence_id, (long long)occ->scheduled_timestamp);
          }
        }
      }

      for (size_t i = 1; i < s_dosing_queue_count; i++) {
        s_dosing_queue[i - 1] = s_dosing_queue[i];
      }
      s_dosing_queue_count--;
      try_enqueue_pending_preparations(now);
      return;
    } else if (fert_st == FERT_STATE_FAULTED || fert_st == FERT_STATE_ABORTED ||
               fert_st == FERT_STATE_INTERRUPTED) {
      head->state = QUEUE_STATE_FAILED;
      fertigation_last_terminal_t term = {0};
      if (fertigation_mgr_get_last_terminal_for_run(head->batch_id, &term) ==
              ESP_OK &&
          term.fault[0]) {
        copy_string(head->error_code, sizeof(head->error_code), term.fault);
        if (term.component_id[0]) {
          copy_string(head->affected_component_id,
                      sizeof(head->affected_component_id), term.component_id);
        }
      } else {
        copy_string(head->error_code, sizeof(head->error_code), "MIXING_FAULT");
      }
      ESP_LOGE(TAG, "Batch %s preparation faulted: %s (comp: %s)",
               head->batch_id, head->error_code, head->affected_component_id);
      for (size_t i = 0; i < s_today_occurrence_count; i++) {
        if (strcmp(s_today_occurrences[i].occurrence_id, head->occurrence_id) ==
            0) {
          s_today_occurrences[i].state = OCC_STATE_FAILED;
          copy_string(s_today_occurrences[i].error_code,
                      sizeof(s_today_occurrences[i].error_code),
                      head->error_code);
          if (head->affected_component_id[0]) {
            copy_string(s_today_occurrences[i].affected_component_id,
                        sizeof(s_today_occurrences[i].affected_component_id),
                        head->affected_component_id);
          }
          break;
        }
      }
      for (size_t i = 1; i < s_dosing_queue_count; i++) {
        s_dosing_queue[i - 1] = s_dosing_queue[i];
      }
      s_dosing_queue_count--;
      try_enqueue_pending_preparations(now);
      return;
    } else if (fert_st == FERT_STATE_IDLE && !s_mixing_running) {
      /* Zombie active queue head resolution:
       * Physical fertigation manager is IDLE and batch is not ready in delivery
       * slot. Clear zombie head so Central Dosing Unit can proceed.
       */
      fertigation_last_terminal_t term = {0};
      bool term_found = (fertigation_mgr_get_last_terminal_for_run(
                             head->batch_id, &term) == ESP_OK);
      ESP_LOGW(TAG,
               "Zombie active queue head detected: queue_id=%s batch=%s gh=%s "
               "(term_state=%d)",
               head->queue_id, head->batch_id, head->gh_id,
               term_found ? term.state : -1);

      head->state = QUEUE_STATE_FAILED;
      if (term_found && term.fault[0]) {
        copy_string(head->error_code, sizeof(head->error_code), term.fault);
        if (term.component_id[0]) {
          copy_string(head->affected_component_id,
                      sizeof(head->affected_component_id), term.component_id);
        }
      } else {
        copy_string(head->error_code, sizeof(head->error_code),
                    "PHYSICAL_RUN_INTERRUPTED");
      }

      for (size_t i = 0; i < s_today_occurrence_count; i++) {
        if (strcmp(s_today_occurrences[i].occurrence_id, head->occurrence_id) ==
            0) {
          if ((int64_t)now < s_today_occurrences[i].scheduled_timestamp) {
            /* Future occurrence: reset to PENDING so greedy queue can
             * re-attempt it cleanly */
            s_today_occurrences[i].state = OCC_STATE_PENDING;
            s_today_occurrences[i].queue_id[0] = '\0';
            ESP_LOGI(
                TAG,
                "Interrupted future occurrence %s reset to PENDING for retry",
                s_today_occurrences[i].occurrence_id);
          } else {
            s_today_occurrences[i].state = OCC_STATE_FAILED;
            copy_string(s_today_occurrences[i].error_code,
                        sizeof(s_today_occurrences[i].error_code),
                        head->error_code);
            if (head->affected_component_id[0]) {
              copy_string(s_today_occurrences[i].affected_component_id,
                          sizeof(s_today_occurrences[i].affected_component_id),
                          head->affected_component_id);
            }
          }
          break;
        }
      }
      for (size_t i = 1; i < s_dosing_queue_count; i++) {
        s_dosing_queue[i - 1] = s_dosing_queue[i];
      }
      s_dosing_queue_count--;
      try_enqueue_pending_preparations(now);
      return;
    }
  }
}

static void evaluate_today_occurrences(time_t now) {
  for (size_t i = 0; i < s_today_occurrence_count; i++) {
    today_occurrence_t *occ = &s_today_occurrences[i];

    if ((int64_t)now >= occ->scheduled_timestamp) {
      if (occ->state == OCC_STATE_READY_TO_SEND) {
        /* Grace window: toleransi eksekusi sampai 30 menit sebelum jadwal berikutnya (atau akhir hari) */
        int64_t cutoff = scheduler_get_fertigation_execution_cutoff(occ->gh_id, occ->scheduled_timestamp);
        if ((int64_t)now > cutoff) {
          occ->state = OCC_STATE_AWAITING_DECISION;
          copy_string(occ->error_code, sizeof(occ->error_code), "MISSED_AWAITING_DECISION");
          runtime_schedule_t *rs = find_schedule_by_id(occ->schedule_id);
          if (rs) {
            marker_update(rs, MARKER_MISSED, occ->scheduled_timestamp, now, "Exceeded execution cutoff awaiting operator decision");
          }
          ESP_LOGW(TAG, "Occurrence %s exceeded execution window (cutoff %lld); holding for operator decision",
                   occ->occurrence_id, (long long)cutoff);
          continue;
        }

        bool gh_busy = transfer_mgr_is_gh_running(occ->gh_id) ||
                       (s_mixing_running &&
                        strcasecmp(s_active_mixing_cfg.gh_id, occ->gh_id) == 0);
        if (!gh_busy) {
          bool is_late = ((int64_t)now > occ->scheduled_timestamp + 300);
          if (is_late && scheduler_has_upcoming_fertigation_within(occ->gh_id, now, 1800)) {
            ESP_LOGW(TAG, "Occurrence %s distribution held: late by %llds and another scheduled fertigation is within 30 minutes for GH %s (anti-overwatering)",
                     occ->occurrence_id, (long long)(now - occ->scheduled_timestamp), occ->gh_id);
          } else if (fertigation_mgr_is_batch_ready(occ->gh_id, occ->occurrence_id)) {
            esp_err_t err = fertigation_mgr_trigger_distribution(
                occ->gh_id, occ->occurrence_id);
            if (err == ESP_OK) {
              occ->state = OCC_STATE_DISTRIBUTING;
              ESP_LOGI(TAG,
                       "Occurrence %s scheduled time arrived; triggered "
                       "distribution for GH %s",
                       occ->occurrence_id, occ->gh_id);
            } else {
              ESP_LOGW(TAG, "Failed to start fertigation worker for occurrence %s: %s",
                       occ->occurrence_id, esp_err_to_name(err));
            }
          }
        }
      } else if (occ->state == OCC_STATE_PENDING) {
        runtime_schedule_t *rs = find_schedule_by_id(occ->schedule_id);
        if (rs && strcmp(rs->action, "FERTIGATION") == 0) {
          bool gh_busy = transfer_mgr_is_gh_running(occ->gh_id) ||
                         (s_mixing_running &&
                          strcasecmp(s_active_mixing_cfg.gh_id, occ->gh_id) == 0);
          if (!gh_busy) {
            bool is_late = ((int64_t)now > occ->scheduled_timestamp + 300);
            if ((!is_late || !scheduler_has_upcoming_fertigation_within(occ->gh_id, now, 1800)) &&
                fertigation_mgr_is_batch_ready(occ->gh_id, NULL)) {
              esp_err_t err = fertigation_mgr_trigger_distribution(
                  occ->gh_id, occ->occurrence_id);
              if (err == ESP_OK) {
                occ->state = OCC_STATE_DISTRIBUTING;
                ESP_LOGI(TAG,
                         "Occurrence %s due and batch ready; triggered "
                         "distribution for GH %s",
                         occ->occurrence_id, occ->gh_id);
              }
            }
          }
        }
      }
    }
  }
}

static void check_distribution_completions(void) {
  for (size_t i = 0; i < s_today_occurrence_count; i++) {
    today_occurrence_t *occ = &s_today_occurrences[i];
    if (occ->state == OCC_STATE_DISTRIBUTING) {
      delivery_slot_state_t slot_st;
      if (fertigation_mgr_get_delivery_slot_status(
              occ->gh_id, occ->occurrence_id, &slot_st) == ESP_OK) {
        if (slot_st == DELIVERY_SLOT_COMPLETE) {
          occ->state = OCC_STATE_COMPLETED;
          ESP_LOGI(TAG, "Occurrence %s distribution completed successfully!",
                   occ->occurrence_id);

          runtime_schedule_t *rs = find_schedule_by_id(occ->schedule_id);
          if (rs) {
            marker_update(rs, MARKER_COMPLETE, occ->scheduled_timestamp,
                          time(NULL), occ->batch_id);
          }

          fertigation_mgr_acknowledge_delivery(occ->gh_id, occ->occurrence_id);
        } else if (slot_st == DELIVERY_SLOT_FAULTED) {
          occ->state = OCC_STATE_FAILED;
          char slot_fault[48] = {0}, slot_pump[40] = {0};
          if (fertigation_mgr_get_delivery_slot_fault(
                  occ->gh_id, occ->occurrence_id, slot_fault,
                  sizeof(slot_fault), slot_pump, sizeof(slot_pump)) == ESP_OK) {
            copy_string(occ->error_code, sizeof(occ->error_code),
                        slot_fault[0] ? slot_fault : "DELIVERY_FAULT");
            if (slot_pump[0]) {
              copy_string(occ->affected_component_id,
                          sizeof(occ->affected_component_id), slot_pump);
            }
          } else {
            copy_string(occ->error_code, sizeof(occ->error_code),
                        "DELIVERY_FAULT");
          }
          ESP_LOGE(
              TAG,
              "Occurrence %s distribution failed (slot faulted: %s, comp: %s)",
              occ->occurrence_id, occ->error_code, occ->affected_component_id);
          fertigation_mgr_acknowledge_delivery(occ->gh_id, occ->occurrence_id);
        }
      } else {
        fertigation_state_t st = fertigation_mgr_get_state();
        if (st == FERT_STATE_COMPLETE || st == FERT_STATE_IDLE) {
          fertigation_last_terminal_t term;
          // ITEM-2: Use per-run terminal lookup so we get THIS occurrence's
          // terminal state, not whichever slot happened to terminal last.
          // occ->batch_id is the run_id we submitted to fertigation_mgr.
          esp_err_t term_err;
          if (occ->batch_id[0]) {
            term_err =
                fertigation_mgr_get_last_terminal_for_run(occ->batch_id, &term);
          } else {
            term_err = fertigation_mgr_get_last_terminal(&term);
          }
          if (term_err == ESP_OK && term.state == FERT_STATE_COMPLETE) {
            occ->state = OCC_STATE_COMPLETED;
            ESP_LOGI(TAG, "Occurrence %s distribution completed successfully!",
                     occ->occurrence_id);

            runtime_schedule_t *rs = find_schedule_by_id(occ->schedule_id);
            if (rs) {
              marker_update(rs, MARKER_COMPLETE, occ->scheduled_timestamp,
                            time(NULL), occ->batch_id);
            }
          } else if (term.state == FERT_STATE_FAULTED ||
                     term.state == FERT_STATE_ABORTED) {
            occ->state = OCC_STATE_FAILED;
            copy_string(occ->error_code, sizeof(occ->error_code),
                        term.fault[0] ? term.fault : "DISTRIBUTION_FAULT");
            if (term.component_id[0]) {
              copy_string(occ->affected_component_id,
                          sizeof(occ->affected_component_id),
                          term.component_id);
            }
            ESP_LOGE(TAG, "Occurrence %s distribution failed: %s (comp: %s)",
                     occ->occurrence_id, occ->error_code,
                     occ->affected_component_id);
          }
        }
        int64_t now_sec = (int64_t)time(NULL);
        if (!transfer_mgr_is_gh_running(occ->gh_id) &&
            now_sec > occ->scheduled_timestamp + 1800) {
          occ->state = OCC_STATE_FAILED;
          copy_string(occ->error_code, sizeof(occ->error_code), "SCHEDULE_MISSED_STALE");
          ESP_LOGW(TAG, "Stale distributing occurrence %s timed out (>30m idle) -> OCC_STATE_FAILED",
                   occ->occurrence_id);
        }
      }
    }
  }
}

/* Forward declarations for schedule-window reconciliation & lazy_start */
static bool s_lazy_start_done = false;
esp_err_t scheduler_reconcile_fan_schedule(time_t now);
esp_err_t scheduler_reconcile_lighting_schedule(time_t now);
bool scheduler_is_lazy_start_done(void);
static bool is_well_pump_schedule(const runtime_schedule_t *rs);
static bool is_fan_schedule(const runtime_schedule_t *rs,
                            const char *target_component);
static bool has_fertigation_schedules(void);

esp_err_t scheduler_evaluate_at(time_t now) {
  if (!local_clock_valid(now))
    return ESP_ERR_INVALID_STATE;
  if (!s_mutex)
    return ESP_ERR_INVALID_STATE;
  if (xSemaphoreTake(s_mutex, portMAX_DELAY) != pdTRUE)
    return ESP_FAIL;

  refresh_running_state();

  struct tm tm_now;
  localtime_r(&now, &tm_now);

  bool daily_trigger_needed = false;

  /* Condition 1: Midnight / Day Boundary Rollover */
  if (s_today_yday != tm_now.tm_yday) {
    s_today_yday = tm_now.tm_yday;
    daily_trigger_needed = true;
  }

  /* Condition 2: Untriggered day recovery (Booted mid-day, clock locked, or
   * daily trigger uncompleted for today) */
  if (s_daily_trigger_completed_yday != tm_now.tm_yday ||
      s_daily_trigger_completed_year != tm_now.tm_year) {
    daily_trigger_needed = true;
  }

  /* Condition 3: Missing occurrences recovery (e.g. fertigation schedules
   * loaded/synced after boot or power loss). Only triggers when at least one
   * active FERTIGATION schedule exists in s_runtime[] but produced zero
   * occurrences. Throttled to every 30 minutes (1800s). When all runtime
   * schedules are non-fertigation (WATER_PUMP / FAN_TOGGLE), this path is
   * bypassed to eliminate false 30-minute re-materialization. */
  static time_t s_last_zero_occ_check_sec = 0;
  bool has_fert = has_fertigation_schedules();
  if (has_fert && s_today_occurrence_count == 0 && s_runtime_count > 0) {
    if (s_last_zero_occ_check_sec == 0 ||
        (now - s_last_zero_occ_check_sec >= 1800)) {
      s_last_zero_occ_check_sec = now;
      daily_trigger_needed = true;
    }
  } else if (s_today_occurrence_count > 0 || !has_fert) {
    s_last_zero_occ_check_sec = 0;
  }

  /* Condition 4: Autonomous 2-Hour Periodic Guard (Every 7200 seconds / 2
   * hours) */
  static time_t s_last_periodic_check_sec = 0;
  if (now - s_last_periodic_check_sec >= 7200) {
    s_last_periodic_check_sec = now;
    if (s_runtime_count > 0) {
      if (has_fert && s_today_occurrence_count == 0) {
        daily_trigger_needed = true;
      } else {
        try_enqueue_pending_preparations(now);
      }
    }
  }

  if (daily_trigger_needed) {
    s_today_yday = tm_now.tm_yday;
    s_daily_trigger_completed_yday = tm_now.tm_yday;
    s_daily_trigger_completed_year = tm_now.tm_year;
    if (s_runtime_count > 0) {
      materialize_today_schedule(now);
      size_t fert_sched_count = 0;
      size_t pump_sched_count = 0;
      size_t fan_sched_count = 0;
      for (size_t i = 0; i < s_runtime_count; i++) {
        runtime_schedule_t *rs = &s_runtime[i];
        if (!rs->valid)
          continue;
        if (strcmp(rs->action, "FERTIGATION") == 0 ||
            strcmp(rs->action, "MIXING") == 0) {
          fert_sched_count++;
        } else if (is_well_pump_schedule(rs)) {
          pump_sched_count++;
        } else if (is_fan_schedule(rs, NULL)) {
          fan_sched_count++;
        }
      }
      ESP_LOGI(TAG,
               "Daily schedule trigger executed for yday %d (schedules=%u, "
               "fert=%u, pump=%u, fan=%u, fert_occurrences=%u)",
               tm_now.tm_yday, (unsigned)s_runtime_count,
               (unsigned)fert_sched_count, (unsigned)pump_sched_count,
               (unsigned)fan_sched_count, (unsigned)s_today_occurrence_count);
      try_enqueue_pending_preparations(now);
    }
  }

  /* Eager pre-mix invariant (Spec Section 10.3, 10.4 & 14):
   * When queue has capacity (or is empty) and there are pending occurrences for
   * today, immediately enqueue the next pending occurrence for any unoccupied
   * greenhouse. */
  if (s_dosing_queue_count < MAX_DOSING_QUEUE && s_today_occurrence_count > 0) {
    try_enqueue_pending_preparations(now);
  }

  process_dosing_queue(now);
  evaluate_today_occurrences(now);
  check_distribution_completions();
  force_due_fertigation_trigger(now);

  runtime_schedule_t *due[MAX_COMPILED_SCHEDULES];
  int64_t occurrences[MAX_COMPILED_SCHEDULES];
  bool missed[MAX_COMPILED_SCHEDULES];
  size_t due_count = 0;

  for (size_t i = 0; i < s_runtime_count; ++i) {
    runtime_schedule_t *sched = &s_runtime[i];
    if (!sched->valid || sched->running ||
        sched->marker_state == MARKER_RECOVERY_HOLD)
      continue;

    /* FERTIGATION and MIXING schedules are governed by Today's Operational
     * Schedule and Global Dosing Queue */
    if (strcmp(sched->action, "FERTIGATION") == 0 ||
        strcmp(sched->action, "MIXING") == 0)
      continue;

    /* WATER_PUMP and FAN_TOGGLE are state-reconciled directly against the
     * active schedule window */
    if (strcmp(sched->action, "WATER_PUMP") == 0 ||
        strcmp(sched->action, "FAN_TOGGLE") == 0 ||
        (sched->component_count > 0 &&
         (strcmp(sched->component_ids[0], "pump_well") == 0 ||
          strcasestr(sched->component_ids[0], "fan") != NULL ||
          strcasestr(sched->component_ids[0], "blower") != NULL))) {
      continue;
    }

    int64_t occurrence = 0;
    bool is_missed = false;
    if (sched->pending && sched->pending_occurrence_timestamp > 0) {
      occurrence = sched->pending_occurrence_timestamp;
      is_missed = true;
    } else if (!occurrence_is_due(sched, now, &occurrence, &is_missed)) {
      continue;
    }

    if (sched->type == SCHED_TYPE_ONCE &&
        sched->last_occurrence_timestamp >= occurrence)
      continue;

    if (is_missed && sched->recovery_window_sec > 0 &&
        ((int64_t)now - occurrence) > (int64_t)sched->recovery_window_sec) {
      mark_skipped(sched, occurrence, "Schedule recovery window expired");
      continue;
    }

    if (is_missed && !missed_policy_execute(sched) && !sched->pending) {
      mark_skipped(sched, occurrence,
                   "Schedule occurrence was missed and policy=SKIP");
      continue;
    }

    due[due_count] = sched;
    occurrences[due_count] = occurrence;
    missed[due_count] = is_missed;
    due_count++;
  }

  /* Higher priority work gets first opportunity to acquire conflicting
   * resources. */
  for (size_t i = 0; i < due_count; ++i) {
    for (size_t j = i + 1; j < due_count; ++j) {
      if (compare_due_slots(&due[i], &due[j]) > 0) {
        runtime_schedule_t *tmp_s = due[i];
        due[i] = due[j];
        due[j] = tmp_s;
        int64_t tmp_o = occurrences[i];
        occurrences[i] = occurrences[j];
        occurrences[j] = tmp_o;
        bool tmp_m = missed[i];
        missed[i] = missed[j];
        missed[j] = tmp_m;
      }
    }
  }

  for (size_t i = 0; i < due_count; ++i) {
    runtime_schedule_t *sched = due[i];
    const int64_t occurrence = occurrences[i];
    (void)missed[i];
    if (!safety_monitor_allows_scheduler()) {
      const bool was_pending = sched->pending;
      sched->pending = true;
      sched->pending_occurrence_timestamp = occurrence;
      if (!was_pending) {
        marker_update(sched, MARKER_PENDING, sched->last_occurrence_timestamp,
                      sched->last_execution_timestamp, NULL);
        (void)event_mgr_log_command(
            LOG_LEVEL_WARNING, "SCHEDULE_BLOCKED_SAFETY",
            "Schedule occurrence held while local safety policy blocks "
            "execution.",
            sched->schedule_id, sched->complex_id, sched->gh_id,
            sched->component_count ? sched->component_ids[0] : NULL,
            sched->resource_count ? sched->resources[0].resource_id : NULL,
            sched->configuration_version);
      }
      continue;
    }
    if (resource_conflicts(sched)) {
      /* Conflict is a runtime queue condition, not a silent skip. Keep the
       * occurrence pending so a later tick can execute it when the resource
       * becomes available. Persist only when the queued state changes to avoid
       * writing flash every scheduler tick. */
      const bool was_pending = sched->pending;
      sched->pending = true;
      sched->pending_occurrence_timestamp = occurrence;
      if (!was_pending) {
        marker_update(sched, MARKER_PENDING, sched->last_occurrence_timestamp,
                      sched->last_execution_timestamp, "");
        ESP_LOGW(TAG, "Schedule '%s' queued behind a resource conflict",
                 sched->schedule_id);
      }
      continue;
    }
    if (!acquire_resource_locks(sched)) {
      const bool was_pending = sched->pending;
      sched->pending = true;
      sched->pending_occurrence_timestamp = occurrence;
      if (!was_pending) {
        marker_update(sched, MARKER_PENDING, sched->last_occurrence_timestamp,
                      sched->last_execution_timestamp, NULL);
        (void)event_mgr_log_command(
            LOG_LEVEL_WARNING, "SCHEDULE_SKIPPED",
            "Resource lock acquisition failed; occurrence remains queued.",
            sched->schedule_id, sched->complex_id, sched->gh_id,
            sched->component_count ? sched->component_ids[0] : NULL,
            sched->resource_count ? sched->resources[0].resource_id : NULL,
            sched->configuration_version);
      }
      continue;
    }
    esp_err_t err = dispatch_runtime_schedule(sched, occurrence, now);
    if (err != ESP_OK) {
      release_resource_locks(sched);
      const bool was_pending = sched->pending;
      sched->pending = true;
      sched->pending_occurrence_timestamp = occurrence;
      if (!was_pending)
        marker_update(sched, MARKER_PENDING, sched->last_occurrence_timestamp,
                      sched->last_execution_timestamp, NULL);
      if (err == ESP_ERR_INVALID_STATE && actuator_hal_is_emergency_stopped()) {
        if (!was_pending)
          (void)event_mgr_log_command(
              LOG_LEVEL_WARNING, "SCHEDULE_SKIPPED",
              "Schedule held while emergency stop is latched.",
              sched->schedule_id, sched->complex_id, sched->gh_id,
              sched->component_count ? sched->component_ids[0] : NULL,
              sched->resource_count ? sched->resources[0].resource_id : NULL,
              sched->configuration_version);
      } else if (!was_pending) {
        (void)event_mgr_log_command(
            LOG_LEVEL_WARNING, "SCHEDULE_SKIPPED",
            "Command dispatch failed; occurrence remains queued.",
            sched->schedule_id, sched->complex_id, sched->gh_id,
            sched->component_count ? sched->component_ids[0] : NULL,
            sched->resource_count ? sched->resources[0].resource_id : NULL,
            sched->configuration_version);
      }
    }
  }

  xSemaphoreGive(s_mutex);

  /* Reconcile Well Pump, Fan/Blower, and Lighting scheduled states outside
   * s_mutex */
  if (s_lazy_start_done) {
    (void)scheduler_reconcile_fan_schedule(now);
    (void)well_pump_reconcile_schedule(now);
    (void)scheduler_reconcile_lighting_schedule(now);
    (void)scheduler_reconcile_mixing_schedule(now);
  }

  return ESP_OK;
}

static void scheduler_task(void *pvParameters) {
  (void)pvParameters;
  TickType_t last_wake = xTaskGetTickCount();
  ESP_LOGI(TAG,
           "Production runtime scheduler active: 1 second evaluation tick");
  // RC-7: Register scheduler_task to Task WDT so watchdog resets identify
  // the stuck task by name (vs generic "IDLE (CPU 1)" message).
  esp_task_wdt_add(NULL);
  static bool s_clock_warned = false;
  while (1) {
    vTaskDelayUntil(&last_wake, pdMS_TO_TICKS(SCHEDULER_TICK_MS));
    esp_task_wdt_reset(); // RC-7: Feed WDT each tick
    time_t now;
    time(&now);
    esp_err_t err = scheduler_evaluate_at(now);
    if (err == ESP_ERR_INVALID_STATE) {
      if (!s_clock_warned) {
        ESP_LOGW(TAG, "Local clock not yet valid; schedule evaluation held");
        s_clock_warned = true;
      }
    } else {
      s_clock_warned = false;
    }
  }
}

esp_err_t scheduler_get_all(schedule_entry_t *out_entries, size_t max_entries,
                            size_t *out_count) {
  if (!out_entries || !out_count || !s_mutex)
    return ESP_ERR_INVALID_ARG;
  if (xSemaphoreTake(s_mutex, portMAX_DELAY) != pdTRUE)
    return ESP_FAIL;
  size_t count = s_runtime_count < max_entries ? s_runtime_count : max_entries;
  for (size_t i = 0; i < count; ++i) {
    runtime_schedule_t *src = &s_runtime[i];
    schedule_entry_t *dst = &out_entries[i];
    memset(dst, 0, sizeof(*dst));
    copy_string(dst->id, sizeof(dst->id), src->schedule_id);
    dst->enabled = src->valid;
    dst->type = src->type;
    dst->action =
        (strcmp(src->action, "FERTIGATION") == 0 ||
         strcmp(src->action, "MIXING") == 0)
            ? SCHED_ACTION_FERTIGATION
        : strcmp(src->action, "WATER_PUMP") == 0 ? SCHED_ACTION_WATER_PUMP
        : strcmp(src->action, "FAN_TOGGLE") == 0 ? SCHED_ACTION_FAN_TOGGLE
        : (strcmp(src->action, "LIGHTING_OFF") == 0 ||
           strcmp(src->action, "LIGHT_OFF") == 0)
            ? SCHED_ACTION_LIGHTING_OFF
            : SCHED_ACTION_CUSTOM;
    dst->duration_sec = (uint32_t)src->duration_sec;
    dst->hour = src->hour;
    dst->minute = src->minute;
    dst->days_of_week = src->days_of_week;
    dst->interval_min = src->interval_min;
    dst->last_execution_timestamp = src->last_execution_timestamp;
    dst->is_running = src->running || src->pending;
    copy_string(dst->current_command_id, sizeof(dst->current_command_id),
                src->current_command_id);
  }
  *out_count = count;
  xSemaphoreGive(s_mutex);
  return ESP_OK;
}

esp_err_t scheduler_add_entry(const schedule_entry_t *entry) {
  (void)entry;
  return ESP_ERR_NOT_SUPPORTED;
}

esp_err_t scheduler_remove_entry(const char *id) {
  (void)id;
  return ESP_ERR_NOT_SUPPORTED;
}

esp_err_t scheduler_clear_all(void) { return scheduler_clear_compiled(); }

static void on_water_transfer_complete(const transfer_slot_status_t *status, bool success);

esp_err_t scheduler_init(void) {
  if (s_initialized)
    return ESP_OK;
  s_mutex = xSemaphoreCreateMutex();
  if (!s_mutex)
    return ESP_ERR_NO_MEM;

  (void)transfer_mgr_init();
  transfer_mgr_register_completion_cb(on_water_transfer_complete);

  memset(s_runtime, 0, sizeof(s_runtime));
  s_runtime_count = 0;
  load_markers();
  apply_timezone_from_active_config();

  /* Schedule intents (SPIFFS) are authoritative; they carry the execution plan.
   */
  esp_err_t intent_err = sync_intents_locked();

  /* Legacy fallback: compiled runtime set in NVS ONLY when no intent store exists in SPIFFS */
  char *compiled = (intent_err != ESP_OK && s_runtime_count == 0) ? calloc(1, MAX_COMPILED_JSON) : NULL;
  if (compiled) {
    size_t len = 0;
    if (load_compiled_runtime_json(compiled, MAX_COMPILED_JSON, &len) ==
            ESP_OK &&
        len > 0) {
      runtime_schedule_t *parsed =
          calloc(MAX_COMPILED_SCHEDULES, sizeof(runtime_schedule_t));
      if (parsed) {
        size_t count = 0;
        if (parse_runtime_set(compiled, parsed, &count) == ESP_OK) {
          memcpy(s_runtime, parsed, count * sizeof(runtime_schedule_t));
          s_runtime_count = count;
          hydrate_runtime_markers();
        } else {
          ESP_LOGE(TAG, "Persisted compiled schedule set is invalid; scheduler "
                        "starts with no executable schedules");
        }
        free(parsed);
      }
    }
    free(compiled);
  }

  const system_storage_state_t *state = storage_mgr_get_state();
  if (state) {
    ESP_LOGI(TAG, "Loaded %u compiled schedule(s), config v%lu, boot #%lu",
             (unsigned)s_runtime_count, (unsigned long)state->config_version,
             (unsigned long)state->boot_count);
  }
  if (s_runtime_count > 0) {
    for (size_t i = 0; i < s_runtime_count; ++i) {
      if (s_runtime[i].marker_state == MARKER_RECOVERY_HOLD) {
        (void)event_mgr_log(LOG_LEVEL_WARNING, "SCHEDULER",
                            "SCHEDULE_RECOVERY_HOLD",
                            "A previously running schedule was held after "
                            "reboot to prevent duplicate physical execution",
                            NULL);
      }
    }
  }

  s_initialized = true;

  time_t init_now;
  time(&init_now);
  if (local_clock_valid(init_now)) {
    struct tm tm_init;
    localtime_r(&init_now, &tm_init);
    s_today_yday = tm_init.tm_yday;
    materialize_today_schedule(init_now);
    rebuild_dosing_queue_on_boot(init_now);
    if (s_runtime_count > 0) {
      s_daily_trigger_completed_yday = tm_init.tm_yday;
      s_daily_trigger_completed_year = tm_init.tm_year;
    }
  }

  /* STACK-HEADROOM: 18432 B (18 KB) stack in internal DRAM gives ample headroom
   * for deep fertigation dispatch, cJSON manipulation, and command validation,
   * while keeping the stack strictly in DRAM because SPI flash/SPIFFS
   * operations assert esp_task_stack_is_sane_cache_disabled() if run from
   * PSRAM. */
  if (xTaskCreatePinnedToCore(scheduler_task, "scheduler", 18432, NULL, 4, NULL,
                              1) != pdPASS) {
    s_initialized = false;
    vSemaphoreDelete(s_mutex);
    s_mutex = NULL;
    return ESP_ERR_NO_MEM;
  }
  // RC-1: Spawn marker_persist_task di Core 1 untuk memproses NVS write marker
  // secara asynchronous (di luar s_mutex). Prioritas 2 lebih rendah dari
  // scheduler_task (prio 4) agar tidak mengganggu evaluation tick.
  if (xTaskCreatePinnedToCore(marker_persist_task, "mk_persist",
                              MARKER_PERSIST_TASK_STACK, NULL,
                              MARKER_PERSIST_TASK_PRIO,
                              &s_marker_persist_task_handle, 1) != pdPASS) {
    ESP_LOGE(TAG, "Failed to create marker_persist_task; "
                  "marker persistence akan tertunda");
    s_marker_persist_task_handle = NULL;
  }
  return ESP_OK;
}

esp_err_t scheduler_get_dosing_queue(dosing_queue_entry_t *out_entries,
                                     size_t max_entries, size_t *out_count) {
  (void)out_entries;
  (void)max_entries;
  if (!out_count)
    return ESP_ERR_INVALID_ARG;
  *out_count = 0;
  return ESP_OK;
}

esp_err_t scheduler_get_today_occurrences(today_occurrence_t *out_occurrences,
                                          size_t max_occurrences,
                                          size_t *out_count) {
  if (!out_occurrences || !out_count)
    return ESP_ERR_INVALID_ARG;
  if (!s_mutex)
    return ESP_ERR_INVALID_STATE;
  if (xSemaphoreTake(s_mutex, portMAX_DELAY) != pdTRUE)
    return ESP_FAIL;
  size_t count = s_today_occurrence_count < max_occurrences
                     ? s_today_occurrence_count
                     : max_occurrences;
  for (size_t i = 0; i < count; i++) {
    out_occurrences[i] = s_today_occurrences[i];
  }
  *out_count = count;
  xSemaphoreGive(s_mutex);
  return ESP_OK;
}

/* P2.3-final: keputusan operator atas occurrence yang missed.
 * - Continue: validasi keselamatan/resource, lalu occurrence -> PENDING agar
 *   alur normal mengeksekusinya sebagai late run. Idempoten.
 * - Skip: occurrence -> FAILED/SKIPPED_BY_OPERATOR, marker SKIPPED permanen.
 * Tidak ada aktuator yang digerakkan di sini; tidak ada auto-execute. */
static today_occurrence_t *find_occurrence_for_decision(const char *clean_id,
                                                        const char *raw_id,
                                                        bool do_continue) {
  /* 1. Exact match */
  for (size_t i = 0; i < s_today_occurrence_count; i++) {
    if (strcmp(s_today_occurrences[i].occurrence_id, clean_id) == 0 ||
        strcmp(s_today_occurrences[i].occurrence_id, raw_id) == 0) {
      return &s_today_occurrences[i];
    }
  }

  /* 2. Secondary match: match by schedule_id or substring */
  for (size_t i = 0; i < s_today_occurrence_count; i++) {
    if ((s_today_occurrences[i].schedule_id[0] &&
         (strcmp(s_today_occurrences[i].schedule_id, clean_id) == 0 ||
          strstr(clean_id, s_today_occurrences[i].schedule_id) != NULL)) ||
        strstr(s_today_occurrences[i].occurrence_id, clean_id) != NULL ||
        strstr(clean_id, s_today_occurrences[i].occurrence_id) != NULL) {
      return &s_today_occurrences[i];
    }
  }

  /* 3. Tertiary match: match occurrence awaiting decision by greenhouse */
  today_occurrence_t *awaiting_match = NULL;
  size_t awaiting_count = 0;
  for (size_t i = 0; i < s_today_occurrence_count; i++) {
    if (s_today_occurrences[i].state == OCC_STATE_AWAITING_DECISION) {
      awaiting_count++;
      if (clean_id[0] && s_today_occurrences[i].gh_id[0] &&
          strstr(clean_id, s_today_occurrences[i].gh_id) != NULL) {
        return &s_today_occurrences[i];
      }
      awaiting_match = &s_today_occurrences[i];
    }
  }
  if (awaiting_match && (awaiting_count == 1 || (awaiting_match->gh_id[0] && strstr(clean_id, awaiting_match->gh_id)))) {
    return awaiting_match;
  }

  /* 4. Quaternary match: recreate occurrence from runtime schedule if continuing */
  if (do_continue) {
    runtime_schedule_t *rs_match = NULL;
    for (size_t i = 0; i < s_runtime_count; i++) {
      if (!s_runtime[i].valid) continue;
      if (strcmp(s_runtime[i].schedule_id, clean_id) == 0 ||
          strstr(clean_id, s_runtime[i].schedule_id) != NULL ||
          (s_runtime[i].gh_id[0] && strstr(clean_id, s_runtime[i].gh_id) != NULL)) {
        rs_match = &s_runtime[i];
        break;
      }
    }
    if (rs_match && s_today_occurrence_count < MAX_TODAY_OCCURRENCES) {
      today_occurrence_t *new_occ = &s_today_occurrences[s_today_occurrence_count++];
      memset(new_occ, 0, sizeof(*new_occ));
      copy_string(new_occ->occurrence_id, sizeof(new_occ->occurrence_id), clean_id);
      copy_string(new_occ->schedule_id, sizeof(new_occ->schedule_id), rs_match->schedule_id);
      copy_string(new_occ->complex_id, sizeof(new_occ->complex_id), rs_match->complex_id);
      copy_string(new_occ->gh_id, sizeof(new_occ->gh_id), rs_match->gh_id);
      new_occ->scheduled_timestamp = (int64_t)time(NULL);
      new_occ->target_water_ml = rs_match->raw_water_ml > 0 ? rs_match->raw_water_ml : 50000;
      copy_string(new_occ->schedule_name, sizeof(new_occ->schedule_name), rs_match->schedule_name);
      new_occ->state = OCC_STATE_AWAITING_DECISION;
      return new_occ;
    }
  }

  return NULL;
}

esp_err_t scheduler_decide_occurrence(const char *occurrence_id,
                                      bool do_continue, char *err_code,
                                      size_t err_len) {
  if (err_code && err_len > 0) err_code[0] = '\0';
  if (!occurrence_id || !occurrence_id[0]) return ESP_ERR_INVALID_ARG;
  if (!s_mutex) return ESP_ERR_INVALID_STATE;
  if (xSemaphoreTake(s_mutex, portMAX_DELAY) != pdTRUE) return ESP_FAIL;

  const char *clean_id = occurrence_id;
  while (strncmp(clean_id, "sched-", 6) == 0) clean_id += 6;

  today_occurrence_t *occ = find_occurrence_for_decision(clean_id, occurrence_id, do_continue);
  if (!occ && !do_continue) {
    xSemaphoreGive(s_mutex);
    return ESP_OK;
  }
  if (!occ) {
    xSemaphoreGive(s_mutex);
    return ESP_ERR_NOT_FOUND;
  }
  runtime_schedule_t *rs = find_schedule_by_id(occ->schedule_id);

  /* Idempotensi: keputusan sudah pernah dibuat */
  if (!do_continue && occ->state == OCC_STATE_FAILED &&
      strcmp(occ->error_code, "SKIPPED_BY_OPERATOR") == 0) {
    xSemaphoreGive(s_mutex);
    return ESP_OK;
  }
  if (do_continue && (occ->state == OCC_STATE_PENDING || occ->state == OCC_STATE_PREPARING)) {
    xSemaphoreGive(s_mutex);
    return ESP_OK;
  }
  bool is_awaiting = (occ->state == OCC_STATE_AWAITING_DECISION);
  bool is_stale_failed = (occ->state == OCC_STATE_FAILED &&
                         (strcmp(occ->error_code, "SCHEDULE_MISSED_STALE") == 0 ||
                          strcmp(occ->error_code, "MISSED_AWAITING_DECISION") == 0));
  if (!is_awaiting && !is_stale_failed) {
    if (err_code && err_len > 0) copy_string(err_code, err_len, "DECISION_NOT_APPLICABLE");
    xSemaphoreGive(s_mutex);
    return ESP_ERR_INVALID_STATE;
  }

  /* Continue: validasi keselamatan & resource */
  if (do_continue) {
    if (actuator_hal_is_emergency_stopped() || !safety_monitor_allows_commands()) {
      if (err_code && err_len > 0) copy_string(err_code, err_len, "SAFETY_BLOCKED");
      xSemaphoreGive(s_mutex);
      return ESP_ERR_INVALID_STATE;
    }
    if (is_gh_occupied(occ->gh_id)) {
      if (err_code && err_len > 0) copy_string(err_code, err_len, "GH_OCCUPIED");
      xSemaphoreGive(s_mutex);
      return ESP_ERR_INVALID_STATE;
    }
    if (rs) {
      int m_idx = find_marker(rs->compiled_id);
      if (m_idx >= 0 && s_markers[m_idx].state == MARKER_RECOVERY_HOLD) {
        mixing_pool_t p_chk;
        if (mixing_pool_load(&p_chk) != ESP_OK || !p_chk.is_active || p_chk.is_test) {
          if (err_code && err_len > 0) copy_string(err_code, err_len, "RECOVERY_HOLD");
          xSemaphoreGive(s_mutex);
          return ESP_ERR_INVALID_STATE;
        }
      }
    }
  } else {
    occ->state = OCC_STATE_FAILED;
    copy_string(occ->error_code, sizeof(occ->error_code), "SKIPPED_BY_OPERATOR");
    if (rs) {
      rs->marker_state = MARKER_SKIPPED;
      marker_update(rs, MARKER_SKIPPED, occ->scheduled_timestamp, 0, "Skipped by operator decision");
    }
    mixing_pool_t p;
    if (mixing_pool_load(&p) == ESP_OK && p.is_active &&
        (strcasecmp(p.gh_id, occ->gh_id) == 0 || (occ->batch_id[0] && strcmp(p.batch_id, occ->batch_id) == 0))) {
      (void)mixing_pool_delete();
      (void)alarm_mgr_resolve("RAW_WATER_EMPTY", NULL);
    }
    (void)event_mgr_log(LOG_LEVEL_INFO, "SCHEDULER", "OCCURRENCE_SKIPPED_BY_OPERATOR", "Skipped", occ->gh_id);
    xSemaphoreGive(s_mutex);
    return ESP_OK;
  }

  mixing_pool_t pool;
  bool has_pool = (mixing_pool_load(&pool) == ESP_OK && pool.is_active && !pool.is_test &&
                   (strcasecmp(pool.gh_id, occ->gh_id) == 0 || (occ->batch_id[0] && strcmp(pool.batch_id, occ->batch_id) == 0)));

  if (has_pool) {
    /* Operator explicitly chose to resume interrupted mixing from pool */
    occ->state = OCC_STATE_PREPARING;
    occ->error_code[0] = '\0';
    if (rs) {
      rs->marker_state = MARKER_RUNNING;
      marker_update(rs, MARKER_RUNNING, occ->scheduled_timestamp, time(NULL), pool.batch_id);
    }
    xSemaphoreGive(s_mutex);

    esp_err_t res_err = scheduler_resume_mixing_from_pool(&pool);
    if (res_err == ESP_OK) {
      (void)alarm_mgr_resolve("RAW_WATER_EMPTY", NULL);
      (void)event_mgr_log(
          LOG_LEVEL_INFO, "SCHEDULER", "OCCURRENCE_RESUMED_FROM_POOL",
          "Operator continued interrupted mixing from checkpoint pool.", occ->gh_id);
      return ESP_OK;
    } else {
      if (err_code && err_len > 0)
        copy_string(err_code, err_len, "RESUME_FAILED");
      return res_err;
    }
  }

  /* No checkpoint pool: advance as clean late run */
  occ->state = OCC_STATE_PENDING;
  occ->error_code[0] = '\0';
  if (rs) {
    rs->marker_state = MARKER_PENDING;
    marker_update(rs, MARKER_PENDING, occ->scheduled_timestamp, 0,
                  "Operator chose Continue: late run enqueued");
  }
  (void)event_mgr_log(
      LOG_LEVEL_INFO, "SCHEDULER", "OCCURRENCE_CONTINUED_BY_OPERATOR",
      "Operator continued missed occurrence as late run.", occ->gh_id);
  try_enqueue_pending_preparations(time(NULL));
  xSemaphoreGive(s_mutex);
  return ESP_OK;
}

esp_err_t scheduler_get_next_occurrence(today_occurrence_t *out_occ) {
  if (!out_occ)
    return ESP_ERR_INVALID_ARG;
  if (!s_mutex)
    return ESP_ERR_INVALID_STATE;
  if (xSemaphoreTake(s_mutex, portMAX_DELAY) != pdTRUE)
    return ESP_FAIL;

  time_t now = time(NULL);
  struct tm tm_now;
  bool clock_ok = local_clock_valid(now);
  if (clock_ok) {
    localtime_r(&now, &tm_now);
    if (has_fertigation_schedules() && s_today_occurrence_count == 0 &&
        s_runtime_count > 0) {
      materialize_today_schedule(now);
    }
  }

  bool found = false;
  int best_idx = -1;
  int64_t min_timestamp = INT64_MAX;

  for (size_t i = 0; i < s_today_occurrence_count; i++) {
    today_occurrence_t *occ = &s_today_occurrences[i];
    if (occ->scheduled_timestamp <= 0)
      continue;
    if (occ->state == OCC_STATE_COMPLETED || occ->state == OCC_STATE_FAILED) {
      continue;
    }
    if (occ->state == OCC_STATE_DISTRIBUTING) {
      continue;
    }
    if (clock_ok) {
      time_t occ_sec = (time_t)occ->scheduled_timestamp;
      struct tm tm_occ;
      localtime_r(&occ_sec, &tm_occ);
      if (tm_occ.tm_year != tm_now.tm_year ||
          tm_occ.tm_yday != tm_now.tm_yday) {
        continue;
      }
    }
    if (occ->scheduled_timestamp < min_timestamp) {
      min_timestamp = occ->scheduled_timestamp;
      best_idx = (int)i;
    }
  }

  if (best_idx >= 0) {
    *out_occ = s_today_occurrences[best_idx];
    found = true;
  }

  xSemaphoreGive(s_mutex);
  return found ? ESP_OK : ESP_ERR_NOT_FOUND;
}

bool scheduler_is_daily_triggered_today(void) {
  time_t now = time(NULL);
  if (!local_clock_valid(now))
    return false;
  struct tm tm_now;
  localtime_r(&now, &tm_now);
  return (s_daily_trigger_completed_yday == tm_now.tm_yday &&
          s_daily_trigger_completed_year == tm_now.tm_year);
}

esp_err_t scheduler_trigger_daily_now(void) {
  if (!s_mutex)
    return ESP_ERR_INVALID_STATE;
  if (xSemaphoreTake(s_mutex, portMAX_DELAY) != pdTRUE)
    return ESP_FAIL;
  time_t now = time(NULL);
  if (!local_clock_valid(now)) {
    xSemaphoreGive(s_mutex);
    return ESP_ERR_INVALID_STATE;
  }
  struct tm tm_now;
  localtime_r(&now, &tm_now);
  s_today_yday = tm_now.tm_yday;
  s_daily_trigger_completed_yday = tm_now.tm_yday;
  s_daily_trigger_completed_year = tm_now.tm_year;
  materialize_today_schedule(now);
  try_enqueue_pending_preparations(now);
  xSemaphoreGive(s_mutex);
  return ESP_OK;
}

static bool has_fertigation_schedules(void) {
  for (size_t i = 0; i < s_runtime_count; i++) {
    if (s_runtime[i].valid &&
        (strcmp(s_runtime[i].action, "FERTIGATION") == 0 ||
         strcmp(s_runtime[i].action, "MIXING") == 0)) {
      return true;
    }
  }
  return false;
}

static bool is_well_pump_schedule(const runtime_schedule_t *rs) {
  if (!rs || !rs->valid)
    return false;
  if (strcmp(rs->action, "WATER_PUMP") == 0)
    return true;
  if (strcasestr(rs->action, "WELL") != NULL)
    return true;
  if (rs->component_count > 0) {
    if (strcasecmp(rs->component_ids[0], "pump_well") == 0 ||
        strcasecmp(rs->component_ids[0], "well_pump") == 0 ||
        strcasecmp(rs->component_ids[0], "wp-main") == 0 ||
        strcasestr(rs->component_ids[0], "well") != NULL) {
      return true;
    }
  }
  return false;
}

static bool is_fan_schedule(const runtime_schedule_t *rs,
                            const char *target_component) {
  if (!rs || !rs->valid)
    return false;
  bool is_fan_action = (strcmp(rs->action, "FAN_TOGGLE") == 0 ||
                        strcasestr(rs->action, "FAN") != NULL ||
                        strcasestr(rs->action, "BLOWER") != NULL);
  bool is_fan_comp = (rs->component_count > 0 &&
                      (strcasestr(rs->component_ids[0], "fan") != NULL ||
                       strcasestr(rs->component_ids[0], "blower") != NULL));
  if (!is_fan_action && !is_fan_comp)
    return false;

  /* Cabinet fan is powered directly from PSU +/- and is not controlled by ESP32
   */
  if (rs->component_count > 0 &&
      (strcasestr(rs->component_ids[0], "cooling") != NULL ||
       strcasestr(rs->component_ids[0], "cabinet") != NULL)) {
    return false;
  }
  if (target_component && (strcasestr(target_component, "cooling") != NULL ||
                           strcasestr(target_component, "cabinet") != NULL)) {
    return false;
  }

  /* Check greenhouse scope if target component is registered with a greenhouse
   */
  if (rs->gh_id[0] && target_component && target_component[0]) {
    hw_component_info_t target_info;
    if (hardware_registry_find_by_id(target_component, &target_info) ==
        ESP_OK) {
      if (target_info.assignment.gh_id[0] &&
          strcmp(rs->gh_id, target_info.assignment.gh_id) != 0) {
        return false;
      }
    }
  }

  if (!target_component || !target_component[0])
    return true;

  const char *cid = (rs->component_count > 0 && rs->component_ids[0][0])
                        ? rs->component_ids[0]
                        : NULL;
  if (cid) {
    if (strcasecmp(cid, target_component) == 0)
      return true;

    /* Resolve both component IDs to physical actuator IDs */
    actuator_id_t cid_act = ACTUATOR_MAX_COUNT;
    actuator_id_t tgt_act = ACTUATOR_MAX_COUNT;
    bool cid_has_act =
        (actuator_hal_find_id_by_component_id(cid, &cid_act) == ESP_OK);
    bool tgt_has_act = (actuator_hal_find_id_by_component_id(
                            target_component, &tgt_act) == ESP_OK);

    if (cid_has_act && tgt_has_act && cid_act == tgt_act &&
        cid_act != ACTUATOR_MAX_COUNT) {
      return true;
    }

    bool cid_is_blower = (strcasestr(cid, "blower") != NULL ||
                          strcasecmp(cid, "fan_blower") == 0);
    bool tgt_is_blower = (strcasestr(target_component, "blower") != NULL ||
                          strcasecmp(target_component, "fan_blower") == 0);
    if (cid_is_blower && tgt_is_blower) {
      return true;
    }

    return false;
  }

  /* Schedule action is FAN/BLOWER without specific component -> targets
   * canonical fan_blower */
  return true;
}

bool scheduler_is_well_pump_schedule_active(time_t now,
                                            uint32_t *out_remaining_sec,
                                            char *out_schedule_id,
                                            size_t id_len) {
  if (!s_mutex || !local_clock_valid(now))
    return false;
  if (xSemaphoreTake(s_mutex, portMAX_DELAY) != pdTRUE)
    return false;

  struct tm tm_now;
  localtime_r(&now, &tm_now);
  int current_sec_of_day =
      tm_now.tm_hour * 3600 + tm_now.tm_min * 60 + tm_now.tm_sec;
  int current_dow = tm_now.tm_wday; // 0 = Sunday

  bool active = false;
  for (size_t i = 0; i < s_runtime_count; ++i) {
    runtime_schedule_t *rs = &s_runtime[i];
    if (!rs->valid)
      continue;
    if (!is_well_pump_schedule(rs))
      continue;

    if (rs->type == SCHED_TYPE_DAILY) {
      if (!(rs->days_of_week & (1 << current_dow)))
        continue;

      int sched_start_sec = rs->hour * 3600 + rs->minute * 60;
      int sched_end_sec = sched_start_sec + rs->duration_sec;

      // Exact condition: schedule_start <= now < schedule_end
      if (current_sec_of_day >= sched_start_sec &&
          current_sec_of_day < sched_end_sec) {
        active = true;
        if (out_remaining_sec)
          *out_remaining_sec = (uint32_t)(sched_end_sec - current_sec_of_day);
        if (out_schedule_id && id_len > 0) {
          strncpy(out_schedule_id, rs->schedule_id, id_len - 1);
          out_schedule_id[id_len - 1] = '\0';
        }
        break;
      }
    } else if (rs->type == SCHED_TYPE_INTERVAL) {
      if (!(rs->days_of_week & (1 << current_dow)))
        continue;

      int sched_start_sec = rs->hour * 3600 + rs->minute * 60;
      int window_end_sec = 86400;
      if (rs->has_end_time) {
        int calculated_end = rs->end_hour * 3600 + rs->end_minute * 60;
        if (calculated_end == 0) {
          window_end_sec = 86400;
        } else {
          window_end_sec = calculated_end;
        }
      }

      if (current_sec_of_day >= sched_start_sec &&
          current_sec_of_day < window_end_sec) {
        int interval_sec = (rs->interval_min > 0 ? rs->interval_min : 60) * 60;
        int elapsed_since_start = current_sec_of_day - sched_start_sec;
        int cycle_offset = elapsed_since_start % interval_sec;

        if (cycle_offset < rs->duration_sec) {
          uint32_t rem = (uint32_t)(rs->duration_sec - cycle_offset);
          if ((current_sec_of_day + rem) > window_end_sec) {
            rem = (uint32_t)(window_end_sec - current_sec_of_day);
          }
          active = true;
          if (out_remaining_sec)
            *out_remaining_sec = rem;
          if (out_schedule_id && id_len > 0) {
            strncpy(out_schedule_id, rs->schedule_id, id_len - 1);
            out_schedule_id[id_len - 1] = '\0';
          }
          break;
        }
      }
    } else if (rs->type == SCHED_TYPE_ONCE) {
      // Exact condition: schedule_start <= now < schedule_end
      if (now >= rs->once_timestamp &&
          now < (rs->once_timestamp + rs->duration_sec)) {
        active = true;
        if (out_remaining_sec)
          *out_remaining_sec =
              (uint32_t)((rs->once_timestamp + rs->duration_sec) - now);
        if (out_schedule_id && id_len > 0) {
          strncpy(out_schedule_id, rs->schedule_id, id_len - 1);
          out_schedule_id[id_len - 1] = '\0';
        }
        break;
      }
    }
  }

  xSemaphoreGive(s_mutex);
  return active;
}

bool scheduler_is_fan_schedule_active(time_t now, const char *target_component,
                                      uint32_t *out_remaining_sec,
                                      char *out_schedule_id, size_t id_len,
                                      char *out_component_id, size_t comp_len) {
  if (!s_mutex || !local_clock_valid(now))
    return false;
  if (xSemaphoreTake(s_mutex, portMAX_DELAY) != pdTRUE)
    return false;

  struct tm tm_now;
  localtime_r(&now, &tm_now);
  int current_sec_of_day =
      tm_now.tm_hour * 3600 + tm_now.tm_min * 60 + tm_now.tm_sec;
  int current_dow = tm_now.tm_wday; // 0 = Sunday

  bool active = false;
  for (size_t i = 0; i < s_runtime_count; ++i) {
    runtime_schedule_t *rs = &s_runtime[i];
    if (!rs->valid)
      continue;
    if (!is_fan_schedule(rs, target_component))
      continue;

    if (rs->type == SCHED_TYPE_DAILY) {
      if (!(rs->days_of_week & (1 << current_dow)))
        continue;

      int sched_start_sec = rs->hour * 3600 + rs->minute * 60;
      int sched_end_sec = sched_start_sec + rs->duration_sec;

      // Exact condition: schedule_start <= now < schedule_end
      if (current_sec_of_day >= sched_start_sec &&
          current_sec_of_day < sched_end_sec) {
        active = true;
        if (out_remaining_sec)
          *out_remaining_sec = (uint32_t)(sched_end_sec - current_sec_of_day);
        if (out_schedule_id && id_len > 0) {
          strncpy(out_schedule_id, rs->schedule_id, id_len - 1);
          out_schedule_id[id_len - 1] = '\0';
        }
        if (out_component_id && comp_len > 0) {
          const char *resolved_comp =
              (rs->component_count > 0 && rs->component_ids[0][0])
                  ? rs->component_ids[0]
                  : "fan_blower";
          strncpy(out_component_id, resolved_comp, comp_len - 1);
          out_component_id[comp_len - 1] = '\0';
        }
        break;
      }
    } else if (rs->type == SCHED_TYPE_INTERVAL) {
      if (!(rs->days_of_week & (1 << current_dow)))
        continue;

      int sched_start_sec = rs->hour * 3600 + rs->minute * 60;
      int window_end_sec = 86400;
      if (rs->has_end_time) {
        int calculated_end = rs->end_hour * 3600 + rs->end_minute * 60;
        if (calculated_end == 0) {
          window_end_sec = 86400;
        } else {
          window_end_sec = calculated_end;
        }
      }

      if (current_sec_of_day >= sched_start_sec &&
          current_sec_of_day < window_end_sec) {
        int interval_sec = (rs->interval_min > 0 ? rs->interval_min : 60) * 60;
        int elapsed_since_start = current_sec_of_day - sched_start_sec;
        int cycle_offset = elapsed_since_start % interval_sec;

        if (cycle_offset < rs->duration_sec) {
          uint32_t rem = (uint32_t)(rs->duration_sec - cycle_offset);
          if ((current_sec_of_day + rem) > window_end_sec) {
            rem = (uint32_t)(window_end_sec - current_sec_of_day);
          }
          active = true;
          if (out_remaining_sec)
            *out_remaining_sec = rem;
          if (out_schedule_id && id_len > 0) {
            strncpy(out_schedule_id, rs->schedule_id, id_len - 1);
            out_schedule_id[id_len - 1] = '\0';
          }
          if (out_component_id && comp_len > 0) {
            const char *resolved_comp =
                (rs->component_count > 0 && rs->component_ids[0][0])
                    ? rs->component_ids[0]
                    : "fan_blower";
            strncpy(out_component_id, resolved_comp, comp_len - 1);
            out_component_id[comp_len - 1] = '\0';
          }
          break;
        }
      }
    } else if (rs->type == SCHED_TYPE_ONCE) {
      // Exact condition: schedule_start <= now < schedule_end
      if (now >= rs->once_timestamp &&
          now < (rs->once_timestamp + rs->duration_sec)) {
        active = true;
        if (out_remaining_sec)
          *out_remaining_sec =
              (uint32_t)((rs->once_timestamp + rs->duration_sec) - now);
        if (out_schedule_id && id_len > 0) {
          strncpy(out_schedule_id, rs->schedule_id, id_len - 1);
          out_schedule_id[id_len - 1] = '\0';
        }
        if (out_component_id && comp_len > 0) {
          const char *resolved_comp =
              (rs->component_count > 0 && rs->component_ids[0][0])
                  ? rs->component_ids[0]
                  : "fan_blower";
          strncpy(out_component_id, resolved_comp, comp_len - 1);
          out_component_id[comp_len - 1] = '\0';
        }
        break;
      }
    }
  }

  xSemaphoreGive(s_mutex);
  return active;
}

esp_err_t scheduler_reconcile_fan_schedule(time_t now) {
  if (!local_clock_valid(now))
    return ESP_ERR_INVALID_STATE;

  char fan_comp_list[MAX_RUNTIME_COMPONENTS][32];
  actuator_id_t seen_actuators[MAX_RUNTIME_COMPONENTS];
  size_t fan_count = 0;

  size_t reg_count = hardware_registry_get_count();
  for (size_t i = 0; i < reg_count && fan_count < MAX_RUNTIME_COMPONENTS; i++) {
    hw_component_info_t info;
    if (hardware_registry_get_by_index(i, &info) != ESP_OK)
      continue;
    if (!hardware_registry_is_operational(info.component_id))
      continue;

    bool is_fan = (strcasestr(info.role, "FAN") != NULL ||
                   strcasestr(info.role, "BLOWER") != NULL ||
                   strcasestr(info.supported_type_id, "fan") != NULL ||
                   strcasestr(info.supported_type_id, "blower") != NULL ||
                   strcasestr(info.component_id, "fan") != NULL ||
                   strcasestr(info.component_id, "blower") != NULL);
    if (!is_fan)
      continue;

    /* Cabinet fan is directly powered from PSU +/- and must NOT participate in
     * fan reconciliation */
    if (strcasestr(info.role, "cooling") != NULL ||
        strcasestr(info.component_id, "cooling") != NULL ||
        strcasestr(info.component_id, "cabinet") != NULL) {
      continue;
    }

    actuator_id_t act_id = ACTUATOR_MAX_COUNT;
    if (actuator_hal_find_id_by_component_id(info.component_id, &act_id) !=
        ESP_OK)
      continue;
    if (act_id == ACTUATOR_COOLING_FAN)
      continue;

    /* Deduplicate by resolved physical actuator ID */
    bool dup = false;
    for (size_t d = 0; d < fan_count; d++) {
      if (seen_actuators[d] == act_id) {
        dup = true;
        break;
      }
    }
    if (!dup) {
      const char *canonical_comp =
          (act_id == ACTUATOR_BLOWER_FAN) ? "fan_blower" : info.component_id;
      strncpy(fan_comp_list[fan_count], canonical_comp,
              sizeof(fan_comp_list[fan_count]) - 1);
      fan_comp_list[fan_count][sizeof(fan_comp_list[fan_count]) - 1] = '\0';
      seen_actuators[fan_count] = act_id;
      fan_count++;
    }
  }

  /* Safe fallback to canonical blower fan if none discovered in hardware
   * registry */
  if (fan_count == 0) {
    actuator_id_t act_id = ACTUATOR_MAX_COUNT;
    if (actuator_hal_find_id_by_component_id("fan_blower", &act_id) == ESP_OK) {
      strncpy(fan_comp_list[0], "fan_blower", sizeof(fan_comp_list[0]) - 1);
      fan_comp_list[0][sizeof(fan_comp_list[0]) - 1] = '\0';
      seen_actuators[0] = act_id;
      fan_count = 1;
    }
  }

  for (size_t f = 0; f < fan_count; f++) {
    const char *comp_id = fan_comp_list[f];
    actuator_id_t act_id = ACTUATOR_MAX_COUNT;
    if (actuator_hal_find_id_by_component_id(comp_id, &act_id) != ESP_OK)
      continue;

    bool safety_ok = !actuator_hal_is_emergency_stopped() &&
                     safety_monitor_allows_commands();

    uint32_t rem_sec = 0;
    char sched_id[40] = {0};
    bool is_active = safety_ok && scheduler_is_fan_schedule_active(
                                      now, comp_id, &rem_sec, sched_id,
                                      sizeof(sched_id), NULL, 0);

    bool currently_on = false;
    actuator_owner_t owner = ACTUATOR_OWNER_NONE;
    uint32_t runtime_sec = 0;
    (void)actuator_hal_get_component_status(comp_id, &currently_on, &owner,
                                            &runtime_sec);

    if (is_active) {
      if (!currently_on) {
        if (owner == ACTUATOR_OWNER_NONE || owner == ACTUATOR_OWNER_SCHEDULER) {
          (void)actuator_hal_acquire_component(comp_id,
                                               ACTUATOR_OWNER_SCHEDULER);
          esp_err_t set_err = actuator_hal_request_component(
              comp_id, true, ACTUATOR_SOURCE_SCHEDULER,
              "schedule_window_start");
          if (set_err == ESP_OK) {
            ESP_LOGI(TAG,
                     "AUTO Schedule activated: Fan '%s' ON (sched '%s', %u s "
                     "remaining)",
                     comp_id, sched_id, (unsigned)rem_sec);
          }
        }
      }
    } else {
      if (currently_on && owner == ACTUATOR_OWNER_SCHEDULER) {
        (void)actuator_hal_stop_component(comp_id, ACTUATOR_OWNER_SCHEDULER);
        (void)actuator_hal_release_component(comp_id, ACTUATOR_OWNER_SCHEDULER);
        ESP_LOGI(TAG, "AUTO Schedule window ended: Fan '%s' OFF", comp_id);
      }
    }
  }
  return ESP_OK;
}

esp_err_t scheduler_reconcile_lighting_schedule(time_t now) {
  if (!local_clock_valid(now))
    return ESP_ERR_INVALID_STATE;
  /* Lighting scheduled commands are strictly discrete OFF operations.
   * State is driven OFF by dispatch_runtime_schedule and
   * actuator_hal_stop_component. On power-loss recovery, lighting boots in safe
   * OFF (Relay CH3 HIGH). */
  return ESP_OK;
}

bool scheduler_is_mixing_running(void) { return s_mixing_running; }

uint32_t scheduler_get_mixing_elapsed_sec(void) {
  if (!s_mixing_running || s_mixing_start_time_us <= 0) {
    return 0;
  }
  int64_t now_us = esp_timer_get_time();
  if (now_us <= s_mixing_start_time_us) return 0;
  return (uint32_t)((now_us - s_mixing_start_time_us) / 1000000LL);
}

time_t scheduler_get_mixing_start_epoch(void) {
  return s_mixing_running ? s_mixing_start_epoch : 0;
}

esp_err_t scheduler_get_active_mixing_result(mixing_result_t *out_res) {
  if (!out_res) return ESP_ERR_INVALID_ARG;
  if (!s_mixing_running) return ESP_ERR_INVALID_STATE;
  *out_res = s_active_mixing_live_res;
  return ESP_OK;
}

esp_err_t scheduler_get_active_mixing_config(mixing_protocol_config_t *out_cfg) {
  if (!out_cfg) return ESP_ERR_INVALID_ARG;
  if (!s_mixing_running) return ESP_ERR_INVALID_STATE;
  *out_cfg = s_active_mixing_cfg;
  return ESP_OK;
}

static bool scheduled_mixing_abort_check(void *ctx) {
  (void)ctx;
  return s_scheduled_mixing_abort_requested ||
         actuator_hal_is_emergency_stopped() ||
         !safety_monitor_allows_commands();
}

static bool scheduled_mixing_pause_check(void *ctx) {
  (void)ctx;
  return s_scheduled_mixing_pause_requested;
}

static void resolve_gh_mixing_components(const char *gh_id, cJSON *plan,
                                         mixing_protocol_config_t *cfg) {
  if (!cfg) return;
  const char *target_gh = (gh_id && gh_id[0]) ? gh_id : "gh1";
  if (!cfg->raw_water_component_id[0]) {
    copy_string(cfg->raw_water_component_id, sizeof(cfg->raw_water_component_id), "pump_submersible");
  }
  if (!cfg->raw_flow_sensor_id[0]) {
    copy_string(cfg->raw_flow_sensor_id, sizeof(cfg->raw_flow_sensor_id), "sensor_flow_raw");
  }
  if (!cfg->mixing_pump_id[0]) {
    copy_string(cfg->mixing_pump_id, sizeof(cfg->mixing_pump_id), "pump_mixing");
  }
  if (!cfg->mixing_tank_id[0]) {
    snprintf(cfg->mixing_tank_id, sizeof(cfg->mixing_tank_id), "mixing_tank_%s", target_gh);
  }
  if (!cfg->level_sensor_id[0]) {
    copy_string(cfg->level_sensor_id, sizeof(cfg->level_sensor_id), "float_lower");
  }

  if (plan && cJSON_IsObject(plan)) {
    cJSON *comp = cJSON_GetObjectItem(plan, "components");
    cJSON *src = (comp && cJSON_IsObject(comp)) ? comp : plan;
    cJSON *v = cJSON_GetObjectItem(src, "rawWaterPumpId");
    if (v && cJSON_IsString(v) && v->valuestring[0]) {
      copy_string(cfg->raw_water_component_id, sizeof(cfg->raw_water_component_id), v->valuestring);
    }
    v = cJSON_GetObjectItem(src, "rawFlowSensorId");
    if (v && cJSON_IsString(v) && v->valuestring[0]) {
      copy_string(cfg->raw_flow_sensor_id, sizeof(cfg->raw_flow_sensor_id), v->valuestring);
    }
    v = cJSON_GetObjectItem(src, "mixingPumpId");
    if (v && cJSON_IsString(v) && v->valuestring[0]) {
      copy_string(cfg->mixing_pump_id, sizeof(cfg->mixing_pump_id), v->valuestring);
    }
    v = cJSON_GetObjectItem(src, "mixingTankId");
    if (v && cJSON_IsString(v) && v->valuestring[0]) {
      copy_string(cfg->mixing_tank_id, sizeof(cfg->mixing_tank_id), v->valuestring);
    }
    v = cJSON_GetObjectItem(src, "routingValveId");
    if (!v) v = cJSON_GetObjectItem(src, "mixingValveId");
    if (v && cJSON_IsString(v) && v->valuestring[0]) {
      copy_string(cfg->routing_valve_id, sizeof(cfg->routing_valve_id), v->valuestring);
    }
    v = cJSON_GetObjectItem(src, "levelSensorId");
    if (!v) v = cJSON_GetObjectItem(src, "lowerFloatSensorId");
    if (v && cJSON_IsString(v) && v->valuestring[0]) {
      copy_string(cfg->level_sensor_id, sizeof(cfg->level_sensor_id), v->valuestring);
    }
  }

  /* Discover GH-scoped components in hardware_registry for Multi-GH isolation */
  size_t reg_count = hardware_registry_get_count();
  for (size_t i = 0; i < reg_count; i++) {
    hw_component_info_t info;
    if (hardware_registry_get_by_index(i, &info) != ESP_OK) continue;
    if (!info.assignment.gh_id[0] || strcasecmp(info.assignment.gh_id, target_gh) != 0) {
      continue;
    }
    if ((strcasestr(info.role, "MIXING_PUMP") != NULL ||
         strcasestr(info.component_id, "pump_mixing") != NULL) &&
        strcmp(cfg->mixing_pump_id, "pump_mixing") == 0) {
      copy_string(cfg->mixing_pump_id, sizeof(cfg->mixing_pump_id), info.component_id);
    } else if ((strcasestr(info.role, "MIXING_VALVE") != NULL ||
                strcasestr(info.role, "ROUTING_VALVE") != NULL ||
                strcasestr(info.role, "VALVE_GH") != NULL ||
                strcasestr(info.role, "SOLENOID") != NULL ||
                strcasestr(info.component_id, "valve_mix") != NULL ||
                strcasestr(info.component_id, "valve_gh") != NULL) &&
               !cfg->routing_valve_id[0]) {
      copy_string(cfg->routing_valve_id, sizeof(cfg->routing_valve_id), info.component_id);
    } else if ((strcasestr(info.role, "FLOAT_LOWER") != NULL ||
                strcasestr(info.role, "LOWER_FLOAT") != NULL ||
                strcasestr(info.component_id, "float_lower") != NULL) &&
               strcmp(cfg->level_sensor_id, "float_lower") == 0) {
      copy_string(cfg->level_sensor_id, sizeof(cfg->level_sensor_id), info.component_id);
    }
  }

  /* Canonical GH 1 / GH 2 defaults for Option A inlet valves & lower floats */
  const bool is_gh2 = hardware_registry_is_gh2(target_gh);
  if (!cfg->routing_valve_id[0]) {
    copy_string(cfg->routing_valve_id, sizeof(cfg->routing_valve_id),
                is_gh2 ? "valve_gh2" : "valve_gh1");
  }
  if (is_gh2 && (!cfg->level_sensor_id[0] ||
                 strcmp(cfg->level_sensor_id, "float_lower") == 0)) {
    copy_string(cfg->level_sensor_id, sizeof(cfg->level_sensor_id),
                "float_lower_gh2");
  }
}

static void scheduled_mixing_worker_task(void *pvParameters) {
  mixing_protocol_config_t *cfg = (mixing_protocol_config_t *)pvParameters;
  const char *mix_name = cfg->schedule_name[0] ? cfg->schedule_name : cfg->batch_id;

  uint32_t dosing_a_ml = 0;
  uint32_t dosing_b_ml = 0;
  for (uint32_t i = 0; i < cfg->channel_count; i++) {
    if (contains_case_insensitive(cfg->channels[i].component_id, "dosing_a") ||
        strcasecmp(cfg->channels[i].component_id, "dosingA") == 0) {
      dosing_a_ml = cfg->channels[i].target_volume_ml;
    } else if (contains_case_insensitive(cfg->channels[i].component_id, "dosing_b") ||
               strcasecmp(cfg->channels[i].component_id, "dosingB") == 0) {
      dosing_b_ml = cfg->channels[i].target_volume_ml;
    }
  }
  if (dosing_a_ml == 0 && cfg->channel_count > 0) dosing_a_ml = cfg->channels[0].target_volume_ml;
  if (dosing_b_ml == 0 && cfg->channel_count > 1) dosing_b_ml = cfg->channels[1].target_volume_ml;

  ESP_LOGI(TAG, "Start Mixing %s", mix_name);
  ESP_LOGI(TAG, "Water %lu Dosing A %lu Dosing B %lu",
           (unsigned long)cfg->raw_water_target_ml,
           (unsigned long)dosing_a_ml,
           (unsigned long)dosing_b_ml);
  ESP_LOGI(TAG, "treshold %u, For water transfer on : %s",
           (unsigned)cfg->threshold_percent,
           cfg->fertigation_time_str[0] ? cfg->fertigation_time_str : "xx:xx");

  char mem_msg[320];
  (void)(snprintf(
             mem_msg, sizeof(mem_msg),
             "Start Mixing %s (Water %lu Dosing A %lu Dosing B %lu, threshold %u, transfer %s) [gh=%s occ=%s batch=%s]",
             mix_name, (unsigned long)cfg->raw_water_target_ml,
             (unsigned long)dosing_a_ml, (unsigned long)dosing_b_ml,
             (unsigned)cfg->threshold_percent,
             cfg->fertigation_time_str[0] ? cfg->fertigation_time_str : "xx:xx",
             cfg->gh_id, cfg->cycle_id, cfg->batch_id) < 0);
  (void)event_mgr_log(LOG_LEVEL_INFO, "MIXING_DIAG", "START_MIXING", mem_msg, NULL);

  s_scheduled_mixing_abort_requested = false;
  s_scheduled_mixing_pause_requested = false;
  s_mixing_running = true;
  s_mixing_start_time_us = esp_timer_get_time();
  s_mixing_start_epoch = time(NULL);

  memset(&s_active_mixing_live_res, 0, sizeof(s_active_mixing_live_res));
  s_active_mixing_live_res.current_phase = MIXING_PHASE_PRECHECK;
  s_active_mixing_live_res.target_raw_water_ml = cfg->raw_water_target_ml;
  s_active_mixing_live_res.threshold_percent = cfg->threshold_percent;
  s_active_mixing_live_res.post_mix_duration_sec = cfg->post_mix_duration_sec;
  s_active_mixing_live_res.channel_count = cfg->channel_count;
  for (uint32_t i = 0; i < cfg->channel_count && i < MAX_MIXING_DOSING_CHANNELS; i++) {
    copy_string(s_active_mixing_live_res.channels[i].component_id,
                sizeof(s_active_mixing_live_res.channels[i].component_id),
                cfg->channels[i].component_id);
    s_active_mixing_live_res.channels[i].target_volume_ml = cfg->channels[i].target_volume_ml;
  }
  cfg->abort_check = scheduled_mixing_abort_check;
  cfg->pause_check = scheduled_mixing_pause_check;
  s_active_mixing_cfg = *cfg;
  cfg->live_result = &s_active_mixing_live_res;
  fertigation_mgr_set_mixing_tank_state(cfg->gh_id, "mixing", 0.0f);

  if (s_mutex && xSemaphoreTake(s_mutex, pdMS_TO_TICKS(5000)) == pdTRUE) {
    for (size_t q = 0; q < s_dosing_queue_count; q++) {
      if ((cfg->batch_id[0] && strcmp(s_dosing_queue[q].batch_id, cfg->batch_id) == 0) ||
          (cfg->cycle_id[0] && strcmp(s_dosing_queue[q].occurrence_id, cfg->cycle_id) == 0) ||
          (cfg->gh_id[0] && strcasecmp(s_dosing_queue[q].gh_id, cfg->gh_id) == 0)) {
        s_dosing_queue[q].state = QUEUE_STATE_ACTIVE;
        break;
      }
    }
    today_occurrence_t *start_occ = NULL;
    for (size_t i = 0; i < s_today_occurrence_count; i++) {
      if (cfg->cycle_id[0] &&
          strcmp(s_today_occurrences[i].occurrence_id, cfg->cycle_id) == 0) {
        start_occ = &s_today_occurrences[i];
        break;
      }
    }
    if (!start_occ) {
      for (size_t i = 0; i < s_today_occurrence_count; i++) {
        if (strcasecmp(s_today_occurrences[i].gh_id, cfg->gh_id) == 0 &&
            (s_today_occurrences[i].state == OCC_STATE_PREPARING ||
             s_today_occurrences[i].state == OCC_STATE_PENDING ||
             s_today_occurrences[i].state == OCC_STATE_WAITING_BATCH)) {
          start_occ = &s_today_occurrences[i];
          break;
        }
      }
    }
    if (start_occ) {
      start_occ->state = OCC_STATE_PREPARING;
      copy_string(start_occ->batch_id, sizeof(start_occ->batch_id), cfg->batch_id);
      if (!cfg->cycle_id[0]) {
        copy_string(cfg->cycle_id, sizeof(cfg->cycle_id), start_occ->occurrence_id);
        copy_string(s_active_mixing_cfg.cycle_id, sizeof(s_active_mixing_cfg.cycle_id),
                    start_occ->occurrence_id);
      }
      if (!cfg->schedule_id[0]) {
        copy_string(cfg->schedule_id, sizeof(cfg->schedule_id), start_occ->schedule_id);
        copy_string(s_active_mixing_cfg.schedule_id, sizeof(s_active_mixing_cfg.schedule_id),
                    start_occ->schedule_id);
      }
      start_occ->error_code[0] = '\0';
    }
    xSemaphoreGive(s_mutex);
  }

  mixing_result_t res = protocol_mixing(cfg);

  if (res.status == MIXING_RESULT_SUCCESS) {
    ESP_LOGI(TAG, "Mixing %s Finished", mix_name);

    time_t now = time(NULL);
    bool do_catch_up = false;
    char catch_up_occ_id[64] = {0};
    char ready_occ_id[64] = {0};
    int64_t scheduled_fert_ts = 0;

    /* Update occurrences & markers while s_mixing_running is STILL true so
     * process_dosing_queue never sees FERT_STATE_IDLE before queue pop and
     * slot registration complete. */
    if (s_mutex && xSemaphoreTake(s_mutex, pdMS_TO_TICKS(5000)) == pdTRUE) {
      for (size_t q = 0; q < s_dosing_queue_count; q++) {
        if ((cfg->batch_id[0] && strcmp(s_dosing_queue[q].batch_id, cfg->batch_id) == 0) ||
            (cfg->cycle_id[0] && strcmp(s_dosing_queue[q].occurrence_id, cfg->cycle_id) == 0) ||
            (cfg->gh_id[0] && strcasecmp(s_dosing_queue[q].gh_id, cfg->gh_id) == 0)) {
          s_dosing_queue[q].state = QUEUE_STATE_COMPLETED;
          for (size_t m = q + 1; m < s_dosing_queue_count; m++) {
            s_dosing_queue[m - 1] = s_dosing_queue[m];
          }
          s_dosing_queue_count--;
          break;
        }
      }

      today_occurrence_t *active_occ = NULL;
      if (cfg->cycle_id[0]) {
        for (size_t i = 0; i < s_today_occurrence_count; i++) {
          if (strcmp(s_today_occurrences[i].occurrence_id, cfg->cycle_id) == 0) {
            active_occ = &s_today_occurrences[i];
            break;
          }
        }
      }
      if (!active_occ) {
        for (size_t i = 0; i < s_today_occurrence_count; i++) {
          if (strcasecmp(s_today_occurrences[i].gh_id, cfg->gh_id) == 0 &&
              (strcmp(s_today_occurrences[i].batch_id, cfg->batch_id) == 0 ||
               s_today_occurrences[i].state == OCC_STATE_PREPARING)) {
            active_occ = &s_today_occurrences[i];
            break;
          }
        }
      }
      if (!active_occ) {
        for (size_t i = 0; i < s_today_occurrence_count; i++) {
          if (strcasecmp(s_today_occurrences[i].gh_id, cfg->gh_id) == 0 &&
              (s_today_occurrences[i].state == OCC_STATE_PENDING ||
               s_today_occurrences[i].state == OCC_STATE_WAITING_BATCH)) {
            active_occ = &s_today_occurrences[i];
            break;
          }
        }
      }

      today_occurrence_t *fert_target = NULL;
      if (active_occ) {
        active_occ->actual_water_ml = (int32_t)res.actual_raw_water_ml;
        active_occ->actual_duration_sec = res.total_duration_sec;
        active_occ->volume_measured = res.volume_measured;
        active_occ->completed_timestamp = (int64_t)now;

        runtime_schedule_t *rs_active = find_schedule_by_id(active_occ->schedule_id);
        bool is_mix_sched = (rs_active && strcmp(rs_active->action, "MIXING") == 0);
        if (is_mix_sched) {
          /* Complete the MIXING occurrence and hand off batch to paired FERTIGATION occurrence */
          active_occ->state = OCC_STATE_COMPLETED;
          copy_string(active_occ->batch_id, sizeof(active_occ->batch_id), cfg->batch_id);
          active_occ->error_code[0] = '\0';
          rs_active->last_mixing_timestamp = active_occ->scheduled_timestamp;
          rs_active->marker_state = MARKER_COMPLETE;
          marker_update(rs_active, MARKER_COMPLETE, active_occ->scheduled_timestamp, now, cfg->batch_id);
          ESP_LOGI(TAG, "Mixing occurrence %s marked COMPLETED; handing off batch %s to paired fertigation",
                   active_occ->occurrence_id, cfg->batch_id);

          fert_target = find_paired_fertigation_occurrence(active_occ);
          if (fert_target) {
            fert_target->state = OCC_STATE_READY_TO_SEND;
            copy_string(fert_target->batch_id, sizeof(fert_target->batch_id), cfg->batch_id);
            fert_target->error_code[0] = '\0';
            copy_string(ready_occ_id, sizeof(ready_occ_id), fert_target->occurrence_id);
            scheduled_fert_ts = fert_target->scheduled_timestamp;
            runtime_schedule_t *rs_fert = find_schedule_by_id(fert_target->schedule_id);
            if (rs_fert) {
              rs_fert->last_mixing_timestamp = fert_target->scheduled_timestamp;
            }
            ESP_LOGI(TAG, "Paired fertigation occurrence %s advanced to READY_TO_SEND (scheduled at %lld)",
                     fert_target->occurrence_id, (long long)fert_target->scheduled_timestamp);
          } else {
            copy_string(ready_occ_id, sizeof(ready_occ_id), active_occ->occurrence_id);
          }
        } else {
          /* Single unified FERTIGATION schedule with mixing_lead_time_min */
          active_occ->state = OCC_STATE_READY_TO_SEND;
          copy_string(active_occ->batch_id, sizeof(active_occ->batch_id), cfg->batch_id);
          active_occ->error_code[0] = '\0';
          copy_string(ready_occ_id, sizeof(ready_occ_id), active_occ->occurrence_id);
          fert_target = active_occ;
          scheduled_fert_ts = active_occ->scheduled_timestamp;
          if (rs_active) {
            rs_active->last_mixing_timestamp = active_occ->scheduled_timestamp;
          }
          ESP_LOGI(TAG, "Occurrence %s advanced to READY_TO_SEND (mixing finished)",
                   active_occ->occurrence_id);
        }
      }

      if (fert_target) {
        int64_t cutoff = scheduler_get_fertigation_execution_cutoff(cfg->gh_id, fert_target->scheduled_timestamp);
        if (local_clock_valid(now) && fert_target->scheduled_timestamp > 0 &&
            (int64_t)now >= fert_target->scheduled_timestamp &&
            (int64_t)now <= cutoff) {
          bool too_close = false;
          for (size_t j = 0; j < s_today_occurrence_count; j++) {
            if (&s_today_occurrences[j] == fert_target) continue;
            if (s_today_occurrences[j].state == OCC_STATE_COMPLETED ||
                s_today_occurrences[j].state == OCC_STATE_FAILED) continue;
            runtime_schedule_t *rj = find_schedule_by_id(s_today_occurrences[j].schedule_id);
            if (rj && strcmp(rj->action, "MIXING") == 0) continue;
            if (strcasecmp(s_today_occurrences[j].gh_id, cfg->gh_id) == 0 &&
                s_today_occurrences[j].scheduled_timestamp > (int64_t)now &&
                (s_today_occurrences[j].scheduled_timestamp - (int64_t)now) < 1800) {
              too_close = true;
              break;
            }
          }
          if (!too_close && !transfer_mgr_is_gh_running(cfg->gh_id)) {
            do_catch_up = true;
            copy_string(catch_up_occ_id, sizeof(catch_up_occ_id), fert_target->occurrence_id);
          }
        }
      }
      xSemaphoreGive(s_mutex);
    }

    /* Register ready batch & recipe metadata BEFORE clearing s_mixing_running */
    const char *delivery_pump_id =
        hardware_registry_is_gh2(cfg->gh_id) ? "pump_dist_gh2" : "pump_dist";
    fertigation_mgr_register_ready_batch(
        cfg->gh_id, ready_occ_id[0] ? ready_occ_id : NULL,
        cfg->batch_id, cfg->mixing_pump_id, delivery_pump_id, cfg->raw_water_target_ml);
    fertigation_mgr_set_slot_metadata(
        cfg->gh_id, (int32_t)dosing_a_ml, (int32_t)dosing_b_ml,
        cfg->threshold_percent, cfg->post_mix_duration_sec, scheduled_fert_ts,
        res.actual_raw_water_ml, res.total_duration_sec, res.volume_measured,
        mix_name);

    s_mixing_running = false;

    char fin_msg[320];
    (void)(snprintf(
               fin_msg, sizeof(fin_msg),
               "MIXING SUKSES (%s): target=%lumL aktual=%lumL terukur=%d dosingA=%lumL dosingB=%lumL durasi=%lus [gh=%s occ=%s batch=%s]",
               mix_name, (unsigned long)cfg->raw_water_target_ml,
               (unsigned long)res.actual_raw_water_ml, res.volume_measured ? 1 : 0,
               (unsigned long)dosing_a_ml, (unsigned long)dosing_b_ml,
               (unsigned long)res.total_duration_sec,
               cfg->gh_id, cfg->cycle_id, cfg->batch_id) < 0);
    (void)event_mgr_log_context(LOG_LEVEL_INFO, "MIXING", "MIXING_COMPLETED", fin_msg, NULL, cfg->gh_id, "pump_mixing", NULL, 0);

    if (do_catch_up) {
      ESP_LOGI(TAG, "Catch-up execution: Fertigation delivery time has arrived/passed (within execution window). Triggering Water Transfer for %s!", mix_name);
      (void)scheduler_start_fertigation_worker(cfg->gh_id, catch_up_occ_id[0] ? catch_up_occ_id : NULL);
    }
  } else if (res.status == MIXING_RESULT_PAUSED) {
    ESP_LOGI(TAG, "Scheduled mixing %s paused by operator. Occurrence held for decision.", mix_name);
    fertigation_mgr_set_recovery_required(true);
    if (s_mutex && xSemaphoreTake(s_mutex, pdMS_TO_TICKS(5000)) == pdTRUE) {
      if (s_dosing_queue_count > 0) {
        s_dosing_queue[0].state = QUEUE_STATE_PENDING;
        copy_string(s_dosing_queue[0].error_code, sizeof(s_dosing_queue[0].error_code), "MIXING_PAUSED");
      }
      for (size_t i = 0; i < s_today_occurrence_count; i++) {
        if ((cfg->cycle_id[0] && strcmp(s_today_occurrences[i].occurrence_id, cfg->cycle_id) == 0) ||
            (!cfg->cycle_id[0] && strcasecmp(s_today_occurrences[i].gh_id, cfg->gh_id) == 0 &&
             (s_today_occurrences[i].state == OCC_STATE_PREPARING ||
              s_today_occurrences[i].state == OCC_STATE_PENDING ||
              s_today_occurrences[i].state == OCC_STATE_WAITING_BATCH))) {
          s_today_occurrences[i].state = OCC_STATE_AWAITING_DECISION;
          copy_string(s_today_occurrences[i].error_code,
                      sizeof(s_today_occurrences[i].error_code),
                      "MIXING_PAUSED");
          break;
        }
      }
      s_mixing_running = false;
      xSemaphoreGive(s_mutex);
    } else {
      s_mixing_running = false;
    }
  } else {
    const char *err_str = mixing_status_to_string(res.status);
    const char *phase_str = mixing_phase_to_string(res.final_phase);
    ESP_LOGW(TAG, "Scheduled mixing ended with status %s (phase %s): %s",
             err_str, phase_str, res.message);
    fertigation_mgr_set_mixing_tank_state(cfg->gh_id, "kosong", 0.0f);
    time_t now_fail = time(NULL);
    if (s_mutex && xSemaphoreTake(s_mutex, pdMS_TO_TICKS(5000)) == pdTRUE) {
      if (s_dosing_queue_count > 0) {
        for (size_t q = 0; q < s_dosing_queue_count; q++) {
          if ((cfg->batch_id[0] && strcmp(s_dosing_queue[q].batch_id, cfg->batch_id) == 0) ||
              (cfg->cycle_id[0] && strcmp(s_dosing_queue[q].occurrence_id, cfg->cycle_id) == 0) ||
              (cfg->gh_id[0] && strcasecmp(s_dosing_queue[q].gh_id, cfg->gh_id) == 0)) {
            s_dosing_queue[q].state = QUEUE_STATE_FAILED;
            copy_string(s_dosing_queue[q].error_code, sizeof(s_dosing_queue[q].error_code), err_str);
            for (size_t m = q + 1; m < s_dosing_queue_count; m++) {
              s_dosing_queue[m - 1] = s_dosing_queue[m];
            }
            s_dosing_queue_count--;
            break;
          }
        }
      }
      for (size_t i = 0; i < s_today_occurrence_count; i++) {
        if ((cfg->cycle_id[0] && strcmp(s_today_occurrences[i].occurrence_id, cfg->cycle_id) == 0) ||
            (!cfg->cycle_id[0] && strcasecmp(s_today_occurrences[i].gh_id, cfg->gh_id) == 0 &&
             (s_today_occurrences[i].state == OCC_STATE_PREPARING ||
              s_today_occurrences[i].state == OCC_STATE_PENDING ||
              s_today_occurrences[i].state == OCC_STATE_WAITING_BATCH ||
              (s_today_occurrences[i].state == OCC_STATE_FAILED && is_operator_cancelled_code(s_today_occurrences[i].error_code))))) {
          if (s_today_occurrences[i].state != OCC_STATE_FAILED || !is_operator_cancelled_code(s_today_occurrences[i].error_code)) {
            s_today_occurrences[i].state = OCC_STATE_FAILED;
            s_today_occurrences[i].actual_water_ml = (int32_t)res.actual_raw_water_ml;
            s_today_occurrences[i].actual_duration_sec = res.total_duration_sec;
            s_today_occurrences[i].volume_measured = res.volume_measured;
            s_today_occurrences[i].completed_timestamp = (int64_t)now_fail;
            copy_string(s_today_occurrences[i].error_code,
                        sizeof(s_today_occurrences[i].error_code),
                        err_str);
            runtime_schedule_t *rs_fail = find_schedule_by_id(s_today_occurrences[i].schedule_id);
            if (rs_fail) {
              rs_fail->last_mixing_timestamp = s_today_occurrences[i].scheduled_timestamp;
              rs_fail->marker_state = MARKER_SKIPPED;
              marker_update(rs_fail, MARKER_SKIPPED, s_today_occurrences[i].scheduled_timestamp,
                            now_fail, err_str);
            }
          }
          today_occurrence_t *paired_fert = find_paired_fertigation_occurrence(&s_today_occurrences[i]);
          if (paired_fert && paired_fert->state != OCC_STATE_COMPLETED) {
            if (paired_fert->state != OCC_STATE_FAILED || !is_operator_cancelled_code(paired_fert->error_code)) {
              paired_fert->state = OCC_STATE_FAILED;
              copy_string(paired_fert->error_code, sizeof(paired_fert->error_code),
                          err_str);
              runtime_schedule_t *rs_pf = find_schedule_by_id(paired_fert->schedule_id);
              if (rs_pf) {
                rs_pf->last_fertigation_timestamp = paired_fert->scheduled_timestamp;
                rs_pf->marker_state = MARKER_SKIPPED;
                marker_update(rs_pf, MARKER_SKIPPED, paired_fert->scheduled_timestamp,
                              now_fail, err_str);
              }
            }
          }
          break;
        }
      }
      s_mixing_running = false;
      xSemaphoreGive(s_mutex);
    } else {
      s_mixing_running = false;
    }

    char fail_msg[416];
    snprintf(fail_msg, sizeof(fail_msg),
             "MIXING GAGAL (%s): tahap=%s kode=%s alasan=%s [gh=%s occ=%s batch=%s]",
             mix_name, phase_str, err_str,
             res.message[0] ? res.message : err_str,
             cfg->gh_id, cfg->cycle_id, cfg->batch_id);
    (void)event_mgr_log_context(LOG_LEVEL_ERROR, "MIXING", "MIXING_FAILED", fail_msg, NULL, cfg->gh_id, "pump_mixing", NULL, 0);
  }

  UBaseType_t hwm = uxTaskGetStackHighWaterMark(NULL);
  ESP_LOGI(TAG, "Scheduled mixing worker task finished for '%s' (Stack HWM: %u bytes free)",
           mix_name, (unsigned)(hwm * sizeof(StackType_t)));

  free(cfg);
  s_mixing_running = false;
  s_mixing_start_time_us = 0;
  s_mixing_start_epoch = 0;
  s_mixing_task_handle = NULL;
  vTaskDelete(NULL);
}

esp_err_t scheduler_resume_mixing_from_pool(const mixing_pool_t *pool) {
  if (!pool || !pool->is_active) return ESP_ERR_INVALID_ARG;
  if (s_mixing_running) return ESP_ERR_INVALID_STATE;

  fertigation_mgr_set_recovery_required(false);

  mixing_protocol_config_t *cfg = calloc(1, sizeof(mixing_protocol_config_t));
  if (!cfg) return ESP_ERR_NO_MEM;

  cfg->raw_water_target_ml = pool->target_raw_water_ml;
  cfg->threshold_percent = pool->threshold_percent;
  cfg->post_mix_duration_sec = pool->post_mix_duration_sec;
  copy_string(cfg->raw_water_component_id, sizeof(cfg->raw_water_component_id), pool->raw_water_component_id);
  copy_string(cfg->raw_flow_sensor_id, sizeof(cfg->raw_flow_sensor_id), pool->raw_flow_sensor_id);
  copy_string(cfg->mixing_pump_id, sizeof(cfg->mixing_pump_id), pool->mixing_pump_id);
  copy_string(cfg->batch_id, sizeof(cfg->batch_id), pool->batch_id);
  copy_string(cfg->gh_id, sizeof(cfg->gh_id), pool->gh_id);
  copy_string(cfg->complex_id, sizeof(cfg->complex_id), pool->complex_id);
  copy_string(cfg->schedule_name, sizeof(cfg->schedule_name), pool->batch_id);

  if (s_mutex && xSemaphoreTake(s_mutex, pdMS_TO_TICKS(100)) == pdTRUE) {
    for (size_t i = 0; i < s_today_occurrence_count; i++) {
      if (strcasecmp(s_today_occurrences[i].gh_id, pool->gh_id) == 0) {
        for (size_t s = 0; s < s_runtime_count; s++) {
          if (strcmp(s_runtime[s].schedule_id, s_today_occurrences[i].schedule_id) == 0) {
            if (s_runtime[s].schedule_name[0]) {
              copy_string(cfg->schedule_name, sizeof(cfg->schedule_name), s_runtime[s].schedule_name);
            }
            snprintf(cfg->fertigation_time_str, sizeof(cfg->fertigation_time_str), "%02d:%02d",
                     s_runtime[s].hour, s_runtime[s].minute);
            s_runtime[s].marker_state = MARKER_RUNNING;
            marker_update(&s_runtime[s], MARKER_RUNNING,
                          s_today_occurrences[i].scheduled_timestamp,
                          time(NULL), pool->batch_id);
            break;
          }
        }
        s_today_occurrences[i].state = OCC_STATE_PREPARING;
        s_today_occurrences[i].error_code[0] = '\0';
        break;
      }
    }
    xSemaphoreGive(s_mutex);
  }

  cfg->channel_count = pool->channel_count;
  for (uint32_t i = 0; i < pool->channel_count && i < MAX_MIXING_DOSING_CHANNELS; i++) {
    copy_string(cfg->channels[i].component_id, sizeof(cfg->channels[i].component_id), pool->channels[i].component_id);
    cfg->channels[i].target_volume_ml = pool->channels[i].target_volume_ml;
  }
  cfg->is_test = pool->is_test;
  cfg->resume_from_pool = true;
  cfg->abort_check = scheduled_mixing_abort_check;

  s_scheduled_mixing_abort_requested = false;
  s_mixing_running = true;
  BaseType_t ret = xTaskCreatePinnedToCore(
      scheduled_mixing_worker_task, "sched_mix_res",
      SCHEDULER_MIXING_WORKER_STACK_SIZE, cfg, 5,
      &s_mixing_task_handle, 1);
  if (ret != pdPASS) {
    s_mixing_running = false;
    free(cfg);
    return ESP_FAIL;
  }
  return ESP_OK;
}

esp_err_t scheduler_start_mixing_from_payload(const char *json_payload) {
  if (!json_payload || !json_payload[0])
    return ESP_ERR_INVALID_ARG;
  if (s_mixing_running)
    return ESP_ERR_INVALID_STATE;

  cJSON *root = cJSON_Parse(json_payload);
  if (!root)
    return ESP_ERR_INVALID_ARG;

  mixing_protocol_config_t *cfg = calloc(1, sizeof(mixing_protocol_config_t));
  if (!cfg) {
    cJSON_Delete(root);
    return ESP_ERR_NO_MEM;
  }

  /* Initialize mixing parameters without hardcoded 50L/80L defaults */
  cfg->raw_water_target_ml = 0;
  cfg->threshold_percent = 20;
  cfg->post_mix_duration_sec = 60;
  cfg->channel_count = 2;
  strncpy(cfg->channels[0].component_id, "pump_dosing_a",
          sizeof(cfg->channels[0].component_id) - 1);
  cfg->channels[0].target_volume_ml = 0;
  strncpy(cfg->channels[1].component_id, "pump_dosing_b",
          sizeof(cfg->channels[1].component_id) - 1);
  cfg->channels[1].target_volume_ml = 0;

  strncpy(cfg->raw_water_component_id, "pump_submersible",
          sizeof(cfg->raw_water_component_id) - 1);
  strncpy(cfg->raw_flow_sensor_id, "sensor_flow_raw",
          sizeof(cfg->raw_flow_sensor_id) - 1);
  strncpy(cfg->mixing_pump_id, "pump_mixing",
          sizeof(cfg->mixing_pump_id) - 1);
  cfg->abort_check = scheduled_mixing_abort_check;
  cfg->pause_check = scheduled_mixing_pause_check;

  cJSON *params = cJSON_GetObjectItem(root, "parameters");
  if (!params || !cJSON_IsObject(params)) params = root;

  const char *gh = NULL;
  cJSON *v = cJSON_GetObjectItem(root, "targetGhId");
  if (!v) v = cJSON_GetObjectItem(root, "ghId");
  if (!v) v = cJSON_GetObjectItem(params, "targetGhId");
  if (!v) v = cJSON_GetObjectItem(params, "ghId");
  if (v && cJSON_IsString(v) && v->valuestring[0]) gh = v->valuestring;
  strncpy(cfg->gh_id, (gh && gh[0]) ? gh : "gh1", sizeof(cfg->gh_id) - 1);

  const char *occ_id_str = NULL;
  v = cJSON_GetObjectItem(root, "occurrenceId");
  if (!v) v = cJSON_GetObjectItem(params, "occurrenceId");
  if (v && cJSON_IsString(v) && v->valuestring[0]) occ_id_str = v->valuestring;
  if (occ_id_str) {
    copy_string(cfg->cycle_id, sizeof(cfg->cycle_id), occ_id_str);
  }

  const char *batch_id = NULL;
  v = cJSON_GetObjectItem(root, "batchId");
  if (!v) v = cJSON_GetObjectItem(root, "runId");
  if (!v) v = cJSON_GetObjectItem(params, "batchId");
  if (!v) v = cJSON_GetObjectItem(params, "runId");
  if (v && cJSON_IsString(v) && v->valuestring[0]) batch_id = v->valuestring;
  if (batch_id && batch_id[0]) {
    strncpy(cfg->batch_id, batch_id, sizeof(cfg->batch_id) - 1);
  } else {
    snprintf(cfg->batch_id, sizeof(cfg->batch_id), "mix-%s-%lld",
             cfg->gh_id, (long long)time(NULL));
  }

  const char *sched_id = NULL;
  v = cJSON_GetObjectItem(root, "scheduleId");
  if (!v) v = cJSON_GetObjectItem(params, "scheduleId");
  if (v && cJSON_IsString(v) && v->valuestring[0]) sched_id = v->valuestring;

  bool is_ppm_mode = false;
  uint32_t target_ppm = 0;
  if (sched_id) {
    copy_string(cfg->schedule_id, sizeof(cfg->schedule_id), sched_id);
    runtime_schedule_t *rs = find_schedule_by_id(sched_id);
    if (rs) {
      copy_string(cfg->complex_id, sizeof(cfg->complex_id), rs->complex_id);
      copy_string(cfg->schedule_name, sizeof(cfg->schedule_name),
                  rs->schedule_name[0] ? rs->schedule_name : rs->schedule_id);
      if (rs->target_fertigation_time[0]) {
        copy_string(cfg->fertigation_time_str, sizeof(cfg->fertigation_time_str),
                    rs->target_fertigation_time);
      } else {
        snprintf(cfg->fertigation_time_str, sizeof(cfg->fertigation_time_str),
                 "%02d:%02d", rs->hour, rs->minute);
      }
      if (rs->raw_water_ml > 0) cfg->raw_water_target_ml = (uint32_t)rs->raw_water_ml;
      if (rs->threshold_percent > 0) cfg->threshold_percent = rs->threshold_percent;
      if (rs->post_mix_duration_sec > 0) cfg->post_mix_duration_sec = rs->post_mix_duration_sec;
      if (rs->dosing_a_ml > 0) cfg->channels[0].target_volume_ml = (uint32_t)rs->dosing_a_ml;
      if (rs->dosing_b_ml > 0) cfg->channels[1].target_volume_ml = (uint32_t)rs->dosing_b_ml;
      is_ppm_mode = rs->is_ppm_mode;
      target_ppm = rs->target_ppm;
    }
  }

  int32_t parsed_water_ml = 0, parsed_da_ml = 0, parsed_db_ml = 0;
  uint8_t parsed_thr = 0;
  uint32_t parsed_pm = 0;
  extract_schedule_recipe_params(root, &parsed_water_ml, &parsed_da_ml,
                                 &parsed_db_ml, &parsed_thr, &parsed_pm);
  extract_schedule_ppm_params(root, &is_ppm_mode, &target_ppm);
  if (parsed_water_ml > 0) cfg->raw_water_target_ml = (uint32_t)parsed_water_ml;
  if (parsed_thr > 0) cfg->threshold_percent = parsed_thr;
  if (parsed_pm > 0) cfg->post_mix_duration_sec = parsed_pm;
  if (parsed_da_ml > 0) cfg->channels[0].target_volume_ml = (uint32_t)parsed_da_ml;
  if (parsed_db_ml > 0) cfg->channels[1].target_volume_ml = (uint32_t)parsed_db_ml;

  cJSON *plan = cJSON_GetObjectItem(root, "executionPlan");
  if (!plan) plan = cJSON_GetObjectItem(params, "executionPlan");
  if (!plan) plan = params;

  cJSON *sname = cJSON_GetObjectItem(plan, "name");
  if (!sname) sname = cJSON_GetObjectItem(root, "name");
  if (!sname) sname = cJSON_GetObjectItem(plan, "recipeName");
  if (sname && cJSON_IsString(sname) && sname->valuestring[0]) {
    copy_string(cfg->schedule_name, sizeof(cfg->schedule_name), sname->valuestring);
  }

  cJSON *ch_arr = cJSON_GetObjectItem(plan, "dosingChannels");
  if (!ch_arr) ch_arr = cJSON_GetObjectItem(root, "dosingChannels");
  if (ch_arr && cJSON_IsArray(ch_arr)) {
    int c_cnt = cJSON_GetArraySize(ch_arr);
    if (c_cnt > 0) {
      cfg->channel_count = (uint32_t)(c_cnt > MAX_MIXING_DOSING_CHANNELS ? MAX_MIXING_DOSING_CHANNELS : c_cnt);
      for (int c = 0; c < (int)cfg->channel_count; c++) {
        cJSON *ch_obj = cJSON_GetArrayItem(ch_arr, c);
        if (ch_obj && cJSON_IsObject(ch_obj)) {
          cJSON *cid = cJSON_GetObjectItem(ch_obj, "componentId");
          cJSON *req = cJSON_GetObjectItem(ch_obj, "requestedMl");
          if (!req) req = cJSON_GetObjectItem(ch_obj, "targetVolumeMl");
          if (cid && cJSON_IsString(cid) && cid->valuestring[0]) {
            strncpy(cfg->channels[c].component_id, cid->valuestring,
                    sizeof(cfg->channels[c].component_id) - 1);
          }
          if (req && cJSON_IsNumber(req) && req->valuedouble >= 0) {
            cfg->channels[c].target_volume_ml = (uint32_t)req->valuedouble;
          }
        }
      }
    }
  }

  cJSON *tst = cJSON_GetObjectItem(plan, "isTest");
  if (!tst) tst = cJSON_GetObjectItem(root, "isTest");
  if (!tst) tst = cJSON_GetObjectItem(params, "isTest");
  if (!tst) tst = cJSON_GetObjectItem(plan, "testMode");
  if (!tst) tst = cJSON_GetObjectItem(root, "testMode");
  if (tst && cJSON_IsTrue(tst)) {
    cfg->is_test = true;
  }

  resolve_gh_mixing_components(cfg->gh_id, plan, cfg);

  if (!apply_ppm_resolution_to_mixing_cfg(cfg, is_ppm_mode, target_ppm,
                                          cfg->schedule_id[0] ? cfg->schedule_id : cfg->batch_id)) {
    cJSON_Delete(root);
    free(cfg);
    return ESP_ERR_INVALID_STATE;
  }

  cJSON_Delete(root);

  s_scheduled_mixing_abort_requested = false;
  s_mixing_running = true;
  BaseType_t ret = xTaskCreatePinnedToCore(
      scheduled_mixing_worker_task, "sched_mix",
      SCHEDULER_MIXING_WORKER_STACK_SIZE, cfg, 5,
      &s_mixing_task_handle, 1);
  if (ret != pdPASS) {
    ESP_LOGE(TAG, "Failed to spawn scheduled mixing worker task from payload");
    free(cfg);
    s_mixing_running = false;
    return ESP_ERR_NO_MEM;
  }

  ESP_LOGI(TAG, "Scheduled mixing worker task spawned for batch %s (GH %s)",
           cfg->batch_id, cfg->gh_id);
  return ESP_OK;
}

bool scheduler_is_batch_ready(const char *gh_id) {
  if (!s_mutex)
    return false;

  bool locked = false;
  if (xSemaphoreGetMutexHolder(s_mutex) != xTaskGetCurrentTaskHandle()) {
    if (xSemaphoreTake(s_mutex, pdMS_TO_TICKS(50)) == pdTRUE) {
      locked = true;
    } else {
      return false;
    }
  }

  bool ready = false;
  for (size_t i = 0; i < s_today_occurrence_count; i++) {
    bool gh_match = (!gh_id || !gh_id[0] || strcasecmp(s_today_occurrences[i].gh_id, gh_id) == 0);
    if (gh_match &&
        s_today_occurrences[i].state == OCC_STATE_READY_TO_SEND &&
        s_today_occurrences[i].batch_id[0] != '\0') {
      ready = true;
      break;
    }
  }

  if (locked) {
    xSemaphoreGive(s_mutex);
  }
  return ready;
}

bool scheduler_has_upcoming_fertigation_within(const char *gh_id, time_t now, uint32_t window_sec) {
  if (!gh_id || !gh_id[0] || !s_mutex || !local_clock_valid(now))
    return false;

  bool locked = false;
  if (xSemaphoreGetMutexHolder(s_mutex) != xTaskGetCurrentTaskHandle()) {
    if (xSemaphoreTake(s_mutex, pdMS_TO_TICKS(50)) == pdTRUE) {
      locked = true;
    } else {
      return false;
    }
  }

  bool upcoming = false;
  for (size_t i = 0; i < s_today_occurrence_count; i++) {
    const today_occurrence_t *occ = &s_today_occurrences[i];
    if (occ->state == OCC_STATE_COMPLETED || occ->state == OCC_STATE_FAILED) {
      continue;
    }
    runtime_schedule_t *rs_occ = find_schedule_by_id(occ->schedule_id);
    if (rs_occ && strcmp(rs_occ->action, "MIXING") == 0) {
      continue;
    }
    if (strcasecmp(occ->gh_id, gh_id) == 0 && occ->scheduled_timestamp > (int64_t)now) {
      if ((occ->scheduled_timestamp - (int64_t)now) < (int64_t)window_sec) {
        upcoming = true;
        break;
      }
    }
  }

  if (locked) {
    xSemaphoreGive(s_mutex);
  }
  return upcoming;
}

bool scheduler_is_fertigation_running(void) {
  return transfer_mgr_is_fertigation_running();
}

esp_err_t scheduler_abort_fertigation(void) {
  if (transfer_mgr_is_fertigation_running()) {
    ESP_LOGI(TAG, "Fertigation distribution abort requested by operator");
    return transfer_mgr_stop_all("ABORTED_BY_OPERATOR");
  }
  return ESP_ERR_INVALID_STATE;
}

esp_err_t scheduler_discard_batch(const char *gh_id, const char *batch_id, const char *occurrence_id, const char *reason) {
  const char *err_code_str = (reason && reason[0]) ? reason : "DISCARDED_BY_OPERATOR";
  ESP_LOGI(TAG, "scheduler_discard_batch requested: gh=%s batch=%s occ=%s reason=%s",
           gh_id ? gh_id : "ALL", batch_id ? batch_id : "ALL", occurrence_id ? occurrence_id : "ALL", err_code_str);

  /* Check if active mixing matches the target */
  bool target_mixing_active = false;
  if (s_mixing_running) {
    if (!gh_id && !batch_id && !occurrence_id) {
      target_mixing_active = true;
    } else {
      if (s_mutex && xSemaphoreTake(s_mutex, pdMS_TO_TICKS(500)) == pdTRUE) {
        if (s_dosing_queue_count > 0) {
          dosing_queue_entry_t *head = &s_dosing_queue[0];
          if ((gh_id && gh_id[0] && strcasecmp(head->gh_id, gh_id) == 0) ||
              (batch_id && batch_id[0] && strcmp(head->batch_id, batch_id) == 0) ||
              (occurrence_id && occurrence_id[0] && strcmp(head->occurrence_id, occurrence_id) == 0)) {
            target_mixing_active = true;
          }
        }
        xSemaphoreGive(s_mutex);
      } else {
        target_mixing_active = true;
      }
    }
  }

  if (target_mixing_active) {
    s_scheduled_mixing_abort_requested = true;
    ESP_LOGI(TAG, "Forcing mixing actuators OFF for discard");
    (void)actuator_hal_request_component("pump_submersible", false, ACTUATOR_SOURCE_MANUAL, "discard_batch");
    (void)actuator_hal_request_component("pump_dosing_a", false, ACTUATOR_SOURCE_MANUAL, "discard_batch");
    (void)actuator_hal_request_component("pump_dosing_b", false, ACTUATOR_SOURCE_MANUAL, "discard_batch");
    (void)actuator_hal_request_component("pump_mixing", false, ACTUATOR_SOURCE_MANUAL, "discard_batch");

    for (int w = 0; w < 20 && s_mixing_running; w++) {
      vTaskDelay(pdMS_TO_TICKS(50));
    }
    s_mixing_running = false;

    (void)actuator_hal_release_component("pump_submersible", ACTUATOR_OWNER_SCHEDULER);
    (void)actuator_hal_release_component("pump_dosing_a", ACTUATOR_OWNER_SCHEDULER);
    (void)actuator_hal_release_component("pump_dosing_b", ACTUATOR_OWNER_SCHEDULER);
    (void)actuator_hal_release_component("pump_mixing", ACTUATOR_OWNER_SCHEDULER);
  }

  /* Clear recovery pool and alarm if target matches or general */
  mixing_pool_t p;
  if (mixing_pool_load(&p) == ESP_OK && p.is_active) {
    bool pool_matches = (!gh_id || !gh_id[0] || strcasecmp(p.gh_id, gh_id) == 0);
    if (batch_id && batch_id[0] && strcmp(p.batch_id, batch_id) != 0) pool_matches = false;
    if (pool_matches) {
      (void)mixing_pool_delete();
      fertigation_mgr_set_recovery_required(false);
      (void)alarm_mgr_resolve("RAW_WATER_EMPTY", NULL);
    }
  }

  char cancelled_gh[32] = {0};
  char cancelled_batch[48] = {0};
  char cancelled_occ[64] = {0};
  if (gh_id && gh_id[0]) copy_string(cancelled_gh, sizeof(cancelled_gh), gh_id);
  if (batch_id && batch_id[0]) copy_string(cancelled_batch, sizeof(cancelled_batch), batch_id);
  if (occurrence_id && occurrence_id[0]) copy_string(cancelled_occ, sizeof(cancelled_occ), occurrence_id);

  if (s_mutex && xSemaphoreTake(s_mutex, pdMS_TO_TICKS(3000)) == pdTRUE) {
    /* 1. Purge matching entries from dosing queue */
    for (size_t k = 0; k < s_dosing_queue_count; ) {
      dosing_queue_entry_t *q = &s_dosing_queue[k];
      bool match = false;
      if (cancelled_occ[0] && strcmp(q->occurrence_id, cancelled_occ) == 0) match = true;
      else if (cancelled_batch[0] && strcmp(q->batch_id, cancelled_batch) == 0) match = true;
      else if (cancelled_gh[0] && strcasecmp(q->gh_id, cancelled_gh) == 0) match = true;
      else if (!cancelled_occ[0] && !cancelled_batch[0] && !cancelled_gh[0]) match = true;

      if (match) {
        if (!cancelled_gh[0]) copy_string(cancelled_gh, sizeof(cancelled_gh), q->gh_id);
        if (!cancelled_batch[0]) copy_string(cancelled_batch, sizeof(cancelled_batch), q->batch_id);
        if (!cancelled_occ[0]) copy_string(cancelled_occ, sizeof(cancelled_occ), q->occurrence_id);

        char cancel_cmd_id[48];
        snprintf(cancel_cmd_id, sizeof(cancel_cmd_id), "cmd-%.30s", q->queue_id);
        (void)command_mgr_cancel(cancel_cmd_id);

        for (size_t m = k + 1; m < s_dosing_queue_count; m++) {
          s_dosing_queue[m - 1] = s_dosing_queue[m];
        }
        s_dosing_queue_count--;
        ESP_LOGI(TAG, "Removed batch %s (occ %s, GH %s) from dosing queue (remaining: %u)",
                 q->batch_id, q->occurrence_id, q->gh_id, (unsigned)s_dosing_queue_count);
      } else {
        k++;
      }
    }

    /* 2. Update matching today occurrences */
    time_t now_ts = time(NULL);
    for (size_t i = 0; i < s_today_occurrence_count; i++) {
      today_occurrence_t *occ = &s_today_occurrences[i];
      bool match = false;
      if (cancelled_occ[0]) {
        /* Specific occurrence requested: ONLY match if occurrence_id matches */
        if (strcmp(occ->occurrence_id, cancelled_occ) == 0) match = true;
      } else if (cancelled_batch[0]) {
        /* Specific batch requested: ONLY match if batch_id matches */
        if (occ->batch_id[0] && strcmp(occ->batch_id, cancelled_batch) == 0) match = true;
      } else if (cancelled_gh[0]) {
        /* Matching by GH alone (no batch or occ specified):
         * ONLY match the active or currently due occurrence for this GH!
         * NEVER match future unstarted occurrences ((int64_t)now_ts < occ->scheduled_timestamp)! */
        if (strcasecmp(occ->gh_id, cancelled_gh) == 0) {
          bool is_active_or_due = (occ->state == OCC_STATE_PREPARING ||
                                   occ->state == OCC_STATE_AWAITING_DECISION ||
                                   occ->state == OCC_STATE_READY_TO_SEND ||
                                   occ->state == OCC_STATE_DISTRIBUTING ||
                                   occ->state == OCC_STATE_WAITING_BATCH ||
                                   (occ->batch_id[0] != '\0' && occ->state != OCC_STATE_COMPLETED) ||
                                   ((int64_t)now_ts >= occ->scheduled_timestamp && occ->state != OCC_STATE_COMPLETED));
          if (is_active_or_due) match = true;
        }
      } else {
        /* Global discard: ONLY match active or currently due occurrences */
        bool is_active_or_due = (occ->state == OCC_STATE_PREPARING ||
                                 occ->state == OCC_STATE_AWAITING_DECISION ||
                                 occ->state == OCC_STATE_READY_TO_SEND ||
                                 occ->state == OCC_STATE_DISTRIBUTING ||
                                 occ->state == OCC_STATE_WAITING_BATCH ||
                                 (occ->batch_id[0] != '\0' && occ->state != OCC_STATE_COMPLETED) ||
                                 ((int64_t)now_ts >= occ->scheduled_timestamp && occ->state != OCC_STATE_COMPLETED));
        if (is_active_or_due) match = true;
      }

      if (match) {
        occ->state = OCC_STATE_FAILED;
        copy_string(occ->error_code, sizeof(occ->error_code), err_code_str);
        runtime_schedule_t *rs = find_schedule_by_id(occ->schedule_id);
        if (rs) {
          rs->marker_state = MARKER_SKIPPED;
          marker_update(rs, MARKER_SKIPPED, occ->scheduled_timestamp, now_ts, err_code_str);
        }
        ESP_LOGI(TAG, "Marked occurrence %s (GH %s) as %s", occ->occurrence_id, occ->gh_id, err_code_str);

        today_occurrence_t *paired = find_paired_fertigation_occurrence(occ);
        if (!paired) paired = find_paired_mixing_occurrence(occ);
        if (paired && paired->state != OCC_STATE_COMPLETED) {
          paired->state = OCC_STATE_FAILED;
          copy_string(paired->error_code, sizeof(paired->error_code), err_code_str);
          runtime_schedule_t *prs = find_schedule_by_id(paired->schedule_id);
          if (prs) {
            prs->marker_state = MARKER_SKIPPED;
            marker_update(prs, MARKER_SKIPPED, paired->scheduled_timestamp, now_ts, err_code_str);
          }
          ESP_LOGI(TAG, "Marked paired occurrence %s (GH %s) as %s", paired->occurrence_id, paired->gh_id, err_code_str);
        }
      }
    }
    xSemaphoreGive(s_mutex);
  }

  (void)event_mgr_log(LOG_LEVEL_INFO, "SCHEDULER",
                      (strcmp(err_code_str, "DISCARDED_BY_OPERATOR") == 0) ? "BATCH_DISCARDED_BY_OPERATOR" : "BATCH_CANCELLED_BY_OPERATOR",
                      err_code_str, cancelled_gh[0] ? cancelled_gh : NULL);
  return ESP_OK;
}

esp_err_t scheduler_cancel_mixing_batch(const char *reason) {
  return scheduler_discard_batch(NULL, NULL, NULL, reason ? reason : "CANCELLED_BY_OPERATOR");
}

esp_err_t scheduler_abort_mixing(void) {
  return scheduler_cancel_mixing_batch("CANCELLED_BY_OPERATOR");
}

esp_err_t scheduler_discard_mixing_batch(void) {
  return scheduler_cancel_mixing_batch("DISCARDED_BY_OPERATOR");
}

esp_err_t scheduler_pause_mixing(void) {
  if (s_mixing_running) {
    s_scheduled_mixing_pause_requested = true;
    ESP_LOGI(TAG, "Mixing protocol pause requested by operator - pausing actuators");
    (void)actuator_hal_request_component("pump_submersible", false, ACTUATOR_SOURCE_MANUAL, "pause_mixing");
    (void)actuator_hal_request_component("pump_dosing_a", false, ACTUATOR_SOURCE_MANUAL, "pause_mixing");
    (void)actuator_hal_request_component("pump_dosing_b", false, ACTUATOR_SOURCE_MANUAL, "pause_mixing");
    (void)actuator_hal_request_component("pump_mixing", false, ACTUATOR_SOURCE_MANUAL, "pause_mixing");
    return ESP_OK;
  }
  return ESP_ERR_INVALID_STATE;
}

static void on_water_transfer_complete(const transfer_slot_status_t *status, bool success) {
  if (!status || !s_mutex) return;
  bool locked = false;
  if (xSemaphoreGetMutexHolder(s_mutex) != xTaskGetCurrentTaskHandle()) {
    if (xSemaphoreTake(s_mutex, pdMS_TO_TICKS(5000)) == pdTRUE) {
      locked = true;
    } else {
      return;
    }
  }

  time_t fin_now = time(NULL);
  for (size_t i = 0; i < s_today_occurrence_count; i++) {
    today_occurrence_t *occ = &s_today_occurrences[i];
    bool match = false;
    if (status->occurrence_id[0]) {
      match = (strcmp(occ->occurrence_id, status->occurrence_id) == 0);
    } else {
      match = (strcasecmp(occ->gh_id, status->gh_id) == 0 &&
               occ->state == OCC_STATE_DISTRIBUTING);
    }
    if (match) {
      runtime_schedule_t *rs = find_schedule_by_id(occ->schedule_id);
      occ->actual_water_ml = (int32_t)status->delivered_volume_ml;
      occ->actual_duration_sec = status->elapsed_sec;
      occ->volume_measured = status->volume_measured;
      occ->completed_timestamp = (int64_t)fin_now;
      if (success) {
        occ->state = OCC_STATE_COMPLETED;
        occ->error_code[0] = '\0';
        occ->affected_component_id[0] = '\0';
        if (rs) {
          rs->marker_state = MARKER_COMPLETE;
          rs->last_fertigation_timestamp = occ->scheduled_timestamp;
          marker_update(rs, MARKER_COMPLETE, occ->scheduled_timestamp,
                        fin_now, status->batch_id);
        }
        today_occurrence_t *paired_mix = find_paired_mixing_occurrence(occ);
        if (paired_mix && paired_mix->state != OCC_STATE_COMPLETED) {
          paired_mix->state = OCC_STATE_COMPLETED;
          paired_mix->error_code[0] = '\0';
          runtime_schedule_t *mrs = find_schedule_by_id(paired_mix->schedule_id);
          if (mrs) {
            mrs->marker_state = MARKER_COMPLETE;
            mrs->last_mixing_timestamp = paired_mix->scheduled_timestamp;
            marker_update(mrs, MARKER_COMPLETE, paired_mix->scheduled_timestamp,
                          fin_now, status->batch_id);
          }
        }
        ESP_LOGI(TAG,
                 "Occurrence %s advanced to COMPLETED (water transfer protocol finished)",
                 occ->occurrence_id);
      } else {
        occ->state = OCC_STATE_FAILED;
        copy_string(occ->error_code, sizeof(occ->error_code),
                    status->error_code[0] ? status->error_code : "TRANSFER_FAILED");
        copy_string(occ->affected_component_id, sizeof(occ->affected_component_id),
                    status->affected_component_id);
        if (rs) {
          rs->marker_state = MARKER_SKIPPED;
          rs->last_fertigation_timestamp = occ->scheduled_timestamp;
          marker_update(rs, MARKER_SKIPPED, occ->scheduled_timestamp,
                        fin_now, occ->error_code);
        }
        ESP_LOGW(TAG,
                 "Occurrence %s set to FAILED by water transfer protocol (reason: %s)",
                 occ->occurrence_id, occ->error_code);
      }
      break;
    }
  }

  if (locked) {
    xSemaphoreGive(s_mutex);
  }
}

esp_err_t scheduler_start_fertigation_worker(const char *gh_id, const char *occurrence_id) {
  const char *target_gh = (gh_id && gh_id[0]) ? gh_id : "gh1";
  if (transfer_mgr_is_gh_running(target_gh)) {
    ESP_LOGW(TAG, "Cannot start water transfer protocol for GH '%s': transfer already running", target_gh);
    return ESP_ERR_INVALID_STATE;
  }
  if (s_mixing_running && strcasecmp(s_active_mixing_cfg.gh_id, target_gh) == 0) {
    ESP_LOGW(TAG, "Cannot start water transfer protocol for GH '%s': mixing is still running", target_gh);
    return ESP_ERR_INVALID_STATE;
  }

  transfer_protocol_request_t req;
  memset(&req, 0, sizeof(req));
  copy_string(req.gh_id, sizeof(req.gh_id), target_gh);
  if (occurrence_id && occurrence_id[0]) {
    copy_string(req.occurrence_id, sizeof(req.occurrence_id), occurrence_id);
  }
  snprintf(req.batch_id, sizeof(req.batch_id), "fert-%s-%lld",
           req.gh_id, (long long)time(NULL));
  req.target_volume_ml = 0;
  req.max_duration_sec = 600;
  req.is_manual_bypass = false;
  (void)transfer_mgr_resolve_gh_components(req.gh_id, NULL, &req);

  /* Populate target volume and batchId from ready delivery slot if present */
  delivery_slot_t slot_local;
  if (fertigation_mgr_get_slot_for_gh(target_gh, &slot_local)) {
    if (slot_local.batch_id[0]) {
      copy_string(req.batch_id, sizeof(req.batch_id), slot_local.batch_id);
    }
    if (slot_local.delivery_target_ml > 0) {
      req.target_volume_ml = (uint32_t)slot_local.delivery_target_ml;
    }
    if (slot_local.schedule_name[0]) {
      copy_string(req.schedule_name, sizeof(req.schedule_name), slot_local.schedule_name);
    }
  }

  bool locked = false;
  if (s_mutex && xSemaphoreGetMutexHolder(s_mutex) != xTaskGetCurrentTaskHandle()) {
    if (xSemaphoreTake(s_mutex, pdMS_TO_TICKS(2000)) == pdTRUE) {
      locked = true;
    }
  }

  today_occurrence_t *matched_occ = NULL;
  for (size_t i = 0; i < s_today_occurrence_count; i++) {
    today_occurrence_t *cand = &s_today_occurrences[i];
    bool match = false;
    if (occurrence_id && occurrence_id[0]) {
      match = (strcmp(cand->occurrence_id, occurrence_id) == 0);
    } else {
      runtime_schedule_t *rc = find_schedule_by_id(cand->schedule_id);
      if (rc && strcmp(rc->action, "MIXING") == 0) {
        continue;
      }
      match = (strcasecmp(cand->gh_id, target_gh) == 0 &&
               (cand->state == OCC_STATE_READY_TO_SEND ||
                cand->state == OCC_STATE_WAITING_BATCH ||
                cand->state == OCC_STATE_PREPARING ||
                cand->state == OCC_STATE_PENDING));
    }
    if (match) {
      runtime_schedule_t *rc = find_schedule_by_id(cand->schedule_id);
      if (rc && strcmp(rc->action, "MIXING") == 0) {
        today_occurrence_t *paired_f = find_paired_fertigation_occurrence(cand);
        if (paired_f) {
          cand = paired_f;
        }
      }
      matched_occ = cand;
      break;
    }
  }

  if (matched_occ) {
    copy_string(req.occurrence_id, sizeof(req.occurrence_id), matched_occ->occurrence_id);
    copy_string(req.schedule_id, sizeof(req.schedule_id), matched_occ->schedule_id);
    req.occ_time = matched_occ->scheduled_timestamp;
    if (matched_occ->batch_id[0]) {
      copy_string(req.batch_id, sizeof(req.batch_id), matched_occ->batch_id);
    }
    if (matched_occ->target_water_ml > 0) {
      req.target_volume_ml = (uint32_t)matched_occ->target_water_ml;
    }
    runtime_schedule_t *rs = find_schedule_by_id(matched_occ->schedule_id);
    if (rs) {
      copy_string(req.complex_id, sizeof(req.complex_id), rs->complex_id);
      copy_string(req.schedule_name, sizeof(req.schedule_name),
                  rs->schedule_name[0] ? rs->schedule_name : rs->schedule_id);
      if (rs->raw_water_ml > 0 && req.target_volume_ml == 0) {
        req.target_volume_ml = (uint32_t)rs->raw_water_ml;
      }
      if (rs->duration_sec > 0) {
        req.max_duration_sec = (uint32_t)rs->duration_sec;
      }
      if (rs->fertigation_payload_json[0]) {
        (void)transfer_mgr_resolve_gh_components(req.gh_id, rs->fertigation_payload_json, &req);
        cJSON *root = cJSON_Parse(rs->fertigation_payload_json);
        if (root) {
          cJSON *plan = cJSON_GetObjectItem(root, "executionPlan");
          if (!plan) plan = cJSON_GetObjectItem(root, "parameters");
          if (!plan) plan = root;
          cJSON *sname = cJSON_GetObjectItem(plan, "name");
          if (!sname) sname = cJSON_GetObjectItem(root, "name");
          if (sname && cJSON_IsString(sname) && sname->valuestring[0]) {
            copy_string(req.schedule_name, sizeof(req.schedule_name), sname->valuestring);
          }
          int32_t pw = 0;
          extract_schedule_recipe_params(root, &pw, NULL, NULL, NULL, NULL);
          if (pw > 0) {
            req.target_volume_ml = (uint32_t)pw;
          }
          cJSON *del = cJSON_GetObjectItem(plan, "delivery");
          if (del && cJSON_IsObject(del)) {
            cJSON *dur = cJSON_GetObjectItem(del, "durationSec");
            if (dur && cJSON_IsNumber(dur) && dur->valuedouble > 0) {
              req.max_duration_sec = (uint32_t)dur->valuedouble;
            }
          }
          cJSON_Delete(root);
        }
      }
    }
  }

  if (locked) {
    xSemaphoreGive(s_mutex);
  }

  /* Execute Water Transfer Protocol: validates prechecks AND activates actuators BEFORE returning ESP_OK */
  char err_buf[48] = {0};
  esp_err_t start_err = protocol_water_transfer_start(&req, err_buf, sizeof(err_buf));

  bool post_locked = false;
  if (s_mutex && xSemaphoreGetMutexHolder(s_mutex) != xTaskGetCurrentTaskHandle()) {
    if (xSemaphoreTake(s_mutex, pdMS_TO_TICKS(2000)) == pdTRUE) {
      post_locked = true;
    }
  }

  for (size_t i = 0; i < s_today_occurrence_count; i++) {
    today_occurrence_t *occ = &s_today_occurrences[i];
    if ((req.occurrence_id[0] && strcmp(occ->occurrence_id, req.occurrence_id) == 0) ||
        (!req.occurrence_id[0] && strcasecmp(occ->gh_id, req.gh_id) == 0 &&
         occ->state == OCC_STATE_READY_TO_SEND)) {
      runtime_schedule_t *rs = find_schedule_by_id(occ->schedule_id);
      if (start_err == ESP_OK) {
        /* Guard against fast completion race where on_water_transfer_complete already finalized occ */
        if (occ->state != OCC_STATE_COMPLETED && occ->state != OCC_STATE_FAILED) {
          occ->state = OCC_STATE_DISTRIBUTING;
          occ->error_code[0] = '\0';
          occ->affected_component_id[0] = '\0';
          if (rs) {
            rs->marker_state = MARKER_RUNNING;
            rs->last_fertigation_timestamp = occ->scheduled_timestamp;
            marker_update(rs, MARKER_RUNNING, occ->scheduled_timestamp,
                          time(NULL), req.batch_id);
          }
        }
      } else {
        transfer_slot_status_t st;
        memset(&st, 0, sizeof(st));
        (void)transfer_mgr_get_gh_status(req.gh_id, &st);
        occ->state = OCC_STATE_FAILED;
        copy_string(occ->error_code, sizeof(occ->error_code),
                    st.error_code[0] ? st.error_code
                                     : (err_buf[0] ? err_buf : "TRANSFER_PRECHECK_FAILED"));
        copy_string(occ->affected_component_id, sizeof(occ->affected_component_id),
                    st.affected_component_id);
        if (rs) {
          rs->marker_state = MARKER_SKIPPED;
          rs->last_fertigation_timestamp = occ->scheduled_timestamp;
          marker_update(rs, MARKER_SKIPPED, occ->scheduled_timestamp,
                        time(NULL), occ->error_code);
        }
      }
      break;
    }
  }

  if (post_locked) {
    xSemaphoreGive(s_mutex);
  }

  return start_err;
}

esp_err_t scheduler_start_fertigation_worker_bypass(const char *gh_id, uint32_t duration_sec) {
  return transfer_mgr_start_fertigation_bypass(gh_id, duration_sec);
}

esp_err_t scheduler_reconcile_mixing_schedule(time_t now) {
  if (!local_clock_valid(now))
    return ESP_ERR_INVALID_STATE;
  if (actuator_hal_is_emergency_stopped() || !safety_monitor_allows_commands())
    return ESP_OK;

  struct tm tm_now;
  localtime_r(&now, &tm_now);
  int current_dow = tm_now.tm_wday;

  if (!s_mutex || xSemaphoreTake(s_mutex, pdMS_TO_TICKS(100)) != pdTRUE)
    return ESP_OK;

  /* Enforce Latest-Only Missed Schedule Recovery policy before evaluating triggers */
  enforce_latest_missed_schedule_policy(now);

  for (size_t i = 0; i < s_runtime_count; ++i) {
    runtime_schedule_t *rs = &s_runtime[i];
    if (!rs->valid)
      continue;
    bool is_fert = (strcmp(rs->action, "FERTIGATION") == 0);
    bool is_mix = (strcmp(rs->action, "MIXING") == 0);
    if (!is_fert && !is_mix)
      continue;

    if (rs->type == SCHED_TYPE_DAILY || rs->type == SCHED_TYPE_INTERVAL) {
      if (rs->days_of_week && !(rs->days_of_week & (1 << current_dow)))
        continue;

      struct tm occ_tm = tm_now;
      occ_tm.tm_hour = rs->hour;
      occ_tm.tm_min = rs->minute;
      occ_tm.tm_sec = 0;
      int64_t occ_time = (int64_t)mktime(&occ_tm);

      int lead_sec = is_mix ? 0 : ((int)rs->mixing_lead_time_min * 60);
      int mix_start_sec = (rs->hour * 3600 + rs->minute * 60) - lead_sec;
      if (mix_start_sec < 0)
        mix_start_sec += 86400;
      int64_t mix_start_timestamp = occ_time - lead_sec;
      const char *target_gh = rs->gh_id[0] ? rs->gh_id : "gh1";
      int64_t cutoff = scheduler_get_fertigation_execution_cutoff(target_gh, occ_time);

      if (fertigation_mgr_is_recovery_required()) {
        continue;
      }
      if ((int64_t)now >= cutoff) {
        continue;
      }

      /* If this FERTIGATION schedule has a dedicated paired MIXING schedule,
       * the MIXING schedule handles mixing; this FERTIGATION schedule only triggers water transfer. */
      bool has_paired_mix = is_fert && has_paired_mixing_schedule_for_cycle(rs, occ_time);

      /* 1. MIXING TRIGGER: Evaluated only for MIXING schedules or standalone FERTIGATION schedules
       *    NOTE: Never use `continue` here so Section 2 (FERTIGATION TRIGGER) is always reached! */
      bool should_eval_mix = (is_mix || (is_fert && !has_paired_mix));
      if (should_eval_mix && !s_mixing_running && !transfer_mgr_is_gh_running(target_gh) &&
          (int64_t)now >= mix_start_timestamp && (int64_t)now < cutoff) {
        if (rs->last_mixing_timestamp != occ_time) {
          bool skip_mix = false;
          int m_idx = find_marker(rs->compiled_id);
          if (m_idx >= 0 && (s_markers[m_idx].state == MARKER_COMPLETE ||
                             s_markers[m_idx].state == MARKER_SKIPPED ||
                             s_markers[m_idx].state == MARKER_MISSED) &&
              s_markers[m_idx].last_occurrence_timestamp == occ_time) {
            rs->last_mixing_timestamp = occ_time;
            skip_mix = true;
          }

          if (!skip_mix) {
            for (size_t k = 0; k < s_today_occurrence_count; k++) {
              today_occurrence_t *ok = &s_today_occurrences[k];
              if (strcasecmp(ok->gh_id, target_gh) != 0)
                continue;
              if (strcmp(ok->schedule_id, rs->schedule_id) == 0 &&
                  ok->scheduled_timestamp == occ_time &&
                  (ok->state == OCC_STATE_COMPLETED ||
                   ok->state == OCC_STATE_FAILED ||
                   ok->state == OCC_STATE_AWAITING_DECISION ||
                   ok->state == OCC_STATE_PREPARING ||
                   ok->state == OCC_STATE_READY_TO_SEND ||
                   ok->state == OCC_STATE_DISTRIBUTING)) {
                rs->last_mixing_timestamp = occ_time;
                skip_mix = true;
                break;
              }
              if ((ok->state == OCC_STATE_READY_TO_SEND ||
                   ok->state == OCC_STATE_DISTRIBUTING) &&
                  ok->batch_id[0] != '\0') {
                rs->last_mixing_timestamp = occ_time;
                skip_mix = true;
                break;
              }
            }
          }

          if (!skip_mix && fertigation_mgr_is_batch_ready(target_gh, NULL)) {
            rs->last_mixing_timestamp = occ_time;
            skip_mix = true;
          }

          mixing_protocol_config_t *cfg = NULL;
          if (!skip_mix) {
            rs->last_mixing_timestamp = occ_time;
            cfg = calloc(1, sizeof(mixing_protocol_config_t));
          }
          if (cfg) {
            cfg->raw_water_target_ml = rs->raw_water_ml > 0 ? (uint32_t)rs->raw_water_ml : 0;
            cfg->threshold_percent = rs->threshold_percent > 0 ? rs->threshold_percent : 20;
            cfg->post_mix_duration_sec = rs->post_mix_duration_sec > 0 ? rs->post_mix_duration_sec : 60;
            cfg->channel_count = 2;
            strncpy(cfg->channels[0].component_id, "pump_dosing_a",
                    sizeof(cfg->channels[0].component_id) - 1);
            cfg->channels[0].target_volume_ml = rs->dosing_a_ml > 0 ? (uint32_t)rs->dosing_a_ml : 0;
            strncpy(cfg->channels[1].component_id, "pump_dosing_b",
                    sizeof(cfg->channels[1].component_id) - 1);
            cfg->channels[1].target_volume_ml = rs->dosing_b_ml > 0 ? (uint32_t)rs->dosing_b_ml : 0;

            strncpy(cfg->raw_water_component_id, "pump_submersible",
                    sizeof(cfg->raw_water_component_id) - 1);
            strncpy(cfg->raw_flow_sensor_id, "sensor_flow_raw",
                    sizeof(cfg->raw_flow_sensor_id) - 1);
            strncpy(cfg->mixing_pump_id, "pump_mixing",
                    sizeof(cfg->mixing_pump_id) - 1);

            snprintf(cfg->batch_id, sizeof(cfg->batch_id), "mix-%s-%lld",
                     rs->gh_id[0] ? rs->gh_id : "gh1", (long long)occ_time);
            snprintf(cfg->cycle_id, sizeof(cfg->cycle_id), "occ-%s-%lld",
                     rs->schedule_id, (long long)occ_time);
            copy_string(cfg->schedule_id, sizeof(cfg->schedule_id), rs->schedule_id);
            strncpy(cfg->gh_id, rs->gh_id[0] ? rs->gh_id : "gh1",
                    sizeof(cfg->gh_id) - 1);
            strncpy(cfg->complex_id, rs->complex_id,
                    sizeof(cfg->complex_id) - 1);
            copy_string(cfg->schedule_name, sizeof(cfg->schedule_name),
                        rs->schedule_name[0] ? rs->schedule_name : rs->schedule_id);
            if (rs->target_fertigation_time[0]) {
              copy_string(cfg->fertigation_time_str, sizeof(cfg->fertigation_time_str),
                          rs->target_fertigation_time);
            } else {
              snprintf(cfg->fertigation_time_str, sizeof(cfg->fertigation_time_str),
                       "%02d:%02d", rs->hour, rs->minute);
            }
            cfg->abort_check = scheduled_mixing_abort_check;
            cfg->pause_check = scheduled_mixing_pause_check;

            bool sched_is_ppm_mode = rs->is_ppm_mode;
            uint32_t sched_target_ppm = rs->target_ppm;
            if (rs->fertigation_payload_json[0]) {
              cJSON *root = cJSON_Parse(rs->fertigation_payload_json);
              if (root) {
                int32_t pw = 0, pda = 0, pdb = 0;
                uint8_t pthr = 0;
                uint32_t ppm = 0;
                extract_schedule_recipe_params(root, &pw, &pda, &pdb, &pthr, &ppm);
                extract_schedule_ppm_params(root, &sched_is_ppm_mode, &sched_target_ppm);
                if (pw > 0) cfg->raw_water_target_ml = (uint32_t)pw;
                if (pthr > 0) cfg->threshold_percent = pthr;
                if (ppm > 0) cfg->post_mix_duration_sec = ppm;
                if (pda > 0) cfg->channels[0].target_volume_ml = (uint32_t)pda;
                if (pdb > 0) cfg->channels[1].target_volume_ml = (uint32_t)pdb;

                cJSON *plan = cJSON_GetObjectItem(root, "executionPlan");
                if (!plan)
                  plan = cJSON_GetObjectItem(root, "parameters");
                if (!plan)
                  plan = root;

                cJSON *sname = cJSON_GetObjectItem(plan, "name");
                if (!sname) sname = cJSON_GetObjectItem(root, "name");
                if (!sname) sname = cJSON_GetObjectItem(plan, "recipeName");
                if (sname && cJSON_IsString(sname) && sname->valuestring[0]) {
                  copy_string(cfg->schedule_name, sizeof(cfg->schedule_name), sname->valuestring);
                }

                cJSON *ch_arr = cJSON_GetObjectItem(plan, "dosingChannels");
                if (!ch_arr)
                  ch_arr = cJSON_GetObjectItem(root, "dosingChannels");
                if (ch_arr && cJSON_IsArray(ch_arr)) {
                  int c_cnt = cJSON_GetArraySize(ch_arr);
                  if (c_cnt > 0) {
                    cfg->channel_count =
                        (uint32_t)(c_cnt > MAX_MIXING_DOSING_CHANNELS
                                       ? MAX_MIXING_DOSING_CHANNELS
                                       : c_cnt);
                    for (int c = 0; c < (int)cfg->channel_count; c++) {
                      cJSON *ch_obj = cJSON_GetArrayItem(ch_arr, c);
                      if (ch_obj && cJSON_IsObject(ch_obj)) {
                        cJSON *cid = cJSON_GetObjectItem(ch_obj, "componentId");
                        cJSON *req = cJSON_GetObjectItem(ch_obj, "requestedMl");
                        if (!req)
                          req = cJSON_GetObjectItem(ch_obj, "targetVolumeMl");
                        if (cid && cJSON_IsString(cid) && cid->valuestring[0]) {
                          strncpy(cfg->channels[c].component_id,
                                  cid->valuestring,
                                  sizeof(cfg->channels[c].component_id) - 1);
                        }
                        if (req && cJSON_IsNumber(req) &&
                            req->valuedouble >= 0) {
                          cfg->channels[c].target_volume_ml =
                              (uint32_t)req->valuedouble;
                        }
                      }
                    }
                  }
                }
                resolve_gh_mixing_components(cfg->gh_id, plan, cfg);
                cJSON_Delete(root);
              }
            } else {
              resolve_gh_mixing_components(cfg->gh_id, NULL, cfg);
            }

            if (!apply_ppm_resolution_to_mixing_cfg(cfg, sched_is_ppm_mode,
                                                    sched_target_ppm, rs->schedule_id)) {
              rs->last_mixing_timestamp = occ_time;
              free(cfg);
              continue;
            }

            s_scheduled_mixing_abort_requested = false;
            s_mixing_running = true;
            BaseType_t ret = xTaskCreatePinnedToCore(
                scheduled_mixing_worker_task, "sched_mix",
                SCHEDULER_MIXING_WORKER_STACK_SIZE, cfg, 5,
                &s_mixing_task_handle, 1);
            if (ret != pdPASS) {
              ESP_LOGE(TAG, "Failed to spawn scheduled mixing worker task");
              free(cfg);
              s_mixing_running = false;
            } else {
              ESP_LOGI(TAG,
                       "Scheduled mixing worker task spawned for '%s' (mix "
                       "time %02d:%02d, fert time %02d:%02d)",
                       rs->schedule_id, mix_start_sec / 3600,
                       (mix_start_sec % 3600) / 60, rs->hour, rs->minute);
            }
          }
        }
      }

      /* 2. FERTIGATION TRIGGER: Executable up to 30 min before next schedule (or end of day) */
      if (is_fert && !transfer_mgr_is_gh_running(target_gh) && !s_mixing_running &&
          (int64_t)now >= occ_time && (int64_t)now <= cutoff) {
        if (rs->last_fertigation_timestamp != occ_time) {
          int m_idx = find_marker(rs->compiled_id);
          if (m_idx >= 0 && (s_markers[m_idx].state == MARKER_COMPLETE ||
                             s_markers[m_idx].state == MARKER_SKIPPED ||
                             s_markers[m_idx].state == MARKER_MISSED) &&
              s_markers[m_idx].last_occurrence_timestamp == occ_time) {
            rs->last_fertigation_timestamp = occ_time;
            continue;
          }
          bool occ_done = false;
          bool batch_ready = false;
          char match_occ_id[64] = {0};
          for (size_t k = 0; k < s_today_occurrence_count; k++) {
            today_occurrence_t *ok = &s_today_occurrences[k];
            if (strcasecmp(ok->gh_id, target_gh) != 0)
              continue;
            runtime_schedule_t *rk = find_schedule_by_id(ok->schedule_id);
            if (rk && strcmp(rk->action, "MIXING") == 0)
              continue;

            if (ok->scheduled_timestamp == occ_time) {
              if (ok->state == OCC_STATE_COMPLETED ||
                  ok->state == OCC_STATE_FAILED ||
                  ok->state == OCC_STATE_AWAITING_DECISION) {
                occ_done = true;
                break;
              }
              if ((ok->state == OCC_STATE_READY_TO_SEND && ok->batch_id[0] != '\0') ||
                  fertigation_mgr_is_batch_ready(target_gh, ok->occurrence_id)) {
                batch_ready = true;
                copy_string(match_occ_id, sizeof(match_occ_id), ok->occurrence_id);
                break;
              }
            }
          }
          if (occ_done) {
            rs->last_fertigation_timestamp = occ_time;
            continue;
          }
          bool is_late = ((int64_t)now > occ_time + 300);
          bool too_close = is_late && scheduler_has_upcoming_fertigation_within(target_gh, now, 1800);
          if (batch_ready && !too_close) {
            rs->last_fertigation_timestamp = occ_time;
            ESP_LOGI(TAG, "Triggering Water Transfer Protocol for GH %s (batch ready, offset %llds within execution window)",
                     target_gh, (long long)((int64_t)now - occ_time));
            (void)scheduler_start_fertigation_worker(target_gh, match_occ_id[0] ? match_occ_id : NULL);
          } else if (too_close) {
            ESP_LOGW(TAG, "Fertigation for GH %s held: late by %llds and another scheduled fertigation is within 30 minutes (anti-overwatering)", target_gh, (long long)((int64_t)now - occ_time));
          }
        }
      }
    }
  }

  xSemaphoreGive(s_mutex);
  return ESP_OK;
}

static void lazy_start_task(void *pvParameters) {
  (void)pvParameters;
  ESP_LOGI(TAG, "lazy_start: deferred power-loss recovery check starting...");
  time_t now;
  time(&now);

  int retries = 0;
  while (!local_clock_valid(now) && retries < 20) {
    vTaskDelay(pdMS_TO_TICKS(500));
    time(&now);
    retries++;
  }

  if (!local_clock_valid(now)) {
    ESP_LOGW(
        TAG,
        "lazy_start: Clock not valid yet; skipping deferred reconciliation");
    s_lazy_start_done = true;
    vTaskDelete(NULL);
    return;
  }

  /* 1. Reconcile Fan / Blower and Lighting schedules */
  (void)scheduler_reconcile_fan_schedule(now);
  (void)scheduler_reconcile_lighting_schedule(now);

  /* 2. Ensure safety sensor readings are polled and fresh before restoring well
   * pump */
  (void)sensor_hal_poll();

  /* 3. Reconcile Well Pump schedules */
  (void)well_pump_reconcile_schedule(now);

  s_lazy_start_done = true;
  ESP_LOGI(
      TAG,
      "lazy_start: Power-loss schedule reconciliation complete (one-shot).");
  fflush(stdout);
  vTaskDelay(pdMS_TO_TICKS(50));

  vTaskDelete(NULL);
}

esp_err_t scheduler_schedule_lazy_start(void) {
  if (s_lazy_start_done)
    return ESP_OK;
  BaseType_t ret = xTaskCreatePinnedToCore(lazy_start_task, "lazy_start", 7168,
                                           NULL, 3, NULL, 1);
  return (ret == pdPASS) ? ESP_OK : ESP_ERR_NO_MEM;
}

bool scheduler_is_lazy_start_done(void) { return s_lazy_start_done; }

bool scheduler_get_well_pump_next_schedule(time_t now, char *out_next_time,
                                           size_t len) {
  if (!s_mutex || !local_clock_valid(now) || !out_next_time || len == 0)
    return false;
  if (xSemaphoreTake(s_mutex, portMAX_DELAY) != pdTRUE)
    return false;

  struct tm tm_now;
  localtime_r(&now, &tm_now);
  int current_sec_of_day =
      tm_now.tm_hour * 3600 + tm_now.tm_min * 60 + tm_now.tm_sec;
  int current_dow = tm_now.tm_wday;

  int min_diff = 86400 * 7;
  int next_hour = -1, next_min = -1;

  for (size_t i = 0; i < s_runtime_count; ++i) {
    runtime_schedule_t *rs = &s_runtime[i];
    if (!rs->valid)
      continue;
    if (strcmp(rs->action, "WATER_PUMP") != 0 &&
        !(rs->component_count > 0 &&
          strcmp(rs->component_ids[0], "pump_well") == 0)) {
      continue;
    }
    if (rs->type == SCHED_TYPE_DAILY) {
      int sched_start_sec = rs->hour * 3600 + rs->minute * 60;
      if ((rs->days_of_week & (1 << current_dow)) &&
          sched_start_sec > current_sec_of_day) {
        int diff = sched_start_sec - current_sec_of_day;
        if (diff < min_diff) {
          min_diff = diff;
          next_hour = rs->hour;
          next_min = rs->minute;
        }
      } else {
        for (int day_offset = 1; day_offset <= 7; day_offset++) {
          int dow = (current_dow + day_offset) % 7;
          if (rs->days_of_week & (1 << dow)) {
            int diff =
                day_offset * 86400 + (sched_start_sec - current_sec_of_day);
            if (diff < min_diff) {
              min_diff = diff;
              next_hour = rs->hour;
              next_min = rs->minute;
            }
            break;
          }
        }
      }
    } else if (rs->type == SCHED_TYPE_INTERVAL) {
      int sched_start_sec = rs->hour * 3600 + rs->minute * 60;
      int window_end = 86400;
      if (rs->has_end_time) {
        int calculated_end = rs->end_hour * 3600 + rs->end_minute * 60;
        if (calculated_end == 0) {
          window_end = 86400;
        } else {
          window_end = calculated_end;
        }
      }
      int interval_sec = (rs->interval_min > 0 ? rs->interval_min : 60) * 60;

      bool found_today = false;
      if (rs->days_of_week & (1 << current_dow)) {
        if (sched_start_sec > current_sec_of_day) {
          int diff = sched_start_sec - current_sec_of_day;
          if (diff < min_diff) {
            min_diff = diff;
            next_hour = rs->hour;
            next_min = rs->minute;
          }
          found_today = true;
        } else if (current_sec_of_day < window_end) {
          int elapsed = current_sec_of_day - sched_start_sec;
          int cycle_offset = elapsed % interval_sec;
          int next_run_sec = current_sec_of_day + (interval_sec - cycle_offset);
          if (next_run_sec < window_end) {
            int diff = next_run_sec - current_sec_of_day;
            if (diff < min_diff) {
              min_diff = diff;
              next_hour = (next_run_sec / 3600) % 24;
              next_min = (next_run_sec % 3600) / 60;
            }
            found_today = true;
          }
        }
      }
      if (!found_today) {
        for (int day_offset = 1; day_offset <= 7; day_offset++) {
          int dow = (current_dow + day_offset) % 7;
          if (rs->days_of_week & (1 << dow)) {
            int diff =
                day_offset * 86400 + (sched_start_sec - current_sec_of_day);
            if (diff < min_diff) {
              min_diff = diff;
              next_hour = rs->hour;
              next_min = rs->minute;
            }
            break;
          }
        }
      }
    }
  }

  xSemaphoreGive(s_mutex);
  if (next_hour >= 0) {
    snprintf(out_next_time, len, "%02d:%02d", next_hour, next_min);
    return true;
  }
  return false;
}
