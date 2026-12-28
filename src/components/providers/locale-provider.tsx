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
  applyLocaleToDocument,
  DEFAULT_LOCALE,
  readLocaleFromSearch,
  readStoredLocale,
  translate,
  writeStoredLocale,
  type Locale,
} from '@/lib/i18n'
import { isDevPreview } from '@/lib/runtime'

interface LocaleContextValue {
  locale: Locale
  /** True while the ID/EN preview toggle should be shown (dev server only). */
  previewEnabled: boolean
  /** t(english, indonesian) — returns Indonesian unless the EN preview is active. */
  t: (en: string, id: string) => string
  setLocale: (next: Locale) => void
}

const LANG_EVENT = 'azbudget:lang-change'
const LocaleContext = createContext<LocaleContextValue | null>(null)

function subscribeLocale(onChange: () => void): () => void {
  window.addEventListener(LANG_EVENT, onChange)
  window.addEventListener('storage', onChange)
  return () => {
    window.removeEventListener(LANG_EVENT, onChange)
    window.removeEventListener('storage', onChange)
  }
}

function getLocaleSnapshot(): Locale {
  if (!isDevPreview()) return DEFAULT_LOCALE
  return readLocaleFromSearch(window.location.search) ?? readStoredLocale() ?? DEFAULT_LOCALE
}

export function LocaleProvider({ children }: { children: ReactNode }) {
  // Server snapshot is Indonesian; on the client the dev preview can switch to
  // English from ?lang= / localStorage after hydration without a mismatch.
  const locale = useSyncExternalStore(subscribeLocale, getLocaleSnapshot, () => DEFAULT_LOCALE)
  const previewEnabled = isDevPreview()

  useEffect(() => {
    applyLocaleToDocument(locale)
  }, [locale])

  const setLocale = useCallback(
    (next: Locale) => {
      if (!isDevPreview()) return
      writeStoredLocale(next)
      try {
        const url = new URL(window.location.href)
        if (url.searchParams.has('lang')) {
          url.searchParams.delete('lang')
          window.history.replaceState(window.history.state, '', `${url.pathname}${url.search}${url.hash}`)
        }
      } catch {
        // See ThemeProvider.setPreference.
      }
      window.dispatchEvent(new Event(LANG_EVENT))
    },
    [],
  )

  const value = useMemo<LocaleContextValue>(
    () => ({
      locale,
      previewEnabled,
      t: (en, id) => translate(locale, en, id),
      setLocale,
    }),
    [locale, previewEnabled, setLocale],
  )

  return <LocaleContext.Provider value={value}>{children}</LocaleContext.Provider>
}

export function useLocale(): LocaleContextValue {
  const context = useContext(LocaleContext)
  if (!context) throw new Error('useLocale must be used inside <LocaleProvider>.')
  return context
}
