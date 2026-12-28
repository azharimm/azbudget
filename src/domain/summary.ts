/**
 * Realization rules per item and period (PRD §10.2, §10.3, §10.6, FR-04, FR-08).
 *
 * - Detail: realization = valid expenses - valid refunds (posted, item, month).
 *   Transfers, scheduled events, and void events never count.
 * - Summary total: the active report's cumulative total IS the realization;
 *   reports are versions, never summed with each other.
 * - Summary pocket: realization comes from the inferred pocket calculation
 *   stored on the report (`computedRealization`).
 * - An item with no report is `not_reported` (null), never zero.
 */
import { compareDateStrings, monthOfDate, reportFreshness } from './period'
import { computeBudget, type BudgetItemKind, type BudgetRevisionLike, type FundingRecordLike, computeFundingStatus } from './budget'
import { modeLockedError, validationError } from './errors'
import { assertNonNegativeAmount, assertPositiveAmount, sumAmounts } from './money'
import { isItemKind } from './types'

export type ItemMode = 'detail' | 'summary_total' | 'summary_pocket'
export type ReportMethod = 'total' | 'pocket'
export type ReportStatus = 'active' | 'superseded' | 'needs_review'
export type SummaryEventKind =
  | 'income'
  | 'expense'
  | 'transfer'
  | 'refund'
  | 'adjustment'
  | 'asset_purchase'
  | 'liability_borrow'
  | 'liability_payment'
  | 'goal_use'
export type SummaryEventStatus = 'posted' | 'scheduled' | 'void'

/** Event kinds that count as spending against a detail budget item. */
export const DETAIL_SPENDING_KINDS: readonly SummaryEventKind[] = ['expense', 'goal_use']

export function isDetailSpendingKind(kind: SummaryEventKind): boolean {
  return DETAIL_SPENDING_KINDS.includes(kind)
}

export interface SummaryReportLike {
  id: string
  method: ReportMethod
  status: ReportStatus
  revision: number
  computedRealization: number
  reportedTotal: number | null
  reportedRemaining: number | null
  conditionDate: string
  /** Server time the report was input; drives the 7-day "Perlu diperbarui" rule. */
  createdAt: string
}

export interface DetailEventLike {
  id: string
  kind: SummaryEventKind
  status: SummaryEventStatus
  occurredOn: string
  budgetItemId: string | null
  /** Positive magnitude of the event. Ignored for kinds that are never realization. */
  amount: number
  refundOfEventId?: string | null
}

// ---------------------------------------------------------------------------
// Active report resolution (snapshots are versions, never additive)
// ---------------------------------------------------------------------------

export function currentReportOf(reports: readonly SummaryReportLike[]): SummaryReportLike | null {
  const current = reports.filter((report) => report.status === 'active' || report.status === 'needs_review')
  if (current.length > 1) {
    throw validationError('More than one current summary report exists for an item', {
      reportIds: current.map((report) => report.id),
    })
  }
  return current[0] ?? null
}

/** Net change between two cumulative totals; used for display/history only. */
export function cumulativeReportDelta(previousTotal: number | null, nextTotal: number): number {
  assertNonNegativeAmount(nextTotal, 'nextTotal')
  if (previousTotal === null) return nextTotal
  assertNonNegativeAmount(previousTotal, 'previousTotal')
  return nextTotal - previousTotal
}

export interface SummaryRealizationState {
  status: 'not_reported' | 'reported' | 'needs_review'
  realization: number | null
  method: ReportMethod | null
  report: SummaryReportLike | null
}

/**
 * AC-05: 600k then 850k cumulative reports yield 850k, never 1.45m.
 * AC-13: no current report yields `not_reported` with realization null.
 */
export function resolveSummaryRealization(reports: readonly SummaryReportLike[]): SummaryRealizationState {
  const report = currentReportOf(reports)
  if (!report) {
    return { status: 'not_reported', realization: null, method: null, report: null }
  }
  let realization: number | null
  if (report.method === 'total') {
    realization = report.reportedTotal
    if (realization === null) {
      throw validationError('Cumulative report is missing reportedTotal', { reportId: report.id })
    }
    assertNonNegativeAmount(realization, 'reportedTotal')
  } else {
    realization = report.computedRealization
    assertNonNegativeAmount(realization, 'computedRealization')
  }
  return {
    status: report.status === 'needs_review' ? 'needs_review' : 'reported',
    realization,
    method: report.method,
    report,
  }
}

/** A new snapshot cannot be inserted before the active snapshot's condition date. */
export function assertSnapshotNotOlderThanActive(params: {
  activeConditionDate: string | null
  nextConditionDate: string
}): void {
  if (params.activeConditionDate === null) return
  if (compareDateStrings(params.nextConditionDate, params.activeConditionDate) === -1) {
    throw validationError('Snapshot condition date cannot be older than the active report', {
      activeConditionDate: params.activeConditionDate,
      nextConditionDate: params.nextConditionDate,
    })
  }
}

// ---------------------------------------------------------------------------
// Detail realization (expenses minus valid refunds)
// ---------------------------------------------------------------------------

export interface DetailRealizationResult {
  grossExpense: number
  validRefunds: number
  realization: number
  expenseEventIds: string[]
  refundEventIds: string[]
  invalidRefundEventIds: string[]
}

export function computeDetailRealization(params: {
  budgetItemId: string
  periodMonth: string
  events: readonly DetailEventLike[]
}): DetailRealizationResult {
  const { budgetItemId, periodMonth } = params
  const expenseEvents = params.events.filter(
    (event) =>
      event.kind !== undefined &&
      isDetailSpendingKind(event.kind) &&
      event.status === 'posted' &&
      event.budgetItemId === budgetItemId &&
      monthOfDate(event.occurredOn) === periodMonth,
  )
  for (const event of expenseEvents) assertPositiveAmount(event.amount, `event.${event.id}.amount`)

  const postedExpenseById = new Map(
    params.events
      .filter((event) => isDetailSpendingKind(event.kind) && event.status === 'posted')
      .map((event) => [event.id, event]),
  )

  const originalExpenseIds = new Set<string>()
  const validRefunds: DetailEventLike[] = []
  const invalidRefundEventIds: string[] = []
  const refundEvents = params.events.filter(
    (event) =>
      event.kind === 'refund' &&
      event.status === 'posted' &&
      event.budgetItemId === budgetItemId &&
      monthOfDate(event.occurredOn) === periodMonth,
  )
  for (const refund of refundEvents) {
    assertPositiveAmount(refund.amount, `event.${refund.id}.amount`)
    const sourceId = refund.refundOfEventId ?? null
    if (sourceId === null) {
      // PRD §10.2: original transaction is referenced when available.
      validRefunds.push(refund)
      continue
    }
    const source = postedExpenseById.get(sourceId)
    const valid =
      source !== undefined &&
      source.id !== refund.id &&
      source.budgetItemId === budgetItemId &&
      isDetailSpendingKind(source.kind) &&
      source.status === 'posted'
    if (valid) {
      validRefunds.push(refund)
      originalExpenseIds.add(sourceId)
    } else {
      invalidRefundEventIds.push(refund.id)
    }
  }

  const grossExpense = sumAmounts(
    expenseEvents.map((event) => event.amount),
    'grossExpense',
  )
  const validRefundTotal = sumAmounts(
    validRefunds.map((refund) => refund.amount),
    'validRefunds',
  )
  return {
    grossExpense,
    validRefunds: validRefundTotal,
    realization: grossExpense - validRefundTotal,
    expenseEventIds: expenseEvents.map((event) => event.id),
    refundEventIds: validRefunds.map((refund) => refund.id),
    invalidRefundEventIds,
  }
}

export function realizeDetail(params: {
  budgetItemId: string
  periodMonth: string
  events: readonly DetailEventLike[]
}): number {
  return computeDetailRealization(params).realization
}

// ---------------------------------------------------------------------------
// Single realization source and mode locking (PRD §10.6, AC-14)
// ---------------------------------------------------------------------------

export function assertModeChangeAllowed(params: {
  currentMode: ItemMode
  nextMode: ItemMode
  hasRealizationRecords: boolean
}): void {
  if (params.nextMode !== params.currentMode && params.hasRealizationRecords) {
    throw modeLockedError('Item mode cannot change after realization records exist', {
      currentMode: params.currentMode,
      nextMode: params.nextMode,
    })
  }
}

/**
 * A detail spending/refund event is only allowed on an item whose active mode
 * is `detail`. Summary items reject detail records for the same period (AC-14).
 */
export function assertItemAllowsDetailEvent(params: {
  itemKind: BudgetItemKind
  mode: ItemMode | null
  eventKind: SummaryEventKind
}): void {
  if (params.eventKind !== 'expense' && params.eventKind !== 'refund' && params.eventKind !== 'goal_use') {
    return
  }
  if (params.itemKind === 'goal_deposit') {
    throw modeLockedError('Goal deposit items do not accept spending events', {
      itemKind: params.itemKind,
      eventKind: params.eventKind,
    })
  }
  if (params.mode !== 'detail') {
    throw modeLockedError('Detail realization is blocked because the item uses a summary mode', {
      mode: params.mode,
      eventKind: params.eventKind,
    })
  }
}

/** Report method must match the item's locked summary mode. */
export function assertReportMethodMatchesMode(params: {
  itemKind: BudgetItemKind
  mode: ItemMode | null
  method: ReportMethod
}): void {
  if (params.itemKind === 'goal_deposit' || params.mode === null || params.mode === 'detail') {
    throw modeLockedError('Summary reports are not accepted for this item mode', {
      mode: params.mode,
      method: params.method,
      itemKind: params.itemKind,
    })
  }
  const expected: ReportMethod = params.mode === 'summary_total' ? 'total' : 'pocket'
  if (params.method !== expected) {
    throw modeLockedError('Report method does not match the item method', {
      mode: params.mode,
      method: params.method,
      expected,
    })
  }
}

/**
 * AC-14: an item cannot have both a current summary report and detail
 * spending records in the same period. Throws MODE_LOCKED when both exist.
 */
export function assertSingleRealizationSource(params: {
  itemId: string
  mode: ItemMode | null
  events: readonly DetailEventLike[]
  reports: readonly SummaryReportLike[]
  periodMonth?: string
}): void {
  if (params.mode === null) return
  const countedDetail = params.events.filter(
    (event) =>
      event.budgetItemId === params.itemId &&
      event.status === 'posted' &&
      (event.kind === 'expense' || event.kind === 'refund' || event.kind === 'goal_use') &&
      (params.periodMonth === undefined || monthOfDate(event.occurredOn) === params.periodMonth),
  )
  const currentReport = currentReportOf(params.reports)
  if (params.mode === 'detail' && currentReport !== null) {
    throw modeLockedError('Detail item already has a summary report for this period', {
      itemId: params.itemId,
      reportId: currentReport.id,
    })
  }
  if (params.mode !== 'detail' && countedDetail.length > 0) {
    throw modeLockedError('Summary item already has detail records for this period', {
      itemId: params.itemId,
      eventIds: countedDetail.map((event) => event.id),
    })
  }
}

/** True when an item already has any record that locks its mode. */
export function itemHasRealizationRecords(params: {
  itemId: string
  events: readonly DetailEventLike[]
  reports: readonly SummaryReportLike[]
}): boolean {
  const hasReport = params.reports.some(
    (report) => report.status === 'active' || report.status === 'needs_review',
  )
  if (hasReport) return true
  return params.events.some(
    (event) =>
      event.budgetItemId === params.itemId &&
      event.status === 'posted' &&
      (event.kind === 'expense' || event.kind === 'refund' || event.kind === 'goal_use'),
  )
}

// ---------------------------------------------------------------------------
// Period summary (honest completeness, no fabricated zeros)
// ---------------------------------------------------------------------------

export interface SummaryItemInput {
  id: string
  name: string
  kind: BudgetItemKind
  mode: ItemMode | null
  plannedAmount: number
  revisions?: readonly BudgetRevisionLike[]
  /** Funding records for this item; omitted = funding not evaluated (null). */
  fundingRecords?: readonly FundingRecordLike[]
  events: readonly DetailEventLike[]
  reports: readonly SummaryReportLike[]
}

export type RealizationSource = 'detail' | 'summary_total' | 'summary_pocket' | 'not_reported' | 'goal_deposit'

export interface SummaryItemResult {
  itemId: string
  name: string
  kind: BudgetItemKind
  mode: ItemMode | null
  plannedAmount: number
  revisionCount: number
  revisionsTotal: number
  currentBudget: number
  /** null for goal deposits and unreported summary items; never coerced to 0. */
  realization: number | null
  realizationSource: RealizationSource
  reportId: string | null
  reportStatus: ReportStatus | null
  reportConditionDate: string | null
  /** More than 7 days since the active report was input. */
  stale: boolean
  needsReview: boolean
  /** Summary item without a current report ("Belum dilaporkan"). */
  unreported: boolean
  varianceToPlan: number | null
  varianceToCurrent: number | null
  overPlan: boolean
  overCurrent: boolean
  fundedAmount: number | null
  fundingGap: number | null
  unfunded: boolean
  detail?: DetailRealizationResult
}

export interface PeriodSummaryTotals {
  plannedTotal: number
  currentBudgetTotal: number
  consumptionPlanned: number
  goalDepositPlanned: number
  /** Sum of known consumption realizations; only complete when `complete` is true. */
  reportedConsumptionRealization: number
  plannedIncome: number | null
  unallocatedIncome: number | null
  exceedsPlannedIncome: boolean
  unreportedItemIds: string[]
  staleItemIds: string[]
  needsReviewItemIds: string[]
  unreportedCount: number
  staleCount: number
  needsReviewCount: number
  /** False when any consumption item is unreported, stale, or needs review. */
  complete: boolean
  includesReportedUsage: boolean
  /** "Termasuk pemakaian yang dilaporkan" when detail and summary are combined. */
  combinedLabel: string | null
}

export interface PeriodSummaryResult {
  month: string
  items: SummaryItemResult[]
  totals: PeriodSummaryTotals
}

export const COMBINED_SUMMARY_LABEL = 'Termasuk pemakaian yang dilaporkan'

export function buildPeriodSummary(params: {
  month: string
  items: readonly SummaryItemInput[]
  nowIso: string
  plannedIncome?: number | null
}): PeriodSummaryResult {
  const items: SummaryItemResult[] = []
  const unreportedItemIds: string[] = []
  const staleItemIds: string[] = []
  const needsReviewItemIds: string[] = []
  let includesReportedUsage = false
  let consumptionPlanned = 0
  let goalDepositPlanned = 0
  let plannedTotal = 0
  let currentBudgetTotal = 0
  const knownConsumptionRealizations: number[] = []

  for (const item of params.items) {
    if (!isItemKind(item.kind)) {
      throw validationError('Unknown budget item kind', { itemId: item.id, kind: item.kind })
    }
    const isGoalDeposit = item.kind === 'goal_deposit'
    if (!isGoalDeposit) {
      assertSingleRealizationSource({
        itemId: item.id,
        mode: item.mode,
        events: item.events,
        reports: item.reports,
        periodMonth: params.month,
      })
    }

    let realization: number | null = null
    let source: RealizationSource = 'goal_deposit'
    let reportId: string | null = null
    let reportStatus: ReportStatus | null = null
    let reportConditionDate: string | null = null
    let stale = false
    let needsReview = false
    let unreported = false
    let detail: DetailRealizationResult | undefined

    if (!isGoalDeposit) {
      if (item.mode === 'detail') {
        detail = computeDetailRealization({
          budgetItemId: item.id,
          periodMonth: params.month,
          events: item.events,
        })
        realization = detail.realization
        source = 'detail'
      } else {
        // Summary item: method and mode must be consistent before resolving.
        const current = currentReportOf(item.reports)
        if (current) {
          assertReportMethodMatchesMode({
            itemKind: item.kind,
            mode: item.mode,
            method: current.method,
          })
        }
        const resolved = resolveSummaryRealization(item.reports)
        if (resolved.report === null || resolved.realization === null) {
          unreported = true
          source = 'not_reported'
          realization = null
          unreportedItemIds.push(item.id)
        } else {
          realization = resolved.realization
          source = resolved.method === 'total' ? 'summary_total' : 'summary_pocket'
          reportId = resolved.report.id
          reportStatus = resolved.report.status
          reportConditionDate = resolved.report.conditionDate
          stale = reportFreshness(resolved.report.createdAt, params.nowIso).stale
          needsReview = resolved.status === 'needs_review'
          includesReportedUsage = true
          if (stale) staleItemIds.push(item.id)
          if (needsReview) needsReviewItemIds.push(item.id)
        }
      }
    }

    const budget = computeBudget({
      plannedAmount: item.plannedAmount,
      revisions: item.revisions ?? [],
      realizedAmount: realization,
    })
    const funding =
      item.fundingRecords === undefined
        ? null
        : computeFundingStatus({
            currentBudget: budget.currentBudget,
            records: item.fundingRecords,
          })

    if (isGoalDeposit) {
      goalDepositPlanned = sumAmounts([goalDepositPlanned, budget.currentBudget], 'goalDepositPlanned')
    } else {
      consumptionPlanned = sumAmounts([consumptionPlanned, budget.currentBudget], 'consumptionPlanned')
      if (realization !== null) knownConsumptionRealizations.push(realization)
    }
    plannedTotal = sumAmounts([plannedTotal, budget.plannedAmount], 'plannedTotal')
    currentBudgetTotal = sumAmounts([currentBudgetTotal, budget.currentBudget], 'currentBudgetTotal')

    items.push({
      itemId: item.id,
      name: item.name,
      kind: item.kind,
      mode: item.mode,
      plannedAmount: budget.plannedAmount,
      revisionCount: budget.revisionCount,
      revisionsTotal: budget.revisionsTotal,
      currentBudget: budget.currentBudget,
      realization,
      realizationSource: source,
      reportId,
      reportStatus,
      reportConditionDate,
      stale,
      needsReview,
      unreported,
      varianceToPlan: budget.varianceToPlan,
      varianceToCurrent: budget.varianceToCurrent,
      overPlan: budget.overPlan,
      overCurrent: budget.overCurrent,
      fundedAmount: funding?.fundedAmount ?? null,
      fundingGap: funding?.gap ?? null,
      unfunded: funding?.unfunded ?? false,
      ...(detail ? { detail } : {}),
    })
  }

  const plannedIncome = params.plannedIncome ?? null
  const unallocatedIncome = plannedIncome === null ? null : plannedIncome - currentBudgetTotal
  const staleCount = staleItemIds.length
  const needsReviewCount = needsReviewItemIds.length
  const unreportedCount = unreportedItemIds.length
  const complete = unreportedCount === 0 && staleCount === 0 && needsReviewCount === 0

  return {
    month: params.month,
    items,
    totals: {
      plannedTotal,
      currentBudgetTotal,
      consumptionPlanned,
      goalDepositPlanned,
      reportedConsumptionRealization: sumAmounts(knownConsumptionRealizations, 'reportedConsumptionRealization'),
      plannedIncome,
      unallocatedIncome,
      exceedsPlannedIncome: unallocatedIncome !== null && unallocatedIncome < 0,
      unreportedItemIds,
      staleItemIds,
      needsReviewItemIds,
      unreportedCount,
      staleCount,
      needsReviewCount,
      complete,
      includesReportedUsage,
      combinedLabel: includesReportedUsage ? COMBINED_SUMMARY_LABEL : null,
    },
  }
}
