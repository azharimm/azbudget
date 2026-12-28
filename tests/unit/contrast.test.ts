import { describe, expect, test } from 'bun:test'
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'

const repo = path.resolve(import.meta.dir, '..', '..')
const tokensCss = readFileSync(path.join(repo, 'src/styles/tokens.css'), 'utf8')
const brand = JSON.parse(readFileSync(path.join(repo, 'src/styles/brand.json'), 'utf8')) as {
  colors: Record<'light' | 'dark', Record<string, string>>
}

/** WCAG 2.1 AA contrast pairs, ported 1:1 from Leon's `build.py` PAIRS + `--strict`. */
const PAIRS: ReadonlyArray<readonly [fg: string, bg: string, min: number, what: string]> = [
  ['ink', 'canvas', 4.5, 'body text'],
  ['ink_soft', 'canvas', 4.5, 'secondary text'],
  ['ink_mute', 'card', 3.0, 'placeholder / hint (large or non-essential)'],
  ['on_accent', 'accent', 4.5, 'primary button label'],
  ['accent', 'canvas', 4.5, 'accent used as text/link'],
  ['accent_ink', 'accent_soft', 4.5, 'badge text'],
  ['ok', 'ok_soft', 4.5, 'ok badge'],
  ['warn', 'warn_soft', 4.5, 'warning badge'],
  ['danger', 'danger_soft', 4.5, 'danger badge'],
  ['spark_ink', 'spark_soft', 4.5, 'highlight text'],
]

function parseCustomProperties(block: string): Record<string, string> {
  const vars: Record<string, string> = {}
  for (const match of block.matchAll(/--([a-z0-9-]+):\s*([^;]+);/g)) {
    const [, name, value] = match
    if (name && value) vars[name] = value.trim()
  }
  return vars
}

const rootBlock = tokensCss.match(/:root\{([^}]+)\}/)?.[1] ?? ''
const darkBlock = tokensCss.match(/\.dark\{([^}]+)\}/)?.[1] ?? ''
const cssVars = {
  light: parseCustomProperties(rootBlock),
  dark: parseCustomProperties(darkBlock),
}

function channelToLinear(channel: number): number {
  const value = channel / 255
  return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4
}

function relativeLuminance(hex: string): number {
  const normalized = hex.trim().replace(/^#/, '')
  if (!/^[0-9a-fA-F]{6}$/.test(normalized)) throw new Error(`Unsupported hex colour: ${hex}`)
  const r = Number.parseInt(normalized.slice(0, 2), 16)
  const g = Number.parseInt(normalized.slice(2, 4), 16)
  const b = Number.parseInt(normalized.slice(4, 6), 16)
  return 0.2126 * channelToLinear(r) + 0.7152 * channelToLinear(g) + 0.0722 * channelToLinear(b)
}

export function contrastRatio(foregroundHex: string, backgroundHex: string): number {
  const a = relativeLuminance(foregroundHex)
  const b = relativeLuminance(backgroundHex)
  const lighter = Math.max(a, b)
  const darker = Math.min(a, b)
  return (lighter + 0.05) / (darker + 0.05)
}

describe('design tokens', () => {
  test('colours in tokens.css stay identical to brand.json for light and dark', () => {
    for (const mode of ['light', 'dark'] as const) {
      const expected = brand.colors[mode]
      expect(Object.keys(expected).length).toBeGreaterThan(20)
      for (const [rawName, value] of Object.entries(expected)) {
        if (rawName.startsWith('_')) continue
        const cssName = rawName.replaceAll('_', '-')
        expect({ mode, name: cssName, value: cssVars[mode][cssName]?.toLowerCase() }).toEqual({
          mode,
          name: cssName,
          value: value.toLowerCase(),
        })
      }
    }
  })

  test('every WCAG AA pair from build.py --strict passes in both themes', () => {
    const failures: string[] = []
    const ratios: Record<string, number> = {}
    for (const mode of ['light', 'dark'] as const) {
      for (const [fg, bg, minimum, what] of PAIRS) {
        const fgValue = brand.colors[mode][fg]
        const bgValue = brand.colors[mode][bg]
        expect({ mode, fg, fgValue, bgValue }).toMatchObject({
          fgValue: expect.any(String),
          bgValue: expect.any(String),
        })
        const ratio = contrastRatio(fgValue ?? '', bgValue ?? '')
        ratios[`${mode}:${fg}/${bg}`] = ratio
        if (ratio < minimum) {
          failures.push(`${mode} ${fg} on ${bg} = ${ratio.toFixed(2)} < ${minimum} (${what})`)
        }
      }
    }
    expect(failures).toEqual([])
    // Spot-check reference values so a broken luminance formula cannot pass silently.
    expect(contrastRatio('#FFFFFF', '#000000')).toBeCloseTo(21, 5)
    expect(contrastRatio('#1D4ED8', '#F6F8FC')).toBeGreaterThan(4.5)
    expect(ratios['light:ink/canvas']).toBeGreaterThan(10)
    expect(ratios['dark:ink/canvas']).toBeGreaterThan(10)
  })

  test('bundled fonts are woff2 OFL files referenced with relative /fonts URLs', () => {
    expect(tokensCss).not.toMatch(/\.ttf/i)
    expect(tokensCss).not.toMatch(/https?:\/\//i)
    for (const font of ['PlusJakartaSans-latin.woff2', 'JetBrainsMono-latin.woff2']) {
      expect(tokensCss).toContain(`/fonts/${font}`)
      expect(existsSync(path.join(repo, 'public/fonts', font))).toBe(true)
    }
    for (const license of ['PlusJakartaSans-OFL.txt', 'JetBrainsMono-OFL.txt']) {
      expect(existsSync(path.join(repo, 'public/fonts', license))).toBe(true)
    }
    const fontFaces = tokensCss.match(/@font-face/g) ?? []
    expect(fontFaces.length).toBe(2)
  })
})
