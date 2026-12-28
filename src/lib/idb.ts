/**
 * Partitioned IndexedDB store per user + household (DEV_PLAN §4.3, PRD §12).
 *
 * Database name: `azbudget:u:<userId>:h:<householdId>`.
 * Switching accounts or logging out deletes old partitions so Account B never
 * sees Account A's drafts, cached balances, or conflicts (AC-25).
 */
import type { BudgetWorkspace, HistoryResponse } from '@/shared/phase3'
import type { AccountsWorkspace, GoalsWorkspace, HouseholdSummaryView } from '@/shared/phase4'
import type { SyncPushItem } from '@/shared/phase6'

const IDB_VERSION = 1
const PARTITION_PREFIX = 'azbudget:u:'
const REGISTRY_KEY = 'azbudget:idb-partitions'
const ACTIVE_KEY = 'azbudget:active-partition'

export type SnapshotKey = 'summary' | 'budget' | 'accounts' | 'goals' | 'history'

export interface SyncMetaRecord {
  key: 'sync'
  cursorSeq: number
  lastSyncedAt: string | null
  householdTimezone: string
  schemaVersion: number
}

export interface SnapshotMap {
  summary: HouseholdSummaryView
  budget: BudgetWorkspace
  accounts: AccountsWorkspace
  goals: GoalsWorkspace
  history: HistoryResponse
}

export interface SnapshotRecord<K extends SnapshotKey = SnapshotKey> {
  key: K
  data: SnapshotMap[K]
  updatedAt: string
}

export interface OutboxDisplayMeta {
  title: string
  subtitle: string
  amount: number
  signedDelta: number
  occurredOn: string
  kind: 'expense' | 'income' | 'refund' | 'summary_total' | 'summary_pocket'
  accountId: string | null
  accountName: string | null
  budgetItemId: string | null
  budgetItemName: string | null
  conditionDate?: string
  method?: 'total' | 'pocket'
}

export type OutboxRecord =
  | {
      operationId: string
      type: 'detail_event_create'
      payload: Extract<SyncPushItem, { type: 'detail_event_create' }>['payload']
      queuedAt: string
      status: 'pending' | 'failed'
      lastErrorCode?: string
      lastErrorMessage?: string
      display: OutboxDisplayMeta
    }
  | {
      operationId: string
      type: 'summary_report_create'
      payload: Extract<SyncPushItem, { type: 'summary_report_create' }>['payload']
      queuedAt: string
      status: 'pending' | 'failed'
      lastErrorCode?: string
      lastErrorMessage?: string
      display: OutboxDisplayMeta
    }

export interface ConflictServerReport {
  id: string
  revision: number
  method: 'total' | 'pocket'
  status: string
  reportedTotal: number | null
  reportedRemaining: number | null
  computedRealization: number
  appliedAccountDelta: number
  conditionDate: string
  createdAt: string
  createdBy: string
  baseReportId: string | null
}

export interface ConflictRecord {
  operationId: string
  itemId: string
  itemName: string
  method: 'total' | 'pocket'
  baseRevision: number
  serverRevision: number
  serverReport: ConflictServerReport | null
  minePayload: Extract<SyncPushItem, { type: 'summary_report_create' }>['payload']
  mineDisplay: OutboxDisplayMeta
  detectedAt: string
}

export function partitionDbName(userId: string, householdId: string): string {
  return `${PARTITION_PREFIX}${userId}:h:${householdId}`
}

function hasBrowserIdb(): boolean {
  return typeof window !== 'undefined' && typeof window.indexedDB !== 'undefined'
}

function readRegistry(): string[] {
  if (typeof window === 'undefined') return []
  try {
    const raw = window.localStorage.getItem(REGISTRY_KEY)
    if (!raw) return []
    const parsed = JSON.parse(raw) as unknown
    return Array.isArray(parsed) ? parsed.filter((v): v is string => typeof v === 'string') : []
  } catch {
    return []
  }
}

function writeRegistry(names: string[]): void {
  if (typeof window === 'undefined') return
  try {
    window.localStorage.setItem(REGISTRY_KEY, JSON.stringify([...new Set(names)]))
  } catch {
    // Ignore storage quota errors in private browsing.
  }
}

function registerPartitionName(name: string): void {
  const existing = readRegistry()
  if (!existing.includes(name)) {
    writeRegistry([...existing, name])
  }
}

export function readLastActivePartition(): { userId: string; householdId: string } | null {
  if (typeof window === 'undefined') return null
  try {
    const raw = window.localStorage.getItem(ACTIVE_KEY)
    if (!raw) return null
    const parsed = JSON.parse(raw) as { userId?: unknown; householdId?: unknown }
    if (typeof parsed.userId === 'string' && typeof parsed.householdId === 'string') {
      return { userId: parsed.userId, householdId: parsed.householdId }
    }
    return null
  } catch {
    return null
  }
}

export function setLastActivePartition(userId: string | null, householdId: string | null): void {
  if (typeof window === 'undefined') return
  try {
    if (!userId || !householdId) {
      window.localStorage.removeItem(ACTIVE_KEY)
    } else {
      window.localStorage.setItem(ACTIVE_KEY, JSON.stringify({ userId, householdId }))
    }
  } catch {
    // Ignore.
  }
}

function deleteDatabaseByName(name: string): Promise<void> {
  if (!hasBrowserIdb()) return Promise.resolve()
  return new Promise((resolve) => {
    try {
      const request = window.indexedDB.deleteDatabase(name)
      request.onsuccess = () => resolve()
      request.onerror = () => resolve()
      request.onblocked = () => resolve()
    } catch {
      resolve()
    }
  })
}

async function listKnownPartitionDbs(): Promise<string[]> {
  const names = new Set(readRegistry())
  if (hasBrowserIdb() && typeof window.indexedDB.databases === 'function') {
    try {
      const dbs = await window.indexedDB.databases()
      for (const db of dbs) {
        if (db.name && db.name.startsWith(PARTITION_PREFIX)) {
          names.add(db.name)
        }
      }
    } catch {
      // Some browsers restrict databases().
    }
  }
  return [...names]
}

/** Deletes a specific user/household partition database. */
export async function wipePartition(userId: string, householdId: string): Promise<void> {
  const name = partitionDbName(userId, householdId)
  await deleteDatabaseByName(name)
  writeRegistry(readRegistry().filter((entry) => entry !== name))
  const active = readLastActivePartition()
  if (active && active.userId === userId && active.householdId === householdId) {
    setLastActivePartition(null, null)
  }
}

/**
 * Deletes every AzBudget partition belonging to any OTHER user or household
 * before loading the active account's cache (AC-25).
 */
export async function wipeOtherPartitions(userId: string, householdId: string): Promise<void> {
  const current = partitionDbName(userId, householdId)
  const known = await listKnownPartitionDbs()
  const toDelete = known.filter((name) => name !== current)
  await Promise.all(toDelete.map((name) => deleteDatabaseByName(name)))
  writeRegistry(known.includes(current) ? [current] : [])
  setLastActivePartition(userId, householdId)
}

/** Deletes every AzBudget partition on explicit logout. */
export async function wipeAllPartitions(): Promise<void> {
  const known = await listKnownPartitionDbs()
  await Promise.all(known.map((name) => deleteDatabaseByName(name)))
  writeRegistry([])
  setLastActivePartition(null, null)
}

function openPartitionDb(userId: string, householdId: string): Promise<IDBDatabase | null> {
  if (!hasBrowserIdb()) return Promise.resolve(null)
  const name = partitionDbName(userId, householdId)
  registerPartitionName(name)

  return new Promise((resolve, reject) => {
    const request = window.indexedDB.open(name, IDB_VERSION)
    request.onupgradeneeded = () => {
      const db = request.result
      if (!db.objectStoreNames.contains('meta')) {
        db.createObjectStore('meta', { keyPath: 'key' })
      }
      if (!db.objectStoreNames.contains('snapshots')) {
        db.createObjectStore('snapshots', { keyPath: 'key' })
      }
      if (!db.objectStoreNames.contains('outbox')) {
        db.createObjectStore('outbox', { keyPath: 'operationId' })
      }
      if (!db.objectStoreNames.contains('conflicts')) {
        db.createObjectStore('conflicts', { keyPath: 'operationId' })
      }
    }
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error ?? new Error('Gagal membuka penyimpanan lokal'))
  })
}

async function withStore<T>(
  userId: string,
  householdId: string,
  storeName: 'meta' | 'snapshots' | 'outbox' | 'conflicts',
  mode: IDBTransactionMode,
  fn: (store: IDBObjectStore) => IDBRequest<T> | void,
): Promise<T | undefined> {
  const db = await openPartitionDb(userId, householdId)
  if (!db) return undefined
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, mode)
    const store = tx.objectStore(storeName)
    let result: T | undefined
    const req = fn(store)
    if (req) {
      req.onsuccess = () => {
        result = req.result
      }
    }
    tx.oncomplete = () => {
      db.close()
      resolve(result)
    }
    tx.onerror = () => {
      db.close()
      reject(tx.error ?? new Error('Transaksi IndexedDB gagal'))
    }
    tx.onabort = () => {
      db.close()
      reject(tx.error ?? new Error('Transaksi IndexedDB dibatalkan'))
    }
  })
}

export async function readSyncMeta(
  userId: string,
  householdId: string,
): Promise<SyncMetaRecord> {
  const row = await withStore<SyncMetaRecord>(userId, householdId, 'meta', 'readonly', (store) =>
    store.get('sync'),
  )
  return (
    row ?? {
      key: 'sync',
      cursorSeq: 0,
      lastSyncedAt: null,
      householdTimezone: 'Asia/Jakarta',
      schemaVersion: IDB_VERSION,
    }
  )
}

export async function writeSyncMeta(
  userId: string,
  householdId: string,
  meta: SyncMetaRecord,
): Promise<void> {
  await withStore(userId, householdId, 'meta', 'readwrite', (store) => store.put(meta))
}

export async function readSnapshot<K extends SnapshotKey>(
  userId: string,
  householdId: string,
  key: K,
): Promise<SnapshotRecord<K> | null> {
  const row = await withStore<SnapshotRecord<K>>(userId, householdId, 'snapshots', 'readonly', (store) =>
    store.get(key),
  )
  return row ?? null
}

export async function writeSnapshot<K extends SnapshotKey>(
  userId: string,
  householdId: string,
  key: K,
  data: SnapshotMap[K],
  updatedAt = new Date().toISOString(),
): Promise<void> {
  const record: SnapshotRecord<K> = { key, data, updatedAt }
  await withStore(userId, householdId, 'snapshots', 'readwrite', (store) => store.put(record))
}

export async function listOutbox(userId: string, householdId: string): Promise<OutboxRecord[]> {
  const rows = await withStore<OutboxRecord[]>(userId, householdId, 'outbox', 'readonly', (store) =>
    store.getAll(),
  )
  return (rows ?? []).sort((a, b) => a.queuedAt.localeCompare(b.queuedAt))
}

export async function putOutboxItem(
  userId: string,
  householdId: string,
  item: OutboxRecord,
): Promise<void> {
  await withStore(userId, householdId, 'outbox', 'readwrite', (store) => store.put(item))
}

export async function deleteOutboxItem(
  userId: string,
  householdId: string,
  operationId: string,
): Promise<void> {
  await withStore(userId, householdId, 'outbox', 'readwrite', (store) => store.delete(operationId))
}

export async function listConflicts(userId: string, householdId: string): Promise<ConflictRecord[]> {
  const rows = await withStore<ConflictRecord[]>(
    userId,
    householdId,
    'conflicts',
    'readonly',
    (store) => store.getAll(),
  )
  return (rows ?? []).sort((a, b) => a.detectedAt.localeCompare(b.detectedAt))
}

export async function putConflictItem(
  userId: string,
  householdId: string,
  item: ConflictRecord,
): Promise<void> {
  await withStore(userId, householdId, 'conflicts', 'readwrite', (store) => store.put(item))
}

export async function deleteConflictItem(
  userId: string,
  householdId: string,
  operationId: string,
): Promise<void> {
  await withStore(userId, householdId, 'conflicts', 'readwrite', (store) => store.delete(operationId))
}
