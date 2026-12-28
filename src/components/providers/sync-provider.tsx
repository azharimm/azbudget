import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react'
import { ApiClientError, apiFetch } from '@/lib/api'
import { postSyncBroadcast, subscribeSyncBroadcast } from '@/lib/broadcast'
import {
  deleteConflictItem,
  deleteOutboxItem,
  listConflicts,
  listOutbox,
  putConflictItem,
  putOutboxItem,
  readSnapshot,
  readSyncMeta,
  wipePartition,
  writeSnapshot,
  writeSyncMeta,
  type ConflictRecord,
  type ConflictServerReport,
  type OutboxRecord,
  type SnapshotKey,
  type SnapshotMap,
  type SnapshotRecord,
} from '@/lib/idb'
import { registerServiceWorker } from '@/lib/sw-register'
import { useSession } from '@/components/providers/session-provider'
import { LIMITS } from '@/shared/constants'
import type { SummaryReportResult } from '@/shared/phase3'
import {
  freshPhase6OperationId,
  type SyncPullResponse,
  type SyncPushResponse,
} from '@/shared/phase6'

export type SyncStatusKind =
  | 'synced'
  | 'offline'
  | 'pending'
  | 'syncing'
  | 'error'
  | 'conflict'

export interface SyncRunSummary {
  ok: boolean
  syncedCount: number
  conflictCount: number
  rejectedCount: number
}

interface SyncContextValue {
  isOnline: boolean
  syncStatus: SyncStatusKind
  outbox: OutboxRecord[]
  conflicts: ConflictRecord[]
  lastSyncedAt: string | null
  cursorSeq: number
  lastError: string | null
  swUpdateAvailable: boolean
  snapshotsTick: number
  applySwUpdate: () => void
  syncNow: () => Promise<SyncRunSummary>
  queueOperation: (record: OutboxRecord) => Promise<void>
  discardOutboxItem: (operationId: string) => Promise<void>
  addConflictFromOnlineError: (record: ConflictRecord) => Promise<void>
  resolveConflictKeepServer: (operationId: string) => Promise<void>
  resolveConflictApplyMine: (
    operationId: string,
    override?: { amount?: number; conditionDate?: string },
  ) => Promise<{ ok: boolean; error?: string }>
  saveSnapshot: <K extends SnapshotKey>(key: K, data: SnapshotMap[K]) => Promise<void>
  loadSnapshot: <K extends SnapshotKey>(key: K) => Promise<SnapshotRecord<K> | null>
  exportPendingJson: () => string
  clearPartitionForLogout: () => Promise<void>
  markOfflineFromNetworkError: () => void
}

const SyncContext = createContext<SyncContextValue | null>(null)

function extractServerConflict(details: Record<string, unknown> | undefined): {
  serverRevision: number
  serverReport: ConflictServerReport | null
} | null {
  const server = details?.server
  if (!server || typeof server !== 'object') return null
  const record = server as Record<string, unknown>
  if (typeof record.reportRevision !== 'number') return null
  const rawReport = record.currentReport
  let serverReport: ConflictServerReport | null = null
  if (rawReport && typeof rawReport === 'object') {
    const r = rawReport as Record<string, unknown>
    serverReport = {
      id: typeof r.id === 'string' ? r.id : '',
      revision: typeof r.revision === 'number' ? r.revision : 0,
      method: r.method === 'pocket' ? 'pocket' : 'total',
      status: typeof r.status === 'string' ? r.status : 'active',
      reportedTotal: typeof r.reportedTotal === 'number' ? r.reportedTotal : null,
      reportedRemaining: typeof r.reportedRemaining === 'number' ? r.reportedRemaining : null,
      computedRealization: typeof r.computedRealization === 'number' ? r.computedRealization : 0,
      appliedAccountDelta: typeof r.appliedAccountDelta === 'number' ? r.appliedAccountDelta : 0,
      conditionDate: typeof r.conditionDate === 'string' ? r.conditionDate : '',
      createdAt: typeof r.createdAt === 'string' ? r.createdAt : '',
      createdBy: typeof r.createdBy === 'string' ? r.createdBy : '',
      baseReportId: typeof r.baseReportId === 'string' ? r.baseReportId : null,
    }
  }
  return { serverRevision: record.reportRevision, serverReport }
}

export function SyncProvider({ children }: { children: ReactNode }) {
  const { status, me } = useSession()
  const userId = status === 'authenticated' ? (me?.user.id ?? null) : null
  const householdId = status === 'authenticated' ? (me?.membership?.householdId ?? null) : null
  const timezone = me?.membership?.household.timezone ?? 'Asia/Jakarta'

  const [isOnline, setIsOnline] = useState<boolean>(true)
  const [syncing, setSyncing] = useState(false)
  const [outbox, setOutbox] = useState<OutboxRecord[]>([])
  const [conflicts, setConflicts] = useState<ConflictRecord[]>([])
  const [lastSyncedAt, setLastSyncedAt] = useState<string | null>(null)
  const [cursorSeq, setCursorSeq] = useState(0)
  const [lastError, setLastError] = useState<string | null>(null)
  const [snapshotsTick, setSnapshotsTick] = useState(0)
  const [waitingWorker, setWaitingWorker] = useState<ServiceWorker | null>(null)

  const inFlightSync = useRef<Promise<SyncRunSummary> | null>(null)
  const activeIdentityRef = useRef<{ userId: string | null; householdId: string | null }>({
    userId,
    householdId,
  })
  useEffect(() => {
    activeIdentityRef.current = { userId, householdId }
  }, [householdId, userId])

  const isStillActiveSession = useCallback((uid: string, hid: string) => {
    const current = activeIdentityRef.current
    if (current.userId !== uid || current.householdId !== hid) return false
    if (typeof window !== 'undefined' && !window.localStorage.getItem('azbudget:last-session')) {
      return false
    }
    return true
  }, [])

  const reloadLocalState = useCallback(async (uid: string, hid: string) => {
    if (!isStillActiveSession(uid, hid)) return
    try {
      const [meta, queued, unresolved] = await Promise.all([
        readSyncMeta(uid, hid),
        listOutbox(uid, hid),
        listConflicts(uid, hid),
      ])
      if (!isStillActiveSession(uid, hid)) return
      setCursorSeq(meta.cursorSeq)
      setLastSyncedAt(meta.lastSyncedAt)
      setOutbox(queued)
      setConflicts(unresolved)
    } catch {
      // Ignore IDB errors if cleared concurrently.
    }
  }, [isStillActiveSession])

  const applyPulledSnapshots = useCallback(
    async (uid: string, hid: string, pull: SyncPullResponse) => {
      if (!isStillActiveSession(uid, hid)) return
      if (pull.snapshots) {
        await Promise.all([
          writeSnapshot(uid, hid, 'summary', pull.snapshots.summary, pull.serverTime),
          writeSnapshot(uid, hid, 'budget', pull.snapshots.budget, pull.serverTime),
          writeSnapshot(uid, hid, 'accounts', pull.snapshots.accounts, pull.serverTime),
          writeSnapshot(uid, hid, 'goals', pull.snapshots.goals, pull.serverTime),
          writeSnapshot(uid, hid, 'history', pull.snapshots.history, pull.serverTime),
        ])
      }
      if (!isStillActiveSession(uid, hid)) return
      await writeSyncMeta(uid, hid, {
        key: 'sync',
        cursorSeq: pull.cursor,
        lastSyncedAt: pull.serverTime,
        householdTimezone: timezone,
        schemaVersion: 1,
      })
      if (!isStillActiveSession(uid, hid)) return
      setCursorSeq(pull.cursor)
      setLastSyncedAt(pull.serverTime)
    },
    [isStillActiveSession, timezone],
  )

  const syncNow = useCallback(async (): Promise<SyncRunSummary> => {
    if (!userId || !householdId) {
      return { ok: false, syncedCount: 0, conflictCount: 0, rejectedCount: 0 }
    }
    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      setIsOnline(false)
      return { ok: false, syncedCount: 0, conflictCount: 0, rejectedCount: 0 }
    }
    if (inFlightSync.current) return inFlightSync.current

    const run = (async (): Promise<SyncRunSummary> => {
      setSyncing(true)
      setLastError(null)
      let syncedCount = 0
      let conflictCount = 0
      let rejectedCount = 0

      try {
        const currentMeta = await readSyncMeta(userId, householdId)
        const pull = await apiFetch<SyncPullResponse>(
          `/api/sync/pull?since=${encodeURIComponent(String(currentMeta.cursorSeq))}`,
        )
        if (!isStillActiveSession(userId, householdId)) {
          return { ok: false, syncedCount: 0, conflictCount: 0, rejectedCount: 0 }
        }
        setIsOnline(true)
        await applyPulledSnapshots(userId, householdId, pull)

        const pending = isStillActiveSession(userId, householdId)
          ? await listOutbox(userId, householdId)
          : []
        if (pending.length > 0) {
          for (let i = 0; i < pending.length; i += LIMITS.syncPushMaxOperations) {
            const batch = pending.slice(i, i + LIMITS.syncPushMaxOperations)
            const pushRes = await apiFetch<SyncPushResponse>('/api/sync/push', {
              method: 'POST',
              body: {
                operations: batch.map((item) => ({
                  type: item.type,
                  operationId: item.operationId,
                  payload: item.payload,
                })),
              },
            })

            for (const res of pushRes.results) {
              const original = batch.find((item) => item.operationId === res.operationId)
              if (!original) continue

              if (res.status === 'applied') {
                await deleteOutboxItem(userId, householdId, res.operationId)
                syncedCount += 1
              } else if (res.status === 'conflict' && original.type === 'summary_report_create') {
                await deleteOutboxItem(userId, householdId, res.operationId)
                const server = extractServerConflict(res.details)
                const conflictRecord: ConflictRecord = {
                  operationId: original.operationId,
                  itemId: original.payload.itemId,
                  itemName: original.display.budgetItemName ?? 'Pos ringkas',
                  method: original.payload.method,
                  baseRevision: original.payload.baseRevision,
                  serverRevision: server?.serverRevision ?? original.payload.baseRevision + 1,
                  serverReport: server?.serverReport ?? null,
                  minePayload: original.payload,
                  mineDisplay: original.display,
                  detectedAt: new Date().toISOString(),
                }
                await putConflictItem(userId, householdId, conflictRecord)
                conflictCount += 1
              } else {
                await putOutboxItem(userId, householdId, {
                  ...original,
                  status: 'failed',
                  lastErrorCode: res.code ?? 'REJECTED',
                  lastErrorMessage: res.message ?? 'Operasi ditolak server.',
                })
                rejectedCount += 1
              }
            }
          }

          if (syncedCount > 0 && isStillActiveSession(userId, householdId)) {
            const updatedMeta = await readSyncMeta(userId, householdId)
            const postPull = await apiFetch<SyncPullResponse>(
              `/api/sync/pull?since=${encodeURIComponent(String(updatedMeta.cursorSeq))}`,
            )
            await applyPulledSnapshots(userId, householdId, postPull)
          }
        }

        if (!isStillActiveSession(userId, householdId)) {
          return { ok: false, syncedCount, conflictCount, rejectedCount }
        }
        await reloadLocalState(userId, householdId)
        setSnapshotsTick((v) => v + 1)
        postSyncBroadcast('sync_completed', userId, householdId)
        return {
          ok: rejectedCount === 0 && conflictCount === 0,
          syncedCount,
          conflictCount,
          rejectedCount,
        }
      } catch (error) {
        if (error instanceof TypeError || (typeof navigator !== 'undefined' && !navigator.onLine)) {
          setIsOnline(false)
        } else if (error instanceof ApiClientError) {
          setLastError(error.message)
        } else {
          setLastError('Sinkronisasi gagal. Draf di perangkat tetap aman.')
        }
        await reloadLocalState(userId, householdId)
        return { ok: false, syncedCount, conflictCount, rejectedCount }
      } finally {
        setSyncing(false)
        inFlightSync.current = null
      }
    })()

    inFlightSync.current = run
    return run
  }, [applyPulledSnapshots, householdId, isStillActiveSession, reloadLocalState, userId])

  useEffect(() => {
    return registerServiceWorker((worker) => {
      setWaitingWorker(worker)
    })
  }, [])

  useEffect(() => {
    if (typeof window === 'undefined') return
    const handleOnline = () => {
      setIsOnline(true)
      void syncNow()
    }
    const handleOffline = () => {
      setIsOnline(false)
    }
    const handleFocus = () => {
      if (navigator.onLine) {
        setIsOnline(true)
        void syncNow()
      }
    }
    const handleVisibility = () => {
      if (document.visibilityState === 'visible' && navigator.onLine) {
        setIsOnline(true)
        void syncNow()
      }
    }

    window.addEventListener('online', handleOnline)
    window.addEventListener('offline', handleOffline)
    window.addEventListener('focus', handleFocus)
    document.addEventListener('visibilitychange', handleVisibility)

    if (!navigator.onLine) {
      queueMicrotask(() => setIsOnline(false))
    }

    return () => {
      window.removeEventListener('online', handleOnline)
      window.removeEventListener('offline', handleOffline)
      window.removeEventListener('focus', handleFocus)
      document.removeEventListener('visibilitychange', handleVisibility)
    }
  }, [syncNow])

  useEffect(() => {
    if (!userId || !householdId) return
    let active = true
    Promise.all([
      readSyncMeta(userId, householdId),
      listOutbox(userId, householdId),
      listConflicts(userId, householdId),
    ])
      .then(([meta, queued, unresolved]) => {
        if (!active) return
        setCursorSeq(meta.cursorSeq)
        setLastSyncedAt(meta.lastSyncedAt)
        setOutbox(queued)
        setConflicts(unresolved)
        if (typeof navigator === 'undefined' || navigator.onLine) {
          void syncNow()
        }
      })
      .catch(() => {
        // Ignore IDB errors if cleared concurrently.
      })
    return () => {
      active = false
    }
  }, [householdId, syncNow, userId])

  const effectiveOutbox = useMemo(
    () => (userId && householdId ? outbox : []),
    [householdId, outbox, userId],
  )
  const effectiveConflicts = useMemo(
    () => (userId && householdId ? conflicts : []),
    [conflicts, householdId, userId],
  )
  const effectiveLastSyncedAt = userId && householdId ? lastSyncedAt : null
  const effectiveCursorSeq = userId && householdId ? cursorSeq : 0

  useEffect(() => {
    if (!userId || !householdId) return
    return subscribeSyncBroadcast((msg) => {
      if (msg.type === 'logout') {
        setOutbox([])
        setConflicts([])
        setLastSyncedAt(null)
        setCursorSeq(0)
        return
      }
      if (msg.userId === userId && msg.householdId === householdId) {
        void reloadLocalState(userId, householdId)
        if (msg.type === 'sync_completed') {
          setSnapshotsTick((v) => v + 1)
        }
      }
    })
  }, [householdId, reloadLocalState, userId])

  const queueOperation = useCallback(
    async (record: OutboxRecord) => {
      if (!userId || !householdId) return
      await putOutboxItem(userId, householdId, record)
      await reloadLocalState(userId, householdId)
      postSyncBroadcast('outbox_changed', userId, householdId)
    },
    [householdId, reloadLocalState, userId],
  )

  const discardOutboxItem = useCallback(
    async (operationId: string) => {
      if (!userId || !householdId) return
      await deleteOutboxItem(userId, householdId, operationId)
      await reloadLocalState(userId, householdId)
      postSyncBroadcast('outbox_changed', userId, householdId)
    },
    [householdId, reloadLocalState, userId],
  )

  const addConflictFromOnlineError = useCallback(
    async (record: ConflictRecord) => {
      if (!userId || !householdId) return
      await putConflictItem(userId, householdId, record)
      await reloadLocalState(userId, householdId)
      postSyncBroadcast('conflicts_changed', userId, householdId)
    },
    [householdId, reloadLocalState, userId],
  )

  const resolveConflictKeepServer = useCallback(
    async (operationId: string) => {
      if (!userId || !householdId) return
      await deleteConflictItem(userId, householdId, operationId)
      await reloadLocalState(userId, householdId)
      postSyncBroadcast('conflicts_changed', userId, householdId)
      if (typeof navigator === 'undefined' || navigator.onLine) {
        await syncNow()
      }
    },
    [householdId, reloadLocalState, syncNow, userId],
  )

  const resolveConflictApplyMine = useCallback(
    async (
      operationId: string,
      override?: { amount?: number; conditionDate?: string },
    ): Promise<{ ok: boolean; error?: string }> => {
      if (!userId || !householdId) return { ok: false, error: 'Sesi tidak aktif.' }
      const target = conflicts.find((c) => c.operationId === operationId)
      if (!target) return { ok: false, error: 'Konflik tidak ditemukan.' }

      const nextPayload =
        target.minePayload.method === 'total'
          ? {
              itemId: target.minePayload.itemId,
              method: 'total' as const,
              reportedTotal: override?.amount ?? target.minePayload.reportedTotal,
              conditionDate: override?.conditionDate ?? target.minePayload.conditionDate,
              note: target.minePayload.note ?? null,
              baseRevision: target.serverRevision,
              operationId: freshPhase6OperationId('resolve'),
            }
          : {
              itemId: target.minePayload.itemId,
              method: 'pocket' as const,
              reportedRemaining: override?.amount ?? target.minePayload.reportedRemaining,
              conditionDate: override?.conditionDate ?? target.minePayload.conditionDate,
              note: target.minePayload.note ?? null,
              baseRevision: target.serverRevision,
              operationId: freshPhase6OperationId('resolve'),
            }

      try {
        await apiFetch<SummaryReportResult>('/api/summary-reports', {
          method: 'POST',
          body: nextPayload,
        })
        await deleteConflictItem(userId, householdId, operationId)
        await reloadLocalState(userId, householdId)
        postSyncBroadcast('conflicts_changed', userId, householdId)
        await syncNow()
        return { ok: true }
      } catch (error) {
        if (error instanceof ApiClientError && error.code === 'CONFLICT') {
          const server = extractServerConflict(error.details)
          await putConflictItem(userId, householdId, {
            ...target,
            serverRevision: server?.serverRevision ?? target.serverRevision + 1,
            serverReport: server?.serverReport ?? target.serverReport,
            minePayload: nextPayload,
          })
          await reloadLocalState(userId, householdId)
          return {
            ok: false,
            error: 'Server kembali berubah sebelum disimpan. Periksa angka terbaru lalu coba lagi.',
          }
        }
        if (error instanceof ApiClientError) {
          return { ok: false, error: error.message }
        }
        setIsOnline(false)
        return { ok: false, error: 'Koneksi terputus. Coba lagi saat online.' }
      }
    },
    [conflicts, householdId, reloadLocalState, syncNow, userId],
  )

  const saveSnapshot = useCallback(
    async <K extends SnapshotKey>(key: K, data: SnapshotMap[K]) => {
      if (!userId || !householdId || !isStillActiveSession(userId, householdId)) return
      await writeSnapshot(userId, householdId, key, data)
    },
    [householdId, isStillActiveSession, userId],
  )

  const loadSnapshot = useCallback(
    async <K extends SnapshotKey>(key: K): Promise<SnapshotRecord<K> | null> => {
      if (!userId || !householdId) return null
      return readSnapshot(userId, householdId, key)
    },
    [householdId, userId],
  )

  const exportPendingJson = useCallback(() => {
    return JSON.stringify(
      {
        schemaVersion: 1,
        exportedAt: new Date().toISOString(),
        accountEmail: me?.user.email ?? null,
        householdId,
        note: 'Ekspor perubahan lokal tertunda sebelum keluar perangkat.',
        outbox,
        conflicts,
      },
      null,
      2,
    )
  }, [conflicts, householdId, me?.user.email, outbox])

  const clearPartitionForLogout = useCallback(async () => {
    if (!userId || !householdId) return
    await wipePartition(userId, householdId)
    setOutbox([])
    setConflicts([])
    setLastSyncedAt(null)
    setCursorSeq(0)
  }, [householdId, userId])

  const markOfflineFromNetworkError = useCallback(() => {
    setIsOnline(false)
  }, [])

  const applySwUpdate = useCallback(() => {
    if (!waitingWorker) return
    waitingWorker.postMessage({ type: 'SKIP_WAITING' })
    setWaitingWorker(null)
  }, [waitingWorker])

  const syncStatus: SyncStatusKind = useMemo(() => {
    if (syncing) return 'syncing'
    if (effectiveConflicts.length > 0) return 'conflict'
    if (!isOnline) return 'offline'
    if (effectiveOutbox.some((item) => item.status === 'failed') || lastError) return 'error'
    if (effectiveOutbox.length > 0) return 'pending'
    return 'synced'
  }, [effectiveConflicts.length, effectiveOutbox, isOnline, lastError, syncing])

  const value = useMemo<SyncContextValue>(
    () => ({
      isOnline,
      syncStatus,
      outbox: effectiveOutbox,
      conflicts: effectiveConflicts,
      lastSyncedAt: effectiveLastSyncedAt,
      cursorSeq: effectiveCursorSeq,
      lastError,
      swUpdateAvailable: waitingWorker !== null,
      snapshotsTick,
      applySwUpdate,
      syncNow,
      queueOperation,
      discardOutboxItem,
      addConflictFromOnlineError,
      resolveConflictKeepServer,
      resolveConflictApplyMine,
      saveSnapshot,
      loadSnapshot,
      exportPendingJson,
      clearPartitionForLogout,
      markOfflineFromNetworkError,
    }),
    [
      addConflictFromOnlineError,
      applySwUpdate,
      clearPartitionForLogout,
      discardOutboxItem,
      effectiveConflicts,
      effectiveCursorSeq,
      effectiveLastSyncedAt,
      effectiveOutbox,
      exportPendingJson,
      isOnline,
      lastError,
      loadSnapshot,
      markOfflineFromNetworkError,
      queueOperation,
      resolveConflictApplyMine,
      resolveConflictKeepServer,
      saveSnapshot,
      snapshotsTick,
      syncNow,
      syncStatus,
      waitingWorker,
    ],
  )

  return <SyncContext.Provider value={value}>{children}</SyncContext.Provider>
}

export function useSync(): SyncContextValue {
  const ctx = useContext(SyncContext)
  if (!ctx) throw new Error('useSync must be used inside <SyncProvider>.')
  return ctx
}
