/**
 * Phase 4 goal management (FR-06, AC-18):
 * create goals with optional target, edit metadata with optimistic revision,
 * and mark a goal complete without deleting history. Fund movements
 * (allocate/release/use) are the Phase 1 atomic services in goals.ts.
 */
import { conflictError, validationError } from '../../domain/errors'
import {
  goalCompleteSchema,
  goalCreateSchema,
  goalUpdateSchema,
  type GoalMutationResult,
} from '../../shared/phase4'
import { createDb, type Db } from '../db/client'
import { getGoal } from '../db/queries'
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

type GoalRowLike = NonNullable<Awaited<ReturnType<typeof getGoal>>>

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
    throw validationError('Penanggung jawab tujuan harus anggota aktif ruang keluarga', { ownerUserId })
  }
  return ownerUserId
}

function goalState(goal: GoalRowLike) {
  return {
    goalId: goal.id,
    revision: goal.revision,
    status: goal.status,
    name: goal.name,
    targetAmount: goal.targetAmount,
    targetDate: goal.targetDate,
    ownerUserId: goal.ownerUserId,
    note: goal.note,
    completedAt: goal.completedAt,
  }
}

function goalResult(
  goal: {
    id: string
    name: string
    targetAmount: number | null
    targetDate: string | null
    ownerUserId: string | null
    note: string | null
    status: string
    completedAt: string | null
    revision: number
    createdAt: string
    updatedAt: string
  },
  operationId: string,
): GoalMutationResult {
  return {
    goalId: goal.id,
    operationId,
    name: goal.name,
    targetAmount: goal.targetAmount,
    targetDate: goal.targetDate,
    ownerUserId: goal.ownerUserId,
    note: goal.note,
    status: goal.status === 'completed' ? 'completed' : goal.status === 'archived' ? 'archived' : 'active',
    completedAt: goal.completedAt,
    revision: goal.revision,
    createdAt: goal.createdAt,
    updatedAt: goal.updatedAt,
  }
}

// ---------------------------------------------------------------------------
// Create
// ---------------------------------------------------------------------------

export async function createGoal(
  db: D1Database,
  rawInput: unknown,
): Promise<GoalMutationResult> {
  const input = parseInput(goalCreateSchema, rawInput, 'goal create')
  const { householdId, actorUserId, operationId } = input
  const drizzleDb: Db = createDb(db)
  const replay = await replaySyncOperation<GoalMutationResult>(drizzleDb, householdId, operationId)
  if (replay) return replay

  const ownerUserId = await requireActiveOwner(db, householdId, input.ownerUserId)
  const targetAmount = input.targetAmount ?? null
  const targetDate = input.targetDate ?? null
  const note = input.note ?? null
  const now = resolveNow(input.now)
  const goalId = newId()
  const guard = syncGuardParams(householdId, operationId)
  const result = goalResult(
    {
      id: goalId,
      name: input.name,
      targetAmount,
      targetDate,
      ownerUserId,
      note,
      status: 'active',
      completedAt: null,
      revision: 1,
      createdAt: now,
      updatedAt: now,
    },
    operationId,
  )
  const responseJson = serializeResult(result)

  const statements: D1PreparedStatement[] = [
    db
      .prepare(
        `INSERT INTO goals (id, household_id, name, target_amount, target_date, owner_user_id, note,
           status, completed_at, revision, created_at, updated_at)
         SELECT ?, ?, ?, ?, ?, ?, ?, 'active', NULL, 1, ?, ?
         WHERE ${SYNC_GUARD_SQL}`,
      )
      .bind(
        goalId,
        householdId,
        input.name,
        targetAmount,
        targetDate,
        ownerUserId,
        note,
        now,
        now,
        ...guard,
      ),
    db
      .prepare(
        `INSERT INTO audit_events (id, household_id, actor_user_id, action, entity_type, entity_id,
           before_json, after_json, created_at, operation_id)
         SELECT ?, ?, ?, 'goal.create', 'goal', ?, NULL, ?, ?, ?
         WHERE EXISTS (SELECT 1 FROM goals WHERE id = ? AND household_id = ?)
           AND ${SYNC_GUARD_SQL}`,
      )
      .bind(
        newId(),
        householdId,
        actorUserId,
        goalId,
        JSON.stringify({ goalId, name: input.name, targetAmount, targetDate, ownerUserId, note }),
        now,
        operationId,
        goalId,
        householdId,
        ...guard,
      ),
    db
      .prepare(
        `INSERT INTO change_log (household_id, entity_type, entity_id, revision, deleted, changed_at)
         SELECT ?, 'goal', ?, 1, 0, ?
         WHERE EXISTS (SELECT 1 FROM goals WHERE id = ? AND household_id = ?)
           AND ${SYNC_GUARD_SQL}`,
      )
      .bind(householdId, goalId, now, goalId, householdId, ...guard),
    db
      .prepare(
        `INSERT INTO sync_operations (household_id, operation_id, user_id, entity_type, entity_id,
           result_revision, response_json, created_at)
         SELECT ?, ?, ?, 'goal', ?, 1, ?, ?
         WHERE EXISTS (SELECT 1 FROM goals WHERE id = ? AND household_id = ?)
           AND ${SYNC_GUARD_SQL}`,
      )
      .bind(householdId, operationId, actorUserId, goalId, responseJson, now, goalId, householdId, ...guard),
  ]

  const results = await runBatch(db, statements)
  if (changesAt(results, 0) === 0) {
    return conflictOrReplay<GoalMutationResult>(drizzleDb, householdId, operationId)
  }
  return result
}

// ---------------------------------------------------------------------------
// Update
// ---------------------------------------------------------------------------

export async function updateGoal(
  db: D1Database,
  rawInput: unknown,
): Promise<GoalMutationResult> {
  const input = parseInput(goalUpdateSchema, rawInput, 'goal update')
  const { householdId, actorUserId, operationId, goalId, baseRevision } = input
  const drizzleDb: Db = createDb(db)
  const replay = await replaySyncOperation<GoalMutationResult>(drizzleDb, householdId, operationId)
  if (replay) return replay

  const goal = await getGoal(drizzleDb, householdId, goalId)
  if (!goal) {
    throw validationError('Tujuan tidak ditemukan di ruang keluarga ini', { goalId })
  }
  if (goal.status !== 'active') {
    throw validationError('Tujuan yang sudah selesai atau diarsipkan tidak dapat diubah', {
      goalId,
      status: goal.status,
    })
  }
  if (goal.revision !== baseRevision) {
    throw conflictError('Tujuan sudah berubah di perangkat lain', { server: goalState(goal) })
  }

  const nextName = input.name ?? goal.name
  const nextTargetAmount = input.targetAmount !== undefined ? input.targetAmount : goal.targetAmount
  const nextTargetDate = input.targetDate !== undefined ? input.targetDate : goal.targetDate
  const nextOwner =
    input.ownerUserId !== undefined
      ? await requireActiveOwner(db, householdId, input.ownerUserId)
      : goal.ownerUserId
  const nextNote = input.note !== undefined ? input.note : goal.note
  const nextRevision = goal.revision + 1
  const now = resolveNow(input.now)
  const guard = syncGuardParams(householdId, operationId)
  const result = goalResult(
    {
      id: goal.id,
      name: nextName,
      targetAmount: nextTargetAmount,
      targetDate: nextTargetDate,
      ownerUserId: nextOwner,
      note: nextNote,
      status: goal.status,
      completedAt: goal.completedAt,
      revision: nextRevision,
      createdAt: goal.createdAt,
      updatedAt: now,
    },
    operationId,
  )
  const responseJson = serializeResult(result)

  const statements: D1PreparedStatement[] = [
    db
      .prepare(
        `UPDATE goals
         SET name = ?, target_amount = ?, target_date = ?, owner_user_id = ?, note = ?,
             revision = revision + 1, updated_at = ?
         WHERE id = ? AND household_id = ? AND status = 'active' AND revision = ?
           AND ${SYNC_GUARD_SQL}`,
      )
      .bind(
        nextName,
        nextTargetAmount,
        nextTargetDate,
        nextOwner,
        nextNote,
        now,
        goalId,
        householdId,
        baseRevision,
        ...guard,
      ),
    db
      .prepare(
        `INSERT INTO audit_events (id, household_id, actor_user_id, action, entity_type, entity_id,
           before_json, after_json, created_at, operation_id)
         SELECT ?, ?, ?, 'goal.update', 'goal', ?, ?, ?, ?, ?
         WHERE EXISTS (SELECT 1 FROM goals WHERE id = ? AND household_id = ? AND revision = ?)
           AND ${SYNC_GUARD_SQL}`,
      )
      .bind(
        newId(),
        householdId,
        actorUserId,
        goalId,
        JSON.stringify({
          name: goal.name,
          targetAmount: goal.targetAmount,
          targetDate: goal.targetDate,
          ownerUserId: goal.ownerUserId,
          note: goal.note,
        }),
        JSON.stringify({
          name: nextName,
          targetAmount: nextTargetAmount,
          targetDate: nextTargetDate,
          ownerUserId: nextOwner,
          note: nextNote,
        }),
        now,
        operationId,
        goalId,
        householdId,
        nextRevision,
        ...guard,
      ),
    db
      .prepare(
        `INSERT INTO change_log (household_id, entity_type, entity_id, revision, deleted, changed_at)
         SELECT ?, 'goal', ?, ?, 0, ?
         WHERE EXISTS (SELECT 1 FROM goals WHERE id = ? AND household_id = ? AND revision = ?)
           AND ${SYNC_GUARD_SQL}`,
      )
      .bind(householdId, goalId, nextRevision, now, goalId, householdId, nextRevision, ...guard),
    db
      .prepare(
        `INSERT INTO sync_operations (household_id, operation_id, user_id, entity_type, entity_id,
           result_revision, response_json, created_at)
         SELECT ?, ?, ?, 'goal', ?, ?, ?, ?
         WHERE EXISTS (SELECT 1 FROM goals WHERE id = ? AND household_id = ? AND revision = ?)
           AND ${SYNC_GUARD_SQL}`,
      )
      .bind(
        householdId,
        operationId,
        actorUserId,
        goalId,
        nextRevision,
        responseJson,
        now,
        goalId,
        householdId,
        nextRevision,
        ...guard,
      ),
  ]

  const results = await runBatch(db, statements)
  if (changesAt(results, 0) === 0) {
    return conflictOrReplay<GoalMutationResult>(drizzleDb, householdId, operationId)
  }
  return result
}

// ---------------------------------------------------------------------------
// Mark complete (manual, keeps history and allocations)
// ---------------------------------------------------------------------------

export async function completeGoal(
  db: D1Database,
  rawInput: unknown,
): Promise<GoalMutationResult> {
  const input = parseInput(goalCompleteSchema, rawInput, 'goal complete')
  const { householdId, actorUserId, operationId, goalId, baseRevision } = input
  const drizzleDb: Db = createDb(db)
  const replay = await replaySyncOperation<GoalMutationResult>(drizzleDb, householdId, operationId)
  if (replay) return replay

  const goal = await getGoal(drizzleDb, householdId, goalId)
  if (!goal) {
    throw validationError('Tujuan tidak ditemukan di ruang keluarga ini', { goalId })
  }
  if (goal.status !== 'active') {
    throw validationError('Hanya tujuan aktif yang dapat ditandai selesai', {
      goalId,
      status: goal.status,
    })
  }
  if (goal.revision !== baseRevision) {
    throw conflictError('Tujuan sudah berubah di perangkat lain', { server: goalState(goal) })
  }

  const nextRevision = goal.revision + 1
  const now = resolveNow(input.now)
  const guard = syncGuardParams(householdId, operationId)
  const result = goalResult(
    {
      id: goal.id,
      name: goal.name,
      targetAmount: goal.targetAmount,
      targetDate: goal.targetDate,
      ownerUserId: goal.ownerUserId,
      note: goal.note,
      status: 'completed',
      completedAt: now,
      revision: nextRevision,
      createdAt: goal.createdAt,
      updatedAt: now,
    },
    operationId,
  )
  const responseJson = serializeResult(result)

  const statements: D1PreparedStatement[] = [
    db
      .prepare(
        `UPDATE goals
         SET status = 'completed', completed_at = ?, revision = revision + 1, updated_at = ?
         WHERE id = ? AND household_id = ? AND status = 'active' AND revision = ?
           AND ${SYNC_GUARD_SQL}`,
      )
      .bind(now, now, goalId, householdId, baseRevision, ...guard),
    db
      .prepare(
        `INSERT INTO audit_events (id, household_id, actor_user_id, action, entity_type, entity_id,
           before_json, after_json, created_at, operation_id)
         SELECT ?, ?, ?, 'goal.complete', 'goal', ?, ?, ?, ?, ?
         WHERE EXISTS (SELECT 1 FROM goals WHERE id = ? AND household_id = ? AND revision = ?)
           AND ${SYNC_GUARD_SQL}`,
      )
      .bind(
        newId(),
        householdId,
        actorUserId,
        goalId,
        JSON.stringify({ goalId, status: 'active', revision: goal.revision }),
        JSON.stringify({ goalId, status: 'completed', completedAt: now, revision: nextRevision }),
        now,
        operationId,
        goalId,
        householdId,
        nextRevision,
        ...guard,
      ),
    db
      .prepare(
        `INSERT INTO change_log (household_id, entity_type, entity_id, revision, deleted, changed_at)
         SELECT ?, 'goal', ?, ?, 0, ?
         WHERE EXISTS (SELECT 1 FROM goals WHERE id = ? AND household_id = ? AND revision = ?)
           AND ${SYNC_GUARD_SQL}`,
      )
      .bind(householdId, goalId, nextRevision, now, goalId, householdId, nextRevision, ...guard),
    db
      .prepare(
        `INSERT INTO sync_operations (household_id, operation_id, user_id, entity_type, entity_id,
           result_revision, response_json, created_at)
         SELECT ?, ?, ?, 'goal', ?, ?, ?, ?
         WHERE EXISTS (SELECT 1 FROM goals WHERE id = ? AND household_id = ? AND revision = ?)
           AND ${SYNC_GUARD_SQL}`,
      )
      .bind(
        householdId,
        operationId,
        actorUserId,
        goalId,
        nextRevision,
        responseJson,
        now,
        goalId,
        householdId,
        nextRevision,
        ...guard,
      ),
  ]

  const results = await runBatch(db, statements)
  if (changesAt(results, 0) === 0) {
    return conflictOrReplay<GoalMutationResult>(drizzleDb, householdId, operationId)
  }
  return result
}
