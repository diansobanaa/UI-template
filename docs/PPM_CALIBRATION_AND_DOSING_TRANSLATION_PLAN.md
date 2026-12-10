# PPM CALIBRATION & FEED-FORWARD DOSING TRANSLATION ARCHITECTURE (v2.0)
## Arsitektur Fertigasi Otomatis Berbasis Target PPM (ESP32-Authoritative • AB Mix 1:1)

- **Document Version:** 2.0.0
- **Status:** IMPLEMENTED & VERIFIED (`SP-094-PPM-MODE-ESP32-AUTHORITATIVE`)
- **Date Updated:** 2026-12-11
- **Hardware Context:** ESP32-S3 Controller, Flow Meter Air Baku `ZJ-B1` (`GPIO 15`), Pompa Submersible Air Baku (`GPIO 4`), Pompa Dosing Peristaltik A (`GPIO 5`) & B (`GPIO 6`), Pompa Sirkulasi Mixing (`PCF8574 P3`), Sensor Suhu Air `DS18B20` (`GPIO 17`), serta Handheld TDS/PPM Meter Pen (untuk kalibrasi uji encer & verifikasi lapangan).

---

## 1. Arsitektur & Prinsip Otoritas ESP32

Sistem menjalankan **`Fertigation Target → PPM Mode`** dengan pendekatan **ESP32-Authoritative Feed-Forward Volumetric Translation** tanpa memerlukan probe EC/TDS inline fisik:

1. **Otoritas Kalibrasi di ESP32 (`calibration_mgr.c` + `storage_mgr.c`):**
   - Profil kalibrasi nutrisi (`NUTRIENT_PPM`) disimpan secara persisten di ESP32 melalui 3 lapis penyimpanan: `SPIFFS`, mirror `MicroSD` (`/sdcard/agrotech/calib_config.json`), dan binary blob ringkas NVS `cal_compact` **versi 2** (dengan migrasi otomatis lossless dari blob v1 agar kalibrasi pompa/flow existing tidak pernah hilang).
   - Diakses melalui kontrak kanonik `GET /api/v1/calibration/rate` (field `nutrientPpm`) dan `POST /api/v1/calibration/rate` (`componentId: "nutrient_ppm"`, `calibrationType: "NUTRIENT_PPM"`).
2. **Dynamic Just-In-Time Resolution (`scheduler.c`):**
   - Jadwal mode PPM menyimpan `targetMode: "ppm"` dan `targetPpm` di dalam `runtime_schedule_t` serta payload jadwal.
   - Setiap kali jadwal dieksekusi (baik terjadwal maupun *on-demand*), ESP32 menghitung ulang volume dosing A & B **tepat sebelum `protocol_mixing()` dimulai** menggunakan profil `NUTRIENT_PPM` terbaru di `calibration_mgr`.
   - **Dampak Operasional Kalibrasi Ulang:** Jika operator melakukan kalibrasi ulang (misalnya ganti batch pupuk AB Mix atau perubahan PPM air sumur musiman), seluruh jadwal PPM yang sudah terdaftar **otomatis menggunakan data kalibrasi terbaru** pada eksekusi berikutnya tanpa perlu mengedit jadwal. Log histori lama tetap mempertahankan volume aktual yang pernah disuntikkan.

---

## 2. Prosedur Kalibrasi Uji Encer & Auto-Tune Lapangan

### A. Larangan Celup ke Pekatan Murni
TDS/PPM pen standar hanya mampu mengukur $0\text{--}9.999\text{ PPM}$. Pekatan murni AB Mix ($>50.000\text{ PPM}$) akan menyebabkan *over-range* dan merusak elektroda. Kalibrasi **wajib** menggunakan uji encer (*benchtop dilution test*).

### B. Kalibrasi 4-Input Uji Encer (Rasio Tetap AB Mix 1:1)
1. Siapkan wadah berisi sampel air baku $V_{\text{sampel}}$ (disarankan `10 L` agar kesalahan ukur spuit minimal; preset `1 L` dan `10 L` tersedia di UI `/calibration`).
2. Celupkan TDS pen → catat **$\text{PPM}_{\text{baku}}$** (`0..1000 PPM`).
3. Tambahkan pekatan A dan pekatan B dengan volume sama (rasio **1:1**), misal `50 mL A + 50 mL B` ke dalam `10 L` air ($C_{\text{uji}} = 5\text{ mL/L}$).
4. Aduk hingga homogen, celupkan TDS pen yang sama → catat **$\text{PPM}_{\text{uji}}$**.
5. Sistem menghitung faktor yield nutrisi $k$:
   $$k = \frac{\text{PPM}_{\text{uji}} - \text{PPM}_{\text{baku}}}{V_{\text{dosis\_sampel (mL)}} / V_{\text{air\_sampel (L)}}} \quad \left[\frac{\text{PPM}}{\text{mL/L}}\right]$$

### C. Formula Translasi di ESP32 (`calibration_mgr_resolve_ppm_dosing_ml`)
$$\Delta\text{PPM} = \text{PPM}_{\text{target}} - \text{PPM}_{\text{baku}}$$
$$V_A = V_B = \text{round}\!\left(\left(\frac{\Delta\text{PPM}}{k}\right) \times \frac{V_{\text{air (mL)}}}{1000}\right)$$

### D. Verifikasi & *Empirical Auto-Tune* Pasca-Mixing
Setelah menjalankan *Test Mixing* atau batch nyata di tangki besar, operator dapat mengukur PPM aktual tangki dengan TDS pen. Jika deviasi $> \pm 5\%$, UI `/calibration` menyediakan 1-klik koreksi:
$$k_{\text{baru}} = k_{\text{lama}} \times \frac{\text{PPM}_{\text{aktual}} - \text{PPM}_{\text{baku}}}{\text{PPM}_{\text{target}} - \text{PPM}_{\text{baku}}}$$

---

## 3. Batas Keamanan & Interlock Keras (UI + Compiler + ESP32 Firmware)

| Kode Error | Kondisi Interlock | Tindakan Sistem |
|---|---|---|
| `PPM_NOT_CALIBRATED` | Kalibrasi `NUTRIENT_PPM` belum pernah disimpan di ESP32 | **Blokir keras** pendaftaran jadwal di UI, kompilasi execution plan, dan eksekusi di `scheduler.c` (tanpa nilai $k$ default tebakan). |
| `PPM_BELOW_RAW_WATER` | $\text{PPM}_{\text{target}} \le \text{PPM}_{\text{baku}}$ | Ditolak di UI & ESP32. |
| `PPM_EXCEEDS_MAX_LIMIT` | $\text{PPM}_{\text{target}} > 3000\text{ PPM}$ (*Crop Burn Protection*) | Ditolak di UI, compiler, dan ESP32 (`NUTRIENT_PPM_MAX_TARGET = 3000`). |
| `DOSING_VOLUME_TOO_SMALL` | Hasil $V_A = V_B < 5\text{ mL}$ | Ditolak (`NUTRIENT_PPM_MIN_DOSING_ML = 5`) untuk menjaga akurasi pompa peristaltik. |
| `VALIDATION_FAILED` (HTTP 422) | `rawWaterPpm` di luar `0..1000` atau `ppmYieldFactor` ($k$) di luar `20..1000` | Ditolak oleh `api_calibration_handlers.c`. |

---

## 4. Peta File Implementasi

- **ESP32 Firmware:**
  - `esp32/main/storage/storage_mgr.h`, `esp32/main/storage/storage_mgr.c` — NVS `cal_compact` v2 + migrasi lossless dari v1.
  - `esp32/main/services/calibration_mgr.h`, `esp32/main/services/calibration_mgr.c` — Penyimpanan `NUTRIENT_PPM`, JSON serialization, & `calibration_mgr_resolve_ppm_dosing_ml()`.
  - `esp32/main/http/api_calibration_handlers.c` — `GET/POST /api/v1/calibration/rate` mendukung `nutrientPpm`.
  - `esp32/main/services/scheduler.c` — Parsing `targetMode`/`targetPpm` & resolusi dinamis *just-in-time* pada kedua jalur peluncuran `protocol_mixing()`.
- **API Contract:**
  - `contracts/UI_ESP32_OPENAPI.yaml` — Schema `NutrientPpmCalibration` pada `CalibrationRates` & `SetCalibrationRateRequest`.
- **Web UI & Runtime:**
  - `src/lib/types.ts`, `src/lib/api/contracts.ts`, `src/lib/api/esp32-client.ts`, `src/lib/services.ts` — Kontrak & API service `getNutrientPpm()` / `saveNutrientPpm()`.
  - `src/lib/calibration-math.ts` — Pure functions `calculatePpmYieldFactor()`, `calculateDosingFromPpm()`, `calculateAutoTunedYieldFactor()`.
  - `src/lib/runtime/schedule-compiler.js`, `src/lib/runtime/execution-plan-generator.js`, `src/lib/fertigationErrorMap.ts` — Validasi compiler & pemetaan kode error PPM.
  - `src/components/calibration/NutrientPpmCalibrationCard.tsx`, `src/app/calibration/page.tsx` — UI kalibrasi uji encer + simulasi 100 L + verifikasi/auto-tune.
  - `src/components/schedule/AddFertigationDrawer.tsx` — Blokir keras bila belum dikalibrasi + Live Preview dosis A/B & durasi pompa.
