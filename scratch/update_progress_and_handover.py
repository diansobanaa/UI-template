sp_progress = """## SP-065-PREVENT-FERTIGATION-REPLAY-ON-WELL-PUMP-EDIT — Audit dan Perbaikan Re-Eksekusi Protokol Mixing & Fertigasi Pasca Edit Jadwal Well Pump
- **Date**: 2026-10-29
- **Git Commit**: `PENDING`
- **Status**: COMPLETE & VERIFIED (FIRMWARE BUILD PASS 0 ERRORS, FLASH ESP32 COM3 PASS, REGRESSION SUITE 8/8 PASS, E2E CONTRACT PASS, VITE PRODUCTION BUILD PASS, LIVE HARDWARE ZERO REPLAY VERIFIED).
- **Objective**:
  1. Mengaudit insiden kritis re-eksekusi protokol mixing (`occ-mix-1793250483978-1793250720`) dan fertigasi 32L (`occ-fert-1793250483978-1793250900`) ganda pada pukul 13:40 WIB pasca operator mengedit jadwal interval Well Pump (`wellPump-1793239337798`, interval 5m, durasi 30s, window 08:00-23:59).
  2. Menemukan rantai akar penyebab (root cause chain):
     - Compiler frontend (`schedule-compiler.js`) menyuntikkan `Date.now()` dinamis pada `compiledId` setiap kali kompilasi ulang berjalan untuk jadwal DAILY dan INTERVAL.
     - Saat deploy ke ESP32 (`scheduler_deploy_compiled_json`), pencocokan marker `s_markers` menggunakan perbandingan string kaku `strcmp`, menyebabkan marker hilang kecocokan dan terhapus.
     - `services.ts` memanggil `triggerDailySchedules()` secara tanpa syarat saat menyimpan jadwal apapun, termasuk Well Pump.
     - Ketika marker penyelesaian hilang, logika missed schedule recovery mengevaluasi jadwal fertigasi 12:15 WIB terhadap cutoff 2 jam (cutoff = 14:15 WIB), menganggapnya belum berjalan, dan mengeksekusi ulang mixing serta distribusi 32L pada 13:40 WIB.
  3. Mengimplementasikan solusi minimal 4 lapis pertahanan (Defense-in-Depth):
     - **Lapis 1 (`src/lib/runtime/schedule-compiler.js`)**: Stabilisasi `compiledId` deterministik untuk DAILY (`:daily-H-M`) dan INTERVAL (`:interval-X`) tanpa jitter `Date.now()`.
     - **Lapis 2 (`src/lib/services.ts`)**: Preservasi action `MIXING` pada intent mixing berpasangan dan isolasi `triggerDailySchedules()` agar hanya berjalan jika compiled set memuat aksi FERTIGATION/MIXING.
     - **Lapis 3 (`esp32/main/services/scheduler.c`)**: Fungsi `extract_base_schedule_id()` dan `markers_match_schedule()` untuk pencocokan ID tahan variasi prefiks/versi; preservasi marker selesai hari ini pada `scheduler_deploy_compiled_json` dan `scheduler_clear_compiled`.
     - **Lapis 4 (`esp32/main/services/scheduler.c`)**: Guard pada `enforce_latest_missed_schedule_policy()`, `try_enqueue_pending_preparations()`, dan `enqueue_preparation()` Gate 3 yang memblokir re-registrasi batch/antrean jika occurrence atau markernya telah bertatus selesai hari ini.
  4. Menjalankan verifikasi regresi Scenarios A - H:
     - Scenario A: Well pump 5-min interval stable compiledId.
     - Scenario B: Daily schedule compilation stable compiledId.
     - Scenario C: Base schedule ID normalization across 'int-', versioned, and bare IDs.
     - Scenario D: Mixing action preservation.
     - Scenario E: Trigger daily schedules guard isolation.
     - Scenario F: Well pump compilation zero fertigation impact.
     - Scenario G: In-flight vs completed recovery gates.
     - Scenario H: Mixed schedules trigger payload verification.
  5. Build firmware, flash ke ESP32 (COM3), dan verifikasi live runtime ESP32.
- **Verification Results**:
  1. Regression Test Suite (`scripts/test_fertigation_replay_prevention.mjs`): PASS 8/8 (100%).
  2. E2E REST Contract Verification (`npm test`): PASS (All 28 endpoints verified).
  3. Firmware Compilation (`scripts/build_esp32.ps1`): PASS (0 errors, agrotech_esp32.bin binary size 0x1aeaa0 bytes, 44% free).
  4. Firmware Flashing (`scripts/flash_esp32.ps1 -Port COM3`): PASS (100% written, verified, hard reset executed).
  5. Web UI Production Build (`npm run build`): PASS (dist/index.html 1,742.55 kB built in 11.56s).
  6. Live Firmware Telemetry & Trigger Test (`http://192.168.0.105`): PASS (State IDLE, 0 batches queued, 0 deliveries, occurrence 12:12 dan 12:15 tetap COMPLETED, zero replay).
- **Changed Files**:
  - `src/lib/runtime/schedule-compiler.js`: Stabilisasi compiledId deterministik untuk DAILY dan INTERVAL.
  - `src/lib/services.ts`: Preservasi action MIXING pada fertigationIntent dan guard isolasi triggerDailySchedules.
  - `esp32/main/services/scheduler.c`: Normalisasi identitas marker, preservasi marker selesai hari ini, dan guard anti-replay di missed policy, try_enqueue_pending_preparations, dan enqueue_preparation.
  - `docs/SCHEDULING_AND_MECHANICAL_CONTROL_SPEC.md`: Penambahan Section 67 mendokumentasikan arsitektur pencegahan replay fertigasi.
  - `scripts/test_fertigation_replay_prevention.mjs`: Test suite otomatis mencakup Scenarios A - H.
- **Known Issues**: None.
- **Next Safe Point / Next Action**: Commit safe point SP-065.

"""

with open('AI_PROGRESS.md', 'r', encoding='utf-8') as f:
    orig_progress = f.read()

with open('AI_PROGRESS.md', 'w', encoding='utf-8') as f:
    f.write(sp_progress + orig_progress)
print('AI_PROGRESS.md updated successfully.')

sp_handover = """# AI HANDOVER - SP-065-PREVENT-FERTIGATION-REPLAY-ON-WELL-PUMP-EDIT (latest)

## Status
COMPLETE & VERIFIED (FIRMWARE BUILD PASS 0 ERRORS, FLASH ESP32 COM3 PASS, REGRESSION SUITE 8/8 PASS, E2E CONTRACT PASS, VITE PRODUCTION BUILD PASS, LIVE HARDWARE ZERO REPLAY VERIFIED).
**Safe Point**: `SP-065`
**Git Commit**: `PENDING`

### 1. Ringkasan Investigasi & Analisis Akar Masalah
1. **Gejala Masalah Pengguna:**
   - Pengguna mengedit jadwal Well Pump `wellPump-1793239337798` (Interval 5 menit, durasi 30 detik, rentang 08:00 - 23:59).
   - Pengeditan tersimpan dengan sukses.
   - Tanpa diduga, protokol mixing mendadak aktif (`occ-mix-1793250483978-1793250720`), disusul dengan fertigasi yang menyalurkan 32L air nutrisi tambahan (`occ-fert-1793250483978-1793250900`).
   - Padahal jadwal fertigasi 12:15 WIB tersebut sudah sukses dijalankan pada jam 12:12 - 12:16 WIB (Run 1, 32L). Insiden re-run terjadi sekitar pukul 13:40 WIB sehingga runCountToday menjadi 2 dan total volume menjadi 64L.
2. **Akar Masalah (Root Cause Chain):**
   - **Penyebab 1 (Fluctuating compiledId):** Pada `src/lib/runtime/schedule-compiler.js`, jadwal berulang DAILY dan INTERVAL menyertakan timestamp `Date.now()` dinamis pada `compiledId`. Setiap kali jadwal apapun di-edit, kompilasi ulang menghasilkan `compiledId` baru yang berbeda.
   - **Penyebab 2 (Marker Matching Failure & Discard):** Pada `esp32/main/services/scheduler.c` fungsi `scheduler_deploy_compiled_json()`, pemetaan marker NVS `s_markers` menggunakan `strcmp(m->compiled_id, fresh[j].compiled_id)`. Karena `compiledId` berubah, marker penyelesaian dianggap usang dan di-zero (`memset(m, 0)`). Jika daftar fresh kosong atau saat `scheduler_clear_compiled()`, seluruh marker dan occurrence hari ini dihapus.
   - **Penyebab 3 (Unconditional Trigger Daily):** Pada `src/lib/services.ts`, fungsi `deployCompiledScheduleSet()` memanggil `esp32Client.triggerDailySchedules()` tanpa memeriksa apakah schedule set yang di-deploy memuat jadwal fertigasi/mixing.
   - **Penyebab 4 (Missed Schedule Re-evaluation):** Tanpa marker penyelesaian, fungsi `enforce_latest_missed_schedule_policy()` mengevaluasi siklus 12:15 WIB terhadap window recovery 2 jam (`cutoff = 12:15 + 7200s = 14:15 WIB`). Pada pukul 13:40 WIB (`13:40 < 14:15`), scheduler menyimpulkan siklus tersebut belum berjalan, memasukkan mixing ke antrean persiapan, dan mendistribusikan 32L dosis ganda.
3. **Solusi Defensif 4 Lapis yang Diterapkan:**
   - **Lapis 1 (Deterministik di Frontend Compiler):** Pada `src/lib/runtime/schedule-compiler.js`, jadwal DAILY menghasilkan id format `${scheduleId}:v${version}:daily-${hour}-${minute}` dan INTERVAL menghasilkan `${scheduleId}:v${version}:interval-${intervalMin}` tanpa jitter timestamp.
   - **Lapis 2 (Isolasi Pemanggilan Trigger):** Pada `src/lib/services.ts`, `esp32Client.triggerDailySchedules()` hanya dipanggil jika compiled set memuat aksi `FERTIGATION` atau `MIXING`. Action `MIXING` pada `fertigationIntent` juga diproteksi agar tidak tertimpa menjadi `FERTIGATION`.
   - **Lapis 3 (Robust Marker ID & Preservasi Marker Selesai):** Pada `esp32/main/services/scheduler.c`, fungsi `extract_base_schedule_id()` dan `markers_match_schedule()` menormalkan ID jadwal across prefiks `"int-"`, tag `:v...`, maupun bare ID. `scheduler_deploy_compiled_json()` dan `scheduler_clear_compiled()` secara ketat mempertahankan marker dan occurrence berstatus `COMPLETED` dari hari ini.
   - **Lapis 4 (Guard Eksekusi Anti-Replay):** Pada `scheduler.c`:
     - Di `enforce_latest_missed_schedule_policy()`, jika fertigasi atau mixing sudah selesai hari ini, status occurrence dipatenkan sebagai `OCC_STATE_COMPLETED` dan tidak diizinkan masuk ke `READY_TO_SEND` atau `PENDING`.
     - Di `try_enqueue_pending_preparations()`, occurrence dengan `completed_timestamp > 0` atau marker `MARKER_COMPLETE` diskip.
     - Di `enqueue_preparation()`, Gate 3 menolak pendaftaran ke antrean dosing jika occurrence/marker telah selesai hari ini.

---

"""

with open('AI_HANDOVER.md', 'r', encoding='utf-8') as f:
    orig_handover = f.read()

with open('AI_HANDOVER.md', 'w', encoding='utf-8') as f:
    f.write(sp_handover + orig_handover)
print('AI_HANDOVER.md updated successfully.')
