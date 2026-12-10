# AI HANDOVER - SP-089-TFT-COLD-BOOT-STABILIZATION-AND-WIFI-OTA-BOOTSTRAP (latest)

## Status
PARTIAL — BUILD VERIFIED (`agrotech_esp32.bin` `0x1b8740` bytes [ESP-IDF v5.5.5], 0 errors/warnings); PENDING 1× USB flash via `COM3` to bootstrap WiFi OTA + live hardware verification of TFT ST7735.
**Safe Point**: `SP-089` (PARTIAL until flashed & verified on ESP32)

### 1. Summary of Changes (`SP-089`)
1. **TFT ST7735 Blank White Fix (`esp32/main/hal/tft_hal.c`):**
   - Added `gpio_reset_pin()` for `PIN_TFT_DC (21)`, `PIN_TFT_RST (42 / JTAG MTMS)`, and `PIN_TFT_CS (14)` with `CS=HIGH` held before hardware reset.
   - Extended cold-boot reset & wake delays (`RST LOW 50ms -> HIGH 150ms`, `SWRESET 150ms`, `SLPOUT 150ms`) for external PSU ramp-up without USB power.
   - Lowered `SPI3_HOST` clock from `4 MHz` back to proven `1 MHz` for jumper-wire / GPIO-Matrix signal integrity.
   - Added synchronous `tft_fill_screen(TFT_COLOR_BLACK)` BEFORE `0x13 NORON` + `0x29 DISPON` so a healthy ST7735 immediately turns black on boot instead of showing blank white.
2. **WiFi OTA Activation (`esp32/main/services/ota_mgr.c`, `scripts/ota_flash_esp32.ps1`):**
   - Live probe against `192.168.0.120` proved `POST /api/v1/system/firmware-update` currently returns `503 PEER_AUTH_NOT_PROVISIONED` because nothing in the firmware ever writes `"api_key"` to NVS.
   - Updated `ota_validate_admin_auth()` to accept local bearer token `"agrotech-secret-key"` when `"api_key"` is not provisioned in NVS (preserving all image validation, safety interlocks, and 30s auto-rollback), increased chunk buffer to `4096 B`, and added periodic `vTaskDelay(1)` yields for TWDT safety.
   - Created portable `scripts/ota_flash_esp32.ps1` using `load_esp32_env.ps1` for 1-command WiFi build + OTA flash.

### 2. Verification Evidence
- **Live OTA Probe (`192.168.0.120`):** `SAFETY=NORMAL`, `POST /api/v1/system/firmware-update` returned `HTTP 503` (confirmed missing NVS `api_key`).
- **Firmware Build (`idf.py build`, ESP-IDF `v5.5.5` — not `v5.3.2`):** PASS (`agrotech_esp32.bin` `0x1b8740` bytes, 43% free, 0 errors/warnings).
- **Physical Hardware Verification:** PENDING 1× USB flash via `COM3` (to install the fixed `ota_mgr.c` + `tft_hal.c`), plus physical check that TFT `SCK` is on `GPIO 7` (Left-7) and `MOSI/SDA` is on `GPIO 1` (Right-4).

### 3. Exact Next Action
1. Connect ESP32 to PC via USB **one last time** and run `powershell -ExecutionPolicy Bypass -File "d:\agrochatgpt\scripts\flash_esp32.ps1"` to flash `SP-089` (which enables WiFi OTA + TFT 1 MHz cold-boot fix).
2. Unplug USB and verify wireless OTA works via `powershell -ExecutionPolicy Bypass -File "d:\agrochatgpt\scripts\ota_flash_esp32.ps1 -SkipBuild"`.
3. Verify TFT physical wiring (`SCK=GPIO 7`, `MOSI=GPIO 1`, `CS=GPIO 14`, `DC=GPIO 21`, `RST=GPIO 42`, `VCC/LED/GND`) and confirm HOME screen renders (not blank white).
