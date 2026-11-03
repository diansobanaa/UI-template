import sys

path = 'docs/SCHEDULING_AND_MECHANICAL_CONTROL_SPEC.md'
with open(path, 'r', encoding='utf-8', newline='') as f:
    content = f.read()

old_text = """- **Manual ON Maksimal 15 Menit:** Durasi continuous manual ON dibatasi keras maksimal **15 menit (900 detik)** menggunakan monotonic hardware clock (`esp_timer_get_time()`). Timer ini tidak dipengaruhi oleh sinkronisasi wall-clock / RTC, kecuali jadwal dimulai saat sesi manual itu sedang berjalan; dalam kasus itu akhir jendela jadwal menjadi batas OFF.\r
- **Pemberhentian Dini:** Operator dapat mematikan pompa setiap saat sebelum batas 15 menit tercapai melalui Web UI atau toggle fisik (reason: `OPERATOR_OFF`).\r
- **Otomatis Berhenti pada 15 Menit:** Ketika 15 menit continuous run tercapai, firmware ESP32 otomatis mematikan relay output, membersihkan sesi manual, mencatat event `MANUAL_RUNTIME_LIMIT_REACHED`, dan memperbarui status telemetry.\r
- **Idempoten (Repeated ON Tidak Mereset Timer):** Permintaan ON berulang atau klik tombol duplikat selama sesi aktif TIDAK memperpanjang batas deadline 15 menit. Deadline dihitung dari waktu perintah ON pertama diterima.\r
- **Sesi Baru Bounded:** Sesi manual baru dengan batas 15 menit baru hanya dapat dimulai setelah sesi sebelumnya selesai atau dihentikan secara eksplisit.\r
- **Prioritas Manual:** Perintah manual berlaku segera. Jika pompa yang dinyalakan jadwal dimatikan manual, scheduler menahan pompa tetap OFF sampai semua jendela jadwal aktif berakhir. Jika pompa sudah ON secara manual sebelum jadwal dimulai, jadwal mengambil alih batas berhenti dan mematikannya pada akhir jendela jadwal, walaupun timer manual belum habis. Perintah manual ON yang baru tetap memulai sesi manual terbatas."""

new_text = """- **Manual ON Bounded Runtime:** Durasi continuous manual ON dibatasi batas waktu manual yang ditentukan (default 15 menit / 900 detik via Web UI, configurable 1-30 menit, dan 30 menit via tombol fisik) menggunakan monotonic hardware clock (`esp_timer_get_time()`). Timer ini terlindungi penuh dan tidak dipengaruhi oleh sinkronisasi wall-clock / RTC maupun kedatangan siklus jadwal otomatis.\r
- **Pemberhentian Dini:** Operator dapat mematikan pompa setiap saat sebelum batas manual tercapai melalui Web UI atau toggle fisik (reason: `OPERATOR_OFF`).\r
- **Otomatis Berhenti pada Akhir Durasi Manual:** Ketika continuous run manual tercapai, firmware ESP32 otomatis membersihkan sesi manual, mencatat event `MANUAL_RUNTIME_LIMIT_REACHED`, memperbarui status telemetry, dan mematikan relay output (atau secara mulus mengembalikan kepemilikan ke jadwal otomatis jika slot jadwal sedang aktif tanpa terjadi konflik ON/OFF berulang).\r
- **Idempoten (Repeated ON Tidak Mereset Timer):** Permintaan ON berulang atau klik tombol duplikat selama sesi aktif TIDAK memperpanjang batas deadline manual yang sedang berjalan. Deadline dihitung dari waktu perintah ON pertama diterima. Jika pompa sedang berjalan di bawah kendali jadwal otomatis, perintah manual ON langsung mengambil alih kepemilikan dan menaikkan sesi menjadi sesi manual penuh.\r
- **Sesi Baru Bounded:** Sesi manual baru dengan batas durasi baru hanya dapat dimulai setelah sesi sebelumnya selesai atau dihentikan secara eksplisit.\r
- **Prioritas Manual Mutlak Terhadap Jadwal Otomatis (SP-066):** Perintah manual (baik via Web UI maupun tombol fisik) memiliki prioritas lebih tinggi daripada jadwal otomatis Well Pump. Ketika Well Pump sedang aktif dalam sesi manual, kedatangan jadwal interval otomatis (maupun akhir siklus ON otomatis) TIDAK BOLEH mematikan pompa, tidak boleh mengganti kontrol sumber (`source`), tidak boleh mengubah batas waktu manual (`maxRuntimeSec`), dan tidak boleh mengambil alih kepemilikan kontrol pompa. Fungsi `well_pump_reconcile_schedule` dilindungi guard awal untuk melewati evaluasi pemadaman otomatis selama `s_manual_session_active` bernilai `true`. Setelah durasi manual selesai, kendali secara mulus kembali ke scheduler tanpa konflik ON/OFF berulang atau pompa menyala tanpa batas."""

assert old_text in content, "old_text not found in SCHEDULING_AND_MECHANICAL_CONTROL_SPEC.md!"
content = content.replace(old_text, new_text)

# Append Section 68
section_68 = """\r
\r
68. Well Pump Manual Priority Over Interval & Automated Schedules Architecture (SP-066-FIX-WELL-PUMP-MANUAL-PRIORITY)\r
\r
1. **Incident Audit & Root Cause Analysis**:\r
   - **User Scenario**:\r
     Operator mempertahankan jadwal otomatis Well Pump interval (5 menit OFF, 30 detik ON). Saat pompa sedang OFF, operator mengaktifkan pompa secara manual melalui Web UI / tombol fisik selama 15 menit (900 detik).\r
   - **Observed Bug**:\r
     Ketika jadwal interval otomatis berikutnya tiba (sekitar 4-5 menit setelah start manual), jadwal otomatis mengambil alih kendali pompa (`s_session_source = WELL_PUMP_SOURCE_SCHEDULE`, `s_manual_session_active = false`). Tepat 30 detik kemudian saat siklus ON otomatis berakhir, scheduler mengirim perintah OFF dan mematikan pompa. Akibatnya, pompa manual 15 menit justru berhenti setelah berjalan sekitar 4 menit.\r
   - **Root Cause Identified**:\r
     1. Pada `well_pump_mgr.c` fungsi `well_pump_monitor_task()`, terdapat blok pembajakan eksplisit:\r
        `if (scheduler_is_well_pump_schedule_active(wall_now, ...)) { s_manual_session_active = false; s_schedule_inherited_manual_run = true; s_session_source = WELL_PUMP_SOURCE_SCHEDULE; }`\r
     2. Pada `well_pump_mgr.c` fungsi `well_pump_reconcile_schedule()`, blok yang sama dieksekusi setiap detik saat jadwal aktif.\r
     3. Ketika 30 detik siklus interval berakhir, `scheduler_is_well_pump_schedule_active()` mengembalikan `false`. Cabang `else` di `well_pump_reconcile_schedule()` mengecek `currently_on && !s_manual_session_active && s_active_schedule_id[0] != '\\0'`, lalu mematikan relay output (`well_pump_apply_relay(false)`), memutus sesi manual operator secara prematur.\r
\r
2. **Authoritative Specification & Core Invariants**:\r
   - **Mandate**: Perintah manual (Web UI maupun tombol fisik) memiliki prioritas lebih tinggi daripada jadwal otomatis Well Pump.\r
   - **Invariant 1 (Full Duration Guarantee)**: Well Pump yang diaktifkan secara manual dengan durasi N menit harus berjalan penuh selama N menit kecuali operator mematikan manual secara eksplisit atau terjadi Emergency Stop / safety lock.\r
   - **Invariant 2 (Immunity to Scheduled OFF)**: Jadwal otomatis interval yang tiba atau berakhir selama periode manual TIDAK BOLEH mematikan pompa atau mengubah timer manual.\r
   - **Invariant 3 (Ownership Protection)**: Jadwal otomatis tidak boleh mengambil alih kepemilikan (`source` tetap `WEB_UI` atau `PHYSICAL_BTN`).\r
   - **Invariant 4 (Smooth Return to Schedule)**: Setelah durasi manual selesai, kendali kembali ke scheduler secara mulus:\r
     - Jika saat manual selesai jadwal sedang aktif, kepemilikan bertransisi mulus ke jadwal tanpa glitch relay OFF/ON.\r
     - Jika tidak ada jadwal aktif, pompa dimatikan dan menunggu jadwal interval berikutnya.\r
   - **Invariant 5 (Safety Estop Preserved)**: Emergency Stop dan interlock keselamatan tetap beroperasi pada Prioritas 1 tertinggi dan langsung mematikan pompa seketika.\r
\r
3. **Minimal Firmware Implementation Changes (`esp32/main/services/well_pump_mgr.c`)**:\r
   - **Guard Awal pada Reconcile**:\r
     Di awal `well_pump_reconcile_schedule(time_t now)`:\r
     ```c\r
     if (s_manual_session_active) {\r
         xSemaphoreGive(s_mutex);\r
         return ESP_OK;\r
     }\r
     ```\r
     Menjamin scheduler tidak pernah mematikan pompa atau memodifikasi state internal selama sesi manual berlangsung.\r
   - **Eliminasi Logika Pembajakan**:\r
     Menghapus blok `Active schedule took over the stop boundary for the existing manual pump run` dan variabel `s_schedule_inherited_manual_run` serta `s_manual_started_during_schedule`.\r
   - **Manual Start Priority Over Running Schedule**:\r
     Di `well_pump_manual_start()`, jika pompa sedang berjalan di bawah jadwal otomatis (`!s_manual_session_active`), perintah manual langsung menaikkan sesi menjadi sesi manual penuh dengan batas waktu baru (`s_max_runtime_sec = duration_sec`). Jika sesi manual sudah aktif, perintah berulang tetap idempoten (tidak memperpanjang deadline).\r
   - **Transisi Mulus pada Akhir Manual**:\r
     Di `well_pump_monitor_task()`, saat batas manual berakhir, jika jadwal kebetulan sedang aktif, kepemilikan bertransisi ke `WELL_PUMP_SOURCE_SCHEDULE` dan siklus log jadwal dimulai, mencegah konflik pemutusan relay sesaat. Jika tidak ada jadwal aktif, relay dimatikan seketika.\r
"""

content = content + section_68

with open(path, 'w', encoding='utf-8', newline='') as f:
    f.write(content)

print("docs/SCHEDULING_AND_MECHANICAL_CONTROL_SPEC.md updated cleanly with CRLF!")
