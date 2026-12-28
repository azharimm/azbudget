# Verifikasi Phase 7 - Hardening, AC-30 Aksesibilitas, Dokumentasi, dan Kesiapan Pilot

Tanggal verifikasi: 28 Desember 2026. Lingkungan: Bun 1.4.5, Linux aarch64, SQLite lokal lewat adapter D1 Bun, adapter R2/Queue memori lokal, Chromium Playwright 1254, `@axe-core/playwright@4.14.1`.

Phase 7 menyelesaikan hardening teknis keamanan dan privasi, audit aksesibilitas otomatis & keyboard (`AC-30`), audit responsif `360 px` dan `prefers-reduced-motion`, pemeriksaan katalog i18n Bahasa Indonesia/EN, simulasi 2 siklus bulanan penuh + konkurensi D1 + restore R2, serta penyusunan dokumentasi operasional (`SECURITY.md`, `PRIVACY.md`, `docs/RUNBOOK_BACKUP_RETENTION.md`, `docs/PILOT_CHECKLIST.md`, dan pembaruan `README.md`). `/api/health` kini melaporkan `phase: 7`.

## Ringkasan hasil

| Kriteria & Pekerjaan (DEV_PLAN §Phase 7) | Status | Bukti |
|---|---|---|
| Hardening keamanan API & HTML: CSP ketat, header keamanan, HSTS kondisional HTTPS, CSRF `Origin` + `Sec-Fetch-Site` (`cross-site`/`same-site`), `X-Request-Id`, redaksi log, rate limit tambahan, matriks otorisasi, pemeriksaan rahasia repo/ekspor | Lulus | `src/server/security.ts` (`applySecurityHeaders`, `redactLogText`, `API_CSP`, `DOCUMENT_CSP`), `src/server/app.ts`, `src/server.ts`, `src/server/lifecycle.ts`, `src/server/auth/cookies.ts`; 7 skenario keamanan di `tests/worker/phase7-hardening.test.ts`; audit `bun audit` dicatat di `SECURITY.md` |
| Audit aksesibilitas (`AC-30`), responsif `360 px`, `prefers-reduced-motion`, dan latensi input lokal `< 300 ms` | Lulus | `@axe-core/playwright` (`wcag2a`, `wcag2aa`, `wcag21a`, `wcag21aa`) di seluruh landing + 7 rute workspace (`/`, `/budget`, `/catat`, `/riwayat`, `/tujuan`, `/rekening`, `/pengaturan`) + modal hapus ruang: 0 pelanggaran. Perbaikan temuan nyata: label `aria-label` di `budget-page.tsx` dan `settings-page.tsx`, penghapusan `opacity` redup pada `goals-page.tsx` (`goal-card-completed`) & `accounts-page.tsx` (`archived`) agar kontras WCAG AA penuh, serta perbaikan CSS overflow `.banner .acts` & grid `min-width: 0` + wrapping `.badge` di `shell.css` sehingga lebar `360 px` bebas gulir horizontal |
| Audit Bahasa Indonesia & katalog EN (tetap tersembunyi di produksi) | Lulus | 257 pasangan `t(en, id)` terverifikasi terisi kedua sisinya; `ERROR_MESSAGES_ID` mencakup seluruh 16 kode error; E2E produksi memverifikasi `<html lang="id">` dan `.langsw` tidak dirender (`count === 0`) |
| Dokumentasi & runbook operasional | Lulus | `SECURITY.md`, `PRIVACY.md`, `docs/RUNBOOK_BACKUP_RETENTION.md`, `docs/PILOT_CHECKLIST.md`, dan pembaruan `README.md` |
| Simulasi 2 siklus bulanan, tulis bersamaan ke D1 dari 2 anggota, & latihan restore R2 ke ruang kosong | Lulus | `tests/worker/phase7-hardening.test.ts` menjalankan 2 siklus penuh (`2026-01` -> review 7 langkah -> tutup -> salin ke `2026-02`), penulisan serentak `Promise.all` ke D1 tanpa error, backup ke R2, lalu restore ke ruang kosong dengan total konsumsi & kekayaan bersih identik |
| Pilot keluarga 2 siklus bulanan nyata & keputusan rilis produksi | Belum berjalan (di luar lingkup lokal) | Panduan pengukuran & daftar keputusan sudah disiapkan di `docs/PILOT_CHECKLIST.md`; menunggu eksekusi pemakaian nyata keluarga oleh pemilik proyek & persetujuan terpisah untuk deploy Cloudflare |

## Perintah yang dijalankan

| Perintah | Hasil |
|---|---|
| `bun run check` (`eslint . && tsr generate && tsc --noEmit && bun test tests`) | Lint: 0 error, 0 warning; Typecheck: 0 error; `bun test tests`: **195 pass, 0 fail**, 6.085 assertion, 21 file (termasuk 8 test baru `phase7-hardening.test.ts`), durasi 7,09 detik |
| `bun run test:e2e` (`bun run build && bun test e2e`) | Build sukses; `bun test e2e`: **32 pass, 0 fail**, 958 assertion, durasi 168,66 detik (Phase 2-6 + skenario penuh Phase 7 `AC-30` di 360 px + `axe-core` + header CSP HTML) |
| `bun run deploy:check` (`bun run build && wrangler deploy --dry-run`) | Sukses: 117 file aset, total upload 2573,59 KiB (gzip 518,45 KiB); seluruh binding `DB`, `OAUTH_KV`, `BACKUPS`, `JOBS_QUEUE`, `APP_NAME`, `APP_ENV` terbaca |
| `bun run db:migrate:local` | Tidak ada migrasi tertunda |
| `bun audit` | 1 temuan level *moderate* pada `esbuild <=0.24.2` lewat dependensi dev-only `drizzle-kit` (tidak ikut ter-bundle ke Worker produksi); 0 temuan *high/critical* |

## Cakupan test AC-30 & sisa gate menuju rilis

- **AC-30**: `e2e/shell.e2e.test.ts` menguji seluruh 7 rute aplikasi utama dan landing publik pada viewport `360 x 800`, mode `prefers-reduced-motion: reduce`, penangkapan fokus & tombol `Escape` pada modal, respons input lokal di bawah `300 ms`, dan audit otomatis `axe-core` WCAG 2.0/2.1 A/AA dengan hasil 0 pelanggaran.
- **Belum termasuk (menunggu tindakan pemilik proyek)**:
  - Menjalankan pilot nyata 2 siklus bulanan penuh bersama pasangan sesuai `docs/PILOT_CHECKLIST.md` (termasuk konfirmasi target `<= 60 detik` per pos di HP nyata).
  - Mengisi ID resource Cloudflare produksi di `wrangler.jsonc`, menyetel `GOOGLE_CLIENT_ID`/`GOOGLE_CLIENT_SECRET` produksi lewat `wrangler secret put`, mengunci keputusan retensi/domain/self-host final, lalu melakukan deploy produksi setelah disetujui terpisah.
