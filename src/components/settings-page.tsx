import { useNavigate } from '@tanstack/react-router'
import { useCallback, useEffect, useRef, useState, type ChangeEvent, type FormEvent } from 'react'
import { Icon } from '@/components/icon'
import { useLocale } from '@/components/providers/locale-provider'
import { useSession } from '@/components/providers/session-provider'
import { useSync } from '@/components/providers/sync-provider'
import { useToast } from '@/components/providers/toast-provider'
import { SyncStatusBanners, SyncStatusChip } from '@/components/sync-status-chip'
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
import {
  freshPhase6OperationId,
  type HouseholdEmptyStatus,
  type ImportPreviewResponse,
} from '@/shared/phase6'

function triggerBrowserDownload(filename: string, content: string, mimeType: string) {
  const blob = new Blob([content], { type: mimeType })
  const url = URL.createObjectURL(blob)
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = filename
  document.body.appendChild(anchor)
  anchor.click()
  document.body.removeChild(anchor)
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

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
  const {
    isOnline,
    outbox,
    conflicts,
    syncNow,
    exportPendingJson,
    clearPartitionForLogout,
  } = useSync()
  const navigate = useNavigate()
  const toast = useToast()
  const backupSectionRef = useRef<HTMLElement | null>(null)
  const importFileInputRef = useRef<HTMLInputElement | null>(null)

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
  const [logoutPendingOpen, setLogoutPendingOpen] = useState(false)
  const [logoutPendingError, setLogoutPendingError] = useState<string | null>(null)

  const [emptyStatus, setEmptyStatus] = useState<HouseholdEmptyStatus | null>(null)
  const [exporting, setExporting] = useState<'json' | 'csv-tx' | 'csv-budget' | null>(null)
  const [exportError, setExportError] = useState<string | null>(null)

  const [importPreview, setImportPreview] = useState<ImportPreviewResponse | null>(null)
  const [memberMapping, setMemberMapping] = useState<Record<string, string>>({})
  const [importError, setImportError] = useState<string | null>(null)
  const [importBusy, setImportBusy] = useState<'preview' | 'commit' | null>(null)
  const [importSuccess, setImportSuccess] = useState<string | null>(null)

  const [deleteModalOpen, setDeleteModalOpen] = useState(false)
  const [deleteConfirmText, setDeleteConfirmText] = useState('')
  const [deleteError, setDeleteError] = useState<string | null>(null)
  const [deletingSpace, setDeletingSpace] = useState(false)

  const loadEmptyStatus = useCallback(() => {
    apiFetch<HouseholdEmptyStatus>('/api/household/empty-status')
      .then((status) => setEmptyStatus(status))
      .catch(() => setEmptyStatus(null))
  }, [])

  useEffect(() => {
    loadEmptyStatus()
  }, [loadEmptyStatus])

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

  async function performSignOut() {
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

  async function handleLogoutClick() {
    if (loggingOut) return
    if (outbox.length > 0 || conflicts.length > 0) {
      setLogoutPendingError(null)
      setLogoutPendingOpen(true)
      return
    }
    await performSignOut()
  }

  async function handleSyncAndLogout() {
    if (loggingOut) return
    setLogoutPendingError(null)
    if (!isOnline) {
      setLogoutPendingError('Perangkat sedang offline. Ekspor perubahan tertunda terlebih dahulu atau tunggu koneksi.')
      return
    }
    setLoggingOut(true)
    try {
      const summary = await syncNow()
      if (summary.conflictCount > 0 || summary.rejectedCount > 0 || !summary.ok) {
        setLogoutPendingError(
          summary.conflictCount > 0
            ? 'Ada konflik dua perangkat yang perlu diselesaikan dulu sebelum keluar, atau ekspor draf terlebih dahulu.'
            : 'Sebagian antrean belum berhasil disinkronkan. Ekspor perubahan tertunda sebelum keluar.',
        )
        setLoggingOut(false)
        return
      }
      setLogoutPendingOpen(false)
      await signOut()
      await navigate({ to: '/', replace: true })
    } catch (error) {
      setLogoutPendingError(errorMessage(error))
      setLoggingOut(false)
    }
  }

  function handleExportPending() {
    const json = exportPendingJson()
    triggerBrowserDownload('azbudget-pending-drafts.json', json, 'application/json;charset=utf-8')
    toast.show('Perubahan tertunda diekspor (JSON)', 'download')
  }

  async function handleDiscardAndLogout() {
    if (loggingOut) return
    setLogoutPendingOpen(false)
    await performSignOut()
  }

  async function handleExport(kind: 'json' | 'csv-tx' | 'csv-budget') {
    if (exporting) return
    setExportError(null)
    setExporting(kind)
    try {
      const path =
        kind === 'json'
          ? '/api/export?format=json'
          : kind === 'csv-tx'
            ? '/api/export?format=csv&scope=transactions'
            : '/api/export?format=csv&scope=budget'
      const response = await fetch(path, { credentials: 'same-origin', cache: 'no-store' })
      if (!response.ok) {
        const text = await response.text()
        let msg = 'Ekspor data gagal.'
        try {
          const parsed = JSON.parse(text) as { error?: { code?: string; message?: string } }
          if (parsed.error?.code) msg = parsed.error.message || msg
        } catch {
          // Keep generic message.
        }
        setExportError(msg)
        return
      }
      const disposition = response.headers.get('content-disposition') ?? ''
      const match = /filename="([^"]+)"/u.exec(disposition)
      const fallbackName =
        kind === 'json'
          ? 'azbudget-backup-v1.json'
          : kind === 'csv-tx'
            ? 'azbudget-transaksi.csv'
            : 'azbudget-budget.csv'
      const filename = match?.[1] ?? fallbackName
      const bodyText = await response.text()
      triggerBrowserDownload(
        filename,
        bodyText,
        kind === 'json' ? 'application/json;charset=utf-8' : 'text/csv;charset=utf-8',
      )
      toast.show(kind === 'json' ? 'Cadangan JSON diunduh' : 'File CSV diunduh', 'download')
    } catch {
      setExportError('Tidak dapat terhubung ke server untuk mengekspor data.')
    } finally {
      setExporting(null)
    }
  }

  async function handleImportFileSelected(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0]
    event.target.value = ''
    if (!file) return
    setImportError(null)
    setImportSuccess(null)
    setImportPreview(null)
    setImportBusy('preview')
    try {
      const text = await file.text()
      const response = await fetch('/api/import/preview', {
        method: 'POST',
        credentials: 'same-origin',
        cache: 'no-store',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        body: text,
      })
      const payload = (await response.json()) as ImportPreviewResponse & {
        error?: { code?: string; message?: string; details?: Record<string, unknown> }
      }
      if (!response.ok) {
        const msg =
          payload.error?.code === 'CONFLICT'
            ? 'Impor dibatalkan seluruhnya — ruang ini tidak kosong. Gunakan ruang keluarga baru yang kosong agar saldo tidak tertimpa.'
            : (payload.error?.message ?? 'File cadangan tidak valid atau rusak.')
        setImportError(msg)
        return
      }
      setImportPreview(payload)
      setMemberMapping(payload.defaultMemberMapping)
    } catch {
      setImportError('Gagal membaca atau memvalidasi file cadangan. Ruang tujuan tetap kosong utuh.')
    } finally {
      setImportBusy(null)
    }
  }

  async function handleCommitImport() {
    if (!importPreview || importBusy) return
    setImportError(null)
    setImportBusy('commit')
    try {
      const result = await apiFetch<{ totalRows: number }>('/api/import/commit', {
        method: 'POST',
        body: {
          importToken: importPreview.importToken,
          operationId: freshPhase6OperationId('import'),
          memberMapping,
        },
      })
      setImportPreview(null)
      setImportSuccess(`Impor cadangan berhasil: ${result.totalRows} baris dipulihkan utuh ke ruang ini.`)
      toast.show('Cadangan berhasil diimpor', 'circle-check')
      loadEmptyStatus()
      await syncNow()
    } catch (error) {
      setImportPreview(null)
      setImportError(
        `${errorMessage(error)} Ruang tujuan tetap utuh tanpa data separuh.`,
      )
    } finally {
      setImportBusy(null)
    }
  }

  async function handleDeleteSpace(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (deletingSpace) return
    setDeleteError(null)
    setDeletingSpace(true)
    try {
      await apiFetch<{ ok: true }>('/api/household', {
        method: 'DELETE',
        body: { confirmationText: deleteConfirmText.trim() },
      })
      await clearPartitionForLogout()
      setDeleteModalOpen(false)
      toast.show('Ruang keluarga dihapus', 'trash-2')
      await refresh()
      await navigate({ to: '/onboarding', replace: true })
    } catch (error) {
      setDeleteError(errorMessage(error))
      setDeletingSpace(false)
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
          <SyncStatusChip timezone={formatZone} testId="settings-sync-chip" />
          <button
            type="button"
            className="btn"
            onClick={() => void handleLogoutClick()}
            disabled={loggingOut}
            data-testid="logout-button"
          >
            <Icon name="log-out" />
            {loggingOut ? t('Signing out...', 'Keluar...') : t('Sign out', 'Keluar')}
          </button>
        </div>
      </div>

      <div className="stack" style={{ marginBottom: 'var(--s4)' }}>
        <SyncStatusBanners timezone={formatZone} />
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
                      'Versioned JSON/CSV export, empty-space restore, and space deletion are available below; browser cache is not a replacement for backups.',
                      'Ekspor JSON/CSV berversi, impor ke ruang kosong, dan hapus ruang tersedia di bawah; cache perangkat bukan pengganti cadangan.',
                    )}
                  </li>
                </ul>
              </div>
            </div>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              <button
                type="button"
                className="btn primary"
                onClick={() => backupSectionRef.current?.scrollIntoView({ behavior: 'smooth' })}
              >
                <Icon name="download" />
                Ekspor &amp; cadangan
              </button>
              {isOwner ? (
                <button
                  type="button"
                  className="btn danger"
                  data-testid="delete-space-open"
                  disabled={!isOnline}
                  onClick={() => {
                    setDeleteConfirmText('')
                    setDeleteError(null)
                    setDeleteModalOpen(true)
                  }}
                >
                  <Icon name="trash-2" />
                  Hapus ruang
                </button>
              ) : null}
            </div>
          </article>
        </div>
      </section>

      <section
        ref={backupSectionRef}
        className="cols-2"
        style={{ marginTop: 'var(--s5)' }}
        data-testid="backup-section"
      >
        <article className="card pad stack">
          <div className="sec-head" style={{ marginBottom: 0 }}>
            <h2>Ekspor data ruang keluarga</h2>
            <span className="badge accent">JSON v1 &amp; CSV</span>
          </div>
          <div className="banner warn" style={{ padding: '10px 12px' }}>
            <Icon name="triangle-alert" />
            <small>
              File ekspor memuat informasi keuangan keluarga yang sensitif. Token sesi, cookie, dan rahasia
              aplikasi tidak pernah ikut diekspor.
            </small>
          </div>
          {exportError ? (
            <div className="banner danger" role="alert">
              <Icon name="alert-circle" />
              <div>{exportError}</div>
            </div>
          ) : null}
          <div className="rows">
            <div className="row">
              <div className="thumb">
                <Icon name="database" />
              </div>
              <div style={{ minWidth: 0 }}>
                <b>azbudget-backup-v1.json</b>
                <small>
                  Cadangan penuh berversi (rekening, budget, revisi, pendanaan, transaksi, snapshot, tujuan, aset,
                  kewajiban, review)
                </small>
              </div>
              <button
                type="button"
                className="btn primary"
                disabled={!isOnline || exporting !== null}
                data-testid="export-json-button"
                onClick={() => void handleExport('json')}
              >
                <Icon name="download" />
                {exporting === 'json' ? 'Mengunduh...' : 'JSON'}
              </button>
            </div>
            <div className="row">
              <div className="thumb">
                <Icon name="file-text" />
              </div>
              <div style={{ minWidth: 0 }}>
                <b>azbudget-transaksi.csv</b>
                <small>Untuk olah spreadsheet — BUKAN cadangan pemulihan penuh</small>
              </div>
              <button
                type="button"
                className="btn"
                disabled={!isOnline || exporting !== null}
                data-testid="export-csv-transactions"
                onClick={() => void handleExport('csv-tx')}
              >
                <Icon name="file-down" />
                {exporting === 'csv-tx' ? 'Mengunduh...' : 'CSV Transaksi'}
              </button>
            </div>
            <div className="row">
              <div className="thumb">
                <Icon name="file-text" />
              </div>
              <div style={{ minWidth: 0 }}>
                <b>azbudget-budget.csv</b>
                <small>Ringkasan pos &amp; realisasi budget untuk spreadsheet — BUKAN cadangan penuh</small>
              </div>
              <button
                type="button"
                className="btn"
                disabled={!isOnline || exporting !== null}
                data-testid="export-csv-budget"
                onClick={() => void handleExport('csv-budget')}
              >
                <Icon name="file-down" />
                {exporting === 'csv-budget' ? 'Mengunduh...' : 'CSV Budget'}
              </button>
            </div>
          </div>
        </article>

        <article className="card pad stack" data-testid="import-card">
          <div className="sec-head" style={{ marginBottom: 0 }}>
            <h2>Impor cadangan ke ruang baru kosong</h2>
            <span className={emptyStatus?.empty ? 'badge ok' : 'badge'}>
              {emptyStatus === null ? 'Memeriksa...' : emptyStatus.empty ? 'Ruang kosong' : 'Ruang terisi'}
            </span>
          </div>
          <p className="muted" style={{ fontSize: 13 }}>
            Impor cadangan MVP dilakukan online ke ruang baru yang kosong (tidak menimpa ruang berisi data) dan
            bersifat utuh atau batal.
          </p>

          {emptyStatus && !emptyStatus.empty ? (
            <div className="banner info" data-testid="import-not-empty-notice">
              <Icon name="info" />
              <div style={{ fontSize: 13 }}>
                <b>Ruang ini sudah berisi {emptyStatus.rowCount} catatan.</b>
                <span className="muted" style={{ display: 'block' }}>
                  Untuk memulihkan cadangan JSON, buat ruang kosong baru setelah menghapus ruang ini atau dari akun
                  baru di Onboarding.
                </span>
              </div>
            </div>
          ) : null}

          <div>
            <input
              ref={importFileInputRef}
              type="file"
              accept=".json,application/json"
              aria-label="Pilih file cadangan JSON"
              data-testid="import-file-input"
              onChange={(event) => void handleImportFileSelected(event)}
              disabled={!isOnline || importBusy !== null}
              style={{ display: 'none' }}
            />
            <button
              type="button"
              className="btn"
              disabled={!isOnline || importBusy !== null}
              data-testid="import-choose-file"
              onClick={() => importFileInputRef.current?.click()}
            >
              <Icon name="upload" />
              {importBusy === 'preview' ? 'Memvalidasi...' : 'Pilih file cadangan JSON'}
            </button>
          </div>

          {importSuccess ? (
            <div className="banner ok" data-testid="import-success-banner">
              <Icon name="circle-check" />
              <div>{importSuccess}</div>
            </div>
          ) : null}

          {importError ? (
            <div className="banner danger" role="alert" data-testid="import-error-banner">
              <Icon name="ban" />
              <div>
                <b>Impor dibatalkan seluruhnya</b>
                <p className="muted" style={{ fontSize: 13 }}>
                  {importError}
                </p>
              </div>
            </div>
          ) : null}

          {importPreview ? (
            <div
              className="card stack"
              style={{ padding: 14, background: 'var(--card-2)' }}
              data-testid="import-preview-card"
            >
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                <b>Validasi lulus · Siap diterapkan</b>
                <span className="badge ok">v{importPreview.schemaVersion} schema</span>
              </div>
              <small className="mono">
                {importPreview.counts.accounts} rekening · {importPreview.counts.budgetPeriods} periode ·{' '}
                {importPreview.counts.budgetItems} pos · {importPreview.counts.financialEvents} transaksi ·{' '}
                {importPreview.counts.goals} tujuan · {importPreview.counts.assets} aset ·{' '}
                {importPreview.counts.liabilities} kewajiban
              </small>
              <div className="stack-sm">
                <small className="muted">
                  Petakan ulang identitas anggota (impor tidak otomatis mengundang akun dari file):
                </small>
                {importPreview.sourceMembers.map((source) => (
                  <div className="field" key={source.id}>
                    <label htmlFor={`remap-${source.id}`}>Anggota file &quot;{source.name}&quot;</label>
                    <select
                      id={`remap-${source.id}`}
                      className="input"
                      value={memberMapping[source.id] ?? me.user.id}
                      data-testid={`import-remap-${source.id}`}
                      onChange={(event) =>
                        setMemberMapping((current) => ({ ...current, [source.id]: event.target.value }))
                      }
                    >
                      {importPreview.targetMembers.map((target) => (
                        <option key={target.userId} value={target.userId}>
                          {target.name} ({target.email})
                        </option>
                      ))}
                    </select>
                  </div>
                ))}
              </div>
              <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end' }}>
                <button
                  type="button"
                  className="btn ghost"
                  disabled={importBusy !== null}
                  onClick={() => setImportPreview(null)}
                >
                  Batal
                </button>
                <button
                  type="button"
                  className="btn primary"
                  disabled={importBusy !== null}
                  data-testid="import-commit-button"
                  onClick={() => void handleCommitImport()}
                >
                  <Icon name="check" />
                  {importBusy === 'commit' ? 'Menerapkan...' : 'Terapkan impor utuh'}
                </button>
              </div>
            </div>
          ) : null}
        </article>
      </section>

      <Modal
        open={logoutPendingOpen}
        onClose={() => {
          if (!loggingOut) setLogoutPendingOpen(false)
        }}
        title={`Ada ${outbox.length + conflicts.length} perubahan lokal belum tersinkron`}
        actions={
          <button
            type="button"
            className="btn ghost"
            onClick={() => setLogoutPendingOpen(false)}
            disabled={loggingOut}
          >
            Batal
          </button>
        }
      >
        <div className="stack" data-testid="logout-pending-modal">
          <small className="muted">Akun: {me.user.email}</small>
          <p className="muted" style={{ fontSize: 14 }}>
            Keluar akan menghapus cache lokal agar akun berikutnya tidak melihat draf Anda. Pilih langkah untuk
            perubahan tertunda sebelum keluar:
          </p>
          {logoutPendingError ? (
            <div className="banner danger" role="alert">
              <Icon name="alert-circle" />
              <div>{logoutPendingError}</div>
            </div>
          ) : null}
          <div className="stack-sm">
            <button
              type="button"
              className="btn primary"
              disabled={loggingOut}
              data-testid="logout-sync-and-out"
              onClick={() => void handleSyncAndLogout()}
            >
              <Icon name="refresh-cw" />
              {loggingOut ? 'Menyinkronkan...' : 'Sinkronkan saat online lalu keluar'}
            </button>
            <button
              type="button"
              className="btn"
              disabled={loggingOut}
              data-testid="logout-export-pending"
              onClick={handleExportPending}
            >
              <Icon name="download" />
              Ekspor perubahan tertunda (JSON)
            </button>
            <button
              type="button"
              className="btn danger"
              disabled={loggingOut}
              data-testid="logout-discard-and-out"
              onClick={() => void handleDiscardAndLogout()}
            >
              <Icon name="trash-2" />
              Hapus perubahan lokal &amp; keluar
            </button>
          </div>
        </div>
      </Modal>

      <Modal
        open={deleteModalOpen}
        onClose={() => {
          if (!deletingSpace) setDeleteModalOpen(false)
        }}
        title={`Hapus ruang "${householdNameValue}"?`}
      >
        <form className="stack" onSubmit={(event) => void handleDeleteSpace(event)} data-testid="delete-space-modal">
          <p className="muted" style={{ fontSize: 14 }}>
            Menghapus ruang akan menonaktifkan ruang keluarga serta seluruh budget, transaksi, tujuan, dan aset
            di dalamnya untuk kedua anggota. Unduh cadangan JSON terlebih dahulu jika masih diperlukan.
          </p>
          {deleteError ? (
            <div className="banner danger" role="alert">
              <Icon name="alert-circle" />
              <div>{deleteError}</div>
            </div>
          ) : null}
          <div className="field">
            <label htmlFor="delete-space-confirm">Ketik HAPUS RUANG untuk konfirmasi</label>
            <input
              id="delete-space-confirm"
              className="input mono"
              placeholder="HAPUS RUANG"
              value={deleteConfirmText}
              data-testid="delete-space-confirm-input"
              onChange={(event) => setDeleteConfirmText(event.target.value)}
            />
          </div>
          <div className="acts" style={{ display: 'flex', gap: 8, justifyContent: 'flex-end', flexWrap: 'wrap' }}>
            <button
              type="button"
              className="btn"
              disabled={deletingSpace || exporting !== null}
              data-testid="delete-space-export-first"
              onClick={() => void handleExport('json')}
            >
              <Icon name="download" />
              Ekspor JSON dulu
            </button>
            <button
              type="button"
              className="btn ghost"
              disabled={deletingSpace}
              onClick={() => setDeleteModalOpen(false)}
            >
              Batal
            </button>
            <button
              type="submit"
              className="btn danger"
              disabled={deletingSpace || deleteConfirmText.trim().length === 0}
              data-testid="delete-space-submit"
            >
              <Icon name="trash-2" />
              {deletingSpace ? 'Menghapus...' : 'Hapus ruang permanen'}
            </button>
          </div>
        </form>
      </Modal>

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
