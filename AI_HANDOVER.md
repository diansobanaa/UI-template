# AI HANDOVER - SP-095-WELL-PUMP-PHYSICAL-BUTTON-HARDENING (latest)

## Status
COMPLETE — SOFTWARE BUILD VERIFIED (ESP32 Firmware Build PASS `0x1ba200` bytes / 42% free [ESP-IDF `v5.5.5`], 0 warnings; physical hardware deploy & field button test PENDING).
**Safe Point**: `SP-095`

### 1. Summary of Changes (`SP-095`)
- **`esp32/main/hal/button_hal.c`:**
  - Added explicit `gpio_reset_pin()` before `gpio_config()` for active buttons (`GPIO 0`, `GPIO 39 / MTCK`, `GPIO 46`) and seeded initial `current_state`/`last_raw_state` from actual pin levels at boot.
  - Hardened debounce stability from `40 ms` (`stable_count >= 2`) to **`60 ms` (`stable_count >= 3` @ 20 ms poll)** — stays instant (~0.06s) for operator safety while filtering short EMI/bounce pulses.
- **`esp32/main/services/panel_button_mgr.c`:**
  - Added **`WELL_PUMP_BTN_COOLDOWN_MS = 2000` (2-second refractory lockout)** after every confirmed physical Well Pump toggle (stamping only on actual state change, so stopping a Web UI/Schedule run via physical button remains 0-delay).
  - Moved `panel_btn_worker` from PSRAM stack to **Internal RAM (`4096 B`)** to eliminate PSRAM cache-disable panic risk when `well_pump_logger_stop_cycle()` falls back to `/spiffs/well_pump.log`.
  - Aligned boot/press log messages to reflect `30-min limit, 2000ms cooldown`.
- **`esp32/main/services/well_pump_mgr.c`:**
  - Aligned `well_pump_toggle_physical()` `OFF → ON` guard with `well_pump_manual_start()` and `well_pump_monitor_task()` (`actuator_hal_is_emergency_stopped() || !safety_monitor_allows_commands()`) so a latched non-E-Stop safety fault cannot flash the pump ON for 250 ms before `SAFETY_LOCK` shuts it down.
  - Kept `ON → OFF` via physical button **unconditionally permitted** for operator safety.
- **`docs/COMPONENT_PIN_MAP.md`:**
  - Updated Button 2 (`GPIO 39`) documentation to match actual 30-min runtime ceiling, 60 ms debounce, 2 s cooldown, and safety-lock rules.

### 2. Verification Evidence
- **ESP32 Firmware Build (`scripts/build_esp32.ps1`, ESP-IDF `v5.5.5`):** PASS (`agrotech_esp32.bin` `0x1ba200` bytes, 42% free, 0 errors/warnings on modified files).
- **Physical Hardware Verification:** PENDING — ESP32 (`192.168.0.120`) was unreachable during this session.

### 3. Known Notes
- Pre-existing unrelated working-tree modifications exist in `esp32/main/services/ota_mgr.c`, `esp32/main/services/telemetry_mgr.c`, `esp32/main/storage/telemetry_store.c`, `src/components/schedule/AddFertigationDrawer.tsx`, and an untracked file — left untouched.
- If the pump still drops OFF with the Web UI staying `RUNNING / ON` after flashing `SP-095`, check hardware 220V AC EMI / voltage dip causing PCF8574 (`0x20`) reset or ESP32 brownout (`CONFIG_ESP_BROWNOUT_DET_LVL=7`).

### 4. Next Action
- Deploy `esp32/build/agrotech_esp32.bin` via WiFi OTA (`scripts/deploy_ota.ps1 -Esp32Ip 192.168.0.120`) or USB (`scripts/flash_esp32.ps1`), then test physical Button 2 (`GPIO 39`):
  1. Single click → pump turns ON immediately (~60 ms) and stays ON cleanly (rapid bounce/re-click within 2 s is ignored).
  2. Wait ≥ 2 s → single click → pump turns OFF immediately (~60 ms).
  3. Start pump from Web UI → press physical Button 2 immediately → pump turns OFF immediately (~60 ms, no 2 s wait).
