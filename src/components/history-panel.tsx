import { Link, useRouterState } from '@tanstack/react-router'
import { useCallback, useEffect, useState } from 'react'
import { AuditTrailPanel } from '@/components/audit-panel'
import type { PickerAccount } from '@/components/catat/account-picker-sheet'
import {
  DeleteTransactionSheet,
  EditTransactionSheet,
  FilterSheet,
  TransactionDetailSheet,
  type HistoryFilterState,
} from '@/components/history/transaction-sheets'
import { Icon } from '@/components/icon'
import { Illustration } from '@/components/illustration'
import { useSession } from '@/components/providers/session-provider'
import { useSync } from '@/components/providers/sync-provider'
import { apiFetch, ApiClientError, errorMessage } from '@/lib/api'
import { cx } from '@/lib/cx'
import { formatDateShort, formatMonthLabel } from '@/lib/format-date'
import { applyOutboxToHistory } from '@/lib/provisional'
import { getCachedView, setCachedView } from '@/lib/view-cache'
import type { AccountCategory } from '@/lib/providers'
import { formatRupiah } from '@/shared/format'
import type { HistoryEventView, HistoryResponse } from '@/shared/phase3'
import type { AccountsWorkspace } from '@/shared/phase4'

const KIND_META: Record<string, { label: string; badge: string; tile: string; icon: string }> = {
  expense: { label: 'Pengeluaran', badge: 'r', tile: 'r', icon: 'arrow-up-right' },
  income: { label: 'Pemasukan', badge: 'g', tile: 'g', icon: 'arrow-down-left' },
  transfer: { label: 'Transfer', badge: 'i', tile: 'i', icon: 'arrow-left-right' },
  refund: { label: 'Pengembalian', badge: '', tile: '', icon: 'undo-2' },
  adjustment: { label: 'Penyesuaian', badge: 'w', tile: 'w', icon: 'sliders-horizontal' },
  goal_allocation: { label: 'Alokasi', badge: 'w', tile: 'a', icon: 'target' },
  goal_release: { label: 'Pelepasan', badge: '', tile: '', icon: 'target' },
  goal_usage: { label: 'Pemakaian tujuan', badge: 'i', tile: 'i', icon: 'target' },
}

function asCategory(type: string): AccountCategory {
  if (type === 'bank' || type === 'investment' || type === 'cash' || type === 'ewallet') {
    return type
  }
  return 'bank'
}

export function RiwayatPage() {
  const searchStr = useRouterState({ select: (state) => state.location.searchStr })
  const params = new URLSearchParams(searchStr)
  const initialItemId = params.get('item')
  const tab = params.get('tab') === 'audit' ? 'audit' : 'transactions'
  const entityType = params.get('entityType')
  const entityId = params.get('entityId')

  if (tab === 'audit') {
    return (
      <div className="col" data-testid="riwayat-page">
        <div className="hrow">
          <p className="sm muted">Jejak perubahan data keluarga.</p>
          <Link className="lnk" to="/riwayat">
            Lihat transaksi
          </Link>
        </div>
        <AuditTrailPanel initialEntityType={entityType} initialEntityId={entityId} />
      </div>
    )
  }

  return (
    <div data-testid="riwayat-page">
      <HistoryPanel initialItemId={initialItemId} />
    </div>
  )
}

interface HistoryPanelProps {
  title?: string
  compact?: boolean
  initialItemId?: string | null
  initialMonth?: string | null
  onChanged?: () => void
}

export function HistoryPanel({
  title,
  compact = false,
  initialItemId = null,
  initialMonth = null,
  onChanged,
}: HistoryPanelProps) {
  const { me } = useSession()
  const {
    isOnline,
    outbox,
    saveSnapshot,
    loadSnapshot,
    snapshotsTick,
    markOfflineFromNetworkError,
  } = useSync()

  const [search, setSearch] = useState('')
  const [filters, setFilters] = useState<HistoryFilterState>({
    month: initialMonth ?? '',
    accountCategory: '',
    accountId: '',
    budgetItemId: initialItemId ?? '',
    createdBy: '',
  })
  const initialParams = new URLSearchParams()
  if (initialMonth) initialParams.set('month', initialMonth)
  if (initialItemId) initialParams.set('budgetItemId', initialItemId)
  initialParams.set('limit', compact ? '6' : '200')
  const initialHistoryUrl = `/api/history?${initialParams.toString()}`

  const [data, setData] = useState<HistoryResponse | null>(
    () => getCachedView<HistoryResponse>(initialHistoryUrl) ?? null,
  )
  const [accountsMeta, setAccountsMeta] = useState<PickerAccount[]>(() => {
    const cachedAcc = getCachedView<AccountsWorkspace>('/api/accounts')
    if (!cachedAcc) return []
    return cachedAcc.accounts.map((a) => ({
      id: a.id,
      name: a.name,
      type: a.type,
      providerId: a.providerId,
      providerName: a.providerName,
      balance: a.cachedBalance,
      isDedicatedPocket: a.isDedicatedPocket,
      status: a.status,
    }))
  })
  const [loading, setLoading] = useState(() => !getCachedView(initialHistoryUrl))
  const [error, setError] = useState<string | null>(null)
  const [tick, setTick] = useState(0)

  const [filterOpen, setFilterOpen] = useState(false)
  const [detailEvent, setDetailEvent] = useState<HistoryEventView | null>(null)
  const [editEvent, setEditEvent] = useState<HistoryEventView | null>(null)
  const [deleteEvent, setDeleteEvent] = useState<HistoryEventView | null>(null)

  const refresh = useCallback(() => {
    setTick((value) => value + 1)
    onChanged?.()
  }, [onChanged])

  useEffect(() => {
    let active = true
    const params = new URLSearchParams()
    if (search.trim()) params.set('search', search.trim())
    if (filters.month) params.set('month', filters.month)
    if (filters.accountId) params.set('accountId', filters.accountId)
    if (filters.budgetItemId) params.set('budgetItemId', filters.budgetItemId)
    if (filters.createdBy) params.set('createdBy', filters.createdBy)
    params.set('limit', compact ? '6' : '200')

    const hasServerFilter = Boolean(
      search.trim() ||
        filters.month ||
        filters.accountId ||
        filters.budgetItemId ||
        filters.createdBy,
    )

    const historyUrl = `/api/history?${params.toString()}`

    Promise.all([
      apiFetch<HistoryResponse>(historyUrl),
      apiFetch<AccountsWorkspace>('/api/accounts').catch(() => null),
    ])
      .then(([res, accData]) => {
        if (!active) return
        setData(res)
        setCachedView(historyUrl, res)
        if (accData) {
          setCachedView('/api/accounts', accData)
          setAccountsMeta(
            accData.accounts.map((a) => ({
              id: a.id,
              name: a.name,
              type: a.type,
              providerId: a.providerId,
              providerName: a.providerName,
              balance: a.cachedBalance,
              isDedicatedPocket: a.isDedicatedPocket,
              status: a.status,
            })),
          )
        } else {
          setAccountsMeta(
            res.accounts.map((a) => ({
              id: a.id,
              name: a.name,
              type: asCategory(a.type),
              balance: null,
              status: a.status,
            })),
          )
        }
        if (!compact && !hasServerFilter) {
          void saveSnapshot('history', res)
        }
        setError(null)
        setLoading(false)
      })
      .catch(async (err: unknown) => {
        if (!active) return
        if (!(err instanceof ApiClientError)) {
          markOfflineFromNetworkError()
          const cached = await loadSnapshot('history')
          if (cached && active) {
            setData(cached.data)
            setAccountsMeta(
              cached.data.accounts.map((a) => ({
                id: a.id,
                name: a.name,
                type: asCategory(a.type),
                balance: null,
                status: a.status,
              })),
            )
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
  }, [
    compact,
    filters.accountId,
    filters.budgetItemId,
    filters.createdBy,
    filters.month,
    loadSnapshot,
    markOfflineFromNetworkError,
    saveSnapshot,
    search,
    snapshotsTick,
    tick,
  ])

  const mergedData = data
    ? applyOutboxToHistory(data, outbox, me?.user.id ?? 'me', me?.user.name ?? 'Saya')
    : null

  const allEvents = mergedData?.events ?? []
  const filteredEvents = filters.accountCategory
    ? allEvents.filter((evt) =>
        evt.entries.some((entry) => {
          const acc = accountsMeta.find((a) => a.id === entry.accountId)
          return acc?.type === filters.accountCategory
        }),
      )
    : allEvents

  const activeFilterCount =
    (filters.month ? 1 : 0) +
    (filters.accountCategory ? 1 : 0) +
    (filters.accountId ? 1 : 0) +
    (filters.budgetItemId ? 1 : 0) +
    (filters.createdBy ? 1 : 0)

  const hasAnyFilter = Boolean(search.trim() || activeFilterCount > 0)

  // Summary totals (excluding void)
  let expenseTotal = 0
  let transferTotal = 0
  let goalTotal = 0
  let incomeTotal = 0
  for (const evt of filteredEvents) {
    if (evt.status === 'void') continue
    if (evt.kind === 'expense') expenseTotal += evt.amount
    else if (evt.kind === 'refund') expenseTotal -= evt.amount
    else if (evt.kind === 'transfer') transferTotal += evt.amount
    else if (evt.kind === 'goal_allocation') goalTotal += evt.amount
    else if (evt.kind === 'income') incomeTotal += evt.amount
  }

  // Group events by date for mobile
  const groupedByDate: Array<{ date: string; events: HistoryEventView[] }> = []
  for (const evt of filteredEvents) {
    const last = groupedByDate[groupedByDate.length - 1]
    if (last && last.date === evt.occurredOn) {
      last.events.push(evt)
    } else {
      groupedByDate.push({ date: evt.occurredOn, events: [evt] })
    }
  }

  function resetFilters() {
    setSearch('')
    setFilters({
      month: '',
      accountCategory: '',
      accountId: '',
      budgetItemId: '',
      createdBy: '',
    })
  }

  if (loading && !mergedData) {
    return (
      <div className="col" data-testid="history-panel">
        <div className="sk" style={{ height: 46 }} />
        <div className="card">
          <div className="sk" style={{ height: 22 }} />
          <div className="sk" style={{ height: 22 }} />
          <div className="sk" style={{ height: 22 }} />
        </div>
      </div>
    )
  }

  if (error && !mergedData) {
    return (
      <div className="state" data-testid="history-panel">
        <Illustration name="offline" />
        <h2>Riwayat transaksi belum termuat</h2>
        <p>{error}</p>
        <button
          type="button"
          className="btn"
          onClick={() => {
            setLoading(true)
            refresh()
          }}
        >
          Coba lagi
        </button>
      </div>
    )
  }

  const summaryCard = (
    <div className="card">
      <div className="grid2 g4">
        <div className="stat">
          <span className="k">Pengeluaran detail</span>
          <span className="v">{formatRupiah(Math.max(0, expenseTotal))}</span>
        </div>
        <div className="stat">
          <span className="k">Transfer</span>
          <span className="v">{formatRupiah(transferTotal)}</span>
        </div>
        <div className="stat">
          <span className="k">Setoran tujuan</span>
          <span className="v">{formatRupiah(goalTotal)}</span>
        </div>
        <div className="stat">
          <span className="k">Pemasukan</span>
          <span className="v">{formatRupiah(incomeTotal)}</span>
        </div>
      </div>
      <p className="note">
        <Icon name="info" size="s" />
        <span>
          Transfer dan setoran tujuan tidak masuk total pengeluaran. Laporan ringkas ada di detail pos.
        </span>
      </p>
    </div>
  )

  return (
    <div className="col" data-testid="history-panel">
      {title ? <h2>{title}</h2> : null}

      {!compact ? (
        <>
          <div style={{ display: 'flex', gap: 10, alignItems: 'center' }}>
            <div className="in grow" style={{ minHeight: 46 }}>
              <Icon name="search" />
              <input
                type="search"
                placeholder="Cari transaksi"
                aria-label="Cari transaksi"
                value={search}
                data-testid="history-search"
                onChange={(e) => setSearch(e.target.value)}
              />
            </div>
            <button
              type="button"
              className="ib"
              aria-label="Filter transaksi"
              data-testid="history-filter-btn"
              onClick={() => setFilterOpen(true)}
            >
              <Icon name="sliders-horizontal" />
            </button>
          </div>

          <div className="chips">
            <button
              type="button"
              className={cx('chip', filters.month && 'on')}
              onClick={() => setFilterOpen(true)}
            >
              {filters.month ? formatMonthLabel(filters.month) : 'Semua periode'}
              <Icon name="chevron-down" size="xs" />
            </button>
            <button
              type="button"
              className={cx('chip', (filters.accountId || filters.accountCategory) && 'on')}
              onClick={() => setFilterOpen(true)}
            >
              {filters.accountId
                ? accountsMeta.find((a) => a.id === filters.accountId)?.name ?? 'Rekening'
                : 'Rekening'}
              <Icon name="chevron-down" size="xs" />
            </button>
            <button
              type="button"
              className={cx('chip', filters.budgetItemId && 'on')}
              onClick={() => setFilterOpen(true)}
            >
              {filters.budgetItemId
                ? mergedData?.items.find((i) => i.id === filters.budgetItemId)?.name ?? 'Pos'
                : 'Pos'}
              <Icon name="chevron-down" size="xs" />
            </button>
            <button
              type="button"
              className={cx('chip', filters.createdBy && 'on')}
              onClick={() => setFilterOpen(true)}
            >
              {filters.createdBy
                ? mergedData?.members.find((m) => m.userId === filters.createdBy)?.name ?? 'Pencatat'
                : 'Pencatat'}
              <Icon name="chevron-down" size="xs" />
            </button>
          </div>
        </>
      ) : null}

      {!isOnline ? (
        <div className="ban w" role="status">
          <Icon name="cloud-off" />
          <div className="grow">
            <b>Menampilkan riwayat tersimpan</b>
            <p>Perubahan baru akan disinkronkan saat kembali online.</p>
          </div>
        </div>
      ) : null}

      {filteredEvents.length === 0 ? (
        hasAnyFilter ? (
          <div className="state" data-testid="history-empty-search">
            <Illustration name="search" />
            <h2>Tidak ada transaksi yang cocok</h2>
            <p>Coba ubah kata kunci pencarian atau hapus filter yang aktif.</p>
            <button type="button" className="btn sec2" onClick={resetFilters}>
              Hapus filter
            </button>
          </div>
        ) : (
          <div className="state" data-testid="history-empty">
            <Illustration name="receipt" />
            <h2>Belum ada transaksi</h2>
            <p>Catat pengeluaran, pemasukan, atau transfer pertama keluarga di sini.</p>
            <Link className="btn" to="/catat">
              <Icon name="plus" />
              <span>Catat transaksi</span>
            </Link>
          </div>
        )
      ) : (
        <>
          {!compact ? <div className="only-d">{summaryCard}</div> : null}

          {/* Desktop Table */}
          <div className="only-d">
            <div className="card">
              <table className="tbl lft">
                <thead>
                  <tr>
                    <th className="l">Tanggal</th>
                    <th className="l">Transaksi</th>
                    <th className="l">Pos &amp; rekening</th>
                    <th className="l">Pencatat</th>
                    <th className="l">Jenis</th>
                    <th>Nominal</th>
                  </tr>
                </thead>
                <tbody>
                  {filteredEvents.map((evt) => {
                    const meta = KIND_META[evt.kind] ?? {
                      label: evt.kind,
                      badge: '',
                      tile: '',
                      icon: 'receipt',
                    }
                    const accountLabel =
                      evt.kind === 'transfer'
                        ? evt.entries
                            .map((e) => e.accountName)
                            .filter(Boolean)
                            .join(' → ')
                        : evt.entries[0]?.accountName ?? '—'
                    const contextLabel = evt.budgetItemName
                      ? `${evt.budgetItemName} · ${accountLabel}`
                      : accountLabel
                    const signedText =
                      evt.kind === 'transfer' || evt.kind === 'goal_allocation'
                        ? formatRupiah(evt.amount)
                        : evt.kind === 'expense'
                          ? `−${formatRupiah(evt.amount)}`
                          : `+${formatRupiah(evt.amount)}`

                    return (
                      <tr
                        key={evt.id}
                        style={{ opacity: evt.status === 'void' ? 0.55 : 1 }}
                      >
                        <td className="l">{formatDateShort(evt.occurredOn)}</td>
                        <td className="l">
                          <button
                            type="button"
                            className="lnk"
                            style={{ padding: 0, textAlign: 'left', font: 'inherit', fontWeight: 650 }}
                            data-testid={`history-row-${evt.id}`}
                            onClick={() => setDetailEvent(evt)}
                          >
                            {evt.description}
                          </button>
                        </td>
                        <td className="l">{contextLabel}</td>
                        <td className="l">{evt.createdByName}</td>
                        <td className="l">
                          <span className={cx('bdg', meta.badge)}>
                            {evt.status === 'void' ? 'Dibatalkan' : meta.label}
                          </span>
                        </td>
                        <td>
                          <b>{signedText}</b>
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>
          </div>

          {/* Mobile Grouped List */}
          <div className="col only-m">
            {groupedByDate.map((group) => (
              <div key={group.date} className="col" style={{ gap: 8 }}>
                <div className="sec">
                  <h2>{formatDateShort(group.date)}</h2>
                </div>
                <div className="card flush">
                  {group.events.map((evt) => {
                    const meta = KIND_META[evt.kind] ?? {
                      label: evt.kind,
                      badge: '',
                      tile: '',
                      icon: 'receipt',
                    }
                    const accountLabel =
                      evt.kind === 'transfer'
                        ? evt.entries
                            .map((e) => e.accountName)
                            .filter(Boolean)
                            .join(' → ')
                        : evt.entries[0]?.accountName ?? '—'
                    const subtext = [evt.budgetItemName, accountLabel, evt.createdByName]
                      .filter(Boolean)
                      .join(' · ')
                    const signedText =
                      evt.kind === 'transfer' || evt.kind === 'goal_allocation'
                        ? formatRupiah(evt.amount)
                        : evt.kind === 'expense'
                          ? `−${formatRupiah(evt.amount)}`
                          : `+${formatRupiah(evt.amount)}`

                    return (
                      <button
                        key={evt.id}
                        type="button"
                        className="row"
                        style={{
                          width: '100%',
                          textAlign: 'left',
                          opacity: evt.status === 'void' ? 0.55 : 1,
                        }}
                        onClick={() => setDetailEvent(evt)}
                      >
                        <span className={cx('tile', meta.tile)}>
                          <Icon name={meta.icon} />
                        </span>
                        <div className="grow">
                          <div className="rt">{evt.description}</div>
                          <div className="rs">{subtext}</div>
                        </div>
                        <div className="rr">
                          <span className={cx('v b', evt.kind === 'income' && 'pos')}>
                            {signedText}
                          </span>
                          {evt.kind === 'transfer' || evt.kind === 'income' || evt.kind === 'goal_allocation' ? (
                            <span className="xs muted">{meta.label}</span>
                          ) : null}
                        </div>
                      </button>
                    )
                  })}
                </div>
              </div>
            ))}
            {!compact ? summaryCard : null}
          </div>

          {!compact ? (
            <Link className="btn sec2" to="/pengaturan">
              <Icon name="download" />
              <span>Ekspor CSV</span>
            </Link>
          ) : null}
        </>
      )}

      <FilterSheet
        open={filterOpen}
        value={filters}
        accounts={accountsMeta}
        items={mergedData?.items ?? []}
        members={mergedData?.members ?? []}
        periods={mergedData?.periods ?? []}
        onApply={setFilters}
        onReset={resetFilters}
        onClose={() => setFilterOpen(false)}
      />

      <TransactionDetailSheet
        event={detailEvent}
        accounts={accountsMeta}
        onClose={() => setDetailEvent(null)}
        onEdit={(evt) => {
          setDetailEvent(null)
          setEditEvent(evt)
        }}
        onDelete={(evt) => {
          setDetailEvent(null)
          setDeleteEvent(evt)
        }}
      />

      <EditTransactionSheet
        event={editEvent}
        periods={mergedData?.periods ?? []}
        onClose={() => setEditEvent(null)}
        onSaved={refresh}
      />

      <DeleteTransactionSheet
        event={deleteEvent}
        onClose={() => setDeleteEvent(null)}
        onDeleted={refresh}
      />
    </div>
  )
}
