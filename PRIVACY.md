# Privasi Data AzBudget

Dokumen ini menjelaskan secara jujur data apa yang disimpan AzBudget, siapa yang dapat melihatnya, serta batasan privasi aplikasi.

## 1. Data yang Dikumpulkan dan Disimpan

- **Identitas akun Google**: pengenal OIDC (`issuer`, `sub`), nama tampilan, email terverifikasi, dan URL foto profil dasar (bila tersedia) dari scope `openid email profile`. AzBudget tidak pernah meminta akses ke Google Sheets, Drive, Gmail, atau layanan Google lainnya.
- **Data ruang keluarga**: nama ruang, zona waktu, rekening, budget bulanan, transaksi detail, laporan ringkas, transfer, tujuan, aset/kewajiban manual, review bulanan, dan catatan perubahan (*audit trail*).
- **Metadata operasional**: hash token sesi login (`sessions`), hash IP sementara untuk pembatasan laju (`rate_limits`), token operasi sinkronisasi (`sync_operations`), dan undangan privat pasangan.

## 2. Siapa yang Dapat Melihat Data

- **Anggota ruang keluarga (maksimal 2 orang)**: setelah seseorang menerima undangan sah dari pemilik ruang, kedua anggota dapat melihat seluruh data keuangan dalam ruang keluarga tersebut.
- **Tanpa tautan publik**: dashboard, ringkasan, transaksi, dan cadangan tidak pernah dapat diakses melalui tautan publik tanpa login.
- **Operator / pengelola hosting**: aplikasi ini **belum menggunakan enkripsi ujung-ke-ujung (E2EE)**. Pemilik akun Cloudflare yang mengelola D1, KV, dan R2 secara teknis dapat mengakses database dan bucket cadangan. Kebijakan akses operator diatur oleh pemilik infrastruktur dan runbook operasional.

## 3. Penyimpanan Offline di Perangkat

- Untuk kebutuhan PWA dan pencatatan offline terbatas, browser menyimpan cache shell (`sw.js`, tanpa `/api/*` atau `/auth/*`) serta database lokal **IndexedDB** yang dipartisi per akun dan ruang (`azbudget:u:<userId>:h:<householdId>`).
- Saat pengguna keluar (*logout*) atau berganti akun, partisi IndexedDB dan cache sesi lokal dihapus. Jika masih ada draf offline tertunda saat akan keluar, aplikasi meminta konfirmasi untuk menyinkronkan, mengekspor JSON draf, atau membuangnya terlebih dahulu.
- Pada perangkat bersama, pengguna disarankan selalu menekan **Keluar** setelah selesai memakai browser.

## 4. File Ekspor dan Cadangan

- **Ekspor JSON** memuat seluruh data ruang keluarga untuk kebutuhan migrasi/restore, tanpa email, token sesi, atau rahasia OIDC.
- **Ekspor CSV** hanya ditujukan untuk dibaca di spreadsheet dan diberi catatan eksplisit bahwa CSV **bukan cadangan pemulihan penuh**.
- File yang sudah diunduh berada di luar kendali server; lindungi file ekspor Anda karena berisi informasi keuangan keluarga yang sensitif.

## 5. Penghapusan dan Retensi

- Pemilik ruang dapat menghapus ruang keluarga dari menu **Pengaturan & Data** dengan mengetik konfirmasi eksplisit (`HAPUS RUANG` atau nama ruang). Penghapusan menandai ruang tidak aktif (`deleted_at`) dan membersihkan permanen setelah masa tunggu 7 hari lewat job pemeliharaan otomatis.
- Ringkasan masa simpan data lainnya dijelaskan di [`docs/RUNBOOK_BACKUP_RETENTION.md`](docs/RUNBOOK_BACKUP_RETENTION.md).
