#include "hal/i2c_bus.h"
#include "config/pin_config.h"
#include "esp_log.h"
#include "freertos/FreeRTOS.h"
#include "freertos/semphr.h"

static const char *TAG = "I2C_BUS";

static bool s_initialized = false;
static SemaphoreHandle_t s_i2c_mutex = NULL;

esp_err_t i2c_bus_init(void)
{
    if (s_i2c_mutex == NULL) {
        s_i2c_mutex = xSemaphoreCreateMutex();
        if (s_i2c_mutex == NULL) {
            ESP_LOGE(TAG, "Failed to create I2C bus mutex");
            return ESP_ERR_NO_MEM;
        }
    }

    if (xSemaphoreTake(s_i2c_mutex, portMAX_DELAY) != pdTRUE) {
        return ESP_ERR_TIMEOUT;
    }

    if (s_initialized) {
        xSemaphoreGive(s_i2c_mutex);
        return ESP_OK;
    }

    ESP_LOGI(TAG, "Initializing shared I2C bus (Port=%d, SDA=GPIO %d, SCL=GPIO %d, Freq=%d Hz)...",
             I2C_PORT_NUM, PIN_I2C_SDA, PIN_I2C_SCL, I2C_FREQ_HZ);

    i2c_config_t conf = {
        .mode = I2C_MODE_MASTER,
        .sda_io_num = PIN_I2C_SDA,
        .scl_io_num = PIN_I2C_SCL,
        .sda_pullup_en = GPIO_PULLUP_ENABLE,
        .scl_pullup_en = GPIO_PULLUP_ENABLE,
        .master.clk_speed = I2C_FREQ_HZ,
    };

    esp_err_t err = i2c_param_config(I2C_PORT_NUM, &conf);
    if (err != ESP_OK) {
        ESP_LOGE(TAG, "i2c_param_config failed: %s", esp_err_to_name(err));
        xSemaphoreGive(s_i2c_mutex);
        return err;
    }

    err = i2c_driver_install(I2C_PORT_NUM, conf.mode, 0, 0, 0);
    if (err == ESP_ERR_INVALID_STATE) {
        /* Already installed */
        err = ESP_OK;
    }

    if (err != ESP_OK) {
        ESP_LOGE(TAG, "i2c_driver_install failed: %s", esp_err_to_name(err));
        xSemaphoreGive(s_i2c_mutex);
        return err;
    }

    s_initialized = true;
    ESP_LOGI(TAG, "Shared I2C bus initialized successfully.");
    xSemaphoreGive(s_i2c_mutex);

    i2c_bus_scan();
    return ESP_OK;
}

void i2c_bus_scan(void)
{
    ESP_LOGI(TAG, "Scanning shared I2C bus (0x01..0x7E)...");
    int count = 0;
    for (uint8_t addr = 1; addr < 127; addr++) {
        if (i2c_bus_probe(addr) == ESP_OK) {
            ESP_LOGI(TAG, "  -> Found active I2C device at 0x%02X", addr);
            count++;
        }
    }
    ESP_LOGI(TAG, "I2C bus scan complete. Total devices detected: %d", count);
}

bool i2c_bus_is_ready(void)
{
    return s_initialized;
}

bool i2c_bus_lock(TickType_t wait_ticks)
{
    if (s_i2c_mutex == NULL) {
        return false;
    }
    return (xSemaphoreTake(s_i2c_mutex, wait_ticks) == pdTRUE);
}

void i2c_bus_unlock(void)
{
    if (s_i2c_mutex != NULL) {
        xSemaphoreGive(s_i2c_mutex);
    }
}

esp_err_t i2c_bus_probe(uint8_t addr)
{
    if (!s_initialized) {
        esp_err_t err = i2c_bus_init();
        if (err != ESP_OK) return err;
    }

    if (!i2c_bus_lock(pdMS_TO_TICKS(100))) {
        return ESP_ERR_TIMEOUT;
    }

    i2c_cmd_handle_t cmd = i2c_cmd_link_create();
    i2c_master_start(cmd);
    i2c_master_write_byte(cmd, (addr << 1) | I2C_MASTER_WRITE, true);
    i2c_master_stop(cmd);
    esp_err_t ret = i2c_master_cmd_begin(I2C_PORT_NUM, cmd, pdMS_TO_TICKS(50));
    i2c_cmd_link_delete(cmd);

    i2c_bus_unlock();
    return ret;
}

esp_err_t i2c_bus_write_byte(uint8_t addr, uint8_t data)
{
    return i2c_bus_write(addr, &data, 1);
}

esp_err_t i2c_bus_read_byte(uint8_t addr, uint8_t *data)
{
    return i2c_bus_read(addr, data, 1);
}

esp_err_t i2c_bus_write(uint8_t addr, const uint8_t *data, size_t len)
{
    if (!s_initialized) {
        esp_err_t err = i2c_bus_init();
        if (err != ESP_OK) return err;
    }
    if (!data || len == 0) return ESP_ERR_INVALID_ARG;

    if (!i2c_bus_lock(pdMS_TO_TICKS(100))) {
        return ESP_ERR_TIMEOUT;
    }

    i2c_cmd_handle_t cmd = i2c_cmd_link_create();
    i2c_master_start(cmd);
    i2c_master_write_byte(cmd, (addr << 1) | I2C_MASTER_WRITE, true);
    for (size_t i = 0; i < len; ++i) {
        i2c_master_write_byte(cmd, data[i], true);
    }
    i2c_master_stop(cmd);
    esp_err_t ret = i2c_master_cmd_begin(I2C_PORT_NUM, cmd, pdMS_TO_TICKS(100));
    i2c_cmd_link_delete(cmd);

    i2c_bus_unlock();
    return ret;
}

esp_err_t i2c_bus_read(uint8_t addr, uint8_t *data, size_t len)
{
    if (!s_initialized) {
        esp_err_t err = i2c_bus_init();
        if (err != ESP_OK) return err;
    }
    if (!data || len == 0) return ESP_ERR_INVALID_ARG;

    if (!i2c_bus_lock(pdMS_TO_TICKS(100))) {
        return ESP_ERR_TIMEOUT;
    }

    i2c_cmd_handle_t cmd = i2c_cmd_link_create();
    i2c_master_start(cmd);
    i2c_master_write_byte(cmd, (addr << 1) | I2C_MASTER_READ, true);
    for (size_t i = 0; i < len; ++i) {
        i2c_ack_type_t ack = (i == len - 1) ? I2C_MASTER_NACK : I2C_MASTER_ACK;
        i2c_master_read_byte(cmd, &data[i], ack);
    }
    i2c_master_stop(cmd);
    esp_err_t ret = i2c_master_cmd_begin(I2C_PORT_NUM, cmd, pdMS_TO_TICKS(100));
    i2c_cmd_link_delete(cmd);

    i2c_bus_unlock();
    return ret;
}
