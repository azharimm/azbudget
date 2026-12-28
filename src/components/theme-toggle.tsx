import { Icon } from '@/components/icon'
import { useLocale } from '@/components/providers/locale-provider'
import { useTheme } from '@/components/providers/theme-provider'
import type { ThemePreference } from '@/lib/theme'

const THEME_LABELS: Record<ThemePreference, { en: string; id: string }> = {
  light: { en: 'Light', id: 'Terang' },
  dark: { en: 'Dark', id: 'Gelap' },
  system: { en: 'System', id: 'Sistem' },
}

/** Cycles light -> dark -> system, exactly like the mockup's `[data-theme-btn]`. */
export function ThemeToggle() {
  const { preference, cycleTheme } = useTheme()
  const { t } = useLocale()
  const modeLabel = t(THEME_LABELS[preference].en, THEME_LABELS[preference].id)

  return (
    <button
      type="button"
      className="tgl"
      data-theme-btn=""
      data-mode={preference}
      aria-label={`${t('Theme: ', 'Tema: ')}${modeLabel}`}
      onClick={cycleTheme}
    >
      <span className="tico">
        <Icon name="sun" size="sm" />
        <Icon name="moon" className="m" />
        <Icon name="sun-moon" className="s2" />
      </span>
      <span className="tl hide-sm">{modeLabel}</span>
    </button>
  )
}
