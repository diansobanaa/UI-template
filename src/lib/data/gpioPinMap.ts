/**
 * Canonical GPIO Pin Registry & Hardware Terminal Map
 * Authority: docs/ESP32_GPIO_PIN_MAP.md & esp32/main/config/pin_config.h
 * Target Board: ESP32-S3-WROOM-1-N16R8
 */

export type GpioPinCategory =
  | "ACTUATOR"
  | "SENSOR"
  | "SYSTEM_RESERVED"
  | "FATAL_FORBIDDEN";

export interface SupportedPinEquipment {
  componentId: string;
  name: string;
  supportedTypeId: string;
  role: string;
  category: "PUMP" | "ACTUATOR" | "SENSOR" | "LIGHT";
  scope: "SHARED" | "PER_GH" | "CONFIGURABLE";
  defaultActive: boolean;
  terminalName: string;
  voltage: string;
  polarity: "ACTIVE_LOW" | "ACTIVE_HIGH";
  parameters?: Record<string, any>;
  description: string;
}

export interface GpioPinDefinition {
  gpio: number;
  header: "Right" | "Left";
  pinNumber: number;
  terminalLabel: string;
  hardwareRole: string;
  category: GpioPinCategory;
  selectable: boolean;
  disabledReason?: string;
  equipment?: SupportedPinEquipment;
}

export const CANONICAL_GPIO_PIN_MAP: GpioPinDefinition[] = [
  // --- Standard Panel Actuators ---
  {
    gpio: 1,
    header: "Right",
    pinNumber: 4,
    terminalLabel: "GPIO 1 — TFT SPI3_HOST MOSI / SDA (ST7735)",
    hardwareRole: "TFT_MOSI",
    category: "SYSTEM_RESERVED",
    selectable: false,
    disabledReason: "Dedicated SPI3_HOST MOSI data line for ST7735 TFT display (isolated from MicroSD SPI2_HOST).",
  },
  {
    gpio: 2,
    header: "Right",
    pinNumber: 5,
    terminalLabel: "GPIO 2 — Digital In (Lower Float Switch GH 2)",
    hardwareRole: "LOWER_FLOAT_GH2",
    category: "SENSOR",
    selectable: true,
    equipment: {
      componentId: "float_lower_gh2",
      name: "Lower Float Switch GH 2",
      supportedTypeId: "lower-float",
      role: "LOWER_FLOAT_GH2",
      category: "SENSOR",
      scope: "PER_GH",
      defaultActive: true,
      terminalName: "Lower Float Switch GH 2 (Header Right-5)",
      voltage: "3.3V Internal Pull-Up",
      polarity: "ACTIVE_LOW",
      description: "Lower float switch for Greenhouse 2 on GPIO 2 (0 = Water OK, 1 = DRY).",
    }
  },
  {
    gpio: 4,
    header: "Left",
    pinNumber: 4,
    terminalLabel: "GPIO 4 — MOSFET Output 1 (Raw Submersible Pump 1 12V)",
    hardwareRole: "RAW_SUBMERSIBLE",
    category: "ACTUATOR",
    selectable: true,
    equipment: {
      componentId: "pump_submersible",
      name: "Raw Submersible Pump 1",
      supportedTypeId: "pump-12v-dc",
      role: "RAW_SUBMERSIBLE",
      category: "PUMP",
      scope: "SHARED",
      defaultActive: true,
      terminalName: "MOSFET Ch 1 (Raw Submersible)",
      voltage: "12V DC (MOSFET)",
      polarity: "ACTIVE_HIGH",
      description: "12V DC Submersible pump transferring water from raw reservoir into mixing tank via N-channel MOSFET module.",
    }
  },
  {
    gpio: 5,
    header: "Left",
    pinNumber: 5,
    terminalLabel: "GPIO 5 — MOSFET Ch 1 (Dosing Pump A 12V)",
    hardwareRole: "DOSING_A",
    category: "ACTUATOR",
    selectable: true,
    equipment: {
      componentId: "pump_dosing_a",
      name: "Nutrient Dosing Pump A (Stock A)",
      supportedTypeId: "pump-12v-dc",
      role: "DOSING_A",
      category: "PUMP",
      scope: "SHARED",
      defaultActive: true,
      terminalName: "MOSFET Driver Ch 1",
      voltage: "12V DC",
      polarity: "ACTIVE_HIGH",
      description: "12V DC Peristaltic pump dosing concentrated Stock A fertilizer.",
    }
  },
  {
    gpio: 6,
    header: "Left",
    pinNumber: 6,
    terminalLabel: "GPIO 6 — MOSFET Ch 2 (Dosing Pump B 12V)",
    hardwareRole: "DOSING_B",
    category: "ACTUATOR",
    selectable: true,
    equipment: {
      componentId: "pump_dosing_b",
      name: "Nutrient Dosing Pump B (Stock B)",
      supportedTypeId: "pump-12v-dc",
      role: "DOSING_B",
      category: "PUMP",
      scope: "SHARED",
      defaultActive: true,
      terminalName: "MOSFET Driver Ch 2",
      voltage: "12V DC",
      polarity: "ACTIVE_HIGH",
      description: "12V DC Peristaltic pump dosing concentrated Stock B / pH buffer.",
    }
  },
  {
    gpio: 7,
    header: "Left",
    pinNumber: 7,
    terminalLabel: "GPIO 7 — TFT SPI3_HOST SCK (ST7735)",
    hardwareRole: "TFT_SCK",
    category: "SYSTEM_RESERVED",
    selectable: false,
    disabledReason: "Dedicated SPI3_HOST clock line for ST7735 TFT display (isolated from MicroSD SPI2_HOST).",
  },
  {
    gpio: 10,
    header: "Left",
    pinNumber: 16,
    terminalLabel: "GPIO 10 — Digital In (Lower Float Switch)",
    hardwareRole: "FLOAT_LOWER",
    category: "SENSOR",
    selectable: true,
    equipment: {
      componentId: "float_lower",
      name: "Lower Float Switch (Dry-Run Protection)",
      supportedTypeId: "lower-float",
      role: "LOWER_FLOAT",
      category: "SENSOR",
      scope: "SHARED",
      defaultActive: true,
      terminalName: "Internal Pull-Up Digital Input",
      voltage: "3.3V",
      polarity: "ACTIVE_LOW",
      description: "CRITICAL HARDWARE INTERLOCK: Automatically cuts pump power when tank is empty (migrated to clean GPIO 10, Header Kiri Pin 16).",
    }
  },
  {
    gpio: 18,
    header: "Left",
    pinNumber: 11,
    terminalLabel: "GPIO 18 — MOSFET Module Gate (Active Alarm Buzzer)",
    hardwareRole: "ALARM_BUZZER",
    category: "ACTUATOR",
    selectable: true,
    equipment: {
      componentId: "buzzer_alarm",
      name: "Active Alarm Buzzer",
      supportedTypeId: "active-buzzer",
      role: "ALARM_BUZZER",
      category: "ACTUATOR",
      scope: "SHARED",
      defaultActive: true,
      terminalName: "MOSFET Driver Module",
      voltage: "5V DC (MOSFET Isolated)",
      polarity: "ACTIVE_HIGH",
      description: "Acoustic alarm annunciator (~85 dB @ 2.7 kHz) driven safely via N-channel MOSFET stage to protect ESP32 GPIO from ~30mA load.",
    }
  },
  {
    gpio: 40,
    header: "Right",
    pinNumber: 8,
    terminalLabel: "GPIO 40 — Spare / Liberated Native Pin (Ex-Relay Ch 4)",
    hardwareRole: "SPARE_GPIO",
    category: "ACTUATOR",
    selectable: false,
    disabledReason: "Liberated clean native GPIO (Mixing Pump migrated to PCF8574 P3). Available for future expansion.",
  },

  // --- Standard Sensors ---
  {
    gpio: 15,
    header: "Left",
    pinNumber: 8,
    terminalLabel: "GPIO 15 — Pulse In (Raw Flow Meter ZJ-B1 DN15)",
    hardwareRole: "FLOW_RAW",
    category: "SENSOR",
    selectable: true,
    equipment: {
      componentId: "flow_raw_zjb1",
      name: "Raw Water Flow Meter (ZJ-B1)",
      supportedTypeId: "flow-meter-zjb1",
      role: "FLOW_METER",
      category: "SENSOR",
      scope: "SHARED",
      defaultActive: true,
      terminalName: "Pulse Interrupt Terminal",
      voltage: "5V VCC / 3.3V Logic",
      polarity: "ACTIVE_HIGH",
      parameters: { k_factor: 5.0 },
      description: "Measures raw water transferred from deep well into mixing tank.",
    }
  },
  {
    gpio: 16,
    header: "Left",
    pinNumber: 9,
    terminalLabel: "GPIO 16 — MicroSD SPI2_HOST CS (EasyWare EP000094)",
    hardwareRole: "SD_CS",
    category: "SYSTEM_RESERVED",
    selectable: false,
    disabledReason: "Dedicated MicroSD Chip Select on clean GPIO 16 (Left-9, moved from GPIO 48 to eliminate WS2812 LED load).",
  },
  {
    gpio: 17,
    header: "Left",
    pinNumber: 10,
    terminalLabel: "GPIO 17 — 1-Wire Bus (DS18B20 Temp Sensor)",
    hardwareRole: "TEMP_DS18B20",
    category: "SENSOR",
    selectable: true,
    equipment: {
      componentId: "temp_ds18b20",
      name: "Mixing Tank Temperature (DS18B20)",
      supportedTypeId: "temperature-ds18b20",
      role: "TEMP_SENSOR",
      category: "SENSOR",
      scope: "SHARED",
      defaultActive: true,
      terminalName: "1-Wire Data Terminal (+ 4.7kΩ pull-up)",
      voltage: "3.3V",
      polarity: "ACTIVE_HIGH",
      description: "Digital temperature probe monitoring water temperature in mixing tank.",
    }
  },
  {
    gpio: 38,
    header: "Right",
    pinNumber: 10,
    terminalLabel: "GPIO 38 — RESERVED (Onboard WS2812 RGB)",
    hardwareRole: "RESERVED",
    category: "SYSTEM_RESERVED",
    selectable: false,
    equipment: {
      componentId: "onboard_ws2812",
      name: "Onboard Addressable RGB (WS2812)",
      supportedTypeId: "ws2812-led",
      role: "RESERVED",
      category: "LIGHT",
      scope: "SHARED",
      defaultActive: false,
      terminalName: "Internal PCB Route",
      voltage: "3.3V",
      polarity: "ACTIVE_HIGH",
      description: "Hardwired to onboard WS2812 RGB LED (DevKitC-1 v1.1). Unavailable for float sensors.",
    }
  },

  // --- Dedicated System & Safety Interlocks (Permanently Locked) ---
  {
    gpio: 47,
    header: "Right",
    pinNumber: 17,
    terminalLabel: "GPIO 47 — CRITICAL SAFETY: Anti-Theft Tamper Loop",
    hardwareRole: "TAMPER_LOOP",
    category: "SYSTEM_RESERVED",
    selectable: false,
    disabledReason: "Locked to Anti-Theft Tamper Loop safety interlock (Rule 4 Emergency Stop)",
  },
  {
    gpio: 8,
    header: "Left",
    pinNumber: 12,
    terminalLabel: "GPIO 8 — I2C SDA (DS3231 RTC / PCF8574 / BH1750 Lux / GY-SHT31)",
    hardwareRole: "I2C_SDA",
    category: "SYSTEM_RESERVED",
    selectable: false,
    disabledReason: "Shared I2C Data bus (+ 4.7kΩ pull-up to 3.3V, RTC 0x68, PCF8574 0x20, BH1750 0x23, GY-SHT31 0x44)",
  },
  {
    gpio: 9,
    header: "Left",
    pinNumber: 15,
    terminalLabel: "GPIO 9 — I2C SCL (DS3231 RTC / PCF8574 / BH1750 Lux / GY-SHT31)",
    hardwareRole: "I2C_SCL",
    category: "SYSTEM_RESERVED",
    selectable: false,
    disabledReason: "Shared I2C Clock bus (+ 4.7kΩ pull-up to 3.3V, RTC 0x68, PCF8574 0x20, BH1750 0x23, GY-SHT31 0x44)",
  },
  {
    gpio: 0,
    header: "Right",
    pinNumber: 14,
    terminalLabel: "GPIO 0 — BOOT Button / TFT Screen Switch",
    hardwareRole: "SYSTEM_BOOT",
    category: "SYSTEM_RESERVED",
    selectable: false,
    disabledReason: "Dedicated to BOOT button / TFT page switcher",
  },
  {
    gpio: 11,
    header: "Left",
    pinNumber: 17,
    terminalLabel: "GPIO 11 — MicroSD SPI2_HOST SCK (Dedicated)",
    hardwareRole: "SPI_SCK",
    category: "SYSTEM_RESERVED",
    selectable: false,
    disabledReason: "Dedicated SPI2_HOST clock bus for MicroSD Card Adapter (EasyWare EP000094)",
  },
  {
    gpio: 12,
    header: "Left",
    pinNumber: 18,
    terminalLabel: "GPIO 12 — MicroSD SPI2_HOST MOSI (Dedicated)",
    hardwareRole: "SPI_MOSI",
    category: "SYSTEM_RESERVED",
    selectable: false,
    disabledReason: "Dedicated SPI2_HOST MOSI data bus for MicroSD Card Adapter (EasyWare EP000094)",
  },
  {
    gpio: 13,
    header: "Left",
    pinNumber: 19,
    terminalLabel: "GPIO 13 — MicroSD SPI2_HOST MISO (Dedicated)",
    hardwareRole: "SPI_MISO",
    category: "SYSTEM_RESERVED",
    selectable: false,
    disabledReason: "Dedicated SPI2_HOST MISO data line for MicroSD Card Adapter (EasyWare EP000094)",
  },
  {
    gpio: 14,
    header: "Left",
    pinNumber: 20,
    terminalLabel: "GPIO 14 — TFT Display CS (SPI3_HOST Chip Select)",
    hardwareRole: "TFT_CS",
    category: "SYSTEM_RESERVED",
    selectable: false,
    disabledReason: "Dedicated TFT Display Chip Select on SPI3_HOST",
  },
  {
    gpio: 21,
    header: "Right",
    pinNumber: 18,
    terminalLabel: "GPIO 21 — TFT Display DC (Data/Command)",
    hardwareRole: "TFT_DC",
    category: "SYSTEM_RESERVED",
    selectable: false,
    disabledReason: "Dedicated TFT Display DC control signal",
  },
  {
    gpio: 39,
    header: "Right",
    pinNumber: 9,
    terminalLabel: "GPIO 39 — Panel Button (Manual Well Pump Toggle)",
    hardwareRole: "BTN_MANUAL",
    category: "SYSTEM_RESERVED",
    selectable: false,
    disabledReason: "Physical panel push button with 5-minute auto-off timer",
  },
  {
    gpio: 41,
    header: "Right",
    pinNumber: 7,
    terminalLabel: "GPIO 41 — FORBIDDEN: Damaged / Burned Silicon Breakdown",
    hardwareRole: "DAMAGED_PIN",
    category: "FATAL_FORBIDDEN",
    selectable: false,
    disabledReason: "FATAL HARDWARE DAMAGE: Internal ESD protection diode blown by reverse polarity; clamped to ~0.3V. Must remain disconnected.",
  },
  {
    gpio: 42,
    header: "Right",
    pinNumber: 6,
    terminalLabel: "GPIO 42 — TFT Display Hardware Reset",
    hardwareRole: "TFT_RST",
    category: "SYSTEM_RESERVED",
    selectable: false,
    disabledReason: "Dedicated TFT Display Reset line",
  },
  {
    gpio: 48,
    header: "Right",
    pinNumber: 16,
    terminalLabel: "GPIO 48 — RESERVED (Onboard WS2812 RGB DIN)",
    hardwareRole: "RESERVED",
    category: "SYSTEM_RESERVED",
    selectable: false,
    disabledReason: "Returned to onboard WS2812 RGB LED (MicroSD CS moved to clean GPIO 16 Left-9).",
  },

  // --- Fatal / Forbidden Pins ---
  {
    gpio: 3,
    header: "Left",
    pinNumber: 13,
    terminalLabel: "GPIO 3 — [FORBIDDEN: Strapping JTAG Boot]",
    hardwareRole: "STRAPPING_JTAG",
    category: "FATAL_FORBIDDEN",
    selectable: false,
    disabledReason: "Strapping pin; touching interferes with JTAG & bootloader",
  },
  {
    gpio: 19,
    header: "Right",
    pinNumber: 20,
    terminalLabel: "GPIO 19 — [FORBIDDEN: Native USB D-]",
    hardwareRole: "USB_D_NEG",
    category: "FATAL_FORBIDDEN",
    selectable: false,
    disabledReason: "Hardwired to onboard native USB-C PHY",
  },
  {
    gpio: 20,
    header: "Right",
    pinNumber: 19,
    terminalLabel: "GPIO 20 — [FORBIDDEN: Native USB D+]",
    hardwareRole: "USB_D_POS",
    category: "FATAL_FORBIDDEN",
    selectable: false,
    disabledReason: "Hardwired to onboard native USB-C PHY",
  },
  {
    gpio: 35,
    header: "Right",
    pinNumber: 13,
    terminalLabel: "GPIO 35 — [FATAL CRASH: Octal PSRAM IO6]",
    hardwareRole: "PSRAM_IO6",
    category: "FATAL_FORBIDDEN",
    selectable: false,
    disabledReason: "Touching or driving this pin crashes 8MB Octal PSRAM",
  },
  {
    gpio: 36,
    header: "Right",
    pinNumber: 12,
    terminalLabel: "GPIO 36 — [FATAL CRASH: Octal PSRAM IO7]",
    hardwareRole: "PSRAM_IO7",
    category: "FATAL_FORBIDDEN",
    selectable: false,
    disabledReason: "Touching or driving this pin crashes 8MB Octal PSRAM",
  },
  {
    gpio: 37,
    header: "Right",
    pinNumber: 11,
    terminalLabel: "GPIO 37 — [FATAL CRASH: Octal PSRAM DQS]",
    hardwareRole: "PSRAM_DQS",
    category: "FATAL_FORBIDDEN",
    selectable: false,
    disabledReason: "Touching or driving this pin crashes 8MB Octal PSRAM",
  },
  {
    gpio: 43,
    header: "Right",
    pinNumber: 2,
    terminalLabel: "GPIO 43 — [FORBIDDEN: Console UART0 TXD]",
    hardwareRole: "UART0_TX",
    category: "FATAL_FORBIDDEN",
    selectable: false,
    disabledReason: "Hardwired to USB-UART flashing console (COM port)",
  },
  {
    gpio: 44,
    header: "Right",
    pinNumber: 3,
    terminalLabel: "GPIO 44 — [FORBIDDEN: Console UART0 RXD]",
    hardwareRole: "UART0_RX",
    category: "FATAL_FORBIDDEN",
    selectable: false,
    disabledReason: "Hardwired to USB-UART flashing console (COM port)",
  },
  {
    gpio: 45,
    header: "Right",
    pinNumber: 15,
    terminalLabel: "GPIO 45 — [FATAL BRICK: Strapping VDD_SPI]",
    hardwareRole: "STRAPPING_VDD",
    category: "FATAL_FORBIDDEN",
    selectable: false,
    disabledReason: "Pulling HIGH drops Flash to 1.8V, bricking boot",
  },
  {
    gpio: 46,
    header: "Left",
    pinNumber: 14,
    terminalLabel: "GPIO 46 — Digital In (Physical Lighting Toggle Button)",
    hardwareRole: "BTN_LIGHTING",
    category: "ACTUATOR",
    selectable: false,
    disabledReason: "Dedicated momentary push button for Greenhouse Lighting manual toggle (Active-LOW, external pull-up)",
  },
];

export type HardwareModuleGroupId = "COMPLEX" | "GH1" | "GH2";

export interface HardwareModuleEntry {
  id: string;
  group: HardwareModuleGroupId;
  name: string;
  category: "ACTUATOR" | "SENSOR" | "BUS_SYSTEM";
  interfaceLabel: string;
  address: string;
  headerPin?: string;
  logicOrDomain: string;
  notes: string;
  statusKey?:
    | "wellPump"
    | "mixingPump"
    | "ghLighting"
    | "blowerFan"
    | "rawSubmersible"
    | "dosingA"
    | "dosingB"
    | "buzzer"
    | "distPump"
    | "distPumpGh2"
    | "valveGh1"
    | "valveGh2"
    | "floatLowerOk"
    | "floatLowerGh2Ok"
    | "tamperLoopOk"
    | "sht31Gh1"
    | "sht31Gh2"
    | "ds18b20"
    | "bh1750"
    | "flowRaw"
    | "pcf8574";
}

/**
 * Authoritative Read-Only Hardware Module Map grouped by Complex, GH 1, and GH 2.
 * Synced with esp32/main/config/pin_config.h & docs/ESP32_GPIO_PIN_MAP.md (SP-081).
 */
export const CANONICAL_HARDWARE_MODULES: HardwareModuleEntry[] = [
  // --- MODUL COMPLEX (SHARED INFRASTRUCTURE) ---
  {
    id: "pump_well",
    group: "COMPLEX",
    name: "Well Pump (Pompa Sumur)",
    category: "ACTUATOR",
    interfaceLabel: "I2C PCF8574 Relay",
    address: "I2C 0x20 · P0 (IN1)",
    logicOrDomain: "220V AC · Active-LOW (0=ON)",
    notes: "Pengisian tandon air baku dari sumur (max 15 menit).",
    statusKey: "wellPump",
  },
  {
    id: "pump_mixing",
    group: "COMPLEX",
    name: "Mixing Pond Pump (Shared GH 1 & GH 2)",
    category: "ACTUATOR",
    interfaceLabel: "I2C PCF8574 Relay",
    address: "I2C 0x20 · P3 (IN4)",
    logicOrDomain: "220V AC · Active-LOW (0=ON)",
    notes: "Pompa pengaduk bersama untuk GH 1 & GH 2 (percabangan 220V AC).",
    statusKey: "mixingPump",
  },
  {
    id: "gh_lighting",
    group: "COMPLEX",
    name: "Greenhouse Lighting",
    category: "ACTUATOR",
    interfaceLabel: "I2C PCF8574 Relay",
    address: "I2C 0x20 · P4 (IN5)",
    logicOrDomain: "220V AC · Active-LOW (0=ON)",
    notes: "Kontrol lampu greenhouse (Manual-ON + jadwal OFF).",
    statusKey: "ghLighting",
  },
  {
    id: "fan_blower",
    group: "COMPLEX",
    name: "Greenhouse Blower Fan",
    category: "ACTUATOR",
    interfaceLabel: "I2C PCF8574 Relay",
    address: "I2C 0x20 · P5 (IN6)",
    logicOrDomain: "220V AC · Active-LOW (0=ON)",
    notes: "Sirkulasi udara & pembuangan panas greenhouse.",
    statusKey: "blowerFan",
  },
  {
    id: "pump_submersible",
    group: "COMPLEX",
    name: "Raw Submersible Pump 1",
    category: "ACTUATOR",
    interfaceLabel: "Native GPIO MOSFET #1",
    address: "GPIO 4",
    headerPin: "Left-4",
    logicOrDomain: "12V DC · Active-HIGH (1=ON)",
    notes: "Transfer air baku ke tangki mixing melalui valve inlet GH 1 / GH 2.",
    statusKey: "rawSubmersible",
  },
  {
    id: "pump_dosing_a",
    group: "COMPLEX",
    name: "Nutrient Dosing Pump A (Stock A)",
    category: "ACTUATOR",
    interfaceLabel: "Native GPIO MOSFET #2",
    address: "GPIO 5",
    headerPin: "Left-5",
    logicOrDomain: "12V DC · Active-HIGH (1=ON)",
    notes: "Pompa peristaltik injeksi nutrisi pekat Stock A.",
    statusKey: "dosingA",
  },
  {
    id: "pump_dosing_b",
    group: "COMPLEX",
    name: "Nutrient Dosing Pump B (Stock B)",
    category: "ACTUATOR",
    interfaceLabel: "Native GPIO MOSFET #3",
    address: "GPIO 6",
    headerPin: "Left-6",
    logicOrDomain: "12V DC · Active-HIGH (1=ON)",
    notes: "Pompa peristaltik injeksi nutrisi pekat Stock B / pH.",
    statusKey: "dosingB",
  },
  {
    id: "buzzer_alarm",
    group: "COMPLEX",
    name: "Active Alarm Buzzer",
    category: "ACTUATOR",
    interfaceLabel: "Native GPIO MOSFET #5",
    address: "GPIO 18",
    headerPin: "Left-11",
    logicOrDomain: "5V DC · Active-HIGH (1=ON)",
    notes: "Sirine peringatan keamanan & fault kritis.",
    statusKey: "buzzer",
  },
  {
    id: "flow_raw_zjb1",
    group: "COMPLEX",
    name: "Raw Water Flow Meter (ZJ-B1 DN15)",
    category: "SENSOR",
    interfaceLabel: "Pulse Interrupt",
    address: "GPIO 15",
    headerPin: "Left-8",
    logicOrDomain: "5V VCC / 3.3V Divider",
    notes: "Pengukur volume pengisian air baku (1–25 L/min).",
    statusKey: "flowRaw",
  },
  {
    id: "temp_ds18b20",
    group: "COMPLEX",
    name: "Water Temp Probe (DS18B20)",
    category: "SENSOR",
    interfaceLabel: "1-Wire Bus (+4.7kΩ)",
    address: "GPIO 17",
    headerPin: "Left-10",
    logicOrDomain: "3.3V Logic",
    notes: "Sensor suhu air larutan tandon mixing.",
    statusKey: "ds18b20",
  },
  {
    id: "sensor_bh1750",
    group: "COMPLEX",
    name: "Ambient Light Sensor (BH1750)",
    category: "SENSOR",
    interfaceLabel: "I2C Bus (25 kHz)",
    address: "I2C 0x23 (SDA=8, SCL=9)",
    headerPin: "Left-12 / Left-15",
    logicOrDomain: "3.3V Logic",
    notes: "Sensor intensitas cahaya (Lux), alamat alt 0x5C.",
    statusKey: "bh1750",
  },
  {
    id: "tamper_loop",
    group: "COMPLEX",
    name: "Anti-Theft Tamper Loop",
    category: "SENSOR",
    interfaceLabel: "Digital In (Pull-Up)",
    address: "GPIO 47",
    headerPin: "Right-17",
    logicOrDomain: "3.3V · 0=OK, 1=OPEN",
    notes: "Loop keamanan anti-maling pompa (Latching Alarm).",
    statusKey: "tamperLoopOk",
  },
  {
    id: "pcf8574_expander",
    group: "COMPLEX",
    name: "PCF8574 8-Ch Relay Expander",
    category: "BUS_SYSTEM",
    interfaceLabel: "I2C Bus (25 kHz)",
    address: "I2C 0x20 (SDA=8, SCL=9)",
    headerPin: "Left-12 / Left-15",
    logicOrDomain: "3.3V Logic / 5V Relay",
    notes: "Ekspander I/O untuk 8 kanal relay P0–P7.",
    statusKey: "pcf8574",
  },
  {
    id: "rtc_ds3231",
    group: "COMPLEX",
    name: "DS3231 Precision RTC",
    category: "BUS_SYSTEM",
    interfaceLabel: "I2C Bus (25 kHz)",
    address: "I2C 0x68 (SDA=8, SCL=9)",
    headerPin: "Left-12 / Left-15",
    logicOrDomain: "3.3V Logic + Battery",
    notes: "Jam waktu nyata otoritatif (offline-safe).",
  },
  {
    id: "microsd_adapter",
    group: "COMPLEX",
    name: "MicroSD Adapter (EasyWare EP000094)",
    category: "BUS_SYSTEM",
    interfaceLabel: "Dedicated SPI2_HOST (1 MHz)",
    address: "SCK=11, MOSI=12, MISO=13, CS=16",
    headerPin: "Left-17..19, Left-9",
    logicOrDomain: "5V Rail (Onboard 3.3V LDO)",
    notes: "Penyimpanan telemetri, event log, dan recipe (terisolasi dari TFT).",
  },
  {
    id: "tft_st7735",
    group: "COMPLEX",
    name: "TFT ST7735 1.8\" Display (128×160)",
    category: "BUS_SYSTEM",
    interfaceLabel: "Dedicated SPI3_HOST (4 MHz)",
    address: "SCK=7, MOSI=1, CS=14, DC=21, RST=42",
    headerPin: "L-7, R-4, L-20, R-18, R-6",
    logicOrDomain: "3.3V Logic (Write-Only)",
    notes: "Layar diagnostik lokal terisolasi penuh pada SPI3_HOST.",
  },
  {
    id: "panel_buttons",
    group: "COMPLEX",
    name: "Panel Push Buttons (3 Tombol)",
    category: "BUS_SYSTEM",
    interfaceLabel: "Digital In (Pull-Up)",
    address: "GPIO 0, GPIO 39, GPIO 46",
    headerPin: "R-14, R-9, L-14",
    logicOrDomain: "3.3V · Active-LOW (0=Push)",
    notes: "GPIO 0: Ganti layar TFT · GPIO 39: Well Pump 5m · GPIO 46: Lampu.",
  },

  // --- MODUL GH 1 ---
  {
    id: "pump_dist",
    group: "GH1",
    name: "Fertigation Pump GH 1",
    category: "ACTUATOR",
    interfaceLabel: "I2C PCF8574 Relay",
    address: "I2C 0x20 · P1 (IN2)",
    logicOrDomain: "220V AC · Active-LOW (0=ON)",
    notes: "Pompa distribusi larutan nutrisi khusus Greenhouse 1.",
    statusKey: "distPump",
  },
  {
    id: "valve_gh1",
    group: "GH1",
    name: "Solenoid Valve Inlet GH 1",
    category: "ACTUATOR",
    interfaceLabel: "I2C PCF8574 Relay",
    address: "I2C 0x20 · P6 (IN7)",
    logicOrDomain: "Relay Switched · Active-LOW (0=ON)",
    notes: "Valve jalur masuk pengisian tangki mixing GH 1 (Opsi A, mutual exclusion).",
    statusKey: "valveGh1",
  },
  {
    id: "float_lower",
    group: "GH1",
    name: "Lower Float Switch GH 1",
    category: "SENSOR",
    interfaceLabel: "Digital In (Pull-Up)",
    address: "GPIO 10",
    headerPin: "Left-16",
    logicOrDomain: "3.3V · 0=OK, 1=DRY",
    notes: "Proteksi dry-run independen khusus pompa fertigasi GH 1.",
    statusKey: "floatLowerOk",
  },
  {
    id: "sht31_gh1",
    group: "GH1",
    name: "Temp & Humidity GH 1 (GY-SHT31)",
    category: "SENSOR",
    interfaceLabel: "I2C Bus (25 kHz)",
    address: "I2C 0x44 (ADR→GND/NC · SDA=8, SCL=9)",
    headerPin: "Left-12 / Left-15",
    logicOrDomain: "3.3V Logic",
    notes: "Sensor suhu udara & kelembapan relatif khusus Greenhouse 1.",
    statusKey: "sht31Gh1",
  },

  // --- MODUL GH 2 ---
  {
    id: "pump_dist_gh2",
    group: "GH2",
    name: "Fertigation Pump GH 2",
    category: "ACTUATOR",
    interfaceLabel: "I2C PCF8574 Relay",
    address: "I2C 0x20 · P2 (IN3)",
    logicOrDomain: "220V AC · Active-LOW (0=ON)",
    notes: "Pompa distribusi larutan nutrisi khusus Greenhouse 2.",
    statusKey: "distPumpGh2",
  },
  {
    id: "valve_gh2",
    group: "GH2",
    name: "Solenoid Valve Inlet GH 2",
    category: "ACTUATOR",
    interfaceLabel: "I2C PCF8574 Relay",
    address: "I2C 0x20 · P7 (IN8)",
    logicOrDomain: "Relay Switched · Active-LOW (0=ON)",
    notes: "Valve jalur masuk pengisian tangki mixing GH 2 (Opsi A, mutual exclusion).",
    statusKey: "valveGh2",
  },
  {
    id: "float_lower_gh2",
    group: "GH2",
    name: "Lower Float Switch GH 2",
    category: "SENSOR",
    interfaceLabel: "Digital In (Pull-Up)",
    address: "GPIO 2",
    headerPin: "Right-5",
    logicOrDomain: "3.3V · 0=OK, 1=DRY",
    notes: "Proteksi dry-run independen khusus pompa fertigasi GH 2.",
    statusKey: "floatLowerGh2Ok",
  },
  {
    id: "sht31_gh2",
    group: "GH2",
    name: "Temp & Humidity GH 2 (GY-SHT31)",
    category: "SENSOR",
    interfaceLabel: "I2C Bus (25 kHz)",
    address: "I2C 0x45 (ADR→VCC 3.3V · SDA=8, SCL=9)",
    headerPin: "Left-12 / Left-15",
    logicOrDomain: "3.3V Logic",
    notes: "Sensor suhu udara & kelembapan relatif khusus Greenhouse 2 (pin ADR jumper ke 3.3V).",
    statusKey: "sht31Gh2",
  },
];
