/**
 * Phase 4 account management (FR-05, AC-15..AC-17):
 * create, update, balance-check preview, check/reconcile with explicit
 * correction type, and archive guards for goal links / remaining balance.
 *
 * Non-zero balance corrections reuse the Phase 3 atomic adjustment service
 * (and the detail-event service for a missing expense), so ledger integrity,
 * closed-period guards, pocket review flags, and audit trails stay in one place.
 */
import { conflictError, validationError } from '../../domain/errors'
import { assertPeriodOpen, monthOfDate } from '../../domain/period'
import { isPeriodStatus } from '../../domain/types'
import { AppError } from '../../shared/errors'
import {
  accountArchiveSchema,
  accountCreateSchema,
  accountReconcilePreviewSchema,
  accountReconcileSchema,
  accountUpdateSchema,
  type AccountArchiveResult,
  type AccountCreateInput,
  type AccountMutationResult,
  type AccountReconcilePreview,
  type AccountReconcileResult,
} from '../../shared/phase4'
import { createDb, type Db } from '../db/client'
import { getAccount, getBudgetPeriodByMonth, getSyncOperation } from '../db/queries'
import { recordDetailEvent } from './events'
import { recordAccountAdjustment } from './event-edit'
import {
  SYNC_GUARD_SQL,
  changesAt,
  conflictOrReplay,
  expectEnum,
  newId,
  parseInput,
  replaySyncOperation,
  resolveNow,
  runBatch,
  serializeResult,
  syncGuardParams,
} from './helpers'

type AccountRowLike = NonNullable<Awaited<ReturnType<typeof getAccount>>>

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
    throw validationError('Pemilik rekening harus anggota aktif ruang keluarga', { ownerUserId })
  }
  return ownerUserId
}

function accountState(account: Pick<AccountRowLike, 'id' | 'revision' | 'status' | 'cachedBalance' | 'lastCheckedAt'>) {
  return {
    accountId: account.id,
    revision: account.revision,
    status: account.status,
    cachedBalance: account.cachedBalance,
    lastCheckedAt: account.lastCheckedAt,
  }
}

function mapAccountType(value: string): AccountMutationResult['type'] {
  if (value === 'investment' || value === 'cash' || value === 'ewallet') return value
  return 'bank'
}

function accountMutationResult(
  account: {
    id: string
    name: string
    type: string
    providerId: string | null
    providerName: string | null
    isDedicatedPocket: boolean | number
    ownerUserId: string | null
    openingBalance: number
    openingDate: string
    cachedBalance: number
    lastCheckedAt: string | null
    status: string
    revision: number
    createdAt: string
  },
  operationId: string,
): AccountMutationResult {
  return {
    accountId: account.id,
    operationId,
    name: account.name,
    type: mapAccountType(account.type),
    providerId: account.providerId ?? null,
    providerName: account.providerName ?? null,
    isDedicatedPocket: Boolean(account.isDedicatedPocket),
    ownerUserId: account.ownerUserId,
    openingBalance: account.openingBalance,
    openingDate: account.openingDate,
    cachedBalance: account.cachedBalance,
    lastCheckedAt: account.lastCheckedAt,
    status: account.status === 'archived' ? 'archived' : 'active',
    revision: account.revision,
    createdAt: account.createdAt,
  }
}

// ---------------------------------------------------------------------------
// Create
// ---------------------------------------------------------------------------

export async function createAccount(
  db: D1Database,
  rawInput: AccountCreateInput,
): Promise<AccountMutationResult> {
  const input = parseInput(accountCreateSchema, rawInput, 'account create')
  const { householdId, actorUserId, operationId } = input
  const drizzleDb: Db = createDb(db)
  const replay = await replaySyncOperation<AccountMutationResult>(drizzleDb, householdId, operationId)
  if (replay) return replay

  if (
    input.ownerUserId !== undefined &&
    input.ownerUserId !== null &&
    input.ownerUserId !== actorUserId
  ) {
    throw new AppError('FORBIDDEN', 'Rekening pribadi hanya dapat dibuat untuk dirimu sendiri.', {
      ownerUserId: input.ownerUserId,
    })
  }
  const ownerUserId = await requireActiveOwner(db, householdId, input.ownerUserId)
  const providerId = input.type === 'cash' ? null : (input.providerId ?? null)
  const providerName = input.type === 'cash' ? null : (input.providerName ?? null)
  const isDedicatedPocket = input.type === 'investment' ? false : Boolean(input.isDedicatedPocket)
  const now = resolveNow(input.now)
  const accountId = newId()
  const auditId = newId()
  const result: AccountMutationResult = {
    accountId,
    operationId,
    name: input.name,
    type: input.type,
    providerId,
    providerName,
    isDedicatedPocket,
    ownerUserId,
    openingBalance: input.openingBalance,
    openingDate: input.openingDate,
    cachedBalance: input.openingBalance,
    lastCheckedAt: null,
    status: 'active',
    revision: 1,
    createdAt: now,
  }
  const responseJson = serializeResult(result)
  const guard = syncGuardParams(householdId, operationId)

  const statements: D1PreparedStatement[] = [
    db
      .prepare(
        `INSERT INTO accounts (id, household_id, name, type, provider_id, provider_name, is_dedicated_pocket,
           owner_user_id, opening_balance, opening_date, cached_balance, last_checked_at, status, archived_at,
           sort_order, revision, created_at, updated_at)
         SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, 'active', NULL,
           (SELECT COALESCE(MAX(sort_order), 0) + 1 FROM accounts WHERE household_id = ?),
           1, ?, ?
         WHERE ${SYNC_GUARD_SQL}`,
      )
      .bind(
        accountId,
        householdId,
        input.name,
        input.type,
        providerId,
        providerName,
        isDedicatedPocket ? 1 : 0,
        ownerUserId,
        input.openingBalance,
        input.openingDate,
        input.openingBalance,
        householdId,
        now,
        now,
        ...guard,
      ),
  ]

  const logSql = `INSERT INTO change_log (household_id, entity_type, entity_id, revision, deleted, changed_at)
    SELECT ?, 'account', ?, 1, 0, ?
    WHERE EXISTS (SELECT 1 FROM accounts WHERE id = ? AND household_id = ?)
      AND ${SYNC_GUARD_SQL}`
  statements.push(
    db
      .prepare(
        `INSERT INTO audit_events (id, household_id, actor_user_id, action, entity_type, entity_id,
           before_json, after_json, created_at, operation_id)
         SELECT ?, ?, ?, 'account.create', 'account', ?, NULL, ?, ?, ?
         WHERE EXISTS (SELECT 1 FROM accounts WHERE id = ? AND household_id = ?)
           AND ${SYNC_GUARD_SQL}`,
      )
      .bind(
        auditId,
        householdId,
        actorUserId,
        accountId,
        JSON.stringify({
          accountId,
          name: input.name,
          type: input.type,
          ownerUserId,
          openingBalance: input.openingBalance,
          openingDate: input.openingDate,
        }),
        now,
        operationId,
        accountId,
        householdId,
        ...guard,
      ),
    db.prepare(logSql).bind(householdId, accountId, now, accountId, householdId, ...guard),
    db
      .prepare(
        `INSERT INTO sync_operations (household_id, operation_id, user_id, entity_type, entity_id,
           result_revision, response_json, created_at)
         SELECT ?, ?, ?, 'account', ?, 1, ?, ?
         WHERE EXISTS (SELECT 1 FROM accounts WHERE id = ? AND household_id = ?)
           AND ${SYNC_GUARD_SQL}`,
      )
      .bind(householdId, operationId, actorUserId, accountId, responseJson, now, accountId, householdId, ...guard),
  )

  const results = await runBatch(db, statements)
  if (changesAt(results, 0) === 0) {
    return conflictOrReplay<AccountMutationResult>(drizzleDb, householdId, operationId)
  }
  return result
}

// ---------------------------------------------------------------------------
// Update
// ---------------------------------------------------------------------------

export async function updateAccount(
  db: D1Database,
  rawInput: unknown,
): Promise<AccountMutationResult> {
  const input = parseInput(accountUpdateSchema, rawInput, 'account update')
  const { householdId, actorUserId, operationId, accountId, baseRevision } = input
  const drizzleDb: Db = createDb(db)
  const replay = await replaySyncOperation<AccountMutationResult>(drizzleDb, householdId, operationId)
  if (replay) return replay

  const account = await getAccount(drizzleDb, householdId, accountId)
  if (!account) {
    throw validationError('Rekening tidak ditemukan di ruang keluarga ini', { accountId })
  }
  if (account.ownerUserId !== null && account.ownerUserId !== actorUserId) {
    throw new AppError('FORBIDDEN', 'Hanya pemilik rekening yang dapat memeriksa saldo rekening pribadi.', {
      accountId,
      ownerUserId: account.ownerUserId,
    })
  }
  if (account.status !== 'active') {
    throw validationError('Rekening yang sudah diarsipkan tidak dapat diubah', {
      accountId,
      status: account.status,
    })
  }
  if (account.revision !== baseRevision) {
    throw conflictError('Rekening sudah berubah di perangkat lain', {
      server: accountState(account),
    })
  }
  if (account.ownerUserId !== null && account.ownerUserId !== actorUserId) {
    throw new AppError('FORBIDDEN', 'Hanya pemilik rekening yang dapat mengubah detail rekening pribadi.', {
      accountId,
      ownerUserId: account.ownerUserId,
    })
  }
  if (
    input.ownerUserId !== undefined &&
    input.ownerUserId !== null &&
    input.ownerUserId !== actorUserId
  ) {
    throw new AppError('FORBIDDEN', 'Kepemilikan rekening pribadi tidak dapat dialihkan ke anggota lain.', {
      accountId,
      ownerUserId: input.ownerUserId,
    })
  }

  const nextName = input.name ?? account.name
  const nextType = input.type ?? mapAccountType(account.type)
  const nextProviderId =
    nextType === 'cash'
      ? null
      : input.providerId !== undefined
        ? input.providerId
        : (account.providerId ?? null)
  const nextProviderName =
    nextType === 'cash'
      ? null
      : input.providerName !== undefined
        ? input.providerName
        : (account.providerName ?? null)
  const nextIsDedicatedPocket =
    input.isDedicatedPocket !== undefined
      ? input.isDedicatedPocket
      : Boolean(account.isDedicatedPocket)
  if (nextIsDedicatedPocket && nextType === 'investment') {
    throw validationError('Rekening investasi tidak dapat dijadikan kantong khusus', { accountId })
  }
  if (Boolean(account.isDedicatedPocket) && !nextIsDedicatedPocket) {
    const linkedPocket = await db
      .prepare(
        `SELECT id, name FROM budget_items
         WHERE household_id = ? AND pocket_account_id = ? AND mode = 'summary_pocket'
         LIMIT 1`,
      )
      .bind(householdId, accountId)
      .first<{ id: string; name: string }>()
    if (linkedPocket) {
      throw validationError(
        `Kantong khusus masih terhubung ke pos "${linkedPocket.name}". Ubah pos tersebut terlebih dahulu.`,
        { accountId, budgetItemId: linkedPocket.id },
      )
    }
  }
  const nextOwner =
    input.ownerUserId !== undefined
      ? await requireActiveOwner(db, householdId, input.ownerUserId)
      : account.ownerUserId
  const nextRevision = account.revision + 1
  const now = resolveNow(input.now)
  const auditId = newId()
  const guard = syncGuardParams(householdId, operationId)
  const result = accountMutationResult(
    {
      id: account.id,
      name: nextName,
      type: nextType,
      providerId: nextProviderId,
      providerName: nextProviderName,
      isDedicatedPocket: nextIsDedicatedPocket,
      ownerUserId: nextOwner,
      openingBalance: account.openingBalance,
      openingDate: account.openingDate,
      cachedBalance: account.cachedBalance,
      lastCheckedAt: account.lastCheckedAt,
      status: account.status,
      revision: nextRevision,
      createdAt: account.createdAt,
    },
    operationId,
  )
  const responseJson = serializeResult(result)

  const statements: D1PreparedStatement[] = [
    db
      .prepare(
        `UPDATE accounts
         SET name = ?, type = ?, provider_id = ?, provider_name = ?, is_dedicated_pocket = ?,
             owner_user_id = ?, revision = revision + 1, updated_at = ?
         WHERE id = ? AND household_id = ? AND status = 'active' AND revision = ?
           AND ${SYNC_GUARD_SQL}`,
      )
      .bind(
        nextName,
        nextType,
        nextProviderId,
        nextProviderName,
        nextIsDedicatedPocket ? 1 : 0,
        nextOwner,
        now,
        accountId,
        householdId,
        baseRevision,
        ...guard,
      ),
    db
      .prepare(
        `INSERT INTO audit_events (id, household_id, actor_user_id, action, entity_type, entity_id,
           before_json, after_json, created_at, operation_id)
         SELECT ?, ?, ?, 'account.update', 'account', ?, ?, ?, ?, ?
         WHERE EXISTS (SELECT 1 FROM accounts WHERE id = ? AND household_id = ? AND revision = ?)
           AND ${SYNC_GUARD_SQL}`,
      )
      .bind(
        auditId,
        householdId,
        actorUserId,
        accountId,
        JSON.stringify({ name: account.name, type: account.type, ownerUserId: account.ownerUserId }),
        JSON.stringify({ name: nextName, type: nextType, ownerUserId: nextOwner }),
        now,
        operationId,
        accountId,
        householdId,
        nextRevision,
        ...guard,
      ),
    db
      .prepare(
        `INSERT INTO change_log (household_id, entity_type, entity_id, revision, deleted, changed_at)
         SELECT ?, 'account', ?, ?, 0, ?
         WHERE EXISTS (SELECT 1 FROM accounts WHERE id = ? AND household_id = ? AND revision = ?)
           AND ${SYNC_GUARD_SQL}`,
      )
      .bind(householdId, accountId, nextRevision, now, accountId, householdId, nextRevision, ...guard),
    db
      .prepare(
        `INSERT INTO sync_operations (household_id, operation_id, user_id, entity_type, entity_id,
           result_revision, response_json, created_at)
         SELECT ?, ?, ?, 'account', ?, ?, ?, ?
         WHERE EXISTS (SELECT 1 FROM accounts WHERE id = ? AND household_id = ? AND revision = ?)
           AND ${SYNC_GUARD_SQL}`,
      )
      .bind(
        householdId,
        operationId,
        actorUserId,
        accountId,
        nextRevision,
        responseJson,
        now,
        accountId,
        householdId,
        nextRevision,
        ...guard,
      ),
  ]

  const results = await runBatch(db, statements)
  if (changesAt(results, 0) === 0) {
    return conflictOrReplay<AccountMutationResult>(drizzleDb, householdId, operationId)
  }
  return result
}

// ---------------------------------------------------------------------------
// Balance check preview (FR-05: show difference before correction)
// ---------------------------------------------------------------------------

export async function previewAccountReconcile(
  db: D1Database,
  householdId: string,
  rawInput: unknown,
  actorUserId?: string,
): Promise<AccountReconcilePreview> {
  const input = parseInput(accountReconcilePreviewSchema, rawInput, 'account reconciliation preview')
  const drizzleDb: Db = createDb(db)
  const account = await getAccount(drizzleDb, householdId, input.accountId)
  if (!account) {
    throw validationError('Rekening tidak ditemukan di ruang keluarga ini', { accountId: input.accountId })
  }
  if (actorUserId && account.ownerUserId !== null && account.ownerUserId !== actorUserId) {
    throw new AppError('FORBIDDEN', 'Hanya pemilik rekening yang dapat memeriksa saldo rekening pribadi.', {
      accountId: account.id,
      ownerUserId: account.ownerUserId,
    })
  }
  const difference = input.actualBalance - account.cachedBalance
  return {
    accountId: account.id,
    recordedBalance: account.cachedBalance,
    actualBalance: input.actualBalance,
    difference,
    direction: difference > 0 ? 'increase' : difference < 0 ? 'decrease' : 'equal',
    requiresAdjustment: difference !== 0,
  }
}

// ---------------------------------------------------------------------------
// Reconcile / balance check save
// ---------------------------------------------------------------------------

interface ReconciliationRow {
  id: string
  account_id: string
  checked_on: string
  recorded_balance: number
  actual_balance: number
  difference: number
  adjustment_event_id: string | null
  note: string | null
  operation_id: string
}

async function findReconciliationByEvent(
  db: D1Database,
  householdId: string,
  eventId: string,
): Promise<ReconciliationRow | null> {
  return db
    .prepare(
      `SELECT id, account_id, checked_on, recorded_balance, actual_balance, difference,
              adjustment_event_id, note, operation_id
       FROM account_reconciliations
       WHERE household_id = ? AND adjustment_event_id = ?
       LIMIT 1`,
    )
    .bind(householdId, eventId)
    .first<ReconciliationRow>()
}

async function findReconciliationByOperation(
  db: D1Database,
  householdId: string,
  operationId: string,
): Promise<ReconciliationRow | null> {
  return db
    .prepare(
      `SELECT id, account_id, checked_on, recorded_balance, actual_balance, difference,
              adjustment_event_id, note, operation_id
       FROM account_reconciliations
       WHERE household_id = ? AND operation_id = ?
       LIMIT 1`,
    )
    .bind(householdId, operationId)
    .first<ReconciliationRow>()
}

function mapStoredReconcileResult(
  syncOpResponse: Record<string, unknown>,
  reconciliation: ReconciliationRow,
): AccountReconcileResult {
  const correctionTypeRaw = syncOpResponse.correctionType
  const correctionType: AccountReconcileResult['correctionType'] =
    correctionTypeRaw === 'missing_expense' || correctionTypeRaw === 'adjustment'
      ? correctionTypeRaw
      : reconciliation.difference === 0
        ? 'check'
        : reconciliation.adjustment_event_id
          ? 'adjustment'
          : 'check'
  const balanceAfterRaw =
    typeof syncOpResponse.accountBalanceAfter === 'number'
      ? syncOpResponse.accountBalanceAfter
      : Array.isArray(syncOpResponse.accountBalances)
        ? (() => {
            const balances = syncOpResponse.accountBalances as Array<{
              accountId?: string
              balanceAfter?: number | null
            }>
            const match = balances.find((entry) => entry.accountId === reconciliation.account_id) ?? balances[0]
            return typeof match?.balanceAfter === 'number' ? match.balanceAfter : null
          })()
        : null
  const snapshots = Array.isArray(syncOpResponse.snapshotsMarkedNeedsReview)
    ? (syncOpResponse.snapshotsMarkedNeedsReview as string[])
    : []
  const statusRaw = syncOpResponse.status
  const status: AccountReconcileResult['status'] =
    statusRaw === 'scheduled' ? 'scheduled' : correctionType === 'check' ? 'checked' : 'corrected'
  const operationId = typeof syncOpResponse.operationId === 'string' ? syncOpResponse.operationId : reconciliation.operation_id
  return {
    reconciliationId: reconciliation.id,
    accountId: reconciliation.account_id,
    operationId,
    recordedBalance: reconciliation.recorded_balance,
    actualBalance: reconciliation.actual_balance,
    difference: reconciliation.difference,
    balanceAfter: balanceAfterRaw,
    checkedOn: reconciliation.checked_on,
    correctionType,
    adjustmentEventId: reconciliation.adjustment_event_id,
    status,
    snapshotsMarkedNeedsReview: snapshots,
  }
}

export async function reconcileAccount(
  db: D1Database,
  rawInput: unknown,
): Promise<AccountReconcileResult> {
  const input = parseInput(accountReconcileSchema, rawInput, 'account reconciliation')
  const { householdId, actorUserId, operationId, accountId, occurredOn, actualBalance } = input
  const drizzleDb: Db = createDb(db)

  // Replay detection across the three correction paths before reading the
  // current balance (the balance may already include the correction).
  const existingSync = await getSyncOperation(drizzleDb, householdId, operationId)
  if (existingSync) {
    const parsed = JSON.parse(existingSync.responseJson) as Record<string, unknown>
    if (typeof parsed.reconciliationId === 'string' && typeof parsed.correctionType === 'string') {
      return parsed as unknown as AccountReconcileResult
    }
    if (typeof parsed.eventId === 'string') {
      const reconciliation = await findReconciliationByEvent(db, householdId, parsed.eventId)
      if (reconciliation) return mapStoredReconcileResult(parsed, reconciliation)
    }
    const fromOperation = await findReconciliationByOperation(db, householdId, operationId)
    if (fromOperation) {
      return mapStoredReconcileResult(parsed, fromOperation)
    }
  }

  const account = await getAccount(drizzleDb, householdId, accountId)
  if (!account) {
    throw validationError('Rekening tidak ditemukan di ruang keluarga ini', { accountId })
  }
  if (account.ownerUserId !== null && account.ownerUserId !== actorUserId) {
    throw new AppError('FORBIDDEN', 'Hanya pemilik rekening yang dapat memeriksa saldo rekening pribadi.', {
      accountId,
      ownerUserId: account.ownerUserId,
    })
  }
  if (account.status !== 'active') {
    throw validationError('Rekening yang sudah diarsipkan tidak dapat diperiksa', {
      accountId,
      status: account.status,
    })
  }
  if (occurredOn > input.today) {
    throw validationError('Tanggal pemeriksaan tidak boleh di masa depan', {
      occurredOn,
      today: input.today,
    })
  }

  const recordedBalance = account.cachedBalance
  const difference = actualBalance - recordedBalance
  const correctionType = input.correctionType ?? 'adjustment'
  const now = resolveNow(input.now)
  const guard = syncGuardParams(householdId, operationId)

  // 1. Equal balances: record the check only, no ledger event.
  if (difference === 0) {
    const checkMonth = monthOfDate(occurredOn)
    const checkPeriod = await getBudgetPeriodByMonth(drizzleDb, householdId, checkMonth)
    if (checkPeriod) {
      assertPeriodOpen(expectEnum(isPeriodStatus, checkPeriod.status, 'budget_periods.status'), {
        periodId: checkPeriod.id,
        month: checkMonth,
      })
    }
    const reconciliationId = newId()
    const nextRevision = account.revision + 1
    const result: AccountReconcileResult = {
      reconciliationId,
      accountId,
      operationId,
      recordedBalance,
      actualBalance,
      difference: 0,
      balanceAfter: recordedBalance,
      checkedOn: occurredOn,
      correctionType: 'check',
      adjustmentEventId: null,
      status: 'checked',
      snapshotsMarkedNeedsReview: [],
    }
    const responseJson = serializeResult(result)
    const statements: D1PreparedStatement[] = [
      db
        .prepare(
          `INSERT INTO account_reconciliations (id, household_id, account_id, checked_on, recorded_balance,
             actual_balance, difference, adjustment_event_id, note, created_by, created_at, operation_id)
           SELECT ?, ?, ?, ?, ?, ?, 0, NULL, ?, ?, ?, ?
           WHERE ${SYNC_GUARD_SQL}
             AND EXISTS (
               SELECT 1 FROM accounts WHERE id = ? AND household_id = ? AND status = 'active' AND revision = ?
             )
             AND NOT EXISTS (
               SELECT 1 FROM budget_periods WHERE household_id = ? AND month = ? AND status = 'closed'
             )`,
        )
        .bind(
          reconciliationId,
          householdId,
          accountId,
          occurredOn,
          recordedBalance,
          recordedBalance,
          input.note ?? null,
          actorUserId,
          now,
          operationId,
          ...guard,
          accountId,
          householdId,
          account.revision,
          householdId,
          checkMonth,
        ),
      db
        .prepare(
          `UPDATE accounts
           SET last_checked_at = ?, revision = revision + 1, updated_at = ?
           WHERE id = ? AND household_id = ? AND status = 'active' AND revision = ?
             AND EXISTS (SELECT 1 FROM account_reconciliations WHERE id = ? AND household_id = ?)
             AND ${SYNC_GUARD_SQL}`,
        )
        .bind(occurredOn, now, accountId, householdId, account.revision, reconciliationId, householdId, ...guard),
      db
        .prepare(
          `INSERT INTO audit_events (id, household_id, actor_user_id, action, entity_type, entity_id,
             before_json, after_json, created_at, operation_id)
           SELECT ?, ?, ?, 'account.reconcile', 'account', ?, ?, ?, ?, ?
           WHERE EXISTS (SELECT 1 FROM account_reconciliations WHERE id = ? AND household_id = ?)
             AND ${SYNC_GUARD_SQL}`,
        )
        .bind(
          newId(),
          householdId,
          actorUserId,
          accountId,
          JSON.stringify({
            lastCheckedAt: account.lastCheckedAt,
            cachedBalance: recordedBalance,
          }),
          JSON.stringify({
            lastCheckedAt: occurredOn,
            cachedBalance: recordedBalance,
            actualBalance,
            difference: 0,
            correctionType: 'check',
            reconciliationId,
          }),
          now,
          operationId,
          reconciliationId,
          householdId,
          ...guard,
        ),
      db
        .prepare(
          `INSERT INTO change_log (household_id, entity_type, entity_id, revision, deleted, changed_at)
           SELECT ?, 'account', ?, ?, 0, ?
           WHERE EXISTS (SELECT 1 FROM accounts WHERE id = ? AND household_id = ? AND revision = ?)
             AND ${SYNC_GUARD_SQL}`,
        )
        .bind(householdId, accountId, nextRevision, now, accountId, householdId, nextRevision, ...guard),
      db
        .prepare(
          `INSERT INTO sync_operations (household_id, operation_id, user_id, entity_type, entity_id,
             result_revision, response_json, created_at)
           SELECT ?, ?, ?, 'account', ?, ?, ?, ?
           WHERE EXISTS (SELECT 1 FROM accounts WHERE id = ? AND household_id = ? AND revision = ?)
             AND ${SYNC_GUARD_SQL}`,
        )
        .bind(
          householdId,
          operationId,
          actorUserId,
          accountId,
          nextRevision,
          responseJson,
          now,
          accountId,
          householdId,
          nextRevision,
          ...guard,
        ),
    ]
    const results = await runBatch(db, statements)
    if (changesAt(results, 0) === 0) {
      return conflictOrReplay<AccountReconcileResult>(drizzleDb, householdId, operationId)
    }
    return result
  }

  // 2. Missing expense correction: record one linked detail expense, then the
  //    check metadata row. The expense service owns pocket/period guards.
  if (correctionType === 'missing_expense') {
    if (difference > 0) {
      throw validationError(
        'Koreksi pengeluaran terlewat hanya untuk saldo nyata yang lebih rendah dari saldo tercatat',
        { recordedBalance, actualBalance, difference },
      )
    }
    if (!input.budgetItemId) {
      throw validationError('Pilih pos pengeluaran untuk mencatat pengeluaran yang terlewat', {
        budgetItemId: null,
      })
    }
    const detail = await recordDetailEvent(db, {
      householdId,
      actorUserId,
      operationId,
      today: input.today,
      now: input.now,
      kind: 'expense',
      accountId,
      amount: -difference,
      occurredOn,
      budgetItemId: input.budgetItemId,
      description: input.description ?? 'Pengeluaran belum tercatat (koreksi saldo)',
      note: input.note ?? null,
    })
    const checkOpId = `${operationId}:chk`
    const existingCheck = await findReconciliationByOperation(db, householdId, checkOpId)
    if (existingCheck) {
      const storedSync = await getSyncOperation(drizzleDb, householdId, checkOpId)
      const parsed = storedSync ? (JSON.parse(storedSync.responseJson) as Record<string, unknown>) : {}
      return mapStoredReconcileResult(
        {
          ...parsed,
          accountBalanceAfter: detail.accountBalanceAfter,
          snapshotsMarkedNeedsReview: detail.snapshotsMarkedNeedsReview,
        },
        existingCheck,
      )
    }
    const fresh = await getAccount(drizzleDb, householdId, accountId)
    if (!fresh) {
      throw validationError('Rekening tidak ditemukan di ruang keluarga ini', { accountId })
    }
    const reconciliationId = newId()
    const nextRevision = fresh.revision + 1
    const result: AccountReconcileResult = {
      reconciliationId,
      accountId,
      operationId,
      recordedBalance,
      actualBalance,
      difference,
      balanceAfter: fresh.cachedBalance,
      checkedOn: occurredOn,
      correctionType: 'missing_expense',
      adjustmentEventId: detail.eventId,
      status: 'corrected',
      snapshotsMarkedNeedsReview: detail.snapshotsMarkedNeedsReview,
    }
    const responseJson = serializeResult(result)
    const checkGuard = syncGuardParams(householdId, checkOpId)
    const statements: D1PreparedStatement[] = [
      db
        .prepare(
          `INSERT INTO account_reconciliations (id, household_id, account_id, checked_on, recorded_balance,
             actual_balance, difference, adjustment_event_id, note, created_by, created_at, operation_id)
           SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
           WHERE EXISTS (SELECT 1 FROM financial_events WHERE id = ? AND household_id = ?)
             AND EXISTS (
               SELECT 1 FROM accounts WHERE id = ? AND household_id = ? AND status = 'active' AND revision = ?
             )
             AND ${SYNC_GUARD_SQL}
             AND NOT EXISTS (
               SELECT 1 FROM account_reconciliations WHERE household_id = ? AND operation_id = ?
             )`,
        )
        .bind(
          reconciliationId,
          householdId,
          accountId,
          occurredOn,
          recordedBalance,
          actualBalance,
          difference,
          detail.eventId,
          input.note ?? null,
          actorUserId,
          now,
          checkOpId,
          detail.eventId,
          householdId,
          accountId,
          householdId,
          fresh.revision,
          ...checkGuard,
          householdId,
          checkOpId,
        ),
      db
        .prepare(
          `UPDATE accounts
           SET last_checked_at = ?, revision = revision + 1, updated_at = ?
           WHERE id = ? AND household_id = ? AND status = 'active' AND revision = ?
             AND EXISTS (SELECT 1 FROM account_reconciliations WHERE id = ? AND household_id = ?)
             AND ${SYNC_GUARD_SQL}`,
        )
        .bind(occurredOn, now, accountId, householdId, fresh.revision, reconciliationId, householdId, ...checkGuard),
      db
        .prepare(
          `INSERT INTO audit_events (id, household_id, actor_user_id, action, entity_type, entity_id,
             before_json, after_json, created_at, operation_id)
           SELECT ?, ?, ?, 'account.reconcile', 'account', ?, ?, ?, ?, ?
           WHERE EXISTS (SELECT 1 FROM account_reconciliations WHERE id = ? AND household_id = ?)
             AND ${SYNC_GUARD_SQL}`,
        )
        .bind(
          newId(),
          householdId,
          actorUserId,
          accountId,
          JSON.stringify({
            lastCheckedAt: fresh.lastCheckedAt,
            cachedBalance: recordedBalance,
          }),
          JSON.stringify({
            lastCheckedAt: occurredOn,
            cachedBalance: fresh.cachedBalance,
            actualBalance,
            difference,
            correctionType: 'missing_expense',
            adjustmentEventId: detail.eventId,
            reconciliationId,
          }),
          now,
          checkOpId,
          reconciliationId,
          householdId,
          ...checkGuard,
        ),
      db
        .prepare(
          `INSERT INTO change_log (household_id, entity_type, entity_id, revision, deleted, changed_at)
           SELECT ?, 'account', ?, ?, 0, ?
           WHERE EXISTS (SELECT 1 FROM accounts WHERE id = ? AND household_id = ? AND revision = ?)
             AND ${SYNC_GUARD_SQL}`,
        )
        .bind(householdId, accountId, nextRevision, now, accountId, householdId, nextRevision, ...checkGuard),
      db
        .prepare(
          `INSERT INTO sync_operations (household_id, operation_id, user_id, entity_type, entity_id,
             result_revision, response_json, created_at)
           SELECT ?, ?, ?, 'account', ?, ?, ?, ?
           WHERE EXISTS (SELECT 1 FROM accounts WHERE id = ? AND household_id = ? AND revision = ?)
             AND ${SYNC_GUARD_SQL}`,
        )
        .bind(
          householdId,
          checkOpId,
          actorUserId,
          accountId,
          nextRevision,
          responseJson,
          now,
          accountId,
          householdId,
          nextRevision,
          ...checkGuard,
        ),
    ]
    const results = await runBatch(db, statements)
    if (changesAt(results, 0) === 0) {
      const raced = await findReconciliationByEvent(db, householdId, detail.eventId)
      if (raced) return mapStoredReconcileResult({ ...result }, raced)
      throw conflictError('Pemeriksaan saldo tidak dapat disimpan karena rekening berubah', {
        accountId,
        server: accountState(fresh),
      })
    }
    return result
  }

  // 3. Balance adjustment: reuse the ledger adjustment service (not spending
  //    or income automatically), then map its reconciliation row.
  const adjustment = await recordAccountAdjustment(db, {
    householdId,
    actorUserId,
    operationId,
    today: input.today,
    now: input.now,
    accountId,
    amount: difference,
    occurredOn,
    description: input.description ?? 'Koreksi saldo',
    note: input.note ?? null,
  })
  const reconciliation = await findReconciliationByEvent(db, householdId, adjustment.eventId)
  const balanceAfter =
    adjustment.accountBalances.find((entry) => entry.accountId === accountId)?.balanceAfter ?? null
  return {
    reconciliationId: reconciliation?.id ?? null,
    accountId,
    operationId,
    recordedBalance: reconciliation?.recorded_balance ?? recordedBalance,
    actualBalance: reconciliation?.actual_balance ?? actualBalance,
    difference: reconciliation?.difference ?? difference,
    balanceAfter,
    checkedOn: occurredOn,
    correctionType: 'adjustment',
    adjustmentEventId: adjustment.eventId,
    status: adjustment.status === 'scheduled' ? 'scheduled' : 'corrected',
    snapshotsMarkedNeedsReview: adjustment.snapshotsMarkedNeedsReview,
  }
}

// ---------------------------------------------------------------------------
// Archive (blocked while supporting goals or holding a balance)
// ---------------------------------------------------------------------------

interface ActiveAllocationRow {
  goal_id: string
  goal_name: string
  amount: number
}

export async function archiveAccount(
  db: D1Database,
  rawInput: unknown,
): Promise<AccountArchiveResult> {
  const input = parseInput(accountArchiveSchema, rawInput, 'account archive')
  const { householdId, actorUserId, operationId, accountId, baseRevision } = input
  const drizzleDb: Db = createDb(db)
  const replay = await replaySyncOperation<AccountArchiveResult>(drizzleDb, householdId, operationId)
  if (replay) return replay

  const account = await getAccount(drizzleDb, householdId, accountId)
  if (!account) {
    throw validationError('Rekening tidak ditemukan di ruang keluarga ini', { accountId })
  }
  if (account.ownerUserId !== null && account.ownerUserId !== actorUserId) {
    throw new AppError('FORBIDDEN', 'Hanya pemilik rekening yang dapat memeriksa saldo rekening pribadi.', {
      accountId,
      ownerUserId: account.ownerUserId,
    })
  }
  if (account.status !== 'active') {
    throw validationError('Rekening sudah diarsipkan', { accountId, status: account.status })
  }
  if (account.revision !== baseRevision) {
    throw conflictError('Rekening sudah berubah di perangkat lain', {
      server: accountState(account),
    })
  }
  if (account.ownerUserId !== null && account.ownerUserId !== actorUserId) {
    throw new AppError('FORBIDDEN', 'Hanya pemilik rekening yang dapat mengarsipkan rekening pribadi.', {
      accountId,
      ownerUserId: account.ownerUserId,
    })
  }

  const allocationResult = await db
    .prepare(
      `SELECT ga.goal_id, g.name AS goal_name, CAST(SUM(ga.amount) AS INTEGER) AS amount
       FROM goal_allocations ga
       JOIN goals g ON g.id = ga.goal_id AND g.household_id = ga.household_id
       WHERE ga.household_id = ? AND ga.account_id = ? AND ga.status = 'active'
       GROUP BY ga.goal_id, g.name
       ORDER BY g.created_at, ga.goal_id`,
    )
    .bind(householdId, accountId)
    .all<ActiveAllocationRow>()
  const activeAllocations = allocationResult.results.map((row) => ({
    goalId: row.goal_id,
    goalName: row.goal_name,
    amount: Number(row.amount),
  }))
  const activeAllocatedAmount = activeAllocations.reduce((sum, row) => sum + row.amount, 0)
  const hasGoalLinks = activeAllocations.length > 0
  const hasBalance = account.cachedBalance !== 0
  if (hasGoalLinks || hasBalance) {
    throw new AppError(
      'CONFLICT',
      hasGoalLinks
        ? 'Rekening masih menopang tujuan aktif dan belum dapat diarsipkan'
        : 'Saldo rekening belum dipindahkan dan belum dapat diarsipkan',
      {
        reason: hasGoalLinks ? 'ACTIVE_GOAL_ALLOCATIONS' : 'NON_ZERO_BALANCE',
        accountId,
        balance: account.cachedBalance,
        activeAllocatedAmount,
        goalNames: activeAllocations.map((row) => row.goalName),
        goals: activeAllocations,
        server: accountState(account),
      },
    )
  }

  const nextRevision = account.revision + 1
  const now = resolveNow(input.now)
  const archivedAt = now
  const result: AccountArchiveResult = {
    accountId,
    operationId,
    status: 'archived',
    archivedAt,
    revision: nextRevision,
  }
  const responseJson = serializeResult(result)
  const guard = syncGuardParams(householdId, operationId)

  const statements: D1PreparedStatement[] = [
    db
      .prepare(
        `UPDATE accounts
         SET status = 'archived', archived_at = ?, revision = revision + 1, updated_at = ?
         WHERE id = ? AND household_id = ? AND status = 'active' AND revision = ?
           AND cached_balance = 0
           AND NOT EXISTS (
             SELECT 1 FROM goal_allocations
             WHERE household_id = ? AND account_id = ? AND status = 'active'
           )
           AND ${SYNC_GUARD_SQL}`,
      )
      .bind(archivedAt, now, accountId, householdId, baseRevision, householdId, accountId, ...guard),
    db
      .prepare(
        `INSERT INTO audit_events (id, household_id, actor_user_id, action, entity_type, entity_id,
           before_json, after_json, created_at, operation_id)
         SELECT ?, ?, ?, 'account.archive', 'account', ?, ?, ?, ?, ?
         WHERE EXISTS (
           SELECT 1 FROM accounts WHERE id = ? AND household_id = ? AND status = 'archived' AND revision = ?
         )
           AND ${SYNC_GUARD_SQL}`,
      )
      .bind(
        newId(),
        householdId,
        actorUserId,
        accountId,
        JSON.stringify(accountState(account)),
        JSON.stringify({ accountId, status: 'archived', archivedAt, revision: nextRevision }),
        now,
        operationId,
        accountId,
        householdId,
        nextRevision,
        ...guard,
      ),
    db
      .prepare(
        `INSERT INTO change_log (household_id, entity_type, entity_id, revision, deleted, changed_at)
         SELECT ?, 'account', ?, ?, 0, ?
         WHERE EXISTS (SELECT 1 FROM accounts WHERE id = ? AND household_id = ? AND revision = ?)
           AND ${SYNC_GUARD_SQL}`,
      )
      .bind(householdId, accountId, nextRevision, now, accountId, householdId, nextRevision, ...guard),
    db
      .prepare(
        `INSERT INTO sync_operations (household_id, operation_id, user_id, entity_type, entity_id,
           result_revision, response_json, created_at)
         SELECT ?, ?, ?, 'account', ?, ?, ?, ?
         WHERE EXISTS (SELECT 1 FROM accounts WHERE id = ? AND household_id = ? AND revision = ?)
           AND ${SYNC_GUARD_SQL}`,
      )
      .bind(
        householdId,
        operationId,
        actorUserId,
        accountId,
        nextRevision,
        responseJson,
        now,
        accountId,
        householdId,
        nextRevision,
        ...guard,
      ),
  ]

  const results = await runBatch(db, statements)
  if (changesAt(results, 0) === 0) {
    return conflictOrReplay<AccountArchiveResult>(drizzleDb, householdId, operationId)
  }
  return result
}
