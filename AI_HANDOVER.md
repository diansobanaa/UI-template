# AI HANDOVER - SP-099-WEBSOCKET-ZOMBIE-WATCHDOG-AND-EQUIPMENT-REALTIME-SYNC (latest)

## Status
COMPLETE & VERIFIED ON PHYSICAL HARDWARE (`COM3` + `192.168.0.160`) — Frontend Build PASS `1,859.55 kB`, `npm test` PASS, ESP32 Build & Flash `COM3` PASS `0x1bad00` bytes / 42% free [ESP-IDF `v5.5.5`], Live WebSocket ON/OFF Sync PASS.
**Safe Point**: `SP-099`

### 1. Summary of Changes (`SP-099`)
- **`src/lib/api/telemetry-stream.ts`:**
  - Added 5s watchdog detecting zombie/half-open WebSockets (`> 22s` without a frame after ESP32 reboot/flash) → calls `forceReconnect()` + `refreshCurrentSnapshot()`, keeps actuator state refreshed while reconnecting, and resyncs immediately on tab `visibilitychange` or `agrotech:esp32-endpoint-changed`.
- **`src/lib/api/esp32-client.ts` & `src/lib/api/backend-client.ts`:**
  - Aligned `createTelemetryWebSocket()` to fall back to `getActiveBootstrapIp()` identically to REST `this.path()`, and emit `agrotech:esp32-endpoint-changed` whenever `setActiveEsp32Endpoint()` updates the controller URL.
- **`src/app/equipment/page.tsx`:**
  - Subscribed to `telemetryStreamManager` so `/equipment` hardware badges (`ghLighting`, `wellPump`, `blowerFan`, etc.) update in real time instead of waiting 10s.
- **`esp32/main/http/api_telemetry_handlers.c`:**
  - Raised `client_fds[12]` (`max_clients = 12`) to match `http_server.c` `config.max_open_sockets = 12` and raised `MAX_WS_CLIENTS` from `4` to `6`.

### 2. Verification Evidence
- **Frontend Build (`npm run build`):** PASS (`dist/index.html` `1,859.55 kB`, 0 TypeScript errors).
- **E2E Contract Test (`npm test`):** PASS (28 OpenAPI endpoints, 26 ESP32 handlers).
- **ESP32 Build & Flash (`scripts/flash_esp32.ps1 -Port COM3`, ESP-IDF `v5.5.5`):** PASS (`agrotech_esp32.bin` `0x1bad00` bytes, 42% free).
- **Live Hardware WebSocket Test (`192.168.0.160`):** PASS (`WS INIT` → `WS ON True/True` → `WS OFF False/False`).

### 3. Next Action
- Hard-refresh the Web UI tab (`Ctrl+F5`) once to load the updated `telemetry-stream.ts` watchdog code, then test Button 3 (`GPIO 46`) on `/greenhouse/[ghId]` and `/equipment`. If still not updating on a specific page, note which URL/route is open in the browser so we can inspect that exact view.
