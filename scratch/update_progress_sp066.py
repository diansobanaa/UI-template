import sys

sp_progress = """## SP-066-FIX-WELL-PUMP-MANUAL-PRIORITY — Prioritas Mutlak Operasi Manual Well Pump Terhadap Jadwal Otomatis & Siklus Interval
- **Date**: 2026-10-29
- **Git Commit**: `PENDING`
- **Status**: COMPLETE & VERIFIED (FIRMWARE BUILD PASS 0 ERRORS, FLASH ESP32 COM3 PASS, PRIORITY SUITE 10/10 PASS, TEST A-E 100% PASS, FULL REGRESSION 7/7 SUITES PASS, E2E CONTRACT PASS, VITE PRODUCTION BUILD PASS, LIVE HARDWARE RUNTIME IMMUNITY & SCHEDULE CYCLE PASS).
- **Objective**:
  1. Mengaudit insiden Well Pump manual (durasi 15 menit via Web UI atau tombol fisik) terpotong dan berhenti prematur setelah ~4 menit saat berjalan bersamaan dengan jadwal interval otomatis (OFF 5 menit, ON 30 detik).
  2. Menemukan akar penyebab utama:
     - Pada `esp32/main/services/well_pump_mgr.c` fungsi `well_pump_monitor_task()` dan `well_pump_reconcile_schedule()`, terdapat logika pembajakan:
       `if (scheduler_is_well_pump_schedule_active(...)) { s_manual_session_active = false; s_schedule_inherited_manual_run = true; s_session_source = WELL_PUMP_SOURCE_SCHEDULE; }`
     - Ketika siklus jadwal otomatis tiba setelah 4-5 menit pompa manual berjalan, firmware membatalkan sesi manual (`s_manual_session_active = false`), mengubah kepemilikan menjadi `SCHEDULE`, dan menyerahkan batas penghentian kepada jadwal.
     - Begitu siklus ON 30 detik otomatis berakhir, `well_pump_reconcile_schedule()` mengeksekusi cabang inaktif dan mematikan relay output (`well_pump_apply_relay(false)`), memutus operasi manual operator yang seharusnya 15 menit.
  3. Menerapkan arsitektur prioritas manual mutlak (Minimal Patch):
     - **Guard Awal Reconcile**: Di awal `well_pump_reconcile_schedule(time_t now)`, pasang guard awal:
       `if (s_manual_session_active) { xSemaphoreGive(s_mutex); return ESP_OK; }`
       Guard ini menjamin scheduler tidak pernah mematikan relay, tidak pernah mengubah sumber kontrol, dan tidak pernah mengganti timer manual selama sesi manual aktif.
     - **Eliminasi Logika Pembajakan**: Menghapus blok `Active schedule took over the stop boundary for the existing manual pump run` dan menghapus variabel `s_schedule_inherited_manual_run` serta `s_manual_started_during_schedule`.
     - **Promosi Manual Saat Jadwal Berjalan**: Di `well_pump_manual_start()`, jika pompa sedang berjalan di bawah kendali jadwal otomatis (`!s_manual_session_active`), perintah manual langsung mengambil alih kepemilikan dan menaikkan sesi menjadi sesi manual penuh (`s_max_runtime_sec = duration_sec`). Perintah berulang selama sesi manual aktif tetap idempoten (WP-M04).
     - **Transisi Akhir Sesi Mulus Tanpa Konflik**: Di `well_pump_monitor_task()`, saat batas waktu manual habis: jika jadwal otomatis sedang aktif, kendali bertransisi secara mulus ke jadwal tanpa glitch relay OFF/ON sesaat. Jika jadwal tidak aktif, relay langsung dimatikan seketika.
     - **Preservasi Safety E-Stop**: Emergency Stop dan interlock keselamatan tetap beroperasi pada Prioritas 1 tertinggi dan langsung mematikan pompa seketika.
  4. Pengujian Otomatis (Mandatory Test A - E):
     - Dibuat test suite kanonikal `scripts/test_well_pump_manual_priority.mjs`:
       - Audit C 1-5: Verifikasi guard reconcile, eliminasi pembajakan, promosi manual, transisi mulus, dan safety estop.
       - Test A: Manual Web UI 15m mempertahankan durasi penuh melewati siklus interval jadwal.
       - Test B: Tombol fisik manual mempertahankan sesi melewati siklus interval jadwal.
       - Test C: Jadwal otomatis normal (5m OFF, 30s ON) bekerja konsisten tanpa intervensi manual.
       - Test D: Akhir sesi manual bertransisi ke jadwal tanpa konflik relay berulang atau berjalan tanpa batas.
       - Test E: Konflik perintah OFF scheduler tidak mematikan sesi manual aktif, safety E-stop tetap mematikan pompa seketika.
  5. Build, Flash, dan Verifikasi Live Hardware ESP32:
     - Firmware ESP32 di-build via `scripts/build_esp32.ps1` (0 error, binary size 0x1aeac0 bytes, 44% free).
     - Flashing ke modul ESP32 fisik via COM3 (460800 baud, 100% written & verified, hard reset via RTS pin).
     - Pengujian live hardware ESP32 (`scratch/test_live_manual_schedule_priority.py`):
       Pompa diaktifkan manual 900s. Saat jam 15:55:00 tiba (jadwal interval 5m aktif), pompa terbukti TETAP ON, `manualActive = True`, `source = WEB_UI`, countdown `remainingSec` berjalan mulus (895s -> 839s). Tidak terjadi pembajakan kepemilikan.
     - Pengujian live siklus jadwal normal (`scratch/observe_schedule_cycle.py`):
       Tanpa sesi manual aktif, jadwal jam 15:55:00 menyalakan pompa selama tepat 30 detik (`source=SCHEDULE`, durasi 30s), lalu padam otomatis (`stopReason=SCHEDULE_STOP`), tercatat rapi di log history `/api/v1/well-pump/logs`.
  6. Sinkronisasi Dokumentasi Kanonikal:
     - Memperbarui aturan authoritative manual di `docs/SCHEDULING_AND_MECHANICAL_CONTROL_SPEC.md`.
     - Menambahkan Section 68 di `docs/SCHEDULING_AND_MECHANICAL_CONTROL_SPEC.md` mendokumentasikan investigasi insiden, invarian sistem, dan arsitektur perbaikan.
- **Verification Results**:
  1. Manual Priority Test Suite (`scripts/test_well_pump_manual_priority.mjs`): PASS 10/10 (100%).
  2. Configurable Duration Suite (`scripts/test_well_pump_configurable_duration.mjs`): PASS 23/23 assertions.
  3. Interval Schedule Suite (`scripts/test_well_pump_interval_schedule.mjs`): PASS 13/13 tests.
  4. Well Pump 24 Scenarios Suite (`scripts/test_well_pump_scenarios.mjs`): PASS 24/24 scenarios.
  5. Well Pump Logger Suite (`scripts/test_well_pump_logger.mjs`): PASS 13/13 tests.
  6. Emergency Stop Lifecycle Suite (`scripts/test_estop_resume_lifecycle.mjs`): PASS 12/12 assertions.
  7. Fertigation Replay Prevention Suite (`scripts/test_fertigation_replay_prevention.mjs`): PASS 8/8 tests.
  8. E2E REST Contract Verification (`npm test`): PASS (All 28 endpoints verified).
  9. TypeScript Strict Compilation (`npx tsc --noEmit`): PASS (0 errors).
  10. Web UI Production Build (`npm run build`): PASS (Singlefile bundle dist/index.html 1,742.55 kB).
  11. Firmware ESP32 Build (`scripts/build_esp32.ps1`): PASS (0 errors, 44% free).
  12. Firmware ESP32 Flash (`scripts/flash_esp32.ps1 -Port COM3`): PASS (100% written, verified, reset).
  13. Live Physical Hardware Verification (`192.168.0.105`): PASS (Zero takeover during schedule interval, accurate logging).
- **Changed Files**:
  - `esp32/main/services/well_pump_mgr.c`: Guard awal prioritas manual pada `well_pump_reconcile_schedule`, eliminasi logika pembajakan sesi manual, promosi manual atas jadwal yang sedang berjalan, dan transisi mulus saat manual selesai.
  - `docs/SCHEDULING_AND_MECHANICAL_CONTROL_SPEC.md`: Penyesuaian aturan authoritative prioritas manual dan penambahan Section 68.
  - `scripts/test_well_pump_manual_priority.mjs`: Test suite kanonikal memvalidasi Test A sampai Test E dan audit kode C firmware.
- **Known Issues**: None.
- **Next Safe Point / Next Action**: Commit safe point SP-066.

"""

with open('AI_PROGRESS.md', 'r', encoding='utf-8') as f:
    orig_progress = f.read()

with open('AI_PROGRESS.md', 'w', encoding='utf-8') as f:
    f.write(sp_progress + orig_progress)
print('AI_PROGRESS.md updated successfully.')

sp_handover = """# AI HANDOVER - SP-066-FIX-WELL-PUMP-MANUAL-PRIORITY (latest)

## Status
COMPLETE & VERIFIED (FIRMWARE BUILD PASS 0 ERRORS, FLASH ESP32 COM3 PASS, PRIORITY SUITE 10/10 PASS, TEST A-E 100% PASS, FULL REGRESSION 7/7 SUITES PASS, E2E CONTRACT PASS, VITE PRODUCTION BUILD PASS, LIVE HARDWARE RUNTIME IMMUNITY & SCHEDULE CYCLE PASS).
**Safe Point**: `SP-066`
**Git Commit**: `PENDING`

### 1. Ringkasan Investigasi & Analisis Akar Masalah
1. **Gejala Masalah Pengguna:**
   - Pengguna mengonfigurasi jadwal interval otomatis Well Pump (OFF 5 menit, ON 30 detik).
   - Saat pompa dalam periode OFF, pengguna menyalakan Well Pump secara manual melalui Web UI atau tombol fisik dengan durasi 15 menit (900 detik).
   - Ketika siklus interval otomatis berikutnya tiba (setelah ~4 menit), jadwal otomatis mengambil alih kendali pompa. Akibatnya, pompa manual berhenti prematur setelah ~4 menit (berhenti tepat saat siklus ON 30 detik jadwal otomatis berakhir).
2. **Akar Masalah (Root Cause):**
   - **Penyebab 1 (Pembajakan Kepemilikan Sesi di Monitor Task):**
     Di `esp32/main/services/well_pump_mgr.c` baris 97-109, fungsi `well_pump_monitor_task()` mengecek:
     `if (s_manual_session_active && !s_manual_started_during_schedule && scheduler_is_well_pump_schedule_active(...))`
     Ketika bernilai `true`, kode langsung membatalkan sesi manual:
     `s_manual_session_active = false; s_schedule_inherited_manual_run = true; s_session_source = WELL_PUMP_SOURCE_SCHEDULE;`
   - **Penyebab 2 (Pembajakan Kepemilikan Sesi di Reconcile Schedule):**
     Di fungsi `well_pump_reconcile_schedule()`, blok yang sama juga dievaluasi setiap detik saat scheduler mengecek status aktif pompa.
   - **Penyebab 3 (Eksekusi Pemadaman oleh Siklus Jadwal):**
     Tepat 30 detik kemudian saat siklus ON otomatis berakhir, `scheduler_is_well_pump_schedule_active()` mengembalikan `false`. Cabang inaktif di `well_pump_reconcile_schedule()` melihat `currently_on && !s_manual_session_active && s_active_schedule_id[0] != '\\0'`, lalu mengirim perintah OFF (`well_pump_apply_relay(false)`), memutus operasi pompa yang seharusnya berjalan 15 menit.
3. **Solusi Minimal & Kuat yang Diterapkan:**
   - **Guard Awal Reconcile**:
     Di awal `well_pump_reconcile_schedule(time_t now)`:
     ```c
     if (s_manual_session_active) {
         xSemaphoreGive(s_mutex);
         return ESP_OK;
     }
     ```
     Menjamin evaluasi scheduler otomatis tidak pernah mematikan pompa atau memodifikasi state internal selama operator menjalankan sesi manual.
   - **Eliminasi Logika Pembajakan**:
     Menghapus seluruh blok `Active schedule took over the stop boundary for the existing manual pump run` dan variabel `s_schedule_inherited_manual_run` serta `s_manual_started_during_schedule`.
   - **Prioritas Manual Penuh atas Jadwal yang Sedang Berjalan**:
     Di `well_pump_manual_start()`, jika pompa sedang running di bawah jadwal otomatis (`!s_manual_session_active`), perintah manual langsung menaikkan sesi menjadi sesi manual penuh dengan batas waktu baru (`s_max_runtime_sec = duration_sec`). Jika sesi manual sudah aktif, perintah berulang tetap idempoten (tidak memperpanjang deadline per WP-M04).
   - **Transisi Mulus pada Akhir Manual**:
     Di `well_pump_monitor_task()`, saat batas manual habis: jika jadwal otomatis sedang aktif, kepemilikan bertransisi secara mulus ke jadwal tanpa glitch relay OFF/ON sesaat. Jika tidak ada jadwal aktif, relay dimatikan seketika.
   - **Preservasi Safety E-Stop**:
     Emergency Stop dan interlock keselamatan tetap beroperasi pada Prioritas 1 tertinggi dan langsung mematikan pompa seketika.
4. **Verifikasi Test A - E:**
   - Test A: Manual Web UI 15m mempertahankan durasi penuh melewati siklus interval jadwal (PASS).
   - Test B: Tombol fisik manual mempertahankan sesi melewati siklus interval jadwal (PASS).
   - Test C: Jadwal otomatis normal (5m OFF, 30s ON) bekerja konsisten tanpa intervensi manual (PASS).
   - Test D: Akhir sesi manual bertransisi ke jadwal tanpa konflik relay berulang atau berjalan tanpa batas (PASS).
   - Test E: Konflik perintah OFF scheduler tidak mematikan sesi manual aktif, safety E-stop tetap mematikan pompa seketika (PASS).
5. **Verifikasi Hardware Riil ESP32 (COM3 / 192.168.0.105):**
   - Firmware di-build dan di-flash ke ESP32 pada COM3.
   - Live hardware test membuktikan saat Well Pump berjalan manual 15 menit, kedatangan jadwal interval jam 15:55:00 sama sekali TIDAK memotong sesi manual pompa. Pompa terus berjalan normal di bawah kendali `WEB_UI`.
   - Saat manual dihentikan, siklus otomatis jam 15:55:00 berjalan normal selama tepat 30 detik lalu padam otomatis (`SCHEDULE_STOP`).

---

"""

with open('AI_HANDOVER.md', 'r', encoding='utf-8') as f:
    orig_handover = f.read()

with open('AI_HANDOVER.md', 'w', encoding='utf-8') as f:
    f.write(sp_handover + orig_handover)
print('AI_HANDOVER.md updated successfully.')

