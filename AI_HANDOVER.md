# AI HANDOVER - SP-102-DS18B20-GLITCH-HARDENING-AND-3X30S-OVERTEMP-CONFIRM (latest)

## Status
COMPLETE (FIRMWARE BUILD PASS) — ESP32 Firmware Build PASS (`0x1bbde0` bytes / 42% free, ESP-IDF `v5.5.5`, 0 errors, 0 new warnings). Ready for WiFi OTA upload and on-site verification.
**Safe Point**: `SP-102`

### 1. Summary of Changes (`SP-102`)
- **`esp32/main/hal/sensor_hal.h` & `esp32/main/hal/sensor_hal.c`:**
  - Added `int64_t temp_updated_ms` to `sensor_readings_t` to track fresh accepted DS18B20 conversions.
  - Fixed critical GPIO 17 pull-mode enum bug (`gpio_set_pull_mode(..., GPIO_PULLUP_ENABLE)` previously passed `1` = `GPIO_PULLDOWN_ONLY`), migrating `PIN_IN_TEMP_DS18B20` to explicit `GPIO_MODE_INPUT_OUTPUT_OD` with `pull_up_en = GPIO_PULLUP_ENABLE` / `pull_down_en = GPIO_PULLDOWN_DISABLE`.
  - Updated 1-Wire bit-banging (`ds18b20_reset`, `ds18b20_write_bit`, `ds18b20_read_bit`) to pure open-drain level switching (`0` = drive LOW, `1` = release HIGH) for `< 15 µs` read-slot accuracy and zero push-pull contention.
  - Rejected DS18B20 Power-On Reset sentinel **`+85.00 °C` (`raw == 0x0550`)** and invalid scratchpad config register bytes (`(scratchpad[4] & 0x9F) != 0x1F`), immediately triggering a fresh `0x44` re-conversion on fast retry (`2 s`).
  - Added 1-step spike re-verification (`|ΔT| > 15.0 °C` held once and re-converted in `2 s`) and 2-retry transient-glitch latch (without advancing `temp_updated_ms`).
- **`esp32/main/services/safety_monitor.c`:**
  - Replaced single-sample instant `WATER_TEMP_HIGH` E-Stop with a non-blocking **3× every 30 seconds (~90 s)** confirmation state machine requiring fresh DS18B20 readings (`temp_updated_ms` advanced, age `≤ 60 s`) at each check. Auto-cancels immediately if temperature drops `≤ 45.0 °C` or sensor becomes unavailable/stale.
  - Included measured temperature and confirmation count (`confirmed 3/3 every 30s, measured: %.2f C`) in fault and recovery-denial messages.
  - Aligned `alarm_mgr_raise(ALARM_PRIO_CRITICAL, fault_code, ...)` right after `actuator_hal_emergency_stop()` (before `command_mgr_notify_safety_trip()`) so fault cause timestamp matches E-Stop without 2-second lag, and cleared pending over-temp state on recovery.
- **Canonical Docs:**
  - Updated `docs/COMPONENT_PIN_MAP.md` and `docs/HARDWARE_WIRING_MAP.md` (Section 2.4, 2.13, and 3.1).

### 2. Verification Evidence
- **ESP32 Firmware Build (`scripts/build_esp32.ps1`, ESP-IDF `v5.5.5`):** PASS (`agrotech_esp32.bin` `0x1bbde0` bytes, 42% free, 0 errors, 0 new warnings).
- **Physical / Live Hardware Verification:** Pending WiFi OTA flash (`scripts/deploy_ota.ps1`) to controller and physical check of 4.7 kΩ pull-up / DS18B20 wiring at the GH panel.

### 3. Next Action
- Deploy the compiled `esp32/build/agrotech_esp32.bin` via WiFi OTA (`scripts/deploy_ota.ps1`) once the ESP32 controller is reachable on LAN, and verify physical DS18B20 4.7 kΩ pull-up resistor & cable routing away from 220V AC relay/pump wires.
