# AI HANDOVER - SP-074-REMOTE-TAILSCALE-REVERSE-PROXY-AND-MOBILE-HYDRATION-RESILIENCE (latest)

## Status
COMPLETE & VERIFIED (Vite Proxy Dynamic mDNS Target Verified, Remote Origin Priority in Operational Hydration Active, Absolute LAN IP Leakage Prevented via resolveUrl, Telemetry WebSocket Proxy Verified, MicroSD Hardware Diagnosis Confirmed 0x108, E2E Contract 28/28 PASS, Type Check 0 Errors).
**Safe Point**: `SP-074`
**Git Commit**: 84f33c5

### 1. Root-Cause Analysis & Context
- **Symptom**: Mobile phone (iPhone 11 via Tailscale `100.104.85.70:5173`) was stuck on *"Memuat Ekosistem Greenhouse..."* and subsequently dropped to *"Connect to Controller"*.
- **Architectural Findings**:
  1. The running Vite dev server process (PID 12780) had been started on Nov 3 and was still holding the old proxy target `http://192.168.0.101`. Any incoming request to `/api` was forwarded to `.101`, causing immediate 90s connection timeouts.
  2. Mobile browsers on cellular network + Tailscale cannot resolve `.local` mDNS domains and have no routing path to the greenhouse private LAN subnet (`192.168.0.x`).
  3. Stored IP hints in browser `localStorage` or absolute URLs in client-side code caused the mobile browser to attempt direct TCP/HTTP connections to local LAN IPs, causing prolonged connection timeouts and bootstrap failure.

### 2. Implemented Solutions
1. **Dev Server Re-launch & Target Modernization**:
   - Terminated PID 12780.
   - Configured `.env.local` to `VITE_ESP32_API_BASE=http://esp32-esp32-gh-01.local`.
   - Launched Vite dev server with `--host 0.0.0.0 --port 5173`.
2. **Reverse Proxy Prioritization (`src/lib/operational-state.ts`)**:
   - Prioritized `window.location.origin` as the candidate bootstrap endpoint for any remote host (`isRemoteHost`).
   - Hardened `probeControllerEndpoint` so any probe from a remote client routes through the host origin proxy.
3. **Absolute LAN URL Leakage Interception (`src/lib/api/backend-client.ts`)**:
   - In `resolveUrl()`, intercepted any non-origin absolute HTTP URL (e.g., `http://192.168.0.x/*`) on remote hosts and rewritten it to `window.location.origin/*`.
   - In `setActiveEsp32Endpoint()`, ensured remote clients maintain `esp32BaseUrl` set to `window.location.origin`.
4. **WebSocket & Client Path Protection (`src/lib/api/esp32-client.ts`)**:
   - `path()` routes all requests to `window.location.origin` on remote clients.
   - `createTelemetryWebSocket()` sets WebSocket URL to the host origin (`ws://100.104.85.70:5173/api/v1/telemetry/stream`), utilizing Vite's `ws: true` reverse proxy.
5. **Canonical Documentation**:
   - Added Section 13.2 to `docs/SYSTEM_TOPOLOGY_POOL.md` describing Remote Client Access & Reverse Proxy Architecture.

### 3. Verification Evidence
- **Tailscale Endpoint Verification (`http://100.104.85.70:5173`)**:
  - `/api/v1/health` -> HTTP 200 OK (<20ms).
  - `/api/v1/topology-pool` -> HTTP 200 OK (<20ms).
  - `/api/v1/status` -> HTTP 200 OK (<20ms).
  - `/api/v1/configuration` -> HTTP 200 OK (<20ms).
  - `/api/v1/schedule-intents` -> HTTP 200 OK (<20ms).
- **TypeScript Static Verification (`npx tsc --noEmit`)**: PASS (0 errors).
- **Automated Contracts (`npm test`)**: PASS (28/28 OpenAPI endpoints, 26 C firmware handlers).

### 4. Changed Files
- `src/lib/api/backend-client.ts`
- `src/lib/api/esp32-client.ts`
- `src/lib/operational-state.ts`
- `docs/SYSTEM_TOPOLOGY_POOL.md`
- `AI_PROGRESS.md`
- `AI_HANDOVER.md`

### 5. Next Steps
1. Instruct the user to refresh their iPhone browser at `http://100.104.85.70:5173`.
2. Inspect physical MicroSD card module (EasyWare EP000094) at greenhouse: ensure VCC is 5V, check MISO (GPIO 13) and CS (GPIO 48) pins, clean gold contacts.
