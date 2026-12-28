import { useNavigate } from '@tanstack/react-router'
import { useEffect, useState, type FormEvent } from 'react'
import { Icon } from '@/components/icon'
import { useLocale } from '@/components/providers/locale-provider'
import { useSession } from '@/components/providers/session-provider'
import { useToast } from '@/components/providers/toast-provider'
import { ThemeToggle } from '@/components/theme-toggle'
import { Modal } from '@/components/ui/modal'
import { apiFetch, copyText, errorMessage } from '@/lib/api'
import { initialsOf, memberRoleLabel } from '@/lib/people'
import { TIMEZONE_OPTIONS } from '@/lib/timezones'
import type {
  InvitationCreatedResponse,
  InvitationStatus,
  InvitationSummary,
  MemberSummary,
} from '@/shared/auth'

function formatDateTime(iso: string, timeZone: string): string {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return iso
  try {
    return date.toLocaleString('id-ID', { dateStyle: 'medium', timeStyle: 'short', timeZone })
  } catch {
    return date.toLocaleString('id-ID', { dateStyle: 'medium', timeStyle: 'short' })
  }
}

function invitationStatusMeta(status: InvitationStatus): { label: string; className: string } {
  switch (status) {
    case 'active':
      return { label: 'Aktif', className: 'badge ok' }
    case 'expired':
      return { label: 'Kedaluwarsa', className: 'badge warn' }
    case 'used':
      return { label: 'Sudah dipakai', className: 'badge' }
    default:
      return { label: 'Dicabut', className: 'badge danger' }
  }
}

export function SettingsPage() {
  const { t } = useLocale()
  const { me, refresh, signOut } = useSession()
  const navigate = useNavigate()
  const toast = useToast()

  const userName = me?.user.name ?? ''
  const userEmail = me?.user.email ?? ''
  const householdNameValue = me?.membership?.household.name ?? ''
  const householdTimezoneValue = me?.membership?.household.timezone ?? 'Asia/Jakarta'
  const isOwner = me?.membership?.role === 'owner'
  const members = me?.members ?? []

  const [profileName, setProfileName] = useState(userName)
  const [profileSaving, setProfileSaving] = useState(false)
  const [profileError, setProfileError] = useState<string | null>(null)

  const [householdName, setHouseholdName] = useState(householdNameValue)
  const [timezone, setTimezone] = useState(householdTimezoneValue)
  const [householdSaving, setHouseholdSaving] = useState(false)
  const [householdError, setHouseholdError] = useState<string | null>(null)

  const [inviteEmail, setInviteEmail] = useState('')
  const [invitations, setInvitations] = useState<InvitationSummary[]>([])
  const [invitesLoading, setInvitesLoading] = useState(isOwner)
  const [inviteError, setInviteError] = useState<string | null>(null)
  const [creatingInvite, setCreatingInvite] = useState(false)
  const [revokingId, setRevokingId] = useState<string | null>(null)
  const [latestInvite, setLatestInvite] = useState<{ id: string; url: string; expiresAt: string } | null>(null)

  const [memberToRemove, setMemberToRemove] = useState<MemberSummary | null>(null)
  const [removing, setRemoving] = useState(false)
  const [membersError, setMembersError] = useState<string | null>(null)

  const [loggingOut, setLoggingOut] = useState(false)
  const [logoutError, setLogoutError] = useState<string | null>(null)

  useEffect(() => {
    if (!isOwner) return
    let active = true
    apiFetch<{ invitations: InvitationSummary[] }>('/api/invitations')
      .then((result) => {
        if (!active) return
        setInvitations(result.invitations)
        setInvitesLoading(false)
      })
      .catch((error: unknown) => {
        if (!active) return
        setInviteError(errorMessage(error))
        setInvitesLoading(false)
      })
    return () => {
      active = false
    }
  }, [isOwner])

  if (!me) return null

  async function handleProfileSave(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (profileSaving) return
    setProfileError(null)
    const name = profileName.trim()
    if (!name) {
      setProfileError('Nama tampilan wajib diisi.')
      return
    }
    setProfileSaving(true)
    try {
      await apiFetch<{ user: unknown }>('/api/me', { method: 'PATCH', body: { name } })
      await refresh()
      toast.show('Profil tersimpan', 'check')
    } catch (error) {
      setProfileError(errorMessage(error))
    } finally {
      setProfileSaving(false)
    }
  }

  async function handleHouseholdSave(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!isOwner || householdSaving) return
    setHouseholdError(null)
    const name = householdName.trim()
    if (!name) {
      setHouseholdError('Nama ruang keluarga wajib diisi.')
      return
    }
    setHouseholdSaving(true)
    try {
      await apiFetch<{ household: unknown }>('/api/household', {
        method: 'PATCH',
        body: { name, timezone },
      })
      await refresh()
      toast.show('Ruang keluarga diperbarui', 'check')
    } catch (error) {
      setHouseholdError(errorMessage(error))
    } finally {
      setHouseholdSaving(false)
    }
  }

  async function handleCreateInvite(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (creatingInvite) return
    setInviteError(null)
    const email = inviteEmail.trim().toLowerCase()
    if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/u.test(email)) {
      setInviteError('Email pasangan belum valid.')
      return
    }
    setCreatingInvite(true)
    try {
      const created = await apiFetch<InvitationCreatedResponse>('/api/invitations', {
        method: 'POST',
        body: { email: email || null },
      })
      setInvitations((current) => [
        created.invitation,
        ...current.filter((item) => item.id !== created.invitation.id),
      ])
      setLatestInvite({
        id: created.invitation.id,
        url: created.url,
        expiresAt: created.invitation.expiresAt,
      })
      setInviteEmail('')
      toast.show('Tautan undangan dibuat', 'link')
    } catch (error) {
      setInviteError(
        errorMessage(error, {
          HOUSEHOLD_FULL: 'Ruang keluarga sudah memiliki dua anggota aktif. Cabut anggota atau tunggu slot tersedia.',
        }),
      )
    } finally {
      setCreatingInvite(false)
    }
  }

  async function handleRevokeInvite(invitationId: string) {
    if (revokingId) return
    setInviteError(null)
    setRevokingId(invitationId)
    try {
      const result = await apiFetch<{ invitation: InvitationSummary }>(
        `/api/invitations/${invitationId}/revoke`,
        { method: 'POST' },
      )
      setInvitations((current) =>
        current.map((item) => (item.id === invitationId ? result.invitation : item)),
      )
      if (latestInvite?.id === invitationId) setLatestInvite(null)
      toast.show('Undangan dicabut', 'ban')
    } catch (error) {
      setInviteError(errorMessage(error))
    } finally {
      setRevokingId(null)
    }
  }

  async function handleCopyInvite(url: string) {
    const ok = await copyText(url)
    toast.show(ok ? 'Tautan undangan disalin' : 'Gagal menyalin tautan. Salin manual dari kolom tautan.', ok ? 'copy' : 'alert-circle')
  }

  async function handleConfirmRemove() {
    if (!memberToRemove || removing) return
    setMembersError(null)
    setRemoving(true)
    try {
      await apiFetch<{ ok: true }>(`/api/members/${memberToRemove.userId}`, { method: 'DELETE' })
      setMemberToRemove(null)
      await refresh()
      toast.show('Akses anggota dicabut', 'check')
    } catch (error) {
      setMembersError(errorMessage(error))
      setMemberToRemove(null)
    } finally {
      setRemoving(false)
    }
  }

  async function handleLogout() {
    if (loggingOut) return
    setLogoutError(null)
    setLoggingOut(true)
    try {
      await signOut()
      await navigate({ to: '/', replace: true })
    } catch (error) {
      setLogoutError(errorMessage(error))
      setLoggingOut(false)
    }
  }

  const timezoneOptions = TIMEZONE_OPTIONS.some((option) => option.value === timezone)
    ? TIMEZONE_OPTIONS
    : [...TIMEZONE_OPTIONS, { value: timezone, label: timezone }]
  const formatZone = me.membership?.household.timezone ?? timezone

  return (
    <div data-testid="settings-page">
      <div className="topbar">
        <div>
          <h1>{t('Settings & Data', 'Pengaturan & Data')}</h1>
          <p className="topbar-sub">
            {t(
              `${members.length}-member family access, profile, timezone, and private partner invitations.`,
              `${members.length} anggota ruang keluarga, profil, zona waktu, dan undangan privat pasangan.`,
            )}
          </p>
        </div>
        <div className="topbar-acts">
          <button
            type="button"
            className="btn"
            onClick={() => void handleLogout()}
            disabled={loggingOut}
            data-testid="logout-button"
          >
            <Icon name="log-out" />
            {loggingOut ? t('Signing out...', 'Keluar...') : t('Sign out', 'Keluar')}
          </button>
        </div>
      </div>

      {logoutError ? (
        <div className="banner danger" role="alert" style={{ marginBottom: 'var(--s4)' }}>
          <Icon name="alert-circle" />
          <div>{logoutError}</div>
        </div>
      ) : null}

      <section className="cols-2">
        <div className="stack">
          <article className="card pad stack">
            <div className="sec-head" style={{ marginBottom: 0 }}>
              <h2>
                {t('Family members', 'Anggota ruang keluarga')} ({members.length} / 2)
              </h2>
              <span className="badge ok">{t('Active', 'Aktif')}</span>
            </div>
            {membersError ? (
              <div className="banner danger" role="alert">
                <Icon name="alert-circle" />
                <div>{membersError}</div>
              </div>
            ) : null}
            <div className="rows">
              {members.map((member) => {
                const isSelf = member.userId === me.user.id
                return (
                  <div className="row" key={member.userId} data-testid="settings-member-row">
                    <span className={member.role === 'owner' ? 'avatar' : 'avatar partner'} aria-hidden="true">
                      {initialsOf(member.name)}
                    </span>
                    <div style={{ minWidth: 0 }}>
                      <b>{member.name}</b>
                      <small className="mono" style={{ overflowWrap: 'anywhere' }}>
                        {member.email} · {memberRoleLabel(member.role)}
                      </small>
                    </div>
                    <span className={isSelf ? 'badge accent' : 'badge ok'}>
                      {isSelf ? t('You', 'Anda') : t('Active', 'Aktif')}
                    </span>
                    {isOwner && !isSelf ? (
                      <button
                        type="button"
                        className="btn ghost"
                        style={{ color: 'var(--danger)' }}
                        onClick={() => setMemberToRemove(member)}
                        data-testid="remove-member"
                      >
                        {t('Revoke', 'Cabut')}
                      </button>
                    ) : (
                      <span />
                    )}
                  </div>
                )
              })}
            </div>
            {members.length < 2 ? (
              <small className="muted">
                {t(
                  'This space has one member. Create a private invitation link so your partner can join.',
                  'Ruang ini baru memiliki satu anggota. Buat tautan undangan privat agar pasangan bisa bergabung.',
                )}
              </small>
            ) : (
              <small className="muted">
                {t(
                  'Revoking access blocks server requests on their next call; copies already exported cannot be recalled.',
                  'Pencabutan akses menghentikan permintaan server berikutnya; salinan yang sudah diekspor tidak dapat ditarik kembali.',
                )}
              </small>
            )}
          </article>

          <article className="card pad stack">
            <div className="sec-head" style={{ marginBottom: 0 }}>
              <h2>{t('Profile & preferences', 'Profil & preferensi')}</h2>
              <span className="badge accent">{t('Google account', 'Akun Google')}</span>
            </div>
            {profileError ? (
              <div className="banner danger" role="alert">
                <Icon name="alert-circle" />
                <div>{profileError}</div>
              </div>
            ) : null}
            <form className="stack" onSubmit={(event) => void handleProfileSave(event)}>
              <div className="form-grid">
                <div className="field">
                  <label htmlFor="set-name">{t('Display name', 'Nama tampilan')}</label>
                  <input
                    id="set-name"
                    className="input"
                    value={profileName}
                    onChange={(event) => setProfileName(event.target.value)}
                    maxLength={80}
                    autoComplete="name"
                  />
                </div>
                <div className="field">
                  <label htmlFor="set-email">{t('Email (from Google)', 'Email (dari Google)')}</label>
                  <input id="set-email" className="input mono" value={userEmail} readOnly disabled />
                </div>
              </div>
              <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
                <button
                  type="submit"
                  className="btn primary"
                  disabled={profileSaving}
                  data-testid="save-profile"
                >
                  <Icon name="check" />
                  {profileSaving ? t('Saving...', 'Menyimpan...') : t('Save profile', 'Simpan profil')}
                </button>
              </div>
            </form>
            <div className="bcard-foot">
              <span>{t('Appearance theme', 'Tema tampilan')}</span>
              <ThemeToggle />
            </div>
            <div className="bcard-foot">
              <span>{t('Timezone & currency', 'Zona waktu & mata uang')}</span>
              <span className="mono">{formatZone} · IDR (Rp)</span>
            </div>
            <div className="bcard-foot">
              <span>{t('Interface language', 'Bahasa antarmuka')}</span>
              <span className="badge">{t('Indonesian · MVP', 'Indonesia · MVP')}</span>
            </div>
            <small className="muted">
              {t(
                'Theme preference is stored on this device. MVP interface language is Indonesian.',
                'Preferensi tema tersimpan di perangkat ini. Bahasa antarmuka MVP adalah Indonesia.',
              )}
            </small>
          </article>

          <article className="card pad stack">
            <div className="sec-head" style={{ marginBottom: 0 }}>
              <h2>{t('Family space', 'Ruang keluarga')}</h2>
              <span className={isOwner ? 'badge ok' : 'badge'}>
                {isOwner ? t('Space creator', 'Pembuat ruang') : t('Member', 'Anggota')}
              </span>
            </div>
            {!isOwner ? (
              <p className="muted" style={{ fontSize: 13 }}>
                {t(
                  'Only the space creator can change the household name and timezone.',
                  'Hanya pembuat ruang yang dapat mengubah nama dan zona waktu ruang keluarga.',
                )}
              </p>
            ) : null}
            {householdError ? (
              <div className="banner danger" role="alert">
                <Icon name="alert-circle" />
                <div>{householdError}</div>
              </div>
            ) : null}
            <form className="stack" onSubmit={(event) => void handleHouseholdSave(event)}>
              <div className="form-grid">
                <div className="field">
                  <label htmlFor="set-household-name">{t('Family space name', 'Nama ruang keluarga')}</label>
                  <input
                    id="set-household-name"
                    className="input"
                    value={householdName}
                    onChange={(event) => setHouseholdName(event.target.value)}
                    maxLength={80}
                    disabled={!isOwner}
                  />
                </div>
                <div className="field">
                  <label htmlFor="set-household-tz">{t('Period & timezone', 'Periode & zona waktu')}</label>
                  <select
                    id="set-household-tz"
                    className="input"
                    value={timezone}
                    onChange={(event) => setTimezone(event.target.value)}
                    disabled={!isOwner}
                  >
                    {timezoneOptions.map((option) => (
                      <option key={option.value} value={option.value}>
                        {option.label}
                      </option>
                    ))}
                  </select>
                </div>
              </div>
              {isOwner ? (
                <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
                  <button
                    type="submit"
                    className="btn primary"
                    disabled={householdSaving}
                    data-testid="save-household"
                  >
                    <Icon name="check" />
                    {householdSaving ? t('Saving...', 'Menyimpan...') : t('Save space', 'Simpan ruang')}
                  </button>
                </div>
              ) : null}
            </form>
          </article>
        </div>

        <div className="stack">
          {isOwner ? (
            <article className="card pad stack" data-testid="invitations-card">
              <div className="sec-head" style={{ marginBottom: 0 }}>
                <h2>{t('Partner invitations', 'Undangan pasangan')}</h2>
                <span className="badge accent">{t('One-time · 48h', '1x pakai · 48 jam')}</span>
              </div>
              <p className="muted" style={{ fontSize: 13 }}>
                {t(
                  'Create a private link for your partner. The link is shown only once when created; it can be accepted once before it expires.',
                  'Buat tautan privat untuk pasangan. Tautan hanya ditampilkan sekali saat dibuat dan hanya bisa diterima satu kali sebelum kedaluwarsa.',
                )}
              </p>
              {inviteError ? (
                <div className="banner danger" role="alert">
                  <Icon name="alert-circle" />
                  <div>{inviteError}</div>
                </div>
              ) : null}
              <form className="stack-sm" onSubmit={(event) => void handleCreateInvite(event)}>
                <div className="field">
                  <label htmlFor="invite-email">{t('Partner email (optional)', 'Email pasangan (opsional)')}</label>
                  <input
                    id="invite-email"
                    className="input"
                    type="email"
                    inputMode="email"
                    placeholder="pasangan@contoh.com"
                    value={inviteEmail}
                    onChange={(event) => setInviteEmail(event.target.value)}
                    autoComplete="off"
                    data-testid="invite-email"
                  />
                  <small className="muted" style={{ fontSize: 11 }}>
                    {t(
                      'If filled, only the Google account with this email can accept.',
                      'Bila diisi, hanya akun Google dengan email ini yang bisa menerima.',
                    )}
                  </small>
                </div>
                <div>
                  <button
                    type="submit"
                    className="btn primary"
                    disabled={creatingInvite}
                    data-testid="create-invite"
                  >
                    <Icon name="plus" />
                    {creatingInvite
                      ? t('Creating...', 'Membuat...')
                      : t('Create invite link', 'Buat tautan undangan')}
                  </button>
                </div>
              </form>

              {latestInvite ? (
                <div
                  className="card"
                  style={{ padding: 14, background: 'var(--card-2)', display: 'grid', gap: 8 }}
                  data-testid="latest-invite"
                >
                  <small className="muted">
                    {t('New invite link (shown only now)', 'Tautan undangan baru (hanya tampil sekarang)')}
                  </small>
                  <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                    <input
                      className="input mono"
                      style={{ flex: 1, minWidth: 180 }}
                      readOnly
                      value={latestInvite.url}
                      aria-label="Tautan undangan"
                      data-testid="latest-invite-url"
                    />
                    <button
                      type="button"
                      className="btn"
                      onClick={() => void handleCopyInvite(latestInvite.url)}
                    >
                      <Icon name="copy" />
                      {t('Copy', 'Salin')}
                    </button>
                  </div>
                  <small className="muted">
                    Berlaku sampai {formatDateTime(latestInvite.expiresAt, formatZone)}.
                  </small>
                </div>
              ) : null}

              {invitesLoading ? (
                <p className="muted" style={{ fontSize: 13 }}>
                  {t('Loading invitations...', 'Memuat undangan...')}
                </p>
              ) : invitations.length === 0 ? (
                <p className="muted" style={{ fontSize: 13 }} data-testid="invitations-empty">
                  {t('No invitations yet.', 'Belum ada undangan.')}
                </p>
              ) : (
                <div className="rows">
                  {invitations.map((invitation) => {
                    const meta = invitationStatusMeta(invitation.status)
                    return (
                      <div
                        className="row"
                        key={invitation.id}
                        data-testid="invitation-row"
                        data-status={invitation.status}
                      >
                        <div className="thumb">
                          <Icon name={invitation.email ? 'users' : 'link'} />
                        </div>
                        <div style={{ minWidth: 0 }}>
                          <b>{invitation.email ?? t('Open link', 'Tautan terbuka')}</b>
                          <small>
                            {t('Created', 'Dibuat')} {formatDateTime(invitation.createdAt, formatZone)} ·{' '}
                            {t('expires', 'kedaluwarsa')} {formatDateTime(invitation.expiresAt, formatZone)}
                          </small>
                        </div>
                        <span className={meta.className}>{meta.label}</span>
                        {invitation.status === 'active' ? (
                          <button
                            type="button"
                            className="btn ghost"
                            style={{ color: 'var(--danger)' }}
                            onClick={() => void handleRevokeInvite(invitation.id)}
                            disabled={revokingId === invitation.id}
                            data-testid={`revoke-invite-${invitation.id}`}
                          >
                            {revokingId === invitation.id
                              ? t('Revoking...', 'Mencabut...')
                              : t('Revoke', 'Cabut')}
                          </button>
                        ) : (
                          <span />
                        )}
                      </div>
                    )
                  })}
                </div>
              )}
            </article>
          ) : null}

          <article className="card pad stack">
            <h2>{t('Privacy & data boundaries', 'Privasi & batas data')}</h2>
            <div className="banner info">
              <Icon name="shield-check" />
              <div style={{ fontSize: 13 }}>
                <b>{t('Honest privacy disclosures', 'Keterbukaan privasi')}</b>
                <ul style={{ margin: '6px 0 0 18px', padding: 0, display: 'grid', gap: 4 }}>
                  <li>
                    {t(
                      'All data in this family space is visible to both active members.',
                      'Seluruh data di ruang keluarga ini terlihat oleh kedua anggota aktif.',
                    )}
                  </li>
                  <li>
                    {t(
                      'No public share links for financial dashboards.',
                      'Tidak ada tautan publik untuk melihat dashboard keuangan.',
                    )}
                  </li>
                  <li>
                    {t(
                      'No end-to-end encryption claim; architecture and self-hosting decisions remain proposals.',
                      'Belum ada klaim E2EE; keputusan arsitektur dan self-host masih usulan.',
                    )}
                  </li>
                  <li>
                    {t(
                      'Google sign-in only requests basic identity; AzBudget never reads Sheets, Drive, or Keep.',
                      'Login Google hanya meminta identitas dasar; AzBudget tidak membaca Sheets, Drive, atau Keep.',
                    )}
                  </li>
                  <li>
                    {t(
                      'Versioned backup export/import and space deletion arrive in a later phase.',
                      'Ekspor/impor cadangan berversi dan hapus ruang hadir di phase berikutnya.',
                    )}
                  </li>
                </ul>
              </div>
            </div>
          </article>
        </div>
      </section>

      <Modal
        open={memberToRemove !== null}
        onClose={() => {
          if (!removing) setMemberToRemove(null)
        }}
        title={`Cabut akses ${memberToRemove?.name ?? 'anggota'}?`}
        actions={
          <>
            <button
              type="button"
              className="btn ghost"
              onClick={() => setMemberToRemove(null)}
              disabled={removing}
            >
              Batal
            </button>
            <button
              type="button"
              className="btn danger"
              onClick={() => void handleConfirmRemove()}
              disabled={removing}
              data-testid="confirm-remove-member"
            >
              <Icon name="user" />
              {removing ? 'Mencabut...' : 'Cabut akses'}
            </button>
          </>
        }
      >
        <p className="muted" style={{ fontSize: 14 }}>
          {memberToRemove
            ? `${memberToRemove.name} (${memberToRemove.email}) tidak akan bisa mengakses ruang keluarga ini pada permintaan berikutnya. Riwayat keluarga tetap utuh. Undangan baru bisa dibuat setelah ada slot tersedia.`
            : ''}
        </p>
      </Modal>
    </div>
  )
}
