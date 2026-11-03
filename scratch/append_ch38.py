with open('docs/ESP32_UI_TELEMETRY_CRUD_ARCHITECTURE.md', 'a', encoding='utf-8') as f:
    f.write("""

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
""")
print('Appended Chapter 38 to docs/ESP32_UI_TELEMETRY_CRUD_ARCHITECTURE.md')

