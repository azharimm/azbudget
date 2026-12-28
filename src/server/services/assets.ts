/**
 * Asset services: purchase from an account and valuation history (FR-07, AC-19, AC-20).
 *
 * - Purchasing moves cash into a manual asset; net worth does not increase.
 * - A valuation change appends to history and never touches cash, income, or expense.
 * - Future-dated purchases are stored as `scheduled`: the asset placeholder is
 *   created but no cash movement or valuation is counted until posted.
 */
import { assertEventShape, buildAssetPurchaseEntries } from '../../domain/ledger'
import { latestAssetValue } from '../../domain/assets'
import { assertPeriodOpen, isFutureDate, monthOfDate, resolveEventStatus } from '../../domain/period'
import { assertPocketAccountAllowsEvent } from '../../domain/pocket'
import { conflictError, validationError } from '../../domain/errors'
import { isPeriodStatus } from '../../domain/types'
import {
  purchaseAssetInputSchema,
  recordAssetValuationInputSchema,
  type PurchaseAssetInput,
  type RecordAssetValuationInput,
} from '../../shared/inputs'
import { createDb, type Db } from '../db/client'
import {
  getAccount,
  getAsset,
  getBudgetPeriodByMonth,
  listAssetValuations,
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

// ---------------------------------------------------------------------------
// Purchase
// ---------------------------------------------------------------------------

export interface PurchaseAssetResult {
  assetId: string
  eventId: string
  operationId: string
  status: 'posted' | 'scheduled'
  occurredOn: string
  periodId: string | null
  accountId: string
  amount: number
  assetValueAfter: number
  valuationId: string | null
  accountBalanceAfter: number | null
  accountRevision: number | null
  revision: 1
  createdAt: string
}

export async function purchaseAsset(
  db: D1Database,
  rawInput: PurchaseAssetInput,
): Promise<PurchaseAssetResult> {
  const input = parseInput(purchaseAssetInputSchema, rawInput, 'asset purchase')
  const { householdId, actorUserId, operationId, accountId, amount } = input
  const drizzleDb: Db = createDb(db)

  const replay = await replaySyncOperation<PurchaseAssetResult>(drizzleDb, householdId, operationId)
  if (replay) return replay

  const account = await getAccount(drizzleDb, householdId, accountId)
  if (!account) {
    throw validationError('Account was not found in this household', { accountId })
  }
  if (account.status !== 'active') {
    throw validationError('Archived accounts cannot be used to buy assets', {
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

  if (periodId !== null) {
    const items = await listBudgetItems(drizzleDb, householdId, periodId)
    const pocketAccountIds = items
      .filter((item) => item.mode === 'summary_pocket' && item.pocketAccountId !== null)
      .map((item) => item.pocketAccountId as string)
    assertPocketAccountAllowsEvent({
      pocketAccountIds,
      accountId: account.id,
      eventKind: 'asset_purchase',
    })
  }

  const entries = buildAssetPurchaseEntries({
    accountId: account.id,
    assetId: 'pending-asset',
    amount,
  })
  assertEventShape('asset_purchase', entries)

  const status = resolveEventStatus({ occurredOn: input.occurredOn, today: input.today })
  const isPosted = status === 'posted'
  const now = resolveNow(input.now)
  const assetId = newId()
  const eventId = newId()
  const accountEntryId = newId()
  const assetEntryId = newId()
  const valuationId = isPosted ? newId() : null
  const auditId = newId()
  const accountRevisionAfter = isPosted ? account.revision + 1 : null
  const balanceAfter = isPosted ? account.cachedBalance - amount : null
  const note = input.note ?? null

  const result: PurchaseAssetResult = {
    assetId,
    eventId,
    operationId,
    status,
    occurredOn: input.occurredOn,
    periodId,
    accountId: account.id,
    amount,
    assetValueAfter: isPosted ? amount : 0,
    valuationId,
    accountBalanceAfter: balanceAfter,
    accountRevision: accountRevisionAfter,
    revision: 1,
    createdAt: now,
  }
  const responseJson = serializeResult(result)
  const guard = syncGuardParams(householdId, operationId)

  const statements: D1PreparedStatement[] = [
    // 1. Asset row.
    db
      .prepare(
        `INSERT INTO assets (id, household_id, name, category, owner_user_id, note, status, revision, created_at, updated_at)
         SELECT ?, ?, ?, ?, ?, ?, 'active', 1, ?, ?
         WHERE ${SYNC_GUARD_SQL}
           AND EXISTS (SELECT 1 FROM accounts WHERE id = ? AND household_id = ? AND status = 'active')
           AND NOT EXISTS (
             SELECT 1 FROM budget_periods WHERE household_id = ? AND month = ? AND status = 'closed'
           )`,
      )
      .bind(
        assetId,
        householdId,
        input.name,
        input.category,
        input.ownerUserId ?? null,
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

  if (isPosted && valuationId !== null) {
    statements.push(
      db
        .prepare(
          `INSERT INTO asset_valuations (id, asset_id, household_id, value, valued_on, note, created_by, created_at)
           SELECT ?, ?, ?, ?, ?, ?, ?, ?
           WHERE EXISTS (SELECT 1 FROM assets WHERE id = ? AND household_id = ?)
             AND ${SYNC_GUARD_SQL}`,
        )
        .bind(
          valuationId,
          assetId,
          householdId,
          amount,
          input.occurredOn,
          note,
          actorUserId,
          now,
          assetId,
          householdId,
          ...guard,
        ),
    )
  }

  statements.push(
    // 2. Purchase event.
    db
      .prepare(
        `INSERT INTO financial_events (id, household_id, period_id, kind, occurred_on, description, note,
           budget_item_id, refund_of_event_id, goal_id, status, created_by, created_at, updated_at, revision, operation_id)
         SELECT ?, ?, ?, 'asset_purchase', ?, ?, ?, NULL, NULL, NULL, ?, ?, ?, ?, 1, ?
         WHERE EXISTS (SELECT 1 FROM assets WHERE id = ? AND household_id = ?)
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
        assetId,
        householdId,
        ...guard,
      ),
    // 3. Entries: cash out, asset in.
    db
      .prepare(
        `INSERT INTO event_entries (id, event_id, household_id, account_id, asset_id, liability_id, delta_amount)
         SELECT ?, ?, ?, ?, NULL, NULL, ?
         WHERE EXISTS (SELECT 1 FROM financial_events WHERE id = ? AND household_id = ?)
           AND ${SYNC_GUARD_SQL}`,
      )
      .bind(accountEntryId, eventId, householdId, account.id, -amount, eventId, householdId, ...guard),
    db
      .prepare(
        `INSERT INTO event_entries (id, event_id, household_id, account_id, asset_id, liability_id, delta_amount)
         SELECT ?, ?, ?, NULL, ?, NULL, ?
         WHERE EXISTS (SELECT 1 FROM financial_events WHERE id = ? AND household_id = ?)
           AND ${SYNC_GUARD_SQL}`,
      )
      .bind(assetEntryId, eventId, householdId, assetId, amount, eventId, householdId, ...guard),
  )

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
        .bind(amount, now, account.id, householdId, eventId, householdId, ...guard),
    )
  }

  statements.push(
    db
      .prepare(
        `INSERT INTO audit_events (id, household_id, actor_user_id, action, entity_type, entity_id,
           before_json, after_json, created_at, operation_id)
         SELECT ?, ?, ?, 'asset.purchase', 'asset', ?, NULL, ?, ?, ?
         WHERE EXISTS (SELECT 1 FROM financial_events WHERE id = ? AND household_id = ?)
           AND ${SYNC_GUARD_SQL}`,
      )
      .bind(
        auditId,
        householdId,
        actorUserId,
        assetId,
        JSON.stringify({
          assetId,
          eventId,
          status,
          amount,
          accountId: account.id,
          occurredOn: input.occurredOn,
          valuationId,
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
    db.prepare(logSql).bind(householdId, 'asset', assetId, 1, now, eventId, householdId, ...guard),
    db.prepare(logSql).bind(householdId, 'financial_event', eventId, 1, now, eventId, householdId, ...guard),
  )
  if (isPosted && valuationId !== null) {
    statements.push(
      db.prepare(logSql).bind(householdId, 'asset_valuation', valuationId, 1, now, eventId, householdId, ...guard),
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
         SELECT ?, ?, ?, 'asset', ?, 1, ?, ?
         WHERE EXISTS (SELECT 1 FROM financial_events WHERE id = ? AND household_id = ?)
           AND ${SYNC_GUARD_SQL}`,
      )
      .bind(householdId, operationId, actorUserId, assetId, responseJson, now, eventId, householdId, ...guard),
  )

  const results = await runBatch(db, statements)
  if (changesAt(results, 0) === 0) {
    const stored = await replaySyncOperation<PurchaseAssetResult>(drizzleDb, householdId, operationId)
    if (stored) return stored
    throw conflictError('Asset purchase could not be recorded because the account or period changed', {
      accountId: account.id,
      occurredOn: input.occurredOn,
    })
  }
  return result
}

// ---------------------------------------------------------------------------
// Valuation
// ---------------------------------------------------------------------------

export interface RecordAssetValuationResult {
  valuationId: string
  operationId: string
  assetId: string
  value: number
  valuedOn: string
  previousValue: number
  valueChange: number
  netWorthDelta: number
  cashDelta: 0
  income: 0
  expense: 0
  assetRevision: number
  createdAt: string
}

export async function recordAssetValuation(
  db: D1Database,
  rawInput: RecordAssetValuationInput,
): Promise<RecordAssetValuationResult> {
  const input = parseInput(recordAssetValuationInputSchema, rawInput, 'asset valuation')
  const { householdId, actorUserId, operationId, assetId } = input
  const drizzleDb: Db = createDb(db)

  const replay = await replaySyncOperation<RecordAssetValuationResult>(
    drizzleDb,
    householdId,
    operationId,
  )
  if (replay) return replay

  const asset = await getAsset(drizzleDb, householdId, assetId)
  if (!asset) {
    throw validationError('Asset was not found in this household', { assetId })
  }
  if (asset.status !== 'active') {
    throw validationError('Archived assets cannot be revalued', { assetId, status: asset.status })
  }
  if (isFutureDate(input.valuedOn, input.today)) {
    throw validationError('Valuation date cannot be in the future', {
      valuedOn: input.valuedOn,
      today: input.today,
    })
  }

  const valuations = await listAssetValuations(drizzleDb, householdId, assetId)
  const previousValue = latestAssetValue(
    valuations.map((valuation) => ({
      id: valuation.id,
      assetId: valuation.assetId,
      value: valuation.value,
      valuedOn: valuation.valuedOn,
      createdAt: valuation.createdAt,
    })),
  )
  const nextRevision = asset.revision + 1
  const now = resolveNow(input.now)
  const valuationId = newId()
  const auditId = newId()
  const note = input.note ?? null
  const result: RecordAssetValuationResult = {
    valuationId,
    operationId,
    assetId,
    value: input.value,
    valuedOn: input.valuedOn,
    previousValue,
    valueChange: input.value - previousValue,
    netWorthDelta: input.value - previousValue,
    cashDelta: 0,
    income: 0,
    expense: 0,
    assetRevision: nextRevision,
    createdAt: now,
  }
  const responseJson = serializeResult(result)
  const guard = syncGuardParams(householdId, operationId)

  const statements: D1PreparedStatement[] = [
    db
      .prepare(
        `INSERT INTO asset_valuations (id, asset_id, household_id, value, valued_on, note, created_by, created_at)
         SELECT ?, ?, ?, ?, ?, ?, ?, ?
         WHERE ${SYNC_GUARD_SQL}
           AND EXISTS (
             SELECT 1 FROM assets WHERE id = ? AND household_id = ? AND status = 'active' AND revision = ?
           )`,
      )
      .bind(
        valuationId,
        assetId,
        householdId,
        input.value,
        input.valuedOn,
        note,
        actorUserId,
        now,
        ...guard,
        assetId,
        householdId,
        asset.revision,
      ),
    db
      .prepare(
        `UPDATE assets SET revision = revision + 1, updated_at = ?
         WHERE id = ? AND household_id = ? AND status = 'active' AND revision = ?
           AND EXISTS (SELECT 1 FROM asset_valuations WHERE id = ? AND household_id = ?)
           AND ${SYNC_GUARD_SQL}`,
      )
      .bind(now, assetId, householdId, asset.revision, valuationId, householdId, ...guard),
    db
      .prepare(
        `INSERT INTO audit_events (id, household_id, actor_user_id, action, entity_type, entity_id,
           before_json, after_json, created_at, operation_id)
         SELECT ?, ?, ?, 'asset.valuation', 'asset', ?, ?, ?, ?, ?
         WHERE EXISTS (SELECT 1 FROM asset_valuations WHERE id = ? AND household_id = ?)
           AND ${SYNC_GUARD_SQL}`,
      )
      .bind(
        auditId,
        householdId,
        actorUserId,
        assetId,
        JSON.stringify({ assetId, value: previousValue }),
        JSON.stringify({ assetId, valuationId, value: input.value, valuedOn: input.valuedOn }),
        now,
        operationId,
        valuationId,
        householdId,
        ...guard,
      ),
    db
      .prepare(
        `INSERT INTO change_log (household_id, entity_type, entity_id, revision, deleted, changed_at)
         SELECT ?, 'asset_valuation', ?, 1, 0, ?
         WHERE EXISTS (SELECT 1 FROM asset_valuations WHERE id = ? AND household_id = ?)
           AND ${SYNC_GUARD_SQL}`,
      )
      .bind(householdId, valuationId, now, valuationId, householdId, ...guard),
    db
      .prepare(
        `INSERT INTO change_log (household_id, entity_type, entity_id, revision, deleted, changed_at)
         SELECT ?, 'asset', ?, ?, 0, ?
         WHERE EXISTS (SELECT 1 FROM assets WHERE id = ? AND household_id = ? AND revision = ?)
           AND ${SYNC_GUARD_SQL}`,
      )
      .bind(householdId, assetId, nextRevision, now, assetId, householdId, nextRevision, ...guard),
    db
      .prepare(
        `INSERT INTO sync_operations (household_id, operation_id, user_id, entity_type, entity_id,
           result_revision, response_json, created_at)
         SELECT ?, ?, ?, 'asset_valuation', ?, ?, ?, ?
         WHERE EXISTS (SELECT 1 FROM asset_valuations WHERE id = ? AND household_id = ?)
           AND ${SYNC_GUARD_SQL}`,
      )
      .bind(
        householdId,
        operationId,
        actorUserId,
        valuationId,
        nextRevision,
        responseJson,
        now,
        valuationId,
        householdId,
        ...guard,
      ),
  ]

  const results = await runBatch(db, statements)
  if (changesAt(results, 0) === 0) {
    const stored = await replaySyncOperation<RecordAssetValuationResult>(
      drizzleDb,
      householdId,
      operationId,
    )
    if (stored) return stored
    throw conflictError('Asset valuation could not be recorded because the asset changed', { assetId })
  }
  return result
}
