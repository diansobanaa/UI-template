# AI HANDOVER - SP-100-ALARM-CLOCK-TIMESTAMP-AND-UNCONDITIONAL-OTA (latest)

## Status
PARTIAL — Software Build & Contract Tests PASS (`dist/index.html` `1,861.38 kB`, `npm test` PASS, ESP32 Firmware `agrotech_esp32.bin` `0x1bad80` bytes / 42% free [ESP-IDF `v5.5.5`]). Live WiFi OTA to `192.168.0.169` (`esp32-esp32-gh-01.local`) is pending physical cooling/submersion of the water temperature sensor (`≤ 45.0 °C`) because the **old** firmware currently running on the ESP32 blocks OTA with `HTTP 409 SAFETY_FAULT_ACTIVE` while `WATER_TEMP_HIGH` holds `EMERGENCY_STOP`.
**Safe Point**: `SP-100` (PARTIAL — build/code verified, live OTA deploy pending sensor `≤ 45.0 °C`)

### 1. Summary of Changes (`SP-100`)
- **Alarm Wall-Clock Timestamp (`esp32/main/services/alarm_mgr.h`, `alarm_mgr.c`, `contracts/UI_ESP32_OPENAPI.yaml`, `src/lib/api/contracts.ts`, `src/components/AlarmManagerOverlay.tsx`):**
  - Added `time_t` wall-clock epoch recording (`created_at_epoch`, `acknowledged_at_epoch`, `silenced_at_epoch`, `resolved_at_epoch`) when RTC/SNTP time is valid (`>= 1700000000`) and serialized optional nullable ISO-8601 fields `createdAtIso`, `acknowledgedAtIso`, `silencedAtIso`, `resolvedAtIso` in `GET /api/v1/alarms` while preserving existing numeric monotonic fields (`createdAt`, etc.).
  - Updated `AlarmManagerOverlay.tsx` to display `HH:MM:SS` alarm clock with `Clock` icon on Critical Alarm cards, Operational Safety Fault cards, and Tamper Loop banners (expanded & minimized), plus full date/time inside **Rincian**.
- **Unconditional OTA Recovery (`esp32/main/services/ota_mgr.c`, `scripts/deploy_ota.ps1`, `docs/ESP32_FLASHING_GUIDE_BY_OTA.MD`):**
  - Removed blocking `HTTP 409` interlock rejections and `STAGED_REBOOT_DEFERRED` in `ota_mgr.c` so Emergency Stop, safety faults (`WATER_TEMP_HIGH`, `TAMPER_LOOP_OPEN`), fertigation, water transfer, or active well pump can NEVER block OTA firmware updates.
  - Added `ota_prepare_unconditional_flash()` to log active conditions and immediately force all physical actuators OFF fail-safe (`actuator_hal_emergency_shutdown_all()`) before writing flash (and again before reboot), preserving Bearer auth, header/chip/project/SHA-256 validation, and auto-rollback.
  - Updated `scripts/deploy_ota.ps1` pre-flight check to warn without aborting (`exit 1` removed).

### 2. Verification Evidence
- **Frontend Build (`npm run build`):** PASS (`dist/index.html` `1,861.38 kB`, 0 TypeScript errors).
- **E2E Contract Test (`npm test`):** PASS (28 OpenAPI endpoints, 26 ESP32 handlers).
- **ESP32 Firmware Build (`scripts/build_esp32.ps1`, ESP-IDF `v5.5.5`):** PASS (`agrotech_esp32.bin` `0x1bad80` bytes, 42% free, 0 errors).
- **Live OTA Deploy (`192.168.0.169`):** BLOCKED by currently running pre-SP-100 firmware (`HTTP 409 SAFETY_FAULT_ACTIVE` — `WATER_TEMP_HIGH` sensor not yet submerged in water, reading > 45.0 °C).

### 3. Next Action
1. Once the user submerges/cools the water temperature sensor (`≤ 45.0 °C`) in the greenhouse, send enveloped `RESUME_SYSTEM` to `http://192.168.0.169/api/v1/commands` and run `powershell -ExecutionPolicy Bypass -File scripts\deploy_ota.ps1 -Esp32Ip 192.168.0.169` (or flash once via USB).
2. Verify `GET /api/v1/alarms` returns `createdAtIso` and verify future OTA updates succeed even during `EMERGENCY_STOP`.
3. Update `SP-100` status from `PARTIAL` to `COMPLETE & VERIFIED ON PHYSICAL HARDWARE` once live OTA passes.
