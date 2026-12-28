import { Link } from '@tanstack/react-router'
import { useCallback, useEffect, useState } from 'react'
import { Icon } from '@/components/icon'
import { useLocale } from '@/components/providers/locale-provider'
import { useSession } from '@/components/providers/session-provider'
import { apiFetch, ApiClientError, errorMessage } from '@/lib/api'
import { initialsOf, memberRoleLabel } from '@/lib/people'
import { monthInTimeZone } from '@/shared/calendar'
import { formatRupiah } from '@/shared/format'
import type { HouseholdOverview, OverviewBudgetItem } from '@/shared/auth'

const ACCOUNT_TYPE_LABEL: Record<string, string> = {
  bank: 'Bank',
  ewallet: 'Dompet digital',
  cash: 'Tunai',
  pocket: 'Kantong khusus',
}

const ACCOUNT_TYPE_ICON: Record<string, string> = {
  bank: 'landmark',
  ewallet: 'smartphone',
  cash: 'wallet',
  pocket: 'wallet',
}

const ITEM_KIND_LABEL: Record<string, string> = {
  expense: 'Kebutuhan',
  allowance: 'Uang pegangan',
  goal_deposit: 'Setoran tujuan',
}

const ITEM_KIND_ICON: Record<string, string> = {
  expense: 'receipt',
  allowance: 'wallet',
  goal_deposit: 'target',
}

function modeLabel(item: OverviewBudgetItem): string {
  if (item.kind === 'goal_deposit') return 'Setoran tujuan'
  if (item.mode === 'detail') return 'Detail'
  if (item.mode === 'summary_pocket') return 'Ringkas: Sisa dana'
  return 'Ringkas: Total'
}

function formatMonthLabel(month: string | undefined, timezone: string): string {
  const key = month ?? monthInTimeZone(Date.now(), timezone)
  const [yearText, monthText] = key.split('-')
  const year = Number(yearText)
  const monthNumber = Number(monthText)
  if (!Number.isInteger(year) || !Number.isInteger(monthNumber)) return key
  return new Date(Date.UTC(year, monthNumber - 1, 1)).toLocaleDateString('id-ID', {
    month: 'long',
    year: 'numeric',
    timeZone: 'UTC',
  })
}

export function SummaryPage() {
  const { t } = useLocale()
  const { me, refresh } = useSession()
  const [overview, setOverview] = useState<HouseholdOverview | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)

  const fetchOverview = useCallback(
    () => apiFetch<HouseholdOverview>('/api/household/overview'),
    [],
  )

  useEffect(() => {
    let active = true
    fetchOverview()
      .then((data) => {
        if (!active) return
        setOverview(data)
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
  }, [fetchOverview, refresh])

  async function retryLoad() {
    setLoading(true)
    setError(null)
    try {
      const data = await fetchOverview()
      setOverview(data)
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

  const household = overview?.household ?? me?.membership?.household
  const timezone = household?.timezone ?? 'Asia/Jakarta'
  const monthLabel = formatMonthLabel(overview?.budget?.month, timezone)

  if (loading && !overview) {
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

  if (!overview) {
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

  const memberNameById = new Map(overview.members.map((member) => [member.userId, member.name]))
  const accountNameById = new Map(overview.accounts.map((account) => [account.id, account.name]))
  const goalNameById = new Map(overview.goals.map((goal) => [goal.id, goal.name]))
  const activeAccounts = overview.accounts.filter((account) => account.status === 'active')
  const totalBalance = activeAccounts.reduce((sum, account) => sum + account.cachedBalance, 0)
  const budgetItems = overview.budget?.items ?? []
  const plannedTotal = budgetItems.reduce((sum, item) => sum + item.plannedAmount, 0)
  const activeGoals = overview.goals.filter((goal) => goal.status === 'active')
  const allocatedTotal = activeGoals.reduce((sum, goal) => sum + goal.allocatedAmount, 0)

  function ownerLabel(ownerUserId: string | null): string {
    if (!ownerUserId) return 'Bersama'
    const name = memberNameById.get(ownerUserId) ?? 'Anggota'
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
            {overview.household.name} · {t('Timezone', 'Zona waktu')}: {overview.household.timezone}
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
              'These balances and plans come from onboarding and are stored in your household database. Transaction recording, summary reports, and monthly review arrive in the next phases.',
              'Saldo dan rencana ini berasal dari onboarding dan tersimpan di database ruang keluarga. Pencatatan transaksi, laporan ringkas, dan review bulanan hadir di phase berikutnya.',
            )}
          </p>
        </div>
      </div>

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
            {budgetItems.length} {t('categories', 'pos')} · {monthLabel}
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
          <strong className="val">
            {overview.members.length} / 2
          </strong>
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
                  {overview.budget
                    ? `${monthLabel} · ${overview.budget.status === 'active' ? 'Aktif' : overview.budget.status}`
                    : 'Belum ada periode budget'}
                </small>
              </div>
              <Link className="btn ghost" to="/budget">
                {t('Open Budget', 'Buka Budget')}
              </Link>
            </div>
            {budgetItems.length === 0 ? (
              <p className="muted" data-testid="summary-budget-empty">
                {t(
                  'No budget categories yet. Add them from the Budget screen in the next phase.',
                  'Belum ada pos budget. Tambahkan lewat layar Budget pada phase berikutnya.',
                )}
              </p>
            ) : (
              <div className="rows">
                {budgetItems.map((item) => {
                  const extraParts: string[] = []
                  if (item.kind === 'goal_deposit' && item.goalId) {
                    const goalName = goalNameById.get(item.goalId)
                    if (goalName) extraParts.push(`Tujuan: ${goalName}`)
                  } else if (item.kind !== 'goal_deposit') {
                    extraParts.push(`PJ: ${ownerLabel(item.ownerUserId)}`)
                    if (item.mode === 'summary_pocket' && item.pocketAccountId) {
                      const pocketName = accountNameById.get(item.pocketAccountId)
                      if (pocketName) extraParts.push(`Kantong: ${pocketName}`)
                    }
                  }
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
                        </small>
                      </div>
                      <span className="num">{formatRupiah(item.plannedAmount)}</span>
                      <span className={item.kind === 'goal_deposit' ? 'badge' : 'badge accent'}>
                        {modeLabel(item)}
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
                  {overview.accounts.length} {t('accounts recorded', 'rekening tercatat')}
                </small>
              </div>
              <Link className="btn ghost" to="/rekening">
                {t('Open Accounts', 'Buka Rekening')}
              </Link>
            </div>
            <div className="rows">
              {overview.accounts.map((account) => (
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
            {overview.goals.length === 0 ? (
              <p className="muted" data-testid="summary-goals-empty">
                {t(
                  'No shared goals yet. You can add them from the Goals screen in the next phase.',
                  'Belum ada tujuan bersama. Kamu bisa menambahkannya lewat layar Tujuan pada phase berikutnya.',
                )}
              </p>
            ) : (
              <div className="rows">
                {overview.goals.map((goal) => {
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
                  {overview.members.length} / 2 {t('active members', 'anggota aktif')}
                </small>
              </div>
              <Link className="btn ghost" to="/pengaturan">
                {t('Manage', 'Kelola')}
              </Link>
            </div>
            <div className="rows">
              {overview.members.map((member) => (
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
