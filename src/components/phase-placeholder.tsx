import { Link } from '@tanstack/react-router'
import { Icon } from '@/components/icon'
import { useLocale } from '@/components/providers/locale-provider'

interface PhasePlaceholderProps {
  icon: string
  titleEn: string
  titleId: string
}

/**
 * Honest stand-in for screens that arrive in later phases. It exists so the
 * Phase 0 shell navigation has somewhere to go and never pretends to hold data.
 */
export function PhasePlaceholder({ icon, titleEn, titleId }: PhasePlaceholderProps) {
  const { t } = useLocale()

  return (
    <>
      <div className="topbar">
        <div>
          <h1>{t(titleEn, titleId)}</h1>
          <p className="topbar-sub">
            {t('AzBudget Phase 0 placeholder · Illustrative sample', 'Placeholder Phase 0 AzBudget · Halaman contoh')}
          </p>
        </div>
        <div className="topbar-acts">
          <Link className="btn primary" to="/">
            <Icon name="layout-dashboard" />
            <span>{t('Back to Summary', 'Kembali ke Ringkasan')}</span>
          </Link>
        </div>
      </div>

      <div className="card pad stack">
        <div className="sec-head" style={{ marginBottom: 0 }}>
          <h2>{t('This screen arrives in a later phase', 'Layar ini hadir di phase berikutnya')}</h2>
          <span className="eyebrow">
            <Icon name={icon} size="sm" />
            Phase 0
          </span>
        </div>
        <p className="muted" style={{ fontSize: 'var(--fs-sm)' }}>
          {t(
            'The workspace shell, theme and navigation are ready. Screens for recording, budgeting, goals, accounts and settings will be built against the PRD after Phase 0 is approved.',
            'Shell aplikasi, tema, dan navigasi sudah siap. Layar catat, budget, tujuan, rekening, dan pengaturan akan dibangun sesuai PRD setelah Phase 0 disetujui.',
          )}
        </p>
        <div style={{ display: 'flex', gap: 'var(--s2)', flexWrap: 'wrap' }}>
          <Link className="btn" to="/">
            <Icon name="layout-dashboard" />
            <span>{t('View illustrative summary', 'Lihat ringkasan contoh')}</span>
          </Link>
        </div>
      </div>
    </>
  )
}
