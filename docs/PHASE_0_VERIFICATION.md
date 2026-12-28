# Verifikasi Phase 0 - Fondasi Repo dan Basis Desain

Tanggal verifikasi: 28 Desember 2026. Lingkungan: Bun 1.4.5, Linux aarch64, Chromium Playwright 1254 (headless).

Phase 0 hanya mencakup fondasi repo, basis desain Leon, dan shell. Tidak ada logika bisnis, autentikasi, atau data pengguna di phase ini.

## Ringkasan hasil

| Kriteria selesai (DEV_PLAN §Phase 0) | Status | Bukti |
| --- | --- | --- |
| `bun run dev` menampilkan shell yang cocok dengan `ringkasan.html` di 1440 px dan 390 px, terang dan gelap | Lulus | Screenshot `bun run capture` dibandingkan dengan `shots/ringkasan-default-*` mockup; lihat bagian Perbandingan visual |
| Pemeriksaan kontras token lulus | Lulus | `tests/unit/contrast.test.ts`: 10 pasangan WCAG AA × 2 tema, port dari `build.py --strict`; semua warna `tokens.css` juga dicek sama dengan `brand.json` |
| CI hijau | Siap | `.github/workflows/ci.yml` menjalankan lint, typecheck, unit test, build, `wrangler deploy --dry-run`, dan smoke Playwright; semua langkah lulus lokal dengan perintah yang sama |
| Build Worker berhasil | Lulus | `bun run build` dan `bun run deploy:check` (`wrangler deploy --dry-run`) sukses |
| Belum ada logika bisnis atau data pengguna | Lulus | Halaman `/` hanya contoh statis berisi data ilustratif; lima rute lain placeholder |

## Perintah yang dijalankan

| Perintah | Hasil |
| --- | --- |
| `bun run lint` | 0 error, 0 warning |
| `bun run typecheck` (`tsr generate && tsc --noEmit`) | 0 error |
| `bun test tests` | 21 lulus, 0 gagal, 200 assertion (6 file) |
| `bun run build` | Sukses; aset klien + Worker di `dist/` |
| `bun run test:e2e` | Build + 10 test Playwright lulus, 0 gagal, 166 assertion |
| `bun run deploy:check` | `wrangler deploy --dry-run` sukses: 101 file aset, total upload 1067.28 KiB (gzip 243.22 KiB), binding `DB`, `OAUTH_KV`, `BACKUPS`, `JOBS_QUEUE`, `APP_NAME`, `APP_ENV` terbaca |
| `bun run capture -- --base http://localhost:3000` | 4 screenshot dev tanpa error console |
| `bun run capture -- --base http://127.0.0.1:4173` | 4 screenshot preview hasil build tanpa error console, 0 `.langsw` |

Cakupan test:

- **Unit (`tests/unit/`)**: kontras token + kesamaan dengan `brand.json` + font woff2/OFL; helper tema (urutan siklus terang → gelap → sistem, resolusi preferensi OS, validasi `?theme=`, skrip pre-paint); i18n (`t(en, id)` default Indonesia, `?lang=`); peta navigasi (6 item sidebar, 5 slot tab HP dengan FAB Catat di tengah, `aria-current`); adapter D1 Bun (exec, bind/run/first/all, batch, rollback).
- **Worker (`tests/worker/`)**: `GET /api/health` (`no-store`, header keamanan, bentuk JSON), rute `/api/*` tak dikenal mengembalikan envelope error JSON 404, custom server entry meneruskan `/api/*` ke Hono, handler `queue` meng-ack semua pesan, handler `scheduled` mencatat tick terstruktur lewat `waitUntil`.
- **E2E (`e2e/shell.e2e.test.ts`)**: dijalankan terhadap preview Worker hasil build (`scripts/preview.ts` + D1 SQLite sementara):
  - `/api/health` dan `/api/unknown` dari Worker yang sama dengan SSR; 404 halaman di dalam shell.
  - SSR produksi: `<html lang="id">`, judul, CSS ter-hash, tanpa `statebar`/`demotag`/`langsw`/`fakecursor`.
  - Desktop 1440 px terang & gelap: kolom grid 248 px, sidebar sticky 248×900, `<main id="main">` lebar 1120, top bar/bottom bar HP tersembunyi, logo termuat, font Plus Jakarta Sans & JetBrains Mono termuat, ikon 18×18, tanpa overflow horizontal, 6 tautan sidebar dengan label dan `aria-current` benar, 4 KPI, judul "Ringkasan Keluarga · Desember 2026", screenshot full-page.
  - Interaksi: siklus tema terang → gelap → sistem, persist ke `localStorage` (`azbudget:theme`), ikut berubah saat skema OS berubah, `?theme=` sekali pakai lalu dihapus saat toggle; toast dari chip sinkron muncul dan hilang sendiri; modal "Perbarui ringkas" dengan `role="dialog"`, `aria-modal`, focus trap Tab/Shift+Tab, tutup lewat Escape/backdrop/tombol, fokus kembali ke pemicu, body scroll terkunci, toast konfirmasi; skip link "Lompat ke konten" memindahkan fokus ke `<main>`; navigasi SPA ke semua placeholder dan tombol back tanpa reload; halaman 404.
  - Mobile 390 px: sidebar tersembunyi, top bar tampil (≥48 px), bottom bar fixed lebar 390 tinggi ≥56 px, 5 tab berlabel Ringkasan/Budget/Catat/Tujuan/Rekening, FAB `+ Catat` di slot tengah memakai ikon sprite, `main` padding-bottom 104 px dan kiri 16 px, tanpa overflow horizontal; mengikuti mode gelap OS; navigasi tab bawah berfungsi.

## Perbandingan visual dengan mockup

Screenshot diambil dengan pengaturan yang sama seperti `shoot.py` mockup: viewport 1440×900 DSF 1 dan 390×844 DSF 2, tanpa flag `isMobile`, `?theme=light|dark`, `html.shot-full` untuk halaman penuh HP, dan scroll-through sebelum capture.

| Kasus | Ukuran aplikasi | Ukuran mockup | Selisih piksel >12 (mentah) | Setelah koreksi geser vertikal |
| --- | --- | --- | --- | --- |
| 1440 terang | 1440×1248 | 1440×1249 | 4,90% (mean abs 3,55) | - |
| 1440 gelap | 1440×1248 | 1440×1249 | 4,97% (mean abs 3,56) | - |
| 390 terang | 780×6434 | 780×6438 | 8,51% (mean abs 8,11) | 0,95% (mean abs 1,47) |
| 390 gelap | 780×6434 | 780×6438 | 8,12% (mean abs 7,89) | 0,97% (mean abs 1,42) |

Di HP, seluruh konten bergeser 2 px CSS (4 px fisik) lebih tinggi dari screenshot mockup karena metrik baris font asli; setelah digeser, 99% lebih piksel identik dan sisanya hanya outline huruf. Di desktop, selisih terkonsentrasi pada glyph teks dan garis tepi 1 px; posisi kartu, grid, jarak, dan warna sama.

Pemeriksaan geometri (Playwright, 390 px): tinggi dokumen mockup 3255 px vs aplikasi 3253 px (selisih 2 px CSS); semua elemen utama (`.topbar`, `.banner`, `.cols-4`, kartu, baris, kartu budget, `.m-bottom`) berada di posisi yang sama setelah koreksi 2 px itu.

Selisih yang diketahui dan disengaja:

1. **Font asli dimuat.** Screenshot mockup memakai Plus Jakarta Sans ExtraBold TTF lokal/fallback dan tidak memuat JetBrains Mono, sehingga bobot dan lebar hurufnya sedikit berbeda. Aplikasi membundel woff2 variable latin subset untuk kedua font (OFL), jadi teks tampil dengan bobot asli. Ini sumber utama selisih piksel dan tinggi halaman 1 px (desktop) / 2 px CSS (HP).
2. **Toggle bahasa.** Screenshot dev menampilkan toggle ID/EN seperti mockup; build produksi (preview/e2e) tidak merendernya (`langSwitches: 0`).
3. **Status toggle tema.** Saat dibuka dengan `?theme=light` atau `?theme=dark` (cara screenshot mockup diambil), toggle menampilkan "Terang"/"Gelap" seperti mockup. Tanpa query dan tanpa pilihan tersimpan, default-nya "Sistem", sama dengan logika `core.js` mockup.
4. **Chrome demo tidak ada.** `statebar`, tag "Data contoh", peta layar, dan kursor palsu tidak dikirim.

## Catatan teknis dan keputusan

- **`@cloudflare/vite-plugin` dipin di 1.72.4, bukan 2.2.3.** Versi 2.x yang terbaru (22 Des 2026) sudah tidak membaca `wrangler.jsonc` dan mewajibkan `cloudflare.config.ts` format baru (`Found wrangler.jsonc but no cloudflare.config.ts`). Rencana dan dokumentasi Cloudflare yang diverifikasi memakai `wrangler.jsonc` dengan binding D1/KV/R2/Queue/Cron, jadi Phase 0 memakai 1.72.4 (rilis 1.x terbaru, 23 Des 2026; peer `wrangler ^4.176.1`, mendukung Vite 8). Wrangler tetap di 4.177.0. Migrasi ke format `cloudflare.config.ts` bisa ditinjau ulang saat deploy staging.
- **Satu Worker, dua jalur.** `src/server.ts` mengarahkan `/api` dan `/api/*` ke Hono dan sisanya ke `@tanstack/react-start/server-entry`, lalu mengekspor `queue` dan `scheduled`. Pola ini sesuai dokumentasi custom server entry TanStack Start di Cloudflare dan API Queues.
- **Dev di Bun.** `vite dev` di Bun tidak memakai transport Miniflare (fetch Bun mengabaikan dispatcher undici), jadi `vite.config.ts` hanya memasang plugin Cloudflare saat build dan saat bukan Bun. Binding lokal untuk dev disediakan alias `#azbudget-dev-env` → `src/server/dev-env.bun.ts` (SQLite D1 di `.wrangler/`); build, preview, dan test memakai `dev-env.stub.ts`.
- **Preview.** `scripts/preview.ts` menyajikan `dist/client` dan memanggil Worker hasil build di `dist/server/index.js` dengan D1 SQLite lokal, sehingga e2e berjalan terhadap bundle produksi sebenarnya tanpa Miniflare.
- **Tipe binding.** `worker-configuration.d.ts` dihasilkan lewat `bun run cf-typegen` dari `wrangler.jsonc`.
- **ID resource Cloudflare masih placeholder** (`azbudget-local`, UUID nol). Tidak ada deploy nyata yang dilakukan; akun/domain dan izin deploy belum tersedia.
- **Tidak ada rahasia di repo.** `.dev.vars` di-ignore; `.dev.vars.example` hanya berisi nama variabel kosong.

## Yang belum tercakup / untuk phase berikutnya

- Logika bisnis, skema tabel D1, migrasi SQL, autentikasi, dan data nyata (Phase 1 ke atas).
- Halaman selain `ringkasan.html` dan modal `add-funding` (Phase 2-4).
- Perbandingan piksel dengan mockup belum dijadikan gerbang CI (CI memeriksa layout, perilaku, dan mengunggah screenshot sebagai artefak); selisih font membuat ambang piksel ketat tidak stabil antar mesin.
- Pilihan yang masih menunggu pemilik proyek (DEV_PLAN §11): kredensial Google OAuth dev untuk Phase 2, akun/domain Cloudflare untuk staging/produksi, default retensi dan undangan, cakupan pilot aset/kewajiban, keputusan self-host, serta konfirmasi Leon untuk copy state `rekening incomplete`, chip sinkron, dan teks open-source.
