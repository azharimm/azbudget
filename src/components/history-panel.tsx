import { useRouterState } from '@tanstack/react-router'
import { useCallback, useEffect, useState, type FormEvent } from 'react'
import { AuditTrailPanel, EntityAuditModal } from '@/components/audit-panel'
import { Icon } from '@/components/icon'
import { Modal } from '@/components/ui/modal'
import { useSession } from '@/components/providers/session-provider'
import { useSync } from '@/components/providers/sync-provider'
import { useToast } from '@/components/providers/toast-provider'
import {
  EVENT_KIND_ICON,
  EVENT_KIND_LABEL,
  EVENT_STATUS_LABEL,
} from '@/components/phase3-labels'
import { apiFetch, ApiClientError, errorMessage } from '@/lib/api'
import { formatDateShort } from '@/lib/format-date'
import { applyOutboxToHistory } from '@/lib/provisional'
import { formatRupiah, formatRupiahSigned, parseRupiah } from '@/shared/format'
import {
  freshOperationId,
  type EventMutationResult,
  type HistoryEventView,
  type HistoryResponse,
} from '@/shared/phase3'

type HistoryModal =
  | { kind: 'edit'; event: HistoryEventView }
  | { kind: 'delete'; event: HistoryEventView }
  | { kind: 'audit'; event: HistoryEventView }
  | null

export function RiwayatPage() {
  const searchStr = useRouterState({ select: (state) => state.location.searchStr })
  const [initialParams] = useState(() => {
    const params = new URLSearchParams(searchStr)
    return {
      itemId: params.get('item'),
      tab: params.get('tab') === 'audit' ? ('audit' as const) : ('transactions' as const),
      entityType: params.get('entityType'),
      entityId: params.get('entityId'),
    }
  })
  const [tab, setTab] = useState<'transactions' | 'audit'>(initialParams.tab)

  return (
    <div data-testid="riwayat-page">
      <div className="topbar">
        <div>
          <h1>Riwayat &amp; Jejak Perubahan</h1>
          <p className="topbar-sub">
            Lihat seluruh transaksi keluarga dan telusuri siapa mengubah apa, kapan, nilai sebelum/sesudah,
            serta alasannya.
          </p>
        </div>
        <div className="topbar-acts">
          <a className="btn primary" href="/catat">
            <Icon name="plus" />
            Catat transaksi
          </a>
        </div>
      </div>

      <div className="pills" style={{ marginBottom: 'var(--s4)' }} data-testid="riwayat-tabs">
        <button
          type="button"
          className="pill"
          aria-pressed={tab === 'transactions'}
          data-testid="riwayat-tab-transactions"
          onClick={() => setTab('transactions')}
        >
          <Icon name="receipt" size="sm" />
          Transaksi keluarga
        </button>
        <button
          type="button"
          className="pill"
          aria-pressed={tab === 'audit'}
          data-testid="riwayat-tab-audit"
          onClick={() => setTab('audit')}
        >
          <Icon name="history" size="sm" />
          Riwayat perubahan (Audit)
        </button>
      </div>

      {tab === 'transactions' ? (
        <HistoryPanel title="Semua transaksi keluarga" initialItemId={initialParams.itemId} />
      ) : (
        <AuditTrailPanel
          initialEntityType={initialParams.entityType}
          initialEntityId={initialParams.entityId}
        />
      )}
    </div>
  )
}

interface HistoryPanelProps {
  title?: string
  compact?: boolean
  initialItemId?: string | null
  initialMonth?: string | null
  onChanged?: () => void
}

export function HistoryPanel({
  title,
  compact = false,
  initialItemId = null,
  initialMonth = null,
  onChanged,
}: HistoryPanelProps) {
  const { show } = useToast()
  const { me } = useSession()
  const {
    isOnline,
    outbox,
    saveSnapshot,
    loadSnapshot,
    snapshotsTick,
    markOfflineFromNetworkError,
  } = useSync()
  const [search, setSearch] = useState('')
  const [month, setMonth] = useState(initialMonth ?? '')
  const [accountId, setAccountId] = useState('')
  const [budgetItemId, setBudgetItemId] = useState(initialItemId ?? '')
  const [createdBy, setCreatedBy] = useState('')
  const [kind, setKind] = useState('')
  const [status, setStatus] = useState('')
  const [data, setData] = useState<HistoryResponse | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [tick, setTick] = useState(0)
  const [modal, setModal] = useState<HistoryModal>(null)

  const refresh = useCallback(() => setTick((value) => value + 1), [])

  useEffect(() => {
    let active = true
    const params = new URLSearchParams()
    if (search.trim()) params.set('search', search.trim())
    if (month) params.set('month', month)
    if (accountId) params.set('accountId', accountId)
    if (budgetItemId) params.set('budgetItemId', budgetItemId)
    if (createdBy) params.set('createdBy', createdBy)
    if (!compact) {
      if (kind) params.set('kind', kind)
      if (status) params.set('status', status)
    }
    params.set('limit', compact ? '6' : '200')
    const hasFilter = Boolean(search.trim() || month || accountId || budgetItemId || createdBy || kind || status)
    apiFetch<HistoryResponse>(`/api/history?${params.toString()}`)
      .then((response) => {
        if (!active) return
        setData(response)
        if (!hasFilter && !compact) {
          void saveSnapshot('history', response)
        }
        setError(null)
        setLoading(false)
      })
      .catch(async (err: unknown) => {
        if (!active) return
        if (!(err instanceof ApiClientError)) {
          markOfflineFromNetworkError()
          const cached = await loadSnapshot('history')
          if (cached && active) {
            setData(cached.data)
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
  }, [
    search,
    month,
    accountId,
    budgetItemId,
    createdBy,
    kind,
    status,
    compact,
    tick,
    snapshotsTick,
    saveSnapshot,
    loadSnapshot,
    markOfflineFromNetworkError,
  ])

  function handleChanged(message: string) {
    show(message, 'circle-check')
    setModal(null)
    refresh()
    onChanged?.()
  }

  function resetFilters() {
    setSearch('')
    setMonth('')
    setAccountId('')
    setBudgetItemId('')
    setCreatedBy('')
    setKind('')
    setStatus('')
  }

  const mergedData = data
    ? applyOutboxToHistory(data, outbox, me?.user.id ?? 'local', me?.user.name ?? 'Anda')
    : null
  const events = mergedData?.events ?? []

  return (
    <section className="card pad stack" data-testid="history-panel">
      <div className="sec-head" style={{ marginBottom: 0 }}>
        <div>
          <h2>{title ?? 'Riwayat transaksi'}</h2>
          <small className="muted">
            {data ? `${data.total} transaksi` : 'Memuat riwayat...'}
            {data?.filters.month ? ` · ${data.filters.month}` : ''}
          </small>
        </div>
        {compact ? (
          <a className="btn ghost" href="/riwayat">
            <Icon name="history" />
            Buka Riwayat lengkap
          </a>
        ) : (
          <button type="button" className="btn ghost" onClick={resetFilters} data-testid="history-reset">
            <Icon name="refresh-cw" />
            Reset filter
          </button>
        )}
      </div>

      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
        <input
          className="input"
          style={{ flex: '1 1 180px', minWidth: 160 }}
          placeholder="Cari keterangan, pos, atau rekening..."
          aria-label="Cari riwayat"
          value={search}
          data-testid="history-search"
          onChange={(event) => setSearch(event.target.value)}
        />
        <select
          className="input"
          style={{ width: 'auto' }}
          aria-label="Filter pencatat"
          value={createdBy}
          data-testid="history-recorder"
          onChange={(event) => setCreatedBy(event.target.value)}
        >
          <option value="">Semua pencatat</option>
          {(data?.members ?? []).map((member) => (
            <option key={member.userId} value={member.userId}>
              {member.name}
            </option>
          ))}
        </select>
      </div>

      {!compact ? (
        <div className="form-grid">
          <div className="field">
            <label htmlFor="history-month">Periode</label>
            <select
              id="history-month"
              className="input"
              value={month}
              data-testid="history-month"
              onChange={(event) => setMonth(event.target.value)}
            >
              <option value="">Semua periode</option>
              {(data?.periods ?? []).map((period) => (
                <option key={period.id} value={period.month}>
                  {period.month} ({period.status === 'closed' ? 'ditutup' : 'aktif'})
                </option>
              ))}
            </select>
          </div>
          <div className="field">
            <label htmlFor="history-account">Rekening</label>
            <select
              id="history-account"
              className="input"
              value={accountId}
              data-testid="history-account"
              onChange={(event) => setAccountId(event.target.value)}
            >
              <option value="">Semua rekening</option>
              {(data?.accounts ?? []).map((account) => (
                <option key={account.id} value={account.id}>
                  {account.name}
                </option>
              ))}
            </select>
          </div>
          <div className="field">
            <label htmlFor="history-item">Pos budget</label>
            <select
              id="history-item"
              className="input"
              value={budgetItemId}
              data-testid="history-item"
              onChange={(event) => setBudgetItemId(event.target.value)}
            >
              <option value="">Semua pos</option>
              {(data?.items ?? []).map((item) => (
                <option key={item.id} value={item.id}>
                  {item.name} ({item.month})
                </option>
              ))}
            </select>
          </div>
          <div className="field">
            <label htmlFor="history-kind">Jenis transaksi</label>
            <select
              id="history-kind"
              className="input"
              value={kind}
              data-testid="history-kind"
              onChange={(event) => setKind(event.target.value)}
            >
              <option value="">Semua jenis</option>
              <option value="income">Pemasukan</option>
              <option value="expense">Pengeluaran</option>
              <option value="transfer">Transfer</option>
              <option value="refund">Pengembalian</option>
              <option value="adjustment">Koreksi</option>
            </select>
          </div>
          <div className="field">
            <label htmlFor="history-status">Status</label>
            <select
              id="history-status"
              className="input"
              value={status}
              data-testid="history-status"
              onChange={(event) => setStatus(event.target.value)}
            >
              <option value="">Semua status</option>
              <option value="posted">Tercatat</option>
              <option value="scheduled">Terjadwal</option>
              <option value="void">Dibatalkan</option>
            </select>
          </div>
        </div>
      ) : null}

      {error ? (
        <div className="banner danger" role="alert">
          <Icon name="alert-circle" />
          <div>{error}</div>
          <div className="acts">
            <button type="button" className="btn" onClick={refresh}>
              <Icon name="refresh-cw" />
              Coba lagi
            </button>
          </div>
        </div>
      ) : null}

      {loading && !data ? (
        <div className="stack-sm">
          <div className="sk" style={{ height: 44 }} />
          <div className="sk" style={{ height: 44 }} />
          <p className="muted">Memuat riwayat transaksi...</p>
        </div>
      ) : events.length === 0 ? (
        <p className="muted" data-testid="history-empty">
          Belum ada transaksi yang cocok dengan filter ini.
        </p>
      ) : (
        <div className="rows" data-testid="history-rows">
          {events.map((event) => (
            <HistoryRow
              key={event.id}
              event={event}
              isOnline={isOnline}
              onEdit={() => setModal({ kind: 'edit', event })}
              onDelete={() => setModal({ kind: 'delete', event })}
              onAudit={() => setModal({ kind: 'audit', event })}
            />
          ))}
        </div>
      )}

      {modal?.kind === 'edit' && data ? (
        <EditEventModal
          event={modal.event}
          accounts={data.accounts}
          items={data.items}
          onClose={() => setModal(null)}
          onSaved={() => handleChanged('Transaksi diperbarui')}
        />
      ) : null}

      {modal?.kind === 'delete' ? (
        <DeleteEventModal
          event={modal.event}
          onClose={() => setModal(null)}
          onSaved={() => handleChanged('Transaksi dibatalkan dan saldo dikembalikan')}
        />
      ) : null}

      {modal?.kind === 'audit' ? (
        <EntityAuditModal
          entityType="financial_event"
          entityId={modal.event.id}
          title={modal.event.description.trim() || EVENT_KIND_LABEL[modal.event.kind] || modal.event.kind}
          onClose={() => setModal(null)}
        />
      ) : null}
    </section>
  )
}

function eventDisplayAmount(event: HistoryEventView): number {
  if (event.kind === 'transfer') return event.amount
  if (event.kind === 'expense') return -event.amount
  if (event.kind === 'adjustment') {
    return event.entries.reduce((sum, entry) => sum + entry.delta, 0)
  }
  return event.amount
}

function HistoryRow({
  event,
  isOnline,
  onEdit,
  onDelete,
  onAudit,
}: {
  event: HistoryEventView
  isOnline: boolean
  onEdit: () => void
  onDelete: () => void
  onAudit: () => void
}) {
  const isPending = event.id.startsWith('pending:')
  const amount = eventDisplayAmount(event)
  const voided = event.status === 'void'
  const thumbStyle = isPending
    ? { background: 'var(--warn-soft)', color: 'var(--warn)' }
    : voided
      ? { background: 'var(--rail)', color: 'var(--ink-mute)' }
      : event.status === 'scheduled'
        ? { background: 'var(--warn-soft)', color: 'var(--warn)' }
        : event.kind === 'transfer'
          ? { background: 'var(--info-soft)', color: 'var(--info)' }
          : event.kind === 'income' || event.kind === 'refund'
            ? { background: 'var(--ok-soft)', color: 'var(--ok)' }
            : undefined

  const title =
    event.description.trim() ||
    `${EVENT_KIND_LABEL[event.kind] ?? event.kind}${event.budgetItemName ? ` · ${event.budgetItemName}` : ''}`
  const entryText = event.entries
    .map((entry) => `${entry.accountName || 'Rekening'} ${formatRupiahSigned(entry.delta)}`)
    .join(' · ')
  const metaParts = [
    event.budgetItemName ? `Pos: ${event.budgetItemName}` : null,
    entryText || null,
    formatDateShort(event.occurredOn),
    `Oleh ${event.createdByName}`,
    event.periodMonth,
    event.refundOfDescription ? `Refund dari: ${event.refundOfDescription}` : null,
  ].filter((part): part is string => Boolean(part))

  return (
    <div className="row" data-testid="history-row" data-event-id={event.id} data-event-kind={event.kind}>
      <div className="thumb" style={thumbStyle}>
        <Icon name={isPending ? 'clock' : (EVENT_KIND_ICON[event.kind] ?? 'receipt')} />
      </div>
      <div style={{ minWidth: 0 }}>
        <b title={title}>{title}</b>
        <small>{metaParts.join(' · ')}</small>
      </div>
      <span className={`num ${voided ? 'muted' : amount < 0 ? 'neg' : amount > 0 ? 'pos' : ''}`}>
        {formatRupiahSigned(amount)}
      </span>
      <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
        <span
          className={
            isPending
              ? 'badge warn'
              : event.status === 'posted'
                ? 'badge ok'
                : event.status === 'scheduled'
                  ? 'badge warn'
                  : 'badge danger'
          }
        >
          {isPending ? 'Menunggu sinkronisasi' : (EVENT_STATUS_LABEL[event.status] ?? event.status)}
        </span>
        {event.editable && isOnline ? (
          <button
            type="button"
            className="btn ghost"
            style={{ minHeight: 32, padding: '0 10px' }}
            data-testid="history-edit"
            onClick={onEdit}
          >
            <Icon name="edit-3" size="sm" />
            Ubah
          </button>
        ) : null}
        {event.deletable && isOnline ? (
          <button
            type="button"
            className="btn ghost"
            style={{ minHeight: 32, padding: '0 10px' }}
            data-testid="history-delete"
            onClick={onDelete}
          >
            <Icon name="trash-2" size="sm" />
            Hapus
          </button>
        ) : null}
        <button
          type="button"
          className="btn ghost"
          style={{ minHeight: 32, padding: '0 10px' }}
          data-testid="history-audit"
          onClick={onAudit}
        >
          <Icon name="history" size="sm" />
          Jejak
        </button>
      </div>
    </div>
  )
}

function EditEventModal({
  event,
  accounts,
  items,
  onClose,
  onSaved,
}: {
  event: HistoryEventView
  accounts: HistoryResponse['accounts']
  items: HistoryResponse['items']
  onClose: () => void
  onSaved: () => void
}) {
  const activeAccounts = accounts.filter((account) => account.status === 'active')
  const firstEntry = event.entries[0]
  const secondEntry = event.entries[1]
  const isTransfer = event.kind === 'transfer'
  const isAdjustment = event.kind === 'adjustment'
  const usesBudgetItem = event.kind === 'expense' || event.kind === 'refund'

  const [amount, setAmount] = useState(String(event.amount))
  const [occurredOn, setOccurredOn] = useState(event.occurredOn)
  const [accountId, setAccountId] = useState(firstEntry?.accountId ?? '')
  const [fromAccountId, setFromAccountId] = useState(
    event.entries.find((entry) => entry.delta < 0)?.accountId ?? firstEntry?.accountId ?? '',
  )
  const [toAccountId, setToAccountId] = useState(
    event.entries.find((entry) => entry.delta > 0)?.accountId ?? secondEntry?.accountId ?? '',
  )
  const [budgetItemId, setBudgetItemId] = useState(event.budgetItemId ?? '')
  const [description, setDescription] = useState(event.description)
  const [note, setNote] = useState(event.note ?? '')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [operationId, setOperationId] = useState(() => freshOperationId())

  const itemOptions = items.filter((item) => !event.periodMonth || item.month === event.periodMonth)

  async function submit(formEvent: FormEvent<HTMLFormElement>) {
    formEvent.preventDefault()
    setError(null)
    const parsed = parseRupiah(amount)
    if (parsed === null || parsed < 1) {
      setError('Nominal harus berupa Rupiah bulat lebih dari 0.')
      return
    }
    if (!occurredOn) {
      setError('Tanggal transaksi wajib diisi.')
      return
    }
    if (isTransfer) {
      if (!fromAccountId || !toAccountId) {
        setError('Rekening asal dan tujuan wajib dipilih.')
        return
      }
      if (fromAccountId === toAccountId) {
        setError('Rekening asal dan tujuan harus berbeda.')
        return
      }
    } else if (!accountId) {
      setError('Rekening wajib dipilih.')
      return
    }
    if (usesBudgetItem && !budgetItemId) {
      setError('Pos budget wajib dipilih untuk pengeluaran atau pengembalian.')
      return
    }
    setBusy(true)
    try {
      const body: Record<string, unknown> = {
        baseRevision: event.revision,
        occurredOn,
        amount: parsed,
        description: description.trim(),
        note: note.trim() || null,
        operationId,
      }
      if (isTransfer) {
        body.fromAccountId = fromAccountId
        body.toAccountId = toAccountId
      } else {
        body.accountId = accountId
        body.budgetItemId = usesBudgetItem ? budgetItemId : null
      }
      await apiFetch<EventMutationResult>(`/api/events/${event.id}`, { method: 'PATCH', body })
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
      title={`Ubah ${(EVENT_KIND_LABEL[event.kind] ?? event.kind).toLowerCase()}`}
      actions={
        <>
          <button type="button" className="btn ghost" onClick={onClose}>
            Batal
          </button>
          <button
            type="submit"
            form="edit-event-form"
            className="btn primary"
            disabled={busy}
            data-testid="edit-event-save"
          >
            <Icon name="check" />
            {busy ? 'Menyimpan...' : 'Simpan perubahan'}
          </button>
        </>
      }
    >
      <form
        id="edit-event-form"
        className="stack-sm"
        data-testid="edit-event-modal"
        onSubmit={(formEvent) => void submit(formEvent)}
      >
        <div className="form-grid">
          <div className="field">
            <label htmlFor="edit-event-amount">Nominal (Rp)</label>
            <input
              id="edit-event-amount"
              className="input mono"
              inputMode="numeric"
              value={amount}
              data-testid="edit-event-amount"
              onChange={(changeEvent) => {
                setAmount(changeEvent.target.value)
                setOperationId(freshOperationId())
              }}
            />
          </div>
          <div className="field">
            <label htmlFor="edit-event-date">Tanggal transaksi</label>
            <input
              id="edit-event-date"
              className="input mono"
              type="date"
              value={occurredOn}
              data-testid="edit-event-date"
              onChange={(changeEvent) => {
                setOccurredOn(changeEvent.target.value)
                setOperationId(freshOperationId())
              }}
            />
          </div>
          {isTransfer ? (
            <>
              <div className="field">
                <label htmlFor="edit-event-from">Dari rekening</label>
                <select
                  id="edit-event-from"
                  className="input"
                  value={fromAccountId}
                  data-testid="edit-event-from"
                  onChange={(changeEvent) => {
                    setFromAccountId(changeEvent.target.value)
                    setOperationId(freshOperationId())
                  }}
                >
                  <option value="">Pilih rekening</option>
                  {activeAccounts.map((account) => (
                    <option key={account.id} value={account.id}>
                      {account.name}
                    </option>
                  ))}
                </select>
              </div>
              <div className="field">
                <label htmlFor="edit-event-to">Ke rekening</label>
                <select
                  id="edit-event-to"
                  className="input"
                  value={toAccountId}
                  data-testid="edit-event-to"
                  onChange={(changeEvent) => {
                    setToAccountId(changeEvent.target.value)
                    setOperationId(freshOperationId())
                  }}
                >
                  <option value="">Pilih rekening</option>
                  {activeAccounts.map((account) => (
                    <option key={account.id} value={account.id}>
                      {account.name}
                    </option>
                  ))}
                </select>
              </div>
            </>
          ) : (
            <div className="field">
              <label htmlFor="edit-event-account">Rekening</label>
              <select
                id="edit-event-account"
                className="input"
                value={accountId}
                data-testid="edit-event-account"
                onChange={(changeEvent) => {
                  setAccountId(changeEvent.target.value)
                  setOperationId(freshOperationId())
                }}
              >
                <option value="">Pilih rekening</option>
                {activeAccounts.map((account) => (
                  <option key={account.id} value={account.id}>
                    {account.name}
                  </option>
                ))}
              </select>
            </div>
          )}
          {usesBudgetItem ? (
            <div className="field">
              <label htmlFor="edit-event-item">Pos budget</label>
              <select
                id="edit-event-item"
                className="input"
                value={budgetItemId}
                data-testid="edit-event-item"
                onChange={(changeEvent) => {
                  setBudgetItemId(changeEvent.target.value)
                  setOperationId(freshOperationId())
                }}
              >
                <option value="">Pilih pos</option>
                {itemOptions.map((item) => (
                  <option key={item.id} value={item.id}>
                    {item.name} ({item.month})
                  </option>
                ))}
              </select>
            </div>
          ) : null}
        </div>
        {isAdjustment ? (
          <small className="hint">
            Arah koreksi mengikuti transaksi awal; masukkan nominal tanpa tanda minus.
          </small>
        ) : null}
        <div className="field">
          <label htmlFor="edit-event-description">Keterangan</label>
          <input
            id="edit-event-description"
            className="input"
            value={description}
            maxLength={200}
            data-testid="edit-event-description"
            onChange={(changeEvent) => {
              setDescription(changeEvent.target.value)
              setOperationId(freshOperationId())
            }}
          />
        </div>
        <div className="field">
          <label htmlFor="edit-event-note">Catatan (opsional)</label>
          <input
            id="edit-event-note"
            className="input"
            value={note}
            maxLength={500}
            data-testid="edit-event-note"
            onChange={(changeEvent) => {
              setNote(changeEvent.target.value)
              setOperationId(freshOperationId())
            }}
          />
        </div>
        <div className="banner info" style={{ padding: '10px 12px' }}>
          <Icon name="info" />
          <small>
            Perubahan diterapkan atomik: saldo rekening lama dipulihkan lalu saldo baru dihitung ulang, dan
            jejak audit tersimpan. Tanggal lintas bulan ditolak bila salah satu bulan sudah ditutup.
          </small>
        </div>
        {error ? (
          <div className="banner danger" role="alert" data-testid="edit-event-error">
            <Icon name="alert-circle" />
            <div>{error}</div>
          </div>
        ) : null}
      </form>
    </Modal>
  )
}

function DeleteEventModal({
  event,
  onClose,
  onSaved,
}: {
  event: HistoryEventView
  onClose: () => void
  onSaved: () => void
}) {
  const [reason, setReason] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [operationId, setOperationId] = useState(() => freshOperationId())

  async function submit(formEvent: FormEvent<HTMLFormElement>) {
    formEvent.preventDefault()
    setError(null)
    setBusy(true)
    try {
      await apiFetch<EventMutationResult>(`/api/events/${event.id}`, {
        method: 'DELETE',
        body: { baseRevision: event.revision, reason: reason.trim() || null, operationId },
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
      title="Hapus transaksi?"
      actions={
        <>
          <button type="button" className="btn ghost" onClick={onClose}>
            Batal
          </button>
          <button
            type="submit"
            form="delete-event-form"
            className="btn danger"
            disabled={busy}
            data-testid="delete-event-confirm"
          >
            <Icon name="trash-2" />
            {busy ? 'Membatalkan...' : 'Ya, hapus transaksi'}
          </button>
        </>
      }
    >
      <form
        id="delete-event-form"
        className="stack-sm"
        data-testid="delete-event-modal"
        onSubmit={(formEvent) => void submit(formEvent)}
      >
        <p className="muted" style={{ fontSize: 14 }}>
          <b>{event.description || EVENT_KIND_LABEL[event.kind] || event.kind}</b> ·{' '}
          {formatRupiah(event.amount)} · {formatDateShort(event.occurredOn)}
        </p>
        <p className="muted" style={{ fontSize: 13 }}>
          Transaksi tidak dihapus permanen: statusnya menjadi dibatalkan (void), saldo rekening dikembalikan,
          dan riwayat audit tetap tersimpan.
        </p>
        <div className="field">
          <label htmlFor="delete-event-reason">Alasan (opsional)</label>
          <input
            id="delete-event-reason"
            className="input"
            value={reason}
            maxLength={500}
            data-testid="delete-event-reason"
            placeholder="Contoh: Salah catat"
            onChange={(changeEvent) => {
              setReason(changeEvent.target.value)
              setOperationId(freshOperationId())
            }}
          />
        </div>
        {error ? (
          <div className="banner danger" role="alert" data-testid="delete-event-error">
            <Icon name="alert-circle" />
            <div>{error}</div>
          </div>
        ) : null}
      </form>
    </Modal>
  )
}
