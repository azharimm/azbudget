import { Link } from '@tanstack/react-router'
import { useCallback, useEffect, useState, type CSSProperties, type FormEvent } from 'react'
import { EntityAuditModal } from '@/components/audit-panel'
import { Icon } from '@/components/icon'
import { useLocale } from '@/components/providers/locale-provider'
import { useSession } from '@/components/providers/session-provider'
import { useSync } from '@/components/providers/sync-provider'
import { useToast } from '@/components/providers/toast-provider'
import { SyncStatusBanners, SyncStatusChip } from '@/components/sync-status-chip'
import {
  FUNDING_SOURCE_LABEL,
  ITEM_KIND_LABEL,
  itemModeLabel,
  rupiahDeltaClass,
} from '@/components/phase3-labels'
import { Modal } from '@/components/ui/modal'
import { apiFetch, ApiClientError, errorMessage } from '@/lib/api'
import {
  formatDateShort,
  formatDateTime,
  formatMonthLabel,
  formatMonthShort,
  nextMonthOf,
  prevMonthOf,
} from '@/lib/format-date'
import { formatRupiah, formatRupiahSigned, parseRupiah } from '@/shared/format'
import {
  freshOperationId,
  type BudgetItemMutationResult,
  type BudgetItemView,
  type BudgetPeriodMutationResult,
  type BudgetWorkspace,
  type FundingCreateResult,
  type RemainingFundsTreatment,
} from '@/shared/phase3'
import { REMAINING_TREATMENT_OPTIONS, type ReviewAcknowledgeResult } from '@/shared/phase5'

const REVIEW_ITEMS: Array<{ key: string; title: string }> = [
  { key: 'categories', title: '1. Periksa pos detail & laporan ringkas' },
  { key: 'balances', title: '2. Cocokkan saldo rekening yang relevan; tandai yang belum diperiksa' },
  { key: 'goals', title: '3. Periksa setoran tujuan aktual' },
  { key: 'variance', title: '4. Lihat selisih terhadap rencana awal & budget berjalan' },
  { key: 'remaining', title: '5. Pilih penggunaan sisa (tanpa saldo awal ganda)' },
  { key: 'notes', title: '6. Simpan catatan review & konfirmasi baca berdua' },
  { key: 'close_period', title: '7. Tutup periode untuk mencegah perubahan tidak sengaja' },
]

type BudgetModal =
  | { kind: 'item'; item: BudgetItemView | null }
  | { kind: 'revision'; item: BudgetItemView }
  | { kind: 'funding'; itemId: string | null }
  | { kind: 'delete'; item: BudgetItemView }
  | { kind: 'close' }
  | { kind: 'reopen' }
  | { kind: 'audit'; entityType: string; entityId: string; title: string }
  | null

export function BudgetPage() {
  const { t } = useLocale()
  const { me } = useSession()
  const { show } = useToast()
  const { isOnline, saveSnapshot, loadSnapshot, snapshotsTick, markOfflineFromNetworkError } = useSync()
  const [month, setMonth] = useState<string | null>(null)
  const [workspace, setWorkspace] = useState<BudgetWorkspace | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [tick, setTick] = useState(0)
  const [modal, setModal] = useState<BudgetModal>(null)
  const [reviewOpen, setReviewOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const [reviewBusy, setReviewBusy] = useState(false)
  const [ackBusy, setAckBusy] = useState(false)
  const [remainingTreatment, setRemainingTreatment] = useState<RemainingFundsTreatment>('keep_in_account')
  const [flaggedAccountIds, setFlaggedAccountIds] = useState<string[]>([])

  const refresh = useCallback(() => setTick((value) => value + 1), [])

  useEffect(() => {
    let active = true
    const path = month ? `/api/budget?month=${encodeURIComponent(month)}` : '/api/budget'
    apiFetch<BudgetWorkspace>(path)
      .then((data) => {
        if (!active) return
        setWorkspace(data)
        if (!month) void saveSnapshot('budget', data)
        setRemainingTreatment(data.review.remainingTreatment ?? 'keep_in_account')
        setFlaggedAccountIds(data.review.flaggedAccountIds ?? [])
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
            setRemainingTreatment(cached.data.review.remainingTreatment ?? 'keep_in_account')
            setFlaggedAccountIds(cached.data.review.flaggedAccountIds ?? [])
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

  function changeMonth(next: string) {
    if (!next) return
    setLoading(true)
    setMonth(next)
  }

  function retryLoad() {
    setLoading(true)
    refresh()
  }

  async function copyPrevious() {
    if (!workspace) return
    const prev = prevMonthOf(workspace.month)
    setBusy(true)
    try {
      const result = await apiFetch<BudgetPeriodMutationResult>('/api/budget/periods', {
        method: 'POST',
        body: {
          month: workspace.month,
          copyFromMonth: prev,
          operationId: freshOperationId(),
        },
      })
      show(
        `Rencana ${formatMonthShort(prev)} disalin (${result.month}). Realisasi dan laporan tidak ikut disalin.`,
        'copy',
      )
      setLoading(true)
      refresh()
    } catch (err) {
      show(errorMessage(err), 'alert-circle')
    } finally {
      setBusy(false)
    }
  }

  async function createEmptyPeriod() {
    if (!workspace) return
    setBusy(true)
    try {
      await apiFetch<BudgetPeriodMutationResult>('/api/budget/periods', {
        method: 'POST',
        body: {
          month: workspace.month,
          copyFromMonth: null,
          operationId: freshOperationId(),
        },
      })
      show(`Periode ${formatMonthShort(workspace.month)} siap disusun`, 'calendar')
      setLoading(true)
      refresh()
    } catch (err) {
      show(errorMessage(err), 'alert-circle')
    } finally {
      setBusy(false)
    }
  }

  async function copyToNextMonth() {
    if (!workspace) return
    const targetMonth = nextMonthOf(workspace.month)
    setBusy(true)
    try {
      const result = await apiFetch<BudgetPeriodMutationResult>('/api/budget/periods', {
        method: 'POST',
        body: {
          month: targetMonth,
          copyFromMonth: workspace.month,
          operationId: freshOperationId(),
        },
      })
      show(
        `Rencana ${formatMonthShort(workspace.month)} disalin ke ${formatMonthShort(result.month)}. Saldo rekening berlanjut tanpa saldo awal ganda.`,
        'copy',
      )
      setLoading(true)
      setMonth(result.month)
      refresh()
    } catch (err) {
      show(errorMessage(err), 'alert-circle')
    } finally {
      setBusy(false)
    }
  }

  function toggleFlaggedAccount(accountId: string) {
    setFlaggedAccountIds((prev) =>
      prev.includes(accountId) ? prev.filter((id) => id !== accountId) : [...prev, accountId],
    )
  }

  async function handleAcknowledgeReview() {
    if (!workspace?.period) return
    setAckBusy(true)
    try {
      await apiFetch<ReviewAcknowledgeResult>('/api/budget/review/acknowledge', {
        method: 'POST',
        body: {
          periodId: workspace.period.id,
          operationId: freshOperationId(),
        },
      })
      show('Konfirmasi sudah membaca review disimpan', 'check')
      refresh()
    } catch (err) {
      show(errorMessage(err), 'alert-circle')
    } finally {
      setAckBusy(false)
    }
  }

  async function handleSaveReview(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!workspace?.period) return
    const form = new FormData(event.currentTarget)
    const checklist = REVIEW_ITEMS.map(({ key }) => ({
      key,
      checked: form.get(`chk-${key}`) === 'on',
    }))
    const noteRaw = String(form.get('note') ?? '').trim()
    setReviewBusy(true)
    try {
      await apiFetch('/api/budget/review', {
        method: 'POST',
        body: {
          periodId: workspace.period.id,
          checklist,
          remainingTreatment,
          flaggedAccountIds,
          note: noteRaw || null,
          acknowledge: true,
          operationId: freshOperationId(),
        },
      })
      show('Review bulan tersimpan', 'check-square')
      refresh()
    } catch (err) {
      show(errorMessage(err), 'alert-circle')
    } finally {
      setReviewBusy(false)
    }
  }

  function handleSaved(message: string) {
    show(message, 'circle-check')
    setModal(null)
    setLoading(true)
    refresh()
  }

  if (loading && !workspace) {
    return (
      <div data-testid="budget-loading">
        <div className="topbar">
          <div>
            <h1>
              {t('Monthly Budget', 'Budget Bulanan')} ·{' '}
              <span className="muted" style={{ fontWeight: 700 }}>
                {month ? formatMonthLabel(month) : '…'}
              </span>
            </h1>
          </div>
        </div>
        <div className="card pad stack">
          <div className="sk" style={{ height: 18, width: '38%' }} />
          <div className="sk" style={{ height: 14, width: '70%' }} />
          <p className="muted">{t('Loading monthly budget...', 'Memuat budget bulanan...')}</p>
        </div>
      </div>
    )
  }

  if (!workspace) {
    return (
      <div data-testid="budget-error">
        <div className="topbar">
          <div>
            <h1>{t('Monthly Budget', 'Budget Bulanan')}</h1>
          </div>
        </div>
        <div className="card pad stack">
          <div className="banner danger" role="alert">
            <Icon name="alert-circle" />
            <div>{error ?? t('Budget could not be loaded.', 'Budget belum bisa dimuat.')}</div>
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

  const currentMonth = workspace.month
  const period = workspace.period
  const closed = period?.status === 'closed'
  const consumptionItems = workspace.items.filter((item) => item.kind !== 'goal_deposit')
  const goalItems = workspace.items.filter((item) => item.kind === 'goal_deposit')
  const activeAccounts = workspace.accounts.filter((account) => account.status === 'active')
  const pocketAccounts = activeAccounts.filter((account) => account.isDedicatedPocket)
  const prevMonth = prevMonthOf(currentMonth)
  const nextMonth = nextMonthOf(currentMonth)
  const previousPeriod = workspace.periods.find((entry) => entry.month === prevMonth)
  const nextPeriod = workspace.periods.find((entry) => entry.month === nextMonth)
  const currentUserAck = workspace.review.acknowledgements.some(
    (ack) => ack.userId === me?.user.id,
  )
  const totalRealization = consumptionItems.reduce((sum, item) => sum + (item.realization ?? 0), 0)
  const currentBudgetTotal = consumptionItems.reduce((sum, item) => sum + item.currentBudget, 0)
  const initialBudgetTotal = consumptionItems.reduce((sum, item) => sum + item.plannedAmount, 0)
  const flaggedNames = (ids: string[]) =>
    ids
      .map((id) => workspace.items.find((item) => item.id === id)?.name)
      .filter((name): name is string => Boolean(name))
      .join(', ')
  const unreportedNames = flaggedNames(workspace.totals.unreportedItemIds)
  const staleNames = flaggedNames(workspace.totals.staleItemIds)
  const reviewNames = flaggedNames(workspace.totals.needsReviewItemIds)

  return (
    <div data-testid="budget-page">
      <div className="topbar">
        <div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
            <h1>
              {t('Monthly Budget', 'Budget Bulanan')} ·{' '}
              <span className="muted" style={{ fontWeight: 700 }} data-testid="budget-month-label">
                {formatMonthLabel(currentMonth)}
              </span>
            </h1>
            <SyncStatusChip timezone={workspace.household.timezone} testId="budget-sync-chip" />
          </div>
          <p className="topbar-sub">
            {closed
              ? `Ditutup ${period?.closeCompleteness === 'incomplete' ? 'dengan data belum lengkap' : 'dengan data lengkap'}${
                  period?.closedAt ? ` pada ${formatDateShort(period.closedAt.slice(0, 10))}` : ''
                } · Perubahan dikunci.`
              : t(
                  'Mode (detail or summary) is set per category per month. Goal plans do not inflate consumption totals.',
                  'Mode (detail atau ringkas) dipilih per pos per bulan. Rencana setoran tidak masuk belanja konsumsi.',
                )}
          </p>
        </div>
        <div className="topbar-acts">
          {closed ? (
            <span className="sync-chip danger" data-testid="budget-closed-chip">
              <Icon name="lock" />
              {t('Month closed', 'Bulan ditutup')}
            </span>
          ) : null}
          <button
            type="button"
            className="btn iconbtn"
            aria-label={t('Previous month', 'Bulan sebelumnya')}
            data-testid="budget-prev-month"
            onClick={() => changeMonth(prevMonthOf(currentMonth))}
          >
            <span aria-hidden="true">‹</span>
          </button>
          <input
            type="month"
            className="input mono"
            style={{ width: 'auto', minWidth: 150 }}
            aria-label={t('Choose month', 'Pilih bulan')}
            data-testid="budget-month-input"
            value={currentMonth}
            onChange={(event) => {
              if (event.target.value) changeMonth(event.target.value)
            }}
          />
          <button
            type="button"
            className="btn iconbtn"
            aria-label={t('Next month', 'Bulan berikutnya')}
            data-testid="budget-next-month"
            onClick={() => changeMonth(nextMonthOf(currentMonth))}
          >
            <span aria-hidden="true">›</span>
          </button>
          {period && !closed ? (
            <>
              <button
                type="button"
                className="btn"
                data-testid="budget-add-item"
                disabled={!isOnline}
                onClick={() => setModal({ kind: 'item', item: null })}
              >
                <Icon name="plus" />
                {t('Add category', 'Tambah pos')}
              </button>
              <button
                type="button"
                className="btn"
                data-testid="budget-add-funding"
                disabled={!isOnline || consumptionItems.length === 0}
                onClick={() => setModal({ kind: 'funding', itemId: null })}
              >
                <Icon name="plus" />
                {t('Add funding', 'Tambah pendanaan')}
              </button>
              <button
                type="button"
                className="btn primary"
                data-testid="budget-open-review"
                disabled={!isOnline}
                onClick={() => setReviewOpen(true)}
              >
                <Icon name="check-square" />
                {t('Review & close', 'Review & tutup bulan')}
              </button>
            </>
          ) : null}
          {period && closed ? (
            <button
              type="button"
              className="btn primary"
              data-testid="budget-reopen"
              disabled={!isOnline}
              onClick={() => setModal({ kind: 'reopen' })}
            >
              <Icon name="rotate-ccw" />
              {t('Reopen month (online)', 'Buka ulang bulan (online)')}
            </button>
          ) : null}
          {period ? (
            <button
              type="button"
              className="btn ghost"
              data-testid="budget-period-audit"
              onClick={() =>
                setModal({
                  kind: 'audit',
                  entityType: 'budget_period',
                  entityId: period.id,
                  title: `Periode ${formatMonthLabel(currentMonth)}`,
                })
              }
            >
              <Icon name="history" />
              Jejak periode
            </button>
          ) : null}
        </div>
      </div>

      <div className="stack" style={{ marginBottom: 'var(--s4)' }}>
        <SyncStatusBanners timezone={workspace.household.timezone} />
        {!isOnline ? (
          <div className="banner info" data-testid="budget-offline-lock">
            <Icon name="lock" />
            <div>
              <b>Pengaturan pos, pendanaan, review, dan tutup bulan memerlukan koneksi online.</b>
              <span className="muted" style={{ display: 'block', fontSize: 13 }}>
                Anda tetap bisa membaca rencana dan status laporan bulan ini dari cache lokal. Untuk mencatat
                transaksi detail atau laporan ringkas baru saat offline, buka halaman Catat.
              </span>
            </div>
          </div>
        ) : null}
      </div>

      {error ? (
        <div className="banner danger" role="alert" style={{ marginBottom: 'var(--s4)' }}>
          <Icon name="alert-circle" />
          <div>{error}</div>
          <div className="acts">
            <button type="button" className="btn" onClick={retryLoad}>
              <Icon name="refresh-cw" />
              Coba lagi
            </button>
          </div>
        </div>
      ) : null}

      {!period ? (
        <section className="state" data-testid="budget-empty">
          <div className="big">
            <Icon name="calendar" />
          </div>
          <h1 style={{ fontSize: 'var(--fs-xl)' }}>
            Budget {formatMonthLabel(currentMonth)} belum diisi
          </h1>
          <p className="muted">
            {t(
              `Copy category structure and initial plan from ${formatMonthLabel(prevMonth)}, or start fresh. Actual spend, payment status, and balance snapshots are never copied.`,
              `Salin struktur pos dan rencana awal dari ${formatMonthLabel(prevMonth)}, atau susun baru. Realisasi, status bayar, dan laporan saldo tidak ikut disalin.`,
            )}
          </p>
          <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', justifyContent: 'center' }}>
            {previousPeriod ? (
              <button
                type="button"
                className="btn primary"
                data-testid="budget-copy-prev"
                disabled={busy}
                onClick={() => void copyPrevious()}
              >
                <Icon name="copy" />
                Salin rencana dari {formatMonthShort(prevMonth)}
              </button>
            ) : null}
            <button
              type="button"
              className={previousPeriod ? 'btn' : 'btn primary'}
              data-testid="budget-create-empty"
              disabled={busy}
              onClick={() => void createEmptyPeriod()}
            >
              <Icon name="plus" />
              Susun dari awal
            </button>
          </div>
        </section>
      ) : null}

      {period && closed ? (
        <div className="banner warn" data-testid="budget-closed-banner" style={{ marginBottom: 'var(--s4)' }}>
          <Icon name="lock" />
          <div>
            <b>
              {formatMonthLabel(currentMonth)} ditutup (
              {period.closeCompleteness === 'incomplete'
                ? 'Ditutup dengan data belum lengkap'
                : 'Ditutup dengan data lengkap'}
              )
            </b>
            <p className="muted" style={{ fontSize: 13 }}>
              {workspace.totals.unreportedCount > 0
                ? `${workspace.totals.unreportedCount} pos ringkas belum dilaporkan saat penutupan. `
                : ''}
              Catatan terlindungi dari edit kecuali dibuka ulang saat online. Saldo rekening berlanjut tanpa
              saldo awal ganda.
            </p>
          </div>
          <div className="acts">
            {nextPeriod ? (
              <button
                type="button"
                className="btn primary"
                data-testid="budget-open-next"
                onClick={() => changeMonth(nextMonth)}
              >
                <Icon name="calendar" />
                Buka {formatMonthShort(nextMonth)}
              </button>
            ) : (
              <button
                type="button"
                className="btn primary"
                disabled={busy}
                data-testid="budget-copy-next"
                onClick={() => void copyToNextMonth()}
              >
                <Icon name="copy" />
                Salin rencana ke {formatMonthShort(nextMonth)}
              </button>
            )}
          </div>
        </div>
      ) : null}

      {period
        ? workspace.warnings.map((warning) => (
            <div
              key={warning.code}
              className={`banner ${warning.severity === 'danger' ? 'danger' : 'warn'}`}
              data-testid={`budget-warning-${warning.code}`}
              style={{ marginBottom: 'var(--s4)' }}
            >
              <Icon name="triangle-alert" />
              <div>
                <b>{warning.message}</b>
                <p className="muted" style={{ fontSize: 13 }}>
                  {warning.code === 'UNBALANCED_PLAN'
                    ? 'Pemasukan rencana memakai pemasukan yang sudah tercatat. Jangan menganggap dana yang belum tercatat tersedia.'
                    : warning.code === 'UNFUNDED_PLAN'
                      ? 'Pos yang belum didanai tetap bisa dilaporkan, tetapi pendanaan perlu dicatat terpisah.'
                      : 'Tambahan dana tidak otomatis menaikkan budget. Selisih terhadap rencana awal tetap ditampilkan transparan.'}
                </p>
              </div>
              {!closed && warning.code === 'UNFUNDED_PLAN' ? (
                <div className="acts">
                  <button
                    type="button"
                    className="btn"
                    onClick={() => setModal({ kind: 'funding', itemId: null })}
                  >
                    Tambah dana
                  </button>
                </div>
              ) : null}
            </div>
          ))
        : null}

      {period && !closed && !workspace.totals.complete ? (
        <div className="banner warn" data-testid="budget-incomplete-banner" style={{ marginBottom: 'var(--s4)' }}>
          <Icon name="clock" />
          <div>
            <b>
              Data bulan ini belum lengkap:{' '}
              {[
                workspace.totals.unreportedCount > 0
                  ? `${workspace.totals.unreportedCount} pos belum dilaporkan`
                  : null,
                workspace.totals.staleCount > 0
                  ? `${workspace.totals.staleCount} laporan perlu diperbarui`
                  : null,
                workspace.totals.needsReviewCount > 0
                  ? `${workspace.totals.needsReviewCount} laporan perlu ditinjau`
                  : null,
              ]
                .filter(Boolean)
                .join(' · ')}
            </b>
            <p className="muted" style={{ fontSize: 13 }}>
              {unreportedNames ? `Belum dilaporkan: ${unreportedNames}. ` : ''}
              {staleNames ? `Perlu diperbarui (>7 hari): ${staleNames}. ` : ''}
              {reviewNames ? `Perlu ditinjau ulang: ${reviewNames}. ` : ''}
              Pos belum dilaporkan tidak dianggap nol.
            </p>
          </div>
        </div>
      ) : null}

      {period ? (
        <>
          <section className="cols-4" style={{ marginBottom: 'var(--s5)' }}>
            <article className="kpi">
              <span className="lbl">Pemasukan tercatat</span>
              <strong className="val">{formatRupiah(workspace.totals.recordedIncome)}</strong>
              <span className="sub">Pemasukan rencana = pemasukan tercatat</span>
            </article>
            <article className="kpi">
              <span className="lbl">Rencana belanja</span>
              <strong className="val" data-testid="budget-kpi-consumption">
                {formatRupiah(workspace.totals.consumptionPlan)}
              </strong>
              <span className="sub">
                Rencana awal {formatRupiah(initialBudgetTotal)} · Budget berjalan{' '}
                {formatRupiah(currentBudgetTotal)}
              </span>
            </article>
            <article className="kpi">
              <span className="lbl">Rencana setoran tujuan</span>
              <strong className="val">{formatRupiah(workspace.totals.goalDepositPlan)}</strong>
              <span className="sub">Dipisah dari belanja konsumsi</span>
            </article>
            {workspace.totals.exceedsPlannedIncome ? (
              <article className="kpi danger" data-testid="budget-kpi-unallocated">
                <span className="lbl">Selisih pendanaan</span>
                <strong className="val">{formatRupiah(workspace.totals.unallocatedIncome)}</strong>
                <span className="sub">Melebihi pemasukan tercatat</span>
              </article>
            ) : (
              <article className="kpi ok" data-testid="budget-kpi-unallocated">
                <span className="lbl">Sisa rencana belum dibagi</span>
                <strong className="val">{formatRupiah(workspace.totals.unallocatedIncome)}</strong>
                <span className="sub">Siap dialokasikan atau cadangan</span>
              </article>
            )}
          </section>

          {consumptionItems.length === 0 ? (
            <div className="card pad stack" data-testid="budget-items-empty" style={{ marginBottom: 'var(--s5)' }}>
              <h2>Belum ada pos pemakaian</h2>
              <p className="muted">
                Tambahkan pos pertama, atau salin struktur dari {formatMonthLabel(prevMonth)} bila tersedia.
              </p>
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                {!closed ? (
                  <button
                    type="button"
                    className="btn primary"
                    data-testid="budget-add-first-item"
                    onClick={() => setModal({ kind: 'item', item: null })}
                  >
                    <Icon name="plus" />
                    Tambah pos pertama
                  </button>
                ) : null}
                {!closed && previousPeriod && workspace.items.length === 0 ? (
                  <button
                    type="button"
                    className="btn"
                    disabled={busy}
                    data-testid="budget-copy-prev-into"
                    onClick={() => void copyPrevious()}
                  >
                    <Icon name="copy" />
                    Salin rencana dari {formatMonthShort(prevMonth)}
                  </button>
                ) : null}
              </div>
            </div>
          ) : null}

          <section className="stack" style={{ marginBottom: 'var(--s5)' }}>
            <div className="sec-head">
              <h2>Pos pemakaian</h2>
              <span className="muted" style={{ fontSize: 12 }}>
                Mode terkunci setelah ada catatan realisasi pada bulan ini
              </span>
            </div>
            {consumptionItems.map((item) => (
              <ItemCard
                key={item.id}
                item={item}
                closed={closed}
                onEdit={() => setModal({ kind: 'item', item })}
                onRevise={() => setModal({ kind: 'revision', item })}
                onFund={() => setModal({ kind: 'funding', itemId: item.id })}
                onDelete={() => setModal({ kind: 'delete', item })}
                onAudit={() =>
                  setModal({
                    kind: 'audit',
                    entityType: 'budget_item',
                    entityId: item.id,
                    title: item.name,
                  })
                }
              />
            ))}
          </section>

          {goalItems.length > 0 ? (
            <section className="stack" style={{ marginBottom: 'var(--s5)' }}>
              <div className="sec-head">
                <h2>Rencana setoran tujuan (dipisah dari belanja)</h2>
              </div>
              {goalItems.map((item) => (
                <GoalCard
                  key={item.id}
                  item={item}
                  closed={closed}
                  onEdit={() => setModal({ kind: 'item', item })}
                  onRevise={() => setModal({ kind: 'revision', item })}
                  onDelete={() => setModal({ kind: 'delete', item })}
                  onAudit={() =>
                    setModal({
                      kind: 'audit',
                      entityType: 'budget_item',
                      entityId: item.id,
                      title: item.name,
                    })
                  }
                />
              ))}
            </section>
          ) : null}

          {reviewOpen || closed ? (
            <section className="card pad stack" data-testid="review-panel" style={{ marginBottom: 'var(--s5)' }}>
              <div className="sec-head">
                <div>
                  <h2>Review 7 langkah &amp; tutup bulan — {formatMonthLabel(currentMonth)}</h2>
                  <small className="muted">
                    Dianjurkan ditinjau berdua tanpa saling mengunci; tanpa skor atau perbandingan kontribusi
                    pasangan.
                  </small>
                </div>
                <span className={workspace.totals.complete && workspace.accountsUncheckedCount === 0 ? 'badge ok' : 'badge warn'}>
                  {workspace.totals.unreportedCount} belum dilaporkan · {workspace.totals.staleCount} perlu
                  diperbarui · {workspace.totals.needsReviewCount} perlu ditinjau ·{' '}
                  {workspace.accountsUncheckedCount} rekening belum dicek
                </span>
              </div>

              {closed ? (
                <>
                  <div className="chklist">
                    {REVIEW_ITEMS.map((entry) => {
                      const saved = workspace.review.checklist.find((item) => item.key === entry.key)
                      return (
                        <div className="chkitem" key={entry.key} style={{ display: 'grid', gap: 6 }}>
                          <label style={{ display: 'flex', alignItems: 'flex-start', gap: 10 }}>
                            <input type="checkbox" checked={saved?.checked ?? false} readOnly disabled />
                            <div>
                              <b>{entry.title}</b>
                            </div>
                          </label>
                          {entry.key === 'balances' && workspace.review.flaggedAccountIds.length > 0 ? (
                            <small className="muted" style={{ paddingLeft: 30 }}>
                              Ditandai belum diperiksa:{' '}
                              {activeAccounts
                                .filter((account) => workspace.review.flaggedAccountIds.includes(account.id))
                                .map((account) => account.name)
                                .join(', ')}
                            </small>
                          ) : null}
                          {entry.key === 'remaining' ? (
                            <small className="muted" style={{ paddingLeft: 30 }} data-testid="review-saved-treatment">
                              Pilihan perlakuan sisa dana:{' '}
                              <b>
                                {REMAINING_TREATMENT_OPTIONS.find(
                                  (option) => option.value === workspace.review.remainingTreatment,
                                )?.label ?? 'Tetap di rekening'}
                              </b>
                            </small>
                          ) : null}
                        </div>
                      )
                    })}
                  </div>
                  {workspace.review.note ? (
                    <div className="preview-box">
                      <b>Catatan review</b>
                      <span>{workspace.review.note}</span>
                    </div>
                  ) : null}
                  <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'center' }}>
                    {workspace.review.acknowledgements.map((ack) => (
                      <span className="badge ok" key={ack.userId} data-testid="review-ack-badge">
                        <Icon name="check" size="sm" />
                        {ack.name}: sudah baca {formatDateShort(ack.acknowledgedAt.slice(0, 10))}
                      </span>
                    ))}
                    {workspace.members
                      .filter(
                        (member) =>
                          !workspace.review.acknowledgements.some((ack) => ack.userId === member.userId),
                      )
                      .map((member) => (
                        <span className="badge" key={member.userId}>
                          <Icon name="clock" size="sm" />
                          {member.name}: belum menandai baca (tidak memblokir)
                        </span>
                      ))}
                    {!currentUserAck ? (
                      <button
                        type="button"
                        className="btn"
                        disabled={ackBusy}
                        data-testid="review-acknowledge"
                        onClick={() => void handleAcknowledgeReview()}
                      >
                        <Icon name="check" size="sm" />
                        {ackBusy ? 'Menyimpan...' : 'Tandai sudah membaca'}
                      </button>
                    ) : null}
                  </div>
                </>
              ) : (
                <form className="stack" onSubmit={(event) => void handleSaveReview(event)}>
                  <div className="chklist">
                    <label className="chkitem">
                      <input
                        type="checkbox"
                        name="chk-categories"
                        defaultChecked={
                          workspace.review.checklist.find((entry) => entry.key === 'categories')?.checked ?? false
                        }
                      />
                      <div style={{ flex: 1 }}>
                        <b>{REVIEW_ITEMS[0]!.title}</b>
                        <small className="muted" style={{ display: 'block' }}>
                          {workspace.totals.unreportedCount === 0 &&
                          workspace.totals.staleCount === 0 &&
                          workspace.totals.needsReviewCount === 0
                            ? 'Semua pos detail dan ringkas sudah memiliki realisasi terkini.'
                            : [
                                workspace.totals.unreportedCount > 0
                                  ? `${workspace.totals.unreportedCount} pos belum dilaporkan (${unreportedNames})`
                                  : null,
                                workspace.totals.staleCount > 0
                                  ? `${workspace.totals.staleCount} perlu diperbarui (${staleNames})`
                                  : null,
                                workspace.totals.needsReviewCount > 0
                                  ? `${workspace.totals.needsReviewCount} perlu ditinjau (${reviewNames})`
                                  : null,
                              ]
                                .filter(Boolean)
                                .join(' · ')}
                        </small>
                        <div style={{ marginTop: 6 }}>
                          <Link className="btn ghost" style={{ minHeight: 32, padding: '0 10px' }} to="/catat">
                            Buka Catat &amp; Pembaruan
                          </Link>
                        </div>
                      </div>
                    </label>

                    <div className="chkitem" style={{ display: 'grid', gap: 8 }}>
                      <label style={{ display: 'flex', alignItems: 'flex-start', gap: 10 }}>
                        <input
                          type="checkbox"
                          name="chk-balances"
                          defaultChecked={
                            workspace.review.checklist.find((entry) => entry.key === 'balances')?.checked ?? false
                          }
                        />
                        <div>
                          <b>{REVIEW_ITEMS[1]!.title}</b>
                          <small className="muted" style={{ display: 'block' }}>
                            {workspace.accountsUncheckedCount === 0
                              ? 'Semua rekening aktif sudah tercatat pemeriksaannya.'
                              : `${workspace.accountsUncheckedCount} rekening belum pernah diperiksa.`}
                          </small>
                        </div>
                      </label>
                      {activeAccounts.length > 0 ? (
                        <div className="pills" style={{ paddingLeft: 30 }} data-testid="review-account-flags">
                          {activeAccounts.map((account) => {
                            const flagged =
                              flaggedAccountIds.includes(account.id) || account.lastCheckedAt === null
                            return (
                              <button
                                key={account.id}
                                type="button"
                                className={`pill${flagged ? ' active' : ''}`}
                                data-testid={`review-flag-account-${account.id}`}
                                onClick={() => toggleFlaggedAccount(account.id)}
                              >
                                <Icon name={flagged ? 'alert-circle' : 'check'} size="sm" />
                                {account.name} ·{' '}
                                {account.lastCheckedAt
                                  ? `Cek ${formatDateShort(account.lastCheckedAt)}`
                                  : 'Belum dicek'}
                              </button>
                            )
                          })}
                          <Link className="btn ghost" style={{ minHeight: 36, padding: '0 12px' }} to="/rekening">
                            Cocokkan di Rekening
                          </Link>
                        </div>
                      ) : null}
                    </div>

                    <label className="chkitem">
                      <input
                        type="checkbox"
                        name="chk-goals"
                        defaultChecked={
                          workspace.review.checklist.find((entry) => entry.key === 'goals')?.checked ?? false
                        }
                      />
                      <div style={{ flex: 1 }}>
                        <b>{REVIEW_ITEMS[2]!.title}</b>
                        <small className="muted" style={{ display: 'block' }}>
                          {workspace.goals.length === 0
                            ? 'Belum ada tujuan aktif.'
                            : workspace.goals
                                .map((goal) => `${goal.name} teralokasi ${formatRupiah(goal.allocatedAmount)}`)
                                .join(' · ')}
                        </small>
                        <div style={{ marginTop: 6 }}>
                          <Link className="btn ghost" style={{ minHeight: 32, padding: '0 10px' }} to="/tujuan">
                            Buka Tujuan
                          </Link>
                        </div>
                      </div>
                    </label>

                    <label className="chkitem">
                      <input
                        type="checkbox"
                        name="chk-variance"
                        defaultChecked={
                          workspace.review.checklist.find((entry) => entry.key === 'variance')?.checked ?? false
                        }
                      />
                      <div style={{ flex: 1 }}>
                        <b>{REVIEW_ITEMS[3]!.title}</b>
                        <small className="muted" style={{ display: 'block' }}>
                          Rencana awal {formatRupiah(initialBudgetTotal)} · Budget berjalan{' '}
                          {formatRupiah(currentBudgetTotal)} · Realisasi konsumsi{' '}
                          {formatRupiah(totalRealization)} · Selisih vs awal{' '}
                          {formatRupiahSigned(initialBudgetTotal - totalRealization)} · Selisih vs berjalan{' '}
                          {formatRupiahSigned(currentBudgetTotal - totalRealization)}
                        </small>
                        {workspace.warnings.length > 0 ? (
                          <small className="neg" style={{ display: 'block', marginTop: 4 }}>
                            {workspace.warnings.map((warning) => warning.message).join(' · ')}
                          </small>
                        ) : null}
                      </div>
                    </label>

                    <div className="chkitem" style={{ display: 'grid', gap: 8 }}>
                      <label style={{ display: 'flex', alignItems: 'flex-start', gap: 10 }}>
                        <input
                          type="checkbox"
                          name="chk-remaining"
                          defaultChecked={
                            workspace.review.checklist.find((entry) => entry.key === 'remaining')?.checked ?? false
                          }
                        />
                        <div>
                          <b>{REVIEW_ITEMS[4]!.title}</b>
                        </div>
                      </label>
                      <div className="pills" style={{ paddingLeft: 30 }} data-testid="review-remaining-options">
                        {REMAINING_TREATMENT_OPTIONS.map((option) => (
                          <button
                            key={option.value}
                            type="button"
                            className="pill"
                            aria-pressed={remainingTreatment === option.value}
                            data-testid={`review-treatment-${option.value}`}
                            onClick={() => setRemainingTreatment(option.value)}
                          >
                            {option.label}
                          </button>
                        ))}
                      </div>
                      <small className="muted" style={{ paddingLeft: 30 }}>
                        {REMAINING_TREATMENT_OPTIONS.find((option) => option.value === remainingTreatment)
                          ?.description ?? ''}{' '}
                        Saldo rekening berlanjut alami tanpa saldo awal ganda atau transfer palsu.
                      </small>
                    </div>

                    <div className="chkitem" style={{ display: 'grid', gap: 8 }}>
                      <label style={{ display: 'flex', alignItems: 'flex-start', gap: 10 }}>
                        <input
                          type="checkbox"
                          name="chk-notes"
                          defaultChecked={
                            workspace.review.checklist.find((entry) => entry.key === 'notes')?.checked ?? false
                          }
                        />
                        <div>
                          <b>{REVIEW_ITEMS[5]!.title}</b>
                        </div>
                      </label>
                      <textarea
                        className="input"
                        name="note"
                        rows={2}
                        aria-label="Catatan review bulan ini (opsional)"
                        style={{ padding: '10px 12px', minHeight: 64 }}
                        defaultValue={workspace.review.note ?? ''}
                        placeholder="Catatan review bulan ini (opsional)"
                      />
                      <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'center' }}>
                        {workspace.review.acknowledgements.map((ack) => (
                          <span className="badge ok" key={ack.userId} data-testid="review-ack-badge">
                            <Icon name="check" size="sm" />
                            {ack.name}: sudah baca {formatDateShort(ack.acknowledgedAt.slice(0, 10))}
                          </span>
                        ))}
                        {workspace.members
                          .filter(
                            (member) =>
                              !workspace.review.acknowledgements.some((ack) => ack.userId === member.userId),
                          )
                          .map((member) => (
                            <span className="badge" key={member.userId}>
                              <Icon name="clock" size="sm" />
                              {member.name}: menunggu baca (tidak memblokir)
                            </span>
                          ))}
                        {!currentUserAck ? (
                          <button
                            type="button"
                            className="btn ghost"
                            style={{ minHeight: 32, padding: '0 10px' }}
                            disabled={ackBusy}
                            data-testid="review-acknowledge"
                            onClick={() => void handleAcknowledgeReview()}
                          >
                            <Icon name="check" size="sm" />
                            {ackBusy ? 'Menyimpan...' : 'Tandai sudah membaca'}
                          </button>
                        ) : null}
                      </div>
                    </div>

                    <label className="chkitem">
                      <input
                        type="checkbox"
                        name="chk-close_period"
                        defaultChecked={
                          workspace.review.checklist.find((entry) => entry.key === 'close_period')?.checked ?? false
                        }
                      />
                      <div>
                        <b>{REVIEW_ITEMS[6]!.title}</b>
                        <small className="muted" style={{ display: 'block' }}>
                          {workspace.totals.complete
                            ? 'Semua pos lengkap; siap ditutup.'
                            : `${workspace.totals.unreportedCount} pos belum dilaporkan · butuh konfirmasi eksplisit bila ditutup sekarang.`}
                        </small>
                      </div>
                    </label>
                  </div>
                  <div style={{ display: 'flex', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap' }}>
                    <button type="button" className="btn" onClick={() => setReviewOpen(false)}>
                      Kembali ke daftar budget
                    </button>
                    <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                      <button type="submit" className="btn" disabled={reviewBusy} data-testid="review-save">
                        <Icon name="check" />
                        {reviewBusy ? 'Menyimpan...' : 'Simpan review'}
                      </button>
                      <button
                        type="button"
                        className="btn primary"
                        data-testid="budget-close-open"
                        onClick={() => setModal({ kind: 'close' })}
                      >
                        <Icon name="lock" />
                        Tutup bulan {formatMonthLabel(currentMonth)}
                      </button>
                    </div>
                  </div>
                </form>
              )}
            </section>
          ) : null}
        </>
      ) : null}

      {modal?.kind === 'item' ? (
        <ItemFormModal
          workspace={workspace}
          item={modal.item}
          pocketAccounts={pocketAccounts}
          onClose={() => setModal(null)}
          onSaved={() => handleSaved(modal.item ? 'Pos budget diperbarui' : 'Pos budget ditambahkan')}
        />
      ) : null}

      {modal?.kind === 'revision' ? (
        <RevisionModal
          item={modal.item}
          onClose={() => setModal(null)}
          onSaved={() => handleSaved('Revisi budget tersimpan')}
        />
      ) : null}

      {modal?.kind === 'funding' ? (
        <FundingModal
          workspace={workspace}
          initialItemId={modal.itemId}
          activeAccounts={activeAccounts}
          onClose={() => setModal(null)}
          onSaved={(revised) =>
            handleSaved(
              revised
                ? 'Pendanaan tersimpan dan revisi budget terpisah dibuat'
                : 'Pendanaan tersimpan tanpa mengubah budget',
            )
          }
        />
      ) : null}

      {modal?.kind === 'delete' ? (
        <DeleteItemModal
          item={modal.item}
          onClose={() => setModal(null)}
          onSaved={() => handleSaved('Pos budget dihapus')}
        />
      ) : null}

      {modal?.kind === 'close' && period ? (
        <ClosePeriodModal
          workspace={workspace}
          periodId={period.id}
          onClose={() => setModal(null)}
          onSaved={() => handleSaved('Bulan ditutup')}
        />
      ) : null}

      {modal?.kind === 'reopen' && period ? (
        <ReopenPeriodModal
          periodId={period.id}
          month={currentMonth}
          onClose={() => setModal(null)}
          onSaved={() => handleSaved('Bulan dibuka ulang')}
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
// Item cards
// ---------------------------------------------------------------------------

function ItemCard({
  item,
  closed,
  onEdit,
  onRevise,
  onFund,
  onDelete,
  onAudit,
}: {
  item: BudgetItemView
  closed: boolean
  onEdit: () => void
  onRevise: () => void
  onFund: () => void
  onDelete: () => void
  onAudit: () => void
}) {
  const modeText = itemModeLabel(item.mode, item.kind)
  const percent =
    item.realization !== null && item.currentBudget > 0
      ? Math.min(100, Math.max(0, Math.round((item.realization / item.currentBudget) * 100)))
      : null
  const meterClass =
    item.overCurrent || item.overPlan ? 'full' : item.stale || item.needsReview ? 'warn' : 'ok'
  const statusBadge = item.unreported ? (
    <span className="badge warn" data-testid="budget-item-status">
      Belum dilaporkan
    </span>
  ) : item.needsReview ? (
    <span className="badge warn" data-testid="budget-item-status">
      Perlu ditinjau
    </span>
  ) : item.stale ? (
    <span className="badge warn" data-testid="budget-item-status">
      <Icon name="clock" size="sm" />
      Perlu diperbarui (&gt;7h)
    </span>
  ) : item.mode === 'detail' ? (
    item.overCurrent || item.overPlan ? (
      <span className="badge danger" data-testid="budget-item-status">
        Melewati budget
      </span>
    ) : (
      <span className="badge ok" data-testid="budget-item-status">
        Aman
      </span>
    )
  ) : (
    <span className="badge ok" data-testid="budget-item-status">
      Dilaporkan
    </span>
  )

  const actionHref =
    item.mode === 'detail'
      ? `/catat?item=${encodeURIComponent(item.id)}&mode=detail`
      : item.mode === 'summary_pocket'
        ? `/ringkas?item=${encodeURIComponent(item.id)}&mode=summary_pocket`
        : `/ringkas?item=${encodeURIComponent(item.id)}&mode=summary_total`
  const actionLabel =
    item.mode === 'detail'
      ? 'Catat transaksi'
      : item.mode === 'summary_pocket'
        ? 'Perbarui sisa dana'
        : item.unreported
          ? 'Laporkan sekarang'
          : 'Perbarui pemakaian'

  const subtitleParts = [
    ITEM_KIND_LABEL[item.kind] ?? item.kind,
    `PJ: ${item.ownerName || 'Bersama'}`,
  ]
  if (item.kind !== 'goal_deposit' && item.mode === 'summary_pocket' && item.pocketAccountName) {
    subtitleParts.push(`Kantong: ${item.pocketAccountName}`)
  }
  if (item.mode === 'detail' && item.latestEventOn) {
    subtitleParts.push(`Transaksi terakhir ${formatDateShort(item.latestEventOn)}`)
  }
  if (item.reportConditionDate) {
    subtitleParts.push(`Kondisi ${formatDateShort(item.reportConditionDate)}`)
  }

  const sourcesText =
    item.detailSources.length > 0
      ? `Sumber: ${item.detailSources
          .map((source) => `${source.accountName} (${formatRupiah(source.amount)})`)
          .join(' + ')}`
      : item.mode === 'detail'
        ? 'Belum ada transaksi detail pada bulan ini.'
        : item.fundingRecords.length > 0
          ? `Pendanaan ${formatRupiah(item.fundedAmount)} dari ${item.fundingRecords.length} catatan${
              item.unfunded ? ` · kurang ${formatRupiah(item.fundingGap)}` : ''
            }`
          : 'Belum ada catatan pendanaan untuk pos ini.'

  return (
    <article
      className={`bcard${item.overPlan || item.overCurrent ? ' is-over' : ''}${item.stale ? ' is-stale' : ''}`}
      data-testid="budget-item-card"
      data-item-name={item.name}
      data-item-id={item.id}
    >
      <div className="bcard-top">
        <div className="bcard-title">
          <h3 data-testid="budget-item-name">{item.name}</h3>
          <small className="muted">{subtitleParts.join(' · ')}</small>
        </div>
        <div className="bcard-badges">
          <span className="badge accent" data-testid="budget-item-mode">
            {modeText}
          </span>
          {statusBadge}
          {item.unfunded ? <span className="badge warn">Belum didanai</span> : null}
        </div>
      </div>
      {percent !== null ? (
        <div className={`meter ${meterClass}`} style={{ '--w': `${percent}%` } as CSSProperties}>
          <i />
        </div>
      ) : null}
      <div className="bcard-nums">
        <div>
          <small>Rencana awal</small>
          <strong>{formatRupiah(item.plannedAmount)}</strong>
          {item.revisions.length > 0 ? (
            <small>
              Revisi {formatRupiahSigned(item.revisionsTotal)}
            </small>
          ) : null}
        </div>
        <div>
          <small>Budget berjalan</small>
          <strong data-testid="budget-item-current">{formatRupiah(item.currentBudget)}</strong>
        </div>
        <div>
          <small>Realisasi</small>
          {item.realization === null ? (
            <strong className="muted" data-testid="budget-item-realization">
              Belum dilaporkan
            </strong>
          ) : (
            <strong data-testid="budget-item-realization">{formatRupiah(item.realization)}</strong>
          )}
        </div>
        <div>
          <small>Selisih vs awal</small>
          {item.varianceToPlan === null ? (
            <strong className="muted" data-testid="budget-item-variance">
              —
            </strong>
          ) : (
            <strong
              className={rupiahDeltaClass(item.varianceToPlan)}
              data-testid="budget-item-variance"
            >
              {formatRupiahSigned(item.varianceToPlan)}
            </strong>
          )}
          {item.varianceToCurrent !== null && item.varianceToCurrent !== item.varianceToPlan ? (
            <small>Vs berjalan {formatRupiahSigned(item.varianceToCurrent)}</small>
          ) : null}
        </div>
      </div>
      {item.needsReview ? (
        <div className="banner warn" style={{ padding: '10px 12px' }}>
          <Icon name="clock" />
          <small>
            Ada mutasi mundur setelah tanggal kondisi laporan. Laporan ditandai perlu ditinjau; perbarui laporan
            untuk memakai angka terbaru.
          </small>
        </div>
      ) : null}
      <div className="bcard-foot">
        <span>{sourcesText}</span>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          <a className="btn" href={actionHref} data-testid="budget-item-action">
            <Icon name={item.mode === 'detail' ? 'plus' : item.mode === 'summary_pocket' ? 'wallet' : 'edit-3'} />
            {actionLabel}
          </a>
          {item.mode === 'summary_pocket' && !closed ? (
            <button type="button" className="btn" data-testid="budget-item-fund" onClick={onFund}>
              <Icon name="plus" />
              Tambah dana
            </button>
          ) : null}
          {!closed ? (
            <>
              <button
                type="button"
                className="btn"
                data-testid="budget-item-revise"
                onClick={onRevise}
              >
                <Icon name="edit-3" />
                Revisi
              </button>
              <button
                type="button"
                className="btn iconbtn"
                aria-label={`Ubah ${item.name}`}
                data-testid="budget-item-edit"
                onClick={onEdit}
              >
                <Icon name="settings" />
              </button>
              <button
                type="button"
                className="btn iconbtn"
                aria-label={`Hapus ${item.name}`}
                data-testid="budget-item-delete"
                onClick={onDelete}
              >
                <Icon name="trash-2" />
              </button>
            </>
          ) : null}
          <a className="btn ghost" href={`/riwayat?item=${encodeURIComponent(item.id)}`}>
            <Icon name="history" />
            Riwayat
          </a>
          <button
            type="button"
            className="btn ghost"
            data-testid="budget-item-audit"
            onClick={onAudit}
          >
            <Icon name="history" />
            Jejak
          </button>
        </div>
      </div>
      {item.revisions.length > 0 ? (
        <details data-testid="budget-item-revisions">
          <summary style={{ cursor: 'pointer', fontWeight: 700, fontSize: 'var(--fs-sm)' }}>
            Riwayat revisi ({item.revisions.length})
          </summary>
          <div className="rows" style={{ marginTop: 8 }}>
            {item.revisions.map((revision) => (
              <div className="row" key={revision.id} style={{ gridTemplateColumns: '1fr auto' }}>
                <div>
                  <b>
                    {formatRupiah(revision.beforeAmount)} → {formatRupiah(revision.afterAmount)}
                  </b>
                  <small>
                    {revision.reason || 'Tanpa alasan'} · {revision.createdByName} ·{' '}
                    {formatDateTime(revision.createdAt)}
                  </small>
                </div>
                <span className="badge">{formatRupiahSigned(revision.afterAmount - revision.beforeAmount)}</span>
              </div>
            ))}
          </div>
        </details>
      ) : null}
      {item.fundingRecords.length > 0 ? (
        <details data-testid="budget-item-fundings">
          <summary style={{ cursor: 'pointer', fontWeight: 700, fontSize: 'var(--fs-sm)' }}>
            Riwayat pendanaan ({item.fundingRecords.length})
          </summary>
          <div className="rows" style={{ marginTop: 8 }}>
            {item.fundingRecords.map((record) => (
              <div className="row" key={record.id} style={{ gridTemplateColumns: '1fr auto' }}>
                <div>
                  <b>
                    {formatRupiah(record.amount)} · {FUNDING_SOURCE_LABEL[record.sourceType] ?? record.sourceType}
                    {record.sourceAccountName ? ` (${record.sourceAccountName})` : ''}
                  </b>
                  <small>
                    {formatDateShort(record.occurredOn)} · {record.createdByName}
                    {record.note ? ` · ${record.note}` : ''}
                    {record.unreconciled ? ' · perlu rekonsiliasi' : ''}
                  </small>
                </div>
                {record.unreconciled ? <span className="badge warn">Perlu rekonsiliasi</span> : null}
              </div>
            ))}
          </div>
        </details>
      ) : null}
      {item.reports.length > 0 ? (
        <details data-testid="budget-item-reports">
          <summary style={{ cursor: 'pointer', fontWeight: 700, fontSize: 'var(--fs-sm)' }}>
            Riwayat laporan ringkas ({item.reports.length})
          </summary>
          <div className="rows" style={{ marginTop: 8 }}>
            {item.reports.map((report) => (
              <div className="row" key={report.id} style={{ gridTemplateColumns: '1fr auto' }}>
                <div>
                  <b>
                    {report.method === 'total'
                      ? `Total kumulatif ${formatRupiah(report.reportedTotal ?? 0)}`
                      : `Sisa dana ${formatRupiah(report.reportedRemaining ?? 0)}`}{' '}
                    → realisasi {formatRupiah(report.computedRealization)}
                  </b>
                  <small>
                    Kondisi {formatDateShort(report.conditionDate)} · {report.createdByName} ·{' '}
                    {formatDateTime(report.createdAt)}
                  </small>
                </div>
                <span className={report.isCurrent ? 'badge ok' : 'badge'}>
                  {report.isCurrent ? (report.status === 'needs_review' ? 'Perlu ditinjau' : 'Aktif') : 'Versi lama'}
                </span>
              </div>
            ))}
          </div>
          <small className="muted" style={{ display: 'block', marginTop: 6 }}>
            Laporan kumulatif menggantikan versi sebelumnya dan tidak dijumlahkan antarversi.
          </small>
        </details>
      ) : null}
    </article>
  )
}

function GoalCard({
  item,
  closed,
  onEdit,
  onRevise,
  onDelete,
  onAudit,
}: {
  item: BudgetItemView
  closed: boolean
  onEdit: () => void
  onRevise: () => void
  onDelete: () => void
  onAudit: () => void
}) {
  return (
    <article className="bcard" data-testid="budget-goal-card" data-item-id={item.id}>
      <div className="bcard-top">
        <div className="bcard-title">
          <h3>Setoran Tujuan: {item.name}</h3>
          <small className="muted">
            Tujuan: {item.goalName ?? 'Belum tertaut'} · Status mengikuti alokasi aktual
          </small>
        </div>
        <span className="badge warn">{itemModeLabel(null, 'goal_deposit')}</span>
      </div>
      <div className="bcard-nums">
        <div>
          <small>Rencana awal</small>
          <strong>{formatRupiah(item.plannedAmount)}</strong>
        </div>
        <div>
          <small>Budget berjalan</small>
          <strong>{formatRupiah(item.currentBudget)}</strong>
        </div>
        <div>
          <small>Realisasi konsumsi</small>
          <strong className="muted">Tidak dihitung</strong>
        </div>
        <div>
          <small>Revisi</small>
          <strong>{formatRupiahSigned(item.revisionsTotal)}</strong>
        </div>
      </div>
      <div className="bcard-foot">
        <span>Alokasi aktual menambah progres tujuan, bukan total belanja.</span>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          <Link className="btn" to="/tujuan">
            <Icon name="target" />
            Catat alokasi
          </Link>
          {!closed ? (
            <>
              <button type="button" className="btn" data-testid="budget-item-revise" onClick={onRevise}>
                <Icon name="edit-3" />
                Revisi
              </button>
              <button
                type="button"
                className="btn iconbtn"
                aria-label={`Ubah ${item.name}`}
                data-testid="budget-item-edit"
                onClick={onEdit}
              >
                <Icon name="settings" />
              </button>
              <button
                type="button"
                className="btn iconbtn"
                aria-label={`Hapus ${item.name}`}
                data-testid="budget-item-delete"
                onClick={onDelete}
              >
                <Icon name="trash-2" />
              </button>
            </>
          ) : null}
          <button
            type="button"
            className="btn ghost"
            data-testid="budget-item-audit"
            onClick={onAudit}
          >
            <Icon name="history" />
            Jejak
          </button>
        </div>
      </div>
    </article>
  )
}

// ---------------------------------------------------------------------------
// Modals
// ---------------------------------------------------------------------------

function ItemFormModal({
  workspace,
  item,
  pocketAccounts,
  onClose,
  onSaved,
}: {
  workspace: BudgetWorkspace
  item: BudgetItemView | null
  pocketAccounts: BudgetWorkspace['accounts']
  onClose: () => void
  onSaved: () => void
}) {
  const [name, setName] = useState(item?.name ?? '')
  const [kind, setKind] = useState(item?.kind ?? 'expense')
  const [amount, setAmount] = useState(item ? String(item.plannedAmount) : '')
  const [ownerUserId, setOwnerUserId] = useState(item?.ownerUserId ?? '')
  const [note, setNote] = useState(item?.note ?? '')
  const [mode, setMode] = useState(item?.mode ?? 'detail')
  const [pocketAccountId, setPocketAccountId] = useState(item?.pocketAccountId ?? '')
  const [goalId, setGoalId] = useState(item?.goalId ?? '')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [operationId, setOperationId] = useState(() => freshOperationId())
  const isEdit = item !== null

  const isGoal = kind === 'goal_deposit'
  const isPocket = !isGoal && mode === 'summary_pocket'
  const periodId = item?.periodId ?? workspace.period?.id ?? ''

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setError(null)
    if (!periodId) {
      setError('Periode budget belum tersedia.')
      return
    }
    const trimmedName = name.trim()
    if (!trimmedName) {
      setError('Nama pos wajib diisi.')
      return
    }
    if (!isEdit) {
      const parsed = parseRupiah(amount)
      if (parsed === null || parsed < 1) {
        setError('Nominal rencana harus berupa Rupiah bulat lebih dari 0.')
        return
      }
    }
    if (isGoal && !goalId) {
      setError('Pilih tujuan untuk pos setoran tujuan.')
      return
    }
    if (isPocket && !pocketAccountId) {
      setError('Pilih rekening kantong khusus untuk mode ringkas sisa dana.')
      return
    }
    setBusy(true)
    try {
      if (isEdit && item) {
        await apiFetch<BudgetItemMutationResult>(`/api/budget/items/${item.id}`, {
          method: 'PATCH',
          body: {
            baseRevision: item.revision,
            name: trimmedName,
            ownerUserId: ownerUserId || null,
            note: note.trim() || null,
            mode: isGoal ? null : mode,
            pocketAccountId: isPocket ? pocketAccountId : null,
            goalId: isGoal ? goalId : null,
            operationId,
          },
        })
      } else {
        await apiFetch<BudgetItemMutationResult>('/api/budget/items', {
          method: 'POST',
          body: {
            periodId,
            name: trimmedName,
            kind,
            ownerUserId: ownerUserId || null,
            plannedAmount: parseRupiah(amount),
            note: note.trim() || null,
            mode: isGoal ? null : mode,
            pocketAccountId: isPocket ? pocketAccountId : null,
            goalId: isGoal ? goalId : null,
            operationId,
          },
        })
      }
      onSaved()
    } catch (err) {
      setError(errorMessage(err))
      setOperationId(freshOperationId())
    } finally {
      setBusy(false)
    }
  }

  return (
    <Modal
      open
      onClose={onClose}
      title={isEdit ? 'Ubah pos budget' : 'Tambah pos budget'}
      actions={
        <>
          <button type="button" className="btn ghost" onClick={onClose}>
            Batal
          </button>
          <button type="submit" form="item-form" className="btn primary" disabled={busy} data-testid="item-save">
            <Icon name="check" />
            {busy ? 'Menyimpan...' : 'Simpan pos'}
          </button>
        </>
      }
    >
      <form id="item-form" className="stack-sm" onSubmit={(event) => void submit(event)} data-testid="item-form">
        <div className="field">
          <label htmlFor="item-name">Nama pos</label>
          <input
            id="item-name"
            className="input"
            value={name}
            maxLength={80}
            onChange={(event) => {
              setName(event.target.value)
              setOperationId(freshOperationId())
            }}
            placeholder="Contoh: Transportasi"
            data-testid="item-name"
          />
        </div>
        <div className="form-grid">
          <div className="field">
            <label htmlFor="item-kind">Jenis pos</label>
            <select
              id="item-kind"
              className="input"
              value={kind}
              disabled={isEdit}
              data-testid="item-kind"
              onChange={(event) => {
                const nextKind = event.target.value as BudgetItemView['kind']
                setKind(nextKind)
                if (nextKind === 'goal_deposit') {
                  setMode('detail')
                  setPocketAccountId('')
                } else if (mode !== 'detail' && mode !== 'summary_total' && mode !== 'summary_pocket') {
                  setMode('detail')
                }
                setOperationId(freshOperationId())
              }}
            >
              <option value="expense">Kebutuhan (belanja)</option>
              <option value="allowance">Uang pegangan</option>
              <option value="goal_deposit">Setoran tujuan</option>
            </select>
          </div>
          <div className="field">
            <label htmlFor="item-amount">Rencana awal (Rp)</label>
            <input
              id="item-amount"
              className="input mono"
              inputMode="numeric"
              value={amount}
              disabled={isEdit}
              onChange={(event) => {
                setAmount(event.target.value)
                setOperationId(freshOperationId())
              }}
              placeholder="500.000"
              data-testid="item-amount"
            />
            {isEdit ? (
              <small className="hint">Ubah nominal lewat tombol Revisi agar riwayat sebelum/sesudah tercatat.</small>
            ) : null}
          </div>
          <div className="field">
            <label htmlFor="item-owner">Penanggung jawab</label>
            <select
              id="item-owner"
              className="input"
              value={ownerUserId}
              data-testid="item-owner"
              onChange={(event) => {
                setOwnerUserId(event.target.value)
                setOperationId(freshOperationId())
              }}
            >
              <option value="">Bersama</option>
              {workspace.members.map((member) => (
                <option key={member.userId} value={member.userId}>
                  {member.name}
                </option>
              ))}
            </select>
          </div>
          {!isGoal ? (
            <div className="field">
              <label htmlFor="item-mode">Mode pencatatan</label>
              <select
                id="item-mode"
                className="input"
                value={mode}
                disabled={isEdit && item?.modeLocked}
                data-testid="item-mode"
                onChange={(event) => {
                  setMode(event.target.value as 'detail' | 'summary_total' | 'summary_pocket')
                  setOperationId(freshOperationId())
                }}
              >
                <option value="detail">Detail (transaksi per transaksi)</option>
                <option value="summary_total">Ringkas: Total kumulatif</option>
                <option value="summary_pocket">Ringkas: Sisa dana kantong</option>
              </select>
              {isEdit && item?.modeLocked ? (
                <small className="hint">Mode terkunci karena sudah ada catatan realisasi pada bulan ini.</small>
              ) : null}
            </div>
          ) : null}
          {isPocket ? (
            <div className="field">
              <label htmlFor="item-pocket">Rekening kantong khusus</label>
              <select
                id="item-pocket"
                className="input"
                value={pocketAccountId}
                disabled={isEdit && item?.modeLocked}
                data-testid="item-pocket"
                onChange={(event) => {
                  setPocketAccountId(event.target.value)
                  setOperationId(freshOperationId())
                }}
              >
                <option value="">Pilih kantong khusus</option>
                {pocketAccounts.map((account) => (
                  <option key={account.id} value={account.id}>
                    {account.name}
                  </option>
                ))}
              </select>
              <small className="hint">Satu kantong khusus hanya boleh tertaut ke satu pos per bulan.</small>
            </div>
          ) : null}
          {isGoal ? (
            <div className="field">
              <label htmlFor="item-goal">Tujuan</label>
              <select
                id="item-goal"
                className="input"
                value={goalId}
                disabled={isEdit && item?.modeLocked}
                data-testid="item-goal"
                onChange={(event) => {
                  setGoalId(event.target.value)
                  setOperationId(freshOperationId())
                }}
              >
                <option value="">Pilih tujuan</option>
                {workspace.goals.map((goal) => (
                  <option key={goal.id} value={goal.id}>
                    {goal.name}
                  </option>
                ))}
              </select>
            </div>
          ) : null}
        </div>
        <div className="field">
          <label htmlFor="item-note">Catatan (opsional)</label>
          <input
            id="item-note"
            className="input"
            value={note}
            maxLength={500}
            data-testid="item-note"
            onChange={(event) => {
              setNote(event.target.value)
              setOperationId(freshOperationId())
            }}
          />
        </div>
        {error ? (
          <div className="banner danger" role="alert" data-testid="item-error">
            <Icon name="alert-circle" />
            <div>{error}</div>
          </div>
        ) : null}
      </form>
    </Modal>
  )
}

function RevisionModal({
  item,
  onClose,
  onSaved,
}: {
  item: BudgetItemView
  onClose: () => void
  onSaved: () => void
}) {
  const [amount, setAmount] = useState(String(item.currentBudget))
  const [reason, setReason] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [operationId, setOperationId] = useState(() => freshOperationId())

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setError(null)
    const parsed = parseRupiah(amount)
    if (parsed === null || parsed < 1) {
      setError('Nominal budget baru harus berupa Rupiah bulat lebih dari 0.')
      return
    }
    setBusy(true)
    try {
      await apiFetch<BudgetItemMutationResult>(`/api/budget/items/${item.id}/revisions`, {
        method: 'POST',
        body: {
          baseRevision: item.revision,
          amount: parsed,
          reason: reason.trim() || null,
          operationId,
        },
      })
      onSaved()
    } catch (err) {
      setError(errorMessage(err))
      setOperationId(freshOperationId())
    } finally {
      setBusy(false)
    }
  }

  const parsedAmount = parseRupiah(amount)
  return (
    <Modal
      open
      onClose={onClose}
      title="Revisi budget pos"
      actions={
        <>
          <button type="button" className="btn ghost" onClick={onClose}>
            Batal
          </button>
          <button type="submit" form="revision-form" className="btn primary" disabled={busy} data-testid="revision-save">
            <Icon name="check" />
            {busy ? 'Menyimpan...' : 'Simpan revisi'}
          </button>
        </>
      }
    >
      <form id="revision-form" className="stack-sm" onSubmit={(event) => void submit(event)}>
        <div className="preview-box">
          <b>{item.name}</b>
          <span>
            Rencana awal {formatRupiah(item.plannedAmount)} · Budget berjalan {formatRupiah(item.currentBudget)}
          </span>
        </div>
        <div className="field">
          <label htmlFor="revision-amount">Budget berjalan baru (Rp)</label>
          <input
            id="revision-amount"
            className="input mono"
            inputMode="numeric"
            value={amount}
            data-testid="revision-amount"
            onChange={(event) => {
              setAmount(event.target.value)
              setOperationId(freshOperationId())
            }}
          />
          {parsedAmount !== null ? (
            <small className="hint">
              Perubahan: {formatRupiahSigned(parsedAmount - item.currentBudget)} dari budget berjalan saat ini.
              Rencana awal tetap {formatRupiah(item.plannedAmount)}.
            </small>
          ) : null}
        </div>
        <div className="field">
          <label htmlFor="revision-reason">Alasan revisi (opsional)</label>
          <input
            id="revision-reason"
            className="input"
            value={reason}
            maxLength={500}
            data-testid="revision-reason"
            placeholder="Contoh: Naik karena bensin"
            onChange={(event) => {
              setReason(event.target.value)
              setOperationId(freshOperationId())
            }}
          />
        </div>
        <div className="banner info" style={{ padding: '10px 12px' }}>
          <Icon name="info" />
          <small>
            Budget berjalan = rencana awal + jumlah revisi. Selisih terhadap rencana awal tetap dihitung
            transparan.
          </small>
        </div>
        {error ? (
          <div className="banner danger" role="alert" data-testid="revision-error">
            <Icon name="alert-circle" />
            <div>{error}</div>
          </div>
        ) : null}
      </form>
    </Modal>
  )
}

function FundingModal({
  workspace,
  initialItemId,
  activeAccounts,
  onClose,
  onSaved,
}: {
  workspace: BudgetWorkspace
  initialItemId: string | null
  activeAccounts: BudgetWorkspace['accounts']
  onClose: () => void
  onSaved: (revised: boolean) => void
}) {
  const fundingItems = workspace.items.filter((item) => item.kind !== 'goal_deposit')
  const initialItem =
    fundingItems.find((item) => item.id === initialItemId) ?? fundingItems[0] ?? null
  const [itemId, setItemId] = useState(initialItem?.id ?? '')
  const selectedItem = fundingItems.find((item) => item.id === itemId) ?? null
  const defaultDate =
    workspace.today.slice(0, 7) === workspace.month ? workspace.today : `${workspace.month}-01`
  const [amount, setAmount] = useState('')
  const [sourceType, setSourceType] = useState<'account_transfer' | 'new_income' | 'external_unreconciled'>(
    'account_transfer',
  )
  const [sourceAccountId, setSourceAccountId] = useState('')
  const [occurredOn, setOccurredOn] = useState(defaultDate)
  const [note, setNote] = useState('')
  const [alsoRevise, setAlsoRevise] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [operationId, setOperationId] = useState(() => freshOperationId())

  const parsedAmount = parseRupiah(amount)
  const needsAccountSelect = sourceType !== 'external_unreconciled'
  const destinationIsPocket = sourceType === 'new_income' && Boolean(selectedItem?.pocketAccountId)
  const accountOptions = activeAccounts.filter((account) =>
    sourceType === 'account_transfer' && selectedItem?.pocketAccountId
      ? account.id !== selectedItem.pocketAccountId
      : true,
  )

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setError(null)
    if (!selectedItem) {
      setError('Pilih pos budget terlebih dahulu.')
      return
    }
    if (parsedAmount === null || parsedAmount < 1) {
      setError('Nominal pendanaan harus berupa Rupiah bulat lebih dari 0.')
      return
    }
    if (sourceType === 'account_transfer' && !sourceAccountId) {
      setError('Pilih rekening sumber dana.')
      return
    }
    if (sourceType === 'new_income' && !selectedItem.pocketAccountId && !sourceAccountId) {
      setError('Pilih rekening tujuan pemasukan.')
      return
    }
    if (!occurredOn) {
      setError('Tanggal pendanaan wajib diisi.')
      return
    }
    setBusy(true)
    try {
      const result = await apiFetch<FundingCreateResult>(
        `/api/budget/items/${selectedItem.id}/funding`,
        {
          method: 'POST',
          body: {
            amount: parsedAmount,
            sourceType,
            sourceAccountId:
              sourceType === 'external_unreconciled' || destinationIsPocket ? null : sourceAccountId || null,
            occurredOn,
            note: note.trim() || null,
            alsoRevise,
            baseRevision: alsoRevise ? selectedItem.revision : null,
            operationId,
          },
        },
      )
      onSaved(result.revisedTo !== null)
    } catch (err) {
      setError(errorMessage(err))
      setOperationId(freshOperationId())
    } finally {
      setBusy(false)
    }
  }

  return (
    <Modal
      open
      onClose={onClose}
      title="Tambah pendanaan pos"
      actions={
        <>
          <button type="button" className="btn ghost" onClick={onClose}>
            Batal
          </button>
          <button type="submit" form="funding-form" className="btn primary" disabled={busy} data-testid="funding-save">
            <Icon name="check" />
            {busy ? 'Menyimpan...' : 'Simpan pendanaan'}
          </button>
        </>
      }
    >
      <form id="funding-form" className="stack-sm" onSubmit={(event) => void submit(event)} data-testid="funding-form">
        <div className="field">
          <label htmlFor="funding-item">Pos budget</label>
          <select
            id="funding-item"
            className="input"
            value={itemId}
            data-testid="funding-item"
            onChange={(event) => {
              setItemId(event.target.value)
              setSourceAccountId('')
              setOperationId(freshOperationId())
            }}
          >
            {fundingItems.length === 0 ? <option value="">Belum ada pos</option> : null}
            {fundingItems.map((item) => (
              <option key={item.id} value={item.id}>
                {item.name} (Rencana awal {formatRupiah(item.plannedAmount)})
              </option>
            ))}
          </select>
          {selectedItem ? (
            <small className="hint">
              Budget berjalan saat ini {formatRupiah(selectedItem.currentBudget)} · pendanaan tercatat{' '}
              {formatRupiah(selectedItem.fundedAmount)}
            </small>
          ) : null}
        </div>
        <div className="form-grid">
          <div className="field">
            <label htmlFor="funding-amount">Nominal tambahan (Rp)</label>
            <input
              id="funding-amount"
              className="input mono"
              inputMode="numeric"
              value={amount}
              placeholder="200.000"
              data-testid="funding-amount"
              onChange={(event) => {
                setAmount(event.target.value)
                setOperationId(freshOperationId())
              }}
            />
          </div>
          <div className="field">
            <label htmlFor="funding-date">Tanggal pendanaan</label>
            <input
              id="funding-date"
              className="input mono"
              type="date"
              value={occurredOn}
              data-testid="funding-date"
              onChange={(event) => {
                setOccurredOn(event.target.value)
                setOperationId(freshOperationId())
              }}
            />
          </div>
        </div>
        <div className="field">
          <label htmlFor="funding-source-type">Sumber dana</label>
          <select
            id="funding-source-type"
            className="input"
            value={sourceType}
            data-testid="funding-source-type"
            onChange={(event) => {
              setSourceType(event.target.value as typeof sourceType)
              setSourceAccountId('')
              setOperationId(freshOperationId())
            }}
          >
            <option value="account_transfer">Transfer dari rekening (tercatat)</option>
            <option value="new_income">Pemasukan baru (tercatat)</option>
            <option value="external_unreconciled">
              Dana di luar rekening tercatat (ditandai perlu rekonsiliasi)
            </option>
          </select>
        </div>
        {needsAccountSelect && !destinationIsPocket ? (
          <div className="field">
            <label htmlFor="funding-source-account">
              {sourceType === 'account_transfer' ? 'Rekening sumber' : 'Rekening tujuan pemasukan'}
            </label>
            <select
              id="funding-source-account"
              className="input"
              value={sourceAccountId}
              data-testid="funding-source-account"
              onChange={(event) => {
                setSourceAccountId(event.target.value)
                setOperationId(freshOperationId())
              }}
            >
              <option value="">Pilih rekening</option>
              {accountOptions.map((account) => (
                <option key={account.id} value={account.id}>
                  {account.name} ({formatRupiah(account.cachedBalance)})
                </option>
              ))}
            </select>
            {sourceType === 'account_transfer' && selectedItem && !selectedItem.pocketAccountId ? (
              <small className="hint">
                Pos ini tidak tertaut ke kantong khusus, jadi pendanaan dicatat sebagai sumber dana tanpa
                memindahkan uang antarrekening.
              </small>
            ) : null}
          </div>
        ) : null}
        {destinationIsPocket && selectedItem ? (
          <div className="preview-box">
            <b>Masuk ke kantong {selectedItem.pocketAccountName}</b>
            <span>Pemasukan baru menambah saldo kantong dan tercatat sebagai mutasi pemasukan.</span>
          </div>
        ) : null}
        {sourceType === 'account_transfer' && selectedItem?.pocketAccountId ? (
          <div className="banner info" style={{ padding: '10px 12px' }}>
            <Icon name="info" />
            <small>
              Transfer dicatat dua sisi: rekening sumber berkurang, kantong {selectedItem.pocketAccountName}{' '}
              bertambah.
            </small>
          </div>
        ) : null}
        <div className="field">
          <label htmlFor="funding-note">Catatan (opsional)</label>
          <input
            id="funding-note"
            className="input"
            value={note}
            maxLength={500}
            data-testid="funding-note"
            onChange={(event) => {
              setNote(event.target.value)
              setOperationId(freshOperationId())
            }}
          />
        </div>
        <label style={{ display: 'flex', gap: 8, alignItems: 'flex-start', fontSize: 13 }}>
          <input
            type="checkbox"
            checked={alsoRevise}
            data-testid="funding-also-revise"
            onChange={(event) => {
              setAlsoRevise(event.target.checked)
              setOperationId(freshOperationId())
            }}
          />
          <span>
            Sekalian buat revisi budget terpisah
            {parsedAmount !== null && selectedItem
              ? ` (+${formatRupiah(parsedAmount)} → ${formatRupiah(selectedItem.currentBudget + parsedAmount)})`
              : ''}
            . Biarkan tidak dicentang agar budget berjalan tidak naik otomatis.
          </span>
        </label>
        <div className="banner info" style={{ padding: '10px 12px' }}>
          <Icon name="info" />
          <small>
            Tambahan dana tidak dihitung sebagai belanja dan tidak menghapus selisih terhadap rencana awal.
          </small>
        </div>
        {error ? (
          <div className="banner danger" role="alert" data-testid="funding-error">
            <Icon name="alert-circle" />
            <div>{error}</div>
          </div>
        ) : null}
      </form>
    </Modal>
  )
}

function DeleteItemModal({
  item,
  onClose,
  onSaved,
}: {
  item: BudgetItemView
  onClose: () => void
  onSaved: () => void
}) {
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [operationId, setOperationId] = useState(() => freshOperationId())

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setError(null)
    setBusy(true)
    try {
      await apiFetch<BudgetItemMutationResult>(`/api/budget/items/${item.id}`, {
        method: 'DELETE',
        body: { baseRevision: item.revision, operationId },
      })
      onSaved()
    } catch (err) {
      setError(errorMessage(err))
      setOperationId(freshOperationId())
    } finally {
      setBusy(false)
    }
  }

  return (
    <Modal
      open
      onClose={onClose}
      title="Hapus pos budget?"
      actions={
        <>
          <button type="button" className="btn ghost" onClick={onClose}>
            Batal
          </button>
          <button type="submit" form="delete-item-form" className="btn danger" disabled={busy} data-testid="delete-item-confirm">
            <Icon name="trash-2" />
            {busy ? 'Menghapus...' : 'Ya, hapus pos'}
          </button>
        </>
      }
    >
      <form id="delete-item-form" className="stack-sm" onSubmit={(event) => void submit(event)}>
        <p className="muted" style={{ fontSize: 14 }}>
          Pos <b>{item.name}</b> akan dihapus dari periode ini. Pos yang sudah memiliki transaksi, laporan
          ringkas, atau pendanaan tidak bisa dihapus.
        </p>
        {error ? (
          <div className="banner danger" role="alert" data-testid="delete-item-error">
            <Icon name="alert-circle" />
            <div>{error}</div>
          </div>
        ) : null}
      </form>
    </Modal>
  )
}

function ClosePeriodModal({
  workspace,
  periodId,
  onClose,
  onSaved,
}: {
  workspace: BudgetWorkspace
  periodId: string
  onClose: () => void
  onSaved: () => void
}) {
  const [reason, setReason] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [operationId, setOperationId] = useState(() => freshOperationId())
  const complete = workspace.totals.complete

  async function confirm() {
    setError(null)
    setBusy(true)
    try {
      await apiFetch<BudgetPeriodMutationResult>(`/api/budget/periods/${periodId}/close`, {
        method: 'POST',
        body: { confirmIncomplete: !complete, reason: reason.trim() || null, operationId },
      })
      onSaved()
    } catch (err) {
      setError(errorMessage(err))
      setOperationId(freshOperationId())
    } finally {
      setBusy(false)
    }
  }

  return (
    <Modal
      open
      onClose={onClose}
      title={complete ? 'Tutup bulan ini?' : 'Tutup bulan dengan data belum lengkap?'}
      actions={
        <>
          <button type="button" className="btn ghost" onClick={onClose}>
            Kembali periksa
          </button>
          <button
            type="button"
            className="btn primary"
            disabled={busy}
            data-testid="close-period-confirm"
            onClick={() => void confirm()}
          >
            <Icon name="lock" />
            {busy ? 'Menutup...' : complete ? 'Ya, tutup bulan' : 'Ya, tutup dengan data belum lengkap'}
          </button>
        </>
      }
    >
      <p className="muted" style={{ fontSize: 14 }}>
        {formatMonthLabel(workspace.month)} · Memerlukan koneksi online. Setelah ditutup, transaksi, laporan,
        dan perubahan pos pada bulan ini dikunci sampai dibuka ulang.
      </p>
      {!complete ? (
        <div className="banner warn">
          <Icon name="triangle-alert" />
          <div>
            <b>
              {workspace.totals.unreportedCount} pos belum dilaporkan · {workspace.totals.staleCount} laporan
              perlu diperbarui · {workspace.totals.needsReviewCount} laporan perlu ditinjau
            </b>
            <p className="muted" style={{ fontSize: 13 }}>
              Status &quot;Ditutup dengan data belum lengkap&quot; akan tetap terlihat, dan bulan bisa dibuka
              ulang nanti.
            </p>
          </div>
        </div>
      ) : (
        <div className="banner ok">
          <Icon name="circle-check" />
          <div>Semua pos sudah memiliki realisasi atau laporan yang terkini.</div>
        </div>
      )}
      <div className="field">
        <label htmlFor="close-period-reason">Catatan penutupan (opsional)</label>
        <input
          id="close-period-reason"
          className="input"
          value={reason}
          maxLength={500}
          data-testid="close-period-reason"
          placeholder="Contoh: Ditutup setelah review akhir bulan"
          onChange={(event) => {
            setReason(event.target.value)
            setOperationId(freshOperationId())
          }}
        />
      </div>
      {error ? (
        <div className="banner danger" role="alert" data-testid="close-period-error">
          <Icon name="alert-circle" />
          <div>{error}</div>
        </div>
      ) : null}
    </Modal>
  )
}

function ReopenPeriodModal({
  periodId,
  month,
  onClose,
  onSaved,
}: {
  periodId: string
  month: string
  onClose: () => void
  onSaved: () => void
}) {
  const [reason, setReason] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [operationId, setOperationId] = useState(() => freshOperationId())

  async function confirm() {
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      setError('Membuka ulang bulan memerlukan koneksi online.')
      return
    }
    setError(null)
    setBusy(true)
    try {
      await apiFetch<BudgetPeriodMutationResult>(`/api/budget/periods/${periodId}/reopen`, {
        method: 'POST',
        body: { reason: reason.trim() || null, operationId },
      })
      onSaved()
    } catch (err) {
      setError(errorMessage(err))
      setOperationId(freshOperationId())
    } finally {
      setBusy(false)
    }
  }

  return (
    <Modal
      open
      onClose={onClose}
      title={`Buka ulang ${formatMonthLabel(month)}?`}
      actions={
        <>
          <button type="button" className="btn ghost" onClick={onClose}>
            Batal
          </button>
          <button
            type="button"
            className="btn primary"
            disabled={busy}
            data-testid="reopen-period-confirm"
            onClick={() => void confirm()}
          >
            <Icon name="rotate-ccw" />
            {busy ? 'Membuka...' : 'Ya, buka ulang bulan'}
          </button>
        </>
      }
    >
      <p className="muted" style={{ fontSize: 14 }}>
        Membuka ulang bulan (online saja) akan mengaktifkan kembali edit transaksi, laporan, dan pos pada
        periode ini. Tindakan ini tercatat di jejak audit.
      </p>
      <div className="field">
        <label htmlFor="reopen-period-reason">Alasan buka ulang (opsional)</label>
        <input
          id="reopen-period-reason"
          className="input"
          value={reason}
          maxLength={500}
          data-testid="reopen-period-reason"
          placeholder="Contoh: Koreksi struk belanja yang terlambat masuk"
          onChange={(event) => {
            setReason(event.target.value)
            setOperationId(freshOperationId())
          }}
        />
      </div>
      {error ? (
        <div className="banner danger" role="alert" data-testid="reopen-period-error">
          <Icon name="alert-circle" />
          <div>{error}</div>
        </div>
      ) : null}
    </Modal>
  )
}
