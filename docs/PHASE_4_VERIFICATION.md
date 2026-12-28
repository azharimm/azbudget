# Verifikasi Phase 4 - Rekening, Tujuan, Aset/Kewajiban, dan Ringkasan

Tanggal verifikasi: 28 Desember 2026. Lingkungan: Bun 1.4.5, Linux aarch64, SQLite lokal lewat adapter D1 Bun, Chromium Playwright 1254.

Phase 4 melengkapi kekayaan dan tujuan keluarga: rekening dengan cek saldo dan arsip yang aman, tujuan bersama dengan target opsional dan alokasi dana nyata, aset nonkas serta kewajiban manual bertanggal, dan Ringkasan keluarga yang memisahkan konsumsi dari setoran tujuan. `/api/health` sekarang melaporkan `phase: 4`. UI mem-port `rekening.html`, `tujuan.html`, dan `ringkasan.html` di atas basis desain Leon tanpa redesign.

## Ringkasan hasil

| Kriteria selesai (DEV_PLAN §Phase 4) | Status | Bukti |
| --- | --- | --- |
| Rekening: daftar, tambah, ubah, cek saldo dengan pratinjau selisih, koreksi, pengeluaran hilang, dan arsip dengan penjaga | Lulus | `src/server/services/accounts.ts`; `tests/worker/services-phase4.test.ts` (5 test rekening); E2E `AC-15/AC-17`: baseline belum lengkap untuk rekening baru, cek saldo cocok, koreksi -Rp50.000, arsip diblokir saat mendukung tujuan atau bersaldo, lalu berhasil setelah saldo Rp0 |
| Tujuan: target nominal/tanggal opsional, rencana setoran, alokasi, lepas, pakai dana, peringatan kekurangan dukungan saldo, selesai tanpa menghapus riwayat | Lulus | `src/server/services/goal-management.ts`; `tests/worker/services-phase4.test.ts` (alokasi, setoran sebagian, shortfall, selesai); E2E `AC-16/AC-20`: buat tanpa target, ubah dengan target, alokasi Rp1.000.000, lepas Rp400.000, pakai Rp100.000, shortfall -Rp1.500.000, penyesuaian dari banner, dan tandai selesai |
| Aset nonkas dan kewajiban manual bertanggal: riwayat nilai, beli dari kas, pinjam, snapshot kewajiban, bayar pokok plus biaya terpisah | Lulus | `src/server/services/manual-wealth.ts`; `tests/worker/services-phase4.test.ts` (aset, valuasi, beli, kewajiban, snapshot, pinjam, bayar); E2E `AC-18/AC-19`: Motor Rp8.000.000 turun ke Rp7.500.000 dengan riwayat 2 baris, beli Laptop Rp3.000.000 dari Bank Bersama tanpa mengubah kekayaan bersih, pinjam Rp2.000.000, snapshot koperasi Rp900.000, dan bayar pokok Rp500.000 plus biaya Rp50.000 ke pos Transportasi |
| Ringkasan: banner kelengkapan sebelum total, KPI rencana awal/budget berjalan/realisasi/selisih, konsumsi vs setoran tujuan, daftar perlu perhatian, kartu tujuan dengan sumber tanggal, kekayaan bersih bertanggal | Lulus | `src/server/services/phase4-workspace.ts`; `tests/worker/services-phase4.test.ts` (banner kelengkapan dan status lengkap); E2E `AC-21`: banner sebelum KPI, 4 KPI, perhatian `unreported`, realisasi konsumsi terpisah, kartu tujuan aktif saja, dan kekayaan bersih Rp13.600.000 dengan status Lengkap |
| Port `tujuan.html`, `rekening.html`, `ringkasan.html` termasuk baseline rekening `incomplete` | Lulus | `src/components/goals-page.tsx`, `accounts-page.tsx`, `summary-page.tsx`, rute `/tujuan` dan `/rekening`; E2E desktop 1440 px dan mobile 390 px tanpa overflow horizontal |

## Perintah yang dijalankan

| Perintah | Hasil |
| --- | --- |
| `bun run lint` | 0 error, 0 warning |
| `bun run typecheck` (`tsr generate && tsc --noEmit`) | 0 error |
| `bun test tests` | 181 lulus, 0 gagal, 5.897 assertion, 18 file |
| `bun run build` | Sukses; aset klien + Worker di `dist/` |
| `bun test e2e` (setelah build) | 29 lulus, 0 gagal, 833 assertion, 106,9 detik (16 E2E Phase 2 + 8 E2E Phase 3 + 5 E2E Phase 4) |
| `bun run deploy:check` | `wrangler deploy --dry-run` sukses: 112 file aset, total upload 2337,97 KiB (gzip 471,06 KiB); binding `DB`, `OAUTH_KV`, `BACKUPS`, `JOBS_QUEUE`, `APP_NAME`, `APP_ENV` terbaca |
| `bun run db:migrate:local` | Tidak ada migrasi baru; skema Phase 1 sudah mencukupi |

## Kontrak dan keputusan teknis

- **Rekening**: `GET/POST /api/accounts`, `PATCH /api/accounts/:id`, `POST /api/accounts/:id/reconcile/preview`, `POST /api/accounts/:id/reconcile`, `POST /api/accounts/:id/archive`. Cek saldo dengan selisih nol membuat baris rekonsiliasi sendiri dan memperbarui `last_checked_at`; selisih nonnol didelegasikan ke `recordAccountAdjustment` (atau `recordDetailEvent` untuk pengeluaran hilang) dengan batch dan `operationId` yang sama untuk idempotensi. Rekening baru mulai tanpa `last_checked_at`, sehingga Ringkasan dan Rekening menampilkan baseline belum lengkap sampai dicek.
- **Arsip rekening**: ditolak 409 `CONFLICT` dengan `details.reason` `ACTIVE_GOAL_ALLOCATIONS` atau `NON_ZERO_BALANCE`, berisi saldo, alokasi aktif, nama tujuan, dan state server. Setelah saldo Rp0 dan tidak mendukung alokasi aktif, arsip disimpan dengan `status = 'archived'`, revisi naik, dan audit `account.archive`; rekening arsip tetap tampil dengan badge Arsip di Ringkasan.
- **Tujuan**: `GET/POST /api/goals`, `PATCH /api/goals/:id`, `POST /api/goals/:id/complete`, `POST /api/goals/:id/allocations`, `POST /api/goals/:id/allocations/:allocationId/release`, `POST /api/goals/:id/use`. Target nominal dan tanggal opsional; progres dan persentase hanya dari alokasi aktif, bukan rencana setoran. Tujuan selesai tetap menyimpan riwayat dan tidak tampil sebagai kartu aktif di Ringkasan.
- **Alokasi dana tujuan**: `allocateToGoal` menandai dana di rekening tanpa memindahkan uang; total alokasi aktif tidak boleh melebihi saldo rekening. `releaseGoalAllocation` tidak mengubah saldo rekening dan bukan pengeluaran; nominal kosong melepas semua. `useGoalFunds` mengurangi saldo rekening dan alokasi aktif, opsional terikat pos belanja detail pada periode yang sama.
- **Kekurangan dukungan saldo**: bila saldo rekening turun di bawah total alokasi aktif (misalnya lewat koreksi cek saldo), Tujuan dan Ringkasan menampilkan peringatan shortfall beserta nominal dan tautan penyesuaian; halaman Tujuan menyediakan tombol lepas alokasi yang sudah terpilih ke rekening bermasalah.
- **Aset dan kewajiban manual**: `GET/POST /api/assets`, `POST /api/assets/purchase`, `POST /api/assets/:id/valuations`, `GET/POST /api/liabilities`, `POST /api/liabilities/borrow`, `POST /api/liabilities/:id/payments`, `POST /api/liabilities/:id/snapshots`. Setiap penilaian dan snapshot disimpan bertanggal sebagai riwayat. Valuasi aset bukan arus kas; membeli aset dari kas memindahkan nilai kas ke aset nonkas sehingga kekayaan bersih tidak bertambah palsu; pinjaman menaikkan kas dan kewajiban dalam jumlah sama dan bukan pemasukan; pembayaran kewajiban memisahkan pokok dari biaya, dan biaya wajib terikat pos belanja detail pada periode yang sama.
- **Kekayaan bersih tercatat**: `GET /api/summary` dan halaman Rekening menghitung `kas rekening aktif + aset manual nonkas - kewajiban tercatat`. Alokasi tujuan tidak pernah ditambahkan lagi ke kekayaan bersih. Status kelengkapan dan tanggal sumber (cek rekening terakhir, penilaian aset terakhir, pembaruan kewajiban terakhir) ditampilkan apa adanya.
- **Ringkasan keluarga**: `/` membaca `GET /api/summary` (`HouseholdSummaryView`). Banner kelengkapan selalu tampil sebelum KPI dan agregat lain, memuat pesan seperti `N pos belum dilaporkan`, `N laporan perlu ditinjau`, `N rekening belum diperiksa`, atau `N rencana setoran tujuan belum selesai`. Empat KPI adalah rencana awal, budget berjalan, realisasi tercatat, dan selisih berjalan; setoran tujuan dipisah dari konsumsi. Daftar perlu perhatian mencakup pos melewati rencana, laporan basi/belum dilaporkan/perlu ditinjau, setoran tujuan sebagian/belum mulai, rekening belum dicek, dan rekening kekurangan dukungan saldo. Kartu tujuan hanya untuk tujuan aktif dan menyebut rekening sumber alokasi aktual serta tanggal pembaruan.
- **Ringkasan setoran tujuan**: aktual setoran tujuan di Ringkasan berasal dari alokasi aktif yang dibuat pada bulan terpilih untuk tujuan aktif; tujuan selesai tidak lagi masuk kartu progres maupun total setoran aktif.

## Cakupan test per AC

| AC | Bukti test |
| --- | --- |
| AC-15 | `services-phase4.test.ts`: pratinjau selisih, cek saldo cocok tanpa event ledger, koreksi selisih tertaut, dan pengeluaran hilang tertaut ke pos detail; E2E `AC-15/AC-17`: baseline rekening baru belum lengkap, cek cocok, koreksi -Rp50.000 |
| AC-16 | `services-phase4.test.ts`: tujuan dengan target opsional, ubah, dan selesai tanpa menghapus riwayat; E2E `AC-16/AC-20`: buat tanpa target, ubah dengan target, selesai dengan alokasi aktif tersisa |
| AC-17 | `services-phase4.test.ts`: arsip ditolak saat didukung tujuan aktif atau saldo tersisa, lalu berhasil; E2E `AC-15/AC-17`: modal blokir menyebut Dana Rumah dan saldo, arsip berhasil setelah Rp0 |
| AC-18 | `services-phase4.test.ts`: rencana setoran sebagian, tarif 75%, dan shortfall; E2E `AC-16/AC-20`: alokasi, lepas, pakai, saldo turun memicu shortfall, dan pelepasan alokasi menyelesaikan peringatan |
| AC-19 | `services-phase4.test.ts`: aset manual, riwayat valuasi, pembelian, dan kekayaan bersih tanpa alokasi tujuan; E2E `AC-18/AC-19`: Motor, revaluasi, riwayat 2 baris, beli Laptop, dan kekayaan bersih tetap |
| AC-20 | `services-phase4.test.ts`: snapshot kewajiban, pinjam, dan bayar pokok plus biaya terpisah; E2E `AC-16/AC-20`: diselesaikan bersama alur tujuan |
| AC-21 | `services-phase4.test.ts`: banner kelengkapan sebelum total dan status lengkap saat laporan segar, cek rekening terkini, serta setoran terpenuhi; E2E `AC-21`: banner sebelum KPI, KPI jujur, perhatian, pemisahan konsumsi/setoran, kartu tujuan aktif, kekayaan bersih Rp13.600.000 |

## Yang belum tercakup / untuk phase berikutnya

- Deploy nyata ke Cloudflare dan penerapan migrasi ke D1 remote belum dilakukan; `wrangler.jsonc` masih memakai ID placeholder dan `deploy:check` hanya dry-run.
- Login Google sungguhan lewat halaman consent Google belum diotomasi di CI; E2E memakai provider OIDC palsu lokal dengan alur OIDC, PKCE, JWKS, sesi D1, dan cookie yang sama.
- Review 7 langkah penuh, tampilan riwayat perubahan per entitas (siapa, kapan, sebelum/sesudah, alasan), dan penyalinan rencana bulan berikutnya dari halaman penutupan adalah lingkup Phase 5; Phase 3 sudah menyediakan checklist review mockup, tutup/buka ulang, dan audit dasar.
- PWA, offline, antrean sinkronisasi, ekspor/impor cadangan, dan Google Sheets adalah lingkup Phase 5 ke atas.
- Pertanyaan terbuka untuk pemilik proyek tetap sama: akun/domain Cloudflare staging dan produksi, izin deploy, default retensi data, undangan email vs tautan saja, cakupan pilot opsional untuk aset/kewajiban, keputusan self-host, serta konfirmasi Leon untuk copy baseline "rekening belum lengkap", chip sinkronisasi, dan copy open-source/self-host.
