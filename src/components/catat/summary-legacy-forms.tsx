import { useEffect, useState, type FormEvent } from 'react'
import { useSync } from '@/components/providers/sync-provider'
import { Icon } from '@/components/icon'
import { useToast } from '@/components/providers/toast-provider'
import { apiFetch, ApiClientError, errorMessage } from '@/lib/api'
import { formatDateShort, formatMonthLabel } from '@/lib/format-date'
import { formatRupiah, formatRupiahSigned, parseRupiah } from '@/shared/format'
import {
  freshOperationId,
  type BudgetItemView,
  type BudgetWorkspace,
  type SummaryPreviewResult,
  type SummaryReportResult,
} from '@/shared/phase3'

export function SummaryTotalForm({
  workspace,
  initialItemId,
  closed,
  isOnline,
  onSaved,
}: {
  workspace: BudgetWorkspace
  initialItemId: string | null
  closed: boolean
  isOnline: boolean
  onSaved: () => void
}) {
  const items = workspace.items.filter(
    (item) => item.kind !== 'goal_deposit' && item.mode === 'summary_total',
  )
  const initial = items.find((item) => item.id === initialItemId) ?? items[0] ?? null
  const [itemId, setItemId] = useState(initial?.id ?? '')
  const selected = items.find((item) => item.id === itemId) ?? null

  if (items.length === 0) {
    return (
      <div className="card pad stack" data-testid="summary-total-empty">
        <h2>Belum ada pos mode Ringkas: Total</h2>
        <p className="muted">
          Tambahkan pos dengan mode Ringkas: Total kumulatif di halaman Budget untuk melaporkan total pemakaian
          bulanan.
        </p>
        <div>
          <a className="btn primary" href="/budget">
            <Icon name="sliders-horizontal" />
            Buka Budget
          </a>
        </div>
      </div>
    )
  }

  return (
    <div className="stack" style={{ maxWidth: 720 }}>
      <div className="field">
        <label htmlFor="summary-total-item">Pos ringkas total</label>
        <select
          id="summary-total-item"
          className="input"
          value={itemId}
          data-testid="summary-total-item"
          onChange={(event) => setItemId(event.target.value)}
        >
          {items.map((item) => (
            <option key={item.id} value={item.id}>
              {item.name} · {formatRupiah(item.currentBudget)}
            </option>
          ))}
        </select>
      </div>
      {selected ? (
        <SummaryTotalInner
          key={`${selected.id}-${selected.reportRevision}`}
          item={selected}
          month={workspace.month}
          today={workspace.today}
          closed={closed}
          isOnline={isOnline}
          onSaved={onSaved}
        />
      ) : null}
    </div>
  )
}

function SummaryTotalInner({
  item,
  month,
  today,
  closed,
  isOnline,
  onSaved,
}: {
  item: BudgetItemView
  month: string
  today: string
  closed: boolean
  isOnline: boolean
  onSaved: () => void
}) {
  const { show } = useToast()
  const { queueOperation, markOfflineFromNetworkError } = useSync()
  const currentReport = item.reports.find((report) => report.isCurrent) ?? null
  const [amount, setAmount] = useState(
    currentReport?.reportedTotal !== null && currentReport?.reportedTotal !== undefined
      ? String(currentReport.reportedTotal)
      : '',
  )
  const [conditionDate, setConditionDate] = useState(currentReport?.conditionDate ?? today)
  const [note, setNote] = useState('')
  const [operationId, setOperationId] = useState(() => freshOperationId())
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [conflict, setConflict] = useState<ConflictInfo | null>(null)
  const [overrideBaseRevision, setOverrideBaseRevision] = useState<number | null>(null)
  const [lastMessage, setLastMessage] = useState<string | null>(null)
  const [previewState, setPreviewState] = useState<{
    key: string
    result?: SummaryPreviewResult
    error?: string
  } | null>(null)

  const parsedAmount = parseRupiah(amount)
  const amountValid = parsedAmount !== null && parsedAmount >= 0
  const inputKey = `${item.id}|${parsedAmount ?? 'invalid'}|${conditionDate}`
  const offlinePreview: SummaryPreviewResult | null =
    !isOnline && amountValid && parsedAmount !== null && conditionDate && !closed
      ? (() => {
          const previous = currentReport?.computedRealization ?? null
          return {
            itemId: item.id,
            method: 'total',
            plannedAmount: item.plannedAmount,
            currentBudget: item.currentBudget,
            previousRealization: previous,
            previousConditionDate: currentReport?.conditionDate ?? null,
            previousReportedTotal: currentReport?.reportedTotal ?? null,
            previousReportedRemaining: currentReport?.reportedRemaining ?? null,
            reportedTotal: parsedAmount,
            reportedRemaining: null,
            computedRealization: parsedAmount,
            deltaFromPrevious: previous === null ? null : parsedAmount - previous,
            varianceToPlan: item.plannedAmount - parsedAmount,
            varianceToCurrent: item.currentBudget - parsedAmount,
            overPlan: parsedAmount > item.plannedAmount,
            overCurrent: parsedAmount > item.currentBudget,
            isNegative: false,
            negativeMessage: null,
            adjustmentDelta: null,
            accountId: null,
            accountBalanceAfter: null,
            openingBalance: null,
            totalInflows: null,
            totalNonSpendOutflows: null,
            inflows: [],
            nonSpendOutflows: [],
            conditionDate,
            baseRevision: item.reportRevision,
            staleWarning: null,
          }
        })()
      : null
  const activePreview =
    offlinePreview ?? (previewState && previewState.key === inputKey ? previewState.result ?? null : null)
  const activeError =
    isOnline && previewState && previewState.key === inputKey ? previewState.error ?? null : null
  const previewLoading =
    isOnline && amountValid && conditionDate !== '' && !activePreview && !activeError && !closed

  useEffect(() => {
    if (!isOnline || !amountValid || parsedAmount === null || !conditionDate || closed) return
    const key = `${item.id}|${parsedAmount}|${conditionDate}`
    let active = true
    apiFetch<SummaryPreviewResult>('/api/summary-reports/preview', {
      method: 'POST',
      body: { itemId: item.id, method: 'total', reportedTotal: parsedAmount, conditionDate },
    })
      .then((result) => {
        if (!active) return
        setPreviewState({ key, result })
      })
      .catch((err: unknown) => {
        if (!active) return
        if (!(err instanceof ApiClientError)) {
          markOfflineFromNetworkError()
          return
        }
        setPreviewState({ key, error: errorMessage(err) })
      })
    return () => {
      active = false
    }
  }, [item.id, parsedAmount, amountValid, conditionDate, closed, isOnline, markOfflineFromNetworkError])

  function touch() {
    setOperationId(freshOperationId())
    setConflict(null)
    setOverrideBaseRevision(null)
    setError(null)
  }

  async function saveReport(baseRevisionOverride?: number) {
    if (!activePreview || parsedAmount === null) return
    setBusy(true)
    setError(null)
    const baseRev = baseRevisionOverride ?? overrideBaseRevision ?? activePreview.baseRevision
    const queueTotalDraft = async () => {
      await queueOperation({
        operationId,
        type: 'summary_report_create',
        payload: {
          operationId,
          itemId: item.id,
          method: 'total',
          reportedTotal: parsedAmount,
          conditionDate,
          note: note.trim() || null,
          baseRevision: baseRev,
        },
        queuedAt: new Date().toISOString(),
        status: 'pending',
        display: {
          title: `${item.name} · Pembaruan ringkas`,
          subtitle: `Total kumulatif ${formatDateShort(conditionDate)}`,
          amount: parsedAmount,
          signedDelta: 0,
          occurredOn: conditionDate,
          kind: 'summary_total',
          accountId: null,
          accountName: null,
          budgetItemId: item.id,
          budgetItemName: item.name,
          conditionDate,
          method: 'total',
        },
      })
      show('Laporan disimpan ke antrean lokal', 'hard-drive')
      setLastMessage(
        `Laporan ${formatRupiah(parsedAmount)} disimpan di perangkat ("Menunggu sinkronisasi") dari revisi v${baseRev}.`,
      )
      setConflict(null)
      setOverrideBaseRevision(null)
      setOperationId(freshOperationId())
    }

    try {
      if (!isOnline) {
        await queueTotalDraft()
        return
      }
      const result = await apiFetch<SummaryReportResult>('/api/summary-reports', {
        method: 'POST',
        body: {
          itemId: item.id,
          method: 'total',
          reportedTotal: parsedAmount,
          conditionDate,
          note: note.trim() || null,
          baseRevision: baseRev,
          operationId,
        },
      })
      setLastMessage(
        `Laporan tersimpan: realisasi ${formatRupiah(result.computedRealization)} (kondisi ${formatDateShort(
          result.conditionDate,
        )}).`,
      )
      show('Laporan ringkas tersimpan', 'circle-check')
      setConflict(null)
      setOverrideBaseRevision(null)
      setOperationId(freshOperationId())
      onSaved()
    } catch (err) {
      if (!(err instanceof ApiClientError)) {
        markOfflineFromNetworkError()
        await queueTotalDraft()
        return
      }
      const conflictInfo = readConflict(err, parsedAmount, conditionDate)
      if (conflictInfo) {
        setConflict(conflictInfo)
      } else {
        setError(errorMessage(err))
      }
    } finally {
      setBusy(false)
    }
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    void saveReport()
  }

  function useServer() {
    if (!conflict) return
    setAmount(
      conflict.serverReport?.reportedTotal !== null && conflict.serverReport?.reportedTotal !== undefined
        ? String(conflict.serverReport.reportedTotal)
        : '',
    )
    setConditionDate(conflict.serverReport?.conditionDate || today)
    setConflict(null)
    setOverrideBaseRevision(null)
    setOperationId(freshOperationId())
    setError(null)
  }

  function applyMine() {
    if (!conflict) return
    const nextRevision = conflict.serverRevision
    setConflict(null)
    setOverrideBaseRevision(nextRevision)
    setOperationId(freshOperationId())
    void saveReportWithRevision(nextRevision)
  }

  async function saveReportWithRevision(serverRevision: number) {
    if (!activePreview || parsedAmount === null) return
    setBusy(true)
    setError(null)
    try {
      const result = await apiFetch<SummaryReportResult>('/api/summary-reports', {
        method: 'POST',
        body: {
          itemId: item.id,
          method: 'total',
          reportedTotal: parsedAmount,
          conditionDate,
          note: note.trim() || null,
          baseRevision: serverRevision,
          operationId: freshOperationId(),
        },
      })
      setLastMessage(
        `Laporan tersimpan: realisasi ${formatRupiah(result.computedRealization)} (kondisi ${formatDateShort(
          result.conditionDate,
        )}).`,
      )
      show('Laporan ringkas tersimpan', 'circle-check')
      setOperationId(freshOperationId())
      onSaved()
    } catch (err) {
      const conflictInfo = readConflict(err, parsedAmount, conditionDate)
      if (conflictInfo) setConflict(conflictInfo)
      else setError(errorMessage(err))
    } finally {
      setBusy(false)
    }
  }

  return (
    <form className="card pad stack" onSubmit={submit} data-testid="summary-total-form">
      <div className="sec-head" style={{ marginBottom: 0 }}>
        <div>
          <h2>Perbarui total pemakaian · {item.name}</h2>
          <small className="muted">
            {formatMonthLabel(month)} · Metode: Total pemakaian kumulatif · Laporan versi ke-
            {item.reportRevision + 1}
          </small>
        </div>
        <span className="badge accent">Ringkas: Total</span>
      </div>
      <div className="banner info">
        <Icon name="info" />
        <div style={{ fontSize: 13 }}>
          <b>Masukkan total terpakai sejak awal bulan, BUKAN tambahan belanja baru</b>
          <span className="muted" style={{ display: 'block' }}>
            {currentReport
              ? `Laporan sebelumnya: ${formatRupiah(
                  currentReport.reportedTotal ?? currentReport.computedRealization,
                )} (${formatDateShort(currentReport.conditionDate)}). Total baru akan menggantikan realisasi bulan ini, tidak dijumlahkan.`
              : 'Belum ada laporan bulan ini. Total yang dimasukkan menjadi realisasi kumulatif bulan ini.'}
          </span>
        </div>
      </div>
      <div className="form-grid">
        <div className="field">
          <label htmlFor="summary-total-amount">Total pemakaian kumulatif bulan ini (Rp)</label>
          <input
            id="summary-total-amount"
            className="input mono"
            inputMode="numeric"
            value={amount}
            placeholder="850.000"
            data-testid="summary-total-amount"
            onChange={(event) => {
              setAmount(event.target.value)
              touch()
            }}
          />
        </div>
        <div className="field">
          <label htmlFor="summary-total-date">Tanggal kondisi dana (wajib)</label>
          <input
            id="summary-total-date"
            className="input mono"
            type="date"
            max={today}
            value={conditionDate}
            data-testid="summary-total-date"
            onChange={(event) => {
              setConditionDate(event.target.value)
              touch()
            }}
          />
        </div>
      </div>
      <div className="field">
        <label htmlFor="summary-total-note">Catatan laporan (opsional)</label>
        <input
          id="summary-total-note"
          className="input"
          value={note}
          maxLength={500}
          data-testid="summary-total-note"
          onChange={(event) => {
            setNote(event.target.value)
            touch()
          }}
        />
      </div>
      <div className="preview-box" data-testid="summary-total-preview">
        <b>Pratinjau hitungan dari server sebelum konfirmasi:</b>
        {!amountValid ? (
          <span>Masukkan total pemakaian kumulatif (boleh 0) untuk melihat pratinjau.</span>
        ) : activeError ? (
          <span className="neg" data-testid="summary-total-preview-error">
            {activeError}
          </span>
        ) : previewLoading ? (
          <span>Menghitung pratinjau...</span>
        ) : activePreview ? (
          <>
            <span>
              Budget berjalan: <b className="num">{formatRupiah(activePreview.currentBudget)}</b> · Rencana awal{' '}
              <b className="num">{formatRupiah(activePreview.plannedAmount)}</b>
            </span>
            <span>
              Realisasi terbaru:{' '}
              <b className="num" data-testid="summary-total-preview-realization">
                {formatRupiah(activePreview.computedRealization ?? 0)}
              </b>{' '}
              (
              {activePreview.deltaFromPrevious === null
                ? 'laporan pertama'
                : `${formatRupiahSigned(activePreview.deltaFromPrevious)} dari laporan lalu`}
              )
            </span>
            <span>
              Selisih vs rencana awal:{' '}
              <b
                className={`num ${(activePreview.varianceToPlan ?? 0) < 0 ? 'neg' : 'pos'}`}
                data-testid="summary-total-preview-variance"
              >
                {formatRupiahSigned(activePreview.varianceToPlan ?? 0)}
              </b>{' '}
              · vs budget berjalan{' '}
              <b className={`num ${(activePreview.varianceToCurrent ?? 0) < 0 ? 'neg' : 'pos'}`}>
                {formatRupiahSigned(activePreview.varianceToCurrent ?? 0)}
              </b>
            </span>
            <small className="muted">
              Kondisi {formatDateShort(activePreview.conditionDate)} · rekening campuran tidak dipotong otomatis.
            </small>
          </>
        ) : (
          <span>Menghitung pratinjau...</span>
        )}
      </div>
      <small className="muted">
        Diberi label &quot;Dilaporkan&quot; dengan tanggal kondisi dan waktu input. Karena memakai rekening
        campuran, saldo rekening tidak dipotong otomatis dan tetap perlu dicek terpisah.
      </small>
      {conflict ? (
        <ConflictPanel
          conflict={conflict}
          method="total"
          busy={busy}
          onUseServer={useServer}
          onApplyMine={applyMine}
        />
      ) : null}
      {error ? (
        <div className="banner danger" role="alert" data-testid="summary-total-error">
          <Icon name="alert-circle" />
          <div>{error}</div>
        </div>
      ) : null}
      {lastMessage ? (
        <div className="banner ok" data-testid="summary-total-last-message">
          <Icon name="circle-check" />
          <div>{lastMessage}</div>
        </div>
      ) : null}
      <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
        <a className="btn ghost" href="/budget">
          Batal
        </a>
        <button
          type="submit"
          className="btn primary"
          disabled={busy || closed || !activePreview || activePreview.isNegative}
          data-testid="summary-total-save"
        >
          <Icon name="check" />
          {busy ? 'Menyimpan...' : 'Konfirmasi & simpan laporan'}
        </button>
      </div>
    </form>
  )
}

export function SummaryPocketForm({
  workspace,
  initialItemId,
  closed,
  isOnline,
  onSaved,
}: {
  workspace: BudgetWorkspace
  initialItemId: string | null
  closed: boolean
  isOnline: boolean
  onSaved: () => void
}) {
  const items = workspace.items.filter(
    (item) => item.kind !== 'goal_deposit' && item.mode === 'summary_pocket',
  )
  const initial = items.find((item) => item.id === initialItemId) ?? items[0] ?? null
  const [itemId, setItemId] = useState(initial?.id ?? '')
  const selected = items.find((item) => item.id === itemId) ?? null

  if (items.length === 0) {
    return (
      <div className="card pad stack" data-testid="summary-pocket-empty">
        <h2>Belum ada pos mode Ringkas: Sisa kantong</h2>
        <p className="muted">
          Tambahkan pos dengan mode Ringkas: Sisa dana dan tautkan ke rekening kantong khusus di halaman Budget.
        </p>
        <div>
          <a className="btn primary" href="/budget">
            <Icon name="sliders-horizontal" />
            Buka Budget
          </a>
        </div>
      </div>
    )
  }

  return (
    <div className="stack" style={{ maxWidth: 720 }}>
      <div className="field">
        <label htmlFor="pocket-item">Pos ringkas sisa kantong</label>
        <select
          id="pocket-item"
          className="input"
          value={itemId}
          data-testid="pocket-item"
          onChange={(event) => setItemId(event.target.value)}
        >
          {items.map((item) => (
            <option key={item.id} value={item.id}>
              {item.name}
              {item.pocketAccountName ? ` · Kantong ${item.pocketAccountName}` : ''}
            </option>
          ))}
        </select>
      </div>
      {selected ? (
        <SummaryPocketInner
          key={`${selected.id}-${selected.reportRevision}`}
          item={selected}
          workspace={workspace}
          closed={closed}
          isOnline={isOnline}
          onSaved={onSaved}
        />
      ) : null}
    </div>
  )
}

function SummaryPocketInner({
  item,
  workspace,
  closed,
  isOnline,
  onSaved,
}: {
  item: BudgetItemView
  workspace: BudgetWorkspace
  closed: boolean
  isOnline: boolean
  onSaved: () => void
}) {
  const { show } = useToast()
  const { queueOperation, markOfflineFromNetworkError } = useSync()
  const currentReport = item.reports.find((report) => report.isCurrent) ?? null
  const pocketAccount = workspace.accounts.find((account) => account.id === item.pocketAccountId) ?? null
  const [remaining, setRemaining] = useState(
    currentReport?.reportedRemaining !== null && currentReport?.reportedRemaining !== undefined
      ? String(currentReport.reportedRemaining)
      : '',
  )
  const [conditionDate, setConditionDate] = useState(currentReport?.conditionDate ?? workspace.today)
  const [note, setNote] = useState('')
  const [confirmed, setConfirmed] = useState(true)
  const [operationId, setOperationId] = useState(() => freshOperationId())
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [conflict, setConflict] = useState<ConflictInfo | null>(null)
  const [overrideBaseRevision, setOverrideBaseRevision] = useState<number | null>(null)
  const [lastMessage, setLastMessage] = useState<string | null>(null)
  const [previewState, setPreviewState] = useState<{
    key: string
    result?: SummaryPreviewResult
    error?: string
  } | null>(null)

  const parsedRemaining = parseRupiah(remaining)
  const remainingValid = parsedRemaining !== null && parsedRemaining >= 0
  const inputKey = `${item.id}|${parsedRemaining ?? 'invalid'}|${conditionDate}`
  const offlinePreview: SummaryPreviewResult | null =
    !isOnline && remainingValid && parsedRemaining !== null && conditionDate && !closed
      ? (() => {
          const opening = pocketAccount?.openingBalance ?? 0
          const inflows = item.fundedAmount
          const outflows = 0
          const inferred = opening + inflows - outflows - parsedRemaining
          const isNegative = inferred < 0
          const previous = currentReport?.computedRealization ?? null
          return {
            itemId: item.id,
            method: 'pocket',
            plannedAmount: item.plannedAmount,
            currentBudget: item.currentBudget,
            previousRealization: previous,
            previousConditionDate: currentReport?.conditionDate ?? null,
            previousReportedTotal: currentReport?.reportedTotal ?? null,
            previousReportedRemaining: currentReport?.reportedRemaining ?? null,
            reportedTotal: null,
            reportedRemaining: parsedRemaining,
            computedRealization: isNegative ? null : inferred,
            deltaFromPrevious: isNegative || previous === null ? null : inferred - previous,
            varianceToPlan: isNegative ? null : item.plannedAmount - inferred,
            varianceToCurrent: isNegative ? null : item.currentBudget - inferred,
            overPlan: !isNegative && inferred > item.plannedAmount,
            overCurrent: !isNegative && inferred > item.currentBudget,
            isNegative,
            negativeMessage: isNegative
              ? 'Hasil pemakaian negatif pada hitungan lokal. Periksa saldo atau dana masuk sebelum menyimpan.'
              : null,
            adjustmentDelta: null,
            accountId: item.pocketAccountId,
            accountBalanceAfter: null,
            openingBalance: opening,
            totalInflows: inflows,
            totalNonSpendOutflows: outflows,
            inflows: inflows > 0 ? [inflows] : [],
            nonSpendOutflows: [],
            conditionDate,
            baseRevision: item.reportRevision,
            staleWarning: null,
          }
        })()
      : null
  const activePreview =
    offlinePreview ?? (previewState && previewState.key === inputKey ? previewState.result ?? null : null)
  const activeError =
    isOnline && previewState && previewState.key === inputKey ? previewState.error ?? null : null
  const previewLoading =
    isOnline && remainingValid && conditionDate !== '' && !activePreview && !activeError && !closed

  useEffect(() => {
    if (!isOnline || !remainingValid || parsedRemaining === null || !conditionDate || closed) return
    const key = `${item.id}|${parsedRemaining}|${conditionDate}`
    let active = true
    apiFetch<SummaryPreviewResult>('/api/summary-reports/preview', {
      method: 'POST',
      body: { itemId: item.id, method: 'pocket', reportedRemaining: parsedRemaining, conditionDate },
    })
      .then((result) => {
        if (!active) return
        setPreviewState({ key, result })
      })
      .catch((err: unknown) => {
        if (!active) return
        if (!(err instanceof ApiClientError)) {
          markOfflineFromNetworkError()
          return
        }
        setPreviewState({ key, error: errorMessage(err) })
      })
    return () => {
      active = false
    }
  }, [item.id, parsedRemaining, remainingValid, conditionDate, closed, isOnline, markOfflineFromNetworkError])

  function touch() {
    setOperationId(freshOperationId())
    setConflict(null)
    setOverrideBaseRevision(null)
    setError(null)
  }

  async function saveReport(baseRevisionOverride?: number) {
    if (!activePreview || parsedRemaining === null) return
    setBusy(true)
    setError(null)
    const baseRev = baseRevisionOverride ?? overrideBaseRevision ?? activePreview.baseRevision
    const queuePocketDraft = async () => {
      await queueOperation({
        operationId,
        type: 'summary_report_create',
        payload: {
          operationId,
          itemId: item.id,
          method: 'pocket',
          reportedRemaining: parsedRemaining,
          conditionDate,
          note: note.trim() || null,
          baseRevision: baseRev,
        },
        queuedAt: new Date().toISOString(),
        status: 'pending',
        display: {
          title: `${item.name} · Sisa kantong`,
          subtitle: `Sisa dana ${formatDateShort(conditionDate)}`,
          amount: parsedRemaining,
          signedDelta: 0,
          occurredOn: conditionDate,
          kind: 'summary_pocket',
          accountId: item.pocketAccountId,
          accountName: item.pocketAccountName,
          budgetItemId: item.id,
          budgetItemName: item.name,
          conditionDate,
          method: 'pocket',
        },
      })
      show('Laporan sisa kantong disimpan ke antrean lokal', 'hard-drive')
      setLastMessage(
        `Sisa kantong ${formatRupiah(parsedRemaining)} disimpan di perangkat ("Menunggu sinkronisasi") dari revisi v${baseRev}.`,
      )
      setConflict(null)
      setOverrideBaseRevision(null)
      setOperationId(freshOperationId())
    }

    try {
      if (!isOnline) {
        await queuePocketDraft()
        return
      }
      const result = await apiFetch<SummaryReportResult>('/api/summary-reports', {
        method: 'POST',
        body: {
          itemId: item.id,
          method: 'pocket',
          reportedRemaining: parsedRemaining,
          conditionDate,
          note: note.trim() || null,
          baseRevision: baseRev,
          operationId,
        },
      })
      setLastMessage(
        `Laporan tersimpan: realisasi ${formatRupiah(result.computedRealization)}, sisa kantong ${formatRupiah(
          result.reportedRemaining ?? parsedRemaining,
        )}.`,
      )
      show('Laporan sisa kantong tersimpan', 'circle-check')
      setConflict(null)
      setOverrideBaseRevision(null)
      setOperationId(freshOperationId())
      onSaved()
    } catch (err) {
      if (!(err instanceof ApiClientError)) {
        markOfflineFromNetworkError()
        await queuePocketDraft()
        return
      }
      const conflictInfo = readConflict(err, parsedRemaining, conditionDate)
      if (conflictInfo) {
        setConflict(conflictInfo)
      } else {
        setError(errorMessage(err))
      }
    } finally {
      setBusy(false)
    }
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!confirmed) {
      setError('Centang konfirmasi bahwa mutasi nonbelanja atau tambahan dana sudah dicatat sesuai jenisnya.')
      return
    }
    void saveReport()
  }

  function useServer() {
    if (!conflict) return
    setRemaining(
      conflict.serverReport?.reportedRemaining !== null &&
        conflict.serverReport?.reportedRemaining !== undefined
        ? String(conflict.serverReport.reportedRemaining)
        : '',
    )
    setConditionDate(conflict.serverReport?.conditionDate || workspace.today)
    setConflict(null)
    setOverrideBaseRevision(null)
    setOperationId(freshOperationId())
    setError(null)
  }

  async function applyMine() {
    if (!conflict) return
    const serverRevision = conflict.serverRevision
    setConflict(null)
    setOverrideBaseRevision(serverRevision)
    setOperationId(freshOperationId())
    if (!activePreview || parsedRemaining === null) return
    setBusy(true)
    setError(null)
    try {
      const result = await apiFetch<SummaryReportResult>('/api/summary-reports', {
        method: 'POST',
        body: {
          itemId: item.id,
          method: 'pocket',
          reportedRemaining: parsedRemaining,
          conditionDate,
          note: note.trim() || null,
          baseRevision: serverRevision,
          operationId: freshOperationId(),
        },
      })
      setLastMessage(
        `Laporan tersimpan: realisasi ${formatRupiah(result.computedRealization)}, sisa kantong ${formatRupiah(
          result.reportedRemaining ?? parsedRemaining,
        )}.`,
      )
      show('Laporan sisa kantong tersimpan', 'circle-check')
      setOperationId(freshOperationId())
      onSaved()
    } catch (err) {
      const conflictInfo = readConflict(err, parsedRemaining, conditionDate)
      if (conflictInfo) setConflict(conflictInfo)
      else setError(errorMessage(err))
    } finally {
      setBusy(false)
    }
  }

  const displayOpening =
    activePreview?.openingBalance ?? pocketAccount?.openingBalance ?? 0
  const displayInflows = activePreview?.totalInflows ?? item.fundedAmount
  const displayOutflows = activePreview?.totalNonSpendOutflows ?? 0
  const isNegative = activePreview?.isNegative === true
  const canSave = Boolean(activePreview) && !isNegative && confirmed && !busy && !closed

  return (
    <form className="card pad stack" onSubmit={submit} data-testid="summary-pocket-form">
      <div className="sec-head" style={{ marginBottom: 0 }}>
        <div>
          <h2>Perbarui sisa dana kantong · {item.name}</h2>
          <small className="muted">
            Kantong khusus terpisah
            {item.pocketAccountName ? `: ${item.pocketAccountName}` : ''} · Laporan versi ke-
            {item.reportRevision + 1}
          </small>
        </div>
        <span className="badge accent">Ringkas: Sisa dana</span>
      </div>

      <div className="bcard-nums">
        <div>
          <small>Saldo awal kantong</small>
          <strong data-testid="pocket-opening">{formatRupiah(displayOpening)}</strong>
        </div>
        <div>
          <small>Dana masuk</small>
          <strong data-testid="pocket-inflows">{formatRupiah(displayInflows)}</strong>
        </div>
        <div>
          <small>Keluar nonbelanja</small>
          <strong data-testid="pocket-outflows">{formatRupiah(displayOutflows)}</strong>
        </div>
        <div>
          <small>Rencana awal</small>
          <strong>{formatRupiah(item.plannedAmount)}</strong>
        </div>
      </div>

      {currentReport ? (
        <div className="banner info">
          <Icon name="info" />
          <div style={{ fontSize: 13 }}>
            <b>
              Laporan sebelumnya: sisa {formatRupiah(currentReport.reportedRemaining ?? 0)} → realisasi{' '}
              {formatRupiah(currentReport.computedRealization)} (kondisi{' '}
              {formatDateShort(currentReport.conditionDate)})
            </b>
            <span className="muted" style={{ display: 'block' }}>
              Penyimpanan baru hanya menerapkan selisih dari laporan sebelumnya tanpa menggandakan dana
              pendanaan.
            </span>
          </div>
        </div>
      ) : null}

      <div className="form-grid">
        <div className="field">
          <label htmlFor="pocket-remaining">Sisa dana akhir di kantong (Rp)</label>
          <input
            id="pocket-remaining"
            className={`input mono${isNegative ? ' err' : ''}`}
            inputMode="numeric"
            value={remaining}
            placeholder="100.000"
            data-testid="pocket-remaining"
            onChange={(event) => {
              setRemaining(event.target.value)
              touch()
            }}
          />
        </div>
        <div className="field">
          <label htmlFor="pocket-date">Tanggal kondisi sisa dana</label>
          <input
            id="pocket-date"
            className="input mono"
            type="date"
            max={workspace.today}
            value={conditionDate}
            data-testid="pocket-condition-date"
            onChange={(event) => {
              setConditionDate(event.target.value)
              touch()
            }}
          />
        </div>
      </div>
      <div className="field">
        <label htmlFor="pocket-note">Catatan laporan (opsional)</label>
        <input
          id="pocket-note"
          className="input"
          value={note}
          maxLength={500}
          data-testid="pocket-note"
          onChange={(event) => {
            setNote(event.target.value)
            touch()
          }}
        />
      </div>

      <div className="preview-box" data-testid="pocket-preview">
        <b>Pratinjau hitungan realisasi dari server:</b>
        {!remainingValid ? (
          <span>Masukkan sisa dana akhir kantong (boleh 0) untuk melihat pratinjau.</span>
        ) : activeError ? (
          <span className="neg" data-testid="pocket-preview-error">
            {activeError}
          </span>
        ) : previewLoading ? (
          <span>Menghitung pratinjau...</span>
        ) : activePreview ? (
          <>
            <span className="mono" style={{ fontSize: 12 }}>
              {formatRupiah(activePreview.openingBalance ?? 0)} +{' '}
              {formatRupiah(activePreview.totalInflows ?? 0)} -{' '}
              {formatRupiah(activePreview.totalNonSpendOutflows ?? 0)} -{' '}
              {formatRupiah(activePreview.reportedRemaining ?? 0)} ={' '}
              <b data-testid="pocket-preview-realization">
                {formatRupiah(activePreview.computedRealization ?? 0)}
              </b>
            </span>
            <span>
              Selisih terhadap rencana awal ({formatRupiah(activePreview.plannedAmount)}):{' '}
              <b
                className={`num ${(activePreview.varianceToPlan ?? 0) < 0 ? 'neg' : 'pos'}`}
                data-testid="pocket-preview-variance"
              >
                {formatRupiahSigned(activePreview.varianceToPlan ?? 0)}
              </b>{' '}
              ({activePreview.overPlan ? 'melewati rencana awal' : 'masih dalam rencana awal'}) · vs budget
              berjalan{' '}
              <b className={`num ${(activePreview.varianceToCurrent ?? 0) < 0 ? 'neg' : 'pos'}`}>
                {formatRupiahSigned(activePreview.varianceToCurrent ?? 0)}
              </b>
            </span>
            {!activePreview.isNegative && activePreview.adjustmentDelta !== null ? (
              <small className="muted">
                Dampak ke saldo kantong: {formatRupiahSigned(activePreview.adjustmentDelta)} → saldo setelah
                laporan {formatRupiah(activePreview.accountBalanceAfter ?? 0)}.
              </small>
            ) : null}
          </>
        ) : (
          <span>Menghitung pratinjau...</span>
        )}
      </div>

      {isNegative && activePreview?.negativeMessage ? (
        <div className="banner danger" role="alert" data-testid="negative-realization-banner">
          <Icon name="ban" />
          <div>
            <b>{activePreview.negativeMessage}</b>
            <p className="muted" style={{ fontSize: 13 }}>
              Sisa dana lebih besar daripada dana tercatat di kantong. Periksa dana masuk yang belum dicatat,
              saldo awal, atau mutasi keluar nonbelanja. Sistem tidak mengubahnya menjadi nol.
            </p>
          </div>
        </div>
      ) : null}

      <label className="chkitem">
        <input
          type="checkbox"
          checked={confirmed}
          data-testid="pocket-confirm"
          onChange={(event) => {
            setConfirmed(event.target.checked)
            touch()
          }}
        />
        <span>
          <b>Saya konfirmasi mutasi keluar nonbelanja atau tambahan dana sudah dicatat sesuai jenisnya</b>
          <small className="muted" style={{ display: 'block' }}>
            Penyimpanan hanya menerapkan selisih dari laporan sebelumnya tanpa menggandakan dana pendanaan.
          </small>
        </span>
      </label>

      {conflict ? (
        <ConflictPanel
          conflict={conflict}
          method="pocket"
          busy={busy}
          onUseServer={useServer}
          onApplyMine={() => void applyMine()}
        />
      ) : null}
      {error ? (
        <div className="banner danger" role="alert" data-testid="pocket-error">
          <Icon name="alert-circle" />
          <div>{error}</div>
        </div>
      ) : null}
      {lastMessage ? (
        <div className="banner ok" data-testid="pocket-last-message">
          <Icon name="circle-check" />
          <div>{lastMessage}</div>
        </div>
      ) : null}
      <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
        <a className="btn ghost" href="/budget">
          Batal
        </a>
        <button type="submit" className="btn primary" disabled={!canSave} data-testid="pocket-save">
          <Icon name={isNegative ? 'ban' : 'check'} />
          {busy
            ? 'Menyimpan...'
            : isNegative
              ? 'Diblokir (hasil negatif)'
              : 'Simpan sisa dana'}
        </button>
      </div>
    </form>
  )
}

// ---------------------------------------------------------------------------
// Summary report shared helpers
// ---------------------------------------------------------------------------

interface ConflictInfo {
  serverRevision: number
  serverReport: {
    reportedTotal: number | null
    reportedRemaining: number | null
    conditionDate: string
    computedRealization: number | null
    createdAt: string | null
  } | null
  mineAmount: number
  mineConditionDate: string
}

function readConflict(err: unknown, mineAmount: number, mineConditionDate: string): ConflictInfo | null {
  if (!(err instanceof ApiClientError) || err.code !== 'CONFLICT') return null
  const server = err.details.server
  if (!server || typeof server !== 'object') return null
  const serverRecord = server as Record<string, unknown>
  if (typeof serverRecord.reportRevision !== 'number') return null
  const rawReport = serverRecord.currentReport
  let serverReport: ConflictInfo['serverReport'] = null
  if (rawReport && typeof rawReport === 'object') {
    const report = rawReport as Record<string, unknown>
    serverReport = {
      reportedTotal: typeof report.reportedTotal === 'number' ? report.reportedTotal : null,
      reportedRemaining: typeof report.reportedRemaining === 'number' ? report.reportedRemaining : null,
      conditionDate: typeof report.conditionDate === 'string' ? report.conditionDate : '',
      computedRealization: typeof report.computedRealization === 'number' ? report.computedRealization : null,
      createdAt: typeof report.createdAt === 'string' ? report.createdAt : null,
    }
  }
  return {
    serverRevision: serverRecord.reportRevision,
    serverReport,
    mineAmount,
    mineConditionDate,
  }
}

function ConflictPanel({
  conflict,
  method,
  busy,
  onUseServer,
  onApplyMine,
}: {
  conflict: ConflictInfo
  method: 'total' | 'pocket'
  busy: boolean
  onUseServer: () => void
  onApplyMine: () => void
}) {
  const serverValue =
    method === 'total'
      ? conflict.serverReport?.reportedTotal ?? null
      : conflict.serverReport?.reportedRemaining ?? null
  return (
    <div className="card pad stack" data-testid="conflict-panel" style={{ borderColor: 'var(--warn)' }}>
      <div className="sec-head" style={{ marginBottom: 0 }}>
        <div>
          <h2 style={{ fontSize: 'var(--fs-lg)' }}>Konflik pembaruan laporan</h2>
          <small className="muted">
            Laporan sudah diubah di perangkat lain. Tidak ada penimpaan diam-diam.
          </small>
        </div>
        <span className="badge warn">Perlu ditinjau</span>
      </div>
      <div className="compare">
        <div className="compare-box mine">
          <b>Input Anda (belum tersimpan)</b>
          <div className="num" style={{ fontSize: 22, fontWeight: 800 }}>
            {formatRupiah(conflict.mineAmount)}
          </div>
          <small className="muted">Kondisi {formatDateShort(conflict.mineConditionDate)}</small>
          <button
            type="button"
            className="btn"
            disabled={busy}
            data-testid="conflict-apply-mine"
            onClick={onApplyMine}
          >
            Terapkan angka saya sebagai revisi baru
          </button>
        </div>
        <div className="compare-box theirs">
          <b>Server (tersimpan)</b>
          <div className="num" style={{ fontSize: 22, fontWeight: 800 }}>
            {serverValue === null ? 'Belum ada laporan' : formatRupiah(serverValue)}
          </div>
          <small className="muted">
            {conflict.serverReport?.conditionDate
              ? `Kondisi ${formatDateShort(conflict.serverReport.conditionDate)}`
              : 'Belum ada laporan aktif'}
            {conflict.serverReport?.computedRealization !== null &&
            conflict.serverReport?.computedRealization !== undefined
              ? ` · Realisasi ${formatRupiah(conflict.serverReport.computedRealization)}`
              : ''}
          </small>
          <button
            type="button"
            className="btn primary"
            disabled={busy}
            data-testid="conflict-use-server"
            onClick={onUseServer}
          >
            Pertahankan angka server
          </button>
        </div>
      </div>
    </div>
  )
}

