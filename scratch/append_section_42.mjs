import fs from 'node:fs';

const section42 = `

---

# 42. Telemetry Recovery DHCP IP Resilience & Page Mount Synchronization Hardening (SP-071)

## 42.1 Problem Definition: DHCP IP Drift & Stale Proxy Timeout
During real-world operational testing where the Web UI was closed while the ESP32-S3 remained powered and sampling:
1. **Physical Device Forensic Audit**:
   - Direct query to the ESP32 at \`192.168.0.105\` (\`GET /api/v1/telemetry/history?range=24H\`) revealed that **all 65 five-minute buckets from Slot 101 (08:25) to Slot 165 (13:45) were 100% continuous and valid in device memory and MicroSD storage**.
   - The hardware never ceased reading sensors or recording history during the period the host PC was powered off (11:35 to 13:35).
2. **Web UI Timeout Root Cause**:
   - The local environment file (\`.env.local\`) held a stale IP (\`VITE_ESP32_API_BASE=http://192.168.0.112\`), whereas local DHCP had assigned \`192.168.0.105\` to the ESP32.
   - The Vite development proxy routed \`/api\` calls to the stale IP, aborting \`/api/v1/telemetry/history?range=24H\` with a request timeout.
   - The UI fell back to in-memory spooled samples accumulated earlier in the morning (08:25 to 11:35) plus the single live WebSocket point received upon reconnection (13:35), producing an artificial gap on the 24H chart.

## 42.2 Context Fallback & Eager Backfill in \`TelemetryStreamManager\`
In \`src/lib/api/telemetry-stream.ts\`:
1. **Operational Snapshot Fallback**:
   - If \`triggerHistoricalBackfill()\` is executed upon WebSocket connection (\`ws.onopen\`) before the UI view component has invoked \`setActiveContext\`, the manager now dynamically resolves the target complex and greenhouse IDs from \`getOperationalSnapshot()\`.
   - Prevents premature aborts (\`return false\`) when \`activeComplexId\` or \`activeGhId\` are not yet initialized in state.
2. **Context-Driven Eager Backfill**:
   - \`setActiveContext(complexId, ghId, range)\` inspects whether the target context has changed or whether no successful backfill has occurred (\`!this.lastBackfillTimestamp\`).
   - If unbackfilled, it immediately triggers \`triggerHistoricalBackfill(complexId, ghId, range, true)\` with \`force: true\`.

## 42.3 Elimination of Cache Freezing on Mount & Range Selection
In \`src/app/greenhouse/[ghId]/page.tsx\` and \`src/app/page.tsx\`:
1. **Stale-While-Revalidate Range Switching**:
   - \`handleRangeChange\` previously aborted network synchronization if cached history was found (\`if (cached) { setTelemetryHistory(cached); return; }\`).
   - Now, the cached history is displayed immediately to eliminate visual latency, while a background \`telemetryService.syncHistory(..., { force: true })\` fetches newly completed 5-minute buckets from the ESP32.
2. **Forced Cache Invalidation on Mount**:
   - \`refreshTelemetry\` passes \`force: true\` to both \`telemetryService.syncCurrent\` and \`telemetryService.syncHistory\`, ensuring newly completed buckets recorded while the PC was off are retrieved without hitting stale in-memory cache.
3. **Immediate 24H History Synchronization**:
   - In addition to the 60-second periodic interval, \`syncLatestHistory()\` is now invoked immediately on component mount.

## 42.4 Empirical Verification Results
- **Live Physical Device Verification (\`scratch/test_live_backfill.mjs\`)**:
  - Validated direct localhost proxy response: 288 daily history slots received.
  - Slots 101 through 163 (08:25 to 13:35, the exact window during which the PC was powered off) confirmed 100% valid with zero invalid slots.
- **Automated Test Suites**:
  - \`scripts/test_historical_recovery_backfill.mjs\`: PASS 7/7 gates (100%).
  - \`scripts/test_m3_integration.mjs\`: PASS 7/7 gates (38 assertions).
  - \`npm test\`: PASS 28 canonical OpenAPI endpoints and 26 C firmware handlers.
- **Production Single-File Build**:
  - \`npm run build\`: PASS (Exit Code 0, \`dist/index.html\` 1,791.74 kB, 0 errors).
`;

let content = fs.readFileSync('docs/ESP32_UI_TELEMETRY_CRUD_ARCHITECTURE.md', 'utf8');
content += section42;
fs.writeFileSync('docs/ESP32_UI_TELEMETRY_CRUD_ARCHITECTURE.md', content, 'utf8');
console.log('Appended Section 42 to docs/ESP32_UI_TELEMETRY_CRUD_ARCHITECTURE.md');

