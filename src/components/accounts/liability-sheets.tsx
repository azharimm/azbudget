import { useEffect, useState, type FormEvent } from 'react'
import { Icon } from '@/components/icon'
import { useToast } from '@/components/providers/toast-provider'
import { BottomSheet } from '@/components/ui/bottom-sheet'
import { apiFetch, errorMessage } from '@/lib/api'
import { cx } from '@/lib/cx'
import { formatDateShort } from '@/lib/format-date'
import { formatRupiah, formatRupiahInput, parseRupiah } from '@/shared/format'
import type { BudgetWorkspace } from '@/shared/phase3'
import {
  freshPhase4OperationId,
  type AccountView,
  type LiabilitySnapshotResult,
  type LiabilityView,
  type ManualLiabilityResult,
} from '@/shared/phase4'

// ---------------------------------------------------------------------------
// Create Liability Sheet (hutang-baru)
// ---------------------------------------------------------------------------

interface CreateLiabilitySheetProps {
  open: boolean
  today: string
  accounts: AccountView[]
  onClose: () => void
  onCreated: () => void
}

export function CreateLiabilitySheet({
  open,
  today,
  accounts,
  onClose,
  onCreated,
}: CreateLiabilitySheetProps) {
  return (
    <BottomSheet open={open} onClose={onClose} title="Tambah kewajiban" testId="sheet-create-liability">
      {open ? (
        <CreateLiabilityForm
          today={today}
          accounts={accounts}
          onClose={onClose}
          onCreated={onCreated}
        />
      ) : null}
    </BottomSheet>
  )
}

function CreateLiabilityForm({
  today,
  accounts,
  onClose,
  onCreated,
}: Omit<CreateLiabilitySheetProps, 'open'>) {
  const { show } = useToast()
  const activeAccounts = accounts.filter((a) => a.status === 'active' && !a.isDedicatedPocket)
  const [mode, setMode] = useState<'existing' | 'borrow'>('existing')
  const [name, setName] = useState('')
  const [amount, setAmount] = useState('')
  const [occurredOn, setOccurredOn] = useState(today)
  const [accountId, setAccountId] = useState(activeAccounts[0]?.id ?? '')
  const [note, setNote] = useState('')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)

  async function handleSubmit(e: FormEvent) {
    e.preventDefault()
    if (!name.trim()) {
      setError('Nama kewajiban wajib diisi.')
      return
    }
    const parsedAmount = parseRupiah(amount)
    if (parsedAmount === null || parsedAmount < (mode === 'borrow' ? 1 : 0)) {
      setError(mode === 'borrow' ? 'Nominal pinjaman wajib lebih dari Rp0.' : 'Sisa pokok tidak valid.')
      return
    }
    if (mode === 'borrow' && !accountId) {
      setError('Pilih rekening penerima dana pinjaman.')
      return
    }

    setSaving(true)
    setError(null)
    try {
      if (mode === 'existing') {
        await apiFetch<ManualLiabilityResult>('/api/liabilities', {
          method: 'POST',
          body: {
            operationId: freshPhase4OperationId('debt-create'),
            name: name.trim(),
            outstandingBalance: parsedAmount,
            valuedOn: occurredOn,
            note: note.trim() || null,
          },
        })
      } else {
        await apiFetch('/api/liabilities/borrow', {
          method: 'POST',
          body: {
            operationId: freshPhase4OperationId('debt-borrow'),
            accountId,
            name: name.trim(),
            amount: parsedAmount,
            occurredOn,
            note: note.trim() || null,
          },
        })
      }
      show(`Kewajiban "${name.trim()}" berhasil dicatat.`, 'success')
      onCreated()
      onClose()
    } catch (err) {
      setError(errorMessage(err))
    } finally {
      setSaving(false)
    }
  }

  return (
    <form className="col" style={{ gap: 14 }} onSubmit={handleSubmit}>
        <div className="seg2">
          <button
            type="button"
            className={cx(mode === 'existing' && 'on')}
            aria-pressed={mode === 'existing'}
            onClick={() => setMode('existing')}
          >
            Sudah berjalan
          </button>
          <button
            type="button"
            className={cx(mode === 'borrow' && 'on')}
            aria-pressed={mode === 'borrow'}
            onClick={() => setMode('borrow')}
          >
            Pinjaman baru
          </button>
        </div>

        <div className="f">
          <label className="fl" htmlFor="debt-name">
            Nama kewajiban
          </label>
          <input
            id="debt-name"
            className="in"
            type="text"
            placeholder="Mis. Cicilan motor"
            value={name}
            onChange={(e) => setName(e.target.value)}
            maxLength={80}
            required
          />
        </div>

        {mode === 'borrow' ? (
          <div className="f">
            <label className="fl" htmlFor="debt-account">
              Masuk ke rekening
            </label>
            <select
              id="debt-account"
              className="in"
              value={accountId}
              onChange={(e) => setAccountId(e.target.value)}
              required
            >
              {activeAccounts.map((acc) => (
                <option key={acc.id} value={acc.id}>
                  {acc.name} ({formatRupiah(acc.cachedBalance)})
                </option>
              ))}
            </select>
          </div>
        ) : null}

        <div className="f">
          <label className="fl" htmlFor="debt-amount">
            {mode === 'borrow' ? 'Nominal pinjaman' : 'Sisa pokok saat ini'}
          </label>
          <div className="in amt num">
            <span className="cur">Rp</span>
            <input
              id="debt-amount"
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

        <div className="f">
          <label className="fl" htmlFor="debt-date">
            Tanggal pencatatan
          </label>
          <input
            id="debt-date"
            className="in"
            type="date"
            value={occurredOn}
            onChange={(e) => setOccurredOn(e.target.value)}
            required
          />
        </div>

        <div className="f">
          <label className="fl" htmlFor="debt-note">
            Catatan <span className="opt">(opsional)</span>
          </label>
          <textarea
            id="debt-note"
            className="in area"
            placeholder="Mis. Tanpa bunga, jatuh tempo tanggal 15"
            value={note}
            onChange={(e) => setNote(e.target.value)}
            maxLength={500}
          />
        </div>

        <p className="note">
          <Icon name="info" size="s" />
          <span>
            {mode === 'borrow'
              ? 'Dana pinjaman menambah saldo rekening dan kewajiban secara seimbang (bukan pemasukan baru).'
              : 'Mencatat kewajiban yang sudah ada tidak mengubah saldo rekening.'}
          </span>
        </p>

        {error ? <p className="err">{error}</p> : null}

        <button type="submit" className="btn pri" disabled={saving}>
          {saving ? 'Menyimpan...' : 'Simpan kewajiban'}
        </button>
      </form>
  )
}

// ---------------------------------------------------------------------------
// Liability Detail Sheet
// ---------------------------------------------------------------------------

interface LiabilityDetailSheetProps {
  liability: LiabilityView | null
  onClose: () => void
  onPay: (liability: LiabilityView) => void
  onUpdateSnapshot: (liability: LiabilityView) => void
  onOpenAudit: (liability: LiabilityView) => void
}

export function LiabilityDetailSheet({
  liability,
  onClose,
  onPay,
  onUpdateSnapshot,
  onOpenAudit,
}: LiabilityDetailSheetProps) {
  return (
    <BottomSheet
      open={Boolean(liability)}
      onClose={onClose}
      title={liability?.name ?? 'Detail kewajiban'}
      testId="sheet-liability-detail"
    >
      {liability ? (
        <div className="col" style={{ gap: 14 }}>
          <div className="card">
            <div className="chosen">
              <span className="tile" style={{ width: 48, height: 48 }}>
                <Icon name="landmark" />
              </span>
              <div className="grow">
                <div className="rt">{liability.name}</div>
                <div className="rs">{liability.note || 'Kewajiban tercatat'}</div>
              </div>
            </div>
            <hr className="sep" />
            <div>
              <span className="lbl">Sisa pokok tercatat</span>
              <div className="big num">{formatRupiah(liability.currentBalance)}</div>
            </div>
            {liability.valuedOn ? (
              <div className="wrap">
                <span className="bdg">
                  <Icon name="calendar" size="xs" />
                  Diperbarui {formatDateShort(liability.valuedOn)}
                </span>
              </div>
            ) : null}
          </div>

          <div className="btns">
            <button
              type="button"
              className="btn pri sm3"
              onClick={() => onPay(liability)}
            >
              Catat pembayaran
            </button>
            <button
              type="button"
              className="btn sec2 sm3"
              onClick={() => onUpdateSnapshot(liability)}
            >
              Perbarui sisa
            </button>
          </div>

          <div className="card">
            <h2>Riwayat catatan ({liability.snapshotCount})</h2>
            <div className="card flush" style={{ boxShadow: 'none', border: 0 }}>
              {liability.snapshots.map((snap) => (
                <div key={snap.id} className="row" style={{ paddingLeft: 0, paddingRight: 0 }}>
                  <div className="grow">
                    <div className="rt">{formatDateShort(snap.valuedOn)}</div>
                    {snap.note ? <div className="rs">{snap.note}</div> : null}
                  </div>
                  <div className="rr">
                    <span className="v b">{formatRupiah(snap.balance)}</span>
                  </div>
                </div>
              ))}
            </div>
          </div>

          <div className="card flush">
            <button
              type="button"
              className="row"
              style={{ width: '100%', textAlign: 'left', cursor: 'pointer' }}
              onClick={() => onOpenAudit(liability)}
            >
              <span className="tile">
                <Icon name="file-text" />
              </span>
              <span className="grow">
                <span className="rt">Riwayat perubahan</span>
                <span className="rs">Jejak audit kewajiban ini</span>
              </span>
              <Icon name="chevron-right" size="s" className="chev" />
            </button>
          </div>
        </div>
      ) : null}
    </BottomSheet>
  )
}

// ---------------------------------------------------------------------------
// Pay Liability Sheet (hutang-bayar)
// ---------------------------------------------------------------------------

interface PayLiabilitySheetProps {
  liability: LiabilityView | null
  accounts: AccountView[]
  today: string
  onClose: () => void
  onPaid: () => void
}

export function PayLiabilitySheet({
  liability,
  accounts,
  today,
  onClose,
  onPaid,
}: PayLiabilitySheetProps) {
  return (
    <BottomSheet
      open={Boolean(liability)}
      onClose={onClose}
      title="Catat pembayaran"
      testId="sheet-pay-liability"
    >
      {liability ? (
        <PayLiabilityForm
          key={`${liability.id}:${liability.revision}`}
          liability={liability}
          accounts={accounts}
          today={today}
          onClose={onClose}
          onPaid={onPaid}
        />
      ) : null}
    </BottomSheet>
  )
}

function PayLiabilityForm({
  liability,
  accounts,
  today,
  onClose,
  onPaid,
}: Omit<PayLiabilitySheetProps, 'liability'> & { liability: LiabilityView }) {
  const { show } = useToast()
  const activeAccounts = accounts.filter((a) => a.status === 'active' && !a.isDedicatedPocket)
  const [accountId, setAccountId] = useState(activeAccounts[0]?.id ?? '')
  const [principalAmount, setPrincipalAmount] = useState('')
  const [feeAmount, setFeeAmount] = useState('0')
  const [feeBudgetItemId, setFeeBudgetItemId] = useState('')
  const [occurredOn, setOccurredOn] = useState(today)
  const [note, setNote] = useState('')
  const [detailItems, setDetailItems] = useState<Array<{ id: string; name: string }>>([])
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (!occurredOn) return
    const month = occurredOn.slice(0, 7)
    let active = true
    apiFetch<BudgetWorkspace>(`/api/budget?month=${encodeURIComponent(month)}`)
      .then((res) => {
        if (!active) return
        const items = res.items
          .filter((item) => item.mode === 'detail' && item.kind !== 'goal_deposit')
          .map((item) => ({ id: item.id, name: item.name }))
        setDetailItems(items)
        setFeeBudgetItemId((prev) =>
          items.length > 0 && !items.some((i) => i.id === prev) ? items[0]!.id : prev,
        )
      })
      .catch(() => {
        if (active) setDetailItems([])
      })
    return () => {
      active = false
    }
  }, [occurredOn])

  const parsedPrincipal = parseRupiah(principalAmount) ?? 0
  const parsedFee = parseRupiah(feeAmount) ?? 0

  async function handleSubmit(e: FormEvent) {
    e.preventDefault()
    if (!accountId) {
      setError('Pilih rekening pembayar.')
      return
    }
    if (parsedPrincipal <= 0) {
      setError('Nominal pokok dibayar wajib lebih dari Rp0.')
      return
    }
    if (parsedFee > 0 && !feeBudgetItemId) {
      setError('Pilih pos budget detail untuk mencatat biaya atau bunga.')
      return
    }

    setSaving(true)
    setError(null)
    try {
      await apiFetch(`/api/liabilities/${liability.id}/payments`, {
        method: 'POST',
        body: {
          operationId: freshPhase4OperationId('debt-pay'),
          accountId,
          principalAmount: parsedPrincipal,
          feeAmount: parsedFee,
          feeBudgetItemId: parsedFee > 0 ? feeBudgetItemId : null,
          occurredOn,
          note: note.trim() || null,
        },
      })
      show(`Pembayaran "${liability.name}" tercatat.`, 'success')
      onPaid()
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
            <label className="fl" htmlFor="pay-account">
              Bayar dari rekening
            </label>
            <select
              id="pay-account"
              className="in"
              value={accountId}
              onChange={(e) => setAccountId(e.target.value)}
              required
            >
              {activeAccounts.map((acc) => (
                <option key={acc.id} value={acc.id}>
                  {acc.name} ({formatRupiah(acc.cachedBalance)})
                </option>
              ))}
            </select>
          </div>

          <div className="f">
            <label className="fl" htmlFor="pay-principal">
              Pokok dibayar
            </label>
            <div className="in amt num">
              <span className="cur">Rp</span>
              <input
                id="pay-principal"
                className="grow"
                type="text"
                inputMode="numeric"
                placeholder="0"
                value={principalAmount}
                onChange={(e) => setPrincipalAmount(formatRupiahInput(e.target.value))}
                required
              />
            </div>
            <p className="hint">Sisa pokok saat ini: {formatRupiah(liability.currentBalance)}</p>
          </div>

          <div className="f">
            <label className="fl" htmlFor="pay-fee">
              Biaya / bunga <span className="opt">(opsional)</span>
            </label>
            <div className="in amt num">
              <span className="cur">Rp</span>
              <input
                id="pay-fee"
                className="grow"
                type="text"
                inputMode="numeric"
                value={feeAmount}
                onChange={(e) => setFeeAmount(formatRupiahInput(e.target.value))}
              />
            </div>
          </div>

          {parsedFee > 0 ? (
            <div className="f">
              <label className="fl" htmlFor="pay-fee-item">
                Pos budget untuk biaya/bunga
              </label>
              <select
                id="pay-fee-item"
                className="in"
                value={feeBudgetItemId}
                onChange={(e) => setFeeBudgetItemId(e.target.value)}
              >
                {detailItems.length === 0 ? (
                  <option value="">Tidak ada pos detail di bulan ini</option>
                ) : (
                  detailItems.map((item) => (
                    <option key={item.id} value={item.id}>
                      {item.name}
                    </option>
                  ))
                )}
              </select>
            </div>
          ) : null}

          <div className="f">
            <label className="fl" htmlFor="pay-date">
              Tanggal bayar
            </label>
            <input
              id="pay-date"
              className="in"
              type="date"
              value={occurredOn}
              onChange={(e) => setOccurredOn(e.target.value)}
              required
            />
          </div>

          <div className="f">
            <label className="fl" htmlFor="pay-note">
              Catatan <span className="opt">(opsional)</span>
            </label>
            <textarea
              id="pay-note"
              className="in area"
              placeholder="Mis. Cicilan bulan Desember"
              value={note}
              onChange={(e) => setNote(e.target.value)}
              maxLength={500}
            />
          </div>

          <p className="note">
            <Icon name="info" size="s" />
            <span>
              Pembayaran pokok mengurangi saldo kas dan kewajiban. Hanya biaya atau bunga yang masuk belanja budget.
            </span>
          </p>

          {error ? <p className="err">{error}</p> : null}

          <button type="submit" className="btn pri" disabled={saving}>
            {saving ? 'Menyimpan...' : 'Simpan pembayaran'}
          </button>
        </form>
  )
}

// ---------------------------------------------------------------------------
// Update Liability Snapshot Sheet
// ---------------------------------------------------------------------------

interface LiabilitySnapshotSheetProps {
  liability: LiabilityView | null
  today: string
  onClose: () => void
  onUpdated: () => void
}

export function LiabilitySnapshotSheet({
  liability,
  today,
  onClose,
  onUpdated,
}: LiabilitySnapshotSheetProps) {
  return (
    <BottomSheet
      open={Boolean(liability)}
      onClose={onClose}
      title="Perbarui sisa kewajiban"
      testId="sheet-liability-snapshot"
    >
      {liability ? (
        <LiabilitySnapshotForm
          key={`${liability.id}:${liability.revision}`}
          liability={liability}
          today={today}
          onClose={onClose}
          onUpdated={onUpdated}
        />
      ) : null}
    </BottomSheet>
  )
}

function LiabilitySnapshotForm({
  liability,
  today,
  onClose,
  onUpdated,
}: Omit<LiabilitySnapshotSheetProps, 'liability'> & { liability: LiabilityView }) {
  const { show } = useToast()
  const [balance, setBalance] = useState(formatRupiahInput(String(liability.currentBalance)))
  const [valuedOn, setValuedOn] = useState(today)
  const [note, setNote] = useState('')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)

  async function handleSubmit(e: FormEvent) {
    e.preventDefault()
    const parsed = parseRupiah(balance)
    if (parsed === null || parsed < 0) {
      setError('Sisa pokok tidak valid.')
      return
    }
    setSaving(true)
    setError(null)
    try {
      await apiFetch<LiabilitySnapshotResult>(`/api/liabilities/${liability.id}/snapshots`, {
        method: 'POST',
        body: {
          operationId: freshPhase4OperationId('debt-snap'),
          balance: parsed,
          valuedOn,
          note: note.trim() || null,
        },
      })
      show(`Sisa kewajiban "${liability.name}" diperbarui.`, 'success')
      onUpdated()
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
            <label className="fl" htmlFor="snap-balance">
              Sisa pokok terbaru
            </label>
            <div className="in amt num">
              <span className="cur">Rp</span>
              <input
                id="snap-balance"
                className="grow"
                type="text"
                inputMode="numeric"
                value={balance}
                onChange={(e) => setBalance(formatRupiahInput(e.target.value))}
                required
              />
            </div>
          </div>

          <div className="f">
            <label className="fl" htmlFor="snap-date">
              Tanggal pencatatan
            </label>
            <input
              id="snap-date"
              className="in"
              type="date"
              value={valuedOn}
              onChange={(e) => setValuedOn(e.target.value)}
              required
            />
          </div>

          <div className="f">
            <label className="fl" htmlFor="snap-note">
              Catatan <span className="opt">(opsional)</span>
            </label>
            <textarea
              id="snap-note"
              className="in area"
              placeholder="Tambahkan catatan"
              value={note}
              onChange={(e) => setNote(e.target.value)}
              maxLength={500}
            />
          </div>

          {error ? <p className="err">{error}</p> : null}

          <button type="submit" className="btn pri" disabled={saving}>
            {saving ? 'Menyimpan...' : 'Simpan pembaruan'}
          </button>
        </form>
  )
}
