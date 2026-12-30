import { Link, useSearch } from '@tanstack/react-router'
import { useCallback, useEffect, useMemo, useState } from 'react'
import { EntityAuditModal } from '@/components/audit-panel'
import {
  BudgetItemDetailSheet,
  BudgetItemFormSheet,
  ChangeModeSheet,
  CreatePeriodSheet,
  itemModeLabel,
  itemOwnerLabel,
  RevisiSheet,
} from '@/components/budget/budget-sheets'
import { AddFundingSheet, SummaryReportSheet } from '@/components/budget/summary-report-sheets'
import { ReviewPanel } from '@/components/budget/review-panel'
import { Icon } from '@/components/icon'
import { Illustration } from '@/components/illustration'
import { useSync } from '@/components/providers/sync-provider'
import { SyncStatusBanners, SyncStatusChip } from '@/components/sync-status-chip'
import { BottomSheet } from '@/components/ui/bottom-sheet'
import { apiFetch, ApiClientError, errorMessage } from '@/lib/api'
import { cx } from '@/lib/cx'
import { formatDateShort, formatMonthLabel } from '@/lib/format-date'
import { getCachedView, setCachedView } from '@/lib/view-cache'
import { formatRupiah, formatRupiahSigned } from '@/shared/format'
import type { BudgetItemView, BudgetWorkspace } from '@/shared/phase3'

function itemIcon(item: BudgetItemView): string {
  if (item.kind === 'goal_deposit') return 'target'
  if (item.mode === 'summary_pocket') return 'wallet'
  if (item.mode === 'detail') return 'receipt'
  return 'clipboard-check'
}

function itemStatusBadge(item: BudgetItemView): { label: string; cls: string; icon?: string } {
  if (item.overCurrent) return { label: 'Melebihi budget', cls: 'bdg r' }
  if (item.overPlan) return { label: 'Melebihi awal', cls: 'bdg w' }
  if (item.stale || item.needsReview) {
    return { label: 'Perlu diperbarui', cls: 'bdg w', icon: 'clock' }
  }
  if (item.unreported || item.realization === null) return { label: 'Belum dilaporkan', cls: 'bdg o' }
  return { label: 'Dalam budget', cls: 'bdg g', icon: 'check' }
}

type BudgetTab = 'pemakaian' | 'rencana' | 'review'

type ActiveSheet =
  | { kind: 'month' }
  | { kind: 'create-period' }
  | { kind: 'create-item' }
  | { kind: 'edit-item'; item: BudgetItemView }
  | { kind: 'detail-item'; item: BudgetItemView }
  | { kind: 'report-item'; item: BudgetItemView }
  | { kind: 'funding-item'; item: BudgetItemView }
  | { kind: 'revisi-item'; item: BudgetItemView }
  | { kind: 'change-mode'; item: BudgetItemView }
  | { kind: 'audit'; entityType: string; entityId: string; title: string }
  | null

export function BudgetPage() {
  const search = useSearch({ from: '/budget' })
  const { saveSnapshot, loadSnapshot, snapshotsTick, markOfflineFromNetworkError } = useSync()

  const [month, setMonth] = useState<string | null>(search.month ?? null)
  const [tab, setTab] = useState<BudgetTab>(
    search.tab === 'review' ? 'review' : search.tab === 'rencana' ? 'rencana' : 'pemakaian',
  )
  const initialUrl = month ? `/api/budget?month=${encodeURIComponent(month)}` : '/api/budget'
  const [workspace, setWorkspace] = useState<BudgetWorkspace | null>(
    () => getCachedView<BudgetWorkspace>(initialUrl) ?? null,
  )
  const [loading, setLoading] = useState(() => !getCachedView(initialUrl))
  const [error, setError] = useState<string | null>(null)
  const [tick, setTick] = useState(0)
  const [sheet, setSheet] = useState<ActiveSheet>(null)

  const reload = useCallback(() => setTick((v) => v + 1), [])

  useEffect(() => {
    let active = true
    const url = month ? `/api/budget?month=${encodeURIComponent(month)}` : '/api/budget'
    apiFetch<BudgetWorkspace>(url)
      .then((data) => {
        if (!active) return
        setWorkspace(data)
        setCachedView(url, data)
        if (!month) void saveSnapshot('budget', data)
        setError(null)
        setLoading(false)
      })
      .catch(async (err: unknown) => {
        if (!active) return
        if (!(err instanceof ApiClientError)) {
          markOfflineFromNetworkError()
          const cached = await loadSnapshot('budget')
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
  }, [month, tick, snapshotsTick, saveSnapshot, loadSnapshot, markOfflineFromNetworkError])

  const consumptionItems = useMemo(
    () => (workspace?.items ?? []).filter((item) => item.kind !== 'goal_deposit'),
    [workspace?.items],
  )
  const goalDepositItems = useMemo(
    () => (workspace?.items ?? []).filter((item) => item.kind === 'goal_deposit'),
    [workspace?.items],
  )

  function retryLoad() {
    setLoading(true)
    setError(null)
    reload()
  }

  if (loading && !workspace) {
    return (
      <div className="col" aria-busy="true">
        <div className="month">
          <div className="sk" style={{ width: 160, height: 32 }} />
          <div className="sk" style={{ width: 96, height: 26 }} />
        </div>
        <div className="card">
          <div className="sk" style={{ height: 260 }} />
        </div>
      </div>
    )
  }

  if (error && !workspace) {
    return (
      <div className="state">
        <Illustration name="cloud" />
        <h2 style={{ marginTop: 12 }}>Gagal memuat budget</h2>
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

  const activeMonth = workspace.period?.month ?? workspace.month
  const monthLabel = formatMonthLabel(activeMonth)
  const isClosed = workspace.period?.status === 'closed'
  const { totals, periods, period, accounts, members, goals, today } = workspace
  const revisionTotal = totals.consumptionPlan - totals.consumptionInitial
  const budgetRemaining = totals.consumptionPlan - totals.reportedConsumptionRealization
  const pct =
    totals.consumptionPlan > 0
      ? Math.min(100, Math.round((totals.reportedConsumptionRealization / totals.consumptionPlan) * 100))
      : 0

  return (
    <>
      <div className="month">
        <button
          type="button"
          className="m"
          onClick={() => setSheet({ kind: 'month' })}
          aria-label={`Pilih bulan, saat ini ${monthLabel}`}
        >
          <Icon name="calendar" size="s" />
          {monthLabel}
          <Icon name="chevron-down" size="s" />
        </button>
        <SyncStatusChip />
      </div>

      <SyncStatusBanners />

      {!period ? (
        <div className="card">
          <div className="state">
            <Illustration name="board" />
            <h2 style={{ marginTop: 12 }}>Belum ada budget untuk {monthLabel}</h2>
            <p className="muted" style={{ marginTop: 6 }}>
              Buat periode budget bulan ini dari awal atau salin daftar pos dari bulan sebelumnya.
            </p>
            <button
              type="button"
              className="btn pri"
              style={{ marginTop: 14 }}
              onClick={() => setSheet({ kind: 'create-period' })}
            >
              Buat periode {monthLabel}
            </button>
          </div>
        </div>
      ) : (
        <>
          {isClosed && tab !== 'review' ? (
            <div className="ban g" role="status">
              <Icon name="lock" />
              <div className="grow">
                <b>Periode {monthLabel} sudah ditutup</b>
                <p>Semua pos dan transaksi di bulan ini bersifat baca-saja untuk menjaga arsip.</p>
                <button
                  type="button"
                  className="act"
                  onClick={() => setTab('review')}
                >
                  Lihat review / buka ulang
                </button>
              </div>
            </div>
          ) : null}

          <div className="seg2" role="tablist" aria-label="Tampilan budget">
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'pemakaian'}
              className={cx(tab === 'pemakaian' && 'on')}
              onClick={() => setTab('pemakaian')}
            >
              Pemakaian
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'rencana'}
              className={cx(tab === 'rencana' && 'on')}
              onClick={() => setTab('rencana')}
            >
              Rencana
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'review'}
              className={cx(tab === 'review' && 'on')}
              data-testid="budget-tab-review"
              onClick={() => setTab('review')}
            >
              Review
            </button>
          </div>

          {tab === 'review' ? (
            <ReviewPanel
              workspace={workspace}
              onChanged={reload}
              onGoToPemakaian={() => setTab('pemakaian')}
            />
          ) : tab === 'pemakaian' ? (
            <>
              {/* Desktop Table */}
              <div className="only-d">
                <div className="sec">
                  <h2>Pos pemakaian ({consumptionItems.length})</h2>
                  {!isClosed ? (
                    <button
                      type="button"
                      className="btn pri sm"
                      onClick={() => setSheet({ kind: 'create-item' })}
                    >
                      <Icon name="plus" size="s" />
                      Tambah pos
                    </button>
                  ) : null}
                </div>

                {consumptionItems.length === 0 ? (
                  <div className="card">
                    <div className="state">
                      <Illustration name="board" />
                      <h3 style={{ marginTop: 12 }}>Belum ada pos pemakaian</h3>
                      <p className="muted" style={{ marginTop: 6 }}>
                        Tambahkan pos kebutuhan atau uang pegangan untuk mulai melacak budget bulan ini.
                      </p>
                      {!isClosed ? (
                        <button
                          type="button"
                          className="btn pri"
                          style={{ marginTop: 14 }}
                          onClick={() => setSheet({ kind: 'create-item' })}
                        >
                          Tambah pos
                        </button>
                      ) : null}
                    </div>
                  </div>
                ) : (
                  <div className="card">
                    <table className="tbl">
                      <thead>
                        <tr>
                          <th>Pos</th>
                          <th>Rencana awal</th>
                          <th>Revisi</th>
                          <th>Budget berjalan</th>
                          <th>Realisasi</th>
                          <th>Selisih</th>
                          <th>Status</th>
                        </tr>
                      </thead>
                      <tbody>
                        {consumptionItems.map((item) => {
                          const revDiff = item.currentBudget - item.plannedAmount
                          const badge = itemStatusBadge(item)
                          return (
                            <tr
                              key={item.id}
                              style={{ cursor: 'pointer' }}
                              onClick={() => setSheet({ kind: 'detail-item', item })}
                            >
                              <td>
                                <strong>{item.name}</strong>
                                <div className="xs muted">
                                  {itemModeLabel(item)} · {itemOwnerLabel(item)}
                                </div>
                              </td>
                              <td>{formatRupiah(item.plannedAmount)}</td>
                              <td>{revDiff === 0 ? '—' : formatRupiahSigned(revDiff)}</td>
                              <td>{formatRupiah(item.currentBudget)}</td>
                              <td>
                                {!item.unreported && item.realization !== null ? (
                                  <>
                                    {formatRupiah(item.realization)}
                                    {item.reportConditionDate ? (
                                      <div className="xs muted">
                                        Dilaporkan {formatDateShort(item.reportConditionDate)}
                                      </div>
                                    ) : null}
                                  </>
                                ) : (
                                  <span className="bdg o">Belum dilaporkan</span>
                                )}
                              </td>
                              <td>
                                {item.varianceToCurrent !== null ? (
                                  <span className={cx(item.varianceToCurrent < 0 && 'neg b')}>
                                    {formatRupiahSigned(item.varianceToCurrent)}
                                  </span>
                                ) : (
                                  <span className="muted">Belum diketahui</span>
                                )}
                              </td>
                              <td>
                                <span className={badge.cls}>
                                  {badge.icon ? <Icon name={badge.icon} size="xs" /> : null}
                                  {badge.label}
                                </span>
                              </td>
                            </tr>
                          )
                        })}
                        <tr className="tot">
                          <td>Total</td>
                          <td>{formatRupiah(totals.consumptionInitial)}</td>
                          <td>{revisionTotal === 0 ? '—' : formatRupiahSigned(revisionTotal)}</td>
                          <td>{formatRupiah(totals.consumptionPlan)}</td>
                          <td>{formatRupiah(totals.reportedConsumptionRealization)}</td>
                          <td className={cx(budgetRemaining < 0 && 'neg')}>
                            {formatRupiahSigned(budgetRemaining)}
                          </td>
                          <td />
                        </tr>
                      </tbody>
                    </table>
                  </div>
                )}
              </div>

              {/* Mobile Cards */}
              <div className="col only-m">
                <div className="card">
                  <div className="grid2">
                    <div className="stat">
                      <span className="k">Realisasi</span>
                      <span className="v">{formatRupiah(totals.reportedConsumptionRealization)}</span>
                    </div>
                    <div className="stat">
                      <span className="k">Budget berjalan</span>
                      <span className="v">{formatRupiah(totals.consumptionPlan)}</span>
                    </div>
                  </div>
                  <div
                    className={cx('bar', budgetRemaining < 0 && 'r')}
                    role="img"
                    aria-label={`Progres: ${pct}%`}
                  >
                    <i style={{ width: `${pct}%` }} />
                  </div>
                  <p className="xs muted">
                    Sisa budget: {formatRupiahSigned(budgetRemaining)}
                  </p>
                </div>

                <div className="sec">
                  <h2>Pos pemakaian</h2>
                  {!isClosed ? (
                    <button
                      type="button"
                      className="lnk"
                      style={{ background: 'none', border: 0, cursor: 'pointer', display: 'inline-flex', alignItems: 'center', gap: 2 }}
                      onClick={() => setSheet({ kind: 'create-item' })}
                    >
                      Tambah
                      <Icon name="chevron-right" size="s" />
                    </button>
                  ) : (
                    <Link to="/riwayat">
                      Riwayat
                      <Icon name="chevron-right" size="s" />
                    </Link>
                  )}
                </div>

                {consumptionItems.length === 0 ? (
                  <div className="card">
                    <div className="state">
                      <Illustration name="board" />
                      <h3 style={{ marginTop: 12 }}>Belum ada pos pemakaian</h3>
                      {!isClosed ? (
                        <button
                          type="button"
                          className="btn pri"
                          style={{ marginTop: 14 }}
                          onClick={() => setSheet({ kind: 'create-item' })}
                        >
                          Tambah pos
                        </button>
                      ) : null}
                    </div>
                  </div>
                ) : (
                  consumptionItems.map((item) => {
                    const badge = itemStatusBadge(item)
                    const itemPct =
                      item.currentBudget > 0 && item.realization !== null
                        ? Math.min(100, Math.round((item.realization / item.currentBudget) * 100))
                        : 0
                    return (
                      <div key={item.id} className="card">
                        <div className="item">
                          <div className="hrow">
                            <div className="hrow start" style={{ gap: 12 }}>
                              <span className="tile">
                                <Icon name={itemIcon(item)} />
                              </span>
                              <div className="grow">
                                <h3>
                                  <button
                                    type="button"
                                    style={{
                                      background: 'none',
                                      border: 0,
                                      padding: 0,
                                      font: 'inherit',
                                      color: 'inherit',
                                      textAlign: 'left',
                                      cursor: 'pointer',
                                    }}
                                    onClick={() => setSheet({ kind: 'detail-item', item })}
                                  >
                                    {item.name}
                                  </button>
                                </h3>
                                <div className="xs muted">
                                  {itemModeLabel(item)} · {itemOwnerLabel(item)}
                                </div>
                              </div>
                            </div>
                            <button
                              type="button"
                              className="ib"
                              style={{ margin: '-8px -12px -8px 0', color: 'var(--faint)' }}
                              aria-label={`Buka ${item.name}`}
                              onClick={() => setSheet({ kind: 'detail-item', item })}
                            >
                              <Icon name="chevron-right" size="s" />
                            </button>
                          </div>

                          <div
                            className={cx('bar', item.overCurrent && 'r')}
                            role="img"
                            aria-label={`Pemakaian budget: ${itemPct}%`}
                          >
                            <i style={{ width: `${itemPct}%` }} />
                          </div>

                          <div className="grid2">
                            <div className="stat">
                              <span className="k">Budget</span>
                              <span className="v">{formatRupiah(item.currentBudget)}</span>
                            </div>
                            <div className="stat">
                              <span className="k">
                                {!item.unreported && item.realization !== null ? 'Realisasi' : 'Status'}
                              </span>
                              <span className={cx('v', item.overCurrent && 'neg')}>
                                {!item.unreported && item.realization !== null
                                  ? formatRupiah(item.realization)
                                  : 'Belum dilaporkan'}
                              </span>
                            </div>
                          </div>

                          <div className="wrap">
                            <span className={badge.cls}>
                              {badge.icon ? <Icon name={badge.icon} size="xs" /> : null}
                              {badge.label}
                            </span>
                            {item.varianceToCurrent !== null ? (
                              <span className="bdg">
                                Sisa {formatRupiahSigned(item.varianceToCurrent)}
                              </span>
                            ) : null}
                          </div>
                        </div>
                      </div>
                    )
                  })
                )}
              </div>

              {/* Goal Deposit Items */}
              {goalDepositItems.length > 0 ? (
                <div className="col" style={{ marginTop: 16 }}>
                  <div className="sec">
                    <h2>Rencana setoran tujuan ({goalDepositItems.length})</h2>
                    <Link to="/tujuan">
                      Buka Tujuan
                      <Icon name="chevron-right" size="s" />
                    </Link>
                  </div>
                  <div className="card flush">
                    {goalDepositItems.map((item) => (
                      <button
                        key={item.id}
                        type="button"
                        className="row"
                        style={{ width: '100%', textAlign: 'left', cursor: 'pointer' }}
                        onClick={() => setSheet({ kind: 'detail-item', item })}
                      >
                        <span className="tile g">
                          <Icon name="target" />
                        </span>
                        <span className="grow">
                          <span className="rt">{item.name}</span>
                          <span className="rs">
                            Setoran tujuan · {itemOwnerLabel(item)} ·{' '}
                            {(item.realization ?? 0) >= item.currentBudget
                              ? 'Tercapai'
                              : (item.realization ?? 0) > 0
                                ? `Tersetor ${formatRupiah(item.realization ?? 0)}`
                                : 'Belum disetor'}
                          </span>
                        </span>
                        <span className="rr">
                          <span className="v b">{formatRupiah(item.currentBudget)}</span>
                        </span>
                      </button>
                    ))}
                  </div>
                </div>
              ) : null}
            </>
          ) : (
            /* Tab Rencana (budget-rencana) */
            <div className="col">
              <div className="card">
                <div className="grid2">
                  <div className="stat">
                    <span className="k">Total rencana belanja</span>
                    <span className="v">{formatRupiah(totals.consumptionInitial)}</span>
                  </div>
                  <div className="stat">
                    <span className="k">Rencana setoran tujuan</span>
                    <span className="v">
                      {formatRupiah(
                        goalDepositItems.reduce((sum, i) => sum + i.currentBudget, 0),
                      )}
                    </span>
                  </div>
                </div>
              </div>

              <div className="sec">
                <h2>Daftar pos ({workspace.items.length})</h2>
                {!isClosed ? (
                  <button
                    type="button"
                    className="btn pri sm"
                    onClick={() => setSheet({ kind: 'create-item' })}
                  >
                    <Icon name="plus" size="s" />
                    Tambah pos
                  </button>
                ) : null}
              </div>

              {workspace.items.length === 0 ? (
                <div className="card">
                  <div className="state">
                    <Illustration name="board" />
                    <h3 style={{ marginTop: 12 }}>Belum ada pos rencana</h3>
                    <p className="muted" style={{ marginTop: 6 }}>
                      Tambahkan pos kebutuhan, uang pegangan, atau setoran tujuan untuk menyusun
                      rencana bulan ini.
                    </p>
                    {!isClosed ? (
                      <button
                        type="button"
                        className="btn pri"
                        style={{ marginTop: 14 }}
                        onClick={() => setSheet({ kind: 'create-item' })}
                      >
                        Tambah pos
                      </button>
                    ) : null}
                  </div>
                </div>
              ) : (
                <div className="card flush">
                  {workspace.items.map((item) => (
                    <button
                      key={item.id}
                      type="button"
                      className="row"
                      style={{ width: '100%', textAlign: 'left', cursor: 'pointer' }}
                      onClick={() => setSheet({ kind: 'detail-item', item })}
                    >
                      <span className={cx('tile', item.kind === 'goal_deposit' && 'g')}>
                        <Icon name={itemIcon(item)} />
                      </span>
                      <span className="grow">
                        <span className="rt">{item.name}</span>
                        <span className="rs">
                          {itemModeLabel(item)} · {itemOwnerLabel(item)}
                        </span>
                      </span>
                      <span className="rr">
                        <span className="v b">{formatRupiah(item.currentBudget)}</span>
                        {item.currentBudget !== item.plannedAmount ? (
                          <span className="xs muted">
                            Awal {formatRupiah(item.plannedAmount)}
                          </span>
                        ) : null}
                      </span>
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}
        </>
      )}

      {/* Pilih Bulan Sheet */}
      <BottomSheet
        open={sheet?.kind === 'month'}
        onClose={() => setSheet(null)}
        title="Pilih bulan"
        testId="sheet-budget-month"
      >
        <div className="card flush">
          {periods.map((p) => {
            const active = p.month === activeMonth
            return (
              <button
                key={p.id}
                type="button"
                className="row"
                style={{ width: '100%', textAlign: 'left', cursor: 'pointer' }}
                onClick={() => {
                  setMonth(p.month)
                  setSheet(null)
                }}
              >
                <span className={cx('tile', active && 'g')}>
                  <Icon name="calendar" />
                </span>
                <span className="grow">
                  <span className="rt">{formatMonthLabel(p.month)}</span>
                  <span className="rs">
                    {p.status === 'closed'
                      ? 'Sudah ditutup'
                      : p.status === 'draft'
                        ? 'Draf'
                        : 'Bulan berjalan'}
                  </span>
                </span>
                {active ? <Icon name="check" size="s" /> : null}
              </button>
            )
          })}
        </div>
      </BottomSheet>

      <CreatePeriodSheet
        open={sheet?.kind === 'create-period'}
        month={activeMonth}
        periods={periods}
        onClose={() => setSheet(null)}
        onCreated={reload}
      />

      <BudgetItemFormSheet
        open={sheet?.kind === 'create-item' || sheet?.kind === 'edit-item'}
        periodId={period?.id ?? null}
        editItem={sheet?.kind === 'edit-item' ? sheet.item : null}
        members={members}
        accounts={accounts}
        goals={goals}
        onClose={() => setSheet(null)}
        onSaved={reload}
      />

      <BudgetItemDetailSheet
        item={sheet?.kind === 'detail-item' ? sheet.item : null}
        isClosed={isClosed}
        onClose={() => setSheet(null)}
        onUpdateReport={(item) => setSheet({ kind: 'report-item', item })}
        onAddFunding={(item) => setSheet({ kind: 'funding-item', item })}
        onOpenRevision={(item) => setSheet({ kind: 'revisi-item', item })}
        onChangeMode={(item) => setSheet({ kind: 'change-mode', item })}
        onEdit={(item) => setSheet({ kind: 'edit-item', item })}
        onOpenAudit={(item) =>
          setSheet({
            kind: 'audit',
            entityType: 'budget_item',
            entityId: item.id,
            title: item.name,
          })
        }
        onDeleted={reload}
      />

      <SummaryReportSheet
        item={sheet?.kind === 'report-item' ? sheet.item : null}
        accounts={accounts}
        today={today}
        monthLabel={monthLabel}
        isClosed={isClosed}
        onClose={() => setSheet(null)}
        onSaved={reload}
        onOpenFunding={(item) => setSheet({ kind: 'funding-item', item })}
      />

      <AddFundingSheet
        item={sheet?.kind === 'funding-item' ? sheet.item : null}
        accounts={accounts}
        today={today}
        onClose={() => setSheet(null)}
        onFunded={reload}
      />

      <RevisiSheet
        item={sheet?.kind === 'revisi-item' ? sheet.item : null}
        onClose={() => setSheet(null)}
        onRevised={reload}
      />

      <ChangeModeSheet
        item={sheet?.kind === 'change-mode' ? sheet.item : null}
        accounts={accounts}
        onClose={() => setSheet(null)}
        onChanged={reload}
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
