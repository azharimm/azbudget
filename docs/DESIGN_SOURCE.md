# Sumber Desain AzBudget

Dokumen ini mencatat asal-usul seluruh basis desain di repo supaya bisa ditelusuri dan dibandingkan dengan mockup aslinya. Tidak ada komponen visual yang dirancang ulang dari nol di Phase 0.

## Sumber

| Bahan | Lokasi | Pemilik |
| --- | --- | --- |
| Mockup HTML/CSS/JS + screenshot | `/data/OpenBot/Shared/azbudget-mockup` (di mesin ini; path `/home/ubuntu/shared_openbot_data/azbudget-mockup` yang disebut pemilik tidak tersedia) | Leon |
| PRD produk (v0.1) | `/data/OpenBot/Shared/PRD_AzBudget.md` | Rhaegar |
| Rencana pengembangan | `docs/DEV_PLAN_AzBudget.md` | Micah, disetujui pemilik |

File yang disalin dari mockup dan status kesamaannya (dicek dengan `diff`/`cmp` saat Phase 0):

| File di repo | Sumber di mockup | Status |
| --- | --- | --- |
| `src/styles/components.css` | `src/components.css` | identik byte-per-byte |
| `src/styles/app.css` | `src/app.css` | identik byte-per-byte |
| `src/styles/brand.json` | `src/brand.json` | identik byte-per-byte |
| `src/styles/tokens.css` | `src/tokens.css` | token warna, spacing, radius, shadow identik; blok `@font-face` diganti (lihat di bawah) |
| `public/brand/*.svg` (7 file) | `brand/*.svg` | identik |
| `public/favicon.svg` | `favicon.svg` | identik |
| `public/icons/*.svg` (73 file) + `LICENSE` | `icons/` | identik (Lucide Icons, ISC License) |
| `public/icons/sprite.svg` | dibuat oleh `scripts/build-icon-sprite.ts` dari 73 SVG di atas | turunan, bukan file mockup |
| `public/fonts/PlusJakartaSans-latin.woff2` | Google Fonts (latin subset, variable weight 200-800) | pengganti `fonts/PlusJakartaSans-ExtraBold.ttf` milik mockup |
| `public/fonts/JetBrainsMono-latin.woff2` | Google Fonts (latin subset, variable weight 100-800) | mockup hanya menyebut JetBrains Mono tanpa file lokal |
| `public/fonts/*-OFL.txt` | teks SIL Open Font License 1.1 dari Google Fonts | lisensi font |

## Perubahan yang disengaja

1. **Font (`tokens.css`).** Mockup memuat Plus Jakarta Sans ExtraBold dari `fonts/PlusJakartaSans-ExtraBold.ttf` (satu weight, di mesin ini tidak tersedia sehingga screenshot mockup memakai font fallback/sintetis untuk sebagian teks) dan JetBrains Mono tanpa file lokal. Di aplikasi, kedua font dibundel sebagai woff2 variable latin subset dengan `font-display: swap` dan URL relatif `/fonts/...`; tidak ada request ke Google Fonts saat runtime. Dua baris komentar di atas blok `@font-face` dan blok itu sendiri adalah satu-satunya perbedaan `tokens.css` dari mockup. Karena font asli sekarang benar-benar dimuat, ketebalan dan lebar huruf pada screenshot aplikasi sedikit berbeda dari screenshot mockup (lihat `docs/PHASE_0_VERIFICATION.md`).
2. **Sprite ikon.** Mockup meng-inline seluruh sprite SVG di setiap halaman. Aplikasi menyimpan sprite yang sama di `public/icons/sprite.svg` dan merujuknya lewat `<use href="/icons/sprite.svg#i-<nama>">` melalui komponen `src/components/icon.tsx`. Render ikon diverifikasi di Playwright (ukuran 18x18 dan tampil benar).
3. **Token dan CSS tetap sumber kebenaran.** Semua warna, spacing, radius, shadow, tipografi, dan kelas komponen berasal dari `tokens.css`, `components.css`, dan `app.css` tanpa perubahan. Tidak ada Tailwind/shadcn di MVP. `src/styles/shell.css` hanya berisi dua tambahan kecil untuk elemen interaktif React (`button.sync-chip{cursor:pointer}` dan `.main:focus{outline:none}`); `src/styles/index.css` hanya mengimpor kelima file tersebut.
4. **Skrip tema awal.** `public/theme-init.js` milik mockup tidak disalin; fungsinya diganti skrip inline `createThemeInitScript()` di `src/lib/theme.ts` yang disuntikkan di `<head>` oleh `src/routes/__root.tsx` agar tema dan bahasa diterapkan sebelum paint pertama.
5. **Chrome demo tidak ikut dikirim.** `statebar` (pemilih state mockup), tag "Data contoh" melayang, peta layar, kursor palsu, dan perilaku reveal-on-scroll milik mockup tidak ada di aplikasi. Kelas `.reveal` masih ada di `components.css` (file identik) tetapi tidak dipakai.
6. **Toggle bahasa ID/EN hanya untuk pengembangan.** Di mockup, `.langsw` selalu tampil. Di aplikasi, toggle itu hanya dirender saat `import.meta.env.DEV` (`isDevPreview()` di `src/lib/runtime.ts`), jadi cocok dengan screenshot mockup saat `bun run dev` tetapi tidak muncul di build produksi maupun e2e. Semua teks UI memakai pasangan `t(en, id)` dari mockup dan default-nya Bahasa Indonesia.
7. **Tautan navigasi.** Di mockup, tautan mengarah ke file `.html` statis. Di aplikasi, tautan sidebar, tab bawah, dan baris contoh memakai router TanStack (`/`, `/budget`, `/catat`, `/tujuan`, `/rekening`, `/pengaturan`); lima rute terakhir masih halaman placeholder Phase 0.

## Yang belum disalin

Halaman mockup selain `ringkasan.html` (landing, auth, onboarding, budget, catat, tujuan, rekening, pengaturan, dan modal `add-funding`) belum di-port. Itu pekerjaan Phase 2 sampai Phase 4 sesuai `docs/DEV_PLAN_AzBudget.md`. `ringkasan.html` di Phase 0 hanya di-port sebagai shell + halaman contoh statis dengan data ilustratif; belum ada logika bisnis atau data pengguna.
