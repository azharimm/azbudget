import { Link } from '@tanstack/react-router'
import { useEffect, useRef, useState } from 'react'
import { useSession } from '@/components/providers/session-provider'
import { useTheme } from '@/components/providers/theme-provider'
import { GoogleSignInButton } from '@/components/public-nav'
import { cx } from '@/lib/cx'

function Shot({
  name,
  width,
  height,
  alt,
  eager = false,
  isDark,
}: {
  name: string
  width: number
  height: number
  alt: string
  eager?: boolean
  isDark: boolean
}) {
  const media = isDark ? 'all' : 'not all'
  return (
    <picture className="shot" data-shot={name}>
      <source type="image/webp" media={media} srcSet={`/landing/img/${name}-dark.webp`} />
      <source type="image/webp" srcSet={`/landing/img/${name}-light.webp`} />
      <source media={media} srcSet={`/landing/img/${name}-dark.png`} />
      <img
        src={`/landing/img/${name}-light.png`}
        width={width}
        height={height}
        alt={alt}
        fetchPriority={eager ? 'high' : undefined}
        loading={eager ? undefined : 'lazy'}
        decoding="async"
      />
    </picture>
  )
}

function LpIcon({ id, className }: { id: string; className?: string }) {
  return (
    <svg className={cx('ic', className)} aria-hidden="true" focusable="false">
      <use href={`#lp-${id}`} />
    </svg>
  )
}

export function LandingPage() {
  const { status, me } = useSession()
  const { resolvedTheme, setPreference } = useTheme()
  const isDark = resolvedTheme === 'dark'
  const authenticatedNoSpace = status === 'authenticated' && me !== null && !me.membership
  const appHref = authenticatedNoSpace ? '/onboarding' : '/api/auth/google/start?next=%2F'

  const [menuOpen, setMenuOpen] = useState(false)
  const navBarRef = useRef<HTMLElement | null>(null)
  const menuBtnRef = useRef<HTMLButtonElement | null>(null)
  const rootRef = useRef<HTMLDivElement | null>(null)

  useEffect(() => {
    function onDocClick(e: MouseEvent) {
      if (navBarRef.current && !navBarRef.current.contains(e.target as Node)) {
        setMenuOpen(false)
      }
    }
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === 'Escape' && menuOpen) {
        setMenuOpen(false)
        menuBtnRef.current?.focus()
      }
    }
    document.addEventListener('click', onDocClick)
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('click', onDocClick)
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [menuOpen])

  useEffect(() => {
    const root = rootRef.current
    if (!root) return
    if (
      !('IntersectionObserver' in window) ||
      window.matchMedia('(prefers-reduced-motion: reduce)').matches
    ) {
      return
    }
    const io = new IntersectionObserver(
      (entries) => {
        for (const en of entries) {
          if (en.isIntersecting) {
            en.target.classList.add('in')
            io.unobserve(en.target)
          }
        }
      },
      { rootMargin: '0px 0px -8% 0px' },
    )
    root.querySelectorAll('.reveal').forEach((el) => {
      if (el.getBoundingClientRect().top > window.innerHeight) {
        el.classList.add('pre')
        io.observe(el)
      }
    })
    return () => io.disconnect()
  }, [])

  return (
    <div ref={rootRef} className={cx('lp', isDark && 'is-dark')} id="atas">
      <svg width="0" height="0" style={{ position: 'absolute' }} aria-hidden="true" focusable="false">
        <defs>
          <symbol id="lp-arrow-left-right" viewBox="0 0 24 24">
            <path d="M8 3 4 7l4 4" />
            <path d="M4 7h16" />
            <path d="m16 21 4-4-4-4" />
            <path d="M20 17H4" />
          </symbol>
          <symbol id="lp-banknote" viewBox="0 0 24 24">
            <rect width="20" height="12" x="2" y="6" rx="2" />
            <circle cx="12" cy="12" r="2" />
            <path d="M6 12h.01M18 12h.01" />
          </symbol>
          <symbol id="lp-chart-pie" viewBox="0 0 24 24">
            <path d="M21 12c.552 0 1.005-.449.95-.998a10 10 0 0 0-8.953-8.951c-.55-.055-.998.398-.998.95v8a1 1 0 0 0 1 1z" />
            <path d="M21.21 15.89A10 10 0 1 1 8 2.83" />
          </symbol>
          <symbol id="lp-check" viewBox="0 0 24 24">
            <path d="M20 6 9 17l-5-5" />
          </symbol>
          <symbol id="lp-chevron-down" viewBox="0 0 24 24">
            <path d="m6 9 6 6 6-6" />
          </symbol>
          <symbol id="lp-clipboard-check" viewBox="0 0 24 24">
            <rect width="8" height="4" x="8" y="2" rx="1" ry="1" />
            <path d="M16 4h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2" />
            <path d="m9 14 2 2 4-4" />
          </symbol>
          <symbol id="lp-clock" viewBox="0 0 24 24">
            <circle cx="12" cy="12" r="10" />
            <path d="M12 6v6l4 2" />
          </symbol>
          <symbol id="lp-coins" viewBox="0 0 24 24">
            <path d="M13.744 17.736a6 6 0 1 1-7.48-7.48" />
            <path d="M15 6h1v4" />
            <path d="m6.134 14.768.866-.5 2 3.464" />
            <circle cx="16" cy="8" r="6" />
          </symbol>
          <symbol id="lp-download" viewBox="0 0 24 24">
            <path d="M12 15V3" />
            <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
            <path d="m7 10 5 5 5-5" />
          </symbol>
          <symbol id="lp-history" viewBox="0 0 24 24">
            <path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8" />
            <path d="M3 3v5h5" />
            <path d="M12 7v5l4 2" />
          </symbol>
          <symbol id="lp-info" viewBox="0 0 24 24">
            <circle cx="12" cy="12" r="10" />
            <path d="M12 16v-4" />
            <path d="M12 8h.01" />
          </symbol>
          <symbol id="lp-landmark" viewBox="0 0 24 24">
            <path d="M10 18v-7" />
            <path d="M11.119 2.205a2 2 0 0 1 1.762 0l7.84 3.846A.5.5 0 0 1 20.5 7h-17a.5.5 0 0 1-.22-.949z" />
            <path d="M14 18v-7" />
            <path d="M18 18v-7" />
            <path d="M3 22h18" />
            <path d="M6 18v-7" />
          </symbol>
          <symbol id="lp-layout-dashboard" viewBox="0 0 24 24">
            <rect width="7" height="9" x="3" y="3" rx="1" />
            <rect width="7" height="5" x="14" y="3" rx="1" />
            <rect width="7" height="9" x="14" y="12" rx="1" />
            <rect width="7" height="5" x="3" y="16" rx="1" />
          </symbol>
          <symbol id="lp-lock" viewBox="0 0 24 24">
            <rect width="18" height="11" x="3" y="11" rx="2" ry="2" />
            <path d="M7 11V7a5 5 0 0 1 10 0v4" />
          </symbol>
          <symbol id="lp-menu" viewBox="0 0 24 24">
            <path d="M4 6h16" />
            <path d="M4 12h16" />
            <path d="M4 18h16" />
          </symbol>
          <symbol id="lp-moon" viewBox="0 0 24 24">
            <path d="M20.985 12.486a9 9 0 1 1-9.473-9.472c.405-.022.617.46.402.803a6 6 0 0 0 8.268 8.268c.344-.215.825-.004.803.401" />
          </symbol>
          <symbol id="lp-pencil" viewBox="0 0 24 24">
            <path d="M21.174 6.812a1 1 0 0 0-3.986-3.987L3.842 16.174a2 2 0 0 0-.5.83l-1.321 4.352a.5.5 0 0 0 .623.622l4.353-1.32a2 2 0 0 0 .83-.497z" />
            <path d="m15 5 4 4" />
          </symbol>
          <symbol id="lp-plus" viewBox="0 0 24 24">
            <path d="M5 12h14" />
            <path d="M12 5v14" />
          </symbol>
          <symbol id="lp-receipt" viewBox="0 0 24 24">
            <path d="M12 17V7" />
            <path d="M16 8h-6a2 2 0 0 0 0 4h4a2 2 0 0 1 0 4H8" />
            <path d="M4 3a1 1 0 0 1 1-1 1.3 1.3 0 0 1 .7.2l.933.6a1.3 1.3 0 0 0 1.4 0l.934-.6a1.3 1.3 0 0 1 1.4 0l.933.6a1.3 1.3 0 0 0 1.4 0l.933-.6a1.3 1.3 0 0 1 1.4 0l.934.6a1.3 1.3 0 0 0 1.4 0l.933-.6A1.3 1.3 0 0 1 19 2a1 1 0 0 1 1 1v18a1 1 0 0 1-1 1 1.3 1.3 0 0 1-.7-.2l-.933-.6a1.3 1.3 0 0 0-1.4 0l-.934.6a1.3 1.3 0 0 1-1.4 0l-.933-.6a1.3 1.3 0 0 0-1.4 0l-.933.6a1.3 1.3 0 0 1-1.4 0l-.934-.6a1.3 1.3 0 0 0-1.4 0l-.933.6a1.3 1.3 0 0 1-.7.2 1 1 0 0 1-1-1z" />
          </symbol>
          <symbol id="lp-refresh-cw" viewBox="0 0 24 24">
            <path d="M3 12a9 9 0 0 1 9-9 9.75 9.75 0 0 1 6.74 2.74L21 8" />
            <path d="M21 3v5h-5" />
            <path d="M21 12a9 9 0 0 1-9 9 9.75 9.75 0 0 1-6.74-2.74L3 16" />
            <path d="M8 16H3v5" />
          </symbol>
          <symbol id="lp-scale" viewBox="0 0 24 24">
            <path d="M12 3v18" />
            <path d="m19 8 3 8a5 5 0 0 1-6 0zV7" />
            <path d="M3 7h1a17 17 0 0 0 8-2 17 17 0 0 0 8 2h1" />
            <path d="m5 8 3 8a5 5 0 0 1-6 0zV7" />
            <path d="M7 21h10" />
          </symbol>
          <symbol id="lp-smartphone" viewBox="0 0 24 24">
            <rect x="6" y="2" width="12" height="20" rx="2" ry="2" />
            <path d="M12 18h.01" />
          </symbol>
          <symbol id="lp-sun" viewBox="0 0 24 24">
            <circle cx="12" cy="12" r="4" />
            <path d="M12 2v2" />
            <path d="M12 20v2" />
            <path d="m4.93 4.93 1.41 1.41" />
            <path d="m17.66 17.66 1.41 1.41" />
            <path d="M2 12h2" />
            <path d="M20 12h2" />
            <path d="m6.34 17.66-1.41 1.41" />
            <path d="m19.07 4.93-1.41 1.41" />
          </symbol>
          <symbol id="lp-target" viewBox="0 0 24 24">
            <circle cx="12" cy="12" r="10" />
            <circle cx="12" cy="12" r="6" />
            <circle cx="12" cy="12" r="2" />
          </symbol>
          <symbol id="lp-trending-up" viewBox="0 0 24 24">
            <path d="M16 7h6v6" />
            <path d="m22 7-8.5 8.5-5-5L2 17" />
          </symbol>
          <symbol id="lp-users" viewBox="0 0 24 24">
            <path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2" />
            <path d="M16 3.128a4 4 0 0 1 0 7.744" />
            <path d="M22 21v-2a4 4 0 0 0-3-3.87" />
            <circle cx="9" cy="7" r="4" />
          </symbol>
          <symbol id="lp-wallet" viewBox="0 0 24 24">
            <path d="M19 7V4a1 1 0 0 0-1-1H5a2 2 0 0 0 0 4h15a1 1 0 0 1 1 1v4h-3a2 2 0 0 0 0 4h3a1 1 0 0 0 1-1v-2a1 1 0 0 0-1-1" />
            <path d="M3 5v14a2 2 0 0 0 2 2h15a1 1 0 0 0 1-1v-4" />
          </symbol>
          <symbol id="lp-wifi-off" viewBox="0 0 24 24">
            <path d="M12 20h.01" />
            <path d="M8.5 16.429a5 5 0 0 1 7 0" />
            <path d="M5 12.859a10 10 0 0 1 5.17-2.69" />
            <path d="M19 12.859a10 10 0 0 0-2.007-1.523" />
            <path d="M2 8.82a15 15 0 0 1 4.177-2.643" />
            <path d="M22 8.82a15 15 0 0 0-11.288-3.764" />
            <path d="m2 2 20 20" />
          </symbol>
          <symbol id="lp-x" viewBox="0 0 24 24">
            <path d="M18 6 6 18" />
            <path d="m6 6 12 12" />
          </symbol>
        </defs>
      </svg>

      <a className="skip" href="#isi">
        Langsung ke isi
      </a>

      <header ref={navBarRef} className={cx('nav-bar', menuOpen && 'open')}>
        <div className="wrap nav-in">
          <a className="brand" href="#atas" aria-label="AzBudget, ke atas halaman">
            <img src="/brand/mark.svg" alt="" width={32} height={32} />
            <span>AzBudget</span>
          </a>

          <nav className="nav-links" id="nav-links" aria-label="Navigasi utama">
            <ul>
              <li>
                <a href="#cara-kerja" onClick={() => setMenuOpen(false)}>
                  Cara kerja
                </a>
              </li>
              <li>
                <a href="#fitur" onClick={() => setMenuOpen(false)}>
                  Fitur
                </a>
              </li>
              <li>
                <a href="#prinsip" onClick={() => setMenuOpen(false)}>
                  Prinsip
                </a>
              </li>
              <li>
                <a href="#privasi" onClick={() => setMenuOpen(false)}>
                  Privasi
                </a>
              </li>
              <li>
                <a href="#faq" onClick={() => setMenuOpen(false)}>
                  Tanya jawab
                </a>
              </li>
              <li className="only-m">
                <a href={appHref} data-cta="app" onClick={() => setMenuOpen(false)}>
                  Buka aplikasi
                </a>
              </li>
            </ul>
          </nav>

          <div className="nav-act">
            <button
              className="icon-btn theme-toggle"
              type="button"
              aria-label="Mode gelap"
              aria-pressed={isDark ? 'true' : 'false'}
              title={isDark ? 'Ganti ke mode terang' : 'Ganti ke mode gelap'}
              onClick={() => setPreference(isDark ? 'light' : 'dark')}
            >
              <LpIcon id="moon" className="i-moon" />
              <LpIcon id="sun" className="i-sun" />
            </button>
            {authenticatedNoSpace ? (
              <Link className="btn btn-sm" to="/onboarding">
                Buka aplikasi
              </Link>
            ) : (
              <a className="btn btn-sm" href={appHref} data-cta="app">
                Buka aplikasi
              </a>
            )}
            <button
              ref={menuBtnRef}
              className="icon-btn menu-toggle"
              type="button"
              aria-label="Menu"
              aria-controls="nav-links"
              aria-expanded={menuOpen ? 'true' : 'false'}
              onClick={() => setMenuOpen((prev) => !prev)}
            >
              <LpIcon id="menu" className="i-menu" />
              <LpIcon id="x" className="i-x" />
            </button>
          </div>
        </div>
      </header>

      <main id="isi">
        <section className="hero" aria-labelledby="hero-t">
          <div className="wrap hero-in">
            <div className="hero-copy">
              <p className="pill">
                <span className="dots" aria-hidden="true">
                  <i />
                  <i />
                </span>
                Budget &amp; tujuan bersama pasangan
              </p>
              <h1 id="hero-t">
                Tahu uang bulan ini tersisa berapa dan <em>tujuan bersama</em> sudah sampai mana,{' '}
                <span className="promise">tanpa harus punya kebiasaan mencatat yang sama.</span>
              </h1>
              <p className="hero-sub">
                Sepakati budget bulanan, lihat sisa atau kelebihan pemakaian, dan pantau tujuan
                finansial berdua. Masing-masing mencatat dengan cara yang cocok buatnya.
              </p>
              <div className="cta-row">
                {authenticatedNoSpace ? (
                  <Link className="btn" to="/onboarding" data-testid="landing-onboarding">
                    <span>Mulai ruang keluarga</span>
                  </Link>
                ) : (
                  <GoogleSignInButton next="/" />
                )}
                <a className="btn btn-sec" href="#cara-kerja">
                  Lihat cara kerjanya
                  <LpIcon id="chevron-down" />
                </a>
              </div>
              <p className="note">
                Setiap anggota masuk dengan akunnya sendiri. Bisa dipakai di browser tanpa instalasi.
              </p>
            </div>
            <figure className="hero-fig">
              <div className="stage">
                <div className="frame f-back">
                  <Shot
                    name="tujuan"
                    width={720}
                    height={1477}
                    alt="Contoh layar Tujuan di AzBudget yang menampilkan progres dana tujuan."
                    eager
                    isDark={isDark}
                  />
                </div>
                <div className="frame f-front">
                  <Shot
                    name="ringkasan-lengkap"
                    width={720}
                    height={1477}
                    alt="Contoh layar Ringkasan di AzBudget yang menampilkan selisih budget bulan ini."
                    eager
                    isDark={isDark}
                  />
                </div>
              </div>
              <figcaption className="caption">
                Tampilan contoh dengan nama dan angka ilustrasi.
              </figcaption>
            </figure>
          </div>
        </section>

        <section className="sec sec-alt" id="cara-kerja" aria-labelledby="cara-t">
          <div className="wrap">
            <div className="head reveal center">
              <p className="eyebrow">Cara kerja</p>
              <h2 id="cara-t">Kebiasaan beda, rencananya tetap satu</h2>
              <p className="lead">
                Setiap pos pemakaian punya caranya sendiri tiap bulan. Kamu bisa memilih detail untuk
                satu pos dan ringkas untuk pos lain.
              </p>
            </div>
            <div className="modes">
              <article className="mode reveal">
                <div className="mode-copy">
                  <p className="tag">
                    <LpIcon id="receipt" />
                    Detail
                  </p>
                  <h3>Untuk yang suka mencatat tiap transaksi</h3>
                  <p className="muted">
                    Catat nominal, rekening, pos, dan tanggal setiap pengeluaran, plus catatan kalau
                    perlu.
                  </p>
                  <ul className="checks">
                    <li>
                      <LpIcon id="check" />
                      <span>Pemasukan, pengeluaran, transfer, dan pengembalian belanja</span>
                    </li>
                    <li>
                      <LpIcon id="check" />
                      <span>Riwayat yang bisa dicari dan difilter</span>
                    </li>
                    <li>
                      <LpIcon id="check" />
                      <span>Pengembalian belanja mengurangi realisasi</span>
                    </li>
                  </ul>
                </div>
                <div className="mode-media">
                  <div className="frame">
                    <Shot
                      name="catat-keluar"
                      width={720}
                      height={1477}
                      alt="Contoh form mencatat pengeluaran secara detail."
                      isDark={isDark}
                    />
                  </div>
                </div>
              </article>

              <article className="mode mode-b reveal">
                <div className="mode-copy">
                  <p className="tag">
                    <LpIcon id="pencil" />
                    Ringkas
                  </p>
                  <h3>Untuk yang lebih nyaman memperbarui sesekali</h3>
                  <p className="muted">
                    Perbarui pemakaian secara berkala, tanpa harus merinci setiap pembelian.
                  </p>
                  <ul className="checks">
                    <li>
                      <LpIcon id="check" />
                      <span>Isi total pemakaian sejak awal bulan</span>
                    </li>
                    <li>
                      <LpIcon id="check" />
                      <span>Atau isi sisa dana, khusus untuk kantong terpisah</span>
                    </li>
                    <li>
                      <LpIcon id="check" />
                      <span>Lihat pratinjau hasilnya sebelum menyimpan</span>
                    </li>
                  </ul>
                </div>
                <div className="mode-media">
                  <div className="frame">
                    <Shot
                      name="perbarui"
                      width={720}
                      height={1477}
                      alt="Contoh form pembaruan ringkas untuk mengisi total pemakaian sejak awal bulan."
                      isDark={isDark}
                    />
                  </div>
                </div>
              </article>
            </div>
            <p className="merge reveal">
              <LpIcon id="layout-dashboard" />
              <span>
                Keduanya masuk ke <strong>satu ringkasan yang sama</strong>, lengkap dengan tanggal
                pembaruan dan penanda pemakaian yang dilaporkan.
              </span>
            </p>
          </div>
        </section>

        <section className="sec" id="fitur" aria-labelledby="fitur-t">
          <div className="wrap">
            <div className="head reveal center">
              <p className="eyebrow">Fitur</p>
              <h2 id="fitur-t">Dari rencana awal bulan sampai review akhir bulan</h2>
              <p className="lead">
                Budget, uang yang tersedia, saldo rekening, dan target tabungan dibedakan supaya tidak
                mudah tercampur.
              </p>
            </div>

            <article className="feat reveal" id="budget" aria-labelledby="budget-t">
              <div className="feat-copy">
                <p className="tag">
                  <LpIcon id="chart-pie" />
                  Budget bulanan
                </p>
                <h3 id="budget-t">Kelihatan pos mana yang masih sisa dan mana yang lewat</h3>
                <p className="muted">
                  Susun pos bulanan lengkap dengan penanggung jawabnya. Tiap pos menampilkan rencana
                  awal, revisi, realisasi, dan selisihnya.
                </p>
                <ul className="checks">
                  <li>
                    <LpIcon id="check" />
                    <span>Nilai minus berarti pemakaian melebihi budget</span>
                  </li>
                  <li>
                    <LpIcon id="check" />
                    <span>Revisi budget tersimpan, dan perbandingan dengan rencana awal tetap ada</span>
                  </li>
                  <li>
                    <LpIcon id="check" />
                    <span>Tambahan dana tidak otomatis mengubah budget</span>
                  </li>
                  <li>
                    <LpIcon id="check" />
                    <span>Salin rencana bulan lalu untuk mulai bulan baru</span>
                  </li>
                </ul>
              </div>
              <div className="feat-media">
                <div className="frame crop">
                  <Shot
                    name="pos-tagihan"
                    width={720}
                    height={1477}
                    alt="Contoh pos budget yang pemakaiannya melebihi budget."
                    isDark={isDark}
                  />
                </div>
              </div>
            </article>

            <article className="feat rev reveal" id="tujuan" aria-labelledby="tujuan-t">
              <div className="feat-copy">
                <p className="tag">
                  <LpIcon id="target" />
                  Tujuan bersama
                </p>
                <h3 id="tujuan-t">Progres dihitung dari dana yang benar-benar disisihkan</h3>
                <p className="muted">
                  Rencana setoran bulan ini dipisahkan dari dana yang sudah dialokasikan. Uang yang
                  baru akan disetor belum dihitung sebagai progres.
                </p>
                <ul className="checks">
                  <li>
                    <LpIcon id="check" />
                    <span>Target nominal dan tanggal boleh diisi, boleh tidak</span>
                  </li>
                  <li>
                    <LpIcon id="check" />
                    <span>Kalau uangnya tetap di rekening yang sama, alokasi hanya menandainya</span>
                  </li>
                  <li>
                    <LpIcon id="check" />
                    <span>Ada peringatan kalau saldo pendukungnya tidak lagi mencukupi</span>
                  </li>
                </ul>
              </div>
              <div className="feat-media">
                <div className="frame crop">
                  <Shot
                    name="tujuan-rumah"
                    width={720}
                    height={1477}
                    alt="Contoh detail tujuan Rumah dengan progres, rencana setoran, dan alokasi aktual."
                    isDark={isDark}
                  />
                </div>
              </div>
            </article>

            <article className="feat reveal" id="rekening" aria-labelledby="rekening-t">
              <div className="feat-copy">
                <p className="tag">
                  <LpIcon id="wallet" />
                  Rekening &amp; aset
                </p>
                <h3 id="rekening-t">Saldo, aset, dan kewajiban dalam satu tampilan</h3>
                <p className="muted">
                  Catat rekening milik sendiri atau bersama. Saldo dilengkapi tanggal pemeriksaan
                  terakhir, dan yang belum lengkap diberi tanda.
                </p>
                <ul className="checks">
                  <li>
                    <LpIcon id="check" />
                    <span>
                      “Kekayaan bersih tercatat” adalah total aset dikurangi kewajiban yang dicatat,
                      beserta tanggalnya
                    </span>
                  </li>
                  <li>
                    <LpIcon id="check" />
                    <span>Pemeriksaan saldo memperlihatkan selisih sebelum dikoreksi</span>
                  </li>
                  <li>
                    <LpIcon id="check" />
                    <span>Cukup nama tampilan, tanpa nomor rekening lengkap</span>
                  </li>
                </ul>
              </div>
              <div className="feat-media">
                <div className="frame crop">
                  <Shot
                    name="rekening"
                    width={720}
                    height={1477}
                    alt="Contoh layar Rekening & Aset dengan kekayaan bersih tercatat dan daftar rekening."
                    isDark={isDark}
                  />
                </div>
              </div>
            </article>

            <div className="accounts reveal" role="group" aria-labelledby="acc-t">
              <div className="acc-head">
                <h3 id="acc-t">Jenis rekening yang bisa dicatat</h3>
                <p className="muted">
                  Pilih jenisnya, lalu pilih nama penyedianya. Kalau tidak ada di daftar, tulis
                  sendiri lewat opsi “Lainnya”.
                </p>
              </div>
              <ul className="acc-grid">
                <li className="acc">
                  <h4>
                    <LpIcon id="landmark" />
                    Bank
                  </h4>
                  <ul className="plogos">
                    <li className="plogo" title="BCA">
                      <img src="/brand/providers/bca.svg" alt="BCA" width={51} height={16} loading="lazy" decoding="async" />
                    </li>
                    <li className="plogo" title="Mandiri">
                      <img src="/brand/providers/mandiri.svg" alt="Mandiri" width={55} height={16} loading="lazy" decoding="async" />
                    </li>
                    <li className="plogo" title="BRI">
                      <img src="/brand/providers/bri.svg" alt="BRI" width={43} height={16} loading="lazy" decoding="async" />
                    </li>
                    <li className="plogo" title="BNI">
                      <img src="/brand/providers/bni.svg" alt="BNI" width={55} height={16} loading="lazy" decoding="async" />
                    </li>
                    <li className="plogo" title="BTN">
                      <img src="/brand/providers/btn.svg" alt="BTN" width={29} height={16} loading="lazy" decoding="async" />
                    </li>
                    <li className="plogo" title="Jenius">
                      <img src="/brand/providers/jenius.svg" alt="Jenius" width={61} height={16} loading="lazy" decoding="async" />
                    </li>
                    <li className="plogo" title="Jago">
                      <img src="/brand/providers/jago.svg" alt="Jago" width={38} height={16} loading="lazy" decoding="async" />
                    </li>
                    <li className="plogo" title="SeaBank">
                      <img src="/brand/providers/seabank.svg" alt="SeaBank" width={50} height={16} loading="lazy" decoding="async" />
                    </li>
                    <li className="plogo" title="SuperBank">
                      <img src="/brand/providers/superbank.svg" alt="SuperBank" width={84} height={13} loading="lazy" decoding="async" />
                    </li>
                  </ul>
                </li>
                <li className="acc">
                  <h4>
                    <LpIcon id="trending-up" />
                    Investasi
                  </h4>
                  <ul className="plogos">
                    <li className="plogo" title="Bibit">
                      <img src="/brand/providers/bibit.svg" alt="Bibit" width={74} height={16} loading="lazy" decoding="async" />
                    </li>
                    <li className="plogo named" title="Stockbit">
                      <img src="/brand/providers/stockbit.png" alt="" width={20} height={16} loading="lazy" decoding="async" />
                      <span>Stockbit</span>
                    </li>
                    <li className="plogo gen amber">
                      <LpIcon id="coins" />
                      <span>Emas</span>
                    </li>
                  </ul>
                </li>
                <li className="acc">
                  <h4>
                    <LpIcon id="banknote" />
                    Tunai
                  </h4>
                  <p className="muted">
                    Untuk uang tunai, misalnya di dompet. Tidak perlu memilih penyedia.
                  </p>
                </li>
                <li className="acc">
                  <h4>
                    <LpIcon id="smartphone" />
                    E-Wallet
                  </h4>
                  <ul className="plogos">
                    <li className="plogo" title="GoPay">
                      <img src="/brand/providers/gopay.svg" alt="GoPay" width={74} height={16} loading="lazy" decoding="async" />
                    </li>
                    <li className="plogo" title="OVO">
                      <img src="/brand/providers/ovo.svg" alt="OVO" width={51} height={16} loading="lazy" decoding="async" />
                    </li>
                    <li className="plogo" title="DANA">
                      <img src="/brand/providers/dana.svg" alt="DANA" width={56} height={16} loading="lazy" decoding="async" />
                    </li>
                    <li className="plogo" title="ShopeePay">
                      <img src="/brand/providers/shopeepay.svg" alt="ShopeePay" width={83} height={16} loading="lazy" decoding="async" />
                    </li>
                  </ul>
                </li>
              </ul>
              <p className="note acc-note">
                <LpIcon id="info" />
                <span>
                  Logo hanya membantu mengenali rekening yang kamu catat manual. Nama dan logo adalah
                  milik masing-masing pemiliknya, dan tidak menunjukkan kerja sama atau koneksi dengan
                  AzBudget.
                </span>
              </p>
            </div>

            <article className="feat rev reveal" id="review" aria-labelledby="review-t">
              <div className="feat-copy">
                <p className="tag">
                  <LpIcon id="clipboard-check" />
                  Review &amp; tutup bulan
                </p>
                <h3 id="review-t">Tinjau dulu sebelum bulannya ditutup</h3>
                <p className="muted">
                  Checklist review membantu kalian memeriksa catatan sebelum bulan dikunci, supaya
                  tidak ada perubahan yang tidak disengaja.
                </p>
                <ul className="checks">
                  <li>
                    <LpIcon id="check" />
                    <span>Periksa pos, saldo, setoran tujuan, dan selisihnya</span>
                  </li>
                  <li>
                    <LpIcon id="check" />
                    <span>
                      Tentukan sisa dana: tetap di rekening, dialokasikan ke tujuan, atau dilanjutkan
                      ke bulan berikutnya
                    </span>
                  </li>
                  <li>
                    <LpIcon id="check" />
                    <span>Simpan catatan review; masing-masing bisa menandai sudah membaca</span>
                  </li>
                  <li>
                    <LpIcon id="check" />
                    <span>Bulan yang sudah ditutup bisa dibuka ulang</span>
                  </li>
                </ul>
              </div>
              <div className="feat-media">
                <div className="frame crop">
                  <Shot
                    name="review"
                    width={720}
                    height={1477}
                    alt="Contoh checklist review bulan dan tombol untuk menutup bulan."
                    isDark={isDark}
                  />
                </div>
              </div>
            </article>
          </div>
        </section>

        <section className="sec band" id="prinsip" aria-labelledby="prinsip-t">
          <div className="wrap">
            <div className="head reveal">
              <p className="eyebrow">Prinsip</p>
              <h2 id="prinsip-t">Alat bantu berdua, bukan penilai</h2>
              <p className="lead">
                Yang penting, budget dan progres tujuan bisa kalian pahami bersama.
              </p>
            </div>
            <ul className="grid4">
              <li className="reveal">
                <span className="ibox">
                  <LpIcon id="scale" />
                </span>
                <h3>Dua cara, sama-sama sah</h3>
                <p>
                  Mencatat detail atau memperbarui secara ringkas sama-sama diterima. Tidak ada label
                  pengguna yang “lebih disiplin”.
                </p>
              </li>
              <li className="reveal">
                <span className="ibox">
                  <LpIcon id="history" />
                </span>
                <h3>Riwayat tanpa penilaian</h3>
                <p>
                  Riwayat menunjukkan siapa yang mencatat perubahan, tanpa skor, leaderboard, atau
                  penilaian kontribusi pasangan.
                </p>
              </li>
              <li className="reveal">
                <span className="ibox">
                  <LpIcon id="clock" />
                </span>
                <h3>Jelas kapan data diperbarui</h3>
                <p>
                  Tanggal pembaruan terlihat, dan pos yang belum dilaporkan tidak dianggap nol. Angka
                  yang belum lengkap diberi tanda.
                </p>
              </li>
              <li className="reveal">
                <span className="ibox">
                  <LpIcon id="arrow-left-right" />
                </span>
                <h3>Uang tidak dihitung dua kali</h3>
                <p>
                  Transfer antar-rekening sendiri tidak menambah pengeluaran. Dana tujuan juga tidak
                  ditambahkan lagi ke total aset.
                </p>
              </li>
            </ul>
          </div>
        </section>

        <section className="sec" id="privasi" aria-labelledby="privasi-t">
          <div className="wrap split">
            <div className="head reveal">
              <p className="eyebrow">Privasi &amp; data</p>
              <h2 id="privasi-t">Data keluarga untuk kalian berdua</h2>
              <p className="lead">
                Rekening, budget, dan tujuan dicatat di satu ruang keluarga untuk maksimal dua anggota.
              </p>
            </div>
            <ul className="grid2">
              <li className="card reveal">
                <span className="ibox">
                  <LpIcon id="users" />
                </span>
                <h3>Semua terlihat bersama</h3>
                <p className="muted">
                  Semua data di ruang keluarga terlihat oleh kedua anggota. Tidak ada rekening
                  tersembunyi.
                </p>
              </li>
              <li className="card reveal">
                <span className="ibox">
                  <LpIcon id="pencil" />
                </span>
                <h3>Diperbarui manual</h3>
                <p className="muted">
                  Tidak ada integrasi bank otomatis. Saldo dan nilai aset kalian perbarui sendiri.
                </p>
              </li>
              <li className="card reveal">
                <span className="ibox">
                  <LpIcon id="lock" />
                </span>
                <h3>Hanya untuk anggota</h3>
                <p className="muted">
                  Login Google hanya memakai identitas dasar, tanpa akses ke Drive atau spreadsheet.
                  Tidak ada tautan publik untuk melihat ringkasan keuangan.
                </p>
              </li>
              <li className="card reveal">
                <span className="ibox">
                  <LpIcon id="download" />
                </span>
                <h3>Bisa diekspor dan dicadangkan</h3>
                <p className="muted">
                  Cadangan JSON bisa dipulihkan ke ruang baru yang kosong. Budget dan transaksi juga
                  bisa diekspor ke CSV, tapi CSV bukan cadangan penuh.
                </p>
              </li>
            </ul>
          </div>
        </section>

        <section className="sec sec-alt" id="pasang" aria-labelledby="pasang-t">
          <div className="wrap">
            <div className="head reveal">
              <p className="eyebrow">Di HP maupun laptop</p>
              <h2 id="pasang-t">Dirancang untuk HP lebih dulu</h2>
              <p className="lead">
                Buka langsung dari browser, atau tambahkan ke layar utama kalau perangkat dan
                browsermu mendukung.
              </p>
            </div>
            <div className="devices reveal">
              <div className="frame desk">
                <Shot
                  name="desktop"
                  width={1600}
                  height={1000}
                  alt="Contoh tampilan Ringkasan AzBudget di layar lebar."
                  isDark={isDark}
                />
              </div>
              <div className="frame side">
                <Shot
                  name="ringkasan-offline"
                  width={720}
                  height={1477}
                  alt="Contoh tampilan Ringkasan saat offline."
                  isDark={isDark}
                />
              </div>
            </div>
            <ul className="grid3">
              <li className="reveal">
                <h3>
                  <LpIcon id="smartphone" />
                  Instalasi tidak wajib
                </h3>
                <p className="muted">
                  Cukup buka lewat browser. Tampilannya menyesuaikan layar HP maupun layar yang lebih
                  lebar.
                </p>
              </li>
              <li className="reveal">
                <h3>
                  <LpIcon id="wifi-off" />
                  Bisa dibaca saat offline
                </h3>
                <p className="muted">
                  Setelah masuk dan memuat data secara online, halaman yang sudah tersimpan bisa
                  dibaca offline. Transaksi detail baru dan draf pembaruan ringkas bisa menunggu
                  koneksi.
                </p>
              </li>
              <li className="reveal">
                <h3>
                  <LpIcon id="refresh-cw" />
                  Tidak ditimpa diam-diam
                </h3>
                <p className="muted">
                  Status sinkronisasi terlihat, dan konflik perlu ditinjau dulu. Beberapa tindakan,
                  seperti mengundang dan menutup bulan, hanya bisa dilakukan saat online.
                </p>
              </li>
            </ul>
          </div>
        </section>

        <section className="sec" id="faq" aria-labelledby="faq-t">
          <div className="wrap split">
            <div className="head reveal">
              <p className="eyebrow">Tanya jawab</p>
              <h2 id="faq-t">Pertanyaan yang mungkin muncul</h2>
            </div>
            <div className="faq">
              <details open>
                <summary>
                  <span>Apakah pasanganku wajib mencatat setiap pengeluaran?</span>
                  <LpIcon id="plus" />
                </summary>
                <p className="muted">
                  Tidak. Pembaruan ringkas bisa dilakukan tanpa merinci pembelian satu per satu. Cukup
                  laporkan total pemakaian sejak awal bulan, atau sisa dana kalau uang untuk pos itu
                  disimpan di kantong terpisah.
                </p>
              </details>
              <details>
                <summary>
                  <span>Cara mencatatnya dipilih per orang atau per pos?</span>
                  <LpIcon id="plus" />
                </summary>
                <p className="muted">
                  Per pos, untuk setiap bulan. Satu pos punya satu cara aktif dalam satu bulan.
                  Sebelum ada catatan, caranya bisa diganti bebas. Setelah ada catatan,
                  penggantiannya berlaku mulai bulan berikutnya.
                </p>
              </details>
              <details>
                <summary>
                  <span>Berapa orang yang bisa bergabung di satu ruang keluarga?</span>
                  <LpIcon id="plus" />
                </summary>
                <p className="muted">
                  Maksimal dua anggota. Kalian berdua bisa mengelola budget dan catatan. Pasangan
                  bergabung lewat undangan pribadi yang hanya berlaku satu kali dan punya masa
                  kedaluwarsa.
                </p>
              </details>
              <details>
                <summary>
                  <span>Bisa mulai sendiri dulu?</span>
                  <LpIcon id="plus" />
                </summary>
                <p className="muted">
                  Bisa. Saat penyiapan awal, undangan untuk pasangan boleh dilewati dulu. Kalau
                  pasanganmu yang mengundang, kamu tinggal memeriksa lalu menerima undangannya.
                </p>
              </details>
              <details>
                <summary>
                  <span>Apakah AzBudget terhubung ke rekening bank?</span>
                  <LpIcon id="plus" />
                </summary>
                <p className="muted">
                  Tidak. Saldo rekening, aset, dan kewajiban kamu perbarui sendiri. Tidak ada
                  sinkronisasi bank atau e-wallet, pengambilan mutasi otomatis, maupun penyimpanan
                  kredensial bank. Nomor rekening lengkap juga tidak diperlukan.
                </p>
              </details>
              <details>
                <summary>
                  <span>Apakah harga emas atau investasi diperbarui otomatis?</span>
                  <LpIcon id="plus" />
                </summary>
                <p className="muted">
                  Tidak. Nilainya kamu isi sendiri beserta tanggal pembaruannya. AzBudget juga tidak
                  menyediakan jual beli atau rekomendasi investasi.
                </p>
              </details>
              <details>
                <summary>
                  <span>Kenapa sisa budget berbeda dengan uang di rekening?</span>
                  <LpIcon id="plus" />
                </summary>
                <p className="muted">
                  Sisa budget adalah selisih antara budget berjalan dan realisasi, jadi belum tentu
                  sama dengan sisa uang. Budget yang belum didanai bisa punya sisa budget tanpa dana
                  tunai yang tersedia. Sebagian saldo rekening juga mungkin sudah dialokasikan untuk
                  tujuan tertentu.
                </p>
              </details>
              <details>
                <summary>
                  <span>Apa yang terjadi kalau kami berdua memperbarui pos yang sama?</span>
                  <LpIcon id="plus" />
                </summary>
                <p className="muted">
                  Kalau dua pembaruan ringkas pada pos yang sama berangkat dari data yang sama,
                  AzBudget menandainya sebagai konflik. Kamu bisa melihat keduanya lalu memilih atau
                  memperbaikinya. Data tidak ditimpa diam-diam.
                </p>
              </details>
              <details>
                <summary>
                  <span>Bagaimana kalau data belum lengkap saat mau tutup bulan?</span>
                  <LpIcon id="plus" />
                </summary>
                <p className="muted">
                  Bulan itu tetap bisa ditutup setelah kamu mengonfirmasinya, dan status bahwa
                  datanya belum lengkap tetap terlihat. Bulan yang sudah ditutup juga bisa dibuka
                  ulang dengan konfirmasi, dan pembukaannya tercatat di riwayat.
                </p>
              </details>
              <details>
                <summary>
                  <span>Mata uang dan bahasa apa yang tersedia?</span>
                  <LpIcon id="plus" />
                </summary>
                <p className="muted">
                  Saat ini nominal memakai rupiah dan aplikasinya berbahasa Indonesia.
                </p>
              </details>
            </div>
          </div>
        </section>

        <section className="final" aria-labelledby="final-t">
          <div className="wrap">
            <div className="final-in reveal">
              <svg
                className="illus"
                viewBox="22 34 156 100"
                aria-hidden="true"
                fill="none"
                stroke="var(--il-line)"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
              >
                <ellipse cx="100" cy="124" rx="72" ry="7" fill="var(--il-ground)" stroke="none" />
                <path d="M54 78 100 42l46 36v46H54Z" fill="var(--il-paper)" />
                <path d="M46 84 100 40l54 44-6 7-48-39-48 39Z" fill="var(--il-green)" />
                <circle cx="84" cy="86" r="9" fill="var(--il-sand)" />
                <path d="M70 124v-10a14 14 0 0 1 28 0v10Z" fill="var(--il-green2)" />
                <circle cx="116" cy="86" r="9" fill="var(--il-sand)" />
                <path d="M102 124v-10a14 14 0 0 1 28 0v10Z" fill="var(--il-amber)" />
              </svg>
              <h2 id="final-t">Atur keuangan rumah, berdua</h2>
              <p>
                Buat ruang keluarga dan undang pasanganmu, atau bergabung lewat undangan darinya.
              </p>
              {authenticatedNoSpace ? (
                <Link className="btn" to="/onboarding">
                  <span>Mulai ruang keluarga</span>
                </Link>
              ) : (
                <a className="gbtn" href="/api/auth/google/start?next=%2F" data-cta="google">
                  <img src="/brand/google-g.svg" alt="" width={20} height={20} />
                  <span>Lanjutkan dengan Google</span>
                </a>
              )}
            </div>
          </div>
        </section>
      </main>

      <footer className="foot">
        <div className="wrap foot-in">
          <div className="foot-brand">
            <a className="brand" href="#atas" aria-label="AzBudget, ke atas halaman">
              <img src="/brand/mark.svg" alt="" width={32} height={32} />
              <span>AzBudget</span>
            </a>
            <p className="muted">
              Aplikasi keuangan keluarga untuk pasangan dengan kebiasaan mencatat berbeda.
            </p>
          </div>
          <nav aria-label="Navigasi footer">
            <ul>
              <li>
                <a href="#cara-kerja">Cara kerja</a>
              </li>
              <li>
                <a href="#fitur">Fitur</a>
              </li>
              <li>
                <a href="#privasi">Privasi</a>
              </li>
              <li>
                <a href="#faq">Tanya jawab</a>
              </li>
              <li>
                <a href={appHref} data-cta="app">
                  Buka aplikasi
                </a>
              </li>
            </ul>
          </nav>
        </div>
        <div className="wrap foot-bot">
          <p>© 2026 AzBudget</p>
          <p>
            Dibuat oleh{' '}
            <a href="https://www.azharimm.web.id/" rel="author">
              azharimm
            </a>
          </p>
        </div>
      </footer>
    </div>
  )
}
