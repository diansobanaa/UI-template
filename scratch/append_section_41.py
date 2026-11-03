section_41_text = """

# 41. Historical Telemetry Recovery Engine, WebSocket Reconnect Backfill, and 24-Hour Chart Continuity

## 41.1 Architectural Principle: ESP32 Autonomous Runtime Authority
1. **Autonomous Firmware Execution**:
   - The ESP32 microcontroller operates as the autonomous physical authority. Sampling of all greenhouse sensors (DHT22 air temperature & humidity, DS18B20 water temperature, BH1750 ambient light lux, hydrostatic tank level, FS400A pulse flow meter) occurs at fixed runtime intervals inside `telemetry_mgr.c` regardless of whether any Web UI client, PC, or WebSocket subscriber is connected.
   - Sensor samples are aggregated into 288 5-minute RAM buckets (`s_daily_history` in `telemetry_store.c`) spanning midnight (00:00:00) to 23:55:00 of the current day.
   - Buckets are persisted to MicroSD storage (`/sdcard/tlm_%08d.dat`) every 60 seconds and restored into RAM automatically upon boot via `telemetry_store_load_recent_history()`.
2. **Zero Dependency on Web UI or Python Backend**:
   - The Web UI is strictly a monitoring and supervisory surface. Its lifecycle (closing browser tabs, PC entering sleep mode, network disconnections) does NOT inhibit or throttle ESP32 data logging.
   - Telemetry recovery operates directly between the React Web UI and ESP32 REST/WebSocket endpoints (`/api/v1/telemetry/history?range=24H`), without introducing any external dependency on the optional Python backend.

## 41.2 Root Cause Analysis: Reconnect Telemetry Gap vs Power Interruption
During forensic hardware and network audit:
1. **Physical Power Interruption (Overnight PC Sleep)**:
   - When the host PC went to sleep overnight, the USB port powering the development board lost VBUS power.
   - At `2026-10-30T01:29:31Z` (08:29:31 WIB), when the PC was powered on, the ESP32 booted with reset reason `POWER_FAILURE: Brownout/power interruption`.
   - The gap between 01:50 and 08:25 was a genuine physical outage (zero sensor samples were recorded because the device was unpowered).
2. **Web UI Reconnect Deficiency (Fixed in SP-070)**:
   - Previously, when the browser tab reopened or the WebSocket reconnected, `telemetry-stream.ts` only requested `/api/v1/telemetry/current`.
   - The Web UI did not fetch `/api/v1/telemetry/history?range=24H` on reconnect. Consequently, if the ESP32 *had* been continuously running, the UI would fail to fetch historical buckets recorded during the disconnection window until an explicit hard page refresh.
   - Furthermore, `src/app/greenhouse/[ghId]/page.tsx` contained an early return (`if (cachedCurrent && cachedHistory) return;`) that permanently blocked revalidation of historical telemetry if cache entries existed from session storage.

## 41.3 Automatic Historical Backfill Engine (`TelemetryStreamManager`)
In `src/lib/api/telemetry-stream.ts`:
1. **Active Context Tracking**:
   - `telemetryStreamManager.setActiveContext(complexId, ghId, range)` dynamically tracks the active complex, greenhouse, and time range.
2. **Automatic Backfill on Socket Connect & Reconnect**:
   - `ws.onopen` handler now immediately calls `triggerHistoricalBackfill(activeComplexId, activeGhId, activeRange)`.
   - Fetches `/api/v1/telemetry/history?range=24H&force=true` with an automatic retry queue (2 attempts with exponential backoff on transient network failures).
   - Upon successful response, notifies all registered `BackfillListener` callbacks with `(status: "success", history: TelemetryHistoryResponse)`.
3. **Stream Merging without Race Conditions**:
   - Backfilled historical buckets are loaded into `telemetryService.historyCache`.
   - High-frequency 1s WebSocket stream ticks update the current active bucket slot in memory (`currentSlot = Math.floor(minuteOfDay / 5)`), updating the live dot and latest metrics without overwriting or resetting past historical buckets.

## 41.4 Tab Visibility Synchronization & Stale-While-Revalidate
1. **Visibility Change Listener**:
   - In both `src/app/page.tsx` and `src/app/greenhouse/[ghId]/page.tsx`, an event listener for `document.visibilityState === "visible"` triggers `telemetryStreamManager.triggerHistoricalBackfill(complex.id, gh.id, range, true)`.
   - When a grower switches tabs or wakes a mobile device from background sleep, missing buckets recorded during the background period are backfilled instantly.
2. **60-Second Periodic Refresh**:
   - A dedicated 60-second periodic background timer synchronizes completed 5-minute buckets from ESP32 into the 288-slot chart array.
3. **Removal of Cache Freeze**:
   - The blocking check `if (cachedCurrent && cachedHistory) return;` was replaced with Stale-While-Revalidate: cached history is displayed immediately to prevent layout shift, and background revalidation refreshes new buckets seamlessly.

## 41.5 Strict Gap Preservation & Anti-Interpolation Invariants
1. **Authentic Missing Data Representation**:
   - Under no circumstances does the frontend perform synthetic linear interpolation across unrecorded time intervals.
   - If the ESP32 was unpowered or a sensor was physically disconnected, the corresponding 5-minute slots retain `avg: null, count: 0`.
   - SVG charting paths cleanly break across null slots, rendering missing data gaps accurately to the operator.
2. **Deterministic Time Alignment**:
   - X-axis timestamps are derived directly from the slot index: $\text{minuteOfDay} = \text{slot} \times 5$.
   - Time alignment is strictly identical across ESP32 firmware, REST payloads, and browser presentation.

## 41.6 Multi-Metric Historical Extraction
In `src/lib/services.ts` and `src/lib/telemetry-presentation.ts`:
1. Snapshot items from `history.items` are mapped into `history.samples` so all metrics (ambient light BH1750, water tank level, and fertigation metrics) enjoy identical 24H historical recovery alongside temperature and humidity.
2. Deduplication logic ensures timestamps from multiple snapshots or overlapping backfill responses are uniquely merged.

## 41.7 Realtime Status Badges & Backfill Visual Indicators
1. **`RealtimeState` Enumeration**:
   - Expanded in `src/lib/realtime.ts` to include `"backfilling"` and `"reconnecting"`.
2. **`LiveStatus` Badge**:
   - `"backfilling"`: Pulsing cyan badge with spinning sync icon and label `"Sinkronisasi histori telemetry ESP32 sedang berlangsung..."`.
   - `"reconnecting"`: Amber warning badge with reconnect indicator.
   - `"live"`: Steady emerald badge with live pulsing beacon.
3. **Chart Sync Badge**:
   - `<AreaChart>` and `<EnvironmentalMatrixGrid>` accept `isBackfilling?: boolean`, rendering an unobtrusive cyan badge (`Syncing 24H history...`) in the top zoom toolbar while backfill is running.

## 41.8 Empirical Verification
Verified by automated test suite `scripts/test_historical_recovery_backfill.mjs`:
- Gate 1: 288-slot 5-minute bucket structure & slot math (PASS).
- Gate 2: Gap preservation without synthetic interpolation (PASS).
- Gate 3: Live stream snapshot merging into active slot (PASS).
- Gate 4: Zoom preset slot coverage: 1H (12), 3H (36), 6H (72), 12H (144), 24H (288) (PASS).
- Gate 5: Multi-metric extraction for light, tank level, and fertigation (PASS).
- Gate 6: Realtime status state transitions (PASS).
- Gate 7: Idempotent backfill and timestamp deduplication (PASS).
- Production build: `npm run build` compiled singlefile bundle `dist/index.html` (1,791.38 kB) with 0 errors.
"""

with open('docs/ESP32_UI_TELEMETRY_CRUD_ARCHITECTURE.md', 'r', encoding='utf-8') as f:
    existing = f.read()

if 'Historical Telemetry Recovery Engine' not in existing:
    with open('docs/ESP32_UI_TELEMETRY_CRUD_ARCHITECTURE.md', 'a', encoding='utf-8') as f:
        f.write(section_41_text)
    print("Appended Section 41 to docs/ESP32_UI_TELEMETRY_CRUD_ARCHITECTURE.md")
else:
    print("Section 41 already present.")

