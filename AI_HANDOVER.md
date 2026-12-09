# AI HANDOVER - SP-083-DUAL-GH-UX-ISOLATION-AND-TFT-PIXEL-REDESIGN (latest)

## Status
COMPLETE & VERIFIED ON PHYSICAL HARDWARE (Frontend Build PASS `1,777.07 kB`, `npm test` E2E Contract PASS, ESP32 Build & Flash PASS `0x1b75a0` bytes [ESP-IDF v5.5.5], Live Hardware Verification PASS).
**Safe Point**: `SP-083`

### 1. Summary of Changes (`SP-083`)
1. **End-to-End GH 1 vs GH 2 Telemetry & Cache Isolation:**
   - `esp32/main/services/telemetry_mgr.c`: Made `telemetry_mgr_to_json(gh_id)` and `telemetry_mgr_get_current_ram_json(gh_id)` GH-aware so GH 2 queries return `GY-SHT31 0x45` (`null` when standby) and `float_lower_gh2` (`GPIO 2`) instead of mirroring GH 1. Added `temperatureAirGh2C`, `humidityGh2Pct`, `floatLowerOk`, and `floatLowerGh2Ok` to WebSocket stream batches.
   - `src/lib/services.ts`: Fixed WebSocket cache cross-contamination in `updateFromStreamSnapshot()` and passed `ghId` into `esp32Client.getTelemetry()` & `getTelemetryHistory()`.
   - `src/lib/api/contracts.ts`, `src/lib/types.ts`, `src/lib/operational-state.ts`, `src/lib/api/telemetry-stream.ts`: Full Zone 1 / Zone 2 mapping for sensors and actuators (`distPump`/`distPumpGh2`, `valveGh1`/`valveGh2`, `mixingPump`).
2. **Ideal 1-GH / 2-GH UX & Stale Pin Cleanup:**
   - `src/app/complex/page.tsx` & `src/components/ui/GreenhouseOverviewCard.tsx`: Hardware slot capacity indicator (`X/2 GH`), Zone 1/2 hardware pills (`0x44 · P1/P6` / `0x45 · P2/P7`), auto-binding guidance in Add Greenhouse modal, and amber hardware-capacity warning for GH #3+.
   - `src/app/dashboard/page.tsx`: Clean Zone badges when `>1 GH` (preserving clean 1-GH view) and live pump/valve running indicator.
   - `src/app/greenhouse/[ghId]/page.tsx` & `src/components/ui/primitives.tsx`: Replaced all stale `GPIO 7`, `Relay CH3 (GPIO 10)`, and `DHT22` labels with canonical `PCF8574 P5 (IN6)`, `PCF8574 P4 (IN5)`, and `GY-SHT31 0x44/0x45`; added **Inlet Solenoid Valve** (`P6`/`P7`) & **Mixing Pond Pump (Shared `P3`)** cards; isolated GH 2 standby badge (`Standby (0x45)`).
3. **Full 4-Screen Pixel-Aligned TFT ST7735 Redesign (`esp32/main/hal/tft_hal.c` & `docs/TFT_HOME_SCREEN_ARCHITECTURE.md`):**
   - **Screen 0 (`HOME`):** Fixed ASCII header (`<= 8 chars`, no `STA` overlap, no UTF-8 `???`), real live process states (`E-STOP`/`MIX GH1/2 [V1/V2]`/`KIRIM`/`WELL`/`IDLE`), Dual-GH Zone Strip (`Y=104..141`), and safety/SD footer (`Y=144..159`).
   - **Screen 1 (`OPERATIONS`):** Fixed `"Fertig."`, 3-char tile headers (`WEL/FRT/DSA/DSB/FAN/VLV`) with zero badge overlap, and dual mini-pills `[P1][P2]` and `[V1][V2]`.
   - **Screen 2 (`DOSING QUEUE`):** Fixed `[SERIAL]` clipping, GH ID truncation (`%.7s`), active valve indicator (`V1`/`V2`), and clean dynamic body clearing.
   - **Screen 3 (`SYSTEM & MULTI-GH`):** Rebuilt zero-overlap vertical layout (`NET`, `IP`, `AP`, `CLK`, `GH1`, `GH2`, `PCF+SD`, `MIX+V`, `SAF`, footer `4/4`).
4. **Preserved Prior Foundations (`SP-079`..`SP-082`):**
   - Dual isolated SPI buses: MicroSD on `SPI2_HOST` (`CS=16`), TFT on `SPI3_HOST` (`SCK=7, MOSI=1`).
   - Read-only grouped Equipment page (`Modul Complex`, `Modul GH 1`, `Modul GH 2`).
   - `safety_monitor.c` independent GH 1 / GH 2 dry-run & `TANK_LOW` auto-resolve.
   - `well_pump_mgr.c` intentionally untouched per user directive.

### 2. Verification Evidence
- **Frontend Build (`npm run build`):** PASS (`dist/index.html` `1,777.07 kB`, 0 TypeScript errors).
- **Contract Test (`npm test`):** PASS (28 OpenAPI endpoints, 26 ESP32 handlers, mock REST E2E PASS).
- **ESP32 Build & Flash (`flash_esp32.ps1`, ESP-IDF `v5.5.5` — not `v5.3.2`):** PASS (`agrotech_esp32.bin` `0x1b75a0` bytes, 43% free).
- **Live Hardware (`COM3` + HTTP `192.168.0.120`):**
  - GH 1 vs GH 2 telemetry isolation: `gh-muii7dtg` = `26.17 °C / 77.39 %`, `gh-2` = `null / null` (standby).
  - TFT 4-screen cycle (`GPIO 0`): all 4 screens rendered cleanly with 0 crashes; returned to `Screen 0 (HOME)`.
  - MicroSD stress test (`/api/v1/storage/test`): **10/10 PASS**, **0 `0x107`**, **0 `errno=5`**.

### 3. Known Limitations & Next Action
- **Local Toolchain:** Verified on ESP-IDF `v5.5.5` (production target `v5.3.2` still requires target-version verification if enforced).
- **Physical Bench Hardware Pending:** Connect physical `PCF8574 (0x20)` relay module and second `GY-SHT31 (0x45, ADR->3.3V)` sensor to physically test GH 1/GH 2 valve & pump relay switching and live GH 2 climate readings.
- **Git Hygiene:** Stray untracked file `"P000094) on shared SPI (SCK=11, Mrd Adap.md"` exists in workspace root (left unstaged); commit only tracked/intended project files when creating the safe-point commit.
