import { isDevPreview } from './runtime'

export const STORAGE_PREFIX = 'azbudget'
export const THEME_STORAGE_KEY = `${STORAGE_PREFIX}:theme`
export const LANG_STORAGE_KEY = `${STORAGE_PREFIX}:lang`

export const THEMES = ['light', 'dark', 'system'] as const
export type ThemePreference = (typeof THEMES)[number]
export type ResolvedTheme = 'light' | 'dark'

export function isThemePreference(value: unknown): value is ThemePreference {
  return typeof value === 'string' && (THEMES as readonly string[]).includes(value)
}

export function resolveTheme(preference: ThemePreference, prefersDark: boolean): ResolvedTheme {
  if (preference === 'system') return prefersDark ? 'dark' : 'light'
  return preference
}

/** Same cycle as Leon's mockup: light -> dark -> system -> light. */
export function nextThemePreference(current: ThemePreference): ThemePreference {
  const index = THEMES.indexOf(current)
  return THEMES[(index + 1) % THEMES.length] ?? 'system'
}

export function readStoredTheme(): ThemePreference | null {
  try {
    const value = window.localStorage.getItem(THEME_STORAGE_KEY)
    return isThemePreference(value) ? value : null
  } catch {
    return null
  }
}

export function writeStoredTheme(value: ThemePreference): void {
  try {
    window.localStorage.setItem(THEME_STORAGE_KEY, value)
  } catch {
    // Storage can be blocked (private mode / embedded webview); in-memory state still works.
  }
}

export function readThemeFromSearch(search: string): ThemePreference | null {
  const value = new URLSearchParams(search).get('theme')
  return isThemePreference(value) ? value : null
}

/** `?theme=` wins for one load so QA and screenshots can force a theme. */
export function readInitialThemePreference(): ThemePreference {
  if (typeof window === 'undefined') return 'system'
  return readThemeFromSearch(window.location.search) ?? readStoredTheme() ?? 'system'
}

export function applyThemeToDocument(resolved: ResolvedTheme): void {
  const root = document.documentElement
  root.classList.toggle('dark', resolved === 'dark')
  root.style.colorScheme = resolved
  root.dataset.theme = resolved
}

/**
 * Pre-paint script inlined in <head> so the correct theme (and, in dev, the
 * EN preview flag) is applied before first paint. Mirrors the helpers above.
 */
export function createThemeInitScript(): string {
  const enPreview = isDevPreview()
  const langInit = enPreview
    ? "l=q.get('lang');if(l!=='id'&&l!=='en'){l=localStorage.getItem('azbudget:lang');}"
    : 'l=null;'
  return (
    "(function(){try{var q=new URLSearchParams(location.search),r=document.documentElement;" +
    "var t=q.get('theme');if(t!=='light'&&t!=='dark'&&t!=='system'){t=localStorage.getItem('azbudget:theme');}" +
    "if(t!=='light'&&t!=='dark'&&t!=='system'){t='system';}" +
    "var d=t==='dark'||(t==='system'&&window.matchMedia('(prefers-color-scheme: dark)').matches);" +
    "r.classList.toggle('dark',d);r.style.colorScheme=d?'dark':'light';r.dataset.theme=d?'dark':'light';" +
    'var l;' +
    langInit +
    "if(l!=='id'&&l!=='en'){l='id';}r.lang=l;r.dataset.lang=l;" +
    "if(localStorage.getItem('azbudget:last-session')){r.dataset.hasSession='1';}" +
    "if(q.get('rm')==='1'){r.classList.add('rm');}" +
    '}catch(e){}})();'
  )
}
