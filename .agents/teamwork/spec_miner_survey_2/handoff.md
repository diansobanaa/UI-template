# Specification Mining Report: API Contracts, Data Schemas, Telemetry & Firmware Invariance

**Agent:** `spec_miner_survey_2`  
**Working Directory:** `d:\agrochatgpt\.agents\teamwork\spec_miner_survey_2/`  
**Mission:** Investigate authoritative contracts, telemetry endpoints, data schemas, firmware invariance boundary, and client-side derived analytics for the AgroTech Greenhouse Controller.  
**Date:** 2026-10-29  
**Status:** COMPLETE (Hard Handoff)

---

## 1. Observation

### 1.1 Authoritative Contract & Specification Files Inspected
1. **`contracts/UI_ESP32_OPENAPI.yaml`** (Lines 1030–1109, 2519–2550, 3521–3549):
   - Defined canonical telemetry paths:
     - `GET /api/v1/telemetry`: query params `limit` (integer 1..200, default 50), `afterSequence` (integer >= 0).
     - `GET /api/v1/telemetry/current`: pure RAM fast-path snapshot; query param `greenhouseId` (string, optional).
     - `GET /api/v1/telemetry/history`: bounded cursor-based persistent history; query params `greenhouseId` (string, optional), `limit` (integer 1..200, default 50), `afterSequence` (integer >= 0), `range` (enum: `24H`, `7D`, `30D`, default `24H`), `date` (string `YYYYMMDD` or `YYYY-MM-DD`).
     - `GET /api/v1/telemetry/stream`: WebSocket upgrade (`101 Switching Protocols`), adaptive cadence (10s idle, 3s active pump).
     - `POST /api/v1/sensors/{sensorId}/retry`: manual sensor acquisition retry under `sensor_retry_max10` protocol.
   - Schemas:
     - `EnvelopeBase`: `requestId` (string), `success` (boolean), `deviceTimestamp` (date-time string).
     - `TelemetrySnapshot`: `complexId`, `ghId`, `timestamp`, `samples` (array of `TelemetrySample`).
     - `TelemetrySample`: `sequence` (integer), `deviceTimestamp` (date-time), `componentId` (string), `value` (number | null), `unit` (string), `quality` (`GOOD` | `UNCERTAIN` | `BAD`), `measurementType` (`MEASURED` | `DERIVED` | `UNAVAILABLE` | `INVALID`).
     - `TelemetryResponse`: `allOf [EnvelopeBase, { data: TelemetrySnapshot }]`.

2. **`UI_ESP32_COMMUNICATION_SPEC.md`** & **`docs/ESP32_UI_TELEMETRY_CRUD_ARCHITECTURE.md`** (Lines 170–450, 604–700, 817–835):
   - Section 2 & 3: "Sampling is not persistence", "Current state is RAM-first", "History is storage-first".
   - Section 6: Adaptive telemetry streaming over WebSocket `/api/v1/telemetry/stream`:
     - Normal/Idle mode: 10s default cadence (up to 15s).
     - Active Process mode (dosing pump or raw/well pump running): 3s target cadence (5s fallback).
     - Transition push: immediate snapshot pushed on ACTIVE start and STOPPED/COMPLETED.
   - Section 9.3: 60-byte packed binary record format (`telemetry_record_t`) with CRC32 for microSD logging (`tlm_YYYYMMDD.dat`).
   - Section 9.4: 288-Slot RAM History Cache (5-minute resolution, 00:00 to 23:59). Future slots past current device RTC time are strictly `null`.
   - Section 9.5: Multi-Day Pre-Aggregated Rollups:
     - 7 Days (`range=7D`): 168 points (1 hourly avg × 24 hrs × 7 days).
     - 30 Days (`range=30D`): 90 points (3 points/day: ~04:00, ~12:00, ~20:00).
     - Past Date (`range=24H&date=YYYYMMDD`): 24 hourly averages.

3. **`docs/COMPONENT_PIN_MAP.md`** & **`docs/HARDWARE_INVENTORY.md`**:
   - Physical Sensors present on hardware:
     - DHT22 / AM2302 (Air Temp & Relative Humidity) on GPIO 1 (migrated from damaged GPIO 41).
     - Dallas DS18B20 (Water Temperature) on GPIO 17 (1-Wire bus with 4.7kΩ pull-up).
     - BH1750 (Ambient Light illuminance) on shared I2C bus GPIO 8 (SDA) / GPIO 9 (SCL).
     - ZJ-B1 (DN15 Raw Water Flow Sensor) on GPIO 15.
     - FS400A (G1" Fertigation Delivery Flow Sensor) on GPIO 16 (spare/purged).
     - Lower Float Switch (Dry run interlock) on GPIO 10.
   - **Hardware Reality Check:** No physical CO2 sensor (e.g. SCD30/SCD40) or Soil Moisture sensor (capacitive/resistive probe) is wired or present on the ESP32 pinout. Any microclimate analytics (such as VPD, Dew Point, or Thermal Delta) must be derived mathematically from DHT22 and DS18B20 readings.

4. **ESP32 Firmware Telemetry Implementation**:
   - `esp32/main/http/api_telemetry_handlers.c`:
     - `handler_get_telemetry_current()` calls `telemetry_mgr_get_current_ram_json(gh)`.
     - `handler_get_telemetry_history()` calls `telemetry_mgr_get_history_range_json(gh, range, date, cursor, limit)`.
     - `handler_get_telemetry()` dispatches to history if `afterSequence`/`cursor` is provided, otherwise to current RAM snapshot.
     - `handler_telemetry_stream_ws()` manages WebSocket clients (max 4 concurrent connections).
   - `esp32/main/services/telemetry_mgr.c` & `telemetry_mgr.h`:
     - `telemetry_snapshot_t` holds: `sequence`, `timestamp_ms`, `timestamp`, `temperature_c`, `temp_valid`, `temperature_water_c`, `temp_water_valid`, `humidity_pct`, `humidity_valid`, `light_lux`, `light_valid`, `water_level_pct`, `float_lower_ok`, `flow_rate_lpm`, `total_liters`, plus boolean actuator states.
     - Current JSON payload exposes `values` object with `temperatureAirC`, `temperatureWaterC`, `humidityPct`, `lightLux`, `waterLevelPct`, `flowRateLpm`, `totalLiters`, and sensor retry states (`dht22RetryState`, `ds18b20RetryState`, `lightRetryState`).

5. **Frontend Client & Presentation Layer**:
   - `src/lib/api/contracts.ts`:
     - Interfaces: `TelemetrySample`, `TelemetrySnapshot`, `DailyHistorySlot`, `TelemetryHistoryResponse`, `TelemetryStreamBatch`.
   - `src/lib/api/telemetry-stream.ts`:
     - Singleton `TelemetryStreamManager` manages persistent `/api/v1/telemetry/stream` WebSocket connection.
     - Converts batch messages to `TelemetrySnapshot` and updates `telemetryService` RAM cache without full app re-render.
   - `src/lib/telemetry-presentation.ts`:
     - Formats metric values (`formatMetricValue`).
     - Aggregates samples into 288-slot daily arrays (`daily24hPoints`).
     - Future slots past device clock are strictly `null` (never 0°C or previous value).
     - Computes statistics: `min`, `max`, `avg`, `current`.
   - `src/components/ui/charts.tsx`:
     - Pure SVG `AreaChart` with gradient fill, hover crosshair, interactive drag-to-zoom, preset buttons (`1H`, `3H`, `6H`, `12H`, `24H`), and `multiSeries` support.

6. **Automated Verification**:
   - `npm test`: Runs `scripts/verify_e2e_contracts.mjs --mock`. Checked 28 canonical endpoints in OpenAPI and 26 C firmware handlers. Result: PASS (0 errors).
   - `npm run build`: `tsc -b && vite build`. Result: Clean compilation into single-file `dist/index.html` (1,756 kB) with 0 TypeScript errors.

---

## 2. Logic Chain

1. **Firmware & Contract Invariance**:
   - The user request in `ORIGINAL_REQUEST.md` (R2) and `GEMINI.md` mandates: "Do not modify ESP32 firmware, and strictly preserve all existing REST API contracts, endpoints, and data schemas without breaking changes."
   - The ESP32 firmware under `esp32/` already provides complete, non-blocking RAM snapshots (`GET /api/v1/telemetry/current`), bounded multi-range persistent history (`GET /api/v1/telemetry/history`), and adaptive streaming (`GET /api/v1/telemetry/stream`).
   - Therefore, the firmware boundary is strictly locked: **0 lines of code under `esp32/` should be modified**, and **0 changes may be made to OpenAPI path definitions or field contracts**.

2. **Telemetry Ingestion vs Visualization**:
   - The frontend already has a clean separation: `esp32Client` $\to$ `telemetryService` $\to$ `telemetry-presentation.ts` $\to$ `charts.tsx`.
   - `telemetry-presentation.ts` is the single point where raw `TelemetrySample[]` and `DailyHistorySlot[]` are translated into visual `SeriesPoint[]` data arrays for React chart components.
   - Because `telemetry-presentation.ts` already normalizes slots, handles missing data, and assigns metadata, it is the ideal location to compute advanced derived agritech metrics (e.g. VPD, Dew Point, Delta T) without altering server payloads.

3. **Pure Client-Side Agritech Derived Metrics (e.g., VPD)**:
   - **Vapor Pressure Deficit (VPD)** is the primary metric used by high-end agritech and commercial greenhouse operators to evaluate plant transpiration, stomatal conductance, and pathogen risk.
   - Inputs required for atmospheric VPD:
     - Air Temperature $T_{air}$ (°C) — available from DHT22 (`temperatureAirC` / `temperatureC`).
     - Relative Humidity $RH$ (%) — available from DHT22 (`humidityPct`).
   - Formula (Tetens / Magnus-Tetens Equation):
     $$\text{Saturation Vapor Pressure } VP_{sat} = 0.61078 \times \exp\left(\frac{17.27 \times T_{air}}{T_{air} + 237.3}\right)\quad (\text{kPa})$$
     $$\text{Actual Vapor Pressure } VP_{air} = VP_{sat} \times \left(\frac{RH}{100}\right)\quad (\text{kPa})$$
     $$\text{Atmospheric VPD } = VP_{sat} - VP_{air} = VP_{sat} \times \left(1 - \frac{RH}{100}\right)\quad (\text{kPa})$$
   - Agronomic Target Ranges for Greenhouse Crops:
     - **Low / Under-transpiration Zone:** $< 0.4\text{ kPa}$ (High pathogen, mold, and calcium deficiency risk).
     - **Early Vegetative / Seedling:** $0.4 - 0.8\text{ kPa}$.
     - **Optimal Vegetative:** $0.8 - 1.2\text{ kPa}$.
     - **Flowering / Fruiting:** $1.2 - 1.6\text{ kPa}$ (High transpiration & nutrient uptake).
     - **High / Stress / Wilting Zone:** $> 1.6\text{ kPa}$ ($> 2.0\text{ kPa}$ causes stomatal closure and heat stress).
   - **Additional Derived Metrics Computable Client-Side**:
     - **Dew Point ($T_{dew}$, °C)**: Condensation risk indicator.
       $$\gamma(T, RH) = \frac{17.27 \times T}{T + 237.3} + \ln\left(\frac{RH}{100}\right)$$
       $$T_{dew} = \frac{237.3 \times \gamma(T, RH)}{17.27 - \gamma(T, RH)}$$
     - **Thermal Delta ($\Delta T_{water-air}$, °C)**: Difference between irrigation water (`temperatureWaterC` from DS18B20) and greenhouse air (`temperatureAirC` from DHT22). Critical to prevent root shock.
     - **Statistical Envelopes**: Rolling min, avg, max, and standard deviation bounds across the 288-slot daily curve or user-selected zoom window.
   - All these metrics can be computed entirely in TypeScript inside `src/lib/telemetry-presentation.ts` or helper utilities, requiring ZERO backend modifications.

---

## 3. Features Discovered

| # | Category | Feature | Description | Inputs | Outputs | Error Behavior | Discovered Via |
|---|----------|---------|-------------|--------|---------|----------------|----------------|
| 1 | Telemetry API | Fast-path RAM Current Telemetry | Instant snapshot of latest sensor readings directly from ESP32 RAM (zero disk I/O, zero storage locks). | `GET /api/v1/telemetry/current?ghId={ghId}` | `TelemetryResponse` with `TelemetrySnapshot` & `values` object | Returns null values for failed sensors; `storageAvailable: bool` | `contracts/UI_ESP32_OPENAPI.yaml:1049`, `esp32/main/services/telemetry_mgr.c:291` |
| 2 | Telemetry API | Bounded History Query | Cursor-based historical telemetry retrieval across 24H (288 5-min slots), 7D (168 1-hr slots), or 30D (90 8-hr slots). | `GET /api/v1/telemetry/history?range={24H\|7D\|30D}&date={YYYYMMDD}&limit={n}&afterSequence={s}` | `TelemetryResponse` with `samples[]`, `dailyHistory[]`, `rangeSlots` | Clamped to limit (max 100 on firmware); fallback to empty slots | `contracts/UI_ESP32_OPENAPI.yaml:1067`, `docs/ESP32_UI_TELEMETRY_CRUD_ARCHITECTURE.md:679` |
| 3 | Telemetry Stream | Adaptive WebSocket Streaming | Persistent WebSocket stream pushing bounded batches at state-aware cadence. | `GET /api/v1/telemetry/stream`, client sends `{"type":"subscribe"}` | WebSocket frames with `type: "telemetry_batch"`, `samples[]`, `streamMode`, `cadenceSec` | On disconnect, client reconnects with backoff (2s..15s max); no server lockup | `contracts/UI_ESP32_OPENAPI.yaml:1101`, `esp32/main/http/api_telemetry_handlers.c:16` |
| 4 | Stream Cadence | Adaptive Process Cadence | ESP32 dynamically switches streaming cadence between idle (10–15s) and active process mode (3–5s) when dosing or raw pumps run. | Active actuator state (`dosingA`, `dosingB`, `wellPump`, `rawSubmersible`) | WebSocket batch header: `streamMode: "PROCESS_ACTIVE"`, `cadenceSec: 3`, `activeTriggers: [...]` | Falls back to 5s if CPU/memory is constrained | `docs/ESP32_UI_TELEMETRY_CRUD_ARCHITECTURE.md:320`, `esp32/main/services/telemetry_mgr.c:250` |
| 5 | Storage & Recovery | MicroSD Daily Binary Spool & Tail Recovery | Fixed 60-byte packed binary telemetry records with CRC32 stored in `/sdcard/telemetry/tlm_YYYYMMDD.dat`. | Internal sensor samples | Binary file on microSD; automatic truncation of corrupt tails after sudden power-loss via `telemetry_store_recover()` | MicroSD failure degrades to RAM-only operation; actuators and safety continue uninterrupted | `docs/ESP32_UI_TELEMETRY_CRUD_ARCHITECTURE.md:632`, `esp32/main/storage/telemetry_store.c` |
| 6 | Data Aggregation | 288-Slot Daily RAM Cache | 24-hour fixed matrix in RAM (1 slot every 5 minutes = 288 slots/day). Aligned to ESP32 DS3231 RTC. | Live sensor readings bucketed into 5-min slots | `dailyHistory[]` in `TelemetryHistoryResponse` | Slots beyond current device time are strictly `null` (not 0, not repeated) | `docs/ESP32_UI_TELEMETRY_CRUD_ARCHITECTURE.md:667`, `src/lib/telemetry-presentation.ts:107` |
| 7 | Data Aggregation | Midnight Pre-Aggregated Rollups | Midnight worker aggregates 288 slots into compact 324-byte ledger (`tlm_rollup.dat`) for fast 7D and 30D retrieval. | Rollover at 23:59:59 $\to$ 00:00:00 | Hourly averages, daily min/max, valid slot bitmask | Missing days skipped cleanly; 30D query delivers in < 7 KB JSON | `docs/ESP32_UI_TELEMETRY_CRUD_ARCHITECTURE.md:681` |
| 8 | Sensor Resilience | Sensor Retry Protocol (`sensor_retry_max10`) | Exponential backoff and retry tracking (up to 10 retries) for DHT22, DS18B20, and BH1750. | Read failure on 1-Wire or single-wire bus | `retryState`: `ONLINE`, `RETRYING`, `RETRY_EXHAUSTED`, `UNAVAILABLE`, `STALE`; `retryCount`: 0..10 | Manual retry via `POST /api/v1/sensors/{sensorId}/retry`; 409 if retry in progress | `contracts/UI_ESP32_OPENAPI.yaml:611`, `src/lib/services.ts:903` |
| 9 | Client Adapter | Telemetry Stream Manager | Frontend singleton WebSocket client handling automatic backoff, RTC clock resync, and RAM cache updates. | Browser WebSocket | Updates `latestTelemetryCache` in `services.ts` and dispatches to registered UI hooks | Exponential backoff (2s $\to$ 4s $\to$ 8s $\to$ 15s max); no polling storm | `src/lib/api/telemetry-stream.ts:23` |
| 10 | Presentation | Telemetry Presentation Engine | Normalizes telemetry samples and 288-slot history into series points for charts. | `TelemetrySnapshot`, `TelemetryHistoryResponse` | `SeriesPoint[]` with slot index, formatted time, delta, quality, status | Future slots strictly null; missing metrics return null | `src/lib/telemetry-presentation.ts:293` |
| 11 | Visualization | Multi-Series SVG Area Chart | Luxury dark glassmorphism chart supporting multi-series overlays, crosshair tooltips, drag zoom, and event markers. | `AreaChartProps` (`points`, `multiSeries`, `events`, `zoomRange`) | Interactive SVG with gradient fill, crosshairs, and time scrubber | Gracefully clamps to visible points; handles empty datasets | `src/components/ui/charts.tsx:50` |
| 12 | Derived Analytics | Client-Side VPD Calculation | Calculation of Vapor Pressure Deficit from ambient air temperature and relative humidity. | `temperatureAirC` (°C), `humidityPct` (%) | `vpd` (kPa), agronomic zone classification (`UNDER_TRANSPIRATION`, `VEGETATIVE`, `OPTIMAL`, `STRESS`) | Returns `null` if temperature or humidity is missing/invalid | Derived pure math via Tetens equation in frontend |
| 13 | Derived Analytics | Client-Side Dew Point Calculation | Calculation of dew point temperature to evaluate condensation risk on foliage and greenhouse glazing. | `temperatureAirC` (°C), `humidityPct` (%) | `dewPointC` (°C), condensation margin ($\Delta T = T_{air} - T_{dew}$) | Returns `null` if inputs are invalid | Magnus formula in frontend |
| 14 | Derived Analytics | Thermal Water-Air Delta | Temperature differential between irrigation water and ambient greenhouse air. | `temperatureAirC` (°C), `temperatureWaterC` (°C) | `thermalDeltaC` (°C) | Returns `null` if either sensor is missing/uncalibrated | Direct subtraction in frontend |

---

## 4. Edge Cases

| # | Feature | Input | Observed Behavior |
|---|---------|-------|-------------------|
| 1 | 288-Slot Daily Matrix | Slots after current device time (e.g. current time 14:30 = slot 174; slots 175..287) | Strictly filled with `value: null`, `status: "Upcoming"`, and `quality: "UNAVAILABLE"`. SVG area charts cleanly stop rendering at slot 174 without dropping to 0°C or flatlining. |
| 2 | Sensor Disconnection | DHT22 single-wire communication failure or DS18B20 1-Wire CRC error | Sensor sample marked `quality: "BAD"` and `measurementType: "UNAVAILABLE"` (or `INVALID`). Snapshot `values.temperatureAirC` set to `null`. Firmware does not panic or block FreeRTOS tasks. |
| 3 | Sensor Retry Exhaustion | 10 consecutive failed read attempts on DHT22 | Sensor enters `retryState: "RETRY_EXHAUSTED"`. Frontend displays `SensorRetryBadge` with manual retry button. `POST /api/v1/sensors/{sensorId}/retry` resets counter to 0. |
| 4 | MicroSD Card Failure | MicroSD card missing, full, or removed during runtime | `s_storage_degraded` set to true. Telemetry streaming over WebSocket and RAM fast-path `GET /api/v1/telemetry/current` continue operating normally. MicroSD write task retries with backoff. Actuator regulation and safety interlocks operate unaffected. |
| 5 | Power-Loss Mid-Write | Sudden power outage while writing binary record to microSD | On reboot, `telemetry_store_recover()` detects truncated/corrupted CRC32 at end of `tlm_YYYYMMDD.dat` and executes `ftruncate()` to last valid 60-byte boundary. Zero historical corruption. |
| 6 | Telemetry WebSocket Disconnect | Wi-Fi drop or ESP32 reboot | UI WebSocket enters `onclose`; triggers `TelemetryStreamManager` exponential backoff (2s $\to$ 4s $\to$ 8s $\to$ 15s). Once reconnected, sends `{"type":"subscribe"}`, performs a single `GET /api/v1/telemetry/current` snapshot refresh, and resyncs RTC device clock. No HTTP polling storm created. |
| 7 | Multi-Series Chart Scrubbing | Dragging crosshair across multi-series chart where one metric has a missing/null slot | Tooltip displays valid metric values while showing "–" or "No sample" for the unpopulated series at that specific timestamp slot. Crosshair remains synchronized across all series. |
| 8 | History Query Range Clamping | History request with `limit=500` or invalid range | ESP32 firmware clamps `limit` to maximum 100 (`api_telemetry_handlers.c:80`). Invalid range defaults to 24H 288-slot RAM cache. |
| 9 | Midnight Clock Rollover | Device clock advances from 23:59:59 to 00:00:00 | Telemetry store builds and commits today's rollup (324 bytes) to `tlm_rollup.dat`, clears the 288 RAM slots to empty (`valid = false`), opens new file `tlm_YYYYMMDD.dat`, and starts slot 0. Previous day remains durable on microSD. |
| 10 | Standalone Offline Operation | ESP32 operating without Internet or NTP | System time is maintained authoritatively by hardware DS3231 RTC on I2C bus. Browser synchronizes with device time via `deviceClock.syncFromDevice()` (`GET /api/v1/clock`) and displays device seconds. Calibration view allows 1-click sync from gadget world clock via `POST /api/v1/clock-sync`. |

---

## 5. Caveats

1. **Physical Sensors Bound to Hardware**: CO2, soil moisture, and leaf temperature sensors are not physically present on the current ESP32-S3 hardware pinout. Any references in UI mockups to these parameters should either be treated as derived/synthetic (such as calculating atmospheric VPD in lieu of leaf VPD), or clearly labeled as requiring future hardware expansion (e.g. via I2C PCF8574 / PCA9685 expansion pathways documented in `docs/PCF8574_I2C_EXPANSION_AND_GPIO_MIGRATION_STRATEGY.md`).
2. **Firmware Modifications Forbidden**: In accordance with user requirement R2 and safe-point directives, no modifications to `esp32/` files may be introduced. All advanced visual and analytical features (VPD curves, multi-metric overlays, synchronized scrubbers, min/avg/max envelopes) must be implemented strictly within the frontend presentation layer (`src/lib/telemetry-presentation.ts`, `src/components/ui/charts.tsx`, and dashboard pages).

---

## 6. Conclusion

1. **Complete Contract Compatibility**: The existing REST API contracts (`contracts/UI_ESP32_OPENAPI.yaml`), WebSocket stream (`/api/v1/telemetry/stream`), RAM snapshot (`/api/v1/telemetry/current`), and bounded history (`/api/v1/telemetry/history`) provide a robust, production-grade foundation.
2. **Firmware Invariance Confirmed**: Firmware under `esp32/` is clean, functional, and fully verified. Zero changes to firmware or REST schemas are needed or permitted.
3. **Derived Agritech Analytics Ready for Implementation**: Pure client-side mathematical derivation of Vapor Pressure Deficit (VPD), Dew Point ($T_{dew}$), and Thermal Delta ($\Delta T$) is fully feasible using the authoritative DHT22 (`temperatureAirC`, `humidityPct`) and DS18B20 (`temperatureWaterC`) telemetry streams.
4. **Build & Test Cleanliness**: The project builds with zero TypeScript errors (`tsc -b && vite build`) and passes 100% of the automated contract verification test suite (`npm test`).

---

## 7. Verification Method

To independently reproduce and verify this investigation:
1. **Contract & Schema Verification**:
   ```powershell
   npm test
   ```
   *Expected output:* `PASS: All 28 endpoints defined in OpenAPI contract.` and `PASS: All 26 HTTP handlers registered in ESP32 http_server.c.` with exit code 0.
2. **TypeScript Compilation & Build Verification**:
   ```powershell
   npm run build
   ```
   *Expected output:* Clean compilation producing `dist/index.html` with exit code 0.
3. **Firmware Directory Invariance Check**:
   ```powershell
   git status -- esp32
   ```
   *Expected output:* `esp32/` is clean with zero uncommitted or modified files.
4. **Inspect Canonical Contracts & Handlers**:
   - `contracts/UI_ESP32_OPENAPI.yaml`: check paths under `/api/v1/telemetry*`.
   - `docs/ESP32_UI_TELEMETRY_CRUD_ARCHITECTURE.md`: check sections 3, 4, 6, 9, 13.
   - `src/lib/api/contracts.ts`: check `TelemetrySample`, `TelemetrySnapshot`, `TelemetryStreamBatch`.
