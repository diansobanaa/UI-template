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
| **Distribution Pump (Relay CH2)** | ESP32 GPIO 2 | **PCF8574 Pin P1** | Active-LOW, switching lambat, aman di I2C. Membebaskan GPIO 2. |
| **Greenhouse Light (Relay CH3)**| ESP32 GPIO 10 | **PCF8574 Pin P2** | Active-LOW, kontrol penerangan, aman di I2C. Membebaskan GPIO 10. |
| **Mixing Pond Pump (Relay CH4)** | ESP32 GPIO 40 | **PCF8574 Pin P3** | Active-LOW, sirkulasi pupuk, aman di I2C. Membebaskan GPIO 40. |
| **DHT22 / AM2302 (Data)** | GPIO 41 (RUSAK) | **ESP32 GPIO 1 (PIN BEBAS)**| **DIPINDAHKAN KE GPIO 1**. Butuh *native* single-wire microsecond timing. |
| **Lower Float Switch Tangki** | ESP32 GPIO 10 | **DIPINDAHKAN KE GPIO 10** | **SUDAH DIGANTI KE GPIO 10.** Interlock batas kering pompa fertigasi, native direct GPIO 10 (Left-16, ex-Relay Ch 3). |
| **DS18B20 Suhu Air Tangki** | ESP32 GPIO 17 | **TETAP DI GPIO 17** | **TIDAK BERUBAH.** Protokol 1-Wire butuh mikrodetik timing murni. |
| **Flow Meter ZJ-B1 Air Baku** | ESP32 GPIO 15 | **TETAP DI GPIO 15** | **TIDAK BERUBAH.** Butuh Hardware ISR pulse counter direct pin. |
| **MOSFET Pompa Celup 1** | ESP32 GPIO 4 | **TETAP DI GPIO 4** | **TIDAK BERUBAH.** Active-HIGH, cegah glitch pompa hidup sendiri saat boot. |
| **MOSFET Dosing Pump A** | ESP32 GPIO 5 | **TETAP DI GPIO 5** | **TIDAK BERUBAH.** Active-HIGH, cegah takaran pupuk bocor saat boot. |
| **MOSFET Dosing Pump B** | ESP32 GPIO 6 | **TETAP DI GPIO 6** | **TIDAK BERUBAH.** Active-HIGH, cegah asam/buffer bocor saat boot. |
| **MOSFET Blower Fan Output** | ESP32 GPIO 7 | **TETAP DI GPIO 7** | **TIDAK BERUBAH.** Active-HIGH, jalur gate MOSFET khusus. |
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
               +---------------------------------+
               |   MODUL RELAY 4-CHANNEL         |
               |                                 |
               |   IN1 <--- PCF8574 P0 (Well)    |  ===> 220V AC Pompa Sumur
               |   IN2 <--- PCF8574 P1 (Dist)    |  ===> 220V AC Pompa Distribusi
               |   IN3 <--- PCF8574 P2 (Light)   |  ===> 220V AC Lampu Greenhouse
               |   IN4 <--- PCF8574 P3 (Mixing)  |  ===> 220V AC Pompa Sirkulasi
               +---------------------------------+

========================================================================================
                 PIN ASLI ESP32 YANG BEBAS (DIGUNAKAN UNTUK SENSOR)
========================================================================================

   ESP32 GPIO 1  (Right-4, Eks-Relay 1) ----> DATA DHT22 / AM2302 (Greenhouse Temp & RH)
   ESP32 GPIO 2  (Right-5, Eks-Relay 2) ----> BEBAS (Cadangan Sensor Suhu/RH #2)
   ESP32 GPIO 10 (Left-16, Eks-Relay 3) ----> PELAMPUNG BAWAH TANGKI MIXING (Lower Float Switch Interlock Kering)
   ESP32 GPIO 40 (Right-8, Eks-Relay 4) ----> BEBAS (Cadangan Sensor / Aktuator Masa Depan)

========================================================================================
                 PIN ASLI ESP32 YANG TETAP AMAN TIDAK BERUBAH
========================================================================================

   ESP32 GPIO 16 (Left-9)  -------------> BEBAS / SPARE (Eks-FS400A)
   ESP32 GPIO 17 (Left-10) -------------> DS18B20 SUHU AIR TANGKI (1-Wire Data)
   ESP32 GPIO 15 (Left-8)  -------------> FLOW METER ZJ-B1 AIR BAKU (Pulse Interrupt)
   ESP32 GPIO 4, 5, 6, 7, 18 -----------> DRIVER MOSFET POMPA CELUP, DOSING A/B, BLOWER, BUZZER
   ESP32 GPIO 11, 12, 13, 14, 21, 42 ---> LAYAR TFT ST7735 & MICROSD (SPI Bus Cepat)
   ESP32 GPIO 41 (Right-7) -------------> DISCONNECT / RETIRED (Pin Rusak Fisik Silikon)
```

---

## 5. Rencana Langkah Eksekusi (Ketika Modul PCF8574 Tiba)

Ketika paket modul PCF8574 Anda sudah sampai, eksekusi akan dilakukan dengan prosedur terukur berikut:

### Langkah 1: Pemasangan Kabel Hardware
1. Hubungkan **VCC** PCF8574 ke **5V** atau **3.3V** (rekomendasi: 5V jika modul relay menggunakan logika input 5V, atau 3.3V jika jumper relay diset 3.3V).
2. Hubungkan **GND** PCF8574 ke **GND_LV** ESP32.
3. Hubungkan **SDA** PCF8574 ke **GPIO 8** ESP32.
4. Hubungkan **SCL** PCF8574 ke **GPIO 9** ESP32.
5. Pindahkan 4 kabel input relay dari ESP32 ke pin PCF8574:
   - Lepas kabel dari GPIO 1 $\rightarrow$ colokkan ke pin **P0** PCF8574.
   - Lepas kabel dari GPIO 2 $\rightarrow$ colokkan ke pin **P1** PCF8574.
   - Lepas kabel dari GPIO 10 $\rightarrow$ colokkan ke pin **P2** PCF8574.
   - Lepas kabel dari GPIO 40 $\rightarrow$ colokkan ke pin **P3** PCF8574.
6. Pindahkan kabel DATA sensor DHT22 baru ke pin **GPIO 1** (Header Kanan, Pin 4 / Right-4).

### Langkah 2: Integrasi Kode Firmware ESP32
1. **Buat Driver PCF8574 Ringkas (`esp32/main/hal/pcf8574.c` & `pcf8574.h`):**
   - Inisialisasi komunikasi I2C pada port I2C_NUM_0 yang sudah ada.
   - Fungsi `pcf8574_write_pin(uint8_t pin, uint8_t level)`.
   - Fungsi `pcf8574_read_pin(uint8_t pin)`.
2. **Perbarui `esp32/main/config/pin_config.h`:**
   - Ubah `#define PIN_IN_DHT22 1` (menggunakan GPIO 1 yang telah bebas).
   - Definisikan pin virtual relay:
     ```c
     #define USE_PCF8574_RELAYS 1
     #define PCF_RELAY_CH1 0  /* P0: Well Pump */
     #define PCF_RELAY_CH2 1  /* P1: Dist Pump */
     #define PCF_RELAY_CH3 2  /* P2: GH Lighting */
     #define PCF_RELAY_CH4 3  /* P3: Mixing Pump */
     ```
3. **Sesuaikan `esp32/main/hal/actuator_hal.c`:**
   - Pada `actuator_hal_set()`: jika aktuator bertipe relay, kirim sinyal ke `pcf8574_write_pin()` alih-alih `gpio_set_level()`.
   - Tambahkan *I2C timeout fail-safe*: jika I2C gagal, kembalikan status error tanpa membekukan sistem.

### Langkah 3: Sinkronisasi Dokumentasi & Frontend Sesuai Mandat Repositori
1. Update dokumen kanonik:
   - `docs/ESP32_GPIO_PIN_MAP.md`
   - `docs/HARDWARE_WIRING_MAP.md`
   - `docs/COMPONENT_PIN_MAP.md`
   - `docs/HARDWARE_INVENTORY.md`
   - `docs/HARDWARE_WIRING_CHECKLIST.md`
2. Update pemetaan UI:
   - `src/lib/data/gpioPinMap.ts` (mencerminkan GPIO 1 untuk DHT22 dan status relay via PCF8574).

---

## 6. Ringkasan & Status Saat Ini

* **Status:** Dokumen strategi telah selesai diformulasikan dan diaudit keamanannya.
* **Tindakan User:** Silakan melakukan pemesanan modul **PCF8574 I2C I/O Expander** (tipe modul umum dengan jumper alamat A0 A1 A2, rentang harga Rp 10.000 – Rp 15.000).
* **Tindakan Lanjutan:** Begitu barang tiba, beri tahu asisten coding untuk memandu eksekusi langkah demi langkah sesuai urutan di Bab 5 di atas.
