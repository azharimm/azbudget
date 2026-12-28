import { describe, expect, test } from 'bun:test'
import {
  DEFAULT_LOCALE,
  isLocale,
  LOCALES,
  readLocaleFromSearch,
  translate,
} from '@/lib/i18n'

describe('i18n helpers', () => {
  test('MVP locale is Indonesian and the catalog accepts id/en', () => {
    expect(DEFAULT_LOCALE).toBe('id')
    expect(LOCALES).toEqual(['id', 'en'])
    expect(isLocale('id')).toBe(true)
    expect(isLocale('en')).toBe(true)
    expect(isLocale('fr')).toBe(false)
    expect(isLocale(undefined)).toBe(false)
  })

  test('t(en, id) returns Indonesian by default and English in preview', () => {
    expect(translate('id', 'Summary', 'Ringkasan')).toBe('Ringkasan')
    expect(translate('en', 'Summary', 'Ringkasan')).toBe('Summary')
  })

  test('reads ?lang= override only for supported locales', () => {
    expect(readLocaleFromSearch('?lang=en')).toBe('en')
    expect(readLocaleFromSearch('?lang=id')).toBe('id')
    expect(readLocaleFromSearch('?lang=fr')).toBeNull()
    expect(readLocaleFromSearch('')).toBeNull()
  })
})
