# Skin 512 Matchmaking — Render Free Test

Paket ini disiapkan untuk uji coba gratis di Render. Tidak perlu membeli domain; Render memberi alamat `*.onrender.com` dan TLS untuk HTTPS/WSS.

## Isi repo GitHub

Upload SEMUA file di folder ini ke root repository GitHub baru. Jangan upload folder pembungkus `Skin512-Render-Free-Test` sebagai subfolder.

## Deploy

1. Buat repository GitHub baru, misalnya `skin512-matchmaking`.
2. Upload seluruh isi folder ini ke root repository.
3. Masuk Render Dashboard: https://dashboard.render.com/
4. Klik **New +** → **Blueprint**.
5. Hubungkan GitHub dan pilih repository `skin512-matchmaking`.
6. Render membaca `render.yaml`. Pastikan service menggunakan plan **Free**, lalu deploy.
7. Setelah deploy selesai, buka alamat service `https://NAMA.onrender.com/health`.
8. Respons yang diharapkan berisi `ok: true`, `serviceVersion: "1.1.0"`, dan `presence: true`.
9. Alamat WebSocket untuk diisikan di mod adalah `wss://NAMA.onrender.com/ws`.

`render.yaml` menetapkan `HOST=0.0.0.0`. Render mengisi `PORT` secara otomatis. Jangan hardcode port `8787` di Render.

## Catatan free tier

- Service gratis dapat sleep setelah 15 menit tanpa trafik masuk. Pesan WebSocket masuk dari koneksi yang masih hidup ikut menjaga service tetap aktif.
- Ketika service sleep, koneksi terputus. Koneksi baru membangunkan service; cold start sekitar satu menit.
- Gunakan hanya untuk uji coba. Bukan layanan produksi.
- Untuk pengujian dua pemain, pastikan kedua klien memakai URL WSS yang persis sama.

## Troubleshooting singkat

- `health` tidak merespons: cek deploy log dan pastikan build command `npm install`, start command `npm start`.
- Mod gagal WebSocket: pastikan alamat berawalan `wss://`, path `/ws`, dan deploy sudah berstatus Live.
- Jangan memakai `ws://` untuk host publik.
