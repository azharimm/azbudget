import { useLocale } from '@/components/providers/locale-provider'
import { ThemeToggle } from '@/components/theme-toggle'

/**
 * ID/EN preview switch from the mockup. Only rendered by the dev server; the
 * production build hides it until the English copy has been reviewed.
 */
export function LanguageToggle() {
  const { locale, previewEnabled, setLocale } = useLocale()
  if (!previewEnabled) return null

  return (
    <span className="langsw" role="group" aria-label="Bahasa antarmuka / Interface language">
      <button
        type="button"
        data-l="id"
        title="Bahasa Indonesia"
        aria-pressed={locale === 'id'}
        onClick={() => setLocale('id')}
      >
        ID
      </button>
      <button
        type="button"
        data-l="en"
        title="English (preview)"
        aria-pressed={locale === 'en'}
        onClick={() => setLocale('en')}
      >
        EN
      </button>
    </span>
  )
}

export function Toggles() {
  return (
    <>
      <LanguageToggle />
      <ThemeToggle />
    </>
  )
}
