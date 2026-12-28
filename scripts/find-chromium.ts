/**
 * Locates a Chromium executable for Playwright: explicit CHROMIUM_PATH, then
 * Playwright's own resolution, then the usual ms-playwright cache folders.
 */
import { existsSync, readdirSync } from 'node:fs'
import path from 'node:path'
import { chromium } from 'playwright'

export function findChromium(): string {
  const candidates: string[] = []
  if (process.env.CHROMIUM_PATH) candidates.push(process.env.CHROMIUM_PATH)
  try {
    candidates.push(chromium.executablePath())
  } catch {
    // Default executable resolution may fail; fall through to cached browsers.
  }
  const roots = [
    '/data/.cache/ms-playwright',
    path.join(process.env.HOME ?? '', '.cache', 'ms-playwright'),
  ]
  for (const root of roots) {
    if (!root || !existsSync(root)) continue
    for (const entry of readdirSync(root).sort().reverse()) {
      if (!entry.startsWith('chromium-')) continue
      const entryDir = path.join(root, entry)
      for (const arch of ['chrome-linux', 'chrome-linux64', 'chrome-linux-arm64']) {
        candidates.push(path.join(entryDir, arch, 'chrome'))
      }
      for (const arch of readdirSync(entryDir).filter((name) => name.startsWith('chrome-linux'))) {
        candidates.push(path.join(entryDir, arch, 'chrome'))
      }
    }
  }
  const found = candidates.find((candidate) => existsSync(candidate))
  if (!found) throw new Error('No Chromium executable found. Set CHROMIUM_PATH or run `bunx playwright install chromium`.')
  return found
}
