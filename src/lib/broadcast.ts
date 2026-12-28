/**
 * Cross-tab synchronization signal using BroadcastChannel (DEV_PLAN §4.3, AC-25).
 * Ensures logout, cache wipe, outbox additions, and sync completions propagate
 * immediately across every open tab of the same browser profile.
 */
const CHANNEL_NAME = 'azbudget:sync'
const STORAGE_FALLBACK_KEY = 'azbudget:sync-signal'

export type SyncBroadcastType =
  | 'logout'
  | 'outbox_changed'
  | 'sync_completed'
  | 'conflicts_changed'

export interface SyncBroadcastMessage {
  type: SyncBroadcastType
  userId: string | null
  householdId: string | null
  timestamp: number
}

export function postSyncBroadcast(
  type: SyncBroadcastType,
  userId: string | null,
  householdId: string | null,
): void {
  if (typeof window === 'undefined') return
  const payload: SyncBroadcastMessage = {
    type,
    userId,
    householdId,
    timestamp: Date.now(),
  }
  try {
    if (typeof BroadcastChannel !== 'undefined') {
      const channel = new BroadcastChannel(CHANNEL_NAME)
      channel.postMessage(payload)
      channel.close()
    }
  } catch {
    // Ignore channel errors.
  }
  try {
    window.localStorage.setItem(STORAGE_FALLBACK_KEY, JSON.stringify(payload))
  } catch {
    // Ignore storage errors.
  }
}

export function subscribeSyncBroadcast(
  listener: (message: SyncBroadcastMessage) => void,
): () => void {
  if (typeof window === 'undefined') return () => {}

  let channel: BroadcastChannel | null = null
  if (typeof BroadcastChannel !== 'undefined') {
    try {
      channel = new BroadcastChannel(CHANNEL_NAME)
      channel.onmessage = (event: MessageEvent<SyncBroadcastMessage>) => {
        if (event.data && typeof event.data.type === 'string') {
          listener(event.data)
        }
      }
    } catch {
      channel = null
    }
  }

  const onStorage = (event: StorageEvent) => {
    if (event.key !== STORAGE_FALLBACK_KEY || !event.newValue) return
    try {
      const parsed = JSON.parse(event.newValue) as SyncBroadcastMessage
      if (parsed && typeof parsed.type === 'string') listener(parsed)
    } catch {
      // Ignore malformed payloads.
    }
  }
  window.addEventListener('storage', onStorage)

  return () => {
    channel?.close()
    window.removeEventListener('storage', onStorage)
  }
}
