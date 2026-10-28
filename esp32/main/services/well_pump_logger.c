#include "services/well_pump_logger.h"
#include "hal/microsd_hal.h"
#include "esp_log.h"
#include "esp_timer.h"
#include "esp_heap_caps.h"
#include "freertos/FreeRTOS.h"
#include "freertos/semphr.h"
#include <stdio.h>
#include <string.h>
#include <stdlib.h>
#include <time.h>
#include <sys/stat.h>
#include <unistd.h>

static const char *TAG = "WELL_PUMP_LOGGER";

static const char *WELL_PUMP_LOG_FILE_SD = "/sdcard/well_pump.log";
static const char *WELL_PUMP_LOG_FILE_SPIFFS = "/spiffs/well_pump.log";

#define MAX_LOG_FILE_BYTES_SD      (256 * 1024)
#define MAX_LOG_FILE_BYTES_SPIFFS  (64 * 1024)

static SemaphoreHandle_t s_logger_mutex = NULL;
static bool s_cycle_in_progress = false;
static int64_t s_cycle_start_monotonic_us = 0;
static well_pump_source_t s_cycle_source = WELL_PUMP_SOURCE_NONE;

static const char *source_to_str(well_pump_source_t src)
{
    switch (src) {
        case WELL_PUMP_SOURCE_SCHEDULE:
            return "schedule";
        case WELL_PUMP_SOURCE_WEB_UI:
            return "manual web ui";
        case WELL_PUMP_SOURCE_PHYSICAL_BTN:
            return "manual tombol fisik";
        default:
            return "manual web ui";
    }
}

static const char *get_active_log_path(bool *out_is_sd)
{
    if (microsd_hal_is_mounted()) {
        if (out_is_sd) *out_is_sd = true;
        return WELL_PUMP_LOG_FILE_SD;
    }
    if (out_is_sd) *out_is_sd = false;
    return WELL_PUMP_LOG_FILE_SPIFFS;
}

esp_err_t well_pump_logger_init(void)
{
    if (!s_logger_mutex) {
        s_logger_mutex = xSemaphoreCreateMutex();
        if (!s_logger_mutex) return ESP_ERR_NO_MEM;
    }
    s_cycle_in_progress = false;
    s_cycle_start_monotonic_us = 0;
    s_cycle_source = WELL_PUMP_SOURCE_NONE;
    ESP_LOGI(TAG, "Well Pump Logger initialized successfully.");
    return ESP_OK;
}

void well_pump_logger_start_cycle(well_pump_source_t source)
{
    if (!s_logger_mutex || xSemaphoreTake(s_logger_mutex, portMAX_DELAY) != pdTRUE) return;

    if (s_cycle_in_progress) {
        /* Section 4 H: Perintah ON ketika pompa sudah ON tidak boleh membuat siklus baru */
        ESP_LOGD(TAG, "Start cycle ignored: Well Pump cycle already in progress.");
        xSemaphoreGive(s_logger_mutex);
        return;
    }

    s_cycle_start_monotonic_us = esp_timer_get_time();
    s_cycle_source = source;
    s_cycle_in_progress = true;

    ESP_LOGI(TAG, "Well Pump cycle started: source='%s', start_us=%" PRId64,
             source_to_str(source), s_cycle_start_monotonic_us);

    xSemaphoreGive(s_logger_mutex);
}

void well_pump_logger_stop_cycle(bool success)
{
    if (!s_logger_mutex || xSemaphoreTake(s_logger_mutex, portMAX_DELAY) != pdTRUE) return;

    if (!s_cycle_in_progress) {
        /* Section 4 H: Perintah OFF ketika pompa sudah OFF tidak boleh membuat log siklus baru */
        xSemaphoreGive(s_logger_mutex);
        return;
    }

    if (!success) {
        /* Section 4 G: Jangan menyatakan sukses apabila penghentian yang sebenarnya belum berhasil */
        ESP_LOGW(TAG, "Stop cycle failed: pump de-energize was not successful. Log omitted.");
        xSemaphoreGive(s_logger_mutex);
        return;
    }

    /* Immediately latch cycle as closed under mutex to prevent concurrent duplicate logs */
    s_cycle_in_progress = false;

    int64_t stop_monotonic_us = esp_timer_get_time();
    int64_t elapsed_us = stop_monotonic_us - s_cycle_start_monotonic_us;
    uint32_t duration_sec = (elapsed_us > 0) ? (uint32_t)(elapsed_us / 1000000LL) : 0;

    uint32_t hh = duration_sec / 3600;
    uint32_t mm = (duration_sec % 3600) / 60;
    uint32_t ss = duration_sec % 60;

    time_t now = time(NULL);
    struct tm ti;
    localtime_r(&now, &ti);

    char time_buf[32];
    if (ti.tm_year > 100) { /* year > 2000 */
        strftime(time_buf, sizeof(time_buf), "%d-%m-%Y %H:%M:%S", &ti);
    } else {
        snprintf(time_buf, sizeof(time_buf), "01-01-2026 00:00:00");
    }

    const char *source_str = source_to_str(s_cycle_source);

    /* Exact format:
     * {DD-MM-YYYY HH:MM:SS} | Well Pump nyala selama {HH} jam {MM} menit {SS} detik | sumber: {SUMBER} | sukses
     */
    char log_entry[192];
    snprintf(log_entry, sizeof(log_entry),
             "%s | Well Pump nyala selama %02u jam %02u menit %02u detik | sumber: %s | sukses",
             time_buf, (unsigned)hh, (unsigned)mm, (unsigned)ss, source_str);

    ESP_LOGI(TAG, "Log entry created: %s", log_entry);

    /* Write to persistent storage */
    if (heap_caps_get_free_size(MALLOC_CAP_INTERNAL) < 8192) {
        ESP_LOGW(TAG, "Skipping persistent log write: internal heap < 8KB");
        xSemaphoreGive(s_logger_mutex);
        return;
    }

    bool is_sd = false;
    const char *path = get_active_log_path(&is_sd);
    size_t max_bytes = is_sd ? MAX_LOG_FILE_BYTES_SD : MAX_LOG_FILE_BYTES_SPIFFS;

    if (is_sd) microsd_hal_lock();

    struct stat st;
    if (stat(path, &st) == 0 && (size_t)st.st_size > max_bytes) {
        unlink(path);
        ESP_LOGW(TAG, "Well pump log exceeded %zu bytes; rotated at %s.", max_bytes, path);
    }

    FILE *f = fopen(path, "a");
    if (f) {
        fprintf(f, "%s\n", log_entry);
        fflush(f);
        fclose(f);
    } else {
        ESP_LOGE(TAG, "Failed to open %s for append.", path);
    }

    if (is_sd) microsd_hal_unlock();

    xSemaphoreGive(s_logger_mutex);
}

static void parse_log_line_to_json(const char *line, cJSON *parent_array)
{
    if (!line || !line[0] || !parent_array) return;

    /* Line format:
     * 28-10-2026 21:15:30 | Well Pump nyala selama 00 jam 12 menit 35 detik | sumber: schedule | sukses
     */
    cJSON *item = cJSON_CreateObject();
    cJSON_AddStringToObject(item, "raw", line);

    char copy[200];
    strncpy(copy, line, sizeof(copy) - 1);
    copy[sizeof(copy) - 1] = '\0';

    char *saveptr = NULL;
    char *p_time = strtok_r(copy, "|", &saveptr);
    char *p_dur = strtok_r(NULL, "|", &saveptr);
    char *p_src = strtok_r(NULL, "|", &saveptr);
    char *p_status = strtok_r(NULL, "|", &saveptr);

    /* Timestamp */
    if (p_time) {
        while (*p_time == ' ') p_time++;
        size_t l = strlen(p_time);
        while (l > 0 && (p_time[l - 1] == ' ' || p_time[l - 1] == '\r' || p_time[l - 1] == '\n')) {
            p_time[--l] = '\0';
        }
        cJSON_AddStringToObject(item, "timestamp", p_time);
    } else {
        cJSON_AddStringToObject(item, "timestamp", "");
    }

    /* Duration */
    if (p_dur) {
        while (*p_dur == ' ') p_dur++;
        const char *dur_prefix = "Well Pump nyala selama ";
        char *found = strstr(p_dur, dur_prefix);
        if (found) p_dur = found + strlen(dur_prefix);
        size_t l = strlen(p_dur);
        while (l > 0 && (p_dur[l - 1] == ' ' || p_dur[l - 1] == '\r' || p_dur[l - 1] == '\n')) {
            p_dur[--l] = '\0';
        }
        cJSON_AddStringToObject(item, "duration", p_dur);
    } else {
        cJSON_AddStringToObject(item, "duration", "");
    }

    /* Source */
    if (p_src) {
        while (*p_src == ' ') p_src++;
        const char *src_prefix = "sumber: ";
        char *found = strstr(p_src, src_prefix);
        if (found) p_src = found + strlen(src_prefix);
        size_t l = strlen(p_src);
        while (l > 0 && (p_src[l - 1] == ' ' || p_src[l - 1] == '\r' || p_src[l - 1] == '\n')) {
            p_src[--l] = '\0';
        }
        cJSON_AddStringToObject(item, "source", p_src);
    } else {
        cJSON_AddStringToObject(item, "source", "manual web ui");
    }

    /* Status */
    if (p_status) {
        while (*p_status == ' ') p_status++;
        size_t l = strlen(p_status);
        while (l > 0 && (p_status[l - 1] == ' ' || p_status[l - 1] == '\r' || p_status[l - 1] == '\n')) {
            p_status[--l] = '\0';
        }
        cJSON_AddStringToObject(item, "status", p_status);
    } else {
        cJSON_AddStringToObject(item, "status", "sukses");
    }

    cJSON_AddItemToArray(parent_array, item);
}

cJSON *well_pump_logger_get_logs_json(int cursor, int limit)
{
    if (cursor < 0) cursor = 0;
    if (limit <= 0) limit = WELL_PUMP_LOG_MAX_BATCH_LIMIT;
    if (limit > WELL_PUMP_LOG_MAX_BATCH_LIMIT) limit = WELL_PUMP_LOG_MAX_BATCH_LIMIT;

    cJSON *root = cJSON_CreateObject();
    cJSON *items = cJSON_AddArrayToObject(root, "items");

    if (!s_logger_mutex || xSemaphoreTake(s_logger_mutex, portMAX_DELAY) != pdTRUE) {
        cJSON_AddNumberToObject(root, "total", 0);
        cJSON_AddBoolToObject(root, "hasMore", false);
        cJSON_AddNullToObject(root, "nextCursor");
        return root;
    }

    bool is_sd = false;
    const char *path = get_active_log_path(&is_sd);

    /* Fallback check: if SD is mounted but file not found on SD, check SPIFFS */
    if (is_sd && access(path, F_OK) != 0 && access(WELL_PUMP_LOG_FILE_SPIFFS, F_OK) == 0) {
        path = WELL_PUMP_LOG_FILE_SPIFFS;
        is_sd = false;
    }

    if (is_sd) microsd_hal_lock();

    FILE *f = fopen(path, "r");
    if (!f) {
        if (is_sd) microsd_hal_unlock();
        xSemaphoreGive(s_logger_mutex);
        cJSON_AddNumberToObject(root, "total", 0);
        cJSON_AddBoolToObject(root, "hasMore", false);
        cJSON_AddNullToObject(root, "nextCursor");
        return root;
    }

    /* Pass 1: Scan line starting byte offsets to support fast seeking & reverse pagination */
    size_t cap = 128;
    long *offsets = (long *)malloc(cap * sizeof(long));
    if (!offsets) {
        fclose(f);
        if (is_sd) microsd_hal_unlock();
        xSemaphoreGive(s_logger_mutex);
        cJSON_AddNumberToObject(root, "total", 0);
        cJSON_AddBoolToObject(root, "hasMore", false);
        cJSON_AddNullToObject(root, "nextCursor");
        return root;
    }

    size_t count = 0;
    long pos = 0;
    offsets[count++] = 0;

    int ch;
    while ((ch = fgetc(f)) != EOF) {
        pos++;
        if (ch == '\n') {
            int next = fgetc(f);
            if (next == EOF) break;
            ungetc(next, f);
            if (count >= cap) {
                cap *= 2;
                long *new_offsets = (long *)realloc(offsets, cap * sizeof(long));
                if (!new_offsets) break;
                offsets = new_offsets;
            }
            offsets[count++] = pos;
        }
    }

    /* Check if file has 0 valid lines */
    if (count == 1) {
        fseek(f, 0, SEEK_END);
        if (ftell(f) == 0) {
            count = 0;
        }
    }

    int total_lines = (int)count;
    cJSON_AddNumberToObject(root, "total", total_lines);

    if (cursor >= total_lines || total_lines == 0) {
        cJSON_AddBoolToObject(root, "hasMore", false);
        cJSON_AddNullToObject(root, "nextCursor");
        free(offsets);
        fclose(f);
        if (is_sd) microsd_hal_unlock();
        xSemaphoreGive(s_logger_mutex);
        return root;
    }

    int remaining = total_lines - cursor;
    int fetch_count = (remaining < limit) ? remaining : limit;
    bool has_more = (cursor + fetch_count < total_lines);

    char line_buf[256];
    for (int i = 0; i < fetch_count; i++) {
        int rev_idx = cursor + i;
        int line_idx = total_lines - 1 - rev_idx;
        if (line_idx < 0 || (size_t)line_idx >= count) continue;

        fseek(f, offsets[line_idx], SEEK_SET);
        if (fgets(line_buf, sizeof(line_buf), f)) {
            /* Trim line endings */
            size_t l = strlen(line_buf);
            while (l > 0 && (line_buf[l - 1] == '\r' || line_buf[l - 1] == '\n')) {
                line_buf[--l] = '\0';
            }
            if (l > 0) {
                parse_log_line_to_json(line_buf, items);
            }
        }
    }

    free(offsets);
    fclose(f);
    if (is_sd) microsd_hal_unlock();
    xSemaphoreGive(s_logger_mutex);

    cJSON_AddBoolToObject(root, "hasMore", has_more);
    if (has_more) {
        cJSON_AddNumberToObject(root, "nextCursor", cursor + fetch_count);
    } else {
        cJSON_AddNullToObject(root, "nextCursor");
    }

    return root;
}
