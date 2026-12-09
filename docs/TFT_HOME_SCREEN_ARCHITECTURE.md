# AgroTech TFT Screen Architecture (4-Screen Dual-GH Operational Views)

**Document Version:** 3.0.0  
**Target Hardware:** ESP32-S3 + Sitronix ST7735 1.8" TFT (128×160 portrait, dedicated `SPI3_HOST`: SCK=GPIO 7, MOSI=GPIO 1, CS=GPIO 14, DC=GPIO 21, RST=GPIO 42, 4 MHz)  
**Authority:** ESP32 Physical / Runtime Authority (`esp32/main/hal/tft_hal.c`)

---

## 1. Overview & Operational Role

The TFT ST7735 display serves as the direct physical glance interface on the AgroTech Greenhouse Controller cabinet. Every string and pill is mathematically pixel-aligned for the `128×160` portrait canvas (`5×7` ASCII font = `6 px/char`, `8 px` line height) with zero text overlap, zero right-edge clipping, and zero UTF-8 fallback glitches:

- **Screen 0 (`TFT_SCREEN_HOME` — 1/4): Overview, Sensors & Dual-GH Zone Strip**
  1. **Header (`Y=0..22`):** Green leaf icon + `AGRO`, compact ASCII Complex/GH tag (`C01|1GH` or `C01|2GH`, max 8 chars at `X=2..49` — zero collision with `STA` at `X=52`), WiFi icon + live status LED + `STA`/`AP`/`OFF`, Date (`DD Mon`), Live RTC Clock (`HH:MM:SS`, 1s tick).
  2. **Live Process Banner (`Y=24..55`):** Reflects actual controller priority state:
     - `E-STOP AKTIF` (`STOP` red pill)
     - `MIX GH1 [V1]` / `MIX GH2 [V2]` (`MIX` green pill + live phase & raw-water progress bar)
     - `KIRIM GH1 [P1]` / `KIRIM GH2 [P2]` / `KIRIM GH1+GH2` (`RUN` cyan pill)
     - `WELL PUMP ON` (`RUN` yellow pill)
     - `SISTEM: IDLE` / `Siap Otomatis` (`RDY` pill)
  3. **4 Environmental Sensor Cards (`Y=59..100`):**
     - Col 1: Air Temp GH 1 (`GY-SHT31 0x44`, `XX.X C`)
     - Col 2: Air Humidity GH 1 (`GY-SHT31 0x44`, `XX.X %`)
     - Col 3: Ambient Light (`BH1750 0x23/0x5C`, `XXXX lx`)
     - Col 4: Water Temp (`DS18B20`, `XX.X C`)
  4. **Dual-GH Zone Strip (`Y=104..141`):**
     - **GH 1 Row (`Y=104..121`):** `GH1` + Float pill (`F:OK`/`F:DR`, GPIO 10) + Fertigation Pump pill (`P1`, PCF8574 P1) + Inlet Valve pill (`V1`, PCF8574 P6) + Shared Mixing Pump pill (`MX`, PCF8574 P3).
     - **GH 2 Row (`Y=124..141`):** `GH2` + Float pill (`F:OK`/`F:DR`, GPIO 2) + Fertigation Pump pill (`P2`, PCF8574 P2) + Inlet Valve pill (`V2`, PCF8574 P7) + SHT31 `0x45` online badge (`45`/`--`).
  5. **Status Footer (`Y=144..159`):** Safety state (`SAFE` / `TAMPER` / `E-STOP`), MicroSD mount status (`SD:OK` / `SD:--`), and page badge `[1/4]>`.

- **Screen 1 (`TFT_SCREEN_OPERATIONS` — 2/4): Daily Stats, 2×3 Dual-GH Actuator Matrix & 24h Schedule**
  1. **Fertigation Today & Target Cards (`Y=1..35`):** Left card (`Fertig.`, `X kali`, `XXX liter`), Right card (`Target`, `600 liter` + progress bar & `%`).
  2. **Actuator State Matrix (`Y=39..95`, 2 rows × 3 columns, `W=41`, `H=27`):**
     - 3-char top titles (`WEL`, `FRT`, `DSA`, `DSB`, `FAN`, `VLV`) at `x+9..25` with zero overlap against `[ON]`/`[OF]` badge at `x+27..39`.
     - **Tile 1 (`WEL`):** Well Pump (`P0`) + raw flow rate (`%3.0fL`) + signal bars.
     - **Tile 2 (`FRT`):** Dual mini-pills `[P1]` (`PCF8574 P1`) and `[P2]` (`PCF8574 P2`).
     - **Tile 3 (`DSA`):** Nutrient Dosing A (`GPIO 5`, `DOSE`/`IDLE`).
     - **Tile 4 (`DSB`):** Nutrient Dosing B (`GPIO 6`, `DOSE`/`IDLE`).
     - **Tile 5 (`FAN`):** Blower Fan (`PCF8574 P5`, `RUN`/`AUTO`).
     - **Tile 6 (`VLV`):** Solenoid Inlet Valves Option A — dual mini-pills `[V1]` (`PCF8574 P6`) and `[V2]` (`PCF8574 P7`).
  3. **Next Schedule Card (`Y=99..121`):** `NEXT` + GH ID truncated to `%.7s` + `HH:MM` + live phase/countdown.
  4. **24-Hour Schedule Timeline (`Y=125..158`):** `Jadwal` + next GH (`%.5s HH:MM`), 118px color-coded timeline bar, moving red current-time marker pin, and `06:00` / `12:00` / `18:00` milestones.

- **Screen 2 (`TFT_SCREEN_DOSING_QUEUE` — 3/4): Complex Serial Dosing Queue**
  1. **Header (`Y=0..22`):** `DOSING QUEUE` + `[SERIAL]` (`X=78..125`, zero clipping).
  2. **Active Batch Card (`Y=24..89`):** Truncated GH ID (`%.7s`), active inlet valve tag (`V1` or `V2`), runtime state (`%.8s`), raw water meter (`actual/target ml`), progress bar with 20% threshold notch, and active channel status. Dynamic body clears cleanly on updates.
  3. **Complex Waiting Queue Card (`Y=95..141`):** FIFO queue head (`1.%.7s [%.5s]`), total batch count, and `FIFO Serial+Valve` interlock label.
  4. **Footer (`Y=144..159`):** `[BTN1] SCREEN 3/4`.

- **Screen 3 (`TFT_SCREEN_DIAGNOSTICS` — 4/4): System, Network & Multi-GH Health**
  1. **Header (`Y=0..20`):** Compact blue header `SYSTEM & MULTI-GH`.
  2. **Network & Clock Block (`Y=24..67`, 11px pitch):** `NET` (`STA ONLINE`/`AP SETUP`), `IP` (IPv4), `AP` (SSID truncated to 15 chars), `CLK` (`MM-DD HH:MM:SS`).
  3. **Dual-GH & Bus Health Block (`Y=73..133`, 13px pitch):**
     - `GH1:` `GY-SHT31 0x44` temp/RH + `F:OK`/`F:DR` (GPIO 10)
     - `GH2:` `GY-SHT31 0x45` temp/RH + `F:OK`/`F:DR` (GPIO 2)
     - `PCF:` `0x20 OK`/`--` + `SD:OK`/`--`
     - `MIX:` `P3:ON`/`OFF` + active inlet valve `V:V1`/`V2`/`--`
     - `SAF:` `SAFE (OK)` / `TAMPER OPEN` / `E-STOP LOCK`
  4. **Footer (`Y=144..159`):** `[BTN1] SCREEN 4/4`.

---

## 2. Screen Navigation Carousel

Physical **Button 1** (`GPIO 0` / `PIN_BTN_MODE`) cycles sequentially through all 4 screens:

```text
[Screen 0: Home / Sensors / Dual-GH Zones] (1/4)  <── (Default Boot Screen)
         │  (Press Button 1)
         ▼
[Screen 1: Operations / 2x3 Actuator Matrix / 24h Schedule] (2/4)
         │  (Press Button 1)
         ▼
[Screen 2: Complex Serial Dosing Queue] (3/4)
         │  (Press Button 1)
         ▼
[Screen 3: System, Network & Multi-GH Diagnostics] (4/4)
         │  (Press Button 1)
         ▼
(Cycles back to Screen 0)
```

---

## 3. Performance & Bus Isolation Guarantees

1. **Dedicated `SPI3_HOST` (4 MHz, write-only):** Completely isolated from MicroSD (`SPI2_HOST`, `CS=16`), eliminating all shared-bus contention and `0x107` timeouts.
2. **Dedicated FreeRTOS Task (`tft_screen_task`):** 1s refresh cadence with immediate notification wake-up on button press.
3. **Zero Dynamic Memory Allocation:** No `malloc` or `cJSON` in the render loop.
4. **Differential Dynamic Update:** Only dynamic values/pills redraw on 1s ticks, preventing flicker.

---

## 4. Authoritative Sensor & Schedule Data Paths

- **Air Temp & Humidity (GH 1 & GH 2):** Dual I2C **GY-SHT31 (Sensirion SHT31-D)** on `I2C_NUM_0` (`GPIO 8 SDA`, `GPIO 9 SCL`):
  - **GH 1 (`0x44`, `ADR`→GND/NC):** Displayed on Screen 0 sensor cards (Col 1 & Col 2) and Screen 3 `GH1:` row.
  - **GH 2 (`0x45`, `ADR`→VCC 3.3V):** Displayed on Screen 0 `GH2` zone badge (`45`/`--`) and Screen 3 `GH2:` row. Shows `--.-C --%` cleanly when standby without false errors.
- **Next Fertigasi Schedule (Screen 1):** Authoritative read-only snapshot from `scheduler_get_next_occurrence()` (`s_today_occurrences`).
