import { describe, expect, test } from 'bun:test'
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'

const repo = path.resolve(import.meta.dir, '..', '..')
const tokensCss = readFileSync(path.join(repo, 'src/styles/tokens.css'), 'utf8')

const PAIRS: ReadonlyArray<readonly [fg: string, bg: string, min: number, what: string]> = [
  ['ink', 'bg', 4.5, 'body text on bg'],
  ['muted', 'surface', 4.5, 'secondary text on surface'],
  ['on-primary', 'primary', 4.5, 'primary button label'],
  ['primary-ink', 'primary-soft', 4.5, 'soft primary badge text'],
  ['good-ink', 'good-soft', 4.5, 'good badge'],
  ['warn-ink', 'warn-soft', 4.5, 'warning badge'],
  ['bad-ink', 'bad-soft', 4.5, 'bad badge'],
  ['info-ink', 'info-soft', 4.5, 'info badge'],
  ['hero-ink', 'hero', 4.5, 'hero card text'],
]

function parseCustomProperties(block: string): Record<string, string> {
  const vars: Record<string, string> = {}
  for (const match of block.matchAll(/--([a-z0-9-]+):\s*([^;]+);/g)) {
    const [, name, value] = match
    if (name && value) vars[name] = value.trim()
  }
  return vars
}

const rootBlock = tokensCss.match(/:root\{([\s\S]*?)\n\}/)?.[1] ?? ''
const darkBlock = tokensCss.match(/:root\[data-theme="dark"\]\{([\s\S]*?)\}/)?.[1] ?? ''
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
  test('every WCAG AA pair passes in both light and dark themes', () => {
    for (const mode of ['light', 'dark'] as const) {
      for (const [fg, bg, min, what] of PAIRS) {
        const fgHex = cssVars[mode][fg]
        const bgHex = cssVars[mode][bg]
        expect(fgHex).toBeDefined()
        expect(bgHex).toBeDefined()
        if (!fgHex || !bgHex) continue
        const ratio = contrastRatio(fgHex, bgHex)
        expect({ mode, what, pass: ratio >= min, ratio: Number(ratio.toFixed(2)) }).toEqual({
          mode,
          what,
          pass: true,
          ratio: Number(ratio.toFixed(2)),
        })
      }
    }
  })

  test('bundled brand, provider logos, and fonts are present', () => {
    for (const rel of [
      'public/fonts/Fraunces.ttf',
      'public/fonts/PlusJakartaSans.ttf',
      'public/brand/mark.svg',
      'public/brand/google-g.svg',
      'public/brand/providers/bca.svg',
      'public/brand/providers/stockbit.png',
    ]) {
      expect(existsSync(path.join(repo, rel))).toBe(true)
    }
  })
})
