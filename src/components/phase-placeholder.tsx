import { Link } from '@tanstack/react-router'
import { Icon } from '@/components/icon'
import { useLocale } from '@/components/providers/locale-provider'

interface PhasePlaceholderProps {
  icon: string
  titleEn: string
  titleId: string
  phase?: string
}

/**
 * Honest stand-in for screens that arrive in later phases. It exists so the
 * workspace navigation has somewhere to go and never pretends to hold data.
 */
export function PhasePlaceholder({ icon, titleEn, titleId, phase = 'Phase 2' }: PhasePlaceholderProps) {
  const { t } = useLocale()

  return (
    <>
      <div className="topbar">
        <div>
          <h1>{t(titleEn, titleId)}</h1>
          <p className="topbar-sub">
            {t(
              'AzBudget workspace · This screen arrives in a later phase',
              'Ruang kerja AzBudget · Layar ini hadir di phase berikutnya',
            )}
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
            {phase}
          </span>
        </div>
        <p className="muted" style={{ fontSize: 'var(--fs-sm)' }}>
          {t(
            'Your account, family space, opening balances, and onboarding data are already real and stored. Recording, budgets, goals, accounts, and monthly review screens will be built against the PRD in the next phases.',
            'Akun, ruang keluarga, saldo awal, dan data onboarding kamu sudah nyata dan tersimpan. Layar pencatatan, budget, tujuan, rekening, dan review bulanan akan dibangun sesuai PRD pada phase berikutnya.',
          )}
        </p>
        <div style={{ display: 'flex', gap: 'var(--s2)', flexWrap: 'wrap' }}>
          <Link className="btn" to="/">
            <Icon name="layout-dashboard" />
            <span>{t('View household summary', 'Lihat ringkasan keluarga')}</span>
          </Link>
          <Link className="btn ghost" to="/pengaturan">
            <Icon name="settings" />
            <span>{t('Open Settings', 'Buka Pengaturan')}</span>
          </Link>
        </div>
      </div>
    </>
  )
}
