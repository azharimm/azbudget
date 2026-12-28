/**
 * Phase 2 end-to-end tests against the built Worker preview.
 *
 * `bun run test:e2e` builds the app first, then this suite starts
 * `scripts/preview.ts` on a free localhost port with a throwaway SQLite D1
 * database and an in-process fake Google OIDC provider (`/__fake-google/*`).
 * Chromium is driven through Playwright at 1440px and 390px in light and dark
 * themes. The real OIDC callback, PKCE, JWKS verification, D1 session and
 * invitation flows all run; only Google's hosted consent page is replaced by
 * the local fake provider.
 */
import { Database } from 'bun:sqlite'
import { afterAll, afterEach, beforeAll, describe, expect, setDefaultTimeout, test } from 'bun:test'
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import path from 'node:path'
import {
  chromium,
  type Browser,
  type BrowserContext,
  type BrowserContextOptions,
  type Locator,
  type Page,
} from 'playwright'
import { findChromium } from '../scripts/find-chromium'

const repo = path.resolve(import.meta.dir, '..')
const screenshotsDir = path.join(repo, 'test-results', 'phase-2')
setDefaultTimeout(90_000)

const ACCOUNT = {
  owner: 0,
  partner: 1,
  outsider: 2,
  fourth: 3,
  fifth: 4,
  sixth: 5,
  seventh: 6,
  eighth: 7,
} as const

let BASE = ''
let browser: Browser
let preview: ReturnType<typeof Bun.spawn>
let tempDir = ''
let previewDbPath = ''
const openContexts = new Set<BrowserContext>()

// Shared state across the ordered household lifecycle tests.
let ownerStorage: BrowserContextOptions['storageState']
let partnerStorage: BrowserContextOptions['storageState']
let partnerInvitePath = ''
let partnerInviteToken = ''
let ownerHouseholdName = 'Keluarga Pratama'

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

async function waitUntil(check: () => Promise<boolean>, message: string, timeoutMs = 8000): Promise<void> {
  const start = Date.now()
  while (Date.now() - start < timeoutMs) {
    if (await check()) return
    await Bun.sleep(50)
  }
  throw new Error(`Timed out waiting for ${message}`)
}

async function expectAttribute(locator: Locator, name: string, expected: string): Promise<void> {
  await waitUntil(async () => (await locator.getAttribute(name)) === expected, `${name}="${expected}"`)
  expect(await locator.getAttribute(name)).toBe(expected)
}

async function waitForText(locator: Locator, expected: string, timeoutMs = 8000): Promise<void> {
  await waitUntil(async () => ((await locator.textContent()) ?? '').includes(expected), `text "${expected}"`, timeoutMs)
  expect(await locator.textContent()).toContain(expected)
}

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

// Anonymous `/api/auth/me` (401) and deliberately triggered invite/auth error
// states (403/404/409/410/422) surface as browser console resource errors.
const IGNORED_CONSOLE = [
  /Failed to load resource: the server responded with a status of (401|403|404|409|410|422)/,
]

interface PageOptions {
  width: number
  height: number
  deviceScaleFactor?: number
  colorScheme?: 'light' | 'dark'
  isMobile?: boolean
  hasTouch?: boolean
  storageState?: BrowserContextOptions['storageState']
  permissions?: string[]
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
    storageState: options.storageState,
    permissions: options.permissions,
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

/** Starts Google sign-in from a visible trigger and picks a fake account. */
async function signInWithGoogle(page: Page, accountIndex: number, trigger?: Locator): Promise<void> {
  const button = trigger ?? page.locator('[data-testid="google-signin"]').first()
  await button.click()
  await page.waitForURL('**/__fake-google/auth**')
  await page.locator(`[data-testid="fake-google-account-${accountIndex}"]`).click()
}

/** Fills the real four-step onboarding wizard for the owner account. */
async function completeOwnerOnboarding(page: Page): Promise<void> {
  await page.locator('[data-testid="onboarding-wizard"]').waitFor()
  expect(await page.locator('.badge[data-testid^="onboarding-step-"]').count()).toBe(4)
  await waitForText(page.locator('[data-testid="onboarding-step-panel-1"]'), 'Langkah 1 dari 4')

  await page.locator('#ob-name').fill(ownerHouseholdName)
  await page.locator('#ob-invite-email').fill('partner@example.test')
  await page.locator('[data-testid="onboarding-next"]').click()
  await page.locator('[data-testid="onboarding-step-panel-2"]').waitFor()

  const account0 = page.locator('[data-testid="account-row-0"]')
  await account0.locator('input').nth(0).fill('Bank Bersama')
  await account0.locator('input').nth(1).fill('12.500.000')
  await page.getByRole('button', { name: 'Tambah rekening' }).click()
  const account1 = page.locator('[data-testid="account-row-1"]')
  await account1.locator('input').nth(0).fill('Kantong Dapur')
  await account1.locator('select').nth(0).selectOption('pocket')
  await account1.locator('input').nth(1).fill('1500000')
  await page.locator('[data-testid="onboarding-next"]').click()
  await page.locator('[data-testid="onboarding-step-panel-3"]').waitFor()
  expect(await page.locator('[data-testid="budget-empty"]').isVisible()).toBe(true)

  const addBudget = page.locator('[data-testid="add-budget-item"]')
  await addBudget.click()
  const budget0 = page.locator('[data-testid="budget-row-0"]')
  await budget0.locator('input').nth(0).fill('Belanja Dapur')
  await budget0.locator('input').nth(1).fill('1500000')
  await budget0.locator('select').nth(2).selectOption('summary_pocket')
  await budget0.locator('select').nth(3).selectOption({ label: 'Kantong Dapur' })

  await addBudget.click()
  const budget1 = page.locator('[data-testid="budget-row-1"]')
  await budget1.locator('input').nth(0).fill('Transportasi')
  await budget1.locator('input').nth(1).fill('500000')
  await budget1.locator('select').nth(2).selectOption('detail')

  await addBudget.click()
  const budget2 = page.locator('[data-testid="budget-row-2"]')
  await budget2.locator('input').nth(0).fill('Dana Rumah')
  await budget2.locator('select').nth(0).selectOption('goal_deposit')
  await budget2.locator('input').nth(1).fill('2000000')
  await page.locator('[data-testid="onboarding-next"]').click()
  await page.locator('[data-testid="onboarding-step-panel-4"]').waitFor()
  expect(await page.locator('[data-testid="goals-empty"]').isVisible()).toBe(true)

  await page.locator('[data-testid="add-goal"]').click()
  const goal0 = page.locator('[data-testid="goal-row-0"]')
  await goal0.locator('input').nth(0).fill('Dana Rumah')
  await goal0.locator('input').nth(1).fill('25000000')
  await goal0.locator('select').nth(0).selectOption({ index: 1 })
  await goal0.locator('input').nth(2).fill('5000000')

  // A goal_deposit item needs the goal created in step 4, so return to step 3.
  await page.getByRole('button', { name: 'Kembali' }).click()
  await page.locator('[data-testid="onboarding-step-panel-3"]').waitFor()
  await page.locator('[data-testid="budget-row-2"] select').nth(2).selectOption({ index: 1 })
  await page.locator('[data-testid="onboarding-next"]').click()
  await page.locator('[data-testid="onboarding-step-panel-4"]').waitFor()
  await page.locator('[data-testid="onboarding-finish"]').click()
  await page.locator('[data-testid="onboarding-success"]').waitFor({ timeout: 20_000 })
}

function tokenFromInviteUrl(url: string): string {
  const match = /\/invite\/([A-Za-z0-9_-]+)$/u.exec(url)
  if (!match) throw new Error(`Unexpected invite URL: ${url}`)
  return match[1]!
}

async function waitForToast(page: Page, text: string): Promise<void> {
  const toast = page.locator('.toasts .toast', { hasText: text }).last()
  await toast.waitFor({ state: 'visible' })
  await waitForText(toast, text)
}

beforeAll(async () => {
  if (!existsSync(path.join(repo, 'dist/server/index.js')) || !existsSync(path.join(repo, 'dist/client'))) {
    throw new Error('Missing build output. Run `bun run build` before `bun test e2e`.')
  }
  mkdirSync(screenshotsDir, { recursive: true })
  tempDir = mkdtempSync(path.join(tmpdir(), 'azbudget-e2e-'))
  previewDbPath = path.join(tempDir, 'preview.sqlite')
  const port = await freePort()
  BASE = `http://127.0.0.1:${port}`
  preview = Bun.spawn([process.execPath, 'scripts/preview.ts'], {
    cwd: repo,
    env: {
      ...process.env,
      PORT: String(port),
      AZBUDGET_PREVIEW_DB: previewDbPath,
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

describe('Worker API and public SSR', () => {
  test('GET /api/health, 404 envelope and unauthenticated session share one Worker', async () => {
    const health = await fetch(`${BASE}/api/health`)
    expect(health.status).toBe(200)
    expect(health.headers.get('cache-control')).toBe('no-store')
    expect(health.headers.get('x-content-type-options')).toBe('nosniff')
    const body = (await health.json()) as { ok: boolean; service: string; phase: number; time: string }
    expect(body.ok).toBe(true)
    expect(body.service).toBe('AzBudget')
    expect(body.phase).toBe(2)
    expect(Number.isNaN(Date.parse(body.time))).toBe(false)

    const missing = await fetch(`${BASE}/api/unknown`)
    expect(missing.status).toBe(404)
    expect(missing.headers.get('cache-control')).toBe('no-store')
    expect(await missing.json()).toEqual({
      error: { code: 'NOT_FOUND', message: 'API route not found.', details: {} },
    })

    const me = await fetch(`${BASE}/api/auth/me`)
    expect(me.status).toBe(401)
    expect(me.headers.get('cache-control')).toBe('no-store')
    const meBody = (await me.json()) as { error: { code: string; details: Record<string, unknown> } }
    expect(meBody.error.code).toBe('UNAUTHENTICATED')
    expect(meBody.error.details).toEqual({})
  })

  test('SSR serves the public landing without demo chrome or the EN preview toggle', async () => {
    const response = await fetch(`${BASE}/`)
    expect(response.status).toBe(200)
    expect(response.headers.get('content-type')).toContain('text/html')
    const html = await response.text()
    expect(html).toContain('<html lang="id"')
    expect(html).toContain('<title>AzBudget — Budget &amp; Tujuan Bersama Pasangan</title>')
    expect(html).toContain('lnd-hero')
    expect(html).toContain('Masuk dengan Google')
    expect(html).toContain('Pratinjau ilustratif')
    expect(html).toMatch(/<link rel="stylesheet" href="\/assets\/index-[^"]+\.css"/)
    // Demo-only mockup chrome and the dev-only language switch are not shipped.
    expect(html).not.toContain('statebar')
    expect(html).not.toContain('demotag')
    expect(html).not.toContain('langsw')
    expect(html).not.toContain('fakecursor')
    // Workspace chrome must not leak into the public shell.
    expect(html).not.toContain('class="shell"')
    expect(html).not.toContain('m-bottom')

    const onboarding = await fetch(`${BASE}/onboarding`)
    expect(onboarding.status).toBe(200)
    const onboardingHtml = await onboarding.text()
    // Session resolves on the client, so SSR renders the honest loading card
    // inside the public shell; the sign-in card replaces it after hydration.
    expect(onboardingHtml).toContain('Memuat...')
    expect(onboardingHtml).toContain('href="/onboarding"')
    expect(onboardingHtml).not.toContain('class="shell"')
    expect(onboardingHtml).not.toContain('statebar')

    const missing = await fetch(`${BASE}/tidak-ada`)
    expect(missing.status).toBe(404)
    const missingHtml = await missing.text()
    expect(missingHtml).toContain('Halaman tidak ditemukan')
    expect(missingHtml).toContain('Halaman ini tidak ada')
  })

  test('Google start route redirects to the configured OIDC provider with PKCE state', async () => {
    const response = await fetch(`${BASE}/api/auth/google/start?next=/onboarding`, {
      redirect: 'manual',
    })
    expect(response.status).toBe(302)
    const location = response.headers.get('location') ?? ''
    expect(location).toContain('/__fake-google/auth?')
    const target = new URL(location)
    expect(target.searchParams.get('client_id')).toBeTruthy()
    expect(target.searchParams.get('redirect_uri')).toBe(`${BASE}/auth/google/callback`)
    expect(target.searchParams.get('response_type')).toBe('code')
    expect(target.searchParams.get('scope')).toBe('openid email profile')
    expect(target.searchParams.get('state')).toBeTruthy()
    expect(target.searchParams.get('nonce')).toBeTruthy()
    expect(target.searchParams.get('code_challenge')).toBeTruthy()
    expect(target.searchParams.get('code_challenge_method')).toBe('S256')
    const stateCookie = response.headers.getSetCookie().find((cookie) => cookie.startsWith('azbudget_oauth_state='))
    expect(stateCookie).toBeTruthy()
    expect(stateCookie).toContain('Path=/auth/google/callback')
    expect(stateCookie).toContain('HttpOnly')
    expect(stateCookie).toContain('SameSite=Lax')
  })
})

describe('Public landing at 1440px', () => {
  for (const colorScheme of ['light', 'dark'] as const) {
    test(`matches Leon's landing mockup in ${colorScheme} theme`, async () => {
      await withPage({ width: 1440, height: 900, colorScheme }, async (page) => {
        await page.goto(`${BASE}/`, { waitUntil: 'networkidle' })
        await page.evaluate(() => document.fonts.ready)

        const state = await page.evaluate(() => {
          const hero = document.querySelector<HTMLElement>('.lnd-hero')!
          const nav = document.querySelector<HTMLElement>('.nav')!
          const navIn = document.querySelector<HTMLElement>('.nav-in')!
          const logo = document.querySelector<HTMLImageElement>('.nav .logo-mark')!
          return {
            dark: document.documentElement.classList.contains('dark'),
            theme: document.documentElement.dataset.theme,
            lang: document.documentElement.lang,
            navInDisplay: getComputedStyle(navIn).display,
            navPosition: getComputedStyle(nav).position,
            shellCount: document.querySelectorAll('.shell').length,
            sideCount: document.querySelectorAll('.side').length,
            heroCols: getComputedStyle(hero).gridTemplateColumns.split(' ').length,
            mainWidth: Math.round(document.querySelector<HTMLElement>('main')!.getBoundingClientRect().width),
            logoLoaded: logo.complete && logo.naturalWidth > 0,
            bodyBg: getComputedStyle(document.body).backgroundColor,
            bodyFont: getComputedStyle(document.body).fontFamily,
            plusJakarta: document.fonts.check('15px "Plus Jakarta Sans"'),
            jetBrains: document.fonts.check('15px "JetBrains Mono"'),
            overflow: document.documentElement.scrollWidth - window.innerWidth,
          }
        })

        expect(state.dark).toBe(colorScheme === 'dark')
        expect(state.theme).toBe(colorScheme)
        expect(state.lang).toBe('id')
        expect(state.navInDisplay).toBe('flex')
        expect(state.navPosition).toBe('sticky')
        expect(state.shellCount).toBe(0)
        expect(state.sideCount).toBe(0)
        expect(state.heroCols).toBe(2)
        expect(state.mainWidth).toBe(1200)
        expect(state.logoLoaded).toBe(true)
        expect(state.bodyBg).toBe(colorScheme === 'dark' ? 'rgb(14, 17, 23)' : 'rgb(246, 248, 252)')
        expect(state.bodyFont).toContain('Plus Jakarta Sans')
        expect(state.plusJakarta).toBe(true)
        expect(state.jetBrains).toBe(true)
        expect(state.overflow).toBeLessThanOrEqual(0)

        await waitForText(page.locator('.lnd-hero h1'), 'Tahu uang bulan ini tersisa berapa')
        expect(await page.locator('.lnd-preview .lnd-kpi').count()).toBe(2)
        expect(await page.locator('.lnd-preview .lnd-mode').count()).toBe(2)
        expect(await page.locator('.lnd-sec .cols .card').count()).toBe(3)
        expect(await page.locator('.lnd-sec .thumb-lg').count()).toBe(3)
        expect(await page.locator('[data-testid="google-signin"]').count()).toBe(2)
        expect(await page.locator('[data-testid="google-signin"]').first().textContent()).toBe('Masuk dengan Google')
        expect(await page.locator('.langsw').count()).toBe(0)
        expect(await page.locator('.statebar').count()).toBe(0)
        expect(await page.locator('.nav .navlink').allTextContents()).toEqual(['Onboarding'])

        await page.screenshot({
          path: path.join(screenshotsDir, `landing-1440-${colorScheme}.png`),
          fullPage: true,
        })
      })
    })
  }

  test('theme toggle cycles light -> dark -> system, persists, and follows the OS', async () => {
    await withPage({ width: 1440, height: 900, colorScheme: 'light' }, async (page) => {
      await page.goto(`${BASE}/`, { waitUntil: 'networkidle' })
      const toggle = page.locator('.nav .tgl')
      await expectAttribute(toggle, 'data-mode', 'system')
      await expectAttribute(toggle, 'aria-label', 'Tema: Sistem')
      expect(await page.evaluate(() => document.documentElement.classList.contains('dark'))).toBe(false)

      await toggle.click()
      await expectAttribute(toggle, 'data-mode', 'light')
      expect(await page.evaluate(() => localStorage.getItem('azbudget:theme'))).toBe('light')

      await toggle.click()
      await expectAttribute(toggle, 'data-mode', 'dark')
      expect(await page.evaluate(() => localStorage.getItem('azbudget:theme'))).toBe('dark')
      expect(await page.evaluate(() => document.documentElement.classList.contains('dark'))).toBe(true)

      await page.reload({ waitUntil: 'networkidle' })
      await expectAttribute(page.locator('.nav .tgl'), 'data-mode', 'dark')
      expect(await page.evaluate(() => document.documentElement.classList.contains('dark'))).toBe(true)

      await page.locator('.nav .tgl').click()
      await expectAttribute(page.locator('.nav .tgl'), 'data-mode', 'system')
      await waitUntil(
        () => page.evaluate(() => !document.documentElement.classList.contains('dark')),
        'html to lose .dark in system/light mode',
      )
      await page.emulateMedia({ colorScheme: 'dark' })
      await waitUntil(
        () => page.evaluate(() => document.documentElement.classList.contains('dark')),
        'html to gain .dark when OS turns dark',
      )
      await page.emulateMedia({ colorScheme: 'light' })
      await waitUntil(
        () => page.evaluate(() => !document.documentElement.classList.contains('dark')),
        'html to lose .dark when OS turns light',
      )
    })
  })

  test('?theme= override works once, then the next toggle removes it', async () => {
    await withPage({ width: 1440, height: 900, colorScheme: 'light' }, async (page) => {
      await page.goto(`${BASE}/?theme=dark`, { waitUntil: 'networkidle' })
      const toggle = page.locator('.nav .tgl')
      await expectAttribute(toggle, 'data-mode', 'dark')
      expect(await page.evaluate(() => document.documentElement.classList.contains('dark'))).toBe(true)
      await toggle.click()
      await expectAttribute(toggle, 'data-mode', 'system')
      expect(new URL(page.url()).searchParams.has('theme')).toBe(false)
    })
  })
})

describe('Google sign-in error states', () => {
  test('cancelling at Google lands on the friendly auth error page', async () => {
    await withPage({ width: 1440, height: 900 }, async (page) => {
      await page.goto(`${BASE}/`, { waitUntil: 'networkidle' })
      await page.locator('[data-testid="google-signin"]').first().click()
      await page.waitForURL('**/__fake-google/auth**')
      expect(await page.title()).toBe('Fake Google Sign-in (local/test only)')
      expect(await page.locator('[data-testid="fake-google-account-0"]').textContent()).toContain(
        'owner@example.test',
      )
      await page.locator('[data-testid="fake-google-deny"]').click()
      await page.waitForURL('**/auth/error**')
      expect(new URL(page.url()).searchParams.get('reason')).toBe('denied')
      await page.locator('[data-testid="auth-error"]').waitFor()
      expect(await page.locator('[data-testid="auth-error"] h1').textContent()).toBe(
        'Masuk dengan Google dibatalkan',
      )
      await waitForText(page.locator('[data-testid="auth-error"]'), 'tanpa akses ke Google Sheets, Drive, atau Keep')
      expect(await page.locator('[data-testid="auth-error"] [data-testid="google-signin"]').count()).toBe(1)
      await page.screenshot({ path: path.join(screenshotsDir, 'auth-error-denied.png'), fullPage: true })
    })
  })

  test('auth error page maps expired, unavailable and failed reasons', async () => {
    await withPage({ width: 1440, height: 900 }, async (page) => {
      await page.goto(`${BASE}/auth/error?reason=expired&detail=expired`, { waitUntil: 'networkidle' })
      expect(await page.locator('[data-testid="auth-error"] h1').textContent()).toBe(
        'Sesi login sudah kedaluwarsa',
      )
      await waitForText(page.locator('[data-testid="auth-error"]'), 'Kode referensi: expired')

      await page.goto(`${BASE}/auth/error?reason=unavailable`, { waitUntil: 'networkidle' })
      expect(await page.locator('[data-testid="auth-error"] h1').textContent()).toBe(
        'Login Google belum dikonfigurasi',
      )

      await page.goto(`${BASE}/auth/error?reason=rate_limited`, { waitUntil: 'networkidle' })
      expect(await page.locator('[data-testid="auth-error"] h1').textContent()).toBe(
        'Terlalu banyak percobaan masuk',
      )

      await page.goto(`${BASE}/auth/error?reason=weird&detail=%3Cscript%3E`, { waitUntil: 'networkidle' })
      expect(await page.locator('[data-testid="auth-error"] h1').textContent()).toBe(
        'Masuk dengan Google belum berhasil',
      )
      // Unsafe detail values are not echoed back.
      expect(await page.locator('[data-testid="auth-error"]').textContent()).not.toContain('<script>')
    })
  })
})

describe('Owner onboarding and real household summary', () => {
  test('signs in with Google, completes all four steps and creates real data plus a partner invite', async () => {
    await withPage({ width: 1440, height: 900, colorScheme: 'light' }, async (page, context) => {
      await page.goto(`${BASE}/`, { waitUntil: 'networkidle' })
      await signInWithGoogle(page, ACCOUNT.owner)
      await page.waitForURL('**/onboarding')
      await completeOwnerOnboarding(page)

      expect(await page.locator('[data-testid="onboarding-success"] h1').textContent()).toBe(
        'Ruang keluarga siap',
      )
      await waitForText(page.locator('[data-testid="onboarding-success"]'), 'tanpa data contoh')
      await waitForText(page.locator('[data-testid="onboarding-success"]'), 'Undangan privat pasangan')
      const inviteUrl = await page.locator('[data-testid="invite-url"]').inputValue()
      expect(inviteUrl).toMatch(new RegExp(`^${BASE.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}/invite/[A-Za-z0-9_-]{20,}$`))
      partnerInviteToken = tokenFromInviteUrl(inviteUrl)
      partnerInvitePath = `/invite/${partnerInviteToken}`
      await page.screenshot({
        path: path.join(screenshotsDir, 'onboarding-success-1440.png'),
        fullPage: true,
      })

      await page.locator('[data-testid="open-summary"]').click()
      await page.locator('[data-testid="summary-page"]').waitFor({ timeout: 20_000 })
      await waitForText(page.locator('.main h1'), 'Ringkasan Keluarga')
      await waitForText(page.locator('.main h1'), 'Desember 2026')
      await waitForText(page.locator('.topbar-sub'), 'Keluarga Pratama · Zona waktu: Asia/Jakarta')

      const kpis = page.locator('.cols-4 .kpi')
      expect(await kpis.count()).toBe(4)
      expect(await kpis.nth(0).locator('.val').textContent()).toBe('Rp14.000.000')
      expect(await kpis.nth(0).locator('.sub').textContent()).toBe('2 rekening aktif')
      expect(await kpis.nth(1).locator('.val').textContent()).toBe('Rp4.000.000')
      expect(await kpis.nth(1).locator('.sub').textContent()).toContain('3 pos')
      expect(await kpis.nth(2).locator('.val').textContent()).toBe('Rp5.000.000')
      expect(await kpis.nth(2).locator('.sub').textContent()).toBe('1 tujuan aktif')
      expect(await kpis.nth(3).locator('.val').textContent()).toBe('1 / 2')

      expect(await page.locator('[data-testid="summary-budget-item"]').count()).toBe(3)
      const budgetText = await page.locator('[data-testid="summary-budget-item"]').allTextContents()
      expect(budgetText[0]).toContain('Belanja Dapur')
      expect(budgetText[0]).toContain('Ringkas: Sisa dana')
      expect(budgetText[0]).toContain('Kantong: Kantong Dapur')
      expect(budgetText[0]).toContain('Rp1.500.000')
      expect(budgetText[1]).toContain('Transportasi')
      expect(budgetText[1]).toContain('Detail')
      expect(budgetText[2]).toContain('Dana Rumah')
      expect(budgetText[2]).toContain('Setoran tujuan')
      expect(budgetText[2]).toContain('Tujuan: Dana Rumah')

      const accountRows = page.locator('[data-testid="summary-account-row"]')
      expect(await accountRows.count()).toBe(2)
      expect(await accountRows.nth(0).textContent()).toContain('Bank Bersama')
      expect(await accountRows.nth(0).textContent()).toContain('Rp12.500.000')
      expect(await accountRows.nth(1).textContent()).toContain('Kantong Dapur')
      expect(await accountRows.nth(1).textContent()).toContain('Rp1.500.000')

      const goalRows = page.locator('[data-testid="summary-goal-row"]')
      expect(await goalRows.count()).toBe(1)
      expect(await goalRows.first().textContent()).toContain('Dana Rumah')
      expect(await goalRows.first().textContent()).toContain('Rp5.000.000')
      expect(await goalRows.first().textContent()).toContain('20%')
      expect(await page.locator('[data-testid="summary-member-row"]').count()).toBe(1)
      expect(await page.locator('[data-testid="summary-member-row"]').first().textContent()).toContain('Rina Pratama')

      // Real data only: the illustrative landing numbers never appear here.
      const mainText = (await page.locator('.main').textContent()) ?? ''
      expect(mainText).not.toContain('Rp6.500.000')
      expect(mainText).not.toContain('Rp4.150.000')
      expect(mainText).not.toContain('Rp850.000')
      expect(mainText).toContain('Data nyata dari ruang keluarga kamu')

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
      expect(await page.locator('.side .side-acct').textContent()).toContain('Keluarga Pratama')
      expect(await page.locator('.side .side-acct').textContent()).toContain('owner@example.test')
      expect(await page.locator('.side .side-sim').textContent()).toBe('Ruang 1 anggota · Asia/Jakarta')
      expect(await page.locator('.side .tgl').count()).toBe(1)
      expect(await page.locator('.langsw').count()).toBe(0)

      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)
      expect(overflow).toBeLessThanOrEqual(0)
      await page.screenshot({ path: path.join(screenshotsDir, 'summary-owner-1440.png'), fullPage: true })

      ownerStorage = await context.storageState()
    })
  })

  test('a protected workspace route redirects anonymous visitors to the landing page', async () => {
    await withPage({ width: 1440, height: 900 }, async (page) => {
      await page.goto(`${BASE}/pengaturan`, { waitUntil: 'networkidle' })
      await page.waitForURL((url) => new URL(url).pathname === '/')
      await page.locator('.lnd-hero').waitFor()
      expect(await page.locator('.side').count()).toBe(0)
      expect(await page.locator('.lnd-hero h1').textContent()).toContain('Tahu uang bulan ini tersisa berapa')

      // Onboarding is public, but anonymous visitors only see the sign-in card.
      await page.goto(`${BASE}/onboarding`, { waitUntil: 'networkidle' })
      await page.locator('[data-testid="onboarding-login"]').waitFor()
      expect(await page.locator('[data-testid="onboarding-login"]').textContent()).toContain(
        'Masuk dulu untuk membuat ruang keluarga',
      )
      expect(await page.locator('[data-testid="onboarding-login"] [data-testid="google-signin"]').getAttribute('href')).toBe(
        '/api/auth/google/start?next=%2Fonboarding',
      )
      expect(await page.locator('[data-testid="onboarding-wizard"]').count()).toBe(0)
      expect(await page.locator('.side').count()).toBe(0)
    })
  })
})

describe('Partner invitation, shared workspace and member management', () => {
  test('invite link requires sign-in, then partner accepts and sees the same real household', async () => {
    await withPage({ width: 1440, height: 900 }, async (page, context) => {
      await page.goto(`${BASE}${partnerInvitePath}`, { waitUntil: 'networkidle' })
      await page.locator('[data-testid="invite-card"]').waitFor()
      expect(await page.locator('[data-testid="invite-heading"]').textContent()).toBe(
        'Gabung ke ruang "Keluarga Pratama"?',
      )
      const cardText = (await page.locator('[data-testid="invite-card"]').textContent()) ?? ''
      expect(cardText).toContain('Diundang oleh Rina Pratama (owner@example.test)')
      expect(cardText).toContain('Zona waktu: Asia/Jakarta')
      expect(cardText).toContain('Rupiah (Rp)')
      expect(cardText).toContain('Masuk dulu untuk menerima undangan')
      expect(cardText).toContain('Kedaluwarsa dalam 48 jam')
      expect(cardText).toContain('terlihat oleh keduanya')
      await page.screenshot({ path: path.join(screenshotsDir, 'invite-public-1440.png'), fullPage: true })

      await signInWithGoogle(page, ACCOUNT.partner, page.locator('[data-testid="invite-card"] [data-testid="google-signin"]'))
      await page.waitForURL(`**${partnerInvitePath}`)
      await page.locator('[data-testid="accept-invite"]').waitFor()
      const signedInText = (await page.locator('[data-testid="invite-card"]').textContent()) ?? ''
      expect(signedInText).toContain('Dimas Pratama')
      expect(signedInText).toContain('partner@example.test')
      expect(signedInText).toContain('Terima & buka ruang keluarga')
      await page.screenshot({ path: path.join(screenshotsDir, 'invite-signed-in-1440.png'), fullPage: true })

      await page.locator('[data-testid="accept-invite"]').click()
      await page.waitForURL((url) => new URL(url).pathname === '/')
      await page.locator('[data-testid="summary-page"]').waitFor({ timeout: 20_000 })
      await waitForText(page.locator('.main h1'), 'Ringkasan Keluarga')
      await waitForText(page.locator('.topbar-sub'), 'Keluarga Pratama · Zona waktu: Asia/Jakarta')
      expect(await page.locator('.cols-4 .kpi').nth(3).locator('.val').textContent()).toBe('2 / 2')
      const memberRows = page.locator('[data-testid="summary-member-row"]')
      expect(await memberRows.count()).toBe(2)
      const membersText = (await memberRows.allTextContents()).join(' | ')
      expect(membersText).toContain('Rina Pratama')
      expect(membersText).toContain('owner@example.test')
      expect(membersText).toContain('Dimas Pratama')
      expect(membersText).toContain('partner@example.test')
      expect(await page.locator('.side .side-sim').textContent()).toBe('Ruang 2 anggota · Asia/Jakarta')
      expect(await page.locator('.cols-4 .kpi').nth(0).locator('.val').textContent()).toBe('Rp14.000.000')
      await page.screenshot({ path: path.join(screenshotsDir, 'summary-partner-1440.png'), fullPage: true })

      // Partner opens Settings: member permissions and profile update.
      await page.locator('.side .slink', { hasText: 'Pengaturan & Data' }).click()
      await page.locator('[data-testid="settings-page"]').waitFor()
      await waitForHeading(page, 'Pengaturan & Data')
      await waitForActiveLinks(page, '.side .slink[aria-current="page"]', ['Pengaturan & Data'])
      expect(await page.locator('[data-testid="settings-member-row"]').count()).toBe(2)
      const settingsMembers = (await page.locator('[data-testid="settings-member-row"]').allTextContents()).join(' | ')
      expect(settingsMembers).toContain('Dimas Pratama')
      expect(settingsMembers).toContain('Pasangan')
      expect(await page.locator('[data-testid="remove-member"]').count()).toBe(0)
      expect(await page.locator('[data-testid="invitations-card"]').count()).toBe(0)
      expect(await page.locator('#set-household-name').isDisabled()).toBe(true)
      expect(await page.locator('#set-household-tz').isDisabled()).toBe(true)
      expect(await page.locator('[data-testid="save-household"]').count()).toBe(0)
      expect(await page.locator('[data-testid="settings-page"]').textContent()).toContain(
        'Hanya pembuat ruang yang dapat mengubah nama dan zona waktu ruang keluarga.',
      )
      const privacyText = (await page.locator('[data-testid="settings-page"]').textContent()) ?? ''
      expect(privacyText).toContain('Seluruh data di ruang keluarga ini terlihat oleh kedua anggota aktif.')
      expect(privacyText).toContain('Tidak ada tautan publik untuk melihat dashboard keuangan.')
      expect(privacyText).toContain('Belum ada klaim E2EE')
      expect(privacyText).toContain('tidak membaca Sheets, Drive, atau Keep')
      expect(privacyText).toContain('Ekspor/impor cadangan berversi')

      await page.locator('#set-name').fill('Dimas P.')
      await page.locator('[data-testid="save-profile"]').click()
      await waitForToast(page, 'Profil tersimpan')
      const me = (await page.evaluate(() => fetch('/api/auth/me').then((response) => response.json()))) as {
        user: { name: string }
        membership: { role: string } | null
      }
      expect(me.user.name).toBe('Dimas P.')
      expect(me.membership?.role).toBe('member')
      await page.screenshot({ path: path.join(screenshotsDir, 'settings-partner-1440.png'), fullPage: true })

      partnerStorage = await context.storageState()
    })
  })

  test('owner settings update household, block a third invite while full, and revoke the partner', async () => {
    await withPage({ width: 1440, height: 900, storageState: ownerStorage }, async (page) => {
      await page.goto(`${BASE}/pengaturan`, { waitUntil: 'networkidle' })
      await page.locator('[data-testid="settings-page"]').waitFor()
      await waitForHeading(page, 'Pengaturan & Data')

      expect(await page.locator('[data-testid="settings-member-row"]').count()).toBe(2)
      const memberTexts = await page.locator('[data-testid="settings-member-row"]').allTextContents()
      expect(memberTexts[0]).toContain('Rina Pratama')
      expect(memberTexts[0]).toContain('Anda')
      expect(memberTexts[1]).toContain('Dimas P.')
      expect(memberTexts[1]).toContain('partner@example.test')
      expect(await page.locator('[data-testid="remove-member"]').count()).toBe(1)

      // The onboarding invitation was consumed by the partner.
      const invitationRows = page.locator('[data-testid="invitation-row"]')
      await waitUntil(async () => (await invitationRows.count()) === 1, 'one invitation row')
      expect(await invitationRows.first().getAttribute('data-status')).toBe('used')
      expect(await invitationRows.first().textContent()).toContain('Sudah dipakai')
      expect(await invitationRows.first().textContent()).toContain('partner@example.test')

      // Creating another invite while 2/2 members is blocked with a clear message.
      await page.locator('[data-testid="create-invite"]').click()
      const fullBanner = page.locator('[data-testid="invitations-card"] .banner.danger')
      await fullBanner.waitFor()
      expect(await fullBanner.textContent()).toContain('Ruang keluarga sudah memiliki dua anggota aktif')
      expect(await page.locator('[data-testid="latest-invite"]').count()).toBe(0)

      // Owner updates the household name and timezone.
      await page.locator('#set-household-name').fill('Keluarga Pratama Baru')
      await page.locator('#set-household-tz').selectOption('Asia/Makassar')
      await page.locator('[data-testid="save-household"]').click()
      await waitForToast(page, 'Ruang keluarga diperbarui')
      ownerHouseholdName = 'Keluarga Pratama Baru'
      await waitForText(page.locator('.side .side-acct'), 'Keluarga Pratama Baru')
      expect(await page.locator('.side .side-sim').textContent()).toBe('Ruang 2 anggota · Asia/Makassar')
      await waitForText(page.locator('[data-testid="settings-page"]'), 'Asia/Makassar · IDR (Rp)')

      await page.screenshot({ path: path.join(screenshotsDir, 'settings-owner-full-1440.png'), fullPage: true })

      // Revoking the partner requires confirmation in an accessible modal.
      await page.locator('[data-testid="remove-member"]').click()
      const dialog = page.getByRole('dialog', { name: 'Cabut akses Dimas P.?' })
      await dialog.waitFor({ state: 'visible' })
      expect(await dialog.getAttribute('aria-modal')).toBe('true')
      const dialogText = (await dialog.textContent()) ?? ''
      expect(dialogText).toContain('partner@example.test')
      expect(dialogText).toContain('tidak akan bisa mengakses ruang keluarga ini pada permintaan berikutnya')
      await page.screenshot({ path: path.join(screenshotsDir, 'settings-remove-modal-1440.png'), fullPage: true })
      await page.locator('[data-testid="confirm-remove-member"]').click()
      await dialog.waitFor({ state: 'detached' })
      await waitForToast(page, 'Akses anggota dicabut')
      await waitUntil(
        async () => (await page.locator('[data-testid="settings-member-row"]').count()) === 1,
        'one member row after removal',
      )
      expect(await page.locator('.side .side-sim').textContent()).toBe('Ruang 1 anggota · Asia/Makassar')
      expect(await page.locator('[data-testid="remove-member"]').count()).toBe(0)

      const invitations = (await page.evaluate(() =>
        fetch('/api/invitations').then((response) => response.json()),
      )) as { invitations: Array<{ status: string }> }
      expect(invitations.invitations.every((invitation) => invitation.status !== 'active')).toBe(true)
      await page.screenshot({
        path: path.join(screenshotsDir, 'settings-owner-after-remove-1440.png'),
        fullPage: true,
      })
    })
  })

  test('removed partner is rejected immediately and sees the revoked state', async () => {
    await withPage({ width: 1440, height: 900, storageState: partnerStorage }, async (page) => {
      await page.goto(`${BASE}/`, { waitUntil: 'networkidle' })
      await page.locator('[data-testid="revoked-state"]').waitFor()
      expect(await page.locator('[data-testid="summary-page"]').count()).toBe(0)
      expect(await page.locator('[data-testid="revoked-state"] h1').textContent()).toBe(
        'Akses ruang keluarga telah dicabut',
      )
      const revokedText = (await page.locator('[data-testid="revoked-state"]').textContent()) ?? ''
      expect(revokedText).toContain(`"${ownerHouseholdName}"`)
      expect(revokedText).toContain('Permintaan baru ditolak; riwayat keluarga tetap utuh')
      await page.screenshot({ path: path.join(screenshotsDir, 'revoked-1440.png'), fullPage: true })

      const apiState = (await page.evaluate(async () => {
        const me = await fetch('/api/auth/me').then((response) => response.json())
        const overview = await fetch('/api/household/overview')
        return {
          me,
          overviewStatus: overview.status,
          overviewBody: await overview.json(),
        }
      })) as {
        me: { membership: unknown; previousMembership: { householdName: string; status: string } | null }
        overviewStatus: number
        overviewBody: unknown
      }
      expect(apiState.me.membership).toBeNull()
      expect(apiState.me.previousMembership).toMatchObject({
        householdName: ownerHouseholdName,
        status: 'removed',
      })
      expect(apiState.overviewStatus).toBe(403)
      expect(apiState.overviewBody).toEqual({
        error: {
          code: 'FORBIDDEN',
          message: expect.any(String),
          details: { reason: 'NO_HOUSEHOLD' },
        },
      })

      // Workspace routes also bounce back to the revoked panel.
      await page.goto(`${BASE}/pengaturan`, { waitUntil: 'networkidle' })
      await page.locator('[data-testid="revoked-state"]').waitFor()
      expect(new URL(page.url()).pathname).toBe('/')

      // Sign out, then sign in again: previous membership remains revoked.
      await page.getByRole('button', { name: 'Keluar dari akun ini' }).click()
      await page.locator('.lnd-hero').waitFor()
      await signInWithGoogle(page, ACCOUNT.partner)
      await page.waitForURL('**/onboarding')
      await page.locator('[data-testid="onboarding-wizard"]').waitFor()
      await page.goto(`${BASE}/`, { waitUntil: 'networkidle' })
      await page.locator('[data-testid="revoked-state"]').waitFor()
      expect(await page.locator('[data-testid="revoked-state"] h1').textContent()).toBe(
        'Akses ruang keluarga telah dicabut',
      )
      // Revoked users can still choose to start their own new space.
      await page.getByRole('link', { name: 'Buat ruang keluarga baru' }).click()
      await page.waitForURL('**/onboarding')
      await page.locator('[data-testid="onboarding-wizard"]').waitFor()
      await waitForText(page.locator('[data-testid="onboarding-step-panel-1"]'), 'Langkah 1 dari 4')
    })
  })
})

describe('Invitation lifecycle and error states', () => {
  test('owner creates, copies and revokes an invite; revoked/used/invalid links show distinct states', async () => {
    let revokedToken = ''
    await withPage(
      { width: 1440, height: 900, storageState: ownerStorage, permissions: ['clipboard-read', 'clipboard-write'] },
      async (page) => {
        await page.goto(`${BASE}/pengaturan`, { waitUntil: 'networkidle' })
        await page.locator('[data-testid="settings-page"]').waitFor()
        await waitUntil(
          async () => (await page.locator('[data-testid="invitation-row"]').count()) === 1,
          'used invitation row from onboarding',
        )

        await page.locator('[data-testid="create-invite"]').click()
        await page.locator('[data-testid="latest-invite"]').waitFor()
        await waitForToast(page, 'Tautan undangan dibuat')
        const latestUrl = await page.locator('[data-testid="latest-invite-url"]').inputValue()
        expect(latestUrl).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/invite\/[A-Za-z0-9_-]{20,}$/u)
        revokedToken = tokenFromInviteUrl(latestUrl)

        const rows = page.locator('[data-testid="invitation-row"]')
        await waitUntil(async () => (await rows.count()) === 2, 'two invitation rows')
        expect(await rows.nth(0).getAttribute('data-status')).toBe('active')
        expect(await rows.nth(0).textContent()).toContain('Tautan terbuka')
        expect(await rows.nth(1).getAttribute('data-status')).toBe('used')

        // Copy button writes the one-time URL to the clipboard.
        await page.locator('[data-testid="latest-invite"] button').click()
        await waitForToast(page, 'Tautan undangan disalin')
        expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(latestUrl)
        await page.screenshot({
          path: path.join(screenshotsDir, 'settings-owner-new-invite-1440.png'),
          fullPage: true,
        })

        await rows.nth(0).getByRole('button', { name: 'Cabut' }).click()
        await waitForToast(page, 'Undangan dicabut')
        await page.locator('[data-testid="latest-invite"]').waitFor({ state: 'detached' })
        await waitUntil(async () => (await rows.nth(0).getAttribute('data-status')) === 'revoked', 'revoked row')
        expect(await rows.nth(1).getAttribute('data-status')).toBe('used')
        await page.screenshot({
          path: path.join(screenshotsDir, 'settings-owner-revoked-invite-1440.png'),
          fullPage: true,
        })
      },
    )

    // Revoked link.
    await withPage({ width: 1440, height: 900 }, async (page) => {
      await page.goto(`${BASE}/invite/${revokedToken}`, { waitUntil: 'networkidle' })
      await page.locator('[data-testid="invite-error"]').waitFor()
      expect(await page.locator('[data-testid="invite-error-title"]').textContent()).toBe(
        'Undangan sudah dicabut',
      )
      await waitForText(page.locator('[data-testid="invite-error"]'), 'Pembuat ruang sudah menarik tautan undangan ini')
      await page.screenshot({ path: path.join(screenshotsDir, 'invite-revoked-1440.png'), fullPage: true })
    })

    // Used link.
    await withPage({ width: 1440, height: 900 }, async (page) => {
      await page.goto(`${BASE}${partnerInvitePath}`, { waitUntil: 'networkidle' })
      await page.locator('[data-testid="invite-error"]').waitFor()
      expect(await page.locator('[data-testid="invite-error-title"]').textContent()).toBe(
        'Undangan sudah pernah dipakai',
      )
      await waitForText(page.locator('[data-testid="invite-error"]'), 'Tautan undangan ini hanya berlaku sekali')
      await page.screenshot({ path: path.join(screenshotsDir, 'invite-used-1440.png'), fullPage: true })
    })

    // Invalid / unknown link.
    await withPage({ width: 1440, height: 900 }, async (page) => {
      await page.goto(`${BASE}/invite/unknown-token-000000000000000000000000`, { waitUntil: 'networkidle' })
      await page.locator('[data-testid="invite-error"]').waitFor()
      expect(await page.locator('[data-testid="invite-error-title"]').textContent()).toBe(
        'Undangan tidak ditemukan',
      )
      await waitForText(page.locator('[data-testid="invite-error"]'), 'Tautan undangan tidak valid atau sudah tidak tersedia')
    })

    // Email-restricted invite rejects a different signed-in Google account.
    let restrictedPath = ''
    await withPage({ width: 1440, height: 900, storageState: ownerStorage }, async (page) => {
      await page.goto(`${BASE}/pengaturan`, { waitUntil: 'networkidle' })
      await page.locator('[data-testid="settings-page"]').waitFor()
      await page.locator('#invite-email').fill('fifth@example.test')
      await page.locator('[data-testid="create-invite"]').click()
      await page.locator('[data-testid="latest-invite"]').waitFor()
      restrictedPath = `/invite/${tokenFromInviteUrl(await page.locator('[data-testid="latest-invite-url"]').inputValue())}`
    })

    await withPage({ width: 1440, height: 900 }, async (page) => {
      await page.goto(`${BASE}${restrictedPath}`, { waitUntil: 'networkidle' })
      await page.locator('[data-testid="invite-card"]').waitFor()
      await signInWithGoogle(page, ACCOUNT.fourth, page.locator('[data-testid="invite-card"] [data-testid="google-signin"]'))
      await page.waitForURL(`**${restrictedPath}`)
      await page.locator('[data-testid="accept-invite"]').waitFor()
      expect(await page.locator('[data-testid="invite-card"]').textContent()).toContain('Bima Saputra')
      expect(await page.locator('[data-testid="invite-card"]').textContent()).toContain('fourth@example.test')
      await page.locator('[data-testid="accept-invite"]').click()
      const alert = page.locator('[data-testid="invite-card"] .banner.danger')
      await alert.waitFor()
      expect(await alert.textContent()).toContain('Undangan ini ditujukan untuk alamat email lain')
      expect(new URL(page.url()).pathname).toBe(restrictedPath)
      expect(await page.locator('[data-testid="summary-page"]').count()).toBe(0)
      await page.screenshot({ path: path.join(screenshotsDir, 'invite-email-mismatch-1440.png'), fullPage: true })
    })

    // Owner revokes the restricted invite, then creates one that expires.
    let expiringToken = ''
    await withPage({ width: 1440, height: 900, storageState: ownerStorage }, async (page) => {
      await page.goto(`${BASE}/pengaturan`, { waitUntil: 'networkidle' })
      await page.locator('[data-testid="settings-page"]').waitFor()
      const activeRow = page.locator('[data-testid="invitation-row"][data-status="active"]').first()
      await activeRow.waitFor()
      expect(await activeRow.textContent()).toContain('fifth@example.test')
      await activeRow.getByRole('button', { name: 'Cabut' }).click()
      await waitUntil(
        async () => (await page.locator('[data-testid="invitation-row"][data-status="active"]').count()) === 0,
        'no active invitations after revoking restricted invite',
      )

      await page.locator('[data-testid="create-invite"]').click()
      await page.locator('[data-testid="latest-invite"]').waitFor()
      const expiringUrl = await page.locator('[data-testid="latest-invite-url"]').inputValue()
      expiringToken = tokenFromInviteUrl(expiringUrl)
      const list = (await page.evaluate(() => fetch('/api/invitations').then((response) => response.json()))) as {
        invitations: Array<{ id: string; status: string }>
      }
      const active = list.invitations.find((invitation) => invitation.status === 'active')
      if (!active) throw new Error('Expected an active invitation to expire.')
      const db = new Database(previewDbPath)
      try {
        db.query('UPDATE invitations SET expires_at = ? WHERE id = ?').run(
          '2020-01-01T00:00:00.000Z',
          active.id,
        )
      } finally {
        db.close()
      }
      await page.reload({ waitUntil: 'networkidle' })
      await page.locator('[data-testid="settings-page"]').waitFor()
      await waitUntil(
        async () => (await page.locator('[data-testid="invitation-row"][data-status="expired"]').count()) === 1,
        'expired invitation row after reload',
      )
      await page.screenshot({
        path: path.join(screenshotsDir, 'settings-owner-expired-invite-1440.png'),
        fullPage: true,
      })
    })

    await withPage({ width: 1440, height: 900 }, async (page) => {
      await page.goto(`${BASE}/invite/${expiringToken}`, { waitUntil: 'networkidle' })
      await page.locator('[data-testid="invite-error"]').waitFor()
      expect(await page.locator('[data-testid="invite-error-title"]').textContent()).toBe(
        'Undangan sudah kedaluwarsa',
      )
      await waitForText(page.locator('[data-testid="invite-error"]'), 'Masa berlaku tautan ini sudah habis')
      await page.screenshot({ path: path.join(screenshotsDir, 'invite-expired-1440.png'), fullPage: true })
    })
  })
})

describe('Mobile shell at 390px', () => {
  test('landing, onboarding session, workspace tabs and dark mode work on a phone viewport', async () => {
    await withPage(
      {
        width: 390,
        height: 844,
        deviceScaleFactor: 2,
        isMobile: true,
        hasTouch: true,
        colorScheme: 'light',
      },
      async (page) => {
        await page.goto(`${BASE}/`, { waitUntil: 'networkidle' })
        await page.evaluate(() => document.fonts.ready)
        await page.locator('.lnd-hero').waitFor()
        const landingState = await page.evaluate(() => ({
          overflow: document.documentElement.scrollWidth - window.innerWidth,
          navInDisplay: getComputedStyle(document.querySelector<HTMLElement>('.nav-in')!).display,
          signInVisible: document.querySelector<HTMLElement>('[data-testid="google-signin"]')!.getBoundingClientRect().width > 0,
          themeToggleVisible: document.querySelector<HTMLElement>('.nav .tgl')!.getBoundingClientRect().width > 0,
          shellCount: document.querySelectorAll('.shell').length,
        }))
        expect(landingState.overflow).toBeLessThanOrEqual(0)
        expect(landingState.navInDisplay).toBe('flex')
        expect(landingState.signInVisible).toBe(true)
        expect(landingState.themeToggleVisible).toBe(true)
        expect(landingState.shellCount).toBe(0)
        await page.screenshot({ path: path.join(screenshotsDir, 'landing-390-light.png'), fullPage: true })

        // Sign in a fresh account, then finish onboarding through the real API.
        await signInWithGoogle(page, ACCOUNT.sixth)
        await page.waitForURL('**/onboarding')
        await page.locator('[data-testid="onboarding-wizard"]').waitFor()
        const onboardingResult = (await page.evaluate(async () => {
          const parts = new Intl.DateTimeFormat('en-CA', {
            timeZone: 'Asia/Jakarta',
            year: 'numeric',
            month: '2-digit',
            day: '2-digit',
          }).formatToParts(new Date())
          const part = (type: string) => parts.find((item) => item.type === type)?.value ?? ''
          const openingDate = `${part('year')}-${part('month')}-${part('day')}`
          const response = await fetch('/api/onboarding', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              householdName: 'Keluarga Mobile',
              timezone: 'Asia/Jakarta',
              accounts: [
                {
                  name: 'Tunai Harian',
                  type: 'cash',
                  owner: 'joint',
                  openingBalance: 250000,
                  openingDate,
                },
              ],
              budgetItems: [],
              goals: [],
              invite: null,
            }),
          })
          return { status: response.status, body: await response.json() }
        })) as { status: number; body: { householdId?: string } }
        expect(onboardingResult.status).toBe(201)
        expect(onboardingResult.body.householdId).toBeTruthy()

        await page.goto(`${BASE}/`, { waitUntil: 'networkidle' })
        await page.locator('[data-testid="summary-page"]').waitFor({ timeout: 20_000 })
        await waitForText(page.locator('.main h1'), 'Ringkasan Keluarga')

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
        expect(await page.locator('.m-bottom .m-tab').nth(2).locator('use').getAttribute('href')).toBe(
          '/icons/sprite.svg#i-plus',
        )
        expect(await page.locator('.m-bottom .m-tab[aria-current="page"]').allTextContents()).toEqual(['Ringkasan'])
        expect(await page.locator('.cols-4 .kpi').count()).toBe(4)
        expect(await page.locator('.cols-4 .kpi').nth(0).locator('.val').textContent()).toBe('Rp250.000')
        await waitForText(page.locator('.topbar-sub'), 'Keluarga Mobile · Zona waktu: Asia/Jakarta')

        await page.screenshot({ path: path.join(screenshotsDir, 'summary-390-light.png'), fullPage: true })

        // Default theme is "system": emulating an OS dark scheme flips tokens.
        await page.emulateMedia({ colorScheme: 'dark' })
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
        await page.screenshot({ path: path.join(screenshotsDir, 'summary-390-dark.png'), fullPage: true })

        // Bottom tab navigation works via tap.
        await page.locator('.m-bottom .m-tab', { hasText: 'Budget' }).tap()
        await page.waitForURL('**/budget')
        await waitForHeading(page, 'Budget')
        await waitForActiveLinks(page, '.m-bottom .m-tab[aria-current="page"]', ['Budget'])
        expect(await page.locator('.main').textContent()).toContain('Layar ini hadir di phase berikutnya')
        expect(await page.locator('.m-top').isVisible()).toBe(true)

        await page.locator('.m-bottom .m-tab.fab').tap()
        await page.waitForURL('**/catat')
        await waitForHeading(page, 'Catat & Riwayat')
        await waitForActiveLinks(page, '.m-bottom .m-tab[aria-current="page"]', ['Catat'])
        expect(await page.locator('.main').textContent()).toContain('Akun, ruang keluarga, saldo awal, dan data onboarding kamu sudah nyata')

        await page.locator('.m-top a[aria-label="Pengaturan"]').tap()
        await page.waitForURL('**/pengaturan')
        await page.locator('[data-testid="settings-page"]').waitFor()
        await waitForHeading(page, 'Pengaturan & Data')
        expect(await page.locator('.m-bottom').isVisible()).toBe(true)
        await page.screenshot({ path: path.join(screenshotsDir, 'settings-390-dark.png'), fullPage: true })

        await page.locator('[data-testid="logout-button"]').tap()
        await page.locator('.lnd-hero').waitFor()
        await page.waitForURL((url) => new URL(url).pathname === '/')
        expect(await page.locator('.shell').count()).toBe(0)
        expect(await page.locator('.m-bottom').count()).toBe(0)
        expect(await page.locator('[data-testid="google-signin"]').first().isVisible()).toBe(true)
      },
    )
  })
})
