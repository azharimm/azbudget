# Verifikasi Phase 3 - Budget, Pendanaan, Pencatatan, dan Riwayat

Tanggal verifikasi: 28 Desember 2026. Lingkungan: Bun 1.4.5, Linux aarch64, SQLite lokal lewat adapter D1 Bun, Chromium Playwright 1254.

Phase 3 menghubungkan alur inti pencatatan uang: periode dan pos budget bulanan, pendanaan, transaksi detail dan transfer, laporan ringkas total kumulatif dan sisa kantong, Riwayat dengan filter, review bulanan, tutup/buka ulang bulan, serta Ringkasan yang membaca data nyata dan jujur soal kelengkapan. `/api/health` sekarang melaporkan `phase: 3`. UI memakai basis desain Leon (`budget.html`, `catat.html`, modal `add-funding`, dan shell workspace) tanpa redesign.

## Ringkasan hasil

| Kriteria selesai (DEV_PLAN §Phase 3) | Status | Bukti |
| --- | --- | --- |
| Periode bulanan dan pos budget: buat, ubah, hapus dengan aturan, salin bulan sebelumnya, revisi dengan riwayat, peringatan rencana | Lulus | `src/server/services/budget.ts`; `tests/worker/services-budget.test.ts`; E2E `S-01` (tambah, ubah, revisi, hapus, peringatan `UNBALANCED_PLAN`/`UNFUNDED_PLAN`) dan `AC-03` (salin struktur + rencana berjalan saja) |
| Pendanaan: transfer rekening, pemasukan baru, dana eksternal; tidak mengubah budget; sumber dan referensi mutasi tersimpan | Lulus | `recordFunding` di `budget.ts`; E2E `S-02` (transfer dua sisi ke kantong, pemasukan baru, eksternal tanpa mutasi rekening, opsi revisi terpisah `alsoRevise`) |
| Transaksi detail: pemasukan, pengeluaran, transfer, pengembalian, penyesuaian; masa depan `scheduled`; edit/hapus dengan konfirmasi dan audit; blokir bulan tertutup | Lulus | `src/server/services/events.ts`, `event-edit.ts`; `services-budget.test.ts`; E2E `S-03` (pengeluaran, pemasukan, transfer, refund tertaut, koreksi, edit, hapus/void, audit, kunci mode) dan `S-05` (bulan tertutup menolak API `PERIOD_CLOSED` serta UI terkunci) |
| Laporan ringkas: total kumulatif dan sisa kantong, pratinjau, tanggal kondisi, label belum dilaporkan/perlu diperbarui, blokir realisasi negatif, kunci mode | Lulus | `src/server/services/summary-preview.ts`, `reports.ts`, `src/domain/pocket.ts`; E2E `S-04` (total 300rb lalu 450rb = 450rb, bukan dijumlah; rekening bank tidak berubah; pratinjau kantong sama dengan hasil server; delta kantong hanya selisih; negatif diblokir; laporan mundur ditandai `needs_review`) |
| Port `budget.html`, `catat.html`, modal `add-funding`, halaman Riwayat dengan filter | Lulus | `src/components/budget-page.tsx`, `catat-page.tsx`, `history-panel.tsx`, `src/routes/riwayat.tsx`; E2E `S-06` memeriksa filter jenis, status, cari, periode, rekening, pos, dan pencatat |
| Test E2E S-01 s.d. S-06 dan AC Phase 3, termasuk kirim ulang laporan ringkas (AC-11) | Lulus | `e2e/shell.e2e.test.ts` blok `Phase 3 monthly budget, recording, summary and history flows` (8 test, 268 assertion) |

## Perintah yang dijalankan

| Perintah | Hasil |
| --- | --- |
| `bun run lint` | 0 error, 0 warning |
| `bun run typecheck` (`tsr generate && tsc --noEmit`) | 0 error |
| `bun test tests` | 170 lulus, 0 gagal, 5.731 assertion, 17 file |
| `bun run build` | Sukses; aset klien + Worker di `dist/` |
| `bun test e2e` (setelah build) | 24 lulus, 0 gagal, 616 assertion, 73,7 detik (16 E2E Phase 2 + 8 E2E Phase 3) |
| `bun run deploy:check` | `wrangler deploy --dry-run` sukses: 112 file aset, total upload 2044,71 KiB (gzip 430,58 KiB); binding `DB`, `OAUTH_KV`, `BACKUPS`, `JOBS_QUEUE`, `APP_NAME`, `APP_ENV` terbaca |
| `bun run db:migrate:local` | Tidak ada migrasi baru; skema Phase 1 sudah mencukupi |

## Kontrak dan keputusan teknis

- **Rumus budget berjalan**: `budget_berjalan = rencana_awal + jumlah_revisi`. Revisi menyimpan nilai sebelum/sesudah dan alasan. Salin bulan sebelumnya menyalin struktur pos dan `budget_berjalan` sebagai rencana awal bulan baru, tanpa revisi, pendanaan, laporan, realisasi, atau status bayar.
- **Pendanaan tidak mengubah budget**: `account_transfer` membuat transfer dua sisi ke rekening kantong bila pos punya `pocketAccountId`; bila tidak, rekening sumber dicatat sebagai sumber dana tanpa memindahkan uang. `new_income` membuat event pemasukan ke kantong atau rekening tujuan. `external_unreconciled` tidak membuat rekening/event dan ditandai belum direkonsiliasi. Opsi `alsoRevise` membuat revisi budget terpisah secara eksplisit dengan `baseRevision` yang wajib cocok.
- **Transaksi detail**: pengeluaran dan pengembalian terikat ke pos mode `detail` pada bulan yang sama; pengembalian wajib menunjuk pengeluaran asal dan tidak dihitung pemasukan baru. Pemasukan tidak boleh terikat pos belanja. Tanggal masa depan disimpan `scheduled` tanpa memindahkan saldo. Edit/hapus memakai `baseRevision`, alasan hapus, status `void`, dan audit `financial_event.update`/`financial_event.delete`/`adjustment.create`.
- **Isolasi kantong**: rekening kantong yang tertaut ke pos `summary_pocket` pada periode yang sama menolak pengeluaran detail, tetapi tetap menerima pendanaan, transfer, pemasukan, dan koreksi. Realisasi kantong dihitung dari saldo awal + arus masuk - arus keluar nonbelanja - sisa dilaporkan.
- **Laporan ringkas**: total kumulatif selalu menggantikan laporan sebelumnya sebagai versi baru; versi lama berstatus `superseded` dan tidak pernah dijumlahkan. Laporan kantong menerapkan delta rekening hanya sebesar selisih terhadap laporan aktif sebelumnya; laporan lama menyimpan delta yang pernah diterapkan. Realisasi negatif ditolak di server (`NEGATIVE_REALIZATION`, 422) dan tombol simpan dinonaktifkan di UI. Laporan lebih dari 7 hari ditandai basi; mutasi kantong bertanggal mundur setelah tanggal kondisi menandai laporan `needs_review`.
- **Konkurensi dan idempotensi**: semua mutasi memakai `operationId` unik; request ulang dengan `operationId` sama mengembalikan hasil tersimpan tanpa menggandakan efek. Laporan ringkas memakai `baseRevision`; konflik mengembalikan 409 `CONFLICT` beserta state server dan UI menawarkan pakai angka server atau terapkan input sendiri sebagai versi baru di atas data terbaru, tanpa penimpaan diam-diam.
- **Mode terkunci**: setelah pos memiliki catatan (transaksi detail, laporan, atau pendanaan), mode tidak dapat diubah lewat UI maupun API (`MODE_LOCKED`, 409). Pos dengan catatan juga tidak dapat dihapus.
- **Review, tutup, dan buka ulang**: checklist review mengikuti mockup (4 checkbox + pilihan perlakuan sisa dana + catatan/konfirmasi baca), tersimpan di `monthly_reviews` beserta pengakuan anggota tanpa saling memblokir. Bulan dapat ditutup walau belum lengkap dengan konfirmasi eksplisit dan status `close_completeness = incomplete`. Periode tertutup menolak pencatatan, edit/hapus, laporan, pendanaan, dan perubahan pos di server; buka ulang online menambah `reopen_count` dan audit.
- **Riwayat dan audit**: `GET /api/history` mendukung filter periode, rekening, pos, pencatat, jenis, status, pencarian, dan limit. Perubahan penting tercatat di `audit_events` (`budget_period.create/close/reopen`, `budget_item.create/update/revise/delete`, `funding.create`, `monthly_review.save`, `summary_report.needs_review`, `financial_event.update/delete`, `adjustment.create`).
- **Ringkasan**: `/` membaca `GET /api/budget` dan menampilkan banner kelengkapan jujur (belum lengkap, laporan basi, perlu ditinjau, atau bulan ditutup), 4 KPI, pos budget dengan realisasi, rekening, tujuan, dan anggota. Realisasi konsumsi gabungan menjumlahkan realisasi detail dan laporan ringkas yang valid.
- **Kontrak API Phase 3**: `GET /api/budget`, `POST /api/budget/periods`, `POST /api/budget/periods/:id/close`, `POST /api/budget/periods/:id/reopen`, `POST /api/budget/items`, `PATCH /api/budget/items/:id`, `DELETE /api/budget/items/:id`, `POST /api/budget/items/:id/revisions`, `POST /api/budget/funding`, `POST /api/budget/review`, `POST /api/events`, `PATCH /api/events/:id`, `DELETE /api/events/:id`, `POST /api/adjustments`, `POST /api/transfers` (Phase 1, dipakai UI), `POST /api/summary-reports/preview`, `POST /api/summary-reports`, `GET /api/history`.

## Cakupan test per AC

| AC | Bukti test |
| --- | --- |
| AC-03 | `services-budget.test.ts`: salin bulan lalu hanya struktur dan rencana; E2E `AC-03`: rencana awal bulan baru sama dengan budget berjalan lama, tanpa revisi/pendanaan/laporan/realisasi, saldo rekening tidak berubah |
| AC-04 | `tests/unit/budget.test.ts` + `services-budget.test.ts`; E2E `S-03`: pengeluaran detail menaikkan realisasi dan menurunkan saldo, edit 100rb menjadi 120rb menyesuaikan realisasi dan saldo |
| AC-05 | `tests/unit/summary.test.ts` + `services-budget.test.ts`; E2E `S-04`: total kumulatif 300rb lalu 450rb menghasilkan realisasi 450rb dan dua versi laporan (satu aktif, satu `superseded`) |
| AC-06 | `tests/unit/summary.test.ts` + `services-budget.test.ts`; E2E `S-04`: laporan total kumulatif tidak mengubah saldo rekening bank |
| AC-07 | `tests/unit/pocket.test.ts` + `services-budget.test.ts`; E2E `S-04`: saldo awal + arus masuk - sisa dilaporkan menghasilkan realisasi kantong dan delta rekening yang benar |
| AC-08 | `tests/unit/budget.test.ts`: budget awal 1,6 juta direvisi ke 1,7 juta, selisih berjalan +100rb dan terhadap rencana awal -100rb; E2E `S-02`: revisi terpisah mengubah `currentBudget` tanpa mengubah `plannedAmount` |
| AC-09 | `tests/unit/pocket.test.ts` + `services-budget.test.ts`: transfer keluar nonbelanja kantong diklasifikasikan bukan belanja; E2E `S-02`/`S-04`: transfer pendanaan ke kantong tidak menaikkan realisasi belanja |
| AC-10 | `tests/unit/pocket.test.ts` + `services-budget.test.ts` (`NEGATIVE_REALIZATION`); E2E `S-04`: banner negatif muncul, tombol simpan nonaktif, tidak ada laporan atau perubahan saldo tersimpan |
| AC-11 | `services-budget.test.ts`: replay `operationId`; E2E `S-04`: dua request API dengan `operationId` sama menghasilkan satu versi, dan double submit form UI dengan `operationId` sama tetap satu versi |
| AC-12 | `services-budget.test.ts`: `baseRevision` basi mengembalikan 409 + state server; E2E `S-04`: halaman kedua menyimpan 500rb, halaman pertama menerima panel konflik (470rb vs 500rb) lalu menerapkan input sendiri sebagai versi baru 470rb tanpa menimpa diam-diam |
| AC-13 | `services-budget.test.ts`: pos ringkas tanpa laporan dihitung belum dilaporkan dan agregat belum lengkap; E2E `S-04`/`S-06`: pendanaan mundur menandai `needs_review`, banner Ringkasan menyebut data perlu ditinjau |
| AC-14 | `tests/unit/summary.test.ts` + `services-budget.test.ts`; E2E `S-03`: mode pos terkunci setelah ada catatan (UI `disabled`, API 409 `MODE_LOCKED`), dan pengeluaran detail ditolak pada pos ringkas |

## Yang belum tercakup / untuk phase berikutnya

- Deploy nyata ke Cloudflare dan penerapan migrasi ke D1 remote belum dilakukan; `wrangler.jsonc` masih memakai ID placeholder dan `deploy:check` hanya dry-run.
- Login Google sungguhan lewat halaman consent Google belum diotomasi di CI; E2E memakai provider OIDC palsu lokal dengan alur OIDC, PKCE, JWKS, sesi D1, dan cookie yang sama.
- Halaman Tujuan, Rekening & Aset, dan fitur aset/kewajiban adalah lingkup Phase 4 dan belum diimplementasikan; rute `/tujuan` dan `/rekening` masih placeholder.
- Review 7 langkah penuh, tampilan riwayat perubahan per entitas (siapa, kapan, sebelum/sesudah, alasan), dan penyalinan rencana bulan berikutnya dari halaman penutupan adalah lingkup Phase 5; Phase 3 sudah menyediakan checklist review mockup, tutup/buka ulang, dan audit dasar.
- PWA, offline, antrean sinkronisasi, ekspor/impor cadangan, dan Google Sheets adalah lingkup Phase 5 ke atas.
- Pertanyaan terbuka untuk pemilik proyek tetap sama: akun/domain Cloudflare staging dan produksi, izin deploy, default retensi data, undangan email vs tautan saja, dan konfirmasi Leon untuk copy "rekening belum lengkap", chip sinkronisasi, serta copy open-source/self-host.
