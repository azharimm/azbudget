# AzBudget

Aplikasi budget keluarga untuk pasangan dengan kebiasaan mencatat berbeda: satu orang mencatat detail tiap transaksi, satu lagi melaporkan total kumulatif dan sisa dana kantong. Ringkasan keluarga jujur soal data yang belum lengkap.

Repo ini dibangun bertahap mengikuti `docs/DEV_PLAN_AzBudget.md` (8 phase, Phase 0 sampai Phase 7).

## Status

**Phase 0 dan Phase 1 selesai.** Fondasi repo, basis desain, dan mesin aturan uang + skema D1 sudah ada; UI fitur belum terhubung.

- Shell aplikasi cocok dengan mockup Leon di 1440 px dan 390 px, tema terang dan gelap.
- API `/api/health` berjalan di Hono dalam satu Cloudflare Worker bersama TanStack Start.
- Phase 1 menambahkan kontrak Zod, format Rupiah, mesin aturan murni di `src/domain`, migrasi D1 `migrations/0001_init.sql`, query ber-scope `household_id`, dan service transaksi atomik (transfer, transaksi detail, laporan ringkas/kantong, alokasi tujuan, aset, kewajiban, impor cadangan).
- Binding D1, KV, R2, Queue, dan Cron sudah terkonfigurasi di `wrangler.jsonc` (masih placeholder lokal).
- Halaman `/` masih contoh statis; rute fitur belum terhubung ke service.

Rincian hasil ada di `docs/PHASE_0_VERIFICATION.md` dan `docs/PHASE_1_VERIFICATION.md`.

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
cp .dev.vars.example .dev.vars   # opsional; Phase 1 belum butuh rahasia
bun run dev                      # http://localhost:3000
```

`bun run dev` menjalankan Vite + TanStack Start di bawah Bun dengan binding D1 lokal (SQLite di `.wrangler/azbudget-dev.sqlite`). Toggle bahasa ID/EN hanya muncul di mode dev; build produksi selalu Bahasa Indonesia.

## Skrip

| Perintah | Fungsi |
| --- | --- |
| `bun run dev` | Server pengembangan di port 3000 |
| `bun run build` | Build Worker + aset klien ke `dist/` |
| `bun run preview` | Menyajikan hasil build lewat `scripts/preview.ts` (port 4173) |
| `bun run preview:build` | Build lalu preview |
| `bun run lint` | ESLint |
| `bun run typecheck` | Generate route tree (`tsr generate`) lalu `tsc --noEmit` |
| `bun test tests` | Unit, property, dan integrasi D1 + test Worker (Hono, Queue, Cron) |
| `bun run test:e2e` | Build lalu smoke test Playwright terhadap preview Worker |
| `bun run check` | Lint + typecheck + unit test |
| `bun run deploy:check` | Build lalu `wrangler deploy --dry-run` |
| `bun run deploy` | Build lalu deploy (butuh kredensial Cloudflare; belum dipakai) |
| `bun run capture` | Ambil screenshot shell 1440/390 terang/gelap ke `test-results/phase-0/` |
| `bun run cf-typegen` | Regenerasi tipe binding dari `wrangler.jsonc` |
| `bun run db:generate` | Generate migrasi Drizzle dari `src/server/db/schema.ts` |
| `bun run db:migrate:local` | Terapkan migrasi ke D1 lokal Wrangler |
| `bun run icons:build` | Bangun ulang `public/icons/sprite.svg` dari SVG Lucide |

Untuk membandingkan screenshot dengan mockup:

```bash
bun run dev &                   # atau: bun run preview:build
bun run capture                 # hasil: test-results/phase-0/ringkasan-{1440,390}-{light,dark}.png
```

## Struktur

```text
src/
  server.ts              # Satu Worker: /api/* -> Hono, sisanya TanStack Start, plus queue & scheduled
  server/                # app Hono, env, lifecycle Queue/Cron, db client + schema Drizzle, queries, services
  domain/                # mesin aturan uang murni (budget, ringkas, kantong, tujuan, aset, kewajiban)
  shared/                # kontrak Zod, konstanta, error, kalender, format Rupiah
  routes/                # Rute TanStack: /, /budget, /catat, /tujuan, /rekening, /pengaturan
  components/            # AppShell, Icon, toggle tema/bahasa, modal, toast, halaman contoh
  lib/                   # theme, i18n, navigation, runtime, cx
  styles/                # tokens.css, components.css, app.css (dari mockup) + shell.css, index.css
public/
  brand/ icons/ fonts/   # aset desain dari mockup + font woff2 OFL + sprite ikon
migrations/              # migrasi SQL D1 (0001_init.sql: 26 tabel + index + trigger)
scripts/                 # preview, adapter D1 Bun, build sprite, capture screenshot
tests/                   # unit, property, fixture, integrasi D1 + worker test
e2e/                     # smoke test Playwright
docs/                    # rencana pengembangan, sumber desain, verifikasi Phase 0/1
.github/workflows/ci.yml # CI: lint, typecheck, unit, build, dry-run, smoke Playwright
```

## Binding Cloudflare

`wrangler.jsonc` mendeklarasikan:

- `DB` (D1), `OAUTH_KV` (KV), `BACKUPS` (R2), `JOBS_QUEUE` (Queue producer + consumer), dan Cron `17 3 * * *`.
- ID di file itu adalah placeholder lokal (`azbudget-local`, UUID nol). ID resource asli untuk staging/produksi diisi saat akun Cloudflare tersedia.
- Rahasia tidak pernah ditulis di repo. Untuk lokal, salin `.dev.vars.example` menjadi `.dev.vars`; untuk produksi pakai `wrangler secret put`.
- Di `bun run dev`, `#azbudget-dev-env` di-alias ke `src/server/dev-env.bun.ts` (D1 SQLite lokal). Build Cloudflare, preview, dan test memakai `src/server/dev-env.stub.ts`.

## Desain

Basis desain disalin dari mockup Leon tanpa dirancang ulang. Provenance dan daftar perubahan yang disengaja ada di `docs/DESIGN_SOURCE.md`. Pemeriksaan kontras token (`tests/unit/contrast.test.ts`) mem-port pasangan WCAG AA dari `build.py --strict` mockup.

## Kontribusi

- Commit kecil dan jelas; akhiri dengan trailer `Co-authored-by: OpenBot <335604065+openbotgit[bot]@users.noreply.github.com>`.
- Jangan commit rahasia, `.dev.vars`, atau `dist/`.
- Phase 1 ke atas: commit dan push langsung ke `main` tanpa PR setelah verifikasi lulus.
- Jangan lanjut ke phase berikutnya tanpa instruksi `go` dari pemilik proyek.
