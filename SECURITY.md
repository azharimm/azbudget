# Keamanan AzBudget

Dokumen ini merangkum kontrol keamanan yang diterapkan pada AzBudget (API Hono di Cloudflare Workers, SSR TanStack Start, D1, KV, R2, dan klien PWA).

## 1. Otorisasi dan Isolasi Ruang Keluarga

- Semua autentikasi dan pemeriksaan keanggotaan dilakukan di server (`requireAuth` dan `requireMembership` di `src/server/app.ts`). Menyembunyikan tombol di UI bukan kontrol keamanan.
- Identitas ruang (`household_id`) selalu diambil dari keanggotaan aktif pengguna di server, bukan dari payload atau query parameter klien.
- Akses ke `/api/households/:id` atau entitas milik ruang lain mengembalikan `404 NOT_FOUND` agar keberadaan ruang lain tidak bocor (AC-02).
- Tindakan pemilik ruang (`owner`) seperti mengubah nama/zona waktu ruang, mengelola atau mencabut undangan, mencabut anggota, dan menghapus ruang (`DELETE /api/household`) ditolak (`403 FORBIDDEN`) bagi anggota biasa.
- Anggota yang aksesnya dicabut kehilangan akses di permintaan server berikutnya; saat sinkronisasi offline kembali online, perangkat menampilkan penolakan eksplisit.

## 2. Autentikasi Google OIDC dan Sesi

- Login Google memakai alur **Authorization Code + PKCE (`S256`) + `state` + `nonce`** dengan validasi tanda tangan JWT via JWKS Google (`iss`, `aud`, `exp`, `iat`, `nonce`, `sub`, `email_verified`).
- Scope OIDC hanya `openid email profile`. AzBudget tidak meminta akses Google Sheets, Drive, Gmail, atau Keep.
- Token `state`, `nonce`, dan `code_verifier` disimpan sementara di `OAUTH_KV` selama 600 detik dan langsung dihapus setelah dipakai (sekali pakai).
- Token sesi acak (256-bit) dikirim lewat cookie `azbudget_session` dengan atribut `HttpOnly; SameSite=Lax; Path=/` serta `Secure` otomatis pada request HTTPS (`https:` atau `X-Forwarded-Proto: https`).
- Server hanya menyimpan **hash SHA-256** token sesi di tabel D1 `sessions`, bukan token mentah. Logout (`POST /api/auth/logout`) dan pencabutan anggota langsung mencabut sesi di D1.

## 3. Proteksi CSRF dan Validasi Input

- Semua metode mutasi (`POST`, `PUT`, `PATCH`, `DELETE`) melewati `assertSameOrigin` (`src/server/app.ts`):
  - Menolak header `Sec-Fetch-Site: cross-site` maupun `same-site`.
  - Memvalidasi header `Origin` bila ada agar cocok dengan origin host aplikasi.
- Seluruh body, query, dan parameter rute divalidasi dengan skema **Zod** (`src/shared/`).
- Aplikasi tidak menggunakan `dangerouslySetInnerHTML` untuk data pengguna atau data server (satu-satunya penggunaan terbatas pada skrip tema pre-paint statis tanpa input eksternal di `src/routes/__root.tsx`).

## 4. Header Keamanan (API & HTML)

Diterapkan terpusat di `src/server/security.ts` untuk rute API Hono (`src/server/app.ts`) dan respons HTML TanStack Start (`src/server.ts`):

- **API (`/api/*`, `/auth/google/callback`)**: `Content-Security-Policy: default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'` serta `Cache-Control: no-store`.
- **Dokumen HTML**: `Content-Security-Policy` self-only tanpa skrip pihak ketiga (`default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self'; connect-src 'self'; worker-src 'self'; manifest-src 'self'; object-src 'none'; base-uri 'self'; frame-ancestors 'none'; form-action 'self'`).
- Header global: `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: strict-origin-when-cross-origin`, `Permissions-Policy: camera=(), microphone=(), geolocation=(), payment=(), usb=()`, `Cross-Origin-Opener-Policy: same-origin`, dan `Strict-Transport-Security: max-age=31536000; includeSubDomains` pada request HTTPS.

## 5. Rate Limiting

Pembatasan laju disimpan di D1 (`migrations/0002_rate_limits.sql`, kunci di-hash SHA-256) pada endpoint sensitif (`src/server/app.ts`):

- `GET /api/auth/google/start` dan `GET /auth/google/callback`: 40 per 10 menit (dapat diatur lewat `AUTH_RATE_LIMIT_MAX`).
- `POST /api/invitations/preview`: 60 per 10 menit (`INVITE_PREVIEW_RATE_LIMIT_MAX`).
- `POST /api/invitations/accept`: 30 per 10 menit (`INVITE_ACCEPT_RATE_LIMIT_MAX`).
- `GET /api/export` dan `POST /api/import/preview` / `POST /api/import/commit`: 30 per 10 menit per IP+user.
- `POST /api/households`: 20 per 10 menit per IP+user.
- `DELETE /api/household`: 10 per 10 menit per IP+user.
- `POST /api/sync/push`: 120 per 10 menit per IP+user.

## 6. Redaksi Log dan Keamanan Ekspor

- Setiap request API memiliki header korelasi `X-Request-Id`.
- Kesalahan internal tidak terduga (`500 INTERNAL_ERROR`) mencatat log JSON terstruktur dengan pesan yang disaring lewat `redactLogText` (`src/server/security.ts`), sehingga email, Bearer/session token, dan nominal `Rp...` tidak tertulis ke log.
- File ekspor JSON v1 dan cadangan R2 tidak pernah memuat token sesi, hash sesi, client secret, atau daftar email pengguna (`members` hanya `{ id, name }`).

## 7. Rahasia dan Audit Dependensi

- Tidak ada rahasia di repositori maupun `.dev.vars.example` / `wrangler.jsonc`. Kredensial lokal memakai `.dev.vars` (gitignored); produksi memakai `wrangler secret put`.
- Pemeriksaan `bun audit` per 28 Desember 2026 mencatat 1 temuan level *moderate* pada dependensi dev-only `esbuild <=0.24.2` di rantai `drizzle-kit` (`drizzle-kit` tidak ikut ter-bundle ke Cloudflare Worker produksi).

## 8. Melaporkan Celah Keamanan

Laporkan temuan keamanan secara privat kepada pengelola repositori (`azharimm`) sebelum memublikasikan detail eksploitasi. Sertakan langkah reproduksi minimal dan jangan menyertakan token atau data nyata di issue publik.
