#pragma once

#include <stdbool.h>
#include <stdint.h>
#include <stddef.h>
#include "esp_err.h"
#include "cJSON.h"
#include "services/well_pump_mgr.h"

#ifdef __cplusplus
extern "C" {
#endif

#define WELL_PUMP_LOG_MAX_BATCH_LIMIT 30

/**
 * @brief Initialize Well Pump Logger subsystem and storage mutex.
 * Safe to call multiple times. Does NOT create false logs on boot/restart.
 */
esp_err_t well_pump_logger_init(void);

/**
 * @brief Record the beginning of a Well Pump operational cycle.
 * Captures monotonic start timestamp and initial activation source.
 * Repeated ON calls while a cycle is already in progress are ignored.
 *
 * @param source Activation source (WELL_PUMP_SOURCE_WEB_UI, WELL_PUMP_SOURCE_PHYSICAL_BTN, WELL_PUMP_SOURCE_SCHEDULE)
 */
void well_pump_logger_start_cycle(well_pump_source_t source);

/**
 * @brief Record the completion of a Well Pump operational cycle.
 * Calculates duration via monotonic timer, retrieves completion local time,
 * formats log entry, preserves initial activation source, and appends to persistent storage.
 * Repeated OFF calls or calls when no cycle is active are safely ignored.
 *
 * @param success True if pump successfully operated and stopped.
 */
void well_pump_logger_stop_cycle(bool success);

/**
 * @brief Query paginated historical logs in reverse chronological order (latest first).
 *
 * @param cursor Offset of logs to skip in reverse chronological order (0 for latest batch).
 * @param limit Maximum number of log entries to retrieve (clamped to max 30).
 * @return cJSON* Object containing { items: [...], total: int, hasMore: bool, nextCursor: int|null }. Caller must cJSON_Delete().
 */
cJSON *well_pump_logger_get_logs_json(int cursor, int limit);

#ifdef __cplusplus
}
#endif
