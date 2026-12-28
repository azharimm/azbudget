/**
 * Phase 3 detail transaction editing, voiding, and balance corrections
 * (FR-03, FR-05, AC-15, AC-27).
 *
 * - Future-dated events become `scheduled` and do not move balances.
 * - Editing or voiding reverses the previous posted entry effect before
 *   applying the new one in a single atomic batch.
 * - A date change touching a closed month is rejected, as is any mutation of
 *   an event whose current month is closed.
 * - Voiding keeps the row and entries for audit history, sets status `void`,
 *   and records before/after snapshots in audit_events.
 */
import { assertEventShape, type LedgerEventKind } from '../../domain/ledger'
import {
  assertDateChangeAllowed,
  assertPeriodOpen,
  monthOfDate,
  resolveEventStatus,
  type PeriodStatusLike,
} from '../../domain/period'
import { assertItemAllowsDetailEvent } from '../../domain/summary'
import { assertPocketAccountAllowsEvent } from '../../domain/pocket'
import { conflictError, periodClosedError, validationError } from '../../domain/errors'
import { isEventKind, isEventStatus, isItemKind, isItemMode, isPeriodStatus } from '../../domain/types'
import {
  deleteEventInputSchema,
  recordAdjustmentInputSchema,
  updateEventInputSchema,
  type EventMutationResult,
} from '../../shared/phase3'
import { createDb, type Db } from '../db/client'
import {
  getAccount,
  getBudgetItem,
  getBudgetPeriodByMonth,
  getFinancialEvent,
  listBudgetItems,
  listEventEntries,
  type AccountRow,
  type FinancialEventRow,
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

const EDITABLE_KINDS = new Set(['income', 'expense', 'refund', 'transfer', 'adjustment'])

interface LoadedEvent {
  event: FinancialEventRow
  entries: Array<{ accountId: string; delta: number }>
}

async function loadEvent(db: Db, householdId: string, eventId: string): Promise<LoadedEvent | null> {
  const event = await getFinancialEvent(db, householdId, eventId)
  if (!event) return null
  const entryRows = await listEventEntries(db, householdId, eventId)
  return {
    event,
    entries: entryRows
      .filter((entry): entry is typeof entry & { accountId: string } => entry.accountId !== null)
      .map((entry) => ({ accountId: entry.accountId, delta: entry.deltaAmount })),
  }
}

function accountDeltas(entries: ReadonlyArray<{ accountId: string; delta: number }>): Map<string, number> {
  const map = new Map<string, number>()
  for (const entry of entries) {
    map.set(entry.accountId, (map.get(entry.accountId) ?? 0) + entry.delta)
  }
  return map
}

function serverEventSnapshot(loaded: LoadedEvent) {
  return {
    eventId: loaded.event.id,
    revision: loaded.event.revision,
    kind: loaded.event.kind,
    status: loaded.event.status,
    occurredOn: loaded.event.occurredOn,
    description: loaded.event.description,
    note: loaded.event.note,
    budgetItemId: loaded.event.budgetItemId,
    refundOfEventId: loaded.event.refundOfEventId,
    entries: loaded.entries,
  }
}

async function requireOpenMonth(
  db: Db,
  householdId: string,
  month: string,
): Promise<{ periodId: string | null; status: PeriodStatusLike }> {
  const period = await getBudgetPeriodByMonth(db, householdId, month)
  if (!period) return { periodId: null, status: 'active' }
  const status = expectEnum(isPeriodStatus, period.status, 'budget_periods.status')
  return { periodId: period.id, status }
}

/**
 * Validates a detail spending/refund target item for the event's period and
 * month. Mirrors recordDetailEvent so edits cannot bypass mode locks.
 */
async function validateDetailTarget(params: {
  db: Db
  householdId: string
  month: string
  periodId: string | null
  kind: 'expense' | 'refund'
  budgetItemId: string | null
}): Promise<void> {
  if (params.budgetItemId === null) return
  const item = await getBudgetItem(params.db, params.householdId, params.budgetItemId)
  if (!item) {
    throw validationError('Budget item was not found in this household', { budgetItemId: params.budgetItemId })
  }
  if (params.periodId === null || item.periodId !== params.periodId) {
    throw validationError('Budget item must belong to the same period as the transaction date', {
      budgetItemId: params.budgetItemId,
      month: params.month,
    })
  }
  const itemKind = expectEnum(isItemKind, item.kind, 'budget_items.kind')
  const itemMode = item.mode === null ? null : expectEnum(isItemMode, item.mode, 'budget_items.mode')
  assertItemAllowsDetailEvent({ itemKind, mode: itemMode, eventKind: params.kind })
}

async function assertExpenseAllowedOnAccount(params: {
  db: Db
  householdId: string
  periodId: string | null
  accountId: string
}): Promise<void> {
  if (params.periodId === null) return
  const items = await listBudgetItems(params.db, params.householdId, params.periodId)
  const pocketAccountIds = items
    .filter((item) => item.mode === 'summary_pocket' && item.pocketAccountId !== null)
    .map((item) => item.pocketAccountId as string)
  assertPocketAccountAllowsEvent({
    pocketAccountIds,
    accountId: params.accountId,
    eventKind: 'expense',
  })
}

async function loadAccountOrThrow(db: Db, householdId: string, accountId: string): Promise<AccountRow> {
  const account = await getAccount(db, householdId, accountId)
  if (!account) {
    throw validationError('Account was not found in this household', { accountId })
  }
  return account
}

function kindAllowsBudgetItem(kind: string): boolean {
  return kind === 'expense' || kind === 'refund'
}

// ---------------------------------------------------------------------------
// Update (PATCH /api/events/:id)
// ---------------------------------------------------------------------------

export async function updateFinancialEvent(
  db: D1Database,
  rawInput: unknown,
): Promise<EventMutationResult> {
  const input = parseInput(updateEventInputSchema, rawInput, 'event update')
  const { householdId, actorUserId, operationId } = input
  const drizzleDb: Db = createDb(db)
  const replay = await replaySyncOperation<EventMutationResult>(drizzleDb, householdId, operationId)
  if (replay) return replay

  const loaded = await loadEvent(drizzleDb, householdId, input.eventId)
  if (!loaded) throw validationError('Transaction was not found in this household', { eventId: input.eventId })
  const { event, entries: oldEntries } = loaded
  const kind = expectEnum(isEventKind, event.kind, 'financial_events.kind')
  const oldStatus = expectEnum(isEventStatus, event.status, 'financial_events.status')
  if (!EDITABLE_KINDS.has(kind)) {
    throw validationError('This transaction type cannot be edited in the MVP', { eventId: event.id, kind })
  }
  if (oldStatus === 'void') {
    throw validationError('Transaksi yang sudah dihapus tidak dapat diubah', { eventId: event.id })
  }
  if (event.revision !== input.baseRevision) {
    throw conflictError('Transaction revision conflict', { server: serverEventSnapshot(loaded) })
  }

  const oldMonth = monthOfDate(event.occurredOn)
  const newOccurredOn = input.occurredOn ?? event.occurredOn
  const newMonth = monthOfDate(newOccurredOn)
  const oldMonthInfo = await requireOpenMonth(drizzleDb, householdId, oldMonth)
  const newMonthInfo = newMonth === oldMonth ? oldMonthInfo : await requireOpenMonth(drizzleDb, householdId, newMonth)
  const statusByMonth: Record<string, PeriodStatusLike | undefined> = {
    [oldMonth]: oldMonthInfo.status,
    [newMonth]: newMonthInfo.status,
  }
  assertPeriodOpen(oldMonthInfo.status, { month: oldMonth })
  if (newMonth !== oldMonth) {
    assertDateChangeAllowed({ fromDate: event.occurredOn, toDate: newOccurredOn, statusByMonth })
  } else {
    assertPeriodOpen(newMonthInfo.status, { month: newMonth })
  }
  const newPeriodId = newMonthInfo.periodId

  const description = input.description !== undefined ? input.description : event.description
  const note = input.note !== undefined ? input.note : event.note
  let budgetItemId = input.budgetItemId !== undefined ? input.budgetItemId : event.budgetItemId
  const refundOfEventId = input.refundOfEventId !== undefined ? input.refundOfEventId : event.refundOfEventId

  const oldAmount = Math.abs(oldEntries.reduce((sum, entry) => sum + entry.delta, 0)) || 1
  const amount = input.amount ?? oldAmount
  let newEntries: Array<{ id: string; accountId: string; delta: number }>

  if (kind === 'transfer') {
    if (budgetItemId !== null) {
      throw validationError('Transfer events do not belong to a budget item', { budgetItemId })
    }
    if (refundOfEventId !== null) {
      throw validationError('Only refund events may reference an original event', { refundOfEventId })
    }
    const oldFrom = oldEntries.find((entry) => entry.delta < 0)?.accountId ?? null
    const oldTo = oldEntries.find((entry) => entry.delta > 0)?.accountId ?? null
    const fromAccountId = input.fromAccountId ?? oldFrom
    const toAccountId = input.toAccountId ?? oldTo
    if (!fromAccountId || !toAccountId) {
      throw validationError('Transfer requires both source and destination accounts', { eventId: event.id })
    }
    if (fromAccountId === toAccountId) {
      throw validationError('Transfer source and destination accounts must differ', {
        fromAccountId,
        toAccountId,
      })
    }
    const [fromAccount, toAccount] = await Promise.all([
      loadAccountOrThrow(drizzleDb, householdId, fromAccountId),
      loadAccountOrThrow(drizzleDb, householdId, toAccountId),
    ])
    if (fromAccount.status !== 'active' || toAccount.status !== 'active') {
      throw validationError('Archived accounts cannot be used for transfers', { fromAccountId, toAccountId })
    }
    newEntries = [
      { id: newId(), accountId: fromAccountId, delta: -amount },
      { id: newId(), accountId: toAccountId, delta: amount },
    ]
    assertEventShape('transfer', newEntries.map((entry) => ({ accountId: entry.accountId, deltaAmount: entry.delta })))
  } else if (kind === 'adjustment') {
    if (budgetItemId !== null) {
      throw validationError('Adjustment events do not belong to a budget item', { budgetItemId })
    }
    if (refundOfEventId !== null) {
      throw validationError('Only refund events may reference an original event', { refundOfEventId })
    }
    const oldEntry = oldEntries[0]
    if (!oldEntry) {
      throw validationError('Adjustment entry is missing', { eventId: event.id })
    }
    const accountId = input.accountId ?? oldEntry.accountId
    const account = await loadAccountOrThrow(drizzleDb, householdId, accountId)
    if (account.status !== 'active') {
      throw validationError('Archived accounts cannot receive new corrections', { accountId })
    }
    if (amount !== oldAmount && amount < 1) {
      throw validationError('Nominal koreksi tidak valid', { amount })
    }
    const signedDelta = oldEntry.delta < 0 ? -amount : amount
    newEntries = [{ id: newId(), accountId, delta: signedDelta }]
    assertEventShape('adjustment', newEntries.map((entry) => ({ accountId: entry.accountId, deltaAmount: entry.delta })))
  } else {
    // income / expense / refund
    const accountId = input.accountId ?? oldEntries[0]?.accountId ?? null
    if (!accountId) {
      throw validationError('Transaction is missing its account', { eventId: event.id })
    }
    const account = await loadAccountOrThrow(drizzleDb, householdId, accountId)
    if (account.status !== 'active') {
      throw validationError('Archived accounts cannot be used for new transactions', { accountId })
    }
    if (kind === 'income') {
      if (budgetItemId !== null) {
        throw validationError('Income events do not belong to a spending budget item', { budgetItemId })
      }
      if (refundOfEventId !== null) {
        throw validationError('Only refund events may reference an original event', { refundOfEventId })
      }
    } else {
      if (input.fromAccountId !== undefined || input.toAccountId !== undefined) {
        throw validationError('Only transfers may set source and destination accounts', { eventId: event.id })
      }
      if (kind === 'expense' && refundOfEventId !== null) {
        throw validationError('Only refund events may reference an original event', { refundOfEventId })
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
        if (source.id === event.id) {
          throw validationError('Refund cannot reference itself', { refundOfEventId })
        }
        if (source.budgetItemId !== budgetItemId) {
          if (input.budgetItemId === undefined) {
            budgetItemId = source.budgetItemId
          } else {
            throw validationError('Refund must reference an expense for the same budget item', {
              refundOfEventId,
              sourceBudgetItemId: source.budgetItemId,
              budgetItemId,
            })
          }
        }
        if (monthOfDate(source.occurredOn) !== newMonth) {
          throw validationError('Refund must be recorded in the same month as the original expense', {
            refundOfEventId,
            sourceOccurredOn: source.occurredOn,
            occurredOn: newOccurredOn,
          })
        }
      }
      if (budgetItemId !== null && !kindAllowsBudgetItem(kind)) {
        throw validationError('This transaction type cannot target a budget item', { budgetItemId })
      }
      await validateDetailTarget({
        db: drizzleDb,
        householdId,
        month: newMonth,
        periodId: newPeriodId,
        kind: kind === 'refund' ? 'refund' : 'expense',
        budgetItemId,
      })
      if (kind === 'expense') {
        await assertExpenseAllowedOnAccount({
          db: drizzleDb,
          householdId,
          periodId: newPeriodId,
          accountId,
        })
      }
    }
    const delta = kind === 'expense' ? -amount : amount
    newEntries = [{ id: newId(), accountId, delta }]
    assertEventShape(kind as LedgerEventKind, newEntries.map((entry) => ({ accountId: entry.accountId, deltaAmount: entry.delta })))
  }

  const newStatus = resolveEventStatus({ occurredOn: newOccurredOn, today: input.today })
  const oldPosted = oldStatus === 'posted'
  const newPosted = newStatus === 'posted'
  const oldDeltas = oldPosted
    ? accountDeltas(oldEntries)
    : new Map<string, number>()
  const newDeltas = newPosted ? accountDeltas(newEntries) : new Map<string, number>()
  const touchedAccountIds = Array.from(new Set([...oldDeltas.keys(), ...newDeltas.keys()]))
  const touchedAccounts: Array<{
    account: AccountRow
    oldDelta: number
    newDelta: number
    balanceDelta: number
  }> = []
  for (const accountId of touchedAccountIds) {
    const account = await loadAccountOrThrow(drizzleDb, householdId, accountId)
    const oldDelta = oldDeltas.get(accountId) ?? 0
    const newDelta = newDeltas.get(accountId) ?? 0
    touchedAccounts.push({ account, oldDelta, newDelta, balanceDelta: newDelta - oldDelta })
  }

  const minDate = event.occurredOn < newOccurredOn ? event.occurredOn : newOccurredOn
  const snapshotsByReport = new Map<
    string,
    { reportId: string; itemId: string; conditionDate: string }
  >()
  const oldPeriodId = oldMonthInfo.periodId
  const oldAccountIds = Array.from(oldDeltas.keys())
  if (oldPeriodId !== null && oldAccountIds.length > 0) {
    for (const snapshot of await findAffectedPocketReports(drizzleDb, householdId, {
      periodId: oldPeriodId,
      accountIds: oldAccountIds,
      mutationOccurredOn: minDate,
    })) {
      snapshotsByReport.set(snapshot.reportId, snapshot)
    }
  }
  const newAccountIds = Array.from(newDeltas.keys())
  if (newPeriodId !== null && newPeriodId !== oldPeriodId && newAccountIds.length > 0) {
    for (const snapshot of await findAffectedPocketReports(drizzleDb, householdId, {
      periodId: newPeriodId,
      accountIds: newAccountIds,
      mutationOccurredOn: minDate,
    })) {
      snapshotsByReport.set(snapshot.reportId, snapshot)
    }
  }
  const affectedSnapshots = Array.from(snapshotsByReport.values())
  const markedReportIds = affectedSnapshots.map((snapshot) => snapshot.reportId)

  const now = resolveNow(input.now)
  const newRevision = event.revision + 1
  const accountBalances = touchedAccounts
    .map((entry) => ({
      accountId: entry.account.id,
      balanceAfter: newPosted ? entry.account.cachedBalance + entry.balanceDelta : null,
    }))
    .filter((entry) => entry.balanceAfter !== null)

  const result: EventMutationResult = {
    eventId: event.id,
    operationId,
    kind,
    status: newStatus,
    occurredOn: newOccurredOn,
    periodId: newPeriodId,
    budgetItemId,
    amount,
    revision: newRevision,
    accountBalances,
    snapshotsMarkedNeedsReview: markedReportIds,
    createdAt: event.createdAt,
  }
  const responseJson = serializeResult(result)
  const guard = syncGuardParams(householdId, operationId)
  const eventAtRevisionSql = 'EXISTS (SELECT 1 FROM financial_events WHERE id = ? AND household_id = ? AND revision = ?)'
  const eventAtRevisionParams = [event.id, householdId, newRevision]
  const statements: D1PreparedStatement[] = []

  statements.push(
    db
      .prepare(
        `UPDATE financial_events
         SET period_id = ?, occurred_on = ?, description = ?, note = ?, budget_item_id = ?,
             refund_of_event_id = ?, status = ?, updated_at = ?, revision = revision + 1
         WHERE id = ? AND household_id = ? AND revision = ? AND status <> 'void'
           AND NOT EXISTS (
             SELECT 1 FROM budget_periods
             WHERE household_id = ? AND month IN (?, ?) AND status = 'closed'
           )
           AND ${SYNC_GUARD_SQL}`,
      )
      .bind(
        newPeriodId,
        newOccurredOn,
        description,
        note,
        budgetItemId,
        refundOfEventId,
        newStatus,
        now,
        event.id,
        householdId,
        input.baseRevision,
        householdId,
        oldMonth,
        newMonth,
        ...guard,
      ),
  )

  statements.push(
    db
      .prepare(
        `DELETE FROM event_entries
         WHERE event_id = ? AND household_id = ?
           AND ${eventAtRevisionSql}
           AND ${SYNC_GUARD_SQL}`,
      )
      .bind(event.id, householdId, ...eventAtRevisionParams, ...guard),
  )
  for (const entry of newEntries) {
    statements.push(
      db
        .prepare(
          `INSERT INTO event_entries (id, event_id, household_id, account_id, asset_id, liability_id, delta_amount)
           SELECT ?, ?, ?, ?, NULL, NULL, ?
           WHERE ${eventAtRevisionSql}
             AND ${SYNC_GUARD_SQL}`,
        )
        .bind(entry.id, event.id, householdId, entry.accountId, entry.delta, ...eventAtRevisionParams, ...guard),
    )
  }
  for (const touched of touchedAccounts) {
    if (touched.balanceDelta === 0) continue
    statements.push(
      db
        .prepare(
          `UPDATE accounts SET cached_balance = cached_balance + ?, revision = revision + 1, updated_at = ?
           WHERE id = ? AND household_id = ?
             AND ${eventAtRevisionSql}
             AND ${SYNC_GUARD_SQL}`,
        )
        .bind(touched.balanceDelta, now, touched.account.id, householdId, ...eventAtRevisionParams, ...guard),
    )
  }
  for (const snapshot of affectedSnapshots) {
    statements.push(
      db
        .prepare(
          `UPDATE summary_reports SET status = 'needs_review'
           WHERE id = ? AND household_id = ? AND status = 'active' AND condition_date > ?
             AND ${eventAtRevisionSql}
             AND ${SYNC_GUARD_SQL}`,
        )
        .bind(snapshot.reportId, householdId, minDate, ...eventAtRevisionParams, ...guard),
      db
        .prepare(
          `INSERT INTO change_log (household_id, entity_type, entity_id, revision, deleted, changed_at)
           SELECT ?, 'summary_report', ?, (SELECT revision FROM summary_reports WHERE id = ? AND household_id = ?), 0, ?
           WHERE EXISTS (SELECT 1 FROM summary_reports WHERE id = ? AND household_id = ? AND status = 'needs_review')
             AND ${eventAtRevisionSql}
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
          ...eventAtRevisionParams,
          ...guard,
        ),
      db
        .prepare(
          `INSERT INTO audit_events (id, household_id, actor_user_id, action, entity_type, entity_id,
             before_json, after_json, created_at, operation_id)
           SELECT ?, ?, ?, 'summary_report.needs_review', 'summary_report', ?, ?, ?, ?, ?
           WHERE EXISTS (SELECT 1 FROM summary_reports WHERE id = ? AND household_id = ? AND status = 'needs_review')
             AND ${eventAtRevisionSql}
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
            mutationEventId: event.id,
            occurredOn: minDate,
          }),
          now,
          operationId,
          snapshot.reportId,
          householdId,
          ...eventAtRevisionParams,
          ...guard,
        ),
    )
  }

  statements.push(
    db
      .prepare(
        `INSERT INTO audit_events (id, household_id, actor_user_id, action, entity_type, entity_id,
           before_json, after_json, created_at, operation_id)
         SELECT ?, ?, ?, 'financial_event.update', 'financial_event', ?, ?, ?, ?, ?
         WHERE ${eventAtRevisionSql}
           AND ${SYNC_GUARD_SQL}`,
      )
      .bind(
        newId(),
        householdId,
        actorUserId,
        event.id,
        JSON.stringify({
          kind,
          status: oldStatus,
          occurredOn: event.occurredOn,
          description: event.description,
          note: event.note,
          budgetItemId: event.budgetItemId,
          refundOfEventId: event.refundOfEventId,
          entries: oldEntries,
          revision: event.revision,
        }),
        JSON.stringify({
          kind,
          status: newStatus,
          occurredOn: newOccurredOn,
          description,
          note,
          budgetItemId,
          refundOfEventId,
          entries: newEntries.map((entry) => ({ accountId: entry.accountId, delta: entry.delta })),
          revision: newRevision,
        }),
        now,
        operationId,
        ...eventAtRevisionParams,
        ...guard,
      ),
    db
      .prepare(
        `INSERT INTO change_log (household_id, entity_type, entity_id, revision, deleted, changed_at)
         SELECT ?, 'financial_event', ?, ?, 0, ?
         WHERE ${eventAtRevisionSql}
           AND ${SYNC_GUARD_SQL}`,
      )
      .bind(householdId, event.id, newRevision, now, ...eventAtRevisionParams, ...guard),
  )
  for (const touched of touchedAccounts) {
    if (touched.balanceDelta === 0) continue
    const accountRevisionAfter = touched.account.revision + 1
    statements.push(
      db
        .prepare(
          `INSERT INTO change_log (household_id, entity_type, entity_id, revision, deleted, changed_at)
           SELECT ?, 'account', ?, ?, 0, ?
           WHERE EXISTS (SELECT 1 FROM accounts WHERE id = ? AND household_id = ? AND revision = ?)
             AND ${eventAtRevisionSql}
             AND ${SYNC_GUARD_SQL}`,
        )
        .bind(
          householdId,
          touched.account.id,
          accountRevisionAfter,
          now,
          touched.account.id,
          householdId,
          accountRevisionAfter,
          ...eventAtRevisionParams,
          ...guard,
        ),
    )
  }
  statements.push(
    db
      .prepare(
        `INSERT INTO sync_operations (household_id, operation_id, user_id, entity_type, entity_id,
           result_revision, response_json, created_at)
         SELECT ?, ?, ?, 'financial_event', ?, ?, ?, ?
         WHERE ${eventAtRevisionSql}
           AND ${SYNC_GUARD_SQL}`,
      )
      .bind(
        householdId,
        operationId,
        actorUserId,
        event.id,
        newRevision,
        responseJson,
        now,
        ...eventAtRevisionParams,
        ...guard,
      ),
  )

  const results = await runBatch(db, statements)
  if (changesAt(results, 0) === 0) {
    const stored = await replaySyncOperation<EventMutationResult>(drizzleDb, householdId, operationId)
    if (stored) return stored
    const fresh = await loadEvent(drizzleDb, householdId, event.id)
    if (fresh && fresh.event.status !== 'void' && fresh.event.revision === input.baseRevision) {
      throw periodClosedError('Period is closed and rejects mutations', { eventId: event.id })
    }
    throw conflictError('Transaction revision conflict', {
      server: fresh ? serverEventSnapshot(fresh) : null,
    })
  }
  return result
}

// ---------------------------------------------------------------------------
// Delete = void with audit and balance reversal (DELETE /api/events/:id)
// ---------------------------------------------------------------------------

export async function deleteFinancialEvent(
  db: D1Database,
  rawInput: unknown,
): Promise<EventMutationResult> {
  const input = parseInput(deleteEventInputSchema, rawInput, 'event delete')
  const { householdId, actorUserId, operationId } = input
  const drizzleDb: Db = createDb(db)
  const replay = await replaySyncOperation<EventMutationResult>(drizzleDb, householdId, operationId)
  if (replay) return replay

  const loaded = await loadEvent(drizzleDb, householdId, input.eventId)
  if (!loaded) throw validationError('Transaction was not found in this household', { eventId: input.eventId })
  const { event, entries: oldEntries } = loaded
  const kind = expectEnum(isEventKind, event.kind, 'financial_events.kind')
  const oldStatus = expectEnum(isEventStatus, event.status, 'financial_events.status')
  if (!EDITABLE_KINDS.has(kind)) {
    throw validationError('This transaction type cannot be deleted in the MVP', { eventId: event.id, kind })
  }
  if (oldStatus === 'void') {
    throw validationError('Transaksi sudah dibatalkan', { eventId: event.id })
  }
  if (event.revision !== input.baseRevision) {
    throw conflictError('Transaction revision conflict', { server: serverEventSnapshot(loaded) })
  }

  const month = monthOfDate(event.occurredOn)
  const monthInfo = await requireOpenMonth(drizzleDb, householdId, month)
  assertPeriodOpen(monthInfo.status, { month, eventId: event.id, periodId: monthInfo.periodId })

  const fundingRef = await db
    .prepare(
      `SELECT id FROM funding_records WHERE household_id = ? AND source_event_id = ? LIMIT 1`,
    )
    .bind(householdId, event.id)
    .first<{ id: string }>()
  if (fundingRef) {
    throw validationError(
      'Transaksi ini menjadi referensi pendanaan dan tidak dapat dihapus. Ubah nominal atau tanggalnya bila perlu.',
      { eventId: event.id, fundingId: fundingRef.id },
    )
  }

  const oldPosted = oldStatus === 'posted'
  const oldDeltas = oldPosted ? accountDeltas(oldEntries) : new Map<string, number>()
  const accountIds = Array.from(oldDeltas.keys())
  const touchedAccounts: Array<{ account: AccountRow; reversal: number }> = []
  for (const accountId of accountIds) {
    const account = await loadAccountOrThrow(drizzleDb, householdId, accountId)
    const oldDelta = oldDeltas.get(accountId) ?? 0
    touchedAccounts.push({ account, reversal: -oldDelta })
  }

  const affectedSnapshots =
    oldPosted && monthInfo.periodId !== null && accountIds.length > 0
      ? await findAffectedPocketReports(drizzleDb, householdId, {
          periodId: monthInfo.periodId,
          accountIds,
          mutationOccurredOn: event.occurredOn,
        })
      : []
  const markedReportIds = affectedSnapshots.map((snapshot) => snapshot.reportId)

  const now = resolveNow(input.now)
  const newRevision = event.revision + 1
  const result: EventMutationResult = {
    eventId: event.id,
    operationId,
    kind,
    status: 'void',
    occurredOn: event.occurredOn,
    periodId: event.periodId,
    budgetItemId: event.budgetItemId,
    amount: Math.abs(oldEntries.reduce((sum, entry) => sum + entry.delta, 0)),
    revision: newRevision,
    accountBalances: touchedAccounts.map((touched) => ({
      accountId: touched.account.id,
      balanceAfter: touched.account.cachedBalance + touched.reversal,
    })),
    snapshotsMarkedNeedsReview: markedReportIds,
    createdAt: event.createdAt,
    deleted: true,
  }
  const responseJson = serializeResult(result)
  const guard = syncGuardParams(householdId, operationId)
  const voidedAtRevisionSql = `EXISTS (SELECT 1 FROM financial_events WHERE id = ? AND household_id = ? AND revision = ? AND status = 'void')`
  const voidedAtRevisionParams = [event.id, householdId, newRevision]
  const statements: D1PreparedStatement[] = [
    db
      .prepare(
        `UPDATE financial_events
         SET status = 'void', updated_at = ?, revision = revision + 1
         WHERE id = ? AND household_id = ? AND revision = ? AND status <> 'void'
           AND NOT EXISTS (
             SELECT 1 FROM budget_periods WHERE household_id = ? AND month = ? AND status = 'closed'
           )
           AND ${SYNC_GUARD_SQL}`,
      )
      .bind(
        now,
        event.id,
        householdId,
        input.baseRevision,
        householdId,
        month,
        ...guard,
      ),
  ]

  for (const touched of touchedAccounts) {
    if (touched.reversal === 0) continue
    statements.push(
      db
        .prepare(
          `UPDATE accounts SET cached_balance = cached_balance + ?, revision = revision + 1, updated_at = ?
           WHERE id = ? AND household_id = ?
             AND ${voidedAtRevisionSql}
             AND ${SYNC_GUARD_SQL}`,
        )
        .bind(touched.reversal, now, touched.account.id, householdId, ...voidedAtRevisionParams, ...guard),
    )
  }
  for (const snapshot of affectedSnapshots) {
    statements.push(
      db
        .prepare(
          `UPDATE summary_reports SET status = 'needs_review'
           WHERE id = ? AND household_id = ? AND status = 'active' AND condition_date > ?
             AND ${voidedAtRevisionSql}
             AND ${SYNC_GUARD_SQL}`,
        )
        .bind(snapshot.reportId, householdId, event.occurredOn, ...voidedAtRevisionParams, ...guard),
      db
        .prepare(
          `INSERT INTO change_log (household_id, entity_type, entity_id, revision, deleted, changed_at)
           SELECT ?, 'summary_report', ?, (SELECT revision FROM summary_reports WHERE id = ? AND household_id = ?), 0, ?
           WHERE EXISTS (SELECT 1 FROM summary_reports WHERE id = ? AND household_id = ? AND status = 'needs_review')
             AND ${voidedAtRevisionSql}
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
          ...voidedAtRevisionParams,
          ...guard,
        ),
      db
        .prepare(
          `INSERT INTO audit_events (id, household_id, actor_user_id, action, entity_type, entity_id,
             before_json, after_json, created_at, operation_id)
           SELECT ?, ?, ?, 'summary_report.needs_review', 'summary_report', ?, ?, ?, ?, ?
           WHERE EXISTS (SELECT 1 FROM summary_reports WHERE id = ? AND household_id = ? AND status = 'needs_review')
             AND ${voidedAtRevisionSql}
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
            mutationEventId: event.id,
            occurredOn: event.occurredOn,
          }),
          now,
          operationId,
          snapshot.reportId,
          householdId,
          ...voidedAtRevisionParams,
          ...guard,
        ),
    )
  }

  statements.push(
    db
      .prepare(
        `INSERT INTO audit_events (id, household_id, actor_user_id, action, entity_type, entity_id,
           before_json, after_json, created_at, operation_id)
         SELECT ?, ?, ?, 'financial_event.delete', 'financial_event', ?, ?, ?, ?, ?
         WHERE ${voidedAtRevisionSql}
           AND ${SYNC_GUARD_SQL}`,
      )
      .bind(
        newId(),
        householdId,
        actorUserId,
        event.id,
        JSON.stringify({
          kind,
          status: oldStatus,
          occurredOn: event.occurredOn,
          description: event.description,
          note: event.note,
          budgetItemId: event.budgetItemId,
          refundOfEventId: event.refundOfEventId,
          entries: oldEntries,
          revision: event.revision,
        }),
        JSON.stringify({
          status: 'void',
          reason: input.reason ?? null,
          reversal: touchedAccounts.map((touched) => ({
            accountId: touched.account.id,
            delta: touched.reversal,
          })),
          revision: newRevision,
        }),
        now,
        operationId,
        ...voidedAtRevisionParams,
        ...guard,
      ),
    db
      .prepare(
        `INSERT INTO change_log (household_id, entity_type, entity_id, revision, deleted, changed_at)
         SELECT ?, 'financial_event', ?, ?, 1, ?
         WHERE ${voidedAtRevisionSql}
           AND ${SYNC_GUARD_SQL}`,
      )
      .bind(householdId, event.id, newRevision, now, ...voidedAtRevisionParams, ...guard),
  )
  for (const touched of touchedAccounts) {
    if (touched.reversal === 0) continue
    const accountRevisionAfter = touched.account.revision + 1
    statements.push(
      db
        .prepare(
          `INSERT INTO change_log (household_id, entity_type, entity_id, revision, deleted, changed_at)
           SELECT ?, 'account', ?, ?, 0, ?
           WHERE EXISTS (SELECT 1 FROM accounts WHERE id = ? AND household_id = ? AND revision = ?)
             AND ${voidedAtRevisionSql}
             AND ${SYNC_GUARD_SQL}`,
        )
        .bind(
          householdId,
          touched.account.id,
          accountRevisionAfter,
          now,
          touched.account.id,
          householdId,
          accountRevisionAfter,
          ...voidedAtRevisionParams,
          ...guard,
        ),
    )
  }
  statements.push(
    db
      .prepare(
        `INSERT INTO sync_operations (household_id, operation_id, user_id, entity_type, entity_id,
           result_revision, response_json, created_at)
         SELECT ?, ?, ?, 'financial_event', ?, ?, ?, ?
         WHERE ${voidedAtRevisionSql}
           AND ${SYNC_GUARD_SQL}`,
      )
      .bind(
        householdId,
        operationId,
        actorUserId,
        event.id,
        newRevision,
        responseJson,
        now,
        ...voidedAtRevisionParams,
        ...guard,
      ),
  )

  const results = await runBatch(db, statements)
  if (changesAt(results, 0) === 0) {
    const stored = await replaySyncOperation<EventMutationResult>(drizzleDb, householdId, operationId)
    if (stored) return stored
    const fresh = await loadEvent(drizzleDb, householdId, event.id)
    throw conflictError('Transaction could not be voided because it changed or the period closed', {
      server: fresh ? serverEventSnapshot(fresh) : null,
    })
  }
  return result
}

// ---------------------------------------------------------------------------
// Manual balance correction (kind = adjustment, linked reconciliation row)
// ---------------------------------------------------------------------------

export async function recordAccountAdjustment(
  db: D1Database,
  rawInput: unknown,
): Promise<EventMutationResult> {
  const input = parseInput(recordAdjustmentInputSchema, rawInput, 'account adjustment')
  const { householdId, actorUserId, operationId } = input
  const drizzleDb: Db = createDb(db)
  const replay = await replaySyncOperation<EventMutationResult>(drizzleDb, householdId, operationId)
  if (replay) return replay

  const account = await getAccount(drizzleDb, householdId, input.accountId)
  if (!account) {
    throw validationError('Account was not found in this household', { accountId: input.accountId })
  }
  if (account.status !== 'active') {
    throw validationError('Archived accounts cannot be corrected', { accountId: account.id })
  }

  const month = monthOfDate(input.occurredOn)
  const monthInfo = await requireOpenMonth(drizzleDb, householdId, month)
  assertPeriodOpen(monthInfo.status, { month, periodId: monthInfo.periodId })

  const status = resolveEventStatus({ occurredOn: input.occurredOn, today: input.today })
  const isPosted = status === 'posted'
  const entry = { accountId: account.id, delta: input.amount }
  assertEventShape('adjustment', [{ accountId: entry.accountId, deltaAmount: entry.delta }])
  const affectedSnapshots = isPosted
    ? await findAffectedPocketReports(drizzleDb, householdId, {
        periodId: monthInfo.periodId,
        accountIds: [account.id],
        mutationOccurredOn: input.occurredOn,
      })
    : []
  const markedReportIds = affectedSnapshots.map((snapshot) => snapshot.reportId)

  const now = resolveNow(input.now)
  const eventId = newId()
  const entryId = newId()
  const reconciliationId = newId()
  const description = input.description ?? 'Koreksi saldo'
  const note = input.note ?? null
  const balanceAfter = isPosted ? account.cachedBalance + input.amount : null
  const accountRevisionAfter = isPosted ? account.revision + 1 : null

  const result: EventMutationResult = {
    eventId,
    operationId,
    kind: 'adjustment',
    status,
    occurredOn: input.occurredOn,
    periodId: monthInfo.periodId,
    budgetItemId: null,
    amount: input.amount,
    revision: 1,
    accountBalances: [{ accountId: account.id, balanceAfter }],
    snapshotsMarkedNeedsReview: markedReportIds,
    createdAt: now,
  }
  const responseJson = serializeResult(result)
  const guard = syncGuardParams(householdId, operationId)
  const statements: D1PreparedStatement[] = [
    db
      .prepare(
        `INSERT INTO financial_events (id, household_id, period_id, kind, occurred_on, description, note,
           budget_item_id, refund_of_event_id, goal_id, status, created_by, created_at, updated_at, revision, operation_id)
         SELECT ?, ?, ?, 'adjustment', ?, ?, ?, NULL, NULL, NULL, ?, ?, ?, ?, 1, ?
         WHERE ${SYNC_GUARD_SQL}
           AND EXISTS (SELECT 1 FROM accounts WHERE id = ? AND household_id = ? AND status = 'active')
           AND NOT EXISTS (
             SELECT 1 FROM budget_periods WHERE household_id = ? AND month = ? AND status = 'closed'
           )`,
      )
      .bind(
        eventId,
        householdId,
        monthInfo.periodId,
        input.occurredOn,
        description,
        note,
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
    db
      .prepare(
        `INSERT INTO event_entries (id, event_id, household_id, account_id, asset_id, liability_id, delta_amount)
         SELECT ?, ?, ?, ?, NULL, NULL, ?
         WHERE EXISTS (SELECT 1 FROM financial_events WHERE id = ? AND household_id = ?)
           AND ${SYNC_GUARD_SQL}`,
      )
      .bind(entryId, eventId, householdId, account.id, input.amount, eventId, householdId, ...guard),
    // Linking a reconciliation row marks this as a manual correction rather
    // than a system report adjustment when pocket inference classifies it.
    db
      .prepare(
        `INSERT INTO account_reconciliations (id, household_id, account_id, checked_on, recorded_balance,
           actual_balance, difference, adjustment_event_id, note, created_by, created_at, operation_id)
         SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
         WHERE EXISTS (SELECT 1 FROM financial_events WHERE id = ? AND household_id = ?)
           AND ${SYNC_GUARD_SQL}`,
      )
      .bind(
        reconciliationId,
        householdId,
        account.id,
        input.occurredOn,
        account.cachedBalance,
        account.cachedBalance + input.amount,
        input.amount,
        eventId,
        note,
        actorUserId,
        now,
        newId(),
        eventId,
        householdId,
        ...guard,
      ),
  ]

  if (isPosted) {
    statements.push(
      db
        .prepare(
          `UPDATE accounts
           SET cached_balance = cached_balance + ?, last_checked_at = ?, revision = revision + 1, updated_at = ?
           WHERE id = ? AND household_id = ? AND status = 'active'
             AND EXISTS (SELECT 1 FROM financial_events WHERE id = ? AND household_id = ?)
             AND ${SYNC_GUARD_SQL}`,
        )
        .bind(input.amount, input.occurredOn, now, account.id, householdId, eventId, householdId, ...guard),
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
         SELECT ?, ?, ?, 'adjustment.create', 'financial_event', ?, NULL, ?, ?, ?
         WHERE EXISTS (SELECT 1 FROM financial_events WHERE id = ? AND household_id = ?)
           AND ${SYNC_GUARD_SQL}`,
      )
      .bind(
        newId(),
        householdId,
        actorUserId,
        eventId,
        JSON.stringify({
          eventId,
          kind: 'adjustment',
          status,
          occurredOn: input.occurredOn,
          amount: input.amount,
          accountId: account.id,
          description,
          note,
          reconciliationId,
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
  if (isPosted && accountRevisionAfter !== null) {
    statements.push(
      db
        .prepare(
          `INSERT INTO change_log (household_id, entity_type, entity_id, revision, deleted, changed_at)
           SELECT ?, 'account', ?, ?, 0, ?
           WHERE EXISTS (SELECT 1 FROM accounts WHERE id = ? AND household_id = ? AND revision = ?)
             AND ${SYNC_GUARD_SQL}`,
        )
        .bind(householdId, account.id, accountRevisionAfter, now, account.id, householdId, accountRevisionAfter, ...guard),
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
    const stored = await replaySyncOperation<EventMutationResult>(drizzleDb, householdId, operationId)
    if (stored) return stored
    throw conflictError('Adjustment could not be recorded because the account or period changed', {
      accountId: account.id,
      occurredOn: input.occurredOn,
    })
  }
  return result
}
