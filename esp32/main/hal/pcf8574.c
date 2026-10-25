#include "hal/pcf8574.h"
#include "hal/i2c_bus.h"
#include "esp_log.h"
#include "freertos/FreeRTOS.h"
#include "freertos/semphr.h"

static const char *TAG = "PCF8574";

static bool s_available = false;
static uint8_t s_pcf_addr = PCF8574_DEFAULT_ADDR;
static uint8_t s_shadow_port = 0xFF; /* Default 0xFF = All pins HIGH (Relay OFF / Active-LOW) */
static SemaphoreHandle_t s_pcf_mutex = NULL;

esp_err_t pcf8574_init(i2c_port_t port, uint8_t addr)
{
    (void)port; /* Bus port handled centrally in i2c_bus */
    esp_err_t err = i2c_bus_init();
    if (err != ESP_OK) {
        ESP_LOGE(TAG, "Failed to initialize I2C bus for PCF8574: %s", esp_err_to_name(err));
        return err;
    }

    if (s_pcf_mutex == NULL) {
        s_pcf_mutex = xSemaphoreCreateMutex();
        if (s_pcf_mutex == NULL) {
            ESP_LOGE(TAG, "Failed to create PCF8574 mutex");
            return ESP_ERR_NO_MEM;
        }
    }

    uint8_t target_addr = addr;
    if (target_addr == 0) {
        /* Auto-probe: check 0x20 (PCF8574) then 0x38 (PCF8574A) */
        if (i2c_bus_probe(PCF8574_DEFAULT_ADDR) == ESP_OK) {
            target_addr = PCF8574_DEFAULT_ADDR;
            ESP_LOGI(TAG, "Auto-detected PCF8574 at address 0x%02X", target_addr);
        } else if (i2c_bus_probe(PCF8574A_DEFAULT_ADDR) == ESP_OK) {
            target_addr = PCF8574A_DEFAULT_ADDR;
            ESP_LOGI(TAG, "Auto-detected PCF8574A at address 0x%02X", target_addr);
        } else {
            ESP_LOGW(TAG, "PCF8574 not responding at 0x%02X or 0x%02X. Operating without expander.",
                     PCF8574_DEFAULT_ADDR, PCF8574A_DEFAULT_ADDR);
            s_available = false;
            return ESP_ERR_NOT_FOUND;
        }
    } else {
        if (i2c_bus_probe(target_addr) != ESP_OK) {
            ESP_LOGW(TAG, "PCF8574 not responding at requested address 0x%02X", target_addr);
            s_available = false;
            return ESP_ERR_NOT_FOUND;
        }
    }

    s_pcf_addr = target_addr;

    /* Initialize shadow register to 0xFF (All outputs HIGH -> Active-LOW relays stay safely OFF) */
    s_shadow_port = 0xFF;
    err = i2c_bus_write_byte(s_pcf_addr, s_shadow_port);
    if (err != ESP_OK) {
        ESP_LOGE(TAG, "Failed to set initial safe-state (0xFF) on PCF8574 at 0x%02X: %s",
                 s_pcf_addr, esp_err_to_name(err));
        s_available = false;
        return err;
    }

    s_available = true;
    ESP_LOGI(TAG, "PCF8574 expander initialized at 0x%02X. All 8 channels safe OFF (0xFF).", s_pcf_addr);
    return ESP_OK;
}

bool pcf8574_is_available(void)
{
    return s_available;
}

uint8_t pcf8574_get_address(void)
{
    return s_pcf_addr;
}

esp_err_t pcf8574_write_pin(uint8_t pin, uint8_t level)
{
    if (pin > 7) {
        return ESP_ERR_INVALID_ARG;
    }
    if (!s_available) {
        return ESP_ERR_INVALID_STATE;
    }

    if (xSemaphoreTake(s_pcf_mutex, portMAX_DELAY) != pdTRUE) {
        return ESP_ERR_TIMEOUT;
    }

    if (level) {
        s_shadow_port |= (1 << pin);
    } else {
        s_shadow_port &= ~(1 << pin);
    }

    esp_err_t err = i2c_bus_write_byte(s_pcf_addr, s_shadow_port);
    if (err != ESP_OK) {
        ESP_LOGE(TAG, "Failed to write PCF8574 pin %d -> %d (port=0x%02X, err=%s)",
                 pin, level, s_shadow_port, esp_err_to_name(err));
    }

    xSemaphoreGive(s_pcf_mutex);
    return err;
}

esp_err_t pcf8574_read_pin(uint8_t pin, uint8_t *out_level)
{
    if (pin > 7 || out_level == NULL) {
        return ESP_ERR_INVALID_ARG;
    }
    if (!s_available) {
        return ESP_ERR_INVALID_STATE;
    }

    uint8_t port_val = 0;
    esp_err_t err = i2c_bus_read_byte(s_pcf_addr, &port_val);
    if (err == ESP_OK) {
        *out_level = (port_val >> pin) & 0x01;
    }
    return err;
}

esp_err_t pcf8574_write_port(uint8_t byte_val)
{
    if (!s_available) {
        return ESP_ERR_INVALID_STATE;
    }

    if (xSemaphoreTake(s_pcf_mutex, portMAX_DELAY) != pdTRUE) {
        return ESP_ERR_TIMEOUT;
    }

    s_shadow_port = byte_val;
    esp_err_t err = i2c_bus_write_byte(s_pcf_addr, s_shadow_port);

    xSemaphoreGive(s_pcf_mutex);
    return err;
}

esp_err_t pcf8574_read_port(uint8_t *out_val)
{
    if (out_val == NULL) {
        return ESP_ERR_INVALID_ARG;
    }
    if (!s_available) {
        return ESP_ERR_INVALID_STATE;
    }

    return i2c_bus_read_byte(s_pcf_addr, out_val);
}
