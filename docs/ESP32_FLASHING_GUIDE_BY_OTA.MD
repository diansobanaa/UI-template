# ESP32-S3 Over-The-Air (OTA) Firmware Flashing & Deployment Guide

Panduan resmi kompilasi, pengiriman jarak jauh (OTA), interlock keselamatan, verifikasi kesehatan aplikasi, dan prosedur pemulihan (*rollback/recovery*) untuk pengontrol ESP32-S3 AgroTech di Greenhouse (GH) dari PC di rumah melalui jaringan LAN.

---

## 1. Tujuan & Arsitektur Pembaruan Jarak Jauh (Rumah–GH)

### 1.1. Tujuan
Memungkinkan teknisi/operator memperbarui firmware ESP32-S3 yang terpasang permanen di greenhouse secara langsung dari PC di rumah melalui jaringan Wi-Fi/LAN lokal tanpa harus melepas board, membawa kabel USB ke GH, atau menghentikan kabel wiring fisik.

### 1.2. Arsitektur Jaringan & Alur Transmisi
```
┌─────────────────────────────────────────────────────────────────────────────┐
│                            PC RUMAH (OPERATOR)                              │
│                                                                             │
│  1. Kompilasi: scripts/build_esp32.ps1 -> build/agrotech_esp32.bin          │
│  2. Deployment: scripts/deploy_ota.ps1 -Esp32Ip 192.168.x.x -ApiKey <token> │
│     ├── Pre-flight Health Query (GET /api/v1/health)                        │
│     ├── Push Binary Stream Chunk 2-4KB (POST /api/v1/system/firmware-update)│
│     └── Polling Pasca-Reboot (Verifikasi Versi & Uptime)                    │
└──────────────────────────────────────┬──────────────────────────────────────┘
                                       │ Link Wi-Fi LAN Rumah-GH (Port 80)
                                       ▼
┌─────────────────────────────────────────────────────────────────────────────┐
│                           ESP32-S3 GREENHOUSE                               │
│                                                                             │
│  [HTTP Server Listener: ota_mgr]                                            │
│     ├── 1. Validasi Token Bearer Admin (Kunci NVS 'api_key')                │
│     ├── 2. Fail-Safe Pre-Flash: Paksa Semua Aktuator OFF (Tanpa Blokir OTA) │
│     ├── 3. Alokasikan Slot Partisi Pasif (ota_0 atau ota_1)                 │
│     ├── 4. Validasi Header Awal (Magic 0xE9, ChipID ESP32-S3, Project Name) │
│     ├── 5. Tulis Chunk ke Flash via esp_ota_write()                         │
│     ├── 6. esp_ota_end() -> Verifikasi Checksum Segmen & SHA-256           │
│     ├── 7. Commit Pointer Boot -> esp_ota_set_boot_partition()              │
│     ├── 8. Kirim Respons HTTP 200 OK ke PC                                  │
│     ├── 9. actuator_hal_emergency_shutdown_all() (Relay & GPIO OFF)         │
│     └── 10. esp_restart()                                                   │
└──────────────────────────────────────┬──────────────────────────────────────┘
                                       │ Hardware Reset
                                       ▼
┌─────────────────────────────────────────────────────────────────────────────┐
│                    2ND STAGE BOOTLOADER (DENGAN ROLLBACK)                   │
│                                                                             │
│  - Membaca otadata: Slot baru berstatus ESP_OTA_IMG_PENDING_VERIFY          │
│  - Booting ke Firmware Baru                                                 │
└──────────────────────────────────────┬──────────────────────────────────────┘
                                       │
                      ┌────────────────┴────────────────┐
                      ▼                                 ▼
             [FIRMWARE BARU SEHAT]             [FIRMWARE BARU CRASH/HANG]
     - Hardware & Storage Init OK              - Panic / Guru Meditation, ATAU
     - Wi-Fi Terkoneksi & IP Didapat           - Task Watchdog Timeout (10s), ATAU
     - HTTP Server Listening                   - Wi-Fi Gagal Konek (>60s)
     - esp_ota_mark_app_valid_cancel_rollback  - Software Restart Terpicu
     - Status berubah jadi ESP_OTA_IMG_VALID   - Bootloader Tandai Slot INVALID
     - SISTEM RESMI TERUPDATE!                 - ROLLBACK OTOMATIS KE SLOT LAMA!
```

---

## 2. Persyaratan & Spesifikasi Teknis

| Parameter | Spesifikasi Wajib | Keterangan |
|---|---|---|
| **Target MCU** | ESP32-S3 (ESP32-S3-WROOM-1-N16R8) | Dual Core Xtensa LX7, 240MHz |
| **Kapasitas Flash** | 16 MB (Octal SPI) | `CONFIG_ESPTOOLPY_FLASHSIZE_16MB=y` |
| **Layout Partisi** | `partitions.csv` (Custom) | `ota_0` (3 MB), `ota_1` (3 MB), `otadata` (8 KB), `storage` SPIFFS (9 MB) |
| **Rollback Bootloader** | Aktif | `CONFIG_BOOTLOADER_APP_ROLLBACK_ENABLE=y` |
| **Konektivitas Jaringan** | Wi-Fi Station (STA Mode) | Terhubung ke Access Point dengan reservasi IP statis dari router |
| **Port HTTP** | Port 80 (TCP) | Default listening port HTTP Server ESP32 |
| **Toolchain PC** | ESP-IDF v5.5.x (atau v5.x compatible) | Python 3.11 / 3.12 dengan PowerShell 7+ atau Windows PowerShell |
| **Endpoint OTA** | `POST /api/v1/system/firmware-update` | Streaming `application/octet-stream` dengan otorisasi Bearer token |

---

## 3. Persiapan Awal Satu Kali (One-Time USB Baseline Migration)

> [!IMPORTANT]
> **Mengapa Flash USB Awal Mutlak Diperlukan?**
> Firmware bootloader bawaan di offset `0x0` sebelumnya dikompilasi tanpa modul rollback (`CONFIG_BOOTLOADER_APP_ROLLBACK_ENABLE`). Standard ESP-IDF OTA **secara sengaja tidak dapat menimpa partisi bootloader di offset `0x0` demi alasan keamanan hardware**. Oleh karena itu, bootloader baru berfitur rollback dan firmware baseline ber-OTA wajib dipasang melalui kabel USB **SATU KALI** sebelum perangkat dipasang permanen di greenhouse.

### Prosedur Flash USB Awal di Meja Kerja / Lab:

1. **Hubungkan ESP32 ke PC:**
   Sambungkan ESP32-S3 via kabel data USB ke PC (periksa port COM di Device Manager, misal `COM3`).
2. **Kompilasi Firmware Baseline:**
   Buka PowerShell di direktori root proyek:
   ```powershell
   powershell -ExecutionPolicy Bypass -File scripts\build_esp32.ps1
   ```
   Pastikan kompilasi menghasilkan `agrotech_esp32.bin` dan `bootloader.bin` tanpa error.
3. **Flashing ke Hardware:**
   Eksekusi flashing serial lengkap:
   ```powershell
   powershell -ExecutionPolicy Bypass -File scripts\flash_esp32.ps1 -Port COM3 -Baud 460800
   ```
   *Catatan: Flashing ini TIDAK menghapus partisi NVS atau SPIFFS, sehingga konfigurasi dan kalibrasi tetap aman.*
4. **Verifikasi Serial Boot Monitor:**
   Jalankan monitor serial untuk memastikan bootloader rollback aktif:
   ```powershell
   python scripts\read_serial.py
   ```
   Pastikan log menampilkan:
   - `2nd stage bootloader loaded`
   - `Running from partition: ota_0`
   - `Registered OTA route: POST /api/v1/system/firmware-update`
5. **Pemasangan di Greenhouse:**
   Setelah langkah 1–4 terverifikasi, cabut kabel USB dan pasang ESP32 di panel greenhouse. Sejak saat ini, seluruh update berikutnya dapat dilakukan 100% nirkabel via LAN.

---

## 4. Prosedur Build & Deployment Harian dari Rumah

Setelah baseline terpasang, gunakan prosedur berikut setiap kali ada perbaikan bug, kalibrasi algoritma, atau fitur baru:

### Langkah 1: Bangun Firmware di PC Rumah
```powershell
powershell -ExecutionPolicy Bypass -File scripts\build_esp32.ps1
```
Hasil kompilasi akan tersimpan di `esp32/build/agrotech_esp32.bin`.

### Langkah 2: Deploy Firmware Melalui Jaringan ke Greenhouse
Jalankan skrip deployment otomatis:
```powershell
powershell -ExecutionPolicy Bypass -File scripts\deploy_ota.ps1 -Esp32Ip 192.168.0.105 -ApiKey "YOUR_ADMIN_API_KEY"
```

*Jika IP dan API Key sudah dikonfigurasi di `scripts/esp32_env.local.ps1`, Anda cukup menjalankan:*
```powershell
powershell -ExecutionPolicy Bypass -File scripts\deploy_ota.ps1
```

### Tahapan Otomatis yang Dikelola oleh Skrip:
1. **[1/4] Pre-flight Check:** Menghubungi `GET /api/v1/health` untuk memastikan controller online dan membaca versi firmware saat ini serta status operasional.
2. **[2/4] Upload Streaming:** Mengirim binary biner secara bertahap via HTTP POST dengan progress display (0–100%).
3. **[3/4] Wait for Reboot:** Menunggu ESP32 mematikan aktuator dan me-restart chip (jeda 5 detik).
4. **[4/4] Verifikasi Pasca-Update:** Melakukan polling otomatis ke controller hingga status online kembali dan mencetak versi firmware yang baru diperbarui.

---

## 5. Kebijakan OTA Tanpa Blokir & Fail-Safe Aktuator

> [!IMPORTANT]
> **Unconditional OTA Recovery Policy (SP-100):**
> Tidak ada status operasional maupun safety latch (termasuk **Emergency Stop**, `WATER_TEMP_HIGH`, `TAMPER_LOOP_OPEN`, fertigasi/mixing aktif, transfer air, atau pompa sumur ON) yang diizinkan memblokir atau menunda flash OTA. Hal ini menjamin controller di greenhouse tetap selalu bisa diperbaiki/di-patch dari jarak jauh meskipun sedang mengalami fault sensor atau E-Stop.
>
> Keamanan tetap dijaga secara berlapis:
> 1. **Otorisasi & Integritas Image Tetap Ketat:** Validasi Bearer token, ukuran partisi (`≤ 3 MB`), magic header `0xE9`, target chip `ESP32-S3`, nama proyek `agrotech_esp32`, checksum/SHA-256 (`esp_ota_end`), dan bootloader auto-rollback tetap aktif.
> 2. **Fail-Safe Pre-Flash & Pre-Reboot:** Begitu permintaan OTA yang sah diterima (sebelum menulis flash) dan tepat sebelum `esp_restart()`, `ota_mgr` selalu mencatat log kondisi aktif dan memanggil `actuator_hal_emergency_shutdown_all()` agar tidak ada pompa/aktuator yang tertinggal dalam kondisi menyala.

### Perilaku Aktuator Saat Reboot Firmware
Tepat sebelum `esp_restart()` dieksekusi:
1. Fungsi `actuator_hal_emergency_shutdown_all()` dipanggil.
2. Port I2C PCF8574 dipaksa mengirim byte `0xFF` (memadamkan ke-4 relay fisik: Pompa Sumur, Distribusi, Lampu, Mixing).
3. Seluruh pin GPIO aktuator (Dosing A, Dosing B, Blower Fan, Submersible) dipaksa ke level inaktif (`OFF`).
4. Jeda graceful 1.000 ms diberikan agar paket respons HTTP 200 OK tuntas diterima oleh PC rumah sebelum CPU di-reset.

---

## 6. Application Health-Based Rollback & Self-Healing

Jika firmware baru berhasil diunggah tetapi mengalami kegagalan pada saat booting di greenhouse, sistem proteksi otomatis akan bekerja sebagai berikut:

```mermaid
stateDiagram-v2
    [*] --> PendingVerify: Boot Firmware Baru
    PendingVerify --> HealthMonitoring: Inisialisasi Subsistem
    HealthMonitoring --> Validated: Wi-Fi OK + Storage OK + Heap OK (15 detik)
    HealthMonitoring --> AutoRollback: Panic/Crash / WDT Timeout / Wi-Fi Timeout (45-60s)
    Validated --> [*]: Operasi Permanen
    AutoRollback --> BootSlotLama: Reboot Bootloader
    BootSlotLama --> [*]: Pulih ke Versi Stabil Sebelumnya
```

1. **Status Awal:** Firmware baru boot dalam status `ESP_OTA_IMG_PENDING_VERIFY`.
2. **Health Check Task:** Background task mengevaluasi 3 parameter stabilitas:
   - Konektivitas Wi-Fi STA dan perolehan alamat IP.
   - Integritas pembacaan storage NVS & SPIFFS.
   - Integritas memori heap (`heap_caps_check_integrity_all`).
3. **Konfirmasi Sehat:** Jika ketiga parameter stabil selama 15 detik berturut-turut, firmware memanggil `esp_ota_mark_app_valid_cancel_rollback()` dan menandai image sebagai `ESP_OTA_IMG_VALID`.
4. **Pemicu Rollback Otomatis:**
   - Jika firmware baru mengalami fatal exception / panic / Guru Meditation.
   - Jika Task Watchdog mengalami timeout (10 detik).
   - Jika Wi-Fi gagal terhubung hingga 60 detik.
   Bootloader ESP-IDF otomatis menandai slot baru sebagai `ESP_OTA_IMG_INVALID` dan mem-boot kembali slot firmware lama yang terbukti stabil.

---

## 7. Panduan Pemecahan Masalah (Troubleshooting) & Emergency Recovery

### Masalah 1: "HTTP 401 Unauthorized" Saat Menjalankan deploy_ota.ps1
* **Penyebab:** Header token Bearer tidak sesuai dengan `api_key` yang tersimpan di NVS perangkat.
* **Solusi:** Periksa parameter `-ApiKey` atau pastikan kunci `LOCAL_API_KEY` di `scripts/esp32_env.local.ps1` sesuai dengan API key yang ditentukan saat onboarding controller.

### Masalah 2: "HTTP 409 Conflict" dari Firmware Versi Lama (Sebelum SP-100)
* **Penyebab:** Firmware yang terpasang sebelum SP-100 masih memiliki interlock pemblokir OTA saat E-Stop / safety fault / pompa aktif.
* **Solusi:** Lepas kondisi fault sementara (mis. pastikan sensor suhu air ≤ 45 °C dan kirim `RESUME_SYSTEM`) atau flash sekali via USB. Setelah firmware SP-100 terpasang, seluruh update OTA berikutnya tidak akan pernah diblokir lagi oleh E-Stop maupun status operasional.

### Masalah 3: "HTTP 422 Unprocessable Entity (INVALID_CHIP_TARGET / PROJECT_MISMATCH)"
* **Penyebab:** File binary yang dikirim salah (misalnya binary ESP32 non-S3 atau biner dari proyek lain).
* **Solusi:** Pastikan Anda mengompilasi proyek AgroTech menggunakan `scripts/build_esp32.ps1` dan target chip adalah `esp32s3`.

### Masalah 4: Upload Terhenti / Transfer Interrupted
* **Penyebab:** Sinyal Wi-Fi di greenhouse drop di tengah proses pengiriman file 1,7 MB.
* **Solusi:** Controller otomatis memanggil `esp_ota_abort()` dan membersihkan memori internal. Firmware aktif yang sedang berjalan sama sekali tidak terpengaruh. Coba ulangi skrip `deploy_ota.ps1` saat sinyal stabil.

### Masalah 5: ESP32 Tidak Kembali Online Pasca-Update (Rollback Gagal / Hard Brick)
* **Kondisi:** Sangat jarang terjadi jika rollback aktif, namun bisa terjadi jika terjadi kerusakan hardware fisik (misal lonjakan daya listrik pada power supply).
* **Prosedur Recovery Darurat (Emergency Hands-on):**
  1. Kunjungi panel greenhouse dengan laptop dan kabel USB.
  2. Hubungkan kabel USB ke port UART ESP32.
  3. Buka PowerShell dan jalankan:
     ```powershell
     powershell -ExecutionPolicy Bypass -File scripts\flash_esp32.ps1 -Port COMx
     ```
  4. Firmware baseline stabil akan terpasang kembali seketika tanpa menghapus data kalibrasi di NVS/SPIFFS.

---

## 8. Verifikasi, Audit Versi & Tata Kelola Dokumentasi

Setiap kali melakukan pembaruan firmware:
1. Pastikan nomor versi di `esp32/main/config/system_config.h` (`FIRMWARE_VERSION`) telah dinaikkan sebelum build.
2. Setelah deployment berhasil, panggil status endpoint untuk memastikan versi baru aktif:
   ```powershell
   (Invoke-RestMethod http://192.168.0.120/api/v1/health).data.firmwareVersion
   ```
3. Catat safe-point pembaruan pada `AI_PROGRESS.md` dan `AI_HANDOVER.md` sesuai tata kelola kanonik repositori.

