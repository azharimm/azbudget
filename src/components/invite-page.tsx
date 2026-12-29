import { Link, useNavigate } from '@tanstack/react-router'
import { useCallback, useEffect, useState } from 'react'
import { Icon } from '@/components/icon'
import { Illustration, type IllustrationName } from '@/components/illustration'
import { useSession } from '@/components/providers/session-provider'
import { GoogleSignInButton } from '@/components/public-nav'
import { apiFetch, ApiClientError, errorMessage } from '@/lib/api'
import type { InvitationPreviewResponse } from '@/shared/auth'

type PreviewState =
  | { status: 'loading' }
  | { status: 'ready'; preview: InvitationPreviewResponse }
  | { status: 'error'; code: string; message: string }

interface InviteErrorCopy {
  illustration: IllustrationName
  title: string
  body: string
}

function inviteErrorCopy(code: string, message: string): InviteErrorCopy {
  switch (code) {
    case 'INVITE_EXPIRED':
    case 'INVITE_USED':
    case 'INVITE_REVOKED':
      return {
        illustration: 'mailbad',
        title: 'Undangan sudah tidak berlaku',
        body: 'Undangan ini sudah kedaluwarsa, dicabut, atau pernah dipakai. Minta pengundang membuat undangan baru.',
      }
    case 'HOUSEHOLD_FULL':
      return {
        illustration: 'mailbad',
        title: 'Ruang ini sudah penuh',
        body: 'Satu ruang keluarga hanya untuk maksimal 2 anggota.',
      }
    case 'RATE_LIMITED':
      return {
        illustration: 'mailbad',
        title: 'Terlalu banyak percobaan',
        body: 'Tunggu sebentar lalu muat ulang halaman ini untuk mencoba lagi.',
      }
    case 'NOT_FOUND':
      return {
        illustration: 'mailbad',
        title: 'Undangan tidak ditemukan',
        body: 'Tautan undangan tidak valid atau sudah tidak tersedia. Periksa kembali tautan dari pembuat ruang.',
      }
    default:
      return {
        illustration: 'mailbad',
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
  FORBIDDEN: 'Undangan ini ditujukan untuk akun lain. Masuk dengan akun Google yang diundang.',
  CONFLICT:
    'Akun ini sudah tergabung di ruang keluarga lain. Satu akun hanya bisa berada di satu ruang aktif.',
  INVITE_EXPIRED: 'Undangan sudah kedaluwarsa. Minta pengundang membuat undangan baru.',
  INVITE_USED: 'Undangan ini sudah pernah dipakai.',
  INVITE_REVOKED: 'Undangan ini sudah dicabut oleh pengundang.',
  HOUSEHOLD_FULL: 'Ruang keluarga sudah memiliki dua anggota aktif.',
}

export function InvitePage({ token }: { token: string }) {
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
      if (
        code === 'INVITE_EXPIRED' ||
        code === 'INVITE_USED' ||
        code === 'INVITE_REVOKED' ||
        code === 'HOUSEHOLD_FULL'
      ) {
        const copy = inviteErrorCopy(code, errorMessage(error))
        setPreview({ status: 'error', code, message: copy.body })
      } else {
        setAcceptError(errorMessage(error, ACCEPT_ERROR_OVERRIDES))
      }
      setAccepting(false)
    }
  }

  const header = (
    <header className="top sub">
      <Link className="ib" to="/" aria-label="Kembali">
        <Icon name="arrow-left" />
      </Link>
      <h1>{preview.status === 'error' ? 'Undangan' : 'Terima undangan'}</h1>
    </header>
  )

  if (preview.status === 'loading') {
    return (
      <div className="narrow">
        <div className="app">
          {header}
          <main id="main" tabIndex={-1}>
            <div className="col" aria-busy="true" aria-label="Memuat">
              <div className="col" style={{ alignItems: 'center' }}>
                <span className="sk" style={{ width: 160, height: 110, borderRadius: 24 }} />
                <span className="sk" style={{ width: 220, height: 24, borderRadius: 8 }} />
                <span className="sk" style={{ width: 280, height: 14, borderRadius: 6 }} />
              </div>
              <div className="card">
                <div className="hrow">
                  <span className="sk" style={{ width: 110, height: 14 }} />
                  <span className="sk" style={{ width: 90, height: 14 }} />
                </div>
                <div className="hrow">
                  <span className="sk" style={{ width: 110, height: 14 }} />
                  <span className="sk" style={{ width: 90, height: 14 }} />
                </div>
                <div className="hrow">
                  <span className="sk" style={{ width: 110, height: 14 }} />
                  <span className="sk" style={{ width: 90, height: 14 }} />
                </div>
              </div>
              <span className="sr" role="status">
                Memuat data…
              </span>
            </div>
          </main>
        </div>
      </div>
    )
  }

  if (preview.status === 'error') {
    const copy = inviteErrorCopy(preview.code, preview.message)
    return (
      <div className="narrow">
        <div className="app">
          {header}
          <main id="main" tabIndex={-1}>
            <div className="state" data-testid="invite-error">
              <Illustration name={copy.illustration} />
              <h2 data-testid="invite-error-title">{copy.title}</h2>
              <p>{copy.body}</p>
              <div className="acts">
                {preview.code === 'RATE_LIMITED' ? (
                  <button type="button" className="btn" onClick={() => void retryPreview()}>
                    <Icon name="refresh-cw" />
                    <span>Coba lagi</span>
                  </button>
                ) : null}
                <Link className="btn ghost" to="/">
                  Kembali
                </Link>
              </div>
            </div>
          </main>
        </div>
      </div>
    )
  }

  const { preview: invite } = preview
  const expiresLabel =
    invite.expiresInHours > 0 ? `Berlaku ${invite.expiresInHours} jam` : 'Segera kedaluwarsa'
  const membership = status === 'authenticated' ? (me?.membership ?? null) : null
  const alreadyInThisSpace = membership !== null && membership.household.name === invite.householdName
  const inAnotherSpace = membership !== null && !alreadyInThisSpace

  return (
    <div className="narrow">
      <div className="app">
        {header}
        <main id="main" tabIndex={-1} data-testid="invite-card">
          <div className="state compact">
            <Illustration name="mailok" />
            <h2 data-testid="invite-heading">{invite.householdName}</h2>
            <p>
              {invite.inviterName} mengundangmu bergabung ke ruang keluarga ini. Data keuangan baru
              terlihat setelah kamu menerima undangan.
            </p>
          </div>

          <div className="card">
            <div className="kvs">
              <div className="kv">
                <span className="k">Diundang oleh</span>
                <span className="v t">{invite.inviterEmail}</span>
              </div>
              {status === 'authenticated' && me ? (
                <div className="kv">
                  <span className="k">Kamu masuk sebagai</span>
                  <span className="v t">{me.user.email}</span>
                </div>
              ) : null}
              <div className="kv">
                <span className="k">Masa berlaku</span>
                <span className="v t">{expiresLabel}</span>
              </div>
              <div className="kv">
                <span className="k">Zona waktu</span>
                <span className="v t">{invite.timezone}</span>
              </div>
            </div>
          </div>

          <p className="note">
            <Icon name="eye" size="s" />
            <span>
              Semua data di ruang ini terlihat oleh kedua anggota, dan keduanya bisa mengelola
              budget serta catatan.
            </span>
          </p>

          {alreadyInThisSpace ? (
            <div className="ban g" role="status">
              <Icon name="circle-check" />
              <div className="grow">
                <b>Kamu sudah menjadi anggota ruang ini</b>
                <p>Buka Ringkasan untuk melanjutkan.</p>
              </div>
            </div>
          ) : null}

          {inAnotherSpace ? (
            <div className="ban w" role="status">
              <Icon name="triangle-alert" />
              <div className="grow">
                <b>Akun ini sudah tergabung di ruang lain</b>
                <p>
                  Satu akun hanya bisa aktif di satu ruang keluarga. Masuk dengan akun Google yang
                  diundang untuk menerima.
                </p>
              </div>
            </div>
          ) : null}

          {acceptError ? (
            <div className="ban r" role="alert">
              <Icon name="circle-alert" />
              <div className="grow">
                <b>Undangan belum bisa diterima</b>
                <p>{acceptError}</p>
              </div>
            </div>
          ) : null}

          {status === 'anonymous' ? (
            <div className="col" style={{ gap: 10 }}>
              <GoogleSignInButton next={`/invite/${encodeURIComponent(token)}`} />
            </div>
          ) : null}
        </main>

        <footer className="dock stack">
          {status === 'authenticated' && me ? (
            alreadyInThisSpace ? (
              <Link className="btn" to="/">
                Buka Ringkasan
              </Link>
            ) : (
              <>
                <button
                  type="button"
                  className="btn"
                  onClick={() => void handleAccept()}
                  disabled={accepting}
                  data-testid="accept-invite"
                >
                  {accepting ? 'Bergabung…' : 'Terima undangan'}
                </button>
                <Link className="btn ghost" to="/">
                  Tolak
                </Link>
              </>
            )
          ) : (
            <Link className="btn ghost" to="/">
              Tolak
            </Link>
          )}
        </footer>
      </div>
    </div>
  )
}
