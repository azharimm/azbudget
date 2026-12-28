import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useSyncExternalStore,
  type ReactNode,
} from 'react'
import {
  applyThemeToDocument,
  nextThemePreference,
  readStoredTheme,
  readThemeFromSearch,
  resolveTheme,
  writeStoredTheme,
  type ResolvedTheme,
  type ThemePreference,
} from '@/lib/theme'

interface ThemeContextValue {
  /** User preference: light, dark, or follow the OS. */
  preference: ThemePreference
  /** What is actually painted right now. */
  resolvedTheme: ResolvedTheme
  setPreference: (next: ThemePreference) => void
  cycleTheme: () => void
}

const THEME_EVENT = 'azbudget:theme-change'
const ThemeContext = createContext<ThemeContextValue | null>(null)

/** External store: URL `?theme=` -> localStorage -> system. */
function subscribeTheme(onChange: () => void): () => void {
  const media = window.matchMedia('(prefers-color-scheme: dark)')
  media.addEventListener('change', onChange)
  window.addEventListener('storage', onChange)
  window.addEventListener(THEME_EVENT, onChange)
  return () => {
    media.removeEventListener('change', onChange)
    window.removeEventListener('storage', onChange)
    window.removeEventListener(THEME_EVENT, onChange)
  }
}

function getPreferenceSnapshot(): ThemePreference {
  return readThemeFromSearch(window.location.search) ?? readStoredTheme() ?? 'system'
}

function getPrefersDarkSnapshot(): boolean {
  return window.matchMedia('(prefers-color-scheme: dark)').matches
}

function getHydratedSnapshot(): boolean {
  return true
}

function subscribeNoop(): () => void {
  return () => {}
}

export function ThemeProvider({ children }: { children: ReactNode }) {
  // Server snapshots keep hydration deterministic; React then re-renders with
  // the real client preference. The pre-paint script already set `.dark`.
  const preference = useSyncExternalStore<ThemePreference>(
    subscribeTheme,
    getPreferenceSnapshot,
    (): ThemePreference => 'system',
  )
  const prefersDark = useSyncExternalStore<boolean>(subscribeTheme, getPrefersDarkSnapshot, () => false)
  const hydrated = useSyncExternalStore<boolean>(subscribeNoop, getHydratedSnapshot, () => false)
  const resolvedTheme = resolveTheme(preference, prefersDark)

  useEffect(() => {
    if (!hydrated) return
    applyThemeToDocument(resolvedTheme)
  }, [hydrated, resolvedTheme])

  const setPreference = useCallback((next: ThemePreference) => {
    writeStoredTheme(next)
    // Drop a one-off ?theme= override so the chosen preference wins on reload.
    try {
      const url = new URL(window.location.href)
      if (url.searchParams.has('theme')) {
        url.searchParams.delete('theme')
        window.history.replaceState(window.history.state, '', `${url.pathname}${url.search}${url.hash}`)
      }
    } catch {
      // history can be unavailable in embedded views; storage still persists.
    }
    window.dispatchEvent(new Event(THEME_EVENT))
  }, [])

  const cycleTheme = useCallback(() => {
    setPreference(nextThemePreference(preference))
  }, [preference, setPreference])

  const value = useMemo<ThemeContextValue>(
    () => ({ preference, resolvedTheme, setPreference, cycleTheme }),
    [preference, resolvedTheme, setPreference, cycleTheme],
  )

  return <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>
}

export function useTheme(): ThemeContextValue {
  const context = useContext(ThemeContext)
  if (!context) throw new Error('useTheme must be used inside <ThemeProvider>.')
  return context
}
