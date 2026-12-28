/**
 * Liability services: borrowing and paying principal plus fees (FR-07, AC-21).
 *
 * - Borrowing increases cash and liability by the same amount; it is never income.
 * - Paying principal decreases cash and liability equally; net worth is unchanged.
 * - The fee is recorded as a separate `expense` event linked to the budget item,
 *   so it reduces net worth and counts as spending.
 */
import {
  assertEventShape,
  buildLiabilityBorrowEntries,
  buildLiabilityPaymentEntries,
} from '../../domain/ledger'
import { latestLiabilityBalance } from '../../domain/assets'
import { assertPeriodOpen, monthOfDate, resolveEventStatus } from '../../domain/period'
import { assertItemAllowsDetailEvent } from '../../domain/summary'
import { assertPocketAccountAllowsEvent } from '../../domain/pocket'
import { conflictError, validationError } from '../../domain/errors'
import { isItemKind, isItemMode, isPeriodStatus } from '../../domain/types'
import {
  borrowLiabilityInputSchema,
  payLiabilityInputSchema,
  type BorrowLiabilityInput,
  type PayLiabilityInput,
} from '../../shared/inputs'
import { createDb, type Db } from '../db/client'
import {
  getAccount,
  getBudgetItem,
  getBudgetPeriodByMonth,
  getLiability,
  listBudgetItems,
  listLiabilitySnapshots,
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

// ---------------------------------------------------------------------------
// Borrow
// ---------------------------------------------------------------------------

export interface BorrowLiabilityResult {
  liabilityId: string
  eventId: string
  operationId: string
  status: 'posted' | 'scheduled'
  occurredOn: string
  periodId: string | null
  accountId: string
  amount: number
  liabilityBalanceAfter: number
  snapshotId: string | null
  accountBalanceAfter: number | null
  accountRevision: number | null
  revision: 1
  createdAt: string
}

export async function borrowLiability(
  db: D1Database,
  rawInput: BorrowLiabilityInput,
): Promise<BorrowLiabilityResult> {
  const input = parseInput(borrowLiabilityInputSchema, rawInput, 'liability borrow')
  const { householdId, actorUserId, operationId, accountId, amount } = input
  const drizzleDb: Db = createDb(db)

  const replay = await replaySyncOperation<BorrowLiabilityResult>(drizzleDb, householdId, operationId)
  if (replay) return replay

  const account = await getAccount(drizzleDb, householdId, accountId)
  if (!account) {
    throw validationError('Account was not found in this household', { accountId })
  }
  if (account.status !== 'active') {
    throw validationError('Archived accounts cannot receive loan proceeds', {
      accountId,
      status: account.status,
    })
  }
  const month = monthOfDate(input.occurredOn)
  const period = await getBudgetPeriodByMonth(drizzleDb, householdId, month)
  if (period) {
    const periodStatus = expectEnum(isPeriodStatus, period.status, 'budget_periods.status')
    assertPeriodOpen(periodStatus, { periodId: period.id, month })
  }
  const periodId = period?.id ?? null

  const entries = buildLiabilityBorrowEntries({
    accountId: account.id,
    liabilityId: 'pending-liability',
    amount,
  })
  assertEventShape('liability_borrow', entries)

  const status = resolveEventStatus({ occurredOn: input.occurredOn, today: input.today })
  const isPosted = status === 'posted'
  const now = resolveNow(input.now)
  const liabilityId = newId()
  const eventId = newId()
  const accountEntryId = newId()
  const liabilityEntryId = newId()
  const snapshotId = isPosted ? newId() : null
  const auditId = newId()
  const accountRevisionAfter = isPosted ? account.revision + 1 : null
  const balanceAfter = isPosted ? account.cachedBalance + amount : null
  const note = input.note ?? null

  const result: BorrowLiabilityResult = {
    liabilityId,
    eventId,
    operationId,
    status,
    occurredOn: input.occurredOn,
    periodId,
    accountId: account.id,
    amount,
    liabilityBalanceAfter: isPosted ? amount : 0,
    snapshotId,
    accountBalanceAfter: balanceAfter,
    accountRevision: accountRevisionAfter,
    revision: 1,
    createdAt: now,
  }
  const responseJson = serializeResult(result)
  const guard = syncGuardParams(householdId, operationId)

  const statements: D1PreparedStatement[] = [
    db
      .prepare(
        `INSERT INTO liabilities (id, household_id, name, note, status, revision, created_at, updated_at)
         SELECT ?, ?, ?, ?, 'active', 1, ?, ?
         WHERE ${SYNC_GUARD_SQL}
           AND EXISTS (SELECT 1 FROM accounts WHERE id = ? AND household_id = ? AND status = 'active')
           AND NOT EXISTS (
             SELECT 1 FROM budget_periods WHERE household_id = ? AND month = ? AND status = 'closed'
           )`,
      )
      .bind(
        liabilityId,
        householdId,
        input.name,
        note,
        now,
        now,
        ...guard,
        account.id,
        householdId,
        householdId,
        month,
      ),
  ]

  if (isPosted && snapshotId !== null) {
    statements.push(
      db
        .prepare(
          `INSERT INTO liability_snapshots (id, liability_id, household_id, balance, valued_on, note, created_by, created_at)
           SELECT ?, ?, ?, ?, ?, ?, ?, ?
           WHERE EXISTS (SELECT 1 FROM liabilities WHERE id = ? AND household_id = ?)
             AND ${SYNC_GUARD_SQL}`,
        )
        .bind(
          snapshotId,
          liabilityId,
          householdId,
          amount,
          input.occurredOn,
          note,
          actorUserId,
          now,
          liabilityId,
          householdId,
          ...guard,
        ),
    )
  }

  statements.push(
    db
      .prepare(
        `INSERT INTO financial_events (id, household_id, period_id, kind, occurred_on, description, note,
           budget_item_id, refund_of_event_id, goal_id, status, created_by, created_at, updated_at, revision, operation_id)
         SELECT ?, ?, ?, 'liability_borrow', ?, ?, ?, NULL, NULL, NULL, ?, ?, ?, ?, 1, ?
         WHERE EXISTS (SELECT 1 FROM liabilities WHERE id = ? AND household_id = ?)
           AND ${SYNC_GUARD_SQL}`,
      )
      .bind(
        eventId,
        householdId,
        periodId,
        input.occurredOn,
        input.name,
        note,
        status,
        actorUserId,
        now,
        now,
        operationId,
        liabilityId,
        householdId,
        ...guard,
      ),
    db
      .prepare(
        `INSERT INTO event_entries (id, event_id, household_id, account_id, asset_id, liability_id, delta_amount)
         SELECT ?, ?, ?, ?, NULL, NULL, ?
         WHERE EXISTS (SELECT 1 FROM financial_events WHERE id = ? AND household_id = ?)
           AND ${SYNC_GUARD_SQL}`,
      )
      .bind(accountEntryId, eventId, householdId, account.id, amount, eventId, householdId, ...guard),
    db
      .prepare(
        `INSERT INTO event_entries (id, event_id, household_id, account_id, asset_id, liability_id, delta_amount)
         SELECT ?, ?, ?, NULL, NULL, ?, ?
         WHERE EXISTS (SELECT 1 FROM financial_events WHERE id = ? AND household_id = ?)
           AND ${SYNC_GUARD_SQL}`,
      )
      .bind(liabilityEntryId, eventId, householdId, liabilityId, amount, eventId, householdId, ...guard),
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
        .bind(amount, now, account.id, householdId, eventId, householdId, ...guard),
    )
  }

  statements.push(
    db
      .prepare(
        `INSERT INTO audit_events (id, household_id, actor_user_id, action, entity_type, entity_id,
           before_json, after_json, created_at, operation_id)
         SELECT ?, ?, ?, 'liability.borrow', 'liability', ?, NULL, ?, ?, ?
         WHERE EXISTS (SELECT 1 FROM financial_events WHERE id = ? AND household_id = ?)
           AND ${SYNC_GUARD_SQL}`,
      )
      .bind(
        auditId,
        householdId,
        actorUserId,
        liabilityId,
        JSON.stringify({
          liabilityId,
          eventId,
          status,
          amount,
          accountId: account.id,
          occurredOn: input.occurredOn,
          snapshotId,
        }),
        now,
        operationId,
        eventId,
        householdId,
        ...guard,
      ),
  )

  const logSql = `INSERT INTO change_log (household_id, entity_type, entity_id, revision, deleted, changed_at)
    SELECT ?, ?, ?, ?, 0, ?
    WHERE EXISTS (SELECT 1 FROM financial_events WHERE id = ? AND household_id = ?)
      AND ${SYNC_GUARD_SQL}`
  statements.push(
    db.prepare(logSql).bind(householdId, 'liability', liabilityId, 1, now, eventId, householdId, ...guard),
    db.prepare(logSql).bind(householdId, 'financial_event', eventId, 1, now, eventId, householdId, ...guard),
  )
  if (isPosted && snapshotId !== null) {
    statements.push(
      db.prepare(logSql).bind(householdId, 'liability_snapshot', snapshotId, 1, now, eventId, householdId, ...guard),
    )
  }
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
         SELECT ?, ?, ?, 'liability', ?, 1, ?, ?
         WHERE EXISTS (SELECT 1 FROM financial_events WHERE id = ? AND household_id = ?)
           AND ${SYNC_GUARD_SQL}`,
      )
      .bind(householdId, operationId, actorUserId, liabilityId, responseJson, now, eventId, householdId, ...guard),
  )

  const results = await runBatch(db, statements)
  if (changesAt(results, 0) === 0) {
    const stored = await replaySyncOperation<BorrowLiabilityResult>(drizzleDb, householdId, operationId)
    if (stored) return stored
    throw conflictError('Loan proceeds could not be recorded because the account or period changed', {
      accountId: account.id,
      occurredOn: input.occurredOn,
    })
  }
  return result
}

// ---------------------------------------------------------------------------
// Pay
// ---------------------------------------------------------------------------

export interface PayLiabilityResult {
  eventId: string
  feeEventId: string | null
  operationId: string
  status: 'posted' | 'scheduled'
  liabilityId: string
  accountId: string
  principalAmount: number
  feeAmount: number
  occurredOn: string
  periodId: string | null
  budgetItemId: string | null
  snapshotId: string | null
  accountBalanceAfter: number | null
  liabilityBalanceAfter: number
  accountRevision: number | null
  revision: 1
  createdAt: string
}

export async function payLiability(
  db: D1Database,
  rawInput: PayLiabilityInput,
): Promise<PayLiabilityResult> {
  const input = parseInput(payLiabilityInputSchema, rawInput, 'liability payment')
  const { householdId, actorUserId, operationId, liabilityId, accountId, principalAmount } = input
  const feeAmount = input.feeAmount ?? 0
  const budgetItemId = input.budgetItemId ?? null
  const drizzleDb: Db = createDb(db)

  const replay = await replaySyncOperation<PayLiabilityResult>(drizzleDb, householdId, operationId)
  if (replay) return replay

  const [liability, account] = await Promise.all([
    getLiability(drizzleDb, householdId, liabilityId),
    getAccount(drizzleDb, householdId, accountId),
  ])
  if (!liability) {
    throw validationError('Liability was not found in this household', { liabilityId })
  }
  if (!account) {
    throw validationError('Account was not found in this household', { accountId })
  }
  if (liability.status !== 'active') {
    throw validationError('Archived liabilities cannot receive payments', {
      liabilityId,
      status: liability.status,
    })
  }
  if (account.status !== 'active') {
    throw validationError('Archived accounts cannot be used for payments', {
      accountId,
      status: account.status,
    })
  }

  const snapshots = await listLiabilitySnapshots(drizzleDb, householdId, liabilityId)
  const outstanding = latestLiabilityBalance(
    snapshots.map((snapshot) => ({
      id: snapshot.id,
      liabilityId: snapshot.liabilityId,
      balance: snapshot.balance,
      valuedOn: snapshot.valuedOn,
      createdAt: snapshot.createdAt,
    })),
  )
  if (principalAmount > outstanding) {
    throw validationError('Principal payment exceeds the outstanding liability balance', {
      liabilityId,
      outstandingBalance: outstanding,
      principalAmount,
    })
  }

  const month = monthOfDate(input.occurredOn)
  const period = await getBudgetPeriodByMonth(drizzleDb, householdId, month)
  if (period) {
    const periodStatus = expectEnum(isPeriodStatus, period.status, 'budget_periods.status')
    assertPeriodOpen(periodStatus, { periodId: period.id, month })
  }
  const periodId = period?.id ?? null

  if (periodId !== null) {
    const items = await listBudgetItems(drizzleDb, householdId, periodId)
    const pocketAccountIds = items
      .filter((item) => item.mode === 'summary_pocket' && item.pocketAccountId !== null)
      .map((item) => item.pocketAccountId as string)
    assertPocketAccountAllowsEvent({
      pocketAccountIds,
      accountId: account.id,
      eventKind: 'liability_payment',
    })
  }

  if (feeAmount > 0 && budgetItemId !== null) {
    const item = await getBudgetItem(drizzleDb, householdId, budgetItemId)
    if (!item) {
      throw validationError('Budget item was not found in this household', { budgetItemId })
    }
    if (periodId === null || item.periodId !== periodId) {
      throw validationError('Budget item must belong to the same period as the payment date', {
        budgetItemId,
        occurredOn: input.occurredOn,
      })
    }
    const itemKind = expectEnum(isItemKind, item.kind, 'budget_items.kind')
    const itemMode = item.mode === null ? null : expectEnum(isItemMode, item.mode, 'budget_items.mode')
    assertItemAllowsDetailEvent({ itemKind, mode: itemMode, eventKind: 'expense' })
  } else if (budgetItemId !== null) {
    throw validationError('A budget item can only be linked when the payment has a fee', {
      budgetItemId,
      feeAmount,
    })
  }

  const principalEntries = buildLiabilityPaymentEntries({
    accountId: account.id,
    liabilityId,
    principalAmount,
  })
  assertEventShape('liability_payment', principalEntries)

  const status = resolveEventStatus({ occurredOn: input.occurredOn, today: input.today })
  const isPosted = status === 'posted'
  const now = resolveNow(input.now)
  const eventId = newId()
  const accountEntryId = newId()
  const liabilityEntryId = newId()
  const feeEventId = feeAmount > 0 ? newId() : null
  const feeEntryId = feeAmount > 0 ? newId() : null
  const snapshotId = isPosted ? newId() : null
  const auditId = newId()
  const feeAuditId = feeAmount > 0 ? newId() : null
  const accountRevisionAfter = isPosted ? account.revision + 1 : null
  const nextLiabilityBalance = outstanding - principalAmount
  const balanceAfter = isPosted ? account.cachedBalance - principalAmount - feeAmount : null
  const note = input.note ?? null
  const description = input.description ?? 'Pembayaran kewajiban'

  const result: PayLiabilityResult = {
    eventId,
    feeEventId,
    operationId,
    status,
    liabilityId,
    accountId: account.id,
    principalAmount,
    feeAmount,
    occurredOn: input.occurredOn,
    periodId,
    budgetItemId: feeAmount > 0 ? budgetItemId : null,
    snapshotId,
    accountBalanceAfter: balanceAfter,
    liabilityBalanceAfter: isPosted ? nextLiabilityBalance : outstanding,
    accountRevision: accountRevisionAfter,
    revision: 1,
    createdAt: now,
  }
  const responseJson = serializeResult(result)
  const guard = syncGuardParams(householdId, operationId)

  const statements: D1PreparedStatement[] = []

  if (isPosted && snapshotId !== null) {
    statements.push(
      db
        .prepare(
          `INSERT INTO liability_snapshots (id, liability_id, household_id, balance, valued_on, note, created_by, created_at)
           SELECT ?, ?, ?, ?, ?, ?, ?, ?
           WHERE ${SYNC_GUARD_SQL}
             AND EXISTS (SELECT 1 FROM liabilities WHERE id = ? AND household_id = ? AND status = 'active')
             AND EXISTS (SELECT 1 FROM accounts WHERE id = ? AND household_id = ? AND status = 'active')
             AND NOT EXISTS (
               SELECT 1 FROM budget_periods WHERE household_id = ? AND month = ? AND status = 'closed'
             )`,
        )
        .bind(
          snapshotId,
          liabilityId,
          householdId,
          nextLiabilityBalance,
          input.occurredOn,
          note,
          actorUserId,
          now,
          ...guard,
          liabilityId,
          householdId,
          account.id,
          householdId,
          householdId,
          month,
        ),
    )
  }

  statements.push(
    db
      .prepare(
        `INSERT INTO financial_events (id, household_id, period_id, kind, occurred_on, description, note,
           budget_item_id, refund_of_event_id, goal_id, status, created_by, created_at, updated_at, revision, operation_id)
         SELECT ?, ?, ?, 'liability_payment', ?, ?, ?, NULL, NULL, NULL, ?, ?, ?, ?, 1, ?
         WHERE ${SYNC_GUARD_SQL}
           AND EXISTS (SELECT 1 FROM liabilities WHERE id = ? AND household_id = ? AND status = 'active')
           AND EXISTS (SELECT 1 FROM accounts WHERE id = ? AND household_id = ? AND status = 'active')
           AND NOT EXISTS (
             SELECT 1 FROM budget_periods WHERE household_id = ? AND month = ? AND status = 'closed'
           )
           ${isPosted ? 'AND EXISTS (SELECT 1 FROM liability_snapshots WHERE id = ? AND household_id = ?)' : ''}`,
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
        liabilityId,
        householdId,
        account.id,
        householdId,
        householdId,
        month,
        ...(isPosted ? [snapshotId, householdId] : []),
      ),
    db
      .prepare(
        `INSERT INTO event_entries (id, event_id, household_id, account_id, asset_id, liability_id, delta_amount)
         SELECT ?, ?, ?, ?, NULL, NULL, ?
         WHERE EXISTS (SELECT 1 FROM financial_events WHERE id = ? AND household_id = ?)
           AND ${SYNC_GUARD_SQL}`,
      )
      .bind(accountEntryId, eventId, householdId, account.id, -principalAmount, eventId, householdId, ...guard),
    db
      .prepare(
        `INSERT INTO event_entries (id, event_id, household_id, account_id, asset_id, liability_id, delta_amount)
         SELECT ?, ?, ?, NULL, NULL, ?, ?
         WHERE EXISTS (SELECT 1 FROM financial_events WHERE id = ? AND household_id = ?)
           AND ${SYNC_GUARD_SQL}`,
      )
      .bind(liabilityEntryId, eventId, householdId, liabilityId, -principalAmount, eventId, householdId, ...guard),
  )

  if (feeEventId !== null && feeEntryId !== null) {
    statements.push(
      db
        .prepare(
          `INSERT INTO financial_events (id, household_id, period_id, kind, occurred_on, description, note,
             budget_item_id, refund_of_event_id, goal_id, status, created_by, created_at, updated_at, revision, operation_id)
           SELECT ?, ?, ?, 'expense', ?, ?, ?, ?, NULL, NULL, ?, ?, ?, ?, 1, ?
           WHERE EXISTS (SELECT 1 FROM financial_events WHERE id = ? AND household_id = ?)
             AND ${SYNC_GUARD_SQL}`,
        )
        .bind(
          feeEventId,
          householdId,
          periodId,
          input.occurredOn,
          `${description} (biaya)`,
          note,
          budgetItemId,
          status,
          actorUserId,
          now,
          now,
          `${operationId}:fee`,
          eventId,
          householdId,
          ...guard,
        ),
      db
        .prepare(
          `INSERT INTO event_entries (id, event_id, household_id, account_id, asset_id, liability_id, delta_amount)
           SELECT ?, ?, ?, ?, NULL, NULL, ?
           WHERE EXISTS (SELECT 1 FROM financial_events WHERE id = ? AND household_id = ?)
             AND ${SYNC_GUARD_SQL}`,
        )
        .bind(feeEntryId, feeEventId, householdId, account.id, -feeAmount, feeEventId, householdId, ...guard),
    )
  }

  if (isPosted) {
    statements.push(
      db
        .prepare(
          `UPDATE accounts
           SET cached_balance = cached_balance - ?, revision = revision + 1, updated_at = ?
           WHERE id = ? AND household_id = ? AND status = 'active'
             AND EXISTS (SELECT 1 FROM financial_events WHERE id = ? AND household_id = ?)
             AND ${SYNC_GUARD_SQL}`,
        )
        .bind(principalAmount + feeAmount, now, account.id, householdId, eventId, householdId, ...guard),
      db
        .prepare(
          `UPDATE liabilities SET revision = revision + 1, updated_at = ?
           WHERE id = ? AND household_id = ? AND status = 'active'
             AND EXISTS (SELECT 1 FROM financial_events WHERE id = ? AND household_id = ?)
             AND ${SYNC_GUARD_SQL}`,
        )
        .bind(now, liabilityId, householdId, eventId, householdId, ...guard),
    )
  }

  statements.push(
    db
      .prepare(
        `INSERT INTO audit_events (id, household_id, actor_user_id, action, entity_type, entity_id,
           before_json, after_json, created_at, operation_id)
         SELECT ?, ?, ?, 'liability.payment', 'financial_event', ?, ?, ?, ?, ?
         WHERE EXISTS (SELECT 1 FROM financial_events WHERE id = ? AND household_id = ?)
           AND ${SYNC_GUARD_SQL}`,
      )
      .bind(
        auditId,
        householdId,
        actorUserId,
        eventId,
        JSON.stringify({ liabilityId, outstandingBalance: outstanding }),
        JSON.stringify({
          eventId,
          status,
          principalAmount,
          feeAmount,
          feeEventId,
          accountId: account.id,
          liabilityBalanceAfter: nextLiabilityBalance,
          occurredOn: input.occurredOn,
          budgetItemId: result.budgetItemId,
        }),
        now,
        operationId,
        eventId,
        householdId,
        ...guard,
      ),
  )

  if (feeEventId !== null && feeAuditId !== null) {
    statements.push(
      db
        .prepare(
          `INSERT INTO audit_events (id, household_id, actor_user_id, action, entity_type, entity_id,
             before_json, after_json, created_at, operation_id)
           SELECT ?, ?, ?, 'expense.create', 'financial_event', ?, NULL, ?, ?, ?
           WHERE EXISTS (SELECT 1 FROM financial_events WHERE id = ? AND household_id = ?)
             AND ${SYNC_GUARD_SQL}`,
        )
        .bind(
          feeAuditId,
          householdId,
          actorUserId,
          feeEventId,
          JSON.stringify({
            eventId: feeEventId,
            kind: 'expense',
            status,
            amount: feeAmount,
            accountId: account.id,
            budgetItemId,
            liabilityPaymentEventId: eventId,
          }),
          now,
          operationId,
          feeEventId,
          householdId,
          ...guard,
        ),
    )
  }

  const logSql = `INSERT INTO change_log (household_id, entity_type, entity_id, revision, deleted, changed_at)
    SELECT ?, ?, ?, ?, 0, ?
    WHERE EXISTS (SELECT 1 FROM financial_events WHERE id = ? AND household_id = ?)
      AND ${SYNC_GUARD_SQL}`
  statements.push(
    db.prepare(logSql).bind(householdId, 'financial_event', eventId, 1, now, eventId, householdId, ...guard),
  )
  if (feeEventId !== null) {
    statements.push(
      db.prepare(logSql).bind(householdId, 'financial_event', feeEventId, 1, now, eventId, householdId, ...guard),
    )
  }
  if (isPosted && snapshotId !== null) {
    statements.push(
      db.prepare(logSql).bind(householdId, 'liability_snapshot', snapshotId, 1, now, eventId, householdId, ...guard),
      db.prepare(logSql).bind(householdId, 'liability', liabilityId, liability.revision + 1, now, eventId, householdId, ...guard),
    )
  }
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
    const stored = await replaySyncOperation<PayLiabilityResult>(drizzleDb, householdId, operationId)
    if (stored) return stored
    throw conflictError('Liability payment could not be recorded because the account, liability, or period changed', {
      liabilityId,
      accountId: account.id,
      occurredOn: input.occurredOn,
    })
  }
  return result
}
