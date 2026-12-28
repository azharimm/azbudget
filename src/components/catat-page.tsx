import { useRouterState } from '@tanstack/react-router'
import { useCallback, useEffect, useState, type FormEvent } from 'react'
import { ConflictListPanel } from '@/components/conflict-cards'
import { HistoryPanel } from '@/components/history-panel'
import { Icon } from '@/components/icon'
import { useSync } from '@/components/providers/sync-provider'
import { useToast } from '@/components/providers/toast-provider'
import { SyncStatusBanners, SyncStatusChip } from '@/components/sync-status-chip'
import { apiFetch, ApiClientError, errorMessage } from '@/lib/api'
import { formatDateShort, formatDateTime, formatMonthLabel } from '@/lib/format-date'
import { applyOutboxToBudget } from '@/lib/provisional'
import { formatRupiah, formatRupiahSigned, parseRupiah } from '@/shared/format'
import {
  freshOperationId,
  type BudgetItemView,
  type BudgetWorkspace,
  type EventMutationResult,
  type HistoryEventView,
  type HistoryResponse,
  type SummaryPreviewResult,
  type SummaryReportResult,
} from '@/shared/phase3'

type CatatMode = 'detail' | 'transfer' | 'summary_total' | 'summary_pocket'
type DetailKind = 'expense' | 'income' | 'refund' | 'adjustment'

function isCatatMode(value: string | null): value is CatatMode {
  return (
    value === 'detail' || value === 'transfer' || value === 'summary_total' || value === 'summary_pocket'
  )
}

export function CatatPage() {
  const { isOnline, outbox, saveSnapshot, loadSnapshot, snapshotsTick, markOfflineFromNetworkError, discardOutboxItem } =
    useSync()
  const searchStr = useRouterState({ select: (state) => state.location.searchStr })
  const query = new URLSearchParams(searchStr)
  const [queryItemId] = useState(() => query.get('item'))
  const [mode, setMode] = useState<CatatMode | 'auto'>(() => {
    const fromQuery = query.get('mode')
    return isCatatMode(fromQuery) ? fromQuery : 'auto'
  })
  const [workspace, setWorkspace] = useState<BudgetWorkspace | null>(null)
  const [historyEvents, setHistoryEvents] = useState<HistoryEventView[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [tick, setTick] = useState(0)
  const refresh = useCallback(() => setTick((value) => value + 1), [])

  useEffect(() => {
    let active = true
    Promise.all([
      apiFetch<BudgetWorkspace>('/api/budget'),
      apiFetch<HistoryResponse>('/api/history?limit=200').catch(() => null),
    ])
      .then(([workspaceData, historyData]) => {
        if (!active) return
        setWorkspace(workspaceData)
        void saveSnapshot('budget', workspaceData)
        if (historyData) {
          setHistoryEvents(historyData.events)
          void saveSnapshot('history', historyData)
        }
        setError(null)
        setLoading(false)
      })
      .catch(async (err: unknown) => {
        if (!active) return
        if (!(err instanceof ApiClientError)) {
          markOfflineFromNetworkError()
          const [cachedBudget, cachedHistory] = await Promise.all([
            loadSnapshot('budget'),
            loadSnapshot('history'),
          ])
          if (cachedBudget && active) {
            setWorkspace(cachedBudget.data)
            if (cachedHistory) setHistoryEvents(cachedHistory.data.events)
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
      <div data-testid="catat-loading">
        <div className="topbar">
          <div>
            <h1>Catat &amp; Pembaruan</h1>
            <p className="topbar-sub">Memuat ruang pencatatan...</p>
          </div>
        </div>
        <div className="card pad stack">
          <div className="sk" style={{ height: 18, width: '38%' }} />
          <div className="sk" style={{ height: 14, width: '70%' }} />
        </div>
      </div>
    )
  }

  if (!workspace) {
    return (
      <div data-testid="catat-error">
        <div className="topbar">
          <div>
            <h1>Catat &amp; Pembaruan</h1>
          </div>
        </div>
        <div className="card pad stack">
          <div className="banner danger" role="alert">
            <Icon name="alert-circle" />
            <div>{error ?? 'Halaman pencatatan belum bisa dimuat.'}</div>
          </div>
          <div>
            <button
              type="button"
              className="btn"
              onClick={() => {
                setLoading(true)
                refresh()
              }}
            >
              <Icon name="refresh-cw" />
              Coba lagi
            </button>
          </div>
        </div>
      </div>
    )
  }

  const viewWorkspace = applyOutboxToBudget(workspace, outbox)
  const queryItem = queryItemId ? viewWorkspace.items.find((item) => item.id === queryItemId) ?? null : null
  const effectiveMode: CatatMode = mode !== 'auto' ? mode : queryItem?.mode ?? 'detail'
  const period = viewWorkspace.period
  const closed = period?.status === 'closed'
  const noPeriod = !period

  return (
    <div data-testid="catat-page">
      <div className="topbar">
        <div>
          <h1>Catat &amp; Pembaruan</h1>
          <p className="topbar-sub">
            Pilih transaksi detail, transfer rekening, atau pembaruan ringkas sesuai metode pos.
          </p>
        </div>
        <div className="topbar-acts">
          <SyncStatusChip timezone={viewWorkspace.household.timezone} testId="catat-online-chip" />
          <a className="btn ghost" href="/budget">
            <Icon name="sliders-horizontal" />
            Buka Budget
          </a>
        </div>
      </div>

      <div className="stack" style={{ marginBottom: 'var(--s4)' }}>
        <SyncStatusBanners timezone={viewWorkspace.household.timezone} showQueueLink={false} />
        <ConflictListPanel timezone={viewWorkspace.household.timezone} allowCustomEdit />
      </div>

      {outbox.length > 0 ? (
        <div className="card pad stack" data-testid="local-outbox-card" style={{ marginBottom: 'var(--s4)' }}>
          <div className="sec-head" style={{ marginBottom: 0 }}>
            <div>
              <h2>Antrean lokal di perangkat ({outbox.length})</h2>
              <small className="muted">
                Otomatis dikirim sekali saat tersambung kembali dengan ID operasi unik.
              </small>
            </div>
            <span className="badge warn">Menunggu sinkronisasi</span>
          </div>
          <div className="rows">
            {outbox.map((item) => (
              <div className="row" key={item.operationId} data-testid={`outbox-row-${item.operationId}`}>
                <div
                  className="thumb"
                  style={{
                    background: item.status === 'failed' ? 'var(--danger-soft)' : 'var(--warn-soft)',
                    color: item.status === 'failed' ? 'var(--danger)' : 'var(--warn)',
                  }}
                >
                  <Icon name={item.status === 'failed' ? 'alert-circle' : 'clock'} />
                </div>
                <div style={{ minWidth: 0 }}>
                  <b>{item.display.title}</b>
                  <small>
                    {item.display.subtitle} · Antre {formatDateTime(item.queuedAt, viewWorkspace.household.timezone)}
                    {item.status === 'failed' && item.lastErrorMessage ? ` · ${item.lastErrorMessage}` : ''}
                  </small>
                </div>
                <span className={`num${item.display.signedDelta < 0 ? ' neg' : ''}`}>
                  {item.display.signedDelta < 0
                    ? `-${formatRupiah(item.display.amount)}`
                    : formatRupiah(item.display.amount)}
                </span>
                <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                  <span className={item.status === 'failed' ? 'badge danger' : 'badge warn'}>
                    {item.status === 'failed' ? 'Perlu diperiksa' : 'Menunggu'}
                  </span>
                  <button
                    type="button"
                    className="btn ghost"
                    style={{ minHeight: 30, padding: '0 8px', fontSize: 12 }}
                    onClick={() => void discardOutboxItem(item.operationId)}
                    data-testid={`discard-outbox-${item.operationId}`}
                  >
                    Buang
                  </button>
                </div>
              </div>
            ))}
          </div>
        </div>
      ) : null}

      {closed ? (
        <div className="banner warn" data-testid="catat-closed-banner" style={{ marginBottom: 'var(--s4)' }}>
          <Icon name="lock" />
          <div>
            <b>{formatMonthLabel(workspace.month)} sudah ditutup · pencatatan dikunci.</b>
            <p className="muted" style={{ fontSize: 13 }}>
              Buka ulang bulan di halaman Budget untuk mengubah transaksi, laporan, atau pos pada periode ini.
            </p>
          </div>
          <div className="acts">
            <a className="btn" href="/budget">
              Buka Budget
            </a>
          </div>
        </div>
      ) : null}

      {noPeriod ? (
        <div className="banner info" data-testid="catat-no-period-banner" style={{ marginBottom: 'var(--s4)' }}>
          <Icon name="info" />
          <div>
            <b>Belum ada periode budget untuk bulan ini.</b>
            <p className="muted" style={{ fontSize: 13 }}>
              Pemasukan, transfer, dan koreksi tetap bisa dicatat. Untuk pengeluaran berpos dan laporan ringkas,
              siapkan periode di halaman Budget terlebih dahulu.
            </p>
          </div>
          <div className="acts">
            <a className="btn primary" href="/budget">
              Buka Budget
            </a>
          </div>
        </div>
      ) : null}

      <div className="pills" style={{ marginBottom: 'var(--s4)' }} data-testid="catat-mode-pills">
        <button
          type="button"
          className="pill"
          aria-pressed={effectiveMode === 'detail'}
          data-testid="mode-detail"
          onClick={() => setMode('detail')}
        >
          <Icon name="receipt" size="sm" />
          Transaksi detail
        </button>
        <button
          type="button"
          className="pill"
          aria-pressed={effectiveMode === 'transfer'}
          data-testid="mode-transfer"
          onClick={() => setMode('transfer')}
        >
          <Icon name="arrow-left-right" size="sm" />
          Transfer
        </button>
        <button
          type="button"
          className="pill"
          aria-pressed={effectiveMode === 'summary_total'}
          data-testid="mode-summary_total"
          onClick={() => setMode('summary_total')}
        >
          <Icon name="sliders-horizontal" size="sm" />
          Ringkas: Total pemakaian
        </button>
        <button
          type="button"
          className="pill"
          aria-pressed={effectiveMode === 'summary_pocket'}
          data-testid="mode-summary_pocket"
          onClick={() => setMode('summary_pocket')}
        >
          <Icon name="wallet" size="sm" />
          Ringkas: Sisa kantong
        </button>
      </div>

      {effectiveMode === 'detail' || effectiveMode === 'transfer' ? (
        <section className="cols-2">
          {effectiveMode === 'detail' ? (
            <DetailEventForm
              workspace={viewWorkspace}
              historyEvents={historyEvents}
              initialItemId={queryItemId}
              closed={closed}
              isOnline={isOnline}
              onSaved={refresh}
            />
          ) : (
            <TransferForm workspace={viewWorkspace} closed={closed} isOnline={isOnline} onSaved={refresh} />
          )}
          <HistoryPanel
            key={`catat-history-${tick}-${snapshotsTick}`}
            compact
            initialItemId={effectiveMode === 'detail' ? queryItemId : null}
            onChanged={refresh}
          />
        </section>
      ) : (
        <div className="stack">
          {effectiveMode === 'summary_total' ? (
            <SummaryTotalForm
              workspace={viewWorkspace}
              initialItemId={queryItemId}
              closed={closed}
              isOnline={isOnline}
              onSaved={refresh}
            />
          ) : (
            <SummaryPocketForm
              workspace={viewWorkspace}
              initialItemId={queryItemId}
              closed={closed}
              isOnline={isOnline}
              onSaved={refresh}
            />
          )}
          <HistoryPanel key={`catat-history-${tick}-${snapshotsTick}`} compact onChanged={refresh} />
        </div>
      )}
    </div>
  )
}

// ---------------------------------------------------------------------------
// Detail event form (income, expense, refund, adjustment)
// ---------------------------------------------------------------------------

const DETAIL_KINDS: Array<{ kind: DetailKind; label: string; icon: string }> = [
  { kind: 'expense', label: 'Pengeluaran', icon: 'receipt' },
  { kind: 'income', label: 'Pemasukan', icon: 'trending-up' },
  { kind: 'refund', label: 'Pengembalian', icon: 'rotate-ccw' },
  { kind: 'adjustment', label: 'Koreksi', icon: 'edit-3' },
]

function DetailEventForm({
  workspace,
  historyEvents,
  initialItemId,
  closed,
  isOnline,
  onSaved,
}: {
  workspace: BudgetWorkspace
  historyEvents: HistoryEventView[]
  initialItemId: string | null
  closed: boolean
  isOnline: boolean
  onSaved: () => void
}) {
  const { show } = useToast()
  const { queueOperation, markOfflineFromNetworkError } = useSync()
  const activeAccounts = workspace.accounts.filter((account) => account.status === 'active')
  const detailItems = workspace.items.filter(
    (item) => item.kind !== 'goal_deposit' && item.mode === 'detail',
  )
  const initialItem = detailItems.find((item) => item.id === initialItemId)
  const [kind, setKind] = useState<DetailKind>('expense')
  const [amount, setAmount] = useState('')
  const [occurredOn, setOccurredOn] = useState(workspace.today)
  const [accountId, setAccountId] = useState(activeAccounts[0]?.id ?? '')
  const [budgetItemId, setBudgetItemId] = useState(initialItem?.id ?? '')
  const [refundOfEventId, setRefundOfEventId] = useState('')
  const [description, setDescription] = useState('')
  const [note, setNote] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [operationId, setOperationId] = useState(() => freshOperationId())
  const [lastMessage, setLastMessage] = useState<string | null>(null)

  const usesBudgetItem = kind === 'expense' || kind === 'refund'
  const refundCandidates = historyEvents.filter(
    (event) =>
      event.kind === 'expense' &&
      event.status === 'posted' &&
      event.budgetItemId === budgetItemId &&
      event.occurredOn.slice(0, 7) === occurredOn.slice(0, 7),
  )

  function touch() {
    setOperationId(freshOperationId())
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setError(null)
    setLastMessage(null)
    const parsed = parseRupiah(amount)
    if (parsed === null || parsed === 0) {
      setError(
        kind === 'adjustment'
          ? 'Nominal koreksi harus berupa Rupiah bulat dan tidak nol. Gunakan tanda minus untuk mengurangi saldo.'
          : 'Nominal harus berupa Rupiah bulat lebih dari 0.',
      )
      return
    }
    if (kind !== 'adjustment' && parsed < 0) {
      setError('Nominal harus berupa Rupiah bulat lebih dari 0.')
      return
    }
    if (!occurredOn) {
      setError('Tanggal transaksi wajib diisi.')
      return
    }
    if (!accountId) {
      setError('Rekening wajib dipilih.')
      return
    }
    if (usesBudgetItem && !budgetItemId) {
      setError(
        detailItems.length === 0
          ? 'Belum ada pos mode detail. Tambahkan pos detail di halaman Budget terlebih dahulu.'
          : 'Pilih pos budget untuk transaksi ini.',
      )
      return
    }
    setBusy(true)
    const selectedAccount = activeAccounts.find((a) => a.id === accountId)
    const selectedItem = detailItems.find((i) => i.id === budgetItemId)
    const queueDetailDraft = async () => {
      if (kind === 'adjustment') {
        setError('Koreksi saldo wajib online agar saldo rekening selalu terverifikasi.')
        return
      }
      const signedDelta = kind === 'expense' ? -parsed : parsed
      await queueOperation({
        operationId,
        type: 'detail_event_create',
        payload: {
          operationId,
          kind,
          accountId,
          amount: parsed,
          occurredOn,
          budgetItemId: kind === 'income' ? null : budgetItemId,
          refundOfEventId: kind === 'refund' ? refundOfEventId || null : null,
          description: description.trim(),
          note: note.trim() || null,
        },
        queuedAt: new Date().toISOString(),
        status: 'pending',
        display: {
          title: `${selectedItem?.name ? `${selectedItem.name} · ` : ''}${description.trim() || (kind === 'income' ? 'Pemasukan' : kind === 'refund' ? 'Pengembalian' : 'Pengeluaran')}`,
          subtitle: `${selectedAccount?.name ?? 'Rekening'} · ${formatDateShort(occurredOn)}`,
          amount: parsed,
          signedDelta,
          occurredOn,
          kind,
          accountId,
          accountName: selectedAccount?.name ?? null,
          budgetItemId: kind === 'income' ? null : budgetItemId,
          budgetItemName: selectedItem?.name ?? null,
        },
      })
      show('Tersimpan di perangkat (menunggu sinkronisasi)', 'hard-drive')
      setLastMessage('Tersimpan di perangkat ("Menunggu sinkronisasi"). Saldo sementara sudah memuat draf ini dan akan dikirim sekali saat online.')
      setAmount('')
      setDescription('')
      setNote('')
      setRefundOfEventId('')
      setOperationId(freshOperationId())
    }

    try {
      if (!isOnline) {
        await queueDetailDraft()
        return
      }
      if (kind === 'adjustment') {
        const result = await apiFetch<EventMutationResult>('/api/adjustments', {
          method: 'POST',
          body: {
            accountId,
            amount: parsed,
            occurredOn,
            description: description.trim() || 'Koreksi saldo',
            note: note.trim() || null,
            operationId,
          },
        })
        setLastMessage(
          result.status === 'scheduled'
            ? 'Koreksi bertanggal masa depan disimpan sebagai terjadwal.'
            : 'Koreksi saldo tersimpan dan saldo rekening diperbarui.',
        )
      } else {
        const result = await apiFetch<EventMutationResult>('/api/events', {
          method: 'POST',
          body: {
            kind,
            accountId,
            amount: parsed,
            occurredOn,
            budgetItemId: kind === 'income' ? null : budgetItemId,
            refundOfEventId: kind === 'refund' ? refundOfEventId || null : null,
            description: description.trim(),
            note: note.trim() || null,
            operationId,
          },
        })
        if (result.snapshotsMarkedNeedsReview.length > 0) {
          setLastMessage(
            'Transaksi tersimpan. Laporan kantong terkait ditandai perlu ditinjau karena ada mutasi mundur.',
          )
        } else if (result.status === 'scheduled') {
          setLastMessage('Transaksi bertanggal masa depan disimpan sebagai terjadwal, belum mengubah saldo.')
        } else {
          setLastMessage('Transaksi tersimpan dan saldo rekening diperbarui.')
        }
      }
      show('Transaksi tersimpan', 'circle-check')
      setAmount('')
      setDescription('')
      setNote('')
      setRefundOfEventId('')
      setOperationId(freshOperationId())
      onSaved()
    } catch (err) {
      if (!(err instanceof ApiClientError)) {
        markOfflineFromNetworkError()
        if (kind !== 'adjustment') {
          await queueDetailDraft()
          return
        }
      }
      setError(errorMessage(err))
      // Keep the same operationId so a retry after a lost response is idempotent.
    } finally {
      setBusy(false)
    }
  }

  return (
    <form className="card pad stack" onSubmit={(event) => void submit(event)} data-testid="detail-event-form">
      <div className="sec-head" style={{ marginBottom: 0 }}>
        <h2>Catat transaksi detail</h2>
        <span className="badge accent">Mode detail</span>
      </div>
      <div className="pills">
        {DETAIL_KINDS.map((entry) => (
          <button
            key={entry.kind}
            type="button"
            className="pill"
            aria-pressed={kind === entry.kind}
            data-testid={`tx-kind-${entry.kind}`}
            onClick={() => {
              setKind(entry.kind)
              setRefundOfEventId('')
              setError(null)
              touch()
            }}
          >
            <Icon name={entry.icon} size="sm" />
            {entry.label}
          </button>
        ))}
      </div>
      <div className="form-grid">
        <div className="field">
          <label htmlFor="tx-amount">Nominal (Rp)</label>
          <input
            id="tx-amount"
            className="input mono"
            inputMode="numeric"
            value={amount}
            placeholder={kind === 'adjustment' ? 'Contoh: -25.000' : '100.000'}
            data-testid="tx-amount"
            onChange={(event) => {
              setAmount(event.target.value)
              touch()
            }}
          />
          {kind === 'adjustment' ? (
            <small className="hint">Gunakan tanda minus untuk mengurangi saldo rekening.</small>
          ) : null}
        </div>
        <div className="field">
          <label htmlFor="tx-date">Tanggal transaksi</label>
          <input
            id="tx-date"
            className="input mono"
            type="date"
            value={occurredOn}
            data-testid="tx-date"
            onChange={(event) => {
              setOccurredOn(event.target.value)
              touch()
            }}
          />
        </div>
        <div className="field">
          <label htmlFor="tx-account">Rekening {kind === 'income' || kind === 'refund' ? 'tujuan' : 'asal'}</label>
          <select
            id="tx-account"
            className="input"
            value={accountId}
            data-testid="tx-account"
            onChange={(event) => {
              setAccountId(event.target.value)
              touch()
            }}
          >
            <option value="">Pilih rekening</option>
            {activeAccounts.map((account) => (
              <option key={account.id} value={account.id}>
                {account.name} ({formatRupiah(account.cachedBalance)})
              </option>
            ))}
          </select>
        </div>
        {usesBudgetItem ? (
          <div className="field">
            <label htmlFor="tx-item">Pos budget (mode detail)</label>
            <select
              id="tx-item"
              className="input"
              value={budgetItemId}
              data-testid="tx-item"
              onChange={(event) => {
                setBudgetItemId(event.target.value)
                setRefundOfEventId('')
                touch()
              }}
            >
              <option value="">Pilih pos detail</option>
              {detailItems.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.name} (Sisa {formatRupiah(item.varianceToCurrent ?? item.currentBudget)})
                </option>
              ))}
            </select>
            {detailItems.length === 0 ? (
              <small className="hint err">Belum ada pos mode detail pada bulan ini.</small>
            ) : null}
          </div>
        ) : null}
      </div>
      {kind === 'refund' ? (
        <div className="field">
          <label htmlFor="tx-refund-of">Pengembalian dari pengeluaran (opsional)</label>
          <select
            id="tx-refund-of"
            className="input"
            value={refundOfEventId}
            data-testid="tx-refund-of"
            onChange={(event) => {
              setRefundOfEventId(event.target.value)
              touch()
            }}
          >
            <option value="">Tidak ditautkan ke transaksi tertentu</option>
            {refundCandidates.map((event) => (
              <option key={event.id} value={event.id}>
                {formatDateShort(event.occurredOn)} · {event.description || 'Pengeluaran'} (
                {formatRupiah(event.amount)})
              </option>
            ))}
          </select>
          <small className="hint">
            Pengembalian mengurangi realisasi belanja pos dan tidak dihitung pemasukan baru.
          </small>
        </div>
      ) : null}
      <div className="form-grid">
        <div className="field">
          <label htmlFor="tx-description">Keterangan</label>
          <input
            id="tx-description"
            className="input"
            value={description}
            maxLength={200}
            placeholder="Contoh: Isi bensin mingguan"
            data-testid="tx-description"
            onChange={(event) => {
              setDescription(event.target.value)
              touch()
            }}
          />
        </div>
        <div className="field">
          <label htmlFor="tx-note">Catatan (opsional)</label>
          <input
            id="tx-note"
            className="input"
            value={note}
            maxLength={500}
            data-testid="tx-note"
            onChange={(event) => {
              setNote(event.target.value)
              touch()
            }}
          />
        </div>
      </div>
      <small className="muted">
        Tanggal masa depan masuk draf terjadwal, bukan realisasi berjalan. Pengembalian belanja tidak dihitung
        pemasukan baru.
      </small>
      {error ? (
        <div className="banner danger" role="alert" data-testid="tx-error">
          <Icon name="alert-circle" />
          <div>{error}</div>
        </div>
      ) : null}
      {lastMessage ? (
        <div className="banner ok" data-testid="tx-last-message">
          <Icon name="circle-check" />
          <div>{lastMessage}</div>
        </div>
      ) : null}
      {!isOnline && kind !== 'adjustment' ? (
        <div className="banner warn" data-testid="tx-offline-notice" style={{ padding: '10px 12px' }}>
          <Icon name="hard-drive" />
          <small>
            Offline: transaksi detail baru disimpan di perangkat dengan ID operasi unik agar tidak ganda saat
            tersambung kembali.
          </small>
        </div>
      ) : null}
      {!isOnline && kind === 'adjustment' ? (
        <div className="banner warn" data-testid="tx-offline-locked" style={{ padding: '10px 12px' }}>
          <Icon name="lock" />
          <small>
            Koreksi saldo memerlukan koneksi online agar perubahan saldo rekening terverifikasi di server.
          </small>
        </div>
      ) : null}
      <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
        <button
          type="submit"
          className="btn primary"
          disabled={busy || closed || (!isOnline && kind === 'adjustment')}
          data-testid="tx-submit"
        >
          <Icon name="check" />
          {busy ? 'Menyimpan...' : !isOnline && kind !== 'adjustment' ? 'Simpan ke antrean lokal' : 'Simpan transaksi'}
        </button>
      </div>
    </form>
  )
}

// ---------------------------------------------------------------------------
// Transfer form
// ---------------------------------------------------------------------------

function TransferForm({
  workspace,
  closed,
  isOnline,
  onSaved,
}: {
  workspace: BudgetWorkspace
  closed: boolean
  isOnline: boolean
  onSaved: () => void
}) {
  const { show } = useToast()
  const activeAccounts = workspace.accounts.filter((account) => account.status === 'active')
  const [fromAccountId, setFromAccountId] = useState(activeAccounts[0]?.id ?? '')
  const [toAccountId, setToAccountId] = useState(activeAccounts[1]?.id ?? '')
  const [amount, setAmount] = useState('')
  const [occurredOn, setOccurredOn] = useState(workspace.today)
  const [description, setDescription] = useState('')
  const [note, setNote] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [operationId, setOperationId] = useState(() => freshOperationId())
  const [lastMessage, setLastMessage] = useState<string | null>(null)

  const parsed = parseRupiah(amount)
  const fromAccount = activeAccounts.find((account) => account.id === fromAccountId) ?? null
  const toAccount = activeAccounts.find((account) => account.id === toAccountId) ?? null
  const previewValid = parsed !== null && parsed > 0 && fromAccount !== null && toAccount !== null
  const scheduled = occurredOn > workspace.today

  function touch() {
    setOperationId(freshOperationId())
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setError(null)
    setLastMessage(null)
    if (parsed === null || parsed < 1) {
      setError('Nominal transfer harus berupa Rupiah bulat lebih dari 0.')
      return
    }
    if (!fromAccountId || !toAccountId) {
      setError('Rekening asal dan tujuan wajib dipilih.')
      return
    }
    if (fromAccountId === toAccountId) {
      setError('Rekening asal dan tujuan harus berbeda.')
      return
    }
    if (!occurredOn) {
      setError('Tanggal transfer wajib diisi.')
      return
    }
    setBusy(true)
    try {
      const result = await apiFetch<EventMutationResult>('/api/transfers', {
        method: 'POST',
        body: {
          fromAccountId,
          toAccountId,
          amount: parsed,
          occurredOn,
          description: description.trim() || 'Transfer antar-rekening',
          note: note.trim() || null,
          operationId,
        },
      })
      setLastMessage(
        result.status === 'scheduled'
          ? 'Transfer bertanggal masa depan disimpan sebagai terjadwal; saldo belum berubah.'
          : 'Transfer tersimpan sebagai satu peristiwa dua sisi.',
      )
      show('Transfer tersimpan', 'circle-check')
      setAmount('')
      setDescription('')
      setNote('')
      setOperationId(freshOperationId())
      onSaved()
    } catch (err) {
      setError(errorMessage(err))
    } finally {
      setBusy(false)
    }
  }

  return (
    <form
      className="card pad stack"
      style={{ maxWidth: 680 }}
      onSubmit={(event) => void submit(event)}
      data-testid="transfer-form"
    >
      <div className="sec-head" style={{ marginBottom: 0 }}>
        <h2>Transfer antar-rekening keluarga</h2>
        <span className="badge accent">Bukan belanja</span>
      </div>
      <p className="muted" style={{ fontSize: 13 }}>
        Dicatat sebagai satu peristiwa utuh dengan dua sisi. Rekening asal berkurang, tujuan bertambah, tetapi
        total aset dan realisasi belanja tidak berubah.
      </p>
      <div className="form-grid">
        <div className="field">
          <label htmlFor="tr-from">Dari rekening</label>
          <select
            id="tr-from"
            className="input"
            value={fromAccountId}
            data-testid="transfer-from"
            onChange={(event) => {
              setFromAccountId(event.target.value)
              touch()
            }}
          >
            <option value="">Pilih rekening</option>
            {activeAccounts.map((account) => (
              <option key={account.id} value={account.id}>
                {account.name} ({formatRupiah(account.cachedBalance)})
              </option>
            ))}
          </select>
        </div>
        <div className="field">
          <label htmlFor="tr-to">Ke rekening</label>
          <select
            id="tr-to"
            className="input"
            value={toAccountId}
            data-testid="transfer-to"
            onChange={(event) => {
              setToAccountId(event.target.value)
              touch()
            }}
          >
            <option value="">Pilih rekening</option>
            {activeAccounts.map((account) => (
              <option key={account.id} value={account.id}>
                {account.name} ({formatRupiah(account.cachedBalance)})
              </option>
            ))}
          </select>
        </div>
        <div className="field">
          <label htmlFor="tr-amount">Nominal transfer (Rp)</label>
          <input
            id="tr-amount"
            className="input mono"
            inputMode="numeric"
            value={amount}
            placeholder="200.000"
            data-testid="transfer-amount"
            onChange={(event) => {
              setAmount(event.target.value)
              touch()
            }}
          />
        </div>
        <div className="field">
          <label htmlFor="tr-date">Tanggal transfer</label>
          <input
            id="tr-date"
            className="input mono"
            type="date"
            value={occurredOn}
            data-testid="transfer-date"
            onChange={(event) => {
              setOccurredOn(event.target.value)
              touch()
            }}
          />
        </div>
      </div>
      <div className="form-grid">
        <div className="field">
          <label htmlFor="tr-description">Keterangan</label>
          <input
            id="tr-description"
            className="input"
            value={description}
            maxLength={200}
            placeholder="Contoh: Isi kantong harian"
            data-testid="transfer-description"
            onChange={(event) => {
              setDescription(event.target.value)
              touch()
            }}
          />
        </div>
        <div className="field">
          <label htmlFor="tr-note">Catatan (opsional)</label>
          <input
            id="tr-note"
            className="input"
            value={note}
            maxLength={500}
            data-testid="transfer-note"
            onChange={(event) => {
              setNote(event.target.value)
              touch()
            }}
          />
        </div>
      </div>
      <div className="preview-box" data-testid="transfer-preview">
        <b>Pratinjau dampak:</b>
        {previewValid && fromAccount && toAccount && parsed !== null ? (
          <>
            <span>
              {fromAccount.name}:{' '}
              <span className="num">
                {formatRupiah(fromAccount.cachedBalance)} →{' '}
                {formatRupiah(scheduled ? fromAccount.cachedBalance : fromAccount.cachedBalance - parsed)}
              </span>
            </span>
            <span>
              {toAccount.name}:{' '}
              <span className="num">
                {formatRupiah(toAccount.cachedBalance)} →{' '}
                {formatRupiah(scheduled ? toAccount.cachedBalance : toAccount.cachedBalance + parsed)}
              </span>
            </span>
            <span>
              Perubahan total aset &amp; realisasi belanja: <b className="num">Rp0</b>
            </span>
            {scheduled ? (
              <span>Tanggal masa depan: transfer disimpan terjadwal dan saldo belum berubah sampai tanggalnya.</span>
            ) : null}
          </>
        ) : (
          <span>Isi nominal dan pilih dua rekening berbeda untuk melihat dampaknya.</span>
        )}
      </div>
      {error ? (
        <div className="banner danger" role="alert" data-testid="transfer-error">
          <Icon name="alert-circle" />
          <div>{error}</div>
        </div>
      ) : null}
      {lastMessage ? (
        <div className="banner ok" data-testid="transfer-last-message">
          <Icon name="circle-check" />
          <div>{lastMessage}</div>
        </div>
      ) : null}
      {!isOnline ? (
        <div className="banner warn" data-testid="transfer-offline-locked" style={{ padding: '10px 12px' }}>
          <Icon name="lock" />
          <small>
            Transfer antar-rekening memerlukan koneksi online pada MVP agar perpindahan dua sisi tercatat atomik
            di server.
          </small>
        </div>
      ) : null}
      <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
        <button
          type="submit"
          className="btn primary"
          disabled={busy || closed || !isOnline}
          data-testid="transfer-submit"
        >
          <Icon name="check" />
          {busy ? 'Menyimpan...' : 'Simpan transfer'}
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

function SummaryTotalForm({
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

function SummaryPocketForm({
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
