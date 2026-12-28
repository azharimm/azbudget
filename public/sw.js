/*
 * AzBudget Service Worker (DEV_PLAN §6A #1, PRD §12).
 *
 * Rules:
 * - Caches static shell assets and previously visited HTML pages ONLY.
 * - NEVER caches `/api/*`, `/auth/*`, `/invite/*`, or non-GET requests.
 * - Never wipes IndexedDB on update so pending offline drafts remain intact.
 */
const SHELL_CACHE = 'azbudget-shell-v1'
const PRECACHE_URLS = [
  '/',
  '/budget',
  '/catat',
  '/riwayat',
  '/tujuan',
  '/rekening',
  '/pengaturan',
  '/favicon.svg',
  '/manifest.webmanifest',
  '/brand/icon.svg',
  '/icons/sprite.svg',
  '/fonts/PlusJakartaSans-latin.woff2',
  '/fonts/JetBrainsMono-latin.woff2',
]

function isBypassPath(pathname) {
  return (
    pathname === '/api' ||
    pathname.startsWith('/api/') ||
    pathname.startsWith('/auth/') ||
    pathname.startsWith('/invite/') ||
    pathname.startsWith('/__fake-google/')
  )
}

function isStaticShellAsset(pathname) {
  return (
    pathname.startsWith('/assets/') ||
    pathname.startsWith('/brand/') ||
    pathname.startsWith('/icons/') ||
    pathname.startsWith('/fonts/') ||
    pathname === '/favicon.svg' ||
    pathname === '/manifest.webmanifest'
  )
}

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(SHELL_CACHE)
      .then((cache) =>
        Promise.allSettled(
          PRECACHE_URLS.map((url) =>
            fetch(url, { cache: 'no-cache' }).then((res) => {
              if (res && res.ok) return cache.put(url, res)
              return undefined
            }),
          ),
        ),
      )
      .catch(() => undefined),
  )
})

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((key) => key.startsWith('azbudget-shell-') && key !== SHELL_CACHE)
            .map((key) => caches.delete(key)),
        ),
      )
      .then(() => self.clients.claim()),
  )
})

self.addEventListener('message', (event) => {
  if (event.data && event.data.type === 'SKIP_WAITING') {
    self.skipWaiting()
  }
})

self.addEventListener('fetch', (event) => {
  const { request } = event
  if (request.method !== 'GET') return

  const url = new URL(request.url)
  if (url.origin !== self.location.origin) return
  if (isBypassPath(url.pathname)) return

  if (request.mode === 'navigate') {
    event.respondWith(
      fetch(request)
        .then((response) => {
          if (response && response.ok && response.type === 'basic') {
            const copy = response.clone()
            caches.open(SHELL_CACHE).then((cache) => cache.put(url.pathname, copy)).catch(() => undefined)
          }
          return response
        })
        .catch(async () => {
          const cache = await caches.open(SHELL_CACHE)
          const exact = await cache.match(url.pathname)
          if (exact) return exact
          const root = await cache.match('/')
          if (root) return root
          return new Response(
            '<!doctype html><html lang="id"><meta charset="utf-8"><title>AzBudget Offline</title><body><main style="font-family:sans-serif;padding:24px;max-width:480px;margin:40px auto"><h1>Sedang offline</h1><p>Halaman ini belum tersimpan di cache perangkat. Buka halaman Ringkasan atau hubungkan kembali ke internet.</p></main></body></html>',
            { status: 503, headers: { 'Content-Type': 'text/html; charset=utf-8' } },
          )
        }),
    )
    return
  }

  if (isStaticShellAsset(url.pathname)) {
    event.respondWith(
      caches.open(SHELL_CACHE).then(async (cache) => {
        const cached = await cache.match(request)
        const networkPromise = fetch(request)
          .then((response) => {
            if (response && response.ok && response.type === 'basic') {
              cache.put(request, response.clone()).catch(() => undefined)
            }
            return response
          })
          .catch(() => cached)
        return cached || networkPromise
      }),
    )
  }
})
