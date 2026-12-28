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
import { apiFetch, SESSION_INVALID_EVENT } from '@/lib/api'
import type { MeResponse } from '@/shared/auth'

export type SessionStatus = 'loading' | 'authenticated' | 'anonymous'

interface SessionContextValue {
  status: SessionStatus
  me: MeResponse | null
  refresh: () => Promise<MeResponse | null>
  signOut: () => Promise<void>
}

const SessionContext = createContext<SessionContextValue | null>(null)

/**
 * Holds the signed-in user and active membership fetched from `/api/auth/me`.
 * The initial snapshot is always `loading` so SSR and the first client render
 * agree; pages treat `loading` as anonymous for public routes.
 */
export function SessionProvider({ children }: { children: ReactNode }) {
  const [status, setStatus] = useState<SessionStatus>('loading')
  const [me, setMe] = useState<MeResponse | null>(null)
  const requestId = useRef(0)

  const refresh = useCallback(async (): Promise<MeResponse | null> => {
    const id = requestId.current + 1
    requestId.current = id
    try {
      const next = await apiFetch<MeResponse>('/api/auth/me')
      if (requestId.current === id) {
        setMe(next)
        setStatus('authenticated')
      }
      return next
    } catch {
      if (requestId.current === id) {
        setMe(null)
        setStatus('anonymous')
      }
      return null
    }
  }, [])

  const signOut = useCallback(async (): Promise<void> => {
    await apiFetch<{ ok: true }>('/api/auth/logout', { method: 'POST' })
    requestId.current += 1
    setMe(null)
    setStatus('anonymous')
  }, [])

  useEffect(() => {
    const id = requestId.current + 1
    requestId.current = id
    let active = true
    apiFetch<MeResponse>('/api/auth/me')
      .then((next) => {
        if (!active || requestId.current !== id) return
        setMe(next)
        setStatus('authenticated')
      })
      .catch(() => {
        if (!active || requestId.current !== id) return
        setMe(null)
        setStatus('anonymous')
      })
    return () => {
      active = false
    }
  }, [])

  useEffect(() => {
    const handleInvalid = () => {
      requestId.current += 1
      setMe(null)
      setStatus('anonymous')
    }
    window.addEventListener(SESSION_INVALID_EVENT, handleInvalid)
    return () => window.removeEventListener(SESSION_INVALID_EVENT, handleInvalid)
  }, [])

  const value = useMemo<SessionContextValue>(
    () => ({ status, me, refresh, signOut }),
    [status, me, refresh, signOut],
  )

  return <SessionContext.Provider value={value}>{children}</SessionContext.Provider>
}

export function useSession(): SessionContextValue {
  const context = useContext(SessionContext)
  if (!context) throw new Error('useSession must be used inside <SessionProvider>.')
  return context
}
