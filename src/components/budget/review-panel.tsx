import { Link } from '@tanstack/react-router'
import { useState, type FormEvent } from 'react'
import { Icon } from '@/components/icon'
import { useSession } from '@/components/providers/session-provider'
import { useToast } from '@/components/providers/toast-provider'
import { BottomSheet } from '@/components/ui/bottom-sheet'
import { apiFetch, errorMessage } from '@/lib/api'
import { cx } from '@/lib/cx'
import { formatDateTime, formatMonthLabel } from '@/lib/format-date'
import { initialsOf } from '@/lib/people'
import { formatRupiah } from '@/shared/format'
import {
  freshOperationId,
  type BudgetWorkspace,
  type RemainingFundsTreatment,
} from '@/shared/phase3'

const TREATMENT_LABELS: Record<RemainingFundsTreatment, string> = {
  keep_in_account: 'Tetap di rekening',
  allocate_to_goal: 'Alokasikan ke tujuan',
  carry_to_next_month: 'Lanjutkan ke bulan berikutnya',
}

type ReviewSubSheet = 'sisa' | 'catatan' | 'close' | 'reopen' | null

export function ReviewPanel({
  workspace,
  onChanged,
  onGoToPemakaian,
}: {
  workspace: BudgetWorkspace
  onChanged: () => void
  onGoToPemakaian: () => void
}) {
  const { me } = useSession()
  const { show } = useToast()
  const [subSheet, setSubSheet] = useState<ReviewSubSheet>(null)
  const [ackBusy, setAckBusy] = useState(false)

  const period = workspace.period
  const activeMonth = period?.month ?? workspace.month
  const monthLabel = formatMonthLabel(activeMonth)
  const isClosed = period?.status === 'closed'
  const { totals, review, members, accountsUncheckedCount, items } = workspace

  const consumptionItems = items.filter((i) => i.kind !== 'goal_deposit')
  const unreportedItems = consumptionItems.filter((i) => i.unreported)
  const staleItems = consumptionItems.filter((i) => !i.unreported && (i.stale || i.needsReview))
  const posComplete = unreportedItems.length === 0 && staleItems.length === 0
  const accountsComplete = accountsUncheckedCount === 0
  const isComplete = posComplete && accountsComplete

  const goalDepositActual = items
    .filter((i) => i.kind === 'goal_deposit')
    .reduce((sum, i) => sum + (i.realization ?? 0), 0)

  const diffInitial = totals.consumptionInitial - totals.reportedConsumptionRealization
  const diffCurrent = totals.consumptionPlan - totals.reportedConsumptionRealization

  const currentUserId = me?.user.id ?? ''
  const hasCurrentAck = review.acknowledgements.some((a) => a.userId === currentUserId)

  async function handleAcknowledge() {
    if (!period) return
    setAckBusy(true)
    try {
      await apiFetch('/api/budget/review/acknowledge', {
        method: 'POST',
        body: {
          periodId: period.id,
          operationId: freshOperationId(),
        },
      })
      show('Review ditandai sudah dibaca', 'check')
      onChanged()
    } catch (err) {
      show(errorMessage(err), 'triangle-alert')
    } finally {
      setAckBusy(false)
    }
  }

  if (!period) {
    return (
      <div className="state">
        <Icon name="clipboard-check" />
        <h2>Periode {monthLabel} belum dibuat</h2>
        <p className="muted">Buat periode budget terlebih dahulu sebelum melakukan review bulan.</p>
      </div>
    )
  }

  return (
    <div className="col" data-testid="budget-review-panel">
      {isClosed ? (
        <div className="ban n" role="status">
          <Icon name="lock" />
          <div className="grow">
            <b>{monthLabel} sudah ditutup</b>
            <p>
              Ditutup oleh {period.closedByName ?? 'anggota'}
              {period.closeCompleteness === 'incomplete' ? ' (data belum lengkap)' : ''}. Form
              perubahan dinonaktifkan.
            </p>
            <button
              type="button"
              className="act"
              data-testid="review-reopen-btn"
              onClick={() => setSubSheet('reopen')}
            >
              Buka ulang bulan
            </button>
          </div>
        </div>
      ) : !isComplete ? (
        <div className="ban w" role="status">
          <Icon name="triangle-alert" />
          <div className="grow">
            <b>Review belum lengkap</b>
            <p>Masih ada pos atau saldo rekening yang belum diperiksa sebelum tutup bulan.</p>
          </div>
        </div>
      ) : (
        <div className="ban g" role="status">
          <Icon name="circle-check" />
          <div className="grow">
            <b>Data bulan {monthLabel} lengkap</b>
            <p>Semua pos dan saldo sudah diperiksa. Periode siap ditutup.</p>
          </div>
        </div>
      )}

      <div className="cols">
        <div className="col">
          <div className="sec">
            <h2>Checklist</h2>
          </div>
          <div className="card flush">
            <button
              type="button"
              className="row"
              style={{ width: '100%', textAlign: 'left' }}
              onClick={onGoToPemakaian}
            >
              <span style={{ display: 'grid', width: 28, placeItems: 'center' }}>
                <span className={cx('chk', posComplete && 'on')}>
                  {posComplete ? <Icon name="check" size="xs" /> : null}
                </span>
              </span>
              <div className="grow">
                <div className="rt">1. Pos detail &amp; laporan ringkas</div>
                <div className="rs">
                  {posComplete
                    ? 'Semua pos sudah dilaporkan'
                    : `${unreportedItems.length + staleItems.length} pos perlu diperbarui`}
                </div>
              </div>
              <Icon name="chevron-right" size="s" className="chev" />
            </button>

            <Link className="row" to="/rekening">
              <span style={{ display: 'grid', width: 28, placeItems: 'center' }}>
                <span className={cx('chk', accountsComplete && 'on')}>
                  {accountsComplete ? <Icon name="check" size="xs" /> : null}
                </span>
              </span>
              <div className="grow">
                <div className="rt">2. Cocokkan saldo</div>
                <div className="rs">
                  {accountsComplete
                    ? 'Semua rekening sudah diperiksa'
                    : `${accountsUncheckedCount} rekening belum diperiksa`}
                </div>
              </div>
              <Icon name="chevron-right" size="s" className="chev" />
            </Link>

            <Link className="row" to="/tujuan">
              <span style={{ display: 'grid', width: 28, placeItems: 'center' }}>
                <span className="chk on">
                  <Icon name="check" size="xs" />
                </span>
              </span>
              <div className="grow">
                <div className="rt">3. Setoran tujuan aktual</div>
                <div className="rs">
                  {formatRupiah(goalDepositActual)} dari{' '}
                  {formatRupiah(totals.goalDepositPlan)}
                </div>
              </div>
              <Icon name="chevron-right" size="s" className="chev" />
            </Link>

            <div className="row">
              <span style={{ display: 'grid', width: 28, placeItems: 'center' }}>
                <span className="chk on">
                  <Icon name="check" size="xs" />
                </span>
              </span>
              <div className="grow">
                <div className="rt">4. Selisih budget</div>
                <div className="rs">Terhadap rencana awal &amp; budget berjalan</div>
              </div>
            </div>

            <button
              type="button"
              className="row"
              style={{ width: '100%', textAlign: 'left' }}
              disabled={isClosed}
              onClick={() => setSubSheet('sisa')}
            >
              <span style={{ display: 'grid', width: 28, placeItems: 'center' }}>
                <span className="chk on">
                  <Icon name="check" size="xs" />
                </span>
              </span>
              <div className="grow">
                <div className="rt">5. Penggunaan sisa</div>
                <div className="rs">{TREATMENT_LABELS[review.remainingTreatment]}</div>
              </div>
              <Icon name="chevron-right" size="s" className="chev" />
            </button>

            <button
              type="button"
              className="row"
              style={{ width: '100%', textAlign: 'left' }}
              onClick={() => setSubSheet('catatan')}
            >
              <span style={{ display: 'grid', width: 28, placeItems: 'center' }}>
                <span className={cx('chk', review.acknowledgements.length > 0 && 'on')}>
                  {review.acknowledgements.length > 0 ? <Icon name="check" size="xs" /> : null}
                </span>
              </span>
              <div className="grow">
                <div className="rt">6. Catatan &amp; tanda dibaca</div>
                <div className="rs">
                  {review.acknowledgements.length} dari {members.length} anggota sudah membaca
                </div>
              </div>
              <Icon name="chevron-right" size="s" className="chev" />
            </button>

            <button
              type="button"
              className="row"
              style={{ width: '100%', textAlign: 'left' }}
              onClick={() => setSubSheet(isClosed ? 'reopen' : 'close')}
            >
              <span style={{ display: 'grid', width: 28, placeItems: 'center' }}>
                <span className={cx('chk', isClosed && 'on')}>
                  {isClosed ? <Icon name="check" size="xs" /> : null}
                </span>
              </span>
              <div className="grow">
                <div className="rt">7. Tutup periode</div>
                <div className="rs">
                  {isClosed ? 'Periode sudah ditutup' : 'Mencegah perubahan tidak sengaja'}
                </div>
              </div>
              <Icon name="chevron-right" size="s" className="chev" />
            </button>
          </div>

          {!isClosed ? (
            <button
              type="button"
              className="btn"
              data-testid="review-close-btn"
              onClick={() => setSubSheet('close')}
            >
              <Icon name="lock" />
              <span>Tutup {monthLabel}</span>
            </button>
          ) : (
            <button
              type="button"
              className="btn sec2"
              onClick={() => setSubSheet('reopen')}
            >
              <Icon name="lock-open" />
              <span>Buka ulang {monthLabel}</span>
            </button>
          )}
        </div>

        <div className="col">
          <div className="card">
            <h2>Selisih {monthLabel}</h2>
            <div className="kvs">
              <div className="kv">
                <span className="k">Rencana awal</span>
                <span className="v">{formatRupiah(totals.consumptionInitial)}</span>
              </div>
              <div className="kv">
                <span className="k">Budget berjalan</span>
                <span className="v">{formatRupiah(totals.consumptionPlan)}</span>
              </div>
              <div className="kv">
                <span className="k">
                  Realisasi{!posComplete ? ' (belum lengkap)' : ''}
                </span>
                <span className="v">{formatRupiah(totals.reportedConsumptionRealization)}</span>
              </div>
              <div className="kv tot">
                <span className="k">Selisih terhadap awal</span>
                <span className={cx('v', diffInitial < 0 && 'neg')}>
                  {formatRupiah(diffInitial)}
                </span>
              </div>
              <div className="kv">
                <span className="k">Selisih terhadap berjalan</span>
                <span className={cx('v', diffCurrent < 0 && 'neg')}>
                  {formatRupiah(diffCurrent)}
                </span>
              </div>
            </div>
          </div>

          <div className="card">
            <div className="hrow">
              <h2>Dibaca oleh</h2>
              {!hasCurrentAck && !isClosed ? (
                <button
                  type="button"
                  className="lnk"
                  disabled={ackBusy}
                  data-testid="review-ack-btn"
                  onClick={handleAcknowledge}
                >
                  {ackBusy ? 'Menyimpan...' : 'Tandai dibaca'}
                </button>
              ) : null}
            </div>
            <div>
              {members.map((member, idx) => {
                const ack = review.acknowledgements.find((a) => a.userId === member.userId)
                return (
                  <div key={member.userId} className="row">
                    <span className={cx('av', idx % 2 === 1 && 'a')} aria-hidden="true">
                      {initialsOf(member.name)}
                    </span>
                    <div className="grow">
                      <div className="rt">{member.name}</div>
                      <div className="rs">
                        {ack ? formatDateTime(ack.acknowledgedAt) : 'Belum membaca'}
                      </div>
                    </div>
                    <div className="rr">
                      {ack ? (
                        <span className="bdg g">
                          <Icon name="check" size="xs" />
                          <span>Sudah</span>
                        </span>
                      ) : (
                        <span className="bdg o">Belum</span>
                      )}
                    </div>
                  </div>
                )
              })}
            </div>
            <p className="note">
              <Icon name="info" size="s" />
              <span>Review berdua dianjurkan, tetapi tidak mengunci penutupan.</span>
            </p>
          </div>
        </div>
      </div>

      <RemainingTreatmentSheet
        open={subSheet === 'sisa'}
        periodId={period.id}
        review={review}
        onClose={() => setSubSheet(null)}
        onSaved={onChanged}
      />

      <ReviewNoteSheet
        open={subSheet === 'catatan'}
        periodId={period.id}
        review={review}
        isClosed={isClosed}
        onClose={() => setSubSheet(null)}
        onSaved={onChanged}
      />

      <ClosePeriodSheet
        open={subSheet === 'close'}
        periodId={period.id}
        monthLabel={monthLabel}
        isComplete={isComplete}
        unreportedNames={unreportedItems.map((i) => i.name)}
        staleNames={staleItems.map((i) => i.name)}
        accountsUncheckedCount={accountsUncheckedCount}
        onClose={() => setSubSheet(null)}
        onClosed={onChanged}
      />

      <ReopenPeriodSheet
        open={subSheet === 'reopen'}
        periodId={period.id}
        monthLabel={monthLabel}
        onClose={() => setSubSheet(null)}
        onReopened={onChanged}
      />
    </div>
  )
}

function RemainingTreatmentSheet({
  open,
  periodId,
  review,
  onClose,
  onSaved,
}: {
  open: boolean
  periodId: string
  review: BudgetWorkspace['review']
  onClose: () => void
  onSaved: () => void
}) {
  const { show } = useToast()
  const [treatment, setTreatment] = useState<RemainingFundsTreatment>(review.remainingTreatment)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  async function handleSave() {
    setBusy(true)
    setError(null)
    try {
      await apiFetch('/api/budget/review', {
        method: 'POST',
        body: {
          periodId,
          checklist: review.checklist,
          remainingTreatment: treatment,
          flaggedAccountIds: review.flaggedAccountIds,
          note: review.note,
          operationId: freshOperationId(),
        },
      })
      show('Pilihan penggunaan sisa disimpan', 'check')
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
      open={open}
      onClose={onClose}
      title="Penggunaan sisa"
      testId="sheet-review-sisa"
      actions={
        <>
          <button type="button" className="btn" disabled={busy} onClick={handleSave}>
            {busy ? 'Menyimpan...' : 'Simpan pilihan'}
          </button>
          <button type="button" className="btn sec2" onClick={onClose}>
            Batal
          </button>
        </>
      }
    >
      {error ? (
        <div className="ban r" role="alert">
          <Icon name="triangle-alert" />
          <div className="grow">
            <b>Gagal menyimpan</b>
            <p>{error}</p>
          </div>
        </div>
      ) : null}

      <div className="col" style={{ gap: 8 }}>
        {(Object.keys(TREATMENT_LABELS) as RemainingFundsTreatment[]).map((key) => (
          <button
            key={key}
            type="button"
            className={cx('choice', treatment === key && 'sel')}
            role="radio"
            aria-checked={treatment === key}
            onClick={() => setTreatment(key)}
          >
            <div className="grow">
              <div className="rt">{TREATMENT_LABELS[key]}</div>
            </div>
            <span className="rad" />
          </button>
        ))}
      </div>

      <p className="note">
        <Icon name="info" size="s" />
        <span>Sisa budget tidak otomatis dipindah ke tujuan.</span>
      </p>
    </BottomSheet>
  )
}

function ReviewNoteSheet({
  open,
  periodId,
  review,
  isClosed,
  onClose,
  onSaved,
}: {
  open: boolean
  periodId: string
  review: BudgetWorkspace['review']
  isClosed: boolean
  onClose: () => void
  onSaved: () => void
}) {
  const { show } = useToast()
  const [note, setNote] = useState(review.note ?? '')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  async function handleSubmit(e: FormEvent) {
    e.preventDefault()
    setBusy(true)
    setError(null)
    try {
      await apiFetch('/api/budget/review', {
        method: 'POST',
        body: {
          periodId,
          checklist: review.checklist,
          remainingTreatment: review.remainingTreatment,
          flaggedAccountIds: review.flaggedAccountIds,
          note: note.trim() || null,
          acknowledge: true,
          operationId: freshOperationId(),
        },
      })
      show('Catatan review disimpan', 'check')
      onSaved()
      onClose()
    } catch (err) {
      setError(errorMessage(err))
    } finally {
      setBusy(false)
    }
  }

  return (
    <BottomSheet open={open} onClose={onClose} title="Catatan review" testId="sheet-review-note">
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
          <label className="fl" htmlFor="review-note">
            Catatan bulan ini
          </label>
          <div className="in area">
            <textarea
              id="review-note"
              rows={4}
              placeholder="Tulis catatan evaluasi atau rencana penyesuaian bulan depan..."
              value={note}
              disabled={isClosed}
              onChange={(e) => setNote(e.target.value)}
            />
          </div>
        </div>

        <div className="acts">
          {!isClosed ? (
            <button type="submit" className="btn" disabled={busy}>
              {busy ? 'Menyimpan...' : 'Simpan & tandai dibaca'}
            </button>
          ) : null}
          <button type="button" className="btn sec2" onClick={onClose}>
            Tutup
          </button>
        </div>
      </form>
    </BottomSheet>
  )
}

function ClosePeriodSheet({
  open,
  periodId,
  monthLabel,
  isComplete,
  unreportedNames,
  staleNames,
  accountsUncheckedCount,
  onClose,
  onClosed,
}: {
  open: boolean
  periodId: string
  monthLabel: string
  isComplete: boolean
  unreportedNames: string[]
  staleNames: string[]
  accountsUncheckedCount: number
  onClose: () => void
  onClosed: () => void
}) {
  const { show } = useToast()
  const [confirmedIncomplete, setConfirmedIncomplete] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  async function handleConfirm() {
    setBusy(true)
    setError(null)
    try {
      await apiFetch(`/api/budget/periods/${periodId}/close`, {
        method: 'POST',
        body: {
          periodId,
          confirmIncomplete: !isComplete,
          operationId: freshOperationId(),
        },
      })
      show(`${monthLabel} ditutup`, 'check')
      onClosed()
      onClose()
    } catch (err) {
      setError(errorMessage(err))
    } finally {
      setBusy(false)
    }
  }

  return (
    <BottomSheet
      open={open}
      onClose={onClose}
      title={
        isComplete
          ? `Tutup ${monthLabel}?`
          : `Tutup ${monthLabel} dengan data belum lengkap?`
      }
      testId="sheet-close-period"
      actions={
        <>
          <button
            type="button"
            className={cx('btn', !isComplete && 'danger')}
            disabled={busy || (!isComplete && !confirmedIncomplete)}
            data-testid="confirm-close-period"
            onClick={handleConfirm}
          >
            {busy
              ? 'Menutup...'
              : isComplete
                ? `Tutup ${monthLabel}`
                : `Tetap tutup ${monthLabel}`}
          </button>
          <button type="button" className="btn sec2" onClick={onClose}>
            {isComplete ? 'Batal' : 'Lengkapi dulu'}
          </button>
        </>
      }
    >
      {!isComplete ? (
        <>
          <ul className="bul">
            {unreportedNames.map((name) => (
              <li key={`unrep-${name}`} className="bad">
                <Icon name="circle-alert" size="s" />
                <span>{name} belum dilaporkan</span>
              </li>
            ))}
            {staleNames.map((name) => (
              <li key={`stale-${name}`} className="bad">
                <Icon name="circle-alert" size="s" />
                <span>{name} perlu diperbarui</span>
              </li>
            ))}
            {accountsUncheckedCount > 0 ? (
              <li className="bad">
                <Icon name="circle-alert" size="s" />
                <span>{accountsUncheckedCount} rekening belum diperiksa saldonya</span>
              </li>
            ) : null}
          </ul>

          <button
            type="button"
            className="ckrow"
            style={{ width: '100%', textAlign: 'left' }}
            role="checkbox"
            aria-checked={confirmedIncomplete}
            onClick={() => setConfirmedIncomplete((v) => !v)}
          >
            <span className={cx('chk', confirmedIncomplete && 'on')}>
              {confirmedIncomplete ? <Icon name="check" size="xs" /> : null}
            </span>
            <span>
              Saya mengerti {monthLabel} akan berstatus &ldquo;Ditutup dengan data belum
              lengkap&rdquo;.
            </span>
          </button>
        </>
      ) : (
        <p className="muted">
          Semua pos dan saldo sudah diperiksa. Setelah ditutup, perubahan bulan ini dinonaktifkan
          untuk mencegah edit tidak sengaja.
        </p>
      )}

      <p className="note">
        <Icon name="info" size="s" />
        <span>Sisa budget tidak otomatis dipindah ke tujuan.</span>
      </p>

      {error ? (
        <div className="ban r" role="alert">
          <Icon name="triangle-alert" />
          <div className="grow">
            <b>Gagal menutup periode</b>
            <p>{error}</p>
          </div>
        </div>
      ) : null}
    </BottomSheet>
  )
}

function ReopenPeriodSheet({
  open,
  periodId,
  monthLabel,
  onClose,
  onReopened,
}: {
  open: boolean
  periodId: string
  monthLabel: string
  onClose: () => void
  onReopened: () => void
}) {
  const { show } = useToast()
  const [reason, setReason] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  async function handleSubmit(e: FormEvent) {
    e.preventDefault()
    setBusy(true)
    setError(null)
    try {
      await apiFetch(`/api/budget/periods/${periodId}/reopen`, {
        method: 'POST',
        body: {
          periodId,
          reason: reason.trim() || null,
          operationId: freshOperationId(),
        },
      })
      show(`${monthLabel} dibuka ulang`, 'check')
      onReopened()
      onClose()
    } catch (err) {
      setError(errorMessage(err))
    } finally {
      setBusy(false)
    }
  }

  return (
    <BottomSheet
      open={open}
      onClose={onClose}
      title={`Buka ulang ${monthLabel}?`}
      testId="sheet-reopen-period"
    >
      <form onSubmit={handleSubmit} className="col">
        <p className="muted">
          Kedua anggota bisa mengubah data bulan ini lagi. Pembukaan ulang tercatat di riwayat.
        </p>

        {error ? (
          <div className="ban r" role="alert">
            <Icon name="triangle-alert" />
            <div className="grow">
              <b>Gagal membuka ulang</b>
              <p>{error}</p>
            </div>
          </div>
        ) : null}

        <div className="f">
          <label className="fl" htmlFor="reopen-reason">
            Alasan <span className="opt">(opsional)</span>
          </label>
          <div className="in">
            <input
              id="reopen-reason"
              type="text"
              placeholder="Contoh: Ada transaksi yang terlewat"
              value={reason}
              onChange={(e) => setReason(e.target.value)}
            />
          </div>
        </div>

        <div className="acts">
          <button type="submit" className="btn" disabled={busy} data-testid="confirm-reopen-period">
            <Icon name="lock-open" />
            <span>{busy ? 'Membuka ulang...' : 'Buka ulang'}</span>
          </button>
          <button type="button" className="btn sec2" onClick={onClose}>
            Batal
          </button>
        </div>
      </form>
    </BottomSheet>
  )
}
