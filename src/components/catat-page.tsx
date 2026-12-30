import { Link, useNavigate, useRouterState } from '@tanstack/react-router'
import { useCallback, useEffect, useState, type FormEvent } from 'react'
import { AccountPickerSheet, type PickerAccount } from '@/components/catat/account-picker-sheet'
import { Icon } from '@/components/icon'
import { Illustration } from '@/components/illustration'
import { useSync } from '@/components/providers/sync-provider'
import { useSession } from '@/components/providers/session-provider'
import { useToast } from '@/components/providers/toast-provider'
import { ProviderLogo } from '@/components/ui/provider-logo'
import { apiFetch, ApiClientError, errorMessage } from '@/lib/api'
import { cx } from '@/lib/cx'
import { formatDateShort, formatMonthLabel } from '@/lib/format-date'
import { applyOutboxToBudget } from '@/lib/provisional'
import { getCachedView, setCachedView } from '@/lib/view-cache'
import { formatRupiah, formatRupiahInput, parseRupiah } from '@/shared/format'
import {
  freshOperationId,
  type BudgetWorkspace,
  type EventMutationResult,
  type HistoryResponse,
} from '@/shared/phase3'
import type { HistoryEventView } from '@/shared/phase3'

export { SummaryPocketForm, SummaryTotalForm } from '@/components/catat/summary-legacy-forms'

export type CatatMode = 'detail' | 'transfer'
export type CatatKind = 'expense' | 'income' | 'transfer' | 'refund'

const KIND_CHIPS: ReadonlyArray<{ id: CatatKind; label: string }> = [
  { id: 'expense', label: 'Keluar' },
  { id: 'income', label: 'Masuk' },
  { id: 'transfer', label: 'Transfer' },
  { id: 'refund', label: 'Refund' },
]

const KIND_SUBMIT_LABEL: Record<CatatKind, string> = {
  expense: 'Simpan pengeluaran',
  income: 'Simpan pemasukan',
  transfer: 'Simpan transfer',
  refund: 'Simpan pengembalian',
}

const KIND_DEFAULT_DESC: Record<CatatKind, string> = {
  expense: 'Pengeluaran',
  income: 'Pemasukan',
  transfer: 'Transfer antar-rekening',
  refund: 'Pengembalian belanja',
}

function parseInitialKind(searchStr: string): CatatKind {
  const query = new URLSearchParams(searchStr)
  const kind = query.get('kind')
  if (kind === 'expense' || kind === 'income' || kind === 'transfer' || kind === 'refund') {
    return kind
  }
  const mode = query.get('mode')
  if (mode === 'transfer') return 'transfer'
  return 'expense'
}

export function useCatatWorkspace() {
  const {
    isOnline,
    outbox,
    saveSnapshot,
    loadSnapshot,
    snapshotsTick,
    markOfflineFromNetworkError,
    discardOutboxItem,
  } = useSync()
  const [workspace, setWorkspace] = useState<BudgetWorkspace | null>(
    () => getCachedView<BudgetWorkspace>('/api/budget') ?? null,
  )
  const [historyEvents, setHistoryEvents] = useState<HistoryEventView[]>(
    () => getCachedView<HistoryResponse>('/api/history?limit=200')?.events ?? [],
  )
  const [loading, setLoading] = useState(() => !getCachedView('/api/budget'))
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
        setCachedView('/api/budget', workspaceData)
        void saveSnapshot('budget', workspaceData)
        if (historyData) {
          setHistoryEvents(historyData.events)
          setCachedView('/api/history?limit=200', historyData)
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

  return {
    isOnline,
    outbox,
    snapshotsTick,
    discardOutboxItem,
    workspace,
    historyEvents,
    loading,
    error,
    tick,
    refresh,
    setLoading,
  }
}

export function CatatPage() {
  const navigate = useNavigate()
  const { show } = useToast()
  const { me } = useSession()
  const { queueOperation, markOfflineFromNetworkError } = useSync()
  const { isOnline, outbox, workspace, historyEvents, loading, error, refresh, setLoading } =
    useCatatWorkspace()

  const searchStr = useRouterState({ select: (state) => state.location.searchStr })
  const query = new URLSearchParams(searchStr)
  const queryItemId = query.get('item')
  const queryRefundOf = query.get('refundOf')
  const requestedMode = query.get('mode')

  const [kind, setKind] = useState<CatatKind>(() => parseInitialKind(searchStr))
  const [prevSearchStr, setPrevSearchStr] = useState(searchStr)
  if (prevSearchStr !== searchStr) {
    setPrevSearchStr(searchStr)
    const params = new URLSearchParams(searchStr)
    if (params.get('kind') || params.get('mode') === 'transfer') {
      setKind(parseInitialKind(searchStr))
    }
  }

  useEffect(() => {
    if (requestedMode === 'summary_total' || requestedMode === 'summary_pocket') {
      const target = new URLSearchParams()
      if (queryItemId) target.set('item', queryItemId)
      if (requestedMode === 'summary_pocket') target.set('tab', 'pocket')
      const suffix = target.toString() ? `?${target.toString()}` : ''
      window.location.replace(`/ringkas${suffix}`)
    }
  }, [queryItemId, requestedMode])

  const effectiveWorkspace = workspace ? applyOutboxToBudget(workspace, outbox) : null

  if (loading && !effectiveWorkspace) {
    return (
      <div className="col" data-testid="catat-page">
        <div className="chips">
          <div className="sk" style={{ width: 72, height: 34, borderRadius: 999 }} />
          <div className="sk" style={{ width: 72, height: 34, borderRadius: 999 }} />
          <div className="sk" style={{ width: 84, height: 34, borderRadius: 999 }} />
          <div className="sk" style={{ width: 76, height: 34, borderRadius: 999 }} />
        </div>
        <div className="card">
          <div className="sk" style={{ height: 64 }} />
          <div className="sk" style={{ height: 48 }} />
          <div className="sk" style={{ height: 48 }} />
        </div>
      </div>
    )
  }

  if (error || !effectiveWorkspace) {
    return (
      <div className="state" data-testid="catat-page">
        <Illustration name="offline" />
        <h2>Data transaksi belum termuat</h2>
        <p>{error ?? 'Terjadi gangguan saat memuat rekening dan pos budget.'}</p>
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

  const meId = me?.user?.id
  const activeAccounts = effectiveWorkspace.accounts.filter((account) => account.status === 'active')
  const recordableAccounts = activeAccounts.filter(
    (account) => !meId || account.ownerUserId === null || account.ownerUserId === meId,
  )
  if (recordableAccounts.length === 0) {
    return (
      <div className="state" data-testid="catat-page">
        <Illustration name="wallet" />
        <h2>{activeAccounts.length === 0 ? 'Belum ada rekening aktif' : 'Belum ada rekening yang dapat digunakan'}</h2>
        <p>
          {activeAccounts.length === 0
            ? 'Tambahkan minimal satu rekening dulu sebelum mencatat transaksi detail.'
            : 'Tambahkan rekening milikmu atau rekening bersama sebelum mencatat transaksi.'}
        </p>
        <Link className="btn" to="/rekening">
          <Icon name="plus" />
          <span>Tambah rekening</span>
        </Link>
      </div>
    )
  }

  return (
    <CatatFormBody
      workspace={effectiveWorkspace}
      meId={meId}
      historyEvents={historyEvents}
      kind={kind}
      onKindChange={setKind}
      initialItemId={queryItemId}
      initialRefundOf={queryRefundOf}
      isOnline={isOnline}
      onQueue={queueOperation}
      onMarkOffline={markOfflineFromNetworkError}
      onSuccess={(msg) => {
        show(msg, isOnline ? 'check' : 'hard-drive')
        void navigate({ to: '/riwayat' })
      }}
    />
  )
}

interface CatatFormBodyProps {
  workspace: BudgetWorkspace
  meId?: string
  historyEvents: HistoryEventView[]
  kind: CatatKind
  onKindChange: (kind: CatatKind) => void
  initialItemId: string | null
  initialRefundOf: string | null
  isOnline: boolean
  onQueue: ReturnType<typeof useSync>['queueOperation']
  onMarkOffline: () => void
  onSuccess: (message: string) => void
}

function CatatFormBody({
  workspace,
  meId,
  historyEvents,
  kind,
  onKindChange,
  initialItemId,
  initialRefundOf,
  isOnline,
  onQueue,
  onMarkOffline,
  onSuccess,
}: CatatFormBodyProps) {
  const activeAccounts = workspace.accounts.filter(
    (account) =>
      account.status === 'active' &&
      (!meId || account.ownerUserId === null || account.ownerUserId === meId),
  )
  const regularAccounts = activeAccounts.filter((account) => !account.isDedicatedPocket)
  const detailItems = workspace.items.filter(
    (item) => item.kind !== 'goal_deposit' && item.mode === 'detail',
  )
  const expenseEvents = historyEvents.filter(
    (event) => event.kind === 'expense' && event.status !== 'void',
  )

  const pickerAccounts: PickerAccount[] = activeAccounts.map((account) => ({
    id: account.id,
    name: account.name,
    type: account.type,
    providerId: account.providerId,
    balance: account.cachedBalance,
    isDedicatedPocket: account.isDedicatedPocket,
    status: account.status,
  }))

  const defaultRegularAccountId = regularAccounts[0]?.id ?? activeAccounts[0]?.id ?? ''
  const defaultSecondAccountId =
    activeAccounts.find((account) => account.id !== defaultRegularAccountId)?.id ??
    defaultRegularAccountId

  const initialRefundEvent = initialRefundOf
    ? expenseEvents.find((event) => event.id === initialRefundOf) ?? null
    : null

  const [amountInput, setAmountInput] = useState('')
  const [accountId, setAccountId] = useState<string>(
    () => initialRefundEvent?.entries[0]?.accountId ?? defaultRegularAccountId,
  )
  const [toAccountId, setToAccountId] = useState<string>(() => defaultSecondAccountId)
  const [budgetItemId, setBudgetItemId] = useState<string>(
    () =>
      initialRefundEvent?.budgetItemId ??
      detailItems.find((item) => item.id === initialItemId)?.id ??
      detailItems[0]?.id ??
      '',
  )
  const [refundOfEventId, setRefundOfEventId] = useState<string>(() => initialRefundOf ?? '')
  const [occurredOn, setOccurredOn] = useState<string>(() => workspace.today)
  const [description, setDescription] = useState<string>(() =>
    initialRefundEvent ? `Refund: ${initialRefundEvent.description}` : '',
  )
  const [operationId, setOperationId] = useState(() => freshOperationId())
  const [busy, setBusy] = useState(false)
  const [formError, setFormError] = useState<string | null>(null)
  const [pickerTarget, setPickerTarget] = useState<'account' | 'toAccount' | null>(null)

  const effectiveAccountId = activeAccounts.some((account) => account.id === accountId)
    ? accountId
    : defaultRegularAccountId
  const effectiveToAccountId = activeAccounts.some((account) => account.id === toAccountId)
    ? toAccountId
    : defaultSecondAccountId
  const selectedAccount = activeAccounts.find((account) => account.id === effectiveAccountId) ?? null
  const selectedToAccount = activeAccounts.find((account) => account.id === effectiveToAccountId) ?? null
  const selectedItem = detailItems.find((item) => item.id === budgetItemId) ?? null

  const parsedAmount = parseRupiah(amountInput)
  const selectedMonth = occurredOn.slice(0, 7)
  const isFutureDate = occurredOn > workspace.today
  const isClosedPeriod = workspace.period?.month === selectedMonth && workspace.period.status === 'closed'
  const needsDetailItem = kind === 'expense' || kind === 'refund'

  function handleSelectRefundSource(eventId: string) {
    setRefundOfEventId(eventId)
    const source = expenseEvents.find((event) => event.id === eventId)
    if (!source) return
    const sourceAccountId = source.entries.find((entry) => entry.accountId)?.accountId
    if (sourceAccountId && regularAccounts.some((account) => account.id === sourceAccountId)) {
      setAccountId(sourceAccountId)
    }
    if (source.budgetItemId && detailItems.some((item) => item.id === source.budgetItemId)) {
      setBudgetItemId(source.budgetItemId)
    }
    if (!amountInput) {
      setAmountInput(formatRupiahInput(String(source.amount)))
    }
    if (!description) {
      setDescription(`Refund: ${source.description}`)
    }
  }

  async function handleSubmit(event: FormEvent) {
    event.preventDefault()
    setFormError(null)

    if (parsedAmount === null || parsedAmount <= 0) {
      setFormError('Masukkan nominal transaksi lebih dari Rp0.')
      return
    }
    if (isClosedPeriod) {
      setFormError(`Periode ${formatMonthLabel(selectedMonth)} sudah ditutup.`)
      return
    }
    if (!selectedAccount) {
      setFormError('Pilih rekening terlebih dahulu.')
      return
    }

    if (kind === 'transfer') {
      if (!selectedToAccount) {
        setFormError('Pilih rekening tujuan terlebih dahulu.')
        return
      }
      if (selectedAccount.id === selectedToAccount.id) {
        setFormError('Rekening asal dan tujuan harus berbeda.')
        return
      }
      if (!isOnline) {
        setFormError('Transfer antar-rekening memerlukan koneksi internet.')
        return
      }

      setBusy(true)
      try {
        await apiFetch('/api/transfers', {
          method: 'POST',
          body: {
            fromAccountId: selectedAccount.id,
            toAccountId: selectedToAccount.id,
            amount: parsedAmount,
            occurredOn,
            description: description.trim() || KIND_DEFAULT_DESC.transfer,
            operationId,
          },
        })
        setOperationId(freshOperationId())
        onSuccess('Transfer tersimpan')
      } catch (err) {
        if (!(err instanceof ApiClientError)) onMarkOffline()
        setFormError(errorMessage(err))
      } finally {
        setBusy(false)
      }
      return
    }

    if (selectedAccount.isDedicatedPocket) {
      setFormError(`${selectedAccount.name} tidak bisa dipakai transaksi detail karena merupakan kantong khusus pos ringkas.`)
      return
    }
    if (needsDetailItem && !selectedItem) {
      setFormError('Pilih pos budget mode detail terlebih dahulu.')
      return
    }

    const finalDescription = description.trim() || KIND_DEFAULT_DESC[kind]
    const queueDetailDraft = async () => {
      const signedDelta = kind === 'expense' ? -parsedAmount : parsedAmount
      await onQueue({
        operationId,
        type: 'detail_event_create',
        payload: {
          operationId,
          kind,
          accountId: selectedAccount.id,
          amount: parsedAmount,
          occurredOn,
          budgetItemId: kind === 'income' ? null : selectedItem?.id ?? null,
          refundOfEventId: kind === 'refund' ? refundOfEventId || null : null,
          description: finalDescription,
          note: null,
        },
        queuedAt: new Date().toISOString(),
        status: 'pending',
        display: {
          title: `${selectedItem?.name ? `${selectedItem.name} · ` : ''}${finalDescription}`,
          subtitle: `${selectedAccount.name} · ${formatDateShort(occurredOn)}`,
          amount: parsedAmount,
          signedDelta,
          occurredOn,
          kind,
          accountId: selectedAccount.id,
          accountName: selectedAccount.name,
          budgetItemId: kind === 'income' ? null : selectedItem?.id ?? null,
          budgetItemName: selectedItem?.name ?? null,
        },
      })
      setOperationId(freshOperationId())
      onSuccess('Tersimpan di perangkat (menunggu sinkronisasi)')
    }

    setBusy(true)
    try {
      if (!isOnline) {
        await queueDetailDraft()
        return
      }
      await apiFetch<EventMutationResult>('/api/events', {
        method: 'POST',
        body: {
          kind,
          accountId: selectedAccount.id,
          amount: parsedAmount,
          occurredOn,
          budgetItemId: kind === 'income' ? null : selectedItem?.id ?? null,
          refundOfEventId: kind === 'refund' ? refundOfEventId || null : null,
          description: finalDescription,
          note: null,
          operationId,
        },
      })
      setOperationId(freshOperationId())
      onSuccess('Transaksi tersimpan')
    } catch (err) {
      if (!(err instanceof ApiClientError)) {
        onMarkOffline()
        await queueDetailDraft()
        return
      }
      setFormError(errorMessage(err))
    } finally {
      setBusy(false)
    }
  }

  // Live preview calculations
  const previewAmount = parsedAmount && parsedAmount > 0 ? parsedAmount : 0
  const accountBalanceAfter =
    selectedAccount
      ? kind === 'expense' || kind === 'transfer'
        ? selectedAccount.cachedBalance - previewAmount
        : selectedAccount.cachedBalance + previewAmount
      : null
  const toAccountBalanceAfter =
    selectedToAccount
      ? selectedToAccount.cachedBalance + previewAmount
      : null
  const itemRemainingAfter =
    selectedItem
      ? selectedItem.currentBudget - (selectedItem.realization ?? 0) - previewAmount
      : null
  const itemRealizationAfter =
    selectedItem && selectedItem.realization !== null
      ? Math.max(0, selectedItem.realization - previewAmount)
      : null

  return (
    <form onSubmit={handleSubmit} className="col" data-testid="catat-page">
      <div className="chips" role="tablist" aria-label="Jenis transaksi">
        {KIND_CHIPS.map((chip) => (
          <button
            key={chip.id}
            type="button"
            role="tab"
            aria-selected={kind === chip.id}
            className={cx('chip', kind === chip.id && 'on')}
            data-testid={`catat-kind-${chip.id}`}
            onClick={() => {
              setFormError(null)
              onKindChange(chip.id)
            }}
          >
            {chip.label}
          </button>
        ))}
      </div>

      {!isOnline ? (
        <div className="ban w" role="status">
          <Icon name="cloud-off" />
          <div className="grow">
            <b>Sedang offline</b>
            <p>
              {kind === 'transfer'
                ? 'Transfer membutuhkan koneksi internet.'
                : 'Transaksi akan disimpan di perangkat dan disinkronkan saat kembali online.'}
            </p>
          </div>
        </div>
      ) : null}

      {formError ? (
        <div className="ban r" role="alert" data-testid="catat-error">
          <Icon name="triangle-alert" />
          <div className="grow">
            <b>Gagal menyimpan</b>
            <p>{formError}</p>
          </div>
        </div>
      ) : null}

      {kind === 'refund' && expenseEvents.length > 0 ? (
        <div className="f">
          <label className="fl" htmlFor="catat-refund-source">
            Transaksi asal <span className="opt">(opsional)</span>
          </label>
          <div className="in sel2">
            <select
              id="catat-refund-source"
              className="grow"
              value={refundOfEventId}
              onChange={(e) => handleSelectRefundSource(e.target.value)}
              style={{ border: 0, background: 'transparent', font: 'inherit', color: 'inherit', outline: 'none', width: '100%' }}
            >
              <option value="">Pilih transaksi asal (opsional)</option>
              {expenseEvents.slice(0, 30).map((evt) => (
                <option key={evt.id} value={evt.id}>
                  {evt.description} · {formatDateShort(evt.occurredOn)} · {formatRupiah(evt.amount)}
                </option>
              ))}
            </select>
          </div>
        </div>
      ) : null}

      <div className="f">
        <label className="fl" htmlFor="catat-amount">
          {kind === 'refund' ? 'Nominal dikembalikan' : 'Nominal'}
        </label>
        <div className="in amt num">
          <span className="cur">Rp</span>
          <input
            id="catat-amount"
            type="text"
            inputMode="numeric"
            placeholder="0"
            value={amountInput}
            data-testid="catat-amount"
            onChange={(e) => setAmountInput(formatRupiahInput(e.target.value))}
          />
        </div>
      </div>

      <div className="f">
        <span className="fl">
          {kind === 'transfer'
            ? 'Dari rekening'
            : kind === 'income' || kind === 'refund'
              ? 'Masuk ke rekening'
              : 'Rekening asal'}
        </span>
        <button
          type="button"
          className="in sel2 haslg"
          data-testid="catat-account-trigger"
          onClick={() => setPickerTarget('account')}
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
            <span className="grow muted" style={{ textAlign: 'left' }}>
              Pilih rekening
            </span>
          )}
          <Icon name="chevron-down" />
        </button>
      </div>

      {kind === 'transfer' ? (
        <div className="f">
          <span className="fl">Ke rekening</span>
          <button
            type="button"
            className="in sel2 haslg"
            data-testid="catat-to-account-trigger"
            onClick={() => setPickerTarget('toAccount')}
          >
            {selectedToAccount ? (
              <>
                <ProviderLogo
                  providerId={selectedToAccount.providerId}
                  category={selectedToAccount.type}
                  size="sm2"
                />
                <span className="grow" style={{ textAlign: 'left' }}>
                  {selectedToAccount.name}
                </span>
              </>
            ) : (
              <span className="grow muted" style={{ textAlign: 'left' }}>
                Pilih rekening tujuan
              </span>
            )}
            <Icon name="chevron-down" />
          </button>
        </div>
      ) : null}

      {needsDetailItem ? (
        <div className="f">
          <label className="fl" htmlFor="catat-budget-item">
            Pos budget
          </label>
          <div className="in sel2">
            <Icon name="chart-pie" />
            <select
              id="catat-budget-item"
              className="grow"
              value={budgetItemId}
              data-testid="catat-budget-item"
              onChange={(e) => setBudgetItemId(e.target.value)}
              style={{ border: 0, background: 'transparent', font: 'inherit', color: 'inherit', outline: 'none', width: '100%' }}
            >
              {detailItems.length === 0 ? (
                <option value="">Belum ada pos mode detail</option>
              ) : (
                detailItems.map((item) => (
                  <option key={item.id} value={item.id}>
                    {item.name}
                  </option>
                ))
              )}
            </select>
          </div>
          {kind === 'expense' ? (
            <p className="hint">Hanya pos mode detail yang bisa dipilih.</p>
          ) : null}
        </div>
      ) : null}

      <div className="f">
        <label className="fl" htmlFor="catat-date">
          Tanggal
        </label>
        <div className="in">
          <Icon name="calendar" />
          <input
            id="catat-date"
            type="date"
            value={occurredOn}
            data-testid="catat-date"
            onChange={(e) => setOccurredOn(e.target.value)}
          />
        </div>
        <p className="hint">Masuk ke periode {formatMonthLabel(selectedMonth)}.</p>
      </div>

      {isFutureDate ? (
        <div className="ban w" role="status">
          <Icon name="clock" />
          <div className="grow">
            <b>Tanggal mendatang (terjadwal)</b>
            <p>Transaksi ini belum memengaruhi saldo sekarang hingga tanggalnya tiba.</p>
          </div>
        </div>
      ) : null}

      {isClosedPeriod ? (
        <div className="ban w" role="status">
          <Icon name="lock" />
          <div className="grow">
            <b>Bulan {formatMonthLabel(selectedMonth)} sudah ditutup</b>
            <p>Buka ulang bulan di halaman Review bulan jika perlu mencatat transaksi di periode ini.</p>
          </div>
        </div>
      ) : null}

      <div className="f">
        <label className="fl" htmlFor="catat-desc">
          Catatan <span className="opt">(opsional)</span>
        </label>
        <div className="in">
          <input
            id="catat-desc"
            type="text"
            placeholder={
              kind === 'expense'
                ? 'Contoh: Isi bensin'
                : kind === 'income'
                  ? 'Contoh: Gaji bulanan'
                  : kind === 'transfer'
                    ? 'Contoh: Pindah dana tabungan'
                    : 'Contoh: Cashback atau retur barang'
            }
            value={description}
            data-testid="catat-desc"
            onChange={(e) => setDescription(e.target.value)}
          />
        </div>
      </div>

      {selectedAccount ? (
        <div className="card tint">
          <div className="kvs">
            {kind === 'expense' && selectedItem && itemRemainingAfter !== null ? (
              <div className="kv">
                <span className="k">Selisih budget setelah ini</span>
                <span className={cx('v', itemRemainingAfter < 0 && 'neg')}>
                  {formatRupiah(itemRemainingAfter)}
                </span>
              </div>
            ) : null}
            {kind === 'refund' && selectedItem && itemRealizationAfter !== null ? (
              <div className="kv">
                <span className="k">Realisasi {selectedItem.name}</span>
                <span className="v">{formatRupiah(itemRealizationAfter)}</span>
              </div>
            ) : null}
            {kind !== 'refund' && accountBalanceAfter !== null ? (
              <div className="kv">
                <span className="k">
                  Saldo {selectedAccount.name} setelah ini
                </span>
                <span className="v">{formatRupiah(accountBalanceAfter)}</span>
              </div>
            ) : null}
            {kind === 'transfer' && selectedToAccount && toAccountBalanceAfter !== null ? (
              <div className="kv">
                <span className="k">
                  Saldo {selectedToAccount.name} setelah ini
                </span>
                <span className="v">{formatRupiah(toAccountBalanceAfter)}</span>
              </div>
            ) : null}
          </div>
          {kind === 'refund' ? (
            <p className="note">
              <Icon name="info" size="s" />
              <span>Mengurangi realisasi pos dan tidak dicatat sebagai pemasukan baru.</span>
            </p>
          ) : null}
        </div>
      ) : null}

      <footer className="dock">
        <button
          type="submit"
          className="btn"
          disabled={busy || isClosedPeriod || (kind === 'transfer' && !isOnline)}
          data-testid="catat-submit"
        >
          {busy ? 'Menyimpan...' : KIND_SUBMIT_LABEL[kind]}
        </button>
      </footer>

      <AccountPickerSheet
        open={pickerTarget === 'account'}
        title={kind === 'transfer' ? 'Pilih rekening asal' : 'Pilih rekening'}
        accounts={pickerAccounts}
        selectedId={effectiveAccountId}
        disallowDedicatedPocket={kind !== 'transfer'}
        onSelect={(id) => {
          setAccountId(id)
          if (kind === 'transfer' && id === effectiveToAccountId) {
            const other = activeAccounts.find((a) => a.id !== id)
            if (other) setToAccountId(other.id)
          }
        }}
        onClose={() => setPickerTarget(null)}
      />

      <AccountPickerSheet
        open={pickerTarget === 'toAccount'}
        title="Pilih rekening tujuan"
        accounts={pickerAccounts}
        selectedId={effectiveToAccountId}
        excludeAccountId={effectiveAccountId}
        disallowDedicatedPocket={false}
        onSelect={(id) => setToAccountId(id)}
        onClose={() => setPickerTarget(null)}
      />
    </form>
  )
}
