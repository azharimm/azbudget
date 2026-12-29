/**
 * Atomic backup import into an empty household (FR-10, AC-28, AC-29).
 *
 * The whole import is one D1 batch():
 *   1. `PRAGMA defer_foreign_keys = ON` so self-referencing rows (refund
 *      chains, report base versions) can be inserted in file order while every
 *      foreign key is still verified at commit.
 *   2. An idempotency row is inserted ONLY when the household has no financial
 *      data and the operation id is new. Every later statement is guarded by
 *      the existence of that row, so a failed guard leaves the database untouched.
 *   3. All rows are inserted in dependency order; any constraint failure rolls
 *      back the entire batch, including the idempotency row (AC-29).
 */
import { conflictError, validationError } from '../../domain/errors'
import { isAppError } from '../../shared/errors'
import {
  importBackupInputSchema,
  type ImportBackupDataParsed,
  type ImportBackupInput,
} from '../../shared/inputs'
import { createDb, type Db } from '../db/client'
import { getHousehold, getSyncOperation } from '../db/queries'
import {
  changesAt,
  newId,
  parseInput,
  replaySyncOperation,
  resolveNow,
  runBatch,
  serializeResult,
} from './helpers'

export interface ImportBackupResult {
  operationId: string
  householdId: string
  importedAt: string
  counts: Record<string, number>
  totalRows: number
}

const HOUSEHOLD_DATA_TABLES = [
  'budget_periods',
  'budget_items',
  'budget_revisions',
  'funding_records',
  'summary_reports',
  'accounts',
  'financial_events',
  'event_entries',
  'account_reconciliations',
  'goals',
  'goal_allocations',
  'goal_allocation_events',
  'assets',
  'asset_valuations',
  'liabilities',
  'liability_snapshots',
  'monthly_reviews',
] as const

function emptyHouseholdSql(): string {
  return HOUSEHOLD_DATA_TABLES.map((table) => `NOT EXISTS (SELECT 1 FROM ${table} WHERE household_id = ?)`).join(
    ' AND ',
  )
}

function requireRefs(
  label: string,
  value: string | null | undefined,
  allowed: ReadonlySet<string>,
): void {
  if (value === null || value === undefined) return
  if (!allowed.has(value)) {
    throw validationError('Import contains a reference outside the imported household data', {
      field: label,
      value,
    })
  }
}

export function assertImportReferences(data: ImportBackupDataParsed): void {
  const periodIds = new Set(data.budgetPeriods.map((row) => row.id))
  const itemIds = new Set(data.budgetItems.map((row) => row.id))
  const accountIds = new Set(data.accounts.map((row) => row.id))
  const goalIds = new Set(data.goals.map((row) => row.id))
  const reportIds = new Set(data.summaryReports.map((row) => row.id))
  const eventIds = new Set(data.financialEvents.map((row) => row.id))
  const assetIds = new Set(data.assets.map((row) => row.id))
  const liabilityIds = new Set(data.liabilities.map((row) => row.id))
  const allocationIds = new Set(data.goalAllocations.map((row) => row.id))

  for (const item of data.budgetItems) {
    requireRefs('budgetItems.periodId', item.periodId, periodIds)
    requireRefs('budgetItems.pocketAccountId', item.pocketAccountId, accountIds)
    requireRefs('budgetItems.goalId', item.goalId, goalIds)
  }
  for (const revision of data.budgetRevisions) {
    requireRefs('budgetRevisions.itemId', revision.itemId, itemIds)
  }
  for (const funding of data.fundingRecords) {
    requireRefs('fundingRecords.periodId', funding.periodId, periodIds)
    requireRefs('fundingRecords.itemId', funding.itemId, itemIds)
    requireRefs('fundingRecords.sourceAccountId', funding.sourceAccountId, accountIds)
    requireRefs('fundingRecords.sourceEventId', funding.sourceEventId, eventIds)
  }
  for (const report of data.summaryReports) {
    requireRefs('summaryReports.periodId', report.periodId, periodIds)
    requireRefs('summaryReports.itemId', report.itemId, itemIds)
    requireRefs('summaryReports.baseReportId', report.baseReportId, reportIds)
  }
  for (const event of data.financialEvents) {
    requireRefs('financialEvents.periodId', event.periodId, periodIds)
    requireRefs('financialEvents.budgetItemId', event.budgetItemId, itemIds)
    requireRefs('financialEvents.goalId', event.goalId, goalIds)
    requireRefs('financialEvents.refundOfEventId', event.refundOfEventId, eventIds)
  }
  for (const entry of data.eventEntries) {
    requireRefs('eventEntries.eventId', entry.eventId, eventIds)
    requireRefs('eventEntries.accountId', entry.accountId, accountIds)
    requireRefs('eventEntries.assetId', entry.assetId, assetIds)
    requireRefs('eventEntries.liabilityId', entry.liabilityId, liabilityIds)
  }
  for (const reconciliation of data.accountReconciliations) {
    requireRefs('accountReconciliations.accountId', reconciliation.accountId, accountIds)
    requireRefs('accountReconciliations.adjustmentEventId', reconciliation.adjustmentEventId, eventIds)
  }
  for (const allocation of data.goalAllocations) {
    requireRefs('goalAllocations.goalId', allocation.goalId, goalIds)
    requireRefs('goalAllocations.accountId', allocation.accountId, accountIds)
  }
  for (const allocationEvent of data.goalAllocationEvents) {
    requireRefs('goalAllocationEvents.goalId', allocationEvent.goalId, goalIds)
    requireRefs('goalAllocationEvents.allocationId', allocationEvent.allocationId, allocationIds)
    requireRefs('goalAllocationEvents.accountId', allocationEvent.accountId, accountIds)
    requireRefs('goalAllocationEvents.eventId', allocationEvent.eventId, eventIds)
  }
  for (const valuation of data.assetValuations) {
    requireRefs('assetValuations.assetId', valuation.assetId, assetIds)
  }
  for (const snapshot of data.liabilitySnapshots) {
    requireRefs('liabilitySnapshots.liabilityId', snapshot.liabilityId, liabilityIds)
  }
  for (const review of data.monthlyReviews) {
    requireRefs('monthlyReviews.periodId', review.periodId, periodIds)
  }
  for (const ack of data.reviewAcknowledgements) {
    requireRefs('reviewAcknowledgements.periodId', ack.periodId, periodIds)
  }
}

export async function importBackup(
  db: D1Database,
  rawInput: ImportBackupInput,
): Promise<ImportBackupResult> {
  const input = parseInput(importBackupInputSchema, rawInput, 'backup import')
  const { householdId, actorUserId, operationId, data } = input
  const drizzleDb: Db = createDb(db)

  const replay = await replaySyncOperation<ImportBackupResult>(drizzleDb, householdId, operationId)
  if (replay) return replay

  const household = await getHousehold(drizzleDb, householdId)
  if (!household) {
    throw validationError('Household was not found', { householdId })
  }
  assertImportReferences(data)

  const now = resolveNow(input.now)
  const counts: Record<string, number> = {
    budgetPeriods: data.budgetPeriods.length,
    budgetItems: data.budgetItems.length,
    budgetRevisions: data.budgetRevisions.length,
    fundingRecords: data.fundingRecords.length,
    summaryReports: data.summaryReports.length,
    accounts: data.accounts.length,
    financialEvents: data.financialEvents.length,
    eventEntries: data.eventEntries.length,
    accountReconciliations: data.accountReconciliations.length,
    goals: data.goals.length,
    goalAllocations: data.goalAllocations.length,
    goalAllocationEvents: data.goalAllocationEvents.length,
    assets: data.assets.length,
    assetValuations: data.assetValuations.length,
    liabilities: data.liabilities.length,
    liabilitySnapshots: data.liabilitySnapshots.length,
    monthlyReviews: data.monthlyReviews.length,
    reviewAcknowledgements: data.reviewAcknowledgements.length,
  }
  const totalRows = Object.values(counts).reduce((sum, count) => sum + count, 0)
  const result: ImportBackupResult = {
    operationId,
    householdId,
    importedAt: now,
    counts,
    totalRows,
  }
  const responseJson = serializeResult(result)

  const statements: D1PreparedStatement[] = []
  const guardParams: [string, string] = [householdId, operationId]
  const guardSql = `EXISTS (
    SELECT 1 FROM sync_operations
    WHERE household_id = ? AND operation_id = ? AND entity_type = 'backup_import'
  )`

  // 0. Defer FK verification until COMMIT so file order does not matter.
  statements.push(db.prepare('PRAGMA defer_foreign_keys = ON'))

  // 1. Idempotency + emptiness gate. This is the only statement that can create
  //    the guard row; every later statement requires it to exist.
  statements.push(
    db
      .prepare(
        `INSERT INTO sync_operations (household_id, operation_id, user_id, entity_type, entity_id,
           result_revision, response_json, created_at)
         SELECT ?, ?, ?, 'backup_import', NULL, 0, ?, ?
         WHERE NOT EXISTS (
             SELECT 1 FROM sync_operations WHERE household_id = ? AND operation_id = ?
           )
           AND ${emptyHouseholdSql()}`,
      )
      .bind(
        householdId,
        operationId,
        actorUserId,
        responseJson,
        now,
        householdId,
        operationId,
        ...HOUSEHOLD_DATA_TABLES.map(() => householdId),
      ),
  )

  const addRows = (table: string, columns: readonly string[], rows: ReadonlyArray<ReadonlyArray<unknown>>) => {
    if (rows.length === 0) return
    const placeholders = columns.map(() => '?').join(', ')
    const sql = `INSERT INTO ${table} (${columns.join(', ')}) SELECT ${placeholders} WHERE ${guardSql}`
    for (const row of rows) {
      statements.push(db.prepare(sql).bind(...row, ...guardParams))
    }
  }

  addRows(
    'goals',
    [
      'id',
      'household_id',
      'name',
      'target_amount',
      'target_date',
      'owner_user_id',
      'note',
      'status',
      'completed_at',
      'revision',
      'created_at',
      'updated_at',
    ],
    data.goals.map((row) => [
      row.id,
      row.householdId,
      row.name,
      row.targetAmount,
      row.targetDate,
      row.ownerUserId,
      row.note,
      row.status,
      row.completedAt,
      row.revision,
      row.createdAt,
      row.updatedAt,
    ]),
  )

  addRows(
    'accounts',
    [
      'id',
      'household_id',
      'name',
      'type',
      'provider_id',
      'provider_name',
      'is_dedicated_pocket',
      'owner_user_id',
      'opening_balance',
      'opening_date',
      'cached_balance',
      'last_checked_at',
      'status',
      'archived_at',
      'sort_order',
      'revision',
      'created_at',
      'updated_at',
    ],
    data.accounts.map((row) => [
      row.id,
      row.householdId,
      row.name,
      row.type,
      row.providerId ?? null,
      row.providerName ?? null,
      row.isDedicatedPocket ? 1 : 0,
      row.ownerUserId,
      row.openingBalance,
      row.openingDate,
      row.cachedBalance,
      row.lastCheckedAt,
      row.status,
      row.archivedAt,
      row.sortOrder,
      row.revision,
      row.createdAt,
      row.updatedAt,
    ]),
  )

  addRows(
    'budget_periods',
    [
      'id',
      'household_id',
      'month',
      'status',
      'closed_at',
      'closed_by',
      'close_completeness',
      'reopen_count',
      'revision',
      'created_at',
      'updated_at',
    ],
    data.budgetPeriods.map((row) => [
      row.id,
      row.householdId,
      row.month,
      row.status,
      row.closedAt,
      row.closedBy,
      row.closeCompleteness,
      row.reopenCount,
      row.revision,
      row.createdAt,
      row.updatedAt,
    ]),
  )

  addRows(
    'budget_items',
    [
      'id',
      'household_id',
      'period_id',
      'name',
      'kind',
      'owner_user_id',
      'planned_amount',
      'note',
      'mode',
      'pocket_account_id',
      'goal_id',
      'sort_order',
      'revision',
      'report_revision',
      'created_at',
      'updated_at',
    ],
    data.budgetItems.map((row) => [
      row.id,
      row.householdId,
      row.periodId,
      row.name,
      row.kind,
      row.ownerUserId,
      row.plannedAmount,
      row.note,
      row.mode,
      row.pocketAccountId,
      row.goalId,
      row.sortOrder,
      row.revision,
      row.reportRevision,
      row.createdAt,
      row.updatedAt,
    ]),
  )

  addRows(
    'assets',
    [
      'id',
      'household_id',
      'name',
      'category',
      'owner_user_id',
      'note',
      'status',
      'revision',
      'created_at',
      'updated_at',
    ],
    data.assets.map((row) => [
      row.id,
      row.householdId,
      row.name,
      row.category,
      row.ownerUserId,
      row.note,
      row.status,
      row.revision,
      row.createdAt,
      row.updatedAt,
    ]),
  )

  addRows(
    'liabilities',
    ['id', 'household_id', 'name', 'note', 'status', 'revision', 'created_at', 'updated_at'],
    data.liabilities.map((row) => [
      row.id,
      row.householdId,
      row.name,
      row.note,
      row.status,
      row.revision,
      row.createdAt,
      row.updatedAt,
    ]),
  )

  addRows(
    'financial_events',
    [
      'id',
      'household_id',
      'period_id',
      'kind',
      'occurred_on',
      'description',
      'note',
      'budget_item_id',
      'refund_of_event_id',
      'goal_id',
      'status',
      'created_by',
      'created_at',
      'updated_at',
      'revision',
      'operation_id',
    ],
    data.financialEvents.map((row) => [
      row.id,
      row.householdId,
      row.periodId,
      row.kind,
      row.occurredOn,
      row.description,
      row.note,
      row.budgetItemId,
      row.refundOfEventId,
      row.goalId,
      row.status,
      row.createdBy,
      row.createdAt,
      row.updatedAt,
      row.revision,
      row.operationId,
    ]),
  )

  addRows(
    'summary_reports',
    [
      'id',
      'household_id',
      'period_id',
      'item_id',
      'method',
      'reported_total',
      'reported_remaining',
      'condition_date',
      'note',
      'status',
      'computed_realization',
      'applied_account_delta',
      'base_report_id',
      'revision',
      'created_by',
      'created_at',
      'superseded_at',
    ],
    data.summaryReports.map((row) => [
      row.id,
      row.householdId,
      row.periodId,
      row.itemId,
      row.method,
      row.reportedTotal,
      row.reportedRemaining,
      row.conditionDate,
      row.note,
      row.status,
      row.computedRealization,
      row.appliedAccountDelta,
      row.baseReportId,
      row.revision,
      row.createdBy,
      row.createdAt,
      row.supersededAt,
    ]),
  )

  addRows(
    'budget_revisions',
    [
      'id',
      'household_id',
      'item_id',
      'before_amount',
      'after_amount',
      'reason',
      'created_by',
      'created_at',
      'operation_id',
    ],
    data.budgetRevisions.map((row) => [
      row.id,
      row.householdId,
      row.itemId,
      row.beforeAmount,
      row.afterAmount,
      row.reason,
      row.createdBy,
      row.createdAt,
      row.operationId,
    ]),
  )

  addRows(
    'funding_records',
    [
      'id',
      'household_id',
      'period_id',
      'item_id',
      'amount',
      'source_type',
      'source_account_id',
      'source_event_id',
      'occurred_on',
      'note',
      'created_by',
      'created_at',
      'operation_id',
    ],
    data.fundingRecords.map((row) => [
      row.id,
      row.householdId,
      row.periodId,
      row.itemId,
      row.amount,
      row.sourceType,
      row.sourceAccountId,
      row.sourceEventId,
      row.occurredOn,
      row.note,
      row.createdBy,
      row.createdAt,
      row.operationId,
    ]),
  )

  addRows(
    'account_reconciliations',
    [
      'id',
      'household_id',
      'account_id',
      'checked_on',
      'recorded_balance',
      'actual_balance',
      'difference',
      'adjustment_event_id',
      'note',
      'created_by',
      'created_at',
      'operation_id',
    ],
    data.accountReconciliations.map((row) => [
      row.id,
      row.householdId,
      row.accountId,
      row.checkedOn,
      row.recordedBalance,
      row.actualBalance,
      row.difference,
      row.adjustmentEventId,
      row.note,
      row.createdBy,
      row.createdAt,
      row.operationId,
    ]),
  )

  addRows(
    'goal_allocations',
    [
      'id',
      'household_id',
      'goal_id',
      'account_id',
      'amount',
      'status',
      'created_by',
      'created_at',
      'released_at',
      'operation_id',
      'revision',
    ],
    data.goalAllocations.map((row) => [
      row.id,
      row.householdId,
      row.goalId,
      row.accountId,
      row.amount,
      row.status,
      row.createdBy,
      row.createdAt,
      row.releasedAt,
      row.operationId,
      row.revision,
    ]),
  )

  addRows(
    'goal_allocation_events',
    [
      'id',
      'household_id',
      'goal_id',
      'allocation_id',
      'account_id',
      'kind',
      'amount',
      'event_id',
      'note',
      'created_by',
      'created_at',
    ],
    data.goalAllocationEvents.map((row) => [
      row.id,
      row.householdId,
      row.goalId,
      row.allocationId,
      row.accountId,
      row.kind,
      row.amount,
      row.eventId,
      row.note,
      row.createdBy,
      row.createdAt,
    ]),
  )

  addRows(
    'asset_valuations',
    ['id', 'asset_id', 'household_id', 'value', 'valued_on', 'note', 'created_by', 'created_at'],
    data.assetValuations.map((row) => [
      row.id,
      row.assetId,
      row.householdId,
      row.value,
      row.valuedOn,
      row.note,
      row.createdBy,
      row.createdAt,
    ]),
  )

  addRows(
    'liability_snapshots',
    ['id', 'liability_id', 'household_id', 'balance', 'valued_on', 'note', 'created_by', 'created_at'],
    data.liabilitySnapshots.map((row) => [
      row.id,
      row.liabilityId,
      row.householdId,
      row.balance,
      row.valuedOn,
      row.note,
      row.createdBy,
      row.createdAt,
    ]),
  )

  addRows(
    'monthly_reviews',
    [
      'id',
      'household_id',
      'period_id',
      'checklist_json',
      'note',
      'completeness',
      'created_by',
      'updated_at',
      'revision',
    ],
    data.monthlyReviews.map((row) => [
      row.id,
      row.householdId,
      row.periodId,
      row.checklistJson,
      row.note,
      row.completeness,
      row.createdBy,
      row.updatedAt,
      row.revision,
    ]),
  )

  addRows(
    'event_entries',
    ['id', 'event_id', 'household_id', 'account_id', 'asset_id', 'liability_id', 'delta_amount'],
    data.eventEntries.map((row) => [
      row.id,
      row.eventId,
      row.householdId,
      row.accountId,
      row.assetId,
      row.liabilityId,
      row.deltaAmount,
    ]),
  )

  addRows(
    'review_acknowledgements',
    ['period_id', 'user_id', 'review_revision', 'acknowledged_at'],
    data.reviewAcknowledgements.map((row) => [
      row.periodId,
      row.userId,
      row.reviewRevision,
      row.acknowledgedAt,
    ]),
  )

  // Audit the import itself.
  const auditId = newId()
  statements.push(
    db
      .prepare(
        `INSERT INTO audit_events (id, household_id, actor_user_id, action, entity_type, entity_id,
           before_json, after_json, created_at, operation_id)
         SELECT ?, ?, ?, 'backup.import', 'household', ?, NULL, ?, ?, ?
         WHERE ${guardSql}`,
      )
      .bind(
        auditId,
        householdId,
        actorUserId,
        householdId,
        JSON.stringify({ operationId, totalRows, counts }),
        now,
        operationId,
        ...guardParams,
      ),
  )

  // Change log entries for sync pull after import.
  const logRows: Array<{ entityType: string; entityId: string; revision: number }> = [
    ...data.goals.map((row) => ({ entityType: 'goal', entityId: row.id, revision: row.revision })),
    ...data.accounts.map((row) => ({ entityType: 'account', entityId: row.id, revision: row.revision })),
    ...data.budgetPeriods.map((row) => ({
      entityType: 'budget_period',
      entityId: row.id,
      revision: row.revision,
    })),
    ...data.budgetItems.map((row) => ({ entityType: 'budget_item', entityId: row.id, revision: row.revision })),
    ...data.budgetRevisions.map((row) => ({
      entityType: 'budget_revision',
      entityId: row.id,
      revision: 1,
    })),
    ...data.fundingRecords.map((row) => ({
      entityType: 'funding_record',
      entityId: row.id,
      revision: 1,
    })),
    ...data.summaryReports.map((row) => ({
      entityType: 'summary_report',
      entityId: row.id,
      revision: row.revision,
    })),
    ...data.financialEvents.map((row) => ({
      entityType: 'financial_event',
      entityId: row.id,
      revision: row.revision,
    })),
    ...data.accountReconciliations.map((row) => ({
      entityType: 'account_reconciliation',
      entityId: row.id,
      revision: 1,
    })),
    ...data.goalAllocations.map((row) => ({
      entityType: 'goal_allocation',
      entityId: row.id,
      revision: row.revision,
    })),
    ...data.goalAllocationEvents.map((row) => ({
      entityType: 'goal_allocation_event',
      entityId: row.id,
      revision: 1,
    })),
    ...data.assets.map((row) => ({ entityType: 'asset', entityId: row.id, revision: row.revision })),
    ...data.assetValuations.map((row) => ({
      entityType: 'asset_valuation',
      entityId: row.id,
      revision: 1,
    })),
    ...data.liabilities.map((row) => ({
      entityType: 'liability',
      entityId: row.id,
      revision: row.revision,
    })),
    ...data.liabilitySnapshots.map((row) => ({
      entityType: 'liability_snapshot',
      entityId: row.id,
      revision: 1,
    })),
    ...data.monthlyReviews.map((row) => ({
      entityType: 'monthly_review',
      entityId: row.id,
      revision: row.revision,
    })),
  ]
  const logSql = `INSERT INTO change_log (household_id, entity_type, entity_id, revision, deleted, changed_at)
    SELECT ?, ?, ?, ?, 0, ? WHERE ${guardSql}`
  for (const log of logRows) {
    statements.push(
      db
        .prepare(logSql)
        .bind(householdId, log.entityType, log.entityId, log.revision, now, ...guardParams),
    )
  }

  let results: D1Result<unknown>[]
  try {
    results = await runBatch(db, statements)
  } catch (error) {
    const stored = await replaySyncOperation<ImportBackupResult>(drizzleDb, householdId, operationId)
    if (stored) return stored
    const existing = await getSyncOperation(drizzleDb, householdId, operationId)
    if (existing) {
      throw conflictError('Operation id was already used for a different import', { operationId })
    }
    // Trigger-level domain errors (MODE_LOCKED, INSUFFICIENT_BALANCE) keep their code.
    if (isAppError(error)) throw error
    // A constraint failure rolls back the whole batch (AC-29). Re-check whether
    // the household was already filled concurrently; otherwise surface validation.
    throw validationError('Import failed validation and was rolled back completely', {
      cause: error instanceof Error ? error.message : String(error),
    })
  }

  if (changesAt(results, 1) === 0) {
    const stored = await replaySyncOperation<ImportBackupResult>(drizzleDb, householdId, operationId)
    if (stored) return stored
    throw conflictError('Backup import requires an empty household', { householdId })
  }
  return result
}
