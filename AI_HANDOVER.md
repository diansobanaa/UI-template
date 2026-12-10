# AI HANDOVER - SP-091-MICROSD-WARM-RESET-CMD0-PREAMBLE (latest)

## Status
COMPLETE & VERIFIED ON PHYSICAL HARDWARE (Build & Flash `COM3` PASS `0x1b8860` bytes [ESP-IDF v5.5.5], Live COM3 Warm-Reset Verification PASS: MicroSD mounted cleanly on `attempt 1/2` with zero `0x102` errors).
**Safe Point**: `SP-091`

### 1. Summary of Changes (`SP-091` + `SP-090`)
- **`esp32/main/hal/microsd_hal.c` (`SP-091`):** Lowered `s_dummy_clk_dev` clock from `1 MHz` to `400 kHz` (per SD SPI init spec) and added a `CMD0 (GO_IDLE_STATE)` + 80-clock preamble before `esp_vfs_fat_sdspi_mount()` so warm resets cleanly idle the EasyWare EP000094 card before `attempt 1/2`.
- **`esp32/main/hal/tft_hal.c` (`SP-090`):** Added post-boot (~8s) ST7735 auto-recovery re-init, soft-wake (`0x11`/`0x13`/`0x29`) on screen switch, and 2s refresh cadence.

### 2. Verification Evidence
- **Build & Flash (`flash_esp32.ps1`, `COM3`, ESP-IDF `v5.5.5` — not `v5.3.2`):** PASS (`agrotech_esp32.bin` `0x1b8860` bytes, 43% free).
- **Live `COM3` Warm-Reset Boot Log:**
  - `MicroSD mount attempt 1/2 (freq: 1000 kHz)...` → `MicroSD Card mounted successfully at /sdcard (Name: SD, Capacity: 7431 MB / 7 GB)` (**201 ms**, **0 `0x102` errors**).
  - `Phase C MicroSD warm-up R/W check: PASS (TEST_A_MOUNT: PASS; TEST_B_VERIFY: PASS; TEST_C_VERIFY: PASS)`.
  - `TFT_HAL`: `SPI3_HOST` initialized & rendered screen 0 with 0 SPI errors.

### 3. Next Action
- Resolve physical TFT power rail (`VCC` 3V vs 5V LDO `U1` and `LED` backlight pulling 5V rail down to `3.2V`) so the ST7735 panel exits blank-white power brownout.
