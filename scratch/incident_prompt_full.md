<USER_REQUEST>
# CRITICAL INCIDENT — AUDIT DAN PERBAIKI EKSEKUSI ULANG JADWAL FERTIGASI

**Prioritas: CRITICAL — Unexpected Actuator Activation**

## 1. DESKRIPSI INSIDEN

Terjadi insiden serius pada sistem AgroTech.

Urutan kejadian berdasarkan pengamatan pengguna:

1. Pengguna membuka dan mengedit jadwal Well Pump dengan trigger Interval dan jumlah eksekusi yang cukup besar, sekitar 170 kali.
2. Proses editing berhasil disimpan.
3. Setelah itu, secara tidak terduga, protokol mixing berjalan.
4. Selanjutnya, sistem menjalankan proses fertigasi yang berkaitan dengan jadwal yang menurut pengamatan pengguna seharusnya sudah dieksekusi sekitar pukul 12.15.
5. Ketika kejadian diketahui, waktu sudah sekitar pukul 13:40.

**Penyebab kejadian belum diketahui.**

Pengguna menduga bahwa editing jadwal dengan sekitar 170 eksekusi mungkin membebani sistem, memicu restart, kemudian menyebabkan scheduler menjalankan kembali jadwal yang sudah pernah dieksekusi. Anggap ini sebagai HIPOTESIS yang harus diverifikasi, bukan kesimpulan awal.

Kemungkinan lain harus diperiksa berdasarkan bukti aktual dari firmware, log, data jadwal, dan alur eksekusi.

## 2. MISI UTAMA

Lakukan audit menyeluruh untuk menemukan penyebab pasti mengapa protokol mixing dan fertigasi berjalan kembali secara tidak terduga setelah editing jadwal Well Pump Interval.

Setelah akar masalah ditemukan, lakukan perbaikan sekecil mungkin yang benar-benar menyelesaikan penyebabnya, disertai regression test untuk mencegah kejadian serupa.

Prioritas utama:

1. Mencegah eksekusi ulang jadwal lama yang sudah selesai.
2. Mencegah editing jadwal Well Pump memicu eksekusi mixing atau fertigasi yang tidak semestinya.
3. Menjamin pemulihan setelah restart tidak mengeksekusi ulang pekerjaan yang sudah selesai.
4. Mempertahankan jadwal baru, pengulangan yang memang sah, dan perilaku normal sistem.

Jangan menganggap semua jadwal yang waktunya sudah lewat harus selalu dilewati. Sistem memang dapat memiliki aturan menjalankan jadwal yang masih berada dalam active window. Audit aturan tersebut dan bedakan antara pekerjaan yang masih sah untuk dieksekusi dengan pekerjaan yang sudah selesai.

## 3. TAHAP PERTAMA — LINDUNGI SISTEM DAN PERTAHANKAN BUKTI

Sebelum mengubah kode:

1. Periksa status Git, branch, HEAD, dan seluruh perubahan lokal yang belum di-commit.
2. Jangan menghapus, menimpa, atau mereset pekerjaan yang sudah ada.
3. Kumpulkan log yang tersedia sebelum dan setelah kejadian.
4. Simpan atau dokumentasikan konfigurasi jadwal Well Pump yang diedit, termasuk trigger, interval, jumlah eksekusi, waktu mulai, serta status eksekusinya jika tersedia.
5. Periksa riwayat proses mixing dan fertigasi yang berkaitan dengan kejadian tersebut.
6. Periksa status firmware dan konfigurasi aktual yang sedang digunakan.
7. Jika terdapat kemungkinan eksekusi otomatis berulang yang belum terkendali, cegah pengujian yang dapat menyalakan pompa secara tidak sengaja sampai jalur pemicunya dipahami.

**Jangan melakukan eksperimen dengan pompa aktif hanya untuk mencoba mereproduksi insiden ini. Gunakan test harness, mock actuator, atau mode diagnostik yang aman apabila memungkinkan.**

Jangan menyimpulkan akar masalah hanya berdasarkan gejala bahwa kejadian berlangsung setelah editing jadwal.

## 4. AUDIT A — APAKAH ESP32 MENGALAMI RESTART?

Cari bukti yang dapat memastikan atau menyangkal dugaan restart.

Periksa:

- Reset reason ESP32, jika tersedia.
- Boot counter dan log boot.
- Serial log sebelum dan sesudah insiden.
- Watchdog timeout, panic, stack overflow, dan exception.
- Error alokasi memori atau kondisi heap kritis.
- Kondisi task FreeRTOS, deadlock, atau starvation.
- Kegagalan I2C/PCF8574 atau mekanisme storage yang berhubungan dengan proses tersebut.
- Apakah editing dan penyimpanan jadwal mengalokasikan atau menyalin struktur data dalam jumlah besar.
- Apakah terdapat kebocoran memori atau penggunaan stack berlebihan saat memproses sekitar 170 occurrence.
- Apakah operasi penyimpanan jadwal bersifat atomik dan apakah pembacaan konfigurasi dapat terjadi di tengah proses pembaruan.

Jika tidak ada bukti yang cukup untuk memastikan restart, nyatakan bahwa restart belum dapat dibuktikan. Jangan membuat kesimpulan berdasarkan dugaan.

Jika restart terbukti, tentukan penyebab restart secara terpisah dari penyebab scheduler mengaktifkan kembali jadwal.

## 5. AUDIT B — JALUR EDITING JADWAL WELL PUMP

Telusuri alur lengkap:

Web UI → REST/API atau mekanisme konfigurasi yang aktual → penyimpanan konfigurasi → firmware → scheduler.

Verifikasi bagaimana sistem menangani editing jadwal Well Pump dengan Interval dan sekitar 170 eksekusi.

Periksa:

1. Apakah proses edit hanya memperbarui konfigurasi jadwal Well Pump yang dipilih?
2. Apakah pengeditan tersebut tidak sengaja membuat ulang atau mereset status eksekusi jadwal lain?
3. Apakah identifier schedule tetap stabil setelah diedit?
4. Apakah nomor revisi, timestamp pembaruan, atau identitas occurrence berubah dengan cara yang menyebabkan jadwal lama dianggap sebagai jadwal baru?
5. Apakah daftar schedule atau antrean internal dibuat ulang setelah penyimpanan?
6. Apakah operasi edit menyentuh state mixing, delivery, fertigation, atau scheduler global?
7. Apakah konfigurasi jadwal dibaca ulang secara konsisten dan lengkap?
8. Apakah terjadi race condition antara proses penyimpanan, scheduler, dan task mixing/fertigasi?
9. Apakah occurrence yang sudah selesai ikut dibuat ulang, kehilangan status, atau dianggap belum pernah dieksekusi?

Jangan membatasi pemeriksaan hanya pada Web UI. Namun, perubahan backend atau firmware hanya dilakukan apabila bukti menunjukkan sumber masalah berada di sana.

## 6. AUDIT C — IDEMPOTENSI DAN PEMULIHAN SCHEDULER

Ini merupakan bagian paling penting.

Telusuri seluruh mekanisme yang dapat membuat scheduler menjalankan pekerjaan yang sama kembali.

Periksa secara khusus:

- Scheduler startup dan inisialisasi setelah restart.
- Pemulihan schedule dari penyimpanan.
- Perhitungan occurrence untuk trigger Interval.
- Perilaku ketika jumlah occurrence sangat besar.
- Arti dan perlakuan terhadap `occurrences=0`, jika digunakan dalam implementasi aktual.
- Batas waktu jadwal, active window, grace period, dan late-start behavior.
- Penyimpanan status occurrence yang telah diproses atau diselesaikan.
- Penentuan apakah pekerjaan berstatus pending, ready, mixing, delivery, selesai, gagal, atau perlu recovery.
- Antrean mixing dan fertigasi serta cara antrean tersebut dibuat ulang.
- Hubungan antara schedule induk dengan pekerjaan mixing dan fertigasi yang dihasilkan.
- Kemungkinan satu schedule menghasilkan pekerjaan internal yang sama lebih dari sekali.
- Kemungkinan schedule lama diregenerasi menjadi pekerjaan mixing/delivery yang baru.
- Kemungkinan penyimpanan konfigurasi berhasil tetapi status eksekusi tidak tersimpan, atau sebaliknya.
- Apakah scheduler membedakan schedule baru yang memang harus dijalankan dari occurrence lama yang sudah selesai.

Periksa pula apakah perubahan timestamp RTC, sinkronisasi waktu, atau perbandingan waktu lokal dapat menyebabkan occurrence yang lama terlihat layak dijalankan kembali.

### Persyaratan kebenaran

Sistem harus memiliki cara yang dapat diandalkan untuk membedakan:

1. Pekerjaan yang belum pernah dijalankan dan memang waktunya tiba.
2. Pekerjaan yang sedang berjalan dan memerlukan recovery yang memang sah.
3. Pekerjaan yang sudah selesai dan tidak boleh dijalankan ulang.
4. Pekerjaan yang gagal dan boleh diulang hanya menurut kebijakan retry yang eksplisit.
5. Pekerjaan baru yang memang dihasilkan dari schedule yang telah diedit.

Jangan menggunakan timestamp saja sebagai identitas unik jika hal itu dapat menyebabkan occurrence yang berbeda dianggap sama atau occurrence yang sama dianggap baru.

Jika implementasi aktual menggunakan ID schedule dan waktu occurrence, periksa apakah kombinasi tersebut tetap stabil ketika terjadi edit, reload, atau restart.

**Jangan menambahkan mekanisme deduplikasi baru secara membabi buta. Audit mekanisme existing terlebih dahulu dan perbaiki titik yang benar-benar menyebabkan eksekusi ulang.**

## 7. AUDIT D — PROTOKOL MIXING DAN FERTIGASI

Telusuri hubungan dari scheduler sampai actuator ON.

Identifikasi:

1. Fungsi yang membuat atau mengaktifkan pekerjaan mixing.
2. Fungsi yang menentukan kapan mixing boleh dimulai.
3. Fungsi yang meneruskan pekerjaan ke fertigasi/delivery.
4. Cara sistem menentukan schedule mana yang menjadi sumber pekerjaan tersebut.
5. Cara status pekerjaan disimpan sebelum, selama, dan setelah mixing.
6. Cara sistem mencegah schedule yang sama memulai proses mixing berulang.
7. Cara recovery setelah restart memastikan pekerjaan yang sudah selesai tidak dimulai kembali.
8. Apakah perubahan schedule Well Pump dapat secara tidak langsung memanggil jalur pembuatan pekerjaan mixing.
9. Apakah proses mixing dapat dimulai karena state internal READY atau PENDING yang dibuat ulang, walaupun schedule asal sudah selesai.
10. Apakah terdapat dua task atau dua jalur pemicu yang mengeksekusi pekerjaan sama.

Audit harus melacak satu kejadian secara end-to-end, mulai dari sumber schedule sampai perintah actuator.

Jangan hanya memperbaiki status pada Web UI. Jika penyebabnya berada pada firmware scheduler atau state machine, perbaikannya harus berada pada sumber masalah tersebut.

## 8. AUDIT E — BATASAN KHUSUS TRIGGER INTERVAL

Periksa apakah penanganan sekitar 170 eksekusi meningkatkan risiko overload atau kesalahan perhitungan occurrence.

Verifikasi:

- Apakah semua occurrence benar-benar harus dibuat sekaligus di RAM.
- Apakah jumlah occurrence dibatasi dan divalidasi dengan benar.
- Apakah perhitungan waktu dan jumlah eksekusi dapat overflow atau menghasilkan nilai tidak valid.
- Apakah penanganan interval menggunakan loop yang berpotensi memblokir task penting.
- Apakah memuat atau menyimpan jadwal menyebabkan scheduler membaca data parsial.
- Apakah pengeditan jadwal interval dapat mereset counter atau penanda occurrence.
- Apakah occurrence yang sudah berlalu diproses sebagai backlog.
- Apakah backlog diproses sesuai kebijakan yang memang dimaksudkan, atau justru seluruhnya memicu proses baru.
- Apakah waktu eksekusi satu per satu sudah dibedakan dari waktu schedule diedit.

Jangan mengurangi jumlah pengulangan yang sah atau mengubah semantik trigger Interval sebagai solusi cepat, kecuali audit membuktikan perilaku tersebut memang cacat dan perbaikan semantiknya diperlukan.

Jika dibutuhkan batas jumlah atau strategi pemrosesan bertahap, pastikan perubahan tersebut tidak merusak jadwal yang valid dan tidak menghilangkan eksekusi yang sah.

## 9. WAJIB MENENTUKAN ROOT CAUSE SEBELUM PATCH

Sebelum melakukan perubahan, tuliskan temuan internal atau laporan audit singkat yang berisi:

- Apakah restart benar-benar terjadi dan buktinya.
- Jalur yang menyebabkan mixing dimulai.
- Schedule dan occurrence yang dianggap sebagai sumber pemicu.
- Mengapa pekerjaan yang menurut pengguna sudah selesai kembali memenuhi syarat eksekusi.
- Apakah penyebabnya overload, state hilang, race condition, kesalahan active window, pemrosesan backlog, regenerasi pekerjaan, atau penyebab lain.
- File dan fungsi spesifik yang bermasalah.
- Perbaikan minimal yang diusulkan dan mengapa perbaikan itu menghentikan akar masalah.

Jangan menganggap semua dugaan di atas pasti terjadi. Pilih kesimpulan berdasarkan bukti.

Jika log historis tidak cukup untuk memastikan urutan kejadian, nyatakan keterbatasannya. Gunakan reproduksi terkontrol dan instrumentation minimal untuk membuktikan mekanisme kesalahan. Jangan mengarang penyebab pasti dari kejadian lama.

## 10. IMPLEMENTASI PERBAIKAN

Setelah root cause ditemukan:

1. Perbaiki sumber masalah dengan perubahan sesempit mungkin.
2. Pertahankan kontrak data dan semantik schedule selama tidak terbukti menjadi sumber bug.
3. Jangan melakukan refactor besar.
4. Jangan mengubah fungsi Well Pump, dosing pump, atau kontrol aktuator yang tidak relevan.
5. Jangan mengubah protokol mixing yang sudah benar, kecuali ada cacat spesifik di alur pemicu atau recovery yang terbukti.
6. Jangan sekadar menyembunyikan masalah pada UI atau mencegah status ditampilkan.
7. Jangan menghapus schedule lama untuk menyembunyikan replay.
8. Jangan membuat semua schedule yang waktunya sudah lewat otomatis dilewati tanpa memeriksa aturan active window yang sudah diterapkan proyek.
9. Pastikan perubahan tidak menghilangkan jadwal baru yang memang harus berjalan.
10. Pastikan kegagalan penyimpanan status tidak menghasilkan replay tanpa kontrol atau pemulihan yang benar.

Jika ditemukan celah idempotensi, pastikan pekerjaan yang sama tidak dapat mengaktifkan mixing atau fertigasi lagi hanya karena konfigurasi dimuat ulang, scheduler diinisialisasi ulang, atau ESP32 restart.

Jika ditemukan masalah overload, perbaiki penyebab penggunaan memori atau waktu pemrosesannya, bukan sekadar menaikkan ukuran stack atau heap tanpa bukti.

Jika ditemukan race condition, gunakan mekanisme sinkronisasi yang sesuai dengan arsitektur aktual dan tetap menjaga agar jalur keselamatan actuator tidak terhambat.

## 11. REGRESSION TEST WAJIB

Tambahkan atau perbarui pengujian yang relevan.

Semua pengujian berisiko mengaktifkan pompa harus menggunakan mock actuator, simulasi, atau test harness yang aman.

### Skenario A — Editing Interval besar

1. Buat atau gunakan jadwal Well Pump Interval dengan sekitar 170 occurrence.
2. Simulasikan proses penyimpanan dan reload konfigurasi.
3. Pastikan schedule dapat diproses tanpa merusak state schedule lain.
4. Pastikan editing tidak memicu mixing atau fertigasi milik schedule lain.

### Skenario B — Occurrence yang telah selesai

1. Buat schedule dengan occurrence yang sudah ditandai selesai.
2. Muat ulang konfigurasi dan jalankan kembali evaluasi scheduler.
3. Pastikan occurrence yang selesai tidak menyalakan mixing atau fertigasi lagi.

### Skenario C — Restart recovery

1. Simulasikan pekerjaan yang sudah selesai.
2. Simulasikan restart atau reinitialisasi scheduler.
3. Pastikan pekerjaan yang telah selesai tidak dibuat atau dieksekusi kembali.

### Skenario D — Active window dan late start

Verifikasi jadwal yang memang belum selesai dan masih memenuhi kebijakan active window tetap dapat berjalan sesuai aturan yang ada.

Jangan sampai perbaikan replay guard mematikan kemampuan menjalankan jadwal terlambat yang memang masih sah.

### Skenario E — Mixing dan delivery

Pastikan satu occurrence menghasilkan pekerjaan mixing dan delivery sesuai desain yang berlaku, bukan menghasilkan pekerjaan duplikat setelah reload atau recovery.

### Skenario F — Editing schedule lain

Pastikan editing Well Pump tidak mengubah status eksekusi schedule fertigasi lain yang tidak berkaitan.

### Skenario G — Restart saat proses sedang berjalan

Uji status pekerjaan yang benar-benar sedang berjalan secara terpisah dari pekerjaan yang sudah selesai. Pastikan kebijakan recovery tidak melakukan duplikasi dan tidak menyebabkan aktuator berjalan tanpa alasan yang sah.

### Skenario H — Regression sistem

Jalankan test suite yang relevan untuk scheduler, trigger Interval, mixing, fertigation/delivery, konfigurasi, dan pemulihan setelah restart.

Laporkan hasil test yang benar-benar dijalankan. Jangan menyatakan semua test lulus jika sebagian belum dilakukan.

## 12. BUILD, FLASH, DAN VERIFIKASI ESP32

Karena perbaikan mungkin memerlukan perubahan firmware, langkah implementasi belum selesai hanya dengan mengubah kode.

Setelah root cause terbukti dan regression test lulus:

1. Tinjau keseluruhan diff.
2. Pastikan tidak ada perubahan yang tidak berkaitan atau menimpa pekerjaan pengguna.
3. Jalankan build firmware menggunakan prosedur resmi repository, termasuk script proyek yang berlaku.
4. Jalankan pengujian yang relevan.
5. Jika build gagal atau pengujian kritis gagal, jangan flash firmware tersebut.
6. Jika seluruh pemeriksaan kritis lolos, langsung flash firmware ke ESP32 menggunakan prosedur resmi proyek.
7. Verifikasi hasil flash, boot, reset reason, dan serial log.
8. Pastikan ESP32 tidak memasuki reboot loop atau mengalami error baru yang relevan.
9. Verifikasi bahwa scheduler tidak memproses ulang occurrence yang sudah selesai setelah boot.
10. Setelah replay guard dan keselamatan sudah tervalidasi, lakukan uji operasional terkontrol.

Jangan sengaja memicu restart berulang atau menguji sekitar 170 occurrence dengan aktuator fisik aktif hanya untuk memastikan sistem tidak replay.

Pada tahap pertama setelah flash, verifikasi bahwa mixing dan fertigasi tidak dimulai hanya karena proses boot atau reload schedule. Uji aktivasi yang sah menggunakan kondisi aman, dan pastikan ada pengawasan selama pengujian fisik.

Jika pengujian membuktikan risiko replay masih ada, hentikan uji aktuator dan jangan menyatakan perbaikan selesai.

## 13. LAPORAN AKHIR WAJIB

Berikan laporan dengan bagian berikut:

**A. Root cause**

- Penyebab yang terbukti.
- Bukti log atau reproduksi.
- Apakah restart terjadi.
- Jalur pemicu mixing dan fertigasi.

**B. Perbaikan**

- File dan fungsi yang diubah.
- Perubahan spesifik.
- Mengapa perubahan tersebut mencegah replay.
- Dampaknya terhadap schedule Interval dan active window.

**C. Pengujian**

- Hasil tiap regression test.
- Hasil pemeriksaan penggunaan memori atau performa jika relevan.
- Hasil validasi idempotensi dan restart recovery.

**D. Deployment**

- Status build firmware.
- Status flash ESP32.
- Status boot dan serial log.
- Hasil verifikasi bahwa pekerjaan lama tidak dieksekusi ulang.
- Status pengujian operasional.

**E. Hal yang belum dapat dipastikan**

- Bukti yang tidak tersedia.
- Skenario yang belum berhasil diuji.
- Risiko yang masih tersisa.

## KRITERIA PENERIMAAN

Insiden dianggap ditangani hanya apabila:

- Penyebabnya telah ditemukan dan didukung bukti, atau keterbatasan bukti historis dijelaskan secara transparan dengan mekanisme masalah yang berhasil direproduksi.
- Editing schedule Well Pump Interval dalam jumlah besar tidak merusak state schedule lain.
- Pekerjaan mixing/fertigasi yang telah selesai tidak dijalankan kembali karena reload, reinitialisasi, atau restart.
- Jadwal yang memang baru, belum selesai, dan sah untuk dieksekusi tetap berfungsi.
- Regression test kritis lulus.
- Firmware berhasil di-build dan di-flash jika perubahan firmware diperlukan.
- Hasil verifikasi setelah flash dilaporkan secara jujur.

**Ini adalah masalah keselamatan operasional. Jangan mengorbankan ketepatan eksekusi schedule demi solusi cepat. Temukan akar masalah, perbaiki sesempit mungkin, dan buktikan bahwa replay tidak lagi terjadi.**

</USER_REQUEST>
<ADDITIONAL_METADATA>
The current local time is: 2026-10-29T13:49:14+07:00.

The user's current state is as follows:
Active Document: d:\agrochatgpt\esp32\main\services\scheduler.c (LANGUAGE_C)
Cursor is on line: 6388
Other open documents:
- d:\agrochatgpt\src\lib\services.ts (LANGUAGE_TYPESCRIPT)
- d:\agrochatgpt\esp32\main\services\scheduler.c (LANGUAGE_C)
- d:\agrochatgpt\docs\ESP32_LOGGER_CONSTITUTION.md (LANGUAGE_MARKDOWN)
Running terminal commands:
- npm run dev (in d:\agrochatgpt, running for 25h49m40s)
</ADDITIONAL_METADATA>