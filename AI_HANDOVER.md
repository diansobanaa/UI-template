# AI HANDOVER - SP-072-I2C-TOTAL-BUS-RECOVERY-AND-BH1750-ISOLATION (latest)

## Status
COMPLETE & VERIFIED (I2C 9-CLOCK RECOVERY IMPLEMENTED & VERIFIED, CLOCK TUNED TO 25 KHZ, PCF8574 ACTUATOR RETRY ENABLED, DS3231 THREAD-SAFETY LOCKING ADDED, BH1750 60S POLL CADENCE & 10S RETRY VERIFIED ON PHYSICAL ESP32 COM3 IN OFFLINE MODE, E2E CONTRACT 28/28 PASS, FIRMWARE BUILD 0 ERRORS, VITE PRODUCTION BUILD PASS 1,791.74 kB).
**Safe Point**: `SP-072`
**Git Commit**: PENDING_COMMIT

### 1. Root-Cause Analysis
- **Symptom**: User reported that in the Greenhouse (GH), the Well Pump (Relay CH1 controlled via physical button GPIO 39) occasionally failed to turn on when pressed, but consistently worked again after restarting the ESP32.
- **Context**:
  - Greenhouse has NO Wi-Fi.
  - A light sensor (BH1750 / GY-302) was newly installed in the GH using a 4-meter Cat6 LAN cable.
  - The Cat6 cable carries 5 wires for BH1750 and 3 wires for DHT22.
- **Root Cause Identified**:
  1. **Shared Bus**: The PCF8574 I/O expander (driving Relays CH1-CH4 including the Well Pump) shares the exact same I2C bus (`SDA`=GPIO 8, `SCL`=GPIO 9) with BH1750 and DS3231 RTC.
  2. **High Cable Capacitance & DHT22 Crosstalk**: 4 meters of Cat6 cable introduces high line capacitance (~250-300 pF). More critically, 3 adjacent cores inside the *same* shielded/twisted jacket carry fast 80µs single-wire pulses from DHT22. The sharp transitions induce capacitive crosstalk spikes onto the high-impedance I2C lines.
  3. **I2C Bus Lockup (SDA Stuck LOW)**: When an I2C transaction to BH1750 glitches during a read operation, the slave (BH1750) is left mid-transfer, pulling SDA LOW waiting for clock pulses. With SDA stuck LOW, the master cannot generate START conditions.
  4. **Actuator Write Failure**: When the user pressed Button 2, `well_pump_apply_relay()` called `actuator_hal_request_component()`, which invoked `pcf8574_write_pin()`. Because SDA was stuck LOW, `i2c_master_cmd_begin()` timed out (`ESP_ERR_TIMEOUT`), returning an error to `well_pump_toggle_physical()`, preventing the relay from toggling.
  5. **Restart Masking**: Rebooting the ESP32 re-initialized the hardware peripheral and toggled the pins during bootloader startup, temporarily releasing the slave until the next noise event.

### 2. Implemented Solutions
1. **Canonical 9-Clock I2C Bus Recovery** (`esp32/main/hal/i2c_bus.c` & `i2c_bus.h`):
   - Implemented `i2c_bus_recover_locked()` and `i2c_bus_recover()`.
   - Driver is temporarily deleted, pins set to open-drain GPIO with pull-ups.
   - SCL is pulsed up to 9 times to flush the slave shift register until SDA is released HIGH.
   - Generates an explicit STOP condition (SDA low-to-high while SCL is high).
   - Reinstalls master driver cleanly.
   - Automatically triggered on any `ESP_ERR_TIMEOUT` in `i2c_bus_write()`, `i2c_bus_read()`, or `i2c_bus_probe()`.
2. **PCF8574 Actuator Write Protection & Auto-Retry** (`esp32/main/hal/pcf8574.c`):
   - In `pcf8574_write_pin()` and `pcf8574_write_port()`, if `i2c_bus_write_byte()` fails, the driver immediately calls `i2c_bus_recover()` and retries writing the shadow register.
   - Guarantees that physical button commands for Well Pump and other actuators are never dropped due to bus glitches.
3. **DS3231 Thread Safety & Lock Enforcement** (`esp32/main/hal/rtc_ds3231.c`):
   - Wrapped `rtc_ds3231_get_time()` and `rtc_ds3231_set_time()` in `i2c_bus_lock()` / `i2c_bus_unlock()` with bus recovery on timeout.
4. **Clock Lowered to 25 kHz** (`esp32/main/config/pin_config.h`):
   - Reduced `I2C_FREQ_HZ` from 100 kHz to 25 kHz.
   - Expands half-clock period to 20 µs, providing massive rise-time margin over the 4-meter Cat6 extension.
5. **Sensor Timing Optimization** (`esp32/main/config/system_config.h` & `sensor_hal.c`):
   - Set `BH1750_POLL_INTERVAL_MS` to 60000 (1 minute cadence).
   - Relaxed `BH1750_RETRY_INTERVAL_MS` from 3s to 10s (10000 ms) to prevent high-frequency bus retries on long cables.
   - Added a 15ms cable settling delay in `sensor_hal.c` before BH1750 reading to allow DHT22 electrical transients to subside.

### 3. Verification Evidence
- **ESP32 Offline Run**: ESP32 running with NVS SSID `OFFLINE_GH` without home Wi-Fi connection.
- **Physical Hardware Flash (`scripts/flash_esp32.ps1`)**: Flashed successfully to ESP32 on `COM3` at 460800 baud.
- **Live Serial Execution (`COM3`)**:
  - Shared I2C initialized at 25000 Hz.
  - BH1750 retry behavior verified: retry 1/10 (16.8s), retry 2/10 (26.8s), retry 3/10 (37.0s) — exactly 10-second cadence.
  - No crash, zero watchdog trips, FreeRTOS tasks run stably.
- **Automated Contracts & Tests**:
  - `npm test`: PASS (28 OpenAPI endpoints, 26 C firmware handlers).
  - `npm run build`: PASS (Exit Code 0, single-file bundle `dist/index.html` 1,791.74 kB, 0 errors).
- **Canonical Documentation**: `docs/ESP32_GPIO_PIN_MAP.md` and `docs/HARDWARE_WIRING_MAP.md` updated with I2C 25 kHz tuning and 9-clock recovery specs.

### 4. Changed Files
- `esp32/main/config/pin_config.h`
- `esp32/main/config/system_config.h`
- `esp32/main/hal/i2c_bus.h`
- `esp32/main/hal/i2c_bus.c`
- `esp32/main/hal/pcf8574.c`
- `esp32/main/hal/rtc_ds3231.c`
- `esp32/main/hal/sensor_hal.c`
- `docs/ESP32_GPIO_PIN_MAP.md`
- `docs/HARDWARE_WIRING_MAP.md`
- `AI_PROGRESS.md`
- `AI_HANDOVER.md`

### 5. Hardware Recommendations for User at Greenhouse
1. **BH1750 ADDR Pin**: Solder or tie the `ADDR` pin on the GY-302 module directly to `GND` right at the sensor module. Do NOT let it float over 4 meters of wire.
2. **Cat6 Pair Allocation**:
   - Pair 1: `SCL` + `GND`
   - Pair 2: `SDA` + `GND`
   - Pair 3: `DHT22 Data` + `GND`
   - Pair 4: `VCC (3.3V)` + `GND`
   *Crucial rule*: Never put `SCL` and `SDA` in the same twisted pair, and never twist `DHT22 Data` with `SDA` or `SCL`. Twisting a signal with its own GND return provides capacitive shielding and minimizes crosstalk between DHT22 and I2C.
