# AgroTech Greenhouse Controller — ESP32-S3 Physical Assembly & Commissioning Guide

> **IMPORTANT WARNING — HIGH VOLTAGE & ELECTRICAL SAFETY**
> This system controls both Low-Voltage DC circuits (3.3V, 5V, 12V) and Mains High-Voltage AC circuits (220V–240V AC).
> Mains voltage can cause severe injury or death. Always disconnect main circuit breakers before wiring or inspecting terminals.
> Where explicit manufacturer electrical ratings or wire gauges are not provided in this repository, items are marked:
> `VERIFY DATASHEET / HARDWARE MANUAL BEFORE CONNECTION`.
> Never present an unverified connection as safe or final.

---

## 1. Bill of Materials (BOM) & Modules (Actual Hardware Status)

| Item | Component / Module | Qty | Operating Voltage | Interface / Signal | Status & Function / Role |
|---|---|---|---|---|---|
| **MCU** | ESP32-S3-WROOM-1-N16R8 Dev Board (16MB Flash, 8MB Octal PSRAM) | 1 | 3.3V DC (5V USB/Vin) | GPIO / SPI / I2C / UART | **READY**: Main controller & runtime authority |
| **BREADBOARD**| 400-Point Breadboard + Wiring Accessories | 1 kit | N/A | Prototyping | **READY**: Workbench prototyping & sensor interconnect |
| **ETH** | W5500 SPI Ethernet Module | 1 | 3.3V DC | **NO PIN IN CANONICAL MAP** | **BLOCKED**: Not part of active commissioning; do not wire to GPIO10 |
| **WIFI-ANT** | External 2.4GHz 5dBi Antenna + U.FL to SMA Pigtail | 1 | Passive RF | U.FL / SMA | **READY**: External high-gain wireless network antenna |
| **RTC** | DS3231 High-Precision I2C RTC Module (6-pin: 32K, SQW, SCL, SDA, VCC, GND) | 1 | 3.3V DC | I2C (SDA: GPIO 8, SCL: GPIO 9) | **READY**: Battery-backed I2C RTC (32K & SQW NC; driver integrated & verified) |
| **LCD** | ST7735 SPI TFT Display 1.8" (128 × 160) | 1 | 3.3V DC / 5V VCC | SPI (CS: 14, DC: 21, RST: 42, SCK: 11, MOSI: 12) | **READY**: Local status & diagnostics screen (ST7735 128x160 SPI) |
| **STORAGE** | MicroSD Card Adapter Module (EasyWare Part#: EP000094) | 1 | 5V DC (Onboard 3.3V LDO) | Shared SPI (CS: GPIO 48, SCK: 11, MOSI: 12, MISO: 13, VCC: 5V Rail) | **READY**: Standalone MicroSD breakout module with level shifter |
| **FRAM** | Ferroelectric RAM | 0 | N/A | N/A | **NOT USED / NOT REQUIRED**: NVS & SPIFFS used for persistence |
| **RELAY-4CH** | 4-Channel Optocoupled Relay Board (VCC-JDVCC jumper installed) | 1 | 5V Coil | Active-LOW (IN1: GPIO 1 Well Pump, IN2: GPIO 2 Dist Pump, IN3: GPIO 10 Blower Trigger, IN4: GPIO 40 Mixing Pond Pumps) | **READY**: Galvanic isolation for intermediate loads |
| **ACT-BLOWER**| Greenhouse Exhaust Blower Fans (Dual Unit) | 2 | 220V AC Mains | Switched via External Contactor triggered by 4-Ch Relay IN3 (GPIO 10) | **READY**: Greenhouse climate and humidity extraction |
| **MOSFET-15A**| High-Power N-Channel MOSFET Driver Modules 15A / 400W | 5 | 3.3V/5V Logic in, 12V/5V out | Active-HIGH: GPIO 4 (Raw Submersible Pump 1), GPIO 5 (Dosing A), GPIO 6 (Dosing B), GPIO 7 (Fan), GPIO 18 (Active Buzzer) | **READY**: High-speed solid-state DC switching |
| **FLOW 1** | ZJ-B1 Hall-Effect Water Flow Sensor | 1 | 5V DC (3.3V pulse after divider) | Pulse output (GPIO 15) | **BLOCKED** for physical identity/calibration until reconciled; canonical master table names ZJ-B1 |
| **FLOW 2** | FS400A Hall-Effect Water Flow Sensor (G1") | 1 | 5V DC (3.3V signal pullup) | Pulse output (GPIO 16) | **READY**: Raw water source / supply flow meter |
| **TEMP** | DS18B20 Waterproof Temperature Probe | 1 | 3.3V / 5V DC | 1-Wire bus (GPIO 17) | **READY**: Water tank temperature monitoring (4.7kΩ pullup) |
| **FLOAT-LOW** | Stainless Steel Vertical Float Switch (Lower) | 1 | 3.3V signal (Dry Contact) | Digital input (GPIO 10, Left-16) | **READY**: Mandatory safety STOP POINT for distribution/fertigation pump and feed pumps (migrated to clean GPIO 10) |
| **BUTTONS** | Momentary Push Buttons + 10kΩ / 100nF Debounce | 3 physical positions | 3.3V (Internal pullup) | Digital input (GPIO 0, 39, 46) | **OPERATIONAL**: Button 1 (GPIO 0: TFT switch), Button 2 (GPIO 39: Well Pump toggle), Button Lighting (GPIO 46: GH Lighting toggle); Button 3 (GPIO 40) liberated, Button 4 (GPIO 41) abandoned due to damaged silicon. |
| **PSU 1** | Switching Power Supply 12V 5A (60W) | 1 | 220V AC in, 12V DC out | DC Power | **READY**: Powers 12V DC pumps, fan, and buck converter |
| **PSU 2** | LM2596 Step-down Buck Converter Module | 1 | 12V DC in, 5.05V DC out | DC Power (3A max) | **READY**: Powers ESP32 5V rail and logic modules |
| **AC-IN** | 3-in-1 AC Power Inlet Socket with Fuse & Switch | 1 | 250V AC 10A | Mains Power Entry | **READY**: Master power disconnect and fuse protection |
| **ACT-PUMP1** | Pompa Besar Sumur (Deep Well Submersible) | 1 | 220V AC Mains | Switched by PCF8574 I2C Expander (0x20) P0 (Relay IN1) | **READY**: Raw water replenishment into storage tank |
| **ACT-PUMP2** | Pompa Besar Distribusi / Fertigasi GH-1 | 1 | 220V AC Mains | Switched by PCF8574 I2C Expander (0x20) P1 (Relay IN2) | **READY**: Greenhouse 1 nutrition irrigation loop |
| **ACT-SUB12** | Raw Submersible Pump 1 (12V DC) | 1 | 12V DC | Switched by MOSFET Module #1 (GPIO 4) | **READY**: Tank replenishment into central mixing tank |
| **ACT-DOSE-A**| Dosing Pump A (Peristaltic 12V DC) | 1 | 12V DC | Switched by MOSFET Module #2 (GPIO 5) | **READY**: Concentrated nutrient solution A dosing |
| **ACT-DOSE-B**| Dosing Pump B (Peristaltic 12V DC) | 1 | 12V DC | Switched by MOSFET Module #3 (GPIO 6) | **READY**: Concentrated nutrient B / pH buffer dosing |
| **ACT-FAN** | Cooling / Exhaust Fan 12V DC | 1 | 12V DC | Switched by MOSFET Module #4 (GPIO 7) | **READY**: Cabinet ventilation / thermal control |
| **ACT-BUZZ** | 5V Active Acoustic Alarm Sounder | 1 | 5V DC (~30mA) | Switched by MOSFET Module #5 (GPIO 18) | **READY**: Acoustic system error / alarm annunciator |
| **DMM** | Digital Multimeter (DMM) with Probes | 1 | Battery | Test & Measurement | **READY**: Essential pre-power and bring-up verification tool |

---

## 2. Final ESP32-S3 Pin Map

This pin mapping is identical to `esp32/main/config/pin_config.h` and must not be altered:

| GPIO Pin | Function / Target Module | Direction | Electrical Domain | Active State / Note |
|---|---|---|---|---|
| **GPIO 1** | Greenhouse Temp & Humidity (DHT22 / AM2302) | BIDIR | 3.3V Logic | Single-wire digital bus (Temp & RH). Migrated from physically fried GPIO 41. |
| **GPIO 2** | Liberated Clean Native Pin / Spare | I/O | 3.3V Logic | Formerly Relay Ch 2 (Distribution Pump, offloaded to PCF8574 P1). Available for future expansion. |
| **GPIO 4** | Raw Submersible Pump 1 MOSFET Trigger | OUTPUT | 3.3V Logic → MOSFET Gate | Active-HIGH (1 = Run, 0 = Safe OFF) |
| **GPIO 5** | Dosing Pump A MOSFET Trigger | OUTPUT | 3.3V Logic → MOSFET Gate | Active-HIGH (1 = Run, 0 = Safe OFF) |
| **GPIO 6** | Dosing Pump B MOSFET Trigger | OUTPUT | 3.3V Logic → MOSFET Gate | Active-HIGH (1 = Run, 0 = Safe OFF) |
| **GPIO 7** | Cabinet Cooling Fan MOSFET Trigger | OUTPUT | 3.3V Logic → MOSFET Gate | Active-HIGH (1 = Fan ON, 0 = Safe OFF) |
| **GPIO 8** | I2C SDA (DS3231 RTC / PCF8574) | BIDIR | 3.3V Logic | Pull-up 4.7kΩ to 3.3V |
| **GPIO 9** | I2C SCL (DS3231 RTC / PCF8574) | OUTPUT | 3.3V Logic | Pull-up 4.7kΩ to 3.3V |
| **GPIO 10** | Lower Float Switch (Dry-Run Protection) | INPUT | 3.3V Logic (Internal pullup) | Low = Dry (Trip), High = Normal (SAFETY AUTHORITY). Left-16 (ex-Relay Ch 3). |
| **GPIO 11** | SPI SCK (Shared SPI Clock) | OUTPUT | 3.3V Logic | TFT, MicroSD (W5500 not in canonical active map) |
| **GPIO 12** | SPI MOSI (Master Out Slave In) | OUTPUT | 3.3V Logic | TFT, MicroSD (W5500 not in canonical active map) |
| **GPIO 13** | SPI MISO (Master In Slave Out) | INPUT | 3.3V Logic | W5500, MicroSD |
| **GPIO 14** | TFT Display Chip Select (CS) | OUTPUT | 3.3V Logic | Active-Low |
| **GPIO 15** | ZJ-B1 Flow Sensor Pulse Input | INPUT | 3.3V Logic (Level shifted) | Interrupt on Rising Edge (Active Raw Water Meter) |
| **GPIO 16** | Liberated Spare GPIO Header Pin | I/O | 3.3V Logic | Clean spare GPIO (ex-FS400A) |
| **GPIO 17** | DS18B20 1-Wire Temperature Data | BIDIR | 3.3V Logic | Pull-up 4.7kΩ to 3.3V |
| **GPIO 18** | Active Alarm Buzzer (via MOSFET #5) | OUTPUT | 3.3V Logic → MOSFET Gate | Active-HIGH (1 = Buzzer ON, 0 = Safe OFF) |
| **GPIO 0** | Button 1: TFT Display Switch | INPUT | 3.3V Logic (Internal pullup) | Active-Low (Pressed = 0). Cycles ST7735 screen. Boot strap caveat. |
| **GPIO 21** | TFT Display Data / Command (DC) | OUTPUT | 3.3V Logic | High = Data, Low = Command |
| **GPIO 38** | DevKitC-1 Onboard RGB LED (WS2812 DIN)| OUTPUT | 3.3V Logic | Hardwired onboard addressable RGB LED |
| **GPIO 39** | Button 2: Well Pump Manual Toggle | INPUT | 3.3V Logic (Internal pullup) | Active-Low (0 = Pressed). State 1: ON (5-min timer), State 2: OFF. Float interlocked. |
| **GPIO 40** | Liberated Clean Native Pin / Spare | I/O | 3.3V Logic | Formerly Relay Ch 4 (Mixing Pond Pumps, offloaded to PCF8574 P3). Available for future expansion. |
| **GPIO 41** | FATAL FORBIDDEN (PHYSICALLY DAMAGED) | N/A | High-Z | Physically damaged silicon due to reverse polarity. Do NOT connect external wire. |
| **GPIO 42** | TFT Display Reset (RST) | OUTPUT | 3.3V Logic | Active-Low |
| **GPIO 46** | Greenhouse Lighting Manual Toggle (Button) | INPUT | 3.3V Logic (Internal pullup) | Active-LOW (0 = Pressed). Momentary toggle for Greenhouse Lighting. Safe at boot (HIGH). |
| **GPIO 47** | Anti-Theft Tamper Loop (Pump Security) | INPUT | 3.3V Logic (Internal pullup) | Closed loop to GND = OK (0), Cut/Open = TAMPER TRIP (1) |
| **GPIO 48** | MicroSD Card Slot Chip Select (CS) | OUTPUT | 3.3V Logic | Active-Low (Onboard RGB LED line caveat) |

> **RESERVED PINS (DO NOT WIRE / DO NOT REASSIGN):**
> GPIO 3 (Strapping JTAG), GPIO 19 (Native USB D-), GPIO 20 (Native USB D+), GPIO 26–37 (Internal Octal Flash / Octal PSRAM — GPIO 35–37 broken out on header are FATAL if touched), GPIO 43–44 (UART0 TX/RX console), GPIO 45–46 (Strapping VDD_SPI / ROM).
> GPIO 22–25 do not exist in ESP32-S3 silicon.

---

## 3. Power-Domain Overview & Electrical Isolation

The controller enclosure contains three strictly segregated power domains:

```text
┌──────────────────────────────────────────────────────────────────────────────┐
│ DOMAIN 1: LOW-VOLTAGE ELECTRONICS (3.3V & 5V DC)                             │
│ ESP32-S3, W5500, DS3231, TFT Display, MicroSD, Pull-up resistors             │
│ Ground: GND_LV (Isolated Clean Signal Ground)                                │
└──────────────────────────────────────────────────────────────────────────────┘
                              ▲
                 [Optocouplers / Galvanic Barrier]
                              ▼
┌──────────────────────────────────────────────────────────────────────────────┐
│ DOMAIN 2: AUXILIARY DC POWER (12V DC)                                        │
│ Dosing Pump A, Dosing Pump B, Cabinet Cooling Fan, Relay Coils               │
│ Ground: GND_12V (Power Ground — do NOT connect directly to ESP32 pins!)       │
└──────────────────────────────────────────────────────────────────────────────┘
                              ▲
                 [Electromechanical Relay Air-Gap Contacts]
                              ▼
┌──────────────────────────────────────────────────────────────────────────────┐
│ DOMAIN 3: MAINS HIGH-VOLTAGE (220V–240V AC 50Hz)                             │
│ Deep Well Pump, Distribution Pump, Raw Water Submersible Pump                │
│ Live (L), Neutral (N), Protective Earth (PE)                                 │
└──────────────────────────────────────────────────────────────────────────────┘
```

### Critical Grounding & Isolation Rules
1. **Never tie GND_LV directly to AC Neutral (N) or AC Live (L).** This would cause catastrophic destruction and fatal shock hazard.
2. **Protective Earth (PE):** Connect green/yellow earth wire directly to the enclosure mounting chassis, DIN rail, and metallic pump bodies.
3. **Optocoupler Isolation:** The 8-channel relay board MUST use a separate jumper setup (remove `VCC-JDVCC` jumper):
   - `VCC` pin connects to ESP32 5V (powers optocoupler LEDs).
   - `JD-VCC` pin connects to 12V PSU (or 5V auxiliary supply) powering relay electromagnetic coils.
   - `GND` on relay logic header remains isolated from coil ground where possible.
4. **Inductive Kickback Protection:** Every 12V DC inductive load (dosing pumps, 12V DC fans) MUST have a reverse-biased flyback diode (e.g. 1N4007 or UF4007) wired in parallel directly across the load terminals.
5. **AC Contact Snubbers:** AC pumps should have an RC snubber network (100Ω + 0.1µF 630V AC rated) across the relay contacts to extinguish inductive arcing.

---

## 4. Detailed Wiring Instructions

### 4.1. Power Supplies & Regulators
1. AC Mains Line (L) passes through a 2-pole 10A Miniature Circuit Breaker (MCB) on the DIN rail.
2. Neutral (N) and Earth (PE) connect to dedicated terminal distribution blocks.
3. Connect 220V AC input of the 12V DC PSU to the switched MCB output.
4. Connect 12V DC output of PSU to the DC-DC step-down buck converter (input side).
5. Adjust or verify the buck converter output voltage to exactly **5.05V DC ± 0.05V** before connecting to the ESP32.
6. Connect buck converter 5V output to the ESP32 `5V` (or `Vin`) pin and `GND` to ESP32 `GND`.

### 4.2. Output Actuators (Relay Modules & MOSFET Drivers)
| Channel | Output Pin | Driver Module | Contact / Power Wiring | Load Controlled | Load Type |
|---|---|---|---|---|---|
| **Relay 1** | GPIO 1 | 4-Ch Relay Board Ch 1 (IN1) | 220V AC Live (COM1) → NO1 → Well Pump L | Deep Well Submersible Pump | 220V AC Mains |
| **Relay 2** | GPIO 2 | 4-Ch Relay Board Ch 2 (IN2) | 220V AC Live (COM2) → NO2 → Dist Pump L | Fertigation Booster Pump GH-1 | 220V AC Mains |
| **Relay 3** | GPIO 10 | 4-Ch Relay Board Ch 3 (IN3) | Kontaktor Koil A1/A2 | 2x Greenhouse Blower Fans | 220V AC |
| **Relay 4** | GPIO 40 | 4-Ch Relay Board Ch 4 (IN4) | 220V AC Live (COM4) → NO4 → Mixing Pump L | Mixing Pond Pumps | 220V AC |
| **MOSFET 1** | GPIO 4 | MOSFET Module #1 (15A) | 12V DC Pos → Drain/Source → Raw Submersible (+) | Raw Submersible Pump 1 | 12V DC |
| **MOSFET 2** | GPIO 5 | MOSFET Module #2 (15A) | 12V DC Pos → Drain/Source → Dosing A (+) | Peristaltic Dosing Pump A | 12V DC (Nutrient) |
| **MOSFET 3** | GPIO 6 | MOSFET Module #3 (15A) | 12V DC Pos → Drain/Source → Dosing B (+) | Peristaltic Dosing Pump B | 12V DC (Acid/Nutrient) |
| **MOSFET 4** | GPIO 7 | MOSFET Module #4 (15A) | 12V DC Pos → Drain/Source → Fan (+) | Cabinet / Exhaust Fan | 12V DC |
| **MOSFET 5** | GPIO 18 | MOSFET Module #5 (15A) | 5V DC Pos → Drain/Source → Buzzer (+) | Active Alarm Buzzer | 5V DC (~30mA) |

*Note: All loads are wired to Normally Open (NO) terminals or active-high MOSFET gates so they remain strictly de-energized during power-off or boot safe clamp.*

### 4.3. Sensors & Level Switches
- **ZJ-B1 (Raw Water Flow Sensor):**
  - Model: ZJ-B1 (1–25 L/min, ≤ 1.75 MPa).
  - Role: Raw water transfer measurement (Raw Water → Mixing Tank).
  - Red wire: Connect to +5V DC.
  - Black wire: Connect to GND_LV.
  - Yellow wire (Signal): Connect to GPIO 15 via resistive voltage divider (2.2kΩ / 3.3kΩ) to ensure signal does not exceed 3.3V into GPIO 15.
  - Calibration: UNVERIFIED / CALIBRATION REQUIRED.
- **FS400A G1" (Fertigation Flow Sensor):**
  - Model: FS400A G1" (1–60 L/min, ≤ 1.75 MPa).
  - Role: Fertigation delivery measurement, monitoring, and telemetry.
  - Red wire: Connect to +5V DC (IN / Positive).
  - Black wire: Connect to GND_LV (GND / Negative).
  - Yellow wire (Signal): Connect to GPIO 16 via resistive voltage divider (2.2kΩ / 3.3kΩ) to 3.3V (OUT / signal).
  - Canonical characteristic: F = 4.8 * Q (288 pulses/L); physical calibration is still required.
- **DS18B20 (Water Temperature):**
  - Red wire (VCC): Connect to 3.3V DC.
  - Black wire (GND): Connect to GND_LV.
  - Yellow/White wire (Data): Connect to GPIO 17. Solder a 4.7kΩ pull-up resistor between Data and 3.3V.
- **Lower Float Switch (Safety STOP POINT / Dry-Run Interlock):**
  - Terminal A: Connect to GPIO 10 (Header Kiri Pin 16, ex-Relay Ch 3).
  - Terminal B: Connect to GND_LV.
  - Switch is oriented such that when water level is sufficient, float is raised (open contact with internal pull-up = 3.3V HIGH). When water drops to minimum safety level, float drops (closes contact to GND_LV = 0V LOW).
  - Firmware / Safety layer behavior: Lower float acts as the mandatory hardware safety STOP POINT for distribution/fertigation and feed pumps. Both manual commands and scheduler execution are immediately blocked/stopped when float is LOW.
- **Tank Capacity & High-Level Architecture (No Upper Float):**
  - Sensor tank full / upper float is **TIDAK DIGUNAKAN**.
  - Tank volume is strictly controlled via UI target volume input with capacity boundary validation (volume target cannot exceed configured tank capacity). No hardware upper float is wired.

### 4.4. Physical Operator Buttons
All buttons are momentary switches wired between the GPIO pin and clean `GND_LV`. The internal pull-up resistor on the ESP32 holds the line at 3.3V when open; depressing the button pulls the line to 0V:
- **Button 1 (TFT Screen Switch):** GPIO 0 to Button Pin 1; Button Pin 2 to GND_LV (Onboard BOOT switch or external NO button; must be released during boot).
- **Button 2 (Well Pump Manual Toggle):** GPIO 39 to Button Pin 1; Button Pin 2 to GND_LV (5-minute auto-off timer).
- **Button Lighting (Greenhouse Lighting Toggle):** GPIO 46 to Button Pin 1; Button Pin 2 to GND_LV.
- **Button 3 (ex-GPIO 40):** RETIRED / Liberated clean GPIO spare (Mixing Pump offloaded to PCF8574 P3).
- **Button 4 (ex-GPIO 41):** ABANDONED / Damaged silicon due to reverse polarity (DHT22 migrated to clean native GPIO 1). Do NOT wire.

### 4.5. SPI Peripheral Bus Wiring
The SPI bus (SCK: 11, MOSI: 12, MISO: 13) is shared by the TFT Display and MicroSD Card Module (EasyWare EP000094). W5500 is not assigned in the canonical pin map and must not be wired. Keep wire lengths under 15 cm:
- **W5500 Ethernet:** BLOCKED / DO NOT WIRE — the canonical hardware pin map does not assign W5500 CS/INT/RESET.
- **TFT Display (ST7735 1.8" 128×160 SPI):** SCK → GPIO 11, MOSI → GPIO 12, CS → GPIO 14, DC → GPIO 21, RST → GPIO 42, VCC → 3.3V / 5V, GND → GND_LV. (Hardware controller: ST7735. Do NOT substitute with 2.4" or 2.8" or ILI9341/ST7789).
- **MicroSD Adapter Module (EasyWare Part#: EP000094):** SCK → GPIO 11, MOSI → GPIO 12, MISO → GPIO 13, CS → GPIO 48, VCC → 5V DC Rail (LM2596 OUT+), GND → GND_LV. (*Standalone module with onboard 3.3V LDO regulator and level converter; VCC must be connected to 5V rail*).

---

## 5. Driver & Interface Requirements

1. **Relay Boards:** Must use optocoupled transistor buffers (e.g. PC817 + ULN2803 or discrete NPN). The ESP32 cannot source coil current directly from GPIO.
2. **Pull-Up Resistors:**
   - I2C (GPIO 8 / GPIO 9): External 4.7kΩ pull-up resistors to 3.3V.
   - 1-Wire DS18B20 (GPIO 17): External 4.7kΩ pull-up resistor to 3.3V.
3. **Wire Sizing:**
   - Low-voltage signals: 24 AWG or 26 AWG stranded copper.
   - 12V DC power lines: 18 AWG stranded copper.
   - 220V AC pump circuits: 14 AWG or 16 AWG (minimum 1.5 mm²) copper wire rated for 600V.

---

## 6. Connector & Wire Labeling Conventions

To prevent miswiring during field servicing, apply heat-shrink or printed wire markers at both ends of each conductor:

- **Power Wiring:**
  - `AC-L`: 220V AC Live (Brown or Black)
  - `AC-N`: 220V AC Neutral (Blue)
  - `AC-PE`: Earth Ground (Green/Yellow)
  - `+12V`: 12V DC Positive (Red)
  - `GND-12V`: 12V DC Return (Black)
  - `+5V`: 5V Regulated (Orange)
  - `+3V3`: 3.3V Logic Supply (Yellow)
  - `GND-LV`: Clean Signal Ground (Gray or White)
- **Signal Wiring:**
  - `REL-1` through `REL-7`: Actuator control channels
  - `SEN-FLOW1`, `SEN-FLOW2`: Flow pulse inputs
  - `SEN-TEMP`: DS18B20 1-Wire signal
  - `SW-FLOAT-L`: Lower float switch
  - `BTN-MODE`, `BTN-MAN-A`, `BTN-MAN-B`, `BTN-DIST`: Push buttons
  - `SPI-CLK`, `SPI-MOSI`, `SPI-MISO`: SPI Bus lines
  - `CS-ETH`, `CS-TFT`, `CS-MICROSD`: Chip select lines

---

## 7. Step-by-Step Physical Assembly Order

1. **Chassis & DIN Rail Mounting:**
   - Mount DIN rail sections securely inside the IP65 enclosure.
   - Install 2-pole AC MCB, 12V power supply, 5V buck converter, terminal blocks, and relay board on the DIN rail.
2. **Mains AC Wiring:**
   - Route AC inlet cable through lower-right cable gland.
   - Wire Live into MCB, Neutral into neutral busbar, and PE to the chassis ground stud.
   - Wire MCB output to 12V PSU AC input and relay common terminals (COM1, COM2, COM3).
   - *Keep AC wiring physically separated by at least 50mm from low-voltage signal lines.*
3. **12V DC Subsystem Wiring:**
   - Wire 12V PSU output to the relay JD-VCC header (if 12V coils), DC buck converter input, and relay COM4/COM5/COM6.
   - Wire dosing pump outputs through lower-middle cable glands.
4. **Low-Voltage Subsystem Wiring:**
   - Mount ESP32 carrier / breakout board.
   - Wire 5V and GND_LV from buck converter output to ESP32.
   - Mount W5500, DS3231 RTC, MicroSD module, and TFT display.
   - Wire SPI bus, I2C bus, and individual chip-select lines.
5. **Sensor & Button Wiring:**
   - Route sensor cables through lower-left cable glands.
   - Install pull-up resistors for DS18B20 and level dividers for flow meters.
   - Wire buttons on the enclosure front lid: Button 1 (GPIO 0), Button 2 (GPIO 39), Button Lighting (GPIO 46). Button 3 (GPIO 40) is liberated spare and Button 4 (GPIO 41) is abandoned.
6. **Final Mechanical Inspection:**
   - Tighten all screw terminal blocks.
   - Secure wire bundles with nylon zip ties and slotted trunking.

---

## 8. Pre-Power Inspection Checklist

Before connecting any power source, inspect the following:

- [ ] **Visual Separation:** Minimum 50mm clearance between AC mains and DC low-voltage wiring.
- [ ] **Ground Continuity:** Resistance between AC Earth stud, DIN rail, and chassis metal < 0.5Ω.
- [ ] **No Cross-Domain Shorts:** Megohmmeter or multimeter check between AC Live/Neutral and DC GND_LV confirms infinite resistance (> 20MΩ).
- [ ] **Terminal Tightness:** Tug test performed on every screw terminal; no loose wire strands.
- [ ] **Capacitor & Diode Polarity:** Buck converter and flyback diodes oriented correctly.
- [ ] **Relay Jumper Setup:** VCC and JD-VCC properly configured for isolated operation.
- [ ] **Fuse / Breaker Rating:** MCB rated at 10A or lower; DC PSU protected.

---

## 9. First Power-Up Procedure

Follow this strict sequence to prevent component damage:

1. **Stage 1 — DC Power Supply Only:**
   - Disconnect ESP32 and all sensors from the power bus.
   - Leave AC pump circuits disconnected.
   - Turn ON the AC MCB.
   - Measure 12V PSU output: Verify **12.0V ± 0.3V DC**.
   - Measure 5V buck converter output: Verify **5.0V to 5.1V DC**.
   - Turn OFF MCB.
2. **Stage 2 — ESP32 Safe Boot Verification:**
   - Connect 5V and GND to the ESP32. Keep actuator loads disconnected.
   - Turn ON MCB.
   - Verify ESP32 power LED illuminates steady without heat or smoke.
   - Measure GPIO 1, 2, 4, 5, 6, 7, 18 with multimeter: All pins must read **0.0V (Logic LOW)** during boot.
   - Turn OFF MCB.
3. **Stage 3 — Full Control Electronics:**
   - Reconnect relay inputs, sensors, W5500, display, and buttons.
   - Power ON. Verify display lights up and no relay chatters.

---

## 10. Continuity & Short-Circuit Verification

Use a digital multimeter in continuity / resistance mode:

| Test Points | Expected Value | Fault Condition & Action |
|---|---|---|
| +5V Rail to GND_LV | > 10kΩ (charging curve) | 0Ω indicates short circuit; do NOT apply power! |
| +3.3V Rail to GND_LV | > 5kΩ (charging curve) | 0Ω indicates fried chip or solder bridge. |
| 12V Rail to GND_12V | > 5kΩ | Short on 12V line or reverse diode. |
| AC Live to GND_LV | Open Circuit (OL / ∞) | Isolation barrier breach! Inspect relay isolation immediately. |
| AC Neutral to GND_LV | Open Circuit (OL / ∞) | Isolation barrier breach! Danger of electrocution. |
| AC Earth to Metal Chassis | < 0.2Ω | Inadequate earthing; improve bonding connection. |

---

## 11. GPIO Bring-Up Test Procedure

With firmware installed, verify hardware pin states using console logs or test commands:

1. **Boot Clamp Check:**
   - Monitor UART serial console at 115200 baud (`GPIO 43/44`).
   - Check log output: `[ACTUATOR_HAL] Boot safe clamp: All 9 mapped actuator channels forced to their documented safe-off state`.
   - Relay LEDs on the 8-channel board must remain dark.
2. **Button Read Test:**
   - Press MODE button (GPIO 0): Console should report TFT display screen switch.
   - Press MANUAL A button (GPIO 39): Console should report Well Pump manual toggle.
   - Press LIGHTING button (GPIO 46): Console should report Greenhouse Lighting toggle.
   - Button 3 (GPIO 40): RETIRED / Liberated clean spare GPIO; Mixing Pump offloaded to PCF8574 P3.
   - Button 4 (GPIO 41): ABANDONED / Damaged silicon; physical terminal must remain disconnected. DHT22 active on clean native GPIO 1.

---

## 12. Sensor Verification Procedure

1. **DS18B20 Temperature:**
   - Submerge probe in room temperature water. Verify telemetry shows ~24°C–28°C.
   - Dip into warm water. Verify temperature reading updates within 2 seconds.
2. **Flow Sensor ZJ-B1:**
   - Run a controlled water flow through the sensor.
   - Verify pulse counts increment and telemetry flow reflects positive measured input. Physical identity/calibration must follow the canonical pin-map discrepancy resolution.
3. **Lower Float Switch:**
   - Lift float: Telemetry reports `dryRunProtectionActive: false`.
   - Drop float: Telemetry reports `dryRunProtectionActive: true` and safety monitor logs dry-run warning.

---

## 13. Actuator Verification Procedure

Test each output channel individually with dummy loads or multimeter:

1. **Dosing Pump A & B:**
   - Trigger manual test run from UI or REST API (`POST /api/v1/commands`).
   - Verify relay clicks ON, 12V is applied, and peristaltic motor rotates.
2. **Cooling Fan:**
   - Check that cooling fan turns ON when temperature exceeds 45°C or test command issued.
3. **Well Pump & Distribution Pump Relays:**
   - Verify relay NO contact closes and voltage reaches AC output terminals.

---

## 14. Network Bring-Up Procedure

1. Configure the supported Wi-Fi network path for commissioning. W5500 is **BLOCKED / DO NOT WIRE** because the canonical pin map does not define W5500 CS/INT/RESET.
2. Ping controller IP (DHCP assigned or configured static address):
   ```bash
   ping <ESP32_IP>
   ```
4. Perform HTTP Health check:
   ```bash
   curl -i http://<ESP32_IP>/api/v1/health
   ```
   Verify HTTP 200 OK response with JSON payload.

---

## 15. Safe-State & Emergency Stop Verification

1. **Software Emergency Stop:**
   - Send `POST /api/v1/commands/emergency-stop` from UI or terminal.
   - Measure all 9 mapped actuator pins: All must immediately enter their documented safe-off level (relays drop out).
   - Verify system latches in E-stop state and rejects subsequent pump start commands until resumed.
2. **Hardware Power Interruption:**
   - Cut main power breaker while pumps are active.
   - Restore breaker: Verify controller boots cleanly with all pumps remaining **OFF** until commanded.

---

## 16. Firmware Flashing & Configuration

1. Connect PC to ESP32-S3 USB port (`GPIO 19/20 USB` or UART bridge `GPIO 43/44`).
2. Flash firmware image using ESP-IDF:
   ```bash
   idf.py -p COM_PORT flash monitor
   ```
3. Verify partition table initializes: NVS (`0x9000`), Storage (`0x10000`), Factory (`0x20000`), SPIFFS (`0x620000`).
4. Perform clock synchronization:
   ```bash
   curl -X POST http://<ESP32_IP>/api/v1/clock-sync \
     -H "Content-Type: application/json" \
     -d "{\"utcNow\":\"2026-09-13T12:00:00Z\",\"source\":\"UI\"}"
   ```

---

## 17. Troubleshooting Guide

| Symptom / Fault | Potential Cause | Diagnostic & Rectification |
|---|---|---|
| **ESP32 loops in boot crash / Brownout** | Insufficient 5V supply current | Verify buck converter can deliver 2A–3A peak. Replace thin USB cable with direct 18 AWG power wires. |
| **Pumps turn ON briefly at boot** | Active-low relay board inverted logic or floating inputs | Ensure relay is connected to Normally Open (NO) terminals. Firmware defaults to Active-LOW (`ACTUATOR_ACTIVE_LEVEL = 0`) with inactive pin state forced to HIGH (3.3V) with pull-up. |
| **W5500 Ethernet not detected** | No canonical physical mapping | Do not wire W5500 in the current commissioning. Use Wi-Fi; W5500 remains BLOCKED until a future authoritative pin-map update. |
| **DS18B20 reads -127°C or 85°C** | Missing 4.7kΩ pull-up resistor | Solder 4.7kΩ resistor between Data (GPIO 17) and 3.3V. Check for loose terminal connection. |
| **Flow sensor registers zero pulses** | 5V signal not triggering 3.3V input | Verify voltage divider wiring and pulse input on oscilloscope or LED indicator. |
| **MicroSD Card mount failure** | Card format not FAT32 or loose CS | Format MicroSD as FAT32 (32KB cluster). Check MicroSD CS pin is wired to GPIO 48 (`PIN_MICROSD_CS`). |

---

## 18. Final Commissioning Checklist (PASS / FAIL)

Every item on this checklist must be inspected, verified, and signed off before handing the system over for live agricultural production:

| Item # | Verification Criteria | Status | Sign-off / Notes |
|---|---|---|---|
| **C-01** | Low-voltage and mains AC wiring physically separated by > 50mm | [ ] PASS  [ ] FAIL | |
| **C-02** | Chassis protective earth continuity < 0.2Ω | [ ] PASS  [ ] FAIL | |
| **C-03** | Isolation barrier between AC and DC grounds > 20MΩ | [ ] PASS  [ ] FAIL | |
| **C-04** | 5.05V DC buck converter voltage verified with DMM | [ ] PASS  [ ] FAIL | |
| **C-05** | Boot safe clamp verified: All 9 mapped output channels measure their documented safe-off level at boot | [ ] PASS  [ ] FAIL | |
| **C-06** | W5500 Ethernet is not installed/commissioned because no canonical pin mapping exists | [ ] BLOCKED | |
| **C-07** | DS3231 RTC maintains time across power-cycle | [ ] PASS  [ ] FAIL | |
| **C-08** | ZJ-B1 and FS400A flow sensors increment pulse counts under flow | [ ] PASS  [ ] FAIL | |
| **C-09** | DS18B20 temperature sensor returns valid ambient reading | [ ] PASS  [ ] FAIL | |
| **C-10** | Lower float switch triggers dry-run alarm when dropped | [ ] PASS  [ ] FAIL | |
| **C-11** | Emergency stop command immediately shuts off all actuators | [ ] PASS  [ ] FAIL | |
| **C-12** | Active panel inputs operate: Button 1 GPIO 0, Button 2 GPIO 39, Button Lighting GPIO 46; Button 3 at GPIO 40 is liberated spare; Button 4 GPIO 41 is abandoned due to damaged silicon | [ ] PASS  [ ] FAIL | |
| **C-13** | MicroSD card mounts and logs telemetry events | [ ] PASS  [ ] FAIL | |
| **C-14** | REST API responds to all 25 canonical routes in `UI_ESP32_OPENAPI.yaml` | [ ] PASS  [ ] FAIL | |
| **C-15** | UI connects directly over LAN and syncs crop-cycle state | [ ] PASS  [ ] FAIL | |

---

## Known Unknowns / Requires Physical Verification

> **VERIFY DATASHEET / HARDWARE MANUAL BEFORE CONNECTION:**
> 1. **Dosing Pump Operating Current:** Peristaltic pump surge current may vary between 0.5A and 1.8A depending on tube thickness and motor size. Verify PSU rating supports concurrent running of Pump A + Pump B.
> 2. **Deep Well Submersible AC Inrush:** Deep well pumps typically exhibit an inrush current of 4× to 7× running current. If the pump exceeds 1.5 kW (2 HP), an intermediate industrial contactor (magnetic switch) MUST be installed between the relay output and pump motor.
> 3. **Float Switch Contact Orientation:** Stainless steel float switches can be configured as Normally Open or Normally Closed by flipping the cylindrical float ring. Ensure the float orientation matches the firmware expectation (Float UP = Normal, Float DOWN = Dry-run trip).
> 4. **MicroSD Card Class:** Use Class 10 or Industrial Grade SLC/pSLC cards formatted FAT32. High-capacity SDXC cards (>32GB) must be reformatted with FAT32 cluster geometry.
