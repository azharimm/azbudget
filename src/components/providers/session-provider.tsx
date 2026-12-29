import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react'
import { ApiClientError, apiFetch, SESSION_INVALID_EVENT } from '@/lib/api'
import { postSyncBroadcast, subscribeSyncBroadcast } from '@/lib/broadcast'
import { setLastActivePartition, wipeAllPartitions, wipeOtherPartitions } from '@/lib/idb'
import { clearViewCache } from '@/lib/view-cache'
import type { MeResponse } from '@/shared/auth'

export type SessionStatus = 'loading' | 'authenticated' | 'anonymous'

const LAST_SESSION_KEY = 'azbudget:last-session'

function readCachedSession(): MeResponse | null {
  if (typeof window === 'undefined') return null
  try {
    const raw = window.localStorage.getItem(LAST_SESSION_KEY)
    if (!raw) return null
    return JSON.parse(raw) as MeResponse
  } catch {
    return null
  }
}

const useIsomorphicLayoutEffect = typeof window !== 'undefined' ? useLayoutEffect : useEffect

function writeCachedSession(me: MeResponse | null): void {
  if (typeof window === 'undefined') return
  try {
    if (!me) {
      window.localStorage.removeItem(LAST_SESSION_KEY)
      delete document.documentElement.dataset.hasSession
    } else {
      window.localStorage.setItem(LAST_SESSION_KEY, JSON.stringify(me))
      document.documentElement.dataset.hasSession = '1'
    }
  } catch {
    // Ignore storage quota errors.
  }
}

interface SessionContextValue {
  status: SessionStatus
  me: MeResponse | null
  sessionExpired: boolean
  refresh: () => Promise<MeResponse | null>
  signOut: () => Promise<void>
}

const SessionContext = createContext<SessionContextValue | null>(null)

/**
 * Holds the signed-in user and active membership fetched from `/api/auth/me`.
 * Offline network failures fall back to the last authenticated session snapshot
 * so previously loaded pages remain readable offline; explicit logout or 401
 * clears it immediately, while SESSION_EXPIRED keeps the user's IDB drafts
 * intact until they sign back in (PRD §12, AC-25).
 */
export function SessionProvider({ children }: { children: ReactNode }) {
  const [status, setStatus] = useState<SessionStatus>('loading')
  const [me, setMe] = useState<MeResponse | null>(null)
  const [sessionExpired, setSessionExpired] = useState(false)
  const requestId = useRef(0)

  const applyAuthenticated = useCallback((next: MeResponse) => {
    setMe(next)
    setStatus('authenticated')
    setSessionExpired(false)
    writeCachedSession(next)
    if (next.membership) {
      void wipeOtherPartitions(next.user.id, next.membership.householdId)
    } else {
      setLastActivePartition(null, null)
    }
  }, [])

  const applyAnonymous = useCallback((expired: boolean) => {
    clearViewCache()
    setMe(null)
    setStatus('anonymous')
    setSessionExpired(expired)
    writeCachedSession(null)
  }, [])

  const refresh = useCallback(async (): Promise<MeResponse | null> => {
    const id = requestId.current + 1
    requestId.current = id
    try {
      const next = await apiFetch<MeResponse>('/api/auth/me')
      if (requestId.current === id) {
        applyAuthenticated(next)
      }
      return next
    } catch (error) {
      if (requestId.current === id) {
        if (error instanceof ApiClientError && (error.status === 401 || error.status === 403)) {
          applyAnonymous(error.code === 'SESSION_EXPIRED')
        } else {
          const cached = readCachedSession()
          if (cached) {
            setMe(cached)
            setStatus('authenticated')
            return cached
          }
          applyAnonymous(false)
        }
      }
      return null
    }
  }, [applyAnonymous, applyAuthenticated])

  const signOut = useCallback(async (): Promise<void> => {
    const currentMe = me
    requestId.current += 1
    applyAnonymous(false)
    postSyncBroadcast(
      'logout',
      currentMe?.user.id ?? null,
      currentMe?.membership?.householdId ?? null,
    )
    try {
      await apiFetch<{ ok: true }>('/api/auth/logout', { method: 'POST' })
    } catch (error) {
      if (error instanceof ApiClientError && error.status !== 401) {
        throw error
      }
    }
    await wipeAllPartitions()
  }, [applyAnonymous, me])

  useIsomorphicLayoutEffect(() => {
    const cached = readCachedSession()
    if (cached) {
      setMe(cached)
      setStatus('authenticated')
    }
  }, [])

  useEffect(() => {
    const id = requestId.current + 1
    requestId.current = id
    let active = true
    apiFetch<MeResponse>('/api/auth/me')
      .then((next) => {
        if (!active || requestId.current !== id) return
        applyAuthenticated(next)
      })
      .catch((error: unknown) => {
        if (!active || requestId.current !== id) return
        if (error instanceof ApiClientError && (error.status === 401 || error.status === 403)) {
          applyAnonymous(error.code === 'SESSION_EXPIRED')
          return
        }
        const cached = readCachedSession()
        if (cached) {
          setMe(cached)
          setStatus('authenticated')
          return
        }
        applyAnonymous(false)
      })
    return () => {
      active = false
    }
  }, [applyAnonymous, applyAuthenticated])

  useIsomorphicLayoutEffect(() => {
    const cached = readCachedSession()
    if (cached) {
      setMe(cached)
      setStatus('authenticated')
    }
  }, [])

  useEffect(() => {
    const handleInvalid = (event: Event) => {
      const detail = (event as CustomEvent<{ code?: string }>).detail
      requestId.current += 1
      applyAnonymous(detail?.code === 'SESSION_EXPIRED')
    }
    window.addEventListener(SESSION_INVALID_EVENT, handleInvalid)
    return () => window.removeEventListener(SESSION_INVALID_EVENT, handleInvalid)
  }, [applyAnonymous])

  useIsomorphicLayoutEffect(() => {
    const cached = readCachedSession()
    if (cached) {
      setMe(cached)
      setStatus('authenticated')
    }
  }, [])

  useEffect(() => {
    return subscribeSyncBroadcast((msg) => {
      if (msg.type === 'logout') {
        requestId.current += 1
        void wipeAllPartitions().finally(() => {
          applyAnonymous(false)
        })
      }
    })
  }, [applyAnonymous])

  const value = useMemo<SessionContextValue>(
    () => ({ status, me, sessionExpired, refresh, signOut }),
    [status, me, sessionExpired, refresh, signOut],
  )

  return <SessionContext.Provider value={value}>{children}</SessionContext.Provider>
}

export function useSession(): SessionContextValue {
  const context = useContext(SessionContext)
  if (!context) throw new Error('useSession must be used inside <SessionProvider>.')
  return context
}
