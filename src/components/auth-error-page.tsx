import { Link } from '@tanstack/react-router'
import { Icon } from '@/components/icon'
import { GoogleSignInButton } from '@/components/public-nav'
import { useLocale } from '@/components/providers/locale-provider'

interface ReasonCopy {
  icon: string
  titleEn: string
  titleId: string
  bodyEn: string
  bodyId: string
}

function copyForReason(reason: string | null): ReasonCopy {
  switch (reason) {
    case 'expired':
      return {
        icon: 'clock',
        titleEn: 'Sign-in session expired',
        titleId: 'Sesi login sudah kedaluwarsa',
        bodyEn: 'The Google sign-in attempt took too long or was already used. Please try signing in again.',
        bodyId: 'Proses masuk Google terlalu lama atau sudah pernah dipakai. Silakan coba masuk lagi.',
      }
    case 'denied':
      return {
        icon: 'ban',
        titleEn: 'Google sign-in was cancelled',
        titleId: 'Masuk dengan Google dibatalkan',
        bodyEn: 'You cancelled the permission step. AzBudget only asks for basic identity, never Google Sheets, Drive, or Keep access.',
        bodyId: 'Kamu membatalkan langkah izin. AzBudget hanya meminta identitas dasar, tanpa akses ke Google Sheets, Drive, atau Keep.',
      }
    case 'rate_limited':
      return {
        icon: 'clock',
        titleEn: 'Too many sign-in attempts',
        titleId: 'Terlalu banyak percobaan masuk',
        bodyEn: 'Wait a few minutes before trying Google sign-in again.',
        bodyId: 'Tunggu beberapa menit sebelum mencoba masuk dengan Google lagi.',
      }
    case 'unavailable':
      return {
        icon: 'alert-circle',
        titleEn: 'Google sign-in is not configured',
        titleId: 'Login Google belum dikonfigurasi',
        bodyEn: 'This server does not have Google OAuth credentials configured yet. Ask the operator to set the client ID and secret.',
        bodyId: 'Server ini belum memiliki kredensial Google OAuth. Minta pengelola mengatur client ID dan secret.',
      }
    default:
      return {
        icon: 'ban',
        titleEn: 'Google sign-in did not finish',
        titleId: 'Masuk dengan Google belum berhasil',
        bodyEn: 'We could not verify the Google sign-in. Please try again; if it keeps failing, check the callback URL and credentials.',
        bodyId: 'Kami belum bisa memverifikasi proses masuk Google. Coba lagi; bila terus gagal, periksa callback URL dan kredensial.',
      }
  }
}

export function AuthErrorPage({ reason, detail }: { reason?: string; detail?: string }) {
  const { t } = useLocale()
  const copy = copyForReason(reason ?? null)
  const safeDetail = detail && /^[a-z0-9_.-]{1,64}$/i.test(detail) ? detail : null

  return (
    <section className="card pad stack" style={{ maxWidth: 560, margin: '0 auto' }} data-testid="auth-error">
      <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
        <div
          className="thumb-lg"
          style={{
            background: 'var(--danger-soft)',
            color: 'var(--danger)',
            width: 48,
            height: 48,
            borderRadius: 14,
            display: 'grid',
            placeItems: 'center',
          }}
        >
          <Icon name={copy.icon} size="lg" />
        </div>
        <div>
          <span className="eyebrow">{t('Sign-in problem', 'Kendala masuk')}</span>
          <h1 style={{ fontSize: 'var(--fs-2xl)', marginTop: 6 }}>{t(copy.titleEn, copy.titleId)}</h1>
        </div>
      </div>
      <p className="muted">{t(copy.bodyEn, copy.bodyId)}</p>
      {safeDetail ? (
        <small className="muted mono">{t('Reference code', 'Kode referensi')}: {safeDetail}</small>
      ) : null}
      <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'center' }}>
        <GoogleSignInButton next="/" />
        <Link className="btn ghost" to="/">
          {t('Back to landing', 'Kembali ke beranda')}
        </Link>
      </div>
    </section>
  )
}
