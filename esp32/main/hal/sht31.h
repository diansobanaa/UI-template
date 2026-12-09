#pragma once

#include <stdbool.h>
#include <stdint.h>
#include "esp_err.h"
#include "driver/i2c.h"

#ifdef __cplusplus
extern "C" {
#endif

/**
 * @file sht31.h
 * @brief Driver for Sensirion GY-SHT31 / SHT31-D I2C Temp & Humidity Sensor.
 *
 * Shared I2C Bus (GPIO 8 SDA, GPIO 9 SCL):
 *  - Default I2C Address: 0x44 (ADR pin -> GND or floating)
 *  - Alt I2C Address:     0x45 (ADR pin -> VCC)
 */

#define SHT31_DEFAULT_ADDR 0x44
#define SHT31_ALT_ADDR     0x45

esp_err_t sht31_init(i2c_port_t port, uint8_t addr);
bool sht31_is_available(void);
uint8_t sht31_get_address(void);
esp_err_t sht31_read(float *out_temp_c, float *out_humidity_rh);

/* Multi-sensor (GH 1 @ 0x44, GH 2 @ 0x45) address-explicit helpers */
esp_err_t sht31_init_at(i2c_port_t port, uint8_t addr);
esp_err_t sht31_read_at(uint8_t addr, float *out_temp_c, float *out_humidity_rh);

#ifdef __cplusplus
}
#endif
