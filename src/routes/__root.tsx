import {
  createRootRoute,
  HeadContent,
  Link,
  Outlet,
  Scripts,
  useNavigate,
  useRouterState,
} from '@tanstack/react-router'
import { useEffect, type ReactNode } from 'react'
import { AppMobileBottom, AppSidebar, AppTopBar, CatatMenuSheet, useCatatSheet } from '@/components/app-shell'
import { Icon } from '@/components/icon'
import { Illustration } from '@/components/illustration'
import { LocaleProvider } from '@/components/providers/locale-provider'
import { SessionProvider, useSession } from '@/components/providers/session-provider'
import { SyncProvider, useSync } from '@/components/providers/sync-provider'
import { ThemeProvider } from '@/components/providers/theme-provider'
import { ToastProvider } from '@/components/providers/toast-provider'
import { GoogleSignInButton } from '@/components/public-nav'
import { cx } from '@/lib/cx'
import { pageTitleForPath } from '@/lib/navigation'
import { createThemeInitScript } from '@/lib/theme'
import { useTabSwipeNavigation } from '@/lib/use-tab-swipe'
import appCss from '@/styles/index.css?url'

const DEFAULT_TITLE = 'AzBudget — Ringkasan Keluarga'

const APP_PATHS = new Set(['/budget', '/catat', '/ringkas', '/riwayat', '/tujuan', '/rekening', '/pengaturan'])
const WIDE_PATHS = new Set(['/', '/budget', '/tujuan', '/rekening', '/riwayat'])

export const Route = createRootRoute({
  head: () => ({
    meta: [
      { charSet: 'utf-8' },
      { name: 'viewport', content: 'width=device-width, initial-scale=1' },
      { name: 'color-scheme', content: 'light dark' },
      { name: 'theme-color', content: '#1F5C4B' },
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
        <script dangerouslySetInnerHTML={{ __html: createThemeInitScript() }} />
        <HeadContent />
      </head>
      <body>
        <ThemeProvider>
          <LocaleProvider>
            <ToastProvider>
              <SessionProvider>
                <SyncProvider>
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
  const { open: catatOpen, openSheet: openCatat, closeSheet: closeCatat } = useCatatSheet()

  const isMember = status === 'authenticated' && Boolean(me?.membership)
  const isAppPath = APP_PATHS.has(pathname)
  const showApp = isAppPath || (pathname === '/' && isMember)
  const { isMainTab } = pageTitleForPath(pathname)

  const swipeHandlers = useTabSwipeNavigation({
    enabled: showApp && isMember && isMainTab && !catatOpen,
    pathname,
    onNavigate: (to) => {
      void navigate({ to })
    },
  })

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
      <div className="auth" data-testid="session-expired-guard">
        <div>
          <span className="brand">
            <img src="/brand/mark.svg" alt="" width={32} height={32} />
            <span>AzBudget</span>
          </span>
        </div>
        <main className="body" style={{ padding: 0 }}>
          <Illustration name="lockbad" />
          <div className="col" style={{ gap: 10, textAlign: 'center' }}>
            <h1 className="title-xl">Sesi berakhir</h1>
            <p className="muted">
              Draf lokalmu tetap aman. Masuk kembali dengan akun Google yang sama untuk melanjutkan sinkronisasi.
            </p>
          </div>
        </main>
        <div className="foot">
          <GoogleSignInButton next={pathname} label="Masuk ulang dengan Google" />
        </div>
      </div>
    )
  }

  if (showApp) {
    if (!isMember) {
      return (
        <div className="narrow">
          <main id="main" tabIndex={-1} style={{ paddingTop: 'var(--sp-10)' }}>
            <div className="card" data-testid="app-loading" aria-busy="true" aria-label="Memuat">
              <div className="sk" style={{ height: 18, width: 120 }} />
              <div className="sk" style={{ height: 30, width: 220 }} />
              <div className="sk" style={{ height: 14, width: '100%' }} />
            </div>
          </main>
        </div>
      )
    }

    const isWide = WIDE_PATHS.has(pathname)

    return (
      <div className={cx('has-nav', isMainTab && 'has-tabs', isWide ? 'wide' : 'narrow')}>
        <AppSidebar onOpenCatat={openCatat} />
        <div className="app">
          <AppTopBar />
          <main id="main" tabIndex={-1} {...swipeHandlers}>
            {swUpdateAvailable ? (
              <div className="ban" role="status" data-testid="sw-update-banner">
                <Icon name="refresh-cw" />
                <div className="grow">
                  <b>Pembaruan aplikasi tersedia</b>
                  <p>Draf dan data lokalmu tetap aman saat memuat ulang versi baru.</p>
                  <button
                    type="button"
                    className="btn sm3 soft"
                    style={{ marginTop: 8 }}
                    onClick={applySwUpdate}
                  >
                    Muat ulang versi baru
                  </button>
                </div>
              </div>
            ) : null}
            <Outlet />
          </main>
          <AppMobileBottom onOpenCatat={openCatat} />
        </div>
        <CatatMenuSheet open={catatOpen} onClose={closeCatat} />
      </div>
    )
  }

  return <Outlet />
}

function NotFoundPage() {
  return (
    <div className="narrow">
      <main id="main" tabIndex={-1} style={{ paddingTop: 'var(--sp-10)' }}>
        <div className="state">
          <Illustration name="search" />
          <h2>Halaman ini tidak tersedia</h2>
          <p>Periksa alamatnya atau kembali ke halaman utama AzBudget.</p>
          <div className="acts">
            <Link to="/" className="btn">
              Kembali ke beranda
            </Link>
          </div>
        </div>
      </main>
    </div>
  )
}
