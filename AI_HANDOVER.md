# AI HANDOVER - SP-087-NON-TODAY-TELEMETRY-ACCURACY-AND-CALENDAR-GRIDS (latest)

## Status
COMPLETE & VERIFIED ON PHYSICAL HARDWARE (Frontend Build PASS `1,826.18 kB`, `npm test` E2E Contract PASS, ESP32 Build & Flash PASS `0x1b8640` bytes [ESP-IDF v5.5.5], Live Hardware Verification PASS).
**Safe Point**: `SP-087`

### 1. Summary of Changes (`SP-087`)
1. **Firmware Strict Calendar Grids & Offline Resilience (`esp32/main/services/telemetry_mgr.c`):**
   - Rewrote `7D` to emit a strict **7-calendar-day grid** (`anchor - 6 .. anchor` × 24h = **168 slots**) and `30D` to emit a strict **30-calendar-day grid** (`anchor - 29 .. anchor` × 3 blocks = **90 slots** with true 8h `min`/`max`), keeping unrecorded days cleanly `null`.
   - Added `resolve_calendar_anchor_date()` + `date_int_subtract_days()` so even before SNTP syncs (DS3231 at year 2000), `7D`/`30D` anchor on the latest valid rollup date (`>= 20240101`) without duplicating today across all days.
   - Filtered unmeasured `0.0f` air temp/humidity values in `7D` to `null` (eliminating fake `0°C`/`0%` drop at `00:00`) and gated GH 2 `valid` flags cleanly.
2. **Frontend Archive-Date Isolation & Multi-Range Accuracy (`src/lib/telemetry-presentation.ts`, `src/lib/services.ts`, `src/app/greenhouse/[ghId]/page.tsx`):**
   - Isolated past-date views (`selectedDate < today`) from today's live `telemetrySnapshot` and `gh.telemetry` across all 7 top metric cards, VPD & Dew Point Guard, Matrix Grid headers, Archive Profile, and Zone Comparison (`–` on unrecorded dates, closing value on recorded dates).
   - Guarded `useTelemetryStream` `onBackfill`, `visibilitychange`, `handleRangeChange`, and `handleDateChange` with `activeViewRef` + `historyReqSeqRef` so live `24H` backfills never overwrite `Kemarin`, `7D`, or `30D`, cleared stale history on switch, and normalized `YYYYMMDD` cache keys in `telemetryService`.
   - Updated `deriveVpdEnvironmentMetric()` to compute stats on `activeRange` (`24H`/`7D`/`30D`), updated `computeDayNightDif()` to parse `"DD/MM HH:MM"` labels across all ranges, fixed `compareYesterday` to use local WIB date (`formatLocalYmd`), and rendered actual calendar date ticks on Single Focus `7D`/`30D`.

### 2. Verification Evidence
- **Frontend Build (`npm run build`):** PASS (`dist/index.html` `1,826.18 kB`, 0 TypeScript errors).
- **Contract Test (`npm test`):** PASS (28 OpenAPI endpoints, 26 ESP32 handlers, mock REST E2E PASS).
- **ESP32 Build & Flash (`flash_esp32.ps1`, ESP-IDF `v5.5.5` — not `v5.3.2`):** PASS (`agrotech_esp32.bin` `0x1b8640` bytes, 43% free, 0 warnings).
- **Live Hardware (`COM3` + HTTP `192.168.0.120`):**
  - `24H Today`: `461 ms`, `288` slots, **`139` valid (`00:20–14:15`, `28.87°C`)**.
  - `24H 2026-12-10` (explicit): `431 ms`, `288` slots, `139` valid.
  - `24H 2026-12-09` (Kemarin): `201 ms`, `288` slots, **`0` valid** (zero contamination from today).
  - `7D`: `173 ms`, **`168` slots**, **7 unique dates (`2026-12-04..2026-12-10`)**, `13` valid hours, **`0` zero-value glitches**.
  - `30D`: `140 ms`, **`90` slots**, **30 unique dates (`2026-11-11..2026-12-10`)**, `2` valid 8h blocks with measured `min`/`max` (`26.17–27.60°C`).
  - MicroSD `/api/v1/storage/test`: **5/5 PASS**, **0 `0x107`**.

### 3. Next Action
- Refresh the Greenhouse **Lingkungan** tab in the browser and verify `Kemarin` (clean `–` / no live bleed), `7 Days` (full 7-day calendar grid `04/12..10/12`, no `0°C` drop), and `30 Days` (full 30-day calendar grid `11/11..10/12`). Connect physical `PCF8574 (0x20)` and `GY-SHT31 (0x45)` for dual-GH bench switching verification.
