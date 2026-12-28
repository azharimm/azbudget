/**
 * Asset and liability rules (PRD §10, FR-07, AC-19..AC-21).
 *
 * - Valuation changes never touch cash or income/expense.
 * - Buying an asset moves cash into the asset (net worth unchanged, not an expense).
 * - Borrowing increases cash and liability (not income, net worth unchanged).
 * - Paying principal decreases cash and liability (net worth unchanged);
 *   interest/fees are a separate expense that reduces net worth.
 */
import { validationError } from './errors'
import { assertNonNegativeAmount, assertPositiveAmount } from './money'

export interface AssetValuationLike {
  id?: string
  assetId?: string
  value: number
  valuedOn: string
  createdAt: string
}

export interface LiabilitySnapshotLike {
  id?: string
  liabilityId?: string
  balance: number
  valuedOn: string
  createdAt: string
}

function compareRecency(
  left: { valuedOn: string; createdAt: string; id?: string },
  right: { valuedOn: string; createdAt: string; id?: string },
): number {
  if (left.valuedOn !== right.valuedOn) return left.valuedOn < right.valuedOn ? -1 : 1
  if (left.createdAt !== right.createdAt) return left.createdAt < right.createdAt ? -1 : 1
  return (left.id ?? '').localeCompare(right.id ?? '')
}

/** Latest valuation by valuedOn, then createdAt, then id. Snapshots are append-only. */
export function latestValuation(valuations: readonly AssetValuationLike[]): AssetValuationLike | null {
  let latest: AssetValuationLike | null = null
  for (const valuation of valuations) {
    assertNonNegativeAmount(valuation.value, 'valuation.value')
    if (latest === null || compareRecency(valuation, latest) > 0) latest = valuation
  }
  return latest
}

export function latestAssetValue(valuations: readonly AssetValuationLike[]): number {
  return latestValuation(valuations)?.value ?? 0
}

export function latestLiabilitySnapshot(snapshots: readonly LiabilitySnapshotLike[]): LiabilitySnapshotLike | null {
  let latest: LiabilitySnapshotLike | null = null
  for (const snapshot of snapshots) {
    assertNonNegativeAmount(snapshot.balance, 'snapshot.balance')
    if (latest === null || compareRecency(snapshot, latest) > 0) latest = snapshot
  }
  return latest
}

export function latestLiabilityBalance(snapshots: readonly LiabilitySnapshotLike[]): number {
  return latestLiabilitySnapshot(snapshots)?.balance ?? 0
}

export interface WealthEffect {
  cashDelta: number
  assetDelta: number
  liabilityDelta: number
  income: number
  expense: number
  /** netWorthDelta = cashDelta + assetDelta - liabilityDelta; also = income - expense. */
  netWorthDelta: number
}

/** AC-19: valuation changes history only; no cash, income, or expense movement. */
export function valuationEffect(params: { previousValue: number; nextValue: number }): WealthEffect {
  const previousValue = assertNonNegativeAmount(params.previousValue, 'previousValue')
  const nextValue = assertNonNegativeAmount(params.nextValue, 'nextValue')
  // Re-valuing the same asset replaces its recorded value; no cash is created or spent.
  return {
    cashDelta: 0,
    assetDelta: nextValue - previousValue,
    liabilityDelta: 0,
    income: 0,
    expense: 0,
    netWorthDelta: nextValue - previousValue,
  }
}

/** AC-20: buy asset 1m from an account -> cash -1m, asset +1m, net worth unchanged. */
export function assetPurchaseEffect(params: { amount: number }): WealthEffect {
  const amount = assertPositiveAmount(params.amount, 'amount')
  return {
    cashDelta: -amount,
    assetDelta: amount,
    liabilityDelta: 0,
    income: 0,
    expense: 0,
    netWorthDelta: 0,
  }
}

/** AC-21: borrow 5m -> cash +5m, liability +5m, not income, net worth unchanged. */
export function liabilityBorrowEffect(params: { amount: number }): WealthEffect {
  const amount = assertPositiveAmount(params.amount, 'amount')
  return {
    cashDelta: amount,
    assetDelta: 0,
    liabilityDelta: amount,
    income: 0,
    expense: 0,
    netWorthDelta: 0,
  }
}

/** AC-21: pay principal 1m + fee 50k -> cash -1.05m, liability -1m, expense 50k. */
export function liabilityPaymentEffect(params: {
  principalAmount: number
  feeAmount?: number
}): WealthEffect {
  const principal = assertPositiveAmount(params.principalAmount, 'principalAmount')
  const fee = assertNonNegativeAmount(params.feeAmount ?? 0, 'feeAmount')
  return {
    cashDelta: -(principal + fee),
    assetDelta: 0,
    liabilityDelta: -principal,
    income: 0,
    expense: fee,
    netWorthDelta: -fee,
  }
}

/**
 * Balance reconciliation adjustment: the delta is a correction, not income or
 * expense automatically (PRD §10.5).
 */
export function reconciliationEffect(params: { difference: number }): WealthEffect {
  const difference = params.difference
  if (!Number.isSafeInteger(difference)) {
    throw validationError('Reconciliation difference must be an integer', { difference })
  }
  return {
    cashDelta: difference,
    assetDelta: 0,
    liabilityDelta: 0,
    income: 0,
    expense: 0,
    netWorthDelta: difference,
  }
}
