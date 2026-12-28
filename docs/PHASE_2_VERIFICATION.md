# Verifikasi Phase 2 - Akun, Ruang Keluarga, Undangan, dan Onboarding

Tanggal verifikasi: 28 Desember 2026. Lingkungan: Bun 1.4.5, Linux aarch64, SQLite lokal lewat adapter D1 Bun, Chromium Playwright 1254.

Phase 2 menghubungkan login Google, sesi, ruang keluarga dua anggota, undangan sekali pakai, onboarding tanpa data contoh, dan halaman Pengaturan dasar. `/api/health` sekarang melaporkan `phase: 2`. UI memakai basis desain Leon (`landing.html`, `auth.html`, `onboarding.html`, `pengaturan.html`, dan shell workspace) tanpa redesign.

## Ringkasan hasil

| Kriteria selesai (DEV_PLAN §Phase 2) | Status | Bukti |
| --- | --- | --- |
| AC-01: akun kedua bisa mengakses ruang yang sama lewat undangan sah | Lulus | `tests/worker/auth.test.ts`; E2E `Partner invitation...` (partner menerima undangan lalu melihat Ringkasan, rekening, budget, tujuan, dan anggota yang sama) |
| AC-02: pengguna luar ditolak dan tidak membocorkan isi | Lulus | `tests/worker/auth.test.ts` (`Membership-scoped access`); E2E partner yang dicabut mendapat 403 `NO_HOUSEHOLD` dan `/api/household/overview` tidak berisi data; ID rumah/transaksi asing atau tidak dikenal 404 |
| Google OIDC: redirect, callback, state/nonce/PKCE/issuer/audience/signature, upsert `(iss, sub)`, sesi cookie D1 | Lulus | `src/server/auth/{crypto,cookies,oidc}.ts`, `src/server/services/auth.ts`; `tests/unit/auth-oidc.test.ts`, `tests/worker/auth.test.ts` |
| Middleware: CSRF/Origin, rate limit auth dan undangan, header keamanan, `Cache-Control: no-store` | Lulus | `src/server/app.ts`, `src/server/rate-limit.ts`, migrasi `0002_rate_limits.sql`; test CSRF, rate limit, dan header di `tests/worker/auth.test.ts` |
| Undangan: buat, daftar, cabut, pratinjau, terima sekali pakai, kedaluwarsa, owner-only, maksimal dua anggota, satu ruang aktif per akun | Lulus | `src/server/services/invitations.ts`; test di `tests/worker/auth.test.ts`; E2E siklus undangan (aktif, dicabut, dipakai, kedaluwarsa, email salah, tidak ditemukan) |
| Port `landing.html`, `auth.html`, `onboarding.html` dengan data nyata | Lulus | `src/components/{landing-page,public-nav,auth-error-page,onboarding-page,invite-page}.tsx`; E2E 1440 px terang/gelap dan 390 px |
| Halaman Pengaturan dasar (profil, anggota, zona waktu) dan `GET /api/auth/me` | Lulus | `src/components/settings-page.tsx`; E2E owner dan member; test `PATCH /api/me` |
| Onboarding menghasilkan ruang nyata tanpa data contoh | Lulus | `src/server/services/onboarding.ts` (satu batch D1); E2E angka Ringkasan berasal dari input wizard, bukan angka ilustrasi landing |
| Undangan kedaluwarsa, sudah dipakai, dicabut ditolak dengan pesan jelas | Lulus | Kode 410 `INVITE_EXPIRED` / `INVITE_USED` / `INVITE_REVOKED`; halaman error undangan dengan judul berbeda di E2E |

## Perintah yang dijalankan

| Perintah | Hasil |
| --- | --- |
| `bun run lint` | 0 error, 0 warning |
| `bun run typecheck` (`tsr generate && tsc --noEmit`) | 0 error |
| `bun test tests` | 155 lulus, 0 gagal, 5.480 assertion, 16 file |
| `bun run build` | Sukses; aset klien + Worker di `dist/` |
| `bun run deploy:check` | `wrangler deploy --dry-run` sukses: 106 file aset, total upload 1528.35 KiB (gzip 342.16 KiB); binding `DB`, `OAUTH_KV`, `BACKUPS`, `JOBS_QUEUE`, `APP_NAME`, `APP_ENV` terbaca |
| `bun test e2e` (setelah build) | 16 lulus, 0 gagal, 349 assertion, 42 detik; 24 screenshot di `test-results/phase-2/` |
| `bun run db:migrate:local` | `0002_rate_limits.sql` diterapkan ke D1 lokal: 2 perintah sukses |
| `bun x drizzle-kit generate` (cek drift) | `No schema changes, nothing to migrate`; snapshot `meta/0002_snapshot.json` sinkron dengan schema |

## Kontrak dan keputusan teknis

- **Google OIDC**: callback di `/auth/google/callback`. `GET /api/auth/google/start?next=...` membuat `state`, `nonce`, dan PKCE S256; record state disimpan di `OAUTH_KV` (`oauth:state:<state>`, TTL 600 detik, sekali pakai) dan diikat ke browser lewat cookie `azbudget_oauth_state` (`Path=/auth/google/callback`, `HttpOnly`, `SameSite=Lax`). Callback menghapus state sebelum menukar kode, memverifikasi ID token RS256 lewat JWKS Google (cache per URL JWKS), lalu mengecek `iss`, `aud`, `exp`, `iat`, `nonce`, `sub`, dan `email_verified`. Issuer dinormalisasi ke `https://accounts.google.com`.
- **Endpoint Google**: default produksi memakai URL Google asli (`accounts.google.com/o/oauth2/v2/auth`, `oauth2.googleapis.com/token`, `www.googleapis.com/oauth2/v3/certs`). Override `GOOGLE_AUTH_ENDPOINT`, `GOOGLE_TOKEN_ENDPOINT`, `GOOGLE_JWKS_ENDPOINT` hanya untuk provider palsu lokal/test; tidak ada jalan pintas login di produksi.
- **Sesi**: token sesi acak 32 byte (base64url), hanya hash SHA-256 yang disimpan di `sessions.id_hash`. Cookie `azbudget_session` bersifat `HttpOnly; Path=/; SameSite=Lax; Max-Age=30 hari`, ditambah `Secure` hanya pada HTTPS. Logout mencabut sesi di D1. Anggota yang dicabut kehilangan akses pada permintaan berikutnya; `GET /api/auth/me` mengembalikan `membership: null` dan `previousMembership` berstatus `removed` untuk UI revoked.
- **Arah setelah login**: anggota aktif diarahkan ke `next` yang aman (path relatif saja); pengguna tanpa ruang aktif diarahkan ke `/onboarding`, kecuali `next` non-root seperti `/invite/<token>`. Setelah dicabut, login ulang dengan `next=/` tetap ke wizard onboarding; membuka `/` menampilkan panel akses dicabut dengan tautan membuat ruang baru.
- **CSRF**: request mutasi (`POST`, `PUT`, `PATCH`, `DELETE`) menolak `Origin` yang tidak cocok dengan origin request dan menolak `Sec-Fetch-Site: cross-site`. Request non-browser tanpa `Origin` tetap boleh (klien API/test).
- **Rate limit**: tabel D1 `rate_limits` (migrasi `0002_rate_limits.sql`), fixed window, key di-hash. Scope `auth:start` dan `auth:callback` (default 40 per 10 menit per IP, `AUTH_RATE_LIMIT_MAX`), `invite:preview` (default 60 per 10 menit per IP, `INVITE_PREVIEW_RATE_LIMIT_MAX`), `invite:accept` (default 30 per 10 menit per IP+user, `INVITE_ACCEPT_RATE_LIMIT_MAX`). Pelanggaran mengembalikan `RATE_LIMITED` dengan header `Retry-After`; halaman error login memetakan alasan `rate_limited`.
- **Undangan**: token mentah acak 24 byte hanya muncul sekali di URL `<origin>/invite/<token>`; D1 menyimpan hash SHA-256. Masa berlaku 48 jam. Email pembatas opsional (dicocokkan lowercase). Penerimaan memakai batch D1 dengan predikat penjaga (sekali pakai, belum kedaluwarsa, belum dicabut, email cocok, kapasitas < 2, belum punya ruang aktif). Error dibedakan: 410 `INVITE_EXPIRED` / `INVITE_USED` / `INVITE_REVOKED`, 409 `HOUSEHOLD_FULL`, 409 `CONFLICT`, 403 `FORBIDDEN`. Owner saja yang dapat membuat, melihat, dan mencabut undangan. Mencabut anggota langsung menandai status `removed`.
- **Onboarding**: satu batch D1 membuat ruang keluarga, keanggotaan owner, rekening dengan `cached_balance = opening_balance` (tanpa event pemasukan), pos budget untuk periode bulan berjalan, tujuan beserta alokasi awal, undangan opsional, dan audit. UUID dibuat server. Tidak ada data contoh yang disisipkan. Validasi menolak input tidak sah (termasuk tanggal saldo awal di masa depan) tanpa meninggalkan baris parsial; ruang aktif ganda ditolak `CONFLICT`.
- **Kontrak API**: `GET /api/health`, `GET /api/auth/google/start`, `GET /auth/google/callback`, `GET /api/auth/me`, `POST /api/auth/logout`, `PATCH /api/me`, `POST /api/onboarding`, `GET /api/household/overview`, `PATCH /api/household`, `GET /api/households/:id`, `GET /api/financial-events/:id`, `DELETE /api/members/:userId`, `POST /api/invitations/preview`, `POST /api/invitations/accept`, `GET/POST /api/invitations`, `POST /api/invitations/:id/revoke`. Rute tak dikenal mengembalikan `{ error: { code: 'NOT_FOUND', message: 'API route not found.', details: {} } }`; semua error memakai amplop seragam dan `Cache-Control: no-store`.
- **Frontend**: layout publik (`PublicNav` + `.wrap`, `/` memakai `.wrap.lnd`) dan workspace (`.shell` + `AppChrome` + `.main`) dipilih di root route. Rute publik: `/`, `/onboarding`, `/auth/error`, `/invite/$token`. Rute workspace terlindungi (`/budget`, `/catat`, `/tujuan`, `/rekening`, `/pengaturan`) mengarahkan tamu ke `/`, dan pengguna tanpa ruang aktif ke `/onboarding` (atau `/` bila berstatus dicabut). Ringkasan membaca `GET /api/household/overview` dan menampilkan angka nyata; fitur Phase 3/4 ditandai jujur sebagai belum hadir.
- **Wizard onboarding 4 langkah**: data ruang + email undangan opsional; rekening dinamis (bank/e-wallet/tunai/kantong, pemilik sendiri/bersama, saldo awal, tanggal buka mengikuti zona waktu); pos budget dinamis (pengeluaran/tunjangan/setoran tujuan, mode detail/ringkas total/ringkas kantong); tujuan dinamis dengan target, rekening, dan alokasi awal opsional. Langkah tujuan boleh dilewati hanya bila tidak ada pos setoran tujuan; pos setoran tujuan wajib tertaut ke tujuan sebelum selesai.
- **Halaman Pengaturan**: ubah nama profil; owner dapat mengubah nama ruang dan zona waktu; daftar anggota dengan modal konfirmasi cabut akses; kartu undangan owner (buat, salin URL sekali tampil, daftar status, cabut); ringkasan privasi jujur; tombol keluar.
- **Preview lokal dan E2E**: `scripts/preview.ts` menjalankan Worker hasil build dengan D1 SQLite, `BunMemoryKv`, dan provider OIDC palsu di `/__fake-google/*` (8 akun `*@example.test`, tombol tolak). ID/secret Google tetap dibaca dari `.dev.vars`/env atau fallback khusus lokal. E2E memakai satu database preview berurutan; undangan kedaluwarsa disimulasikan dengan mengubah `expires_at` di SQLite preview.

## Cakupan test per AC

| AC | Bukti test |
| --- | --- |
| AC-01 | `auth.test.ts`: undangan privat dipratinjau, diterima sekali oleh pasangan, kapasitas 2 anggota penuh; E2E: partner membuka tautan undangan, login Google, menerima, lalu melihat data ruang yang sama (2/2 anggota) |
| AC-02 | `auth.test.ts`: ID rumah dan event transaksi milik rumah lain atau tidak dikenal mengembalikan 404 tanpa isi; E2E: partner yang dicabut langsung ditolak (`/api/household/overview` 403 `NO_HOUSEHOLD`, `/api/auth/me` `membership: null`) |
| Undangan kedaluwarsa/dipakai/dicabut | `auth.test.ts`: kode 410 berbeda untuk expired dan revoked; E2E: tautan dicabut, sudah dipakai, kedaluwarsa, email tidak cocok, dan token tidak valid menampilkan halaman berbeda dengan pesan jelas |
| Onboarding nyata tanpa data contoh | `auth.test.ts`: satu batch membuat ruang, owner, rekening bertanggal, budget, alokasi tujuan, undangan; input tidak sah tidak menyisakan baris; E2E: wizard 4 langkah menghasilkan Rp14.000.000 / Rp4.000.000 / Rp5.000.000 sesuai input, tanpa angka ilustrasi landing |
| OIDC dan sesi | `auth-oidc.test.ts`: vektor PKCE RFC 7636, validasi klaim ID token (issuer, audience, exp, iat, nonce, email_verified), helper cookie; `auth.test.ts`: start, callback sukses, state mismatch/replay, consent ditolak, nonce salah, kredensial belum diatur, logout mencabut sesi, sesi kedaluwarsa |
| Keamanan request | `auth.test.ts`: origin asing dan `Sec-Fetch-Site: cross-site` ditolak; header `Cache-Control: no-store` dan `X-Content-Type-Options: nosniff` ada di API |
| Rate limit | `auth.test.ts`: auth start dibatasi per IP dengan `RATE_LIMITED` + `Retry-After`; pratinjau undangan dibatasi per IP |
| UI publik dan workspace | E2E: landing 1440 px terang/gelap cocok mockup (nav, hero 2 kolom, 2 KPI pratinjau, 3 kartu fitur, font, tanpa chrome demo); toggle tema siklus terang/gelap/sistem dan override `?theme=`; halaman error auth; shell mobile 390 px (5 tab, FAB, fixed bottom, padding 104 px, mode gelap mengikuti OS) |

## Yang belum tercakup / untuk phase berikutnya

- Login Google sungguhan lewat halaman consent Google tidak bisa diotomasi di CI; E2E memakai provider OIDC palsu lokal dengan alur OIDC, PKCE, JWKS, sesi D1, dan cookie yang sama. Kredensial asli dari vault sudah dimuat ke `.dev.vars` (tidak di-commit) dan URL callback sudah dicatat di `.dev.vars.example`; uji login manual di browser memakai kredensial asli belum dijalankan.
- Deploy nyata ke Cloudflare dan penerapan migrasi ke D1 remote belum dilakukan; `wrangler.jsonc` masih memakai ID placeholder dan `deploy:check` hanya dry-run.
- Fitur Budget, Catat & Riwayat, Tujuan, Rekening & Aset, ekspor/impor cadangan, dan sinkronisasi Google Sheets masih placeholder Phase 3 ke atas.
- Pertanyaan terbuka untuk pemilik proyek: akun/domain Cloudflare staging dan produksi, izin deploy, default retensi data, undangan email vs tautan saja, dan konfirmasi Leon untuk copy "rekening belum lengkap", chip sinkronisasi, serta copy open-source/self-host.
