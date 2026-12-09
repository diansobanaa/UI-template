#include "hal/sht31.h"
#include "hal/i2c_bus.h"
#include "esp_log.h"
#include "freertos/FreeRTOS.h"
#include "freertos/task.h"

static const char *TAG = "SHT31";

static bool s_available = false;
static uint8_t s_sht31_addr = SHT31_DEFAULT_ADDR;

static uint8_t sht31_crc8(const uint8_t *data, size_t len)
{
    uint8_t crc = 0xFF;
    for (size_t i = 0; i < len; i++) {
        crc ^= data[i];
        for (int b = 0; b < 8; b++) {
            crc = (crc & 0x80) ? (uint8_t)((crc << 1) ^ 0x31) : (uint8_t)(crc << 1);
        }
    }
    return crc;
}

esp_err_t sht31_init(i2c_port_t port, uint8_t addr)
{
    (void)port;
    esp_err_t err = i2c_bus_init();
    if (err != ESP_OK) {
        ESP_LOGE(TAG, "Failed to initialize I2C bus for SHT31: %s", esp_err_to_name(err));
        return err;
    }

    uint8_t target_addr = addr;
    if (target_addr == 0) {
        if (i2c_bus_probe(SHT31_DEFAULT_ADDR) == ESP_OK) {
            target_addr = SHT31_DEFAULT_ADDR;
            ESP_LOGI(TAG, "Auto-detected GY-SHT31 at address 0x%02X", target_addr);
        } else if (i2c_bus_probe(SHT31_ALT_ADDR) == ESP_OK) {
            target_addr = SHT31_ALT_ADDR;
            ESP_LOGI(TAG, "Auto-detected GY-SHT31 at address 0x%02X", target_addr);
        } else {
            ESP_LOGW(TAG, "GY-SHT31 not detected on I2C bus (checked 0x%02X and 0x%02X)",
                     SHT31_DEFAULT_ADDR, SHT31_ALT_ADDR);
            s_available = false;
            return ESP_ERR_NOT_FOUND;
        }
    } else if (i2c_bus_probe(target_addr) != ESP_OK) {
        ESP_LOGW(TAG, "GY-SHT31 not responding at requested address 0x%02X", target_addr);
        s_available = false;
        return ESP_ERR_NOT_FOUND;
    }

    s_sht31_addr = target_addr;
    /* Soft reset command 0x30A2 */
    const uint8_t reset_cmd[2] = { 0x30, 0xA2 };
    (void)i2c_bus_write(s_sht31_addr, reset_cmd, sizeof(reset_cmd));
    vTaskDelay(pdMS_TO_TICKS(5));

    s_available = true;
    ESP_LOGI(TAG, "GY-SHT31 initialized at 0x%02X", s_sht31_addr);
    return ESP_OK;
}

bool sht31_is_available(void)
{
    return s_available;
}

uint8_t sht31_get_address(void)
{
    return s_sht31_addr;
}

esp_err_t sht31_init_at(i2c_port_t port, uint8_t addr)
{
    (void)port;
    if (addr != SHT31_DEFAULT_ADDR && addr != SHT31_ALT_ADDR) {
        return ESP_ERR_INVALID_ARG;
    }
    esp_err_t err = i2c_bus_init();
    if (err != ESP_OK) return err;
    if (i2c_bus_probe(addr) != ESP_OK) {
        return ESP_ERR_NOT_FOUND;
    }
    const uint8_t reset_cmd[2] = { 0x30, 0xA2 };
    (void)i2c_bus_write(addr, reset_cmd, sizeof(reset_cmd));
    vTaskDelay(pdMS_TO_TICKS(5));
    ESP_LOGI(TAG, "GY-SHT31 initialized at 0x%02X", addr);
    return ESP_OK;
}

esp_err_t sht31_read_at(uint8_t addr, float *out_temp_c, float *out_humidity_rh)
{
    if (!out_temp_c || !out_humidity_rh) return ESP_ERR_INVALID_ARG;
    if (addr != SHT31_DEFAULT_ADDR && addr != SHT31_ALT_ADDR) {
        return ESP_ERR_INVALID_ARG;
    }

    const uint8_t meas_cmd[2] = { 0x24, 0x00 };
    esp_err_t err = i2c_bus_write(addr, meas_cmd, sizeof(meas_cmd));
    if (err != ESP_OK) return err;

    vTaskDelay(pdMS_TO_TICKS(18));

    uint8_t buf[6] = { 0 };
    err = i2c_bus_read(addr, buf, sizeof(buf));
    if (err != ESP_OK) return err;

    if (sht31_crc8(&buf[0], 2) != buf[2] || sht31_crc8(&buf[3], 2) != buf[5]) {
        ESP_LOGW(TAG, "GY-SHT31 (0x%02X) CRC mismatch", addr);
        return ESP_ERR_INVALID_CRC;
    }

    uint16_t raw_t = ((uint16_t)buf[0] << 8) | buf[1];
    uint16_t raw_rh = ((uint16_t)buf[3] << 8) | buf[4];

    float temp_c = -45.0f + 175.0f * ((float)raw_t / 65535.0f);
    float hum_rh = 100.0f * ((float)raw_rh / 65535.0f);
    if (hum_rh < 0.0f) hum_rh = 0.0f;
    if (hum_rh > 100.0f) hum_rh = 100.0f;

    *out_temp_c = temp_c;
    *out_humidity_rh = hum_rh;
    return ESP_OK;
}

esp_err_t sht31_read(float *out_temp_c, float *out_humidity_rh)
{
    if (!out_temp_c || !out_humidity_rh) return ESP_ERR_INVALID_ARG;
    if (!s_available) return ESP_ERR_INVALID_STATE;
    esp_err_t err = sht31_read_at(s_sht31_addr, out_temp_c, out_humidity_rh);
    if (err != ESP_OK && err != ESP_ERR_INVALID_CRC) {
        s_available = false;
    }
    return err;
}
