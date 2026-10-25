# PPM CALIBRATION & FEED-FORWARD DOSING TRANSLATION BLUEPRINT
## Arsitektur Fertigasi Otomatis Berbasis Target PPM Tanpa Sensor Inline (Metode PPM Pen Meter)

- **Document Version:** 1.0.0
- **Status:** APPROVED ARCHITECTURE — READY FOR IMPLEMENTATION
- **Target Execution:** SP-PPM-FEEDFORWARD-DOSING-TRANSLATION-099
- **Date Created:** 2026-10-22
- **Hardware Context:** ESP32-S3 Controller, Handheld TDS/PPM Meter Pen, Pompa Celup Air Baku, Pompa Dosing A/B (12V/24V), Pompa Sirkulasi Mixing.

---

## 1. Latar Belakang & Pernyataan Masalah

Pada drawer pembuatan jadwal fertigasi (`AddFertigationDrawer.tsx`), sistem telah menyediakan pilihan target fertigasi berbasis:
1. `Volume Mode`: Pengguna menentukan volume air baku ($L$) dan volume pekatan pupuk ($mL$) secara eksplisit.
2. `PPM Mode`: Pengguna menentukan volume air baku ($L$) dan target kepekatan nutrisi akhir ($\text{PPM}$).

### Kendala Fisik:
Controller ESP32-S3 di greenhouse saat ini **tidak memiliki probe sensor EC/PPM inline fisik** yang terendam di pipa atau tangki mixing. Pengguna hanya memiliki instrumen **TDS/PPM meter pen genggam (handheld)**.

### Sasaran Blueprint:
Memungkinkan pengoperasian **`PPM Mode` secara 100% otomatis, deterministik, dan aman** dengan menerapkan model penerjemahan volumetrik (*Feed-Forward Volumetric Translation*):
- Pengguna cukup memasukkan **Target PPM** (misal `1200 PPM`) dan **Volume Air Tangki** (misal `100 L`).
- Sistem secara matematis menerjemahkan target PPM menjadi **kebutuhan cairan pekatan ($mL$)** untuk Nutrisi A dan Nutrisi B.
- Firmware ESP32 mengeksekusi volume tersebut dan membaginya dengan laju alir pompa (`rate_ml_sec` pada `calibration_mgr`) untuk menghasilkan **durasi detik pompa dosing dan pompa mixing beroperasi**.

---

## 2. Prinsip Kimia Larutan & Kalibrasi Pen Meter

### A. Larangan Celup Langsung ke Pekatan Murni
PPM meter pen standar memiliki batas ukur maksimum $0\text{--}9.999\text{ PPM}$. Pekatan murni AB Mix (konsentrat 100x–500x) memiliki kepekatan di atas $50.000\text{--}200.000+\text{ PPM}$. Mencelupkan pen langsung ke jerigen pekatan akan menyebabkan *over-range (Err)*, merusak elektroda, dan tidak mencerminkan daya hantar ion campuran lengkap.

### B. Metode Kalibrasi Uji Encer (Benchtop Dilution Test)
Kalibrasi dilakukan sekali saat pertama kali menyiapkan pupuk (atau saat mengganti formula/merek pekatan):
1. Pengguna mengambil sampel air baku sebanyak $V_{\text{uji}} = 1\text{ Liter}$ (atau $10\text{ L}$).
2. Celupkan pen meter $\rightarrow$ catat $\text{PPM}_{\text{baku}}$ (misal **$100\text{ PPM}$**).
3. Masukkan pekatan uji dengan rasio seimbang (1:1), misal $5\text{ mL}$ Pekatan A dan $5\text{ mL}$ Pekatan B per 1 Liter air (konsentrasi dosis $= 5\text{ mL/L}$).
4. Aduk rata, celupkan pen meter $\rightarrow$ catat $\text{PPM}_{\text{campuran}}$ (misal **$1.200\text{ PPM}$**).
5. Sistem menghitung Koefisien Nutrisi ($k$ / *PPM Yield Factor*):
   $$k = \frac{\text{PPM}_{\text{campuran}} - \text{PPM}_{\text{baku}}}{\text{Konsentrasi Uji (mL/L)}}$$
   *Contoh:*
   $$k = \frac{1.200 - 100}{5} = 220\text{ PPM per (mL/L)}$$

Nilai $k = 220$ ini disimpan ke dalam profil kalibrasi nutrisi sistem.

---

## 3. Model Matematika Operasional

Setiap kali jadwal fertigasi `PPM Mode` dipicu atau dibuat:

```
[Target PPM (misal 1200)] & [Target Water L (misal 100L)]
                           │
                           ▼
              [Langkah 1: Kenaikan PPM]
               ΔPPM = Target PPM - PPM Baku
               (1200 - 100 = 1100 PPM)
                           │
                           ▼
          [Langkah 2: Volume Dosis per Saluran]
               V_dosis = (ΔPPM / k) × Volume Air
               (1100 / 220) × 100 = 500 mL A & 500 mL B
                           │
                           ▼
             [Langkah 3: Durasi Pompa Dosing]
               t_dosing_A = 500 mL / FlowRate_A (mL/s)
               t_dosing_B = 500 mL / FlowRate_B (mL/s)
                           │
                           ▼
             [Langkah 4: Sirkulasi Pengadukan]
               Pompa mixing sirkulasi berputar
               selama mixingDurationSec (120 - 180 detik)
```

### Formulasi Lengkap:
1. **Delta PPM:**
   $$\Delta \text{PPM} = \text{PPM}_{\text{target}} - \text{PPM}_{\text{baku}}$$
2. **Kebutuhan Nutrisi (mL per channel):**
   $$V_{\text{dosis}} = \left( \frac{\Delta \text{PPM}}{k} \right) \times V_{\text{air}}$$
3. **Durasi Pompa Dosing (detik):**
   $$t_{\text{dosing}} = \frac{V_{\text{dosis}}}{Q_{\text{pompa}}}$$
   *(di mana $Q_{\text{pompa}}$ adalah debit pompa dosing dalam $\text{mL/detik}$ yang tersimpan pada `calibration_mgr`)*.
4. **Durasi Sirkulasi Homogenisasi:**
   $$t_{\text{mix}} = \text{mixingDurationSec} \quad (\text{default } 120\text{--}180\text{ s})$$

---

## 4. Rincian Titik Sentuh Kode (Tomorrow's Touchpoints)

### A. Tipe Data & Penyimpanan Parameter ([`src/lib/types.ts`](file:///d:/agrochatgpt/src/lib/types.ts))
Tambahkan struktur parameter kalibrasi nutrisi:
```ts
export interface NutrientPpmCalibration {
  rawWaterPpm: number;        // Default: 100 (range: 0 - 500)
  ppmYieldFactor: number;     // Default: 220 (range: 100 - 400 PPM per mL/L)
  sampleWaterVolumeL: number; // Volume sampel kalibrasi (default: 1.0)
  sampleDosingMl: number;     // Dosis pekatan sampel per Liter (default: 5.0)
  lastCalibratedAtMs?: number;
}
```

### B. Helper Translasi Matematis ([`src/lib/runtime/ppm-calculator.ts`](file:///d:/agrochatgpt/src/lib/runtime/ppm-calculator.ts))
Buat fungsi murni (*pure function*) yang reusable:
```ts
export function calculateDosingFromPpm(
  targetPpm: number,
  targetWaterL: number,
  calibration: NutrientPpmCalibration
): {
  deltaPpm: number;
  dosingAml: number;
  dosingBml: number;
  valid: boolean;
  error?: string;
}
```

### C. Live Preview & Payload Injection ([`src/components/schedule/AddFertigationDrawer.tsx`](file:///d:/agrochatgpt/src/components/schedule/AddFertigationDrawer.tsx))
1. **Live Preview Card:**
   Ketika `targetMode === "ppm"` dipilih, di bawah kolom input Target PPM ditampilkan panel kalkulasi transparan:
   - Air Baku Terdaftar: `100 PPM`
   - Kenaikan Dibutuhkan ($\Delta\text{PPM}$): `+1.100 PPM`
   - Kebutuhan Nutrisi Terhitung: `500 mL A` dan `500 mL B`
   - Estimasi Durasi Injeksi: `~20 detik per pompa`
2. **Form Submission (`onSubmit`):**
   Saat user menyimpan jadwal ber-mode PPM, UI otomatis mengisi field `dosingAml`, `dosingBml`, dan `dosingChannels` dengan nilai $mL$ hasil perhitungan matematis tersebut.
   *Hasil:* ESP32 menerima payload jadwal fertigasi standar yang valid tanpa memerlukan modifikasi pada kernel scheduler C.

### D. Kartu Kalibrasi PPM pada Halaman Kalibrasi ([`src/components/calibration/`](file:///d:/agrochatgpt/src/components/calibration/))
Tambahkan kartu kalibrasi: **"Kalibrasi PPM & Nutrisi (Pen Meter)"**:
- Form sederhana 4 field:
  1. PPM Air Baku Murni (hasil celup pen).
  2. Volume Air Sampel Uji ($L$).
  3. Dosis Nutrisi Uji ($mL$).
  4. PPM Larutan Campuran (hasil celup pen).
- Tombol **"Hitung & Terapkan Koefisien"** yang langsung menampilkan nilai $k$ dan menyimpannya.

---

## 5. Batas Keamanan & Validasi (Safety Interlocks)

1. **Target PPM $\le$ Air Baku:**
   - Dilarang submit jadwal jika $\text{PPM}_{\text{target}} \le \text{PPM}_{\text{baku}}$.
   - Pesan Error: *"Target PPM (1200) harus lebih tinggi dari PPM air baku (100)."*
2. **Plafon Atas (Crop Burn Protection):**
   - Batas maksimum input $\text{PPM}_{\text{target}} \le 2.500\text{ PPM}$. Input di atas nilai ini ditolak untuk mencegah kesalahan ketik (*typo*) yang berpotensi mematikan tanaman.
3. **Plafon Minimum Volume Dosing:**
   - Jika kalkulasi menghasilkan $V_{\text{dosis}} < 5\text{ mL}$, beri peringatan bahwa volume terlalu kecil untuk akurasi pompa.
4. **Hardware Watchdog Timeout:**
   - Mengikuti batasan ESP32 `maxDosingRuntimeSec = 600` detik (10 menit). Pompa dosing otomatis diputus paksa jika berjalan melebihi batas tersebut.

---

## 6. Rencana Tahapan Eksekusi Besok

| No | Langkah | Target File | Output / Bukti Verifikasi |
|---|---|---|---|
| **1** | Buat Helper & Types PPM | `src/lib/types.ts`<br>`src/lib/runtime/ppm-calculator.ts` | Unit test kalkulator matematis lulus 100% |
| **2** | Hubungkan ke Drawer Jadwal | `src/components/schedule/AddFertigationDrawer.tsx` | Live calculation pill muncul saat ketik PPM; payload `dosingAml/Bml` terisi otomatis |
| **3** | Validasi di Schedule Compiler | `src/lib/runtime/schedule-compiler.js` | Intent PPM tervalidasi tanpa error `INVALID_DOSING_VOLUME` |
| **4** | UI Kalibrasi Pen Meter | `src/components/calibration/NutrientPpmCalibrationCard.tsx` | User bisa input uji encer dan nilai $k$ tersimpan di storage |
| **5** | Uji Coba End-to-End | Script test Node/tsx | Test membuat jadwal PPM 1200 $\rightarrow$ terverifikasi menghasilkan 500 mL di ESP32 mock/live |
| **6** | Build & Handover | `npm run build`<br>`AI_PROGRESS.md`<br>`AI_HANDOVER.md` | Build bersih (0 errors), safe point tercatat rapi |

---
*Dokumen ini merupakan referensi tunggal resmi untuk eksekusi fitur kalibrasi dan penjadwalan PPM fertigasi.*
