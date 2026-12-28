/**
 * Scheduled R2 backup job & restore helper (DEV_PLAN §6B #8, §9.2).
 *
 * Writes one versioned JSON backup per active household to R2 at
 * `backups/<householdId>/<YYYY-MM-DD>.json`, rotates backups older than 30
 * days, and supports restoring from R2 through the exact same preview + commit
 * import pipeline.
 */
import { DAY_MS } from '../../shared/constants'
import { dateInTimeZone } from '../../shared/calendar'
import { AppError } from '../../shared/errors'
import {
  freshPhase6OperationId,
  restoreFromR2Schema,
  type AzBudgetBackupV1,
} from '../../shared/phase6'
import { parseInput } from '../services/helpers'
import {
  commitHouseholdImport,
  exportHouseholdBackup,
  previewHouseholdImport,
} from '../services/backup'
import type { ImportBackupResult } from '../services/import'

export const BACKUP_RETENTION_DAYS = 30

export function backupObjectKey(householdId: string, date: string): string {
  return `backups/${householdId}/${date}.json`
}

function extractDateFromBackupKey(householdId: string, key: string): string | null {
  const prefix = `backups/${householdId}/`
  if (!key.startsWith(prefix) || !key.endsWith('.json')) return null
  const datePart = key.slice(prefix.length, -'.json'.length)
  return /^\d{4}-\d{2}-\d{2}$/u.test(datePart) ? datePart : null
}

export async function backupHouseholdToR2(
  db: D1Database,
  r2: R2Bucket,
  input: { householdId: string; date?: string; nowMs?: number },
): Promise<{ key: string; bytes: number; rotatedKeys: string[] }> {
  const nowMs = input.nowMs ?? Date.now()
  const backup: AzBudgetBackupV1 = await exportHouseholdBackup(db, {
    householdId: input.householdId,
    nowMs,
  })
  const date = input.date ?? dateInTimeZone(nowMs, backup.sourceHousehold.timezone)
  const key = backupObjectKey(input.householdId, date)
  const json = JSON.stringify(backup)
  const bytes = new TextEncoder().encode(json).byteLength

  await r2.put(key, json, {
    httpMetadata: {
      contentType: 'application/json; charset=utf-8',
    },
    customMetadata: {
      householdId: input.householdId,
      date,
      schemaVersion: String(backup.schemaVersion),
    },
  })

  // Rotate backups older than 30 days for this household.
  const cutoffDate = new Date(nowMs - BACKUP_RETENTION_DAYS * DAY_MS).toISOString().slice(0, 10)
  const listed = await r2.list({ prefix: `backups/${input.householdId}/` })
  const rotatedKeys: string[] = []
  for (const obj of listed.objects) {
    const objDate = extractDateFromBackupKey(input.householdId, obj.key)
    if (objDate && objDate < cutoffDate) {
      rotatedKeys.push(obj.key)
    }
  }
  if (rotatedKeys.length > 0) {
    await r2.delete(rotatedKeys)
  }

  return { key, bytes, rotatedKeys }
}

export async function listHouseholdR2Backups(
  r2: R2Bucket,
  householdId: string,
): Promise<Array<{ key: string; date: string | null; size: number; uploaded: string }>> {
  const listed = await r2.list({ prefix: `backups/${householdId}/` })
  return listed.objects
    .map((obj) => ({
      key: obj.key,
      date: extractDateFromBackupKey(householdId, obj.key),
      size: obj.size,
      uploaded: obj.uploaded.toISOString(),
    }))
    .sort((a, b) => (b.date ?? b.key).localeCompare(a.date ?? a.key))
}

export async function restoreHouseholdFromR2(
  db: D1Database,
  kv: KVNamespace,
  r2: R2Bucket,
  rawInput: unknown,
): Promise<ImportBackupResult> {
  const input = parseInput(restoreFromR2Schema, rawInput, 'r2 restore')
  const object = await r2.get(input.key)
  if (!object) {
    throw new AppError('NOT_FOUND', 'Arsip cadangan R2 tidak ditemukan.', { key: input.key })
  }
  const text = await object.text()
  const bytes = new TextEncoder().encode(text).byteLength
  let parsedJson: unknown
  try {
    parsedJson = JSON.parse(text) as unknown
  } catch {
    throw new AppError('VALIDATION_ERROR', 'File cadangan R2 bukan JSON yang valid.')
  }

  const nowMs = input.now ? Date.parse(input.now) : Date.now()
  const preview = await previewHouseholdImport(db, kv, {
    householdId: input.householdId,
    actorUserId: input.actorUserId,
    rawPayload: parsedJson,
    rawByteLength: bytes,
    nowMs,
  })

  const household = await db
    .prepare('SELECT timezone FROM households WHERE id = ? LIMIT 1')
    .bind(input.householdId)
    .first<{ timezone: string }>()

  return commitHouseholdImport(db, kv, {
    householdId: input.householdId,
    actorUserId: input.actorUserId,
    timezone: household?.timezone ?? 'Asia/Jakarta',
    rawBody: {
      importToken: preview.importToken,
      operationId: input.operationId ?? freshPhase6OperationId('r2restore'),
      memberMapping: input.memberMapping,
    },
    nowMs,
  })
}
