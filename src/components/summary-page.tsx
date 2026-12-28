import { Link } from '@tanstack/react-router'
import { useCallback, useEffect, useState } from 'react'
import { Icon } from '@/components/icon'
import {
  ACCOUNT_TYPE_ICON,
  ACCOUNT_TYPE_LABEL,
  ITEM_KIND_ICON,
  ITEM_KIND_LABEL,
} from '@/components/phase3-labels'
import { useLocale } from '@/components/providers/locale-provider'
import { useSession } from '@/components/providers/session-provider'
import { apiFetch, ApiClientError, errorMessage } from '@/lib/api'
import { formatMonthLabel } from '@/lib/format-date'
import { initialsOf, memberRoleLabel } from '@/lib/people'
import { formatRupiah, formatRupiahSigned } from '@/shared/format'
import type { BudgetWorkspace } from '@/shared/phase3'

function summaryModeLabel(item: BudgetWorkspace['items'][number]): string {
  if (item.kind === 'goal_deposit') return 'Setoran tujuan'
  if (item.mode === 'detail') return 'Detail'
  if (item.mode === 'summary_pocket') return 'Ringkas: Sisa dana'
  return 'Ringkas: Total'
}

export function SummaryPage() {
  const { t } = useLocale()
  const { me, refresh } = useSession()
  const [workspace, setWorkspace] = useState<BudgetWorkspace | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)

  const fetchWorkspace = useCallback(() => apiFetch<BudgetWorkspace>('/api/budget'), [])

  useEffect(() => {
    let active = true
    fetchWorkspace()
      .then((data) => {
        if (!active) return
        setWorkspace(data)
        setLoading(false)
      })
      .catch((err: unknown) => {
        if (!active) return
        if (err instanceof ApiClientError && err.code === 'FORBIDDEN' && err.details.reason === 'NO_HOUSEHOLD') {
          void refresh()
          return
        }
        setError(errorMessage(err))
        setLoading(false)
      })
    return () => {
      active = false
    }
  }, [fetchWorkspace, refresh])

  async function retryLoad() {
    setLoading(true)
    setError(null)
    try {
      const data = await fetchWorkspace()
      setWorkspace(data)
    } catch (err) {
      if (err instanceof ApiClientError && err.code === 'FORBIDDEN' && err.details.reason === 'NO_HOUSEHOLD') {
        await refresh()
        return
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
            <div>{error ?? t('Summary could not be loaded.', 'Ringkasan belum bisa dimuat.')}</div>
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

  const activeAccounts = workspace.accounts.filter((account) => account.status === 'active')
  const totalBalance = activeAccounts.reduce((sum, account) => sum + account.cachedBalance, 0)
  const items = workspace.items
  const activeGoals = workspace.goals.filter((goal) => goal.status === 'active')
  const allocatedTotal = activeGoals.reduce((sum, goal) => sum + goal.allocatedAmount, 0)
  const consumptionItems = items.filter((item) => item.kind !== 'goal_deposit')
  const currentBudgetTotal = consumptionItems.reduce((sum, item) => sum + item.currentBudget, 0)
  const plannedTotal = workspace.totals.totalPlan
  const period = workspace.period
  const incomplete = Boolean(period) && !workspace.totals.complete
  const members = workspace.members

  function ownerLabel(ownerUserId: string | null): string {
    if (!ownerUserId) return 'Bersama'
    const name = members.find((member) => member.userId === ownerUserId)?.name ?? 'Anggota'
    return ownerUserId === me?.user.id ? `${name} (Anda)` : name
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

      {period && incomplete ? (
        <div className="banner warn" data-testid="summary-completeness-banner" style={{ marginBottom: 'var(--s4)' }}>
          <Icon name="clock" />
          <div>
            <b>
              Ringkasan bulan ini belum lengkap: {workspace.totals.unreportedCount} pos belum dilaporkan ·{' '}
              {workspace.totals.staleCount} laporan perlu diperbarui · {workspace.totals.needsReviewCount}{' '}
              laporan perlu ditinjau
            </b>
            <p className="muted" style={{ fontSize: 13 }}>
              Pos yang belum dilaporkan tidak dianggap nol. Angka realisasi di bawah hanya menghitung pos yang
              sudah memiliki laporan atau transaksi detail.
            </p>
          </div>
          <div className="acts">
            <Link className="btn" to="/budget">
              Periksa Budget
            </Link>
          </div>
        </div>
      ) : null}

      {period?.status === 'closed' ? (
        <div className="banner ok" data-testid="summary-closed-banner" style={{ marginBottom: 'var(--s4)' }}>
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

      <section className="cols-4" style={{ marginBottom: 'var(--s5)' }}>
        <article className="kpi">
          <span className="lbl">
            {t('Recorded account balance', 'Saldo rekening tercatat')}{' '}
            <Icon name="wallet" size="sm" />
          </span>
          <strong className="val">{formatRupiah(totalBalance)}</strong>
          <span className="sub">
            {activeAccounts.length} {t('active accounts', 'rekening aktif')}
          </span>
        </article>
        <article className="kpi">
          <span className="lbl">
            {t('Monthly budget plan', 'Rencana budget bulan ini')}{' '}
            <Icon name="sliders-horizontal" size="sm" />
          </span>
          <strong className="val">{formatRupiah(plannedTotal)}</strong>
          <span className="sub">
            {items.length} {t('categories', 'pos')} · {monthLabel}
          </span>
        </article>
        <article className="kpi">
          <span className="lbl">
            {t('Goal allocation', 'Alokasi tujuan')} <Icon name="target" size="sm" />
          </span>
          <strong className="val">{formatRupiah(allocatedTotal)}</strong>
          <span className="sub">
            {activeGoals.length} {t('active goals', 'tujuan aktif')}
          </span>
        </article>
        <article className="kpi ok">
          <span className="lbl">
            {t('Space members', 'Anggota ruang')} <Icon name="users" size="sm" />
          </span>
          <strong className="val">{workspace.members.length} / 2</strong>
          <span className="sub">{t('Shared family access', 'Akses keluarga bersama')}</span>
        </article>
      </section>

      <div className="cols-2">
        <section className="stack" style={{ alignContent: 'start' }}>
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
                      {t('effective', 'efektif')} {account.openingDate}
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
          <div className="card pad stack" data-testid="summary-realization">
            <div className="sec-head">
              <div>
                <h2>Realisasi &amp; review bulan ini</h2>
                <small className="muted">
                  {period
                    ? `Rencana awal ${formatRupiah(workspace.totals.consumptionInitial)} · Budget berjalan ${formatRupiah(currentBudgetTotal)}`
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
                    <strong>{formatRupiah(workspace.totals.reportedConsumptionRealization)}</strong>
                  </div>
                  <div>
                    <small>Rencana setoran tujuan</small>
                    <strong>{formatRupiah(workspace.totals.goalDepositPlan)}</strong>
                  </div>
                  <div>
                    <small>Pemasukan tercatat</small>
                    <strong>{formatRupiah(workspace.totals.recordedIncome)}</strong>
                  </div>
                  <div>
                    <small>Sisa rencana belum dibagi</small>
                    <strong
                      className={workspace.totals.exceedsPlannedIncome ? 'neg' : 'pos'}
                    >
                      {formatRupiahSigned(workspace.totals.unallocatedIncome)}
                    </strong>
                  </div>
                </div>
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

          <div className="card pad stack">
            <div className="sec-head">
              <div>
                <h2>{t('Shared goals', 'Tujuan bersama')}</h2>
                <small className="muted">
                  {activeGoals.length} {t('active goals', 'tujuan aktif')}
                </small>
              </div>
              <Link className="btn ghost" to="/tujuan">
                {t('Open Goals', 'Buka Tujuan')}
              </Link>
            </div>
            {workspace.goals.length === 0 ? (
              <p className="muted" data-testid="summary-goals-empty">
                {t(
                  'No shared goals yet. You can add them from the Goals screen.',
                  'Belum ada tujuan bersama. Kamu bisa menambahkannya lewat layar Tujuan.',
                )}
              </p>
            ) : (
              <div className="rows">
                {workspace.goals.map((goal) => {
                  const progress =
                    goal.targetAmount && goal.targetAmount > 0
                      ? `${Math.min(100, Math.round((goal.allocatedAmount / goal.targetAmount) * 100))}%`
                      : 'Tanpa target'
                  return (
                    <div className="row" key={goal.id} data-testid="summary-goal-row">
                      <div className="thumb">
                        <Icon name="target" />
                      </div>
                      <div>
                        <b>{goal.name}</b>
                        <small>
                          {t('Active allocation', 'Alokasi aktif')} ·{' '}
                          {goal.targetAmount
                            ? `${t('Target', 'Target')} ${formatRupiah(goal.targetAmount)}`
                            : t('No target set', 'Target belum ditentukan')}
                        </small>
                      </div>
                      <span className="num">{formatRupiah(goal.allocatedAmount)}</span>
                      <span className="badge accent">{progress}</span>
                    </div>
                  )
                })}
              </div>
            )}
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
