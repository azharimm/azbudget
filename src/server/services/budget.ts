/**
 * Phase 3 monthly budget workspace and commands (FR-02, FR-03, FR-04, FR-09).
 *
 * Budget plans, revisions, funding records, detail events, and summary
 * snapshots stay separate: funding never changes the plan, revisions keep a
 * continuous before/after chain, and cumulative reports are versions rather
 * than additive values.
 */
import {
  COMBINED_SUMMARY_LABEL,
  assertModeChangeAllowed,
  assertSingleRealizationSource,
  computeDetailRealization,
  currentReportOf,
  itemHasRealizationRecords,
  resolveSummaryRealization,
  type DetailEventLike,
  type SummaryReportLike,
} from '../../domain/summary'
import {
  computeBudget,
  computeFundingStatus,
  computePlanTotals,
  type BudgetItemKind,
  type BudgetRevisionLike,
} from '../../domain/budget'
import { assertEventShape } from '../../domain/ledger'
import { assertPeriodOpen, monthOfDate, reportFreshness, resolveEventStatus } from '../../domain/period'
import { conflictError, modeLockedError, validationError } from '../../domain/errors'
import { AppError } from '../../shared/errors'
import { dateInTimeZone } from '../../shared/calendar'
import { formatRupiah } from '../../shared/format'
import { isEventKind, isPeriodStatus } from '../../domain/types'
import {
  acknowledgeReviewInputSchema,
  budgetItemCreateSchema,
  budgetItemDeleteSchema,
  budgetItemRevisionSchema,
  budgetItemUpdateSchema,
  budgetPeriodCreateSchema,
  closePeriodInputSchema,
  fundingCreateSchema,
  remainingTreatmentSchema,
  reopenPeriodInputSchema,
  saveReviewInputSchema,
  type BudgetAccountView,
  type BudgetGoalView,
  type BudgetItemMode as BudgetItemModeView,
  type BudgetItemMutationResult,
  type BudgetItemView,
  type BudgetPeriodMutationResult,
  type BudgetPeriodView,
  type BudgetRevisionView,
  type BudgetWarningView,
  type BudgetWorkspace,
  type BudgetWorkspaceTotals,
  type FundingCreateResult,
  type FundingRecordView,
  type MonthlyReviewView,
  type RemainingFundsTreatment,
  type SummaryReportView,
} from '../../shared/phase3'
import type { ReviewAcknowledgeResult } from '../../shared/phase5'
import { createDb, type Db } from '../db/client'
import {
  getAccount,
  getBudgetItem,
  getBudgetPeriod,
  getBudgetPeriodByMonth,
  getGoal,
  listBudgetItems,
  listBudgetRevisions,
  listSummaryReports,
  type AccountRow,
} from '../db/queries'
import { listActiveMembers } from './auth'
import {
  SYNC_GUARD_SQL,
  changesAt,
  expectEnum,
  newId,
  parseInput,
  replaySyncOperation,
  resolveNow,
  runBatch,
  serializeResult,
  syncGuardParams,
} from './helpers'
import { findAffectedPocketReports } from './pocket-review'

interface HouseholdRaw {
  id: string
  name: string
  timezone: string
  currency: string
}

interface PeriodRaw {
  id: string
  month: string
  status: string
  closed_at: string | null
  closed_by: string | null
  close_completeness: string | null
  reopen_count: number
  revision: number
}

interface AccountRaw {
  id: string
  name: string
  type: string
  provider_id: string | null
  provider_name: string | null
  is_dedicated_pocket: number
  owner_user_id: string | null
  opening_balance: number
  opening_date: string
  cached_balance: number
  last_checked_at: string | null
  status: string
}

interface GoalRaw {
  id: string
  name: string
  target_amount: number | null
  status: string
}

interface EventEntryJoinRow {
  event_id: string
  account_id: string | null
  delta_amount: number
  account_name: string | null
}

interface EventRaw {
  id: string
  kind: string
  status: string
  occurred_on: string
  description: string
  note: string | null
  budget_item_id: string | null
  refund_of_event_id: string | null
  created_by: string
  created_at: string
  updated_at: string
  revision: number
}

function mapPeriodStatus(value: string): BudgetPeriodView['status'] {
  return value === 'closed' ? 'closed' : value === 'draft' ? 'draft' : 'active'
}

function mapAccountType(value: string): BudgetAccountView['type'] {
  return value === 'investment' || value === 'cash' || value === 'ewallet' ? value : 'bank'
}

function mapItemMode(value: string | null): BudgetItemModeView | null {
  return value === 'detail' || value === 'summary_total' || value === 'summary_pocket' ? value : null
}

function itemKindGuard(value: string): value is BudgetItemKind {
  return value === 'expense' || value === 'allowance' || value === 'goal_deposit'
}

interface ParsedReviewState {
  checklist: Array<{ key: string; checked: boolean }>
  remainingTreatment: RemainingFundsTreatment
  flaggedAccountIds: string[]
}

function parseReviewState(raw: string): ParsedReviewState {
  const defaultState: ParsedReviewState = {
    checklist: [],
    remainingTreatment: 'keep_in_account',
    flaggedAccountIds: [],
  }
  try {
    const parsed = JSON.parse(raw) as unknown
    if (Array.isArray(parsed)) {
      return {
        ...defaultState,
        checklist: parsed
          .filter(
            (entry): entry is { key: string; checked: boolean } =>
              Boolean(entry) &&
              typeof entry === 'object' &&
              typeof (entry as { key?: unknown }).key === 'string' &&
              typeof (entry as { checked?: unknown }).checked === 'boolean',
          )
          .map((entry) => ({ key: entry.key, checked: entry.checked })),
      }
    }
    if (parsed && typeof parsed === 'object') {
      const record = parsed as Record<string, unknown>
      if (Array.isArray(record.items)) {
        const treatment = remainingTreatmentSchema.safeParse(record.remainingTreatment)
        const flagged = Array.isArray(record.flaggedAccountIds)
          ? record.flaggedAccountIds.filter((value): value is string => typeof value === 'string')
          : []
        return {
          checklist: record.items
            .filter(
              (entry): entry is { key: string; checked: boolean } =>
                Boolean(entry) &&
                typeof entry === 'object' &&
                typeof (entry as { key?: unknown }).key === 'string' &&
                typeof (entry as { checked?: unknown }).checked === 'boolean',
            )
            .map((entry) => ({ key: entry.key, checked: entry.checked })),
          remainingTreatment: treatment.success ? treatment.data : 'keep_in_account',
          flaggedAccountIds: flagged,
        }
      }
      return {
        ...defaultState,
        checklist: Object.entries(record)
          .filter(([, checked]) => typeof checked === 'boolean')
          .map(([key, checked]) => ({ key, checked: checked as boolean })),
      }
    }
  } catch {
    // Legacy/default JSON resolves to an empty checklist.
  }
  return defaultState
}

function serializeReviewState(state: ParsedReviewState): string {
  return JSON.stringify({
    items: state.checklist,
    remainingTreatment: state.remainingTreatment,
    flaggedAccountIds: state.flaggedAccountIds,
  })
}

function revisionInputs(
  revisions: ReadonlyArray<{ beforeAmount: number; afterAmount: number }>,
): BudgetRevisionLike[] {
  return revisions.map((revision) => ({
    beforeAmount: revision.beforeAmount,
    afterAmount: revision.afterAmount,
  }))
}

function sumSafe(values: number[]): number {
  return values.reduce((sum, value) => sum + value, 0)
}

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

// ---------------------------------------------------------------------------
// Read: budget workspace
// ---------------------------------------------------------------------------

export async function getBudgetWorkspace(
  db: D1Database,
  params: { householdId: string; month?: string | null; nowMs?: number },
): Promise<BudgetWorkspace> {
  const drizzleDb: Db = createDb(db)
  const nowMs = params.nowMs ?? Date.now()
  const nowIso = new Date(nowMs).toISOString()

  const household = await db
    .prepare('SELECT id, name, timezone, currency FROM households WHERE id = ? AND deleted_at IS NULL LIMIT 1')
    .bind(params.householdId)
    .first<HouseholdRaw>()
  if (!household) throw new AppError('NOT_FOUND', 'Household was not found.')

  const today = dateInTimeZone(nowMs, household.timezone)
  const currentMonth = today.slice(0, 7)
  const members = await listActiveMembers(db, params.householdId)
  const memberNameById = new Map(members.map((member) => [member.userId, member.name]))

  const periodResult = await db
    .prepare(
      `SELECT id, month, status, closed_at, closed_by, close_completeness, reopen_count, revision
       FROM budget_periods WHERE household_id = ? ORDER BY month ASC`,
    )
    .bind(params.householdId)
    .all<PeriodRaw>()
  const periodRows = periodResult.results
  const periodViews: Array<{ id: string; month: string; status: BudgetPeriodView['status'] }> =
    periodRows.map((row) => ({
      id: row.id,
      month: row.month,
      status: mapPeriodStatus(row.status),
    }))

  let selectedMonth: string
  if (params.month) {
    selectedMonth = params.month
  } else if (periodRows.some((row) => row.month === currentMonth)) {
    selectedMonth = currentMonth
  } else if (periodRows.length > 0) {
    selectedMonth = periodRows[periodRows.length - 1]!.month
  } else {
    selectedMonth = currentMonth
  }
  const periodRow = periodRows.find((row) => row.month === selectedMonth) ?? null

  const accountResult = await db
    .prepare(
      `SELECT id, name, type, provider_id, provider_name, is_dedicated_pocket, owner_user_id,
              opening_balance, opening_date, cached_balance, last_checked_at, status
       FROM accounts WHERE household_id = ? ORDER BY sort_order, created_at, id`,
    )
    .bind(params.householdId)
    .all<AccountRaw>()
  const accounts: BudgetAccountView[] = accountResult.results.map((row) => ({
    id: row.id,
    name: row.name,
    type: mapAccountType(row.type),
    providerId: row.provider_id ?? null,
    providerName: row.provider_name ?? null,
    isDedicatedPocket: Boolean(row.is_dedicated_pocket),
    ownerUserId: row.owner_user_id,
    openingBalance: row.opening_balance,
    openingDate: row.opening_date,
    cachedBalance: row.cached_balance,
    lastCheckedAt: row.last_checked_at,
    status: row.status === 'archived' ? 'archived' : 'active',
  }))
  const accountNameById = new Map(accounts.map((account) => [account.id, account.name]))

  const goalResult = await db
    .prepare(
      `SELECT id, name, target_amount, status FROM goals
       WHERE household_id = ? AND status <> 'archived'
       ORDER BY CASE status WHEN 'active' THEN 0 ELSE 1 END, created_at, id`,
    )
    .bind(params.householdId)
    .all<GoalRaw>()
  const allocationResult = await db
    .prepare(
      `SELECT goal_id, COALESCE(SUM(amount), 0) AS allocated FROM goal_allocations
       WHERE household_id = ? AND status = 'active' GROUP BY goal_id`,
    )
    .bind(params.householdId)
    .all<{ goal_id: string; allocated: number }>()
  const allocatedByGoal = new Map(
    allocationResult.results.map((row) => [row.goal_id, Number(row.allocated)]),
  )
  const goals: BudgetGoalView[] = goalResult.results.map((row) => ({
    id: row.id,
    name: row.name,
    targetAmount: row.target_amount,
    status: row.status === 'completed' ? 'completed' : row.status === 'archived' ? 'archived' : 'active',
    allocatedAmount: allocatedByGoal.get(row.id) ?? 0,
  }))
  const goalNameById = new Map(goals.map((goal) => [goal.id, goal.name]))

  let period: BudgetPeriodView | null = null
  if (periodRow) {
    period = {
      id: periodRow.id,
      month: periodRow.month,
      status: mapPeriodStatus(periodRow.status),
      closedAt: periodRow.closed_at,
      closedBy: periodRow.closed_by,
      closedByName: periodRow.closed_by ? memberNameById.get(periodRow.closed_by) ?? 'Anggota' : null,
      closeCompleteness:
        periodRow.close_completeness === 'complete' || periodRow.close_completeness === 'incomplete'
          ? periodRow.close_completeness
          : null,
      reopenCount: periodRow.reopen_count,
      revision: periodRow.revision,
    }
  }

  const emptyTotals: BudgetWorkspaceTotals = {
    plannedIncome: 0,
    recordedIncome: 0,
    consumptionInitial: 0,
    consumptionPlan: 0,
    goalDepositPlan: 0,
    totalPlan: 0,
    totalInitial: 0,
    unallocatedIncome: 0,
    exceedsPlannedIncome: false,
    fundedTotal: 0,
    fundingGap: 0,
    hasUnfunded: false,
    reportedConsumptionRealization: 0,
    includesReportedUsage: false,
    combinedLabel: null,
    complete: true,
    unreportedCount: 0,
    staleCount: 0,
    needsReviewCount: 0,
    unreportedItemIds: [],
    staleItemIds: [],
    needsReviewItemIds: [],
  }

  const emptyReview: MonthlyReviewView = {
    id: null,
    checklist: [],
    remainingTreatment: 'keep_in_account',
    flaggedAccountIds: [],
    note: null,
    revision: 0,
    completeness: null,
    updatedAt: null,
    updatedBy: null,
    acknowledgements: [],
  }
  const accountsUncheckedCount = accounts.filter(
    (account) => account.status === 'active' && account.lastCheckedAt === null,
  ).length

  if (!periodRow) {
    return {
      household: {
        id: household.id,
        name: household.name,
        timezone: household.timezone,
        currency: household.currency,
      },
      today,
      month: selectedMonth,
      periods: periodViews,
      period: null,
      members,
      accounts,
      goals,
      items: [],
      totals: emptyTotals,
      warnings: [],
      review: emptyReview,
      accountsUncheckedCount,
    }
  }

  const [
    itemRows,
    eventRows,
    entryResult,
    revisionResult,
    fundingResult,
    reportResult,
    goalDepositResult,
  ] = await Promise.all([
    listBudgetItems(drizzleDb, params.householdId, periodRow.id),
    db
      .prepare(
        `SELECT id, kind, status, occurred_on, description, note, budget_item_id, refund_of_event_id,
                created_by, created_at, updated_at, revision
         FROM financial_events
         WHERE household_id = ? AND period_id = ?
         ORDER BY occurred_on, created_at, id`,
      )
      .bind(params.householdId, periodRow.id)
      .all<EventRaw>(),
    db
      .prepare(
        `SELECT ee.event_id, ee.account_id, ee.delta_amount, a.name AS account_name
         FROM event_entries ee
         JOIN financial_events fe ON fe.id = ee.event_id AND fe.household_id = ee.household_id
         LEFT JOIN accounts a ON a.id = ee.account_id AND a.household_id = ee.household_id
         WHERE ee.household_id = ? AND fe.period_id = ?
         ORDER BY ee.event_id, ee.rowid`,
      )
      .bind(params.householdId, periodRow.id)
      .all<EventEntryJoinRow>(),
    db
      .prepare(
        `SELECT br.id, br.item_id, br.before_amount, br.after_amount, br.reason, br.created_by, br.created_at
         FROM budget_revisions br
         JOIN budget_items bi ON bi.id = br.item_id AND bi.household_id = br.household_id
         WHERE br.household_id = ? AND bi.period_id = ?
         ORDER BY br.created_at, br.id`,
      )
      .bind(params.householdId, periodRow.id)
      .all<{
        id: string
        item_id: string
        before_amount: number
        after_amount: number
        reason: string | null
        created_by: string
        created_at: string
      }>(),
    db
      .prepare(
        `SELECT id, item_id, amount, source_type, source_account_id, source_event_id,
                occurred_on, note, created_by, created_at
         FROM funding_records
         WHERE household_id = ? AND period_id = ?
         ORDER BY occurred_on, created_at, id`,
      )
      .bind(params.householdId, periodRow.id)
      .all<{
        id: string
        item_id: string
        amount: number
        source_type: string
        source_account_id: string | null
        source_event_id: string | null
        occurred_on: string
        note: string | null
        created_by: string
        created_at: string
      }>(),
    db
      .prepare(
        `SELECT id, item_id, method, reported_total, reported_remaining, computed_realization,
                applied_account_delta, condition_date, note, status, revision, created_by, created_at, superseded_at
         FROM summary_reports
         WHERE household_id = ? AND period_id = ?
         ORDER BY revision, id`,
      )
      .bind(params.householdId, periodRow.id)
      .all<{
        id: string
        item_id: string
        method: string
        reported_total: number | null
        reported_remaining: number | null
        computed_realization: number
        applied_account_delta: number
        condition_date: string
        note: string | null
        status: string
        revision: number
        created_by: string
        created_at: string
        superseded_at: string | null
      }>(),
    db
      .prepare(
        `SELECT goal_id, COALESCE(SUM(amount), 0) AS deposited
         FROM goal_allocations
         WHERE household_id = ? AND status = 'active' AND substr(created_at, 1, 7) = ?
         GROUP BY goal_id`,
      )
      .bind(params.householdId, periodRow.month)
      .all<{ goal_id: string; deposited: number }>(),
  ])
  const events = eventRows.results
  const revisionsByItem = new Map<
    string,
    Array<{
      id: string
      beforeAmount: number
      afterAmount: number
      reason: string | null
      createdBy: string
      createdAt: string
    }>
  >()
  for (const row of revisionResult.results) {
    const list = revisionsByItem.get(row.item_id) ?? []
    list.push({
      id: row.id,
      beforeAmount: row.before_amount,
      afterAmount: row.after_amount,
      reason: row.reason,
      createdBy: row.created_by,
      createdAt: row.created_at,
    })
    revisionsByItem.set(row.item_id, list)
  }

  const fundingsByItem = new Map<
    string,
    Array<{
      id: string
      amount: number
      sourceType: string
      sourceAccountId: string | null
      sourceEventId: string | null
      occurredOn: string
      note: string | null
      createdBy: string
      createdAt: string
    }>
  >()
  for (const row of fundingResult.results) {
    const list = fundingsByItem.get(row.item_id) ?? []
    list.push({
      id: row.id,
      amount: row.amount,
      sourceType: row.source_type,
      sourceAccountId: row.source_account_id,
      sourceEventId: row.source_event_id,
      occurredOn: row.occurred_on,
      note: row.note,
      createdBy: row.created_by,
      createdAt: row.created_at,
    })
    fundingsByItem.set(row.item_id, list)
  }

  const reportsByItem = new Map<
    string,
    Array<{
      id: string
      method: string
      reportedTotal: number | null
      reportedRemaining: number | null
      computedRealization: number
      appliedAccountDelta: number
      conditionDate: string
      note: string | null
      status: string
      revision: number
      createdBy: string
      createdAt: string
      supersededAt: string | null
    }>
  >()
  for (const row of reportResult.results) {
    const list = reportsByItem.get(row.item_id) ?? []
    list.push({
      id: row.id,
      method: row.method,
      reportedTotal: row.reported_total,
      reportedRemaining: row.reported_remaining,
      computedRealization: row.computed_realization,
      appliedAccountDelta: row.applied_account_delta,
      conditionDate: row.condition_date,
      note: row.note,
      status: row.status,
      revision: row.revision,
      createdBy: row.created_by,
      createdAt: row.created_at,
      supersededAt: row.superseded_at,
    })
    reportsByItem.set(row.item_id, list)
  }
  const entriesByEvent = new Map<string, EventEntryJoinRow[]>()
  for (const entry of entryResult.results) {
    const list = entriesByEvent.get(entry.event_id) ?? []
    list.push(entry)
    entriesByEvent.set(entry.event_id, list)
  }

  const eventsByItem = new Map<string, EventRaw[]>()
  for (const event of events) {
    if (!event.budget_item_id) continue
    const list = eventsByItem.get(event.budget_item_id) ?? []
    list.push(event)
    eventsByItem.set(event.budget_item_id, list)
  }

  const recordedIncome = sumSafe(
    events
      .filter((event) => event.kind === 'income' && event.status === 'posted')
      .map((event) => (entriesByEvent.get(event.id) ?? []).reduce((sum, entry) => sum + entry.delta_amount, 0)),
  )

  interface DomainItem {
    id: string
    kind: BudgetItemKind
    mode: BudgetItemModeView | null
    plannedAmount: number
    revisions: BudgetRevisionLike[]
    fundingRecords: Array<{
      amount: number
      sourceType: 'account_transfer' | 'new_income' | 'external_unreconciled'
    }>
    events: DetailEventLike[]
    reports: SummaryReportLike[]
  }

  interface ItemExtras {
    revisions: BudgetRevisionView[]
    fundingRecords: FundingRecordView[]
    reports: SummaryReportView[]
    detailSources: BudgetItemView['detailSources']
    latestEventOn: string | null
  }

  const domainInputs: DomainItem[] = []
  const extraByItem = new Map<string, ItemExtras>()

  for (const item of itemRows) {
    const kind = expectEnum(itemKindGuard, item.kind, 'budget_items.kind')
    const mode = mapItemMode(item.mode)
    const revisions = revisionsByItem.get(item.id) ?? []
    const fundingRows = fundingsByItem.get(item.id) ?? []
    const reportRows = reportsByItem.get(item.id) ?? []
    const itemEvents = eventsByItem.get(item.id) ?? []

    const revisionViews: BudgetRevisionView[] = revisions.map((revision) => ({
      id: revision.id,
      beforeAmount: revision.beforeAmount,
      afterAmount: revision.afterAmount,
      reason: revision.reason,
      createdBy: revision.createdBy,
      createdByName: memberNameById.get(revision.createdBy) ?? 'Anggota',
      createdAt: revision.createdAt,
    }))

    const fundingViews: FundingRecordView[] = fundingRows.map((funding) => ({
      id: funding.id,
      amount: funding.amount,
      sourceType:
        funding.sourceType === 'account_transfer' || funding.sourceType === 'new_income'
          ? funding.sourceType
          : 'external_unreconciled',
      sourceAccountId: funding.sourceAccountId,
      sourceAccountName: funding.sourceAccountId
        ? accountNameById.get(funding.sourceAccountId) ?? 'Rekening'
        : null,
      sourceEventId: funding.sourceEventId,
      occurredOn: funding.occurredOn,
      note: funding.note,
      createdBy: funding.createdBy,
      createdByName: memberNameById.get(funding.createdBy) ?? 'Anggota',
      createdAt: funding.createdAt,
      unreconciled: funding.sourceType === 'external_unreconciled',
    }))

    const reportViews: SummaryReportView[] = reportRows.map((report) => {
      const freshness = reportFreshness(report.createdAt, nowIso)
      return {
        id: report.id,
        method: report.method === 'pocket' ? 'pocket' : 'total',
        reportedTotal: report.reportedTotal,
        reportedRemaining: report.reportedRemaining,
        computedRealization: report.computedRealization,
        appliedAccountDelta: report.appliedAccountDelta,
        conditionDate: report.conditionDate,
        note: report.note,
        status:
          report.status === 'active' || report.status === 'needs_review' ? report.status : 'superseded',
        revision: report.revision,
        createdBy: report.createdBy,
        createdByName: memberNameById.get(report.createdBy) ?? 'Anggota',
        createdAt: report.createdAt,
        supersededAt: report.supersededAt,
        ageDays: freshness.ageDays,
        stale: freshness.stale,
        isCurrent: report.status === 'active' || report.status === 'needs_review',
      }
    })

    const detailEvents: DetailEventLike[] = itemEvents
      .filter((event) => isEventKind(event.kind))
      .map((event) => {
        const eventEntries = entriesByEvent.get(event.id) ?? []
        const amount = Math.abs(sumSafe(eventEntries.map((entry) => entry.delta_amount)))
        return {
          id: event.id,
          kind: event.kind as DetailEventLike['kind'],
          status: event.status === 'scheduled' ? 'scheduled' : event.status === 'void' ? 'void' : 'posted',
          occurredOn: event.occurred_on,
          budgetItemId: event.budget_item_id,
          amount,
          refundOfEventId: event.refund_of_event_id,
        }
      })

    const detailSourcesMap = new Map<string, { accountId: string; accountName: string; amount: number }>()
    for (const event of itemEvents) {
      if (event.status !== 'posted') continue
      if (event.kind !== 'expense' && event.kind !== 'refund' && event.kind !== 'goal_use') continue
      if (event.kind === 'refund' && event.refund_of_event_id) {
        const source = itemEvents.find((candidate) => candidate.id === event.refund_of_event_id)
        if (!source || source.status !== 'posted') continue
      }
      for (const entry of entriesByEvent.get(event.id) ?? []) {
        if (!entry.account_id || entry.delta_amount >= 0) continue
        const current = detailSourcesMap.get(entry.account_id) ?? {
          accountId: entry.account_id,
          accountName: entry.account_name ?? 'Rekening',
          amount: 0,
        }
        current.amount += Math.abs(entry.delta_amount)
        detailSourcesMap.set(entry.account_id, current)
      }
    }

    const latestEventOn = itemEvents.reduce<string | null>(
      (latest, event) => (latest === null || event.occurred_on > latest ? event.occurred_on : latest),
      null,
    )

    extraByItem.set(item.id, {
      revisions: revisionViews,
      fundingRecords: fundingViews,
      reports: reportViews,
      detailSources: Array.from(detailSourcesMap.values()).filter((source) => source.amount !== 0),
      latestEventOn,
    })

    domainInputs.push({
      id: item.id,
      kind,
      mode,
      plannedAmount: item.plannedAmount,
      revisions: revisionInputs(revisions),
      fundingRecords: fundingRows.map((funding) => ({
        amount: funding.amount,
        sourceType:
          funding.sourceType === 'account_transfer' || funding.sourceType === 'new_income'
            ? funding.sourceType
            : 'external_unreconciled',
      })),
      events: detailEvents,
      reports: reportLikes(reportRows),
    })
  }

  const planTotals = computePlanTotals(
    domainInputs.map((item) => ({
      kind: item.kind,
      plannedAmount: item.plannedAmount,
      revisions: item.revisions,
    })),
    recordedIncome,
  )

  const items: BudgetItemView[] = []
  const unreportedItemIds: string[] = []
  const staleItemIds: string[] = []
  const needsReviewItemIds: string[] = []
  let reportedConsumptionRealization = 0
  let includesReportedUsage = false
  let hasDetailConsumption = false

  const depositedThisMonthByGoal = new Map(
    goalDepositResult.results.map((row) => [row.goal_id, Number(row.deposited)]),
  )

  for (const item of itemRows) {
    const domain = domainInputs.find((candidate) => candidate.id === item.id)!
    const extra = extraByItem.get(item.id)!
    const kind = domain.kind
    const isGoalDeposit = kind === 'goal_deposit'

    if (!isGoalDeposit) {
      assertSingleRealizationSource({
        itemId: item.id,
        mode: domain.mode,
        events: domain.events,
        reports: domain.reports,
        periodMonth: periodRow.month,
      })
    }

    let realization: number | null = null
    let source: BudgetItemView['realizationSource'] = 'goal_deposit'
    let reportId: string | null = null
    let reportStatus: BudgetItemView['reportStatus'] = null
    let reportConditionDate: string | null = null
    let reportCreatedAt: string | null = null
    let reportAgeDays: number | null = null
    let stale = false
    let needsReview = false
    let unreported = false

    if (isGoalDeposit) {
      realization = item.goalId ? (depositedThisMonthByGoal.get(item.goalId) ?? 0) : 0
    } else {
      if (domain.mode === 'detail') {
        const detail = computeDetailRealization({
          budgetItemId: item.id,
          periodMonth: periodRow.month,
          events: domain.events,
        })
        realization = detail.realization
        source = 'detail'
        hasDetailConsumption = true
      } else {
        const current = currentReportOf(domain.reports)
        if (current) {
          if (domain.mode === 'summary_total' && current.method !== 'total') {
            throw modeLockedError('Report method does not match the item method', {
              itemId: item.id,
              mode: domain.mode,
              method: current.method,
            })
          }
          if (domain.mode === 'summary_pocket' && current.method !== 'pocket') {
            throw modeLockedError('Report method does not match the item method', {
              itemId: item.id,
              mode: domain.mode,
              method: current.method,
            })
          }
        }
        const resolved = resolveSummaryRealization(domain.reports)
        if (!resolved.report || resolved.realization === null) {
          unreported = true
          source = 'not_reported'
          unreportedItemIds.push(item.id)
        } else {
          realization = resolved.realization
          source = resolved.method === 'total' ? 'summary_total' : 'summary_pocket'
          reportId = resolved.report.id
          reportStatus = resolved.report.status === 'needs_review' ? 'needs_review' : 'active'
          reportConditionDate = resolved.report.conditionDate
          reportCreatedAt = resolved.report.createdAt
          const freshness = reportFreshness(resolved.report.createdAt, nowIso)
          reportAgeDays = freshness.ageDays
          stale = freshness.stale
          needsReview = resolved.status === 'needs_review'
          includesReportedUsage = true
          if (stale) staleItemIds.push(item.id)
          if (needsReview) needsReviewItemIds.push(item.id)
        }
      }
      if (realization !== null) {
        reportedConsumptionRealization += realization
      }
    }

    const budget = computeBudget({
      plannedAmount: item.plannedAmount,
      revisions: domain.revisions,
      realizedAmount: realization,
    })
    const funding = computeFundingStatus({
      currentBudget: budget.currentBudget,
      records: domain.fundingRecords,
    })
    const hasRecords = itemHasRealizationRecords({
      itemId: item.id,
      events: domain.events,
      reports: domain.reports,
    })
    items.push({
      id: item.id,
      periodId: item.periodId,
      name: item.name,
      kind,
      ownerUserId: item.ownerUserId,
      ownerName: item.ownerUserId ? memberNameById.get(item.ownerUserId) ?? 'Anggota' : 'Bersama',
      plannedAmount: budget.plannedAmount,
      note: item.note,
      mode: domain.mode,
      pocketAccountId: item.pocketAccountId,
      pocketAccountName: item.pocketAccountId
        ? accountNameById.get(item.pocketAccountId) ?? 'Kantong'
        : null,
      goalId: item.goalId,
      goalName: item.goalId ? goalNameById.get(item.goalId) ?? 'Tujuan' : null,
      sortOrder: item.sortOrder,
      revision: item.revision,
      reportRevision: item.reportRevision,
      revisionsTotal: budget.revisionsTotal,
      currentBudget: budget.currentBudget,
      realization,
      realizationSource: source,
      reportId,
      reportStatus,
      reportConditionDate,
      reportCreatedAt,
      reportAgeDays,
      stale,
      needsReview,
      unreported,
      varianceToPlan: budget.varianceToPlan,
      varianceToCurrent: budget.varianceToCurrent,
      overPlan: budget.overPlan,
      overCurrent: budget.overCurrent,
      fundedAmount: funding.fundedAmount,
      fundingGap: funding.gap,
      unfunded: funding.unfunded,
      fundingSurplus: funding.surplus,
      hasRecords,
      modeLocked: hasRecords,
      latestEventOn: extra.latestEventOn,
      detailSources: extra.detailSources,
      revisions: extra.revisions,
      fundingRecords: extra.fundingRecords,
      reports: extra.reports,
    })
  }

  const consumptionInitial = sumSafe(
    items.filter((item) => item.kind !== 'goal_deposit').map((item) => item.plannedAmount),
  )
  const totalInitial = sumSafe(items.map((item) => item.plannedAmount))
  const fundedTotal = sumSafe(items.map((item) => item.fundedAmount))
  const fundingGap = sumSafe(items.map((item) => item.fundingGap))
  const totalPlan = planTotals.totalPlan
  const unreportedCount = unreportedItemIds.length
  const staleCount = staleItemIds.length
  const needsReviewCount = needsReviewItemIds.length
  const complete = unreportedCount === 0 && staleCount === 0 && needsReviewCount === 0
  const combinedLabel = includesReportedUsage && hasDetailConsumption ? COMBINED_SUMMARY_LABEL : null

  const totals: BudgetWorkspaceTotals = {
    plannedIncome: recordedIncome,
    recordedIncome,
    consumptionInitial,
    consumptionPlan: planTotals.consumptionPlan,
    goalDepositPlan: planTotals.goalDepositPlan,
    totalPlan,
    totalInitial,
    unallocatedIncome: recordedIncome - totalPlan,
    exceedsPlannedIncome: recordedIncome - totalPlan < 0,
    fundedTotal,
    fundingGap,
    hasUnfunded: fundingGap > 0,
    reportedConsumptionRealization,
    includesReportedUsage,
    combinedLabel,
    complete,
    unreportedCount,
    staleCount,
    needsReviewCount,
    unreportedItemIds,
    staleItemIds,
    needsReviewItemIds,
  }

  const warnings: BudgetWarningView[] = []
  if (totals.exceedsPlannedIncome) {
    warnings.push({
      code: 'UNBALANCED_PLAN',
      severity: 'danger',
      amount: -totals.unallocatedIncome,
      message: `Total rencana melebihi pemasukan tercatat sebesar ${formatRupiah(-totals.unallocatedIncome)}`,
    })
  }
  if (totals.hasUnfunded) {
    warnings.push({
      code: 'UNFUNDED_PLAN',
      severity: 'warn',
      amount: totals.fundingGap,
      message: `Rencana belum didanai sebesar ${formatRupiah(totals.fundingGap)}`,
    })
  }
  const overInitialItems = items.filter((item) => item.overPlan)
  if (overInitialItems.length > 0) {
    warnings.push({
      code: 'OVER_INITIAL',
      severity: 'danger',
      itemIds: overInitialItems.map((item) => item.id),
      message: `Melewati rencana awal: ${overInitialItems
        .map((item) => `${item.name} (${formatRupiah(item.varianceToPlan ?? 0)})`)
        .join(', ')}`,
    })
  }
  const overCurrentItems = items.filter((item) => item.overCurrent)
  if (overCurrentItems.length > 0) {
    warnings.push({
      code: 'OVER_CURRENT',
      severity: 'danger',
      itemIds: overCurrentItems.map((item) => item.id),
      message: `Melewati budget berjalan: ${overCurrentItems
        .map((item) => `${item.name} (${formatRupiah(item.varianceToCurrent ?? 0)})`)
        .join(', ')}`,
    })
  }

  const reviewRow = await db
    .prepare(
      `SELECT id, checklist_json, note, completeness, created_by, updated_at, revision
       FROM monthly_reviews WHERE household_id = ? AND period_id = ? LIMIT 1`,
    )
    .bind(params.householdId, periodRow.id)
    .first<{
      id: string
      checklist_json: string
      note: string | null
      completeness: number | null
      created_by: string
      updated_at: string
      revision: number
    }>()
  const ackResult = await db
    .prepare(
      `SELECT ra.user_id, ra.acknowledged_at, u.name
       FROM review_acknowledgements ra
       JOIN users u ON u.id = ra.user_id
       WHERE ra.period_id = ?
       ORDER BY ra.acknowledged_at, ra.user_id`,
    )
    .bind(periodRow.id)
    .all<{ user_id: string; acknowledged_at: string; name: string }>()
  const acknowledgements = ackResult.results.map((row) => ({
    userId: row.user_id,
    name: row.name,
    acknowledgedAt: row.acknowledged_at,
  }))
  const parsedReview = reviewRow ? parseReviewState(reviewRow.checklist_json) : null
  const review: MonthlyReviewView =
    reviewRow && parsedReview
      ? {
          id: reviewRow.id,
          checklist: parsedReview.checklist,
          remainingTreatment: parsedReview.remainingTreatment,
          flaggedAccountIds: parsedReview.flaggedAccountIds,
          note: reviewRow.note,
          revision: reviewRow.revision,
          completeness: reviewRow.completeness,
          updatedAt: reviewRow.updated_at,
          updatedBy: memberNameById.get(reviewRow.created_by) ?? 'Anggota',
          acknowledgements,
        }
      : { ...emptyReview, acknowledgements }

  return {
    household: {
      id: household.id,
      name: household.name,
      timezone: household.timezone,
      currency: household.currency,
    },
    today,
    month: selectedMonth,
    periods: periodViews,
    period,
    members,
    accounts,
    goals,
    items,
    totals,
    warnings,
    review,
    accountsUncheckedCount,
  }
}

// ---------------------------------------------------------------------------
// Budget periods: create / copy previous month
// ---------------------------------------------------------------------------

export interface BudgetPeriodCreateResult extends BudgetPeriodMutationResult {
  copiedItemCount: number
}

export async function createBudgetPeriod(
  db: D1Database,
  rawInput: unknown,
): Promise<BudgetPeriodCreateResult> {
  const input = parseInput(budgetPeriodCreateSchema, rawInput, 'budget period')
  const { householdId, actorUserId, operationId } = input
  const drizzleDb: Db = createDb(db)
  const replay = await replaySyncOperation<BudgetPeriodCreateResult>(drizzleDb, householdId, operationId)
  if (replay) return replay

  const existing = await getBudgetPeriodByMonth(drizzleDb, householdId, input.month)
  if (existing) {
    throw conflictError('A budget period for this month already exists', {
      month: input.month,
      periodId: existing.id,
    })
  }

  const now = resolveNow(input.now)
  const periodId = newId()
  const guard = syncGuardParams(householdId, operationId)
  const statements: D1PreparedStatement[] = []
  const copiedItems: Array<{
    id: string
    sourceItemId: string
    name: string
    kind: string
    ownerUserId: string | null
    plannedAmount: number
    note: string | null
    mode: string | null
    pocketAccountId: string | null
    goalId: string | null
    sortOrder: number
  }> = []

  if (input.copyFromMonth) {
    const sourcePeriod = await getBudgetPeriodByMonth(drizzleDb, householdId, input.copyFromMonth)
    if (!sourcePeriod) {
      throw validationError('Source budget period was not found', { copyFromMonth: input.copyFromMonth })
    }
    const sourceItems = await listBudgetItems(drizzleDb, householdId, sourcePeriod.id)
    for (const sourceItem of sourceItems) {
      const revisions = await listBudgetRevisions(drizzleDb, householdId, sourceItem.id)
      const currentBudget = computeBudget({
        plannedAmount: sourceItem.plannedAmount,
        revisions: revisionInputs(revisions),
      }).currentBudget
      copiedItems.push({
        id: newId(),
        sourceItemId: sourceItem.id,
        name: sourceItem.name,
        kind: sourceItem.kind,
        ownerUserId: sourceItem.ownerUserId,
        plannedAmount: currentBudget,
        note: sourceItem.note,
        mode: sourceItem.mode,
        pocketAccountId: sourceItem.pocketAccountId,
        goalId: sourceItem.goalId,
        sortOrder: sourceItem.sortOrder,
      })
    }
  }

  const result: BudgetPeriodCreateResult = {
    periodId,
    month: input.month,
    status: 'active',
    closeCompleteness: null,
    reopenCount: 0,
    revision: 1,
    copiedItemCount: copiedItems.length,
  }
  const responseJson = serializeResult(result)

  statements.push(
    db
      .prepare(
        `INSERT INTO budget_periods (id, household_id, month, status, closed_at, closed_by,
           close_completeness, reopen_count, revision, created_at, updated_at)
         SELECT ?, ?, ?, 'active', NULL, NULL, NULL, 0, 1, ?, ?
         WHERE NOT EXISTS (SELECT 1 FROM budget_periods WHERE household_id = ? AND month = ?)
           AND ${SYNC_GUARD_SQL}`,
      )
      .bind(periodId, householdId, input.month, now, now, householdId, input.month, ...guard),
  )

  for (const copied of copiedItems) {
    statements.push(
      db
        .prepare(
          `INSERT INTO budget_items (id, household_id, period_id, name, kind, owner_user_id, planned_amount,
             note, mode, pocket_account_id, goal_id, sort_order, revision, report_revision, created_at, updated_at)
           SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, 0, ?, ?
           WHERE EXISTS (SELECT 1 FROM budget_periods WHERE id = ? AND household_id = ?)
             AND ${SYNC_GUARD_SQL}`,
        )
        .bind(
          copied.id,
          householdId,
          periodId,
          copied.name,
          copied.kind,
          copied.ownerUserId,
          copied.plannedAmount,
          copied.note,
          copied.mode,
          copied.pocketAccountId,
          copied.goalId,
          copied.sortOrder,
          now,
          now,
          periodId,
          householdId,
          ...guard,
        ),
      db
        .prepare(
          `INSERT INTO change_log (household_id, entity_type, entity_id, revision, deleted, changed_at)
           SELECT ?, 'budget_item', ?, 1, 0, ?
           WHERE EXISTS (SELECT 1 FROM budget_items WHERE id = ? AND household_id = ?)
             AND ${SYNC_GUARD_SQL}`,
        )
        .bind(householdId, copied.id, now, copied.id, householdId, ...guard),
    )
  }

  statements.push(
    db
      .prepare(
        `INSERT INTO audit_events (id, household_id, actor_user_id, action, entity_type, entity_id,
           before_json, after_json, created_at, operation_id)
         SELECT ?, ?, ?, 'budget_period.create', 'budget_period', ?, NULL, ?, ?, ?
         WHERE EXISTS (SELECT 1 FROM budget_periods WHERE id = ? AND household_id = ?)
           AND ${SYNC_GUARD_SQL}`,
      )
      .bind(
        newId(),
        householdId,
        actorUserId,
        periodId,
        JSON.stringify({
          month: input.month,
          copyFromMonth: input.copyFromMonth ?? null,
          copiedItemCount: copiedItems.length,
          copiedItems: copiedItems.map((item) => ({
            id: item.id,
            sourceItemId: item.sourceItemId,
            name: item.name,
            plannedAmount: item.plannedAmount,
          })),
        }),
        now,
        operationId,
        periodId,
        householdId,
        ...guard,
      ),
    db
      .prepare(
        `INSERT INTO change_log (household_id, entity_type, entity_id, revision, deleted, changed_at)
         SELECT ?, 'budget_period', ?, 1, 0, ?
         WHERE EXISTS (SELECT 1 FROM budget_periods WHERE id = ? AND household_id = ?)
           AND ${SYNC_GUARD_SQL}`,
      )
      .bind(householdId, periodId, now, periodId, householdId, ...guard),
    db
      .prepare(
        `INSERT INTO sync_operations (household_id, operation_id, user_id, entity_type, entity_id,
           result_revision, response_json, created_at)
         SELECT ?, ?, ?, 'budget_period', ?, 1, ?, ?
         WHERE EXISTS (SELECT 1 FROM budget_periods WHERE id = ? AND household_id = ?)
           AND ${SYNC_GUARD_SQL}`,
      )
      .bind(householdId, operationId, actorUserId, periodId, responseJson, now, periodId, householdId, ...guard),
  )

  const results = await runBatch(db, statements)
  if (changesAt(results, 0) === 0) {
    const stored = await replaySyncOperation<BudgetPeriodCreateResult>(drizzleDb, householdId, operationId)
    if (stored) return stored
    throw conflictError('Budget period could not be created because it already exists', {
      month: input.month,
    })
  }
  return result
}

// ---------------------------------------------------------------------------
// Budget items: create / update / revise / delete
// ---------------------------------------------------------------------------

async function requireActiveOwner(
  db: D1Database,
  householdId: string,
  ownerUserId: string | null | undefined,
): Promise<string | null> {
  if (ownerUserId === undefined || ownerUserId === null) return null
  const row = await db
    .prepare(
      `SELECT user_id FROM household_members
       WHERE household_id = ? AND user_id = ? AND status = 'active' LIMIT 1`,
    )
    .bind(householdId, ownerUserId)
    .first<{ user_id: string }>()
  if (!row) {
    throw validationError('Budget item owner must be an active household member', { ownerUserId })
  }
  return ownerUserId
}

async function requirePocketAccount(
  db: D1Database,
  householdId: string,
  accountId: string,
): Promise<AccountRow> {
  const drizzleDb: Db = createDb(db)
  const account = await getAccount(drizzleDb, householdId, accountId)
  if (!account) {
    throw validationError('Pocket account was not found in this household', { pocketAccountId: accountId })
  }
  if (account.status !== 'active') {
    throw validationError('Pocket account is archived', { pocketAccountId: accountId })
  }
  if (!account.isDedicatedPocket || account.type === 'investment') {
    throw validationError('Summary pocket mode requires a dedicated pocket account', {
      pocketAccountId: accountId,
      accountType: account.type,
      isDedicatedPocket: account.isDedicatedPocket,
    })
  }
  return account
}

async function assertPocketAvailable(
  db: D1Database,
  householdId: string,
  periodId: string,
  pocketAccountId: string,
  exceptItemId?: string,
): Promise<void> {
  const existing = await db
    .prepare(
      `SELECT id, name FROM budget_items
       WHERE household_id = ? AND period_id = ? AND pocket_account_id = ? AND id <> ? LIMIT 1`,
    )
    .bind(householdId, periodId, pocketAccountId, exceptItemId ?? '')
    .first<{ id: string; name: string }>()
  if (existing) {
    throw modeLockedError('Pocket account is already linked to another summary item in this period', {
      pocketAccountId,
      itemId: existing.id,
      itemName: existing.name,
    })
  }
}

async function assertGoalExists(db: D1Database, householdId: string, goalId: string): Promise<void> {
  const goal = await getGoal(createDb(db), householdId, goalId)
  if (!goal) {
    throw validationError('Goal for this deposit item was not found in this household', { goalId })
  }
  if (goal.status === 'archived') {
    throw validationError('Goal is archived and cannot receive a deposit plan', { goalId })
  }
}

function itemShapeError(message: string, path: string, details: Record<string, unknown> = {}): never {
  throw validationError('Budget item shape is invalid', {
    ...details,
    issues: [{ path, code: 'custom', message }],
  })
}

export async function createBudgetItem(
  db: D1Database,
  rawInput: unknown,
): Promise<BudgetItemMutationResult> {
  const input = parseInput(budgetItemCreateSchema, rawInput, 'budget item')
  const { householdId, actorUserId, operationId } = input
  const drizzleDb: Db = createDb(db)
  const replay = await replaySyncOperation<BudgetItemMutationResult>(drizzleDb, householdId, operationId)
  if (replay) return replay

  const period = await getBudgetPeriod(drizzleDb, householdId, input.periodId)
  if (!period) throw validationError('Budget period was not found in this household', { periodId: input.periodId })
  assertPeriodOpen(expectEnum(isPeriodStatus, period.status, 'budget_periods.status'), {
    periodId: period.id,
    month: period.month,
  })

  const ownerUserId = await requireActiveOwner(db, householdId, input.ownerUserId)
  let mode: BudgetItemModeView | null = null
  let pocketAccountId: string | null = null
  let goalId: string | null = null

  if (input.kind === 'goal_deposit') {
    if (input.mode !== null && input.mode !== undefined) {
      itemShapeError('Pos setoran tujuan tidak memakai mode pemakaian', 'mode')
    }
    if (!input.goalId) itemShapeError('Pos setoran tujuan wajib memilih tujuan', 'goalId')
    if (input.pocketAccountId !== null && input.pocketAccountId !== undefined) {
      itemShapeError('Pos setoran tujuan tidak memakai kantong', 'pocketAccountId')
    }
    await assertGoalExists(db, householdId, input.goalId)
    goalId = input.goalId
  } else {
    if (input.goalId !== null && input.goalId !== undefined) {
      itemShapeError('Hanya pos setoran tujuan yang boleh terhubung ke tujuan', 'goalId')
    }
    if (!input.mode) itemShapeError('Mode pemakaian wajib dipilih untuk pos konsumsi', 'mode')
    mode = input.mode
    if (mode === 'summary_pocket') {
      if (!input.pocketAccountId) itemShapeError('Mode sisa kantong wajib memilih rekening kantong', 'pocketAccountId')
      await requirePocketAccount(db, householdId, input.pocketAccountId)
      await assertPocketAvailable(db, householdId, period.id, input.pocketAccountId)
      pocketAccountId = input.pocketAccountId
    } else if (input.pocketAccountId !== null && input.pocketAccountId !== undefined) {
      itemShapeError('Kantong hanya dipakai untuk mode sisa kantong', 'pocketAccountId')
    }
  }

  const itemId = newId()
  const now = resolveNow(input.now)
  let sortOrder = input.sortOrder
  if (sortOrder === undefined) {
    const row = await db
      .prepare('SELECT COALESCE(MAX(sort_order), -1) AS max_order FROM budget_items WHERE household_id = ? AND period_id = ?')
      .bind(householdId, period.id)
      .first<{ max_order: number }>()
    sortOrder = Number(row?.max_order ?? -1) + 1
  }
  const note = input.note ?? null
  const result: BudgetItemMutationResult = {
    itemId,
    operationId,
    revision: 1,
    reportRevision: 0,
    currentBudget: input.plannedAmount,
    plannedAmount: input.plannedAmount,
  }
  const responseJson = serializeResult(result)
  const guard = syncGuardParams(householdId, operationId)

  const statements: D1PreparedStatement[] = [
    db
      .prepare(
        `INSERT INTO budget_items (id, household_id, period_id, name, kind, owner_user_id, planned_amount,
           note, mode, pocket_account_id, goal_id, sort_order, revision, report_revision, created_at, updated_at)
         SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, 0, ?, ?
         WHERE EXISTS (SELECT 1 FROM budget_periods WHERE id = ? AND household_id = ? AND status <> 'closed')
           AND ${SYNC_GUARD_SQL}`,
      )
      .bind(
        itemId,
        householdId,
        period.id,
        input.name,
        input.kind,
        ownerUserId,
        input.plannedAmount,
        note,
        mode,
        pocketAccountId,
        goalId,
        sortOrder,
        now,
        now,
        period.id,
        householdId,
        ...guard,
      ),
    db
      .prepare(
        `INSERT INTO audit_events (id, household_id, actor_user_id, action, entity_type, entity_id,
           before_json, after_json, created_at, operation_id)
         SELECT ?, ?, ?, 'budget_item.create', 'budget_item', ?, NULL, ?, ?, ?
         WHERE EXISTS (SELECT 1 FROM budget_items WHERE id = ? AND household_id = ?)
           AND ${SYNC_GUARD_SQL}`,
      )
      .bind(
        newId(),
        householdId,
        actorUserId,
        itemId,
        JSON.stringify({
          itemId,
          name: input.name,
          kind: input.kind,
          plannedAmount: input.plannedAmount,
          mode,
          pocketAccountId,
          goalId,
          ownerUserId,
          sortOrder,
        }),
        now,
        operationId,
        itemId,
        householdId,
        ...guard,
      ),
    db
      .prepare(
        `INSERT INTO change_log (household_id, entity_type, entity_id, revision, deleted, changed_at)
         SELECT ?, 'budget_item', ?, 1, 0, ?
         WHERE EXISTS (SELECT 1 FROM budget_items WHERE id = ? AND household_id = ?)
           AND ${SYNC_GUARD_SQL}`,
      )
      .bind(householdId, itemId, now, itemId, householdId, ...guard),
    db
      .prepare(
        `INSERT INTO sync_operations (household_id, operation_id, user_id, entity_type, entity_id,
           result_revision, response_json, created_at)
         SELECT ?, ?, ?, 'budget_item', ?, 1, ?, ?
         WHERE EXISTS (SELECT 1 FROM budget_items WHERE id = ? AND household_id = ?)
           AND ${SYNC_GUARD_SQL}`,
      )
      .bind(householdId, operationId, actorUserId, itemId, responseJson, now, itemId, householdId, ...guard),
  ]

  const results = await runBatch(db, statements)
  if (changesAt(results, 0) === 0) {
    const stored = await replaySyncOperation<BudgetItemMutationResult>(drizzleDb, householdId, operationId)
    if (stored) return stored
    throw conflictError('Budget item could not be created because the period changed', {
      periodId: period.id,
    })
  }
  return result
}

export async function updateBudgetItem(
  db: D1Database,
  rawInput: unknown,
): Promise<BudgetItemMutationResult> {
  const input = parseInput(budgetItemUpdateSchema, rawInput, 'budget item update')
  const { householdId, actorUserId, operationId } = input
  const drizzleDb: Db = createDb(db)
  const replay = await replaySyncOperation<BudgetItemMutationResult>(drizzleDb, householdId, operationId)
  if (replay) return replay

  const item = await getBudgetItem(drizzleDb, householdId, input.itemId)
  if (!item) throw validationError('Budget item was not found in this household', { itemId: input.itemId })
  const period = await getBudgetPeriod(drizzleDb, householdId, item.periodId)
  if (!period) throw validationError('Budget period was not found', { periodId: item.periodId })
  assertPeriodOpen(expectEnum(isPeriodStatus, period.status, 'budget_periods.status'), {
    periodId: period.id,
    month: period.month,
  })
  if (item.revision !== input.baseRevision) {
    throw conflictError('Budget item revision conflict', {
      server: {
        itemId: item.id,
        revision: item.revision,
        name: item.name,
        mode: item.mode,
      },
    })
  }

  const rawEvents = await db
    .prepare(
      `SELECT id, kind, status, occurred_on, budget_item_id, refund_of_event_id
       FROM financial_events WHERE household_id = ? AND budget_item_id = ?`,
    )
    .bind(householdId, item.id)
    .all<{
      id: string
      kind: string
      status: string
      occurred_on: string
      budget_item_id: string | null
      refund_of_event_id: string | null
    }>()
  const rawReports = await listSummaryReports(drizzleDb, householdId, item.id)
  const eventEntries = await db
    .prepare(
      `SELECT ee.event_id, ee.delta_amount FROM event_entries ee
       JOIN financial_events fe ON fe.id = ee.event_id AND fe.household_id = ee.household_id
       WHERE ee.household_id = ? AND fe.budget_item_id = ?`,
    )
    .bind(householdId, item.id)
    .all<{ event_id: string; delta_amount: number }>()
  const amountByEvent = new Map<string, number>()
  for (const entry of eventEntries.results) {
    amountByEvent.set(entry.event_id, (amountByEvent.get(entry.event_id) ?? 0) + Math.abs(entry.delta_amount))
  }
  const eventsForDomain: DetailEventLike[] = rawEvents.results
    .filter((event) => isEventKind(event.kind))
    .map((event) => ({
      id: event.id,
      kind: event.kind as DetailEventLike['kind'],
      status: event.status === 'scheduled' ? 'scheduled' : event.status === 'void' ? 'void' : 'posted',
      occurredOn: event.occurred_on,
      budgetItemId: event.budget_item_id,
      amount: amountByEvent.get(event.id) ?? 0,
      refundOfEventId: event.refund_of_event_id,
    }))
  const reportsForDomain = reportLikes(rawReports)
  const hasRecords = itemHasRealizationRecords({
    itemId: item.id,
    events: eventsForDomain,
    reports: reportsForDomain,
  })

  const kind = expectEnum(itemKindGuard, item.kind, 'budget_items.kind')
  let nextName = item.name
  let nextOwnerUserId = item.ownerUserId
  let nextNote = item.note
  let nextMode = mapItemMode(item.mode)
  let nextPocketAccountId = item.pocketAccountId
  let nextGoalId = item.goalId
  let nextSortOrder = item.sortOrder

  if (input.name !== undefined) nextName = input.name
  if (input.ownerUserId !== undefined) {
    nextOwnerUserId = await requireActiveOwner(db, householdId, input.ownerUserId)
  }
  if (input.note !== undefined) nextNote = input.note
  if (input.sortOrder !== undefined) nextSortOrder = input.sortOrder

  if (kind === 'goal_deposit') {
    if (input.mode !== undefined && input.mode !== null) {
      itemShapeError('Pos setoran tujuan tidak memakai mode pemakaian', 'mode')
    }
    if (input.pocketAccountId !== undefined && input.pocketAccountId !== null) {
      itemShapeError('Pos setoran tujuan tidak memakai kantong', 'pocketAccountId')
    }
    if (input.goalId !== undefined) {
      if (!input.goalId) itemShapeError('Pos setoran tujuan wajib memilih tujuan', 'goalId')
      await assertGoalExists(db, householdId, input.goalId)
      if (input.goalId !== item.goalId && hasRecords) {
        throw modeLockedError('Goal link cannot change after realization records exist', { itemId: item.id })
      }
      nextGoalId = input.goalId
    }
  } else {
    if (input.goalId !== undefined && input.goalId !== null) {
      itemShapeError('Hanya pos setoran tujuan yang boleh terhubung ke tujuan', 'goalId')
    }
    const requestedMode = input.mode !== undefined ? input.mode : nextMode
    if (!requestedMode) itemShapeError('Mode pemakaian wajib dipilih untuk pos konsumsi', 'mode')
    if (requestedMode !== nextMode) {
      assertModeChangeAllowed({ currentMode: nextMode!, nextMode: requestedMode, hasRealizationRecords: hasRecords })
    }
    if (requestedMode === 'summary_pocket') {
      const requestedPocket =
        input.pocketAccountId !== undefined ? input.pocketAccountId : nextPocketAccountId
      if (!requestedPocket) itemShapeError('Mode sisa kantong wajib memilih rekening kantong', 'pocketAccountId')
      if (requestedPocket !== item.pocketAccountId) {
        if (hasRecords) {
          throw modeLockedError('Pocket account cannot change after realization records exist', {
            itemId: item.id,
            pocketAccountId: item.pocketAccountId,
          })
        }
        await requirePocketAccount(db, householdId, requestedPocket)
        await assertPocketAvailable(db, householdId, period.id, requestedPocket, item.id)
      }
      nextPocketAccountId = requestedPocket
    } else {
      if (input.pocketAccountId !== undefined && input.pocketAccountId !== null) {
        itemShapeError('Kantong hanya dipakai untuk mode sisa kantong', 'pocketAccountId')
      }
      nextPocketAccountId = null
    }
    nextMode = requestedMode
    nextGoalId = null
  }

  const before = {
    name: item.name,
    ownerUserId: item.ownerUserId,
    note: item.note,
    mode: item.mode,
    pocketAccountId: item.pocketAccountId,
    goalId: item.goalId,
    sortOrder: item.sortOrder,
    revision: item.revision,
  }
  const newRevision = item.revision + 1
  const after = {
    name: nextName,
    ownerUserId: nextOwnerUserId,
    note: nextNote,
    mode: nextMode,
    pocketAccountId: nextPocketAccountId,
    goalId: nextGoalId,
    sortOrder: nextSortOrder,
    revision: newRevision,
  }
  const now = resolveNow(input.now)
  const result: BudgetItemMutationResult = {
    itemId: item.id,
    operationId,
    revision: newRevision,
    reportRevision: item.reportRevision,
  }
  const responseJson = serializeResult(result)
  const guard = syncGuardParams(householdId, operationId)
  const statements: D1PreparedStatement[] = [
    db
      .prepare(
        `UPDATE budget_items
         SET name = ?, owner_user_id = ?, note = ?, mode = ?, pocket_account_id = ?, goal_id = ?,
             sort_order = ?, revision = revision + 1, updated_at = ?
         WHERE id = ? AND household_id = ? AND revision = ?
           AND EXISTS (SELECT 1 FROM budget_periods WHERE id = ? AND household_id = ? AND status <> 'closed')
           AND ${SYNC_GUARD_SQL}`,
      )
      .bind(
        nextName,
        nextOwnerUserId,
        nextNote,
        nextMode,
        nextPocketAccountId,
        nextGoalId,
        nextSortOrder,
        now,
        item.id,
        householdId,
        input.baseRevision,
        period.id,
        householdId,
        ...guard,
      ),
    db
      .prepare(
        `INSERT INTO audit_events (id, household_id, actor_user_id, action, entity_type, entity_id,
           before_json, after_json, created_at, operation_id)
         SELECT ?, ?, ?, 'budget_item.update', 'budget_item', ?, ?, ?, ?, ?
         WHERE EXISTS (SELECT 1 FROM budget_items WHERE id = ? AND household_id = ? AND revision = ?)
           AND ${SYNC_GUARD_SQL}`,
      )
      .bind(
        newId(),
        householdId,
        actorUserId,
        item.id,
        JSON.stringify(before),
        JSON.stringify(after),
        now,
        operationId,
        item.id,
        householdId,
        newRevision,
        ...guard,
      ),
    db
      .prepare(
        `INSERT INTO change_log (household_id, entity_type, entity_id, revision, deleted, changed_at)
         SELECT ?, 'budget_item', ?, ?, 0, ?
         WHERE EXISTS (SELECT 1 FROM budget_items WHERE id = ? AND household_id = ? AND revision = ?)
           AND ${SYNC_GUARD_SQL}`,
      )
      .bind(householdId, item.id, newRevision, now, item.id, householdId, newRevision, ...guard),
    db
      .prepare(
        `INSERT INTO sync_operations (household_id, operation_id, user_id, entity_type, entity_id,
           result_revision, response_json, created_at)
         SELECT ?, ?, ?, 'budget_item', ?, ?, ?, ?
         WHERE EXISTS (SELECT 1 FROM budget_items WHERE id = ? AND household_id = ? AND revision = ?)
           AND ${SYNC_GUARD_SQL}`,
      )
      .bind(
        householdId,
        operationId,
        actorUserId,
        item.id,
        newRevision,
        responseJson,
        now,
        item.id,
        householdId,
        newRevision,
        ...guard,
      ),
  ]

  const results = await runBatch(db, statements)
  if (changesAt(results, 0) === 0) {
    const stored = await replaySyncOperation<BudgetItemMutationResult>(drizzleDb, householdId, operationId)
    if (stored) return stored
    const fresh = await getBudgetItem(drizzleDb, householdId, item.id)
    throw conflictError('Budget item revision conflict', {
      server: { itemId: item.id, revision: fresh?.revision ?? item.revision },
    })
  }
  return result
}

export async function reviseBudgetItem(
  db: D1Database,
  rawInput: unknown,
): Promise<BudgetItemMutationResult> {
  const input = parseInput(budgetItemRevisionSchema, rawInput, 'budget item revision')
  const { householdId, actorUserId, operationId } = input
  const drizzleDb: Db = createDb(db)
  const replay = await replaySyncOperation<BudgetItemMutationResult>(drizzleDb, householdId, operationId)
  if (replay) return replay

  const item = await getBudgetItem(drizzleDb, householdId, input.itemId)
  if (!item) throw validationError('Budget item was not found in this household', { itemId: input.itemId })
  const period = await getBudgetPeriod(drizzleDb, householdId, item.periodId)
  if (!period) throw validationError('Budget period was not found', { periodId: item.periodId })
  assertPeriodOpen(expectEnum(isPeriodStatus, period.status, 'budget_periods.status'), {
    periodId: period.id,
    month: period.month,
  })
  if (item.revision !== input.baseRevision) {
    throw conflictError('Budget item revision conflict', { server: { itemId: item.id, revision: item.revision } })
  }
  const revisions = await listBudgetRevisions(drizzleDb, householdId, item.id)
  const beforeAmount = computeBudget({
    plannedAmount: item.plannedAmount,
    revisions: revisionInputs(revisions),
  }).currentBudget
  if (input.amount === beforeAmount) {
    throw validationError('Nominal revisi sama dengan budget berjalan', {
      issues: [{ path: 'amount', code: 'custom', message: 'Nominal revisi sama dengan budget berjalan' }],
    })
  }
  const afterAmount = input.amount
  const reason = input.reason ?? null
  const revisionId = newId()
  const now = resolveNow(input.now)
  const newRevision = item.revision + 1
  const result: BudgetItemMutationResult = {
    itemId: item.id,
    operationId,
    revision: newRevision,
    reportRevision: item.reportRevision,
    currentBudget: afterAmount,
    plannedAmount: item.plannedAmount,
  }
  const responseJson = serializeResult(result)
  const guard = syncGuardParams(householdId, operationId)

  const statements: D1PreparedStatement[] = [
    db
      .prepare(
        `INSERT INTO budget_revisions (id, household_id, item_id, before_amount, after_amount, reason,
           created_by, created_at, operation_id)
         SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?
         WHERE EXISTS (
             SELECT 1 FROM budget_items bi
             JOIN budget_periods bp ON bp.id = bi.period_id AND bp.household_id = bi.household_id
             WHERE bi.id = ? AND bi.household_id = ? AND bi.revision = ? AND bp.status <> 'closed'
           )
           AND ${SYNC_GUARD_SQL}`,
      )
      .bind(
        revisionId,
        householdId,
        item.id,
        beforeAmount,
        afterAmount,
        reason,
        actorUserId,
        now,
        operationId,
        item.id,
        householdId,
        input.baseRevision,
        ...guard,
      ),
    db
      .prepare(
        `UPDATE budget_items SET revision = revision + 1, updated_at = ?
         WHERE id = ? AND household_id = ? AND revision = ?
           AND EXISTS (SELECT 1 FROM budget_revisions WHERE id = ? AND household_id = ?)
           AND ${SYNC_GUARD_SQL}`,
      )
      .bind(now, item.id, householdId, input.baseRevision, revisionId, householdId, ...guard),
    db
      .prepare(
        `INSERT INTO audit_events (id, household_id, actor_user_id, action, entity_type, entity_id,
           before_json, after_json, created_at, operation_id)
         SELECT ?, ?, ?, 'budget_item.revise', 'budget_item', ?, ?, ?, ?, ?
         WHERE EXISTS (SELECT 1 FROM budget_revisions WHERE id = ? AND household_id = ?)
           AND ${SYNC_GUARD_SQL}`,
      )
      .bind(
        newId(),
        householdId,
        actorUserId,
        item.id,
        JSON.stringify({ plannedAmount: item.plannedAmount, currentBudget: beforeAmount, revision: item.revision }),
        JSON.stringify({
          revisionId,
          beforeAmount,
          afterAmount,
          reason,
          revision: newRevision,
        }),
        now,
        operationId,
        revisionId,
        householdId,
        ...guard,
      ),
    db
      .prepare(
        `INSERT INTO change_log (household_id, entity_type, entity_id, revision, deleted, changed_at)
         SELECT ?, 'budget_item', ?, ?, 0, ?
         WHERE EXISTS (SELECT 1 FROM budget_items WHERE id = ? AND household_id = ? AND revision = ?)
           AND ${SYNC_GUARD_SQL}`,
      )
      .bind(householdId, item.id, newRevision, now, item.id, householdId, newRevision, ...guard),
    db
      .prepare(
        `INSERT INTO sync_operations (household_id, operation_id, user_id, entity_type, entity_id,
           result_revision, response_json, created_at)
         SELECT ?, ?, ?, 'budget_item', ?, ?, ?, ?
         WHERE EXISTS (SELECT 1 FROM budget_revisions WHERE id = ? AND household_id = ?)
           AND ${SYNC_GUARD_SQL}`,
      )
      .bind(
        householdId,
        operationId,
        actorUserId,
        item.id,
        newRevision,
        responseJson,
        now,
        revisionId,
        householdId,
        ...guard,
      ),
  ]

  const results = await runBatch(db, statements)
  if (changesAt(results, 0) === 0) {
    const stored = await replaySyncOperation<BudgetItemMutationResult>(drizzleDb, householdId, operationId)
    if (stored) return stored
    const fresh = await getBudgetItem(drizzleDb, householdId, item.id)
    throw conflictError('Budget item revision conflict', {
      server: { itemId: item.id, revision: fresh?.revision ?? item.revision },
    })
  }
  return result
}

export async function deleteBudgetItem(
  db: D1Database,
  rawInput: unknown,
): Promise<BudgetItemMutationResult> {
  const input = parseInput(budgetItemDeleteSchema, rawInput, 'budget item delete')
  const { householdId, actorUserId, operationId } = input
  const drizzleDb: Db = createDb(db)
  const replay = await replaySyncOperation<BudgetItemMutationResult>(drizzleDb, householdId, operationId)
  if (replay) return replay

  const item = await getBudgetItem(drizzleDb, householdId, input.itemId)
  if (!item) throw validationError('Budget item was not found in this household', { itemId: input.itemId })
  const period = await getBudgetPeriod(drizzleDb, householdId, item.periodId)
  if (!period) throw validationError('Budget period was not found', { periodId: item.periodId })
  assertPeriodOpen(expectEnum(isPeriodStatus, period.status, 'budget_periods.status'), {
    periodId: period.id,
    month: period.month,
  })
  if (item.revision !== input.baseRevision) {
    throw conflictError('Budget item revision conflict', { server: { itemId: item.id, revision: item.revision } })
  }

  const refs = await db
    .prepare(
      `SELECT
         (SELECT COUNT(*) FROM financial_events WHERE household_id = ? AND budget_item_id = ?) AS events,
         (SELECT COUNT(*) FROM summary_reports WHERE household_id = ? AND item_id = ?) AS reports,
         (SELECT COUNT(*) FROM funding_records WHERE household_id = ? AND item_id = ?) AS funding`,
    )
    .bind(householdId, item.id, householdId, item.id, householdId, item.id)
    .first<{ events: number; reports: number; funding: number }>()
  if (Number(refs?.events ?? 0) > 0 || Number(refs?.reports ?? 0) > 0 || Number(refs?.funding ?? 0) > 0) {
    throw validationError('Budget item cannot be deleted because records already reference it', {
      issues: [
        {
          path: 'itemId',
          code: 'custom',
          message:
            'Pos sudah memiliki transaksi, laporan, atau pendanaan sehingga tidak bisa dihapus. Pertahankan pos agar riwayat tetap utuh.',
        },
      ],
      references: refs,
    })
  }

  const now = resolveNow(input.now)
  const newRevision = item.revision + 1
  const result: BudgetItemMutationResult = {
    itemId: item.id,
    operationId,
    revision: newRevision,
    reportRevision: item.reportRevision,
    deleted: true,
  }
  const responseJson = serializeResult(result)
  const guard = syncGuardParams(householdId, operationId)
  const itemGoneSql = 'NOT EXISTS (SELECT 1 FROM budget_items WHERE id = ? AND household_id = ?)'
  const statements: D1PreparedStatement[] = [
    db
      .prepare(
        `DELETE FROM budget_items
         WHERE id = ? AND household_id = ? AND revision = ?
           AND EXISTS (SELECT 1 FROM budget_periods WHERE id = ? AND household_id = ? AND status <> 'closed')
           AND NOT EXISTS (SELECT 1 FROM financial_events WHERE household_id = ? AND budget_item_id = ?)
           AND NOT EXISTS (SELECT 1 FROM summary_reports WHERE household_id = ? AND item_id = ?)
           AND NOT EXISTS (SELECT 1 FROM funding_records WHERE household_id = ? AND item_id = ?)
           AND ${SYNC_GUARD_SQL}`,
      )
      .bind(
        item.id,
        householdId,
        input.baseRevision,
        period.id,
        householdId,
        householdId,
        item.id,
        householdId,
        item.id,
        householdId,
        item.id,
        ...guard,
      ),
    db
      .prepare(
        `INSERT INTO change_log (household_id, entity_type, entity_id, revision, deleted, changed_at)
         SELECT ?, 'budget_item', ?, ?, 1, ?
         WHERE ${itemGoneSql}
           AND ${SYNC_GUARD_SQL}`,
      )
      .bind(householdId, item.id, newRevision, now, item.id, householdId, ...guard),
    db
      .prepare(
        `INSERT INTO audit_events (id, household_id, actor_user_id, action, entity_type, entity_id,
           before_json, after_json, created_at, operation_id)
         SELECT ?, ?, ?, 'budget_item.delete', 'budget_item', ?, ?, NULL, ?, ?
         WHERE ${itemGoneSql}
           AND ${SYNC_GUARD_SQL}`,
      )
      .bind(
        newId(),
        householdId,
        actorUserId,
        item.id,
        JSON.stringify({
          id: item.id,
          name: item.name,
          kind: item.kind,
          plannedAmount: item.plannedAmount,
          revision: item.revision,
        }),
        now,
        operationId,
        item.id,
        householdId,
        ...guard,
      ),
    db
      .prepare(
        `INSERT INTO sync_operations (household_id, operation_id, user_id, entity_type, entity_id,
           result_revision, response_json, created_at)
         SELECT ?, ?, ?, 'budget_item', ?, ?, ?, ?
         WHERE ${itemGoneSql}
           AND ${SYNC_GUARD_SQL}`,
      )
      .bind(householdId, operationId, actorUserId, item.id, newRevision, responseJson, now, item.id, householdId, ...guard),
  ]

  const results = await runBatch(db, statements)
  if (changesAt(results, 0) === 0) {
    const stored = await replaySyncOperation<BudgetItemMutationResult>(drizzleDb, householdId, operationId)
    if (stored) return stored
    throw conflictError('Budget item could not be deleted because it changed or is referenced', {
      itemId: item.id,
    })
  }
  return result
}

// ---------------------------------------------------------------------------
// Funding records (never change the budget unless an explicit revision is chosen)
// ---------------------------------------------------------------------------

export async function createFundingRecord(
  db: D1Database,
  rawInput: unknown,
): Promise<FundingCreateResult> {
  const input = parseInput(fundingCreateSchema, rawInput, 'funding record')
  const { householdId, actorUserId, operationId } = input
  const drizzleDb: Db = createDb(db)
  const replay = await replaySyncOperation<FundingCreateResult>(drizzleDb, householdId, operationId)
  if (replay) return replay

  const item = await getBudgetItem(drizzleDb, householdId, input.itemId)
  if (!item) throw validationError('Budget item was not found in this household', { itemId: input.itemId })
  const period = await getBudgetPeriod(drizzleDb, householdId, item.periodId)
  if (!period) throw validationError('Budget period was not found', { periodId: item.periodId })
  assertPeriodOpen(expectEnum(isPeriodStatus, period.status, 'budget_periods.status'), {
    periodId: period.id,
    month: period.month,
  })
  if (monthOfDate(input.occurredOn) !== period.month) {
    throw validationError('Funding date must be inside the budget period month', {
      issues: [
        {
          path: 'occurredOn',
          code: 'custom',
          message: 'Tanggal pendanaan harus berada di bulan periode budget yang dipilih',
        },
      ],
      occurredOn: input.occurredOn,
      periodMonth: period.month,
    })
  }

  const revisions = await listBudgetRevisions(drizzleDb, householdId, item.id)
  const currentBudget = computeBudget({
    plannedAmount: item.plannedAmount,
    revisions: revisionInputs(revisions),
  }).currentBudget
  const alsoRevise = input.alsoRevise === true
  if (alsoRevise) {
    if (input.baseRevision === null || input.baseRevision === undefined) {
      throw validationError('Revisi bersama pendanaan memerlukan revisi pos terbaru', {
        issues: [{ path: 'baseRevision', code: 'custom', message: 'Muat ulang pos sebelum merevisi budget' }],
      })
    }
    if (item.revision !== input.baseRevision) {
      throw conflictError('Budget item revision conflict', { server: { itemId: item.id, revision: item.revision } })
    }
    if (currentBudget + input.amount > 999_999_999_999) {
      throw validationError('Revised budget exceeds the maximum amount', { itemId: item.id })
    }
  }

  const now = resolveNow(input.now)
  const periodId = period.id
  const fundingId = newId()
  const guard = syncGuardParams(householdId, operationId)

  let sourceAccountId: string | null = null
  let eventId: string | null = null
  let eventKind: 'transfer' | 'income' | null = null
  let entryRows: Array<{ id: string; accountId: string; delta: number }> = []
  const eventDescription =
    input.sourceType === 'account_transfer'
      ? `Pendanaan ${item.name}`
      : input.sourceType === 'new_income'
        ? `Pemasukan untuk ${item.name}`
        : ''
  let eventDescriptionStored = eventDescription

  if (input.sourceType === 'external_unreconciled') {
    if (input.sourceAccountId !== null && input.sourceAccountId !== undefined) {
      throw validationError('External funding cannot reference an account', {
        issues: [
          {
            path: 'sourceAccountId',
            code: 'custom',
            message: 'Dana di luar rekening tidak boleh memilih rekening sumber',
          },
        ],
      })
    }
  } else if (input.sourceType === 'account_transfer') {
    if (!input.sourceAccountId) {
      throw validationError('Account transfer funding requires a source account', {
        issues: [{ path: 'sourceAccountId', code: 'custom', message: 'Pilih rekening sumber dana' }],
      })
    }
    const source = await getAccount(drizzleDb, householdId, input.sourceAccountId)
    if (!source) {
      throw validationError('Source account was not found in this household', {
        sourceAccountId: input.sourceAccountId,
      })
    }
    if (source.status !== 'active') {
      throw validationError('Archived accounts cannot fund a budget item', { sourceAccountId: source.id })
    }
    sourceAccountId = source.id
    // A recorded transfer is created only when the item is linked to a
    // dedicated pocket account. For other items, funding records the source
    // account as an earmark without pretending money moved between accounts.
    if (item.pocketAccountId) {
      const pocket = await requirePocketAccount(db, householdId, item.pocketAccountId)
      if (source.id === pocket.id) {
        throw validationError('Transfer source and destination accounts must differ', {
          sourceAccountId: source.id,
          pocketAccountId: pocket.id,
        })
      }
      eventKind = 'transfer'
      entryRows = [
        { id: newId(), accountId: source.id, delta: -input.amount },
        { id: newId(), accountId: pocket.id, delta: input.amount },
      ]
    }
  } else {
    // new_income: destination is the linked pocket or the chosen account.
    const destinationId = item.pocketAccountId ?? input.sourceAccountId ?? null
    if (!destinationId) {
      throw validationError('New income funding requires a destination account', {
        issues: [{ path: 'sourceAccountId', code: 'custom', message: 'Pilih rekening tujuan pemasukan' }],
      })
    }
    const destination = await getAccount(drizzleDb, householdId, destinationId)
    if (!destination) {
      throw validationError('Destination account was not found in this household', {
        sourceAccountId: destinationId,
      })
    }
    if (destination.status !== 'active') {
      throw validationError('Archived accounts cannot receive new income', { sourceAccountId: destination.id })
    }
    sourceAccountId = destination.id
    eventKind = 'income'
    entryRows = [{ id: newId(), accountId: destination.id, delta: input.amount }]
  }

  if (eventKind !== null) {
    eventId = newId()
    eventDescriptionStored = eventDescription
  }

  if (eventKind !== null) {
    const entries = entryRows.map((entry) => ({ accountId: entry.accountId, deltaAmount: entry.delta }))
    assertEventShape(eventKind, entries)
  }
  const resolvedStatus =
    eventKind !== null ? resolveEventStatus({ occurredOn: input.occurredOn, today: input.today }) : null
  const eventPosted = resolvedStatus === 'posted'
  const affectedSnapshots =
    eventId !== null && eventPosted
      ? await findAffectedPocketReports(drizzleDb, householdId, {
          periodId,
          accountIds: entryRows.map((entry) => entry.accountId),
          mutationOccurredOn: input.occurredOn,
        })
      : []

  const revisedTo = alsoRevise ? currentBudget + input.amount : null
  const itemRevision = alsoRevise ? item.revision + 1 : item.revision
  const result: FundingCreateResult = {
    fundingId,
    operationId,
    itemId: item.id,
    periodId,
    amount: input.amount,
    sourceType: input.sourceType,
    sourceAccountId,
    sourceEventId: eventId,
    eventStatus: resolvedStatus,
    revisedTo,
    itemRevision,
    createdAt: now,
  }
  const responseJson = serializeResult(result)
  const statements: D1PreparedStatement[] = []

  if (eventId !== null && eventKind !== null && resolvedStatus !== null) {
    statements.push(
      db
        .prepare(
          `INSERT INTO financial_events (id, household_id, period_id, kind, occurred_on, description, note,
             budget_item_id, refund_of_event_id, goal_id, status, created_by, created_at, updated_at, revision, operation_id)
           SELECT ?, ?, ?, ?, ?, ?, ?, NULL, NULL, NULL, ?, ?, ?, ?, 1, ?
           WHERE ${SYNC_GUARD_SQL}
             AND EXISTS (SELECT 1 FROM budget_periods WHERE id = ? AND household_id = ? AND status <> 'closed')`,
        )
        .bind(
          eventId,
          householdId,
          periodId,
          eventKind,
          input.occurredOn,
          eventDescriptionStored,
          input.note ?? null,
          resolvedStatus,
          actorUserId,
          now,
          now,
          operationId,
          ...guard,
          periodId,
          householdId,
        ),
    )
    for (const entry of entryRows) {
      statements.push(
        db
          .prepare(
            `INSERT INTO event_entries (id, event_id, household_id, account_id, asset_id, liability_id, delta_amount)
             SELECT ?, ?, ?, ?, NULL, NULL, ?
             WHERE EXISTS (SELECT 1 FROM financial_events WHERE id = ? AND household_id = ?)
               AND ${SYNC_GUARD_SQL}`,
          )
          .bind(entry.id, eventId, householdId, entry.accountId, entry.delta, eventId, householdId, ...guard),
      )
    }
    if (eventPosted) {
      for (const entry of entryRows) {
        statements.push(
          db
            .prepare(
              `UPDATE accounts SET cached_balance = cached_balance + ?, revision = revision + 1, updated_at = ?
               WHERE id = ? AND household_id = ? AND status = 'active'
                 AND EXISTS (SELECT 1 FROM financial_events WHERE id = ? AND household_id = ?)
                 AND ${SYNC_GUARD_SQL}`,
            )
            .bind(entry.delta, now, entry.accountId, householdId, eventId, householdId, ...guard),
        )
      }
    }
    for (const snapshot of affectedSnapshots) {
      statements.push(
        db
          .prepare(
            `UPDATE summary_reports SET status = 'needs_review'
             WHERE id = ? AND household_id = ? AND status = 'active' AND condition_date > ?
               AND EXISTS (SELECT 1 FROM financial_events WHERE id = ? AND household_id = ?)
               AND ${SYNC_GUARD_SQL}`,
          )
          .bind(snapshot.reportId, householdId, input.occurredOn, eventId, householdId, ...guard),
        db
          .prepare(
            `INSERT INTO change_log (household_id, entity_type, entity_id, revision, deleted, changed_at)
             SELECT ?, 'summary_report', ?, (SELECT revision FROM summary_reports WHERE id = ? AND household_id = ?), 0, ?
             WHERE EXISTS (SELECT 1 FROM summary_reports WHERE id = ? AND household_id = ? AND status = 'needs_review')
               AND EXISTS (SELECT 1 FROM financial_events WHERE id = ? AND household_id = ?)
               AND ${SYNC_GUARD_SQL}`,
          )
          .bind(
            householdId,
            snapshot.reportId,
            snapshot.reportId,
            householdId,
            now,
            snapshot.reportId,
            householdId,
            eventId,
            householdId,
            ...guard,
          ),
        db
          .prepare(
            `INSERT INTO audit_events (id, household_id, actor_user_id, action, entity_type, entity_id,
               before_json, after_json, created_at, operation_id)
             SELECT ?, ?, ?, 'summary_report.needs_review', 'summary_report', ?, ?, ?, ?, ?
             WHERE EXISTS (SELECT 1 FROM summary_reports WHERE id = ? AND household_id = ? AND status = 'needs_review')
               AND EXISTS (SELECT 1 FROM financial_events WHERE id = ? AND household_id = ?)
               AND ${SYNC_GUARD_SQL}`,
          )
          .bind(
            newId(),
            householdId,
            actorUserId,
            snapshot.reportId,
            JSON.stringify({ status: 'active' }),
            JSON.stringify({
              status: 'needs_review',
              reason: 'backdated_mutation',
              mutationEventId: eventId,
              occurredOn: input.occurredOn,
            }),
            now,
            operationId,
            snapshot.reportId,
            householdId,
            eventId,
            householdId,
            ...guard,
          ),
      )
    }
    statements.push(
      db
        .prepare(
          `INSERT INTO audit_events (id, household_id, actor_user_id, action, entity_type, entity_id,
             before_json, after_json, created_at, operation_id)
           SELECT ?, ?, ?, ?, 'financial_event', ?, NULL, ?, ?, ?
           WHERE EXISTS (SELECT 1 FROM financial_events WHERE id = ? AND household_id = ?)
             AND ${SYNC_GUARD_SQL}`,
        )
        .bind(
          newId(),
          householdId,
          actorUserId,
          `${eventKind}.create`,
          eventId,
          JSON.stringify({
            eventId,
            kind: eventKind,
            status: resolvedStatus,
            occurredOn: input.occurredOn,
            amount: input.amount,
            fundingId,
            accountIds: entryRows.map((entry) => entry.accountId),
          }),
          now,
          operationId,
          eventId,
          householdId,
          ...guard,
        ),
      db
        .prepare(
          `INSERT INTO change_log (household_id, entity_type, entity_id, revision, deleted, changed_at)
           SELECT ?, 'financial_event', ?, 1, 0, ?
           WHERE EXISTS (SELECT 1 FROM financial_events WHERE id = ? AND household_id = ?)
             AND ${SYNC_GUARD_SQL}`,
        )
        .bind(householdId, eventId, now, eventId, householdId, ...guard),
    )
    if (eventPosted) {
      for (const entry of entryRows) {
        const accountRow = await getAccount(drizzleDb, householdId, entry.accountId)
        const afterRevision = (accountRow?.revision ?? 0) + 1
        statements.push(
          db
            .prepare(
              `INSERT INTO change_log (household_id, entity_type, entity_id, revision, deleted, changed_at)
               SELECT ?, 'account', ?, ?, 0, ?
               WHERE EXISTS (SELECT 1 FROM accounts WHERE id = ? AND household_id = ? AND revision = ?)
                 AND ${SYNC_GUARD_SQL}`,
            )
            .bind(householdId, entry.accountId, afterRevision, now, entry.accountId, householdId, afterRevision, ...guard),
        )
      }
    }
  }

  const eventGuard = eventId !== null ? 'AND EXISTS (SELECT 1 FROM financial_events WHERE id = ? AND household_id = ?)' : ''
  const eventGuardParams = eventId !== null ? [eventId, householdId] : []
  const fundingIndex = statements.length
  statements.push(
    db
      .prepare(
        `INSERT INTO funding_records (id, household_id, period_id, item_id, amount, source_type,
           source_account_id, source_event_id, occurred_on, note, created_by, created_at, operation_id)
         SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
         WHERE EXISTS (
             SELECT 1 FROM budget_items bi
             JOIN budget_periods bp ON bp.id = bi.period_id AND bp.household_id = bi.household_id
             WHERE bi.id = ? AND bi.household_id = ? AND bp.status <> 'closed'
           )
           ${eventGuard}
           AND ${SYNC_GUARD_SQL}`,
      )
      .bind(
        fundingId,
        householdId,
        periodId,
        item.id,
        input.amount,
        input.sourceType,
        sourceAccountId,
        eventId,
        input.occurredOn,
        input.note ?? null,
        actorUserId,
        now,
        operationId,
        item.id,
        householdId,
        ...eventGuardParams,
        ...guard,
      ),
    db
      .prepare(
        `INSERT INTO audit_events (id, household_id, actor_user_id, action, entity_type, entity_id,
           before_json, after_json, created_at, operation_id)
         SELECT ?, ?, ?, 'funding.create', 'funding_record', ?, NULL, ?, ?, ?
         WHERE EXISTS (SELECT 1 FROM funding_records WHERE id = ? AND household_id = ?)
           AND ${SYNC_GUARD_SQL}`,
      )
      .bind(
        newId(),
        householdId,
        actorUserId,
        fundingId,
        JSON.stringify({
          fundingId,
          itemId: item.id,
          amount: input.amount,
          sourceType: input.sourceType,
          sourceAccountId,
          sourceEventId: eventId,
          occurredOn: input.occurredOn,
          alsoRevise,
          revisedTo,
        }),
        now,
        operationId,
        fundingId,
        householdId,
        ...guard,
      ),
    db
      .prepare(
        `INSERT INTO change_log (household_id, entity_type, entity_id, revision, deleted, changed_at)
         SELECT ?, 'funding_record', ?, 1, 0, ?
         WHERE EXISTS (SELECT 1 FROM funding_records WHERE id = ? AND household_id = ?)
           AND ${SYNC_GUARD_SQL}`,
      )
      .bind(householdId, fundingId, now, fundingId, householdId, ...guard),
  )

  if (alsoRevise) {
    const revisionId = newId()
    statements.push(
      db
        .prepare(
          `INSERT INTO budget_revisions (id, household_id, item_id, before_amount, after_amount, reason,
             created_by, created_at, operation_id)
           SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?
           WHERE EXISTS (SELECT 1 FROM funding_records WHERE id = ? AND household_id = ?)
             AND EXISTS (
               SELECT 1 FROM budget_items bi
               JOIN budget_periods bp ON bp.id = bi.period_id AND bp.household_id = bi.household_id
               WHERE bi.id = ? AND bi.household_id = ? AND bi.revision = ? AND bp.status <> 'closed'
             )
             AND ${SYNC_GUARD_SQL}`,
        )
        .bind(
          revisionId,
          householdId,
          item.id,
          currentBudget,
          revisedTo,
          input.note ?? 'Revisi bersama pendanaan',
          actorUserId,
          now,
          operationId,
          fundingId,
          householdId,
          item.id,
          householdId,
          input.baseRevision ?? item.revision,
          ...guard,
        ),
      db
        .prepare(
          `UPDATE budget_items SET revision = revision + 1, updated_at = ?
           WHERE id = ? AND household_id = ? AND revision = ?
             AND EXISTS (SELECT 1 FROM budget_revisions WHERE id = ? AND household_id = ?)
             AND ${SYNC_GUARD_SQL}`,
        )
        .bind(
          now,
          item.id,
          householdId,
          input.baseRevision ?? item.revision,
          revisionId,
          householdId,
          ...guard,
        ),
      db
        .prepare(
          `INSERT INTO audit_events (id, household_id, actor_user_id, action, entity_type, entity_id,
             before_json, after_json, created_at, operation_id)
           SELECT ?, ?, ?, 'budget_item.revise', 'budget_item', ?, ?, ?, ?, ?
           WHERE EXISTS (SELECT 1 FROM budget_revisions WHERE id = ? AND household_id = ?)
             AND ${SYNC_GUARD_SQL}`,
        )
        .bind(
          newId(),
          householdId,
          actorUserId,
          item.id,
          JSON.stringify({ plannedAmount: item.plannedAmount, currentBudget, revision: item.revision }),
          JSON.stringify({
            revisionId,
            beforeAmount: currentBudget,
            afterAmount: revisedTo,
            reason: input.note ?? 'Revisi bersama pendanaan',
            revision: itemRevision,
            fundingId,
          }),
          now,
          operationId,
          revisionId,
          householdId,
          ...guard,
        ),
      db
        .prepare(
          `INSERT INTO change_log (household_id, entity_type, entity_id, revision, deleted, changed_at)
           SELECT ?, 'budget_item', ?, ?, 0, ?
           WHERE EXISTS (SELECT 1 FROM budget_items WHERE id = ? AND household_id = ? AND revision = ?)
             AND ${SYNC_GUARD_SQL}`,
        )
        .bind(householdId, item.id, itemRevision, now, item.id, householdId, itemRevision, ...guard),
    )
  }

  statements.push(
    db
      .prepare(
        `INSERT INTO sync_operations (household_id, operation_id, user_id, entity_type, entity_id,
           result_revision, response_json, created_at)
         SELECT ?, ?, ?, 'funding_record', ?, ?, ?, ?
         WHERE EXISTS (SELECT 1 FROM funding_records WHERE id = ? AND household_id = ?)
           AND ${SYNC_GUARD_SQL}`,
      )
      .bind(
        householdId,
        operationId,
        actorUserId,
        fundingId,
        itemRevision,
        responseJson,
        now,
        fundingId,
        householdId,
        ...guard,
      ),
  )

  const results = await runBatch(db, statements)
  if (changesAt(results, fundingIndex) === 0) {
    const stored = await replaySyncOperation<FundingCreateResult>(drizzleDb, householdId, operationId)
    if (stored) return stored
    throw conflictError('Funding record could not be created because the item or period changed', {
      itemId: item.id,
    })
  }
  return result
}

// ---------------------------------------------------------------------------
// Monthly review, close, reopen
// ---------------------------------------------------------------------------

export interface ReviewSaveResult {
  periodId: string
  reviewId: string
  revision: number
  acknowledged: boolean
}

export async function saveMonthlyReview(db: D1Database, rawInput: unknown): Promise<ReviewSaveResult> {
  const input = parseInput(saveReviewInputSchema, rawInput, 'monthly review')
  const { householdId, actorUserId, operationId } = input
  const drizzleDb: Db = createDb(db)
  const replay = await replaySyncOperation<ReviewSaveResult>(drizzleDb, householdId, operationId)
  if (replay) return replay

  const period = await getBudgetPeriod(drizzleDb, householdId, input.periodId)
  if (!period) throw validationError('Budget period was not found in this household', { periodId: input.periodId })
  assertPeriodOpen(expectEnum(isPeriodStatus, period.status, 'budget_periods.status'), {
    periodId: period.id,
    month: period.month,
  })

  const existing = await db
    .prepare(
      `SELECT id, checklist_json, note, completeness, revision FROM monthly_reviews
       WHERE household_id = ? AND period_id = ? LIMIT 1`,
    )
    .bind(householdId, period.id)
    .first<{
      id: string
      checklist_json: string
      note: string | null
      completeness: number | null
      revision: number
    }>()
  const workspace = await getBudgetWorkspace(db, {
    householdId,
    month: period.month,
    nowMs: input.now ? Date.parse(input.now) : Date.now(),
  })
  const completeness = workspace.totals.complete ? 1 : 0
  const reviewId = existing?.id ?? newId()
  const newRevision = existing ? existing.revision + 1 : 1
  const now = resolveNow(input.now)
  const existingState = existing ? parseReviewState(existing.checklist_json) : null
  const nextState: ParsedReviewState = {
    checklist: input.checklist,
    remainingTreatment: input.remainingTreatment,
    flaggedAccountIds: input.flaggedAccountIds,
  }
  const checklistJson = serializeReviewState(nextState)
  const note = input.note !== undefined ? input.note : (existing?.note ?? null)
  const result: ReviewSaveResult = {
    periodId: period.id,
    reviewId,
    revision: newRevision,
    acknowledged: input.acknowledge === true,
  }
  const responseJson = serializeResult(result)
  const guard = syncGuardParams(householdId, operationId)
  const statements: D1PreparedStatement[] = []

  if (existing) {
    statements.push(
      db
        .prepare(
          `UPDATE monthly_reviews
           SET checklist_json = ?, note = ?, completeness = ?, updated_at = ?, revision = revision + 1
           WHERE id = ? AND household_id = ? AND revision = ?
             AND EXISTS (SELECT 1 FROM budget_periods WHERE id = ? AND household_id = ? AND status <> 'closed')
             AND ${SYNC_GUARD_SQL}`,
        )
        .bind(
          checklistJson,
          note,
          completeness,
          now,
          reviewId,
          householdId,
          existing.revision,
          period.id,
          householdId,
          ...guard,
        ),
    )
  } else {
    statements.push(
      db
        .prepare(
          `INSERT INTO monthly_reviews (id, household_id, period_id, checklist_json, note, completeness,
             created_by, updated_at, revision)
           SELECT ?, ?, ?, ?, ?, ?, ?, ?, 1
           WHERE NOT EXISTS (SELECT 1 FROM monthly_reviews WHERE period_id = ? AND household_id = ?)
             AND EXISTS (SELECT 1 FROM budget_periods WHERE id = ? AND household_id = ? AND status <> 'closed')
             AND ${SYNC_GUARD_SQL}`,
        )
        .bind(
          reviewId,
          householdId,
          period.id,
          checklistJson,
          note,
          completeness,
          actorUserId,
          now,
          period.id,
          householdId,
          period.id,
          householdId,
          ...guard,
        ),
    )
  }
  if (input.acknowledge === true) {
    statements.push(
      db
        .prepare(
          `INSERT INTO review_acknowledgements (period_id, user_id, review_revision, acknowledged_at)
           SELECT ?, ?, ?, ?
           WHERE EXISTS (SELECT 1 FROM monthly_reviews WHERE id = ? AND household_id = ? AND revision = ?)
           ON CONFLICT(period_id, user_id) DO UPDATE SET
             review_revision = excluded.review_revision,
             acknowledged_at = excluded.acknowledged_at`,
        )
        .bind(period.id, actorUserId, newRevision, now, reviewId, householdId, newRevision),
    )
  }
  statements.push(
    db
      .prepare(
        `INSERT INTO audit_events (id, household_id, actor_user_id, action, entity_type, entity_id,
           before_json, after_json, created_at, operation_id)
         SELECT ?, ?, ?, 'monthly_review.save', 'monthly_review', ?, ?, ?, ?, ?
         WHERE EXISTS (SELECT 1 FROM monthly_reviews WHERE id = ? AND household_id = ? AND revision = ?)
           AND ${SYNC_GUARD_SQL}`,
      )
      .bind(
        newId(),
        householdId,
        actorUserId,
        reviewId,
        existing && existingState
          ? JSON.stringify({
              revision: existing.revision,
              checklist: existingState.checklist,
              remainingTreatment: existingState.remainingTreatment,
              flaggedAccountIds: existingState.flaggedAccountIds,
              note: existing.note,
            })
          : null,
        JSON.stringify({
          month: period.month,
          revision: newRevision,
          checklist: input.checklist,
          remainingTreatment: input.remainingTreatment,
          flaggedAccountIds: input.flaggedAccountIds,
          note,
          completeness,
          acknowledged: input.acknowledge === true,
        }),
        now,
        operationId,
        reviewId,
        householdId,
        newRevision,
        ...guard,
      ),
    db
      .prepare(
        `INSERT INTO sync_operations (household_id, operation_id, user_id, entity_type, entity_id,
           result_revision, response_json, created_at)
         SELECT ?, ?, ?, 'monthly_review', ?, ?, ?, ?
         WHERE EXISTS (SELECT 1 FROM monthly_reviews WHERE id = ? AND household_id = ? AND revision = ?)
           AND ${SYNC_GUARD_SQL}`,
      )
      .bind(
        householdId,
        operationId,
        actorUserId,
        reviewId,
        newRevision,
        responseJson,
        now,
        reviewId,
        householdId,
        newRevision,
        ...guard,
      ),
  )

  const results = await runBatch(db, statements)
  if (changesAt(results, 0) === 0) {
    const stored = await replaySyncOperation<ReviewSaveResult>(drizzleDb, householdId, operationId)
    if (stored) return stored
    throw conflictError('Monthly review could not be saved because it changed on another device', {
      periodId: period.id,
    })
  }
  return result
}

export async function acknowledgeMonthlyReview(
  db: D1Database,
  rawInput: unknown,
): Promise<ReviewAcknowledgeResult> {
  const input = parseInput(acknowledgeReviewInputSchema, rawInput, 'monthly review acknowledge')
  const { householdId, actorUserId, operationId } = input
  const drizzleDb: Db = createDb(db)
  const replay = await replaySyncOperation<ReviewAcknowledgeResult>(drizzleDb, householdId, operationId)
  if (replay) return replay

  const period = await getBudgetPeriod(drizzleDb, householdId, input.periodId)
  if (!period) throw validationError('Budget period was not found in this household', { periodId: input.periodId })

  const existing = await db
    .prepare(
      `SELECT id, revision FROM monthly_reviews WHERE household_id = ? AND period_id = ? LIMIT 1`,
    )
    .bind(householdId, period.id)
    .first<{ id: string; revision: number }>()
  const now = resolveNow(input.now)
  const reviewId = existing?.id ?? newId()
  const reviewRevision = existing?.revision ?? 1
  const result: ReviewAcknowledgeResult = {
    periodId: period.id,
    reviewId,
    reviewRevision,
    acknowledgedAt: now,
    operationId,
  }
  const responseJson = serializeResult(result)
  const guard = syncGuardParams(householdId, operationId)
  const statements: D1PreparedStatement[] = []

  if (!existing) {
    const workspace = await getBudgetWorkspace(db, {
      householdId,
      month: period.month,
      nowMs: input.now ? Date.parse(input.now) : Date.now(),
    })
    const completeness = workspace.totals.complete ? 1 : 0
    const emptyJson = serializeReviewState({
      checklist: [],
      remainingTreatment: 'keep_in_account',
      flaggedAccountIds: [],
    })
    statements.push(
      db
        .prepare(
          `INSERT INTO monthly_reviews (id, household_id, period_id, checklist_json, note, completeness,
             created_by, updated_at, revision)
           SELECT ?, ?, ?, ?, NULL, ?, ?, ?, 1
           WHERE NOT EXISTS (SELECT 1 FROM monthly_reviews WHERE period_id = ? AND household_id = ?)
             AND ${SYNC_GUARD_SQL}`,
        )
        .bind(
          reviewId,
          householdId,
          period.id,
          emptyJson,
          completeness,
          actorUserId,
          now,
          period.id,
          householdId,
          ...guard,
        ),
    )
  }

  statements.push(
    db
      .prepare(
        `INSERT INTO review_acknowledgements (period_id, user_id, review_revision, acknowledged_at)
         SELECT ?, ?, ?, ?
         WHERE EXISTS (SELECT 1 FROM monthly_reviews WHERE id = ? AND household_id = ?)
           AND ${SYNC_GUARD_SQL}
         ON CONFLICT(period_id, user_id) DO UPDATE SET
           review_revision = excluded.review_revision,
           acknowledged_at = excluded.acknowledged_at`,
      )
      .bind(period.id, actorUserId, reviewRevision, now, reviewId, householdId, ...guard),
    db
      .prepare(
        `INSERT INTO audit_events (id, household_id, actor_user_id, action, entity_type, entity_id,
           before_json, after_json, created_at, operation_id)
         SELECT ?, ?, ?, 'monthly_review.acknowledge', 'monthly_review', ?, NULL, ?, ?, ?
         WHERE EXISTS (SELECT 1 FROM monthly_reviews WHERE id = ? AND household_id = ?)
           AND ${SYNC_GUARD_SQL}`,
      )
      .bind(
        newId(),
        householdId,
        actorUserId,
        reviewId,
        JSON.stringify({
          month: period.month,
          periodId: period.id,
          reviewRevision,
          acknowledgedAt: now,
        }),
        now,
        operationId,
        reviewId,
        householdId,
        ...guard,
      ),
    db
      .prepare(
        `INSERT INTO sync_operations (household_id, operation_id, user_id, entity_type, entity_id,
           result_revision, response_json, created_at)
         SELECT ?, ?, ?, 'monthly_review', ?, ?, ?, ?
         WHERE EXISTS (SELECT 1 FROM monthly_reviews WHERE id = ? AND household_id = ?)
           AND ${SYNC_GUARD_SQL}`,
      )
      .bind(
        householdId,
        operationId,
        actorUserId,
        reviewId,
        reviewRevision,
        responseJson,
        now,
        reviewId,
        householdId,
        ...guard,
      ),
  )

  const results = await runBatch(db, statements)
  const ackIndex = existing ? 0 : 1
  if (changesAt(results, ackIndex) === 0) {
    const stored = await replaySyncOperation<ReviewAcknowledgeResult>(drizzleDb, householdId, operationId)
    if (stored) return stored
    throw conflictError('Konfirmasi baca review tidak dapat disimpan karena review berubah', {
      periodId: period.id,
    })
  }
  return result
}

export async function closeBudgetPeriod(
  db: D1Database,
  rawInput: unknown,
): Promise<BudgetPeriodMutationResult> {
  const input = parseInput(closePeriodInputSchema, rawInput, 'period close')
  const { householdId, actorUserId, operationId } = input
  const drizzleDb: Db = createDb(db)
  const replay = await replaySyncOperation<BudgetPeriodMutationResult>(drizzleDb, householdId, operationId)
  if (replay) return replay

  const period = await getBudgetPeriod(drizzleDb, householdId, input.periodId)
  if (!period) throw validationError('Budget period was not found in this household', { periodId: input.periodId })
  if (period.status === 'closed') {
    throw conflictError('Budget period is already closed', { periodId: period.id, status: period.status })
  }
  const workspace = await getBudgetWorkspace(db, {
    householdId,
    month: period.month,
    nowMs: input.now ? Date.parse(input.now) : Date.now(),
  })
  const completeness = {
    complete: workspace.totals.complete,
    unreportedCount: workspace.totals.unreportedCount,
    staleCount: workspace.totals.staleCount,
    needsReviewCount: workspace.totals.needsReviewCount,
  }
  if (!completeness.complete && input.confirmIncomplete !== true) {
    throw new AppError('CONFLICT', 'Period has incomplete data; explicit confirmation is required.', {
      reason: 'INCOMPLETE_DATA',
      completeness,
      periodId: period.id,
      month: period.month,
    })
  }

  const now = resolveNow(input.now)
  const newRevision = period.revision + 1
  const closeCompleteness = completeness.complete ? 'complete' : 'incomplete'
  const result: BudgetPeriodMutationResult = {
    periodId: period.id,
    month: period.month,
    status: 'closed',
    closeCompleteness,
    reopenCount: period.reopenCount,
    revision: newRevision,
    completeness,
  }
  const responseJson = serializeResult(result)
  const guard = syncGuardParams(householdId, operationId)
  const statements: D1PreparedStatement[] = [
    db
      .prepare(
        `UPDATE budget_periods
         SET status = 'closed', closed_at = ?, closed_by = ?, close_completeness = ?,
             revision = revision + 1, updated_at = ?
         WHERE id = ? AND household_id = ? AND revision = ? AND status <> 'closed'
           AND ${SYNC_GUARD_SQL}`,
      )
      .bind(now, actorUserId, closeCompleteness, now, period.id, householdId, period.revision, ...guard),
    db
      .prepare(
        `INSERT INTO audit_events (id, household_id, actor_user_id, action, entity_type, entity_id,
           before_json, after_json, created_at, operation_id)
         SELECT ?, ?, ?, 'budget_period.close', 'budget_period', ?, ?, ?, ?, ?
         WHERE EXISTS (SELECT 1 FROM budget_periods WHERE id = ? AND household_id = ? AND revision = ?)
           AND ${SYNC_GUARD_SQL}`,
      )
      .bind(
        newId(),
        householdId,
        actorUserId,
        period.id,
        JSON.stringify({ status: period.status, revision: period.revision }),
        JSON.stringify({
          month: period.month,
          status: 'closed',
          closeCompleteness,
          completeness,
          confirmIncomplete: input.confirmIncomplete === true,
          reason: input.reason ?? null,
          revision: newRevision,
        }),
        now,
        operationId,
        period.id,
        householdId,
        newRevision,
        ...guard,
      ),
    db
      .prepare(
        `INSERT INTO change_log (household_id, entity_type, entity_id, revision, deleted, changed_at)
         SELECT ?, 'budget_period', ?, ?, 0, ?
         WHERE EXISTS (SELECT 1 FROM budget_periods WHERE id = ? AND household_id = ? AND revision = ?)
           AND ${SYNC_GUARD_SQL}`,
      )
      .bind(householdId, period.id, newRevision, now, period.id, householdId, newRevision, ...guard),
    db
      .prepare(
        `INSERT INTO sync_operations (household_id, operation_id, user_id, entity_type, entity_id,
           result_revision, response_json, created_at)
         SELECT ?, ?, ?, 'budget_period', ?, ?, ?, ?
         WHERE EXISTS (SELECT 1 FROM budget_periods WHERE id = ? AND household_id = ? AND revision = ?)
           AND ${SYNC_GUARD_SQL}`,
      )
      .bind(
        householdId,
        operationId,
        actorUserId,
        period.id,
        newRevision,
        responseJson,
        now,
        period.id,
        householdId,
        newRevision,
        ...guard,
      ),
  ]

  const results = await runBatch(db, statements)
  if (changesAt(results, 0) === 0) {
    const stored = await replaySyncOperation<BudgetPeriodMutationResult>(drizzleDb, householdId, operationId)
    if (stored) return stored
    throw conflictError('Budget period changed on another device before closing', {
      periodId: period.id,
      revision: period.revision,
    })
  }
  return result
}

export async function reopenBudgetPeriod(
  db: D1Database,
  rawInput: unknown,
): Promise<BudgetPeriodMutationResult> {
  const input = parseInput(reopenPeriodInputSchema, rawInput, 'period reopen')
  const { householdId, actorUserId, operationId } = input
  const drizzleDb: Db = createDb(db)
  const replay = await replaySyncOperation<BudgetPeriodMutationResult>(drizzleDb, householdId, operationId)
  if (replay) return replay

  const period = await getBudgetPeriod(drizzleDb, householdId, input.periodId)
  if (!period) throw validationError('Budget period was not found in this household', { periodId: input.periodId })
  if (period.status !== 'closed') {
    throw conflictError('Budget period is not closed', { periodId: period.id, status: period.status })
  }
  const now = resolveNow(input.now)
  const newRevision = period.revision + 1
  const reopenCount = period.reopenCount + 1
  const result: BudgetPeriodMutationResult = {
    periodId: period.id,
    month: period.month,
    status: 'active',
    closeCompleteness: null,
    reopenCount,
    revision: newRevision,
  }
  const responseJson = serializeResult(result)
  const guard = syncGuardParams(householdId, operationId)
  const statements: D1PreparedStatement[] = [
    db
      .prepare(
        `UPDATE budget_periods
         SET status = 'active', closed_at = NULL, closed_by = NULL, close_completeness = NULL,
             reopen_count = reopen_count + 1, revision = revision + 1, updated_at = ?
         WHERE id = ? AND household_id = ? AND revision = ? AND status = 'closed'
           AND ${SYNC_GUARD_SQL}`,
      )
      .bind(now, period.id, householdId, period.revision, ...guard),
    db
      .prepare(
        `INSERT INTO audit_events (id, household_id, actor_user_id, action, entity_type, entity_id,
           before_json, after_json, created_at, operation_id)
         SELECT ?, ?, ?, 'budget_period.reopen', 'budget_period', ?, ?, ?, ?, ?
         WHERE EXISTS (SELECT 1 FROM budget_periods WHERE id = ? AND household_id = ? AND revision = ?)
           AND ${SYNC_GUARD_SQL}`,
      )
      .bind(
        newId(),
        householdId,
        actorUserId,
        period.id,
        JSON.stringify({
          status: period.status,
          closeCompleteness: period.closeCompleteness,
          revision: period.revision,
        }),
        JSON.stringify({
          month: period.month,
          status: 'active',
          reopenCount,
          reason: input.reason ?? null,
          revision: newRevision,
        }),
        now,
        operationId,
        period.id,
        householdId,
        newRevision,
        ...guard,
      ),
    db
      .prepare(
        `INSERT INTO change_log (household_id, entity_type, entity_id, revision, deleted, changed_at)
         SELECT ?, 'budget_period', ?, ?, 0, ?
         WHERE EXISTS (SELECT 1 FROM budget_periods WHERE id = ? AND household_id = ? AND revision = ?)
           AND ${SYNC_GUARD_SQL}`,
      )
      .bind(householdId, period.id, newRevision, now, period.id, householdId, newRevision, ...guard),
    db
      .prepare(
        `INSERT INTO sync_operations (household_id, operation_id, user_id, entity_type, entity_id,
           result_revision, response_json, created_at)
         SELECT ?, ?, ?, 'budget_period', ?, ?, ?, ?
         WHERE EXISTS (SELECT 1 FROM budget_periods WHERE id = ? AND household_id = ? AND revision = ?)
           AND ${SYNC_GUARD_SQL}`,
      )
      .bind(
        householdId,
        operationId,
        actorUserId,
        period.id,
        newRevision,
        responseJson,
        now,
        period.id,
        householdId,
        newRevision,
        ...guard,
      ),
  ]

  const results = await runBatch(db, statements)
  if (changesAt(results, 0) === 0) {
    const stored = await replaySyncOperation<BudgetPeriodMutationResult>(drizzleDb, householdId, operationId)
    if (stored) return stored
    throw conflictError('Budget period changed on another device before reopening', {
      periodId: period.id,
      revision: period.revision,
    })
  }
  return result
}
