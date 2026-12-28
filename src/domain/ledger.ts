/**
 * Ledger rules for financial events and their entries (PRD §10.2, §10.5, FR-03, FR-05..FR-07).
 *
 * Every entry has exactly one target (account, asset, or liability) and a
 * signed integer delta (positive increases the target value, negative
 * decreases it). Transfers are one event with two balanced account entries.
 */
import { validationError } from './errors'
import { assertPositiveAmount, assertSignedDeltaAmount, sumAmounts } from './money'

export type LedgerEventKind =
  | 'income'
  | 'expense'
  | 'transfer'
  | 'refund'
  | 'adjustment'
  | 'asset_purchase'
  | 'liability_borrow'
  | 'liability_payment'
  | 'goal_use'

export interface LedgerEntry {
  accountId?: string | null
  assetId?: string | null
  liabilityId?: string | null
  deltaAmount: number
}

export function entryTargetCount(entry: LedgerEntry): number {
  return [entry.accountId, entry.assetId, entry.liabilityId].filter(
    (value) => value !== null && value !== undefined,
  ).length
}

export function assertEntryShape(entry: LedgerEntry): void {
  if (entryTargetCount(entry) !== 1) {
    throw validationError('Each event entry must target exactly one account, asset, or liability', { entry })
  }
  assertSignedDeltaAmount(entry.deltaAmount, 'entry.deltaAmount')
}

function requireAccountId(value: string | null | undefined, label: string): string {
  if (typeof value !== 'string' || value.length === 0) {
    throw validationError(`${label} is required`, { field: label })
  }
  return value
}

/** Validates event-level entry constraints for every event kind. */
export function assertEventShape(kind: LedgerEventKind, entries: readonly LedgerEntry[]): void {
  if (entries.length === 0) {
    throw validationError('A financial event requires at least one entry', { kind })
  }
  for (const entry of entries) assertEntryShape(entry)
  const accountEntries = entries.filter((entry) => entry.accountId)
  const assetEntries = entries.filter((entry) => entry.assetId)
  const liabilityEntries = entries.filter((entry) => entry.liabilityId)

  const expectSingleAccount = (sign: 1 | -1) => {
    if (entries.length !== 1 || accountEntries.length !== 1) {
      throw validationError(`${kind} requires exactly one account entry`, { kind })
    }
    const delta = accountEntries[0]?.deltaAmount ?? 0
    if (sign === 1 ? delta <= 0 : delta >= 0) {
      throw validationError(`${kind} account entry has the wrong sign`, { kind, deltaAmount: delta })
    }
  }

  switch (kind) {
    case 'income':
    case 'refund':
      expectSingleAccount(1)
      return
    case 'expense':
    case 'goal_use':
      expectSingleAccount(-1)
      return
    case 'adjustment':
      if (entries.length !== 1 || accountEntries.length !== 1) {
        throw validationError('adjustment requires exactly one account entry', { kind })
      }
      return
    case 'transfer': {
      if (entries.length !== 2 || accountEntries.length !== 2) {
        throw validationError('Transfer requires exactly two account entries', { kind })
      }
      const [from, to] = accountEntries
      if (!from || !to || from.accountId === to.accountId) {
        throw validationError('Transfer source and destination accounts must differ', { kind })
      }
      if (sumAmounts(accountEntries.map((entry) => entry.deltaAmount), 'transferSum') !== 0) {
        throw validationError('Transfer entries must sum to zero', { kind })
      }
      const hasNegative = accountEntries.some((entry) => entry.deltaAmount < 0)
      const hasPositive = accountEntries.some((entry) => entry.deltaAmount > 0)
      if (!hasNegative || !hasPositive) {
        throw validationError('Transfer requires one negative and one positive entry', { kind })
      }
      return
    }
    case 'asset_purchase': {
      if (entries.length !== 2 || accountEntries.length !== 1 || assetEntries.length !== 1) {
        throw validationError('Asset purchase requires one account entry and one asset entry', { kind })
      }
      const accountDelta = accountEntries[0]?.deltaAmount ?? 0
      const assetDelta = assetEntries[0]?.deltaAmount ?? 0
      if (accountDelta >= 0 || assetDelta <= 0 || accountDelta + assetDelta !== 0) {
        throw validationError('Asset purchase must decrease cash and increase the asset by the same amount', {
          kind,
          accountDelta,
          assetDelta,
        })
      }
      return
    }
    case 'liability_borrow': {
      if (entries.length !== 2 || accountEntries.length !== 1 || liabilityEntries.length !== 1) {
        throw validationError('Liability borrow requires one account entry and one liability entry', { kind })
      }
      const accountDelta = accountEntries[0]?.deltaAmount ?? 0
      const liabilityDelta = liabilityEntries[0]?.deltaAmount ?? 0
      if (accountDelta <= 0 || liabilityDelta <= 0 || accountDelta !== liabilityDelta) {
        throw validationError('Liability borrow must increase cash and liability by the same amount', {
          kind,
          accountDelta,
          liabilityDelta,
        })
      }
      return
    }
    case 'liability_payment': {
      if (entries.length !== 2 || accountEntries.length !== 1 || liabilityEntries.length !== 1) {
        throw validationError('Liability payment requires one account entry and one liability entry', { kind })
      }
      const accountDelta = accountEntries[0]?.deltaAmount ?? 0
      const liabilityDelta = liabilityEntries[0]?.deltaAmount ?? 0
      if (accountDelta >= 0 || liabilityDelta >= 0 || accountDelta !== liabilityDelta) {
        throw validationError('Liability payment must decrease cash and liability by the same principal amount', {
          kind,
          accountDelta,
          liabilityDelta,
        })
      }
      return
    }
    default: {
      const exhaustive: never = kind
      throw validationError('Unknown event kind', { kind: exhaustive })
    }
  }
}

// ---------------------------------------------------------------------------
// Entry builders (guarantee balanced/valid shapes)
// ---------------------------------------------------------------------------

function assertDistinctAccounts(fromAccountId: string, toAccountId: string): void {
  requireAccountId(fromAccountId, 'fromAccountId')
  requireAccountId(toAccountId, 'toAccountId')
  if (fromAccountId === toAccountId) {
    throw validationError('Transfer source and destination accounts must differ', {
      fromAccountId,
      toAccountId,
    })
  }
}

/** Two-sided transfer: source decreases, destination increases, sum zero. */
export function buildTransferEntries(params: {
  fromAccountId: string
  toAccountId: string
  amount: number
}): [LedgerEntry, LedgerEntry] {
  const amount = assertPositiveAmount(params.amount, 'amount')
  assertDistinctAccounts(params.fromAccountId, params.toAccountId)
  return [
    { accountId: params.fromAccountId, deltaAmount: -amount },
    { accountId: params.toAccountId, deltaAmount: amount },
  ]
}

export function buildExpenseEntry(params: { accountId: string; amount: number }): LedgerEntry {
  const amount = assertPositiveAmount(params.amount, 'amount')
  return { accountId: requireAccountId(params.accountId, 'accountId'), deltaAmount: -amount }
}

export function buildGoalUseEntry(params: { accountId: string; amount: number }): LedgerEntry {
  const amount = assertPositiveAmount(params.amount, 'amount')
  return { accountId: requireAccountId(params.accountId, 'accountId'), deltaAmount: -amount }
}

export function buildIncomeEntry(params: { accountId: string; amount: number }): LedgerEntry {
  const amount = assertPositiveAmount(params.amount, 'amount')
  return { accountId: requireAccountId(params.accountId, 'accountId'), deltaAmount: amount }
}

export function buildRefundEntry(params: { accountId: string; amount: number }): LedgerEntry {
  const amount = assertPositiveAmount(params.amount, 'amount')
  return { accountId: requireAccountId(params.accountId, 'accountId'), deltaAmount: amount }
}

export function buildAdjustmentEntry(params: { accountId: string; difference: number }): LedgerEntry {
  const difference = assertSignedDeltaAmount(params.difference, 'difference')
  return { accountId: requireAccountId(params.accountId, 'accountId'), deltaAmount: difference }
}

/** Cash decreases and the asset increases by the same acquisition value. */
export function buildAssetPurchaseEntries(params: {
  accountId: string
  assetId: string
  amount: number
}): [LedgerEntry, LedgerEntry] {
  const amount = assertPositiveAmount(params.amount, 'amount')
  return [
    { accountId: requireAccountId(params.accountId, 'accountId'), deltaAmount: -amount },
    { assetId: requireAccountId(params.assetId, 'assetId'), deltaAmount: amount },
  ]
}

/** Loan proceeds: cash increases and liability increases; not income. */
export function buildLiabilityBorrowEntries(params: {
  accountId: string
  liabilityId: string
  amount: number
}): [LedgerEntry, LedgerEntry] {
  const amount = assertPositiveAmount(params.amount, 'amount')
  return [
    { accountId: requireAccountId(params.accountId, 'accountId'), deltaAmount: amount },
    { liabilityId: requireAccountId(params.liabilityId, 'liabilityId'), deltaAmount: amount },
  ]
}

/** Principal payment: cash decreases and liability decreases; fee is a separate expense. */
export function buildLiabilityPaymentEntries(params: {
  accountId: string
  liabilityId: string
  principalAmount: number
}): [LedgerEntry, LedgerEntry] {
  const principal = assertPositiveAmount(params.principalAmount, 'principalAmount')
  return [
    { accountId: requireAccountId(params.accountId, 'accountId'), deltaAmount: -principal },
    { liabilityId: requireAccountId(params.liabilityId, 'liabilityId'), deltaAmount: -principal },
  ]
}

// ---------------------------------------------------------------------------
// Aggregation helpers
// ---------------------------------------------------------------------------

/** Sum of deltas in account entries (non-account entries contribute 0). */
export function accountDeltaOf(entries: readonly LedgerEntry[]): number {
  return sumAmounts(
    entries.filter((entry) => entry.accountId).map((entry) => entry.deltaAmount),
    'accountDelta',
  )
}

/** Sum of deltas in asset entries. */
export function assetDeltaOf(entries: readonly LedgerEntry[]): number {
  return sumAmounts(
    entries.filter((entry) => entry.assetId).map((entry) => entry.deltaAmount),
    'assetDelta',
  )
}

/** Sum of deltas in liability entries. */
export function liabilityDeltaOf(entries: readonly LedgerEntry[]): number {
  return sumAmounts(
    entries.filter((entry) => entry.liabilityId).map((entry) => entry.deltaAmount),
    'liabilityDelta',
  )
}

export function accountDeltasByAccount(entries: readonly LedgerEntry[]): Map<string, number> {
  const totals = new Map<string, number>()
  for (const entry of entries) {
    if (!entry.accountId) continue
    totals.set(entry.accountId, sumAmounts([totals.get(entry.accountId) ?? 0, entry.deltaAmount], 'accountDelta'))
  }
  return totals
}

/** Recorded balance = opening balance + all posted account deltas. */
export function computeAccountBalance(params: {
  openingBalance: number
  entries: readonly LedgerEntry[]
}): number {
  if (!Number.isSafeInteger(params.openingBalance)) {
    throw validationError('Opening balance must be a safe integer', { openingBalance: params.openingBalance })
  }
  return sumAmounts([params.openingBalance, accountDeltaOf(params.entries)], 'accountBalance')
}
