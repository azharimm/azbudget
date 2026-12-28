import { Link, useNavigate } from '@tanstack/react-router'
import { useState } from 'react'
import { Icon } from '@/components/icon'
import { useLocale } from '@/components/providers/locale-provider'
import { useSession } from '@/components/providers/session-provider'
import { errorMessage } from '@/lib/api'

/** Shown when a signed-in account lost access to its previous household. */
export function RevokedPanel() {
  const { t } = useLocale()
  const { me, signOut } = useSession()
  const navigate = useNavigate()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const previous = me?.previousMembership

  async function handleSignOut() {
    setBusy(true)
    setError(null)
    try {
      await signOut()
      await navigate({ to: '/', replace: true })
    } catch (err) {
      setError(errorMessage(err))
      setBusy(false)
    }
  }

  return (
    <section className="state danger" data-testid="revoked-state">
      <div className="big">
        <Icon name="ban" />
      </div>
      <h1>{t('Space access was revoked', 'Akses ruang keluarga telah dicabut')}</h1>
      <p className="muted">
        {previous
          ? t(
              `The space creator ended your access to "${previous.householdName}". New requests are rejected; family history stays intact in that space.`,
              `Pembuat ruang mengakhiri akses kamu ke "${previous.householdName}". Permintaan baru ditolak; riwayat keluarga tetap utuh di ruang tersebut.`,
            )
          : t(
              'The space creator ended your membership or revoked the invite link. New requests are rejected; family history stays intact in the space.',
              'Pembuat ruang mencabut keanggotaan atau tautan undangan kamu. Permintaan baru ditolak; riwayat keluarga tetap utuh di ruang tersebut.',
            )}
      </p>
      {error ? (
        <div className="banner danger" style={{ width: '100%' }}>
          <Icon name="alert-circle" />
          <div>{error}</div>
        </div>
      ) : null}
      <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', justifyContent: 'center' }}>
        <Link className="btn primary" to="/onboarding">
          <Icon name="plus" />
          {t('Create your own space', 'Buat ruang keluarga baru')}
        </Link>
        <button type="button" className="btn" onClick={() => void handleSignOut()} disabled={busy}>
          <Icon name="log-out" />
          {busy ? t('Signing out...', 'Keluar...') : t('Sign out', 'Keluar dari akun ini')}
        </button>
      </div>
    </section>
  )
}
