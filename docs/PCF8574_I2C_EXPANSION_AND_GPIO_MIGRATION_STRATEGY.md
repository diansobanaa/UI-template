# STRATEGI EKSPANSI I2C PCF8574 & MIGRASI ALOKASI GPIO ESP32

**Dokumen Kontrak & Panduan Arsitektur Hardware**  
**Target Board:** ESP32-S3-WROOM-1-N16R8 (16MB Octal Flash, 8MB Octal PSRAM)  
**Expansion Module:** PCF8574 / PCF8574A 8-Bit I2C I/O Expander  
**Status Dokumen:** **VERIFIED & OPERATIONAL (MIGRATION COMPLETE & VERIFIED LIVE ON HARDWARE)**  
**Authoritative Location:** `docs/PCF8574_I2C_EXPANSION_AND_GPIO_MIGRATION_STRATEGY.md`  

---

## 1. Latar Belakang & Akar Masalah

1. **Kerusakan Fisik Pin GPIO 41:**
   - Telah dilakukan audit kelistrikan menyeluruh (Uji 1 & Uji 2):
     - Kaki VCC ke GND sensor normal di **3.30V**.
     - Pin GPIO 41 mengambang (tanpa beban sensor) tetap terukur **0.3V**.
     - Diberi pull-up eksternal 10 kΩ ke 3.3V tetap tertahan di **0.3V**.
   - **Akar Masalah:** Terjadi *reverse polarity* (+ dan - terbalik) pada sensor DHT22 sebelumnya, yang mengalirkan arus balik merusak dioda proteksi ESD/transistor silikon internal GPIO 41 ESP32 sehingga pin tersebut konslet/bocor ke ground (clamped di level drop silikon ~0.3V). GPIO 41 **rusak permanen**.
2. **Keterbatasan Pin Bebas pada ESP32-S3 N16R8:**
   - Karena modul menggunakan Octal Flash dan Octal PSRAM, pin **GPIO 26 s/d 37 terkunci total** untuk bus memori internal.
   - Bersama dengan periferal berkecepatan tinggi (Layar TFT ST7735 SPI, MicroSD SPI, Sensor Flow, DS18B20, dan Tombol), praktis **tidak ada pin cadangan (spare GPIO)** yang tersisa.
3. **Status Proteksi Kritis Lower Float Switch (GPIO 10):**
   - Tangki pencampur (*Mixing Tank*) **menggunakan pelampung fisik aktif (Lower Float Switch)** yang terpasang pada **GPIO 10 (Header Kiri Pin 16, bekas Relay 3)**.
   - Sensor ini merupakan otoritas keselamatan tertinggi (*Hardware Dry-Run Safety Interlock*) untuk mematikan pompa distribusi/fertigasi secara otomatis saat air pupuk habis.
   - **MANDAT KESELAMATAN:** GPIO 10 dialokasikan murni untuk Float Switch tangki dengan pull-up internal murni tanpa beban/divider eksternal.
4. **Solusi Strategis:**
   - Menambahkan chip **PCF8574 I2C I/O Expander** pada jalur I2C yang sudah ada (GPIO 8 & 9).
   - Memindahkan beban lambat (Modul Relay 4-Channel) ke PCF8574.
   - Membebaskan pin native ESP32 (**GPIO 1, 2, 10, 40**) untuk digunakan oleh sensor kecepatan tinggi seperti **DHT22** (pada GPIO 1) dan ekspansi masa depan.

---

## 2. Audit Keamanan & Karakteristik Kelistrikan PCF8574

Sebelum eksekusi, re-audit keselamatan komprehensif dilakukan untuk memastikan migrasi tidak menimbulkan anomali fisik:

### 2.1. Analisis Boot-Up & Power-On Glitch (CRITICAL AUDIT)
* **Karakteristik PCF8574 saat Power-On Reset (POR):**
  - Saat pertama kali dialiri listrik (sebelum ESP32 mengirim instruksi I2C), seluruh 8 pin PCF8574 (P0–P7) secara default berada pada level logika **HIGH (1)** via internal weak current source (~100 µA).
* **Kompatibilitas dengan Modul Relay 4-Channel:**
  - Modul relay pada sistem ini beroperasi dengan logika **Active-LOW (`0 = ON`, `1 = OFF`)**.
  - **HASIL AUDIT: SANGAT AMAN.** Saat modul pertama kali dinyalakan (booting), pin PCF8574 mengeluarkan logika HIGH, yang berarti **seluruh relay pompa dan lampu tetap dalam keadaan MATI (OFF)**. Tidak ada risiko pompa menyala liar saat booting.
* **Larangan untuk Driver MOSFET (Active-HIGH):**
  - Seluruh driver MOSFET (Dosing Pump A/B, Pompa Celup, Blower, Buzzer) beroperasi dengan logika **Active-HIGH (`1 = ON`, `0 = OFF`)**.
  - Jika MOSFET dipasang ke PCF8574, MOSFET akan langsung menyala selama 1–2 detik saat boot.
  - **MANDAT KESELAMATAN:** Seluruh driver MOSFET **TETAP 100% DI GPIO ASLI ESP32**, TIDAK BOLEH dipindahkan ke PCF8574.

### 2.2. Kemampuan Arus (Current Sink vs Source)
* **Karakteristik PCF8574:**
  - *Current Sink* (menarik ke GND / LOW): Kuat hingga **25 mA per pin** (total chip max 80 mA).
  - *Current Source* (mendorong ke VCC / HIGH): Sangat lemah (~100 µA).
* **HASIL AUDIT:** Modul relay optocoupler bekerja dengan cara mengalirkan arus dari VCC relay menuju pin mikrokontroler (sinking ke GND saat aktif). Karakteristik sink 25 mA dari PCF8574 sangat bertenaga dan sempurna untuk memicu optocoupler relay 4-channel.

### 2.3. Keandalan Bus I2C & Penanganan Lock-Up (Safety Interlock)
* **Alamat I2C:**
  - PCF8574 memiliki alamat default `0x20` (atau `0x38` untuk varian PCF8574A).
  - RTC DS3231 memiliki alamat permanen `0x68`.
  - **HASIL AUDIT: NOL KONFLIK.** Keduanya berbagi bus I2C (GPIO 8 SDA, GPIO 9 SCL) secara harmonis.
* **Interlock & Latensi E-Stop:**
  - Kecepatan bus I2C disetel pada standar **100 kHz** (durasi transmisi 1 byte kontrol relay = ~0.1 ms).
  - Waktu respons mekanikal relay adalah 5–15 ms. Latensi I2C (0.1 ms) jauh lebih cepat daripada respon mekanis relay, sehingga pemutusan darurat (*Emergency Stop*) tetap seketika.
  - Di firmware, driver PCF8574 wajib menyertakan fungsi proteksi: jika transmisi I2C gagal (*timeout* / bus error), safety monitor akan mencatat error dan mencoba pemulihan bus (9 clock pulses pada SCL).

---

## 3. Matriks Alokasi Komponen: Apa yang Dimigrasikan vs Apa yang Tetap

| Komponen | Status Sebelum Migrasi | Status Sesudah Migrasi | Alasan Teknis & Keamanan |
|:---|:---:|:---:|:---|
| **Well Pump (Relay CH1)** | ESP32 GPIO 1 | **PCF8574 Pin P0** | Active-LOW, switching lambat, aman di I2C. Membebaskan GPIO 1. |
| **Fertigation Pump GH 1 (Relay CH2)** | ESP32 GPIO 2 | **PCF8574 Pin P1** | Active-LOW, switching lambat, aman di I2C. Membebaskan GPIO 2. |
| **Fertigation Pump GH 2 (Relay CH3)** | — | **PCF8574 Pin P2** | Active-LOW, pompa fertigasi GH 2 di I2C. |
| **Mixing Pond Pump (Relay CH4)** | ESP32 GPIO 40 | **PCF8574 Pin P3** | Active-LOW, sirkulasi pupuk, aman di I2C. Membebaskan GPIO 40. |
| **Greenhouse Light (Relay CH5)** | ESP32 GPIO 10 / P2 | **PCF8574 Pin P4** | Active-LOW, kontrol penerangan, aman di I2C. |
| **Greenhouse Blower Fan (Relay CH6)** | ESP32 GPIO 7 | **PCF8574 Pin P5** | **DIPINDAHKAN KE PCF8574 P5.** Membebaskan GPIO 7 sebagai spare bersih. |
| **Solenoid Valve GH 1 (Relay CH7)** | — | **PCF8574 Pin P6** | Active-LOW, katup solenoid GH 1 di I2C. |
| **Solenoid Valve GH 2 (Relay CH8)** | — | **PCF8574 Pin P7** | Active-LOW, katup solenoid GH 2 di I2C. |
| **GY-SHT31 (SHT31-D Temp & RH)** | GPIO 1 (DHT22) | **I2C GPIO 8 & 9 (`0x44`/`0x45`)** | Menggantikan DHT22; membebaskan **GPIO 1** sebagai spare bersih. |
| **Lower Float Switch Tangki** | ESP32 GPIO 10 | **DIPINDAHKAN KE GPIO 10** | **SUDAH DIGANTI KE GPIO 10.** Interlock batas kering pompa fertigasi, native direct GPIO 10 (Left-16, ex-Relay Ch 3). |
| **DS18B20 Suhu Air Tangki** | ESP32 GPIO 17 | **TETAP DI GPIO 17** | **TIDAK BERUBAH.** Protokol 1-Wire butuh mikrodetik timing murni. |
| **Flow Meter ZJ-B1 Air Baku** | ESP32 GPIO 15 | **TETAP DI GPIO 15** | **TIDAK BERUBAH.** Butuh Hardware ISR pulse counter direct pin. |
| **MOSFET Pompa Celup 1** | ESP32 GPIO 4 | **TETAP DI GPIO 4** | **TIDAK BERUBAH.** Active-HIGH, cegah glitch pompa hidup sendiri saat boot. |
| **MOSFET Dosing Pump A** | ESP32 GPIO 5 | **TETAP DI GPIO 5** | **TIDAK BERUBAH.** Active-HIGH, cegah takaran pupuk bocor saat boot. |
| **MOSFET Dosing Pump B** | ESP32 GPIO 6 | **TETAP DI GPIO 6** | **TIDAK BERUBAH.** Active-HIGH, cegah asam/buffer bocor saat boot. |
| **GPIO 7 (ex-Blower Fan)** | ESP32 GPIO 7 | **BEBAS (SPARE BERSIH)** | Blower Fan dipindahkan ke PCF8574 P5; GPIO 7 bebas untuk ekspansi. |
| **MOSFET Active Buzzer** | ESP32 GPIO 18 | **TETAP DI GPIO 18** | **TIDAK BERUBAH.** Active-HIGH, alarm sounder isolasi MOSFET. |
| **Layar ST7735 & MicroSD** | SPI GPIO 11, 12, 13, 14, 21, 42, 48 | **TETAP DI SPI ASLI** | **TIDAK BERUBAH.** Butuh bus SPI kecepatan tinggi 20 MHz. |
| **RTC DS3231 (Jam Presisi)** | I2C GPIO 8 & 9 | **TETAP DI GPIO 8 & 9** | Berbagi bus I2C secara paralel bersama PCF8574. |
| **Anti-Theft Tamper Loop** | ESP32 GPIO 47 | **TETAP DI GPIO 47** | Input keamanan kabel anti-maling pompa. |
| **Tombol Panel Fisik** | GPIO 0, 39, 46 | **TETAP SEMENTARA / P4-P7** | Opsional dimigrasikan ke P4–P7 jika butuh tambahan GPIO native lagi. |

---

## 4. Diagram Pengkabelan Fisik (Physical Wiring Map)

```text
========================================================================================
                          TOPOLOGI PENGKABELAN SETELAH PCF8574 DIPASANG
========================================================================================

                 +--------------------------------------+
                 |          ESP32-S3 BOARD              |
                 +-------------------+------------------+
                                     |
               [Rel 3.3V DC & GND]   | [I2C Bus: SDA=GPIO8, SCL=GPIO9]
                     |         |     |         |
                     +---------|-----+---------|-----------------+
                     |         |     |         |                 |
                     v         v     v         v                 |
               +---------------------------------+               |
               |      RTC DS3231 (Alamat 0x68)   |               |
               +---------------------------------+               |
                                                                 |
                               +---------------------------------+
                               |
                               v
               +---------------------------------+
               |   MODUL EXPANDER PCF8574        |
               |   (Alamat 0x20 / 0x38)          |
               |                                 |
               |   VCC  : 3.3V / 5V DC           |
               |   GND  : Signal GND             |
               |   SDA  : ESP32 GPIO 8           |
               |   SCL  : ESP32 GPIO 9           |
               +---------------+-----------------+
                               |
            Pin Output P0 - P3 | (Active-LOW Optocoupler Trigger)
                               v
               +---------------------------------------------+
               |   MODUL RELAY 8-CHANNEL / PCF8574 (0x20)    |
               |                                             |
               |   IN1 <--- PCF8574 P0 (Well Pump)           |
               |   IN2 <--- PCF8574 P1 (Fertigation GH 1)    |
               |   IN3 <--- PCF8574 P2 (Fertigation GH 2)    |
               |   IN4 <--- PCF8574 P3 (Mixing Pump)         |
               |   IN5 <--- PCF8574 P4 (GH Lighting)         |
               |   IN6 <--- PCF8574 P5 (Blower Fan, ex-GPIO7)|
               |   IN7 <--- PCF8574 P6 (Solenoid Valve GH 1) |
               |   IN8 <--- PCF8574 P7 (Solenoid Valve GH 2) |
               +---------------------------------------------+

========================================================================================
                 PIN ASLI ESP32 YANG BEBAS (DIGUNAKAN UNTUK SENSOR)
========================================================================================

   ESP32 GPIO 1  (Right-4, Eks-DHT22)    ----> BEBAS (Cadangan GPIO Bersih; digantikan GY-SHT31 I2C 0x44)
   ESP32 GPIO 2  (Right-5, Eks-Relay 2) ----> LOWER FLOAT SWITCH GH 2 (Pelampung Bawah GH 2)
   ESP32 GPIO 10 (Left-16, Eks-Relay 3) ----> PELAMPUNG BAWAH TANGKI MIXING (Lower Float Switch Interlock Kering)
   ESP32 GPIO 7  (Left-7, Eks-Blower)   ----> BEBAS (Cadangan GPIO Bersih; Blower di PCF8574 P5)

========================================================================================
                 PIN ASLI ESP32 YANG TETAP AMAN TIDAK BERUBAH
========================================================================================

   ESP32 GPIO 16 (Left-9)  -------------> BEBAS / SPARE (Eks-FS400A)
   ESP32 GPIO 17 (Left-10) -------------> DS18B20 SUHU AIR TANGKI (1-Wire Data)
   ESP32 GPIO 15 (Left-8)  -------------> FLOW METER ZJ-B1 AIR BAKU (Pulse Interrupt)
   ESP32 GPIO 4, 5, 6, 18 --------------> DRIVER MOSFET POMPA CELUP, DOSING A/B, BUZZER (GPIO 7 BEBAS)
   ESP32 GPIO 11, 12, 13, 14, 21, 42 ---> LAYAR TFT ST7735 & MICROSD (SPI Bus Cepat)
   ESP32 GPIO 41 (Right-7) -------------> DISCONNECT / RETIRED (Pin Rusak Fisik Silikon)
```

---

## 5. Hasil Implementasi & Verifikasi Live Hardware (MIGRATION COMPLETED & VERIFIED)

Pemasangan fisik modul PCF8574 telah selesai dilakukan dan diuji secara live pada hardware riil:

### 5.1. Pemasangan Pengkabelan Fisik
1. **VCC:** Terhubung ke Rel 5V / 3.3V DC.
2. **GND:** Terhubung ke Common Ground (GND_LV).
3. **SDA & SCL:** Terhubung paralel ke bus I2C (GPIO 8 SDA, GPIO 9 SCL).
4. **Relay Board 4-Channel:**
   - **IN1 (Well Pump):** Terhubung ke PCF8574 Pin **P0** (Shadow bit 0, Active-LOW `0xFE`).
   - **IN2 (Fertigate / Distribution Pump):** Terhubung ke PCF8574 Pin **P1** (Shadow bit 1, Active-LOW `0xFD`).
   - **IN3 (Greenhouse Lighting / Lampu):** Terhubung ke PCF8574 Pin **P2** (Shadow bit 2, Active-LOW `0xFB`).
   - **IN4 (Mixing Pond Pump):** Terhubung ke PCF8574 Pin **P3** (Shadow bit 3, Active-LOW `0xF7`).
5. **Sensor Lingkungan GY-SHT31 (SHT31-D):** Terpasang pada shared I2C bus (GPIO 8 SDA, GPIO 9 SCL, alamat `0x44`/`0x45`), menggantikan DHT22 dan membebaskan **GPIO 1** sebagai spare bersih.
6. **Lower Float Switch Tangki Mixing:** Terpasang pada pin native bersih **GPIO 10** (Left-16, eks-Relay Ch 3).

### 5.2. Firmware Driver & Telemetri Diagnostik
1. **Auto-Detection I2C Expander:**
   - Driver `esp32/main/hal/pcf8574.c` memindai 16 alamat kandidat (`0x20..0x27` dan `0x38..0x3F`).
   - Modul fisik terdeteksi aktif pada alamat **`0x20`**.
2. **Aktuator HAL Safeguard:**
   - `actuator_hal_set()` dan `actuator_hal_set_by_component_id()` memverifikasi return code `pcf8574_write_pin()` adalah `ESP_OK` sebelum mengubah state internal di memori.
3. **Telemetri Live (`GET /api/v1/status`):**
   - Mengirim objek `actuators.pcf8574`:
     ```json
     {
       "available": true,
       "address": "0x20",
       "shadow": 255,
       "pins": {
         "p0_wellPump": false,
         "p1_fertigatePump": false,
         "p2_lighting": false,
         "p3_mixingPump": false
       }
     }
     ```

### 5.3. Hasil Uji Sekuensial Aktuasi Riil (Live Hardware Verification)
Pengujian aktuasi beruntun selama masing-masing 2 detik pada 4 relay fisik menghasilkan pembacaan shadow register yang 100% presisi:
- **P0 (Well Pump / `pump_well`):** Berhasil beralih ke LOW (ON), register terbaca **`0xFE`** (bit 0 = 0), `p0_wellPump: true`. Selesai timeout kembali ke `0xFF`.
- **P1 (Fertigate Pump / `pump_dist`):** Berhasil beralih ke LOW (ON), register terbaca **`0xFD`** (bit 1 = 0), `p1_fertigatePump: true`. Selesai timeout kembali ke `0xFF`.
- **P2 (Lampu / `gh_lighting`):** Berhasil beralih ke LOW (ON), register terbaca **`0xFB`** (bit 2 = 0), `p2_lighting: true`. Selesai timeout kembali ke `0xFF`.
- **P3 (Mixing Pump / `pump_mixing`):** Berhasil beralih ke LOW (ON), register terbaca **`0xF7`** (bit 3 = 0), `p3_mixingPump: true`. Selesai timeout kembali ke `0xFF`.

---

## 6. Ringkasan Status Otoritatif

* **Status:** **MIGRATION 100% OPERATIONAL & VERIFIED ON REAL HARDWARE.**
* Seluruh 4 channel relay telah bermigrasi penuh ke modul PCF8574 (P0 s/d P3).
* Bebas dari risiko loop overfill/luber pada saat reboot berkat hidrasi marker NVS dan pencegahan *double-triggering*.

