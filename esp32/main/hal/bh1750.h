#pragma once

#include <stdint.h>
#include <stdbool.h>
#include "esp_err.h"
#include "driver/i2c.h"

#ifdef __cplusplus
extern "C" {
#endif

/**
 * @file bh1750.h
 * @brief High-reliability driver for BH1750 / GY-302 Ambient Light (Lux) Sensor.
 */

#define BH1750_DEFAULT_ADDR 0x23 /* ADDR pin connected to GND (GY-302 default) */
#define BH1750_ALT_ADDR     0x5C /* ADDR pin connected to VCC (3.3V) */

/* BH1750 Opcodes */
#define BH1750_CMD_POWER_DOWN  0x00
#define BH1750_CMD_POWER_ON    0x01
#define BH1750_CMD_RESET       0x07
#define BH1750_CMD_CONT_H_RES  0x10 /* 1 lx resolution, 120ms typ measurement */
#define BH1750_CMD_CONT_H_RES2 0x11 /* 0.5 lx resolution */
#define BH1750_CMD_CONT_L_RES  0x13 /* 4 lx resolution, 16ms typ measurement */

/**
 * @brief Initialize BH1750 sensor.
 * Automatically scans 0x23 and 0x5C if addr is 0.
 * Configures continuous high-resolution mode (1 lx resolution).
 * 
 * @param port I2C port number
 * @param addr 7-bit I2C address (0 for auto-detection)
 * @return ESP_OK on success, error code otherwise
 */
esp_err_t bh1750_init(i2c_port_t port, uint8_t addr);

/**
 * @brief Check if BH1750 sensor is online and initialized.
 */
bool bh1750_is_available(void);

/**
 * @brief Get the resolved I2C address.
 */
uint8_t bh1750_get_address(void);

/**
 * @brief Read ambient light level in Lux.
 * 
 * @param out_lux Pointer to store calculated lux value
 * @return ESP_OK on success, error code otherwise
 */
esp_err_t bh1750_read_lux(float *out_lux);

#ifdef __cplusplus
}
#endif
