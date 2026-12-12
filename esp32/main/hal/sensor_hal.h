#pragma once

#include <stdint.h>
#include <stdbool.h>
#include <stddef.h>
#include "esp_err.h"

#ifdef __cplusplus
extern "C" {
#endif

typedef enum {
    SENSOR_STATE_VALID = 0,
    SENSOR_STATE_INVALID,
    SENSOR_STATE_STALE,
    SENSOR_STATE_TIMEOUT,
    SENSOR_STATE_DISCONNECTED,
    SENSOR_STATE_OUT_OF_RANGE,
    SENSOR_STATE_UNAVAILABLE,
    SENSOR_STATE_RETRY_EXHAUSTED
} sensor_state_t;

/* sensor_retry_max10 Protocol states */
typedef enum {
    SENSOR_RETRY_STATE_ONLINE = 0,
    SENSOR_RETRY_STATE_RETRYING,
    SENSOR_RETRY_STATE_RETRY_EXHAUSTED,
    SENSOR_RETRY_STATE_UNAVAILABLE,
    SENSOR_RETRY_STATE_STALE
} sensor_retry_state_t;

typedef struct {
    sensor_retry_state_t state;
    uint8_t retry_count;          /* 0 when online/idle; 1..10 during retries; 10 when exhausted */
    bool in_failure_episode;      /* true once initial attempt fails */
    bool manual_retry_pending;    /* true when operator triggered manual retry */
    int64_t last_attempt_ms;
    int64_t next_retry_ms;
} sensor_retry_tracker_t;

typedef enum {
    SENSOR_TYPE_TEMPERATURE = 0,
    SENSOR_TYPE_HUMIDITY,
    SENSOR_TYPE_LIGHT,
    SENSOR_TYPE_LEVEL,
    SENSOR_TYPE_FLOW,
    SENSOR_TYPE_PRESSURE,
    SENSOR_TYPE_PH,
    SENSOR_TYPE_EC,
    SENSOR_TYPE_DOSING_OUTPUT,
    SENSOR_TYPE_UNKNOWN
} sensor_type_t;

typedef struct {
    char sensor_id[40];
    sensor_type_t sensor_type;
    char source[32];
    int8_t channel;
    char unit[16];
    uint32_t sampling_interval_ms;
    char calibration_reference[40];
    char calibration_type[24];
    uint32_t calibration_version;
    float min_value;
    float max_value;
    bool has_validity_range;
    bool installed;
} sensor_descriptor_t;

typedef struct {
    char sensor_id[40];
    sensor_state_t state;
    float value;
    char unit[16];
    int64_t timestamp_ms;
    char calibration_reference[40];
    char calibration_type[24];
    bool has_value;
    /* sensor_retry_max10 protocol */
    sensor_retry_state_t retry_state;
    uint8_t retry_count;
    uint8_t max_retries;
} sensor_component_sample_t;

typedef struct {
    float temperature_c;
    sensor_state_t temp_state;
    int64_t temp_updated_ms;       /* Monotonic ms of last accepted DS18B20 sample */

    /* GY-SHT31 ENVIRONMENTAL SENSOR GH 1 (I2C 0x44, legacy dht22_* field names) */
    float dht22_temperature_c;
    float dht22_humidity_rh;
    sensor_state_t dht22_state;

    /* GY-SHT31 ENVIRONMENTAL SENSOR GH 2 (I2C 0x45, ADR -> VCC 3.3V) */
    float sht31_gh2_temperature_c;
    float sht31_gh2_humidity_rh;
    sensor_state_t sht31_gh2_state;

    /* sensor_retry_max10 Protocol fields */
    sensor_retry_state_t dht22_retry_state;
    uint8_t dht22_retry_count;
    sensor_retry_state_t ds18b20_retry_state;
    uint8_t ds18b20_retry_count;
    sensor_retry_state_t light_retry_state;
    uint8_t light_retry_count;

    /* RAW WATER FLOW SENSOR (ZJ-B1, GPIO 15) */
    float flow_rate_raw_zjb1_lpm;
    uint32_t total_pulses_raw_zjb1;
    float total_liters_raw_zjb1;
    uint32_t total_ml_raw_zjb1;
    bool raw_zjb1_calibrated;      /* False if unverified / CALIBRATION REQUIRED */

    /* FERTIGATION DELIVERY FLOW SENSOR (FS400A G1", GPIO 16, canonical F = 4.8 * Q) */
    float flow_rate_fert_fs400a_lpm;
    uint32_t total_pulses_fert_fs400a;
    float total_liters_fert_fs400a;
    uint32_t total_ml_fert_fs400a;
    bool fert_fs400a_calibrated;

    /* BH1750 / GY-302 AMBIENT LIGHT SENSOR (I2C, Address 0x23) */
    float light_lux;
    sensor_state_t light_state;

    bool float_lower_ok;
    bool float_lower_gh2_ok;
    bool tamper_loop_ok;
    int64_t last_sample_timestamp;
} sensor_readings_t;

/* Backward compatibility aliases (OBSOLETE: YF-B1 replaced by ZJ-B1) */
#define flow_rate_yfb1_lpm      flow_rate_raw_zjb1_lpm
#define total_pulses_yfb1       total_pulses_raw_zjb1
#define total_liters_yfb1       total_liters_raw_zjb1
#define total_ml_yfb1           total_ml_raw_zjb1

#define flow_rate_fs400a_lpm    flow_rate_fert_fs400a_lpm
#define total_pulses_fs400a     total_pulses_fert_fs400a
#define total_liters_fs400a     total_liters_fert_fs400a
#define total_ml_fs400a         total_ml_fert_fs400a

/**
 * @brief Initialize sensor inputs (flow meter pulse counters, DS18B20 1-Wire, float switch).
 */
esp_err_t sensor_hal_init(void);

/**
 * @brief Poll and debounce the anti-theft tamper loop security pin (GPIO 47).
 * @return true if loop is intact/closed to GND (TAMPER OK), false if open/cut.
 */
bool sensor_hal_poll_tamper(void);

/**
 * @brief Poll and update all sensor readings.
 */
esp_err_t sensor_hal_poll(void);
/** Reconcile configuration-driven sensor GPIO/ADC bindings after an active configuration change. */
esp_err_t sensor_hal_reconfigure_from_registry(void);

/**
 * @brief Get latest snapshot of sensor readings.
 */
esp_err_t sensor_hal_get_readings(sensor_readings_t *out_readings);

/**
 * @brief Reset accumulated pulse / volume counters.
 */
void sensor_hal_reset_counters(void);

/**
 * @brief Directly read physical raw water flow sensor (ZJ-B1 GPIO 15) cumulative pulse count.
 * Operates with single-cycle atomic read directly from hardware ISR accumulator.
 */
uint32_t sensor_hal_get_raw_flow_pulses(void);

/**
 * @brief Directly read physical fertigation delivery flow sensor (FS400A GPIO 16) cumulative pulse count.
 */
uint32_t sensor_hal_get_fert_flow_pulses(void);

/** Configuration-driven generic sensor abstraction. */
esp_err_t sensor_hal_get_descriptor(const char *sensor_id, sensor_descriptor_t *out_descriptor);
esp_err_t sensor_hal_get_component_sample(const char *sensor_id, sensor_component_sample_t *out_sample);
/** Return accumulated measured volume in mL for a configured FLOW sensor. */
esp_err_t sensor_hal_get_component_accumulated_ml(const char *sensor_id, uint32_t *out_ml);
size_t sensor_hal_list_configured(sensor_descriptor_t *out_descriptors, size_t max_count);

/* sensor_retry_max10 protocol functions */
const char *sensor_retry_state_to_str(sensor_retry_state_t state);
bool sensor_hal_is_retry_eligible(const char *sensor_id);
esp_err_t sensor_hal_manual_retry(const char *sensor_id);
esp_err_t sensor_hal_get_retry_info(const char *sensor_id, sensor_retry_state_t *out_state, uint8_t *out_count);

#ifdef __cplusplus
}
#endif
