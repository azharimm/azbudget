/**
 * Periodic retention cleanup job (DEV_PLAN §9.2).
 *
 * Cleans expired/revoked sessions, old expired/revoked invitations (>7d),
 * expired rate-limit counters, old sync_operations (>90d), and soft-deleted
 * households past the 7-day recovery window.
 */
import { DAY_MS } from '../../shared/constants'

export interface CleanupResult {
  sessionsDeleted: number
  invitationsDeleted: number
  rateLimitsDeleted: number
  syncOperationsDeleted: number
  householdsPurged: number
}

export async function runCleanupJob(
  db: D1Database,
  nowMs = Date.now(),
): Promise<CleanupResult> {
  const nowIso = new Date(nowMs).toISOString()
  const nowSeconds = Math.floor(nowMs / 1000)
  const cutoff1d = new Date(nowMs - 1 * DAY_MS).toISOString()
  const cutoff7d = new Date(nowMs - 7 * DAY_MS).toISOString()
  const cutoff90d = new Date(nowMs - 90 * DAY_MS).toISOString()

  const batchResults = await db.batch([
    db
      .prepare(
        `DELETE FROM sessions
         WHERE expires_at <= ?
            OR (revoked_at IS NOT NULL AND revoked_at <= ?)`,
      )
      .bind(nowIso, cutoff1d),
    db
      .prepare(
        `DELETE FROM invitations
         WHERE expires_at <= ?
            OR (revoked_at IS NOT NULL AND revoked_at <= ?)`,
      )
      .bind(cutoff7d, cutoff7d),
    db
      .prepare('DELETE FROM rate_limits WHERE expires_at <= ?')
      .bind(nowSeconds),
    db
      .prepare('DELETE FROM sync_operations WHERE created_at <= ?')
      .bind(cutoff90d),
  ])

  const expiredHouseholds = await db
    .prepare(
      `SELECT id FROM households
       WHERE deleted_at IS NOT NULL AND deleted_at <= ?`,
    )
    .bind(cutoff7d)
    .all<{ id: string }>()

  let householdsPurged = 0
  if (expiredHouseholds.results.length > 0) {
    const deleteStatements: D1PreparedStatement[] = [
      db.prepare('PRAGMA defer_foreign_keys = ON'),
    ]
    for (const row of expiredHouseholds.results) {
      deleteStatements.push(db.prepare('DELETE FROM households WHERE id = ?').bind(row.id))
    }
    const purgeResult = await db.batch(deleteStatements)
    for (let index = 1; index < purgeResult.length; index++) {
      householdsPurged += purgeResult[index]?.meta?.changes ?? 0
    }
  }

  return {
    sessionsDeleted: batchResults[0]?.meta?.changes ?? 0,
    invitationsDeleted: batchResults[1]?.meta?.changes ?? 0,
    rateLimitsDeleted: batchResults[2]?.meta?.changes ?? 0,
    syncOperationsDeleted: batchResults[3]?.meta?.changes ?? 0,
    householdsPurged,
  }
}
