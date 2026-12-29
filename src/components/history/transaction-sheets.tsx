import { Link } from '@tanstack/react-router'
import { useState, type FormEvent } from 'react'
import { AccountPickerSheet, type PickerAccount } from '@/components/catat/account-picker-sheet'
import { Icon } from '@/components/icon'
import { useToast } from '@/components/providers/toast-provider'
import { BottomSheet } from '@/components/ui/bottom-sheet'
import { ProviderLogo } from '@/components/ui/provider-logo'
import { apiFetch, errorMessage } from '@/lib/api'
import { cx } from '@/lib/cx'
import { formatDateShort, formatDateTime, formatMonthLabel } from '@/lib/format-date'
import { ACCOUNT_CATEGORIES, type AccountCategory } from '@/lib/providers'
import { formatRupiah, formatRupiahInput, formatRupiahSigned, parseRupiah } from '@/shared/format'
import {
  freshOperationId,
  type BudgetPeriodStatus,
  type EventMutationResult,
  type HistoryEventView,
  type HistoryResponse,
} from '@/shared/phase3'

// ---------------------------------------------------------------------------
// Filter Sheet (filter.html)
// ---------------------------------------------------------------------------

export interface HistoryFilterState {
  month: string
  accountCategory: AccountCategory | ''
  accountId: string
  budgetItemId: string
  createdBy: string
}

interface FilterSheetProps {
  open: boolean
  value: HistoryFilterState
  accounts: PickerAccount[]
  items: HistoryResponse['items']
  members: HistoryResponse['members']
  periods: Array<{ id: string; month: string; status: BudgetPeriodStatus }>
  onApply: (next: HistoryFilterState) => void
  onReset: () => void
  onClose: () => void
}

export function FilterSheet(props: FilterSheetProps) {
  if (!props.open) {
    return (
      <BottomSheet open={false} onClose={props.onClose} title="Filter" testId="sheet-filter-transaksi">
        <div />
      </BottomSheet>
    )
  }
  return <FilterSheetBody {...props} />
}

function FilterSheetBody({
  open,
  value,
  accounts,
  items,
  members,
  periods,
  onApply,
  onReset,
  onClose,
}: FilterSheetProps) {
  const [draft, setDraft] = useState<HistoryFilterState>(value)
  const [accountPickerOpen, setAccountPickerOpen] = useState(false)

  const selectedAccount = accounts.find((a) => a.id === draft.accountId) ?? null
  const filteredAccounts = draft.accountCategory
    ? accounts.filter((a) => a.type === draft.accountCategory)
    : accounts

  return (
    <>
      <BottomSheet
        open={open}
        onClose={onClose}
        title="Filter"
        testId="sheet-filter-transaksi"
        actions={
          <>
            <button
              type="button"
              className="btn"
              data-testid="filter-apply"
              onClick={() => {
                onApply(draft)
                onClose()
              }}
            >
              Terapkan filter
            </button>
            <button
              type="button"
              className="btn ghost"
              data-testid="filter-reset"
              onClick={() => {
                onReset()
                onClose()
              }}
            >
              Hapus filter
            </button>
          </>
        }
      >
        <div className="f">
          <label className="fl" htmlFor="filter-month">
            Periode
          </label>
          <div className="in sel2">
            <select
              id="filter-month"
              className="grow"
              value={draft.month}
              onChange={(e) => setDraft((prev) => ({ ...prev, month: e.target.value }))}
              style={{ border: 0, background: 'transparent', font: 'inherit', color: 'inherit', outline: 'none', width: '100%' }}
            >
              <option value="">Semua periode</option>
              {periods.map((period) => (
                <option key={period.id} value={period.month}>
                  {formatMonthLabel(period.month)}
                </option>
              ))}
            </select>
          </div>
        </div>

        <div className="f" role="radiogroup" aria-label="Jenis rekening">
          <span className="fl">Jenis rekening</span>
          <div className="chips tchips">
            <button
              type="button"
              className={cx('chip', draft.accountCategory === '' && 'on')}
              onClick={() => setDraft((prev) => ({ ...prev, accountCategory: '', accountId: '' }))}
            >
              Semua
            </button>
            {ACCOUNT_CATEGORIES.map((category) => (
              <button
                key={category.id}
                type="button"
                className={cx('chip', draft.accountCategory === category.id && 'on')}
                onClick={() =>
                  setDraft((prev) => ({
                    ...prev,
                    accountCategory: category.id,
                    accountId:
                      prev.accountId &&
                      accounts.find((a) => a.id === prev.accountId)?.type !== category.id
                        ? ''
                        : prev.accountId,
                  }))
                }
              >
                {category.label}
              </button>
            ))}
          </div>
        </div>

        <div className="f">
          <span className="fl">Rekening</span>
          <button
            type="button"
            className={cx('in sel2', selectedAccount && 'haslg')}
            onClick={() => setAccountPickerOpen(true)}
          >
            {selectedAccount ? (
              <>
                <ProviderLogo
                  providerId={selectedAccount.providerId}
                  category={selectedAccount.type}
                  size="sm2"
                />
                <span className="grow" style={{ textAlign: 'left' }}>
                  {selectedAccount.name}
                </span>
              </>
            ) : (
              <>
                <Icon name="wallet" />
                <span className="grow" style={{ textAlign: 'left' }}>
                  Semua rekening
                </span>
              </>
            )}
            <Icon name="chevron-down" />
          </button>
        </div>

        <div className="f">
          <label className="fl" htmlFor="filter-item">
            Pos
          </label>
          <div className="in sel2">
            <select
              id="filter-item"
              className="grow"
              value={draft.budgetItemId}
              onChange={(e) => setDraft((prev) => ({ ...prev, budgetItemId: e.target.value }))}
              style={{ border: 0, background: 'transparent', font: 'inherit', color: 'inherit', outline: 'none', width: '100%' }}
            >
              <option value="">Semua pos</option>
              {items.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.name} ({formatMonthLabel(item.month)})
                </option>
              ))}
            </select>
          </div>
        </div>

        <div className="f" role="radiogroup" aria-label="Pencatat">
          <span className="fl">Pencatat</span>
          <div className="chips">
            <button
              type="button"
              className={cx('chip', draft.createdBy === '' && 'on')}
              onClick={() => setDraft((prev) => ({ ...prev, createdBy: '' }))}
            >
              Semua
            </button>
            {members.map((member) => (
              <button
                key={member.userId}
                type="button"
                className={cx('chip', draft.createdBy === member.userId && 'on')}
                onClick={() => setDraft((prev) => ({ ...prev, createdBy: member.userId }))}
              >
                {member.name}
              </button>
            ))}
          </div>
        </div>
      </BottomSheet>

      <AccountPickerSheet
        open={accountPickerOpen}
        title="Pilih rekening"
        accounts={filteredAccounts}
        selectedId={draft.accountId}
        allowAll
        onSelect={(id) => setDraft((prev) => ({ ...prev, accountId: id }))}
        onClose={() => setAccountPickerOpen(false)}
      />
    </>
  )
}

// ---------------------------------------------------------------------------
// Transaction Detail Sheet (trx-detail.html / trx-transfer.html)
// ---------------------------------------------------------------------------

const KIND_BADGE: Record<string, { label: string; tone: string; icon: string }> = {
  expense: { label: 'Pengeluaran', tone: 'r', icon: 'arrow-up-right' },
  income: { label: 'Pemasukan', tone: 'g', icon: 'arrow-down-left' },
  transfer: { label: 'Transfer', tone: 'i', icon: 'arrow-left-right' },
  refund: { label: 'Pengembalian', tone: '', icon: 'undo-2' },
  adjustment: { label: 'Penyesuaian', tone: 'w', icon: 'sliders-horizontal' },
  goal_allocation: { label: 'Alokasi tujuan', tone: 'w', icon: 'target' },
  goal_release: { label: 'Pelepasan tujuan', tone: '', icon: 'target' },
  goal_usage: { label: 'Pemakaian tujuan', tone: 'i', icon: 'target' },
}

interface TransactionDetailSheetProps {
  event: HistoryEventView | null
  accounts: PickerAccount[]
  onClose: () => void
  onEdit: (event: HistoryEventView) => void
  onDelete: (event: HistoryEventView) => void
}

export function TransactionDetailSheet({
  event,
  accounts,
  onClose,
  onEdit,
  onDelete,
}: TransactionDetailSheetProps) {
  if (!event) {
    return (
      <BottomSheet open={false} onClose={onClose} title="Detail transaksi">
        <div />
      </BottomSheet>
    )
  }

  const badge = KIND_BADGE[event.kind] ?? { label: event.kind, tone: '', icon: 'receipt' }
  const isTransfer = event.kind === 'transfer'
  const isVoid = event.status === 'void'
  const isScheduled = event.status === 'scheduled'
  const isPendingSync = event.id.startsWith('outbox:')

  const fromEntry = isTransfer ? event.entries.find((e) => e.delta < 0) : null
  const toEntry = isTransfer ? event.entries.find((e) => e.delta > 0) : null
  const primaryEntry = event.entries[0] ?? null

  const findAccount = (id: string | null | undefined) =>
    accounts.find((a) => a.id === id) ?? null

  const primaryAccount = findAccount(primaryEntry?.accountId)
  const fromAccount = findAccount(fromEntry?.accountId)
  const toAccount = findAccount(toEntry?.accountId)

  const signedDisplay = isTransfer
    ? formatRupiah(event.amount)
    : event.kind === 'expense'
      ? `−${formatRupiah(event.amount)}`
      : `+${formatRupiah(event.amount)}`

  return (
    <BottomSheet
      open={Boolean(event)}
      onClose={onClose}
      title={isTransfer ? 'Detail transfer' : 'Detail transaksi'}
      testId="sheet-trx-detail"
      actions={
        !isVoid && !isPendingSync && (event.deletable || event.editable) ? (
          <div style={{ display: 'flex', gap: 10 }}>
            {event.deletable ? (
              <button
                type="button"
                className="btn danger2"
                data-testid="trx-detail-delete"
                onClick={() => onDelete(event)}
              >
                <Icon name="trash-2" />
                <span>{isTransfer ? 'Hapus transfer' : 'Hapus'}</span>
              </button>
            ) : null}
            {event.editable && !isTransfer ? (
              <button
                type="button"
                className="btn"
                data-testid="trx-detail-edit"
                onClick={() => onEdit(event)}
              >
                <Icon name="pencil" />
                <span>Ubah</span>
              </button>
            ) : null}
          </div>
        ) : (
          <button type="button" className="btn sec2" onClick={onClose}>
            Tutup
          </button>
        )
      }
    >
      <div className="card">
        <div className="wrap">
          <span className={cx('bdg', badge.tone)}>
            <Icon name={badge.icon} size="xs" />
            <span>{badge.label}</span>
          </span>
          {isPendingSync ? (
            <span className="bdg w">
              <Icon name="clock" size="xs" />
              <span>Menunggu sinkronisasi</span>
            </span>
          ) : isVoid ? (
            <span className="bdg r">Dibatalkan</span>
          ) : isScheduled ? (
            <span className="bdg w">Terjadwal</span>
          ) : (
            <span className="bdg g">
              <Icon name="cloud-check" size="xs" />
              <span>Tersinkron</span>
            </span>
          )}
        </div>
        <div className="big num">{signedDisplay}</div>
        <p className="muted">
          {isTransfer ? 'Satu peristiwa dengan dua sisi.' : event.description}
        </p>
      </div>

      {isTransfer ? (
        <div className="card">
          <div className="kvs">
            <div className="kv mid2">
              <span className="k">Dari</span>
              <span className="v t lv">
                {fromAccount ? (
                  <ProviderLogo
                    providerId={fromAccount.providerId}
                    category={fromAccount.type}
                    size="xs2"
                  />
                ) : null}
                <span>{fromEntry?.accountName ?? 'Rekening asal'}</span>
              </span>
            </div>
            <div className="kv">
              <span className="k">Keluar</span>
              <span className="v">{formatRupiahSigned(fromEntry?.delta ?? -event.amount)}</span>
            </div>
            <div className="kv mid2">
              <span className="k">Ke</span>
              <span className="v t lv">
                {toAccount ? (
                  <ProviderLogo
                    providerId={toAccount.providerId}
                    category={toAccount.type}
                    size="xs2"
                  />
                ) : null}
                <span>{toEntry?.accountName ?? 'Rekening tujuan'}</span>
              </span>
            </div>
            <div className="kv">
              <span className="k">Masuk</span>
              <span className="v">{formatRupiahSigned(toEntry?.delta ?? event.amount)}</span>
            </div>
          </div>
          <hr className="sep" />
          <div className="kvs">
            <div className="kv">
              <span className="k">Dampak ke total aset</span>
              <span className="v">Rp0</span>
            </div>
            <div className="kv">
              <span className="k">Dampak ke belanja</span>
              <span className="v">Rp0</span>
            </div>
          </div>
        </div>
      ) : null}

      <div className="card">
        <div className="kvs">
          {!isTransfer && event.budgetItemName ? (
            <div className="kv">
              <span className="k">Pos budget</span>
              <span className="v t">{event.budgetItemName}</span>
            </div>
          ) : null}
          {!isTransfer && primaryEntry ? (
            <div className="kv mid2">
              <span className="k">Rekening</span>
              <span className="v t lv">
                {primaryAccount ? (
                  <ProviderLogo
                    providerId={primaryAccount.providerId}
                    category={primaryAccount.type}
                    size="xs2"
                  />
                ) : null}
                <span>{primaryEntry.accountName}</span>
              </span>
            </div>
          ) : null}
          <div className="kv">
            <span className="k">Tanggal</span>
            <span className="v t">{formatDateShort(event.occurredOn)}</span>
          </div>
          {event.periodMonth ? (
            <div className="kv">
              <span className="k">Periode</span>
              <span className="v t">{formatMonthLabel(event.periodMonth)}</span>
            </div>
          ) : null}
          <div className="kv">
            <span className="k">Dicatat oleh</span>
            <span className="v t">
              {event.createdByName} · {formatDateTime(event.createdAt)}
            </span>
          </div>
        </div>
      </div>

      {!isTransfer && !isVoid && !isPendingSync ? (
        <div className="card flush">
          {event.kind === 'expense' ? (
            <Link
              className="row"
              to="/catat"
              search={{ kind: 'refund', refundOf: event.id }}
              onClick={onClose}
            >
              <span className="tile">
                <Icon name="undo-2" />
              </span>
              <div className="grow">
                <div className="rt">Catat pengembalian belanja</div>
              </div>
              <Icon name="chevron-right" size="s" className="chev" />
            </Link>
          ) : null}
          {event.budgetItemId ? (
            <Link className="row" to="/budget" onClick={onClose}>
              <span className="tile">
                <Icon name="chart-pie" />
              </span>
              <div className="grow">
                <div className="rt">Lihat pos {event.budgetItemName}</div>
              </div>
              <Icon name="chevron-right" size="s" className="chev" />
            </Link>
          ) : null}
          <Link
            className="row"
            to="/riwayat"
            search={{ tab: 'audit', entityType: 'financial_event', entityId: event.id }}
            onClick={onClose}
          >
            <span className="tile">
              <Icon name="history" />
            </span>
            <div className="grow">
              <div className="rt">Riwayat perubahan</div>
            </div>
            <Icon name="chevron-right" size="s" className="chev" />
          </Link>
        </div>
      ) : null}
    </BottomSheet>
  )
}

// ---------------------------------------------------------------------------
// Edit Transaction Sheet (trx-ubah.html / trx-ubah-tutup.html)
// ---------------------------------------------------------------------------

interface EditTransactionSheetProps {
  event: HistoryEventView | null
  periods: Array<{ id: string; month: string; status: BudgetPeriodStatus }>
  onClose: () => void
  onSaved: () => void
}

export function EditTransactionSheet({
  event,
  periods,
  onClose,
  onSaved,
}: EditTransactionSheetProps) {
  if (!event) {
    return (
      <BottomSheet open={false} onClose={onClose} title="Ubah transaksi">
        <div />
      </BottomSheet>
    )
  }
  return (
    <EditTransactionSheetBody
      key={`${event.id}-${event.revision}`}
      event={event}
      periods={periods}
      onClose={onClose}
      onSaved={onSaved}
    />
  )
}

function EditTransactionSheetBody({
  event,
  periods,
  onClose,
  onSaved,
}: {
  event: HistoryEventView
  periods: Array<{ id: string; month: string; status: BudgetPeriodStatus }>
  onClose: () => void
  onSaved: () => void
}) {
  const { show } = useToast()
  const [amountInput, setAmountInput] = useState(() => formatRupiahInput(String(event.amount)))
  const [occurredOn, setOccurredOn] = useState(event.occurredOn)
  const [description, setDescription] = useState(event.description)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const parsedAmount = parseRupiah(amountInput)
  const originalMonth = event.occurredOn.slice(0, 7)
  const targetMonth = occurredOn.slice(0, 7)
  const isCrossMonth = targetMonth !== originalMonth
  const targetPeriod = periods.find((p) => p.month === targetMonth)
  const isTargetClosed = targetPeriod?.status === 'closed'

  async function handleSubmit(e: FormEvent) {
    e.preventDefault()
    if (!event) return
    if (parsedAmount === null || parsedAmount <= 0) {
      setError('Nominal harus lebih dari Rp0.')
      return
    }
    if (isTargetClosed) {
      setError(`Bulan ${formatMonthLabel(targetMonth)} sudah ditutup.`)
      return
    }
    setBusy(true)
    setError(null)
    try {
      await apiFetch<EventMutationResult>(`/api/events/${event.id}`, {
        method: 'PATCH',
        body: {
          baseRevision: event.revision,
          amount: parsedAmount,
          occurredOn,
          description: description.trim() || event.description,
          operationId: freshOperationId(),
        },
      })
      show('Transaksi diperbarui', 'check')
      onSaved()
      onClose()
    } catch (err) {
      setError(errorMessage(err))
    } finally {
      setBusy(false)
    }
  }

  return (
    <BottomSheet
      open={Boolean(event)}
      onClose={onClose}
      title="Ubah transaksi"
      testId="sheet-trx-edit"
    >
      <form onSubmit={handleSubmit} className="col">
        {isCrossMonth && isTargetClosed ? (
          <div className="ban r" role="alert">
            <Icon name="lock" />
            <div className="grow">
              <b>{formatMonthLabel(targetMonth)} sudah ditutup</b>
              <p>Transaksi tidak bisa dipindahkan ke bulan yang berstatus ditutup.</p>
            </div>
          </div>
        ) : isCrossMonth ? (
          <div className="ban w" role="status">
            <Icon name="triangle-alert" />
            <div className="grow">
              <b>Perubahan tanggal lintas bulan</b>
              <p>Perubahan tanggal ini memindahkan transaksi antar-bulan. Periksa dampaknya.</p>
            </div>
          </div>
        ) : null}

        {error ? (
          <div className="ban r" role="alert">
            <Icon name="triangle-alert" />
            <div className="grow">
              <b>Gagal menyimpan</b>
              <p>{error}</p>
            </div>
          </div>
        ) : null}

        <div className="f">
          <label className="fl" htmlFor="edit-trx-amount">
            Nominal
          </label>
          <div className="in amt num">
            <span className="cur">Rp</span>
            <input
              id="edit-trx-amount"
              type="text"
              inputMode="numeric"
              value={amountInput}
              onChange={(e) => setAmountInput(formatRupiahInput(e.target.value))}
            />
          </div>
        </div>

        <div className="f">
          <label className="fl" htmlFor="edit-trx-date">
            Tanggal baru
          </label>
          <div className="in">
            <Icon name="calendar" />
            <input
              id="edit-trx-date"
              type="date"
              value={occurredOn}
              onChange={(e) => setOccurredOn(e.target.value)}
            />
          </div>
          <p className="hint">Semula {formatDateShort(event.occurredOn)}.</p>
        </div>

        <div className="f">
          <label className="fl" htmlFor="edit-trx-desc">
            Catatan
          </label>
          <div className="in">
            <input
              id="edit-trx-desc"
              type="text"
              value={description}
              onChange={(e) => setDescription(e.target.value)}
            />
          </div>
        </div>

        {isCrossMonth && !isTargetClosed && parsedAmount ? (
          <div className="card tint">
            <h3>Dampak di kedua bulan</h3>
            <p className="b">{formatMonthLabel(originalMonth)}</p>
            <div className="kvs">
              <div className="kv">
                <span className="k">{event.budgetItemName ?? 'Realisasi'}</span>
                <span className="v">−{formatRupiah(event.amount)}</span>
              </div>
            </div>
            <hr className="sep" />
            <p className="b">{formatMonthLabel(targetMonth)}</p>
            <div className="kvs">
              <div className="kv">
                <span className="k">{event.budgetItemName ?? 'Realisasi'}</span>
                <span className="v">+{formatRupiah(parsedAmount)}</span>
              </div>
            </div>
          </div>
        ) : null}

        <div className="acts">
          <button
            type="submit"
            className="btn"
            disabled={busy || isTargetClosed}
            data-testid="trx-edit-submit"
          >
            {busy ? 'Menyimpan...' : 'Simpan perubahan'}
          </button>
          <button type="button" className="btn sec2" onClick={onClose}>
            Batal
          </button>
        </div>
      </form>
    </BottomSheet>
  )
}

// ---------------------------------------------------------------------------
// Delete Transaction Sheet (trx-hapus.html)
// ---------------------------------------------------------------------------

interface DeleteTransactionSheetProps {
  event: HistoryEventView | null
  onClose: () => void
  onDeleted: () => void
}

export function DeleteTransactionSheet({
  event,
  onClose,
  onDeleted,
}: DeleteTransactionSheetProps) {
  const { show } = useToast()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  async function handleConfirm() {
    if (!event) return
    setBusy(true)
    setError(null)
    try {
      await apiFetch<EventMutationResult>(`/api/events/${event.id}`, {
        method: 'DELETE',
        body: {
          baseRevision: event.revision,
          operationId: freshOperationId(),
        },
      })
      show('Transaksi dihapus', 'check')
      onDeleted()
      onClose()
    } catch (err) {
      setError(errorMessage(err))
    } finally {
      setBusy(false)
    }
  }

  return (
    <BottomSheet
      open={Boolean(event)}
      onClose={onClose}
      title="Hapus transaksi ini?"
      testId="sheet-trx-delete"
      actions={
        <>
          <button
            type="button"
            className="btn danger"
            disabled={busy}
            data-testid="trx-delete-confirm"
            onClick={handleConfirm}
          >
            {busy ? 'Menghapus...' : 'Hapus transaksi'}
          </button>
          <button type="button" className="btn sec2" onClick={onClose}>
            Batal
          </button>
        </>
      }
    >
      {event ? (
        <p className="muted">
          {event.description} {formatRupiah(event.amount)} akan dihapus. Jejaknya tetap ada di
          riwayat perubahan.
        </p>
      ) : null}

      {error ? (
        <div className="ban r" role="alert">
          <Icon name="triangle-alert" />
          <div className="grow">
            <b>Gagal menghapus</b>
            <p>{error}</p>
          </div>
        </div>
      ) : null}
    </BottomSheet>
  )
}
