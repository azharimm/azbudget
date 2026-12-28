# Checklist Pilot 2 Siklus Bulanan AzBudget

Dokumen ini digunakan saat menjalankan **pilot keluarga dua siklus bulanan penuh** (`DEV_PLAN` §Phase 7 #5) setelah kredensial produksi dan lingkungan Cloudflare siap.

## 1. Tujuan Pilot

Membuktikan AzBudget nyaman dipakai dua anggota dengan kebiasaan pencatatan berbeda selama dua bulan kalender berturut-turut, menjaga akurasi hitungan uang, dan memvalidasi keandalan sinkronisasi serta penutupan bulan di perangkat nyata.

## 2. Indikator Keberhasilan yang Diukur

| Indikator | Target / Fokus Ukur | Cara Pencatatan |
|---|---|---|
| Kecepatan pembaruan 1 pos (HP) | `<= 60 detik` dari buka aplikasi sampai tersimpan | Catat waktu mulai buka `/catat` sampai toast tersimpan muncul untuk transaksi detail maupun laporan ringkas |
| Respons input lokal di HP | `< 300 ms` saat ketik/ubah nominal di perangkat | Amati lag di HP 360-390 px, termasuk saat mode offline |
| Pemahaman sisa budget vs sisa uang | Kedua anggota bisa menjelaskan selisih antara budget tersisa, saldo rekening, dan dana tujuan | Tanyakan setelah akhir minggu ke-2 dan saat review bulanan |
| Ketepatan kelengkapan sebelum tutup bulan | Banner kelengkapan membantu menemukan pos belum dilaporkan atau rekening belum dicek | Cek jumlah peringatan yang muncul sebelum penutupan Siklus 1 & 2 |
| Kebenaran hitungan uang & konflik | Selisih Rp0 antara catatan nyata dan angka aplikasi; tidak ada data hilang/tertimpa saat sinkronisasi | Bandingkan saldo bank/kantong nyata saat pemeriksaan saldo & audit perubahan |
| Kelancaran review 7 langkah & salin bulan | Kedua anggota dapat membuka review, menandai "sudah membaca" secara mandiri, lalu menyalin rencana ke bulan ke-2 | Catat hambatan UX atau istilah yang membingungkan |

## 3. Alur Eksekusi Pilot

### Siklus 1 (Bulan 1)
1. Pemilik ruang onboarding 4 langkah tanpa data contoh, mengundang pasangan lewat tautan privat, pasangan bergabung.
2. Catat aktivitas nyata (detail + laporan ringkas total/kantong + transfer + alokasi tujuan).
3. Lakukan minimal 1 sesi pencatatan offline di HP lalu sinkronkan kembali saat online.
4. Uji pemeriksaan saldo rekening di akhir bulan.
5. Jalankan review 7 langkah dan tutup bulan (lengkapa atau konfirmasi eksplisit bila ada yang belum lengkap).
6. Unduh cadangan JSON dari Pengaturan & cek keutuhannya.

### Siklus 2 (Bulan 2)
1. Buka/salin rencana dari banner penutupan Bulan 1 ke Bulan 2 (pastikan saldo awal dan transfer tidak ikut mengganda).
2. Jalankan pencatatan rutin selama bulan ke-2, termasuk minimal satu kondisi dua perangkat/revisi berdekatan bila muncul konflik.
3. Tutup Bulan 2, lalu jalankan 1 kali uji restore arsip R2 (atau file JSON) ke ruang uji kosong.

## 4. Keputusan yang Dikunci Setelah Pilot

- [ ] Keputusan rilis publik vs tetap pemakaian privat keluarga.
- [ ] Konfirmasi akhir kebijakan retensi data (`DEV_PLAN` §9.2: sesi 30 hari, undangan 7 hari, `sync_operations` 90 hari, R2 30 hari, soft-delete 7 hari).
- [ ] Penetapan domain final dan konfigurasi resource Cloudflare produksi (`DB`, `OAUTH_KV`, `BACKUPS`, `JOBS_QUEUE`) + secret Google OAuth produksi.
- [ ] Keputusan apakah versi bahasa Inggris atau opsi self-host diperlukan setelah pilot.

## 5. Log Blocker & Temuan Pilot

| Tanggal | Siklus | Deskripsi singkat / Gejala | Dampak (Data / Hitungan / UX) | Status |
|---|---|---|---|---|
| _contoh_ | _Siklus 1_ | _Isi temuan nyata di sini saat pilot berjalan_ | _- _ | _Terbuka / Selesai_ |
