# Verifikasi Phase 5 - Review Bulanan, Tutup/Buka Ulang Bulan, dan Audit

Tanggal verifikasi: 28 Desember 2026. Lingkungan: Bun 1.4.5, Linux aarch64, SQLite lokal lewat adapter D1 Bun, Chromium Playwright 1254.

Phase 5 menyelesaikan siklus penutupan bulan dan penelusuran riwayat perubahan: review bulanan 7 langkah penuh sesuai FR-09, penutupan periode lengkap maupun belum lengkap dengan kunci mutasi di server dan UI, penyalinan rencana bulan berikutnya langsung dari banner penutupan tanpa saldo awal atau transfer ganda, pembukaan ulang periode secara online dengan audit, serta tampilan jejak perubahan per entitas (siapa, kapan, nilai sebelum/sesudah, dan alasan) tanpa skor anggota. `/api/health` sekarang melaporkan `phase: 5`.

## Ringkasan hasil

| Kriteria selesai (DEV_PLAN §Phase 5) | Status | Bukti |
| --- | --- | --- |
| Review 7 langkah sesuai FR-09: checklist 7 langkah, tanda rekening belum diperiksa, perlakuan sisa dana, catatan, pengakuan baca mandiri berdua tanpa saling memblokir, dan kelengkapan | Lulus | `src/components/budget-page.tsx`, `src/server/services/budget.ts` (`saveMonthlyReview`, `acknowledgeMonthlyReview`); `tests/worker/services-phase5.test.ts` (7 langkah, `remainingTreatment`, `flaggedAccountIds`, konfirmasi baca independen bahkan setelah bulan ditutup); E2E `AC-22/AC-23` |
| Tutup bulan: konfirmasi eksplisit bila belum lengkap, status "Ditutup dengan data belum lengkap" tetap terlihat, seluruh mutasi periode tertutup ditolak di server dan dinonaktifkan di UI | Lulus | `closeBudgetPeriod` di `budget.ts`, penjaga `PERIOD_CLOSED` di `transfer.ts` dan `accounts.ts` serta seluruh service mutasi; `tests/worker/services-phase5.test.ts` menguji 16 operasi tertutup (`budget_item`, `funding`, `summary_report`, `financial_event`, `transfer`, `adjustment`, `reconcile`, `goal_use`, `asset_purchase`, `liability_borrow`, `liability_payment`, `monthly_review`); E2E `S-05` dan `AC-22/AC-23` |
| Buka ulang bulan online dengan konfirmasi/alasan + audit, dan penyalinan rencana bulan berikutnya dari halaman penutupan tanpa saldo awal atau transfer ganda | Lulus | `reopenBudgetPeriod`, `createBudgetPeriod` (`copyFromMonth`), banner penutupan di `budget-page.tsx` (`budget-copy-next` / `budget-open-next`); `tests/worker/services-phase5.test.ts` memverifikasi saldo kas dan jumlah `financial_events` identik setelah salin; E2E `AC-22/AC-23` |
| Tampilan riwayat perubahan per entitas: siapa, kapan, nilai sebelum/sesudah, alasan; tanpa skor atau perbandingan kontribusi anggota | Lulus | `src/server/services/audit.ts` (`GET /api/audit`), `src/components/audit-panel.tsx` (`AuditTrailPanel`, `EntityAuditModal`), tab Audit di `/riwayat`, tombol `Jejak` di Budget, Riwayat, Rekening, dan Tujuan; `tests/worker/services-phase5.test.ts` (filter, format nilai Rupiah, alasan, isolasi lintas ruang); E2E `AC-22/AC-23` di 1440 px dan 390 px |

## Perintah yang dijalankan

| Perintah | Hasil |
| --- | --- |
| `bun run lint` | 0 error, 0 warning |
| `bun run typecheck` (`tsr generate && tsc --noEmit`) | 0 error |
| `bun test tests` | 184 lulus, 0 gagal, 5.969 assertion, 19 file (termasuk 3 skenario integrasi `services-phase5.test.ts`) |
| `bun run build` | Sukses; aset klien + Worker di `dist/` |
| `bun test e2e` (setelah build) | 30 lulus, 0 gagal, 870 assertion, 119,3 detik (16 Phase 2 + 8 Phase 3 + 5 Phase 4 + 1 skenario lengkap Phase 5 `AC-22/AC-23` + mobile 390 px) |
| `bun run deploy:check` | `wrangler deploy --dry-run` sukses: 112 file aset, total upload 2395,29 KiB (gzip 482,95 KiB); binding `DB`, `OAUTH_KV`, `BACKUPS`, `JOBS_QUEUE`, `APP_NAME`, `APP_ENV` terbaca |
| `bun run db:migrate:local` | Tidak ada migrasi tertunda; skema Phase 1/2 sudah mencukupi |

## Kontrak dan keputusan teknis

- **Review 7 langkah (FR-09)**: `saveReviewInputSchema` menyimpan 7 item checklist (`categories`, `balances`, `goals`, `variance`, `remaining`, `notes`, `close_period`), pilihan perlakuan sisa dana (`remainingTreatment`: `keep_in_account`, `allocate_to_goal`, `carry_to_next_month`), serta `flaggedAccountIds` di `checklist_json` secara kompatibel mundur terhadap format array/map lama. `saveMonthlyReview` menolak edit checklist/catatan jika periode sudah `closed` (`PERIOD_CLOSED`) dan meneruskan `now` ke `getBudgetWorkspace` untuk perhitungan staleness yang deterministik.
- **Konfirmasi baca mandiri**: `POST /api/budget/review/acknowledge` (`acknowledgeMonthlyReview`) memungkinkan anggota kedua menandai "Tandai sudah membaca" secara independen tanpa menimpa isi review anggota pertama dan tetap berfungsi setelah periode ditutup, dengan idempotensi `operationId` dan audit `monthly_review.acknowledge`. Penutupan periode tidak pernah diblokir oleh status baca pasangan.
- **Penjaga periode tertutup**: selain service transaksi detail, laporan, pos budget, pendanaan, aset, dan kewajiban yang sudah berpenjaga `PERIOD_CLOSED`, `createTransfer` di `transfer.ts` kini juga menyertakan guard SQL `NOT EXISTS (... budget_periods ... status = 'closed')` dan `reconcileAccount` di `accounts.ts` menolak cek saldo bertanggal periode tertutup (`PERIOD_CLOSED`).
- **Penyalinan bulan berikutnya**: banner penutupan di `/budget` menampilkan tombol `Salin rencana ke <Bulan berikutnya>` bila periode berikutnya belum ada, atau `Buka <Bulan berikutnya>` bila sudah dibuat. Penyalinan hanya menyalin struktur pos dan `currentBudget` sebagai `plannedAmount` baru, tanpa menyentuh `cached_balance` rekening dan tanpa membuat transfer atau saldo awal ganda.
- **Audit trail per entitas**: `GET /api/audit` (`getAuditTrail`) membaca `audit_events` khusus `household_id` milik sesi aktif, memetakan nama aktor, nama entitas dari tabel terkait maupun fallback JSON, label aksi/entitas Bahasa Indonesia, alasan/catatan, serta perubahan nilai sebelum dan sesudah (termasuk format Rupiah). Mendukung filter `entityType`, `entityId`, `actorUserId`, dan `search`, tanpa metrik atau perbandingan kontribusi anggota.
- **Antarmuka audit**: `/riwayat` kini memiliki dua tab (`Transaksi keluarga` dan `Riwayat perubahan (Audit)` dengan dukungan parameter query `?tab=audit&entityType=...&entityId=...`), serta modal `EntityAuditModal` dapat dibuka langsung dari tombol `Jejak periode` / `Jejak` di Budget, Riwayat, Rekening & Aset, dan Tujuan.

## Cakupan test per AC

| AC | Bukti test |
| --- | --- |
| AC-22 | `services-phase5.test.ts`: 16 mutasi periode tertutup ditolak dengan `PERIOD_CLOSED`, salin rencana ke bulan berikutnya mempertahankan saldo rekening tanpa event transfer/opening baru, dan buka ulang online memulihkan edit; E2E `AC-22/AC-23`: penolakan API 409 `PERIOD_CLOSED`, salin ke bulan berikutnya dari banner penutupan mempertahankan total kas, dan buka ulang online dengan alasan |
| AC-23 | `services-phase5.test.ts`: tutup periode belum lengkap ditolak `CONFLICT` (`INCOMPLETE_DATA`) tanpa `confirmIncomplete`, berhasil setelah konfirmasi eksplisit dengan status `incomplete`, serta review 7 langkah dan konfirmasi baca mandiri; E2E `AC-22/AC-23`: checklist 7 langkah, pilihan perlakuan sisa, konfirmasi tutup belum lengkap dengan alasan, banner status tetap terlihat, konfirmasi baca pasangan independen, modal audit per periode/pos, `/riwayat?tab=audit`, dan viewport 390 px tanpa overflow |

## Yang belum tercakup / untuk phase berikutnya

- PWA, Service Worker, IndexedDB terpartisi, outbox offline, resolusi konflik sampingan, ekspor JSON/CSV, impor cadangan atomik, serta job backup R2 adalah lingkup Phase 6.
- Hardening keamanan/aksesibilitas akhir dan pilot dua siklus adalah lingkup Phase 7.
- Deploy nyata ke Cloudflare belum dilakukan karena ID di `wrangler.jsonc` masih placeholder lokal.
