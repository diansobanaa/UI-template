# HARDWARE WIRING PRE-FLIGHT CHECKLIST

**Document Role:** Automated Quality Assurance & Consistency Checklist  
**Usage:** Must be executed and checked off whenever any GPIO assignment, peripheral, power rail, or wiring route is modified.  
**Parent Contract:** [HARDWARE_WIRING_MAP.md](file:///d:/template/docs/HARDWARE_WIRING_MAP.md)

---

## 1. Electrical & Pin Conflict Checklist

- [x] **GPIO tidak duplicate:** Setiap GPIO hanya dialokasikan untuk satu fungsi unik. Tidak ada GPIO yang digunakan oleh dua modul secara simultan (kecuali shared SPI bus: SCK=11, MOSI=12).
- [x] **GPIO memory reserved tidak digunakan:** GPIO 26–37 tidak dialokasikan untuk peripheral eksternal. GPIO 35, 36, 37 pada pin header diberi label FATAL DO NOT TOUCH.
- [x] **USB/UART GPIO tidak conflict:** GPIO 43 dan 44 dicadangkan secara eksklusif untuk UART0 console (COM3). GPIO 19 dan 20 dicadangkan secara eksklusif untuk native USB port.
- [x] **TFT & MicroSD SPI tidak conflict:** SPI2_HOST menggunakan SCK=11, MOSI=12, MISO=13. Chip select TFT terisolasi pada GPIO 14, dan chip select MicroSD Adapter (EasyWare EP000094) terisolasi pada GPIO 48.
- [x] **RTC tidak conflict:** RTC DS3231 I2C menggunakan GPIO 8 (SDA) dan GPIO 9 (SCL). Pin 32K dan SQW berstatus NOT USED (NC).
- [x] **Tamper Loop tidak conflict:** Loop Pengaman Anti-Maling Pompa menggunakan GPIO 47 dengan internal pull-up ke 3.3V dan loop return ke DC Signal Ground (GND_LV). Terisolasi penuh dari AC PE/Neutral.
- [x] **DS18B20 tidak conflict:** Sensor 1-Wire menggunakan GPIO 17 secara eksklusif dengan resistor pull-up 4.7kΩ ke rail 3.3V (bukan resistor seri).
- [x] **Relay & Expander tidak conflict:** 4-Channel Relay Board dialihkan ke modul PCF8574 I2C expander (P0: Well Pump, P1: Dist Pump, P2: GH Lighting, P3: Mixing Pond Pumps) pada shared I2C bus (GPIO 8 SDA, GPIO 9 SCL). Seluruh kanal Active-LOW (0=ON, 1=Safe OFF). Pengalihan ini membebaskan native ESP32 GPIO 10 dan GPIO 40.
- [x] **Lower Float Switch (Proteksi Dry-Run) terverifikasi:** Sensor pelampung bawah tangki mixing (*Lower Float Switch*) terhubung langsung pada **GPIO 10** (Header Kiri Pin 16, bekas Relay Ch 3) dengan internal pull-up 3.3V aktif, tanpa rangkaian divider eksternal. Logika kontak: Terendam/Air Cukup = Switch Open = HIGH (1 / OK); Tangki Kering = Switch Menutup ke GND = LOW (0 / DRY / Emergency Trip).
- [x] **DHT22 & Buzzer tidak conflict:** Sensor DHT22/AM2302 dialokasikan pada GPIO 1 (single-wire digital bus) menggantikan pin yang rusak. Buzzer aktif dialokasikan pada GPIO 18 via modul N-channel MOSFET gate driver #5 (mengisolasi beban arus ~30mA dari pin ESP32).
- [x] **MOSFET tidak conflict:** 5 Modul N-Channel MOSFET: GPIO 4 (Raw Submersible Pump 1 12V), GPIO 5 (Dosing A 12V), GPIO 6 (Dosing B 12V), GPIO 7 (Greenhouse Blower Fan trigger, hardware instalasi ditangguhkan / solder-ready), dan GPIO 18 (Buzzer Gate 5V). Kipas exhaust box kabinet ditenagai langsung dari PSU 12V (+/-). Terminal fisik kontrol diverifikasi (`TRIG-PWM` dan `GND`).
- [x] **Power rail benar:** Modul 3.3V (RTC, TFT, DS18B20) disuplai dari 3.3V rail. Modul 5V (Relay, Flow Meters, Buzzer, MicroSD Adapter EasyWare EP000094 dengan onboard 3.3V LDO) disuplai dari 5V rail. Beban induktif besar (pompa, fan) disuplai dari 12V rail.
- [x] **GND topology benar:** Signal Ground (GND_LV) dan Power Ground (GND_12V) terhubung pada titik tunggal di LM2596. Common ground antara ESP32 dan modul relay 4-channel terpasang. AC Protective Earth (PE) terisolasi dari DC Ground.
- [x] **Active level diketahui:** Seluruh kanal relay 4-channel PCF8574 (Well, Dist, GH Lighting, Mix) dan tombol operator berstatus Active-LOW (`0` = Aktif/ON, `1` = Inactive/OFF). Seluruh modul N-channel MOSFET aktif (GPIO 4 Raw Submersible Pump 1, GPIO 5 Dosing A, GPIO 6 Dosing B, GPIO 7 Blower Fan, GPIO 18 Alarm Buzzer) berstatus Active-HIGH (`1` = Aktif/ON, `0` = Inactive/OFF, Safe-off Boot Default = `0`/LOW dengan pulldown). Kipas box ditenagai langsung dari rail PSU +/- tanpa kontrol GPIO. Interlock safety lower float berstatus Active-LOW (`0` = DRY / Trip). Tamper Loop berstatus Active-HIGH (`0` = OK / Intact, `1` = Cut / Theft Trip).
- [x] **Driver/interface diketahui:** Jalur aktuator didokumentasikan secara berjenjang (GPIO $\to$ Driver/Optocoupler/MOSFET $\to$ Load Power). Tidak ada beban induktif yang digerakkan langsung oleh GPIO.
- [x] **Firmware mapping sama dengan canonical `docs/HARDWARE_WIRING_MAP.md`:** Seluruh GPIO assignments di canonical pin map cocok pada `pin_config.h` (termasuk `PIN_IN_FLOAT_LOWER` pada GPIO 10, `PIN_OUT_BLOWER_FAN` pada GPIO 7, `PIN_OUT_RAW_SUBMERSIBLE` pada GPIO 4, `PIN_OUT_BUZZER` pada GPIO 18, `PIN_BTN_LIGHTING` pada GPIO 46, `PIN_IN_FLOW_RAW_ZJB1` pada GPIO 15, dan `PIN_IN_DHT22` pada GPIO 1).
- [x] **Panel buttons terverifikasi:** Button 1 (GPIO 0) switch layar TFT, Button 2 (GPIO 39) manual toggle Well Pump dengan auto-off timer 5 menit dan safety float interlock, Button Lighting (GPIO 46) manual toggle Greenhouse Lighting dengan internal pull-up dan debounce, Button 3 GPIO 40 dibebaskan, dan terminal Button 4 (GPIO 41) abandoned karena silikon rusak.
- [x] **Semua aktuator terpetakan:** 4 Relay terpetakan penuh ke beban AC via PCF8574 (P0 Well, P1 Dist, P2 GH Lighting, P3 Mix). Blower Fan terpetakan ke MOSFET #4 (GPIO 7). Beban DC submersible dipindahkan ke MOSFET #1 (GPIO 4).
- [x] **Semua obsolete mapping dihapus dari active mapping:** FS400A flow sensor delivery dipurged dan GPIO 16 dibebaskan sebagai spare pin, DS1302 3-wire mapping, Upper Float switch, dan microSD CS lama (GPIO 26/27) telah dihapus dari mapping aktif dan ditandai OBSOLETE.
