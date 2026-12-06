# Auto-Forwarder Info Lomba IG ke WhatsApp

Bot Node.js ringan untuk memantau postingan terbaru dari daftar akun Instagram target dan meneruskan poster, caption, serta tautan postingan secara otomatis ke grup WhatsApp whitelist menggunakan `@whiskeysockets/baileys`.

## Fitur Utama

- **Pemantauan Terjadwal (`node-cron`)**: Polling berkala (default setiap 45 menit) dengan jitter acak, jeda antar akun (5–15 detik), lock anti-overlap, dan jam senyap opsional (`QUIET_HOURS_START`–`QUIET_HOURS_END`).
- **Whitelist Grup Ketat (FR-11)**: Bot hanya mengirim pesan ke grup WhatsApp (`@g.us`) yang terdaftar pada `TARGET_GROUP_JIDS` dan telah diverifikasi keanggotaannya saat startup. Tidak mengirim ke chat pribadi dan tidak membalas pesan masuk.
- **Anti-Duplikat & Baseline First-Run**: Siklus pertama hanya mencatat ID postingan yang sudah ada di `data/history.json` tanpa mengirim pesan. Penulisan dilakukan secara atomic dengan salinan cadangan `.bak` dan batas 500 ID terakhir per akun.
- **Penanganan Postingan Pin & Usia Maksimal**: Postingan diurutkan berdasarkan `takenAt` dan postingan yang lebih tua dari `MAX_POST_AGE_HOURS` (default 48 jam) diabaikan agar poster lama yang di-pin tidak ikut terkirim.
- **Antrean Pengiriman**: Maksimal 10 pesan per siklus dengan jeda 3–8 detik antar pesan; sisanya dilanjutkan pada siklus berikutnya.
- **Filter Kata Kunci Opsional**: Dapat diaktifkan melalui `data/targets.json` (`enableKeywordFilter`).
- **Fallback Media & Notifikasi Admin**: Jika gambar gagal diunduh, bot mengirim teks caption + link. Notifikasi admin dikirim (jika `ENABLE_ADMIN_NOTIF=true`) saat sesi IG bermasalah atau terjadi 3 siklus gagal berturut-turut.
- **Health Endpoint**: `GET /health` untuk memantau status koneksi WA, waktu sukses terakhir, jumlah terkirim, dan penggunaan memori.

## Struktur Proyek

```text
info/
├── auth_info_baileys/      # Sesi WhatsApp (di-ignore git)
├── data/
│   ├── targets.json        # Daftar akun IG target, keyword, dan flag filter
│   └── history.json        # Riwayat ID terkirim per akun + .bak (di-ignore git)
├── scripts/
│   ├── listGroups.js       # Skrip bantu untuk melihat daftar grup & JID WA
│   └── testUnit.js         # Unit test formatter, store, whitelist, dan filter umur
├── src/
│   ├── config.js           # Konfigurasi dari .env
│   ├── formatter.js        # Pembersihan & pemotongan caption (maks 900 karakter)
│   ├── igService.js        # Adapter pengambil postingan & gambar Instagram
│   ├── index.js            # Entry point, cron scheduler, antrean, dan /health
│   ├── logger.js           # Logger pino dengan redaksi kredensial
│   ├── store.js            # Baca/tulis JSON atomic + recovery .bak
│   └── waService.js        # Koneksi Baileys, validasi grup, dan sendToGroup guard
├── .env.example            # Template environment variables
├── ecosystem.config.js     # Konfigurasi PM2 (max_memory_restart: 200M)
└── package.json
```

## Prasyarat

- **Node.js** v20+ (direkomendasikan v22+)
- Akun Instagram cadangan (untuk mengambil `sessionid`)
- Nomor WhatsApp khusus bot yang sudah tergabung di grup tujuan

## Instalasi & Konfigurasi

1. **Install dependensi**
   ```bash
   npm install
   ```

2. **Buat file `.env`**
   ```bash
   cp .env.example .env
   ```
   Isi variabel penting di `.env`:
   - `IG_SESSION_ID`: nilai cookie `sessionid` dari akun cadangan Instagram.
   - `ADMIN_NUMBER`: nomor WA admin format `628xxxxxxxxxx` (opsional, untuk alert FR-09).
   - `WA_PAIRING_NUMBER`: kosongkan untuk login via QR code, atau isi nomor bot (`628xxxxxxxxxx`) untuk login via Pairing Code.

3. **Atur akun target IG di `data/targets.json`**
   ```json
   {
     "accounts": ["infolomba", "eventmahasiswa", "informasilomba", "lomba.nasional"],
     "keywords": ["lomba", "kompetisi", "pendaftaran", "hadiah", "daftar"],
     "enableKeywordFilter": false
   }
   ```
   File ini dibaca ulang setiap siklus cron sehingga perubahan akun/keyword berlaku tanpa restart.

4. **Login WhatsApp & ambil JID grup tujuan**
   ```bash
   node scripts/listGroups.js
   ```
   Scan QR code yang muncul di terminal, lalu salin JID grup (`...@g.us`) ke `TARGET_GROUP_JIDS` di `.env` (pisahkan dengan koma jika lebih dari satu grup).

## Menjalankan Bot

- **Mode normal:**
  ```bash
  npm start
  ```

- **Mode produksi dengan PM2:**
  ```bash
  pm2 start ecosystem.config.js
  ```

- **Menjalankan unit test:**
  ```bash
  npm test
  ```

- **Cek health endpoint:**
  ```bash
  curl http://localhost:3000/health
  ```
