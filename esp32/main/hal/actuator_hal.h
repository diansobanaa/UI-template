#pragma once

#include <stdint.h>
#include <stdbool.h>
#include "esp_err.h"

#ifdef __cplusplus
extern "C" {
#endif

typedef enum {
    ACTUATOR_OWNER_NONE = 0,
    ACTUATOR_OWNER_MANUAL,
    ACTUATOR_OWNER_SCHEDULER,
    ACTUATOR_OWNER_FERTIGATION,
    ACTUATOR_OWNER_TRANSFER,
    ACTUATOR_OWNER_CALIBRATION,
    ACTUATOR_OWNER_SAFETY
} actuator_owner_t;

typedef enum {
    ACTUATOR_SOURCE_STARTUP = 0,
    ACTUATOR_SOURCE_MANUAL,
    ACTUATOR_SOURCE_SCHEDULER,
    ACTUATOR_SOURCE_FERTIGATION,
    ACTUATOR_SOURCE_TRANSFER,
    ACTUATOR_SOURCE_CALIBRATION,
    ACTUATOR_SOURCE_SAFETY,
    ACTUATOR_SOURCE_ALARM
} actuator_source_t;

typedef enum {
    ACTUATOR_WELL_PUMP = 0,
    ACTUATOR_DIST_PUMP,
    ACTUATOR_DIST_PUMP_GH2,
    ACTUATOR_RAW_SUBMERSIBLE,
    ACTUATOR_DOSING_A,
    ACTUATOR_DOSING_B,
    ACTUATOR_COOLING_FAN,
    ACTUATOR_BLOWER_FAN,
    ACTUATOR_MIXING_PUMP,
    ACTUATOR_GH_LIGHT,
    ACTUATOR_VALVE_GH1,
    ACTUATOR_VALVE_GH2,
    ACTUATOR_ERROR_LAMP,
    ACTUATOR_BUZZER,
    ACTUATOR_MAX_COUNT
} actuator_id_t;

typedef struct {
    actuator_id_t id;
    const char *name;
    uint8_t gpio_num;
    bool is_on;
    bool is_interlocked;
    actuator_owner_t owner;
    uint32_t run_time_seconds;
    uint8_t active_level; // 0 for Active-LOW, 1 for Active-HIGH
} actuator_status_t;

/**
 * @brief Initialize all actuator GPIOs to safe OFF state.
 */
esp_err_t actuator_hal_init(void);

/**
 * @brief Turn an actuator ON or OFF with safety interlock checks.
 */
esp_err_t actuator_hal_set(actuator_id_t id, bool on);

/**
 * @brief Turn an actuator ON or OFF by logical component ID with dynamic registry resolution and lifecycle checks.
 */
esp_err_t actuator_hal_set_by_component_id(const char *component_id, bool on);

/**
 * @brief Authoritative actuator request boundary with traceable source and reason.
 *
 * All normal actuator requests should use this API. The legacy setters remain
 * compatibility aliases and still execute through the same physical boundary.
 */
esp_err_t actuator_hal_request(actuator_id_t id, bool on,
                               actuator_source_t source, const char *reason);
esp_err_t actuator_hal_request_component(const char *component_id, bool on,
                                         actuator_source_t source, const char *reason);

/** Drive all compile-time actuator outputs inactive before full firmware init. */
esp_err_t actuator_hal_bootstrap_safe_off(void);

/** Force all compile-time and dynamic actuator outputs OFF before system restart/OTA. */
esp_err_t actuator_hal_emergency_shutdown_all(void);

/**
 * @brief Get current physical and logical state of an actuator.
 */
bool actuator_hal_get_state(actuator_id_t id);

/** Resolve a configured component to the legacy compatibility actuator slot by role. */
esp_err_t actuator_hal_find_id_by_component_id(const char *component_id, actuator_id_t *out_id);

/** Return dynamic configured component state/owner and current runtime. */
esp_err_t actuator_hal_get_component_status(const char *component_id, bool *out_on, actuator_owner_t *out_owner, uint32_t *out_runtime_seconds);

/** Acquire/release a configured logical component without depending on legacy actuator enums. */
esp_err_t actuator_hal_acquire_component(const char *component_id, actuator_owner_t owner);
esp_err_t actuator_hal_release_component(const char *component_id, actuator_owner_t owner);

/** Stop a configured component and clear its normal command ownership. */
esp_err_t actuator_hal_stop_component(const char *component_id, actuator_owner_t owner);

/** Force a configured component OFF and retain a SAFETY ownership lock. */
esp_err_t actuator_hal_force_off_component(const char *component_id);

/** Clear SAFETY ownership locks after an explicit validated recovery. */
esp_err_t actuator_hal_clear_safety_locks(void);

/**
 * @brief Get complete status structure for an actuator.
 */
esp_err_t actuator_hal_get_status(actuator_id_t id, actuator_status_t *out_status);

/**
 * @brief Enforce hardware Emergency Stop: immediately turns all actuators OFF and latches.
 */
void actuator_hal_emergency_stop(void);

/**
 * @brief Acquire ownership of an actuator to prevent concurrent control.
 */
esp_err_t actuator_hal_acquire(actuator_id_t id, actuator_owner_t owner);

/**
 * @brief Release ownership of an actuator.
 */
esp_err_t actuator_hal_release(actuator_id_t id, actuator_owner_t owner);

/**
 * @brief Clear the emergency stop latch.
 */
void actuator_hal_resume(void);

/**
 * @brief Directly control the physical alarm buzzer state without being blocked by E-Stop.
 * Authoritative physical control used by alarm_mgr.
 */
esp_err_t actuator_hal_buzzer_set_raw(bool on);

/**
 * @brief Enable or disable dry-run interlock bypass for distribution pump (pump_dist).
 * Used for operator-initiated water transfer bypass and tank draining.
 */
void actuator_hal_set_dist_dry_run_bypass(bool bypass);
bool actuator_hal_get_dist_dry_run_bypass(void);

/**
 * @brief Check if emergency stop is currently latched.
 */
bool actuator_hal_is_emergency_stopped(void);

#ifdef __cplusplus
}
#endif
