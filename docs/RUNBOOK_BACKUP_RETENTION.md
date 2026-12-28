# Runbook Backup, Restore R2, dan Retensi Data

Panduan operasional untuk pemeliharaan harian, pemulihan cadangan R2, dan retensi data AzBudget.

## 1. Jadwal Otomatis (Cron & Queue)

Konfigurasi di `wrangler.jsonc` dan handler di `src/server/lifecycle.ts`:

- **Cron harian**: `17 3 * * *` (03:17 UTC setiap hari).
- Ketika Cron berjalan, Worker mengirim dua job ke `JOBS_QUEUE`:
  1. `cleanup`: menjalankan `runCleanupJob` (`src/server/jobs/cleanup.ts`).
  2. `backup_sweep`: mengambil seluruh `households` dengan `deleted_at IS NULL` dan mengirim job `backup_household` per ruang keluarga.
- Setiap job `backup_household` memanggil `backupHouseholdToR2` (`src/server/jobs/backup.ts`):
  - Menyimpan snapshot JSON v1 ke bucket R2 `BACKUPS` pada key `backups/<householdId>/<YYYY-MM-DD>.json`.
  - Menghapus objek R2 milik ruang tersebut yang berumur lebih dari **30 hari** dari tanggal backup (`pruneOldR2Backups`).

## 2. Kebijakan Retensi Default (Pra-Pilot)

Status kebijakan sebelum keputusan final pemilik proyek (`DEV_PLAN` §9.2):

| Data | Default saat ini | Pembersihan |
|---|---|---|
| Sesi login (`sessions`) | Kedaluwarsa 30 hari tidak aktif, atau dicabut saat logout/hapus anggota | Dihapus `runCleanupJob` bila sudah `revoked_at` atau `expires_at` lewat |
| Undangan (`invitations`) | Aktif 48 jam | Dihapus `runCleanupJob` 7 hari setelah kedaluwarsa, dipakai, atau dicabut |
| Pembatasan laju (`rate_limits`) | Window 10 menit | Dihapus `runCleanupJob` setelah `expires_at` lewat |
| Idempotensi sinkron (`sync_operations`) | 90 hari | Dihapus `runCleanupJob` setelah >90 hari |
| Log perubahan (`audit_events`) | Selama usia ruang keluarga | Ikut dalam ekspor JSON dan terhapus bila ruang dibersihkan permanen |
| Cadangan R2 harian (`BACKUPS`) | 30 hari | Dirotasi otomatis oleh `backupHouseholdToR2` setiap pencadangan harian |
| Ruang terhapus (`households.deleted_at`) | Soft-delete dengan masa tenggang 7 hari | Dihapus permanen oleh `runCleanupJob` dengan `PRAGMA defer_foreign_keys = ON` 7 hari setelah `deleted_at` |

## 3. Prosedur Restore Mandiri Pengguna (Dari File Ekspor JSON)

1. Pengguna membuat akun baru atau menghapus ruang lama, lalu memilih **Buat ruang kosong untuk impor cadangan** di `/onboarding` (membuat ruang baru lewat `POST /api/households` tanpa data awal).
2. Di `/pengaturan`, pada kartu **Impor cadangan JSON ke ruang kosong**, pilih file `.json` hasil ekspor v1.
3. Server memvalidasi ukuran (maks 10 MiB), kekosongan ruang, skema v1, serta keutuhan referensi (`POST /api/import/preview`) dan menerbitkan token sekali pakai KV berlaku 15 menit.
4. Pengguna memetakan anggota lama ke anggota ruang tujuan lalu menekan tombol impor (`POST /api/import/commit`). Impor bersifat atomik; jika file korup atau melanggar constraint/trigger D1, seluruh batch dibatalkan dan ruang tetap kosong (AC-29).

## 4. Prosedur Restore Operator (Dari R2 Bucket)

Digunakan jika perlu memulihkan ruang keluarga dari snapshot harian di R2 (`BACKUPS`):

1. **Identifikasi key R2**: daftar arsip tersedia di prefix `backups/<householdId>/` (format `backups/<householdId>/<YYYY-MM-DD>.json`, helper `listHouseholdR2Backups`).
2. **Siapkan ruang tujuan kosong**: ruang tujuan harus aktif dan benar-benar kosong (`getHouseholdEmptyStatus` -> `empty: true`), misalnya lewat `createEmptyHousehold` untuk pemilik ruang.
3. **Jalankan pipeline restore yang sama**:
   - Unduh file dari R2 dan validasi menggunakan `restoreHouseholdFromR2` (`src/server/jobs/backup.ts`), atau gunakan endpoint `/api/import/preview` lalu `/api/import/commit` di UI `/pengaturan` memakai file R2 tersebut.
   - Pastikan `memberMapping` memetakan setiap `userId` anggota pada backup sumber ke `userId` aktif di ruang tujuan.
4. **Verifikasi pasca-restore**:
   - Bandingkan total konsumsi, kekayaan bersih, saldo tiap rekening, dan alokasi aktif tujuan lewat `GET /api/summary` atau `pullSyncChanges`.
   - Catat waktu, pelaku operator, `householdId`, dan key R2 yang dipulihkan pada catatan operasional pemilik infrastruktur.

## 5. Penanganan Ruang yang Terhapus Secara Tidak Sengaja (< 7 Hari)

- Selama `deleted_at` belum melewati 7 hari, data tabel anak masih utuh di D1 dan arsip R2 hingga 30 hari terakhir masih tersedia.
- Operator dapat mengambil snapshot R2 terakhir (atau ekspor ulang sebelum cleanup ke-7 hari) dan memulihkannya ke ruang baru kosong sesuai Langkah 4.
