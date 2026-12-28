/**
 * Shared helpers for Phase 1 D1 services: input validation, idempotency
 * lookup, guarded-batch SQL fragments, and SQLite error mapping.
 */
import type { z } from 'zod'
import { AppError, isAppError } from '../../shared/errors'
import type { Db } from '../db/client'
import { getSyncOperation } from '../db/queries'

/** UUID v4 from the runtime crypto (Workers and Bun both expose global crypto). */
export function newId(): string {
  return crypto.randomUUID()
}

export function resolveNow(now?: string): string {
  return now ?? new Date().toISOString()
}

/** Validates unknown input and converts Zod failures into the shared VALIDATION_ERROR envelope. */
export function parseInput<S extends z.ZodType>(schema: S, input: unknown, label: string): z.output<S> {
  const result = schema.safeParse(input)
  if (!result.success) {
    throw new AppError('VALIDATION_ERROR', `${label} validation failed`, {
      issues: result.error.issues.map((issue) => ({
        path: issue.path.map(String).join('.'),
        code: issue.code,
        message: issue.message,
      })),
    })
  }
  return result.data
}

/** Validates a stored text enum value at the database boundary. */
export function expectEnum<T extends string>(
  guard: (value: string) => value is T,
  value: string,
  label: string,
): T {
  if (!guard(value)) {
    throw new AppError('INTERNAL_ERROR', `Unexpected stored value for ${label}`, { label, value })
  }
  return value
}

/** Returns the stored response for an already processed operation, if any. */
export async function replaySyncOperation<T>(
  db: Db,
  householdId: string,
  operationId: string,
): Promise<T | null> {
  const existing = await getSyncOperation(db, householdId, operationId)
  if (!existing) return null
  return JSON.parse(existing.responseJson) as T
}

export function serializeResult(result: unknown): string {
  return JSON.stringify(result)
}

/**
 * Guarded batch returned zero changes: either the same operation already
 * committed (return its stored result) or the optimistic guard lost a race.
 */
export async function conflictOrReplay<T>(
  db: Db,
  householdId: string,
  operationId: string,
): Promise<T> {
  const stored = await replaySyncOperation<T>(db, householdId, operationId)
  if (stored) return stored
  throw new AppError('CONFLICT', 'Data sudah berubah di perangkat lain', {
    operationId,
    server: null,
  })
}

/** SQL predicate preventing any write once this operation id has been recorded. */
export const SYNC_GUARD_SQL =
  'NOT EXISTS (SELECT 1 FROM sync_operations WHERE household_id = ? AND operation_id = ?)'

/** Bind parameters for SYNC_GUARD_SQL, in order. */
export function syncGuardParams(householdId: string, operationId: string): [string, string] {
  return [householdId, operationId]
}

/** Reads `meta.changes` from a specific D1 batch statement result. */
export function changesAt(results: ReadonlyArray<{ meta?: { changes?: number } }>, index: number): number {
  return results[index]?.meta?.changes ?? 0
}

/** Maps SQLite trigger RAISE(ABORT, code) errors to the shared AppError codes. */
export function mapSqliteError(error: unknown): never {
  if (isAppError(error)) throw error
  const message = error instanceof Error ? error.message : String(error)
  if (message.includes('INSUFFICIENT_BALANCE')) {
    throw new AppError('INSUFFICIENT_BALANCE', 'Allocation exceeds the account balance available for goals', {
      constraint: 'INSUFFICIENT_BALANCE',
    })
  }
  if (message.includes('MODE_LOCKED')) {
    throw new AppError('MODE_LOCKED', 'Pocket account isolation rejected this detail spending entry', {
      constraint: 'MODE_LOCKED',
    })
  }
  if (message.includes('HOUSEHOLD_FULL')) {
    throw new AppError('HOUSEHOLD_FULL', 'Household already has two active members', {
      constraint: 'HOUSEHOLD_FULL',
    })
  }
  throw error
}

/** Runs a D1 batch and maps constraint trigger errors to AppError. */
export async function runBatch<T = unknown>(
  db: D1Database,
  statements: D1PreparedStatement[],
): Promise<D1Result<T>[]> {
  try {
    return await db.batch<T>(statements)
  } catch (error) {
    mapSqliteError(error)
  }
}
