#include "http/api_device_handlers.h"
#include "cJSON.h"
#include "config/pin_config.h"
#include "config/system_config.h"
#include "driver/gpio.h"
#include "esp_log.h"
#include "esp_system.h"
#include "esp_timer.h"
#include "hal/actuator_hal.h"
#include "hal/hardware_registry.h"
#include "hal/pcf8574.h"
#include "hal/rtc_ds3231.h"
#include "http/http_server.h"
#include "network/network_mgr.h"
#include "services/alarm_mgr.h"
#include "services/fertigation_mgr.h"
#include "services/safety_monitor.h"
#include "services/scheduler.h"
#include "services/topology_capability.h"
#include "services/topology_pool.h"
#include "services/well_pump_logger.h"
#include "services/well_pump_mgr.h"
#include "storage/storage_mgr.h"
#include <string.h>
#include <sys/time.h>
#include <time.h>

esp_err_t handler_get_health(httpd_req_t *req) {
  const system_storage_state_t *st = storage_mgr_get_state();
  cJSON *root = cJSON_CreateObject();

  cJSON_AddStringToObject(root, "apiVersion", "v1");
  cJSON_AddNumberToObject(root, "schemaVersion", 1);
  cJSON_AddStringToObject(root, "deviceId", st->device_id);
  if (st->complex_id[0])
    cJSON_AddStringToObject(root, "complexId", st->complex_id);
  else
    cJSON_AddNullToObject(root, "complexId");
  cJSON_AddStringToObject(root, "firmwareVersion", FIRMWARE_VERSION);
  cJSON_AddStringToObject(root, "bootId", st->boot_id);
  cJSON_AddNumberToObject(root, "uptimeSec",
                          (double)(esp_timer_get_time() / 1000000ULL));

  char time_str[32];
  time_t now = time(NULL);
  strftime(time_str, sizeof(time_str), "%Y-%m-%dT%H:%M:%SZ", gmtime(&now));
  cJSON_AddStringToObject(root, "currentTime", time_str);
  cJSON_AddStringToObject(root, "timezone", "UTC");

  cJSON_AddNumberToObject(root, "configurationVersion", st->config_version);
  cJSON_AddNumberToObject(root, "inventoryVersion", 1);
  cJSON_AddStringToObject(root, "runtimeState",
                          actuator_hal_is_emergency_stopped() ? "EMERGENCY_STOP"
                                                              : "RUNNING");
  cJSON_AddStringToObject(root, "health",
                          actuator_hal_is_emergency_stopped() ? "CRITICAL"
                                                              : "HEALTHY");
  cJSON_AddStringToObject(root, "networkState", network_mgr_get_state_string());
  cJSON_AddStringToObject(root, "hostname", network_mgr_get_hostname());

  return http_send_enveloped_response(req, 200, NULL, root);
}

esp_err_t handler_get_status(httpd_req_t *req) {
  const system_storage_state_t *st = storage_mgr_get_state();
  cJSON *root = cJSON_CreateObject();

  cJSON *device = cJSON_AddObjectToObject(root, "device");
  cJSON_AddStringToObject(device, "deviceId", st->device_id);
  if (st->complex_id[0])
    cJSON_AddStringToObject(device, "complexId", st->complex_id);
  else
    cJSON_AddNullToObject(device, "complexId");
  cJSON_AddStringToObject(device, "bootId", st->boot_id);
  cJSON_AddStringToObject(device, "firmwareVersion", FIRMWARE_VERSION);
  cJSON_AddStringToObject(device, "hardwareModel", HARDWARE_MODEL);

  cJSON *network = cJSON_AddObjectToObject(root, "network");
  char ip[20] = {0}, mac[20] = {0}, sta_ssid[33] = {0};
  if (network_mgr_get_ip(ip, sizeof(ip)) == ESP_OK)
    cJSON_AddStringToObject(network, "ip", ip);
  else
    cJSON_AddNullToObject(network, "ip");
  if (network_mgr_get_mac(mac, sizeof(mac)) == ESP_OK)
    cJSON_AddStringToObject(network, "mac", mac);
  else
    cJSON_AddNullToObject(network, "mac");
  cJSON_AddStringToObject(network, "state", network_mgr_get_state_string());
  cJSON_AddBoolToObject(network, "connected", network_mgr_is_connected());
  cJSON_AddBoolToObject(network, "provisioning", network_mgr_is_provisioning());
  cJSON_AddBoolToObject(network, "networkChangeMode",
                        network_mgr_is_network_change_mode());
  cJSON_AddBoolToObject(
      network, "provisioned",
      strcmp(network_mgr_get_state_string(), "UNPROVISIONED") != 0 &&
          strcmp(network_mgr_get_state_string(), "PROVISIONING_AP") != 0);
  cJSON_AddStringToObject(network, "hostname", network_mgr_get_hostname());
  if (network_mgr_is_provisioning() || network_mgr_is_network_change_mode()) {
    cJSON_AddStringToObject(network, "provisioningSsid",
                            network_mgr_get_setup_ssid());
    cJSON_AddStringToObject(network, "setupCode", network_mgr_get_setup_pop());
  }
  if (network_mgr_get_sta_ssid(sta_ssid, sizeof(sta_ssid)) == ESP_OK)
    cJSON_AddStringToObject(network, "ssid", sta_ssid);
  else
    cJSON_AddNullToObject(network, "ssid");

  cJSON *clock = cJSON_AddObjectToObject(root, "clock");
  char time_str[32];
  time_t now = time(NULL);
  strftime(time_str, sizeof(time_str), "%Y-%m-%dT%H:%M:%SZ", gmtime(&now));
  cJSON_AddStringToObject(clock, "currentTime", time_str);
  cJSON_AddStringToObject(clock, "timezone", "UTC");

  cJSON *configuration = cJSON_AddObjectToObject(root, "configuration");
  cJSON_AddNumberToObject(configuration, "version", st->config_version);

  cJSON *inventory = cJSON_AddObjectToObject(root, "inventory");
  cJSON_AddNumberToObject(inventory, "version", 1);

  cJSON *runtime = cJSON_AddObjectToObject(root, "runtime");
  cJSON_AddNumberToObject(runtime, "uptimeSec",
                          (double)(esp_timer_get_time() / 1000000ULL));
  cJSON_AddStringToObject(runtime, "state",
                          actuator_hal_is_emergency_stopped() ? "EMERGENCY_STOP"
                                                              : "RUNNING");

  /* Runtime actuator state is configuration-driven. Legacy role aliases remain
   * for UI compatibility only. */
  cJSON *actuators = cJSON_AddObjectToObject(root, "actuators");
  cJSON *components = cJSON_AddArrayToObject(actuators, "components");
  for (size_t i = 0; i < hardware_registry_get_count(); ++i) {
    hw_component_info_t info;
    if (hardware_registry_get_by_index(i, &info) != ESP_OK)
      continue;
    if (info.role[0] == '\0' && info.supported_type_id[0] == '\0')
      continue;
    bool on = false;
    actuator_owner_t owner = ACTUATOR_OWNER_NONE;
    uint32_t runtime = 0;
    (void)actuator_hal_get_component_status(info.component_id, &on, &owner,
                                            &runtime);
    cJSON *item = cJSON_CreateObject();
    cJSON_AddStringToObject(item, "componentId", info.component_id);
    cJSON_AddStringToObject(item, "role", info.role);
    cJSON_AddBoolToObject(item, "on", on);
    cJSON_AddNumberToObject(item, "runtimeSec", runtime);
    if (info.resource_id[0])
      cJSON_AddStringToObject(item, "resourceId", info.resource_id);
    if (info.assignment.gh_id[0])
      cJSON_AddStringToObject(item, "ghId", info.assignment.gh_id);
    else
      cJSON_AddNullToObject(item, "ghId");
    cJSON_AddItemToArray(components, item);
  }
  cJSON_AddBoolToObject(actuators, "wellPump",
                        actuator_hal_get_state(ACTUATOR_WELL_PUMP));

  well_pump_status_t wp_st;
  if (well_pump_get_status(&wp_st) == ESP_OK) {
    cJSON *wp_det = cJSON_AddObjectToObject(actuators, "wellPumpDetails");
    cJSON_AddBoolToObject(wp_det, "on", wp_st.on);
    cJSON_AddStringToObject(wp_det, "state", wp_st.on ? "RUNNING" : "STOPPED");
    cJSON_AddBoolToObject(wp_det, "manualActive",
                          wp_st.is_manual_session_active);
    cJSON_AddNumberToObject(wp_det, "maxRuntimeSec", wp_st.max_runtime_sec);
    cJSON_AddNumberToObject(wp_det, "elapsedSec", wp_st.elapsed_sec);
    cJSON_AddNumberToObject(wp_det, "remainingSec", wp_st.remaining_sec);
    cJSON_AddStringToObject(wp_det, "stopReason", wp_st.stop_reason);
    cJSON_AddStringToObject(wp_det, "activeScheduleId",
                            wp_st.active_schedule_id);

    char next_buf[16] = {0};
    time_t now_clk;
    time(&now_clk);
    if (scheduler_get_well_pump_next_schedule(now_clk, next_buf,
                                              sizeof(next_buf))) {
      cJSON_AddStringToObject(wp_det, "nextSchedule", next_buf);
    } else {
      cJSON_AddNullToObject(wp_det, "nextSchedule");
    }
  }
  cJSON_AddBoolToObject(actuators, "distPump",
                        actuator_hal_get_state(ACTUATOR_DIST_PUMP));
  cJSON_AddBoolToObject(actuators, "rawSubmersible",
                        actuator_hal_get_state(ACTUATOR_RAW_SUBMERSIBLE));
  cJSON_AddBoolToObject(actuators, "mixingPump",
                        actuator_hal_get_state(ACTUATOR_MIXING_PUMP));
  cJSON_AddBoolToObject(actuators, "dosingA",
                        actuator_hal_get_state(ACTUATOR_DOSING_A));
  cJSON_AddBoolToObject(actuators, "dosingB",
                        actuator_hal_get_state(ACTUATOR_DOSING_B));
  cJSON_AddBoolToObject(actuators, "coolingFan", false);
  cJSON_AddBoolToObject(actuators, "blowerFan",
                        actuator_hal_get_state(ACTUATOR_BLOWER_FAN));
  cJSON_AddBoolToObject(actuators, "lighting",
                        actuator_hal_get_state(ACTUATOR_GH_LIGHT));
  cJSON_AddBoolToObject(actuators, "ghLighting",
                        actuator_hal_get_state(ACTUATOR_GH_LIGHT));
  cJSON_AddBoolToObject(actuators, "distPumpGh2",
                        actuator_hal_get_state(ACTUATOR_DIST_PUMP_GH2));
  cJSON_AddBoolToObject(actuators, "valveGh1",
                        actuator_hal_get_state(ACTUATOR_VALVE_GH1));
  cJSON_AddBoolToObject(actuators, "valveGh2",
                        actuator_hal_get_state(ACTUATOR_VALVE_GH2));
  cJSON_AddBoolToObject(actuators, "errorLamp",
                        actuator_hal_get_state(ACTUATOR_ERROR_LAMP));
  cJSON_AddBoolToObject(actuators, "buzzer",
                        actuator_hal_get_state(ACTUATOR_BUZZER));

  /* PCF8574 Expander Status & Pin Shadow Inspection */
  cJSON *pcf_obj = cJSON_AddObjectToObject(actuators, "pcf8574");
  bool pcf_avail = pcf8574_is_available();
  cJSON_AddBoolToObject(pcf_obj, "available", pcf_avail);
  char pcf_addr_str[10];
  snprintf(pcf_addr_str, sizeof(pcf_addr_str), "0x%02X", pcf8574_get_address());
  cJSON_AddStringToObject(pcf_obj, "address", pcf_addr_str);
  uint8_t shadow = pcf8574_get_shadow();
  cJSON_AddNumberToObject(pcf_obj, "shadow", shadow);
  cJSON *pcf_pins = cJSON_AddObjectToObject(pcf_obj, "pins");
  /* Active-LOW relay coils: 0 = coil energized (ON), 1 = coil de-energized
   * (OFF) */
  cJSON_AddBoolToObject(pcf_pins, "p0_wellPump",
                        !(shadow & (1 << PCF_PIN_RELAY_CH1)));
  cJSON_AddBoolToObject(pcf_pins, "p1_fertigatePumpGh1",
                        !(shadow & (1 << PCF_PIN_RELAY_CH2)));
  cJSON_AddBoolToObject(pcf_pins, "p2_fertigatePumpGh2",
                        !(shadow & (1 << PCF_PIN_RELAY_CH3)));
  cJSON_AddBoolToObject(pcf_pins, "p3_mixingPump",
                        !(shadow & (1 << PCF_PIN_RELAY_CH4)));
  cJSON_AddBoolToObject(pcf_pins, "p4_lighting",
                        !(shadow & (1 << PCF_PIN_RELAY_CH5)));
  cJSON_AddBoolToObject(pcf_pins, "p5_blowerFan",
                        !(shadow & (1 << PCF_PIN_RELAY_CH6)));
  cJSON_AddBoolToObject(pcf_pins, "p6_valveGh1",
                        !(shadow & (1 << PCF_PIN_RELAY_CH7)));
  cJSON_AddBoolToObject(pcf_pins, "p7_valveGh2",
                        !(shadow & (1 << PCF_PIN_RELAY_CH8)));

  /* Sensors */
  sensor_readings_t sensors;
  sensor_hal_get_readings(&sensors);
  cJSON *s_obj = cJSON_AddObjectToObject(root, "sensors");
  if (sensors.dht22_state == SENSOR_STATE_VALID) {
    cJSON_AddNumberToObject(s_obj, "temperatureC", sensors.dht22_temperature_c);
    cJSON_AddNumberToObject(s_obj, "temperatureAirC",
                            sensors.dht22_temperature_c);
  } else {
    cJSON_AddNullToObject(s_obj, "temperatureC");
    cJSON_AddNullToObject(s_obj, "temperatureAirC");
  }
  if (sensors.temp_state == SENSOR_STATE_VALID) {
    cJSON_AddNumberToObject(s_obj, "temperatureWaterC", sensors.temperature_c);
  } else {
    cJSON_AddNullToObject(s_obj, "temperatureWaterC");
  }
  if (sensors.dht22_state == SENSOR_STATE_VALID) {
    cJSON_AddNumberToObject(s_obj, "humidityPct", sensors.dht22_humidity_rh);
  } else {
    cJSON_AddNullToObject(s_obj, "humidityPct");
  }
  cJSON_AddStringToObject(s_obj, "dht22RetryState",
                          sensor_retry_state_to_str(sensors.dht22_retry_state));
  cJSON_AddNumberToObject(s_obj, "dht22RetryCount", sensors.dht22_retry_count);
  if (sensors.sht31_gh2_state == SENSOR_STATE_VALID) {
    cJSON_AddNumberToObject(s_obj, "temperatureAirGh2C",
                            sensors.sht31_gh2_temperature_c);
    cJSON_AddNumberToObject(s_obj, "humidityGh2Pct",
                            sensors.sht31_gh2_humidity_rh);
  } else {
    cJSON_AddNullToObject(s_obj, "temperatureAirGh2C");
    cJSON_AddNullToObject(s_obj, "humidityGh2Pct");
  }
  cJSON_AddNumberToObject(s_obj, "sht31Gh1Addr", (double)I2C_ADDR_SHT31_GH1);
  cJSON_AddNumberToObject(s_obj, "sht31Gh2Addr", (double)I2C_ADDR_SHT31_GH2);
  cJSON_AddStringToObject(
      s_obj, "ds18b20RetryState",
      sensor_retry_state_to_str(sensors.ds18b20_retry_state));
  cJSON_AddNumberToObject(s_obj, "ds18b20RetryCount",
                          sensors.ds18b20_retry_count);
  if (sensors.light_state == SENSOR_STATE_VALID) {
    cJSON_AddNumberToObject(s_obj, "lightLux", sensors.light_lux);
  } else {
    cJSON_AddNullToObject(s_obj, "lightLux");
  }
  cJSON_AddStringToObject(s_obj, "lightRetryState",
                          sensor_retry_state_to_str(sensors.light_retry_state));
  cJSON_AddNumberToObject(s_obj, "lightRetryCount", sensors.light_retry_count);
  cJSON_AddNumberToObject(s_obj, "flowRawZjb1Lpm",
                          sensors.flow_rate_raw_zjb1_lpm);
  cJSON_AddNumberToObject(s_obj, "totalLitersRawZjb1",
                          sensors.total_liters_raw_zjb1);
  cJSON_AddNumberToObject(s_obj, "totalPulsesRawZjb1",
                          (double)sensors.total_pulses_raw_zjb1);
  cJSON_AddBoolToObject(s_obj, "rawZjb1Calibrated",
                        sensors.raw_zjb1_calibrated);

  cJSON_AddNumberToObject(s_obj, "flowFertFs400aLpm",
                          sensors.flow_rate_fert_fs400a_lpm);
  cJSON_AddNumberToObject(s_obj, "totalLitersFertFs400a",
                          sensors.total_liters_fert_fs400a);
  cJSON_AddNumberToObject(s_obj, "totalPulsesFertFs400a",
                          (double)sensors.total_pulses_fert_fs400a);

  /* Backward compatibility aliases */
  cJSON_AddNumberToObject(s_obj, "flowYfb1Lpm", sensors.flow_rate_raw_zjb1_lpm);
  cJSON_AddNumberToObject(s_obj, "totalLitersYfb1",
                          sensors.total_liters_raw_zjb1);
  cJSON_AddNumberToObject(s_obj, "flowFs400aLpm",
                          sensors.flow_rate_fert_fs400a_lpm);
  cJSON_AddBoolToObject(s_obj, "floatLowerOk", sensors.float_lower_ok);
  cJSON_AddNumberToObject(s_obj, "floatLowerRawPin",
                          (double)gpio_get_level(PIN_IN_FLOAT_LOWER));
  cJSON_AddNumberToObject(s_obj, "floatLowerGpio", (double)PIN_IN_FLOAT_LOWER);
  cJSON_AddBoolToObject(s_obj, "floatLowerGh2Ok", sensors.float_lower_gh2_ok);
  cJSON_AddNumberToObject(s_obj, "floatLowerGh2RawPin",
                          (double)gpio_get_level(PIN_IN_FLOAT_LOWER_GH2));
  cJSON_AddNumberToObject(s_obj, "floatLowerGh2Gpio",
                          (double)PIN_IN_FLOAT_LOWER_GH2);
  cJSON_AddNumberToObject(s_obj, "gpio10Raw", (double)gpio_get_level(10));
  cJSON_AddNumberToObject(s_obj, "gpio16Raw", (double)gpio_get_level(16));
  cJSON_AddNumberToObject(s_obj, "gpio38Raw", (double)gpio_get_level(38));
  cJSON_AddBoolToObject(s_obj, "tamperLoopOk", sensors.tamper_loop_ok);

  cJSON *storage = cJSON_AddObjectToObject(root, "storage");
  cJSON_AddNumberToObject(storage, "freeHeap",
                          (double)esp_get_free_heap_size());

  cJSON *safety = cJSON_AddObjectToObject(root, "safety");
  cJSON_AddBoolToObject(safety, "emergencyStopped",
                        actuator_hal_is_emergency_stopped());
  bool tamper_latched = safety_monitor_is_tamper_latched();
  cJSON_AddBoolToObject(safety, "tamperLoopOk", sensors.tamper_loop_ok);
  cJSON_AddBoolToObject(safety, "tamperLatched", tamper_latched);
  const char *tamper_state_str = !sensors.tamper_loop_ok ? "TAMPER OPEN"
                                 : tamper_latched        ? "TAMPER LATCHED"
                                                         : "TAMPER OK";
  cJSON_AddStringToObject(safety, "tamperState", tamper_state_str);

  cJSON *alarms_summary = alarm_mgr_get_summary_json();
  if (alarms_summary) {
    cJSON_AddItemToObject(root, "alarms", alarms_summary);
  }

  cJSON_AddNullToObject(root, "cropCycle");
  cJSON_AddObjectToObject(root, "queue");
  cJSON_AddObjectToObject(root, "sync");

  return http_send_enveloped_response(req, 200, NULL, root);
}

esp_err_t handler_get_inventory(httpd_req_t *req) {
  const system_storage_state_t *st = storage_mgr_get_state();
  cJSON *root = cJSON_CreateObject();
  cJSON_AddStringToObject(root, "deviceId", st->device_id);
  if (st->complex_id[0])
    cJSON_AddStringToObject(root, "complexId", st->complex_id);
  else
    cJSON_AddNullToObject(root, "complexId");
  cJSON_AddNumberToObject(root, "inventoryVersion", 1);

  cJSON *components = cJSON_AddArrayToObject(root, "components");
  size_t count = hardware_registry_get_count();
  for (size_t i = 0; i < count; i++) {
    hw_component_info_t info;
    if (hardware_registry_get_by_index(i, &info) == ESP_OK) {
      cJSON *item = cJSON_CreateObject();
      cJSON_AddStringToObject(item, "componentId", info.component_id);
      cJSON_AddStringToObject(item, "supportedTypeId", info.supported_type_id);
      cJSON_AddStringToObject(item, "name", info.name);

      const char *life_str = "REGISTERED";
      switch (info.lifecycle_state) {
      case HW_LIFECYCLE_REGISTERED:
        life_str = "REGISTERED";
        break;
      case HW_LIFECYCLE_NOT_COMMISSIONED:
        life_str = "NOT_COMMISSIONED";
        break;
      case HW_LIFECYCLE_COMMISSIONED:
        life_str = "COMMISSIONED";
        break;
      case HW_LIFECYCLE_ENABLED:
        life_str = "ENABLED";
        break;
      case HW_LIFECYCLE_DISABLED:
        life_str = "DISABLED";
        break;
      case HW_LIFECYCLE_FAULTED:
        life_str = "FAULTED";
        break;
      case HW_LIFECYCLE_REMOVED:
        life_str = "REMOVED";
        break;
      }
      cJSON_AddStringToObject(item, "lifecycleState", life_str);

      const char *dep_str = "UNKNOWN";
      switch (info.deployment_status) {
      case HW_DEPLOYMENT_PENDING:
        dep_str = "PENDING";
        break;
      case HW_DEPLOYMENT_APPLIED:
        dep_str = "APPLIED";
        break;
      case HW_DEPLOYMENT_FAILED:
        dep_str = "FAILED";
        break;
      case HW_DEPLOYMENT_UNKNOWN:
        dep_str = "UNKNOWN";
        break;
      }
      cJSON_AddStringToObject(item, "deploymentStatus", dep_str);

      if (strlen(info.assignment.complex_id) > 0) {
        cJSON *assignment = cJSON_AddObjectToObject(item, "assignment");
        cJSON_AddStringToObject(assignment, "complexId",
                                info.assignment.complex_id);
        if (strlen(info.assignment.gh_id) > 0) {
          cJSON_AddStringToObject(assignment, "ghId", info.assignment.gh_id);
        } else {
          cJSON_AddNullToObject(assignment, "ghId");
        }
      } else {
        cJSON_AddNullToObject(item, "assignment");
      }

      cJSON *wiring = cJSON_AddObjectToObject(item, "wiring");
      const char *iface_str = "VIRTUAL";
      switch (info.wiring.interface) {
      case HW_INTERFACE_GPIO:
        iface_str = "GPIO";
        break;
      case HW_INTERFACE_I2C:
        iface_str = "I2C";
        break;
      case HW_INTERFACE_UART:
        iface_str = "UART";
        break;
      case HW_INTERFACE_SPI:
        iface_str = "SPI";
        break;
      case HW_INTERFACE_ONE_WIRE:
        iface_str = "ONE_WIRE";
        break;
      case HW_INTERFACE_ANALOG:
        iface_str = "ANALOG";
        break;
      case HW_INTERFACE_VIRTUAL:
        iface_str = "VIRTUAL";
        break;
      }
      cJSON_AddStringToObject(wiring, "interface", iface_str);
      if (info.wiring.gpio >= 0)
        cJSON_AddNumberToObject(wiring, "gpio", info.wiring.gpio);
      if (info.wiring.channel >= 0)
        cJSON_AddNumberToObject(wiring, "channel", info.wiring.channel);
      if (strlen(info.wiring.address) > 0)
        cJSON_AddStringToObject(wiring, "address", info.wiring.address);
      if (strlen(info.wiring.port) > 0)
        cJSON_AddStringToObject(wiring, "port", info.wiring.port);
      if (strlen(info.wiring.polarity) > 0)
        cJSON_AddStringToObject(wiring, "polarity", info.wiring.polarity);

      cJSON *params = cJSON_Parse(info.parameters_json);
      if (params) {
        cJSON_AddItemToObject(item, "parameters", params);
      } else {
        cJSON_AddObjectToObject(item, "parameters");
      }

      if (strlen(info.role) > 0)
        cJSON_AddStringToObject(item, "role", info.role);
      if (strlen(info.resource_id) > 0)
        cJSON_AddStringToObject(item, "resourceId", info.resource_id);

      cJSON_AddItemToArray(components, item);
    }
  }

  return http_send_enveloped_response(req, 200, NULL, root);
}

esp_err_t handler_post_device_bind(httpd_req_t *req) {
  if (http_check_auth(req) != ESP_OK)
    return ESP_OK;
  cJSON *body = NULL;
  esp_err_t err = http_parse_json_body(req, &body);
  if (err != ESP_OK || !body)
    return http_send_error(req, 422, "VALIDATION_FAILED",
                           "Invalid JSON payload", NULL);
  char req_id[64] = {0};
  cJSON *rq = cJSON_GetObjectItem(body, "requestId");
  if (rq && cJSON_IsString(rq) && rq->valuestring) {
    strncpy(req_id, rq->valuestring, sizeof(req_id) - 1);
  }
  const char *p_req_id = req_id[0] ? req_id : NULL;

  cJSON *payload = cJSON_GetObjectItem(body, "payload");
  cJSON *did = payload ? cJSON_GetObjectItem(payload, "deviceId") : NULL;
  cJSON *cid = payload ? cJSON_GetObjectItem(payload, "complexId") : NULL;
  const system_storage_state_t *st = storage_mgr_get_state();
  if (!payload || !cJSON_IsObject(payload) || !did || !cJSON_IsString(did) ||
      !did->valuestring[0] || !cid || !cJSON_IsString(cid) ||
      !cid->valuestring[0]) {
    cJSON_Delete(body);
    return http_send_error(
        req, 422, "BINDING_INVALID",
        "payload.deviceId and payload.complexId are required.", p_req_id);
  }
  if (strlen(cid->valuestring) >= sizeof(st->complex_id)) {
    cJSON_Delete(body);
    return http_send_error(req, 422, "BINDING_INVALID",
                           "Complex ID is too long.", p_req_id);
  }
  if (strcmp(st->device_id, did->valuestring) != 0) {
    cJSON_Delete(body);
    return http_send_error(
        req, 409, "DEVICE_ID_MISMATCH",
        "Binding request deviceId does not match this controller.", p_req_id);
  }
  if (st->complex_id[0] && strcmp(st->complex_id, cid->valuestring) != 0) {
    cJSON_Delete(body);
    return http_send_error(
        req, 409, "CONTROLLER_ALREADY_BOUND",
        "Controller is already bound to a different Complex.", p_req_id);
  }
  err = storage_mgr_bind_complex(cid->valuestring);
  cJSON_Delete(body);
  if (err != ESP_OK) {
    int status = err == ESP_ERR_INVALID_STATE ? 409 : 503;
    return http_send_error(
        req, status,
        status == 409 ? "CONTROLLER_ALREADY_BOUND" : "BINDING_PERSIST_FAILED",
        status == 409 ? "Controller is already bound to a different Complex."
                      : "Could not persist Complex binding safely.",
        p_req_id);
  }
  (void)topology_pool_bind_complex(st->complex_id, st->device_id);
  network_mgr_refresh_identity();
  cJSON *root = cJSON_CreateObject();
  cJSON_AddStringToObject(root, "deviceId", st->device_id);
  cJSON_AddStringToObject(root, "complexId", st->complex_id);
  cJSON_AddStringToObject(root, "bindingState", "BOUND");
  cJSON_AddStringToObject(root, "hostname", network_mgr_get_hostname());
  return http_send_enveloped_response(req, 200, p_req_id, root);
}

esp_err_t handler_post_device_retire(httpd_req_t *req) {
  if (http_check_auth(req) != ESP_OK)
    return ESP_OK;
  cJSON *body = NULL;
  esp_err_t err = http_parse_json_body(req, &body);
  if (err != ESP_OK || !body)
    return http_send_error(req, 422, "VALIDATION_FAILED",
                           "Invalid JSON payload", NULL);
  char req_id[64] = {0};
  cJSON *rq = cJSON_GetObjectItem(body, "requestId");
  if (rq && cJSON_IsString(rq) && rq->valuestring) {
    strncpy(req_id, rq->valuestring, sizeof(req_id) - 1);
  }
  const char *p_req_id = req_id[0] ? req_id : NULL;

  cJSON *payload = cJSON_GetObjectItem(body, "payload");
  cJSON *cid = payload ? cJSON_GetObjectItem(payload, "complexId") : NULL;
  const system_storage_state_t *st = storage_mgr_get_state();

  /* If device is already UNBOUND, operation is idempotent */
  if (!st->complex_id[0]) {
    cJSON_Delete(body);
    cJSON *root = cJSON_CreateObject();
    cJSON_AddStringToObject(root, "deviceId", st->device_id);
    cJSON_AddNullToObject(root, "complexId");
    cJSON_AddStringToObject(root, "bindingState", "UNBOUND");
    cJSON_AddStringToObject(root, "hostname", network_mgr_get_hostname());
    return http_send_enveloped_response(req, 200, p_req_id, root);
  }

  /* If payload specified complexId, verify it matches currently bound complex
   */
  if (cid && cJSON_IsString(cid) && cid->valuestring[0] &&
      strcmp(st->complex_id, cid->valuestring) != 0) {
    cJSON_Delete(body);
    return http_send_error(req, 409, "DEVICE_COMPLEX_MISMATCH",
                           "Device is bound to a different Complex.", p_req_id);
  }

  /* Retirement sequence:
   * 1. Stop autonomous scheduler
   * 2. Abort any active fertigation batch
   * 3. Safe OFF all actuators
   * 4. Wipe storage via storage_mgr_retire_complex
   * 5. Refresh mDNS identity to UNBOUND
   */
  (void)scheduler_clear_compiled();
  (void)fertigation_mgr_cancel_batch();
  actuator_hal_emergency_stop();

  (void)topology_pool_record_tombstone("COMPLEX", st->complex_id, p_req_id);

  err = storage_mgr_retire_complex(st->complex_id);
  cJSON_Delete(body);
  if (err != ESP_OK) {
    return http_send_error(req, 503, "RETIREMENT_FAILED",
                           "Failed to wipe Complex storage.", p_req_id);
  }

  network_mgr_refresh_identity();

  cJSON *root = cJSON_CreateObject();
  cJSON_AddStringToObject(root, "deviceId", st->device_id);
  cJSON_AddNullToObject(root, "complexId");
  cJSON_AddStringToObject(root, "bindingState", "UNBOUND");
  cJSON_AddStringToObject(root, "hostname", network_mgr_get_hostname());

  char time_str[32];
  time_t now = time(NULL);
  strftime(time_str, sizeof(time_str), "%Y-%m-%dT%H:%M:%SZ", gmtime(&now));
  cJSON_AddStringToObject(root, "retiredAt", time_str);

  return http_send_enveloped_response(req, 200, req_id, root);
}

esp_err_t handler_get_capabilities(httpd_req_t *req) {
  const system_storage_state_t *st = storage_mgr_get_state();
  cJSON *root = cJSON_CreateObject();
  cJSON_AddStringToObject(root, "deviceId", st->device_id);
  cJSON_AddNumberToObject(root, "capabilitiesVersion", 1);

  cJSON *capabilities = cJSON_AddObjectToObject(root, "capabilities");
  cJSON_AddBoolToObject(capabilities, "REST_API_V1", true);
  cJSON_AddBoolToObject(capabilities, "LOCAL_CORS", true);
  cJSON_AddBoolToObject(capabilities, "CROP_CYCLE_ENGINE", true);
  cJSON_AddBoolToObject(capabilities, "STORAGE_NVS_CRC", true);
  cJSON_AddBoolToObject(capabilities, "EVENT_LOGGING", true);
  cJSON_AddBoolToObject(capabilities, "EMERGENCY_STOP", true);

  return http_send_enveloped_response(req, 200, NULL, root);
}

esp_err_t handler_get_topology_capabilities(httpd_req_t *req) {
  cJSON *root = NULL;
  esp_err_t err = topology_capability_build_json(&root);
  if (err != ESP_OK || !root) {
    return http_send_error(req, 503, "TOPOLOGY_UNAVAILABLE",
                           "Active configuration does not expose a usable "
                           "topology/capability graph.",
                           NULL);
  }
  return http_send_enveloped_response(req, 200, NULL, root);
}

esp_err_t handler_get_context(httpd_req_t *req) {
  const system_storage_state_t *st = storage_mgr_get_state();
  if (!st || !st->complex_id[0]) {
    return http_send_error(req, 503, "IDENTITY_UNAVAILABLE",
                           "ESP32 has no configured Complex identity.", NULL);
  }

  cJSON *root = cJSON_CreateObject();
  cJSON *complex_obj = cJSON_AddObjectToObject(root, "complex");
  cJSON_AddStringToObject(complex_obj, "complexId", st->complex_id);
  cJSON_AddStringToObject(complex_obj, "name", st->complex_id);
  cJSON_AddStringToObject(complex_obj, "location",
                          "Configured by active configuration");
  cJSON_AddStringToObject(complex_obj, "status", "ACTIVE");

  cJSON *ghs = cJSON_AddArrayToObject(root, "greenhouses");
  char *cfg_buf = (char *)calloc(1, 16384);
  size_t cfg_len = 0;
  esp_err_t load_err = cfg_buf
                           ? storage_mgr_load_config(cfg_buf, 16384, &cfg_len)
                           : ESP_ERR_NO_MEM;
  if (load_err == ESP_OK && cfg_len > 0) {
    cJSON *cfg = cJSON_ParseWithLength(cfg_buf, cfg_len);
    if (cfg) {
      cJSON *configured = cJSON_GetObjectItem(cfg, "greenhouses");
      if (configured && cJSON_IsArray(configured)) {
        cJSON *gh = NULL;
        cJSON_ArrayForEach(gh, configured) {
          if (!gh || !cJSON_IsObject(gh))
            continue;
          cJSON *gh_id = cJSON_GetObjectItem(gh, "ghId");
          if (!gh_id || !cJSON_IsString(gh_id) || !gh_id->valuestring[0])
            continue;
          cJSON *out = cJSON_CreateObject();
          cJSON_AddStringToObject(out, "ghId", gh_id->valuestring);
          cJSON_AddStringToObject(out, "complexId", st->complex_id);
          cJSON *name = cJSON_GetObjectItem(gh, "name");
          if (name && cJSON_IsString(name) && name->valuestring[0])
            cJSON_AddStringToObject(out, "name", name->valuestring);
          else
            cJSON_AddStringToObject(out, "name", gh_id->valuestring);
          cJSON *status = cJSON_GetObjectItem(gh, "status");
          if (status && cJSON_IsString(status) && status->valuestring[0])
            cJSON_AddStringToObject(out, "status", status->valuestring);
          else
            cJSON_AddStringToObject(out, "status", "ACTIVE");
          cJSON_AddItemToArray(ghs, out);
        }
      }
      cJSON_Delete(cfg);
    }
  }
  free(cfg_buf);

  cJSON_AddNumberToObject(root, "configurationVersion", st->config_version);
  cJSON_AddStringToObject(root, "deviceId", st->device_id);
  return http_send_enveloped_response(req, 200, NULL, root);
}

static char s_last_synchronized_at[36] = {0};

static bool parse_iso8601_time(const char *str, struct tm *out_tm,
                               time_t *out_time) {
  if (!str || !out_tm)
    return false;
  memset(out_tm, 0, sizeof(struct tm));

  int year = 0, mon = 0, day = 0, hour = 0, min = 0, sec = 0;
  int matches =
      sscanf(str, "%d-%d-%dT%d:%d:%d", &year, &mon, &day, &hour, &min, &sec);
  if (matches < 6) {
    matches =
        sscanf(str, "%d-%d-%d %d:%d:%d", &year, &mon, &day, &hour, &min, &sec);
    if (matches < 6)
      return false;
  }

  out_tm->tm_year = year - 1900;
  out_tm->tm_mon = mon - 1;
  out_tm->tm_mday = day;
  out_tm->tm_hour = hour;
  out_tm->tm_min = min;
  out_tm->tm_sec = sec;
  out_tm->tm_isdst = -1;

  time_t t = mktime(out_tm);
  if (t == (time_t)-1)
    return false;

  if (out_time) {
    *out_time = t;
  }
  return true;
}

static const char *resolve_posix_tz(const char *tz) {
  if (!tz || !tz[0])
    return "WIB-7";
  if (strcmp(tz, "Asia/Jakarta") == 0 || strcmp(tz, "WIB") == 0 ||
      strcmp(tz, "UTC+7") == 0 || strcmp(tz, "GMT+7") == 0) {
    return "WIB-7";
  }
  if (strcmp(tz, "Asia/Makassar") == 0 || strcmp(tz, "WITA") == 0 ||
      strcmp(tz, "UTC+8") == 0 || strcmp(tz, "GMT+8") == 0) {
    return "WITA-8";
  }
  if (strcmp(tz, "Asia/Jayapura") == 0 || strcmp(tz, "WIT") == 0 ||
      strcmp(tz, "UTC+9") == 0 || strcmp(tz, "GMT+9") == 0) {
    return "WIT-9";
  }
  if (strcmp(tz, "UTC") == 0 || strcmp(tz, "GMT") == 0) {
    return "UTC0";
  }
  if (strchr(tz, '-') || strchr(tz, '+')) {
    return tz;
  }
  return "WIB-7";
}

esp_err_t handler_get_clock(httpd_req_t *req) {
  cJSON *root = cJSON_CreateObject();
  time_t now = time(NULL);

  char utc_str[36];
  struct tm ti_utc;
  gmtime_r(&now, &ti_utc);
  strftime(utc_str, sizeof(utc_str), "%Y-%m-%dT%H:%M:%SZ", &ti_utc);

  char local_str[36];
  struct tm ti_local;
  localtime_r(&now, &ti_local);
  strftime(local_str, sizeof(local_str), "%Y-%m-%dT%H:%M:%S", &ti_local);

  cJSON_AddStringToObject(root, "deviceTimestamp", local_str);
  cJSON_AddStringToObject(root, "currentUtc", utc_str);
  cJSON_AddStringToObject(root, "currentLocal", local_str);
  cJSON_AddStringToObject(root, "timezone", "Asia/Jakarta");
  if (s_last_synchronized_at[0]) {
    cJSON_AddStringToObject(root, "synchronizedAt", s_last_synchronized_at);
  } else {
    cJSON_AddNullToObject(root, "synchronizedAt");
  }
  cJSON_AddBoolToObject(root, "rtcAvailable", rtc_ds3231_is_available());
  cJSON_AddBoolToObject(root, "synced", true);

  return http_send_enveloped_response(req, 200, NULL, root);
}

esp_err_t handler_post_clock_sync(httpd_req_t *req) {
  if (http_check_auth(req) != ESP_OK) {
    return ESP_OK; // Response already sent
  }
  cJSON *body = NULL;
  esp_err_t err = http_parse_json_body(req, &body);
  if (err != ESP_OK || !body) {
    return http_send_error(req, 422, "VALIDATION_FAILED",
                           "Invalid JSON payload", NULL);
  }

  char req_id[64] = {0};
  cJSON *rq = cJSON_GetObjectItem(body, "requestId");
  if (rq && cJSON_IsString(rq) && rq->valuestring) {
    strncpy(req_id, rq->valuestring, sizeof(req_id) - 1);
  }
  const char *p_req_id = req_id[0] ? req_id : NULL;

  cJSON *payload = cJSON_GetObjectItem(body, "payload");
  if (!payload) {
    cJSON_Delete(body);
    return http_send_error(req, 422, "VALIDATION_FAILED",
                           "Missing payload envelope", p_req_id);
  }

  cJSON *ts = cJSON_GetObjectItem(payload, "timestamp");
  if (!ts || !cJSON_IsString(ts)) {
    cJSON_Delete(body);
    return http_send_error(req, 422, "VALIDATION_FAILED",
                           "timestamp string is required in payload", p_req_id);
  }

  const char *tz = "Asia/Jakarta";
  cJSON *tz_item = cJSON_GetObjectItem(payload, "timezone");
  if (tz_item && cJSON_IsString(tz_item))
    tz = tz_item->valuestring;

  // Apply resolved POSIX timezone to ESP32 runtime
  const char *posix_tz = resolve_posix_tz(tz);
  setenv("TZ", posix_tz, 1);
  tzset();

  struct tm tm_target = {0};
  time_t epoch_target = 0;
  if (!parse_iso8601_time(ts->valuestring, &tm_target, &epoch_target)) {
    cJSON_Delete(body);
    return http_send_error(req, 422, "VALIDATION_FAILED",
                           "Invalid ISO-8601 timestamp format", p_req_id);
  }

  bool rtc_ok = false;
  if (rtc_ds3231_is_available()) {
    esp_err_t rtc_err = rtc_ds3231_set_time(&tm_target);
    if (rtc_err == ESP_OK) {
      rtc_ok = true;
      ESP_LOGI("CLOCK",
               "Hardware DS3231 RTC synchronized to local: %s (TZ: %s)",
               ts->valuestring, posix_tz);
    } else {
      ESP_LOGW("CLOCK", "Failed writing to DS3231: %s",
               esp_err_to_name(rtc_err));
    }
  } else {
    ESP_LOGW(
        "CLOCK",
        "DS3231 hardware RTC unavailable; updating system POSIX time only");
  }

  // Update ESP32 system POSIX time immediately
  struct timeval tv = {.tv_sec = epoch_target, .tv_usec = 0};
  settimeofday(&tv, NULL);
  (void)scheduler_trigger_daily_now();

  // Record last sync ISO timestamp
  strncpy(s_last_synchronized_at, ts->valuestring,
          sizeof(s_last_synchronized_at) - 1);

  char utc_str[36];
  struct tm ti_utc;
  gmtime_r(&epoch_target, &ti_utc);
  strftime(utc_str, sizeof(utc_str), "%Y-%m-%dT%H:%M:%SZ", &ti_utc);

  char local_str[36];
  struct tm ti_local;
  localtime_r(&epoch_target, &ti_local);
  strftime(local_str, sizeof(local_str), "%Y-%m-%dT%H:%M:%S", &ti_local);

  cJSON *root = cJSON_CreateObject();
  cJSON_AddStringToObject(root, "deviceTimestamp", local_str);
  cJSON_AddStringToObject(root, "currentUtc", utc_str);
  cJSON_AddStringToObject(root, "currentLocal", local_str);
  cJSON_AddStringToObject(root, "timezone", tz);
  cJSON_AddStringToObject(root, "synchronizedAt", s_last_synchronized_at);
  cJSON_AddBoolToObject(root, "rtcAvailable",
                        rtc_ok || rtc_ds3231_is_available());
  cJSON_AddBoolToObject(root, "synced", true);

  cJSON_Delete(body);
  return http_send_enveloped_response(req, 200, p_req_id, root);
}

esp_err_t handler_get_topology_pool(httpd_req_t *req) {
  char *json_str = NULL;
  esp_err_t err = topology_pool_get_json(&json_str);
  if (err != ESP_OK || !json_str) {
    return http_send_error(req, 500, "POOL_READ_FAILED",
                           "Could not read topology pool.", NULL);
  }
  cJSON *parsed = cJSON_Parse(json_str);
  free(json_str);
  if (!parsed) {
    return http_send_error(req, 500, "POOL_CORRUPTED",
                           "Topology pool JSON corrupted.", NULL);
  }
  return http_send_enveloped_response(req, 200, NULL, parsed);
}

esp_err_t handler_get_topology_pool_meta(httpd_req_t *req) {
  char *json_str = NULL;
  esp_err_t err = topology_pool_get_meta_json(&json_str);
  if (err != ESP_OK || !json_str) {
    return http_send_error(req, 500, "POOL_READ_FAILED",
                           "Could not read topology pool metadata.", NULL);
  }
  cJSON *parsed = cJSON_Parse(json_str);
  free(json_str);
  if (!parsed) {
    return http_send_error(req, 500, "POOL_CORRUPTED",
                           "Topology pool metadata corrupted.", NULL);
  }
  return http_send_enveloped_response(req, 200, NULL, parsed);
}

esp_err_t handler_post_topology_pool_sync(httpd_req_t *req) {
  // Peer auth: topology-pool /sync requires Bearer token (provisioned via
  // /setup). Public API auth (http_check_auth) is a no-op per PRD-NET-001.
  if (http_check_auth_peer(req) != ESP_OK)
    return ESP_OK;
  cJSON *body = NULL;
  esp_err_t err = http_parse_json_body(req, &body);
  if (err != ESP_OK || !body) {
    return http_send_error(req, 422, "VALIDATION_FAILED",
                           "Invalid JSON payload", NULL);
  }
  char req_id[64] = {0};
  cJSON *rq = cJSON_GetObjectItem(body, "requestId");
  if (rq && cJSON_IsString(rq) && rq->valuestring) {
    strncpy(req_id, rq->valuestring, sizeof(req_id) - 1);
  }
  const char *p_req_id = req_id[0] ? req_id : NULL;

  cJSON *pool_item = cJSON_GetObjectItem(body, "pool");
  cJSON *target_pool =
      (pool_item && cJSON_IsObject(pool_item)) ? pool_item : body;

  cJSON *result = NULL;
  err = topology_pool_reconcile_peer(target_pool, &result);
  cJSON_Delete(body);
  if (err == ESP_ERR_INVALID_VERSION) {
    return http_send_error(req, 422, TOPOLOGY_ERR_CONTRACT_MISMATCH,
                           "Topology contract mismatch.", p_req_id);
  }
  if (err == ESP_ERR_INVALID_STATE) {
    return http_send_error(req, 409, TOPOLOGY_ERR_OWNER_CONFLICT,
                           "Topology owner conflict.", p_req_id);
  }
  if (err != ESP_OK || !result) {
    return http_send_error(req, 500, "SYNC_FAILED",
                           "Failed to reconcile topology pool.", p_req_id);
  }
  return http_send_enveloped_response(req, 200, p_req_id, result);
}

esp_err_t handler_post_topology_pool_mutate(httpd_req_t *req) {
  // Per PRD-NET-001 (Zero-Friction Local Operations):
  // UI on local LAN operates without mandatory Bearer token.
  // If Authorization header is provided, validate it; otherwise permit LAN
  // mutation.
  char auth_buf[16];
  if (httpd_req_get_hdr_value_str(req, "Authorization", auth_buf,
                                  sizeof(auth_buf)) == ESP_OK) {
    if (http_check_auth_peer(req) != ESP_OK)
      return ESP_OK;
  }
  cJSON *body = NULL;
  esp_err_t err = http_parse_json_body(req, &body);
  if (err != ESP_OK || !body) {
    return http_send_error(req, 422, "VALIDATION_FAILED",
                           "Invalid JSON payload", NULL);
  }
  char req_id[64] = {0};
  cJSON *rq = cJSON_GetObjectItem(body, "requestId");
  if (rq && cJSON_IsString(rq) && rq->valuestring) {
    strncpy(req_id, rq->valuestring, sizeof(req_id) - 1);
  }
  const char *p_req_id = req_id[0] ? req_id : NULL;

  cJSON *mutation = cJSON_GetObjectItem(body, "payload");
  if (!mutation || !cJSON_IsObject(mutation))
    mutation = body;

  cJSON *result = NULL;
  err = topology_pool_apply_mutation(mutation, &result);
  cJSON_Delete(body);
  if (err == ESP_ERR_INVALID_VERSION) {
    return http_send_error(req, 409, TOPOLOGY_ERR_REVISION_CONFLICT,
                           "Topology revision conflict.", p_req_id);
  }
  if (err == ESP_ERR_INVALID_STATE) {
    return http_send_error(req, 409, TOPOLOGY_ERR_ENTITY_TOMBSTONED,
                           "Entity is tombstoned or conflict.", p_req_id);
  }
  if (err == ESP_ERR_INVALID_ARG) {
    return http_send_error(req, 422, "VALIDATION_FAILED",
                           "Invalid mutation parameters.", p_req_id);
  }
  if (err != ESP_OK || !result) {
    return http_send_error(req, 500, "MUTATION_FAILED",
                           "Failed to apply topology mutation.", p_req_id);
  }
  return http_send_enveloped_response(req, 200, p_req_id, result);
}

esp_err_t handler_get_well_pump(httpd_req_t *req) {
  well_pump_status_t st;
  if (well_pump_get_status(&st) != ESP_OK) {
    return http_send_error(req, 500, "WELL_PUMP_ERROR",
                           "Failed to retrieve Well Pump status.", NULL);
  }

  cJSON *data = cJSON_CreateObject();
  cJSON_AddBoolToObject(data, "on", st.on);
  cJSON_AddStringToObject(data, "state", st.on ? "RUNNING" : "STOPPED");
  cJSON_AddBoolToObject(data, "manualActive", st.is_manual_session_active);
  cJSON_AddNumberToObject(data, "maxRuntimeSec", st.max_runtime_sec);
  cJSON_AddNumberToObject(data, "elapsedSec", st.elapsed_sec);
  cJSON_AddNumberToObject(data, "remainingSec", st.remaining_sec);
  cJSON_AddStringToObject(data, "stopReason", st.stop_reason);
  cJSON_AddStringToObject(data, "activeScheduleId", st.active_schedule_id);
  cJSON_AddStringToObject(data, "source", st.source);

  char next_buf[16] = {0};
  time_t now_clk;
  time(&now_clk);
  if (scheduler_get_well_pump_next_schedule(now_clk, next_buf,
                                            sizeof(next_buf))) {
    cJSON_AddStringToObject(data, "nextSchedule", next_buf);
  } else {
    cJSON_AddNullToObject(data, "nextSchedule");
  }

  return http_send_enveloped_response(req, 200, NULL, data);
}

static const char *get_json_str(cJSON *obj, const char *key) {
  cJSON *v = obj ? cJSON_GetObjectItem(obj, key) : NULL;
  return (v && cJSON_IsString(v)) ? v->valuestring : NULL;
}

esp_err_t handler_post_well_pump(httpd_req_t *req) {
  cJSON *body = NULL;
  esp_err_t err = http_parse_json_body(req, &body);
  if (err != ESP_OK || !body) {
    return http_send_error(req, 422, "VALIDATION_FAILED",
                           "Invalid JSON payload.", NULL);
  }

  cJSON *payload = cJSON_GetObjectItem(body, "payload");
  cJSON *target = (payload && cJSON_IsObject(payload)) ? payload : body;

  cJSON *on_item = cJSON_GetObjectItem(target, "on");
  const char *action_str = get_json_str(target, "action");
  if (on_item && cJSON_IsBool(on_item)) {
    if (cJSON_IsTrue(on_item)) {
      cJSON *dur_item = cJSON_GetObjectItem(target, "durationSeconds");
      if (!dur_item) {
        dur_item = cJSON_GetObjectItem(target, "duration_seconds");
      }
      if (!dur_item) {
        dur_item = cJSON_GetObjectItem(target, "durationMinutes");
      }
      uint32_t dur = WELL_PUMP_DEFAULT_WEB_MANUAL_RUNTIME_SEC;
      if (dur_item && cJSON_IsNumber(dur_item)) {
        if (dur_item->string &&
            strcmp(dur_item->string, "durationMinutes") == 0) {
          dur = (uint32_t)(dur_item->valuedouble * 60.0);
        } else {
          dur = (uint32_t)dur_item->valuedouble;
        }
      }
      well_pump_manual_start(dur);
    } else {
      well_pump_manual_stop("OPERATOR_OFF");
    }
  } else if (action_str) {
    if (strcasecmp(action_str, "START") == 0 ||
        strcasecmp(action_str, "ON") == 0) {
      cJSON *dur_item = cJSON_GetObjectItem(target, "durationSeconds");
      if (!dur_item) {
        dur_item = cJSON_GetObjectItem(target, "duration_seconds");
      }
      if (!dur_item) {
        dur_item = cJSON_GetObjectItem(target, "durationMinutes");
      }
      uint32_t dur = WELL_PUMP_DEFAULT_WEB_MANUAL_RUNTIME_SEC;
      if (dur_item && cJSON_IsNumber(dur_item)) {
        if (dur_item->string &&
            strcmp(dur_item->string, "durationMinutes") == 0) {
          dur = (uint32_t)(dur_item->valuedouble * 60.0);
        } else {
          dur = (uint32_t)dur_item->valuedouble;
        }
      }
      well_pump_manual_start(dur);
    } else if (strcasecmp(action_str, "STOP") == 0 ||
               strcasecmp(action_str, "OFF") == 0) {
      well_pump_manual_stop("OPERATOR_OFF");
    }
  }

  cJSON_Delete(body);
  return handler_get_well_pump(req);
}

esp_err_t handler_get_well_pump_logs(httpd_req_t *req) {
  if (http_check_auth(req) != ESP_OK)
    return ESP_OK;

  int cursor = 0;
  int limit = WELL_PUMP_LOG_MAX_BATCH_LIMIT;

  size_t qlen = httpd_req_get_url_query_len(req);
  if (qlen > 0 && qlen < 256) {
    char qbuf[256];
    if (httpd_req_get_url_query_str(req, qbuf, sizeof(qbuf)) == ESP_OK) {
      char val[32];
      if (httpd_query_key_value(qbuf, "cursor", val, sizeof(val)) == ESP_OK) {
        cursor = atoi(val);
      }
      if (httpd_query_key_value(qbuf, "limit", val, sizeof(val)) == ESP_OK) {
        limit = atoi(val);
      }
    }
  }

  cJSON *data = well_pump_logger_get_logs_json(cursor, limit);
  return http_send_enveloped_response(req, 200, NULL, data);
}

esp_err_t handler_post_sensor_retry(httpd_req_t *req) {
  if (http_check_auth(req) != ESP_OK)
    return ESP_OK;
  const char *uri = req->uri;
  const char *prefix = "/api/v1/sensors/";
  const char *p = strstr(uri, prefix);
  if (!p)
    return http_send_error(req, 422, "VALIDATION_FAILED", "Invalid sensor path",
                           NULL);
  p += strlen(prefix);
  const char *suffix = "/retry";
  const char *end = strstr(p, suffix);
  if (!end)
    return http_send_error(req, 422, "VALIDATION_FAILED",
                           "Missing /retry suffix", NULL);

  char sensor_id[64] = {0};
  size_t len = (size_t)(end - p);
  if (len >= sizeof(sensor_id))
    len = sizeof(sensor_id) - 1;
  memcpy(sensor_id, p, len);
  sensor_id[len] = '\0';

  if (!sensor_id[0]) {
    return http_send_error(req, 422, "SENSOR_ID_REQUIRED",
                           "Sensor ID is required", NULL);
  }

  if (!sensor_hal_is_retry_eligible(sensor_id)) {
    return http_send_error(
        req, 422, "SENSOR_OUT_OF_SCOPE",
        "Sensor is not eligible for sensor_retry_max10 protocol", NULL);
  }

  esp_err_t err = sensor_hal_manual_retry(sensor_id);
  if (err == ESP_ERR_INVALID_STATE) {
    return http_send_error(req, 409, "RETRY_IN_PROGRESS",
                           "Retry already in progress for this sensor", NULL);
  }
  if (err == ESP_ERR_NOT_FOUND) {
    return http_send_error(req, 404, "NOT_FOUND", "Sensor not found", NULL);
  }
  if (err != ESP_OK) {
    return http_send_error(req, 500, "INTERNAL_ERROR",
                           "Failed to initiate manual retry", NULL);
  }

  cJSON *root = cJSON_CreateObject();
  cJSON_AddStringToObject(root, "sensorId", sensor_id);
  cJSON_AddStringToObject(root, "status", "ACCEPTED");
  cJSON_AddStringToObject(root, "retryState", "RETRYING");
  cJSON_AddNumberToObject(root, "retryCount", 0);
  cJSON_AddNumberToObject(root, "maxRetries", 10);
  cJSON_AddStringToObject(
      root, "message",
      "Manual sensor retry accepted; new acquisition episode started.");
  return http_send_enveloped_response(req, 200, NULL, root);
}
