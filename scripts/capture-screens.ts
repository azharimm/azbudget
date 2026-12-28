/**
 * Captures the public landing screenshots used for visual comparison with
 * Leon's mockup (`landing.html`). The authenticated workspace is captured by
 * the Playwright E2E suite instead, because it needs a signed-in session.
 *
 * Usage:
 *   bun run capture                         # against `bun run dev` (http://localhost:3000)
 *   bun run capture -- --base http://127.0.0.1:4173 --out test-results/phase-2
 *
 * Mobile captures add the mockup's `shot-full` class before the full-page
 * screenshot so the 390px shots are directly comparable (780px wide at DSF 2).
 */
import { mkdirSync } from 'node:fs'
import path from 'node:path'
import { chromium } from 'playwright'
import { findChromium } from './find-chromium'

function readArg(name: string): string | undefined {
  const index = process.argv.indexOf(`--${name}`)
  if (index >= 0) return process.argv[index + 1]
  const prefix = `--${name}=`
  return process.argv.find((arg) => arg.startsWith(prefix))?.slice(prefix.length)
}

const base = (readArg('base') ?? process.env.BASE ?? 'http://localhost:3000').replace(/\/$/, '')
const outDir = path.resolve(readArg('out') ?? process.env.OUT ?? 'test-results/phase-2')

const CASES = [
  { name: '1440-light', width: 1440, height: 900, deviceScaleFactor: 1, theme: 'light', mobile: false },
  { name: '1440-dark', width: 1440, height: 900, deviceScaleFactor: 1, theme: 'dark', mobile: false },
  { name: '390-light', width: 390, height: 844, deviceScaleFactor: 2, theme: 'light', mobile: true },
  { name: '390-dark', width: 390, height: 844, deviceScaleFactor: 2, theme: 'dark', mobile: true },
] as const

mkdirSync(outDir, { recursive: true })
const browser = await chromium.launch({ executablePath: findChromium(), headless: true })
let failed = false

try {
  for (const item of CASES) {
    // Mirror Leon's `shoot.py` context exactly: only viewport + DSF (no
    // isMobile / hasTouch) so 390px captures are directly comparable.
    const context = await browser.newContext({
      viewport: { width: item.width, height: item.height },
      deviceScaleFactor: item.deviceScaleFactor,
    })
    const page = await context.newPage()
    const errors: string[] = []
    page.on('console', (message) => {
      // Anonymous `/api/auth/me` answers 401 by design; browsers log it.
      if (message.type() === 'error' && !/status of 401/.test(message.text())) errors.push(message.text())
    })
    page.on('pageerror', (error) => errors.push(error.message))

    // Same query the mockup shots were captured with: `?theme=` selects the
    // mode for the visit, `shot-full` lets the mobile page grow to full height.
    await page.goto(`${base}/?theme=${item.theme}`, { waitUntil: 'networkidle' })
    await page.evaluate(() => document.fonts.ready)
    await page.waitForTimeout(900)
    if (item.mobile) await page.evaluate(() => document.documentElement.classList.add('shot-full'))
    if (item.mobile) {
      // Scroll through the page like shoot.py so any reveal-on-scroll content settles.
      const total = await page.evaluate(() => document.documentElement.scrollHeight)
      for (let y = 0; y < total; y += 400) {
        await page.evaluate((top) => window.scrollTo(0, top), y)
        await page.waitForTimeout(60)
      }
      await page.evaluate(() => window.scrollTo(0, 0))
      await page.waitForTimeout(500)
    }

    const file = path.join(outDir, `landing-${item.name}.png`)
    await page.screenshot({ path: file, fullPage: true })
    const summary = await page.evaluate(() => {
      const display = (selector: string) => {
        const element = document.querySelector<HTMLElement>(selector)
        return element ? getComputedStyle(element).display : 'none'
      }
      return {
        dark: document.documentElement.classList.contains('dark'),
        themeToggle: document.querySelector<HTMLElement>('[data-theme-btn]')?.dataset.mode,
        langSwitches: document.querySelectorAll('.langsw').length,
        overflow: document.documentElement.scrollWidth - window.innerWidth,
        hero: document.querySelectorAll('.lnd-hero').length,
        side: display('.side'),
        mTop: display('.m-top'),
        mBottom: display('.m-bottom'),
      }
    })
    console.log(`${item.name}: ${path.relative(process.cwd(), file)} ${JSON.stringify(summary)}`)
    if (errors.length > 0) {
      failed = true
      console.error(`  console errors:\n  ${errors.join('\n  ')}`)
    }
    await context.close()
  }
} finally {
  await browser.close()
}

if (failed) process.exit(1)
