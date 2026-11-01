#include "hal/pcf8574.h"
#include "hal/i2c_bus.h"
#include "config/pin_config.h"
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
        /* Auto-probe: check 0x20..0x27 (PCF8574) then 0x38..0x3F (PCF8574A) */
        const uint8_t candidate_addrs[] = {
            0x20, 0x21, 0x22, 0x24, 0x25, 0x26, 0x27,
            0x38, 0x39, 0x3A, 0x3B, 0x3C, 0x3D, 0x3E, 0x3F,
            0x23 /* Probe 0x23 last as it may collide with default BH1750 ADDR->GND */
        };
        for (size_t i = 0; i < sizeof(candidate_addrs) / sizeof(candidate_addrs[0]); i++) {
            if (i2c_bus_probe(candidate_addrs[i]) == ESP_OK) {
                target_addr = candidate_addrs[i];
                ESP_LOGI(TAG, "Auto-detected PCF8574 expander at address 0x%02X", target_addr);
                break;
            }
        }
        if (target_addr == 0) {
            ESP_LOGW(TAG, "PCF8574 not responding at any candidate address (0x20..0x27, 0x38..0x3F). Operating without expander.");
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

uint8_t pcf8574_get_shadow(void)
{
    return s_shadow_port;
}

esp_err_t pcf8574_write_pin(uint8_t pin, uint8_t level)
{
    if (pin > 7) {
        return ESP_ERR_INVALID_ARG;
    }

    if (xSemaphoreTake(s_pcf_mutex, portMAX_DELAY) != pdTRUE) {
        return ESP_ERR_TIMEOUT;
    }

    if (!s_available) {
        /* Auto-probe / re-init in case bus recovered or device plugged in */
        if (pcf8574_init(I2C_PORT_NUM, s_pcf_addr) != ESP_OK) {
            xSemaphoreGive(s_pcf_mutex);
            return ESP_ERR_INVALID_STATE;
        }
    }

    if (level) {
        s_shadow_port |= (1 << pin);
    } else {
        s_shadow_port &= ~(1 << pin);
    }

    esp_err_t err = i2c_bus_write_byte(s_pcf_addr, s_shadow_port);
    if (err != ESP_OK) {
        ESP_LOGW(TAG, "Failed to write PCF8574 pin %d -> %d (port=0x%02X, err=%s). Triggering bus recovery and retry...",
                 pin, level, s_shadow_port, esp_err_to_name(err));
        i2c_bus_recover();
        err = i2c_bus_write_byte(s_pcf_addr, s_shadow_port);
        if (err == ESP_OK) {
            ESP_LOGI(TAG, "PCF8574 pin %d write retry succeeded (port=0x%02X)", pin, s_shadow_port);
        } else {
            ESP_LOGE(TAG, "PCF8574 pin %d write retry failed: %s", pin, esp_err_to_name(err));
        }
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
    if (xSemaphoreTake(s_pcf_mutex, portMAX_DELAY) != pdTRUE) {
        return ESP_ERR_TIMEOUT;
    }

    if (!s_available) {
        if (pcf8574_init(I2C_PORT_NUM, s_pcf_addr) != ESP_OK) {
            xSemaphoreGive(s_pcf_mutex);
            return ESP_ERR_INVALID_STATE;
        }
    }

    s_shadow_port = byte_val;
    esp_err_t err = i2c_bus_write_byte(s_pcf_addr, s_shadow_port);
    if (err != ESP_OK) {
        ESP_LOGW(TAG, "Failed to write PCF8574 port 0x%02X (err=%s). Triggering bus recovery and retry...",
                 s_shadow_port, esp_err_to_name(err));
        i2c_bus_recover();
        err = i2c_bus_write_byte(s_pcf_addr, s_shadow_port);
        if (err == ESP_OK) {
            ESP_LOGI(TAG, "PCF8574 write port retry succeeded (0x%02X)", s_shadow_port);
        } else {
            ESP_LOGE(TAG, "PCF8574 write port retry failed: %s", esp_err_to_name(err));
        }
    }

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
