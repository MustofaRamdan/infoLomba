# PRD v2: Auto-Forwarder Info Lomba IG ke WhatsApp

Versi: 2.0 (revisi efektif) | Pemilik: Mustofa

## 1. Tujuan

Bot Node.js ringan yang memantau postingan terbaru dari daftar akun Instagram target, lalu meneruskan poster, caption, dan link ke kontak atau grup WhatsApp secara otomatis, tanpa duplikat dan tanpa membanjiri grup.

**Metrik sukses**

- Postingan baru terkirim ke WA maksimal 60 menit setelah diunggah.
- Nol pengiriman duplikat.
- Bot berjalan 7 hari berturut-turut tanpa intervensi manual (tanpa scan QR ulang).
- RAM stabil di bawah 200MB.

## 2. Keputusan Arsitektur

| Aspek | Keputusan | Alasan |
| --- | --- | --- |
| Hosting | VPS dengan disk persisten (Oracle Cloud Always Free, atau VPS kecil lain) + PM2 | Baileys butuh WebSocket permanen. PaaS gratis seperti Render punya filesystem ephemeral dan sering spin-down, sehingga sesi WA hilang dan history ter-reset. |
| WhatsApp | `@whiskeysockets/baileys` | Tanpa browser, hemat RAM. |
| Sumber data IG | Adapter berlapis (lihat bagian 4) | Sumber IG paling rapuh, jadi harus bisa diganti tanpa mengubah sisa kode. |
| Scheduler | `node-cron` dengan lock anti-overlap | Cegah dua run berjalan bersamaan. |
| Storage | File JSON lokal dengan atomic write | Cukup karena disk persisten. Tidak perlu database. |
| Konfigurasi | Satu sumber: `data/targets.json` untuk daftar akun dan filter, `.env` untuk rahasia | Hilangkan inkonsistensi antara `config.json`, `.env`, dan `targets.json`. |

Catatan: bila terpaksa memakai hosting ephemeral, sesi Baileys dan history wajib dipindah ke penyimpanan eksternal (misalnya MongoDB Atlas free). Itu di luar skop utama dokumen ini.

## 3. Fitur dan Prioritas

| ID | Fitur | Deskripsi | Prioritas |
| --- | --- | --- | --- |
| FR-01 | Daftar akun target | Username IG dibaca dari `data/targets.json`. File dibaca ulang tiap siklus cron sehingga akun bisa ditambah tanpa restart. | P0 |
| FR-02 | Autentikasi | WA via Pairing Code atau QR di terminal, sesi di `auth_info_baileys/`. IG memakai akun cadangan dan `sessionid` dari `.env`. | P0 |
| FR-03 | Polling terjadwal | Cek tiap 45 menit (konfigurasi) dengan jeda acak 5–15 detik antar akun dan jitter ±5 menit pada jadwal. Jam senyap opsional (misalnya 00.00–05.00 tanpa polling). | P0 |
| FR-04 | Baseline first-run | Saat `history.json` belum ada atau akun baru ditambahkan, bot hanya mencatat ID postingan yang ada tanpa mengirim apa pun. | P0 |
| FR-05 | Deduplikasi | Simpan `post_id` per akun di `history.json`, maksimal 500 ID terakhir. ID ditulis hanya setelah pengiriman sukses. | P0 |
| FR-06 | Kirim media dan teks | Kirim gambar utama (slide pertama bila carousel) dengan caption terformat dan link postingan, hanya ke grup whitelist (FR-11). Gambar diunduh ke buffer lalu dikirim segera (URL CDN Instagram kedaluwarsa). Video/Reels: kirim thumbnail plus link. | P0 |
| FR-07 | Filter kata kunci | Case-insensitive, daftar di `targets.json`, default nonaktif. | P1 |
| FR-08 | Antrean pengiriman | Bila ada banyak postingan baru sekaligus, kirim berurutan dengan jeda 3–8 detik. Batas maksimal 10 pesan per siklus, sisanya ke siklus berikutnya. | P1 |
| FR-09 | Notifikasi admin | Kirim pesan ke nomor admin bila: sesi IG expired atau kena challenge, WA logged out, atau 3 siklus berturut-turut gagal total. | P1 |
| FR-10 | Health endpoint | `GET /health` berisi waktu sukses terakhir dan jumlah terkirim. Opsional, untuk monitoring. | P2 |

### Tujuan pengiriman: grup tertentu saja (FR-11)

Bot hanya mengirim ke grup WhatsApp yang JID-nya tercantum di whitelist `TARGET_GROUP_JIDS` pada `.env` (dipisah koma, berakhiran `@g.us`). Satu grup atau beberapa grup.

- **Guard di `waService.js`:** satu-satunya fungsi kirim adalah `sendToGroup(jid, content)`. Fungsi ini menolak JID yang tidak ada di whitelist atau tidak berakhiran `@g.us`, lalu mencatat penolakan di log.
- **Tidak ada chat pribadi:** bot tidak mengirim ke kontak personal dan tidak membalas pesan masuk dari siapa pun.
- **Validasi saat start:** setiap JID whitelist dicocokkan dengan hasil `sock.groupFetchAllParticipating()`. Bila bot belum menjadi anggota grup itu, bot mencatat error dan tidak mengirim ke grup tersebut.
- **Pengecualian tunggal:** notifikasi admin (FR-09) ke nomor admin. Matikan dengan `ENABLE_ADMIN_NOTIF=false` bila ingin benar-benar hanya ke grup.
- **Cara dapat JID:** jalankan `node scripts/listGroups.js`, lalu salin JID grup yang dituju ke `TARGET_GROUP_JIDS`.

Contoh `.env`:

```text
TARGET_GROUP_JIDS=120363012345678901@g.us,120363098765432109@g.us
ENABLE_ADMIN_NOTIF=true
ADMIN_NUMBER=628xxxxxxxxxx
```

## 4. Sumber Data Instagram (Adapter Berlapis)

Semua sumber diakses lewat satu antarmuka: `fetchLatestPosts(username, limit) -> [{ id, shortcode, caption, imageUrl, mediaType, takenAt }]`.

| Prioritas | Opsi | Kelebihan | Kekurangan |
| --- | --- | --- | --- |
| 1 | `instagram-private-api` atau request langsung dengan `sessionid` akun tumbal | Gratis, data lengkap | Sering kena checkpoint, melanggar ToS, akun bisa dibanned |
| 2 | Instagram Graph API (Business Discovery) | Resmi dan stabil | Hanya untuk akun target bertipe Business/Creator, butuh akun bisnis sendiri |
| 3 | Layanan pihak ketiga (misalnya Apify) | Paling stabil | Berbayar |

Aturan: mulai dari opsi 1 untuk MVP. Bila gagal 3 siklus berturut-turut, kirim notifikasi admin (FR-09). Karena memakai adapter, pindah sumber hanya mengganti satu file (`igService.js`).

## 5. Alur Sistem

1. **Start:** muat `.env`, `targets.json`, `history.json`; sambungkan Baileys.
2. **Cron:** jika flag `isRunning` aktif, lewati siklus. Jika tidak, set flag.
3. **Per akun** (jeda acak 5–15 detik antar akun): ambil 1–3 postingan teratas.
4. **Baseline:** bila akun belum punya riwayat, catat ID saja lalu lanjut ke akun berikutnya.
5. **Validasi:** lewati bila ID sudah ada di history; lewati bila filter aktif dan caption tidak cocok.
6. **Kirim:** unduh gambar ke buffer, format pesan, `sock.sendMessage(jid, { image: buffer, caption })`.
7. **Catat:** tambahkan ID ke history (atomic write), pangkas ke 500 ID terakhir.
8. **Selesai:** reset flag `isRunning`, perbarui status untuk `/health`.

## 6. Penanganan Error

| Kondisi | Perilaku |
| --- | --- |
| Baileys terputus | Reconnect otomatis dengan backoff. Bila alasan `loggedOut`, hentikan kirim dan notifikasi admin. |
| Sesi IG expired atau challenge | Hentikan polling akun tersebut, notifikasi admin, lanjut akun lain. |
| Gagal unduh gambar | Kirim teks caption plus link sebagai fallback. |
| Gagal kirim WA | Jangan catat ID. Postingan dicoba lagi di siklus berikutnya (maksimal 3 percobaan, lalu catat sebagai gagal). |
| `history.json` korup | Pulihkan dari `history.json.bak` yang dibuat tiap penulisan. |
| Proses crash | PM2 restart otomatis. |

## 7. Format Pesan

```text
📢 *INFO LOMBA TERBARU*
Sumber: @username

[caption, dipotong maksimal 900 karakter lalu "..."]

🔗 https://www.instagram.com/p/SHORTCODE/
```

Aturan caption: rapikan baris kosong berlebihan, potong di batas kata, hapus deretan hashtag panjang di akhir.

## 8. Struktur Proyek

```text
ig-to-wa-bot/
├── auth_info_baileys/      # sesi WA (jangan di-commit)
├── data/
│   ├── targets.json        # akun, keyword, flag filter
│   └── history.json        # ID terkirim per akun (+ .bak)
├── scripts/
│   └── listGroups.js       # cetak daftar grup dan JID
├── src/
│   ├── config.js           # jadwal, JID tujuan, batas
│   ├── igService.js        # adapter sumber IG
│   ├── waService.js        # koneksi dan kirim Baileys
│   ├── store.js            # baca/tulis JSON atomic
│   ├── formatter.js        # format dan potong caption
│   └── index.js            # entry point + cron
├── ecosystem.config.js     # konfigurasi PM2
├── .env                    # kredensial IG, TARGET_GROUP_JIDS, nomor admin
└── package.json
```

**Contoh `data/targets.json`**

```json
{
  "accounts": ["infolomba", "eventmahasiswa", "informasilomba", "lomba.nasional"],
  "keywords": ["lomba", "kompetisi", "pendaftaran", "hadiah", "daftar"],
  "enableKeywordFilter": false
}
```

**Cara mendapat JID grup:** jalankan `node scripts/listGroups.js`, skrip memanggil `sock.groupFetchAllParticipating()` dan mencetak nama grup beserta JID (berakhiran `@g.us`).

## 9. Non-Fungsional dan Mitigasi Risiko

- **RAM:** target realistis 100–150MB, batas keras 200MB (PM2 `max_memory_restart: 200M`).
- **Instagram:** jangan pakai akun utama; interval minimal 30 menit; jumlah akun target disarankan maksimal 10–15; ambil hanya 1–3 postingan per akun.
- **WhatsApp:** gunakan nomor khusus bot; pastikan bot sudah masuk grup tujuan; jaga volume pesan rendah dan beri jeda antar pesan.
- **Keamanan:** `.env` dan `auth_info_baileys/` masuk `.gitignore`; jangan tampilkan `sessionid` di log.
- **Penulisan file:** selalu tulis ke file temp lalu `rename` (atomic), simpan salinan `.bak`.
- **Logging:** gunakan `pino` level info, rotasi log lewat PM2.

## 10. Rencana Implementasi

| Tahap | Isi | Kriteria selesai |
| --- | --- | --- |
| 1 | Setup proyek, Baileys connect, kirim pesan tes ke grup | Pesan tes masuk, sesi bertahan setelah restart |
| 2 | `igService` dengan satu akun target, tampilkan hasil di log | Postingan terbaru terbaca dengan benar |
| 3 | Gabungkan: baseline, dedup, kirim, atomic history | Postingan baru terkirim sekali, tidak ada blast awal |
| 4 | Cron, jeda acak, lock anti-overlap, antrean | Berjalan stabil 24 jam |
| 5 | Error handling, notifikasi admin, PM2, health | Uji paksa: putus jaringan, logout, sesi IG mati |
| 6 | Filter kata kunci dan polishing format | Siap dipakai harian |

## 11. Di Luar Skop

Dashboard web, multi-user, pengiriman video penuh, penerjemahan, analitik. Bisa dipertimbangkan setelah versi stabil.
