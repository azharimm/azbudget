# AzBudget

Aplikasi budget keluarga untuk pasangan dengan kebiasaan mencatat berbeda: satu orang mencatat detail tiap transaksi, satu lagi melaporkan total kumulatif dan sisa dana kantong. Ringkasan keluarga jujur soal data yang belum lengkap.

Repo ini dibangun bertahap mengikuti `docs/DEV_PLAN_AzBudget.md` (8 phase, Phase 0 sampai Phase 7).

## Status

**Phase 0 sampai Phase 7 (hardening teknis & kesiapan dokumentasi) selesai; pilot 2 siklus nyata dan deploy produksi Cloudflare menunggu eksekusi/persetujuan pemilik proyek.** Login Google, ruang keluarga dua anggota, undangan, onboarding, Budget bulanan, pendanaan, pencatatan detail/ringkas, Riwayat, review 7 langkah, tutup/buka ulang bulan, jejak audit per entitas, rekening, tujuan, aset/kewajiban manual, Ringkasan nyata, Pengaturan & Data, PWA/offline dengan antrean lokal + resolusi konflik, ekspor/impor cadangan JSON/CSV, hapus ruang, pencadangan R2 terjadwal, serta audit keamanan/aksesibilitas/CSP sudah berjalan.

- Landing publik, halaman onboarding 4 langkah, halaman undangan, Ringkasan keluarga, dan Pengaturan memakai basis desain Leon di 1440 px dan 390 px, tema terang dan gelap.
- Login Google OIDC (state, nonce, PKCE S256, verifikasi ID token via JWKS) dengan sesi cookie `HttpOnly` yang disimpan sebagai hash di tabel D1 `sessions`.
- Ruang keluarga maksimal dua anggota aktif; undangan sekali pakai berlaku 48 jam, bisa dibatasi email, dan dapat dicabut owner. Anggota yang dicabut kehilangan akses pada permintaan berikutnya.
- Onboarding membuat ruang keluarga, rekening bersaldo awal, pos budget bulan berjalan, tujuan beserta alokasi awal, dan undangan opsional dalam satu batch D1, tanpa data contoh.
- API `/api/health` berjalan di Hono dalam satu Cloudflare Worker bersama TanStack Start; `/api/health` melaporkan `phase: 7`.
- Phase 1 menyediakan kontrak Zod, format Rupiah, mesin aturan murni di `src/domain`, migrasi D1 `migrations/0001_init.sql`, query ber-scope `household_id`, dan service transaksi atomik (transfer, transaksi detail, laporan ringkas/kantong, alokasi tujuan, aset, kewajiban, impor cadangan).
- Binding D1, KV, R2, Queue, dan Cron sudah terkonfigurasi di `wrangler.jsonc` (masih placeholder lokal).
- Phase 3 menghadirkan periode budget bulanan dan salin bulan sebelumnya, pos budget dengan revisi dan peringatan, pendanaan dari transfer/pemasukan baru/dana eksternal tanpa mengubah budget, transaksi detail dan transfer, laporan ringkas total kumulatif serta sisa kantong dengan pratinjau dan blokir negatif, Riwayat dengan filter, review bulanan, tutup/buka ulang bulan, dan Ringkasan yang jujur soal data belum lengkap.
- Phase 4 menghadirkan rekening lengkap dengan tambah/ubah, cek saldo dan pratinjau selisih, koreksi, pengeluaran hilang, serta blokir arsip bila masih mendukung tujuan atau bersaldo; tujuan bersama dengan target opsional, rencana setoran, alokasi/lepas/pakai dana, peringatan kekurangan dukungan saldo, dan progres hanya dari alokasi aktif; aset nonkas dan kewajiban manual bertanggal dengan riwayat nilai, beli dari kas, pinjam, snapshot kewajiban, dan pembayaran pokok plus biaya terpisah; Ringkasan keluarga dengan banner kelengkapan sebelum total, KPI rencana awal/budget berjalan/realisasi/selisih, pemisahan konsumsi dan setoran tujuan, daftar perlu perhatian, kartu progres tujuan, serta kekayaan bersih tercatat bertanggal sumber.
- Phase 5 melengkapi review bulanan 7 langkah sesuai FR-09 (cek pos, tandai rekening belum dicek, cek setoran tujuan, lihat selisih, pilih perlakuan sisa dana, catatan dan konfirmasi baca mandiri kedua anggota tanpa saling memblokir, serta tutup periode), penutupan dengan data belum lengkap dan penolakan semua mutasi periode tertutup di server maupun UI, penyalinan rencana bulan berikutnya dari banner penutupan tanpa menggandakan saldo atau transfer, pembukaan ulang online dengan alasan, serta tampilan jejak audit per entitas (`GET /api/audit`, tab Audit di `/riwayat`, dan modal jejak perubahan di Budget, Riwayat, Rekening, dan Tujuan) tanpa skor anggota.
- Phase 6 menambahkan PWA (`public/manifest.webmanifest`, `public/sw.js` shell-only yang tidak pernah men-cache `/api/*`, `/auth/*`, atau `/invite/*`), penyimpanan IndexedDB terpartisi per user dan ruang (`azbudget:u:<userId>:h:<householdId>`), `BroadcastChannel` antar-tab untuk sinkron dan logout, antrean outbox offline khusus transaksi detail dan laporan ringkas (sedangkan transfer, penyesuaian, tutup/buka ulang bulan, dan manajemen ruang/tujuan dikunci saat offline), angka `*Sementara` dengan banner offline, modal keluar saat ada antrean tertunda dan pembersihan total saat ganti akun, resolusi konflik sampingan tanpa menimpa diam-diam, ekspor JSON berversi tanpa rahasia/email/hash sesi serta ekspor CSV (berlabel bukan cadangan penuh), pembuatan ruang kosong dan impor atomik berbasis pratinjau + token KV sekali pakai + pemetaan anggota, penghapusan ruang dengan konfirmasi teks eksplisit, serta job Cron dan Queue harian ke R2 (`backups/<householdId>/<YYYY-MM-DD>.json`, rotasi 30 hari, cleanup retensi, dan restore ke ruang kosong).
- Phase 7 menambahkan hardening keamanan menyeluruh (CSP self-only pada dokumen HTML dan `default-src 'none'` pada API, header `X-Content-Type-Options`, `X-Frame-Options: DENY`, `Referrer-Policy`, `Permissions-Policy`, HSTS di HTTPS, korelasi `X-Request-Id`, redaksi log error lewat `redactLogText`, rate limit tambahan untuk buat/hapus ruang dan sync push, serta matriks test otorisasi/CSRF/IDOR), audit aksesibilitas & responsif 360 px (`axe-core` WCAG 2A/2AA 0 pelanggaran di semua rute, dukungan `prefers-reduced-motion`, modal focus trap + Escape, dan perbaikan wrapping layout 360 px), audit Bahasa Indonesia/EN, serta dokumentasi `SECURITY.md`, `PRIVACY.md`, `docs/RUNBOOK_BACKUP_RETENTION.md`, dan `docs/PILOT_CHECKLIST.md`.

Rincian hasil ada di `docs/PHASE_0_VERIFICATION.md` sampai `docs/PHASE_7_VERIFICATION.md`, serta dokumen operasional di `SECURITY.md`, `PRIVACY.md`, `docs/RUNBOOK_BACKUP_RETENTION.md`, dan `docs/PILOT_CHECKLIST.md`.

## Stack

| Lapisan | Pilihan | Versi |
| --- | --- | --- |
| Runtime & package manager | Bun | 1.4.5 |
| Framework | TanStack Start + TanStack Router + React | 1.170.3 / 1.172.1 / 19.3.1 |
| Bahasa | TypeScript strict | 6.0.3 |
| API | Hono di `/api/*` | 5.0.6 |
| Database | Cloudflare D1 + Drizzle ORM | Drizzle 0.45.4 |
| Deploy | Cloudflare Workers + Wrangler + `@cloudflare/vite-plugin` | 4.177.0 / 1.72.4 |
| Build | Vite | 8.4.6 |
| Test | `bun test` + Playwright + fast-check | 1.66.1 / 5.0.1 |
| Validasi | Zod | 4.6.7 |

Versi dipin di `package.json` dan `bun.lock`. Alasan `@cloudflare/vite-plugin` dipin di 1.72.4 (bukan 2.x) dicatat di `docs/PHASE_0_VERIFICATION.md`.

## Mulai cepat

Prasyarat: Bun 1.4.5 (lihat `packageManager`).

```bash
bun install
cp .dev.vars.example .dev.vars   # isi GOOGLE_CLIENT_ID dan GOOGLE_CLIENT_SECRET untuk login Google asli
bun run dev                      # http://localhost:3000
bun run preview:build            # preview lokal dengan provider Google palsu, tanpa rahasia
```

`bun run dev` menjalankan Vite + TanStack Start di bawah Bun dengan binding D1 lokal (SQLite di `.wrangler/azbudget-dev.sqlite`) dan membaca kredensial Google dari `.dev.vars`. Toggle bahasa ID/EN hanya muncul di mode dev; build produksi selalu Bahasa Indonesia.

### Login Google dan callback

Callback Google ada di `/auth/google/callback`. Daftarkan pasangan origin dan redirect URI berikut di Google Cloud Console (Web client):

| Origin | Redirect URI |
| --- | --- |
| `http://localhost:3000` | `http://localhost:3000/auth/google/callback` |
| `https://azbudget.azhari-marzan.workers.dev` | `https://azbudget.azhari-marzan.workers.dev/auth/google/callback` |
| `https://azbudget.azharimm.com` | `https://azbudget.azharimm.com/auth/google/callback` |

Rahasia tidak pernah ditulis di repo. Untuk lokal, `.dev.vars` (gitignored) berisi `GOOGLE_CLIENT_ID` dan `GOOGLE_CLIENT_SECRET`; untuk produksi pakai `wrangler secret put`. Variabel opsional `AUTH_RATE_LIMIT_MAX`, `INVITE_PREVIEW_RATE_LIMIT_MAX`, `INVITE_ACCEPT_RATE_LIMIT_MAX` mengatur batas laju per 10 menit (default 40/60/30).

`bun run preview` (`scripts/preview.ts`) tidak pernah memanggil Google asli. Preview memasang provider OIDC palsu di `/__fake-google/*` dan mengarahkan override endpoint ke sana, jadi alur OIDC, PKCE, JWKS, sesi D1, dan cookie tetap berjalan penuh secara lokal. Akun palsu yang tersedia: `owner@example.test` (Rina Pratama), `partner@example.test` (Dimas Pratama), `outsider@example.test` (Sari Lestari), `fourth@example.test` sampai `eighth@example.test`. Override endpoint (`GOOGLE_AUTH_ENDPOINT`, `GOOGLE_TOKEN_ENDPOINT`, `GOOGLE_JWKS_ENDPOINT`) hanya untuk lokal/test; build produksi memakai endpoint Google asli.

## Skrip

| Perintah | Fungsi |
| --- | --- |
| `bun run dev` | Server pengembangan di port 3000 |
| `bun run build` | Build Worker + aset klien ke `dist/` |
| `bun run preview` | Menyajikan hasil build lewat `scripts/preview.ts` (port 4173) |
| `bun run preview:build` | Build lalu preview |
| `bun run lint` | ESLint |
| `bun run typecheck` | Generate route tree (`tsr generate`) lalu `tsc --noEmit` |
| `bun test tests` | Unit, property, dan integrasi D1 + test Worker (Hono, OIDC, undangan, onboarding, budget/pendanaan/transaksi/laporan ringkas, rekening, tujuan, aset/kewajiban, review 7 langkah/tutup/buka ulang/audit, sinkronisasi pull/push, ekspor/impor/hapus ruang, Queue & Cron R2, matriks keamanan/otorisasi/CSRF/redaksi log, simulasi 2 siklus + restore R2, Ringkasan) |
| `bun run test:e2e` | Build lalu E2E Playwright Phase 2-7 terhadap preview Worker (login palsu, onboarding, undangan, Budget, Catat, Riwayat & Audit, Rekening, Tujuan, Ringkasan, Pengaturan, PWA/offline/konflik/ekspor/impor/hapus ruang, audit AC-30 `axe-core`, layout 360/390 px, *reduced motion*, header CSP) |
| `bun run check` | Lint + typecheck + unit test |
| `bun run deploy:check` | Build lalu `wrangler deploy --dry-run` |
| `bun run deploy` | Build lalu deploy (butuh kredensial Cloudflare; belum dipakai) |
| `bun run capture` | Ambil screenshot landing publik 1440/390 terang/gelap ke `test-results/phase-2/` |
| `bun run cf-typegen` | Regenerasi tipe binding dari `wrangler.jsonc` |
| `bun run db:generate` | Generate migrasi Drizzle dari `src/server/db/schema.ts` |
| `bun run db:migrate:local` | Terapkan migrasi ke D1 lokal Wrangler |
| `bun run icons:build` | Bangun ulang `public/icons/sprite.svg` dari SVG Lucide |

Untuk membandingkan screenshot dengan mockup:

```bash
bun run dev &                   # atau: bun run preview:build
bun run capture                 # hasil: test-results/phase-2/landing-{1440,390}-{light,dark}.png
```

Screenshot workspace (Ringkasan, Pengaturan, undangan, modal, error) dihasilkan oleh `bun run test:e2e` di `test-results/phase-2/`.

## Struktur

```text
src/
  server.ts              # Satu Worker: /api/* dan /auth/google/callback -> Hono, sisanya TanStack Start + security headers, queue & scheduled
  server/                # app Hono, auth OIDC/cookie/crypto, security headers/redaksi log, rate limit, env, db + schema Drizzle, queries, services, jobs
  domain/                # mesin aturan uang murni (budget, ringkas, kantong, tujuan, aset, kewajiban)
  shared/                # kontrak Zod (termasuk auth.ts), konstanta, error, kalender, format Rupiah
  routes/                # Rute TanStack: /, /onboarding, /auth/error, /invite/$token, /budget, /catat, /riwayat, /tujuan, /rekening, /pengaturan
  components/            # AppShell, PublicNav, landing, onboarding, invite, Budget, Catat, Riwayat, Rekening, Tujuan, Ringkasan, Pengaturan, komponen sinkron/konflik, toggle tema/bahasa, modal, toast
  lib/                   # api client, theme, i18n, navigation, runtime, people, timezones, cx, idb, broadcast, provisional, sw-register
  styles/                # tokens.css, components.css, app.css, landing.css (dari mockup) + shell.css, index.css
public/
  manifest.webmanifest   # Manifest PWA standalone + sw.js (shell cache saja, tanpa /api/*)
  brand/ icons/ fonts/   # aset desain dari mockup + font woff2 OFL + sprite ikon
migrations/              # migrasi SQL D1 (0001_init.sql: 26 tabel + index + trigger; 0002_rate_limits.sql)
scripts/                 # preview + provider Google palsu, adapter D1/R2/Queue Bun, KV memori, build sprite, capture screenshot
tests/                   # unit, property, fixture, integrasi D1 + worker test (auth, undangan, onboarding, sync, backup, R2 jobs, hardening Phase 7)
e2e/                     # E2E Playwright Phase 2-7 terhadap preview Worker
docs/                    # rencana pengembangan, sumber desain, runbook backup/retensi, checklist pilot, verifikasi Phase 0-7
SECURITY.md / PRIVACY.md # kebijakan keamanan, batas privasi jujur, audit dependensi
.github/workflows/ci.yml # CI: lint, typecheck, unit, build, dry-run, E2E Playwright
```

## Binding Cloudflare

`wrangler.jsonc` mendeklarasikan:

- `DB` (D1), `OAUTH_KV` (KV), `BACKUPS` (R2), `JOBS_QUEUE` (Queue producer + consumer), dan Cron `17 3 * * *`.
- `OAUTH_KV` menyimpan state OAuth sekali pakai (TTL 600 detik). Sesi, rate limit, pengguna, ruang keluarga, undangan, dan data onboarding ada di D1.
- ID di file itu adalah placeholder lokal (`azbudget-local`, UUID nol). ID resource asli untuk staging/produksi diisi saat akun Cloudflare tersedia.
- Rahasia tidak pernah ditulis di repo. Untuk lokal, salin `.dev.vars.example` menjadi `.dev.vars`; untuk produksi pakai `wrangler secret put GOOGLE_CLIENT_ID` dan `wrangler secret put GOOGLE_CLIENT_SECRET`.
- Di `bun run dev`, `#azbudget-dev-env` di-alias ke `src/server/dev-env.bun.ts` (D1 SQLite lokal + KV memori). Build Cloudflare, preview, dan test memakai `src/server/dev-env.stub.ts`; preview menambah provider Google palsu sendiri.

## Desain

Basis desain disalin dari mockup Leon tanpa dirancang ulang. Provenance dan daftar perubahan yang disengaja ada di `docs/DESIGN_SOURCE.md`. Pemeriksaan kontras token (`tests/unit/contrast.test.ts`) mem-port pasangan WCAG AA dari `build.py --strict` mockup.

## Kontribusi

- Commit kecil dan jelas; akhiri dengan trailer `Co-authored-by: OpenBot <335604065+openbotgit[bot]@users.noreply.github.com>`.
- Jangan commit rahasia, `.dev.vars`, atau `dist/`.
- Phase 1 ke atas: commit dan push langsung ke `main` tanpa PR setelah verifikasi lulus.
- Jangan lanjut ke phase berikutnya tanpa instruksi `go` dari pemilik proyek.
