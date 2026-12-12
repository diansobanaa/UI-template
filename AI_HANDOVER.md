# AI HANDOVER - SP-101-PHYSICAL-ESTOP-RELEASE-AND-LIVE-OTA-VERIFY (latest)

## Status
COMPLETE & VERIFIED ON LIVE OTA HARDWARE (`esp32-esp32-gh-01.local` / `192.168.0.170`, partition `ota_1`) — ESP32 Firmware Build PASS (`0x1bb4e0` bytes / 42% free, ESP-IDF `v5.5.5`), WiFi OTA Upload & Commit PASS (`23.5 s` → `ota_1`, `RUNNING / HEALTHY`), Live `GET /api/v1/alarms` `createdAtIso` & `resolvedAtIso` PASS.
**Safe Point**: `SP-101`

### 1. Summary of Changes (`SP-101`)
- **`esp32/main/services/panel_button_mgr.c`:**
  - Moved `BUTTON_MODE` (`GPIO 0`) 3s long-press execution out of `Tmr Svc` timer callback onto `panel_btn_worker_task` (bumped Internal RAM stack `4096 B → 5120 B`) to prevent stack overflow or flash-cache crashes during WiFi SoftAP toggle or NVS/SPIFFS safety recovery.
  - Added context-aware `handle_mode_long_press()`:
    - When `EMERGENCY_STOP` or `SAFETY_FAULT` is active: calls `safety_monitor_request_recovery()` (all actuators remain OFF), triggers `telemetry_mgr_trigger_transition("SAFETY_RECOVERY")`, plays 2× confirm beeps + green TFT `E-STOP OFF / SYSTEM SAFE` banner (`2.5 s`). If a physical hazard remains active (`WATER_TEMP_HIGH`, `SAFETY_SENSOR_STALE`, `MAINTENANCE_REQUIRED`), denies release with 3× rapid beeps + red TFT `RESUME DENY` banner showing the exact blocking reason (`3 s`).
    - When in `NORMAL` mode: safely toggles SoftAP / Direct Local Mode with 1× short beep + green TFT `SOFTAP ON / OFF` banner (`2 s`) without error.
- **`esp32/main/hal/tft_hal.h` & `esp32/main/hal/tft_hal.c`:**
  - Added thread-safe, non-blocking `tft_show_status_banner(header, line1, line2, is_error, duration_ms)` rendered on `tft_screen_task` (below `PANIC STOP` priority) with automatic screen restore.
- **`docs/COMPONENT_PIN_MAP.md`:**
  - Documented Button 1 (`GPIO 0`) dual-mode 3s long-press behavior (E-Stop release vs SoftAP toggle).

### 2. Verification Evidence
- **ESP32 Firmware Build (`scripts/build_esp32.ps1`, ESP-IDF `v5.5.5`):** PASS (`agrotech_esp32.bin` `0x1bb4e0` bytes, 42% free, 0 errors/warnings).
- **Live WiFi OTA (`192.168.0.169` → DHCP reboot `192.168.0.170`):** PASS (`1773.22 KB` in `23.5 s`, `COMMITTED` to `ota_1`, `uptimeSec=177`, `runtimeState=RUNNING`, `health=HEALTHY`).
- **Live Alarm Wall-Clock Verification (`GET /api/v1/alarms` on `192.168.0.170`):** PASS (`createdAtIso: "2026-12-12T05:35:21Z"`, `resolvedAtIso: "2026-12-12T05:35:22Z"`, restored cleanly to `RUNNING` / `0` active alarms).
- **Physical Panel Button 1 (`GPIO 0`) Hold Test:** Ready for on-site physical operator verification in the GH.

### 3. Next Action
- Operator can verify physical `MODE (GPIO 0)` 3s hold in the GH (both in normal mode for SoftAP toggle and during E-Stop for physical release), and hard-refresh Web UI (`Ctrl+F5`) to see alarm wall-clock times (`HH:MM:SS`) in `AlarmManagerOverlay`. Note that controller DHCP IP is currently `192.168.0.170` (`esp32-esp32-gh-01.local`).
