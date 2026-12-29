import { useState, type FormEvent } from 'react'
import { Icon } from '@/components/icon'
import { useToast } from '@/components/providers/toast-provider'
import { BottomSheet } from '@/components/ui/bottom-sheet'
import { apiFetch, errorMessage } from '@/lib/api'
import { cx } from '@/lib/cx'
import { formatDateShort, formatMonthShort } from '@/lib/format-date'
import { formatRupiah, formatRupiahInput, parseRupiah } from '@/shared/format'
import type { MemberSummary } from '@/shared/auth'
import { freshOperationId, type BudgetItemView } from '@/shared/phase3'
import {
  freshPhase4OperationId,
  type GoalsWorkspaceAccount,
  type GoalView,
} from '@/shared/phase4'

// ---------------------------------------------------------------------------
// Create / Edit Goal Sheet (tujuan-baru.html)
// ---------------------------------------------------------------------------

interface GoalFormSheetProps {
  open: boolean
  goal: GoalView | null
  members: MemberSummary[]
  onClose: () => void
  onSaved: () => void
}

export function GoalFormSheet({ open, goal, members, onClose, onSaved }: GoalFormSheetProps) {
  if (!open) {
    return (
      <BottomSheet open={false} onClose={onClose} title="Tambah tujuan">
        <div />
      </BottomSheet>
    )
  }
  return (
    <GoalFormSheetBody
      key={goal ? `${goal.id}-${goal.revision}` : 'new'}
      goal={goal}
      members={members}
      onClose={onClose}
      onSaved={onSaved}
    />
  )
}

function GoalFormSheetBody({
  goal,
  members,
  onClose,
  onSaved,
}: {
  goal: GoalView | null
  members: MemberSummary[]
  onClose: () => void
  onSaved: () => void
}) {
  const { show } = useToast()
  const isEdit = Boolean(goal)
  const [name, setName] = useState(goal?.name ?? '')
  const [targetAmountInput, setTargetAmountInput] = useState(
    goal?.targetAmount ? formatRupiahInput(String(goal.targetAmount)) : '',
  )
  const [targetDate, setTargetDate] = useState(goal?.targetDate ?? '')
  const [ownerUserId, setOwnerUserId] = useState(goal?.ownerUserId ?? '')
  const [note, setNote] = useState(goal?.note ?? '')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  async function handleSubmit(e: FormEvent) {
    e.preventDefault()
    if (!name.trim()) {
      setError('Nama tujuan wajib diisi.')
      return
    }
    const parsedTarget = targetAmountInput.trim() ? parseRupiah(targetAmountInput) : null
    if (targetAmountInput.trim() && (parsedTarget === null || parsedTarget <= 0)) {
      setError('Target nominal harus lebih dari Rp0.')
      return
    }
    setBusy(true)
    setError(null)
    try {
      if (isEdit && goal) {
        await apiFetch(`/api/goals/${goal.id}`, {
          method: 'PATCH',
          body: {
            baseRevision: goal.revision,
            name: name.trim(),
            targetAmount: parsedTarget,
            targetDate: targetDate.trim() || null,
            ownerUserId: ownerUserId || null,
            note: note.trim() || null,
            operationId: freshPhase4OperationId(),
          },
        })
        show('Tujuan diperbarui', 'check')
      } else {
        await apiFetch('/api/goals', {
          method: 'POST',
          body: {
            name: name.trim(),
            targetAmount: parsedTarget,
            targetDate: targetDate.trim() || null,
            ownerUserId: ownerUserId || null,
            note: note.trim() || null,
            operationId: freshPhase4OperationId(),
          },
        })
        show('Tujuan ditambahkan', 'check')
      }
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
      open
      onClose={onClose}
      title={isEdit ? 'Ubah tujuan' : 'Tambah tujuan'}
      testId="sheet-goal-form"
    >
      <form onSubmit={handleSubmit} className="col">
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
          <label className="fl" htmlFor="goal-name">
            Nama tujuan
          </label>
          <div className="in">
            <input
              id="goal-name"
              type="text"
              placeholder="Contoh: Dana pendidikan"
              value={name}
              data-testid="goal-form-name"
              onChange={(e) => setName(e.target.value)}
            />
          </div>
        </div>

        <div className="f">
          <label className="fl" htmlFor="goal-target">
            Target nominal <span className="opt">(opsional)</span>
          </label>
          <div className="in amt num">
            <span className="cur">Rp</span>
            <input
              id="goal-target"
              type="text"
              inputMode="numeric"
              placeholder="0"
              value={targetAmountInput}
              data-testid="goal-form-target"
              onChange={(e) => setTargetAmountInput(formatRupiahInput(e.target.value))}
            />
          </div>
          <p className="hint">Kosongkan jika hanya ingin menabung tanpa persentase.</p>
        </div>

        <div className="f">
          <label className="fl" htmlFor="goal-date">
            Target tanggal <span className="opt">(opsional)</span>
          </label>
          <div className="in">
            <Icon name="calendar" />
            <input
              id="goal-date"
              type="date"
              value={targetDate}
              onChange={(e) => setTargetDate(e.target.value)}
            />
          </div>
        </div>

        <div className="f">
          <label className="fl" htmlFor="goal-owner">
            Penanggung jawab <span className="opt">(opsional)</span>
          </label>
          <div className="in sel2">
            <select
              id="goal-owner"
              className="grow"
              value={ownerUserId}
              onChange={(e) => setOwnerUserId(e.target.value)}
              style={{ border: 0, background: 'transparent', font: 'inherit', color: 'inherit', outline: 'none', width: '100%' }}
            >
              <option value="">Bersama</option>
              {members.map((m) => (
                <option key={m.userId} value={m.userId}>
                  {m.name}
                </option>
              ))}
            </select>
          </div>
        </div>

        <div className="f">
          <label className="fl" htmlFor="goal-note">
            Catatan <span className="opt">(opsional)</span>
          </label>
          <div className="in">
            <input
              id="goal-note"
              type="text"
              placeholder="Tambahkan catatan"
              value={note}
              onChange={(e) => setNote(e.target.value)}
            />
          </div>
        </div>

        <p className="note">
          <Icon name="info" size="s" />
          <span>Dana nyata ditambahkan lewat alokasi dari rekening tercatat.</span>
        </p>

        <div className="acts">
          <button type="submit" className="btn" disabled={busy} data-testid="goal-form-submit">
            {busy ? 'Menyimpan...' : 'Simpan tujuan'}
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
// Goal Detail Sheet (tujuan-rumah.html / tujuan-darurat.html)
// ---------------------------------------------------------------------------

interface GoalDetailSheetProps {
  goal: GoalView | null
  accounts: GoalsWorkspaceAccount[]
  onClose: () => void
  onEdit: (goal: GoalView) => void
  onAllocate: (goal: GoalView) => void
  onUse: (goal: GoalView) => void
  onRelease: (goal: GoalView) => void
  onComplete: (goal: GoalView) => void
}

export function GoalDetailSheet({
  goal,
  accounts,
  onClose,
  onEdit,
  onAllocate,
  onUse,
  onRelease,
  onComplete,
}: GoalDetailSheetProps) {
  if (!goal) {
    return (
      <BottomSheet open={false} onClose={onClose} title="Detail tujuan">
        <div />
      </BottomSheet>
    )
  }

  const pct = goal.progressPercent !== null ? Math.min(100, Math.round(goal.progressPercent)) : null
  const primaryAccount = accounts.find((a) => goal.backingAccountIds.includes(a.id)) ?? null
  const deposit = goal.depositPlan
  const depositMonthShort = formatMonthShort(deposit.month)
  const depositPct =
    deposit.plannedAmount > 0
      ? Math.min(100, Math.round((deposit.actualAllocatedAmount / deposit.plannedAmount) * 100))
      : 0

  return (
    <BottomSheet
      open
      onClose={onClose}
      title={goal.name}
      testId="sheet-goal-detail"
      actions={
        goal.status === 'active' ? (
          <div style={{ display: 'flex', gap: 8 }}>
            <button type="button" className="btn sec2" onClick={() => onEdit(goal)}>
              <Icon name="pencil" />
              <span>Ubah</span>
            </button>
            <button
              type="button"
              className="btn"
              data-testid="goal-detail-allocate"
              onClick={() => onAllocate(goal)}
            >
              <Icon name="plus" />
              <span>Alokasikan</span>
            </button>
          </div>
        ) : (
          <button type="button" className="btn sec2" onClick={onClose}>
            Tutup
          </button>
        )
      }
    >
      <div className="card">
        <div>
          <span className="lbl">Dana dialokasikan saat ini</span>
          <div className="big num" style={{ marginTop: 6 }}>
            {formatRupiah(goal.allocatedAmount)}
          </div>
        </div>
        {pct !== null && goal.targetAmount !== null ? (
          <>
            <div className="bar" role="img" aria-label={`Progres: ${pct}%`}>
              <i style={{ width: `${pct}%` }} />
            </div>
            <div className="hrow">
              <span className="sm b">{pct}% tercapai</span>
              <span className="sm muted num">Target {formatRupiah(goal.targetAmount)}</span>
            </div>
          </>
        ) : (
          <span className="bdg" style={{ alignSelf: 'flex-start' }}>
            Tanpa target nominal
          </span>
        )}
        {primaryAccount ? (
          <p className="xs muted">
            Sumber: {goal.backingAccountNames.join(', ')}
          </p>
        ) : null}
      </div>

      {goal.status === 'active' && goal.allocations.length > 0 ? (
        <div className="btns">
          <button
            type="button"
            className="btn sec2 sm3"
            data-testid="goal-detail-use"
            onClick={() => onUse(goal)}
          >
            Pakai dana
          </button>
          <button
            type="button"
            className="btn sec2 sm3"
            data-testid="goal-detail-release"
            onClick={() => onRelease(goal)}
          >
            Lepaskan
          </button>
        </div>
      ) : null}

      {deposit.status !== 'no_plan' ? (
        <div className="card">
          <div className="hrow">
            <h3>Setoran {depositMonthShort}</h3>
            <span
              className={cx(
                'bdg',
                deposit.status === 'complete' ? 'g' : deposit.status === 'partial' ? 'w' : 'o',
              )}
            >
              {deposit.status === 'complete'
                ? 'Tercapai'
                : deposit.status === 'partial'
                  ? 'Sebagian'
                  : 'Belum disetor'}
            </span>
          </div>
          <div className="grid2">
            <div className="stat">
              <span className="k">Rencana setoran</span>
              <span className="v">{formatRupiah(deposit.plannedAmount)}</span>
            </div>
            <div className="stat">
              <span className="k">Aktual dialokasikan</span>
              <span className="v">{formatRupiah(deposit.actualAllocatedAmount)}</span>
            </div>
          </div>
          <div className="bar a" role="img" aria-label={`Setoran: ${depositPct}%`}>
            <i style={{ width: `${depositPct}%` }} />
          </div>
          <p className="note">
            <Icon name="info" size="s" />
            <span>Bagian yang belum disetor tetap rencana dan tidak menambah progres.</span>
          </p>
        </div>
      ) : null}

      {goal.allocations.length > 0 ? (
        <div className="col" style={{ gap: 8 }}>
          <span className="lbl">Alokasi per rekening</span>
          <div className="card flush">
            {goal.allocations.map((alloc) => (
              <div key={alloc.id} className="row">
                <span className="tile g">
                  <Icon name="wallet" />
                </span>
                <div className="grow">
                  <div className="rt">{alloc.accountName}</div>
                  <div className="rs">Diperbarui {formatDateShort(alloc.lastActivityAt)}</div>
                </div>
                <div className="rr">
                  <span className="v b">{formatRupiah(alloc.amount)}</span>
                </div>
              </div>
            ))}
          </div>
        </div>
      ) : null}

      <div className="card">
        <div className="kvs">
          <div className="kv">
            <span className="k">Penanggung jawab</span>
            <span className="v t">{goal.ownerName}</span>
          </div>
          {goal.targetDate ? (
            <div className="kv">
              <span className="k">Target tanggal</span>
              <span className="v t">{formatDateShort(goal.targetDate)}</span>
            </div>
          ) : null}
          {goal.note ? (
            <div className="kv">
              <span className="k">Catatan</span>
              <span className="v t">{goal.note}</span>
            </div>
          ) : null}
        </div>
      </div>

      {goal.status === 'active' ? (
        <div className="card flush">
          <button
            type="button"
            className="row"
            style={{ width: '100%', textAlign: 'left' }}
            data-testid="goal-detail-complete"
            onClick={() => onComplete(goal)}
          >
            <span className="tile">
              <Icon name="circle-check" />
            </span>
            <div className="grow">
              <div className="rt">Tandai selesai</div>
              <div className="rs">Histori tetap tersimpan</div>
            </div>
            <Icon name="chevron-right" size="s" className="chev" />
          </button>
        </div>
      ) : null}
    </BottomSheet>
  )
}

// ---------------------------------------------------------------------------
// Allocate Sheet (alokasi.html / alokasi-pindah.html / alokasi-lebih.html)
// ---------------------------------------------------------------------------

interface GoalAllocateSheetProps {
  goal: GoalView | null
  accounts: GoalsWorkspaceAccount[]
  today: string
  onClose: () => void
  onSaved: () => void
}

export function GoalAllocateSheet({
  goal,
  accounts,
  today,
  onClose,
  onSaved,
}: GoalAllocateSheetProps) {
  if (!goal) {
    return (
      <BottomSheet open={false} onClose={onClose} title="Alokasikan dana">
        <div />
      </BottomSheet>
    )
  }
  return (
    <GoalAllocateSheetBody
      key={goal.id}
      goal={goal}
      accounts={accounts}
      today={today}
      onClose={onClose}
      onSaved={onSaved}
    />
  )
}

function GoalAllocateSheetBody({
  goal,
  accounts,
  today,
  onClose,
  onSaved,
}: {
  goal: GoalView
  accounts: GoalsWorkspaceAccount[]
  today: string
  onClose: () => void
  onSaved: () => void
}) {
  const { show } = useToast()
  const activeAccounts = accounts.filter((a) => a.status === 'active')
  const [accountId, setAccountId] = useState(
    () => goal.backingAccountIds[0] ?? activeAccounts[0]?.id ?? '',
  )
  const [amountInput, setAmountInput] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const selectedAccount = activeAccounts.find((a) => a.id === accountId) ?? null
  const parsedAmount = parseRupiah(amountInput)
  const exceedsAvailable =
    selectedAccount !== null &&
    parsedAmount !== null &&
    parsedAmount > selectedAccount.availableAmount

  async function handleSubmit(e: FormEvent) {
    e.preventDefault()
    if (!selectedAccount) {
      setError('Pilih rekening sumber terlebih dahulu.')
      return
    }
    if (parsedAmount === null || parsedAmount <= 0) {
      setError('Nominal alokasi harus lebih dari Rp0.')
      return
    }
    if (exceedsAvailable) {
      setError(
        `Dana tersedia di ${selectedAccount.name} hanya ${formatRupiah(selectedAccount.availableAmount)}.`,
      )
      return
    }
    setBusy(true)
    setError(null)
    try {
      await apiFetch(`/api/goals/${goal.id}/allocations`, {
        method: 'POST',
        body: {
          accountId: selectedAccount.id,
          amount: parsedAmount,
          operationId: freshOperationId(),
        },
      })
      show('Dana dialokasikan ke tujuan', 'check')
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
      open
      onClose={onClose}
      title="Alokasikan dana"
      testId="sheet-goal-allocate"
    >
      <form onSubmit={handleSubmit} className="col">
        {error ? (
          <div className="ban r" role="alert">
            <Icon name="triangle-alert" />
            <div className="grow">
              <b>Gagal mengalokasikan</b>
              <p>{error}</p>
            </div>
          </div>
        ) : null}

        {exceedsAvailable && selectedAccount ? (
          <div className="ban w" role="status">
            <Icon name="triangle-alert" />
            <div className="grow">
              <b>Melebihi dana belum dialokasikan</b>
              <p>
                Dana belum dialokasikan di {selectedAccount.name} adalah{' '}
                {formatRupiah(selectedAccount.availableAmount)}.
              </p>
            </div>
          </div>
        ) : null}

        <div className="f">
          <label className="fl" htmlFor="alloc-account">
            Rekening sumber
          </label>
          <div className="in sel2">
            <select
              id="alloc-account"
              className="grow"
              value={accountId}
              onChange={(e) => setAccountId(e.target.value)}
              style={{ border: 0, background: 'transparent', font: 'inherit', color: 'inherit', outline: 'none', width: '100%' }}
            >
              {activeAccounts.map((acc) => (
                <option key={acc.id} value={acc.id}>
                  {acc.name} (tersedia {formatRupiah(acc.availableAmount)})
                </option>
              ))}
            </select>
          </div>
          {selectedAccount ? (
            <p className="hint">
              Dana belum dialokasikan: {formatRupiah(selectedAccount.availableAmount)}
            </p>
          ) : null}
        </div>

        <div className="f">
          <label className="fl" htmlFor="alloc-amount">
            Nominal alokasi
          </label>
          <div className="in amt num">
            <span className="cur">Rp</span>
            <input
              id="alloc-amount"
              type="text"
              inputMode="numeric"
              placeholder="0"
              value={amountInput}
              data-testid="goal-allocate-amount"
              onChange={(e) => setAmountInput(formatRupiahInput(e.target.value))}
            />
          </div>
        </div>

        {selectedAccount ? (
          <div className="card tint">
            <h3>Dampak</h3>
            <div className="kvs">
              <div className="kv">
                <span className="k">Dana {goal.name}</span>
                <span className="v t">
                  {formatRupiah(goal.allocatedAmount)} →{' '}
                  {formatRupiah(goal.allocatedAmount + (parsedAmount ?? 0))}
                </span>
              </div>
              <div className="kv">
                <span className="k">Sisa belum dialokasikan</span>
                <span className="v">
                  {formatRupiah(Math.max(0, selectedAccount.availableAmount - (parsedAmount ?? 0)))}
                </span>
              </div>
              <div className="kv">
                <span className="k">Belanja</span>
                <span className="v">Tidak berubah</span>
              </div>
              <div className="kv">
                <span className="k">Total aset</span>
                <span className="v">Tidak berubah</span>
              </div>
            </div>
            <p className="note">
              <Icon name="info" size="s" />
              <span>
                Uang tetap di {selectedAccount.name} ({formatDateShort(today)}), hanya ditandai untuk{' '}
                {goal.name}.
              </span>
            </p>
          </div>
        ) : null}

        <div className="acts">
          <button
            type="submit"
            className="btn"
            disabled={busy || exceedsAvailable}
            data-testid="goal-allocate-submit"
          >
            {busy
              ? 'Menyimpan...'
              : parsedAmount && parsedAmount > 0
                ? `Alokasikan ${formatRupiah(parsedAmount)}`
                : 'Alokasikan dana'}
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
// Use Goal Funds Sheet (pakai.html)
// ---------------------------------------------------------------------------

interface GoalUseSheetProps {
  goal: GoalView | null
  detailItems: BudgetItemView[]
  today: string
  onClose: () => void
  onSaved: () => void
}

export function GoalUseSheet({ goal, detailItems, today, onClose, onSaved }: GoalUseSheetProps) {
  if (!goal) {
    return (
      <BottomSheet open={false} onClose={onClose} title="Pakai dana">
        <div />
      </BottomSheet>
    )
  }
  return (
    <GoalUseSheetBody
      key={goal.id}
      goal={goal}
      detailItems={detailItems}
      today={today}
      onClose={onClose}
      onSaved={onSaved}
    />
  )
}

function GoalUseSheetBody({
  goal,
  detailItems,
  today,
  onClose,
  onSaved,
}: {
  goal: GoalView
  detailItems: BudgetItemView[]
  today: string
  onClose: () => void
  onSaved: () => void
}) {
  const { show } = useToast()
  const [allocationId, setAllocationId] = useState(goal.allocations[0]?.id ?? '')
  const [amountInput, setAmountInput] = useState('')
  const [budgetItemId, setBudgetItemId] = useState('')
  const [occurredOn, setOccurredOn] = useState(today)
  const [description, setDescription] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const selectedAllocation = goal.allocations.find((a) => a.id === allocationId) ?? null
  const parsedAmount = parseRupiah(amountInput)

  async function handleSubmit(e: FormEvent) {
    e.preventDefault()
    if (!selectedAllocation) {
      setError('Pilih rekening sumber alokasi.')
      return
    }
    if (parsedAmount === null || parsedAmount <= 0) {
      setError('Nominal pemakaian harus lebih dari Rp0.')
      return
    }
    if (parsedAmount > selectedAllocation.amount) {
      setError(
        `Alokasi di ${selectedAllocation.accountName} hanya ${formatRupiah(selectedAllocation.amount)}.`,
      )
      return
    }
    setBusy(true)
    setError(null)
    try {
      await apiFetch(`/api/goals/${goal.id}/use`, {
        method: 'POST',
        body: {
          allocationId: selectedAllocation.id,
          baseRevision: selectedAllocation.revision,
          amount: parsedAmount,
          occurredOn,
          budgetItemId: budgetItemId || null,
          description: description.trim() || `Pemakaian dana ${goal.name}`,
          operationId: freshOperationId(),
        },
      })
      show('Pemakaian dana tujuan dicatat', 'check')
      onSaved()
      onClose()
    } catch (err) {
      setError(errorMessage(err))
    } finally {
      setBusy(false)
    }
  }

  return (
    <BottomSheet open onClose={onClose} title="Pakai dana" testId="sheet-goal-use">
      <form onSubmit={handleSubmit} className="col">
        {error ? (
          <div className="ban r" role="alert">
            <Icon name="triangle-alert" />
            <div className="grow">
              <b>Gagal mencatat pemakaian</b>
              <p>{error}</p>
            </div>
          </div>
        ) : null}

        <div className="f">
          <label className="fl" htmlFor="use-alloc">
            Sumber alokasi
          </label>
          <div className="in sel2">
            <select
              id="use-alloc"
              className="grow"
              value={allocationId}
              onChange={(e) => setAllocationId(e.target.value)}
              style={{ border: 0, background: 'transparent', font: 'inherit', color: 'inherit', outline: 'none', width: '100%' }}
            >
              {goal.allocations.map((alloc) => (
                <option key={alloc.id} value={alloc.id}>
                  {alloc.accountName} ({formatRupiah(alloc.amount)})
                </option>
              ))}
            </select>
          </div>
        </div>

        <div className="f">
          <label className="fl" htmlFor="use-amount">
            Nominal dipakai
          </label>
          <div className="in amt num">
            <span className="cur">Rp</span>
            <input
              id="use-amount"
              type="text"
              inputMode="numeric"
              placeholder="0"
              value={amountInput}
              onChange={(e) => setAmountInput(formatRupiahInput(e.target.value))}
            />
          </div>
        </div>

        <div className="f">
          <label className="fl" htmlFor="use-item">
            Dicatat ke pos budget <span className="opt">(opsional)</span>
          </label>
          <div className="in sel2">
            <select
              id="use-item"
              className="grow"
              value={budgetItemId}
              onChange={(e) => setBudgetItemId(e.target.value)}
              style={{ border: 0, background: 'transparent', font: 'inherit', color: 'inherit', outline: 'none', width: '100%' }}
            >
              <option value="">Tidak dihubungkan ke pos budget</option>
              {detailItems.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.name}
                </option>
              ))}
            </select>
          </div>
          <p className="hint">Pengeluaran dicatat satu kali.</p>
        </div>

        <div className="f">
          <label className="fl" htmlFor="use-date">
            Tanggal
          </label>
          <div className="in">
            <Icon name="calendar" />
            <input
              id="use-date"
              type="date"
              value={occurredOn}
              onChange={(e) => setOccurredOn(e.target.value)}
            />
          </div>
        </div>

        <div className="f">
          <label className="fl" htmlFor="use-desc">
            Catatan <span className="opt">(opsional)</span>
          </label>
          <div className="in">
            <input
              id="use-desc"
              type="text"
              placeholder="Contoh: Tiket kereta"
              value={description}
              onChange={(e) => setDescription(e.target.value)}
            />
          </div>
        </div>

        <div className="card tint">
          <div className="kvs">
            <div className="kv">
              <span className="k">Alokasi {goal.name}</span>
              <span className="v">−{formatRupiah(parsedAmount ?? 0)}</span>
            </div>
            {selectedAllocation ? (
              <div className="kv">
                <span className="k">Saldo {selectedAllocation.accountName}</span>
                <span className="v">−{formatRupiah(parsedAmount ?? 0)}</span>
              </div>
            ) : null}
            <div className="kv tot">
              <span className="k">Pengeluaran tercatat</span>
              <span className="v">{formatRupiah(parsedAmount ?? 0)}</span>
            </div>
          </div>
        </div>

        <div className="acts">
          <button type="submit" className="btn" disabled={busy}>
            {busy ? 'Menyimpan...' : 'Catat pemakaian'}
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
// Release Allocation Sheet (lepas.html)
// ---------------------------------------------------------------------------

interface GoalReleaseSheetProps {
  goal: GoalView | null
  onClose: () => void
  onSaved: () => void
}

export function GoalReleaseSheet({ goal, onClose, onSaved }: GoalReleaseSheetProps) {
  if (!goal) {
    return (
      <BottomSheet open={false} onClose={onClose} title="Lepaskan alokasi">
        <div />
      </BottomSheet>
    )
  }
  return <GoalReleaseSheetBody key={goal.id} goal={goal} onClose={onClose} onSaved={onSaved} />
}

function GoalReleaseSheetBody({
  goal,
  onClose,
  onSaved,
}: {
  goal: GoalView
  onClose: () => void
  onSaved: () => void
}) {
  const { show } = useToast()
  const [allocationId, setAllocationId] = useState(goal.allocations[0]?.id ?? '')
  const [amountInput, setAmountInput] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const selectedAllocation = goal.allocations.find((a) => a.id === allocationId) ?? null
  const parsedAmount = amountInput.trim() ? parseRupiah(amountInput) : selectedAllocation?.amount ?? 0

  async function handleSubmit(e: FormEvent) {
    e.preventDefault()
    if (!selectedAllocation) {
      setError('Pilih alokasi yang akan dilepaskan.')
      return
    }
    if (parsedAmount === null || parsedAmount <= 0) {
      setError('Nominal dilepaskan harus lebih dari Rp0.')
      return
    }
    if (parsedAmount > selectedAllocation.amount) {
      setError(
        `Maksimal yang bisa dilepaskan adalah ${formatRupiah(selectedAllocation.amount)}.`,
      )
      return
    }
    setBusy(true)
    setError(null)
    try {
      await apiFetch(`/api/goals/${goal.id}/allocations/${selectedAllocation.id}/release`, {
        method: 'POST',
        body: {
          baseRevision: selectedAllocation.revision,
          amount: parsedAmount === selectedAllocation.amount ? null : parsedAmount,
          operationId: freshOperationId(),
        },
      })
      show('Alokasi dana dilepaskan', 'check')
      onSaved()
      onClose()
    } catch (err) {
      setError(errorMessage(err))
    } finally {
      setBusy(false)
    }
  }

  return (
    <BottomSheet open onClose={onClose} title="Lepaskan alokasi" testId="sheet-goal-release">
      <form onSubmit={handleSubmit} className="col">
        {error ? (
          <div className="ban r" role="alert">
            <Icon name="triangle-alert" />
            <div className="grow">
              <b>Gagal melepaskan alokasi</b>
              <p>{error}</p>
            </div>
          </div>
        ) : null}

        <div className="f">
          <label className="fl" htmlFor="rel-alloc">
            Rekening sumber
          </label>
          <div className="in sel2">
            <select
              id="rel-alloc"
              className="grow"
              value={allocationId}
              onChange={(e) => setAllocationId(e.target.value)}
              style={{ border: 0, background: 'transparent', font: 'inherit', color: 'inherit', outline: 'none', width: '100%' }}
            >
              {goal.allocations.map((alloc) => (
                <option key={alloc.id} value={alloc.id}>
                  {alloc.accountName} ({formatRupiah(alloc.amount)})
                </option>
              ))}
            </select>
          </div>
        </div>

        <div className="f">
          <label className="fl" htmlFor="rel-amount">
            Nominal dilepaskan <span className="opt">(kosongkan untuk lepas semua)</span>
          </label>
          <div className="in amt num">
            <span className="cur">Rp</span>
            <input
              id="rel-amount"
              type="text"
              inputMode="numeric"
              placeholder={
                selectedAllocation ? formatRupiahInput(String(selectedAllocation.amount)) : '0'
              }
              value={amountInput}
              onChange={(e) => setAmountInput(formatRupiahInput(e.target.value))}
            />
          </div>
        </div>

        {selectedAllocation ? (
          <div className="card tint">
            <div className="kvs">
              <div className="kv">
                <span className="k">Alokasi {goal.name}</span>
                <span className="v">
                  {formatRupiah(Math.max(0, goal.allocatedAmount - (parsedAmount ?? 0)))}
                </span>
              </div>
              <div className="kv">
                <span className="k">Saldo {selectedAllocation.accountName}</span>
                <span className="v">Tetap</span>
              </div>
              <div className="kv">
                <span className="k">Pengeluaran</span>
                <span className="v">Tidak ada</span>
              </div>
            </div>
            <p className="note">
              <Icon name="info" size="s" />
              <span>
                Dana kembali menjadi saldo yang belum dialokasikan. Tidak ada yang dibelanjakan.
              </span>
            </p>
          </div>
        ) : null}

        <div className="acts">
          <button type="submit" className="btn" disabled={busy}>
            {busy ? 'Melepaskan...' : 'Lepaskan alokasi'}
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
// Complete Goal Sheet (tandai-selesai.html)
// ---------------------------------------------------------------------------

interface GoalCompleteSheetProps {
  goal: GoalView | null
  onClose: () => void
  onCompleted: () => void
}

export function GoalCompleteSheet({ goal, onClose, onCompleted }: GoalCompleteSheetProps) {
  const { show } = useToast()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  async function handleConfirm() {
    if (!goal) return
    setBusy(true)
    setError(null)
    try {
      await apiFetch(`/api/goals/${goal.id}/complete`, {
        method: 'POST',
        body: {
          baseRevision: goal.revision,
          operationId: freshPhase4OperationId(),
        },
      })
      show('Tujuan ditandai selesai', 'check')
      onCompleted()
      onClose()
    } catch (err) {
      setError(errorMessage(err))
    } finally {
      setBusy(false)
    }
  }

  return (
    <BottomSheet
      open={Boolean(goal)}
      onClose={onClose}
      title="Tandai tujuan selesai?"
      testId="sheet-goal-complete"
      actions={
        <>
          <button
            type="button"
            className="btn"
            disabled={busy}
            data-testid="goal-complete-confirm"
            onClick={handleConfirm}
          >
            {busy ? 'Menyimpan...' : 'Tandai selesai'}
          </button>
          <button type="button" className="btn sec2" onClick={onClose}>
            Batal
          </button>
        </>
      }
    >
      {goal ? (
        <p className="muted">
          {goal.name} akan dipindahkan ke daftar tujuan selesai. Histori alokasi dan catatan tetap
          tersimpan.
        </p>
      ) : null}
      {error ? (
        <div className="ban r" role="alert">
          <Icon name="triangle-alert" />
          <div className="grow">
            <b>Gagal menandai selesai</b>
            <p>{error}</p>
          </div>
        </div>
      ) : null}
    </BottomSheet>
  )
}
