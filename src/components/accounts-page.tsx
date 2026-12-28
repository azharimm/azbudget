import { Link } from '@tanstack/react-router'
import { useCallback, useEffect, useState, type CSSProperties, type FormEvent } from 'react'
import { EntityAuditModal } from '@/components/audit-panel'
import { Icon } from '@/components/icon'
import {
  ACCOUNT_TYPE_ICON,
  ACCOUNT_TYPE_LABEL,
} from '@/components/phase3-labels'
import { useLocale } from '@/components/providers/locale-provider'
import { useSession } from '@/components/providers/session-provider'
import { useSync } from '@/components/providers/sync-provider'
import { useToast } from '@/components/providers/toast-provider'
import { SyncStatusBanners, SyncStatusChip } from '@/components/sync-status-chip'
import { Modal } from '@/components/ui/modal'
import { apiFetch, ApiClientError, errorMessage } from '@/lib/api'
import { formatDateShort } from '@/lib/format-date'
import { formatRupiah, formatRupiahSigned, parseRupiah } from '@/shared/format'
import {
  freshPhase4OperationId,
  type AccountArchiveResult,
  type AccountMutationResult,
  type AccountReconcilePreview,
  type AccountReconcileResult,
  type AccountView,
  type AccountsWorkspace,
  type AssetView,
  type LiabilityView,
  type ManualAssetResult,
  type ManualLiabilityResult,
  type LiabilitySnapshotResult,
} from '@/shared/phase4'
import type { BudgetWorkspace } from '@/shared/phase3'

const SMALL_BTN_STYLE: CSSProperties = { minHeight: 32, padding: '0 10px', fontSize: 12 }
const ACCOUNT_TYPES = ['bank', 'ewallet', 'cash', 'pocket'] as const

type AccountsModal =
  | { kind: 'account'; account: AccountView | null }
  | { kind: 'check'; accountId: string | null }
  | { kind: 'wealth' }
  | { kind: 'valuation'; asset: AssetView }
  | { kind: 'snapshot'; liability: LiabilityView }
  | { kind: 'pay'; liability: LiabilityView }
  | { kind: 'history'; asset?: AssetView; liability?: LiabilityView }
  | { kind: 'audit'; entityType: string; entityId: string; title: string }
  | null

interface ArchiveBlockedState {
  account: AccountView
  reason: string
  balance: number
  activeAllocatedAmount: number
  goalNames: string[]
}

interface OwnerOption {
  userId: string
  name: string
}

function ownerLabel(account: { ownerUserId: string | null; ownerName: string }, meId?: string): string {
  if (!account.ownerUserId) return 'Bersama'
  if (account.ownerUserId === meId) return `${account.ownerName} (Anda)`
  return account.ownerName
}

export function AccountsPage() {
  const { t } = useLocale()
  const { me } = useSession()
  const { show } = useToast()
  const { isOnline, saveSnapshot, loadSnapshot, snapshotsTick, markOfflineFromNetworkError } = useSync()
  const [workspace, setWorkspace] = useState<AccountsWorkspace | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [tick, setTick] = useState(0)
  const [modal, setModal] = useState<AccountsModal>(null)
  const [archiveBlocked, setArchiveBlocked] = useState<ArchiveBlockedState | null>(null)
  const [archivingId, setArchivingId] = useState<string | null>(null)

  const refresh = useCallback(() => setTick((value) => value + 1), [])

  useEffect(() => {
    let active = true
    apiFetch<AccountsWorkspace>('/api/accounts')
      .then((data) => {
        if (!active) return
        setWorkspace(data)
        void saveSnapshot('accounts', data)
        setError(null)
        setLoading(false)
      })
      .catch(async (err: unknown) => {
        if (!active) return
        if (!(err instanceof ApiClientError)) {
          markOfflineFromNetworkError()
          const cached = await loadSnapshot('accounts')
          if (cached && active) {
            setWorkspace(cached.data)
            setError(null)
            setLoading(false)
            return
          }
        }
        setError(errorMessage(err))
        setLoading(false)
      })
    return () => {
      active = false
    }
  }, [loadSnapshot, markOfflineFromNetworkError, saveSnapshot, snapshotsTick, tick])

  function retryLoad() {
    setLoading(true)
    setError(null)
    refresh()
  }

  async function handleArchive(account: AccountView) {
    setArchivingId(account.id)
    try {
      await apiFetch<AccountArchiveResult>(`/api/accounts/${account.id}/archive`, {
        method: 'POST',
        body: {
          operationId: freshPhase4OperationId('archive'),
          baseRevision: account.revision,
        },
      })
      show(`${account.name} diarsipkan. Histori tetap tersimpan.`, 'archive')
      refresh()
    } catch (err) {
      if (err instanceof ApiClientError && err.code === 'CONFLICT' && typeof err.details.reason === 'string') {
        const rawGoals = Array.isArray(err.details.goals) ? err.details.goals : []
        const goalNames = rawGoals
          .map((entry) =>
            entry && typeof entry === 'object' && 'goalName' in entry
              ? String((entry as { goalName?: unknown }).goalName ?? '')
              : '',
          )
          .filter((name) => name.length > 0)
        setArchiveBlocked({
          account,
          reason: err.details.reason,
          balance: typeof err.details.balance === 'number' ? err.details.balance : account.cachedBalance,
          activeAllocatedAmount:
            typeof err.details.activeAllocatedAmount === 'number'
              ? err.details.activeAllocatedAmount
              : account.activeAllocatedAmount,
          goalNames,
        })
      } else {
        show(errorMessage(err), 'alert-circle')
      }
    } finally {
      setArchivingId(null)
    }
  }

  if (loading && !workspace) {
    return (
      <div data-testid="accounts-loading">
        <div className="topbar">
          <div>
            <h1>{t('Accounts, Assets & Liabilities', 'Rekening, Aset & Kewajiban')}</h1>
            <p className="topbar-sub">
              {t(
                'Manual values with inspection dates. Accounts are counted once; goal allocations never add extra assets.',
                'Nilai manual dengan tanggal pemeriksaan. Rekening masuk total aset sekali; dana tujuan tidak dijumlahkan lagi.',
              )}
            </p>
          </div>
        </div>
        <div className="card pad stack">
          <div className="sk" style={{ height: 18, width: '38%' }} />
          <div className="sk" style={{ height: 14, width: '70%' }} />
          <p className="muted">{t('Loading accounts...', 'Memuat rekening...')}</p>
        </div>
      </div>
    )
  }

  if (!workspace) {
    return (
      <div data-testid="accounts-error">
        <div className="topbar">
          <div>
            <h1>{t('Accounts, Assets & Liabilities', 'Rekening, Aset & Kewajiban')}</h1>
          </div>
        </div>
        <div className="card pad stack">
          <div className="banner danger" role="alert">
            <Icon name="alert-circle" />
            <div>{error ?? t('Accounts could not be loaded.', 'Rekening belum bisa dimuat.')}</div>
          </div>
          <div>
            <button type="button" className="btn" onClick={retryLoad}>
              <Icon name="refresh-cw" />
              {t('Try again', 'Coba lagi')}
            </button>
          </div>
        </div>
      </div>
    )
  }

  const activeAccounts = workspace.accounts.filter((account) => account.status === 'active')
  const archivedAccounts = workspace.accounts.filter((account) => account.status === 'archived')
  const activeAssets = workspace.assets.filter((asset) => asset.status === 'active')
  const activeLiabilities = workspace.liabilities.filter((liability) => liability.status === 'active')
  const allocatedTotal = activeAccounts.reduce((sum, account) => sum + account.activeAllocatedAmount, 0)
  const completeness = workspace.netWorth.completeness
  const uncheckedNames = completeness.uncheckedAccountNames
  const ownerOptions: OwnerOption[] = workspace.members.map((member) => ({
    userId: member.userId,
    name: member.name,
  }))
  const latestValuationOn = completeness.latestValuationOn
  const latestLiabilityUpdateOn = completeness.latestLiabilityUpdateOn

  return (
    <div data-testid="accounts-page">
      <div className="topbar">
        <div>
          <h1>{t('Accounts, Assets & Liabilities', 'Rekening, Aset & Kewajiban')}</h1>
          <p className="topbar-sub">
            {t(
              'Manual values with inspection dates. Accounts are counted once; goal allocations never add extra assets.',
              'Nilai manual dengan tanggal pemeriksaan. Rekening masuk total aset sekali; dana tujuan tidak dijumlahkan lagi.',
            )}
          </p>
        </div>
        <div className="topbar-acts">
          <SyncStatusChip timezone={workspace.household.timezone} testId="accounts-sync-chip" />
          <button
            type="button"
            className="btn"
            data-testid="accounts-open-check"
            disabled={!isOnline || activeAccounts.length === 0}
            onClick={() => setModal({ kind: 'check', accountId: activeAccounts[0]?.id ?? null })}
          >
            <Icon name="check-square" />
            {t('Check balance', 'Periksa saldo')}
          </button>
          <button
            type="button"
            className="btn primary"
            data-testid="accounts-open-wealth"
            disabled={!isOnline}
            onClick={() => setModal({ kind: 'wealth' })}
          >
            <Icon name="plus" />
            {t('Asset / Liability', 'Tambah aset / kewajiban')}
          </button>
        </div>
      </div>

      <div className="stack" style={{ marginBottom: 'var(--s4)' }}>
        <SyncStatusBanners timezone={workspace.household.timezone} />
        {!isOnline ? (
          <div className="banner info" data-testid="accounts-offline-lock">
            <Icon name="lock" />
            <div>
              <b>Perubahan rekening, aset, dan kewajiban hanya tersedia saat online.</b>
              <span className="muted" style={{ display: 'block', fontSize: 13 }}>
                Anda tetap bisa membaca saldo terakhir, alokasi tujuan, dan daftar aset dari cache lokal.
              </span>
            </div>
          </div>
        ) : null}
      </div>

      {!completeness.complete ? (
        <div
          className="banner warn"
          data-testid="accounts-completeness-banner"
          style={{ marginBottom: 'var(--s4)' }}
        >
          <Icon name="info" />
          <div>
            <b>
              Catatan kelengkapan: {completeness.uncheckedAccountIds.length} rekening belum diperiksa
              {latestValuationOn ? ` · Penilaian aset per ${formatDateShort(latestValuationOn)}` : ''}
            </b>
            <span className="muted" style={{ fontSize: 13 }}>
              {uncheckedNames.length > 0 ? `Belum dicek: ${uncheckedNames.join(', ')}. ` : ''}
              Kekayaan bersih tercatat bukan nilai pasar realtime. Sinkronisasi bank dan harga aset otomatis di
              luar MVP.
            </span>
          </div>
          <div className="acts">
            <button
              type="button"
              className="btn"
              onClick={() =>
                setModal({
                  kind: 'check',
                  accountId: completeness.uncheckedAccountIds[0] ?? activeAccounts[0]?.id ?? null,
                })
              }
            >
              {uncheckedNames[0]
                ? `Periksa ${uncheckedNames[0]}`
                : t('Check balance', 'Periksa rekening')}
            </button>
          </div>
        </div>
      ) : (
        <div className="banner ok" data-testid="accounts-complete-banner" style={{ marginBottom: 'var(--s4)' }}>
          <Icon name="circle-check" />
          <div>
            <b>Semua rekening sudah diperiksa per {formatDateShort(completeness.asOfDate)}</b>
            <span className="muted" style={{ fontSize: 13 }}>
              Kekayaan bersih tercatat bukan nilai pasar realtime. Penilaian aset dan kewajiban memakai tanggal
              manual terakhir.
            </span>
          </div>
        </div>
      )}

      <section className="cols-4" style={{ marginBottom: 'var(--s5)' }}>
        <article className="kpi" data-testid="accounts-kpi-cash">
          <span className="lbl">
            {t('Total cash accounts', 'Total rekening kas')} <Icon name="wallet" size="sm" />
          </span>
          <strong className="val">{formatRupiah(workspace.netWorth.accountsTotal)}</strong>
          <span className="sub">
            {activeAccounts.length} rekening aktif · Termasuk {formatRupiah(allocatedTotal)} bertanda tujuan
          </span>
        </article>
        <article className="kpi" data-testid="accounts-kpi-assets">
          <span className="lbl">
            {t('Manual non-cash assets', 'Aset manual nonkas')} <Icon name="trending-up" size="sm" />
          </span>
          <strong className="val">{formatRupiah(workspace.netWorth.manualAssetsTotal)}</strong>
          <span className="sub">
            Tanggal nilai: {latestValuationOn ? formatDateShort(latestValuationOn) : 'belum ada aset manual'}
          </span>
        </article>
        <article className="kpi" data-testid="accounts-kpi-liabilities">
          <span className="lbl">
            {t('Recorded liabilities', 'Kewajiban tercatat')} <Icon name="file-text" size="sm" />
          </span>
          <strong className={`val${workspace.netWorth.liabilitiesTotal > 0 ? ' neg' : ''}`}>
            {formatRupiah(-workspace.netWorth.liabilitiesTotal)}
          </strong>
          <span className="sub">
            Sisa manual · Diperbarui{' '}
            {latestLiabilityUpdateOn ? formatDateShort(latestLiabilityUpdateOn) : 'belum ada'}
          </span>
        </article>
        <article className={`kpi ${completeness.complete ? 'ok' : ''}`} data-testid="accounts-kpi-net-worth">
          <span className="lbl">
            {t('Recorded net worth', 'Kekayaan bersih tercatat')} <Icon name="sparkles" size="sm" />
          </span>
          <strong className="val">{formatRupiah(workspace.netWorth.netWorth)}</strong>
          <span className="sub" data-testid="accounts-net-worth-source">
            Per {formatDateShort(completeness.asOfDate)} ·{' '}
            {completeness.complete
              ? 'semua rekening sudah dicek'
              : `${completeness.uncheckedAccountIds.length} rekening perlu cek`}
          </span>
        </article>
      </section>

      <div className="cols-2">
        <section className="card pad stack" data-testid="accounts-list-card">
          <div className="sec-head" style={{ marginBottom: 0 }}>
            <h2>{t('Accounts & pockets', 'Rekening & dompet')}</h2>
            <span className="badge">{t('Visible to both members', 'Terlihat oleh kedua anggota')}</span>
          </div>
          {workspace.accounts.length === 0 ? (
            <p className="muted" data-testid="accounts-empty">
              Belum ada rekening. Tambahkan rekening pertama dengan saldo awal bertanggal.
            </p>
          ) : (
            <div className="rows">
              {[...activeAccounts, ...archivedAccounts].map((account) => {
                const checkText = account.lastCheckedAt
                  ? `Cek terakhir ${formatDateShort(account.lastCheckedAt)}`
                  : 'Belum pernah dicek'
                const checkBadge = account.status === 'archived' ? (
                  <span className="badge">Arsip</span>
                ) : account.needsCheck ? (
                  <span className="badge warn">Perlu cek</span>
                ) : (
                  <span className="badge ok">Dicek</span>
                )
                const warnThumb = account.needsCheck || account.shortfall > 0
                return (
                  <div
                    key={account.id}
                    className="row"
                    data-testid="account-row"
                    data-account-id={account.id}
                    style={account.status === 'archived' ? { background: 'var(--card-2)' } : undefined}
                  >
                    <div
                      className="thumb"
                      style={
                        warnThumb
                          ? { background: 'var(--warn-soft)', color: 'var(--warn)' }
                          : undefined
                      }
                    >
                      <Icon name={ACCOUNT_TYPE_ICON[account.type] ?? 'wallet'} />
                    </div>
                    <div>
                      <b>{account.name}</b>
                      <small>
                        {ACCOUNT_TYPE_LABEL[account.type] ?? account.type} ·{' '}
                        {ownerLabel(account, me?.user.id)} · {checkText}
                        {account.activeAllocatedAmount > 0
                          ? ` · ${formatRupiah(account.activeAllocatedAmount)} tujuan`
                          : ''}
                        {account.shortfall > 0 ? ` · Kurang dukung ${formatRupiah(account.shortfall)}` : ''}
                      </small>
                      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginTop: 6 }}>
                        {account.status === 'active' ? (
                          <>
                            <button
                              type="button"
                              className="btn ghost"
                              style={SMALL_BTN_STYLE}
                              data-testid={`account-edit-${account.id}`}
                              onClick={() => setModal({ kind: 'account', account })}
                            >
                              <Icon name="edit-3" size="sm" />
                              Ubah
                            </button>
                            <button
                              type="button"
                              className="btn ghost"
                              style={SMALL_BTN_STYLE}
                              data-testid={`account-check-${account.id}`}
                              onClick={() => setModal({ kind: 'check', accountId: account.id })}
                            >
                              <Icon name="check-square" size="sm" />
                              Periksa saldo
                            </button>
                            <button
                              type="button"
                              className="btn ghost"
                              style={SMALL_BTN_STYLE}
                              data-testid={`account-archive-${account.id}`}
                              disabled={archivingId === account.id}
                              onClick={() => void handleArchive(account)}
                            >
                              <Icon name="archive" size="sm" />
                              {archivingId === account.id ? 'Mengarsipkan...' : 'Arsipkan'}
                            </button>
                          </>
                        ) : null}
                        <button
                          type="button"
                          className="btn ghost"
                          style={SMALL_BTN_STYLE}
                          data-testid={`account-audit-${account.id}`}
                          onClick={() =>
                            setModal({
                              kind: 'audit',
                              entityType: 'account',
                              entityId: account.id,
                              title: account.name,
                            })
                          }
                        >
                          <Icon name="history" size="sm" />
                          Jejak
                        </button>
                      </div>
                    </div>
                    <span className="num">{formatRupiah(account.cachedBalance)}</span>
                    {checkBadge}
                  </div>
                )
              })}
            </div>
          )}
          <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
            <button
              type="button"
              className="btn"
              data-testid="accounts-add-account"
              onClick={() => setModal({ kind: 'account', account: null })}
            >
              <Icon name="plus" />
              Tambah rekening
            </button>
            <Link className="btn ghost" to="/catat">
              <Icon name="arrow-left-right" />
              {t('Transfer', 'Transfer')}
            </Link>
          </div>
        </section>

        <section className="card pad stack" data-testid="wealth-list-card">
          <div className="sec-head" style={{ marginBottom: 0 }}>
            <h2>{t('Manual assets & liabilities', 'Aset & kewajiban manual')}</h2>
            <span className="badge">{t('Valuation ≠ cash flow', 'Penilaian ≠ arus kas')}</span>
          </div>
          {activeAssets.length === 0 && activeLiabilities.length === 0 ? (
            <p className="muted" data-testid="wealth-empty">
              Belum ada aset manual atau kewajiban. Catat nilai awal bertanggal di sini tanpa mengubah kas.
            </p>
          ) : (
            <div className="rows">
              {activeAssets.map((asset) => (
                <div key={asset.id} className="row" data-testid="asset-row" data-asset-id={asset.id}>
                  <div className="thumb">
                    <Icon name="trending-up" />
                  </div>
                  <div>
                    <b>{asset.name}</b>
                    <small>
                      Aset manual · {asset.ownerName} · Dinilai{' '}
                      {asset.valuedOn ? formatDateShort(asset.valuedOn) : '-'} · {asset.valuationCount}{' '}
                      riwayat nilai · Perubahan nilai bukan pemasukan
                    </small>
                    <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginTop: 6 }}>
                      <button
                        type="button"
                        className="btn ghost"
                        style={SMALL_BTN_STYLE}
                        data-testid={`asset-valuation-${asset.id}`}
                        onClick={() => setModal({ kind: 'valuation', asset })}
                      >
                        <Icon name="edit-3" size="sm" />
                        Update nilai
                      </button>
                      <button
                        type="button"
                        className="btn ghost"
                        style={SMALL_BTN_STYLE}
                        data-testid={`asset-history-${asset.id}`}
                        onClick={() => setModal({ kind: 'history', asset })}
                      >
                        <Icon name="history" size="sm" />
                        Riwayat
                      </button>
                      <button
                        type="button"
                        className="btn ghost"
                        style={SMALL_BTN_STYLE}
                        data-testid={`asset-audit-${asset.id}`}
                        onClick={() =>
                          setModal({
                            kind: 'audit',
                            entityType: 'asset',
                            entityId: asset.id,
                            title: asset.name,
                          })
                        }
                      >
                        <Icon name="history" size="sm" />
                        Jejak
                      </button>
                    </div>
                  </div>
                  <span className="num">{formatRupiah(asset.currentValue)}</span>
                  <span className="badge">Aset</span>
                </div>
              ))}
              {activeLiabilities.map((liability) => (
                <div
                  key={liability.id}
                  className="row"
                  data-testid="liability-row"
                  data-liability-id={liability.id}
                >
                  <div
                    className="thumb"
                    style={{ background: 'var(--danger-soft)', color: 'var(--danger)' }}
                  >
                    <Icon name="file-text" />
                  </div>
                  <div>
                    <b>{liability.name}</b>
                    <small>
                      Kewajiban manual · Diperbarui{' '}
                      {liability.valuedOn ? formatDateShort(liability.valuedOn) : '-'} ·{' '}
                      {liability.snapshotCount} riwayat · Pokok kurangi kas &amp; utang; biaya jadi belanja
                    </small>
                    <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginTop: 6 }}>
                      <button
                        type="button"
                        className="btn ghost"
                        style={SMALL_BTN_STYLE}
                        data-testid={`liability-snapshot-${liability.id}`}
                        onClick={() => setModal({ kind: 'snapshot', liability })}
                      >
                        <Icon name="edit-3" size="sm" />
                        Update sisa
                      </button>
                      <button
                        type="button"
                        className="btn ghost"
                        style={SMALL_BTN_STYLE}
                        data-testid={`liability-pay-${liability.id}`}
                        onClick={() => setModal({ kind: 'pay', liability })}
                      >
                        <Icon name="arrow-right" size="sm" />
                        Bayar
                      </button>
                      <button
                        type="button"
                        className="btn ghost"
                        style={SMALL_BTN_STYLE}
                        data-testid={`liability-history-${liability.id}`}
                        onClick={() => setModal({ kind: 'history', liability })}
                      >
                        <Icon name="history" size="sm" />
                        Riwayat
                      </button>
                      <button
                        type="button"
                        className="btn ghost"
                        style={SMALL_BTN_STYLE}
                        data-testid={`liability-audit-${liability.id}`}
                        onClick={() =>
                          setModal({
                            kind: 'audit',
                            entityType: 'liability',
                            entityId: liability.id,
                            title: liability.name,
                          })
                        }
                      >
                        <Icon name="history" size="sm" />
                        Jejak
                      </button>
                    </div>
                  </div>
                  <span className="num neg">{formatRupiah(-liability.currentBalance)}</span>
                  <span className="badge danger">Kewajiban</span>
                </div>
              ))}
            </div>
          )}
          <small className="muted">
            Rekening di kiri tidak didaftarkan ulang di sini. Membeli aset Rp1.000.000 dari kas menurunkan kas
            Rp1.000.000 dan menaikkan aset nonkas Rp1.000.000 (kekayaan bersih tidak bertambah palsu).
          </small>
        </section>
      </div>

      {modal?.kind === 'account' ? (
        <AccountFormModal
          key={modal.account?.id ?? 'new'}
          account={modal.account}
          ownerOptions={ownerOptions}
          today={workspace.today}
          onClose={() => setModal(null)}
          onSaved={(message) => {
            show(message, 'circle-check')
            setModal(null)
            refresh()
          }}
        />
      ) : null}

      {modal?.kind === 'check' ? (
        <CheckBalanceModal
          key={modal.accountId ?? 'first'}
          accounts={activeAccounts}
          initialAccountId={modal.accountId}
          today={workspace.today}
          onClose={() => setModal(null)}
          onSaved={(message) => {
            show(message, 'check-square')
            setModal(null)
            refresh()
          }}
        />
      ) : null}

      {modal?.kind === 'wealth' ? (
        <WealthModal
          accounts={activeAccounts}
          ownerOptions={ownerOptions}
          today={workspace.today}
          onClose={() => setModal(null)}
          onSaved={(message) => {
            show(message, 'circle-check')
            setModal(null)
            refresh()
          }}
        />
      ) : null}

      {modal?.kind === 'valuation' ? (
        <ValuationModal
          asset={modal.asset}
          today={workspace.today}
          onClose={() => setModal(null)}
          onSaved={(message) => {
            show(message, 'trending-up')
            setModal(null)
            refresh()
          }}
        />
      ) : null}

      {modal?.kind === 'snapshot' ? (
        <LiabilitySnapshotModal
          liability={modal.liability}
          today={workspace.today}
          onClose={() => setModal(null)}
          onSaved={(message) => {
            show(message, 'file-text')
            setModal(null)
            refresh()
          }}
        />
      ) : null}

      {modal?.kind === 'pay' ? (
        <PayLiabilityModal
          liability={modal.liability}
          accounts={activeAccounts}
          today={workspace.today}
          onClose={() => setModal(null)}
          onSaved={(message) => {
            show(message, 'arrow-right')
            setModal(null)
            refresh()
          }}
        />
      ) : null}

      {modal?.kind === 'history' ? (
        <HistoryModal
          asset={modal.asset}
          liability={modal.liability}
          onClose={() => setModal(null)}
        />
      ) : null}

      {archiveBlocked ? (
        <ArchiveBlockedModal
          blocked={archiveBlocked}
          onClose={() => setArchiveBlocked(null)}
        />
      ) : null}

      {modal?.kind === 'audit' ? (
        <EntityAuditModal
          entityType={modal.entityType}
          entityId={modal.entityId}
          title={modal.title}
          onClose={() => setModal(null)}
        />
      ) : null}
    </div>
  )
}

// ---------------------------------------------------------------------------
// Account create / edit
// ---------------------------------------------------------------------------

function AccountFormModal({
  account,
  ownerOptions,
  today,
  onClose,
  onSaved,
}: {
  account: AccountView | null
  ownerOptions: OwnerOption[]
  today: string
  onClose: () => void
  onSaved: (message: string) => void
}) {
  const [name, setName] = useState(account?.name ?? '')
  const [type, setType] = useState<AccountView['type']>(account?.type ?? 'bank')
  const [ownerUserId, setOwnerUserId] = useState(account?.ownerUserId ?? '')
  const [openingBalance, setOpeningBalance] = useState('')
  const [openingDate, setOpeningDate] = useState(today)
  const [operationId, setOperationId] = useState(() => freshPhase4OperationId('account'))
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setError(null)
    if (!name.trim()) {
      setError('Nama rekening wajib diisi.')
      return
    }
    if (!account) {
      const parsed = parseRupiah(openingBalance)
      if (parsed === null || parsed < 0) {
        setError('Saldo awal harus berupa nominal Rupiah yang valid.')
        return
      }
      if (!openingDate) {
        setError('Tanggal efektif saldo awal wajib diisi.')
        return
      }
    }
    setBusy(true)
    try {
      if (account) {
        await apiFetch<AccountMutationResult>(`/api/accounts/${account.id}`, {
          method: 'PATCH',
          body: {
            name: name.trim(),
            type,
            ownerUserId: ownerUserId || null,
            baseRevision: account.revision,
            operationId,
          },
        })
        onSaved(`Rekening ${name.trim()} diperbarui.`)
      } else {
        const parsed = parseRupiah(openingBalance)
        await apiFetch<AccountMutationResult>('/api/accounts', {
          method: 'POST',
          body: {
            name: name.trim(),
            type,
            ownerUserId: ownerUserId || null,
            openingBalance: parsed,
            openingDate,
            operationId,
          },
        })
        onSaved(`Rekening ${name.trim()} ditambahkan.`)
      }
    } catch (err) {
      setError(errorMessage(err))
      setOperationId(freshPhase4OperationId('account'))
    } finally {
      setBusy(false)
    }
  }

  return (
    <Modal
      open
      onClose={onClose}
      title={account ? 'Ubah rekening' : 'Tambah rekening'}
      actions={
        <>
          <button type="button" className="btn ghost" onClick={onClose}>
            Batal
          </button>
          <button
            type="submit"
            form="account-form"
            className="btn primary"
            disabled={busy}
            data-testid="account-save"
          >
            <Icon name="check" />
            {busy ? 'Menyimpan...' : 'Simpan rekening'}
          </button>
        </>
      }
    >
      <form id="account-form" className="stack-sm" data-testid="account-form" onSubmit={(event) => void submit(event)}>
        <div className="field">
          <label htmlFor="account-name">Nama rekening</label>
          <input
            id="account-name"
            className="input"
            value={name}
            maxLength={120}
            data-testid="account-name"
            onChange={(event) => setName(event.target.value)}
          />
        </div>
        <div className="form-grid">
          <div className="field">
            <label htmlFor="account-type">Jenis rekening</label>
            <select
              id="account-type"
              className="input"
              value={type}
              data-testid="account-type"
              onChange={(event) => setType(event.target.value as AccountView['type'])}
            >
              {ACCOUNT_TYPES.map((value) => (
                <option key={value} value={value}>
                  {ACCOUNT_TYPE_LABEL[value]}
                </option>
              ))}
            </select>
          </div>
          <div className="field">
            <label htmlFor="account-owner">Pemilik</label>
            <select
              id="account-owner"
              className="input"
              value={ownerUserId}
              data-testid="account-owner"
              onChange={(event) => setOwnerUserId(event.target.value)}
            >
              <option value="">Bersama</option>
              {ownerOptions.map((option) => (
                <option key={option.userId} value={option.userId}>
                  {option.name}
                </option>
              ))}
            </select>
          </div>
        </div>
        {account ? (
          <p className="muted" style={{ fontSize: 13 }}>
            Saldo berjalan dan tanggal efektif saldo awal tidak diubah lewat form ini. Gunakan Periksa saldo
            untuk koreksi selisih.
          </p>
        ) : (
          <div className="form-grid">
            <div className="field">
              <label htmlFor="account-opening-balance">Saldo awal (Rp)</label>
              <input
                id="account-opening-balance"
                className="input mono"
                inputMode="decimal"
                placeholder="0"
                value={openingBalance}
                data-testid="account-opening-balance"
                onChange={(event) => setOpeningBalance(event.target.value)}
              />
            </div>
            <div className="field">
              <label htmlFor="account-opening-date">Tanggal efektif saldo awal</label>
              <input
                id="account-opening-date"
                type="date"
                className="input"
                value={openingDate}
                max={today}
                data-testid="account-opening-date"
                onChange={(event) => setOpeningDate(event.target.value)}
              />
            </div>
          </div>
        )}
        {!account ? (
          <small className="muted">Saldo awal bukan pemasukan dan tidak dihitung sebagai belanja.</small>
        ) : null}
        {error ? (
          <div className="banner danger" role="alert" data-testid="account-form-error">
            <Icon name="alert-circle" />
            <div>{error}</div>
          </div>
        ) : null}
      </form>
    </Modal>
  )
}

// ---------------------------------------------------------------------------
// Check / reconcile balance
// ---------------------------------------------------------------------------

function CheckBalanceModal({
  accounts,
  initialAccountId,
  today,
  onClose,
  onSaved,
}: {
  accounts: AccountView[]
  initialAccountId: string | null
  today: string
  onClose: () => void
  onSaved: (message: string) => void
}) {
  const [accountId, setAccountId] = useState(initialAccountId ?? accounts[0]?.id ?? '')
  const [actualText, setActualText] = useState('')
  const [occurredOn, setOccurredOn] = useState(today)
  const [correctionType, setCorrectionType] = useState<'adjustment' | 'missing_expense'>('adjustment')
  const [budgetItemId, setBudgetItemId] = useState('')
  const [description, setDescription] = useState('')
  const [preview, setPreview] = useState<AccountReconcilePreview | null>(null)
  const [detailItems, setDetailItems] = useState<Array<{ id: string; name: string }>>([])
  const [operationId, setOperationId] = useState(() => freshPhase4OperationId('reconcile'))
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const account = accounts.find((entry) => entry.id === accountId) ?? null
  const actualBalance = parseRupiah(actualText)
  const difference =
    account && actualBalance !== null
      ? preview &&
        preview.accountId === account.id &&
        preview.actualBalance === actualBalance
        ? preview.difference
        : actualBalance - account.cachedBalance
      : null

  useEffect(() => {
    if (!account || actualBalance === null || actualBalance < 0) return
    let active = true
    apiFetch<AccountReconcilePreview>(`/api/accounts/${account.id}/reconcile/preview`, {
      method: 'POST',
      body: { actualBalance },
    })
      .then((data) => {
        if (active) setPreview(data)
      })
      .catch(() => {
        if (active) setPreview(null)
      })
    return () => {
      active = false
    }
  }, [account, actualBalance])

  useEffect(() => {
    let active = true
    const month = occurredOn.slice(0, 7)
    if (!month) return
    apiFetch<BudgetWorkspace>(`/api/budget?month=${encodeURIComponent(month)}`)
      .then((data) => {
        if (!active) return
        setDetailItems(
          data.items
            .filter((item) => item.kind === 'expense' && item.mode === 'detail')
            .map((item) => ({ id: item.id, name: item.name })),
        )
      })
      .catch(() => {
        if (active) setDetailItems([])
      })
    return () => {
      active = false
    }
  }, [occurredOn])

  const canMissingExpense = difference !== null && difference < 0
  const effectiveType = difference === 0 ? 'check' : canMissingExpense ? correctionType : 'adjustment'

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setError(null)
    if (!account) {
      setError('Pilih rekening yang akan diperiksa.')
      return
    }
    if (actualBalance === null || actualBalance < 0) {
      setError('Saldo nyata harus berupa nominal Rupiah yang valid.')
      return
    }
    if (!occurredOn) {
      setError('Tanggal pemeriksaan wajib diisi.')
      return
    }
    if (effectiveType === 'missing_expense' && !budgetItemId) {
      setError('Pilih pos pengeluaran detail untuk pengeluaran yang terlewat.')
      return
    }
    setBusy(true)
    try {
      const result = await apiFetch<AccountReconcileResult>(`/api/accounts/${account.id}/reconcile`, {
        method: 'POST',
        body: {
          operationId,
          actualBalance,
          occurredOn,
          correctionType: effectiveType === 'check' ? undefined : effectiveType,
          budgetItemId: effectiveType === 'missing_expense' ? budgetItemId : undefined,
          description: description.trim() || undefined,
        },
      })
      onSaved(
        result.correctionType === 'check'
          ? `${account.name} sudah dicek. Saldo cocok ${formatRupiah(result.actualBalance)}.`
          : `${account.name} disesuaikan. Selisih ${formatRupiahSigned(result.difference)}.`,
      )
    } catch (err) {
      setError(errorMessage(err))
      setOperationId(freshPhase4OperationId('reconcile'))
    } finally {
      setBusy(false)
    }
  }

  return (
    <Modal
      open
      onClose={onClose}
      title="Pemeriksaan saldo rekening"
      actions={
        <>
          <button type="button" className="btn ghost" onClick={onClose}>
            Batal
          </button>
          <button
            type="submit"
            form="reconcile-form"
            className="btn primary"
            disabled={busy || !account}
            data-testid="reconcile-save"
          >
            <Icon name="check" />
            {busy ? 'Menyimpan...' : 'Simpan pemeriksaan'}
          </button>
        </>
      }
    >
      <form
        id="reconcile-form"
        className="stack-sm"
        data-testid="reconcile-form"
        onSubmit={(event) => void submit(event)}
      >
        <div className="field">
          <label htmlFor="reconcile-account">Rekening</label>
          <select
            id="reconcile-account"
            className="input"
            value={accountId}
            data-testid="reconcile-account"
            onChange={(event) => {
              setAccountId(event.target.value)
              setBudgetItemId('')
            }}
          >
            {accounts.map((entry) => (
              <option key={entry.id} value={entry.id}>
                {entry.name} ({formatRupiah(entry.cachedBalance)})
              </option>
            ))}
          </select>
          {account ? (
            <small className="muted">
              Terakhir diperiksa:{' '}
              {account.lastCheckedAt ? formatDateShort(account.lastCheckedAt) : 'belum pernah'}
            </small>
          ) : null}
        </div>
        <div className="compare">
          <div className="compare-box">
            <small className="muted">Saldo tercatat</small>
            <strong className="num" style={{ fontSize: 18 }}>
              {account ? formatRupiah(account.cachedBalance) : '-'}
            </strong>
          </div>
          <div className="compare-box mine">
            <label htmlFor="reconcile-actual" style={{ fontSize: 12, fontWeight: 700 }}>
              Saldo nyata sekarang (Rp)
            </label>
            <input
              id="reconcile-actual"
              className="input mono"
              inputMode="decimal"
              placeholder="0"
              value={actualText}
              data-testid="reconcile-actual"
              onChange={(event) => setActualText(event.target.value)}
            />
          </div>
        </div>
        <div className="field">
          <label htmlFor="reconcile-date">Tanggal pemeriksaan</label>
          <input
            id="reconcile-date"
            type="date"
            className="input"
            value={occurredOn}
            max={today}
            data-testid="reconcile-date"
            onChange={(event) => setOccurredOn(event.target.value)}
          />
        </div>
        {difference !== null ? (
          <div
            className={`banner ${difference === 0 ? 'ok' : 'warn'}`}
            style={{ padding: '10px 12px' }}
            data-testid="reconcile-difference"
          >
            <Icon name={difference === 0 ? 'circle-check' : 'info'} />
            <small>
              {difference === 0 ? (
                <>
                  <b>Saldo cocok.</b> Tidak ada koreksi saldo yang dicatat; simpan untuk memperbarui tanggal
                  pemeriksaan.
                </>
              ) : (
                <>
                  <b>Selisih: {formatRupiahSigned(difference)}</b> · Penyesuaian saldo bukan belanja otomatis;
                  pilih jenis koreksi dan alasan di bawah.
                </>
              )}
            </small>
          </div>
        ) : (
          <div className="banner info" style={{ padding: '10px 12px' }}>
            <Icon name="info" />
            <small>Masukkan saldo nyata untuk melihat selisih sebelum menyimpan koreksi.</small>
          </div>
        )}
        {difference !== 0 ? (
          <>
            <div className="field">
              <label htmlFor="reconcile-type">Jenis koreksi</label>
              <select
                id="reconcile-type"
                className="input"
                value={effectiveType === 'missing_expense' ? 'missing_expense' : 'adjustment'}
                data-testid="reconcile-type"
                onChange={(event) =>
                  setCorrectionType(event.target.value as 'adjustment' | 'missing_expense')
                }
              >
                <option value="adjustment">Koreksi selisih saldo (selisih pencatatan)</option>
                {canMissingExpense ? (
                  <option value="missing_expense">
                    Catat transaksi pengeluaran yang terlewat ({formatRupiahSigned(difference)})
                  </option>
                ) : null}
              </select>
            </div>
            {effectiveType === 'missing_expense' ? (
              <div className="field">
                <label htmlFor="reconcile-budget-item">Pos pengeluaran detail</label>
                <select
                  id="reconcile-budget-item"
                  className="input"
                  value={budgetItemId}
                  data-testid="reconcile-budget-item"
                  onChange={(event) => setBudgetItemId(event.target.value)}
                >
                  <option value="">Pilih pos pengeluaran</option>
                  {detailItems.map((item) => (
                    <option key={item.id} value={item.id}>
                      {item.name}
                    </option>
                  ))}
                </select>
                {detailItems.length === 0 ? (
                  <small className="hint">
                    Belum ada pos pengeluaran mode detail di bulan {occurredOn.slice(0, 7)}.
                  </small>
                ) : null}
              </div>
            ) : null}
            <div className="field">
              <label htmlFor="reconcile-description">Keterangan (opsional)</label>
              <input
                id="reconcile-description"
                className="input"
                maxLength={500}
                placeholder={
                  effectiveType === 'missing_expense'
                    ? 'Pengeluaran belum tercatat (koreksi saldo)'
                    : 'Koreksi saldo'
                }
                value={description}
                data-testid="reconcile-description"
                onChange={(event) => setDescription(event.target.value)}
              />
            </div>
          </>
        ) : null}
        {error ? (
          <div className="banner danger" role="alert" data-testid="reconcile-error">
            <Icon name="alert-circle" />
            <div>{error}</div>
          </div>
        ) : null}
      </form>
    </Modal>
  )
}

// ---------------------------------------------------------------------------
// Archive blocked modal
// ---------------------------------------------------------------------------

function ArchiveBlockedModal({
  blocked,
  onClose,
}: {
  blocked: ArchiveBlockedState
  onClose: () => void
}) {
  const { account } = blocked
  const hasGoalLinks = blocked.reason === 'ACTIVE_GOAL_ALLOCATIONS'
  return (
    <Modal
      open
      onClose={onClose}
      title={`${account.name} belum dapat diarsipkan`}
      actions={
        <>
          <button type="button" className="btn ghost" onClick={onClose} data-testid="archive-blocked-close">
            Tutup
          </button>
          <Link className="btn primary" to="/tujuan" data-testid="archive-blocked-move">
            {hasGoalLinks ? 'Pindahkan keterkaitan tujuan' : 'Sesuaikan saldo rekening'}
          </Link>
        </>
      }
    >
      <div data-testid="archive-blocked-modal">
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 12 }}>
          <div
            style={{
              background: 'var(--danger-soft)',
              color: 'var(--danger)',
              width: 42,
              height: 42,
              borderRadius: 12,
              display: 'grid',
              placeItems: 'center',
              flex: 'none',
            }}
          >
            <Icon name="ban" />
          </div>
          <div>
            <small className="muted">
              Saldo {formatRupiah(blocked.balance)}
              {hasGoalLinks
                ? ` · Terkait ${blocked.goalNames.length} tujuan aktif (${formatRupiah(blocked.activeAllocatedAmount)})`
                : ' · Masih ada saldo tersisa'}
            </small>
          </div>
        </div>
        <p className="muted" style={{ fontSize: 14 }}>
          {hasGoalLinks
            ? `Pengarsipan menjaga histori, tetapi sisa saldo (${formatRupiah(blocked.balance)}) dan keterkaitan tujuan (${
                blocked.goalNames.join(', ') || 'tujuan aktif'
              }) harus dipindahkan terlebih dahulu sebelum rekening disembunyikan.`
            : `Pengarsipan menjaga histori, tetapi saldo ${formatRupiah(
                blocked.balance,
              )} harus dipindahkan atau disesuaikan sampai Rp0 terlebih dahulu sebelum rekening disembunyikan.`}
        </p>
      </div>
    </Modal>
  )
}

// ---------------------------------------------------------------------------
// Manual asset / liability + buy / borrow
// ---------------------------------------------------------------------------

type WealthMode = 'manual_asset' | 'purchase_asset' | 'manual_liability' | 'borrow'

const WEALTH_MODES: Array<{ value: WealthMode; label: string }> = [
  { value: 'manual_asset', label: 'Aset manual' },
  { value: 'purchase_asset', label: 'Beli aset dari kas' },
  { value: 'manual_liability', label: 'Kewajiban manual' },
  { value: 'borrow', label: 'Pinjam dana' },
]

function WealthModal({
  accounts,
  ownerOptions,
  today,
  onClose,
  onSaved,
}: {
  accounts: AccountView[]
  ownerOptions: OwnerOption[]
  today: string
  onClose: () => void
  onSaved: (message: string) => void
}) {
  const [mode, setMode] = useState<WealthMode>('manual_asset')
  const [name, setName] = useState('')
  const [category, setCategory] = useState('')
  const [ownerUserId, setOwnerUserId] = useState('')
  const [valueText, setValueText] = useState('')
  const [valuedOn, setValuedOn] = useState(today)
  const [accountId, setAccountId] = useState(accounts[0]?.id ?? '')
  const [note, setNote] = useState('')
  const [operationId, setOperationId] = useState(() => freshPhase4OperationId('wealth'))
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const parsedValue = parseRupiah(valueText)
  const needsAccount = mode === 'purchase_asset' || mode === 'borrow'
  const needsCategory = mode === 'manual_asset' || mode === 'purchase_asset'
  const valueLabel =
    mode === 'manual_asset'
      ? 'Nilai saat ini (Rp)'
      : mode === 'purchase_asset'
        ? 'Nilai perolehan (Rp)'
        : mode === 'manual_liability'
          ? 'Sisa kewajiban (Rp)'
          : 'Nominal pinjaman (Rp)'

  function switchMode(next: WealthMode) {
    setMode(next)
    setError(null)
    setOperationId(freshPhase4OperationId('wealth'))
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setError(null)
    if (!name.trim()) {
      setError(mode === 'manual_asset' || mode === 'purchase_asset' ? 'Nama aset wajib diisi.' : 'Nama kewajiban wajib diisi.')
      return
    }
    if (needsCategory && !category.trim()) {
      setError('Jenis aset wajib diisi.')
      return
    }
    if (parsedValue === null || parsedValue < 0) {
      setError('Nominal harus berupa angka Rupiah yang valid.')
      return
    }
    if ((mode === 'purchase_asset' || mode === 'borrow' || mode === 'manual_liability') && parsedValue <= 0) {
      setError('Nominal harus lebih dari Rp0.')
      return
    }
    if (needsAccount && !accountId) {
      setError('Pilih rekening kas terlebih dahulu.')
      return
    }
    if (mode === 'purchase_asset' || mode === 'borrow' || mode === 'manual_liability') {
      if (!valuedOn) {
        setError('Tanggal wajib diisi.')
        return
      }
    }
    setBusy(true)
    try {
      if (mode === 'manual_asset') {
        await apiFetch<ManualAssetResult>('/api/assets', {
          method: 'POST',
          body: {
            name: name.trim(),
            category: category.trim(),
            ownerUserId: ownerUserId || null,
            currentValue: parsedValue,
            valuedOn,
            note: note.trim() || null,
            operationId,
          },
        })
        onSaved(`Aset manual ${name.trim()} dicatat. Kekayaan bersih bertambah tanpa mengubah kas.`)
      } else if (mode === 'purchase_asset') {
        await apiFetch<{ assetId: string }>('/api/assets/purchase', {
          method: 'POST',
          body: {
            accountId,
            name: name.trim(),
            category: category.trim(),
            amount: parsedValue,
            occurredOn: valuedOn,
            ownerUserId: ownerUserId || null,
            note: note.trim() || null,
            operationId,
          },
        })
        onSaved(`Pembelian ${name.trim()} dicatat dari kas. Kekayaan bersih tidak bertambah palsu.`)
      } else if (mode === 'manual_liability') {
        await apiFetch<ManualLiabilityResult>('/api/liabilities', {
          method: 'POST',
          body: {
            name: name.trim(),
            outstandingBalance: parsedValue,
            valuedOn,
            note: note.trim() || null,
            operationId,
          },
        })
        onSaved(`Kewajiban ${name.trim()} dicatat tanpa mengubah kas.`)
      } else {
        await apiFetch<{ liabilityId: string }>('/api/liabilities/borrow', {
          method: 'POST',
          body: {
            accountId,
            name: name.trim(),
            amount: parsedValue,
            occurredOn: valuedOn,
            note: note.trim() || null,
            operationId,
          },
        })
        onSaved(`Pinjaman ${name.trim()} masuk ke rekening dan kewajiban. Bukan pemasukan.`)
      }
    } catch (err) {
      setError(errorMessage(err))
      setOperationId(freshPhase4OperationId('wealth'))
    } finally {
      setBusy(false)
    }
  }

  return (
    <Modal
      open
      onClose={onClose}
      title="Catat perubahan aset atau kewajiban"
      actions={
        <>
          <button type="button" className="btn ghost" onClick={onClose}>
            Batal
          </button>
          <button
            type="submit"
            form="wealth-form"
            className="btn primary"
            disabled={busy}
            data-testid="wealth-save"
          >
            <Icon name="check" />
            {busy ? 'Menyimpan...' : 'Simpan catatan'}
          </button>
        </>
      }
    >
      <form id="wealth-form" className="stack-sm" data-testid="wealth-form" onSubmit={(event) => void submit(event)}>
        <div className="pills" role="tablist" aria-label="Jenis catatan aset atau kewajiban">
          {WEALTH_MODES.map((entry) => (
            <button
              key={entry.value}
              type="button"
              className={`pill${mode === entry.value ? ' active' : ''}`}
              role="tab"
              aria-selected={mode === entry.value}
              data-testid={`wealth-mode-${entry.value}`}
              onClick={() => switchMode(entry.value)}
            >
              {entry.label}
            </button>
          ))}
        </div>
        <div className="field">
          <label htmlFor="wealth-name">
            {mode === 'manual_asset' || mode === 'purchase_asset' ? 'Nama aset' : 'Nama kewajiban'}
          </label>
          <input
            id="wealth-name"
            className="input"
            maxLength={120}
            value={name}
            data-testid="wealth-name"
            onChange={(event) => setName(event.target.value)}
          />
        </div>
        {needsCategory ? (
          <div className="field">
            <label htmlFor="wealth-category">Jenis aset</label>
            <input
              id="wealth-category"
              className="input"
              maxLength={120}
              placeholder="Kendaraan, elektronik, logam mulia..."
              value={category}
              data-testid="wealth-category"
              onChange={(event) => setCategory(event.target.value)}
            />
          </div>
        ) : null}
        {mode === 'manual_asset' || mode === 'purchase_asset' ? (
          <div className="field">
            <label htmlFor="wealth-owner">Pemilik</label>
            <select
              id="wealth-owner"
              className="input"
              value={ownerUserId}
              data-testid="wealth-owner"
              onChange={(event) => setOwnerUserId(event.target.value)}
            >
              <option value="">Bersama</option>
              {ownerOptions.map((option) => (
                <option key={option.userId} value={option.userId}>
                  {option.name}
                </option>
              ))}
            </select>
          </div>
        ) : null}
        <div className="form-grid">
          <div className="field">
            <label htmlFor="wealth-value">{valueLabel}</label>
            <input
              id="wealth-value"
              className="input mono"
              inputMode="decimal"
              placeholder="0"
              value={valueText}
              data-testid="wealth-value"
              onChange={(event) => setValueText(event.target.value)}
            />
          </div>
          <div className="field">
            <label htmlFor="wealth-date">
              {mode === 'manual_asset' || mode === 'manual_liability'
                ? 'Tanggal penilaian'
                : 'Tanggal transaksi'}
            </label>
            <input
              id="wealth-date"
              type="date"
              className="input"
              value={valuedOn}
              max={today}
              data-testid="wealth-date"
              onChange={(event) => setValuedOn(event.target.value)}
            />
          </div>
        </div>
        {needsAccount ? (
          <div className="field">
            <label htmlFor="wealth-account">
              {mode === 'purchase_asset' ? 'Dibayar dari rekening' : 'Rekening penerima pinjaman'}
            </label>
            <select
              id="wealth-account"
              className="input"
              value={accountId}
              data-testid="wealth-account"
              onChange={(event) => setAccountId(event.target.value)}
            >
              <option value="">Pilih rekening</option>
              {accounts.map((account) => (
                <option key={account.id} value={account.id}>
                  {account.name} ({formatRupiah(account.cachedBalance)})
                </option>
              ))}
            </select>
          </div>
        ) : null}
        <div className="field">
          <label htmlFor="wealth-note">Catatan (opsional)</label>
          <input
            id="wealth-note"
            className="input"
            maxLength={500}
            value={note}
            data-testid="wealth-note"
            onChange={(event) => setNote(event.target.value)}
          />
        </div>
        {mode === 'manual_asset' ? (
          <div className="preview-box">
            <span>
              Nilai awal aset yang sudah dimiliki dicatat bertanggal. Penilaian tidak dicatat sebagai pemasukan
              atau pengeluaran kas.
            </span>
          </div>
        ) : null}
        {mode === 'purchase_asset' ? (
          <div className="preview-box">
            <span>
              Kas turun {parsedValue !== null && parsedValue > 0 ? formatRupiah(parsedValue) : 'sesuai nilai'}
              {' '}dan aset nonkas naik nilai yang sama — kekayaan bersih tidak bertambah palsu.
            </span>
          </div>
        ) : null}
        {mode === 'manual_liability' ? (
          <div className="preview-box">
            <span>
              Kewajiban manual menurunkan kekayaan bersih tanpa mengubah saldo kas. Perbarui sisa secara
              berkala lewat riwayat.
            </span>
          </div>
        ) : null}
        {mode === 'borrow' ? (
          <div className="preview-box">
            <span>
              Pinjaman menambah kas dan kewajiban dalam jumlah sama. Bukan pemasukan; pembayaran pokok nanti
              mengurangi kas dan kewajiban.
            </span>
          </div>
        ) : null}
        {error ? (
          <div className="banner danger" role="alert" data-testid="wealth-error">
            <Icon name="alert-circle" />
            <div>{error}</div>
          </div>
        ) : null}
      </form>
    </Modal>
  )
}

// ---------------------------------------------------------------------------
// Asset valuation / liability snapshot / liability payment
// ---------------------------------------------------------------------------

function ValuationModal({
  asset,
  today,
  onClose,
  onSaved,
}: {
  asset: AssetView
  today: string
  onClose: () => void
  onSaved: (message: string) => void
}) {
  const [valueText, setValueText] = useState('')
  const [valuedOn, setValuedOn] = useState(today)
  const [note, setNote] = useState('')
  const [operationId, setOperationId] = useState(() => freshPhase4OperationId('valuation'))
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setError(null)
    const value = parseRupiah(valueText)
    if (value === null || value < 0) {
      setError('Nilai baru harus berupa nominal Rupiah yang valid.')
      return
    }
    if (!valuedOn) {
      setError('Tanggal penilaian wajib diisi.')
      return
    }
    setBusy(true)
    try {
      await apiFetch<{ assetId: string }>(`/api/assets/${asset.id}/valuations`, {
        method: 'POST',
        body: {
          value,
          valuedOn,
          note: note.trim() || null,
          operationId,
        },
      })
      onSaved(`Penilaian ${asset.name} diperbarui menjadi ${formatRupiah(value)}. Bukan arus kas.`)
    } catch (err) {
      setError(errorMessage(err))
      setOperationId(freshPhase4OperationId('valuation'))
    } finally {
      setBusy(false)
    }
  }

  const parsed = parseRupiah(valueText)
  const change = parsed !== null ? parsed - asset.currentValue : null

  return (
    <Modal
      open
      onClose={onClose}
      title={`Update penilaian ${asset.name}`}
      actions={
        <>
          <button type="button" className="btn ghost" onClick={onClose}>
            Batal
          </button>
          <button
            type="submit"
            form="valuation-form"
            className="btn primary"
            disabled={busy}
            data-testid="valuation-save"
          >
            <Icon name="check" />
            {busy ? 'Menyimpan...' : 'Simpan penilaian'}
          </button>
        </>
      }
    >
      <form
        id="valuation-form"
        className="stack-sm"
        data-testid="valuation-form"
        onSubmit={(event) => void submit(event)}
      >
        <div className="compare">
          <div className="compare-box">
            <small className="muted">Nilai tercatat</small>
            <strong className="num" style={{ fontSize: 18 }}>
              {formatRupiah(asset.currentValue)}
            </strong>
            <small className="muted">
              {asset.valuedOn ? `Per ${formatDateShort(asset.valuedOn)}` : 'Belum ada tanggal nilai'}
            </small>
          </div>
          <div className="compare-box mine">
            <label htmlFor="valuation-value" style={{ fontSize: 12, fontWeight: 700 }}>
              Nilai baru (Rp)
            </label>
            <input
              id="valuation-value"
              className="input mono"
              inputMode="decimal"
              placeholder="0"
              value={valueText}
              data-testid="valuation-value"
              onChange={(event) => setValueText(event.target.value)}
            />
          </div>
        </div>
        {change !== null ? (
          <div className={`banner ${change === 0 ? 'info' : 'warn'}`} style={{ padding: '10px 12px' }}>
            <Icon name="info" />
            <small>
              <b>Perubahan nilai: {formatRupiahSigned(change)}</b> · Penilaian tidak dicatat sebagai pemasukan
              atau pengeluaran kas.
            </small>
          </div>
        ) : null}
        <div className="field">
          <label htmlFor="valuation-date">Tanggal penilaian</label>
          <input
            id="valuation-date"
            type="date"
            className="input"
            value={valuedOn}
            max={today}
            data-testid="valuation-date"
            onChange={(event) => setValuedOn(event.target.value)}
          />
        </div>
        <div className="field">
          <label htmlFor="valuation-note">Catatan (opsional)</label>
          <input
            id="valuation-note"
            className="input"
            maxLength={500}
            value={note}
            data-testid="valuation-note"
            onChange={(event) => setNote(event.target.value)}
          />
        </div>
        {error ? (
          <div className="banner danger" role="alert" data-testid="valuation-error">
            <Icon name="alert-circle" />
            <div>{error}</div>
          </div>
        ) : null}
      </form>
    </Modal>
  )
}

function LiabilitySnapshotModal({
  liability,
  today,
  onClose,
  onSaved,
}: {
  liability: LiabilityView
  today: string
  onClose: () => void
  onSaved: (message: string) => void
}) {
  const [balanceText, setBalanceText] = useState('')
  const [valuedOn, setValuedOn] = useState(today)
  const [note, setNote] = useState('')
  const [operationId, setOperationId] = useState(() => freshPhase4OperationId('snapshot'))
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setError(null)
    const balance = parseRupiah(balanceText)
    if (balance === null || balance < 0) {
      setError('Sisa kewajiban harus berupa nominal Rupiah yang valid.')
      return
    }
    if (!valuedOn) {
      setError('Tanggal pembaruan wajib diisi.')
      return
    }
    setBusy(true)
    try {
      await apiFetch<LiabilitySnapshotResult>(`/api/liabilities/${liability.id}/snapshots`, {
        method: 'POST',
        body: {
          balance,
          valuedOn,
          note: note.trim() || null,
          operationId,
        },
      })
      onSaved(`Sisa kewajiban ${liability.name} diperbarui menjadi ${formatRupiah(balance)}.`)
    } catch (err) {
      setError(errorMessage(err))
      setOperationId(freshPhase4OperationId('snapshot'))
    } finally {
      setBusy(false)
    }
  }

  const parsed = parseRupiah(balanceText)
  const change = parsed !== null ? parsed - liability.currentBalance : null

  return (
    <Modal
      open
      onClose={onClose}
      title={`Update sisa ${liability.name}`}
      actions={
        <>
          <button type="button" className="btn ghost" onClick={onClose}>
            Batal
          </button>
          <button
            type="submit"
            form="snapshot-form"
            className="btn primary"
            disabled={busy}
            data-testid="snapshot-save"
          >
            <Icon name="check" />
            {busy ? 'Menyimpan...' : 'Simpan sisa'}
          </button>
        </>
      }
    >
      <form
        id="snapshot-form"
        className="stack-sm"
        data-testid="snapshot-form"
        onSubmit={(event) => void submit(event)}
      >
        <div className="compare">
          <div className="compare-box">
            <small className="muted">Sisa tercatat</small>
            <strong className="num" style={{ fontSize: 18 }}>
              {formatRupiah(liability.currentBalance)}
            </strong>
            <small className="muted">
              {liability.valuedOn ? `Per ${formatDateShort(liability.valuedOn)}` : '-'}
            </small>
          </div>
          <div className="compare-box mine">
            <label htmlFor="snapshot-balance" style={{ fontSize: 12, fontWeight: 700 }}>
              Sisa kewajiban baru (Rp)
            </label>
            <input
              id="snapshot-balance"
              className="input mono"
              inputMode="decimal"
              placeholder="0"
              value={balanceText}
              data-testid="snapshot-balance"
              onChange={(event) => setBalanceText(event.target.value)}
            />
          </div>
        </div>
        {change !== null ? (
          <div className={`banner ${change === 0 ? 'info' : 'warn'}`} style={{ padding: '10px 12px' }}>
            <Icon name="info" />
            <small>
              <b>Perubahan kewajiban: {formatRupiahSigned(change)}</b> · Pembaruan manual tidak mengubah kas;
              gunakan Bayar untuk pembayaran pokok.
            </small>
          </div>
        ) : null}
        <div className="field">
          <label htmlFor="snapshot-date">Tanggal pembaruan</label>
          <input
            id="snapshot-date"
            type="date"
            className="input"
            value={valuedOn}
            max={today}
            data-testid="snapshot-date"
            onChange={(event) => setValuedOn(event.target.value)}
          />
        </div>
        <div className="field">
          <label htmlFor="snapshot-note">Catatan (opsional)</label>
          <input
            id="snapshot-note"
            className="input"
            maxLength={500}
            value={note}
            data-testid="snapshot-note"
            onChange={(event) => setNote(event.target.value)}
          />
        </div>
        {error ? (
          <div className="banner danger" role="alert" data-testid="snapshot-error">
            <Icon name="alert-circle" />
            <div>{error}</div>
          </div>
        ) : null}
      </form>
    </Modal>
  )
}

function PayLiabilityModal({
  liability,
  accounts,
  today,
  onClose,
  onSaved,
}: {
  liability: LiabilityView
  accounts: AccountView[]
  today: string
  onClose: () => void
  onSaved: (message: string) => void
}) {
  const [accountId, setAccountId] = useState(accounts[0]?.id ?? '')
  const [principalText, setPrincipalText] = useState('')
  const [feeText, setFeeText] = useState('')
  const [occurredOn, setOccurredOn] = useState(today)
  const [description, setDescription] = useState('')
  const [budgetItemId, setBudgetItemId] = useState('')
  const [detailItems, setDetailItems] = useState<Array<{ id: string; name: string }>>([])
  const [operationId, setOperationId] = useState(() => freshPhase4OperationId('payment'))
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const principal = parseRupiah(principalText)
  const fee = feeText.trim() ? parseRupiah(feeText) : 0

  useEffect(() => {
    let active = true
    const month = occurredOn.slice(0, 7)
    if (!month) return
    apiFetch<BudgetWorkspace>(`/api/budget?month=${encodeURIComponent(month)}`)
      .then((data) => {
        if (!active) return
        setDetailItems(
          data.items
            .filter((item) => item.kind === 'expense' && item.mode === 'detail')
            .map((item) => ({ id: item.id, name: item.name })),
        )
      })
      .catch(() => {
        if (active) setDetailItems([])
      })
    return () => {
      active = false
    }
  }, [occurredOn])

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setError(null)
    if (!accountId) {
      setError('Pilih rekening kas untuk pembayaran.')
      return
    }
    if (principal === null || principal <= 0) {
      setError('Pokok pembayaran harus berupa nominal Rupiah lebih dari Rp0.')
      return
    }
    if (fee === null || fee < 0) {
      setError('Biaya harus berupa nominal Rupiah yang valid.')
      return
    }
    if (!occurredOn) {
      setError('Tanggal pembayaran wajib diisi.')
      return
    }
    if (fee > 0 && !budgetItemId) {
      setError('Pilih pos pengeluaran detail untuk biaya/bunga.')
      return
    }
    setBusy(true)
    try {
      await apiFetch<{ liabilityId: string }>(`/api/liabilities/${liability.id}/payments`, {
        method: 'POST',
        body: {
          accountId,
          principalAmount: principal,
          feeAmount: fee,
          occurredOn,
          budgetItemId: fee > 0 ? budgetItemId : null,
          description: description.trim() || undefined,
          operationId,
        },
      })
      onSaved(
        `Pembayaran ${liability.name} dicatat. Pokok ${formatRupiah(principal)} mengurangi kas & utang${
          fee > 0 ? `; biaya ${formatRupiah(fee)} menjadi belanja terpisah.` : '.'
        }`,
      )
    } catch (err) {
      setError(errorMessage(err))
      setOperationId(freshPhase4OperationId('payment'))
    } finally {
      setBusy(false)
    }
  }

  return (
    <Modal
      open
      onClose={onClose}
      title={`Bayar ${liability.name}`}
      actions={
        <>
          <button type="button" className="btn ghost" onClick={onClose}>
            Batal
          </button>
          <button
            type="submit"
            form="pay-form"
            className="btn primary"
            disabled={busy}
            data-testid="pay-save"
          >
            <Icon name="check" />
            {busy ? 'Menyimpan...' : 'Simpan pembayaran'}
          </button>
        </>
      }
    >
      <form id="pay-form" className="stack-sm" data-testid="pay-form" onSubmit={(event) => void submit(event)}>
        <div className="field">
          <label htmlFor="pay-account">Rekening kas</label>
          <select
            id="pay-account"
            className="input"
            value={accountId}
            data-testid="pay-account"
            onChange={(event) => setAccountId(event.target.value)}
          >
            <option value="">Pilih rekening</option>
            {accounts.map((account) => (
              <option key={account.id} value={account.id}>
                {account.name} ({formatRupiah(account.cachedBalance)})
              </option>
            ))}
          </select>
        </div>
        <div className="form-grid">
          <div className="field">
            <label htmlFor="pay-principal">Pokok dibayar (Rp)</label>
            <input
              id="pay-principal"
              className="input mono"
              inputMode="decimal"
              placeholder="0"
              value={principalText}
              data-testid="pay-principal"
              onChange={(event) => setPrincipalText(event.target.value)}
            />
          </div>
          <div className="field">
            <label htmlFor="pay-fee">Biaya / bunga terpisah (Rp)</label>
            <input
              id="pay-fee"
              className="input mono"
              inputMode="decimal"
              placeholder="0"
              value={feeText}
              data-testid="pay-fee"
              onChange={(event) => setFeeText(event.target.value)}
            />
          </div>
        </div>
        <div className="field">
          <label htmlFor="pay-date">Tanggal pembayaran</label>
          <input
            id="pay-date"
            type="date"
            className="input"
            value={occurredOn}
            max={today}
            data-testid="pay-date"
            onChange={(event) => setOccurredOn(event.target.value)}
          />
        </div>
        {fee !== null && fee > 0 ? (
          <div className="field">
            <label htmlFor="pay-budget-item">Pos pengeluaran untuk biaya</label>
            <select
              id="pay-budget-item"
              className="input"
              value={budgetItemId}
              data-testid="pay-budget-item"
              onChange={(event) => setBudgetItemId(event.target.value)}
            >
              <option value="">Pilih pos pengeluaran detail</option>
              {detailItems.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.name}
                </option>
              ))}
            </select>
            {detailItems.length === 0 ? (
              <small className="hint">
                Belum ada pos detail di bulan {occurredOn.slice(0, 7)}. Buat dulu di Budget atau isi biaya Rp0.
              </small>
            ) : null}
          </div>
        ) : null}
        <div className="field">
          <label htmlFor="pay-description">Keterangan (opsional)</label>
          <input
            id="pay-description"
            className="input"
            maxLength={500}
            value={description}
            data-testid="pay-description"
            onChange={(event) => setDescription(event.target.value)}
          />
        </div>
        <div className="preview-box">
          <span>
            Pokok mengurangi saldo rekening dan sisa kewajiban dalam jumlah sama. Biaya/bunga dicatat sebagai
            belanja terpisah pada pos yang dipilih, bukan bagian dari pokok.
          </span>
        </div>
        {liability.currentBalance > 0 ? (
          <small className="muted">Sisa kewajiban saat ini: {formatRupiah(liability.currentBalance)}</small>
        ) : null}
        {error ? (
          <div className="banner danger" role="alert" data-testid="pay-error">
            <Icon name="alert-circle" />
            <div>{error}</div>
          </div>
        ) : null}
      </form>
    </Modal>
  )
}

function HistoryModal({
  asset,
  liability,
  onClose,
}: {
  asset?: AssetView
  liability?: LiabilityView
  onClose: () => void
}) {
  const title = asset ? `Riwayat nilai ${asset.name}` : `Riwayat kewajiban ${liability?.name ?? ''}`
  return (
    <Modal
      open
      onClose={onClose}
      title={title}
      actions={
        <button type="button" className="btn" onClick={onClose}>
          Tutup
        </button>
      }
    >
      <div className="rows" data-testid="history-modal">
        {asset
          ? asset.valuations.map((valuation) => (
              <div key={valuation.id} className="row" data-testid="asset-history-row">
                <div className="thumb">
                  <Icon name="history" />
                </div>
                <div>
                  <b>Dinilai {formatDateShort(valuation.valuedOn)}</b>
                  <small>{valuation.note ?? 'Tanpa catatan'}</small>
                </div>
                <span className="num">{formatRupiah(valuation.value)}</span>
                <span className="badge">Nilai</span>
              </div>
            ))
          : (liability?.snapshots ?? []).map((snapshot) => (
              <div key={snapshot.id} className="row" data-testid="liability-history-row">
                <div className="thumb">
                  <Icon name="history" />
                </div>
                <div>
                  <b>Diperbarui {formatDateShort(snapshot.valuedOn)}</b>
                  <small>{snapshot.note ?? 'Tanpa catatan'}</small>
                </div>
                <span className="num neg">{formatRupiah(-snapshot.balance)}</span>
                <span className="badge danger">Sisa</span>
              </div>
            ))}
      </div>
    </Modal>
  )
}
