#include "hal/hardware_registry.h"
#include "services/topology_pool.h"
#include "cJSON.h"
#include "config/pin_config.h"
#include "driver/spi_master.h"
#include "esp_attr.h"
#include "esp_log.h"
#include "hal/button_hal.h"
#include "storage/storage_mgr.h"
#include <stdio.h>
#include <string.h>

static const char *TAG = "HW_REGISTRY";

#define MAX_HW_COMPONENTS 32

static EXT_RAM_BSS_ATTR hw_component_info_t
    s_active_components[MAX_HW_COMPONENTS];
static size_t s_active_count = 0;

static bool parse_lifecycle(const char *state, hw_lifecycle_state_t *out) {
  if (!state || !out)
    return false;
  if (strcmp(state, "REGISTERED") == 0)
    *out = HW_LIFECYCLE_REGISTERED;
  else if (strcmp(state, "NOT_COMMISSIONED") == 0)
    *out = HW_LIFECYCLE_NOT_COMMISSIONED;
  else if (strcmp(state, "COMMISSIONED") == 0)
    *out = HW_LIFECYCLE_COMMISSIONED;
  else if (strcmp(state, "ENABLED") == 0)
    *out = HW_LIFECYCLE_ENABLED;
  else if (strcmp(state, "DISABLED") == 0)
    *out = HW_LIFECYCLE_DISABLED;
  else if (strcmp(state, "FAULTED") == 0)
    *out = HW_LIFECYCLE_FAULTED;
  else if (strcmp(state, "REMOVED") == 0)
    *out = HW_LIFECYCLE_REMOVED;
  else
    return false;
  return true;
}

static bool parse_deployment(const char *status, hw_deployment_status_t *out) {
  if (!status || !out)
    return false;
  if (strcmp(status, "PENDING") == 0)
    *out = HW_DEPLOYMENT_PENDING;
  else if (strcmp(status, "APPLIED") == 0)
    *out = HW_DEPLOYMENT_APPLIED;
  else if (strcmp(status, "FAILED") == 0)
    *out = HW_DEPLOYMENT_FAILED;
  else if (strcmp(status, "UNKNOWN") == 0)
    *out = HW_DEPLOYMENT_UNKNOWN;
  else
    return false;
  return true;
}

static bool parse_interface(const char *iface, hw_interface_type_t *out) {
  if (!iface || !out)
    return false;
  if (strcmp(iface, "GPIO") == 0)
    *out = HW_INTERFACE_GPIO;
  else if (strcmp(iface, "I2C") == 0)
    *out = HW_INTERFACE_I2C;
  else if (strcmp(iface, "UART") == 0)
    *out = HW_INTERFACE_UART;
  else if (strcmp(iface, "SPI") == 0)
    *out = HW_INTERFACE_SPI;
  else if (strcmp(iface, "ONE_WIRE") == 0)
    *out = HW_INTERFACE_ONE_WIRE;
  else if (strcmp(iface, "ANALOG") == 0)
    *out = HW_INTERFACE_ANALOG;
  else if (strcmp(iface, "VIRTUAL") == 0)
    *out = HW_INTERFACE_VIRTUAL;
  else
    return false;
  return true;
}

static bool is_string_within(const cJSON *item, size_t max_len) {
  return item && cJSON_IsString(item) && item->valuestring &&
         strlen(item->valuestring) > 0 && strlen(item->valuestring) < max_len;
}

static bool is_nonnegative_integer(const cJSON *item) {
  return item && cJSON_IsNumber(item) && item->valuedouble >= 0.0 &&
         item->valuedouble == (double)item->valueint;
}

static void validation_reason(char *reason, size_t reason_len,
                              const char *msg) {
  if (!reason || reason_len == 0)
    return;
  if (!msg)
    msg = "hardware wiring validation failed";
  strncpy(reason, msg, reason_len - 1);
  reason[reason_len - 1] = '\0';
}

static bool lifecycle_is_operational_text(const char *state) {
  return state &&
         (strcmp(state, "COMMISSIONED") == 0 || strcmp(state, "ENABLED") == 0);
}

static int expected_gpio_for_component(const char *role, const char *type) {
  const char *r = role ? role : "";
  const char *t = type ? type : "";
  if (strcmp(r, "WELL_PUMP") == 0 || strcmp(r, "WATER_PUMP") == 0)
    return PIN_OUT_WELL_PUMP;
  if (strcmp(r, "DIST_PUMP") == 0 || strcmp(r, "DISTRIBUTION_PUMP") == 0 ||
      strcmp(r, "DELIVERY_PUMP") == 0 || strcmp(r, "FERTIGATION_PUMP") == 0)
    return PIN_OUT_DIST_PUMP;
  if (strcmp(r, "RAW_SUBMERSIBLE") == 0 || strcmp(r, "RAW_WATER") == 0 ||
      strcmp(r, "RAW_SUBMERSIBLE_PUMP_1") == 0 ||
      strcmp(r, "RAW_SUBMERSIBLE_PUMP") == 0 || strcmp(r, "PUMP_RAW") == 0)
    return PIN_OUT_RAW_SUBMERSIBLE;
  if (strcmp(r, "DOSING_A") == 0)
    return PIN_OUT_DOSING_A;
  if (strcmp(r, "DOSING_B") == 0)
    return PIN_OUT_DOSING_B;
  /* PRD §8.6 + DYNAMIC_HARDWARE_REGISTRY_ARCHITECTURE.md §3.5 Pathway B:
     Dosing C..G are accepted for I2C PCA9685 expansion. The canonical GPIO
     is only required when interface=GPIO; for interface=I2C the wiring.gpio
     field is optional and the channel field selects the PCA9685 output.
     Returning -1 here for DOSING_C..G means 'no canonical GPIO mapping' —
     the validator allows this when interface=I2C (see
     hardware_registry_validate_component_json). */
  /* Cabinet cooling fan is powered directly from PSU +/- (no MCU GPIO control)
   */
  if (strcmp(r, "DIST_PUMP_GH2") == 0 || strcmp(r, "FERTIGATION_GH2") == 0)
    return PIN_OUT_DIST_PUMP_GH2;
  if (strcmp(r, "BLOWER_FAN") == 0)
    return PIN_OUT_BLOWER_FAN;
  if (strcmp(r, "VALVE_GH1") == 0 || strcmp(r, "SOLENOID_GH1") == 0)
    return PIN_OUT_VALVE_GH1;
  if (strcmp(r, "VALVE_GH2") == 0 || strcmp(r, "SOLENOID_GH2") == 0)
    return PIN_OUT_VALVE_GH2;
  if (strcmp(r, "GH_LIGHT") == 0 || strcmp(r, "LIGHTING") == 0 ||
      strcmp(r, "GH_LIGHTING") == 0)
    return PIN_OUT_GH_LIGHT;
  if (strcmp(r, "MIXING_PUMP") == 0 || strcmp(r, "MIX_PUMP") == 0 ||
      strcmp(r, "MIXING_POND_PUMP") == 0 || strcmp(r, "MIXING_POND_PUMPS") == 0)
    return PIN_OUT_MIXING_PUMP;
  if (strcmp(r, "ERROR_LAMP") == 0 || strcmp(r, "ALARM_LAMP") == 0 ||
      strcmp(r, "ERROR_BEACON") == 0)
    return PIN_OUT_ERROR_LAMP;
  if (strcmp(r, "BUZZER") == 0 || strcmp(r, "ALARM_BUZZER") == 0 ||
      strcmp(t, "active-buzzer") == 0)
    return PIN_OUT_BUZZER;
  if (strcmp(r, "TFT_SWITCH") == 0)
    return PIN_BTN_MODE;
  if (strcmp(r, "WELL_PUMP_TOGGLE") == 0 || strcmp(r, "MANUAL_WELL_PUMP") == 0)
    return PIN_BTN_MANUAL_A;
  if (strcmp(r, "RESERVED") == 0 || strcmp(r, "RESERVED_BUTTON") == 0 ||
      strcmp(r, "BUTTON_4") == 0)
    return PIN_BTN_RESERVED;
  if (strcmp(r, "FLOW_RAW") == 0 || strcmp(r, "RAW_FLOW") == 0 ||
      strcmp(t, "flow-meter-zjb1") == 0)
    return PIN_IN_FLOW_RAW_ZJB1;
  if (strcmp(r, "FLOW_FERT") == 0 || strcmp(r, "DELIVERY_FLOW_SENSOR") == 0 ||
      strcmp(t, "flow-meter-fs400a") == 0)
    return PIN_IN_FLOW_FERT_FS400A;
  if (strcmp(r, "TEMPERATURE") == 0 || strcmp(r, "TEMP") == 0 ||
      strcmp(t, "temperature-ds18b20") == 0)
    return PIN_IN_TEMP_DS18B20;
  if (strcmp(r, "ENVIRONMENT_SENSOR") == 0 || strcmp(r, "SHT31") == 0 ||
      strcmp(r, "DHT22") == 0 || strcmp(t, "sht31-i2c") == 0 ||
      strcmp(t, "dht22-am2302") == 0)
    return -1; /* I2C GY-SHT31 (0x44/0x45 on GPIO 8/9); GPIO 1 is liberated spare */
  if (strcmp(r, "LOWER_FLOAT_GH2") == 0 ||
      (strcmp(r, "LEVEL_SENSOR") == 0 && strcmp(t, "lower-float-gh2") == 0))
    return PIN_IN_FLOAT_LOWER_GH2;
  if (strcmp(r, "LOWER_FLOAT") == 0 ||
      (strcmp(r, "LEVEL_SENSOR") == 0 && strcmp(t, "lower-float") == 0))
    return PIN_IN_FLOAT_LOWER;
  if (strcmp(r, "TAMPER_LOOP") == 0 || strcmp(r, "ANTI_THEFT_LOOP") == 0)
    return PIN_IN_TAMPER_LOOP;
  return -1;
}

static bool expected_role_is_actuator(const char *role) {
  if (!role)
    return false;
  return strcmp(role, "WELL_PUMP") == 0 || strcmp(role, "WATER_PUMP") == 0 ||
         strcmp(role, "DIST_PUMP") == 0 ||
         strcmp(role, "DISTRIBUTION_PUMP") == 0 ||
         strcmp(role, "DELIVERY_PUMP") == 0 ||
         strcmp(role, "FERTIGATION_PUMP") == 0 ||
         strcmp(role, "RAW_SUBMERSIBLE") == 0 ||
         strcmp(role, "RAW_WATER") == 0 || strcmp(role, "DOSING_A") == 0 ||
         strcmp(role, "DOSING_B") == 0 || strcmp(role, "DOSING_C") == 0 ||
         strcmp(role, "DOSING_D") == 0 || strcmp(role, "DOSING_E") == 0 ||
         strcmp(role, "DOSING_F") == 0 || strcmp(role, "DOSING_G") == 0 ||
         strcmp(role, "COOLING_FAN") == 0 || strcmp(role, "BLOWER_FAN") == 0 ||
         strcmp(role, "GH_LIGHT") == 0 || strcmp(role, "LIGHTING") == 0 ||
         strcmp(role, "GH_LIGHTING") == 0 || strcmp(role, "MIXING_PUMP") == 0 ||
         strcmp(role, "MIX_PUMP") == 0 || strcmp(role, "ERROR_LAMP") == 0 ||
         strcmp(role, "ALARM_LAMP") == 0 || strcmp(role, "ERROR_BEACON") == 0 ||
         strcmp(role, "BUZZER") == 0 || strcmp(role, "ALARM_BUZZER") == 0;
}

esp_err_t hardware_registry_validate_component_json(const cJSON *component,
                                                    char *reason,
                                                    size_t reason_len) {
  validation_reason(reason, reason_len, NULL);
  if (!component || !cJSON_IsObject(component)) {
    validation_reason(reason, reason_len, "component must be an object");
    return ESP_ERR_INVALID_ARG;
  }

  cJSON *life = cJSON_GetObjectItem(component, "lifecycleState");
  cJSON *type = cJSON_GetObjectItem(component, "supportedTypeId");
  cJSON *role = cJSON_GetObjectItem(component, "role");
  cJSON *wiring = cJSON_GetObjectItem(component, "wiring");
  const char *life_s = cJSON_IsString(life) ? life->valuestring : "";
  const char *type_s = cJSON_IsString(type) ? type->valuestring : "";
  const char *role_s = cJSON_IsString(role) ? role->valuestring : "";
  bool operational = lifecycle_is_operational_text(life_s);

  if (!wiring) {
    if (operational && expected_gpio_for_component(role_s, type_s) >= 0) {
      validation_reason(
          reason, reason_len,
          "operational mapped component requires canonical wiring metadata");
      return ESP_ERR_INVALID_ARG;
    }
    return ESP_OK;
  }
  if (!cJSON_IsObject(wiring)) {
    validation_reason(reason, reason_len, "wiring must be an object");
    return ESP_ERR_INVALID_ARG;
  }

  cJSON *iface = cJSON_GetObjectItem(wiring, "interface");
  const char *iface_s = cJSON_IsString(iface) ? iface->valuestring : "";
  cJSON *gpio = cJSON_GetObjectItem(wiring, "gpio");
  if (gpio) {
    if (!cJSON_IsNumber(gpio) || gpio->valuedouble != (double)gpio->valueint ||
        gpio->valueint < 0 || gpio->valueint > 48) {
      validation_reason(
          reason, reason_len,
          "GPIO must be an integer in the target device range [0,48]");
      return ESP_ERR_INVALID_ARG;
    }
    int g = gpio->valueint;
    if (IS_UNAVAILABLE_GPIO(g)) {
      validation_reason(
          reason, reason_len,
          "GPIO is unavailable/reserved on the authoritative target hardware");
      return ESP_ERR_INVALID_ARG;
    }
    if (strcmp(iface_s, "GPIO") == 0 || strcmp(iface_s, "ANALOG") == 0 ||
        strcmp(iface_s, "ONE_WIRE") == 0) {
      int expected = expected_gpio_for_component(role_s, type_s);
      bool is_configurable = (strcmp(role_s, "ENVIRONMENT_SENSOR") == 0 ||
                              strcmp(type_s, "dht22-am2302") == 0 ||
                              strcmp(role_s, "ALARM_BUZZER") == 0 ||
                              strcmp(type_s, "active-buzzer") == 0);
      if (expected >= 0 && g != expected && !is_configurable) {
        validation_reason(
            reason, reason_len,
            "GPIO deviates from canonical HARDWARE_WIRING_MAP.md");
        return ESP_ERR_INVALID_STATE;
      }
      if (operational && expected < 0 && strcmp(iface_s, "GPIO") == 0) {
        validation_reason(reason, reason_len,
                          "operational GPIO component has no canonical "
                          "physical mapping; pin is unspecified");
        return ESP_ERR_INVALID_STATE;
      }
    }
  } else if (operational && expected_gpio_for_component(role_s, type_s) >= 0 &&
             (strcmp(iface_s, "GPIO") == 0 || strcmp(iface_s, "ANALOG") == 0 ||
              strcmp(iface_s, "ONE_WIRE") == 0)) {
    validation_reason(
        reason, reason_len,
        "operational physical component is missing its canonical GPIO");
    return ESP_ERR_INVALID_ARG;
  }

  /* PRD §8.6 + DYNAMIC_HARDWARE_REGISTRY_ARCHITECTURE.md §3.5 Pathway B:
     Dosing C..G via I2C PCA9685 expansion, PCF8574 4-ch relay expansion (P0..P3),
     and Ambient Lux sensor (BH1750 GY-302). */
  if (strcmp(iface_s, "I2C") == 0 && operational) {
    bool is_i2c_sensor =
        (strcmp(role_s, "LIGHT") == 0 || strcmp(role_s, "LUX") == 0 ||
         strcmp(type_s, "bh1750") == 0 || strcmp(type_s, "sensor-lux-bh1750") == 0 ||
         strcmp(type_s, "gy-302") == 0 ||
         strcmp(role_s, "ENVIRONMENT_SENSOR") == 0 || strcmp(role_s, "SHT31") == 0 ||
         strcmp(role_s, "DHT22") == 0 || strcmp(type_s, "sht31-i2c") == 0 ||
         strcmp(type_s, "dht22-am2302") == 0);
    if (!is_i2c_sensor) {
      cJSON *channel = cJSON_GetObjectItem(wiring, "channel");
      if (!cJSON_IsNumber(channel) || channel->valueint < 0 ||
          channel->valueint > 15) {
        validation_reason(reason, reason_len,
                          "I2C component requires wiring.channel in [0,15]");
        return ESP_ERR_INVALID_ARG;
      }
      bool is_pcf_relay =
          (strcmp(role_s, "WELL_PUMP") == 0 || strcmp(role_s, "WATER_PUMP") == 0 ||
           strcmp(role_s, "DIST_PUMP") == 0 || strcmp(role_s, "DISTRIBUTION_PUMP") == 0 ||
           strcmp(role_s, "DELIVERY_PUMP") == 0 || strcmp(role_s, "FERTIGATION_PUMP") == 0 ||
           strcmp(role_s, "DIST_PUMP_GH2") == 0 || strcmp(role_s, "FERTIGATION_GH2") == 0 ||
           strcmp(role_s, "GH_LIGHT") == 0 || strcmp(role_s, "LIGHTING") == 0 ||
           strcmp(role_s, "GH_LIGHTING") == 0 || strcmp(role_s, "MIXING_PUMP") == 0 ||
           strcmp(role_s, "MIX_PUMP") == 0 || strcmp(role_s, "MIXING_POND_PUMP") == 0 ||
           strcmp(role_s, "BLOWER_FAN") == 0 || strcmp(role_s, "VALVE_GH1") == 0 ||
           strcmp(role_s, "SOLENOID_GH1") == 0 || strcmp(role_s, "VALVE_GH2") == 0 ||
           strcmp(role_s, "SOLENOID_GH2") == 0);
      bool is_dosing_expansion =
          (strcmp(role_s, "DOSING_C") == 0 || strcmp(role_s, "DOSING_D") == 0 ||
           strcmp(role_s, "DOSING_E") == 0 || strcmp(role_s, "DOSING_F") == 0 ||
           strcmp(role_s, "DOSING_G") == 0);
      if (!is_dosing_expansion && !is_pcf_relay) {
        validation_reason(
            reason, reason_len,
            "I2C interface currently supports DOSING_C..G or PCF8574 relay expansion only");
        return ESP_ERR_INVALID_ARG;
      }
    }
  }

  cJSON *pol = cJSON_GetObjectItem(wiring, "polarity");
  if (pol && cJSON_IsString(pol) && expected_role_is_actuator(role_s)) {
    if (strcmp(pol->valuestring, "ACTIVE_LOW") != 0 &&
        strcmp(pol->valuestring, "ACTIVE_HIGH") != 0) {
      validation_reason(reason, reason_len,
                        "actuator polarity must be ACTIVE_LOW or ACTIVE_HIGH");
      return ESP_ERR_INVALID_STATE;
    }
  }
  return ESP_OK;
}

static void safe_copy_str(char *dst, size_t dst_size, const char *src,
                          const char *fallback) {
  if (src && strlen(src) > 0) {
    strncpy(dst, src, dst_size - 1);
    dst[dst_size - 1] = '\0';
  } else if (fallback) {
    strncpy(dst, fallback, dst_size - 1);
    dst[dst_size - 1] = '\0';
  } else {
    dst[0] = '\0';
  }
}

esp_err_t hardware_registry_load_from_json(const char *json_str) {
  if (!json_str)
    return ESP_ERR_INVALID_ARG;

  cJSON *root = cJSON_Parse(json_str);
  if (!root) {
    ESP_LOGE(TAG, "Failed to parse active configuration: invalid JSON syntax");
    return ESP_ERR_INVALID_ARG;
  }

  const system_storage_state_t *storage_state = storage_mgr_get_state();
  cJSON *version = cJSON_GetObjectItem(root, "version");
  cJSON *complex_id = cJSON_GetObjectItem(root, "complexId");
  if (!version || !cJSON_IsNumber(version) || version->valuedouble < 1.0 ||
      version->valuedouble != (double)version->valueint) {
    ESP_LOGE(TAG, "Active configuration missing a valid version");
    cJSON_Delete(root);
    return ESP_ERR_INVALID_ARG;
  }
  if (storage_state && storage_state->config_version != 0 &&
      (uint32_t)version->valueint != storage_state->config_version &&
      (uint32_t)version->valueint != storage_state->candidate_config_version) {
    ESP_LOGE(
        TAG,
        "Active configuration version mismatch: JSON=%lu state=%lu (cand=%lu)",
        (unsigned long)version->valueint,
        (unsigned long)storage_state->config_version,
        (unsigned long)storage_state->candidate_config_version);
    cJSON_Delete(root);
    return ESP_ERR_INVALID_STATE;
  }
  if (!complex_id || !cJSON_IsString(complex_id) ||
      complex_id->valuestring[0] == '\0' ||
      (storage_state && storage_state->complex_id[0] != '\0' &&
       strcmp(complex_id->valuestring, storage_state->complex_id) != 0)) {
    ESP_LOGE(TAG, "Active configuration complexId is missing or does not match "
                  "device assignment");
    cJSON_Delete(root);
    return ESP_ERR_INVALID_STATE;
  }

  cJSON *arr = cJSON_GetObjectItem(root, "components");
  if (!arr || !cJSON_IsArray(arr)) {
    ESP_LOGE(TAG, "Active configuration missing required 'components' array");
    cJSON_Delete(root);
    return ESP_ERR_INVALID_ARG;
  }

  int count = cJSON_GetArraySize(arr);
  if (count < 0 || count > MAX_HW_COMPONENTS) {
    ESP_LOGE(TAG, "Active configuration component count out of bounds: %d",
             count);
    cJSON_Delete(root);
    return ESP_ERR_INVALID_SIZE;
  }

  /* Parse into a temporary registry and commit only after every component
   * passes structural/runtime-binding checks. This prevents a malformed
   * candidate from partially replacing the currently active registry. */
  hw_component_info_t *parsed_components = (hw_component_info_t *)calloc(
      MAX_HW_COMPONENTS, sizeof(hw_component_info_t));
  if (!parsed_components) {
    ESP_LOGE(TAG, "Failed to allocate memory for parsing components");
    cJSON_Delete(root);
    return ESP_ERR_NO_MEM;
  }
  size_t parsed_count = 0;
  esp_err_t err = ESP_OK;

  /* Automatic hardware migration for legacy persisted configurations:
   * Upgrades relays to PCF8574 I2C, DHT22 to GPIO 1, float switch to GPIO 16,
   * detaches conflicting flow meter pin, and registers sensor_lux. */
  bool config_migrated = false;
  for (int i = 0; i < count; ++i) {
    cJSON *item = cJSON_GetArrayItem(arr, i);
    if (!item) continue;
    cJSON *j_id = cJSON_GetObjectItem(item, "componentId");
    if (!j_id || !cJSON_IsString(j_id)) continue;
    const char *cid = j_id->valuestring;
    cJSON *j_wiring = cJSON_GetObjectItem(item, "wiring");

#if USE_PCF8574_RELAYS
    int pcf_chan = -1;
    if (strcmp(cid, "pump_well") == 0) pcf_chan = PCF_PIN_RELAY_CH1;
    else if (strcmp(cid, "pump_dist") == 0 || strcmp(cid, "pump_fert_gh1") == 0) pcf_chan = PCF_PIN_RELAY_CH2;
    else if (strcmp(cid, "pump_dist_gh2") == 0 || strcmp(cid, "pump_fert_gh2") == 0) pcf_chan = PCF_PIN_RELAY_CH3;
    else if (strcmp(cid, "pump_mixing") == 0) pcf_chan = PCF_PIN_RELAY_CH4;
    else if (strcmp(cid, "gh_lighting") == 0) pcf_chan = PCF_PIN_RELAY_CH5;
    else if (strcmp(cid, "fan_blower") == 0 || strcmp(cid, "blower_fan") == 0) pcf_chan = PCF_PIN_RELAY_CH6;
    else if (strcmp(cid, "valve_gh1") == 0 || strcmp(cid, "solenoid_gh1") == 0) pcf_chan = PCF_PIN_RELAY_CH7;
    else if (strcmp(cid, "valve_gh2") == 0 || strcmp(cid, "solenoid_gh2") == 0) pcf_chan = PCF_PIN_RELAY_CH8;

    if (pcf_chan >= 0) {
      if (!j_wiring) {
        j_wiring = cJSON_CreateObject();
        cJSON_AddItemToObject(item, "wiring", j_wiring);
      }
      cJSON *j_iface = cJSON_GetObjectItem(j_wiring, "interface");
      cJSON *j_chan = cJSON_GetObjectItem(j_wiring, "channel");
      if (!j_iface || strcmp(j_iface->valuestring, "I2C") != 0 ||
          !j_chan || !cJSON_IsNumber(j_chan) || j_chan->valueint != pcf_chan) {
        cJSON_DeleteItemFromObject(j_wiring, "interface");
        cJSON_AddStringToObject(j_wiring, "interface", "I2C");
        cJSON_DeleteItemFromObject(j_wiring, "channel");
        cJSON_AddNumberToObject(j_wiring, "channel", pcf_chan);
        cJSON_DeleteItemFromObject(j_wiring, "address");
        cJSON_AddStringToObject(j_wiring, "address", "0x20");
        cJSON_DeleteItemFromObject(j_wiring, "polarity");
        cJSON_AddStringToObject(j_wiring, "polarity", "ACTIVE_LOW");
        cJSON_DeleteItemFromObject(j_wiring, "gpio");
        cJSON_DeleteItemFromObject(item, "lifecycleState");
        cJSON_AddStringToObject(item, "lifecycleState", "COMMISSIONED");
        config_migrated = true;
      }
    }
#endif

    if ((strcmp(cid, "sensor_dht22") == 0 || strcmp(cid, "sensor_sht31") == 0) && j_wiring) {
      cJSON *j_iface = cJSON_GetObjectItem(j_wiring, "interface");
      if (!j_iface || strcmp(j_iface->valuestring, "I2C") != 0) {
        cJSON_DeleteItemFromObject(j_wiring, "interface");
        cJSON_AddStringToObject(j_wiring, "interface", "I2C");
        cJSON_DeleteItemFromObject(j_wiring, "address");
        cJSON_AddStringToObject(j_wiring, "address", "0x44");
        cJSON_DeleteItemFromObject(j_wiring, "gpio");
        cJSON_DeleteItemFromObject(item, "lifecycleState");
        cJSON_AddStringToObject(item, "lifecycleState", "COMMISSIONED");
        config_migrated = true;
      }
    }

    if (strcmp(cid, "float_lower") == 0 && j_wiring) {
      cJSON *j_gpio = cJSON_GetObjectItem(j_wiring, "gpio");
      if (!j_gpio || j_gpio->valueint != PIN_IN_FLOAT_LOWER) {
        cJSON_DeleteItemFromObject(j_wiring, "gpio");
        cJSON_AddNumberToObject(j_wiring, "gpio", PIN_IN_FLOAT_LOWER);
        cJSON_DeleteItemFromObject(item, "lifecycleState");
        cJSON_AddStringToObject(item, "lifecycleState", "COMMISSIONED");
        config_migrated = true;
      }
    }

    if (strcmp(cid, "flow_fert_fs400a") == 0 && j_wiring) {
      cJSON *j_gpio = cJSON_GetObjectItem(j_wiring, "gpio");
      if (j_gpio && j_gpio->valueint == PIN_IN_FLOAT_LOWER) {
        /* Disconnect GPIO 16 from flow meter to prevent collision with lower float switch */
        cJSON_DeleteItemFromObject(j_wiring, "gpio");
        cJSON_DeleteItemFromObject(item, "lifecycleState");
        cJSON_AddStringToObject(item, "lifecycleState", "DISABLED");
        config_migrated = true;
      }
    }
  }

  /* Check if sensor_lux exists; if not, add it */
  bool has_lux = false;
  for (int i = 0; i < cJSON_GetArraySize(arr); ++i) {
    cJSON *item = cJSON_GetArrayItem(arr, i);
    cJSON *j_id = item ? cJSON_GetObjectItem(item, "componentId") : NULL;
    if (j_id && cJSON_IsString(j_id) && strcmp(j_id->valuestring, "sensor_lux") == 0) {
      has_lux = true;
      break;
    }
  }
  if (!has_lux && cJSON_GetArraySize(arr) < MAX_HW_COMPONENTS) {
    cJSON *lux = cJSON_CreateObject();
    cJSON_AddStringToObject(lux, "componentId", "sensor_lux");
    cJSON_AddStringToObject(lux, "supportedTypeId", "sensor-lux-bh1750");
    cJSON_AddStringToObject(lux, "name", "Ambient Light Sensor (BH1750)");
    cJSON_AddStringToObject(lux, "role", "LIGHT");
    cJSON_AddStringToObject(lux, "lifecycleState", "COMMISSIONED");
    cJSON_AddStringToObject(lux, "deploymentStatus", "APPLIED");
    cJSON *asgn = cJSON_CreateObject();
    cJSON_AddStringToObject(asgn, "complexId", "complex-01");
    cJSON_AddStringToObject(asgn, "ghId", "gh-muii7dtg");
    cJSON_AddItemToObject(lux, "assignment", asgn);
    cJSON *w = cJSON_CreateObject();
    cJSON_AddStringToObject(w, "interface", "I2C");
    cJSON_AddStringToObject(w, "address", "0x23");
    cJSON_AddItemToObject(lux, "wiring", w);
    cJSON_AddItemToObject(lux, "parameters", cJSON_CreateObject());
    cJSON_AddItemToArray(arr, lux);
    count = cJSON_GetArraySize(arr);
    config_migrated = true;
  }

  for (int i = 0; i < count; ++i) {
    cJSON *item = cJSON_GetArrayItem(arr, i);
    if (!item || !cJSON_IsObject(item)) {
      ESP_LOGE(TAG, "Component[%d] must be an object", i);
      err = ESP_ERR_INVALID_ARG;
      goto cleanup;
    }

    cJSON *j_id = cJSON_GetObjectItem(item, "componentId");
    cJSON *j_type = cJSON_GetObjectItem(item, "supportedTypeId");
    cJSON *j_name = cJSON_GetObjectItem(item, "name");
    cJSON *j_life = cJSON_GetObjectItem(item, "lifecycleState");
    cJSON *j_dep = cJSON_GetObjectItem(item, "deploymentStatus");
    cJSON *j_params = cJSON_GetObjectItem(item, "parameters");
    cJSON *j_assignment = cJSON_GetObjectItem(item, "assignment");
    cJSON *j_wiring = cJSON_GetObjectItem(item, "wiring");
    cJSON *j_role = cJSON_GetObjectItem(item, "role");
    cJSON *j_resid = cJSON_GetObjectItem(item, "resourceId");

    if (!is_string_within(j_id, sizeof(parsed_components[0].component_id)) ||
        !is_string_within(j_type,
                          sizeof(parsed_components[0].supported_type_id)) ||
        !is_string_within(j_name, sizeof(parsed_components[0].name)) ||
        !j_params || !cJSON_IsObject(j_params) || !j_life ||
        !cJSON_IsString(j_life) || !j_dep || !cJSON_IsString(j_dep)) {
      ESP_LOGE(TAG, "Component[%d] missing canonical required fields", i);
      err = ESP_ERR_INVALID_ARG;
      goto cleanup;
    }

    for (size_t j = 0; j < parsed_count; ++j) {
      if (strcmp(parsed_components[j].component_id, j_id->valuestring) == 0) {
        ESP_LOGE(TAG, "Duplicate active componentId '%s'", j_id->valuestring);
        err = ESP_ERR_INVALID_ARG;
        goto cleanup;
      }
    }

    hw_lifecycle_state_t lifecycle;
    hw_deployment_status_t deployment;
    if (!parse_lifecycle(j_life->valuestring, &lifecycle) ||
        !parse_deployment(j_dep->valuestring, &deployment)) {
      ESP_LOGE(TAG, "Component[%d] has invalid lifecycle/deployment enum", i);
      err = ESP_ERR_INVALID_ARG;
      goto cleanup;
    }

    char wiring_reason[160] = {0};
    esp_err_t wiring_validation = hardware_registry_validate_component_json(
        item, wiring_reason, sizeof(wiring_reason));
    if (wiring_validation != ESP_OK) {
      ESP_LOGW(TAG,
               "Component[%d] ('%s') rejected by canonical hardware pin policy: %s; demoting to DISABLED",
               i, j_id ? j_id->valuestring : "unknown", wiring_reason);
      lifecycle = HW_LIFECYCLE_DISABLED;
    }

    cJSON *j_wiring_for_gpio = cJSON_GetObjectItem(item, "wiring");
    cJSON *j_gpio_for_dup = (lifecycle != HW_LIFECYCLE_DISABLED && j_wiring_for_gpio)
                                ? cJSON_GetObjectItem(j_wiring_for_gpio, "gpio")
                                : NULL;
    if (j_gpio_for_dup && cJSON_IsNumber(j_gpio_for_dup)) {
      for (size_t j = 0; j < parsed_count; ++j) {
        if (parsed_components[j].lifecycle_state != HW_LIFECYCLE_DISABLED &&
            parsed_components[j].wiring.gpio >= 0 &&
            parsed_components[j].wiring.gpio == j_gpio_for_dup->valueint) {
          ESP_LOGE(TAG,
                   "Duplicate physical GPIO %d used by component '%s' and '%s'",
                   j_gpio_for_dup->valueint, parsed_components[j].component_id,
                   j_id->valuestring);
          err = ESP_ERR_INVALID_STATE;
          goto cleanup;
        }
      }
    }

    hw_component_info_t *dst = &parsed_components[parsed_count];
    memset(dst, 0, sizeof(*dst));
    safe_copy_str(dst->component_id, sizeof(dst->component_id),
                  j_id->valuestring, NULL);
    safe_copy_str(dst->supported_type_id, sizeof(dst->supported_type_id),
                  j_type->valuestring, NULL);
    safe_copy_str(dst->name, sizeof(dst->name), j_name->valuestring, NULL);
    dst->lifecycle_state = lifecycle;
    dst->deployment_status = deployment;

    if (j_role) {
      if (!cJSON_IsString(j_role) ||
          strlen(j_role->valuestring) >= sizeof(dst->role)) {
        ESP_LOGE(TAG, "Component[%d] role is invalid", i);
        err = ESP_ERR_INVALID_ARG;
        goto cleanup;
      }
      safe_copy_str(dst->role, sizeof(dst->role), j_role->valuestring, NULL);
    }
    if (j_resid) {
      if (!cJSON_IsString(j_resid) ||
          strlen(j_resid->valuestring) >= sizeof(dst->resource_id)) {
        ESP_LOGE(TAG, "Component[%d] resourceId is invalid", i);
        err = ESP_ERR_INVALID_ARG;
        goto cleanup;
      }
      safe_copy_str(dst->resource_id, sizeof(dst->resource_id),
                    j_resid->valuestring, NULL);
    } else {
      safe_copy_str(dst->resource_id, sizeof(dst->resource_id),
                    dst->component_id, NULL);
    }

    if (j_assignment) {
      if (!cJSON_IsObject(j_assignment)) {
        ESP_LOGE(TAG, "Component[%d] assignment must be an object", i);
        err = ESP_ERR_INVALID_ARG;
        goto cleanup;
      }
      cJSON *j_complex = cJSON_GetObjectItem(j_assignment, "complexId");
      cJSON *j_gh = cJSON_GetObjectItem(j_assignment, "ghId");
      if (!is_string_within(j_complex, sizeof(dst->assignment.complex_id))) {
        ESP_LOGE(TAG,
                 "Component[%d] assignment.complexId is required and invalid",
                 i);
        err = ESP_ERR_INVALID_ARG;
        goto cleanup;
      }
      if (storage_state && storage_state->complex_id[0] != '\0' &&
          strcmp(j_complex->valuestring, storage_state->complex_id) != 0) {
        ESP_LOGE(
            TAG,
            "Component[%d] assignment.complexId does not match device Complex",
            i);
        err = ESP_ERR_INVALID_STATE;
        goto cleanup;
      }
      if (j_gh && !cJSON_IsNull(j_gh) &&
          !is_string_within(j_gh, sizeof(dst->assignment.gh_id))) {
        ESP_LOGE(TAG, "Component[%d] assignment.ghId is invalid", i);
        err = ESP_ERR_INVALID_ARG;
        goto cleanup;
      }
      safe_copy_str(dst->assignment.complex_id,
                    sizeof(dst->assignment.complex_id), j_complex->valuestring,
                    NULL);
      if (j_gh && !cJSON_IsNull(j_gh))
        safe_copy_str(dst->assignment.gh_id, sizeof(dst->assignment.gh_id),
                      j_gh->valuestring, NULL);
    }

    if ((lifecycle == HW_LIFECYCLE_COMMISSIONED ||
         lifecycle == HW_LIFECYCLE_ENABLED) &&
        !j_wiring) {
      ESP_LOGE(TAG,
               "Component[%d] operational lifecycle requires wiring metadata",
               i);
      err = ESP_ERR_INVALID_ARG;
      goto cleanup;
    }

    dst->wiring.gpio = -1;
    dst->wiring.channel = -1;
    if (j_wiring) {
      if (!cJSON_IsObject(j_wiring)) {
        ESP_LOGE(TAG, "Component[%d] wiring must be an object", i);
        err = ESP_ERR_INVALID_ARG;
        goto cleanup;
      }
      cJSON *j_iface = cJSON_GetObjectItem(j_wiring, "interface");
      if (!j_iface || !cJSON_IsString(j_iface) ||
          !parse_interface(j_iface->valuestring, &dst->wiring.interface)) {
        ESP_LOGE(TAG, "Component[%d] has invalid wiring interface", i);
        err = ESP_ERR_INVALID_ARG;
        goto cleanup;
      }
      cJSON *j_gpio = cJSON_GetObjectItem(j_wiring, "gpio");
      cJSON *j_chan = cJSON_GetObjectItem(j_wiring, "channel");
      cJSON *j_addr = cJSON_GetObjectItem(j_wiring, "address");
      cJSON *j_port = cJSON_GetObjectItem(j_wiring, "port");
      cJSON *j_pol = cJSON_GetObjectItem(j_wiring, "polarity");

      if (j_gpio) {
        if (!is_nonnegative_integer(j_gpio) || j_gpio->valueint > 48) {
          ESP_LOGE(TAG, "Component[%d] GPIO pin is out of range", i);
          err = ESP_ERR_INVALID_ARG;
          goto cleanup;
        }
        dst->wiring.gpio = (lifecycle == HW_LIFECYCLE_DISABLED) ? -1 : (int8_t)j_gpio->valueint;
      }
      if (j_chan) {
        if (!is_nonnegative_integer(j_chan) || j_chan->valueint > 127) {
          ESP_LOGE(TAG, "Component[%d] wiring channel is out of range", i);
          err = ESP_ERR_INVALID_ARG;
          goto cleanup;
        }
        dst->wiring.channel = (int8_t)j_chan->valueint;
      }
      if (j_addr) {
        if (!cJSON_IsString(j_addr) ||
            strlen(j_addr->valuestring) >= sizeof(dst->wiring.address)) {
          ESP_LOGE(TAG, "Component[%d] wiring address is invalid", i);
          err = ESP_ERR_INVALID_ARG;
          goto cleanup;
        }
        safe_copy_str(dst->wiring.address, sizeof(dst->wiring.address),
                      j_addr->valuestring, NULL);
      }
      if (j_port) {
        if (!cJSON_IsString(j_port) ||
            strlen(j_port->valuestring) >= sizeof(dst->wiring.port)) {
          ESP_LOGE(TAG, "Component[%d] wiring port is invalid", i);
          err = ESP_ERR_INVALID_ARG;
          goto cleanup;
        }
        safe_copy_str(dst->wiring.port, sizeof(dst->wiring.port),
                      j_port->valuestring, NULL);
      }
      if (j_pol) {
        if (!cJSON_IsString(j_pol) ||
            (strcmp(j_pol->valuestring, "ACTIVE_HIGH") != 0 &&
             strcmp(j_pol->valuestring, "ACTIVE_LOW") != 0)) {
          ESP_LOGE(TAG, "Component[%d] wiring polarity is invalid", i);
          err = ESP_ERR_INVALID_ARG;
          goto cleanup;
        }
        safe_copy_str(dst->wiring.polarity, sizeof(dst->wiring.polarity),
                      j_pol->valuestring, NULL);
      }
      /* Hardware authority normalization: Native MOSFET channels are physically
       * Active-HIGH */
      if (strcmp(dst->role, "RAW_SUBMERSIBLE") == 0 ||
          strcmp(dst->role, "RAW_SUBMERSIBLE_PUMP_1") == 0 ||
          strcmp(dst->role, "DOSING_A") == 0 ||
          strcmp(dst->role, "DOSING_B") == 0 ||
          strcmp(dst->role, "COOLING_FAN") == 0 ||
          strcmp(dst->role, "BUZZER") == 0 ||
          strcmp(dst->role, "ALARM_BUZZER") == 0 ||
          dst->wiring.gpio == PIN_OUT_RAW_SUBMERSIBLE ||
          dst->wiring.gpio == PIN_OUT_DOSING_A ||
          dst->wiring.gpio == PIN_OUT_DOSING_B ||
          dst->wiring.gpio == PIN_OUT_COOLING_FAN ||
          dst->wiring.gpio == PIN_OUT_BUZZER) {
        safe_copy_str(dst->wiring.polarity, sizeof(dst->wiring.polarity),
                      "ACTIVE_HIGH", NULL);
      } else if (dst->wiring.polarity[0] == '\0') {
        safe_copy_str(dst->wiring.polarity, sizeof(dst->wiring.polarity),
                      "ACTIVE_LOW", NULL);
      }
    }

    char *param_str = cJSON_PrintUnformatted(j_params);
    if (!param_str || strlen(param_str) >= sizeof(dst->parameters_json)) {
      free(param_str);
      ESP_LOGE(TAG, "Component[%d] parameters exceed runtime buffer", i);
      err = ESP_ERR_NO_MEM;
      goto cleanup;
    }
    safe_copy_str(dst->parameters_json, sizeof(dst->parameters_json), param_str,
                  "{}");
    free(param_str);

    // RC-5 + RC-8: Pre-parse `parameters` ke cache sekali saja saat registry
    // load. poll_generic_sensor_inputs (2s) dan component_safety_policy
    // (500ms) membaca dari cache alih-alih cJSON_Parse berulang. Jika field
    // tidak ada di JSON, gunakan default konservatif.
    sensor_parsed_params_t *sp = &dst->parsed_params;
    memset(sp, 0, sizeof(*sp));
    sp->sampling_interval_ms = 1000;
    sp->raw_scale = 1.0f;
    sp->raw_offset = 0.0f;
    sp->active_level = 1; /* default LEVEL sensor aktif HIGH */
    sp->has_validity_range = false;
    sp->valid = true;
    cJSON *p_unit = cJSON_GetObjectItem(j_params, "unit");
    if (p_unit && cJSON_IsString(p_unit) && p_unit->valuestring[0]) {
      strncpy(sp->unit, p_unit->valuestring, sizeof(sp->unit) - 1);
    }
    cJSON *p_si = cJSON_GetObjectItem(j_params, "samplingIntervalMs");
    if (p_si && cJSON_IsNumber(p_si) && p_si->valuedouble > 0) {
      sp->sampling_interval_ms = (uint32_t)p_si->valuedouble;
    }
    cJSON *p_cref = cJSON_GetObjectItem(j_params, "calibrationReference");
    if (p_cref && cJSON_IsString(p_cref) && p_cref->valuestring[0]) {
      strncpy(sp->calibration_reference, p_cref->valuestring,
              sizeof(sp->calibration_reference) - 1);
    }
    cJSON *p_ctype = cJSON_GetObjectItem(j_params, "calibrationType");
    if (p_ctype && cJSON_IsString(p_ctype) && p_ctype->valuestring[0]) {
      strncpy(sp->calibration_type, p_ctype->valuestring,
              sizeof(sp->calibration_type) - 1);
    }
    cJSON *p_cver = cJSON_GetObjectItem(j_params, "calibrationVersion");
    if (p_cver && cJSON_IsNumber(p_cver) && p_cver->valuedouble > 0) {
      sp->calibration_version = (uint32_t)p_cver->valuedouble;
    }
    cJSON *p_min = cJSON_GetObjectItem(j_params, "minValue");
    if (p_min && cJSON_IsNumber(p_min)) {
      sp->min_value = (float)p_min->valuedouble;
      sp->has_validity_range = true;
    }
    cJSON *p_max = cJSON_GetObjectItem(j_params, "maxValue");
    if (p_max && cJSON_IsNumber(p_max)) {
      sp->max_value = (float)p_max->valuedouble;
      sp->has_validity_range = true;
    }
    cJSON *p_rscale = cJSON_GetObjectItem(j_params, "rawScale");
    if (p_rscale && cJSON_IsNumber(p_rscale)) {
      sp->raw_scale = (float)p_rscale->valuedouble;
    }
    cJSON *p_roff = cJSON_GetObjectItem(j_params, "rawOffset");
    if (p_roff && cJSON_IsNumber(p_roff)) {
      sp->raw_offset = (float)p_roff->valuedouble;
    }
    cJSON *p_al = cJSON_GetObjectItem(j_params, "activeLevel");
    if (p_al && cJSON_IsNumber(p_al)) {
      sp->active_level = p_al->valueint ? 1 : 0;
    }

    // RC-8: Pre-parse safety fields (di dalam "safety" object atau root).
    safety_parsed_params_t *sp_s = &dst->safety_params;
    memset(sp_s, 0, sizeof(*sp_s));
    sp_s->max_runtime_sec =
        0; // 0 = gunakan default role-based di safety_monitor
    sp_s->flow_timeout_sec = 0;
    sp_s->require_high_level_protection = false;
    sp_s->external_high_level_interlock = false;
    sp_s->valid = true;
    cJSON *safety_obj = cJSON_GetObjectItem(j_params, "safety");
    if (!safety_obj)
      safety_obj = j_params; /* backward-compatible placement */
    cJSON *s_mr = cJSON_GetObjectItem(safety_obj, "maxRuntimeSec");
    if (s_mr && cJSON_IsNumber(s_mr) && s_mr->valuedouble >= 0 &&
        s_mr->valuedouble <= 4294967295.0) {
      sp_s->max_runtime_sec = (uint32_t)s_mr->valuedouble;
    }
    cJSON *s_ft = cJSON_GetObjectItem(safety_obj, "flowTimeoutSec");
    if (s_ft && cJSON_IsNumber(s_ft) && s_ft->valuedouble >= 0 &&
        s_ft->valuedouble <= 4294967295.0) {
      sp_s->flow_timeout_sec = (uint32_t)s_ft->valuedouble;
    }
    cJSON *s_rh = cJSON_GetObjectItem(safety_obj, "requireHighLevelProtection");
    if (s_rh)
      sp_s->require_high_level_protection = cJSON_IsTrue(s_rh);
    cJSON *s_eh = cJSON_GetObjectItem(safety_obj, "externalHighLevelInterlock");
    if (s_eh)
      sp_s->external_high_level_interlock = cJSON_IsTrue(s_eh);

    ++parsed_count;
  }

  memcpy(s_active_components, parsed_components, sizeof(s_active_components));
  s_active_count = parsed_count;
  ESP_LOGI(TAG,
           "Active configuration registry applied atomically: %u components",
           (unsigned)s_active_count);
  if (config_migrated) {
    char *migrated_str = cJSON_PrintUnformatted(root);
    if (migrated_str) {
      (void)storage_mgr_save_config(migrated_str, (uint32_t)version->valueint);
      free(migrated_str);
      ESP_LOGI(TAG, "Hardware migration applied and persisted to storage.");
    }
  }
  err = ESP_OK;

cleanup:
  free(parsed_components);
  cJSON_Delete(root);
  return err;
}

esp_err_t hardware_hal_init_all(void) {
  ESP_LOGI(
      TAG,
      "Initializing all hardware HAL subsystems from active configuration...");

  char *json_buf = (char *)malloc(8192);
  bool load_success = false;
  if (json_buf) {
    size_t json_len = 0;
    esp_err_t load_err = storage_mgr_load_config(json_buf, 8192, &json_len);
    if (load_err == ESP_OK && json_len > 0) {
      if (hardware_registry_load_from_json(json_buf) == ESP_OK) {
        load_success = true;
      } else {
        ESP_LOGE(TAG, "Persisted active configuration is invalid; registry "
                      "remains unavailable.");
      }
    } else {
      ESP_LOGW(TAG, "No persisted active configuration available (err=0x%x).",
               (unsigned)load_err);
    }
    free(json_buf);
  } else {
    ESP_LOGE(TAG, "Failed to allocate configuration buffer");
  }

  if (!load_success) {
    /* Safe-empty is the only allowed behavior without a validated active
     * configuration. Legacy components.json is migration input only and is
     * never loaded implicitly by the production boot path. */
    hardware_registry_clear();
  }

  /* Initialize dedicated SPI2_HOST bus with DMA support (4096 bytes) exclusively
   * for MicroSD card (SCK=11, MOSI=12, MISO=13, CS=16). TFT ST7735 runs on
   * isolated SPI3_HOST (SCK=7, MOSI=1, CS=14, DC=21, RST=42). */
  spi_bus_config_t buscfg = {
      .miso_io_num = PIN_SPI_MISO,
      .mosi_io_num = PIN_SPI_MOSI,
      .sclk_io_num = PIN_SPI_SCK,
      .quadwp_io_num = -1,
      .quadhd_io_num = -1,
      .max_transfer_sz =
          4096 /* 4096 bytes for MicroSD card multi-sector DMA transfers */
  };
  esp_err_t ret = spi_bus_initialize(SPI2_HOST, &buscfg, SPI_DMA_CH_AUTO);
  if (ret != ESP_OK) {
    ESP_LOGE(TAG, "Failed to initialize SPI bus: %s", esp_err_to_name(ret));
  }

  ESP_ERROR_CHECK_WITHOUT_ABORT(actuator_hal_init());
  ESP_ERROR_CHECK_WITHOUT_ABORT(sensor_hal_init());
  ESP_ERROR_CHECK_WITHOUT_ABORT(button_hal_init(NULL));

  ESP_LOGI(TAG,
           "Hardware HAL initialization complete. Total active components: %u",
           (unsigned)s_active_count);
  return ESP_OK;
}

size_t hardware_registry_get_count(void) { return s_active_count; }

esp_err_t hardware_registry_get_by_index(size_t index,
                                         hw_component_info_t *out_info) {
  if (index >= s_active_count || !out_info)
    return ESP_ERR_INVALID_ARG;
  *out_info = s_active_components[index];
  if (out_info->resource_id[0] == '\0' && out_info->component_id[0] != '\0') {
    safe_copy_str(out_info->resource_id, sizeof(out_info->resource_id),
                  out_info->component_id, NULL);
  }
  return ESP_OK;
}

static esp_err_t find_by_id_internal(const char *component_id,
                                     hw_component_info_t *out_info) {
  if (!component_id || !out_info)
    return ESP_ERR_INVALID_ARG;
  for (size_t i = 0; i < s_active_count; i++) {
    if (strcmp(s_active_components[i].component_id, component_id) == 0 ||
        strcasecmp(s_active_components[i].component_id, component_id) == 0) {
      *out_info = s_active_components[i];
      return ESP_OK;
    }
  }
  // Transparent alias lookup across active components
  for (size_t i = 0; i < s_active_count; i++) {
    const char *cid = s_active_components[i].component_id;
    const char *role = s_active_components[i].role;
    // 12V Raw Water Pump aliases
    if ((strcasecmp(component_id, "pump_submersible") == 0 ||
         strcasecmp(component_id, "RAW_SUBMERSIBLE") == 0 ||
         strcasecmp(component_id, "pump_raw") == 0 ||
         strcasecmp(component_id, "raw_water_pump") == 0) &&
        (strcasecmp(cid, "pump_submersible") == 0 ||
         strcasecmp(cid, "RAW_SUBMERSIBLE") == 0 ||
         strcasecmp(cid, "pump_raw") == 0 ||
         strcasecmp(cid, "raw_water_pump") == 0 ||
         strcasecmp(role, "RAW_SUBMERSIBLE") == 0 ||
         strcasecmp(role, "RAW_WATER") == 0)) {
      *out_info = s_active_components[i];
      return ESP_OK;
    }
    // Dosing A aliases
    if ((strcasecmp(component_id, "pump_dosing_a") == 0 ||
         strcasecmp(component_id, "dosingA") == 0 ||
         strcasecmp(component_id, "DOSING_A") == 0) &&
        (strcasecmp(cid, "pump_dosing_a") == 0 ||
         strcasecmp(cid, "dosingA") == 0 || strcasecmp(cid, "DOSING_A") == 0 ||
         strcasecmp(role, "DOSING_A") == 0)) {
      *out_info = s_active_components[i];
      return ESP_OK;
    }
    // Dosing B aliases
    if ((strcasecmp(component_id, "pump_dosing_b") == 0 ||
         strcasecmp(component_id, "dosingB") == 0 ||
         strcasecmp(component_id, "DOSING_B") == 0) &&
        (strcasecmp(cid, "pump_dosing_b") == 0 ||
         strcasecmp(cid, "dosingB") == 0 || strcasecmp(cid, "DOSING_B") == 0 ||
         strcasecmp(role, "DOSING_B") == 0)) {
      *out_info = s_active_components[i];
      return ESP_OK;
    }
  }

  size_t cid_len = strlen(component_id);
  if (cid_len > 4 && strcmp(component_id + cid_len - 4, "_hum") == 0) {
    char base_id[64];
    if (cid_len - 4 < sizeof(base_id)) {
      memcpy(base_id, component_id, cid_len - 4);
      base_id[cid_len - 4] = '\0';
      for (size_t i = 0; i < s_active_count; i++) {
        if (strcasecmp(s_active_components[i].component_id, base_id) == 0) {
          *out_info = s_active_components[i];
          return ESP_OK;
        }
      }
    }
  }

  // Baseline fallback for canonical hardware when registry has no active entry
  if (strcasecmp(component_id, "pump_submersible") == 0 ||
      strcasecmp(component_id, "RAW_SUBMERSIBLE") == 0 ||
      strcasecmp(component_id, "pump_raw") == 0 ||
      strcasecmp(component_id, "raw_water_pump") == 0) {
    memset(out_info, 0, sizeof(*out_info));
    strncpy(out_info->component_id, "pump_submersible",
            sizeof(out_info->component_id) - 1);
    strncpy(out_info->resource_id, "pump_submersible",
            sizeof(out_info->resource_id) - 1);
    strncpy(out_info->name, "Pompa Air Baku 12V", sizeof(out_info->name) - 1);
    strncpy(out_info->role, "RAW_SUBMERSIBLE", sizeof(out_info->role) - 1);
    strncpy(out_info->supported_type_id, "submersible-pump-12v",
            sizeof(out_info->supported_type_id) - 1);
    out_info->lifecycle_state = HW_LIFECYCLE_COMMISSIONED;
    out_info->deployment_status = HW_DEPLOYMENT_APPLIED;
    out_info->wiring.interface = HW_INTERFACE_GPIO;
    out_info->wiring.gpio = PIN_OUT_RAW_SUBMERSIBLE; // GPIO 4
    strncpy(out_info->wiring.polarity, "ACTIVE_HIGH",
            sizeof(out_info->wiring.polarity) - 1);
    out_info->safety_params.valid = true;
    out_info->safety_params.max_runtime_sec = 3600;
    out_info->safety_params.flow_timeout_sec = 30;
    return ESP_OK;
  }
  if (strcasecmp(component_id, "pump_dosing_a") == 0 ||
      strcasecmp(component_id, "dosingA") == 0 ||
      strcasecmp(component_id, "DOSING_A") == 0) {
    memset(out_info, 0, sizeof(*out_info));
    strncpy(out_info->component_id, "pump_dosing_a",
            sizeof(out_info->component_id) - 1);
    strncpy(out_info->name, "Dosing Pump A", sizeof(out_info->name) - 1);
    strncpy(out_info->role, "DOSING_A", sizeof(out_info->role) - 1);
    strncpy(out_info->supported_type_id, "dosing-pump",
            sizeof(out_info->supported_type_id) - 1);
    out_info->lifecycle_state = HW_LIFECYCLE_COMMISSIONED;
    out_info->deployment_status = HW_DEPLOYMENT_APPLIED;
    out_info->wiring.interface = HW_INTERFACE_GPIO;
    out_info->wiring.gpio = PIN_OUT_DOSING_A; // GPIO 5
    strncpy(out_info->wiring.polarity, "ACTIVE_HIGH",
            sizeof(out_info->wiring.polarity) - 1);
    out_info->safety_params.valid = true;
    out_info->safety_params.max_runtime_sec = 3600;
    return ESP_OK;
  }
  if (strcasecmp(component_id, "pump_dosing_b") == 0 ||
      strcasecmp(component_id, "dosingB") == 0 ||
      strcasecmp(component_id, "DOSING_B") == 0) {
    memset(out_info, 0, sizeof(*out_info));
    strncpy(out_info->component_id, "pump_dosing_b",
            sizeof(out_info->component_id) - 1);
    strncpy(out_info->name, "Dosing Pump B", sizeof(out_info->name) - 1);
    strncpy(out_info->role, "DOSING_B", sizeof(out_info->role) - 1);
    strncpy(out_info->supported_type_id, "dosing-pump",
            sizeof(out_info->supported_type_id) - 1);
    out_info->lifecycle_state = HW_LIFECYCLE_COMMISSIONED;
    out_info->deployment_status = HW_DEPLOYMENT_APPLIED;
    out_info->wiring.interface = HW_INTERFACE_GPIO;
    out_info->wiring.gpio = PIN_OUT_DOSING_B; // GPIO 6
    strncpy(out_info->wiring.polarity, "ACTIVE_HIGH",
            sizeof(out_info->wiring.polarity) - 1);
    out_info->safety_params.valid = true;
    out_info->safety_params.max_runtime_sec = 3600;
    return ESP_OK;
  }
  if (strcasecmp(component_id, "pump_well") == 0 ||
      strcasecmp(component_id, "WELL_PUMP") == 0) {
    memset(out_info, 0, sizeof(*out_info));
    strncpy(out_info->component_id, "pump_well",
            sizeof(out_info->component_id) - 1);
    strncpy(out_info->name, "Well Pump", sizeof(out_info->name) - 1);
    strncpy(out_info->role, "WELL_PUMP", sizeof(out_info->role) - 1);
    strncpy(out_info->supported_type_id, "deep-well-pump",
            sizeof(out_info->supported_type_id) - 1);
    out_info->lifecycle_state = HW_LIFECYCLE_COMMISSIONED;
    out_info->deployment_status = HW_DEPLOYMENT_APPLIED;
    out_info->wiring.interface = HW_INTERFACE_I2C;
    out_info->wiring.channel = PCF_PIN_RELAY_CH1; // PCF8574 P0
    out_info->wiring.gpio = -1;
    strncpy(out_info->wiring.address, "0x20", sizeof(out_info->wiring.address) - 1);
    strncpy(out_info->wiring.polarity, "ACTIVE_LOW",
            sizeof(out_info->wiring.polarity) - 1);
    out_info->safety_params.valid = true;
    out_info->safety_params.max_runtime_sec = 3600;
    return ESP_OK;
  }
  if (strcasecmp(component_id, "pump_dist") == 0 ||
      strcasecmp(component_id, "DIST_PUMP") == 0 ||
      strcasecmp(component_id, "DISTRIBUTION_PUMP") == 0 ||
      strcasecmp(component_id, "pump_distribution") == 0) {
    memset(out_info, 0, sizeof(*out_info));
    strncpy(out_info->component_id, "pump_dist",
            sizeof(out_info->component_id) - 1);
    strncpy(out_info->name, "Distribution Pump", sizeof(out_info->name) - 1);
    strncpy(out_info->role, "DISTRIBUTION_PUMP", sizeof(out_info->role) - 1);
    strncpy(out_info->supported_type_id, "booster-pump",
            sizeof(out_info->supported_type_id) - 1);
    out_info->lifecycle_state = HW_LIFECYCLE_COMMISSIONED;
    out_info->deployment_status = HW_DEPLOYMENT_APPLIED;
    out_info->wiring.interface = HW_INTERFACE_I2C;
    out_info->wiring.channel = PCF_PIN_RELAY_CH2; // PCF8574 P1
    out_info->wiring.gpio = -1;
    strncpy(out_info->wiring.address, "0x20", sizeof(out_info->wiring.address) - 1);
    strncpy(out_info->wiring.polarity, "ACTIVE_LOW",
            sizeof(out_info->wiring.polarity) - 1);
    out_info->safety_params.valid = true;
    out_info->safety_params.max_runtime_sec = 3600;
    return ESP_OK;
  }

  if (strcasecmp(component_id, "pump_dist_gh2") == 0 ||
      strcasecmp(component_id, "pump_fert_gh2") == 0 ||
      strcasecmp(component_id, "DIST_PUMP_GH2") == 0) {
    memset(out_info, 0, sizeof(*out_info));
    strncpy(out_info->component_id, "pump_dist_gh2",
            sizeof(out_info->component_id) - 1);
    strncpy(out_info->name, "Fertigation Pump GH 2", sizeof(out_info->name) - 1);
    strncpy(out_info->role, "DIST_PUMP_GH2", sizeof(out_info->role) - 1);
    strncpy(out_info->supported_type_id, "booster-pump",
            sizeof(out_info->supported_type_id) - 1);
    out_info->lifecycle_state = HW_LIFECYCLE_COMMISSIONED;
    out_info->deployment_status = HW_DEPLOYMENT_APPLIED;
    out_info->wiring.interface = HW_INTERFACE_I2C;
    out_info->wiring.channel = PCF_PIN_RELAY_CH3; // PCF8574 P2
    out_info->wiring.gpio = -1;
    strncpy(out_info->wiring.address, "0x20", sizeof(out_info->wiring.address) - 1);
    strncpy(out_info->wiring.polarity, "ACTIVE_LOW",
            sizeof(out_info->wiring.polarity) - 1);
    out_info->safety_params.valid = true;
    out_info->safety_params.max_runtime_sec = 3600;
    return ESP_OK;
  }

  if (strcasecmp(component_id, "blower_fan") == 0 ||
      strcasecmp(component_id, "BLOWER_FAN") == 0 ||
      strcasecmp(component_id, "fan_blower") == 0 ||
      strcasecmp(component_id, "fan-blower") == 0 ||
      strcasecmp(component_id, "blower") == 0) {
    memset(out_info, 0, sizeof(*out_info));
    strncpy(out_info->component_id, "fan_blower",
            sizeof(out_info->component_id) - 1);
    strncpy(out_info->name, "Blower Fan", sizeof(out_info->name) - 1);
    strncpy(out_info->role, "BLOWER_FAN", sizeof(out_info->role) - 1);
    strncpy(out_info->supported_type_id, "blower-fan",
            sizeof(out_info->supported_type_id) - 1);
    out_info->lifecycle_state = HW_LIFECYCLE_COMMISSIONED;
    out_info->deployment_status = HW_DEPLOYMENT_APPLIED;
    out_info->wiring.interface = HW_INTERFACE_I2C;
    out_info->wiring.channel = PCF_PIN_RELAY_CH6; // PCF8574 P5 (ex-GPIO 7)
    out_info->wiring.gpio = -1;
    strncpy(out_info->wiring.address, "0x20", sizeof(out_info->wiring.address) - 1);
    strncpy(out_info->wiring.polarity, "ACTIVE_LOW",
            sizeof(out_info->wiring.polarity) - 1);
    out_info->safety_params.valid = true;
    out_info->safety_params.max_runtime_sec = 28800;
    return ESP_OK;
  }

  if (strcasecmp(component_id, "gh_lighting") == 0 ||
      strcasecmp(component_id, "lighting") == 0 ||
      strcasecmp(component_id, "GH_LIGHT") == 0 ||
      strcasecmp(component_id, "gh_light") == 0 ||
      strcasecmp(component_id, "gh-lighting") == 0 ||
      strcasecmp(component_id, "gh-light") == 0 ||
      strcasecmp(component_id, "light") == 0) {
    memset(out_info, 0, sizeof(*out_info));
    strncpy(out_info->component_id, "gh_lighting",
            sizeof(out_info->component_id) - 1);
    strncpy(out_info->name, "Greenhouse Lighting", sizeof(out_info->name) - 1);
    strncpy(out_info->role, "GH_LIGHT", sizeof(out_info->role) - 1);
    strncpy(out_info->supported_type_id, "gh-lighting",
            sizeof(out_info->supported_type_id) - 1);
    out_info->lifecycle_state = HW_LIFECYCLE_COMMISSIONED;
    out_info->deployment_status = HW_DEPLOYMENT_APPLIED;
    out_info->wiring.interface = HW_INTERFACE_I2C;
    out_info->wiring.channel = PCF_PIN_RELAY_CH5; // PCF8574 P4
    out_info->wiring.gpio = -1;
    strncpy(out_info->wiring.address, "0x20", sizeof(out_info->wiring.address) - 1);
    strncpy(out_info->wiring.polarity, "ACTIVE_LOW",
            sizeof(out_info->wiring.polarity) - 1);
    out_info->safety_params.valid = true;
    out_info->safety_params.max_runtime_sec = 86400;
    return ESP_OK;
  }

  if (strcasecmp(component_id, "valve_gh1") == 0 ||
      strcasecmp(component_id, "solenoid_gh1") == 0 ||
      strcasecmp(component_id, "VALVE_GH1") == 0) {
    memset(out_info, 0, sizeof(*out_info));
    strncpy(out_info->component_id, "valve_gh1",
            sizeof(out_info->component_id) - 1);
    strncpy(out_info->name, "Solenoid Valve GH 1", sizeof(out_info->name) - 1);
    strncpy(out_info->role, "VALVE_GH1", sizeof(out_info->role) - 1);
    strncpy(out_info->supported_type_id, "solenoid-valve",
            sizeof(out_info->supported_type_id) - 1);
    out_info->lifecycle_state = HW_LIFECYCLE_COMMISSIONED;
    out_info->deployment_status = HW_DEPLOYMENT_APPLIED;
    out_info->wiring.interface = HW_INTERFACE_I2C;
    out_info->wiring.channel = PCF_PIN_RELAY_CH7; // PCF8574 P6
    out_info->wiring.gpio = -1;
    strncpy(out_info->wiring.address, "0x20", sizeof(out_info->wiring.address) - 1);
    strncpy(out_info->wiring.polarity, "ACTIVE_LOW",
            sizeof(out_info->wiring.polarity) - 1);
    out_info->safety_params.valid = true;
    out_info->safety_params.max_runtime_sec = 3600;
    return ESP_OK;
  }

  if (strcasecmp(component_id, "valve_gh2") == 0 ||
      strcasecmp(component_id, "solenoid_gh2") == 0 ||
      strcasecmp(component_id, "VALVE_GH2") == 0) {
    memset(out_info, 0, sizeof(*out_info));
    strncpy(out_info->component_id, "valve_gh2",
            sizeof(out_info->component_id) - 1);
    strncpy(out_info->name, "Solenoid Valve GH 2", sizeof(out_info->name) - 1);
    strncpy(out_info->role, "VALVE_GH2", sizeof(out_info->role) - 1);
    strncpy(out_info->supported_type_id, "solenoid-valve",
            sizeof(out_info->supported_type_id) - 1);
    out_info->lifecycle_state = HW_LIFECYCLE_COMMISSIONED;
    out_info->deployment_status = HW_DEPLOYMENT_APPLIED;
    out_info->wiring.interface = HW_INTERFACE_I2C;
    out_info->wiring.channel = PCF_PIN_RELAY_CH8; // PCF8574 P7
    out_info->wiring.gpio = -1;
    strncpy(out_info->wiring.address, "0x20", sizeof(out_info->wiring.address) - 1);
    strncpy(out_info->wiring.polarity, "ACTIVE_LOW",
            sizeof(out_info->wiring.polarity) - 1);
    out_info->safety_params.valid = true;
    out_info->safety_params.max_runtime_sec = 3600;
    return ESP_OK;
  }

  if (strcasecmp(component_id, "mixing_pump") == 0 ||
      strcasecmp(component_id, "MIXING_PUMP") == 0 ||
      strcasecmp(component_id, "mix_pump") == 0 ||
      strcasecmp(component_id, "pump_mixing") == 0) {
    memset(out_info, 0, sizeof(*out_info));
    strncpy(out_info->component_id, "pump_mixing",
            sizeof(out_info->component_id) - 1);
    strncpy(out_info->name, "Mixing Pump", sizeof(out_info->name) - 1);
    strncpy(out_info->role, "MIXING_PUMP", sizeof(out_info->role) - 1);
    strncpy(out_info->supported_type_id, "mixing-pump",
            sizeof(out_info->supported_type_id) - 1);
    out_info->lifecycle_state = HW_LIFECYCLE_COMMISSIONED;
    out_info->deployment_status = HW_DEPLOYMENT_APPLIED;
    out_info->wiring.interface = HW_INTERFACE_I2C;
    out_info->wiring.channel = PCF_PIN_RELAY_CH4; // PCF8574 P3
    out_info->wiring.gpio = -1;
    strncpy(out_info->wiring.address, "0x20", sizeof(out_info->wiring.address) - 1);
    strncpy(out_info->wiring.polarity, "ACTIVE_LOW",
            sizeof(out_info->wiring.polarity) - 1);
    out_info->safety_params.valid = true;
    out_info->safety_params.max_runtime_sec = 3600;
    return ESP_OK;
  }

  if (strcasecmp(component_id, "sensor_flow_raw") == 0 ||
      strcasecmp(component_id, "flow_raw") == 0 ||
      strcasecmp(component_id, "flow_raw_zjb1") == 0 ||
      strcasecmp(component_id, "RAW_FLOW") == 0 ||
      strcasecmp(component_id, "flow_meter_zjb1") == 0 ||
      strcasecmp(component_id, "flow-meter-zjb1") == 0) {
    memset(out_info, 0, sizeof(*out_info));
    strncpy(out_info->component_id, "flow_raw_zjb1",
            sizeof(out_info->component_id) - 1);
    strncpy(out_info->name, "Flow Meter ZJ-B1", sizeof(out_info->name) - 1);
    strncpy(out_info->role, "FLOW_RAW", sizeof(out_info->role) - 1);
    strncpy(out_info->supported_type_id, "flow-meter-zjb1",
            sizeof(out_info->supported_type_id) - 1);
    out_info->lifecycle_state = HW_LIFECYCLE_COMMISSIONED;
    out_info->deployment_status = HW_DEPLOYMENT_APPLIED;
    out_info->wiring.interface = HW_INTERFACE_GPIO;
    out_info->wiring.gpio = PIN_IN_FLOW_RAW_ZJB1; // GPIO 15
    strncpy(out_info->wiring.polarity, "ACTIVE_HIGH",
            sizeof(out_info->wiring.polarity) - 1);
    out_info->safety_params.valid = true;
    return ESP_OK;
  }

  if (strcasecmp(component_id, "sensor_flow_fert") == 0 ||
      strcasecmp(component_id, "flow_fert") == 0 ||
      strcasecmp(component_id, "flow_fert_fs400a") == 0 ||
      strcasecmp(component_id, "FERT_FLOW") == 0 ||
      strcasecmp(component_id, "flow_meter_fs400a") == 0 ||
      strcasecmp(component_id, "flow-meter-fs400a") == 0) {
    memset(out_info, 0, sizeof(*out_info));
    strncpy(out_info->component_id, "flow_fert_fs400a",
            sizeof(out_info->component_id) - 1);
    strncpy(out_info->name, "Flow Meter FS400A", sizeof(out_info->name) - 1);
    strncpy(out_info->role, "FLOW_FERT", sizeof(out_info->role) - 1);
    strncpy(out_info->supported_type_id, "flow-meter-fs400a",
            sizeof(out_info->supported_type_id) - 1);
    out_info->lifecycle_state = HW_LIFECYCLE_REMOVED;
    out_info->deployment_status = HW_DEPLOYMENT_UNKNOWN;
    out_info->wiring.interface = HW_INTERFACE_GPIO;
    out_info->wiring.gpio =
        -1; // FS400A purged, GPIO 16 reassigned to float_lower
    strncpy(out_info->wiring.polarity, "ACTIVE_HIGH",
            sizeof(out_info->wiring.polarity) - 1);
    out_info->safety_params.valid = true;
    return ESP_OK;
  }

  if (strcasecmp(component_id, "tank_mixing") == 0 ||
      strcasecmp(component_id, "mixing_tank") == 0 ||
      strcasecmp(component_id, "MIXING_TANK") == 0 ||
      strcasecmp(component_id, "tank") == 0) {
    memset(out_info, 0, sizeof(*out_info));
    strncpy(out_info->component_id, "tank_mixing",
            sizeof(out_info->component_id) - 1);
    strncpy(out_info->name, "Mixing Tank", sizeof(out_info->name) - 1);
    strncpy(out_info->role, "MIXING_TANK", sizeof(out_info->role) - 1);
    strncpy(out_info->supported_type_id, "mixing-tank",
            sizeof(out_info->supported_type_id) - 1);
    out_info->lifecycle_state = HW_LIFECYCLE_COMMISSIONED;
    out_info->deployment_status = HW_DEPLOYMENT_APPLIED;
    out_info->wiring.interface = HW_INTERFACE_VIRTUAL;
    out_info->wiring.gpio = -1;
    out_info->wiring.channel = -1;
    out_info->safety_params.valid = true;
    return ESP_OK;
  }

  if (strcasecmp(component_id, "float_lower") == 0 ||
      strcasecmp(component_id, "LOWER_FLOAT") == 0 ||
      strcasecmp(component_id, "float_switch") == 0 ||
      strcasecmp(component_id, "level_lower") == 0) {
    memset(out_info, 0, sizeof(*out_info));
    strncpy(out_info->component_id, "float_lower",
            sizeof(out_info->component_id) - 1);
    strncpy(out_info->name, "Lower Float Switch", sizeof(out_info->name) - 1);
    strncpy(out_info->role, "LOWER_FLOAT", sizeof(out_info->role) - 1);
    strncpy(out_info->supported_type_id, "lower-float",
            sizeof(out_info->supported_type_id) - 1);
    out_info->lifecycle_state = HW_LIFECYCLE_COMMISSIONED;
    out_info->deployment_status = HW_DEPLOYMENT_APPLIED;
    out_info->wiring.interface = HW_INTERFACE_GPIO;
    out_info->wiring.gpio = PIN_IN_FLOAT_LOWER; // GPIO 10
    strncpy(out_info->wiring.polarity, "ACTIVE_LOW",
            sizeof(out_info->wiring.polarity) - 1);
    out_info->safety_params.valid = true;
    return ESP_OK;
  }

  if (strcasecmp(component_id, "sensor_lux") == 0 ||
      strcasecmp(component_id, "sensor_light") == 0 ||
      strcasecmp(component_id, "bh1750") == 0 ||
      strcasecmp(component_id, "BH1750") == 0 ||
      strcasecmp(component_id, "light_sensor") == 0 ||
      strcasecmp(component_id, "LIGHT_SENSOR") == 0 ||
      strcasecmp(component_id, "light") == 0) {
    memset(out_info, 0, sizeof(*out_info));
    strncpy(out_info->component_id, "sensor_lux",
            sizeof(out_info->component_id) - 1);
    strncpy(out_info->name, "BH1750 Ambient Light Sensor", sizeof(out_info->name) - 1);
    strncpy(out_info->role, "LIGHT_SENSOR", sizeof(out_info->role) - 1);
    strncpy(out_info->supported_type_id, "bh1750-light",
            sizeof(out_info->supported_type_id) - 1);
    out_info->lifecycle_state = HW_LIFECYCLE_COMMISSIONED;
    out_info->deployment_status = HW_DEPLOYMENT_APPLIED;
    out_info->wiring.interface = HW_INTERFACE_I2C;
    out_info->wiring.gpio = -1;
    out_info->wiring.channel = 0;
    strncpy(out_info->wiring.address, "0x23", sizeof(out_info->wiring.address) - 1);
    out_info->safety_params.valid = true;
    return ESP_OK;
  }

  return ESP_ERR_NOT_FOUND;
}

esp_err_t hardware_registry_find_by_id(const char *component_id,
                                       hw_component_info_t *out_info) {
  esp_err_t err = find_by_id_internal(component_id, out_info);
  if (err == ESP_OK && out_info) {
    if (out_info->resource_id[0] == '\0' && out_info->component_id[0] != '\0') {
      safe_copy_str(out_info->resource_id, sizeof(out_info->resource_id),
                    out_info->component_id, NULL);
    }
  }
  return err;
}

esp_err_t hardware_registry_resolve_gpio(const char *component_id,
                                         int8_t *out_gpio) {
  if (!component_id || !out_gpio)
    return ESP_ERR_INVALID_ARG;
  hw_component_info_t info;
  esp_err_t err = hardware_registry_find_by_id(component_id, &info);
  if (err != ESP_OK)
    return err;
  if (info.wiring.gpio < 0)
    return ESP_ERR_NOT_FOUND;
  *out_gpio = info.wiring.gpio;
  return ESP_OK;
}

esp_err_t hardware_registry_resolve_channel(const char *component_id,
                                            int8_t *out_channel) {
  if (!component_id || !out_channel)
    return ESP_ERR_INVALID_ARG;
  hw_component_info_t info;
  esp_err_t err = hardware_registry_find_by_id(component_id, &info);
  if (err != ESP_OK)
    return err;
  if (info.wiring.channel < 0)
    return ESP_ERR_NOT_FOUND;
  *out_channel = info.wiring.channel;
  return ESP_OK;
}

bool hardware_registry_is_operational(const char *component_id) {
  if (!component_id)
    return false;
  hw_component_info_t info;
  if (hardware_registry_find_by_id(component_id, &info) != ESP_OK) {
    return false;
  }
  return (info.lifecycle_state == HW_LIFECYCLE_COMMISSIONED ||
          info.lifecycle_state == HW_LIFECYCLE_ENABLED);
}

esp_err_t hardware_registry_update_lifecycle(const char *component_id,
                                             hw_lifecycle_state_t new_state) {
  if (!component_id)
    return ESP_ERR_INVALID_ARG;
  for (size_t i = 0; i < s_active_count; i++) {
    if (strcmp(s_active_components[i].component_id, component_id) == 0) {
      s_active_components[i].lifecycle_state = new_state;
      ESP_LOGI(TAG, "Component '%s' lifecycle updated to %d", component_id,
               (int)new_state);
      return ESP_OK;
    }
  }
  return ESP_ERR_NOT_FOUND;
}

esp_err_t hardware_registry_clear(void) {
  s_active_count = 0;
  return ESP_OK;
}

bool hardware_registry_is_gh2(const char *gh_id) {
  if (!gh_id || !gh_id[0]) {
    return false;
  }

  /* 1. Explicit hardware assignment takes highest authority */
  for (size_t i = 0; i < s_active_count; i++) {
    const hw_component_info_t *c = &s_active_components[i];
    if (!c->assignment.gh_id[0] || strcasecmp(c->assignment.gh_id, gh_id) != 0) {
      continue;
    }
    if (strcasecmp(c->component_id, "pump_dist_gh2") == 0 ||
        strcasecmp(c->component_id, "valve_gh2") == 0 ||
        strcasecmp(c->component_id, "float_lower_gh2") == 0 ||
        strcasecmp(c->role, "DIST_PUMP_GH2") == 0 ||
        strcasecmp(c->role, "VALVE_GH2") == 0 ||
        strcasecmp(c->role, "LOWER_FLOAT_GH2") == 0) {
      return true;
    }
    if (strcasecmp(c->component_id, "pump_dist") == 0 ||
        strcasecmp(c->component_id, "valve_gh1") == 0 ||
        strcasecmp(c->component_id, "float_lower") == 0 ||
        strcasecmp(c->role, "VALVE_GH1") == 0) {
      return false;
    }
  }

  /* 2. Topology pool active greenhouse order (0 = GH 1, 1 = GH 2) */
  int topo_idx = topology_pool_get_greenhouse_index(gh_id);
  if (topo_idx >= 0) {
    return (topo_idx == 1);
  }

  /* 3. Name / alias fallback */
  return (strcasecmp(gh_id, "gh2") == 0 || strcasecmp(gh_id, "gh-2") == 0 ||
          strcasecmp(gh_id, "gh_2") == 0 || strcasestr(gh_id, "gh-2") != NULL ||
          strcasestr(gh_id, "gh_2") != NULL || strcasestr(gh_id, "gh2") != NULL);
}

const char *hardware_registry_get_default_json(void) {
  return "{\"components\":[]}";
}
