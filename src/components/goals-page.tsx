import { useCallback, useEffect, useState } from 'react'
import {
  GoalAllocateSheet,
  GoalCompleteSheet,
  GoalDetailSheet,
  GoalFormSheet,
  GoalReleaseSheet,
  GoalUseSheet,
} from '@/components/goals/goal-sheets'
import { Icon } from '@/components/icon'
import { Illustration } from '@/components/illustration'
import { useSync } from '@/components/providers/sync-provider'
import { apiFetch, ApiClientError, errorMessage } from '@/lib/api'
import { cx } from '@/lib/cx'
import { formatDateShort, formatMonthLabel, formatMonthShort } from '@/lib/format-date'
import { getCachedView, setCachedView } from '@/lib/view-cache'
import { formatRupiah } from '@/shared/format'
import type { BudgetWorkspace } from '@/shared/phase3'
import type { GoalsWorkspace, GoalView } from '@/shared/phase4'

type GoalSheetState =
  | { kind: 'create' }
  | { kind: 'edit'; goal: GoalView }
  | { kind: 'detail'; goal: GoalView }
  | { kind: 'allocate'; goal: GoalView }
  | { kind: 'use'; goal: GoalView }
  | { kind: 'release'; goal: GoalView }
  | { kind: 'complete'; goal: GoalView }
  | null

export function GoalsPage() {
  const { saveSnapshot, loadSnapshot, snapshotsTick, markOfflineFromNetworkError } = useSync()
  const [workspace, setWorkspace] = useState<GoalsWorkspace | null>(
    () => getCachedView<GoalsWorkspace>('/api/goals') ?? null,
  )
  const [budgetWorkspace, setBudgetWorkspace] = useState<BudgetWorkspace | null>(
    () => getCachedView<BudgetWorkspace>('/api/budget') ?? null,
  )
  const [loading, setLoading] = useState(() => !getCachedView('/api/goals'))
  const [error, setError] = useState<string | null>(null)
  const [tick, setTick] = useState(0)
  const [sheet, setSheet] = useState<GoalSheetState>(null)

  const refresh = useCallback(() => setTick((v) => v + 1), [])

  useEffect(() => {
    let active = true
    Promise.all([
      apiFetch<GoalsWorkspace>('/api/goals'),
      apiFetch<BudgetWorkspace>('/api/budget').catch(() => null),
    ])
      .then(([data, budget]) => {
        if (!active) return
        setWorkspace(data)
        setCachedView('/api/goals', data)
        if (budget) {
          setBudgetWorkspace(budget)
          setCachedView('/api/budget', budget)
        }
        void saveSnapshot('goals', data)
        setError(null)
        setLoading(false)
      })
      .catch(async (err: unknown) => {
        if (!active) return
        if (!(err instanceof ApiClientError)) {
          markOfflineFromNetworkError()
          const cached = await loadSnapshot('goals')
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

  if (loading && !workspace) {
    return (
      <div className="col" data-testid="goals-page" aria-busy="true">
        <div className="card">
          <div className="sk" style={{ height: 110 }} />
        </div>
        <div className="card">
          <div className="sk" style={{ height: 90 }} />
        </div>
      </div>
    )
  }

  if (error && !workspace) {
    return (
      <div className="state" data-testid="goals-page">
        <Illustration name="offline" />
        <h2>Tujuan belum termuat</h2>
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

  if (!workspace) return null

  const activeGoals = workspace.goals.filter((g) => g.status === 'active')
  const completedGoals = workspace.goals.filter((g) => g.status === 'completed')
  const totalAllocated = activeGoals.reduce((sum, g) => sum + g.allocatedAmount, 0)
  const monthShort = formatMonthShort(workspace.month)
  const totalPlannedDeposit = activeGoals.reduce(
    (sum, g) => sum + g.depositPlan.plannedAmount,
    0,
  )
  const totalActualDeposit = activeGoals.reduce(
    (sum, g) => sum + g.depositPlan.actualAllocatedAmount,
    0,
  )
  const detailItems = (budgetWorkspace?.items ?? []).filter(
    (item) => item.kind !== 'goal_deposit' && item.mode === 'detail',
  )

  return (
    <div className="col" data-testid="goals-page">
      <div className="card hero">
        <div>
          <span className="lbl">Total dana tujuan aktual</span>
          <div className="big num" style={{ margin: '6px 0' }}>
            {formatRupiah(totalAllocated)}
          </div>
          <p className="xs muted">Bagian dari saldo rekening tercatat, bukan aset tambahan.</p>
        </div>
        <hr className="sep" />
        <div className="grid2">
          <div className="stat">
            <span className="k">Rencana setoran {monthShort}</span>
            <span className="v">{formatRupiah(totalPlannedDeposit)}</span>
          </div>
          <div className="stat">
            <span className="k">Setoran aktual {monthShort}</span>
            <span className="v">{formatRupiah(totalActualDeposit)}</span>
          </div>
        </div>
      </div>

      {workspace.shortfalls.length > 0 ? (
        <div className="ban w" role="status">
          <Icon name="triangle-alert" />
          <div className="grow">
            <b>Dana rekening lebih kecil dari alokasi tujuan</b>
            <p>
              {workspace.shortfalls
                .map((s) => `${s.accountName} kurang ${formatRupiah(s.shortfall)}`)
                .join(' · ')}
            </p>
          </div>
        </div>
      ) : null}

      <div className="sec">
        <h2>Tujuan aktif</h2>
        <button
          type="button"
          className="lnk"
          data-testid="goals-add-btn"
          onClick={() => setSheet({ kind: 'create' })}
        >
          <span>Tambah</span>
          <Icon name="chevron-right" size="s" />
        </button>
      </div>

      {activeGoals.length === 0 ? (
        <div className="state" data-testid="goals-empty">
          <Illustration name="jar" />
          <h2>Belum ada tujuan finansial</h2>
          <p>Buat tujuan tabungan bersama dan alokasikan dana dari rekening yang tercatat.</p>
          <button
            type="button"
            className="btn"
            onClick={() => setSheet({ kind: 'create' })}
          >
            <Icon name="plus" />
            <span>Tambah tujuan</span>
          </button>
        </div>
      ) : (
        <div className="col tiles">
          {activeGoals.map((goal) => {
            const pct =
              goal.progressPercent !== null ? Math.min(100, Math.round(goal.progressPercent)) : null
            const deposit = goal.depositPlan
            const subtitle = goal.targetDate
              ? `${goal.ownerName} · ${formatMonthLabel(goal.targetDate.slice(0, 7))}`
              : goal.ownerName

            return (
              <button
                key={goal.id}
                type="button"
                className="card"
                style={{ width: '100%', textAlign: 'left', cursor: 'pointer' }}
                data-testid={`goal-card-${goal.id}`}
                onClick={() => setSheet({ kind: 'detail', goal })}
              >
                <div className="hrow">
                  <div className="hrow start" style={{ gap: 12 }}>
                    <span className="tile g">
                      <Icon name="target" />
                    </span>
                    <div>
                      <h3 className="rt">{goal.name}</h3>
                      <div className="xs muted">{subtitle}</div>
                    </div>
                  </div>
                  {pct !== null ? (
                    <span className="bdg g">{pct}%</span>
                  ) : (
                    <span className="bdg">Tanpa target</span>
                  )}
                </div>

                <div>
                  <div className="mid num">{formatRupiah(goal.allocatedAmount)}</div>
                  <p className="xs muted">
                    {goal.targetAmount !== null
                      ? `Dana aktual dialokasikan dari target ${formatRupiah(goal.targetAmount)}`
                      : 'Dana aktual dialokasikan'}
                  </p>
                </div>

                {pct !== null ? (
                  <div className="bar" role="img" aria-label={`Progres: ${pct}%`}>
                    <i style={{ width: `${pct}%` }} />
                  </div>
                ) : null}

                {goal.backingAccountNames.length > 0 ? (
                  <div className="srcrow">
                    <span className="xs muted">
                      Sumber: {goal.backingAccountNames.join(', ')}
                    </span>
                  </div>
                ) : null}

                {deposit.status !== 'no_plan' ? (
                  <>
                    <hr className="sep" />
                    <div className="hrow">
                      <div>
                        <div className="xs muted">
                          Setoran {monthShort} (rencana {formatRupiah(deposit.plannedAmount)})
                        </div>
                        <div className="v b sm">
                          Aktual {formatRupiah(deposit.actualAllocatedAmount)}
                        </div>
                      </div>
                      <span
                        className={cx(
                          'bdg',
                          deposit.status === 'complete'
                            ? 'g'
                            : deposit.status === 'partial'
                              ? 'w'
                              : 'o',
                        )}
                      >
                        {deposit.status === 'complete'
                          ? 'Tercapai'
                          : deposit.status === 'partial'
                            ? 'Sebagian'
                            : 'Belum disetor'}
                      </span>
                    </div>
                  </>
                ) : null}
              </button>
            )
          })}
        </div>
      )}

      {completedGoals.length > 0 ? (
        <>
          <div className="sec">
            <h2>Tujuan selesai</h2>
          </div>
          <div className="card flush">
            {completedGoals.map((goal) => (
              <button
                key={goal.id}
                type="button"
                className="row"
                style={{ width: '100%', textAlign: 'left' }}
                onClick={() => setSheet({ kind: 'detail', goal })}
              >
                <span className="tile">
                  <Icon name="calendar" />
                </span>
                <div className="grow">
                  <div className="rt">{goal.name}</div>
                  <div className="rs">
                    {goal.completedAt
                      ? `Ditandai selesai ${formatDateShort(goal.completedAt)}`
                      : 'Selesai'}
                  </div>
                </div>
                <div className="rr">
                  <span className="bdg">
                    <Icon name="check" size="xs" />
                    <span>Selesai</span>
                  </span>
                </div>
              </button>
            ))}
          </div>
        </>
      ) : null}

      <GoalFormSheet
        open={sheet?.kind === 'create' || sheet?.kind === 'edit'}
        goal={sheet?.kind === 'edit' ? sheet.goal : null}
        members={workspace.members}
        onClose={() => setSheet(null)}
        onSaved={refresh}
      />

      <GoalDetailSheet
        goal={sheet?.kind === 'detail' ? sheet.goal : null}
        accounts={workspace.accounts}
        onClose={() => setSheet(null)}
        onEdit={(g) => setSheet({ kind: 'edit', goal: g })}
        onAllocate={(g) => setSheet({ kind: 'allocate', goal: g })}
        onUse={(g) => setSheet({ kind: 'use', goal: g })}
        onRelease={(g) => setSheet({ kind: 'release', goal: g })}
        onComplete={(g) => setSheet({ kind: 'complete', goal: g })}
      />

      <GoalAllocateSheet
        goal={sheet?.kind === 'allocate' ? sheet.goal : null}
        accounts={workspace.accounts}
        today={workspace.today}
        onClose={() => setSheet(null)}
        onSaved={refresh}
      />

      <GoalUseSheet
        goal={sheet?.kind === 'use' ? sheet.goal : null}
        detailItems={detailItems}
        today={workspace.today}
        onClose={() => setSheet(null)}
        onSaved={refresh}
      />

      <GoalReleaseSheet
        goal={sheet?.kind === 'release' ? sheet.goal : null}
        onClose={() => setSheet(null)}
        onSaved={refresh}
      />

      <GoalCompleteSheet
        goal={sheet?.kind === 'complete' ? sheet.goal : null}
        onClose={() => setSheet(null)}
        onCompleted={refresh}
      />
    </div>
  )
}
