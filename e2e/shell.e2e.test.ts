/**
 * Phase 0 shell smoke tests against the built Worker preview.
 *
 * `bun run test:e2e` builds the app first, then this suite starts
 * `scripts/preview.ts` on a free localhost port with a throwaway SQLite D1
 * database and drives real Chromium through Playwright at 1440px and 390px in
 * light and dark themes.
 */
import { afterAll, afterEach, beforeAll, describe, expect, setDefaultTimeout, test } from 'bun:test'
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { chromium, type Browser, type BrowserContext, type Locator, type Page } from 'playwright'
import { findChromium } from '../scripts/find-chromium'

const repo = path.resolve(import.meta.dir, '..')
const screenshotsDir = path.join(repo, 'test-results', 'phase-0')
setDefaultTimeout(60_000)

let BASE = ''
let browser: Browser
let preview: ReturnType<typeof Bun.spawn>
let tempDir = ''
const openContexts = new Set<BrowserContext>()

async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer()
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const address = server.address()
      const port = typeof address === 'object' && address ? address.port : 0
      server.close(() => resolve(port))
    })
  })
}

async function waitForPreview(): Promise<void> {
  for (let attempt = 0; attempt < 150; attempt += 1) {
    try {
      const response = await fetch(`${BASE}/api/health`)
      if (response.ok) return
    } catch {
      // Keep polling until the preview server is ready.
    }
    await Bun.sleep(100)
  }
  throw new Error('Built preview did not become ready in time.')
}

async function waitUntil(check: () => Promise<boolean>, message: string, timeoutMs = 6000): Promise<void> {
  const start = Date.now()
  while (Date.now() - start < timeoutMs) {
    if (await check()) return
    await Bun.sleep(50)
  }
  throw new Error(`Timed out waiting for ${message}`)
}

async function expectAttribute(locator: Locator, name: string, expected: string): Promise<void> {
  await waitUntil(
    async () => (await locator.getAttribute(name)) === expected,
    `${name}="${expected}"`,
  )
  expect(await locator.getAttribute(name)).toBe(expected)
}

/**
 * Client-side navigation updates the URL before React commits the new route,
 * so heading/active-link assertions always poll instead of reading once.
 */
async function waitForHeading(page: Page, expected: string): Promise<void> {
  await waitUntil(
    async () => (await page.locator('.main h1').textContent()) === expected,
    `heading "${expected}"`,
  )
  expect(await page.locator('.main h1').textContent()).toBe(expected)
}

async function waitForActiveLinks(page: Page, selector: string, expected: string[]): Promise<void> {
  await waitUntil(
    async () => JSON.stringify(await page.locator(selector).allTextContents()) === JSON.stringify(expected),
    `${selector} active = ${expected.join(', ')}`,
  )
  expect(await page.locator(selector).allTextContents()).toEqual(expected)
}

const IGNORED_CONSOLE = [/Failed to load resource: the server responded with a status of 404/]

interface PageOptions {
  width: number
  height: number
  deviceScaleFactor?: number
  colorScheme?: 'light' | 'dark'
  isMobile?: boolean
  hasTouch?: boolean
}

/** Opens a fresh context/page, runs the body, and fails on uncaught browser errors. */
async function withPage(
  options: PageOptions,
  run: (page: Page, context: BrowserContext) => Promise<void>,
): Promise<void> {
  const context = await browser.newContext({
    viewport: { width: options.width, height: options.height },
    deviceScaleFactor: options.deviceScaleFactor ?? 1,
    colorScheme: options.colorScheme ?? 'light',
    isMobile: options.isMobile ?? false,
    hasTouch: options.hasTouch ?? false,
  })
  openContexts.add(context)
  const page = await context.newPage()
  const errors: string[] = []
  page.on('console', (message) => {
    if (message.type() !== 'error') return
    const text = message.text()
    if (!IGNORED_CONSOLE.some((pattern) => pattern.test(text))) errors.push(text)
  })
  page.on('pageerror', (error) => errors.push(error.message))
  try {
    await run(page, context)
    expect(errors).toEqual([])
  } finally {
    openContexts.delete(context)
    await context.close()
  }
}

beforeAll(async () => {
  if (!existsSync(path.join(repo, 'dist/server/index.js')) || !existsSync(path.join(repo, 'dist/client'))) {
    throw new Error('Missing build output. Run `bun run build` before `bun test e2e`.')
  }
  mkdirSync(screenshotsDir, { recursive: true })
  tempDir = mkdtempSync(path.join(tmpdir(), 'azbudget-e2e-'))
  const port = await freePort()
  BASE = `http://127.0.0.1:${port}`
  preview = Bun.spawn([process.execPath, 'scripts/preview.ts'], {
    cwd: repo,
    env: {
      ...process.env,
      PORT: String(port),
      AZBUDGET_PREVIEW_DB: path.join(tempDir, 'preview.sqlite'),
    },
    stdout: 'ignore',
    stderr: 'ignore',
  })
  await waitForPreview()
  browser = await chromium.launch({ executablePath: findChromium(), headless: true })
})

afterEach(async () => {
  for (const context of openContexts) await context.close()
  openContexts.clear()
})

afterAll(async () => {
  await browser?.close()
  preview?.kill()
  if (tempDir) rmSync(tempDir, { recursive: true, force: true })
})

describe('Worker API and SSR', () => {
  test('GET /api/health and /api/* share one Worker with the TanStack Start app', async () => {
    const health = await fetch(`${BASE}/api/health`)
    expect(health.status).toBe(200)
    expect(health.headers.get('cache-control')).toBe('no-store')
    expect(health.headers.get('x-content-type-options')).toBe('nosniff')
    const body = (await health.json()) as { ok: boolean; service: string; phase: number; time: string }
    expect(body.ok).toBe(true)
    expect(body.service).toBe('AzBudget')
    expect(body.phase).toBe(0)
    expect(Number.isNaN(Date.parse(body.time))).toBe(false)

    const missing = await fetch(`${BASE}/api/unknown`)
    expect(missing.status).toBe(404)
    expect(missing.headers.get('cache-control')).toBe('no-store')
    expect(await missing.json()).toEqual({
      error: { code: 'NOT_FOUND', message: 'API route not found.' },
    })
  })

  test('SSR serves the production shell without demo chrome or the EN preview toggle', async () => {
    const response = await fetch(`${BASE}/`)
    expect(response.status).toBe(200)
    expect(response.headers.get('content-type')).toContain('text/html')
    const html = await response.text()
    expect(html).toContain('<html lang="id"')
    expect(html).toContain('<title>AzBudget — Ringkasan Keluarga</title>')
    expect(html).toContain('Ringkasan Keluarga')
    expect(html).toMatch(/<link rel="stylesheet" href="\/assets\/index-[^"]+\.css"/)
    // Demo-only mockup chrome and the dev-only language switch are not shipped.
    expect(html).not.toContain('statebar')
    expect(html).not.toContain('demotag')
    expect(html).not.toContain('langsw')
    expect(html).not.toContain('fakecursor')

    const missing = await fetch(`${BASE}/tidak-ada`)
    expect(missing.status).toBe(404)
    expect(await missing.text()).toContain('Halaman tidak ditemukan')
  })
})

describe('Desktop shell at 1440px', () => {
  for (const colorScheme of ['light', 'dark'] as const) {
    test(`matches the mockup layout in ${colorScheme} theme`, async () => {
      await withPage({ width: 1440, height: 900, colorScheme }, async (page) => {
        await page.goto(`${BASE}/`, { waitUntil: 'networkidle' })
        await page.evaluate(() => document.fonts.ready)

        const state = await page.evaluate(() => {
          const side = document.querySelector<HTMLElement>('.side')!
          const shell = document.querySelector<HTMLElement>('.shell')!
          const main = document.querySelector<HTMLElement>('.main')!
          const logo = document.querySelector<HTMLImageElement>('.side .logo-mark')!
          return {
            dark: document.documentElement.classList.contains('dark'),
            theme: document.documentElement.dataset.theme,
            lang: document.documentElement.lang,
            gridColumns: getComputedStyle(shell).gridTemplateColumns.split(' ')[0],
            sideDisplay: getComputedStyle(side).display,
            sideWidth: Math.round(side.getBoundingClientRect().width),
            sideTop: Math.round(side.getBoundingClientRect().top),
            sideHeight: Math.round(side.getBoundingClientRect().height),
            mTopDisplay: getComputedStyle(document.querySelector<HTMLElement>('.m-top')!).display,
            mBottomDisplay: getComputedStyle(document.querySelector<HTMLElement>('.m-bottom')!).display,
            mainId: main.id,
            mainWidth: Math.round(main.getBoundingClientRect().width),
            logoLoaded: logo.complete && logo.naturalWidth > 0,
            bodyBg: getComputedStyle(document.body).backgroundColor,
            bodyFont: getComputedStyle(document.body).fontFamily,
            valueFont: getComputedStyle(document.querySelector<HTMLElement>('.kpi .val')!).fontFamily,
            plusJakarta: document.fonts.check('15px "Plus Jakarta Sans"'),
            jetBrains: document.fonts.check('15px "JetBrains Mono"'),
            overflow: document.documentElement.scrollWidth - window.innerWidth,
          }
        })

        expect(state.dark).toBe(colorScheme === 'dark')
        expect(state.theme).toBe(colorScheme)
        expect(state.lang).toBe('id')
        expect(state.gridColumns).toBe('248px')
        expect(state.sideDisplay).toBe('flex')
        expect(state.sideWidth).toBe(248)
        expect(state.sideTop).toBe(0)
        expect(state.sideHeight).toBe(900)
        expect(state.mTopDisplay).toBe('none')
        expect(state.mBottomDisplay).toBe('none')
        expect(state.mainId).toBe('main')
        expect(state.mainWidth).toBe(1120)
        expect(state.logoLoaded).toBe(true)
        expect(state.bodyBg).toBe(colorScheme === 'dark' ? 'rgb(14, 17, 23)' : 'rgb(246, 248, 252)')
        expect(state.bodyFont).toContain('Plus Jakarta Sans')
        expect(state.valueFont).toContain('JetBrains Mono')
        expect(state.plusJakarta).toBe(true)
        expect(state.jetBrains).toBe(true)
        expect(state.overflow).toBeLessThanOrEqual(0)

        const links = page.locator('.side .slink')
        expect(await links.count()).toBe(6)
        expect(await links.allTextContents()).toEqual([
          'Ringkasan',
          'Budget',
          'Catat & Riwayat',
          'Tujuan',
          'Rekening & Aset',
          'Pengaturan & Data',
        ])
        expect(await page.locator('.side .slink[aria-current="page"]').allTextContents()).toEqual(['Ringkasan'])
        expect(await page.locator('.langsw').count()).toBe(0)
        expect(await page.locator('.cols-4 .kpi').count()).toBe(4)
        expect(await page.locator('.main h1').textContent()).toContain('Ringkasan Keluarga')
        expect(await page.locator('.main h1').textContent()).toContain('Desember 2026')

        const iconBox = await page.locator('.topbar-acts .sync-chip svg.ic').boundingBox()
        expect(iconBox?.width).toBe(18)
        expect(iconBox?.height).toBe(18)

        await page.screenshot({ path: path.join(screenshotsDir, `ringkasan-1440-${colorScheme}.png`), fullPage: true })
      })
    })
  }
})

describe('Interactions', () => {
  test('theme toggle cycles light -> dark -> system, persists, and follows the OS', async () => {
    await withPage({ width: 1440, height: 900, colorScheme: 'light' }, async (page) => {
      await page.goto(`${BASE}/`, { waitUntil: 'networkidle' })
      const toggle = page.locator('.side .tgl')
      await expectAttribute(toggle, 'data-mode', 'system')
      await expectAttribute(toggle, 'aria-label', 'Tema: Sistem')
      expect(await page.evaluate(() => document.documentElement.classList.contains('dark'))).toBe(false)

      // system -> light
      await toggle.click()
      await expectAttribute(toggle, 'data-mode', 'light')
      await expectAttribute(toggle, 'aria-label', 'Tema: Terang')
      expect(await page.evaluate(() => localStorage.getItem('azbudget:theme'))).toBe('light')
      expect(await page.evaluate(() => document.documentElement.classList.contains('dark'))).toBe(false)

      // light -> dark
      await toggle.click()
      await expectAttribute(toggle, 'data-mode', 'dark')
      await expectAttribute(toggle, 'aria-label', 'Tema: Gelap')
      expect(await page.evaluate(() => localStorage.getItem('azbudget:theme'))).toBe('dark')
      expect(await page.evaluate(() => document.documentElement.classList.contains('dark'))).toBe(true)

      // Persisted across a full reload (and applied pre-paint).
      await page.reload({ waitUntil: 'networkidle' })
      await expectAttribute(page.locator('.side .tgl'), 'data-mode', 'dark')
      expect(await page.evaluate(() => document.documentElement.classList.contains('dark'))).toBe(true)

      // dark -> system (OS is light right now)
      await page.locator('.side .tgl').click()
      await expectAttribute(page.locator('.side .tgl'), 'data-mode', 'system')
      expect(await page.evaluate(() => localStorage.getItem('azbudget:theme'))).toBe('system')
      await waitUntil(
        () => page.evaluate(() => !document.documentElement.classList.contains('dark')),
        'html to lose .dark in system/light mode',
      )

      // OS switches to dark while preference is "system".
      await page.emulateMedia({ colorScheme: 'dark' })
      await waitUntil(
        () => page.evaluate(() => document.documentElement.classList.contains('dark')),
        'html to gain .dark when OS turns dark',
      )
      expect(await page.locator('.side .tgl').getAttribute('data-mode')).toBe('system')

      // OS switches back to light.
      await page.emulateMedia({ colorScheme: 'light' })
      await waitUntil(
        () => page.evaluate(() => !document.documentElement.classList.contains('dark')),
        'html to lose .dark when OS turns light',
      )
    })
  })

  test('?theme= works once, then the next toggle removes the override', async () => {
    await withPage({ width: 1440, height: 900, colorScheme: 'light' }, async (page) => {
      await page.goto(`${BASE}/?theme=dark`, { waitUntil: 'networkidle' })
      const toggle = page.locator('.side .tgl')
      await expectAttribute(toggle, 'data-mode', 'dark')
      expect(await page.evaluate(() => document.documentElement.classList.contains('dark'))).toBe(true)

      await toggle.click()
      await expectAttribute(toggle, 'data-mode', 'system')
      expect(new URL(page.url()).searchParams.has('theme')).toBe(false)
      expect(await page.evaluate(() => localStorage.getItem('azbudget:theme'))).toBe('system')
    })
  })

  test('sync chip shows a toast that dismisses itself', async () => {
    await withPage({ width: 1440, height: 900 }, async (page) => {
      await page.goto(`${BASE}/`, { waitUntil: 'networkidle' })
      await page.locator('.sync-chip').click()
      const toast = page.locator('.toasts .toast')
      await toast.first().waitFor({ state: 'visible' })
      expect(await toast.count()).toBe(1)
      expect(await toast.first().textContent()).toContain('Tersinkron · 28 Des 07:00 (data ilustratif)')
      expect(await toast.first().locator('svg.ic').count()).toBe(1)
      await toast.first().waitFor({ state: 'detached', timeout: 5000 })
      expect(await toast.count()).toBe(0)
    })
  })

  test('summary action opens an accessible modal with focus trap, Escape/backdrop close and focus restore', async () => {
    await withPage({ width: 1440, height: 900 }, async (page) => {
      await page.goto(`${BASE}/`, { waitUntil: 'networkidle' })
      const trigger = page.getByRole('button', { name: 'Perbarui ringkas' })
      const dialog = page.getByRole('dialog', { name: 'Perbarui ringkas' })
      const closeButton = dialog.getByRole('button', { name: 'Tutup' })
      const confirmButton = dialog.getByRole('button', { name: 'Mengerti' })

      await trigger.click()
      await dialog.waitFor({ state: 'visible' })
      expect(await dialog.getAttribute('aria-modal')).toBe('true')
      expect(await dialog.getAttribute('aria-labelledby')).toBeTruthy()
      expect(await page.evaluate(() => document.body.style.overflow)).toBe('hidden')

      // Focus moves into the dialog on open.
      await waitUntil(
        () => page.evaluate(() => Boolean(document.querySelector('[role="dialog"]')?.contains(document.activeElement))),
        'focus inside dialog',
      )
      expect(await page.evaluate(() => document.activeElement?.textContent?.trim())).toBe('Tutup')

      // Tab / Shift+Tab stay trapped between the two actions.
      await page.keyboard.press('Shift+Tab')
      expect(await page.evaluate(() => document.activeElement?.textContent?.trim())).toBe('Mengerti')
      await page.keyboard.press('Tab')
      expect(await page.evaluate(() => document.activeElement?.textContent?.trim())).toBe('Tutup')
      await page.keyboard.press('Tab')
      expect(await page.evaluate(() => document.activeElement?.textContent?.trim())).toBe('Mengerti')

      // Escape closes and focus returns to the trigger.
      await page.keyboard.press('Escape')
      await dialog.waitFor({ state: 'detached' })
      expect(await page.evaluate(() => document.body.style.overflow)).not.toBe('hidden')
      expect(await page.evaluate(() => document.activeElement?.textContent?.trim())).toBe('Perbarui ringkas')
      expect(await trigger.evaluate((element) => element === document.activeElement)).toBe(true)

      // Backdrop press closes too.
      await trigger.click()
      await dialog.waitFor({ state: 'visible' })
      await page.locator('.scrim').click({ position: { x: 12, y: 12 } })
      await dialog.waitFor({ state: 'detached' })

      // Primary action closes the modal and confirms with a toast.
      await trigger.click()
      await dialog.waitFor({ state: 'visible' })
      await confirmButton.click()
      await dialog.waitFor({ state: 'detached' })
      const toast = page.locator('.toasts .toast')
      await toast.first().waitFor({ state: 'visible' })
      expect(await toast.first().textContent()).toContain('Tidak ada data yang diubah — ini halaman contoh.')
      await toast.first().waitFor({ state: 'detached', timeout: 5000 })
      expect(await closeButton.count()).toBe(0)
    })
  })

  test('skip link focuses main and placeholder routes navigate inside the shell', async () => {
    await withPage({ width: 1440, height: 900 }, async (page) => {
      await page.goto(`${BASE}/`, { waitUntil: 'networkidle' })
      await page.evaluate(() => {
        ;(window as unknown as { __phase0Marker?: number }).__phase0Marker = 1
      })

      // First Tab reveals the skip link; Enter jumps focus to <main id="main">.
      await page.keyboard.press('Tab')
      const skip = page.locator('a.skip')
      expect(await skip.evaluate((element) => element === document.activeElement)).toBe(true)
      const skipBox = await skip.boundingBox()
      expect(skipBox?.y ?? -1).toBeGreaterThanOrEqual(0)
      expect(await skip.textContent()).toBe('Lompat ke konten')
      await page.keyboard.press('Enter')
      await waitUntil(
        () => page.evaluate(() => document.activeElement?.id === 'main'),
        'focus on main after skip link',
      )

      // SPA navigation to a placeholder route keeps the shell and the JS context.
      await page.locator('.side .slink', { hasText: 'Budget' }).click()
      await page.waitForURL('**/budget')
      await waitForHeading(page, 'Budget')
      await waitForActiveLinks(page, '.side .slink[aria-current="page"]', ['Budget'])
      expect(await page.locator('.main').textContent()).toContain('Layar ini hadir di phase berikutnya')
      expect(await page.evaluate(() => (window as unknown as { __phase0Marker?: number }).__phase0Marker)).toBe(1)

      await page.goBack()
      await page.waitForURL((url) => new URL(url).pathname === '/')
      await waitUntil(
        async () => (await page.locator('.main h1').textContent())?.includes('Ringkasan Keluarga') === true,
        'summary heading after back',
      )
      expect(await page.evaluate(() => (window as unknown as { __phase0Marker?: number }).__phase0Marker)).toBe(1)

      // Every sidebar link resolves to a rendered placeholder page.
      const routes: Array<[string, string]> = [
        ['Catat & Riwayat', 'Catat & Riwayat'],
        ['Tujuan', 'Tujuan'],
        ['Rekening & Aset', 'Rekening & Aset'],
        ['Pengaturan & Data', 'Pengaturan & Data'],
      ]
      for (const [label, heading] of routes) {
        await page.locator('.side .slink', { hasText: label }).click()
        await waitForHeading(page, heading)
        await waitForActiveLinks(page, '.side .slink[aria-current="page"]', [label])
        await page.goBack()
        await waitUntil(async () => (await page.locator('.main h1').textContent())?.includes('Ringkasan Keluarga') === true, 'summary heading after back')
      }

      // Unknown URLs render the 404 page inside the shell.
      const response = await page.goto(`${BASE}/tidak-ada`, { waitUntil: 'networkidle' })
      expect(response?.status()).toBe(404)
      expect(await page.locator('.main h1').textContent()).toBe('Halaman ini tidak ada')
      expect(await page.locator('.side').isVisible()).toBe(true)
      await page.getByRole('link', { name: 'Kembali ke Ringkasan' }).last().click()
      await page.waitForURL((url) => new URL(url).pathname === '/')
      await waitUntil(
        async () => (await page.locator('.main h1').textContent())?.includes('Ringkasan Keluarga') === true,
        'summary heading after leaving 404',
      )
    })
  })
})

describe('Mobile shell at 390px', () => {
  test('shows top bar, five-slot bottom tabs and works in light and dark', async () => {
    await withPage(
      { width: 390, height: 844, deviceScaleFactor: 2, isMobile: true, hasTouch: true, colorScheme: 'light' },
      async (page) => {
        await page.goto(`${BASE}/`, { waitUntil: 'networkidle' })
        await page.evaluate(() => document.fonts.ready)

        const layout = await page.evaluate(() => {
          const mTop = document.querySelector<HTMLElement>('.m-top')!
          const mBottom = document.querySelector<HTMLElement>('.m-bottom')!
          const main = document.querySelector<HTMLElement>('.main')!
          const bottomRect = mBottom.getBoundingClientRect()
          return {
            sideDisplay: getComputedStyle(document.querySelector<HTMLElement>('.side')!).display,
            mTopDisplay: getComputedStyle(mTop).display,
            mTopHeight: Math.round(mTop.getBoundingClientRect().height),
            mBottomDisplay: getComputedStyle(mBottom).display,
            mBottomPosition: getComputedStyle(mBottom).position,
            mBottomWidth: Math.round(bottomRect.width),
            mBottomBottom: Math.round(window.innerHeight - bottomRect.bottom),
            mBottomHeight: Math.round(bottomRect.height),
            mainPaddingBottom: getComputedStyle(main).paddingBottom,
            mainPaddingLeft: getComputedStyle(main).paddingLeft,
            overflow: document.documentElement.scrollWidth - window.innerWidth,
            dark: document.documentElement.classList.contains('dark'),
            topToggleVisible: mTop.querySelector<HTMLElement>('.tgl')!.getBoundingClientRect().width > 0,
            topLangToggle: mTop.querySelectorAll('.langsw').length,
            topBg: getComputedStyle(mTop).backgroundColor,
          }
        })

        expect(layout.sideDisplay).toBe('none')
        expect(layout.mTopDisplay).toBe('flex')
        expect(layout.mTopHeight).toBeGreaterThanOrEqual(48)
        expect(layout.mBottomDisplay).toBe('grid')
        expect(layout.mBottomPosition).toBe('fixed')
        expect(layout.mBottomWidth).toBe(390)
        expect(layout.mBottomBottom).toBe(0)
        expect(layout.mBottomHeight).toBeGreaterThanOrEqual(56)
        expect(layout.mainPaddingBottom).toBe('104px')
        expect(layout.mainPaddingLeft).toBe('16px')
        expect(layout.overflow).toBeLessThanOrEqual(0)
        expect(layout.dark).toBe(false)
        expect(layout.topToggleVisible).toBe(true)
        expect(layout.topLangToggle).toBe(0)

        const tabs = page.locator('.m-bottom .m-tab')
        expect(await tabs.count()).toBe(5)
        expect(await tabs.allTextContents()).toEqual(['Ringkasan', 'Budget', 'Catat', 'Tujuan', 'Rekening'])
        expect(await page.locator('.m-bottom .m-tab.fab').count()).toBe(1)
        expect(await page.locator('.m-bottom .m-tab').nth(2).getAttribute('class')).toBe('m-tab fab')
        expect(await page.locator('.m-bottom .m-tab').nth(2).locator('use').getAttribute('href')).toBe('/icons/sprite.svg#i-plus')
        expect(await page.locator('.m-bottom .m-tab[aria-current="page"]').allTextContents()).toEqual(['Ringkasan'])

        await page.screenshot({ path: path.join(screenshotsDir, 'ringkasan-390-light.png') })

        // Default theme is "system": emulating an OS dark scheme flips tokens.
        await page.emulateMedia({ colorScheme: 'dark' })
        await waitUntil(
          () => page.evaluate(() => document.documentElement.classList.contains('dark')),
          'mobile shell to follow OS dark mode',
        )
        // Tokens animate (background-color transition), so poll until the dark
        // values settle instead of reading mid-transition.
        const readDarkBgs = () =>
          page.evaluate(() => ({
            body: getComputedStyle(document.body).backgroundColor,
            bottom: getComputedStyle(document.querySelector<HTMLElement>('.m-bottom')!).backgroundColor,
            top: getComputedStyle(document.querySelector<HTMLElement>('.m-top')!).backgroundColor,
          }))
        await waitUntil(
          async () => (await readDarkBgs()).body === 'rgb(14, 17, 23)',
          'body background to settle to the dark canvas token',
        )
        const darkBgs = await readDarkBgs()
        expect(darkBgs.body).toBe('rgb(14, 17, 23)')
        expect(darkBgs.bottom).toBe('rgb(22, 27, 36)')
        expect(darkBgs.top).not.toBe(layout.topBg)
        expect(darkBgs.top).not.toBe('rgba(0, 0, 0, 0)')

        await page.screenshot({ path: path.join(screenshotsDir, 'ringkasan-390-dark.png') })

        // Bottom tab navigation works via tap.
        await page.locator('.m-bottom .m-tab', { hasText: 'Budget' }).tap()
        await page.waitForURL('**/budget')
        await waitForHeading(page, 'Budget')
        await waitForActiveLinks(page, '.m-bottom .m-tab[aria-current="page"]', ['Budget'])
        expect(await page.locator('.m-top').isVisible()).toBe(true)
      },
    )
  })
})
