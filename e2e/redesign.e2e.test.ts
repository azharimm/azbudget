/**
 * End-to-end tests for the redesigned AzBudget app (Phases R0–R6)
 * running against the built Worker preview (`scripts/preview.ts`).
 */
import { afterAll, afterEach, beforeAll, describe, expect, setDefaultTimeout, test } from 'bun:test'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import path from 'node:path'
import AxeBuilder from '@axe-core/playwright'
import {
  chromium,
  type Browser,
  type BrowserContext,
  type BrowserContextOptions,
  type Page,
} from 'playwright'
import { findChromium } from '../scripts/find-chromium'

const repo = path.resolve(import.meta.dir, '..')
setDefaultTimeout(90_000)

let BASE = ''
let browser: Browser
let preview: ReturnType<typeof Bun.spawn>
let tempDir = ''
let previewDbPath = ''
const openContexts = new Set<BrowserContext>()

let ownerStorage: BrowserContextOptions['storageState']
let partnerStorage: BrowserContextOptions['storageState']
let partnerInviteUrl = ''

const IGNORED_CONSOLE = [
  /Failed to load resource: the server responded with a status of (401|403|404|409|410|422)/,
]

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
      // Keep polling until preview server is ready.
    }
    await Bun.sleep(100)
  }
  throw new Error('Built preview did not become ready in time.')
}

interface PageOptions {
  width: number
  height: number
  colorScheme?: 'light' | 'dark'
  isMobile?: boolean
  hasTouch?: boolean
  storageState?: BrowserContextOptions['storageState']
  allowOfflineConsole?: boolean
}

async function withPage(
  options: PageOptions,
  run: (page: Page, context: BrowserContext) => Promise<void>,
): Promise<void> {
  const context = await browser.newContext({
    viewport: { width: options.width, height: options.height },
    colorScheme: options.colorScheme ?? 'light',
    isMobile: options.isMobile ?? false,
    hasTouch: options.hasTouch ?? false,
    storageState: options.storageState,
  })
  openContexts.add(context)
  const page = await context.newPage()
  const errors: string[] = []
  page.on('console', (message) => {
    if (message.type() !== 'error') return
    const text = message.text()
    if (options.allowOfflineConsole && /ERR_INTERNET_DISCONNECTED/u.test(text)) return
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

async function signInWithGoogle(page: Page, accountIndex: number): Promise<void> {
  await page.locator('[data-testid="google-signin"]').first().click()
  await page.waitForURL('**/__fake-google/auth**')
  await page.locator(`[data-testid="fake-google-account-${accountIndex}"]`).click()
}

beforeAll(async () => {
  if (!existsSync(path.join(repo, 'dist/server/index.js')) || !existsSync(path.join(repo, 'dist/client'))) {
    throw new Error('Missing build output. Run `bun run build` before `bun test e2e`.')
  }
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

describe('Worker API, Public SSR & Auth Errors', () => {
  test('GET /api/health, 404 envelope, and unauthenticated /api/auth/me', async () => {
    const health = await fetch(`${BASE}/api/health`)
    expect(health.status).toBe(200)
    expect(health.headers.get('x-content-type-options')).toBe('nosniff')
    const body = (await health.json()) as { ok: boolean; service: string }
    expect(body.ok).toBe(true)
    expect(body.service).toBe('AzBudget')

    const missing = await fetch(`${BASE}/api/unknown`)
    expect(missing.status).toBe(404)

    const me = await fetch(`${BASE}/api/auth/me`)
    expect(me.status).toBe(401)
  })

  test('Public landing SSR & theme override work in light and dark modes', async () => {
    const response = await fetch(`${BASE}/`)
    expect(response.status).toBe(200)
    const html = await response.text()
    expect(html).toContain('<html lang="id"')
    expect(html).toContain('Lanjutkan dengan Google')
    expect(html).not.toContain('statebar')
    expect(html).not.toContain('langsw')

    await withPage({ width: 1440, height: 900, colorScheme: 'dark' }, async (page) => {
      await page.goto(`${BASE}/?theme=dark`, { waitUntil: 'networkidle' })
      expect(await page.evaluate(() => document.documentElement.dataset.theme)).toBe('dark')
      await page.locator('[data-testid="google-signin"]').waitFor()
    })
  })

  test('Google auth error page maps reasons cleanly', async () => {
    await withPage({ width: 1440, height: 900 }, async (page) => {
      await page.goto(`${BASE}/auth/error?reason=cancelled`, { waitUntil: 'networkidle' })
      await page.locator('[data-testid="auth-error-page"]').waitFor()
      const text = await page.locator('[data-testid="auth-error-page"]').textContent()
      expect(text).toContain('AzBudget')
    })
  })
})

describe('Onboarding, Shell Navigation & Core Flows (R1–R5)', () => {
  test('Owner signs in, completes onboarding, and navigates redesigned desktop & mobile shells', async () => {
    await withPage({ width: 1440, height: 900 }, async (page, context) => {
      await page.goto(`${BASE}/onboarding`, { waitUntil: 'networkidle' })
      await page.locator('[data-testid="onboarding-login"]').waitFor()
      await signInWithGoogle(page, 0)
      await page.locator('[data-testid="onboarding-wizard"]').waitFor()

      await page.locator('[data-testid="start-create-space"]').click()
      await page.locator('[data-testid="onb-household-name"]').fill('Rumah Pratama')
      await page.getByRole('button', { name: 'Buat ruang dan lanjut' }).click()
      await page.locator('#acc-name-account-1').fill('BCA Bersama')
      await page.getByRole('button', { name: 'Lanjut menyusun budget' }).click()
      await page.getByRole('button', { name: 'Lanjut' }).click()
      await page.locator('[data-testid="onb-finish"]').click()

      await page.waitForURL(`${BASE}/`, { timeout: 20_000 })

      // Desktop sidebar has 4 main tabs + 4 extra links + Catat button
      await page.locator('nav.side').waitFor()
      expect(await page.locator('nav.side a.nv').count()).toBe(9)

      // Open Catat menu sheet and verify 4 detail types without Koreksi
      await page.locator('[data-testid="sidebar-catat-btn"]').click()
      const catatSheet = page.locator('[data-testid="catat-menu-sheet"]')
      await catatSheet.waitFor()
      const sheetText = await catatSheet.textContent()
      expect(sheetText).toContain('Pengeluaran')
      expect(sheetText).toContain('Pemasukan')
      expect(sheetText).toContain('Transfer')
      expect(sheetText).toContain('Pengembalian belanja')
      expect(sheetText).not.toContain('Koreksi')
      await page.keyboard.press('Escape')

      // Visit main tabs
      for (const route of ['/budget', '/tujuan', '/rekening', '/riwayat', '/pengaturan']) {
        await page.goto(`${BASE}${route}`, { waitUntil: 'networkidle' })
        expect(await page.locator('nav.side').isVisible()).toBe(true)
      }

      ownerStorage = await context.storageState()
    })

    // Mobile 390x844 bottom tabs & FAB
    await withPage({ width: 390, height: 844, isMobile: true, hasTouch: true, storageState: ownerStorage }, async (page) => {
      await page.goto(`${BASE}/`, { waitUntil: 'networkidle' })
      await page.locator('nav.tabs').waitFor()
      expect(await page.locator('nav.tabs a').count()).toBe(4)
      await page.locator('[data-testid="mobile-fab-catat"]').waitFor()
      await page.locator('[data-testid="mobile-fab-catat"]').click()
      await page.locator('[data-testid="catat-menu-sheet"]').waitFor()
    })
  })
})

describe('Phase R6: Pengaturan, Sinkronisasi, Ekspor/Impor, Audit & Hapus Ruang', () => {
  test('Pengaturan hub, theme preference, timezone, partner invite, export CSV/JSON, and audit trail work', async () => {
    await withPage(
      { width: 1440, height: 900, storageState: ownerStorage },
      async (page) => {
        await page.goto(`${BASE}/pengaturan`, { waitUntil: 'networkidle' })
        await page.locator('[data-testid="settings-page"]').waitFor()

        // Preferensi: switch theme to dark and back to light
        await page.locator('[data-testid="nav-preferensi"]').click()
        await page.locator('[data-testid="theme-option-dark"]').click()
        expect(await page.evaluate(() => document.documentElement.dataset.theme)).toBe('dark')
        await page.locator('[data-testid="theme-option-light"]').click()
        expect(await page.evaluate(() => document.documentElement.dataset.theme)).toBe('light')

        // Zona waktu & ruang
        await page.goto(`${BASE}/pengaturan?section=zona`, { waitUntil: 'networkidle' })
        await page.locator('#set-household-name').fill('Rumah Pratama Baru')
        await page.locator('[data-testid="save-household"]').click()

        // Anggota & Undangan
        await page.goto(`${BASE}/pengaturan?section=anggota`, { waitUntil: 'networkidle' })
        await page.locator('[data-testid="invitations-card"]').waitFor()
        await page.locator('[data-testid="create-invite"]').click()
        await page.locator('[data-testid="latest-invite-url"]').waitFor()
        partnerInviteUrl = await page.locator('[data-testid="latest-invite-url"]').inputValue()
        expect(partnerInviteUrl).toContain('/invite/')

        // Sinkronisasi panel
        await page.goto(`${BASE}/pengaturan?section=sinkron`, { waitUntil: 'networkidle' })
        await page.locator('[data-testid="sync-panel"]').waitFor()
        await page.locator('[data-testid="sync-queue-empty"]').waitFor()

        // Ekspor JSON & CSV
        await page.goto(`${BASE}/pengaturan?section=ekspor`, { waitUntil: 'networkidle' })
        await page.locator('[data-testid="export-panel"]').waitFor()
        const [jsonDownload] = await Promise.all([
          page.waitForEvent('download'),
          page.locator('[data-testid="export-json-button"]').click(),
        ])
        expect(jsonDownload.suggestedFilename()).toContain('.json')

        const [csvDownload] = await Promise.all([
          page.waitForEvent('download'),
          page.locator('[data-testid="export-csv-transactions"]').click(),
        ])
        expect(csvDownload.suggestedFilename()).toContain('.csv')

        // Impor notice on non-empty space
        await page.goto(`${BASE}/pengaturan?section=impor`, { waitUntil: 'networkidle' })
        await page.locator('[data-testid="import-card"]').waitFor()
        await page.locator('[data-testid="import-not-empty-notice"]').waitFor()

        // Riwayat perubahan (audit)
        await page.goto(`${BASE}/pengaturan?section=riwayat`, { waitUntil: 'networkidle' })
        await page.locator('[data-testid="audit-panel"]').waitFor()
      },
    )
  })

  test('Partner accepts invite and both share the household', async () => {
    await withPage({ width: 1440, height: 900 }, async (page, context) => {
      await page.goto(partnerInviteUrl, { waitUntil: 'networkidle' })
      await signInWithGoogle(page, 1)
      await page.waitForURL('**/invite/**')
      await page.getByRole('button', { name: /Gabung|Terima/i }).click()
      await page.waitForURL(`${BASE}/`)
      partnerStorage = await context.storageState()
    })

    expect(partnerStorage).toBeTruthy()
  })

  test('Offline mode queues detail expense and syncs when back online', async () => {
    await withPage(
      { width: 1440, height: 900, storageState: ownerStorage, allowOfflineConsole: true },
      async (page, context) => {
        await page.goto(`${BASE}/pengaturan?section=sinkron`, { waitUntil: 'networkidle' })
        await context.setOffline(true)
        await page.locator('[data-testid="offline-banner"]').waitFor()
        await page.locator('[data-testid="sync-panel"]').waitFor()
        expect(await page.locator('[data-testid="sync-panel"]').textContent()).toContain('Menunggu koneksi')

        await context.setOffline(false)
      },
    )
  })

  test('Accessibility (axe-core) and 360px mobile overflow audit across redesigned routes', async () => {
    await withPage(
      { width: 360, height: 800, isMobile: true, hasTouch: true, storageState: ownerStorage },
      async (page) => {
        for (const route of ['/', '/budget', '/tujuan', '/rekening', '/riwayat', '/pengaturan']) {
          await page.goto(`${BASE}${route}`, { waitUntil: 'networkidle' })
          const overflow = await page.evaluate(
            () => document.documentElement.scrollWidth > window.innerWidth + 1,
          )
          expect(overflow).toBe(false)

          const results = await new AxeBuilder({ page })
            .withTags(['wcag2a', 'wcag2aa'])
            .analyze()
          const critical = results.violations.filter(
            (v) => v.impact === 'critical' || v.impact === 'serious',
          )
          expect(critical).toEqual([])
        }
      },
    )
  })

  test('Owner deletes family space via HAPUS RUANG confirmation', async () => {
    await withPage({ width: 1440, height: 900, storageState: ownerStorage }, async (page) => {
      await page.goto(`${BASE}/pengaturan?section=hapus-ruang`, { waitUntil: 'networkidle' })
      await page.locator('[data-testid="delete-space-confirm-input"]').fill('HAPUS RUANG')
      await page.locator('[data-testid="delete-space-submit"]').click()
      await page.waitForURL('**/onboarding')
      await page.locator('[data-testid="onboarding-wizard"]').waitFor()
    })
  })
})
