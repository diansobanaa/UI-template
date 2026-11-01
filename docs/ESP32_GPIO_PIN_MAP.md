# ESP32-S3-WROOM-1-N16R8 MASTER GPIO PIN MAP

**Document Role:** Hardware Pin Allocation & Header Breakdown  
**Target Board:** ESP32-S3-WROOM-1-N16R8 (16MB Octal Flash, 8MB Octal PSRAM)  
**Board Layout:** Dual 22-Pin Headers (Left 22-Pin, Right 22-Pin), Dual USB-C ("COM" UART and "USB" Native)  
**Parent Contract:** [HARDWARE_WIRING_MAP.md](file:///d:/template/docs/HARDWARE_WIRING_MAP.md) (Canonical Hardware Wiring Contract)  
**Status:** **AUTHORITATIVE GPIO REGISTRY**

---

## 1. Complete ESP32 GPIO 0-48 Allocation Table

The following table accounts for every GPIO (0 to 48) on the ESP32-S3-WROOM-1-N16R8 board:

| ESP32 Header | GPIO | Function | Component | Interface | Direction / Logic | Electrical Status | Notes & Constraints |
|:---|:---:|:---|:---|:---|:---:|:---:|:---|
| **Right-14** | **0** | TFT Display Switch | Push Button / BOOT | GPIO Digital In | Input (Active-LOW) | ACCEPTABLE WITH CAVEAT | Cycles ST7735 display screen. Strapping pin: must be HIGH (released) at boot. |
| **Right-4** | **1** | Greenhouse Temp & Humidity Data | Sensor DHT22 / AM2302 | Single-Wire Bus | Bi-directional (Digital In) | VERIFIED SAFE | Migrated from physically fried GPIO 41. Clean native GPIO 1. Measures air temp (-40°C to +80°C) and RH (0–100%). Non-blocking 3s sample cadence. |
| **Right-5** | **2** | *Liberated Clean GPIO Spare* | Header / Spare | GPIO Digital | I/O | VERIFIED SAFE | Formerly Relay Ch 2 (Distribution Pump, now on PCF8574 P1). Available for future expansion. |
| **Left-13** | **3** | *RESERVED: JTAG / Boot* | SoC Internal | JTAG / Strapping | N/A | **DO NOT USE (STRAPPING)** | Strapping pin. Interferes with JTAG & boot if connected. |
| **Left-4** | **4** | Raw Submersible Pump 1 Trigger | MOSFET Module #1 | GPIO Digital Out | Output (Active-HIGH) | VERIFIED SAFE | Standard clean GPIO. Controls 12V DC Raw Submersible Pump 1 via N-channel MOSFET module. High = ON, Low = OFF. Safe boot default = LOW. |
| **Left-5** | **5** | Dosing Pump A Trigger | MOSFET Module #2 | GPIO Digital Out | Output (Active-HIGH) | VERIFIED SAFE | Standard clean GPIO. Controls 12V DC Dosing Pump A (Nutrient) via N-channel MOSFET module. High = ON, Low = OFF. Safe boot default = LOW. |
| **Left-6** | **6** | Dosing Pump B Trigger | MOSFET Module #3 | GPIO Digital Out | Output (Active-HIGH) | VERIFIED SAFE | Standard clean GPIO. Controls 12V DC Dosing Pump B (pH/Buffer) via N-channel MOSFET module. High = ON, Low = OFF. Safe boot default = LOW. |
| **Left-7** | **7** | Greenhouse Blower Fan Output | MOSFET Module #4 | GPIO Digital Out | Output (Active-HIGH) | VERIFIED SAFE (DEFERRED HARDWARE) | Dedicated Greenhouse Blower Fan output (GPIO 7). Gate trigger for N-channel MOSFET module. High = ON, Low = OFF. Safe boot default = LOW (OFF). Note: Physical blower fan hardware is not installed yet; GPIO is fully integrated in firmware/API/UI and solder-ready. |
| **Left-12** | **8** | I2C SDA (Data) | RTC DS3231 / PCF8574 / BH1750 | I2C Bus | Bi-directional | VERIFIED SAFE | Shared I2C Data line (+ 4.7kΩ pull-up to 3.3V). Hosts DS3231 (0x68), PCF8574 (0x20/0x38), and BH1750 Lux Sensor (0x23). Bus clock tuned to 25 kHz for noise immunity over 4m Cat6 extension. 9-clock recovery clears stuck slave SDA. |
| **Left-15** | **9** | I2C SCL (Clock) | RTC DS3231 / PCF8574 / BH1750 | I2C Bus | Output | VERIFIED SAFE | Shared I2C Clock line (+ 4.7kΩ pull-up to 3.3V). Hosts DS3231 (0x68), PCF8574 (0x20/0x38), and BH1750 Lux Sensor (0x23). Bus clock tuned to 25 kHz. Auto-retry on PCF8574 ensures actuator switching reliability. |
| **Left-16** | **10** | Lower Float Switch | Stainless Float Switch | Digital Input | Input (1=OK, 0=DRY) | **VERIFIED SAFE (SAFETY AUTHORITY)** | Dedicated clean pin for dry-run cavitation protection. Reassigned from liberated Relay Ch 3 pin. Logika: 1=OK (mengapung/terbuka), 0=DRY (air habis/kontak GND). |
| **Left-17** | **11** | Shared SPI SCK | TFT ST7735 & MicroSD | SPI Clock | Output | VERIFIED SAFE | Shared SPI2_HOST clock for TFT display and MicroSD Card Module. |
| **Left-18** | **12** | Shared SPI MOSI | TFT ST7735 & MicroSD | SPI Master Out | Output | VERIFIED SAFE | Shared SPI2_HOST data out for TFT display and MicroSD Card Module. |
| **Left-19** | **13** | Shared SPI MISO | MicroSD Card Module | SPI Master In | Input | VERIFIED SAFE | Shared SPI2_HOST data in from MicroSD Card Module (EasyWare EP000094). |
| **Left-20** | **14** | TFT Chip Select | TFT ST7735 Display | SPI Chip Select | Output (Active-LOW) | VERIFIED SAFE | Dedicated SPI CS for 1.8" TFT display controller. |
| **Left-8** | **15** | Flow Pulse Raw Water | Sensor ZJ-B1 (DN15) | Pulse Counter | Input (Interrupt) | VERIFIED SAFE (CALIBRATION REQUIRED) | 5V Hall sensor signal level-shifted to 3.3V. Transfer line: Raw Water → Mixing Tank. Completion criterion. Calibration factor unverified. |
| **Left-9** | **16** | *Liberated Clean GPIO Spare* | Header / Spare | GPIO Digital | I/O | VERIFIED SAFE | Formerly FS400A flow meter. Available for future expansion. |
| **Left-10** | **17** | 1-Wire Temperature Data | Sensor DS18B20 | 1-Wire Bus | Bi-directional | VERIFIED SAFE | Dedicated 1-Wire bus with mandatory 4.7kΩ pull-up to 3.3V. |
| **Left-11** | **18** | Active Alarm Buzzer Trigger | MOSFET Module #5 | GPIO Digital Out | Output (Active-HIGH) | VERIFIED SAFE (MOSFET ISOLATED) | Standard clean GPIO. Gate trigger for N-channel MOSFET module driving 5V DC active buzzer (~30mA). Safely isolates ESP32 GPIO from load current. |
| **Right-20** | **19** | *RESERVED: Native USB D-* | USB-C "USB" Port | USB OTG / JTAG | N/A | **DO NOT USE (USB PHY)** | Hardwired to onboard native USB connector. |
| **Right-19** | **20** | *RESERVED: Native USB D+* | USB-C "USB" Port | USB OTG / JTAG | N/A | **DO NOT USE (USB PHY)** | Hardwired to onboard native USB connector. |
| **Right-18** | **21** | TFT Command / Data (DC) | TFT ST7735 Display | Control Signal | Output (H=Data, L=Cmd)| VERIFIED SAFE | Dedicated DC selector line for ST7735 display controller. |
| **N/A** | **22-25**| *NON-EXISTENT SILICON* | None | N/A | N/A | **NON-EXISTENT** | GPIO 22–25 do not exist in ESP32-S3 silicon. |
| **N/A** | **26-34**| *RESERVED: Flash & PSRAM* | Internal RF Shield | Octal SPI Bus | N/A | **FATAL (INTERNAL MEMORY)**| Connected internally to Octal Flash & PSRAM chips. |
| **Right-13** | **35** | *RESERVED: Octal PSRAM IO6*| Internal PSRAM | Octal Bus IO6 | N/A | **FATAL (DO NOT TOUCH)** | Exposed on pin header, but touching crashes Octal PSRAM! |
| **Right-12** | **36** | *RESERVED: Octal PSRAM IO7*| Internal PSRAM | Octal Bus IO7 | N/A | **FATAL (DO NOT TOUCH)** | Exposed on pin header, but touching crashes Octal PSRAM! |
| **Right-11** | **37** | *RESERVED: Octal PSRAM DQS*| Internal PSRAM | Octal Bus DQS | N/A | **FATAL (DO NOT TOUCH)** | Exposed on pin header, but touching crashes Octal PSRAM! |
| **Right-10** | **38** | *RESERVED: Onboard WS2812 RGB (v1.1+)*| Onboard RGB LED | LED Data (DIN) | Output (RMT) | RESERVED / NOT FOR FLOATS | Tied internally to WS2812 DIN on DevKitC-1 v1.1. Incompatible with weak internal pull-up. |
| **Right-9** | **39** | Manual Well Pump Toggle | Push Button | Digital Input | Input (Active-LOW) | VERIFIED SAFE | Manual toggle for Well Pump with 5-minute auto-off timer & float switch interlock. |
| **Right-8** | **40** | *Liberated Clean GPIO Spare* | Header / Spare | GPIO Digital | I/O | VERIFIED SAFE | Formerly Relay Ch 4 (Mixing Pond Pumps, now on PCF8574 P3). Available for future expansion. |
| **Right-7** | **41** | **FATAL FORBIDDEN (PHYSICALLY DAMAGED)** | Defective Silicon / Header | N/A | High-Z | **BROKEN HARDWARE** | Physically fried due to reverse polarity / overvoltage. Do NOT connect any peripheral. Permanently abandoned in firmware. |
| **Right-6** | **42** | TFT Hardware Reset | TFT ST7735 Display | Control Signal | Output (Active-LOW) | VERIFIED SAFE | Dedicated reset line for ST7735 display controller. |
| **Right-2** | **43** | *RESERVED: UART0 TXD* | USB-UART Bridge | Console UART | Output | **RESERVED (CONSOLE COM)** | Flashing and real-time monitoring console (COM3). |
| **Right-3** | **44** | *RESERVED: UART0 RXD* | USB-UART Bridge | Console UART | Input | **RESERVED (CONSOLE COM)** | Flashing and real-time monitoring console (COM3). |
| **Right-15** | **45** | *RESERVED: Strapping VDD* | SoC Internal | Strapping (VDD_SPI)| N/A | **FATAL (DO NOT USE)** | Pulling HIGH drops Flash voltage to 1.8V, bricking boot. |
| **Left-14** | **46** | Greenhouse Lighting Manual Toggle | Push Button / Momentary | GPIO Digital In | Input (Active-LOW) | VERIFIED SAFE (PULL-UP) | Physical momentary toggle button for Greenhouse Lighting. Configured with internal pull-up (reads HIGH when released). Pressing connects to GND (LOW). Safe at boot (HIGH = normal ROM log). Debounced in firmware. Routes to central actuator_hal_request entry point. |
| **Right-17** | **47** | **Anti-Theft Tamper Loop** | Physical Pump Chassis / Cable Loop | Digital Input | Input (Active-HIGH trip) | **VERIFIED SAFE (SECURITY)** | Closed loop to GND through pump cable/chassis. Cut/open = 1, triggers Supervised Tamper Warning ("PERIKSA POMPA") + buzzer alert without global shutdown. Uses Latching Alarm mechanism: remains latched even after reconnection until operator performs Acknowledge & Close via UI/API. |
| **Right-16** | **48** | MicroSD Chip Select | MicroSD Card Module (EasyWare EP000094) | SPI Chip Select | Output (Active-LOW) | ACCEPTABLE WITH CAVEAT | Dedicated MicroSD CS line. Caveat: Drives onboard WS2812 DIN line. Firmware explicitly clears WS2812 (RGB=0,0,0) at boot and after SPI mount probes to prevent persistent white illumination. |

---

## 2. Physical Header Pinout Layout

### Left 22-Pin Header
```text
Pin 1 : 3V3 (Power Output)
Pin 2 : 3V3 (Power Output)
Pin 3 : RST / EN (Chip Reset)
Pin 4 : GPIO4  -> Raw Submersible Pump 1 (MOSFET #1)
Pin 5 : GPIO5  -> Dosing Pump A (MOSFET #2)
Pin 6 : GPIO6  -> Dosing Pump B (MOSFET #3)
Pin 7 : GPIO7  -> Greenhouse Blower Fan Output (MOSFET #4 Gate, Active-HIGH)
Pin 8 : GPIO15 -> Raw Water Flow Meter ZJ-B1 (Transfer to Mixing Tank)
Pin 9 : GPIO16 -> [Liberated Clean GPIO Spare (Formerly FS400A)]
Pin 10: GPIO17 -> Temperature Sensor DS18B20 (1-Wire)
Pin 11: GPIO18 -> Active Alarm Buzzer (MOSFET #5)
Pin 12: GPIO8  -> I2C SDA (DS3231 RTC, PCF8574, BH1750 Lux Sensor)
Pin 13: GPIO3  -> [FORBIDDEN: Strapping JTAG]
Pin 14: GPIO46 -> Greenhouse Lighting Manual Toggle Button (Active-LOW, Internal Pull-Up)
Pin 15: GPIO9  -> I2C SCL (DS3231 RTC, PCF8574, BH1750 Lux Sensor)
Pin 16: GPIO10 -> Lower Float Switch (Dry-Run Cavitation Safety Interlock)
Pin 17: GPIO11 -> Shared SPI SCK (TFT & MicroSD)
Pin 18: GPIO12 -> Shared SPI MOSI (TFT & MicroSD)
Pin 19: GPIO13 -> Shared SPI MISO (MicroSD Adapter EasyWare EP000094)
Pin 20: GPIO14 -> TFT Display CS
Pin 21: 5V (VBUS / Vin Power Input)
Pin 22: GND (Common Signal Ground)
```

### Right 22-Pin Header
```text
Pin 1 : GND (Common Signal Ground)
Pin 2 : GPIO43 / TXD0 -> [RESERVED: UART0 Console TX]
Pin 3 : GPIO44 / RXD0 -> [RESERVED: UART0 Console RX]
Pin 4 : GPIO1  -> DHT22 / AM2302 Temp & Humidity Sensor Data In (Migrated from fried GPIO 41)
Pin 5 : GPIO2  -> [Liberated Clean GPIO Spare (Formerly Relay Ch 2)]
Pin 6 : GPIO42 -> TFT Display RESET
Pin 7 : GPIO41 -> [FATAL FORBIDDEN: Physically Fried Silicon]
Pin 8 : GPIO40 -> [Liberated Clean GPIO Spare (Formerly Relay Ch 4)]
Pin 9 : GPIO39 -> Manual Well Pump Toggle (5-Min Auto-Shutoff)
Pin 10: GPIO38 -> [RESERVED: Onboard WS2812 RGB LED DIN (DevKitC-1 v1.1)]
Pin 11: GPIO37 -> [FATAL DO NOT TOUCH: Octal PSRAM DQS]
Pin 12: GPIO36 -> [FATAL DO NOT TOUCH: Octal PSRAM IO7]
Pin 13: GPIO35 -> [FATAL DO NOT TOUCH: Octal PSRAM IO6]
Pin 14: GPIO0  -> TFT Display Screen Switch (BOOT Strapping Caveat)
Pin 15: GPIO45 -> [FATAL DO NOT TOUCH: Strapping VDD_SPI]
Pin 16: GPIO48 -> MicroSD Adapter CS (EasyWare Part#: EP000094, WS2812 RGB LED Caveat)
Pin 17: GPIO47 -> Anti-Theft Tamper Loop (Pump Security Interlock)
Pin 18: GPIO21 -> TFT Display DC / A0
Pin 19: GPIO20 -> [RESERVED: Native USB D+]
Pin 20: GPIO19 -> [RESERVED: Native USB D-]
Pin 21: GND (Common Signal Ground)
Pin 22: GND (Common Signal Ground)
```

---

## 3. Summary of Reserved & Forbidden GPIOs

1. **Octal Memory Bus (GPIO 26–37):**
   - GPIO 26–34: Routed internally under RF shield.
   - GPIO 35, 36, 37: Broken out to Right Header pins 13, 12, 11. **NEVER CONNECT.** Connecting external wires causes bus capacitance, memory corruption, and instant boot panic.
2. **Strapping Pins (GPIO 3, 45, 46):**
   - GPIO 45 sets Flash voltage (`0`=3.3V, `1`=1.8V). Pulling HIGH destroys boot on 3.3V Flash.
   - GPIO 3 and 46 control ROM download and debug print modes.
3. **Dedicated System Pins (GPIO 19, 20, 43, 44):**
   - GPIO 19 & 20: Hardwired to native USB-C port.
   - GPIO 43 & 44: Hardwired to onboard CP2102/CH340 USB-to-UART bridge (COM port).
4. **Silicon Non-Existent Pins (GPIO 22, 23, 24, 25):**
   - Do not exist in ESP32-S3 silicon architecture.

---

## 4. Physical Panel Push Button Specifications

| Button Designation | ESP32 GPIO | Direction & Logic | Current Operational Role | Interlock & Timer Constraints |
|---|:---:|:---:|---|---|
| **Button 1 (`PIN_BTN_MODE`)** | **GPIO 0** | Input (Active-LOW, 0=Press) | **TFT Display Screen Switch**: Press cycles forward through ST7735 screens (Home/Overview $\to$ Sensors $\to$ Actuators $\to$ Network/Time). Disconnected from old Auto/Manual mode toggle. | Must remain OPEN/HIGH during chip reset/boot. |
| **Button 2 (`PIN_BTN_MANUAL_A`)** | **GPIO 39** | Input (Active-LOW, 0=Press) | **Manual Well Pump Toggle (5-Min Auto-Shutoff)**:<br>• *State 1 (OFF):* Turns Well Pump ON + starts 5-min non-blocking FreeRTOS timer.<br>• *State 2 (ON via button):* Turns Well Pump OFF immediately + cancels 5-min timer.<br>• *Timer Expiry:* Auto-turns Well Pump OFF after 5 minutes. | **SAFETY INTERLOCK:** Strictly blocked if Lower Float Switch is DRY (`PIN_IN_FLOAT_LOWER` = 1) or Emergency Stop is latched. |
| **Button 3 (`PIN_BTN_LIGHTING`)** | **GPIO 46** | Input (Active-LOW, 0=Press) | **Manual Greenhouse Lighting Toggle**:<br>• Momentary push button: Press triggers single toggle event (OFF $\to$ ON, or ON $\to$ OFF).<br>• Held button does not produce repeat toggles (debounced).<br>• Routes directly to central `actuator_hal_request(ACTUATOR_GH_LIGHT)`. | Configured with internal pull-up (HIGH when released). Safe at boot. Respects emergency stop and safety interlocks. |
| **Button 4 (RETIRED)** | **GPIO 41** | N/A | **RETIRED / BROKEN SILICON**: Physical push button disconnected, `button_hal` polling disabled (`PIN_BTN_RESERVED = -1`). Pin physically damaged by reverse polarity; abandoned. Environmental sensor DHT22 relocated to clean native **GPIO 1**. | Do not connect external wire. |

---

## 5. PCF8574 I2C I/O Expander Pin Allocation (Relay Offload)

Untuk membebaskan 4 pin native ESP32 (GPIO 1, 2, 10, 40), modul relay 4-channel dipindahkan secara otoritatif ke ekspander **PCF8574** (I2C address `0x20` pada bus I2C bersama GPIO 8 SDA / GPIO 9 SCL):

| Expander Pin | Register Bit | Relay Input | Komponen / Beban | Logika Kontrol | Active Shadow Byte | Status Verifikasi |
|:---:|:---:|:---:|:---|:---:|:---:|:---:|
| **P0** | Bit 0 | **IN1** | **Well Pump** (`pump_well`, Pompa Sumur 220V AC) | Active-LOW (0=ON) | `0xFE` (254) | **VERIFIED ON HARDWARE** |
| **P1** | Bit 1 | **IN2** | **Fertigate / Distribution Pump** (`pump_dist`, 220V AC) | Active-LOW (0=ON) | `0xFD` (253) | **VERIFIED ON HARDWARE** |
| **P2** | Bit 2 | **IN3** | **Greenhouse Lighting** (`gh_lighting`, Lampu 220V AC) | Active-LOW (0=ON) | `0xFB` (251) | **VERIFIED ON HARDWARE** |
| **P3** | Bit 3 | **IN4** | **Mixing Pond Pump** (`pump_mixing`, Pompa Sirkulasi 220V AC) | Active-LOW (0=ON) | `0xF7` (247) | **VERIFIED ON HARDWARE** |
| **P4..P7** | Bit 4..7 | N/A | Spare / Jalur Ekspansi Masa Depan | Safe Default HIGH | `0xFF` (All OFF) | **SPARE** |

*Safe Boot Guarantee:* PCF8574 secara default mengeluarkan level HIGH pada power-on reset, sehingga seluruh relay coil tetap dalam keadaan de-energized (OFF) saat ESP32 booting.

