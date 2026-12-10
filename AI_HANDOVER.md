# AI HANDOVER - SP-086-ADVANCE-MATRIX-ZOOM-SMART-DATE-AND-FIRMWARE-HISTORY (latest)

## Status
COMPLETE & VERIFIED ON PHYSICAL HARDWARE (Frontend Build PASS `1,824.30 kB`, `npm test` E2E Contract PASS, ESP32 Build & Flash PASS `0x1b83e0` bytes [ESP-IDF v5.5.5], Live Hardware Verification PASS).
**Safe Point**: `SP-086`

### 1. Summary of Changes (`SP-086`)
1. **Pro-Grade Zoom & Synchronized Matrix UX (`charts.tsx`, `telemetry-presentation.ts`, `greenhouse/[ghId]/page.tsx`):**
   - Native non-passive wheel listener: plain scroll scrolls the page; **`Ctrl + Scroll`** performs cursor-anchored zoom across **`24H`, `7D`, and `30D`**; **`Shift + Scroll`** / **`Ctrl + Drag`** pans smoothly; **Click + Drag** brush-zooms; **Double-Click / `Esc`** resets zoom.
   - Added **Master Timeline Scrubber**, synchronized `sharedZoomRange` across all Matrix cards, layout switcher (`3-Col` / `2-Col` / `Lebar`), **Actuator Duty Strip**, zoom-scoped `Peak`/`Low`/`% ok` stats, and 1-click `7D`/`30D` → `24H` date drill-down.
   - Fixed past-date 24H rendering & local WIB date math (full 288 slots `00:00–23:59` without clipping at today's clock).
2. **Smart Date Navigator (`src/components/greenhouse/SmartDatePicker.tsx`):**
   - Replaced native `<input type="date">` with 1-click `[ ‹ ] [ 📅 Hari Ini / Kemarin ] [ › ]` stepper and dark-emerald calendar popover with quick presets (`Hari Ini`, `Kemarin`, `2–3 Hari Lalu`, `7D`, `30D`) and MicroSD green data dots from `availableDates`.
3. **ESP32 Firmware Rich History & Post-SNTP Fix (`telemetry_store.h/.c`, `telemetry_mgr.c`):**
   - Enriched `/api/v1/telemetry/history` with `temperatureAirMinC/MaxC`, `humidityMinPct/MaxPct`, `lightLux`, `waterLevelPct`, `totalLiters`, `actuatorMask`, `availableDates` (case-insensitive FAT32 scan, 60s cached), true 8h `min`/`max` on `30D`, and full **288-slot** past-date loading directly from `/sdcard/telemetry/tlm_YYYYMMDD.dat`.
   - Added automatic `7D`/`30D` rollup backfill for missing past `.dat` dates and fixed **post-SNTP boot recovery** so morning records are automatically restored into RAM when DS3231 boots in year 2000 and SNTP syncs seconds later.

### 2. Verification Evidence
- **Frontend Build (`npm run build`):** PASS (`dist/index.html` `1,824.30 kB`, 0 TypeScript errors).
- **Contract Test (`npm test`):** PASS (28 OpenAPI endpoints, 26 ESP32 handlers, mock REST E2E PASS).
- **ESP32 Build & Flash (`flash_esp32.ps1`, ESP-IDF `v5.5.5` — not `v5.3.2`):** PASS (`agrotech_esp32.bin` `0x1b83e0` bytes, 43% free).
- **Live Hardware (`COM3` + HTTP `192.168.0.120`):**
  - `24H Today`: `288` slots, **`112` valid slots restored (`01:50–12:50`)** post-SNTP with measured `min`/`max`, `availableDates: ["2026-12-10"]`.
  - `7D`: `24` slots (`12` valid hours); `30D`: `3` slots (`2` valid 8h blocks).
  - GH 2 `24H` isolation: `0` leaked GH 1 points while `0x45` standby.
  - MicroSD `/api/v1/storage/test`: **5/5 PASS**, **0 `0x107`**.

### 3. Next Action
- Refresh the Greenhouse **Lingkungan** tab in the browser and test `Ctrl + Scroll` zoom, `Shift + Scroll` pan, Master Timeline Scrubber, `3-Col / 2-Col / Lebar`, and the new Smart Date Picker (`‹ / Kemarin`). Connect physical `PCF8574 (0x20)` and `GY-SHT31 (0x45)` for dual-GH bench switching verification.
