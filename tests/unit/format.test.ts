import { describe, expect, test } from 'bun:test'
import { formatRupiah, formatRupiahSigned, groupThousands, parseRupiah } from '@/shared/format'

describe('Rupiah formatting (mockup style)', () => {
  test('formats positive and negative amounts like the mockup', () => {
    expect(formatRupiah(0)).toBe('Rp0')
    expect(formatRupiah(1_500_000)).toBe('Rp1.500.000')
    expect(formatRupiah(-100_000)).toBe('-Rp100.000')
    expect(formatRupiah(999_999_999_999)).toBe('Rp999.999.999.999')
    expect(formatRupiahSigned(200_000)).toBe('+Rp200.000')
    expect(formatRupiahSigned(-100_000)).toBe('-Rp100.000')
    expect(formatRupiahSigned(0)).toBe('Rp0')
  })

  test('groups thousands with dots', () => {
    expect(groupThousands('1500000')).toBe('1.500.000')
    expect(groupThousands('999')).toBe('999')
    expect(() => groupThousands('12.000')).toThrow()
  })

  test('rejects non-integer amounts', () => {
    expect(() => formatRupiah(1000.5)).toThrow()
    expect(() => formatRupiah(Number.NaN)).toThrow()
    expect(() => formatRupiahSigned(Number.POSITIVE_INFINITY)).toThrow()
  })

  test('parses common Indonesian Rupiah input', () => {
    expect(parseRupiah('Rp1.500.000')).toBe(1_500_000)
    expect(parseRupiah('Rp 1.500.000')).toBe(1_500_000)
    expect(parseRupiah('-Rp100.000')).toBe(-100_000)
    expect(parseRupiah('Rp-100.000')).toBe(-100_000)
    expect(parseRupiah('+Rp200.000')).toBe(200_000)
    expect(parseRupiah('1500000')).toBe(1_500_000)
    expect(parseRupiah('Rp0')).toBe(0)
    expect(parseRupiah('')).toBeNull()
    expect(parseRupiah('Rp1,500,000')).toBeNull()
    expect(parseRupiah('12.34')).toBeNull()
    expect(parseRupiah('seribu')).toBeNull()
  })

  test('format/parse roundtrip for safe integers within product limits', () => {
    const samples = [0, 1, 999, 1_000, 1_500_000, -100_000, 999_999_999_999]
    for (const amount of samples) {
      expect(parseRupiah(formatRupiah(amount))).toBe(amount)
    }
  })
})
