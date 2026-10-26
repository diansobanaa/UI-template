#pragma once

#include <stdint.h>
#include <stdbool.h>
#include "esp_err.h"
#include "driver/i2c.h"

#ifdef __cplusplus
extern "C" {
#endif

/**
 * @file pcf8574.h
 * @brief High-reliability driver for PCF8574 / PCF8574A 8-bit I2C I/O Expander.
 */

#define PCF8574_DEFAULT_ADDR   0x20  /* PCF8574 with A0=A1=A2=0 */
#define PCF8574A_DEFAULT_ADDR  0x38  /* PCF8574A with A0=A1=A2=0 */

/**
 * @brief Initialize PCF8574 I/O expander.
 * Automatically scans for 0x20 and 0x38 if addr is 0.
 * Sets all outputs to 1 (HIGH / Relay OFF) on startup for safe power-on.
 * 
 * @param port I2C port number (e.g. I2C_NUM_0)
 * @param addr I2C address (0 for auto-detect between 0x20 and 0x38)
 * @return ESP_OK on success, error code otherwise
 */
esp_err_t pcf8574_init(i2c_port_t port, uint8_t addr);

/**
 * @brief Check if PCF8574 is online and operational.
 */
bool pcf8574_is_available(void);

/**
 * @brief Get the resolved I2C address of PCF8574.
 */
uint8_t pcf8574_get_address(void);

/**
 * @brief Get the current shadow port state of PCF8574 (0xFF = all OFF/HIGH).
 */
uint8_t pcf8574_get_shadow(void);

/**
 * @brief Set level of a specific output pin (0 to 7).
 * Uses internal shadow register so other pins are preserved.
 * 
 * @param pin Pin index (0 to 7)
 * @param level 0 for LOW, 1 for HIGH
 * @return ESP_OK on success
 */
esp_err_t pcf8574_write_pin(uint8_t pin, uint8_t level);

/**
 * @brief Read the current state of a pin (0 to 7).
 * 
 * @param pin Pin index (0 to 7)
 * @param out_level Pointer to store the result (0 or 1)
 * @return ESP_OK on success
 */
esp_err_t pcf8574_read_pin(uint8_t pin, uint8_t *out_level);

/**
 * @brief Write all 8 pins at once.
 * 
 * @param byte_val 8-bit value (bit 0 = P0 ... bit 7 = P7)
 * @return ESP_OK on success
 */
esp_err_t pcf8574_write_port(uint8_t byte_val);

/**
 * @brief Read all 8 pins at once.
 * 
 * @param out_val Pointer to store 8-bit value
 * @return ESP_OK on success
 */
esp_err_t pcf8574_read_port(uint8_t *out_val);

#ifdef __cplusplus
}
#endif
