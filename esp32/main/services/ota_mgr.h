#pragma once

#include <esp_err.h>
#include <stdbool.h>
#include "esp_http_server.h"

#ifdef __cplusplus
extern "C" {
#endif

/**
 * @file ota_mgr.h
 * @brief Authoritative Over-The-Air (OTA) firmware update manager for AgroTech ESP32-S3.
 *
 * Implements secure chunked firmware upload, image header validation (magic 0xE9,
 * target chip ESP32-S3, project name match), greenhouse operational interlocks
 * (rejects update when mixing, delivery, or well pump is active), pre-reboot
 * actuator fail-safe shutdown, and application health-based automatic rollback.
 */

/**
 * @brief Initialize OTA health check on boot.
 *
 * If the running partition is in ESP_OTA_IMG_PENDING_VERIFY state,
 * evaluates critical services (Wi-Fi connectivity, NVS/SPIFFS storage, Task Watchdog).
 * If healthy, marks the app valid via esp_ota_mark_app_valid_cancel_rollback().
 * If health check fails or a crash occurs, bootloader rolls back automatically.
 */
esp_err_t ota_mgr_init_health_check(void);

/**
 * @brief HTTP POST handler for /api/v1/system/firmware-update.
 */
esp_err_t ota_mgr_http_firmware_update_handler(httpd_req_t *req);

/**
 * @brief Register the OTA firmware update route with the HTTP server.
 *
 * @param server Handle to active HTTP server instance.
 */
void ota_mgr_register_routes(httpd_handle_t server);

#ifdef __cplusplus
}
#endif

