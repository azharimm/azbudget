import { useCallback, useEffect, useMemo, useState } from 'react'
import { EntityAuditModal } from '@/components/audit-panel'
import { Icon } from '@/components/icon'
import { Illustration } from '@/components/illustration'
import {
  AccountDetailSheet,
  accountProviderLabel,
  ArchiveAccountSheet,
  ArchivedAccountsSheet,
  CATEGORY_LABEL,
  CheckBalanceSheet,
  CreateAccountSheet,
  EditAccountSheet,
  ownerDisplayName,
} from '@/components/accounts/account-sheets'
import {
  AssetDetailSheet,
  assetIconForCategory,
  AssetValuationSheet,
  CreateAssetSheet,
} from '@/components/accounts/asset-sheets'
import {
  CreateLiabilitySheet,
  LiabilityDetailSheet,
  LiabilitySnapshotSheet,
  PayLiabilitySheet,
} from '@/components/accounts/liability-sheets'
import { WealthHero, type WealthTab } from '@/components/accounts/wealth-hero'
import { useSession } from '@/components/providers/session-provider'
import { useSync } from '@/components/providers/sync-provider'
import { SyncStatusBanners } from '@/components/sync-status-chip'
import { ProviderLogo } from '@/components/ui/provider-logo'
import { apiFetch, ApiClientError, errorMessage } from '@/lib/api'
import { cx } from '@/lib/cx'
import { formatDateShort } from '@/lib/format-date'
import type { AccountCategory } from '@/lib/providers'
import { getCachedView, setCachedView } from '@/lib/view-cache'
import { formatRupiah, formatRupiahSigned } from '@/shared/format'
import type {
  AccountsWorkspace,
  AccountView,
  AssetView,
  LiabilityView,
} from '@/shared/phase4'

const CATEGORY_ORDER: readonly AccountCategory[] = ['bank', 'investment', 'cash', 'ewallet']

type AccountFilter = 'all' | AccountCategory

type ActiveSheet =
  | { kind: 'create-account' }
  | { kind: 'account-detail'; account: AccountView }
  | { kind: 'edit-account'; account: AccountView }
  | { kind: 'check-balance'; accountId: string | null }
  | { kind: 'archive-account'; account: AccountView }
  | { kind: 'archived-list' }
  | { kind: 'create-asset' }
  | { kind: 'asset-detail'; asset: AssetView }
  | { kind: 'asset-valuation'; asset: AssetView }
  | { kind: 'create-liability' }
  | { kind: 'liability-detail'; liability: LiabilityView }
  | { kind: 'pay-liability'; liability: LiabilityView }
  | { kind: 'liability-snapshot'; liability: LiabilityView }
  | { kind: 'audit'; entityType: string; entityId: string; title: string }
  | null

export function AccountsPage() {
  const { me } = useSession()
  const { saveSnapshot, loadSnapshot, snapshotsTick, markOfflineFromNetworkError } = useSync()
  const [workspace, setWorkspace] = useState<AccountsWorkspace | null>(
    () => getCachedView<AccountsWorkspace>('/api/accounts') ?? null,
  )
  const [loading, setLoading] = useState(() => !getCachedView('/api/accounts'))
  const [error, setError] = useState<string | null>(null)
  const [tick, setTick] = useState(0)
  const [tab, setTab] = useState<WealthTab>('rekening')
  const [filter, setFilter] = useState<AccountFilter>('all')
  const [sheet, setSheet] = useState<ActiveSheet>(null)

  const refresh = useCallback(() => setTick((v) => v + 1), [])

  useEffect(() => {
    let active = true
    apiFetch<AccountsWorkspace>('/api/accounts')
      .then((data) => {
        if (!active) return
        setWorkspace(data)
        setCachedView('/api/accounts', data)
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

  const activeAccounts = useMemo(
    () => (workspace?.accounts ?? []).filter((a) => a.status === 'active'),
    [workspace?.accounts],
  )
  const archivedAccounts = useMemo(
    () => (workspace?.accounts ?? []).filter((a) => a.status === 'archived'),
    [workspace?.accounts],
  )
  const activeAssets = useMemo(
    () => (workspace?.assets ?? []).filter((a) => a.status === 'active'),
    [workspace?.assets],
  )
  const activeLiabilities = useMemo(
    () => (workspace?.liabilities ?? []).filter((l) => l.status === 'active'),
    [workspace?.liabilities],
  )

  const groupedAccounts = useMemo(() => {
    const categories = filter === 'all' ? CATEGORY_ORDER : [filter]
    return categories
      .map((cat) => {
        const items = activeAccounts.filter((a) => a.type === cat)
        const subtotal = items.reduce((sum, a) => sum + a.cachedBalance, 0)
        return { category: cat, items, subtotal }
      })
      .filter((g) => g.items.length > 0)
  }, [activeAccounts, filter])

  const accountsSubtotal = useMemo(() => {
    const list = filter === 'all' ? activeAccounts : activeAccounts.filter((a) => a.type === filter)
    return list.reduce((sum, a) => sum + a.cachedBalance, 0)
  }, [activeAccounts, filter])

  function retryLoad() {
    setLoading(true)
    setError(null)
    refresh()
  }

  if (loading && !workspace) {
    return (
      <div className="col" aria-busy="true">
        <div className="seg2">
          <span className="on">Rekening</span>
          <span>Aset</span>
          <span>Kewajiban</span>
        </div>
        <div className="cols rcols">
          <div className="col">
            <div className="card">
              <div className="sk" style={{ height: 140 }} />
            </div>
            <div className="card">
              <div className="sk" style={{ height: 120 }} />
            </div>
          </div>
          <div className="col">
            <div className="card">
              <div className="sk" style={{ height: 220 }} />
            </div>
          </div>
        </div>
      </div>
    )
  }

  if (error && !workspace) {
    return (
      <div className="state">
        <Illustration name="cloud" />
        <h2 style={{ marginTop: 12 }}>Gagal memuat rekening &amp; aset</h2>
        <p className="muted" style={{ marginTop: 6 }}>
          {error}
        </p>
        <button type="button" className="btn pri" style={{ marginTop: 16 }} onClick={retryLoad}>
          Coba lagi
        </button>
      </div>
    )
  }

  if (!workspace) return null

  const meId = me?.user?.id

  return (
    <>
      <SyncStatusBanners />

      <div className="seg2" role="tablist" aria-label="Bagian kekayaan">
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'rekening'}
          className={cx(tab === 'rekening' && 'on')}
          onClick={() => setTab('rekening')}
        >
          Rekening
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'aset'}
          className={cx(tab === 'aset' && 'on')}
          onClick={() => setTab('aset')}
        >
          Aset
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'kewajiban'}
          className={cx(tab === 'kewajiban' && 'on')}
          onClick={() => setTab('kewajiban')}
        >
          Kewajiban
        </button>
      </div>

      <div className={cx('cols', tab === 'rekening' && 'rcols')}>
        <WealthHero
          tab={tab}
          workspace={workspace}
          onOpenCheck={() => setSheet({ kind: 'check-balance', accountId: null })}
        />

        {tab === 'rekening' ? (
          <div className="col">
            <div className="sec">
              <h2>Rekening · {formatRupiahSigned(accountsSubtotal)}</h2>
              <button
                type="button"
                className="lnk"
                style={{ background: 'none', border: 0, cursor: 'pointer', display: 'inline-flex', alignItems: 'center', gap: 2 }}
                onClick={() => setSheet({ kind: 'create-account' })}
              >
                Tambah
                <Icon name="chevron-right" size="s" />
              </button>
            </div>

            <div className="chips tchips" role="group" aria-label="Filter jenis rekening">
              <button
                type="button"
                className={cx('chip', filter === 'all' && 'on')}
                onClick={() => setFilter('all')}
              >
                Semua
              </button>
              {CATEGORY_ORDER.map((cat) => (
                <button
                  key={cat}
                  type="button"
                  className={cx('chip', filter === cat && 'on')}
                  onClick={() => setFilter(cat)}
                >
                  {CATEGORY_LABEL[cat]}
                </button>
              ))}
            </div>

            {groupedAccounts.length === 0 ? (
              <div className="card">
                <div className="state">
                  <Illustration name="wallet" />
                  <h3 style={{ marginTop: 12 }}>
                    {filter === 'all'
                      ? 'Belum ada rekening aktif'
                      : `Belum ada rekening ${CATEGORY_LABEL[filter].toLowerCase()}`}
                  </h3>
                  <p className="muted" style={{ marginTop: 6 }}>
                    Tambahkan rekening bank, investasi, tunai, atau e-wallet untuk melacak saldo dan alokasi tujuan.
                  </p>
                  <button
                    type="button"
                    className="btn pri"
                    style={{ marginTop: 14 }}
                    onClick={() => setSheet({ kind: 'create-account' })}
                  >
                    Tambah rekening
                  </button>
                </div>
              </div>
            ) : (
              groupedAccounts.map((group) => (
                <section
                  key={group.category}
                  className="agrp"
                  aria-label={CATEGORY_LABEL[group.category]}
                >
                  <div className="agrp-h">
                    <h3>
                      {CATEGORY_LABEL[group.category]} <span>{group.items.length}</span>
                    </h3>
                    <span className="num">{formatRupiahSigned(group.subtotal)}</span>
                  </div>
                  <div className="card flush">
                    {group.items.map((acc) => {
                      const provider = accountProviderLabel(acc)
                      const owner = ownerDisplayName(acc.ownerUserId, acc.ownerName, meId)
                      return (
                        <button
                          key={acc.id}
                          type="button"
                          className="row arow2"
                          style={{ width: '100%', textAlign: 'left', cursor: 'pointer' }}
                          onClick={() => setSheet({ kind: 'account-detail', account: acc })}
                        >
                          <ProviderLogo providerId={acc.providerId} category={acc.type} />
                          <div className="grow">
                            <div className="hrow">
                              <span className="rt grow">{acc.name}</span>
                              <span className={cx('v b', acc.cachedBalance < 0 && 'neg')}>
                                {formatRupiahSigned(acc.cachedBalance)}
                              </span>
                            </div>
                            <div className="rs">
                              {acc.type === 'cash' ? owner : `${provider} · ${owner}`}
                              {acc.isDedicatedPocket ? ' · Kantong khusus' : ''}
                              <br />
                              {acc.needsCheck ? (
                                <>
                                  <span className="wrn b">Perlu diperiksa</span>
                                  {acc.lastCheckedAt
                                    ? ` · ${formatDateShort(acc.lastCheckedAt)}`
                                    : ''}
                                </>
                              ) : acc.lastCheckedAt ? (
                                `Diperiksa ${formatDateShort(acc.lastCheckedAt)}`
                              ) : (
                                `Saldo awal ${formatDateShort(acc.openingDate)}`
                              )}
                              {acc.activeAllocatedAmount > 0 ? (
                                <>
                                  <br />
                                  Untuk tujuan {formatRupiah(acc.activeAllocatedAmount)}
                                </>
                              ) : null}
                            </div>
                          </div>
                        </button>
                      )
                    })}
                  </div>
                </section>
              ))
            )}

            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: 4 }}>
              <button
                type="button"
                className="btn ghost sm"
                onClick={() => setSheet({ kind: 'archived-list' })}
              >
                <Icon name="archive" size="s" />
                Rekening terarsip ({archivedAccounts.length})
              </button>
              <button
                type="button"
                className="btn ghost sm"
                onClick={() => setSheet({ kind: 'check-balance', accountId: null })}
              >
                <Icon name="check-circle" size="s" />
                Periksa saldo
              </button>
            </div>
          </div>
        ) : null}

        {tab === 'aset' ? (
          <div className="col">
            <div className="sec">
              <h2>Aset manual</h2>
              <button
                type="button"
                className="lnk"
                style={{ background: 'none', border: 0, cursor: 'pointer', display: 'inline-flex', alignItems: 'center', gap: 2 }}
                onClick={() => setSheet({ kind: 'create-asset' })}
              >
                Tambah
                <Icon name="chevron-right" size="s" />
              </button>
            </div>

            {activeAssets.length === 0 ? (
              <div className="card">
                <div className="state">
                  <Illustration name="wallet" />
                  <h3 style={{ marginTop: 12 }}>Belum ada aset manual</h3>
                  <p className="muted" style={{ marginTop: 6 }}>
                    Catat properti, kendaraan, emas, atau aset lain di luar rekening kas agar kekayaan bersih lebih lengkap.
                  </p>
                  <button
                    type="button"
                    className="btn pri"
                    style={{ marginTop: 14 }}
                    onClick={() => setSheet({ kind: 'create-asset' })}
                  >
                    Tambah aset
                  </button>
                </div>
              </div>
            ) : (
              <div className="card flush">
                {activeAssets.map((asset) => (
                  <button
                    key={asset.id}
                    type="button"
                    className="row"
                    style={{ width: '100%', textAlign: 'left', cursor: 'pointer' }}
                    onClick={() => setSheet({ kind: 'asset-detail', asset })}
                  >
                    <span className="tile a">
                      <Icon name={assetIconForCategory(asset.category)} />
                    </span>
                    <div className="grow">
                      <div className="rt">{asset.name}</div>
                      <div className="rs">
                        {asset.category} · {asset.ownerName}
                        {asset.valuedOn ? (
                          <>
                            <br />
                            Dinilai {formatDateShort(asset.valuedOn)}
                          </>
                        ) : null}
                      </div>
                    </div>
                    <div className="rr">
                      <span className="v b">{formatRupiah(asset.currentValue)}</span>
                    </div>
                  </button>
                ))}
              </div>
            )}
          </div>
        ) : null}

        {tab === 'kewajiban' ? (
          <div className="col">
            <div className="sec">
              <h2>Kewajiban</h2>
              <button
                type="button"
                className="lnk"
                style={{ background: 'none', border: 0, cursor: 'pointer', display: 'inline-flex', alignItems: 'center', gap: 2 }}
                onClick={() => setSheet({ kind: 'create-liability' })}
              >
                Tambah
                <Icon name="chevron-right" size="s" />
              </button>
            </div>

            {activeLiabilities.length === 0 ? (
              <div className="card">
                <div className="state">
                  <Illustration name="wallet" />
                  <h3 style={{ marginTop: 12 }}>Tidak ada kewajiban tercatat</h3>
                  <p className="muted" style={{ marginTop: 6 }}>
                    Jika ada cicilan atau pinjaman yang perlu dipantau sisa pokoknya, catat di sini.
                  </p>
                  <button
                    type="button"
                    className="btn pri"
                    style={{ marginTop: 14 }}
                    onClick={() => setSheet({ kind: 'create-liability' })}
                  >
                    Tambah kewajiban
                  </button>
                </div>
              </div>
            ) : (
              <div className="card flush">
                {activeLiabilities.map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    className="row"
                    style={{ width: '100%', textAlign: 'left', cursor: 'pointer' }}
                    onClick={() => setSheet({ kind: 'liability-detail', liability: item })}
                  >
                    <span className="tile">
                      <Icon name="landmark" />
                    </span>
                    <div className="grow">
                      <div className="rt">{item.name}</div>
                      <div className="rs">
                        {item.note ? `${item.note} · ` : ''}
                        {item.valuedOn ? `Diperbarui ${formatDateShort(item.valuedOn)}` : 'Aktif'}
                      </div>
                    </div>
                    <div className="rr">
                      <span className="v b">{formatRupiah(item.currentBalance)}</span>
                    </div>
                  </button>
                ))}
              </div>
            )}
          </div>
        ) : null}
      </div>

      {/* Account Sheets */}
      <CreateAccountSheet
        open={sheet?.kind === 'create-account'}
        today={workspace.today}
        members={workspace.members}
        meId={meId}
        onClose={() => setSheet(null)}
        onCreated={refresh}
      />

      <AccountDetailSheet
        account={sheet?.kind === 'account-detail' ? sheet.account : null}
        meId={meId}
        onClose={() => setSheet(null)}
        onCheckBalance={(account) => setSheet({ kind: 'check-balance', accountId: account.id })}
        onEdit={(account) => setSheet({ kind: 'edit-account', account })}
        onArchive={(account) => setSheet({ kind: 'archive-account', account })}
        onOpenAudit={(account) =>
          setSheet({
            kind: 'audit',
            entityType: 'account',
            entityId: account.id,
            title: account.name,
          })
        }
      />

      <EditAccountSheet
        account={sheet?.kind === 'edit-account' ? sheet.account : null}
        members={workspace.members}
        meId={meId}
        onClose={() => setSheet(null)}
        onUpdated={refresh}
        onOpenCheck={(account) => setSheet({ kind: 'check-balance', accountId: account.id })}
      />

      <CheckBalanceSheet
        open={sheet?.kind === 'check-balance'}
        accounts={workspace.accounts}
        initialAccountId={sheet?.kind === 'check-balance' ? sheet.accountId : null}
        meId={meId}
        today={workspace.today}
        onClose={() => setSheet(null)}
        onReconciled={refresh}
      />

      <ArchiveAccountSheet
        account={sheet?.kind === 'archive-account' ? sheet.account : null}
        onClose={() => setSheet(null)}
        onArchived={refresh}
      />

      <ArchivedAccountsSheet
        open={sheet?.kind === 'archived-list'}
        accounts={archivedAccounts}
        onClose={() => setSheet(null)}
        onSelectAccount={(account) => setSheet({ kind: 'account-detail', account })}
      />

      {/* Asset Sheets */}
      <CreateAssetSheet
        open={sheet?.kind === 'create-asset'}
        today={workspace.today}
        members={workspace.members}
        accounts={workspace.accounts}
        onClose={() => setSheet(null)}
        onCreated={refresh}
      />

      <AssetDetailSheet
        asset={sheet?.kind === 'asset-detail' ? sheet.asset : null}
        onClose={() => setSheet(null)}
        onUpdateValuation={(asset) => setSheet({ kind: 'asset-valuation', asset })}
        onOpenAudit={(asset) =>
          setSheet({
            kind: 'audit',
            entityType: 'asset',
            entityId: asset.id,
            title: asset.name,
          })
        }
      />

      <AssetValuationSheet
        asset={sheet?.kind === 'asset-valuation' ? sheet.asset : null}
        today={workspace.today}
        onClose={() => setSheet(null)}
        onUpdated={refresh}
      />

      {/* Liability Sheets */}
      <CreateLiabilitySheet
        open={sheet?.kind === 'create-liability'}
        today={workspace.today}
        accounts={workspace.accounts}
        onClose={() => setSheet(null)}
        onCreated={refresh}
      />

      <LiabilityDetailSheet
        liability={sheet?.kind === 'liability-detail' ? sheet.liability : null}
        onClose={() => setSheet(null)}
        onPay={(liability) => setSheet({ kind: 'pay-liability', liability })}
        onUpdateSnapshot={(liability) => setSheet({ kind: 'liability-snapshot', liability })}
        onOpenAudit={(liability) =>
          setSheet({
            kind: 'audit',
            entityType: 'liability',
            entityId: liability.id,
            title: liability.name,
          })
        }
      />

      <PayLiabilitySheet
        liability={sheet?.kind === 'pay-liability' ? sheet.liability : null}
        accounts={workspace.accounts}
        today={workspace.today}
        onClose={() => setSheet(null)}
        onPaid={refresh}
      />

      <LiabilitySnapshotSheet
        liability={sheet?.kind === 'liability-snapshot' ? sheet.liability : null}
        today={workspace.today}
        onClose={() => setSheet(null)}
        onUpdated={refresh}
      />

      {sheet?.kind === 'audit' ? (
        <EntityAuditModal
          entityType={sheet.entityType}
          entityId={sheet.entityId}
          title={sheet.title}
          onClose={() => setSheet(null)}
        />
      ) : null}
    </>
  )
}
