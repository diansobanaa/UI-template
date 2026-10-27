#pragma once

#include <stdbool.h>
#include <stdint.h>
#include <time.h>
#include "esp_err.h"

#ifdef __cplusplus
extern "C" {
#endif

#define WELL_PUMP_MAX_MANUAL_RUNTIME_SEC 1800U /* 30 minutes hard ceiling per spec (P2.5) */
#define WELL_PUMP_MAX_SCHEDULE_RUNTIME_SEC 1800U /* 30 minutes hard ceiling for schedule-driven runs (P2.5) */
#define WELL_PUMP_DEFAULT_WEB_MANUAL_RUNTIME_SEC 900U /* 15 minutes default for Web UI manual activation */

typedef enum {
    WELL_PUMP_SOURCE_NONE = 0,
    WELL_PUMP_SOURCE_WEB_UI,
    WELL_PUMP_SOURCE_PHYSICAL_BTN,
    WELL_PUMP_SOURCE_SCHEDULE
} well_pump_source_t;

typedef struct {
    bool on;
    bool is_manual_session_active;
    uint32_t max_runtime_sec;
    uint32_t elapsed_sec;
    uint32_t remaining_sec;
    char stop_reason[48];      /* e.g. "MANUAL_RUNTIME_LIMIT_REACHED", "OPERATOR_OFF", "SAFETY_ESTOP", "SCHEDULE_STOP" */
    char active_schedule_id[40];
    char source[20];           /* "WEB_UI", "PHYSICAL_BTN", "SCHEDULE", "NONE" */
} well_pump_status_t;

/**
 * @brief Initialize the Well Pump manager and start monitoring.
 */
esp_err_t well_pump_mgr_init(void);

/**
 * @brief Start manual ON operation with 30-minute runtime ceiling.
 * Repeated ON while already running does NOT extend the deadline.
 */
esp_err_t well_pump_manual_start(uint32_t duration_sec);

/**
 * @brief Stop manual operation immediately.
 * Cancels active 30-minute timer and clears manual session.
 */
esp_err_t well_pump_manual_stop(const char *reason);

/**
 * @brief Handle physical panel toggle (GPIO 39 / Button 2).
 * Toggles Well Pump output with 30-minute ceiling on start.
 */
void well_pump_toggle_physical(void);

/**
 * @brief Safety hook: forces Well Pump OFF immediately and invalidates manual session.
 */
void well_pump_emergency_stop(void);

/**
 * @brief Evaluate the active schedule while honoring manual operator overrides.
 */
esp_err_t well_pump_reconcile_schedule(time_t now);

/**
 * @brief Query current authoritative status of Well Pump.
 */
esp_err_t well_pump_get_status(well_pump_status_t *out_status);

#ifdef __cplusplus
}
#endif
