import { Link, useNavigate } from '@tanstack/react-router'
import { useCallback, useEffect, useState } from 'react'
import { Icon } from '@/components/icon'
import { GoogleSignInButton } from '@/components/public-nav'
import { useLocale } from '@/components/providers/locale-provider'
import { useSession } from '@/components/providers/session-provider'
import { apiFetch, ApiClientError, errorMessage } from '@/lib/api'
import { initialsOf } from '@/lib/people'
import type { InvitationPreviewResponse } from '@/shared/auth'

type PreviewState =
  | { status: 'loading' }
  | { status: 'ready'; preview: InvitationPreviewResponse }
  | { status: 'error'; code: string; message: string }

interface InviteErrorCopy {
  icon: string
  title: string
  body: string
}

function inviteErrorCopy(code: string, message: string): InviteErrorCopy {
  switch (code) {
    case 'INVITE_EXPIRED':
      return {
        icon: 'clock',
        title: 'Undangan sudah kedaluwarsa',
        body: 'Masa berlaku tautan ini sudah habis. Minta pembuat ruang membuat tautan undangan baru.',
      }
    case 'INVITE_USED':
      return {
        icon: 'check',
        title: 'Undangan sudah pernah dipakai',
        body: 'Tautan undangan ini hanya berlaku sekali. Minta pembuat ruang membuat tautan baru bila masih ada slot anggota.',
      }
    case 'INVITE_REVOKED':
      return {
        icon: 'ban',
        title: 'Undangan sudah dicabut',
        body: 'Pembuat ruang sudah menarik tautan undangan ini. Hubungi pembuat ruang untuk mendapatkan tautan baru.',
      }
    case 'HOUSEHOLD_FULL':
      return {
        icon: 'users',
        title: 'Ruang keluarga sudah penuh',
        body: 'Ruang ini sudah memiliki dua anggota aktif. Undangan tidak dapat diterima lagi.',
      }
    case 'RATE_LIMITED':
      return {
        icon: 'clock',
        title: 'Terlalu banyak percobaan',
        body: 'Tunggu sebentar lalu muat ulang halaman ini untuk mencoba lagi.',
      }
    case 'NOT_FOUND':
      return {
        icon: 'link',
        title: 'Undangan tidak ditemukan',
        body: 'Tautan undangan tidak valid atau sudah tidak tersedia. Periksa kembali tautan dari pembuat ruang.',
      }
    default:
      return {
        icon: 'alert-circle',
        title: 'Undangan tidak dapat dibuka',
        body: code === 'VALIDATION_ERROR' ? 'Tautan undangan tidak valid.' : message,
      }
  }
}

function previewErrorState(error: unknown): PreviewState {
  if (error instanceof ApiClientError) {
    const code = error.code === 'VALIDATION_ERROR' ? 'NOT_FOUND' : error.code
    return { status: 'error', code, message: errorMessage(error) }
  }
  return { status: 'error', code: 'NETWORK', message: errorMessage(error) }
}

const ACCEPT_ERROR_OVERRIDES: Partial<Record<string, string>> = {
  FORBIDDEN: 'Undangan ini ditujukan untuk alamat email lain. Masuk dengan akun Google yang diundang.',
  CONFLICT:
    'Akun ini sudah tergabung di ruang keluarga lain. Satu akun hanya bisa berada di satu ruang aktif.',
  INVITE_EXPIRED: 'Undangan sudah kedaluwarsa. Minta pembuat ruang membuat tautan baru.',
  INVITE_USED: 'Undangan ini sudah pernah dipakai.',
  INVITE_REVOKED: 'Undangan ini sudah dicabut oleh pembuat ruang.',
  HOUSEHOLD_FULL: 'Ruang keluarga sudah memiliki dua anggota aktif.',
}

export function InvitePage({ token }: { token: string }) {
  const { t } = useLocale()
  const { status, me, refresh } = useSession()
  const navigate = useNavigate()
  const [preview, setPreview] = useState<PreviewState>({ status: 'loading' })
  const [accepting, setAccepting] = useState(false)
  const [acceptError, setAcceptError] = useState<string | null>(null)

  const requestPreview = useCallback(
    () =>
      apiFetch<InvitationPreviewResponse>('/api/invitations/preview', {
        method: 'POST',
        body: { token },
      }),
    [token],
  )

  useEffect(() => {
    let active = true
    requestPreview()
      .then((result) => {
        if (active) setPreview({ status: 'ready', preview: result })
      })
      .catch((error: unknown) => {
        if (active) setPreview(previewErrorState(error))
      })
    return () => {
      active = false
    }
  }, [requestPreview])

  async function retryPreview() {
    setPreview({ status: 'loading' })
    try {
      const result = await requestPreview()
      setPreview({ status: 'ready', preview: result })
    } catch (error) {
      setPreview(previewErrorState(error))
    }
  }

  async function handleAccept() {
    if (accepting) return
    setAccepting(true)
    setAcceptError(null)
    try {
      await apiFetch<{ householdId: string }>('/api/invitations/accept', {
        method: 'POST',
        body: { token },
      })
      await refresh()
      await navigate({ to: '/', replace: true })
    } catch (error) {
      const code = error instanceof ApiClientError ? error.code : 'INTERNAL_ERROR'
      if (code === 'INVITE_EXPIRED' || code === 'INVITE_USED' || code === 'INVITE_REVOKED' || code === 'HOUSEHOLD_FULL') {
        const copy = inviteErrorCopy(code, errorMessage(error))
        setPreview({ status: 'error', code, message: copy.body })
      } else {
        setAcceptError(errorMessage(error, ACCEPT_ERROR_OVERRIDES))
      }
      setAccepting(false)
    }
  }

  if (preview.status === 'loading') {
    return (
      <section className="card pad" style={{ maxWidth: 560, margin: '0 auto' }}>
        <div className="stack">
          <span className="eyebrow">
            <Icon name="users" size="sm" />
            {t('Private one-time invite', 'Undangan privat 1x pakai')}
          </span>
          <h1 style={{ fontSize: 'var(--fs-2xl)' }}>
            {t('Checking invitation...', 'Memeriksa undangan...')}
          </h1>
          <div className="stack-sm" style={{ width: '100%' }}>
            <div className="sk" style={{ height: 18, width: '70%' }} />
            <div className="sk" style={{ height: 14, width: '50%' }} />
          </div>
        </div>
      </section>
    )
  }

  if (preview.status === 'error') {
    const copy = inviteErrorCopy(preview.code, preview.message)
    return (
      <section className="card pad stack" style={{ maxWidth: 560, margin: '0 auto' }} data-testid="invite-error">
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
            <span className="eyebrow">
              <Icon name="users" size="sm" />
              {t('Private one-time invite', 'Undangan privat 1x pakai')}
            </span>
            <h1 style={{ fontSize: 'var(--fs-2xl)', marginTop: 6 }} data-testid="invite-error-title">
              {copy.title}
            </h1>
          </div>
        </div>
        <p className="muted">{copy.body}</p>
        <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
          {preview.code === 'RATE_LIMITED' ? (
            <button type="button" className="btn" onClick={() => void retryPreview()}>
              <Icon name="refresh-cw" />
              {t('Try again', 'Coba lagi')}
            </button>
          ) : null}
          <Link className="btn primary" to="/">
            <Icon name="house" />
            {t('Back to landing', 'Kembali ke beranda')}
          </Link>
        </div>
      </section>
    )
  }

  const { preview: invite } = preview
  const expiresLabel =
    invite.expiresInHours > 0
      ? t(`Expires in ${invite.expiresInHours} hours`, `Kedaluwarsa dalam ${invite.expiresInHours} jam`)
      : t('Expires soon', 'Segera kedaluwarsa')
  const membership = status === 'authenticated' ? (me?.membership ?? null) : null
  const alreadyInThisSpace =
    membership !== null && membership.household.name === invite.householdName
  const inAnotherSpace = membership !== null && !alreadyInThisSpace

  return (
    <section className="card pad" style={{ maxWidth: 560, margin: '0 auto' }} data-testid="invite-card">
      <div className="stack">
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap' }}>
          <span className="eyebrow">
            <Icon name="users" size="sm" />
            {t('Private one-time invite', 'Undangan privat 1x pakai')}
          </span>
          <span className="badge warn">
            <Icon name="clock" size="sm" />
            {expiresLabel}
          </span>
        </div>
        <div>
          <h1 data-testid="invite-heading">
            {t(`Join "${invite.householdName}"?`, `Gabung ke ruang "${invite.householdName}"?`)}
          </h1>
          <p className="muted" style={{ marginTop: 6 }}>
            {t(
              `Invited by ${invite.inviterName} (${invite.inviterEmail}) · Timezone: ${invite.timezone} · Currency: ${invite.currency === 'IDR' ? 'IDR (Rp)' : invite.currency}.`,
              `Diundang oleh ${invite.inviterName} (${invite.inviterEmail}) · Zona waktu: ${invite.timezone} · Mata uang: ${invite.currency === 'IDR' ? 'Rupiah (Rp)' : invite.currency}.`,
            )}
          </p>
        </div>

        <div className="banner info">
          <Icon name="info" />
          <div>
            <b>{t('What becomes visible after joining', 'Yang terlihat setelah bergabung')}</b>
            <p className="muted" style={{ fontSize: 13 }}>
              {t(
                'All budgets, accounts, transactions, summary updates, and goals inside this 2-member space are visible to both members. Private hidden accounts are outside MVP.',
                'Seluruh budget, rekening, transaksi, pembaruan ringkas, dan tujuan di ruang maksimal 2 anggota ini terlihat oleh keduanya. Rekening tersembunyi per anggota di luar MVP.',
              )}
            </p>
          </div>
        </div>

        {status === 'loading' ? (
          <div className="card" style={{ padding: 14, background: 'var(--card-2)' }}>
            <div className="sk" style={{ height: 16, width: '55%' }} />
          </div>
        ) : null}

        {status === 'anonymous' ? (
          <>
            <div className="card" style={{ padding: 14, background: 'var(--card-2)', display: 'grid', gap: 8 }}>
              <b>{t('Sign in first to accept', 'Masuk dulu untuk menerima undangan')}</b>
              <small className="muted">
                {t(
                  'The link alone does not open any data. Sign in with Google, then accept the invitation with this account.',
                  'Tautan saja tidak membuka data apa pun. Masuk dengan Google, lalu terima undangan memakai akun tersebut.',
                )}
              </small>
              <div>
                <GoogleSignInButton next={`/invite/${encodeURIComponent(token)}`} />
              </div>
            </div>
            <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', justifyContent: 'flex-end' }}>
              <Link className="btn ghost" to="/">
                {t('Decline', 'Tolak')}
              </Link>
            </div>
          </>
        ) : null}

        {status === 'authenticated' && me ? (
          <>
            <div className="card" style={{ padding: 14, background: 'var(--card-2)' }}>
              <small className="muted">{t('Signed-in account', 'Akun yang akan masuk')}</small>
              <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginTop: 6 }}>
                <span className="avatar">{initialsOf(me.user.name)}</span>
                <div style={{ minWidth: 0 }}>
                  <b>{me.user.name}</b>
                  <small className="muted mono" style={{ display: 'block', overflowWrap: 'anywhere' }}>
                    {me.user.email}
                  </small>
                </div>
              </div>
            </div>

            {alreadyInThisSpace ? (
              <div className="banner ok">
                <Icon name="check" />
                <div>
                  <b>{t('You are already a member of this space', 'Kamu sudah menjadi anggota ruang ini')}</b>
                  <p className="muted" style={{ fontSize: 13 }}>
                    {t('Open the household summary to continue.', 'Buka ringkasan keluarga untuk melanjutkan.')}
                  </p>
                </div>
              </div>
            ) : null}

            {inAnotherSpace ? (
              <div className="banner warn">
                <Icon name="triangle-alert" />
                <div>
                  <b>{t('This account already has an active space', 'Akun ini sudah tergabung di ruang keluarga lain')}</b>
                  <p className="muted" style={{ fontSize: 13 }}>
                    {t(
                      'One account can only belong to one active household. Sign out and sign in with the invited Google account to accept.',
                      'Satu akun hanya bisa berada di satu ruang aktif. Keluar lalu masuk dengan akun Google yang diundang untuk menerima.',
                    )}
                  </p>
                </div>
              </div>
            ) : null}

            {acceptError ? (
              <div className="banner danger" role="alert">
                <Icon name="alert-circle" />
                <div>{acceptError}</div>
              </div>
            ) : null}

            <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', justifyContent: 'flex-end' }}>
              {alreadyInThisSpace ? (
                <Link className="btn primary" to="/">
                  <Icon name="layout-dashboard" />
                  {t('Open household summary', 'Buka Ringkasan Keluarga')}
                </Link>
              ) : inAnotherSpace ? (
                <>
                  <button
                    type="button"
                    className="btn ghost"
                    onClick={() => void navigate({ to: '/', replace: true })}
                  >
                    {t('Open my space', 'Buka ruang saya')}
                  </button>
                  <button
                    type="button"
                    className="btn primary"
                    onClick={() => void handleAccept()}
                    disabled={accepting}
                  >
                    <Icon name="check" />
                    {t('Try accepting anyway', 'Tetap coba terima')}
                  </button>
                </>
              ) : (
                <>
                  <Link className="btn ghost" to="/">
                    {t('Decline', 'Tolak')}
                  </Link>
                  <button
                    type="button"
                    className="btn primary"
                    onClick={() => void handleAccept()}
                    disabled={accepting}
                    data-testid="accept-invite"
                  >
                    <Icon name="check" />
                    {accepting
                      ? t('Joining...', 'Bergabung...')
                      : t('Accept & open family space', 'Terima & buka ruang keluarga')}
                  </button>
                </>
              )}
            </div>
          </>
        ) : null}
      </div>
    </section>
  )
}
