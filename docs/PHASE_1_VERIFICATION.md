# Verifikasi Phase 1 - Mesin Aturan Uang dan Skema D1

Tanggal verifikasi: 28 Desember 2026. Lingkungan: Bun 1.4.5, Linux aarch64, SQLite lokal lewat adapter D1 Bun, Chromium Playwright 1254.

Phase 1 membuktikan aturan uang PRD §10 di lapisan domain murni dan database D1 sebelum UI fitur dibangun. Tidak ada rute API fitur atau UI baru yang terhubung; `/api/health` sekarang melaporkan `phase: 1`.

## Ringkasan hasil

| Kriteria selesai (DEV_PLAN §Phase 1) | Status | Bukti |
| --- | --- | --- |
| Schema Zod, konstanta batas, kode error, helper format Rupiah | Lulus | `src/shared/{constants,errors,calendar,format,schemas,inputs}.ts`; `tests/unit/format.test.ts` |
| `src/domain` untuk budget/revisi, realisasi detail + refund, ringkas total, inferensi kantong + blokir negatif, penerapan/pengembalian delta kantong, transfer dua sisi, alokasi tujuan, kekayaan bersih, event aset/kewajiban, periode tertutup, transaksi masa depan | Lulus | `src/domain/{money,budget,period,summary,pocket,ledger,goals,assets,networth,types}.ts`; `tests/unit/domain-money.test.ts` dan `tests/unit/properties.test.ts` |
| Migrasi `0001_init.sql` untuk seluruh tabel, index, constraint §4.2 + query ber-scope `household_id` | Lulus | `migrations/0001_init.sql` (26 tabel, 5 trigger, index unik parsial); `src/server/db/{schema,client,queries}.ts`; `tests/worker/db-constraints.test.ts` |
| Service transaksi D1 atomik inti memakai `batch()` | Lulus | `src/server/services/{transfer,events,reports,goals,assets,liabilities,import}.ts`; seluruh test di `tests/worker/services-*.test.ts` |
| Fixture ilustratif S-01..S-06 + skenario AC, test unit, property test, integrasi D1 | Lulus | `tests/fixtures/index.ts`; 123 test lulus (5.120 assertion) di 14 file |
| AC-04 s.d. AC-21, AC-26, AC-27 lulus termasuk dua request alokasi bersamaan (AC-17) | Lulus | Lihat tabel cakupan AC di bawah |
| Retry dengan `operation_id` sama tidak menggandakan efek | Lulus | Test replay di transfer, transaksi detail, laporan ringkas, koreksi kantong, alokasi tujuan, aset, kewajiban, impor |
| Belum ada UI yang terhubung | Lulus | Hanya health probe yang berubah (`phase: 1`); e2e shell tetap lulus |

## Perintah yang dijalankan

| Perintah | Hasil |
| --- | --- |
| `bun run lint` | 0 error, 0 warning |
| `bun run typecheck` (`tsr generate && tsc --noEmit`) | 0 error |
| `bun test tests` | 123 lulus, 0 gagal, 5.120 assertion, 14 file |
| `bun run build` | Sukses; aset klien + Worker di `dist/` |
| `bun test e2e` (setelah build) | 10 lulus, 0 gagal, 169 assertion |
| `bun run deploy:check` | `wrangler deploy --dry-run` sukses: 101 file aset, total upload 1067.28 KiB (gzip 243.22 KiB); binding `DB`, `OAUTH_KV`, `BACKUPS`, `JOBS_QUEUE`, `APP_NAME`, `APP_ENV` terbaca |
| `bun run db:migrate:local` | `0001_init.sql` diterapkan ke D1 lokal: 87 perintah sukses |
| `bun x drizzle-kit generate ...` (cek drift) | `No schema changes, nothing to migrate`; snapshot `meta/0001_snapshot.json` sinkron dengan schema |

## Cakupan test per AC

| AC | Bukti test |
| --- | --- |
| AC-04 | `domain-money.test.ts` (S-01), `services-ledger.test.ts`: 100k + 50k pada pos 500k, realisasi 150k, selisih 350k, saldo rekening benar |
| AC-05 | `domain-money.test.ts` + `services-ledger.test.ts`: laporan 600k lalu 850k menghasilkan 850k; versi lama `superseded`, bukan 1,45 juta |
| AC-06 | `services-ledger.test.ts`: laporan total tidak mengubah saldo bank |
| AC-07 | `domain-money.test.ts` + `services-ledger.test.ts`: saldo awal 0 + 1,5 juta + 200 ribu - sisa 100 ribu = realisasi 1,6 juta; saldo kantong menjadi 100 ribu |
| AC-08 | `domain-money.test.ts`: revisi ke 1,7 juta dengan realisasi 1,6 juta; selisih berjalan +100 ribu, terhadap awal -100 ribu; rantai revisi harus kontinu |
| AC-09 | `domain-money.test.ts` + `services-ledger.test.ts`: transfer keluar nonbelanja 100 ribu tidak dihitung belanja; realisasi 1,3 juta |
| AC-10 | `domain-money.test.ts` + `services-ledger.test.ts`: realisasi negatif ditolak `NEGATIVE_REALIZATION` (HTTP 422), tanpa menulis laporan atau mengubah saldo |
| AC-11 | `services-ledger.test.ts`: retry laporan dengan `operation_id` sama hanya membuat satu versi dan satu dampak; replay koreksi kantong tidak menggandakan penyesuaian |
| AC-12 | `services-ledger.test.ts`: dua perangkat dari revisi sama mendapat `CONFLICT` (409) dengan state server (revisi, laporan aktif, realisasi) untuk diperiksa |
| AC-13 | `domain-money.test.ts`: pos ringkas belum dilaporkan berstatus `not_reported`/`unreported`, agregat tidak lengkap, tidak dianggap nol |
| AC-14 | `domain-money.test.ts` + `services-ledger.test.ts`: pos detail menolak laporan ringkas dan pos ringkas menolak transaksi detail (`MODE_LOCKED`) |
| AC-15 | `domain-money.test.ts` + `services-ledger.test.ts`: transfer 2 juta menurunkan sumber, menaikkan tujuan, total aset tetap, entri seimbang, bukan belanja |
| AC-16 | `domain-money.test.ts` + `services-goals.test.ts`: saldo 10 juta dengan alokasi 6 juta + 2 juta, sisa belum dialokasikan 2 juta, saldo rekening tidak berkurang, tujuan tidak dihitung dua kali di kekayaan bersih |
| AC-17 | `services-goals.test.ts`: dua `allocateToGoal` bersamaan untuk sisa 4 juta; tepat satu berhasil, satu `INSUFFICIENT_BALANCE`, total alokasi aktif 10 juta; trigger DB juga menolak insert/update langsung yang melebihi saldo |
| AC-18 | `domain-money.test.ts` + `services-goals.test.ts`: rencana setoran 2 juta, alokasi aktual 750 ribu, progres 38%, status sebagian |
| AC-19 | `domain-money.test.ts` + `services-assets.test.ts`: penilaian 1 juta -> 1,2 juta menambah riwayat dan kekayaan bersih 200 ribu tanpa kas/pemasukan/pengeluaran; tanggal masa depan ditolak |
| AC-20 | `domain-money.test.ts` + `services-assets.test.ts`: beli aset 1 juta dari rekening; kas turun 1 juta, aset nonkas naik 1 juta, kekayaan bersih tetap, tanpa event income/expense |
| AC-21 | `domain-money.test.ts` + `services-assets.test.ts`: pinjaman 5 juta bukan pendapatan; bayar pokok 1 juta + biaya 50 ribu menurunkan kas dan kewajiban sesuai pokok; biaya menjadi event `expense` terhubung pos budget; kekayaan bersih hanya turun 50 ribu |
| AC-26 | `domain-money.test.ts` + `services-ledger.test.ts`: koreksi laporan kantong 1,6 juta -> 1,55 juta menerapkan delta +50 ribu; total penyesuaian bersih -1,55 juta; replay tidak menggandakan |
| AC-27 | `domain-money.test.ts` + `services-ledger.test.ts`: mutasi mundur pada kantong menandai snapshot aktif `needs_review` tanpa mengubah realisasi/delta tersimpan; mutasi setelah tanggal kondisi tidak menandai ulang |
| AC-28/AC-29 | `services-import.test.ts`: impor penuh ke ruang kosong mempertahankan saldo, event, laporan, tujuan, revisi, aset, kewajiban, review, change log; kegagalan constraint/trigger membatalkan seluruh batch termasuk baris idempotensi; referensi rusak dan baris rumah tangga lain ditolak sebelum menulis |
| Batas rumah tangga (AC-02) | `db-constraints.test.ts`: query mengembalikan `null`/hanya baris rumah sendiri untuk ID rumah lain; service menolak rekening/pos rumah lain tanpa menulis apa pun |

## Kontrak dan keputusan teknis

- **Rupiah**: `formatRupiah(1_500_000)` -> `Rp1.500.000`, negatif `-Rp100.000`, bertanda `+Rp200.000`; parser menerima format umum Indonesia dan menolak desimal.
- **Revisi budget**: `budget_items.planned_amount` adalah rencana awal; `budget_revisions` menyimpan `(before_amount, after_amount)` dengan delta `after - before`; rantai wajib mulai dari rencana awal dan kontinu. Pendanaan tidak mengubah budget.
- **Laporan ringkas total**: setiap simpan membuat versi baru, menandai versi lama `superseded`, dan menaikkan `report_revision` secara optimistis. Laporan total tidak menyentuh saldo rekening.
- **Kantong**: inferensi memakai saldo awal + arus masuk posted sampai tanggal kondisi - arus keluar nonbelanja - sisa dilaporkan. Penyesuaian laporan hanya menerapkan selisih terhadap delta yang sudah diterapkan; penyesuaian sistem dikeluarkan dari hitungan arus keluar nonbelanja. Realisasi negatif ditolak.
- **Snapshot perlu review**: mutasi posted bertanggal lebih awal dari `condition_date` snapshot aktif menandai `needs_review`; nilai dan delta tersimpan tidak ditulis ulang.
- **Alokasi tujuan**: `goal_allocations.amount` adalah sisa aktif; status terminal `released`/`used` mempertahankan jumlah sisa terakhir dan diisi `released_at`, tetapi tidak dihitung dalam kapasitas aktif. Kapasitas diperiksa di predikat `INSERT ... SELECT` dalam batch yang sama dan dijaga trigger `INSUFFICIENT_BALANCE`.
- **Transaksi masa depan**: disimpan `scheduled`; tidak memindahkan saldo, tidak membentuk snapshot/penilaian, dan tidak dihitung realisasi. Auto-posting saat tanggal tiba belum termasuk Phase 1.
- **Aset dan kewajiban**: pembelian aset memindahkan kas ke aset nonkas; perubahan nilai hanya menambah riwayat; pinjaman bukan pendapatan; pembayaran pokok netral dan biaya menjadi event `expense` terpisah (opsional terhubung pos detail).
- **Idempotensi**: setiap operasi memakai PK `sync_operations (household_id, operation_id)`, semua statement batch dijaga `NOT EXISTS` terhadap baris operasi, baris operasi ditulis terakhir, dan replay mengembalikan respons tersimpan.
- **Impor atomik**: satu `batch()` dengan `PRAGMA defer_foreign_keys = ON`, baris idempotensi berjenis `backup_import` sebagai gerbang ruang kosong, seluruh insert berikutnya bergantung pada baris itu, dan kegagalan apa pun me-rollback seluruh batch.
- **Adapter D1 lokal**: `scripts/bun-d1.ts` kini menyediakan `raw()` untuk sesi Drizzle D1 dan mengantrekan `batch()` bersamaan agar perilaku single-writer D1 dapat diuji untuk race alokasi.

## Yang belum tercakup / untuk phase berikutnya

- Rute API fitur, autentikasi/sesi, dan UI yang memakai service ini (Phase 2 ke atas).
- Service revisi budget, pendanaan, rekonsiliasi saldo, tutup/buka ulang bulan, dan ekspor cadangan. Aturan domain, tabel, dan constraint-nya sudah tersedia sebagai kontrak.
- Auto-posting event `scheduled` saat tanggal tiba; Phase 1 hanya menyimpan status dan mencegah efek saldo.
- Deploy nyata ke Cloudflare; `wrangler.jsonc` masih memakai ID placeholder dan `deploy:check` hanya dry-run.
