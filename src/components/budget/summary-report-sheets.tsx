import { useEffect, useState, type FormEvent } from 'react'
import { Icon } from '@/components/icon'
import { useToast } from '@/components/providers/toast-provider'
import { BottomSheet } from '@/components/ui/bottom-sheet'
import { ProviderLogo } from '@/components/ui/provider-logo'
import { apiFetch, errorMessage } from '@/lib/api'
import { cx } from '@/lib/cx'
import { formatDateShort } from '@/lib/format-date'
import { formatRupiah, formatRupiahInput, formatRupiahSigned, parseRupiah } from '@/shared/format'
import {
  freshOperationId,
  type BudgetAccountView,
  type BudgetItemView,
  type FundingCreateResult,
  type FundingSourceType,
  type SummaryPreviewResult,
  type SummaryReportResult,
} from '@/shared/phase3'

// ---------------------------------------------------------------------------
// Choose Summary Item Sheet (pilih-pos)
// ---------------------------------------------------------------------------

interface ChooseSummaryItemSheetProps {
  open: boolean
  items: BudgetItemView[]
  onClose: () => void
  onSelect: (item: BudgetItemView) => void
}

export function ChooseSummaryItemSheet({
  open,
  items,
  onClose,
  onSelect,
}: ChooseSummaryItemSheetProps) {
  const summaryItems = items.filter(
    (item) => item.kind !== 'goal_deposit' && (item.mode === 'summary_total' || item.mode === 'summary_pocket'),
  )

  return (
    <BottomSheet
      open={open}
      onClose={onClose}
      title="Pilih pos ringkas"
      testId="sheet-choose-summary-item"
    >
      {summaryItems.length === 0 ? (
        <div className="state">
          <p className="muted">Belum ada pos dengan metode ringkas di bulan ini.</p>
        </div>
      ) : (
        <div className="card flush">
          {summaryItems.map((item) => (
            <button
              key={item.id}
              type="button"
              className="row"
              style={{ width: '100%', textAlign: 'left', cursor: 'pointer' }}
              onClick={() => onSelect(item)}
            >
              <span className={cx('tile', item.stale || item.needsReview ? 'w' : '')}>
                <Icon name={item.mode === 'summary_pocket' ? 'wallet' : 'clipboard-check'} />
              </span>
              <div className="grow">
                <div className="rt">{item.name}</div>
                <div className="rs">
                  {item.mode === 'summary_pocket' ? 'Ringkas · sisa dana' : 'Ringkas · total pemakaian'}
                  {' · '}
                  {item.reportConditionDate
                    ? `Dilaporkan ${formatDateShort(item.reportConditionDate)}`
                    : 'Belum dilaporkan'}
                </div>
              </div>
              <div className="rr">
                <span className="v b">
                  {!item.unreported && item.realization !== null
                    ? formatRupiah(item.realization)
                    : 'Belum ada'}
                </span>
              </div>
            </button>
          ))}
        </div>
      )}
    </BottomSheet>
  )
}

// ---------------------------------------------------------------------------
// Summary Report Sheet (perbarui* / sisa*)
// ---------------------------------------------------------------------------

interface SummaryReportSheetProps {
  item: BudgetItemView | null
  accounts: BudgetAccountView[]
  today: string
  monthLabel: string
  isClosed: boolean
  onClose: () => void
  onSaved: () => void
  onOpenFunding: (item: BudgetItemView) => void
}

export function SummaryReportSheet({
  item,
  accounts,
  today,
  monthLabel,
  isClosed,
  onClose,
  onSaved,
  onOpenFunding,
}: SummaryReportSheetProps) {
  return (
    <BottomSheet
      open={Boolean(item)}
      onClose={onClose}
      title={item?.name ?? 'Perbarui pemakaian'}
      testId="sheet-summary-report"
    >
      {item ? (
        <SummaryReportForm
          key={`${item.id}:${item.reportRevision}`}
          item={item}
          accounts={accounts}
          today={today}
          monthLabel={monthLabel}
          isClosed={isClosed}
          onClose={onClose}
          onSaved={onSaved}
          onOpenFunding={onOpenFunding}
        />
      ) : null}
    </BottomSheet>
  )
}

function SummaryReportForm({
  item,
  accounts,
  today,
  monthLabel,
  isClosed,
  onClose,
  onSaved,
  onOpenFunding,
}: Omit<SummaryReportSheetProps, 'item'> & { item: BudgetItemView }) {
  const { show } = useToast()
  const isPocket = item.mode === 'summary_pocket'
  const pocketAccount = isPocket
    ? accounts.find((a) => a.id === item.pocketAccountId) ?? null
    : null

  const latestReport = item.reports.find((r) => r.isCurrent) ?? item.reports[0] ?? null
  const defaultAmount = isPocket
    ? latestReport?.reportedRemaining !== null && latestReport?.reportedRemaining !== undefined
      ? formatRupiahInput(String(latestReport.reportedRemaining))
      : ''
    : latestReport?.reportedTotal !== null && latestReport?.reportedTotal !== undefined
      ? formatRupiahInput(String(latestReport.reportedTotal))
      : ''

  const [amount, setAmount] = useState(defaultAmount)
  const [conditionDate, setConditionDate] = useState(today)
  const [note, setNote] = useState('')
  const [preview, setPreview] = useState<SummaryPreviewResult | null>(null)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const parsedAmount = parseRupiah(amount)

  useEffect(() => {
    if (parsedAmount === null || parsedAmount < 0) return
    let active = true
    apiFetch<SummaryPreviewResult>('/api/summary-reports/preview', {
      method: 'POST',
      body: isPocket
        ? { itemId: item.id, method: 'pocket', reportedRemaining: parsedAmount, conditionDate }
        : { itemId: item.id, method: 'total', reportedTotal: parsedAmount, conditionDate },
    })
      .then((res) => {
        if (active) setPreview(res)
      })
      .catch(() => {
        if (active) setPreview(null)
      })
    return () => {
      active = false
    }
  }, [item.id, isPocket, parsedAmount, conditionDate])

  async function handleSubmit(e: FormEvent) {
    e.preventDefault()
    if (isClosed) {
      setError('Periode bulan ini sudah ditutup.')
      return
    }
    if (parsedAmount === null || parsedAmount < 0) {
      setError(isPocket ? 'Sisa uang di kantong wajib diisi.' : 'Total pemakaian wajib diisi.')
      return
    }

    setSaving(true)
    setError(null)
    try {
      await apiFetch<SummaryReportResult>('/api/summary-reports', {
        method: 'POST',
        body: isPocket
          ? {
              operationId: freshOperationId('rep-pocket'),
              itemId: item.id,
              method: 'pocket',
              baseRevision: item.reportRevision,
              reportedRemaining: parsedAmount,
              conditionDate,
              note: note.trim() || null,
            }
          : {
              operationId: freshOperationId('rep-total'),
              itemId: item.id,
              method: 'total',
              baseRevision: item.reportRevision,
              reportedTotal: parsedAmount,
              conditionDate,
              note: note.trim() || null,
            },
      })
      show(`Laporan "${item.name}" berhasil disimpan.`, 'success')
      onSaved()
      onClose()
    } catch (err) {
      setError(errorMessage(err))
    } finally {
      setSaving(false)
    }
  }

  return (
    <form className="col" style={{ gap: 14 }} onSubmit={handleSubmit}>
      <div className="card">
        <div className="hrow">
          <div>
            <span className="lbl">{item.name}</span>
            <div className="xs muted" style={{ marginTop: 2 }}>
              {isPocket ? 'Ringkas · sisa dana' : 'Ringkas · total pemakaian'} · {monthLabel}
            </div>
          </div>
          {isPocket && pocketAccount ? (
            <ProviderLogo providerId={pocketAccount.providerId} category={pocketAccount.type} size="sm2" />
          ) : null}
        </div>
        <div className="grid2" style={{ marginTop: 10 }}>
          <div className="stat">
            <span className="k">Rencana awal</span>
            <span className="v">{formatRupiah(item.plannedAmount)}</span>
          </div>
          <div className="stat">
            <span className="k">{isPocket ? 'Tambahan dana' : 'Budget berjalan'}</span>
            <span className="v">
              {isPocket ? formatRupiah(item.fundedAmount) : formatRupiah(item.currentBudget)}
            </span>
          </div>
        </div>
        {item.reportConditionDate ? (
          <p className="xs muted" style={{ marginTop: 8 }}>
            Laporan terakhir:{' '}
            {isPocket && latestReport?.reportedRemaining !== null && latestReport?.reportedRemaining !== undefined
              ? `sisa ${formatRupiah(latestReport.reportedRemaining)}`
              : formatRupiah(item.realization ?? 0)}{' '}
            · {formatDateShort(item.reportConditionDate)}
          </p>
        ) : null}
      </div>

      <div className="f">
        <label className="fl" htmlFor="rep-amount">
          {isPocket ? 'Sisa uang di kantong sekarang' : 'Total pemakaian sampai saat ini'}
        </label>
        <div className="in amt num">
          <span className="cur">Rp</span>
          <input
            id="rep-amount"
            className="grow"
            type="text"
            inputMode="numeric"
            placeholder="0"
            value={amount}
            onChange={(e) => setAmount(formatRupiahInput(e.target.value))}
            disabled={isClosed}
            required
          />
        </div>
      </div>

      <div className="f">
        <label className="fl" htmlFor="rep-date">
          Tanggal kondisi dana
        </label>
        <input
          id="rep-date"
          className="in"
          type="date"
          value={conditionDate}
          onChange={(e) => setConditionDate(e.target.value)}
          disabled={isClosed}
          required
        />
      </div>

      {preview && parsedAmount !== null ? (
        <div className="card">
          <div className="hrow" style={{ marginBottom: 8 }}>
            <h2>Pratinjau perhitungan</h2>
            <Icon name="eye" size="s" />
          </div>
          <div className="kvs">
            {isPocket ? (
              <>
                <div className="kv">
                  <span className="k">Saldo awal kantong</span>
                  <span className="v">{formatRupiah(preview.openingBalance ?? 0)}</span>
                </div>
                <div className="kv">
                  <span className="k">Dana masuk kantong</span>
                  <span className="v">+{formatRupiah(preview.totalInflows ?? 0)}</span>
                </div>
                <div className="kv">
                  <span className="k">Dana keluar nonbelanja</span>
                  <span className="v">{formatRupiah(preview.totalNonSpendOutflows ?? 0)}</span>
                </div>
                <div className="kv">
                  <span className="k">Sisa dana · {formatDateShort(conditionDate)}</span>
                  <span className="v">−{formatRupiah(parsedAmount)}</span>
                </div>
              </>
            ) : (
              <div className="kv">
                <span className="k">Total pemakaian dilaporkan</span>
                <span className="v">{formatRupiah(parsedAmount)}</span>
              </div>
            )}
            <div className="kv tot">
              <span className="k">Realisasi dihitung</span>
              <span className={cx('v', (preview.computedRealization ?? 0) < 0 && 'neg')}>
                {formatRupiahSigned(preview.computedRealization ?? 0)}
              </span>
            </div>
            {preview.deltaFromPrevious !== null ? (
              <div className="kv">
                <span className="k">Perubahan dari laporan lalu</span>
                <span className="v">{formatRupiahSigned(preview.deltaFromPrevious)}</span>
              </div>
            ) : null}
            {preview.varianceToPlan !== null ? (
              <div className="kv">
                <span className="k">Sisa terhadap budget berjalan</span>
                <span className={cx('v', preview.varianceToPlan < 0 && 'neg')}>
                  {formatRupiahSigned(preview.varianceToPlan)}
                </span>
              </div>
            ) : null}
          </div>
          {preview.negativeMessage || preview.staleWarning ? (
            <div className="col" style={{ gap: 6, marginTop: 8 }}>
              {preview.negativeMessage ? (
                <p className="note warn">
                  <Icon name="alert-triangle" size="s" />
                  <span>{preview.negativeMessage}</span>
                </p>
              ) : null}
              {preview.staleWarning ? (
                <p className="note warn">
                  <Icon name="alert-triangle" size="s" />
                  <span>{preview.staleWarning}</span>
                </p>
              ) : null}
            </div>
          ) : null}
        </div>
      ) : null}

      <div className="f">
        <label className="fl" htmlFor="rep-note">
          Catatan <span className="opt">(opsional)</span>
        </label>
        <input
          id="rep-note"
          className="in"
          type="text"
          placeholder="Mis. Koreksi atau catatan kondisi"
          value={note}
          onChange={(e) => setNote(e.target.value)}
          disabled={isClosed}
          maxLength={500}
        />
      </div>

      {error ? <p className="err">{error}</p> : null}

      <div className="sheet-sticky-acts">
        <button type="submit" className="btn pri blk" disabled={saving || isClosed}>
          {saving ? 'Menyimpan...' : 'Simpan laporan'}
        </button>
        {isPocket && !isClosed ? (
          <button
            type="button"
            className="btn sec blk"
            onClick={() => onOpenFunding(item)}
          >
            Tambah dana
          </button>
        ) : null}
      </div>
    </form>
  )
}

// ---------------------------------------------------------------------------
// Add Funding Sheet (tambah-dana)
// ---------------------------------------------------------------------------

interface AddFundingSheetProps {
  item: BudgetItemView | null
  accounts: BudgetAccountView[]
  today: string
  onClose: () => void
  onFunded: () => void
}

const FUNDING_SOURCES: ReadonlyArray<{
  id: FundingSourceType
  title: string
  desc: string
}> = [
  {
    id: 'account_transfer',
    title: 'Transfer dari rekening',
    desc: 'Memindahkan dana dari rekening lain ke kantong ini.',
  },
  {
    id: 'new_income',
    title: 'Pemasukan baru',
    desc: 'Dicatat sekali sebagai pemasukan ke kantong ini.',
  },
  {
    id: 'external_unreconciled',
    title: 'Dana di luar rekening tercatat',
    desc: 'Ditandai belum direkonsiliasi.',
  },
]

export function AddFundingSheet({
  item,
  accounts,
  today,
  onClose,
  onFunded,
}: AddFundingSheetProps) {
  return (
    <BottomSheet
      open={Boolean(item)}
      onClose={onClose}
      title="Tambah dana kantong"
      testId="sheet-add-funding"
    >
      {item ? (
        <AddFundingForm
          key={`${item.id}:${item.revision}`}
          item={item}
          accounts={accounts}
          today={today}
          onClose={onClose}
          onFunded={onFunded}
        />
      ) : null}
    </BottomSheet>
  )
}

function AddFundingForm({
  item,
  accounts,
  today,
  onClose,
  onFunded,
}: Omit<AddFundingSheetProps, 'item'> & { item: BudgetItemView }) {
  const { show } = useToast()
  const sourceAccounts = accounts.filter(
    (a) => a.status === 'active' && a.id !== item.pocketAccountId && !a.isDedicatedPocket,
  )
  const [amount, setAmount] = useState('')
  const [sourceType, setSourceType] = useState<FundingSourceType>('account_transfer')
  const [sourceAccountId, setSourceAccountId] = useState(sourceAccounts[0]?.id ?? '')
  const [occurredOn, setOccurredOn] = useState(today)
  const [note, setNote] = useState('')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const parsedAmount = parseRupiah(amount) ?? 0

  async function handleSubmit(e: FormEvent) {
    e.preventDefault()
    if (parsedAmount <= 0) {
      setError('Nominal tambahan wajib lebih dari Rp0.')
      return
    }
    if (sourceType === 'account_transfer' && !sourceAccountId) {
      setError('Pilih rekening sumber dana.')
      return
    }

    setSaving(true)
    setError(null)
    try {
      await apiFetch<FundingCreateResult>(`/api/budget/items/${item.id}/funding`, {
        method: 'POST',
        body: {
          operationId: freshOperationId('fund'),
          amount: parsedAmount,
          sourceType,
          sourceAccountId: sourceType === 'account_transfer' ? sourceAccountId : null,
          occurredOn,
          note: note.trim() || null,
        },
      })
      show(`Dana tambahan untuk "${item.name}" berhasil dicatat.`, 'success')
      onFunded()
      onClose()
    } catch (err) {
      setError(errorMessage(err))
    } finally {
      setSaving(false)
    }
  }

  return (
    <form className="col" style={{ gap: 14 }} onSubmit={handleSubmit}>
      <div className="f">
        <span className="fl">Pos</span>
        <div className="in dis">
          <Icon name="wallet" />
          <span className="grow">{item.name}</span>
        </div>
      </div>

      <div className="f">
        <label className="fl" htmlFor="fund-amount">
          Nominal tambahan
        </label>
        <div className="in amt num">
          <span className="cur">Rp</span>
          <input
            id="fund-amount"
            className="grow"
            type="text"
            inputMode="numeric"
            placeholder="0"
            value={amount}
            onChange={(e) => setAmount(formatRupiahInput(e.target.value))}
            required
          />
        </div>
      </div>

      <div className="f" role="radiogroup" aria-label="Sumber dana">
        <span className="fl">Sumber dana</span>
        <div className="col" style={{ gap: 8 }}>
          {FUNDING_SOURCES.map((src) => (
            <button
              key={src.id}
              type="button"
              className={cx('choice', sourceType === src.id && 'sel')}
              role="radio"
              aria-checked={sourceType === src.id}
              style={{ textAlign: 'left', cursor: 'pointer' }}
              onClick={() => setSourceType(src.id)}
            >
              <span className="rad" />
              <div className="grow">
                <div className="rt">{src.title}</div>
                <div className="rs">{src.desc}</div>
              </div>
            </button>
          ))}
        </div>
      </div>

      {sourceType === 'account_transfer' ? (
        <div className="f">
          <label className="fl" htmlFor="fund-src-acc">
            Dari rekening
          </label>
          <select
            id="fund-src-acc"
            className="in"
            value={sourceAccountId}
            onChange={(e) => setSourceAccountId(e.target.value)}
            required
          >
            {sourceAccounts.map((acc) => (
              <option key={acc.id} value={acc.id}>
                {acc.name} ({formatRupiah(acc.cachedBalance)})
              </option>
            ))}
          </select>
        </div>
      ) : null}

      <div className="f">
        <label className="fl" htmlFor="fund-date">
          Tanggal
        </label>
        <input
          id="fund-date"
          className="in"
          type="date"
          value={occurredOn}
          onChange={(e) => setOccurredOn(e.target.value)}
          required
        />
      </div>

      <div className="f">
        <label className="fl" htmlFor="fund-note">
          Alasan <span className="opt">(opsional)</span>
        </label>
        <input
          id="fund-note"
          className="in"
          type="text"
          placeholder="Mis. Ada keperluan tambahan minggu ini"
          value={note}
          onChange={(e) => setNote(e.target.value)}
          maxLength={500}
        />
      </div>

      <div className="card tint">
        <div className="kvs">
          <div className="kv">
            <span className="k">Pendanaan</span>
            <span className="v">{formatRupiah(item.fundedAmount + parsedAmount)}</span>
          </div>
          <div className="kv">
            <span className="k">Budget berjalan</span>
            <span className="v">Tetap {formatRupiah(item.currentBudget)}</span>
          </div>
        </div>
      </div>

      {error ? <p className="err">{error}</p> : null}

      <button type="submit" className="btn pri" disabled={saving}>
        {saving ? 'Menyimpan...' : 'Simpan tambahan dana'}
      </button>
    </form>
  )
}
