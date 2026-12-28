/**
 * Pocket ("ringkas: pemeriksaan sisa dana") rules (PRD §10.4, §10.5, AC-07..AC-10, AC-26, AC-27).
 *
 *   realisasi_inferensi = saldo_awal_kantong
 *                       + dana_masuk_kantong
 *                       - dana_keluar_nonbelanja
 *                       - sisa_dana_akhir
 *
 * The result is never clamped: a negative number blocks the save with
 * NEGATIVE_REALIZATION. Opening balance, inflows, non-spend outflows, and the
 * ending snapshot must all use the same cutoff (condition date).
 */
import { compareDateStrings } from './period'
import { negativeRealizationError, modeLockedError, validationError } from './errors'
import { assertNonNegativeAmount, assertPositiveAmount, sumAmounts } from './money'

export interface PocketInferenceInput {
  /** Pocket balance at the start of the tracked window (whole Rupiah, >= 0). */
  openingBalance: number
  /** Funding/top-ups/refunds into the pocket (each > 0). */
  inflows: readonly number[]
  /** Transfers out / refunds to other accounts / moves to goals; NOT spending (each > 0). */
  nonSpendOutflows: readonly number[]
  /** Reported remaining money in the pocket at the condition date (>= 0). */
  reportedRemaining: number
}

export interface PocketRealizationPreview {
  realization: number
  isNegative: boolean
  wouldBlock: boolean
  openingBalance: number
  totalInflows: number
  totalNonSpendOutflows: number
  reportedRemaining: number
}

/** Pure preview for UI/server: returns the raw (possibly negative) result. */
export function previewPocketRealization(input: PocketInferenceInput): PocketRealizationPreview {
  const openingBalance = assertNonNegativeAmount(input.openingBalance, 'openingBalance')
  const reportedRemaining = assertNonNegativeAmount(input.reportedRemaining, 'reportedRemaining')
  for (const inflow of input.inflows) assertPositiveAmount(inflow, 'inflows')
  for (const outflow of input.nonSpendOutflows) assertPositiveAmount(outflow, 'nonSpendOutflows')
  const totalInflows = sumAmounts(input.inflows, 'totalInflows')
  const totalNonSpendOutflows = sumAmounts(input.nonSpendOutflows, 'totalNonSpendOutflows')
  const realization = sumAmounts(
    [openingBalance, totalInflows, -totalNonSpendOutflows, -reportedRemaining],
    'realization',
  )
  return {
    realization,
    isNegative: realization < 0,
    wouldBlock: realization < 0,
    openingBalance,
    totalInflows,
    totalNonSpendOutflows,
    reportedRemaining,
  }
}

/** Throws NEGATIVE_REALIZATION (422) instead of silently clamping to zero. */
export function inferPocketRealization(input: PocketInferenceInput): number {
  const preview = previewPocketRealization(input)
  if (preview.realization < 0) {
    throw negativeRealizationError(
      'Pocket inference produced a negative realization; check balances and non-spend movements',
      {
        realization: preview.realization,
        openingBalance: preview.openingBalance,
        totalInflows: preview.totalInflows,
        totalNonSpendOutflows: preview.totalNonSpendOutflows,
        reportedRemaining: preview.reportedRemaining,
      },
    )
  }
  return preview.realization
}

// ---------------------------------------------------------------------------
// Linking pocket reports to the pocket account balance (AC-26)
// ---------------------------------------------------------------------------

export interface PocketReportApplicationLike {
  realization: number
  /** Net cumulative effect of this report version on the pocket account (= -realization). */
  appliedAccountDelta: number
}

export interface PocketReportApplicationPlan {
  previousRealization: number
  realization: number
  /** Net change in realization vs previous current report (can be negative for corrections). */
  realizationDelta: number
  previousAppliedAccountDelta: number
  /** Net cumulative effect the replacement report owns on the account. */
  newAppliedAccountDelta: number
  /** Balance delta for this save's adjustment event (positive restores money, negative spends). */
  adjustmentDelta: number
}

/** Net cumulative account effect owned by a report version with this realization. */
export function pocketAppliedAccountDelta(realization: number): number {
  assertNonNegativeAmount(realization, 'realization')
  return -realization
}

/**
 * First report R1: adjustment = -R1. Correction to R2: adjustment = (-R2) - (-R1)
 * = R1 - R2, i.e. the old impact is reversed and the replacement applied once.
 * Net account effect after both saves is exactly -R2.
 */
export function planPocketReportApplication(params: {
  previous: PocketReportApplicationLike | null
  nextRealization: number
}): PocketReportApplicationPlan {
  const nextRealization = assertNonNegativeAmount(params.nextRealization, 'nextRealization')
  const previousRealization = params.previous?.realization ?? 0
  const previousAppliedAccountDelta = params.previous?.appliedAccountDelta ?? 0
  const newAppliedAccountDelta = pocketAppliedAccountDelta(nextRealization)
  return {
    previousRealization,
    realization: nextRealization,
    realizationDelta: nextRealization - previousRealization,
    previousAppliedAccountDelta,
    newAppliedAccountDelta,
    adjustmentDelta: newAppliedAccountDelta - previousAppliedAccountDelta,
  }
}

/** Reversing/removing the current report restores its applied account delta. */
export function planPocketReportReversal(previous: PocketReportApplicationLike): {
  adjustmentDelta: number
} {
  return { adjustmentDelta: 0 - previous.appliedAccountDelta }
}

// ---------------------------------------------------------------------------
// Pocket account movement classification and isolation (PRD §10.5, §10.6)
// ---------------------------------------------------------------------------

export type PocketEventKind =
  | 'income'
  | 'expense'
  | 'transfer'
  | 'refund'
  | 'adjustment'
  | 'asset_purchase'
  | 'liability_borrow'
  | 'liability_payment'
  | 'goal_use'

export type PocketMovementClass = 'inflow' | 'non_spend_outflow' | 'spending' | 'ignored'

export interface PocketMovementContext {
  /** Adjustment event generated by a summary report's applied delta (already represented by remaining). */
  isReportAdjustment?: boolean
}

/**
 * Classifies one posted account entry against a pocket account:
 * - any positive delta (funding, income, refund, manual positive correction) is `inflow`,
 *   except system report adjustments which are ignored (the reported remaining already captures them);
 * - outgoing transfer / manual negative adjustment is `non_spend_outflow`;
 * - detail spending kinds (expense, goal_use, asset_purchase, liability_payment) are `spending`
 *   and are rejected on a pocket account in the same period.
 */
export function classifyPocketMovement(
  kind: PocketEventKind,
  deltaAmount: number,
  context: PocketMovementContext = {},
): PocketMovementClass {
  if (!Number.isSafeInteger(deltaAmount) || deltaAmount === 0) {
    throw validationError('Pocket movement delta must be a nonzero integer', { deltaAmount })
  }
  if (kind === 'adjustment' && context.isReportAdjustment) return 'ignored'
  if (deltaAmount > 0) return 'inflow'
  switch (kind) {
    case 'transfer':
    case 'adjustment':
      return 'non_spend_outflow'
    case 'expense':
    case 'goal_use':
    case 'asset_purchase':
    case 'liability_payment':
      return 'spending'
    default:
      return 'ignored'
  }
}

/** Spending/refund detail kinds that cannot share a pocket account with a pocket report. */
const POCKET_BLOCKED_EVENT_KINDS: readonly PocketEventKind[] = [
  'expense',
  'goal_use',
  'asset_purchase',
  'liability_payment',
]

/**
 * A pocket account linked to an active `summary_pocket` item must not receive
 * detail spending in the same period (PRD §10.5, AC-14).
 */
export function assertPocketAccountAllowsEvent(params: {
  pocketAccountIds: readonly string[]
  accountId: string | null | undefined
  eventKind: PocketEventKind
}): void {
  if (!params.accountId) return
  if (!params.pocketAccountIds.includes(params.accountId)) return
  if (POCKET_BLOCKED_EVENT_KINDS.includes(params.eventKind)) {
    throw modeLockedError('Pocket account linked to a summary item cannot receive detail spending in this period', {
      accountId: params.accountId,
      eventKind: params.eventKind,
    })
  }
}

// ---------------------------------------------------------------------------
// Snapshot review on backdated mutations (AC-27)
// ---------------------------------------------------------------------------

/**
 * A mutation dated earlier than the active snapshot's condition date changes
 * the basis of that snapshot. The snapshot is flagged `needs_review`; its
 * stored realization is not silently rewritten.
 */
export function shouldMarkSnapshotNeedsReview(params: {
  status: 'active' | 'superseded' | 'needs_review'
  conditionDate: string
  mutationOccurredOn: string
}): boolean {
  if (params.status !== 'active') return false
  return compareDateStrings(params.mutationOccurredOn, params.conditionDate) === -1
}
