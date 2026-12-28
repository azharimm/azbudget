/**
 * Integer-Rupiah guards and arithmetic helpers. Money is always stored as an
 * integer number of Rupiah; floats, NaN, infinities, and out-of-range values
 * are rejected instead of being rounded or clamped.
 */
import { LIMITS } from '../shared/constants'
import { validationError } from './errors'

export function isPositiveAmount(value: number): boolean {
  return Number.isInteger(value) && value >= LIMITS.amountMin && value <= LIMITS.amountMax
}

export function isNonNegativeAmount(value: number): boolean {
  return Number.isInteger(value) && value >= 0 && value <= LIMITS.amountMax
}

export function isSignedDeltaAmount(value: number): boolean {
  return (
    Number.isInteger(value) &&
    value !== 0 &&
    value >= -LIMITS.amountMax &&
    value <= LIMITS.amountMax
  )
}

export function assertPositiveAmount(value: number, label = 'amount'): number {
  if (!isPositiveAmount(value)) {
    throw validationError(`${label} must be a whole Rupiah amount between ${LIMITS.amountMin} and ${LIMITS.amountMax}`, {
      field: label,
      value,
    })
  }
  return value
}

export function assertNonNegativeAmount(value: number, label = 'amount'): number {
  if (!isNonNegativeAmount(value)) {
    throw validationError(`${label} must be a whole Rupiah amount between 0 and ${LIMITS.amountMax}`, {
      field: label,
      value,
    })
  }
  return value
}

export function assertSignedDeltaAmount(value: number, label = 'deltaAmount'): number {
  if (!isSignedDeltaAmount(value)) {
    throw validationError(`${label} must be a nonzero whole Rupiah delta within ±${LIMITS.amountMax}`, {
      field: label,
      value,
    })
  }
  return value
}

/** Sums integer values while refusing unsafe totals (no silent precision loss). */
export function sumAmounts(values: readonly number[], label = 'total'): number {
  let total = 0
  for (const value of values) {
    if (!Number.isSafeInteger(value)) {
      throw validationError(`${label} contains a non-integer value`, { label, value })
    }
    total += value
    if (!Number.isSafeInteger(total)) {
      throw validationError(`${label} exceeds the safe integer range`, { label })
    }
  }
  return total
}

export function absAmount(value: number): number {
  return Math.abs(value)
}

/** Sum values that may only be non-negative whole amounts (already validated lists). */
export function sumPositiveAmounts(values: readonly number[], label = 'total'): number {
  for (const value of values) assertNonNegativeAmount(value, label)
  return sumAmounts(values, label)
}
