import { describe, expect, test } from 'bun:test'
import { isDevPreview } from '@/lib/runtime'
import {
  createThemeInitScript,
  isThemePreference,
  LANG_STORAGE_KEY,
  nextThemePreference,
  readThemeFromSearch,
  resolveTheme,
  THEME_STORAGE_KEY,
  THEMES,
} from '@/lib/theme'

describe('theme helpers', () => {
  test('uses the same storage keys as the mockup', () => {
    expect(THEME_STORAGE_KEY).toBe('azbudget:theme')
    expect(LANG_STORAGE_KEY).toBe('azbudget:lang')
    expect(THEMES).toEqual(['light', 'dark', 'system'])
  })

  test('cycle order is light -> dark -> system -> light', () => {
    expect(nextThemePreference('light')).toBe('dark')
    expect(nextThemePreference('dark')).toBe('system')
    expect(nextThemePreference('system')).toBe('light')
  })

  test('resolves system preference from the OS flag', () => {
    expect(resolveTheme('light', true)).toBe('light')
    expect(resolveTheme('dark', false)).toBe('dark')
    expect(resolveTheme('system', true)).toBe('dark')
    expect(resolveTheme('system', false)).toBe('light')
  })

  test('validates stored / query values', () => {
    expect(isThemePreference('dark')).toBe(true)
    expect(isThemePreference('blue')).toBe(false)
    expect(isThemePreference(null)).toBe(false)
    expect(readThemeFromSearch('?theme=dark')).toBe('dark')
    expect(readThemeFromSearch('?theme=neon')).toBeNull()
    expect(readThemeFromSearch('')).toBeNull()
  })

  test('pre-paint script applies theme before first paint and locks language in production/test', () => {
    const script = createThemeInitScript()
    expect(script).toContain("localStorage.getItem('azbudget:theme')")
    expect(script).toContain("window.matchMedia('(prefers-color-scheme: dark)')")
    expect(script).toContain("r.classList.toggle('dark',d)")
    expect(script).toContain("r.lang=l;r.dataset.lang=l")
    expect(script).toContain("r.dataset.theme=d?'dark':'light'")
    expect(script).toContain("r.classList.add('rm')")
    // Under bun test import.meta.env.DEV is not true, so no EN preview is baked in.
    expect(isDevPreview()).toBe(false)
    expect(script).not.toContain("localStorage.getItem('azbudget:lang')")
    expect(script).toContain('l=null;')
  })
})
