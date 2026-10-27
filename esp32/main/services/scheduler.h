#pragma once

#include <stdint.h>
#include <stdbool.h>
#include <stddef.h>
#include <time.h>
#include "esp_err.h"
#include "services/command_mgr.h"
#include "services/protocol_mixing.h"

#ifdef __cplusplus
extern "C" {
#endif

typedef enum {
    SCHED_TYPE_DAILY = 0,
    SCHED_TYPE_INTERVAL,
    SCHED_TYPE_ONCE
} schedule_type_t;

typedef enum {
    SCHED_ACTION_FERTIGATION = 0,
    SCHED_ACTION_WATER_PUMP,
    SCHED_ACTION_FAN_TOGGLE,
    SCHED_ACTION_LIGHTING_OFF,
    SCHED_ACTION_CUSTOM
} schedule_action_t;

/* Summary used by the legacy read-only schedule endpoint. Runtime authority is
 * the deployed compiled schedule set, not these writable legacy entries. */
typedef struct {
    char id[40];
    bool enabled;
    schedule_type_t type;
    schedule_action_t action;
    uint32_t duration_sec;
    uint8_t hour;
    uint8_t minute;
    uint8_t days_of_week;
    uint32_t interval_min;
    int64_t last_execution_timestamp;
    bool is_running;
    char current_command_id[40];
} schedule_entry_t;

/** Initialize the local ESP32 runtime scheduler. */
esp_err_t scheduler_init(void);

/** Legacy write APIs are retained only for source compatibility; they are not executable. */
esp_err_t scheduler_add_entry(const schedule_entry_t *entry);
esp_err_t scheduler_remove_entry(const char *id);
esp_err_t scheduler_get_all(schedule_entry_t *out_entries, size_t max_entries, size_t *out_count);
esp_err_t scheduler_clear_all(void);

/**
 * Persist and activate a validated compiled schedule set for the current
 * Active Configuration. Runtime parsing is performed before commit so a bad
 * payload cannot replace the previously active compiled set.
 */
esp_err_t scheduler_deploy_compiled_json(const char *json_str);
esp_err_t scheduler_get_compiled_json(char *out_buf, size_t max_len, size_t *out_len);
esp_err_t scheduler_clear_compiled(void);

/** One deterministic scheduler evaluation pass. Useful for host/simulation tests. */
esp_err_t scheduler_evaluate_at(time_t now);

/**
 * @brief Checks if any Well Pump schedule is currently active at epoch time 'now'.
 * If active, returns true and populates out_remaining_sec and out_schedule_id.
 * Schedule condition: schedule_start <= now < schedule_end
 */
bool scheduler_is_well_pump_schedule_active(time_t now, uint32_t *out_remaining_sec, char *out_schedule_id, size_t id_len);

/**
 * @brief Checks if any Fan / Blower schedule is currently active at epoch time 'now'.
 * If active, returns true and populates out_remaining_sec, out_schedule_id, and out_component_id.
 * If target_component is non-NULL (e.g. "fan_blower"), filters for that fan.
 * Schedule condition: schedule_start <= now < schedule_end
 */
bool scheduler_is_fan_schedule_active(time_t now, const char *target_component, uint32_t *out_remaining_sec, char *out_schedule_id, size_t id_len, char *out_component_id, size_t comp_len);

/**
 * @brief Reconcile Fan / Blower physical actuator states against current active schedules.
 */
esp_err_t scheduler_reconcile_fan_schedule(time_t now);

/**
 * @brief Reconcile dedicated Lighting physical actuator state against scheduled OFF events.
 * Lighting can only be turned OFF by schedule; scheduled ON is forbidden.
 */
esp_err_t scheduler_reconcile_lighting_schedule(time_t now);

/**
 * @brief Reconcile Fertigation/Mixing schedules and trigger protocol_mixing when mixing time arrives.
 */
esp_err_t scheduler_reconcile_mixing_schedule(time_t now);

/**
 * @brief Check if scheduled protocol_mixing is currently executing.
 */
bool scheduler_is_mixing_running(void);

/**
 * @brief Get elapsed time in seconds since the currently active mixing process started.
 * Returns 0 if mixing is not active.
 */
uint32_t scheduler_get_mixing_elapsed_sec(void);

/**
 * @brief Get start epoch (seconds) of active mixing process, or 0 if inactive.
 */
time_t scheduler_get_mixing_start_epoch(void);

/**
 * @brief Get snapshot of live mixing results and intermediate flow meter metrics.
 */
esp_err_t scheduler_get_active_mixing_result(mixing_result_t *out_res);

/**
 * @brief Get active mixing protocol configuration.
 */
esp_err_t scheduler_get_active_mixing_config(mixing_protocol_config_t *out_cfg);

/**
 * @brief Schedule one-shot deferred lazy_start recovery after boot is complete.
 */
esp_err_t scheduler_schedule_lazy_start(void);

/**
 * @brief Check if one-shot lazy_start recovery has completed.
 */
bool scheduler_is_lazy_start_done(void);

/* P2.3-final: keputusan operator untuk occurrence yang missed.
 * do_continue=true -> validasi lalu PENDING; false -> SKIPPED permanen.
 * Idempoten: bila sudah diputuskan, kembalikan hasil tersimpan.
 * Return ESP_OK bila berhasil; err_code diisi kode stabil bila gagal. */
esp_err_t scheduler_decide_occurrence(const char *occurrence_id, bool do_continue,
                                      char *err_code, size_t err_len);

/**
 * @brief Find the next scheduled start time for Well Pump.
 * Returns true if an upcoming schedule was found, populating out_next_time (e.g. "14:00").
 */
bool scheduler_get_well_pump_next_schedule(time_t now, char *out_next_time, size_t len);

typedef enum {
    OCC_STATE_PENDING = 0,
    OCC_STATE_PREPARING,
    OCC_STATE_WAITING_BATCH,
    OCC_STATE_READY_TO_SEND,
    OCC_STATE_DISTRIBUTING,
    OCC_STATE_COMPLETED,
    OCC_STATE_FAILED,
    OCC_STATE_AWAITING_DECISION /* P2.3-final: missed, menunggu pilihan operator */
} occurrence_state_t;

typedef enum {
    QUEUE_STATE_PENDING = 0,
    QUEUE_STATE_DISPATCHED,
    QUEUE_STATE_ACTIVE,
    QUEUE_STATE_COMPLETED,
    QUEUE_STATE_FAILED
} queue_entry_state_t;

typedef struct {
    char queue_id[48];
    char command_id[48];
    char occurrence_id[64];
    char schedule_id[40];
    char gh_id[40];
    char batch_id[48];
    queue_entry_state_t state;
    int64_t dispatched_at_ms;
    uint32_t config_version;
    char error_code[32];
    char affected_component_id[32];
} dosing_queue_entry_t;

typedef struct {
    char occurrence_id[64];
    char schedule_id[40];
    char linked_schedule_id[48];
    char action[16];
    char complex_id[40];
    char gh_id[40];
    int64_t scheduled_timestamp;
    int64_t paired_fertigation_ts;
    occurrence_state_t state;
    char queue_id[48];
    char batch_id[48];
    char error_code[32];
    char affected_component_id[32];
    int32_t target_water_ml;
    int32_t dosing_a_ml;
    int32_t dosing_b_ml;
    uint8_t threshold_percent;
    uint32_t post_mix_duration_sec;
    uint32_t actual_water_ml;
    uint32_t actual_duration_sec;
    bool volume_measured;
    int64_t completed_timestamp;
    char schedule_name[64];
} today_occurrence_t;

esp_err_t scheduler_get_dosing_queue(dosing_queue_entry_t *out_entries, size_t max_entries, size_t *out_count);
esp_err_t scheduler_get_today_occurrences(today_occurrence_t *out_occurrences, size_t max_occurrences, size_t *out_count);
esp_err_t scheduler_get_next_occurrence(today_occurrence_t *out_occ);

/** Check if today's daily schedule trigger has been executed for the current calendar date. */
bool scheduler_is_daily_triggered_today(void);

/** Force trigger today's daily schedule materialization and queueing (if not yet triggered or on operator request). */
esp_err_t scheduler_trigger_daily_now(void);

/**
 * Synchronize and activate runtime schedules directly from stored schedule intents
 * (/spiffs/sched_intents.json). Ensures physical execution even when browser compiler
 * has not pushed a separate compiled bundle.
 */
esp_err_t scheduler_sync_intents(void);

/**
 * Total reset: wipe all stored schedule intents from SPIFFS/NVS, clear compiled
 * schedules, empty today occurrences, clear dosing queue, and discard batch.
 */
esp_err_t scheduler_clear_all_intents_and_compiled(void);

/**
 * Super-user purge: purge all uncompleted today occurrences, queued dosing entries,
 * resource locks, and markers belonging to a specific schedule (and optional linked partner)
 * when the schedule intent is deleted. Also halts physical batch if currently executing.
 */
esp_err_t scheduler_purge_occurrences_for_schedule(const char *schedule_id, const char *linked_id);
bool scheduler_is_mixing_running(void);
bool scheduler_is_fertigation_running(void);
esp_err_t scheduler_abort_fertigation(void);
esp_err_t scheduler_abort_mixing(void);
esp_err_t scheduler_cancel_mixing_batch(const char *reason);
esp_err_t scheduler_discard_mixing_batch(void);
esp_err_t scheduler_discard_batch(const char *gh_id, const char *batch_id, const char *occurrence_id, const char *reason);
esp_err_t scheduler_pause_mixing(void);
esp_err_t scheduler_resume_mixing_from_pool(const mixing_pool_t *pool);
esp_err_t scheduler_start_mixing_from_payload(const char *json_payload);
esp_err_t scheduler_start_fertigation_worker(const char *gh_id, const char *occurrence_id);
esp_err_t scheduler_start_fertigation_worker_bypass(const char *gh_id, uint32_t duration_sec);
bool scheduler_is_batch_ready(const char *gh_id);
bool scheduler_has_upcoming_fertigation_within(const char *gh_id, time_t now, uint32_t window_sec);
int64_t scheduler_get_fertigation_execution_cutoff(const char *gh_id, int64_t occ_time);

#ifdef __cplusplus
}
#endif
