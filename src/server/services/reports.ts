/**
 * Summary report service: cumulative total and pocket-balance methods
 * (PRD §10.3-§10.6, §5.3 B, AC-05, AC-06, AC-11, AC-12, AC-13, AC-14, AC-26, AC-27).
 *
 * Each save inserts a new version, supersedes the previous current version,
 * and (for pocket reports on a linked account) applies only the balance
 * adjustment delta to the pocket account in the same atomic batch.
 */
import {
  assertItemAllowsDetailEvent,
  assertReportMethodMatchesMode,
  assertSnapshotNotOlderThanActive,
  type SummaryEventKind,
} from '../../domain/summary'
import {
  isEventKind,
  isEventStatus,
  isItemKind,
  isItemMode,
  isPeriodStatus,
} from '../../domain/types'
import { assertNonNegativeAmount } from '../../domain/money'
import { assertPeriodOpen, isFutureDate } from '../../domain/period'
import { conflictError, negativeRealizationError, periodClosedError, validationError } from '../../domain/errors'
import { planPocketReportApplication } from '../../domain/pocket'
import { saveSummaryReportInputSchema, type SaveSummaryReportInput } from '../../shared/inputs'
import { createDb, type Db } from '../db/client'
import {
  getAccount,
  getBudgetItem,
  getBudgetPeriod,
  getCurrentSummaryReport,
  listFinancialEvents,
} from '../db/queries'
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
import { computePocketInferenceForAccount } from './pocket-inference'

export interface SummaryReportResult {
  reportId: string
  operationId: string
  itemId: string
  periodId: string
  method: 'total' | 'pocket'
  status: 'active'
  revision: number
  reportRevision: number
  reportedTotal: number | null
  reportedRemaining: number | null
  computedRealization: number
  appliedAccountDelta: number
  adjustmentDelta: number
  adjustmentEventId: string | null
  accountId: string | null
  accountBalanceAfter: number | null
  baseReportId: string | null
  supersededReportId: string | null
  conditionDate: string
  note: string | null
  createdAt: string
}

interface ReportState {
  id: string
  revision: number
  method: 'total' | 'pocket'
  status: string
  reportedTotal: number | null
  reportedRemaining: number | null
  computedRealization: number
  appliedAccountDelta: number
  conditionDate: string
  createdAt: string
  createdBy: string
  baseReportId: string | null
}

function serverState(
  itemReportRevision: number,
  current: {
    id: string
    revision: number
    method: string
    status: string
    reportedTotal: number | null
    reportedRemaining: number | null
    computedRealization: number
    appliedAccountDelta: number
    conditionDate: string
    createdAt: string
    createdBy: string
    baseReportId: string | null
  } | null,
): { reportRevision: number; currentReport: ReportState | null } {
  return {
    reportRevision: itemReportRevision,
    currentReport: current
      ? {
          id: current.id,
          revision: current.revision,
          method: current.method as 'total' | 'pocket',
          status: current.status,
          reportedTotal: current.reportedTotal,
          reportedRemaining: current.reportedRemaining,
          computedRealization: current.computedRealization,
          appliedAccountDelta: current.appliedAccountDelta,
          conditionDate: current.conditionDate,
          createdAt: current.createdAt,
          createdBy: current.createdBy,
          baseReportId: current.baseReportId,
        }
      : null,
  }
}

export async function saveSummaryReport(
  db: D1Database,
  rawInput: SaveSummaryReportInput,
): Promise<SummaryReportResult> {
  const input = parseInput(saveSummaryReportInputSchema, rawInput, 'summary report')
  const { householdId, actorUserId, operationId, itemId } = input
  const drizzleDb: Db = createDb(db)

  const replay = await replaySyncOperation<SummaryReportResult>(drizzleDb, householdId, operationId)
  if (replay) return replay

  const item = await getBudgetItem(drizzleDb, householdId, itemId)
  if (!item) {
    throw validationError('Budget item was not found in this household', { itemId })
  }
  const period = await getBudgetPeriod(drizzleDb, householdId, item.periodId)
  if (!period) {
    throw validationError('Budget period for the item was not found', { itemId, periodId: item.periodId })
  }
  const periodStatus = expectEnum(isPeriodStatus, period.status, 'budget_periods.status')
  assertPeriodOpen(periodStatus, { periodId: period.id, month: period.month })
  const itemKind = expectEnum(isItemKind, item.kind, 'budget_items.kind')
  const itemMode = item.mode === null ? null : expectEnum(isItemMode, item.mode, 'budget_items.mode')
  assertReportMethodMatchesMode({
    itemKind,
    mode: itemMode,
    method: input.method,
  })

  const current = await getCurrentSummaryReport(drizzleDb, householdId, itemId)
  const currentState = serverState(item.reportRevision, current)
  if (item.reportRevision !== input.baseRevision) {
    throw conflictError('Summary report revision conflict', { server: currentState })
  }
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

  const note = input.note ?? null
  const newReportRevision = input.baseRevision + 1
  const newReportId = newId()
  const now = resolveNow(input.now)
  const guard = syncGuardParams(householdId, operationId)

  let reportedTotal: number | null = null
  let reportedRemaining: number | null = null
  let computedRealization: number
  let adjustmentDelta: number
  let newAppliedAccountDelta: number
  let accountIdForResult: string | null = null
  let accountBalanceAfter: number | null = null
  let accountRevisionAfter: number | null = null
  let adjustmentEventId: string | null = null
  let adjustmentEntryId: string | null = null

  const periodEvents = await listFinancialEvents(drizzleDb, householdId, {
    periodId: period.id,
    budgetItemId: itemId,
  })

  if (input.method === 'total') {
    reportedTotal = assertNonNegativeAmount(input.reportedTotal, 'reportedTotal')
    computedRealization = reportedTotal
    // AC-14: detail records on the same item/period block a summary total report.
    const detailEvent = periodEvents.find(
      (event) =>
        isEventStatus(event.status) &&
        event.status === 'posted' &&
        (event.kind === 'expense' || event.kind === 'refund' || event.kind === 'goal_use'),
    )
    if (detailEvent) {
      const detailKind: SummaryEventKind = expectEnum(isEventKind, detailEvent.kind, 'financial_events.kind')
      assertItemAllowsDetailEvent({ itemKind, mode: itemMode, eventKind: detailKind })
    }
    newAppliedAccountDelta = 0
    adjustmentDelta = 0
  } else {
    reportedRemaining = assertNonNegativeAmount(input.reportedRemaining, 'reportedRemaining')
    if (item.pocketAccountId === null) {
      throw validationError('Pocket report requires an item linked to a pocket account', { itemId })
    }
    const pocketAccount = await getAccount(drizzleDb, householdId, item.pocketAccountId)
    if (!pocketAccount) {
      throw validationError('Pocket account for the item was not found in this household', {
        itemId,
        accountId: item.pocketAccountId,
      })
    }
    if (pocketAccount.status !== 'active') {
      throw validationError('Pocket account is archived', { accountId: pocketAccount.id })
    }
    accountIdForResult = pocketAccount.id
    accountRevisionAfter = pocketAccount.revision + 1
    const inference = await computePocketInferenceForAccount(drizzleDb, {
      householdId,
      account: pocketAccount,
      conditionDate: input.conditionDate,
      reportedRemaining,
    })
    if (inference.isNegative) {
      throw negativeRealizationError(
        'Pocket inference produced a negative realization; check balances and non-spend movements',
        {
          realization: inference.realization,
          openingBalance: inference.openingBalance,
          totalInflows: inference.totalInflows,
          totalNonSpendOutflows: inference.totalNonSpendOutflows,
          reportedRemaining: inference.reportedRemaining,
        },
      )
    }
    computedRealization = inference.realization
    const plan = planPocketReportApplication({
      previous: current
        ? {
            realization: current.computedRealization,
            appliedAccountDelta: current.appliedAccountDelta,
          }
        : null,
      nextRealization: computedRealization,
    })
    newAppliedAccountDelta = plan.newAppliedAccountDelta
    adjustmentDelta = plan.adjustmentDelta
    accountBalanceAfter = pocketAccount.cachedBalance + adjustmentDelta
    if (adjustmentDelta !== 0) {
      adjustmentEventId = newId()
      adjustmentEntryId = newId()
    }
  }

  const result: SummaryReportResult = {
    reportId: newReportId,
    operationId,
    itemId,
    periodId: period.id,
    method: input.method,
    status: 'active',
    revision: newReportRevision,
    reportRevision: newReportRevision,
    reportedTotal,
    reportedRemaining,
    computedRealization,
    appliedAccountDelta: newAppliedAccountDelta,
    adjustmentDelta,
    adjustmentEventId,
    accountId: accountIdForResult,
    accountBalanceAfter,
    baseReportId: current?.id ?? null,
    supersededReportId: current?.id ?? null,
    conditionDate: input.conditionDate,
    note,
    createdAt: now,
  }
  const responseJson = serializeResult(result)

  const statements: D1PreparedStatement[] = []

  // 1. Insert the new version only if the item is still at baseRevision and the period is open.
  statements.push(
    db
      .prepare(
        `INSERT INTO summary_reports (id, household_id, period_id, item_id, method, reported_total, reported_remaining,
           condition_date, note, status, computed_realization, applied_account_delta, base_report_id, revision,
           created_by, created_at, superseded_at)
         SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, 'superseded', ?, ?, ?, ?, ?, ?, NULL
         WHERE EXISTS (
             SELECT 1 FROM budget_items bi
             JOIN budget_periods bp ON bp.id = bi.period_id AND bp.household_id = bi.household_id
             WHERE bi.id = ? AND bi.household_id = ? AND bi.report_revision = ? AND bp.status <> 'closed'
           )
           AND ${SYNC_GUARD_SQL}
           AND NOT EXISTS (SELECT 1 FROM summary_reports WHERE id = ?)`,
      )
      .bind(
        newReportId,
        householdId,
        period.id,
        itemId,
        input.method,
        reportedTotal,
        reportedRemaining,
        input.conditionDate,
        note,
        computedRealization,
        newAppliedAccountDelta,
        current?.id ?? null,
        newReportRevision,
        actorUserId,
        now,
        itemId,
        householdId,
        input.baseRevision,
        ...guard,
        newReportId,
      ),
  )

  // 2. Supersede the previous current version (the old row is preserved).
  //    This runs before the new version becomes `active` so the partial unique
  //    index (one current report per item) never sees two current rows.
  statements.push(
    db
      .prepare(
        `UPDATE summary_reports SET status = 'superseded', superseded_at = ?
         WHERE household_id = ? AND item_id = ? AND status IN ('active', 'needs_review') AND id <> ?
           AND EXISTS (SELECT 1 FROM summary_reports WHERE id = ? AND household_id = ?)
           AND ${SYNC_GUARD_SQL}`,
      )
      .bind(now, householdId, itemId, newReportId, newReportId, householdId, ...guard),
  )

  // 3. Promote the newly inserted version to active.
  statements.push(
    db
      .prepare(
        `UPDATE summary_reports SET status = 'active'
         WHERE id = ? AND household_id = ? AND status = 'superseded'
           AND ${SYNC_GUARD_SQL}`,
      )
      .bind(newReportId, householdId, ...guard),
  )

  // 4. Advance the item's report revision head.
  statements.push(
    db
      .prepare(
        `UPDATE budget_items SET report_revision = ?, updated_at = ?
         WHERE id = ? AND household_id = ? AND report_revision = ?
           AND EXISTS (SELECT 1 FROM summary_reports WHERE id = ? AND household_id = ? AND status = 'active')
           AND ${SYNC_GUARD_SQL}`,
      )
      .bind(newReportRevision, now, itemId, householdId, input.baseRevision, newReportId, householdId, ...guard),
  )

  // 4. Pocket account adjustment: delta = new net applied effect - previous applied effect.
  if (adjustmentEventId !== null && adjustmentEntryId !== null && accountIdForResult !== null) {
    statements.push(
      db
        .prepare(
          `INSERT INTO financial_events (id, household_id, period_id, kind, occurred_on, description, note,
             budget_item_id, refund_of_event_id, goal_id, status, created_by, created_at, updated_at, revision, operation_id)
           SELECT ?, ?, ?, 'adjustment', ?, ?, ?, NULL, NULL, NULL, 'posted', ?, ?, ?, 1, ?
           WHERE EXISTS (SELECT 1 FROM summary_reports WHERE id = ? AND household_id = ?)
             AND ${SYNC_GUARD_SQL}`,
        )
        .bind(
          adjustmentEventId,
          householdId,
          period.id,
          input.conditionDate,
          'Penyesuaian laporan ringkas kantong',
          note,
          actorUserId,
          now,
          now,
          operationId,
          newReportId,
          householdId,
          ...guard,
        ),
    )
    statements.push(
      db
        .prepare(
          `INSERT INTO event_entries (id, event_id, household_id, account_id, asset_id, liability_id, delta_amount)
           SELECT ?, ?, ?, ?, NULL, NULL, ?
           WHERE EXISTS (SELECT 1 FROM financial_events WHERE id = ? AND household_id = ?)
             AND EXISTS (SELECT 1 FROM summary_reports WHERE id = ? AND household_id = ?)
             AND ${SYNC_GUARD_SQL}`,
        )
        .bind(
          adjustmentEntryId,
          adjustmentEventId,
          householdId,
          accountIdForResult,
          adjustmentDelta,
          adjustmentEventId,
          householdId,
          newReportId,
          householdId,
          ...guard,
        ),
    )
    statements.push(
      db
        .prepare(
          `UPDATE accounts SET cached_balance = cached_balance + ?, revision = revision + 1, updated_at = ?
           WHERE id = ? AND household_id = ?
             AND EXISTS (SELECT 1 FROM summary_reports WHERE id = ? AND household_id = ?)
             AND ${SYNC_GUARD_SQL}`,
        )
        .bind(adjustmentDelta, now, accountIdForResult, householdId, newReportId, householdId, ...guard),
    )
  }

  // 5. Audit + change log for the new report version.
  statements.push(
    db
      .prepare(
        `INSERT INTO audit_events (id, household_id, actor_user_id, action, entity_type, entity_id,
           before_json, after_json, created_at, operation_id)
         SELECT ?, ?, ?, 'summary_report.create', 'summary_report', ?, ?, ?, ?, ?
         WHERE EXISTS (SELECT 1 FROM summary_reports WHERE id = ? AND household_id = ?)
           AND ${SYNC_GUARD_SQL}`,
      )
      .bind(
        newId(),
        householdId,
        actorUserId,
        newReportId,
        current
          ? JSON.stringify({
              reportId: current.id,
              revision: current.revision,
              status: current.status,
              computedRealization: current.computedRealization,
              reportedTotal: current.reportedTotal,
              reportedRemaining: current.reportedRemaining,
              conditionDate: current.conditionDate,
            })
          : null,
        JSON.stringify({
          reportId: newReportId,
          budgetItemId: itemId,
          revision: newReportRevision,
          method: input.method,
          computedRealization,
          reportedTotal,
          reportedRemaining,
          appliedAccountDelta: newAppliedAccountDelta,
          adjustmentDelta,
          adjustmentEventId,
          conditionDate: input.conditionDate,
        }),
        now,
        operationId,
        newReportId,
        householdId,
        ...guard,
      ),
  )
  const reportLogSql = `INSERT INTO change_log (household_id, entity_type, entity_id, revision, deleted, changed_at)
    SELECT ?, ?, ?, ?, 0, ?
    WHERE EXISTS (SELECT 1 FROM summary_reports WHERE id = ? AND household_id = ?)
      AND ${SYNC_GUARD_SQL}`
  statements.push(
    db.prepare(reportLogSql).bind(householdId, 'summary_report', newReportId, newReportRevision, now, newReportId, householdId, ...guard),
    db.prepare(reportLogSql).bind(householdId, 'budget_item', itemId, item.revision, now, newReportId, householdId, ...guard),
  )
  if (current) {
    statements.push(
      db
        .prepare(reportLogSql)
        .bind(householdId, 'summary_report', current.id, current.revision, now, newReportId, householdId, ...guard),
    )
  }
  if (adjustmentEventId !== null && accountIdForResult !== null) {
    statements.push(
      db
        .prepare(reportLogSql)
        .bind(householdId, 'financial_event', adjustmentEventId, 1, now, newReportId, householdId, ...guard),
      db
        .prepare(reportLogSql)
        .bind(
          householdId,
          'account',
          accountIdForResult,
          accountRevisionAfter ?? 0,
          now,
          newReportId,
          householdId,
          ...guard,
        ),
    )
    statements.push(
      db
        .prepare(
          `INSERT INTO audit_events (id, household_id, actor_user_id, action, entity_type, entity_id,
             before_json, after_json, created_at, operation_id)
           SELECT ?, ?, ?, 'account.report_adjustment', 'financial_event', ?, NULL, ?, ?, ?
           WHERE EXISTS (SELECT 1 FROM summary_reports WHERE id = ? AND household_id = ?)
             AND EXISTS (SELECT 1 FROM financial_events WHERE id = ? AND household_id = ?)
             AND ${SYNC_GUARD_SQL}`,
        )
        .bind(
          newId(),
          householdId,
          actorUserId,
          adjustmentEventId,
          JSON.stringify({ accountId: accountIdForResult, adjustmentDelta, reportId: newReportId }),
          now,
          operationId,
          newReportId,
          householdId,
          adjustmentEventId,
          householdId,
          ...guard,
        ),
    )
  }

  // 6. Idempotency record last.
  statements.push(
    db
      .prepare(
        `INSERT INTO sync_operations (household_id, operation_id, user_id, entity_type, entity_id,
           result_revision, response_json, created_at)
         SELECT ?, ?, ?, 'summary_report', ?, ?, ?, ?
         WHERE EXISTS (SELECT 1 FROM summary_reports WHERE id = ? AND household_id = ?)
           AND ${SYNC_GUARD_SQL}`,
      )
      .bind(
        householdId,
        operationId,
        actorUserId,
        newReportId,
        newReportRevision,
        responseJson,
        now,
        newReportId,
        householdId,
        ...guard,
      ),
  )

  const results = await runBatch(db, statements)
  if (changesAt(results, 0) === 0) {
    const stored = await replaySyncOperation<SummaryReportResult>(drizzleDb, householdId, operationId)
    if (stored) return stored
    const freshItem = await getBudgetItem(drizzleDb, householdId, itemId)
    const freshPeriod = await getBudgetPeriod(drizzleDb, householdId, period.id)
    const freshCurrent = await getCurrentSummaryReport(drizzleDb, householdId, itemId)
    if (freshPeriod && freshPeriod.status === 'closed') {
      throw periodClosedError('Period is closed and rejects mutations', { periodId: freshPeriod.id, month: freshPeriod.month })
    }
    throw conflictError('Summary report revision conflict', {
      server: serverState(freshItem?.reportRevision ?? item.reportRevision, freshCurrent),
    })
  }
  return result
}
