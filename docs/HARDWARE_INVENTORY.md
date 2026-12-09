# HARDWARE INVENTORY & COMMISSIONING READINESS

**Document Role:** Physical Hardware Inventory & Module Registry  
**Authority:** Physical Workbench Inventory (User Verified)  
**Parent Contract:** [HARDWARE_WIRING_MAP.md](file:///d:/template/docs/HARDWARE_WIRING_MAP.md) (Canonical Hardware Wiring Contract)  
**Status:** **AUTHORITATIVE HARDWARE INVENTORY**

---

## 1. Physical Hardware Components Breakdown

The following table accounts for every piece of physical hardware in the AgroTech Greenhouse Controller system:

| Item | Component / Module Name | Specific Model / Markings | Qty | Operating Domain | Interface / Signals | Commissioning Status | Role in System |
|---|---|---|:---:|---|---|:---:|---|
| **MCU** | ESP32-S3 Dev Board | ESP32-S3-WROOM-1-N16R8 | 1 | 3.3V Logic, 5V Vin | Dual 22-pin Headers, Dual USB-C | **VERIFIED READY** | Master controller, web server REST API, runtime authority. |
| **RTC** | Real-Time Clock Module | DS3231 I2C (Pins: 32K, SQW, SCL, SDA, VCC, GND) | 1 | 3.3V DC Supply | I2C (SDA: GPIO 8, SCL: GPIO 9) | **VERIFIED READY** | Hardware battery-backed real-time clock authority. Driver integrated (SP-HW-006). |
| **DISP** | TFT Display Module | 1.8" ST7735 SPI (128×160) | 1 | 3.3V DC (5V Vin tolerant) | Dedicated `SPI3_HOST` (TFT SCK: 7, MOSI: 1, CS: 14, DC: 21, RST: 42; 4 MHz) | **VERIFIED** | Local status, diagnostics & overview screen (isolated from MicroSD `SPI2_HOST`). |
| **MICROSD** | MicroSD Card Module | EasyWare Part#: EP000094 (6-pin SPI) | 1 | 5V DC Supply (onboard 3.3V LDO & level converter) | Dedicated `SPI2_HOST` (MicroSD CS: 16, SCK: 11, MOSI: 12, MISO: 13; 1 MHz) | **VERIFIED** | Persistent local event logging, telemetry history & CSV export. Supports MicroSD/SDHC. |
| **TEMP** | Waterproof Temp Probe | Dallas DS18B20 Stainless Probe | 1 | 3.3V DC Supply | 1-Wire Bus (GPIO 17 + 4.7kΩ pull-up) | **VERIFIED READY** | Nutrient tank temperature monitoring. |
| **RELAY** | **8-Channel Relay / PCF8574** | 5V Optocoupled Relay via PCF8574 (0x20) | 1 | 5V Coil, 5V Logic | Active-LOW via PCF8574 I2C Expander (P0: Well Pump, P1: Fertigation GH 1, P2: Fertigation GH 2, P3: Mixing Pump Shared GH 1+2, P4: GH Lighting, P5: Blower Fan, P6: Solenoid GH 1, P7: Solenoid GH 2) | **VERIFIED READY** | Offloads all 8 relay/solenoid/blower actuators to PCF8574 (`0x20`), liberating ESP32 GPIO 7, 10, and 40. |
| **MOSFET**| High-Power MOSFET Board | 15A / 400W PWM / DC Driver | 4 | 3.3V/5V Gate, 12V/5V DC Out | Active-HIGH (GPIO 4, 5, 6, 18). 1=ON, 0=OFF. Pins: `TRIG-PWM`, `GND` | **VERIFIED READY** | Solid-state high-speed switching for Raw Submersible Pump 1 (GPIO 4), Dosing A (GPIO 5), Dosing B (GPIO 6), and Buzzer (GPIO 18). GPIO 7 (ex-Blower) is liberated spare; cabinet fan is direct PSU powered. Safe boot default = LOW (0V). |
| **REG** | DC-DC Buck Converter | LM2596 Step-Down Module (3A Max) | 1 | 12V DC In, 5.05V Out | Terminals: IN+, IN-, OUT+, OUT- | **VERIFIED READY** | Steps down 12V auxiliary power to 5.05V logic rail. Verify with DMM. |
| **PSU 1** | Switching Power Supply | 12V 5A (60W) Enclosed PSU | 1 | 220V AC In, 12V DC Out | Screw Terminals (L, N, PE, +V, -V) | **VERIFIED READY** | Auxiliary power for 12V DC loads, cabinet fan (+/-), and LM2596 regulator. |
| **TERM** | AC Terminal Block | TB-1506L (6-Position, 15A 600V) | 1 | 220V AC Mains | Screw Terminals (1-6) | **VERIFIED READY** | Primary 220V AC Mains power distribution (L, N, PE jumpered). |
| **FLOW_RAW**| Raw Water Flow Meter | ZJ-B1 (1–25 L/min, ≤1.75 MPa) Hall Effect | 1 | 5V Power, 3.3V Pulse Out | Pulse Output (GPIO 15 via divider) | **UNVERIFIED (CALIBRATION REQUIRED)** | Inline volumetric metering on raw water transfer line (Raw Water → Mixing Tank). Flow completion criterion. Pulse constant unverified: calibration required. |
| **FLOW_FERT**| Fertigation Flow Meter (Purged) | FS400A G1" (1–60 L/min, ≤1.75 MPa) Hall Effect | 0 | N/A | Reassigned: GPIO 16 now MicroSD CS | **PURGED (GPIO 16 REASSIGNED)** | Purged from firmware. Pin GPIO 16 reassigned to MicroSD `SPI2_HOST` CS (SP-079). |
| **FLOAT** | Lower Float Switch GH 1 | Stainless Steel Vertical Reed | 1 | Dry Contact (3.3V internal pull-up) | Digital In (GPIO 10, Left-16) | **VERIFIED READY (SAFETY)** | **MANDATORY SAFETY STOP POINT (GH 1):** Pump dry-run cavitation protection. Reassigned to clean GPIO 10 (ex-Relay Ch 3). |
| **FLOAT_2** | Lower Float Switch GH 2 | Stainless Steel Vertical Reed | 1 | Dry Contact (3.3V internal pull-up) | Digital In (GPIO 2, Right-5) | **CONFIGURED** | Lower float switch for Greenhouse 2 on clean GPIO 2 (ex-Relay Ch 2). |
| **BTNS** | Momentary Push Buttons | 12mm Tactile Panel Buttons | 4 | 3.3V Dry Contact | Digital In (GPIO 0, 39, 46) | **VERIFIED READY** | Panel buttons: Button 1 (GPIO 0: TFT screen switch), Button 2 (GPIO 39: Well Pump manual toggle with 5-min auto-off & dry-run interlock), Button Lighting (GPIO 46: Greenhouse Lighting manual toggle), Button 3 retired (GPIO 40 is liberated spare), Button 4 (GPIO 41) abandoned due to fried silicon. |
| **PUMP 1**| Deep Well Pump (Mains AC) | Submersible Well Pump | 1 | 220V–240V AC Mains | Switched via PCF8574 P0 / Relay Ch 1 | **VERIFIED ARCHITECTURE** | Raw water extraction into main tank. |
| **PUMP 2**| Fertigation Pump GH 1 (Mains AC)| Booster Pump GH-1 | 1 | 220V–240V AC Mains | Switched via PCF8574 P1 / Relay Ch 2 | **VERIFIED ARCHITECTURE** | High-pressure nutrient distribution loop to Greenhouse 1 (interlocked by Lower Float on GPIO 10). |
| **PUMP 2B**| Fertigation Pump GH 2 (Mains AC)| Booster Pump GH-2 | 1 | 220V–240V AC Mains | Switched via PCF8574 P2 / Relay Ch 3 | **CONFIGURED IN FIRMWARE** | High-pressure nutrient distribution loop to Greenhouse 2. |
| **PUMP 3**| Raw Submersible Pump 1 (12V DC)| Submersible 12V DC Pump | 1 | 12V DC Auxiliary | Switched via MOSFET Module #1 (GPIO 4) | **VERIFIED ARCHITECTURE** | Raw water transfer into mixing pond/tank. |
| **DOSE A**| Dosing Pump A (Nutrient) | Peristaltic Pump 12V DC | 1 | 12V DC Auxiliary | Switched via MOSFET Module #2 (GPIO 5) | **VERIFIED ARCHITECTURE** | Concentrated nutrient solution A injection. |
| **DOSE B**| Dosing Pump B (pH/Buffer)| Peristaltic Pump 12V DC | 1 | 12V DC Auxiliary | Switched via MOSFET Module #3 (GPIO 6) | **VERIFIED ARCHITECTURE** | Concentrated nutrient solution B / pH buffer injection. |
| **FAN** | Exhaust Cooling Fan | 12V DC Brushless Fan | 1 | 12V DC Auxiliary | Direct PSU +/- (Uncontrolled by ESP32) | **DIRECT PSU POWER** | Enclosure thermal management and ventilation. Powered directly from 12V PSU +/- (not controlled by ESP32). |
| **LAMP** | Error Indicator Lamp | Red Beacon Pilot Lamp 12V/5V | 0 | N/A | Repurposed / Unmapped | **REPURPOSED (BUZZER)** | Former role on GPIO 18 repurposed to N-channel MOSFET Buzzer driver stage. |
| **LIGHTING**| Greenhouse Lighting (220V AC)| Dedicated Grow / Panel Lighting | 1 | 220V AC Mains | Switched via PCF8574 P4 / Relay Ch 5 | **VERIFIED ARCHITECTURE** | Dedicated GH lighting output. Safe boot OFF. Manual-ON only; OFF-only schedule. |
| **BLOWER**| Greenhouse Blower Fan | AC 220V / Relay Switched Blower | 1 | 220V AC / Relay | Switched via PCF8574 P5 / Relay Ch 6 (ex-GPIO 7) | **CONFIGURED IN FIRMWARE** | Greenhouse climate and humidity extraction output on PCF8574 P5. Liberates GPIO 7 as clean spare. |
| **VALVE_1**| Solenoid Valve GH 1 | 12V/24V/220V Solenoid Valve | 1 | Relay Switched | Switched via PCF8574 P6 / Relay Ch 7 | **CONFIGURED IN FIRMWARE** | Fertigation zone valve for Greenhouse 1. |
| **VALVE_2**| Solenoid Valve GH 2 | 12V/24V/220V Solenoid Valve | 1 | Relay Switched | Switched via PCF8574 P7 / Relay Ch 8 | **CONFIGURED IN FIRMWARE** | Fertigation zone valve for Greenhouse 2. |
| **ETH** | W5500 SPI Ethernet Module | W5500 Hardwired TCP/IP | 1 | 3.3V DC Supply | Not mapped in canonical hardware contract | **NOT USED IN CURRENT COMMISSIONING** | Wired LAN interface. |
| **SEC_LOOP**| Anti-Theft Tamper Loop Wire | Continuous closed wire loop (conduit/chassis) | 1 | 3.3V Logic (GND_LV) | Digital In (GPIO 47 + internal pull-up) | **VERIFIED READY (SECURITY)** | Physical security interlock against pump theft / wire cutting. |
| **SHT31_1** | Greenhouse 1 Temp & Humidity | GY-SHT31 (Sensirion SHT31-D, I2C `0x44`) | 1 | 2.5V–5V DC (3.3V recommended) | Shared I2C Bus (`0x44` ADR→GND/NC on GPIO 8 SDA, GPIO 9 SCL) | **CONFIGURED** | Measures GH 1 ambient air temperature (-40°C to +125°C, ±0.3°C) and relative humidity (0–100% RH, ±2%). |
| **SHT31_2** | Greenhouse 2 Temp & Humidity | GY-SHT31 (Sensirion SHT31-D, I2C `0x45`) | 1 | 2.5V–5V DC (3.3V recommended) | Shared I2C Bus (`0x45` ADR→VCC 3.3V on GPIO 8 SDA, GPIO 9 SCL) | **CONFIGURED (STANDBY)** | Measures GH 2 ambient air temperature & relative humidity on non-colliding alt address `0x45`. |
| **BUZZER**| Active Alarm Buzzer | 5V Active DC Buzzer (2.7 kHz, 85 dB) | 1 | 5V DC (~30mA) | Switched via N-Channel MOSFET Module #5 (GPIO 18) | **VERIFIED READY** | Acoustic alarm sounder for critical faults and operator notifications. Safely isolated from direct MCU pin current via MOSFET driver stage. |
| **FLOW_OLD**| Water Flow Sensor (Old) | YF-B1 Hall Effect | 0 | N/A | Pulse In | **OBSOLETE / REPLACED** | Replaced by ZJ-B1 for raw water flow measurement. |
| **RTC_OLD**| DS1302 3-Wire RTC Module | DS1302 Bitbang Breakout | 0 | 3.3V DC Supply | 3-Wire Bus (CLK: 8, DAT: 9, RST: 47)| **OBSOLETE / NOT USED** | Replaced by DS3231 I2C RTC. GPIO 47 reassigned to Anti-Theft Tamper Loop. |
| **FLOAT_U**| Upper Float Switch | High Level Reed Switch | 0 | N/A | Digital In | **OBSOLETE / NOT USED** | Tank volume bounded strictly by software capacity validation. |

---

## 2. Commissioning Status Definitions

- **VERIFIED READY:** Physical hardware verified present, pinout mapped, and compatible with ESP32 safe operating domains.
- **UNVERIFIED:** Hardware present, but full end-to-end electrical/functional execution is pending physical bench test or USB boot log capture.
- **PINS TBD:** Physical module present, but terminal/pin labels have not yet been provided by the operator. Pins are marked TBD to prevent guessing.
- **NOT USED IN CURRENT COMMISSIONING:** Hardware present in BOM, but intentionally deferred from the current direct UI $\leftrightarrow$ ESP32 commissioning scope.
- **OBSOLETE / NOT USED:** Hardware previously planned or tested, but permanently removed or replaced in the canonical design.
