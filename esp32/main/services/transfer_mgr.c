#include "services/transfer_mgr.h"
#include "cJSON.h"
#include "config/pin_config.h"
#include "driver/gpio.h"
#include "esp_log.h"
#include "esp_timer.h"
#include "freertos/FreeRTOS.h"
#include "freertos/semphr.h"
#include "freertos/task.h"
#include "hal/actuator_hal.h"
#include "hal/hardware_registry.h"
#include "hal/pcf8574.h"
#include "hal/sensor_hal.h"
#include "services/calibration_mgr.h"
#include "services/event_mgr.h"
#include "services/fertigation_mgr.h"
#include "services/safety_monitor.h"
#include "storage/storage_mgr.h"
#include "utils/psram_task.h"
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <strings.h>
#include <time.h>

static const char *TAG = "WATER_TRANSFER";

typedef struct {
  bool active;
  char source_pump_id[32];
  char dest_valve_id[32];
  uint32_t target_duration_sec;
  uint32_t target_volume_ml;
  uint32_t elapsed_sec;
  int64_t start_time_us;
} generic_transfer_state_t;

typedef struct {
  bool in_use;
  volatile bool abort_requested;
  char abort_reason[48];
  int8_t float_gpio;
  TaskHandle_t task_handle;
  transfer_slot_status_t status;
} gh_transfer_slot_t;

static SemaphoreHandle_t s_mutex = NULL;
static generic_transfer_state_t s_generic = {0};
static gh_transfer_slot_t s_slots[MAX_TRANSFER_GH_SLOTS] = {0};
static transfer_completion_cb_t s_completion_cb = NULL;

static void copy_str(char *dst, size_t dst_len, const char *src) {
  if (!dst || dst_len == 0) return;
  if (!src) {
    dst[0] = '\0';
    return;
  }
  strncpy(dst, src, dst_len - 1);
  dst[dst_len - 1] = '\0';
}

static bool role_matches_any(const char *role, const char *type,
                             const char *const *needles, size_t count) {
  const char *r = role ? role : "";
  const char *t = type ? type : "";
  for (size_t i = 0; i < count; i++) {
    if (strcasestr(r, needles[i]) != NULL || strcasestr(t, needles[i]) != NULL) {
      return true;
    }
  }
  return false;
}

static size_t count_distinct_configured_ghs(void) {
  char seen[8][32] = {{0}};
  size_t seen_cnt = 0;
  size_t comp_cnt = hardware_registry_get_count();
  for (size_t i = 0; i < comp_cnt && seen_cnt < 8; i++) {
    hw_component_info_t info;
    if (hardware_registry_get_by_index(i, &info) != ESP_OK) continue;
    if (info.lifecycle_state != HW_LIFECYCLE_COMMISSIONED &&
        info.lifecycle_state != HW_LIFECYCLE_ENABLED) {
      continue;
    }
    if (info.assignment.gh_id[0] == '\0') continue;
    bool dup = false;
    for (size_t k = 0; k < seen_cnt; k++) {
      if (strcasecmp(seen[k], info.assignment.gh_id) == 0) {
        dup = true;
        break;
      }
    }
    if (!dup) {
      copy_str(seen[seen_cnt], sizeof(seen[0]), info.assignment.gh_id);
      seen_cnt++;
    }
  }
  return seen_cnt;
}

esp_err_t transfer_mgr_resolve_gh_components(
    const char *gh_id, const char *payload_json,
    transfer_protocol_request_t *req) {
  if (!req) return ESP_ERR_INVALID_ARG;
  if (gh_id && gh_id[0] && req->gh_id[0] == '\0') {
    copy_str(req->gh_id, sizeof(req->gh_id), gh_id);
  }
  if (req->gh_id[0] == '\0') {
    return ESP_ERR_INVALID_ARG;
  }

  /* 1. Extract explicit component bindings from executionPlan JSON if present */
  if (payload_json && payload_json[0] != '\0') {
    cJSON *root = cJSON_Parse(payload_json);
    if (root) {
      cJSON *cid = cJSON_GetObjectItem(root, "complexId");
      if (cid && cJSON_IsString(cid) && cid->valuestring[0] &&
          req->complex_id[0] == '\0') {
        copy_str(req->complex_id, sizeof(req->complex_id), cid->valuestring);
      }
      cJSON *tw_l = cJSON_GetObjectItem(root, "targetWaterL");
      cJSON *tw_ml = cJSON_GetObjectItem(root, "targetWaterVolumeMl");
      if (req->target_volume_ml == 0) {
        if (tw_ml && cJSON_IsNumber(tw_ml) && tw_ml->valuedouble > 0) {
          req->target_volume_ml = (uint32_t)tw_ml->valuedouble;
        } else if (tw_l && cJSON_IsNumber(tw_l) && tw_l->valuedouble > 0) {
          req->target_volume_ml = (uint32_t)(tw_l->valuedouble * 1000.0);
        }
      }
      cJSON *dur_s = cJSON_GetObjectItem(root, "durationSec");
      cJSON *dur_m = cJSON_GetObjectItem(root, "durationMin");
      if (req->max_duration_sec == 0) {
        if (dur_s && cJSON_IsNumber(dur_s) && dur_s->valueint > 0) {
          req->max_duration_sec = (uint32_t)dur_s->valueint;
        } else if (dur_m && cJSON_IsNumber(dur_m) && dur_m->valueint > 0) {
          req->max_duration_sec = (uint32_t)(dur_m->valueint * 60);
        }
      }

      cJSON *plan = cJSON_GetObjectItem(root, "executionPlan");
      cJSON *plan_obj = (plan && cJSON_IsObject(plan)) ? plan : root;
      cJSON *comps = cJSON_GetObjectItem(plan_obj, "components");
      if (comps && cJSON_IsObject(comps)) {
        cJSON *mt = cJSON_GetObjectItem(comps, "mixingTank");
        if (mt && cJSON_IsString(mt) && mt->valuestring[0] &&
            req->mixing_tank_id[0] == '\0') {
          copy_str(req->mixing_tank_id, sizeof(req->mixing_tank_id),
                   mt->valuestring);
        }
        cJSON *dp = cJSON_GetObjectItem(comps, "deliveryPump");
        if (!dp) dp = cJSON_GetObjectItem(comps, "distributionPump");
        if (dp && cJSON_IsString(dp) && dp->valuestring[0] &&
            req->delivery_pump_id[0] == '\0') {
          copy_str(req->delivery_pump_id, sizeof(req->delivery_pump_id),
                   dp->valuestring);
        }
        cJSON *mp = cJSON_GetObjectItem(comps, "mixingPump");
        if (mp && cJSON_IsString(mp) && mp->valuestring[0] &&
            req->mixing_pump_id[0] == '\0') {
          copy_str(req->mixing_pump_id, sizeof(req->mixing_pump_id),
                   mp->valuestring);
        }
        cJSON *lv = cJSON_GetObjectItem(comps, "level");
        if (!lv) lv = cJSON_GetObjectItem(comps, "lowerFloat");
        if (lv && cJSON_IsString(lv) && lv->valuestring[0] &&
            req->level_sensor_id[0] == '\0') {
          copy_str(req->level_sensor_id, sizeof(req->level_sensor_id),
                   lv->valuestring);
        }
        cJSON *df = cJSON_GetObjectItem(comps, "deliveryFlow");
        if (!df) df = cJSON_GetObjectItem(comps, "fertFlow");
        if (df && cJSON_IsString(df) && df->valuestring[0] &&
            req->flow_sensor_id[0] == '\0') {
          copy_str(req->flow_sensor_id, sizeof(req->flow_sensor_id),
                   df->valuestring);
        }
        cJSON *rv = cJSON_GetObjectItem(comps, "routingValve");
        if (!rv) rv = cJSON_GetObjectItem(comps, "deliveryValve");
        if (!rv) rv = cJSON_GetObjectItem(comps, "valveResourceId");
        if (rv && cJSON_IsString(rv) && rv->valuestring[0] &&
            req->routing_valve_id[0] == '\0') {
          copy_str(req->routing_valve_id, sizeof(req->routing_valve_id),
                   rv->valuestring);
        }
      }

      cJSON *deliv = cJSON_GetObjectItem(plan_obj, "delivery");
      if (deliv && cJSON_IsObject(deliv)) {
        cJSON *dp = cJSON_GetObjectItem(deliv, "deliveryPumpId");
        if (dp && cJSON_IsString(dp) && dp->valuestring[0] &&
            req->delivery_pump_id[0] == '\0') {
          copy_str(req->delivery_pump_id, sizeof(req->delivery_pump_id),
                   dp->valuestring);
        }
        cJSON *td = cJSON_GetObjectItem(deliv, "targetDeliveredMl");
        if (req->target_volume_ml == 0 && td && cJSON_IsNumber(td) &&
            td->valuedouble > 0) {
          req->target_volume_ml = (uint32_t)td->valuedouble;
        }
        cJSON *ds = cJSON_GetObjectItem(deliv, "durationSec");
        if (req->max_duration_sec == 0 && ds && cJSON_IsNumber(ds) &&
            ds->valueint > 0) {
          req->max_duration_sec = (uint32_t)ds->valueint;
        }
      }
      cJSON_Delete(root);
    }
  }

  /* 2. Resolve from hardware_registry: Pass 1 = explicitly assigned to req->gh_id */
  static const char *const k_tank_roles[] = {"MIXING_TANK", "MIX_TANK"};
  static const char *const k_dist_roles[] = {
      "DIST_PUMP", "DIST_PUMP_GH2", "DISTRIBUTION_PUMP", "DELIVERY_PUMP",
      "FERTIGATION_PUMP", "FERTIGATION_GH2"};
  static const char *const k_mix_roles[] = {
      "MIXING_PUMP", "MIX_PUMP", "MIXING_POND_PUMP", "MIXING_POND_PUMPS"};
  static const char *const k_float_roles[] = {"LOWER_FLOAT", "LOWER_FLOAT_GH2",
                                              "LEVEL_SENSOR", "lower-float"};
  static const char *const k_flow_roles[] = {
      "FLOW_FERT", "DELIVERY_FLOW_SENSOR", "flow-meter-fs400a"};
  /* Option A: valve_gh1 / valve_gh2 are INLET mixing valves, not delivery outlet valves.
   * Only auto-resolve explicit outlet delivery valves here. */
  static const char *const k_valve_roles[] = {"DELIVERY_VALVE", "DIST_VALVE"};

  size_t comp_cnt = hardware_registry_get_count();
  size_t distinct_ghs = count_distinct_configured_ghs();

  for (int pass = 0; pass < 2; pass++) {
    for (size_t i = 0; i < comp_cnt; i++) {
      hw_component_info_t info;
      if (hardware_registry_get_by_index(i, &info) != ESP_OK) continue;
      if (info.lifecycle_state != HW_LIFECYCLE_COMMISSIONED &&
          info.lifecycle_state != HW_LIFECYCLE_ENABLED) {
        continue;
      }
      bool assigned_to_target =
          (info.assignment.gh_id[0] != '\0' &&
           strcasecmp(info.assignment.gh_id, req->gh_id) == 0);
      bool unassigned_complex = (info.assignment.gh_id[0] == '\0');
      /* In single-GH configuration (distinct_ghs <= 1), allow matching the sole
       * configured GH's components even if gh_id alias differs (e.g. "gh1" vs "gh-1").
       * In multi-GH configuration (distinct_ghs > 1), NEVER steal another GH's component! */
      bool single_gh_alias = (distinct_ghs <= 1);

      if (pass == 0 && !assigned_to_target) continue;
      if (pass == 1 && !(unassigned_complex || single_gh_alias)) continue;

      if (req->mixing_tank_id[0] == '\0' &&
          role_matches_any(info.role, info.supported_type_id, k_tank_roles, 2)) {
        copy_str(req->mixing_tank_id, sizeof(req->mixing_tank_id),
                 info.component_id);
      }
      if (req->delivery_pump_id[0] == '\0' &&
          role_matches_any(info.role, info.supported_type_id, k_dist_roles, 6)) {
        copy_str(req->delivery_pump_id, sizeof(req->delivery_pump_id),
                 info.component_id);
      }
      if (req->mixing_pump_id[0] == '\0' &&
          role_matches_any(info.role, info.supported_type_id, k_mix_roles, 4)) {
        copy_str(req->mixing_pump_id, sizeof(req->mixing_pump_id),
                 info.component_id);
      }
      if (req->level_sensor_id[0] == '\0' &&
          role_matches_any(info.role, info.supported_type_id, k_float_roles, 4)) {
        copy_str(req->level_sensor_id, sizeof(req->level_sensor_id),
                 info.component_id);
      }
      if (req->flow_sensor_id[0] == '\0' &&
          role_matches_any(info.role, info.supported_type_id, k_flow_roles, 3)) {
        copy_str(req->flow_sensor_id, sizeof(req->flow_sensor_id),
                 info.component_id);
      }
      if (req->routing_valve_id[0] == '\0' &&
          role_matches_any(info.role, info.supported_type_id, k_valve_roles, 2)) {
        copy_str(req->routing_valve_id, sizeof(req->routing_valve_id),
                 info.component_id);
      }
    }
  }

  /* 3. Canonical GH 1 / GH 2 hardware defaults (SP-081 Dual-GH Support) */
  const bool is_gh2 = hardware_registry_is_gh2(req->gh_id);
  if (req->mixing_tank_id[0] == '\0')
    copy_str(req->mixing_tank_id, sizeof(req->mixing_tank_id),
             is_gh2 ? "tank_mixing_gh2" : "tank_mixing");
  if (req->delivery_pump_id[0] == '\0')
    copy_str(req->delivery_pump_id, sizeof(req->delivery_pump_id),
             is_gh2 ? "pump_dist_gh2" : "pump_dist");
  if (req->mixing_pump_id[0] == '\0')
    copy_str(req->mixing_pump_id, sizeof(req->mixing_pump_id), "pump_mixing");
  if (req->level_sensor_id[0] == '\0')
    copy_str(req->level_sensor_id, sizeof(req->level_sensor_id),
             is_gh2 ? "float_lower_gh2" : "float_lower");
  if (req->flow_sensor_id[0] == '\0')
    copy_str(req->flow_sensor_id, sizeof(req->flow_sensor_id),
             "sensor_flow_fert");

  if (distinct_ghs > 1) {
    /* Multi-GH: verify that any resolved component is NOT explicitly assigned to a different GH */
    hw_component_info_t info;
    if (req->delivery_pump_id[0] != '\0' &&
        hardware_registry_find_by_id(req->delivery_pump_id, &info) == ESP_OK) {
      if (info.assignment.gh_id[0] != '\0' &&
          strcasecmp(info.assignment.gh_id, req->gh_id) != 0) {
        ESP_LOGE(TAG,
                 "Multi-GH isolation violation: delivery_pump '%s' belongs to GH '%s', cannot use for GH '%s'",
                 req->delivery_pump_id, info.assignment.gh_id, req->gh_id);
        req->delivery_pump_id[0] = '\0';
        return ESP_ERR_INVALID_STATE;
      }
    }
    if (req->mixing_tank_id[0] != '\0' &&
        hardware_registry_find_by_id(req->mixing_tank_id, &info) == ESP_OK) {
      if (info.assignment.gh_id[0] != '\0' &&
          strcasecmp(info.assignment.gh_id, req->gh_id) != 0) {
        ESP_LOGE(TAG,
                 "Multi-GH isolation violation: mixing_tank '%s' belongs to GH '%s', cannot use for GH '%s'",
                 req->mixing_tank_id, info.assignment.gh_id, req->gh_id);
        req->mixing_tank_id[0] = '\0';
        return ESP_ERR_INVALID_STATE;
      }
    }
  }

  if (req->max_duration_sec == 0) {
    req->max_duration_sec = 3600;
  }
  return (req->delivery_pump_id[0] != '\0') ? ESP_OK : ESP_ERR_NOT_FOUND;
}

static void stop_and_release_slot_actuators(const transfer_slot_status_t *st) {
  if (!st) return;
  if (st->delivery_pump_id[0] != '\0') {
    esp_err_t p_err = actuator_hal_request_component(st->delivery_pump_id, false,
                                                     ACTUATOR_SOURCE_FERTIGATION,
                                                     "water_transfer_stop");
    if (p_err != ESP_OK) {
      ESP_LOGE(TAG, "water_transfer_stop normal shutdown failed (%s) for '%s', invoking force_off fallback",
               esp_err_to_name(p_err), st->delivery_pump_id);
      (void)actuator_hal_force_off_component(st->delivery_pump_id);
    }
    (void)actuator_hal_release_component(st->delivery_pump_id,
                                         ACTUATOR_OWNER_FERTIGATION);
  }
  if (st->mixing_pump_id[0] != '\0') {
    /* Shared pump_mixing (PCF8574 P3): do NOT turn OFF if another GH transfer slot
     * is still actively running and needs agitation. */
    bool other_slot_using_mix = false;
    if (s_mutex && xSemaphoreTake(s_mutex, pdMS_TO_TICKS(100)) == pdTRUE) {
      for (size_t i = 0; i < MAX_TRANSFER_GH_SLOTS; i++) {
        if (&s_slots[i].status != st && s_slots[i].in_use &&
            s_slots[i].status.active &&
            strcasecmp(s_slots[i].status.mixing_pump_id, st->mixing_pump_id) == 0) {
          other_slot_using_mix = true;
          break;
        }
      }
      xSemaphoreGive(s_mutex);
    }
    if (!other_slot_using_mix) {
      esp_err_t m_err = actuator_hal_request_component(st->mixing_pump_id, false,
                                                       ACTUATOR_SOURCE_FERTIGATION,
                                                       "water_transfer_agitation_stop");
      if (m_err != ESP_OK) {
        (void)actuator_hal_force_off_component(st->mixing_pump_id);
      }
      (void)actuator_hal_release_component(st->mixing_pump_id,
                                           ACTUATOR_OWNER_FERTIGATION);
    }
  }
  if (st->routing_valve_id[0] != '\0') {
    (void)actuator_hal_request_component(st->routing_valve_id, false,
                                         ACTUATOR_SOURCE_FERTIGATION,
                                         "water_transfer_valve_close");
    (void)actuator_hal_release_component(st->routing_valve_id,
                                         ACTUATOR_OWNER_FERTIGATION);
  }
  if (st->is_manual_bypass) {
    actuator_hal_set_dist_dry_run_bypass(false);
  }
}

static void water_transfer_worker_task(void *arg) {
  size_t slot_idx = (size_t)(uintptr_t)arg;
  if (slot_idx >= MAX_TRANSFER_GH_SLOTS) {
    vTaskDelete(NULL);
    return;
  }

  gh_transfer_slot_t *slot = &s_slots[slot_idx];
  const uint32_t poll_ms = 200;
  uint32_t total_ms = slot->status.max_duration_sec * 1000U;
  if (total_ms == 0) total_ms = 3600U * 1000U;
  uint32_t elapsed_ms = 0;
  uint8_t float_dry_confirm_ticks = 0;

  uint32_t start_pulses = sensor_hal_get_fert_flow_pulses();
  float pulses_per_l = calibration_mgr_get_flow_fert_pulses_per_l();
  if (pulses_per_l <= 0.1f) {
    pulses_per_l = FS400A_PULSES_PER_LITER_DEFAULT;
  }
  calibration_record_t cal_rec;
  if (slot->status.flow_sensor_id[0] != '\0' &&
      calibration_mgr_get_record(slot->status.flow_sensor_id, "FLOW_SENSOR",
                                 &cal_rec) == ESP_OK &&
      cal_rec.has_pulses_per_liter && cal_rec.pulses_per_liter > 0.1f) {
    pulses_per_l = cal_rec.pulses_per_liter;
  }

  ESP_LOGI(TAG,
           "WATER TRANSFER WORKER RUNNING: GH=%s cycle=%s occ=%s pump=%s mix=%s float_gpio=%d max_dur=%lus target_ml=%lu",
           slot->status.gh_id, slot->status.cycle_id, slot->status.occurrence_id,
           slot->status.delivery_pump_id, slot->status.mixing_pump_id,
           (int)slot->float_gpio, (unsigned long)slot->status.max_duration_sec,
           (unsigned long)slot->status.target_volume_ml);

  transfer_stop_reason_t stop_reason = TRANSFER_STOP_MAX_DURATION;
  char err_code[48] = {0};

  while (elapsed_ms < total_ms) {
    if (slot->abort_requested) {
      stop_reason = TRANSFER_STOP_MANUAL_ABORT;
      copy_str(err_code, sizeof(err_code),
               slot->abort_reason[0] ? slot->abort_reason : "ABORTED_BY_OPERATOR");
      ESP_LOGW(TAG, "WATER TRANSFER WORKER (GH=%s): Abort requested (%s).",
               slot->status.gh_id, err_code);
      break;
    }

    if (actuator_hal_is_emergency_stopped() || safety_monitor_has_fault()) {
      stop_reason = TRANSFER_STOP_SAFETY_FAULT;
      copy_str(err_code, sizeof(err_code), "SAFETY_INTERLOCK_TRIPPED");
      ESP_LOGE(TAG,
               "WATER TRANSFER WORKER (GH=%s): Emergency stop / safety fault detected — stopping transfer.",
               slot->status.gh_id);
      break;
    }

    int float_lvl = (slot->float_gpio >= 0) ? gpio_get_level((gpio_num_t)slot->float_gpio)
                                            : gpio_get_level(PIN_IN_FLOAT_LOWER);
    /* SP-121: 0 = WET/OK, 1 = DRY/EMPTY */
    if (!slot->status.is_manual_bypass && float_lvl == 1) {
      float_dry_confirm_ticks++;
      if (float_dry_confirm_ticks >= 3) {
        if (slot->status.elapsed_sec <= 2) {
          stop_reason = TRANSFER_STOP_SAFETY_FAULT;
          copy_str(err_code, sizeof(err_code), "TANK_EMPTY_DRY_RUN");
          ESP_LOGW(TAG,
                   "WATER TRANSFER WORKER (GH=%s): Lower float DRY within %lus — dry-run trip!",
                   slot->status.gh_id, (unsigned long)slot->status.elapsed_sec);
        } else {
          stop_reason = TRANSFER_STOP_FLOAT_EMPTY;
          ESP_LOGI(TAG,
                   "WATER TRANSFER WORKER (GH=%s): Lower float reached DRY (GPIO %d = 1) — tank empty, transfer complete!",
                   slot->status.gh_id, (int)slot->float_gpio);
        }
        break;
      }
    } else {
      float_dry_confirm_ticks = 0;
    }

    /* Update flow telemetry if flow sensor is pulsing */
    uint32_t cur_pulses = sensor_hal_get_fert_flow_pulses();
    if (cur_pulses > start_pulses && pulses_per_l > 0.1f) {
      uint32_t delta_p = cur_pulses - start_pulses;
      slot->status.delivered_volume_ml =
          (uint32_t)(((float)delta_p / pulses_per_l) * 1000.0f);
      slot->status.volume_measured = true;
    }

    if (!slot->status.is_manual_bypass && slot->status.target_volume_ml > 0 &&
        slot->status.delivered_volume_ml >= slot->status.target_volume_ml) {
      stop_reason = TRANSFER_STOP_TARGET_VOLUME;
      ESP_LOGI(TAG,
               "WATER TRANSFER WORKER (GH=%s): Target volume reached (%lu / %lu mL) — transfer complete!",
               slot->status.gh_id,
               (unsigned long)slot->status.delivered_volume_ml,
               (unsigned long)slot->status.target_volume_ml);
      break;
    }

    /* Re-assert actuator outputs every 2s to guard against I2C transient glitches */
    if (elapsed_ms > 0 && (elapsed_ms % 2000U) == 0) {
      if (slot->status.delivery_pump_id[0] != '\0') {
        (void)actuator_hal_set_by_component_id(slot->status.delivery_pump_id, true);
      }
      if (slot->status.mixing_pump_id[0] != '\0') {
        (void)actuator_hal_set_by_component_id(slot->status.mixing_pump_id, true);
      }
    }

    vTaskDelay(pdMS_TO_TICKS(poll_ms));
    elapsed_ms += poll_ms;
    slot->status.elapsed_sec = elapsed_ms / 1000U;
  }

  /* Safe stop all actuators for this GH slot */
  stop_and_release_slot_actuators(&slot->status);

  bool success = (stop_reason == TRANSFER_STOP_FLOAT_EMPTY ||
                  stop_reason == TRANSFER_STOP_TARGET_VOLUME ||
                  stop_reason == TRANSFER_STOP_MAX_DURATION);

  if (success) {
    const char *stop_lbl =
        stop_reason == TRANSFER_STOP_FLOAT_EMPTY
            ? "TANGKI_HABIS_NORMAL"
            : (stop_reason == TRANSFER_STOP_TARGET_VOLUME
                   ? "TARGET_VOLUME_TERCAPAI"
                   : "DURASI_SELESAI");
    char msg[416];
    snprintf(msg, sizeof(msg),
             "FERTIGASI SUKSES [%s] durasi=%lus target=%lumL terkirim=%lumL terukur=%d alasan=%s [gh=%s occ=%s batch=%s cycle=%s]",
             slot->status.gh_id, (unsigned long)slot->status.elapsed_sec,
             (unsigned long)slot->status.target_volume_ml,
             (unsigned long)slot->status.delivered_volume_ml,
             slot->status.volume_measured ? 1 : 0, stop_lbl,
             slot->status.gh_id, slot->status.occurrence_id,
             slot->status.batch_id, slot->status.cycle_id);
    (void)event_mgr_log_context(LOG_LEVEL_INFO, "FERTIGATION", "FERTIGATION_COMPLETED",
                                msg, NULL, slot->status.gh_id,
                                slot->status.delivery_pump_id, NULL, 0);
  } else {
    const char *reason_lbl = err_code[0] ? err_code : "TRANSFER_STOPPED";
    char msg[416];
    snprintf(msg, sizeof(msg),
             "FERTIGASI GAGAL [%s] tahap=TRANSFER alasan=%s durasi=%lus terkirim=%lumL terukur=%d [gh=%s occ=%s batch=%s cycle=%s]",
             slot->status.gh_id, reason_lbl,
             (unsigned long)slot->status.elapsed_sec,
             (unsigned long)slot->status.delivered_volume_ml,
             slot->status.volume_measured ? 1 : 0, slot->status.gh_id,
             slot->status.occurrence_id, slot->status.batch_id,
             slot->status.cycle_id);
    (void)event_mgr_log_context(
        stop_reason == TRANSFER_STOP_MANUAL_ABORT ? LOG_LEVEL_WARNING
                                                  : LOG_LEVEL_ERROR,
        "FERTIGATION", "FERTIGATION_FAILED", msg, NULL,
        slot->status.gh_id, slot->status.delivery_pump_id, NULL, 0);
  }

  transfer_slot_status_t final_snapshot;
  transfer_completion_cb_t cb = NULL;

  if (s_mutex) xSemaphoreTake(s_mutex, portMAX_DELAY);
  slot->status.active = false;
  slot->status.stop_reason = stop_reason;
  copy_str(slot->status.error_code, sizeof(slot->status.error_code), err_code);
  final_snapshot = slot->status;
  slot->in_use = false;
  slot->abort_requested = false;
  slot->task_handle = NULL;
  cb = s_completion_cb;
  if (s_mutex) xSemaphoreGive(s_mutex);

  /* Update fertigation_mgr slot & state */
  if (success) {
    fertigation_mgr_set_mixing_tank_state(final_snapshot.gh_id, "kosong", 0.0f);
  }
  fertigation_mgr_complete_delivery(final_snapshot.gh_id,
                                    final_snapshot.occurrence_id, success,
                                    final_snapshot.error_code);

  /* Append durable fertigation run record to MicroSD / SPIFFS fallback */
  cJSON *run_obj = cJSON_CreateObject();
  if (run_obj) {
    cJSON_AddStringToObject(run_obj, "batchId",
                            final_snapshot.batch_id[0] ? final_snapshot.batch_id
                                                       : final_snapshot.cycle_id);
    cJSON_AddStringToObject(run_obj, "name",
                            final_snapshot.schedule_id[0]
                                ? final_snapshot.schedule_id
                                : final_snapshot.batch_id);
    cJSON_AddStringToObject(run_obj, "ghId", final_snapshot.gh_id);
    cJSON_AddStringToObject(run_obj, "complexId", final_snapshot.complex_id);
    cJSON_AddNumberToObject(run_obj, "targetVolumeMl",
                            final_snapshot.target_volume_ml);
    cJSON_AddNumberToObject(run_obj, "deliveredVolumeMl",
                            final_snapshot.delivered_volume_ml);
    cJSON_AddBoolToObject(run_obj, "volumeMeasured",
                          final_snapshot.volume_measured);
    cJSON_AddNumberToObject(run_obj, "actualDurationSec",
                            final_snapshot.elapsed_sec);
    cJSON_AddStringToObject(run_obj, "status", success ? "SUCCESS" : "FAILED");
    cJSON_AddNumberToObject(run_obj, "completedAt", (double)time(NULL));
    char *run_str = cJSON_PrintUnformatted(run_obj);
    if (run_str) {
      (void)storage_mgr_append_fertigation_run(run_str);
      free(run_str);
    }
    cJSON_Delete(run_obj);
  }

  if (cb) {
    cb(&final_snapshot, success);
  }

  vTaskDelete(NULL);
}

static void generic_transfer_task(void *arg) {
  (void)arg;
  while (1) {
    vTaskDelay(pdMS_TO_TICKS(1000));
    if (!s_mutex) continue;
    xSemaphoreTake(s_mutex, portMAX_DELAY);
    if (!s_generic.active) {
      xSemaphoreGive(s_mutex);
      continue;
    }
    if (safety_monitor_has_fault() || actuator_hal_is_emergency_stopped()) {
      ESP_LOGE(TAG, "Safety fault active. Aborting generic water transfer.");
      xSemaphoreGive(s_mutex);
      (void)transfer_mgr_stop();
      continue;
    }
    s_generic.elapsed_sec++;
    if (s_generic.target_duration_sec > 0 &&
        s_generic.elapsed_sec >= s_generic.target_duration_sec) {
      ESP_LOGI(TAG, "Generic water transfer duration reached (%lu sec).",
               (unsigned long)s_generic.elapsed_sec);
      xSemaphoreGive(s_mutex);
      (void)transfer_mgr_stop();
      continue;
    }
    xSemaphoreGive(s_mutex);
  }
}

static bool s_initialized = false;

esp_err_t transfer_mgr_init(void) {
  if (s_initialized) {
    return ESP_OK;
  }
  if (!s_mutex) {
    s_mutex = xSemaphoreCreateMutex();
    if (!s_mutex) return ESP_ERR_NO_MEM;
  }
  memset(&s_generic, 0, sizeof(s_generic));
  memset(s_slots, 0, sizeof(s_slots));

  TaskHandle_t h = psram_task_create_pinned(generic_transfer_task, "transfer_mgr",
                                            3072, NULL, 5, NULL, 1);
  if (h == NULL) {
    ESP_LOGE(TAG, "Failed to create transfer_mgr task");
    return ESP_FAIL;
  }
  s_initialized = true;
  ESP_LOGI(TAG, "Water Transfer & Fertigation Protocol Manager initialized.");
  return ESP_OK;
}

void transfer_mgr_register_completion_cb(transfer_completion_cb_t cb) {
  if (s_mutex) xSemaphoreTake(s_mutex, portMAX_DELAY);
  s_completion_cb = cb;
  if (s_mutex) xSemaphoreGive(s_mutex);
}

esp_err_t protocol_water_transfer_start(const transfer_protocol_request_t *req,
                                        char *out_err, size_t max_err_len) {
  if (out_err && max_err_len > 0) out_err[0] = '\0';
  if (!req || req->gh_id[0] == '\0') {
    copy_str(out_err, max_err_len, "INVALID_GH_TARGET");
    return ESP_ERR_INVALID_ARG;
  }
  if (!s_mutex) {
    s_mutex = xSemaphoreCreateMutex();
    if (!s_mutex) return ESP_ERR_NO_MEM;
  }

  /* 1. Safety & Interlock Precheck */
  if (actuator_hal_is_emergency_stopped() || safety_monitor_has_fault() ||
      !safety_monitor_allows_commands()) {
    copy_str(out_err, max_err_len, "SAFETY_INTERLOCK_ACTIVE");
    ESP_LOGE(TAG,
             "protocol_water_transfer_start rejected (GH=%s): safety interlock or E-Stop active.",
             req->gh_id);
    return ESP_ERR_INVALID_STATE;
  }

  /* 2. Resolve GH-specific components */
  transfer_protocol_request_t resolved = *req;
  esp_err_t res_err =
      transfer_mgr_resolve_gh_components(req->gh_id, NULL, &resolved);
  if (res_err != ESP_OK || resolved.delivery_pump_id[0] == '\0') {
    copy_str(out_err, max_err_len,
             res_err == ESP_ERR_INVALID_STATE ? "MULTI_GH_COMPONENT_CONFLICT"
                                              : "MISSING_DELIVERY_PUMP");
    ESP_LOGE(TAG,
             "protocol_water_transfer_start rejected (GH=%s): failed to resolve delivery pump (%s).",
             req->gh_id, out_err && out_err[0] ? out_err : "NOT_FOUND");
    return (res_err != ESP_OK) ? res_err : ESP_ERR_NOT_FOUND;
  }

  /* Verify delivery pump is operational if registered in hardware_registry */
  hw_component_info_t pump_info;
  if (hardware_registry_find_by_id(resolved.delivery_pump_id, &pump_info) ==
      ESP_OK) {
    if (pump_info.lifecycle_state != HW_LIFECYCLE_COMMISSIONED &&
        pump_info.lifecycle_state != HW_LIFECYCLE_ENABLED) {
      copy_str(out_err, max_err_len, "DELIVERY_PUMP_NOT_OPERATIONAL");
      ESP_LOGE(TAG,
               "protocol_water_transfer_start rejected (GH=%s): delivery pump '%s' not operational.",
               resolved.gh_id, resolved.delivery_pump_id);
      return ESP_ERR_INVALID_STATE;
    }
  }

  /* 3. Resolve lower float sensor GPIO (GH 1 = GPIO 10, GH 2 = GPIO 2) and perform dry-run precheck */
  int8_t float_gpio = hardware_registry_is_gh2(resolved.gh_id)
                          ? PIN_IN_FLOAT_LOWER_GH2
                          : PIN_IN_FLOAT_LOWER;
  if (resolved.level_sensor_id[0] != '\0') {
    int8_t reg_gpio = -1;
    if (hardware_registry_resolve_gpio(resolved.level_sensor_id, &reg_gpio) ==
            ESP_OK &&
        reg_gpio >= 0) {
      float_gpio = reg_gpio;
    }
  }

  int float_lvl = gpio_get_level((gpio_num_t)float_gpio);
  /* SP-121: 0 = WET/OK, 1 = DRY/EMPTY */
  if (!resolved.is_manual_bypass && float_lvl == 1) {
    copy_str(out_err, max_err_len, "TANK_EMPTY_DRY_RUN");
    ESP_LOGE(TAG,
             "protocol_water_transfer_start ABORTED (GH=%s): Mixing tank is EMPTY (float '%s' GPIO %d = 1/DRY). Refusing dry-run!",
             resolved.gh_id, resolved.level_sensor_id, (int)float_gpio);
    {
      char dry_msg[416];
      snprintf(dry_msg, sizeof(dry_msg),
               "FERTIGASI GAGAL [%s] tahap=PRECHECK alasan=TANK_EMPTY_DRY_RUN: Tandon mixing kosong saat akan dimulai (proteksi dry-run) [gh=%s occ=%s batch=%s cycle=%s]",
               resolved.gh_id, resolved.gh_id, resolved.occurrence_id,
               resolved.batch_id, resolved.cycle_id);
      (void)event_mgr_log_context(LOG_LEVEL_ERROR, "FERTIGATION",
                                  "FERTIGATION_ABORTED_DRY", dry_msg, NULL,
                                  resolved.gh_id, resolved.delivery_pump_id, NULL, 0);
    }
    fertigation_mgr_complete_delivery(resolved.gh_id, resolved.occurrence_id,
                                      false, "TANK_EMPTY_DRY_RUN");
    return ESP_ERR_INVALID_STATE;
  }

  /* 4. Check slot availability, idempotency, and shared actuator conflicts under lock */
  xSemaphoreTake(s_mutex, portMAX_DELAY);
  int free_idx = -1;
  for (size_t i = 0; i < MAX_TRANSFER_GH_SLOTS; i++) {
    if (s_slots[i].in_use && s_slots[i].status.active) {
      if (strcasecmp(s_slots[i].status.gh_id, resolved.gh_id) == 0) {
        /* Idempotent guard: if the exact same occurrence/timestamp is already running, return ESP_OK */
        if ((resolved.occurrence_id[0] != '\0' &&
             strcmp(s_slots[i].status.occurrence_id, resolved.occurrence_id) == 0) ||
            (resolved.occ_time > 0 &&
             s_slots[i].status.occ_time == resolved.occ_time)) {
          xSemaphoreGive(s_mutex);
          ESP_LOGI(TAG,
                   "protocol_water_transfer_start (GH=%s, occ=%s): already running (idempotent skip).",
                   resolved.gh_id, resolved.occurrence_id);
          return ESP_OK;
        }
        xSemaphoreGive(s_mutex);
        copy_str(out_err, max_err_len, "GH_TRANSFER_ALREADY_RUNNING");
        return ESP_ERR_INVALID_STATE;
      }
      /* Check shared physical actuator collision across GHs */
      if (strcasecmp(s_slots[i].status.delivery_pump_id,
                     resolved.delivery_pump_id) == 0 ||
          (resolved.routing_valve_id[0] != '\0' &&
           strcasecmp(s_slots[i].status.routing_valve_id,
                      resolved.routing_valve_id) == 0)) {
        xSemaphoreGive(s_mutex);
        copy_str(out_err, max_err_len, "SHARED_ACTUATOR_BUSY");
        ESP_LOGW(TAG,
                 "protocol_water_transfer_start deferred (GH=%s): actuator '%s' busy serving GH '%s'.",
                 resolved.gh_id, resolved.delivery_pump_id,
                 s_slots[i].status.gh_id);
        return ESP_ERR_INVALID_STATE;
      }
    } else if (!s_slots[i].in_use && free_idx < 0) {
      free_idx = (int)i;
    }
  }

  if (free_idx < 0) {
    xSemaphoreGive(s_mutex);
    copy_str(out_err, max_err_len, "NO_TRANSFER_SLOT_AVAILABLE");
    return ESP_ERR_NO_MEM;
  }

  gh_transfer_slot_t *slot = &s_slots[free_idx];
  memset(slot, 0, sizeof(*slot));
  slot->in_use = true;
  slot->float_gpio = float_gpio;
  slot->status.active = false; /* Only set true AFTER actuator activation succeeds */
  copy_str(slot->status.gh_id, sizeof(slot->status.gh_id), resolved.gh_id);
  copy_str(slot->status.complex_id, sizeof(slot->status.complex_id),
           resolved.complex_id);
  copy_str(slot->status.cycle_id, sizeof(slot->status.cycle_id),
           resolved.cycle_id);
  copy_str(slot->status.schedule_id, sizeof(slot->status.schedule_id),
           resolved.schedule_id);
  copy_str(slot->status.occurrence_id, sizeof(slot->status.occurrence_id),
           resolved.occurrence_id);
  copy_str(slot->status.batch_id, sizeof(slot->status.batch_id),
           resolved.batch_id);
  slot->status.occ_time = resolved.occ_time;
  slot->status.max_duration_sec =
      resolved.max_duration_sec > 0 ? resolved.max_duration_sec : 3600;
  slot->status.target_volume_ml = resolved.target_volume_ml;
  copy_str(slot->status.mixing_tank_id, sizeof(slot->status.mixing_tank_id),
           resolved.mixing_tank_id);
  copy_str(slot->status.delivery_pump_id, sizeof(slot->status.delivery_pump_id),
           resolved.delivery_pump_id);
  copy_str(slot->status.mixing_pump_id, sizeof(slot->status.mixing_pump_id),
           resolved.mixing_pump_id);
  copy_str(slot->status.routing_valve_id, sizeof(slot->status.routing_valve_id),
           resolved.routing_valve_id);
  copy_str(slot->status.level_sensor_id, sizeof(slot->status.level_sensor_id),
           resolved.level_sensor_id);
  copy_str(slot->status.flow_sensor_id, sizeof(slot->status.flow_sensor_id),
           resolved.flow_sensor_id);
  slot->status.is_manual_bypass = resolved.is_manual_bypass;
  slot->status.started_at = (int64_t)time(NULL);
  xSemaphoreGive(s_mutex);

  /* 5. Physically acquire and activate actuators BEFORE reporting active status */
  if (resolved.is_manual_bypass) {
    actuator_hal_set_dist_dry_run_bypass(true);
  }

  if (resolved.routing_valve_id[0] != '\0') {
    esp_err_t v_acq = actuator_hal_acquire_component(
        resolved.routing_valve_id, ACTUATOR_OWNER_FERTIGATION);
    esp_err_t v_req = (v_acq == ESP_OK)
                          ? actuator_hal_request_component(
                                resolved.routing_valve_id, true,
                                ACTUATOR_SOURCE_FERTIGATION,
                                "water_transfer_valve_open")
                          : v_acq;
    if (v_req != ESP_OK) {
      if (v_acq == ESP_OK) {
        (void)actuator_hal_release_component(resolved.routing_valve_id,
                                             ACTUATOR_OWNER_FERTIGATION);
      }
      if (resolved.is_manual_bypass) {
        actuator_hal_set_dist_dry_run_bypass(false);
      }
      xSemaphoreTake(s_mutex, portMAX_DELAY);
      slot->in_use = false;
      xSemaphoreGive(s_mutex);
      copy_str(out_err, max_err_len, "ROUTING_VALVE_ACTIVATION_FAILED");
      return v_req;
    }
  }

  esp_err_t p_acq = actuator_hal_acquire_component(resolved.delivery_pump_id,
                                                   ACTUATOR_OWNER_FERTIGATION);
  esp_err_t p_req = (p_acq == ESP_OK)
                        ? actuator_hal_request_component(
                              resolved.delivery_pump_id, true,
                              ACTUATOR_SOURCE_FERTIGATION,
                              resolved.is_manual_bypass
                                  ? "manual_water_transfer_bypass"
                                  : "water_transfer_protocol_start")
                        : p_acq;
  if (p_req != ESP_OK) {
    ESP_LOGE(TAG,
             "protocol_water_transfer_start FAILED (GH=%s): delivery pump '%s' activation failed (%s).",
             resolved.gh_id, resolved.delivery_pump_id, esp_err_to_name(p_req));
    stop_and_release_slot_actuators(&slot->status);
    xSemaphoreTake(s_mutex, portMAX_DELAY);
    slot->in_use = false;
    xSemaphoreGive(s_mutex);
    copy_str(out_err, max_err_len, "ACTUATOR_ACTIVATION_FAILED");
    {
      char act_msg[416];
      snprintf(act_msg, sizeof(act_msg),
               "FERTIGASI GAGAL [%s] tahap=PRECHECK alasan=ACTUATOR_ACTIVATION_FAILED: Gagal mengaktifkan pompa distribusi '%s' [gh=%s occ=%s batch=%s cycle=%s]",
               resolved.gh_id, resolved.delivery_pump_id, resolved.gh_id,
               resolved.occurrence_id, resolved.batch_id, resolved.cycle_id);
      (void)event_mgr_log_context(LOG_LEVEL_ERROR, "FERTIGATION",
                                  "FERTIGATION_ACTUATOR_FAULT", act_msg, NULL,
                                  resolved.gh_id, resolved.delivery_pump_id, NULL, 0);
    }
    fertigation_mgr_complete_delivery(resolved.gh_id, resolved.occurrence_id,
                                      false, "ACTUATOR_ACTIVATION_FAILED");
    return p_req;
  }

  /* Activate mixing pump for continuous homogeneous agitation during delivery */
  if (resolved.mixing_pump_id[0] != '\0') {
    if (actuator_hal_acquire_component(resolved.mixing_pump_id,
                                       ACTUATOR_OWNER_FERTIGATION) == ESP_OK) {
      (void)actuator_hal_request_component(
          resolved.mixing_pump_id, true, ACTUATOR_SOURCE_FERTIGATION,
          "water_transfer_continuous_agitation");
    }
  }

  /* 6. Commit active state & spawn monitoring worker task */
  xSemaphoreTake(s_mutex, portMAX_DELAY);
  slot->status.active = true;
  xSemaphoreGive(s_mutex);

  fertigation_mgr_mark_delivering(resolved.gh_id, resolved.occurrence_id,
                                  resolved.batch_id,
                                  resolved.delivery_pump_id);

  /* Use internal DRAM stack (xTaskCreatePinnedToCore) because water_transfer_worker_task
   * persists ready_slots.json and fertigation run records to SPIFFS/MicroSD. */
  BaseType_t task_ok = xTaskCreatePinnedToCore(
      water_transfer_worker_task, "water_xfer_wrk", 6144,
      (void *)(uintptr_t)free_idx, 5, &slot->task_handle, 1);
  if (task_ok != pdPASS) {
    ESP_LOGE(TAG,
             "protocol_water_transfer_start (GH=%s): failed to spawn worker task — stopping actuators.",
             resolved.gh_id);
    stop_and_release_slot_actuators(&slot->status);
    xSemaphoreTake(s_mutex, portMAX_DELAY);
    slot->status.active = false;
    slot->in_use = false;
    xSemaphoreGive(s_mutex);
    fertigation_mgr_complete_delivery(resolved.gh_id, resolved.occurrence_id,
                                      false, "WORKER_TASK_SPAWN_FAILED");
    copy_str(out_err, max_err_len, "WORKER_TASK_SPAWN_FAILED");
    return ESP_ERR_NO_MEM;
  }

  {
    char start_diag[416];
    snprintf(start_diag, sizeof(start_diag),
             "%s [gh=%s occ=%s batch=%s cycle=%s]",
             resolved.is_manual_bypass
                 ? "Transfer air manual dimulai: Pompa distribusi & pengaduk ON."
                 : "Protokol fertigasi dimulai: Pompa distribusi & pengaduk ON.",
             resolved.gh_id, resolved.occurrence_id, resolved.batch_id,
             resolved.cycle_id);
    (void)event_mgr_log(LOG_LEVEL_INFO, "FERTIGATION_DIAG",
                        "FERTIGATION_STARTED", start_diag,
                        resolved.delivery_pump_id);
  }

  return ESP_OK;
}

esp_err_t transfer_mgr_start_fertigation(const transfer_protocol_request_t *req,
                                         char *out_err, size_t max_err_len) {
  return protocol_water_transfer_start(req, out_err, max_err_len);
}

esp_err_t transfer_mgr_start_fertigation_simple(const char *gh_id,
                                                int64_t occ_time,
                                                uint32_t max_duration_sec) {
  transfer_protocol_request_t req = {0};
  copy_str(req.gh_id, sizeof(req.gh_id),
           (gh_id && gh_id[0]) ? gh_id : "gh1");
  req.occ_time = occ_time;
  req.max_duration_sec = max_duration_sec > 0 ? max_duration_sec : 3600;
  req.is_manual_bypass = false;
  char err_code[48] = {0};
  return protocol_water_transfer_start(&req, err_code, sizeof(err_code));
}

esp_err_t transfer_mgr_start_fertigation_bypass(const char *gh_id,
                                                uint32_t duration_sec) {
  transfer_protocol_request_t req = {0};
  copy_str(req.gh_id, sizeof(req.gh_id),
           (gh_id && gh_id[0]) ? gh_id : "gh1");
  req.occ_time = (int64_t)time(NULL);
  req.max_duration_sec = duration_sec > 0 ? duration_sec : 300;
  req.is_manual_bypass = true;
  char err_code[48] = {0};
  return protocol_water_transfer_start(&req, err_code, sizeof(err_code));
}

esp_err_t transfer_mgr_stop_gh(const char *gh_id, const char *reason) {
  if (!s_mutex) return ESP_ERR_INVALID_STATE;
  bool found = false;
  xSemaphoreTake(s_mutex, portMAX_DELAY);
  for (size_t i = 0; i < MAX_TRANSFER_GH_SLOTS; i++) {
    if (s_slots[i].in_use && s_slots[i].status.active) {
      if (!gh_id || gh_id[0] == '\0' ||
          strcasecmp(s_slots[i].status.gh_id, gh_id) == 0) {
        s_slots[i].abort_requested = true;
        copy_str(s_slots[i].abort_reason, sizeof(s_slots[i].abort_reason),
                 reason ? reason : "MANUAL_ABORT");
        stop_and_release_slot_actuators(&s_slots[i].status);
        found = true;
      }
    }
  }
  xSemaphoreGive(s_mutex);
  return found ? ESP_OK : ESP_ERR_NOT_FOUND;
}

esp_err_t transfer_mgr_stop_all(const char *reason) {
  (void)transfer_mgr_stop();
  return transfer_mgr_stop_gh(NULL, reason);
}

bool transfer_mgr_is_fertigation_running(void) {
  if (!s_mutex) return false;
  bool running = false;
  xSemaphoreTake(s_mutex, portMAX_DELAY);
  for (size_t i = 0; i < MAX_TRANSFER_GH_SLOTS; i++) {
    if (s_slots[i].in_use && s_slots[i].status.active) {
      running = true;
      break;
    }
  }
  xSemaphoreGive(s_mutex);
  return running;
}

bool transfer_mgr_is_gh_running(const char *gh_id) {
  if (!gh_id || gh_id[0] == '\0' || !s_mutex) return false;
  bool running = false;
  xSemaphoreTake(s_mutex, portMAX_DELAY);
  for (size_t i = 0; i < MAX_TRANSFER_GH_SLOTS; i++) {
    if (s_slots[i].in_use && s_slots[i].status.active &&
        strcasecmp(s_slots[i].status.gh_id, gh_id) == 0) {
      running = true;
      break;
    }
  }
  xSemaphoreGive(s_mutex);
  return running;
}

bool transfer_mgr_is_active_delivery_healthy(void) {
  if (!s_mutex) return false;
  bool healthy = false;
  xSemaphoreTake(s_mutex, portMAX_DELAY);
  for (size_t i = 0; i < MAX_TRANSFER_GH_SLOTS; i++) {
    if (s_slots[i].in_use && s_slots[i].status.active && s_slots[i].task_handle != NULL) {
      eTaskState st = eTaskGetState(s_slots[i].task_handle);
      if (st != eDeleted && !s_slots[i].abort_requested) {
        healthy = true;
        break;
      }
    }
  }
  xSemaphoreGive(s_mutex);
  return healthy;
}

esp_err_t transfer_mgr_get_gh_status(const char *gh_id,
                                     transfer_slot_status_t *out_status) {
  if (!gh_id || gh_id[0] == '\0' || !out_status || !s_mutex) {
    return ESP_ERR_INVALID_ARG;
  }
  esp_err_t err = ESP_ERR_NOT_FOUND;
  xSemaphoreTake(s_mutex, portMAX_DELAY);
  for (size_t i = 0; i < MAX_TRANSFER_GH_SLOTS; i++) {
    if (s_slots[i].status.gh_id[0] != '\0' &&
        strcasecmp(s_slots[i].status.gh_id, gh_id) == 0) {
      *out_status = s_slots[i].status;
      err = ESP_OK;
      if (s_slots[i].in_use) {
        break;
      }
    }
  }
  xSemaphoreGive(s_mutex);
  return err;
}

esp_err_t transfer_mgr_start(const char *source_pump_id,
                             const char *dest_valve_id, uint32_t duration_sec) {
  if (!source_pump_id || strlen(source_pump_id) == 0) {
    return ESP_ERR_INVALID_ARG;
  }
  if (duration_sec == 0) {
    return ESP_ERR_INVALID_ARG;
  }
  if (!safety_monitor_allows_commands() ||
      actuator_hal_is_emergency_stopped()) {
    return ESP_ERR_INVALID_STATE;
  }
  if (!s_mutex) return ESP_ERR_INVALID_STATE;

  xSemaphoreTake(s_mutex, portMAX_DELAY);
  if (s_generic.active) {
    xSemaphoreGive(s_mutex);
    return ESP_ERR_INVALID_STATE;
  }
  if (!hardware_registry_is_operational(source_pump_id)) {
    xSemaphoreGive(s_mutex);
    return ESP_ERR_INVALID_STATE;
  }
  if (dest_valve_id && strlen(dest_valve_id) > 0) {
    if (!hardware_registry_is_operational(dest_valve_id)) {
      xSemaphoreGive(s_mutex);
      return ESP_ERR_INVALID_STATE;
    }
  }
  if (dest_valve_id && strlen(dest_valve_id) > 0) {
    esp_err_t err = actuator_hal_acquire_component(dest_valve_id,
                                                   ACTUATOR_OWNER_SCHEDULER);
    if (err == ESP_OK) {
      err = actuator_hal_request_component(dest_valve_id, true,
                                           ACTUATOR_SOURCE_SCHEDULER,
                                           "water_transfer_valve_open");
      if (err != ESP_OK) {
        (void)actuator_hal_release_component(dest_valve_id,
                                             ACTUATOR_OWNER_SCHEDULER);
      }
    }
    if (err != ESP_OK) {
      xSemaphoreGive(s_mutex);
      return err;
    }
  }
  esp_err_t err = actuator_hal_acquire_component(source_pump_id,
                                                 ACTUATOR_OWNER_SCHEDULER);
  if (err == ESP_OK) {
    err = actuator_hal_request_component(source_pump_id, true,
                                         ACTUATOR_SOURCE_SCHEDULER,
                                         "water_transfer_pump_start");
    if (err != ESP_OK) {
      (void)actuator_hal_release_component(source_pump_id,
                                           ACTUATOR_OWNER_SCHEDULER);
    }
  }
  if (err != ESP_OK) {
    if (dest_valve_id && strlen(dest_valve_id) > 0) {
      (void)actuator_hal_request_component(dest_valve_id, false,
                                           ACTUATOR_SOURCE_SCHEDULER,
                                           "water_transfer_rollback_valve_off");
      (void)actuator_hal_release_component(dest_valve_id,
                                           ACTUATOR_OWNER_SCHEDULER);
    }
    xSemaphoreGive(s_mutex);
    return err;
  }

  copy_str(s_generic.source_pump_id, sizeof(s_generic.source_pump_id),
           source_pump_id);
  if (dest_valve_id && strlen(dest_valve_id) > 0) {
    copy_str(s_generic.dest_valve_id, sizeof(s_generic.dest_valve_id),
             dest_valve_id);
  } else {
    s_generic.dest_valve_id[0] = '\0';
  }
  s_generic.target_duration_sec = duration_sec;
  s_generic.target_volume_ml = 0;
  s_generic.elapsed_sec = 0;
  s_generic.start_time_us = esp_timer_get_time();
  s_generic.active = true;
  xSemaphoreGive(s_mutex);

  event_mgr_log(LOG_LEVEL_INFO, "TRANSFER", "WATER_TRANSFER_STARTED",
                "Water transfer started.", source_pump_id);
  return ESP_OK;
}

esp_err_t transfer_mgr_stop(void) {
  if (!s_mutex) return ESP_ERR_INVALID_STATE;
  xSemaphoreTake(s_mutex, portMAX_DELAY);
  if (!s_generic.active) {
    xSemaphoreGive(s_mutex);
    return ESP_OK;
  }
  (void)actuator_hal_request_component(s_generic.source_pump_id, false,
                                       ACTUATOR_SOURCE_SAFETY,
                                       "transfer_stop");
  (void)actuator_hal_release_component(s_generic.source_pump_id,
                                       ACTUATOR_OWNER_SCHEDULER);
  if (strlen(s_generic.dest_valve_id) > 0) {
    (void)actuator_hal_request_component(s_generic.dest_valve_id, false,
                                         ACTUATOR_SOURCE_SAFETY,
                                         "transfer_stop");
    (void)actuator_hal_release_component(s_generic.dest_valve_id,
                                         ACTUATOR_OWNER_SCHEDULER);
  }
  event_mgr_log(LOG_LEVEL_INFO, "TRANSFER", "WATER_TRANSFER_STOPPED",
                "Water transfer stopped (MANUAL)", s_generic.source_pump_id);
  s_generic.active = false;
  memset(&s_generic, 0, sizeof(s_generic));
  xSemaphoreGive(s_mutex);
  return ESP_OK;
}

transfer_state_t transfer_mgr_get_state(void) {
  if (s_generic.active || transfer_mgr_is_fertigation_running()) {
    return TRANSFER_STATE_PUMPING;
  }
  return TRANSFER_STATE_IDLE;
}

bool transfer_mgr_is_active(void) {
  return s_generic.active || transfer_mgr_is_fertigation_running();
}
