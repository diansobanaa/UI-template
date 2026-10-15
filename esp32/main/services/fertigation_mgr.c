#include "services/fertigation_mgr.h"
#include "services/protocol_mixing.h"
#include "config/pin_config.h"
#include "driver/gpio.h"
#include "esp_log.h"
#include "esp_task_wdt.h"
#include "esp_timer.h"
#include "freertos/FreeRTOS.h"
#include "freertos/semphr.h"
#include "freertos/task.h"
#include "hal/actuator_hal.h"
#include "hal/hardware_registry.h"
#include "hal/microsd_hal.h"
#include "hal/sensor_hal.h"
#include "services/calibration_mgr.h"
#include "services/command_mgr.h"
#include "services/event_mgr.h"
#include "services/safety_monitor.h"
#include "storage/storage_mgr.h"
#include <math.h>
#include <nvs.h>
#include "nvs_flash.h"
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <strings.h>
#include <time.h>
#include <unistd.h>
#include "esp_rom_crc.h"
#include "esp_attr.h"


static const char *TAG = "FERT_MGR";
static fertigation_state_t s_state = FERT_STATE_IDLE;
static fertigation_batch_config_t s_batch;
static bool s_resume_from_pool = false;
static delivery_slot_t s_delivery_slots[FERT_MAX_DELIVERY_SLOTS] = {0};

/* P2.2: delivery-slot durability.
 * s_delivery_slots[] adalah RAM murni — reboot saat READY_TO_SEND /
 * DISTRIBUTING membuat identitas batch hilang. Record kecil ini ditulis ke
 * namespace NVS terpisah ("agrotech_dlv", TIDAK ikut dihapus oleh
 * reclaim_recovery_nvs() patch 13) setiap slot masuk state aktif, dan
 * dihapus saat slot terminal/di-acknowledge. Saat boot, record yang
 * tersisa berarti delivery terinterupsi: pompa tetap OFF, GH diblokir
 * sampai operator acknowledge. */

static SemaphoreHandle_t s_mutex = NULL;

/* Phase 1: Dedicated Mixing Worker Task to prevent Delivery Monitor starvation */
static TaskHandle_t s_mixing_worker_handle = NULL;
static volatile bool s_mixing_worker_running = false;
static volatile bool s_mixing_worker_done = false;
static mixing_result_t s_mixing_worker_result;
static mixing_protocol_config_t s_mixing_worker_cfg;
static volatile bool s_mixing_abort_requested = false;
static volatile bool s_mixing_pause_requested = false;

/* BUILD-FIX: Multi-GH preparation slot infrastructure (Task 7 design).
 * FERT_MAX_PREPARATION_SLOTS, preparation_slot_t, and s_prep_slots were
 * referenced by code added in Task 7 (multi-GH parallel preparation) but
 * the type/array declarations were never added — causing "undeclared
 * identifier" compile errors.
 *
 * Design (per MIXING_FERTIGATION_OPERATIONAL_MODEL.md §10):
 *   - Up to 4 GHs can run preparation
 * (PRECHECK→FILLING→DOSING→FINAL_MIXING→MIX_READY) in parallel
 *   - Only DOSING phase is serialized via s_dosing_mutex (central dosing pumps
 * are shared)
 *   - FILLING / FINAL_MIXING / MIX_READY / DELIVERY run parallel per-GH
 *   - Each slot has its own state, batch config, phase timestamps, dosing
 * channel tracking
 *
 * NOTE: The current task loop (line ~1317) still uses global s_batch/s_state
 * for the active preparation. The slot array is used by persist_run (for
 * per-slot last_terminal) and restore_recovery (for multi-slot NVS recovery).
 * Full parallel preparation implementation (iterating slots in the task loop)
 * is deferred — the TODO comment at line ~2210 documents this. The declarations
 * below enable compilation and provide the data structures for incremental
 * parallelization.
 */
#define FERT_MAX_PREPARATION_SLOTS 4

typedef struct {
  bool occupied;
  fertigation_state_t state;
  fertigation_batch_config_t batch;
  int64_t run_start_ms;
  int64_t run_end_ms;
  int64_t phase_ts[10];
  uint32_t state_start_ms;
  uint32_t raw_start_ml;
  uint32_t delivery_start_ml;
  uint32_t dosing_start_ms[FERT_MAX_DOSING_CHANNELS];
  uint32_t dosing_runtime_observed_ms[FERT_MAX_DOSING_CHANNELS];
  bool raw_water_filling_done;
} preparation_slot_t;

static EXT_RAM_BSS_ATTR preparation_slot_t s_prep_slots[FERT_MAX_PREPARATION_SLOTS];
static int64_t s_run_start_ms = 0, s_run_end_ms = 0;
static int64_t s_phase_ts[10] = {0};
static uint32_t s_state_start_ms = 0;
static uint32_t s_raw_start_ml = 0, s_delivery_start_ml = 0;
static uint32_t s_dosing_runtime_observed_ms[FERT_MAX_DOSING_CHANNELS] = {0};
// ITEM-2: Per-slot last_terminal for independent GH fault tracking.
// Previously a single global s_last_terminal meant: if GH-01 faulted and GH-02
// completed, calling get_last_terminal() would return whichever happened last —
// making per-GH fault detection in scheduler.c process_dosing_queue unreliable.
// Now each preparation slot has its own last_terminal, indexed by slot.
static fertigation_last_terminal_t
    s_last_terminal_per_slot[FERT_MAX_PREPARATION_SLOTS] = {0};
// ITEM-2: Legacy single s_last_terminal retained for backward-compat callers
// (fertigation_mgr_get_last_terminal without slot param). It mirrors the most
// recent terminal across all slots. New callers should use _for_slot variant.
static fertigation_last_terminal_t s_last_terminal = {0};
static char s_last_rejection_code[32] = {0};
static char s_last_rejection_component[32] = {0};
static uint32_t s_today_run_count = 0;
static uint32_t s_today_delivered_ml = 0;
static int s_today_fert_day = -1;
#define FERT_RECOVERY_NS "agrotech_fert"
#define FERT_RECOVERY_KEY "recovery_run"
// ITEM-3: Multi-slot NVS recovery keys. Each slot gets its own NVS key
// recovery_run_0..3 so reboot doesn't mix state across GHs.
#define FERT_RECOVERY_KEY_FMT "recovery_run_%d"

#define FERT_CHECKPOINT_VERSION 1
#define FERT_CHECKPOINT_FILE "/sdcard/fert_checkpoint.bin"
#define FERT_CHECKPOINT_FALLBACK_FILE "/spiffs/fert_checkpoint.bin"

// Output masks for commanded hardware status (records prior commanded state ONLY, never used to turn pumps ON at boot)
#define HW_MASK_RAW_WATER   (1 << 0)
#define HW_MASK_MIXING      (1 << 1)
#define HW_MASK_DOSING_A    (1 << 2)
#define HW_MASK_DOSING_B    (1 << 3)
#define HW_MASK_DELIVERY    (1 << 4)

typedef struct __attribute__((packed)) {
  uint16_t version;               // FERT_CHECKPOINT_VERSION
  uint32_t sequence;              // Monotonic increment
  int64_t timestamp_ms;           // Monotonic / wallclock
  char batch_id[40];
  char complex_id[40];
  char gh_id[40];
  char recipe_id[40];
  uint8_t process_type;           // 0 = DOSING_PREP, 1 = FERT_DELIVERY
  uint8_t state;                  // fertigation_state_t
  int32_t target_water_ml;
  uint32_t actual_water_ml;
  uint8_t channel_count;
  uint32_t target_dosing_ms[FERT_MAX_DOSING_CHANNELS];
  uint32_t observed_dosing_ms[FERT_MAX_DOSING_CHANNELS];
  uint32_t mixing_duration_sec;
  uint32_t mixing_elapsed_sec;
  uint16_t hardware_outputs_mask; // Last commanded outputs bitmask
  uint32_t crc32;                 // Data integrity
} fert_checkpoint_t;

static uint32_t s_checkpoint_seq = 0;
static uint32_t s_last_checkpoint_ms = 0;
static fertigation_state_t s_last_checkpoint_state = FERT_STATE_IDLE;
static uint16_t s_last_commanded_outputs_mask = 0;

static void cp(char *d, size_t n, const char *s) {
  if (!d || !n)
    return;
  d[0] = 0;
  if (s) {
    strncpy(d, s, n - 1);
    d[n - 1] = 0;
  }
}
static const char *state_name(fertigation_state_t s) {
  switch (s) {
  case FERT_STATE_IDLE:
    return "IDLE";
  case FERT_STATE_RECOVERY_HOLD:
    return "RECOVERY_HOLD";
  case FERT_STATE_PRECHECK:
    return "PRECHECK";
  case FERT_STATE_MIXING:
    return "MIXING";
  case FERT_STATE_COMPLETE:
    return "COMPLETE";
  case FERT_STATE_INTERRUPTED:
    return "INTERRUPTED";
  case FERT_STATE_FAULTED:
    return "FAULTED";
  case FERT_STATE_ABORTED:
    return "ABORTED";
  default:
    return "UNKNOWN";
  }
}
static int phase_index(fertigation_state_t s) {
  switch (s) {
  case FERT_STATE_PRECHECK:
    return 0;
  case FERT_STATE_MIXING:
    return 1;
  case FERT_STATE_COMPLETE:
    return 2;
  default:
    return -1;
  }
}
static bool active_run_state(fertigation_state_t s) {
  return s == FERT_STATE_PRECHECK || s == FERT_STATE_MIXING;
}
static bool op_component(const char *id) {
  return id && id[0] && hardware_registry_is_operational(id);
}
static uint32_t now_ms(void) {
  return (uint32_t)(esp_timer_get_time() / 1000ULL);
}
static int64_t wallclock_ms(void) {
  time_t t = time(NULL);
  return t > 0 ? (int64_t)t * 1000LL : 0;
}

#define FERT_DELIVERY_NS "agrotech_dlv"
#define FERT_DELIVERY_KEY "delivery_slot"
static char s_delivery_interrupted_gh[40] = {0};

static void persist_delivery_slot(const delivery_slot_t *slot) {
  if (!slot || !slot->occupied) return;
  nvs_handle_t h;
  if (nvs_open(FERT_DELIVERY_NS, NVS_READWRITE, &h) != ESP_OK) return;
  cJSON *o = cJSON_CreateObject();
  if (o) {
    cJSON_AddStringToObject(o, "batch_id", slot->batch_id);
    cJSON_AddStringToObject(o, "run_id", slot->run_id);
    cJSON_AddStringToObject(o, "gh_id", slot->gh_id);
    cJSON_AddStringToObject(o, "occurrence_id", slot->occurrence_id);
    cJSON_AddStringToObject(o, "state",
        slot->state == DELIVERY_SLOT_DISTRIBUTING ? "DISTRIBUTING" : "READY_TO_SEND");
    cJSON_AddNumberToObject(o, "delivery_start_ml", (double)slot->delivery_start_ml);
    cJSON_AddNumberToObject(o, "timestamp_ms", (double)wallclock_ms());
    char *js = cJSON_PrintUnformatted(o);
    if (js) {
      nvs_set_str(h, FERT_DELIVERY_KEY, js);
      nvs_commit(h);
      cJSON_free(js);
    }
    cJSON_Delete(o);
  }
  nvs_close(h);
}

static void clear_delivery_slot_record(void) {
  nvs_handle_t h;
  if (nvs_open(FERT_DELIVERY_NS, NVS_READWRITE, &h) != ESP_OK) return;
  nvs_erase_key(h, FERT_DELIVERY_KEY);
  nvs_commit(h);
  nvs_close(h);
}

/* Sinkronkan record NVS dengan state slot: tulis saat aktif, hapus saat terminal. */
static void delivery_slot_note_state(const delivery_slot_t *slot) {
  if (!slot || !slot->occupied) return;
  if (slot->state == DELIVERY_SLOT_READY_TO_SEND ||
      slot->state == DELIVERY_SLOT_DISTRIBUTING)
    persist_delivery_slot(slot);
  else
    clear_delivery_slot_record();
}

static void restore_delivery_slot(void) {
  nvs_handle_t h;
  if (nvs_open(FERT_DELIVERY_NS, NVS_READONLY, &h) != ESP_OK) return;
  size_t len = 0;
  if (nvs_get_str(h, FERT_DELIVERY_KEY, NULL, &len) != ESP_OK || len < 2 || len > 2048) {
    nvs_close(h);
    return;
  }
  char *buf = calloc(1, len);
  bool ok = buf && nvs_get_str(h, FERT_DELIVERY_KEY, buf, &len) == ESP_OK;
  nvs_close(h);
  if (!ok) {
    free(buf);
    return;
  }
  cJSON *o = cJSON_Parse(buf);
  free(buf);
  if (!o) return;
  const char *gh = cJSON_GetStringValue(cJSON_GetObjectItem(o, "gh_id"));
  const char *st = cJSON_GetStringValue(cJSON_GetObjectItem(o, "state"));
  const char *bid = cJSON_GetStringValue(cJSON_GetObjectItem(o, "batch_id"));
  if (gh && gh[0] && st &&
      (strcmp(st, "READY_TO_SEND") == 0 || strcmp(st, "DISTRIBUTING") == 0)) {
    /* Jangan auto-resume: pompa tetap OFF (dijamin actuator_hal_init),
     * GH diblokir sampai operator acknowledge. */
    cp(s_delivery_interrupted_gh, sizeof(s_delivery_interrupted_gh), gh);
    (void)event_mgr_log_command(LOG_LEVEL_WARNING, "DELIVERY_INTERRUPTED_BY_REBOOT",
        "Delivery was interrupted by reboot; pump remains OFF. Operator must acknowledge before new batches for this greenhouse.",
        bid ? bid : "", "", gh, NULL, NULL, 0);
    ESP_LOGW(TAG, "Delivery interrupted by reboot for GH %s (was %s); blocking new batches until acknowledged.",
             gh, st);
  }
  cJSON_Delete(o);
}

static esp_err_t stop_component(const char *id) {
  if (!id || !id[0])
    return ESP_OK;
  actuator_hal_stop_component(id, ACTUATOR_OWNER_FERTIGATION);
  return ESP_OK;
}
static void slot_stop_all_actuators(delivery_slot_t *slot) {
  if (!slot) return;
  if (slot->delivery_pump_id[0]) {
    stop_component(slot->delivery_pump_id);
    actuator_hal_release_component(slot->delivery_pump_id,
                                   ACTUATOR_OWNER_FERTIGATION);
  }
  if (slot->mixing_pump_id[0]) {
    stop_component(slot->mixing_pump_id);
    actuator_hal_release_component(slot->mixing_pump_id,
                                   ACTUATOR_OWNER_FERTIGATION);
  }
  slot->agitation_active = false;
}

static void stop_all(void) {
  stop_component(s_batch.raw_water_component_id);
  stop_component(s_batch.mixing_pump_id);
  for (uint32_t i = 0;
       i < s_batch.channel_count && i < FERT_MAX_DOSING_CHANNELS; i++)
    stop_component(s_batch.channels[i].component_id);
  stop_component(s_batch.delivery_pump_id);
  for (uint32_t i = 0; i < s_batch.routing_valve_count; i++) {
    if (s_batch.routing_valve_ids[i][0]) {
      actuator_hal_request_component(s_batch.routing_valve_ids[i], false,
                                     ACTUATOR_SOURCE_FERTIGATION,
                                     "fertigation_route_close");
      actuator_hal_release_component(s_batch.routing_valve_ids[i],
                                     ACTUATOR_OWNER_FERTIGATION);
    }
  }
  for (size_t s = 0; s < FERT_MAX_DELIVERY_SLOTS; s++) {
    if (s_delivery_slots[s].occupied) {
      slot_stop_all_actuators(&s_delivery_slots[s]);
    }
  }
}
// RC-3: Helper untuk append string yang di-escape sesuai JSON ke buffer.
// Mengembalikan offset baru setelah append, atau -1 jika buffer tidak cukup.
// Escape sequence sama dengan cJSON: \", \\, \b, \f, \n, \r, \t, dan \uXXXX
// untuk kontrol lainnya.
static int fert_json_escape(char *buf, int buf_size, int offset,
                            const char *s) {
  if (!s)
    return offset;
  if (offset < 0)
    return -1;
  if (offset + 1 >= buf_size)
    return -1;
  buf[offset++] = '"';
  for (const unsigned char *p = (const unsigned char *)s; *p; ++p) {
    if (offset + 2 >= buf_size)
      return -1;
    switch (*p) {
    case '"':
      buf[offset++] = '\\';
      buf[offset++] = '"';
      break;
    case '\\':
      buf[offset++] = '\\';
      buf[offset++] = '\\';
      break;
    case '\b':
      buf[offset++] = '\\';
      buf[offset++] = 'b';
      break;
    case '\f':
      buf[offset++] = '\\';
      buf[offset++] = 'f';
      break;
    case '\n':
      buf[offset++] = '\\';
      buf[offset++] = 'n';
      break;
    case '\r':
      buf[offset++] = '\\';
      buf[offset++] = 'r';
      break;
    case '\t':
      buf[offset++] = '\\';
      buf[offset++] = 't';
      break;
    default:
      if (*p < 0x20) {
        if (offset + 6 >= buf_size)
          return -1;
        int w = snprintf(buf + offset, buf_size - offset, "\\u%04x", *p);
        if (w < 0 || (size_t)w >= (size_t)(buf_size - offset))
          return -1;
        offset += w;
      } else {
        buf[offset++] = (char)*p;
      }
      break;
    }
  }
  if (offset + 1 >= buf_size)
    return -1;
  buf[offset++] = '"';
  return offset;
}

static void persist_run(const char *final_fault, const char *affected_comp) {
  const char *resolved_comp = affected_comp;
  if (!resolved_comp || !resolved_comp[0]) {
    if (final_fault && strstr(final_fault, "RAW_WATER")) {
      resolved_comp = s_batch.raw_water_component_id[0] ? s_batch.raw_water_component_id : "pump_submersible";
    } else if (final_fault && strstr(final_fault, "DOSING")) {
      resolved_comp = (s_batch.channel_count > 0 && s_batch.channels[0].component_id[0]) ? s_batch.channels[0].component_id : "pump_dosing_a";
    } else if (final_fault && (strstr(final_fault, "SAFETY") || strstr(final_fault, "EMERGENCY"))) {
      resolved_comp = "e_stop";
    } else if (s_batch.mixing_pump_id[0]) {
      resolved_comp = s_batch.mixing_pump_id;
    } else {
      resolved_comp = s_batch.delivery_pump_id;
    }
  }

  const char *event_code =
      final_fault ? "BATCH_FAILED" : "FERTIGATION_RUN_COMPLETED";
  event_level_t event_level = final_fault ? LOG_LEVEL_ERROR : LOG_LEVEL_INFO;
  const char *event_message =
      final_fault ? final_fault : "Fertigation batch completed.";
  (void)event_mgr_log_command(event_level, event_code, event_message,
                              s_batch.run_id, s_batch.complex_id, s_batch.gh_id,
                              resolved_comp, NULL,
                              s_batch.configuration_version);

  // ITEM-2: Per-slot last_terminal — find slot index matching this run_id.
  // This allows scheduler.c process_dosing_queue to query fault per-GH
  // independently.
  int slot_idx = -1;
  if (s_batch.run_id[0]) {
    for (int i = 0; i < FERT_MAX_PREPARATION_SLOTS; i++) {
      if (s_prep_slots[i].occupied &&
          strcmp(s_prep_slots[i].batch.run_id, s_batch.run_id) == 0) {
        slot_idx = i;
        break;
      }
    }
  }
  // Fallback: if no matching slot found (e.g., run started before slot refactor
  // or already freed), use slot 0 as the default terminal slot.
  if (slot_idx < 0)
    slot_idx = 0;

  // Write to per-slot last_terminal
  fertigation_last_terminal_t *slot_term = &s_last_terminal_per_slot[slot_idx];
  slot_term->state = s_state;
  cp(slot_term->run_id, sizeof(slot_term->run_id), s_batch.run_id);
  cp(slot_term->fault, sizeof(slot_term->fault),
     final_fault ? final_fault : "");
  cp(slot_term->component_id, sizeof(slot_term->component_id),
     resolved_comp ? resolved_comp : "");
  slot_term->completed_at_ms = wallclock_ms();

  // ITEM-2: Also update legacy global s_last_terminal for backward-compat
  // callers. It mirrors the most recent terminal across all slots.
  s_last_terminal = *slot_term;

  (void)command_mgr_notify_fertigation_status(
      final_fault ? CMD_STATUS_FAILED : CMD_STATUS_COMPLETED,
      final_fault ? final_fault : "COMPLETED", event_message);

  // RC-3: Pre-compute semua nilai yang dibutuhkan untuk JSON output. Logic
  // identik dengan versi cJSON sebelumnya, hanya urutan disesuaikan agar bisa
  // di-emit dalam satu pass snprintf tanpa ReplaceItemInObject.
  uint32_t actual_raw = 0, actual_del = 0;
  bool raw_measured = sensor_hal_get_component_accumulated_ml(
                          s_batch.raw_flow_sensor_id, &actual_raw) == ESP_OK;
  bool delivery_measured =
      strcasecmp(s_batch.delivery_mode, "DURATION") == 0 ||
      sensor_hal_get_component_accumulated_ml(s_batch.delivery_flow_sensor_id,
                                              &actual_del) == ESP_OK;
  if (actual_raw >= s_raw_start_ml)
    actual_raw -= s_raw_start_ml;
  else
    actual_raw = 0;
  if (actual_del >= s_delivery_start_ml)
    actual_del -= s_delivery_start_ml;
  else
    actual_del = 0;

  time_t now_t = time(NULL);
  struct tm ti_now;
  localtime_r(&now_t, &ti_now);
  if (ti_now.tm_yday != s_today_fert_day) {
    s_today_fert_day = ti_now.tm_yday;
    s_today_run_count = 0;
    s_today_delivered_ml = 0;
  }
  if (!final_fault) {
    s_today_run_count++;
    s_today_delivered_ml += actual_del;
  }

  sensor_component_sample_t delivery_flow_sample = {0};
  if (s_batch.delivery_flow_sensor_id[0] &&
      sensor_hal_get_component_sample(s_batch.delivery_flow_sensor_id,
                                      &delivery_flow_sample) == ESP_OK &&
      delivery_flow_sample.has_value &&
      delivery_flow_sample.state == SENSOR_STATE_VALID) {
    /* flow sample valid */
  } else {
    delivery_flow_sample.has_value = false;
  }
  sensor_component_sample_t pressure_sample = {0};
  if (s_batch.pressure_sensor_id[0] &&
      sensor_hal_get_component_sample(s_batch.pressure_sensor_id,
                                      &pressure_sample) == ESP_OK &&
      pressure_sample.has_value &&
      pressure_sample.state == SENSOR_STATE_VALID) {
    /* pressure sample valid */
  } else {
    pressure_sample.has_value = false;
  }

  const char *mixing_status = "NOT_STARTED";
  const char *delivery_status = "NOT_STARTED";
  if (s_state == FERT_STATE_COMPLETE) {
    mixing_status = "COMPLETED";
    delivery_status = "COMPLETED";
  } else if (s_phase_ts[4] > 0) {
    mixing_status = "COMPLETED";
    delivery_status = final_fault ? "FAILED" : "COMPLETED";
  } else if (final_fault) {
    mixing_status = "FAILED";
    delivery_status = "NOT_STARTED";
  } else if (s_phase_ts[1] > 0) {
    mixing_status = "IN_PROGRESS";
  }

  // RC-3: Build JSON via direct snprintf ke stack buffer (4096 bytes) untuk
  // menghindari 30+ cJSON heap allocations + cJSON_PrintUnformatted per state
  // transition (dipanggil 17x di 200ms task loop -> 30+ KB heap churn/s saat
  // dosing aktif). Format %1.15g dipakai untuk semua number agar byte-identical
  // dengan output cJSON (cJSON juga pakai %1.15g). execution_plan_json dan
  // recipe_snapshot_json sudah pre-serialized via cJSON_PrintUnformatted, jadi
  // di-embed langsung tanpa re-parse (byte-identical dengan output cJSON path).
  //
  // Jika buffer 4096 tidak cukup (rare case: execution_plan sangat besar),
  // fall back ke cJSON tree path di label json_fallback.
  {
    char json_buf[4096];
    int n = 0;
    int w = 0;
    bool ok = true;
    double mixed_volume = (double)actual_raw;

// Macro helpers untuk append dengan overflow check. Setiap call meng-update
// n (offset) dan set ok=false jika buffer overflow, lalu goto json_fallback.
#define FJ_PRINTF(...)                                                         \
  do {                                                                         \
    w = snprintf(json_buf + n, sizeof(json_buf) - n, __VA_ARGS__);             \
    if (w < 0 || (size_t)w >= sizeof(json_buf) - n) {                          \
      ok = false;                                                              \
      goto json_fallback;                                                      \
    }                                                                          \
    n += w;                                                                    \
  } while (0)
#define FJ_STR(s)                                                              \
  do {                                                                         \
    n = fert_json_escape(json_buf, (int)sizeof(json_buf), n, (s));             \
    if (n < 0) {                                                               \
      ok = false;                                                              \
      goto json_fallback;                                                      \
    }                                                                          \
  } while (0)

    FJ_PRINTF("{");
    FJ_PRINTF("\"runId\":");
    FJ_STR(s_batch.run_id);
    FJ_PRINTF(",\"complexId\":");
    FJ_STR(s_batch.complex_id);
    FJ_PRINTF(",\"ghId\":");
    FJ_STR(s_batch.gh_id);
    FJ_PRINTF(",\"triggerType\":");
    FJ_STR(s_batch.trigger_type);
    if (s_batch.schedule_id[0]) {
      FJ_PRINTF(",\"scheduleId\":");
      FJ_STR(s_batch.schedule_id);
    }
    FJ_PRINTF(",\"recipeId\":");
    FJ_STR(s_batch.recipe_id);
    FJ_PRINTF(",\"recipeVersion\":%1.15g", (double)s_batch.recipe_version);
    FJ_PRINTF(",\"configurationVersion\":%1.15g",
              (double)s_batch.configuration_version);
    FJ_PRINTF(",\"configurationHash\":");
    FJ_STR(s_batch.configuration_hash);
    FJ_PRINTF(",\"targetWaterMl\":%1.15g", (double)s_batch.target_water_ml);
    // actualWaterMl: di cJSON path nilai awalnya placeholder lalu
    // di-ReplaceItem dengan actual_raw. Di sini langsung emit actual_raw (nilai
    // final).
    FJ_PRINTF(",\"actualWaterMl\":%1.15g", (double)actual_raw);
    FJ_PRINTF(",\"actualWaterMeasurementSource\":\"%s\"",
              raw_measured ? "CONFIGURED_FLOW_SENSOR" : "UNAVAILABLE");
    FJ_PRINTF(",\"actualWaterMeasurementQuality\":\"%s\"",
              raw_measured ? "MEASURED" : "UNAVAILABLE");
    FJ_PRINTF(",\"deliveryTargetMl\":%1.15g",
              (double)s_batch.delivery_target_ml);
    FJ_PRINTF(",\"actualDeliveredMl\":%1.15g", (double)actual_del);

    // dosingChannels array
    FJ_PRINTF(",\"dosingChannels\":[");
    for (uint32_t i = 0;
         i < s_batch.channel_count && i < FERT_MAX_DOSING_CHANNELS; i++) {
      if (i > 0)
        FJ_PRINTF(",");
      double runtime_sec = (double)s_dosing_runtime_observed_ms[i] / 1000.0;
      double dosed_ml = runtime_sec * (double)s_batch.channels[i].rate_ml_sec;
      mixed_volume += dosed_ml;
      FJ_PRINTF("{");
      FJ_PRINTF("\"componentId\":");
      FJ_STR(s_batch.channels[i].component_id);
      FJ_PRINTF(",\"requestedMl\":%1.15g",
                (double)s_batch.channels[i].requested_ml);
      FJ_PRINTF(",\"actualRuntimeMs\":%1.15g",
                (double)s_dosing_runtime_observed_ms[i]);
      FJ_PRINTF(",\"actualRuntimeSec\":%1.15g", runtime_sec);
      FJ_PRINTF(",\"actualDosedMl\":%1.15g", dosed_ml);
      FJ_PRINTF(",\"actualDosedMeasurementSource\":\"CALIBRATION_RATE_X_"
                "OBSERVED_RUNTIME\"");
      FJ_PRINTF(",\"actualDosedMeasurementQuality\":\"CALCULATED\"");
      FJ_PRINTF(",\"rateMlPerSec\":%1.15g",
                (double)s_batch.channels[i].rate_ml_sec);
      FJ_PRINTF(",\"calibrationVersion\":%1.15g",
                (double)s_batch.channels[i].calibration_version);
      FJ_PRINTF(",\"calibrationId\":");
      FJ_STR(s_batch.channels[i].calibration_id);
      FJ_PRINTF("}");
    }
    FJ_PRINTF("]");

    FJ_PRINTF(",\"actualMixedVolumeMl\":%1.15g", mixed_volume);
    FJ_PRINTF(",\"mixedVolumeMeasurementSource\":"
              "\"CALCULATED_FROM_MEASURED_WATER_AND_CALIBRATED_DOSING\"");
    FJ_PRINTF(",\"mixedVolumeMeasurementQuality\":\"CALCULATED\"");

    // sensorCalibrationReferences object
    FJ_PRINTF(",\"sensorCalibrationReferences\":{");
    FJ_PRINTF("\"rawFlow\":{");
    FJ_PRINTF("\"sensorId\":");
    FJ_STR(s_batch.raw_flow_sensor_id);
    FJ_PRINTF(",\"calibrationId\":");
    FJ_STR(s_batch.raw_flow_calibration_id);
    FJ_PRINTF(",\"version\":%1.15g",
              (double)s_batch.raw_flow_calibration_version);
    FJ_PRINTF("}");
    if (s_batch.delivery_flow_sensor_id[0]) {
      FJ_PRINTF(",\"deliveryFlow\":{");
      FJ_PRINTF("\"sensorId\":");
      FJ_STR(s_batch.delivery_flow_sensor_id);
      FJ_PRINTF(",\"calibrationId\":");
      FJ_STR(s_batch.delivery_flow_calibration_id);
      FJ_PRINTF(",\"version\":%1.15g",
                (double)s_batch.delivery_flow_calibration_version);
      FJ_PRINTF("}");
    }
    FJ_PRINTF("}");

    bool delivered_verified =
        strcasecmp(s_batch.delivery_mode, "DURATION") != 0 &&
        delivery_measured && actual_del >= (uint32_t)s_batch.delivery_target_ml;
    FJ_PRINTF(",\"deliveredVolumeVerified\":%s",
              delivered_verified ? "true" : "false");
    FJ_PRINTF(
        ",\"deliveredVolumeMeasurementSource\":\"%s\"",
        strcasecmp(s_batch.delivery_mode, "DURATION") == 0
            ? "DURATION_TIMER"
            : (delivery_measured ? "CONFIGURED_FLOW_SENSOR" : "UNAVAILABLE"));
    FJ_PRINTF(",\"deliveredVolumeMeasurementQuality\":\"%s\"",
              strcasecmp(s_batch.delivery_mode, "DURATION") == 0
                  ? "DERIVED"
                  : (delivery_measured ? "MEASURED" : "UNAVAILABLE"));

    if (delivery_flow_sample.has_value &&
        delivery_flow_sample.state == SENSOR_STATE_VALID) {
      FJ_PRINTF(",\"actualFlowLpm\":%1.15g",
                (double)delivery_flow_sample.value);
      FJ_PRINTF(",\"actualFlowMeasurementQuality\":\"MEASURED\"");
    } else {
      FJ_PRINTF(",\"actualFlowLpm\":null");
      FJ_PRINTF(",\"actualFlowMeasurementQuality\":\"UNAVAILABLE\"");
    }
    if (pressure_sample.has_value &&
        pressure_sample.state == SENSOR_STATE_VALID) {
      FJ_PRINTF(",\"actualPressureKpa\":%1.15g", (double)pressure_sample.value);
      FJ_PRINTF(",\"actualPressureMeasurementQuality\":\"MEASURED\"");
    } else {
      FJ_PRINTF(",\"actualPressureKpa\":null");
      FJ_PRINTF(",\"actualPressureMeasurementQuality\":\"UNAVAILABLE\"");
    }

    FJ_PRINTF(",\"mixingDurationSec\":%1.15g",
              (double)s_batch.mixing_duration_sec);
    FJ_PRINTF(",\"deliveryMode\":");
    FJ_STR(s_batch.delivery_mode);
    FJ_PRINTF(",\"targetFlowLpm\":%1.15g", (double)s_batch.target_flow_lpm);
    FJ_PRINTF(",\"targetPressureKpa\":%1.15g",
              (double)s_batch.target_pressure_kpa);

    // executionPlan: embed pre-serialized JSON directly. cJSON path mem-parse
    // lalu re-print; karena string asli di-serialize via
    // cJSON_PrintUnformatted, output embed adalah byte-identical dengan cJSON
    // path.
    if (s_batch.execution_plan_json[0]) {
      FJ_PRINTF(",\"executionPlan\":%s", s_batch.execution_plan_json);
    }

    FJ_PRINTF(",\"startTimestampMs\":%1.15g", (double)s_run_start_ms);
    FJ_PRINTF(",\"endTimestampMs\":%1.15g", (double)s_run_end_ms);
    FJ_PRINTF(",\"monotonicStartMs\":%1.15g", (double)s_run_start_ms);
    FJ_PRINTF(",\"monotonicEndMs\":%1.15g", (double)s_run_end_ms);
    FJ_PRINTF(",\"finalStatus\":");
    FJ_STR(state_name(s_state));
    FJ_PRINTF(",\"operator\":");
    FJ_STR(s_batch.operator_id);
    FJ_PRINTF(",\"source\":");
    FJ_STR(s_batch.source);
    if (final_fault) {
      FJ_PRINTF(",\"fault\":");
      FJ_STR(final_fault);
    } else {
      FJ_PRINTF(",\"fault\":null");
    }

    // phaseTimestamps object — hanya emit entry yang s_phase_ts[i] > 0
    FJ_PRINTF(",\"phaseTimestamps\":{");
    {
      static const char *const ph_names[] = {
          "PRECHECK",  "FILLING",  "DOSING",  "FINAL_MIXING",
          "MIX_READY", "DELIVERY", "COMPLETE"};
      bool first_ph = true;
      for (int i = 0; i < 7; i++) {
        if (s_phase_ts[i] > 0) {
          if (!first_ph)
            FJ_PRINTF(",");
          first_ph = false;
          FJ_PRINTF("\"%s\":%1.15g", ph_names[i], (double)s_phase_ts[i]);
        }
      }
    }
    FJ_PRINTF("}");

    // recipeSnapshot: embed pre-serialized JSON directly.
    if (s_batch.recipe_snapshot_json[0]) {
      FJ_PRINTF(",\"recipeSnapshot\":%s", s_batch.recipe_snapshot_json);
    }

    FJ_PRINTF(",\"mixing\":{\"status\":");
    FJ_STR(mixing_status);
    FJ_PRINTF("}");
    FJ_PRINTF(",\"delivery\":{\"status\":");
    FJ_STR(delivery_status);
    FJ_PRINTF("}");
    FJ_PRINTF(",\"phase\":");
    FJ_STR(state_name(s_state));

    FJ_PRINTF("}");

#undef FJ_PRINTF
#undef FJ_STR

    if (ok && n > 0 && n < (int)sizeof(json_buf)) {
      json_buf[n] = '\0';
      storage_mgr_append_fertigation_run(json_buf);
      return;
    }
  }

json_fallback:
  // RC-3: Fallback ke cJSON tree path jika snprintf buffer (4096) tidak cukup.
  // Ini rare case (execution_plan atau recipe_snapshot sangat besar). Path ini
  // mempertahankan behavior identik dengan implementasi sebelum fix RC-3.
  {
    cJSON *r = cJSON_CreateObject();
    if (!r)
      return;
    cJSON_AddStringToObject(r, "runId", s_batch.run_id);
    cJSON_AddStringToObject(r, "complexId", s_batch.complex_id);
    cJSON_AddStringToObject(r, "ghId", s_batch.gh_id);
    cJSON_AddStringToObject(r, "triggerType", s_batch.trigger_type);
    if (s_batch.schedule_id[0])
      cJSON_AddStringToObject(r, "scheduleId", s_batch.schedule_id);
    cJSON_AddStringToObject(r, "recipeId", s_batch.recipe_id);
    cJSON_AddNumberToObject(r, "recipeVersion", s_batch.recipe_version);
    cJSON_AddNumberToObject(r, "configurationVersion",
                            s_batch.configuration_version);
    cJSON_AddStringToObject(r, "configurationHash", s_batch.configuration_hash);
    cJSON_AddNumberToObject(r, "targetWaterMl", s_batch.target_water_ml);
    cJSON_AddNumberToObject(r, "actualWaterMl", (double)actual_raw);
    cJSON_AddStringToObject(r, "actualWaterMeasurementSource",
                            raw_measured ? "CONFIGURED_FLOW_SENSOR"
                                         : "UNAVAILABLE");
    cJSON_AddStringToObject(r, "actualWaterMeasurementQuality",
                            raw_measured ? "MEASURED" : "UNAVAILABLE");
    cJSON_AddNumberToObject(r, "deliveryTargetMl", s_batch.delivery_target_ml);
    cJSON_AddNumberToObject(r, "actualDeliveredMl", actual_del);
    cJSON *channels = cJSON_AddArrayToObject(r, "dosingChannels");
    for (uint32_t i = 0;
         i < s_batch.channel_count && i < FERT_MAX_DOSING_CHANNELS; i++) {
      cJSON *x = cJSON_CreateObject();
      cJSON_AddStringToObject(x, "componentId",
                              s_batch.channels[i].component_id);
      cJSON_AddNumberToObject(x, "requestedMl",
                              s_batch.channels[i].requested_ml);
      cJSON_AddNumberToObject(x, "actualRuntimeMs",
                              s_dosing_runtime_observed_ms[i]);
      cJSON_AddNumberToObject(x, "actualRuntimeSec",
                              s_dosing_runtime_observed_ms[i] / 1000.0);
      cJSON_AddNumberToObject(x, "actualDosedMl",
                              (s_dosing_runtime_observed_ms[i] / 1000.0) *
                                  s_batch.channels[i].rate_ml_sec);
      cJSON_AddStringToObject(x, "actualDosedMeasurementSource",
                              "CALIBRATION_RATE_X_OBSERVED_RUNTIME");
      cJSON_AddStringToObject(x, "actualDosedMeasurementQuality", "CALCULATED");
      cJSON_AddNumberToObject(x, "rateMlPerSec",
                              s_batch.channels[i].rate_ml_sec);
      cJSON_AddNumberToObject(x, "calibrationVersion",
                              s_batch.channels[i].calibration_version);
      cJSON_AddStringToObject(x, "calibrationId",
                              s_batch.channels[i].calibration_id);
      cJSON_AddItemToArray(channels, x);
    }
    double mixed_volume = (double)actual_raw;
    for (uint32_t i = 0;
         i < s_batch.channel_count && i < FERT_MAX_DOSING_CHANNELS; i++)
      mixed_volume += ((double)s_dosing_runtime_observed_ms[i] / 1000.0) *
                      (double)s_batch.channels[i].rate_ml_sec;
    cJSON_AddNumberToObject(r, "actualMixedVolumeMl", mixed_volume);
    cJSON_AddStringToObject(
        r, "mixedVolumeMeasurementSource",
        "CALCULATED_FROM_MEASURED_WATER_AND_CALIBRATED_DOSING");
    cJSON_AddStringToObject(r, "mixedVolumeMeasurementQuality", "CALCULATED");
    cJSON *sensor_cals =
        cJSON_AddObjectToObject(r, "sensorCalibrationReferences");
    cJSON *raw_cal = cJSON_CreateObject();
    cJSON_AddStringToObject(raw_cal, "sensorId", s_batch.raw_flow_sensor_id);
    cJSON_AddStringToObject(raw_cal, "calibrationId",
                            s_batch.raw_flow_calibration_id);
    cJSON_AddNumberToObject(raw_cal, "version",
                            s_batch.raw_flow_calibration_version);
    cJSON_AddItemToObject(sensor_cals, "rawFlow", raw_cal);
    if (s_batch.delivery_flow_sensor_id[0]) {
      cJSON *del_cal = cJSON_CreateObject();
      cJSON_AddStringToObject(del_cal, "sensorId",
                              s_batch.delivery_flow_sensor_id);
      cJSON_AddStringToObject(del_cal, "calibrationId",
                              s_batch.delivery_flow_calibration_id);
      cJSON_AddNumberToObject(del_cal, "version",
                              s_batch.delivery_flow_calibration_version);
      cJSON_AddItemToObject(sensor_cals, "deliveryFlow", del_cal);
    }
    cJSON_AddBoolToObject(r, "deliveredVolumeVerified",
                          strcasecmp(s_batch.delivery_mode, "DURATION") != 0 &&
                              delivery_measured &&
                              actual_del >=
                                  (uint32_t)s_batch.delivery_target_ml);
    cJSON_AddStringToObject(
        r, "deliveredVolumeMeasurementSource",
        strcasecmp(s_batch.delivery_mode, "DURATION") == 0
            ? "DURATION_TIMER"
            : (delivery_measured ? "CONFIGURED_FLOW_SENSOR" : "UNAVAILABLE"));
    cJSON_AddStringToObject(
        r, "deliveredVolumeMeasurementQuality",
        strcasecmp(s_batch.delivery_mode, "DURATION") == 0
            ? "DERIVED"
            : (delivery_measured ? "MEASURED" : "UNAVAILABLE"));
    if (delivery_flow_sample.has_value &&
        delivery_flow_sample.state == SENSOR_STATE_VALID) {
      cJSON_AddNumberToObject(r, "actualFlowLpm", delivery_flow_sample.value);
      cJSON_AddStringToObject(r, "actualFlowMeasurementQuality", "MEASURED");
    } else {
      cJSON_AddNullToObject(r, "actualFlowLpm");
      cJSON_AddStringToObject(r, "actualFlowMeasurementQuality", "UNAVAILABLE");
    }
    if (pressure_sample.has_value &&
        pressure_sample.state == SENSOR_STATE_VALID) {
      cJSON_AddNumberToObject(r, "actualPressureKpa", pressure_sample.value);
      cJSON_AddStringToObject(r, "actualPressureMeasurementQuality",
                              "MEASURED");
    } else {
      cJSON_AddNullToObject(r, "actualPressureKpa");
      cJSON_AddStringToObject(r, "actualPressureMeasurementQuality",
                              "UNAVAILABLE");
    }
    cJSON_AddNumberToObject(r, "mixingDurationSec",
                            s_batch.mixing_duration_sec);
    cJSON_AddStringToObject(r, "deliveryMode", s_batch.delivery_mode);
    cJSON_AddNumberToObject(r, "targetFlowLpm", s_batch.target_flow_lpm);
    cJSON_AddNumberToObject(r, "targetPressureKpa",
                            s_batch.target_pressure_kpa);
    if (s_batch.execution_plan_json[0]) {
      cJSON *ep = cJSON_Parse(s_batch.execution_plan_json);
      if (ep)
        cJSON_AddItemToObject(r, "executionPlan", ep);
    }
    cJSON_AddNumberToObject(r, "startTimestampMs", (double)s_run_start_ms);
    cJSON_AddNumberToObject(r, "endTimestampMs", (double)s_run_end_ms);
    cJSON_AddNumberToObject(r, "monotonicStartMs", (double)s_run_start_ms);
    cJSON_AddNumberToObject(r, "monotonicEndMs", (double)s_run_end_ms);
    cJSON_AddStringToObject(r, "finalStatus", state_name(s_state));
    cJSON_AddStringToObject(r, "operator", s_batch.operator_id);
    cJSON_AddStringToObject(r, "source", s_batch.source);
    if (final_fault)
      cJSON_AddStringToObject(r, "fault", final_fault);
    else
      cJSON_AddNullToObject(r, "fault");
    cJSON *ph = cJSON_AddObjectToObject(r, "phaseTimestamps");
    const char *names[] = {"PRECHECK",  "FILLING",  "DOSING",  "FINAL_MIXING",
                           "MIX_READY", "DELIVERY", "COMPLETE"};
    for (int i = 0; i < 7; i++)
      if (s_phase_ts[i] > 0)
        cJSON_AddNumberToObject(ph, names[i], (double)s_phase_ts[i]);
    if (s_batch.recipe_snapshot_json[0]) {
      cJSON *snap = cJSON_Parse(s_batch.recipe_snapshot_json);
      if (snap)
        cJSON_AddItemToObject(r, "recipeSnapshot", snap);
    }
    cJSON *mix_obj = cJSON_AddObjectToObject(r, "mixing");
    cJSON_AddStringToObject(mix_obj, "status", mixing_status);
    cJSON *del_obj = cJSON_AddObjectToObject(r, "delivery");
    cJSON_AddStringToObject(del_obj, "status", delivery_status);
    cJSON_AddStringToObject(r, "phase", state_name(s_state));

    char *str = cJSON_PrintUnformatted(r);
    if (str) {
      storage_mgr_append_fertigation_run(str);
      free(str);
    }
    cJSON_Delete(r);
  }
}

static void clear_recovery(void) {
  // Clear binary checkpoint files from storage
  unlink(FERT_CHECKPOINT_FILE);
  unlink(FERT_CHECKPOINT_FALLBACK_FILE);

  // ITEM-3: Clear all per-slot recovery keys + legacy single key.
  nvs_handle_t h;
  if (nvs_open(FERT_RECOVERY_NS, NVS_READWRITE, &h) == ESP_OK) {
    // Legacy single key (for runs started before multi-slot refactor)
    nvs_erase_key(h, FERT_RECOVERY_KEY);
    // Per-slot keys recovery_run_0..3
    char key[24];
    for (int i = 0; i < FERT_MAX_PREPARATION_SLOTS; i++) {
      snprintf(key, sizeof(key), FERT_RECOVERY_KEY_FMT, i);
      nvs_erase_key(h, key);
    }
    nvs_commit(h);
    nvs_close(h);
  }
}

// UNIFIED CHECKPOINT: Lightweight 3-second checkpoint writer
static void fertigation_mgr_save_checkpoint(void) {
  fert_checkpoint_t cp_data;
  memset(&cp_data, 0, sizeof(cp_data));
  cp_data.version = FERT_CHECKPOINT_VERSION;
  cp_data.sequence = ++s_checkpoint_seq;
  cp_data.timestamp_ms = wallclock_ms();
  cp(cp_data.batch_id, sizeof(cp_data.batch_id), s_batch.run_id);
  cp(cp_data.complex_id, sizeof(cp_data.complex_id), s_batch.complex_id);
  cp(cp_data.gh_id, sizeof(cp_data.gh_id), s_batch.gh_id);
  cp(cp_data.recipe_id, sizeof(cp_data.recipe_id), s_batch.recipe_id);
  cp_data.process_type = 0;
  cp_data.state = (uint8_t)s_state;
  cp_data.target_water_ml = s_batch.target_water_ml;

  uint32_t live_raw = 0;
  if (sensor_hal_get_component_accumulated_ml(s_batch.raw_flow_sensor_id, &live_raw) == ESP_OK && live_raw >= s_raw_start_ml) {
    cp_data.actual_water_ml = live_raw - s_raw_start_ml;
  } else {
    cp_data.actual_water_ml = 0;
  }

  cp_data.channel_count = (uint8_t)(s_batch.channel_count < FERT_MAX_DOSING_CHANNELS ? s_batch.channel_count : FERT_MAX_DOSING_CHANNELS);
  for (uint32_t i = 0; i < cp_data.channel_count; i++) {
    cp_data.target_dosing_ms[i] = s_batch.channels[i].runtime_ms;
    cp_data.observed_dosing_ms[i] = 0;
  }

  cp_data.mixing_duration_sec = s_batch.mixing_duration_sec;
  if (s_state == FERT_STATE_MIXING) {
    cp_data.mixing_elapsed_sec = (now_ms() - s_state_start_ms) / 1000U;
  } else if (s_state == FERT_STATE_COMPLETE) {
    cp_data.mixing_elapsed_sec = s_batch.mixing_duration_sec;
  } else {
    cp_data.mixing_elapsed_sec = 0;
  }

  // hardware_outputs_mask: record of what was actively commanded
  uint16_t mask = 0;
  if (s_state == FERT_STATE_MIXING) {
    mask |= (HW_MASK_RAW_WATER | HW_MASK_MIXING);
  }
  cp_data.hardware_outputs_mask = mask;
  s_last_commanded_outputs_mask = mask;

  // Compute CRC32
  cp_data.crc32 = esp_rom_crc32_le(0, (const uint8_t *)&cp_data, offsetof(fert_checkpoint_t, crc32));

  // Fast binary write to MicroSD if mounted, otherwise SPIFFS fallback
  const char *path = microsd_hal_is_mounted() ? FERT_CHECKPOINT_FILE : FERT_CHECKPOINT_FALLBACK_FILE;
  FILE *f = fopen(path, "wb");
  if (f) {
    fwrite(&cp_data, 1, sizeof(cp_data), f);
    fclose(f);
  }
}

static bool mixing_abort_check_hook(void *user_ctx) {
  (void)user_ctx;
  return s_mixing_abort_requested || safety_monitor_has_fault() || actuator_hal_is_emergency_stopped();
}

static bool mixing_pause_check_hook(void *user_ctx) {
  (void)user_ctx;
  return s_mixing_pause_requested;
}

static void mixing_worker_task(void *pvParameters) {
  (void)pvParameters;
  ESP_LOGI(TAG, "Dedicated mixing worker task started for batch %s (GH %s)",
           s_mixing_worker_cfg.batch_id, s_mixing_worker_cfg.gh_id);
  mixing_protocol_config_t mix_cfg = s_mixing_worker_cfg;
  mixing_result_t mres = protocol_mixing(&mix_cfg);
  s_mixing_worker_result = mres;
  s_mixing_worker_done = true;
  s_mixing_worker_handle = NULL;
  vTaskDelete(NULL);
}

static void mixing_tick_checkpoint_hook(void *user_ctx) {
  (void)user_ctx;
  uint32_t now = now_ms();
  if (now - s_last_checkpoint_ms >= 3000U) {
    s_last_checkpoint_ms = now;
    fertigation_mgr_save_checkpoint();
  }
}

static bool plan_component_copy(cJSON *components, const char *key, char *out,
                                size_t out_len, bool required);

// POWER RECOVERY: Restore checkpoint from binary storage
static bool restore_recovery_checkpoint(void) {
  const char *paths[] = { FERT_CHECKPOINT_FILE, FERT_CHECKPOINT_FALLBACK_FILE };
  fert_checkpoint_t cp_data;
  bool loaded = false;

  for (size_t p = 0; p < 2; p++) {
    FILE *f = fopen(paths[p], "rb");
    if (!f) continue;
    size_t n = fread(&cp_data, 1, sizeof(cp_data), f);
    fclose(f);
    if (n == sizeof(cp_data) && cp_data.version == FERT_CHECKPOINT_VERSION) {
      uint32_t expected_crc = esp_rom_crc32_le(0, (const uint8_t *)&cp_data, offsetof(fert_checkpoint_t, crc32));
      if (cp_data.crc32 == expected_crc) {
        loaded = true;
        break;
      } else {
        ESP_LOGW(TAG, "Checkpoint file %s CRC mismatch", paths[p]);
      }
    }
  }

  if (!loaded) return false;

  ESP_LOGI(TAG, "Restored valid checkpoint seq=%lu, batch=%s, state=%s",
           (unsigned long)cp_data.sequence, cp_data.batch_id, state_name((fertigation_state_t)cp_data.state));

  // User Instruction 5: hardware_outputs_mask is strictly a record of prior commanded state.
  // NEVER re-activate pumps at boot from this mask.
  s_last_commanded_outputs_mask = cp_data.hardware_outputs_mask;

  // Copy batch IDs and targets
  cp(s_batch.run_id, sizeof(s_batch.run_id), cp_data.batch_id);
  cp(s_batch.complex_id, sizeof(s_batch.complex_id), cp_data.complex_id);
  cp(s_batch.gh_id, sizeof(s_batch.gh_id), cp_data.gh_id);
  cp(s_batch.recipe_id, sizeof(s_batch.recipe_id), cp_data.recipe_id);
  s_batch.target_water_ml = cp_data.target_water_ml;
  s_batch.channel_count = cp_data.channel_count;
  for (uint32_t i = 0; i < cp_data.channel_count && i < FERT_MAX_DOSING_CHANNELS; i++) {
    s_batch.channels[i].runtime_ms = cp_data.target_dosing_ms[i];
    s_dosing_runtime_observed_ms[i] = cp_data.observed_dosing_ms[i];
  }

  // User Instruction 4:
  // On power recovery, if physical progress cannot be ascertained with certainty (e.g. during filling, dosing, or mixing),
  // mark as RECOVERY_REQUIRED (FERT_STATE_RECOVERY_HOLD) and do NOT automatically resume nutrient dispensing!
  if (cp_data.state == 3 /* legacy FERT_STATE_FILLING */ ||
      cp_data.state == 4 /* legacy FERT_STATE_DOSING */ ||
      cp_data.state == 5 /* legacy FERT_STATE_FINAL_MIXING */ ||
      cp_data.state == FERT_STATE_MIXING) {
    s_state = FERT_STATE_RECOVERY_HOLD;
    (void)event_mgr_log_command(
        LOG_LEVEL_WARNING, "FERTIGATION_RECOVERY_REQUIRED",
        "Power recovery: Dosing/mixing was interrupted mid-process. Nutrients not resumed automatically to prevent plant toxicity.",
        s_batch.run_id, s_batch.complex_id, s_batch.gh_id, NULL, NULL,
        s_batch.configuration_version);
    return true;
  }

  // If already reached MIX_READY before outage:
  // Solution is ready in tank. Restore MIX_READY without re-mixing or re-dosing!
  // FIX 2026-10-14: Validate actual water volume. If 0, this is a ghost
  // checkpoint (mixing never actually ran). Don't restore, clear it.
  if (cp_data.state == 6 /* legacy FERT_STATE_MIX_READY */) {
    if (cp_data.actual_water_ml == 0) {
      ESP_LOGW(TAG, "Checkpoint MIX_READY but actual_water_ml=0 (ghost); clearing stale checkpoint for batch %s",
               cp_data.batch_id);
      clear_recovery();
      return false;
    }
    delivery_slot_t *slot = NULL;
    for (size_t s = 0; s < FERT_MAX_DELIVERY_SLOTS; s++) {
      if (!s_delivery_slots[s].occupied) {
        slot = &s_delivery_slots[s];
        break;
      }
    }
    if (slot) {
      memset(slot, 0, sizeof(*slot));
      slot->occupied = true;
      slot->state = DELIVERY_SLOT_READY_TO_SEND;
      cp(slot->gh_id, sizeof(slot->gh_id), s_batch.gh_id);
      cp(slot->batch_id, sizeof(slot->batch_id), s_batch.run_id);
      cp(slot->run_id, sizeof(slot->run_id), s_batch.run_id);
      cp(slot->complex_id, sizeof(slot->complex_id), s_batch.complex_id);
      slot->delivery_target_ml = cp_data.target_water_ml;
      slot->configuration_version = cp_data.version;

      // Reconstruct delivery identifiers from execution plan or hardware registry
      bool restored_pump = false;
      if (s_batch.execution_plan_json[0]) {
        cJSON *ep = cJSON_Parse(s_batch.execution_plan_json);
        if (ep) {
          cJSON *comps = cJSON_GetObjectItem(ep, "components");
          cJSON *deliv = cJSON_GetObjectItem(ep, "delivery");
          cJSON *touts = cJSON_GetObjectItem(ep, "timeouts");
          if (comps) {
            plan_component_copy(comps, "deliveryPump", slot->delivery_pump_id, sizeof(slot->delivery_pump_id), false);
            plan_component_copy(comps, "deliveryFlow", slot->delivery_flow_sensor_id, sizeof(slot->delivery_flow_sensor_id), false);
            plan_component_copy(comps, "level", slot->level_sensor_id, sizeof(slot->level_sensor_id), false);
            plan_component_copy(comps, "mixingPump", slot->mixing_pump_id, sizeof(slot->mixing_pump_id), false);
            if (slot->delivery_pump_id[0]) restored_pump = true;
          }
          if (deliv) {
            cJSON *dm = cJSON_GetObjectItem(deliv, "mode");
            if (dm && cJSON_IsString(dm)) cp(slot->delivery_mode, sizeof(slot->delivery_mode), dm->valuestring);
            cJSON *dd = cJSON_GetObjectItem(deliv, "durationSec");
            if (dd && cJSON_IsNumber(dd)) slot->delivery_duration_sec = (uint32_t)dd->valuedouble;
          }
          if (touts) {
            cJSON *dt = cJSON_GetObjectItem(touts, "deliveryTimeoutSec");
            if (dt && cJSON_IsNumber(dt)) slot->delivery_timeout_sec = (uint32_t)dt->valuedouble;
          }
          cJSON_Delete(ep);
        }
      }

      if (!restored_pump) {
        // Authoritative fallback: resolve commissioned components for this greenhouse from hardware registry
        size_t count = hardware_registry_get_count();
        for (size_t i = 0; i < count; i++) {
          hw_component_info_t info;
          if (hardware_registry_get_by_index(i, &info) == ESP_OK &&
              hardware_registry_is_operational(info.component_id)) {
            if (info.assignment.gh_id[0] && strcasecmp(info.assignment.gh_id, s_batch.gh_id) == 0) {
              if ((strcmp(info.role, "DIST_PUMP") == 0 || strcmp(info.role, "DELIVERY_PUMP") == 0 ||
                   strcmp(info.role, "DISTRIBUTION_PUMP") == 0) && !slot->delivery_pump_id[0]) {
                cp(slot->delivery_pump_id, sizeof(slot->delivery_pump_id), info.component_id);
                restored_pump = true;
              } else if ((strcmp(info.role, "FLOW_FERT") == 0 || strcmp(info.role, "DELIVERY_FLOW") == 0 ||
                          strcmp(info.role, "DELIVERY_FLOW_SENSOR") == 0) && !slot->delivery_flow_sensor_id[0]) {
                cp(slot->delivery_flow_sensor_id, sizeof(slot->delivery_flow_sensor_id), info.component_id);
              } else if ((strcmp(info.role, "LOWER_FLOAT") == 0 || strcmp(info.role, "LEVEL_SENSOR") == 0) &&
                         !slot->level_sensor_id[0]) {
                cp(slot->level_sensor_id, sizeof(slot->level_sensor_id), info.component_id);
              }
            }
          }
        }
        if (!slot->delivery_mode[0]) {
          cp(slot->delivery_mode, sizeof(slot->delivery_mode), slot->delivery_flow_sensor_id[0] ? "VOLUME" : "DURATION");
        }
        if (slot->delivery_timeout_sec == 0) slot->delivery_timeout_sec = 3600;
      }

      if (!restored_pump) {
        ESP_LOGE(TAG, "Cannot reconstruct delivery pump for restored batch %s (GH %s) -> RECOVERY_HOLD",
                 s_batch.run_id, s_batch.gh_id);
        s_state = FERT_STATE_RECOVERY_HOLD;
        memset(slot, 0, sizeof(*slot));
        return true;
      }
    }
    s_state = FERT_STATE_IDLE;
    ESP_LOGI(TAG, "Restored batch %s as READY_TO_SEND in delivery slot (pump: %s, level_sensor: %s)",
             s_batch.run_id, slot ? slot->delivery_pump_id : "?", slot ? slot->level_sensor_id : "?");
    return true;
  }

  return true;
}


static void persist_recovery(void) {
  // ITEM-3: Persist recovery to per-slot NVS key.
  // Identify slot index from s_batch.run_id (matching active slots).
  // Fallback to slot 0 if no match (covers pre-refactor runs).
  int slot_idx = 0;
  if (s_batch.run_id[0]) {
    for (int i = 0; i < FERT_MAX_PREPARATION_SLOTS; i++) {
      if (s_prep_slots[i].occupied &&
          strcmp(s_prep_slots[i].batch.run_id, s_batch.run_id) == 0) {
        slot_idx = i;
        break;
      }
    }
  }

  cJSON *r = cJSON_CreateObject();
  if (!r)
    return;
  cJSON_AddStringToObject(r, "runId", s_batch.run_id);
  cJSON_AddStringToObject(r, "complexId", s_batch.complex_id);
  cJSON_AddStringToObject(r, "ghId", s_batch.gh_id);
  cJSON_AddStringToObject(r, "state", state_name(s_state));
  cJSON_AddNumberToObject(r, "startTimestampMs", (double)s_run_start_ms);
  cJSON_AddNumberToObject(r, "configurationVersion",
                          s_batch.configuration_version);
  cJSON_AddNumberToObject(r, "slotIdx", slot_idx); // ITEM-3: track slot
  if (s_batch.recipe_id[0])
    cJSON_AddStringToObject(r, "recipeId", s_batch.recipe_id);
  if (s_batch.execution_plan_json[0]) {
    cJSON *ep = cJSON_Parse(s_batch.execution_plan_json);
    if (ep)
      cJSON_AddItemToObject(r, "executionPlan", ep);
  }
  char *str = cJSON_PrintUnformatted(r);
  cJSON_Delete(r);
  if (!str)
    return;
  nvs_handle_t h;
  if (nvs_open(FERT_RECOVERY_NS, NVS_READWRITE, &h) == ESP_OK) {
    // ITEM-3: Write to per-slot key
    char key[24];
    snprintf(key, sizeof(key), FERT_RECOVERY_KEY_FMT, slot_idx);
    esp_err_t werr = nvs_set_str(h, key, str);
    // Also write legacy single key for backward compat (covers callers
    // that still read FERT_RECOVERY_KEY directly — none in current code,
    // but retained for safety per "don't break compatibility" rule).
    if (werr == ESP_OK)
      werr = nvs_set_str(h, FERT_RECOVERY_KEY, str);
    if (werr == ESP_ERR_NVS_NOT_ENOUGH_SPACE) {
      // PATCH-10: self-heal NVS bloat. The watchdog-livelock era left the 24KB
      // partition full of obsolete recovery entries (persist_run fired ~3x/s).
      // Every key in this namespace is a recovery checkpoint and the current
      // state is rewritten immediately below, so erase-then-rewrite is safe.
      // WiFi, calibration and scheduler namespaces are untouched.
      ESP_LOGW(TAG, "NVS full; reclaiming '%s' namespace and retrying once",
               FERT_RECOVERY_NS);
      (void)nvs_erase_key(h, FERT_RECOVERY_KEY);
      for (int i = 0; i < FERT_MAX_PREPARATION_SLOTS; i++) {
        char k[24];
        snprintf(k, sizeof(k), FERT_RECOVERY_KEY_FMT, i);
        (void)nvs_erase_key(h, k);
      }
      (void)nvs_commit(h);
      werr = nvs_set_str(h, key, str);
      if (werr == ESP_OK)
        werr = nvs_set_str(h, FERT_RECOVERY_KEY, str);
    }
    if (werr == ESP_OK)
      werr = nvs_commit(h);
    if (werr != ESP_OK)
      ESP_LOGW(TAG, "persist_run: NVS write failed (%s); continuing with RAM state",
               esp_err_to_name(werr));
    nvs_close(h);
  }
  free(str);
}

// ITEM-3: Restore recovery for a specific slot from NVS.
// Returns true if a recovery record was found and loaded into the slot.
static bool restore_recovery_for_slot(int slot_idx) {
  if (slot_idx < 0 || slot_idx >= FERT_MAX_PREPARATION_SLOTS)
    return false;
  nvs_handle_t h;
  if (nvs_open(FERT_RECOVERY_NS, NVS_READONLY, &h) != ESP_OK)
    return false;
  char key[24];
  snprintf(key, sizeof(key), FERT_RECOVERY_KEY_FMT, slot_idx);
  size_t len = 0;
  if (nvs_get_str(h, key, NULL, &len) != ESP_OK || len < 2 || len > 8192) {
    nvs_close(h);
    return false;
  }
  char *str = calloc(1, len);
  if (!str) {
    nvs_close(h);
    return false;
  }
  bool ok = nvs_get_str(h, key, str, &len) == ESP_OK;
  nvs_close(h);
  if (!ok) {
    free(str);
    return false;
  }
  cJSON *r = cJSON_Parse(str);
  free(str);
  if (!r)
    return false;

  // Load into s_prep_slots[slot_idx] (per-slot architecture) AND into legacy
  // globals (s_batch, s_state) for backward compat with code paths that
  // still read globals. The first slot restored will set globals; subsequent
  // slots only populate their per-slot state.
  preparation_slot_t *slot = &s_prep_slots[slot_idx];
  memset(slot, 0, sizeof(*slot));
  slot->occupied = true;
  slot->state = FERT_STATE_RECOVERY_HOLD;
  cp(slot->batch.run_id, sizeof(slot->batch.run_id),
     cJSON_GetStringValue(cJSON_GetObjectItem(r, "runId")) ?: "");
  cp(slot->batch.complex_id, sizeof(slot->batch.complex_id),
     cJSON_GetStringValue(cJSON_GetObjectItem(r, "complexId")) ?: "");
  cp(slot->batch.gh_id, sizeof(slot->batch.gh_id),
     cJSON_GetStringValue(cJSON_GetObjectItem(r, "ghId")) ?: "");
  cp(slot->batch.recipe_id, sizeof(slot->batch.recipe_id),
     cJSON_GetStringValue(cJSON_GetObjectItem(r, "recipeId")) ?: "");
  slot->run_start_ms =
      (int64_t)cJSON_GetNumberValue(cJSON_GetObjectItem(r, "startTimestampMs"));
  slot->batch.configuration_version = (uint32_t)cJSON_GetNumberValue(
      cJSON_GetObjectItem(r, "configurationVersion"));
  cJSON *ep = cJSON_GetObjectItem(r, "executionPlan");
  if (ep) {
    char *js = cJSON_PrintUnformatted(ep);
    if (js) {
      cp(slot->batch.execution_plan_json,
         sizeof(slot->batch.execution_plan_json), js);
      free(js);
    }
  }
  cJSON_Delete(r);

  // Also populate legacy globals (for slot 0 only — first restored slot)
  if (slot_idx == 0) {
    cp(s_batch.run_id, sizeof(s_batch.run_id), slot->batch.run_id);
    cp(s_batch.complex_id, sizeof(s_batch.complex_id), slot->batch.complex_id);
    cp(s_batch.gh_id, sizeof(s_batch.gh_id), slot->batch.gh_id);
    cp(s_batch.recipe_id, sizeof(s_batch.recipe_id), slot->batch.recipe_id);
    cp(s_batch.execution_plan_json, sizeof(s_batch.execution_plan_json),
       slot->batch.execution_plan_json);
    s_batch.configuration_version = slot->batch.configuration_version;
    s_run_start_ms = slot->run_start_ms;
    s_state = FERT_STATE_RECOVERY_HOLD;
  }
  return true;
}

static bool restore_recovery(void) {
  // 0. Primary Priority: Check 1-second persistent mixing pool first!
  mixing_pool_t pool;
  if (mixing_pool_load(&pool) == ESP_OK && !pool.is_test && pool.is_active) {
    ESP_LOGI(TAG, "Restored 1-second mixing pool for batch %s in GH %s (seq=%lu)",
             pool.batch_id, pool.gh_id, (unsigned long)pool.sequence);
    cp(s_batch.run_id, sizeof(s_batch.run_id), pool.batch_id);
    cp(s_batch.complex_id, sizeof(s_batch.complex_id), pool.complex_id);
    cp(s_batch.gh_id, sizeof(s_batch.gh_id), pool.gh_id);
    cp(s_batch.recipe_id, sizeof(s_batch.recipe_id), pool.recipe_id);
    s_batch.target_water_ml = (int32_t)pool.target_raw_water_ml;
    s_batch.raw_water_start_threshold_percent = pool.threshold_percent;
    s_batch.mixing_duration_sec = pool.post_mix_duration_sec;
    cp(s_batch.raw_water_component_id, sizeof(s_batch.raw_water_component_id), pool.raw_water_component_id);
    cp(s_batch.raw_flow_sensor_id, sizeof(s_batch.raw_flow_sensor_id), pool.raw_flow_sensor_id);
    cp(s_batch.mixing_pump_id, sizeof(s_batch.mixing_pump_id), pool.mixing_pump_id);
    s_batch.channel_count = pool.channel_count;
    for (uint32_t i = 0; i < pool.channel_count && i < FERT_MAX_DOSING_CHANNELS; i++) {
      cp(s_batch.channels[i].component_id, sizeof(s_batch.channels[i].component_id), pool.channels[i].component_id);
      s_batch.channels[i].requested_ml = (int32_t)pool.channels[i].target_volume_ml;
      s_batch.channels[i].runtime_ms = pool.channels[i].expected_runtime_ms;
      s_dosing_runtime_observed_ms[i] = pool.channels[i].observed_runtime_ms;
    }
    s_state = FERT_STATE_RECOVERY_HOLD;
    (void)event_mgr_log_command(
        LOG_LEVEL_WARNING, "FERTIGATION_RECOVERY_REQUIRED",
        "Power recovery: Dosing/mixing was interrupted mid-process. Holding for operator decision (Resume or Discard).",
        s_batch.run_id, s_batch.complex_id, s_batch.gh_id, NULL, NULL,
        s_batch.configuration_version);
    return true;
  }

  // 1. Priority: Try unified binary checkpoint
  if (restore_recovery_checkpoint()) {
    return true;
  }

  // 2. Fallback: Check per-slot NVS keys
  bool any_restored = false;
  for (int i = 0; i < FERT_MAX_PREPARATION_SLOTS; i++) {
    if (restore_recovery_for_slot(i)) {
      any_restored = true;
      ESP_LOGI(
          TAG,
          "ITEM-3: Restored recovery record for slot %d (run_id=%s, gh_id=%s)",
          i, s_prep_slots[i].batch.run_id, s_prep_slots[i].batch.gh_id);
    }
  }

  // ITEM-3: Fallback — if no per-slot record found, try legacy single key
  // (covers runs started before multi-slot refactor was deployed).
  if (!any_restored) {
    nvs_handle_t h;
    if (nvs_open(FERT_RECOVERY_NS, NVS_READONLY, &h) == ESP_OK) {
      size_t len = 0;
      if (nvs_get_str(h, FERT_RECOVERY_KEY, NULL, &len) == ESP_OK && len >= 2 &&
          len <= 8192) {
        char *str = calloc(1, len);
        if (str && nvs_get_str(h, FERT_RECOVERY_KEY, str, &len) == ESP_OK) {
          cJSON *r = cJSON_Parse(str);
          if (r) {
            // Load into slot 0 + globals
            preparation_slot_t *slot = &s_prep_slots[0];
            memset(slot, 0, sizeof(*slot));
            slot->occupied = true;
            slot->state = FERT_STATE_RECOVERY_HOLD;
            cp(slot->batch.run_id, sizeof(slot->batch.run_id),
               cJSON_GetStringValue(cJSON_GetObjectItem(r, "runId")) ?: "");
            cp(slot->batch.complex_id, sizeof(slot->batch.complex_id),
               cJSON_GetStringValue(cJSON_GetObjectItem(r, "complexId")) ?: "");
            cp(slot->batch.gh_id, sizeof(slot->batch.gh_id),
               cJSON_GetStringValue(cJSON_GetObjectItem(r, "ghId")) ?: "");
            cp(s_batch.run_id, sizeof(s_batch.run_id), slot->batch.run_id);
            cp(s_batch.complex_id, sizeof(s_batch.complex_id),
               slot->batch.complex_id);
            cp(s_batch.gh_id, sizeof(s_batch.gh_id), slot->batch.gh_id);
            s_state = FERT_STATE_RECOVERY_HOLD;
            any_restored = true;
            cJSON_Delete(r);
          }
        }
        if (str)
          free(str);
      }
      nvs_close(h);
    }
  }
  return any_restored;
}
static void transition(fertigation_state_t next) {
  if (s_state == next)
    return;
  s_state = next;
  s_state_start_ms = now_ms();
  int idx = phase_index(next);
  if (idx >= 0)
    s_phase_ts[idx] = (int64_t)s_state_start_ms;
  if (active_run_state(next)) {
    fertigation_mgr_save_checkpoint();
    persist_recovery();
  } else if (next == FERT_STATE_COMPLETE || next == FERT_STATE_INTERRUPTED ||
           next == FERT_STATE_FAULTED || next == FERT_STATE_ABORTED ||
           next == FERT_STATE_IDLE) {
    clear_recovery();
  }
  ESP_LOGI(TAG, "State -> %s", state_name(next));
}


/* P2.1: precheck() mencatat kode penolakan spesifik per pemeriksaan yang
 * gagal ke s_last_rejection_code/_component (dipakai ulang dari mekanisme
 * parse_payload), sehingga GET /api/v1/fertigation/status dapat
 * mengekspos alasan yang berguna, bukan sekadar "PRECHECK_FAILED". */
#define PRECHECK_FAIL(code, comp)                                          \
  do {                                                                     \
    cp(s_last_rejection_code, sizeof(s_last_rejection_code), code);        \
    cp(s_last_rejection_component, sizeof(s_last_rejection_component),     \
       (comp) ? (comp) : "");                                              \
    return false;                                                          \
  } while (0)

static bool precheck(void) {
  const system_storage_state_t *ss = storage_mgr_get_state();
  if (!ss || !ss->config_version)
    PRECHECK_FAIL("PRECHECK_NO_STORAGE_STATE", NULL);
  if (s_batch.configuration_version &&
      ss->config_version != s_batch.configuration_version)
    PRECHECK_FAIL("PRECHECK_CONFIG_VERSION_MISMATCH", NULL);
  if (!op_component(s_batch.mixing_tank_id))
    PRECHECK_FAIL("REQUIRED_COMPONENT_MISSING", s_batch.mixing_tank_id);
  if (!op_component(s_batch.raw_water_component_id))
    PRECHECK_FAIL("REQUIRED_COMPONENT_MISSING", s_batch.raw_water_component_id);
  if (!op_component(s_batch.raw_flow_sensor_id))
    PRECHECK_FAIL("REQUIRED_COMPONENT_MISSING", s_batch.raw_flow_sensor_id);
  if (!op_component(s_batch.level_sensor_id))
    PRECHECK_FAIL("REQUIRED_COMPONENT_MISSING", s_batch.level_sensor_id);
  if (!op_component(s_batch.delivery_pump_id))
    PRECHECK_FAIL("REQUIRED_COMPONENT_MISSING", s_batch.delivery_pump_id);
  if (s_batch.mixing_duration_sec > 0 && !op_component(s_batch.mixing_pump_id))
    PRECHECK_FAIL("MIXING_PUMP_MISSING", s_batch.mixing_pump_id);
  if (strcasecmp(s_batch.delivery_mode, "DURATION") != 0 &&
      !op_component(s_batch.delivery_flow_sensor_id))
    PRECHECK_FAIL("DELIVERY_FLOW_MISSING", s_batch.delivery_flow_sensor_id);
  if (strcasecmp(s_batch.delivery_mode, "PRESSURE_FLOW") == 0 &&
      (!op_component(s_batch.pressure_sensor_id) ||
       s_batch.target_pressure_kpa <= 0.0f))
    PRECHECK_FAIL("PRESSURE_SENSOR_MISSING", s_batch.pressure_sensor_id);
  if (strcasecmp(s_batch.delivery_mode, "FLOW") == 0 &&
      s_batch.target_flow_lpm <= 0.0f)
    PRECHECK_FAIL("INVALID_RECIPE_PARAMETERS", "target_flow_lpm");
  if (strcasecmp(s_batch.delivery_mode, "DURATION") == 0 &&
      (!s_batch.allow_duration_fallback || s_batch.delivery_duration_sec == 0))
    PRECHECK_FAIL("INVALID_RECIPE_PARAMETERS", "delivery_duration_sec");
  if (!safety_monitor_allows_commands() || actuator_hal_is_emergency_stopped())
    PRECHECK_FAIL("EQUIPMENT_NOT_READY", "safety_estop");
  /* BYPASS flow sensor calibration (user 2026-10-14): jangan blokir mixing. */
  /* BYPASS delivery flow calibration (user 2026-10-14): jangan blokir mixing. */
  if (s_batch.max_runtime_sec == 0)
    PRECHECK_FAIL("PRECHECK_MAX_RUNTIME_INVALID", NULL);
  if (s_batch.channel_count == 0 ||
      s_batch.channel_count > FERT_MAX_DOSING_CHANNELS)
    PRECHECK_FAIL("PRECHECK_CHANNEL_INVALID", "channel_count");
  for (uint32_t i = 0; i < s_batch.channel_count; i++) {
    if (!op_component(s_batch.channels[i].component_id))
      PRECHECK_FAIL("REQUIRED_COMPONENT_MISSING", s_batch.channels[i].component_id);
    if (s_batch.channels[i].requested_ml <= 0 ||
        s_batch.channels[i].rate_ml_sec <= 0)
      PRECHECK_FAIL("INVALID_RECIPE_PARAMETERS", s_batch.channels[i].component_id);
    if (s_batch.channels[i].runtime_ms == 0 ||
        s_batch.channels[i].runtime_ms > s_batch.max_runtime_sec * 1000U)
      PRECHECK_FAIL("PRECHECK_CHANNEL_INVALID", s_batch.channels[i].component_id);
  }
  // Level sensor (float switch) is validated during delivery phase,
  // not in mixing precheck, because the mixing tank is empty before raw water filling.
  return true;
}
#undef PRECHECK_FAIL


static bool parse_u32(cJSON *object, const char *key, uint32_t *out,
                      bool required) {
  cJSON *v = cJSON_GetObjectItem(object, key);
  if (!v) {
    return !required;
  }
  if (!cJSON_IsNumber(v) || v->valuedouble < 0 || v->valuedouble > 4294967295.0)
    return false;
  *out = (uint32_t)v->valuedouble;
  return true;
}

static bool plan_component_copy(cJSON *components, const char *key, char *out,
                                size_t out_len, bool required) {
  cJSON *v = cJSON_GetObjectItem(components, key);
  if (!v || !cJSON_IsString(v) || !v->valuestring[0])
    return !required;
  cp(out, out_len, v->valuestring);
  return true;
}

static bool validate_component_for_gh(const char *component_id,
                                      const char *gh_id, bool sensor_or_any) {
  if (!component_id || !component_id[0])
    return false;
  hw_component_info_t info;
  if (hardware_registry_find_by_id(component_id, &info) != ESP_OK)
    return false;
  if (!hardware_registry_is_operational(component_id))
    return false;
  if (info.assignment.gh_id[0] && gh_id &&
      strcasecmp(info.assignment.gh_id, gh_id) != 0)
    return false;
  if (!sensor_or_any && info.resource_id[0] == 0 && info.wiring.gpio < 0)
    return false;
  return true;
}

static bool resource_ids_match(const char *r1, const char *r2) {
  if (!r1 || !r2) return false;
  if (strcmp(r1, r2) == 0) return true;
  const char *p1 = (strncmp(r1, "res-", 4) == 0) ? r1 + 4 : r1;
  const char *p2 = (strncmp(r2, "res-", 4) == 0) ? r2 + 4 : r2;
  return strcmp(p1, p2) == 0;
}

static bool validate_plan_resources(cJSON *plan, const char *gh_id,
                                    cJSON *components) {
  if (!plan || !components || !cJSON_IsObject(components))
    return false;
  cJSON *resources = cJSON_GetObjectItem(plan, "resources");
  if (!resources || !cJSON_IsArray(resources) ||
      cJSON_GetArraySize(resources) <= 0)
    return false;

  cJSON *item = NULL;
  cJSON_ArrayForEach(item, resources) {
    if (!cJSON_IsObject(item))
      return false;
    cJSON *rid = cJSON_GetObjectItem(item, "resourceId");
    cJSON *cid = cJSON_GetObjectItem(item, "componentId");
    if (!rid || !cJSON_IsString(rid) || !rid->valuestring[0] || !cid ||
        !cJSON_IsString(cid) || !cid->valuestring[0])
      return false;
    const char *cid_str = cid->valuestring;
    if (strcmp(cid_str, "pump_well") == 0) {
      cid_str = "pump_submersible";
    }
    hw_component_info_t info;
    if (hardware_registry_find_by_id(cid_str, &info) != ESP_OK ||
        !hardware_registry_is_operational(cid_str) ||
        !info.resource_id[0] ||
        (!resource_ids_match(info.resource_id, rid->valuestring) &&
         strcmp(rid->valuestring, "pump_well") != 0 &&
         strcmp(rid->valuestring, "res-pump_well") != 0) ||
        (info.assignment.gh_id[0] && gh_id &&
         strcasecmp(info.assignment.gh_id, gh_id) != 0)) {
      ESP_LOGW(TAG, "Resource validation failed for cid=%s, rid=%s", cid_str, rid->valuestring);
      return false;
    }
  }

  /* Every selected component must be represented by the exact same resource
   * identity. */
  cJSON *entry = NULL;
  cJSON_ArrayForEach(entry, components) {
    if (!cJSON_IsString(entry) || !entry->valuestring[0])
      continue;
    const char *comp_id = entry->valuestring;
    if (strcmp(comp_id, "pump_well") == 0) {
      comp_id = "pump_submersible";
    }
    hw_component_info_t info;
    if (hardware_registry_find_by_id(comp_id, &info) != ESP_OK ||
        !info.resource_id[0]) {
      ESP_LOGW(TAG, "Component validation failed for comp_id=%s", comp_id);
      return false;
    }
    bool found = false;
    cJSON_ArrayForEach(item, resources) {
      cJSON *rid = cJSON_GetObjectItem(item, "resourceId");
      cJSON *cid = cJSON_GetObjectItem(item, "componentId");
      if (rid && cid && cJSON_IsString(rid) && cJSON_IsString(cid)) {
        const char *rcid = cid->valuestring;
        if (strcmp(rcid, "pump_well") == 0) rcid = "pump_submersible";
        if (strcmp(rcid, info.component_id) == 0 || strcmp(rcid, comp_id) == 0) {
          found = true;
          break;
        }
      }
    }
    if (!found) {
      ESP_LOGW(TAG, "Component %s not found in resources", comp_id);
      return false;
    }
  }

  cJSON *routing_valves = cJSON_GetObjectItem(plan, "routingValves");
  if (routing_valves && cJSON_IsArray(routing_valves)) {
    cJSON_ArrayForEach(entry, routing_valves) {
      if (!cJSON_IsString(entry) || !entry->valuestring[0])
        return false;
      bool found = false;
      cJSON_ArrayForEach(item, resources) {
        cJSON *rid = cJSON_GetObjectItem(item, "resourceId");
        if (rid && cJSON_IsString(rid) &&
            resource_ids_match(rid->valuestring, entry->valuestring)) {
          found = true;
          break;
        }
      }
      if (!found)
        return false;
    }
  }
  return true;
}

static esp_err_t parse_payload(const char *payload_json) {
  if (!payload_json)
    return ESP_ERR_INVALID_ARG;
  cJSON *root = cJSON_Parse(payload_json);
  if (!root)
    return ESP_ERR_INVALID_ARG;
  memset(&s_batch, 0, sizeof(s_batch));
  s_last_rejection_code[0] = '\0';
  s_last_rejection_component[0] = '\0';
  cJSON *p = cJSON_GetObjectItem(root, "parameters");
  if (!p || !cJSON_IsObject(p))
    p = root;
  cJSON *plan = cJSON_GetObjectItem(root, "executionPlan");
  if (!plan || !cJSON_IsObject(plan))
    plan = cJSON_GetObjectItem(p, "executionPlan");
  if (!plan || !cJSON_IsObject(plan)) {
    cp(s_last_rejection_code, sizeof(s_last_rejection_code), "INVALID_RECIPE_PARAMETERS");
    cJSON_Delete(root);
    return ESP_ERR_INVALID_STATE;
  }

#define STRF(k, dst)                                                           \
  do {                                                                         \
    cJSON *vv = cJSON_GetObjectItem(root, k);                                  \
    if (!vv)                                                                   \
      vv = cJSON_GetObjectItem(p, k);                                          \
    if (vv && cJSON_IsString(vv))                                              \
      cp(dst, sizeof(dst), vv->valuestring);                                   \
  } while (0)
  STRF("runId", s_batch.run_id);
  STRF("complexId", s_batch.complex_id);
  STRF("ghId", s_batch.gh_id);
  if (!s_batch.gh_id[0])
    STRF("targetGhId", s_batch.gh_id);
  STRF("triggerType", s_batch.trigger_type);
  STRF("scheduleId", s_batch.schedule_id);
  STRF("recipeId", s_batch.recipe_id);
  STRF("source", s_batch.source);
  STRF("queueId", s_batch.queue_id);
  if (!s_batch.queue_id[0])
    STRF("queue_id", s_batch.queue_id);
  STRF("occurrenceId", s_batch.occurrence_id);
  if (!s_batch.occurrence_id[0])
    STRF("occurrence_id", s_batch.occurrence_id);
  STRF("batchId", s_batch.batch_id);
  if (!s_batch.batch_id[0])
    STRF("batch_id", s_batch.batch_id);
  if (!s_batch.batch_id[0] && s_batch.run_id[0]) {
    cp(s_batch.batch_id, sizeof(s_batch.batch_id), s_batch.run_id);
  }
  cJSON *v = cJSON_GetObjectItem(plan, "configurationVersion");
  if (v && cJSON_IsNumber(v))
    s_batch.configuration_version = (uint32_t)v->valuedouble;
  v = cJSON_GetObjectItem(plan, "configurationHash");
  if (v && cJSON_IsString(v))
    cp(s_batch.configuration_hash, sizeof(s_batch.configuration_hash),
       v->valuestring);
  if (!s_batch.complex_id[0]) {
    const system_storage_state_t *ss = storage_mgr_get_state();
    if (ss)
      cp(s_batch.complex_id, sizeof(s_batch.complex_id), ss->complex_id);
  }
  const system_storage_state_t *ss = storage_mgr_get_state();
  if (!ss || !ss->complex_id[0] ||
      strcmp(s_batch.complex_id, ss->complex_id) != 0) {
    cp(s_last_rejection_code, sizeof(s_last_rejection_code), "CONFIG_HASH_MISMATCH");
    cJSON_Delete(root);
    return ESP_ERR_INVALID_STATE;
  }
  char active_hash[80] = {0};
  if (ss->config_hash[0]) {
    cp(active_hash, sizeof(active_hash), ss->config_hash);
  } else if (ss->config_crc != 0) {
    snprintf(active_hash, sizeof(active_hash), "%08lx", (unsigned long)ss->config_crc);
  }
  if (strcmp(s_batch.source, "SCHEDULER") == 0 ||
      s_batch.configuration_hash[0] == '\0' ||
      strcmp(s_batch.configuration_hash, "null") == 0) {
    s_batch.configuration_version = ss->config_version;
    if (active_hash[0]) {
      cp(s_batch.configuration_hash, sizeof(s_batch.configuration_hash), active_hash);
    }
  }
  if (!s_batch.configuration_version ||
      ss->config_version != s_batch.configuration_version) {
    cp(s_last_rejection_code, sizeof(s_last_rejection_code), "CONFIG_HASH_MISMATCH");
    cJSON_Delete(root);
    return ESP_ERR_INVALID_STATE;
  }
  if (!active_hash[0] || !s_batch.configuration_hash[0] ||
      strcmp(s_batch.configuration_hash, active_hash) != 0) {
    cp(s_last_rejection_code, sizeof(s_last_rejection_code), "CONFIG_HASH_MISMATCH");
    cJSON_Delete(root);
    return ESP_ERR_INVALID_STATE;
  }

  cJSON *delivery_plan = cJSON_GetObjectItem(plan, "delivery");
  if (!delivery_plan || !cJSON_IsObject(delivery_plan)) {
    cJSON_Delete(root);
    return ESP_ERR_INVALID_STATE;
  }
  cJSON *timeouts = cJSON_GetObjectItem(plan, "timeouts");
  if (!timeouts || !cJSON_IsObject(timeouts)) {
    cJSON_Delete(root);
    return ESP_ERR_INVALID_STATE;
  }
  cJSON *safety = cJSON_GetObjectItem(plan, "safety");
  if (!safety || !cJSON_IsObject(safety)) {
    cJSON_Delete(root);
    return ESP_ERR_INVALID_STATE;
  }
  v = cJSON_GetObjectItem(plan, "targetWaterMl");
  if (!v || !cJSON_IsNumber(v)) {
    cJSON_Delete(root);
    return ESP_ERR_INVALID_STATE;
  }
  s_batch.target_water_ml = (int32_t)v->valuedouble;
  if (!parse_u32(delivery_plan, "toleranceMl",
                 (uint32_t *)&s_batch.tolerance_ml, true)) {
    cJSON_Delete(root);
    return ESP_ERR_INVALID_ARG;
  }
  {
    cJSON *mixing = cJSON_GetObjectItem(plan, "mixing");
    if (!mixing)
      mixing = cJSON_GetObjectItem(p, "mixing");
    uint32_t thresh = 20;
    if (mixing && cJSON_IsObject(mixing)) {
      cJSON *tv = cJSON_GetObjectItem(mixing, "rawWaterStartThresholdPercent");
      if (tv && cJSON_IsNumber(tv) && tv->valuedouble >= 1.0 &&
          tv->valuedouble <= 100.0) {
        thresh = (uint32_t)tv->valuedouble;
      }
    } else {
      cJSON *tv = cJSON_GetObjectItem(plan, "rawWaterStartThresholdPercent");
      if (!tv)
        tv = cJSON_GetObjectItem(p, "rawWaterStartThresholdPercent");
      if (tv && cJSON_IsNumber(tv) && tv->valuedouble >= 1.0 &&
          tv->valuedouble <= 100.0) {
        thresh = (uint32_t)tv->valuedouble;
      }
    }
    s_batch.raw_water_start_threshold_percent = (uint8_t)thresh;
  }
  v = cJSON_GetObjectItem(plan, "mixingDurationSec");
  if (!v) v = cJSON_GetObjectItem(plan, "postMixDurationSec");
  if (!v) v = cJSON_GetObjectItem(root, "mixingDurationSec");
  if (!v) v = cJSON_GetObjectItem(root, "postMixDurationSec");
  if (!v) v = cJSON_GetObjectItem(p, "mixingDurationSec");
  if (!v) v = cJSON_GetObjectItem(p, "postMixDurationSec");
  if (v && cJSON_IsNumber(v) && v->valuedouble >= 0) {
    s_batch.mixing_duration_sec = (uint32_t)v->valuedouble;
  } else {
    s_batch.mixing_duration_sec = 0;
  }
  if (!parse_u32(delivery_plan, "durationSec", &s_batch.delivery_duration_sec,
                 false)) {
    cJSON_Delete(root);
    return ESP_ERR_INVALID_ARG;
  }
  v = cJSON_GetObjectItem(delivery_plan, "targetFlowLpm");
  if (v && cJSON_IsNumber(v))
    s_batch.target_flow_lpm = (float)v->valuedouble;
  v = cJSON_GetObjectItem(delivery_plan, "targetPressureKpa");
  if (v && cJSON_IsNumber(v))
    s_batch.target_pressure_kpa = (float)v->valuedouble;
  v = cJSON_GetObjectItem(delivery_plan, "allowDurationFallback");
  s_batch.allow_duration_fallback = v && cJSON_IsTrue(v);
  cJSON *fb = cJSON_GetObjectItem(plan, "fallback");
  if (!fb)
    fb = cJSON_GetObjectItem(root, "fallback");
  if (!fb)
    fb = cJSON_GetObjectItem(p, "fallback");
  if (fb && cJSON_IsObject(fb)) {
    cJSON *en = cJSON_GetObjectItem(fb, "enabled");
    s_batch.fallback_enabled = en && cJSON_IsTrue(en);
  }
  v = cJSON_GetObjectItem(timeouts, "maxRuntimeSec");
  if (!v || !cJSON_IsNumber(v)) {
    cJSON_Delete(root);
    return ESP_ERR_INVALID_STATE;
  }
  s_batch.max_runtime_sec = (uint32_t)v->valuedouble;
  v = cJSON_GetObjectItem(timeouts, "minDosingRuntimeSec");
  if (!v || !cJSON_IsNumber(v)) {
    cJSON_Delete(root);
    return ESP_ERR_INVALID_STATE;
  }
  s_batch.min_dosing_runtime_sec = (uint32_t)v->valuedouble;
  v = cJSON_GetObjectItem(timeouts, "maxDosingRuntimeSec");
  if (!v || !cJSON_IsNumber(v)) {
    cJSON_Delete(root);
    return ESP_ERR_INVALID_STATE;
  }
  s_batch.max_dosing_runtime_sec = (uint32_t)v->valuedouble;
  v = cJSON_GetObjectItem(timeouts, "fillTimeoutSec");
  if (!v || !cJSON_IsNumber(v)) {
    cJSON_Delete(root);
    return ESP_ERR_INVALID_STATE;
  }
  s_batch.fill_timeout_sec = (uint32_t)v->valuedouble;
  v = cJSON_GetObjectItem(timeouts, "deliveryTimeoutSec");
  if (!v || !cJSON_IsNumber(v)) {
    cJSON_Delete(root);
    return ESP_ERR_INVALID_STATE;
  }
  s_batch.delivery_timeout_sec = (uint32_t)v->valuedouble;
  if (s_batch.min_dosing_runtime_sec > s_batch.max_dosing_runtime_sec ||
      s_batch.max_dosing_runtime_sec == 0) {
    cJSON_Delete(root);
    return ESP_ERR_INVALID_STATE;
  }
  if (!s_batch.max_runtime_sec || !s_batch.fill_timeout_sec ||
      !s_batch.delivery_timeout_sec) {
    cJSON_Delete(root);
    return ESP_ERR_INVALID_STATE;
  }
  v = cJSON_GetObjectItem(safety, "safetyAcknowledged");
  if (!v || !cJSON_IsTrue(v)) {
    cJSON_Delete(root);
    return ESP_ERR_INVALID_STATE;
  }
  if (s_batch.target_water_ml <= 0 || !s_batch.gh_id[0]) {
    cJSON_Delete(root);
    return ESP_ERR_INVALID_ARG;
  }
  v = cJSON_GetObjectItem(delivery_plan, "mode");
  if (!v || !cJSON_IsString(v) || !v->valuestring[0]) {
    cJSON_Delete(root);
    return ESP_ERR_INVALID_STATE;
  }
  cp(s_batch.delivery_mode, sizeof(s_batch.delivery_mode), v->valuestring);
  v = cJSON_GetObjectItem(delivery_plan, "targetDeliveredMl");
  if (!v || !cJSON_IsNumber(v) || v->valuedouble <= 0) {
    cJSON_Delete(root);
    return ESP_ERR_INVALID_STATE;
  }
  s_batch.delivery_target_ml = (int32_t)v->valuedouble;
  if (!s_batch.trigger_type[0])
    cp(s_batch.trigger_type, sizeof(s_batch.trigger_type), "MANUAL");
  if (!s_batch.source[0])
    cp(s_batch.source, sizeof(s_batch.source), "UI");

  s_batch.routing_valve_count = 0;
  cJSON *rv_arr = cJSON_GetObjectItem(plan, "routingValves");
  if (!rv_arr)
    rv_arr = cJSON_GetObjectItem(root, "routingValves");
  if (rv_arr && cJSON_IsArray(rv_arr)) {
    for (int i = 0; i < cJSON_GetArraySize(rv_arr) && i < 4; i++) {
      cJSON *vi = cJSON_GetArrayItem(rv_arr, i);
      if (vi && cJSON_IsString(vi) && vi->valuestring[0]) {
        cp(s_batch.routing_valve_ids[s_batch.routing_valve_count++],
           sizeof(s_batch.routing_valve_ids[0]), vi->valuestring);
      }
    }
  }

  cJSON *components = cJSON_GetObjectItem(plan, "components");
  if (!components || !cJSON_IsObject(components)) {
    cp(s_last_rejection_code, sizeof(s_last_rejection_code), "COMPONENTS_MISSING");
    cJSON_Delete(root);
    return ESP_ERR_INVALID_STATE;
  }
  if (!validate_plan_resources(plan, s_batch.gh_id, components)) {
    ESP_LOGW(TAG, "validate_plan_resources failed for GH %s", s_batch.gh_id);
    cp(s_last_rejection_code, sizeof(s_last_rejection_code), "INVALID_PLAN_RESOURCES");
    cJSON_Delete(root);
    return ESP_ERR_INVALID_STATE;
  }
  if (!plan_component_copy(components, "mixingTank", s_batch.mixing_tank_id,
                           sizeof(s_batch.mixing_tank_id), true) ||
      !plan_component_copy(components, "rawWater",
                           s_batch.raw_water_component_id,
                           sizeof(s_batch.raw_water_component_id), true) ||
      !plan_component_copy(components, "rawFlow", s_batch.raw_flow_sensor_id,
                           sizeof(s_batch.raw_flow_sensor_id), true) ||
      !plan_component_copy(components, "level", s_batch.level_sensor_id,
                           sizeof(s_batch.level_sensor_id), true) ||
      !plan_component_copy(components, "deliveryPump", s_batch.delivery_pump_id,
                           sizeof(s_batch.delivery_pump_id), true)) {
    ESP_LOGW(TAG, "Core components copy failed for GH %s", s_batch.gh_id);
    cp(s_last_rejection_code, sizeof(s_last_rejection_code), "REQUIRED_COMPONENT_MISSING");
    cJSON_Delete(root);
    return ESP_ERR_INVALID_STATE;
  }
  /* Enforce that mixing raw water pump is pump_submersible (12V DC), never pump_well (pompa besar) */
  if (strcmp(s_batch.raw_water_component_id, "pump_well") == 0 || !s_batch.raw_water_component_id[0]) {
    hw_component_info_t sub_info;
    if (hardware_registry_find_by_id("pump_submersible", &sub_info) == ESP_OK) {
      ESP_LOGW(TAG, "Re-mapping rawWater component from pump_well to pump_submersible for mixing");
      cp(s_batch.raw_water_component_id, sizeof(s_batch.raw_water_component_id), "pump_submersible");
    }
  }
  if (strcasecmp(s_batch.delivery_mode, "DURATION") != 0 &&
      !plan_component_copy(components, "deliveryFlow",
                           s_batch.delivery_flow_sensor_id,
                           sizeof(s_batch.delivery_flow_sensor_id), true)) {
    cp(s_last_rejection_code, sizeof(s_last_rejection_code), "DELIVERY_FLOW_MISSING");
    cJSON_Delete(root);
    return ESP_ERR_INVALID_STATE;
  }
  if (strcasecmp(s_batch.delivery_mode, "PRESSURE_FLOW") == 0 &&
      !plan_component_copy(components, "pressure", s_batch.pressure_sensor_id,
                           sizeof(s_batch.pressure_sensor_id), true)) {
    cp(s_last_rejection_code, sizeof(s_last_rejection_code), "PRESSURE_SENSOR_MISSING");
    cJSON_Delete(root);
    return ESP_ERR_INVALID_STATE;
  }
  if (s_batch.mixing_duration_sec > 0 &&
      !plan_component_copy(components, "mixingPump", s_batch.mixing_pump_id,
                           sizeof(s_batch.mixing_pump_id), true)) {
    cp(s_last_rejection_code, sizeof(s_last_rejection_code), "MIXING_PUMP_MISSING");
    cJSON_Delete(root);
    return ESP_ERR_INVALID_STATE;
  }

  const char *required_ids[] = {
      s_batch.mixing_tank_id, s_batch.raw_water_component_id,
      s_batch.raw_flow_sensor_id, s_batch.level_sensor_id,
      s_batch.delivery_pump_id};
  for (size_t i = 0; i < sizeof(required_ids) / sizeof(required_ids[0]); i++)
    if (!validate_component_for_gh(required_ids[i], s_batch.gh_id, true)) {
      cp(s_last_rejection_code, sizeof(s_last_rejection_code), "EQUIPMENT_NOT_READY");
      cp(s_last_rejection_component, sizeof(s_last_rejection_component), required_ids[i]);
      cJSON_Delete(root);
      return ESP_ERR_INVALID_STATE;
    }
  if (s_batch.mixing_duration_sec > 0 &&
      !validate_component_for_gh(s_batch.mixing_pump_id, s_batch.gh_id,
                                 false)) {
    cp(s_last_rejection_code, sizeof(s_last_rejection_code), "EQUIPMENT_NOT_READY");
    cp(s_last_rejection_component, sizeof(s_last_rejection_component), s_batch.mixing_pump_id);
    cJSON_Delete(root);
    return ESP_ERR_INVALID_STATE;
  }
  if (strcasecmp(s_batch.delivery_mode, "DURATION") != 0 &&
      !validate_component_for_gh(s_batch.delivery_flow_sensor_id, s_batch.gh_id,
                                 true)) {
    cp(s_last_rejection_code, sizeof(s_last_rejection_code), "EQUIPMENT_NOT_READY");
    cp(s_last_rejection_component, sizeof(s_last_rejection_component), s_batch.delivery_flow_sensor_id);
    cJSON_Delete(root);
    return ESP_ERR_INVALID_STATE;
  }
  if (strcasecmp(s_batch.delivery_mode, "PRESSURE_FLOW") == 0 &&
      !validate_component_for_gh(s_batch.pressure_sensor_id, s_batch.gh_id,
                                 true)) {
    cp(s_last_rejection_code, sizeof(s_last_rejection_code), "EQUIPMENT_NOT_READY");
    cp(s_last_rejection_component, sizeof(s_last_rejection_component), s_batch.pressure_sensor_id);
    cJSON_Delete(root);
    return ESP_ERR_INVALID_STATE;
  }

  /* BYPASS flow sensor calibration (user 2026-10-14): lanjut tanpa cek kalibrasi. */
  if (!s_batch.raw_flow_calibration_id[0]) {
    cp(s_batch.raw_flow_calibration_id, sizeof(s_batch.raw_flow_calibration_id), "flow-cal");
    s_batch.raw_flow_calibration_version = 1;
  }
  /* BYPASS delivery flow calibration (user 2026-10-14): lanjut tanpa cek kalibrasi. */

  cJSON *channels = cJSON_GetObjectItem(plan, "dosingChannels");
  if (!channels || !cJSON_IsArray(channels)) {
    cJSON_Delete(root);
    return ESP_ERR_INVALID_ARG;
  }
  s_batch.channel_count = (uint32_t)cJSON_GetArraySize(channels);
  if (s_batch.channel_count == 0 ||
      s_batch.channel_count > FERT_MAX_DOSING_CHANNELS) {
    cJSON_Delete(root);
    return ESP_ERR_INVALID_SIZE;
  }
  for (uint32_t i = 0; i < s_batch.channel_count; i++) {
    cJSON *x = cJSON_GetArrayItem(channels, (int)i);
    if (!x || !cJSON_IsObject(x)) {
      cJSON_Delete(root);
      return ESP_ERR_INVALID_ARG;
    }
    cJSON *cid = cJSON_GetObjectItem(x, "componentId");
    cJSON *q = cJSON_GetObjectItem(x, "requestedMl");
    if (!q) q = cJSON_GetObjectItem(x, "targetVolumeMl");
    if (!cid || !cJSON_IsString(cid) || !cid->valuestring[0] || !q ||
        !cJSON_IsNumber(q) || q->valuedouble <= 0) {
      cJSON_Delete(root);
      return ESP_ERR_INVALID_ARG;
    }
    for (uint32_t j = 0; j < i; j++)
      if (strcmp(s_batch.channels[j].component_id, cid->valuestring) == 0) {
        cJSON_Delete(root);
        return ESP_ERR_INVALID_STATE;
      }
    if (!validate_component_for_gh(cid->valuestring, s_batch.gh_id, false)) {
      cJSON_Delete(root);
      return ESP_ERR_INVALID_STATE;
    }

    /* Canonical dosing pump rate check aligned with protocol_mixing (Calibration page authority) */
    float rate = 0.0f;
    actuator_id_t fallback_aid = (strcasecmp(cid->valuestring, "pump_dosing_a") == 0 || strcasecmp(cid->valuestring, "dosingA") == 0)
                                 ? ACTUATOR_DOSING_A
                                 : (strcasecmp(cid->valuestring, "pump_dosing_b") == 0 || strcasecmp(cid->valuestring, "dosingB") == 0)
                                 ? ACTUATOR_DOSING_B : ACTUATOR_MAX_COUNT;
    if (calibration_mgr_get_rate_by_component(cid->valuestring, &rate) != ESP_OK || rate <= 0.0f) {
      if (fallback_aid < ACTUATOR_MAX_COUNT) {
        rate = calibration_mgr_get_rate_ml_per_sec(fallback_aid);
      }
    }
    if (rate <= 0.0f) {
      rate = 1.8f;
      ESP_LOGW(TAG, "Dosing pump '%s' uncalibrated: falling back to default %.2f mL/s",
               cid->valuestring, rate);
    }

    cp(s_batch.channels[i].component_id,
       sizeof(s_batch.channels[i].component_id), cid->valuestring);
    s_batch.channels[i].requested_ml = (int32_t)q->valuedouble;
    s_batch.channels[i].rate_ml_sec = rate;
    s_batch.channels[i].calibration_version = 1;
    cp(s_batch.channels[i].calibration_id,
       sizeof(s_batch.channels[i].calibration_id), "cal-rate");
    s_batch.channels[i].runtime_ms =
        (uint32_t)((s_batch.channels[i].requested_ml / rate) * 1000.0f + 0.5f);
    if (s_batch.channels[i].runtime_ms == 0) {
      s_batch.channels[i].runtime_ms = 1;
    }
    if (s_batch.max_dosing_runtime_sec > 0 &&
        s_batch.channels[i].runtime_ms > s_batch.max_dosing_runtime_sec * 1000U) {
      cJSON_Delete(root);
      return ESP_ERR_INVALID_STATE;
    }
  }
  cJSON *recipe = cJSON_GetObjectItem(plan, "recipe");
  if (recipe && cJSON_IsObject(recipe) && !cJSON_IsNull(recipe)) {
    cJSON *rid = cJSON_GetObjectItem(recipe, "recipeId"),
          *rv = cJSON_GetObjectItem(recipe, "version"),
          *rs = cJSON_GetObjectItem(recipe, "snapshot");
    if (rid && cJSON_IsString(rid) && rid->valuestring[0]) {
      if (s_batch.recipe_id[0] &&
          strcmp(s_batch.recipe_id, rid->valuestring) != 0) {
        cJSON_Delete(root);
        return ESP_ERR_INVALID_STATE;
      }
      cp(s_batch.recipe_id, sizeof(s_batch.recipe_id), rid->valuestring);
      if (rv && cJSON_IsNumber(rv))
        s_batch.recipe_version = (uint32_t)rv->valuedouble;
      if (rs && cJSON_IsObject(rs)) {
        char *snap = cJSON_PrintUnformatted(rs);
        if (snap) {
          cp(s_batch.recipe_snapshot_json, sizeof(s_batch.recipe_snapshot_json),
             snap);
          free(snap);
        }
      }
    }
  } else {
    s_batch.recipe_id[0] = '\0';
    s_batch.recipe_version = 0;
    s_batch.recipe_snapshot_json[0] = '\0';
  }
  char *plan_json = cJSON_PrintUnformatted(plan);
  if (plan_json) {
    cp(s_batch.execution_plan_json, sizeof(s_batch.execution_plan_json),
       plan_json);
    free(plan_json);
  } else {
    cJSON_Delete(root);
    return ESP_ERR_NO_MEM;
  }
  cJSON_Delete(root);
  return ESP_OK;
#undef STRF
}

static void task(void *arg) {
  (void)arg;
  // RC-7: Register to Task WDT for diagnostics.
  esp_task_wdt_add(NULL);
  while (1) {
    esp_task_wdt_reset(); // RC-7: Feed WDT each iteration

    // UNIFIED CHECKPOINT: Checkpoint triggered every 3 seconds during active processes
    uint32_t now_tick = now_ms();
    if (active_run_state(s_state)) {
      if (s_state != s_last_checkpoint_state || (now_tick - s_last_checkpoint_ms >= 3000U)) {
        s_last_checkpoint_ms = now_tick;
        s_last_checkpoint_state = s_state;
        fertigation_mgr_save_checkpoint();
      }
    } else if (s_state != s_last_checkpoint_state) {
      s_last_checkpoint_state = s_state;
      fertigation_mgr_save_checkpoint();
    }
    if (active_run_state(s_state) &&
        (safety_monitor_has_fault() || actuator_hal_is_emergency_stopped())) {
      if (actuator_hal_is_emergency_stopped()) {
        (void)event_mgr_log_command(
            LOG_LEVEL_ERROR, "EMERGENCY_STOP",
            "Emergency stop engaged during fertigation execution.",
            s_batch.run_id, s_batch.complex_id, s_batch.gh_id, NULL, NULL,
            s_batch.configuration_version);
      }
      stop_all();
      s_run_end_ms = wallclock_ms();
      s_state = FERT_STATE_INTERRUPTED;
      persist_run("SAFETY", "e_stop");
      vTaskDelay(pdMS_TO_TICKS(250));
      continue;
    }
    /* Watchdog max-runtime hanya untuk batch yang sedang berjalan.
     * State terminal (FAULTED/ABORTED/INTERRUPTED) dan RECOVERY_HOLD
     * dikecualikan: tanpa ini, sekali FAULTED maka tiap iterasi loop
     * memicu MAX_RUNTIME_EXCEEDED lagi (~3x/detik, livelock) karena
     * s_run_start_ms tidak pernah di-reset dan switch tidak punya
     * case FERT_STATE_FAULTED. */
    if (s_state != FERT_STATE_IDLE && s_state != FERT_STATE_PRECHECK &&
        s_state != FERT_STATE_COMPLETE && s_state != FERT_STATE_FAULTED &&
        s_state != FERT_STATE_ABORTED && s_state != FERT_STATE_INTERRUPTED &&
        s_state != FERT_STATE_RECOVERY_HOLD && s_batch.max_runtime_sec > 0 &&
        s_run_start_ms > 0) {
      int64_t elapsed_run_wall = wallclock_ms();
      if (elapsed_run_wall > 0 &&
          elapsed_run_wall - s_run_start_ms >
              ((int64_t)s_batch.max_runtime_sec * 1000LL)) {
        stop_all();
        s_state = FERT_STATE_FAULTED;
        clear_recovery();
        mixing_pool_delete();
        s_run_end_ms = elapsed_run_wall;
        persist_run("MAX_RUNTIME_EXCEEDED", s_batch.mixing_pump_id[0] ? s_batch.mixing_pump_id : "pump_mixing");
        vTaskDelay(pdMS_TO_TICKS(250));
        continue;
      }
    }
    switch (s_state) {
    case FERT_STATE_PRECHECK:
      /* PRECHECK DIHAPUS (user 2026-10-14): samakan dengan test mixing.
       * Langsung jalan tanpa validasi. */
      {
        /* BYPASS flow counter (perintah user 2026-10-14): jangan fault bila
         * pembacaan accumulated_ml gagal. Flow meter terpasang, tapi cek
         * peripheral tidak boleh memblokir mixing. Baca best-effort,
         * gagal = pakai 0 dan lanjut. Konsekuensi: volume terukur jadi
         * estimasi berbasis waktu, proteksi no-flow dari flow meter nonaktif. */
        s_raw_start_ml = 0;
        s_delivery_start_ml = 0;
        (void)sensor_hal_get_component_accumulated_ml(
            s_batch.raw_flow_sensor_id, &s_raw_start_ml);
        if (strcasecmp(s_batch.delivery_mode, "DURATION") != 0) {
          (void)sensor_hal_get_component_accumulated_ml(
              s_batch.delivery_flow_sensor_id, &s_delivery_start_ml);
        }
        (void)event_mgr_log_command(LOG_LEVEL_INFO, "MIXING_STARTED",
                                    "Fertigation mixing phase started.",
                                    s_batch.run_id, s_batch.complex_id,
                                    s_batch.gh_id, s_batch.mixing_tank_id,
                                    NULL, s_batch.configuration_version);
        (void)event_mgr_log_command(
            LOG_LEVEL_INFO, "FILL_STARTED", "Raw water filling initiated.",
            s_batch.run_id, s_batch.complex_id, s_batch.gh_id,
            s_batch.raw_water_component_id, NULL,
            s_batch.configuration_version);
        transition(FERT_STATE_MIXING);
      }
      break;
    case FERT_STATE_MIXING: {
      if (!s_mixing_worker_running && !s_mixing_worker_done) {
        /* Acquire and open routing valves if configured */
        for (uint32_t i = 0; i < s_batch.routing_valve_count; i++) {
          if (s_batch.routing_valve_ids[i][0]) {
            if (actuator_hal_acquire_component(s_batch.routing_valve_ids[i],
                                               ACTUATOR_OWNER_FERTIGATION) !=
                    ESP_OK ||
                actuator_hal_request_component(s_batch.routing_valve_ids[i], true,
                                               ACTUATOR_SOURCE_FERTIGATION,
                                               "fertigation_route_open") != ESP_OK) {
              stop_all();
              s_state = FERT_STATE_FAULTED;
        clear_recovery();
        mixing_pool_delete();
              s_run_end_ms = wallclock_ms();
              persist_run("ROUTING_VALVE_ACTUATOR_REJECTED", s_batch.routing_valve_ids[0]);
              break;
            }
          }
        }
        if (s_state == FERT_STATE_FAULTED)
          break;

        /* Log fill started event */
        (void)event_mgr_log_command(
            LOG_LEVEL_INFO, "FILL_STARTED", "Raw water filling initiated.",
            s_batch.run_id, s_batch.complex_id, s_batch.gh_id,
            s_batch.raw_water_component_id, NULL,
            s_batch.configuration_version);

        /* Build protocol_mixing configuration for worker */
        memset(&s_mixing_worker_cfg, 0, sizeof(s_mixing_worker_cfg));
        cp(s_mixing_worker_cfg.raw_water_component_id, sizeof(s_mixing_worker_cfg.raw_water_component_id),
           s_batch.raw_water_component_id);
        cp(s_mixing_worker_cfg.raw_flow_sensor_id, sizeof(s_mixing_worker_cfg.raw_flow_sensor_id),
           s_batch.raw_flow_sensor_id);
        cp(s_mixing_worker_cfg.mixing_pump_id, sizeof(s_mixing_worker_cfg.mixing_pump_id),
           s_batch.mixing_pump_id);
        s_mixing_worker_cfg.raw_water_target_ml = (uint32_t)s_batch.target_water_ml;
        s_mixing_worker_cfg.threshold_percent = s_batch.raw_water_start_threshold_percent;
        s_mixing_worker_cfg.post_mix_duration_sec = s_batch.mixing_duration_sec;
        s_mixing_worker_cfg.channel_count = s_batch.channel_count < MAX_MIXING_DOSING_CHANNELS
                                    ? s_batch.channel_count
                                    : MAX_MIXING_DOSING_CHANNELS;
        for (uint32_t i = 0; i < s_mixing_worker_cfg.channel_count; i++) {
          cp(s_mixing_worker_cfg.channels[i].component_id,
             sizeof(s_mixing_worker_cfg.channels[i].component_id),
             s_batch.channels[i].component_id);
          s_mixing_worker_cfg.channels[i].target_volume_ml =
              s_batch.channels[i].requested_ml > 0
                  ? (uint32_t)s_batch.channels[i].requested_ml
                  : 0;
        }
        s_mixing_worker_cfg.is_test = false;
        s_mixing_worker_cfg.resume_from_pool = s_resume_from_pool;
        s_resume_from_pool = false;
        cp(s_mixing_worker_cfg.batch_id, sizeof(s_mixing_worker_cfg.batch_id), s_batch.run_id);
        cp(s_mixing_worker_cfg.complex_id, sizeof(s_mixing_worker_cfg.complex_id), s_batch.complex_id);
        cp(s_mixing_worker_cfg.gh_id, sizeof(s_mixing_worker_cfg.gh_id), s_batch.gh_id);
        cp(s_mixing_worker_cfg.recipe_id, sizeof(s_mixing_worker_cfg.recipe_id), s_batch.recipe_id);
        s_mixing_worker_cfg.abort_check = mixing_abort_check_hook;
        s_mixing_worker_cfg.pause_check = mixing_pause_check_hook;
        s_mixing_worker_cfg.tick_cb = mixing_tick_checkpoint_hook;

        s_mixing_abort_requested = false;
        s_mixing_pause_requested = false;
        s_mixing_worker_done = false;
        s_mixing_worker_running = true;

        BaseType_t ret = xTaskCreatePinnedToCore(
            mixing_worker_task, "fert_mix", 12288, NULL, 5,
            &s_mixing_worker_handle, 1);
        if (ret != pdPASS) {
            s_mixing_worker_running = false;
            s_mixing_worker_handle = NULL;
            stop_all();
            s_state = FERT_STATE_FAULTED;
        clear_recovery();
        mixing_pool_delete();
            s_run_end_ms = wallclock_ms();
            persist_run("MIXING_WORKER_SPAWN_FAILED", "esp32_rtos");
            break;
        }
        break; // Return immediately from switch so delivery monitor loop runs!
      }

      if (s_mixing_worker_running && !s_mixing_worker_done) {
        // Mixing worker is running in background; delivery monitor loop continues operating
        break;
      }

      if (s_mixing_worker_done) {
        s_mixing_worker_running = false;
        s_mixing_worker_done = false;
        mixing_result_t mres = s_mixing_worker_result;

        /* Close and release routing valves */
        for (uint32_t i = 0; i < s_batch.routing_valve_count; i++) {
          if (s_batch.routing_valve_ids[i][0]) {
            actuator_hal_request_component(s_batch.routing_valve_ids[i], false,
                                           ACTUATOR_SOURCE_FERTIGATION,
                                           "fertigation_route_close");
            actuator_hal_release_component(s_batch.routing_valve_ids[i],
                                           ACTUATOR_OWNER_FERTIGATION);
          }
        }

        /* Store observed dosing runtimes for record keeping & telemetry */
        for (uint32_t i = 0;
             i < s_batch.channel_count && i < FERT_MAX_DOSING_CHANNELS; i++) {
          s_dosing_runtime_observed_ms[i] = mres.channels[i].actual_runtime_ms;
        }

        if (mres.status == MIXING_RESULT_SUCCESS) {
          (void)event_mgr_log_command(LOG_LEVEL_INFO, "MIXING_COMPLETED",
                                      "Nutrient solution mixing completed.",
                                      s_batch.run_id, s_batch.complex_id,
                                      s_batch.gh_id, s_batch.mixing_pump_id, NULL,
                                      s_batch.configuration_version);
          (void)event_mgr_log_command(
              LOG_LEVEL_INFO, "MIX_READY",
              "Nutrient solution prepared and ready for delivery.",
              s_batch.run_id, s_batch.complex_id, s_batch.gh_id,
              s_batch.mixing_tank_id, NULL, s_batch.configuration_version);

          /* Transfer completed preparation into persistent per-GH delivery slot */
          delivery_slot_t *slot = NULL;
          for (size_t s = 0; s < FERT_MAX_DELIVERY_SLOTS; s++) {
            if (s_delivery_slots[s].occupied &&
                strcasecmp(s_delivery_slots[s].gh_id, s_batch.gh_id) == 0) {
              slot = &s_delivery_slots[s];
              break;
            }
          }
          if (!slot) {
            for (size_t s = 0; s < FERT_MAX_DELIVERY_SLOTS; s++) {
              if (!s_delivery_slots[s].occupied) {
                slot = &s_delivery_slots[s];
                break;
              }
            }
          }
          if (slot) {
            memset(slot, 0, sizeof(*slot));
            slot->occupied = true;
            slot->state = DELIVERY_SLOT_READY_TO_SEND;
            cp(slot->gh_id, sizeof(slot->gh_id), s_batch.gh_id);
            cp(slot->occurrence_id, sizeof(slot->occurrence_id),
               s_batch.occurrence_id);
            cp(slot->batch_id, sizeof(slot->batch_id),
               s_batch.batch_id[0] ? s_batch.batch_id : s_batch.run_id);
            cp(slot->run_id, sizeof(slot->run_id), s_batch.run_id);
            cp(slot->schedule_id, sizeof(slot->schedule_id), s_batch.schedule_id);
            cp(slot->delivery_pump_id, sizeof(slot->delivery_pump_id),
               s_batch.delivery_pump_id);
            cp(slot->delivery_flow_sensor_id,
               sizeof(slot->delivery_flow_sensor_id),
               s_batch.delivery_flow_sensor_id);
            cp(slot->mixing_pump_id, sizeof(slot->mixing_pump_id),
               s_batch.mixing_pump_id);
            slot->agitation_active = false;
            slot->agitation_start_ms = 0;
            cp(slot->level_sensor_id, sizeof(slot->level_sensor_id),
               s_batch.level_sensor_id);
            cp(slot->delivery_mode, sizeof(slot->delivery_mode),
               s_batch.delivery_mode);
            slot->delivery_target_ml = s_batch.delivery_target_ml;
            slot->delivery_duration_sec = s_batch.delivery_duration_sec;
            slot->delivery_timeout_sec = s_batch.delivery_timeout_sec;
            slot->configuration_version = s_batch.configuration_version;
            cp(slot->complex_id, sizeof(slot->complex_id), s_batch.complex_id);
            delivery_slot_note_state(slot);
          }

          s_run_end_ms = wallclock_ms();
          persist_run(NULL, NULL);
          transition(FERT_STATE_IDLE);
        } else if (mres.status == MIXING_RESULT_PAUSED) {
          stop_all();
          s_state = FERT_STATE_RECOVERY_HOLD;
          (void)event_mgr_log_command(
              LOG_LEVEL_INFO, "FERTIGATION_PAUSED",
              "Fertigation mixing paused by operator; holding in safe state.",
              s_batch.run_id, s_batch.complex_id, s_batch.gh_id, NULL, NULL,
              s_batch.configuration_version);
        } else {
          stop_all();
          s_state = (mres.status == MIXING_RESULT_EMERGENCY_STOP)
                        ? FERT_STATE_INTERRUPTED
                        : FERT_STATE_FAULTED;
          s_run_end_ms = wallclock_ms();

          const char *failing_comp = NULL;
          if (mres.status == MIXING_RESULT_RAW_WATER_NO_FLOW ||
              mres.status == MIXING_RESULT_RAW_WATER_TIMEOUT ||
              mres.status == MIXING_RESULT_RAW_WATER_SENSOR_ERROR) {
            failing_comp = s_batch.raw_water_component_id[0]
                               ? s_batch.raw_water_component_id
                               : "pump_submersible";
          } else if (mres.status == MIXING_RESULT_DOSING_TIMEOUT ||
                     mres.status == MIXING_RESULT_DOSING_ERROR ||
                     mres.status == MIXING_RESULT_CALIBRATION_MISSING) {
            for (uint32_t c = 0; c < mres.channel_count; c++) {
              if (!mres.channels[c].completed && mres.channels[c].component_id[0]) {
                failing_comp = mres.channels[c].component_id;
                break;
              }
            }
            if (!failing_comp && s_batch.channel_count > 0) {
              failing_comp = s_batch.channels[0].component_id;
            }
          } else if (mres.status == MIXING_RESULT_EMERGENCY_STOP) {
            failing_comp = "e_stop";
          } else if (s_batch.mixing_pump_id[0]) {
            failing_comp = s_batch.mixing_pump_id;
          }

          persist_run(mres.error_code, failing_comp);
        }
        break;
      }
      break;
    }
    case FERT_STATE_COMPLETE:
      stop_all();
      s_run_end_ms = wallclock_ms();
      persist_run(NULL, NULL);
      transition(FERT_STATE_IDLE);
      break;
    default:
      break;
    }

    /* Decoupled Parallel Multi-GH Delivery Monitor */
    if (xSemaphoreTake(s_mutex, pdMS_TO_TICKS(50)) == pdTRUE) {
      for (size_t s = 0; s < FERT_MAX_DELIVERY_SLOTS; s++) {
        delivery_slot_t *slot = &s_delivery_slots[s];
        if (!slot->occupied || slot->state != DELIVERY_SLOT_DISTRIBUTING) {
          continue;
        }
        uint32_t elapsed = now_ms() - slot->delivery_start_ms;

        // 1. Emergency stop check
        if (safety_monitor_has_fault() || actuator_hal_is_emergency_stopped()) {
          slot_stop_all_actuators(slot);
          slot->state = DELIVERY_SLOT_FAULTED;
          delivery_slot_note_state(slot);
          cp(slot->fault, sizeof(slot->fault), "EMERGENCY_STOP");
          slot->completed_at_ms = wallclock_ms();
          (void)event_mgr_log_command(
              LOG_LEVEL_ERROR, "DELIVERY_FAULT",
              "Delivery faulted due to emergency stop / safety trip.",
              slot->run_id, slot->complex_id, slot->gh_id,
              slot->delivery_pump_id, NULL, slot->configuration_version);
          continue;
        }

        // 2. Terminal completion: Lower float dry level switch (Authoritative MVP-1 normal completion)
        bool float_is_dry = false;
        bool float_sensor_valid = false;
        if (slot->level_sensor_id[0]) {
          hw_component_info_t linfo;
          if (hardware_registry_find_by_id(slot->level_sensor_id, &linfo) == ESP_OK &&
              linfo.wiring.gpio >= 0) {
            float_is_dry = (gpio_get_level(linfo.wiring.gpio) == FLOAT_LEVEL_DRY);
            float_sensor_valid = true;
          } else {
            // Level sensor ID configured but GPIO unmapped; for single GH / GH-01, use primary float
            if (strcasecmp(slot->gh_id, "GH-01") == 0 || strcasecmp(slot->gh_id, "GH-1") == 0) {
              float_is_dry = (gpio_get_level(PIN_IN_FLOAT_LOWER) == FLOAT_LEVEL_DRY);
              float_sensor_valid = true;
            }
          }
        } else {
          // No explicit level sensor in slot: fallback to primary lower float for single GH / default
          if (strcasecmp(slot->gh_id, "GH-01") == 0 || strcasecmp(slot->gh_id, "GH-1") == 0 ||
              s_today_run_count == 0) {
            float_is_dry = (gpio_get_level(PIN_IN_FLOAT_LOWER) == FLOAT_LEVEL_DRY);
            float_sensor_valid = true;
          }
        }

        if (!float_sensor_valid) {
          slot_stop_all_actuators(slot);
          slot->state = DELIVERY_SLOT_FAULTED;
          delivery_slot_note_state(slot);
          cp(slot->fault, sizeof(slot->fault), "LEVEL_SENSOR_UNAVAILABLE");
          slot->completed_at_ms = wallclock_ms();
          (void)event_mgr_log_command(
              LOG_LEVEL_ERROR, "DELIVERY_FAULT",
              "Delivery faulted: lower level float sensor unavailable.",
              slot->run_id, slot->complex_id, slot->gh_id,
              slot->delivery_pump_id, NULL, slot->configuration_version);
          continue;
        }

        if (float_is_dry) {
          slot_stop_all_actuators(slot);
          uint32_t current = 0;
          if (slot->delivery_flow_sensor_id[0] &&
              sensor_hal_get_component_accumulated_ml(
                  slot->delivery_flow_sensor_id, &current) == ESP_OK) {
            int32_t delivered = (int32_t)(current - slot->delivery_start_ml);
            if (delivered > 0) {
              s_today_delivered_ml += (uint32_t)delivered;
            }
          }
          (void)event_mgr_log_command(LOG_LEVEL_INFO, "FERTIGATION_DELIVERED",
                                      "Fertigation delivery completed upon "
                                      "lower level boundary sensor trip.",
                                      slot->run_id, slot->complex_id,
                                      slot->gh_id, slot->delivery_pump_id,
                                      slot->delivery_flow_sensor_id[0] ? slot->delivery_flow_sensor_id : NULL,
                                      slot->configuration_version);
          (void)event_mgr_log_command(
              LOG_LEVEL_INFO, "DELIVERY_COMPLETED",
              "Delivery completed upon lower level boundary sensor trip.",
              slot->run_id, slot->complex_id, slot->gh_id,
              slot->delivery_pump_id,
              slot->delivery_flow_sensor_id[0] ? slot->delivery_flow_sensor_id : NULL,
              slot->configuration_version);
          slot->state = DELIVERY_SLOT_COMPLETE;
          delivery_slot_note_state(slot);
          slot->completed_at_ms = wallclock_ms();
          s_today_run_count++;
          continue;
        }

        // 3. Duration mode completion
        if (strcasecmp(slot->delivery_mode, "DURATION") == 0) {
          if (slot->delivery_duration_sec > 0 &&
              elapsed >= slot->delivery_duration_sec * 1000U) {
            slot_stop_all_actuators(slot);
            (void)event_mgr_log_command(LOG_LEVEL_INFO, "FERTIGATION_DELIVERED",
                                        "Delivery completed by duration.",
                                        slot->run_id, slot->complex_id,
                                        slot->gh_id, slot->delivery_pump_id,
                                        NULL, slot->configuration_version);
            (void)event_mgr_log_command(LOG_LEVEL_INFO, "DELIVERY_COMPLETED",
                                        "Delivery completed by duration.",
                                        slot->run_id, slot->complex_id,
                                        slot->gh_id, slot->delivery_pump_id,
                                        NULL, slot->configuration_version);
            slot->state = DELIVERY_SLOT_COMPLETE;
          delivery_slot_note_state(slot);
            slot->completed_at_ms = wallclock_ms();
            s_today_run_count++;
            continue;
          }
        } else {
          // Flow mode
          sensor_component_sample_t flow = {0};
          bool flow_ok = sensor_hal_get_component_sample(
                             slot->delivery_flow_sensor_id, &flow) == ESP_OK &&
                         flow.state == SENSOR_STATE_VALID && flow.has_value;
          if (!flow_ok) {
            if (slot->delivery_duration_sec > 0) {
              if (elapsed >= slot->delivery_duration_sec * 1000U) {
                slot_stop_all_actuators(slot);
                (void)event_mgr_log_command(LOG_LEVEL_INFO, "FERTIGATION_DELIVERED",
                                            "Delivery completed by duration fallback.",
                                            slot->run_id, slot->complex_id,
                                            slot->gh_id, slot->delivery_pump_id,
                                            NULL, slot->configuration_version);
                (void)event_mgr_log_command(LOG_LEVEL_INFO, "DELIVERY_COMPLETED",
                                            "Delivery completed by duration fallback.",
                                            slot->run_id, slot->complex_id,
                                            slot->gh_id, slot->delivery_pump_id,
                                            NULL, slot->configuration_version);
                slot->state = DELIVERY_SLOT_COMPLETE;
                delivery_slot_note_state(slot);
                slot->completed_at_ms = wallclock_ms();
                s_today_run_count++;
                continue;
              }
              continue;
            }
            slot_stop_all_actuators(slot);
            slot->state = DELIVERY_SLOT_FAULTED;
          delivery_slot_note_state(slot);
            cp(slot->fault, sizeof(slot->fault),
               "DELIVERY_FLOW_SENSOR_NOT_VALID");
            slot->completed_at_ms = wallclock_ms();
            continue;
          }
          if (elapsed > 5000 && flow.value <= 0.0001f) {
            if (slot->delivery_duration_sec > 0) {
              if (elapsed >= slot->delivery_duration_sec * 1000U) {
                slot_stop_all_actuators(slot);
                (void)event_mgr_log_command(LOG_LEVEL_INFO, "FERTIGATION_DELIVERED",
                                            "Delivery completed by duration fallback.",
                                            slot->run_id, slot->complex_id,
                                            slot->gh_id, slot->delivery_pump_id,
                                            NULL, slot->configuration_version);
                (void)event_mgr_log_command(LOG_LEVEL_INFO, "DELIVERY_COMPLETED",
                                            "Delivery completed by duration fallback.",
                                            slot->run_id, slot->complex_id,
                                            slot->gh_id, slot->delivery_pump_id,
                                            NULL, slot->configuration_version);
                slot->state = DELIVERY_SLOT_COMPLETE;
                delivery_slot_note_state(slot);
                slot->completed_at_ms = wallclock_ms();
                s_today_run_count++;
                continue;
              }
              continue;
            }
            (void)event_mgr_log_command(LOG_LEVEL_ERROR, "FLOW_FAULT",
                                        "Delivery pump is active but flow "
                                        "sensor reads zero (flow fault).",
                                        slot->run_id, slot->complex_id,
                                        slot->gh_id, slot->delivery_pump_id,
                                        slot->delivery_flow_sensor_id,
                                        slot->configuration_version);
            slot_stop_all_actuators(slot);
            slot->state = DELIVERY_SLOT_FAULTED;
          delivery_slot_note_state(slot);
            cp(slot->fault, sizeof(slot->fault), "FLOW_FAULT");
            slot->completed_at_ms = wallclock_ms();
            continue;
          }
          uint32_t current = 0;
          if (sensor_hal_get_component_accumulated_ml(
                  slot->delivery_flow_sensor_id, &current) == ESP_OK) {
            int32_t delivered = (int32_t)(current - slot->delivery_start_ml);
            // Authoritative MVP-1 rule: Target volume is continuously tracked via flow meter telemetry,
            // but does NOT independently terminate normal delivery before the lower-level float switch
            // triggers FLOAT_LEVEL_DRY.
            if (delivered >= slot->delivery_target_ml) {
              ESP_LOGD(TAG, "Delivery target volume reached (%ld / %ld mL), continuing until lower float dry",
                       (long)delivered, (long)slot->delivery_target_ml);
            }
          }
        }

        // 4. Maximum runtime timeout check (hard safety cutoff: 1 hour default)
        uint32_t max_runtime_sec = slot->delivery_timeout_sec > 0 ? slot->delivery_timeout_sec : 3600U;
        if (elapsed >= max_runtime_sec * 1000U) {
          slot_stop_all_actuators(slot);
          (void)event_mgr_log_command(
              LOG_LEVEL_ERROR, "DELIVERY_TIMEOUT", "Delivery timeout exceeded.",
              slot->run_id, slot->complex_id, slot->gh_id,
              slot->delivery_pump_id, NULL, slot->configuration_version);
          slot->state = DELIVERY_SLOT_FAULTED;
          delivery_slot_note_state(slot);
          cp(slot->fault, sizeof(slot->fault), "DELIVERY_TIMEOUT");
          slot->completed_at_ms = wallclock_ms();
          continue;
        }
      }
      xSemaphoreGive(s_mutex);
    }
    vTaskDelay(pdMS_TO_TICKS(200));
  }
}

static void scan_today_runs_from_storage(void) {
  const char *path = microsd_hal_is_mounted()
                         ? "/sdcard/fertigation_runs.jsonl"
                         : "/spiffs/fertigation_runs.jsonl";
  FILE *f = fopen(path, "r");
  if (!f)
    return;
  time_t now_t = time(NULL);
  struct tm ti_now;
  localtime_r(&now_t, &ti_now);
  char today_str[16];
  strftime(today_str, sizeof(today_str), "%Y-%m-%d", &ti_now);

  char line[512];
  while (fgets(line, sizeof(line), f)) {
    if (strstr(line, today_str)) {
      char *del_ptr = strstr(line, "\"actualDeliveredMl\":");
      if (del_ptr) {
        uint32_t ml = (uint32_t)strtoul(del_ptr + 20, NULL, 10);
        s_today_run_count++;
        s_today_delivered_ml += ml;
      }
    }
  }
  fclose(f);
  s_today_fert_day = ti_now.tm_yday;
}

// PATCH-13: unconditional one-shot boot reclaim of the recovery NVS namespace.
// (Replaces PATCH-12's probe: a 1-byte probe cannot detect "no room for a real
// 4.6KB write", and nvs_get_stats cannot detect "no free pages".) Called once
// at init AFTER restore_recovery() loaded checkpoints into RAM. Every key here
// is a recovery checkpoint; persist_run rewrites fresh state on the next state
// change, and a missing checkpoint at boot is already handled gracefully
// (SCHEDULE_SKIPPED). The erase is idempotent — on a healthy NVS it is a cheap
// no-op commit. WiFi, calibration and scheduler namespaces are untouched.
// Always logs, so the field log proves it ran.
static void reclaim_recovery_nvs(void) {
  nvs_handle_t h;
  if (nvs_open(FERT_RECOVERY_NS, NVS_READWRITE, &h) != ESP_OK)
    return;
  (void)nvs_erase_key(h, FERT_RECOVERY_KEY);
  for (int i = 0; i < FERT_MAX_PREPARATION_SLOTS; i++) {
    char k[24];
    snprintf(k, sizeof(k), FERT_RECOVERY_KEY_FMT, i);
    (void)nvs_erase_key(h, k);
  }
  esp_err_t err = nvs_commit(h);
  nvs_close(h);
  nvs_stats_t st;
  if (nvs_get_stats("nvs", &st) == ESP_OK) {
    ESP_LOGI(TAG, "NVS recovery reclaim: commit=%s free=%u/%u entries",
             esp_err_to_name(err), (unsigned)st.free_entries,
             (unsigned)st.total_entries);
  } else if (err != ESP_OK) {
    ESP_LOGW(TAG, "NVS recovery reclaim commit failed (%s)",
             esp_err_to_name(err));
  }
}

esp_err_t fertigation_mgr_init(void) {
  if (s_mutex)
    return ESP_OK;
  s_mutex = xSemaphoreCreateMutex();
  if (!s_mutex)
    return ESP_ERR_NO_MEM;
  s_state = FERT_STATE_IDLE;
  (void)restore_recovery();
  restore_delivery_slot();
  reclaim_recovery_nvs();
  scan_today_runs_from_storage();
  if (s_state == FERT_STATE_RECOVERY_HOLD)
    (void)event_mgr_log_command(
        LOG_LEVEL_WARNING, "FERTIGATION_RECOVERY_HOLD",
        "A previously running fertigation was interrupted by reboot and is "
        "held for explicit operator disposition.",
        s_batch.run_id, s_batch.complex_id, s_batch.gh_id, NULL, NULL,
        s_batch.configuration_version);
  /*
   * This task persists recovery and terminal events to SPIFFS. Keep its stack
   * in internal RAM because flash writes disable caches and cannot safely run
   * with a PSRAM-backed task stack.
   */
  xTaskCreatePinnedToCore(task, "fert_mgr", 10240, NULL, 5, NULL, 1);
  return ESP_OK;
}
esp_err_t fertigation_mgr_start_from_json(const char *json_payload) {
  // TODO(E-C2 / MIXING_FERTIGATION_OPERATIONAL_MODEL.md §10): Currently the
  // preparation pipeline (PRECHECK → FILLING → DOSING → FINAL_MIXING →
  // MIX_READY → DELIVERY) is fully serialized via a single global s_batch /
  // s_state. Per spec, only the DOSING phase should be serialized across GHs
  // (central dosing pumps are shared); FILLING / FINAL_MIXING / MIX_READY /
  // DELIVERY should run in parallel per-GH because each GH has its own
  // mixing tank, mixing pump, and distribution pump.
  //
  // The scheduler's s_dosing_queue already serializes submission, so multi-GH
  // schedules DO execute correctly — just sequentially through the entire
  // pipeline. Refactoring to parallel preparation requires converting
  // s_batch / s_state / s_phase_ts / s_dosing_start_ms / s_raw_start_ml /
  // s_delivery_start_ml into a per-GH preparation_slot_t array of size
  // FERT_MAX_PREPARATION_SLOTS, with a separate dosing_mutex that gates only
  // the DOSING phase. This is a non-trivial refactor deferred to a follow-up
  // safe-point.
  if (!s_mutex || !json_payload)
    return ESP_ERR_INVALID_ARG;
  if (xSemaphoreTake(s_mutex, portMAX_DELAY) != pdTRUE)
    return ESP_FAIL;
  if (s_state != FERT_STATE_IDLE || s_mixing_worker_running) {
    xSemaphoreGive(s_mutex);
    return ESP_ERR_INVALID_STATE;
  }
  esp_err_t e = parse_payload(json_payload);
  if (e == ESP_OK) {
    /* Anti-double-dosing check: Verify tank for this GH does not already contain a ready/distributing batch */
    for (size_t i = 0; i < FERT_MAX_DELIVERY_SLOTS; i++) {
      if (s_delivery_slots[i].occupied &&
          (s_delivery_slots[i].state == DELIVERY_SLOT_READY_TO_SEND ||
           s_delivery_slots[i].state == DELIVERY_SLOT_DISTRIBUTING) &&
          strcasecmp(s_delivery_slots[i].gh_id, s_batch.gh_id) == 0) {
        ESP_LOGW(TAG, "Anti-Double-Dosing: GH %s already has prepared batch %s (slot state %d)! Rejecting new mixing batch.",
                 s_batch.gh_id, s_delivery_slots[i].batch_id, (int)s_delivery_slots[i].state);
        cp(s_last_rejection_code, sizeof(s_last_rejection_code), "TANK_ALREADY_PREPARED");
        xSemaphoreGive(s_mutex);
        return ESP_ERR_INVALID_STATE;
      }
    }
    s_run_start_ms = wallclock_ms();
    s_run_end_ms = 0;
    memset(s_phase_ts, 0, sizeof(s_phase_ts));
    memset(s_dosing_runtime_observed_ms, 0,
           sizeof(s_dosing_runtime_observed_ms));
    transition(FERT_STATE_PRECHECK);
    (void)event_mgr_log_command(
        LOG_LEVEL_INFO, "MIXING_CREATED", "Fertigation batch created.",
        s_batch.run_id, s_batch.complex_id, s_batch.gh_id,
        s_batch.mixing_tank_id[0] ? s_batch.mixing_tank_id
                                  : s_batch.delivery_pump_id,
        NULL, s_batch.configuration_version);
  }
  xSemaphoreGive(s_mutex);
  return e;
}
esp_err_t fertigation_mgr_cancel_batch(void) {
  if (!s_mutex)
    return ESP_ERR_INVALID_STATE;
  if (xSemaphoreTake(s_mutex, portMAX_DELAY) != pdTRUE)
    return ESP_FAIL;
  if (s_state != FERT_STATE_IDLE || s_mixing_worker_running) {
    s_mixing_abort_requested = true;
    (void)event_mgr_log_command(LOG_LEVEL_WARNING, "BATCH_CANCELLED",
                                "Fertigation batch cancelled by operator.",
                                s_batch.run_id, s_batch.complex_id,
                                s_batch.gh_id, NULL, NULL,
                                s_batch.configuration_version);
    stop_all();
    if (s_state == FERT_STATE_RECOVERY_HOLD) {
      clear_recovery();
      s_state = FERT_STATE_ABORTED;
    } else {
      s_state = FERT_STATE_ABORTED;
      s_run_end_ms = wallclock_ms();
      persist_run("OPERATOR_ABORT", "operator");
    }
    s_state = FERT_STATE_IDLE;
  }
  xSemaphoreGive(s_mutex);
  return ESP_OK;
}

esp_err_t fertigation_mgr_pause(void) {
  if (!s_mutex)
    return ESP_ERR_INVALID_STATE;
  if (xSemaphoreTake(s_mutex, portMAX_DELAY) != pdTRUE)
    return ESP_FAIL;
  if (s_state != FERT_STATE_MIXING) {
    xSemaphoreGive(s_mutex);
    return ESP_ERR_INVALID_STATE;
  }
  s_mixing_pause_requested = true;
  xSemaphoreGive(s_mutex);
  return ESP_OK;
}

esp_err_t fertigation_mgr_resume(void) {
  if (!s_mutex)
    return ESP_ERR_INVALID_STATE;
  if (xSemaphoreTake(s_mutex, portMAX_DELAY) != pdTRUE)
    return ESP_FAIL;
  if (s_state != FERT_STATE_RECOVERY_HOLD) {
    xSemaphoreGive(s_mutex);
    return ESP_ERR_INVALID_STATE;
  }
  s_resume_from_pool = true;
  /* Resume memulai ulang anggaran max-runtime dari titik ini.
   * s_run_start_ms dapat berisi timestamp basi yang dipulihkan dari NVS
   * oleh restore_recovery_for_slot(); tanpa reset, watchdog langsung
   * memicu MAX_RUNTIME_EXCEEDED palsu pada batch yang baru di-resume. */
  s_run_start_ms = wallclock_ms();
  transition(FERT_STATE_MIXING);
  (void)event_mgr_log_command(
      LOG_LEVEL_INFO, "FERTIGATION_RESUMED",
      "Fertigation batch mixing resumed by operator confirmation.",
      s_batch.run_id, s_batch.complex_id, s_batch.gh_id, NULL, NULL,
      s_batch.configuration_version);
  xSemaphoreGive(s_mutex);
  return ESP_OK;
}

esp_err_t fertigation_mgr_discard(void) {
  if (!s_mutex)
    return ESP_ERR_INVALID_STATE;
  if (xSemaphoreTake(s_mutex, portMAX_DELAY) != pdTRUE)
    return ESP_FAIL;
  if (s_state != FERT_STATE_RECOVERY_HOLD) {
    xSemaphoreGive(s_mutex);
    return ESP_ERR_INVALID_STATE;
  }
  s_resume_from_pool = false;
  mixing_pool_delete();
  clear_recovery();
  stop_all();
  s_state = FERT_STATE_INTERRUPTED;
  persist_run("POWER_LOSS_DISCARDED", "power");
  (void)event_mgr_log_command(
      LOG_LEVEL_WARNING, "FERTIGATION_POWER_LOSS_DISCARDED",
      "Fertigation batch discarded by operator after power loss.",
      s_batch.run_id, s_batch.complex_id, s_batch.gh_id, NULL, NULL,
      s_batch.configuration_version);
  s_state = FERT_STATE_IDLE;
  xSemaphoreGive(s_mutex);
  return ESP_OK;
}

bool fertigation_mgr_is_recovery_required(void) {
  return (s_state == FERT_STATE_RECOVERY_HOLD);
}

fertigation_state_t fertigation_mgr_get_state(void) { return s_state; }
esp_err_t fertigation_mgr_get_status(fertigation_runtime_snapshot_t *out) {
  if (!out)
    return ESP_ERR_INVALID_ARG;
  memset(out, 0, sizeof(*out));
  out->state = s_state;
  cp(out->run_id, sizeof(out->run_id), s_batch.run_id);
  out->start_timestamp_ms = s_run_start_ms;
  out->end_timestamp_ms = s_run_end_ms;
  return ESP_OK;
}
esp_err_t fertigation_mgr_get_active_snapshot(cJSON **out) {
  if (!out)
    return ESP_ERR_INVALID_ARG;
  *out = NULL;
  cJSON *o = cJSON_CreateObject();
  if (!o)
    return ESP_ERR_NO_MEM;
  cJSON_AddStringToObject(o, "state", state_name(s_state));
  cJSON_AddStringToObject(o, "phase", state_name(s_state));
  cJSON_AddBoolToObject(o, "recoveryRequired",
                        s_state == FERT_STATE_RECOVERY_HOLD);
  if (s_state == FERT_STATE_RECOVERY_HOLD) {
    cJSON_AddStringToObject(o, "recoveryDisposition",
                            "OPERATOR_DECISION_REQUIRED");
  }

  /* Expose 1-second persistent mixing pool directly whenever active */
  cJSON *pool_json = NULL;
  if (mixing_pool_get_status_json(&pool_json) == ESP_OK && pool_json) {
    cJSON_AddItemToObject(o, "mixingPool", pool_json);
    if (s_state == FERT_STATE_RECOVERY_HOLD) {
      cJSON *rec_copy = cJSON_Duplicate(pool_json, 1);
      if (rec_copy) {
        cJSON_AddItemToObject(o, "recoveryPool", rec_copy);
      }
    }
  }

  uint32_t runtime_sec = 0;
  if (active_run_state(s_state) && s_state_start_ms > 0) {
    runtime_sec = (now_ms() >= s_state_start_ms) ? ((now_ms() - s_state_start_ms) / 1000U) : 0;
  }
  cJSON_AddNumberToObject(o, "runtimeSec", runtime_sec);
  cJSON_AddNumberToObject(o, "elapsedSec", runtime_sec);

  cJSON_AddStringToObject(o, "runId", s_batch.run_id);
  cJSON_AddStringToObject(o, "complexId", s_batch.complex_id);
  cJSON_AddStringToObject(o, "ghId", s_batch.gh_id);
  cJSON_AddStringToObject(o, "recipeId", s_batch.recipe_id);
  cJSON_AddNumberToObject(o, "configurationVersion",
                          s_batch.configuration_version);
  cJSON_AddNumberToObject(o, "targetWaterMl", s_batch.target_water_ml);

  /* Serialize authoritative dosing channels requested targets */
  cJSON *ch_arr = cJSON_AddArrayToObject(o, "channels");
  cJSON *dosing_channels_arr = cJSON_AddArrayToObject(o, "dosingChannels");
  int32_t dosing_a_ml = 0, dosing_b_ml = 0;
  for (uint32_t i = 0; i < s_batch.channel_count && i < FERT_MAX_DOSING_CHANNELS; i++) {
    cJSON *ch = cJSON_CreateObject();
    cJSON_AddStringToObject(ch, "componentId", s_batch.channels[i].component_id);
    cJSON_AddNumberToObject(ch, "requestedMl", s_batch.channels[i].requested_ml);
    cJSON_AddNumberToObject(ch, "targetVolumeMl", s_batch.channels[i].requested_ml);
    cJSON_AddItemToArray(ch_arr, ch);

    cJSON *dch = cJSON_CreateObject();
    cJSON_AddStringToObject(dch, "componentId", s_batch.channels[i].component_id);
    cJSON_AddNumberToObject(dch, "requestedMl", s_batch.channels[i].requested_ml);
    cJSON_AddItemToArray(dosing_channels_arr, dch);

    if (i == 0) dosing_a_ml = s_batch.channels[i].requested_ml;
    if (i == 1) dosing_b_ml = s_batch.channels[i].requested_ml;
  }
  cJSON_AddNumberToObject(o, "dosingAml", dosing_a_ml);
  cJSON_AddNumberToObject(o, "dosingBml", dosing_b_ml);
  cJSON_AddNumberToObject(o, "dosing_a_ml", dosing_a_ml);
  cJSON_AddNumberToObject(o, "dosing_b_ml", dosing_b_ml);
  uint32_t live_raw = 0, live_del = 0;
  if (sensor_hal_get_component_accumulated_ml(s_batch.raw_flow_sensor_id,
                                              &live_raw) == ESP_OK &&
      live_raw >= s_raw_start_ml)
    live_raw -= s_raw_start_ml;
  else
    live_raw = 0;
  if (sensor_hal_get_component_accumulated_ml(s_batch.delivery_flow_sensor_id,
                                              &live_del) == ESP_OK &&
      live_del >= s_delivery_start_ml)
    live_del -= s_delivery_start_ml;
  else
    live_del = 0;
  cJSON_AddNumberToObject(o, "actualWaterMl", live_raw);
  cJSON_AddStringToObject(o, "deliveryMode", s_batch.delivery_mode);
  cJSON_AddNumberToObject(o, "deliveryTargetMl", s_batch.delivery_target_ml);
  cJSON_AddNumberToObject(o, "actualDeliveredMl", live_del);
  sensor_component_sample_t flow_sample = {0};
  if (s_batch.delivery_flow_sensor_id[0] &&
      sensor_hal_get_component_sample(s_batch.delivery_flow_sensor_id,
                                      &flow_sample) == ESP_OK &&
      flow_sample.has_value) {
    cJSON_AddNumberToObject(o, "actualFlowLpm", flow_sample.value);
  } else {
    cJSON_AddNumberToObject(o, "actualFlowLpm", 0.0);
  }
  cJSON_AddNumberToObject(o, "targetFlowLpm", s_batch.target_flow_lpm);
  cJSON_AddNumberToObject(o, "targetPressureKpa", s_batch.target_pressure_kpa);
  cJSON_AddNumberToObject(o, "deliveryDurationSec",
                          s_batch.delivery_duration_sec);
  cJSON_AddNumberToObject(o, "mixingDurationSec", s_batch.mixing_duration_sec);

  const char *mixing_status = "NOT_STARTED";
  const char *delivery_status = "NOT_STARTED";
  if (s_state == FERT_STATE_COMPLETE) {
    mixing_status = "COMPLETED";
    delivery_status = "COMPLETED";
  } else if (s_state == FERT_STATE_MIXING || s_state == FERT_STATE_PRECHECK) {
    mixing_status = "IN_PROGRESS";
    delivery_status = "NOT_STARTED";
  }
  cJSON *mix_obj = cJSON_AddObjectToObject(o, "mixing");
  cJSON_AddStringToObject(mix_obj, "status", mixing_status);
  cJSON *del_obj = cJSON_AddObjectToObject(o, "delivery");
  cJSON_AddStringToObject(del_obj, "status", delivery_status);

  cJSON_AddStringToObject(o, "lastTerminalState",
                          state_name(s_last_terminal.state));
  cJSON_AddStringToObject(o, "lastTerminalRunId", s_last_terminal.run_id);
  if (s_last_terminal.fault[0])
    cJSON_AddStringToObject(o, "lastTerminalFault", s_last_terminal.fault);
  else
    cJSON_AddNullToObject(o, "lastTerminalFault");
  /* P2.1: alasan penolakan terakhir (parse maupun precheck) agar
   * GET /api/v1/fertigation/status selalu membawa reason yang berguna. */
  if (s_last_rejection_code[0])
    cJSON_AddStringToObject(o, "rejectionCode", s_last_rejection_code);
  else
    cJSON_AddNullToObject(o, "rejectionCode");
  if (s_last_rejection_component[0])
    cJSON_AddStringToObject(o, "rejectionComponent", s_last_rejection_component);
  else
    cJSON_AddNullToObject(o, "rejectionComponent");
  cJSON_AddNumberToObject(o, "lastCompletedAtMs",
                          (double)s_last_terminal.completed_at_ms);

  /* Authoritative Section 20 fields
   * (docs/SCHEDULING_AND_MECHANICAL_CONTROL_SPEC.md) */
  cJSON_AddStringToObject(o, "batchId",
                          s_batch.run_id[0] ? s_batch.run_id : "IDLE");
  const char *runtime_state = "IDLE";
  if (s_state == FERT_STATE_MIXING)
    runtime_state = "MIXING";
  else if (s_state == FERT_STATE_COMPLETE)
    runtime_state = "COMPLETED";
  else if (s_state == FERT_STATE_FAULTED)
    runtime_state = "FAILED";
  else if (s_state == FERT_STATE_ABORTED)
    runtime_state = "CANCELLED";
  else {
    for (size_t s = 0; s < FERT_MAX_DELIVERY_SLOTS; s++) {
      if (s_delivery_slots[s].occupied &&
          s_delivery_slots[s].state == DELIVERY_SLOT_DISTRIBUTING) {
        runtime_state = "DISTRIBUTING";
        break;
      }
    }
  }
  cJSON_AddStringToObject(o, "runtimeState", runtime_state);

  const char *act_ch = "";
  if (s_state == FERT_STATE_MIXING) {
    act_ch = "ALL";
  }
  cJSON_AddStringToObject(o, "activeChannel", act_ch);
  cJSON_AddNumberToObject(o, "lastCommandedOutputsMask", s_last_commanded_outputs_mask);
  cJSON_AddNumberToObject(o, "rawWaterActualMl", live_raw);
  cJSON_AddNumberToObject(o, "rawWaterTargetMl", s_batch.target_water_ml);
  cJSON_AddNumberToObject(o, "thresholdPercent",
                          s_batch.raw_water_start_threshold_percent > 0
                              ? s_batch.raw_water_start_threshold_percent
                              : 20);
  cJSON_AddArrayToObject(o, "queuedBatches");

  cJSON *deliveries = cJSON_AddArrayToObject(o, "activeDeliveries");
  for (size_t s = 0; s < FERT_MAX_DELIVERY_SLOTS; s++) {
    if (s_delivery_slots[s].occupied) {
      cJSON *d = cJSON_CreateObject();
      cJSON_AddStringToObject(d, "ghId", s_delivery_slots[s].gh_id);
      cJSON_AddStringToObject(d, "occurrenceId",
                              s_delivery_slots[s].occurrence_id);
      cJSON_AddStringToObject(d, "batchId", s_delivery_slots[s].batch_id);
      const char *dst = "IDLE";
      if (s_delivery_slots[s].state == DELIVERY_SLOT_READY_TO_SEND)
        dst = "READY_TO_SEND";
      else if (s_delivery_slots[s].state == DELIVERY_SLOT_DISTRIBUTING)
        dst = "DISTRIBUTING";
      else if (s_delivery_slots[s].state == DELIVERY_SLOT_COMPLETE)
        dst = "COMPLETED";
      else if (s_delivery_slots[s].state == DELIVERY_SLOT_FAULTED)
        dst = "FAILED";
      cJSON_AddStringToObject(d, "status", dst);
      cJSON_AddStringToObject(d, "deliveryPumpId",
                              s_delivery_slots[s].delivery_pump_id);
      mixing_tank_state_t slot_tank_st = (s_delivery_slots[s].state == DELIVERY_SLOT_READY_TO_SEND ||
                                          s_delivery_slots[s].state == DELIVERY_SLOT_DISTRIBUTING)
                                             ? MIXING_TANK_READY_TO_FERTIGATE
                                             : MIXING_TANK_EMPTY;
      cJSON_AddStringToObject(d, "mixingTankState", fertigation_mgr_mixing_tank_state_to_str(slot_tank_st));
      cJSON_AddItemToArray(deliveries, d);
    }
  }

  cJSON_AddStringToObject(o, "mixingTankState", fertigation_mgr_mixing_tank_state_to_str(fertigation_mgr_get_mixing_tank_state(s_batch.gh_id)));

  *out = o;
  return ESP_OK;
}

esp_err_t fertigation_mgr_get_last_terminal(fertigation_last_terminal_t *out) {
  if (!out)
    return ESP_ERR_INVALID_ARG;
  *out = s_last_terminal;
  return ESP_OK;
}

esp_err_t fertigation_mgr_get_last_rejection(char *out_code, size_t code_len,
                                             char *out_comp, size_t comp_len) {
  if (out_code && code_len > 0) {
    strncpy(out_code, s_last_rejection_code, code_len - 1);
    out_code[code_len - 1] = '\0';
  }
  if (out_comp && comp_len > 0) {
    strncpy(out_comp, s_last_rejection_component, comp_len - 1);
    out_comp[comp_len - 1] = '\0';
  }
  return ESP_OK;
}

// ITEM-2: Per-slot last_terminal lookup by run_id.
// Searches all FERT_MAX_PREPARATION_SLOTS for a matching run_id in either
// the per-slot last_terminal record or the active slot's batch.
esp_err_t
fertigation_mgr_get_last_terminal_for_run(const char *run_id,
                                          fertigation_last_terminal_t *out) {
  if (!run_id || !out || !run_id[0])
    return ESP_ERR_INVALID_ARG;
  memset(out, 0, sizeof(*out));

  // First, check if there's an active slot with this run_id (still running)
  for (int i = 0; i < FERT_MAX_PREPARATION_SLOTS; i++) {
    if (s_prep_slots[i].occupied &&
        strcmp(s_prep_slots[i].batch.run_id, run_id) == 0) {
      // Active slot — return its current state as terminal (not actually
      // terminal yet, but caller can check state field to determine if still
      // running)
      out->state = s_prep_slots[i].state;
      cp(out->run_id, sizeof(out->run_id), s_prep_slots[i].batch.run_id);
      out->completed_at_ms = 0; // still running
      return ESP_OK;
    }
  }

  // Second, check per-slot last_terminal records (terminal state)
  for (int i = 0; i < FERT_MAX_PREPARATION_SLOTS; i++) {
    if (s_last_terminal_per_slot[i].run_id[0] &&
        strcmp(s_last_terminal_per_slot[i].run_id, run_id) == 0) {
      *out = s_last_terminal_per_slot[i];
      return ESP_OK;
    }
  }

  // Third, check legacy global s_last_terminal (covers runs that started
  // before the per-slot refactor or runs in delivery slots)
  if (s_last_terminal.run_id[0] &&
      strcmp(s_last_terminal.run_id, run_id) == 0) {
    *out = s_last_terminal;
    return ESP_OK;
  }

  return ESP_ERR_NOT_FOUND;
}

esp_err_t
fertigation_mgr_get_daily_stats(fertigation_daily_stats_t *out_stats) {
  if (!out_stats)
    return ESP_ERR_INVALID_ARG;
  time_t now_t = time(NULL);
  struct tm ti_now;
  localtime_r(&now_t, &ti_now);
  if (ti_now.tm_yday != s_today_fert_day) {
    s_today_fert_day = ti_now.tm_yday;
    s_today_run_count = 0;
    s_today_delivered_ml = 0;
  }
  out_stats->run_count_today = s_today_run_count;
  out_stats->delivered_liters_today = (s_today_delivered_ml + 500) / 1000;
  out_stats->target_liters_today = 0;
  return ESP_OK;
}

esp_err_t fertigation_mgr_get_queue_summary(fertigation_queue_summary_t *out) {
  if (!out)
    return ESP_ERR_INVALID_ARG;
  memset(out, 0, sizeof(*out));
  if (s_batch.run_id[0]) {
    strncpy(out->batch_id, s_batch.run_id, sizeof(out->batch_id) - 1);
    strncpy(out->gh_id, s_batch.gh_id, sizeof(out->gh_id) - 1);
  } else {
    strcpy(out->batch_id, "NONE");
    strcpy(out->gh_id, "-");
  }
  const char *st = "IDLE";
  if (s_state == FERT_STATE_MIXING)
    st = "MIXING";
  else if (s_state == FERT_STATE_COMPLETE)
    st = "COMPLETED";
  else if (s_state == FERT_STATE_FAULTED)
    st = "FAILED";
  else if (s_state == FERT_STATE_ABORTED)
    st = "CANCELLED";
  else {
    for (size_t s = 0; s < FERT_MAX_DELIVERY_SLOTS; s++) {
      if (s_delivery_slots[s].occupied &&
          s_delivery_slots[s].state == DELIVERY_SLOT_DISTRIBUTING) {
        st = "DISTRIBUTING";
        if (out->batch_id[0] == '\0' || strcmp(out->batch_id, "NONE") == 0) {
          strncpy(out->batch_id, s_delivery_slots[s].batch_id,
                  sizeof(out->batch_id) - 1);
          strncpy(out->gh_id, s_delivery_slots[s].gh_id,
                  sizeof(out->gh_id) - 1);
        }
        break;
      }
    }
  }
  strncpy(out->runtime_state, st, sizeof(out->runtime_state) - 1);

  if (s_state == FERT_STATE_MIXING && s_batch.channel_count > 0) {
    const char *cid = s_batch.channels[0].component_id;
    if (strstr(cid, "dp-a") || strcmp(cid, "A") == 0)
      strcpy(out->active_channel, "A");
    else if (strstr(cid, "dp-b") || strcmp(cid, "B") == 0)
      strcpy(out->active_channel, "B");
    else if (strstr(cid, "dp-n") || strcmp(cid, "N") == 0)
      strcpy(out->active_channel, "N");
    else
      strncpy(out->active_channel, cid, sizeof(out->active_channel) - 1);
  } else {
    out->active_channel[0] = '\0';
  }

  uint32_t live_raw = 0;
  if (sensor_hal_get_component_accumulated_ml(s_batch.raw_flow_sensor_id,
                                              &live_raw) == ESP_OK &&
      live_raw >= s_raw_start_ml) {
    live_raw -= s_raw_start_ml;
  } else {
    live_raw = 0;
  }
  out->raw_water_actual_ml = live_raw;
  out->raw_water_target_ml = s_batch.target_water_ml;
  out->threshold_percent = s_batch.raw_water_start_threshold_percent > 0
                               ? s_batch.raw_water_start_threshold_percent
                               : 20;
  out->is_active = (s_state > FERT_STATE_IDLE && s_state < FERT_STATE_COMPLETE);
  out->queued_count = 0;
  return ESP_OK;
}

esp_err_t fertigation_mgr_get_correlation(char *out_queue_id,
                                          size_t queue_id_len,
                                          char *out_occurrence_id,
                                          size_t occ_id_len, char *out_batch_id,
                                          size_t batch_id_len, char *out_gh_id,
                                          size_t gh_id_len) {
  if (!s_mutex)
    return ESP_ERR_INVALID_STATE;
  if (xSemaphoreTake(s_mutex, portMAX_DELAY) != pdTRUE)
    return ESP_FAIL;
  if (out_queue_id && queue_id_len)
    cp(out_queue_id, queue_id_len, s_batch.queue_id);
  if (out_occurrence_id && occ_id_len)
    cp(out_occurrence_id, occ_id_len, s_batch.occurrence_id);
  if (out_batch_id && batch_id_len)
    cp(out_batch_id, batch_id_len,
       s_batch.batch_id[0] ? s_batch.batch_id : s_batch.run_id);
  if (out_gh_id && gh_id_len)
    cp(out_gh_id, gh_id_len, s_batch.gh_id);
  xSemaphoreGive(s_mutex);
  return ESP_OK;
}

bool fertigation_mgr_is_batch_ready(const char *gh_id,
                                    const char *occurrence_id) {
  if (!s_mutex)
    return false;
  if (xSemaphoreTake(s_mutex, portMAX_DELAY) != pdTRUE)
    return false;
  for (size_t i = 0; i < FERT_MAX_DELIVERY_SLOTS; i++) {
    if (s_delivery_slots[i].occupied &&
        s_delivery_slots[i].state == DELIVERY_SLOT_READY_TO_SEND) {
      if (gh_id && gh_id[0] &&
          strcasecmp(gh_id, s_delivery_slots[i].gh_id) != 0)
        continue;
      if (occurrence_id && occurrence_id[0] &&
          s_delivery_slots[i].occurrence_id[0] &&
          strcmp(occurrence_id, s_delivery_slots[i].occurrence_id) != 0) {
        /* Occurrence ID mismatch: check if slot is ready for this greenhouse */
        continue;
      }
      xSemaphoreGive(s_mutex);
      return true;
    }
  }
  /* Fallback: if gh_id matches and ANY slot is READY_TO_SEND for this GH, batch is ready */
  if (gh_id && gh_id[0]) {
    for (size_t i = 0; i < FERT_MAX_DELIVERY_SLOTS; i++) {
      if (s_delivery_slots[i].occupied &&
          s_delivery_slots[i].state == DELIVERY_SLOT_READY_TO_SEND &&
          strcasecmp(gh_id, s_delivery_slots[i].gh_id) == 0) {
        xSemaphoreGive(s_mutex);
        return true;
      }
    }
  }
  xSemaphoreGive(s_mutex);
  return false;
}

esp_err_t fertigation_mgr_trigger_distribution(const char *gh_id,
                                               const char *occurrence_id) {
  if (!s_mutex)
    return ESP_ERR_INVALID_STATE;
  if (xSemaphoreTake(s_mutex, portMAX_DELAY) != pdTRUE)
    return ESP_FAIL;

  delivery_slot_t *slot = NULL;
  /* Pass 1: exact match by occurrence_id if specified */
  for (size_t i = 0; i < FERT_MAX_DELIVERY_SLOTS; i++) {
    if (s_delivery_slots[i].occupied &&
        s_delivery_slots[i].state == DELIVERY_SLOT_READY_TO_SEND) {
      if (gh_id && gh_id[0] &&
          strcasecmp(gh_id, s_delivery_slots[i].gh_id) != 0)
        continue;
      if (occurrence_id && occurrence_id[0] &&
          s_delivery_slots[i].occurrence_id[0] &&
          strcmp(occurrence_id, s_delivery_slots[i].occurrence_id) == 0) {
        slot = &s_delivery_slots[i];
        break;
      }
    }
  }

  /* Pass 2: adopt prepared batch for this greenhouse */
  if (!slot) {
    for (size_t i = 0; i < FERT_MAX_DELIVERY_SLOTS; i++) {
      if (s_delivery_slots[i].occupied &&
          s_delivery_slots[i].state == DELIVERY_SLOT_READY_TO_SEND) {
        if (gh_id && gh_id[0] &&
            strcasecmp(gh_id, s_delivery_slots[i].gh_id) != 0)
          continue;
        slot = &s_delivery_slots[i];
        if (occurrence_id && occurrence_id[0]) {
          cp(slot->occurrence_id, sizeof(slot->occurrence_id), occurrence_id);
        }
        break;
      }
    }
  }

  if (!slot) {
    xSemaphoreGive(s_mutex);
    return ESP_ERR_NOT_FOUND;
  }

  // Safety interlock: Prevent concurrent delivery if another slot is actively distributing
  // and shares the same lower level sensor GPIO (or default float switch).
  int slot_gpio = -1;
  if (slot->level_sensor_id[0]) {
    hw_component_info_t linfo;
    if (hardware_registry_find_by_id(slot->level_sensor_id, &linfo) == ESP_OK) {
      slot_gpio = linfo.wiring.gpio;
    }
  }
  if (slot_gpio < 0 && (strcasecmp(slot->gh_id, "GH-01") == 0 || strcasecmp(slot->gh_id, "GH-1") == 0)) {
    slot_gpio = PIN_IN_FLOAT_LOWER;
  }
  for (size_t i = 0; i < FERT_MAX_DELIVERY_SLOTS; i++) {
    if (s_delivery_slots[i].occupied && s_delivery_slots[i].state == DELIVERY_SLOT_DISTRIBUTING) {
      int other_gpio = -1;
      if (s_delivery_slots[i].level_sensor_id[0]) {
        hw_component_info_t linfo;
        if (hardware_registry_find_by_id(s_delivery_slots[i].level_sensor_id, &linfo) == ESP_OK) {
          other_gpio = linfo.wiring.gpio;
        }
      }
      if (other_gpio < 0 && (strcasecmp(s_delivery_slots[i].gh_id, "GH-01") == 0 || strcasecmp(s_delivery_slots[i].gh_id, "GH-1") == 0)) {
        other_gpio = PIN_IN_FLOAT_LOWER;
      }
      if (slot_gpio >= 0 && other_gpio >= 0 && slot_gpio == other_gpio) {
        xSemaphoreGive(s_mutex);
        return ESP_ERR_INVALID_STATE;
      }
    }
  }

  // Ensure continuous agitation is active across distribution (Requirement C)
  if (!slot->agitation_active) {
    if (!slot->mixing_pump_id[0]) {
      hw_component_info_t mp_info;
      if (hardware_registry_find_by_id("pump_mixing", &mp_info) == ESP_OK) {
        cp(slot->mixing_pump_id, sizeof(slot->mixing_pump_id), mp_info.component_id);
      } else if (hardware_registry_find_by_id("mixing_pump", &mp_info) == ESP_OK) {
        cp(slot->mixing_pump_id, sizeof(slot->mixing_pump_id), mp_info.component_id);
      }
    }
    if (slot->mixing_pump_id[0]) {
      if (actuator_hal_acquire_component(slot->mixing_pump_id,
                                         ACTUATOR_OWNER_FERTIGATION) == ESP_OK) {
        if (actuator_hal_request_component(slot->mixing_pump_id, true,
                                           ACTUATOR_SOURCE_FERTIGATION,
                                           "fertigation_delivery_agitation") == ESP_OK) {
          slot->agitation_active = true;
          slot->agitation_start_ms = wallclock_ms();
        }
      }
    }
  }

  // Acquire only this GH's distribution pump
  if (actuator_hal_acquire_component(slot->delivery_pump_id,
                                     ACTUATOR_OWNER_FERTIGATION) != ESP_OK) {
    xSemaphoreGive(s_mutex);
    return ESP_ERR_INVALID_STATE;
  }
  if (actuator_hal_request_component(slot->delivery_pump_id, true,
                                     ACTUATOR_SOURCE_FERTIGATION,
                                     "fertigation_delivery_start") !=
      ESP_OK) {
    actuator_hal_release_component(slot->delivery_pump_id,
                                   ACTUATOR_OWNER_FERTIGATION);
    xSemaphoreGive(s_mutex);
    return ESP_ERR_INVALID_STATE;
  }

  slot->delivery_start_ms = now_ms();
  uint32_t delivery_start = 0;
  if (strcasecmp(slot->delivery_mode, "DURATION") != 0 &&
      sensor_hal_get_component_accumulated_ml(slot->delivery_flow_sensor_id,
                                              &delivery_start) == ESP_OK) {
    slot->delivery_start_ml = delivery_start;
  } else {
    slot->delivery_start_ml = 0;
  }

  slot->state = DELIVERY_SLOT_DISTRIBUTING;
  delivery_slot_note_state(slot);
  (void)event_mgr_log_command(
      LOG_LEVEL_INFO, "FERTIGATION_START",
      "Delivery to greenhouse distribution network started.", slot->run_id,
      slot->complex_id, slot->gh_id, slot->delivery_pump_id, NULL,
      slot->configuration_version);
  (void)event_mgr_log_command(LOG_LEVEL_INFO, "DELIVERY_STARTED",
                              "Delivery pump activated for distribution.",
                              slot->run_id, slot->complex_id, slot->gh_id,
                              slot->delivery_pump_id, NULL,
                              slot->configuration_version);

  xSemaphoreGive(s_mutex);
  return ESP_OK;
}

bool fertigation_mgr_is_gh_busy(const char *gh_id) {
  if (!gh_id || !gh_id[0] || !s_mutex)
    return false;
  if (xSemaphoreTake(s_mutex, portMAX_DELAY) != pdTRUE)
    return false;
  if (active_run_state(s_state) && strcasecmp(s_batch.gh_id, gh_id) == 0) {
    xSemaphoreGive(s_mutex);
    return true;
  }
  for (size_t i = 0; i < FERT_MAX_DELIVERY_SLOTS; i++) {
    if (s_delivery_slots[i].occupied &&
        strcasecmp(s_delivery_slots[i].gh_id, gh_id) == 0 &&
        (s_delivery_slots[i].state == DELIVERY_SLOT_READY_TO_SEND ||
         s_delivery_slots[i].state == DELIVERY_SLOT_DISTRIBUTING)) {
      xSemaphoreGive(s_mutex);
      return true;
    }
  }
  /* P2.2: GH yang delivery-nya terinterupsi reboot diblokir sampai di-ack operator. */
  if (s_delivery_interrupted_gh[0] && strcasecmp(s_delivery_interrupted_gh, gh_id) == 0) {
    xSemaphoreGive(s_mutex);
    return true;
  }
  xSemaphoreGive(s_mutex);
  return false;
}

esp_err_t
fertigation_mgr_get_delivery_slot_status(const char *gh_id,
                                         const char *occurrence_id,
                                         delivery_slot_state_t *out_state) {
  if (!out_state || !s_mutex)
    return ESP_ERR_INVALID_ARG;
  if (xSemaphoreTake(s_mutex, portMAX_DELAY) != pdTRUE)
    return ESP_FAIL;
  for (size_t i = 0; i < FERT_MAX_DELIVERY_SLOTS; i++) {
    if (s_delivery_slots[i].occupied) {
      if (gh_id && gh_id[0] &&
          strcasecmp(gh_id, s_delivery_slots[i].gh_id) != 0)
        continue;
      if (occurrence_id && occurrence_id[0] &&
          strcmp(occurrence_id, s_delivery_slots[i].occurrence_id) != 0)
        continue;
      *out_state = s_delivery_slots[i].state;
      xSemaphoreGive(s_mutex);
      return ESP_OK;
    }
  }
  xSemaphoreGive(s_mutex);
  return ESP_ERR_NOT_FOUND;
}

esp_err_t
fertigation_mgr_get_delivery_slot_fault(const char *gh_id,
                                        const char *occurrence_id,
                                        char *out_fault, size_t fault_len,
                                        char *out_pump, size_t pump_len) {
  if (!s_mutex)
    return ESP_ERR_INVALID_ARG;
  if (xSemaphoreTake(s_mutex, portMAX_DELAY) != pdTRUE)
    return ESP_FAIL;
  for (size_t i = 0; i < FERT_MAX_DELIVERY_SLOTS; i++) {
    if (s_delivery_slots[i].occupied) {
      if (gh_id && gh_id[0] &&
          strcasecmp(gh_id, s_delivery_slots[i].gh_id) != 0)
        continue;
      if (occurrence_id && occurrence_id[0] &&
          strcmp(occurrence_id, s_delivery_slots[i].occurrence_id) != 0)
        continue;
      if (out_fault && fault_len > 0) {
        cp(out_fault, fault_len, s_delivery_slots[i].fault);
      }
      if (out_pump && pump_len > 0) {
        cp(out_pump, pump_len, s_delivery_slots[i].delivery_pump_id);
      }
      xSemaphoreGive(s_mutex);
      return ESP_OK;
    }
  }
  xSemaphoreGive(s_mutex);
  return ESP_ERR_NOT_FOUND;
}

esp_err_t fertigation_mgr_acknowledge_delivery(const char *gh_id,
                                               const char *occurrence_id) {
  if (!s_mutex)
    return ESP_ERR_INVALID_ARG;
  if (xSemaphoreTake(s_mutex, portMAX_DELAY) != pdTRUE)
    return ESP_FAIL;
  for (size_t i = 0; i < FERT_MAX_DELIVERY_SLOTS; i++) {
    if (s_delivery_slots[i].occupied) {
      if (gh_id && gh_id[0] &&
          strcasecmp(gh_id, s_delivery_slots[i].gh_id) != 0)
        continue;
      if (occurrence_id && occurrence_id[0] &&
          strcmp(occurrence_id, s_delivery_slots[i].occurrence_id) != 0)
        continue;
      slot_stop_all_actuators(&s_delivery_slots[i]);
      memset(&s_delivery_slots[i], 0, sizeof(s_delivery_slots[i]));
      clear_delivery_slot_record();
      /* FIX 2026-10-14: juga hapus checkpoint recovery, kalau tidak ghost
       * READY_TO_SEND balik lagi setelah reboot via NVS restore. */
      clear_recovery();
      xSemaphoreGive(s_mutex);
      return ESP_OK;
    }
  }
  /* P2.2: tidak ada slot live, tapi GH ini terblokir akibat reboot —
   * acknowledge operator membebaskan blokirnya. */
  if (gh_id && gh_id[0] && s_delivery_interrupted_gh[0] &&
      strcasecmp(s_delivery_interrupted_gh, gh_id) == 0) {
    s_delivery_interrupted_gh[0] = '\0';
    clear_delivery_slot_record();
    clear_recovery();
    (void)event_mgr_log_command(LOG_LEVEL_INFO, "DELIVERY_INTERRUPTED_ACKNOWLEDGED",
        "Operator acknowledged reboot-interrupted delivery; greenhouse unblocked.",
        "", "", gh_id, NULL, NULL, 0);
    xSemaphoreGive(s_mutex);
    return ESP_OK;
  }
  xSemaphoreGive(s_mutex);
  return ESP_ERR_NOT_FOUND;
}

esp_err_t fertigation_mgr_link_delivery_slot(const char *gh_id,
                                            const char *occurrence_id,
                                            const char *schedule_id) {
  if (!s_mutex || !gh_id || !occurrence_id)
    return ESP_ERR_INVALID_ARG;
  if (xSemaphoreTake(s_mutex, portMAX_DELAY) != pdTRUE)
    return ESP_FAIL;
  for (size_t i = 0; i < FERT_MAX_DELIVERY_SLOTS; i++) {
    if (s_delivery_slots[i].occupied &&
        s_delivery_slots[i].state == DELIVERY_SLOT_READY_TO_SEND &&
        strcasecmp(gh_id, s_delivery_slots[i].gh_id) == 0) {
      cp(s_delivery_slots[i].occurrence_id, sizeof(s_delivery_slots[i].occurrence_id), occurrence_id);
      if (schedule_id && schedule_id[0]) {
        cp(s_delivery_slots[i].schedule_id, sizeof(s_delivery_slots[i].schedule_id), schedule_id);
      }
      xSemaphoreGive(s_mutex);
      return ESP_OK;
    }
  }
  xSemaphoreGive(s_mutex);
  return ESP_ERR_NOT_FOUND;
}

size_t fertigation_mgr_get_active_delivery_count(void) {
  if (!s_mutex)
    return 0;
  if (xSemaphoreTake(s_mutex, portMAX_DELAY) != pdTRUE)
    return 0;
  size_t count = 0;
  for (size_t i = 0; i < FERT_MAX_DELIVERY_SLOTS; i++) {
    if (s_delivery_slots[i].occupied &&
        s_delivery_slots[i].state == DELIVERY_SLOT_DISTRIBUTING) {
      count++;
    }
  }
  xSemaphoreGive(s_mutex);
  return count;
}

esp_err_t fertigation_mgr_get_delivery_slots(delivery_slot_t *out_slots,
                                             size_t max_count,
                                             size_t *out_count) {
  if (!out_slots || !out_count || !s_mutex)
    return ESP_ERR_INVALID_ARG;
  if (xSemaphoreTake(s_mutex, portMAX_DELAY) != pdTRUE)
    return ESP_FAIL;
  size_t cnt = 0;
  for (size_t i = 0; i < FERT_MAX_DELIVERY_SLOTS && cnt < max_count; i++) {
    if (s_delivery_slots[i].occupied) {
      out_slots[cnt++] = s_delivery_slots[i];
    }
  }
  *out_count = cnt;
  xSemaphoreGive(s_mutex);
  return ESP_OK;
}

esp_err_t fertigation_mgr_start_agitation(const char *gh_id,
                                          const char *occurrence_id) {
  if (!s_mutex)
    return ESP_ERR_INVALID_STATE;
  if (xSemaphoreTake(s_mutex, portMAX_DELAY) != pdTRUE)
    return ESP_FAIL;

  delivery_slot_t *slot = NULL;
  for (size_t i = 0; i < FERT_MAX_DELIVERY_SLOTS; i++) {
    if (s_delivery_slots[i].occupied &&
        (s_delivery_slots[i].state == DELIVERY_SLOT_READY_TO_SEND ||
         s_delivery_slots[i].state == DELIVERY_SLOT_DISTRIBUTING)) {
      if (gh_id && gh_id[0] &&
          strcasecmp(gh_id, s_delivery_slots[i].gh_id) != 0)
        continue;
      if (occurrence_id && occurrence_id[0] &&
          strcmp(occurrence_id, s_delivery_slots[i].occurrence_id) != 0)
        continue;
      slot = &s_delivery_slots[i];
      break;
    }
  }

  if (!slot) {
    xSemaphoreGive(s_mutex);
    return ESP_ERR_NOT_FOUND;
  }

  if (slot->agitation_active) {
    xSemaphoreGive(s_mutex);
    return ESP_OK;
  }

  if (safety_monitor_has_fault() || actuator_hal_is_emergency_stopped()) {
    xSemaphoreGive(s_mutex);
    return ESP_ERR_INVALID_STATE;
  }

  if (!slot->mixing_pump_id[0]) {
    hw_component_info_t mp_info;
    if (hardware_registry_find_by_id("pump_mixing", &mp_info) == ESP_OK) {
      cp(slot->mixing_pump_id, sizeof(slot->mixing_pump_id), mp_info.component_id);
    } else if (hardware_registry_find_by_id("mixing_pump", &mp_info) == ESP_OK) {
      cp(slot->mixing_pump_id, sizeof(slot->mixing_pump_id), mp_info.component_id);
    }
  }

  if (!slot->mixing_pump_id[0]) {
    xSemaphoreGive(s_mutex);
    return ESP_ERR_NOT_FOUND;
  }

  if (actuator_hal_acquire_component(slot->mixing_pump_id,
                                     ACTUATOR_OWNER_FERTIGATION) != ESP_OK) {
    xSemaphoreGive(s_mutex);
    return ESP_ERR_INVALID_STATE;
  }

  if (actuator_hal_request_component(slot->mixing_pump_id, true,
                                     ACTUATOR_SOURCE_FERTIGATION,
                                     "fertigation_pre_agitation") != ESP_OK) {
    actuator_hal_release_component(slot->mixing_pump_id,
                                   ACTUATOR_OWNER_FERTIGATION);
    xSemaphoreGive(s_mutex);
    return ESP_ERR_INVALID_STATE;
  }

  slot->agitation_active = true;
  slot->agitation_start_ms = wallclock_ms();

  (void)event_mgr_log_command(
      LOG_LEVEL_INFO, "AGITATION_STARTED",
      "Continuous agitation started prior to scheduled delivery.",
      slot->run_id, slot->complex_id, slot->gh_id,
      slot->mixing_pump_id, NULL, slot->configuration_version);

  xSemaphoreGive(s_mutex);
  return ESP_OK;
}

bool fertigation_mgr_is_agitation_active(const char *gh_id,
                                         const char *occurrence_id) {
  if (!s_mutex)
    return false;
  if (xSemaphoreTake(s_mutex, portMAX_DELAY) != pdTRUE)
    return false;
  for (size_t i = 0; i < FERT_MAX_DELIVERY_SLOTS; i++) {
    if (s_delivery_slots[i].occupied && s_delivery_slots[i].agitation_active) {
      if (gh_id && gh_id[0] &&
          strcasecmp(gh_id, s_delivery_slots[i].gh_id) != 0)
        continue;
      if (occurrence_id && occurrence_id[0] &&
          strcmp(occurrence_id, s_delivery_slots[i].occurrence_id) != 0)
        continue;
      xSemaphoreGive(s_mutex);
      return true;
    }
  }
  xSemaphoreGive(s_mutex);
  return false;
}

esp_err_t fertigation_mgr_stop_agitation(const char *gh_id,
                                         const char *occurrence_id) {
  if (!s_mutex)
    return ESP_ERR_INVALID_STATE;
  if (xSemaphoreTake(s_mutex, portMAX_DELAY) != pdTRUE)
    return ESP_FAIL;
  for (size_t i = 0; i < FERT_MAX_DELIVERY_SLOTS; i++) {
    if (s_delivery_slots[i].occupied) {
      if (gh_id && gh_id[0] &&
          strcasecmp(gh_id, s_delivery_slots[i].gh_id) != 0)
        continue;
      if (occurrence_id && occurrence_id[0] &&
          strcmp(occurrence_id, s_delivery_slots[i].occurrence_id) != 0)
        continue;
      if (s_delivery_slots[i].mixing_pump_id[0]) {
        stop_component(s_delivery_slots[i].mixing_pump_id);
        actuator_hal_release_component(s_delivery_slots[i].mixing_pump_id,
                                       ACTUATOR_OWNER_FERTIGATION);
      }
      s_delivery_slots[i].agitation_active = false;
      xSemaphoreGive(s_mutex);
      return ESP_OK;
    }
  }
  xSemaphoreGive(s_mutex);
  return ESP_ERR_NOT_FOUND;
}

mixing_tank_state_t fertigation_mgr_get_mixing_tank_state(const char *gh_id) {
  if (!s_mutex)
    return MIXING_TANK_EMPTY;
  if (xSemaphoreTake(s_mutex, pdMS_TO_TICKS(100)) != pdTRUE)
    return MIXING_TANK_EMPTY;

  /* 1. Check if active preparation (FILLING / MIXING) is running for this GH */
  bool is_filling = false;
  if (s_state == FERT_STATE_PRECHECK || s_state == FERT_STATE_MIXING) {
    if (!gh_id || !gh_id[0] || strcasecmp(gh_id, s_batch.gh_id) == 0) {
      is_filling = true;
    }
  }
  if (!is_filling) {
    for (size_t s = 0; s < FERT_MAX_PREPARATION_SLOTS; s++) {
      if (s_prep_slots[s].occupied &&
          (s_prep_slots[s].state == FERT_STATE_PRECHECK || s_prep_slots[s].state == FERT_STATE_MIXING)) {
        if (!gh_id || !gh_id[0] || strcasecmp(gh_id, s_prep_slots[s].batch.gh_id) == 0) {
          is_filling = true;
          break;
        }
      }
    }
  }

  if (is_filling) {
    xSemaphoreGive(s_mutex);
    return MIXING_TANK_FILLING;
  }

  /* 2. Check if valid mix is ready to fertigate in a delivery slot */
  for (size_t s = 0; s < FERT_MAX_DELIVERY_SLOTS; s++) {
    if (s_delivery_slots[s].occupied) {
      if (!gh_id || !gh_id[0] || strcasecmp(gh_id, s_delivery_slots[s].gh_id) == 0) {
        if (s_delivery_slots[s].state == DELIVERY_SLOT_READY_TO_SEND ||
            s_delivery_slots[s].state == DELIVERY_SLOT_DISTRIBUTING) {
          xSemaphoreGive(s_mutex);
          return MIXING_TANK_READY_TO_FERTIGATE;
        }
      }
    }
  }

  xSemaphoreGive(s_mutex);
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

