# ESP32 Well Pump Logger Constitution & Operational Specification

## 1. Tujuan & Batas Tanggung Jawab (Separation of Concerns)

Sistem pencatatan riwayat Well Pump (`well_pump_logger`) dirancang dengan prinsip **Observer Pattern**:
- Logger bertindak strictly sebagai pengamat independen (*passive observer*), **bukan pengendali pompa**.
- Logger tidak mengendalikan relay atau GPIO, tidak mengubah keputusan ON/OFF, tidak mengubah jadwal, dan tidak mengubah batas waktu keselamatan firmware.
- Kegagalan pencatatan atau kegagalan media penyimpanan (Flash/MicroSD) **TIDAK BOLEH** mengganggu kontrol Well Pump, tidak boleh memblokir de-energize relay, dan tidak boleh menyebabkan ESP32 mengalami panic/restart.

---

## 2. Format Log Kanonikal

Setiap siklus operasi Well Pump yang berhasil diselesaikan dicatat dalam satu baris teks dengan format eksak:

```text
{DD-MM-YYYY HH:MM:SS} | Well Pump nyala selama {HH} jam {MM} menit {SS} detik | sumber: {SUMBER} | sukses
```

Contoh:
```text
28-10-2026 21:15:30 | Well Pump nyala selama 00 jam 12 menit 35 detik | sumber: schedule | sukses
```

### Atribut Entri
1. **Timestamp**: Waktu selesai siklus dalam waktu lokal (WIB / `Asia/Jakarta`). Format: `DD-MM-YYYY HH:MM:SS`.
2. **Durasi**: Dihitung dari waktu mulai pompa fisik menyala hingga penghentian fisik berhasil, menggunakan timer monotonik (`esp_timer_get_time()`). Perubahan RTC tidak menyebabkan durasi menjadi negatif atau tidak valid. Format: `{HH} jam {MM} menit {SS} detik`.
3. **Sumber Aktivasi**: Nilai sumber awal yang memulai siklus:
   - `schedule`
   - `manual web ui`
   - `manual tombol fisik`
4. **Status**: `sukses`. Hanya dicatat apabila penghentian relay berhasil diverifikasi (`err == ESP_OK`).

---

## 3. Preservasi Sumber Aktivasi Awal (*Initial Source Invariance*)

Untuk memastikan audit operasi akurat, sumber aktivasi awal yang memulai siklus **TIDAK BOLEH** ditimpa ketika pompa dihentikan oleh jalur lain:

| Jalur Awal Menyalakan | Jalur Yang Menghentikan | Sumber Yang Dicatat Pada Log | Catatan |
|---|---|---|---|
| Scheduler (`schedule`) | Web UI Manual OFF | `schedule` | Sumber awal tetap `schedule`, bukan `manual web ui`. |
| Scheduler (`schedule`) | Tombol Fisik Panel Box | `schedule` | Sumber awal tetap `schedule`. |
| Scheduler (`schedule`) | Window Jadwal Selesai / Cap 30m | `schedule` | Berakhir secara normal sesuai jadwal. |
| Web UI (`manual web ui`) | Web UI Manual OFF | `manual web ui` | Siklus manual murni via web. |
| Web UI (`manual web ui`) | Tombol Fisik Panel Box | `manual web ui` | Sumber awal tetap `manual web ui`. |
| Web UI (`manual web ui`) | Timeout 15m/30m Max Runtime | `manual web ui` | Dimatikan otomatis oleh batas waktu keselamatan. |
| Tombol Fisik (`manual tombol fisik`) | Tombol Fisik Panel Box | `manual tombol fisik` | Siklus manual murni via panel box. |
| Tombol Fisik (`manual tombol fisik`) | Web UI Manual OFF | `manual tombol fisik` | Sumber awal tetap `manual tombol fisik`. |
| Jalur Apapun | Emergency Stop / Interlock | Sumber Awal Terkait | Durasi terekam hingga saat pemutusan relay berhasil. |

### Idempotensi & Perlindungan Duplikasi
- Perintah ON ketika pompa sudah running **tidak membuat siklus baru**.
- Perintah OFF ketika pompa sudah mati **tidak membuat entri log baru**.
- Tepat satu siklus menghasilkan tepat satu entri log.
- Restart/reboot ESP32 saat pompa berjalan **tidak mengarang durasi atau status sukses palsu**.

---

## 4. Arsitektur Penyimpanan Log (Storage Architecture)

1. **Jalur Utama (MicroSD Mounted):**
   - File: `/sdcard/well_pump.log`
   - Batas rotasi: 256 KB (~3.000 entri).
   - Dilindungi mutex SPI bus: `microsd_hal_lock()` dan `microsd_hal_unlock()`.
2. **Jalur Fallback (SPIFFS Flash):**
   - File: `/spiffs/well_pump.log`
   - Batas rotasi: 64 KB (~750 entri).
3. **Perlindungan Memori Internal:**
   - Pemeriksaan heap internal: jika `heap_caps_get_free_size(MALLOC_CAP_INTERNAL) < 8192`, penulisan dilewati dengan aman untuk mencegah crash VFS.
4. **Pencegahan Disk I/O Berulang:**
   - Log hanya ditulis saat siklus operasional benar-benar ditutup (OFF). Pembacaan file log dilakukan on-demand saat dipanggil oleh Web UI.

---

## 5. REST API: `GET /api/v1/well-pump/logs`

Endpoint membaca riwayat Well Pump secara terpaginasi:

- **Path:** `GET /api/v1/well-pump/logs`
- **Query Parameters:**
  - `cursor` (integer, default: `0`): offset indeks baris dalam urutan kronologis terbalik (0 = entri terbaru).
  - `limit` (integer, default: `30`, max: `30`): jumlah entri maksimum yang diambil dalam satu permintaan.
- **Urutan:** Entri terbaru disajikan terlebih dahulu (*latest first*).
- **Pagination Header / Cursor:**
  - `hasMore`: `true` jika masih terdapat log yang lebih lama.
  - `nextCursor`: nilai offset untuk batch berikutnya.
  - `total`: total jumlah baris log yang tersedia di penyimpanan.

---

## 6. Protokol Web UI: Lazy Loading Maksimal 30 Log

1. **Pemuatan Awal:**
   - Saat bagian Riwayat dibuka pada `WellPumpControlCard`, browser memanggil `GET /api/v1/well-pump/logs?cursor=0&limit=30`.
   - Mengambil maksimal 30 entri terbaru tanpa memuat seluruh file log.
2. **Tombol Lazy Load ("Muat 30 log lebih lama"):**
   - Ditampilkan hanya jika `hasMore === true`.
   - Menampilkan link teks: `[↓ Muat 30 log lebih lama]`.
   - Saat diklik, meminta batch berikutnya dengan `cursor = nextCursor` & `limit = 30`.
   - Entri baru ditambahkan (*appended*) ke daftar yang sudah ada dengan deduplikasi otomatis.
   - Disembunyikan secara otomatis saat semua entri telah selesai dimuat (`hasMore === false`).
3. **Pencegahan Race Condition:**
   - State `loadingMore` mencegah klik ganda selama request sedang berlangsung.
4. **Error Recovery:**
   - Menampilkan pesan ramah pengguna jika terjadi gangguan jaringan/penyimpanan, disertai tombol **Coba Lagi** (*Retry*).
