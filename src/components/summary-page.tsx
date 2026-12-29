import { Link } from '@tanstack/react-router'
import { useCallback, useEffect, useMemo, useState } from 'react'
import { SummaryReportSheet, AddFundingSheet } from '@/components/budget/summary-report-sheets'
import { ConflictListPanel } from '@/components/conflict-cards'
import { Icon } from '@/components/icon'
import { Illustration } from '@/components/illustration'
import { useSession } from '@/components/providers/session-provider'
import { useSync } from '@/components/providers/sync-provider'
import { SyncStatusBanners, SyncStatusChip } from '@/components/sync-status-chip'
import { BottomSheet } from '@/components/ui/bottom-sheet'
import { apiFetch, ApiClientError, errorMessage } from '@/lib/api'
import { cx } from '@/lib/cx'
import { formatDateShort, formatMonthLabel } from '@/lib/format-date'
import { applyOutboxToSummary } from '@/lib/provisional'
import { getCachedView, setCachedView } from '@/lib/view-cache'
import { formatRupiah, formatRupiahSigned } from '@/shared/format'
import type { BudgetItemView } from '@/shared/phase3'
import type {
  GoalView,
  HouseholdSummaryView,
  SummaryAttentionKind,
} from '@/shared/phase4'

const ATTENTION_ICON: Record<SummaryAttentionKind, { icon: string; tone: 'w' | 'r' }> = {
  over_initial: { icon: 'alert-triangle', tone: 'r' },
  over_current: { icon: 'alert-triangle', tone: 'r' },
  stale: { icon: 'clock', tone: 'w' },
  unreported: { icon: 'clock', tone: 'w' },
  needs_review: { icon: 'alert-circle', tone: 'w' },
  goal_deposit_partial: { icon: 'target', tone: 'w' },
  goal_deposit_not_started: { icon: 'target', tone: 'w' },
  account_unchecked: { icon: 'wallet', tone: 'w' },
  account_shortfall: { icon: 'alert-triangle', tone: 'r' },
}

function goalPlanBadge(goal: GoalView): { label: string; cls: string } {
  switch (goal.depositPlan.status) {
    case 'complete':
      return { label: 'Sesuai rencana', cls: 'bdg g' }
    case 'partial':
      return { label: 'Setoran sebagian', cls: 'bdg w' }
    case 'not_started':
      return { label: 'Belum dialokasikan', cls: 'bdg w' }
    default:
      return { label: 'Aktif', cls: 'bdg' }
  }
}

export function SummaryPage() {
  const { refresh: refreshSession } = useSession()
  void refreshSession
  const {
    outbox,
    saveSnapshot,
    loadSnapshot,
    snapshotsTick,
    markOfflineFromNetworkError,
  } = useSync()

  const [month, setMonth] = useState<string | null>(null)
  const initialUrl = '/api/summary'
  const [workspace, setWorkspace] = useState<HouseholdSummaryView | null>(
    () => getCachedView<HouseholdSummaryView>(initialUrl) ?? null,
  )
  const [loading, setLoading] = useState(() => !getCachedView(initialUrl))
  const [error, setError] = useState<string | null>(null)
  const [tick, setTick] = useState(0)

  const [monthSheetOpen, setMonthSheetOpen] = useState(false)
  const [reportItem, setReportItem] = useState<BudgetItemView | null>(null)
  const [fundingItem, setFundingItem] = useState<BudgetItemView | null>(null)

  const reload = useCallback(() => setTick((v) => v + 1), [])

  useEffect(() => {
    let active = true
    const url = month ? `/api/summary?month=${encodeURIComponent(month)}` : '/api/summary'
    apiFetch<HouseholdSummaryView>(url)
      .then((data) => {
        if (!active) return
        setWorkspace(data)
        setCachedView(url, data)
        if (!month) void saveSnapshot('summary', data)
        setError(null)
        setLoading(false)
      })
      .catch(async (err: unknown) => {
        if (!active) return
        if (!(err instanceof ApiClientError)) {
          markOfflineFromNetworkError()
          const cached = await loadSnapshot('summary')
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

  const effective = useMemo(() => {
    if (!workspace) return null
    return applyOutboxToSummary(workspace, outbox)
  }, [workspace, outbox])
  const effectiveSummary = effective?.summary ?? null

  function retryLoad() {
    setLoading(true)
    setError(null)
    reload()
  }

  if (loading && !effectiveSummary) {
    return (
      <div className="col" aria-busy="true">
        <div className="month">
          <div className="sk" style={{ width: 160, height: 32 }} />
          <div className="sk" style={{ width: 96, height: 26 }} />
        </div>
        <div className="cols">
          <div className="col">
            <div className="card">
              <div className="sk" style={{ height: 180 }} />
            </div>
            <div className="card">
              <div className="sk" style={{ height: 100 }} />
            </div>
          </div>
          <div className="col">
            <div className="card">
              <div className="sk" style={{ height: 200 }} />
            </div>
          </div>
        </div>
      </div>
    )
  }

  if (error && !effectiveSummary) {
    return (
      <div className="state">
        <Illustration name="cloud" />
        <h2 style={{ marginTop: 12 }}>Gagal memuat ringkasan</h2>
        <p className="muted" style={{ marginTop: 6 }}>
          {error}
        </p>
        <button type="button" className="btn pri" style={{ marginTop: 16 }} onClick={retryLoad}>
          Coba lagi
        </button>
      </div>
    )
  }

  if (!effectiveSummary) return null

  const {
    totals,
    completeness,
    separation,
    goalPlanTotals,
    goalCards,
    attention,
    items,
    accounts,
    periods,
    period,
    today,
  } = effectiveSummary
  const activeMonth = period?.month ?? effectiveSummary.month
  const monthLabel = formatMonthLabel(activeMonth)
  const isClosed = period?.status === 'closed'
  const budgetRemaining = totals.consumptionPlan - totals.reportedConsumptionRealization
  const consumptionPct =
    totals.consumptionPlan > 0
      ? Math.min(100, Math.round((totals.reportedConsumptionRealization / totals.consumptionPlan) * 100))
      : 0
  const goalPct =
    goalPlanTotals.plannedAmount > 0
      ? Math.min(100, Math.round((goalPlanTotals.actualAllocatedAmount / goalPlanTotals.plannedAmount) * 100))
      : 0
  const revisionDiff = totals.consumptionPlan - totals.consumptionInitial
  const varianceToInitial = totals.consumptionInitial - totals.reportedConsumptionRealization
  const firstUnreportedItem =
    items.find(
      (item) =>
        item.kind !== 'goal_deposit' &&
        (item.mode === 'summary_total' || item.mode === 'summary_pocket') &&
        (item.unreported || item.stale || item.needsReview),
    ) ?? null

  return (
    <>
      <div className="month">
        <button
          type="button"
          className="m"
          onClick={() => setMonthSheetOpen(true)}
          aria-label={`Pilih bulan, saat ini ${monthLabel}`}
        >
          <Icon name="calendar" size="s" />
          {monthLabel}
          <Icon name="chevron-down" size="s" />
        </button>
        <SyncStatusChip />
      </div>

      <SyncStatusBanners />
      <ConflictListPanel />

      {!period ? (
        <div className="card">
          <div className="state">
            <Illustration name="calendar" />
            <h2 style={{ marginTop: 12 }}>Periode {monthLabel} belum dibuat</h2>
            <p className="muted" style={{ marginTop: 6 }}>
              Buat periode budget terlebih dahulu atau salin struktur pos dari bulan sebelumnya.
            </p>
            <Link to="/budget" className="btn pri" style={{ marginTop: 14 }}>
              Buka Budget Bulanan
            </Link>
          </div>
        </div>
      ) : (
        <>
          {!completeness.complete ? (
            <div className="ban w" role="status">
              <Icon name="alert-triangle" />
              <div className="grow">
                <b>
                  {completeness.unreportedCount > 0
                    ? `${completeness.unreportedCount} pos belum dilaporkan; total belum lengkap`
                    : 'Beberapa pos atau rekening perlu diperbarui'}
                </b>
                <p>
                  {completeness.messages[0] ??
                    'Angka di bawah hanya memuat pemakaian dan pengecekan yang sudah tercatat.'}
                </p>
                {firstUnreportedItem && !isClosed ? (
                  <button
                    type="button"
                    className="act"
                    style={{ background: 'none', border: 0, padding: 0, cursor: 'pointer' }}
                    onClick={() => setReportItem(firstUnreportedItem)}
                  >
                    Perbarui pemakaian
                  </button>
                ) : (
                  <Link className="act" to="/budget">
                    Lihat di Budget
                  </Link>
                )}
              </div>
            </div>
          ) : null}

          <div className="cols">
            <div className="col">
              <div className="card hero">
                <div>
                  <div className="hrow">
                    <span className="lbl">Selisih budget</span>
                    <span className={cx('bdg', completeness.complete && 'g')}>
                      <Icon name={completeness.complete ? 'check' : 'clock'} size="xs" />
                      {completeness.complete ? 'Lengkap' : 'Belum lengkap'}
                    </span>
                  </div>
                  <div
                    className={cx('big num', budgetRemaining < 0 && 'neg')}
                    style={{ marginTop: 6 }}
                  >
                    {formatRupiahSigned(budgetRemaining)}
                  </div>
                  <p className="sm muted" style={{ marginTop: 6 }}>
                    Termasuk pemakaian yang dilaporkan
                    {completeness.latestReportDate
                      ? ` · diperbarui ${formatDateShort(completeness.latestReportDate)}`
                      : ''}
                  </p>
                </div>

                <div
                  className={cx('bar', budgetRemaining < 0 && 'r')}
                  role="img"
                  aria-label={`Pemakaian budget: ${consumptionPct}%`}
                >
                  <i style={{ width: `${consumptionPct}%` }} />
                </div>

                <div className="grid2 g4">
                  <div className="stat">
                    <span className="k">Rencana awal</span>
                    <span className="v">{formatRupiah(totals.consumptionInitial)}</span>
                  </div>
                  <div className="stat">
                    <span className="k">Budget berjalan</span>
                    <span className="v">{formatRupiah(totals.consumptionPlan)}</span>
                  </div>
                  <div className="stat">
                    <span className="k">Realisasi</span>
                    <span className="v">{formatRupiah(totals.reportedConsumptionRealization)}</span>
                  </div>
                  <div className="stat">
                    <span className="k">Selisih terhadap awal</span>
                    <span className={cx('v', varianceToInitial < 0 && 'neg')}>
                      {formatRupiahSigned(varianceToInitial)}
                    </span>
                  </div>
                </div>

                <hr className="sep" />
                <p className="xs muted">
                  Budget berjalan = rencana awal
                  {revisionDiff !== 0 ? ` ${revisionDiff > 0 ? '+' : '−'} revisi ${formatRupiah(Math.abs(revisionDiff))}` : ''}.
                  Sisa budget tidak selalu sama dengan sisa uang.
                </p>
              </div>

              <div className="card">
                <div className="hrow">
                  <h2>Pemasukan</h2>
                  <Link className="lnk" to="/catat">
                    <Icon name="plus" size="s" />
                    Catat
                  </Link>
                </div>
                <div className="grid2">
                  <div className="stat">
                    <span className="k">Pemasukan tercatat</span>
                    <span className="v">{formatRupiah(separation.recordedIncome)}</span>
                  </div>
                  <div className="stat">
                    <span className="k">Belum dialokasikan</span>
                    <span className="v">{formatRupiahSigned(separation.unallocatedIncome)}</span>
                  </div>
                </div>
              </div>

              <div className="card">
                <h2>Setoran tujuan bulan ini</h2>
                <div className="grid2">
                  <div className="stat">
                    <span className="k">Rencana setoran</span>
                    <span className="v">{formatRupiah(goalPlanTotals.plannedAmount)}</span>
                  </div>
                  <div className="stat">
                    <span className="k">Alokasi aktual</span>
                    <span className="v">{formatRupiah(goalPlanTotals.actualAllocatedAmount)}</span>
                  </div>
                </div>
                <div
                  className="bar a"
                  role="img"
                  aria-label={`Realisasi setoran: ${goalPct}%`}
                >
                  <i style={{ width: `${goalPct}%` }} />
                </div>
                <p className="note">
                  <Icon name="info" size="s" />
                  <span>Setoran tujuan dipisahkan dari total belanja.</span>
                </p>
              </div>

              <div className="card flush">
                <Link className="row" to="/riwayat">
                  <span className="tile">
                    <Icon name="receipt" />
                  </span>
                  <span className="grow">
                    <span className="rt">Riwayat transaksi</span>
                    <span className="rs">Cari dan filter catatan detail</span>
                  </span>
                  <Icon name="chevron-right" size="s" className="chev" />
                </Link>
                <Link className="row" to="/budget" search={{ tab: 'review' }}>
                  <span className="tile">
                    <Icon name="clipboard-check" />
                  </span>
                  <span className="grow">
                    <span className="rt">Review bulan</span>
                    <span className="rs">Periksa kelengkapan sebelum tutup bulan</span>
                  </span>
                  <Icon name="chevron-right" size="s" className="chev" />
                </Link>
              </div>
            </div>

            <div className="col">
              <div className="sec">
                <h2>Perlu perhatian</h2>
              </div>

              {attention.length === 0 ? (
                <div className="card">
                  <div className="state">
                    <Illustration name="done" />
                    <h3 style={{ marginTop: 10 }}>Semua terkendali</h3>
                    <p className="muted" style={{ marginTop: 4 }}>
                      Tidak ada pos yang terlewat atau rekening yang perlu diperiksa saat ini.
                    </p>
                  </div>
                </div>
              ) : (
                <div className="card flush">
                  {attention.map((item) => {
                    const meta = ATTENTION_ICON[item.kind] ?? { icon: 'alert-circle', tone: 'w' }
                    const linkedItem = item.itemId
                      ? items.find((i) => i.id === item.itemId) ?? null
                      : null
                    const canOpenSummary =
                      linkedItem &&
                      !isClosed &&
                      (linkedItem.mode === 'summary_total' || linkedItem.mode === 'summary_pocket')

                    if (canOpenSummary) {
                      return (
                        <button
                          key={item.id}
                          type="button"
                          className="row"
                          style={{ width: '100%', textAlign: 'left', cursor: 'pointer' }}
                          onClick={() => setReportItem(linkedItem)}
                        >
                          <span className={cx('tile', meta.tone)}>
                            <Icon name={meta.icon} />
                          </span>
                          <span className="grow">
                            <span className="rt">{item.title}</span>
                            <span className="rs">{item.detail}</span>
                          </span>
                          {item.amount !== null ? (
                            <span className="rr">
                              <span className="v b">{formatRupiahSigned(item.amount)}</span>
                            </span>
                          ) : (
                            <Icon name="chevron-right" size="s" className="chev" />
                          )}
                        </button>
                      )
                    }

                    return (
                      <Link key={item.id} to={item.href} className="row">
                        <span className={cx('tile', meta.tone)}>
                          <Icon name={meta.icon} />
                        </span>
                        <span className="grow">
                          <span className="rt">{item.title}</span>
                          <span className="rs">{item.detail}</span>
                        </span>
                        {item.amount !== null ? (
                          <span className="rr">
                            <span className="v b">{formatRupiahSigned(item.amount)}</span>
                          </span>
                        ) : (
                          <Icon name="chevron-right" size="s" className="chev" />
                        )}
                      </Link>
                    )
                  })}
                </div>
              )}

              <div className="sec">
                <h2>Progres tujuan</h2>
                <Link to="/tujuan">
                  Semua
                  <Icon name="chevron-right" size="s" />
                </Link>
              </div>

              {goalCards.length === 0 ? (
                <div className="card">
                  <p className="muted">Belum ada tujuan finansial aktif.</p>
                </div>
              ) : (
                <div className="card flush">
                  {goalCards.slice(0, 4).map((goal) => {
                    const badge = goalPlanBadge(goal)
                    const pct = goal.progressPercent ?? 0
                    return (
                      <Link key={goal.id} to="/tujuan" className="row">
                        <span className="tile g">
                          <Icon name="target" />
                        </span>
                        <div className="grow">
                          <div className="hrow">
                            <span className="rt grow">{goal.name}</span>
                            <span className={badge.cls}>{badge.label}</span>
                          </div>
                          <div className="rs" style={{ marginTop: 4 }}>
                            Terkumpul {formatRupiah(goal.allocatedAmount)}
                            {goal.targetAmount ? ` dari ${formatRupiah(goal.targetAmount)}` : ''}
                          </div>
                          {goal.targetAmount ? (
                            <div className="bar g" style={{ marginTop: 6, height: 6 }}>
                              <i style={{ width: `${Math.min(100, pct)}%` }} />
                            </div>
                          ) : null}
                        </div>
                      </Link>
                    )
                  })}
                </div>
              )}
            </div>
          </div>
        </>
      )}

      {/* Pilih Bulan Sheet */}
      <BottomSheet
        open={monthSheetOpen}
        onClose={() => setMonthSheetOpen(false)}
        title="Pilih bulan"
        testId="sheet-choose-month"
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
                  setMonthSheetOpen(false)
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

      {/* Pembaruan Ringkas Sheets */}
      <SummaryReportSheet
        item={reportItem}
        accounts={accounts}
        today={today}
        monthLabel={monthLabel}
        isClosed={isClosed}
        onClose={() => setReportItem(null)}
        onSaved={reload}
        onOpenFunding={(item) => {
          setReportItem(null)
          setFundingItem(item)
        }}
      />

      <AddFundingSheet
        item={fundingItem}
        accounts={accounts}
        today={today}
        onClose={() => setFundingItem(null)}
        onFunded={reload}
      />
    </>
  )
}
