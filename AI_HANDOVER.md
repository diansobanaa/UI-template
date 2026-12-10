# AI HANDOVER - SP-085-ENVIRONMENTAL-24H-INTERACTIVE-SUITE (latest)

## Status
COMPLETE & BUILD/TEST VERIFIED (Frontend Build PASS `1,802.83 kB`, `npm test` E2E Contract PASS; ESP32 firmware untouched from verified `SP-083` on `COM3`).
**Safe Point**: `SP-085`

### 1. Summary of Changes (`SP-085`)
- **Unified Interactive Toolbar inside `Environmental 24H` (`src/app/greenhouse/[ghId]/page.tsx`, `src/lib/telemetry-presentation.ts`):**
  - **Quick Window Zoom (`3H / 6H / 12H / 24H`)** with dynamic X-axis timestamps across both `Matrix Grid` and `Single Focus`.
  - **Active-Only Filter (`Sensor Aktif Saja` vs `Semua Grafik`)** in `Matrix Grid` so standby/unconnected sensors don't clutter the grid.
  - **Synced Crosshair Readout Bar** at the top of `Matrix Grid` showing simultaneous readings across all visible sensors at the hovered timestamp, plus **Peak/Low timestamps (`↑ @HH:MM · ↓`)** and **1-click Expand to Single Focus** on every card.
  - **Unified Layer Toggles (`Target Band`, `Confidence`, `Events`)** now wired to both `Matrix Grid` and `Single Focus`.
  - **`vs Kemarin` (Compare Yesterday)** overlay in `Single Focus` fetching yesterday's 24H history from ESP32 MicroSD and plotting it as a dashed amber curve.
  - **Fixed Auto-Cycle Hijack:** Default `metricCarouselLocked = true` with an explicit **`Auto-Cycle`** kiosk toggle button.

### 2. Verification Evidence
- **Frontend Build (`npm run build`):** PASS (`dist/index.html` `1,802.83 kB`, 0 TypeScript errors).
- **Contract Test (`npm test`):** PASS (28 OpenAPI endpoints, 26 ESP32 handlers, mock REST E2E PASS).

### 3. Next Action
- Refresh the Greenhouse **Lingkungan → Environmental 24H** container in the browser and test `3H/6H/12H/24H`, `Sensor Aktif Saja`, `Target Band / Confidence / Events`, `vs Kemarin`, and synced hover crosshair.
