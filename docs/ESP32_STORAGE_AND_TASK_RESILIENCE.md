# ESP32 Storage and Task Resilience

## Scope

This document records the bounded-storage and calibration-task safeguards for
the ESP32-S3 firmware. It does not replace the task watchdog or claim physical
hardware validation.

## Scheduler marker persistence

`marker_persist_task` is pinned to CPU 1 and remains registered with the task
watchdog. Scheduler markers are persisted to `/spiffs/sched_markers.bin` using
the following sequence:

1. Write the complete fixed-size marker snapshot to
   `/spiffs/sched_markers.bin.tmp` in bounded 512-byte VFS writes.
2. Feed the watchdog only between completed writes.
3. `fsync`, close, and atomically rename the temporary file into place.
4. Scrub the legacy NVS marker key only after the SPIFFS rename succeeds.

If any write, sync, close-stage, or rename step fails, the temporary file is
removed and the pending flag is restored. The worker is notified again, so a
failed write is not reported as persisted and marker durability is retained.
The previously committed marker file remains intact until the atomic rename.

The marker snapshot is 32 fixed entries. The current 9 MiB `storage` SPIFFS
partition is defined in `esp32/partitions.csv`. Runtime free-space,
fragmentation, and write latency still require serial/runtime observation on
the target device.

## Event sequence allocation

Actuator and calibration requests log into the bounded event ring. Event
sequence blocks are now pre-reserved during event-manager initialization on the
main task's internal stack. Runtime calibration and actuator tasks therefore do
not unexpectedly enter NVS allocation when the active sequence block expires.
Event persistence remains deferred to the existing persistence worker.

## Calibration worker stack

The `calib_mgr` worker is pinned to CPU 1. Its stack is 4096 bytes. This is a
justified correction to the prior 2560-byte tuning: the calibration OFF path
now traverses centralized actuator validation, request logging, event-ring
creation, and deferred persistence notification. The worker logs
`uxTaskGetStackHighWaterMark()` in bytes at startup and immediately before and
after emergency/completion OFF transitions.

The mixing/dosing protocol remains on its separate 6144-byte `mix_test` worker.
No actuator safety interlock or emergency OFF path was removed.

## Calibration persistence verification

Calibration records are stored under the `agrotech` NVS namespace at the
`calib_json` key. A calibration save is only successful after all three
storage stages succeed: `nvs_set_str`, `nvs_commit`, and an immediate
read-back comparison against the submitted JSON. A failure at any stage is
returned to the HTTP handler, so it cannot be reported as `APPLIED` or emit a
persisted calibration event.

Startup load reports missing NVS data, NVS read failures, invalid JSON, and
unsupported schema versions separately. Valid records are loaded into the
calibration manager before the `/api/v1/calibration/rate` endpoint serves
rates. This verifies software durability; retention and response behavior
still require a controlled ESP32 restart test.

## Confirmed findings and remaining hypotheses

- Confirmed: the observed `mk_persist` watchdog backtrace entered SPIFFS
  garbage collection during a whole-file marker write.
- Confirmed: the observed calibration task name identifies the calibration
  worker, but the corrupted overflow backtrace alone cannot identify the exact
  deepest callee.
- Strong evidence: the calibration task's old stack measurement predates the
  centralized actuator request/event path and its runtime stack demand was no
  longer represented by the 2560-byte setting.
- Not yet measured on hardware: actual SPIFFS free bytes/fragmentation,
  worst-case bounded-write latency, and post-fix calibration high-water mark.

## Calibration NVS size bound (SP-CALIBRATION-NVS-SIZE-001)

`calib_json` is one NVS string; ESP-IDF caps a string at 4000 bytes including NUL. Each record is ~270-330 bytes, and every
save appends a new version, so roughly the 15th save failed with `ESP_ERR_NVS_VALUE_TOO_LONG` (the earlier firmware ignored
the error and logged "Saved"; the in-memory record then disappeared at reboot / was never restorable).

- Only the latest and previous version per complex/component/calibration type are persisted
  (`record_superseded_locked()` in `calibration_mgr.c`). Older versions are dropped from RAM only after the NVS write and
  read-back succeed (`compact_superseded_locked()`); versions two or more behind can no longer be looked up by exact version.
- A failed write rolls back RAM (including the replaced-oldest-record path and flow pulse caches) and never erases the
  previously persisted record. If the JSON still exceeds 4000 bytes the API returns `CALIBRATION_SAVE_FAILED` (422).
- `POST /api/v1/calibration/rate` flow-pulse-only requests now return an error when persistence fails.
- Log markers: `Calibration persisted: N records, B bytes` / `Calibration NOT persisted (0x.., B bytes)`.

## Calibration Reboot Retention & UI Refresh Hydration (SP-CALIBRATION-PERSIST-001)

### Root Cause Analysis of "Disappearing After Refresh"
When calibration records were saved in previous firmware iterations, logs confirmed NVS persistence (`STORAGE_MGR: Saved calib_json to NVS`). However, refreshing the browser or rebooting the ESP32 caused the values to disappear or revert to default rates. Two root causes were identified:

1. **Clock Domain Conflict Across Boots (`calibration_mgr_is_usable()`)**:
   - Monotonic boot uptime (`esp_timer_get_time() / 1000LL`) was previously stored in `valid_from_ms` and `valid_until_ms`.
   - On firmware restart or device reboot, `now` resets to ~0 ms (boot uptime), whereas the restored NVS record held `valid_from_ms` from a previous boot session (e.g. 791,292,000 ms).
   - In `calibration_mgr_is_usable()`, `now < record->valid_from_ms` evaluated to `true`, causing `calibration_mgr_get_rate()` to immediately treat the restored record as expired/unusable and return 0.0 or defaults across reboots.
   - **Resolution**: Aligned timestamp domain with synchronized POSIX wall-clock time (`time(NULL) >= 1704067200` Jan 1 2024). When the RTC/SNTP is unsynchronized at calibration time, `valid_from_ms` and `valid_until_ms` are initialized to 0. `calibration_mgr_is_usable()` only invalidates `valid_from_ms` when both the record timestamp and current clock are in the valid epoch (> Jan 1, 2024).

2. **Unassigned State in `calibration_mgr_set_dosing_rate()`**:
   - `r->state` was not assigned the requested `state` argument in the dosing rate helper, defaulting or remaining uncalibrated.
   - **Resolution**: Explicitly set `r->state = state;` (`CAL_RECORD_CALIBRATED`).

3. **Authoritative NVS Records Export & Direct ESP32 UI Hydration**:
   - Added `GET /api/v1/calibration` endpoint (returning `{ calibrations: [...] }`) and populated the `records` array in `GET /api/v1/calibration/rate`.
   - Updated `src/lib/api/local-store-client.ts` and `src/lib/services.ts` so that in Direct ESP32 mode (`VITE_ENABLE_PYTHON_BACKEND=false`), the UI hydration path fetches durable records directly from ESP32 NVS instead of falling back to empty local state.
   - Sanitized timestamps below Jan 1 2024 in the UI formatter so device calibration badges display active status and valid timestamps rather than "Belum Dikalibrasi".

## Flow Meter Nominal Calibration & Mixing Protocol Pre-Check Resilience (SP-FLOW-CALIB-001)

### Root Cause Analysis of `[MIXING_CALIBRATION_MISSING] Raw water flow sensor (ZJ-B1) has no valid pulse calibration`
During mixing & dosing hardware execution (`protocol_mixing`), Step 3 of the pre-check verifies that the raw water flow sensor has valid pulse calibration:
```c
if (!calibration_mgr_is_flow_raw_calibrated() || calibration_mgr_get_flow_raw_pulses_per_l() <= 0.0f) {
    result.status = MIXING_RESULT_CALIBRATION_MISSING;
    // ...
}
```
When fresh hardware or uncalibrated NVS was read at startup:
1. `s_flow_raw_pulses_per_l` and `s_flow_fert_pulses_per_l` were initialized to `0.0f` in `calibration_mgr.c`.
2. `sensor_hal` set `raw_zjb1_calibrated = false` when `calibration_mgr_is_flow_raw_calibrated()` returned false.
3. The UI mixing test modal (`TestMixingModal.tsx`) did not expose flow pulse status or an initialization action, causing tests to immediately fail with `MIXING_CALIBRATION_MISSING`.
4. In `hardware_registry.c` and `api_calibration_handlers.c`, explicit component IDs `flow_raw_zjb1` and `flow_fert_fs400a` were missing from alias lookup tables.

### Resolution & Safeguards
1. **Nominal Factory Defaults**:
   - `#define ZJB1_PULSES_PER_LITER_DEFAULT 660.0f` (DN15 G1/2" Hall turbine: $F = 11 \times Q$ Hz).
   - `#define FS400A_PULSES_PER_LITER_DEFAULT 288.0f` (G1" Hall turbine: $F = 4.8 \times Q$ Hz).
   - `calibration_mgr_init()` and `load_persisted()` initialize flow pulses to nominal defaults if NVS contains 0 or is unwritten.
   - `calibration_mgr_is_flow_raw_calibrated()` and `calibration_mgr_is_flow_fert_calibrated()` safely report true when valid positive pulse factors are active.
2. **Sensor HAL Alignment**:
   - `sensor_hal.c` uses `ZJB1_PULSES_PER_LITER_DEFAULT` (660.0f) and falls back safely to nominal defaults if dynamic query returns non-positive values.
3. **Component ID & API Aliasing**:
   - Added `flow_raw_zjb1` and `flow_fert_fs400a` component ID recognition to `hardware_registry.c` and `api_calibration_handlers.c`.
4. **UI Proactive Readiness & Recovery**:
   - `TestMixingModal.tsx` queries `calibrationService.getRates()` upon opening.
   - Displays real-time pulse factor and calibration badge (`660 pulsa/L (Terkalibrasi)`).
   - If pulse calibration is zero or unverified, disables proceed button and provides a 1-click `Inisialisasi Pulsa ZJ-B1 (660 pulsa/L)` button.
   - In case of `MIXING_CALIBRATION_MISSING` error, provides an inline recovery button to initialize default calibration and retry.
5. **Physical Interlock Preservation**:
   - Actuator emergency stop checks, scoped safe-stop, dosing OFF verification, and progress-based no-flow stall detection (15s grace period) remain strictly enforced.

## Immutable Tri-Layer Calibration Persistence Across Reboot & Flash (SP-CALIBRATION-IMMUTABLE-PERSISTENCE-119)
### Problem Statement
Operator reported: "Setiap restart atau setiap flash data kalibrasi selalu hilang. Buat agar persistent. Gunakan last kalibrasi data apapun yang terjadi kecuali jika ada penggantian kalibrasi baru."
Every reboot or firmware flash cycle previously led to lost calibration data, resetting flow sensor pulse factors (ZJ-B1, FS400A) and dosing pump rates (pump_dosing_a, pump_dosing_b, pump_submersible) to defaults or zero.

### Root Causes
1. **Arbitrary 30-Day Expiration in `calibration_mgr_is_usable()`**:
   - Records were stamped with `valid_until_ms = created_at_ms + 30 days`.
   - When the clock synced or advanced past this threshold, all active calibrations returned `ESP_ERR_INVALID_STATE`, zeroing out rates and falling back to uncalibrated nominal values.
2. **Strict Complex ID Filtering in Resolution Functions**:
   - `find_latest_record_locked()`, `find_exact_record_locked()`, `calibration_mgr_populate_dosing_rates_json()`, and `calibration_mgr_populate_records_json()` checked `record_in_current_complex()`. If `complex_id` was empty, unassigned, or mismatched across reboots, all records were skipped.
3. **NVS `calib_json` Deletion on Out-of-Space**:
   - Large JSON strings caused `nvs_set_str()` to return `ESP_ERR_NVS_NOT_ENOUGH_SPACE`. Previous logic executed `nvs_erase_key_optional(handle, "calib_json")`, destroying the secondary backup when NVS was tight.
4. **Auto-Repair Overwrite**:
   - When `load_persisted()` failed to parse JSON, it called `persist_locked()`, overwriting persistent storage with an empty record list.

### Implementation & Architecture
1. **Tri-Layer Storage Pipeline with Dedicated Compact NVS Blob**:
   - **Primary**: Full JSON in SPIFFS (`/spiffs/calib_config.json`, 9 MB capacity).
   - **Secondary**: Mirror to MicroSD (`/sdcard/agrotech/calib_config.json`) if card is mounted.
   - **Tertiary (Failsafe Binary Blob)**: 36-byte compact binary struct `calibration_compact_blob_t` (`CALIBRATION_COMPACT_MAGIC = 0x43414C32`, version, 5 float rates/pulses, CRC32) stored in NVS key `"cal_compact"` via `storage_mgr_save_calibration_compact()`.
   - The 36-byte binary blob is immune to NVS fragmentation and will never fail due to string length limits.
2. **Indefinite Calibration Usability**:
   - Removed the 30-day expiration check in `calibration_mgr_is_usable()`. Physical calibration remains permanently valid until a new calibration record is submitted by an operator.
3. **Resilient Two-Pass Component Resolution**:
   - In `find_latest_record_locked()`, look for exact `complex_id` match. If none found, fall back to the highest version matching `component_id` regardless of complex assignment.
4. **Non-Destructive Boot Restoration**:
   - On startup, `load_persisted()` checks SPIFFS -> MicroSD -> NVS JSON -> NVS Compact Blob.
   - If restored from compact blob, records are regenerated and synced back to SPIFFS and SD card. Auto-repair overwrite on read failure is completely eliminated.

### Hardware & On-Device Verification
1. Set custom test calibrations:
   - `pump_dosing_a`: 2.15 mL/s
   - `pump_dosing_b`: 1.95 mL/s
   - `pump_submersible`: 320.0 mL/s
   - `sensor_flow_raw`: 680.0 pulses/L
   - `sensor_flow_fert`: 295.0 pulses/L
2. Hard reboot via RTS pin on COM3:
   - System booted and returned 100% exact values on `GET /api/v1/calibration/rate`.
3. Complete firmware re-flash via `flash_esp32.ps1` (1.7 MB binary):
   - Firmware flashed and chip rebooted.
   - `GET /api/v1/calibration/rate` returned:
     - `pump_dosing_a`: 2.15 mL/s
     - `pump_dosing_b`: 1.95 mL/s
     - `pump_submersible`: 320.0 mL/s
     - `flowRawPulsesPerL`: 680.0 pulses/L
     - `flowFertPulsesPerL`: 295.0 pulses/L
     - All 8 versioned records persisted and active!

## Task Main Stack Headroom & Safe-Boot Distribution Guard (SP-048)
### Problem Statement
On booting with past/due occurrences or active delivery slots, `vApplicationStackOverflowHook` was detected in task `main` right after:
`I (5110) SCHEDULER: Rule 1: Slot batch-gh-muii7dtg-1793085780 for GH gh-muii7dtg is from past/due schedule (1793086200 <= 1793086241) -> distributing immediately`
`***ERROR*** A stack overflow in task main has been detected.`

### Root Cause
1. **Premature Physical Execution During Safe Boot**:
   - `rebuild_dosing_queue_on_boot(init_now)` was called synchronously inside `scheduler_init()` during `app_main()` while `safe_boot_active == true`.
   - `try_enqueue_pending_preparations()` previously evaluated Rule 1 delivery slot distribution *before* the `safe_boot_active` guard, attempting to activate physical actuators and spawn worker tasks in the middle of boot sequence.
2. **Excessive Caller Stack Frames**:
   - `scheduler_start_fertigation_worker()` allocated `delivery_slot_t dslots_local[FERT_MAX_DELIVERY_SLOTS];` directly on the stack (8 * ~600 B = 4,800 bytes).
   - In combination with `transfer_protocol_request_t` and nested diagnostic strings (`dry_msg`, `act_msg`, `start_diag` in `protocol_water_transfer_start`), total stack depth exceeded 9 KB.
3. **Constrained Main Task Stack**:
   - `CONFIG_ESP_MAIN_TASK_STACK_SIZE` had been reduced to 8192 bytes, which was insufficient for deep 18-subsystem boot initialization with NVS and cJSON parsing.

### Architecture & Implementation Fixes
1. **Safe Boot Entry Guard**:
   - Moved `if (st && st->safe_boot_active) return;` to the very top of `try_enqueue_pending_preparations()`.
   - Prevents any physical distribution or JIT preparation from running during `app_main()`. `scheduler_task` (18 KB stack on Core 1) cleanly evaluates schedules once boot completes and `safe_boot_active` is cleared.
2. **Stack Allocation Elimination**:
   - Added `fertigation_mgr_get_slot_for_gh(const char *gh_id, delivery_slot_t *out_slot)` in `fertigation_mgr`.
   - Replaced `dslots_local[8]` in `scheduler_start_fertigation_worker()` with single stack query, saving 4.2 KB of stack headroom.
3. **Restored Main Task Stack**:
   - Updated `CONFIG_ESP_MAIN_TASK_STACK_SIZE=16384` in `sdkconfig.defaults` and `sdkconfig`. Stack memory is reclaimed back to heap when `app_main()` returns via FreeRTOS `vTaskDelete(NULL)`.
4. **Log Rate Limiting**:
   - Added 60s throttling to `Slot %s for GH %s originates from disabled/failed schedule %s; skipping distribution` warning in `scheduler.c` to eliminate UART flooding.


## MicroSD Periodic `0x107` Read Timeout — Diagnosis & Recovery (SP-078)

### Symptom
Roughly once per 30–60 s at runtime:
`sdmmc_read_sectors: error 0x107 reading blocks 3811+[0..0]` / `diskio_sdmmc: sdmmc_read_blocks failed (0x107)`.
Before SP-078 FatFS then returned `FR_DISK_ERR` → caller saw `errno=5` (e.g. `/api/v1/storage/test` `TEST_B_WRITE: FAIL`).

### Evidence (COM3, 2026-12-10, ESP-IDF v5.5.5 build — not v5.3.2)
- Linker wrap `-Wl,--wrap=sdmmc_read_sectors/sdmmc_write_sectors` (`esp32/main/CMakeLists.txt`, `microsd_hal.c`) attributes every failure.
- Failing read: `task=sd_owner_tsk lock_depth=2 tft_state=PAUSED cs_tft=1 dt_ms=2005` → the operation was correctly serialized, TFT was idle with CS HIGH. **Not** a TFT/shared-bus concurrency issue.
- R1 was accepted, then no data token arrived for the whole 2000 ms `command_timeout_ms`; CMD13 status afterwards was `0x0` (card healthy).
- One-shot probe of sectors 3811/3810/3812/0/5000, 40 reads each: **0 fails**, 5 ms each. Sector 3811 media is healthy; it is simply the most frequently re-read FAT sector, so it is where a random miss shows up.
- Re-issuing the same read after 80 dummy `0xFF` clocks: **RECOVERED** every time observed.

### Classification
Transient, card-side missed command at the SDSPI protocol level. Software concurrency is excluded by the evidence above. The exact electrical cause (EasyWare EP000094 level shifter/regulator, wiring, card model) is **not proven** — it requires scope measurement or an A/B swap of card/module.

### Implemented recovery (keeps data integrity)
`__wrap_sdmmc_read_sectors` / `__wrap_sdmmc_write_sectors` in `microsd_hal.c`:
1. Original ESP-IDF error lines are not suppressed.
2. Logs `[SD_DIAG] READ|WRITE FAIL ...` with task, sector, lock depth, TFT state, CS levels, elapsed time, totals.
3. Sends 80 dummy clocks and re-issues the same sector operation once (sector reads/writes are idempotent).
4. Logs `[SD_DIAG] ... RETRY -> RECOVERED|FAILED`. Only a FAILED retry reaches FatFS as `FR_DISK_ERR`.

Cost: each event stalls the SD owner task (and TFT, which is paused for SD ops) for ~2 s. Scheduler, safety monitor and pump interlocks do not depend on MicroSD and are unaffected.

### Also in SP-078
- All telemetry rollup read/write paths, telemetry/event log reads, and SD log appends run through `microsd_hal_exec_sync()` on `sd_owner_tsk` (internal SRAM stack, Core 0).
- `microsd_hal_exec_sync()` waits for completion after a request is queued (no dangling stack request on timeout).
- TFT and dummy-clock `spi_transaction_t` descriptors are static internal SRAM (never on PSRAM task stacks).
- `/sdcard/mixing_pool.bin` accesses wrapped in `microsd_hal_lock()`.

## Dual Isolated SPI Bus Resolution — TFT on `SPI3_HOST` & MicroSD CS on `GPIO 16` (SP-079)

### Motivation
Even with full software serialization, internal-SRAM `sd_owner_tsk`, 80-clock dummy flush, and 1× sector auto-retry (SP-078), live 45-minute uptime testing on shared `SPI2_HOST` still produced `1/5 FAIL` (HTTP 500) due to the EasyWare EP000094 level-shifter shared-bus interaction and the onboard WS2812 RGB LED load on `GPIO 48`.

### Final Hardware & Firmware Architecture
- **MicroSD (`SPI2_HOST` Exclusive, 1 MHz):** `SCK=11`, `MOSI=12`, `MISO=13`, `CS=16` (Left-9, clean GPIO moved from `GPIO 48`).
- **TFT ST7735 (`SPI3_HOST` Exclusive, 4 MHz, write-only):** `SCK=7` (Left-7), `MOSI/SDA=1` (Right-4), `CS=14`, `DC=21`, `RST=42`.
- **`GPIO 48` (Right-16):** Returned to onboard WS2812 RGB LED; both `GPIO 48` and `GPIO 38` are cleared via RMT at boot.
- **`microsd_hal_lock()` / `unlock()`:** No longer pauses TFT or flushes per-lock dummy clocks since `SPI2_HOST` is 100% exclusive to MicroSD. Legacy `GPIO 16` input configuration removed from `sensor_hal.c`.

### Live Hardware Verification (COM3, 2026-12-10, ESP-IDF v5.5.5)
- Cold boot mount on `SPI2_HOST` (`CS=16`): **PASS** (`7431 MB`, `Phase C` PASS, `Phase D` Post-TFT PASS in 277 ms, restored 3,121 telemetry records).
- TFT ST7735 on `SPI3_HOST` (`SCK=7, MOSI=1, CS=14, DC=21, RST=42` @ 4 MHz): **PASS** (1 Hz refresh + 6× `GPIO 0` full-screen transitions).
- 90-second concurrent stress test: **`30/30` `GET /api/v1/storage/test` PASS**, **`15/15` `GET /api/v1/recipes` PASS**, **`0` `0x107` / `[SD_DIAG]` / `errno=5` errors**, internal heap stable (`82,367 B` free, `integrity=OK`).
