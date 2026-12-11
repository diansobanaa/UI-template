#include "services/telemetry_mgr.h"
#include "cJSON.h"
#include "config/pin_config.h"
#include "config/system_config.h"
#include "driver/gpio.h"
#include "esp_attr.h"
#include "esp_heap_caps.h"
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
#include "services/event_mgr.h"
#include "storage/storage_mgr.h"
#include "storage/telemetry_store.h"
#include <errno.h>
#include <inttypes.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <strings.h>
#include <time.h>

static const char *TAG = "TELEMETRY_MGR";
#define TELEMETRY_SEQUENCE_BLOCK 4096U
#define TELEMETRY_HISTORY_BUFFER_BYTES (64U * 1024U)

static telemetry_snapshot_t s_snapshot = {0};
static StaticSemaphore_t s_snap_mutex_buf;
static SemaphoreHandle_t s_snap_mutex = NULL;
static uint64_t s_next_sequence = 1;
static uint64_t s_sequence_end = 0;
static bool s_storage_degraded = false;
typedef struct {
  char sensor_id[32];
  uint8_t fail_streak; /* Consecutive failure count */
  bool fault_latched;  /* True if SENSOR_FAULT event has been logged */
  bool ever_seen;      /* True if sensor has been sampled at least once */
} sensor_fault_latch_t;

#define MAX_SENSOR_LATCHES 32
static sensor_fault_latch_t s_sensor_latches[MAX_SENSOR_LATCHES];

static sensor_fault_latch_t *get_sensor_latch(const char *sensor_id) {
  if (!sensor_id || !sensor_id[0])
    return NULL;
  for (size_t i = 0; i < MAX_SENSOR_LATCHES; ++i) {
    if (s_sensor_latches[i].sensor_id[0] &&
        strncmp(s_sensor_latches[i].sensor_id, sensor_id,
                sizeof(s_sensor_latches[i].sensor_id)) == 0) {
      return &s_sensor_latches[i];
    }
  }
  for (size_t i = 0; i < MAX_SENSOR_LATCHES; ++i) {
    if (!s_sensor_latches[i].sensor_id[0]) {
      strncpy(s_sensor_latches[i].sensor_id, sensor_id,
              sizeof(s_sensor_latches[i].sensor_id) - 1);
      s_sensor_latches[i].sensor_id[sizeof(s_sensor_latches[i].sensor_id) - 1] =
          '\0';
      return &s_sensor_latches[i];
    }
  }
  return NULL;
}

/* Bounded RAM Ring Buffer */
static EXT_RAM_BSS_ATTR telemetry_snapshot_t
    s_ring_buffer[TELEMETRY_RING_CAPACITY];
static size_t s_ring_head = 0;
static size_t s_ring_count = 0;
static uint32_t s_dropped_samples = 0;
static StaticSemaphore_t s_ring_mutex_buf;
static SemaphoreHandle_t s_ring_mutex = NULL;

/* Process active state tracker */
static bool s_prev_process_active = false;

/* Daily Temperature Tracking for TFT Overview */
static float s_today_temp_min = 999.0f;
static float s_today_temp_max = -999.0f;
static bool s_today_temp_valid = false;
static int s_today_temp_day = -1;

/* External hook for WebSocket immediate frame trigger */
extern void telemetry_stream_on_transition(const char *reason);

void telemetry_mgr_trigger_transition(const char *reason) {
  ESP_LOGI(TAG, "Telemetry cadence transition triggered: %s",
           reason ? reason : "unknown");
  if (s_snap_mutex &&
      xSemaphoreTake(s_snap_mutex, pdMS_TO_TICKS(50)) == pdTRUE) {
    s_snapshot.well_pump_on = actuator_hal_get_state(ACTUATOR_WELL_PUMP);
    s_snapshot.dist_pump_on = actuator_hal_get_state(ACTUATOR_DIST_PUMP);
    s_snapshot.raw_submersible_on =
        actuator_hal_get_state(ACTUATOR_RAW_SUBMERSIBLE);
    s_snapshot.mixing_pump_on = actuator_hal_get_state(ACTUATOR_MIXING_PUMP);
    s_snapshot.dosing_a_on = actuator_hal_get_state(ACTUATOR_DOSING_A);
    s_snapshot.dosing_b_on = actuator_hal_get_state(ACTUATOR_DOSING_B);
    s_snapshot.fan_on = actuator_hal_get_state(ACTUATOR_BLOWER_FAN);
    s_snapshot.blower_fan_on = actuator_hal_get_state(ACTUATOR_BLOWER_FAN);
    s_snapshot.lighting_on = actuator_hal_get_state(ACTUATOR_GH_LIGHT);
    s_snapshot.error_lamp_on = actuator_hal_get_state(ACTUATOR_ERROR_LAMP);
    s_snapshot.buzzer_on = actuator_hal_get_state(ACTUATOR_BUZZER);
    xSemaphoreGive(s_snap_mutex);

    if (s_ring_mutex &&
        xSemaphoreTake(s_ring_mutex, pdMS_TO_TICKS(50)) == pdTRUE) {
      if (s_ring_count > 0) {
        size_t latest_idx = (s_ring_head + TELEMETRY_RING_CAPACITY - 1) %
                            TELEMETRY_RING_CAPACITY;
        s_ring_buffer[latest_idx].well_pump_on = s_snapshot.well_pump_on;
        s_ring_buffer[latest_idx].dist_pump_on = s_snapshot.dist_pump_on;
        s_ring_buffer[latest_idx].raw_submersible_on =
            s_snapshot.raw_submersible_on;
        s_ring_buffer[latest_idx].mixing_pump_on = s_snapshot.mixing_pump_on;
        s_ring_buffer[latest_idx].dosing_a_on = s_snapshot.dosing_a_on;
        s_ring_buffer[latest_idx].dosing_b_on = s_snapshot.dosing_b_on;
        s_ring_buffer[latest_idx].fan_on = s_snapshot.fan_on;
        s_ring_buffer[latest_idx].blower_fan_on = s_snapshot.blower_fan_on;
        s_ring_buffer[latest_idx].lighting_on = s_snapshot.lighting_on;
        s_ring_buffer[latest_idx].error_lamp_on = s_snapshot.error_lamp_on;
        s_ring_buffer[latest_idx].buzzer_on = s_snapshot.buzzer_on;
      }
      xSemaphoreGive(s_ring_mutex);
    }
  }
  telemetry_stream_on_transition(reason);
}

uint32_t telemetry_mgr_get_dropped_count(void) { return s_dropped_samples; }

static const char *sensor_type_name(sensor_type_t type) {
  switch (type) {
  case SENSOR_TYPE_TEMPERATURE:
    return "TEMPERATURE";
  case SENSOR_TYPE_HUMIDITY:
    return "HUMIDITY";
  case SENSOR_TYPE_LIGHT:
    return "LIGHT";
  case SENSOR_TYPE_LEVEL:
    return "LEVEL";
  case SENSOR_TYPE_FLOW:
    return "FLOW";
  case SENSOR_TYPE_PRESSURE:
    return "PRESSURE";
  case SENSOR_TYPE_PH:
    return "PH";
  case SENSOR_TYPE_EC:
    return "EC";
  case SENSOR_TYPE_DOSING_OUTPUT:
    return "DOSING_OUTPUT";
  default:
    return "UNKNOWN";
  }
}

static const char *quality_name(sensor_state_t state) {
  return state == SENSOR_STATE_VALID ? "GOOD" : "BAD";
}

static const char *measurement_name(sensor_state_t state, bool has_value) {
  if (state == SENSOR_STATE_VALID && has_value)
    return "MEASURED";
  if (state == SENSOR_STATE_OUT_OF_RANGE || state == SENSOR_STATE_INVALID)
    return "INVALID";
  return "UNAVAILABLE";
}

static void timestamp_now(char out[32], int64_t *out_ms) {
  int64_t now_us = esp_timer_get_time();
  time_t now = time(NULL);
  if (out_ms)
    *out_ms = (int64_t)now * 1000 + (now_us % 1000000) / 1000;
  if (now > 0)
    strftime(out, 32, "%Y-%m-%dT%H:%M:%SZ", gmtime(&now));
  else
    strncpy(out, "1970-01-01T00:00:00Z", 32);
}

static uint64_t allocate_sequence(void) {
  if (s_next_sequence > s_sequence_end) {
    uint64_t first = 0;
    if (storage_mgr_reserve_sequence_block(
            "telemetry_seq_end", TELEMETRY_SEQUENCE_BLOCK, &first) == ESP_OK) {
      s_next_sequence = first;
      s_sequence_end = first + TELEMETRY_SEQUENCE_BLOCK - 1U;
    } else {
      s_storage_degraded = true;
    }
  }
  return s_next_sequence++;
}

static bool component_matches_gh(const hw_component_info_t *info,
                                 const char *greenhouse_id) {
  if (!greenhouse_id || !greenhouse_id[0])
    return true;
  return info && strcmp(info->assignment.gh_id, greenhouse_id) == 0;
}

static void add_sensor_sample(cJSON *samples,
                              const sensor_descriptor_t *descriptor,
                              const sensor_component_sample_t *sample,
                              const hw_component_info_t *info,
                              const char *device_timestamp) {
  cJSON *item = cJSON_CreateObject();
  cJSON_AddStringToObject(item, "componentId", descriptor->sensor_id);
  cJSON_AddStringToObject(item, "metricId",
                          sensor_type_name(descriptor->sensor_type));
  if (info && info->assignment.gh_id[0])
    cJSON_AddStringToObject(item, "ghId", info->assignment.gh_id);
  cJSON_AddStringToObject(item, "deviceTimestamp", device_timestamp);
  cJSON_AddStringToObject(item, "source", descriptor->source);
  cJSON_AddStringToObject(item, "unit", descriptor->unit);
  cJSON_AddStringToObject(item, "quality", quality_name(sample->state));
  cJSON_AddStringToObject(item, "measurementType",
                          measurement_name(sample->state, sample->has_value));
  if (sample->has_value && sample->state == SENSOR_STATE_VALID)
    cJSON_AddNumberToObject(item, "value", sample->value);
  else
    cJSON_AddNullToObject(item, "value");
  if (descriptor->calibration_reference[0])
    cJSON_AddStringToObject(item, "calibrationId",
                            descriptor->calibration_reference);
  else
    cJSON_AddNullToObject(item, "calibrationId");
  if (descriptor->calibration_version > 0)
    cJSON_AddNumberToObject(item, "calibrationVersion",
                            descriptor->calibration_version);
  else
    cJSON_AddNullToObject(item, "calibrationVersion");
  if (sample->max_retries > 0) {
    cJSON_AddStringToObject(item, "retryState",
                            sensor_retry_state_to_str(sample->retry_state));
    cJSON_AddNumberToObject(item, "retryCount", sample->retry_count);
    cJSON_AddNumberToObject(item, "maxRetries", sample->max_retries);
  }
  cJSON_AddItemToArray(samples, item);
}

esp_err_t
telemetry_mgr_get_active_process(telemetry_active_process_t *out_proc) {
  if (!out_proc)
    return ESP_ERR_INVALID_ARG;
  memset(out_proc, 0, sizeof(*out_proc));

  bool dosing_a = actuator_hal_get_state(ACTUATOR_DOSING_A);
  bool dosing_b = actuator_hal_get_state(ACTUATOR_DOSING_B);
  bool well_pump = actuator_hal_get_state(ACTUATOR_WELL_PUMP);
  bool raw_pump = actuator_hal_get_state(ACTUATOR_RAW_SUBMERSIBLE);

  char triggers[128] = {0};
  bool is_active = false;

  if (dosing_a || dosing_b) {
    is_active = true;
    if (dosing_a && dosing_b)
      strncpy(triggers, "DOSING_PUMP_A_ACTIVE,DOSING_PUMP_B_ACTIVE",
              sizeof(triggers) - 1);
    else if (dosing_a)
      strncpy(triggers, "DOSING_PUMP_A_ACTIVE", sizeof(triggers) - 1);
    else
      strncpy(triggers, "DOSING_PUMP_B_ACTIVE", sizeof(triggers) - 1);
  }
  if (well_pump || raw_pump) {
    is_active = true;
    if (triggers[0])
      strncat(triggers, ",", sizeof(triggers) - strlen(triggers) - 1);
    if (well_pump)
      strncat(triggers, "WELL_PUMP_ACTIVE",
              sizeof(triggers) - strlen(triggers) - 1);
    if (raw_pump)
      strncat(triggers, "RAW_PUMP_ACTIVE",
              sizeof(triggers) - strlen(triggers) - 1);
  }

  out_proc->is_active = is_active;
  out_proc->cadence_sec = is_active ? 3 : 10;
  strncpy(out_proc->stream_mode, is_active ? "PROCESS_ACTIVE" : "IDLE",
          sizeof(out_proc->stream_mode) - 1);
  strncpy(out_proc->active_triggers, triggers,
          sizeof(out_proc->active_triggers) - 1);
  return ESP_OK;
}

static cJSON *build_current_json_from_snap(const char *greenhouse_id,
                                           const telemetry_snapshot_t *snap) {
  const system_storage_state_t *st = storage_mgr_get_state();
  const char *device_id =
      st && st->device_id[0] ? st->device_id : "unknown-device";
  cJSON *root = cJSON_CreateObject();
  if (!root)
    return NULL;
  char record_id[96];
  snprintf(record_id, sizeof(record_id), "%s:telemetry:%" PRIu64, device_id,
           snap->sequence);
  cJSON_AddStringToObject(root, "recordType", "TELEMETRY");
  cJSON_AddStringToObject(root, "recordId", record_id);
  cJSON_AddStringToObject(root, "deviceId", device_id);
  cJSON_AddStringToObject(root, "complexId",
                          st && st->complex_id[0] ? st->complex_id : "");
  if (greenhouse_id && greenhouse_id[0])
    cJSON_AddStringToObject(root, "ghId", greenhouse_id);
  else
    cJSON_AddNullToObject(root, "ghId");
  cJSON_AddNumberToObject(root, "sequence", (double)snap->sequence);
  cJSON_AddStringToObject(root, "deviceTimestamp", snap->timestamp);
  cJSON_AddStringToObject(root, "timestamp", snap->timestamp);
  cJSON_AddBoolToObject(root, "clockSynchronized", time(NULL) >= 1704067200);
  cJSON_AddNumberToObject(root, "staleAfterSeconds", 15);
  cJSON_AddBoolToObject(root, "storageAvailable", !s_storage_degraded);

  /* Operational process mode */
  telemetry_active_process_t proc;
  telemetry_mgr_get_active_process(&proc);
  cJSON_AddStringToObject(root, "streamMode", proc.stream_mode);
  cJSON_AddNumberToObject(root, "cadenceSec", proc.cadence_sec);
  if (proc.active_triggers[0]) {
    cJSON *trigs = cJSON_AddArrayToObject(root, "activeTriggers");
    char trigs_copy[128];
    strncpy(trigs_copy, proc.active_triggers, sizeof(trigs_copy) - 1);
    char *saveptr = NULL;
    for (char *tok = strtok_r(trigs_copy, ",", &saveptr); tok;
         tok = strtok_r(NULL, ",", &saveptr)) {
      cJSON_AddItemToArray(trigs, cJSON_CreateString(tok));
    }
  } else {
    cJSON_AddArrayToObject(root, "activeTriggers");
  }

  cJSON *samples = cJSON_AddArrayToObject(root, "samples");
  sensor_descriptor_t *descriptors = NULL;
  size_t count = 0;
  if (hardware_registry_get_count() > 0) {
    descriptors = calloc(16, sizeof(sensor_descriptor_t));
    if (descriptors)
      count = sensor_hal_list_configured(descriptors, 16);
  }
  for (size_t i = 0; i < count; ++i) {
    hw_component_info_t info;
    if (hardware_registry_find_by_id(descriptors[i].sensor_id, &info) != ESP_OK)
      continue;
    if (!component_matches_gh(&info, greenhouse_id))
      continue;
    sensor_component_sample_t sample;
    if (sensor_hal_get_component_sample(descriptors[i].sensor_id, &sample) !=
        ESP_OK) {
      memset(&sample, 0, sizeof(sample));
      sample.state = SENSOR_STATE_INVALID;
    }
    add_sensor_sample(samples, &descriptors[i], &sample, &info,
                      snap->timestamp);
  }

  /* Actuator states */
  cJSON *component_states = cJSON_AddArrayToObject(root, "componentStates");
  for (size_t i = 0; i < hardware_registry_get_count(); ++i) {
    hw_component_info_t info;
    if (hardware_registry_get_by_index(i, &info) != ESP_OK)
      continue;
    if (greenhouse_id && greenhouse_id[0] &&
        strcmp(info.assignment.gh_id, greenhouse_id) != 0)
      continue;
    if (!info.role[0])
      continue;
    bool on = false;
    actuator_owner_t owner = ACTUATOR_OWNER_NONE;
    uint32_t runtime = 0;
    (void)actuator_hal_get_component_status(info.component_id, &on, &owner,
                                            &runtime);
    cJSON *state = cJSON_CreateObject();
    cJSON_AddStringToObject(state, "componentId", info.component_id);
    cJSON_AddStringToObject(state, "role", info.role);
    cJSON_AddBoolToObject(state, "on", on);
    cJSON_AddNumberToObject(state, "runtimeSec", runtime);
    if (info.resource_id[0])
      cJSON_AddStringToObject(state, "resourceId", info.resource_id);
    if (info.assignment.gh_id[0])
      cJSON_AddStringToObject(state, "ghId", info.assignment.gh_id);
    else
      cJSON_AddNullToObject(state, "ghId");
    cJSON_AddItemToArray(component_states, state);
  }

  /* Direct actuators summary */
  cJSON *actuators = cJSON_AddObjectToObject(root, "actuators");
  cJSON_AddBoolToObject(actuators, "wellPump", snap->well_pump_on);
  cJSON_AddBoolToObject(actuators, "distPump", snap->dist_pump_on);
  cJSON_AddBoolToObject(actuators, "distPumpGh2", snap->dist_pump_gh2_on);
  cJSON_AddBoolToObject(actuators, "rawSubmersible", snap->raw_submersible_on);
  cJSON_AddBoolToObject(actuators, "mixingPump", snap->mixing_pump_on);
  cJSON_AddBoolToObject(actuators, "dosingA", snap->dosing_a_on);
  cJSON_AddBoolToObject(actuators, "dosingB", snap->dosing_b_on);
  cJSON_AddBoolToObject(actuators, "coolingFan", snap->fan_on);
  cJSON_AddBoolToObject(actuators, "blowerFan", snap->blower_fan_on);
  cJSON_AddBoolToObject(actuators, "lighting", snap->lighting_on);
  cJSON_AddBoolToObject(actuators, "ghLighting", snap->lighting_on);
  cJSON_AddBoolToObject(actuators, "valveGh1", snap->valve_gh1_on);
  cJSON_AddBoolToObject(actuators, "valveGh2", snap->valve_gh2_on);

  const bool is_gh2 = hardware_registry_is_gh2(greenhouse_id);
  const bool gh_temp_valid = is_gh2 ? snap->temp_gh2_valid : snap->temp_valid;
  const float gh_temp_c =
      is_gh2 ? snap->temperature_gh2_c : snap->temperature_c;
  const bool gh_hum_valid =
      is_gh2 ? snap->humidity_gh2_valid : snap->humidity_valid;
  const float gh_hum_pct = is_gh2 ? snap->humidity_gh2_pct : snap->humidity_pct;
  const bool gh_float_ok =
      is_gh2 ? snap->float_lower_gh2_ok : snap->float_lower_ok;

  cJSON *values = cJSON_AddObjectToObject(root, "values");
  if (gh_temp_valid) {
    cJSON_AddNumberToObject(values, "temperatureC", gh_temp_c);
    cJSON_AddNumberToObject(values, "temperatureAirC", gh_temp_c);
  } else {
    cJSON_AddNullToObject(values, "temperatureC");
    cJSON_AddNullToObject(values, "temperatureAirC");
  }
  if (snap->temp_gh2_valid) {
    cJSON_AddNumberToObject(values, "temperatureAirGh2C",
                            snap->temperature_gh2_c);
  } else {
    cJSON_AddNullToObject(values, "temperatureAirGh2C");
  }
  if (snap->temp_water_valid)
    cJSON_AddNumberToObject(values, "temperatureWaterC",
                            snap->temperature_water_c);
  else
    cJSON_AddNullToObject(values, "temperatureWaterC");
  if (gh_hum_valid)
    cJSON_AddNumberToObject(values, "humidityPct", gh_hum_pct);
  else
    cJSON_AddNullToObject(values, "humidityPct");
  if (snap->humidity_gh2_valid)
    cJSON_AddNumberToObject(values, "humidityGh2Pct", snap->humidity_gh2_pct);
  else
    cJSON_AddNullToObject(values, "humidityGh2Pct");
  if (snap->light_valid)
    cJSON_AddNumberToObject(values, "lightLux", snap->light_lux);
  else
    cJSON_AddNullToObject(values, "lightLux");
  cJSON_AddNumberToObject(values, "waterLevelPct", gh_float_ok ? 100.0f : 0.0f);
  cJSON_AddBoolToObject(values, "floatLowerOk", snap->float_lower_ok);
  cJSON_AddNumberToObject(values, "floatLowerRawPin",
                          (double)gpio_get_level(PIN_IN_FLOAT_LOWER));
  cJSON_AddNumberToObject(values, "floatLowerGpio", (double)PIN_IN_FLOAT_LOWER);
  cJSON_AddBoolToObject(values, "floatLowerGh2Ok", snap->float_lower_gh2_ok);
  cJSON_AddNumberToObject(values, "floatLowerGh2RawPin",
                          (double)gpio_get_level(PIN_IN_FLOAT_LOWER_GH2));
  cJSON_AddNumberToObject(values, "floatLowerGh2Gpio",
                          (double)PIN_IN_FLOAT_LOWER_GH2);
  cJSON_AddNumberToObject(values, "flowRateLpm", snap->flow_rate_lpm);
  cJSON_AddNumberToObject(values, "totalLiters", snap->total_liters);

  sensor_retry_state_t dht_st = SENSOR_RETRY_STATE_ONLINE;
  uint8_t dht_cnt = 0;
  if (sensor_hal_get_retry_info("sensor_dht22", &dht_st, &dht_cnt) == ESP_OK) {
    cJSON_AddStringToObject(values, "dht22RetryState",
                            sensor_retry_state_to_str(dht_st));
    cJSON_AddNumberToObject(values, "dht22RetryCount", dht_cnt);
  }
  sensor_retry_state_t ds_st = SENSOR_RETRY_STATE_ONLINE;
  uint8_t ds_cnt = 0;
  if (sensor_hal_get_retry_info("temp_ds18b20", &ds_st, &ds_cnt) == ESP_OK) {
    cJSON_AddStringToObject(values, "ds18b20RetryState",
                            sensor_retry_state_to_str(ds_st));
    cJSON_AddNumberToObject(values, "ds18b20RetryCount", ds_cnt);
  }
  sensor_retry_state_t light_st = SENSOR_RETRY_STATE_ONLINE;
  uint8_t light_cnt = 0;
  if (sensor_hal_get_retry_info("sensor_light", &light_st, &light_cnt) ==
      ESP_OK) {
    cJSON_AddStringToObject(values, "lightRetryState",
                            sensor_retry_state_to_str(light_st));
    cJSON_AddNumberToObject(values, "lightRetryCount", light_cnt);
  }

  if (descriptors)
    free(descriptors);
  return root;
}

static cJSON *build_history_snapshot_json(const char *greenhouse_id,
                                          const telemetry_snapshot_t *snap) {
  const system_storage_state_t *st = storage_mgr_get_state();
  const char *device_id =
      st && st->device_id[0] ? st->device_id : "unknown-device";
  cJSON *root = cJSON_CreateObject();
  if (!root)
    return NULL;

  char record_id[96];
  snprintf(record_id, sizeof(record_id), "%s:telemetry:%" PRIu64, device_id,
           snap->sequence);
  cJSON_AddStringToObject(root, "recordType", "TELEMETRY");
  cJSON_AddStringToObject(root, "recordId", record_id);
  cJSON_AddStringToObject(root, "deviceId", device_id);
  cJSON_AddStringToObject(root, "complexId",
                          st && st->complex_id[0] ? st->complex_id : "");
  if (greenhouse_id && greenhouse_id[0])
    cJSON_AddStringToObject(root, "ghId", greenhouse_id);
  else
    cJSON_AddNullToObject(root, "ghId");
  cJSON_AddNumberToObject(root, "sequence", (double)snap->sequence);
  cJSON_AddStringToObject(root, "deviceTimestamp", snap->timestamp);
  cJSON_AddStringToObject(root, "timestamp", snap->timestamp);
  cJSON_AddBoolToObject(root, "clockSynchronized", time(NULL) >= 1704067200);
  cJSON_AddNumberToObject(root, "staleAfterSeconds", 15);
  cJSON_AddBoolToObject(root, "storageAvailable", !s_storage_degraded);

  cJSON *samples = cJSON_AddArrayToObject(root, "samples");

  /* DS18B20 Water Temperature */
  cJSON *s_water = cJSON_CreateObject();
  cJSON_AddStringToObject(s_water, "componentId", "temp_ds18b20");
  cJSON_AddStringToObject(s_water, "metricId", "TEMPERATURE");
  if (greenhouse_id && greenhouse_id[0])
    cJSON_AddStringToObject(s_water, "ghId", greenhouse_id);
  cJSON_AddStringToObject(s_water, "deviceTimestamp", snap->timestamp);
  cJSON_AddStringToObject(s_water, "source", "TEMPERATURE");
  cJSON_AddStringToObject(s_water, "unit", "C");
  cJSON_AddStringToObject(s_water, "quality",
                          snap->temp_water_valid ? "GOOD" : "BAD");
  cJSON_AddStringToObject(s_water, "measurementType",
                          snap->temp_water_valid ? "MEASURED" : "UNAVAILABLE");
  if (snap->temp_water_valid)
    cJSON_AddNumberToObject(s_water, "value", snap->temperature_water_c);
  else
    cJSON_AddNullToObject(s_water, "value");
  cJSON_AddItemToArray(samples, s_water);

  const bool is_gh2_ram = hardware_registry_is_gh2(greenhouse_id);
  const bool ram_temp_valid =
      is_gh2_ram ? snap->temp_gh2_valid : snap->temp_valid;
  const float ram_temp_c =
      is_gh2_ram ? snap->temperature_gh2_c : snap->temperature_c;
  const bool ram_hum_valid =
      is_gh2_ram ? snap->humidity_gh2_valid : snap->humidity_valid;
  const float ram_hum_pct =
      is_gh2_ram ? snap->humidity_gh2_pct : snap->humidity_pct;
  const bool ram_float_ok =
      is_gh2_ram ? snap->float_lower_gh2_ok : snap->float_lower_ok;

  /* GY-SHT31 Air Temperature (GH 1 = 0x44, GH 2 = 0x45) */
  cJSON *s_temp = cJSON_CreateObject();
  cJSON_AddStringToObject(s_temp, "componentId",
                          is_gh2_ram ? "sensor_sht31_gh2" : "sensor_dht22");
  cJSON_AddStringToObject(s_temp, "metricId", "TEMPERATURE");
  if (greenhouse_id && greenhouse_id[0])
    cJSON_AddStringToObject(s_temp, "ghId", greenhouse_id);
  cJSON_AddStringToObject(s_temp, "deviceTimestamp", snap->timestamp);
  cJSON_AddStringToObject(s_temp, "source", "TEMPERATURE");
  cJSON_AddStringToObject(s_temp, "unit", "C");
  cJSON_AddStringToObject(s_temp, "quality", ram_temp_valid ? "GOOD" : "BAD");
  cJSON_AddStringToObject(s_temp, "measurementType",
                          ram_temp_valid ? "MEASURED" : "UNAVAILABLE");
  if (ram_temp_valid)
    cJSON_AddNumberToObject(s_temp, "value", ram_temp_c);
  else
    cJSON_AddNullToObject(s_temp, "value");
  cJSON_AddItemToArray(samples, s_temp);

  /* GY-SHT31 Humidity (GH 1 = 0x44, GH 2 = 0x45) */
  cJSON *s_hum = cJSON_CreateObject();
  cJSON_AddStringToObject(s_hum, "componentId",
                          is_gh2_ram ? "sensor_sht31_gh2_hum"
                                     : "sensor_dht22_hum");
  cJSON_AddStringToObject(s_hum, "metricId", "HUMIDITY");
  if (greenhouse_id && greenhouse_id[0])
    cJSON_AddStringToObject(s_hum, "ghId", greenhouse_id);
  cJSON_AddStringToObject(s_hum, "deviceTimestamp", snap->timestamp);
  cJSON_AddStringToObject(s_hum, "source", "HUMIDITY");
  cJSON_AddStringToObject(s_hum, "unit", "%");
  cJSON_AddStringToObject(s_hum, "quality", ram_hum_valid ? "GOOD" : "BAD");
  cJSON_AddStringToObject(s_hum, "measurementType",
                          ram_hum_valid ? "MEASURED" : "UNAVAILABLE");
  if (ram_hum_valid)
    cJSON_AddNumberToObject(s_hum, "value", ram_hum_pct);
  else
    cJSON_AddNullToObject(s_hum, "value");
  cJSON_AddItemToArray(samples, s_hum);

  /* Float Lower Level Switch (GH 1 = GPIO 10, GH 2 = GPIO 2) */
  cJSON *s_float = cJSON_CreateObject();
  cJSON_AddStringToObject(s_float, "componentId",
                          is_gh2_ram ? "float_lower_gh2" : "float_lower");
  cJSON_AddStringToObject(s_float, "metricId", "LEVEL");
  if (greenhouse_id && greenhouse_id[0])
    cJSON_AddStringToObject(s_float, "ghId", greenhouse_id);
  cJSON_AddStringToObject(s_float, "deviceTimestamp", snap->timestamp);
  cJSON_AddStringToObject(s_float, "source", "LEVEL");
  cJSON_AddStringToObject(s_float, "unit", "state");
  cJSON_AddStringToObject(s_float, "quality", "GOOD");
  cJSON_AddStringToObject(s_float, "measurementType", "MEASURED");
  cJSON_AddNumberToObject(s_float, "value", ram_float_ok ? 1 : 0);
  cJSON_AddItemToArray(samples, s_float);

  /* Actuators */
  cJSON *actuators = cJSON_AddObjectToObject(root, "actuators");
  cJSON_AddBoolToObject(actuators, "wellPump", snap->well_pump_on);
  cJSON_AddBoolToObject(actuators, "distPump", snap->dist_pump_on);
  cJSON_AddBoolToObject(actuators, "distPumpGh2", snap->dist_pump_gh2_on);
  cJSON_AddBoolToObject(actuators, "rawSubmersible", snap->raw_submersible_on);
  cJSON_AddBoolToObject(actuators, "mixingPump", snap->mixing_pump_on);
  cJSON_AddBoolToObject(actuators, "dosingA", snap->dosing_a_on);
  cJSON_AddBoolToObject(actuators, "dosingB", snap->dosing_b_on);
  cJSON_AddBoolToObject(actuators, "coolingFan", snap->fan_on);
  cJSON_AddBoolToObject(actuators, "blowerFan", snap->blower_fan_on);
  cJSON_AddBoolToObject(actuators, "lighting", snap->lighting_on);
  cJSON_AddBoolToObject(actuators, "ghLighting", snap->lighting_on);
  cJSON_AddBoolToObject(actuators, "valveGh1", snap->valve_gh1_on);
  cJSON_AddBoolToObject(actuators, "valveGh2", snap->valve_gh2_on);

  /* Values summary (GH-aware when greenhouse_id maps to GH 2) */
  const bool is_gh2 = hardware_registry_is_gh2(greenhouse_id);
  const bool gh_temp_valid = is_gh2 ? snap->temp_gh2_valid : snap->temp_valid;
  const float gh_temp_c =
      is_gh2 ? snap->temperature_gh2_c : snap->temperature_c;
  const bool gh_hum_valid =
      is_gh2 ? snap->humidity_gh2_valid : snap->humidity_valid;
  const float gh_hum_pct = is_gh2 ? snap->humidity_gh2_pct : snap->humidity_pct;
  const bool gh_float_ok =
      is_gh2 ? snap->float_lower_gh2_ok : snap->float_lower_ok;

  cJSON *values = cJSON_AddObjectToObject(root, "values");
  if (gh_temp_valid) {
    cJSON_AddNumberToObject(values, "temperatureC", gh_temp_c);
    cJSON_AddNumberToObject(values, "temperatureAirC", gh_temp_c);
  } else {
    cJSON_AddNullToObject(values, "temperatureC");
    cJSON_AddNullToObject(values, "temperatureAirC");
  }
  if (snap->temp_gh2_valid)
    cJSON_AddNumberToObject(values, "temperatureAirGh2C",
                            snap->temperature_gh2_c);
  else
    cJSON_AddNullToObject(values, "temperatureAirGh2C");
  if (snap->temp_water_valid)
    cJSON_AddNumberToObject(values, "temperatureWaterC",
                            snap->temperature_water_c);
  else
    cJSON_AddNullToObject(values, "temperatureWaterC");
  if (gh_hum_valid)
    cJSON_AddNumberToObject(values, "humidityPct", gh_hum_pct);
  else
    cJSON_AddNullToObject(values, "humidityPct");
  if (snap->humidity_gh2_valid)
    cJSON_AddNumberToObject(values, "humidityGh2Pct", snap->humidity_gh2_pct);
  else
    cJSON_AddNullToObject(values, "humidityGh2Pct");
  if (snap->light_valid)
    cJSON_AddNumberToObject(values, "lightLux", snap->light_lux);
  else
    cJSON_AddNullToObject(values, "lightLux");
  cJSON_AddNumberToObject(values, "waterLevelPct", gh_float_ok ? 100.0f : 0.0f);
  cJSON_AddBoolToObject(values, "floatLowerOk", snap->float_lower_ok);
  cJSON_AddBoolToObject(values, "floatLowerGh2Ok", snap->float_lower_gh2_ok);
  cJSON_AddNumberToObject(values, "flowRateLpm", snap->flow_rate_lpm);
  cJSON_AddNumberToObject(values, "totalLiters", snap->total_liters);

  sensor_retry_state_t dht_st = SENSOR_RETRY_STATE_ONLINE;
  uint8_t dht_cnt = 0;
  if (sensor_hal_get_retry_info("sensor_dht22", &dht_st, &dht_cnt) == ESP_OK) {
    cJSON_AddStringToObject(values, "dht22RetryState",
                            sensor_retry_state_to_str(dht_st));
    cJSON_AddNumberToObject(values, "dht22RetryCount", dht_cnt);
  }
  sensor_retry_state_t ds_st = SENSOR_RETRY_STATE_ONLINE;
  uint8_t ds_cnt = 0;
  if (sensor_hal_get_retry_info("temp_ds18b20", &ds_st, &ds_cnt) == ESP_OK) {
    cJSON_AddStringToObject(values, "ds18b20RetryState",
                            sensor_retry_state_to_str(ds_st));
    cJSON_AddNumberToObject(values, "ds18b20RetryCount", ds_cnt);
  }
  sensor_retry_state_t light_st = SENSOR_RETRY_STATE_ONLINE;
  uint8_t light_cnt = 0;
  if (sensor_hal_get_retry_info("sensor_light", &light_st, &light_cnt) ==
      ESP_OK) {
    cJSON_AddStringToObject(values, "lightRetryState",
                            sensor_retry_state_to_str(light_st));
    cJSON_AddNumberToObject(values, "lightRetryCount", light_cnt);
  }

  return root;
}

cJSON *telemetry_mgr_get_current_ram_json(const char *greenhouse_id) {
  telemetry_snapshot_t snap;
  if (telemetry_mgr_get_snapshot(&snap) != ESP_OK)
    return NULL;
  return build_current_json_from_snap(greenhouse_id, &snap);
}

cJSON *telemetry_mgr_to_json(const char *greenhouse_id) {
  return telemetry_mgr_get_current_ram_json(greenhouse_id);
}

cJSON *telemetry_mgr_build_stream_batch_json(const char *greenhouse_id,
                                             uint64_t from_seq,
                                             int max_samples) {
  if (max_samples <= 0 || max_samples > 64)
    max_samples = 16;

  const system_storage_state_t *st = storage_mgr_get_state();
  const char *device_id =
      st && st->device_id[0] ? st->device_id : "unknown-device";
  const char *complex_id = st && st->complex_id[0] ? st->complex_id : "";

  telemetry_active_process_t proc;
  telemetry_mgr_get_active_process(&proc);

  cJSON *root = cJSON_CreateObject();
  if (!root)
    return NULL;

  cJSON_AddStringToObject(root, "type", "telemetry_batch");
  cJSON_AddNumberToObject(root, "schemaVersion", 1);
  cJSON_AddStringToObject(root, "deviceId", device_id);
  cJSON_AddStringToObject(root, "complexId", complex_id);
  cJSON_AddStringToObject(root, "streamMode", proc.stream_mode);
  cJSON_AddNumberToObject(root, "cadenceSec", proc.cadence_sec);

  cJSON *trigs = cJSON_AddArrayToObject(root, "activeTriggers");
  if (proc.active_triggers[0]) {
    char trigs_copy[128];
    strncpy(trigs_copy, proc.active_triggers, sizeof(trigs_copy) - 1);
    char *saveptr = NULL;
    for (char *tok = strtok_r(trigs_copy, ",", &saveptr); tok;
         tok = strtok_r(NULL, ",", &saveptr)) {
      cJSON_AddItemToArray(trigs, cJSON_CreateString(tok));
    }
  }

  cJSON *samples_arr = cJSON_AddArrayToObject(root, "samples");
  uint64_t start_seq = 0;
  uint64_t end_seq = 0;
  char from_ts[32] = {0};
  char to_ts[32] = {0};
  int gathered = 0;

  /* Pull from RAM ring buffer.
   * HEAP-FIX (audit 2026-09-28): telemetry_snapshot_t local_items[16]
   * (1728 B) lived on the caller's stack (tele_stream_task and the httpd
   * worker both run on 4096-byte stacks). Move it to PSRAM heap.
   * Deliberately, NO task stack size is changed by this patch. */
  telemetry_snapshot_t *local_items = (telemetry_snapshot_t *)heap_caps_malloc(
      16 * sizeof(telemetry_snapshot_t), MALLOC_CAP_SPIRAM | MALLOC_CAP_8BIT);
  int local_count = 0;

  if (local_items && s_ring_mutex &&
      xSemaphoreTake(s_ring_mutex, pdMS_TO_TICKS(50)) == pdTRUE) {
    size_t count = s_ring_count;
    size_t head = s_ring_head;
    size_t start_idx =
        (head + TELEMETRY_RING_CAPACITY - count) % TELEMETRY_RING_CAPACITY;
    int limit = (max_samples < 16) ? max_samples : 16;

    /* Always select the NEWEST up to `limit` samples (chronological order) so
     * initial WS subscribe and post-idle reconnects/actuator transitions deliver
     * live state immediately instead of replaying minutes-old backlog from seq 1. */
    size_t first_match = count;
    for (size_t i = 0; i < count; i++) {
      size_t idx = (start_idx + i) % TELEMETRY_RING_CAPACITY;
      if (from_seq == 0 || s_ring_buffer[idx].sequence > from_seq) {
        first_match = i;
        break;
      }
    }
    if (first_match < count) {
      size_t avail = count - first_match;
      size_t copy_start = (avail > (size_t)limit) ? (count - (size_t)limit) : first_match;
      for (size_t i = copy_start; i < count && local_count < limit; i++) {
        size_t idx = (start_idx + i) % TELEMETRY_RING_CAPACITY;
        local_items[local_count++] = s_ring_buffer[idx];
      }
    }
    xSemaphoreGive(s_ring_mutex);
  }

  for (int i = 0; i < local_count; i++) {
    const telemetry_snapshot_t *item = &local_items[i];
    if (start_seq == 0) {
      start_seq = item->sequence;
      strncpy(from_ts, item->timestamp, sizeof(from_ts) - 1);
    }
    end_seq = item->sequence;
    strncpy(to_ts, item->timestamp, sizeof(to_ts) - 1);

    cJSON *sample_obj = cJSON_CreateObject();
    cJSON_AddNumberToObject(sample_obj, "sequence", (double)item->sequence);
    cJSON_AddStringToObject(sample_obj, "timestamp", item->timestamp);
    cJSON_AddStringToObject(sample_obj, "deviceTimestamp", item->timestamp);
    if (item->temp_valid) {
      cJSON_AddNumberToObject(sample_obj, "temperatureC", item->temperature_c);
      cJSON_AddNumberToObject(sample_obj, "temperatureAirC",
                              item->temperature_c);
    } else {
      cJSON_AddNullToObject(sample_obj, "temperatureC");
      cJSON_AddNullToObject(sample_obj, "temperatureAirC");
    }
    if (item->temp_water_valid)
      cJSON_AddNumberToObject(sample_obj, "temperatureWaterC",
                              item->temperature_water_c);
    else
      cJSON_AddNullToObject(sample_obj, "temperatureWaterC");
    if (item->humidity_valid)
      cJSON_AddNumberToObject(sample_obj, "humidityPct", item->humidity_pct);
    else
      cJSON_AddNullToObject(sample_obj, "humidityPct");
    if (item->temp_gh2_valid)
      cJSON_AddNumberToObject(sample_obj, "temperatureAirGh2C",
                              item->temperature_gh2_c);
    else
      cJSON_AddNullToObject(sample_obj, "temperatureAirGh2C");
    if (item->humidity_gh2_valid)
      cJSON_AddNumberToObject(sample_obj, "humidityGh2Pct",
                              item->humidity_gh2_pct);
    else
      cJSON_AddNullToObject(sample_obj, "humidityGh2Pct");
    if (item->light_valid)
      cJSON_AddNumberToObject(sample_obj, "lightLux", item->light_lux);
    else
      cJSON_AddNullToObject(sample_obj, "lightLux");
    cJSON_AddNumberToObject(sample_obj, "waterLevelPct", item->water_level_pct);
    cJSON_AddBoolToObject(sample_obj, "floatLowerOk", item->float_lower_ok);
    cJSON_AddBoolToObject(sample_obj, "floatLowerGh2Ok",
                          item->float_lower_gh2_ok);
    cJSON_AddNumberToObject(sample_obj, "flowRateLpm", item->flow_rate_lpm);
    cJSON_AddNumberToObject(sample_obj, "totalLiters", item->total_liters);

    cJSON *actuators = cJSON_AddObjectToObject(sample_obj, "actuators");
    cJSON_AddBoolToObject(actuators, "wellPump", item->well_pump_on);
    cJSON_AddBoolToObject(actuators, "distPump", item->dist_pump_on);
    cJSON_AddBoolToObject(actuators, "distPumpGh2", item->dist_pump_gh2_on);
    cJSON_AddBoolToObject(actuators, "rawSubmersible",
                          item->raw_submersible_on);
    cJSON_AddBoolToObject(actuators, "mixingPump", item->mixing_pump_on);
    cJSON_AddBoolToObject(actuators, "dosingA", item->dosing_a_on);
    cJSON_AddBoolToObject(actuators, "dosingB", item->dosing_b_on);
    cJSON_AddBoolToObject(actuators, "coolingFan", item->fan_on);
    cJSON_AddBoolToObject(actuators, "blowerFan", item->blower_fan_on);
    cJSON_AddBoolToObject(actuators, "lighting", item->lighting_on);
    cJSON_AddBoolToObject(actuators, "ghLighting", item->lighting_on);
    cJSON_AddBoolToObject(actuators, "valveGh1", item->valve_gh1_on);
    cJSON_AddBoolToObject(actuators, "valveGh2", item->valve_gh2_on);

    cJSON_AddItemToArray(samples_arr, sample_obj);
    gathered++;
  }

  /* Fallback: if ring had no newer sample, include the latest snapshot */
  if (gathered == 0) {
    telemetry_snapshot_t latest;
    if (telemetry_mgr_get_snapshot(&latest) == ESP_OK) {
      start_seq = latest.sequence;
      end_seq = latest.sequence;
      strncpy(from_ts, latest.timestamp, sizeof(from_ts) - 1);
      strncpy(to_ts, latest.timestamp, sizeof(to_ts) - 1);

      cJSON *sample_obj = cJSON_CreateObject();
      cJSON_AddNumberToObject(sample_obj, "sequence", (double)latest.sequence);
      cJSON_AddStringToObject(sample_obj, "timestamp", latest.timestamp);
      cJSON_AddStringToObject(sample_obj, "deviceTimestamp", latest.timestamp);
      if (latest.temp_valid) {
        cJSON_AddNumberToObject(sample_obj, "temperatureC",
                                latest.temperature_c);
        cJSON_AddNumberToObject(sample_obj, "temperatureAirC",
                                latest.temperature_c);
      } else {
        cJSON_AddNullToObject(sample_obj, "temperatureC");
        cJSON_AddNullToObject(sample_obj, "temperatureAirC");
      }
      if (latest.temp_water_valid)
        cJSON_AddNumberToObject(sample_obj, "temperatureWaterC",
                                latest.temperature_water_c);
      else
        cJSON_AddNullToObject(sample_obj, "temperatureWaterC");
      if (latest.humidity_valid)
        cJSON_AddNumberToObject(sample_obj, "humidityPct", latest.humidity_pct);
      else
        cJSON_AddNullToObject(sample_obj, "humidityPct");
      if (latest.temp_gh2_valid)
        cJSON_AddNumberToObject(sample_obj, "temperatureAirGh2C",
                                latest.temperature_gh2_c);
      else
        cJSON_AddNullToObject(sample_obj, "temperatureAirGh2C");
      if (latest.humidity_gh2_valid)
        cJSON_AddNumberToObject(sample_obj, "humidityGh2Pct",
                                latest.humidity_gh2_pct);
      else
        cJSON_AddNullToObject(sample_obj, "humidityGh2Pct");
      cJSON_AddNumberToObject(sample_obj, "waterLevelPct",
                              latest.water_level_pct);
      cJSON_AddBoolToObject(sample_obj, "floatLowerOk", latest.float_lower_ok);
      cJSON_AddBoolToObject(sample_obj, "floatLowerGh2Ok",
                            latest.float_lower_gh2_ok);
      cJSON_AddNumberToObject(sample_obj, "flowRateLpm", latest.flow_rate_lpm);
      cJSON_AddNumberToObject(sample_obj, "totalLiters", latest.total_liters);

      cJSON *actuators = cJSON_AddObjectToObject(sample_obj, "actuators");
      cJSON_AddBoolToObject(actuators, "wellPump", latest.well_pump_on);
      cJSON_AddBoolToObject(actuators, "distPump", latest.dist_pump_on);
      cJSON_AddBoolToObject(actuators, "distPumpGh2", latest.dist_pump_gh2_on);
      cJSON_AddBoolToObject(actuators, "rawSubmersible",
                            latest.raw_submersible_on);
      cJSON_AddBoolToObject(actuators, "mixingPump", latest.mixing_pump_on);
      cJSON_AddBoolToObject(actuators, "dosingA", latest.dosing_a_on);
      cJSON_AddBoolToObject(actuators, "dosingB", latest.dosing_b_on);
      cJSON_AddBoolToObject(actuators, "coolingFan", latest.fan_on);
      cJSON_AddBoolToObject(actuators, "blowerFan", latest.blower_fan_on);
      cJSON_AddBoolToObject(actuators, "lighting", latest.lighting_on);
      cJSON_AddBoolToObject(actuators, "ghLighting", latest.lighting_on);
      cJSON_AddBoolToObject(actuators, "valveGh1", latest.valve_gh1_on);
      cJSON_AddBoolToObject(actuators, "valveGh2", latest.valve_gh2_on);

      cJSON_AddItemToArray(samples_arr, sample_obj);
    }
  }

  cJSON_AddNumberToObject(root, "sequenceStart", (double)start_seq);
  cJSON_AddNumberToObject(root, "sequenceEnd", (double)end_seq);
  cJSON_AddStringToObject(root, "fromTs", from_ts[0] ? from_ts : "");
  cJSON_AddStringToObject(root, "toTs", to_ts[0] ? to_ts : "");
  cJSON_AddNumberToObject(root, "droppedBeforeSequence",
                          (double)s_dropped_samples);
  heap_caps_free(local_items); /* safe when NULL; then the fallback
                                  latest-snapshot path was used */
  return root;
}

static TaskHandle_t s_tele_persist_task_handle = NULL;

void telemetry_mgr_trigger_persistence(void) {
  telemetry_store_trigger_flush();
  if (s_tele_persist_task_handle) {
    xTaskNotifyGive(s_tele_persist_task_handle);
  }
}

/* Dedicated Storage Persistence Task (Asynchronous Event Log Drain + Telemetry
 * Flush) */
static void telemetry_persistence_task(void *pvParameters) {
  (void)pvParameters;
  s_tele_persist_task_handle = xTaskGetCurrentTaskHandle();
  ESP_LOGI(TAG,
           "Storage persistence worker started (isolated stack for disk I/O).");
  vTaskDelay(pdMS_TO_TICKS(2000));

  /* Drain any boot events immediately */
  (void)event_mgr_flush_to_storage();

  uint32_t cycle = 0;
  while (1) {
    /* Wait up to 5s for an event notification or next periodic check */
    (void)ulTaskNotifyTake(pdTRUE, pdMS_TO_TICKS(5000));

    /* Always drain any pending events to storage first */
    (void)event_mgr_flush_to_storage();

    /* DEDUP-FIX: Do NOT call telemetry_store_flush() here.
     * telem_store_tsk (telemetry_store.c) already runs on its own dedicated
     * 4096-byte PSRAM stack (hwm 2104 B) specifically to flush telemetry
     * batches. Calling it here on tele_persist_task's internal SRAM stack drove
     * its high-water mark down to 248 bytes, overflowing and panicking Core 0
     * whenever an event arrived. Removing it restores >2.5KB of safe stack
     * margin. */

    /* HEAP-AUDIT (2026-09-28): report stack high-water mark + internal
     * heap watermarks every ~60s. A stack_hwm of 0 means this task has
     * PROVABLY overflowed its stack -- that is the evidence required
     * before any task stack size may be changed. */
    if (++cycle % 12 == 0) {
      UBaseType_t hwm = uxTaskGetStackHighWaterMark(NULL);
      unsigned hwm_bytes = (unsigned)(hwm * sizeof(StackType_t));
      if (hwm_bytes < 256) {
        ESP_LOGW(
            TAG,
            "MEM tele_persist_task stack_hwm LOW=%u B free_int=%u largest=%u "
            "min_free=%u",
            hwm_bytes, (unsigned)heap_caps_get_free_size(MALLOC_CAP_INTERNAL),
            (unsigned)heap_caps_get_largest_free_block(MALLOC_CAP_INTERNAL),
            (unsigned)heap_caps_get_minimum_free_size(MALLOC_CAP_INTERNAL));
      } else {
        ESP_LOGI(
            TAG,
            "MEM tele_persist_task stack_hwm=%u B free_int=%u largest=%u "
            "min_free=%u",
            hwm_bytes, (unsigned)heap_caps_get_free_size(MALLOC_CAP_INTERNAL),
            (unsigned)heap_caps_get_largest_free_block(MALLOC_CAP_INTERNAL),
            (unsigned)heap_caps_get_minimum_free_size(MALLOC_CAP_INTERNAL));
      }
    }
  }
}

/* Sensor Sampler Task (Fast, Non-Blocking, Zero Filesystem I/O) */
static void telemetry_sampler_task(void *pvParameters) {
  (void)pvParameters;
  ESP_LOGI(TAG, "Telemetry sampler task started at priority %d",
           TASK_TELEMETRY_PRIO);
  // RC-7: Register to Task WDT for diagnostics.
  esp_task_wdt_add(NULL);
  vTaskDelay(pdMS_TO_TICKS(2000));

  while (1) {
    esp_task_wdt_reset(); // RC-7: Feed WDT each iteration
    sensor_hal_poll();
    sensor_readings_t sensors;
    sensor_hal_get_readings(&sensors);

    static sensor_descriptor_t s_descriptors[16];
    size_t descriptor_count = 0;
    if (hardware_registry_get_count() > 0) {
      descriptor_count = sensor_hal_list_configured(s_descriptors, 16);
    }
    const system_storage_state_t *storage = storage_mgr_get_state();
    const char *complex_id =
        storage && storage->complex_id[0] ? storage->complex_id : NULL;

    for (size_t i = 0; i < descriptor_count; ++i) {
      sensor_component_sample_t sample;
      esp_err_t sample_err =
          sensor_hal_get_component_sample(s_descriptors[i].sensor_id, &sample);
      sensor_state_t current_state =
          (sample_err == ESP_OK) ? sample.state : SENSOR_STATE_INVALID;
      sensor_fault_latch_t *latch =
          get_sensor_latch(s_descriptors[i].sensor_id);
      if (!latch)
        continue;

      if (current_state == SENSOR_STATE_VALID) {
        /* Reading is healthy */
        latch->fail_streak = 0;
        latch->ever_seen = true;
        if (latch->fault_latched) {
          /* Recover from previous latched fault - log SENSOR_RECOVERED EXACTLY
           * ONCE */
          latch->fault_latched = false;
          hw_component_info_t info;
          const char *gh_id = NULL;
          const char *resource_id = NULL;
          if (hardware_registry_find_by_id(s_descriptors[i].sensor_id, &info) ==
              ESP_OK) {
            gh_id = info.assignment.gh_id[0] ? info.assignment.gh_id : NULL;
            resource_id = info.resource_id[0] ? info.resource_id : NULL;
          }
          (void)event_mgr_log_context(
              LOG_LEVEL_INFO, "SENSOR", "SENSOR_RECOVERED",
              "Sensor returned to a valid reading state.", complex_id, gh_id,
              s_descriptors[i].sensor_id, resource_id,
              storage ? storage->config_version : 0);
        }
      } else if (current_state == SENSOR_STATE_INVALID ||
                 current_state == SENSOR_STATE_DISCONNECTED ||
                 current_state == SENSOR_STATE_TIMEOUT ||
                 current_state == SENSOR_STATE_OUT_OF_RANGE) {
        /* Boot grace: don't fault a sensor that has never succeeded yet.
         * Slow-start sensors (e.g. DHT22 at 60s poll) fail their first
         * read, and telemetry_mgr samples state every 2s — without this
         * guard, fail_streak hits 3 in 6s before the sensor can retry. */
        if (!latch->ever_seen)
          continue;

        if (latch->fail_streak < 255)
          latch->fail_streak++;

        /* Hysteresis: Require at least 3 consecutive failures before logging
         * SENSOR_FAULT */
        if (latch->fail_streak >= 3 && !latch->fault_latched) {
          latch->fault_latched = true;
          hw_component_info_t info;
          const char *gh_id = NULL;
          const char *resource_id = NULL;
          if (hardware_registry_find_by_id(s_descriptors[i].sensor_id, &info) ==
              ESP_OK) {
            gh_id = info.assignment.gh_id[0] ? info.assignment.gh_id : NULL;
            resource_id = info.resource_id[0] ? info.resource_id : NULL;
          }
          char message[128];
          snprintf(message, sizeof(message),
                   "Sensor '%s' transitioned to state %d.",
                   s_descriptors[i].sensor_id, (int)current_state);
          (void)event_mgr_log_context(LOG_LEVEL_ERROR, "SENSOR", "SENSOR_FAULT",
                                      message, complex_id, gh_id,
                                      s_descriptors[i].sensor_id, resource_id,
                                      storage ? storage->config_version : 0);
        }
      }
    }

    /* Update in-memory latest snapshot */
    xSemaphoreTake(s_snap_mutex, portMAX_DELAY);
    s_snapshot.sequence = allocate_sequence();
    timestamp_now(s_snapshot.timestamp, &s_snapshot.timestamp_ms);
    /* Water temperature from DS18B20 */
    s_snapshot.temp_water_valid = (sensors.temp_state == SENSOR_STATE_VALID);
    s_snapshot.temperature_water_c = sensors.temperature_c;

    /* Air temperature & Humidity from GY-SHT31 GH 1 (0x44) & GH 2 (0x45) */
    if (sensors.dht22_state == SENSOR_STATE_VALID) {
      s_snapshot.temperature_c = sensors.dht22_temperature_c;
      s_snapshot.temp_valid = true;
      s_snapshot.humidity_pct = sensors.dht22_humidity_rh;
      s_snapshot.humidity_valid = true;
    } else {
      s_snapshot.temp_valid = false;
      s_snapshot.humidity_valid = false;
    }
    if (sensors.sht31_gh2_state == SENSOR_STATE_VALID) {
      s_snapshot.temperature_gh2_c = sensors.sht31_gh2_temperature_c;
      s_snapshot.temp_gh2_valid = true;
      s_snapshot.humidity_gh2_pct = sensors.sht31_gh2_humidity_rh;
      s_snapshot.humidity_gh2_valid = true;
    } else {
      s_snapshot.temp_gh2_valid = false;
      s_snapshot.humidity_gh2_valid = false;
    }

    /* Light level from BH1750 / GY-302 */
    s_snapshot.light_lux = sensors.light_lux;
    s_snapshot.light_valid = (sensors.light_state == SENSOR_STATE_VALID);
    s_snapshot.float_lower_ok = sensors.float_lower_ok;
    s_snapshot.float_lower_gh2_ok = sensors.float_lower_gh2_ok;
    s_snapshot.water_level_pct = sensors.float_lower_ok ? 100.0f : 0.0f;
    s_snapshot.flow_rate_lpm = sensors.flow_rate_fert_fs400a_lpm;
    s_snapshot.total_liters = sensors.total_liters_fert_fs400a;
    s_snapshot.well_pump_on = actuator_hal_get_state(ACTUATOR_WELL_PUMP);
    s_snapshot.dist_pump_on = actuator_hal_get_state(ACTUATOR_DIST_PUMP);
    s_snapshot.dist_pump_gh2_on =
        actuator_hal_get_state(ACTUATOR_DIST_PUMP_GH2);
    s_snapshot.raw_submersible_on =
        actuator_hal_get_state(ACTUATOR_RAW_SUBMERSIBLE);
    s_snapshot.mixing_pump_on = actuator_hal_get_state(ACTUATOR_MIXING_PUMP);
    s_snapshot.dosing_a_on = actuator_hal_get_state(ACTUATOR_DOSING_A);
    s_snapshot.dosing_b_on = actuator_hal_get_state(ACTUATOR_DOSING_B);
    s_snapshot.fan_on = actuator_hal_get_state(ACTUATOR_BLOWER_FAN);
    s_snapshot.blower_fan_on = actuator_hal_get_state(ACTUATOR_BLOWER_FAN);
    s_snapshot.lighting_on = actuator_hal_get_state(ACTUATOR_GH_LIGHT);
    s_snapshot.valve_gh1_on = actuator_hal_get_state(ACTUATOR_VALVE_GH1);
    s_snapshot.valve_gh2_on = actuator_hal_get_state(ACTUATOR_VALVE_GH2);
    s_snapshot.error_lamp_on = actuator_hal_get_state(ACTUATOR_ERROR_LAMP);
    s_snapshot.buzzer_on = actuator_hal_get_state(ACTUATOR_BUZZER);
    telemetry_snapshot_t copy_snap = s_snapshot;
    xSemaphoreGive(s_snap_mutex);

    /* Update daily min/max temperature tracking */
    if (copy_snap.temp_valid) {
      time_t now_t = time(NULL);
      struct tm ti_now;
      localtime_r(&now_t, &ti_now);
      if (ti_now.tm_yday != s_today_temp_day) {
        s_today_temp_day = ti_now.tm_yday;
        s_today_temp_min = copy_snap.temperature_c;
        s_today_temp_max = copy_snap.temperature_c;
        s_today_temp_valid = true;
      } else {
        if (!s_today_temp_valid) {
          s_today_temp_min = copy_snap.temperature_c;
          s_today_temp_max = copy_snap.temperature_c;
          s_today_temp_valid = true;
        } else {
          if (copy_snap.temperature_c < s_today_temp_min)
            s_today_temp_min = copy_snap.temperature_c;
          if (copy_snap.temperature_c > s_today_temp_max)
            s_today_temp_max = copy_snap.temperature_c;
        }
      }
    }

    /* Enqueue into bounded RAM ring buffer */
    if (s_ring_mutex &&
        xSemaphoreTake(s_ring_mutex, pdMS_TO_TICKS(100)) == pdTRUE) {
      if (s_ring_count >= TELEMETRY_RING_CAPACITY) {
        s_dropped_samples++;
      } else {
        s_ring_count++;
      }
      s_ring_buffer[s_ring_head] = copy_snap;
      s_ring_head = (s_ring_head + 1) % TELEMETRY_RING_CAPACITY;
      xSemaphoreGive(s_ring_mutex);
    } else {
      s_dropped_samples++;
    }

    /* Forward to persistent TelemetryStore (updates 288-slot RAM cache + stages
     * SD batch) */
    (void)telemetry_store_append(&copy_snap);

    /* Detect pump active process state transition */
    telemetry_active_process_t proc;
    telemetry_mgr_get_active_process(&proc);
    if (proc.is_active != s_prev_process_active) {
      s_prev_process_active = proc.is_active;
      telemetry_mgr_trigger_transition(proc.is_active ? "PROCESS_START"
                                                      : "PROCESS_STOP");
    }
    UBaseType_t hwm = uxTaskGetStackHighWaterMark(NULL);
    ESP_LOGD(TAG, "telemetry_task stack high water: %u bytes",
             (unsigned)(hwm * sizeof(StackType_t)));

    vTaskDelay(pdMS_TO_TICKS(2000));
  }
}

esp_err_t telemetry_mgr_init(void) {
  if (s_snap_mutex)
    return ESP_OK;
  s_snap_mutex = xSemaphoreCreateMutexStatic(&s_snap_mutex_buf);
  s_ring_mutex = xSemaphoreCreateMutexStatic(&s_ring_mutex_buf);
  if (!s_snap_mutex || !s_ring_mutex)
    return ESP_ERR_NO_MEM;

  uint64_t first = 0;
  if (storage_mgr_reserve_sequence_block(
          "telemetry_seq_end", TELEMETRY_SEQUENCE_BLOCK, &first) == ESP_OK) {
    s_next_sequence = first;
    s_sequence_end = first + TELEMETRY_SEQUENCE_BLOCK - 1U;
  } else {
    s_storage_degraded = true;
  }

  /* Initialize persistent TelemetryStore (microSD segmented storage + 288-slot
   * RAM cache) */
  (void)telemetry_store_init();

  xTaskCreatePinnedToCore(telemetry_sampler_task, "telemetry_task",
                          TASK_TELEMETRY_STACK, NULL, TASK_TELEMETRY_PRIO, NULL,
                          1);
  /* Stack increased to 6144B: SPIFFS/VFS POSIX I/O inside
   * event_mgr_flush_to_storage() reached 4004B (hwm=92B). 6144B provides safe
   * >2KB headroom without risk of overflow. */
  xTaskCreatePinnedToCore(telemetry_persistence_task, "tele_persist_task", 6144,
                          NULL, TASK_TELEMETRY_PRIO - 1,
                          &s_tele_persist_task_handle, 1);
  ESP_LOGI(TAG,
           "Telemetry manager V2 initialized (RAM ring: %d, unified "
           "persistence worker).",
           TELEMETRY_RING_CAPACITY);
  return ESP_OK;
}

esp_err_t telemetry_mgr_get_snapshot(telemetry_snapshot_t *out_snap) {
  if (!out_snap)
    return ESP_ERR_INVALID_ARG;
  if (!s_snap_mutex)
    return ESP_ERR_INVALID_STATE;
  xSemaphoreTake(s_snap_mutex, portMAX_DELAY);
  *out_snap = s_snapshot;
  xSemaphoreGive(s_snap_mutex);
  return ESP_OK;
}

static uint64_t parse_cursor(const char *value) {
  if (!value || !value[0])
    return 0;
  char *end = NULL;
  errno = 0;
  unsigned long long v = strtoull(value, &end, 10);
  if (errno != 0 || !end || *end != '\0')
    return 0;
  return (uint64_t)v;
}

static void append_available_dates_json(cJSON *root) {
  if (!root)
    return;
  cJSON *arr = cJSON_AddArrayToObject(root, "availableDates");
  int dates[64];
  size_t cnt = 0;
  if (telemetry_store_list_available_dates(dates, 64, &cnt) == ESP_OK) {
    for (size_t i = 0; i < cnt; i++) {
      int d = dates[i];
      char buf[16];
      snprintf(buf, sizeof(buf), "%04d-%02d-%02d", d / 10000, (d % 10000) / 100,
               d % 100);
      cJSON_AddItemToArray(arr, cJSON_CreateString(buf));
    }
  }
}

static void append_daily_history_slots_json(
    cJSON *daily_arr, const telemetry_daily_history_t *hist, bool is_gh2) {
  if (!daily_arr || !hist)
    return;
  char date_buf[16] = {0};
  if (hist->date_int > 0) {
    snprintf(date_buf, sizeof(date_buf), "%04d-%02d-%02d",
             hist->date_int / 10000, (hist->date_int % 10000) / 100,
             hist->date_int % 100);
  }
  for (int s = 0; s < TELEMETRY_DAILY_SLOTS; s++) {
    const telemetry_daily_bucket_t *b = &hist->buckets[s];
    cJSON *slot_obj = cJSON_CreateObject();
    cJSON_AddNumberToObject(slot_obj, "slot", s);
    int min_of_day = s * 5;
    char time_str[8];
    snprintf(time_str, sizeof(time_str), "%02d:%02d", min_of_day / 60,
             min_of_day % 60);
    cJSON_AddStringToObject(slot_obj, "time", time_str);
    if (date_buf[0]) {
      cJSON_AddStringToObject(slot_obj, "date", date_buf);
    }
    cJSON_AddBoolToObject(slot_obj, "valid", b->valid);
    if (!is_gh2 && b->valid && b->temp_air_valid) {
      cJSON_AddNumberToObject(slot_obj, "temperatureC", b->temp_air);
      cJSON_AddNumberToObject(slot_obj, "temperatureAirC", b->temp_air);
      cJSON_AddNumberToObject(slot_obj, "temperatureAirMinC", b->temp_air_min);
      cJSON_AddNumberToObject(slot_obj, "temperatureAirMaxC", b->temp_air_max);
    } else {
      cJSON_AddNullToObject(slot_obj, "temperatureC");
      cJSON_AddNullToObject(slot_obj, "temperatureAirC");
    }
    if (b->valid && b->temp_water_valid) {
      cJSON_AddNumberToObject(slot_obj, "temperatureWaterC", b->temp_water);
    } else {
      cJSON_AddNullToObject(slot_obj, "temperatureWaterC");
    }
    if (!is_gh2 && b->valid && b->humidity_valid) {
      cJSON_AddNumberToObject(slot_obj, "humidityPct", b->humidity);
      cJSON_AddNumberToObject(slot_obj, "humidityMinPct", b->humidity_min);
      cJSON_AddNumberToObject(slot_obj, "humidityMaxPct", b->humidity_max);
    } else {
      cJSON_AddNullToObject(slot_obj, "humidityPct");
    }
    if (b->valid && b->light_valid) {
      cJSON_AddNumberToObject(slot_obj, "lightLux", b->light_lux);
    }
    if (b->valid) {
      cJSON_AddNumberToObject(slot_obj, "waterLevelPct", b->water_level_pct);
      if (b->total_liters > 0.0f) {
        cJSON_AddNumberToObject(slot_obj, "totalLiters", b->total_liters);
      }
      if (b->actuator_mask != 0) {
        cJSON_AddNumberToObject(slot_obj, "actuatorMask", b->actuator_mask);
      }
    }
    cJSON_AddItemToArray(daily_arr, slot_obj);
  }
}

cJSON *telemetry_mgr_get_history_json(const char *greenhouse_id,
                                      const char *after_sequence, int limit) {
  if (limit <= 0 || limit > 100)
    limit = 50;
  uint64_t after = parse_cursor(after_sequence);
  bool is_gh2 = greenhouse_id && greenhouse_id[0] &&
                hardware_registry_is_gh2(greenhouse_id);

  cJSON *root = cJSON_CreateObject();
  cJSON *items = cJSON_AddArrayToObject(root, "items");
  const system_storage_state_t *st = storage_mgr_get_state();
  cJSON_AddStringToObject(root, "deviceId",
                          st && st->device_id[0] ? st->device_id
                                                 : "unknown-device");
  cJSON_AddStringToObject(root, "complexId",
                          st && st->complex_id[0] ? st->complex_id : "");
  if (greenhouse_id && greenhouse_id[0])
    cJSON_AddStringToObject(root, "ghId", greenhouse_id);
  else
    cJSON_AddNullToObject(root, "ghId");
  telemetry_store_status_t store_status;
  bool store_ok = (telemetry_store_get_status(&store_status) == ESP_OK &&
                   !store_status.is_degraded);
  cJSON_AddBoolToObject(root, "storageAvailable", store_ok);
  cJSON_AddStringToObject(root, "range", "24H");
  append_available_dates_json(root);

  /* 1. Add Full 24-Hour 288-Slot Daily Model (00:00 to 23:59, 5-minute buckets)
   */
  cJSON *daily_arr = cJSON_AddArrayToObject(root, "dailyHistory");
  const telemetry_daily_history_t *hist = telemetry_store_lock_daily_history();
  if (hist != NULL) {
    cJSON_AddNumberToObject(root, "date", hist->date_int);
    cJSON_AddNumberToObject(root, "dailySlots", TELEMETRY_DAILY_SLOTS);
    append_daily_history_slots_json(daily_arr, hist, is_gh2);
    telemetry_store_unlock_daily_history();
  }

  /* 2. Populate items / samples from fast RAM ring buffer */
  uint64_t last = after;
  uint64_t earliest = 0;
  bool more = false;
  size_t returned = 0;

  int max_pull = (limit > 0 && limit <= 20) ? limit : 20;
  telemetry_snapshot_t local_items[20];
  size_t local_count = 0;

  if (s_ring_mutex &&
      xSemaphoreTake(s_ring_mutex, pdMS_TO_TICKS(50)) == pdTRUE) {
    size_t count = s_ring_count;
    size_t head = s_ring_head;
    size_t start_idx =
        (head + TELEMETRY_RING_CAPACITY - count) % TELEMETRY_RING_CAPACITY;

    for (size_t i = 0; i < count; i++) {
      size_t idx = (start_idx + i) % TELEMETRY_RING_CAPACITY;
      const telemetry_snapshot_t *item = &s_ring_buffer[idx];
      if (item->sequence == 0)
        continue;
      if (earliest == 0 || item->sequence < earliest)
        earliest = item->sequence;
      if (item->sequence <= after)
        continue;
      if (local_count >= (size_t)max_pull) {
        more = true;
        break;
      }
      local_items[local_count++] = *item;
    }
    xSemaphoreGive(s_ring_mutex);
  }

  for (size_t i = 0; i < local_count; i++) {
    cJSON *snap_json =
        build_history_snapshot_json(greenhouse_id, &local_items[i]);
    if (snap_json) {
      cJSON_AddItemToArray(items, snap_json);
      returned++;
      last = local_items[i].sequence;
    }
  }

  if (returned == 0) {
    telemetry_snapshot_t live;
    if (telemetry_mgr_get_snapshot(&live) == ESP_OK && live.sequence > after) {
      if (earliest == 0 || live.sequence < earliest)
        earliest = live.sequence;
      cJSON *snap_json = build_history_snapshot_json(greenhouse_id, &live);
      if (snap_json) {
        cJSON_AddItemToArray(items, snap_json);
        returned++;
        last = live.sequence;
      }
    }
  }

  cJSON_AddNumberToObject(root, "nextSequence", (double)last);
  cJSON_AddNumberToObject(root, "earliestSequence", (double)earliest);
  cJSON_AddNumberToObject(
      root, "latestSequence",
      (double)(s_next_sequence > 1 ? s_next_sequence - 1 : 0));
  cJSON_AddBoolToObject(root, "hasMore", more);
  if (more) {
    char cursor[32];
    snprintf(cursor, sizeof(cursor), "%" PRIu64, last);
    cJSON_AddStringToObject(root, "nextCursor", cursor);
  } else {
    cJSON_AddNullToObject(root, "nextCursor");
  }
  return root;
}

static int parse_date_int(const char *date_str) {
  if (!date_str || !date_str[0])
    return 0;
  char clean[16] = {0};
  int idx = 0;
  for (int i = 0; date_str[i] && idx < 15; i++) {
    if (date_str[i] >= '0' && date_str[i] <= '9') {
      clean[idx++] = date_str[i];
    }
  }
  return atoi(clean);
}

static const telemetry_day_rollup_t *
find_rollup_by_date(const telemetry_day_rollup_t *rollups, size_t count,
                    uint32_t date_int) {
  for (size_t i = 0; i < count; i++) {
    if (rollups[i].date_int == date_int) {
      return &rollups[i];
    }
  }
  return NULL;
}

static uint32_t
resolve_calendar_anchor_date(const telemetry_day_rollup_t *rollups,
                             size_t count) {
  time_t now = time(NULL);
  if (now >= 1700000000) {
    struct tm tm_buf;
    localtime_r(&now, &tm_buf);
    return (uint32_t)((tm_buf.tm_year + 1900) * 10000 +
                      (tm_buf.tm_mon + 1) * 100 + tm_buf.tm_mday);
  }
  uint32_t best = 0;
  for (size_t i = 0; i < count; i++) {
    if (rollups[i].date_int >= 20240101 && rollups[i].date_int > best) {
      best = rollups[i].date_int;
    }
  }
  return best;
}

static uint32_t date_int_subtract_days(uint32_t anchor_ymd, int days_back) {
  if (anchor_ymd < 20000101)
    return 0;
  struct tm t;
  memset(&t, 0, sizeof(t));
  t.tm_year = (int)(anchor_ymd / 10000) - 1900;
  t.tm_mon = (int)((anchor_ymd % 10000) / 100) - 1;
  t.tm_mday = (int)(anchor_ymd % 100) - days_back;
  t.tm_hour = 12;
  t.tm_isdst = -1;
  time_t ts = mktime(&t);
  if (ts == (time_t)-1)
    return anchor_ymd;
  struct tm out_tm;
  localtime_r(&ts, &out_tm);
  return (uint32_t)((out_tm.tm_year + 1900) * 10000 +
                    (out_tm.tm_mon + 1) * 100 + out_tm.tm_mday);
}

cJSON *telemetry_mgr_get_history_range_json(const char *greenhouse_id,
                                            const char *range,
                                            const char *date_str,
                                            const char *after_sequence,
                                            int limit) {
  /* Default 24H today when range is not specified or 24H without past date */
  int past_date = parse_date_int(date_str);
  if ((!range || strcmp(range, "24H") == 0) && past_date == 0) {
    return telemetry_mgr_get_history_json(greenhouse_id, after_sequence, limit);
  }

  const system_storage_state_t *st = storage_mgr_get_state();
  cJSON *root = cJSON_CreateObject();
  cJSON_AddArrayToObject(root, "items");
  cJSON_AddStringToObject(root, "deviceId",
                          st && st->device_id[0] ? st->device_id
                                                 : "unknown-device");
  cJSON_AddStringToObject(root, "complexId",
                          st && st->complex_id[0] ? st->complex_id : "");
  if (greenhouse_id && greenhouse_id[0])
    cJSON_AddStringToObject(root, "ghId", greenhouse_id);
  else
    cJSON_AddNullToObject(root, "ghId");

  telemetry_store_status_t store_status;
  bool store_ok = (telemetry_store_get_status(&store_status) == ESP_OK &&
                   !store_status.is_degraded);
  cJSON_AddBoolToObject(root, "storageAvailable", store_ok);
  append_available_dates_json(root);
  bool is_gh2 = greenhouse_id && greenhouse_id[0] &&
                hardware_registry_is_gh2(greenhouse_id);

  cJSON *daily_arr = cJSON_AddArrayToObject(root, "dailyHistory");
  int total_slots = 0;

  if (range && strcmp(range, "30D") == 0) {
    cJSON_AddStringToObject(root, "range", "30D");
    telemetry_day_rollup_t *rollups =
        (telemetry_day_rollup_t *)calloc(32, sizeof(telemetry_day_rollup_t));
    if (rollups) {
      size_t count = 0;
      (void)telemetry_store_get_rollups(rollups, 30, &count);

      telemetry_day_rollup_t today_rollup;
      if (telemetry_store_build_today_rollup(&today_rollup) == ESP_OK &&
          (today_rollup.valid_mask != 0 || today_rollup.date_int > 0)) {
        bool replaced = false;
        for (size_t i = 0; i < count; i++) {
          if (rollups[i].date_int == today_rollup.date_int) {
            rollups[i] = today_rollup;
            replaced = true;
            break;
          }
        }
        if (!replaced && count < 32) {
          rollups[count++] = today_rollup;
        }
      }

      /* Strict 30-day calendar grid (anchor-29 .. anchor) x 3 blocks = 90 slots
       */
      const int block_starts[3] = {0, 8, 16};
      const int block_labels[3] = {4, 12, 20};
      uint32_t anchor_date = resolve_calendar_anchor_date(rollups, count);

      for (int back = 29; back >= 0; back--) {
        uint32_t cal_date = date_int_subtract_days(anchor_date, back);
        const telemetry_day_rollup_t *r =
            cal_date > 0 ? find_rollup_by_date(rollups, count, cal_date) : NULL;

        unsigned long dt_ul = (unsigned long)cal_date;
        char date_buf[16];
        char short_date[16];
        snprintf(date_buf, sizeof(date_buf), "%04lu-%02lu-%02lu",
                 dt_ul / 10000UL, (dt_ul % 10000UL) / 100UL, dt_ul % 100UL);
        snprintf(short_date, sizeof(short_date), "%02lu/%02lu", dt_ul % 100UL,
                 (dt_ul % 10000UL) / 100UL);

        for (int p = 0; p < 3; p++) {
          float sum_a = 0.0f, min_a = 999.0f, max_a = -999.0f;
          float sum_h = 0.0f, min_h = 999.0f, max_h = -999.0f;
          float sum_w = 0.0f;
          int cnt_a = 0, cnt_h = 0, cnt_w = 0;

          if (r) {
            for (int h = block_starts[p]; h < block_starts[p] + 8; h++) {
              if ((r->valid_mask & (1U << h)) == 0)
                continue;
              float ta = r->temp_air[h];
              float hu = r->humidity[h];
              float tw = r->temp_water[h];
              if (ta > 0.01f || ta < -0.01f) {
                sum_a += ta;
                if (ta < min_a)
                  min_a = ta;
                if (ta > max_a)
                  max_a = ta;
                cnt_a++;
              }
              if (hu > 0.01f) {
                sum_h += hu;
                if (hu < min_h)
                  min_h = hu;
                if (hu > max_h)
                  max_h = hu;
                cnt_h++;
              }
              if (tw > 0.01f || tw < -0.01f) {
                sum_w += tw;
                cnt_w++;
              }
            }
          }
          bool has_air = (!is_gh2 && cnt_a > 0);
          bool has_hum = (!is_gh2 && cnt_h > 0);
          bool has_water = (cnt_w > 0);
          bool is_valid = (has_air || has_hum || has_water);

          cJSON *slot_obj = cJSON_CreateObject();
          cJSON_AddNumberToObject(slot_obj, "slot", total_slots++);
          char time_str[24];
          snprintf(time_str, sizeof(time_str), "%s %02d:00", short_date,
                   block_labels[p]);
          cJSON_AddStringToObject(slot_obj, "time", time_str);
          cJSON_AddStringToObject(slot_obj, "date", date_buf);
          cJSON_AddBoolToObject(slot_obj, "valid", is_valid);

          if (has_air) {
            float avg_a = sum_a / cnt_a;
            cJSON_AddNumberToObject(slot_obj, "temperatureC", avg_a);
            cJSON_AddNumberToObject(slot_obj, "temperatureAirC", avg_a);
            cJSON_AddNumberToObject(slot_obj, "temperatureAirMinC", min_a);
            cJSON_AddNumberToObject(slot_obj, "temperatureAirMaxC", max_a);
          } else {
            cJSON_AddNullToObject(slot_obj, "temperatureC");
            cJSON_AddNullToObject(slot_obj, "temperatureAirC");
          }
          if (has_water) {
            cJSON_AddNumberToObject(slot_obj, "temperatureWaterC",
                                    sum_w / cnt_w);
          } else {
            cJSON_AddNullToObject(slot_obj, "temperatureWaterC");
          }
          if (has_hum) {
            cJSON_AddNumberToObject(slot_obj, "humidityPct", sum_h / cnt_h);
            cJSON_AddNumberToObject(slot_obj, "humidityMinPct", min_h);
            cJSON_AddNumberToObject(slot_obj, "humidityMaxPct", max_h);
          } else {
            cJSON_AddNullToObject(slot_obj, "humidityPct");
          }
          cJSON_AddItemToArray(daily_arr, slot_obj);
        }
      }
      free(rollups);
    }
    cJSON_AddNumberToObject(root, "rangeSlots", total_slots);
    cJSON_AddNumberToObject(root, "dailySlots", total_slots);
  } else if (range && strcmp(range, "7D") == 0) {
    cJSON_AddStringToObject(root, "range", "7D");
    telemetry_day_rollup_t *rollups =
        (telemetry_day_rollup_t *)calloc(10, sizeof(telemetry_day_rollup_t));
    if (rollups) {
      size_t count = 0;
      (void)telemetry_store_get_rollups(rollups, 7, &count);

      telemetry_day_rollup_t today_rollup;
      if (telemetry_store_build_today_rollup(&today_rollup) == ESP_OK &&
          (today_rollup.valid_mask != 0 || today_rollup.date_int > 0)) {
        bool replaced = false;
        for (size_t i = 0; i < count; i++) {
          if (rollups[i].date_int == today_rollup.date_int) {
            rollups[i] = today_rollup;
            replaced = true;
            break;
          }
        }
        if (!replaced && count < 10) {
          rollups[count++] = today_rollup;
        }
      }

      /* Strict 7-day calendar grid (anchor-6 .. anchor) x 24 hours = 168 slots
       */
      uint32_t anchor_date = resolve_calendar_anchor_date(rollups, count);

      for (int back = 6; back >= 0; back--) {
        uint32_t cal_date = date_int_subtract_days(anchor_date, back);
        const telemetry_day_rollup_t *r =
            cal_date > 0 ? find_rollup_by_date(rollups, count, cal_date) : NULL;

        unsigned long dt_ul = (unsigned long)cal_date;
        char date_buf[16];
        char short_date[16];
        snprintf(date_buf, sizeof(date_buf), "%04lu-%02lu-%02lu",
                 dt_ul / 10000UL, (dt_ul % 10000UL) / 100UL, dt_ul % 100UL);
        snprintf(short_date, sizeof(short_date), "%02lu/%02lu", dt_ul % 100UL,
                 (dt_ul % 10000UL) / 100UL);

        for (int h = 0; h < 24; h++) {
          bool raw_valid = (r != NULL) && ((r->valid_mask & (1U << h)) != 0);
          bool has_air = raw_valid && !is_gh2 &&
                         (r->temp_air[h] > 0.01f || r->temp_air[h] < -0.01f);
          bool has_hum = raw_valid && !is_gh2 && (r->humidity[h] > 0.01f);
          bool has_water = raw_valid && (r->temp_water[h] > 0.01f ||
                                         r->temp_water[h] < -0.01f);
          bool is_valid = (has_air || has_hum || has_water);

          cJSON *slot_obj = cJSON_CreateObject();
          cJSON_AddNumberToObject(slot_obj, "slot", total_slots++);
          char time_str[24];
          snprintf(time_str, sizeof(time_str), "%s %02d:00", short_date, h);
          cJSON_AddStringToObject(slot_obj, "time", time_str);
          cJSON_AddStringToObject(slot_obj, "date", date_buf);
          cJSON_AddBoolToObject(slot_obj, "valid", is_valid);

          if (has_air) {
            cJSON_AddNumberToObject(slot_obj, "temperatureC", r->temp_air[h]);
            cJSON_AddNumberToObject(slot_obj, "temperatureAirC",
                                    r->temp_air[h]);
          } else {
            cJSON_AddNullToObject(slot_obj, "temperatureC");
            cJSON_AddNullToObject(slot_obj, "temperatureAirC");
          }
          if (has_hum) {
            cJSON_AddNumberToObject(slot_obj, "humidityPct", r->humidity[h]);
          } else {
            cJSON_AddNullToObject(slot_obj, "humidityPct");
          }
          if (has_water) {
            cJSON_AddNumberToObject(slot_obj, "temperatureWaterC",
                                    r->temp_water[h]);
          } else {
            cJSON_AddNullToObject(slot_obj, "temperatureWaterC");
          }
          cJSON_AddItemToArray(daily_arr, slot_obj);
        }
      }
      free(rollups);
    }
    cJSON_AddNumberToObject(root, "rangeSlots", total_slots);
    cJSON_AddNumberToObject(root, "dailySlots", total_slots);
  } else {
    /* 24H with specific past date: return FULL 288 5-minute slots from
     * /sdcard/telemetry/tlm_YYYYMMDD.dat! */
    cJSON_AddStringToObject(root, "range", "24H");
    cJSON_AddNumberToObject(root, "date", past_date);

    telemetry_daily_history_t *past_hist =
        (telemetry_daily_history_t *)heap_caps_calloc(
            1, sizeof(telemetry_daily_history_t),
            MALLOC_CAP_SPIRAM | MALLOC_CAP_8BIT);
    if (!past_hist) {
      past_hist = (telemetry_daily_history_t *)calloc(
          1, sizeof(telemetry_daily_history_t));
    }
    if (past_hist) {
      (void)telemetry_store_load_history_for_date(past_date, past_hist);
      append_daily_history_slots_json(daily_arr, past_hist, is_gh2);
      total_slots = TELEMETRY_DAILY_SLOTS;
      free(past_hist);
    }
    cJSON_AddNumberToObject(root, "rangeSlots", total_slots);
    cJSON_AddNumberToObject(root, "dailySlots", total_slots);
  }

  cJSON_AddNumberToObject(root, "nextSequence", 0);
  cJSON_AddNumberToObject(root, "earliestSequence", 0);
  cJSON_AddNumberToObject(
      root, "latestSequence",
      (double)(s_next_sequence > 1 ? s_next_sequence - 1 : 0));
  cJSON_AddBoolToObject(root, "hasMore", false);
  cJSON_AddNullToObject(root, "nextCursor");
  return root;
}

esp_err_t telemetry_mgr_get_temp_history(float *out_min, float *out_max,
                                         float *out_series, size_t max_series,
                                         size_t *out_count) {
  if (!out_min || !out_max)
    return ESP_ERR_INVALID_ARG;

  if (telemetry_store_get_temp_series(out_min, out_max, out_series, max_series,
                                      out_count) == ESP_OK) {
    return ESP_OK;
  }

  if (s_today_temp_valid) {
    *out_min = s_today_temp_min;
    *out_max = s_today_temp_max;
  } else {
    *out_min = 0.0f;
    *out_max = 0.0f;
  }

  if (out_series && max_series > 0 && out_count) {
    *out_count = 0;
    if (s_ring_mutex &&
        xSemaphoreTake(s_ring_mutex, pdMS_TO_TICKS(50)) == pdTRUE) {
      size_t available = (s_ring_count < TELEMETRY_RING_CAPACITY)
                             ? s_ring_count
                             : TELEMETRY_RING_CAPACITY;
      size_t valid_collected = 0;
      for (size_t i = 0; i < available && valid_collected < max_series; i++) {
        size_t idx = (s_ring_head + TELEMETRY_RING_CAPACITY - 1 - i) %
                     TELEMETRY_RING_CAPACITY;
        if (s_ring_buffer[idx].temp_valid) {
          out_series[valid_collected++] = s_ring_buffer[idx].temperature_c;
        }
      }
      xSemaphoreGive(s_ring_mutex);
      // Reverse in-place so series is oldest to newest
      for (size_t i = 0; i < valid_collected / 2; i++) {
        float tmp = out_series[i];
        out_series[i] = out_series[valid_collected - 1 - i];
        out_series[valid_collected - 1 - i] = tmp;
      }
      *out_count = valid_collected;
    }
  }
  return s_today_temp_valid ? ESP_OK : ESP_ERR_NOT_FOUND;
}
