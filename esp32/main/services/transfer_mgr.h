#pragma once

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>
#include "esp_err.h"

#ifdef __cplusplus
extern "C" {
#endif

#define MAX_TRANSFER_GH_SLOTS 4

typedef enum {
  TRANSFER_STOP_NONE = 0,
  TRANSFER_STOP_FLOAT_EMPTY,    /* Normal completion: mixing tank lower float reached DRY */
  TRANSFER_STOP_TARGET_VOLUME,  /* Normal completion: target delivery volume reached */
  TRANSFER_STOP_MAX_DURATION,   /* Normal/timeout completion: max duration reached */
  TRANSFER_STOP_MANUAL_ABORT,   /* Aborted by operator or schedule deletion/purge */
  TRANSFER_STOP_SAFETY_FAULT,   /* Aborted by E-stop, safety monitor, or dry-run precheck */
  TRANSFER_STOP_ACTUATOR_ERROR  /* Failed to acquire or activate distribution actuator */
} transfer_stop_reason_t;

typedef enum {
  TRANSFER_STATE_IDLE = 0,
  TRANSFER_STATE_PUMPING,
  TRANSFER_STATE_COMPLETE,
  TRANSFER_STATE_ERROR,
  TRANSFER_STATE_ABORTED
} transfer_state_t;

typedef struct {
  char gh_id[32];
  char complex_id[32];
  char cycle_id[64];
  char schedule_id[64];
  char schedule_name[64];
  char occurrence_id[64];
  char batch_id[48];
  int64_t occ_time;
  uint32_t max_duration_sec;
  uint32_t target_volume_ml;
  char mixing_tank_id[32];
  char delivery_pump_id[32];
  char mixing_pump_id[32];
  char routing_valve_id[32];
  char level_sensor_id[32];
  char flow_sensor_id[32];
  bool is_manual_bypass;
} transfer_protocol_request_t;

typedef struct {
  bool active;
  char gh_id[32];
  char complex_id[32];
  char cycle_id[64];
  char schedule_id[64];
  char schedule_name[64];
  char occurrence_id[64];
  char batch_id[48];
  int64_t occ_time;
  char mixing_tank_id[32];
  char delivery_pump_id[32];
  char mixing_pump_id[32];
  char routing_valve_id[32];
  char level_sensor_id[32];
  char flow_sensor_id[32];
  bool is_manual_bypass;
  int64_t started_at;
  uint32_t elapsed_sec;
  uint32_t max_duration_sec;
  uint32_t delivered_volume_ml;
  uint32_t target_volume_ml;
  bool volume_measured;
  transfer_stop_reason_t stop_reason;
  char error_code[48];
  char affected_component_id[32];
} transfer_slot_status_t;

typedef void (*transfer_completion_cb_t)(const transfer_slot_status_t *status,
                                         bool success);

/**
 * @brief Initialize the Water Transfer & Fertigation Protocol Manager.
 */
esp_err_t transfer_mgr_init(void);

/**
 * @brief Start a generic water transfer operation (source pump + destination valve).
 */
esp_err_t transfer_mgr_start(const char *source_pump_id,
                             const char *dest_valve_id, uint32_t duration_sec);

/**
 * @brief Stop generic water transfer operation.
 */
esp_err_t transfer_mgr_stop(void);

/**
 * @brief Get generic water transfer state.
 */
transfer_state_t transfer_mgr_get_state(void);

/**
 * @brief Check if generic or fertigation water transfer is currently active.
 */
bool transfer_mgr_is_active(void);

/**
 * @brief Register callback invoked when a GH water transfer/fertigation finishes.
 */
void transfer_mgr_register_completion_cb(transfer_completion_cb_t cb);

/**
 * @brief Resolve GH-specific water transfer components from executionPlan JSON
 * and the active hardware registry (supports both Single-GH and Multi-GH).
 */
esp_err_t transfer_mgr_resolve_gh_components(
    const char *gh_id, const char *payload_json,
    transfer_protocol_request_t *inout_req);

/**
 * @brief Execute the Water Transfer / Fertigation Protocol for a target GH.
 * Validates safety interlocks, GH target & actuator configuration, mixing tank
 * lower float sensor, and physically activates actuators before setting
 * active/distributing state.
 */
esp_err_t protocol_water_transfer_start(const transfer_protocol_request_t *req,
                                        char *out_err, size_t max_err_len);

/**
 * @brief Alias for protocol_water_transfer_start.
 */
esp_err_t transfer_mgr_start_fertigation(const transfer_protocol_request_t *req,
                                         char *out_err, size_t max_err_len);

/**
 * @brief Convenience wrapper to start scheduled fertigation water transfer for a GH.
 */
esp_err_t transfer_mgr_start_fertigation_simple(const char *gh_id,
                                                int64_t occ_time,
                                                uint32_t max_duration_sec);

/**
 * @brief Start manual bypass water transfer for a GH (still protected by lower float auto-stop).
 */
esp_err_t transfer_mgr_start_fertigation_bypass(const char *gh_id,
                                                uint32_t duration_sec);

/**
 * @brief Stop active fertigation water transfer for a specific GH.
 */
esp_err_t transfer_mgr_stop_gh(const char *gh_id, const char *reason);

/**
 * @brief Stop all active fertigation water transfers across all GHs.
 */
esp_err_t transfer_mgr_stop_all(const char *reason);

/**
 * @brief Check if any GH is currently executing fertigation water transfer.
 */
bool transfer_mgr_is_fertigation_running(void);

/**
 * @brief Check if a specific GH is currently executing fertigation water transfer.
 */
bool transfer_mgr_is_gh_running(const char *gh_id);

/**
 * @brief Query the water transfer slot status for a specific GH.
 */
esp_err_t transfer_mgr_get_gh_status(const char *gh_id,
                                     transfer_slot_status_t *out_status);

/**
 * @brief Check if active fertigation/transfer delivery worker task is alive and healthy.
 */
bool transfer_mgr_is_active_delivery_healthy(void);

#ifdef __cplusplus
}
#endif
