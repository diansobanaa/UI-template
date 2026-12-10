# AI HANDOVER - SP-094-PPM-MODE-ESP32-AUTHORITATIVE (latest)

## Status
COMPLETE & VERIFIED (Frontend Build PASS `1,858.06 kB`, `npm test` E2E Contract PASS, 6/6 PPM Assertions PASS, ESP32 Firmware Build PASS `0x1ba070` bytes [ESP-IDF v5.5.5], Live WiFi OTA PASS `23.07s` to `ota_0` at `192.168.0.120`, Live Hardware API & NVS v1→v2 Lossless Migration PASS).
**Safe Point**: `SP-094`

### 1. Summary of Changes (`SP-094`)
- **ESP32 Firmware (`storage_mgr.h/.c`, `calibration_mgr.h/.c`, `api_calibration_handlers.c`, `scheduler.c`):**
  - Added authoritative `NUTRIENT_PPM` feed-forward calibration (1:1 AB Mix, `maxTargetPpm = 3000`, `minDosingMl = 5`) with 3-tier persistence (SPIFFS + MicroSD + NVS `cal_compact` v2 with automatic lossless migration from v1).
  - Extended `GET/POST /api/v1/calibration/rate` to read and persist `nutrientPpm` with strict HTTP 422 validation (`rawWaterPpm: 0..1000`, `ppmYieldFactor: 20..1000`).
  - Added just-in-time runtime PPM → mL resolution in `scheduler.c` before `protocol_mixing()` at both scheduled and on-demand mixing launch sites, so recalibrating automatically applies to all existing PPM schedules on subsequent runs while blocking uncalibrated or unsafe targets.
- **OpenAPI & Frontend (`UI_ESP32_OPENAPI.yaml`, `calibration-math.ts`, `schedule-compiler.js`, `execution-plan-generator.js`, `NutrientPpmCalibrationCard.tsx`, `calibration/page.tsx`, `AddFertigationDrawer.tsx`, `fertigationErrorMap.ts`):**
  - Added **Kalibrasi Nutrisi PPM (TDS Pen Meter)** card on `/calibration` with 4-field benchtop dilution test (`1 L`/`10 L` presets, live DS18B20 water temp, 100 L dosing preview) and **Verifikasi & Auto-Tune Pasca-Mixing** tab.
  - Wired strict uncalibrated block + live mL/duration preview in `AddFertigationDrawer.tsx` for `targetMode = "ppm"`.
  - Updated canonical doc `docs/PPM_CALIBRATION_AND_DOSING_TRANSLATION_PLAN.md` to v2.0.0.

### 2. Verification Evidence
- **Frontend Build (`npm run build`):** PASS (`dist/index.html` `1,858.06 kB`, 0 TypeScript errors).
- **E2E Contract Test (`npm test`):** PASS (28 OpenAPI endpoints, 26 ESP32 handlers, Mock E2E REST PASS).
- **PPM Execution-Plan Assertions (`verify_ppm.mjs`):** PASS (6/6 assertions including Day-1 vs Day-11 dynamic recalibration and 3000 PPM ceiling).
- **ESP32 Build & WiFi OTA (`scripts/build_esp32.ps1` + `scripts/deploy_ota.ps1 -Esp32Ip 192.168.0.120`, ESP-IDF `v5.5.5`):** PASS (`1768.11 KB` in `23.07s` → `ota_0`, `HEALTHY / RUNNING`).
- **Live ESP32 Hardware API (`192.168.0.120`):** PASS — pre-existing calibrations 100% preserved across NVS v1→v2 migration (`pump_dosing_a=1.835`, `pump_dosing_b=1.235`, `pump_submersible=140`, `flowRawPulsesPerL=680.38`), `nutrientPpm` active (`calibrated=false`, `maxTargetPpm=3000`, `minDosingMl=5`), invalid `k=5` rejected with `HTTP 422`.

### 3. Next Action
- Operator performs the physical 10 L benchtop dilution test with handheld TDS pen on `/calibration` (`NutrientPpmCalibrationCard`), saves `rawWaterPpm` & `k` to ESP32, creates a `PPM Mode` schedule in `AddFertigationDrawer`, and verifies actual tank PPM after a small test batch (using the Auto-Tune tab if drift > ±5%).
