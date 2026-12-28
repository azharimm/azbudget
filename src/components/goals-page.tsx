import { useCallback, useEffect, useState, type CSSProperties, type FormEvent } from 'react'
import { EntityAuditModal } from '@/components/audit-panel'
import { Icon } from '@/components/icon'
import { ACCOUNT_TYPE_LABEL } from '@/components/phase3-labels'
import { useLocale } from '@/components/providers/locale-provider'
import { useSync } from '@/components/providers/sync-provider'
import { useToast } from '@/components/providers/toast-provider'
import { SyncStatusBanners, SyncStatusChip } from '@/components/sync-status-chip'
import { Modal } from '@/components/ui/modal'
import { apiFetch, ApiClientError, errorMessage } from '@/lib/api'
import { formatDateShort, formatMonthShort } from '@/lib/format-date'
import { formatRupiah, parseRupiah } from '@/shared/format'
import {
  freshPhase4OperationId,
  type GoalMutationResult,
  type GoalShortfallView,
  type GoalsWorkspace,
  type GoalsWorkspaceAccount,
  type GoalView,
} from '@/shared/phase4'
import type { BudgetWorkspace } from '@/shared/phase3'

type ManageMode = 'allocate' | 'use' | 'release'

type GoalsModal =
  | { kind: 'goal'; goal: GoalView | null }
  | {
      kind: 'manage'
      goal: GoalView
      mode: ManageMode
      accountId?: string
      allocationId?: string
    }
  | { kind: 'complete'; goal: GoalView }
  | { kind: 'audit'; goal: GoalView }
  | null

const SMALL_BTN_STYLE: CSSProperties = { minHeight: 32, padding: '0 10px', fontSize: 12 }

function depositBadge(goal: GoalView): { label: string; tone: string } | null {
  const plan = goal.depositPlan
  const monthShort = formatMonthShort(plan.month)
  if (plan.status === 'no_plan') return null
  if (plan.status === 'complete') {
    return {
      tone: 'ok',
      label: `Rencana ${monthShort}: Sesuai rencana (${formatRupiah(plan.actualAllocatedAmount)} / ${formatRupiah(plan.plannedAmount)})`,
    }
  }
  if (plan.status === 'partial') {
    return {
      tone: 'warn',
      label: `Rencana ${monthShort}: Sebagian (${formatRupiah(plan.actualAllocatedAmount)} / ${formatRupiah(plan.plannedAmount)})`,
    }
  }
  return {
    tone: 'warn',
    label: `Rencana ${monthShort}: Belum mulai (Rp0 / ${formatRupiah(plan.plannedAmount)})`,
  }
}

function goalTargetDateLabel(goal: GoalView): string {
  return goal.targetDate ? `Target ${formatDateShort(goal.targetDate)}` : 'Tanpa target nominal'
}

function meterWidth(goal: GoalView): number {
  if (goal.progressPercent === null) return 0
  return Math.max(0, Math.min(100, goal.progressPercent))
}

export function GoalsPage() {
  const { t } = useLocale()
  const { show } = useToast()
  const { isOnline, saveSnapshot, loadSnapshot, snapshotsTick, markOfflineFromNetworkError } = useSync()
  const [workspace, setWorkspace] = useState<GoalsWorkspace | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [tick, setTick] = useState(0)
  const [modal, setModal] = useState<GoalsModal>(null)

  const refresh = useCallback(() => setTick((value) => value + 1), [])

  useEffect(() => {
    let active = true
    apiFetch<GoalsWorkspace>('/api/goals')
      .then((data) => {
        if (!active) return
        setWorkspace(data)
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

  function retryLoad() {
    setLoading(true)
    setError(null)
    refresh()
  }

  function openAdjust(shortfall: GoalShortfallView) {
    if (!workspace) return
    for (const goal of workspace.goals) {
      const allocation = goal.allocations.find((entry) => entry.accountId === shortfall.accountId)
      if (allocation) {
        setModal({
          kind: 'manage',
          goal,
          mode: 'release',
          accountId: shortfall.accountId,
          allocationId: allocation.id,
        })
        return
      }
    }
    setModal(null)
  }

  if (loading && !workspace) {
    return (
      <div data-testid="goals-loading">
        <div className="topbar">
          <div>
            <h1>{t('Shared Goals', 'Tujuan Bersama')}</h1>
            <p className="topbar-sub">
              {t(
                'Progress comes strictly from actual allocated funds backed by real account balances, never planned deposits or extra asset double-counting.',
                'Progres bersumber dari alokasi dana aktual yang didukung saldo rekening, bukan rencana setoran atau menambah aset lagi.',
              )}
            </p>
          </div>
        </div>
        <div className="card pad stack">
          <div className="sk" style={{ height: 18, width: '38%' }} />
          <div className="sk" style={{ height: 14, width: '70%' }} />
          <p className="muted">{t('Loading goals...', 'Memuat tujuan...')}</p>
        </div>
      </div>
    )
  }

  if (!workspace) {
    return (
      <div data-testid="goals-error">
        <div className="topbar">
          <div>
            <h1>{t('Shared Goals', 'Tujuan Bersama')}</h1>
          </div>
        </div>
        <div className="card pad stack">
          <div className="banner danger" role="alert">
            <Icon name="alert-circle" />
            <div>{error ?? t('Goals could not be loaded.', 'Tujuan belum bisa dimuat.')}</div>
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

  const activeGoals = workspace.goals.filter((goal) => goal.status === 'active')
  const completedGoals = workspace.goals.filter((goal) => goal.status === 'completed')
  const activeAccounts = workspace.accounts.filter((account) => account.status === 'active')
  const monthShort = formatMonthShort(workspace.month)

  return (
    <div data-testid="goals-page">
      <div className="topbar">
        <div>
          <h1>{t('Shared Goals', 'Tujuan Bersama')}</h1>
          <p className="topbar-sub">
            {t(
              'Progress comes strictly from actual allocated funds backed by real account balances, never planned deposits or extra asset double-counting.',
              'Progres bersumber dari alokasi dana aktual yang didukung saldo rekening, bukan rencana setoran atau menambah aset lagi.',
            )}
          </p>
        </div>
        <div className="topbar-acts">
          <SyncStatusChip timezone={workspace.household.timezone} testId="goals-sync-chip" />
          <button
            type="button"
            className="btn primary"
            data-testid="goals-add"
            disabled={!isOnline}
            onClick={() => setModal({ kind: 'goal', goal: null })}
          >
            <Icon name="plus" />
            {t('Add goal', 'Tambah tujuan')}
          </button>
        </div>
      </div>

      <div className="stack" style={{ marginBottom: 'var(--s4)' }}>
        <SyncStatusBanners timezone={workspace.household.timezone} />
        {!isOnline ? (
          <div className="banner info" data-testid="goals-offline-lock">
            <Icon name="lock" />
            <div>
              <b>Alokasi dan pemakaian dana tujuan hanya tersedia saat online.</b>
              <span className="muted" style={{ display: 'block', fontSize: 13 }}>
                Pemeriksaan saldo tersedia dilakukan secara atomik di server agar dana tidak dialokasikan dua kali.
              </span>
            </div>
          </div>
        ) : null}
      </div>

      {workspace.shortfalls.length > 0 ? (
        <div className="stack" style={{ marginBottom: 'var(--s4)' }}>
          {workspace.shortfalls.map((shortfall) => (
            <div
              key={shortfall.accountId}
              className="banner danger"
              data-testid="goals-shortfall-banner"
              data-account-id={shortfall.accountId}
            >
              <Icon name="triangle-alert" />
              <div>
                <b>
                  Kekurangan dukungan saldo di {shortfall.accountName} (-
                  {formatRupiah(shortfall.shortfall)})
                </b>
                <p className="muted" style={{ fontSize: 13 }}>
                  Saldo {shortfall.accountName} {formatRupiah(shortfall.accountBalance)} sementara alokasi tujuan
                  tercatat {formatRupiah(shortfall.allocatedAmount)} untuk {shortfall.goalNames.join(', ')}.
                  Sesuaikan alokasi atau pindahkan dana masuk; progres diberi peringatan alih-alih tampil seolah
                  aman.
                </p>
              </div>
              <div className="acts">
                <button
                  type="button"
                  className="btn primary"
                  data-testid={`goals-shortfall-adjust-${shortfall.accountId}`}
                  onClick={() => openAdjust(shortfall)}
                >
                  Sesuaikan alokasi
                </button>
              </div>
            </div>
          ))}
        </div>
      ) : null}

      {workspace.backings.length > 0 ? (
        <section className="stack-sm" style={{ marginBottom: 'var(--s5)' }}>
          {workspace.backings.map((backing) => (
            <div
              key={backing.accountId}
              className="card pad stack-sm"
              data-testid="goals-backing-card"
              data-account-id={backing.accountId}
            >
              <div className="sec-head" style={{ marginBottom: 0 }}>
                <h2>
                  Rincian dukungan rekening — {backing.accountName} (
                  {ACCOUNT_TYPE_LABEL[backing.accountType] ?? backing.accountType})
                </h2>
                <span className="badge">
                  Total aset tetap {formatRupiah(backing.accountBalance)}
                </span>
              </div>
              <div className="bcard-nums">
                <div>
                  <small>Saldo rekening</small>
                  <strong className={backing.shortfall > 0 ? 'neg' : ''}>
                    {formatRupiah(backing.accountBalance)}
                  </strong>
                </div>
                {backing.goals.map((goal) => (
                  <div key={goal.goalId}>
                    <small>{goal.goalName}</small>
                    <strong>{formatRupiah(goal.amount)}</strong>
                  </div>
                ))}
                <div>
                  <small>Dana belum dialokasikan</small>
                  <strong className={backing.availableAmount < 0 ? 'neg' : 'pos'}>
                    {formatRupiah(backing.availableAmount)}
                  </strong>
                </div>
              </div>
              <small className="muted">
                Tujuan hanya menandai dana di {backing.accountName}; total aset rumah tangga tetap{' '}
                {formatRupiah(backing.accountBalance)} (bukan{' '}
                {formatRupiah(backing.accountBalance + backing.allocatedAmount)}). Pemeriksaan atomik mencegah
                alokasi ganda oleh dua anggota.
              </small>
            </div>
          ))}
        </section>
      ) : null}

      {workspace.goals.length === 0 ? (
        <section className="state" data-testid="goals-empty">
          <div className="big">
            <Icon name="target" />
          </div>
          <h1>{t('No shared goals yet', 'Belum ada tujuan bersama')}</h1>
          <p className="muted">
            {t(
              'Create a goal with or without a target amount. Goals tag funds inside your existing accounts without creating duplicate assets.',
              'Buat tujuan dengan target nominal atau tanpa target. Tujuan hanya menandai dana di rekening agar tidak terhitung ganda.',
            )}
          </p>
          <button
            type="button"
            className="btn primary"
            data-testid="goals-add-first"
            onClick={() => setModal({ kind: 'goal', goal: null })}
          >
            <Icon name="plus" />
            Tambah tujuan pertama
          </button>
        </section>
      ) : (
        <section className="stack">
          {[...activeGoals, ...completedGoals].map((goal) => {
            const completed = goal.status === 'completed'
            const badge = depositBadge(goal)
            const hasTarget = goal.targetAmount !== null && goal.targetAmount > 0
            const width = meterWidth(goal)
            const meterClass = goal.hasBackingWarning
              ? 'warn'
              : goal.isTargetReached
                ? 'ok'
                : 'spark'
            const sourceLine = [
              goal.targetDate ? goalTargetDateLabel(goal) : 'Tanpa target tanggal',
              goal.backingAccountNames.length > 0
                ? `Disimpan di ${goal.backingAccountNames.join(', ')}`
                : 'Belum ada alokasi rekening',
              `Diperbarui ${formatDateShort(goal.lastUpdatedAt)}`,
            ].join(' · ')
            return (
              <article
                key={goal.id}
                className={`bcard${goal.hasBackingWarning ? ' is-over' : ''}`}
                data-testid={completed ? 'goal-card-completed' : 'goal-card'}
                data-goal-id={goal.id}
                style={completed ? { background: 'var(--card-2)' } : undefined}
              >
                <div className="bcard-top">
                  <div className="bcard-title">
                    <h3>{goal.name}</h3>
                    <small className="muted">{sourceLine}</small>
                  </div>
                  <div className="bcard-badges">
                    {completed ? <span className="badge ok">Selesai</span> : null}
                    {!completed && badge ? (
                      <span className={`badge ${badge.tone}`} data-testid="goal-deposit-badge">
                        {badge.label}
                      </span>
                    ) : null}
                    {goal.hasBackingWarning ? (
                      <span className="badge danger" data-testid="goal-backing-warning">
                        Butuh penyesuaian saldo (-{formatRupiah(goal.backingShortfall)})
                      </span>
                    ) : null}
                    {!hasTarget ? <span className="badge">Tanpa target</span> : null}
                  </div>
                </div>
                {hasTarget ? (
                  <div
                    className={`meter ${meterClass}`}
                    style={{ '--w': `${width}%` } as CSSProperties}
                    role="progressbar"
                    aria-label={`Progres ${goal.name}`}
                    aria-valuemin={0}
                    aria-valuemax={100}
                    aria-valuenow={Math.round(width)}
                  >
                    <i />
                  </div>
                ) : null}
                <div className="bcard-nums">
                  <div>
                    <small>Alokasi aktual</small>
                    <strong data-testid="goal-allocated">{formatRupiah(goal.allocatedAmount)}</strong>
                  </div>
                  <div>
                    <small>Target</small>
                    <strong>{goal.targetAmount !== null ? formatRupiah(goal.targetAmount) : 'Tanpa target'}</strong>
                  </div>
                  <div>
                    <small>Rencana setoran {monthShort}</small>
                    <strong>{formatRupiah(goal.depositPlan.plannedAmount)}</strong>
                  </div>
                  <div>
                    <small>Aktual {monthShort} (masuk progres)</small>
                    <strong className={goal.depositPlan.actualAllocatedAmount > 0 ? 'pos' : ''}>
                      {formatRupiah(goal.depositPlan.actualAllocatedAmount)}
                    </strong>
                  </div>
                </div>
                {goal.depositPlan.itemNames.length > 0 ? (
                  <small className="muted">
                    Pos rencana: {goal.depositPlan.itemNames.join(', ')} · Rencana setoran{' '}
                    {formatRupiah(goal.depositPlan.plannedAmount)} tidak menambah progres sebelum dialokasikan
                    nyata.
                  </small>
                ) : (
                  <small className="muted">
                    Progres hanya dari alokasi aktual yang didukung saldo rekening. Melepas alokasi tanpa belanja
                    tidak dihitung sebagai pengeluaran.
                  </small>
                )}
                {goal.note ? (
                  <small className="muted" data-testid="goal-note">
                    Catatan: {goal.note}
                  </small>
                ) : null}
                {!completed ? (
                  <div className="bcard-foot">
                    <span>
                      {hasTarget
                        ? goal.isTargetReached
                          ? 'Target nominal sudah tercapai. Tandai selesai bila tujuan rampung.'
                          : `Kurang ke target ${formatRupiah(goal.remainingToTarget ?? 0)} · Penarikan terpakai ${formatRupiah(goal.withdrawnAmount)}`
                        : `Penarikan terpakai ${formatRupiah(goal.withdrawnAmount)} · Persentase disembunyikan bila tanpa target.`}
                    </span>
                    <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                      <button
                        type="button"
                        className="btn"
                        style={SMALL_BTN_STYLE}
                        data-testid={`goal-manage-${goal.id}`}
                        onClick={() => setModal({ kind: 'manage', goal, mode: 'allocate' })}
                      >
                        <Icon name="plus" size="sm" />
                        Alokasi / Pakai dana
                      </button>
                      <button
                        type="button"
                        className="btn ghost"
                        style={SMALL_BTN_STYLE}
                        data-testid={`goal-edit-${goal.id}`}
                        onClick={() => setModal({ kind: 'goal', goal })}
                      >
                        <Icon name="edit-3" size="sm" />
                        Ubah
                      </button>
                      <button
                        type="button"
                        className="btn ghost"
                        style={SMALL_BTN_STYLE}
                        data-testid={`goal-complete-${goal.id}`}
                        onClick={() => setModal({ kind: 'complete', goal })}
                      >
                        <Icon name="check" size="sm" />
                        Tandai selesai
                      </button>
                      <button
                        type="button"
                        className="btn ghost"
                        style={SMALL_BTN_STYLE}
                        data-testid={`goal-audit-${goal.id}`}
                        onClick={() => setModal({ kind: 'audit', goal })}
                      >
                        <Icon name="history" size="sm" />
                        Jejak
                      </button>
                    </div>
                  </div>
                ) : (
                  <div className="bcard-foot">
                    <span>
                      Selesai {goal.completedAt ? formatDateShort(goal.completedAt) : ''} · Alokasi aktif tersisa{' '}
                      {formatRupiah(goal.allocatedAmount)} · Penarikan terpakai{' '}
                      {formatRupiah(goal.withdrawnAmount)}
                    </span>
                    <button
                      type="button"
                      className="btn ghost"
                      style={SMALL_BTN_STYLE}
                      data-testid={`goal-audit-${goal.id}`}
                      onClick={() => setModal({ kind: 'audit', goal })}
                    >
                      <Icon name="history" size="sm" />
                      Jejak
                    </button>
                  </div>
                )}
              </article>
            )
          })}
        </section>
      )}

      {modal?.kind === 'goal' ? (
        <GoalFormModal
          key={modal.goal?.id ?? 'new'}
          goal={modal.goal}
          members={workspace.members}
          onClose={() => setModal(null)}
          onSaved={(message) => {
            show(message, 'circle-check')
            setModal(null)
            refresh()
          }}
        />
      ) : null}

      {modal?.kind === 'manage' ? (
        <ManageGoalModal
          key={`${modal.goal.id}-${modal.mode}-${modal.allocationId ?? ''}-${modal.accountId ?? ''}`}
          goal={modal.goal}
          initialMode={modal.mode}
          initialAccountId={modal.accountId}
          initialAllocationId={modal.allocationId}
          accounts={activeAccounts}
          today={workspace.today}
          onClose={() => setModal(null)}
          onSaved={(message) => {
            show(message, 'circle-check')
            setModal(null)
            refresh()
          }}
        />
      ) : null}

      {modal?.kind === 'complete' ? (
        <CompleteGoalModal
          goal={modal.goal}
          onClose={() => setModal(null)}
          onSaved={(message) => {
            show(message, 'circle-check')
            setModal(null)
            refresh()
          }}
        />
      ) : null}

      {modal?.kind === 'audit' ? (
        <EntityAuditModal
          entityType="goal"
          entityId={modal.goal.id}
          title={modal.goal.name}
          onClose={() => setModal(null)}
        />
      ) : null}
    </div>
  )
}

// ---------------------------------------------------------------------------
// Create / edit goal
// ---------------------------------------------------------------------------

function GoalFormModal({
  goal,
  members,
  onClose,
  onSaved,
}: {
  goal: GoalView | null
  members: GoalsWorkspace['members']
  onClose: () => void
  onSaved: (message: string) => void
}) {
  const [name, setName] = useState(goal?.name ?? '')
  const [targetText, setTargetText] = useState(goal?.targetAmount !== null && goal?.targetAmount !== undefined ? String(goal.targetAmount) : '')
  const [targetDate, setTargetDate] = useState(goal?.targetDate ?? '')
  const [ownerUserId, setOwnerUserId] = useState(goal?.ownerUserId ?? '')
  const [note, setNote] = useState(goal?.note ?? '')
  const [operationId, setOperationId] = useState(() => freshPhase4OperationId('goal'))
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setError(null)
    if (!name.trim()) {
      setError('Nama tujuan wajib diisi.')
      return
    }
    let targetAmount: number | null = null
    if (targetText.trim()) {
      const parsed = parseRupiah(targetText)
      if (parsed === null || parsed <= 0) {
        setError('Target nominal harus berupa nominal Rupiah lebih dari Rp0, atau kosongkan untuk tanpa target.')
        return
      }
      targetAmount = parsed
    }
    setBusy(true)
    try {
      const body = {
        name: name.trim(),
        targetAmount,
        targetDate: targetDate || null,
        ownerUserId: ownerUserId || null,
        note: note.trim() || null,
        operationId,
      }
      if (goal) {
        await apiFetch<GoalMutationResult>(`/api/goals/${goal.id}`, {
          method: 'PATCH',
          body: { ...body, baseRevision: goal.revision },
        })
        onSaved(`Tujuan ${name.trim()} diperbarui.`)
      } else {
        await apiFetch<GoalMutationResult>('/api/goals', { method: 'POST', body })
        onSaved(`Tujuan ${name.trim()} ditambahkan.`)
      }
    } catch (err) {
      setError(errorMessage(err))
      setOperationId(freshPhase4OperationId('goal'))
    } finally {
      setBusy(false)
    }
  }

  return (
    <Modal
      open
      onClose={onClose}
      title={goal ? 'Ubah tujuan' : 'Tambah tujuan'}
      actions={
        <>
          <button type="button" className="btn ghost" onClick={onClose}>
            Batal
          </button>
          <button
            type="submit"
            form="goal-form"
            className="btn primary"
            disabled={busy}
            data-testid="goal-save"
          >
            <Icon name="check" />
            {busy ? 'Menyimpan...' : 'Simpan tujuan'}
          </button>
        </>
      }
    >
      <form id="goal-form" className="stack-sm" data-testid="goal-form" onSubmit={(event) => void submit(event)}>
        <div className="field">
          <label htmlFor="goal-name">Nama tujuan</label>
          <input
            id="goal-name"
            className="input"
            maxLength={120}
            placeholder="Dana Rumah"
            value={name}
            data-testid="goal-name"
            onChange={(event) => setName(event.target.value)}
          />
        </div>
        <div className="form-grid">
          <div className="field">
            <label htmlFor="goal-target">Target nominal (opsional, Rp)</label>
            <input
              id="goal-target"
              className="input mono"
              inputMode="decimal"
              placeholder="Kosongkan bila tanpa target"
              value={targetText}
              data-testid="goal-target"
              onChange={(event) => setTargetText(event.target.value)}
            />
          </div>
          <div className="field">
            <label htmlFor="goal-target-date">Target tanggal (opsional)</label>
            <input
              id="goal-target-date"
              type="date"
              className="input"
              value={targetDate}
              data-testid="goal-target-date"
              onChange={(event) => setTargetDate(event.target.value)}
            />
          </div>
        </div>
        <div className="field">
          <label htmlFor="goal-owner">Penanggung jawab (opsional)</label>
          <select
            id="goal-owner"
            className="input"
            value={ownerUserId}
            data-testid="goal-owner"
            onChange={(event) => setOwnerUserId(event.target.value)}
          >
            <option value="">Bersama</option>
            {members.map((member) => (
              <option key={member.userId} value={member.userId}>
                {member.name}
              </option>
            ))}
          </select>
        </div>
        <div className="field">
          <label htmlFor="goal-note-input">Catatan (opsional)</label>
          <input
            id="goal-note-input"
            className="input"
            maxLength={500}
            value={note}
            data-testid="goal-note-input"
            onChange={(event) => setNote(event.target.value)}
          />
        </div>
        <small className="muted">
          Target nominal dan tanggal bersifat opsional. Progres selalu dihitung dari alokasi dana aktual yang
          didukung saldo rekening, bukan dari rencana setoran.
        </small>
        {error ? (
          <div className="banner danger" role="alert" data-testid="goal-form-error">
            <Icon name="alert-circle" />
            <div>{error}</div>
          </div>
        ) : null}
      </form>
    </Modal>
  )
}

// ---------------------------------------------------------------------------
// Complete goal confirmation
// ---------------------------------------------------------------------------

function CompleteGoalModal({
  goal,
  onClose,
  onSaved,
}: {
  goal: GoalView
  onClose: () => void
  onSaved: (message: string) => void
}) {
  const [operationId] = useState(() => freshPhase4OperationId('complete'))
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  async function confirm() {
    setError(null)
    setBusy(true)
    try {
      await apiFetch<GoalMutationResult>(`/api/goals/${goal.id}/complete`, {
        method: 'POST',
        body: { operationId, baseRevision: goal.revision },
      })
      onSaved(`Tujuan ${goal.name} ditandai selesai.`)
    } catch (err) {
      setError(errorMessage(err))
    } finally {
      setBusy(false)
    }
  }

  return (
    <Modal
      open
      onClose={onClose}
      title={`Tandai ${goal.name} selesai`}
      actions={
        <>
          <button type="button" className="btn ghost" onClick={onClose}>
            Batal
          </button>
          <button
            type="button"
            className="btn primary"
            disabled={busy}
            data-testid="goal-complete-confirm"
            onClick={() => void confirm()}
          >
            <Icon name="check" />
            {busy ? 'Menyimpan...' : 'Tandai selesai'}
          </button>
        </>
      }
    >
      <div className="stack-sm" data-testid="goal-complete-modal">
        <p className="muted" style={{ fontSize: 14 }}>
          Tujuan {goal.name} akan dipindahkan ke daftar selesai. Target nominal tidak wajib tercapai. Alokasi dana
          aktif yang masih tercatat ({formatRupiah(goal.allocatedAmount)}) tetap dapat dilepas atau dipakai dari
          halaman ini sebelum atau sesudah ditandai selesai.
        </p>
        {error ? (
          <div className="banner danger" role="alert" data-testid="goal-complete-error">
            <Icon name="alert-circle" />
            <div>{error}</div>
          </div>
        ) : null}
      </div>
    </Modal>
  )
}

// ---------------------------------------------------------------------------
// Allocate / use / release goal funds
// ---------------------------------------------------------------------------

function ManageGoalModal({
  goal,
  initialMode,
  initialAccountId,
  initialAllocationId,
  accounts,
  today,
  onClose,
  onSaved,
}: {
  goal: GoalView
  initialMode: ManageMode
  initialAccountId?: string
  initialAllocationId?: string
  accounts: GoalsWorkspaceAccount[]
  today: string
  onClose: () => void
  onSaved: (message: string) => void
}) {
  const allocations = goal.allocations
  const hasAllocations = allocations.length > 0
  const fallbackAccountId =
    accounts.find((account) => goal.backingAccountIds.includes(account.id))?.id ?? accounts[0]?.id ?? ''
  const [mode, setMode] = useState<ManageMode>(
    (initialMode === 'use' || initialMode === 'release') && !hasAllocations ? 'allocate' : initialMode,
  )
  const [accountId, setAccountId] = useState(initialAccountId ?? fallbackAccountId)
  const [amountText, setAmountText] = useState('')
  const [allocationId, setAllocationId] = useState(
    initialAllocationId ?? allocations.find((entry) => entry.accountId === (initialAccountId ?? fallbackAccountId))?.id ?? allocations[0]?.id ?? '',
  )
  const [useAmountText, setUseAmountText] = useState('')
  const [occurredOn, setOccurredOn] = useState(today)
  const [budgetItemId, setBudgetItemId] = useState('')
  const [description, setDescription] = useState('')
  const [releaseAmountText, setReleaseAmountText] = useState('')
  const [detailItems, setDetailItems] = useState<Array<{ id: string; name: string }>>([])
  const [operationId, setOperationId] = useState(() => freshPhase4OperationId('goal-transfer'))
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const selectedAccount = accounts.find((account) => account.id === accountId) ?? null
  const selectedAllocation = allocations.find((entry) => entry.id === allocationId) ?? null
  const parsedAllocate = parseRupiah(amountText)
  const parsedUse = parseRupiah(useAmountText)
  const parsedRelease = releaseAmountText.trim() ? parseRupiah(releaseAmountText) : null

  useEffect(() => {
    if (mode !== 'use') return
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
  }, [mode, occurredOn])

  function switchMode(next: ManageMode) {
    setMode(next)
    setError(null)
    setOperationId(freshPhase4OperationId('goal-transfer'))
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setError(null)
    if (mode === 'allocate') {
      if (!selectedAccount) {
        setError('Pilih rekening tempat dana tujuan ditandai.')
        return
      }
      if (parsedAllocate === null || parsedAllocate <= 0) {
        setError('Nominal alokasi harus berupa Rupiah lebih dari Rp0.')
        return
      }
      if (parsedAllocate > selectedAccount.availableAmount) {
        setError(
          `Saldo bebas ${selectedAccount.name} hanya ${formatRupiah(Math.max(0, selectedAccount.availableAmount))}. Transfer dana masuk dulu atau kurangi nominal.`,
        )
        return
      }
      setBusy(true)
      try {
        await apiFetch<{ allocationId: string }>(`/api/goals/${goal.id}/allocations`, {
          method: 'POST',
          body: { accountId: selectedAccount.id, amount: parsedAllocate, operationId },
        })
        onSaved(
          `${formatRupiah(parsedAllocate)} dialokasikan untuk ${goal.name} dari ${selectedAccount.name}.`,
        )
      } catch (err) {
        setError(errorMessage(err))
        setOperationId(freshPhase4OperationId('goal-transfer'))
      } finally {
        setBusy(false)
      }
      return
    }
    if (!selectedAllocation) {
      setError('Pilih alokasi aktif yang akan dikelola.')
      return
    }
    if (mode === 'use') {
      if (parsedUse === null || parsedUse <= 0) {
        setError('Nominal pemakaian harus berupa Rupiah lebih dari Rp0.')
        return
      }
      if (parsedUse > selectedAllocation.amount) {
        setError(
          `Nominal pemakaian melebihi alokasi aktif di ${selectedAllocation.accountName} (${formatRupiah(selectedAllocation.amount)}).`,
        )
        return
      }
      if (!occurredOn) {
        setError('Tanggal pemakaian wajib diisi.')
        return
      }
      setBusy(true)
      try {
        await apiFetch<{ allocationRemainingAmount: number; status: 'posted' | 'scheduled' }>(
          `/api/goals/${goal.id}/use`,
          {
            method: 'POST',
            body: {
              allocationId: selectedAllocation.id,
              amount: parsedUse,
              baseRevision: selectedAllocation.revision,
              occurredOn,
              budgetItemId: budgetItemId || undefined,
              description: description.trim() || undefined,
              operationId,
            },
          },
        )
        onSaved(
          `Pemakaian ${formatRupiah(parsedUse)} dari ${goal.name} dicatat pada ${formatDateShort(occurredOn)}.`,
        )
      } catch (err) {
        setError(errorMessage(err))
        setOperationId(freshPhase4OperationId('goal-transfer'))
      } finally {
        setBusy(false)
      }
      return
    }
    if (releaseAmountText.trim() && (parsedRelease === null || parsedRelease <= 0)) {
      setError('Nominal pelepasan harus berupa Rupiah lebih dari Rp0, atau kosongkan untuk melepas semua.')
      return
    }
    if (parsedRelease !== null && parsedRelease > selectedAllocation.amount) {
      setError(
        `Nominal pelepasan melebihi alokasi aktif (${formatRupiah(selectedAllocation.amount)}).`,
      )
      return
    }
    setBusy(true)
    try {
      const result = await apiFetch<{ releasedAmount: number; remainingAmount: number }>(
        `/api/goals/${goal.id}/allocations/${selectedAllocation.id}/release`,
        {
          method: 'POST',
          body: {
            amount: parsedRelease ?? undefined,
            baseRevision: selectedAllocation.revision,
            operationId,
          },
        },
      )
      onSaved(
        `${formatRupiah(result.releasedAmount)} dilepas dari ${goal.name}; sisa alokasi ${formatRupiah(result.remainingAmount)}. Bukan pengeluaran.`,
      )
    } catch (err) {
      setError(errorMessage(err))
      setOperationId(freshPhase4OperationId('goal-transfer'))
    } finally {
      setBusy(false)
    }
  }

  const saveLabel =
    mode === 'allocate' ? 'Konfirmasi alokasi' : mode === 'use' ? 'Konfirmasi pemakaian' : 'Lepas alokasi'

  return (
    <Modal
      open
      onClose={onClose}
      title="Alokasi atau pakai dana tujuan"
      actions={
        <>
          <button type="button" className="btn ghost" onClick={onClose}>
            Batal
          </button>
          <button
            type="submit"
            form="goal-manage-form"
            className="btn primary"
            disabled={busy || (mode !== 'allocate' && !selectedAllocation)}
            data-testid="goal-manage-save"
          >
            <Icon name="check" />
            {busy ? 'Menyimpan...' : saveLabel}
          </button>
        </>
      }
    >
      <form
        id="goal-manage-form"
        className="stack-sm"
        data-testid="goal-manage-modal"
        onSubmit={(event) => void submit(event)}
      >
        <small className="muted">
          Tujuan: {goal.name} · Alokasi aktual {formatRupiah(goal.allocatedAmount)} · Perlu koneksi online untuk
          cek atomik
        </small>
        <div className="pills" role="tablist" aria-label="Jenis pengelolaan dana tujuan">
          <button
            type="button"
            className={`pill${mode === 'allocate' ? ' active' : ''}`}
            role="tab"
            aria-selected={mode === 'allocate'}
            data-testid="goal-manage-mode-allocate"
            onClick={() => switchMode('allocate')}
          >
            Tandai saldo rekening
          </button>
          <button
            type="button"
            className={`pill${mode === 'use' ? ' active' : ''}`}
            role="tab"
            aria-selected={mode === 'use'}
            disabled={!hasAllocations}
            data-testid="goal-manage-mode-use"
            onClick={() => switchMode('use')}
          >
            Pakai dana tujuan
          </button>
          <button
            type="button"
            className={`pill${mode === 'release' ? ' active' : ''}`}
            role="tab"
            aria-selected={mode === 'release'}
            disabled={!hasAllocations}
            data-testid="goal-manage-mode-release"
            onClick={() => switchMode('release')}
          >
            Lepas alokasi
          </button>
        </div>

        {mode === 'allocate' ? (
          <>
            <div className="form-grid">
              <div className="field">
                <label htmlFor="goal-allocate-account">Rekening tujuan</label>
                <select
                  id="goal-allocate-account"
                  className="input"
                  value={accountId}
                  data-testid="goal-allocate-account"
                  onChange={(event) => setAccountId(event.target.value)}
                >
                  <option value="">Pilih rekening</option>
                  {accounts.map((account) => (
                    <option key={account.id} value={account.id}>
                      {account.name} (Bebas {formatRupiah(Math.max(0, account.availableAmount))})
                    </option>
                  ))}
                </select>
              </div>
              <div className="field">
                <label htmlFor="goal-allocate-amount">Nominal (Rp)</label>
                <input
                  id="goal-allocate-amount"
                  className="input mono"
                  inputMode="decimal"
                  placeholder="0"
                  value={amountText}
                  data-testid="goal-allocate-amount"
                  onChange={(event) => setAmountText(event.target.value)}
                />
              </div>
            </div>
            {selectedAccount ? (
              <div className="bcard-nums">
                <div>
                  <small>Saldo rekening</small>
                  <strong>{formatRupiah(selectedAccount.cachedBalance)}</strong>
                </div>
                <div>
                  <small>Sudah dialokasikan</small>
                  <strong>{formatRupiah(selectedAccount.activeAllocatedAmount)}</strong>
                </div>
                <div>
                  <small>Dana bebas saat ini</small>
                  <strong className={selectedAccount.availableAmount < 0 ? 'neg' : 'pos'}>
                    {formatRupiah(selectedAccount.availableAmount)}
                  </strong>
                </div>
                <div>
                  <small>Dana bebas setelah alokasi</small>
                  <strong
                    className={
                      parsedAllocate !== null && parsedAllocate > selectedAccount.availableAmount
                        ? 'neg'
                        : 'pos'
                    }
                  >
                    {formatRupiah(
                      selectedAccount.availableAmount - (parsedAllocate !== null && parsedAllocate > 0 ? parsedAllocate : 0),
                    )}
                  </strong>
                </div>
              </div>
            ) : null}
            <div className="preview-box">
              <span>
                Menandai saldo rekening tidak menambah aset atau belanja. Jika dana masih di rekening lain,
                transfer dulu lewat halaman Catat, lalu tandai di sini.
              </span>
            </div>
          </>
        ) : null}

        {mode === 'use' && selectedAllocation ? (
          <>
            <div className="field">
              <label htmlFor="goal-use-allocation">Alokasi aktif</label>
              <select
                id="goal-use-allocation"
                className="input"
                value={allocationId}
                data-testid="goal-use-allocation"
                onChange={(event) => setAllocationId(event.target.value)}
              >
                {allocations.map((allocation) => (
                  <option key={allocation.id} value={allocation.id}>
                    {allocation.accountName} ({formatRupiah(allocation.amount)})
                  </option>
                ))}
              </select>
            </div>
            <div className="form-grid">
              <div className="field">
                <label htmlFor="goal-use-amount">Nominal dipakai (Rp)</label>
                <input
                  id="goal-use-amount"
                  className="input mono"
                  inputMode="decimal"
                  placeholder="0"
                  value={useAmountText}
                  data-testid="goal-use-amount"
                  onChange={(event) => setUseAmountText(event.target.value)}
                />
              </div>
              <div className="field">
                <label htmlFor="goal-use-date">Tanggal pemakaian</label>
                <input
                  id="goal-use-date"
                  type="date"
                  className="input"
                  value={occurredOn}
                  max={today}
                  data-testid="goal-use-date"
                  onChange={(event) => setOccurredOn(event.target.value)}
                />
              </div>
            </div>
            <div className="field">
              <label htmlFor="goal-use-budget-item">Pos pengeluaran detail (opsional)</label>
              <select
                id="goal-use-budget-item"
                className="input"
                value={budgetItemId}
                data-testid="goal-use-budget-item"
                onChange={(event) => setBudgetItemId(event.target.value)}
              >
                <option value="">Tidak tertaut pos budget</option>
                {detailItems.map((item) => (
                  <option key={item.id} value={item.id}>
                    {item.name}
                  </option>
                ))}
              </select>
              <small className="hint">
                Pilih pos pengeluaran detail bila pemakaian dana tujuan juga ingin tercatat di realisasi pos
                tersebut.
              </small>
            </div>
            <div className="field">
              <label htmlFor="goal-use-description">Keterangan (opsional)</label>
              <input
                id="goal-use-description"
                className="input"
                maxLength={500}
                placeholder="Pemakaian dana tujuan"
                value={description}
                data-testid="goal-use-description"
                onChange={(event) => setDescription(event.target.value)}
              />
            </div>
            <div className="preview-box">
              <span>
                Pemakaian mengurangi saldo rekening {selectedAllocation.accountName} dan alokasi aktif sebesar
                nominal yang dipakai. Bukan pengeluaran konsumsi biasa kecuali ditautkan ke pos budget.
              </span>
            </div>
          </>
        ) : null}

        {mode === 'release' && selectedAllocation ? (
          <>
            <div className="field">
              <label htmlFor="goal-release-allocation">Alokasi aktif</label>
              <select
                id="goal-release-allocation"
                className="input"
                value={allocationId}
                data-testid="goal-release-allocation"
                onChange={(event) => {
                  setAllocationId(event.target.value)
                  setReleaseAmountText('')
                }}
              >
                {allocations.map((allocation) => (
                  <option key={allocation.id} value={allocation.id}>
                    {allocation.accountName} ({formatRupiah(allocation.amount)})
                  </option>
                ))}
              </select>
            </div>
            <div className="field">
              <label htmlFor="goal-release-amount">Nominal dilepas (Rp, opsional)</label>
              <input
                id="goal-release-amount"
                className="input mono"
                inputMode="decimal"
                placeholder={`Kosongkan untuk melepas semua ${formatRupiah(selectedAllocation.amount)}`}
                value={releaseAmountText}
                data-testid="goal-release-amount"
                onChange={(event) => setReleaseAmountText(event.target.value)}
              />
            </div>
            <div className="preview-box">
              <span>
                Melepas alokasi mengembalikan dana menjadi saldo bebas di {selectedAllocation.accountName} tanpa
                mencatat pengeluaran. Saldo rekening tidak berubah.
              </span>
            </div>
          </>
        ) : null}

        {mode !== 'allocate' && !selectedAllocation ? (
          <p className="muted" data-testid="goal-manage-no-allocations">
            Belum ada alokasi aktif untuk tujuan ini. Tandai saldo rekening terlebih dahulu.
          </p>
        ) : null}

        {error ? (
          <div className="banner danger" role="alert" data-testid="goal-manage-error">
            <Icon name="alert-circle" />
            <div>{error}</div>
          </div>
        ) : null}
      </form>
    </Modal>
  )
}
