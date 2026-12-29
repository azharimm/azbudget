/**
 * Household backup export (JSON + CSV), import preview/commit with member
 * remapping, empty-household creation, and soft-deletion (DEV_PLAN §5.2, §6B,
 * FR-10, AC-28, AC-29).
 */
import { dateInTimeZone } from '../../shared/calendar'
import { LIMITS } from '../../shared/constants'
import { AppError } from '../../shared/errors'
import { conflictError, validationError } from '../../domain/errors'
import type { ImportBackupDataParsed } from '../../shared/inputs'
import {
  BACKUP_SCHEMA_VERSION,
  backupFileV1Schema,
  deleteHouseholdSchema,
  emptyHouseholdCreateSchema,
  freshPhase6OperationId,
  importCommitRequestSchema,
  type AzBudgetBackupV1,
  type CsvExportScope,
  type HouseholdEmptyStatus,
  type ImportPreviewCounts,
  type ImportPreviewResponse,
} from '../../shared/phase6'
import type { HouseholdSummary } from '../../shared/auth'
import { createDb } from '../db/client'
import {
  getHousehold,
  listAccounts,
  listAssets,
  listAssetValuations,
  listBudgetItems,
  listBudgetPeriods,
  listFinancialEvents,
  listFundingRecords,
  listGoalAllocationEvents,
  listGoalAllocations,
  listGoals,
  listLiabilities,
  listLiabilitySnapshots,
} from '../db/queries'
import { listActiveMembers, mapHousehold } from './auth'
import { getBudgetWorkspace } from './budget'
import { newId, parseInput, runBatch } from './helpers'
import { getHistory } from './history'
import { toHouseholdSummary } from './household'
import { assertImportReferences, importBackup, type ImportBackupResult } from './import'
import { requireOwner } from './invitations'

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

const IMPORT_PREVIEW_PREFIX = 'import:preview:'
const IMPORT_PREVIEW_TTL_SECONDS = 15 * 60

interface StoredImportPreview {
  householdId: string
  actorUserId: string
  createdAt: string
  expiresAt: string
  backup: AzBudgetBackupV1
}

export async function getHouseholdEmptyStatus(
  db: D1Database,
  householdId: string,
): Promise<HouseholdEmptyStatus> {
  const selectParts = HOUSEHOLD_DATA_TABLES.map(
    (table) => `(SELECT COUNT(*) FROM ${table} WHERE household_id = ?)`,
  ).join(' + ')
  const row = await db
    .prepare(`SELECT (${selectParts}) AS row_count`)
    .bind(...HOUSEHOLD_DATA_TABLES.map(() => householdId))
    .first<{ row_count: number }>()
  const rowCount = Number(row?.row_count ?? 0)
  return {
    empty: rowCount === 0,
    rowCount,
  }
}

export async function createEmptyHousehold(
  db: D1Database,
  input: { userId: string; rawInput: unknown; nowMs?: number },
): Promise<HouseholdSummary> {
  const parsed = parseInput(emptyHouseholdCreateSchema, input.rawInput, 'empty household')
  const nowMs = input.nowMs ?? Date.now()
  const nowIso = new Date(nowMs).toISOString()

  const existing = await db
    .prepare("SELECT household_id FROM household_members WHERE user_id = ? AND status = 'active' LIMIT 1")
    .bind(input.userId)
    .first<{ household_id: string }>()
  if (existing) {
    throw conflictError('Akun ini sudah memiliki ruang keluarga aktif.', {
      householdId: existing.household_id,
    })
  }

  const householdId = newId()
  const auditId = newId()

  await runBatch(db, [
    db
      .prepare(
        `INSERT INTO households (id, name, timezone, currency, created_by, created_at, updated_at, deleted_at)
         VALUES (?, ?, ?, 'IDR', ?, ?, ?, NULL)`,
      )
      .bind(householdId, parsed.householdName, parsed.timezone, input.userId, nowIso, nowIso),
    db
      .prepare(
        `INSERT INTO household_members (household_id, user_id, role, status, joined_at, left_at)
         VALUES (?, ?, 'owner', 'active', ?, NULL)`,
      )
      .bind(householdId, input.userId, nowIso),
    db
      .prepare(
        `INSERT INTO audit_events (id, household_id, actor_user_id, action, entity_type, entity_id,
           before_json, after_json, created_at, operation_id)
         VALUES (?, ?, ?, 'household.create_empty', 'household', ?, NULL, ?, ?, NULL)`,
      )
      .bind(
        auditId,
        householdId,
        input.userId,
        householdId,
        JSON.stringify({ name: parsed.householdName, timezone: parsed.timezone, empty: true }),
        nowIso,
      ),
  ])

  const row = await db
    .prepare('SELECT * FROM households WHERE id = ? LIMIT 1')
    .bind(householdId)
    .first<{
      id: string
      name: string
      timezone: string
      currency: string
      created_by: string
      created_at: string
      updated_at: string
      deleted_at: string | null
    }>()
  if (!row) throw new AppError('INTERNAL_ERROR', 'Created household could not be loaded.')
  return toHouseholdSummary(mapHousehold(row))
}

export async function deleteHouseholdSpace(
  db: D1Database,
  input: {
    householdId: string
    actorUserId: string
    rawInput: unknown
    nowMs?: number
  },
): Promise<{ ok: true; deletedAt: string }> {
  const parsed = parseInput(deleteHouseholdSchema, input.rawInput, 'delete household')
  await requireOwner(db, input.householdId, input.actorUserId)

  const drizzleDb = createDb(db)
  const household = await getHousehold(drizzleDb, input.householdId)
  if (!household || household.deletedAt) {
    throw new AppError('NOT_FOUND', 'Household was not found.')
  }

  const normalizedConfirm = parsed.confirmationText.trim()
  if (normalizedConfirm !== 'HAPUS RUANG' && normalizedConfirm !== household.name) {
    throw validationError('Konfirmasi hapus ruang tidak cocok.', {
      issues: [
        {
          path: 'confirmationText',
          code: 'custom',
          message: `Ketik HAPUS RUANG atau "${household.name}" untuk konfirmasi penghapusan.`,
        },
      ],
    })
  }

  const nowMs = input.nowMs ?? Date.now()
  const nowIso = new Date(nowMs).toISOString()
  const auditId = newId()

  await runBatch(db, [
    db
      .prepare(
        `UPDATE households
         SET deleted_at = ?, updated_at = ?
         WHERE id = ? AND deleted_at IS NULL`,
      )
      .bind(nowIso, nowIso, input.householdId),
    db
      .prepare(
        `UPDATE household_members
         SET status = 'left', left_at = ?
         WHERE household_id = ? AND status = 'active'`,
      )
      .bind(nowIso, input.householdId),
    db
      .prepare(
        `INSERT INTO audit_events (id, household_id, actor_user_id, action, entity_type, entity_id,
           before_json, after_json, created_at, operation_id)
         VALUES (?, ?, ?, 'household.delete', 'household', ?, ?, ?, ?, NULL)`,
      )
      .bind(
        auditId,
        input.householdId,
        input.actorUserId,
        input.householdId,
        JSON.stringify({ name: household.name, status: 'active' }),
        JSON.stringify({ deletedAt: nowIso }),
        nowIso,
      ),
  ])

  return { ok: true, deletedAt: nowIso }
}

export async function exportHouseholdBackup(
  db: D1Database,
  input: { householdId: string; nowMs?: number },
): Promise<AzBudgetBackupV1> {
  const nowMs = input.nowMs ?? Date.now()
  const exportedAt = new Date(nowMs).toISOString()
  const drizzleDb = createDb(db)

  const household = await getHousehold(drizzleDb, input.householdId)
  if (!household || household.deletedAt) {
    throw new AppError('NOT_FOUND', 'Household was not found.')
  }

  const [
    budgetPeriods,
    budgetItems,
    accounts,
    financialEvents,
    fundingRecords,
    goals,
    goalAllocations,
    goalAllocationEvents,
    assets,
    assetValuations,
    liabilities,
    liabilitySnapshots,
    budgetRevisionsRes,
    summaryReportsRes,
    eventEntriesRes,
    reconciliationsRes,
    monthlyReviewsRes,
    reviewAckRes,
  ] = await Promise.all([
    listBudgetPeriods(drizzleDb, input.householdId),
    listBudgetItems(drizzleDb, input.householdId),
    listAccounts(drizzleDb, input.householdId),
    listFinancialEvents(drizzleDb, input.householdId),
    listFundingRecords(drizzleDb, input.householdId),
    listGoals(drizzleDb, input.householdId),
    listGoalAllocations(drizzleDb, input.householdId),
    listGoalAllocationEvents(drizzleDb, input.householdId),
    listAssets(drizzleDb, input.householdId),
    listAssetValuations(drizzleDb, input.householdId),
    listLiabilities(drizzleDb, input.householdId),
    listLiabilitySnapshots(drizzleDb, input.householdId),
    db
      .prepare(
        `SELECT id, household_id, item_id, before_amount, after_amount, reason, created_by, created_at, operation_id
         FROM budget_revisions WHERE household_id = ? ORDER BY created_at, id`,
      )
      .bind(input.householdId)
      .all<{
        id: string
        household_id: string
        item_id: string
        before_amount: number
        after_amount: number
        reason: string | null
        created_by: string
        created_at: string
        operation_id: string
      }>(),
    db
      .prepare(
        `SELECT id, household_id, period_id, item_id, method, reported_total, reported_remaining,
                condition_date, note, status, computed_realization, applied_account_delta,
                base_report_id, revision, created_by, created_at, superseded_at
         FROM summary_reports WHERE household_id = ? ORDER BY item_id, revision, id`,
      )
      .bind(input.householdId)
      .all<{
        id: string
        household_id: string
        period_id: string
        item_id: string
        method: 'total' | 'pocket'
        reported_total: number | null
        reported_remaining: number | null
        condition_date: string
        note: string | null
        status: 'active' | 'superseded' | 'needs_review'
        computed_realization: number
        applied_account_delta: number
        base_report_id: string | null
        revision: number
        created_by: string
        created_at: string
        superseded_at: string | null
      }>(),
    db
      .prepare(
        `SELECT id, event_id, household_id, account_id, asset_id, liability_id, delta_amount
         FROM event_entries WHERE household_id = ? ORDER BY id`,
      )
      .bind(input.householdId)
      .all<{
        id: string
        event_id: string
        household_id: string
        account_id: string | null
        asset_id: string | null
        liability_id: string | null
        delta_amount: number
      }>(),
    db
      .prepare(
        `SELECT id, household_id, account_id, checked_on, recorded_balance, actual_balance,
                difference, adjustment_event_id, note, created_by, created_at, operation_id
         FROM account_reconciliations WHERE household_id = ? ORDER BY checked_on, created_at, id`,
      )
      .bind(input.householdId)
      .all<{
        id: string
        household_id: string
        account_id: string
        checked_on: string
        recorded_balance: number
        actual_balance: number
        difference: number
        adjustment_event_id: string | null
        note: string | null
        created_by: string
        created_at: string
        operation_id: string
      }>(),
    db
      .prepare(
        `SELECT id, household_id, period_id, checklist_json, note, completeness, created_by, updated_at, revision
         FROM monthly_reviews WHERE household_id = ? ORDER BY id`,
      )
      .bind(input.householdId)
      .all<{
        id: string
        household_id: string
        period_id: string
        checklist_json: string
        note: string | null
        completeness: number | null
        created_by: string
        updated_at: string
        revision: number
      }>(),
    db
      .prepare(
        `SELECT ra.period_id, ra.user_id, ra.review_revision, ra.acknowledged_at
         FROM review_acknowledgements ra
         JOIN budget_periods bp ON bp.id = ra.period_id
         WHERE bp.household_id = ?
         ORDER BY ra.acknowledged_at, ra.user_id`,
      )
      .bind(input.householdId)
      .all<{
        period_id: string
        user_id: string
        review_revision: number
        acknowledged_at: string
      }>(),
  ])

  const data: ImportBackupDataParsed = {
    budgetPeriods: budgetPeriods.map((row) => ({
      id: row.id,
      householdId: row.householdId,
      month: row.month,
      status: row.status as 'draft' | 'active' | 'closed',
      closedAt: row.closedAt,
      closedBy: row.closedBy,
      closeCompleteness: row.closeCompleteness as 'complete' | 'incomplete' | null,
      reopenCount: row.reopenCount,
      revision: row.revision,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    })),
    budgetItems: budgetItems.map((row) => ({
      id: row.id,
      householdId: row.householdId,
      periodId: row.periodId,
      name: row.name,
      kind: row.kind as 'expense' | 'allowance' | 'goal_deposit',
      ownerUserId: row.ownerUserId,
      plannedAmount: row.plannedAmount,
      note: row.note,
      mode: row.mode as 'detail' | 'summary_total' | 'summary_pocket' | null,
      pocketAccountId: row.pocketAccountId,
      goalId: row.goalId,
      sortOrder: row.sortOrder,
      revision: row.revision,
      reportRevision: row.reportRevision,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    })),
    budgetRevisions: budgetRevisionsRes.results.map((row) => ({
      id: row.id,
      householdId: row.household_id,
      itemId: row.item_id,
      beforeAmount: row.before_amount,
      afterAmount: row.after_amount,
      reason: row.reason,
      createdBy: row.created_by,
      createdAt: row.created_at,
      operationId: row.operation_id,
    })),
    fundingRecords: fundingRecords.map((row) => ({
      id: row.id,
      householdId: row.householdId,
      periodId: row.periodId,
      itemId: row.itemId,
      amount: row.amount,
      sourceType: row.sourceType as 'account_transfer' | 'new_income' | 'external_unreconciled',
      sourceAccountId: row.sourceAccountId,
      sourceEventId: row.sourceEventId,
      occurredOn: row.occurredOn,
      note: row.note,
      createdBy: row.createdBy,
      createdAt: row.createdAt,
      operationId: row.operationId,
    })),
    summaryReports: summaryReportsRes.results.map((row) => ({
      id: row.id,
      householdId: row.household_id,
      periodId: row.period_id,
      itemId: row.item_id,
      method: row.method,
      reportedTotal: row.reported_total,
      reportedRemaining: row.reported_remaining,
      conditionDate: row.condition_date,
      note: row.note,
      status: row.status,
      computedRealization: row.computed_realization,
      appliedAccountDelta: row.applied_account_delta,
      baseReportId: row.base_report_id,
      revision: row.revision,
      createdBy: row.created_by,
      createdAt: row.created_at,
      supersededAt: row.superseded_at,
    })),
    accounts: accounts.map((row) => ({
      id: row.id,
      householdId: row.householdId,
      name: row.name,
      type: (row.type === 'investment' || row.type === 'cash' || row.type === 'ewallet' ? row.type : 'bank') as
        | 'bank'
        | 'investment'
        | 'cash'
        | 'ewallet',
      providerId: row.providerId ?? null,
      providerName: row.providerName ?? null,
      isDedicatedPocket: Boolean(row.isDedicatedPocket),
      ownerUserId: row.ownerUserId,
      openingBalance: row.openingBalance,
      openingDate: row.openingDate,
      cachedBalance: row.cachedBalance,
      lastCheckedAt: row.lastCheckedAt,
      status: row.status as 'active' | 'archived',
      archivedAt: row.archivedAt,
      sortOrder: row.sortOrder,
      revision: row.revision,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    })),
    financialEvents: financialEvents.map((row) => ({
      id: row.id,
      householdId: row.householdId,
      periodId: row.periodId,
      kind: row.kind as ImportBackupDataParsed['financialEvents'][number]['kind'],
      occurredOn: row.occurredOn,
      description: row.description,
      note: row.note,
      budgetItemId: row.budgetItemId,
      refundOfEventId: row.refundOfEventId,
      goalId: row.goalId,
      status: row.status as 'posted' | 'scheduled' | 'void',
      createdBy: row.createdBy,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
      revision: row.revision,
      operationId: row.operationId,
    })),
    eventEntries: eventEntriesRes.results.map((row) => ({
      id: row.id,
      eventId: row.event_id,
      householdId: row.household_id,
      accountId: row.account_id,
      assetId: row.asset_id,
      liabilityId: row.liability_id,
      deltaAmount: row.delta_amount,
    })),
    accountReconciliations: reconciliationsRes.results.map((row) => ({
      id: row.id,
      householdId: row.household_id,
      accountId: row.account_id,
      checkedOn: row.checked_on,
      recordedBalance: row.recorded_balance,
      actualBalance: row.actual_balance,
      difference: row.difference,
      adjustmentEventId: row.adjustment_event_id,
      note: row.note,
      createdBy: row.created_by,
      createdAt: row.created_at,
      operationId: row.operation_id,
    })),
    goals: goals.map((row) => ({
      id: row.id,
      householdId: row.householdId,
      name: row.name,
      targetAmount: row.targetAmount,
      targetDate: row.targetDate,
      ownerUserId: row.ownerUserId,
      note: row.note,
      status: row.status as 'active' | 'completed' | 'archived',
      completedAt: row.completedAt,
      revision: row.revision,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    })),
    goalAllocations: goalAllocations.map((row) => ({
      id: row.id,
      householdId: row.householdId,
      goalId: row.goalId,
      accountId: row.accountId,
      amount: row.amount,
      status: row.status as 'active' | 'released' | 'used',
      createdBy: row.createdBy,
      createdAt: row.createdAt,
      releasedAt: row.releasedAt,
      operationId: row.operationId,
      revision: row.revision,
    })),
    goalAllocationEvents: goalAllocationEvents.map((row) => ({
      id: row.id,
      householdId: row.householdId,
      goalId: row.goalId,
      allocationId: row.allocationId,
      accountId: row.accountId,
      kind: row.kind as 'allocate' | 'release' | 'use' | 'transfer_in' | 'transfer_out',
      amount: row.amount,
      eventId: row.eventId,
      note: row.note,
      createdBy: row.createdBy,
      createdAt: row.createdAt,
    })),
    assets: assets.map((row) => ({
      id: row.id,
      householdId: row.householdId,
      name: row.name,
      category: row.category,
      ownerUserId: row.ownerUserId,
      note: row.note,
      status: row.status as 'active' | 'archived',
      revision: row.revision,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    })),
    assetValuations: assetValuations.map((row) => ({
      id: row.id,
      assetId: row.assetId,
      householdId: row.householdId,
      value: row.value,
      valuedOn: row.valuedOn,
      note: row.note,
      createdBy: row.createdBy,
      createdAt: row.createdAt,
    })),
    liabilities: liabilities.map((row) => ({
      id: row.id,
      householdId: row.householdId,
      name: row.name,
      note: row.note,
      status: row.status as 'active' | 'archived',
      revision: row.revision,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    })),
    liabilitySnapshots: liabilitySnapshots.map((row) => ({
      id: row.id,
      liabilityId: row.liabilityId,
      householdId: row.householdId,
      balance: row.balance,
      valuedOn: row.valuedOn,
      note: row.note,
      createdBy: row.createdBy,
      createdAt: row.createdAt,
    })),
    monthlyReviews: monthlyReviewsRes.results.map((row) => ({
      id: row.id,
      householdId: row.household_id,
      periodId: row.period_id,
      checklistJson: row.checklist_json,
      note: row.note,
      completeness: row.completeness,
      createdBy: row.created_by,
      updatedAt: row.updated_at,
      revision: row.revision,
    })),
    reviewAcknowledgements: reviewAckRes.results.map((row) => ({
      periodId: row.period_id,
      userId: row.user_id,
      reviewRevision: row.review_revision,
      acknowledgedAt: row.acknowledged_at,
    })),
  }

  // Collect every user id referenced in the household (without exposing email/tokens/secrets).
  const memberIds = new Set<string>([household.createdBy])
  for (const row of data.budgetPeriods) if (row.closedBy) memberIds.add(row.closedBy)
  for (const row of data.budgetItems) if (row.ownerUserId) memberIds.add(row.ownerUserId)
  for (const row of data.budgetRevisions) memberIds.add(row.createdBy)
  for (const row of data.fundingRecords) memberIds.add(row.createdBy)
  for (const row of data.summaryReports) memberIds.add(row.createdBy)
  for (const row of data.accounts) if (row.ownerUserId) memberIds.add(row.ownerUserId)
  for (const row of data.financialEvents) memberIds.add(row.createdBy)
  for (const row of data.accountReconciliations) memberIds.add(row.createdBy)
  for (const row of data.goals) if (row.ownerUserId) memberIds.add(row.ownerUserId)
  for (const row of data.goalAllocations) memberIds.add(row.createdBy)
  for (const row of data.goalAllocationEvents) memberIds.add(row.createdBy)
  for (const row of data.assets) if (row.ownerUserId) memberIds.add(row.ownerUserId)
  for (const row of data.assetValuations) memberIds.add(row.createdBy)
  for (const row of data.liabilitySnapshots) memberIds.add(row.createdBy)
  for (const row of data.monthlyReviews) memberIds.add(row.createdBy)
  for (const row of data.reviewAcknowledgements) memberIds.add(row.userId)

  const memberRows = await db
    .prepare(
      `SELECT hm.user_id, u.name
       FROM household_members hm
       JOIN users u ON u.id = hm.user_id
       WHERE hm.household_id = ?
       ORDER BY hm.joined_at, hm.user_id`,
    )
    .bind(input.householdId)
    .all<{ user_id: string; name: string }>()
  const memberNameById = new Map(memberRows.results.map((row) => [row.user_id, row.name]))
  for (const id of memberIds) {
    if (!memberNameById.has(id)) {
      const userRow = await db
        .prepare('SELECT id, name FROM users WHERE id = ? LIMIT 1')
        .bind(id)
        .first<{ id: string; name: string }>()
      memberNameById.set(id, userRow?.name ?? 'Anggota')
    }
  }

  const backup: AzBudgetBackupV1 = {
    schemaVersion: BACKUP_SCHEMA_VERSION,
    app: 'AzBudget',
    exportedAt,
    sourceHousehold: {
      id: household.id,
      name: household.name,
      timezone: household.timezone,
      currency: 'IDR',
    },
    members: [...memberNameById.entries()].map(([id, name]) => ({ id, name })),
    data,
  }
  return parseInput(backupFileV1Schema, backup, 'backup export')
}

function escapeCsvCell(value: string | number | null | undefined): string {
  if (value === null || value === undefined) return ''
  const str = String(value)
  const guarded =
    typeof value === 'string' && /^[=+\-@\t\r]/u.test(str) ? `'${str}` : str
  if (/[",\r\n]/u.test(guarded)) {
    return `"${guarded.replaceAll('"', '""')}"`
  }
  return guarded
}

function csvRow(cells: Array<string | number | null | undefined>): string {
  return cells.map(escapeCsvCell).join(',')
}

export async function exportHouseholdCsv(
  db: D1Database,
  input: { householdId: string; scope: CsvExportScope; month?: string | null; nowMs?: number },
): Promise<{ filename: string; content: string }> {
  const nowMs = input.nowMs ?? Date.now()
  const drizzleDb = createDb(db)
  const household = await getHousehold(drizzleDb, input.householdId)
  if (!household || household.deletedAt) {
    throw new AppError('NOT_FOUND', 'Household was not found.')
  }
  const today = dateInTimeZone(nowMs, household.timezone)

  if (input.scope === 'budget') {
    const workspace = await getBudgetWorkspace(db, {
      householdId: input.householdId,
      month: input.month ?? null,
      nowMs,
    })
    const lines = [
      csvRow([
        'bulan',
        'status_periode',
        'nama_pos',
        'jenis',
        'mode',
        'rencana_awal_rp',
        'budget_berjalan_rp',
        'pendanaan_rp',
        'realisasi_rp',
        'selisih_berjalan_rp',
        'sumber_realisasi',
        'tanggal_kondisi',
        'penanggung_jawab',
      ]),
      ...workspace.items.map((item) =>
        csvRow([
          workspace.month,
          workspace.period?.status ?? 'none',
          item.name,
          item.kind,
          item.mode ?? 'goal_deposit',
          item.plannedAmount,
          item.currentBudget,
          item.fundedAmount,
          item.realization ?? '',
          item.varianceToCurrent ?? '',
          item.realizationSource,
          item.reportConditionDate ?? item.latestEventOn ?? '',
          item.ownerName,
        ]),
      ),
      csvRow([
        'CATATAN',
        'Ekspor CSV hanya tampilan spreadsheet untuk budget dan BUKAN cadangan pemulihan penuh AzBudget.',
      ]),
    ]
    return {
      filename: `azbudget-budget-${workspace.month}-${today}.csv`,
      content: `\uFEFF${lines.join('\r\n')}\r\n`,
    }
  }

  const history = await getHistory(db, input.householdId, {
    month: input.month ?? null,
    limit: 5000,
  })
  const lines = [
    csvRow([
      'tanggal',
      'bulan',
      'jenis',
      'status',
      'pos_budget',
      'rekening_atau_pergerakan',
      'nominal_rp',
      'keterangan',
      'catatan',
      'pencatat',
      'waktu_catat',
    ]),
    ...history.events.map((event) =>
      csvRow([
        event.occurredOn,
        event.periodMonth ?? '',
        event.kind,
        event.status,
        event.budgetItemName ?? '',
        event.entries.map((entry) => `${entry.accountName} (${entry.delta})`).join('; '),
        event.amount,
        event.description,
        event.note ?? '',
        event.createdByName,
        event.createdAt,
      ]),
    ),
    csvRow([
      'CATATAN',
      'Ekspor CSV hanya tampilan spreadsheet untuk transaksi dan BUKAN cadangan pemulihan penuh AzBudget.',
    ]),
  ]
  return {
    filename: `azbudget-transaksi-${input.month ?? today}.csv`,
    content: `\uFEFF${lines.join('\r\n')}\r\n`,
  }
}

function collectSourceMemberIds(backup: AzBudgetBackupV1): Map<string, string> {
  const members = new Map<string, string>()
  for (const member of backup.members) {
    members.set(member.id, member.name)
  }
  const addId = (id: string | null | undefined) => {
    if (id && !members.has(id)) members.set(id, 'Anggota asal')
  }
  const { data } = backup
  for (const row of data.budgetPeriods) addId(row.closedBy)
  for (const row of data.budgetItems) addId(row.ownerUserId)
  for (const row of data.budgetRevisions) addId(row.createdBy)
  for (const row of data.fundingRecords) addId(row.createdBy)
  for (const row of data.summaryReports) addId(row.createdBy)
  for (const row of data.accounts) addId(row.ownerUserId)
  for (const row of data.financialEvents) addId(row.createdBy)
  for (const row of data.accountReconciliations) addId(row.createdBy)
  for (const row of data.goals) addId(row.ownerUserId)
  for (const row of data.goalAllocations) addId(row.createdBy)
  for (const row of data.goalAllocationEvents) addId(row.createdBy)
  for (const row of data.assets) addId(row.ownerUserId)
  for (const row of data.assetValuations) addId(row.createdBy)
  for (const row of data.liabilitySnapshots) addId(row.createdBy)
  for (const row of data.monthlyReviews) addId(row.createdBy)
  for (const row of data.reviewAcknowledgements) addId(row.userId)
  return members
}

function countBackupData(data: ImportBackupDataParsed): ImportPreviewCounts {
  return {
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
}

export async function previewHouseholdImport(
  db: D1Database,
  kv: KVNamespace,
  input: {
    householdId: string
    actorUserId: string
    rawPayload: unknown
    rawByteLength?: number
    nowMs?: number
  },
): Promise<ImportPreviewResponse> {
  if (input.rawByteLength !== undefined && input.rawByteLength > LIMITS.importMaxBytes) {
    throw validationError('Ukuran file impor melebihi batas maksimum 10 MiB.')
  }

  const emptyStatus = await getHouseholdEmptyStatus(db, input.householdId)
  if (!emptyStatus.empty) {
    throw conflictError(
      'Impor cadangan hanya tersedia untuk ruang keluarga baru yang kosong. Ruang ini sudah berisi data.',
      { reason: 'HOUSEHOLD_NOT_EMPTY', rowCount: emptyStatus.rowCount },
    )
  }

  const backup = parseInput(backupFileV1Schema, input.rawPayload, 'backup file')
  assertImportReferences(backup.data)

  const targetMembers = await listActiveMembers(db, input.householdId)
  if (targetMembers.length === 0) {
    throw new AppError('FORBIDDEN', 'Active household membership is required.')
  }
  const targetMemberIds = new Set(targetMembers.map((member) => member.userId))
  const sourceMembersMap = collectSourceMemberIds(backup)
  const sourceMembers = [...sourceMembersMap.entries()].map(([id, name]) => ({ id, name }))
  const defaultMemberMapping: Record<string, string> = {}
  for (const source of sourceMembers) {
    defaultMemberMapping[source.id] = targetMemberIds.has(source.id)
      ? source.id
      : input.actorUserId
  }

  const nowMs = input.nowMs ?? Date.now()
  const createdAt = new Date(nowMs).toISOString()
  const expiresAt = new Date(nowMs + IMPORT_PREVIEW_TTL_SECONDS * 1000).toISOString()
  const importToken = `${crypto.randomUUID().replaceAll('-', '')}${crypto.randomUUID().replaceAll('-', '')}`

  const stored: StoredImportPreview = {
    householdId: input.householdId,
    actorUserId: input.actorUserId,
    createdAt,
    expiresAt,
    backup,
  }
  await kv.put(`${IMPORT_PREVIEW_PREFIX}${importToken}`, JSON.stringify(stored), {
    expirationTtl: IMPORT_PREVIEW_TTL_SECONDS,
  })

  const counts = countBackupData(backup.data)
  const totalRows = Object.values(counts).reduce((sum, count) => sum + count, 0)

  return {
    importToken,
    expiresAt,
    schemaVersion: backup.schemaVersion,
    exportedAt: backup.exportedAt,
    sourceHousehold: {
      id: backup.sourceHousehold.id,
      name: backup.sourceHousehold.name,
      timezone: backup.sourceHousehold.timezone,
    },
    sourceMembers,
    targetMembers: targetMembers.map((member) => ({
      userId: member.userId,
      name: member.name,
      email: member.email,
      role: member.role,
    })),
    defaultMemberMapping,
    counts,
    totalRows,
  }
}

function remapBackupData(
  data: ImportBackupDataParsed,
  targetHouseholdId: string,
  mapUser: (userId: string) => string,
  mapNullableUser: (userId: string | null) => string | null,
): ImportBackupDataParsed {
  const idMap = new Map<string, string>()
  const mapId = (oldId: string): string => {
    const existing = idMap.get(oldId)
    if (existing) return existing
    const next = newId()
    idMap.set(oldId, next)
    return next
  }
  const mapNullableId = (oldId: string | null): string | null => (oldId === null ? null : mapId(oldId))

  // Deduplicate review acknowledgements when two source members map onto one target member.
  const ackSeen = new Set<string>()
  const mappedAcks: ImportBackupDataParsed['reviewAcknowledgements'] = []
  for (const row of data.reviewAcknowledgements) {
    const periodId = mapId(row.periodId)
    const userId = mapUser(row.userId)
    const key = `${periodId}:${userId}`
    if (ackSeen.has(key)) continue
    ackSeen.add(key)
    mappedAcks.push({
      periodId,
      userId,
      reviewRevision: row.reviewRevision,
      acknowledgedAt: row.acknowledgedAt,
    })
  }

  return {
    budgetPeriods: data.budgetPeriods.map((row) => ({
      ...row,
      id: mapId(row.id),
      householdId: targetHouseholdId,
      closedBy: mapNullableUser(row.closedBy),
    })),
    budgetItems: data.budgetItems.map((row) => ({
      ...row,
      id: mapId(row.id),
      householdId: targetHouseholdId,
      periodId: mapId(row.periodId),
      ownerUserId: mapNullableUser(row.ownerUserId),
      pocketAccountId: mapNullableId(row.pocketAccountId),
      goalId: mapNullableId(row.goalId),
    })),
    budgetRevisions: data.budgetRevisions.map((row) => ({
      ...row,
      id: mapId(row.id),
      householdId: targetHouseholdId,
      itemId: mapId(row.itemId),
      createdBy: mapUser(row.createdBy),
    })),
    fundingRecords: data.fundingRecords.map((row) => ({
      ...row,
      id: mapId(row.id),
      householdId: targetHouseholdId,
      periodId: mapId(row.periodId),
      itemId: mapId(row.itemId),
      sourceAccountId: mapNullableId(row.sourceAccountId),
      sourceEventId: mapNullableId(row.sourceEventId),
      createdBy: mapUser(row.createdBy),
    })),
    summaryReports: data.summaryReports.map((row) => ({
      ...row,
      id: mapId(row.id),
      householdId: targetHouseholdId,
      periodId: mapId(row.periodId),
      itemId: mapId(row.itemId),
      baseReportId: mapNullableId(row.baseReportId),
      createdBy: mapUser(row.createdBy),
    })),
    accounts: data.accounts.map((row) => ({
      ...row,
      id: mapId(row.id),
      householdId: targetHouseholdId,
      ownerUserId: mapNullableUser(row.ownerUserId),
    })),
    financialEvents: data.financialEvents.map((row) => ({
      ...row,
      id: mapId(row.id),
      householdId: targetHouseholdId,
      periodId: mapNullableId(row.periodId),
      budgetItemId: mapNullableId(row.budgetItemId),
      refundOfEventId: mapNullableId(row.refundOfEventId),
      goalId: mapNullableId(row.goalId),
      createdBy: mapUser(row.createdBy),
    })),
    eventEntries: data.eventEntries.map((row) => ({
      ...row,
      id: mapId(row.id),
      householdId: targetHouseholdId,
      eventId: mapId(row.eventId),
      accountId: mapNullableId(row.accountId),
      assetId: mapNullableId(row.assetId),
      liabilityId: mapNullableId(row.liabilityId),
    })),
    accountReconciliations: data.accountReconciliations.map((row) => ({
      ...row,
      id: mapId(row.id),
      householdId: targetHouseholdId,
      accountId: mapId(row.accountId),
      adjustmentEventId: mapNullableId(row.adjustmentEventId),
      createdBy: mapUser(row.createdBy),
    })),
    goals: data.goals.map((row) => ({
      ...row,
      id: mapId(row.id),
      householdId: targetHouseholdId,
      ownerUserId: mapNullableUser(row.ownerUserId),
    })),
    goalAllocations: data.goalAllocations.map((row) => ({
      ...row,
      id: mapId(row.id),
      householdId: targetHouseholdId,
      goalId: mapId(row.goalId),
      accountId: mapId(row.accountId),
      createdBy: mapUser(row.createdBy),
    })),
    goalAllocationEvents: data.goalAllocationEvents.map((row) => ({
      ...row,
      id: mapId(row.id),
      householdId: targetHouseholdId,
      goalId: mapId(row.goalId),
      allocationId: mapId(row.allocationId),
      accountId: mapId(row.accountId),
      eventId: mapNullableId(row.eventId),
      createdBy: mapUser(row.createdBy),
    })),
    assets: data.assets.map((row) => ({
      ...row,
      id: mapId(row.id),
      householdId: targetHouseholdId,
      ownerUserId: mapNullableUser(row.ownerUserId),
    })),
    assetValuations: data.assetValuations.map((row) => ({
      ...row,
      id: mapId(row.id),
      householdId: targetHouseholdId,
      assetId: mapId(row.assetId),
      createdBy: mapUser(row.createdBy),
    })),
    liabilities: data.liabilities.map((row) => ({
      ...row,
      id: mapId(row.id),
      householdId: targetHouseholdId,
    })),
    liabilitySnapshots: data.liabilitySnapshots.map((row) => ({
      ...row,
      id: mapId(row.id),
      householdId: targetHouseholdId,
      liabilityId: mapId(row.liabilityId),
      createdBy: mapUser(row.createdBy),
    })),
    monthlyReviews: data.monthlyReviews.map((row) => ({
      ...row,
      id: mapId(row.id),
      householdId: targetHouseholdId,
      periodId: mapId(row.periodId),
      createdBy: mapUser(row.createdBy),
    })),
    reviewAcknowledgements: mappedAcks,
  }
}

export async function commitHouseholdImport(
  db: D1Database,
  kv: KVNamespace,
  input: {
    householdId: string
    actorUserId: string
    timezone: string
    rawBody: unknown
    nowMs?: number
  },
): Promise<ImportBackupResult> {
  const parsed = parseInput(importCommitRequestSchema, input.rawBody, 'import commit')
  const key = `${IMPORT_PREVIEW_PREFIX}${parsed.importToken}`
  const rawStored = await kv.get(key, 'json')
  // Single-use preview token: delete immediately once read.
  await kv.delete(key)

  if (!rawStored || typeof rawStored !== 'object') {
    throw validationError('Token pratinjau impor tidak ditemukan atau sudah kedaluwarsa.')
  }
  const stored = rawStored as StoredImportPreview
  if (stored.householdId !== input.householdId || stored.actorUserId !== input.actorUserId) {
    throw new AppError('FORBIDDEN', 'Token pratinjau impor tidak cocok dengan ruang aktif.')
  }

  const targetMembers = await listActiveMembers(db, input.householdId)
  const activeMemberIds = new Set(targetMembers.map((member) => member.userId))
  for (const mappedUserId of Object.values(parsed.memberMapping)) {
    if (!activeMemberIds.has(mappedUserId)) {
      throw validationError('Pemetaan anggota hanya boleh menunjuk anggota aktif ruang tujuan.', {
        mappedUserId,
      })
    }
  }

  const mapUser = (oldUserId: string): string => {
    const mapped = parsed.memberMapping[oldUserId]
    if (mapped && activeMemberIds.has(mapped)) return mapped
    if (activeMemberIds.has(oldUserId)) return oldUserId
    return input.actorUserId
  }
  const mapNullableUser = (oldUserId: string | null): string | null =>
    oldUserId === null ? null : mapUser(oldUserId)

  const remappedData = remapBackupData(
    stored.backup.data,
    input.householdId,
    mapUser,
    mapNullableUser,
  )

  const nowMs = input.nowMs ?? Date.now()
  const nowIso = new Date(nowMs).toISOString()
  const today = dateInTimeZone(nowMs, input.timezone)
  const operationId = parsed.operationId ?? freshPhase6OperationId('import')

  return importBackup(db, {
    householdId: input.householdId,
    actorUserId: input.actorUserId,
    operationId,
    today,
    now: nowIso,
    data: remappedData,
  })
}
