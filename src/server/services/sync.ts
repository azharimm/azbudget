/**
 * Foreground sync pull & push services (DEV_PLAN §5.2, §5.3C, Milestone 6A).
 *
 * - `pullSyncChanges`: returns incremental change_log entries after `since`, or
 *   triggers a full resync with fresh household workspace snapshots when
 *   `since === 0` or the cursor is stale/out-of-range.
 * - `pushSyncOperations`: processes up to 50 queued offline mutations
 *   (`detail_event_create` and `summary_report_create` only). Idempotent by
 *   `operationId`; `409 CONFLICT` returns server state without overwriting or
 *   aborting independent operations in the batch.
 */
import { dateInTimeZone } from '../../shared/calendar'
import { isAppError } from '../../shared/errors'
import {
  syncPushRequestSchema,
  type SyncChangeItem,
  type SyncPullResponse,
  type SyncPushOperationResult,
  type SyncPushRequest,
  type SyncPushResponse,
} from '../../shared/phase6'
import { createDb } from '../db/client'
import { listChangeLogSince } from '../db/queries'
import { getBudgetWorkspace } from './budget'
import { recordDetailEvent } from './events'
import { parseInput } from './helpers'
import { getHistory } from './history'
import { getAccountsWorkspace, getGoalsWorkspace, getHouseholdSummary } from './phase4-workspace'
import { saveSummaryReport } from './reports'

async function readChangeLogBounds(
  db: D1Database,
  householdId: string,
): Promise<{ minSeq: number; maxSeq: number }> {
  const row = await db
    .prepare(
      `SELECT COALESCE(MIN(seq), 0) AS min_seq, COALESCE(MAX(seq), 0) AS max_seq
       FROM change_log
       WHERE household_id = ?`,
    )
    .bind(householdId)
    .first<{ min_seq: number; max_seq: number }>()
  return {
    minSeq: Number(row?.min_seq ?? 0),
    maxSeq: Number(row?.max_seq ?? 0),
  }
}

async function fetchHouseholdSnapshots(
  db: D1Database,
  householdId: string,
  nowMs: number,
): Promise<NonNullable<SyncPullResponse['snapshots']>> {
  const [summary, budget, accounts, goals, history] = await Promise.all([
    getHouseholdSummary(db, { householdId, month: null, nowMs }),
    getBudgetWorkspace(db, { householdId, month: null, nowMs }),
    getAccountsWorkspace(db, { householdId, nowMs }),
    getGoalsWorkspace(db, { householdId, month: null, nowMs }),
    getHistory(db, householdId, { limit: 200 }),
  ])
  return { summary, budget, accounts, goals, history }
}

export async function pullSyncChanges(
  db: D1Database,
  input: {
    householdId: string
    timezone: string
    since?: number | null
    nowMs?: number
  },
): Promise<SyncPullResponse> {
  const nowMs = input.nowMs ?? Date.now()
  const serverTime = new Date(nowMs).toISOString()
  const today = dateInTimeZone(nowMs, input.timezone)
  const since =
    typeof input.since === 'number' && Number.isInteger(input.since) && input.since > 0
      ? input.since
      : 0

  const bounds = await readChangeLogBounds(db, input.householdId)
  const cursorOutOfRange = since > bounds.maxSeq && bounds.maxSeq >= 0 && since > 0
  const cursorTooOld = since > 0 && bounds.minSeq > 0 && since < bounds.minSeq - 1

  if (since === 0 || cursorOutOfRange || cursorTooOld) {
    const snapshots = await fetchHouseholdSnapshots(db, input.householdId, nowMs)
    return {
      mode: 'full',
      requireFullResync: cursorOutOfRange || cursorTooOld,
      cursor: bounds.maxSeq,
      serverTime,
      today,
      householdId: input.householdId,
      changes: [],
      hasMore: false,
      snapshots,
    }
  }

  const drizzleDb = createDb(db)
  const rows = await listChangeLogSince(drizzleDb, input.householdId, since, 200)
  const changes: SyncChangeItem[] = rows.map((row) => ({
    seq: row.seq,
    entityType: row.entityType,
    entityId: row.entityId,
    revision: row.revision,
    deleted: row.deleted === 1,
    changedAt: row.changedAt,
  }))

  if (changes.length === 0) {
    return {
      mode: 'delta',
      requireFullResync: false,
      cursor: since,
      serverTime,
      today,
      householdId: input.householdId,
      changes: [],
      hasMore: false,
    }
  }

  const nextCursor = changes[changes.length - 1]!.seq
  const hasMore = rows.length === 200
  const snapshots = await fetchHouseholdSnapshots(db, input.householdId, nowMs)

  return {
    mode: 'delta',
    requireFullResync: false,
    cursor: nextCursor,
    serverTime,
    today,
    householdId: input.householdId,
    changes,
    hasMore,
    snapshots,
  }
}

export async function pushSyncOperations(
  db: D1Database,
  input: {
    householdId: string
    actorUserId: string
    timezone: string
    rawBody: SyncPushRequest | unknown
    nowMs?: number
  },
): Promise<SyncPushResponse> {
  const parsed = parseInput(syncPushRequestSchema, input.rawBody, 'sync push')
  const nowMs = input.nowMs ?? Date.now()
  const nowIso = new Date(nowMs).toISOString()
  const today = dateInTimeZone(nowMs, input.timezone)

  const results: SyncPushOperationResult[] = []

  for (const op of parsed.operations) {
    try {
      if (op.type === 'detail_event_create') {
        const result = await recordDetailEvent(db, {
          ...op.payload,
          operationId: op.operationId,
          householdId: input.householdId,
          actorUserId: input.actorUserId,
          today,
          now: nowIso,
        })
        results.push({
          operationId: op.operationId,
          type: op.type,
          status: 'applied',
          result,
        })
      } else {
        const result = await saveSummaryReport(db, {
          ...op.payload,
          operationId: op.operationId,
          householdId: input.householdId,
          actorUserId: input.actorUserId,
          today,
          now: nowIso,
        })
        results.push({
          operationId: op.operationId,
          type: op.type,
          status: 'applied',
          result,
        })
      }
    } catch (error) {
      if (isAppError(error)) {
        results.push({
          operationId: op.operationId,
          type: op.type,
          status: error.code === 'CONFLICT' ? 'conflict' : 'rejected',
          code: error.code,
          message: error.message,
          details: error.details,
        })
      } else {
        results.push({
          operationId: op.operationId,
          type: op.type,
          status: 'rejected',
          code: 'INTERNAL_ERROR',
          message: 'Unexpected server error during sync operation',
        })
      }
    }
  }

  const bounds = await readChangeLogBounds(db, input.householdId)
  return {
    cursor: bounds.maxSeq,
    syncedAt: nowIso,
    results,
  }
}
