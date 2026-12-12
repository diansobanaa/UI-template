# COMPONENT PIN MAP

**Document Role:** Component-Centric Physical Pin Breakdown  
**Target Hardware:** Physical Sensor, Display, Actuator, and Power Breakout Modules  
**Parent Contract:** [HARDWARE_WIRING_MAP.md](file:///d:/template/docs/HARDWARE_WIRING_MAP.md) (Canonical Hardware Wiring Contract)  
**Status:** **AUTHORITATIVE COMPONENT PIN REGISTRY**

---

## 1. Overview

This document specifies the exact mapping from the physical pins of each discrete module to the corresponding ESP32-S3 GPIO pin or power rail. Every pin is accompanied by its interface protocol, signal direction, active logic level, and verification status.

---

## 2. Component Pin Breakdown Tables

### 2.1. Real-Time Clock: DS3231 High-Precision I2C RTC Module
- **Physical Module:** 6-Pin I2C Breakout Board (ZS-042 / DS3231).
- **Status:** **ACTIVE CANONICAL RTC** (Replaces obsolete DS1302 3-wire module).
- **Firmware Status:** **VERIFIED READY** (Firmware driver `rtc_ds3231.c` integrated, tested, and active).

| Component | Physical Pin | Pin Function | ESP32 GPIO / Power Rail | Interface | Direction | Active Level | Status |
|:---|:---:|:---|:---|:---:|:---:|:---:|:---:|
| **DS3231 RTC** | **32K** | 32.768 kHz TCXO Output | *NC / NOT CONNECTED* | Clock Out | Output | Push-Pull | **NOT USED** |
| **DS3231 RTC** | **SQW** | Square Wave / Alarm Int | *NC / NOT CONNECTED* | Interrupt | Output | Active-LOW (OD) | **NOT USED** |
| **DS3231 RTC** | **SCL** | I2C Serial Clock | **ESP32 GPIO 9** (Left-15) | I2C Bus | Input (from MCU) | Clock (Max 400kHz) | **VERIFIED** |
| **DS3231 RTC** | **SDA** | I2C Serial Data | **ESP32 GPIO 8** (Left-12) | I2C Bus | Bi-directional | Open-Drain | **VERIFIED** |
| **DS3231 RTC** | **VCC** | Power Supply (3.3V) | **3.3V DC Rail** (ESP32 3V3) | DC Power | Power Input | 3.3V DC Nominal | **VERIFIED** |
| **DS3231 RTC** | **GND** | Ground | **ESP32 GND** (Left-22/Right-1)| Ground Return | Power Ground | 0V Reference | **VERIFIED** |

*Note: Powering the module from 3.3V DC matches ESP32 logic levels and eliminates battery overcharging hazard on boards with trickle-charge circuits.*

---

### 2.2. Display: 1.8" ST7735 SPI TFT Display (Front Header)
- **Physical Module:** 8-Pin Single-Row Header on front of 1.8" TFT board.
- **Resolution / Controller:** 128 × 160 pixels, Sitronix ST7735 controller.

| Component | Physical Pin | Pin Function | ESP32 GPIO / Power Rail | Interface | Direction | Active Level | Status |
|:---|:---:|:---|:---|:---:|:---:|:---:|:---:|
| **ST7735 TFT** | **LED** | Backlight Anode | **3.3V DC Rail** | DC Power | Power Input | 3.3V Constant ON | **VERIFIED** |
| **ST7735 TFT** | **SCK** | Dedicated SPI3 Clock (1 MHz) | **ESP32 GPIO 7** (Left-7) | SPI3 Clock | Input (from MCU) | SPI Mode 0 (Rising) | **VERIFIED** |
| **ST7735 TFT** | **SDA** | Dedicated SPI3 Master Out (MOSI) | **ESP32 GPIO 1** (Right-4) | SPI3 MOSI | Input (from MCU) | Serial Data | **VERIFIED** |
| **ST7735 TFT** | **A0** | Data / Command Select | **ESP32 GPIO 21** (Right-18) | Control Line | Input (from MCU) | High=Data, Low=Cmd | **VERIFIED** |
| **ST7735 TFT** | **RESET** | Hardware Reset | **ESP32 GPIO 42** (Right-6) | Control Line | Input (from MCU) | Active-LOW (0=Reset) | **VERIFIED** |
| **ST7735 TFT** | **CS** | Display Chip Select | **ESP32 GPIO 14** (Left-20) | SPI3 CS | Input (from MCU) | Active-LOW (0=Select)| **VERIFIED** |
| **ST7735 TFT** | **GND** | Ground | **ESP32 GND** | Ground Return | Power Ground | 0V Reference | **VERIFIED** |
| **ST7735 TFT** | **VCC** | Power Supply (3.3V) | **3.3V DC Rail** (ESP32 3V3) | DC Power | Power Input | 3.3V DC Nominal | **VERIFIED** |

---

### 2.3. Storage: MicroSD Card Adapter Module (EasyWare Part#: EP000094)
- **Physical Module:** 6-Pin Standalone MicroSD Adapter Breakout Board with onboard 3.3V LDO regulator and level converter circuit.
- **Card Support:** Micro SD Card, Micro SDHC (high-speed card).
- **Mounting:** 4 x M2 screw holes (2.2 mm hole diameter).
- **Bus:** Dedicated `SPI2_HOST` (1 MHz, physically isolated from ST7735 TFT on `SPI3_HOST` per SP-079).
- **Power Requirement:** 4.5V ~ 5.5V DC (wired to **5V DC Rail**, NOT to 3.3V, to avoid LDO dropout).

| Component | Physical Pin | Pin Function | ESP32 GPIO / Power Rail | Interface | Direction | Active Level | Status |
|:---|:---:|:---|:---|:---:|:---:|:---:|:---:|
| **MicroSD Adapter** | **CS** | Chip Select | **ESP32 GPIO 16** (Left-9) | SPI2 CS | Input (from MCU) | Active-LOW (0=Select)| **VERIFIED** |
| **MicroSD Adapter** | **SCK** | SPI Clock | **ESP32 GPIO 11** (Left-17) | SPI2 SCK | Input (from MCU) | SPI Mode 0 | **VERIFIED** |
| **MicroSD Adapter** | **MOSI** | SPI Master Out | **ESP32 GPIO 12** (Left-18) | SPI2 MOSI | Input (from MCU) | Serial Data In | **VERIFIED** |
| **MicroSD Adapter** | **MISO** | SPI Master In | **ESP32 GPIO 13** (Left-19) | SPI2 MISO | Output (to MCU) | Serial Data Out | **VERIFIED** |
| **MicroSD Adapter** | **VCC** | Power Supply (4.5V~5.5V)| **5V DC Rail** (LM2596 OUT+) | DC Power | Power Input | 5.05V DC Regulated | **VERIFIED** |
| **MicroSD Adapter** | **GND** | Power Ground | **ESP32 GND** (Signal GND_LV) | Ground | Ground Return | 0V Reference | **VERIFIED** |

*Note (SP-079): MicroSD CS was migrated from GPIO 48 (onboard WS2812 DIN) to clean GPIO 16 (Left-9), and TFT ST7735 was isolated onto `SPI3_HOST` (SCK=GPIO 7, MOSI=GPIO 1). Firmware clears both GPIO 48 and GPIO 38 WS2812 LEDs at boot.*

---

### 2.4. Temperature Sensor: Dallas DS18B20 Probe
- **Physical Module:** 3-Wire Waterproof Stainless Steel Probe.

| Component | Physical Pin / Wire | Pin Function | ESP32 GPIO / Power Rail | Interface | Direction | Active Level | Status |
|:---|:---:|:---|:---|:---:|:---:|:---:|:---:|
| **DS18B20** | **GND** (Black) | Sensor Ground | **ESP32 GND** | Ground Return | Power Ground | 0V Reference | **VERIFIED** |
| **DS18B20** | **VCC** (Red) | Power Supply (3.3V) | **3.3V DC Rail** (ESP32 3V3) | DC Power | Power Input | 3.3V DC Nominal | **VERIFIED** |
| **DS18B20** | **DAT** (Yellow/White)| 1-Wire Serial Data | **ESP32 GPIO 17** (Left-10) | 1-Wire Bus | Bi-directional | Open-Drain (+4.7kΩ) | **VERIFIED** |

*Note: Requires a 4.7 kΩ pull-up resistor connected between DAT (GPIO 17) and the 3.3V DC rail. Firmware (`sensor_hal.c`, SP-102) configures GPIO 17 in `GPIO_MODE_INPUT_OUTPUT_OD` with internal pull-up enabled / pull-down disabled, rejects the DS18B20 Power-On Reset sentinel (`85.00 °C` / `0x0550`) and invalid config bytes (`(scratchpad[4] & 0x9F) != 0x1F`), and applies a 1-step spike re-verification guard (`|ΔT| > 15 °C`) before publishing readings. Over-temperature Emergency Stop (`WATER_TEMP_HIGH`, `> 45.0 °C`) in `safety_monitor.c` requires **3 consecutive confirmed checks every 30 seconds (~90 s total)** with fresh DS18B20 samples before latching E-Stop.*

---

### 2.5. Intermediate Actuator Driver: 4-Channel 5V Optocoupled Relay Board
- **Physical Module:** 4-Channel Relay Board with Songle Relays & PC817 Optocouplers.
- **Hardware Configuration:** Jumper `VCC ↔ JD-VCC` is **INSTALLED**.
- **Power Requirement:** 5V DC (Relay coils require 5V to actuate).
- **Control Logic:** Active-LOW (`0` = 0V = ON / Coil Energized, `1` = 3.3V = OFF / De-energized).
- **Control Interface:** Driven by **PCF8574 I2C Expander** (Address `0x20` on shared I2C bus GPIO 8/9).

| Component | Physical Pin | Pin Function | Driven By / Power Rail | Interface | Direction | Active Level | Status |
|:---|:---:|:---|:---|:---:|:---:|:---:|:---:|
| **4-Ch Relay** | **GND** | Module Ground | **ESP32 GND & 5V PSU GND** | Common Ground | Ground Return | 0V Reference | **VERIFIED** |
| **4-Ch/8-Ch Relay** | **IN1** | Channel 1 Opto Trigger | **PCF8574 Pin P0** (I2C 0x20) | Digital Logic | Input (from Expander) | Active-LOW (0V=ON) | **VERIFIED (Well Pump AC 220V)** |
| **4-Ch/8-Ch Relay** | **IN2** | Channel 2 Opto Trigger | **PCF8574 Pin P1** (I2C 0x20) | Digital Logic | Input (from Expander) | Active-LOW (0V=ON) | **VERIFIED (Fertigation Pump GH 1 AC 220V)** |
| **4-Ch/8-Ch Relay** | **IN3** | Channel 3 Opto Trigger | **PCF8574 Pin P2** (I2C 0x20) | Digital Logic | Input (from Expander) | Active-LOW (0V=ON) | **CONFIGURED (Fertigation Pump GH 2 AC 220V)** |
| **4-Ch/8-Ch Relay** | **IN4** | Channel 4 Opto Trigger | **PCF8574 Pin P3** (I2C 0x20) | Digital Logic | Input (from Expander) | Active-LOW (0V=ON) | **VERIFIED SAFE (Mixing Pond Pump 220V)** |
| **4-Ch/8-Ch Relay** | **IN5** | Channel 5 Opto Trigger | **PCF8574 Pin P4** (I2C 0x20) | Digital Logic | Input (from Expander) | Active-LOW (0V=ON) | **CONFIGURED (Greenhouse Lighting 220V AC)** |
| **4-Ch/8-Ch Relay** | **IN6** | Channel 6 Opto Trigger | **PCF8574 Pin P5** (I2C 0x20, ex-GPIO 7) | Digital Logic | Input (from Expander) | Active-LOW (0V=ON) | **CONFIGURED (Greenhouse Blower Fan)** |
| **4-Ch/8-Ch Relay** | **IN7** | Channel 7 Opto Trigger | **PCF8574 Pin P6** (I2C 0x20) | Digital Logic | Input (from Expander) | Active-LOW (0V=ON) | **CONFIGURED (Solenoid Valve GH 1)** |
| **4-Ch/8-Ch Relay** | **IN8** | Channel 8 Opto Trigger | **PCF8574 Pin P7** (I2C 0x20) | Digital Logic | Input (from Expander) | Active-LOW (0V=ON) | **CONFIGURED (Solenoid Valve GH 2)** |
| **4-Ch Relay** | **VCC** | Optocoupler Anode Supply| **+5V DC Rail** | DC Power | Power Input | 5.0V DC Nominal | **VERIFIED** |
| **4-Ch Relay** | **JD-VCC** | Relay Coil Power | *Bridged to VCC via Jumper* | DC Power | Power Input | 5.0V DC (via Jumper)| **VERIFIED** |

*Caution: Jumper closed configuration requires common ground with ESP32. Cutoff margin at 3.3V logic high must be verified with multimeter. All 4 channels are actively assigned to primary high-voltage / contactor loads via PCF8574.*

---

### 2.6. DC Switching Drivers: 5x High-Power MOSFET Modules
- **Physical Module:** 5 Units of High-Power N-Channel MOSFET Driver Modules (15A / 400W).
- **Physical Pin Status:** **VERIFIED** (Physical trigger markings provided by operator: `TRIG-PWM` / `TRIG/PWM` and `GND`).
- **Control Logic:** Active-HIGH (`1` = 3.3V = ON, `0` = 0V = OFF). Safe boot default = LOW (0V).

| Component | Physical Pin | Pin Function | ESP32 GPIO / Power Rail | Interface | Direction | Active Level | Status |
|:---|:---:|:---|:---|:---:|:---:|:---:|:---:|
| **MOSFET #1** | **TRIG-PWM** | Gate Trigger / PWM Input | **ESP32 GPIO 4** (Left-4) | Digital Logic | Input (from MCU) | Active-HIGH (3.3V=ON, 0V=OFF) | **VERIFIED SAFE (Raw Submersible Pump 1 12V)** |
| **MOSFET #1** | **GND** | Logic Ground Return | **ESP32 GND** (Common Ground) | Ground Return | Return to MCU | 0V Ground | **VERIFIED** |
| **MOSFET #1** | **VIN+ / VIN-**| DC Power Input Terminals | 12V DC Rail from PSU 1 | DC Power Rail | Power Supply | 12V DC & GND_12V | **VERIFIED** |
| **MOSFET #1** | **OUT+ / OUT-**| DC Load Terminals | Raw Submersible Pump 1 (12V) | DC Load Switch | Power Output | Switched 12V DC | **VERIFIED** |
| **MOSFET #2** | **TRIG-PWM** | Gate Trigger / PWM Input | **ESP32 GPIO 5** (Left-5) | Digital Logic | Input (from MCU) | Active-HIGH (3.3V=ON, 0V=OFF) | **VERIFIED SAFE (Dosing Pump A 12V)** |
| **MOSFET #2** | **GND** | Logic Ground Return | **ESP32 GND** (Common Ground) | Ground Return | Return to MCU | 0V Ground | **VERIFIED** |
| **MOSFET #2** | **VIN+ / VIN-**| DC Power Input Terminals | 12V DC Rail from PSU 1 | DC Power Rail | Power Supply | 12V DC & GND_12V | **VERIFIED** |
| **MOSFET #2** | **OUT+ / OUT-**| DC Load Terminals | Dosing Pump A (Nutrient) | DC Load Switch | Power Output | Switched 12V DC | **VERIFIED** |
| **MOSFET #3** | **TRIG-PWM** | Gate Trigger / PWM Input | **ESP32 GPIO 6** (Left-6) | Digital Logic | Input (from MCU) | Active-HIGH (3.3V=ON, 0V=OFF) | **VERIFIED SAFE (Dosing Pump B 12V)** |
| **MOSFET #3** | **GND** | Logic Ground Return | **ESP32 GND** (Common Ground) | Ground Return | Return to MCU | 0V Ground | **VERIFIED** |
| **MOSFET #3** | **VIN+ / VIN-**| DC Power Input Terminals | 12V DC Rail from PSU 1 | DC Power Rail | Power Supply | 12V DC & GND_12V | **VERIFIED** |
| **MOSFET #3** | **OUT+ / OUT-**| DC Load Terminals | Dosing Pump B (pH/Buffer) | DC Load Switch | Power Output | Switched 12V DC | **VERIFIED** |
| **MOSFET #4** | **TRIG-PWM** | *LIBERATED SPARE* | **ESP32 GPIO 7** (Left-7, ex-Blower Fan) | Digital Logic | Spare | N/A | **SPARE (Blower Fan moved to PCF8574 P5)** |
| **MOSFET #4** | **GND** | Logic Ground Return | **ESP32 GND** (Common Ground) | Ground Return | Return to MCU | 0V Ground | **VERIFIED** |
| **MOSFET #4** | **VIN+ / VIN-**| DC Power Input Terminals | 12V DC Rail from PSU 1 | DC Power Rail | Power Supply | 12V DC & GND_12V | **VERIFIED** |
| **MOSFET #4** | **OUT+ / OUT-**| DC Load Terminals | Solder-ready terminals for Greenhouse Blower Fans | DC Load Switch | Power Output | Switched 12V DC | **SOLDER-READY (DEFERRED HARDWARE)** |
| **MOSFET #5** | **TRIG-PWM** | Gate Trigger Input | **ESP32 GPIO 18** (Left-11) | Digital Logic | Input (from MCU) | Active-HIGH (3.3V=ON, 0V=OFF) | **VERIFIED SAFE (Active Buzzer 5V)** |
| **MOSFET #5** | **GND** | Logic Ground Return | **ESP32 GND** (Common Ground) | Ground Return | Return to MCU | 0V Ground | **VERIFIED** |
| **MOSFET #5** | **VIN+ / VIN-**| DC Power Input Terminals | 5V DC Rail (LM2596 OUT+) | DC Power Rail | Power Supply | 5V DC & GND_LV | **VERIFIED** |
| **MOSFET #5** | **OUT+ / OUT-**| DC Load Terminals | Active Alarm Buzzer (5V DC) | DC Load Switch | Power Output | Switched 5V DC (~30mA) | **VERIFIED SAFE** |

---

### 2.7. Step-Down Voltage Regulator: LM2596 DC-DC Buck Converter
- **Physical Module:** LM2596 Step-down Switching Regulator Board with Trimpot.
- **Role:** **POWER COMPONENT** (Converts 12V DC primary power to 5.05V logic rail).

| Component | Physical Pin | Pin Function | Connected Source / Destination | Interface | Direction | Voltage Rating | Status |
|:---|:---:|:---|:---|:---:|:---:|:---:|:---:|
| **LM2596** | **IN+** | DC Positive Input | **12V DC PSU 1 Output** | DC Power Rail | Power Input | +12.0V DC | **VERIFIED** |
| **LM2596** | **IN-** | DC Negative Input | **12V DC PSU 1 Return** | Ground Rail | Power Return | 0V (GND_12V) | **VERIFIED** |
| **LM2596** | **OUT+** | DC Positive Output | **ESP32 5V (Vin) & 5V Rail** | DC Power Rail | Power Output | **5.05V DC (VERIFY DMM)**| **VERIFY DMM** |
| **LM2596** | **OUT-** | DC Negative Output | **ESP32 GND & GND_LV** | Ground Rail | Ground Return | 0V (GND_LV) | **VERIFIED** |

---

### 2.8. Safety Interlock & Operator Push-Buttons

| Component | Physical Pin | Pin Function / Operational Role | ESP32 GPIO / Power Rail | Interface | Direction | Active Level | Status |
|:---|:---:|:---|:---|:---:|:---:|:---:|:---:|
| **Lower Float GH 1** | Terminal A | Reed Switch Contact A (Safety Interlock) | **ESP32 GPIO 10** (Left-16) | Dry Contact In | Input | Closed to GND=0 (OK), Open/HIGH=1 (DRY) | **VERIFIED SAFE (CLEAN GPIO)** |
| **Lower Float GH 1** | Terminal B | Reed Switch Contact B | **ESP32 GND** | Ground Return | Ground | 0V Reference | **VERIFIED SAFE** |
| **Lower Float GH 2** | Terminal A | Reed Switch Contact A (GH 2 Level) | **ESP32 GPIO 2** (Right-5) | Dry Contact In | Input | Closed to GND=0 (OK), Open/HIGH=1 (DRY) | **CONFIGURED** |
| **Lower Float GH 2** | Terminal B | Reed Switch Contact B | **ESP32 GND** | Ground Return | Ground | 0V Reference | **CONFIGURED** |
| **Button 1 (MODE)** | Terminal 1 | **TFT Screen Switch (<500ms) / Release E-Stop or SoftAP (3s Hold)** | **ESP32 GPIO 0** (Right-14) | Tactile Switch | Input | Active-LOW (0=Push) | **ACCEPTABLE CAVEAT** |
| **Button 1 (MODE)** | Terminal 2 | Ground Return | **ESP32 GND** | Ground Return | Ground | 0V Reference | **VERIFIED** |
| **Button 2 (MAN A)**| Terminal 1 | **Manual Well Pump Toggle** (30-Min Auto-Off, 2s Guard, Panic Stop) | **ESP32 GPIO 39** (Right-9) | Tactile Switch | Input | Active-LOW (0=Push) | **VERIFIED SAFE** |
| **Button 2 (MAN A)**| Terminal 2 | Ground Return | **ESP32 GND** | Ground Return | Ground | 0V Reference | **VERIFIED** |
| **Button Lighting** | Terminal 1 | **Manual Greenhouse Lighting Toggle** (2s Guard, Panic Stop) | **ESP32 GPIO 46** (Left-14) | Tactile Switch | Input | Active-LOW (0=Push) | **VERIFIED SAFE (PULL-UP)** |
| **Button Lighting** | Terminal 2 | Ground Return | **ESP32 GND** | Ground Return | Ground | 0V Reference | **VERIFIED** |
| **GY-SHT31 GH 1** | SDA / SCL / ADR→GND | **Greenhouse 1 Temp & Humidity** | **ESP32 GPIO 8 / 9** (Shared I2C) | I2C Bus (`0x44`) | Bi-directional | I2C Bus (SHT31-D) | **CONFIGURED (GH 1 @ 0x44)** |
| **GY-SHT31 GH 2** | SDA / SCL / ADR→3.3V | **Greenhouse 2 Temp & Humidity** | **ESP32 GPIO 8 / 9** (Shared I2C) | I2C Bus (`0x45`) | Bi-directional | I2C Bus (SHT31-D) | **CONFIGURED (GH 2 @ 0x45)** |
| **ST7735 TFT (SPI3 MOSI)** | **SDA / MOSI** | **Dedicated TFT SPI3 Data** | **ESP32 GPIO 1** (Right-4) | SPI3 MOSI | Output | 3.3V Logic | **VERIFIED (SP-079, ex-DHT22)** |
| **Defective Silicon** | N/A | **Physically Damaged Header Pin** | **ESP32 GPIO 41** (Right-7) | N/A | High-Z | High-Z / Broken | **ABANDONED (FATAL FORBIDDEN)** |

*Button & Sensor Functional Rules:*
- **Button 1 (GPIO 0):** Dual-function via press duration (dispatched safely on `panel_btn_worker` Internal RAM `5120 B` stack — never inside `Tmr Svc`):
  - **Short press (`< 500 ms`):** Advances ST7735 display to the next diagnostic view (Home $\to$ Sensors $\to$ Actuators $\to$ Network/Time).
  - **Medium press (`500–3000 ms`):** Ignored (dead zone preventing accidental triggers).
  - **Long press (`≥ 3000 ms`):** Context-aware:
    - *When Emergency Stop or Safety Fault is active:* Executes official recovery `safety_monitor_request_recovery()`. All actuators remain strictly `OFF`. On success: resolves E-Stop/fault alarms, emits `SAFETY_RECOVERY` WS transition, plays **2× buzzer confirm beeps (`120 ms`)**, and shows green TFT **`E-STOP OFF / SYSTEM SAFE`** banner (`2.5 s`). If a physical hazard remains active (e.g., water temp `> 45 °C` or stale sensor), recovery is denied with **3× rapid warning beeps** and red TFT **`RESUME DENY`** banner displaying the exact blocking reason (`3 s`).
    - *When in NORMAL mode:* Safely toggles SoftAP / Direct Local Mode (`192.168.4.1`) with **1× short confirm beep** and green TFT **`SOFTAP ON / OFF`** banner (`2 s`), without disrupting active Wi-Fi STA or causing errors.
- **Button 2 (GPIO 39):** Manual toggle for Deep Well Pump (`button_hal` 60 ms stable debounce + `panel_button_mgr` fail-safe guard, `gpio_reset_pin(39)` on init). Triggers immediately upon stable press with 1× short buzzer confirm beep (`100 ms`) and immediate TFT refresh: OFF $\to$ ON starts a non-blocking 30-minute (`1800 s`) software timer (rejected cleanly with 2× short warning beeps if Emergency Stop or safety fault is latched); ON $\to$ OFF shuts down immediately (0-delay for remote-started runs, or after 2 s normal cooldown). **Panic Multi-Press Safety Protocol:** rapid multiple presses while ON (even within the 2 s post-ON guard) bypass the guard and force-stop immediately (`PANIC_BUTTON_STOP`), suppress active schedule restart, log `PANIC_STOP_TRIGGERED`, play **3× urgent buzzer beeps**, display the red **TFT `PANIC STOP` alert screen with live 5s countdown**, and latch a **sliding 5-second re-energize lockout** so continued mashing keeps the pump strictly OFF until 5 s of calm.
- **Button Lighting (GPIO 46):** Manual toggle for Greenhouse Lighting (`button_hal` 60 ms debounce + identical `panel_button_mgr` 2 s normal guard, 1× short buzzer beep, & **Panic Multi-Press Safety Protocol**). Single press toggles via `actuator_hal_request(ACTUATOR_GH_LIGHT)`; rapid multi-press forces physical OFF via `ACTUATOR_SOURCE_SAFETY` (`physical_panic_stop`), plays **3× urgent buzzer beeps**, displays the red **TFT `PANIC STOP` screen (`LIGHTING / FORCE OFF / LOCK: 5s`)**, logs `PANIC_STOP_TRIGGERED`, and latches a **sliding 5-second re-energize lockout**. Held press does not auto-repeat.
- **GPIO 1 (TFT SPI3 MOSI):** Reassigned from retired DHT22 to dedicated ST7735 `SPI3_HOST` MOSI (SP-079).
- **GPIO 41:** Permanently abandoned in firmware. Header pin physically fried due to past reverse-polarity / overvoltage. Do not connect.

---

### 2.9. Pulse Flow Sensors: ZJ-B1 (Raw Water) & FS400A G1" (Fertigation)

| Component | Physical Wire | Wire Function | ESP32 GPIO / Power Rail | Interface | Direction | Electrical Domain | Status |
|:---|:---:|:---|:---|:---:|:---:|:---:|:---:|
| **ZJ-B1 (DN15)** | **Red** | Power Input (5V) | **+5V DC Rail** | DC Power | Power Input | 5V DC Nominal | **VERIFIED SAFE** |
| **ZJ-B1 (DN15)** | **Black** | Sensor Ground | **ESP32 GND** | Ground Return | Ground | 0V Reference | **VERIFIED SAFE** |
| **ZJ-B1 (DN15)** | **Yellow** | Hall Pulse Output | **ESP32 GPIO 15** (Left-8) | Pulse Counter | Output (to MCU) | 3.3V Divided Pulse | **UNVERIFIED (CALIBRATION REQUIRED)** |
| **FS400A (G1")** | **Red** | Power Input (5V) | **+5V DC Rail** | DC Power | Power Input | 5V DC Nominal | **VERIFIED SAFE** |
| **FS400A (G1")** | **Black** | Sensor Ground | **ESP32 GND** | Ground Return | Ground | 0V Reference | **VERIFIED SAFE** |
| **FS400A (G1")** | **Yellow** | Purged (Reassigned to MicroSD CS) | **ESP32 GPIO 16** (Left-9) | SPI2 CS | Output | 3.3V Logic | **PURGED (GPIO 16 = MICROSD CS)** |

*Sensor Roles & Specifications:*
- **ZJ-B1:** Inline raw water flow meter installed on the transfer line from Raw Water source to Mixing Tank. Range: 1–25 L/min, pressure $\le$ 1.75 MPa. Pulse calibration is currently **UNVERIFIED / CALIBRATION REQUIRED**; actual transferred volume is accumulated to evaluate `actualVolumeMl >= targetVolumeMl` once calibrated.
- **FS400A G1":** Inline fertigation delivery flow meter on the distribution loop to greenhouse beds. Range: 1–60 L/min, pressure $\le$ 1.75 MPa. Canonical contract: $F = 4.8 \times Q$ and 288 pulses/L at 60 L/min; physical calibration is still required. Used for fertigation delivery verification, telemetry, and safety monitoring.
- *Voltage Divider Note:* Pulse signals are scaled via 2.2kΩ / 3.3kΩ resistive voltage dividers to ensure maximum voltage into GPIO 15 and 16 does not exceed 3.3V.

### 2.10. Anti-Theft Pump Security Loop (Tamper Wire)

| Component | Physical Wire | Wire Function | ESP32 GPIO / Power Rail | Interface | Direction | Electrical Domain | Status |
|:---|:---:|:---|:---|:---:|:---:|:---:|:---:|
| **Tamper Loop** | **Signal Lead** | Closed-Loop Sense | **ESP32 GPIO 47** (Right-17) | Digital Input | Input (to MCU) | 3.3V Logic (Internal Pull-Up) | **VERIFIED SAFE (SECURITY)** |
| **Tamper Loop** | **Return Wire** | Ground Return | **ESP32 GND** (Signal GND_LV) | DC Ground | Return Path | 0V Reference | **VERIFIED SAFE (SECURITY)** |

*Notes:*
- *Physical loop passes through the AC pump chassis bracket or inside the power cable sheath.*
- *Closed loop to GND holds GPIO 47 at 0V (Normal).*
- *If severed or disconnected, internal pull-up brings GPIO 47 to 3.3V (Trip = 1), triggering Rule 4 Emergency Stop.*
- *Return wire MUST connect to DC Signal Ground (`GND_LV`), NEVER to AC Protective Earth (PE) or AC Neutral.*

---

### 2.11. Obsolete Hardware (Do Not Connect)
- **YF-B1 Flow Sensor:** Obsolete. Replaced by ZJ-B1 for raw water flow measurement.
- **DS1302 RTC Module:** 3-wire bitbang (`CLK: 8`, `DAT: 9`, `RST: 47`) is **OBSOLETE**. Hardware is replaced by DS3231 I2C RTC (`SDA: 8`, `SCL: 9`). GPIO 47 has been reassigned to the Anti-Theft Tamper Loop.
- **Upper Float Switch:** Tank full sensor is **NOT USED / REMOVED** (tank capacity boundary enforced in software).

---

### 2.12. Environmental Sensor: GY-SHT31 (SHT31-D, I2C)

| Component | Physical Pin | Pin Function | ESP32 GPIO / Power Rail | Interface | Direction | Active Level / Protocol | Status |
|:---|:---:|:---|:---|:---:|:---:|:---:|:---:|
| **GY-SHT31** | **VIN** | Supply Voltage (2.5V–5V) | **3V3 Rail** (or 5V) | DC Power | Power Input | 3.3V DC Recommended | **CONFIGURED** |
| **GY-SHT31** | **GND** | Sensor Ground | **ESP32 GND** | Common Ground | Ground Return | 0V Reference | **CONFIGURED** |
| **GY-SHT31** | **SCL** | I2C Clock (10kΩ pull-up onboard) | **ESP32 GPIO 9** (Left-15) | I2C Bus | Input | 3.3V Open-Drain (25 kHz) | **CONFIGURED** |
| **GY-SHT31** | **SDA / SAA** | I2C Data (10kΩ pull-up onboard) | **ESP32 GPIO 8** (Left-12) | I2C Bus | Bi-directional | 3.3V Open-Drain (25 kHz) | **CONFIGURED** |
| **GY-SHT31** | **ADR** | I2C Address Select (`0x44`/`0x45`) | **GND** (Default `0x44`) | Address Pin | Input | GND = `0x44`, VCC = `0x45` | **CONFIGURED** |
| **GY-SHT31** | **RST** | Hardware Reset (Active-LOW) | *NC / Leave Floating* | Reset Pin | Input | Active-LOW | **NOT USED** |
| **GY-SHT31** | **ALR** | Hardware Alert Output | *NC / Leave Floating* | Alert Pin | Output | Threshold Alert | **NOT USED** |

*Notes:*
- Replaces DHT22 / AM2302 (which freed **GPIO 1** as a clean spare native GPIO).
- Sensirion SHT31-D specifications: Temperature (-40°C to +125°C, ±0.3°C), Humidity (0–100% RH, ±2% RH), 16-bit resolution + CRC-8 validation.
- Shares the I2C bus (`GPIO 8/9`, 25 kHz) with DS3231 RTC (`0x68`), PCF8574 (`0x20`), and BH1750 (`0x23`). Use `VIN = 3.3V` when connected directly to ESP32 GPIO 8/9 because the module has onboard 10kΩ pull-ups to `VIN`.

---

### 2.13. Notification / Alarm Actuator: Active DC Buzzer

| Component | Physical Pin | Pin Function | ESP32 GPIO / Power Rail | Interface | Direction | Active Level / Protocol | Status |
|:---|:---:|:---|:---|:---:|:---:|:---:|:---:|
| **MOSFET Gate** | **TRIG / PWM** | Gate Trigger Input | **ESP32 GPIO 18** (Left-11) | Digital Logic | Input (from MCU) | Active-HIGH (3.3V=ON) | **VERIFIED SAFE (MOSFET ISOLATED)** |
| **MOSFET Module** | **GND** | Module Logic GND | **ESP32 GND Rail** | Ground Return | Ground Return | 0V Reference | **VERIFIED** |
| **Active Buzzer** | **VCC / Pos (+)**| Positive Supply (5V DC) | **5V DC PSU (+) Rail** | DC Power | Power In | 5.0V DC Constant | **VERIFIED SAFE** |
| **Active Buzzer** | **GND / Neg (-)**| Switched Low Return | **MOSFET OUT- / Drain** | Switched Ground | Ground Return | Switched to GND | **VERIFIED SAFE** |

*Electrical Safety Consideration:*
- Operating current is ~30 mA at ~2.7 kHz tone (~85 dB @ 10 cm).
- Must NEVER be driven directly from ESP32 GPIO (max recommended pin source: 20-40 mA causes pin degradation / voltage sag).
- Defaults to OFF (safe LOW) during boot.
- Activated into CRITICAL pattern (urgent 200ms ON / 150ms OFF) upon Emergency Stop, Tamper Trip, Water Temp > 45°C (after 3× 30s confirmed fresh DS18B20 checks), or latched boot recovery.
- Activated into INTERMITTENT warning pattern (200ms ON / 150ms OFF / 200ms ON / 2000ms OFF) upon operational safety faults (TANK_LOW, FLOW_TIMEOUT, ACTUATOR_MAX_RUNTIME, SAFETY_SENSOR_STALE).
- Controlled authoritatively by Centralized Alarm Manager (`alarm_mgr`), supporting Silence, Acknowledge, and bounded Test (800ms) without compromising safety shutdowns.

---

### 2.14. Ambient Light Sensor: BH1750 (GY-302) I2C Lux Sensor

| Component | Physical Pin | Pin Function | ESP32 GPIO / Power Rail | Interface | Direction | Active Level / Protocol | Status |
|:---|:---:|:---|:---|:---:|:---:|:---:|:---:|
| **BH1750 Lux** | **VCC** | Power Supply (3.3V) | **3.3V DC Rail** (ESP32 3V3) | DC Power | Power Input | 3.3V DC Nominal | **VERIFIED READY** |
| **BH1750 Lux** | **GND** | Sensor Ground | **ESP32 GND** (Left-22/Right-1)| Ground Return | Power Ground | 0V Reference | **VERIFIED READY** |
| **BH1750 Lux** | **SCL** | I2C Serial Clock | **ESP32 GPIO 9** (Left-15) | I2C Bus | Input (from MCU) | Clock (Max 400kHz) | **VERIFIED READY** |
| **BH1750 Lux** | **SDA** | I2C Serial Data | **ESP32 GPIO 8** (Left-12) | I2C Bus | Bi-directional | Open-Drain | **VERIFIED READY** |
| **BH1750 Lux** | **ADDR** | I2C Address Select | **GND / NC** (Default 0x23) | Address Pin | Input | LOW/NC=0x23, HIGH=0x5C | **VERIFIED READY** |

*Notes:*
- Shared I2C bus with DS3231 RTC (`0x68`) and PCF8574 Expander (`0x20`/`0x38`) without address conflict.
- Connect ADDR to GND (or leave floating / unconnected) to set default I2C address `0x23`.
- Measures ambient greenhouse light intensity: 1 to 65,535 Lux with 1 Lux resolution.
- Consumes zero new GPIO pins by utilizing existing shared I2C bus.

---

### 2.15. I/O Expander: PCF8574 8-Bit I2C GPIO Expander (Relay Offloader)

- **Physical Module:** PCF8574 I2C Expander Breakout Module (Default address `0x20` via A0=A1=A2=GND).
- **Interface:** Shared I2C Bus (`I2C_NUM_0`, SDA=GPIO 8, SCL=GPIO 9).
- **Operational Role:** Offloads 4-channel AC relays, liberating 4 native GPIO pins.
- **Power:** 3.3V / 5.0V DC (VCC to 3.3V or 5V, GND to Common Ground).

| Component | Physical Pin | Pin Function | Connected Destination | Interface | Direction | Active Level | Status |
|:---|:---:|:---|:---|:---:|:---:|:---:|:---:|
| **PCF8574** | **VCC** | Power Input | **3.3V / 5V DC Rail** | DC Power | Power Input | 3.3V / 5.0V DC | **VERIFIED** |
| **PCF8574** | **GND** | Ground | **ESP32 GND** | Ground Return | Power Ground | 0V Reference | **VERIFIED** |
| **PCF8574** | **SDA** | I2C Serial Data | **ESP32 GPIO 8** (Left-12) | I2C Bus | Bi-directional | Open-Drain | **VERIFIED** |
| **PCF8574** | **SCL** | I2C Serial Clock | **ESP32 GPIO 9** (Left-15) | I2C Bus | Input (from MCU) | Clock (Max 100kHz) | **VERIFIED** |
| **PCF8574** | **P0** | Expander I/O 0 | **4-Ch Relay IN1 (Well Pump)** | Digital Control | Output | Active-LOW (0=ON, 1=OFF) | **VERIFIED** |
| **PCF8574** | **P1** | Expander I/O 1 | **4-Ch Relay IN2 (Dist Pump)** | Digital Control | Output | Active-LOW (0=ON, 1=OFF) | **VERIFIED** |
| **PCF8574** | **P2** | Expander I/O 2 | **4-Ch Relay IN3 (GH Lighting)** | Digital Control | Output | Active-LOW (0=ON, 1=OFF) | **VERIFIED** |
| **PCF8574** | **P3** | Expander I/O 3 | **4-Ch Relay IN4 (Mixing Pump)**| Digital Control | Output | Active-LOW (0=ON, 1=OFF) | **VERIFIED** |
| **PCF8574** | **P4..P7** | Expander I/O 4..7 | *SPARE / EXPANSION* | Digital Control | High-Z / Output | Safe Default HIGH (0xFF) | **SPARE** |

*Safe Boot Default:* All outputs initialized to `0xFF` (HIGH / OFF) during boot to prevent relay activation glitch.


