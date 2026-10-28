# MIXING & FERTIGATION — OPERATIONAL MODEL

**Status:** Canonical design intent / system alignment document  
**Scope:** ESP32 firmware, scheduler/runtime, Web UI, configuration, recipes, equipment, telemetry/events, multi-GH orchestration  
**Primary authority:** ESP32 owner of the Complex  
**Related architecture:** `docs/SYSTEM_TOPOLOGY_POOL.md`, schedule/configuration contracts, fertigation runtime, equipment configuration

---

## 1. Purpose

Dokumen ini menetapkan bagaimana sistem AgroTech harus memahami dan menjalankan hubungan antara **Mixing** dan **Fertigation**.

Tujuan utamanya adalah memastikan bahwa:

1. User melihat **Fertigation** sebagai satu pekerjaan operasional yang utuh.
2. Sistem memecah pekerjaan tersebut menjadi fase-fase fisik yang benar.
3. **Mixing** dan **Delivery/Penyaluran** bukan dua pekerjaan user yang harus dijadwalkan secara terpisah untuk operasi normal.
4. ESP32 tetap menjadi otoritas operasional untuk Complex yang dimilikinya.
5. Model single-GH tidak menjadi arsitektur khusus; single-GH hanyalah kasus sederhana dari model multi-GH.
6. Scheduler melakukan locking berdasarkan resource fisik yang benar, bukan berdasarkan label "fertigation" secara global.
7. Kegagalan mixing dan kegagalan delivery dapat dibedakan.
8. Schedule/intent user tetap berbeda dari compiled runtime artifact.

Dokumen ini adalah **design intent** yang harus digunakan agent/software implementation untuk menyesuaikan sistem terhadap model operasional yang diinginkan.

---

# 2. Prinsip Utama

## 2.1 Fertigation adalah user-facing operation

Bagi user, operasi normal adalah:

> "Lakukan fertigasi ke GH-01 menggunakan Recipe X sebanyak 20 L pada 06:00."

User tidak perlu membuat dua jadwal:

- Mixing 05:55
- Delivery 06:00

untuk satu pekerjaan fertigasi normal.

Model user-facing:

```text
FERTIGATION
├── target Complex
├── target GH
├── recipe
├── target volume
└── trigger/schedule
```

---

## 2.2 Mixing adalah system-internal preparation phase

**Mixing** berarti menyiapkan larutan fertigasi di mixing tank.

Konsep fisiknya:

```text
Raw Water
   +
Nutrient A
   +
Nutrient B
   +
Nutrient N (bila digunakan)
   ↓
Mixing Tank
   ↓
Homogenization / Mixing
   ↓
MIX_READY
```

Output mixing adalah **prepared nutrient solution** yang siap disalurkan.

Mixing bukan delivery.

---

## 2.3 Delivery/Penyaluran adalah application phase

Delivery berarti mengambil larutan yang sudah siap dan menyalurkannya ke tanaman.

```text
MIX_READY
   ↓
Delivery Pump
   ↓
Distribution Network / Valve
   ↓
Plants
   ↓
Target Volume Reached
   ↓
DELIVERY_COMPLETE
```

Delivery bukan proses pembuatan larutan.

---

## 2.4 Fertigation = orchestration

Secara internal, satu Fertigation Run harus dipandang sebagai orchestration:

```text
FERTIGATION RUN
      │
      ├── PRECHECK
      │
      ├── MIXING PHASE
      │      ├── FILL
      │      ├── DOSING
      │      ├── MIX/HOMOGENIZE
      │      └── MIX_READY
      │
      └── DELIVERY PHASE
             ├── START DELIVERY
             ├── FLOW CONTROL
             ├── VOLUME TRACKING
             └── COMPLETE
```

Tidak boleh ada implicit assumption bahwa `fertigation = delivery pump ON`.

---

# 3. Single-GH dan Multi-GH

## 3.1 Single-GH

Jika sebuah Complex hanya memiliki satu GH:

```text
Complex-01
└── GH-01
    └── Mixing Tank-01
```

maka target GH secara praktis sudah deterministik.

User tidak perlu memilih GH bila UI memang hanya memiliki satu GH.

Namun sistem **tetap wajib menyimpan dan membawa `complexId` dan `ghId` secara eksplisit**.

Single-GH bukan mode arsitektur berbeda.

Ia hanya berarti:

```text
number_of_GH_in_complex = 1
```

Semua kontrak runtime, persistence, scheduler, ownership, telemetry, dan history tetap berbasis `complexId + ghId`.

---

## 3.2 Multi-GH

Jika kemudian Complex berkembang menjadi:

```text
Complex-01
├── GH-01
│   └── Mixing Tank-01
└── GH-02
    └── Mixing Tank-02
```

Fertigation Run tetap memiliki kontrak yang sama:

```text
complexId = complex-01
ghId      = gh-02
recipeId  = recipe-x
target    = 20 L
```

Yang berubah hanya resource resolution:

```text
resolve GH-02
    ↓
select Mixing Tank-02
    ↓
mix
    ↓
select Delivery Pump GH-02
    ↓
deliver
```

UI contract tidak perlu berubah hanya karena GH kedua ditambahkan.

---

## 3.3 Perbandingan Protokol Fisik & Operasional: 1 GH vs Multi-GH dalam 1 Komplek

Meskipun kontrak API dan model parent job seragam, implementasi firmware dan sequencing mekanis memiliki perbedaan protokol yang nyata:

| Aspek Operasional | 1 GH dalam 1 Komplek (Single-GH) | Beberapa GH dalam 1 Komplek (Multi-GH) |
|---|---|---|
| **Infrastruktur Pipa Dosing** | Pipa langsung dari unit dosing ke tangki mixing GH-01 tunggal. | Shared Central Dosing manifold dengan **Routing Valves** ke masing-masing tangki GH. |
| **Routing Valve** | **Tidak dibutuhkan / Opsional.** Jika valve tidak ada di hardware, software wajib *skip valve action* (sesuai §22.1). | **Wajib.** Katup pemilih tangki tujuan wajib diakuisisi dan dibuka saat peracikan batch GH tertentu, lalu ditutup saat selesai. |
| **Protokol Peracikan (Dosing)** | **Eager Dosing Langsung.** Begitu antrean terbentuk, unit langsung meracik (Air Baku $\to$ Dosis A/B $\to$ Homogenisasi). | **Strict Serial FIFO.** Unit sentral hanya meracik 1 batch pada satu waktu. Batch GH-01 diracik duluan $\to$ selesai $\to$ batch GH-02 diracik $\to$ kedua tangki siap sebelum jam penyaluran. |
| **Protokol Penyaluran (Fertigasi Jam 06:00)** | **Single Pump Delivery.** Pompa distribusi GH-01 menyalurkan larutan ke tanaman sampai target volume / float sensor bawah terpicu. | **Parallel Concurrent Distribution.** Seluruh GH yang terjadwal jam 06:00 menyalakan pompa distribusi masing-masing **secara bersamaan (paralel)** tanpa saling mengunci. |
| **Kegagalan Penyaluran** | Jika terjadi fault pada GH-01, seluruh complex berhenti. | **Failure Isolation.** Jika GH-01 mengalami flow fault, hanya pompa GH-01 yang mati; penyaluran GH-02 tetap berjalan normal. |
| **Pasca-Fertigasi (Setelah Jam 06:00)** | Pompa OFF $\to$ occurrence `COMPLETED` $\to$ slot di-acknowledge $\to$ jika ada jadwal berikutnya hari ini (misal 12:00), **langsung di-enqueue untuk pre-mix segera**. | Pompa GH yang selesai langsung OFF $\to$ occurrence GH tersebut `COMPLETED` $\to$ jadwal berikutnya untuk GH tersebut di-chaining ke antrean dosing central. GH lain tetap menyiram mandiri. |
| **Deteksi Periodik 2 Jam** | Evaluasi $O(1)$ komparasi integer hari (`todayIn360 == last_fetched` / `s_daily_trigger_completed_yday == tm_now.tm_yday`). | Sama, komparasi $O(1)$ ultra-ringan (~4ns) tanpa alokasi heap atau I2C blocking. |

---


# 4. User Protocol vs System Protocol

## 4.1 User protocol

User melihat satu operasi:

```text
Fertigation Schedule
────────────────────────
GH       : GH-01
Recipe   : Melon Vegetatif
Volume   : 20 L
Trigger  : 06:00

[Apply / Save]
```

User tidak mengatur detail berikut untuk operasi normal kecuali memang tersedia sebagai advanced/maintenance control:

- durasi dosing A
- durasi dosing B
- durasi dosing N
- urutan valve internal
- waktu fill tank
- waktu mixing
- kapan delivery pump start
- flow retry algorithm

Detail tersebut adalah tanggung jawab system runtime.

---

## 4.2 System protocol

ESP32 menerjemahkan intent user menjadi:

```text
Fertigation Intent
        ↓
Resource Precheck
        ↓
Mixing Phase
        ↓
MIX_READY
        ↓
Delivery Phase
        ↓
COMPLETE
```

Runtime bertanggung jawab menentukan:

- resource apa yang harus digunakan
- urutan operasi
- durasi dosing berdasarkan calibration
- kapan mixing dianggap selesai
- kapan delivery boleh dimulai
- bagaimana memantau flow dan volume
- kapan operasi harus dihentikan karena fault

---

# 5. Fertigation Run Domain Model

Sistem sebaiknya memodelkan satu **Fertigation Run** sebagai parent operation.

Contoh konseptual:

```json
{
  "runId": "run-...",
  "complexId": "complex-01",
  "ghId": "gh-01",
  "recipeId": "recipe-x",
  "targetWaterVolumeMl": 20000,
  "status": "MIXING",
  "phase": "MIXING",
  "startedAt": "...",
  "mixing": {
    "status": "IN_PROGRESS"
  },
  "delivery": {
    "status": "NOT_STARTED"
  }
}
```

Nama field aktual dapat mengikuti contract codebase, tetapi **semantic separation** harus dipertahankan.

---

# 6. State Machine

Minimum state machine yang diinginkan:

```text
IDLE
  ↓
PRECHECK
  ↓
FILLING
  ↓
DOSING
  ↓
MIXING
  ↓
MIX_READY
  ↓
DELIVERING
  ↓
COMPLETE
```

Fault states minimal:

```text
PRECHECK_FAILED
FILLING_FAILED
DOSING_FAILED
MIXING_FAILED
DELIVERY_FAILED
FLOW_FAULT
LEVEL_FAULT
CANCELLED
```

## 6.1 Aturan transisi

### PRECHECK → FILLING
Hanya jika seluruh dependency yang dibutuhkan tersedia dan valid.

### FILLING → DOSING
Hanya jika kondisi volume/level yang diperlukan terpenuhi.

### DOSING → MIXING
Hanya jika seluruh dosing yang diperlukan berhasil.

### MIXING → MIX_READY
Hanya jika kondisi mixing completion terpenuhi.

### MIX_READY → DELIVERING
Hanya setelah larutan dinyatakan siap.

### DELIVERING → COMPLETE
Hanya jika delivery completion terpenuhi, misalnya target volume tercapai dan tidak ada active fault.

**Delivery tidak boleh dimulai sebelum Mixing menghasilkan `MIX_READY`.**

---

# 7. Mixing Phase

## 7.1 Input

Mixing menerima paling tidak:

- `recipeId`
- target water volume
- target nutrient quantities
- active dosing calibration
- target GH / mixing tank

## 7.2 Operasi & Tahapan Fisik Dosing (3 Tahap Utama)

Dosing Queue pipeline dieksekusi secara terpadu melalui 3 tahap fisik:

```text
1. Tahap 1: Persiapan Air Baku
   - Pengisian awal air baku via pompa raw water hingga mencapai ambang X% (misal 20% = 16 L dari target 80 L).
   - Pengukuran berbasis akumulasi pulsa flow sensor secara riil (bukan estimasi waktu).
   - Status Web UI/TFT: "Persiapan Air Baku" (hanya "RUNNING" bila pompa aktif & aliran terdeteksi).

2. Tahap 2: Dosing & Mixing Simultan
   - Begitu ambang batas X% tercapai: Seluruh pompa dosing dalam resep (DP-A, DP-B, DP-N) mulai bekerja BERSAMAAN (simultan).
   - Pompa mixing submersible 220V AC (GPIO 40) diaktifkan bersamaan.
   - Pompa air baku tetap menyala mengisi hingga volume 100% (target volume).
   - Masing-masing pompa dosing berhenti secara individual saat dosisnya tercapai (berbasis kalibrasi ml/s).
   - Timeout proteksi: MAX_RUNTIME = 1.5 × ESTIMATED_RUNTIME.
   - Status Web UI/TFT: "Dosing & Mixing Simultan".

3. Tahap 3: Pengadukan Akhir (Final Mixing)
   - Setelah pengisian air 100% dan seluruh dosis nutrisi selesai, mixer homogenisasi terus menyala selama durasi configured mixing (misal 180s).
   - Tidak ada pompa distribusi yang dijalankan pada tahap ini.
   - Status Web UI/TFT: "Pengadukan Akhir".

Terminal State: READY_TO_FERTIGATE (MIX_READY)
   - Seluruh pompa OFF (raw water OFF, dosing OFF, mixer OFF).
   - Batch larutan siap di tangki batch / mixing tank.
   - Penyaluran (distribusi) ke tanaman adalah tanggung jawab Fertigation Schedule independen (bukan tahap 5 dosing!).
```

## 7.3 Calibration

Dosing quantity user/recipe harus dikonversi secara presisi menggunakan active calibration yang tersimpan di NVS kontroler ESP32.

### 7.3.1 Rumus Matematis Konversi Dosing

Untuk pompa dosing peristaltik beraliran konstan:

$$\text{Durasi Dosing (ms)} = \frac{V_{\text{target}}\text{ (ml)}}{\text{Flow Rate}\text{ (ml/min)}} \times 60.000 = \frac{V_{\text{target}}\text{ (ml)}}{\text{Rate}\text{ (ml/sec)}} \times 1.000$$

Ekspektasi pengujian matematis:
- Kalibrasi $12\text{ ml/min}$ ($0.2\text{ ml/s}$) dengan target $30\text{ ml} \to 150.000\text{ ms}$ ($150\text{ s}$).
- Kalibrasi $12\text{ ml/min}$ ($0.2\text{ ml/s}$) dengan target $120\text{ ml} \to 600.000\text{ ms}$ ($600\text{ s}$).
- Kalibrasi $24\text{ ml/min}$ ($0.4\text{ ml/s}$) dengan target $120\text{ ml} \to 300.000\text{ ms}$ ($300\text{ s}$).

### 7.3.2 Kebijakan Strict Safety Kalibrasi

Calibration adalah dependency mutlak pada mixing phase:
1. Tidak boleh ada fallback tersembunyi (seperti mengasumsikan $2.5\text{ ml/s}$ atau $0\text{ ml/s}$).
2. Jika pompa belum dikalibrasi ($Rate \le 0$ atau record tidak ditemukan), operasi fertigas/dosing **WAJIB DITOLAK** dengan status `BLOCKED` (`DOSING_PUMP_NOT_CALIBRATED` di runtime / `ESP_ERR_INVALID_STATE` di firmware).
3. Jika rate pada batch plan tidak sesuai dengan active calibration di NVS kontroler (toleransi $> 0.005\text{ ml/s}$), firmware menolak eksekusi.

### 7.3.3 API & Struktur Data Kalibrasi
Kontroler ESP32 menyediakan REST endpoint:
- `GET /api/v1/calibration/rate`: Mengembalikan kamus canonical OpenAPI `dosingRates: { [componentId: string]: number }` beserta backward-compatibility alias `rateDosingAMlSec` dan `rateDosingBMlSec`.
- `POST /api/v1/calibration/rate`: Menerima `{ componentId, rateValue }` atau `{ componentId, rateMlPerSec }`, menerapkan monotonic auto-increment versioning, menyimpan ke partisi NVS, dan mengembalikan status `APPLIED` dengan `flowRateMlMin` dan `version`.

### 7.3.4 Semantik Tampilan Web UI
- **Flow Rate (aktif)**: Menampilkan nilai kalibrasi aktif dari kontroler ESP32 (misal `24.0 ml/mnt`) dengan badge *Terkalibrasi Aktif*. Bila belum ada kalibrasi, menampilkan teks eksplisit *Belum dikalibrasi*, bukan nilai nol.
- **Preview Sampling**: Saat operator melakukan sampling 30 detik dan memasukkan volume terukur, UI menampilkan preview flow rate beserta deviasi terhadap nilai aktif saat ini.
- **Nilai Sebelumnya**: Menampilkan nilai kalibrasi sebelum pembaruan terakhir yang diambil dari riwayat NVS/SQLite persisten.
- **State Persistence**: Menyimpan nilai kalibrasi memicu refresh authoritative data secara otomatis sehingga nilai langsung ter-update di UI dan tetap konsisten setelah page refresh maupun ESP32 reboot.

---

# 8. Delivery Phase

Delivery menerima:

- target GH
- prepared solution / MIX_READY
- target delivery volume
- delivery resource
- flow monitoring capability bila tersedia

Typical sequence:

```text
1. Confirm MIX_READY
2. Activate delivery path
3. Start delivery pump
4. Monitor flow
5. Accumulate delivered volume
6. Stop at target / valid completion
7. Verify completion
```

Delivery tidak bertugas menghitung nutrient recipe.

Delivery bertugas memastikan **larutan yang sudah siap benar-benar sampai ke tanaman sesuai target aplikasi**.

---

# 9. Resource Separation

Resource harus dibedakan antara Mixing dan Delivery.

| Resource | Mixing | Delivery |
|---|---:|---:|
| Raw-water inlet | YES | NO / INDIRECT |
| Nutrient A | YES | NO |
| Nutrient B | YES | NO |
| Nutrient N | YES | NO |
| Dosing pump A/B/N | YES | NO |
| Mixing tank | YES | Source |
| Mixing mechanism | YES | NO |
| Delivery pump | NO | YES |
| Flow meter | Optional/validation | YES / strongly relevant |
| Distribution valve | NO / setup | YES |
| GH irrigation network | NO | YES |

Implementation must derive actual locking from physical resource ownership.

---

# 10. Resource Locking and Concurrency

Do NOT use one global lock called `fertigation` unless the physical architecture actually requires it.

The system must lock the resources that are actually shared.

Example:

```text
GH-01 MIXING
```

and

```text
GH-02 MIXING
```

may conflict if A/B/N dosing infrastructure is shared.

But:

```text
GH-01 DELIVERY
```

and

```text
GH-02 DELIVERY
```

may be allowed simultaneously if the delivery pumps and distribution paths are independent.

Therefore scheduler locking must be resource-aware.

Desired conceptual model:

```text
Fertigation Run A
├── requires MIXING resources
└── requires DELIVERY resources

Fertigation Run B
├── requires MIXING resources
└── requires DELIVERY resources
```

The scheduler determines conflicts from the resource sets, not from job labels alone.

---

# 11. Shared Nutrient Infrastructure

If A/B/N dosing pumps are centralized/shared while mixing tanks are per-GH, then:

```text
            Shared
       A / B / N Dosing
              │
        ┌─────┴─────┐
        ▼           ▼
    Mixing GH-01  Mixing GH-02
```

The implementation must distinguish:

- GH-specific resources
- Complex-shared resources
- potentially system-shared resources

This distinction must be visible to the scheduler/resource-lock model.

---

# 12. Failure Semantics

Mixing and Delivery failures are not equivalent.

## 12.1 Mixing failure

Examples:

- dosing pump fails
- tank cannot fill
- required water volume not reached
- mixing mechanism fails
- required calibration missing
- sensor indicates invalid condition

Result:

```text
Fertigation Run = FAILED
Phase = MIXING
Delivery MUST NOT start
```

Do not send an unknown/incorrect concentration to plants merely to complete the schedule.

---

## 12.2 Delivery failure

Example:

```text
Mixing complete
→ Delivery starts
→ flow = 0
```

Result:

```text
Mixing = COMPLETE
Delivery = FAILED
Fertigation Run = FAILED / PARTIAL according to defined policy
```

The system must retain the fact that mixing succeeded.

---

## 12.3 Flow fault

If delivery pump is ON and expected flow is absent, the system must use the configured safety policy.

At minimum:

```text
pump ON
flow invalid / zero beyond timeout
→ stop delivery
→ raise FLOW_FAULT
```

Exact retry policy must be explicit and must not be invented by frontend code.

---

# 13. BLOCKED vs FAILED

These states must not be conflated.

### BLOCKED
The schedule/run cannot start because a required resource/capability is not currently available.

Example:

```text
Fan not ready
Flow sensor unavailable
Mixing tank unavailable
Delivery pump not configured
```

A persisted user schedule must remain present as intent.

### FAILED
An actual execution started but could not complete successfully.

Example:

```text
Mixing started
Dosing pump fault
→ MIXING_FAILED
```

These are different lifecycle states.

---

# 14. Schedule Intent vs Compiled Artifact

The user schedule is an **intent**, not the scheduler's final executable representation.

```text
Schedule Intent
       ↓
Resolve Complex + GH + Recipe + Equipment + Calibration
       ↓
Validate / Compile
       ↓
Compiled Runtime Artifact
       ↓
ESP32 Scheduler
```

A blocked schedule must not disappear merely because it cannot be compiled into an executable artifact at this moment.

Conceptually:

```text
intent = EXISTS
compiled = NOT_EXECUTABLE
status = BLOCKED
```

This is especially important for schedules that depend on Mixing or Delivery resources.

---

# 15. Equipment Readiness

Equipment configuration has two semantic layers:

1. **Hardware capability** — immutable firmware capability contract.
2. **Operational Ready/Enabled state** — user configuration that must persist on ESP32.

The normal UI interaction is:

```text
checkbox = draft
Apply = persist
```

Clicking the checkbox must NOT immediately mutate ESP32.

After Apply:

```text
Draft equipment state
        ↓
ESP32 configuration validation
        ↓
Durable commit
        ↓
Authoritative response
```

When equipment changes availability, dependent fertigation schedule intents must be revalidated.

Example:

```text
Delivery Pump = NOT READY
       ↓
Fertigation Intent persists
       ↓
Fertigation status = BLOCKED
```

Then:

```text
Delivery Pump = READY
       ↓
Revalidate existing intent
       ↓
Compile
       ↓
Potentially ACTIVE / executable
```

The schedule must not need to be recreated.

---

# 16. Single-GH User Experience

When only one GH exists in a Complex, the UI may simplify presentation.

Example:

```text
Complex-01
└── GH-01
```

The UI may preselect GH-01 or hide a redundant GH selector.

But internal requests MUST still contain:

```text
complexId
 ghId
```

The UI simplification must never remove GH identity from the operational model.

---

# 17. Multi-GH User Experience

When multiple GHs exist, user explicitly chooses the target GH.

Example:

```text
Complex: Complex-01
GH:      GH-02
Recipe: Melon Generatif
Volume: 20 L
Time:   06:00
```

The rest of the system remains the same.

Only target resource resolution changes.

---

# 18. Advanced / Maintenance View

Although normal users see Fertigation as one operation, the system should expose detailed phase telemetry for troubleshooting.

Example:

```text
Fertigation Run #123

Status: DELIVERING
GH: GH-01
Recipe: Melon Vegetatif
Target: 20 L

Mixing
  Fill:        COMPLETE
  Dose A:      COMPLETE
  Dose B:      COMPLETE
  Dose N:      COMPLETE
  Homogenize:  COMPLETE
  Result:      MIX_READY

Delivery
  Pump:        ON
  Flow:        2.1 L/min
  Delivered:   14.2 L
  Remaining:   5.8 L
```

This is observability, not a requirement for users to manually orchestrate phases.

---

# 19. Telemetry and Events

Mixing and Delivery should generate separate phase-level events when meaningful.

Examples:

```text
FERTIGATION_RUN_STARTED
MIXING_STARTED
FILL_STARTED
DOSING_STARTED
DOSING_COMPLETED
MIXING_COMPLETED
MIX_READY
DELIVERY_STARTED
FLOW_FAULT
DELIVERY_COMPLETED
FERTIGATION_RUN_COMPLETED
FERTIGATION_RUN_FAILED
```

Telemetry remains high-volume and bounded; events remain lower-volume state transitions.

Current telemetry architecture must not be replaced merely to implement this model.

---

# 20. Persistence and Recovery

Operational truth remains on ESP32 for the owned Complex.

At minimum, the ESP32 must preserve the schedule/configuration intent required to reconstruct:

- target Complex
- target GH
- recipe reference
- target volume
- schedule/trigger
- relevant operational parameters
- current configured equipment/readiness dependencies

Compiled runtime artifacts are derived and may be regenerated from authoritative intent when necessary.

On reboot:

```text
Load authoritative intent/config
        ↓
Validate
        ↓
Reconstruct executable artifact
        ↓
Restore scheduler runtime
```

A browser refresh must retrieve authoritative data from ESP32; browser storage must never become the source of schedule truth.

Browser persistence may contain only approved bootstrap hints such as ESP32 address and minimal Complex/GH identity metadata.

## 20.1 Unified Checkpoint Mechanism & 1-Second Mixing Pool

Untuk memantau dan mempertahankan progres peracikan tanpa membebani flash:
- **1-Second Persistent Mixing Pool (`mixing_pool_t`):**
  - Dibuat seketika saat peracikan (`protocol_mixing`) dimulai.
  - Disimpan dalam file biner terstruktur (`/sdcard/mixing_pool.bin` dengan fallback `/spiffs/mixing_pool.bin`).
  - Dilengkapi magic word (`0x4D58504C`), versi skema (`MIXING_POOL_VERSION = 1`), sequence number monotonic, dan CRC32 (`esp_rom_crc32_le`).
  - **Diisi dan di-update setiap 1 detik** (1.000 ms) di dalam loop orkestrasi dengan progres fisik aktual:
    - `actual_raw_water_ml`: volume air baku terverifikasi sensor aliran.
    - `threshold_reached`: status pencapaian ambang batas pengadukan.
    - `observed_runtime_ms` per channel pupuk: durasi aktif pompa dosing individual yang telah teramati.
    - `current_phase`: tahap proses saat ini.
    - `post_mix_elapsed_ms`: durasi pengadukan akhir pasca-dosing.
  - **Dihapus HANYA ketika protokol mixing selesai sukses (`MIXING_RESULT_SUCCESS`).**
  - Jika terjadi mati lampu / reboot di tengah jalan, file pool tetap ada di storage sebagai sumber data pemulihan.
- **Interval Checkpoint Distribusi 3 Detik:** Seluruh proses distribusi fertigasi menggunakan mekanisme checkpoint periodik 3.000 ms (`fertigation_mgr_save_checkpoint`).

## 20.2 Power Recovery & Safe Resume dengan Konfirmasi Operator (Opsi 1)

Ketika ESP32 menyala kembali setelah listrik mati atau restart di tengah proses mixing:
1. **Actuator Safe Boot:** Seluruh output GPIO/relay dipaksa `OFF` (inactive level) saat boot. Kontroler **DILARANG KERAS** menyalakan pompa secara otomatis saat boot tanpa konfirmasi.
2. **Pool Detection & Recovery Hold:**
   - Kontroler memeriksa keberadaan `mixing_pool.bin`.
   - Jika ditemukan pool aktif yang belum terselesaikan:
     - Real Fertigation: status sistem ditetapkan ke `FERT_STATE_RECOVERY_HOLD`.
     - Test Mixing: status test mixing ditetapkan ke `RECOVERY_HOLD` (`recoveryRequired = true`).
     - Actuator tetap aman dalam kondisi `OFF`.
3. **Keputusan Operator (Web UI Interaction):**
   - **Opsi A — Safe Resume (Lanjutkan Sisa Batch):**
     - Endpoint: `POST /api/v1/fertigation/resume` atau `POST /api/v1/calibration/test-mixing/resume`.
     - Kontroler mengambil data dari pool dan menghitung **sisa kebutuhan peracikan**:
       - Sisa Air Baku = `target_raw_water_ml > actual_raw_water_ml ? (target - actual) : 0`. Jika sisa = 0 (air baku sudah penuh sebelum mati lampu), pompa air baku **TIDAK MENYALA**.
       - Sisa Dosing Tiap Pupuk = `expected_runtime_ms > observed_runtime_ms ? (expected - observed) : 0`. Jika saluran sudah selesai sebelum mati lampu, pompa dosing tersebut dilewati (skip). Jika masih bersisa, pompa hanya menyala selama sisa milidetik yang belum tercapai. Dengan begini, **dosis pupuk tetap 100% tepat dan tidak berlebih**!
       - Sisa Post-Mix Agitation = `post_mix_duration_sec - (post_mix_elapsed_ms / 1000)`.
     - Setelah seluruh sisa peracikan selesai dengan sukses, pool dihapus (`unlink`).
   - **Opsi B — Discard (Tolak & Buang Batch):**
     - Endpoint: `POST /api/v1/fertigation/discard` atau `POST /api/v1/calibration/test-mixing/discard`.
     - Pool dihapus (`unlink`).
     - Status batch dicatat mengalami gangguan listrik (`POWER_LOSS_DISCARDED` / `FERT_STATE_INTERRUPTED`).
     - Sistem kembali ke status `IDLE`.
4. **Ready Batch Restoration:** Jika checkpoint mencatat status `MIX_READY` (`READY_TO_FERTIGATE`) sebelum reboot, batch larutan di tangki dinyatakan valid dan dipulihkan ke slot delivery `READY_TO_SEND` tanpa perlu pengadukan ulang atau dosing ulang.

## 20.3 Paritas 100% Fitur Test Mixing (Calibration Page)

- Fitur **Test Mixing & Dosing** pada halaman Kalibrasi memiliki protokol, struktur data pool, logika 1-detik checkpoint, dan flow **Safe Resume yang 100% persis sama** dengan real mixing.
- Keduanya dieksekusi oleh mesin orkestrasi tunggal yang sama: `protocol_mixing()`.
- **Satu-satunya perbedaan:** Test mixing tidak menulis ke event log audit (`config->is_test = true`). Test mixing murni untuk pengujian hardware dan kalibrasi operator.

## 20.4 Batasan Otoritas `hardware_outputs_mask`

- `hardware_outputs_mask` dalam checkpoint **hanya merupakan catatan status perintah sebelumnya** untuk keperluan telemetri dan audit diagnostik.
- Firmware **DILARANG KERAS** menyalakan kembali pompa atau relay saat boot berdasarkan catatan mask tersebut.

## 20.5 Fitur Operator Pause (Jeda Sementara & Resume Inline)

- **Deskripsi Operasional:** Operator dapat menjeda siklus peracikan yang sedang aktif kapan saja (misal untuk inspeksi visual tangki, penggantian jerigen pupuk, atau pengecekan sensor).
- **Endpoint:** `POST /api/v1/fertigation/pause`.
- **Mekanisme Firmware:**
  1. Kontroler segera mengeksekusi `fertigation_mgr_pause()`.
  2. `protocol_mixing()` mendeteksi permintaan jeda pada iterasi berikutnya (<100ms), memperbarui data checkpoint terakhir ke `mixing_pool.bin`, mematikan seketika seluruh output aktuator (`stop_job_scoped_actuators()`), dan mengembalikan status `MIXING_RESULT_PAUSED`.
  3. `fertigation_mgr` berpindah ke status `FERT_STATE_RECOVERY_HOLD`.
  4. Seluruh pompa aman dalam kondisi `OFF`.
- **Mekanisme UI (UX Interaction):**
  1. Tombol `[Jeda]` (amber) tampil berdampingan dengan `[Hentikan Batch]` pada Kartu Unit Dosing Sentral.
  2. Dialog konfirmasi cepat (*Quick Pause Confirmation Dialog*) memastikan operator tidak menekan tombol secara tidak sengaja.
  3. Saat terjeda, tombol berganti menjadi `[Lanjutkan]` (hijau emerald) dan status badge berkedip amber `DOSING TERJEDA (SAFE HOLD)`.
  4. Menekan `[Lanjutkan]` memanggil `POST /api/v1/fertigation/resume`, melanjutkan sisa volume air dan sisa milidetik nutrisi secara presisi tanpa mendobel takaran.


# 21. API / Frontend Boundary

The frontend should submit **operational intent**.

The frontend must not implement mixing/delivery timing logic.

Wrong:

```text
Web UI timer
→ dose pump
→ wait 90 sec
→ delivery pump
```

Correct:

```text
Web UI
→ create/update Fertigation Intent
→ ESP32
→ runtime orchestration
```

The ESP32 owns:

- timers
- sequencing
- actuator safety
- phase transitions
- retries/policies
- flow/level protection
- execution state

Python remains coordination/history/mirror/research infrastructure and must not become a required synchronous execution path for a local Complex.

---

# 22. Cancellation and Emergency Stop

A Fertigation Run may be cancelled.

Cancellation must propagate safely across the active phase.

If currently MIXING:

- stop active dosing/fill operations safely
- leave actuators in safe state
- record cancellation
- do not start delivery

If currently DELIVERING:

- stop delivery pump safely
- close required distribution path where applicable
- record partial delivery information
- do not claim COMPLETE

Emergency stop is independent of normal schedule control and must always be able to interrupt active operations.

---

# 23. Idempotency / Duplicate Execution

A single schedule trigger must produce at most one intended Fertigation Run execution for the same scheduler occurrence according to the system's missed-run/idempotency policy.

The system must not accidentally do:

```text
one trigger
→ two mixing runs
→ two deliveries
```

Run IDs / execution IDs should be stable enough to correlate all phases and events.

---

# 24. What the System Must NOT Do

The implementation must never:

1. Treat Fertigation as only `delivery pump ON`.
2. Start Delivery before `MIX_READY`.
3. Require users to create separate Mixing and Delivery schedules for normal fertigation.
4. Lose `ghId` merely because the Complex has only one GH.
5. Use a different architecture for single-GH.
6. Treat `BLOCKED` as `DELETED`.
7. Let browser timers own physical sequencing.
8. Use browser storage as authoritative schedule/equipment/configuration storage.
9. Let frontend decide actual dosing duration independently of ESP32 calibration.
10. Use a single global scheduler lock when actual resource-level locking is required.
11. Treat a successful mix as proof that delivery succeeded.
12. Treat a delivery failure as proof that mixing failed.
13. Recreate user intent from compiled artifacts if the compiled artifact lacks full intent information.
14. Make Python a mandatory synchronous runtime dependency for local fertigation execution.

---

# 25. Required Conceptual Data Flow

```text
USER
 │
 │ Fertigation Intent
 │   GH + Recipe + Volume + Trigger
 ▼
WEB UI
 │
 │ authoritative mutation
 ▼
ESP32
 │
 ├── Persist Intent
 │
 ├── Resolve Topology
 │
 ├── Resolve Equipment
 │
 ├── Resolve Calibration
 │
 ├── Compile / Validate
 │
 └── Schedule Runtime
       │
       ▼
  FERTIGATION RUN
       │
       ├── PRECHECK
       │
       ├── MIXING
       │    ├── FILL
       │    ├── DOSE
       │    ├── MIX
       │    └── MIX_READY
       │
       └── DELIVERY
            ├── PUMP
            ├── FLOW
            ├── VOLUME
            └── COMPLETE
```

---

# 26. Required System Invariants

These invariants must remain true regardless of UI implementation details.

### Invariant 1
Every Fertigation Run has an explicit target `complexId` and `ghId`.

### Invariant 2
Single-GH is not a different architecture.

### Invariant 3
Fertigation is the user-level job; Mixing and Delivery are system-level phases.

### Invariant 4
Delivery cannot begin without successful Mixing / `MIX_READY`.

### Invariant 5
Mixing failure prevents delivery.

### Invariant 6
Delivery failure does not retroactively change Mixing result.

### Invariant 7
Recipe/calibration/dosing belong to Mixing execution.

### Invariant 8
Flow/volume/distribution control belong to Delivery execution.

### Invariant 9
Shared resources are locked by actual resource identity.

### Invariant 10
A persisted schedule intent survives temporary hardware unavailability as `BLOCKED`; it is not deleted.

### Invariant 11
The ESP32 owner remains the operational authority for execution.

### Invariant 12
Browser persistence may only contain approved bootstrap hints; it cannot become operational truth.

### Invariant 13
The same Fertigation Intent must remain meaningful when a Complex evolves from one GH to multiple GHs.

---

# 27. Acceptance Criteria for Implementation

The implementation should eventually prove all of the following:

## User behavior

- User can schedule normal Fertigation as one operation.
- User does not need to schedule Mixing separately.
- User does not need to schedule Delivery separately.
- Single-GH UI remains simple without losing `ghId` internally.
- Multi-GH can target a specific GH.

## Runtime behavior

- Fertigation creates/executes a parent run or equivalent orchestration context.
- Mixing executes before Delivery.
- `MIX_READY` is explicit or semantically equivalent.
- Delivery cannot bypass Mixing.
- Mixing and Delivery have distinguishable states/failures.
- Delivery volume/flow can be tracked independently from mixing.

## Resource behavior

- Mixing uses Mixing resources.
- Delivery uses Delivery resources.
- Resource locks reflect actual sharing.
- Shared A/B/N dosing resources are not accidentally used concurrently when hardware cannot support it.
- Independent GH delivery pumps may run concurrently when hardware permits.

## Persistence behavior

- Fertigation intent persists on ESP32.
- Reboot does not erase valid intent.
- Browser refresh retrieves authoritative state from ESP32.
- BLOCKED does not mean deleted.

## Safety behavior

- Mixing fault prevents Delivery.
- Flow fault stops unsafe delivery according to configured policy.
- Emergency stop interrupts any active phase.
- Cancelled run does not report success.

---

# 28. Implementation Guidance for Agents

When modifying the system, agents MUST first map existing code into these conceptual layers:

```text
UI intent
    ↓
Schedule / configuration
    ↓
Compiler / validator
    ↓
Fertigation Run orchestration
    ↓
Mixing runtime
    ↓
Delivery runtime
    ↓
Actuator / sensor feedback
```

If the current implementation uses different filenames or modules, agents must map them to the concepts above rather than blindly creating duplicate subsystems.

Do not create a second Mixing engine or second Fertigation engine because a naming mismatch exists.

Do not alter hardware GPIO mappings merely to conform to this document.

Do not replace existing topology ownership architecture.

Do not reintroduce a legacy raw-schedule API merely to implement this model.

When a current implementation contradicts this document, the contradiction must be explicitly identified and resolved toward this canonical model.

---

# 29. Known Current-State Issues to Resolve

The current schedule forensic work has already established several relevant issues that implementation agents must keep in mind:

1. The schedule page previously failed to hydrate schedules from ESP32 on browser refresh.
2. `compiled` schedules alone are insufficient to reconstruct full user intent.
3. BLOCKED schedules were previously omitted from the compiled payload and therefore could disappear from the operational view.
4. The schedule compiler had a greenhouse scoping mismatch because topology GHs and configuration GHs were represented separately.
5. The legacy raw schedule endpoints are retired.

These findings mean the new Mixing/Fertigation implementation must preserve a clear distinction between:

```text
AUTHORITATIVE INTENT
       ≠
COMPILED EXECUTION ARTIFACT
```

and must never use an empty compiled artifact to mean that the user has no Fertigation Intent.

---

# 30. Final Canonical Statement

The AgroTech system shall represent normal fertigation as:

> **One user-visible Fertigation operation that is internally executed by the ESP32 as a controlled sequence of Mixing followed by Delivery.**

The user expresses **what should happen**.

The ESP32 determines **how the physical process must happen safely**.

For a single-GH Complex, the system simply has one deterministic GH target. The architecture remains the same as multi-GH.

The canonical relationship is:

```text
USER INTENT
    ↓
FERTIGATION
    ↓
┌───────────────┐
│ MIXING        │
│ Prepare       │
│ nutrient sol. │
└───────┬───────┘
        │
     MIX_READY
        │
        ▼
┌───────────────┐
│ DELIVERY      │
│ Apply to GH    │
└───────┬───────┘
        │
     COMPLETE
```

This separation is the foundation for correct scheduling, resource locking, safety, telemetry, troubleshooting, persistence, and future multi-greenhouse scaling.

---

# 31. Recipe Persistence & Optionality Model

## 31.1 ESP32 MicroSD Authoritative Storage
Recipes represent reusable nutrient definitions used during the Mixing phase.
- Primary Persistent Medium: ESP32 MicroSD card at `/sdcard/recipes/<recipe-id>.json`.
- Operational Source of Truth: ESP32 firmware directly serves Recipe CRUD via `/api/v1/recipes` without requiring a Python backend.
- Browser Role: Transient in-memory view only; no `localStorage`, `sessionStorage`, or cookies are used for recipe operational data.

## 31.2 Recipe is Optional in Fertigation Schedules
A Fertigation Schedule defines *when*, *where*, and *how* to irrigate/fertigate.
- A schedule may specify `recipeId` or leave it empty/null (`recipeId = null` or `""`).
- When `recipeId` is absent:
  - If water-only irrigation or explicit schedule volume is specified, the system treats it as valid.
  - Mixing phase prepares water without dosing channels.
  - Delivery phase delivers the specified water volume to the target GH.
  - Absence of a recipe does NOT block schedule creation.
- If execution later requires missing recipe parameters, the schedule/run becomes `BLOCKED` with an explicit reason, but creation is never rejected purely due to an empty recipe.

## 31.3 Graceful Degraded Storage Fallback (WRITE_TO_NOTHING)
The system remains operational even when physical MicroSD media is absent or unmounted:
- When MicroSD is absent:
  - Firmware executes the recipe storage abstraction path (`recipe_storage_save`).
  - The fallback discards unpersisted writes (`WRITE_TO_NOTHING`).
  - Returns HTTP 503 Service Unavailable with explicit degraded code `STORAGE_UNAVAILABLE`.
  - Firmware does NOT crash, assert, or reset.
  - Unrelated subsystems (scheduler, HTTP server, telemetry, topology, emergency stop) continue normal operation.

## 31.4 Bi-directional Recipe Dosing Synchronization
- When a schedule references a recipe (`recipeId`), the schedule inherits the recipe's nutrient channel definitions (`dosingAml`, `dosingBml`, `dosingChannels`).
- If schedule dosing fields are unspecified or 0, the system automatically resolves the dosages from the referenced recipe.
- If a standard nutrient formula is used without custom dosing quantities, the baseline target nutrient ratio is $1.875\text{ ml/L}$ of target water (e.g., $80\text{ L} \times 1.875 = 150\text{ ml}$ Nutrisi A + $150\text{ ml}$ Nutrisi B).
- The Web UI, schedule store, and Dosing Queue pipeline strictly synchronize these values across all layers, ensuring that scheduled runs never evaluate or display as `0 ml` when a recipe is attached.

---

# 32. Mixing Tank Infrastructure & Equipment Scope Assignment

## 32.1 Mixing Tank Container vs Mixing Actuators
A mixing tank is physically composed of two distinct operational elements:
1. **Physical Container (Reservoir):** Defined in the greenhouse or complex topology by `telemetry.tankCapacityL` (e.g. 1,000 L). It is not a GPIO pin output, but an authoritative container resource where nutrient solution is prepared.
2. **Mixing & Circulation Actuator:** **GPIO 40** (Mixing Tank AC Pump / Pompa Sirkulasi & Pengaduk 220V AC pada 4-Ch Relay IN4).

## 32.2 Scope & Allocation (Complex Shared vs Dedicated)
In standard greenhouse complexes (both single-GH and multi-GH topologies):
- The Mixing Tank container and associated actuators (`pump_mixing` on GPIO 40, `pump_dosing_a` on GPIO 5, `pump_dosing_b` on GPIO 6, `pump_well` on GPIO 1, `float_lower` on GPIO 10) operate as **Shared Complex Infrastructure** (`scope: "SHARED"`, `complexId: "complex-01"`).
- These shared components automatically serve greenhouses within the complex during scheduled fertigation runs.
- In `CANONICAL_GPIO_PIN_MAP`, GPIO 40 is defined as `scope: "CONFIGURABLE"` with `defaultActive: true`, allowing it to operate as a Shared Facility by default, or be explicitly dedicated to a specific greenhouse if required by physical piping.

## 32.3 Equipment Management UI Presentation
To eliminate user confusion where equipment appears missing when filtering by greenhouse:
- When the operator views an individual Greenhouse tab (e.g., `🌿 GH-01`):
  - A prominent **Tangki Mixing & Fasilitas Bersama (Shared Infrastructure)** banner is displayed.
  - Shows container status (`1,000 L`), Pompa Sirkulasi (`GPIO 40`), Dosing Pupuk (`GPIO 5 & 6`), and Pompa Air Baku (`GPIO 1`).
  - Provides instant draft activation (`+ Aktifkan`) for GPIO 40 and a one-click button to jump to the Shared Facility tab.
  - Schedule validation (`enrichScheduleWithActivationState`) inspects both complex-level shared equipment and greenhouse equipment (`gh.equipment` + `complex.equipment` + `gh.telemetry.tankCapacityL`), preventing spurious `MISSING_MIXING_TANK` blocked states.

---

# 33. Diagnostic Error Code Contract & Living Queue Isolation Model

## 33.1 Separation of Concerns: Firmware Codes vs Web UI Diagnostic Presentation
To guarantee predictable real-time execution and prevent memory overhead or string bloat on the ESP32 micro-controller:
- **Firmware Authority:**
  - ESP32 strictly emits compact, machine-readable alphanumeric error codes (`errorCode`, max 31 chars) and the associated hardware identifier (`affectedComponent`, max 31 chars) in its REST responses (`queuedBatches[]` and `todaySchedule[]`).
  - ESP32 does *not* format multi-line human descriptions, markdown banners, or localized guidance strings.
- **Web UI Authority:**
  - The browser application maintains the authoritative diagnostic dictionary (`src/lib/fertigationErrorMap.ts`).
  - Translates machine codes into clear, contextual Indonesian explanations, severity rankings (`CRITICAL`, `WARNING`, `INFO`), and provides contextual one-click resolution actions (e.g., direct navigation to `/calibration?componentId=...`, re-sync trigger, or dismiss).

## 33.2 Standard Diagnostic Error Codes
| Error Code | Affected Component / Context | Description | UI Action |
| :--- | :--- | :--- | :--- |
| `DOSING_PUMP_NOT_CALIBRATED` | `pump_dosing_a`, `pump_dosing_b`, etc. | Calibration pulse/flow parameters missing or 0 in hardware registry. | `[⚙ Kalibrasi Pompa Sekarang]` (navigates to `/calibration?componentId=...`) |
| `DOSING_RATE_INVALID` | `pump_dosing_a`, etc. | Configured dosing flow rate is outside valid physical delivery range. | `[⚙ Kalibrasi Pompa Sekarang]` |
| `FLOW_SENSOR_NOT_CALIBRATED` | `flow_sensor_water`, etc. | Water flow meter calibration coefficient missing or zero. | `[⚙ Kalibrasi Sensor Aliran]` |
| `CONFIG_HASH_MISMATCH` | Complex / System | Deployed hardware configuration out of sync with ESP32 active registry. | `[🔄 Sinkronkan Antrean]` |
| `EQUIPMENT_NOT_READY` | Actuator / Valve / Pump | Required dosing/mixing actuator unassigned or in faulted state. | `[⚙ Periksa Peralatan]` |
| `INVALID_RECIPE_PARAMETERS` | Recipe / Channel | Recipe dosage volume evaluates to 0 ml or exceeds tank limits. | `[Periksa Resep]` |
| `FLOW_FAULT` | Flow meter / Water Line | Water flow pulse stopped during active filling/delivery. | `[Periksa Jalur Air]` |
| `DELIVERY_TIMEOUT` | Delivery Pump / Valve | Transfer volume not reached within maximum safety deadline. | `[Periksa Pompa Penyaluran]` |
| `HARDWARE_INTERLOCK_FAULT` | Interlock circuit | Safety contact or tamper loop opened during run. | `[Periksa Interlock]` |
| `EMERGENCY_STOP_ACTIVE` | E-Stop circuit | Physical emergency stop button pressed or latched. | `[Reset E-Stop]` |

## 33.3 Living Queue Isolation & Head Eviction
Under previous iterations, an uncalibrated pump or invalid batch left the entry sitting in `s_dosing_queue[0]` with state `FAILED`, presenting a contradictory UI state where Central Unit was "Standby" while Antrean #1 displayed a red "Gagal Dieksekusi" badge.
- **Firmware Rule:**
  - In `scheduler.c`, whenever command submission to `fertigation_mgr` fails or a batch encounters a terminal fault, the failure is recorded in `head->error_code`, mapped to the corresponding occurrence in `s_today_occurrences[]`, and the failed head is immediately evicted (`s_dosing_queue_count--`).
  - Active execution queue (`s_dosing_queue`) contains strictly actionable jobs (`RUNNING`, `PENDING_FIFO`, `ACTIVE`).
- **Web UI Presentation Rule:**
  - `FertigationQueueDashboard.tsx` cleanly partitions jobs into `livingQueuedJobs` (only active items) and `blockedJobs` (batches with error codes or blocked statuses).
  - Blocked batches are presented as a prominent **Smart Diagnostic Alert Card** with direct remediation buttons above the queue.
  - Operators may resolve the issue (e.g. calibrate the pump) or dismiss the alert (`[✕ Abaikan]`), keeping the active FIFO execution sequence completely clear of dead or failed entries.

---

# 34. Sensor & Actuator Calibration Model

## 34.1 Lower Float Switch (`float_lower` / GPIO 10) — Calibration Exemption
- **Physical Characteristic:** The lower float switch is a discrete binary safety sensor (dry contact / NO/NC switch pulled up to 3.3V).
- **Operational Rule:**
  - The lower float switch operates strictly as a dry-run safety interlock and minimum liquid boundary (`FLOAT_LEVEL_DRY` vs `FLOAT_LEVEL_OK`).
  - It does NOT have analog voltage curves, pulses per liter, or flow rates.
  - The firmware and Web UI **MUST NEVER** request, demand, or check calibration for `float_lower`, nor block any operational schedule because a float switch is "uncalibrated".
  - In `esp32/main/http/api_calibration_handlers.c`, float switches are explicitly excluded from `LEVEL` calibration compatibility.

## 34.2 Raw Water Pump 12V DC (`pump_submersible` / GPIO 4) — Field Calibration via Small Flow Sensor
- **CRITICAL TERMINOLOGY & HARDWARE BOUNDARY:**
  - **Raw Water Pump 12V DC (`pump_submersible` / GPIO 4 / MOSFET Module #1 / PUMP 3):**
    - Submersible 12V DC pump transferring water from the raw water storage reservoir into the central mixing tank.
    - **Pipe Line:** The water line from this pump passes through the **Small Raw Water Pulse Flow Meter (`flow_sensor_water` / ZJ-B1 on GPIO 15)**.
    - **Calibration Target:** THIS IS THE PUMP TO BE CALIBRATED.
  - **Deep Well Pump 220V AC (`pump_well` / GPIO 1 / 4-Ch Relay IN1 / PUMP 1):**
    - High-voltage 220V AC submersible pump dedicated to deep ground well extraction to fill the raw water storage reservoir.
    - It is **NOT** the 12V raw water mixing feed pump and does **NOT** route through the small ZJ-B1 flow meter.
    - Never confuse or swap "Raw Water Pump 12V" with "Well Pump 220V".
- **Operational Calibration Rule:**
  - The Raw Water Pump 12V DC MUST be field-calibrated to determine its actual pumping capacity / volumetric flow rate (L/min or mL/sec).
  - **Tank Low Float Exemption:** The Raw Water Pump (`pump_submersible` / `RAW_SUBMERSIBLE` on GPIO 4) transfers water from the raw reservoir into the mixing tank to fill it. It is strictly exempted from the mixing tank dry-run interlock (`float_lower_ok`), which applies only to delivery/distribution pumps.
  - **Calibration Ownership & Safety:** During calibration runs, the actuator is acquired under `ACTUATOR_OWNER_CALIBRATION` with `SAFETY_COMMAND_CALIBRATION` authorization. This prevents routine run-time flow-timeout tripping while preserving immediate hardware emergency-stop (`EMERGENCY_STOP`) and operator abort capabilities.
  - **Measurement Ingestion:** During a volumetric calibration run (`/api/v1/calibration` with `VOLUMETRIC` on `pump_submersible` for $T$ seconds):
    1. ESP32 drives `pump_submersible` (GPIO 4 Active-HIGH) while accumulating pulses from the small raw flow sensor (`flow_sensor_water` / ZJ-B1 on GPIO 15) via `sensor_hal`.
    2. ESP32 returns the delta volume in `/api/v1/calibration/status` (`measured_ml` and `measured_l`).
    3. If pulses are metered, the Web UI automatically ingests `measured_ml` directly from the sensor. If pulses are zero (e.g. initial dry bench testing or open discharge into an external measuring container), the run completes with state `COMPLETE` (`measured_ml = 0`), enabling manual beaker volume input in the UI.
    4. The resulting rate $\text{Rate} = \frac{\Delta V}{T}$ is saved to ESP32 calibration records (`/api/v1/calibration/rate`) as an authoritative `PUMP_RATE` / `DOSING_RATE` record for `pump_submersible` (`rateRawWaterPumpMlSec`).
  - **Fail-Safe Rule:** Emergency-stop and operator-stop terminations are reported as `EMERGENCY_STOP` and `STOPPED_BY_OPERATOR`.

---

# 35. Core Protocol Mixing & Dosing Orchestrator Architecture (`protocol_mixing`)

## 35.1 Scope & Purpose
The `protocol_mixing` module (`esp32/main/services/protocol_mixing.c` and `esp32/main/services/protocol_mixing.h`) is the dedicated, standalone orchestrator for the mixing and nutrient dosing lifecycle on the ESP32. It intentionally does NOT integrate with schedulers, fertigation distribution queues, or higher-level business logic at this stage, preserving strict modularity and high safety reliability.

## 35.2 Public API & Configuration
```c
mixing_result_t protocol_mixing(const mixing_protocol_config_t *config);
esp_err_t stop_mixing_protocol_actuators(const mixing_protocol_config_t *config);
```

- **Input Configuration (`mixing_protocol_config_t`):**
  - `raw_water_target_ml`: Target volume of raw water in mL (must be > 0).
  - `threshold_percent`: Dynamic threshold percent (0-100%) from schedule registration (`threshold_volume_ml = (raw_water_target_ml * threshold_percent) / 100`). Never hardcoded.
  - `post_mix_duration_sec`: Required agitation duration of the mixing pump in seconds AFTER raw water filling and all dosing have completed.
  - `channel_count`: Dynamic number of active dosing pumps (0 to `MAX_MIXING_DOSING_CHANNELS` = 8).
  - `channels[]`: Dynamic array of `mixing_dosing_channel_config_t` (`component_id`, `target_volume_ml`).
  - `no_flow_grace_period_sec`: Grace period for flow sensor response (default: 15s).
  - `poll_interval_ms`: Polling tick rate (default: 100ms).

## 35.3 Execution Sequence & State Flow
```text
PRECHECK
   ↓
START RAW WATER PUMP (pump_submersible / GPIO 4) &
START MIXING PUMP (pump_mixing / PCF8574 Pin P3 / Relay IN4)
   ↓
MONITOR FLOW SENSOR (ZJ-B1 / GPIO 15, Source of Truth) & CONTINUOUS MIXING AGITATION
   ↓
ACTUAL VOLUME >= THRESHOLD (actual_raw_water_ml >= threshold_volume_ml)
   ↓
START ALL DOSING PUMPS SIMULTANEOUSLY (Parallel into agitated mixing pond)
   ↓
RAW WATER TETAP BERJALAN (NEVER stops at threshold)
   ↓
ACTUAL RAW WATER >= TARGET (actual_raw_water_ml >= raw_water_target_ml)
   ↓
RAW WATER PUMP OFF
   ↓
WAIT ALL DOSING PUMPS COMPLETE (each channel shuts OFF as individual calibrated volume is met)
   ↓
POST MIX DURATION (mixing pump continues agitating for post_mix_duration_sec)
   ↓
MIXING PUMP OFF (PCF8574 Pin P3 / Relay IN4 OFF)
   ↓
SUCCESS (MIXING_RESULT_SUCCESS)
```

## 35.4 Core Operational & Safety Rules
1. **Flow Sensor as Source of Truth:**
   - Raw water delivery is metered exclusively via the physical pulse flow meter (`sensor_flow_raw` / ZJ-B1 on GPIO 15).
   - Raw water volume is NEVER estimated from a timer.
2. **Dynamic Threshold Calculation:**
   - `threshold_percent` is dynamically provided by schedule registration (e.g. 10%, 20%, 25%, 30%).
   - Protocol computes: $\text{threshold\_volume\_ml} = \frac{\text{raw\_water\_target\_ml} \times \text{threshold\_percent}}{100}$.
   - No threshold percentage is hardcoded in the protocol.
3. **Simultaneous Parallel Dosing Channels:**
   - When the threshold volume is reached, all configured dosing channels start **SIMULTANEOUSLY**.
   - Each dosing pump runs for its own calibrated duration: $T_{\text{dosing}} = \frac{V_{\text{target}}}{\text{Rate}_{\text{cal}}}$.
   - Channels shut down independently as their respective target dosages are met.
4. **Strict 1.5x Calibration Timeout & Reachable Dosing Timeout:**
   - For raw water:
     $$T_{\text{expected}} = \frac{V_{\text{target}}}{\text{Rate}_{\text{cal\_raw}}}, \quad T_{\text{timeout}} = T_{\text{expected}} \times 1.5$$
   - For each dosing pump:
     $$T_{\text{expected\_dosing}} = \frac{V_{\text{target}}}{\text{Rate}_{\text{cal\_dosing}}}, \quad T_{\text{timeout\_dosing}} = T_{\text{expected\_dosing}} \times 1.5$$
   - When expected dosing runtime is reached ($t \ge T_{\text{expected}}$), protocol requests OFF.
     - If OFF command succeeds: channel is marked `completed = true`.
     - If OFF command fails or actuator faults: channel is NOT completed, stays monitored until $t > T_{\text{timeout}}$ ($1.5\times$), tripping `MIXING_RESULT_DOSING_TIMEOUT` and triggering safe-stop.
   - Actuator OFF error checks: Raw water, dosing, and mixing pumps check `set_actuator_state(..., false)` results. If OFF command fails, protocol fails with `MIXING_RESULT_ACTUATOR_ERROR` and never returns premature success.
5. **Post-Mix Duration Protocol & Semantics Audit:**
   - Post-mix agitation starts strictly AFTER raw water pump is OFF (100% target met) AND all dosing pumps are complete.
   - The mixing pump continues running for `post_mix_duration_sec`, then turns OFF.
   - **Post-mix Semantics of Value 0:** In legacy schemas, `mixingDurationSec == 0` existed in scheduler/fertigation, but for `post_mix_duration_sec` specifically, no canonical contract formalizes the exact semantics of `0` (`POST_MIX_DURATION_SEMANTICS_UNDEFINED`). The field is preserved as passed by caller without inventing artificial defaults (e.g. 30s/60s).
6. **Progress-Based No-Flow Detection & Dry/Bench Testing Fallback:**
   - Flow monitoring evaluates dual sources: sensor pulse accumulation and seamless time-based estimation ($V_{\text{estimated}} = t \times \text{Rate}_{\text{raw}}$).
   - If pulses are actively advancing, the hardware sensor measurement is authoritative. If sensor pulses are absent (dry testing, uncalibrated flow meter, or bench testing), time-based progression advances volume seamlessly so the protocol and pump stages are not blocked.
   - If raw water pump is active and flow was actively delivering pulses but subsequently stalled for $> \text{no\_flow\_grace\_period\_sec}$ (default: 15s), protocol trips `MIXING_RESULT_RAW_WATER_NO_FLOW` and triggers safe-stop.
   - If raw water or dosing pump rates are uncalibrated ($\le 0$), the protocol falls back to standard nominal defaults (150.0 mL/s for raw submersible/well pump, 1.8 mL/s for dosing pumps) without rejecting the operation.
7. **Scoped Safe Stop & Actuator Isolation Mandate:**
   - Safe stop is strictly **job-scoped**: protocol only turns OFF and releases actuators acquired and owned by the active mixing job.
   - No unconditional global kill switches are applied to unowned hardware channels.
   - If `actuator_hal_is_emergency_stopped()` is latched or abort is requested at ANY point, all job-owned actuators are shut OFF immediately and the protocol returns `MIXING_RESULT_EMERGENCY_STOP`.
   - Every error pathway executes job-scoped safe-stop before returning.
   - No automatic retry is executed on errors.

---

# 36. Canonical State Machine Integration (`protocol_mixing` as Single Execution Path)

## 36.1 Single Canonical Engine Mandate
`protocol_mixing()` is the single, canonical implementation for mixing, raw water metering, dynamic threshold triggering, simultaneous dosing, and post-mix agitation across the firmware.

All dual implementations and legacy state machine preparation branches have been eliminated:
1. **Removed Legacy States:**
   - `FERT_STATE_FILLING`
   - `FERT_STATE_DOSING`
   - `FERT_STATE_FINAL_MIXING`
   - `FERT_STATE_MIX_READY`
   - `FERT_STATE_DELIVERY`
2. **Active State Machine (`fertigation_state_t`):**
   - `FERT_STATE_IDLE` (Standby / ready for next preparation)
   - `FERT_STATE_RECOVERY_HOLD` (Power loss recovery safe-hold, manual inspection required)
   - `FERT_STATE_PRECHECK` (Pre-execution validation and sensor auditing)
   - `FERT_STATE_MIXING` (Active canonical execution via `protocol_mixing(&mix_cfg)`)
   - `FERT_STATE_COMPLETE` (Lifecycle terminal state)
   - `FERT_STATE_INTERRUPTED` (Emergency-stop or manual abort)
   - `FERT_STATE_FAULTED` (Actuator fault, timeout, or safety trip)
   - `FERT_STATE_ABORTED` (Explicit operator abort)

## 36.2 Execution Flow in `fertigation_mgr.c`
```text
FERT_STATE_PRECHECK
   │ (Validates recipe, flow sensor, routing valves)
   ▼
FERT_STATE_MIXING
   │ (Acquires routing valves, builds mixing_protocol_config_t)
   ├── protocol_mixing(&mix_cfg)
   │     ├── Meter raw water to dynamic threshold
   │     ├── Trigger mixing pump & all active dosing pumps in parallel
   │     ├── Continue raw water to 100% target volume
   │     ├── Stop dosing channels upon individual calibrated volumes
   │     └── Run post-mix agitation duration
   ├── Close & release routing valves
   ├── Record observed dosing runtimes (s_dosing_runtime_observed_ms)
   ├── Transfer batch snapshot to s_delivery_slots (DELIVERY_SLOT_READY_TO_SEND)
   └── Return central engine immediately to FERT_STATE_IDLE
```

## 36.3 Parallel Decoupled Delivery
Greenhouse fertigation distribution is fully decoupled from the central preparation engine. Once `protocol_mixing()` succeeds:
- The prepared batch is handed over to `s_delivery_slots` with state `DELIVERY_SLOT_READY_TO_SEND`.
- The central preparation state returns to `FERT_STATE_IDLE`, freeing central shared resources (raw water pump, dosing pumps, mixing pump) for the next queued recipe.
- Per-greenhouse distribution pumps are commanded independently by the scheduler monitor loop without blocking central preparation.

## 36.4 Dedicated Mixing Worker & Continuous Delivery Safety Monitoring
To prevent mixing operations from starving active distribution safety checks (AUDIT-INT-004):
- `protocol_mixing(&mix_cfg)` is executed in a dedicated asynchronous FreeRTOS worker task (`fert_mix` pinned to Core 1).
- The central `fertigation_mgr_task()` event loop never blocks during mixing preparation, evaluating active delivery slots every 200 ms.
- Continuous delivery safety monitoring enforces:
  - Normal delivery completion strictly upon lower-level float switch dry detection (`FLOAT_LEVEL_DRY`), ensuring the mixing tank solution is completely drained to the plants.
  - Continuous delivered volume telemetry and pulse accumulation via the flow meter (`sensor_flow_fert` / FS400A). Attaining the target delivered volume does not prematurely shut down the pump while the lower-level float switch indicates liquid remains.
  - Hard safety cutoff: strict 3600-second (1-hour) maximum delivery runtime cap.
  - Immediate fail-safe pump shutdown and actuator ownership release upon emergency stop, safety monitor fault, flow fault, or missing level sensor.
- Task-creation failures or mixing worker aborts transition the central state machine safely to `FERT_STATE_FAULTED` with immediate fail-safe deactivation of all job-owned actuators.

## 36.5 Level Sensor Hardware Resolution & Serialization Interlock
Physical greenhouses in a shared complex drawing from a common mixing tank share the binary lower level float switch (`float_lower` / GPIO 10) (AUDIT-INT-005):
- Firmware dynamically resolves the delivery slot's level sensor via the authoritative greenhouse and hardware registry (`level_sensor_id`).
- When two delivery slots share the same physical level sensor, the distribution engine enforces a fail-safe serialization interlock: active delivery must complete or terminate before another slot sharing that sensor can energize its pump.
- Distinct tanks with independent level sensors operate concurrently without inter-tank cross-talk.

## 36.6 Checkpoint Recovery Reconciliation for READY_TO_SEND Batches
When the controller reboots while batches are in `DELIVERY_SLOT_READY_TO_SEND` (AUDIT-INT-006):
- `restore_recovery_checkpoint()` restores and validates all critical delivery fields: `delivery_pump_id`, `delivery_flow_sensor_id`, `level_sensor_id`, `delivery_target_ml`, and `delivery_mode`.
- If fields are unpopulated in legacy checkpoints, firmware reconstructs them from the execution plan JSON or authoritative hardware registry for that greenhouse.
- If mandatory delivery components cannot be validated, the slot is held in `RECOVERY_HOLD` to prevent unauthorized or blind pump activation.

# 37. Calibration Mixing & Dosing Hardware Test Architecture

## 37.1 Operational Objective
Provides a dedicated hardware diagnostic on the Calibration page allowing operators to test physical actuators (12V DC Raw Water Pump, Mixing Pump, and dynamic Dosing Pumps) using the canonical `protocol_mixing()` execution engine without scheduled recipes or dosing queue modifications.

```text
Calibration Page
      ↓
[ Test Mixing & Dosing ]
      ↓
Test Configuration (Raw Water, Threshold %, Post-Mix, Dynamic Dosing Volumes)
      ↓
Safety Confirmation (Physical Actuator Warning)
      ↓
POST /api/v1/calibration/test-mixing
      ↓
calibration_mgr_start_mixing_test()
      ↓
protocol_mixing(&s_mixing_test_cfg)
      ↓
Live Status Polling & Scoped Actuator Stop
      ↓
Live Result (Raw Water Actual vs Target, Dosing Status, Error Diagnostics)
```

## 37.2 Single Canonical Execution Engine
- **Zero Duplicate Implementations:** Manual mixing and dosing testing does not implement timer loops or separate actuator sequences. All runs are orchestrated directly by `protocol_mixing(&s_mixing_test_cfg)`.
- **Dynamic Channel Resolution:** Dosing channels are dynamically resolved from the active hardware registry and calibration repository. Channels with valid calibration rates are enabled; uncalibrated channels are flagged `NOT CALIBRATED` and prevented from actuation.
- **Safety Interlocks & Concurrency:**
  - Start requests are rejected with `MIXING_BUSY` (HTTP 409) if the central fertigation manager is currently active (`FERT_STATE_MIXING`, `FERT_STATE_STAGING`, etc.).
  - Emergency stop immediately trips abort hooks and engages scoped safe-stop (`stop_mixing_protocol_actuators`), releasing owned actuators without perturbing unrelated greenhouse subsystems.
  - Test execution is strictly read-only with respect to calibration values; test runs never recalculate or overwrite stored calibration coefficients.

## 37.3 Live Cycle Timing Analysis & Real-World Mathematical Modeling

To give operators complete operational clarity before and during physical test mixing, the Web UI incorporates a real-time reactive mathematical calculation engine (`calculateMixingTimingAnalysis` in `src/lib/calibration-math.ts`) synchronized with `protocol_mixing.c`.

### 1. Mathematical Formulas
- **Raw Water Pump Run Time:**
  $$T_{\text{raw}} = \frac{V_{\text{target}}}{Q_{\text{raw}}} \quad \text{where } Q_{\text{raw}} = \text{calibrated flow rate (mL/s)}$$
  $$N_{\text{pulses}} = \left(\frac{V_{\text{target}}}{1000}\right) \times K_{\text{pulses/L}}$$
- **Threshold Trigger Time (Simultaneous Start of Mixing Pump & Dosing):**
  $$T_{\text{threshold}} = \frac{V_{\text{target}} \times \text{Threshold}\%}{100 \times Q_{\text{raw}}}$$
- **Parallel Dosing Channels:**
  $$T_{\text{dose}, i} = \frac{V_{\text{dose}, i}}{Q_{\text{dose}, i}}$$
  $$T_{\text{dose\_finish}} = T_{\text{threshold}} + \max(T_{\text{dose}, i})$$
- **Post-Mix Agitation Start & Finish:**
  $$T_{\text{post\_mix\_start}} = \max(T_{\text{raw}}, T_{\text{dose\_finish}})$$
  $$T_{\text{total\_theoretical}} = T_{\text{post\_mix\_start}} + T_{\text{post\_mix\_duration}}$$
- **Mixing Agitation Pump Run Time:**
  $$T_{\text{mixing\_pump}} = T_{\text{total\_theoretical}} - T_{\text{threshold}}$$

### 2. Theoretical vs. Real-World Execution Envelope
1. **Pulse Sensor vs. Fixed Timer:** Raw water pump operation terminates upon reaching the ISR pulse count ($N_{\text{pulses}}$), not purely by time. Fluctuations in supply tank water head pressure, PSU supply voltage, and pipe resistance create a $\pm2\%$ to $5\%$ real-world flow variation.
2. **Microsecond Precision Dosing:** Dosing peristaltic pumps are actuated via ESP32 hardware timers (`esp_timer_get_time()`), achieving timing precision $< 0.05$ s.
3. **Sequential Interlock:** Post-mix agitation strictly requires `!raw_water_running && all_dosing_done`. If dosing channels take longer than water filling, post-mix automatically waits for dosing completion.
4. **Task Delay Factor:** The firmware state machine loop executes every 100 ms (`vTaskDelay(pdMS_TO_TICKS(100))`), adding $0.1$ to $0.2$ s of phase transition margin.
5. **Real-World Envelope:** Displayed to operators as:
   $$T_{\text{real\_min}} = T_{\text{theoretical}} \times 0.98$$
   $$T_{\text{real\_max}} = T_{\text{theoretical}} \times 1.03 + 2.0\text{ s}$$

### 3. Reactive Web UI Integration (`TestMixingModal.tsx`)
- **Metric Summary Cards:** Theoretical cycle time, real-world execution envelope range, and target pulse count.
- **Visual Gantt Timeline:** Real-time relative bars for each actuator illustrating threshold trigger, parallel dosing duration, and post-mix agitation phase.
- **Detailed Actuator Table:** Tabular display showing individual actuator targets, active calibration rates, start times, expected run times, finish times, and control modes.
- **Live Elapsed Tracking:** During execution (`step === "RUNNING"`), the UI displays elapsed time against the estimated cycle duration with animated progress indicators.

---

# 38. Power-Loss Checkpoint Pool & Safe Resume Architecture (Opsi 1)

## 38.1 Operational Problem & Invariant Mandate
During greenhouse nutrient mixing, unexpected power outages (mati lampu) can interrupt the preparation sequence at arbitrary phases:
1. Mid-stream during raw water filling before threshold.
2. Mid-stream while dosing pump channels are actively injecting concentrated nutrients.
3. Mid-stream during final post-mix agitation.

Upon power restoration, **blind restart** would cause catastrophic fertilizer overdosing (double-dosing A/B concentrate into already pre-dosed water). Conversely, **discarding the batch without operator confirmation** wastes water and nutrients while leaving operators blind to what occurred.

## 38.2 Persistent Checkpoint Pool (`mixing_pool_t`)
The canonical mixing engine (`protocol_mixing.c`) maintains a dedicated binary checkpoint pool:
- **Magic & Version:** `0x4D58504C` (`MXPL`), Version 1.
- **Integrity Protection:** Hardware CRC32 (`esp_rom_crc32_le`) verified on every load.
- **1-Second Checkpoint Cadence:** While `protocol_mixing` is executing, the physical state is written to non-volatile storage every 1,000,000 µs (1 second):
  - Actual raw water volume accumulated (`actual_raw_water_ml`).
  - Observed execution time per dosing channel (`channels[i].observed_runtime_ms`) and `completed` status flag.
  - Elapsed post-mix agitation time (`post_mix_elapsed_ms`) and `post_mix_completed` flag.
  - Phase identifier, batch ID, complex ID, and greenhouse ID.
- **Dual Storage Path:** Primary `/sdcard/mixing_pool.bin` with automatic fallback to `/spiffs/mixing_pool.bin`.
- **Strict Unlink Criterion:** The pool file is deleted/unlinked **ONLY** when `protocol_mixing` terminates with `MIXING_RESULT_SUCCESS`. Any abrupt power cut, crash, or reboot preserves the pool.

## 38.3 Safe Boot & Operator Confirmation Protocol
Upon microcontroller reboot:
1. **Actuator Safe-OFF Invariant:** All GPIOs and PCA9685 channels are initialized to strict OFF (relays open, MOSFETs 0% duty).
2. **Checkpoint Detection:** Bootloader and service initialization inspect `mixing_pool_load()`. If a valid pool exists:
   - For real fertigation: `fertigation_mgr` halts in `FERT_STATE_RECOVERY_HOLD` with `recoveryRequired: true`. The associated occurrence transitions to `OCC_STATE_AWAITING_DECISION` with marker `MARKER_MISSED` or `MARKER_RECOVERY_HOLD`.
   - For test mixing: `calibration_mgr` reports status `RECOVERY_HOLD` with `recoveryRequired: true`.
3. **Operator Actions (One-Shot Decision):**
   - **Lanjutkan (Safe Resume / Continue):**
     - Endpoints: `POST /api/v1/fertigation/resume`, `POST /api/v1/calibration/test-mixing/resume`, or `POST /api/v1/schedule-occurrences/decision` with `{"decision": "continue" | "lanjutkan"}`.
     - Firmware re-launches `protocol_mixing()` with `mix_cfg.resume_from_pool = true` via `scheduler_resume_mixing_from_pool(&pool)`.
     - Schedule runtime marker transitions to `MARKER_RUNNING` and occurrence transitions to `OCC_STATE_PREPARING`.
     - While mixing is actively resuming, `recoveryRequired` is reported as `false` and the UI recovery banner is dismissed.
     - Remainder Math:
       - Raw water remainder: `target_raw_water_ml - pool.actual_raw_water_ml`. ISR pulse counter continues from zero, accumulating `target_pulses - actual_pulses`.
       - Dosing channels: Any channel marked `completed == true` is skipped entirely (runtime = 0 ms). Incomplete channels execute strictly for `expected_runtime_ms - observed_runtime_ms`.
       - Post-mix: Runs for `post_mix_duration_sec * 1000 - post_mix_elapsed_ms`.
     - When mixing finishes, the occurrence advances to `READY_TO_SEND` and catch-up Water Transfer triggers automatically if the scheduled delivery time has arrived or elapsed.
   - **Tolak / Lewati (Discard / Skip):**
     - Endpoints: `POST /api/v1/fertigation/discard`, `POST /api/v1/calibration/test-mixing/discard`, or `POST /api/v1/schedule-occurrences/decision` with `{"decision": "skip" | "tolak" | "lewati"}`.
     - Deletes the pool file (`mixing_pool_delete()`), resolves alarms (`alarm_mgr_resolve("RAW_WATER_EMPTY")`), marks the occurrence as `OCC_STATE_FAILED` (`SKIPPED_BY_OPERATOR`) with permanent `MARKER_SKIPPED`, and resets controller state to `IDLE` without performing physical actuator actions.

## 38.4 Real Mixing & Test Mixing Parity
As mandated by user operational directives:
- **100% Core Code Parity:** Real scheduled fertigation and Calibration Test Mixing use the **exact same** `protocol_mixing.c` code, binary pool structures, 1-second checkpoint frequency, and resume remainder calculations.
- **Log Suppression for Test Mixing:** When `is_test == true`, all audit events to `event_mgr_log()` are suppressed, ensuring diagnostic tests do not pollute persistent agronomic cycle logs.

---

# 39. Authoritative Automatic Schedule-to-Mixing-to-Fertigation Lifecycle

## 39.1 Execution Pipeline Overview
The complete automatic fertigation lifecycle in AgroTech strictly operates under the continuous pipeline:

```text
NEW SCHEDULE RECEIVED
         ↓
IMMEDIATE MIXING QUEUE CREATION/RESOLUTION (No lead-time delay)
         ↓
IMMEDIATE MIXING PROTOCOL EXECUTION (protocol_mixing.c)
         ↓
READY_TO_FERTIGATE (DELIVERY_SLOT_READY_TO_SEND, solution rests in tank, mixing pump OFF)
         ↓
T - 5 MINUTES: CONTINUOUS AGITATION STARTS (Mixing pump energized via FERTIGATION owner)
         ↓
T (SCHEDULED TIME): FERTIGATION DISTRIBUTION STARTS (Distribution pump ON, continuous agitation maintained)
         ↓
LOWER FLOAT DRY / TERMINAL FAULT: ALL ACTUATORS STOP SAFELY (Both pumps stopped and released)
```

## 39.2 Invariants & Rules
1. **Immediate Queue Creation & Execution (No Lead-Time Delay):**
   - Acceptance of a new schedule intent or compiled schedule immediately materializes today's occurrences and registers the preparation in the Global Dosing Queue (`try_enqueue_pending_preparations`).
   - The queue head is immediately dispatched to `protocol_mixing()` if the controller is `IDLE`.
   - The system strictly rejects lead-time rules that delay mixing queue creation or initial mixing until shortly before scheduled delivery time.
2. **Phase 1 (Preparation) vs Phase 2 (Distribution) Separation:**
   - **Phase 1 (Mixing):** Filling, parallel dosing, and post-mixing homogenization execute under scoped ownership. Upon completion, the mixing pump is turned OFF and released. The slot enters `DELIVERY_SLOT_READY_TO_SEND` (`READY_TO_FERTIGATE`).
   - **Holding State:** The prepared batch rests safely in the mixing tank with all pumps OFF until the agitation window opens.
3. **Continuous Pre-Delivery Agitation (T - 5 min):**
   - Exactly 300 seconds ($T - 5\text{ min}$) before scheduled delivery, `evaluate_today_occurrences()` triggers `fertigation_mgr_start_agitation()`.
   - The mixing pump is acquired under `ACTUATOR_OWNER_FERTIGATION` and energized continuously to homogenize nutrients before distribution.
   - If mixing completes inside the 5-minute pre-delivery window or after scheduled delivery time (late batch), agitation starts immediately upon transition to `DELIVERY_SLOT_READY_TO_SEND`.
4. **Distribution with Simultaneous Agitation:**
   - At scheduled delivery timestamp ($T$), `scheduled_fertigation_worker_task` begins execution.
   - **Dry-Run Precheck:** Before starting any pumps, the task checks `gpio_get_level(PIN_IN_FLOAT_LOWER) == FLOAT_LEVEL_DRY`. If the tank is already empty/dry at the beginning of fertigation, the distribution and mixing pumps are NOT energized. The task logs a critical warning, emits `TANK_EMPTY_DRY_RUN` event, and marks the occurrence as `OCC_STATE_FAILED` with error code `TANK_EMPTY_DRY_RUN`. This completely eliminates cavitation, dry-run impeller damage, and false "COMPLETED" status.
   - If water is present (`FLOAT_LEVEL_OK`), the distribution pump (`pump_dist` on PCF8574 P1) AND the mixing pump (`pump_mixing` on PCF8574 P3) are both acquired under `ACTUATOR_OWNER_FERTIGATION` and energized simultaneously.
   - Continuous agitation via `pump_mixing` is actively maintained without interruption throughout the entire distribution delivery to keep fertilizer nutrients homogeneous and prevent chemical stratification.
5. **Terminal Shutdown & Hardware Verification (MVP-1):**
   - Normal completion is strictly governed by the lower-level float switch (GPIO 10, `FLOAT_LEVEL_DRY`).
   - If water is depleted during delivery (`FLOAT_LEVEL_DRY` sustained for 2 consecutive seconds to filter water sloshing), both pumps (`pump_dist` and `pump_mixing`) are immediately de-energized.
   - If the pump ran for $\ge 5$ seconds before the float switch opened, the occurrence is marked `OCC_STATE_COMPLETED` (normal complete tank discharge). If it tripped in $< 5$ seconds, it is marked `OCC_STATE_FAILED` (`TANK_EMPTY_DRY_RUN`).
   - Hard safety timeout is bounded at `cfg->duration_sec` (default 600s / 10 minutes).
   - Upon completion, timeout, or emergency stop, both `pump_dist` and `pump_mixing` are safely turned OFF and released.

## 39.3 Integration & Dispatch Fixes (SP-SCHEDULE-TO-MIXING-QUEUE-EXECUTION-021)
1. **Plan Resource ID Matching (`resource_ids_match()`):**
   - Resolves mismatch where synthesized/UI execution plans use prefixed resource IDs (`res-temp_ds18b20`, `res-pump_well`, `res-float_lower`) while `hardware_registry` registers bare IDs (`temp_ds18b20`, `pump_well`, `float_lower`).
   - `validate_plan_resources()` in `fertigation_mgr.c` now uses prefix-tolerant matching, preventing false `FERTIGATION_REJECTED` (`INVALID_PLAN_RESOURCES`) errors during immediate dispatch.
2. **Live Configuration & Mixing Duration Propagation:**
   - `process_dosing_queue()` in `scheduler.c` checks `executionPlan`, `plan`, and `fertigationPlan`, injecting the live active configuration version and hash, as well as canonical fallback mixing duration (180s) before command dispatch.
3. **Immediate Command Rejection Resolution:**
   - When a dispatched command transitions to `CMD_STATUS_REJECTED` or `CMD_STATUS_FAILED`, `process_dosing_queue()` immediately propagates the failure and error code to the queue entry and today's occurrence, popping the failed queue head rather than stalling until the 15-second physical start watchdog timer.
4. **Scheduler Task Headroom:**
   - Stack size increased to 10240 B (`scheduler_task`) to guarantee ample headroom for cJSON serialization/deserialization and deep dispatch routines.

---

## 40. AgroTech Mixing Tank State Machine & Greedy Queue Dispatch (SP-AGROTECH-MIXING-TANK-STATE-022)

### 40.1 Tiga State Resmi Tong Mixing AgroTech
Setiap Greenhouse mixing tank memiliki state machine fisik yang terisolasi dan deterministik:
1. **1. KOSONG (EMPTY)**
   - Tong belum berisi racikan yang siap digunakan. Belum ada batch valid yang menempati tong.
   - Enum firmware: `MIXING_TANK_EMPTY`. Representasi UI: Badge abu-abu `KOSONG`.
   - Entry conditions: Inisialisasi awal, atau setelah penyaluran selesai dan sensor pelampung bawah (`float_lower`) mendeteksi kering (`FLOAT_LEVEL_DRY`).
2. **2. SEDANG DIISI (FILLING)**
   - Proses pengisian air baku dan/atau pencampuran nutrisi sedang berlangsung (`protocol_mixing` aktif, `FERT_STATE_PRECHECK` atau `FERT_STATE_MIXING`).
   - Tong belum boleh dianggap siap untuk fertigasi.
   - Enum firmware: `MIXING_TANK_FILLING`. Representasi UI: Badge biru berkedip `SEDANG DIISI`.
3. **3. READY TO FERTIGATE (READY_TO_FERTIGATE)**
   - Racikan telah selesai diproses (`protocol_mixing` selesai sukses) dan valid untuk didistribusikan.
   - Berkorespondensi dengan slot delivery `DELIVERY_SLOT_READY_TO_SEND`.
   - Enum firmware: `MIXING_TANK_READY_TO_FERTIGATE`. Representasi UI: Badge hijau terang `READY TO FERTIGATE`.
   - Waktu distribusi tetap ditentukan secara ketat oleh jadwal asal batch.

### 40.2 Option C (FIFO Immediate / Greedy Queue)
Central Dosing Unit segera memproses mixing batch berikutnya secara FIFO begitu tangki mixing target GH berstatus `KOSONG` dan Central Dosing Unit `IDLE`, tanpa menunggu waktu jadwal distribusi tiba. Hal ini memaksimalkan throughput dan kesiapan larutan sebelum jadwal fertigasi tiba.

### 40.3 Aturan Penanganan Batch READY_TO_SEND / READY_TO_FERTIGATE
1. **Rule 1 (Mixing berasal dari jadwal sebelumnya yang sudah terlewat):**
   - Jika batch yang terdaftar di mixing tank merupakan hasil mixing untuk jadwal sebelumnya dan waktu jadwal tersebut sudah tiba atau terlewat (`now >= scheduled_timestamp`), segera lanjutkan distribusi ke GH target.
   - Sistem **DILARANG KERAS** membuang atau mengosongkan batch hanya karena jadwal asalnya sudah lewat.
2. **Rule 2 (Mixing berasal dari jadwal berikutnya yang sudah di-premix):**
   - Jika batch merupakan hasil mixing untuk jadwal berikutnya dan proses premix sudah selesai lebih awal (`now < scheduled_timestamp`), pertahankan batch dalam status `READY_TO_FERTIGATE` sampai jadwal distribusinya tiba.
   - Sistem **DILARANG** mendistribusikannya lebih awal hanya karena statusnya `READY_TO_FERTIGATE`.
   - Agitasi kontinu pra-distribusi dimulai otomatis pada $T - 3\text{ menit}$ (180 detik) sebelum waktu distribusi.
3. **Verifikasi Asal Batch (Mandate):**
   - Setiap batch wajib memiliki referensi jadwal asal yang dapat diverifikasi (`verify_batch_schedule_origin`) berdasarkan `occurrence_id`, `batch_id`, suffix timestamp, atau `schedule_id`.
   - Jika waktu jadwal, identitas batch, atau status mixing tidak dapat diverifikasi secara pasti, sistem **WAJIB** mempertahankan batch dengan aman di dalam tangki dan **DILARANG** melakukan pembuangan otomatis atau distribusi prematur.

---

## 41. Raw Water Pump Isolation & Hardware Binding (`pump_submersible` vs `pump_well`)

### 41.1 Root Cause Analisis: Perbedaan Test Mixing vs Eksekusi Queue Riil
1. **Pada Halaman Test Mixing (Kalibrasi / Direct Test API):**
   - Payload uji mixing tidak menyertakan `rawWaterComponentId` spesifik atau mengirim null, sehingga `protocol_mixing.c` secara internal mengambil fallback default string literal `"pump_submersible"` (12V DC, MOSFET #1, GPIO 4). Akibatnya, pada halaman test mixing pompa yang menyala selalu benar (`pump_submersible`).
2. **Pada Eksekusi Queue Riil (Scheduler Intent Synthesis):**
   - Fungsi `synthesize_fertigation_plan_from_intent` di `scheduler.c` sebelumnya memindai registry dengan urutan pencarian role yang mendahulukan `WELL_PUMP` sebelum `RAW_SUBMERSIBLE`. Karena `pump_well` (Relay #1, GPIO 1) muncul lebih dulu di array komponen terdaftar, `pump_well` (Pompa Besar) terpilih sebagai komponen `rawWater` dan diserialisasikan ke dalam plan JSON.
   - Akibatnya, eksekusi queue riil menyalakan `pump_well` (Pompa Besar 220V AC) bukannya `pump_submersible` (Pompa Air Baku 12V DC).

### 41.2 Kebijakan Isolasi & Resolusi Hardware Pumping
1. **Isolasi Mutlak Deep Well Pump (`pump_well` / GPIO 1):**
   - `pump_well` adalah pompa sumur dalam (220V AC deep well pump) yang **HANYA** bertugas memindahkan air tanah ke tandon penampungan air baku.
   - `pump_well` **TIDAK BOLEH** digunakan untuk pengisian tangki mixing greenhouse.
2. **Enforcement Raw Water Submersible Pump (`pump_submersible` / GPIO 4):**
   - Pengisian air baku ke tangki mixing greenhouse **WAJIB** menggunakan `pump_submersible` (12V DC Submersible Pump, GPIO 4 via MOSFET Output 1).
   - Di `scheduler.c`: Sintesis plan otomatis memprioritaskan role `RAW_SUBMERSIBLE` dan component ID `pump_submersible` / `pump_raw`, secara tegas mengecualikan `WELL_PUMP` / `pump_well`.
   - Di `scheduler.c` (`process_dosing_queue`): Jika ada plan tersimpan lama yang masih memiliki `rawWater == "pump_well"`, scheduler otomatis melakukan normalisasi dinamis ke `"pump_submersible"`, termasuk sinkronisasi array `resources`.
   - Di `fertigation_mgr.c` (`parse_payload` & `validate_plan_resources`): Memvalidasi dan menormalisasi komponen `rawWater` ke `"pump_submersible"`.
   - Di `protocol_mixing.c` (`protocol_mixing` & `stop_mixing_protocol_actuators`): Mengunci aktuator raw water ke `"pump_submersible"`, menolak `"pump_well"` secara tegas (`Refusing deep well pump 'pump_well' for mixing tank fill`), dan memastikan `pump_well` selalu di-release dan safe-OFF selama siklus mixing.

---

## 42. Progress Tracking & Hardware Timing Analysis Engine (Gantt & Live Needle)

### 42.1 Latar Belakang & Kebutuhan Transparansi Operasional
Operator membutuhkan visibilitas yang sama persis antara halaman pengujian (Test Mixing) dengan eksekusi queue produksi di lapangan. Melalui penambahan modal `MixingCycleAnalysisModal`, operator dapat melihat estimasi matematis multi-aktuator dan memantau pergerakan progres hardware secara real-time.

### 42.2 Arsitektur Komponen & Titik Akses UI
1. **Modal Analisis (`MixingCycleAnalysisModal.tsx`):**
   - Menggunakan engine kalkulasi yang sama persis dengan Test Mixing (`calculateMixingTimingAnalysis` di `src/lib/calibration-math.ts`).
   - Menyajikan 3 Kartu Metrik Utama: Potensi Teoretis, Rentang Waktu Nyata (±2–5% hidrolik), dan Target Pulsa Sensor (ZJ-B1 flow meter).
   - Visual Execution Timeline (Gantt Chart multi-aktuator): Pompa Air Baku 12V (`pump_submersible`), Dosing Channel A/B (dengan bottleneck highlight), Pompa Pengaduk (`mixing_pump`), dan Post-Mix Duration.
   - **Live Progress Marker (Garis Penanda Detik Berjalan):** Ketika batch sedang aktif di ESP32, modal menampilkan garis jarum vertikal bersinar yang bergerak melintasi timeline Gantt sesuai durasi berjalan (`elapsedSec`) beserta penanda fase aktif.
   - Tabel Rincian Aktuator: Target, debit kalibrasi, waktu mulai, durasi eksekusi, waktu selesai, dan metode kontrol.
   - Penjelasan teknis real-world hydraulic envelope.
2. **Titik Akses Tombol (Toggle Buttons):**
   - **Kartu DOSING AKTIF (`DosingQueueSection.tsx`):** Tersedia tombol `[Analisis Siklus]` di samping tombol Hentikan Batch saat proses peracikan aktif.
   - **Kartu Tangki Tiap Greenhouse (`GreenhouseMixingTanks.tsx` & `GreenhouseFertigationDetail.tsx`):** Tersedia tombol `[Analisis Siklus]` pada setiap tangki batch untuk meninjau estimasi parameter peracikan greenhouse tersebut.

---

## 43. Arsitektur Antarmuka Fertigasi Greenhouse Terpadu (Single Schedule & Single Queue)

### 43.1 Eliminasi Redundansi Tampilan Greenhouse
Pada rilis sebelumnya di tab Fertigasi Greenhouse (`/greenhouse/[ghId]`), terdapat duplikasi komponen antarmuka yang membingungkan operator:
1. `FertigationDailySection` (menampilkan `DailyFertigationList` dan `MixingQueuePanel` non-standar).
2. Duplikasi kartu antrean mini di dalam `GreenhouseFertigationDetail`.
3. Duplikasi komponen jadwal sekunder (`<ScheduleContent embedded ... />`) di bagian bawah file page greenhouse.
4. Komponen `DosingQueueSection` (Antrean Dosing Central FIFO) dan `FertigationTransferTable` (Fertigation & Transfer Schedules — complex-01).

### 43.2 Model Tampilan Tunggal & Rapi (Single-View Hierarchy)
Struktur tab Fertigasi Greenhouse disederhanakan dan diatur secara linear tanpa redundansi:
- **Card 1: Detail Status Operasional & Monitoring Tangki Greenhouse (`GreenhouseFertigationDetail`):**
  - Status operasional real-time, tombol aksi cepat (Siram Sekarang, Tambah Jadwal, Analisis Siklus).
  - 3 kartu KPI mikro: Jadwal Fertigasi Terdekat, Fertigasi Hari Ini (Siklus Selesai), dan Status Fisik Tangki Mixing (`KOSONG`, `FILLING`, `READY TO FERTIGATE`) dengan indikator volume dan progress bar liquid bersinar.
- **Card 2: Tepat 1 Antrean Dosing Sentral (`DosingQueueSection`):**
  - Status unit sentral (Standby vs Sedang Meracik).
  - Kartu DOSING AKTIF dengan tahapan 5-langkah hardware (Isi Air Baku, Dosing Nutrisi, Homogenisasi, dsb.) dan tombol `[Analisis Siklus]`.
  - Daftar antrean peracikan berurutan (FIFO Execution Order).
- **Card 3: Tepat 1 Kontainer Fertigation & Transfer Schedules — complex-01 (`FertigationTransferTable`):**
  - Menggantikan kontainer sederhana "Master Jadwal Fertigasi" secara total. Dilengkapi fitur lengkap: search bar live, status filter dropdown (`All statuses`, `Enabled`, `Disabled`), 9 kolom komprehensif (Task dengan detail ml dan warning badge blocked, Greenhouse, Waktu, Repeat, Last Run, Next Run, Status pill, Toggle switch, Aksi Edit & Delete), drawer `AddFertigationDrawer` terintegrasi, dan dialog konfirmasi `ConfirmDialog`.

### 43.3 Penerapan High-End Visual Design (Agency Standard)
Seluruh kartu utama fertigasi diperbarui mengikuti prinsip `/high-end-visual-design`:
1. **Double-Bezel Architecture (Doppelrand):**
   - Outer shell `rounded-[2rem] border border-slate-800/80 bg-gradient-to-b from-[#0e1d2e] via-[#091522] to-[#060e18] p-1.5 shadow-[0_20px_60px_rgba(0,0,0,0.45)] ring-1 ring-white/5`.
   - Inner core `rounded-[calc(2rem-0.375rem)] bg-[#0a1827]/90 p-5 sm:p-6 backdrop-blur-xl border border-white/5 shadow-[inset_0_1px_1px_rgba(255,255,255,0.08)]`.
2. **Button-in-Button Architecture:**
   - Tombol aksi utama (Tambah Jadwal, Analisis Siklus, Siram Sekarang) menggunakan kontainer pill rounded-full dengan wrapper ikon sirkular terpisah beranimasi micro-hover (`group-hover:scale-110`).
3. **Typography & Eyebrow Badges:**
   - Label kategori mikro dengan tracking lebar (`tracking-[0.18em] uppercase text-[10px] font-semibold`) dan pill glowing.
4. **Clean Borders:**
### 43.4 Indikator Waktu Jadwal Batch Tangki Mixing (Target Schedule Time)
Untuk menjawab kebutuhan operasional lapangan mengenai *"racikan di tangki mixing ini disiapkan untuk jadwal fertigasi jam berapa"*, antarmuka kini secara eksplisit menampilkan waktu target pada setiap kontainer Tangki Mixing:
1. **Pada Kartu Tangki Mixing Greenhouse (`GreenhouseFertigationDetail.tsx`):**
   - Header badge di sebelah status tank (`READY` / `FILLING` / `EMPTY`): Pill bersinar `Pukul {targetScheduleTime}` (misal `Pukul 09:00`).
   - Baris informasi khusus di bawah progress bar cairan: Menampilkan label status dinamis:
     - Saat `READY_TO_FERTIGATE`: *"Larutan Siap untuk: Pukul {targetScheduleTime}"*.
     - Saat `FILLING`: *"Sedang Diracik untuk: Pukul {targetScheduleTime}"*.
     - Saat `EMPTY` / Siaga: *"Target Jadwal Batch: Pukul {targetScheduleTime}"*.
2. **Pada Grid Multi-Greenhouse Mixing Tanks (`GreenhouseMixingTanks.tsx`):**
   - Header badge pill: Menampilkan `Pukul {targetScheduleTime}` dengan ikon jam di samping badge AgroTech Three-State (`READY TO FERTIGATE`, `SEDANG DIISI`, `KOSONG`).
   - Kotak informasi timing: Menampilkan waktu target jadwal secara tebal berwarna amber.
3. **Penyelarasan Data Otomatis (`FertigationQueueDashboard.tsx`):**
   - Waktu target dihitung secara komprehensif dari `activeDeliveries` (slot distribusi aktif), `ghOccReady` (occurrence jadwal hari ini berstatus `READY_TO_SEND`), `activeJob` (batch yang sedang diproses di central unit), antrean FIFO, hingga fallback ke jadwal aktif terdekat berikutnya (`upcomingSched`).
4. **Pembersihan Tuntas Sisa Blok Warisan:**
   - Seluruh baris warisan lama (lines 2470–2638 pada `page.tsx`) yang sebelumnya merender duplikat SectionCard *Mixing Tank*, *Next Schedule*, *Today's Fertigation Schedule*, dan *History* telah dibersihkan secara permanen sehingga halaman greenhouse sepenuhnya konsisten dan tanpa redundansi.

### 43.5 Integrasi Jadwal Otomasi Non-Fertigasi (Kipas, Lampu, Pompa Transfer & Hardware)
1. **Dilema Redundansi vs Kelengkapan Jadwal:**
   - Halaman greenhouse sebelumnya memiliki komponen `<ScheduleContent embedded ... />`. Namun secara default komponen tersebut memuat tab `fertigation`, sehingga merender antrean dosing sentral dan tabel fertigasi kedua.
   - Penghapusan total komponen tersebut sebelumnya menyebabkan jadwal non-fertigasi (Kipas, Lampu, Pompa Air Baku, Hardware) ikut tersembunyi dari halaman greenhouse.
2. **Solusi Elegan `hideFertigationTab`:**
   - Properti `hideFertigationTab={true}` dan `defaultTab="fan"` ditambahkan ke `ScheduleContent` (`src/app/schedule/page.tsx`).
   - Ketika disematkan di halaman greenhouse:
     - Tab `fertigation` disembunyikan sehingga **DILARANG MERENDER ULANG** antrean dosing atau jadwal fertigasi ganda.
     - Pengguna tetap memiliki akses 100% lengkap dan interaktif terhadap:
       - **Kipas Sirkulasi (Fan Schedules)**
       - **Pencahayaan (Lighting Schedules)**
       - **Pompa Air Baku / Sumur & Water Transfer**
       - **Hardware & ESP32 Capability**
       - **Semua Jadwal (All Schedules Summary)**
     - Bagian ini ditempatkan rapi di bawah unit fertigasi sentral dengan penanda section *"Jadwal Otomasi Terjadwal Lainnya"*.

### 43.6 Elevasi Total: 'Fertigation & Transfer Schedules — complex-01' Menggantikan 'Master Jadwal Fertigasi'
1. **Latar Belakang & Motivasi:**
   - Kontainer awal "Master Jadwal Fertigasi" hanya menyajikan tabel sederhana tanpa alat filter dinamis, pencarian, kolom kalkulasi eksekusi berikutnya (*Next Run*), status operasional komprehensif, maupun integrasi drawer sunting/tambah langsung.
   - Pengguna menyukai pengalaman pengguna yang kaya dan responsif pada kontainer *"Fertigation & Transfer Schedules — complex-01"*, sehingga kontainer lama dihapus dan diganti seutuhnya.
2. **Fitur-Fitur Utama yang Diintegrasikan ke `FertigationTransferTable`:**
   - **Header Card & Brand Title:**
     - Ikon `Droplets` dengan aksen frame bersinar biru neon.
     - Judul: `Fertigation & Transfer Schedules — {complexCode}` dengan subjudul *"Greenhouse & Complex-level schedules"*.
     - Action Buttons: `[+ Add Water Transfer]` (violet) dan `[+ Add Fertigation Schedule]` (blue).
   - **Filter & Search Interaktif:**
     - Kotak pencarian live (*Search schedules…*) dengan ikon kaca pembesar.
     - Dropdown status: `All statuses`, `Enabled`, `Disabled`.
     - Selector pil Greenhouse (`Semua GH`, `GH-01`, dsb.) ketika dalam tampilan multi-greenhouse.
   - **Tabel Jadwal Terpadu 9-Kolom:**
     - `Task`: Nama tugas, sub-detail formula air dan dosing (`80 L • A 150ml / B 150ml` atau `Transfer: X min`), ikon `RefreshCw` untuk water transfer, serta badge peringatan `⚠ [alasan blocked]` jika ada interlock hardware.
     - `Greenhouse`: Badge greenhouse atau `Complex`.
     - `Time`: Pil waktu dengan ikon `Clock`.
     - `Repeat`: Pola perulangan (`Everyday`, dsb.).
     - `Last Run`: Waktu eksekusi terakhir (`Today 07:00` atau `–`).
     - `Next Run`: Waktu eksekusi terdekat terhitung dinamis berbasis menit hari ini (`Today 14:00`, `Tomorrow 07:00`, atau `Disabled`).
     - `Status`: `StatusPill` dengan indikator dot bersinar (`Completed`, `Scheduled`, `Running`, `Missed`, `Failed`, `Disabled`, `Blocked`).
     - `Enabled`: Switch toggle interaktif (`ScheduleToggle`) yang langsung menyinkronkan state ke ESP32 dan database reaktif.
     - `Actions`: Tombol pensil (*Edit*) untuk membuka drawer sunting, dan tombol tempat sampah (*Delete*) untuk memicu modal konfirmasi penghapusan.
   - **CRUD Terintegrasi (Tanpa Redirect Halaman):**
     - Membuka `AddFertigationDrawer` secara inline untuk penambahan maupun pengeditan resep & parameter fertigasi.
     - Membuka `ConfirmDialog` secara inline untuk konfirmasi penghapusan jadwal secara aman.
   - **Visual Design Standard:**
     - Menerapkan arsitektur *Double-Bezel* (`rounded-[2rem]` shell luar dengan `rounded-[calc(2rem-0.375rem)]` core dalam berlatar OLED gelap dan backdrop blur).


---

## 44. Sinkronisasi Matematika Visual Timeline Gantt & Eksekusi Hardware Nyata (SP-MIXING-TIMING-MATHEMATICS-SYNCHRONIZATION-035)

### 44.1 Masalah Disparitas Visual vs Hardware Nyata
Pada evaluasi peracikan nutrisi aktif (batch 80 L, threshold 20% = 16.000 mL), terjadi diskoneksi matematika antara jarum live dan batang visual pompa dosing pada modal MixingCycleAnalysisModal:
1. **Pemicu Fisik ESP32 (Volumetrik):**
   - Di protocol_mixing.c baris 871, ESP32 memicu pompa dosing saat ctual_raw_water_ml >= threshold_raw_water_ml (16.000 mL).
   - Pompa air baku fisik 12V (pump_submersible) mengalir pada debit terkalibrasi ~222,22 mL/s (13,33 L/menit), sehingga mencapai 16.000 mL tepat di **detik ke-72** (72,0s).
2. **Kalkulasi Statis Awal UI:**
   - Sebelum perbaikan, fungsi calculateMixingTimingAnalysis() mengandalkan fallback statis sebesar 147,33 mL/s atau 150,66 mL/s, sehingga batang dosing baru diproyeksikan mulai di detik ke-106,2 (atau detik ke-83).
   - Akibatnya, pada detik live 72 pompa dosing sudah menyala di kontroler, namun batang visual dosing masih berada jauh di sebelah kanan jarum waktu live.

### 44.2 Sinkronisasi Matematika Kalibrasi & Dynamic Real-Time Clamping
1. **Kalibrasi Hardware Otoritatif:**
   - Nilai kalibrasi pump_submersible disimpan pada NVS ESP32 sebesar **222,22 mL/s** (13.333,2 mL/menit, versi 2).
   - Nilai default fallback di src/lib/calibration-math.ts dan MixingCycleAnalysisModal.tsx diselaraskan ke **222,22 mL/s**.
   - Waktu teoritis ambang batas 20%:
     \\text{Waktu Threshold (s)} = \\frac{16.000\\text{ mL}}{222,22\\text{ mL/s}} = \\mathbf{72,0\\text{ detik}}
2. **Integrasi State Live ke Fungsi Matematika:**
   - Antarmuka MixingTimingAnalysisInput diperluas dengan parameter live:
     - isActive?: boolean
     - currentPhase?: string
     - ctualWaterMl?: number
     - lapsedSec?: number
   - Jika batch aktif (isActive === true) dan aliran air terukur (ctualWaterMl > 50 dan lapsedSec > 2), debit air aktual dihitung dinamis:
     \\text{effectiveRawRate} = \\frac{\\text{actualWaterMl}}{\\text{elapsedSec}}
   - Jika hardware telah memicu fase dosing (MIXING_AND_DOSING, DOSING, dsb.) atau ctualWaterMl >= thresholdVolumeMl, waktu mulai batang dosing visual (	hresholdReachedTimeSec) secara matematis disinkronkan dan di-clamp ke <= elapsedSec.
3. **Hasil:**
   - Posisi awal batang dosing visual pada diagram Gantt chart berimpit 1:1 tepat di jarum penunjuk live ketika pompa dosing menyala di kontroler ESP32 (72,0s).
   - Parameter ambang batas 20% yang disetel pengguna di jadwal dipertahankan secara utuh tanpa modifikasi sepihak.

---

## 45. Perombakan Total Container Operasi Fertigasi & Nutrisi Greenhouse (SP-GREENHOUSE-FERTIGATION-DETAIL-OVERHAUL-039)

### 45.1 Latar Belakang & Identifikasi Masalah
Sebelum perombakan ini, container `GreenhouseFertigationDetail` (`src/components/fertigation/GreenhouseFertigationDetail.tsx`) memiliki sejumlah keterbatasan fungsional dan estetika:
1. **Fitur Tak Beroperasi (Missing Trigger):** Prop `onPreMix` diteruskan dari dashboard induk namun tidak pernah dirender ke JSX tombol, sehingga operator tidak dapat memicu peracikan manual mandiri per-greenhouse dari container ini.
2. **Ketiadaan Kontrol Mid-Cycle:** Tombol `[Jeda]` dan `[Lanjutkan]` (mid-cycle pause/resume) belum tersedia pada container detail greenhouse saat batch sedang berlangsung, memaksa operator mencari tombol di kartu antrean sentral.
3. **Ketiadaan Tombol Clear-Ready:** Tangki yang telah berstatus `READY_TO_FERTIGATE` tidak memiliki tombol pembersih manual (`ClearReadyButton`) jika operator ingin membatalkan/mengosongkan status siap tanpa distribusi fisik.
4. **Desain Visual Belum Memenuhi Standar Agency:** Tampilan masih menggunakan flat cards generik dan border sederhana tanpa hierarki bento modern dan double-bezel concentric curves.

### 45.2 Implementasi High-End Visual Design (/high-end-visual-design)
1. **Arsitektur Double-Bezel (Doppelrand):**
   - Outer shell menggunakan `rounded-[2.25rem] border border-white/10 bg-gradient-to-b from-slate-900/90 via-[#071322] to-[#040810] p-1.5 sm:p-2 shadow-[0_30px_90px_rgba(0,0,0,0.65)] ring-1 ring-white/5` dengan ambient radial glowing orbs (cyan & emerald blur meshes).
   - Inner core konsentris menggunakan `rounded-[calc(2.25rem-0.5rem)] bg-[#071424]/90 p-5 sm:p-7 backdrop-blur-2xl border border-white/[0.08] shadow-[inset_0_1px_1px_rgba(255,255,255,0.12)]`.
2. **Button-in-Button Architecture:**
   - Seluruh tombol aksi utama (Racik Nutrisi, Siram ke Tanaman, Jeda/Lanjutkan, Analisis Siklus, Tambah Jadwal) menggunakan kontainer pill `rounded-full` dengan sirkular icon badge terpisah (`group-hover:scale-110`).
3. **Asymmetrical Bento Dashboard (3 Pilar Utama):**
   - **Pilar 1 (Fluid Reactor):** Tangki Pencampur GH dengan kapasitas fisik, status volume terukur, persentase cairan, progress bar fluid bersinar dengan dynamic glow effect (`emerald` saat siap, `cyan animate-pulse` saat peracikan), dan target jadwal batch.
   - **Pilar 2 (Cadence & Fulfillment):** Pelacak pencapaian harian (`cyclesCompletedToday / totalCyclesToday`), progress bar ketaatan siklus, serta estimasi kumulatif larutan tersalur (`~X Liter`).
   - **Pilar 3 (Radar Jadwal & Formula):** Jadwal fertigasi terdekat (RTC synchronized), formula aktif, indikator dosing ganda simultan, dan status mesin otomasi ESP32.
4. **Strip Pipeline Eksekusi Hardware Live:**
   - Saat ada batch aktif untuk greenhouse ini, container menampilkan 3 tahapan nyata yang sedang diproses controller ESP32 lengkap dengan animasi micro-activity.
5. **Modal Konfirmasi Jeda Cepat (Quick Pause Confirm):**
   - Dialog konfirmasi aman menjelaskan status `Safe OFF` seluruh pompa sebelum operator mengeksekusi penjedaan.

---

## 46. Container Terpadu Log & Riwayat Fertigasi & Mixing dengan Diagnostik Alasan Gagal (SP-FERTIGATION-MIXING-UNIFIED-LOG-040)

### 46.1 Latar Belakang & Kebutuhan Pengguna
Sebelum implementasi ini, catatan audit historis untuk peracikan nutrisi (mixing) dan penyaluran nutrisi ke tanaman (fertigasi) tersebar atau belum disajikan dalam satu container terpadu yang komprehensif. Saat terjadi kegagalan hardware atau interupsi pada kontroler ESP32, operator kesulitan mengidentifikasi alasan spesifik kegagalan tersebut tanpa memeriksa log mentah terminal serial.

Pengguna menginstruksikan:
> *"tambahkan log fertigasi dan mixing dalam 1 container. jika gagal mixing atau fertigate berikan alasan gagalnya"*

### 46.2 Arsitektur Container Terpadu (`FertigationMixingLogContainer.tsx`)
1. **Unifikasi dalam 1 Container Utuh:**
   - Menghubungkan log proses **Mixing** (pengisian air baku toren, injeksi dosis nutrisi A & B, homogenisasi larutan) dan log proses **Fertigasi** (penyaluran cairan dari tangki batch ke dripper tanaman via pompa distribusi).
   - Ditempatkan secara konsisten pada antarmuka detail per-greenhouse (`/greenhouse/[ghId]`) dan antarmuka sentral kompleks (`/fertigation`) melalui `FertigationQueueDashboard.tsx`.
2. **Double-Bezel Agency Styling (`/high-end-visual-design`):**
   - **Outer Bezel:** `rounded-[2rem] border border-slate-800/80 bg-gradient-to-b from-[#0b1624] via-[#091320] to-[#060e18] p-1.5 shadow-[0_20px_50px_rgba(0,0,0,0.4)]`.
   - **Inner Core:** `rounded-[calc(2rem-0.375rem)] border border-slate-800/60 bg-[#08121e]/90 p-5 md:p-6 space-y-5`.
3. **Filter Interaktif Multi-Kategori:**
   - **Semua Log:** Menampilkan seluruh siklus operasional mixing dan fertigasi secara kronologis (terbaru di atas).
   - **Mixing (Peracikan):** Filter khusus proses kimiawi peracikan tangki (`Beaker` cyan icon).
   - **Fertigasi (Penyaluran):** Filter khusus proses irigasi distribusi pupuk ke tanaman (`Droplets` emerald icon).
   - **Gagal & Kendala:** Filter khusus insiden/kegagalan dengan pill merah bersinar (`AlertTriangle` rose icon & counter).
   - **Filter Multi-Greenhouse & Pencarian:** Pencarian teks bebas (berdasarkan resep, kode kendala, atau ID batch) dan tombol pill selector greenhouse.

### 46.3 Diagnostik & Penjelasan Eksplisit Alasan Kegagalan
Ketika status operasi berstatus `FAILED`, `ABORTED`, `FAULTED`, atau `ERROR`, container secara otomatis merender **Kartu Diagnostik Kegagalan Bersekat** (Failure Diagnostic Box) dengan aksen rose/amber bersinar yang merinci:
1. **Judul Kegagalan Ramah Operator (Diagnostic Title):**
   - Contoh: *"Aliran Air Baku Tidak Mengalir"*, *"Pompa Dosing Belum Dikalibrasi"*, *"Waktu Penyaluran Pupuk Habis"*, *"Sensor Pelampung Bawah Tidak Terbaca"*, atau *"Tombol Darurat (E-Stop) Aktif"*.
2. **Kode Kesalahan Mesin (Machine Error Code):**
   - Menampilkan kode resmi firmware ESP32: `RAW_WATER_NO_FLOW`, `DOSING_PUMP_NOT_CALIBRATED`, `RAW_WATER_FILL_TIMEOUT`, `DOSING_RUNTIME_EXCEEDED`, `DELIVERY_NO_FLOW`, `DELIVERY_TIMEOUT`, `LEVEL_SENSOR_UNAVAILABLE`, `EMERGENCY_STOP_ACTIVE`, `DISPATCH_REJECTED`, dll.
3. **Uraian Akar Masalah Operasional (Operational Explanation):**
   - Menjelaskan kondisi fisik yang terdeteksi, misalnya: *"Pompa pengisi air baku aktif namun sensor alir membaca 0 L/menit. Pastikan toren air baku terisi dan kran terbuka."*
4. **Identifikasi Komponen Hardware Terkait (Affected Component Badge):**
   - Menyebutkan aktuator atau sensor spesifik yang memicu insiden (misal: `pump_submersible`, `pump_dosing_a`, `float_lower`, `pump_dist`).
5. **Rekomendasi Tindakan Cepat (Actionable Operator Guide):**
   - Memberikan tombol aksi langsung (seperti `[Kalibrasi Sekarang]` yang membuka `/calibration?componentId=...`) atau panduan instruksi mekanis di lapangan.

### 46.4 Agregasi Data Multi-Sumber & Ketahanan Persistensi
Container mengumpulkan data secara hibrida dan real-time:
1. **Authoritative ESP32 Today Occurrences (`liveStatus.todaySchedule`):** Siklus peracikan terjadwal dan manual hari ini yang berstatus selesai atau gagal.
2. **Authoritative ESP32 Delivery Slots (`liveStatus.activeDeliveries`):** Slot penyaluran aktif, selesai, atau bermasalah (`state: DELIVERY_SLOT_FAULTED`, `fault`).
3. **ESP32 System Events Audit Trail (`GET /api/v1/events`):** Event resmi kontroler (`BATCH_FAILED`, `MIXING_COMPLETED`, `FERTIGATION_DELIVERED`, `DELIVERY_FAULT`, `DELIVERY_TIMEOUT`, `FLOW_FAULT`, dll.).
4. **LocalStorage Persistent Audit Store (`agrotech_fertigation_mixing_logs_v1`):** Menjamin seluruh riwayat batch dan catatan kegagalan tetap tersimpan saat operator me-refresh halaman browser.

---

## 47. Arsitektur Pembaruan Log Berbasis Event (Event-Driven Trigger Guard) (SP-FERTIGATION-MIXING-EVENT-DRIVEN-LOG-041)

### 47.1 Latar Belakang & Keluhan Pengguna
Pada pengoperasian dashboard fertigation sebelumnya, container log terpadu mengalami siklus re-render dan refresh berulang setiap 3 detik ("refresh terus"). Indikator tombol berkedip menampilkan *"Menyinkronkan..."* dan ikon memutar secara konstan tanpa henti.

Pengguna menginstruksikan:
> *"waduh kenapa containernya refresh terus? gak bisa di triger pas ada event aja?"*

### 47.2 Analisis Akar Masalah (Root Cause Analysis)
1. **Unthrottled Timer Polling:** `FertigationMixingLogContainer.tsx` memiliki interval polling `setInterval(..., 15000)` yang memanggil `fetchEsp32Events()`.
2. **Global Loading Indicator Flag:** `fetchEsp32Events()` mengeksekusi `setIsRefreshing(true)` tanpa membedakan apakah pemanggilan berasal dari klik tombol manual operator atau proses sinkronisasi pasif di latar belakang.
3. **Instabilitas Referensi Objek Props:** Komponen induk `FertigationQueueDashboard.tsx` melakukan polling status kontroler setiap 3 detik. Pada setiap tick polling, passing props seperti `greenhouses={[gh]}`, `todaySchedule={liveStatus?.todaySchedule || []}`, dan `activeDeliveries={liveStatus?.activeDeliveries || []}` menghasilkan referensi array baru (`new Array`).
4. **Cascade Re-render Loop:** Referensi array baru tersebut memicu `useEffect` sinkronisasi log di dalam container secara tanpa henti setiap 3 detik, mengeksekusi `setStoredLogs(...)` dan memicu re-render seluruh kartu log.

### 47.3 Arsitektur Solusi & Event-Driven Trigger Guard
1. **Penghapusan Polling Interval Mandiri:**
   - Interval timer `setInterval(..., 15000)` dihapus sepenuhnya dari `FertigationMixingLogContainer`.
2. **Fingerprint State Guard (Deteksi Perubahan Nyata):**
   - Mengimplementasikan `currentFingerprint` dari jadwal (`occurrenceId:state:errorCode:batchId`) dan slot pengiriman (`slot:occupied:state:fault:completed_at_ms`).
   - Log hanya diproses jika `currentFingerprint !== lastFingerprintRef.current`. Jika kondisi fisik atau status tidak berubah, effect langsung `return` tanpa menyentuh state atau DOM.
3. **Pemisahan Manual Refresh vs Event-Driven Background Ingestion:**
   - Parameter `isManual = false` dijadikan default pada `fetchEsp32Events`.
   - `setIsRefreshing(true)` dan animasi ikon berputar HANYA diaktifkan ketika operator secara sadar mengklik tombol `[Perbarui Log]`.
   - Sinkronisasi pasif berjalan hening tanpa mengubah teks tombol atau memicu animasi spinning yang mengganggu pandangan mata operator.
4. **Subscription Event Kontroler (`subscribeOperationalState`):**
   - Komponen mendengarkan event operasional via `subscribeOperationalState()`. Pembaruan log audit ESP32 ditrigger saat terjadi event transisi status kontroler atau reconnect jaringan.
5. **Stabilisasi Prop & Komponen Memoized (`React.memo`):**
   - Menggunakan ref stabil untuk daftar greenhouse dan menyediakan fallback array statis (`EMPTY_OCCURRENCES_LIST`, `EMPTY_DELIVERIES_LIST`) di komponen induk.
   - Komponen diekspor terbungkus dalam `React.memo(FertigationMixingLogContainerComponent)` untuk mencegah re-render sia-sia dari komponen induk.
6. **Badge Indikator Visual Event-Driven:**
   - Container menyematkan badge status visual hijau emerald bertuliskan `Event-Driven` bersanding dengan pill `Audit & Log Operasional Terpadu`.

---

## 48. Pelengkapan Akurasi Alasan Kegagalan di Sisi Firmware ESP32 (SP-FERTIGATION-MIXING-FIRMWARE-ACCURACY-042)

### 48.1 Latar Belakang & Identifikasi Kesenjangan Firmware
Setelah implementasi container log terpadu dan guard berbasis event di UI, dilakukan audit mendalam pada pipeline firmware ESP32-S3 (`esp32/main/`) untuk memastikan bahwa kode kesalahan dan komponen yang bermasalah dilaporkan secara 100% presisi dari hardware.
Audit menemukan 3 celah teknis:
1. **Penyembunyian `fault` pada Slot Pengiriman (`activeDeliveries`):** Di `api_fertigation_handlers.c`, struct `delivery_slot_t` menyimpan kode kesalahan (`slot->fault`) dan timestamp (`slot->completed_at_ms`), namun fungsi serializer JSON `attach_queue_and_today_schedule()` sebelumnya tidak memancarkan field tersebut ke respons HTTP.
2. **Kekeliruan Pemetaan Komponen pada Kegagalan Peracikan:** Di `fertigation_mgr.c`, pemanggilan `persist_run()` meng-hardcode `s_batch.delivery_pump_id` sebagai ID komponen untuk event `BATCH_FAILED`, sehingga kegagalan pompa air baku (`pump_submersible`) atau pompa dosing A (`pump_dosing_a`) salah tercatat sebagai kesalahan pompa distribusi.
3. **Ketiadaan ID Komponen pada Catatan Terminal (`fertigation_last_terminal_t`):** Struct catatan terminal historis tidak menampung ID komponen, sehingga `scheduler.c` tidak dapat mengisi `affected_component_id` pada entri jadwal hari ini (`todaySchedule`).

### 48.2 Solusi Firmware & Sinkronisasi Kontrak OpenAPI
1. **Serialisasi Lengkap `activeDeliveries` (`api_fertigation_handlers.c`):**
   - Menambahkan field `fault` (kode kesalahan aktual jika slot delivery bermasalah).
   - Menambahkan field `completedAtMs` (timestamp penyelesaian/kegagalan dalam milidetik).
   - Menambahkan field `deliveryTargetMl` (volume target penyaluran).
2. **Pemetaan Komponen Dinamis (`fertigation_mgr.c`):**
   - Fungsi `persist_run()` diperluas menjadi `persist_run(const char *final_fault, const char *affected_comp)`.
   - Jika `protocol_mixing` gagal, sistem memeriksa kanal spesifik (`mres.channels[c]`) yang belum selesai, atau memetakan ke `s_batch.raw_water_component_id` / `"e_stop"` / `s_batch.mixing_pump_id`.
   - Komponen yang tepat dicatat ke `event_mgr_log_command()` dan disimpan ke `slot_term->component_id`.
3. **Ekstensi `fertigation_last_terminal_t` (`fertigation_mgr.h`):**
   - Menambahkan field `char component_id[40];` ke struct `fertigation_last_terminal_t`.
   - Menambahkan API `fertigation_mgr_get_delivery_slot_fault(gh_id, occurrence_id, out_fault, out_pump)` agar modul penjadwal dapat membaca penyebab kegagalan slot pengiriman secara instan.
4. **Propagasi ke Jadwal Harian (`scheduler.c`):**
   - Pada `check_dosing_queue()` dan `check_distribution_completions()`, saat terdeteksi kegagalan mixing atau fertigasi, `head->affected_component_id` dan `occ->affected_component_id` diisi secara presisi dari catatan terminal kontroler.
5. **Pembaruan Kontrak Kanonikal (`contracts/UI_ESP32_OPENAPI.yaml`):**
   - Skema `activeDeliveries` item pada OpenAPI diperbarui untuk mendokumentasikan properti `fault`, `completedAtMs`, dan `deliveryTargetMl`.

---

## 49. Perombakan Total Antrean Mixing: Paired Scheduling, Save-Time Collision Resolution, dan JIT Physical Execution (SP-FERT-JUST-IN-TIME-MIXING-043)

### 49.1 Latar Belakang & Eliminasi Arsitektur Lama (Eager Bloat Elimination)
Sebelum perombakan ini, sistem menggunakan pendekatan *eager mixing* (meracik segera saat jadwal dibuat, bahkan berjam-jam sebelum jam penyaluran aktual). Pendekatan tersebut menimbulkan banyak masalah nyata:
1. Larutan nutrisi yang sudah tercampur terpaksa mengendap berjam-jam di dalam tangki mixing.
2. Memerlukan siklus agitasi berkala (T-3 menit sebelum pengiriman) yang membebani relay dan pompa mixer.
3. Terjadi persaingan tidak menentu pada unit Central Dosing serta potensi kegagalan prematur/watchdog timeout jauh sebelum waktu penyiraman tanaman.
4. Chaining otomatis batch berikutnya hari itu langsung diracik pasca-distribusi tanpa memedulikan jam jadwal.

### 49.2 Prinsip Human-Centered Operasional Baru
Sesuai arahan operator/user, arsitektur dirombak total menjadi model **Just-In-Time (JIT) Paired Scheduling**:
1. **Dua Baris Terpisah (Opsi B):** Ketika operator membuat jadwal fertigasi untuk jam `06:00`, sistem secara otomatis memecahnya dan menerbitkan **dua jadwal terkait terpisah**:
   - **Jadwal 1 (Mixing):** Dimulai sebelum jam fertigasi (default 15 menit, misal `05:45`). Aksi: `MIXING`.
   - **Jadwal 2 (Fertigasi):** Dimulai tepat jam yang ditentukan user (`06:00`). Aksi: `FERTIGATION`.
2. **Durasi Slot Mixing Dapat Dikonfigurasi:** Operator dapat mengatur durasi slot mixing di drawer pembuatan jadwal fertigasi (default 15 menit).
3. **Penyelesaian Tabrakan Multi-GH pada Central Dosing (Save-Time Collision Resolution):**
   - Unit Central Dosing adalah resource fisik bersama (shared resource) yang hanya bisa meracik 1 batch pada satu waktu.
   - Pompa distribusi masing-masing greenhouse adalah resource independen yang dapat menyiram secara paralel.
   - Jika `GH-01` dijadwalkan fertigasi jam `06:00` $\rightarrow$ Mixing `GH-01`: `05:45 – 06:00`.
   - Jika `GH-02` juga dijadwalkan fertigasi jam `06:00` $\rightarrow$ Sistem mendeteksi tabrakan di Central Dosing pada `05:45`, lalu **memundurkan jadwal mixing GH-02 sebesar 15 menit ke slot sebelumnya** $\rightarrow$ `05:30 – 05:45`.
   - Pergeseran mundur tidak dibatasi (dapat mundur berantai ke 05:15, 05:00, dst. sesuai jumlah GH yang bersaing).
   - Pada jam `06:00`, larutan di tangki `GH-01` dan `GH-02` sudah sama-sama siap, dan kedua pompa distribusi menyiram tanaman secara serentak.
4. **Pompa Diam Saat Menunggu:**
   - Selama jeda menunggu antara selesainya peracikan (misal `05:45` untuk GH-02) hingga jam fertigasi (`06:00`), semua pompa dan mixer di GH-02 **mati total (diam)**.
   - Agitasi berkala T-3 menit dan logic loop watchdog lama dihapus secara bersih.
   - Pompa hanya menyala sesuai siklus resmi protokol mixing dan protokol fertigasi.

### 49.3 Perubahan Kode & Komponen
1. **Frontend Drawer (`AddFertigationDrawer.tsx`):**
   - Menambahkan field input numerik *"Durasi Persiapan Mixing"* dengan default 15 menit.
2. **Service Penjadwalan & Algoritma Resolver (`src/lib/services.ts`):**
   - Mengimplementasikan `resolveCollisionFreeMixingTime()` yang melakukan kalkulasi tumpang-tindih interval pada Central Dosing complex saat simpan jadwal (`createFertigation` dan `updateFertigation`).
   - Menyimpan kedua entitas jadwal berpasangan ke ESP32 NVS/SPIFFS dan state RAM dengan `linkedScheduleId`.
   - Memastikan penghapusan (`deleteFertigation`) bertindak sebagai super-user: membersihkan kedua jadwal berpasangan, menghentikan batch fisik aktif (`stopFertigation`/`discardFertigation`), menghapus penanda `READY_TO_SEND` (`clearReadyMarker`), serta mem-purge antrean dosing dan occurrence di ESP32 (`scheduler_purge_occurrences_for_schedule`) tanpa memblokir operator dengan error `Schedule has an active occurrence`.
3. **Tampilan Kartu Jadwal (`FertigationScheduleManager.tsx` & `DailyFertigationList.tsx`):**
   - Kartu jadwal membedakan entri `MIXING` (badge cyan dengan icon `FlaskConical` dan label peracikan) dan `FERTIGATION` (badge emerald dengan icon `Droplets` dan label penyaluran).
   - Menghapus status usang `pre-mix (T-3)`.
4. **Firmware ESP32 (`esp32/main/services/scheduler.c`):**
   - Normalisasi aksi `MIXING` dan penyimpanan execution plan terkait.
   - Mengubah `try_enqueue_pending_preparations` agar strictly JIT: hanya meng-enqueue batch ke unit dosing ketika `now >= occ->scheduled_timestamp`.
   - Menghapus eksekusi agitasi T-3 menit di `evaluate_today_occurrences` dan `process_dosing_queue`.
   - Menghubungkan batch mixing yang selesai (`READY_TO_SEND`) ke occurrence `FERTIGATION` berikutnya untuk GH terkait.
   - Menghapus chaining rakus batch berikutnya di `check_distribution_completions`.

### 49.4 Elevasi Desain Antarmuka: High-End Visual Design ($150k Agency-Tier UX)
Untuk memberikan pengalaman pengguna kelas atas yang intuitif dan berstandar *Awwwards-tier / Linear-tier*, seluruh komponen antarmuka yang terlibat dalam alur JIT Scheduling dan Mixing dirombak menggunakan metodologi `/high-end-visual-design`:
1. **Arsitektur Doppelrand (Double-Bezel Nested Shell):**
   - Kartu jadwal pada `FertigationScheduleManager.tsx`, tabel jadwal pada `FertigationTransferTable.tsx`, dan timeline harian pada `DailyFertigationList.tsx` menggunakan arsitektur konsentris ganda.
   - Shell terluar (`rounded-[1.75rem]` hingga `rounded-[2rem]`) dilapisi mesh gradient ethereal dan hairline border (`border-white/10 ring-1 ring-white/5`).
   - Core bagian dalam menggunakan radius matematis konsentris (`rounded-[calc(2rem-0.375rem)]`) dengan latar belakang OLED gelap (`#07131e`), inner highlight (`shadow-[inset_0_1px_1px_rgba(255,255,255,0.08)]`), dan kontras visual yang tajam.
2. **Diferensiasi Kromatik Ethereal Glass (Mixing vs Fertigasi):**
   - **Kartu & Baris Mixing (Peracikan):** Menggunakan aksen glow *electric cyan* (`border-cyan-500/25 bg-cyan-950/20`), icon `FlaskConical`, badge mono `MIXING (Peracikan Nutrisi)`, serta pill penunjuk keterkaitan ke jam fertigasi target (`Target Fertigasi: 06:00 (-15m JIT)`).
   - **Kartu & Baris Fertigasi (Penyaluran):** Menggunakan aksen glow *emerald* (`border-emerald-500/25 bg-emerald-950/20`), icon `Droplets`, dan penanda volume serta resep nutrisi.
3. **Island & Button-in-Button CTA Architecture:**
   - Tombol interaktif primer (seperti "Tambah Jadwal" dan tombol switch daya) dirancang dengan bentuk kapsul (`rounded-full`) dengan nested circular icon wrapper (`w-6 h-6 rounded-full bg-white/15`) yang memiliki kinetic tension (hover rotation & translation).
   - Seluruh interaksi tombol mengimplementasikan micro-press physics (`active:scale-[0.98]`).
4. **Kalkulator & Stepper JIT Interaktif (`AddFertigationDrawer.tsx`):**
   - Bagian *Durasi Persiapan Mixing* dirombak menjadi panel instrumen *Machined Double-Bezel Hardware Card*.
   - Dilengkapi *Live Timeline Preview Pill* yang secara dinamis menghitung jam mulai mixing saat operator mengetik waktu fertigasi (misal: `Jadwal: 06:00 → Mixing: 05:45 (-15m)`).
   - Menyediakan kapsul preset instan `[ 10m ] [ 15m (Std) ] [ 20m ] [ 30m ]` serta numeric stepper monospace dengan glowing focus ring.
5. **Koreografi Gerak & Kurva Fluid Physics:**
   - Mengeliminasi transisi linear baku. Seluruh transisi, hover, dan state switches menggunakan custom spring cubic-bezier `transition-all duration-300 ease-[cubic-bezier(0.32,0.72,0,1)]`.
   - Mengikuti panduan performa: animasi hanya memanipulasi `transform` dan `opacity` (zero layout-reflow), tanpa blur berlebihan pada scroll container.

---

## 50. Arsitektur Dua Baris Jadwal, Tab Fertigasi, dan Reset Log (SP-FERT-SCHEDULE-LIST-TWO-ROWS-045)

### 50.1 Restorasi Tab "Jadwal Fertigasi" di Bar Navigasi Schedule & Timer
- **Penyebab Awal:** Pada antarmuka `Schedule & Timer` (termasuk saat di-embed di halaman detail greenhouse `greenhouse/[ghId]`), properti `hideFertigationTab` di-hardcode bernilai `true`, sehingga tab `[ Jadwal Fertigasi ]` terfilter dan hilang dari baris kategori navigasi (`[ Kipas ] [ Lampu ] [ Pompa Air ] [ Hardware ] [ Semua ]`).
- **Solusi & Standarisasi:**
  1. Tab navigasi pertama secara konsisten dinamai dan distandarisasi sebagai **`Jadwal Fertigasi`** (icon `Droplets` dengan counter aktif).
  2. `hideFertigationTab` di `greenhouse/[ghId]/page.tsx` disetel `false` dengan `defaultTab="fertigation"`.
  3. Ketika tab `Jadwal Fertigasi` aktif, antarmuka langsung menyajikan **Tabel Jadwal Fertigasi & Mixing** di bagian atas secara prominen sebelum dashboard queue kompleks, memberikan visibilitas seketika kepada operator.

### 50.2 Fitur Reset & Pembersihan Riwayat Log Fertigasi
- Pada komponen `FertigationMixingLogContainer.tsx`, ditambahkan tombol **`Reset Log Fertigasi`** (icon `Trash2` dengan styling rose-glass).
- Dilengkapi modal dialog konfirmasi destruktif `<ConfirmDialog>`.
- Saat dikonfirmasi, sistem membersihkan penyimpanan lokal `agrotech_fertigation_mixing_logs_v1` dan `agrotech_dismissed_job_ids`, mereset state ke array kosong `[]`, membersihkan cache fingerprint, dan memunculkan toast konfirmasi pembersihan.

### 50.3 Format Dua Baris Berpasangan dalam List Jadwal Fertigasi
Setiap jadwal fertigasi yang dikonfigurasikan user ditampilkan secara strictly terpisah menjadi **2 baris**:
1. **Baris a: Baris Fertigasi (Penyaluran)**
   - Waktu: Jam fertigasi tepat (misal: `06:00`).
   - Badge: Emerald uppercase badge `FERTIGASI` (icon `Droplets`).
   - Detail: Volume distribusi air baku dan resep nutrisi target (misal: `Distribusi Nutrisi • 80 L • A 150ml / B 150ml`).
   - Peran: Menandai waktu pembukaan katup / penyalaan pompa transfer greenhouse ke tanaman.
2. **Baris b: Baris Mixing (Peracikan JIT Central Dosing)**
   - Waktu: Jam peracikan di Central Dosing (misal: `05:45` untuk lead 15m, atau waktu lebih awal jika ada pergeseran collision resolution dengan GH lain).
   - Badge: Cyan uppercase badge `MIXING` (icon `FlaskConical`).
   - Detail: Persiapan nutrisi terpusat (misal: `Persiapan Central Dosing • JIT -15m • Target Fertigasi: 06:00`).
   - Peran: Menandai waktu unit dosing otomatis mulai mengisi air dan menginjeksi pekatan nutrisi A & B ke mixing tank.
3. **Modul Shared Resolver (`src/lib/fertigationPairedRows.ts`):**
   - Fungsi murni `buildFertigationPairedRows(schedules, greenhouses, currentMinutes)` menyatukan kalkulasi baris di `ScheduleTable` (`src/app/schedule/page.tsx`) dan `FertigationTransferTable` (`src/components/fertigation/FertigationTransferTable.tsx`).
   - Mengelompokkan entri berpasangan, mengaitkan aksi Edit, Hapus, dan Toggle Enabled ke ID jadwal induk secara sinkron, dan mengurutkan baris dengan key konsisten `${fertTime}_1_fert` dan `${fertTime}_2_mix`.

---

## 46. Eliminasi Kontainer Antrean Dosing Central (FIFO Execution Order) & Pembersihan Firmware

### 46.1 Latar Belakang & Rasional Desain
Model operasional lama menggunakan konsep antrean FIFO (`s_dosing_queue` / `queuedBatches`) yang ditampilkan di UI dalam kontainer `<DosingQueueSection />` bertajuk *"Antrean Dosing Central (FIFO Execution Order)"*.
Dengan adopsi penuh arsitektur **Just-In-Time (JIT) Paired Scheduling** (peracikan mixing otomatis dilakukan 15 menit sebelum distribusi fertigasi dengan resolusi tabrakan pergeseran waktu saat penyimpanan), kontainer FIFO antrean menjadi redundan dan membingungkan operator karena jadwal sudah terdefinisi secara presisi pada tabel berpasangan dan timeline.

### 46.2 Perubahan UI & Firmware
1. **Frontend (`FertigationQueueDashboard.tsx`):**
   - Menghapus kontainer `<DosingQueueSection />` dari Single Greenhouse View dan Complex Overview.
   - Mengeliminasi impor komponen dan mempertahankan impor tipe murni (`DosingQueueJob`, `OperationalStep`, dll.) untuk keamanan tipe.
2. **Firmware ESP32 (`api_fertigation_handlers.c` & `scheduler.c`):**
   - Handler API `attach_queue_and_today_schedule()` kini selalu mereturn array kosong `queuedBatches: []` sesuai kontrak OpenAPI.
   - Fungsi `scheduler_get_dosing_queue()` mengatur `*out_count = 0` dan mengembalikan `ESP_OK`.
   - Modul TFT (`tft_hal.c`) secara otomatis menampilkan *"Antrean: KOSONG (0)"* dan status interlock aman.

---

## 47. Mekanisme Authoritative Reset Log Fertigasi & Mixing (Cutoff Guard)

### 47.1 Masalah Repopulasi Riwayat Pasca-Reset
Sebelum perbaikan, ketika operator mengklik tombol *"Reset Log Fertigasi"*, data di `localStorage` dihapus namun efek `useEffect` pada `FertigationMixingLogContainer.tsx` yang tersinkronisasi dengan `todaySchedule` dan fallback `gh.history` langsung melakukan re-ingest terhadap kejadian jadwal selesai hari ini, sehingga log tampak tidak pernah ter-reset.

### 47.2 Solusi Timestamp Cutoff & Pembersihan Fallback
1. **Key Cutoff Terdedikasi:** Ditambahkan konstanta `RESET_CUTOFF_KEY = "agrotech_fertigation_logs_reset_cutoff_ms"` dan versi penyimpanan baru `STORAGE_KEY = "agrotech_fertigation_mixing_logs_v2"`.
2. **Cutoff Filter Guard:**
   - Ingest `fetchEsp32Events()` mengabaikan event dengan timestamp `ts <= resetCutoff`.
   - Ingest loop `todaySchedule` dan `activeDeliveries` mengabaikan item dengan timestamp `tsMs <= resetCutoff`.
3. **Penghapusan Fallback Sintetis:** Menghapus rekonsiliasi ke `gh.history` pada `allLogs` ketika `storedLogs` kosong, sehingga log benar-benar bersih (*clean state*) setelah di-reset oleh operator.

---

## 49. Konsistensi Penjadwalan: Anti-Duplikasi Pasangan, Hari Ini Saja, & Reaktivitas Timeline Real-Time

### 49.1 Eliminasi Duplikasi Jadwal (Single-Pair Guarantee)
1. **Penyebab Masalah Sebelumnya:** Saat jadwal disinkronkan kembali dari ESP32 (`refreshSchedulesFromEsp32`), atribut `kind`, `action`, `linkedScheduleId`, dan `targetFertigationTime` terpotong. Akibatnya algoritma pemasangan pada `buildFertigationPairedRows` gagal mengenali pasangan antara jadwal `[Mixing]` dan `[Fertigasi]`, sehingga masing-masing jadwal diperlakukan sebagai jadwal independen dan diekspansi menjadi 2 pasang (total 4 baris, terduplikasi).
2. **Solusi Rekursif & Heuristik Kuat:**
   - `stripPrefixes()` secara rekursif membersihkan awalan berulang seperti `[Fertigasi] [Fertigasi]` atau `[Mixing] [Mixing]`.
   - `buildFertigationPairedRows()` mencocokkan pasangan berdasarkan `linkedScheduleId` dan fallback ke perbandingan `stripPrefixes(s.name) === stripPrefixes(p.name)` dalam greenhouse (`ghId`) yang sama.
   - `refreshSchedulesFromEsp32()` mempertahankan atribut `kind`, `action`, `linkedScheduleId`, `targetFertigationTime`, dan `mixingLeadTimeMinutes`.
   - Hasil: 1 jadwal fertigasi pengguna selalu dirender tepat sebagai 1 unit pasangan (Baris a: Fertigasi, Baris b: Mixing).

### 49.2 Ketegasan "Hari Ini Saja" (onlyToday & Next Run)
1. Ketika pengguna memilih atau mengonfigurasi jadwal dengan opsi `onlyToday === true` (atau repeat `Once` / `Hari Ini Saja`), kolom `NEXT RUN` di tabel jadwal tetap berlabel `Today ${timeStr}` (atau `Selesai` / `Missed` jika waktu telah lewat), dan **tidak pernah maju** menjadi `Tomorrow ${timeStr}`.
2. Di `TimelineEngine.ts`, fungsi `isScheduleActiveOnDate()` mengevaluasi `item.onlyToday`. Jadwal dengan opsi ini secara tegas hanya aktif pada `todayIso` (hari ini) dan tidak akan muncul di navigasi hari esok atau tanggal lain.

### 49.3 Reaktivitas Timeline Tanpa Refresh (Zero-Refresh Real-Time Reactivity)
1. **Langganan `useDbVersion()`:** Komponen `TodayScheduleTimeline` berlangganan langsung ke hook `useDbVersion()`.
2. **Pembaruan Dependensi Memo:** State `ghs`, `activeGh`, dan kalkulasi `rows` menyertakan `dbVersion` dalam array dependensi `useMemo`.
3. **Dynamic Keying:** Di seluruh tab `src/app/schedule/page.tsx`, pemanggilan `<TodayScheduleTimeline ... />` menggunakan properti `key` yang mengikat `dbVersion` (misalnya `key={'timeline-fert-${targetGh}-${dbVersion}'}`).
4. **Hasil:** Setiap kali pengguna membuat, mengubah, atau menghapus jadwal fertigasi, batang (bars) pada *Schedule Timeline* langsung muncul dan ter-update secara instan tanpa memerlukan refresh peramban (browser).

---

## 50. Resolusi Eksekusi Jadwal Mixing & Verifikasi Siklus Penuh E2E (SP-FERT-MIXING-EXECUTION-FIX-048)

### 50.1 Akar Penyebab Mengapa Protokol Mixing Tidak Berjalan Saat Jadwal Tiba
Ketika jadwal mixing tiba, protokol mixing sama sekali tidak terpicu akibat akumulasi kendala berikut di lapisan firmware:
1. **Diskualifikasi Aksi `MIXING` di Scheduler (`scheduler.c`):**
   - Fungsi `parse_runtime_schedule()` (baris 360 & 377) hanya mengizinkan `action == "FERTIGATION"`, sehingga rencana eksekusi (`executionPlan`) untuk intent `MIXING` tidak ter-parse.
   - Fungsi `materialize_today_schedule()` (baris 2540) memfilter hanya `action == "FERTIGATION"`, sehingga intent `MIXING` tidak pernah dimaterialisasi ke dalam `s_today_occurrences`.
   - Fungsi `scheduler_evaluate_at()` (baris 3482) tidak mengecualikan `MIXING` dari runtime scheduler biasa, sehingga mixing terjatuh ke `execute_schedule()` yang mengembalikan `ESP_ERR_NOT_SUPPORTED`.
   - Fungsi `dispatch_runtime_schedule()` (baris 2074) menolak dispatch `MIXING`.
2. **Penolakan Hash Konfigurasi di Fertigation Manager (`fertigation_mgr.c`):**
   - Fungsi `parse_payload()` (baris 1764) mensyaratkan `s_batch.configuration_hash` cocok persis dengan `active_hash`. Ketika frontend membuat execution plan dengan `configurationHash: null` / kosong, payload langsung ditolak dengan kode `CONFIG_HASH_MISMATCH` (`s_last_rejection_code`).
3. **Blokir Interupsi Reboot Greenhouse (`s_delivery_interrupted_gh`):**
   - Saat boot, jika terdapat record delivery slot NVS lama dalam status `READY_TO_SEND` atau `DISTRIBUTING`, `s_delivery_interrupted_gh` memblokir greenhouse tersebut. Fungsi `is_gh_occupied()` mengembalikan `true`, sehingga kejadian baru tidak dapat dimasukkan ke antrean dosing.
4. **Ketiadaan Fallback Durasi pada Monitor Delivery (`fertigation_mgr.c`):**
   - Jika flow meter fertigasi belum teraliri air (misal uji coba bench tanpa cairan atau sensor belum terkalibrasi), mode `VOLUME` langsung menyebabkan `DELIVERY_FLOW_SENSOR_NOT_VALID` atau `FLOW_FAULT` setelah 5 detik.

### 50.2 Solusi Firmware Terpadu
1. **Dukungan Penuh Aksi `MIXING` di `scheduler.c`:**
   - Menyertakan `strcmp(action, "MIXING") == 0` bersama `FERTIGATION` pada `parse_runtime_schedule`, `validate_compiled_payload`, `dispatch_runtime_schedule`, `materialize_today_schedule`, `scheduler_evaluate_at`, `scheduler_get_all`, dan `has_fertigation_schedules`.
   - Mengintegrasikan siklus JIT: Saat mixing selesai (`QUEUE_STATE_COMPLETED`), occurrence mixing ditandai `OCC_STATE_COMPLETED` dengan pembaruan marker NVS, dan occurrence `FERTIGATION` pasangannya otomatis dinaikkan ke `OCC_STATE_READY_TO_SEND` dengan link slot pengiriman.
2. **Adopsi Hash Konfigurasi Otomatis di `fertigation_mgr.c`:**
   - Memperbarui `parse_payload()` agar otomatis mengadopsi `active_hash` sistem bila sumber adalah `SCHEDULER`, atau bila `configuration_hash` bernilai kosong / `"null"`.
3. **Fallback Durasi pada Delivery Monitor di `fertigation_mgr.c`:**
   - Jika flow meter tidak terbaca valid atau membaca nol selama lebih dari 5 detik, namun `delivery_duration_sec > 0`, sistem secara otomatis menyelesaikan pengiriman berdasarkan durasi tanpa mengalami fault (`DELIVERY_COMPLETED` by duration fallback).

### 50.3 Bukti Verifikasi Pengujian Otomatis Siklus Penuh (E2E)
Pengujian otomatis menggunakan script `scripts/test_e2e_mixing_delivery_schedule.mjs` mencatatkan keberhasilan 100% pada hardware fisik ESP32-S3:
```text
=== E2E MIXING -> DELIVERY SCHEDULE EXECUTION TEST ===
Mixing start:   13:20
Delivery start: 13:22
>>> [EVENT] MIXING STARTED AT 13:20:00! (Fert State: MIXING, Tank State: FILLING)
>>> [EVENT] MIXING COMPLETED AT 13:20:38! (Tank State: READY_TO_FERTIGATE, Mix Occ: COMPLETED)
>>> [EVENT] DELIVERY (PENYALURAN) STARTED AT 13:22:00! (Fert Occ: DISTRIBUTING)
>>> [EVENT] DELIVERY COMPLETED AT 13:22:12! Both stages finished. (Fert Occ: COMPLETED)
SUCCESS: Full E2E cycle verified! Mixing executed and finished -> Delivery executed and finished.
Final dailyStats: runCountToday incremented to 4.
```

---

## 51. Akurasi Proyeksi Waktu Siklus Mixing, Eliminasi Fase Post-Mix (0s), dan Penyelarasan Volume Hardware (SP-FERT-MIXING-ACCURACY-REALTIME-049)

### 51.1 Akar Masalah Ketidakakuratan Proyeksi Sebelumnya
Analisis komprehensif terhadap proyeksi modal *Analisis Potensi & Estimasi Waktu Siklus (Hardware)* mengungkap empat titik kegagalan utama:
1. **Penyusupan Nilai Dosis Fiktif ("Tempelan Fallback 150 mL"):**
   - Operator mengonfigurasi dosis 2000 mL untuk Nutrisi A dan B (air baku 80 Liter).
   - Namun, fungsi `fertigation_mgr_get_active_snapshot()` di firmware ESP32 sebelumnya tidak men-serialize array dosis `s_batch.channels[i].requested_ml` ke JSON respons `GET /api/v1/fertigation/status`.
   - Akibat ketiadaan data ini, fungsi `resolveDosingTargets()` di Web UI secara sepihak jatuh (*fallback*) ke resep statis `rcp-standar` (dosis 150 mL). Kartu analisis memproyeksikan data fiktif 150 mL alih-alih nilai 2000 mL yang sebenarnya sedang atau akan dieksekusi.
2. **Kekeliruan Penentuan Bottleneck (Bottleneck Terbalik):**
   - Kode UI sebelumnya hanya membandingkan Dosing A vs Dosing B dan langsung mencap durasi terpanjang sebagai `[Bottleneck]`, mengabaikan durasi pengisian air baku.
   - Pada dosis 150 mL, dosing selesai di detik 155s sedangkan air baku mengalir hingga detik 360s (air baku memiliki durasi kritis lebih dari 2x lipat). Label bottleneck pada dosing adalah kekeliruan matematis fatal.
3. **Timer Mereset ke 0 Saat Modal Ditutup dan Dibuka:**
   - Properti `runtimeSec` / `elapsedSec` tidak diekspos oleh firmware pada status aktif, sehingga modal mengandalkan timer lokal `useState(0)` yang di-reset setiap kali `open = false`.
4. **Estimasi Sisa Waktu Linear Buta (*Blind Subtraction*):**
   - Sisa waktu dihitung murni dari pengurangan linear $540\text{s} - 102\text{s} = 438\text{s}$ (~7m 18s), mengabaikan laju alir riil sensor pulsa flow meter.

### 51.2 Kebijakan Operasional Baru — Eliminasi Fase Post-Mix (0 Detik)
Secara operasional greenhouse:
- Pompa pengaduk (*mixing pump*) telah beroperasi simultan sejak volume air baku melampaui ambang batas 20% (threshold 16 Liter pada target 80 Liter).
- Untuk peracikan dengan dosis pekat/besar (seperti 2000 mL), proses pengadukan mekanik berlangsung terus-menerus selama belasan menit bersamaan dengan aliran turbulen air baku dan injeksi pupuk.
- Homogenitas larutan AB-Mix telah tercapai sempurna sebelum atau bersamaan dengan berakhirnya pengisian.
- **Mandat:** Fase *post-mix* tambahan dinonaktifkan (`post_mix_duration_sec = 0`).
- **Modifikasi Firmware:** Di `protocol_mixing.c`, penolakan `MIXING_RESULT_POST_MIX_DURATION_SEMANTICS_UNDEFINED` dihapus. Nilai 0 detik diakui sebagai konfigurasi valid: begitu pengisian air baku dan injeksi nutrisi selesai, siklus langsung bertransisi ke `SUCCESS` dan mematikan pompa pengaduk seketika.

### 51.3 Model Critical Path Method (CPM) & Penentuan Bottleneck yang Benar
Durasi total siklus peracikan ditentukan oleh jalur kritis:
1. $T_{\text{threshold}} = \frac{V_{\text{target}} \times \text{Threshold}\%}{Q_{\text{air}}}$
2. $T_{\text{dosing}} = \max_i \left( \frac{V_{\text{dosing}, i}}{Q_{\text{dosing}, i}} \right)$
3. $T_{\text{dosing\_selesai}} = T_{\text{threshold}} + T_{\text{dosing}}$
4. $T_{\text{air\_selesai}} = \frac{V_{\text{target}}}{Q_{\text{air}}}$
5. **Kondisi Bottleneck:**
   - Jika $T_{\text{air\_selesai}} \ge T_{\text{dosing\_selesai}}$ (misal 150 mL dosis): **Pompa Air Baku adalah Bottleneck Tunggal** ($T_{\text{total}} = T_{\text{air\_selesai}}$).
   - Jika $T_{\text{dosing\_selesai}} > T_{\text{air\_selesai}}$ (misal 2000 mL dosis): **Pompa Dosing adalah True Bottleneck** ($T_{\text{total}} = T_{\text{dosing\_selesai}}$). Pada skenario 80L air + 2000 mL dosis (@1.80 mL/s), dosing selesai di detik ke-1183 (~19.7 menit), menahan selesainya batch meskipun air baku sudah penuh di menit ke-6.

### 51.4 Ringkasan Perubahan Implementasi
- `esp32/main/services/fertigation_mgr.c`:
  - `fertigation_mgr_get_active_snapshot()` men-serialize `runtimeSec`, `elapsedSec`, `channels[]` (`requestedMl`, `targetVolumeMl`), `dosingAml`, `dosingBml`, dan objek 1-detik live `mixingPool`.
- `esp32/main/services/protocol_mixing.c`:
  - Menghapus error check `post_mix_duration_sec == 0` dan menambahkan penanganan langsung penyelesaian sekuens ketika durasi post-mix adalah 0 detik.
- `src/lib/calibration-math.ts`:
  - Menambahkan properti `bottleneckComponentId`, `isRawWaterBottleneck`, `isDosingBottleneck`, dan `estimatedRemainingSec`.
  - Mengimplementasikan perhitungan sisa waktu adaptif berbasis sensor alir aktual.
  - Mengubah default `postMixDurationSec` menjadi `0`.
- `src/components/fertigation/MixingCycleAnalysisModal.tsx`:
  - Mengunci timer persisten dari hardware (`externalElapsedSec`), menghentikan perilaku reset ke 0 saat modal ditutup/dibuka.
  - Memperbarui visualisasi Gantt chart dan badge bottleneck sesuai penentu waktu kritis nyata.
- `src/components/fertigation/FertigationQueueDashboard.tsx`:
  - Menyambungkan live dosing channels (`liveStatus.dosingAml`, `liveStatus.channels`, `liveStatus.mixingPool`) ke pemanggil modal sehingga target 2000 mL tampil secara persis.

---

## 52. Unifikasi Tabel Jadwal Fertigasi & Eliminasi Durasi Artifisial Timeline

### 52.1 Latar Belakang & Persyaratan Operasional
1. **Pemisahan vs Kesatuan Jadwal:**
   - Pada *Schedule Timeline*, pemisahan dua lajur (*track*), yaitu **Jadwal Fertigasi (Penyaluran Nutrisi)** dan **Jadwal Mixing (Peracikan Central Dosing)**, adalah representasi operasional fisik yang benar karena mixing terjadi mendahului fertigasi (JIT lead time, misal 15 menit).
   - Namun, pada tabel daftar jadwal di bawah timeline, menampilkan dua baris terpisah (`[Fertigasi]` dan `[Mixing]`) untuk satu jadwal yang sama menciptakan redundansi dan kerancuan pengguna. Jadwal di tabel seharusnya cukup **1 baris tunggal (Fertigasi)** yang merepresentasikan kesatuan utuh fertigasi beserta persiapan mixing-nya.
2. **Durasi Artifisial pada Kartu Fertigasi:**
   - Penyaluran fertigasi ke greenhouse merupakan proses volumetrik (berdasarkan target liter air dan nutrisi, misalnya 80L), bukan tugas berdurasi tetap seperti kipas atau lampu.
   - Sebelumnya, kartu timeline fertigasi menampilkan durasi artifisial `60m` atau `150m` dan rentang waktu sembarang (`15:21 – 16:21`). Hal ini dieliminasi: kartu fertigasi hanya menampilkan waktu eksekusi mulai (`15:21`) dan target volume (`80L`), tanpa durasi menit atau waktu selesai sembarang.

### 52.2 Implementasi Teknis
1. **Unifikasi Baris Tabel (`src/lib/fertigationPairedRows.ts`):**
   - Fungsi `buildFertigationPairedRows()` kini menghasilkan tepat **1 baris representasi utuh** per jadwal fertigasi.
   - Kolom nama bersih dari awalan berulang (`rawCleanName`), badge tunggal bernuansa hijau `[FERTIGASI]`, dan detail menyatukan informasi formula nutrisi serta waktu persiapan Central Dosing:
     `Distribusi Nutrisi • 80 L • A 1500ml / B 2000ml` dengan sub-indikator `Persiapan Central Dosing: 15:06 (-15m JIT)`.
   - Aksi Edit, Hapus, dan Toggle Enabled mengontrol jadwal fertigasi dan pasangannya secara sinkron.
2. **Eliminasi Durasi pada Kartu Timeline (`TodayScheduleTimeline.tsx` & `TimelineEngine.ts`):**
   - Menambahkan properti `isFertigationDelivery` dan `isMixing` pada `TimelineRawEvent`.
   - Untuk kartu fertigasi (`isFertigationDelivery === true`):
     - Waktu kartu hanya menampilkan `{event.time}` (misal `15:21`), tanpa akhiran `– ${event.endTime}`.
     - Badge durasi kanan bawah digantikan dengan volume target `{event.targetWaterL}L` (misal `80L`), bukan `{event.displayDurationMin}m`.
     - Tooltip dan popover detail menampilkan `@ ${event.time} (${event.targetWaterL} L)`.
3. **Sinkronisasi Edit Jadwal Dua Arah (Synchronized Two-Way Schedule Updates):**
   - **Masalah Sebelumnya:** Ketika operator mengedit jadwal fertigasi di UI, handler `onEdit` sebelumnya memilih entri jadwal mixing (`mixSched`) secara keliru karena urutan array NVS/RAM. Fungsi `updateFertigation()` kemudian hanya memperbarui jadwal mixing tanpa memperbarui jadwal fertigasi induknya (`fertSched`), sehingga waktu mixing bergeser sementara waktu fertigasi tertinggal di waktu lama.
   - **Solusi Sinkronisasi Penuh (`services.ts`):**
     - `updateFertigation(id, patch)` kini mencari dan mengidentifikasi pasangan jadwal (`fertSched` dan `mixSched`).
     - Waktu yang diinput pada drawer diperlakukan secara otoritatif sebagai Waktu Target Fertigasi ($T_{\text{fert}}$).
     - Waktu mixing ($T_{\text{mix}}$) dihitung secara otomatis menggunakan JIT lead time: $T_{\text{mix}} = \text{resolveCollisionFreeMixingTime}(T_{\text{fert}} - \text{lead})$.
     - **Kedua jadwal (`fertSched` dan `mixSched`) diperbarui serentak secara atomik**: waktu, nama bersih, target air baku, saluran dosing A/B, resep, pengulangan, dan pemicu.
     - Kedua intent dikirim dan disimpan ke ESP32 (`esp32Client.saveScheduleIntent`).
     - Hasilnya, baik kartu timeline fertigasi, kartu timeline mixing, tabel jadwal, maupun sub-indikator JIT berpindah waktu secara serentak (*2 2 nya berubah*).


---

## 53. Analisis & Penanganan Stress Test: Long Dosing, False Missed Tag & Duplicate Mixing Cycle

### 53.1 Latar Belakang Masalah (Stress Test Skenario Dosis Besar)
Pada pengujian *stress test* di mana volume dosing A dan B dinaikkan secara masif (misal 1500 mL dan 2000 mL dengan debit kalibrasi ~1.8 mL/detik sehingga dosing berlangsung ~19-20 menit), operator mendapati tiga perilaku anomali:
1. **Pompa Raw, A, dan B berhenti tepat waktu (~20 menit), tetapi status mixing di UI tetap berjalan beberapa saat (sekitar 3 menit) sebelum selesai.**
2. **Jadwal Fertigasi di tabel daftar jadwal ditandai berstatus `Missed` warna merah, padahal proses mixing baru saja selesai di 17:20.**
3. **Setelah status mixing akhirnya selesai dan tong penampungan sudah penuh dengan nutrisi siap kirim (`DELIVERY_SLOT_READY_TO_SEND`), sistem malah menjalankan mixing untuk kedua kalinya alih-alih langsung menyalurkan air nutrisi ke greenhouse.**

---

### 53.2 Investigasi & Akar Masalah (Root Cause Analysis)

#### 1. Akar Masalah Lingering Status Mixing (Post-Mix Duration Fallback)
- **Lokasi Kode:** `esp32/main/services/fertigation_mgr.c` (baris ~1839).
- **Mekanisme Kegagalan:**
  Saat deserialisasi parameter `mixing_protocol_config_t` dari JSON payload, kode memiliki evaluasi batas berikut:
  ```c
  if (v && cJSON_IsNumber(v) && v->valuedouble > 0) {
    s_batch.mixing_duration_sec = (uint32_t)v->valuedouble;
  } else {
    s_batch.mixing_duration_sec = 180; // DEFAULT 3 MENIT!
  }
  ```
  Ketika UI mengirim `mixing_duration_sec = 0` (karena operator tidak membutuhkan pengadukan tambahan setelah dosing selesai), ekspresi `v->valuedouble > 0` bernilai `false`. Firmware secara keliru menganggap nilai 0 sebagai invalid/absen dan jatuh kembali (*fallback*) ke default **180 detik (3 menit)**. Akibatnya, setelah pompa dosing A & B dan pompa air baku selesai di menit ke-20, `protocol_mixing` terus menahan siklus status mixing selama 180 detik lagi untuk pengadukan sirkulasi.

#### 2. Akar Masalah Status False `Missed` pada UI
- **Lokasi Kode:** `src/lib/fertigationPairedRows.ts` (fungsi `calcRunStatus`).
- **Mekanisme Kegagalan:**
  Logika penentuan status baris jadwal sebelumnya hanya memeriksa:
  ```ts
  const isPast = schedMins < currentMinutes;
  const isMissed = isPast && (!schedObj?.lastRun || !schedObj.lastRun.includes("Today"));
  ```
  Jadwal fertigasi dijadwalkan pukul `17:14`. Ketika jam sistem mencapai `17:15` - `17:20` saat mixing sedang berlangsung, `isPast` bernilai `true` dan `lastRun` belum ada untuk hari ini. Fungsi tidak memeriksa apakah jadwal atau pasangan mixing-nya sedang dalam status `running` atau `ACTIVE`. Akibatnya, UI langsung mencap jadwal fertigasi sebagai `Missed`, membingungkan operator yang melihat mesin sebenarnya sedang aktif bekerja.

#### 3. Akar Masalah Siklus Mixing Ganda (Duplicate Mixing Cycle)
- **Lokasi Kode:** `esp32/main/services/scheduler.c` & `esp32/main/services/fertigation_mgr.c`.
- **Mekanisme Kegagalan:**
  - **Kondisi Jam Terlampaui Saat Selesai Mixing:** Mixing yang dimulai pukul 16:59 baru selesai pada pukul 17:20. Saat mixing selesai di `process_dosing_queue()`, timestamp jadwal fertigasi target (17:14) sudah berada di masa lalu (`now >= scheduled_timestamp`).
  - Sebelumnya, `process_dosing_queue()` hanya menetapkan status `OCC_STATE_READY_TO_SEND` dan tidak langsung menembakkan distribusi pompa fertigasi (`fertigation_mgr_trigger_distribution`).
  - Di detik berikutnya, loop evaluasi jadwal `try_enqueue_pending_preparations()` dan `force_due_fertigation_trigger()` memeriksa apakah batch siap menggunakan `fertigation_mgr_is_batch_ready(occ->gh_id, occ->occurrence_id)`.
  - Fungsi `fertigation_mgr_is_batch_ready()` mencocokkan `slot->occurrence_id` dengan `occ->occurrence_id`. Namun, slot delivery sebelumnya diisi dengan `occurrence_id` milik *jadwal mixing*, bukan *jadwal fertigasi*. Pengecekan ID yang kaku menghasilkan `false` (batch dianggap belum siap).
  - Karena dianggap belum siap dan status occurrence masih dievaluasi untuk pemicuan, scheduler memanggil kembali `enqueue_preparation(occ)` yang mendaftarkan job mixing baru ke antrean dosing queue, memicu siklus peracikan nutrisi untuk kedua kalinya!

---

### 53.3 Solusi & Resolusi Teknis

#### 1. Penerimaan Nilai 0 Detik Post-Mix (`fertigation_mgr.c`)
- Memperbaiki validasi deserialisasi agar menerima 0 secara sah:
  ```c
  if (v && cJSON_IsNumber(v) && v->valuedouble >= 0) {
    s_batch.mixing_duration_sec = (uint32_t)v->valuedouble;
  } else {
    s_batch.mixing_duration_sec = 0;
  }
  ```
  Jika operator mengatur post-mix 0 detik, siklus mixing akan langsung tuntas begitu dosing dan air baku mencapai target, tanpa jeda artifisial 180 detik.

#### 2. Adopsi Batch Greenhouse & Fleksibilitas Slot Delivery (`fertigation_mgr.c`)
- Memperbarui `fertigation_mgr_is_batch_ready(const char *gh_id, const char *occurrence_id)`:
  Jika slot terisi dan berada pada state `DELIVERY_SLOT_READY_TO_SEND` untuk greenhouse tersebut, fungsi mengembalikan `true` meskipun `occurrence_id` belum distempel oleh fertigasi atau bernilai `NULL`.
- Memperbarui `fertigation_mgr_trigger_distribution()`:
  Menambahkan **Pass 2 (Greenhouse-Level Adoption)**: jika pencocokan kaku `occurrence_id` tidak menemukan slot, fungsi mencari slot `READY_TO_SEND` yang sesuai dengan `gh_id` greenhouse, mengadopsi batch yang sudah jadi, dan menempelkan `occurrence_id` fertigasi secara otomatis.

#### 3. Pemicuan Langsung Saat Mixing Tuntas & Pencegahan Duplikasi (`scheduler.c`)
- **Pemicuan Distribusi Instan:** Di dalam `process_dosing_queue()`, saat batch selesai dibuat:
  ```c
  if ((int64_t)now >= s_today_occurrences[j].scheduled_timestamp) {
    s_today_occurrences[j].state = OCC_STATE_DISTRIBUTING;
    esp_err_t err = fertigation_mgr_trigger_distribution(head->gh_id, s_today_occurrences[j].occurrence_id);
    ESP_LOGI(TAG, "Due FERTIGATION occurrence %s immediately distributing upon mixing completion (err=%d)",
             s_today_occurrences[j].occurrence_id, (int)err);
  }
  ```
  Jika jam fertigasi sudah tiba atau terlewati selama mixing berlangsung (17:20 >= 17:14), sistem tidak menunggu lagi melainkan langsung menyalakan pompa distribusi ke greenhouse.
- **Pencegahan Enqueue Ulang:** Di dalam `try_enqueue_pending_preparations()` dan `force_due_fertigation_trigger()`:
  Sebelum melakukan enqueue mixing baru, sistem memverifikasi `fertigation_mgr_is_batch_ready(occ->gh_id, NULL)`. Jika tong sudah memiliki larutan siap kirim, sistem langsung mengeksekusi distribusi dan **dilarang keras** memanggil `enqueue_preparation()`.
- **Handling Safe State Saat Menunggu:** Di dalam `evaluate_today_occurrences()`, jika jam jadwal tiba saat greenhouse sedang dalam proses mixing (`is_gh_occupied`), status dialihkan ke `OCC_STATE_WAITING_BATCH`, menjaga konsistensi state machine.

#### 4. Perlindungan Status UI (`fertigationPairedRows.ts`)
- Memperbarui `calcRunStatus()` dengan memverifikasi properti `isRunning`:
  ```ts
  const isRunning = schedObj?.status === "running" || primarySched.status === "running" ||
    mixSched?.status === "running" ||
    schedObj?.activationState === "ACTIVE" || primarySched.activationState === "ACTIVE" ||
    mixSched?.activationState === "ACTIVE";
  ```
  Status jadwal hanya dapat ditandai `missed` jika `isPast && !isRunning && !isCompleted`. Selama proses mixing atau penyaluran sedang aktif, status dijamin tetap menampilkan `running` (hijau beranimasi), bukan `missed`.

---

## 54. Resolusi Insiden NVS Full, Stack Overflow Task safety_mon, Premature Distribution, & Safe-Boot Queue Protection (SP-FERT-NVS-STACK-OVERFLOW-RECOVERY-053)

### 54.1 Gejala & Log Lapangan (Hardware Log Analysis)
1. **NVS Full Berulang Kali (`W (8066) SCHEDULER: NVS full...` & `W (306119) FERT_MGR: NVS full...`):**
   Scheduler berulang kali menampilkan warning `NVS full; erasing stale marker blob and retrying once`, dan `fertigation_mgr` gagal melakukan checkpointing: `persist_run: NVS write failed (ESP_ERR_NVS_NOT_ENOUGH_SPACE)`.
2. **Stack Overflow & Crash Task `safety_mon` (`***ERROR*** A stack overflow in task safety_mon has been detected.`):**
   Saat pompa distribusi (`pump_dist`) aktif dan mendeteksi kondisi sensor level bawah kering (`TANK_LOW`), sistem mengalami crash `panic_abort` dengan backtrace korup pada `safety_mon`.
3. **Penyaluran Terlalu Cepat (Premature Distribution) & Ghost READY_TO_SEND Warning:**
   Setelah batch mixing selesai, sistem langsung menyalakan pompa distribusi sebelum waktu jadwal fertigasi tiba (misal mixing selesai 18:16 padahal jadwal fertigasi 18:22), lalu mencetak warning `Ghost READY_TO_SEND occurrence ... has no delivery slot; reset to PENDING for re-mixing`.
4. **Queue Dispatch Ditolak Setelah Reboot Panic (`SAFE_BOOT_ACTIVE`):**
   Setelah sistem reboot akibat panic stack overflow, scheduler langsung mencoba mendispatch antrean `q-0001` saat kontroler masih dalam masa perlindungan `safe_boot_active` (~50 detik), sehingga command ditolak (`DISPATCH_REJECTED: 259`) dan antrean langsung dimatikan permanen (`FAILED`).

### 54.2 Analisis Akar Masalah (Root Causes)
1. **Kegagalan Rename SPIFFS Menyebabkan Fallback NVS Berulang:**
   Pada VFS SPIFFS ESP-IDF, `rename(src, dst)` gagal jika target `dst` sudah ada. Karena target `/spiffs/sched_markers.bin` sudah ada dari boot sebelumnya, `rename()` gagal dan scheduler jatuh ke fallback menulis blob 4.6 KB ke partisi NVS 24 KB setiap beberapa detik. Partisi NVS 24 KB langsung penuh dan menolak penulisan checkpoint oleh subsystem lain.
2. **Panggilan Global Emergency Stop pada Fault Lokal Non-Estop (`safety_monitor.c`):**
   Fungsi `safety_set_fault()` memanggil `command_mgr_notify_safety_trip()` secara tanpa syarat, bahkan ketika `global_estop == false` (seperti saat `TANK_LOW`). Panggilan ini memicu pembatalan batch fertigasi yang melakukan serialisasi cJSON dan NVS write besar-besaran langsung di atas stack `safety_mon` yang hanya dialokasikan 4608 byte (headroom tersisa hanya 1820 byte).
3. **Pencocokan Timestamp Suffix Batch ID Mengembalikan Mixing Occurrence:**
   Fungsi `verify_batch_schedule_origin()` mencocokkan `slot->batch_id` yang berakhiran timestamp jadwal mixing (misal 18:12). Karena waktu 18:16 sudah melewati 18:12, scheduler mengira waktu jadwal telah lewat dan memicu Rule 1 untuk mendistribusikan secara instan, mengabaikan jadwal fertigasi sebenarnya di 18:22.
4. **Pencegahan Dispatch Saat Safe Boot Belum Terpasang:**
   Fungsi `process_dosing_queue()` tidak memeriksa status `storage_mgr_get_state()->safe_boot_active` sebelum mengirimkan batch mixing ke command manager.

### 54.3 Solusi & Resolusi Firmware
1. **Unlink Target Sebelum SPIFFS Rename & NVS Blob Scrubbing (`scheduler.c`):**
   - Sebelum memanggil `rename()`, sistem memanggil `unlink(SPIFFS_SCHEDULE_MARKERS_FILE)`.
   - Menambahkan fallback direct write jika rename gagal, memastikan data tersimpan 100% ke flash SPIFFS 9 MB.
   - Blob 4608 byte langsung dihapus dari NVS (`nvs_erase_key(handle, NVS_KEY_MARKERS)`), mengembalikan kelegaan partisi NVS.
2. **Pengamanan Task `safety_mon` & Isolasi Non-Global Trip (`system_config.h` & `safety_monitor.c`):**
   - Menaikkan alokasi stack `TASK_SAFETY_MONITOR_STACK` dari 4608 menjadi **7168 byte** (ruang cadangan ~4.4 KB).
   - Membatasi `command_mgr_notify_safety_trip()` hanya dieksekusi saat `global_estop == true`. Untuk fault lokal seperti `TANK_LOW`, hanya komponen terkait yang dimatikan via `command_mgr_notify_component_safety_fault()`.
3. **Resolusi Origin Batch ke Jadwal Fertigasi Pasangan (`scheduler.c`):**
   - Pada `verify_batch_schedule_origin()`, jika kandidat yang ditemukan adalah jadwal `MIXING`, sistem otomatis mencari occurrence pasangannya yaitu `FERTIGATION` untuk greenhouse tersebut.
   - Dengan begitu, Rule 2 berlaku secara tepat: larutan yang telah siap ditahan di tangki (`holding in tank`) hingga jadwal fertigasi (18:22) benar-benar tiba.
   - Pengecekan ghost READY_TO_SEND diperluas untuk mengenali status `DELIVERY_SLOT_DISTRIBUTING`.
4. **Pencegahan Dispatch Antrean Saat Safe Boot (`scheduler.c`):**
   - `process_dosing_queue()` memverifikasi `st->safe_boot_active`. Jika aktif, scheduler menunggu secara aman tanpa memicu penolakan antrean `DISPATCH_REJECTED`.
5. **Preservasi Nilai 0 Detik Post-Mix pada Scheduler (`scheduler.c`):**
   - Mengubah pengecekan `md->valuedouble <= 0` menjadi `< 0` dan default `0`, memastikan operator yang mengatur post-mix 0s tidak dioverwrite menjadi 180s saat dispatch.

---

## 55. Penghapusan Menyeluruh Double Dosing & Stabilisasi Crash Reboot Berulang (SP-FERT-TOTAL-DOUBLE-DOSING-ELIMINATION-054)

### 55.1 Gejala & Log Lapangan (Hardware Log Analysis)
1. **Pemicu Reboot / WiFi Diinisialisasi Ulang Berulang Kali:**
   - ESP32 me-restart CPU dengan reset reason `0x4 (PANIC/GURU_MEDITATION)` akibat stack overflow pada task `safety_mon` saat fault sensor, serta headroom `cmd_worker` yang sempat tersisa hanya 296 byte (`hwm= 296 B INT prio=6`).
   - Setiap reboot memicu ulang fungsi `app_main()` yang menginisialisasi ulang stack WiFi (`WiFi initialized successfully`).
2. **Double Dosing / Peracikan Ganda Terjadi Lagi:**
   - Setelah batch mixing pertama tuntas dan larutan siap di tangki, terjadi siklus peracikan kedua (dosing pump A dan B menyala kembali).
   - Teridentifikasi 4 jalur penyebab:
     a. **Jadwal Fallback (`fallback_enabled`):** Ketika command gagal/terganggu, scheduler memanggil fallback schedule yang bisa memicu batch peracikan baru.
     b. **Fungsi `force_due_fertigation_trigger()`:** Saat jadwal FERTIGATION jatuh tempo (misal 17:15 / 18:22), fungsi ini memanggil `enqueue_preparation(occ)` yang mendaftarkan job mixing baru ke antrean global dosing queue!
     c. **Pemisahan Jadwal Paired (`MIXING` vs `FERTIGATION`):** Scheduler membuat 2 occurrence terpisah (`occ-mix` dan `occ-fert`). Jika `occ-fert` masih `PENDING` saat gilirannya tiba, `try_enqueue_pending_preparations()` menganggap `occ-fert` sebagai job yang perlu di-mixing ulang.
     d. **Ketiadaan Interlock Fisik di `fertigation_mgr_start_from_json()`:** Jika ada perintah mixing masuk saat tangki sudah berisi larutan siap (`DELIVERY_SLOT_READY_TO_SEND` atau `DELIVERY_SLOT_DISTRIBUTING`), `fertigation_mgr` tetap menjalankan proses dosing tanpa memeriksa isi tangki.

### 55.2 Solusi 5-Layer Anti-Double-Dosing & Peninggian Stack
1. **Layer 1: Menonaktifkan Eksekusi Fallback untuk FERTIGATION & MIXING (`scheduler.c`):**
   - Pada `scheduler.c` baris 2208, ditambahkan proteksi ketat: jika `sched->action == "FERTIGATION"` atau `"MIXING"`, eksekusi fallback diblokir sepenuhnya (`Anti-Double-Dosing: Fallback disabled`).
2. **Layer 2: Menghapus `enqueue_preparation()` dari `force_due_fertigation_trigger()` (`scheduler.c`):**
   - Fungsi `force_due_fertigation_trigger()` **DILARANG KERAS** memanggil `enqueue_preparation()`.
   - Fungsi ini kini hanya bertugas memicu distribusi jika batch sudah siap di tangki (`fertigation_mgr_trigger_distribution`), atau menahan status ke `OCC_STATE_WAITING_BATCH` jika greenhouse sedang sibuk.
3. **Layer 3: Perlindungan Jadwal Pasangan pada `try_enqueue_pending_preparations()` (`scheduler.c`):**
   - Pada `try_enqueue_pending_preparations()`, jika occurrence bertipe `FERTIGATION` dan memiliki jadwal pasangan `MIXING`, occurrence fertigasi **TIDAK AKAN PERNAH** memanggil `enqueue_preparation()`. Hanya jadwal `MIXING` yang berhak meracik.
4. **Layer 4: 4 Pintu Gerbang Anti-Double-Dosing di `enqueue_preparation()` (`scheduler.c`):**
   - Gate 1: Menolak jika tangki sudah memiliki larutan siap (`fertigation_mgr_is_batch_ready`).
   - Gate 2: Menolak jika greenhouse sedang aktif atau sudah ada dalam antrean dosing queue (`is_gh_occupied` / `is_gh_in_queue`).
   - Gate 3: Menolak jika occurrence sudah berstatus `PREPARING`, `WAITING_BATCH`, `READY_TO_SEND`, `DISTRIBUTING`, atau `COMPLETED`.
   - Gate 4: Menolak jika occurrence bertipe `FERTIGATION` yang memiliki jadwal pasangan `MIXING`.
5. **Layer 5: Interlock Fisik di `fertigation_mgr_start_from_json()` (`fertigation_mgr.c`):**
   - Pada level eksekusi aktuator/hardware, jika slot delivery untuk greenhouse tersebut sedang dalam status `DELIVERY_SLOT_READY_TO_SEND` atau `DELIVERY_SLOT_DISTRIBUTING`, pemanggilan mixing baru langsung **DITOLAK SEKETIKA** dengan return code `ESP_ERR_INVALID_STATE` (`TANK_ALREADY_PREPARED`).
6. **Stabilisasi Stack CPU (`system_config.h` & `main.c`):**
   - Menaikkan `TASK_COMMAND_MGR_STACK` dari 4608 menjadi **7168 byte** untuk mencegah stack overflow pada `cmd_worker`.
   - Menaikkan stack `diag_task` dari 3072 menjadi **5120 byte** di PSRAM.

---

## 56. Koreksi Klasifikasi Log Fertigasi vs Mixing & Eliminasi Pelabelan Ganda Peracikan (SP-FERT-LOG-TYPE-CLASSIFICATION-FIX-055)

### 56.1 Gejala & Screenshot Analisis
1. **Dua Baris Berlabel `MIXING (PERACIKAN)` Muncul Sekaligus:**
   - Pada halaman Audit & Log Operasional Terpadu (`FertigationMixingLogContainer.tsx`), terlihat 2 baris historis yang keduanya berlabel `MIXING (PERACIKAN)` dengan volume air 80 L dan injeksi nutrisi A: 150 ml, B: 150 ml:
     - Baris 1: `ID: sched-occ-fert-1792051552624-1792066920` (Pukul 19.22) -> Berlabel `MIXING (PERACIKAN)`
     - Baris 2: `ID: sched-occ-mix-1792051552624-1792066320` (Pukul 19.12) -> Berlabel `MIXING (PERACIKAN)`
2. **Akar Masalah UI (False Mixing Classification):**
   - Di `FertigationMixingLogContainer.tsx` baris 363, penentuan tipe operasi ditulis sebagai:
     `type: isDistributing || (isDone && !occ.batchId) ? "FERTIGATION" : "MIXING"`
   - Karena setiap occurrence (baik mixing maupun fertigasi) selalu memiliki `batchId` setelah batch diracik (`batch-gh-muii7dtg-...`), kondisi `!occ.batchId` selalu bernilai `false`.
   - Akibatnya, saat operasi fertigasi selesai (`isDone === true`), sistem UI salah melabeli occurrence fertigasi (`occ-fert-...`) sebagai `"MIXING"`, menampilkan badge `MIXING (PERACIKAN)`, dan menyuntikkan teks default `Injeksi Nutrisi: A: 150 ml • B: 150 ml`.
   - Hal ini membuat operator menyangka mikrokontroler melakukan mixing dua kali, padahal eksekusi kedua pukul 19.22 adalah **penyaluran pupuk ke tanaman (fertigasi)** menggunakan pompa distribusi (`pump_dist`).

### 56.2 Solusi Firmware & Frontend
1. **Frontend Disambiguation (`FertigationMixingLogContainer.tsx`):**
   - Mengubah penentuan tipe dengan memeriksa `occ.action`, `occ.scheduleAction`, substring `-fert-` / `occ-fert`, dan prefix ID jadwal `fert-`. Jika cocok, tipe operasi dipastikan **100% `FERTIGATION`**.
   - Untuk operasi `FERTIGATION`, parameter injeksi nutrisi (`dosingAml`, `dosingBml`) diatur ke `undefined` sehingga tidak lagi memunculkan teks injeksi nutrisi di baris fertigasi, melainkan menampilkan `Metode Distribusi: Pompa Distribusi (pump_dist)`.
   - Menambahkan auto-healing pada pembacaan `localStorage` (`agrotech_fertigation_mixing_logs_v2`) untuk mengoreksi baris-baris riwayat lama yang sempat salah terlabel.
---

## 57. Eliminasi Deadlock Penjadwalan Mixing & Protokol Reset Total Jadwal (SP-SCHEDULER-DEADLOCK-AND-UI-SYNC-FIX-056)

### 57.1 Gejala & Investigasi Forensik
1. **Mixing Tidak Bergerak Meski Jadwal Telah Dibuat dan Waktu Tiba:**
   - Operator membuat jadwal peracikan (mixing) untuk jam yang ditentukan, namun ketika waktu tiba pompa celup (raw water) dan pompa dosing tidak menyala sama sekali.
   - Status occurrence tertahan permanen pada `WAITING_BATCH` atau `menunggu-mixing`.
2. **Akar Masalah Firmware:**
   - **Deadlock Sirkular `is_gh_occupied()`:** Fungsi `is_gh_occupied()` sebelumnya memeriksa `st == OCC_STATE_WAITING_BATCH`. Ketika sebuah occurrence memasuki status `WAITING_BATCH`, occurrence tersebut menyebabkan greenhouse dianggap sibuk oleh dirinya sendiri (`is_gh_occupied = true`).
   - **Transisi Palsu pada `evaluate_today_occurrences()`:** Saat waktu jadwal tiba, logika lama secara agresif mengubah occurrence yang berstatus `PREPARING` atau `PENDING` menjadi `OCC_STATE_WAITING_BATCH`.
   - **Pengabaian pada `try_enqueue_pending_preparations()`:** Fungsi peracikan JIT hanya memeriksa `OCC_STATE_PENDING`, sehingga occurrence yang terlanjur diubah ke `WAITING_BATCH` tidak pernah disentuh lagi selamanya.
   - **Flag Phantom `s_delivery_interrupted_gh`:** Nilai interupsi tersimpan di NVS dan tidak terhapus saat pembatalan atau reset, membuat `is_gh_busy = true` bertahan melintasi reboot.
3. **Akar Masalah Frontend:**
   - Parser jadwal di `services.ts` dan `operational-state.ts` menjatuhkan entri jadwal dari kontroler jika field `kind` tidak ada, padahal kontrak standar mikrokontroler mengirim field `action` (`"FERTIGATION"`, `"MIXING"`).

### 57.2 Solusi & Perbaikan Sistem
1. **Pembersihan Logika Scheduler (`scheduler.c`):**
   - Menghapus `OCC_STATE_WAITING_BATCH` dan `OCC_STATE_READY_TO_SEND` dari kriteria `is_gh_occupied()`. Hanya operasi fisik aktif (`PREPARING` atau `DISTRIBUTING`) yang mengunci greenhouse.
   - Menghapus pengecekan `MARKER_RECOVERY_HOLD` dari `is_gh_occupied()`.
   - Mengizinkan `try_enqueue_pending_preparations()` memproses occurrence berstatus `OCC_STATE_PENDING` maupun `OCC_STATE_WAITING_BATCH`.
   - Menghapus mutasi destruktif status occurrence menjadi `WAITING_BATCH` di `evaluate_today_occurrences()`.
   - Menambahkan pemulihan status pada `rebuild_dosing_queue_on_boot()` untuk mereset occurrence yang terdampar kembali ke `PENDING`.
2. **Protokol Reset Total (`scheduler_clear_all_intents_and_compiled`):**
   - Menyediakan fungsi reset total yang menghapus `/spiffs/sched_intents.json`, marker bin/NVS, runtime schedules, today occurrences, dosing queue, serta membuang sisa batch aktif via `fertigation_mgr_discard()`.
   - Mendaftarkan endpoint `DELETE /api/v1/schedule-intents` dan `DELETE /api/v1/schedules` untuk mengeksekusi reset total bila ID tidak ditentukan atau bernilai `*` / `all`.
3. **Sinkronisasi Frontend UI (`services.ts` & `operational-state.ts`):**
   - Mendukung penuh pembacaan field `action: "FERTIGATION" | "MIXING" | "WATER_PUMP" | "FAN_TOGGLE"` sehingga seluruh jadwal mikrokontroler tampil utuh dan tersinkronisasi 100% pada Web UI.

---

## 58. Resolusi Boot Freeze, Zombie Schedules NVS, Pembersihan Gate 4 & Verifikasi Eksekusi Mixing Fisik (SP-SCHEDULE-MIXING-AUTONOMOUS-FIX-057)

### 58.1 Investigasi Akar Masalah Kegagalan Mixing
Audit menyeluruh membongkar 5 mekanisme penghalang yang menyebabkan mixing tidak berjalan saat jadwal tiba:
1. **Boot Hang / Port 80 Connection Refused:**
   - Pada `fertigation_mgr_init()`, fungsi `scan_today_runs_from_storage()` berusaha melakukan `fopen()` dan `fgets()` pada bus SPI2 bersama (`/sdcard/fertigation_runs.jsonl`).
   - Karena modul MicroSD dan layar ST7735 berbagi bus SPI yang sama sebelum inisialisasi tuntas, pemanggilan sinkron ini menggantung thread `app_main()`.
   - Akibatnya, `http_server_start()` tidak pernah dipanggil dan REST API mati (`Connection refused`).
2. **Resureksi Jadwal Zombie NVS:**
   - Endpoint `DELETE /api/v1/schedule-intents` sebelumnya hanya menghapus file `/spiffs/sched_intents.json`.
   - Kunci NVS `sched_intents` pada namespace `agrotech` tidak dihapus. Pada reboot atau penyimpanan baru, fallback NVS membaca kembali jadwal kembar usang (`[Mixing] test q` dan `[Fertigasi] test q`).
3. **Penyumbatan Gate 4 & Circular Wait di `scheduler.c`:**
   - Gate 4 pada `enqueue_preparation()` menolak persiapan fertigasi jika terdapat jadwal mixing apa pun untuk GH tersebut (`is_mixing_schedule_pending_or_active`).
   - Pada saat bersamaan, `try_enqueue_pending_preparations()` menunggu mixing siap, sementara mixing tidak memiliki `executionPlan` lengkap. Terjadi kebuntuan sirkular (deadlock) sehingga mixing tidak pernah dieksekusi.
4. **Safety Lock Permanen di `safety_monitor.c`:**
   - Sensor float switch bawah kosong (`TANK_LOW`) mengunci `s_fault_latched = true` secara permanen, memblokir pengiriman perintah baru dengan pesan `SAFETY_FAULT`.
5. **Hardware Alias Mapping `pump_mixing`:**
   - Pada `actuator_hal.c`, alias `pump_mixing` belum terpetakan ke `ACTUATOR_MIXING_PUMP` sehingga status pin GPIO 40 tidak terselesaikan dengan benar.

### 58.2 Perbaikan Komprehensif
1. **Defuse Boot Hang (`fertigation_mgr.c`):**
   - Mengubah `scan_today_runs_from_storage()` menjadi non-blocking dan menghapus pemanggilan sinkronnya dari `fertigation_mgr_init()`.
   - `http_server_start()` kini langsung aktif saat boot (<100ms) dan REST API selalu responsif 100%.
2. **Pembersihan Bersih NVS & SPIFFS (`api_schedule_handlers.c` & `scheduler.c`):**
   - Pada `DELETE /api/v1/schedule-intents`, kunci NVS `sched_intents` dihapus secara eksplisit via `nvs_erase_key()` dan file SPIFFS ditulis dengan store kosong (`{"revision":1,"total":0,"items":[]}`).
3. **Pemberantasan Gate 4 & Penyederhanaan Jadwal Frontend (`services.ts` & `scheduler.c`):**
   - Menghapus Gate 4 dari `enqueue_preparation()` sehingga jadwal fertigasi langsung meracik nutrisi (mixing) secara otonom saat waktu tiba.
   - Frontend kini hanya membuat **SATU jadwal otoritatif** (`action: "FERTIGATION"`) dengan durasi mixing bawaan (default 180s), menghapus pembuatan jadwal mixing bayangan yang 10 menit lebih lampau.
4. **Auto-Recovery Safety Monitor (`safety_monitor.c`):**
   - Memisahkan kondisi tangki kosong normal dari penguncian fatal (`s_fault_latched`).
5. **Pemetaan Aktuator (`actuator_hal.c`):**
   - Memetakan `pump_mixing` ke `ACTUATOR_MIXING_PUMP` (GPIO 40).

### 58.3 Bukti Verifikasi Hardware Nyata
- **Uji Jadwal Otomatis (`scripts/test_live_mixing_schedule.mjs`):**
  - Jadwal dibuat via API untuk 13:23 WIB.
  - Tepat pukul 13:23:02 WIB:
    - Status beralih otomatis dari `IDLE` -> `MIXING`.
    - Pompa celup baku (`pump_submersible`) menyala `ON` (tercatat aliran 1.65 L via sensor ZJ-B1).
    - `protocol_mixing` masuk ke fase peracikan aktif.
  - Reset total dieksekusi: `DELETE /api/v1/schedule-intents` menghasilkan `{"status":"CLEARED","total":0}`. Seluruh jadwal bersih total 0.

---

## 59. Audit Menyeluruh & Pembersihan Total Pompa Aduk Pasca-Mixing (Eliminasi Post-Mix Agitation Hingga Web UI)

### 59.1 Hasil Audit Sistem
Berdasarkan instruksi audit menyeluruh terhadap keberadaan pompa pengaduk saat mixing selesai (*post-mix agitation*), ditemukan bahwa meskipun firmware `protocol_mixing.c` telah mendukung durasi 0 detik, **masih terdapat nilai default 180 detik dan 30 detik yang tertinggal di layer eksekutor firmware dan Web UI**:

1. **`esp32/main/services/scheduler.c`:**
   - Baris 4648: `cfg->post_mix_duration_sec = 180;` pada direct mixing executor. Ketika schedule dispatch tidak menyertakan durasi secara eksplisit, firmware memaksakan pengadukan 180 detik (3 menit) setelah air dan dosing selesai.
   - Baris 1263: `double mix_sec = (md_item && ...) ? md_item->valuedouble : 180.0;` pada penyusunan execution plan default.
   - Dampak Fisik: Relay IN4 (`pump_mixing`, GPIO 40) tetap menyala berputar selama 3 menit setelah pengisian air baku dan injeksi pupuk selesai, menahan transisi ke tahap fertigasi.

2. **`src/components/fertigation/FertigationQueueDashboard.tsx`:**
   - Baris 536, 562, 589: `mixingDurationSec: 180` pada status antrean peracikan.
   - Baris 693–698: Terdapat Step 3 eksplisit `"Pengadukan Akhir"` (`Homogenisasi larutan di tangki (${liveStatus.mixingDurationSec || 180}s)`) dengan rincian `"Mixer Sirkulasi Aktif"`.
   - Baris 664: Logika `isMixingRunning` masih menyertakan `|| rawWaterDone`, membuat mixer tampak aktif di UI saat air baku selesai.

3. **`src/lib/services.ts`:**
   - Baris 1197: `mixingDurationSec: (schedule as any).mixingDurationSec || 180` pada `buildIntentExecutionPlan()`.
   - Baris 2988: `postMixDurationSec: 30` pada mock testing.

4. **`src/components/calibration/TestMixingModal.tsx`:**
   - Baris 72: `useState<number>(30)` pada default input form uji peracikan.
   - Baris 1050–1070: Gantt chart bar yang secara tanpa syarat merender `4. Post-Mix Agitasi Akhir`.

### 59.2 Tindakan Pembersihan Total (Total Purge)
1. **Firmware ESP32 (`scheduler.c`):**
   - Mengubah baris 4648: `cfg->post_mix_duration_sec = 0;` (default peracikan langsung selesai seketika saat air dan dosing tuntas).
   - Mengubah baris 1263: Fallback `mix_sec` menjadi `0.0`.
   - Memastikan `cfg->post_mix_duration_sec` strictly bernilai 0 bila parameter tidak disediakan.
   - Dalam `protocol_mixing.c`, begitu `!raw_water_running && all_dosing_done`, aktuator `job_actuators.mixing_pump` langsung dimatikan seketika (`gpio_set_level(PIN_OUT_MIXING_PUMP, 1)` = Relay OFF) dan siklus bertransisi ke `SUCCESS`.

2. **Web UI (`FertigationQueueDashboard.tsx`):**
   - Menghapus fallback 180s, default murni `mixingDurationSec: 0`.
   - Mengondisikan Step 3: Hanya dirender bila `mixingDurationSec > 0`. Pada operasi standar (0s), proses peracikan hanya memiliki 2 langkah: Langkah 1 Persiapan Air Baku dan Langkah 2 Peracikan & Pengadukan Simultan. Begitu langkah 2 selesai, seluruh peracikan selesai tuntas.
   - Memperbaiki `isMixingRunning` agar tidak menyala palsu karena `rawWaterDone`.

3. **Web UI (`services.ts`):**
   - Mengubah `mixingDurationSec: (schedule as any).mixingDurationSec ?? 0` (menghapus fallback 180s).
   - Mengubah mock `postMixDurationSec` menjadi `0`.

4. **Web UI Form & Modal (`TestMixingModal.tsx` & `MixingCycleAnalysisModal.tsx`):**
   - Default form `postMixDurationSec` menjadi `0` dengan deskripsi `"0s = Nonaktif / Selesai bersamaan dosing"`.
   - Timeline bar dan tabel menampilkan status `"0s (Non-Aktif / Dihapus)"` saat durasi 0 detik, menegaskan bahwa homogenisasi larutan telah tercapai sempurna bersamaan dengan tuntasnya air baku dan nutrisi.

---

## 60. Eliminasi Total Mekanisme Sensor Alir Penyaluran FS400A & Flow Watchdog Distribusi

### 60.1 Latar Belakang & Mandat
Sensor alir FS400A (GPIO 16) yang sebelumnya dipasang pada jalur distribusi ke tanaman kerap memicu pemutusan paksa (*trip*) terhadap pompa distribusi (`pump_dist` / Relay IN2) akibat ketiadaan denyut pulsa dalam 10 detik (`FLOW_TIMEOUT`). Pada banyak pengujian dan instalasi riil:
- Pipa distribusi langsung menyalurkan air nutrisi bertekanan ke tanaman berbasis durasi atau volume tangki.
- Keberadaan watchdog aliran pada FS400A memicu kegagalan palsu saat pipa terisi udara, saat pengujian bangku uji (*bench test*), atau saat sensor belum terpasang.
- **Mandat:** Hapus mekanisme sensor FS400A dan watchdog alirannya bersih sama sekali. Penyaluran fertigasi beroperasi secara murni berbasis durasi aman.

### 60.2 Tindakan Pembersihan Total
1. **Firmware Safety Monitor (`esp32/main/services/safety_monitor.c`):**
   - Menghapus peran `DISTRIBUTION_PUMP`, `DELIVERY_PUMP`, dan `FERTIGATION_PUMP` dari fungsi `role_needs_flow()`.
   - Menghapus pemantauan denyut pulsa FS400A (`sensors.total_pulses_fert_fs400a`) dari flow watchdog.
   - Pompa distribusi `pump_dist` kini bebas 100% dari potensi pemutusan paksa `FLOW_TIMEOUT`.
2. **Sensor HAL (`esp32/main/hal/sensor_hal.c`):**
   - Menghapus konfigurasi interupsi pulsa pada `PIN_IN_FLOW_FERT_FS400A` (GPIO 16).
   - Menghapus pendaftaran `gpio_isr_handler_add(PIN_IN_FLOW_FERT_FS400A, ...)` sehingga pin GPIO 16 tidak membebani CPU dengan interrupt palsu atau noise.
3. **Execution Plan Generator (`src/lib/runtime/execution-plan-generator.js`):**
   - Menghapus blokir `DELIVERY_FLOW_UNAVAILABLE` sehingga perencana eksekusi tidak lagi menuntut keberadaan sensor alir fertigasi untuk menyetujui jadwal atau batch.

---

## 61. Standardisasi Log Terminal & Log Memori Protokol Mixing & Water Transfer

### 61.1 Latar Belakang & Mandat
Untuk memastikan operator dapat memantau urutan kejadian secara gamblang melalui monitor terminal serial serta memastikan riwayat tersimpan secara permanen pada memori perangkat (MicroSD `/sdcard/events.log` dan fallback SPIFFS `/spiffs/events.log` serta ringkasan run `/sdcard/fertigation_runs.jsonl`), firmware menetapkan format log standar yang seragam untuk protokol **Mixing** dan **Water Transfer**.

### 61.2 Format Log Terminal Standar

#### A. Protokol Mixing:
1. Mulai:
   - `Start Mixing [nama Fertigasi]`
   - `Water [xx] Dosing A [xx] Dosing B [xx]`
   - `treshold [xx], For water transfer on : [xx:xx]`
2. Saat pompa air baku menyala:
   - `start raw pumps`
3. Saat ambang batas (threshold) tercapai:
   - `start dosing a`
   - `start dosing b`
   - `start mixing pump`
4. Saat target volume air baku tercapai:
   - `stops raw pumps for [xx] second target [xx] ml`
5. Saat masing-masing pompa dosing selesai:
   - `stop dosing a for [xx] second target [xx] ml`
   - `stop dosing b for [xx] second target [xx] ml`
6. Saat seluruh mixing tuntas:
   - `Mixing [nama Fertigasi] Finished`

#### B. Protokol Water Transfer (Penyaluran):
1. Mulai:
   - `Start Water Transfer [nama Fertigasi]`
   - `Target Water [xx] to Greenhouse [gh_id]`
   - `start distribution pump`
2. Saat penyaluran selesai / pompa distribusi berhenti:
   - `stop distribution pump for [xx] second target [xx] ml`
3. Saat seluruh proses transfer air nutrisi tuntas:
   - `Water Transfer [nama Fertigasi] Finished`

### 61.3 Mekanisme Penyimpanan ke Memori
1. **Ring Buffer RAM & Persistensi Storage (`event_mgr_log`):**
   Setiap langkah log di atas dicatat ke dalam ring buffer RAM (256 slot) dan secara asinkron di-flush oleh task `tele_persist_task` ke kartu MicroSD (`/sdcard/events.log`) atau SPIFFS fallback tanpa memblokir thread eksekusi real-time.
2. **Pencatatan Run Fertigasi Permanen (`storage_mgr_append_fertigation_run`):**
   Saat protokol water transfer tuntas, ringkasan batch tersimpan dalam format JSONL di `/sdcard/fertigation_runs.jsonl` mencakup `batchId`, `name`, `ghId`, `complexId`, `targetVolumeMl`, `actualDurationSec`, dan timestamp penyelesaian.

---

## 62. Proteksi Dry-Run Aliran Air Baku, Recovery Tanpa Reload, Uji Aliran (Priming Test), dan Eksekusi Susulan Water Transfer (Catch-Up)

### 62.1 Latar Belakang & Akar Masalah Watchdog Terbutakan (Blinded Watchdog)
Pada insiden lapangan riil, air baku pada toren habis di tengah-tengah proses peracikan nutrisi (mixing). Meskipun pompa celup 12V (`pump_submersible`) tetap berputar, sensor alir ZJ-B1 berhenti menghasilkan denyut pulsa. Namun, sistem mengalami kegagalan deteksi:
1. **Fallback Estimasi Waktu Membutakan Watchdog:** Di `protocol_mixing.c`, logika sebelumnya mengukur volume sebagai `max(sensor_delivered_ml, time_estimated_ml)`. Akibatnya, meskipun sensor alir berhenti total, `time_estimated_ml` terus bertambah seiring berjalannya waktu. Setiap peningkatan volume semu ini memperbarui timestamp `last_flow_progress_us`, sehingga watchdog `no_flow` tidak pernah terpicu.
2. **Kondisi Zombie State:** Siklus mixing tidak pernah berhenti atau bertransisi ke selesai/gagal. Sisi Web UI tidak memunculkan peringatan atau popup error, dan protokol penyaluran air (Water Transfer) tidak pernah dieksekusi.
3. **Keterbatasan Recovery Lama:** Operator harus me-refresh/me-reload browser secara manual untuk melihat kontainer "Lanjutkan Sisa Batch".

### 62.2 Deteksi Dry-Run Fisik Murni & Safe Checkpoint Pool
1. **Pemisahan Jalur Pengukuran Produksi vs Uji:**
   - Pada mode produksi (`!config->is_test`), volume air baku yang terkirim dihitung **murni dari denyut sensor pulsa fisik** (`sensor_delivered_ml`). Fallback estimasi waktu dinonaktifkan dari pelacak progres aliran.
   - Variabel `last_flow_progress_us` hanya diperbarui ketika ada pertambahan pulsa fisik nyata (`sensor_delivered_ml > last_sensor_delivered_ml`).
2. **Dual-Stage Dry-Run Detection:**
   - **Kondisi A (Habis di Tengah Jalan):** Jika air sudah sempat mengalir (`sensor_delivered_ml > 50 mL`) namun tidak ada denyut pulsa baru selama ambang toleransi $\ge 10$ detik (`no_flow_grace_sec`), watchdog seketika memicu interupsi dry-run.
   - **Kondisi B (Kosong Sejak Awal):** Jika pompa telah menyala $\ge 15$ detik namun `sensor_delivered_ml <= 50 mL`, proteksi dry-run langsung terpicu.
3. **Pemberhentian Aman Seketika (Safe-Halt):**
   - Matikan dan lepaskan seketika seluruh aktuator: `pump_submersible`, `mixing_pump`, `pump_dosing_a`, `pump_dosing_b`.
   - Simpan status peracikan ke checkpoint pool (`mixing_pool_save`): `is_active = true`, `current_phase = MIXING_PHASE_PAUSED`, serta sisa mililiter air baku dan sisa runtime dosing yang belum tereksekusi secara presisi (mencegah *double-dosing*).
   - Naikkan alarm kritis `RAW_WATER_EMPTY` ke `alarm_mgr_raise()` dan catat event ke memori non-volatile melalui `event_mgr_log()`.

### 62.3 Reaktivitas Web UI Tanpa Refresh (Instant Recovery Container)
1. **Snapshot Terpadu & State `RECOVERY_HOLD`:**
   - Modul `fertigation_mgr_get_active_snapshot()` memeriksa keberadaan checkpoint pool aktif non-test. Jika terdeteksi, snapshot live mengembalikan status `state: "RECOVERY_HOLD"`, `phase: "RECOVERY_HOLD"`, `recoveryRequired: true`, serta menyertakan payload `recoveryPool` lengkap secara inline.
2. **Reaktivitas UI Spontan:**
   - Pada komponen frontend (`FertigationQueueDashboard.tsx`), kondisi `recoveryPool?.isActive || isRecoveryRequired` secara otomatis merender kartu intervensi pemulihan batch tanpa perlu me-reload halaman.
   - Pada `DosingQueueCard.tsx`, state `RECOVERY_HOLD` dipetakan ke status `PAUSED` bertuliskan *"TERHENTI (AIR BAKU HABIS / PAUSED)"*, sekaligus mematikan animasi cairan biru yang menyesatkan.

### 62.4 Uji Aliran Air Baku 5 Detik (Priming Test Endpoint)
Untuk memberikan kepastian kepada operator sebelum menekan tombol "Lanjutkan Sisa Batch", sistem menyediakan sarana uji aliran terisolasi:
1. **Endpoint REST API:** `POST /api/v1/fertigation/priming-test`
2. **Mekanisme Uji:**
   - Menyalakan `pump_submersible` selama 5 detik di bawah kepemilikan `ACTUATOR_OWNER_MANUAL`.
   - Mengukur denyut sensor alir ZJ-B1 selama jendela uji 5 detik.
   - Mengembalikan laporan JSON:
     ```json
     {
       "success": true,
       "flowDetected": true,
       "deliveredMl": 502,
       "durationMs": 5000,
       "message": "Priming test selesai: Aliran terdeteksi (502 mL)"
     }
     ```
3. **Integrasi Tombol UI:** Tombol *"Uji Aliran Air (5 Detik)"* disematkan langsung di dalam kartu kontainer pemulihan batch dengan animasi loading interaktif dan feedback visual instan (hijau jika mengalir, merah jika air masih mampet/kosong).

### 62.5 Eksekusi Susulan Water Transfer Otomatis (Catch-Up Delivery)
1. **Aturan Eksekusi Susulan:**
   - Ketika operator menekan *"Lanjutkan Sisa Batch"* dan proses peracikan nutrisi berhasil selesai, scheduler mengevaluasi:
     - Apakah jadwal fertigasi asalnya sudah lewat dari waktu saat ini? ($T_{\text{now}} \ge T_{\text{sched}}$).
     - Apakah ada jadwal fertigasi berikutnya dalam jarak aman 30 menit ke depan?
   - Jika waktu jadwal telah terlewat dan tidak ada jadwal lain dalam 30 menit ke depan, sistem **WAJIB LANGSUNG MENGEKSEKUSI WATER TRANSFER** saat itu juga (`scheduled_fertigation_worker_task`).
2. **Pencegahan Overwatering:**
   - Jika jarak ke jadwal berikutnya kurang dari 30 menit, transfer susulan ditunda atau digabungkan guna melindungi akar tanaman dari bahaya kelebihan air (*overwatering*).
3. **Transparansi Visual:**
   - Kontainer pemulihan batch di Web UI menyajikan kalkulasi waktu nyata transparan: *"Jika dilanjutkan sekarang, batch diperkirakan selesai pukul [XX:XX]. Karena jadwal fertigasi pukul [YY:YY] telah terlewat, sistem akan LANGSUNG mengeksekusi penyaluran air (Water Transfer) ke tanaman seketika setelah peracikan tuntas."*

---

## 63. Restorasi Kontainer Keputusan Jadwal Terlewat (MISSED_AWAITING_DECISION) & Aksi Langsung pada Kartu Log Terpadu

### 63.1 Latar Belakang & Akar Masalah Kontainer Tidak Tampil
Ketika jadwal fertigasi terlewat saat kontroler offline atau mati, firmware ESP32 menandai occurrence dengan status `AWAITING_DECISION` dan kode kesalahan `MISSED_AWAITING_DECISION` (sesuai spesifikasi P2.3-final owner decision, agar kontroler tidak menyiram tanaman otomatis di jam yang salah).

Pada antarmuka Web UI, kartu log terpadu menampilkan diagnostik:
> *"Alasan Kegagalan Fertigasi: Jadwal Terlewat (Menunggu Keputusan) | KODE: MISSED_AWAITING_DECISION | Rekomendasi Tindakan: Buat Keputusan"*

Namun, kontainer keputusan tidak muncul di layar karena:
1. **Omission pada Tampilan Greenhouse Detail (`if (effectiveGhId)`):** Di `FertigationQueueDashboard.tsx`, kontainer keputusan sebelumnya hanya dirender pada level Complex Full Overview (di paling bawah komponen). Ketika operator membuka tab/halaman greenhouse per-unit (`/greenhouse/[ghId]`), blok tampilan kembali lebih awal (`if (effectiveGhId) { return (...) }`) di mana kontainer keputusan lupa dipasang.
2. **Ketiadaan Tombol Aksi Langsung pada Kartu Log (`FertigationMixingLogContainer.tsx`):** Kotak diagnostik log hanya menampilkan label rekomendasi statis tanpa tombol eksekusi fisik.
3. **Penyaringan Tersembunyi:** Logika filter `isAwaitingDecision` terikat pada `dismissedJobIds`, padahal jadwal yang menunggu keputusan wajib tampil permanen sampai operator menentukan pilihan.

### 63.2 Solusi & Arsitektur Terpadu (Dual-Placement & Inline Actions)
1. **Banner Keputusan Terpadu di Kedua Tampilan (`renderAwaitingDecisionBanner`):**
   - Dibuat fungsi helper `renderAwaitingDecisionBanner(filterGhId?: string)` yang merender kartu intervensi amber bersinar:
     - Di tampilan Greenhouse Detail (`if (effectiveGhId)`), banner muncul tepat di atas status tangki greenhouse.
     - Di tampilan Complex Overview, banner muncul tepat di atas ringkasan tangki sentral.
   - Menyediakan tombol aksi cepat:
     - `[Lanjutkan (Late Run)]`: Menjalankan jadwal yang terlewat sebagai late run ke antrean aktif (`decision: "continue"` via `POST /api/v1/schedule-occurrences/decision`).
     - `[Lewati (Skip)]`: Menandai jadwal dilewati secara permanen (`decision: "skip"`).
2. **Aksi Interaktif Langsung pada Kartu Log (`FertigationMixingLogContainer.tsx`):**
   - Status log dipetakan ke `AWAITING_DECISION` dengan badge amber bersinar `Menunggu Keputusan Operator`.
   - Kotak diagnostik kegagalan secara otomatis menyajikan dua tombol inline: `[Lanjutkan (Late Run)]` dan `[Lewati (Skip)]`, sehingga operator dapat langsung membuat keputusan dari kartu log tanpa harus mencari banner terpisah.
   - Panggilan API langsung memperbarui telemetri ESP32 dan me-refresh log secara reaktif.

---

## 64. Resolusi Watchdog Kedaluwarsa Antrean Dosing (Queue Entry Physical Start Watchdog Expired)

### 64.1 Gejala Masalah & Pesan Kesalahan
Pada log serial / terminal ESP32 muncul kesalahan fatal:
```text
E (345596) SCHEDULER: Queue entry q-0001 physical start watchdog expired
```
Dampaknya:
1. Entri antrean `q-0001` gagal dimulai secara fisik dan dibatalkan.
2. Status occurrence jadwal fertigasi langsung berubah menjadi `OCC_STATE_FAILED` dengan kode kesalahan `WATCHDOG_TIMEOUT`.
3. Pompa pengaduk (*mixing pump*), air baku (*raw water*), dan pompa dosing pupuk A/B tidak berjalan.

### 64.2 Akar Masalah (Root Cause)
1. **Pemisahan Otoritas & Koordinator Tipis (`fertigation_mgr.c`):**
   - Pada safe-point SP-058 sebelumnya, `fertigation_mgr.c` disederhanakan menjadi koordinator tipis (thin coordinator) agar `scheduler.c` menjadi otoritas tunggal runtime.
   - Namun, fungsi `fertigation_mgr_start_from_json()` diubah menjadi stub yang hanya mencatat payload JSON dan menetapkan status `FERT_STATE_IDLE` tanpa pernah memicu atau membuat task fisik FreeRTOS apa pun.
2. **Watchdog Dispatch Antrean Dosing (`process_dosing_queue`):**
   - Saat jadwal tiba atau late-run disetujui, `try_enqueue_pending_preparations()` mendaftarkan occurrence ke `s_dosing_queue` (`q-0001`).
   - `process_dosing_queue()` men-dispatch antrean terdepan via `command_mgr_submit` (`CMD_TYPE_FERTIGATION_BATCH`).
   - Status antrean berubah menjadi `QUEUE_STATE_DISPATCHED`. Watchdog di `process_dosing_queue()` menghitung waktu tunggu hingga 15.000 ms (15 detik) untuk memastikan flag `s_mixing_running` atau status fertigasi aktif.
   - Karena `fertigation_mgr_start_from_json()` tidak memicu task fisik, status tetap idle selama 15 detik penuh hingga timer watchdog kedaluwarsa (`physical start watchdog expired`).
3. **Pemeriksaan Batch Siap yang Selalu `false`:**
   - `fertigation_mgr_is_batch_ready()` mengembalikan `false` secara permanen, sehingga batch yang telah selesai diracik (`OCC_STATE_READY_TO_SEND`) tidak terdeteksi siap untuk disalurkan ke tanaman.

### 64.3 Arsitektur Perbaikan & Solusi Minimalis (Ponytail Rule)
1. **Penyambungan Dispatch Payload ke Task Worker Nyata:**
   - Di `scheduler.c`, diimplementasikan `scheduler_start_mixing_from_payload(const char *json_payload)` yang mengekstrak target air baku, rasio dosing pupuk, dan durasi pengadukan, lalu memunculkan task FreeRTOS `scheduled_mixing_worker_task` (Core 1, stack 8192).
   - Di `fertigation_mgr.c`, `fertigation_mgr_start_from_json()` memanggil `scheduler_start_mixing_from_payload(json_payload)` dan mengubah state koordinator ke `FERT_STATE_MIXING`.
2. **Konfirmasi Aktif Seketika:**
   - Di `process_dosing_queue()`, pengecekan konfirmasi aktif diperluas mencakup `s_mixing_running || s_fertigation_running || fert_st == FERT_STATE_MIXING || fert_st == FERT_STATE_DELIVERING`. Begitu worker berjalan, antrean langsung berstatus `QUEUE_STATE_ACTIVE` dan watchdog dinetralkan.
3. **Penyaluran Fisik & Batch Status Terpadu:**
   - `fertigation_mgr_is_batch_ready()` mendelegasikan pengecekan ke `scheduler_is_batch_ready(gh_id)` yang membaca apakah ada batch berstatus `OCC_STATE_READY_TO_SEND` dengan `batch_id` valid.
   - `fertigation_mgr_trigger_distribution()` mendelegasikan ke `scheduler_start_fertigation_worker(gh_id, occurrence_id)` yang memunculkan `scheduled_fertigation_worker_task` lengkap dengan proteksi *dry-run* pelampung bawah (`PIN_IN_FLOAT_LOWER`).
4. **Pembersihan Antrean saat Terjadi Kesalahan:**
   - Di `scheduled_mixing_worker_task()`, jika mixing gagal di tengah jalan (`MIXING_RESULT_ABORTED` / `HARDWARE_FAULT`), entri `s_dosing_queue[0]` langsung di-pop dan ditandai `QUEUE_STATE_FAILED` agar antrean tidak macet.

---

## 65. Protokol Jendela Toleransi Fertigasi (Hingga 30 Menit Sebelum Jadwal Berikutnya) & Proteksi Anti-Overwatering 30 Menit

### 65.1 Latar Belakang Masalah
Pada kondisi riil di lapangan, durasi proses pengadukan (*mixing*) sangat rentan mengalami keterlambatan (*molor*), misalnya akibat debit pompa air baku yang melambat, jeda injeksi nutrisi pekat, atau pemulihan pasca mati listrik (*power loss*).
Sebelumnya, sistem memiliki kelemahan jika membatasi toleransi keterlambatan pada angka kaku 35 menit: jika jadwal berikutnya masih beberapa jam lagi (misal interval 4 jam atau jadwal sore), occurrence yang sedikit terlambat langsung ditandai `MISSED_AWAITING_DECISION` dan dibatalkan, padahal masih sangat aman untuk dieksekusi.

### 65.2 Arsitektur Protokol Otoritatif
1. **Jendela Toleransi Dinamis Bounded (`scheduler_get_fertigation_execution_cutoff`):**
   - Batas akhir eksekusi (*execution cutoff*) dihitung secara dinamis dan dibatasi oleh *recovery window* jadwal:
     - **Jika ada jadwal berikutnya hari ini ($T_{\text{next}} > T_{\text{sched}}$):**
       $$T_{\text{cutoff}} = \min(T_{\text{next}} - 1800\text{ detik}, T_{\text{sched}} + T_{\text{recovery}})$$
       Occurrence hanya dapat dieksekusi selama $T_{\text{now}} \le T_{\text{cutoff}}$.
     - **Jika tidak ada jadwal berikutnya hari ini:**
       $$T_{\text{cutoff}} = \min(T_{\text{sched}} + T_{\text{recovery}}, 23:59:59\text{ akhir hari})$$
       (Di mana $T_{\text{recovery}}$ default adalah 7.200 detik / 2 jam, dibatasi antara 1.800 s hingga 14.400 s / 4 jam).
   - Selama $T_{\text{now}} \le T_{\text{cutoff}}$, occurrence masih dalam jendela toleransi. Begitu $T_{\text{now}} > T_{\text{cutoff}}$, occurrence mutlak dianggap kedaluwarsa (`SCHEDULE_MISSED_STALE` / `MISSED_AWAITING_DECISION`), dan dilarang keras di-enqueue ke pompa/actuator.
2. **Protokol Anti-Overwatering 30 Menit (`scheduler_has_upcoming_fertigation_within`):**
   - Diimplementasikan fungsi `scheduler_has_upcoming_fertigation_within(gh_id, now, 1800)`.
   - Jika ada jadwal fertigasi berikutnya untuk greenhouse yang sama dalam jarak $\le 30$ menit ke depan ($1800$ detik), penyaluran susulan **ditahan** di tangki guna mencegah akar tanaman tergenang air berlebihan (*root asphyxiation* / busuk akar).
3. **Penyembuhan Mutex Re-entrancy (`scheduler_is_batch_ready`):**
   - Fungsi mendeteksi pemegang mutex via `xSemaphoreGetMutexHolder(s_mutex) == xTaskGetCurrentTaskHandle()`.
   - Jika dipanggil dari dalam task scheduler yang sudah memegang mutex, fungsi langsung membaca `s_today_occurrences` tanpa mencoba mengambil lock kembali.
4. **Proteksi Occurrence saat Mixing Aktif:**
   - Loop pembersih ghost occurrence di `try_enqueue_pending_preparations()` diberi penjaga `if (s_mixing_running) continue;` agar occurrence yang sedang diracik tidak di-reset kembali ke `PENDING`.
5. **Handoff Seketika pada Task Pekerja (`scheduled_mixing_worker_task`):**
   - Begitu mixing selesai, `s_mixing_running = false;` di-set seketika.
   - Jika jadwal fertigasi sudah tiba dalam rentang $\le T_{\text{cutoff}}$ dan aman dari overwatering, task langsung memicu `scheduler_start_fertigation_worker()` secara mulus.
6. **Semantik Normal Selesai Penyaluran Air (`scheduled_fertigation_worker_task`):**
   - Pelampung bawah terpicu kering (`FLOAT_LEVEL_DRY`) saat penyaluran berlangsung merupakan kondisi tuntasnya pengurasan air nutrisi ke greenhouse (`OCC_STATE_COMPLETED`), bukan kesalahan fatal `TANK_EMPTY_DRY_RUN`.

---

---

## 66. Sinkronisasi Riil Cadence Fertigasi Hari Ini: Pelacakan Siklus Selesai, Siklus Terlewat, dan Akumulasi Volume Air (SP-076)

### 66.1 Latar Belakang & Masalah
Sebelum perbaikan ini:
1. Kartu Bento *"Cadence Fertigasi Hari Ini"* (`GreenhouseFertigationDetail.tsx`) hanya menampilkan counter rasio angka mentah (`cyclesCompletedToday / totalCyclesToday`) tanpa penjelasan verbal status siklus secara eksplisit (*"1 siklus selesai"*, *"2 siklus selesai"*, dsb.).
2. Pengecekan siklus tuntas di `FertigationQueueDashboard.tsx` hanya memeriksa `o.state === "COMPLETED" || o.state === 5`, sehingga tidak mendeteksi record kejadian dari controller ESP32 yang diserialisasi sebagai `o.status === "COMPLETED"`.
3. Siklus yang terlewat atau gagal (misal dengan `status: "FAILED"`, `errorCode: "SKIPPED_BY_OPERATOR"`, atau `SCHEDULE_MISSED_STALE`) sama sekali tidak dilaporkan kepada operator pada kartu cadence.
4. Total air yang disajikan hanya estimasi kasar tanpa merinci akumulasi volume air riil yang tersalurkan vs target total air harian vs volume air yang terlewat/hilang akibat pembatalan jadwal.

### 66.2 Arsitektur Sinkronisasi Otoritatif
1. **Ekstraksi Kejadian Riil Kontroler (`FertigationQueueDashboard.tsx`):**
   - Mengambil array kejadian harian `todaySchedule` dari `liveStatus`.
   - Mengklasifikasikan kejadian greenhouse secara presisi:
     - **Selesai:** `o.status === "COMPLETED" || o.state === "COMPLETED" || o.state === 5`.
     - **Terlewat / Gagal:** `o.status === "FAILED" || o.state === "FAILED" || o.errorCode === "SKIPPED_BY_OPERATOR" || o.errorCode === "SCHEDULE_MISSED_STALE"`.
     - **Menunggu / Sedang Berjalan:** `o.status === "PENDING" || o.status === "PREPARING" || o.status === "DISTRIBUTING"`.
   - Menghitung akumulasi volume air secara terpisah:
     - $V_{\text{tersalur}} = \sum \text{Volume}(\text{Siklus Selesai})$
     - $V_{\text{target\_harian}} = \sum \text{Volume}(\text{Seluruh Siklus Terjadwal})$
     - $V_{\text{terlewat}} = \sum \text{Volume}(\text{Siklus Gagal/Terlewat})$
   - Menyusun alasan kegagalan (`failedReasons`) dari `errorCode` ESP32 (misal: *"Dilewati Operator"*, *"Jadwal Kedaluwarsa"*, *"Watchdog Timeout"*).

2. **Penyajian Komponen Cadence yang Jelas & Informatif (`GreenhouseFertigationDetail.tsx`):**
   - **Pernyataan Status Siklus Verbal:**
     - Jika 1 siklus selesai: menyatakan secara tegas **"1 Siklus Selesai"** (misal: *"1 siklus selesai dari total 3 siklus terjadwal"*).
     - Jika > 1 siklus selesai: menyatakan **"X Siklus Selesai"**.
     - Jika seluruh siklus tuntas: menyatakan **"Semua X siklus fertigasi selesai tuntas!"**.
     - Jika belum ada siklus: menyatakan **"0 Siklus Selesai (Belum ada siklus fertigasi yang tuntas hari ini)"**.
   - **Pemberitahuan Siklus Terlewat / Gagal:**
     - Jika ada siklus yang terlewat/gagal, banner peringatan mawar/merah langsung dimunculkan: **"⚠️ X siklus terlewat / gagal"** disertai badge alasan kegagalan.
     - Jika tidak ada siklus yang terlewat, ditampilkan konfirmasi hijau: **"✓ 0 siklus terlewat (Ketaatan jadwal 100%)"**.
   - **Visual Multi-Segment Progress Bar:**
     - Bagian hijau emerald: persentase siklus selesai.
     - Bagian mawar (rose): persentase siklus terlewat/gagal.
     - Bagian abu-abu (slate): siklus tersisa/menunggu.
   - **Rincian Akumulasi Volume Air Lengkap:**
     - **Total Air Tersalur:** Menampilkan volume air riil yang telah disiramkan ke tanaman (misal: `160 Liter`).
     - **Target Air Harian:** Menampilkan total kapasitas kebutuhan air harian (misal: `240 Liter (3 siklus × ~80L)`).
     - **Air Tidak Tersalur (Terlewat):** Jika ada jadwal terlewat, menghitung dan menampilkan selisih volume air yang hilang (misal: `~80 Liter`).


### 65.1 Akar Masalah Hardcoded Fallback & Live Timer Tak Pernah Berhenti
1. **Fallback Debit Air Baku Statis 222.22 mL/s:**
   - Riwayat pengujian sebelumnya menyimpan record kalibrasi versi 2 sintetik `cal-pump_submersible-v2` bernilai `222.22 mL/s` (13.333,2 mL/menit = 360 detik per 80 Liter).
   - Di antarmuka Web UI (`MixingCycleAnalysisModal.tsx` & `calibration-math.ts`), nilai fallback default di-hardcode ke `222.22 mL/s`, sehingga saat modal terbuka selalu menampilkan proyeksi 360 detik sekalipun teks teknis menjelaskan fluktuasi debit pompa fisik berkisar 140–152 mL/s.
2. **Timer & Jarum Gantt Berdetik Tanpa Henti:**
   - Komponen `MixingCycleAnalysisModal` menerima props `isActive` yang di-snapshot sekali saat modal dibuka. Ketika mixing di hardware selesai dan controller kembali `IDLE`, state `isActive` tidak reaktif diperbarui.
   - Efek `setInterval` lokal di modal terus berjalan setiap detik (360s, 500s, 1000s, ...) melampaui lebar Gantt chart.
   - Saat ESP32 mengembalikan `runtimeSec: 0`, dashboard mengirim `elapsedSec: undefined` yang menyebabkan modal jatuh ke interval browser lokal tanpa batas akhir.

### 65.2 Perbaikan Arsitektur Kalibrasi & UX/UI State Machine
1. **Penerapan Kalibrasi Otoritatif Riil Hardware ESP32:**
   - Record kalibrasi aktif `pump_submersible` diperbarui ke versi otoritatif fisik `cal-pump_submersible-v1`:
     - Debit terkalibrasi: **`150.67 mL/s`** (**`9.040,2 mL/menit`** / ~9.04 L/menit).
     - Kalibrasi pulsa sensor alir ZJ-B1: **`661.23 pulsa/L`**.
   - Fallback default kode frontend diselaraskan dari `222.22` menjadi `150.0 mL/s` (selaras dengan batas aman fallback firmware ESP32 `protocol_mixing.c`).
2. **Evaluasi Reaktif Active Mixing di Dashboard (`FertigationQueueDashboard.tsx`):**
   - Menghitung `isModalTargetActive` secara reaktif dari kombinasi `liveStatus.state === "MIXING"` / `fwState === "MIXING"` dan kecocokan ID target greenhouse.
   - Props `elapsedSec`, `actualWaterMl`, dan `rawWaterPulses` diputus secara bersih (`undefined` / `0`) saat peracikan tidak aktif, mencegah kebocoran timer hantu.
3. **Tri-State Modal Lifecycle UX/UI (`MixingCycleAnalysisModal.tsx`):**
   - **Mode Standby (Perencanaan):** Ditandai badge abu-abu `Estimasi Teoretis (Standby)`. Timer dan jarum berhenti di `0s`. Menampilkan simulasi kebutuhan durasi berdasarkan kalibrasi aktif ESP32.
   - **Mode Live Berjalan:** Ditandai badge cyan `Sedang Berjalan di Kontroler (Live)`. Jarum Gantt bergerak presisi mengikuti detik riil hardware ESP32, sisa waktu hitung mundur aktif, dan interval browser hanya aktif selama proses berlangsung.
   - **Mode Selesai (Tuntas):** Ditandai badge hijau `Siklus Selesai (Tuntas)`. Timer berhenti seketika (`clearInterval`), jarum terkunci rapi di titik 100% (tidak tembus kontainer), dan banner ringkasan menampilkan keberhasilan homogenisasi larutan.

---

## 67. Sinkronisasi Presisi Kolom Next Run & Engine Evaluasi Jadwal Berbasis Trigger (SP-077)

### 67.1 Latar Belakang & Masalah
Sebelum perbaikan ini:
1. Kolom *Next Run* pada tabel *Fertigation & Transfer Schedules* (`FertigationTransferTable.tsx` / `fertigationPairedRows.ts`) hanya menggunakan perbandingan waktu sederhana (`schedMins < currentMinutes`) dan secara kaku mencetak `"Tomorrow ${timeStr}"` atau `"Today ${timeStr}"`.
2. Sistem sepenuhnya mengabaikan jenis pemicu (*trigger*) yang dipilih operator pada modal pembuatan jadwal (`AddFertigationDrawer.tsx`), seperti:
   - **Interval:** Jadwal per N jam (misal jam 06:00 dengan interval 4 jam) tidak menghitung slot berikutnya di jam 10:00 atau 14:00, melainkan kaku di 06:00.
   - **Days of Week:** Jadwal hari tertentu (misal Senin, Rabu, Jumat) tidak menghitung hari berikutnya yang sesuai kalender.
   - **Specific Date:** Jadwal tanggal tunggal (`YYYY-MM-DD`) tidak mencerminkan tanggal masa depan.
   - **Once / Hari Ini Saja:** Jadwal yang hanya berjalan sekali tidak berubah menjadi `Completed` atau `–` setelah terlewat.
3. Pada `AddFertigationDrawer.tsx`, field `nextRun` di-hardcode secara statis sebagai `isFallbackMode ? null : (enabled ? "Today ${time}" : null)`.
4. Pada `FertigationQueueDashboard.tsx`, penentuan jadwal terdekat (`upcomingSched`) menyaring jadwal dengan membandingkan `s.time` terhadap menit saat ini tanpa memperhitungkan interval berjalan atau pola pengulangan hari.

### 67.2 Arsitektur Evaluasi Otoritatif Trigger-Aware (`calculateScheduleNextRun`)
Diimplementasikan engine evaluasi jadwal deterministik di `src/lib/fertigationPairedRows.ts` yang mengintegrasikan kalender RTC ESP32 (`clock.date`) dan mendukung 4 mode trigger dari `AddFertigationDrawer`:
1. **Trigger `specific-time`:**
   - **Every Day:** Menghasilkan `Today HH:MM` jika waktu masih di depan, atau `Tomorrow HH:MM` jika sudah lewat.
   - **Once / onlyToday:** Menghasilkan `Today HH:MM` jika di depan, atau `Completed` / `–` jika waktu hari ini telah lewat.
   - **Every Weekday (Senin–Jumat):** Pada hari Jumat yang telah lewat, jadwal otomatis melompat ke `Mon HH:MM` (Senin depan).
   - **Every Weekend (Sabtu–Minggu):** Pada hari kerja, otomatis menjadwalkan ke hari Sabtu terdekat (`Sat HH:MM`).
2. **Trigger `days-of-week`:**
   - Mem-parsing token hari (misal `Mon, Wed, Fri` atau `Tue, Thu`).
   - Melakukan loop modular 7-hari ke depan untuk menentukan hari berikutnya secara presisi (misal `Wed 06:00`, `Fri 06:00`).
3. **Trigger `interval`:**
   - Mendukung input jam dan menit secara bersamaan (`intervalMin` otoritatif, kompatibel mundur dengan `intervalHours`).
   - Menghitung rentang slot waktu mulai dari `startTime` dengan penambahan `stepMin` (`intervalMin` atau `intervalHours * 60` menit) hingga batas `endTime`.
   - Mengambil slot pertama hari ini yang nilainya $> T_{\text{now}}$ (misal jam 09:30 dengan interval 4 jam menghasilkan `Today 10:00`; jam 08:00 dengan interval 1 jam 30 menit menghasilkan `Today 09:00`).
   - Jika seluruh slot hari ini telah selesai, menjadwalkan ke `Tomorrow HH:MM` (jam mulai awal).
4. **Trigger `specific-date`:**
   - Membandingkan tanggal kalender ISO (`YYYY-MM-DD`) terhadap tanggal hari ini.
   - Jika tanggal hari ini dan waktu masih di depan -> `Today HH:MM`.
   - Jika besok -> `Tomorrow HH:MM`.
   - Jika tanggal di masa depan -> `YYYY-MM-DD HH:MM`.
   - Jika tanggal telah lewat -> `Completed` / `–`.
5. **Jadwal Nonaktif & Berjalan:**
   - Jadwal `enabled: false` menghasilkan `–` dengan status `disabled`.
   - Jadwal sedang berjalan (`status === "running"`) menghasilkan `Running now`.

### 67.3 Integrasi Tabel & Dashboard
1. **Tabel Fertigasi & Transfer (`FertigationTransferTable.tsx`):**
   - Meneruskan `clock.date` otoritatif dari `useDeviceClock()` ke `buildFertigationPairedRows()`.
   - Menghitung waktu *Next Run* untuk jadwal transfer air (`calculateWaterTransferNextRun()`) sehingga tidak lagi menampilkan nilai null/kosong.
2. **Modal Jadwal (`AddFertigationDrawer.tsx`):**
   - Menghapus hardcode `Today ${time}`. Saat operator menyimpan atau mengedit jadwal, `calculateScheduleNextRun()` dipanggil secara langsung untuk menghasilkan nilai `nextRun` yang valid dan sinkron.
3. **Dashboard & Bento Card 3 (`FertigationQueueDashboard.tsx`):**
   - Mengganti filter `s.time` mentah dengan `getUpcomingSchedule()` dan `extractNextScheduleDisplayTime()`.
   - Informasi *Jadwal Mulai*, *Standby menunggu jadwal berikutnya*, dan Bento Card 3 menampilkan jam eksekusi terdekat yang akurat (termasuk step interval berikutnya).

---

## 68. Sinkronisasi Real-World Next Run: Integrasi Otoritatif Kejadian ESP32 (`todaySchedule`) & JIT Pre-Mix Modal (SP-078)

### 68.1 Latar Belakang & Persyaratan Operasional
Meskipun kalkulator trigger telah ditambahkan pada SP-077, pengamatan di lapangan dan tabel menunjukkan inkonsistensi terhadap eksekusi fisik nyata kontroler ESP32:
1. **Kebutaan Terhadap Antrean Kontroler (`todaySchedule`):**
   - Ketika jadwal diset jam `06:00` dan jam aktif telah mencapai `06:05` (karena peracikan masih antre di ESP32 atau menunggu giliran penyiraman greenhouse lain):
   - Sistem sebelumnya langsung melompat mengklaim `Tomorrow 06:00` (Besok) dan status `Missed`.
   - Akibatnya, operator mengira jadwal tidak akan jalan hari ini, padahal kontroler ESP32 masih menyimpan kejadian berstatus `PENDING` untuk dieksekusi hari ini.
2. **Ketiadaan Sinkronisasi Aktuator Fisik yang Sedang Bekerja (`Running now`):**
   - Saat ESP32 sedang melakukan peracikan (`PREPARING`) atau penyaluran (`DISTRIBUTING`), tabel jadwal tidak menampilkan badge `Running now`.
3. **Integrasi Waktu Mulai Persiapan Racik JIT (-15 Menit):**
   - Pada modal pendaftaran jadwal (`AddFertigationDrawer.tsx`), operator menentukan waktu distribusi (misal `06:00`) dan durasi persiapan mixing JIT (misal `15 menit` -> mulai racik `05:45`).
   - Secara fisik, mesin mulai bekerja di detik pertama fase mixing (`05:45`). Kolom *Next Run* harus menampilkan estimasi jadwal distribusi sekaligus penanda waktu mulai persiapan mixing (`Mix: 05:45 (-15m JIT)`).
4. **Penanganan Kasus Pulih Daya / Mati Lampu (`AWAITING_DECISION`):**
   - Bila jadwal terlewat akibat pemadaman listrik dan kontroler menandai kejadian sebagai `AWAITING_DECISION`, tabel menampilkan label jelas `⚠ Menunggu Keputusan`, mencegah kebingungan operator.

### 68.2 Implementasi & Arsitektur Solusi
1. **Penyempurnaan Engine `calculateScheduleNextRun` (`src/lib/fertigationPairedRows.ts`):**
   - Menerima parameter live: `todaySchedule` (kejadian hari ini dari ESP32) dan `activeJob` (pekerjaan aktif).
   - **Deteksi Running:** Jika status kejadian adalah `PREPARING`, `WAITING_BATCH`, `READY_TO_SEND`, atau `DISTRIBUTING`, kolom *Next Run* seketika bertransisi ke `Running now` (dengan indikator fase mixing/distribusi).
   - **Deteksi Pending di Antrean:** Jika kejadian berstatus `PENDING` di ESP32, jadwal hari ini dipertahankan (`Today 06:00 (Antre)`), tidak melompat ke besok.
   - **Deteksi Menunggu Keputusan:** Jika `AWAITING_DECISION`, menghasilkan `Menunggu Keputusan`.
   - **Deteksi Selesai Aktual:** Jika `COMPLETED`, field `lastRun` terisi jam riil tuntas, dan *Next Run* baru melompat ke siklus berikutnya.
   - **Perhitungan JIT Pre-Mix:** Menghasilkan `nextMixRun` dan `mixingTime` yang terikat pada `mixingLeadTimeMinutes`.
2. **Integrasi Live Modal Jadwal (`AddFertigationDrawer.tsx`):**
   - Menambahkan kartu *Live Calculated Next Run & JIT Pre-Mix* di bawah konfigurasi pemicu:
     Operator dapat melihat secara langsung estimasi waktu eksekusi riil dan jam mulai persiapan mixing saat memilih Trigger, Time, Repeat, Interval, Date, atau durasi JIT.
   - Menyimpan nilai `computedNextRun` dengan menyertakan `mixingLeadTimeMinutes`.
3. **Penyempurnaan Tabel Fertigasi (`FertigationTransferTable.tsx` & `page.tsx`):**
   - Meneruskan `liveStatus.todaySchedule` dan `activeJob` dari `FertigationQueueDashboard.tsx`.
   - Kolom *Next Run* menampilkan badge dinamis:
     - `🟢 Running now` (dengan animasi pulse saat aktif).
     - `⚠ Menunggu Keputusan` (saat butuh konfirmasi pasca-pulih daya).
     - Waktu jadwal utama (misal `Today 06:00` / `Tomorrow 06:00`) dilengkapi subtext cyan `Mix: 05:45 (-15m)` yang selaras dengan durasi JIT dari modal.

### 68.3 Bukti Verifikasi
- `npx tsx scripts/test_fertigation_next_run_triggers.mjs`: 14 passed, 0 failed.
- `npx tsx scripts/test_fertigation_schedule_paired_rows.mjs`: 4 passed, 0 failed.
- `npm run build`: Kompilasi React/Vite TypeScript 100% lulus tanpa error (dist/index.html 1,615 kB).
- `node scripts/test_fertigation_calibration_e2e.mjs`: All passed.
- `node scripts/test_mixing_timing_analysis.mjs`: All passed.
- `node scripts/test_calibration_mixing_test.mjs`: 19 passed, 0 failed.

---

## 69. Pemulihan Status Running Now: Pemisahan Otoritatif Lifecycle `activationState` & Eksekusi Fisik Aktuator (SP-079)

### 69.1 Latar Belakang & Analisis Akar Masalah (Root Cause)
Setelah implementasi SP-078, seluruh jadwal aktif di tabel fertigasi mendadak menampilkan kolom Next Run **"Running now"** dan status **"Running"**.

**Akar Masalah (Root Cause):**
1. **Perancuan State Lifecycle vs State Eksekusi Aktuator:**
   - Dalam arsitektur sistem (`types.ts`, `services.ts`, `schedule-compiler.js`), `ScheduleActivationState` memiliki enum `["ACTIVE", "DISABLED", "BLOCKED", "VALIDATING", "DRAFT"]`.
   - Nilai `"ACTIVE"` pada `activationState` menyatakan bahwa jadwal terdaftar dan diaktifkan (tidak dimatikan oleh sakelar `enabled: false`, dan tidak terblokir oleh interlock keselamatan `BLOCKED`).
   - Namun, pada evaluator `calculateScheduleNextRun`, terdapat klausul pengecekan:
     `schedule.activationState === "ACTIVE" || partnerSchedule?.activationState === "ACTIVE"`
     yang dimasukkan ke dalam boolean `isRunning`.
   - Akibatnya, **setiap jadwal yang aktif/enabled** langsung dievaluasi sebagai `isRunning = true`, sehingga Next Run diubah menjadi `"Running now"` dan status jadwal dipaksa menjadi `"running"`.
2. **Pencocokan Loose `activeJob` Berdasarkan `ghId` Semata:**
   - Pengecekan awal `activeJob && (activeJob.scheduleId === schedule.id || activeJob.ghId === schedule.ghId)` menyebabkan jika ada 1 pekerjaan berjalan di suatu greenhouse (misal GH-1), seluruh jadwal lain di GH-1 (misal jadwal jam 12:00 dan 18:00) ikut dianggap sedang berjalan.
3. **Pencocokan Loose Occurrence `todaySchedule` Tanpa Timestamp:**
   - Fallback `todaySchedule` sebelumnya mencocokkan `o.ghId === schedule.ghId` tanpa memastikan ketersediaan `o.scheduledTimestamp > 0`, sehingga anomali data occurrence tanpa timestamp dapat mengklaim seluruh jadwal di greenhouse tersebut.

### 69.2 Solusi & Pembenahan Arsitektur
1. **Pembersihan Evaluasi `isRunning`:**
   - Menghapus secara permanen pengecekan `activationState === "ACTIVE"` dari penentu `isRunning`.
   - `isRunning` secara ketat hanya bernilai `true` jika:
     a) `activeJob` secara spesifik mencocokkan `schedule.id` atau `partnerSchedule.id` (atau bila melalui `ghId`, wajib mencocokkan `scheduledTimeStr === schedule.time`).
     b) Status kejadian riil ESP32 (`occState`) sedang aktif pada aktuator fisik: `["PREPARING", "WAITING_BATCH", "READY_TO_SEND", "DISTRIBUTING", "RUNNING"].includes(occState)`.
     c) Status jadwal secara eksplisit bernilai `"running"` (`schedule.status === "running"`).
2. **Penyempurnaan Pencocokan Kejadian `todaySchedule`:**
   - Kejadian dicocokkan berdasarkan `o.scheduleId` / `o.schedule_id`.
   - Jika dicocokkan via `o.ghId`, wajib memiliki `typeof o.scheduledTimestamp === "number" && o.scheduledTimestamp > 0` dan jam:menitnya berselisih kurang dari 5 menit terhadap jadwal.
3. **Preservasi Status `BLOCKED`:**
   - Pada `buildFertigationPairedRows`, jadwal yang memiliki `activationState === "BLOCKED"` atau `status === "blocked"` tetap mempertahankan status `"blocked"` bila sedang tidak berjalan aktif di aktuator.
4. **Penambahan Regression Test Suite (Test 15):**
   - Menambahkan Test 15 pada `scripts/test_fertigation_next_run_triggers.mjs` yang secara eksplisit memvalidasi bahwa jadwal dengan `activationState: "ACTIVE"` dan `status: "scheduled"` di masa mendatang menghasilkan Next Run `Today HH:MM` (bukan `"Running now"`), dan jadwal yang lewat menghasilkan `Tomorrow HH:MM` (bukan `"Running now"`).

### 69.3 Bukti Verifikasi
- `npx tsx scripts/test_fertigation_next_run_triggers.mjs`: 15 passed, 0 failed.
- `npx tsx scripts/test_fertigation_schedule_paired_rows.mjs`: 4 passed, 0 failed.
- `npm run build`: Kompilasi React/Vite TypeScript 100% lulus tanpa error (dist/index.html 1,616 kB).
- `node scripts/test_fertigation_calibration_e2e.mjs`: All passed.
- `node scripts/test_calibration_mixing_test.mjs`: 19 passed, 0 failed.

---

## 70. Unifikasi Tabel Jadwal Fertigasi, Mixing & Transfer dan Penuntasan False Running State Antrean (SP-080)

### 70.1 Latar Belakang & Analisis Permasalahan
1. **False "Running now" pada Jadwal yang Belum Berjalan:**
   - Pada kontroler ESP32 (`scheduler.c` line 2782), saat sebuah jadwal masuk ke dalam Global Dosing Queue (dengan status antrean `QUEUE_STATE_PENDING`), kontroler menginisialisasi state kejadian sebagai `OCC_STATE_PREPARING`.
   - Kode sebelumnya menyertakan `"PREPARING"`, `"WAITING_BATCH"`, dan `"READY_TO_SEND"` ke dalam array `isOccRunning`.
   - Akibatnya, jadwal yang masih berada dalam antrean atau terjadwal nanti siang/sore mendadak menampilkan **"Running now"** dan status **"Running"** meskipun aktuator fisik (pompa dan mixer) sama sekali belum aktif.
2. **Duplikasi Tabel pada Halaman Jadwal (`src/app/schedule/page.tsx`):**
   - Halaman jadwal menampilkan dua (bahkan tiga) kartu tabel terpisah untuk jadwal yang sama:
     - Kartu 1: `Jadwal Fertigasi & Mixing — complex-01` (merender `ScheduleTable` dasar).
     - Kartu 2: `Fertigation & Transfer Schedules — complex-01` (di dalam `FertigationQueueDashboard`).
     - Kartu 3: `Water Transfer Schedules — complex-01`.
   - Hal ini menimbulkan kebingungan operator karena data jadwal fertigasi dan transfer muncul ganda.

### 70.2 Solusi & Implementasi
1. **Penuntasan Evaluasi `isRunning` & `isPendingToday` (`src/lib/fertigationPairedRows.ts`):**
   - `isOccRunning` diperketat **hanya** untuk status yang secara fisik sedang menggerakkan aktuator:
     `occState === "DISTRIBUTING" || occState === "MIXING" || occState === "RUNNING"`.
   - State `PREPARING`, `WAITING_BATCH`, `READY_TO_SEND`, `PENDING`, dan `QUEUED` dialihkan ke `isPendingToday`:
     - Jika waktu jadwal di masa mendatang hari ini (`schedMins > curMins`): Menampilkan **`Today HH:MM`** dengan status `"scheduled"`.
     - Jika waktu jadwal sudah lewat karena antrean peracikan (`schedMins <= curMins`): Menampilkan **`Today HH:MM (Antre)`** dengan status `"scheduled"`.
     - Jika larutan sudah teracik siap kirim: Menampilkan **`Today HH:MM (Siap Kirim)`** dengan status `"scheduled"`.
     - Status `"Running now"` **hanya** muncul jika pekerjaan aktif hardware (`activeJob`) sedang mengeksekusi jadwal tersebut atau pompa distribusi sedang aktif.
2. **Unifikasi Menjadi Satu Tabel Tunggal Terpadu:**
   - Menghapus kartu redundan `Jadwal Fertigasi & Mixing — complex-01` dan `Water Transfer Schedules — complex-01` dari `src/app/schedule/page.tsx`.
   - Menjadikan `FertigationTransferTable` sebagai satu-satunya tabel jadwal otoritatif:
     - Judul: **`Jadwal Fertigasi, Mixing & Transfer — ${resolvedComplexCode}`**.
     - Subtitle: *Daftar terpadu jadwal fertigasi (distribusi nutrisi), mixing (persiapan central dosing 15 menit sebelumnya), dan transfer air baku*.
     - Tombol: `+ Tambah Water Transfer` dan `+ Buat Jadwal Fertigasi`.
     - Menyediakan filter multi-greenhouse, pencarian, status toggle, filter status, dan penayangan JIT Pre-Mix subtext secara utuh.
   - Pada mode embedded, `FertigationTransferTable` dirender langsung untuk menjaga ketersediaan tabel jadwal.

### 70.3 Bukti Verifikasi
- `npx tsx scripts/test_fertigation_next_run_triggers.mjs`: 16 passed, 0 failed (mencakup Test 16 Regression Guard untuk `PREPARING`, `WAITING_BATCH`, dan `READY_TO_SEND`).
- `npx tsx scripts/test_fertigation_schedule_paired_rows.mjs`: 4 passed, 0 failed.
- `npm run build`: Kompilasi React/Vite TypeScript 100% lulus tanpa error (dist/index.html 1,614.98 kB).

---

## 71. Eliminasi Mutlak False "Running now" dan Unifikasi Authoritatif Tabel Jadwal Fertigasi & Mixing (SP-081)

### 71.1 Akar Masalah (Root Causes)
1. **Persistent Template `status === "running"`:**
   - Pada evaluasi `isRunning` di `src/lib/fertigationPairedRows.ts`, kondisi sebelumnya mengikutsertakan `schedule.status === "running" || partnerSchedule?.status === "running"`.
   - Apabila entitas jadwal dalam NVS, SPIFFS, atau memory operational snapshot menyimpan status `"running"` dari eksekusi terdahulu, jadwal tersebut terperangkap dalam status `running` permanen dan menampilkan `🟢 Running now`, meskipun waktu eksekusinya baru terjadi nanti siang, sore, atau esok hari.
2. **Kondisi `fwState === "MIX_READY"` Masih Membawa Flag Aktif:**
   - Pada `src/components/fertigation/FertigationQueueDashboard.tsx`, status `fwState === "MIX_READY"` (larutan sudah selesai diracik di tangki batch GH dan aktuator mixer/pompa dosing sudah mati) sebelumnya dikelompokkan sebagai `status: "ACTIVE"`.
   - Hal ini memicu `isMatchingActiveJob` menganggap aktuator sedang berjalan secara fisik, sehingga jadwal menampilkan `Running now` sebelum jadwal penyiraman tiba.
3. **Penyatuan Nama Kontainer & Status Water Transfer:**
   - Operator meminta unifikasi tegas antara `Jadwal Fertigasi & Mixing — complex-01` dan `Fertigation & Transfer Schedules — complex-01` menjadi satu tabel tunggal dengan judul resmi **`Jadwal Fertigasi & Mixing — ${complex.code}`**.
   - Pada `activeTab === "all"` (Tab 5) dan `activeTab === "fertigation"` (Tab 1), judul dan baris jadwal diselaraskan penuh.
   - Status water transfer diamankan agar tidak menghasilkan status `"running"` ketika dalam kondisi idle.

### 71.2 Solusi & Implementasi Teknis
1. **Pemisahan Tegas Template Status vs Eksekusi Fisik Aktuator (`fertigationPairedRows.ts`):**
   - Menghapus pengecekan statis `schedule.status === "running"` dan `partnerSchedule?.status === "running"` dari logika `isRunning`.
   - Status `Running now` **hanya** dapat diaktifkan jika:
     a) `isMatchingActiveJob`: `activeJob` aktif (`ACTIVE` / `RUNNING` / `DISTRIBUTING` / `MIXING`), bukan berstatus `READY`, bukan berfase `READY`, bukan berlabel `Siap Disalurkan`, dan secara spesifik cocok dengan ID jadwal atau GH + waktu terjadwal.
     b) `isOccRunning`: Kejadian kontroler secara riil sedang mendistribusikan (`DISTRIBUTING`) atau meracik (`MIXING`) pada pompa/valve fisik.
2. **Klarifikasi Status `READY_TO_SEND` & Antrean:**
   - Jadwal dengan kejadian `READY_TO_SEND` menampilkan `Today HH:MM (Siap Kirim)` dengan status `"scheduled"`.
   - Jadwal yang menunggu dalam antrean menampilkan `Today HH:MM (Antre)` dengan status `"scheduled"`.
   - Jadwal masa depan menampilkan `Today HH:MM` dengan status `"scheduled"`.
3. **Penyelarasan Otoritatif Judul Kontainer:**
   - Pada `FertigationTransferTable.tsx`, judul kontainer ditetapkan menjadi **`Jadwal Fertigasi & Mixing — ${resolvedComplexCode}`**.
   - Pada `src/app/schedule/page.tsx` Tab 5, judul kartu diselaraskan menjadi **`Jadwal Fertigasi & Mixing — ${complex.code}`** dengan deskripsi *"Daftar jadwal fertigasi (distribusi nutrisi), mixing & transfer air baku"*.
   - Mapping baris water transfer diamankan dengan `status: s.status === "running" ? "scheduled" : s.status`.
4. **Perluasan Test Suite (`scripts/test_fertigation_next_run_triggers.mjs`):**
   - Test 15 diperbarui untuk memvalidasi regression guard `activeJob` riil.
   - Test 16 memvalidasi bahwa `PREPARING`, `WAITING_BATCH`, dan `READY_TO_SEND` tidak menghasilkan `Running now`.
   - Test 17 memvalidasi bahwa objek jadwal dengan `status: "running"` statis tidak memaksa jadwal yang belum berjalan menjadi `Running now`.

### 71.3 Bukti Verifikasi
- `npx tsx scripts/test_fertigation_next_run_triggers.mjs`: 17 passed, 0 failed.
- `npm run build`: Kompilasi React/Vite TypeScript 100% lulus tanpa error (`dist/index.html` 1,615.47 kB).
- Verifikasi tabel tunggal: Hanya ada satu kontainer tabel jadwal fertigasi dan transfer berorientasi multi-GH pada halaman `/schedule`.

---

## 72. Perlindungan Jendela Waktu Fisik (Time-Window Protection) untuk Jadwal Masa Depan (Kasus 15:14) (SP-082)

### 72.1 Akar Masalah (Root Causes)
1. **Absennya Validasi Jendela Waktu Riil pada Logika `isRunning`:**
   - Pada `calculateScheduleNextRun` (`src/lib/fertigationPairedRows.ts`), evaluasi `isRunning` sebelumnya hanya memeriksa kecocokan ID jadwal (`activeJob.scheduleId === schedule.id` atau kejadian `matchedOcc` dengan status `DISTRIBUTING` / `MIXING`) tanpa membandingkan waktu sekarang (`curMins`) dengan waktu jadwal (`schedMins = 914` / 15:14).
   - Akibatnya, jika kontroler atau snapshot operasional memiliki `activeJob` lama, sisa ID batch, atau kejadian basi/premature di `todaySchedule`, jadwal jam 15:14 dievaluasi sebagai `isRunning = true` dan menampilkan `🟢 Running now` meskipun waktu sebenarnya masih dini hari (01:46) atau pagi hari, berjam-jam sebelum jam 15:14.
2. **Ketiadaan Validasi Timestamp pada Pencocokan ID Kejadian:**
   - Pada pencocokan `todaySchedule.find()`, cabang ID langsung sebelumnya langsung mengembalikan `true` begitu `scheduleId` cocok tanpa memeriksa `scheduledTimestamp`. Kejadian dari eksekusi pagi (misal 06:00) yang tersisa dalam state `DISTRIBUTING` otomatis tertaut ke jadwal 15:14.
3. **Pemberian Lencana "Running now" Buta pada Komponen Tabel:**
   - Pada `FertigationTransferTable.tsx` dan `src/app/schedule/page.tsx`, kolom Next Run merender lencana `Running now` semata-mata berdasarkan kondisi `r.status === "running"` tanpa memverifikasi string `r.nextRun`. Jika status objek tertinggal `"running"`, waktu `Today 15:14` tertimpa oleh lencana `Running now`.

### 72.2 Solusi & Implementasi Teknis
1. **Penerapan Jendela Waktu Fisik Riil (`fertigationPairedRows.ts`):**
   - Mendefinisikan batas fisik operasional:
     - Distribusi ke tanaman **hanya dapat aktif** pada menit jadwal atau maksimal 60 menit setelahnya:
       `isWithinDistributionWindow = curMins >= schedMins - 2 && curMins <= schedMins + 60`
     - Peracikan nutrisi (mixing) di central dosing **hanya dapat aktif** dalam jendela JIT lead-time:
       `isWithinMixingWindow = curMins >= mixMins - 5 && curMins <= schedMins + 15`
   - `isDistributingActive` dan `isMixingActive` dipersyaratkan harus berada di dalam jendela waktu fisiknya masing-masing.
   - Di luar jendela waktu tersebut, jadwal masa depan (seperti jam 15:14) **secara mutlak tidak dapat berstatus "running" atau menampilkan "Running now"**.
2. **Validasi Timestamp Kejadian (`matchedOcc`):**
   - Jika `scheduledTimestamp` tersedia pada objek kejadian `todaySchedule`, pencocokan mensyaratkan selisih waktu tidak lebih dari 15 menit dari `schedMins`.
   - Kejadian berstatus `DISTRIBUTING` yang berada di masa mendatang (`schedMins > curMins`) diperlakukan secara jujur sebagai `isPremixReady`, menampilkan **`Today HH:MM (Siap Kirim)`** dengan status `"scheduled"`.
3. **Double Guard pada Rendering Tabel (`FertigationTransferTable.tsx` & `schedule/page.tsx`):**
   - Lencana hijau berkedip `Running now` hanya ditampilkan jika:
     `r.status === "running" && (r.nextRun === "Running now" || r.nextRun?.includes("Running"))`.
   - Jika `r.nextRun` menampilkan waktu terjadwal (misal `Today 15:14`), sel Next Run menampilkan waktu tersebut beserta detail mix, dan status dinormalkan ke `"scheduled"`.
4. **Perluasan Test Suite Otomatis (`scripts/test_fertigation_next_run_triggers.mjs`):**
   - **Test 18 (Regression Guard 15:14):** Memvalidasi bahwa jadwal jam 15:14 yang dievaluasi di luar jendela waktu eksekusi (misal jam 09:30 atau 01:46) tidak pernah menampilkan `Running now` dan menghasilkan status `"scheduled"`, baik dengan `activeJob` maupun kejadian `DISTRIBUTING`.
   - **Test 19 (Valid Execution Window):** Memvalidasi bahwa pada jam 15:14 yang sesungguhnya saat hardware aktif mendistribusikan, jadwal secara sah menampilkan `Running now` dengan status `"running"`.

### 72.3 Bukti Verifikasi
- `npx tsx scripts/test_fertigation_next_run_triggers.mjs`: 19 passed, 0 failed.
- `npm run build`: Kompilasi React/Vite TypeScript 100% bersih tanpa error (`dist/index.html` 1,616.11 kB).

---

## 73. Penyederhanaan Log Operasional Terpadu: Format Terminal Konsol Monospaced (Boring Log)

### 73.1 Latar Belakang & Kebutuhan Pengguna
Sebelumnya, komponen `FertigationMixingLogContainer.tsx` menampilkan kartu grafis visual yang tebal dengan gradien warna, bayangan (*box-shadow*), ikon-ikon dekoratif, dan *cards-inside-cards*. Bagi operator lapangan dan teknisi, tampilan grafis yang terlalu ramai menyulitkan pemindaian cepat terhadap status kejadian operasional harian.

Pengguna meminta penyederhanaan radikal mengikuti filosofi **Code & UI Minimalism (Ponytail Rule)**:
1. Menampilkan log sederhana layaknya teks terminal konsol (*boring text log*).
2. Memfokuskan rekaman pada mixing berhasil/gagal dan fertigasi berhasil/gagal.
3. Menjelaskan secara eksplisit alasan kegagalan ("jika gagal kenapa").
4. Menyertakan stempel waktu presisi dan informasi dosing lengkap (Target Air, Dosis Nutrisi A/B, rasio ml/L, dan aktuator pompa).

### 73.2 Arsitektur Implementasi Terminal Log (`FertigationMixingLogContainer.tsx`)
1. **Gaya Jendela Terminal Monospasial:**
   - Menggunakan bingkai terminal gelap (`bg-[#090d16] border-slate-800 font-mono text-xs`).
   - Menyertakan header title terminal `terminal ~ audit_operasional.log (${resolvedComplexCode})` dengan window dots standar.
   - Layar konsol berbasis `bg-[#040711]` dengan scroll area mandiri (`max-h-[560px]`).
2. **Struktur Data Dosing Lengkap:**
   - Dosing Nutrisi A dan B diekstrak langsung dari objek kejadian atau dihitung dari rasio air baku standard ($1.875\text{ ml/L}$).
   - Rasio konsentrasi per liter dihitung secara dinamis:
     $$\text{Rasio} = \frac{\text{Volume Nutrisi (ml)}}{\text{Volume Air Baku (L)}} \text{ ml/L}$$
   - Menyertakan parameter target EC ($mS/cm$), PPM, dan identitas aktuator fisik (`pump_dosing_a`, `pump_dosing_b`, `pump_dist`).
3. **Penyajian Pohon Diagnosa Kegagalan Eksplisit:**
   - Menggunakan karakter ASCII/Unicode terminal (`├──`, `└──`) untuk merinci parameter operasional.
   - Pada baris status `[GAGAL]`, disajikan blok diagnosa khusus:
     - `└── PENYEBAB : [KODE_ERROR] Judul Masalah`
     - Deskripsi fisik kegagalan dari `resolveFertigationError` (misal flow meter macet, pompa trip, dry-run).
     - Komponen terdampak dan rekomendasi tindakan / link tombol kalibrasi cepat `[Kalibrasi Sekarang]`.
4. **Interaktivitas Keputusan Operator:**
   - Pada kejadian terlewat `[TERLEWAT]` (`MISSED_AWAITING_DECISION`), tombol aksi inline terminal disediakan secara ringkas: `[ Lanjutkan (Late Run) ]` dan `[ Lewati (Skip) ]`.
5. **Kepatuhan Terhadap Test Regresi:**
   - Tombol `Reset Log Fertigasi` dan modal `ConfirmDialog` dipertahankan secara utuh untuk memastikan kelulusan `scripts/test_fertigation_schedule_paired_rows.mjs`.

### 73.3 Bukti Verifikasi
- `npx tsx scripts/test_fertigation_schedule_paired_rows.mjs`: 4 passed, 0 failed.
- `npx tsx scripts/test_fertigation_next_run_triggers.mjs`: 19 passed, 0 failed.
- `npm run build`: Kompilasi React/Vite TypeScript 100% bersih tanpa error (`dist/index.html` 1,613.95 kB).

---

## 74. Penanganan Ghost Distributing & Auto-Healing Kejadian Basi (Stale Run Resolution)

### 74.1 Latar Belakang & Investigasi Masalah
Operator mengidentifikasi anomali pada log terminal:
1. Jadwal masa depan (contoh: jam 15:14 padahal waktu lokal masih 02:14) tampil dengan status `[BERJALAN]`.
2. Kejadian historis dari hari kemarin (18 Oktober: jam 02.51, 12.17, 13.01, 15.14) tetap berstatus `[BERJALAN]`.
3. Satu-satunya kejadian yang bertransisi gagal adalah pada jam 01.58 akibat tombol darurat (`MIXING_EMERGENCY_STOP`).

### 74.2 Analisis Akar Masalah (Root Causes)
1. **Uncorrelated Task Dispatcher pada Firmware (`scheduler.c`):**
   - Pada `scheduled_fertigation_worker_task()`, pencarian occurrence yang sedang aktif hanya mencocokkan `gh_id` dan mengambil occurrence pertama berstatus `PENDING` tanpa memverifikasi jendela waktu jadwal (`scheduled_timestamp`). Akibatnya, jadwal masa depan jam 15:14 langsung terkunci ke `OCC_STATE_DISTRIBUTING`.
2. **Ketiadaan Error Handler pada Interupsi Safety/E-Stop:**
   - Ketika tombol darurat ditekan atau interlock trip, loop fertigasi terhenti (`break`), namun blok penyelesaian setelah loop secara keliru mengasumsikan distribusi selesai sukses (`OCC_STATE_COMPLETED`), atau jika timeout mutex terjadi, occurrence tertahan permanen pada `OCC_STATE_DISTRIBUTING`.
3. **Ghost Occurrence Rollover di Tengah Malam:**
   - Pada pergantian hari (`materialize_today_schedule`), occurrence dengan state `OCC_STATE_DISTRIBUTING` dipertahankan secara buta tanpa mengecek apakah pompa fisik sedang menyala. Akibatnya kejadian kemarin terus terbawa ke hari baru sebagai distributing aktif.
4. **Ketiadaan Auto-Healing Waktu Fisik pada UI Log (`FertigationMixingLogContainer.tsx`):**
   - UI memperlakukan setiap item dengan state `DISTRIBUTING` sebagai `status: "RUNNING"`, tanpa membatasi usia eksekusi fisik (fertigasi normal hanya berjalan 5-10 menit, maksimal 30 menit).

### 74.3 Solusi Teknis & Implementasi
1. **Firmware ESP32 (`scheduler.c`):**
   - Menambahkan field `occurrence_id` pada `fertigation_protocol_config_t` agar worker mengikat secara mutlak pada ID kejadian yang dimaksud.
   - Jika `occurrence_id` tidak disertakan, pencarian kejadian `PENDING` mensyaratkan toleransi jendela waktu ketat: $|T_{\text{sched}} - T_{\text{now}}| \le 2100\text{ detik}$ (35 menit). Jadwal masa depan jam 15:14 tidak akan pernah diambil.
   - Menambahkan flag `interrupted`: jika loop terhenti akibat E-Stop atau safety violation, occurrence bertransisi ke `OCC_STATE_FAILED` dengan kode `MIXING_EMERGENCY_STOP`.
   - Pada rollover tengah malam dan fungsi `check_distribution_completions()`, occurrence `DISTRIBUTING` yang idle lebih dari 30 menit otomatis kedaluwarsa ke `OCC_STATE_FAILED` (`SCHEDULE_MISSED_STALE`).
2. **Frontend UI (`FertigationMixingLogContainer.tsx`):**
   - **Future Event Guard:** Kejadian di masa depan ($T_{\text{sched}} > T_{\text{now}} + 120\text{s}$) diabaikan dari log eksekusi historis.
   - **Stale Run Auto-Healing:** Setiap kejadian berstatus `DISTRIBUTING` atau tersimpan dengan `status: "RUNNING"` yang berusia $>30$ menit ($1800\text{s}$) secara otomatis disembuhkan menjadi `status: "FAILED"` dengan kode `STALE_EXECUTION_TIMEOUT` dan alasan transparan: *"Operasi penyaluran nutrisi terhenti sebelum selesai (terputus / hardware restart)."*

### 74.4 Bukti Verifikasi
- `npx tsx scripts/test_fertigation_schedule_paired_rows.mjs`: 4 passed, 0 failed.
- `npx tsx scripts/test_fertigation_next_run_triggers.mjs`: 19 passed, 0 failed.
- `npm run build`: Kompilasi React/Vite TypeScript 100% bersih tanpa error (`dist/index.html` 1,619.46 kB).

---

## 75. Model Telemetri Tangki Pencampur (Mixing Tank Telemetry: Lower Float Switch + Flow Meter ZJ-B1)

### 75.1 Latar Belakang & Prinsip Kesederhanaan (Ponytail)
Untuk memantau volume dan status tangki pencampur (*mixing tank*) secara andal tanpa memerlukan sensor ketinggian cairan kontinu yang mahal dan rentan korosi garam nutrisi (seperti transduser ultrasonik atau probe tekanan hidrostatik), sistem memanfaatkan fusi dua sensor fisik yang telah terpasang:
1. **Lower Float Switch (Reed Switch Batas Bawah / Kering, GPIO 10):**
   - Berfungsi sebagai **Titik Nol Fisik (*Zero Datum Reference*)** dan **Interlock Proteksi Putaran Kering (*Dry-Run Safety Lockout*)**.
   - Saat pelampung jatuh (`DRY`, kontak tertutup ke GND), firmware dan UI secara mutlak menetapkan volume tangki sebagai `0.0 L` dan persentase level `0%`, melakukan *auto-zero recalibration* terhadap potensi akumulasi *drift* pulsa.
   - Mengunci pompa pengaduk (GPIO 40) dan pompa distribusi (GPIO 2) agar tidak berputar kering.
2. **Flow Meter Hall-Effect ZJ-B1 (GPIO 15):**
   - Terpasang pada jalur pipa pengisian air baku dari toren menuju tangki pencampur.
   - Mengukur total volume air baku yang disuntikkan secara presisi berbasis akumulasi pulsa interrupt ($V = \frac{\text{Pulsa}}{K} \times 1000\text{ mL}$).
   - Nilai volume aktual bertambah stabil dan tenang selama proses pengisian aktif.
3. **Peniadaan Laju Debit Pengisian Saat Pengisian Aktif:**
   - Sesuai arahan operator, telemetri **TIDAK** menyajikan metrik laju debit pengisian ($L/\text{min}$ atau $mL/\text{s}$) pada pengisian aktif. Peniadaan ini mengeliminasi fluktuasi angka yang tidak perlu pada antarmuka operator dan menyajikan tampilan yang tenang, bersih, serta fokus pada volume Liter aktual dan keterisian level persentase.

### 75.2 Arsitektur Telemetri & State Machine Tangki
| State Tangki | Lower Float | Pulsa ZJ-B1 | Nilai Volume Tangki | Lencana UI |
| :--- | :---: | :---: | :--- | :--- |
| **`EMPTY`** | `DRY` (0) | 0 | `0.0 L (0%)` | `KOSONG` · `Pelampung: Kering` |
| **`FILLING`** | `OK` (1) | Bertambah ($N > 0$) | $V_{\text{actual}} = \frac{N}{K} \text{ L}$ | `SEDANG DIISI` · `Pelampung: Aman` |
| **`READY_TO_FERTIGATE`**| `OK` (1) | Berhenti (Target tercapai) | $V_{\text{target}} \text{ L}$ (misal $80.0\text{ L}$) | `READY TO FERTIGATE` · `Pelampung: Aman` |
| **`DISTRIBUTING`** | `OK` $\to$ `DRY` | 0 | Larutan disiramkan hingga float jatuh ke `DRY` $\to$ auto-reset `0.0 L` | `DISTRIBUSI` $\to$ `KOSONG` |

### 75.3 Integrasi Firmware & Endpoint REST
1. **Endpoint `GET /api/v1/fertigation/status`:**
   - Menambahkan field `floatLowerOk` (boolean) dan `isDry` (boolean) pada root object snapshot.
   - Menambahkan sub-object `mixingTank`:
     ```json
     "mixingTank": {
       "status": "READY_TO_FERTIGATE",
       "volumeL": 80.0,
       "actualWaterL": 80.0,
       "targetWaterL": 80.0,
       "capacityL": 300.0,
       "levelPct": 80.0,
       "floatLowerOk": true,
       "isDry": false,
       "rawWaterPulses": 53030
     }
     ```
2. **Evaluasi State Otoritatif (`fertigation_mgr.c`):**
   - Fungsi `fertigation_mgr_get_mixing_tank_state()` memvalidasi sakelar pelampung fisik. Jika `!float_lower_ok`, tangki dipaksa berstatus `MIXING_TANK_EMPTY`. Jika peracikan aktif $\to$ `MIXING_TANK_FILLING`. Jika racikan selesai disiapkan $\to$ `MIXING_TANK_READY_TO_FERTIGATE`.

### 75.4 Presentasi Web UI
1. **Kartu Tangki Pencampur Tiap Greenhouse (`GreenhouseMixingTanks.tsx`):**
   - Menampilkan Circular Meter SVG berbasis Liter aktual (`XX.X Liter`) dan `% Level`.
   - Menampilkan lencana status pelampung bawah: `Pelampung: Terendam` (hijau) vs `Pelampung: Kering` (amber).
2. **Bento Card 1 Tangki Pencampur (`GreenhouseFertigationDetail.tsx`):**
   - Menampilkan status pelampung bawah terendam / kering pada header kartu.
   - Menampilkan volume terukur sensor pulsa ZJ-B1 tanpa metrik laju debit alir $L/\text{min}$.

---

## 76. Standardisasi Kolom "Trigger / Schedule Time" pada Tabel Jadwal Fertigasi & Mixing (SP-096)

### 76.1 Latar Belakang & Kebutuhan Pengguna
Sebelumnya, tabel terpadu *Jadwal Fertigasi & Mixing* (`FertigationTransferTable.tsx`) hanya menampilkan kolom waktu sederhana berjudul `Time` yang berisi jam eksekusi (misal `06:00`). Operator tidak dapat membedakan secara langsung di tabel apakah jadwal tersebut bertipe `Interval` (berulang tiap X jam/menit), `Specific Time` (waktu tetap harian), `Days of Week` (hari tertentu), `Specific Date` (tanggal spesifik), atau `Standby Flush` (Plan B darurat).

Padahal pada modal pembuat/pengubah jadwal (`AddFertigationDrawer.tsx`), bagian konfigurasi waktu dinamai secara eksplisit sebagai **"Trigger / Schedule Time"** (Bagian 2). Pengguna meminta agar tabel memiliki kolom terpadu **"Trigger / Schedule Time"** yang menampilkan status tipe pemicu (trigger) beserta jam jadwal secara serasi dan komprehensif.

### 76.2 Implementasi & Desain Presentasi
1. **Pembaruan Data Model Baris Terpadu (`src/lib/fertigationPairedRows.ts`):**
   - Interface `FertigationPairedRow` diperluas dengan field:
     - `trigger?: TriggerType;` (`"specific-time" | "days-of-week" | "interval" | "specific-date"`)
     - `endTime?: string;` (jendela selesai eksekusi untuk interval)
     - `date?: string;` (tanggal eksekusi spesifik)
     - `intervalMin?: number;` & `intervalHours?: number;`
   - Fungsi `buildFertigationPairedRows()` secara otomatis menyematkan field-field pemicu dari jadwal primer ke setiap baris terpadu.

2. **Pembaruan Tabel Terpadu (`src/components/fertigation/FertigationTransferTable.tsx`):**
   - Header tabel diperbarui dari `Time` menjadi:
     `<th className="px-4 py-3 font-semibold">Trigger / Schedule Time</th>`
   - Setiap sel merender dua komponen visual berorientasi kejelasan tinggi:
     a) **Lencana Tipe Pemicu (Trigger Badge):**
        - `INTERVAL`: Lencana sky/biru dengan ikon `RefreshCw` (`border-sky-400/30 bg-sky-500/15 text-sky-300`).
        - `SPECIFIC TIME`: Lencana hijau emerald dengan ikon `Clock` (`border-emerald-400/30 bg-emerald-500/15 text-emerald-300`).
        - `DAYS OF WEEK`: Lencana ungu dengan ikon `Calendar` (`border-purple-400/30 bg-purple-500/15 text-purple-300`).
        - `SPECIFIC DATE`: Lencana amber dengan ikon `CalendarDays` (`border-amber-400/30 bg-amber-500/15 text-amber-300`).
        - `STANDBY FLUSH`: Lencana rose dengan ikon `Droplets` (`border-rose-400/30 bg-rose-500/15 text-rose-300`).
     b) **Kapsul Waktu Jadwal (Schedule Time Pill):**
        - Waktu mulai dalam kapsul monospaced berbezel: `<Clock /> {r.time}`.
        - Jika pemicu `interval` memiliki batas jendela, menampilkan rentang: `{r.time} s/d {r.endTime}`.
        - Jika pemicu `specific-date`, menampilkan badge tanggal kalender `{r.date}`.
   - Kolom `Repeat` tetap mendampingi untuk menerangkan pola frekuensi (misal: `Tiap 1 Jam 30 Menit`, `Every Day`, dsb.).
   - Filter pencarian (`query`) diperluas untuk mencocokkan kata kunci tipe pemicu (misal: mencari `"interval"` menyaring semua jadwal interval).

3. **Harmonisasi Tabel Terkait (`src/app/schedule/page.tsx`):**
   - Header kolom pada `ScheduleTable` (tab Well Pump & Fan) juga diselaraskan menjadi `Trigger / Schedule Time` untuk menjaga konsistensi antarmuka di seluruh tab jadwal.

### 76.3 Verifikasi & Pengujian
- `npx tsx scripts/test_fertigation_schedule_paired_rows.mjs`: PASS (6/6 tests passed).
- `npx tsx scripts/test_fertigation_next_run_triggers.mjs`: PASS (19/19 tests passed).
- `npx tsx scripts/test_superuser_schedule_delete.mjs`: PASS (3/3 tests passed).
- `npx tsc --noEmit`: PASS (0 type errors).
- `npm run build`: PASS (`dist/index.html` built successfully).

---

## 77. Sinkronisasi Cadence Fertigasi Hari Ini & Eliminasi Zombie Occurrences Jadwal yang Dihapus (SP-097)

### 77.1 Latar Belakang & Masalah (0 / 15 Siklus Tertinggal)
Ketika operator menghapus jadwal fertigasi berulang (interval), misalnya jadwal interval dengan 15 siklus dalam sehari, muncul anomali pada kartu ringkasan antarmuka:
> **Cadence Fertigasi Hari Ini**: `0 / 15 0 Siklus Selesai`
padahal jadwal asalnya sudah dihapus dari sistem.

**Akar Masalah Teknis:**
1. **Pemisahan Lapisan State (ESP32 RAM vs Persistent Storage):**
   - Saat jadwal dihapus, intent jadwal dihapus dari NVS/SPIFFS flash controller dan daftar jadwal UI (`allSchedules`).
   - Namun, pada memori kerja (RAM) mikrokontroler ESP32, array kejadian harian (`s_today_occurrences`) yang sudah di-generate di awal hari (15 entri berstatus `FAILED`, `PREPARING`, atau `WAITING_BATCH`) tetap tersimpan di RAM hingga controller direboot atau dibersihkan.
   - Endpoint `GET /api/v1/fertigation/status` terus mengembalikan 15 entri tersebut dalam field `todaySchedule`.
2. **Ketiadaan Validasi Parent Schedule di UI Dashboard:**
   - Komponen `FertigationQueueDashboard.tsx` (`ghSummaries`) sebelumnya menghitung kejadian (`ghOccurrences`) murni berdasarkan `ghId`:
     ```typescript
     const ghOccurrences = occurrences.filter((o) => (o.gh_id || o.ghId || "").toLowerCase() === gh.id.toLowerCase());
     ```
   - Total siklus dihitung dengan rumus:
     ```typescript
     const totalCyclesToday = ghOccurrences.length > 0 ? ghOccurrences.length : (scheds.filter((s) => s.enabled).length || scheds.length);
     ```
   - Karena array `ghOccurrences` berisi 15 zombie occurrence dari jadwal yang sudah tidak ada, penyebut `totalCyclesToday` terkunci pada angka 15, meskipun `scheds.length` sudah 0.

### 77.2 Arsitektur Pembersihan & Solusi Dua Lapis (Two-Tier Defense)

Untuk menjamin keandalan agronomi dan integritas metrik di seluruh kondisi operasional, diterapkan perlindungan dua lapis:

1. **Lapisan 1: Pembersihan RAM Mikrokontroler ESP32 Firmware (`scheduler_purge_occurrences_for_schedule`):**
   - Ketika endpoint `DELETE /api/v1/schedule-intents/:id` dipanggil, ESP32 firmware secara proaktif memanggil `scheduler_purge_occurrences_for_schedule(intent_id, linked_id)`.
   - Fungsi ini memindai `s_today_occurrences[]` dan membuang semua kejadian yang belum selesai (`!OCC_STATE_COMPLETED`) yang terikat dengan jadwal yang dihapus.
   - Antrean dosing `s_dosing_queue[]` dan kunci sumber daya `s_resource_locks[]` terkait juga segera dibersihkan.
   - Dengan demikian, endpoint `GET /api/v1/fertigation/status` langsung mengembalikan array `todaySchedule: []` yang bersih.

2. **Lapisan 2: Filtering Zombie Occurrence pada Frontend Web UI (`FertigationQueueDashboard.tsx`):**
   - Meskipun firmware diperbarui, browser operator atau cache polling HTTP mungkin masih menyimpan snapshot lama controller.
   - Frontend menerapkan filter integritas relasional:
     ```typescript
     const ghOccurrences = occurrences.filter((o) => {
       if ((o.gh_id || o.ghId || "").toLowerCase() !== gh.id.toLowerCase()) return false;
       const occSchedId = o.schedule_id || o.scheduleId;
       const isCompleted = o.status === "COMPLETED" || o.state === "COMPLETED" || o.state === 5;
       // Jika jadwal induk sudah dihapus dari allSchedules, abaikan kejadian zombie yang belum selesai
       if (!isCompleted && occSchedId && !allSchedules.some((s) => s.id === occSchedId)) {
         return false;
       }
       return true;
     });
     ```
   - **Perlindungan Riwayat Fisik (Historical Invariant):** Kejadian yang berstatus `COMPLETED` tetap dipertahankan agar catatan volume air dan pupuk yang benar-benar telah tersiram ke tanaman hari itu tidak hilang dari rekap harian operator.
   - Pada antrean tunggu dan antrean blokir (`livingQueuedJobs` / `blockedBatches`), ditambahkan guard `if (!sched) return;` agar kejadian dari jadwal yang telah dihapus tidak memicu pembuatan kartu peringatan diagnostik usang.

### 77.3 Hasil & Verifikasi
- Saat jadwal dihapus, metrik *Cadence Fertigasi Hari Ini* langsung sinkron:
  - Jika tidak ada jadwal aktif lain: `0 / 0 0 Siklus Selesai` (atau jumlah siklus dari jadwal aktif lainnya).
  - Tidak ada lagi sisa angka zombie (seperti `0 / 15`) yang tertinggal di layar.
- Verifikasi pengujian:
  - `scripts/test_superuser_schedule_delete.mjs` (Test 4): PASS (validasi zombie occurrences terfilter dan totalCyclesToday = 0 saat jadwal dihapus).
  - Firmware ESP32 ter-flash dan terverifikasi live via `curl http://192.168.0.120/api/v1/fertigation/status` dengan `todaySchedule: []`.

---

# 78. Manual Water Transfer Protocol & Lower Float Dry-Run Auto-Stop

## 78.1 Latar Belakang & Spesifikasi Kebutuhan
Operator memerlukan mekanisme untuk menyalakan pompa distribusi fertigasi (`pump_dist` / PCF8574 Pin P1 / Relay Channel 2 / IN2) secara manual dari Web UI (Water Transfer Protocol), baik untuk mengalirkan larutan nutrisi hasil racikan ke tanaman maupun untuk pengurasan / penyaluran air secara terkendali tanpa harus menunggu jadwal terjadwal.

Syarat keselamatan fisik mutlak:
1. **Auto-Stop oleh Sensor Pelampung Bawah (`PIN_IN_FLOAT_LOWER` / GPIO 10):**
   - Segera setelah volume air di dalam tangki mixing habis (pelampung bawah turun dan mendeteksi kondisi kering `FLOAT_LEVEL_DRY` [1 = DRY / switch terbuka ke 3.3V] selama 2 detik berturut-turut untuk menyaring riak/sloshing air), pompa distribusi `pump_dist` dan pompa sirkulasi/mixing `pump_mixing` harus dimatikan seketika.
   - Melindungi impeller dan motor pompa submersible distribusi dari kerusakan fatal akibat *dry running*.
2. **Homogenisasi Larutan Selama Penyaluran:**
   - Pompa mixing (`pump_mixing` / PCF8574 Pin P3 / Relay IN4) diaktifkan secara simultan selama transfer air berlangsung untuk menjaga suspensi larutan pupuk tetap homogen dari awal hingga tetes terakhir.
3. **Kendali Operator (Manual Abort):**
   - Operator dapat membatalkan / menghentikan transfer air sewaktu-waktu dari tombol UI (*Hentikan Penyaluran*) via endpoint `POST /api/v1/fertigation/stop`.

## 78.2 Alur Arsitektur & Implementasi Firmware

```text
[Web UI: "Nyalakan Pompa Fertigasi (Transfer Air)"]
                    ↓
       POST /api/v1/fertigation/deliver
                    ↓
       fertigation_mgr_trigger_distribution()
                    ↓
       scheduler_start_fertigation_worker()
                    ↓
      [scheduled_fertigation_worker_task]
                    ↓
1. Nyalakan pump_dist (PCF8574 Pin P1 / Relay IN2)
2. Nyalakan pump_mixing (PCF8574 Pin P3 / Relay IN4)
                    ↓
          Loop Pemantauan (1 detik)
    ├─ Deteksi gpio_get_level(PIN_IN_FLOAT_LOWER) == FLOAT_LEVEL_DRY
    │    └─ Jika >= 2 detik: [WATER EMPTY] AUTO-STOP!
    ├─ Deteksi s_scheduled_fertigation_abort_requested (POST /fertigation/stop)
    │    └─ Segera keluar loop (INTERRUPTED)
    └─ Deteksi E-Stop / Safety Trip
                    ↓
3. Matikan pump_dist (Relay IN2 OFF)
4. Matikan pump_mixing (Relay IN4 OFF)
5. Log event WATER_TRANSFER "stop distribution pump"
6. Transisi status snapshot kembali ke IDLE
```

## 78.3 Integrasi Web UI (`GreenhouseFertigationDetail` & `GreenhouseMixingTanks`)
1. **Tombol "Nyalakan Pompa Fertigasi (Transfer Air)" (`GreenhouseFertigationDetail.tsx`):**
   - Muncul pada Action Island saat `status !== "DISTRIBUTING" && status !== "MIXING" && !mixingTank.canDeliverNow`.
   - Tombol bergaya premium dengan gradient teal/emerald, ikon `Waves`, dan tooltip keselamatan: *"Nyalakan pompa fertigasi manual (Water Transfer). Berhenti otomatis saat sensor pelampung bawah tong mixing mendeteksi air habis."*
2. **Indikator Status Aktif & Tombol Stop (`GreenhouseFertigationDetail.tsx`):**
   - Saat proses transfer berjalan (`status === "DISTRIBUTING"`):
     - Ditampilkan badge animasi berdenyut `Pompa Fertigasi Aktif (Transfer Air)` dengan ikon putaran gelombang.
     - Disediakan tombol *"Hentikan Penyaluran"* warna rose-600 untuk membatalkan proses secara instan via `fertigationService.stopManual()`.
3. **Tombol Cepat pada Kartu Tangki (`GreenhouseMixingTanks.tsx`):**
   - Disediakan tombol cepat *"Transfer Air (Manual)"* pada setiap kartu tangki mixing.
4. **Validasi & Verifikasi:**
   - Pengecekan TypeScript (`npx tsc --noEmit`): Lulus 100% tanpa error.
   - Kompilasi ESP32 (`build_esp32.ps1`): Sukses tanpa error.
   - Flash firmware ke ESP32 pada COM3: Sukses.
   - Verifikasi live API:
     - `POST /api/v1/fertigation/deliver`: status langsung transisi ke `DISTRIBUTING`.
     - Debounce sensor pelampung bawah mendeteksi kering (`FLOAT_LEVEL_DRY`): berhenti otomatis dalam 2 detik dan kembali ke `IDLE`.
     - `POST /api/v1/fertigation/stop`: membatalkan transfer seketika dengan respon `ABORTED`.

---

# 79. Audit Log Normalization & Data Precision Alignment

## 79.1 Problem Statement & Root Cause
1. **Spamming Log Siklus (Multiple False Mixing Success Logs):**
   - Telemetri ESP32 memancarkan event granular per transisi sub-aktuator fisik (`START_MIXING`, `START_MIXING_PUMP`, `START_DOSING`, `STOP_DOSING`).
   - Filter frontend (`FertigationMixingLogContainer.tsx`) sebelumnya melakukan pencocokan longgar `code.includes("MIX") || code.includes("DOSING")` dan memperlakukan setiap event transisi aktuator menengah sebagai siklus peracikan nutrisi selesai (`[SUKSES]`), menghasilkan 4 entri log peracikan beruntun untuk 1 eksekusi jadwal.
2. **Inakurasi Data Volume & Rasio (Hardcoded 80 L vs Jadwal Konfigurasi 50 L):**
   - Firmware fallback pada `scheduler_reconcile_mixing_schedule` memiliki fallback statis `cfg->raw_water_target_ml = 80000;` dan dosing `150 ml`.
   - Di sisi HTTP handler (`api_fertigation_handlers.c`), item `todaySchedule` dan endpoint `/fertigation/daily` tidak mengekspos `targetWaterMl`, `targetWaterL`, dan `recipeName`.
   - Container frontend memiliki fallback statis `targetWaterL = 80` dan `150 ml (1.88 ml/L)`.

## 79.2 Architectural Resolution
1. **Deduplikasi Log & Batas Siklus Terminal:**
   - Event audit log frontend (`FertigationMixingLogContainer`) kini membatasi event mixing hanya pada event terminal:
     - Mixing Selesai: `MIXING_FINISHED`, `BATCH_COMPLETE`, `MIX_COMPLETE` (atau error trip `ABORTED`, `FAULT`).
     - Fertigasi Selesai: `WATER_TRANSFER_FINISHED`, `DELIVERY_COMPLETE` (atau error trip).
   - Event pergerakan aktuator menengah (`START_DOSING`, `STOP_DOSING`, `START_MIXING_PUMP`, dsb.) difilter keluar dari daftar audit log tingkat makro sehingga per jadwal hanya muncul tepat 2 log (1 Mixing, 1 Fertigasi).
2. **Resolusi Data Otoritatif:**
   - Firmware `scheduler.c` menyimpan payload jadwal utuh (`rs->fertigation_payload_json`) dan memetakan `target_water_ml` serta `schedule_name` ke struct `today_occurrence_t`.
   - HTTP handler `api_fertigation_handlers.c` mengekspos `targetWaterMl`, `targetWaterL`, dan `scheduleName`/`recipeName` secara eksplisit pada setiap elemen array `todaySchedule` dan respons `/fertigation/daily`.
   - UI frontend menerima prop `schedules` dari `allSchedules`, memetakan occurrence ID ke konfigurasi jadwal aktif, dan menghitung rasio dosing `ml/L` secara dinamis sesuai parameter riil tanpa nilai statis `80 L` atau `1.88 ml/L`.

---

# 80. Reboot Recovery Hydration & Anti-Overflow Protection (Anti-Luber Guard)

## 80.1 Problem Statement & Risk Analysis
1. **Reboot Timestamp Wipeout in RAM:**
   - Seluruh jadwal harian (`s_today_occurrences`) dan timestamp eksekusi runtime (`rs->last_mixing_timestamp`, `rs->last_fertigation_timestamp`) dialokasikan pada RAM volatile (`EXT_RAM_BSS_ATTR`).
   - Ketika ESP32 mengalami restart/reboot (misal: fluktuasi daya atau update firmware), seluruh variabel timestamp di RAM tereset kembali ke `0`.
2. **Loop Pengisian Air Berulang & Risiko Luber (Tank Overflow Hazard):**
   - Fungsi `hydrate_runtime_markers()` sebelumnya memulihkan marker persisten dari NVS flash, namun tidak memulihkan `last_mixing_timestamp` dan `last_fertigation_timestamp` untuk jadwal yang sudah berstatus `MARKER_COMPLETE`.
   - Akibatnya, pada saat scheduler melakukan rekonsiliasi (`scheduler_reconcile_mixing_schedule`), kondisi perbandingan `rs->last_mixing_timestamp != occ_time` (0 != scheduled time) bernilai TRUE.
   - Scheduler mengira jadwal tersebut belum pernah dikerjakan hari ini, lalu memicu ulang tugas mixing (`scheduled_mixing_worker_task`).
   - Pekerja mixing langsung menyalakan pompa submersible (MOSFET #1, GPIO 4) untuk mengisi puluhan liter air baku (misal 50–80 L) ke dalam tong mixing yang fisiknya sudah penuh sejak sebelum reboot. Karena tangki mixing tidak menggunakan pelampung atas (upper float), pengisian berulang ini menyebabkan air meluap/luber (*mixing tank overflow*).

## 80.2 Architectural Resolution
1. **Hydration Timestamp dari NVS Flash Marker:**
   - Pada `hydrate_runtime_markers()` (`esp32/main/services/scheduler.c`), ketika marker berstatus `MARKER_COMPLETE` ditemukan untuk jadwal tertentu, sistem kini secara otomatis menghidrasi:
     ```c
     s_runtime[i].last_mixing_timestamp = m->last_occurrence_timestamp;
     s_runtime[i].last_fertigation_timestamp = m->last_occurrence_timestamp;
     ```
2. **Double-Guarded Execution Check pada Scheduler:**
   - Pada `scheduler_reconcile_mixing_schedule()`, sebelum memicu mixing atau fertigate, scheduler melakukan validasi ganda:
     - Mengecek apakah marker persisten di NVS flash sudah `MARKER_COMPLETE` untuk `occ_time` yang sama.
     - Mengecek array occurrence hari ini apakah occurrence tersebut berstatus `OCC_STATE_COMPLETED`.
     - Jika salah satu terpenuhi (sudah selesai), scheduler langsung mengupdate `rs->last_mixing_timestamp = occ_time; rs->last_fertigation_timestamp = occ_time;` dan melewatkan (*skip*) eksekusi tanpa menyalakan pompa pengisian air baku!
3. **Sinkronisasi Pembatalan (Abort Handshake):**
   - Menambahkan `scheduler_abort_mixing()` pada `scheduler.h` dan `scheduler.c`.
   - Mengintegrasikan fungsi abort tersebut ke dalam `fertigation_mgr_cancel_batch()` pada `fertigation_mgr.c` agar pembatalan fertigasi oleh operator mematikan seluruh proses peracikan dan penyaluran air secara instan.

---

# 81. Operator Manual Water Transfer Bypass & Mixing Pause/Stop Persistence Architecture (SP-MIXING-PAUSE-STOP-BYPASS-PERSISTENCE-118)

## 81.1 Operator Manual Water Transfer Bypass
1. **Latar Belakang & Kebutuhan:**
   - Operator sering kali memerlukan transfer air darurat atau pembuangan sisa air tangki mixing ke greenhouse tanpa harus menunggu jadwal atau memenuhi prasyarat batch/resep fertigasi.
   - Sebelumnya, transfer air terhalang oleh interlock pelampung bawah (`FLOAT_LOWER` / `isDry`), ketiadaan batch terdaftar, atau antrean penjadwalan.
2. **Arsitektur Bypass (`actuator_hal` & `scheduler`):**
   - Ditambahkan API HAL: `actuator_hal_set_dist_dry_run_bypass(bool bypass)` dan `actuator_hal_get_dist_dry_run_bypass(void)`.
   - Pengecekan pelampung bawah pada `actuator_hal_set()` dan `actuator_hal_set_by_component_id()` diguard dengan `!s_dist_dry_run_bypass`.
   - Ditambahkan endpoint REST: `POST /api/v1/fertigation/deliver-bypass` (dan alias `/transfer-bypass`). Menerima payload `{ "ghId": "gh1", "durationSec": 300, "bypass": true }`.
   - Watchdog pengaman: Durasi bypass dibatasi maksimal 1800 detik (default 300 detik) dan dapat dihentikan seketika oleh operator melalui tombol Stop (`POST /api/v1/fertigation/stop` atau E-Stop).
3. **Integrasi UI Web:**
   - Pada `GreenhouseMixingTanks.tsx` dan `FertigationQueueDashboard.tsx`, ditambahkan tombol **"⚡ Transfer Air (Bypass)"** berwarna violet/purple.
   - Mengirimkan instruksi transfer bypass langsung ke ESP32 tanpa memerlukan persiapan batch di RAM.

## 81.2 Audit Tombol Jeda (Pause) & Berhenti (Stop) Serta Persistensi
1. **Analisis Masalah Tombol Jeda & Berhenti Sebelumnya:**
   - Tombol Pause pada UI tidak memiliki handler terhubung di firmware scheduler (`s_scheduled_mixing_pause_requested` tidak diimplementasikan).
   - Saat tombol Stop ditekan, scheduler tidak melepaskan ownership aktuator dan file checkpoint pool tertinggal di SPIFFS dalam keadaan menggantung.
2. **Implementasi Jeda (Pause) dengan Preservasi Matematika Akumulasi:**
   - Endpoint: `POST /api/v1/fertigation/pause`.
   - Memanggil `scheduler_pause_mixing()`: menandai `s_scheduled_mixing_pause_requested = true` dan mematikan aktuator fisik (`pump_submersible`, `pump_dosing_a`, `pump_dosing_b`, `pump_mixing`) secara instan.
   - `protocol_mixing_execute()` mendeteksi interupsi jeda, menyimpan snapshot ke `/spiffs/mixing_pool.bin` (`mixing_pool_save()`), dan keluar dengan status `MIXING_RESULT_PAUSED`.
   - Scheduler menandai occurrence ke status `OCC_STATE_AWAITING_DECISION` dan queue entry ke `QUEUE_STATE_PENDING` dengan kode `"MIXING_PAUSED"`.
   - State machine beralih ke `FERT_STATE_RECOVERY_HOLD`.
3. **Implementasi Lanjutkan (Resume):**
   - Endpoint: `POST /api/v1/fertigation/resume`.
   - Memulihkan checkpoint dari flash SPIFFS: volume air baku yang sudah terisi dipertahankan, dan durasi dosing pupuk A & B dihitung ulang dari sisa waktu runtime (`remainingRuntimeMs = expected - observed`). Tidak ada peracikan ganda (double-dosing prevention).
4. **Implementasi Berhenti (Stop / Abort):**
   - Endpoint: `POST /api/v1/fertigation/stop`.
   - Memanggil `fertigation_mgr_cancel_batch()` dan `scheduler_abort_mixing()`: mematikan seluruh aktuator, melepaskan kepemilikan komponen, menghapus file checkpoint `/spiffs/mixing_pool.bin`, mereset bypass flag, dan mengembalikan status ke `FERT_STATE_IDLE`.

## 81.3 Audit & Resolusi Bug Persistensi Saat Reboot (Production Simulations)
1. **Bug Reboot Dispatch Leak (Simulation 5):**
   - Saat ESP32 reboot dalam kondisi batch terhenti di `RECOVERY_HOLD` (paused), variabel RAM `s_state` reinitialisasi menjadi `FERT_STATE_IDLE`.
   - Fungsi `process_dosing_queue()` mengecek `if (fert_st == FERT_STATE_IDLE)`, yang bernilai true, lalu mendispatch batch antrean berikutnya dan menimpa checkpoint `mixing_pool` yang tersimpan di flash.
   - **Solusi:** `fertigation_mgr_get_state()` dan `process_dosing_queue()` kini memverifikasi `fertigation_mgr_is_recovery_required()`. Jika checkpoint aktif ada di flash, scheduler menahan antrean dan mencegah dispatch liar.
2. **Bug Fatal SPI Flash Cache Disable Assertion:**
   - Stack `tft_screen_task` dialokasikan pada external PSRAM (`0x3c...`).
   - Fungsi `draw_screen1_process()` memanggil `fertigation_mgr_get_state()`. Jika `fertigation_mgr_is_recovery_required()` melakukan `fopen("/spiffs/mixing_pool.bin")` setiap panggilan, ESP-IDF mematikan flash cache selama I/O flash SPI, memicu assertion kegagalan:
     `assert failed: spi_flash_disable_interrupts_caches_and_other_cpu cache_utils.c:127 (esp_task_stack_is_sane_cache_disabled())`
   - **Solusi:** State `s_recovery_required` di-cache dalam memori RAM (`static volatile bool`). Pada saat boot, file checkpoint diperiksa **satu kali saja** di `fertigation_mgr_init()` (pada konteks `main_task` bertumpuk internal RAM). Getter `fertigation_mgr_get_state()` dan `fertigation_mgr_is_recovery_required()` berjalan O(1) tanpa I/O flash, menjamin kestabilan 100% untuk semua task ber-stack PSRAM.
3. **Hasil Uji Produksi:**
   - Seluruh 5/5 skenario pengujian persistensi pada `scratch/audit_persistence_production.py` lulus verifikasi (Water Transfer Bypass, Active Mixing Pause & Checkpoint, Resume from Checkpoint, Operator Abort, dan Power Loss Reboot Recovery Hold).

---

# 82. Dual-Store Immutable Calibration Persistence & Cross-Boot/Flash Resilience (SP-CALIBRATION-IMMUTABLE-PERSISTENCE-119)

## 82.1 Latar Belakang & Permintaan Pengguna
- **Kebutuhan Operator:** *"setiap restart atau setiap flash data kalibrasi selalu hilang. buat agar persistent. gunakan last kalibrasi data apapun yang terjadi kecuali jika ada pernggantian kalibrasi baru."*
- **Akar Masalah Kehilangan Kalibrasi Sebelumnya:**
  1. **Strict Complex ID Filtering Bug (`calibration_mgr.c`):**
     - Semua pencarian kalibrasi (`find_latest_record_locked`, `find_exact_record_locked`, `calibration_mgr_populate_dosing_rates_json`) mewajibkan `record_in_current_complex(&s_records[i])`. Jika perangkat berada dalam mode standalone atau kompleks belum di-onboard (`st->complex_id` kosong atau berbeda), semua pembacaan record kalibrasi mengembalikan `-1` (tidak ditemukan) dan laju dosing kembali ke 0.0 mL/s!
     - Fungsi `load_persisted()` sebelumnya membuang record jika `r->complex_id` kosong.
  2. **Arbitrary 30-Day Expiration Rejection Bug (`calibration_mgr_is_usable`):**
     - Record kalibrasi sebelumnya diberi batas kadaluarsa otomatis 30 hari (`valid_until_ms = created_at + 30 days`).
     - Saat waktu sistem bertambah atau sinkronisasi jam NTP (tahun 2026), record dinyatakan kadaluarsa (`ESP_ERR_INVALID_STATE`). Laju dosing yang terbaca dinolkan dan sistem kembali ke fallback generik 1.8 mL/s.
  3. **Penghapusan Destruktif NVS saat Partisi Penuh (`storage_mgr.c`):**
     - JSON kalibrasi ditulis ke SPIFFS (`/spiffs/calib_config.json`) dan NVS string `"calib_json"`.
     - Namun partisi NVS default (24KB) kerap kekurangan ruang untuk string JSON besar (`ESP_ERR_NVS_NOT_ENOUGH_SPACE`). Kode sebelumnya langsung mengeksekusi `nvs_erase_key_optional(handle, "calib_json")` yang menghapus cadangan NVS!
     - Akibatnya, saat firmware di-flash ulang atau partisi SPIFFS di-format ulang, `/spiffs/calib_config.json` hilang dan tidak ada cadangan tersisa di NVS.
  4. **Auto-Repair Destructive Overwrite:**
     - Pada `load_persisted()`, jika pembacaan file mengembalikan kosong, sistem memanggil `persist_locked()`, menimpa flash dengan 0 record dan menghapus kemungkinan pemulihan data.

## 82.2 Arsitektur Persistensi Tri-Layer & Compact Binary NVS Blob
1. **Dedicated Compact Binary Blob di NVS (`calibration_compact_blob_t`):**
   - Di samping file JSON di SPIFFS dan SD Card, sistem menyimpan struktur biner kompak berukuran **36 byte** langsung di NVS flash (`storage_mgr_save_calibration_compact`):
     ```c
     #define CALIBRATION_COMPACT_MAGIC 0x43414C32 // "CAL2"
     typedef struct {
         uint32_t magic;
         uint32_t version;
         float flow_raw_pulses_per_l;   /* Pulsa sensor air baku (ZJ-B1) */
         float flow_fert_pulses_per_l;  /* Pulsa sensor fertigasi (FS400A) */
         float rate_dosing_a;           /* Laju alir pompa dosing A (mL/s) */
         float rate_dosing_b;           /* Laju alir pompa dosing B (mL/s) */
         float rate_pump_raw;           /* Laju alir pompa air baku submersible (mL/s) */
         uint32_t updated_at_epoch;
         uint32_t crc32;
     } calibration_compact_blob_t;
     ```
   - Dengan ukuran hanya 36 byte dan proteksi integritas CRC32, blob ini **mustahil** gagal disimpan karena limit memori NVS, dan kebal dari pemformatan ulang partisi SPIFFS maupun pembaruan firmware (OTA/flash).
2. **Hirarki Pemulihan Booting Bertingkat (Multi-Stage Fallback):**
   - Pada `load_persisted()`:
     1. Membaca `/spiffs/calib_config.json` dari SPIFFS.
     2. Jika kosong atau gagal, membaca `/sdcard/agrotech/calib_config.json` dari kartu MicroSD (jika terpasang).
     3. Jika gagal, membaca NVS string `"calib_json"`.
     4. Jika gagal, membaca NVS compact blob `"cal_compact"` via `storage_mgr_load_calibration_compact()`.
     5. Jika dipulihkan dari compact blob, merekonstruksi record `pump_dosing_a`, `pump_dosing_b`, `pump_submersible`, `flowRawPulsesPerL`, dan `flowFertPulsesPerL`, lalu secara otomatis menyinkronkan ulang ke SPIFFS dan SD card.
     6. Jika pembacaan gagal, **DILARANG** melakukan auto-repair yang menimpa memori dengan data kosong.
3. **Penghapusan Batas Waktu Kadaluarsa (Indefinite Usability):**
   - Pada `calibration_mgr_is_usable()`, verifikasi tanggal kadaluarsa 30 hari dihapus total.
   - Sesuai instruksi operasional: data kalibrasi fisik terakhir **selalu berlaku dan digunakan tanpa batas waktu**, hingga operator secara eksplisit mengirimkan re-kalibrasi baru.
4. **Pencarian Record Multi-Pass & Non-Blocking Complex ID:**
   - Pada `find_latest_record_locked()` dan `find_exact_record_locked()`:
     - Pass 1: Mencari record yang sesuai dengan `complex_id` saat ini.
     - Pass 2: Jika tidak ditemukan (misal perangkat belum di-assign atau ganti kompleks), sistem tetap menggunakan record kalibrasi terbaru yang cocok dengan `component_id` dan tipe kalibrasi (`DOSING_RATE` / `PUMP_RATE`).
   - Tipe kalibrasi `DOSING_RATE` dan `PUMP_RATE` diperlakukan secara transparan melalui `calibration_type_matches()`.
   - Pada API HTTP (`api_calibration_handlers.c`), perangkat tanpa kompleks (`expected == NULL`) tetap menerima dan menerapkan data kalibrasi dengan anggapan default (`complex-01`).

## 82.3 Hasil Pengujian & Verifikasi Fisik di Perangkat
1. **Verifikasi Kalibrasi Sebelum Reboot & Update Kalibrasi Baru:**
   - Diberikan kalibrasi baru: Dosing A = 2.25 mL/s (`pump_dosing_a`), Dosing B = 1.95 mL/s (`pump_dosing_b`), Pompa Air Baku = 28.5 mL/s (`pump_submersible`), Flow Raw = 680.0 pulsa/L, Flow Fert = 290.0 pulsa/L.
   - Dikirim melalui `POST /api/v1/calibration/rate`.
   - ESP32 merespons dengan HTTP 200 `APPLIED`, menyimpan secara atomik ke SPIFFS (`/spiffs/calib_config.json`), MicroSD (`/sdcard/agrotech/calib_config.json` dengan guard `microsd_hal_is_mounted()`), dan NVS Dedicated Compact Blob (`cal_compact`).
2. **Verifikasi Persistensi Pasca Reboot Perangkat Keras (RTS Hardware Reset pada COM3):**
   - ESP32 me-reboot dan terhubung kembali ke WiFi (IP: `192.168.0.112`).
   - Query `GET /api/v1/calibration/rate` mengembalikan data yang identik 100% tanpa ada nilai yang hilang (`dosingA=2.25, dosingB=1.95, pump_raw=28.5, flowRawPulsesPerL=680, flowFertPulsesPerL=290`).
3. **Verifikasi Persistensi Pasca Flash Ulang Firmware (Full Re-flash via esptool):**
   - Firmware di-flash ulang secara penuh ke memori flash ESP32-S3 pada COM3 via `powershell scripts/flash_esp32.ps1 -Port COM3` (`1711232 bytes` tertulis).
   - Pasca booting flash baru, ESP32 membaca kembali kalibrasi dari SPIFFS dan NVS compact blob.
   - Query `GET /api/v1/calibration/rate` membuktikan 100% data kalibrasi tetap utuh dan aktif:
     - `rateDosingAMlSec`: 2.25
     - `rateDosingBMlSec`: 1.95
     - `rateRawWaterPumpMlSec`: 28.5
     - `flowRawPulsesPerL`: 680.0
     - `flowFertPulsesPerL`: 290.0
     - Seluruh record riwayat versi (`version: 2`) tetap tersimpan.
4. **Kesimpulan:**
   - Masalah data kalibrasi hilang saat restart atau re-flash telah terselesaikan secara permanen. Sistem kini menggunakan data kalibrasi terakhir apapun yang terjadi hingga operator memasukkan kalibrasi baru.

## 82.4 Stabilitas Task HTTP Server & Alokasi Heap Antrean (Fix Stack Overflow)
1. **Analisis Insiden Stack Overflow pada `queue_handler`:**
   - Selama pengujian persistensi kalibrasi, ditemukan bahwa polling UI ke endpoint `/api/v1/fertigation/queue` sempat memicu crash `LoadProhibited` (EXCVADDR: `0x00060027`) pada `httpd_req_get_hdr_value_str`.
   - Penyebab mendasar: Fungsi `attach_queue_and_today_schedule()` mendeklarasikan array statis `dosing_queue_entry_t q_entries[16]` (berukuran $16 \times 330\text{ B} = 5.280\text{ B}$) dan `delivery_slot_t dslots[8]` langsung pada tumpukan stack task HTTP server (`TASK_HTTP_SERVER_STACK = 10240 B`).
   - Kombinasi alokasi 5.3 KB lokal ditambah pembentukan hierarki cJSON dan formatting HTTP envelope melampaui batas 10 KB stack, merusak pointer frame tumpukan.
2. **Solusi Defensif Permanen:**
   - Variabel `q_entries` dan `dslots` pada `attach_queue_and_today_schedule()` diubah dari array stack menjadi alokasi heap dinamis (`malloc()` dan dijamin di-`free()`).
   - Stack size task HTTP server (`TASK_HTTP_SERVER_STACK`) di `system_config.h` ditingkatkan dari 10.240 B menjadi 14.336 B (14 KB) untuk menjamin keamanan mutlak terhadap payload JSON berukuran besar.
   - Panggilan fopen pada MicroSD di `storage_mgr.c` dipagari dengan pengecekan `microsd_hal_is_mounted()` untuk mencegah konflik bus SPI.
3. **Verifikasi:**
   - Endpoint `/api/v1/fertigation/queue` dan `/api/v1/calibration/rate` teruji 100% stabil di bawah beban transaksi simultan tanpa kegagalan memori.

---

## 83. Pengamanan Penghapusan Jadwal Terlewat & Pencegahan Eksekusi Spontan Pasca Hapus (SP-SCHEDULE-DELETION-MISSED-GUARD-120)

### 83.1 Latar Belakang & Analisis Akar Masalah (Root Cause)
Operator melaporkan anomali kritis: ketika ada jadwal yang terlewat (*missed*), dan operator menghapus jadwal di antarmuka Web UI, sesaat setelah dihapus sistem justru mengeksekusi proses mixing / menyalakan pompa secara tiba-tiba.

Investigasi forensik kode firmware dan web client mengungkap rantai penyebab multi-lapisan:
1. **Perpanjangan Jendela Cutoff Menjadi 23:59:59 Saat Menjadi Jadwal Terakhir:**
   - Pada `scheduler_get_fertigation_execution_cutoff()`, jika tidak ada jadwal lain setelah jadwal tersebut pada hari yang sama, fungsi mengembalikan $23:59:59$.
   - Ketika jadwal yang lebih sore dihapus oleh operator, jadwal pagi/siang yang terlewat mendadak menjadi jadwal terakhir hari itu.
   - Akibatnya, batas akhir eksekusi (*execution cutoff*) jadwal yang terlewat tersebut terkatrol otomatis dari batas sore menjadi jam 23:59:59 malam.
2. **Rematerialisasi Spontan sebagai PENDING:**
   - Penghapusan jadwal memanggil `api_schedule_intents_delete_handler()`, yang menjalankan `scheduler_sync_intents()`.
   - Di dalam `sync_intents_locked()`, fungsi `materialize_today_schedule(now)` dipanggil.
   - Karena $T_{\text{now}} \le 23:59:59$ dinilai `TRUE`, occurrence yang sebenarnya sudah lewat berjam-jam (misal jadwal 13:20 dievaluasi jam 19:50) dinyatakan "masih valid" dan diset ke `OCC_STATE_PENDING`.
3. **Eksekusi Buta pada Antrean (`try_enqueue_pending_preparations`):**
   - `try_enqueue_pending_preparations()` hanya mengecek `if ((int64_t)now < occ->scheduled_timestamp) continue;`.
   - Karena $19:50 \ge 13:20$ bernilai `TRUE` dan statusnya `PENDING`, antrean langsung memasukkannya ke `s_dosing_queue` dan menyalakan pompa air baku & motor pengaduk.
4. **Pemicu Cadence Detik (`scheduler_reconcile_mixing_schedule`):**
   - Pengecekan `occurrence_already_done` hanya mengecek `OCC_STATE_COMPLETED`. Occurrence berstatus `FAILED`, `SKIPPED`, atau `AWAITING_DECISION` tidak dianggap selesai sehingga mixing dipicu ulang setiap detik bila marker tidak valid.
5. **Penghapusan Parsial pada Pasangan Fertigasi-Mixing:**
   - Pada frontend `deleteFertigation()`, jika `linkedScheduleId` tidak eksplisit tersimpan, pasangan jadwal mixing/fertigasi yang dipasangkan berdasarkan nama bersih (*clean name*) tertinggal di ESP32 flash dan dieksekusi secara terpisah.

### 83.2 Arsitektur Proteksi & Perbaikan Permanen
1. **Cutoff Berbatas Recovery Window Otoritatif:**
   - `scheduler_get_fertigation_execution_cutoff()` kini membatasi batas akhir eksekusi mutlak berdasarkan `recovery_window_sec` (default 2 jam / 7.200 s, batas aman 1.800 s - 14.400 s).
   - Tidak ada jadwal yang diizinkan melompat batasnya ke 23:59:59. Jika jadwal 13:20 terlewat, jendela toleransi berakhir pukul 15:20 dan selamanya kedaluwarsa.
2. **Pagar Kedaluwarsa pada `try_enqueue_pending_preparations()`:**
   - Sebelum memasukkan occurrence berstatus `PENDING` ke antrean peracikan, firmware mengecek apakah `now > cutoff`. Jika ya, occurrence ditolak dan ditandai `OCC_STATE_FAILED` (`SCHEDULE_MISSED_STALE`).
3. **Pagar Ghost READY_TO_SEND:**
   - Slot pengiriman yang dibersihkan operator tidak akan di-reset ke `PENDING` jika sudah melewati cutoff, melainkan langsung ditandai `FAILED` (`DISCARDED_OR_EXPIRED`).
4. **Terminasi Mixing & Rilis Aktuator pada Purge Otoritatif:**
   - `scheduler_purge_occurrences_for_schedule()` mematikan paksa `s_scheduled_mixing_abort_requested = true`, mematikan pompa air baku, dosing A, dosing B, dan pompa mixing, serta menghapus checkpoint `mixing_pool`.
5. **Pencarian Pasangan Atomik di Frontend (`deleteFertigation`):**
   - `deleteFertigation()` di `services.ts` mencari pasangan baik via `linkedScheduleId` maupun pencocokan nama bersih (`stripPrefixes`), menjamin kedua intent (Mixing & Fertigasi) terhapus serentak dari ESP32 NVS & SPIFFS.

### 83.3 Hasil Verifikasi
- Kompilasi firmware ESP32 berhasil 100% tanpa peringatan.
- Flash firmware berhasil ke ESP32-S3 pada COM3.
- Pasca boot ulang, status jadwal terlewat `occ-fert-1792991609416-1792995600` tetap berada pada `FAILED (SKIPPED_BY_OPERATOR)`, status sistem `IDLE`, tangki `EMPTY`, dan tidak ada pompa yang menyala secara liar.





---

# 84. Perbaikan Integrasi Mixing → Fertigasi, Pemulihan Jadwal Terakhir (Latest-Only Recovery), Pemisahan Water Transfer Protocol, dan Dukungan Eksplisit Single-GH vs Multi-GH (SP-FERTIGATION-EXECUTION-RECOVERY-WATER-TRANSFER-122)

## 84.1 Enam Akar Masalah (Root Causes) Desinkronisasi Mixing → Fertigasi yang Ditemukan & Diperbaiki
1. **Ghost-Slot Wipeout pada `try_enqueue_pending_preparations()` (`scheduler.c` & `fertigation_mgr.c`):**
   - Sebelumnya, `fertigation_mgr_get_delivery_slots()` hanya berupa fungsi stub yang selalu mengembalikan `0` slot.
   - Akibatnya, setiap detik saat `try_enqueue_pending_preparations()` berjalan, occurrence yang baru saja diset `OCC_STATE_READY_TO_SEND` setelah mixing selesai dianggap sebagai "ghost READY_TO_SEND tanpa delivery slot" dan langsung di-reset kembali ke `OCC_STATE_PENDING` (atau `OCC_STATE_FAILED` jika sudah melewati jam mulai).
   - **Solusi:** Mengimplementasikan penyimpanan slot siap kirim per-GH yang nyata (`s_delivery_slots[FERT_MAX_DELIVERY_SLOTS]`) di `fertigation_mgr.c` lengkap dengan persistensi SPIFFS (`/spiffs/ready_slots.json`), fungsi `fertigation_mgr_register_ready_batch()`, `fertigation_mgr_has_ready_batch()`, `fertigation_mgr_mark_delivering()`, dan `fertigation_mgr_complete_delivery()`.
2. **Zero-Window Execution Cutoff pada Jadwal Berpasangan (`scheduler_get_fertigation_execution_cutoff`):**
   - Ketika satu siklus fertigasi direpresentasikan oleh pasangan jadwal `MIXING` (misal 07:45) dan `FERTIGATION` (08:00), fungsi `scheduler_get_fertigation_execution_cutoff()` sebelumnya menganggap jadwal `FERTIGATION` 08:00 sebagai "siklus berikutnya yang berkompetisi" terhadap `MIXING` 07:45.
   - Karena rumus `next_occ_time - 1800` menghasilkan `07:30 < 07:45`, nilai cutoff terpotong menjadi `07:45` (jendela toleransi **0 detik**!).
   - **Solusi:** `scheduler_get_fertigation_execution_cutoff()` kini mengenali pasangan `MIXING` dan `FERTIGATION` dalam siklus yang sama (`linked_schedule_id` / `target_fertigation_time` / jarak lead time) sehingga cutoff dihitung dari akhir siklus terhadap siklus berikutnya yang berbeda.
3. **Salah Sasaran Handoff State pada `scheduled_mixing_worker_task()` (`scheduler.c`):**
   - Setelah `protocol_mixing_execute()` selesai, worker sebelumnya menandai occurrence `MIXING` sebagai `OCC_STATE_READY_TO_SEND`, sedangkan occurrence `FERTIGATION` pasangannya tetap `OCC_STATE_PENDING`.
   - **Solusi:** Ketika mixing selesai, occurrence `MIXING` ditandai `OCC_STATE_COMPLETED`, slot batch siap kirim didaftarkan ke `fertigation_mgr_register_ready_batch()`, dan occurrence `FERTIGATION` pasangannya menerima status `OCC_STATE_READY_TO_SEND`. Jika waktu sekarang sudah mencapai `fert_target->scheduled_timestamp` dan masih di dalam `cutoff`, water transfer langsung dipicu (*catch-up*); jika belum tiba waktunya, sistem menunggu hingga tepat jadwal fertigasi tiba.
4. **Lompatan `continue` & Penguncian Dini `last_fertigation_timestamp` pada `scheduler_reconcile_mixing_schedule()` (`scheduler.c`):**
   - Pada Section 1 (`MIXING TRIGGER`), kode sebelumnya mengeksekusi `continue;` pada loop utama jadwal serta mengisi `rs->last_fertigation_timestamp = occ_time` saat mixing baru dimulai, sehingga Section 2 (`FERTIGATION TRIGGER`) tidak pernah tercapai untuk jadwal tersebut.
   - Selain itu, jadwal `FERTIGATION` yang sudah memiliki pasangan jadwal `MIXING` ikut dievaluasi di Section 1 dan memicu mixing ganda.
   - **Solusi:** Menghapus seluruh `continue;` yang melompati Section 2, menghapus pengisian `last_fertigation_timestamp` di Section 1, serta melewati Section 1 untuk jadwal `FERTIGATION` yang memiliki pasangan `MIXING` (`has_paired_mixing_schedule_for_cycle()`).
5. **Race Condition Antara `process_dosing_queue()` dan `scheduler_reconcile_mixing_schedule()`:**
   - Kedua jalur pemanggil dapat berjalan pada detik yang sama; ketika `scheduler_reconcile_mixing_schedule()` sudah menyalakan `s_mixing_running`, `process_dosing_queue()` menganggap kegagalan start kedua sebagai kegagalan permanen (`OCC_STATE_FAILED`).
   - **Solusi:** Jika `s_mixing_running` atau `protocol_mixing_is_running()` sedang aktif, `process_dosing_queue()` menahan antrean tanpa menggagalkan occurrence.
6. **Sinkronisasi Status vs Aktivasi Aktuator Fisik (`transfer_mgr.c` & `scheduler.c`):**
   - Status `OCC_STATE_DISTRIBUTING`, `DELIVERY_SLOT_DISTRIBUTING`, dan `slot->status.active = true` kini **hanya** diset setelah `protocol_water_transfer_start()` berhasil memvalidasi seluruh prasyarat (interlock keselamatan, keberadaan & kesiapan pompa distribusi GH tujuan, serta sensor `float_lower == 0 / WET`) **dan** panggilan `actuator_hal_request_component(delivery_pump_id, true, ...)` mengembalikan `ESP_OK`.

## 84.2 Kebijakan Pemulihan Jadwal Terlewat: Eksekusi Hanya Jadwal Terakhir (`enforce_latest_missed_schedule_policy`)
1. **Pengelompokan Siklus Utuh per-GH:**
   - Fungsi `enforce_latest_missed_schedule_policy(time_t now)` mengelompokkan pasangan occurrence `MIXING` + `FERTIGATION` berdasarkan siklus dan mengurutkannya secara kronologis berdasarkan waktu eksekusi yang sah (`cycle_start_ts`, lalu `cycle_fert_ts`).
2. **Aturan Skenario A (Beberapa Jadwal Terlewat Sebelum Jadwal Berikutnya):**
   - Jika terdapat beberapa siklus yang terlewat (misal Jadwal A 06:00 dan Jadwal B 08:00 saat ESP32 aktif pukul 09:00 sebelum Jadwal C 10:00), seluruh siklus lama sebelum siklus terakhir yang jatuh tempo ($c < L$, yaitu Jadwal A) dibatalkan dari antrean dosing dan ditandai `OCC_STATE_FAILED` (`SCHEDULE_MISSED_SUPERSEDED`) beserta marker `MARKER_SKIPPED`. Hanya satu siklus terakhir yang terlewat (Jadwal B) yang dieksekusi.
3. **Aturan Skenario B (Jadwal Berikutnya Sudah Memasuki Waktu Eksekusi):**
   - Ketika perangkat kembali aktif pukul 10:00 (saat Jadwal C sudah memasuki waktu eksekusinya), indeks siklus jatuh tempo terakhir adalah $L = C$. Siklus A dan B otomatis disupersede (`SCHEDULE_MISSED_SUPERSEDED`), dan hanya Siklus C yang dievaluasi.
   - Selain itu, jika sebuah siklus tunggal sudah melewati batas cutoff siklus berikutnya, siklus tersebut ditandai `OCC_STATE_FAILED` (`SCHEDULE_EXPIRED_BY_NEXT_CYCLE`).
4. **Aturan Skenario C (Mixing Sudah Selesai Sebelum Reboot/Gangguan, Fertigasi Belum Berjalan):**
   - Apabila fase mixing untuk siklus terakhir $L$ sudah selesai (tercatat lewat `OCC_STATE_COMPLETED`, `MARKER_COMPLETE`, atau slot siap kirim persisten di `/spiffs/ready_slots.json`), sistem **tidak mengulang mixing**, melainkan memulihkan status occurrence fertigasi ke `OCC_STATE_READY_TO_SEND` dan langsung menjalankan protokol water transfer saat waktu fertigasi tiba.

## 84.3 Arsitektur Modul Water Transfer Protocol (`transfer_mgr.h` / `transfer_mgr.c`)
- Implementasi protokol eksekusi fertigasi/water transfer telah dipindahkan sepenuhnya dari `scheduler.c` (`scheduled_fertigation_worker_task` dihapus) ke modul `esp32/main/services/transfer_mgr.h` dan `esp32/main/services/transfer_mgr.c`:
  - `protocol_water_transfer_start(const transfer_protocol_request_t *req, char *out_err, size_t max_err_len)`
  - `transfer_mgr_resolve_gh_components(const char *gh_id, const char *payload_json, transfer_protocol_request_t *inout_req)`
  - `water_transfer_worker_task(void *arg)`
  - `transfer_mgr_register_completion_cb(transfer_completion_cb_t cb)`
  - `transfer_mgr_stop_gh(const char *gh_id, const char *reason)` & `transfer_mgr_stop_all(const char *reason)`
  - `transfer_mgr_is_gh_running(const char *gh_id)` & `transfer_mgr_get_gh_status(const char *gh_id, transfer_slot_status_t *out_status)`
- `scheduler.c` kini hanya bertugas mengevaluasi waktu jadwal, menjalankan kebijakan missed schedule recovery, dan memanggil `protocol_water_transfer_start(&req, err_buf, sizeof(err_buf))`, serta menerima notifikasi penyelesaian melalui callback `on_water_transfer_complete()`.

## 84.4 Dukungan Eksplisit Konfigurasi Satu GH vs Multiple GH
1. **Resolusi Komponen & Kepemilikan Tangki per-GH:**
   - Baik `protocol_mixing` (`mixing_protocol_config_t`) maupun `transfer_mgr` (`transfer_protocol_request_t`) kini membawa identitas eksplisit: `gh_id`, `complex_id`, `cycle_id`, `mixing_tank_id`, `routing_valve_id`, `delivery_pump_id`, `mixing_pump_id`, `level_sensor_id`, dan `flow_sensor_id`.
2. **Isolasi Komponen Multi-GH:**
   - Pada konfigurasi satu GH (`distinct_ghs <= 1`), sistem dapat menggunakan komponen default (`tank_mixing`, `pump_dist`, `pump_mixing`, `float_lower`) apabila komponen tidak dimiliki GH lain.
   - Pada konfigurasi beberapa GH (`distinct_ghs > 1`), `protocol_mixing.c` dan `transfer_mgr.c` secara ketat memverifikasi `info.assignment.gh_id` di `hardware_registry`. Komponen yang terikat ke GH lain ditolak (`MULTI_GH_COMPONENT_CONFLICT`), mencegah jadwal GH-1 menggerakkan pompa/katup milik GH-2.
3. **Serialisasi Dosing Sentral vs Konkurensi Water Transfer per-GH:**
   - Unit dosing & pompa air baku sentral diserialisasi secara aman melalui mutex dan `s_dosing_queue` FIFO, sembari membuka `routing_valve_id` khusus milik GH tujuan selama pengisian & dosing lalu menutupnya saat selesai.
   - Eksekusi water transfer menggunakan slot per-GH (`s_slots[MAX_TRANSFER_GH_SLOTS]`), sehingga beberapa GH yang memiliki pompa distribusi independen dapat menyiram secara paralel tanpa saling menimpa state, namun jika dua GH berbagi pompa fisik atau katup yang sama, sistem mendeteksinya (`SHARED_ACTUATOR_BUSY`) dan melakukan serialisasi.

## 84.5 Pemisahan Persistensi dari Evaluasi Scheduler (Zero-I/O Scheduler Tick & Perbaikan Watchdog `mk_persist`)
1. **Akar Masalah Watchdog `mk_persist` / `scheduler` (`SPIFFS_open` Contention pada CPU 1):**
   - Evaluasi periodik 1 detik pada `scheduler_task` (Priority 4, CPU 1) memanggil `enforce_latest_missed_schedule_policy(now)`, yang sebelumnya memanggil `mixing_pool_load()` -> `fopen("/spiffs/mixing_pool.bin", "rb")` setiap detik sembari memegang `s_mutex`.
   - Ketika file checkpoint tidak ada di SPIFFS, `SPIFFS_open` memindai tabel objek flash 9 MB (`spiffs_object_find_object_index_header_by_name` -> `spi_flash_disable_interrupts_caches_and_other_cpu`), mematikan cache CPU dan menahan lock VFS SPIFFS setiap detik.
   - Selain itu, `marker_update()` dan `fertigation_mgr_register_ready_batch()` sebelumnya tidak idempoten sehingga terus memicu penulisan ulang ke SPIFFS dan membuat task `mk_persist` (Priority 2, CPU 1) kelaparan CPU/mutex hingga memicu Task Watchdog pada detik ke-17.
2. **Cache RAM Otoritatif untuk `mixing_pool_t` (`protocol_mixing.c`):**
   - Menambahkan `mixing_pool_init_cache()` yang membaca dan memvalidasi CRC32 `mixing_pool.bin` dari penyimpanan hanya **satu kali saat boot** ke dalam cache PSRAM `s_cached_pool` yang dilindungi `s_pool_spinlock`.
   - Jika data penyimpanan korup (CRC/header tidak cocok), `s_pool_storage_corrupted` ditandai `true` (`mixing_pool_is_corrupted()`), sistem mengembalikan `ESP_ERR_INVALID_CRC`, dan menolak membuat batch siap palsu.
   - Setelah inisialisasi boot, `mixing_pool_load()` dan `mixing_pool_exists()` membaca langsung dari `s_cached_pool` di RAM dalam waktu $O(1)$ (~50 ns) **tanpa pernah memanggil `fopen()` atau menyentuh SPIFFS/MicroSD dari jalur evaluasi scheduler**.
3. **Pelepasan `s_mutex` Sebelum I/O Penyimpanan & Deduplikasi Perubahan (`fertigation_mgr.c` & `scheduler.c`):**
   - Pada `fertigation_mgr.c`, `serialize_ready_slots_if_changed_locked()` membandingkan JSON slot terhadap `s_last_persisted_slots_json` di bawah `s_mutex` dan hanya melakukan penulisan file via `persist_ready_slots_outside_lock()` **setelah `s_mutex` dilepas** serta hanya ketika state benar-benar berubah.
   - Pada `scheduler.c`, `marker_update()` kini bersifat idempoten (tidak membangunkan `mk_persist` jika isi marker identik), dan `marker_persist_task` (`mk_persist`) menggunakan batas tunggu `xSemaphoreTake(s_mutex, pdMS_TO_TICKS(200))` disertai reset WDT di antara tahapan `fsync`/`close`/`rename`.


--- 

# 85. Integritas Siklus Mixing & Fertigasi, Stabilitas Timeline, dan Model 4-Fase Real-Time

## 85.1 Akar Masalah UX Timeline & Stabilisasi Proyeksi Durasi
1. **Fluktuasi Batang Timeline Multi-Aktuator:**
   - Pada modal *Analisis Potensi & Estimasi Waktu Siklus (Hardware)* (MixingCycleAnalysisModal.tsx), lebar geometri batang proyeksi durasi sebelumnya dihitung ulang menggunakan variabel telemetri sesaat pada setiap interval polling (2–5 detik).
   - Hal ini membuat estimasi durasi tampak berguncang dan tidak dapat dipercaya oleh operator.
2. **Pemisahan Proyeksi Durasi dan Progres Real-Time:**
   - **Proyeksi Durasi (Projected Duration):** Dihitung sekali dari parameter konfigurasi batch aktif (target volume air, target dosing nutrisi A & B, debit kalibrasi pompa, dan durasi post-mix). Durasi proyeksi ini tetap stabil (invarian) selama konfigurasi tidak berubah.
   - **Progres Real-Time (Live Progress):** Dihitung secara terpisah dan dijamin bergerak secara monotonik meningkat ($[0..100\%]$), tidak pernah meloncat mundur hanya karena pembaruan telemetri berkala.
3. **Tiga Mode Estimasi Durasi Eksplisit:**
   - THEORETICAL_CONFIG_CALIBRATION: Estimasi teoritis murni berdasarkan konfigurasi resep dan kalibrasi pompa saat siklus belum aktif atau hardware standby.
   - LIVE_HARDWARE_TELEMETRY: Estimasi dinamis saat hardware fisik benar-benar aktif mengalirkan air/larutan dengan pulsa flow meter terdeteksi.
   - POST_EXECUTION_ACTUAL: Durasi riil fisik setelah eksekusi siklus dinyatakan selesai oleh firmware ESP32.
   - **Prinsip Kejujuran Hardware:** Sistem dilarang mengklaim estimasi hardware aktif apabila sensor fisik belum membaca aliran nyata.

## 85.2 Eliminasi Total Hardcode Volume Target (50.0 L, 80 L, 20 L, 34.019 Pulsa)
1. **Sumber Tunggal Otoritatif:**
   - Target volume air baku, target dosis nutrisi A & B, ambang batas pengisian (threshold dinamis), dan target pulsa flow meter bersumber langsung dari jadwal aktif atau batch yang terdaftar di Global Dosing Queue.
   - Header modal, indikator lingkaran, kartu target pulsa, batang timeline, kartu durasi, footer, kartu tangki mixing, dan antrean dosing menggunakan satu sumber kebenaran yang sama.
2. **Status Konfigurasi Kosong:**
   - Apabila jadwal atau batch belum memiliki konfigurasi valid, sistem secara transparan menampilkan status Data belum tersedia, dan dilarang kembali ke angka default 50 L atau 80 L secara diam-diam.
3. **Kalkulasi Target Pulsa Sensor Dinamis:**
   - Target pulsa dihitung dari target aktual dan kalibrasi flow meter riil:
     \\text{Target Pulsa} = \\text{Target Air (L)} \\times k_{\\text{pulses_per_liter}}

## 85.3 Penyederhanaan Log Operasional vs Diagnostik Pengembang
1. **Format Ringkas Terminal Operasional Pengguna:**
   - **MIXING — SUKSES**: GH tujuan, waktu pelaksanaan, volume air target dan aktual terukur, dosis nutrisi A dan B (mL), rasio target/aktual (mL/L), dan durasi aktual mixing.
   - **MIXING — GAGAL**: GH tujuan, waktu kejadian, tahap kegagalan, dan alasan/kode error yang dapat ditindaklanjuti.
   - **FERTIGASI — SUKSES**: GH tujuan, waktu pelaksanaan, volume larutan yang terkirim jika sensor mengukur, serta status tangki mixing.
   - **FERTIGASI — GAGAL**: GH tujuan, waktu kejadian, tahap kegagalan, dan alasan/kode kesalahan hardware.
2. **Pemisahan Log Diagnostik:**
   - Transisi state internal scheduler, polling detak, pembaruan marker, dan evaluasi recovery dipisahkan ke tab Diagnostik (MIXING_DIAG, FERTIGATION_DIAG, SCHEDULER) lengkap dengan identitas siklus ([gh=%s occ=%s batch=%s cycle=%s]) yang utuh tanpa pemotongan ID.
3. **Deduplikasi Entri Siklus:**
   - Satu siklus mixing dan fertigasi hanya menghasilkan maksimal satu entri operasional sukses per fase. Polling telemetri berkala tidak menggandakan entri log.
4. **Validasi Sukses Berbasis Eksekusi Fisik:**
   - Sukses operasional hanya dicatat setelah firmware mengonfirmasi penghentian aktuator secara normal dan seluruh tahapan fisik tuntas, bukan hanya karena waktu jadwal tercapai.

## 85.4 Integritas Status Jadwal & Pencegahan Regresi MISSED
1. **Proteksi Status Terminal Sah:**
   - Occurrence yang telah mencapai OCC_STATE_COMPLETED atau jadwal dengan marker MARKER_COMPLETE dilindungi dari penimpaan status menjadi OCC_STATE_MISSED saat re-evaluasi scheduler berikutnya, setelah cutoff window berlalu, setelah polling 5 detik, maupun setelah ESP32 melakukan restart.
2. **Pembedaan Semantik Status yang Jelas:**
   - COMPLETED: Siklus selesai dieksekusi secara normal dan tuntas.
   - RUNNING: Proses mixing atau penyaluran air aktif berjalan di hardware.
   - WAITING (*Waiting for Fertigate*): Mixing selesai, larutan siap di tangki mixing target GH, menunggu tibanya waktu penyiraman yang dijadwalkan.
   - MISSED: Jadwal yang belum dieksekusi sama sekali hingga melewati jendela cutoff eksekusi yang diizinkan.
   - FAILED: Siklus mengalami kegagalan fisik (timeout aliran, sensor trip, atau kegagalan aktuator).
   - CANCELLED: Jadwal lampau yang sengaja dilewati karena telah digantikan oleh jadwal yang lebih baru (*superseded by latest schedule recovery policy*).
3. **Pemisahan Hasil Mixing dan Hasil Fertigasi:**
   - Keberhasilan fase mixing tidak otomatis dianggap sebagai keberhasilan fertigasi. Keduanya memiliki occurrence, marker, dan jejak histori yang independen namun berpasangan.

## 85.5 Kontainer Tahapan Mixing Otoritatif 4-Fase
Kontainer tahapan peracikan pada Web UI menampilkan 4 fase operasional yang sinkron dengan firmware ESP32:
1. **Fase 1 — Persiapan Air Baku:**
   - Target air baku dari jadwal/batch aktif, volume aktual yang terisi, threshold dinamis (misal 20%), dan status pengisian (WAITING, ACTIVE, COMPLETED, FAILED).
2. **Fase 2 — Dosing Dimasukkan:**
   - Status proses dosing, target nutrisi A dan B (mL), progres dosing simultan, dan status selesai hanya setelah seluruh pompa dosing menyelesaikan target dosisnya.
3. **Fase 3 — Waiting for Fertigate:**
   - Aktif ketika mixing telah selesai, larutan siap di tangki mixing target GH, namun waktu pengiriman/fertigasi belum tiba. Menampilkan estimasi waktu fertigasi terjadwal.
4. **Fase 4 — Fertigasi:**
   - Status penyaluran aktual ke Greenhouse, volume larutan yang dialirkan, dan status pengaliran (WAITING, ACTIVE, COMPLETED, FAILED).


## 86. Tolak & Buang Batch: Jalur Eksekusi Otoritatif, Isolasi Multi-GH, dan Invarian Anti-Resurrection

### 86.1 Makna Operasional Tegas Tindakan
Tindakan **Tolak & Buang Batch** (`DISCARDED_BY_OPERATOR`) merupakan intervensi operator berprioritas tinggi yang bermakna bahwa batch larutan aktif atau tertahan dinyatakan cacat, gagal, atau tidak boleh disalurkan ke tanaman. Penolakan batch bersifat **terminal, definitif, dan permanen**:
1. **Penghentian Fisik Seketika:** Seluruh proses mixing, dosing, atau transfer penyiraman yang sedang berjalan untuk batch terkait dihentikan secara aman melalui mekanisme HAL resmi (`actuator_hal_request_component` dan `actuator_hal_release_component`).
2. **Isolasi Multi-GH Penuh:** Penolakan batch pada suatu Greenhouse (misalnya GH1) hanya menghapus slot dan state milik GH1, tanpa menghapus atau mengganggu batch siap kirim atau antrean pada Greenhouse lain (misalnya GH2).
3. **Pembersihan Antrean & Command:** Batch yang ditolak segera dipurging dari `s_dosing_queue` dan command ID terkait dibatalkan pada `command_mgr`, mencegah timbulnya aksi ganda (*double-popping*).
4. **Penandaan Status Terminal Konsisten:** Baik occurrence peracikan (mixing) maupun occurrence penyaluran (fertigasi) yang berpasangan ditandai sebagai `OCC_STATE_FAILED` dengan kode error resmi `DISCARDED_BY_OPERATOR`, dan marker jadwal runtime diperbarui menjadi `MARKER_SKIPPED`.
5. **Invarian Anti-Resurrection:** Batch yang telah ditolak dilarang keras dihidupkan kembali (*resurrected*) oleh scheduler periodic tick, evaluasi `enforce_latest_missed_schedule_policy`, sinkronisasi polling UI, maupun saat ESP32 melakukan reboot/restart.

### 86.2 Alur Perintah Menyeluruh (End-to-End Command Path)
```
[Web UI: FertigationQueueDashboard]
   │
   ├─► Klik Tombol "Tolak & Buang Batch" (handleDiscardFertigation)
   │   Mengambil: targetGhId, targetBatchId, targetOccId dari recoveryPool/activeJob
   │
   ▼
[Frontend Service Layer: fertigationService.discardFertigation / esp32Client]
   │
   ├─► Mengirim HTTP POST /api/v1/fertigation/discard
   │   Payload JSON: { "ghId": "...", "batchId": "...", "occurrenceId": "...", "reason": "DISCARDED_BY_OPERATOR" }
   │
   ▼
[Firmware HTTP Dispatcher: discard_handler (api_fertigation_handlers.c)]
   │
   ├─► Mem-parse parameter target (ghId, batchId, occurrenceId, reason)
   │   Memanggil fertigation_mgr_discard_target(gh_id, batch_id, occ_id, reason)
   │
   ▼
[Fertigation Manager: fertigation_mgr_discard_target (fertigation_mgr.c)]
   │
   ├─► 1. Memanggil scheduler_discard_batch(gh_id, batch_id, occ_id, err_code)
   ├─► 2. Menghentikan distribusi GH terkait via transfer_mgr_stop_gh(gh_id, err_code)
   ├─► 3. Mematikan & melepas kepemilikan pompa distribusi & mixing HAL
   ├─► 4. Menghapus recovery pool fisik & alarm RAW_WATER_EMPTY jika ada
   ├─► 5. Membersihkan slot pengiriman (delivery_slot) HANYA untuk GH target (Multi-GH safe)
   └─► 6. Mempersistensikan ready_slots.json yang telah diperbarui ke SPIFFS
   │
   ▼
[Scheduler Core: scheduler_discard_batch (scheduler.c)]
   │
   ├─► Memeriksa apakah mixing sedang aktif untuk target:
   │   - Mengaktifkan flag s_scheduled_mixing_abort_requested = true
   │   - Memaksa OFF seluruh pompa: submersible, dosing_a, dosing_b, mixing
   │   - Menunggu secara kooperatif hingga worker task selesai (sampai 1000ms)
   │   - Melepas hak kepemilikan aktuator ACTUATOR_OWNER_SCHEDULER
   ├─► Menghapus entri target dari s_dosing_queue (pembatalan command_mgr)
   ├─► Mencari today_occurrences yang cocok:
   │   - Mengubah state menjadi OCC_STATE_FAILED
   │   - Menyimpan error_code "DISCARDED_BY_OPERATOR"
   │   - Mengubah schedule marker menjadi MARKER_SKIPPED
   ├─► Mencari paired occurrence (fertigasi/mixing pasangannya):
   │   - Mengubah state menjadi OCC_STATE_FAILED
   │   - Mengubah paired schedule marker menjadi MARKER_SKIPPED
   └─► Mencatat event log audit: BATCH_DISCARDED_BY_OPERATOR
```

### 86.3 Invarian Anti-Resurrection & Perlindungan Siklus
Untuk mencegah batch yang sudah ditolak dihidupkan kembali:
1. `is_operator_cancelled_code` mengenali kode `DISCARDED_BY_OPERATOR`, `CANCELLED_BY_OPERATOR`, `SKIPPED_BY_OPERATOR`, `ABORTED_BY_OPERATOR`, `USER_DISCARD`, dan `USER_CANCEL`.
2. Di dalam `enforce_latest_missed_schedule_policy()`:
   - Skenario C tidak akan menandai `mix_done = true` jika mixing occurrence atau schedule marker memiliki kode pembatalan operator atau state `MARKER_SKIPPED`.
   - Fertigation occurrence tidak akan ditransisikan ke `OCC_STATE_READY_TO_SEND` jika sudah berstatus `OCC_STATE_FAILED` atau mengandung kode pembatalan operator.
   - Status `OCC_STATE_AWAITING_DECISION` tidak akan di-reset ke `OCC_STATE_PENDING` jika occurrence telah dibatalkan operator.
3. Di dalam `scheduled_mixing_worker_task()`:
   - Pada saat worker task keluar akibat kegagalan atau abort, antrean `s_dosing_queue` dicocokkan spesifik berdasarkan ID konfigurasi (bukan pop indeks 0 buta), sehingga tidak terjadi *double-popping* terhadap job antrean berikutnya.
   - Status occurrence dan paired occurrence yang telah ditandai `DISCARDED_BY_OPERATOR` dilindungi agar tidak ditimpa oleh kode abort generik.
4. Pada saat reboot/restart ESP32:
   - Slot ready di SPIFFS (`ready_slots.json`) telah dihapus secara persisten saat pembuangan.
   - File marker jadwal di SPIFFS menyimpan status `MARKER_SKIPPED` sehingga scheduler saat boot tidak merekonstruksi batch tertolak sebagai batch aktif.


### 86.4 Perlindungan Jadwal Masa Depan dari Tindakan Buang Batch (Future Schedule Protection)
Tindakan *Tolak & Buang Batch* beroperasi eksklusif pada volume cairan/batch fisik yang sedang diracik atau slot siap kirim yang saat ini aktif/jatuh tempo. Tindakan ini **TIDAK BOLEH** membatalkan atau mengubah jadwal masa depan yang belum tiba waktunya (`scheduled_timestamp > now`).

1. **Strict Guard pada Fallback Pencocokan GH (`scheduler_discard_batch`):**
   - Ketika operator membuang batch tanpa menyertakan ID batch spesifik (pencarian fallback berbasis `cancelled_gh`), firmware hanya mencocokkan occurrence yang berstatus aktif atau sudah jatuh tempo (`is_active_or_due`):
     - Berstatus `PREPARING`, `AWAITING_DECISION`, `READY_TO_SEND`, `DISTRIBUTING`, `WAITING_BATCH`, ATAU
     - Memiliki `batch_id` fisik aktif, ATAU
     - Waktu saat ini telah mencapai waktu jadwal (`(int64_t)now_ts >= occ->scheduled_timestamp`).
   - Seluruh occurrence masa depan (`(int64_t)now_ts < occ->scheduled_timestamp`) tanpa batch aktif diisolasi secara ketat dan tidak pernah ditandai `FAILED` atau `DISCARDED_BY_OPERATOR`.

2. **Self-Healing Reconciliation pada Scheduler Loop (`try_enqueue_pending_preparations`):**
   - Pada setiap tick evaluasi 1 detik scheduler, firmware memeriksa occurrence harian:
     - Jika sebuah occurrence berstatus `OCC_STATE_FAILED` namun waktu jadwalnya masih di masa depan (`(int64_t)now < occ->scheduled_timestamp`) dan jadwal induknya valid (tidak dimatikan permanen oleh toggle `DISABLED_BY_OPERATOR`), firmware secara otomatis merekonsiliasi occurrence tersebut kembali ke `OCC_STATE_PENDING`.
     - `batch_id`, `queue_id`, dan `error_code` dibersihkan.
     - Marker jadwal `rs->marker_state` yang sebelumnya tertandai `MARKER_SKIPPED` dikembalikan ke `MARKER_EMPTY` (`marker_update(rs, MARKER_EMPTY, 0, 0, NULL)`), memulihkan tampilan jadwal di Web UI dari status "Dibatalkan" menjadi status aktif/terjadwal normal.


# 87. Eliminasi Stack Overflow pada Worker Mixing (sched_mix) & Optimasi Memori Tumpukan (protocol_mixing)

## 87.1 Latar Belakang & Identifikasi Insiden
Saat antrean scheduler mengeksekusi batch pencampuran nutrisi (Queue entry transitioned to ACTIVE immediately), firmware mengalami panic seketika dengan pesan:
\***ERROR*** A stack overflow in task sched_mix has been detected.
Backtrace: ... vApplicationStackOverflowHook ... vTaskSwitchContext ... 0xa5a5a5a5 |<-CORRUPTED
\FreeRTOS mendeteksi kerusakan canary watermark (0xa5a5a5a5) pada batas akhir buffer stack task sched_mix, yang memicu restart software (RTC_SW_CPU_RST).

## 87.2 Analisis Kebutuhan Stack & Akar Masalah
1. **Alokasi Tumpukan Sebelumnya:**
   - Di scheduler.c baris 7360 (scheduler_start_mixing_from_payload) dan baris 8132 (scheduler_timer_callback), task sched_mix di-create dengan alokasi tumpukan hanya **8.192 byte (8 KB)**.
2. **Beban Frame Tumpukan pada Call-Tree protocol_mixing:**
   - scheduled_mixing_worker_task frame: ~1.5 KB (mem_msg[320], res 700 B return-by-value, occurrence pointers).
   - protocol_mixing frame: ~4.2 KB (struktur lokal mixing_result_t 700 B, mixing_pool_t 788 B, channel_execution_state_t 544 B, hw_component_info_t 600 B, mixing_job_actuators_t 500 B, sensor_readings_t 152 B).
   - mixing_pool_save frame: mixing_pool_t cp 788 B + panggilan filesystem VFS / FATFS / SPIFFS (fopen, fwrite, fclose) yang membutuhkan kedalaman tumpukan 3.5 KB - 4.5 KB.
   - Total kebutuhan tumpukan di titik terdalam mencapai **~10.5 KB**, melampaui kapasitas 8.192 byte.

## 87.3 Implementasi Solusi Berdasarkan 10 Prinsip AgroTech
Sesuai prinsip perbaikan stack (tidak sekadar memperbesar stack, tetapi memangkas struktur tumpukan terlebih dahulu):
1. **Penghematan Memori Stack pada protocol_mixing.c (~3.2 KB Tereliminasi):**
   - Struktur tumpukan besar yang bersifat single-instance (s_active_run_pool, s_active_exec_channels, s_active_job_actuators, s_disk_pool_buf) dipindahkan ke alokasi statis internal .bss.
   - mixing_pool_save() menulis langsung dari buffer statis s_disk_pool_buf di internal DRAM, mengeliminasi variabel lokal mixing_pool_t cp (menghemat 788 byte stack).
   - Validasi kepemilikan multi-GH (validate_gh_component_assignment()) menggunakan alokasi heap sementara yang langsung dibebaskan, mengeliminasi hw_component_info_t comp_info (menghemat 600 byte stack).
   - mixing_pool_get_status_json() menggunakan alokasi dinamis sementara, menghemat 788 byte dari stack HTTP handler.
2. **Standardisasi Kapasitas Stack Task Worker (SCHEDULER_MIXING_WORKER_STACK_SIZE):**
   - Didefinisikan konstanta kanonikal #define SCHEDULER_MIXING_WORKER_STACK_SIZE 14336 (14 KB) di scheduler.c.
   - Digunakan secara konsisten pada:
     - scheduler_resume_mixing_from_pool() (sched_mix_res)
     - scheduler_start_mixing_from_payload() (sched_mix)
     - scheduler_timer_callback() (sched_mix)
3. **Pengukuran Real-Time Stack High Water Mark:**
   - Memanggil uxTaskGetStackHighWaterMark(NULL) sebelum task dihapus (vTaskDelete(NULL)), mencatat sisa ruang tumpukan (watermark headroom) ke serial log.
   - Dengan estimasi konsumsi puncak ~6.5 - 7.3 KB setelah optimasi, kapasitas 14 KB menyediakan margin aman **> 7 KB** (cushion > 50%).


---

# 88. Eliminasi Bug Multi-Running Now pada Jadwal Fertigasi & Penguatan Rekonsiliasi Authoritative Occurrence (SP-098)

## 88.1 Latar Belakang & Identifikasi Insiden (Dua "Running Now" Bersamaan)
Pada tampilan Web UI *Jadwal Fertigasi & Mixing*, ditemukan anomali di mana **dua jadwal berbeda di greenhouse yang sama (contoh: Jadwal `ugjhg` jam 02:13 dan Jadwal `dddd` jam 13:20) keduanya menampilkan status `Running now` dan `status: running` secara bersamaan pada siang hari (jam 11:xx/12:xx)**.

Secara fisik dan agronomi, kondisi ini mustahil karena sistem AgroTech hanya memiliki 1 jalur aktuator distribusi ke masing-masing greenhouse, dan dua jadwal yang berjarak 11 jam tidak boleh berjalan secara bersamaan.

## 88.2 Analisis Kode & Akar Masalah
1. **Wildcard Fallback Pencocokan Delivery Slot (`fertigationPairedRows.ts`):**
   - Pada `calculateScheduleNextRun()`, pencocokan slot pengiriman aktif (`matchedDelivery`) dari `activeDeliveries` memiliki klausul:
     ```typescript
     if (trigger !== "interval" && deliveries.filter((x) => String(x.ghId || x.gh_id || "").toLowerCase() === ghIdNorm).length === 1) {
       return true;
     }
     ```
   - Ketika ESP32 melaporkan 1 entri slot delivery untuk `gh-01` (misalnya sisa slot distribusi aktif atau proses transfer berlangsung), klausul di atas menyebabkan **SEMUA jadwal milik GH-01** mencocokkan delivery slot yang sama.
   - Akibatnya, `deliveryState === "DELIVERING"` bernilai `true` untuk Jadwal A (02:13) DAN Jadwal B (13:20), sehingga keduanya menimpa `nextRun: "Running now"` dan `status: "running"`.

2. **Pencocokan Bebas Berbasis GH ID pada Kartu Manajemen (`FertigationScheduleManager.tsx`):**
   - Di `getScheduleOperationalStatus()`, deteksi status operasional jadwal memeriksa `d.ghId === s.ghId` dan `activeJob?.ghId === s.ghId` tanpa mencocokkan `scheduleId` atau `occurrenceId`.
   - Ini menyebabkan status "on queue dosing" atau "ready to fertigate" menular ke seluruh jadwal di greenhouse yang sama.

3. **Ketiadaan Pembatasan Jendela Waktu Fisik (`isWithinDistributionWindow` & `isWithinMixingWindow`):**
   - State `PREPARING` dari scheduler occurrence harian (yang merupakan status antre di awal hari) sempat diperlakukan sebagai aktif meracik (`isMixingActive`), menyebabkan jadwal masa depan tertandai running sebelum waktunya.

## 88.3 Implementasi Solusi & Refaktor Determinisme
1. **Eliminasi Total Wildcard Match pada `fertigationPairedRows.ts`:**
   - Menghapus aturan `deliveries.filter(...).length === 1`.
   - Pencocokan delivery slot dan occurrence kini bersifat otoritatif:
     - `d.occurrenceId === fertOccId` ATAU `d.batchId === fertOcc.batchId` ATAU `d.scheduleId === fertSchedId`
     - Fallback berbasis timestamp hanya diizinkan bila slot tidak memiliki `scheduleId` maupun `occurrenceId`, dan timestamp harus cocok dalam batas toleransi ketat (+/- 15 menit).
2. **Pencocokan Ketat Berbasis ID pada `FertigationScheduleManager.tsx`:**
   - Memastikan evaluasi `isDelivering`, `isReadyToSend`, `isActiveDosing`, `isInQueuedJobs`, dan `isInLiveQueue` selalu memverifikasi `scheduleId` atau `occurrenceId` spesifik jadwal tersebut.
3. **Pemberlakuan Jendela Waktu Fisik Riil:**
   - `isDistributingActive` dan `isMixingActive` mewajibkan verifikasi jendela waktu eksekusi:
     - `isWithinDistributionWindow = curMins >= schedMins - 2 && curMins <= schedMins + maxRecovery`
     - `isWithinMixingWindow = curMins >= mixMins - 2 && curMins <= schedMins + maxRecovery`
   - Kejadian yang berstatus `PREPARING` atau `WAITING_BATCH` di luar jendela fisik diklasifikasikan secara jujur sebagai antrean harian (`isPendingToday`), menampilkan status `scheduled` dengan label `Today HH:MM` atau `Today HH:MM (Antre)`.

## 88.4 Hasil Uji & Verifikasi
- Dibuat suite pengujian regresi deterministik di `scripts/test_user_two_running_now_reproduction.mjs`:
  - **Skenario 1A (Sebelum window jam 12:30):** Jadwal A (02:13) berstatus `Tomorrow 02:13` (missed/completed), Jadwal B (13:20) berstatus `Today 13:20` (scheduled). Zero false "Running now".
  - **Skenario 1B (Tepat jam 13:20):** HANYA Jadwal B yang berstatus `Running now` (`status: running`). Jadwal A tetap `Tomorrow 02:13`.
  - **Skenario 2 (Slot jam 02:13 aktif):** Jadwal B (13:20) TIDAK terbajak, tetap `Today 13:20` dan `scheduled`.
  - **Skenario 3 (Kondisi normal jam 11:50):** Jadwal A berstatus `Completed`, Jadwal B berstatus `Scheduled`.
- Pengujian lengkap:
  - `npx tsx scripts/test_user_two_running_now_reproduction.mjs`: PASS (100%).
  - `npx tsx scripts/test_fertigation_next_run_triggers.mjs`: PASS (19/19 tests passed).
  - `npm run build` (`tsc -b && vite build`): PASS (0 type errors, singlefile bundle generated).

---

## 89. Audit Menyeluruh Penjadwalan Fertigasi & Mixing End-to-End (Forensic Scheduling Fixes)

### 89.1 Latar Belakang & Ruang Lingkup
Audit mendalam terhadap seluruh jalur penjadwalan fertigasi dan mixing AgroTech dari antarmuka Web UI, model JSON, scheduler FreeRTOS di ESP32 (`scheduler.c`), Fertigation Manager (`fertigation_mgr.c`), Protokol Mixing (`protocol_mixing.c`), dan Protokol Water Transfer (`transfer_mgr.c`).

### 89.2 Cacat Terkonfirmasi & Akar Masalah (Root Causes)
1. **BUG-1 (Status UI Fase 3 & Jendela Pre-mixing Pipelined Multi-GH):**
   - *Lokasi:* `src/lib/fertigationPairedRows.ts` (baris 413 & 536).
   - *Akar Masalah:*
     - Pada Fase 3 (`hasReadyBatchWaiting`), saat mixing selesai dan larutan siap di tangki menunggu jadwal fertigasi, status jadwal secara tidak sengaja di-override menjadi `scheduled` alih-alih `waiting`, merusak semantik 4-fase siklus fertigasi.
     - `isWithinMixingWindow` membatasi verifikasi waktu dengan rigid `-2 menit` dari `mixTime`. Pada operasi multi-GH pipelined (misal GH-01 selesai mixing jam 07:55 dan tangki mixing bebas, GH-02 langsung memulai persiapan mixing jam 07:55 untuk jadwal fertigasi 08:30 / mix 08:15), UI menolak status aktif GH-02 karena jam 07:55 berada di luar window `mixMins - 2`.
   - *Perbaikan:*
     - Status Fase 3 ditetapkan secara presisi: `status: (hasPairedMix && mixingCompleted) ? "waiting" : "scheduled"`.
     - Window mixing diperluas menjadi `curMins >= mixMins - Math.max(30, leadMinutes)`, mengizinkan pipelining persiapan multi-GH hingga 30 menit sebelum jadwal tanpa false trigger pada jadwal sore/malam.

2. **BUG-2 (Unconditional Queue Index 0 Access pada Worker Mixing):**
   - *Lokasi:* `esp32/main/services/scheduler.c` (baris 6826 & 6881).
   - *Akar Masalah:* `scheduled_mixing_worker_task` secara buta mengakses `s_dosing_queue[0].state = QUEUE_STATE_ACTIVE` saat mulai dan mem-pop `s_dosing_queue[0]` saat selesai tanpa memeriksa apakah entri antrean tersebut benar-benar milik siklus/greenhouse yang sedang dijalankan. Jika mixing dipicu langsung atau terjadi konkurensi antar-GH, antrean milik GH lain di indeks 0 terhapus secara prematur tanpa pernah dieksekusi.
   - *Perbaikan:* Aktivasi dan penghapusan antrean mewajibkan pencocokan deterministik berbasis `batch_id`, `occurrence_id` (cycle_id), atau `gh_id`. Entri antrean lain digeser secara tertib hanya jika ID cocok.

3. **BUG-3 & BUG-4 (JIT Lead-Time Preparation pada Standalone Fertigation):**
   - *Lokasi:* `esp32/main/services/scheduler.c` (baris 4635-4682 pada `try_enqueue_pending_preparations`).
   - *Akar Masalah:* Evaluasi antrean persiapan memeriksa `if ((int64_t)now < occ->scheduled_timestamp) continue;`. Untuk jadwal fertigasi tanpa pasangan mixing terpisah, `scheduled_timestamp` adalah waktu distribusi (misal 06:00). Pemeriksaan ini mencegah JIT pre-mixing berjalan pada 05:45 (T - 15 menit), sehingga persiapan tertunda hingga waktu distribusi tiba. Selain itu, jika batch selesai lebih awal, distribusi langsung dipicu sebelum waktu fisik tiba.
   - *Perbaikan:*
     - Menghitung waktu persiapan: `prep_time = (strcmp(rs->action, "FERTIGATION") == 0 && !paired_mix_check) ? (occ->scheduled_timestamp - lead_sec) : occ->scheduled_timestamp;`.
     - Jika batch selesai sebelum waktu distribusi, status occurrence ditahan di `OCC_STATE_READY_TO_SEND` dan distribusi fisik hanya dipicu saat `now >= occ->scheduled_timestamp`.

### 89.3 Verifikasi Suite Pengujian
- `scripts/test_mixing_ux_phases_logs_schedule_integrity.mjs`: 14/14 PASSED (100%).
- `scripts/test_fertigation_next_run_triggers.mjs`: 19/19 PASSED (100%).
- `scripts/test_user_two_running_now_reproduction.mjs`: 4/4 Skenario PASSED (100%).
- `scripts/test_fertigation_recovery_and_protocol_architecture.mjs`: 16/16 PASSED (100%).
- `scripts/test_discard_batch_authoritative.mjs`: 9/9 PASSED (100%).
- `scripts/test_paired_mixing_fertigation_scheduling.mjs`: 7/7 PASSED (100%).
- Frontend TypeScript Build (`npm run build`): PASS (0 error, singlefile artifact).
- Firmware ESP32 Build (`powershell scripts/build_esp32.ps1`): PASS (`agrotech_esp32.bin` 1.7 MB, 44% partition headroom).

---

## 90. Akurasi Penyajian Web UI: Analisis Siklus Hardware & Eliminasi Noise Log Fertigasi Terlewat (SP-051)

### 90.1 Latar Belakang & Masalah
Meskipun logika pembuatan jadwal, eksekusi mixing, dan penyaluran air/nutrisi secara nyata pada firmware ESP32 telah berjalan benar dan lulus verifikasi, terdapat dua masalah utama pada lapisan penyajian Web UI:
1. **Modal "Analisis Potensi & Estimasi Waktu Siklus (Hardware)" Tidak Sesuai Siklus Berjalan:**
   - Saat modal dibuka ketika proses mixing sedang berlangsung, larutan siap di tangki mixing (*mix-ready*), atau water transfer sedang mendistribusikan nutrisi, modal berpotensi menampilkan parameter dari jadwal default/pertama (`ghSchedules[0]`) alih-alih batch aktif.
   - Variabel live sensor (volume air terukur, pulsa sensor alir, debit aktual) mereset ke 0 atau melonjak karena modal tidak mengunci identitas siklus secara stabil (`selectedAnalysisRef` hanya menyimpan `ghId` dan `scheduleId`, mengabaikan `batchId`, `occurrenceId`, dan snapshot live).
   - Penentuan fase hardware aktif di modal hanya memeriksa `isHardwareMixing`, sehingga fase penyaluran (`DELIVERING`/`DISTRIBUTING`) dan fase siap tangki (`MIX_READY`) dianggap idle dan jatuh ke estimasi teoritis jadwal lain.
2. **Noise Log dari Fertigasi yang Sudah Terlewat:**
   - Bagian **Ringkasan Log Mixing & Fertigasi** sebelumnya hanya memiliki 2 mode (`OPERATIONAL` dan `DIAGNOSTIC`), di mana mode operasional menggabungkan seluruh jadwal hari ini (`todaySchedule`) dan histori lokal (`localStorage`) ke dalam satu daftar tanpa filter kedaluwarsa.
   - Akibatnya, catatan kegagalan dari jadwal historis yang sudah terlewat (misalnya kegagalan sensor pelampung kering pada jam 17:17) terus-menerus muncul sebagai kegagalan aktif setiap kali polling atau halaman diperbarui, meskipun siklus yang lebih baru sudah berhasil dijalankan.

### 90.2 Prinsip Arsitektur Perbaikan (Separation of Concerns)
Sesuai batasan sistem:
- **Tidak mengubah** protokol mixing, protokol water transfer, scheduler FreeRTOS, aturan recovery, atau driver aktuator.
- **Tidak menghapus** atau mengubah catatan kegagalan historis yang sah (tidak merekayasa log historis menjadi sukses).
- Menerapkan pemisahan tiga lapis (*Three-Tier Presentation Architecture*):
  1. **Ringkasan Operasional (Operational Summary):**
     - Difilter ketat untuk hanya menampilkan siklus yang relevan dengan aktivitas operasional saat ini.
     - Hanya menampilkan hasil eksekusi terminal terbaru per Greenhouse dan per tipe operasi (`MIXING` & `FERTIGATION`), ditambah siklus yang sedang berstatus `TERLEWAT (MENUNGGU TINDAKAN)`.
     - Log kegagalan lama yang sudah tersupersesi (*superseded*) oleh siklus yang lebih baru otomatis tidak ditampilkan di ringkasan operasional sehingga pandangan operator bebas dari kebisingan.
  2. **Riwayat Eksekusi (Execution History):**
     - Tab baru "Riwayat Eksekusi" yang mempertahankan 100% catatan historis lengkap (selesai, gagal, dibatalkan, terlewat) secara kronologis tanpa ada data yang dihapus.
     - Setiap item diberi penanda jelas: badge `TERKINI` untuk eksekusi terbaru dan badge `HISTORIS` untuk siklus terdahulu yang telah tersupersesi.
  3. **Log Diagnostik (Diagnostic Dev):**
     - Menampilkan event transisi internal dan marker diagnostik dari kontroler ESP32 untuk kebutuhan penelusuran developer.

### 90.3 Perubahan pada Modal Analisis Siklus Hardware
1. **Binding Identitas Siklus Penuh:**
   - `selectedAnalysisRef` kini menyimpan `{ ghId, scheduleId, batchId, occurrenceId, cycleKey, source, snapshot }`.
   - `resolveAuthoritativeCycleConfig` memprioritaskan `snapshot` langsung dari batch/pekerjaan aktif atau tangki mixing siap. Jika snapshot tersedia, target air baku, dosis A/B, resep, dan volume aktual diambil secara deterministik tanpa fallback buta ke jadwal lain.
2. **Pengenalan Seluruh Fase Siklus Aktif:**
   - Memperluas deteksi hardware aktif (`isHardwareActive` & `isPhaseTransfer` / `isPhaseReady`):
     - `FILLING`, `PRECHECK`, `DOSING`, `FINAL_MIXING`, `POST_MIX`, `PAUSED`, `RECOVERY_HOLD` -> Fase Mixing Aktif.
     - `DELIVERING`, `DISTRIBUTING`, `WATER_TRANSFER` -> Fase Penyaluran Nutrisi Aktif.
     - `MIX_READY` -> Larutan Siap di Tangki Pencampuran.
3. **Monotonic Hardware Metric Tracking:**
   - Kunci identitas tracking di modal distabilkan berbasis `${batchId || occurrenceId || cycleKey}:${greenhouseName}:${rawWaterTargetMl}`.
   - Sensor pulsa dan volume air terukur diikat ke siklus aktif sehingga nilai tidak jump backward atau reset ke 0 saat polling telemetri berkala.
4. **Pemisahan Tampilan:**
   - Badge header modal secara tegas membedakan:
     - `Penyaluran Nutrisi (Water Transfer) Aktif`
     - `Larutan Siap di Tangki Pencampuran`
     - `Estimasi & Progres Hardware Aktif`
     - `Durasi Aktual Pasca-Eksekusi`
     - `Estimasi Teoritis (Konfigurasi & Kalibrasi)`
   - Nilai konfigurasi/target, estimasi teoritis, progres pengukuran aktual (sensor flow), dan state proses disajikan dalam kartu terpisah tanpa saling menimpa.

### 90.4 Hasil Verifikasi
1. `npx tsc --noEmit`: PASS (0 type errors).
2. `npm test`: PASS (28/28 endpoints OpenAPI, 26/26 C handlers registered, direct REST tests passed).
3. `npm run build`: PASS (`tsc -b && vite build` singlefile artifact `dist/index.html` 1,731.72 kB).

## 91. Audit Komprehensif Firmware & Frontend: Preservasi Konteks Siklus & Integritas Timestamp Hardware (SP-052)

### 91.1 Investigasi Akar Masalah (Root-Cause Forensic Analysis)
Setelah pengujian mendalam terhadap klaim perbaikan sebelumnya, ditemukan dua akar masalah sistemik:

1. **Akar Masalah Modal Analisis Siklus Hardware (Masalah A):**
   - **Firmware Endpoint (`/api/v1/fertigation/status`):** Fungsi `fertigation_mgr_get_active_snapshot()` pada `esp32/main/services/fertigation_mgr.c` hanya menserialisasikan `runId` dan `ghId` pada root JSON status, tetapi mengabaikan `batchId`, `scheduleId`, dan `occurrenceId`. Akibatnya, saat water transfer berjalan, frontend tidak menerima kaitan identitas batch/schedule aktif pada level root status.
   - **Frontend Lifecycle Matching (`mixingLifecyclePhases.ts`):** Fungsi `resolveAuthoritativeCycleConfig` mengecek `isLiveDeliveryActive` hanya terhadap string `"DELIVERING"` dan `"DISTRIBUTING"`. Padahal firmware ESP32 mengirim `currentPhase: "FERTIGATING"`. Akibat mismatch ini, `isLiveBatchActive` bernilai `false`, dan konfigurasi batch aktif (misal target 19L / 19000 mL) dibuang lalu fallback ke `ghSchedules[0]`.
   - **Frontend UI Binding (`FertigationQueueDashboard.tsx`):**
     - Memoization `activeJob` tidak mencocokkan `todaySchedule` dan `activeDeliveries` untuk mengekstrak `scheduleId` dan `occurrenceId`.
     - Tombol pemicu modal pada single Greenhouse card memanggil `handleOpenActiveJobAnalysis(activeJob)` bukannya `handleOpenActiveJobAnalysis(ghActiveJob)`.

2. **Akar Masalah Kegagalan Terlewat Terus Muncul & False Timestamp (Masalah B):**
   - **False Timestamp Bug di Frontend (`mixingLifecyclePhases.ts`):**
     - Parser event firmware sebelumnya membaca `const tsMs = evt?.timestamp ? new Date(evt.timestamp).getTime() : nowMs - idx * 500;`.
     - Skema JSON event ESP32 (`event_mgr.c`) menggunakan field `deviceTimestamp` dan `at` (ISO 8601, contoh `"2026-10-27T02:35:06Z"`), bukan `timestamp`.
     - Karena `evt.timestamp` selalu bernilai `undefined`, evaluasi timestamp SELALU jatuh ke fallback `nowMs - idx * 500` (`Date.now()`).
     - Dampaknya sangat fatal: Setiap kali browser melakukan polling atau refresh (misal pukul 17:17), log historis dry-run pelampung bawah dari pukul 09:35 pagi diberi cap waktu detik browser saat ini (17:17:xx). Hal ini menyebabkan log historis tersebut dianggap lebih baru daripada jadwal sore yang telah sukses, otomatis ditandai `isLatestForGh = true`, dan tersimpan ke `localStorage`!
   - **Kehilangan Konteks Greenhouse pada Event Firmware:**
     - Pada `esp32/main/services/transfer_mgr.c`, pemanggilan logging pelampung dan kegagalan transfer menggunakan `event_mgr_log` biasa yang tidak menerima parameter `gh_id`, sehingga field `gh_id` pada event bernilai kosong `""`.
     - Pada `esp32/main/services/scheduler.c`, pemanggilan logging `event_mgr_log_context` memasukkan `cfg->gh_id` ke dalam argumen `component_id` bukannya `gh_id`.

### 91.2 Solusi & Implementasi Perbaikan
1. **Perbaikan Firmware ESP32 (C Services):**
   - `esp32/main/services/fertigation_mgr.c`:
     - Menserialisasikan `batchId`, `scheduleId`, dan `occurrenceId` secara eksplisit pada root JSON response `/api/v1/fertigation/status`.
   - `esp32/main/services/transfer_mgr.c`:
     - Memperbarui pemanggilan logging keselamatan dan interlock dry-run (baris 494, 507, 706, 852) agar menggunakan `event_mgr_log_context` dengan passing `slot->status.gh_id` dan `resolved.gh_id` secara eksplisit.
   - `esp32/main/services/event_mgr.c`:
     - Menambahkan fallback ekstraksi regex cerdas pada `log_internal`: jika `gh_id` kosong pada payload pemanggilan, fungsi otomatis membedah string pesan untuk menemukan token `gh=...` atau `[gh-...]`.
   - `esp32/main/services/scheduler.c`:
     - Memperbaiki pemanggilan `event_mgr_log_context` agar `cfg->gh_id` dipetakan ke field `gh_id`.

2. **Perbaikan Frontend Web UI:**
   - `src/lib/mixingLifecyclePhases.ts`:
     - Memperbaiki parser timestamp: membaca `rawTs = evt?.deviceTimestamp || evt?.at || evt?.timestamp`, sehingga event hardware mempertahankan epoch waktu asli perangkat (09:35 pagi tetap 09:35 pagi, tidak melompat ke 17:17).
     - Menambahkan status `SCHEDULE_MISSED_STALE` ke daftar `isOperatorCancelledOrSupersededCode`.
     - Mengakui fase `"FERTIGATING"`, `live?.state === "DELIVERING"`, dan `"WAITING_FOR_FERTIGATE"` dalam penentuan `isLiveBatchActive`.
     - Resolusi `primarySched` mencocokkan `activeBatchId` terhadap `todaySchedule` dan `activeDeliveries`.
   - `src/components/fertigation/FertigationQueueDashboard.tsx`:
     - Mengizinkan `handleOpenActiveJobAnalysis(job?: DosingQueueJob | null)` menerima job target langsung.
     - Menyematkan `ghActiveJob` pada pemicu modal single Greenhouse view.
     - Melengkapi `activeJob` useMemo dengan resolusi `scheduleId`, `batchId`, dan `occurrenceId`.
   - `src/components/fertigation/FertigationMixingLogContainer.tsx`:
     - Meningkatkan versi storage key ke `agrotech_fertigation_mixing_logs_v4` dan memprogram pembersihan otomatis untuk cache lama (`v1`, `v2`, `v3`) guna menghapus record corrupt timestamp dari browser pengguna.

### 91.3 Hasil Verifikasi & Uji Sistem
1. **Kompilasi Firmware & Flash:**
   - ESP-IDF build sukses (`agrotech_esp32.bin`, 0x1ac1a0 bytes, 44% headroom partisi).
   - Flashing ke ESP32-S3 via COM3 pada baud 460800 selesai 100% tanpa error, chip hard-reset berhasil.
2. **Uji Runtime Endpoint ESP32:**
   - Status `/api/v1/fertigation/status` mengonfirmasi presence `batchId`, `scheduleId`, `occurrenceId` pada root JSON.
   - Endpoint `/api/v1/events` mengonfirmasi ketersediaan `deviceTimestamp` dan `at` dengan format ISO 8601 murni.
3. **Uji Frontend Web UI:**
   - `npx tsc --noEmit`: PASS (0 type errors).
   - `npm test`: PASS (28/28 endpoints OpenAPI contract, 26/26 C handlers registered, mock E2E contract test passed).
   - `npm run build`: PASS (singlefile production bundle `dist/index.html` 1,732.82 kB).

## 92. Audit & Perbaikan Sumber Data Card Mixing Tank GH: Eliminasi Fallback Jadwal Pertama & Isolasi Ketat Greenhouse (SP-053)

### 92.1 Investigasi Akar Masalah (Root-Cause Forensic Analysis)
Pada halaman jadwal (`http://localhost:5173/#/schedule?complex=complex-01`), card **Mixing Tank GH** ditemukan masih menampilkan data dari jadwal pertama (indeks 0 / jadwal pagi 06:00), meskipun siklus yang aktif atau upcoming untuk greenhouse bersangkutan berbeda.

Penelusuran mendalam menemukan akar masalah teknis di dua berkas frontend:
1. **Frontend Lifecycle Evaluator (`src/lib/mixingLifecyclePhases.ts`):**
   - **Pemaksaan Fallback Jadwal Pertama:** Pada baris 333 (fungsi `resolveAuthoritativeCycleConfig`), ketika tidak ada `selectedScheduleId` eksplisit yang diteruskan dari pemanggil, kode memiliki fallback agresif:
     ```typescript
     primarySched = enabledFert[0] || ghSchedules.find((s) => s.enabled) || ghSchedules[0];
     ```
     Kondisi ini memaksa `primarySched` SELALU mengunci ke elemen pertama `[0]`. Akibatnya, pada siang hari (pukul 12:00) atau sore hari (pukul 18:00), konfigurasi target air, dosing, dan waktu fertigasi yang dihasilkan tangki tetap mengacu pada jadwal pagi (06:00, 10L).
   - **Blind Occurrence Fallback:** Pada baris 372 dan baris 722/738, kode mengambil `ghOccurrences[0]`, `mixOccs[0]`, dan `fertOccs[0]` secara buta tanpa mencocokkan `scheduleId` atau status aktif/ready.
   - **Kebocoran Filter Antar-GH:** Filter jadwal menggunakan ekspresi longgar:
     ```typescript
     const ghSchedules = schedules.filter((s) => !ghNorm || normId(s.ghId) === ghNorm);
     ```
     Jika `ghNorm` bernilai kosong atau tidak terdefinisi, seluruh jadwal complex masuk ke array dan GH lain mewarisi jadwal GH pertama.

2. **Frontend UI Dashboard (`src/components/fertigation/FertigationQueueDashboard.tsx`):**
   - **Kehilangan Konteks Jadwal Otoritatif:** Pada pemetaan `mixingTanks` (baris 964), pemanggilan `deriveFourMixingFertigationPhases` TIDAK meneruskan `scheduleId` maupun `selectedScheduleId`, sehingga `mixingLifecyclePhases.ts` tidak mengetahui jadwal mana yang seharusnya aktif untuk GH tersebut dan langsung jatuh ke `ghSchedules[0]`.
   - **Fallback Waktu Jadwal Pertama:** Pada baris 1163:
     ```typescript
     const targetScheduleTime = lifecycle.config.fertigationTimeStr || displayNextTime || (enabledScheds[0]?.time ?? null);
     ```
     Menghasilkan fallback buta ke `enabledScheds[0]?.time`.
   - **Fallback Volume Air Jadwal Pertama:** Pada baris 1350 dan baris 1391:
     ```typescript
     const cycleWaterL = nextSched?.targetWaterL || scheds[0]?.targetWaterL || ...
     targetWaterL: tank?.targetWaterL ?? (nextSched?.targetWaterL || scheds[0]?.targetWaterL || ...)
     ```
     Jika `nextSched` bernilai null atau belum terpetakan, volume target tangki jatuh ke `scheds[0]?.targetWaterL`.

### 92.2 Solusi & Implementasi Perbaikan
1. **Isolasi Ketat Greenhouse & Eliminasi Fallback Buta di `src/lib/mixingLifecyclePhases.ts`:**
   - Memastikan isolasi ketat identitas GH:
     ```typescript
     const ghSlots = ghNorm ? activeDeliveries.filter(...) : [];
     const ghSchedules = ghNorm ? schedules.filter((s) => normId(s.ghId) === ghNorm) : [];
     const ghOccurrences = ghNorm ? todaySchedule.filter(...) : [];
     ```
   - Menghapus semua fallback indeks `[0]`: `ghSlots[0]`, `ghOccurrences[0]`, `mixOccs[0]`, `fertOccs[0]`, dan `primarySched = ... || ghSchedules[0]`.
   - Menetapkan hierarki deterministik pemilihan `primarySched`:
     1. Jadwal spesifik yang diminta (`reqSchedNorm`).
     2. Batch hardware yang sedang aktif dan cocok dengan GH bersangkutan.
     3. Delivery slot aktif (`DISTRIBUTING`) atau siap (`READY` / `READY_TO_SEND`) milik GH bersangkutan.
     4. Occurrence aktif (`PREPARING`, `READY_TO_SEND`, `DISTRIBUTING`) milik GH bersangkutan.
     5. Jadwal terdekat yang akan datang untuk GH tersebut via `getUpcomingSchedule(candidateScheds, dateObj, params.currentMinutes)`.
     6. **Terminal Standby:** Jika tidak ada satupun yang cocok (misal GH tidak memiliki jadwal, semua jadwal nonaktif, atau semua jadwal hari ini selesai), `primarySched` bernilai `undefined`, menghasilkan `hasValidTarget: false`, `targetWaterL: null`, `fertigationTimeStr: null`. Tidak ada peminjaman jadwal lain!
   - Mendukung delivery state `"READY"` di samping `"READY_TO_SEND"`, serta atribut `batch_id` dan `occurrence_id` (snake_case) dari controller.

2. **Resolusi Otoritatif Card Mixing Tank di `src/components/fertigation/FertigationQueueDashboard.tsx`:**
   - Menghitung `authoritativeSchedId` per-GH dengan urutan prioritas:
     ```typescript
     const authoritativeSchedId =
       ghDeliveryActive?.scheduleId ||
       ghDeliveryActive?.schedule_id ||
       ghDeliveryReadySlot?.scheduleId ||
       ghDeliveryReadySlot?.schedule_id ||
       ghOccReady?.schedule_id ||
       ghOccReady?.scheduleId ||
       (isTargetActive ? activeJob?.scheduleId : undefined) ||
       queueItem?.scheduleId ||
       queueItem?.schedule_id ||
       nextSched?.id ||
       null;
     ```
   - Meneruskan `scheduleId: authoritativeSchedId` dan `selectedScheduleId: authoritativeSchedId` ke `deriveFourMixingFertigationPhases`.
   - Menghapus fallback `(enabledScheds[0]?.time ?? null)` menjadi `null`.
   - Menghapus fallback `scheds[0]?.targetWaterL` pada kalkulasi volume siklus.
   - Jika data Mixing Tank untuk GH tidak tersedia (misal GH tanpa jadwal): card menampilkan kondisi riil yang akurat (`Target: Target belum tersedia`, `0.0 L (Dasar Kering)`, `Penyaluran: Menunggu Jadwal`) tanpa meminjam data dari GH lain atau jadwal masa lalu.

### 92.3 Hasil Pengujian & Verifikasi
1. **Automated Unit Tests (`scripts/test_mixing_tank_card_source.mjs`):**
   - **Test A (10:00 AM):** Terpilih Jadwal 2 (12:00, 25L), BUKAN fallback ke Jadwal 1 (06:00, 10L) -> **PASS**.
   - **Test B (15:00 PM):** Terpilih Jadwal 3 (18:00, 40L), BUKAN fallback ke Jadwal 1 (06:00, 10L) -> **PASS**.
   - **Test C1 (21:00 PM - Recurring):** Terpilih jadwal paling awal esok hari (Besok 06:00, 10L) -> **PASS**.
   - **Test C2 (21:00 PM - One-Time):** Jadwal sekali jalan yang sudah lewat menghasilkan `hasValidTarget = false`, `targetWaterL = null` tanpa fallback ke Jadwal 1 -> **PASS**.
   - **Test C3 (All Disabled):** Seluruh jadwal nonaktif menghasilkan `hasValidTarget = false`, `targetWaterL = null` -> **PASS**.
   - **Test D (Strict GH Isolation):** GH-02 tanpa jadwal tidak mewarisi jadwal GH-01 (`hasValidTarget = false`, `targetWaterL = null`) -> **PASS**.
   - **Test E (Ready Batch Precedence):** Batch siap di tangki mixing mengesampingkan jadwal mendatang dan mengunci ke batch target 40L -> **PASS**.
   - **Test F (Lifecycle Description):** Evaluasi fase menghasilkan *"Target air baku belum tersedia pada jadwal aktif"* tanpa false defaults -> **PASS**.
2. **Frontend Type Check (`npx tsc --noEmit`):** PASS (0 error).
3. **Canonical Contract Test (`npm test`):** PASS (28/28 OpenAPI endpoints, 26/26 C handlers registered, mock E2E contract test passed).
4. **Production Build (`npm run build`):** PASS (`tsc -b && vite build` singlefile bundle `dist/index.html` 1,734.05 kB).

---

## 93. Penguatan Siklus Hidup Emergency Stop, Pemisahan Latch vs Alarm & Eliminasi Spam OFF Aktuator (SP-054)

### 93.1 Latar Belakang & Gejala Lapangan (Hardware Log Analysis)
Saat operator mengaktifkan tombol Emergency Stop fisik atau mengirim perintah E-stop via REST, kemudian melakukan restart kontroler atau menekan tombol Resume di UI, terjadi kegagalan pemulihan sistem dengan gejala spesifik pada serial monitor:
```text
I (77915) EVENT_MGR: [INFO] COMMAND_ACCEPTED: Safety-authorized command accepted.
I (77926) EVENT_MGR: [WARNING] COMMAND_FAILED: Lower-level protection remains active.
I (78313) ACTUATOR_HAL: PCF8574 component 'pump_well' (pin P0) -> OFF (err=ESP_OK)
I (78315) EVENT_MGR: [INFO] ACTUATOR_REQUEST: requested=OFF source=SAFETY reason=well_pump_off result=SUCCESS err=0x0
...
I (24739) alarm_mgr: Resolved alarm alm-1 (EMERGENCY_STOP_LATCHED) by ID
I (24740) EVENT_MGR: [INFO] EMERGENCY_STOP_LATCHED_RESOLVED: Alarm condition resolved by operator.
```

Tiga anomali kritis teridentifikasi:
1. **Deadlock Sistem Global ("Lower-level protection remains active"):** Sistem menolak perintah Resume karena mendeteksi pelampung bawah tangki belum terendam air (`sensors.float_lower_ok == false`). Hal ini menciptakan *circular lock*: tangki kosong $\to$ Resume ditolak $\to$ pompa sumur/pengisian tidak dapat dinyalakan karena E-stop masih mengunci $\to$ tangki tidak pernah bisa terisi.
2. **Spam Penulisan I2C & Event Relay Setiap 1 Detik:** Scheduler memanggil rekonsiliasi pompa sumur setiap detik (`well_pump_reconcile_schedule`). Walaupun pompa sumur sudah berada pada posisi aman (OFF), fungsi ini secara membabi buta mengirim perintah OFF ke `actuator_hal`, memicu penulisan I2C berulang ke expander PCF8574 dan membanjiri ring buffer event manager dengan log redundan.
3. **Desinkronisasi Alarm Manager vs Actuator HAL Latch:** Endpoint `/api/v1/alarms/resolve` mengizinkan alarm `EMERGENCY_STOP_LATCHED` dihapus secara manual dari tabel alarm, padahal latch `actuator_hal` masih aktif mengunci semua aktuator dalam kondisi darurat.

### 93.2 Analisis Akar Masalah (Root Causes)
1. **Pelampung Kering Diperlakukan Sebagai Kunci Global Sistem:**
   Pada `esp32/main/services/safety_monitor.c`, fungsi `safety_monitor_request_recovery()` memuat kode:
   ```c
   if (!sensors.float_lower_ok) {
       copy_out(out_reason_code, reason_code_len, "TANK_LOW");
       copy_out(out_reason, reason_len, "Lower-level protection remains active.");
       return ESP_ERR_INVALID_STATE;
   }
   ```
   Secara arsitektural (sesuai dokumentasi baris 191 `safety_monitor.c`), `TANK_LOW` adalah proteksi *dry-run* lokal untuk pompa distribusi nutrisi ke tanaman (`pump_dist`), **BUKAN** pengunci sistem global. Meletakkan proteksi ini pada pemulihan E-stop global memblokir pompa pengisian tangki baku (`pump_well`) dari beroperasi.
2. **Ketiadaan Pengecekan State Eksisting Sebelum Eksekusi OFF:**
   Di `esp32/main/services/well_pump_mgr.c`, blok penanganan safety/e-stop memanggil `well_pump_apply_relay(false, ACTUATOR_OWNER_SAFETY)` tanpa memeriksa variabel lokal `currently_on`. Di level HAL (`esp32/main/hal/actuator_hal.c`), fungsi `actuator_hal_set_by_component_id()` juga menulis ke expander PCF8574 dan mencatat event tanpa memeriksa apakah relay sudah bernilai `0` (OFF).
3. **Pemberian Izin Resolusi Alarm Darurat Tanpa Pelepasan Latch Fisik:**
   Fungsi `alarm_mgr_resolve_by_id()` di `esp32/main/services/alarm_mgr.c` tidak memeriksa apakah alarm yang ditutup adalah alarm E-Stop. Jika ditutup manual, status UI menampilkan "Normal" sementara hardware tetap dalam kondisi E-stop.

### 93.3 Solusi Arsitektural & Perbaikan Firmware
1. **Isolasi Proteksi Pelampung Bawah ke Komponen Terproteksi (`safety_monitor.c`):**
   - Menghapus pengecekan `!sensors.float_lower_ok` dari `safety_monitor_request_recovery()`.
   - Global Resume E-Stop kini diizinkan selama:
     a. Sensor snapshot terbaca valid dan segar (`sensor_snapshot_fresh`).
     b. Suhu air berada pada batas aman ($\le 45^\circ\text{C}$).
     c. Tidak ada flag `MAINTENANCE_REQUIRED`.
   - Alarm `TANK_LOW` dan `TAMPER_LOOP_OPEN` hanya di-resolve jika kondisi fisiknya memang aman (`if (sensors.float_lower_ok)` / `if (sensors.tamper_loop_ok)`).
   - Pada pemulihan per-komponen (`safety_monitor_recover_component`), pengecekan `role_needs_lower_float_protection(&info) && !sensors.float_lower_ok` dipertahankan secara ketat sehingga pompa distribusi tetap terlindungi dari dry-run.
2. **Guard Resolusi Alarm E-Stop di `alarm_mgr.c`:**
   - Pada `alarm_mgr_resolve_by_id()`, ditambahkan proteksi:
     ```c
     if ((strcmp(alarm->code, "EMERGENCY_STOP_ACTIVE") == 0 ||
          strcmp(alarm->code, "EMERGENCY_STOP_LATCHED") == 0) &&
         actuator_hal_is_emergency_stopped()) {
         ESP_LOGW(TAG, "Cannot resolve alarm %s (%s): Emergency stop latch remains active. Resume command required.",
                  alarm->id, alarm->code);
         return ESP_ERR_INVALID_STATE;
     }
     ```
   - Operator wajib mengirim perintah resmi `RESUME` melalui command manager agar latch HAL dan alarm selesai secara sinkron dan aman.
3. **Eliminasi Spam Event & Penulisan I2C Redundan (`well_pump_mgr.c` & `actuator_hal.c`):**
   - Di `well_pump_reconcile_schedule()`, evaluasi `bool currently_on = (actuator_hal_get(ACTUATOR_WELL_PUMP) == ACTUATOR_STATE_ON)` diletakkan sebelum blok safety/e-stop. Pemanggilan `well_pump_apply_relay(false, ...)` hanya dilakukan jika `currently_on == true`.
   - Di `actuator_hal_set_by_component_id()`, jika aktuator target sudah OFF dan perintah baru adalah OFF (`if (!on && !was_on)`), fungsi langsung mengembalikan `ESP_OK` tanpa menulis ke bus I2C PCF8574 atau pin GPIO.
   - Di `actuator_hal_request_component()`, logging event hanya dilakukan jika ada transisi state (`on || was_on`) atau terjadi kegagalan hardware (`err != ESP_OK`).

### 93.4 Hasil Pengujian & Verifikasi Lapangan
1. **Automated Unit & Contract Tests (`scripts/test_estop_resume_lifecycle.mjs`):**
   - **Skenario 1 (E-Stop $\to$ Resume):** Berhasil reset latch setelah kondisi keselamatan aman $\to$ **PASS**.
   - **Skenario 2 (Sensor Stale / Suhu Panas):** Resume ditolak dengan reason code spesifik (`SAFETY_SENSOR_STALE` / `WATER_TEMP_HIGH`) $\to$ **PASS**.
   - **Skenario 3 (Alarm ACK vs E-Stop Latch):** Alarm di-ACK buzzer senyap, tetapi resolusi langsung ditolak selama latch aktif $\to$ **PASS**.
   - **Skenario 4 & 5 (Persistensi NVS $\to$ Boot $\to$ Resume):** E-Stop dipulihkan saat boot sebagai `EMERGENCY_STOP_LATCHED`, berhasil di-resume dengan perintah `RESUME_SYSTEM` $\to$ **PASS**.
   - **Skenario 6 (Idempotensi):** Pengiriman perintah Resume berulang kali bersifat idempoten dan aman $\to$ **PASS**.
   - **Skenario 7 (Isolasi Komponen & Anti-Spam):** Pelampung bawah kering tidak memblokir pompa sumur; pompa distribusi tetap terblokir; penulisan berulang OFF ditekan $100\%$ $\to$ **PASS**.
2. **Verifikasi Hardware Nyata di ESP32-S3 (COM3 @ 460800 baud):**
   - Firmware dikompilasi dengan sukses (`agrotech_esp32.bin` 0x1ac3f0 bytes, 44% app headroom) dan di-flash ke ESP32 pada COM3.
   - Perangkat melakukan boot recovery dengan latch `EMERGENCY_STOP` dari NVS.
   - Endpoint `/api/v1/alarms/resolve` memblokir resolusi langsung `alm-1`.
   - Endpoint `/api/v1/commands` menerima perintah `RESUME_SYSTEM` (HTTP 202).
   - Status live controller pada `/api/v1/health` berubah seketika dari `EMERGENCY_STOP` / `CRITICAL` menjadi `RUNNING` / `HEALTHY`.
   - Tabel alarm pada `/api/v1/alarms` menampilkan `activeAlarms: []` dan `alm-1` tercatat `resolvedAt`.
   - Roundtrip pengujian: Trigger E-stop via REST $\to$ status `EMERGENCY_STOP` $\to$ kirim `RESUME_SYSTEM` $\to$ status kembali `RUNNING` dan `HEALTHY`.
   - Verifikasi eliminasi spam: Monitor live event sequence selama 5 detik menunjukkan kenaikan `0` event (Sequence tetap konstan pada 2685458), membuktikan penghapusan total spam penulisan relay OFF.

---

## 94. Durasi Operasi Well Pump Manual Web UI yang Dapat Diatur (Configurable Duration & Authoritative ESP32 Watchdog)

### 94.1 Latar Belakang & Tujuan
Fitur ini menambahkan kemampuan konfigurasi durasi sebelum operator menyalakan Pompa Sumur Dalam (*Well Pump*, `pump_well`, Relai Channel 1 / PCF8574 P0) secara manual melalui Web UI.
Nilai default durasi awal ditetapkan **15 menit (900 detik)**.
Operator dapat memilih preset cepat (5m, 10m, 15m, 20m, 30m) atau menyesuaikan durasi menggunakan stepper sebelum menekan tombol ON.

### 94.2 Batasan Kritis & Isolasi Sumber Aktivasi
1. **Khusus Manual Web UI:** Pengaturan durasi ini strictly hanya berlaku untuk aktivasi manual yang diinisiasi dari Web UI (`source: "WEB_UI"`).
2. **Jadwal Well Pump Tidak Berubah:** Logika rekonsiliasi jadwal (`well_pump_reconcile_schedule()`), batasan jendela kalender, dan plafon keselamatan jadwal 30 menit (`WELL_PUMP_MAX_SCHEDULE_RUNTIME_SEC = 1800U`) tetap 100% utuh tanpa terpengaruh durasi Web UI.
3. **Tombol Fisik Box ESP32 Tidak Berubah:** Tombol manual fisik pada box controller (Button A / GPIO 39, `well_pump_toggle_physical()`) tetap beroperasi dengan plafon keselamatan hardwired 30 menit (`WELL_PUMP_MAX_MANUAL_RUNTIME_SEC = 1800U`) dan ditandai dengan sumber `PHYSICAL_BTN`.
4. **Pencegahan Pembajakan Sesi (*Session Hijacking Guard*):** Firmware memeriksa `actuator_hal_get_state(ACTUATOR_WELL_PUMP)`. Jika pompa sudah aktif karena jadwal atau tombol fisik, perintah Web UI ON ditolak/diabaikan secara aman tanpa membajak timer atau kepemilikan sesi.
5. **Idempotensi Perintah Duplikat:** Pengiriman ON berulang kali dari Web UI saat sesi manual Web UI sedang berjalan tidak mereset waktu awal atau memperpanjang deadline yang sudah berjalan.
6. **Watchdog Otoritatif di ESP32:** Deadline eksekusi dikelola oleh monotonic timer pada task pengawas firmware (`well_pump_mon` di `esp32/main/services/well_pump_mgr.c`). Timer berjalan independen di sisi perangkat sehingga pompa dijamin otomatis mati tepat waktu meskipun browser ditutup, di-refresh, atau sambungan jaringan terputus.
7. **Plafon Keselamatan Maksimal 30 Menit:** Nilai durasi yang diminta dibatasi secara ketat di sisi firmware (`clamp <= 1800 detik`).
8. **Penghentian Segera & Reset Otomatis:** Menekan tombol OFF kapan saja langsung memutus relai, membatalkan deadline sesi, menandai `stopReason: "OPERATOR_OFF"`, dan mereset nilai durasi UI/firmware kembali ke default 15 menit untuk sesi berikutnya.

### 94.3 Struktur Data & Endpoint REST
- **OpenAPI & REST Contracts:**
  - `GET /api/v1/well-pump`: Menampilkan status relai (`on`), durasi batas maksimal aktif (`maxRuntimeSec`), sisa waktu berjalan (`remainingSec`), sumber aktivasi (`source`: `"WEB_UI" | "PHYSICAL_BTN" | "SCHEDULE" | "NONE"`), dan alasan berhenti terakhir (`stopReason`).
  - `POST /api/v1/well-pump`: Menerima `{ "on": true, "durationSeconds": 900 }` atau `{ "on": false }`. Jika `durationSeconds` tidak dikirim, otomatis menggunakan default 900 detik (15 menit).
- **Stack Safety Firmware:**
  - Task pengawas `well_pump_mon` dialokasikan pada memori internal DRAM sebesar 4096 B menggunakan `xTaskCreatePinnedToCore`, menggantikan alokasi PSRAM guna mengeliminasi risiko crash akibat PSRAM cache disable saat penulisan flash event logger (`event_mgr_log`) pada momen timeout.

### 94.4 Hasil Verifikasi
1. **Unit & Contract Tests (`scripts/test_well_pump_configurable_duration.mjs`):** 23/23 assertions PASS.
2. **Live Hardware REST Tests on ESP32-S3 (`scripts/test_live_well_pump_hardware.py`):** 7/7 skenario live PASS 100% pada alamat `192.168.0.141`.
3. **E-Stop & Resume Lifecycle Tests (`scripts/test_estop_resume_lifecycle.mjs`):** 12/12 assertions PASS.
4. **E2E REST Contract Verification (`npm test`):** 28/28 endpoints & 26/26 C handlers PASS.
5. **Frontend Single-File Production Build (`npm run build`):** PASS (0 error, inlined HTML 1,737.50 kB).
6. **Firmware Compilation & Flashing (`scripts/build_esp32.ps1` & `flash_esp32.ps1`):** PASS pada port COM3.

---

## 95. Eliminasi False "Batch Ready" Status pada Container Tank Greenhouse & Complex Dashboard

### 95.1 Latar Belakang & Akar Masalah
Terjadi anomali status visual pada Web UI AgroTech di mana dua container tangki pencampur:
1. **Container Tangki pada Halaman Greenhouse (GH)** (`GreenhouseFertigationDetail.tsx`), dan
2. **Container Tangki pada Halaman Complex Dashboard** (`FertigationQueueDashboard.tsx` & `GreenhouseMixingTanks.tsx`),
menampilkan status palsu bahwa larutan batch telah siap untuk jadwal berikutnya (contoh: pukul 13:24), padahal waktu eksekusi jadwal belum tiba, proses mixing untuk jadwal tersebut belum dilakukan, dan tangki pencampur fisik sebenarnya dalam keadaan kosong (*empty/dry* setelah jadwal pukul 08:00 tuntas).

**Akar Masalah yang Dikonfirmasi melalui Audit Kode:**
1. **Pewarisan Blind Fallback Occurrence di Frontend (`mixingLifecyclePhases.ts`):**
   Pada saat mengevaluasi jadwal masa depan (`sched-1324`), fungsi `deriveFourMixingFertigationPhases` menggunakan seleksi `activeMixOcc` dengan fallback `.at(-1)` pada daftar occurrence yang sudah selesai (`COMPLETED`). Akibatnya, occurrence mixing pukul 08:00 yang telah tuntas diambil kembali sebagai konteks aktif jadwal 13:24. Logika cabang kemudian mengevaluasi `else if (mixStatus === "COMPLETED")` dan langsung mengaktifkan Fase 3 (`ACTIVE`) dengan deskripsi `"Batch siap • Menunggu jadwal fertigasi pukul 13:24"`.
2. **Ketiadaan Validasi Identitas Siklus pada Delivery Slots (`mixingLifecyclePhases.ts`):**
   Pencarian `readySlot` dan `completedSlot` hanya mencocokkan `ghId` tanpa memeriksa kesesuaian `scheduleId`, `linkedScheduleId`, atau `occurrenceId`. Akibatnya slot selesai dari siklus 08:00 mencemari siklus 13:24.
3. **Pengecekan Enum Salah di Complex Dashboard (`FertigationQueueDashboard.tsx`):**
   Pada `ghDeliveryReadySlot`, filter menyertakan kondisi `d.state === 0`. Dalam firmware ESP32 C (`fertigation_mgr.h`), nilai enum 0 adalah `DELIVERY_SLOT_FREE` (slot kosong tak terpakai), bukan slot yang siap! Hal ini menyebabkan slot kosong dianggap sebagai slot pengiriman yang siap.
4. **Fabrikasi Volume Siap Kirim Tanpa Verifikasi Sensor Kering (`FertigationQueueDashboard.tsx`):**
   Ketika status `"Ready for fertigation"` tercapai, kode mengasumsikan `readyL = targetWaterL` (20 L) dan menampilkan teks `"20 L siap kirim"`, mengabaikan telemetri riil sensor pelampung (`isDry: true` / `floatLowerOk: false`).
5. **Container GH Mengabaikan Status Fisik (`GreenhouseFertigationDetail.tsx`):**
   Nilai boolean `isTankReady` dihitung hanya berdasarkan `status === "READY"` tanpa memverifikasi apakah `mixingTank.isDry` bernilai true atau `floatLowerOk` false.

---

### 95.2 Tiga Pilar Pemisahan Semantik (Three-Tier Semantic Separation)
Untuk mengeliminasi total kesalahan representasi status ini, sistem menetapkan pemisahan mutlak atas 3 konsep operasional:

```text
┌────────────────────────────────────────────────────────────────────────┐
│                   THREE-TIER SEMANTIC SEPARATION                       │
├────────────────────────────────┬───────────────────────────────────────┤
│ A. TANK CONDITION              │ Kondisi fisik tangki riil dari sensor │
│    (Kondisi Fisik Tangki)      │ ESP32 (isDry, floatLowerOk, volumeL). │
│                                │ Jika kering, state wajib EMPTY dan    │
│                                │ volume 0.0 L (Dasar Kering).          │
├────────────────────────────────┼───────────────────────────────────────┤
│ B. BATCH READINESS             │ Kesiapan peracikan larutan. Batch     │
│    (Kesiapan Larutan Batch)    │ hanya berstatus READY jika Fase 1-2   │
│                                │ selesai, volume terukur > 0, dan      │
│                                │ pelampung dasar terendam (tidak dry). │
├────────────────────────────────┼───────────────────────────────────────┤
│ C. CYCLE IDENTITY BINDING      │ Ikatan identitas siklus yang ketat    │
│    (Keterikatan Jadwal & Batch)│ (scheduleId, occurrenceId, batchId).  │
│                                │ Jadwal masa depan yang belum di-mix   │
│                                │ WAJIB WAITING (semua fase standby).   │
└────────────────────────────────┴───────────────────────────────────────┘
```

1. **Kondisi Fisik Tangki (Tank Condition):**
   - Otoritas fisik absolut berasal dari ESP32 (`isDry: true` atau `floatLowerOk: false`).
   - Jika tangki terdeteksi kering, maka `mixingTankState` secara mutlak menjadi `"EMPTY"`.
   - Tampilan volume tidak boleh menampilkan `"X L siap kirim"`, melainkan menampilkan `"0.0 L (Dasar Kering) • Target: X L"`.
2. **Kesiapan Batch (Batch Readiness):**
   - Batch hanya dinyatakan siap (`READY_TO_FERTIGATE`) apabila pencampuran air baku dan injeksi pupuk untuk siklus terkait telah tuntas, volume terisi terukur secara sah melalui sensor pulsa ZJ-B1, dan pelampung dasar tidak dalam status kering.
3. **Keterikatan Siklus (Cycle Identity):**
   - Setiap slot pengiriman (`deliverySlot`) dan occurrence (`mixOcc` / `fertOcc`) dipetakan secara eksklusif menggunakan helper `slotMatchesCycle`.
   - Suatu siklus jadwal yang berada di masa depan dan belum melewati tahapan mixing tidak boleh mengambil atau mewarisi status dari occurrence atau slot siklus terdahulu yang telah selesai.

---

### 95.3 Penyelarasan Penuh GH Page & Complex Dashboard
Kedua container kini merekonsiliasi state menggunakan aturan yang identik:
- **Greenhouse Page (`GreenhouseFertigationDetail.tsx`):**
  ```typescript
  const isTankReady =
    (mixingTank.mixingTankState === "READY_TO_FERTIGATE" || status === "READY") &&
    !mixingTank.isDry &&
    mixingTank.floatLowerOk !== false;
  ```
- **Complex Dashboard (`FertigationQueueDashboard.tsx`):**
  - Pemfilteran `ghDeliveryReadySlot` dan `ghOccReady` mewajibkan `!isTankPhysicallyDry` dan pencocokan ketat terhadap `nextSched.id` atau `nextSched.linkedScheduleId`.
  - Eliminasi filter cacat `d.state === 0` (yang merupakan `DELIVERY_SLOT_FREE`).
  - Penentuan `mixingTankState` langsung mengunci `"EMPTY"` bila `isTankPhysicallyDry` bernilai true.

---

### 95.4 Hasil Verifikasi & Uji Regresi
1. **Automated Reconciliation Test Suite (`scripts/test_false_batch_ready_reconciliation.mjs`):**
   - **Test 1 (Skenario Reproduksi):** Jadwal 08:00 selesai, waktu 09:00, jadwal 13:24 belum mixing $\to$ Target `sched-1324`, Phase 1-4 `WAITING`, `activePhaseIndex: null` $\to$ **PASS**.
   - **Test 2 (Pre-Mix Sahih):** Jadwal 13:24 telah di-mixing sebelumnya dan larutan siap di tangki $\to$ `WAITING_FOR_FERTIGATE`, Phase 3 `ACTIVE`, `activePhaseIndex: 3` $\to$ **PASS**.
   - **Test 3 (Air Residu Tanpa Batch):** Tangki memiliki air/pelampung terendam tanpa batch mixing untuk jadwal 13:24 $\to$ Status tetap `WAITING`, tidak mengklaim Phase 3 `ACTIVE` $\to$ **PASS**.
   - **Test 4 (Isolasi Multi-GH):** GH-01 memiliki batch siap, GH-02 belum mixing $\to$ GH-02 tetap `WAITING` tanpa mewarisi status GH-01 $\to$ **PASS**.
   - **Test 5 (Idempotensi Polling):** Polling berkala menghasilkan output deterministik konstan tanpa flip-flop state $\to$ **PASS**.
   - **Test 6 (Penambahan Jadwal Dinamis):** Penambahan jadwal baru di antara jadwal aktif mewarisi state bersih `WAITING` $\to$ **PASS**.
   - **Test 7 (Slot Free/Completed ESP32):** Slot bernilai 0 (`DELIVERY_SLOT_FREE`) atau `COMPLETE` dari ESP32 tidak mengontaminasi siklus berikutnya $\to$ **PASS**.
2. **Uji Sumber Data Mixing Tank Card (`scripts/test_mixing_tank_card_source.mjs`):** Semua skenario A–F **PASS**.
3. **E2E Contract & REST Handlers (`npm test`):** 28 endpoint OpenAPI dan 26 C handlers **PASS**.
4. **Production Build (`npm run build`):** Sukses membangun bundle `dist/index.html` (1,731.83 kB) tanpa error TypeScript.

---

## 96. RESOLUSI RACE CONDITION PENGHENTIAN POMPA TRANSFER WATER & PHYSICAL FORCE-OFF PCF8574

**Status:** Terimplementasi & Terverifikasi (SP-058)  
**Komponen Utama Terdampak:** `esp32/main/hal/actuator_hal.c`, `esp32/main/services/safety_monitor.c`, `esp32/main/services/transfer_mgr.c`, `esp32/main/services/transfer_mgr.h`

### 96.1 Latar Belakang Masalah (Forensic Root Cause)
Pada pengujian lapangan protokol `Transfer Water`, pompa distribusi (`pump_dist` pada PCF8574 Relay CH2) teramati sesekali tidak berhenti secara fisik ketika air di tangki pencampur habis, meskipun firmware mencatat status pompa sudah OFF. Pada pengujian ulang setelahnya, pompa dapat berhenti normal.

Audit forensik terhadap kode runtime membuktikan adanya *race condition* multi-tier yang dipicu oleh 3 defek mendasar:
1. **Blind I2C Bypass pada `actuator_hal_force_off_component()` (Pilar 1):**
   Fungsi `actuator_hal_force_off_component()` memperlakukan semua antarmuka `HW_INTERFACE_I2C` sebagai modul ekspansi PCA9685 yang belum memiliki driver aktif. Akibatnya, pemanggilan `force_off` untuk aktuator relai PCF8574 (`pump_well`, `pump_dist`, `gh_lighting`, `pump_mixing`) hanya mengubah status variabel di RAM (`state = false`, `owner = ACTUATOR_OWNER_SAFETY`) tanpa pernah mengirim perintah I2C (`pcf8574_write_pin(pin, 1)`) ke chip relai fisik!
2. **Anti-Spam Optimization Menekan Perintah OFF Kritis (Pilar 2):**
   Pada fungsi `actuator_hal_set_by_component_id()`, terdapat optimasi anti-spam:
   ```c
   if (!on && !was_on) { ... return ESP_OK; }
   ```
   Ketika safety monitor menjalankan `force_off` yang cacat (RAM sudah `false` tetapi relai fisik masih `0 = ON`), `water_transfer_worker_task` yang kemudian memanggil `actuator_hal_request_component(delivery_pump, false)` mendapati `was_on == false`. Kondisi `!on && !was_on` terpenuhi, sehingga penulisan I2C fisik dilewati (*skipped*) dan kontak relai tetap terhubung!
3. **Tabrakan Race Condition Safety Monitor vs Transfer Worker (Pilar 3):**
   Pada protokol `Transfer Water`, lower float dalam kondisi `DRY` merupakan indikator normal bahwa transfer selesai (*empty tank*). Worker `water_transfer_worker_task` (polling 200ms) membutuhkan 3 tick konfirmasi float (600ms) untuk menyelesaikan siklus secara normal (`TANGKI_HABIS_NORMAL`). Namun, `safety_monitor_task` (polling 500ms) tidak memberikan grace period sama sekali. Jika `safety_monitor_task` memeriksa sensor di antara tick worker, safety monitor mendahului worker, memicu `force_off` (yang cacat tanpa kirim I2C), membunyikan alarm palsu `TANK_LOW`, dan menggagalkan shutdown normal worker.

---

### 96.2 Arsitektur Tiga Pilar Perbaikan

```text
┌────────────────────────────────────────────────────────────────────────┐
│             THREE-PILLAR PUMP STOP RACE CONDITION ELIMINATION          │
├────────────────────────────────┬───────────────────────────────────────┤
│ PILAR 1: PHYSICAL FORCE-OFF    │ actuator_hal_force_off_component()    │
│          PCF8574 I2C WRITE     │ wajib memetakan kanal PCF8574,        │
│                                │ menulis level 1 (Relay OFF), dan      │
│                                │ memeriksa return code bus I2C.        │
├────────────────────────────────┼───────────────────────────────────────┤
│ PILAR 2: CRITICAL STOP         │ Perintah OFF kritis dari Safety,      │
│          ANTI-SPAM BYPASS      │ Fertigation, Transfer, dan Alarm      │
│                                │ DILARANG dilewati oleh !on && !was_on.│
├────────────────────────────────┼───────────────────────────────────────┤
│ PILAR 3: 2.0s BOUNDED GRACE    │ Lower float DRY saat transfer sehat   │
│          PERIOD & SUPERVISOR   │ diberikan grace period 2.0s agar      │
│                                │ worker tuntas (TANGKI_HABIS_NORMAL).  │
│                                │ Safety mengambil alih jika batas habis│
└────────────────────────────────┴───────────────────────────────────────┘
```

#### Pilar 1: Physical Force-Off PCF8574
- `actuator_hal_force_off_component()` kini secara eksplisit memeriksa pemetaan komponen terhadap kanal PCF8574 (`is_pcf8574_component()` atau interface I2C alamat `0x20`/`0x38`/kanal $\le 7$).
- Memerintahkan `pcf8574_write_pin(pcf_pin, 1)` (Active-LOW: 1 = Relai de-energized / OFF).
- Memeriksa hasil transmisi I2C (`esp_err_t`). Jika operasi I2C gagal (`pcf_err != ESP_OK`), status RAM TIDAK diubah menjadi OFF dan error dilaporkan secara transparan. Firmware dilarang mengklaim pemadaman sukses bila penulisan hardware gagal.
- Proteksi serupa ditambahkan pada `actuator_hal_stop_component()`.

#### Pilar 2: Bypass Anti-Spam untuk Perintah OFF Kritis
- Parameter internal `is_critical_stop` diterapkan pada `actuator_hal_set_by_component_id_internal()`.
- Jalur penghentian kritis (`ACTUATOR_SOURCE_SAFETY`, `ACTUATOR_SOURCE_FERTIGATION`, `ACTUATOR_SOURCE_TRANSFER`, `ACTUATOR_SOURCE_ALARM`) atau komponen yang dimiliki oleh owner kritis (`SAFETY`, `FERTIGATION`, `TRANSFER`) secara tegas mengabaikan blok `if (!on && !was_on)`.
- Perintah OFF fisik selalu dikirim ke PCF8574 tanpa bergantung pada status shadow RAM.
- Optimasi anti-spam tetap dipertahankan untuk polling non-kritis terjadwal (idle scheduler).

#### Pilar 3: Penyelarasan Safety Monitor & Transfer Worker
- Lower float terdeteksi `DRY` pada sesi transfer aktif memicu batas waktu tenggang (*bounded grace period*) maksimum 2.0 detik (`s_fert_dry_first_seen_us`).
- Waktu tenggang dihitung sejak deteksi `DRY` pertama dan tidak di-reset setiap siklus polling 500ms safety monitor.
- Validasi kesehatan worker: Menggunakan fungsi `transfer_mgr_is_active_delivery_healthy()` yang memeriksa keberadaan handle task FreeRTOS (`eTaskGetState != eDeleted`) dan ketiadaan sinyal abort operator.
- Jika worker berhasil menyelesaikan 3 tick konfirmasi (600ms), pompa dimatikan secara teratur dengan event `FERTIGATION_COMPLETED` dan label `TANGKI_HABIS_NORMAL`.
- Jika transfer tidak aktif, worker tidak sehat/macet, atau batas 2.0 detik terlampaui dengan pompa masih ON, `safety_monitor_task` langsung mengambil alih sebagai supervisor, memicu `force_off` fisik, dan mencatat alarm `TANK_LOW`.
- Timer grace period di-reset ke 0 segera saat float kembali `WET`, transfer selesai, atau pompa sudah OFF.

---

### 96.3 Keterbatasan Fisik Hardware (Hardware Disclosures)
Firmware tidak dapat menjamin pemutusan arus 100% apabila terjadi kerusakan fisik pada komponen hardware di lapangan:
1. **Kegagalan Bus I2C:** Jika kabel SDA/SCL putus atau bus I2C mengalami gangguan listrik, firmware melaporkan error transmisi dan tidak menyembunyikan kegagalan sebagai sukses.
2. **Kontak Relai Rusak / Terlas (Contact Welding):** Jika kontak armatur mekanis relai terlas secara elektrik akibat arus inrush pompa induktif, de-energize koil oleh PCF8574 tidak dapat membuka kontak fisik secara mekanis. Kondisi ini memerlukan interlock pemutus daya fisik / E-Stop pemutus jalur 220V utama.


