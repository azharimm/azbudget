# Development Plan - AzBudget MVP v0.1

| Atribut | Nilai |
|---|---|
| Produk | **AzBudget** (nama sementara), web app/PWA budget keluarga untuk pasangan |
| Dokumen | Development Plan v0.1, draft untuk review |
| Tanggal | 28 Desember 2026 |
| Status | **Belum ada kode aplikasi.** Eksekusi Phase 0 menunggu instruksi `go` dari pemilik proyek |
| Sumber produk | PRD AzBudget v0.1 (28 Des 2026), dokumen bersama OpenBot `PRD_AzBudget.md` |
| Sumber desain | Mockup interaktif **Leon** v1: 43 state layar + lembar brand (`azbudget-mockup`) |
| Repo | [github.com/azharimm/azbudget](https://github.com/azharimm/azbudget), branch `main` |
| Stack target | **Bun** + **TanStack Start** (React, TypeScript) + **Hono** di Cloudflare Workers + **D1** + **R2** + **KV** + **Queues/Cron** + **IndexedDB** + **Service Worker** |
| Lisensi | **MIT** (sudah ada di repo: `LICENSE`) |

> **Aturan kerja yang mengikat rencana ini**
> 1. Tidak ada perubahan kode sebelum pemilik proyek berkata `go`. Diskusi, review, atau persetujuan rencana bukan izin mulai.
> 2. Basis desain wajib milik Leon (`azbudget-mockup`): token, CSS, brand, ikon, font, dan markup layar dipakai ulang. Tidak ada redesain atau membangun UI dari nol tanpa persetujuan.
> 3. Setiap milestone yang selesai di-commit lalu di-push ke repo. Pull request dibiarkan terbuka untuk di-review dan di-merge pemilik proyek, tidak di-merge sendiri.
> 4. Tidak ada rahasia (API key, token, client secret) di dalam kode atau repo. Semua lewat environment variable, file `.dev.vars` lokal yang di-ignore, atau Wrangler secrets.

---

## 1. Ringkasan eksekutif

AzBudget adalah aplikasi keuangan keluarga untuk dua orang dengan kebiasaan mencatat berbeda: satu orang bisa mencatat transaksi detail, pasangannya cukup memperbarui total pemakaian atau sisa dana secara berkala. Nilai utamanya bukan "aplikasi pencatat terlengkap", melainkan **kejujuran angka**: rencana budget, dana tersedia, realisasi, laporan yang belum diperbarui, dan progres tujuan tidak boleh tercampur atau terhitung ganda (PRD §9 dan §10).

Rencana ini menerjemahkan PRD v0.1 dan 43 state mockup Leon menjadi 8 phase (Phase 0 sampai Phase 7) dengan tiga gerbang utama:

1. **Gerbang desain dan fondasi (Phase 0):** kerangka aplikasi berjalan dengan CSS, brand, ikon, dan shell navigasi yang identik dengan mockup.
2. **Gerbang kebenaran uang (Phase 1):** mesin aturan uang murni (tanpa UI) lulus seluruh skenario hitung PRD, termasuk detail, ringkas kumulatif, kantong terpisah, transfer, tujuan, aset/kewajiban, koreksi, dan konflik revisi.
3. **Gerbang pilot (Phase 6 dan 7):** offline, konflik, ekspor/impor, pemulihan cadangan, lalu pilot keluarga dua siklus bulanan sebelum rilis publik dipertimbangkan.

Semua fitur di luar daftar PRD §6.2 tidak dibangun pada MVP: integrasi bank, OCR struk, AI, bot WhatsApp, harga investasi otomatis, multi-mata uang, lebih dari dua anggota, dan klaim enkripsi ujung-ke-ujung.

---

## 2. Baseline keputusan dan penyelarasan PRD vs mockup

### 2.1 Default teknis yang dipakai sampai pemilik proyek mengubah

| Area | Default rencana | Alasan dan catatan |
|---|---|---|
| Frontend | TanStack Start + React + TypeScript strict, package manager Bun | Sesuai stack yang diminta; SSR untuk shell app, redirect sesi, dan first load cepat di HP |
| Backend API | Hono di Worker yang sama, di-mount pada `/api/*` | Satu unit deploy, kontrak API jelas, domain logic terpisah dari framework |
| Database | Cloudflare D1 (SQLite) + Drizzle ORM + migrasi SQL berversi | Relasional untuk periode, transaksi, revisi, alokasi, dan audit; `batch()` D1 atomik untuk mutasi terkait |
| Validasi | Zod, schema dipakai bersama client dan server | Server tetap satu-satunya penentu sah/tidaknya mutasi |
| Server state | TanStack Query + cache IndexedDB per akun dan ruang | Cache offline dan sinkronisasi foreground tanpa realtime permanen |
| Styling | CSS mockup Leon dipakai langsung (`tokens.css`, `components.css`, `app.css`) dan dipecah menjadi komponen React | Menghindari design drift. Tailwind/shadcn tidak dipakai pada MVP karena mockup sudah punya sistem CSS dan kelas sendiri |
| Font | Self-host Plus Jakarta Sans dan JetBrains Mono (OFL) | Bisa dipakai offline dan tanpa request ke Google Fonts saat runtime |
| Autentikasi | Google OIDC authorization code + PKCE, scope hanya `openid email profile` | Identitas utama pasangan `(iss, sub)`, bukan email. Tidak meminta akses Sheets/Drive/Keep |
| Sesi | Tabel `sessions` di D1 (hanya hash token yang disimpan), cookie `HttpOnly; Secure; SameSite=Lax` | Konsisten dan bisa dicabut seketika; KV tidak dipakai untuk keputusan auth |
| State OAuth sementara | KV dengan TTL pendek (state, nonce, PKCE verifier) | Cocok untuk data sekali pakai yang kedaluwarsa |
| Aset dinamis | R2 hanya untuk arsip cadangan JSON terjadwal | Data utama tetap di D1; unduhan ekspor dibuat saat diminta |
| Pekerjaan latar | Cron Trigger memasukkan job ke Cloudflare Queue; consumer idempoten | Backup harian, pembersihan data kedaluwarsa, dan email undangan tidak memperlambat request |
| Undangan | Tautan privat sekali pakai, token acak di-hash di database, kedaluwarsa default 72 jam | Email undangan opsional lewat Email Routing/Email Workers bila memenuhi syarat; fallback-nya bagikan tautan |
| Offline | Baca data dari cache IndexedDB; antrean hanya untuk transaksi detail baru dan laporan ringkas baru dengan revisi dasar | Sesuai PRD §12; operasi sensitif (tujuan, koreksi saldo, revisi budget, impor, tutup/buka bulan, aset/kewajiban) wajib online |
| Nominal | Bilangan bulat Rupiah (`amount_rupiah INTEGER`), tanpa pecahan atau float | Rupiah MVP hanya satu mata uang, tanpa desimal |
| Zona waktu | Default ruang `Asia/Jakarta`, disimpan per ruang; periode `YYYY-MM` mengikuti zona waktu ruang | Timestamp disimpan UTC, tanggal kejadian disimpan `YYYY-MM-DD` |
| Bahasa | UI default Bahasa Indonesia, katalog i18n disiapkan | Tombol EN disembunyikan di produksi sampai seluruh terjemahan ditinjau (default keputusan #5 README mockup) |
| Deploy | Satu Worker `azbudget` dengan binding D1, KV, R2, Queue, Cron | Deploy produksi hanya setelah persetujuan rilis terpisah |
| Container / RealtimeKit / Workers AI | Tidak dipakai | Tidak ada kebutuhan pada MVP; menjaga biaya dan permukaan serangan tetap kecil |

Versi spesifik pustaka (TanStack Start, Hono, Drizzle, Wrangler) dipin di `package.json` saat Phase 0 dan dicek terhadap dokumentasi resmi versi tersebut sebelum dipakai. Pola custom server entry TanStack Start yang meneruskan `/api/*` ke Hono sudah merupakan pola resmi yang didukung di Cloudflare Workers, dan `D1.batch()` berjalan dalam satu transaksi SQLite. Keduanya tetap dibuktikan dengan test integrasi lokal sebelum dipakai luas.

### 2.2 Delta mockup yang perlu diperhatikan saat implementasi

Mockup v1 adalah acuan visual. Beberapa hal berikut adalah penyesuaian sadar antara mockup statis dan aplikasi nyata, bukan izin untuk mendesain ulang.

| Area | Kondisi di mockup | Target implementasi |
|---|---|---|
| State `rekening.html?v=incomplete` | Markup `data-v="default incomplete"` sudah ada di HTML, tetapi belum terdaftar di `src/screens.json`, sehingga belum punya screenshot khusus | Daftarkan sebagai baseline visual saat Phase 4, atau konfirmasi ke Leon bahwa state tersebut cukup memakai banner di state default |
| Tombol bahasa `ID / EN` | Tersedia sebagai pratinjau kesiapan struktur i18n | Disembunyikan di produksi sampai string EN lengkap dan ditinjau; katalog `id` dan `en` tetap disiapkan di kode |
| Kontrol demo (`statebar`, tag "Data contoh", peta layar) | Ada untuk keperluan pratinjau dan screenshot | Tidak ikut ke produksi. State nyata diturunkan dari data server dan kondisi sinkronisasi, bukan dari parameter `?v=` |
| Chip sinkronisasi | Copy simulasi seperti "Online · Simpan langsung" | Dipetakan ke status nyata PRD §12: Tersimpan di perangkat, Menunggu sinkronisasi, Tersinkron, Perlu login ulang, Perlu ditinjau |
| Copy open source/self-host | "Belum mengklaim E2EE; keputusan arsitektur & self-host masih usulan" | Repo sudah berlisensi MIT, jadi status open source faktual. Klaim self-host tetap menunggu keputusan pemilik; jangan menambah klaim baru tanpa keputusan |
| Logout dengan antrean | Simulasi pilihan sinkron / ekspor / hapus lokal | Implementasi nyata wajib mengosongkan cache akun asal sebelum akun lain login (AC-25) |
| Nama dan nominal contoh | Raka, Sinta, Bank Nusantara, dan angka ilustratif | Hanya untuk fixture test dan screenshot. Tidak pernah di-seed ke akun produksi |

### 2.3 Guardrail lingkup (tidak dibangun di MVP)

- Tidak ada sinkronisasi bank/e-wallet, mutasi otomatis, OCR, AI, bot WhatsApp, notifikasi push, atau harga pasar otomatis.
- Tidak ada anggota lebih dari dua, akun anak, rekening tersembunyi per anggota, atau pembagian tagihan kelompok.
- Tidak ada multi-mata uang, pembukuan usaha, atau sistem persetujuan budget bertingkat.
- Tidak ada impor otomatis spreadsheet lama. Pemindahan data dilakukan manual atau lewat backup JSON aplikasi.
- Tidak ada klaim E2EE, "bebas akses operator", atau keamanan teraudit tanpa bukti.

---

## 3. Arsitektur sistem

### 3.1 Diagram komponen

```mermaid
flowchart TB
    subgraph Client["Browser / HP (PWA)"]
        UI["TanStack Start UI (React) - CSS & markup dari mockup Leon"]
        SW["Service Worker - cache aset shell saja"]
        IDB["IndexedDB per user + household - cache, cursor sync, outbox"]
        UI --- IDB
        UI --> SW
    end

    subgraph CF["Cloudflare Worker azbudget"]
        SSR["TanStack Start SSR & route app"]
        API["Hono /api/* - auth, domain service, sync, export/import"]
        CRON["Cron Trigger + Queue consumer - backup, cleanup, email"]
        SSR --> API
    end

    subgraph Data["Penyimpanan & layanan"]
        D1[("D1 - data keuangan, sesi, audit, operation ledger")]
        KV["KV - state OAuth (TTL pendek)"]
        R2[("R2 - arsip backup JSON terjadwal")]
        Q["Queue - job async"]
        EMAIL["Email Routing / Email Workers - opsional"]
    end

    GOOGLE["Google OIDC - scope openid email profile"]

    UI -->|"HTTPS /api/* (no-store)"| API
    UI -.->|"Redirect login"| GOOGLE
    GOOGLE -.->|"callback"| API
    API <-->|"Query & batch atomik"| D1
    API <-->|"State OAuth"| KV
    CRON --> Q
    Q --> R2
    Q --> D1
    Q -.-> EMAIL
```

### 3.2 Keputusan arsitektur kunci

1. **Satu Worker, dua lapis yang tegas.**
   - TanStack Start menangani halaman, route, dan shell PWA.
   - Hono menangani seluruh `/api/*`, validasi Zod, otorisasi, dan pemanggilan service domain.
   - Mutasi bisnis tidak dibuat sebagai server function terpisah agar kontrak API hanya satu dan mudah diuji.

2. **Mesin uang murni dan deterministik (`src/domain`).**
   - Fungsi perhitungan ditulis sebagai TypeScript murni tanpa akses database atau `fetch`.
   - Client memakai fungsi yang sama hanya untuk pratinjau (mis. pratinjau selisih saat mengisi total ringkas).
   - Server menghitung ulang semuanya dari data tersimpan sebelum menulis; angka dari client tidak pernah dipercaya sebagai hasil akhir.

3. **Idempotensi dan anti-timpa-diam-diam.**
   - Setiap mutasi membawa `operation_id` (UUID buatan client) dan `base_revision` untuk entitas yang diubah.
   - Ledger `sync_operations` dengan primary key `(household_id, operation_id)` menyimpan hasil operasi. Pengiriman ulang mengembalikan hasil yang sama tanpa efek kedua.
   - Jika revisi server sudah berubah, server membalas `409 CONFLICT` beserta keadaan server. Tidak ada penimpa terakhir yang diam-diam menang. Untuk laporan ringkas, kedua versi ditampilkan berdampingan.

4. **Cakupan data per ruang keluarga di lapisan query.**
   - Setiap request terautentikasi berurutan: sesi valid, keanggotaan aktif, lalu `household_id` diambil dari keanggotaan (bukan dari body/URL).
   - Semua query membaca/menulis memakai `household_id` tersebut. ID milik ruang lain dibalas `404` agar tidak membocorkan keberadaan data.

5. **Periode dan waktu yang tidak ambigu.**
   - Tanggal kejadian disimpan sebagai `YYYY-MM-DD`. Periode budget ditentukan dari tanggal kejadian di zona waktu ruang keluarga.
   - `recorded_at` (waktu input) dan `condition_date` (tanggal kondisi dana) dipisah, sesuai FR-04.
   - Transaksi bertanggal masa depan berstatus `scheduled`, tidak pernah masuk agregat, dan otomatis berlaku saat tanggal lokal ruang sudah mencapai tanggal tersebut tanpa perlu job.

6. **Offline yang konservatif.**
   - Service Worker hanya menyimpan aset shell statis. Respons `/api/*` selalu `Cache-Control: no-store` dan tidak pernah masuk Cache Storage.
   - Data terstruktur untuk dibaca offline disimpan di IndexedDB yang dipartisi per `user_id` dan `household_id`.
   - Antrean offline hanya menerima dua jenis operasi: pembuatan transaksi detail baru dan pembuatan laporan ringkas baru. Edit/hapus transaksi, transfer yang menyentuh kantong terkunci, dan operasi sensitif lain wajib online.

7. **Privasi secara jujur.**
   - Semua anggota ruang melihat seluruh data ruang. Tidak ada enkripsi ujung-ke-ujung pada MVP; operator dengan akses database dapat membaca data, dan itu ditulis apa adanya di Pengaturan.
   - Log tidak memuat nominal, nama rekening, isi catatan, email, atau token.

### 3.3 Tanggung jawab layanan Cloudflare

| Layanan | Dipakai untuk | Tidak dipakai untuk |
|---|---|---|
| Workers | Menjalankan SSR, API Hono, handler Queue, dan scheduled | Menyimpan state di memori antar-request |
| D1 | Sumber kebenaran data keuangan, sesi, ledger operasi, audit, change log | Menyimpan file besar atau backup penuh harian |
| KV | State OAuth sementara (state, nonce, PKCE) dengan TTL | Sesi login, rate limit ketat, atau data keuangan (eventual consistency) |
| R2 | Arsip backup JSON per ruang hasil job terjadwal | Data operasional harian atau file yang diakses langsung publik |
| Queues + Cron | Backup harian, pembersihan undangan/sesi/ledger kedaluwarsa, pengiriman email undangan opsional | Sinkronisasi data pengguna real-time |
| Email Routing/Email Workers | Opsional: kirim tautan undangan ke alamat terverifikasi | Email transaksional wajib pada MVP (tautan privat tetap bisa dibagikan manual) |
| Containers | Tidak dipakai | Semua kebutuhan MVP cukup dengan Worker |

### 3.4 Struktur repo target

```text
azbudget/
├── LICENSE                          # MIT (sudah ada)
├── README.md                        # diperbarui di Phase 7 (dokumentasi nyata)
├── SECURITY.md / PRIVACY.md         # Phase 7, sebelum pilot
├── package.json / bun.lock / tsconfig.json
├── vite.config.ts                   # TanStack Start + Cloudflare Vite plugin
├── wrangler.jsonc                   # Worker, D1, KV, R2, Queue, Cron, vars
├── drizzle.config.ts
├── .dev.vars.example / .gitignore
├── .github/workflows/ci.yml
├── docs/
│   ├── DEV_PLAN_AzBudget.md         # dokumen ini
│   └── DESIGN_SOURCE.md             # provenance aset dari mockup Leon (tanggal salin, daftar file)
├── migrations/                      # SQL D1 berversi (0001_init.sql, ...)
├── public/
│   ├── manifest.webmanifest
│   ├── sw.js
│   ├── favicon.svg
│   ├── brand/                       # disalin dari mockup (icon, wordmark, lockup, stacked)
│   ├── icons/                       # ikon Lucide dari mockup
│   └── fonts/                       # Plus Jakarta Sans & JetBrains Mono woff2 (OFL)
├── src/
│   ├── server.ts                    # custom entry: /api/* -> Hono, sisanya TanStack Start; export queue/scheduled
│   ├── domain/                      # mesin aturan uang murni (dipakai server; preview di client)
│   │   ├── money.ts, period.ts, errors.ts
│   │   ├── budget.ts, summary.ts, pocket.ts
│   │   ├── ledger.ts, goals.ts, assets.ts, networth.ts
│   ├── shared/                      # Zod schema, tipe API, batas validasi, format, katalog i18n
│   ├── server/
│   │   ├── app.ts                   # Hono app, middleware CSP/no-store/CSRF/rate-limit
│   │   ├── auth/                    # oidc.ts, session.ts, invitations.ts
│   │   ├── db/                      # schema.ts, client.ts, query helpers ber-scope household
│   │   ├── routes/                  # auth, households, periods, items, reports, events, accounts, goals, assets, sync, export-import
│   │   ├── services/                # orkestrasi transaksi D1 per use case
│   │   └── jobs/                    # backup.ts, cleanup.ts, email.ts
│   ├── routes/                      # route TanStack (file-based)
│   ├── components/                  # layout, ui, budget, catat, tujuan, rekening, review, sync, settings, onboarding
│   ├── lib/                         # api.ts, sync.ts, idb.ts, outbox.ts, query.ts, theme.ts, i18n.ts
│   └── styles/                      # tokens.css, components.css, app.css dari mockup (tanpa redesain)
├── tests/
│   ├── unit/                        # domain uang, schema, format, i18n
│   ├── worker/                      # integrasi Hono + D1 (Vitest pool Workers)
│   └── fixtures/                    # dataset ilustratif S-01 s.d. S-06, AC-01 s.d. AC-30
└── e2e/                             # Playwright: alur utama, offline, visual 390/1440, a11y
```

---

## 4. Model data dan aturan uang

### 4.1 Prinsip penyimpanan

- Semua tabel keuangan memiliki `household_id` dan seluruh query wajib memakainya.
- Nominal disimpan sebagai `INTEGER` Rupiah. Aplikasi menolak nilai bukan bilangan bulat atau di luar batas.
- Mutasi keuangan memakai ID UUID yang dibuat client (aman untuk retry), kolom `revision` untuk pemeriksaan optimistis, dan kolom waktu dari server.
- Data keuangan yang menjadi bukti (laporan ringkas, revisi budget, alokasi tujuan, audit) bersifat append-only atau versi baru. Koreksi tidak menimpa baris lama tanpa jejak.
- Operasi multi-tabel dijalankan dalam satu `db.batch()` D1 agar utuh atau batal seluruhnya.

### 4.2 Tabel D1

| Grup | Tabel | Kolom utama | Constraint / catatan |
|---|---|---|---|
| Identitas | `users` | `id`, `oidc_issuer`, `oidc_sub`, `email`, `name`, `avatar_url`, `locale`, `theme`, `created_at`, `updated_at`, `deleted_at` | `UNIQUE(oidc_issuer, oidc_sub)`; identitas bukan email |
| Identitas | `sessions` | `id_hash` PK, `user_id`, `created_at`, `expires_at`, `last_seen_at`, `revoked_at`, `ua_hash` | Hanya hash token disimpan; dicabut saat logout/hapus akun |
| Ruang | `households` | `id`, `name`, `timezone` default `Asia/Jakarta`, `currency` default `IDR`, `created_by`, `created_at`, `updated_at`, `deleted_at` | Satu mata uang; zona waktu per ruang |
| Ruang | `household_members` | `household_id`, `user_id`, `role` (`owner`/`member`), `status` (`active`/`left`/`removed`), `joined_at`, `left_at` | PK gabungan; partial unique index: satu keanggotaan aktif per user; maksimal 2 aktif per ruang dicek di transaksi |
| Ruang | `invitations` | `id`, `household_id`, `token_hash` UNIQUE, `email` opsional, `created_by`, `expires_at`, `accepted_at`, `accepted_by`, `revoked_at`, `created_at` | Sekali pakai; pencabutan menghentikan akses pada request berikutnya |
| Budget | `budget_periods` | `id`, `household_id`, `month` (`YYYY-MM`), `status` (`draft`/`active`/`closed`), `closed_at`, `closed_by`, `close_completeness`, `reopen_count`, `revision`, `created_at`, `updated_at` | `UNIQUE(household_id, month)` |
| Budget | `budget_items` | `id`, `household_id`, `period_id`, `name`, `kind` (`expense`/`allowance`/`goal_deposit`), `owner_user_id`, `planned_amount`, `note`, `mode` (`detail`/`summary_total`/`summary_pocket`), `pocket_account_id`, `goal_id`, `sort_order`, `revision`, `report_revision`, `created_at`, `updated_at` | Mode hanya untuk pos pemakaian; `goal_deposit` merujuk `goal_id`; satu kantong hanya untuk satu pos ringkas aktif per periode |
| Budget | `budget_revisions` | `id`, `household_id`, `item_id`, `before_amount`, `after_amount`, `reason`, `created_by`, `created_at`, `operation_id` | Append-only; menambah budget berjalan tanpa menghapus jejak rencana awal |
| Budget | `funding_records` | `id`, `household_id`, `period_id`, `item_id`, `amount`, `source_type` (`account_transfer`/`new_income`/`external_unreconciled`), `source_account_id`, `source_event_id`, `occurred_on`, `note`, `created_by`, `created_at`, `operation_id` | Tidak mengubah `planned_amount` atau revisi budget; transfer sumber tidak dihitung belanja |
| Ringkas | `summary_reports` | `id`, `household_id`, `period_id`, `item_id`, `method` (`total`/`pocket`), `reported_total`, `reported_remaining`, `condition_date`, `note`, `status` (`active`/`superseded`/`needs_review`), `computed_realization`, `applied_account_delta`, `base_report_id`, `revision`, `created_by`, `created_at`, `superseded_at` | Versi baru per laporan; snapshot lama tidak dijumlahkan; delta kantong diterapkan sekali dan bisa dibalik |
| Rekening | `accounts` | `id`, `household_id`, `name`, `type` (`bank`/`ewallet`/`cash`/`pocket`), `owner_user_id` (null = bersama), `opening_balance`, `opening_date`, `cached_balance`, `last_checked_at`, `status` (`active`/`archived`), `archived_at`, `sort_order`, `revision`, `created_at`, `updated_at` | Saldo awal bukan pemasukan; arsip ditolak bila masih menopang tujuan atau punya saldo belum dipindahkan |
| Rekening | `financial_events` | `id`, `household_id`, `period_id`, `kind` (`income`/`expense`/`transfer`/`refund`/`adjustment`/`asset_purchase`/`liability_borrow`/`liability_payment`/`goal_use`), `occurred_on`, `description`, `note`, `budget_item_id`, `refund_of_event_id`, `goal_id`, `status` (`posted`/`scheduled`/`void`), `created_by`, `created_at`, `updated_at`, `revision`, `operation_id` | Transfer selalu satu event; refund merujuk transaksi asal; event `void` tetap tersimpan untuk audit |
| Rekening | `event_entries` | `id`, `event_id`, `household_id`, `account_id`, `asset_id`, `liability_id`, `delta_amount` | Tepat satu target per baris; `delta_amount` bertanda (positif menambah nilai, negatif mengurangi); transfer wajib berjumlah nol |
| Rekening | `account_reconciliations` | `id`, `household_id`, `account_id`, `checked_on`, `recorded_balance`, `actual_balance`, `difference`, `adjustment_event_id`, `note`, `created_by`, `created_at`, `operation_id` | Selisih ditampilkan sebelum koreksi; koreksi berupa event penyesuaian atau pengeluaran/pemasukan berpos |
| Tujuan | `goals` | `id`, `household_id`, `name`, `target_amount` (opsional), `target_date` (opsional), `owner_user_id`, `note`, `status` (`active`/`completed`/`archived`), `completed_at`, `revision`, `created_at`, `updated_at` | Tanpa target, persentase progres disembunyikan |
| Tujuan | `goal_allocations` | `id`, `household_id`, `goal_id`, `account_id`, `amount`, `status` (`active`/`released`/`used`), `created_by`, `created_at`, `released_at`, `operation_id`, `revision` | Jumlah alokasi aktif per rekening tidak boleh melebihi saldo tersedia; dicek atomik |
| Tujuan | `goal_allocation_events` | `id`, `household_id`, `goal_id`, `allocation_id`, `account_id`, `kind` (`allocate`/`release`/`use`/`transfer_in`/`transfer_out`), `amount`, `event_id`, `note`, `created_by`, `created_at` | Ledger histori; `use` membuat pengeluaran terkait tepat satu kali; `release` bukan pengeluaran |
| Aset | `assets`, `asset_valuations` | Aset: `id`, `household_id`, `name`, `category`, `owner_user_id`, `note`, `status`, `revision`, timestamps. Valuasi: `id`, `asset_id`, `household_id`, `value`, `valued_on`, `note`, `created_by`, `created_at` | Perubahan nilai tidak menyentuh kas; pembelian aset = kas turun + aset naik dalam satu batch |
| Kewajiban | `liabilities`, `liability_snapshots` | Kewajiban: `id`, `household_id`, `name`, `note`, `status`, `revision`, timestamps. Snapshot: `id`, `liability_id`, `household_id`, `balance`, `valued_on`, `note`, `created_by`, `created_at` | Pinjaman baru = kas naik + kewajiban naik; bayar pokok = kas turun + kewajiban turun; bunga/biaya = pengeluaran terpisah |
| Review | `monthly_reviews` | `id`, `household_id`, `period_id` UNIQUE, `checklist_json`, `note`, `completeness`, `created_by`, `updated_at`, `revision` | Checklist 7 langkah; menutup dengan data belum lengkap butuh konfirmasi eksplisit |
| Review | `review_acknowledgements` | `period_id`, `user_id`, `review_revision`, `acknowledged_at` | PK gabungan; dianjurkan, tidak memblokir penutupan |
| Infra | `sync_operations` | `household_id`, `operation_id`, `user_id`, `entity_type`, `entity_id`, `result_revision`, `response_json`, `created_at` | PK `(household_id, operation_id)`; idempotensi retry |
| Infra | `change_log` | `seq` INTEGER PK AUTOINCREMENT, `household_id`, `entity_type`, `entity_id`, `revision`, `deleted`, `changed_at` | Index `(household_id, seq)` untuk tarik delta; cursor kedaluwarsa memicu full resync |
| Infra | `audit_events` | `id`, `household_id`, `actor_user_id`, `action`, `entity_type`, `entity_id`, `before_json`, `after_json`, `created_at`, `operation_id` | Append-only; dibaca untuk riwayat perubahan, tanpa leaderboard |

### 4.3 Penyimpanan lokal (IndexedDB)

Nama database: `azbudget:u:<user_id>:h:<household_id>`. Tidak ada data akun/ruang lain di database yang sama.

| Object store | Isi | Kapan dihapus |
|---|---|---|
| `meta` | `cursor_seq`, `last_synced_at`, `household_timezone`, `schema_version` | Saat logout selesai atau akun berganti |
| `periods`, `items`, `reports` | Snapshot data budget dan laporan ringkas terakhir yang tersinkron | Saat logout selesai atau akun berganti |
| `accounts`, `events`, `goals`, `assets`, `liabilities` | Data untuk baca offline dan layar Riwayat | Saat logout selesai atau akun berganti |
| `outbox` | Operasi tertunda: transaksi detail baru, laporan ringkas baru. Berisi `operation_id`, `base_revision`, payload, waktu antre | Setelah server mengonfirmasi, atau setelah pengguna memilih hapus lokal dengan konfirmasi |
| `conflicts` | Operasi yang ditolak karena konflik revisi beserta versi server saat itu | Setelah pengguna menyelesaikan atau membuang draf dengan konfirmasi |

Aturan tambahan: `BroadcastChannel` menyebarkan sinyal logout, pembersihan cache, dan perubahan outbox ke semua tab. Saat pengguna lain login di perangkat yang sama, seluruh database milik akun sebelumnya dihapus sebelum data akun baru dimuat.

### 4.4 Invarian uang wajib

Semua rumus di bawah berasal dari PRD §10 dan menjadi dasar unit test Phase 1. Implementasi tidak boleh menyimpang tanpa memperbarui PRD dan test sekaligus.

1. **Budget:** `budget_berjalan = rencana_awal + jumlah_revisi`; `selisih_awal = rencana_awal - realisasi`; `selisih_berjalan = budget_berjalan - realisasi`. Tambahan pendanaan tidak mengubah keduanya.
2. **Mode detail:** `realisasi = pengeluaran_valid - pengembalian_belanja_valid` untuk pos dan periode tersebut. Transfer antar-rekening keluarga tidak menambah realisasi; biaya transfer dicatat sebagai pengeluaran terpisah.
3. **Mode ringkas total:** laporan aktif adalah total pemakaian kumulatif (`reported_total`), bukan penambahan. Laporan 600 ribu lalu 850 ribu menghasilkan realisasi 850 ribu. Koreksi menurun diizinkan dengan jejak versi. Laporan ini tidak mengubah saldo rekening campuran.
4. **Mode ringkas kantong:** `realisasi = saldo_awal_kantong + dana_masuk_kantong - dana_keluar_nonbelanja - sisa_dana_akhir`. Hasil negatif memblokir penyimpanan, bukan diubah diam-diam menjadi nol. Saldo awal, mutasi, dan snapshot akhir memakai batas waktu yang sama.
5. **Penautan kantong ke rekening:** laporan kantong hanya menerapkan selisih terhadap laporan sebelumnya (`applied_account_delta`). Koreksi laporan membalik delta lama lalu menerapkan delta baru, tepat sekali. Rekening kantong tidak boleh menerima pengeluaran detail pada periode yang sama, dan tidak boleh dipakai sebagai rekening campuran detail pada periode yang sama.
6. **Satu sumber realisasi:** satu pos dalam satu periode hanya punya satu mode aktif dan satu metode input ringkas. Setelah ada catatan, pergantian mode ditunda ke bulan berikutnya. Total gabungan harus diberi label "Termasuk pemakaian yang dilaporkan".
7. **Tujuan:** alokasi hanya menandai dana yang sudah ada di rekening. Jumlah alokasi aktif per rekening tidak boleh melebihi saldo tersedia. Rencana setoran tidak menambah progres. Progres = total alokasi aktif / target (jika target ada). Pemakaian dana mengurangi alokasi dan mencatat pengeluaran terkait satu kali; pelepasan alokasi tanpa belanja bukan pengeluaran.
8. **Kekayaan bersih:** `saldo rekening + aset manual - kewajiban`, dengan tanggal dan penanda kelengkapan. Dana tujuan tidak ditambahkan lagi ke total aset. Perubahan penilaian aset tidak menyentuh kas. Pembelian aset memindahkan kas ke aset. Pinjaman menambah kas dan kewajiban. Pembayaran pokok mengurangi kas dan kewajiban; bunga/biaya menjadi pengeluaran.
9. **Periode dan kelengkapan:** periode tertutup menolak perubahan. Transaksi bertanggal masa depan berstatus `scheduled` dan tidak dihitung. Pos belum dilaporkan berbeda dari nol. Ambang "Perlu diperbarui" 7 hari dihitung dari waktu input laporan, dan snapshot lama yang terdampak mutasi mundur ditandai `needs_review`.

### 4.5 Batas validasi awal

| Data | Batas usulan | Catatan |
|---|---|---|
| Nominal per transaksi/item/revisi/pendanaan | `1` s.d. `999.999.999.999` Rupiah (bilangan bulat) | Nol ditolak untuk nilai yang wajib positif; penyesuaian saldo boleh negatif terjadwal sebagai `delta_amount` |
| Nama ruang, pos, rekening, tujuan, aset, kewajiban | 1 s.d. 80 karakter | Di-trim; karakter kontrol ditolak |
| Catatan/deskripsi/alasan | 0 s.d. 500 karakter | Plain text, tanpa HTML |
| Zona waktu | Nama zona IANA valid | Default `Asia/Jakarta` |
| Bulan periode | `YYYY-MM` valid | Maksimal satu periode per bulan per ruang |
| File impor JSON | Maksimal 10 MiB | Divalidasi skema, referensi, dan ukuran sebelum commit |
| Jumlah operasi per `sync/push` | Maksimal 50 operasi | Sisanya dikirim batch berikutnya |
| Sesi login | 30 hari sejak aktivitas terakhir, diperpanjang saat dipakai | Bisa dicabut seketika |
| Undangan | Kedaluwarsa 72 jam, sekali pakai | Dapat dicabut pembuat ruang |

---

## 5. Kontrak API dan alur kritis

### 5.1 Konvensi umum

- Format: JSON UTF-8, semua respons API memakai `Cache-Control: no-store`.
- Autentikasi: cookie sesi `HttpOnly; Secure; SameSite=Lax`. Mutasi juga memeriksa header `Origin` dan memakai header custom `X-AzBudget-Client: web`.
- Bentuk error: `{ "error": { "code": "KODE", "message": "pesan untuk log", "details": {} } }`. Client menampilkan copy Bahasa Indonesia berdasarkan `code`, bukan memantulkan pesan server mentah ke layar.
- Kode error utama: `VALIDATION_ERROR` (422), `UNAUTHENTICATED` (401), `SESSION_EXPIRED` (401), `FORBIDDEN` (403), `NOT_FOUND` (404), `CONFLICT` (409, membawa state server), `PERIOD_CLOSED` (409), `MODE_LOCKED` (409), `NEGATIVE_REALIZATION` (422), `INSUFFICIENT_BALANCE` (409), `INVITE_EXPIRED` / `INVITE_USED` / `INVITE_REVOKED` (410), `HOUSEHOLD_FULL` (409), `RATE_LIMITED` (429).
- Mutasi membuat sumber daya atau mengubah entitas menerima `operation_id`. Perubahan entitas juga menerima `base_revision`. Operasi yang sudah pernah diproses mengembalikan status dan body yang sama persis.

### 5.2 Endpoint utama (Hono)

| Area | Endpoint | Catatan |
|---|---|---|
| Auth | `GET /api/auth/google`, `GET /api/auth/callback`, `POST /api/auth/logout`, `GET /api/auth/me` | OIDC scope minimal; callback memvalidasi state, nonce, PKCE, issuer, audience, tanda tangan, dan masa berlaku |
| Ruang | `POST /api/households`, `GET /api/households/current`, `PATCH /api/households/current` | Buat ruang, baca profil ruang, ubah nama/zona waktu |
| Undangan | `POST /api/invitations`, `GET /api/invitations`, `DELETE /api/invitations/:id`, `GET /api/invitations/:token/preview`, `POST /api/invitations/:token/accept` | Preview hanya menampilkan nama ruang dan status; data keuangan baru terbuka setelah diterima sah |
| Keanggotaan | `POST /api/households/leave`, `DELETE /api/households/current` | Hapus ruang hanya oleh owner dengan konfirmasi nama ruang dan kesempatan ekspor |
| Budget | `GET /api/periods`, `GET /api/periods/:month`, `POST /api/periods/:month/items`, `PATCH /api/items/:id`, `DELETE /api/items/:id`, `POST /api/items/:id/revisions`, `POST /api/items/:id/funding`, `POST /api/periods/:month/copy-from/:sourceMonth` | Salin bulan sebelumnya hanya struktur dan rencana; realisasi, status, dan laporan tidak ikut; mode disalin sebagai saran awal yang masih bebas diubah sebelum ada catatan |
| Laporan ringkas | `GET /api/items/:id/reports`, `POST /api/items/:id/reports` | Setiap simpan membuat versi laporan baru dengan `base_report_id` dan `report_revision`; koreksi = versi baru, bukan timpa |
| Transaksi | `GET /api/events`, `POST /api/events`, `PATCH /api/events/:id`, `DELETE /api/events/:id` | `POST` menerima `kind` dan `entries`; transfer wajib dua sisi; hapus = `void` dengan audit dan pembalikan dampak |
| Rekening | `GET/POST /api/accounts`, `PATCH /api/accounts/:id`, `POST /api/accounts/:id/reconcile`, `POST /api/accounts/:id/archive` | Rekonsiliasi mengembalikan perbandingan saldo sebelum koreksi; arsip ditolak jika aturan FR-05 belum terpenuhi |
| Tujuan | `GET/POST /api/goals`, `PATCH /api/goals/:id`, `POST /api/goals/:id/allocations`, `POST /api/goals/:id/allocations/:allocationId/release`, `POST /api/goals/:id/use`, `POST /api/goals/:id/complete` | Pemeriksaan saldo tersedia dilakukan atomik di D1 |
| Aset & kewajiban | `GET/POST /api/assets`, `POST /api/assets/:id/valuations`, `POST /api/assets/purchase`, `GET/POST /api/liabilities`, `POST /api/liabilities/borrow`, `POST /api/liabilities/:id/payments` | Pembelian, pinjaman, dan pembayaran membuat event terkait dalam batch yang sama |
| Review | `POST /api/periods/:month/review`, `POST /api/periods/:month/acknowledge`, `POST /api/periods/:month/close`, `POST /api/periods/:month/reopen` | Tutup/buka ulang online saja, dengan audit |
| Sinkronisasi | `GET /api/sync/pull?since=<seq>`, `POST /api/sync/push` | Pull mengembalikan delta + cursor atau `require_full_resync`; push hanya menerima tipe operasi yang boleh offline |
| Ekspor/Impor | `GET /api/export?format=json`, `GET /api/export?format=csv`, `POST /api/import/preview`, `POST /api/import/commit` | Preview menghasilkan `import_token` sekali pakai (TTL 15 menit); commit hanya ke ruang baru yang kosong dan utuh atau batal |
| Kesehatan | `GET /api/health` | Tanpa data sensitif |

### 5.3 Alur kritis

**A. Idempotensi, revisi, dan konflik**

```text
Client menyimpan -> buat operation_id (sekali, dipakai ulang untuk retry)
  -> kirim payload + operation_id + base_revision
Server:
  1. Cek sync_operations(household_id, operation_id). Ada? kembalikan respons tersimpan, selesai.
  2. Validasi Zod, keanggotaan, status periode, dan aturan domain.
  3. Jalankan batch D1: cek revision = base_revision, tulis perubahan,
     tulis audit_events, change_log, dan sync_operations dalam satu transaksi.
  4. Jika revision tidak cocok: tidak ada yang ditulis, balas 409 CONFLICT + state server.
```

**B. Laporan ringkas kantong dan koreksinya**

1. Sebelum menyimpan, server menghitung ulang realisasi dari saldo awal kantong, dana masuk, dana keluar nonbelanja, dan `reported_remaining`. Jika negatif, tolak dengan `NEGATIVE_REALIZATION`.
2. Dalam satu batch D1: tandai laporan aktif sebelumnya `superseded`, simpan laporan baru sebagai `active`, hitung `delta = realisasi_baru - realisasi_aktif_lama`, catat `applied_account_delta`, buat event penyesuaian pada rekening kantong bila delta bukan nol, lalu perbarui `cached_balance` rekening.
3. Koreksi laporan lama tidak mengubah baris lama. Laporan pengganti dihitung dengan membalik delta laporan sebelumnya lalu menerapkan delta baru, sehingga dampak saldo terjadi tepat sekali (AC-26).
4. Mutasi mundur pada kantong yang tanggalnya lebih awal dari snapshot aktif menandai snapshot `needs_review` tanpa mengubah hasil diam-diam (AC-27).

**C. Sinkronisasi offline (foreground, tanpa realtime permanen)**

```mermaid
sequenceDiagram
    participant U as Pengguna di HP
    participant APP as App + IndexedDB
    participant API as Hono API + D1

    U->>APP: Simpan transaksi detail baru saat offline
    APP->>APP: Tulis ke outbox (operation_id, payload) + tandai saldo sementara
    U->>APP: Koneksi kembali / app fokus
    APP->>API: GET /api/sync/pull?since=cursor
    API-->>APP: Perubahan delta + cursor (atau require_full_resync)
    APP->>API: POST /api/sync/push (batch operasi outbox)
    loop Tiap operasi
        alt operation_id sudah pernah diproses
            API-->>APP: Hasil tersimpan (tidak ada efek kedua)
        else revision cocok
            API-->>APP: 200 + revisi baru, operasi keluar dari outbox
        else revision bentrok
            API-->>APP: 409 + state server, operasi pindah ke conflicts
        end
    end
    APP->>U: Status akhir: Tersinkron, atau Perlu ditinjau dengan pilihan sampingan
```

**D. Operasi atomik yang wajib diuji khusus**

- Transfer antar-rekening: dua `event_entries` dalam satu batch, jumlah delta nol.
- Alokasi tujuan: pemeriksaan `sum(alokasi aktif) + amount <= saldo tersedia` dan penulisan dalam transaksi yang sama; dua request bersamaan hanya boleh meloloskan satu bila sisa dana tidak cukup (AC-17).
- Impor cadangan: seluruh tabel diisi dalam satu batch; kegagalan validasi atau constraint membatalkan semuanya (AC-29).
- Tutup dan buka ulang bulan: status periode, kelengkapan, dan audit ditulis bersamaan.

---

## 6. Pemetaan UI dari mockup Leon

Basis desain disalin apa adanya dari `azbudget-mockup`: `src/brand.json` menjadi acuan token warna terang/gelap, `src/tokens.css`, `src/components.css`, `src/app.css`, `brand/*`, `icons/*`, `fonts/*`, `src/partials/*`, dan markup `src/pages/*.html`. File sumber mockup tidak diubah; salinan aset dicatat di `docs/DESIGN_SOURCE.md` beserta tanggal dan checksum.

| Layar mockup | State mockup | Route target | Catatan implementasi |
|---|---|---|---|
| `landing.html` | default | `/` | Publik. Jika sesi aktif, arahkan ke `/ringkasan`. Copy mengikuti mockup, tanpa klaim yang belum diputuskan |
| `auth.html` | `redirect`, `invite`, `expired`, `revoked` | `/auth/callback`, `/undangan/:token`, `/sesi-berakhir`, `/akses-dicabut` | State `expired` melindungi draf lokal akun asal; state `revoked` menjelaskan pencabutan akses |
| `onboarding.html` | `step1` s.d. `step4` | `/onboarding/1` s.d. `/onboarding/4` | Step 1 buat ruang + undang pasangan (opsional), step 2 rekening + saldo awal bertanggal, step 3 budget + mode per pos, step 4 tujuan (boleh dilewati) |
| `ringkasan.html` | `default`, `incomplete`, `offline`, `sync-error`, `conflict` | `/ringkasan` | State diturunkan dari data: kelengkapan, status sinkron, konflik. Banner kelengkapan selalu di atas total |
| `budget.html` | `empty`, `unfunded`, `over`, `add-funding`, `default`, `review`, `close-confirm`, `closed` | `/budget`, `/budget/review` (atau dialog di route yang sama) | Modal `add-funding`, `close-confirm` menjadi dialog terkontrol; bulan dipilih lewat query `?bulan=YYYY-MM` |
| `catat.html` | `default`, `transfer`, `ringkas-total`, `ringkas-sisa`, `ringkas-negatif`, `offline`, `conflict` | `/catat`, `/catat/transfer`, `/catat/ringkas/:itemId`, `/catat/konflik/:operationId` | Metode ringkas mengikuti mode pos; `ringkas-negatif` adalah state blokir, bukan angka yang boleh disimpan |
| `tujuan.html` | `default`, `empty`, `allocate`, `shortfall` | `/tujuan` | Form alokasi memilih rekening sumber; peringatan kekurangan dukungan saldo memakai data nyata |
| `rekening.html` | `default`, `incomplete`, `reconcile`, `asset-form`, `archive-blocked` | `/rekening` | Form aset/kewajiban memakai dialog; arsip rekening ditolak dengan penjelasan bila masih terkait tujuan |
| `pengaturan.html` | `default`, `backup`, `import-preview`, `import-error`, `logout-pending`, `delete-space` | `/pengaturan` | Ekspor JSON/CSV, impor dengan pratinjau, logout dengan antrean, hapus ruang dengan konfirmasi eksplisit |
| `brand/sheet.html` | lembar brand | Tidak menjadi route | Sumber aset SVG dan palet; tidak ikut bundle aplikasi |

**Cara porting UI tanpa design drift:**

1. Pindahkan token dan CSS mockup apa adanya ke `src/styles/`. Uji kontras WCAG AA yang sudah ada di `build.py --strict` dijadikan test otomatis di repo.
2. Pecah markup mockup menjadi komponen React per bagian (AppShell, kartu ringkasan, form transaksi, dialog, banner, chip status) tanpa mengganti nama kelas atau nilai token.
3. Ganti teks contoh dan angka statis dengan data nyata dari TanStack Query. State kosong/error/offline/konflik dihubungkan ke kondisi nyata.
4. Untuk QA visual, siapkan fixture data ilustratif yang menghasilkan tampilan setara screenshot mockup di 390 px dan 1440 px, mode terang dan gelap. Selisih visual terhadap mockup harus dijelaskan dan disetujui, bukan diterima diam-diam.
5. Aksesibilitas: skip link, fokus terlihat, `aria-current`, dialog `role="dialog"` dengan focus trap, tombol minimal 46 px di tab bawah HP, `prefers-reduced-motion`, dan status tidak bergantung pada warna saja.

---

## 7. Roadmap implementasi bertahap (Phase 0-7)

Setiap phase berakhir dengan pemeriksaan, commit, dan push. Phase berikutnya dimulai setelah kriteria selesai terpenuhi.

| Phase | Fokus | Ukuran | Bergantung pada | Gerbang |
|---|---|---|---|---|
| 0 | Fondasi repo & basis desain Leon | Kecil-Sedang | `go` | Shell cocok dengan mockup, CI hijau |
| 1 | Mesin aturan uang & skema D1 | Sedang | Phase 0 | Semua test AC uang lulus |
| 2 | Auth, ruang keluarga, undangan, onboarding | Sedang | Phase 1 | AC-01, AC-02 lulus |
| 3 | Budget, pendanaan, catat detail/ringkas, riwayat | Besar | Phase 2 | AC-03 s.d. AC-14 lulus |
| 4 | Rekening, tujuan, aset/kewajiban, ringkasan | Besar | Phase 3 | AC-15 s.d. AC-21 lulus |
| 5 | Review bulanan, tutup/buka ulang, audit | Sedang | Phase 3, 4 | AC-22, AC-23 lulus |
| 6 | PWA, offline, konflik, ekspor/impor, cadangan | Besar | Phase 5 | AC-24 s.d. AC-29 lulus |
| 7 | Hardening, pilot 2 siklus, dokumentasi | Sedang | Phase 6 | AC-30 lulus, temuan pilot selesai |

### Phase 0 - Fondasi repo dan basis desain Leon

**Tujuan:** kerangka aplikasi berjalan lokal dengan identitas visual mockup dan pipeline mutu siap.

**Pekerjaan:**
1. Inisialisasi proyek Bun + TanStack Start + React + TypeScript strict, Hono di `/api/*` melalui custom server entry, dan Wrangler untuk lingkungan lokal.
2. Konfigurasi binding D1, KV, R2, Queue, dan Cron di `wrangler.jsonc`; siapkan `.dev.vars.example` tanpa nilai rahasia; pasang Drizzle dan folder `migrations/`.
3. Salin basis desain dari mockup Leon ke repo (`tokens.css`, `components.css`, `app.css`, brand, ikon, font woff2 OFL). Catat provenance di `docs/DESIGN_SOURCE.md`.
4. Port AppShell: sidebar desktop 248 px, top bar dan bottom tab bar 5 slot di HP, tema Terang/Gelap/Sistem, toast, modal, skip link. Tampilkan halaman contoh dengan data ilustratif.
5. Pasang CI GitHub Actions: lint, typecheck, unit test, build, dan smoke test Playwright.
6. Verifikasi API versi terpin terhadap dokumentasi resmi: custom server entry TanStack Start di Cloudflare, Queue/Cron handler, D1 binding.

**Selesai bila:**
- `bun run dev` menampilkan shell yang cocok dengan `ringkasan.html` pada 1440 px dan 390 px, terang dan gelap.
- Pemeriksaan kontras token lulus; CI hijau; build Worker berhasil.
- Belum ada logika bisnis atau data pengguna yang ditulis.

### Phase 1 - Mesin aturan uang dan skema D1 (gerbang kritis)

**Tujuan:** membuktikan seluruh aturan uang PRD §10 di lapisan murni dan database sebelum UI dibangun.

**Pekerjaan:**
1. Tulis schema Zod, konstanta batas, kode error, dan helper format Rupiah Indonesia.
2. Implementasi `src/domain`: perhitungan budget dan revisi, realisasi detail (termasuk refund), ringkas total, inferensi kantong dan blokir negatif, penerapan/pembalikan delta kantong, transfer dua sisi, alokasi tujuan, kekayaan bersih, event aset/kewajiban, aturan periode tertutup dan transaksi masa depan.
3. Tulis migrasi `0001_init.sql` untuk seluruh tabel, index, dan constraint di §4.2; helper query yang selalu ber-scope `household_id`.
4. Implementasi service transaksi D1 untuk operasi atomik inti (transfer, laporan kantong, alokasi tujuan, pembelian aset, pinjaman, impor) memakai `batch()`.
5. Siapkan dataset fixture ilustratif (S-01 s.d. S-06 dan skenario AC) dan test unit, property test, serta test integrasi D1.

**Selesai bila:**
- Test unit dan integrasi untuk AC-04 s.d. AC-21, AC-26, dan AC-27 lulus, termasuk uji dua request alokasi bersamaan (AC-17).
- Retry operasi dengan `operation_id` yang sama tidak menggandakan efek.
- Belum ada UI yang terhubung; hasil phase ini menjadi kontrak bagi phase berikutnya.

### Phase 2 - Akun, ruang keluarga, undangan, dan onboarding

**Tujuan:** dua akun berbeda dapat masuk ke satu ruang keluarga dengan aman dan menyelesaikan onboarding.

**Pekerjaan:**
1. Implementasi Google OIDC: redirect, callback, validasi state/nonce/PKCE/issuer/audience/signature, upsert user berdasarkan `(iss, sub)`, dan sesi cookie di D1.
2. Middleware: CSRF/Origin check, rate limit endpoint auth dan undangan, header keamanan, `Cache-Control: no-store` untuk API.
3. Endpoint dan UI undangan: buat, daftar, cabut, pratinjau, terima sekali pakai dengan kedaluwarsa; pembuat ruang (owner) mengelola undangan; maksimal dua anggota aktif; satu ruang aktif per akun.
4. Port layar `landing.html`, `auth.html`, dan `onboarding.html` dengan data nyata: buat ruang + undang pasangan opsional, rekening dan saldo awal bertanggal, budget awal dan mode per pos, tujuan awal yang dapat dilewati.
5. Halaman Pengaturan versi dasar (profil, anggota, zona waktu) dan endpoint `GET /api/auth/me`.

**Selesai bila:**
- AC-01 dan AC-02 lulus: akun kedua bisa mengakses ruang setelah menerima undangan; pengguna luar mendapat 404 untuk ID ruang/transaksi yang diketahui.
- Undangan kedaluwarsa, sudah dipakai, dan dicabut ditolak dengan pesan yang jelas.
- Onboarding menghasilkan ruang nyata tanpa data contoh.

### Phase 3 - Budget, pendanaan, pencatatan detail dan ringkas, riwayat

**Tujuan:** alur inti pencatatan uang berjalan penuh di UI dan API.

**Pekerjaan:**
1. Periode bulanan dan pos budget: buat, ubah, hapus (dengan aturan), salin bulan sebelumnya (struktur dan rencana saja), revisi dengan riwayat, serta peringatan rencana belum seimbang/belum didanai.
2. Pendanaan: transfer rekening, pemasukan baru, atau dana di luar rekening tercatat; tidak mengubah budget; sumber dan referensi mutasi tersimpan.
3. Transaksi detail: pemasukan, pengeluaran, transfer, pengembalian belanja, penyesuaian; tanggal masa depan menjadi `scheduled`; edit/hapus memakai konfirmasi dan audit; tanggal lintas bulan diblokir bila salah satu bulan tertutup.
4. Laporan ringkas: form total kumulatif dan sisa dana kantong, pratinjau hasil, tanggal kondisi wajib, waktu input tersimpan, label "Belum dilaporkan", "Perlu diperbarui" lebih dari 7 hari, blokir realisasi negatif, kunci mode setelah ada catatan.
5. Port layar `budget.html`, `catat.html`, modal `add-funding`, dan halaman Riwayat dengan filter periode/rekening/pos/pencatat.
6. Test E2E skenario S-01 s.d. S-06 dan seluruh AC Phase 3, termasuk pengiriman ulang laporan ringkas (AC-11).

**Selesai bila:**
- AC-03 s.d. AC-14 lulus di unit, integrasi, dan E2E untuk alur utama.
- Pratinjau di UI identik dengan hasil hitung server pada dataset uji.
- Laporan kumulatif tidak pernah dijumlahkan antarversi; kantong tidak pernah menghasilkan realisasi negatif tersimpan.

### Phase 4 - Rekening, tujuan, aset dan kewajiban, ringkasan keluarga

**Tujuan:** semua angka keluarga terlihat di Ringkasan dengan pemisahan yang jujur.

**Pekerjaan:**
1. Rekening: daftar, buat, ubah, pemeriksaan saldo (tampilkan selisih sebelum koreksi), koreksi saldo, arsip dengan pemblokiran bila masih menopang tujuan atau saldo belum dipindahkan.
2. Tujuan: target opsional, rencana setoran di budget, alokasi dana, pelepasan, pemakaian dana, tandai selesai; peringatan kekurangan dukungan saldo; progres hanya dari alokasi aktif.
3. Aset dan kewajiban: nilai manual bertanggal dan riwayat nilai; alur beli aset, pinjam, bayar pokok, dan biaya terpisah; label kelengkapan dan tanggal pada "Kekayaan bersih tercatat".
4. Port layar `tujuan.html`, `rekening.html`, dan `ringkasan.html`; state `incomplete` rekening ditambahkan ke baseline visual.
5. Susun agregat Ringkasan: banner kelengkapan sebelum total, kartu rencana awal/budget berjalan/pendanaan/realisasi/selisih, pemisahan belanja konsumsi dan setoran tujuan, daftar pos perlu perhatian, kartu progres tujuan dengan tanggal sumber.

**Selesai bila:**
- AC-15 s.d. AC-21 lulus.
- Total aset tidak menghitung dana tujuan dua kali; pembelian aset dan pinjaman tidak mengubah kekayaan bersih secara palsu.
- Ringkasan tidak pernah menampilkan angka seolah lengkap saat ada pos belum dilaporkan atau laporan basi.

### Phase 5 - Review bulanan, tutup dan buka ulang bulan, audit

**Tujuan:** siklus bulan ditutup dengan review bersama dan riwayat yang bisa ditelusuri.

**Pekerjaan:**
1. Review 7 langkah sesuai FR-09: checklist, catatan, pengakuan masing-masing anggota (tidak memblokir), perhitungan kelengkapan.
2. Tutup bulan: konfirmasi eksplisit bila data belum lengkap, status "Ditutup dengan data belum lengkap" tersimpan dan tetap terlihat; seluruh mutasi pada periode tertutup ditolak di server dan dinonaktifkan di UI.
3. Buka ulang bulan secara online oleh anggota dengan konfirmasi dan audit; penyalinan rencana bulan berikutnya tanpa menggandakan saldo awal atau transfer.
4. Tampilan riwayat perubahan per entitas: siapa, kapan, nilai sebelum/sesudah, alasan. Tanpa skor atau perbandingan kontribusi anggota.

**Selesai bila:**
- AC-22 dan AC-23 lulus; percobaan mengubah periode tertutup lewat API langsung ditolak.
- Saldo rekening berlanjut mulus ke bulan berikutnya tanpa transfer atau saldo awal ganda.
- Setiap perubahan penting memiliki jejak di `audit_events`.

### Phase 6 - PWA, offline, konflik, ekspor/impor, dan cadangan

**Tujuan:** aplikasi bisa dibaca offline, antrean aman, konflik tidak menimpa data, dan cadangan terbukti bisa dipulihkan.

**Milestone 6A - PWA dan sinkronisasi:**
1. `manifest.webmanifest` dan Service Worker yang hanya meng-cache aset shell; alur update yang tidak menghapus draf; API selalu `no-store`.
2. IndexedDB terpartisi per akun dan ruang; cursor sync, outbox, conflict store, `BroadcastChannel` antar-tab.
3. `GET /api/sync/pull` dan `POST /api/sync/push` dengan `change_log`, `operation_id`, dan `base_revision`; batasi antrean ke transaksi detail baru dan laporan ringkas baru; operasi sensitif dikunci saat offline dengan penjelasan.
4. UI konflik sampingan di Ringkasan/Catat: pilihan pakai server, pakai input sendiri sebagai revisi baru di atas data terbaru, atau sesuaikan manual. Input tidak pernah hilang.
5. Logout dengan antrean tertunda: sinkronkan (saat online), ekspor perubahan tertunda, atau hapus lokal setelah konfirmasi; cache akun asal dibersihkan sebelum akun lain login.

**Milestone 6B - Ekspor, impor, cadangan:**
6. Ekspor JSON berversi berisi seluruh entitas dan relasi yang dibutuhkan untuk rekonstruksi, tanpa token/rahasia/sesi; ekspor CSV budget dan transaksi dengan label bukan cadangan penuh.
7. Impor online ke ruang baru yang kosong: pratinjau jumlah data, validasi skema/referensi, pemetaan ulang anggota, token impor sekali pakai, commit atomik utuh atau batal; file rusak ditolak tanpa data parsial.
8. Job cadangan: Cron harian memasukkan job ke Queue; consumer menulis backup JSON per ruang ke R2 dan membersihkan data kedaluwarsa. Uji restore dari R2 ke ruang kosong lewat alur impor yang sama.

**Selesai bila:**
- AC-24 s.d. AC-29 lulus, termasuk: offline membuat transaksi lalu sinkron sekali; logout dengan antrean lalu login akun lain tidak membocorkan draf/saldo; dua perangkat mengubah snapshot yang sama memunculkan konflik; round-trip ekspor-impor mempertahankan saldo, realisasi, tujuan, revisi, dan relasi; file rusak dibatalkan utuh.
- Uji restore cadangan terdokumentasi dan berhasil.

### Phase 7 - Hardening, pilot dua siklus, dan kesiapan rilis

**Tujuan:** membuktikan aplikasi aman, bisa diakses, dan benar-benar dipakai pasangan sebelum keputusan rilis publik.

**Pekerjaan:**
1. Audit keamanan: matriks otorisasi seluruh endpoint, rate limit, CSP, cookie flags, redaksi log, audit dependensi, dan pemeriksaan tidak ada rahasia di repo/ekspor.
2. Audit aksesibilitas dan responsif: keyboard, focus trap, pembaca layar manual, lebar 360 px tanpa gulir horizontal, preferensi gerak minimal, target waktu respons input lokal di bawah 300 ms pada perangkat uji.
3. Audit i18n Bahasa Indonesia dan kelengkapan katalog EN (tetap tersembunyi sampai ditinjau).
4. Dokumentasi: `README.md` berisi cara menjalankan lokal, arsitektur singkat, perintah test, dan struktur folder; `SECURITY.md` dan `PRIVACY.md` menjelaskan batas privasi secara jujur (bukan E2EE, data terlihat kedua anggota dan operator, batas cache perangkat); runbook backup/restore dan retensi.
5. Pilot keluarga dua siklus bulanan penuh dengan data nyata. Ukur: pembaruan satu pos (target usulan ≤60 detik), pemahaman sisa budget vs sisa uang dan progres tujuan, kelengkapan sebelum penutupan, kebenaran uang, dan keluhan penggunaan. Perbaiki blocker perhitungan/kehilangan data sebelum lanjut.

**Selesai bila:**
- AC-30 lulus dan seluruh AC-01 s.d. AC-30 hijau tanpa skip.
- Temuan blocker pilot selesai; indikator pilot tercatat apa adanya.
- Keputusan rilis publik, retensi final, domain, dan self-host diambil pemilik proyek; deploy produksi menunggu persetujuan terpisah.

---

## 8. Strategi pengujian dan CI

### 8.1 Lapisan pengujian

| Lapisan | Alat | Cakupan |
|---|---|---|
| Unit domain | Vitest (+ `fast-check` untuk properti) | Rumus budget, ringkas, kantong, transfer, tujuan, aset/kewajiban, periode, validasi |
| Integrasi Worker | Vitest + `@cloudflare/vitest-pool-workers` dengan D1 lokal | Endpoint Hono, otorisasi, idempotensi, konflik revisi, transaksi batch, migrasi, Cron/Queue handler |
| E2E browser | Playwright | Alur utama, offline toggle, multi-tab logout, PWA installability, 360/390/1440 px |
| Visual | Playwright screenshot + pembanding baseline mockup | 43 state pada 390 px dan 1440 px, terang dan gelap; selisih harus dijelaskan |
| Aksesibilitas | axe-core otomatis + pemeriksaan manual pembaca layar | Label, fokus, kontras, dialog, status tidak bergantung warna |
| Keamanan | Test otorisasi khusus + audit dependensi | Akses lintas ruang, IDOR, CSRF, rate limit, header, rahasia di log |

### 8.2 Matriks kriteria penerimaan (PRD §19)

| AC | Fokus | Lapisan uji utama | Target phase |
|---|---|---|---|
| AC-01 | Dua akun berbeda mengakses ruang yang sama lewat undangan sah | Integrasi + E2E | Phase 2 |
| AC-02 | Pengguna luar ditolak dan tidak membocorkan isi | Integrasi keamanan | Phase 2 |
| AC-03 | Salin budget bulan lalu tanpa realisasi/status | Unit + Integrasi + E2E | Phase 3 |
| AC-04 | Detail: budget 500 ribu, belanja 150 ribu, selisih 350 ribu | Unit + E2E | Phase 1, 3 |
| AC-05 | Ringkas kumulatif 600 ribu lalu 850 ribu = 850 ribu | Unit + Integrasi + E2E | Phase 1, 3 |
| AC-06 | Laporan rekening campuran tidak mengubah saldo bank | Unit + Integrasi + E2E | Phase 1, 3 |
| AC-07 | Kantong: realisasi 1,6 juta, kelebihan awal 100 ribu | Unit + Integrasi | Phase 1, 3 |
| AC-08 | Budget direvisi ke 1,7 juta: selisih berjalan +100 ribu, terhadap awal -100 ribu | Unit | Phase 1, 3 |
| AC-09 | Transfer keluar nonbelanja kantong bukan belanja | Unit + Integrasi | Phase 1, 3 |
| AC-10 | Realisasi negatif ditolak dengan penjelasan | Unit + Integrasi + E2E | Phase 1, 3 |
| AC-11 | Kirim ulang laporan ringkas hanya satu dampak | Integrasi + E2E | Phase 1, 3, 6 |
| AC-12 | Dua perangkat mengubah snapshot dari revisi sama memunculkan konflik | Integrasi + E2E | Phase 1, 6 |
| AC-13 | Pos ringkas belum dilaporkan membuat agregat belum lengkap | Integrasi + E2E | Phase 3 |
| AC-14 | Detail dan ringkas sekaligus untuk pos/periode sama dicegah | Unit + Integrasi + E2E | Phase 1, 3 |
| AC-15 | Transfer 2 juta antar-rekening tidak mengubah aset/belanja | Unit + Integrasi | Phase 1, 3 |
| AC-16 | Saldo 10 juta, tujuan 6 juta + 2 juta, aset tetap 10 juta | Unit + Integrasi + E2E | Phase 1, 4 |
| AC-17 | Dua alokasi bersamaan tidak melebihi saldo | Integrasi konkurensi | Phase 1, 4 |
| AC-18 | Rencana setoran 2 juta, alokasi aktual 750 ribu, progres sebagian | Unit + E2E | Phase 1, 4 |
| AC-19 | Perubahan nilai aset tanpa transaksi kas | Unit + Integrasi | Phase 1, 4 |
| AC-20 | Beli aset 1 juta dari rekening: kas turun, aset naik, kekayaan bersih tetap | Unit + Integrasi + E2E | Phase 1, 4 |
| AC-21 | Pinjaman masuk, bayar pokok dan biaya | Unit + Integrasi + E2E | Phase 1, 4 |
| AC-22 | Tutup bulan dan bawa sisa tanpa menggandakan saldo | Integrasi + E2E | Phase 5 |
| AC-23 | Tutup bulan dengan data belum lengkap butuh konfirmasi | Integrasi + E2E | Phase 5 |
| AC-24 | Offline membuat transaksi lalu sinkron sekali dengan status jelas | E2E | Phase 6 |
| AC-25 | Logout dengan antrean lalu login akun lain tidak membocorkan data | E2E multi-tab | Phase 6 |
| AC-26 | Koreksi laporan kantong membalik/mengganti dampak sekali | Unit + Integrasi | Phase 1, 3 |
| AC-27 | Mutasi mundur menandai snapshot perlu review | Unit + Integrasi + E2E | Phase 1, 3 |
| AC-28 | Ekspor lalu impor ke ruang kosong mempertahankan semuanya | Integrasi + E2E | Phase 6 |
| AC-29 | File impor rusak membatalkan impor utuh | Integrasi + E2E | Phase 6 |
| AC-30 | Form utama di HP dan pembaca layar dapat dipahami | E2E a11y + manual | Phase 7 |

### 8.3 CI dan gate commit

- Setiap push/PR menjalankan lint, typecheck, unit, integrasi Worker, build, dan smoke E2E.
- Deploy ke lingkungan staging hanya dari `main` setelah CI hijau dan persetujuan; deploy produksi manual dan terpisah.
- Commit mengikuti konvensi `feat(phase-N): ...`, `fix: ...`, `test: ...`, `docs: ...`. Setiap commit menyertakan trailer co-author yang berlaku di repo.

---

## 9. Keamanan, privasi, operasional, dan retensi

### 9.1 Kontrol keamanan wajib

- Otorisasi diperiksa di server untuk setiap operasi; menyembunyikan tombol di UI bukan kontrol keamanan.
- OIDC: validasi penuh state, nonce, PKCE, issuer, audience, tanda tangan JWKS, dan masa berlaku. Scope hanya `openid email profile`.
- Sesi: cookie `HttpOnly; Secure; SameSite=Lax`, token acak 256-bit, hanya hash yang disimpan di D1, rotasi saat login, pencabutan saat logout/hapus akun/anggota dikeluarkan.
- CSRF: pemeriksaan `Origin` dan header custom pada semua mutasi; permintaan lintas situs ditolak.
- Rate limit: endpoint login, callback, pembuatan/pengecekan undangan, ekspor, dan impor; respons `429` dengan pesan jelas.
- Validasi input: semua body/query/params lewat Zod; batas panjang dan nominal; tolak karakter kontrol; tidak pernah memakai `dangerouslySetInnerHTML`.
- Header: CSP ketat tanpa skrip pihak ketiga (login memakai redirect OIDC, bukan skrip GSI), HSTS, `X-Content-Type-Options: nosniff`, `Referrer-Policy: strict-origin-when-cross-origin`, `Permissions-Policy` minimal.
- Log dan error: tanpa nominal, nama rekening, isi catatan, email mentah, token, atau cookie. Request ID disertakan untuk penelusuran.
- Ekspor tidak pernah memuat token sesi, client secret, atau hash rahasia.
- Setiap akses operator ke D1/R2 mengikuti batas akses Cloudflare pemilik proyek dan dicatat di prosedur operasional.

### 9.2 Retensi dan backup (default usulan, dikunci sebelum pilot)

| Data | Default usulan | Catatan |
|---|---|---|
| Sesi login | Kedaluwarsa setelah 30 hari tidak aktif | Dihapus job pemeliharaan setelah dicabut/kedaluwarsa |
| Undangan kedaluwarsa/dicabut | Dihapus 7 hari setelah kedaluwarsa/pencabutan | Ledger audit tetap ada |
| `sync_operations` | 90 hari | Cukup untuk retry jaringan dan dukungan; setelah itu dianggap operasi baru |
| `audit_events` | Selama usia ruang keluarga | Bagian dari riwayat perubahan; ikut ekspor JSON |
| Backup R2 harian | 30 hari, lalu dirotasi | Terenkripsi saat istirahat oleh R2; akses bucket privat |
| Ruang yang dihapus | Soft-delete, dibersihkan job setelah 7 hari | Sebelum itu pemilik dapat memulihkan lewat dukungan; setelahnya tidak bisa |
| File ekspor yang diunduh pengguna | Di luar kendali server | Pengguna diberi tahu file berisi data keluarga sensitif |

Restore cadangan diuji dengan mengambil backup R2, memvalidasinya lewat pratinjau impor, lalu mengimpor ke ruang kosong dan membandingkan hasilnya dengan data asal (AC-28). Prosedur restore operator ditulis di runbook Phase 7.

---

## 10. Risiko teknis dan mitigasi

| Risiko | Pemicu yang dipantau | Respons |
|---|---|---|
| Hitung ganda antara detail, ringkas, transfer, dan tujuan | Selisih pada dataset uji atau laporan pilot | Mesin domain murni + test properti + kunci mode + label sumber angka; tunda fitur terkait sampai invarian lulus |
| Konflik dua perangkat menimpa data | Dua laporan ringkas dari revisi sama | `base_revision`, `409 CONFLICT`, tampilan sampingan, tanpa penimpa terakhir |
| Retry jaringan menggandakan transaksi | Operasi yang sama terkirim dua kali | `operation_id` unik di ledger, test AC-11 dan AC-24 |
| Alokasi tujuan melebihi saldo | Dua request bersamaan | Pemeriksaan dan penulisan dalam satu batch D1 + test konkurensi AC-17 |
| Bug offline merusak saldo | Antrean terlambat masuk setelah data berubah | Batasi jenis operasi offline, validasi ulang di server, konflik eksplisit, cache terisolasi per akun |
| D1 sibuk/ lambat saat dua anggota menulis bersamaan | Error transaksi atau latensi naik | Transaksi pendek, index tepat, retry terbatas untuk kegagalan yang aman diulang, ukur di Phase 7 |
| Design drift dari mockup | Screenshot implementasi berbeda dari `shots/` | CSS dan markup mockup dipakai langsung, visual regression, selisih harus disetujui |
| Lingkup membengkak (EN, self-host, aset kompleks) | Phase meleset atau fitur di luar PRD muncul | Guardrail §2.3; bila perlu pilot dipersempit dengan label jujur sesuai PRD §21, bukan diam-diam |
| Kredensial Google OAuth belum tersedia | Phase 2 tidak bisa diuji end-to-end | Minta client ID/secret dev sebelum Phase 2; tidak membuat jalan pintas auth di produksi |
| Backup tidak pernah diuji | Restore gagal saat dibutuhkan | Uji restore wajib di Phase 6 dan diulang sebelum pilot |

---

## 11. Keputusan terbuka dan yang dibutuhkan sebelum `go`

| Untuk | Keputusan / kebutuhan | Dampak bila belum ada |
|---|---|---|
| Pemilik proyek | Instruksi `go` untuk memulai Phase 0 | Tidak ada kode yang ditulis |
| Pemilik proyek | Kredensial Google OAuth dev untuk AzBudget (client ID + secret, redirect lokal dan staging) | Phase 0-1 tetap bisa jalan; Phase 2 tertahan di uji login |
| Pemilik proyek | Akun/domain Cloudflare untuk staging dan produksi, serta izin deploy | Phase 0-6 bisa jalan lokal; staging dan pilot menunggu |
| Pemilik proyek | Konfirmasi default retensi §9.2 dan apakah email undangan dipakai atau cukup tautan privat | Job pembersihan dan email menunggu |
| Pemilik proyek | Jika jadwal pilot mepet: bolehkah aset/kewajiban penuh dipersempit ke saldo manual bertanggal dengan label jujur (PRD FR-07 dan §21)? | Phase 4 tetap merencanakan alur penuh sebagai default |
| Pemilik proyek | Keputusan self-host dan distribusi publik setelah pilot | Tidak memblokir MVP; klaim publik menunggu |
| Leon (desain) | Daftarkan `rekening.html?v=incomplete` ke baseline screenshot, atau konfirmasi cukup state default | Tidak memblokir, hanya kelengkapan baseline visual |
| Leon (desain) | Konfirmasi copy chip sinkronisasi nyata dan opsi resolusi konflik sesuai PRD §12 | Penyesuaian kecil saat port layar Phase 3 dan 6 |
| Leon (desain) | Copy Pengaturan tentang open source (MIT sudah faktual) dan self-host (masih usulan) | Menjaga aplikasi tidak mengklaim hal yang belum diputuskan |

Yang **tidak** saya lakukan sebelum `go`: menulis kode aplikasi, membuat scaffold proyek, memasang dependensi, mengubah file mockup Leon, mendeploy apa pun, atau membuat sumber daya Cloudflare. Satu-satunya yang ditulis untuk tugas ini adalah dokumen rencana ini.

---

## 12. Checklist mulai kerja (setelah `go`)

- [ ] Konfirmasi jawaban untuk tabel §11, minimal `go` dan kredensial OAuth dev.
- [ ] Jalankan Phase 0, tampilkan hasil shell dan screenshot pembanding kepada pemilik proyek.
- [ ] Commit + push Phase 0, laporkan hasil dan selisih yang ada.
- [ ] Lanjut Phase 1 (gerbang kebenaran uang) sebelum menyentuh layar transaksi.
- [ ] Pada setiap akhir phase: test hijau, commit + push, ringkasan hasil, daftar yang belum selesai.

---

## Log revisi

- **v0.1 (28 Des 2026):** Rencana awal berdasarkan PRD AzBudget v0.1 dan mockup Leon v1. Belum ada implementasi kode.
