import { createRootRoute, HeadContent, Link, Outlet, Scripts } from '@tanstack/react-router'
import type { ReactNode } from 'react'
import { AppChrome } from '@/components/app-shell'
import { LocaleProvider, useLocale } from '@/components/providers/locale-provider'
import { ThemeProvider } from '@/components/providers/theme-provider'
import { ToastProvider } from '@/components/providers/toast-provider'
import { createThemeInitScript } from '@/lib/theme'
import appCss from '@/styles/index.css?url'

const DEFAULT_TITLE = 'AzBudget — Ringkasan Keluarga'

export const Route = createRootRoute({
  head: () => ({
    meta: [
      { charSet: 'utf-8' },
      { name: 'viewport', content: 'width=device-width, initial-scale=1' },
      { name: 'color-scheme', content: 'light dark' },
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
              <div className="bgfx" aria-hidden="true">
                <i />
              </div>
              <div className="shell">
                <AppChrome />
                {children}
              </div>
            </ToastProvider>
          </LocaleProvider>
        </ThemeProvider>
        <Scripts />
      </body>
    </html>
  )
}

function RootLayout() {
  return (
    <main className="main" id="main" tabIndex={-1}>
      <Outlet />
    </main>
  )
}

function NotFoundPage() {
  const { t } = useLocale()
  return (
    <main className="main" id="main" tabIndex={-1}>
      <div className="state card" style={{ marginTop: 'var(--s6)', paddingTop: 'var(--s7)', paddingBottom: 'var(--s7)' }}>
        <span className="big" aria-hidden="true">
          <span style={{ font: '800 26px/1 var(--f-mono)' }}>404</span>
        </span>
        <span className="eyebrow">{t('Page not found', 'Halaman tidak ditemukan')}</span>
        <h1 style={{ fontSize: 'var(--fs-2xl)' }}>{t('This page does not exist', 'Halaman ini tidak ada')}</h1>
        <p className="muted">
          {t(
            'Check the address or head back to your household summary.',
            'Periksa alamatnya atau kembali ke ringkasan keluarga.',
          )}
        </p>
        <Link to="/" className="btn primary">
          {t('Back to Summary', 'Kembali ke Ringkasan')}
        </Link>
      </div>
    </main>
  )
}
