import { Link } from '@tanstack/react-router'
import { useCallback, useEffect, useState, type CSSProperties } from 'react'
import { Icon } from '@/components/icon'
import {
  ACCOUNT_TYPE_ICON,
  ACCOUNT_TYPE_LABEL,
  ITEM_KIND_ICON,
  ITEM_KIND_LABEL,
} from '@/components/phase3-labels'
import { useLocale } from '@/components/providers/locale-provider'
import { useSession } from '@/components/providers/session-provider'
import { useSync } from '@/components/providers/sync-provider'
import { ConflictListPanel } from '@/components/conflict-cards'
import { SyncStatusBanners, SyncStatusChip } from '@/components/sync-status-chip'
import { apiFetch, ApiClientError, errorMessage } from '@/lib/api'
import { formatDateShort, formatMonthLabel, formatMonthShort } from '@/lib/format-date'
import { initialsOf, memberRoleLabel } from '@/lib/people'
import { applyOutboxToSummary } from '@/lib/provisional'
import { formatRupiah, formatRupiahSigned } from '@/shared/format'
import type { BudgetWorkspace } from '@/shared/phase3'
import type {
  GoalView,
  HouseholdSummaryView,
  SummaryAttentionKind,
} from '@/shared/phase4'

const ATTENTION_META: Record<
  SummaryAttentionKind,
  { icon: string; label: string; tone: string; bg: string; color: string }
> = {
  over_initial: {
    icon: 'triangle-alert',
    label: 'Melewati awal',
    tone: 'danger',
    bg: 'var(--danger-soft)',
    color: 'var(--danger)',
  },
  over_current: {
    icon: 'triangle-alert',
    label: 'Melewati budget',
    tone: 'danger',
    bg: 'var(--danger-soft)',
    color: 'var(--danger)',
  },
  stale: {
    icon: 'clock',
    label: 'Perlu diperbarui',
    tone: 'warn',
    bg: 'var(--warn-soft)',
    color: 'var(--warn)',
  },
  unreported: {
    icon: 'alert-circle',
    label: 'Belum dilaporkan',
    tone: '',
    bg: 'var(--rail)',
    color: 'var(--ink-soft)',
  },
  needs_review: {
    icon: 'alert-circle',
    label: 'Perlu ditinjau',
    tone: 'warn',
    bg: 'var(--warn-soft)',
    color: 'var(--warn)',
  },
  goal_deposit_partial: {
    icon: 'target',
    label: 'Setoran sebagian',
    tone: 'warn',
    bg: 'var(--warn-soft)',
    color: 'var(--warn)',
  },
  goal_deposit_not_started: {
    icon: 'target',
    label: 'Belum dialokasikan',
    tone: 'warn',
    bg: 'var(--warn-soft)',
    color: 'var(--warn)',
  },
  account_unchecked: {
    icon: 'wallet',
    label: 'Perlu dicek',
    tone: 'warn',
    bg: 'var(--warn-soft)',
    color: 'var(--warn)',
  },
  account_shortfall: {
    icon: 'triangle-alert',
    label: 'Saldo kurang',
    tone: 'danger',
    bg: 'var(--danger-soft)',
    color: 'var(--danger)',
  },
}

function summaryModeLabel(item: BudgetWorkspace['items'][number]): string {
  if (item.kind === 'goal_deposit') return 'Setoran tujuan'
  if (item.mode === 'detail') return 'Detail'
  if (item.mode === 'summary_pocket') return 'Ringkas: Sisa dana'
  return 'Ringkas: Total'
}

function goalPlanBadge(goal: GoalView): { label: string; tone: string } {
  switch (goal.depositPlan.status) {
    case 'complete':
      return { label: 'Sesuai rencana', tone: 'ok' }
    case 'partial':
      return { label: 'Setoran sebagian', tone: 'warn' }
    case 'not_started':
      return { label: 'Belum dialokasikan', tone: 'warn' }
    default:
      return { label: 'Tanpa rencana', tone: '' }
  }
}

function goalCardInstruction(goal: GoalView): string {
  return goal.note ?? ''
}

export function SummaryPage() {
  const { t } = useLocale()
  const { me, refresh } = useSession()
  const {
    outbox,
    saveSnapshot,
    loadSnapshot,
    snapshotsTick,
    markOfflineFromNetworkError,
  } = useSync()
  const [workspace, setWorkspace] = useState<HouseholdSummaryView | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)

  const fetchWorkspace = useCallback(() => apiFetch<HouseholdSummaryView>('/api/summary'), [])

  useEffect(() => {
    let active = true
    fetchWorkspace()
      .then((data) => {
        if (!active) return
        setWorkspace(data)
        setError(null)
        setLoading(false)
        void saveSnapshot('summary', data)
      })
      .catch(async (err: unknown) => {
        if (!active) return
        if (err instanceof ApiClientError && err.code === 'FORBIDDEN' && err.details.reason === 'NO_HOUSEHOLD') {
          void refresh()
          return
        }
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
  }, [fetchWorkspace, loadSnapshot, markOfflineFromNetworkError, refresh, saveSnapshot, snapshotsTick])

  async function retryLoad() {
    setLoading(true)
    setError(null)
    try {
      const data = await fetchWorkspace()
      setWorkspace(data)
      void saveSnapshot('summary', data)
    } catch (err) {
      if (err instanceof ApiClientError && err.code === 'FORBIDDEN' && err.details.reason === 'NO_HOUSEHOLD') {
        await refresh()
        return
      }
      if (!(err instanceof ApiClientError)) {
        markOfflineFromNetworkError()
        const cached = await loadSnapshot('summary')
        if (cached) {
          setWorkspace(cached.data)
          setLoading(false)
          return
        }
      }
      setError(errorMessage(err))
    } finally {
      setLoading(false)
    }
  }

  const household = workspace?.household ?? me?.membership?.household
  const timezone = household?.timezone ?? 'Asia/Jakarta'
  const monthLabel = workspace ? formatMonthLabel(workspace.month) : ''

  if (loading && !workspace) {
    return (
      <div data-testid="summary-loading">
        <div className="topbar">
          <div>
            <h1>
              {t('Household Summary', 'Ringkasan Keluarga')} ·{' '}
              <span className="muted" style={{ fontWeight: 700 }}>
                {monthLabel}
              </span>
            </h1>
            <p className="topbar-sub">
              {household?.name ?? 'Ruang keluarga'} · {t('Timezone', 'Zona waktu')}: {timezone}
            </p>
          </div>
        </div>
        <div className="card pad stack">
          <div className="sk" style={{ height: 18, width: '38%' }} />
          <div className="sk" style={{ height: 14, width: '70%' }} />
          <div className="sk" style={{ height: 14, width: '55%' }} />
          <p className="muted">{t('Loading household summary...', 'Memuat ringkasan keluarga...')}</p>
        </div>
      </div>
    )
  }

  if (!workspace) {
    return (
      <div data-testid="summary-error">
        <div className="topbar">
          <div>
            <h1>
              {t('Household Summary', 'Ringkasan Keluarga')} ·{' '}
              <span className="muted" style={{ fontWeight: 700 }}>
                {monthLabel}
              </span>
            </h1>
            <p className="topbar-sub">
              {household?.name ?? 'Ruang keluarga'} · {t('Timezone', 'Zona waktu')}: {timezone}
            </p>
          </div>
        </div>
        <div className="card pad stack">
          <div className="banner danger" role="alert">
            <Icon name="alert-circle" />
            <div>{error ?? t('Summary could not be loaded.', 'Ringkasan tidak dapat dimuat.')}</div>
          </div>
          <div>
            <button type="button" className="btn" onClick={() => void retryLoad()}>
              <Icon name="refresh-cw" />
              {t('Try again', 'Coba lagi')}
            </button>
          </div>
        </div>
      </div>
    )
  }

  const provisional = applyOutboxToSummary(workspace, outbox)
  const viewWorkspace = provisional.summary
  const items = viewWorkspace.items
  const period = viewWorkspace.period
  const members = viewWorkspace.members
  const completeness = viewWorkspace.completeness
  const separation = viewWorkspace.separation
  const netWorth = viewWorkspace.netWorth
  const netWorthCompleteness = netWorth.completeness
  const remainingBudget = separation.consumptionPlan - separation.consumptionRealization
  const monthShort = formatMonthShort(viewWorkspace.month)

  function ownerLabel(ownerUserId: string | null): string {
    if (!ownerUserId) return 'Bersama'
    const name = members.find((member) => member.userId === ownerUserId)?.name ?? 'Anggota'
    return ownerUserId === me?.user.id ? `${name} (Anda)` : name
  }

  const uncoveredPeriodParts: string[] = []
  if (completeness.unreportedCount > 0) {
    uncoveredPeriodParts.push(`${completeness.unreportedCount} pos belum dilaporkan`)
  }
  if (completeness.staleCount > 0) {
    uncoveredPeriodParts.push(`${completeness.staleCount} laporan perlu diperbarui`)
  }
  if (completeness.needsReviewCount > 0) {
    uncoveredPeriodParts.push(`${completeness.needsReviewCount} laporan perlu ditinjau`)
  }

  return (
    <div data-testid="summary-page">
      <div className="topbar">
        <div>
          <h1>
            {t('Household Summary', 'Ringkasan Keluarga')} ·{' '}
            <span className="muted" style={{ fontWeight: 700 }}>
              {monthLabel}
            </span>
          </h1>
          <p className="topbar-sub">
            {workspace.household.name} · {t('Timezone', 'Zona waktu')}: {workspace.household.timezone}
          </p>
        </div>
        <div className="topbar-acts">
          <SyncStatusChip timezone={workspace.household.timezone} testId="summary-sync-chip" />
          <Link className="btn" to="/budget">
            <Icon name="check-square" />
            {t('Month review', 'Review bulan')}
          </Link>
          <Link className="btn" to="/pengaturan">
            <Icon name="settings" />
            {t('Settings', 'Pengaturan')}
          </Link>
          <Link className="btn primary" to="/catat">
            <Icon name="plus" />
            {t('+ Record', '+ Catat')}
          </Link>
        </div>
      </div>

      <div className="stack" style={{ marginBottom: 'var(--s4)' }}>
        <SyncStatusBanners
          timezone={workspace.household.timezone}
          provisionalCount={provisional.provisionalCount}
        />
        <ConflictListPanel timezone={workspace.household.timezone} />
      </div>

      <div className="banner info" style={{ marginBottom: 'var(--s4)' }}>
        <Icon name="info" />
        <div>
          <b>{t('Real data from your family space', 'Data nyata dari ruang keluarga kamu')}</b>
          <p className="muted" style={{ fontSize: 13 }}>
            {t(
              'Balances, plans, realizations, and report status come from your household database. Use Budget to arrange categories, Record for transactions and summary reports, and History to trace every mutation.',
              'Saldo, rencana, realisasi, dan status laporan berasal dari database ruang keluarga. Gunakan Budget untuk menyusun pos, Catat untuk transaksi dan laporan ringkas, serta Riwayat untuk menelusuri setiap mutasi.',
            )}
          </p>
        </div>
      </div>

      {/* Completeness banners come before every aggregate (FR-08). */}
      <div className="stack" style={{ marginBottom: 'var(--s4)' }}>
        {!completeness.complete ? (
          <div className="banner warn" data-testid="summary-completeness-banner">
            <Icon name="triangle-alert" />
            <div>
              <b>
                Kelengkapan data:{' '}
                {completeness.messages.length > 0 ? completeness.messages.join(' · ') : 'Data belum lengkap'}
              </b>
              <p className="muted" style={{ fontSize: 13 }}>
                Total di bawah menggabungkan transaksi detail dan pemakaian yang dilaporkan
                {completeness.latestReportDate
                  ? ` (laporan terbaru: ${formatDateShort(completeness.latestReportDate)})`
                  : ' (belum ada laporan ringkas)'}
                . Pos belum dilaporkan tidak dianggap Rp0; periode berstatus belum lengkap.
              </p>
            </div>
            <div className="acts">
              <Link className="btn" to="/catat">
                Perbarui catatan
              </Link>
              <Link className="btn" to="/rekening">
                Periksa rekening
              </Link>
            </div>
          </div>
        ) : (
          <div
            className="banner ok"
            data-testid="summary-complete-banner"
            style={{ marginBottom: 0 }}
          >
            <Icon name="circle-check" />
            <div>
              <b>Data {monthLabel} lengkap per {formatDateShort(completeness.asOfDate)}</b>
              <p className="muted" style={{ fontSize: 13 }}>
                Semua pos sudah dilaporkan dan terkini, rekening aktif sudah diperiksa, dan rencana setoran
                tujuan bulan ini sudah terpenuhi atau tidak direncanakan.
              </p>
            </div>
          </div>
        )}

        {period?.status === 'closed' ? (
          <div className="banner ok" data-testid="summary-closed-banner">
            <Icon name="lock" />
            <div>
              <b>
                {monthLabel} sudah ditutup (
                {period.closeCompleteness === 'incomplete' ? 'data belum lengkap' : 'data lengkap'}).
              </b>
              <p className="muted" style={{ fontSize: 13 }}>
                Catatan bulan ini terkunci. Saldo rekening berlanjut ke bulan berikutnya tanpa saldo awal ganda.
              </p>
            </div>
          </div>
        ) : null}
      </div>

      {/* KPI grid: consumption plan vs realization; goal deposits are separated below. */}
      <section className="cols-4" style={{ marginBottom: 'var(--s5)' }}>
        <article className="kpi" data-testid="summary-kpi-initial">
          <span className="lbl">
            {t('Initial plan', 'Rencana awal')} <Icon name="calendar" size="sm" />
          </span>
          <strong className="val">{formatRupiah(separation.consumptionInitial)}</strong>
          <span className="sub">
            {period
              ? `Budget konsumsi disepakati ${monthLabel}`
              : `Belum ada periode budget untuk ${monthLabel}`}
          </span>
        </article>
        <article className="kpi" data-testid="summary-kpi-active">
          <span className="lbl">
            {t('Active budget', 'Budget berjalan')} <Icon name="sliders-horizontal" size="sm" />
          </span>
          <strong className="val">{formatRupiah(separation.consumptionPlan)}</strong>
          <span className="sub">
            Konsumsi saja · Setoran tujuan {formatRupiah(separation.goalDepositPlan)} dipisah
          </span>
        </article>
        <article className="kpi" data-testid="summary-kpi-realization">
          <span className="lbl">
            {t('Reported realization', 'Realisasi tercatat')} <Icon name="receipt" size="sm" />
          </span>
          <strong className="val">
            {formatRupiah(separation.consumptionRealization)}
            {provisional.provisionalCount > 0 ? '*' : ''}
          </strong>
          <span className="sub">
            {provisional.provisionalCount > 0
              ? `*Sementara · Memuat ${provisional.provisionalCount} draf lokal`
              : !period
                ? 'Belum ada periode budget'
                : !completeness.periodComplete
                  ? `Belum lengkap: ${uncoveredPeriodParts.join(', ') || 'data belum lengkap'}`
                  : 'Termasuk pemakaian yang dilaporkan · Di luar setoran tujuan'}
          </span>
        </article>
        <article
          className={`kpi${remainingBudget >= 0 ? ' ok' : ' danger'}`}
          data-testid="summary-kpi-remaining"
        >
          <span className="lbl">
            {t('Remaining vs active', 'Selisih berjalan')} <Icon name="trending-up" size="sm" />
          </span>
          <strong className="val" data-testid="summary-remaining-value">
            {period
              ? `${formatRupiahSigned(remainingBudget)}${provisional.provisionalCount > 0 ? '*' : ''}`
              : '—'}
          </strong>
          <span className="sub">
            {provisional.provisionalCount > 0
              ? '*Sementara · Menunggu sinkronisasi draf lokal'
              : completeness.periodComplete
                ? 'Setoran tujuan dipisah di bawah'
                : 'Perkiraan sementara; setoran tujuan dipisah di bawah'}
          </span>
        </article>
      </section>

      <div className="cols-2">
        <section className="stack" style={{ alignContent: 'start' }}>
          <div className="card pad stack" data-testid="summary-attention-card">
            <div className="sec-head">
              <div>
                <h2>{t('Needs attention', 'Perlu perhatian')}</h2>
                <small className="muted">
                  {workspace.attention.length > 0
                    ? `${workspace.attention.length} hal perlu ditindaklanjuti`
                    : 'Tidak ada pos yang melewati rencana atau belum lengkap'}
                </small>
              </div>
              <Link className="btn ghost" to="/budget">
                {t('All categories', 'Semua pos')}
              </Link>
            </div>
            {workspace.attention.length === 0 ? (
              <p className="muted" data-testid="summary-attention-empty">
                Semua pos sudah dilaporkan dan terkini. Tidak ada pos yang melewati rencana awal maupun budget
                berjalan, dan semua rekening aktif sudah diperiksa.
              </p>
            ) : (
              <div className="rows">
                {workspace.attention.map((entry) => {
                  const meta = ATTENTION_META[entry.kind]
                  return (
                    <Link
                      key={entry.id}
                      className="row"
                      to={entry.href}
                      data-testid="summary-attention-row"
                      data-kind={entry.kind}
                    >
                      <div
                        className="thumb"
                        style={{ background: meta.bg, color: meta.color }}
                      >
                        <Icon name={meta.icon} />
                      </div>
                      <div>
                        <b>{entry.title}</b>
                        <small>{entry.detail}</small>
                      </div>
                      <span className={`num${entry.severity === 'danger' ? ' neg' : ''}`}>
                        {entry.amount !== null ? formatRupiah(entry.amount) : '—'}
                      </span>
                      <span className={`badge${meta.tone ? ` ${meta.tone}` : ''}`}>{meta.label}</span>
                    </Link>
                  )
                })}
              </div>
            )}
          </div>

          <div className="card pad stack">
            <div className="sec-head">
              <div>
                <h2>{t('Budget categories this month', 'Pos budget bulan ini')}</h2>
                <small className="muted">
                  {period
                    ? `${monthLabel} · ${
                        period.status === 'closed'
                          ? 'Ditutup'
                          : period.status === 'draft'
                            ? 'Draf'
                            : 'Aktif'
                      }`
                    : 'Belum ada periode budget'}
                </small>
              </div>
              <Link className="btn ghost" to="/budget">
                {t('Open Budget', 'Buka Budget')}
              </Link>
            </div>
            {items.length === 0 ? (
              <p className="muted" data-testid="summary-budget-empty">
                {t(
                  'No budget categories yet. Add them from the Budget screen.',
                  'Belum ada pos budget. Tambahkan lewat layar Budget.',
                )}
              </p>
            ) : (
              <div className="rows">
                {items.map((item) => {
                  const extraParts: string[] = []
                  if (item.kind === 'goal_deposit' && item.goalName) {
                    extraParts.push(`Tujuan: ${item.goalName}`)
                  } else if (item.kind !== 'goal_deposit') {
                    extraParts.push(`PJ: ${ownerLabel(item.ownerUserId)}`)
                    if (item.mode === 'summary_pocket' && item.pocketAccountName) {
                      extraParts.push(`Kantong: ${item.pocketAccountName}`)
                    }
                  }
                  const realizationText = item.unreported
                    ? 'Belum dilaporkan'
                    : item.realization !== null
                      ? `Realisasi ${formatRupiah(item.realization)}`
                      : null
                  return (
                    <div className="row" key={item.id} data-testid="summary-budget-item">
                      <div className="thumb">
                        <Icon name={ITEM_KIND_ICON[item.kind] ?? 'receipt'} />
                      </div>
                      <div>
                        <b>{item.name}</b>
                        <small>
                          {ITEM_KIND_LABEL[item.kind] ?? item.kind}
                          {extraParts.length > 0 ? ` · ${extraParts.join(' · ')}` : ''}
                          {realizationText ? ` · ${realizationText}` : ''}
                        </small>
                      </div>
                      <span className="num">{formatRupiah(item.plannedAmount)}</span>
                      <span className={item.kind === 'goal_deposit' ? 'badge' : 'badge accent'}>
                        {summaryModeLabel(item)}
                      </span>
                    </div>
                  )
                })}
              </div>
            )}
          </div>

          <div className="card pad stack">
            <div className="sec-head">
              <div>
                <h2>{t('Accounts & opening balances', 'Rekening & saldo awal')}</h2>
                <small className="muted">
                  {workspace.accounts.length} {t('accounts recorded', 'rekening tercatat')}
                </small>
              </div>
              <Link className="btn ghost" to="/rekening">
                {t('Open Accounts', 'Buka Rekening')}
              </Link>
            </div>
            <div className="rows">
              {workspace.accounts.map((account) => (
                <div className="row" key={account.id} data-testid="summary-account-row">
                  <div className="thumb">
                    <Icon name={ACCOUNT_TYPE_ICON[account.type] ?? 'wallet'} />
                  </div>
                  <div>
                    <b>{account.name}</b>
                    <small>
                      {ACCOUNT_TYPE_LABEL[account.type] ?? account.type} ·{' '}
                      {account.ownerUserId ? ownerLabel(account.ownerUserId) : 'Bersama'} ·{' '}
                      {t('Opening', 'Saldo awal')} {formatRupiah(account.openingBalance)} ·{' '}
                      {t('effective', 'efektif')} {account.openingDate} ·{' '}
                      {account.lastCheckedAt
                        ? `Cek terakhir ${account.lastCheckedAt}`
                        : 'Belum pernah dicek'}
                    </small>
                  </div>
                  <span className="num">{formatRupiah(account.cachedBalance)}</span>
                  <span className={account.status === 'active' ? 'badge ok' : 'badge'}>
                    {account.status === 'active' ? 'Aktif' : 'Arsip'}
                  </span>
                </div>
              ))}
            </div>
          </div>
        </section>

        <section className="stack" style={{ alignContent: 'start' }}>
          <div className="card pad stack" data-testid="summary-goals-card">
            <div className="sec-head">
              <div>
                <h2>{t('Shared goals progress', 'Progres tujuan bersama')}</h2>
                <small className="muted">
                  {workspace.goalCards.length} {t('active goals', 'tujuan aktif')} · Progres hanya dari
                  alokasi aktual
                </small>
              </div>
              <Link className="btn ghost" to="/tujuan">
                {t('Manage goals', 'Kelola tujuan')}
              </Link>
            </div>
            {workspace.goalCards.length === 0 ? (
              <p className="muted" data-testid="summary-goals-empty">
                {t(
                  'No shared goals yet. You can add them from the Goals screen.',
                  'Belum ada tujuan bersama. Kamu bisa menambahkannya lewat layar Tujuan.',
                )}
              </p>
            ) : (
              <div className="stack-sm">
                {workspace.goalCards.map((goal) => {
                  const badge = goalPlanBadge(goal)
                  const hasTarget = goal.targetAmount !== null && goal.targetAmount > 0
                  const width = hasTarget
                    ? Math.max(0, Math.min(100, goal.progressPercent ?? 0))
                    : 0
                  const meterClass = goal.hasBackingWarning ? 'warn' : 'ok'
                  return (
                    <article
                      key={goal.id}
                      className={`bcard${goal.hasBackingWarning ? ' is-over' : ''}`}
                      style={{ padding: 14 }}
                      data-testid="summary-goal-row"
                      data-goal-id={goal.id}
                    >
                      <div className="bcard-top">
                        <div className="bcard-title">
                          <h3>{goal.name}</h3>
                          <small className="muted">
                            Alokasi aktual di{' '}
                            {goal.backingAccountNames.length > 0
                              ? goal.backingAccountNames.join(', ')
                              : 'belum ada rekening'}{' '}
                            · Diperbarui {formatDateShort(goal.lastUpdatedAt)}
                          </small>
                        </div>
                        <div className="bcard-badges">
                          <span className={`badge${badge.tone ? ` ${badge.tone}` : ''}`}>
                            {badge.label}
                          </span>
                          {goal.hasBackingWarning ? (
                            <span className="badge danger">Butuh penyesuaian saldo</span>
                          ) : null}
                        </div>
                      </div>
                      {hasTarget ? (
                        <div
                          className={`meter ${meterClass}`}
                          style={{ '--w': `${width}%` } as CSSProperties}
                        >
                          <i />
                        </div>
                      ) : null}
                      <div className="bcard-foot">
                        <span className="num">
                          <b>{formatRupiah(goal.allocatedAmount)}</b> /{' '}
                          {goal.targetAmount !== null ? formatRupiah(goal.targetAmount) : 'Tanpa target'} ·{' '}
                          {goal.progressPercent !== null ? `${Math.round(goal.progressPercent)}%` : 'Tanpa target'}
                        </span>
                        <span className="muted">
                          Rencana {monthShort} {formatRupiah(goal.depositPlan.plannedAmount)} · Aktual{' '}
                          {formatRupiah(goal.depositPlan.actualAllocatedAmount)}
                          {goal.hasBackingWarning
                            ? ` · Kurang dukung ${formatRupiah(goal.backingShortfall)}`
                            : ''}
                        </span>
                      </div>
                      {goalCardInstruction(goal) ? (
                        <small className="muted">{goalCardInstruction(goal)}</small>
                      ) : null}
                    </article>
                  )
                })}
              </div>
            )}
            <small className="muted">
              Alokasi tujuan hanya menandai dana di rekening yang sama; total kekayaan bersih tidak bertambah
              lagi karena dana tujuan.
            </small>
          </div>

          <div className="card pad stack" data-testid="summary-realization">
            <div className="sec-head">
              <div>
                <h2>Realisasi &amp; pemisahan dana tujuan</h2>
                <small className="muted">
                  {period
                    ? `Realisasi konsumsi vs rencana setoran ${monthShort}`
                    : 'Belum ada periode budget untuk bulan ini'}
                </small>
              </div>
              <Link className="btn ghost" to="/budget">
                <Icon name="check-square" />
                Review
              </Link>
            </div>
            {period ? (
              <>
                <div className="bcard-nums">
                  <div>
                    <small>Realisasi konsumsi dilaporkan</small>
                    <strong data-testid="summary-consumption-realization">
                      {formatRupiah(separation.consumptionRealization)}
                    </strong>
                  </div>
                  <div>
                    <small>Rencana setoran tujuan</small>
                    <strong>{formatRupiah(separation.goalDepositPlan)}</strong>
                  </div>
                  <div>
                    <small>Aktual setoran tujuan ({monthShort})</small>
                    <strong className={separation.goalDepositActual > 0 ? 'pos' : ''}>
                      {formatRupiah(separation.goalDepositActual)}
                    </strong>
                  </div>
                  <div>
                    <small>Selisih rencana konsumsi</small>
                    <strong className={remainingBudget < 0 ? 'neg' : 'pos'}>
                      {formatRupiahSigned(remainingBudget)}
                    </strong>
                  </div>
                </div>
                <small className="muted">
                  Pemasukan tercatat {formatRupiah(separation.recordedIncome)} · Sisa rencana belum dibagi{' '}
                  {formatRupiahSigned(separation.unallocatedIncome)}
                  {separation.fundingGap > 0
                    ? ` · Kekurangan pendanaan ${formatRupiah(separation.fundingGap)}`
                    : ''}
                </small>
                <small className="muted">
                  Setoran tujuan (rencana {formatRupiah(separation.goalDepositPlan)}, aktual{' '}
                  {formatRupiah(separation.goalDepositActual)}) dipisah dari konsumsi dan tidak menambah aset
                  lagi. Progres tujuan hanya dari alokasi aktif.
                </small>
                {workspace.totals.combinedLabel ? (
                  <p className="muted" style={{ fontSize: 13 }}>
                    {workspace.totals.combinedLabel}
                  </p>
                ) : null}
                {workspace.warnings.length > 0 ? (
                  <div className="stack-sm">
                    {workspace.warnings.map((warning) => (
                      <div
                        key={warning.code}
                        className={`banner ${warning.severity === 'danger' ? 'danger' : 'warn'}`}
                        style={{ padding: '10px 12px' }}
                      >
                        <Icon name="triangle-alert" />
                        <small>{warning.message}</small>
                      </div>
                    ))}
                  </div>
                ) : null}
                <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                  <span className={workspace.totals.complete ? 'badge ok' : 'badge warn'}>
                    {workspace.totals.complete
                      ? 'Semua pos sudah dilaporkan'
                      : `${workspace.totals.unreportedCount} belum dilaporkan`}
                  </span>
                  {workspace.totals.staleCount > 0 ? (
                    <span className="badge warn">{workspace.totals.staleCount} perlu diperbarui</span>
                  ) : null}
                  {workspace.totals.needsReviewCount > 0 ? (
                    <span className="badge warn">{workspace.totals.needsReviewCount} perlu ditinjau</span>
                  ) : null}
                  <span className="badge">
                    {workspace.review.checklist.filter((entry) => entry.checked).length}/
                    {workspace.review.checklist.length || 0} cek review
                  </span>
                </div>
              </>
            ) : (
              <p className="muted">
                Siapkan periode {monthLabel} di halaman Budget untuk mulai mencatat rencana dan realisasi.
              </p>
            )}
          </div>

          <div className="card pad stack-sm" data-testid="summary-net-worth-card">
            <div className="sec-head" style={{ marginBottom: 0 }}>
              <div>
                <h2>{t('Account snapshot', 'Ringkas rekening')}</h2>
                <small className="muted">
                  Kekayaan bersih tercatat (per {formatDateShort(netWorthCompleteness.asOfDate)})
                </small>
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                <span
                  className={`badge${netWorthCompleteness.complete ? ' ok' : ' warn'}`}
                  data-testid="summary-net-worth-status"
                >
                  {netWorthCompleteness.complete ? 'Lengkap' : 'Belum lengkap'}
                </span>
                <Link className="btn ghost" to="/rekening">
                  {t('Details', 'Detail')}
                </Link>
              </div>
            </div>
            <div className="bcard-nums">
              <div>
                <small>Total rekening kas</small>
                <strong>{formatRupiah(netWorth.accountsTotal)}</strong>
              </div>
              <div>
                <small>Aset manual nonkas</small>
                <strong>{formatRupiah(netWorth.manualAssetsTotal)}</strong>
              </div>
              <div>
                <small>Kewajiban tercatat</small>
                <strong className={netWorth.liabilitiesTotal > 0 ? 'neg' : ''}>
                  {formatRupiah(-netWorth.liabilitiesTotal)}
                </strong>
              </div>
              <div>
                <small>Kekayaan bersih tercatat</small>
                <strong data-testid="summary-net-worth">{formatRupiah(netWorth.netWorth)}</strong>
              </div>
            </div>
            <small className="muted" data-testid="summary-net-worth-note">
              {netWorthCompleteness.complete
                ? `Semua rekening aktif sudah diperiksa per ${formatDateShort(netWorthCompleteness.asOfDate)}.`
                : `${
                    netWorthCompleteness.uncheckedAccountIds.length
                  } rekening belum diperiksa${
                    netWorthCompleteness.uncheckedAccountNames.length > 0
                      ? ` (${netWorthCompleteness.uncheckedAccountNames.join(', ')})`
                      : ''
                  } sejak ${formatDateShort(netWorthCompleteness.asOfDate)}.`}{' '}
              Nilai aset manual per{' '}
              {netWorthCompleteness.latestValuationOn
                ? formatDateShort(netWorthCompleteness.latestValuationOn)
                : 'belum ada aset'}{' '}
              · kewajiban diperbarui{' '}
              {netWorthCompleteness.latestLiabilityUpdateOn
                ? formatDateShort(netWorthCompleteness.latestLiabilityUpdateOn)
                : 'belum ada kewajiban'}
              . Saldo mentah bukan nilai pasar realtime dan tidak ditampilkan sebagai uang aman dibelanjakan.
            </small>
          </div>

          <div className="card pad stack">
            <div className="sec-head">
              <div>
                <h2>{t('Space access', 'Akses ruang keluarga')}</h2>
                <small className="muted">
                  {workspace.members.length} / 2 {t('active members', 'anggota aktif')}
                </small>
              </div>
              <Link className="btn ghost" to="/pengaturan">
                {t('Manage', 'Kelola')}
              </Link>
            </div>
            <div className="rows">
              {workspace.members.map((member) => (
                <div className="row" key={member.userId} data-testid="summary-member-row">
                  <span className="avatar" aria-hidden="true">
                    {initialsOf(member.name)}
                  </span>
                  <div>
                    <b>{member.name}</b>
                    <small className="mono">{member.email}</small>
                  </div>
                  <span className="badge">{memberRoleLabel(member.role)}</span>
                  {member.userId === me?.user.id ? (
                    <span className="badge accent">{t('You', 'Anda')}</span>
                  ) : (
                    <span className="badge ok">{t('Active', 'Aktif')}</span>
                  )}
                </div>
              ))}
            </div>
          </div>
        </section>
      </div>
    </div>
  )
}
