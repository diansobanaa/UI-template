# ESP32 LOGGER CONSTITUTION
## Undang-Undang Logger Firmware ESP32 AgroTech

**Status:** Draft Arsitektur  
**Lingkup:** Firmware ESP32 AgroTech  
**Media penyimpanan:** MicroSD  
**Konsumen data:** Backend Python untuk pengolahan data, analitik, dan kebutuhan AI di masa depan.

---

# 1. TUJUAN DAN KEDUDUKAN

Dokumen ini menetapkan aturan dasar untuk sistem logger yang berjalan di firmware ESP32 AgroTech.

Logger bertugas mencatat data operasional dan hasil pengukuran ke microSD dalam format terstruktur agar data dapat diekspor, diimpor, dan diolah oleh backend Python pada masa depan.

Data logger akan menjadi sumber data untuk:
- Analisis historis operasional greenhouse.
- Evaluasi keberhasilan dan kegagalan proses fertigasi.
- Analisis penggunaan air dan nutrisi.
- Analisis durasi dan frekuensi penggunaan aktuator.
- Evaluasi kinerja sistem dan sensor.
- Penyediaan dataset untuk analitik dan AI di masa depan.

**Logger ini adalah komponen firmware ESP32. Backend Python bukan bagian dari implementasi logger ini.**

Firmware bertanggung jawab menghasilkan dan menyimpan data. Python bertanggung jawab mengimpor, memvalidasi, mengolah, dan menganalisis data setelah data diekspor.

# 2. PEMISAHAN LOG OPERASIONAL DAN LOGGER EKSPOR

AgroTech memiliki dua kebutuhan pencatatan yang berbeda.

## 2.1. Log Operasional Firmware

Log operasional digunakan untuk kebutuhan operasional harian, termasuk riwayat yang ditampilkan pada Web UI.

Contohnya:
- Riwayat mixing.
- Riwayat fertigasi.
- Status berhasil, gagal, atau dibatalkan.
- Informasi yang diperlukan operator untuk memantau sistem.

Log operasional yang sudah berjalan harus tetap berfungsi sebagaimana mestinya.

Implementasi logger baru DILARANG:
- Menghapus riwayat operasional yang sudah ada.
- Mengubah format log operasional tanpa kebutuhan dan persetujuan terpisah.
- Mengganti sumber data Web UI dengan file logger ekspor.
- Membuat Web UI bergantung pada keberhasilan penulisan logger ekspor.
- Mengubah perilaku scheduler atau protokol aktuator hanya demi memenuhi format arsip.

## 2.2. Logger Ekspor ESP32

Logger ekspor merupakan sistem pencatatan terstruktur yang berjalan di firmware ESP32 dan menyimpan data pada microSD.

Tujuan utamanya adalah menghasilkan arsip data yang konsisten untuk diunduh dan diproses backend Python.

Karakteristiknya:
- Tidak bergantung pada tampilan Web UI.
- Tidak menggunakan format teks presentasi yang dirancang untuk manusia sebagai format data utama.
- Menggunakan skema data yang eksplisit dan berversi.
- Mempertahankan informasi sumber, waktu, satuan, status, dan identitas kejadian.
- Dirancang agar dapat dikembangkan untuk berbagai kategori data.
- Tidak mengambil alih fungsi log operasional yang sudah ada.

Kedua sistem boleh mencatat kejadian yang berkaitan, tetapi keduanya memiliki tujuan dan kontrak data yang berbeda.

Duplikasi data yang disengaja harus memiliki alasan yang jelas. Logger ekspor tidak boleh sekadar menyalin seluruh tampilan Web UI ke microSD.

# 3. PRINSIP ARSITEKTUR

## 3.1. ESP32 Sebagai Penghasil Data

ESP32 adalah sumber utama data operasional dan pengukuran yang benar-benar tersedia di perangkat.

Logger hanya boleh mencatat data yang:
- Diperoleh dari sensor.
- Dihasilkan oleh proses kontrol.
- Berasal dari konfigurasi yang benar-benar digunakan.
- Dihasilkan dari perhitungan yang dapat dijelaskan.
- Diperoleh dari status perangkat yang memang dapat diverifikasi.

Logger DILARANG mengarang nilai, mengubah nilai yang tidak diketahui menjadi nol, atau mengklaim hasil pengukuran yang tidak tersedia.

## 3.2. Pemisahan Tanggung Jawab

Logger hanya bertanggung jawab mencatat data.

Logger DILARANG:
- Mengendalikan GPIO.
- Menyalakan atau mematikan pompa, kipas, lampu, atau aktuator lainnya.
- Mengubah jadwal.
- Mengubah konfigurasi fertigasi.
- Mengambil alih logika keselamatan.
- Mengubah state machine proses.
- Menunda pemeriksaan keselamatan demi menyelesaikan penulisan file.

Kegagalan logger tidak boleh menyebabkan firmware kehilangan kemampuan menjalankan logika kontrol dan keselamatan yang sudah berlaku.

## 3.3. Kontrak Data Stabil

Format logger harus ditetapkan sebagai kontrak antara firmware ESP32 dan sistem Python yang akan mengimpor datanya.

Perubahan skema harus disengaja, terdokumentasi, dan memiliki versi.

Perubahan skema tidak boleh secara diam-diam mengubah arti field lama.

# 4. FORMAT DATA

## 4.1. Format Utama: JSON Lines (JSONL)

Format arsip logger yang direkomendasikan adalah JSON Lines.

Ketentuannya:
- Satu baris berisi satu objek JSON lengkap.
- Setiap record berdiri sendiri.
- Record baru ditambahkan tanpa membaca dan menulis ulang seluruh file.
- File dapat diproses baris demi baris oleh Python.
- Baris terakhir yang tidak lengkap akibat kegagalan daya tidak boleh membuat seluruh file tidak dapat diproses.

JSONL dipilih agar proses ekspor dan pengolahan data historis lebih sederhana serta tidak memerlukan seluruh file dimuat ke RAM sekaligus.

Format ini adalah format arsip logger ESP32, bukan format respons API Python dan bukan format tampilan Web UI.

## 4.2. Struktur Dasar Record

Setiap record harus mengikuti struktur dasar yang sesuai dengan jenis datanya.

Field umum yang direkomendasikan:

- `schema_version`: versi skema record.
- `record_type`: kategori record.
- `record_id`: identitas unik record.
- `timestamp`: waktu kejadian dengan zona waktu yang eksplisit.
- `device_id`: identitas perangkat ESP32.
- `complex_id`: identitas kompleks greenhouse.

Field tambahan:
- `greenhouse_id`: identitas greenhouse jika relevan.
- `source`: sumber pemicu jika relevan.
- Field khusus kategori data.

Tidak semua record harus memiliki seluruh field opsional. Field wajib dan opsional untuk setiap jenis record harus ditetapkan dalam skema masing-masing.

Nama field dan tipe data harus konsisten.

## 4.3. Timestamp dan Durasi

Timestamp menggunakan format ISO 8601 dengan zona waktu yang eksplisit.

Contoh:

`2026-10-28T17:15:30+07:00`

Jika durasi suatu aktivitas dicatat, durasi harus dihitung menggunakan monotonic clock, bukan hanya mengurangi dua timestamp kalender.

Hal ini diperlukan karena RTC dapat disinkronkan atau mengalami perubahan ketika suatu aktivitas masih berlangsung.

Jika waktu kalender tidak tersedia atau belum valid, firmware tidak boleh mengarang timestamp yang seolah-olah akurat. Kondisi tersebut harus direpresentasikan secara eksplisit sesuai skema yang ditetapkan.

# 5. KATEGORI LOGGER

Arsitektur logger harus dapat mengakomodasi kategori berikut.

## 5.1. Telemetry

Berisi hasil pengukuran sensor, misalnya:
- Suhu.
- Kelembapan.
- EC, jika sensor tersedia.
- Intensitas cahaya, jika sensor tersedia.
- Pengukuran lain yang benar-benar didukung firmware.

Setiap pengukuran harus mempertahankan nama field, satuan, waktu pengambilan, dan identitas perangkat yang relevan.

Frekuensi pencatatan harus ditetapkan berdasarkan kebutuhan analisis dan kapasitas sistem.

Interval pembaruan Web UI tidak otomatis menjadi interval penyimpanan telemetry.

## 5.2. Fertigasi

Berisi informasi proses fertigasi, termasuk:
- Identitas siklus atau batch.
- Identitas greenhouse tujuan.
- Sumber pemicu.
- Target air.
- Volume air yang terukur, jika tersedia.
- Target dosis nutrisi A dan B.
- Dosis aktual berdasarkan sumber pengukuran atau estimasi yang tersedia.
- Rasio dosis dan dasar perhitungannya.
- Tahapan proses.
- Durasi tahap, jika tersedia.
- Status akhir.
- Alasan kegagalan atau pembatalan.

Logger harus membedakan target, hasil pengukuran, hasil estimasi, dan nilai yang tidak tersedia.

Jika volume air diukur menggunakan sensor, record harus membedakan volume target dari volume yang terukur.

Jika volume distribusi tidak diukur dengan sensor, logger tidak boleh mengklaim bahwa volume target adalah volume aktual yang benar-benar terkirim.

Snapshot konfigurasi dan resep yang digunakan harus dipertahankan agar riwayat lama tidak berubah ketika konfigurasi baru diterapkan.

Pencatatan harus mempertimbangkan proses yang gagal, dibatalkan, atau terputus akibat reboot. Mekanisme identitas siklus dan pencatatan status awal/akhir harus ditetapkan sebelum implementasi logger fertigasi penuh.

## 5.3. Aktuator

Kategori ini mencakup:
- Well pump.
- Pompa distribusi.
- Pompa dosing.
- Kipas greenhouse.
- Lampu greenhouse.
- Aktuator lain yang nantinya disetujui untuk dicatat.

Aktuator menggunakan struktur record yang konsisten dengan field identitas perangkat dan jenis aktuator.

Contoh nilai `record_type`:

`actuator_cycle`

Contoh identitas aktuator:

- `well_pump`
- `pump_dist`
- `gh_blower_fan`
- `gh_lamp`

Daftar identitas final harus mengikuti penamaan yang benar-benar digunakan firmware.

Untuk siklus ON/OFF, record dapat berisi:
- Waktu mulai.
- Waktu selesai.
- Durasi.
- Sumber pemicu.
- Hasil perintah kontrol.
- Status atau alasan kegagalan jika tersedia.

Logger tidak boleh menyatakan bahwa aktuator secara fisik bekerja atau berhenti jika firmware hanya dapat memastikan bahwa perintah telah dikirim ke jalur kontrol.

# 6. ATURAN KHUSUS LOGGER WELL PUMP

Implementasi pertama hanya mencakup well pump.

Ruang lingkup ini tidak memberikan izin untuk mengubah logika kontrol aktuator lain.

Logger well pump harus mencatat siklus aktivitas berdasarkan jalur kontrol aktuator yang sudah ada.

Sumber pemicu yang harus dapat dibedakan:
- `schedule`
- `manual_web_ui`
- `manual_physical_button`

Nilai tersebut adalah contoh enum yang direkomendasikan. Implementasi harus menyesuaikannya dengan sumber kejadian yang benar-benar dapat diketahui firmware.

Record siklus harus memuat, sesuai skema final:
- Identitas record.
- Identitas kompleks.
- Identitas well pump.
- Timestamp.
- Waktu mulai dan selesai.
- Durasi.
- Sumber pemicu.
- Hasil siklus.

Prinsip pencatatan:
- Siklus yang selesai dicatat satu kali.
- Perintah ON berulang ketika pompa sudah ON tidak boleh membuat siklus baru.
- Perintah OFF ketika pompa sudah OFF tidak boleh menghasilkan siklus palsu.
- Siklus yang terputus akibat reboot tidak boleh dicatat sebagai sukses jika keberhasilannya tidak dapat dibuktikan.
- Kegagalan penulisan log tidak boleh menahan perintah OFF atau logika keselamatan.

Kriteria sukses harus didefinisikan sesuai bukti yang tersedia dari jalur kontrol. Keberhasilan penulisan GPIO expander atau perintah relay tidak otomatis membuktikan keadaan fisik pompa.

# 7. PENYIMPANAN MICROSD

MicroSD adalah media arsip logger ESP32.

Sebelum implementasi, firmware harus mengaudit mekanisme penyimpanan yang sudah ada, termasuk `TELEM_STORE`, format file, akses filesystem, antrean, dan penguncian.

Logger baru DILARANG langsung membuat jalur akses filesystem terpisah tanpa memeriksa apakah hal tersebut dapat menimbulkan konflik.

Prinsip penyimpanan:
- Gunakan satu mekanisme penulisan yang terkoordinasi.
- Hindari akses tulis bersamaan dari task yang berbeda.
- Gunakan buffer dengan batas ukuran yang jelas.
- Jangan memuat seluruh file ke RAM.
- Jangan melakukan operasi file yang blocking dari jalur kontrol keselamatan.
- Tangani kondisi kartu tidak tersedia, gagal ditulis, atau penuh.
- Pisahkan file berdasarkan kategori dan periode sesuai kebijakan yang ditetapkan.
- Pertahankan kemampuan membaca record lama selama skemanya masih didukung.

Contoh struktur folder yang direkomendasikan:

`/sdcard/logs/telemetry/`

`/sdcard/logs/fertigation/`

`/sdcard/logs/actuator/`

Contoh nama file harian:

- `telemetry_20261028.jsonl`
- `fertigation_20261028.jsonl`
- `actuator_20261028.jsonl`

Struktur ini adalah rancangan yang harus dicocokkan dengan implementasi penyimpanan yang sudah ada sebelum digunakan. Jangan membuat sistem penyimpanan kedua jika mekanisme yang ada dapat diperluas secara aman.

# 8. ISOLASI DARI KONTROL AKTUATOR

Aktivitas logging bukan bagian dari syarat keselamatan untuk menghentikan aktuator.

Logger tidak boleh:
- Menahan perintah OFF sampai file selesai ditulis.
- Mengunci task kontrol selama operasi filesystem.
- Mengubah timeout aktuator.
- Mengubah protokol mixing atau fertigasi.
- Mengubah respons terhadap sensor keselamatan.
- Mengambil alih kepemilikan GPIO atau jalur kontrol aktuator.

Jika penulisan log gagal, sistem harus tetap menjalankan kontrol sesuai kebijakan keselamatan firmware.

Kehilangan suatu record harus ditangani sebagai masalah pencatatan, bukan alasan untuk mengganggu kontrol proses.

# 9. ANTREAN DAN PRIORITAS DATA

Karena telemetry dapat menghasilkan data jauh lebih banyak daripada log kejadian, sistem harus memiliki kebijakan antrean yang terukur.

Ketentuan:
- Penggunaan RAM harus dibatasi.
- Telemetry tidak boleh menghabiskan seluruh kapasitas antrean sehingga event penting tidak dapat dicatat.
- Kegagalan, pembatalan, dan kejadian aktuator penting harus memperoleh prioritas yang sesuai.
- Jika antrean penuh, kebijakan penanganannya harus eksplisit.
- Kehilangan record harus dapat didiagnosis jika memungkinkan.
- Logger tidak boleh mengklaim bahwa data telah tersimpan permanen jika record masih berada di antrean RAM.

Strategi antrean, ukuran buffer, prioritas, dan kebijakan ketika microSD lambat harus ditentukan berdasarkan audit serta pengujian firmware.

Jangan menetapkan angka kapasitas atau frekuensi penulisan tanpa pengukuran dan dasar teknis.

# 10. KEBIJAKAN FILE DAN RETENSI

Ukuran file, jumlah file, dan umur arsip harus dikendalikan.

Sebelum implementasi penuh, tetapkan:
- Batas ukuran file.
- Periode rotasi file.
- Kebijakan ketika kapasitas microSD menipis.
- Kebijakan retensi dan penghapusan arsip lama.
- Perilaku ketika tanggal RTC tidak valid.
- Cara membedakan file dari perangkat dan kompleks yang berbeda.

Penghapusan data lama tidak boleh diterapkan secara otomatis sebelum kebijakan retensi disetujui.

Logger tidak boleh menghapus file hanya karena file tersebut tidak dikenal oleh versi firmware terbaru.

# 11. KONTRAK DENGAN BACKEND PYTHON

Backend Python merupakan konsumen arsip logger, bukan pengendali logger.

Alur data yang dituju:

ESP32 menghasilkan record
→ Record ditulis ke microSD
→ Arsip diekspor
→ Python mengimpor file
→ Python memvalidasi dan mengolah data
→ Dataset siap digunakan untuk analitik dan AI.

Tanggung jawab ESP32:
- Menghasilkan data yang benar.
- Menjaga struktur record sesuai skema.
- Menyimpan identitas, waktu, satuan, dan status yang relevan.
- Tidak mencampur nilai aktual dengan nilai estimasi tanpa penanda.

Tanggung jawab Python:
- Membaca file dan record.
- Memvalidasi skema dan tipe data.
- Mendeteksi record rusak atau duplikat.
- Mengelompokkan data berdasarkan perangkat, kompleks, greenhouse, waktu, dan jenis kejadian.
- Mempertahankan perbedaan antara data terukur, estimasi, target, dan data yang tidak tersedia.
- Menyiapkan data untuk analitik dan AI.

ESP32 tidak bertanggung jawab menjalankan analisis AI.

Format arsip harus dirancang agar dapat diproses tanpa harus meniru tampilan teks Web UI atau mengurai kalimat bebas.

# 12. VERSI SKEMA DAN KOMPATIBILITAS

Setiap record harus membawa versi skema yang sesuai.

Perubahan skema harus:
- Didokumentasikan.
- Mempertahankan arti field yang sudah ada.
- Memperhitungkan kompatibilitas dengan arsip lama.
- Tidak mengubah nama field atau satuan secara diam-diam.
- Tidak membuat Python menafsirkan data lama dengan aturan baru tanpa penanda.

Penambahan kategori log harus menggunakan prinsip dan kontrak yang sama.

# 13. PENGUJIAN DAN KRITERIA PENERIMAAN

Sebelum logger dianggap selesai, lakukan pengujian berikut.

## Integritas data
- Record valid dapat ditulis dan dibaca.
- Setiap baris merupakan objek JSON yang berdiri sendiri.
- Timestamp, satuan, sumber, dan status konsisten.
- Record tidak menggambarkan data yang tidak benar-benar diketahui.

## Isolasi kontrol
- Kegagalan penulisan tidak menahan perintah OFF.
- Penulisan log tidak mengubah jadwal atau urutan kontrol.
- Task kontrol tidak bergantung pada keberhasilan microSD.

## Ketahanan penyimpanan
- Firmware tetap menangani kondisi microSD tidak tersedia.
- Kegagalan penulisan dapat didiagnosis.
- File yang memiliki baris terakhir tidak lengkap tetap dapat diproses sampai baris valid terakhir.
- Penggunaan RAM tetap terkendali.

## Kompatibilitas Python
- File dapat diproses baris demi baris.
- Record dapat dikelompokkan berdasarkan kategori.
- Record duplikat dapat dikenali menggunakan identitas record.
- Skema dapat divalidasi.
- Nilai target, terukur, estimasi, dan tidak tersedia tidak tercampur.

## Batas ruang lingkup
- Implementasi tahap pertama hanya mencatat well pump.
- Riwayat operasional Web UI tetap berfungsi.
- Tidak ada perubahan tidak terkait pada kontrol aktuator, scheduler, fertigasi, atau antarmuka.
- Ekspansi ke kategori lain dilakukan sebagai tahap terpisah.

# 14. URUTAN IMPLEMENTASI WAJIB

Urutan pengerjaan:

1. Audit `TELEM_STORE` dan mekanisme microSD yang sudah ada.
2. Identifikasi sumber data dan mekanisme log operasional yang digunakan Web UI.
3. Pastikan jalur logger ekspor dapat dipisahkan tanpa mengganggu log operasional.
4. Finalisasi kontrak skema JSONL.
5. Buat contoh record dan validasi bahwa formatnya dapat diproses oleh Python.
6. Implementasikan logger well pump saja.
7. Uji jalur ON/OFF dan semua sumber pemicu yang tersedia.
8. Uji kondisi kegagalan microSD, baris tidak lengkap, dan batas RAM.
9. Jika perubahan firmware diperlukan, lakukan build, flash ke ESP32, dan verifikasi pasca-flash sesuai prosedur proyek.
10. Dokumentasikan hasil pengujian dan perubahan yang benar-benar dilakukan.

Jangan memperluas implementasi ke seluruh telemetry, fertigasi, kipas, dan lampu sebelum tahap pertama terbukti aman.

# 15. ATURAN AKHIR

Undang-undang ini berlaku untuk pengembangan logger pada firmware ESP32 AgroTech.

Prinsip utamanya:

**Logger ESP32 adalah sistem arsip data terstruktur untuk ekspor dan analisis masa depan. Logger bukan log tampilan Web UI, bukan backend Python, dan bukan bagian dari mekanisme pengendalian aktuator.**

Logger harus menjaga integritas data tanpa mengorbankan keselamatan, kestabilan, dan fungsi utama firmware.

Setiap pengembangan wajib mengikuti pemisahan tanggung jawab ini.