import {
  createRootRoute,
  HeadContent,
  Link,
  Outlet,
  Scripts,
  useNavigate,
  useRouterState,
} from '@tanstack/react-router'
import { useEffect, type CSSProperties, type ReactNode } from 'react'
import { AppChrome } from '@/components/app-shell'
import { LocaleProvider, useLocale } from '@/components/providers/locale-provider'
import { SessionProvider, useSession } from '@/components/providers/session-provider'
import { SyncProvider, useSync } from '@/components/providers/sync-provider'
import { ThemeProvider } from '@/components/providers/theme-provider'
import { ToastProvider } from '@/components/providers/toast-provider'
import { GoogleSignInButton, PublicNav } from '@/components/public-nav'
import { Icon } from '@/components/icon'
import { createThemeInitScript } from '@/lib/theme'
import appCss from '@/styles/index.css?url'

const DEFAULT_TITLE = 'AzBudget — Ringkasan Keluarga'

const APP_PATHS = new Set(['/budget', '/catat', '/ringkas', '/riwayat', '/tujuan', '/rekening', '/pengaturan'])

export const Route = createRootRoute({
  head: () => ({
    meta: [
      { charSet: 'utf-8' },
      { name: 'viewport', content: 'width=device-width, initial-scale=1' },
      { name: 'color-scheme', content: 'light dark' },
      { name: 'theme-color', content: '#0f766e' },
      { name: 'application-name', content: 'AzBudget' },
      { name: 'apple-mobile-web-app-title', content: 'AzBudget' },
      {
        name: 'description',
        content:
          'AzBudget — aplikasi keuangan keluarga untuk pasangan dengan kebiasaan mencatat berbeda.',
      },
      { title: DEFAULT_TITLE },
    ],
    links: [
      { rel: 'stylesheet', href: appCss },
      { rel: 'manifest', href: '/manifest.webmanifest' },
      { rel: 'icon', type: 'image/svg+xml', href: '/favicon.svg' },
    ],
  }),
  shellComponent: RootDocument,
  component: RootLayout,
  notFoundComponent: NotFoundPage,
})

function RootDocument({ children }: { children: ReactNode }) {
  return (
    <html lang="id" suppressHydrationWarning>
      <head>
        {/* Applies theme (and, in dev, the EN preview flag) before first paint. */}
        <script dangerouslySetInnerHTML={{ __html: createThemeInitScript() }} />
        <HeadContent />
      </head>
      <body>
        <ThemeProvider>
          <LocaleProvider>
            <ToastProvider>
              <SessionProvider>
                <SyncProvider>
                  <div className="bgfx" aria-hidden="true">
                    <i />
                  </div>
                  {children}
                </SyncProvider>
              </SessionProvider>
            </ToastProvider>
          </LocaleProvider>
        </ThemeProvider>
        <Scripts />
      </body>
    </html>
  )
}

function RootLayout() {
  const pathname = useRouterState({ select: (state) => state.location.pathname })
  const { status, me, sessionExpired } = useSession()
  const { swUpdateAvailable, applySwUpdate } = useSync()
  const navigate = useNavigate()
  const { t } = useLocale()

  const isMember = status === 'authenticated' && Boolean(me?.membership)
  const isAppPath = APP_PATHS.has(pathname)
  const showApp = isAppPath || (pathname === '/' && isMember)

  useEffect(() => {
    if (!isAppPath || isMember || sessionExpired) return
    if (status === 'anonymous') {
      void navigate({ to: '/', replace: true })
      return
    }
    if (status === 'authenticated' && me && !me.membership) {
      const target = me.previousMembership?.status === 'removed' ? '/' : '/onboarding'
      void navigate({ to: target, replace: true })
    }
  }, [isAppPath, isMember, sessionExpired, status, me, navigate])

  if (isAppPath && sessionExpired && status === 'anonymous') {
    return (
      <>
        <PublicNav />
        <main className="wrap" id="main" tabIndex={-1} style={{ paddingTop: 'var(--s6)', paddingBottom: 'var(--s8)' }}>
          <section className="state card" data-testid="session-expired-guard">
            <span className="big" aria-hidden="true">
              <Icon name="lock" />
            </span>
            <span className="eyebrow">Perlu login ulang</span>
            <h1 style={{ fontSize: 'var(--fs-2xl)' }}>Sesi berakhir — draf lokal Anda tetap aman</h1>
            <p className="muted">
              Masuk kembali dengan akun Google yang sama untuk melanjutkan sinkronisasi. Data lokal di
              perangkat tidak dihapus saat sesi kedaluwarsa.
            </p>
            <GoogleSignInButton next={pathname} label="Masuk ulang dengan Google" />
          </section>
        </main>
      </>
    )
  }

  if (showApp) {
    if (!isMember) {
      return (
        <main className="wrap" id="main" tabIndex={-1} style={{ paddingTop: 'var(--s7)', paddingBottom: 'var(--s8)' }}>
          <div className="state card" data-testid="app-loading">
            <span className="eyebrow">AzBudget</span>
            <h1 style={{ fontSize: 'var(--fs-2xl)' }}>{t('Loading family space...', 'Memuat ruang keluarga...')}</h1>
            <div className="sk" style={{ height: 14, width: 220 }} />
          </div>
        </main>
      )
    }

    return (
      <div className="shell">
        <AppChrome />
        <main className="main" id="main" tabIndex={-1}>
          {swUpdateAvailable ? (
            <div className="banner info" data-testid="sw-update-banner" style={{ marginBottom: 'var(--s4)' }}>
              <Icon name="refresh-cw" />
              <div>
                <b>Pembaruan aplikasi tersedia</b>
                <span className="muted" style={{ display: 'block', fontSize: 13 }}>
                  Draf dan data lokal Anda tetap aman saat memuat ulang versi baru.
                </span>
              </div>
              <div className="acts">
                <button type="button" className="btn primary" onClick={applySwUpdate}>
                  Muat ulang versi baru
                </button>
              </div>
            </div>
          ) : null}
          <Outlet />
        </main>
      </div>
    )
  }

  const isLanding = pathname === '/'
  const isOnboarding = pathname === '/onboarding'
  const mainClassName = isLanding ? 'wrap lnd' : 'wrap'
  const publicStyle: CSSProperties | undefined = isLanding
    ? undefined
    : pathname.startsWith('/auth/') || pathname.startsWith('/invite/')
      ? { paddingTop: 'var(--s6)', paddingBottom: 'var(--s8)' }
      : { paddingTop: 'var(--s5)', paddingBottom: 'var(--s8)', ...(isOnboarding ? { maxWidth: 780 } : {}) }

  return (
    <>
      <PublicNav />
      <main className={mainClassName} id="main" tabIndex={-1} style={publicStyle}>
        <Outlet />
      </main>
    </>
  )
}

function NotFoundPage() {
  const { t } = useLocale()
  return (
    <section className="state card" style={{ marginTop: 'var(--s6)' }}>
      <span className="big" aria-hidden="true">
        <span style={{ font: '800 26px/1 var(--f-mono)' }}>404</span>
      </span>
      <span className="eyebrow">{t('Page not found', 'Halaman tidak ditemukan')}</span>
      <h1 style={{ fontSize: 'var(--fs-2xl)' }}>{t('This page does not exist', 'Halaman ini tidak ada')}</h1>
      <p className="muted">
        {t(
          'Check the address or head back to the AzBudget landing page.',
          'Periksa alamatnya atau kembali ke halaman utama AzBudget.',
        )}
      </p>
      <Link to="/" className="btn primary">
        {t('Back to landing', 'Kembali ke beranda')}
      </Link>
    </section>
  )
}
