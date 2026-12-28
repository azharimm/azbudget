/**
 * Phase 4 manual asset / liability records (FR-07, AC-19..AC-21):
 * - Manual assets carry a dated initial value (distinct from buying from cash,
 *   which uses the Phase 1 `purchaseAsset` flow) and append-only value history.
 * - Manual liabilities carry dated outstanding-balance snapshots; borrowing
 *   cash and paying principal + separate fee reuse the Phase 1 services.
 */
import { latestLiabilityBalance } from '../../domain/assets'
import { validationError } from '../../domain/errors'
import {
  liabilitySnapshotCreateSchema,
  manualAssetCreateSchema,
  manualLiabilityCreateSchema,
  type LiabilitySnapshotResult,
  type ManualAssetResult,
  type ManualLiabilityResult,
} from '../../shared/phase4'
import { createDb, type Db } from '../db/client'
import { getLiability, listLiabilitySnapshots } from '../db/queries'
import {
  SYNC_GUARD_SQL,
  changesAt,
  conflictOrReplay,
  newId,
  parseInput,
  replaySyncOperation,
  resolveNow,
  runBatch,
  serializeResult,
  syncGuardParams,
} from './helpers'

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
    throw validationError('Pemilik aset harus anggota aktif ruang keluarga', { ownerUserId })
  }
  return ownerUserId
}

// ---------------------------------------------------------------------------
// Manual asset with dated initial value
// ---------------------------------------------------------------------------

export async function createManualAsset(
  db: D1Database,
  rawInput: unknown,
): Promise<ManualAssetResult> {
  const input = parseInput(manualAssetCreateSchema, rawInput, 'manual asset')
  const { householdId, actorUserId, operationId } = input
  const drizzleDb: Db = createDb(db)
  const replay = await replaySyncOperation<ManualAssetResult>(drizzleDb, householdId, operationId)
  if (replay) return replay

  if (input.valuedOn > input.today) {
    throw validationError('Tanggal penilaian tidak boleh di masa depan', {
      valuedOn: input.valuedOn,
      today: input.today,
    })
  }
  const ownerUserId = await requireActiveOwner(db, householdId, input.ownerUserId)
  const note = input.note ?? null
  const now = resolveNow(input.now)
  const assetId = newId()
  const valuationId = newId()
  const guard = syncGuardParams(householdId, operationId)
  const result: ManualAssetResult = {
    assetId,
    valuationId,
    operationId,
    name: input.name,
    category: input.category,
    currentValue: input.currentValue,
    valuedOn: input.valuedOn,
    status: 'active',
    revision: 1,
    createdAt: now,
  }
  const responseJson = serializeResult(result)

  const statements: D1PreparedStatement[] = [
    db
      .prepare(
        `INSERT INTO assets (id, household_id, name, category, owner_user_id, note, status, revision, created_at, updated_at)
         SELECT ?, ?, ?, ?, ?, ?, 'active', 1, ?, ?
         WHERE ${SYNC_GUARD_SQL}`,
      )
      .bind(assetId, householdId, input.name, input.category, ownerUserId, note, now, now, ...guard),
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
        input.currentValue,
        input.valuedOn,
        note,
        actorUserId,
        now,
        assetId,
        householdId,
        ...guard,
      ),
    db
      .prepare(
        `INSERT INTO audit_events (id, household_id, actor_user_id, action, entity_type, entity_id,
           before_json, after_json, created_at, operation_id)
         SELECT ?, ?, ?, 'asset.create', 'asset', ?, NULL, ?, ?, ?
         WHERE EXISTS (SELECT 1 FROM asset_valuations WHERE id = ? AND household_id = ?)
           AND ${SYNC_GUARD_SQL}`,
      )
      .bind(
        newId(),
        householdId,
        actorUserId,
        assetId,
        JSON.stringify({
          assetId,
          valuationId,
          name: input.name,
          category: input.category,
          ownerUserId,
          value: input.currentValue,
          valuedOn: input.valuedOn,
          manual: true,
        }),
        now,
        operationId,
        valuationId,
        householdId,
        ...guard,
      ),
    db
      .prepare(
        `INSERT INTO change_log (household_id, entity_type, entity_id, revision, deleted, changed_at)
         SELECT ?, 'asset', ?, 1, 0, ?
         WHERE EXISTS (SELECT 1 FROM assets WHERE id = ? AND household_id = ?)
           AND ${SYNC_GUARD_SQL}`,
      )
      .bind(householdId, assetId, now, assetId, householdId, ...guard),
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
        `INSERT INTO sync_operations (household_id, operation_id, user_id, entity_type, entity_id,
           result_revision, response_json, created_at)
         SELECT ?, ?, ?, 'asset', ?, 1, ?, ?
         WHERE EXISTS (SELECT 1 FROM assets WHERE id = ? AND household_id = ?)
           AND ${SYNC_GUARD_SQL}`,
      )
      .bind(householdId, operationId, actorUserId, assetId, responseJson, now, assetId, householdId, ...guard),
  ]

  const results = await runBatch(db, statements)
  if (changesAt(results, 0) === 0) {
    return conflictOrReplay<ManualAssetResult>(drizzleDb, householdId, operationId)
  }
  return result
}

// ---------------------------------------------------------------------------
// Manual liability with dated outstanding balance
// ---------------------------------------------------------------------------

export async function createManualLiability(
  db: D1Database,
  rawInput: unknown,
): Promise<ManualLiabilityResult> {
  const input = parseInput(manualLiabilityCreateSchema, rawInput, 'manual liability')
  const { householdId, actorUserId, operationId } = input
  const drizzleDb: Db = createDb(db)
  const replay = await replaySyncOperation<ManualLiabilityResult>(drizzleDb, householdId, operationId)
  if (replay) return replay

  if (input.valuedOn > input.today) {
    throw validationError('Tanggal pembaruan kewajiban tidak boleh di masa depan', {
      valuedOn: input.valuedOn,
      today: input.today,
    })
  }
  const note = input.note ?? null
  const now = resolveNow(input.now)
  const liabilityId = newId()
  const snapshotId = newId()
  const guard = syncGuardParams(householdId, operationId)
  const result: ManualLiabilityResult = {
    liabilityId,
    snapshotId,
    operationId,
    name: input.name,
    outstandingBalance: input.outstandingBalance,
    valuedOn: input.valuedOn,
    status: 'active',
    revision: 1,
    createdAt: now,
  }
  const responseJson = serializeResult(result)

  const statements: D1PreparedStatement[] = [
    db
      .prepare(
        `INSERT INTO liabilities (id, household_id, name, note, status, revision, created_at, updated_at)
         SELECT ?, ?, ?, ?, 'active', 1, ?, ?
         WHERE ${SYNC_GUARD_SQL}`,
      )
      .bind(liabilityId, householdId, input.name, note, now, now, ...guard),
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
        input.outstandingBalance,
        input.valuedOn,
        note,
        actorUserId,
        now,
        liabilityId,
        householdId,
        ...guard,
      ),
    db
      .prepare(
        `INSERT INTO audit_events (id, household_id, actor_user_id, action, entity_type, entity_id,
           before_json, after_json, created_at, operation_id)
         SELECT ?, ?, ?, 'liability.create', 'liability', ?, NULL, ?, ?, ?
         WHERE EXISTS (SELECT 1 FROM liability_snapshots WHERE id = ? AND household_id = ?)
           AND ${SYNC_GUARD_SQL}`,
      )
      .bind(
        newId(),
        householdId,
        actorUserId,
        liabilityId,
        JSON.stringify({
          liabilityId,
          snapshotId,
          name: input.name,
          outstandingBalance: input.outstandingBalance,
          valuedOn: input.valuedOn,
          manual: true,
        }),
        now,
        operationId,
        snapshotId,
        householdId,
        ...guard,
      ),
    db
      .prepare(
        `INSERT INTO change_log (household_id, entity_type, entity_id, revision, deleted, changed_at)
         SELECT ?, 'liability', ?, 1, 0, ?
         WHERE EXISTS (SELECT 1 FROM liabilities WHERE id = ? AND household_id = ?)
           AND ${SYNC_GUARD_SQL}`,
      )
      .bind(householdId, liabilityId, now, liabilityId, householdId, ...guard),
    db
      .prepare(
        `INSERT INTO change_log (household_id, entity_type, entity_id, revision, deleted, changed_at)
         SELECT ?, 'liability_snapshot', ?, 1, 0, ?
         WHERE EXISTS (SELECT 1 FROM liability_snapshots WHERE id = ? AND household_id = ?)
           AND ${SYNC_GUARD_SQL}`,
      )
      .bind(householdId, snapshotId, now, snapshotId, householdId, ...guard),
    db
      .prepare(
        `INSERT INTO sync_operations (household_id, operation_id, user_id, entity_type, entity_id,
           result_revision, response_json, created_at)
         SELECT ?, ?, ?, 'liability', ?, 1, ?, ?
         WHERE EXISTS (SELECT 1 FROM liabilities WHERE id = ? AND household_id = ?)
           AND ${SYNC_GUARD_SQL}`,
      )
      .bind(householdId, operationId, actorUserId, liabilityId, responseJson, now, liabilityId, householdId, ...guard),
  ]

  const results = await runBatch(db, statements)
  if (changesAt(results, 0) === 0) {
    return conflictOrReplay<ManualLiabilityResult>(drizzleDb, householdId, operationId)
  }
  return result
}

// ---------------------------------------------------------------------------
// Append a dated liability balance snapshot
// ---------------------------------------------------------------------------

export async function createLiabilitySnapshot(
  db: D1Database,
  rawInput: unknown,
): Promise<LiabilitySnapshotResult> {
  const input = parseInput(liabilitySnapshotCreateSchema, rawInput, 'liability snapshot')
  const { householdId, actorUserId, operationId, liabilityId } = input
  const drizzleDb: Db = createDb(db)
  const replay = await replaySyncOperation<LiabilitySnapshotResult>(drizzleDb, householdId, operationId)
  if (replay) return replay

  if (input.valuedOn > input.today) {
    throw validationError('Tanggal pembaruan kewajiban tidak boleh di masa depan', {
      valuedOn: input.valuedOn,
      today: input.today,
    })
  }
  const liability = await getLiability(drizzleDb, householdId, liabilityId)
  if (!liability) {
    throw validationError('Kewajiban tidak ditemukan di ruang keluarga ini', { liabilityId })
  }
  if (liability.status !== 'active') {
    throw validationError('Kewajiban yang sudah diarsipkan tidak dapat diperbarui', {
      liabilityId,
      status: liability.status,
    })
  }
  const snapshots = await listLiabilitySnapshots(drizzleDb, householdId, liabilityId)
  const previousBalance = latestLiabilityBalance(
    snapshots.map((snapshot) => ({
      id: snapshot.id,
      liabilityId: snapshot.liabilityId,
      balance: snapshot.balance,
      valuedOn: snapshot.valuedOn,
      createdAt: snapshot.createdAt,
    })),
  )
  const nextRevision = liability.revision + 1
  const balanceChange = input.balance - previousBalance
  const now = resolveNow(input.now)
  const snapshotId = newId()
  const note = input.note ?? null
  const guard = syncGuardParams(householdId, operationId)
  const result: LiabilitySnapshotResult = {
    liabilityId,
    snapshotId,
    operationId,
    balance: input.balance,
    valuedOn: input.valuedOn,
    previousBalance,
    balanceChange,
    liabilityRevision: nextRevision,
    createdAt: now,
  }
  const responseJson = serializeResult(result)

  const statements: D1PreparedStatement[] = [
    db
      .prepare(
        `INSERT INTO liability_snapshots (id, liability_id, household_id, balance, valued_on, note, created_by, created_at)
         SELECT ?, ?, ?, ?, ?, ?, ?, ?
         WHERE ${SYNC_GUARD_SQL}
           AND EXISTS (
             SELECT 1 FROM liabilities WHERE id = ? AND household_id = ? AND status = 'active' AND revision = ?
           )`,
      )
      .bind(
        snapshotId,
        liabilityId,
        householdId,
        input.balance,
        input.valuedOn,
        note,
        actorUserId,
        now,
        ...guard,
        liabilityId,
        householdId,
        liability.revision,
      ),
    db
      .prepare(
        `UPDATE liabilities SET revision = revision + 1, updated_at = ?
         WHERE id = ? AND household_id = ? AND status = 'active' AND revision = ?
           AND EXISTS (SELECT 1 FROM liability_snapshots WHERE id = ? AND household_id = ?)
           AND ${SYNC_GUARD_SQL}`,
      )
      .bind(now, liabilityId, householdId, liability.revision, snapshotId, householdId, ...guard),
    db
      .prepare(
        `INSERT INTO audit_events (id, household_id, actor_user_id, action, entity_type, entity_id,
           before_json, after_json, created_at, operation_id)
         SELECT ?, ?, ?, 'liability.snapshot', 'liability', ?, ?, ?, ?, ?
         WHERE EXISTS (SELECT 1 FROM liability_snapshots WHERE id = ? AND household_id = ?)
           AND ${SYNC_GUARD_SQL}`,
      )
      .bind(
        newId(),
        householdId,
        actorUserId,
        liabilityId,
        JSON.stringify({ liabilityId, balance: previousBalance }),
        JSON.stringify({
          liabilityId,
          snapshotId,
          balance: input.balance,
          valuedOn: input.valuedOn,
          note,
        }),
        now,
        operationId,
        snapshotId,
        householdId,
        ...guard,
      ),
    db
      .prepare(
        `INSERT INTO change_log (household_id, entity_type, entity_id, revision, deleted, changed_at)
         SELECT ?, 'liability_snapshot', ?, 1, 0, ?
         WHERE EXISTS (SELECT 1 FROM liability_snapshots WHERE id = ? AND household_id = ?)
           AND ${SYNC_GUARD_SQL}`,
      )
      .bind(householdId, snapshotId, now, snapshotId, householdId, ...guard),
    db
      .prepare(
        `INSERT INTO change_log (household_id, entity_type, entity_id, revision, deleted, changed_at)
         SELECT ?, 'liability', ?, ?, 0, ?
         WHERE EXISTS (SELECT 1 FROM liabilities WHERE id = ? AND household_id = ? AND revision = ?)
           AND ${SYNC_GUARD_SQL}`,
      )
      .bind(householdId, liabilityId, nextRevision, now, liabilityId, householdId, nextRevision, ...guard),
    db
      .prepare(
        `INSERT INTO sync_operations (household_id, operation_id, user_id, entity_type, entity_id,
           result_revision, response_json, created_at)
         SELECT ?, ?, ?, 'liability_snapshot', ?, ?, ?, ?
         WHERE EXISTS (SELECT 1 FROM liability_snapshots WHERE id = ? AND household_id = ?)
           AND ${SYNC_GUARD_SQL}`,
      )
      .bind(
        householdId,
        operationId,
        actorUserId,
        snapshotId,
        nextRevision,
        responseJson,
        now,
        snapshotId,
        householdId,
        ...guard,
      ),
  ]

  const results = await runBatch(db, statements)
  if (changesAt(results, 0) === 0) {
    return conflictOrReplay<LiabilitySnapshotResult>(drizzleDb, householdId, operationId)
  }
  return result
}
