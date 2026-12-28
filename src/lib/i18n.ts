import { LANG_STORAGE_KEY } from './theme'

export const LOCALES = ['id', 'en'] as const
export type Locale = (typeof LOCALES)[number]
export const DEFAULT_LOCALE: Locale = 'id'

export function isLocale(value: unknown): value is Locale {
  return typeof value === 'string' && (LOCALES as readonly string[]).includes(value)
}

/**
 * Every UI string is authored as an English/Indonesian pair at its call site,
 * mirroring the mockup's `{{t:English|Bahasa Indonesia}}` helper. MVP releases
 * render Indonesian; the English side stays ready for review.
 */
export function translate(locale: Locale, en: string, id: string): string {
  return locale === 'en' ? en : id
}

export function readStoredLocale(): Locale | null {
  try {
    const value = window.localStorage.getItem(LANG_STORAGE_KEY)
    return isLocale(value) ? value : null
  } catch {
    return null
  }
}

export function writeStoredLocale(value: Locale): void {
  try {
    window.localStorage.setItem(LANG_STORAGE_KEY, value)
  } catch {
    // See writeStoredTheme.
  }
}

export function readLocaleFromSearch(search: string): Locale | null {
  const value = new URLSearchParams(search).get('lang')
  return isLocale(value) ? value : null
}

/** MVP default is Indonesian; EN stays a preview until translations are reviewed. */
export function readInitialLocale(): Locale {
  if (typeof window === 'undefined') return DEFAULT_LOCALE
  return readLocaleFromSearch(window.location.search) ?? readStoredLocale() ?? DEFAULT_LOCALE
}

export function applyLocaleToDocument(locale: Locale): void {
  document.documentElement.lang = locale
  document.documentElement.dataset.lang = locale
}
