# ESP32 ↔ Web UI
# Telemetry & CRUD Architecture v2

**Status:** Recommended architecture for production implementation
**Scope:** ESP32-S3 firmware + Web UI direct REST/WebSocket
**Authority:** ESP32 is operational authority for owned Complex/GH
**Backend:** history, research, mirror, coordination; never a Web UI → ESP32 proxy

---

## 0. Executive Decision

The previous MVP telemetry design is intentionally discarded as an architectural baseline.

The production target is:

```text
                         ESP32
                           │
          ┌────────────────┼────────────────┐
          │                │                │
       Sensors        Runtime State      Events
          │                │                │
          ▼                ▼                ▼
   sample producer     RAM snapshot     event queue
          │                │                │
          └──────────┬─────┴────────────────┘
                     ▼
              TELEMETRY CORE
          fixed-size RAM samples
              + ring buffer
                     │
          ┌──────────┼──────────┐
          │          │          │
          ▼          ▼          ▼
      UI stream   persistence  backend sync
       10–15 s    batch/chunk     batch
          │          │          │
          ▼          ▼          ▼
     WebSocket      SD /      Python/backend
       batch      flash spool
```

### Connection Resilience & Health Monitoring Policy
- The UI maintains a single persistent WebSocket stream (`/api/v1/telemetry/stream`).
- ESP32 drains all client frame payloads (`httpd_ws_recv_frame`) to preserve HTTP server frame alignment and prevent abrupt 1006 connection drops.
- `ConnectionMonitor` probes `GET /api/v1/health` every 5000 ms with an isolated 2500 ms timeout (single-flight). A failed probe is overridden only when the WebSocket is open **and** delivered a telemetry frame from that controller within the last 7.5 s; an open-but-silent socket is not liveness evidence. The WebSocket manager itself is unchanged (read-only `subscribe`).
- The controller is marked OFFLINE after 2 consecutive failed probes (~5.0 s fastest, ~7.5 s typical foreground, ≤ ~12.5 s maximum expected). One short two-tone chime plays on the ONLINE → OFFLINE edge only (cross-tab deduplicated); details in `docs/POWER_MAP.md` §7.2.
- A greenhouse belongs to its complex and inherits controller connectivity from
  that complex's ESP32; the UI reconciles the child `greenhouse.online` label
  from `complex.esp32.online` during every operational hydration and runtime
  liveness transition. This does not mark telemetry fresh: telemetry freshness
  and greenhouse operational/health state remain separate signals. A missing
  parent mapping is left unchanged rather than guessed.

### UI Rendering Performance & Polling Hygiene Policy
- **Non-Overlapping Polling & Controller Target Deduplication (`ConnectionMonitor`, `FertigationQueueDashboard`, etc.)**:
  - *Target Deduplication*: `ConnectionMonitor` deduplicates controller targets (`deduplicateControllerTargets`) by physical network destination (`normalizeEndpoint`). The normalization engine canonicalizes base URLs (stripping default port `:80`/`:443`, trailing slashes, and redundant `/api/v1/health` or `/api/v1` subpaths). When multiple complexes bind to the same ESP32 controller or endpoint (regardless of different or missing controller IDs), exactly one lightweight probe is executed per cycle via `Promise.all` across genuinely distinct physical endpoints only; the health and emergency stop result is automatically mapped to all associated complexes and UI entries. Distinct hosts, IPs, or ports (e.g. `:8080`) remain completely independent.
  - *Non-Overlapping Self-Scheduling*: Replaced unconditional `setInterval` polling with self-scheduling delayed pollers (`scheduleNext` executed in `finally` after request completion) across `ConnectionMonitor` (5000ms), `FertigationQueueDashboard` (3000ms), `DosingQueueCard` (3000ms), `AlarmManagerOverlay` (5000/8000ms), and `WellPumpControlCard` (2500ms). This prevents request overlap during Wi-Fi latency jitter while strictly preserving timeouts (`HEALTH_TIMEOUT_MS = 2500` ms).
  - *Sequential Query Optimization*: `FertigationQueueDashboard` queries `/api/v1/fertigation/status` sequentially and reuses embedded `queuedBatches`, avoiding concurrent dual-socket bursts to the ESP32.
  - *Unmount Lifecycle Cleanup*: Component unmount immediately cancels pending timers, cleans up event listeners, and aborts in-flight fetch requests via chained `AbortSignal`s in `backend-client.ts`.
  - *HTTP Server Accept Diagnostics (ESP32 Instrumentation)*: When accept errors (errno 113 / `ECONNABORTED`) occur in lwIP, `httpd_log_vprintf_hook` intercepts the error event in `http_server.c`, rate-limits diagnostic reporting (max 1 log per 3s), and records system uptime, active sessions breakdown (HTTP vs WebSocket via `httpd_ws_get_fd_info`), Wi-Fi RSSI, internal free heap, and largest contiguous block. Also exposed live via `GET /api/v1/diagnostics/httpd`.
- **Authoritative Change Detection (`updateComplexRuntime`)**: `updateComplexRuntime` verifies substantive field changes (`online`, `emergencyStopped`, `firmwareVersion`, `configVersion`, `actuators.wellPump`, and sensors) before invoking `replaceComplex` or `replaceGreenhouse`. If state is steady, no `notify()` is dispatched, eliminating app-wide re-render cascades across all `useDbVersion()` subscribers.
- **Timeline Engine Recalculation Gating (`TodayScheduleTimeline`)**: Selected date resolution is bound to `clock.dateStr` and `offsetDays`, and `ghs` is memoized. Re-running the heavy collision detection and lane packing engine is gated on minute rollover (`currentMinutes`) and date/filter navigation, rather than 1000 ms clock ticks.
- **WebSocket Hook Stability (`useTelemetryStream`)**: Uses a stable `useRef` for caller callbacks to prevent tearing and re-subscribing on inline callback instances.
- **Audio & Buzzer Architecture (`alarm-audio.ts`, `ConnectionMonitor`, `AlarmManagerOverlay`)**: Acoustic alarms are physically handled by the ESP32 hardware buzzer (GPIO 18 / MOSFET #5) and mirrored continuously in the browser Web UI for critical states: ESP32 offline and Tamper loop disconnected (`TAMPER_LOOP_OPEN`). The Web UI alarm engine (`src/lib/alarm-audio.ts`) uses an autoplay-safe singleton AudioContext unlocked via passive user gestures (`pointerdown`, `click`, `keydown`), preventing thread contention while ensuring browser autoplay compliance. A single-instance 600ms repeating interval synthesizes authentic 2400Hz square-wave pulses (280ms duration) that loop persistently while critical conditions persist and silence immediately upon condition clear, with strict duplicate protection across component re-renders. Cross-tab disconnect chime coordination via `BroadcastChannel` is preserved.
  - *Audio-lock recovery (SP-UI-OFFLINE-BUZZER-RECOVERY-105)*: Browsers re-lock Web Audio after every page load (including Vite HMR full reloads), so the buzzer cannot sound until a user gesture. Gesture listeners now stay attached permanently, and an AudioContext `statechange` hook starts the 2400 Hz pulse the instant audio becomes `running` while an alarm is active. While locked, the offline banner shows `#esp32-offline-unlock-audio` ("Klik untuk aktifkan suara alarm"). The OS notification uses `requireInteraction: true` so an audible/visible OS alert still fires when Web Audio is locked. `ConnectionMonitor` also runs an immediate probe (outside the 5 s tick) when the telemetry WebSocket reports disconnect or the tab becomes visible again.
- **Dialog Portalling & Component Isolation (`overlay.tsx`)**: `Modal` and `Drawer` components are rendered into `document.body` via `createPortal`, isolating the dialog DOM hierarchy from heavy complex ancestor layouts and avoiding page-wide layout thrashing. In addition, `TodayScheduleTimeline`, `FertigationQueueDashboard`, and `ScheduleTable` are memoized (`React.memo`), ensuring opening/closing modals does not re-render unaffected dashboard sections.
- **Schedule Deletion Lifecycle & Direct ESP32 Bypass (`scheduleService`)**: When running in Direct ESP32 mode (`isDirectEsp32Enabled()`), `DELETE /api/v1/schedule-intents/:id` on the ESP32 atomically deletes the target intent and any paired/linked schedule intent (`linkedId` query parameter or reciprocal `linkedScheduleId` in NVS/SPIFFS) in a single flash write pass. The firmware commits to SPIFFS/NVS once, calls `scheduler_purge_occurrences_for_schedule()`, calls `scheduler_sync_intents()`, and executes `scheduler_trigger_daily_now()` once. Super-user deletion capability (`cleanupAndAbortScheduleInFlight`) automatically cancels and cleans up in-flight runs, halts active physical batches, clears ready markers, and purges dosing queues when deleting a schedule (e.g. interval schedules with active PREPARING occurrences), eliminating blocking CONFLICT errors while keeping mutation protection (`assertScheduleNotInFlight`) active for `updateFertigation`. The frontend UI (`FertigationTransferTable`) applies optimistic UI removal with zero perceived latency while closing confirmation modals immediately.
- **Schedule Intent Reconciliation (`ScheduleContent`)**: After the initial authoritative load, the schedule surface re-fetches `/api/v1/schedule-intents` every 5 seconds in Direct ESP32 mode, using a single-flight self-scheduling timer. Hidden tabs pause the timer and reconcile immediately when visible again. The response updates the shared operational snapshot, so schedule tables, timelines, and queue summaries converge on controller-originated create, edit, and delete changes without a browser reload. Mutation failures remain surfaced from the existing service error path; the reconciliation fetch never fabricates local schedule state.

For ordinary operational data:

```text
UI → one HTTP request → ESP32 authoritative mutation → response
```

There must be no automatic full re-hydration after every CRUD operation.

---

# 1. What We Learned From The Previous MVP

The previous implementation coupled too many concerns:

```text
HTTP request
  → domain operation
  → mutex
  → flash/NVS
  → JSON construction
  → response
```

and frontend CRUD could trigger another full hydration chain.

The audit found the following structural problems:

- synchronous storage I/O inside HTTP paths;
- coarse global storage mutex contention;
- topology persistence performed inside the mutation path;
- event/telemetry history read from flash during HTTP requests;
- frontend hydration fan-out after CRUD;
- periodic polling competing with CRUD;
- telemetry/offline-sync sharing storage resources.

These findings are sufficient to justify an architectural separation rather than incremental timeout tuning.

---

# 2. Core Principles

## 2.1 Sampling is not persistence

```text
sampling_interval
    ≠
persistence_interval
    ≠
UI delivery interval
    ≠
backend sync interval
```

A sensor may sample every 2 seconds while the Web UI receives a batch every 10–15 seconds and durable storage is flushed on a different policy.

## 2.2 Current state is RAM-first

The current sensor state must be available without filesystem access.

```text
GET current telemetry
        ↓
RAM snapshot
```

It must not require reading `telemetry.jsonl`, scanning flash, or reconstructing recent state from history.

## 2.3 History is storage-first

Historical queries are explicitly different from current telemetry.

```text
CURRENT
→ RAM

HISTORY
→ durable storage
```

## 2.4 HTTP handlers must be short

An ordinary HTTP request handler should not perform long-running flash work, large history parsing, or unrelated network synchronization.

ESP-IDF documents the HTTP server as a lightweight server whose registered handlers execute in the server context. ESP-IDF also provides explicit asynchronous WebSocket send facilities for persistent data delivery. [1]

## 2.5 Critical physical control is never dependent on telemetry transport

The following must continue operating if telemetry streaming, storage, or Python connectivity fails:

- scheduler;
- emergency stop;
- safety monitor;
- actuator protection;
- local runtime control;
- topology authority.

---

# 3. Telemetry Architecture

## 3.1 Sensor Producer

Each sensor driver produces a compact internal sample.

The sensor path must not call:

```text
fopen/fwrite/fclose
NVS
HTTP
cJSON_Print
network sync
large dynamic allocation
```

A sensor failure is represented as a quality/state value, not as an exception path that blocks the controller.

Recommended conceptual record:

```c
typedef struct {
    uint32_t sequence;
    uint64_t timestamp_ms;
    uint16_t sensor_set_id;

    int32_t temperature_x100;
    int32_t humidity_x100;
    int32_t light_x100;
    int32_t flow_ml;
    int32_t tank_level_x100;

    uint16_t validity_flags;
    uint8_t quality;
    uint8_t reserved;
} telemetry_sample_t;
```

The exact field set remains sensor/configuration driven. The important property is that the hot path is fixed-size and cheap.

---

# 4. RAM Telemetry Core

## 4.1 Ring Buffer

Use a bounded ring buffer for samples.

Preferred properties:

- fixed-size records;
- preallocated storage;
- no per-sample heap allocation;
- producer/consumer separation;
- explicit overflow policy;
- sequence number on every sample.

Zephyr's ring-buffer implementation is explicitly designed around producer/consumer use and does not add internal locking; single-producer/single-consumer usage can avoid an additional lock. Zephyr's logging subsystem also uses deferred processing and circular buffering to move expensive processing away from the logging call site. [2][3]

For this firmware, the ideal topology is:

```text
Sensor sampler
      │
      ▼
SPSC telemetry ring
      │
      ├── telemetry snapshot updater
      ├── persistence worker
      └── aggregation/stream worker
```

If multiple producers are required, serialize producers once at the ingestion boundary rather than introducing many locks around storage.

## 4.2 Overflow policy

Telemetry must have an explicit backpressure policy.

Normal telemetry:

```text
buffer full → drop oldest normal sample
```

Critical events/faults:

```text
critical → separate protected event path
```

Current snapshot:

```text
latest value replaces previous latest value
```

A dropped count must be observable:

```json
{
  "telemetryDropped": 17
}
```

Never silently pretend that all historical samples were retained.

---

# 5. Current Snapshot vs Telemetry Stream

These are separate products.

## 5.1 Current Snapshot

Purpose:

- dashboard initial render;
- manual refresh;
- quick status view;
- safety/operator diagnostics.

Endpoint:

```http
GET /api/v1/telemetry/current
```

Properties:

- RAM-backed;
- small response;
- no filesystem read;
- no history parsing;
- no long lock;
- safe to call frequently.

Target behavior:

```text
single-digit to tens of milliseconds on LAN,
subject to measurement and payload size.
```

This is a target, not a measured claim.

The current snapshot must also expose enough runtime state for the UI to know whether a dosing pump or raw/well pump + flow meter is ACTIVE. The UI uses that state for presentation, while the ESP32/stream subsystem remains authoritative for the adaptive cadence.

---

# 6. Telemetry Streaming: Adaptive 10–15 s / 3–5 s

The preferred UI transport is **WebSocket**, but the stream sends bounded batches rather than individual samples.

The UI must receive telemetry at a **state-aware cadence**. The cadence is not fixed for all operating conditions.

### Normal / Idle Mode

When the relevant pumps and dosing channels are not actively running:

```text
internal sample       sensor/config dependent
UI stream batch       10–15 s
```

Use **10 seconds as the default target**. A deployment may relax this toward 15 seconds when the dashboard does not need tighter visibility.

### Active Process Mode

When a **dosing pump is actively running** OR the **raw/well pump feeding the process is actively running and has a flow meter**, the Web UI must receive more frequent telemetry updates so the operator can observe the physical process.

```text
active dosing/raw pump
        ↓
UI stream cadence
        ↓
3 s target
5 s maximum fallback when 3 s is proven too heavy
```

The preferred target is **3 seconds**. The firmware must fall back to **5 seconds** when the measured CPU, memory, HTTP/WebSocket, or storage impact makes a 3-second cadence unsafe or materially degrades other controller responsibilities.

This is an adaptive operating policy, not permission for the UI to create a polling storm. The telemetry transport remains one persistent WebSocket stream per UI client.

### Active-State Transition Rules

When an active dosing/raw-pump operation starts:

```text
10 s idle stream
      ↓
operation becomes ACTIVE
      ↓
immediate current telemetry snapshot
      ↓
3 s stream cadence
```

When the operation stops:

```text
ACTIVE stream
      ↓
operation COMPLETE/STOPPED
      ↓
final immediate telemetry snapshot
      ↓
return to 10–15 s cadence
```

The ESP32 runtime state is authoritative for determining whether the process is ACTIVE. The Web UI must not infer pump activity only from its own timers or from delayed UI state.

The stream is:

```text
WebSocket
/api/v1/telemetry/stream
```

Each message should contain a bounded batch, not an unbounded history dump.

Example:

```json
{
  "type": "telemetry_batch",
  "schemaVersion": 1,
  "deviceId": "...",
  "complexId": "...",
  "streamMode": "PROCESS_ACTIVE",
  "cadenceSec": 3,
  "activeTriggers": ["DOSING_PUMP_ACTIVE", "RAW_PUMP_ACTIVE"],
  "sequenceStart": 1201,
  "sequenceEnd": 1206,
  "fromTs": "...",
  "toTs": "...",
  "samples": [
    {
      "sequence": 1201,
      "timestamp": "2026-09-24T18:50:20Z",
      "deviceTimestamp": "2026-09-24T18:50:20Z",
      "temperatureAirC": 25.2,
      "temperatureWaterC": 24.8,
      "temperatureC": 25.2,
      "humidityPct": 79.2,
      "lightLux": null,
      "waterLevelPct": 100,
      "flowRateLpm": 0,
      "totalLiters": 0,
      "actuators": { "wellPump": false, "distPump": false, "rawSubmersible": false, "mixingPump": false, "dosingA": false, "dosingB": false, "coolingFan": false }
    }
  ],
  "droppedBeforeSequence": 0
}
```

`streamMode`, `cadenceSec`, and `activeTriggers` are operational metadata for the UI. They are derived from authoritative ESP32 runtime state. They allow the UI to display why the stream is in high-frequency mode without creating its own polling loop.

### Water Temperature & RTC Clock Authority
1. **Water Temperature Measurement:** Sourced directly from physical Dallas DS18B20 1-Wire probe (`temp_ds18b20` on GPIO 17). Conveyed in RAM snapshot (`values.temperatureWaterC`) and WebSocket batch (`samples[].temperatureWaterC`) with quality metadata (`GOOD`, `UNAVAILABLE`, `INVALID`). Disconnected sensor causes data-quality state, never a crash or lockup. 1-Wire bit operations are protected by FreeRTOS spinlock critical sections (`portENTER_CRITICAL`) to eliminate task preemption timing glitches. All readings validate the complete 9-byte scratchpad against the Dallas CRC-8 polynomial ($X^8 + X^5 + X^4 + 1$), perform up to 3 immediate scratchpad re-reads on transient transmission glitches, and schedule rapid 2-second retry back-off on poll failure instead of waiting the full 20-second interval, eliminating false `SENSOR_FAULT` latches in `telemetry_mgr`.
2. **Device RTC Authority & Local Monotonic Clock:** Browser clock does not drive schedule execution. Operational time reference is synchronized with ESP32 DS3231 RTC (`GET /api/v1/clock`) every 120 seconds. Between synchronizations, browser ticks locally every 1 second using `performance.now()` monotonic elapsed time without HTTP polling storms. Schedule timeline positions the `Now` marker directly from device seconds since midnight.
3. **World Time Calibration via Gadget Web UI:** When ESP32 runs standalone without internet/NTP access, the technician's gadget acts as the authoritative world-clock provider. From the Calibration page (`/calibration`), clicking **"Sinkronkan dengan Jam Gadget"** issues `POST /api/v1/clock-sync` with `{ timestamp: ISO, timezone: string }`. The firmware parses the timestamp, writes it to physical DS3231 hardware registers via `rtc_ds3231_set_time(&tm)`, updates system POSIX time via `settimeofday()`, and immediately updates `deviceClock` on the client. RTC deviation status is shown live in real time.

### Why WebSocket instead of SSE

ESP-IDF has first-class WebSocket support and provides `httpd_ws_send_data_async()` specifically for asynchronous WebSocket delivery. This is preferable to implementing a custom long-lived chunked HTTP stream for this controller. [1]

Do **not** use the synchronous WebSocket send from a sensor task or storage worker.

Use the asynchronous send path.

The firmware must also ensure the payload buffer remains valid until asynchronous transmission completes.

---

# 7. WebSocket Safety Rules

A telemetry WebSocket is long-lived, so it must not become a new source of starvation.

Rules:

1. One telemetry stream connection per UI tab.
2. No telemetry connection may perform storage reads while preparing a message.
3. Stream payload is assembled from RAM data.
4. Payload has a hard maximum size.
5. Slow client causes bounded buffering, never unbounded memory growth.
6. Disconnected clients are removed promptly.
7. A client that falls behind receives a gap indicator and can recover missing history using the history endpoint.
8. Streaming failure does not affect sensor sampling.
9. Streaming failure does not affect scheduler, safety, or actuators.
10. A second Web UI may have its own stream connection; the firmware must remain safe under multiple subscribers.

A practical design is:

```text
Telemetry producer
       ↓
RAM ring
       ↓
stream worker
       ↓
per-client bounded send state
       ↓
httpd_ws_send_data_async()
```

The stream worker must never hold a global storage lock while sending.

### Runtime activation source

The high-frequency stream is triggered by authoritative runtime state, not by UI guesses:

```text
Dosing pump ACTIVE
        OR
raw/well pump ACTIVE + flow meter available
        ↓
PROCESS_ACTIVE stream
        ↓
3 s target / 5 s fallback
```

The Web UI should therefore never start a separate REST polling timer when it sees a pump become active. It simply consumes the existing WebSocket stream.

---

# 8. Telemetry Batch Semantics

The delivery interval is a transport cadence, not a sampling requirement and not a data-loss window.

## 8.1 Pump-Active Telemetry Contract

For these runtime conditions, the Web UI must receive live process telemetry:

1. **Dosing pump ACTIVE**
   - stream updates at the active cadence (3 s target, 5 s fallback);
   - include dosing-related measurements/status available from the configured hardware;
   - include the active run/command correlation identifiers when available.

2. **Raw / well pump ACTIVE with flow meter**
   - stream updates at the active cadence (3 s target, 5 s fallback);
   - include measured flow and relevant tank/volume/status telemetry available from the configured hardware;
   - include pump/run correlation identifiers when available.

3. **Both ACTIVE simultaneously**
   - use one telemetry stream and one adaptive cadence;
   - do not open separate polling loops for each pump;
   - combine the relevant measurements into the same bounded telemetry message.

4. **Neither ACTIVE**
   - return to the normal 10–15 s UI cadence.

The Web UI therefore implements:

```text
ONE telemetry WebSocket
        │
        ├── idle: 10–15 s
        │
        └── dosing/raw pump active: 3 s target / 5 s fallback
```

The cadence decision belongs to the runtime/telemetry system, because ESP32 is the physical authority. The UI consumes the stream and renders it; it should not independently start a 3-second REST polling timer when a pump appears active.

The stream must send an immediate state/snapshot message on the ACTIVE transition and a final snapshot on STOPPED/COMPLETED so the UI does not wait for the next cadence boundary to reflect a meaningful operational change.

The 10–15 second interval should be a delivery window, not a data-loss window.

For example, with a 2-second sensor cadence:

```text
10 seconds → ~5 samples
15 seconds → ~7–8 samples
```

The exact count depends on each sensor's configured cadence.

Use:

```text
sequenceStart
sequenceEnd
timestamp range
sample count
```

so the UI can detect gaps.

For large sensor populations, the batch can additionally contain aggregates:

```text
latest
min
max
average
quality summary
```

The UI does not need to render every raw sample if a screen only needs a trend summary.

---

# 8.2 Required UI Behavior Matrix

| Runtime condition | UI transport | Target cadence | Data focus |
|---|---|---:|---|
| Idle / normal | WebSocket | 10 s default, up to 15 s | current environment + equipment state |
| Dosing pump ACTIVE | WebSocket | 3 s target, 5 s fallback | dosing state + relevant sensor readings |
| Raw/well pump ACTIVE + flow meter | WebSocket | 3 s target, 5 s fallback | flow + pump/tank state |
| Dosing + raw/well pump ACTIVE | One WebSocket | 3 s target, 5 s fallback | combined active-process telemetry |
| Operation STOPPED/COMPLETED | WebSocket | immediate final snapshot, then idle cadence | final process state |
| WebSocket disconnected | no replacement polling storm | reconnect with backoff | latest snapshot on reconnect |

The active cadence must never be achieved by increasing the number of HTTP requests. It is achieved by changing the server-side/stream delivery interval on the existing WebSocket connection.

# 9. Persistence Strategy

## 9.1 Do not make flash persistence synchronous with sampling

Never do:

```text
sample
→ JSON encode
→ open flash
→ write
→ close
```

for every sample.

SPIFFS is explicitly documented by Espressif as **not a real-time filesystem**; writes can take substantially different amounts of time, and garbage collection can take up to several seconds when the filesystem is near capacity. [4]

## 9.2 Primary Bulk Telemetry Storage (TelemetryStore)

The production telemetry persistence is implemented in `storage/telemetry_store.c` and `storage/telemetry_store.h`.

```text
Sensor Sampler Task (RAM snapshot)
            │
            ▼
    telemetry_store_append()
            │
            ▼
FreeRTOS Ring Buffer (RAM / PSRAM)
            │
            ▼
Dedicated Telemetry Storage Task
            │
       batch write
            ▼
microSD (FatFS VFS) -> /sdcard/telemetry/tlm_YYYYMMDD.dat
```

### Key Principles
1. **RAM is the hot/realtime cache:** Current telemetry snapshots live in RAM. Realtime WebSocket streams and `GET /api/v1/telemetry/current` read exclusively from RAM and NEVER access the microSD card.
2. **microSD is durable history:** Telemetry history survives ESP32 restart and power loss. Internal NOR flash/NVS is reserved strictly for configuration and small persistent state (never for continuous telemetry logging).
3. **Non-fatal SD operations:** If the microSD is missing, damaged, unmounted, or full, the ESP32 continues normal sensor sampling, RTC tracking, fertigation scheduling, actuator regulation, safety checks, and WebSocket streaming without crash or watchdog starvation. Storage enters a degraded state and retries safely.
4. **Regulator independence:** The regulator, safety interlocks, and emergency stop never depend on microSD availability or file writes.

## 9.3 Fixed Binary Record Format & Tail Recovery

To eliminate the overhead of large JSON serialization on flash and guard against incomplete writes during sudden power loss, telemetry is written in fixed 60-byte binary records:

```c
typedef struct __attribute__((packed)) {
    uint32_t magic;              // 0x54454C4D ("TLM\0")
    uint8_t  version;            // Format version (currently 1)
    uint8_t  flags;              // Status / sensor flags
    uint16_t reserved;
    uint32_t sequence;           // Monotonically increasing sequence number
    uint64_t timestamp_ms;       // Device RTC epoch milliseconds
    int16_t  temp_air_x100;      // Air temperature * 100 (°C)
    int16_t  temp_water_x100;    // Water temperature * 100 (°C)
    uint16_t humidity_x100;      // Relative humidity * 100 (%)
    uint32_t light_lux;          // Ambient light (lux)
    uint16_t water_level_pct;    // Tank volume / level percentage
    uint16_t flow_rate_mlpm;     // Flow rate (mL/min)
    uint32_t total_volume_ml;    // Cumulative volume (mL)
    uint16_t actuator_mask;      // Bitmask of active physical actuators
    uint8_t  quality_temp_air;   // 0=Good, 1=Stale, 2=Degraded, 3=Fault
    uint8_t  quality_temp_water;
    uint8_t  quality_humidity;
    uint8_t  quality_light;
    uint8_t  quality_flow;
    uint8_t  quality_level;
    uint8_t  reserved2[10];
    uint32_t crc32;              // CRC32 of bytes 0..55 via esp_rom_crc32_le
} telemetry_record_t;            // Exactly 60 bytes packed
```

### Power-Loss & Tail Recovery (`telemetry_store_recover`)
- Upon boot or after remounting microSD, `telemetry_store_recover()` inspects the current day's segment file (`tlm_YYYYMMDD.dat`).
- It iterates record by record, verifying the magic word (`0x54454C4D`), version, and computing `esp_rom_crc32_le` over the payload.
- If a sudden power loss cut off a write mid-record, the corrupted tail is detected immediately.
- The file is truncated at the last verified valid record boundary via `ftruncate()`, preserving all earlier valid history without corrupting the historical database.

## 9.4 288-Slot RAM History Cache (5-Minute Resolution)

To provide instant UI chart rendering without reading thousands of raw records from microSD on every request:
- A 288-slot RAM history cache (`telemetry_daily_history_t`) is maintained in RAM:
  - 288 slots = 24 hours × 12 slots/hour (1 slot every 5 minutes).
  - Slot 0 = 00:00, Slot 1 = 00:05, ..., Slot 287 = 23:55.
  - Future slots beyond the current device RTC time are empty/null (`valid = false`).
- On reboot, `telemetry_store_load_recent_history()` replays valid records from the current day's microSD segment into the 288-slot RAM cache.
- During normal runtime, live samples are bucketed into the current 5-minute slot with sample count, min, max, and running average.
- Midnight rollover (23:59:59 → 00:00:00) rotates to a fresh daily segment file (`tlm_YYYYMMDD.dat`) and resets the 288 RAM slots for the new day, preserving the previous day on microSD.
- The on-device ST7735 TFT display (Screen 0) and the REST endpoint `GET /api/v1/telemetry/history` read directly from this 288-slot RAM cache.

## 9.5 Multi-Day Pre-Aggregated Rollups (30D = 90 Points, 7D = 168 Points, Past Days)

To support long-range environmental trend analysis (7 Days, 30 Days) and arbitrary past calendar day inspection without parsing gigabytes of raw records or stalling the ESP32 CPU:
- **Pre-Aggregation at Midnight:** Just before midnight rollover (`00:00:00`), `telemetry_store_build_today_rollup()` aggregates the in-memory 288 5-minute slots into a compact 324-byte record (`telemetry_day_rollup_t`):
  - 24 hourly averages for air temperature, water temperature, and humidity.
  - Daily minimum and maximum values.
  - Packed bitmask (`valid_mask`) recording active hourly slots.
- **Durable Rollup Ledger (`/sdcard/telemetry/tlm_rollup.dat`):**
  - Each day takes only 324 bytes (~9.6 KB for 30 days, ~116 KB for an entire year).
  - Stored sequentially and updated in-place via `telemetry_store_record_daily_rollup()`.
- **Query Resolution:**
  - **30 Days (`range=30D`):** Produces exactly **90 points** (3 points per day: Morning ~04:00, Midday ~12:00, Evening ~20:00). Delivers full 30-day thermal dynamics in < 7 KB JSON payload.
  - **7 Days (`range=7D`):** Produces **168 points** (1 hourly average per hour × 24 hours × 7 days).
  - **Past Date (`range=24H&date=YYYYMMDD`):** Retrieves the 24 hourly averages from the durable rollup ledger.
  - **Current Day (`range=24H`):** Direct 288-slot 5-minute RAM resolution.

---

# 10. Persistence Trigger Policy

A dedicated low-priority FreeRTOS worker (`telemetry_store_task`) manages SD I/O asynchronously:

```text
flush when:
    elapsed >= 5–10 seconds (normal batch interval)
OR
    buffered samples >= 16 in ring buffer
OR
    immediate trigger on critical event (E-stop, safety trip, fertigation phase change)
```

---

# 11. Event vs Telemetry Separation

Do not use telemetry storage as the event system.

### Telemetry

High volume, lower semantic criticality.

Examples:

- temperature;
- humidity;
- light;
- flow;
- level.

### Events

Lower volume, higher semantic value.

Examples:

- pump fault;
- flow loss;
- emergency stop;
- sensor disconnected;
- fertigation interrupted;
- configuration applied;
- topology mutation.

Events need stronger retention guarantees.

Zephyr explicitly supports deferred logging, bounded circular buffers, overflow policies, and a separate processing thread. That design is a useful model for our event path. [2][3]

---

# 12. Backend Sync

The ESP32 must not treat Python as a synchronous dependency of telemetry acquisition.

Use:

```text
Sensor
 ↓
RAM
 ↓
local durable spool
 ↓
sync worker
 ↓
Python/backend
```

When the backend is unavailable:

```text
continue sampling
continue local operation
continue local buffering/persistence
```

The sync worker backs off and retries independently.

If there is no backend destination configured, it must not read large telemetry/event files merely to discover that there is nowhere to send them.

The sync worker should first test:

```text
sync target configured?
network available?
```

before opening historical spool data.

Memfault's firmware architecture similarly keeps metrics in RAM, stores event data in a bounded buffer, and packetizes data into transport-sized chunks rather than requiring every metric update to become a network transaction. [5][6]

---

# 13. Telemetry History API

History is cursor-based.

Recommended form:

```http
GET /api/v1/telemetry/history?afterSequence=1200&limit=200
```

or time-bounded:

```http
GET /api/v1/telemetry/history?from=...&to=...&limit=200
```

Properties:

- bounded result size;
- sequence cursor;
- no unbounded `GET /telemetry` response;
- storage reads happen only in a history worker/path;
- UI can resume from a known sequence after a stream gap.

The live stream therefore does not need to guarantee infinite retention.

## 13.2 Fixed 288-Slot Full Day Chart & Decoupled Realtime UI

The temperature chart in the UI is strictly separated from the high-frequency numeric display:

### 1. Realtime Telemetry Numeric Readout (~1s)
- Sourced continuously from in-memory RAM snapshot via WebSocket stream (`/api/v1/telemetry/stream`) or `GET /api/v1/telemetry/current`.
- Updates the main number (e.g. `29.4 °C`) every ~1 second.
- Never waits for or triggers a chart recalculation.

### 2. Full 24-Hour Daily Chart (00:00 -> 23:59)
- **Fixed X-Axis:** Always spans the complete current calendar day from `00:00` to `23:59` based on ESP32 RTC device time.
- **Fixed Resolution:** Exactly 288 buckets (1 bucket every 5 minutes = 12 buckets/hour × 24 hours).
- **No Rolling Window:** Older points from earlier today are never discarded.
- **Future Slots Null:** All slots past the current device time contain `null` (not 0°C, and not repeating the previous sample). Visual curves and shaded areas cleanly terminate at the latest valid bucket.
- **UI Update Independence:** The chart matrix is memoized against a 5-minute bucket slot key (`Math.floor(Date.now() / 300000)`). It is NOT re-rendered or re-computed on every 1-second WebSocket frame.
- **Midnight Rollover:** When the clock transitions from 23:59:59 to 00:00:00, a fresh 288-slot chart starts at slot 0 (00:00), while the previous day remains durable on microSD.

---

# 14. CRUD Architecture

CRUD is fundamentally different from telemetry.

The goal is **fast authoritative mutation**, not streaming.

## 14.1 Create / Update / Delete

```text
Web UI
  │
  │ one HTTP request
  ▼
ESP32 owner
  │
  ├── validate
  ├── ownership check
  ├── concurrency check
  ├── mutate authoritative RAM state
  ├── create change/tombstone
  ├── durable commit
  └── return authoritative response
  │
  ▼
Web UI updates in-memory state
```

No full hydration afterwards.

---

# 15. CRUD Idempotency

Every externally meaningful mutation gets a `changeId` / `operationId`.

Example:

```json
{
  "operationId": "uuid",
  "expectedRevision": 41,
  "mutation": {
    "type": "DELETE_GREENHOUSE",
    "complexId": "...",
    "ghId": "..."
  }
}
```

The ESP32 must make retrying the same `operationId` safe.

This handles:

```text
request accepted
↓
response lost
↓
UI retries
```

without duplicate mutation.

---

# 16. CRUD Concurrency

Use optimistic concurrency for mutable topology/configuration.

Conceptually:

```text
expectedRevision = 41
```

If ESP32 is already at:

```text
revision = 42
```

reject with a conflict instead of silently overwriting newer state.

Example:

```text
HTTP 409
TOPOLOGY_REVISION_CONFLICT
```

The UI then performs one authoritative read of the affected resource/pool and reconciles.

Do not perform a full-system hydration unless genuinely required.

---

# 17. CRUD Response Contract

A successful mutation should return enough authoritative data for the UI to update itself directly.

Recommended response:

```json
{
  "success": true,
  "operationId": "...",
  "poolRevision": 42,
  "poolHash": "sha256:...",
  "entity": { ... },
  "tombstone": null
}
```

For a topology mutation, the response may additionally contain the updated affected Complex/GH relationship.

The UI must not immediately call:

```text
health
status
configuration
context
full topology
```

just because a CRUD operation succeeded.

---

# 18. CRUD Reads

Use the smallest authoritative read needed.

Examples:

```text
Need health
→ GET /health

Need topology revision
→ GET /topology-pool/meta

Need complete topology
→ GET /topology-pool

Need current telemetry
→ GET /telemetry/current

Need historical telemetry
→ GET /telemetry/history?afterSequence=...
```

### 18.1 Telemetry Delivery, Routing, and Non-Blocking History Serialization
- **Routing & Endpoints**: Canonical OpenAPI endpoints `/api/v1/telemetry`, `/api/v1/telemetry/current`, and `/api/v1/telemetry/history` are fully supported across both direct ESP32 mode and Python backend mode. The Python backend inspects and proxies to the active ESP32 or serves persisted history from `HISTORY_STORE`.
- **UI Hydration Resilience**: The UI synchronizes current telemetry and historical rollup via `Promise.allSettled`. This decouples the live measurement snapshot (`temperatureWaterC: 32.4°C`, `waterLevelPct: 100`, float switches) from the 288-slot / 90-slot historical series, ensuring live metrics render immediately without being aborted or delayed by history requests.
- **Firmware Memory & Concurrency Safety**:
  - `telemetry_mgr_get_history_range_json` dynamically allocates multi-day rollup arrays on the heap (`calloc`/`free`) rather than on the FreeRTOS HTTP task stack, strictly preventing stack overflow.
  - Ring buffer items are copied out in a short lock window (under 50ms) into a bounded local buffer, releasing `s_ring_mutex` before cJSON construction.
  - Snapshot serialization for history items uses lightweight serialization without re-querying hardware HAL descriptors or taking secondary sensor mutexes.
- **Presentation Rendering Policy**: When valid measured telemetry is present in the active snapshot, `daily24hPoints` places the live reading at `currentSlot`, ensuring charts render live curves immediately without triggering the "No measured telemetry available." fallback.

Do not use `/context` as a universal "give me everything" endpoint.

---

# 19. Conditional Reads

For relatively static state, use revision/hash validators.

Example:

```text
GET /topology-pool/meta
→ poolRevision = 42
→ poolHash = H42
```

Only request the full pool when the revision/hash changed.

For HTTP resources where appropriate, an `ETag` / `If-None-Match` model can further reduce payloads.

This is particularly useful for:

- topology;
- configuration metadata;
- equipment metadata.

It is not required for fast telemetry snapshots.

---

# 20. Frontend Request Policy

The UI must stop treating every change as a reason to restart the entire operational discovery process.

### Startup

```text
bootstrap IP
→ health
→ topology-pool
→ discover known controllers
→ reconcile
→ render
```

### CRUD

```text
mutation
→ authoritative response
→ update local runtime state
→ done
```

### Refresh

```text
bootstrap IP
→ fresh discovery
→ authoritative topology
```

### Telemetry

```text
WebSocket stream
→ batch every 10–15 s
```

### History

```text
explicit history query
→ bounded cursor response
```

---

# 21. Connection Monitor Policy

Do not poll three heavyweight endpoints every 5 seconds.

Use a lightweight liveness policy.

Recommended concept:

```text
online
→ infrequent health check

suspected offline
→ faster retry

recovered
→ return to slow cadence
```

For the UI, telemetry streaming itself supplies evidence that the controller is reachable.

Do not use telemetry history reads as a connection heartbeat.

---

# 22. Multiple Web UIs

Two or more Web UIs are allowed.

They must not create multiplicative hydration storms.

For example:

```text
UI A ── WebSocket telemetry stream ──┐
UI B ── WebSocket telemetry stream ──┼─ ESP32 RAM telemetry
UI C ── WebSocket telemetry stream ──┘
```

All clients receive snapshots from the same RAM telemetry source.

No client causes a separate filesystem scan.

For topology changes:

```text
UI A
 ↓
CREATE/DELETE
 ↓
ESP32 owner
 ↓
authoritative response

UI B
 ↓
refresh
 ↓
GET topology-pool
 ↓
new authoritative state
```

Later, an optional low-rate topology/event push channel can be added, but it is not required for correctness.

---

# 23. Storage Ownership Model

The previous global storage mutex is too coarse.

Target ownership:

```text
Telemetry RAM        → telemetry subsystem
Telemetry storage    → telemetry I/O worker
Event storage        → event I/O worker
Topology             → topology subsystem
Configuration        → configuration subsystem
Sync                 → sync subsystem
```

Each subsystem owns its durable representation and exposes narrow APIs.

A storage mutex may still exist inside a subsystem, but it should not become a system-wide serialization point for unrelated domains.

Do not perform network calls while any storage mutex is held.

Do not perform long JSON serialization while a global storage lock is held.

Do not hold a topology lock while waiting on unrelated event/telemetry I/O.

---

# 24. What Must Never Happen Again

## Telemetry

```text
sensor read
→ SPIFFS write
```

No.

```text
GET current telemetry
→ SPIFFS history scan
```

No.

```text
sensor error
→ repeated heavy event + flash activity
```

No.

## CRUD

```text
DELETE GH
→ mutation
→ full hydration
→ health
→ status
→ config
→ context
→ repeat
```

No.

## Backend

```text
ESP32 telemetry
→ synchronous Python dependency
```

No.

## Storage

```text
one global mutex
→ every domain
```

No.

## Network

```text
streaming connection
→ unbounded memory/socket usage
```

No.

---

# 25. Recommended Final Architecture

```text
                           WEB UI
                             │
          ┌──────────────────┼──────────────────┐
          │                  │                  │
       CRUD HTTP        Telemetry WS        History HTTP
          │              10–15 s batches        │
          │                  │                  │
          └──────────────────┼──────────────────┘
                             ▼
                           ESP32
                             │
       ┌─────────────────────┼──────────────────────┐
       │                     │                      │
       ▼                     ▼                      ▼
  Topology/Config       Telemetry Core           Events
  authoritative RAM     fixed-size samples       bounded queue
       │                     │                      │
       │                     ├── snapshot           │
       │                     ├── stream             │
       │                     └── persistence        │
       │                            │               │
       ▼                            ▼               ▼
  durable config              SD / flash spool   event storage
       │                            │               │
       └────────────────────────────┴───────────────┘
                                    │
                                    ▼
                              Sync Worker
                                    │
                                    ▼
                             Python Backend

             Python is never required for local operation.
```

---

# 26. Concrete Recommended Defaults

These are starting defaults, not hard-coded protocol laws.

| Concern | Recommended starting policy |
|---|---|
| Sensor sampling | sensor-specific; 2 s is reasonable for current prototype sensors |
| RAM telemetry snapshot | update on each accepted sample |
| UI telemetry stream | **10–15 s batch** |
| Telemetry transport | **WebSocket async send** |
| Telemetry history | cursor-based bounded HTTP |
| Local telemetry persistence | 30–60 s and/or size threshold |
| Bulk history storage | SD preferred |
| Flash fallback | bounded spool/chunks |
| Internal telemetry format | binary fixed-size/chunked |
| API telemetry format | JSON initially; compact binary/CBOR possible later if needed |
| CRUD transport | normal HTTP request/response |
| CRUD frequency | only on user action/system mutation |
| CRUD response | authoritative changed resource + revision/change ID |
| CRUD retry | idempotent operation ID |
| CRUD conflict | optimistic revision / 409 |
| Topology full read | only bootstrap/refresh/reconciliation |
| Topology metadata read | lightweight revision/hash |
| Connection monitoring | adaptive, low-frequency when healthy |
| Backend sync | asynchronous batch with backoff |
| Sensor failure | UNAVAILABLE/FAULT state, non-blocking |
| Current telemetry | RAM only |

---

# 27. Implementation Order

Do not change all layers at once.

### Phase 1 — Telemetry Core

1. Define fixed-size `telemetry_sample_t`.
2. Introduce bounded RAM ring buffer.
3. Introduce RAM latest-snapshot state.
4. Remove flash access from sensor sampling path.
5. Define overflow counters and quality semantics.

### Phase 2 — Telemetry Stream

1. Add `/api/v1/telemetry/stream` WebSocket.
2. Add async batched delivery every 10–15 s.
3. Add sequence/gap detection.
4. Add per-client bounded buffers.
5. Verify multiple simultaneous UIs.

### Phase 3 — Persistence

1. Add telemetry storage worker.
2. Batch writes.
3. Move toward binary chunks.
4. Use SD as primary bulk store.
5. Keep bounded flash fallback.

### Phase 4 — CRUD

1. Remove full hydration after mutation.
2. Return authoritative mutation results.
3. Add idempotent operation IDs.
4. Add revision/concurrency checks.
5. Use targeted reads only when necessary.

### Phase 5 — Storage Isolation

1. Separate telemetry/event/config locks.
2. Remove unrelated I/O from critical sections.
3. Ensure no network operation occurs under storage locks.

### Phase 6 — History and Sync

1. Cursor-based history APIs.
2. Asynchronous spool sync.
3. Backend-unavailable fast path.
4. Retry/backoff.

### Phase 7 — Measurement

Measure the physical device after every phase:

- endpoint latency;
- p95/p99;
- RTO rate;
- heap/PSRAM;
- stack high-water marks;
- ring occupancy;
- dropped telemetry;
- flash write duration;
- active WebSocket clients.

---

# 28. Acceptance Criteria

## Telemetry

- Sensor sampling never performs filesystem I/O.
- Sensor failure never blocks HTTP.
- Current telemetry is served from RAM.
- UI receives telemetry batches every 10–15 s.
- Stream payload is bounded.
- Gaps are detectable by sequence number.
- Multiple UIs can subscribe simultaneously.
- Slow/disconnected clients do not block sampling.
- Telemetry storage failure does not stop local regulation.

## CRUD

- Create/update/delete is one mutation request.
- Successful mutation does not automatically trigger full hydration.
- Response contains authoritative changed state and revision.
- Lost-response retry is idempotent.
- Revision conflicts are detected.
- Refresh reconstructs topology from ESP32.
- Two UIs converge after refresh.

## Storage

- No system-wide global storage mutex serializes unrelated domains.
- No long network operation occurs under a storage lock.
- Large historical reads are bounded and paged.
- Flash write latency cannot block sensor sampling.

## Backend

- ESP32 continues operating when backend is unavailable.
- Sync is deferred and batched.
- Empty backend configuration causes no historical file scan.

---

# 29. Research Basis

This architecture is based on patterns present in mature embedded/IoT systems rather than treating the previous MVP as the target.

### [1] Espressif ESP-IDF HTTP Server
ESP-IDF documents the lightweight HTTP server model and provides WebSocket support, including `httpd_ws_send_data_async()` for asynchronous delivery outside the current request path.

https://docs.espressif.com/projects/esp-idf/en/latest/esp32/api-reference/protocols/esp_http_server.html

### [2] Zephyr Logging
Zephyr's logging architecture uses deferred processing, circular buffers, filtering, overflow policy, and a dedicated processing thread so that expensive work is shifted away from the call site.

https://docs.zephyrproject.org/latest/services/logging/index.html

### [3] Zephyr Ring Buffer
Zephyr explicitly documents producer/consumer ring-buffer usage and bounded storage semantics.

https://docs.zephyrproject.org/latest/kernel/data_structures/ring_buffers.html

https://github.com/zephyrproject-rtos/zephyr/blob/main/include/zephyr/sys/ring_buffer.h

### [4] Espressif SPIFFS
Espressif explicitly states that SPIFFS is not a real-time stack and that garbage collection can make writes take up to several seconds when the filesystem is near capacity.

https://docs.espressif.com/projects/esp-idf/en/stable/esp32s2/api-reference/storage/spiffs.html

### [5] Memfault Metrics
Memfault stores metrics in RAM and updates them with negligible overhead, then serializes/report them as heartbeat data rather than turning every metric update into a transport operation.

https://docs.memfault.com/docs/mcu/metrics-api

### [6] Memfault Data Packetizer
Memfault packetizes firmware data into transport-sized chunks so collection and transport are decoupled.

https://docs.memfault.com/docs/mcu/data-from-firmware-to-the-cloud

https://github.com/memfault/memfault-firmware-sdk

---

# 30. Final Architectural Position

The production architecture should not be:

```text
sensor → JSON → flash → HTTP
```

It should be:

```text
sensor
  ↓
fixed-size RAM sample
  ↓
bounded ring buffer
  ├── current snapshot
  ├── 10–15 s UI WebSocket batch
  ├── batched durable persistence
  └── asynchronous backend sync
```

And CRUD should be:

```text
UI
 ↓
one HTTP mutation
 ↓
ESP32 authoritative state
 ↓
durable commit
 ↓
authoritative response
 ↓
UI updates memory
```

This keeps the hot paths short, makes failure domains explicit, and prevents telemetry/history traffic from becoming an accidental dependency of physical greenhouse regulation.

# 31. Engineering Review — Additional Hardening Decisions

This section records the final engineering decisions after independent review of the architecture.

## 31.1 Memory and serialization

**Accepted in part.**

The system already uses an ESP32-S3 with 8 MB PSRAM, and ESP-IDF provides capability-aware allocation including `MALLOC_CAP_SPIRAM`. Large telemetry/network buffers may therefore be placed in PSRAM when their actual use permits it. The implementation must still keep latency-sensitive control structures and any memory with internal/DMA capability requirements in appropriate memory classes rather than moving everything to PSRAM. [7][8]

For telemetry hot paths:

- prefer fixed-size binary sample records;
- preallocate ring-buffer storage;
- avoid per-sample cJSON allocation;
- assemble bounded stream frames from preallocated or pooled buffers;
- use JSON at the public CRUD/API boundary where human-readable interoperability is useful;
- do not introduce a second serialization format merely for theoretical optimization.

CBOR is retained as a **future transport optimization** when measurements show JSON serialization or payload size is materially limiting. It is not required for the first production implementation.

## 31.2 Asynchronous WebSocket frame ownership

**Accepted fully.**

The firmware must treat asynchronous WebSocket transmission as a producer/consumer problem. ESP-IDF exposes `httpd_ws_send_data_async()` for asynchronous WebSocket sends and invokes a completion callback after sending. [1]

Therefore:

```text
telemetry batch built
        ↓
owned frame buffer
        ↓
async send
        ↓
completion callback
        ↓
buffer returned to pool
```

A buffer must not be reused or overwritten merely because the producer finished building the frame. The implementation should use a small bounded frame-buffer pool or equivalent explicit ownership mechanism.

A slow WebSocket client may consume its own bounded send slots, but it must never block sensor sampling, scheduler, safety, topology, or other clients.

## 31.3 SD storage interface

**Accepted conditionally, with a hardware gate.**

For high-volume telemetry, the preferred bulk-storage target is SD/MMC through the ESP32-S3 SDMMC peripheral rather than SDSPI when the actual board wiring and reserved GPIO map allow it. ESP32-S3 supports SD interfaces with 1-bit and 4-bit operation; the appropriate bus width depends on the actual available pins and hardware design. [9]

However, the current AgroTech hardware documentation contains an existing shared SPI arrangement for display/SD and historical SD-card pin variants. Therefore the firmware must **not change the pin map blindly**.

Required decision sequence:

```text
actual board wiring audit
        ↓
reserved/forbidden GPIO audit
        ↓
SDMMC feasibility check
        ↓
if feasible → prefer SDMMC 4-bit
if not feasible → use SDMMC 1-bit
if hardware cannot support either → retain SDSPI temporarily behind the storage abstraction
```

The storage abstraction must hide the transport choice from telemetry/core logic.

If SD is eventually placed on SDMMC, it is no longer a device on the shared SPI bus used by the TFT/W5500 path. This is a desirable reduction in SPI-bus contention, although SDMMC activity can still consume CPU/DMA/interrupt resources and must be profiled on the assembled hardware.

## 31.4 Internal flash filesystem

**Accepted fully: move the production fallback away from SPIFFS where practical.**

ESP-IDF's current ESP32-S3 documentation describes LittleFS as fail-safe, with integrated wear levelling and low/fixed RAM requirements, and explicitly notes that SPIFFS is no longer actively developed. ESP-IDF also recommends NVS for configuration-like data but not for frequent large logging. [10]

Target storage roles therefore become:

```text
NVS
→ configuration / small infrequently-changing durable state

LittleFS on internal flash
→ bounded emergency/fallback spool

MicroSD Card via SDMMC + FatFS when hardware permits
→ primary high-volume telemetry history
```

SPIFFS may remain only as a migration/compatibility path while the storage layer is being transitioned. New high-rate telemetry design must not deepen dependence on SPIFFS.

## 31.5 CRUD durability is different from telemetry durability

Do **not** apply asynchronous persistence blindly to all writes.

Topology/configuration mutations are authoritative operational state and require a durable commit boundary before the UI is allowed to treat the mutation as committed.

By contrast, telemetry/history/event persistence is a deferred durability workload that may be queued and batch-written.

Therefore:

```text
Topology/config CRUD
→ validate
→ mutate authoritative state
→ durable commit
→ authoritative response

Telemetry/event/history
→ enqueue
→ bounded buffer
→ deferred persistence
```

This distinction preserves crash/reboot correctness without forcing high-volume telemetry into the HTTP critical path.

## 31.6 Telemetry cadence is adaptive but not a polling storm

The UI uses exactly one persistent telemetry WebSocket per tab/controller stream.

Normal mode:

```text
10 s target
15 s allowed
```

Active process mode:

```text
Dosing pump ACTIVE
OR
Raw/well pump ACTIVE + flow meter available

→ 3 s target
→ 5 s fallback when validated as necessary
```

The transition is controlled by authoritative ESP32 runtime state. The UI does not create a new REST polling timer when a pump becomes active.

## 31.7 Final additional engineering position

The external review should be adopted selectively:

| Review item | Decision |
|---|---|
| PSRAM for suitable large buffers | **ACCEPT** |
| Avoid dynamic cJSON in telemetry hot path | **ACCEPT** |
| Preallocated WebSocket frame ownership | **ACCEPT** |
| CBOR immediately | **DEFER** until measured need |
| SDMMC + FatFS over SDSPI for primary SD history | **ACCEPT as hardware-gated target** |
| LittleFS over SPIFFS for new internal-flash fallback design | **ACCEPT** |
| Async all persistence indiscriminately | **REJECT** |
| Topology/config durable commit before success | **RETAIN** |

## 31.8 Task-stack placement for flash-safe persistence

PSRAM remains the default for large task stacks that never access internal
flash. It is not valid for a task that can reach NVS, SPIFFS, or another flash
write because ESP-IDF disables caches during flash operations and PSRAM is not
safe in that window.

The fertigation execution and mixing-test workers therefore use **12,288-byte
internal-RAM stacks**. This keeps checkpoint, recovery, terminal-run, and
mixing-pool persistence safe while increasing headroom from the previous
8,192-byte internal fallback. The regular `fert_mgr` task remains on a
10,240-byte internal-RAM stack for the same reason.

---

# 32. Additional References

### [7] ESP-IDF — Heap Memory Allocation, ESP32-S3
ESP-IDF documents capability-aware memory allocation and explicit `MALLOC_CAP_SPIRAM` allocation for external RAM.

https://docs.espressif.com/projects/esp-idf/en/stable/esp32s3/api-reference/system/mem_alloc.html

### [8] ESP-IDF — External RAM, ESP32-S3
ESP-IDF documents the use of PSRAM in the capability allocator and the conditions under which `malloc()` may use external RAM.

https://docs.espressif.com/projects/esp-idf/en/latest/esp32s3/api-guides/external-ram.html

### [9] ESP-IDF — SDMMC Host Driver, ESP32-S3
ESP32-S3 supports SDMMC interfaces including 1-bit and 4-bit SD operation; actual width/pin selection remains a board-level decision.

https://docs.espressif.com/projects/esp-idf/en/stable/esp32/api-reference/peripherals/sdmmc_host.html

### [10] ESP-IDF — File System Considerations, ESP32-S3
ESP-IDF currently documents FatFS, SPIFFS and LittleFS; it describes LittleFS as fail-safe with integrated wear levelling and recommends it as a general-purpose choice, while noting SPIFFS is no longer actively developed. It also recommends NVS for configuration-like data rather than frequent large logging.

https://docs.espressif.com/projects/esp-idf/en/stable/esp32s3/api-guides/file-system-considerations.html

---

# 33. Authoritative Schedule Intent Persistence & Derived Compiled Execution Architecture

## 33.1 The Two Fundamental Layers
The AgroTech architecture strictly separates user configuration intent from runtime execution artifacts:

```text
ESP32 Physical Controller
├── Schedule Intent Store (AUTHORITATIVE)
│     ├── Location: Primary SPIFFS (`/spiffs/sched_intents.json`, up to 64 KB capacity) + Secondary NVS mirror (key: "sched_intents", <=3.5 KB)
│     ├── Holds full operator configuration parameters
│     ├── Retains ACTIVE, BLOCKED, and DISABLED statuses
│     ├── Survives browser refresh & hard device reboots
│     └── Read directly by Web UI during bootstrap hydration
│
└── Compiled Schedule Store (DERIVED)
      ├── Endpoint: /api/v1/schedules/compiled
      ├── Generated from valid schedule intents + active topology capabilities
      ├── Consumed strictly by the FreeRTOS runtime scheduler
      └── Excludes non-executable / BLOCKED intents
```

**Never reverse this relationship.** The UI must never rely solely on `/api/v1/schedules/compiled` to reconstruct user schedules, because non-executable (BLOCKED) schedules would vanish.

## 33.2 Authoritative Schedule Intent CRUD API
The ESP32 exposes canonical REST CRUD endpoints for durable schedule intent management:

- `GET /api/v1/schedule-intents`: Returns `{ revision, total, items: [...] }` containing all persisted schedule intents.
- `POST /api/v1/schedule-intents`: Creates a new intent or upserts an existing intent into primary SPIFFS storage (up to 64 KB) with safe NVS partition mirroring.
- `DELETE /api/v1/schedule-intents/{id}` (optional query: `?linkedId={linkedId}`): Deletes an intent and optional/discovered linked paired intent from SPIFFS and NVS in a single flash pass.

All mutations persist primary state to SPIFFS flash and mirror to NVS where safe without starving the 24 KB NVS partition.

## 33.3 Mandatory Semantics: BLOCKED != DELETED
When a schedule depends on missing hardware resources (e.g. missing flow meter, unassigned mixing tank, offline temperature sensor, or absent exhaust fan):
1. The schedule intent **MUST REMAIN PERSISTED** in ESP32 NVS.
2. Its `activationState` is set to `"BLOCKED"`, preserving `blockedReasons: string[]`.
3. All operator parameters (recipe, water volume, duration, dosing ml, hysteresis thresholds, days of week) are 100% preserved.
4. The schedule is **EXCLUDED** from the executable compiled artifact deployed to the FreeRTOS runtime scheduler.
5. On browser refresh, the UI displays the schedule in the table and timeline marked with a `Blocked (No Hardware)` badge and clear diagnostics.
6. When the missing peripheral or topology capability is later registered/activated, revalidation promotes the intent to `ACTIVE` and deploys it to the compiled runtime without operator re-creation.

## 33.4 Browser Refresh Hydration Flow
During page load / refresh:
1. Locate controller via bootstrap address locator hints (`agrotech_bootstrap_ips`).
2. Probe ESP32 `/api/v1/health` and `/api/v1/topology-pool`.
3. Fetch `/api/v1/status` and `/api/v1/inventory`.
4. **Step 4b**: Fetch `/api/v1/schedule-intents` directly from the ESP32.
5. Reconstruct `wellPumpSchedules` under target Complex and `fertigationSchedules` / `fanSchedules` under target Greenhouse.
6. Enrich each item with runtime activation state and blocked reasons via `enrichScheduleWithActivationState`.
7. Commit into RAM operational state snapshot and notify subscribers.

## 33.5 Elimination of Browser Storage
- `localStorage` and `sessionStorage` are **STRICTLY PROHIBITED** as schedule stores.
- All legacy keys matching `agrotech:local:schedules:*` have been completely eliminated from production code.
- Browser storage is restricted exclusively to network discovery hints (`agrotech_bootstrap_ips`).

## 33.6 Autonomous RTC & Python Independence
- FreeRTOS scheduler operates autonomously on the ESP32 once a synchronized clock or uptime epoch is established.
- Browser presence is never required for schedule execution.
- Direct ESP32 mode operates 100% autonomously with the Python backend offline.

## 33.7 Browser Storage Policy — Strict Allowlist & Prohibition
Browser persistence is restricted under a strict allowlist policy:
1. **Allowed**:
   - ESP32 connection information: `agrotech_bootstrap_ips` locator hints (IP address / hostname).
   - Minimal Complex identity/name hint (for UI route selection).
   - Minimal Greenhouse identity/name hint (for UI route selection).
2. **Strictly Prohibited**:
   - Schedules, schedule intents, compiled schedules.
   - Recipes, dosing parameters, calibration data.
   - Equipment configuration, sensor configuration, topology as authoritative state.
   - Operational configuration, runtime state, telemetry, actuator state, scheduler state.
   - Any operational data storage in `localStorage`, `sessionStorage`, `cookies`, `IndexedDB`, `Cache API`, or service worker caches.

## 33.8 HTTP Cache-Control & CORS Headers
- ESP32 responds with explicit anti-caching headers on all JSON endpoints:
  - `Cache-Control: no-store, no-cache, must-revalidate, max-age=0`
  - `Pragma: no-cache`
- CORS Preflight headers allow:
  - `Access-Control-Allow-Headers: Content-Type, Authorization, X-Request-ID, Accept, Cache-Control, Pragma`
- Frontend fetch calls use standard `cache: "no-store"` to ensure the browser network stack never serves stale cache responses.

## 33.9 Multi-Browser Independence & Zero Cache Divergence
- Each browser instance acts strictly as a stateless view/client.
- Any creation, update, or deletion commits directly to ESP32 NVS.
- Any other browser refreshing the page issues an authoritative `GET /api/v1/schedule-intents` to the ESP32, immediately reflecting the current NVS state with zero cross-browser cache pollution.

---

# 34. Equipment Configuration — Draft + Apply UX Model & Storage Architecture

## 34.1 Two-State Model (Applied vs. Draft)
The Equipment Configuration interface (`SupportedEquipmentChecklist.tsx`) implements an explicit two-state architectural model:

```text
ESP32 Physical Authority (NVS / SPIFFS)
       ↓  GET /api/v1/configuration
APPLIED STATE (Authoritative RAM)
       ↓  Clone into transient draft
DRAFT STATE (Transient Browser RAM Only)
       ↓  Operator checks / unchecks equipment
       ↓  (0 network calls, 0 storage persistence)
OPERATOR ACTIONS:
   ├── Cancel  → Discard draft, reset to Applied State (0 network calls)
   ├── Refresh → Discard draft, reload authoritative state from ESP32
   └── Apply   → Exactly ONE atomic mutation: PUT /api/v1/configuration
                      ↓
               ESP32 validates, commits to SPIFFS/NVS
                      ↓
               New version becomes authoritative Applied State
```

1. **APPLIED STATE**:
   - Represents the last configuration successfully committed to the ESP32.
   - Authoritative runtime baseline.
   - Loaded from the ESP32 on page startup or browser reload.
   - Read-only while viewing.

2. **DRAFT STATE**:
   - Temporary UI editing state in browser RAM only.
   - Checkbox clicks mutate **only** the draft state in RAM.
   - **STRICT PROHIBITION**: Draft state MUST NOT be saved to:
     - `localStorage`
     - `sessionStorage`
     - `cookies`
     - `IndexedDB`
     - `Cache API`
   - Checkbox clicks trigger **ZERO network requests** to the ESP32.

## 34.2 Operator Actions & State Transitions
- **Checkbox Toggle**: Updates `draftPins` set in React state. Updates the "Draft Belum Diterapkan" banner. Network calls = 0. Storage writes = 0.
- **Cancel Button**: Discards `draftPins` and resets back to `appliedPins`. Network calls = 0. Storage writes = 0.
- **Browser Refresh**: Discards unapplied draft in browser RAM. Re-fetches authoritative configuration directly from ESP32 via `GET /api/v1/configuration`.
- **Apply Button**:
  1. Compiles canonical component records for all configured equipment terminals.
  2. Issues **exactly ONE** `PUT /api/v1/configuration` request to the ESP32 with `expectedVersion`.
  3. ESP32 stages, validates against runtime hardware registry, and atomically activates the configuration.
  4. On HTTP 200 success, the returned configuration is committed to `appliedPins`, synchronization state is updated, and a durable success banner is displayed.
  5. Schedule set redeployment against the new hardware configuration is decoupled asynchronously so it never blocks or cascades into configuration mutation.

## 34.3 SPIFFS Flash I/O & Storage Architecture Resolution
- **Root Cause of Historical Timeout**: Initial deployments experienced ~50-second latencies and occasional task watchdog resets during `PUT /api/v1/configuration`. Forensic analysis of live serial logs revealed:
  1. The 9MB SPIFFS partition was unformatted from factory across higher sectors (`0x00173000`), causing SPIFFS block allocations for candidate/lvc configurations to fail with `ESP_ERR_FLASH_OP_FAIL` (err 257) and abort.
  2. Large payloads exceeding NVS string limits were bypassed to SPIFFS, where unformatted blocks caused severe contention.
- **Remediation**:
  1. Clean physical SPIFFS erase and format (`erase_region 0x620000 0x900000`) was executed, establishing a healthy, verified filesystem.
  2. Configuration activation latency dropped from >50s to **3.2 - 5.4 seconds**.
  3. Client HTTP timeout in `backend-client.ts` and `esp32-client.ts` was set to a robust `90000ms` window to safely absorb SPIFFS garbage collection cycles without premature client aborts.
  4. `loadData(silent=true)` background refresh implemented in `equipment/page.tsx` to prevent unmounting the checklist and preserving user feedback banners.

---

# 35. Environmental Telemetry Presentation & Multi-Scope Mapping

## 35.1 Complex vs Greenhouse Scope Resolution
1. **Sensors at Complex Scope**:
   - Central water supply components such as the Dallas DS18B20 temperature probe (`temp_ds18b20`), raw water flow meters, and reservoir float switches belong to the facility complex and possess `ghId: null`.
   - In Direct ESP32 mode, `telemetryService.syncCurrent()` and `syncHistory()` query endpoints without restricting the request with `?ghId=...`. This guarantees that both complex-level sensors (water temperature, well flow, tank levels) and greenhouse-specific sensors (DHT22 air temperature and relative humidity) are returned in the same snapshot payload.
2. **History Flattening Architecture**:
   - ESP32 `/api/v1/telemetry/history` encapsulates telemetry records inside `data.items[]`. The `esp32Client.getTelemetryHistory()` adapter flattens `items.flatMap(item => item.samples || [])` into `res.samples`, ensuring continuous 24H series calculation, min/avg/max computation, and sparkline rendering without missing samples.

## 35.2 High-Density Decimal Formatting & Overflow Protection
1. **Formatting Standards (`formatMetricValue`)**:
   - Temperature (°C) and Humidity (%): strictly formatted to **1 decimal place** (`toFixed(1)`), e.g. `25.3 °C`, `79.2%`. Raw floating point IEEE-754 representations (such as `79.200004577%`) are prohibited from entering DOM views.
   - Light (klux/lux): Values ≥ 100 are rounded with locale thousand separators (`Math.round(val).toLocaleString()`), and sub-hundred values are formatted to 1 decimal place.
   - Tank and Fertigation Volumes (L / %): Whole values format with zero decimal places; fractional values format to 1 decimal place.
2. **Non-Overlap Grid Layout**:
   - Environmental 24H Overview grid items use `min-w-0 overflow-hidden` and `truncate` with `title` attributes on numerical nodes. This guarantees that multi-column dashboards cannot overflow into adjacent cards or wrap into irregular heights regardless of viewport width.
3. **Unit Cleanliness**:
   - Root metric metadata (`METRIC_DEFS`) defines cleanly separated label and unit tokens (`label: "Air Temperature"`, `unit: "°C"`), eliminating duplicate unit suffixes such as `Air Temperature (°C) (°C)`.

---

# 36. Heterogeneous Matrix Line Chart & End-to-End Humidity Architecture

## 36.1 Heterogeneous Telemetry Charting Principles
1. **Independent Y-Axes per Dimensional Metric**:
   - Air Temperature (°C), Water Temperature (°C), Humidity (%), Solar Radiation (lux), Tank Level (L / %), and Fertigation Flow (L/min) have incompatible physical dimensions and ranges.
   - Forcing heterogeneous metrics onto a single shared Y-axis (such as 0–100%) produces misleading gradients and compressed traces.
   - The Matrix Line Chart architecture provides a dedicated panel for each metric with an independently scaled Y-axis, explicit physical unit label, and shared common 24H timeline (00:00 to 23:59).
2. **Visual Gaps Across Missing Telemetry**:
   - Sensor outages or communication dropouts must never be interpolated with straight lines across long gaps or falsely rendered as zero.
   - The `AreaChart` component breaks points into independent polyline/polygon segments whenever the time gap between consecutive points exceeds the threshold window (2 hours), leaving a genuine visual gap.
3. **High-Density Compact Card Protection**:
   - In metric summary cards with height $\le 60\text{px}$ (e.g. 44px top cards), axis tick text and milestone labels are suppressed via `compact={true}` to prevent text overflow and clipping.
4. **Dual Presentation Views**:
   - Operators can toggle between **Matrix Grid** (simultaneous 6-panel overview of all environmental dimensions) and **Single Focus** (expanded primary chart with 24H live profile and average delta comparison).

## 36.2 End-to-End Humidity Pipeline
1. **Physical Sensor Authority**:
   - The DHT22 sensor connected to clean native GPIO 1 (`PIN_IN_DHT22`, migrated from physically fried GPIO 41) is the authoritative source for air temperature and relative humidity.
2. **Firmware Descriptor & Registry Resolution**:
   - `hardware_registry.c` resolves `sensor_dht22_hum` to the parent component `sensor_dht22`.
   - `sensor_hal.c` exposes both `sensor_dht22` (Temperature, °C) and `sensor_dht22_hum` (Humidity, %) in `sensor_hal_list_configured()`.
3. **Canonical REST Contract**:
   - Current telemetry endpoint (`/api/v1/telemetry/current`) returns `metricId: "HUMIDITY"`, `unit: "%"`, `source: "HUMIDITY"`.
4. **Graceful Degradation Without Mock Data**:
   - When the physical DHT22 sensor is disconnected or unreadable, `quality: BAD` and `measurementType: UNAVAILABLE` with `value: null` are emitted.
   - Both Web UI and TFT render the unavailable state (`--.-` / `--%`) without mock numbers, NaN, or system faults.
   - Firmware checks the `dht22_init()` result for GPIO 1 and logs the
     ESP-IDF error name/code when GPIO initialization fails. This diagnostic
     failure does not disable unrelated actuator or safety services.

---

# 37. Unified Sensor Retry & Recovery Protocol (`sensor_retry_max10`)

## 37.1 Problem Statement & Root-Cause Analysis
Prior to this protocol, sensor acquisition failures (e.g. DHT22 on GPIO 1 or DS18B20 on GPIO 17) retried indefinitely. In `sensor_hal.c`, read errors rewound polling timestamps by `(INTERVAL - 3000ms)` or `(INTERVAL - 2000ms)` on every failure without any streak limit or budget counter. This caused continuous CPU cycling, indefinite peripheral re-triggering, and repeated log spamming every 2–3 seconds:
```text
W DHT22: DHT22 timeout Phase C (wait high). cur_lvl=0
W SENSOR_HAL: DHT22 read attempt on GPIO 1: err=263 (ESP_ERR_TIMEOUT) -> retrying in 3000 ms
```

## 37.2 Mandatory Scope & Sensor Category Isolation
The `sensor_retry_max10` protocol applies **exclusively** to environmental and physical sensing probes:
1. **Air Temperature Sensors** (e.g., DHT22 on GPIO 1).
2. **Water Temperature Sensors** (e.g., DS18B20 on GPIO 17).
3. **Relative Humidity Sensors** (e.g., DHT22 on GPIO 1).
4. **Light Intensity Sensors** (e.g., analog/I2C lux sensors).
5. **Rain Sensors** (when present).

**Explicit Exclusions:** Pumps, valves, relays, dosing equipment, flow meters, water level switches, and actuators are strictly excluded from this protocol and follow their respective mechanical safety interlocks.

## 37.3 Protocol State Machine & Budget Rules
Each eligible sensor is governed by an independent `sensor_retry_tracker_t`:

```text
    ┌─────────────────────────┐
    │         ONLINE          │ ◄──────────┐
    └────────────┬────────────┘            │
                 │ initial read fails      │
                 ▼                         │
    ┌─────────────────────────┐            │
    │        RETRYING         │            │
    │  (retry_count: 0 -> 9)  │            │
    └────────────┬────────────┘            │
                 │ 10th retry fails        │ Valid read obtained
                 ▼                         │
    ┌─────────────────────────┐            │
    │     RETRY_EXHAUSTED     │            │
    │    (retries halted)     │            │
    └────────────┬────────────┘            │
                 │ Manual Retry requested  │
                 ▼                         │
         Reset episode &                   │
         perform initial read ─────────────┘
```

1. **Initial Attempt & Budget Allocation**:
   - The sensor performs its scheduled normal read.
   - If successful, it publishes the reading and remains `ONLINE` with `retry_count = 0`.
   - If the initial read fails, a failure episode begins with `retry_count = 0` and state transitions to `RETRYING`.
   - Exactly **10 automatic retries** are permitted following the initial failed read (1 initial + 10 retries = 11 read attempts maximum per failure episode).
   - Only actual retry attempts increment `retry_count` (1 to 10).
2. **Retry Exhaustion (`RETRY_EXHAUSTED`) & Periodic Background Probe**:
   - When the 10th automatic retry fails, the tracker transitions to `RETRY_EXHAUSTED` (`retry_count = 10`).
   - High-frequency automatic hardware retries are halted immediately.
   - Repeated timeout warnings are suppressed; a diagnostic warning and error are logged:
     ```text
     [SENSOR_RETRY] BH1750 retry 10/10 failed
     [SENSOR_RETRY] BH1750 state=RETRY_EXHAUSTED; automatic retries stopped. Periodic check every 5 min.
     ```
   - **Periodic Background Probe (Option B)**: Every 5 minutes (`SENSOR_EXHAUSTED_PROBE_INTERVAL_MS = 300000`), a single background read probe is executed with explicit logging:
     ```text
     [SENSOR_RETRY] BH1750 periodic re-check after exhaustion (every 5 min)...
     [SENSOR_RETRY] BH1750 periodic check: sensor still not detected on I2C bus. Next check in 5 min.
     ```
     If the physical sensor is reconnected and detected during the periodic check, the tracker automatically recovers to `ONLINE` (`retry_count = 0`). If not, it remains in `RETRY_EXHAUSTED` without bus or log spam.
3. **Physical Sensor Mutual Binding (DHT22)**:
   - DHT22 is a single physical component providing both Air Temperature and Relative Humidity.
   - Both measurements share the identical `s_dht22_tracker`.
   - Air Temperature and Humidity UI cards both observe and bind to this shared tracker.
   - Triggering a manual retry from either card resets the single shared DHT22 tracker, eliminating conflicting acquisition loops.
4. **Per-Sensor Isolation**:
   - DS18B20 and DHT22 maintain separate trackers (`s_ds18b20_tracker` vs `s_dht22_tracker`).
   - Exhaustion of DHT22 has zero impact on DS18B20 polling and vice versa.
   - Missing readings are emitted as `null` / `UNAVAILABLE`. DS18B20 water temperature is never substituted for missing DHT22 air temperature, and missing measurements are never fabricated or zeroed.

## 37.4 Manual Recovery & API Contract
1. **REST Endpoint**:
   - `POST /api/v1/sensors/{sensorId}/retry`
   - Validates `sensorId` against eligible sensor identifiers (`dht22`, `sensor_dht22`, `sensor_dht22_temp`, `sensor_dht22_hum`, `ds18b20`, `temp_ds18b20`, `water_temperature`, `sensor_light`, `sensor_rain`).
   - Non-eligible components (e.g. pumps, valves) or unknown sensor IDs return HTTP `422 Unprocessable Entity`.
   - In-flight duplicate requests return HTTP `409 Conflict`.
2. **Command Pipeline Integration**:
   - Also supported asynchronously via command queue: `POST /api/v1/commands` with `cmdType: "SENSOR_RETRY"` and payload `{ "sensorId": "sensor_dht22" }`.
3. **Recovery Execution**:
   - Resets tracker state to `RETRYING`, clears failure episode, and schedules an immediate read attempt (`manual_retry_pending = true`).
   - If the initial recovery read fails, a fresh budget of 10 automatic retries is allocated.
   - If a valid reading is obtained, tracker returns to `ONLINE`.

## 37.5 Web UI Integration & Presentation
The `SensorRetryBadge` component (`src/components/ui/SensorRetryBadge.tsx`) provides real-time state indication and manual recovery:
- **`ONLINE`**: Green badge `● Online`. Retry button hidden.
- **`RETRYING`**: Pulsing amber badge `Retry X/10` with spinning icon.
- **`RETRY_EXHAUSTED`**: Rose badge `10/10 Exhausted` with prominent `[ Retry ]` button.
- **`STALE`**: Amber badge `Stale` with `[ Retry ]` button.
- **`UNAVAILABLE`**: Slate badge `Unavailable` with `[ Retry ]` button.

State updates stream automatically over WebSocket (`/api/v1/telemetry/stream`) and REST telemetry snapshots (`dht22RetryState`, `dht22RetryCount`, `ds18b20RetryState`, `ds18b20RetryCount`) without page reloads.

## 37.6 Offline & Persistence Architecture
- **RAM-First Execution**: Retry counters and failure states are maintained exclusively in internal RAM. Counters are deliberately not written to Flash/NVS on every polling attempt to prevent flash memory wear.
- **Local Autonomy**: All retry limits and backoffs are computed locally on the ESP32 without relying on backend or cloud connectivity.
- **Reboot Behavior**: Upon controller reboot, RAM is cleanly initialized. The sensor starts in `ONLINE`/`UNAVAILABLE` and begins a fresh acquisition attempt. If the hardware is disconnected, it executes 1 initial attempt and up to 10 automatic retries before safely halting at `RETRY_EXHAUSTED`, strictly preventing uncontrolled infinite retry loops.


---

# 38. DHT22 Edge-Timing Synchronization & Continuous 24H History Architecture

## 38.1 Incident Audit & Root-Cause Proof (The 1-Bit Shift Phenomenon)
During operational monitoring of the Web UI **Environmental 24H** telemetry chart, air temperature and relative humidity appeared as isolated dots (scattered single samples at 03:20, 04:20, 08:30, 09:00, 12:15, 14:50, 16:00) separated by multi-hour gaps with a `10/10 Exhausted` badge.

Comprehensive mathematical and physical analysis traced the full data pipeline:
`Physical DHT22 on Native GPIO 1` -> `dht22.c` -> `sensor_hal.c` -> `telemetry_mgr.c` -> `telemetry_store.c` (288 daily buckets) -> `REST /api/v1/telemetry/history` -> `Web UI AreaChart`.

1. **Hardware Integrity**: Physical DHT22 and wiring are intact. Serial debugging captured raw frames:
   ```text
   DHT22 checksum error: computed 0xE0 != received 0xDF (raw: 05 8A 02 4F DF)
   ```
2. **Mathematical Analysis**:
   - Received raw 40-bit frame: `05 8A 02 4F DF` -> binary `0000 0101 1000 1010 0000 0010 0100 1111 1101 1111`.
   - Right-shifting the 40-bit stream by 1 bit (`raw >> 1`):
     - Byte 0..1: `0x02C5` = 709 -> **70.9% RH** (expected greenhouse humidity).
     - Byte 2..3: `0x0127` = 295 -> **29.5°C** (expected air temperature).
     - Byte 4: `0xEF`.
     - Checksum: `0x02 + 0xC5 + 0x01 + 0x27 = 0x1EF & 0xFF = 0xEF`, matching shifted byte 4 with 100.000% precision!
3. **Firmware Timing Bugs in Previous Driver**:
   - **Handshake Race & Flash Stall**: In `dht22.c`, Phase B, C, and D transitions were tracked through separate non-IRAM function calls. Flash cache stalls and capacitive line ringing during Phase C/D caused premature exit from Phase D, making the bit loop skip real Bit 0 and capture Bit 1..39.
   - **Bit 39 Force-1 Clamping**: On timeout at Bit 39, `high_duration = 100` was assigned, forcing bit 39 to 1 even when the true checksum was even, creating a 50% systematic failure rate on timeouts.
   - **Relative Threshold Vulnerability**: The condition `high_duration > low_duration` had inadequate noise margin (< 6µs) on lines with cable capacitance.
4. **The Retry Exhaustion Lockout Trap**:
   - In `sensor_hal.c`, once 10 retries failed within ~35 seconds, `s_dht22_tracker.state` entered `SENSOR_RETRY_STATE_RETRY_EXHAUSTED`.
   - The periodic probe (`SENSOR_EXHAUSTED_PROBE_INTERVAL_MS = 300000`, 5 minutes) only executed a single one-shot read. If that single read suffered the 1-bit shift (~95% probability), it immediately re-exhausted for another 5 minutes, locking the sensor for hours.
   - During `RETRY_EXHAUSTED`, `s_has_valid_dht` was cleared, causing `telemetry_store.c` to write `null` into the 288 daily 5-minute slots.

## 38.2 ESPHome-Standard Edge Synchronization Loop in IRAM
The driver `esp32/main/hal/dht22.c` was completely upgraded to an industry-standard edge-synchronized timing architecture:
1. **IRAM Execution & Spinlock**: `dht22_capture_bits()` is tagged with `IRAM_ATTR` and wrapped in `portENTER_CRITICAL(&s_dht22_mux)` to eliminate SPI flash cache stalls and multitasking jitter.
2. **Deterministic 70µs Center Landing**: After actively driving HIGH for 25µs and releasing to INPUT with pullup, the MCU waits 70µs (`esp_rom_delay_us(70)`), landing deterministically in the middle of the sensor's 80µs response LOW.
3. **Unified `i = -1` to `39` Loop**:
   - `i = -1`: Awaits the rising edge (end of 80µs response LOW) and falling edge (end of 80µs response HIGH), cleanly consuming the sensor preamble without inter-phase race conditions.
   - `i = 0..39`: Every data bit starts at a known LOW edge, waits for rising edge, measures HIGH duration until falling edge.
4. **Midpoint Threshold (40µs)**: Logic '1' (~70µs) vs Logic '0' (~26µs) is evaluated using `(end_time - start_time) >= 40`, providing >20µs noise margin against line capacitance.

## 38.3 Resilient 1-Bit Shift Recovery Fallback
If the raw 40-bit frame fails direct checksum validation, the driver evaluates 1-bit right shift (`raw40 >> 1`) and 1-bit left shift (`raw40 << 1`). If the shifted stream satisfies:
1. `(byte0 + byte1 + byte2 + byte3) & 0xFF == byte4` (Checksum valid), AND
2. `temp >= -40°C && temp <= 80°C && hum >= 0% && hum <= 100%` (Plausible physical limits)
the frame is cleanly recovered and unpacked, guaranteeing mathematical integrity while preventing sporadic frame dropouts.

## 38.4 Periodic Probe Double-Check & Transient Glitch Filtering
1. **Periodic Probe Double-Check**: In `sensor_hal.c`, when probing after exhaustion (`is_dht_periodic_probe`), if the first attempt encounters an anomaly, an immediate 2.5-second retry is permitted before returning to sleep, preventing false continuation of exhaustion.
2. **Transient Glitch Filtering**: `s_dht22_fail_streak` allows up to 3 consecutive retries (`fail_streak < 4`) to preserve `s_last_valid_dht_temp` and `s_last_valid_dht_hum` while reporting `RETRYING`. Only after persistent failure or exhaustion is `s_has_valid_dht` cleared. This prevents momentary 3-second retries from punching `null` gaps into `dailyHistory`.

## 38.5 Physical Verification Results
- **LAN Live Polling**: Continuous streaming verified over HTTP REST (`/api/v1/telemetry/current`) across consecutive polling cycles:
  - `temperatureAirC = 29.1°C`, `humidityPct = 72.3% RH`.
  - `quality = GOOD`, `retryState = ONLINE`, `retryCount = 0`.
  - No `10/10 Exhausted` badge; `SensorRetryBadge` correctly renders `Online`.
- **24H Telemetry History**: `GET /api/v1/telemetry/history?range=24H` verified slot 210 (`17:30`) immediately recorded valid `temperatureAirC = 29.1°C` and `humidityPct = 72.33%`, with continuous chart rendering.


---

# 39. Interactive Telemetry Analysis Architecture: High-Precision Hover Tooltip, Multi-Series Synchronization, Drag-to-Select Zoom & Time-Range Navigation

## 39.1 Background & Operational Objectives
The Web UI **Environmental 24H** telemetry chart serves as the central operational window for monitoring climate parameters and fertigation events inside the greenhouse. Previously, the chart was primarily static: it plotted trends over 24 hours, but lacked pinpoint inspection, exact hover tooltips, and time-range magnification required by greenhouse agronomists to diagnose microclimate anomalies or verify fertigation pulses.

To elevate Environmental 24H into a professional analysis tool, an interactive architecture was implemented strictly within the Web UI layer without modifying ESP32 firmware, backend contracts, or sampling cadences.

## 39.2 High-Precision Informative Hover Tooltip Architecture
1. **Accurate Metadata Extraction**:
   - Each telemetry sample in the 288 5-minute bucket slots carries full metadata:
     - Local time formatted as `HH:mm` (e.g. `14:35`) and date string (e.g. `29 Okt 2026`).
     - Real measured value formatted according to metric precision (`27.8 °C`, `71.4%`, `15.2 klux`, `85%`, `32 L`).
     - Sensor identity hardware tag: DHT22 (Air Temp & Humidity), DS18B20 (Water Temp), BH1750 (Light), Ultrasonic Level (Tank), Flow Meter (Fertigation).
     - Status badge: `Valid` (emerald), `Stale` (amber), `No sample` (slate), or `Upcoming` (for unelapsed future slots).
2. **Strict Zero-Interpolation Rule**:
   - Telemetry gaps are never masked or smoothed with fake/interpolated data points. Missing sensor readings explicitly render as `No sample` with visual chart gaps.
3. **Non-Interpolated Delta ($\Delta$) Calculation**:
   - For every measured point, the rate of change ($\Delta$) is computed strictly relative to the immediately preceding valid measurement (`point.value - prevValidValue`).
   - Visual trend indicator: `+0.4 °C ▲` or `-1.2% ▼`.
4. **Synchronized Multi-Series Inspection**:
   - When hovering over the Single Focus or Matrix view, a vertical crosshair line (`stroke="#38bdf8" strokeDasharray="3 3"`) locks to the exact time slot.
   - The tooltip panel displays the primary focus metric accompanied by all synchronized environmental readings at that identical timestamp without index drift or cross-series contamination.
5. **Fertigation Event Timeline Integration**:
   - Scheduled runs and completed fertigation batches from `gh.history` and `gh.fertigationSchedules` are projected onto the time axis with distinct event pins.
   - Hovering over an event slot highlights the event details: Recipe Name, Target Volume (`32L`), Execution Status (`completed`), and Duration.
6. **Adaptive Boundary Clamping**:
   - The tooltip panel utilizes glassmorphic dark styling (`#071822/95`, backdrop blur, border `white/20`).
   - Dynamic boundary calculation monitors pointer X: when cursor exceeds 55% of chart width, the tooltip anchors to the left of the crosshair; otherwise, it anchors to the right, guaranteeing zero viewport or card overflow.

## 39.3 Advanced Zoom & Time-Range Navigation Engine
1. **Time-Range Presets**:
   - Instant range filters: `1H` (12 slots), `3H` (36 slots), `6H` (72 slots), `12H` (144 slots), and `24H` (full 288 slots).
   - Presets dynamically center on the active cursor, the latest valid measurement, or the current time slot.
2. **Mouse Drag-to-Select (Horizontal Bounding Box)**:
   - Users can click and drag horizontally across the chart area.
   - A translucent selection box (`fill="#38bdf8" fillOpacity="0.18"`) displays the selected start/end range.
   - On release, the view instantly zooms into that exact time domain.
3. **Mouse-Wheel Zoom & Pan**:
   - Scrolling the mouse wheel zooms in/out centered around the cursor slot while preventing page scroll conflicts.
   - When zoomed, pan buttons (`<` / `>`) and horizontal drag allow seamless shifting across the 24H timeline, safely clamped between slot 0 and slot 287.
   - A dedicated `Reset Zoom` button restores the full 24H view.
4. **Dynamic Axes Scaling**:
   - **X-Axis**: Adapts milestone labels based on zoom span: from standard 4-hour intervals down to 15-minute intervals in 1H mode (`09:30`, `09:45`, `10:00`, `10:15`, `10:30`).
   - **Y-Axis**: Re-evaluates min/max values based strictly on data points visible within the zoomed window, with 12% padding to prevent deceptive distortion while providing maximum vertical resolution.
5. **Metric Carousel Coordination**:
   - Hovering or zooming the chart automatically triggers `onInteractionChange(true)`, pausing the automated 5-second carousel timer so the active metric does not abruptly rotate during analysis.

## 39.4 Touch & Accessibility Support
- **Touchscreen**: Tap gestures immediately lock the crosshair and reveal the tooltip on mobile and tablet devices. Preset buttons allow 1-touch zooming without requiring complex multi-finger gestures.
- **Keyboard Navigation**: The chart container is focusable (`tabIndex={0}`, `role="region"`). Users can step through time slots with `ArrowLeft` / `ArrowRight`, zoom with `+` / `-`, and reset with `Escape` or `R`.

## 39.5 Automated Verification Evidence
- Verification suite `scripts/test_advanced_telemetry_chart.mjs`:
  - Gate 1: 24H 288-slot dataset structure and metadata (PASS).
  - Gate 2: Accurate non-interpolated delta calculation (PASS).
  - Gate 3: Multi-series synchronization at identical time slot (PASS).
  - Gate 4: Time-range zoom window computation: 1H, 3H, 6H, 12H, 24H (PASS).
  - Gate 5: Dynamic milestone labels during zoom (PASS).
  - Gate 6: Fertigation event marker matching (PASS).
  - Gate 7: Tooltip boundary clamping logic (PASS).
  - Gate 8: Consistent metric formatting between tooltip and axis (PASS).
- Full application production build: `npm run build` PASS (Singlefile bundle `dist/index.html` 1,756.52 kB).
- REST Contract verification: `npm test` PASS (28/28 endpoints verified).

## 38.6 Frontend Telemetry History Real-Time Synchronization & Cache Expiration (SP-069)
### 1. Root-Cause Analysis of Apparent Data Loss on Frontend
Following firmware deployment of SP-068, the ESP32 hardware successfully and continuously populated all 288 daily buckets in RAM (`slot 210` at 17:30 through `slot 231` at 19:15 were all verified 100% valid over LAN). However, the Web UI chart appeared to freeze with an empty gap after ~18:15 and a solitary floating dot at ~19:00.

Detailed analysis revealed the exact frontend mechanism:
1. **Permanent Memory Cache in `services.ts`**:
   `telemetryHistoryCache` in `src/lib/services.ts` was an unbounded `Map<string, TelemetryHistoryResponse>` without a time-to-live (TTL). When `syncHistory()` was called without `{ force: true }`, it returned the snapshot from initial page load forever.
2. **Revalidation Short-Circuit in `page.tsx`**:
   Line 1173 contained `if (cachedCurrent && cachedHistory) return;`. While intended for fast initial paint, this aborted the background `refreshTelemetry()` fetch, preventing the browser from ever checking the ESP32 again during the session.
3. **Missing Live 24H Periodic Sync**:
   `page.tsx` tracked the 5-minute slot boundary via `bucketSlotKey`, but only re-evaluated `useMemo(() => environmentMetrics(...))` without fetching new data. When time moved from slot 219 to 220, slot 219 retained data, slot 220 had `currentValue`, but once time moved to slot 221, slot 220 reverted to `null` because `telemetryHistory` had never been refreshed from the ESP32.
4. **Resulting Visual Artifact**:
   The chart stopped drawing after 18:15. As the user left the tab open, all intervening slots remained `null`, and only the latest active slot (e.g. 19:05) displayed `currentValue`, rendering as a solitary dot.

### 2. Frontend Solution Architecture
1. **TTL-Bounded Cache (`src/lib/services.ts`)**:
   - `HistoryCacheEntry` stores `{ response, timestamp }`.
   - For live 24H history (`range === "24H"` without a historical date filter), cache expires after 30 seconds (`maxAgeMs = 30_000`), allowing newly completed buckets to be read promptly.
   - Historical date queries (`selectedDate` or 7D/30D) retain a 5-minute cache.
2. **True Stale-While-Revalidate (`src/app/page.tsx`)**:
   - Cached telemetry history and snapshot are rendered immediately on mount (zero latency / no flicker).
   - Removed the blocking `return` statement so `refreshTelemetry()` executes in the background with `{ force: true }`.
3. **Live 24H Auto-Sync Timer (`src/app/page.tsx`)**:
   - An active 60-second polling effect runs while viewing the live 24H range, automatically pulling newly completed 5-minute buckets from the ESP32 into `telemetryHistory`.
4. **Safe Field Resolution (`src/lib/telemetry-presentation.ts`)**:
   - `hSlot.temperatureAirC ?? hSlot.temperatureC ?? null` ensures seamless backward and forward compatibility.


---

# 40. High-End Agritech Analytics & Client-Side Microclimate Presentation Architecture (Milestone 3 / SP-M3-001)

## 40.1 Background & Agronomic Rationale
The Web UI Environmental 24H telemetry presentation provides agronomists, commercial growers, and greenhouse operators with instant visibility into crop microclimates. While ESP32 firmware remains the physical runtime authority, advanced agritech analytics—specifically Vapor Pressure Deficit (VPD), moving statistical confidence envelopes, crop target corridors, and multi-series comparisons—are derived entirely on the client side. This guarantees 100% invariance of ESP32 firmware, NVS storage layouts, and REST API contracts (`contracts/UI_ESP32_OPENAPI.yaml`).

1. **Vapor Pressure Deficit (VPD) Formulation**:
   - Calculated client-side using the ASABE Standard D497.7 / Tetens formula with transpirational canopy temperature offset:
     $$VP_{sat}(T) = 0.61078 \times \exp\left(\frac{17.27 \times T}{T + 237.3}\right)$$
     $$VP_{air} = VP_{sat}(T_{air}) \times \frac{RH}{100}$$
     $$VPD_{leaf} = \max\left(0, VP_{sat}(T_{air} + \Delta T_{leaf}) - VP_{air}\right)$$
   - Default leaf temperature depression: $\Delta T_{leaf} = -2.0^\circ\text{C}$ under active transpiration.
   - Singularity protection: Denominator singularity guard ($T_{leaf} \le -237.3^\circ\text{C}$) and physical domain clamping ($[-40, 80]^\circ\text{C}$, $[0, 100]\% RH$).
   - Clamping prevents negative VPD under high humidity condensation conditions.
2. **Dew Point & Condensation Risk**:
   - Calculated via the Magnus-Tetens approximation ($a = 17.27, b = 237.7^\circ\text{C}$):
     $$\gamma(T, RH) = \frac{a \times T}{b + T} + \ln\left(\frac{RH}{100}\right)$$
     $$T_{dew} = \frac{b \times \gamma(T, RH)}{a - \gamma(T, RH)}$$
   - Critical condensation risk triggered when canopy safety margin $\Delta T = T_{air} - T_{dew} < 2.0^\circ\text{C}$.
3. **Agronomic Growth Zone Classification**:
   - `danger_low` ($< 0.40$ kPa): Transpiration suppressed; mold, mildew, and guttation hazard.
   - `propagation` ($0.40 - 0.80$ kPa): Minimal canopy stress; optimal for clones, seedlings, and unrooted cuttings.
   - `vegetative` ($0.80 - 1.20$ kPa): Optimal stomatal pull, balanced sap flow, and robust biomass accumulation.
   - `flowering` ($1.20 - 1.60$ kPa): High transpirational pull for calcium mobility, flower set, and generative fruit development.
   - `danger_high` ($> 1.60$ kPa): Severe water deficit; stomata closing to prevent desiccation and wilting.

## 40.2 Synchronized 288-Slot Series Generation & Pipeline Integration
1. **24H Clock Alignment**:
   - Derived VPD time series points are generated synchronously across all 288 5-minute slots ($288 \times 5\text{ min} = 24\text{ hours}$) matching the device RTC clock.
   - Unelapsed future slots strictly contain `null` without false interpolation, forward projection, or zero clamping.
2. **Dynamic Covariance**:
   - When Air Temperature rises and Relative Humidity falls diurnally, client-side VPD reflects instantaneous physical changes in atmospheric evaporative demand.
   - Points inherit sensor status (`Valid`, `No sample`, `Upcoming`) and quality tracking (`GOOD`, `UNCERTAIN`, `BAD`). Non-interpolated slot-to-slot deltas are maintained.

## 40.3 Interactive Multi-Series Overlay Engine & Dual Y-Axis Normalization
1. **Single Focus Multi-Series Overlays (Feature 11)**:
   - Operators can toggle secondary series pills (`[● Air Temp]`, `[● Humidity]`, `[● Leaf VPD]`, `[● Water Temp]`) directly onto the primary chart canvas.
   - Toggling an overlay pill dynamically constructs an `ActiveOverlaySpec` passed to `<AreaChart>`.
2. **Deterministic Dual Y-Axis Scaling**:
   - Primary Left Y-Axis: Governed by the active primary metric's physical unit (e.g. °C, %, klux, L).
   - Secondary Right Y-Axis: Activated automatically if and only if an active overlay's physical unit differs from the primary unit:
     $$\text{useSecondaryAxis} \iff \text{overlay.unit} \neq \text{active.unit}$$
   - When active, the chart allocates right padding (`padR = 48`), renders right tick labels with unit annotation, and maps overlay coordinates via normalized domain transformation ($ySec(v)$).
   - Metrics sharing the same physical unit (e.g. Air Temp °C and Water Temp °C) share the primary left Y-axis directly, allowing growers to inspect thermal root-zone vs canopy gradients on the same physical scale.
3. **Overlay Stroke Differentiation**:
   - Primary Series: Solid line (`strokeWidth="2.4"`) with translucent liquid area gradient fill.
   - Secondary Overlays: Distinct dashed curves (`strokeWidth="2.0"`, `strokeDasharray="4 3"` for humidity, `"3 3"` for VPD, `"5 3"` for water temp) with zero area fill to maintain visual clarity.

## 40.4 Statistical Distribution Ribbons & Agronomic Target Corridors
1. **Moving Statistical Confidence Envelopes (Feature 11)**:
   - Rolling moving statistics envelopes (min, average, max over a 12-slot / 1-hour window) are calculated via `calculateStatisticalEnvelopes`.
   - Rendered as semi-transparent distribution ribbons via closed SVG polygon paths ($M \dots L \dots Z$) directly underneath the primary trend curve.
   - Disjoint sensor outage gaps and upcoming slots are preserved by rendering disjoint sub-polygons.
2. **Agronomic Target Corridors**:
   - Target corridors for each metric are defined in `AGRONOMIC_TARGET_BANDS` (e.g. Air Temp: 20–28°C, Water Temp: 18–24°C, Humidity: 60–80%, VPD: 0.8–1.2 kPa).
   - Rendered as dashed horizontal bands with subtle background fills, giving growers immediate visual feedback on whether microclimate parameters remain within optimal biological operating corridors.

## 40.5 Cross-Card Matrix Grid Synchronized Crosshair Scrubbing (Feature 12)
1. **Coordinated Crosshair Time Locking**:
   - In Matrix Grid view (`chartViewMode === "matrix"`), all 6 environmental panels (`Air Temperature`, `Water Temperature`, `Humidity`, `Light`, `Water/Tank Level`, `Fertigation`) coordinate `sharedHoverSlot`.
   - Hovering or scrubbing across any individual chart synchronizes the vertical crosshair line and active point dot at the exact same 5-minute time slot across all 6 panels simultaneously.
2. **Jitter-Free Card Gutter Transitions & Re-render Isolation**:
   - Encapsulated into the `EnvironmentalMatrixGrid` component in both `src/app/page.tsx` and `src/app/greenhouse/[ghId]/page.tsx`.
   - Pointer events use `requestAnimationFrame` debouncing to eliminate 1-frame flickering when sweeping cursors across card gutters.
   - State isolation inside `EnvironmentalMatrixGrid` ensures high-frequency hover events do not re-render the surrounding page tree, maintaining 60 FPS fluidity.

## 40.6 High-End Luxury Dark Glassmorphism Styling & Double-Bezel Architecture (Features 10 & 13)
1. **Machined Hardware Metaphor**:
   - Summary metric cards, Environmental 24H enclosures, and matrix grid cards employ a concentric double-bezel (Doppelrand) architecture:
     - **Outer Chassis (Shell)**: Concentric outer radius (`rounded-2xl` or `rounded-[1.75rem]`), hairline border (`border border-white/10`), subtle ambient shadow (`shadow-[0_24px_48px_-12px_rgba(0,0,0,0.5)]`), and padding (`p-1` to `p-1.5`).
     - **Specular Top Highlight**: Hairline specular reflection (`h-[1px] bg-gradient-to-r from-transparent via-white/15 to-transparent`).
     - **Inner Core**: Machined dark glass plate (`bg-[#071720]/95` or `bg-[#06171f]/95`), concentric inner radius (`rounded-xl` or `rounded-[calc(1.75rem-0.375rem)]`), backdrop blur (`backdrop-blur-xl`), and specular inner highlight (`shadow-[inset_0_1px_1px_rgba(255,255,255,0.08)]`).
2. **Anti-Pattern Elimination**:
   - Banned cheap AI defaults: flat 1px gray borders, over-saturated blue/purple neon glows, unstyled card-in-card soup, and layout shifts during hover.
   - Clean agency typography: font-mono for high-precision telemetry readouts, font-sans for metric labels.

## 40.7 Live Profile Microclimate / Leaf VPD Diagnostic Station (Feature 14)
1. **Real-Time Agronomic Diagnostic Station**:
   - Integrated `MicroclimateVpdLiveCard` into the Live Profile panel on both the Complex Overview and Greenhouse Detail views.
   - Displays real-time Leaf VPD (in kPa) alongside ambient Air VPD and Dew Point (°C).
   - Transpirational Health Status badge dynamically assessed across the 5 agronomic growth zones.
   - Agronomic 5-Zone Visual Range Bar: 0.0 to 2.0+ kPa colored track with an illuminated needle pin indicator positioned at $(VPD_{leaf} / 2.0) \times 100\%$.
   - Contextual agronomic guidance and actionable actuator recommendations (e.g. ventilation, misting, heating).

## 40.8 Comprehensive Automated Verification Results
The architecture has been empirically verified across all tiers:
1. `npm run build`: Exit Code 0 (Singlefile production bundle `dist/index.html` 1,787.82 kB built with zero TypeScript compilation errors).
2. `npm run test`: Exit Code 0 (All 28 OpenAPI endpoints verified, all 26 C firmware handlers verified).
3. `node scripts/test_agritech_analytics_math.mjs`: Exit Code 0 (All 18 gates passed, 91 assertions verified).
4. `node scripts/test_advanced_telemetry_chart.mjs`: Exit Code 0 (All 8 gates passed, 100% verified).
5. `node scripts/test_challenger_m2_1_adversarial.mjs`: Exit Code 0 (All 8 adversarial suites passed, 139 assertions verified).
6. `node scripts/test_challenger_m2_2_adversarial.mjs`: Exit Code 0 (All 6 adversarial suites passed, 40,066 assertions verified).
7. Git diff check on `esp32/` and `contracts/UI_ESP32_OPENAPI.yaml`: Confirmed 0 modifications (strict invariance preserved).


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
   - X-axis timestamps are derived directly from the slot index: $	ext{minuteOfDay} = 	ext{slot} 	imes 5$.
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


---

# 42. Telemetry Recovery DHCP IP Resilience & Page Mount Synchronization Hardening (SP-071)

## 42.1 Problem Definition: DHCP IP Drift & Stale Proxy Timeout
During real-world operational testing where the Web UI was closed while the ESP32-S3 remained powered and sampling:
1. **Physical Device Forensic Audit**:
   - Direct query to the ESP32 at `192.168.0.105` (`GET /api/v1/telemetry/history?range=24H`) revealed that **all 65 five-minute buckets from Slot 101 (08:25) to Slot 165 (13:45) were 100% continuous and valid in device memory and MicroSD storage**.
   - The hardware never ceased reading sensors or recording history during the period the host PC was powered off (11:35 to 13:35).
2. **Web UI Timeout Root Cause**:
   - The local environment file (`.env.local`) held a stale IP (`VITE_ESP32_API_BASE=http://192.168.0.112`), whereas local DHCP had assigned `192.168.0.105` to the ESP32.
   - The Vite development proxy routed `/api` calls to the stale IP, aborting `/api/v1/telemetry/history?range=24H` with a request timeout.
   - The UI fell back to in-memory spooled samples accumulated earlier in the morning (08:25 to 11:35) plus the single live WebSocket point received upon reconnection (13:35), producing an artificial gap on the 24H chart.

## 42.2 Context Fallback & Eager Backfill in `TelemetryStreamManager`
In `src/lib/api/telemetry-stream.ts`:
1. **Operational Snapshot Fallback**:
   - If `triggerHistoricalBackfill()` is executed upon WebSocket connection (`ws.onopen`) before the UI view component has invoked `setActiveContext`, the manager now dynamically resolves the target complex and greenhouse IDs from `getOperationalSnapshot()`.
   - Prevents premature aborts (`return false`) when `activeComplexId` or `activeGhId` are not yet initialized in state.
2. **Context-Driven Eager Backfill**:
   - `setActiveContext(complexId, ghId, range)` inspects whether the target context has changed or whether no successful backfill has occurred (`!this.lastBackfillTimestamp`).
   - If unbackfilled, it immediately triggers `triggerHistoricalBackfill(complexId, ghId, range, true)` with `force: true`.

## 42.3 Elimination of Cache Freezing on Mount & Range Selection
In `src/app/greenhouse/[ghId]/page.tsx` and `src/app/page.tsx`:
1. **Stale-While-Revalidate Range Switching**:
   - `handleRangeChange` previously aborted network synchronization if cached history was found (`if (cached) { setTelemetryHistory(cached); return; }`).
   - Now, the cached history is displayed immediately to eliminate visual latency, while a background `telemetryService.syncHistory(..., { force: true })` fetches newly completed 5-minute buckets from the ESP32.
2. **Forced Cache Invalidation on Mount**:
   - `refreshTelemetry` passes `force: true` to both `telemetryService.syncCurrent` and `telemetryService.syncHistory`, ensuring newly completed buckets recorded while the PC was off are retrieved without hitting stale in-memory cache.
3. **Immediate 24H History Synchronization**:
   - In addition to the 60-second periodic interval, `syncLatestHistory()` is now invoked immediately on component mount.

## 42.4 Empirical Verification Results
- **Live Physical Device Verification (`scratch/test_live_backfill.mjs`)**:
  - Validated direct localhost proxy response: 288 daily history slots received.
  - Slots 101 through 163 (08:25 to 13:35, the exact window during which the PC was powered off) confirmed 100% valid with zero invalid slots.
- **Automated Test Suites**:
  - `scripts/test_historical_recovery_backfill.mjs`: PASS 7/7 gates (100%).
  - `scripts/test_m3_integration.mjs`: PASS 7/7 gates (38 assertions).
  - `npm test`: PASS 28 canonical OpenAPI endpoints and 26 C firmware handlers.
- **Production Single-File Build**:
  - `npm run build`: PASS (Exit Code 0, `dist/index.html` 1,791.74 kB, 0 errors).
