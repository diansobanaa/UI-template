#include "services/ota_mgr.h"
#include "esp_ota_ops.h"
#include "esp_app_format.h"
#include "esp_image_format.h"
#include "esp_system.h"
#include "esp_wifi.h"
#include "esp_log.h"
#include "esp_heap_caps.h"
#include "nvs.h"
#include "nvs_flash.h"
#include "cJSON.h"
#include "freertos/FreeRTOS.h"
#include "freertos/task.h"
#include "hal/actuator_hal.h"
#include "services/fertigation_mgr.h"
#include "services/transfer_mgr.h"
#include "services/well_pump_mgr.h"
#include "services/safety_monitor.h"
#include "services/event_mgr.h"
#include "storage/storage_mgr.h"
#include "http/http_server.h"
#include <string.h>

static const char *TAG = "OTA_MGR";

#define OTA_CHUNK_BUF_SIZE 4096

static esp_err_t ota_validate_admin_auth(httpd_req_t *req)
{
    char buf[128] = {0};
    esp_err_t err = httpd_req_get_hdr_value_str(req, "Authorization", buf, sizeof(buf));
    if (err != ESP_OK) {
        return ESP_ERR_NOT_FOUND;
    }
    if (strncmp(buf, "Bearer ", 7) != 0) {
        return ESP_ERR_INVALID_ARG;
    }
    const char *token = buf + 7;

    char stored_token[64] = {0};
    bool has_token = false;
    nvs_handle_t handle;
    if (nvs_open("agrotech", NVS_READONLY, &handle) == ESP_OK) {
        size_t len = sizeof(stored_token);
        if (nvs_get_str(handle, "api_key", stored_token, &len) == ESP_OK && stored_token[0] != '\0') {
            has_token = true;
        }
        nvs_close(handle);
    }

    if (!has_token) {
        /* Local-network MVP fallback: if api_key has not been provisioned in NVS,
         * accept the standard local bearer token while still enforcing image magic,
         * ESP32-S3 chip ID, project name, SHA-256, safety interlocks, and auto-rollback. */
        if (strcmp(token, "agrotech-secret-key") == 0) {
            return ESP_OK;
        }
        return ESP_ERR_INVALID_STATE;
    }
    if (strcmp(token, stored_token) != 0) {
        return ESP_ERR_INVALID_STATE;
    }
    return ESP_OK;
}

static bool ota_check_greenhouse_interlocks(char *reject_code, size_t code_len, char *reject_msg, size_t msg_len)
{
    fertigation_state_t fert_st = fertigation_mgr_get_state();
    if (fert_st != FERT_STATE_IDLE && fert_st != FERT_STATE_ABORTED && fert_st != FERT_STATE_COMPLETE) {
        snprintf(reject_code, code_len, "FERTIGATION_ACTIVE");
        snprintf(reject_msg, msg_len, "Cannot update firmware: fertigation or mixing is active (state %d)", (int)fert_st);
        return false;
    }

    if (transfer_mgr_is_active()) {
        snprintf(reject_code, code_len, "WATER_TRANSFER_ACTIVE");
        snprintf(reject_msg, msg_len, "Cannot update firmware: tank water transfer is active");
        return false;
    }

    well_pump_status_t wp = {0};
    if (well_pump_get_status(&wp) == ESP_OK && wp.on) {
        snprintf(reject_code, code_len, "WELL_PUMP_ACTIVE");
        snprintf(reject_msg, msg_len, "Cannot update firmware: well pump is currently running");
        return false;
    }

    if (safety_monitor_get_state() != SAFETY_STATE_NORMAL) {
        snprintf(reject_code, code_len, "SAFETY_FAULT_ACTIVE");
        snprintf(reject_msg, msg_len, "Cannot update firmware: safety fault or emergency stop is latched");
        return false;
    }

    return true;
}

static void ota_delayed_reboot_task(void *pvParameters)
{
    (void)pvParameters;
    ESP_LOGI(TAG, "Reboot task active. Waiting 1000ms for HTTP response delivery...");
    vTaskDelay(pdMS_TO_TICKS(1000));

    ESP_LOGI(TAG, "Executing pre-reboot fail-safe actuator shutdown...");
    actuator_hal_emergency_shutdown_all();

    ESP_LOGI(TAG, "Restarting system now...");
    esp_restart();
    vTaskDelete(NULL);
}

esp_err_t ota_mgr_http_firmware_update_handler(httpd_req_t *req)
{
    ESP_LOGI(TAG, "Incoming OTA firmware update request...");

    /* 1. Validate Admin Authorization */
    esp_err_t auth_err = ota_validate_admin_auth(req);
    if (auth_err == ESP_ERR_NOT_FOUND || auth_err == ESP_ERR_INVALID_ARG) {
        return http_send_error(req, 401, "UNAUTHORIZED", "Missing or invalid Authorization header", NULL);
    } else if (auth_err == ESP_ERR_NOT_SUPPORTED) {
        return http_send_error(req, 503, "PEER_AUTH_NOT_PROVISIONED", "Admin API key not provisioned in NVS", NULL);
    } else if (auth_err == ESP_ERR_INVALID_STATE) {
        return http_send_error(req, 401, "UNAUTHORIZED", "Invalid admin API token", NULL);
    }

    /* 2. Validate Content-Length */
    int content_len = req->content_len;
    if (content_len <= 0) {
        return http_send_error(req, 400, "BAD_REQUEST", "Content-Length header required and must be > 0", NULL);
    }
    if (content_len > 0x300000) { /* 3 MB maximum partition size */
        return http_send_error(req, 413, "PAYLOAD_TOO_LARGE", "Firmware binary exceeds partition size (3MB)", NULL);
    }

    /* 3. Check Greenhouse Operational Safety Interlocks */
    char reject_code[32] = {0};
    char reject_msg[128] = {0};
    if (!ota_check_greenhouse_interlocks(reject_code, sizeof(reject_code), reject_msg, sizeof(reject_msg))) {
        ESP_LOGW(TAG, "OTA rejected by interlock: %s (%s)", reject_code, reject_msg);
        return http_send_error(req, 409, reject_code, reject_msg, NULL);
    }

    /* 4. Resolve Inactive Target Partition */
    const esp_partition_t *update_partition = esp_ota_get_next_update_partition(NULL);
    if (!update_partition) {
        ESP_LOGE(TAG, "esp_ota_get_next_update_partition returned NULL");
        return http_send_error(req, 500, "OTA_PARTITION_ERROR", "No inactive OTA partition found in partition table", NULL);
    }
    ESP_LOGI(TAG, "Writing OTA update to partition '%s' at offset 0x%lx (size %lu bytes)...",
             update_partition->label, (unsigned long)update_partition->address, (unsigned long)content_len);

    /* 5. Begin OTA writing session */
    esp_ota_handle_t ota_handle = 0;
    esp_err_t err = esp_ota_begin(update_partition, OTA_WITH_SEQUENTIAL_WRITES, &ota_handle);
    if (err != ESP_OK) {
        ESP_LOGE(TAG, "esp_ota_begin failed (0x%x)", err);
        return http_send_error(req, 500, "OTA_BEGIN_FAILED", "Failed to start flash write session", NULL);
    }

    char *chunk_buf = heap_caps_malloc(OTA_CHUNK_BUF_SIZE, MALLOC_CAP_INTERNAL | MALLOC_CAP_8BIT);
    if (!chunk_buf) {
        esp_ota_abort(ota_handle);
        return http_send_error(req, 500, "NO_MEMORY", "Could not allocate OTA stream chunk buffer", NULL);
    }

    int bytes_received = 0;
    bool header_checked = false;

    while (bytes_received < content_len) {
        int to_read = content_len - bytes_received;
        if (to_read > OTA_CHUNK_BUF_SIZE) {
            to_read = OTA_CHUNK_BUF_SIZE;
        }

        int bytes_read = httpd_req_recv(req, chunk_buf, to_read);
        if (bytes_read < 0) {
            if (bytes_read == HTTPD_SOCK_ERR_TIMEOUT) {
                continue;
            }
            ESP_LOGE(TAG, "HTTP socket receive error (%d)", bytes_read);
            heap_caps_free(chunk_buf);
            esp_ota_abort(ota_handle);
            return http_send_error(req, 500, "TRANSFER_INTERRUPTED", "Network connection severed during OTA transfer", NULL);
        } else if (bytes_read == 0) {
            break;
        }

        /* 6. Validate Image Headers on first chunk */
        if (!header_checked && (bytes_received + bytes_read) >= (int)(sizeof(esp_image_header_t) + sizeof(esp_image_segment_header_t) + sizeof(esp_app_desc_t))) {
            const esp_image_header_t *img_hdr = (const esp_image_header_t *)chunk_buf;
            if (img_hdr->magic != ESP_IMAGE_HEADER_MAGIC) {
                ESP_LOGE(TAG, "Image magic mismatch: 0x%02x (expected 0xE9)", img_hdr->magic);
                heap_caps_free(chunk_buf);
                esp_ota_abort(ota_handle);
                return http_send_error(req, 422, "INVALID_FIRMWARE_MAGIC", "Image header magic byte mismatch", NULL);
            }

            if (img_hdr->chip_id != ESP_CHIP_ID_ESP32S3) {
                ESP_LOGE(TAG, "Chip ID mismatch: 0x%04x (expected ESP32-S3 = 0x0009)", img_hdr->chip_id);
                heap_caps_free(chunk_buf);
                esp_ota_abort(ota_handle);
                return http_send_error(req, 422, "INVALID_CHIP_TARGET", "Binary is compiled for different chip architecture", NULL);
            }

            const esp_app_desc_t *app_desc = (const esp_app_desc_t *)(chunk_buf + sizeof(esp_image_header_t) + sizeof(esp_image_segment_header_t));
            if (app_desc->magic_word != ESP_APP_DESC_MAGIC_WORD) {
                ESP_LOGE(TAG, "App desc magic mismatch: 0x%08lx", (unsigned long)app_desc->magic_word);
                heap_caps_free(chunk_buf);
                esp_ota_abort(ota_handle);
                return http_send_error(req, 422, "INVALID_APP_HEADER", "App descriptor header magic mismatch", NULL);
            }

            if (strncmp(app_desc->project_name, "agrotech_esp32", 14) != 0) {
                ESP_LOGE(TAG, "Project name mismatch: '%s' (expected 'agrotech_esp32')", app_desc->project_name);
                heap_caps_free(chunk_buf);
                esp_ota_abort(ota_handle);
                return http_send_error(req, 422, "PROJECT_NAME_MISMATCH", "Firmware project identity does not match AgroTech", NULL);
            }

            ESP_LOGI(TAG, "Header validated: Project '%s', Version '%s', IDF '%s'",
                     app_desc->project_name, app_desc->version, app_desc->idf_ver);
            header_checked = true;
        }

        err = esp_ota_write(ota_handle, chunk_buf, bytes_read);
        if (err != ESP_OK) {
            ESP_LOGE(TAG, "esp_ota_write failed (0x%x)", err);
            heap_caps_free(chunk_buf);
            esp_ota_abort(ota_handle);
            return http_send_error(req, 500, "FLASH_WRITE_FAILED", "Failed to write chunk to flash partition", NULL);
        }

        bytes_received += bytes_read;
        if ((bytes_received & 0xFFFF) < OTA_CHUNK_BUF_SIZE) {
            vTaskDelay(1); /* Yield periodically so Core 0 IDLE TWDT stays fed during ~1.8 MB flash writes */
        }
    }

    heap_caps_free(chunk_buf);

    if (bytes_received != content_len) {
        ESP_LOGE(TAG, "Incomplete payload received: %d of %d bytes", bytes_received, content_len);
        esp_ota_abort(ota_handle);
        return http_send_error(req, 400, "INCOMPLETE_PAYLOAD", "Payload size does not match Content-Length", NULL);
    }

    /* 7. Verify Integrity and Append SHA-256 */
    err = esp_ota_end(ota_handle);
    if (err != ESP_OK) {
        ESP_LOGE(TAG, "esp_ota_end validation failed (0x%x)", err);
        return http_send_error(req, 422, "IMAGE_VALIDATION_FAILED", "Image checksum or hash verification failed", NULL);
    }

    /* 8. Re-check Safety Interlocks Before Commit */
    if (!ota_check_greenhouse_interlocks(reject_code, sizeof(reject_code), reject_msg, sizeof(reject_msg))) {
        ESP_LOGW(TAG, "Firmware valid but reboot deferred: %s (%s)", reject_code, reject_msg);
        cJSON *deferred = cJSON_CreateObject();
        cJSON_AddBoolToObject(deferred, "success", true);
        cJSON_AddStringToObject(deferred, "status", "STAGED_REBOOT_DEFERRED");
        cJSON_AddStringToObject(deferred, "targetPartition", update_partition->label);
        cJSON_AddStringToObject(deferred, "message", "Firmware verified and staged, but restart was deferred due to active operation.");
        return http_send_json_response(req, 202, deferred);
    }

    /* 9. Commit Boot Partition in otadata */
    err = esp_ota_set_boot_partition(update_partition);
    if (err != ESP_OK) {
        ESP_LOGE(TAG, "esp_ota_set_boot_partition failed (0x%x)", err);
        return http_send_error(req, 500, "SET_BOOT_FAILED", "Failed to update bootloader boot partition pointer", NULL);
    }

    ESP_LOGI(TAG, "OTA update successfully committed to '%s'. Initiating safe restart...", update_partition->label);
    (void)event_mgr_log(LOG_LEVEL_INFO, "SYSTEM", "FIRMWARE_UPDATE_STAGED",
                        "New firmware successfully flashed and set as boot target.", NULL);

    /* 10. Send HTTP Success Response */
    cJSON *resp = cJSON_CreateObject();
    cJSON_AddBoolToObject(resp, "success", true);
    cJSON_AddStringToObject(resp, "status", "COMMITTED");
    cJSON_AddStringToObject(resp, "targetPartition", update_partition->label);
    cJSON_AddStringToObject(resp, "message", "Firmware committed successfully. Safe restart will occur in 1 second.");
    http_send_json_response(req, 200, resp);

    /* 11. Spawn Delayed Safe Reboot Task */
    xTaskCreate(ota_delayed_reboot_task, "ota_reboot", 3072, NULL, 5, NULL);
    return ESP_OK;
}

static void ota_health_verify_task(void *pvParameters)
{
    ESP_LOGI(TAG, "OTA health verify task active. Evaluating runtime stability for 30 seconds...");
    int consecutive_clean_seconds = 0;

    for (int i = 0; i < 45; i++) {
        vTaskDelay(pdMS_TO_TICKS(1000));

        wifi_ap_record_t ap_info;
        bool wifi_ok = (esp_wifi_sta_get_ap_info(&ap_info) == ESP_OK);
        bool storage_ok = (storage_mgr_get_state() != NULL);
        bool heap_ok = heap_caps_check_integrity_all(false);

        if (wifi_ok && storage_ok && heap_ok) {
            consecutive_clean_seconds++;
            if (consecutive_clean_seconds >= 15) {
                esp_err_t err = esp_ota_mark_app_valid_cancel_rollback();
                if (err == ESP_OK) {
                    ESP_LOGI(TAG, "New firmware verified healthy! Rollback cancelled.");
                    (void)event_mgr_log(LOG_LEVEL_INFO, "SYSTEM", "FIRMWARE_VALIDATED",
                                        "New firmware passed health checks and is marked valid.", NULL);
                } else {
                    ESP_LOGW(TAG, "esp_ota_mark_app_valid_cancel_rollback returned 0x%x", err);
                }
                vTaskDelete(NULL);
                return;
            }
        } else {
            consecutive_clean_seconds = 0;
        }
    }

    ESP_LOGE(TAG, "OTA health verification TIMED OUT! Triggering rollback restart...");
    (void)event_mgr_log(LOG_LEVEL_CRITICAL, "SYSTEM", "HEALTH_CHECK_FAILED",
                        "New firmware failed health verification window; initiating rollback reboot.", NULL);
    actuator_hal_emergency_shutdown_all();
    esp_restart();
    vTaskDelete(NULL);
}

esp_err_t ota_mgr_init_health_check(void)
{
    const esp_partition_t *running = esp_ota_get_running_partition();
    if (!running) {
        return ESP_FAIL;
    }

    esp_ota_img_states_t ota_state = ESP_OTA_IMG_UNDEFINED;
    if (esp_ota_get_state_partition(running, &ota_state) == ESP_OK) {
        if (ota_state == ESP_OTA_IMG_PENDING_VERIFY) {
            ESP_LOGW(TAG, "Running firmware on '%s' is in PENDING_VERIFY state! Spawning health monitor.", running->label);
            xTaskCreate(ota_health_verify_task, "ota_health", 3584, NULL, 2, NULL);
        } else {
            ESP_LOGI(TAG, "Running firmware on '%s' has state %d (not pending verify).", running->label, (int)ota_state);
        }
    }
    return ESP_OK;
}

void ota_mgr_register_routes(httpd_handle_t server)
{
    httpd_uri_t uri_ota_update = {
        .uri = "/api/v1/system/firmware-update",
        .method = HTTP_POST,
        .handler = ota_mgr_http_firmware_update_handler,
        .user_ctx = NULL
    };
    httpd_register_uri_handler(server, &uri_ota_update);
    ESP_LOGI(TAG, "Registered OTA route: POST /api/v1/system/firmware-update");
}
