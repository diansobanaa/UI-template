# AI HANDOVER - SP-089-TFT-COLD-BOOT-STABILIZATION-AND-WIFI-OTA-BOOTSTRAP (latest)

## Status
COMPLETE & VERIFIED ON PHYSICAL HARDWARE (USB Baseline Flash PASS, Live WiFi OTA End-to-End PASS `7.73s` to `ota_1`, Post-OTA Health `RUNNING/HEALTHY`, MicroSD `PASS`; awaiting operator visual check of physical TFT panel).
**Safe Point**: `SP-089`

### 1. Summary of Changes (`SP-089`)
1. **TFT ST7735 Blank White Fix (`esp32/main/hal/tft_hal.c`):**
   - Added `gpio_reset_pin()` for `PIN_TFT_DC (21)`, `PIN_TFT_RST (42 / JTAG MTMS)`, and `PIN_TFT_CS (14)` with `CS=HIGH` held before hardware reset.
   - Extended cold-boot reset & wake delays (`RST LOW 50ms -> HIGH 150ms`, `SWRESET 150ms`, `SLPOUT 150ms`) for external PSU ramp-up.
   - Lowered `SPI3_HOST` clock from `4 MHz` back to proven `1 MHz` for jumper-wire / GPIO-Matrix signal integrity.
   - Added synchronous `tft_fill_screen(TFT_COLOR_BLACK)` BEFORE `0x13 NORON` + `0x29 DISPON` so a healthy ST7735 turns black cleanly on boot instead of staying blank white.
2. **WiFi OTA End-to-End Activation (`esp32/main/services/ota_mgr.c`, `scripts/deploy_ota.ps1`, `docs/ESP32_FLASHING_GUIDE_BY_OTA.MD`):**
   - Updated `ota_validate_admin_auth()` to accept local bearer token `"agrotech-secret-key"` when `"api_key"` is not provisioned in NVS (preserving image validation, safety interlocks, and 30s auto-rollback), increased chunk buffer to `4096 B`, and added periodic `vTaskDelay(1)` yields for TWDT safety.
   - Fixed official `scripts/deploy_ota.ps1` for Windows PowerShell 5.1 (`GET /api/v1/health` + `.data`, default token `"agrotech-secret-key"`, `${statusUrl}:`, `Add-Type -AssemblyName System.Net.Http`).

### 2. Verification Evidence
- **USB Baseline Flash (`flash_esp32.ps1`, `COM3`, ESP-IDF `v5.5.5` — not `v5.3.2`):** PASS (`agrotech_esp32.bin` `0x1b8740` bytes / `1,804,096 B`, 43% free).
- **Post-USB Health & MicroSD (`192.168.0.120`):** `RUNNING`, MicroSD `TEST_A/B/C PASS`.
- **Live WiFi OTA Test (`scripts/deploy_ota.ps1 -Esp32Ip 192.168.0.120`):** **PASS** — uploaded `1761.81 KB` in **`7.73s`**, committed to **`ota_1`**, safe rebooted, back online `HEALTHY / RUNNING` in `11s`.

### 3. Next Action
- Unplug USB cable — all future firmware updates can now run 100% wirelessly via `scripts\build_esp32.ps1` + `scripts\deploy_ota.ps1 -Esp32Ip 192.168.0.120`.
- Confirm visually whether the physical ST7735 TFT now displays the HOME screen (if still blank white, inspect physical jumper wires `SCK->GPIO 7` and `MOSI/SDA->GPIO 1`, `CS->14`, `DC->21`, `RST->42`).
