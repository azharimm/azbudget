/**
 * Server-side preview for summary reports (AC-06, AC-07, AC-08, AC-13).
 *
 * The preview runs the exact same inference and validation as
 * `saveSummaryReport`, but returns a negative pocket realization for honest
 * display instead of throwing. Nothing is persisted here.
 */
import { computeBudget } from '../../domain/budget'
import {
  assertItemAllowsDetailEvent,
  assertReportMethodMatchesMode,
  assertSnapshotNotOlderThanActive,
  currentReportOf,
  type SummaryEventKind,
  type SummaryReportLike,
} from '../../domain/summary'
import { isEventKind, isEventStatus, isItemKind, isItemMode } from '../../domain/types'
import { isFutureDate } from '../../domain/period'
import { planPocketReportApplication } from '../../domain/pocket'
import { validationError } from '../../domain/errors'
import { summaryPreviewInputSchema, type SummaryPreviewResult } from '../../shared/phase3'
import { formatRupiah } from '../../shared/format'
import { createDb, type Db } from '../db/client'
import {
  getAccount,
  getBudgetItem,
  getCurrentSummaryReport,
  listBudgetRevisions,
  listFinancialEvents,
} from '../db/queries'
import { parseInput } from './helpers'
import { computePocketInferenceForAccount } from './pocket-inference'

function reportLikes(
  reports: ReadonlyArray<{
    id: string
    method: string
    status: string
    revision: number
    computedRealization: number
    reportedTotal: number | null
    reportedRemaining: number | null
    conditionDate: string
    createdAt: string
  }>,
): SummaryReportLike[] {
  return reports.map((report) => ({
    id: report.id,
    method: report.method === 'pocket' ? 'pocket' : 'total',
    status:
      report.status === 'active' || report.status === 'needs_review' ? report.status : 'superseded',
    revision: report.revision,
    computedRealization: report.computedRealization,
    reportedTotal: report.reportedTotal,
    reportedRemaining: report.reportedRemaining,
    conditionDate: report.conditionDate,
    createdAt: report.createdAt,
  }))
}

export async function previewSummaryReport(
  db: D1Database,
  rawInput: unknown,
  options: { householdId: string; today: string },
): Promise<SummaryPreviewResult> {
  const parsed = parseInput(summaryPreviewInputSchema, rawInput, 'summary preview')
  const input = { ...parsed, householdId: options.householdId, today: options.today }
  const drizzleDb: Db = createDb(db)

  const item = await getBudgetItem(drizzleDb, input.householdId, input.itemId)
  if (!item) {
    throw validationError('Budget item was not found in this household', { itemId: input.itemId })
  }
  const itemKind = isItemKind(item.kind) ? item.kind : null
  const itemMode = item.mode === null ? null : isItemMode(item.mode) ? item.mode : null
  if (itemKind === null || itemKind === 'goal_deposit') {
    throw validationError('Pos setoran tujuan tidak memakai laporan ringkas', { itemId: item.id })
  }
  assertReportMethodMatchesMode({ itemKind, mode: itemMode, method: input.method })

  const current = await getCurrentSummaryReport(drizzleDb, input.householdId, item.id)
  if (isFutureDate(input.conditionDate, input.today)) {
    throw validationError('Report condition date cannot be in the future', {
      conditionDate: input.conditionDate,
      today: input.today,
    })
  }
  assertSnapshotNotOlderThanActive({
    activeConditionDate: current?.conditionDate ?? null,
    nextConditionDate: input.conditionDate,
  })

  const revisions = await listBudgetRevisions(drizzleDb, input.householdId, item.id)
  const budget = computeBudget({
    plannedAmount: item.plannedAmount,
    revisions: revisions.map((revision) => ({
      beforeAmount: revision.beforeAmount,
      afterAmount: revision.afterAmount,
    })),
  })
  const previousRealization = current ? current.computedRealization : null
  const previousReportedTotal = current ? current.reportedTotal : null
  const previousReportedRemaining = current ? current.reportedRemaining : null

  let reportedTotal: number | null = null
  let reportedRemaining: number | null = null
  let computedRealization: number | null
  let deltaFromPrevious: number | null
  let adjustmentDelta: number | null
  let accountId: string | null = null
  let accountBalanceAfter: number | null = null
  let openingBalance: number | null = null
  let totalInflows: number | null = null
  let totalNonSpendOutflows: number | null = null
  let inflows: number[] = []
  let nonSpendOutflows: number[] = []
  let isNegative = false
  let negativeMessage: string | null = null

  if (input.method === 'total') {
    reportedTotal = input.reportedTotal
    computedRealization = input.reportedTotal
    deltaFromPrevious = previousRealization === null ? null : computedRealization - previousRealization
    adjustmentDelta = 0

    // Match saveSummaryReport: detail records on the same item/period block
    // a summary total report (AC-14).
    const periodEvents = await listFinancialEvents(drizzleDb, input.householdId, {
      periodId: item.periodId,
      budgetItemId: item.id,
    })
    const detailEvent = periodEvents.find(
      (event) =>
        isEventStatus(event.status) &&
        event.status === 'posted' &&
        (event.kind === 'expense' || event.kind === 'refund' || event.kind === 'goal_use'),
    )
    if (detailEvent) {
      const detailKind: SummaryEventKind = isEventKind(detailEvent.kind) ? detailEvent.kind : 'expense'
      assertItemAllowsDetailEvent({ itemKind, mode: itemMode, eventKind: detailKind })
    }
  } else {
    reportedRemaining = input.reportedRemaining
    if (item.pocketAccountId === null) {
      throw validationError('Pocket report requires an item linked to a pocket account', { itemId: item.id })
    }
    const pocketAccount = await getAccount(drizzleDb, input.householdId, item.pocketAccountId)
    if (!pocketAccount) {
      throw validationError('Pocket account for the item was not found in this household', {
        itemId: item.id,
        accountId: item.pocketAccountId,
      })
    }
    if (pocketAccount.status !== 'active') {
      throw validationError('Pocket account is archived', { accountId: pocketAccount.id })
    }
    accountId = pocketAccount.id
    const inference = await computePocketInferenceForAccount(drizzleDb, {
      householdId: input.householdId,
      account: pocketAccount,
      conditionDate: input.conditionDate,
      reportedRemaining: input.reportedRemaining,
    })
    computedRealization = inference.realization
    openingBalance = inference.openingBalance
    totalInflows = inference.totalInflows
    totalNonSpendOutflows = inference.totalNonSpendOutflows
    inflows = inference.inflows
    nonSpendOutflows = inference.nonSpendOutflows
    isNegative = inference.isNegative
    deltaFromPrevious = previousRealization === null ? null : inference.realization - previousRealization
    if (inference.isNegative) {
      negativeMessage = `Realisasi negatif ${formatRupiah(inference.realization)}. Periksa saldo awal, dana masuk, dan dana keluar nonbelanja sebelum menyimpan.`
      adjustmentDelta = null
      accountBalanceAfter = null
    } else {
      const plan = planPocketReportApplication({
        previous: current
          ? {
              realization: current.computedRealization,
              appliedAccountDelta: current.appliedAccountDelta,
            }
          : null,
        nextRealization: inference.realization,
      })
      adjustmentDelta = plan.adjustmentDelta
      accountBalanceAfter = pocketAccount.cachedBalance + plan.adjustmentDelta
    }
  }

  const reportsForItem = current ? reportLikes([current]) : []
  const activeReport = currentReportOf(reportsForItem)

  return {
    itemId: item.id,
    method: input.method,
    plannedAmount: budget.plannedAmount,
    currentBudget: budget.currentBudget,
    previousRealization,
    previousConditionDate: activeReport?.conditionDate ?? null,
    previousReportedTotal,
    previousReportedRemaining,
    reportedTotal,
    reportedRemaining,
    computedRealization,
    deltaFromPrevious,
    varianceToPlan: computedRealization === null ? null : budget.plannedAmount - computedRealization,
    varianceToCurrent: computedRealization === null ? null : budget.currentBudget - computedRealization,
    overPlan: computedRealization !== null && budget.plannedAmount - computedRealization < 0,
    overCurrent: computedRealization !== null && budget.currentBudget - computedRealization < 0,
    isNegative,
    negativeMessage,
    adjustmentDelta,
    accountId,
    accountBalanceAfter,
    openingBalance,
    totalInflows,
    totalNonSpendOutflows,
    inflows,
    nonSpendOutflows,
    conditionDate: input.conditionDate,
    baseRevision: item.reportRevision,
    staleWarning: null,
  }
}
