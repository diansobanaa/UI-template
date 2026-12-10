# AI HANDOVER - SP-092-FIX-MICROSD-DMA-CONST-AND-TFT-SLPOUT-TIMING (latest)

## Status
SOFTWARE FIX COMPLETE & FLASHED (`COM3`, `agrotech_esp32.bin` `0x1b87a0` bytes [ESP-IDF v5.5.5]); HARDWARE VERIFICATION PENDING EXTERNAL PERIPHERAL POWER/GROUND CHECK (`I2C scan = 0 devices`, `MicroSD = 0x107`).
**Safe Point**: `SP-092`

### 1. Summary of Changes (`SP-092`)
- **`esp32/main/hal/microsd_hal.c`:** Removed `const` from `DMA_ATTR static uint8_t cmd0_pkt[8]` so the SPI2 `CMD0` preamble buffer lives in internal DMA-capable SRAM rather than Flash `.rodata`.
- **`esp32/main/hal/tft_hal.c`:** Removed the `SP-090` `0x11` (SLPOUT) + `5 ms` soft-wake (violated ST7735 120 ms wait spec) and redundant post-boot re-init from `tft_screen_task`, returned `PIN_TFT_CS` ownership exclusively to the ESP-IDF `SPI3_HOST` driver, and restored clean 1s refresh cadence at `1 MHz`.

### 2. Verification Evidence
- **Build & Flash (`flash_esp32.ps1`, `COM3`, ESP-IDF `v5.5.5` — not `v5.3.2`):** PASS (`agrotech_esp32.bin` `0x1b87a0` bytes, 43% free).
- **Live `COM3` Boot Log:**
  - `I2C_BUS: I2C bus scan complete. Total devices detected: 0` (DS3231 `0x68` and SHT31 `0x44` both unresponsive despite zero I2C code changes since `SP-083`).
  - `MICROSD_HAL: attempt 1/2 & 2/2 failed (0x107)`.
  - `TFT_HAL: initialized successfully, Phase D first HOME frame complete: idle=1, tft_cs=1`.

### 3. Exact Next Action
- Measure `3.3V` and `5V` rails + common `GND` directly at the peripheral headers (DS3231/SHT31, MicroSD, TFT) with a multimeter, restore power/ground continuity to the peripheral board, reset ESP32, and re-verify I2C scan (`0x44`, `0x68`), MicroSD mount (`attempt 1/2`), and TFT HOME display.
