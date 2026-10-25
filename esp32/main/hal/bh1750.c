#include "hal/bh1750.h"
#include "hal/i2c_bus.h"
#include "esp_log.h"
#include "freertos/FreeRTOS.h"
#include "freertos/task.h"

static const char *TAG = "BH1750";

static bool s_available = false;
static uint8_t s_bh1750_addr = BH1750_DEFAULT_ADDR;

esp_err_t bh1750_init(i2c_port_t port, uint8_t addr)
{
    (void)port;
    esp_err_t err = i2c_bus_init();
    if (err != ESP_OK) {
        ESP_LOGE(TAG, "Failed to initialize I2C bus for BH1750: %s", esp_err_to_name(err));
        return err;
    }

    uint8_t target_addr = addr;
    if (target_addr == 0) {
        /* Auto-probe: check 0x23 (ADDR to GND) then 0x5C (ADDR to VCC) */
        if (i2c_bus_probe(BH1750_DEFAULT_ADDR) == ESP_OK) {
            target_addr = BH1750_DEFAULT_ADDR;
            ESP_LOGI(TAG, "Auto-detected BH1750 at address 0x%02X", target_addr);
        } else if (i2c_bus_probe(BH1750_ALT_ADDR) == ESP_OK) {
            target_addr = BH1750_ALT_ADDR;
            ESP_LOGI(TAG, "Auto-detected BH1750 at address 0x%02X", target_addr);
        } else {
            ESP_LOGW(TAG, "BH1750 light sensor not detected on I2C bus (checked 0x%02X and 0x%02X)",
                     BH1750_DEFAULT_ADDR, BH1750_ALT_ADDR);
            s_available = false;
            return ESP_ERR_NOT_FOUND;
        }
    } else {
        if (i2c_bus_probe(target_addr) != ESP_OK) {
            ESP_LOGW(TAG, "BH1750 not responding at requested address 0x%02X", target_addr);
            s_available = false;
            return ESP_ERR_NOT_FOUND;
        }
    }

    s_bh1750_addr = target_addr;

    /* Power ON command */
    err = i2c_bus_write_byte(s_bh1750_addr, BH1750_CMD_POWER_ON);
    if (err != ESP_OK) {
        ESP_LOGE(TAG, "Failed to send POWER_ON to BH1750 at 0x%02X: %s",
                 s_bh1750_addr, esp_err_to_name(err));
        s_available = false;
        return err;
    }

    vTaskDelay(pdMS_TO_TICKS(10));

    /* Continuous H-Resolution Mode command */
    err = i2c_bus_write_byte(s_bh1750_addr, BH1750_CMD_CONT_H_RES);
    if (err != ESP_OK) {
        ESP_LOGE(TAG, "Failed to set Continuous H-Res Mode on BH1750 at 0x%02X: %s",
                 s_bh1750_addr, esp_err_to_name(err));
        s_available = false;
        return err;
    }

    s_available = true;
    ESP_LOGI(TAG, "BH1750 Lux sensor initialized at 0x%02X (Continuous H-Res mode).", s_bh1750_addr);
    return ESP_OK;
}

bool bh1750_is_available(void)
{
    return s_available;
}

uint8_t bh1750_get_address(void)
{
    return s_bh1750_addr;
}

esp_err_t bh1750_read_lux(float *out_lux)
{
    if (out_lux == NULL) {
        return ESP_ERR_INVALID_ARG;
    }
    if (!s_available) {
        return ESP_ERR_INVALID_STATE;
    }

    uint8_t raw_bytes[2] = {0};
    esp_err_t err = i2c_bus_read(s_bh1750_addr, raw_bytes, 2);
    if (err != ESP_OK) {
        return err;
    }

    uint16_t raw_val = ((uint16_t)raw_bytes[0] << 8) | raw_bytes[1];
    /* Canonical BH1750 conversion: lux = raw / 1.2 */
    *out_lux = (float)raw_val / 1.2f;

    return ESP_OK;
}
