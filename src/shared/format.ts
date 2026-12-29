/**
 * Rupiah formatting helpers. Stored amounts are integer Rupiah; display
 * follows Leon's mockup: `Rp1.500.000`, `-Rp100.000`, `+Rp200.000`.
 */

function assertSafeInteger(amount: number): void {
  if (!Number.isSafeInteger(amount)) {
    throw new RangeError(`Rupiah amount must be a safe integer, received ${String(amount)}`)
  }
}

/** Groups thousands with dots: 1500000 -> "1.500.000". */
export function groupThousands(digits: string): string {
  if (!/^\d+$/.test(digits)) throw new RangeError(`Expected digits, received ${digits}`)
  return digits.replace(/\B(?=(\d{3})+(?!\d))/g, '.')
}

/**
 * Formats a numeric Rupiah text field while the user types (`700000` -> `700.000`).
 * Strips non-digit characters and leading zeros while preserving a single `0`.
 */
export function formatRupiahInput(raw: string): string {
  const digits = raw.replace(/\D/g, '')
  if (digits.length === 0) return ''
  const normalized = digits.replace(/^0+(?=\d)/, '')
  return groupThousands(normalized)
}

/** Formats integer Rupiah as `Rp1.500.000` or `-Rp100.000`. */
export function formatRupiah(amount: number): string {
  assertSafeInteger(amount)
  const sign = amount < 0 ? '-' : ''
  return `${sign}Rp${groupThousands(String(Math.abs(amount)))}`
}

/** Formats with an explicit sign for deltas: `+Rp200.000`, `-Rp100.000`, `Rp0`. */
export function formatRupiahSigned(amount: number): string {
  assertSafeInteger(amount)
  if (amount > 0) return `+${formatRupiah(amount)}`
  return formatRupiah(amount)
}

/**
 * Parses common Indonesian Rupiah input (`Rp1.500.000`, `Rp 1.500.000`,
 * `-Rp100.000`, `Rp-100.000`, `1500000`) into a safe integer. Returns null
 * when the text is not a valid whole-Rupiah amount. Business range limits are
 * enforced separately by Zod schemas.
 */
export function parseRupiah(input: string): number | null {
  let text = input.trim().replace(/[\s\u00a0]+/g, '')
  if (text.length === 0) return null
  let negative = false
  if (text.startsWith('-')) {
    negative = true
    text = text.slice(1)
  } else if (text.startsWith('+')) {
    text = text.slice(1)
  }
  if (/^rp/i.test(text)) {
    text = text.slice(2)
    if (text.startsWith('-')) {
      if (negative) return null
      negative = true
      text = text.slice(1)
    } else if (text.startsWith('+')) {
      if (negative) return null
      text = text.slice(1)
    }
  }
  if (!/^\d{1,3}(?:\.\d{3})*$|^\d+$/.test(text)) return null
  const digits = text.replace(/\./g, '')
  if (!/^\d+$/.test(digits) || digits.length > 16) return null
  const value = Number(digits)
  if (!Number.isSafeInteger(value)) return null
  if (value === 0) return 0
  return negative ? -value : value
}
