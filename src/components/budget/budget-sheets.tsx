import { Link } from '@tanstack/react-router'
import { useState, type FormEvent } from 'react'
import { Icon } from '@/components/icon'
import { useToast } from '@/components/providers/toast-provider'
import { BottomSheet } from '@/components/ui/bottom-sheet'
import { apiFetch, errorMessage } from '@/lib/api'
import { cx } from '@/lib/cx'
import { formatDateShort, formatMonthLabel } from '@/lib/format-date'
import { formatRupiah, formatRupiahInput, formatRupiahSigned, parseRupiah } from '@/shared/format'
import type { MemberSummary } from '@/shared/auth'
import {
  freshOperationId,
  type BudgetAccountView,
  type BudgetGoalView,
  type BudgetItemKind,
  type BudgetItemMode,
  type BudgetItemView,
} from '@/shared/phase3'

export function itemModeLabel(item: Pick<BudgetItemView, 'kind' | 'mode'>): string {
  if (item.kind === 'goal_deposit') return 'Setoran tujuan'
  if (item.mode === 'detail') return 'Detail'
  if (item.mode === 'summary_pocket') return 'Ringkas · sisa dana'
  return 'Ringkas · total pemakaian'
}

export function itemOwnerLabel(item: Pick<BudgetItemView, 'ownerUserId' | 'ownerName'>): string {
  return item.ownerUserId ? item.ownerName : 'Bersama'
}

// ---------------------------------------------------------------------------
// Create Period Sheet (budget-baru / budget-salin)
// ---------------------------------------------------------------------------

interface CreatePeriodSheetProps {
  open: boolean
  month: string
  periods: Array<{ id: string; month: string; status: string }>
  onClose: () => void
  onCreated: () => void
}

export function CreatePeriodSheet({
  open,
  month,
  periods,
  onClose,
  onCreated,
}: CreatePeriodSheetProps) {
  return (
    <BottomSheet
      open={open}
      onClose={onClose}
      title={`Buat periode ${formatMonthLabel(month)}`}
      testId="sheet-create-period"
    >
      {open ? (
        <CreatePeriodForm
          key={month}
          month={month}
          periods={periods}
          onClose={onClose}
          onCreated={onCreated}
        />
      ) : null}
    </BottomSheet>
  )
}

function CreatePeriodForm({
  month,
  periods,
  onClose,
  onCreated,
}: Omit<CreatePeriodSheetProps, 'open'>) {
  const { show } = useToast()
  const sortedPrevious = [...periods]
    .filter((p) => p.month < month)
    .sort((a, b) => b.month.localeCompare(a.month))
  const [copyFromMonth, setCopyFromMonth] = useState<string>(sortedPrevious[0]?.month ?? '')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)

  async function handleSubmit(e: FormEvent) {
    e.preventDefault()
    setSaving(true)
    setError(null)
    try {
      await apiFetch('/api/budget/periods', {
        method: 'POST',
        body: {
          operationId: freshOperationId('period'),
          month,
          copyFromMonth: copyFromMonth || null,
        },
      })
      show(`Periode ${formatMonthLabel(month)} siap dipakai.`, 'success')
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
      {sortedPrevious.length > 0 ? (
        <div className="f">
          <label className="fl" htmlFor="copy-period-month">
            Salin daftar pos dari
          </label>
          <select
            id="copy-period-month"
            className="in"
            value={copyFromMonth}
            onChange={(e) => setCopyFromMonth(e.target.value)}
          >
            {sortedPrevious.map((p) => (
              <option key={p.id} value={p.month}>
                {formatMonthLabel(p.month)}
              </option>
            ))}
            <option value="">Mulai kosong tanpa menyalin</option>
          </select>
        </div>
      ) : (
        <p className="muted">
          Periode baru akan dibuat kosong dan siap diisi pos pemakaian maupun setoran tujuan.
        </p>
      )}

      <p className="note">
        <Icon name="info" size="s" />
        <span>
          Menyalin struktur pos hanya menyalin nama dan rencana awal, tidak menyalin saldo atau transaksi bulan lalu.
        </span>
      </p>

      {error ? <p className="err">{error}</p> : null}

      <button type="submit" className="btn pri" disabled={saving}>
        {saving ? 'Membuat...' : 'Buat periode'}
      </button>
    </form>
  )
}

// ---------------------------------------------------------------------------
// Budget Item Form Sheet (pos-baru* / edit pos)
// ---------------------------------------------------------------------------

interface BudgetItemFormSheetProps {
  open: boolean
  periodId: string | null
  editItem: BudgetItemView | null
  members: MemberSummary[]
  accounts: BudgetAccountView[]
  goals: BudgetGoalView[]
  onClose: () => void
  onSaved: () => void
}

export function BudgetItemFormSheet({
  open,
  periodId,
  editItem,
  members,
  accounts,
  goals,
  onClose,
  onSaved,
}: BudgetItemFormSheetProps) {
  return (
    <BottomSheet
      open={open}
      onClose={onClose}
      title={editItem ? `Ubah ${editItem.name}` : 'Tambah pos budget'}
      testId="sheet-budget-item-form"
    >
      {open ? (
        <BudgetItemFormInner
          key={editItem ? `${editItem.id}:${editItem.revision}` : 'new'}
          periodId={periodId}
          editItem={editItem}
          members={members}
          accounts={accounts}
          goals={goals}
          onClose={onClose}
          onSaved={onSaved}
        />
      ) : null}
    </BottomSheet>
  )
}

function BudgetItemFormInner({
  periodId,
  editItem,
  members,
  accounts,
  goals,
  onClose,
  onSaved,
}: Omit<BudgetItemFormSheetProps, 'open'>) {
  const { show } = useToast()
  const pocketAccounts = accounts.filter((a) => a.status === 'active' && a.isDedicatedPocket)
  const activeGoals = goals.filter((g) => g.status === 'active')

  const [kind, setKind] = useState<BudgetItemKind>(editItem?.kind ?? 'expense')
  const [name, setName] = useState(editItem?.name ?? '')
  const [ownerUserId, setOwnerUserId] = useState<string | null>(editItem?.ownerUserId ?? null)
  const [plannedAmount, setPlannedAmount] = useState(
    editItem ? formatRupiahInput(String(editItem.plannedAmount)) : '',
  )
  const [mode, setMode] = useState<BudgetItemMode>(editItem?.mode ?? 'summary_total')
  const [pocketAccountId, setPocketAccountId] = useState(
    editItem?.pocketAccountId ?? pocketAccounts[0]?.id ?? '',
  )
  const [goalId, setGoalId] = useState(editItem?.goalId ?? activeGoals[0]?.id ?? '')
  const [note, setNote] = useState(editItem?.note ?? '')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)

  async function handleSubmit(e: FormEvent) {
    e.preventDefault()
    if (!name.trim()) {
      setError('Nama pos wajib diisi.')
      return
    }

    if (!editItem) {
      if (!periodId) return
      const parsedPlanned = parseRupiah(plannedAmount)
      if (!parsedPlanned || parsedPlanned <= 0) {
        setError('Rencana awal wajib lebih dari Rp0.')
        return
      }
      if (kind !== 'goal_deposit' && mode === 'summary_pocket' && !pocketAccountId) {
        setError('Pilih rekening kantong khusus untuk mode sisa dana.')
        return
      }
      if (kind === 'goal_deposit' && !goalId) {
        setError('Pilih tujuan finansial.')
        return
      }

      setSaving(true)
      setError(null)
      try {
        await apiFetch('/api/budget/items', {
          method: 'POST',
          body: {
            operationId: freshOperationId('item-create'),
            periodId,
            name: name.trim(),
            kind,
            ownerUserId,
            plannedAmount: parsedPlanned,
            mode: kind === 'goal_deposit' ? null : mode,
            pocketAccountId: kind !== 'goal_deposit' && mode === 'summary_pocket' ? pocketAccountId : null,
            goalId: kind === 'goal_deposit' ? goalId : null,
            note: note.trim() || null,
          },
        })
        show(`Pos "${name.trim()}" ditambahkan.`, 'success')
        onSaved()
        onClose()
      } catch (err) {
        setError(errorMessage(err))
      } finally {
        setSaving(false)
      }
    } else {
      setSaving(true)
      setError(null)
      try {
        await apiFetch(`/api/budget/items/${editItem.id}`, {
          method: 'PATCH',
          body: {
            operationId: freshOperationId('item-edit'),
            baseRevision: editItem.revision,
            name: name.trim(),
            ownerUserId,
            note: note.trim() || null,
          },
        })
        show(`Pos "${name.trim()}" diperbarui.`, 'success')
        onSaved()
        onClose()
      } catch (err) {
        setError(errorMessage(err))
      } finally {
        setSaving(false)
      }
    }
  }

  return (
    <form className="col" style={{ gap: 14 }} onSubmit={handleSubmit}>
      {!editItem ? (
        <div className="f">
          <span className="fl">Jenis pos</span>
          <div className="seg2">
            <button
              type="button"
              className={cx(kind === 'expense' && 'on')}
              aria-pressed={kind === 'expense'}
              onClick={() => setKind('expense')}
            >
              Kebutuhan
            </button>
            <button
              type="button"
              className={cx(kind === 'allowance' && 'on')}
              aria-pressed={kind === 'allowance'}
              onClick={() => setKind('allowance')}
            >
              Pegangan
            </button>
            <button
              type="button"
              className={cx(kind === 'goal_deposit' && 'on')}
              aria-pressed={kind === 'goal_deposit'}
              onClick={() => setKind('goal_deposit')}
            >
              Tujuan
            </button>
          </div>
        </div>
      ) : null}

      <div className="f">
        <label className="fl" htmlFor="pos-name">
          Nama pos
        </label>
        <input
          id="pos-name"
          className="in"
          type="text"
          placeholder={kind === 'goal_deposit' ? 'Mis. Setoran Dana Darurat' : 'Mis. Belanja dapur'}
          value={name}
          onChange={(e) => setName(e.target.value)}
          maxLength={80}
          required
        />
      </div>

      <div className="f">
        <span className="fl">Penanggung jawab</span>
        <div className="seg2">
          {members.map((m) => (
            <button
              key={m.userId}
              type="button"
              className={cx(ownerUserId === m.userId && 'on')}
              aria-pressed={ownerUserId === m.userId}
              onClick={() => setOwnerUserId(m.userId)}
            >
              {m.name}
            </button>
          ))}
          <button
            type="button"
            className={cx(ownerUserId === null && 'on')}
            aria-pressed={ownerUserId === null}
            onClick={() => setOwnerUserId(null)}
          >
            Bersama
          </button>
        </div>
      </div>

      {!editItem ? (
        <div className="f">
          <label className="fl" htmlFor="pos-planned">
            Rencana awal bulan ini
          </label>
          <div className="in amt num">
            <span className="cur">Rp</span>
            <input
              id="pos-planned"
              className="grow"
              type="text"
              inputMode="numeric"
              placeholder="0"
              value={plannedAmount}
              onChange={(e) => setPlannedAmount(formatRupiahInput(e.target.value))}
              required
            />
          </div>
        </div>
      ) : null}

      {!editItem && kind !== 'goal_deposit' ? (
        <>
          <div className="f" role="radiogroup" aria-label="Metode pelacakan">
            <span className="fl">Metode pelacakan</span>
            <div className="col" style={{ gap: 8 }}>
              <button
                type="button"
                className={cx('choice', mode === 'summary_total' && 'sel')}
                role="radio"
                aria-checked={mode === 'summary_total'}
                style={{ textAlign: 'left', cursor: 'pointer' }}
                onClick={() => setMode('summary_total')}
              >
                <span className="rad" />
                <div className="grow">
                  <div className="rt">Ringkas · total pemakaian</div>
                  <div className="rs">Lapor total belanja berjalan kapan saja.</div>
                </div>
              </button>

              <button
                type="button"
                className={cx('choice', mode === 'summary_pocket' && 'sel')}
                role="radio"
                aria-checked={mode === 'summary_pocket'}
                style={{ textAlign: 'left', cursor: 'pointer' }}
                onClick={() => setMode('summary_pocket')}
              >
                <span className="rad" />
                <div className="grow">
                  <div className="rt">Ringkas · sisa dana kantong</div>
                  <div className="rs">Pantau sisa uang di satu rekening kantong khusus.</div>
                </div>
              </button>

              <button
                type="button"
                className={cx('choice', mode === 'detail' && 'sel')}
                role="radio"
                aria-checked={mode === 'detail'}
                style={{ textAlign: 'left', cursor: 'pointer' }}
                onClick={() => setMode('detail')}
              >
                <span className="rad" />
                <div className="grow">
                  <div className="rt">Detail per transaksi</div>
                  <div className="rs">Catat setiap pengeluaran satu per satu.</div>
                </div>
              </button>
            </div>
          </div>

          {mode === 'summary_pocket' ? (
            <div className="f">
              <label className="fl" htmlFor="pos-pocket">
                Rekening kantong khusus
              </label>
              <select
                id="pos-pocket"
                className="in"
                value={pocketAccountId}
                onChange={(e) => setPocketAccountId(e.target.value)}
                required
              >
                {pocketAccounts.length === 0 ? (
                  <option value="">Belum ada rekening bertanda kantong khusus</option>
                ) : (
                  pocketAccounts.map((acc) => (
                    <option key={acc.id} value={acc.id}>
                      {acc.name} ({formatRupiah(acc.cachedBalance)})
                    </option>
                  ))
                )}
              </select>
            </div>
          ) : null}
        </>
      ) : null}

      {!editItem && kind === 'goal_deposit' ? (
        <div className="f">
          <label className="fl" htmlFor="pos-goal">
            Tujuan finansial
          </label>
          <select
            id="pos-goal"
            className="in"
            value={goalId}
            onChange={(e) => setGoalId(e.target.value)}
            required
          >
            {activeGoals.length === 0 ? (
              <option value="">Belum ada tujuan aktif</option>
            ) : (
              activeGoals.map((g) => (
                <option key={g.id} value={g.id}>
                  {g.name}
                </option>
              ))
            )}
          </select>
        </div>
      ) : null}

      <div className="f">
        <label className="fl" htmlFor="pos-note">
          Catatan <span className="opt">(opsional)</span>
        </label>
        <input
          id="pos-note"
          className="in"
          type="text"
          placeholder="Tambahkan catatan pos"
          value={note}
          onChange={(e) => setNote(e.target.value)}
          maxLength={500}
        />
      </div>

      {error ? <p className="err">{error}</p> : null}

      <button type="submit" className="btn pri" disabled={saving}>
        {saving ? 'Menyimpan...' : editItem ? 'Simpan perubahan' : 'Tambah pos'}
      </button>
    </form>
  )
}

// ---------------------------------------------------------------------------
// Budget Item Detail Sheet (pos-*)
// ---------------------------------------------------------------------------

interface BudgetItemDetailSheetProps {
  item: BudgetItemView | null
  isClosed: boolean
  onClose: () => void
  onUpdateReport: (item: BudgetItemView) => void
  onAddFunding: (item: BudgetItemView) => void
  onOpenRevision: (item: BudgetItemView) => void
  onChangeMode: (item: BudgetItemView) => void
  onEdit: (item: BudgetItemView) => void
  onOpenAudit: (item: BudgetItemView) => void
  onDeleted: () => void
}

export function BudgetItemDetailSheet({
  item,
  isClosed,
  onClose,
  onUpdateReport,
  onAddFunding,
  onOpenRevision,
  onChangeMode,
  onEdit,
  onOpenAudit,
  onDeleted,
}: BudgetItemDetailSheetProps) {
  const { show } = useToast()
  const [deleting, setDeleting] = useState(false)
  const [error, setError] = useState<string | null>(null)

  async function handleDelete() {
    if (!item) return
    setDeleting(true)
    setError(null)
    try {
      await apiFetch(`/api/budget/items/${item.id}`, {
        method: 'DELETE',
        body: {
          operationId: freshOperationId('item-del'),
          baseRevision: item.revision,
        },
      })
      show(`Pos "${item.name}" dihapus.`, 'success')
      onDeleted()
      onClose()
    } catch (err) {
      setError(errorMessage(err))
    } finally {
      setDeleting(false)
    }
  }

  const pct =
    item && item.currentBudget > 0 && item.realization !== null
      ? Math.min(100, Math.round((item.realization / item.currentBudget) * 100))
      : 0

  return (
    <BottomSheet
      open={Boolean(item)}
      onClose={onClose}
      title={item?.name ?? 'Detail pos'}
      testId="sheet-budget-item-detail"
    >
      {item ? (
        <div className="col" style={{ gap: 14 }}>
          <div className="card">
            <div className="hrow">
              <div>
                <span className="lbl">{itemModeLabel(item)}</span>
                <div className="xs muted" style={{ marginTop: 2 }}>
                  {itemOwnerLabel(item)}
                  {item.pocketAccountName ? ` · ${item.pocketAccountName}` : ''}
                </div>
              </div>
              {item.kind === 'goal_deposit' ? (
                (item.realization ?? 0) >= item.currentBudget ? (
                  <span className="bdg g">Tercapai</span>
                ) : (item.realization ?? 0) > 0 ? (
                  <span className="bdg w">Sebagian</span>
                ) : (
                  <span className="bdg">Belum disetor</span>
                )
              ) : item.overCurrent ? (
                <span className="bdg r">Melebihi budget</span>
              ) : item.overPlan ? (
                <span className="bdg w">Melebihi awal</span>
              ) : item.stale || item.needsReview ? (
                <span className="bdg w">Perlu diperbarui</span>
              ) : !item.unreported && item.realization !== null ? (
                <span className="bdg g">Dalam budget</span>
              ) : (
                <span className="bdg">Belum dilaporkan</span>
              )}
            </div>

            <div className="big num" style={{ marginTop: 10 }}>
              {!item.unreported && item.realization !== null
                ? formatRupiah(item.realization)
                : 'Belum dilaporkan'}
            </div>

            <div
              className={cx('bar', item.overCurrent && 'r')}
              style={{ marginTop: 10 }}
              role="img"
              aria-label={`Pemakaian ${pct}%`}
            >
              <i style={{ width: `${pct}%` }} />
            </div>

            <div className="grid2 g4" style={{ marginTop: 12 }}>
              <div className="stat">
                <span className="k">Rencana awal</span>
                <span className="v">{formatRupiah(item.plannedAmount)}</span>
              </div>
              <div className="stat">
                <span className="k">Budget berjalan</span>
                <span className="v">{formatRupiah(item.currentBudget)}</span>
              </div>
              <div className="stat">
                <span className="k">Sisa budget</span>
                <span className={cx('v', (item.varianceToCurrent ?? 0) < 0 && 'neg')}>
                  {item.varianceToCurrent !== null ? formatRupiahSigned(item.varianceToCurrent) : '—'}
                </span>
              </div>
              <div className="stat">
                <span className="k">Tambahan dana</span>
                <span className="v">{formatRupiah(item.fundedAmount)}</span>
              </div>
            </div>
          </div>

          {!isClosed ? (
            <div className="btns">
              {item.kind === 'goal_deposit' ? (
                <Link to="/tujuan" className="btn pri sm3" onClick={onClose}>
                  Setor di Tujuan
                </Link>
              ) : null}
              {item.kind !== 'goal_deposit' && item.mode !== 'detail' ? (
                <button
                  type="button"
                  className="btn pri sm3"
                  onClick={() => onUpdateReport(item)}
                >
                  Perbarui pemakaian
                </button>
              ) : null}
              {item.kind !== 'goal_deposit' && item.mode === 'detail' ? (
                <Link to="/catat" className="btn pri sm3" onClick={onClose}>
                  Catat transaksi
                </Link>
              ) : null}
              {item.mode === 'summary_pocket' ? (
                <button
                  type="button"
                  className="btn sec2 sm3"
                  onClick={() => onAddFunding(item)}
                >
                  Tambah dana
                </button>
              ) : null}
              <button
                type="button"
                className="btn sec2 sm3"
                onClick={() => onOpenRevision(item)}
              >
                Revisi budget
              </button>
            </div>
          ) : null}

          <div className="card flush">
            {!isClosed && item.kind !== 'goal_deposit' ? (
              <button
                type="button"
                className="row"
                style={{ width: '100%', textAlign: 'left', cursor: 'pointer' }}
                onClick={() => onChangeMode(item)}
              >
                <span className="tile">
                  <Icon name="sliders-horizontal" />
                </span>
                <span className="grow">
                  <span className="rt">Ganti metode pelacakan</span>
                  <span className="rs">Saat ini: {itemModeLabel(item)}</span>
                </span>
                <Icon name="chevron-right" size="s" className="chev" />
              </button>
            ) : null}

            {!isClosed ? (
              <button
                type="button"
                className="row"
                style={{ width: '100%', textAlign: 'left', cursor: 'pointer' }}
                onClick={() => onEdit(item)}
              >
                <span className="tile">
                  <Icon name="pencil" />
                </span>
                <span className="grow">
                  <span className="rt">Ubah nama &amp; penanggung jawab</span>
                  <span className="rs">Sesuaikan label atau catatan pos</span>
                </span>
                <Icon name="chevron-right" size="s" className="chev" />
              </button>
            ) : null}

            <button
              type="button"
              className="row"
              style={{ width: '100%', textAlign: 'left', cursor: 'pointer' }}
              onClick={() => onOpenAudit(item)}
            >
              <span className="tile">
                <Icon name="file-text" />
              </span>
              <span className="grow">
                <span className="rt">Riwayat perubahan</span>
                <span className="rs">Jejak audit pos ini</span>
              </span>
              <Icon name="chevron-right" size="s" className="chev" />
            </button>

            {!isClosed ? (
              <button
                type="button"
                className="row"
                style={{ width: '100%', textAlign: 'left', cursor: 'pointer' }}
                disabled={deleting}
                onClick={handleDelete}
              >
                <span className="tile r">
                  <Icon name="trash-2" />
                </span>
                <span className="grow">
                  <span className="rt">{deleting ? 'Menghapus...' : 'Hapus pos'}</span>
                  <span className="rs">Hanya bisa jika belum ada transaksi atau laporan</span>
                </span>
              </button>
            ) : null}
          </div>

          {error ? <p className="err">{error}</p> : null}
        </div>
      ) : null}
    </BottomSheet>
  )
}

// ---------------------------------------------------------------------------
// Revision Sheet (revisi / revisi-riwayat)
// ---------------------------------------------------------------------------

interface RevisiSheetProps {
  item: BudgetItemView | null
  onClose: () => void
  onRevised: () => void
}

export function RevisiSheet({ item, onClose, onRevised }: RevisiSheetProps) {
  return (
    <BottomSheet
      open={Boolean(item)}
      onClose={onClose}
      title={item ? `Revisi · ${item.name}` : 'Revisi budget'}
      testId="sheet-revisi"
    >
      {item ? (
        <RevisiForm
          key={`${item.id}:${item.revision}`}
          item={item}
          onClose={onClose}
          onRevised={onRevised}
        />
      ) : null}
    </BottomSheet>
  )
}

function RevisiForm({
  item,
  onClose,
  onRevised,
}: Omit<RevisiSheetProps, 'item'> & { item: BudgetItemView }) {
  const { show } = useToast()
  const [amount, setAmount] = useState(formatRupiahInput(String(item.currentBudget)))
  const [reason, setReason] = useState('')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const parsed = parseRupiah(amount) ?? 0
  const delta = parsed - item.currentBudget

  async function handleSubmit(e: FormEvent) {
    e.preventDefault()
    if (parsed <= 0) {
      setError('Nominal budget baru wajib lebih dari Rp0.')
      return
    }
    if (parsed === item.currentBudget) {
      setError('Nominal baru sama dengan budget berjalan.')
      return
    }

    setSaving(true)
    setError(null)
    try {
      await apiFetch(`/api/budget/items/${item.id}/revisions`, {
        method: 'POST',
        body: {
          operationId: freshOperationId('rev'),
          baseRevision: item.revision,
          amount: parsed,
          reason: reason.trim() || null,
        },
      })
      show(`Budget "${item.name}" direvisi menjadi ${formatRupiah(parsed)}.`, 'success')
      onRevised()
      onClose()
    } catch (err) {
      setError(errorMessage(err))
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="col" style={{ gap: 14 }}>
      <form className="col" style={{ gap: 14 }} onSubmit={handleSubmit}>
        <div className="card">
          <div className="grid2">
            <div className="stat">
              <span className="k">Rencana awal</span>
              <span className="v">{formatRupiah(item.plannedAmount)}</span>
            </div>
            <div className="stat">
              <span className="k">Budget berjalan</span>
              <span className="v">{formatRupiah(item.currentBudget)}</span>
            </div>
          </div>
        </div>

        <div className="f">
          <label className="fl" htmlFor="rev-amount">
            Nominal budget berjalan baru
          </label>
          <div className="in amt num">
            <span className="cur">Rp</span>
            <input
              id="rev-amount"
              className="grow"
              type="text"
              inputMode="numeric"
              value={amount}
              onChange={(e) => setAmount(formatRupiahInput(e.target.value))}
              required
            />
          </div>
          {delta !== 0 ? (
            <p className="hint">Perubahan: {formatRupiahSigned(delta)} dari budget berjalan</p>
          ) : null}
        </div>

        <div className="f">
          <label className="fl" htmlFor="rev-reason">
            Alasan revisi <span className="opt">(opsional)</span>
          </label>
          <input
            id="rev-reason"
            className="in"
            type="text"
            placeholder="Mis. Ada kebutuhan mendadak minggu ini"
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            maxLength={500}
          />
        </div>

        {error ? <p className="err">{error}</p> : null}

        <button type="submit" className="btn pri" disabled={saving}>
          {saving ? 'Menyimpan...' : 'Simpan revisi'}
        </button>
      </form>

      {item.revisions.length > 0 ? (
        <div className="card">
          <h2>Riwayat revisi ({item.revisions.length})</h2>
          <div className="card flush" style={{ boxShadow: 'none', border: 0 }}>
            {item.revisions.map((rev) => (
              <div key={rev.id} className="row" style={{ paddingLeft: 0, paddingRight: 0 }}>
                <div className="grow">
                  <div className="rt">
                    {formatRupiah(rev.beforeAmount)} → {formatRupiah(rev.afterAmount)}
                  </div>
                  <div className="rs">
                    {formatDateShort(rev.createdAt.slice(0, 10))}
                    {rev.reason ? ` · ${rev.reason}` : ''}
                  </div>
                </div>
                <div className="rr">
                  <span className="v b">{formatRupiahSigned(rev.afterAmount - rev.beforeAmount)}</span>
                </div>
              </div>
            ))}
          </div>
        </div>
      ) : null}
    </div>
  )
}

// ---------------------------------------------------------------------------
// Change Mode Sheet (ganti-mode)
// ---------------------------------------------------------------------------

interface ChangeModeSheetProps {
  item: BudgetItemView | null
  accounts: BudgetAccountView[]
  onClose: () => void
  onChanged: () => void
}

export function ChangeModeSheet({
  item,
  accounts,
  onClose,
  onChanged,
}: ChangeModeSheetProps) {
  return (
    <BottomSheet
      open={Boolean(item)}
      onClose={onClose}
      title="Ganti metode pelacakan"
      testId="sheet-change-mode"
    >
      {item ? (
        <ChangeModeForm
          key={`${item.id}:${item.revision}`}
          item={item}
          accounts={accounts}
          onClose={onClose}
          onChanged={onChanged}
        />
      ) : null}
    </BottomSheet>
  )
}

function ChangeModeForm({
  item,
  accounts,
  onClose,
  onChanged,
}: Omit<ChangeModeSheetProps, 'item'> & { item: BudgetItemView }) {
  const { show } = useToast()
  const pocketAccounts = accounts.filter((a) => a.status === 'active' && a.isDedicatedPocket)
  const [mode, setMode] = useState<BudgetItemMode>(item.mode ?? 'summary_total')
  const [pocketAccountId, setPocketAccountId] = useState(
    item.pocketAccountId ?? pocketAccounts[0]?.id ?? '',
  )
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)

  async function handleSubmit(e: FormEvent) {
    e.preventDefault()
    if (mode === 'summary_pocket' && !pocketAccountId) {
      setError('Pilih rekening kantong khusus.')
      return
    }
    setSaving(true)
    setError(null)
    try {
      await apiFetch(`/api/budget/items/${item.id}`, {
        method: 'PATCH',
        body: {
          operationId: freshOperationId('item-mode'),
          baseRevision: item.revision,
          mode,
          pocketAccountId: mode === 'summary_pocket' ? pocketAccountId : null,
        },
      })
      show(`Metode pelacakan "${item.name}" diperbarui.`, 'success')
      onChanged()
      onClose()
    } catch (err) {
      setError(errorMessage(err))
    } finally {
      setSaving(false)
    }
  }

  return (
    <form className="col" style={{ gap: 14 }} onSubmit={handleSubmit}>
      <div className="col" style={{ gap: 8 }}>
        {(
          [
            {
              id: 'summary_total',
              title: 'Ringkas · total pemakaian',
              desc: 'Lapor total belanja berjalan kapan saja.',
            },
            {
              id: 'summary_pocket',
              title: 'Ringkas · sisa dana kantong',
              desc: 'Pantau sisa uang di satu rekening kantong khusus.',
            },
            {
              id: 'detail',
              title: 'Detail per transaksi',
              desc: 'Catat setiap pengeluaran satu per satu.',
            },
          ] as const
        ).map((opt) => (
          <button
            key={opt.id}
            type="button"
            className={cx('choice', mode === opt.id && 'sel')}
            style={{ textAlign: 'left', cursor: 'pointer' }}
            onClick={() => setMode(opt.id)}
          >
            <span className="rad" />
            <div className="grow">
              <div className="rt">{opt.title}</div>
              <div className="rs">{opt.desc}</div>
            </div>
          </button>
        ))}
      </div>

      {mode === 'summary_pocket' ? (
        <div className="f">
          <label className="fl" htmlFor="mode-pocket">
            Rekening kantong khusus
          </label>
          <select
            id="mode-pocket"
            className="in"
            value={pocketAccountId}
            onChange={(e) => setPocketAccountId(e.target.value)}
            required
          >
            {pocketAccounts.length === 0 ? (
              <option value="">Belum ada rekening kantong khusus</option>
            ) : (
              pocketAccounts.map((acc) => (
                <option key={acc.id} value={acc.id}>
                  {acc.name} ({formatRupiah(acc.cachedBalance)})
                </option>
              ))
            )}
          </select>
        </div>
      ) : null}

      <p className="note">
        <Icon name="info" size="s" />
        <span>
          Metode hanya bisa diganti jika pos belum memiliki transaksi detail atau laporan ringkas di bulan ini.
        </span>
      </p>

      {error ? <p className="err">{error}</p> : null}

      <button type="submit" className="btn pri" disabled={saving}>
        {saving ? 'Menyimpan...' : 'Simpan metode'}
      </button>
    </form>
  )
}
