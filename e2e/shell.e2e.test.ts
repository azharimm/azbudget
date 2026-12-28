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
import type { BudgetItemView, BudgetWorkspace } from '../src/shared/phase3'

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
    expect(body.phase).toBe(3)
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
        await page.locator('[data-testid="budget-page"]').waitFor({ timeout: 20_000 })
        await waitForActiveLinks(page, '.m-bottom .m-tab[aria-current="page"]', ['Budget'])
        expect(await page.locator('.main').textContent()).toContain('Tambah pos pertama')
        expect(await page.locator('.m-top').isVisible()).toBe(true)

        await page.locator('.m-bottom .m-tab.fab').tap()
        await page.waitForURL('**/catat')
        await page.locator('[data-testid="catat-page"]').waitFor({ timeout: 20_000 })
        await waitForActiveLinks(page, '.m-bottom .m-tab[aria-current="page"]', ['Catat'])
        expect(await page.locator('.main').textContent()).toContain('Catat transaksi detail')
        expect(await page.locator('[data-testid="catat-mode-pills"]').isVisible()).toBe(true)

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

function nextMonthKey(month: string): string {
  const [yearText, monthText] = month.split('-')
  const year = Number(yearText)
  const monthNumber = Number(monthText)
  if (monthNumber === 12) return `${year + 1}-01`
  return `${year}-${String(monthNumber + 1).padStart(2, '0')}`
}

function previousDayKey(date: string): string {
  const parsed = new Date(`${date}T00:00:00Z`)
  parsed.setUTCDate(parsed.getUTCDate() - 1)
  return parsed.toISOString().slice(0, 10)
}

describe('Phase 3 monthly budget, recording, summary and history flows', () => {
  const householdName = 'Keluarga Phase3'
  let storage: BrowserContextOptions['storageState']
  let today = ''
  let month = ''
  let bankId = ''
  let cashId = ''
  let pocketId = ''
  let dapurId = ''
  let transportId = ''
  let hiburanId = ''
  let goalId = ''

  async function api<T>(
    page: Page,
    pathName: string,
    init: { method?: string; body?: unknown } = {},
  ): Promise<{ status: number; body: T }> {
    const result = await page.evaluate(
      async ({ pathName: target, init: requestInit }) => {
        const response = await fetch(target, {
          method: requestInit.method ?? 'GET',
          headers:
            requestInit.body !== undefined ? { 'Content-Type': 'application/json' } : undefined,
          body: requestInit.body !== undefined ? JSON.stringify(requestInit.body) : undefined,
        })
        const text = await response.text()
        let body: unknown
        try {
          body = text ? JSON.parse(text) : null
        } catch {
          body = text
        }
        return { status: response.status, body }
      },
      { pathName, init },
    )
    return result as { status: number; body: T }
  }

  async function loadWorkspace(page: Page, monthKey?: string): Promise<BudgetWorkspace> {
    const pathName = monthKey ? `/api/budget?month=${encodeURIComponent(monthKey)}` : '/api/budget'
    const result = await api<BudgetWorkspace>(page, pathName)
    expect(result.status).toBe(200)
    return result.body
  }

  async function waitWorkspace(
    page: Page,
    predicate: (workspace: BudgetWorkspace) => boolean,
    message: string,
    monthKey?: string,
  ): Promise<BudgetWorkspace> {
    let latest: BudgetWorkspace | null = null
    await waitUntil(async () => {
      const workspace = await loadWorkspace(page, monthKey)
      latest = workspace
      return predicate(workspace)
    }, message)
    if (!latest) throw new Error(`Workspace was not loaded for: ${message}`)
    return latest
  }

  function itemNamed(workspace: BudgetWorkspace, name: string): BudgetItemView {
    const found = workspace.items.find((item) => item.name === name)
    if (!found) throw new Error(`Budget item not found: ${name}`)
    return found
  }

  function accountNamed(workspace: BudgetWorkspace, name: string): BudgetWorkspace['accounts'][number] {
    const found = workspace.accounts.find((account) => account.name === name)
    if (!found) throw new Error(`Account not found: ${name}`)
    return found
  }

  function itemCard(page: Page, name: string): Locator {
    return page.locator(`[data-testid="budget-item-card"][data-item-name=${JSON.stringify(name)}]`)
  }

  async function readAuditActions(householdId: string): Promise<string[]> {
    const db = new Database(previewDbPath, { readonly: true })
    try {
      const rows = db
        .query('SELECT DISTINCT action FROM audit_events WHERE household_id = ?')
        .all(householdId) as Array<{ action: string }>
      return rows.map((row) => row.action)
    } finally {
      db.close()
    }
  }

  test('S-01 setup: fresh household, add/edit/revise/delete budget item and plan warnings', async () => {
    await withPage({ width: 1440, height: 900 }, async (page) => {
      await page.goto(`${BASE}/`, { waitUntil: 'networkidle' })
      await signInWithGoogle(page, ACCOUNT.eighth)
      await page.waitForURL('**/onboarding')
      await page.locator('[data-testid="onboarding-wizard"]').waitFor()

      const onboardingResult = (await page.evaluate(async (name) => {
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
            householdName: name,
            timezone: 'Asia/Jakarta',
            accounts: [
              {
                name: 'Bank Utama',
                type: 'bank',
                owner: 'joint',
                openingBalance: 10_000_000,
                openingDate,
              },
              {
                name: 'Dompet Tunai',
                type: 'cash',
                owner: 'joint',
                openingBalance: 2_000_000,
                openingDate,
              },
              {
                name: 'Kantong Dapur',
                type: 'pocket',
                owner: 'joint',
                openingBalance: 1_000_000,
                openingDate,
              },
            ],
            budgetItems: [
              {
                name: 'Belanja Dapur',
                kind: 'expense',
                owner: 'joint',
                plannedAmount: 1_500_000,
                mode: 'summary_pocket',
                pocketAccountIndex: 2,
              },
              {
                name: 'Transportasi',
                kind: 'expense',
                owner: 'joint',
                plannedAmount: 1_000_000,
                mode: 'detail',
              },
              {
                name: 'Hiburan',
                kind: 'expense',
                owner: 'joint',
                plannedAmount: 500_000,
                mode: 'summary_total',
              },
              {
                name: 'Dana Rumah',
                kind: 'goal_deposit',
                owner: 'joint',
                plannedAmount: 1_000_000,
                goalIndex: 0,
              },
            ],
            goals: [
              {
                name: 'Dana Rumah',
                targetAmount: 20_000_000,
                accountIndex: 0,
                initialAllocation: 4_000_000,
              },
            ],
            invite: null,
          }),
        })
        return { status: response.status, body: await response.json() }
      }, householdName)) as { status: number; body: { householdId?: string } }

      expect(onboardingResult.status).toBe(201)
      expect(onboardingResult.body.householdId).toBeTruthy()

      await page.goto(`${BASE}/`, { waitUntil: 'networkidle' })
      await page.locator('[data-testid="summary-page"]').waitFor({ timeout: 20_000 })
      await waitForText(page.locator('.main h1'), 'Ringkasan Keluarga')
      await waitForText(page.locator('.topbar-sub'), householdName)
      await page.locator('[data-testid="summary-completeness-banner"]').waitFor()
      expect(await page.locator('[data-testid="summary-budget-item"]').count()).toBe(4)
      expect(await page.locator('[data-testid="summary-realization"]').isVisible()).toBe(true)
      storage = await page.context().storageState()

      await page.goto(`${BASE}/budget`, { waitUntil: 'networkidle' })
      await page.locator('[data-testid="budget-page"]').waitFor({ timeout: 20_000 })
      await waitUntil(
        async () =>
          ((await page.locator('[data-testid="budget-month-label"]').textContent()) ?? '').trim()
            .length > 0,
        'budget month label',
      )
      expect(await page.locator('[data-testid="budget-item-card"]').count()).toBe(3)
      expect(await page.locator('[data-testid="budget-goal-card"]').count()).toBe(1)
      expect(await page.locator('[data-testid="budget-warning-UNBALANCED_PLAN"]').isVisible()).toBe(true)
      expect(await page.locator('[data-testid="budget-warning-UNFUNDED_PLAN"]').isVisible()).toBe(true)
      expect(await page.locator('[data-testid="budget-incomplete-banner"]').isVisible()).toBe(true)

      // Add a new category.
      await page.locator('[data-testid="budget-add-item"]').click()
      await page.locator('[data-testid="item-form"]').waitFor()
      await page.locator('[data-testid="item-name"]').fill('Kesehatan')
      await page.locator('[data-testid="item-amount"]').fill('300.000')
      await page.locator('[data-testid="item-mode"]').selectOption('detail')
      await page.locator('[data-testid="item-save"]').click()
      await waitForToast(page, 'Pos budget ditambahkan')
      await waitWorkspace(
        page,
        (workspace) => workspace.items.some((item) => item.name === 'Kesehatan'),
        'new budget item Kesehatan to appear',
      )

      // Edit the new category (name + note).
      await itemCard(page, 'Kesehatan').locator('[data-testid="budget-item-edit"]').click()
      await page.locator('[data-testid="item-form"]').waitFor()
      await page.locator('[data-testid="item-name"]').fill('Kesehatan & Obat')
      await page.locator('[data-testid="item-note"]').fill('Vitamin dan obat keluarga')
      await page.locator('[data-testid="item-save"]').click()
      await waitForToast(page, 'Pos budget diperbarui')
      await waitWorkspace(
        page,
        (workspace) => workspace.items.some((item) => item.name === 'Kesehatan & Obat'),
        'budget item rename to appear',
      )

      // Revise the running budget and keep the initial plan transparent.
      await itemCard(page, 'Kesehatan & Obat').locator('[data-testid="budget-item-revise"]').click()
      await page.locator('[data-testid="revision-amount"]').fill('350.000')
      await page.locator('[data-testid="revision-reason"]').fill('Naik karena vitamin')
      await page.locator('[data-testid="revision-save"]').click()
      await waitForToast(page, 'Revisi budget tersimpan')
      const revisedWorkspace = await waitWorkspace(
        page,
        (workspace) => {
          const item = workspace.items.find((entry) => entry.name === 'Kesehatan & Obat')
          return Boolean(item && item.currentBudget === 350_000)
        },
        'revised budget 350000',
      )
      const revisedItem = itemNamed(revisedWorkspace, 'Kesehatan & Obat')
      expect(revisedItem.plannedAmount).toBe(300_000)
      expect(revisedItem.revisionsTotal).toBe(50_000)
      expect(revisedItem.revisions.length).toBe(1)
      expect(revisedItem.revisions[0]?.reason).toBe('Naik karena vitamin')
      expect(revisedItem.revisions[0]?.beforeAmount).toBe(300_000)
      expect(revisedItem.revisions[0]?.afterAmount).toBe(350_000)

      // Delete the unreferenced category.
      await itemCard(page, 'Kesehatan & Obat').locator('[data-testid="budget-item-delete"]').click()
      await page.locator('[data-testid="delete-item-confirm"]').click()
      await waitForToast(page, 'Pos budget dihapus')
      const afterDelete = await waitWorkspace(
        page,
        (workspace) => !workspace.items.some((item) => item.name === 'Kesehatan & Obat'),
        'budget item to be deleted',
      )

      today = afterDelete.today
      month = afterDelete.month
      bankId = accountNamed(afterDelete, 'Bank Utama').id
      cashId = accountNamed(afterDelete, 'Dompet Tunai').id
      pocketId = accountNamed(afterDelete, 'Kantong Dapur').id
      dapurId = itemNamed(afterDelete, 'Belanja Dapur').id
      transportId = itemNamed(afterDelete, 'Transportasi').id
      hiburanId = itemNamed(afterDelete, 'Hiburan').id
      goalId = itemNamed(afterDelete, 'Dana Rumah').goalId ?? ''
      expect(goalId).toBeTruthy()
    })
  })

  test('S-02/AC-08 funding via transfer, new income and external source never changes budget unless explicitly revised', async () => {
    await withPage({ width: 1440, height: 900, storageState: storage }, async (page) => {
      await page.goto(`${BASE}/budget`, { waitUntil: 'networkidle' })
      await page.locator('[data-testid="budget-page"]').waitFor({ timeout: 20_000 })

      // 1) Account transfer to the linked pocket: two-sided transfer, budget unchanged.
      await itemCard(page, 'Belanja Dapur').locator('[data-testid="budget-item-fund"]').click()
      await page.locator('[data-testid="funding-form"]').waitFor()
      expect(await page.locator('[data-testid="funding-item"]').inputValue()).toBe(dapurId)
      await page.locator('[data-testid="funding-amount"]').fill('200.000')
      await page.locator('[data-testid="funding-source-account"]').selectOption(bankId)
      await page.locator('[data-testid="funding-date"]').fill(today)
      await page.locator('[data-testid="funding-save"]').click()
      await waitForToast(page, 'Pendanaan tersimpan tanpa mengubah budget')
      let workspace = await waitWorkspace(
        page,
        (entry) => itemNamed(entry, 'Belanja Dapur').fundedAmount === 200_000,
        'Belanja Dapur funding 200000',
      )
      let dapur = itemNamed(workspace, 'Belanja Dapur')
      expect(dapur.currentBudget).toBe(1_500_000)
      expect(dapur.plannedAmount).toBe(1_500_000)
      expect(dapur.fundingRecords.length).toBe(1)
      expect(dapur.fundingRecords[0]?.sourceType).toBe('account_transfer')
      expect(dapur.fundingRecords[0]?.sourceEventId).toBeTruthy()
      expect(accountNamed(workspace, 'Bank Utama').cachedBalance).toBe(9_800_000)
      expect(accountNamed(workspace, 'Kantong Dapur').cachedBalance).toBe(1_200_000)

      // 2) New income directly into the linked pocket: budget unchanged, pocket increases.
      await itemCard(page, 'Belanja Dapur').locator('[data-testid="budget-item-fund"]').click()
      await page.locator('[data-testid="funding-form"]').waitFor()
      await page.locator('[data-testid="funding-amount"]').fill('50.000')
      await page.locator('[data-testid="funding-source-type"]').selectOption('new_income')
      expect(await page.locator('[data-testid="funding-source-account"]').count()).toBe(0)
      await page.locator('[data-testid="funding-date"]').fill(today)
      await page.locator('[data-testid="funding-save"]').click()
      await waitForToast(page, 'Pendanaan tersimpan tanpa mengubah budget')
      workspace = await waitWorkspace(
        page,
        (entry) => itemNamed(entry, 'Belanja Dapur').fundedAmount === 250_000,
        'Belanja Dapur funding 250000',
      )
      dapur = itemNamed(workspace, 'Belanja Dapur')
      expect(dapur.currentBudget).toBe(1_500_000)
      expect(dapur.fundingRecords.some((record) => record.sourceType === 'new_income')).toBe(true)
      expect(accountNamed(workspace, 'Kantong Dapur').cachedBalance).toBe(1_250_000)
      expect(accountNamed(workspace, 'Bank Utama').cachedBalance).toBe(9_800_000)

      // 3) External unreconciled funding with explicit separate revision.
      const balancesBeforeExternal = {
        bank: accountNamed(workspace, 'Bank Utama').cachedBalance,
        cash: accountNamed(workspace, 'Dompet Tunai').cachedBalance,
        pocket: accountNamed(workspace, 'Kantong Dapur').cachedBalance,
      }
      await page.locator('[data-testid="budget-add-funding"]').click()
      await page.locator('[data-testid="funding-form"]').waitFor()
      await page.locator('[data-testid="funding-item"]').selectOption(transportId)
      await page.locator('[data-testid="funding-amount"]').fill('100.000')
      await page.locator('[data-testid="funding-source-type"]').selectOption('external_unreconciled')
      expect(await page.locator('[data-testid="funding-source-account"]').count()).toBe(0)
      await page.locator('[data-testid="funding-date"]').fill(today)
      await page.locator('[data-testid="funding-also-revise"]').check()
      await page.locator('[data-testid="funding-save"]').click()
      await waitForToast(page, 'Pendanaan tersimpan dan revisi budget terpisah dibuat')
      workspace = await waitWorkspace(
        page,
        (entry) => itemNamed(entry, 'Transportasi').currentBudget === 1_100_000,
        'Transportasi current budget 1100000',
      )
      const transport = itemNamed(workspace, 'Transportasi')
      expect(transport.plannedAmount).toBe(1_000_000)
      expect(transport.revisionsTotal).toBe(100_000)
      expect(transport.revisions.length).toBe(1)
      expect(transport.fundingRecords.length).toBe(1)
      expect(transport.fundingRecords[0]?.sourceType).toBe('external_unreconciled')
      expect(transport.fundingRecords[0]?.unreconciled).toBe(true)
      expect(accountNamed(workspace, 'Bank Utama').cachedBalance).toBe(balancesBeforeExternal.bank)
      expect(accountNamed(workspace, 'Dompet Tunai').cachedBalance).toBe(balancesBeforeExternal.cash)
      expect(accountNamed(workspace, 'Kantong Dapur').cachedBalance).toBe(balancesBeforeExternal.pocket)

      // 4) External funding without explicit revision leaves budget untouched.
      await page.locator('[data-testid="budget-add-funding"]').click()
      await page.locator('[data-testid="funding-form"]').waitFor()
      await page.locator('[data-testid="funding-item"]').selectOption(hiburanId)
      await page.locator('[data-testid="funding-amount"]').fill('25.000')
      await page.locator('[data-testid="funding-source-type"]').selectOption('external_unreconciled')
      await page.locator('[data-testid="funding-date"]').fill(today)
      await page.locator('[data-testid="funding-save"]').click()
      await waitForToast(page, 'Pendanaan tersimpan tanpa mengubah budget')
      workspace = await waitWorkspace(
        page,
        (entry) => itemNamed(entry, 'Hiburan').fundedAmount === 25_000,
        'Hiburan funding 25000',
      )
      expect(itemNamed(workspace, 'Hiburan').currentBudget).toBe(500_000)
      expect(itemNamed(workspace, 'Hiburan').revisions.length).toBe(0)
    })
  })

  test('S-03/AC-04/AC-14 detail income, expense, transfer, refund, adjustment, edit, delete, audit and mode lock', async () => {
    await withPage({ width: 1440, height: 900, storageState: storage }, async (page) => {
      await page.goto(`${BASE}/catat`, { waitUntil: 'networkidle' })
      await page.locator('[data-testid="catat-page"]').waitFor({ timeout: 20_000 })
      await page.locator('[data-testid="detail-event-form"]').waitFor()

      // Expense on detail item reduces account balance and increases realization.
      await page.locator('[data-testid="tx-amount"]').fill('100.000')
      await page.locator('[data-testid="tx-date"]').fill(today)
      await page.locator('[data-testid="tx-account"]').selectOption(cashId)
      await page.locator('[data-testid="tx-item"]').selectOption(transportId)
      await page.locator('[data-testid="tx-description"]').fill('Bensin minggu 1')
      await page.locator('[data-testid="tx-submit"]').click()
      await waitForToast(page, 'Transaksi tersimpan')
      await waitForText(page.locator('[data-testid="tx-last-message"]'), 'saldo rekening diperbarui')
      let workspace = await waitWorkspace(
        page,
        (entry) => itemNamed(entry, 'Transportasi').realization === 100_000,
        'Transportasi realization 100000',
      )
      expect(accountNamed(workspace, 'Dompet Tunai').cachedBalance).toBe(1_900_000)
      expect(itemNamed(workspace, 'Transportasi').realizationSource).toBe('detail')

      // Income increases recorded income and bank balance.
      await page.locator('[data-testid="tx-kind-income"]').click()
      await page.locator('[data-testid="tx-amount"]').fill('300.000')
      await page.locator('[data-testid="tx-date"]').fill(today)
      await page.locator('[data-testid="tx-account"]').selectOption(bankId)
      await page.locator('[data-testid="tx-description"]').fill('Bonus proyek')
      await page.locator('[data-testid="tx-submit"]').click()
      await waitForToast(page, 'Transaksi tersimpan')
      workspace = await waitWorkspace(
        page,
        (entry) => entry.totals.recordedIncome === 350_000,
        'recorded income 350000 including 50000 new income funding',
      )
      expect(accountNamed(workspace, 'Bank Utama').cachedBalance).toBe(10_100_000)

      // Transfer is one two-sided event and keeps total balance unchanged.
      await page.locator('[data-testid="mode-transfer"]').click()
      await page.locator('[data-testid="transfer-form"]').waitFor()
      await page.locator('[data-testid="transfer-from"]').selectOption(bankId)
      await page.locator('[data-testid="transfer-to"]').selectOption(cashId)
      await page.locator('[data-testid="transfer-amount"]').fill('150.000')
      await page.locator('[data-testid="transfer-date"]').fill(today)
      await page.locator('[data-testid="transfer-description"]').fill('Isi dompet tunai')
      await waitForText(page.locator('[data-testid="transfer-preview"]'), 'Rp0')
      await page.locator('[data-testid="transfer-submit"]').click()
      await waitForToast(page, 'Transfer tersimpan')
      workspace = await waitWorkspace(
        page,
        (entry) =>
          accountNamed(entry, 'Bank Utama').cachedBalance === 9_950_000 &&
          accountNamed(entry, 'Dompet Tunai').cachedBalance === 2_050_000,
        'transfer balances',
      )
      expect(accountNamed(workspace, 'Dompet Tunai').cachedBalance).toBe(2_050_000)

      // Refund linked to the original expense reduces realization, not new income.
      await page.locator('[data-testid="mode-detail"]').click()
      await page.locator('[data-testid="detail-event-form"]').waitFor()
      await page.locator('[data-testid="tx-kind-refund"]').click()
      await page.locator('[data-testid="tx-amount"]').fill('20.000')
      await page.locator('[data-testid="tx-date"]').fill(today)
      await page.locator('[data-testid="tx-account"]').selectOption(cashId)
      await page.locator('[data-testid="tx-item"]').selectOption(transportId)
      await page.locator('[data-testid="tx-refund-of"]').waitFor()
      await waitUntil(
        async () => (await page.locator('[data-testid="tx-refund-of"] option').count()) > 1,
        'refund original expense option',
      )
      await page.locator('[data-testid="tx-refund-of"]').selectOption({ index: 1 })
      await page.locator('[data-testid="tx-description"]').fill('Refund bensin')
      await page.locator('[data-testid="tx-submit"]').click()
      await waitForToast(page, 'Transaksi tersimpan')
      workspace = await waitWorkspace(
        page,
        (entry) => itemNamed(entry, 'Transportasi').realization === 80_000,
        'Transportasi realization 80000 after refund',
      )
      expect(accountNamed(workspace, 'Dompet Tunai').cachedBalance).toBe(2_070_000)
      expect(workspace.totals.recordedIncome).toBe(350_000)

      // Adjustment changes account balance only.
      await page.locator('[data-testid="tx-kind-adjustment"]').click()
      await page.locator('[data-testid="tx-amount"]').fill('-5.000')
      await page.locator('[data-testid="tx-date"]').fill(today)
      await page.locator('[data-testid="tx-account"]').selectOption(cashId)
      await page.locator('[data-testid="tx-description"]').fill('Koreksi selisih kas')
      await page.locator('[data-testid="tx-submit"]').click()
      await waitForToast(page, 'Transaksi tersimpan')
      workspace = await waitWorkspace(
        page,
        (entry) => accountNamed(entry, 'Dompet Tunai').cachedBalance === 2_065_000,
        'cash balance 2065000 after adjustment',
      )
      expect(accountNamed(workspace, 'Dompet Tunai').cachedBalance).toBe(2_065_000)

      // Edit the original expense from Riwayat: 100k -> 120k, realization becomes 100k.
      const expenseRow = page.locator(
        '[data-testid="history-row"][data-event-kind="expense"]',
        { hasText: 'Bensin minggu 1' },
      )
      await expenseRow.locator('[data-testid="history-edit"]').click()
      await page.locator('[data-testid="edit-event-modal"]').waitFor()
      await page.locator('[data-testid="edit-event-amount"]').fill('120.000')
      await page.locator('[data-testid="edit-event-save"]').click()
      await waitForToast(page, 'Transaksi diperbarui')
      workspace = await waitWorkspace(
        page,
        (entry) => itemNamed(entry, 'Transportasi').realization === 100_000,
        'Transportasi realization 100000 after edit',
      )
      expect(accountNamed(workspace, 'Dompet Tunai').cachedBalance).toBe(2_045_000)

      // Delete the adjustment with confirmation: void status, balance restored.
      const adjustmentRow = page.locator('[data-testid="history-row"][data-event-kind="adjustment"]')
      await adjustmentRow.locator('[data-testid="history-delete"]').click()
      await page.locator('[data-testid="delete-event-modal"]').waitFor()
      await page.locator('[data-testid="delete-event-reason"]').fill('Salah input')
      await page.locator('[data-testid="delete-event-confirm"]').click()
      await waitForToast(page, 'Transaksi dibatalkan dan saldo dikembalikan')
      workspace = await waitWorkspace(
        page,
        (entry) => accountNamed(entry, 'Dompet Tunai').cachedBalance === 2_050_000,
        'cash balance restored to 2050000',
      )
      expect(accountNamed(workspace, 'Dompet Tunai').cachedBalance).toBe(2_050_000)
      const voidRow = page.locator('[data-testid="history-row"][data-event-kind="adjustment"]')
      await waitForText(voidRow, 'Dibatalkan')
      expect(await voidRow.locator('[data-testid="history-delete"]').count()).toBe(0)

      const actions = await readAuditActions(workspace.household.id)
      expect(actions).toContain('financial_event.update')
      expect(actions).toContain('financial_event.delete')
      expect(actions).toContain('adjustment.create')
      expect(actions).toContain('budget_item.revise')
      expect(actions).toContain('funding.create')

      // Mode lock: UI disables mode select, API rejects mode change with 409 MODE_LOCKED.
      await page.goto(`${BASE}/budget`, { waitUntil: 'networkidle' })
      await page.locator('[data-testid="budget-page"]').waitFor({ timeout: 20_000 })
      await itemCard(page, 'Transportasi').locator('[data-testid="budget-item-edit"]').click()
      await page.locator('[data-testid="item-form"]').waitFor()
      expect(await page.locator('[data-testid="item-mode"]').isDisabled()).toBe(true)
      await waitForText(page.locator('[data-testid="item-form"]'), 'Mode terkunci')
      await page.locator('.modal .acts button', { hasText: 'Batal' }).click()

      const lockedWorkspace = await loadWorkspace(page)
      const transportItem = itemNamed(lockedWorkspace, 'Transportasi')
      const modeAttempt = await api<{ error?: { code?: string } }>(
        page,
        `/api/budget/items/${transportItem.id}`,
        {
          method: 'PATCH',
          body: {
            baseRevision: transportItem.revision,
            mode: 'summary_total',
            operationId: `e2e-mode-${Date.now()}`,
          },
        },
      )
      expect(modeAttempt.status).toBe(409)
      expect(modeAttempt.body.error?.code).toBe('MODE_LOCKED')

      // Item with records cannot be deleted.
      await itemCard(page, 'Transportasi').locator('[data-testid="budget-item-delete"]').click()
      await page.locator('[data-testid="delete-item-confirm"]').click()
      await page.locator('[data-testid="delete-item-error"]').waitFor()
      expect(await page.locator('[data-testid="delete-item-error"]').textContent()).toContain(
        'tidak bisa dihapus',
      )
      await page.locator('.modal .acts button', { hasText: 'Batal' }).click()
    })
  })

  test('S-04/AC-05/AC-06/AC-11/AC-12 cumulative total reports, mixed bank, duplicate submit and conflict resolution', async () => {
    await withPage({ width: 1440, height: 900, storageState: storage }, async (page) => {
      await page.goto(`${BASE}/catat?mode=summary_total`, { waitUntil: 'networkidle' })
      await page.locator('[data-testid="catat-page"]').waitFor({ timeout: 20_000 })
      await page.locator('[data-testid="summary-total-form"]').waitFor()
      const before = await loadWorkspace(page)
      const bankBefore = accountNamed(before, 'Bank Utama').cachedBalance

      // First cumulative total 300k.
      await page.locator('[data-testid="summary-total-amount"]').fill('300000')
      await page.locator('[data-testid="summary-total-date"]').fill(today)
      await waitForText(page.locator('[data-testid="summary-total-preview-realization"]'), 'Rp300.000')
      await page.locator('[data-testid="summary-total-save"]').click()
      await waitForToast(page, 'Laporan ringkas tersimpan')
      let workspace = await waitWorkspace(
        page,
        (entry) => itemNamed(entry, 'Hiburan').realization === 300_000,
        'Hiburan realization 300000',
      )
      expect(accountNamed(workspace, 'Bank Utama').cachedBalance).toBe(bankBefore)
      expect(itemNamed(workspace, 'Hiburan').reports.length).toBe(1)

      // Second cumulative total 450k replaces 300k, not 300k + 450k.
      await page.locator('[data-testid="summary-total-amount"]').fill('450000')
      await page.locator('[data-testid="summary-total-date"]').fill(today)
      await waitForText(page.locator('[data-testid="summary-total-preview-realization"]'), 'Rp450.000')
      await page.locator('[data-testid="summary-total-save"]').click()
      await waitForToast(page, 'Laporan ringkas tersimpan')
      workspace = await waitWorkspace(
        page,
        (entry) => itemNamed(entry, 'Hiburan').realization === 450_000,
        'Hiburan realization 450000',
      )
      let hiburan = itemNamed(workspace, 'Hiburan')
      expect(hiburan.realization).toBe(450_000)
      expect(hiburan.reports.length).toBe(2)
      expect(hiburan.reports.filter((report) => report.status === 'superseded').length).toBe(1)
      expect(hiburan.reports.filter((report) => report.isCurrent).length).toBe(1)
      expect(accountNamed(workspace, 'Bank Utama').cachedBalance).toBe(bankBefore)

      // AC-11: duplicate API request with the same operationId replays one report version.
      const duplicateOp = `e2e-dup-${Date.now()}`
      const dupBody = {
        itemId: hiburanId,
        method: 'total',
        reportedTotal: 460_000,
        conditionDate: today,
        baseRevision: hiburan.reportRevision,
        operationId: duplicateOp,
      }
      const dupFirst = await api<{ reportId?: string; error?: unknown }>(page, '/api/summary-reports', {
        method: 'POST',
        body: dupBody,
      })
      const dupSecond = await api<{ reportId?: string; error?: unknown }>(page, '/api/summary-reports', {
        method: 'POST',
        body: dupBody,
      })
      expect(dupFirst.status).toBeLessThan(300)
      expect(dupSecond.status).toBeLessThan(300)
      expect(dupSecond.body.reportId).toBe(dupFirst.body.reportId ?? '')
      workspace = await waitWorkspace(
        page,
        (entry) => itemNamed(entry, 'Hiburan').realization === 460_000,
        'Hiburan realization 460000 after duplicate operation',
      )
      hiburan = itemNamed(workspace, 'Hiburan')
      expect(hiburan.reports.length).toBe(3)
      expect(hiburan.reportRevision).toBe(3)

      // AC-11 UI: double submit event with the same operationId still creates one version.
      await page.locator('[data-testid="summary-total-amount"]').fill('470000')
      await page.locator('[data-testid="summary-total-date"]').fill(today)
      await waitForText(page.locator('[data-testid="summary-total-preview-realization"]'), 'Rp470.000')
      await page.locator('[data-testid="summary-total-form"]').evaluate((form) => {
        form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
        form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
      })
      await waitForToast(page, 'Laporan ringkas tersimpan')
      workspace = await waitWorkspace(
        page,
        (entry) => itemNamed(entry, 'Hiburan').realization === 470_000,
        'Hiburan realization 470000 after double submit',
      )
      hiburan = itemNamed(workspace, 'Hiburan')
      expect(hiburan.reports.length).toBe(4)
      expect(hiburan.reportRevision).toBe(4)

      // AC-12: stale form conflicts with a newer server report; user explicitly applies theirs.
      await waitForText(page.locator('[data-testid="summary-total-preview-realization"]'), 'Rp470.000')
      const pageB = await page.context().newPage()
      try {
        await pageB.goto(`${BASE}/catat?mode=summary_total`, { waitUntil: 'networkidle' })
        await pageB.locator('[data-testid="summary-total-form"]').waitFor()
        await waitForText(
          pageB.locator('[data-testid="summary-total-preview-realization"]'),
          'Rp470.000',
        )
        await pageB.locator('[data-testid="summary-total-amount"]').fill('500000')
        await waitForText(
          pageB.locator('[data-testid="summary-total-preview-realization"]'),
          'Rp500.000',
        )
        await pageB.locator('[data-testid="summary-total-save"]').click()
        await waitForToast(pageB, 'Laporan ringkas tersimpan')
        await waitWorkspace(
          pageB,
          (entry) => itemNamed(entry, 'Hiburan').realization === 500_000,
          'Hiburan realization 500000 from second page',
        )

        await page.locator('[data-testid="summary-total-save"]').click()
        await page.locator('[data-testid="conflict-panel"]').waitFor()
        const conflictText = (await page.locator('[data-testid="conflict-panel"]').textContent()) ?? ''
        expect(conflictText).toContain('Rp470.000')
        expect(conflictText).toContain('Rp500.000')
        expect(conflictText).toContain('Tidak ada penimpaan diam-diam')
        await page.locator('[data-testid="conflict-apply-mine"]').click()
        await waitForToast(page, 'Laporan ringkas tersimpan')
        workspace = await waitWorkspace(
          page,
          (entry) => {
            const item = itemNamed(entry, 'Hiburan')
            return item.reports.length === 6 && item.realization === 470_000
          },
          'conflict resolved with my number as new report version',
        )
        hiburan = itemNamed(workspace, 'Hiburan')
        const currentReport = hiburan.reports.find((report) => report.isCurrent)
        expect(currentReport?.reportedTotal).toBe(470_000)
        expect(currentReport?.status).toBe('active')
        expect(hiburan.reports.filter((report) => report.status === 'superseded').length).toBe(5)
        expect(accountNamed(workspace, 'Bank Utama').cachedBalance).toBe(bankBefore)
      } finally {
        await pageB.close()
      }
    })
  })

  test('S-04/AC-07/AC-09/AC-10/AC-13 pocket reports, negative block and backdated funding review flag', async () => {
    await withPage({ width: 1440, height: 900, storageState: storage }, async (page) => {
      await page.goto(`${BASE}/catat?mode=summary_pocket`, { waitUntil: 'networkidle' })
      await page.locator('[data-testid="catat-page"]').waitFor({ timeout: 20_000 })
      await page.locator('[data-testid="summary-pocket-form"]').waitFor()
      expect(await page.locator('[data-testid="pocket-item"]').inputValue()).toBe(dapurId)

      // First pocket report: opening 1.000.000 + inflows 250.000 - 0 - remaining 900.000 = 350.000.
      await page.locator('[data-testid="pocket-remaining"]').fill('900000')
      await page.locator('[data-testid="pocket-condition-date"]').fill(today)
      await waitForText(page.locator('[data-testid="pocket-preview-realization"]'), 'Rp350.000')
      await waitForText(page.locator('[data-testid="pocket-preview"]'), 'Rp1.000.000 + Rp250.000 - Rp0 - Rp900.000')
      await page.locator('[data-testid="pocket-save"]').click()
      await waitForToast(page, 'Laporan sisa kantong tersimpan')
      let workspace = await waitWorkspace(
        page,
        (entry) => itemNamed(entry, 'Belanja Dapur').realization === 350_000,
        'pocket realization 350000',
      )
      let dapur = itemNamed(workspace, 'Belanja Dapur')
      expect(dapur.currentBudget).toBe(1_500_000)
      expect(accountNamed(workspace, 'Kantong Dapur').cachedBalance).toBe(900_000)
      const reports = dapur.reports
      let current = reports.find((report) => report.isCurrent)
      expect(current?.reportedRemaining).toBe(900_000)
      expect(current?.appliedAccountDelta).toBe(-350_000)

      // Second pocket report applies only the delta from the previous applied report.
      await page.locator('[data-testid="pocket-remaining"]').fill('800000')
      await page.locator('[data-testid="pocket-condition-date"]').fill(today)
      await waitForText(page.locator('[data-testid="pocket-preview-realization"]'), 'Rp450.000')
      await page.locator('[data-testid="pocket-save"]').click()
      await waitForToast(page, 'Laporan sisa kantong tersimpan')
      workspace = await waitWorkspace(
        page,
        (entry) => itemNamed(entry, 'Belanja Dapur').realization === 450_000,
        'pocket realization 450000',
      )
      dapur = itemNamed(workspace, 'Belanja Dapur')
      expect(accountNamed(workspace, 'Kantong Dapur').cachedBalance).toBe(800_000)
      expect(dapur.reports.length).toBe(2)
      current = dapur.reports.find((report) => report.isCurrent)
      const superseded = dapur.reports.find((report) => report.status === 'superseded')
      expect(current?.appliedAccountDelta).toBe(-450_000)
      expect(superseded?.appliedAccountDelta).toBe(-350_000)
      expect(accountNamed(workspace, 'Bank Utama').cachedBalance).toBe(9_950_000)

      // Negative realization is blocked and never saved.
      await page.locator('[data-testid="pocket-remaining"]').fill('2000000')
      await page.locator('[data-testid="pocket-condition-date"]').fill(today)
      await page.locator('[data-testid="negative-realization-banner"]').waitFor()
      expect(await page.locator('[data-testid="pocket-save"]').isDisabled()).toBe(true)
      expect(await page.locator('[data-testid="negative-realization-banner"]').textContent()).toContain(
        'negatif',
      )
      workspace = await loadWorkspace(page)
      expect(itemNamed(workspace, 'Belanja Dapur').reports.length).toBe(2)
      expect(accountNamed(workspace, 'Kantong Dapur').cachedBalance).toBe(800_000)

      // Fix the remaining amount and save a third report (realization 400k, balance 850k).
      await page.locator('[data-testid="pocket-remaining"]').fill('850000')
      await page.locator('[data-testid="pocket-condition-date"]').fill(today)
      await page.locator('[data-testid="negative-realization-banner"]').waitFor({ state: 'hidden' })
      await waitForText(page.locator('[data-testid="pocket-preview-realization"]'), 'Rp400.000')
      await page.locator('[data-testid="pocket-save"]').click()
      await waitForToast(page, 'Laporan sisa kantong tersimpan')
      workspace = await waitWorkspace(
        page,
        (entry) => itemNamed(entry, 'Belanja Dapur').realization === 400_000,
        'pocket realization 400000',
      )
      expect(accountNamed(workspace, 'Kantong Dapur').cachedBalance).toBe(850_000)
      expect(itemNamed(workspace, 'Belanja Dapur').reports.length).toBe(3)

      // AC-13: backdated funding after the condition date flags the current report needs_review.
      await page.goto(`${BASE}/budget`, { waitUntil: 'networkidle' })
      await page.locator('[data-testid="budget-page"]').waitFor({ timeout: 20_000 })
      await itemCard(page, 'Belanja Dapur').locator('[data-testid="budget-item-fund"]').click()
      await page.locator('[data-testid="funding-form"]').waitFor()
      await page.locator('[data-testid="funding-amount"]').fill('25.000')
      await page.locator('[data-testid="funding-source-type"]').selectOption('new_income')
      await page.locator('[data-testid="funding-date"]').fill(previousDayKey(today))
      await page.locator('[data-testid="funding-save"]').click()
      await waitForToast(page, 'Pendanaan tersimpan tanpa mengubah budget')
      workspace = await waitWorkspace(
        page,
        (entry) => itemNamed(entry, 'Belanja Dapur').needsReview,
        'Belanja Dapur needs review after backdated funding',
      )
      dapur = itemNamed(workspace, 'Belanja Dapur')
      expect(dapur.reportStatus).toBe('needs_review')
      expect(dapur.fundedAmount).toBe(275_000)
      expect(dapur.currentBudget).toBe(1_500_000)
      expect(accountNamed(workspace, 'Kantong Dapur').cachedBalance).toBe(875_000)
      expect(await page.locator('[data-testid="budget-incomplete-banner"]').isVisible()).toBe(true)
      await waitForText(itemCard(page, 'Belanja Dapur'), 'Perlu ditinjau')
    })
  })

  test('S-05 review checklist, close incomplete month, closed guard and reopen', async () => {
    await withPage({ width: 1440, height: 900, storageState: storage }, async (page) => {
      await page.goto(`${BASE}/budget`, { waitUntil: 'networkidle' })
      await page.locator('[data-testid="budget-page"]').waitFor({ timeout: 20_000 })
      await page.locator('[data-testid="budget-open-review"]').click()
      await page.locator('[data-testid="review-panel"]').waitFor()

      const checkboxes = page.locator('[data-testid="review-panel"] input[type="checkbox"]')
      const checkboxCount = await checkboxes.count()
      expect(checkboxCount).toBe(4)
      for (let index = 0; index < checkboxCount; index += 1) {
        await checkboxes.nth(index).check()
      }
      await page.locator('[data-testid="review-panel"] textarea[name="note"]').fill('Review bulan selesai')
      await page.locator('[data-testid="review-save"]').click()
      await waitForToast(page, 'Review bulan tersimpan')
      let workspace = await waitWorkspace(
        page,
        (entry) => entry.review.note === 'Review bulan selesai',
        'monthly review note saved',
      )
      expect(
        workspace.review.checklist
          .filter((item) => ['categories', 'balances', 'goals', 'variance'].includes(item.key))
          .every((item) => item.checked),
      ).toBe(true)
      expect(workspace.review.acknowledgements.length).toBe(1)
      expect(workspace.review.acknowledgements[0]?.name).toBe('Fajar Nugroho')

      await page.locator('[data-testid="budget-close-open"]').click()
      await page.locator('[data-testid="close-period-confirm"]').waitFor()
      expect(await page.locator('[data-testid="close-period-confirm"]').textContent()).toContain(
        'belum lengkap',
      )
      await page.locator('[data-testid="close-period-confirm"]').click()
      await waitForToast(page, 'Bulan ditutup')
      workspace = await waitWorkspace(
        page,
        (entry) => entry.period?.status === 'closed',
        'period closed',
      )
      expect(workspace.period?.closeCompleteness).toBe('incomplete')
      await page.locator('[data-testid="budget-closed-banner"]').waitFor()
      expect(await page.locator('[data-testid="budget-add-item"]').count()).toBe(0)

      // Closed period rejects new events with 409 PERIOD_CLOSED.
      const blocked = await api<{ error?: { code?: string } }>(page, '/api/events', {
        method: 'POST',
        body: {
          kind: 'income',
          accountId: bankId,
          amount: 1_000,
          occurredOn: today,
          description: 'Tidak boleh masuk bulan tertutup',
          operationId: `e2e-closed-${Date.now()}`,
        },
      })
      expect(blocked.status).toBe(409)
      expect(blocked.body.error?.code).toBe('PERIOD_CLOSED')

      await page.goto(`${BASE}/catat`, { waitUntil: 'networkidle' })
      await page.locator('[data-testid="catat-page"]').waitFor({ timeout: 20_000 })
      await page.locator('[data-testid="catat-closed-banner"]').waitFor()
      expect(await page.locator('[data-testid="tx-submit"]').isDisabled()).toBe(true)

      // Reopen online restores editing.
      await page.goto(`${BASE}/budget`, { waitUntil: 'networkidle' })
      await page.locator('[data-testid="budget-page"]').waitFor({ timeout: 20_000 })
      await page.locator('[data-testid="budget-reopen"]').click()
      await page.locator('[data-testid="reopen-period-confirm"]').click()
      await waitForToast(page, 'Bulan dibuka ulang')
      workspace = await waitWorkspace(
        page,
        (entry) => entry.period?.status === 'active',
        'period reopened',
      )
      expect(workspace.period?.reopenCount).toBe(1)
      expect(await page.locator('[data-testid="budget-add-item"]').isVisible()).toBe(true)

      const actions = await readAuditActions(workspace.household.id)
      expect(actions).toContain('monthly_review.save')
      expect(actions).toContain('budget_period.close')
      expect(actions).toContain('budget_period.reopen')
      expect(actions).toContain('summary_report.needs_review')
    })
  })

  test('AC-03 copy previous month copies structure and current plan only, without realization or history', async () => {
    await withPage({ width: 1440, height: 900, storageState: storage }, async (page) => {
      await page.goto(`${BASE}/budget`, { waitUntil: 'networkidle' })
      await page.locator('[data-testid="budget-page"]').waitFor({ timeout: 20_000 })
      const source = await loadWorkspace(page)
      const targetMonth = nextMonthKey(month)
      expect(source.month).toBe(month)
      const sourceMonthLabel =
        (await page.locator('[data-testid="budget-month-label"]').textContent()) ?? ''

      await page.locator('[data-testid="budget-next-month"]').click()
      await page.locator('[data-testid="budget-empty"]').waitFor({ timeout: 20_000 })
      await waitUntil(
        async () =>
          ((await page.locator('[data-testid="budget-month-label"]').textContent()) ?? '') !==
          sourceMonthLabel,
        'budget month label to advance to next month',
      )
      expect(await page.locator('[data-testid="budget-copy-prev"]').isVisible()).toBe(true)

      await page.locator('[data-testid="budget-copy-prev"]').click()
      await waitForToast(page, 'disalin')
      const copied = await waitWorkspace(
        page,
        (entry) => entry.month === targetMonth && entry.items.length === source.items.length,
        'next month copied from previous month',
        targetMonth,
      )
      expect(copied.period?.status).toBe('active')
      expect(copied.items.length).toBe(source.items.length)
      for (const sourceItem of source.items) {
        const copy = copied.items.find(
          (item) => item.name === sourceItem.name && item.kind === sourceItem.kind,
        )
        if (!copy) throw new Error(`Copied item missing: ${sourceItem.name}`)
        expect(copy.plannedAmount).toBe(sourceItem.currentBudget)
        expect(copy.currentBudget).toBe(sourceItem.currentBudget)
        expect(copy.revisions.length).toBe(0)
        expect(copy.revisionsTotal).toBe(0)
        expect(copy.fundingRecords.length).toBe(0)
        expect(copy.reports.length).toBe(0)
        if (sourceItem.mode === 'detail') {
          expect(copy.realization).toBe(0)
        } else {
          expect(copy.realization).toBeNull()
        }
        expect(copy.reportRevision).toBe(0)
        if (sourceItem.kind !== 'goal_deposit') {
          if (sourceItem.mode === 'detail') {
            expect(copy.unreported).toBe(false)
          } else {
            expect(copy.unreported).toBe(true)
          }
          expect(copy.mode).toBe(sourceItem.mode)
        }
        if (sourceItem.mode === 'summary_pocket') {
          expect(copy.pocketAccountId).toBe(sourceItem.pocketAccountId)
        }
        if (sourceItem.kind === 'goal_deposit') {
          expect(copy.goalId).toBe(sourceItem.goalId)
        }
      }
      for (const account of source.accounts) {
        const copiedAccount = copied.accounts.find((entry) => entry.id === account.id)
        expect(copiedAccount?.cachedBalance).toBe(account.cachedBalance)
      }
      expect(await page.locator('[data-testid="budget-item-card"]').count()).toBe(3)
      expect(await page.locator('[data-testid="budget-goal-card"]').count()).toBe(1)
      expect(await page.locator('[data-testid="budget-incomplete-banner"]').isVisible()).toBe(true)
    })
  })

  test('S-06 history filters and honest summary completeness banner', async () => {
    await withPage({ width: 1440, height: 900, storageState: storage }, async (page) => {
      await page.goto(`${BASE}/riwayat`, { waitUntil: 'networkidle' })
      await page.locator('[data-testid="riwayat-page"]').waitFor({ timeout: 20_000 })
      await page.locator('[data-testid="history-rows"]').waitFor()
      const rows = page.locator('[data-testid="history-row"]')
      const totalRows = await rows.count()
      expect(totalRows).toBeGreaterThan(5)

      await page.locator('[data-testid="history-kind"]').selectOption('expense')
      await waitUntil(async () => {
        const kinds = await rows.evaluateAll((elements) =>
          elements.map((element) => element.getAttribute('data-event-kind')),
        )
        return kinds.length > 0 && kinds.every((kind) => kind === 'expense')
      }, 'history filtered to expense rows')
      expect(await rows.count()).toBe(1)

      await page.locator('[data-testid="history-reset"]').click()
      await page.locator('[data-testid="history-status"]').selectOption('void')
      await waitUntil(async () => (await rows.count()) === 1, 'history filtered to one void row')
      await waitForText(rows.first(), 'Dibatalkan')
      await waitForText(rows.first(), 'Koreksi selisih kas')

      await page.locator('[data-testid="history-reset"]').click()
      await page.locator('[data-testid="history-search"]').fill('Bensin')
      await waitUntil(async () => (await rows.count()) === 2, 'history search Bensin')
      await waitForText(rows.first(), 'Bensin')

      await page.locator('[data-testid="history-reset"]').click()
      await page.locator('[data-testid="history-month"]').selectOption(month)
      await waitUntil(async () => {
        const count = await rows.count()
        if (count === 0) return false
        const texts = await rows.allTextContents()
        return texts.every((text) => text.includes(month))
      }, 'history filtered by month')

      await page.locator('[data-testid="history-reset"]').click()
      await page.locator('[data-testid="history-account"]').selectOption(pocketId)
      await waitUntil(async () => {
        const count = await rows.count()
        if (count === 0) return false
        const texts = await rows.allTextContents()
        return texts.every((text) => text.includes('Kantong Dapur'))
      }, 'history filtered by pocket account')

      await page.locator('[data-testid="history-reset"]').click()
      await page.locator('[data-testid="history-item"]').selectOption(transportId)
      await waitUntil(async () => {
        const count = await rows.count()
        if (count === 0) return false
        const texts = await rows.allTextContents()
        return texts.every((text) => text.includes('Pos: Transportasi'))
      }, 'history filtered by budget item')

      await page.locator('[data-testid="history-reset"]').click()
      const workspace = await loadWorkspace(page)
      await page.locator('[data-testid="history-recorder"]').selectOption(workspace.members[0]!.userId)
      await waitUntil(async () => (await rows.count()) > 5, 'history filtered by recorder')

      // Summary home: honest incomplete banner + reported realization values.
      await page.goto(`${BASE}/`, { waitUntil: 'networkidle' })
      await page.locator('[data-testid="summary-page"]').waitFor({ timeout: 20_000 })
      await page.locator('[data-testid="summary-completeness-banner"]').waitFor()
      await waitForText(page.locator('[data-testid="summary-completeness-banner"]'), 'perlu ditinjau')
      const summaryItems = page.locator('[data-testid="summary-budget-item"]')
      expect(await summaryItems.count()).toBe(4)
      const itemTexts = await summaryItems.allTextContents()
      const dapurText = itemTexts.find((text) => text.includes('Belanja Dapur')) ?? ''
      const transportText = itemTexts.find((text) => text.includes('Transportasi')) ?? ''
      const hiburanText = itemTexts.find((text) => text.includes('Hiburan')) ?? ''
      expect(dapurText).toContain('Realisasi Rp400.000')
      expect(transportText).toContain('Realisasi Rp100.000')
      expect(hiburanText).toContain('Realisasi Rp470.000')
      expect(await page.locator('.cols-4 .kpi').nth(0).locator('.val').textContent()).toBe(
        'Rp12.875.000',
      )
      expect(await page.locator('.cols-4 .kpi').nth(0).locator('.sub').textContent()).toBe(
        '3 rekening aktif',
      )
      expect(await page.locator('[data-testid="summary-realization"]').textContent()).toContain(
        'Rp970.000',
      )
    })
  })
})
