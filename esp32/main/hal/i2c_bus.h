#pragma once

#include <stdint.h>
#include <stdbool.h>
#include <stddef.h>
#include "esp_err.h"
#include "driver/i2c.h"

#ifdef __cplusplus
extern "C" {
#endif

/**
 * @file i2c_bus.h
 * @brief Centralized thread-safe driver for the shared I2C bus (I2C_NUM_0).
 * 
 * Shared between:
 *  - PCF8574 I/O Expander (4-ch Relay board, default 0x20 / 0x38)
 *  - BH1750 Ambient Light Sensor (default 0x23 / 0x5C)
 *  - DS3231 Real-Time Clock (0x68)
 */

/**
 * @brief Initialize shared I2C bus (SDA=GPIO 8, SCL=GPIO 9).
 * Idempotent: safe to call from multiple peripheral drivers at boot.
 * Does not delete the driver on single-device probe failures.
 */
esp_err_t i2c_bus_init(void);

/**
 * @brief Check if the shared I2C bus is initialized and ready.
 */
bool i2c_bus_is_ready(void);

/**
 * @brief Probe whether an I2C device ACKs at given 7-bit address.
 */
esp_err_t i2c_bus_probe(uint8_t addr);

/**
 * @brief Write a single byte to an I2C device.
 */
esp_err_t i2c_bus_write_byte(uint8_t addr, uint8_t data);

/**
 * @brief Read a single byte from an I2C device.
 */
esp_err_t i2c_bus_read_byte(uint8_t addr, uint8_t *data);

/**
 * @brief Write multiple bytes to an I2C device.
 */
esp_err_t i2c_bus_write(uint8_t addr, const uint8_t *data, size_t len);

/**
 * @brief Read multiple bytes from an I2C device.
 */
esp_err_t i2c_bus_read(uint8_t addr, uint8_t *data, size_t len);

/**
 * @brief Scan the I2C bus and log all responding device addresses.
 */
void i2c_bus_scan(void);

/**
 * @brief Lock shared I2C bus for thread safety.
 */
bool i2c_bus_lock(TickType_t wait_ticks);

/**
 * @brief Unlock shared I2C bus.
 */
void i2c_bus_unlock(void);

/**
 * @brief Force 9-clock I2C bus recovery sequence (handles stuck slave SDA).
 * Safe to call from any thread; acquires I2C mutex.
 * 
 * @return ESP_OK on success, error code otherwise
 */
esp_err_t i2c_bus_recover(void);

/**
 * @brief Force 9-clock I2C bus recovery sequence while holding the I2C mutex.
 * For internal use by I2C transactions that encounter bus lockup.
 * 
 * @return ESP_OK on success, error code otherwise
 */
esp_err_t i2c_bus_recover_locked(void);

#ifdef __cplusplus
}
#endif
