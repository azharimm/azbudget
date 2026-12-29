import { Link, useNavigate, useSearch } from '@tanstack/react-router'
import { useCallback, useEffect, useState, type ChangeEvent, type FormEvent } from 'react'
import { AuditTrailPanel } from '@/components/audit-panel'
import { Icon } from '@/components/icon'
import { useSession } from '@/components/providers/session-provider'
import { useSync } from '@/components/providers/sync-provider'
import { useTheme } from '@/components/providers/theme-provider'
import { useToast } from '@/components/providers/toast-provider'
import { ExportPanel, ImportPanel } from '@/components/settings/export-import-panel'
import {
  InstallAppSheet,
  LogoutConfirmSheet,
  RevokeMemberSheet,
} from '@/components/settings/settings-sheets'
import { SpreadsheetMapPanel } from '@/components/settings/spreadsheet-map-panel'
import { SyncPanel } from '@/components/settings/sync-panel'
import { SyncStatusBanners, SyncStatusChip } from '@/components/sync-status-chip'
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

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>
}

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
      return { label: 'Aktif', className: 'bdg g' }
    case 'expired':
      return { label: 'Kedaluwarsa', className: 'bdg w' }
    case 'used':
      return { label: 'Sudah dipakai', className: 'bdg' }
    default:
      return { label: 'Dicabut', className: 'bdg r' }
  }
}

const SECTION_TITLES: Record<string, string> = {
  anggota: 'Anggota',
  zona: 'Zona waktu & ruang',
  preferensi: 'Preferensi',
  ekspor: 'Ekspor & cadangan',
  impor: 'Impor cadangan',
  peta: 'Petakan spreadsheet',
  sinkron: 'Sinkronisasi',
  riwayat: 'Riwayat perubahan',
  privasi: 'Privasi',
  sesi: 'Sesi perangkat',
  'hapus-ruang': 'Hapus ruang keluarga',
  'hapus-akun': 'Hapus akun pribadi',
}

export function SettingsPage() {
  const { section } = useSearch({ from: '/pengaturan' })
  const { me, refresh, signOut } = useSession()
  const { preference: themePreference, setPreference: setThemePreference } = useTheme()
  const {
    isOnline,
    syncStatus,
    outbox,
    conflicts,
    syncNow,
    exportPendingJson,
    clearPartitionForLogout,
  } = useSync()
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

  const [logoutSheetOpen, setLogoutSheetOpen] = useState(false)
  const [loggingOut, setLoggingOut] = useState(false)
  const [logoutError, setLogoutError] = useState<string | null>(null)

  const [installSheetOpen, setInstallSheetOpen] = useState(false)
  const [deferredInstallPrompt, setDeferredInstallPrompt] = useState<BeforeInstallPromptEvent | null>(null)
  const [installedApp, setInstalledApp] = useState(false)

  const [emptyStatus, setEmptyStatus] = useState<HouseholdEmptyStatus | null>(null)
  const [exporting, setExporting] = useState<'json' | 'csv-tx' | 'csv-budget' | null>(null)
  const [exportError, setExportError] = useState<string | null>(null)

  const [importPreview, setImportPreview] = useState<ImportPreviewResponse | null>(null)
  const [memberMapping, setMemberMapping] = useState<Record<string, string>>({})
  const [importError, setImportError] = useState<string | null>(null)
  const [importBusy, setImportBusy] = useState<'preview' | 'commit' | null>(null)
  const [importSuccess, setImportSuccess] = useState<string | null>(null)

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

  useEffect(() => {
    const onBeforeInstall = (event: Event) => {
      event.preventDefault()
      setDeferredInstallPrompt(event as BeforeInstallPromptEvent)
    }
    window.addEventListener('beforeinstallprompt', onBeforeInstall)
    return () => window.removeEventListener('beforeinstallprompt', onBeforeInstall)
  }, [])

  if (!me) return null

  const formatZone = me.membership?.household.timezone ?? timezone
  const pendingCount = outbox.length + conflicts.length
  const partner = members.find((m) => m.userId !== me.user.id) ?? null
  const timezoneOptions = TIMEZONE_OPTIONS.some((option) => option.value === timezone)
    ? TIMEZONE_OPTIONS
    : [...TIMEZONE_OPTIONS, { value: timezone, label: timezone }]

  const syncSummaryText = (() => {
    if (conflicts.length > 0) return `${conflicts.length} konflik perlu ditinjau`
    if (!isOnline) return outbox.length > 0 ? `Offline · ${outbox.length} antrean` : 'Offline'
    if (syncStatus === 'error') return 'Sinkron gagal'
    if (outbox.length > 0) return `${outbox.length} menunggu sinkron`
    return 'Tersinkron'
  })()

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
    toast.show(
      ok ? 'Tautan undangan disalin' : 'Gagal menyalin tautan. Salin manual dari kolom tautan.',
      ok ? 'copy' : 'alert-circle',
    )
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

  async function handleSyncAndLogout() {
    if (loggingOut) return
    setLogoutError(null)
    if (!isOnline) {
      setLogoutError('Perangkat sedang offline. Ekspor perubahan tertunda terlebih dahulu atau tunggu koneksi.')
      return
    }
    setLoggingOut(true)
    try {
      const summary = await syncNow()
      if (summary.conflictCount > 0 || summary.rejectedCount > 0 || !summary.ok) {
        setLogoutError(
          summary.conflictCount > 0
            ? 'Ada konflik dua perangkat yang perlu diselesaikan dulu sebelum keluar, atau ekspor draf terlebih dahulu.'
            : 'Sebagian antrean belum berhasil disinkronkan. Ekspor perubahan tertunda sebelum keluar.',
        )
        setLoggingOut(false)
        return
      }
      setLogoutSheetOpen(false)
      await signOut()
      await navigate({ to: '/', replace: true })
    } catch (error) {
      setLogoutError(errorMessage(error))
      setLoggingOut(false)
    }
  }

  function handleExportPending() {
    const json = exportPendingJson()
    triggerBrowserDownload('azbudget-pending-drafts.json', json, 'application/json;charset=utf-8')
    toast.show('Perubahan tertunda diekspor (JSON)', 'download')
  }

  async function handleInstallApp() {
    if (deferredInstallPrompt) {
      await deferredInstallPrompt.prompt()
      const choice = await deferredInstallPrompt.userChoice
      if (choice.outcome === 'accepted') {
        setInstalledApp(true)
        setDeferredInstallPrompt(null)
      }
      return
    }
    setInstallSheetOpen(false)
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
        error?: { code?: string; message?: string }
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
      setImportError(`${errorMessage(error)} Ruang tujuan tetap utuh tanpa data separuh.`)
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
      toast.show('Ruang keluarga dihapus', 'trash-2')
      await refresh()
      await navigate({ to: '/onboarding', replace: true })
    } catch (error) {
      setDeleteError(errorMessage(error))
      setDeletingSpace(false)
    }
  }

  const activeTitle = section ? (SECTION_TITLES[section] ?? 'Pengaturan') : null

  return (
    <div className="col" data-testid="settings-page">
      {activeTitle ? (
        <div className="hrow">
          <Link className="btn ghost sm3" to="/pengaturan" search={{}}>
            <Icon name="arrow-left" size="s" />
            Pengaturan
          </Link>
          <span className="grow b">{activeTitle}</span>
          <SyncStatusChip timezone={formatZone} testId="settings-sync-chip" />
        </div>
      ) : (
        <div className="hrow">
          <span className="lbl">Pengaturan &amp; Data</span>
          <SyncStatusChip timezone={formatZone} testId="settings-sync-chip" />
        </div>
      )}

      <SyncStatusBanners timezone={formatZone} />

      {!section ? (
        <>
          <div className="card flush">
            <div className="row">
              <span className="av" aria-hidden="true">
                {initialsOf(userName)}
              </span>
              <div className="grow">
                <div className="rt">{userName}</div>
                <div className="rs">
                  {userEmail} · {householdNameValue}
                </div>
              </div>
              <Link className="btn sec2 sm3" to="/pengaturan" search={{ section: 'preferensi' }}>
                Ubah
              </Link>
            </div>
          </div>

          <div className="sec">
            <h2>Ruang keluarga</h2>
          </div>
          <div className="card flush">
            <Link className="row" to="/pengaturan" search={{ section: 'anggota' }} data-testid="nav-anggota">
              <span className="tile g">
                <Icon name="users" />
              </span>
              <div className="grow">
                <div className="rt">Anggota</div>
                <div className="rs">{members.length} dari 2 anggota</div>
              </div>
              <Icon name="chevron-right" size="s" className="chev" />
            </Link>
            <Link className="row" to="/pengaturan" search={{ section: 'zona' }} data-testid="nav-zona">
              <span className="tile g">
                <Icon name="globe" />
              </span>
              <div className="grow">
                <div className="rt">Zona waktu &amp; ruang</div>
                <div className="rs">{householdTimezoneValue}</div>
              </div>
              <Icon name="chevron-right" size="s" className="chev" />
            </Link>
            <Link className="row" to="/pengaturan" search={{ section: 'preferensi' }} data-testid="nav-preferensi">
              <span className="tile g">
                <Icon name="sun-moon" />
              </span>
              <div className="grow">
                <div className="rt">Preferensi</div>
                <div className="rs">Tema dan bahasa</div>
              </div>
              <Icon name="chevron-right" size="s" className="chev" />
            </Link>
          </div>

          <div className="sec">
            <h2>Data</h2>
          </div>
          <div className="card flush">
            <Link className="row" to="/pengaturan" search={{ section: 'ekspor' }} data-testid="nav-ekspor">
              <span className="tile a">
                <Icon name="download" />
              </span>
              <div className="grow">
                <div className="rt">Ekspor &amp; cadangan</div>
                <div className="rs">JSON atau CSV</div>
              </div>
              <Icon name="chevron-right" size="s" className="chev" />
            </Link>
            <Link className="row" to="/pengaturan" search={{ section: 'impor' }} data-testid="nav-impor">
              <span className="tile a">
                <Icon name="upload" />
              </span>
              <div className="grow">
                <div className="rt">Impor cadangan</div>
                <div className="rs">Ke ruang baru yang kosong</div>
              </div>
              <Icon name="chevron-right" size="s" className="chev" />
            </Link>
            <Link className="row" to="/pengaturan" search={{ section: 'peta' }} data-testid="nav-peta">
              <span className="tile a">
                <Icon name="table" />
              </span>
              <div className="grow">
                <div className="rt">Pindah dari spreadsheet</div>
                <div className="rs">Pemetaan manual awal</div>
              </div>
              <Icon name="chevron-right" size="s" className="chev" />
            </Link>
            <Link className="row" to="/pengaturan" search={{ section: 'riwayat' }} data-testid="nav-riwayat">
              <span className="tile a">
                <Icon name="history" />
              </span>
              <div className="grow">
                <div className="rt">Riwayat perubahan</div>
              </div>
              <Icon name="chevron-right" size="s" className="chev" />
            </Link>
            <Link className="row" to="/pengaturan" search={{ section: 'sinkron' }} data-testid="nav-sinkron">
              <span className="tile a">
                <Icon name="refresh-cw" />
              </span>
              <div className="grow">
                <div className="rt">Sinkronisasi</div>
                <div className="rs">{syncSummaryText}</div>
              </div>
              <Icon name="chevron-right" size="s" className="chev" />
            </Link>
          </div>

          <div className="sec">
            <h2>Keamanan</h2>
          </div>
          <div className="card flush">
            <Link className="row" to="/pengaturan" search={{ section: 'privasi' }} data-testid="nav-privasi">
              <span className="tile i">
                <Icon name="shield-check" />
              </span>
              <div className="grow">
                <div className="rt">Privasi</div>
              </div>
              <Icon name="chevron-right" size="s" className="chev" />
            </Link>
            <Link className="row" to="/pengaturan" search={{ section: 'sesi' }} data-testid="nav-sesi">
              <span className="tile i">
                <Icon name="monitor" />
              </span>
              <div className="grow">
                <div className="rt">Sesi perangkat</div>
              </div>
              <Icon name="chevron-right" size="s" className="chev" />
            </Link>
            <button
              type="button"
              className="row"
              style={{ width: '100%', textAlign: 'left', background: 'none', border: 0, cursor: 'pointer' }}
              onClick={() => setInstallSheetOpen(true)}
              data-testid="nav-pasang"
            >
              <span className="tile i">
                <Icon name="smartphone" />
              </span>
              <div className="grow">
                <div className="rt">Pasang aplikasi</div>
              </div>
              <Icon name="chevron-right" size="s" className="chev" />
            </button>
          </div>

          <div className="sec">
            <h2>Akun</h2>
          </div>
          <div className="card flush">
            <button
              type="button"
              className="row"
              style={{ width: '100%', textAlign: 'left', background: 'none', border: 0, cursor: 'pointer' }}
              onClick={() => {
                setLogoutError(null)
                setLogoutSheetOpen(true)
              }}
              data-testid="signout-button"
            >
              <span className="tile">
                <Icon name="log-out" />
              </span>
              <div className="grow">
                <div className="rt">Keluar</div>
              </div>
              <Icon name="chevron-right" size="s" className="chev" />
            </button>
            <Link className="row" to="/pengaturan" search={{ section: 'hapus-akun' }} data-testid="nav-hapus-akun">
              <span className="tile r">
                <Icon name="user-x" />
              </span>
              <div className="grow">
                <div className="rt">
                  <span className="neg">Hapus akun pribadi</span>
                </div>
              </div>
              <Icon name="chevron-right" size="s" className="chev" />
            </Link>
            {isOwner ? (
              <Link
                className="row"
                to="/pengaturan"
                search={{ section: 'hapus-ruang' }}
                data-testid="delete-space-open"
              >
                <span className="tile r">
                  <Icon name="trash-2" />
                </span>
                <div className="grow">
                  <div className="rt">
                    <span className="neg">Hapus ruang keluarga</span>
                  </div>
                </div>
                <Icon name="chevron-right" size="s" className="chev" />
              </Link>
            ) : null}
          </div>
        </>
      ) : null}

      {section === 'anggota' ? (
        <div className="col" data-testid="members-card">
          {membersError ? (
            <div className="ban r" role="alert">
              <Icon name="alert-circle" />
              <div className="grow">{membersError}</div>
            </div>
          ) : null}

          <div className="card flush">
            {members.map((member, index) => {
              const isSelf = member.userId === me.user.id
              return (
                <div className="row" key={member.userId} data-testid="member-row">
                  <span className={index === 0 ? 'av' : 'av a'} aria-hidden="true">
                    {initialsOf(member.name)}
                  </span>
                  <div className="grow">
                    <div className="rt">
                      {member.name}
                      {isSelf ? ' (kamu)' : ''}
                    </div>
                    <div className="rs">
                      {member.email} · {memberRoleLabel(member.role)}
                    </div>
                  </div>
                  <div className="rr">
                    <span className="bdg g">Aktif</span>
                  </div>
                </div>
              )
            })}
          </div>

          <p className="note">
            <Icon name="info" size="s" />
            <span>
              {members.length} dari 2 anggota. Keduanya bisa mengelola budget dan catatan. Pembuat ruang mengelola
              undangan.
            </span>
          </p>

          {isOwner && partner ? (
            <button
              type="button"
              className="btn danger2"
              disabled={removing}
              data-testid={`remove-member-${partner.userId}`}
              onClick={() => setMemberToRemove(partner)}
            >
              Cabut akses {partner.name}
            </button>
          ) : null}

          {isOwner ? (
            <div className="card" data-testid="invitations-card">
              <div className="hrow">
                <h2>Undangan pasangan</h2>
                <span className="bdg a">1x pakai · 48 jam</span>
              </div>
              {members.length >= 2 ? (
                <p className="sm muted">Undangan tidak tersedia karena ruang sudah penuh.</p>
              ) : (
                <form className="col" style={{ gap: 12 }} onSubmit={(event) => void handleCreateInvite(event)}>
                  {inviteError ? (
                    <div className="ban r" role="alert">
                      <Icon name="alert-circle" />
                      <div className="grow">{inviteError}</div>
                    </div>
                  ) : null}
                  <div className="f">
                    <label className="fl" htmlFor="invite-email">
                      Email pasangan (opsional)
                    </label>
                    <input
                      id="invite-email"
                      className="in"
                      type="email"
                      inputMode="email"
                      placeholder="pasangan@contoh.com"
                      value={inviteEmail}
                      onChange={(event) => setInviteEmail(event.target.value)}
                      autoComplete="off"
                      data-testid="invite-email"
                    />
                    <span className="xs muted">
                      Bila diisi, hanya akun Google dengan email ini yang bisa menerima.
                    </span>
                  </div>
                  <button type="submit" className="btn" disabled={creatingInvite} data-testid="create-invite">
                    <Icon name="user-plus" />
                    {creatingInvite ? 'Membuat...' : 'Buat tautan undangan'}
                  </button>
                </form>
              )}

              {latestInvite ? (
                <div className="card tint" data-testid="latest-invite">
                  <span className="xs muted">Tautan undangan baru (hanya tampil sekarang)</span>
                  <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                    <input
                      className="in num"
                      style={{ flex: 1, minWidth: 180 }}
                      readOnly
                      value={latestInvite.url}
                      aria-label="Tautan undangan"
                      data-testid="latest-invite-url"
                    />
                    <button
                      type="button"
                      className="btn sec2"
                      onClick={() => void handleCopyInvite(latestInvite.url)}
                    >
                      <Icon name="copy" />
                      Salin
                    </button>
                  </div>
                  <span className="xs muted">
                    Berlaku sampai {formatDateTime(latestInvite.expiresAt, formatZone)}.
                  </span>
                </div>
              ) : null}

              {invitesLoading ? (
                <p className="sm muted">Memuat undangan...</p>
              ) : invitations.length > 0 ? (
                <div className="card flush">
                  {invitations.map((invitation) => {
                    const meta = invitationStatusMeta(invitation.status)
                    return (
                      <div
                        className="row"
                        key={invitation.id}
                        data-testid="invitation-row"
                        data-status={invitation.status}
                      >
                        <span className="tile">
                          <Icon name={invitation.email ? 'users' : 'link'} />
                        </span>
                        <div className="grow">
                          <div className="rt">{invitation.email ?? 'Tautan terbuka'}</div>
                          <div className="rs">
                            Dibuat {formatDateTime(invitation.createdAt, formatZone)} · kedaluwarsa{' '}
                            {formatDateTime(invitation.expiresAt, formatZone)}
                          </div>
                        </div>
                        <div className="rr">
                          <span className={meta.className}>{meta.label}</span>
                          {invitation.status === 'active' ? (
                            <button
                              type="button"
                              className="btn ghost sm3"
                              onClick={() => void handleRevokeInvite(invitation.id)}
                              disabled={revokingId === invitation.id}
                              data-testid={`revoke-invite-${invitation.id}`}
                            >
                              {revokingId === invitation.id ? 'Mencabut...' : 'Cabut'}
                            </button>
                          ) : null}
                        </div>
                      </div>
                    )
                  })}
                </div>
              ) : null}
            </div>
          ) : null}
        </div>
      ) : null}

      {section === 'zona' ? (
        <form className="col" onSubmit={(event) => void handleHouseholdSave(event)}>
          {!isOwner ? (
            <div className="ban n" role="status">
              <Icon name="info" />
              <div className="grow">
                Hanya pembuat ruang yang dapat mengubah nama dan zona waktu ruang keluarga.
              </div>
            </div>
          ) : null}
          {householdError ? (
            <div className="ban r" role="alert">
              <Icon name="alert-circle" />
              <div className="grow">{householdError}</div>
            </div>
          ) : null}
          <div className="f">
            <label className="fl" htmlFor="set-household-name">
              Nama ruang keluarga
            </label>
            <input
              id="set-household-name"
              className="in"
              value={householdName}
              onChange={(event) => setHouseholdName(event.target.value)}
              maxLength={80}
              disabled={!isOwner}
            />
          </div>
          <div className="f">
            <label className="fl" htmlFor="set-household-tz">
              Zona waktu
            </label>
            <select
              id="set-household-tz"
              className="in"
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
          <div className="f">
            <span className="fl">Mata uang</span>
            <div className="in dis" aria-disabled="true">
              <span className="grow">Rupiah (IDR)</span>
              <Icon name="lock" size="s" />
            </div>
          </div>
          <p className="note">
            <Icon name="info" size="s" />
            <span>Periode bulanan mengikuti bulan kalender di zona waktu ini.</span>
          </p>
          {isOwner ? (
            <button type="submit" className="btn" disabled={householdSaving} data-testid="save-household">
              <Icon name="check" />
              {householdSaving ? 'Menyimpan...' : 'Simpan'}
            </button>
          ) : null}
        </form>
      ) : null}

      {section === 'preferensi' ? (
        <div className="col">
          <div className="f">
            <span className="fl">Tema</span>
            <div className="seg2" role="group" aria-label="Tema">
              {(
                [
                  ['light', 'Terang'],
                  ['dark', 'Gelap'],
                  ['system', 'Sistem'],
                ] as const
              ).map(([value, label]) => (
                <button
                  key={value}
                  type="button"
                  aria-pressed={themePreference === value}
                  data-set-theme={value}
                  data-testid={`theme-option-${value}`}
                  onClick={() => setThemePreference(value)}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>

          <div className="f">
            <span className="fl">Bahasa</span>
            <div className="in dis" aria-disabled="true">
              <Icon name="globe" size="s" />
              <span className="grow">Bahasa Indonesia</span>
              <Icon name="lock" size="s" />
            </div>
          </div>

          <form className="card" onSubmit={(event) => void handleProfileSave(event)}>
            <h2>Profil pribadi</h2>
            {profileError ? (
              <div className="ban r" role="alert">
                <Icon name="alert-circle" />
                <div className="grow">{profileError}</div>
              </div>
            ) : null}
            <div className="f">
              <label className="fl" htmlFor="set-profile-name">
                Nama tampilan
              </label>
              <input
                id="set-profile-name"
                className="in"
                value={profileName}
                onChange={(event) => setProfileName(event.target.value)}
                maxLength={80}
              />
            </div>
            <button type="submit" className="btn sec2" disabled={profileSaving} data-testid="save-profile">
              <Icon name="check" />
              {profileSaving ? 'Menyimpan...' : 'Simpan nama'}
            </button>
          </form>
        </div>
      ) : null}

      {section === 'ekspor' ? (
        <ExportPanel
          isOnline={isOnline}
          exporting={exporting}
          exportError={exportError}
          onExport={handleExport}
        />
      ) : null}

      {section === 'impor' ? (
        <ImportPanel
          isOnline={isOnline}
          emptyStatus={emptyStatus}
          importPreview={importPreview}
          memberMapping={memberMapping}
          currentUserId={me.user.id}
          importBusy={importBusy}
          importError={importError}
          importSuccess={importSuccess}
          onFileSelected={handleImportFileSelected}
          onChangeMapping={(sourceId, targetUserId) =>
            setMemberMapping((current) => ({ ...current, [sourceId]: targetUserId }))
          }
          onCancelPreview={() => setImportPreview(null)}
          onCommit={handleCommitImport}
        />
      ) : null}

      {section === 'peta' ? <SpreadsheetMapPanel /> : null}
      {section === 'sinkron' ? <SyncPanel timezone={formatZone} /> : null}
      {section === 'riwayat' ? <AuditTrailPanel /> : null}

      {section === 'privasi' ? (
        <div className="col">
          <div className="card">
            <h2>Siapa yang melihat data</h2>
            <ul className="bul">
              <li>
                <Icon name="check" size="s" />
                <span>Semua data ruang keluarga terlihat oleh kedua anggota.</span>
              </li>
              <li>
                <Icon name="check" size="s" />
                <span>Tidak ada tautan publik ke ringkasan keuangan.</span>
              </li>
              <li>
                <Icon name="check" size="s" />
                <span>Login Google hanya untuk identitas dasar; AzBudget tidak membaca Drive atau Sheets.</span>
              </li>
            </ul>
          </div>
          <div className="card">
            <h2>Di perangkat dan file</h2>
            <ul className="bul">
              <li>
                <Icon name="check" size="s" />
                <span>Data lokal dihapus setelah kamu keluar.</span>
              </li>
              <li>
                <Icon name="check" size="s" />
                <span>File ekspor berisi informasi keuangan keluarga. Simpan di tempat aman.</span>
              </li>
            </ul>
          </div>
          <div className="card">
            <h2>Cadangan &amp; penghapusan</h2>
            <p className="sm muted">
              Cadangan JSON berversi, ekspor CSV, serta hapus ruang tersedia di Pengaturan.
            </p>
            <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
              <Link className="btn sec2 sm3" to="/pengaturan" search={{ section: 'ekspor' }}>
                Ekspor &amp; cadangan
              </Link>
              {isOwner ? (
                <Link className="btn danger2 sm3" to="/pengaturan" search={{ section: 'hapus-ruang' }}>
                  Hapus ruang
                </Link>
              ) : null}
            </div>
          </div>
        </div>
      ) : null}

      {section === 'sesi' ? (
        <div className="col">
          <div className="card flush">
            <div className="row">
              <span className="tile g">
                <Icon name="smartphone" />
              </span>
              <div className="grow">
                <div className="rt">Perangkat ini</div>
                <div className="rs">Perangkat yang sedang dipakai · {userEmail}</div>
              </div>
              <div className="rr">
                <span className="bdg g">Aktif</span>
              </div>
            </div>
          </div>
          <p className="note">
            <Icon name="info" size="s" />
            <span>Perangkat yang offline baru keluar saat tersambung kembali.</span>
          </p>
          <button
            type="button"
            className="btn danger2"
            onClick={() => {
              setLogoutError(null)
              setLogoutSheetOpen(true)
            }}
          >
            <Icon name="log-out" />
            Keluar dari perangkat ini
          </button>
        </div>
      ) : null}

      {section === 'hapus-ruang' ? (
        <form className="col" onSubmit={(event) => void handleDeleteSpace(event)} data-testid="delete-space-modal">
          <div className="ban r" role="alert">
            <Icon name="alert-circle" />
            <div className="grow">
              <b>Tindakan ini menghapus ruang untuk kedua anggota</b>
            </div>
          </div>
          <div className="card">
            <h2>Yang dihapus</h2>
            <ul className="bul">
              <li className="bad">
                <Icon name="alert-circle" size="s" />
                <span>Budget dan semua periode</span>
              </li>
              <li className="bad">
                <Icon name="alert-circle" size="s" />
                <span>Transaksi dan laporan ringkas</span>
              </li>
              <li className="bad">
                <Icon name="alert-circle" size="s" />
                <span>Rekening, tujuan, aset, dan kewajiban</span>
              </li>
              <li className="bad">
                <Icon name="alert-circle" size="s" />
                <span>Riwayat perubahan dan akses anggota</span>
              </li>
            </ul>
          </div>
          <button
            type="button"
            className="btn sec2"
            disabled={!isOnline || deletingSpace || exporting !== null}
            data-testid="delete-space-export-first"
            onClick={() => void handleExport('json')}
          >
            <Icon name="download" />
            Ekspor cadangan dulu
          </button>
          {deleteError ? (
            <div className="ban r" role="alert">
              <Icon name="alert-circle" />
              <div className="grow">{deleteError}</div>
            </div>
          ) : null}
          <div className="f">
            <label className="fl" htmlFor="delete-space-confirm">
              Ketik HAPUS RUANG untuk konfirmasi
            </label>
            <input
              id="delete-space-confirm"
              className="in num"
              placeholder="HAPUS RUANG"
              value={deleteConfirmText}
              data-testid="delete-space-confirm-input"
              onChange={(event) => setDeleteConfirmText(event.target.value)}
            />
          </div>
          <button
            type="submit"
            className="btn danger"
            disabled={!isOnline || deletingSpace || deleteConfirmText.trim().length === 0}
            data-testid="delete-space-submit"
          >
            <Icon name="trash-2" />
            {deletingSpace ? 'Menghapus...' : 'Hapus ruang permanen'}
          </button>
        </form>
      ) : null}

      {section === 'hapus-akun' ? (
        <div className="col">
          {isOwner ? (
            <div className="ban w" role="status">
              <Icon name="triangle-alert" />
              <div className="grow">
                <b>Selesaikan kepemilikan ruang dulu</b>
                <p>
                  Kamu pembuat {householdNameValue}. Menghapus akun pribadi tidak otomatis menghapus data bersama.
                </p>
              </div>
            </div>
          ) : null}
          <div className="card flush">
            <Link className="row" to="/pengaturan" search={{ section: 'anggota' }}>
              <span className="tile">
                <Icon name="users" />
              </span>
              <div className="grow">
                <div className="rt">Kelola anggota ruang</div>
              </div>
              <Icon name="chevron-right" size="s" className="chev" />
            </Link>
            {isOwner ? (
              <Link className="row" to="/pengaturan" search={{ section: 'hapus-ruang' }}>
                <span className="tile r">
                  <Icon name="trash-2" />
                </span>
                <div className="grow">
                  <div className="rt">Hapus ruang keluarga</div>
                  <div className="rs">Tindakan terpisah</div>
                </div>
                <Icon name="chevron-right" size="s" className="chev" />
              </Link>
            ) : null}
          </div>
          <button
            type="button"
            className="btn danger2"
            onClick={() => {
              setLogoutError(null)
              setLogoutSheetOpen(true)
            }}
          >
            <Icon name="log-out" />
            Keluar dari akun ini
          </button>
        </div>
      ) : null}

      <LogoutConfirmSheet
        open={logoutSheetOpen}
        onClose={() => setLogoutSheetOpen(false)}
        userEmail={userEmail}
        pendingCount={pendingCount}
        loggingOut={loggingOut}
        error={logoutError}
        onSimpleSignOut={performSignOut}
        onSyncAndOut={handleSyncAndLogout}
        onExportPending={handleExportPending}
        onDiscardAndOut={performSignOut}
      />

      <InstallAppSheet
        open={installSheetOpen}
        onClose={() => {
          setInstallSheetOpen(false)
          setInstalledApp(false)
        }}
        canPromptInstall={deferredInstallPrompt !== null}
        installed={installedApp}
        onInstall={handleInstallApp}
      />

      <RevokeMemberSheet
        member={memberToRemove}
        removing={removing}
        onClose={() => setMemberToRemove(null)}
        onConfirm={handleConfirmRemove}
      />
    </div>
  )
}
