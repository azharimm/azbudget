/**
 * Detail ledger events: income, expense, and refund (FR-03, AC-04, AC-14, AC-27).
 *
 * - Future-dated events are stored as `scheduled` and never move balances.
 * - Expense/refund events targeting a budget item require a `detail` item in
 *   the same period; summary items reject detail records (AC-14).
 * - Closed periods reject all mutations.
 * - A posted, backdated movement on a pocket account flags the active pocket
 *   snapshot `needs_review` without rewriting its result (AC-27).
 */
import { assertEventShape, buildExpenseEntry, buildIncomeEntry, buildRefundEntry } from '../../domain/ledger'
import { assertPeriodOpen, monthOfDate, resolveEventStatus } from '../../domain/period'
import { assertItemAllowsDetailEvent } from '../../domain/summary'
import { assertPocketAccountAllowsEvent } from '../../domain/pocket'
import { conflictError, validationError } from '../../domain/errors'
import { AppError } from '../../shared/errors'
import { isEventKind, isEventStatus, isItemKind, isItemMode, isPeriodStatus } from '../../domain/types'
import {
  recordDetailEventInputSchema,
  type DetailEventKind,
  type RecordDetailEventInput,
} from '../../shared/inputs'
import { createDb, type Db } from '../db/client'
import {
  getAccount,
  getBudgetItem,
  getBudgetPeriodByMonth,
  getFinancialEvent,
  listBudgetItems,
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
import { findAffectedPocketReports } from './pocket-review'

export interface DetailEventResult {
  eventId: string
  operationId: string
  kind: DetailEventKind
  status: 'posted' | 'scheduled'
  occurredOn: string
  periodId: string | null
  budgetItemId: string | null
  refundOfEventId: string | null
  amount: number
  accountId: string
  accountBalanceAfter: number | null
  accountRevision: number | null
  revision: 1
  snapshotsMarkedNeedsReview: string[]
  createdAt: string
}

function entryForKind(kind: DetailEventKind, accountId: string, amount: number) {
  switch (kind) {
    case 'income':
      return buildIncomeEntry({ accountId, amount })
    case 'expense':
      return buildExpenseEntry({ accountId, amount })
    case 'refund':
      return buildRefundEntry({ accountId, amount })
  }
}

function deltaForKind(kind: DetailEventKind, amount: number): number {
  return kind === 'expense' ? -amount : amount
}

export async function recordDetailEvent(
  db: D1Database,
  rawInput: RecordDetailEventInput,
): Promise<DetailEventResult> {
  const input = parseInput(recordDetailEventInputSchema, rawInput, 'detail event')
  const { householdId, actorUserId, operationId } = input
  const drizzleDb: Db = createDb(db)

  const replay = await replaySyncOperation<DetailEventResult>(drizzleDb, householdId, operationId)
  if (replay) return replay

  const budgetItemId = input.budgetItemId ?? null
  const refundOfEventId = input.refundOfEventId ?? null
  if (input.kind !== 'refund' && refundOfEventId !== null) {
    throw validationError('Only refund events may reference an original event', { refundOfEventId })
  }
  if (input.kind === 'income' && budgetItemId !== null) {
    throw validationError('Income events do not belong to a spending budget item', { budgetItemId })
  }

  const account = await getAccount(drizzleDb, householdId, input.accountId)
  if (!account) {
    throw validationError('Account was not found in this household', { accountId: input.accountId })
  }
  if (account.status !== 'active') {
    throw validationError('Archived accounts cannot be used for new transactions', {
      accountId: account.id,
      status: account.status,
    })
  }
  if (account.ownerUserId !== null && account.ownerUserId !== actorUserId) {
    throw new AppError('FORBIDDEN', 'Rekening pribadi milik anggota lain tidak dapat digunakan untuk mencatat transaksi.', {
      accountId: account.id,
      ownerUserId: account.ownerUserId,
    })
  }

  const month = monthOfDate(input.occurredOn)
  const period = await getBudgetPeriodByMonth(drizzleDb, householdId, month)
  if (period) {
    const periodStatus = expectEnum(isPeriodStatus, period.status, 'budget_periods.status')
    assertPeriodOpen(periodStatus, { periodId: period.id, month })
  }
  const periodId = period?.id ?? null

  let validatedBudgetItemId: string | null = budgetItemId
  if (budgetItemId !== null) {
    const item = await getBudgetItem(drizzleDb, householdId, budgetItemId)
    if (!item) {
      throw validationError('Budget item was not found in this household', { budgetItemId })
    }
    if (periodId === null || item.periodId !== periodId) {
      throw validationError('Budget item must belong to the same period as the transaction date', {
        budgetItemId,
        occurredOn: input.occurredOn,
      })
    }
    const itemKind = expectEnum(isItemKind, item.kind, 'budget_items.kind')
    const itemMode = item.mode === null ? null : expectEnum(isItemMode, item.mode, 'budget_items.mode')
    assertItemAllowsDetailEvent({
      itemKind,
      mode: itemMode,
      eventKind: input.kind === 'refund' ? 'refund' : 'expense',
    })
  }

  if (refundOfEventId !== null) {
    const source = await getFinancialEvent(drizzleDb, householdId, refundOfEventId)
    if (!source) {
      throw validationError('Original event for the refund was not found in this household', {
        refundOfEventId,
      })
    }
    const sourceKind = expectEnum(isEventKind, source.kind, 'financial_events.kind')
    const sourceStatus = expectEnum(isEventStatus, source.status, 'financial_events.status')
    if ((sourceKind !== 'expense' && sourceKind !== 'goal_use') || sourceStatus !== 'posted') {
      throw validationError('Refund must reference a posted spending event', {
        refundOfEventId,
        sourceKind,
        sourceStatus,
      })
    }
    if (source.budgetItemId !== budgetItemId) {
      throw validationError('Refund must reference an expense for the same budget item', {
        refundOfEventId,
        sourceBudgetItemId: source.budgetItemId,
        budgetItemId,
      })
    }
    if (monthOfDate(source.occurredOn) !== month) {
      throw validationError('Refund must be recorded in the same month as the original expense', {
        refundOfEventId,
        sourceOccurredOn: source.occurredOn,
        occurredOn: input.occurredOn,
      })
    }
    validatedBudgetItemId = source.budgetItemId
  }

  // Pocket isolation: a pocket account linked to a summary_pocket item in this
  // period cannot receive detail spending (expense). Income/refund are inflows.
  if (periodId !== null && input.kind === 'expense') {
    const items = await listBudgetItems(drizzleDb, householdId, periodId)
    const pocketAccountIds = items
      .filter((item) => item.mode === 'summary_pocket' && item.pocketAccountId !== null)
      .map((item) => item.pocketAccountId as string)
    assertPocketAccountAllowsEvent({
      pocketAccountIds,
      accountId: account.id,
      eventKind: 'expense',
    })
  }

  const entry = entryForKind(input.kind, account.id, input.amount)
  assertEventShape(input.kind, [entry])

  const status = resolveEventStatus({ occurredOn: input.occurredOn, today: input.today })
  const isPosted = status === 'posted'
  const affectedSnapshots = isPosted
    ? await findAffectedPocketReports(drizzleDb, householdId, {
        periodId,
        accountIds: [account.id],
        mutationOccurredOn: input.occurredOn,
      })
    : []

  const now = resolveNow(input.now)
  const eventId = newId()
  const entryId = newId()
  const auditId = newId()
  const revisionAfter = isPosted ? account.revision + 1 : null
  const balanceAfter = isPosted ? account.cachedBalance + deltaForKind(input.kind, input.amount) : null
  const description = input.description ?? ''
  const note = input.note ?? null

  const result: DetailEventResult = {
    eventId,
    operationId,
    kind: input.kind,
    status,
    occurredOn: input.occurredOn,
    periodId,
    budgetItemId: validatedBudgetItemId,
    refundOfEventId,
    amount: input.amount,
    accountId: account.id,
    accountBalanceAfter: balanceAfter,
    accountRevision: revisionAfter,
    revision: 1,
    snapshotsMarkedNeedsReview: affectedSnapshots.map((snapshot) => snapshot.reportId),
    createdAt: now,
  }
  const responseJson = serializeResult(result)
  const guard = syncGuardParams(householdId, operationId)

  const statements: D1PreparedStatement[] = []

  statements.push(
    db
      .prepare(
        `INSERT INTO financial_events (id, household_id, period_id, kind, occurred_on, description, note,
           budget_item_id, refund_of_event_id, goal_id, status, created_by, created_at, updated_at, revision, operation_id)
         SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?, ?, 1, ?
         WHERE ${SYNC_GUARD_SQL}
           AND EXISTS (SELECT 1 FROM accounts WHERE id = ? AND household_id = ? AND status = 'active')
           AND NOT EXISTS (
             SELECT 1 FROM budget_periods WHERE household_id = ? AND month = ? AND status = 'closed'
           )`,
      )
      .bind(
        eventId,
        householdId,
        periodId,
        input.kind,
        input.occurredOn,
        description,
        note,
        validatedBudgetItemId,
        refundOfEventId,
        status,
        actorUserId,
        now,
        now,
        operationId,
        ...guard,
        account.id,
        householdId,
        householdId,
        month,
      ),
  )

  statements.push(
    db
      .prepare(
        `INSERT INTO event_entries (id, event_id, household_id, account_id, asset_id, liability_id, delta_amount)
         SELECT ?, ?, ?, ?, NULL, NULL, ?
         WHERE EXISTS (SELECT 1 FROM financial_events WHERE id = ? AND household_id = ?)
           AND ${SYNC_GUARD_SQL}`,
      )
      .bind(entryId, eventId, householdId, account.id, entry.deltaAmount, eventId, householdId, ...guard),
  )

  if (isPosted) {
    statements.push(
      db
        .prepare(
          `UPDATE accounts
           SET cached_balance = cached_balance + ?, revision = revision + 1, updated_at = ?
           WHERE id = ? AND household_id = ? AND status = 'active'
             AND EXISTS (SELECT 1 FROM financial_events WHERE id = ? AND household_id = ?)
             AND ${SYNC_GUARD_SQL}`,
        )
        .bind(
          deltaForKind(input.kind, input.amount),
          now,
          account.id,
          householdId,
          eventId,
          householdId,
          ...guard,
        ),
    )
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
         WHERE EXISTS (SELECT 1 FROM financial_events WHERE id = ? AND household_id = ?)`,
      )
      .bind(
        auditId,
        householdId,
        actorUserId,
        `${input.kind}.create`,
        eventId,
        JSON.stringify({
          eventId,
          kind: input.kind,
          status,
          occurredOn: input.occurredOn,
          amount: input.amount,
          accountId: account.id,
          budgetItemId: validatedBudgetItemId,
          refundOfEventId,
        }),
        now,
        operationId,
        eventId,
        householdId,
      ),
    db
      .prepare(
        `INSERT INTO change_log (household_id, entity_type, entity_id, revision, deleted, changed_at)
         SELECT ?, 'financial_event', ?, 1, 0, ?
         WHERE EXISTS (SELECT 1 FROM financial_events WHERE id = ? AND household_id = ?)`,
      )
      .bind(householdId, eventId, now, eventId, householdId),
  )

  if (isPosted) {
    statements.push(
      db
        .prepare(
          `INSERT INTO change_log (household_id, entity_type, entity_id, revision, deleted, changed_at)
           SELECT ?, 'account', ?, ?, 0, ?
           WHERE EXISTS (SELECT 1 FROM accounts WHERE id = ? AND household_id = ? AND revision = ?)`,
        )
        .bind(householdId, account.id, revisionAfter, now, account.id, householdId, revisionAfter),
    )
  }

  statements.push(
    db
      .prepare(
        `INSERT INTO sync_operations (household_id, operation_id, user_id, entity_type, entity_id,
           result_revision, response_json, created_at)
         SELECT ?, ?, ?, 'financial_event', ?, 1, ?, ?
         WHERE EXISTS (SELECT 1 FROM financial_events WHERE id = ? AND household_id = ?)
           AND ${SYNC_GUARD_SQL}`,
      )
      .bind(householdId, operationId, actorUserId, eventId, responseJson, now, eventId, householdId, ...guard),
  )

  const results = await runBatch(db, statements)
  if (changesAt(results, 0) === 0) {
    const stored = await replaySyncOperation<DetailEventResult>(drizzleDb, householdId, operationId)
    if (stored) return stored
    throw conflictError('Detail event could not be recorded because the account or period changed', {
      accountId: account.id,
      occurredOn: input.occurredOn,
    })
  }
  return result
}
