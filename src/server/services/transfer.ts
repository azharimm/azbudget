/**
 * Atomic two-sided transfer between household accounts (FR-03, FR-05, AC-15).
 * One financial_event + two balanced event_entries + cached_balance updates
 * + audit + change_log + sync_operations are written in a single D1 batch().
 * Transfer events never count as spending realization.
 */
import { buildTransferEntries, assertEventShape } from '../../domain/ledger'
import { assertPeriodOpen, isFutureDate, monthOfDate, resolveEventStatus } from '../../domain/period'
import { isPeriodStatus } from '../../domain/types'
import { conflictError, validationError } from '../../domain/errors'
import { AppError } from '../../shared/errors'
import { transferInputSchema, type TransferInput } from '../../shared/inputs'
import { createDb, type Db } from '../db/client'
import { getAccount, getBudgetPeriodByMonth } from '../db/queries'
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

export interface TransferResult {
  eventId: string
  operationId: string
  kind: 'transfer'
  status: 'posted' | 'scheduled'
  occurredOn: string
  periodId: string | null
  amount: number
  fromAccountId: string
  toAccountId: string
  fromBalanceAfter: number | null
  toBalanceAfter: number | null
  fromAccountRevision: number | null
  toAccountRevision: number | null
  revision: 1
  snapshotsMarkedNeedsReview: string[]
  createdAt: string
}

export async function createTransfer(db: D1Database, rawInput: TransferInput): Promise<TransferResult> {
  const input = parseInput(transferInputSchema, rawInput, 'transfer')
  const { householdId, actorUserId, operationId } = input
  const drizzleDb: Db = createDb(db)

  const replay = await replaySyncOperation<TransferResult>(drizzleDb, householdId, operationId)
  if (replay) return replay

  const [fromAccount, toAccount] = await Promise.all([
    getAccount(drizzleDb, householdId, input.fromAccountId),
    getAccount(drizzleDb, householdId, input.toAccountId),
  ])
  if (!fromAccount) {
    throw validationError('Source account was not found in this household', {
      accountId: input.fromAccountId,
    })
  }
  if (!toAccount) {
    throw validationError('Destination account was not found in this household', {
      accountId: input.toAccountId,
    })
  }
  if (fromAccount.status !== 'active' || toAccount.status !== 'active') {
    throw validationError('Archived accounts cannot be used for transfers', {
      fromAccountStatus: fromAccount.status,
      toAccountStatus: toAccount.status,
    })
  }
  if (fromAccount.ownerUserId !== null && fromAccount.ownerUserId !== actorUserId) {
    throw new AppError('FORBIDDEN', 'Rekening pribadi milik anggota lain tidak dapat digunakan untuk transfer.', {
      accountId: fromAccount.id,
      ownerUserId: fromAccount.ownerUserId,
    })
  }
  if (toAccount.ownerUserId !== null && toAccount.ownerUserId !== actorUserId) {
    throw new AppError('FORBIDDEN', 'Rekening pribadi milik anggota lain tidak dapat menjadi tujuan transfer.', {
      accountId: toAccount.id,
      ownerUserId: toAccount.ownerUserId,
    })
  }
  if (input.fromAccountId === input.toAccountId) {
    throw validationError('Transfer source and destination accounts must differ', {
      fromAccountId: input.fromAccountId,
      toAccountId: input.toAccountId,
    })
  }

  const entries = buildTransferEntries({
    fromAccountId: input.fromAccountId,
    toAccountId: input.toAccountId,
    amount: input.amount,
  })
  assertEventShape('transfer', entries)

  const month = monthOfDate(input.occurredOn)
  const period = await getBudgetPeriodByMonth(drizzleDb, householdId, month)
  if (period) {
    assertPeriodOpen(expectEnum(isPeriodStatus, period.status, 'budget_periods.status'), {
      periodId: period.id,
      month,
    })
  }
  const periodId = period?.id ?? null

  // Backdated transfers on a pocket account flag active pocket snapshots for review (AC-27).
  const affectedSnapshots =
    isFutureDate(input.occurredOn, input.today)
      ? []
      : await findAffectedPocketReports(drizzleDb, householdId, {
          periodId,
          accountIds: [input.fromAccountId, input.toAccountId],
          mutationOccurredOn: input.occurredOn,
        })

  const status = resolveEventStatus({ occurredOn: input.occurredOn, today: input.today })
  const isPosted = status === 'posted'
  const now = resolveNow(input.now)
  const eventId = newId()
  const fromEntryId = newId()
  const toEntryId = newId()
  const auditId = newId()
  const fromRevisionAfter = isPosted ? fromAccount.revision + 1 : null
  const toRevisionAfter = isPosted ? toAccount.revision + 1 : null
  const description = input.description ?? ''
  const note = input.note ?? null

  const result: TransferResult = {
    eventId,
    operationId,
    kind: 'transfer',
    status,
    occurredOn: input.occurredOn,
    periodId,
    amount: input.amount,
    fromAccountId: input.fromAccountId,
    toAccountId: input.toAccountId,
    fromBalanceAfter: isPosted ? fromAccount.cachedBalance - input.amount : null,
    toBalanceAfter: isPosted ? toAccount.cachedBalance + input.amount : null,
    fromAccountRevision: fromRevisionAfter,
    toAccountRevision: toRevisionAfter,
    revision: 1,
    snapshotsMarkedNeedsReview: affectedSnapshots.map((snapshot) => snapshot.reportId),
    createdAt: now,
  }
  const responseJson = serializeResult(result)
  const guard = syncGuardParams(householdId, operationId)

  const statements: D1PreparedStatement[] = []

  // 1. Event row, guarded by idempotency + both accounts still active.
  statements.push(
    db
      .prepare(
        `INSERT INTO financial_events (id, household_id, period_id, kind, occurred_on, description, note,
           budget_item_id, refund_of_event_id, goal_id, status, created_by, created_at, updated_at, revision, operation_id)
         SELECT ?, ?, ?, 'transfer', ?, ?, ?, NULL, NULL, NULL, ?, ?, ?, ?, 1, ?
         WHERE ${SYNC_GUARD_SQL}
           AND EXISTS (SELECT 1 FROM accounts WHERE id = ? AND household_id = ? AND status = 'active')
           AND EXISTS (SELECT 1 FROM accounts WHERE id = ? AND household_id = ? AND status = 'active')
           AND NOT EXISTS (SELECT 1 FROM budget_periods WHERE household_id = ? AND month = ? AND status = 'closed')`,
      )
      .bind(
        eventId,
        householdId,
        periodId,
        input.occurredOn,
        description,
        note,
        status,
        actorUserId,
        now,
        now,
        operationId,
        ...guard,
        input.fromAccountId,
        householdId,
        input.toAccountId,
        householdId,
        householdId,
        month,
      ),
  )

  // 2-3. Two balanced account entries.
  const entrySql = `INSERT INTO event_entries (id, event_id, household_id, account_id, asset_id, liability_id, delta_amount)
    SELECT ?, ?, ?, ?, NULL, NULL, ?
    WHERE EXISTS (SELECT 1 FROM financial_events WHERE id = ? AND household_id = ?) AND ${SYNC_GUARD_SQL}`
  statements.push(
    db
      .prepare(entrySql)
      .bind(fromEntryId, eventId, householdId, input.fromAccountId, -input.amount, eventId, householdId, ...guard),
    db
      .prepare(entrySql)
      .bind(toEntryId, eventId, householdId, input.toAccountId, input.amount, eventId, householdId, ...guard),
  )

  // 4-5. Balances only move for posted events (future-dated transfers are scheduled).
  if (isPosted) {
    const updateAccountSql = `UPDATE accounts
      SET cached_balance = cached_balance + ?, revision = revision + 1, updated_at = ?
      WHERE id = ? AND household_id = ? AND status = 'active'
        AND EXISTS (SELECT 1 FROM financial_events WHERE id = ? AND household_id = ?)
        AND ${SYNC_GUARD_SQL}`
    statements.push(
      db
        .prepare(updateAccountSql)
        .bind(-input.amount, now, input.fromAccountId, householdId, eventId, householdId, ...guard),
      db
        .prepare(updateAccountSql)
        .bind(input.amount, now, input.toAccountId, householdId, eventId, householdId, ...guard),
    )
  }

  // 6. Flag active pocket snapshots invalidated by a backdated transfer.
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
    )
    statements.push(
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
    )
    statements.push(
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

  // 7. Audit event (only if the event row was created in this batch).
  statements.push(
    db
      .prepare(
        `INSERT INTO audit_events (id, household_id, actor_user_id, action, entity_type, entity_id,
           before_json, after_json, created_at, operation_id)
         SELECT ?, ?, ?, 'transfer.create', 'financial_event', ?, NULL, ?, ?, ? 
         WHERE EXISTS (SELECT 1 FROM financial_events WHERE id = ? AND household_id = ?)`,
      )
      .bind(
        auditId,
        householdId,
        actorUserId,
        eventId,
        JSON.stringify({
          eventId,
          status,
          occurredOn: input.occurredOn,
          amount: input.amount,
          fromAccountId: input.fromAccountId,
          toAccountId: input.toAccountId,
        }),
        now,
        operationId,
        eventId,
        householdId,
      ),
  )

  // 8. Change log for the event and affected accounts.
  statements.push(
    db
      .prepare(
        `INSERT INTO change_log (household_id, entity_type, entity_id, revision, deleted, changed_at)
         SELECT ?, 'financial_event', ?, 1, 0, ?
         WHERE EXISTS (SELECT 1 FROM financial_events WHERE id = ? AND household_id = ?)`,
      )
      .bind(householdId, eventId, now, eventId, householdId),
  )
  if (isPosted) {
    const accountLogSql = `INSERT INTO change_log (household_id, entity_type, entity_id, revision, deleted, changed_at)
      SELECT ?, 'account', ?, ?, 0, ?
      WHERE EXISTS (SELECT 1 FROM accounts WHERE id = ? AND household_id = ? AND revision = ?)`
    statements.push(
      db
        .prepare(accountLogSql)
        .bind(householdId, input.fromAccountId, fromRevisionAfter, now, input.fromAccountId, householdId, fromRevisionAfter),
      db
        .prepare(accountLogSql)
        .bind(householdId, input.toAccountId, toRevisionAfter, now, input.toAccountId, householdId, toRevisionAfter),
    )
  }

  // 9. Idempotency record, last.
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
    const stored = await replaySyncOperation<TransferResult>(drizzleDb, householdId, operationId)
    if (stored) return stored
    throw conflictError('Transfer could not be recorded because an account or period changed', {
      fromAccountId: input.fromAccountId,
      toAccountId: input.toAccountId,
    })
  }
  return result
}
