import { useState, type FormEvent } from 'react'
import { Icon } from '@/components/icon'
import { useToast } from '@/components/providers/toast-provider'
import { BottomSheet } from '@/components/ui/bottom-sheet'
import { apiFetch, errorMessage } from '@/lib/api'
import { cx } from '@/lib/cx'
import { formatDateShort } from '@/lib/format-date'
import { formatRupiah, formatRupiahInput, parseRupiah } from '@/shared/format'
import type { MemberSummary } from '@/shared/auth'
import {
  freshPhase4OperationId,
  type AccountView,
  type AssetView,
  type ManualAssetResult,
} from '@/shared/phase4'

const ASSET_CATEGORIES = [
  'Properti',
  'Kendaraan',
  'Logam mulia',
  'Elektronik',
  'Perabotan',
  'Lainnya',
] as const

export function assetIconForCategory(category: string): string {
  const lower = category.toLowerCase()
  if (lower.includes('emas') || lower.includes('logam')) return 'gem'
  if (lower.includes('properti') || lower.includes('rumah')) return 'home'
  if (lower.includes('kendaraan') || lower.includes('motor') || lower.includes('mobil')) return 'car'
  if (lower.includes('elektronik') || lower.includes('laptop')) return 'laptop'
  if (lower.includes('perabot')) return 'armchair'
  return 'package'
}

// ---------------------------------------------------------------------------
// Add Asset Sheet (aset-baru / aset-beli)
// ---------------------------------------------------------------------------

interface CreateAssetSheetProps {
  open: boolean
  today: string
  members: MemberSummary[]
  accounts: AccountView[]
  onClose: () => void
  onCreated: () => void
}

export function CreateAssetSheet({
  open,
  today,
  members,
  accounts,
  onClose,
  onCreated,
}: CreateAssetSheetProps) {
  return (
    <BottomSheet open={open} onClose={onClose} title="Tambah aset" testId="sheet-create-asset">
      {open ? (
        <CreateAssetForm
          today={today}
          members={members}
          accounts={accounts}
          onClose={onClose}
          onCreated={onCreated}
        />
      ) : null}
    </BottomSheet>
  )
}

function CreateAssetForm({
  today,
  members,
  accounts,
  onClose,
  onCreated,
}: Omit<CreateAssetSheetProps, 'open'>) {
  const { show } = useToast()
  const activeAccounts = accounts.filter((a) => a.status === 'active' && !a.isDedicatedPocket)
  const [mode, setMode] = useState<'owned' | 'purchase'>('owned')
  const [name, setName] = useState('')
  const [category, setCategory] = useState<string>('Logam mulia')
  const [ownerUserId, setOwnerUserId] = useState<string | null>(null)
  const [amount, setAmount] = useState('')
  const [occurredOn, setOccurredOn] = useState(today)
  const [accountId, setAccountId] = useState(activeAccounts[0]?.id ?? '')
  const [note, setNote] = useState('')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)

  async function handleSubmit(e: FormEvent) {
    e.preventDefault()
    if (!name.trim()) {
      setError('Nama aset wajib diisi.')
      return
    }
    const parsedAmount = parseRupiah(amount)
    if (parsedAmount === null || parsedAmount < (mode === 'purchase' ? 1 : 0)) {
      setError(mode === 'purchase' ? 'Harga beli wajib lebih dari Rp0.' : 'Nilai aset tidak valid.')
      return
    }
    if (mode === 'purchase' && !accountId) {
      setError('Pilih rekening sumber dana pembelian.')
      return
    }

    setSaving(true)
    setError(null)
    try {
      if (mode === 'owned') {
        await apiFetch<ManualAssetResult>('/api/assets', {
          method: 'POST',
          body: {
            operationId: freshPhase4OperationId('asset-create'),
            name: name.trim(),
            category,
            ownerUserId,
            currentValue: parsedAmount,
            valuedOn: occurredOn,
            note: note.trim() || null,
          },
        })
      } else {
        await apiFetch('/api/assets/purchase', {
          method: 'POST',
          body: {
            operationId: freshPhase4OperationId('asset-buy'),
            accountId,
            name: name.trim(),
            category,
            amount: parsedAmount,
            occurredOn,
            ownerUserId,
            note: note.trim() || null,
          },
        })
      }
      show(`Aset "${name.trim()}" berhasil dicatat.`, 'success')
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
            className={cx(mode === 'owned' && 'on')}
            aria-pressed={mode === 'owned'}
            onClick={() => setMode('owned')}
          >
            Sudah dimiliki
          </button>
          <button
            type="button"
            className={cx(mode === 'purchase' && 'on')}
            aria-pressed={mode === 'purchase'}
            onClick={() => setMode('purchase')}
          >
            Pembelian baru
          </button>
        </div>

        <div className="f">
          <label className="fl" htmlFor="asset-name">
            Nama aset
          </label>
          <input
            id="asset-name"
            className="in"
            type="text"
            placeholder={mode === 'owned' ? 'Mis. Sepeda' : 'Mis. Laptop kerja'}
            value={name}
            onChange={(e) => setName(e.target.value)}
            maxLength={80}
            required
          />
        </div>

        <div className="f">
          <label className="fl" htmlFor="asset-category">
            Jenis
          </label>
          <select
            id="asset-category"
            className="in"
            value={category}
            onChange={(e) => setCategory(e.target.value)}
          >
            {ASSET_CATEGORIES.map((c) => (
              <option key={c} value={c}>
                {c}
              </option>
            ))}
          </select>
        </div>

        <div className="f">
          <span className="fl">Pemilik</span>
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

        {mode === 'purchase' ? (
          <div className="f">
            <label className="fl" htmlFor="asset-account">
              Sumber dana
            </label>
            <select
              id="asset-account"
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
          <label className="fl" htmlFor="asset-amount">
            {mode === 'purchase' ? 'Harga beli' : 'Nilai saat ini'}
          </label>
          <div className="in amt num">
            <span className="cur">Rp</span>
            <input
              id="asset-amount"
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
          <label className="fl" htmlFor="asset-date">
            {mode === 'purchase' ? 'Tanggal pembelian' : 'Tanggal penilaian'}
          </label>
          <input
            id="asset-date"
            className="in"
            type="date"
            value={occurredOn}
            onChange={(e) => setOccurredOn(e.target.value)}
            required
          />
        </div>

        <div className="f">
          <label className="fl" htmlFor="asset-note">
            Catatan <span className="opt">(opsional)</span>
          </label>
          <textarea
            id="asset-note"
            className="in area"
            placeholder="Tambahkan catatan"
            value={note}
            onChange={(e) => setNote(e.target.value)}
            maxLength={500}
          />
        </div>

        <p className="note">
          <Icon name="info" size="s" />
          <span>
            {mode === 'owned'
              ? 'Untuk aset yang sudah dimiliki. Saldo rekening tidak berubah. Jangan catat ulang rekening di sini.'
              : 'Pembelian baru memindahkan dana dari rekening ke aset. Kekayaan bersih tetap.'}
          </span>
        </p>

        {error ? <p className="err">{error}</p> : null}

        <button type="submit" className="btn pri" disabled={saving}>
          {saving ? 'Menyimpan...' : 'Simpan aset'}
        </button>
      </form>
  )
}

// ---------------------------------------------------------------------------
// Asset Detail & Valuation Update Sheets (aset-emas, aset-nilai)
// ---------------------------------------------------------------------------

interface AssetDetailSheetProps {
  asset: AssetView | null
  onClose: () => void
  onUpdateValuation: (asset: AssetView) => void
  onOpenAudit: (asset: AssetView) => void
}

export function AssetDetailSheet({
  asset,
  onClose,
  onUpdateValuation,
  onOpenAudit,
}: AssetDetailSheetProps) {
  return (
    <BottomSheet
      open={Boolean(asset)}
      onClose={onClose}
      title={asset?.name ?? 'Detail aset'}
      testId="sheet-asset-detail"
    >
      {asset ? (
        <div className="col" style={{ gap: 14 }}>
          <div className="card">
            <div className="chosen">
              <span className="tile a" style={{ width: 48, height: 48 }}>
                <Icon name={assetIconForCategory(asset.category)} />
              </span>
              <div className="grow">
                <div className="rt">{asset.name}</div>
                <div className="rs">
                  {asset.category} · {asset.ownerName}
                </div>
              </div>
            </div>
            <hr className="sep" />
            <div>
              <span className="lbl">Nilai saat ini</span>
              <div className="big num">{formatRupiah(asset.currentValue)}</div>
            </div>
            {asset.valuedOn ? (
              <div className="wrap">
                <span className="bdg">
                  <Icon name="calendar" size="xs" />
                  Dinilai {formatDateShort(asset.valuedOn)}
                </span>
              </div>
            ) : null}
          </div>

          <div className="btns">
            <button
              type="button"
              className="btn pri sm3"
              onClick={() => onUpdateValuation(asset)}
            >
              Perbarui nilai
            </button>
            <button
              type="button"
              className="btn sec2 sm3"
              onClick={() => onOpenAudit(asset)}
            >
              Riwayat perubahan
            </button>
          </div>

          <div className="card">
            <h2>Riwayat penilaian ({asset.valuationCount})</h2>
            <div className="card flush" style={{ boxShadow: 'none', border: 0 }}>
              {asset.valuations.map((val) => (
                <div key={val.id} className="row" style={{ paddingLeft: 0, paddingRight: 0 }}>
                  <div className="grow">
                    <div className="rt">{formatDateShort(val.valuedOn)}</div>
                    {val.note ? <div className="rs">{val.note}</div> : null}
                  </div>
                  <div className="rr">
                    <span className="v b">{formatRupiah(val.value)}</span>
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>
      ) : null}
    </BottomSheet>
  )
}

interface AssetValuationSheetProps {
  asset: AssetView | null
  today: string
  onClose: () => void
  onUpdated: () => void
}

export function AssetValuationSheet({
  asset,
  today,
  onClose,
  onUpdated,
}: AssetValuationSheetProps) {
  return (
    <BottomSheet
      open={Boolean(asset)}
      onClose={onClose}
      title="Perbarui nilai aset"
      testId="sheet-asset-valuation"
    >
      {asset ? (
        <AssetValuationForm
          key={`${asset.id}:${asset.revision}`}
          asset={asset}
          today={today}
          onClose={onClose}
          onUpdated={onUpdated}
        />
      ) : null}
    </BottomSheet>
  )
}

function AssetValuationForm({
  asset,
  today,
  onClose,
  onUpdated,
}: Omit<AssetValuationSheetProps, 'asset'> & { asset: AssetView }) {
  const { show } = useToast()
  const [value, setValue] = useState(formatRupiahInput(String(asset.currentValue)))
  const [valuedOn, setValuedOn] = useState(today)
  const [note, setNote] = useState('')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)

  async function handleSubmit(e: FormEvent) {
    e.preventDefault()
    const parsed = parseRupiah(value)
    if (parsed === null || parsed < 0) {
      setError('Nilai penilaian tidak valid.')
      return
    }
    setSaving(true)
    setError(null)
    try {
      await apiFetch(`/api/assets/${asset.id}/valuations`, {
        method: 'POST',
        body: {
          operationId: freshPhase4OperationId('asset-val'),
          value: parsed,
          valuedOn,
          note: note.trim() || null,
        },
      })
      show(`Nilai "${asset.name}" diperbarui.`, 'success')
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
            <label className="fl" htmlFor="val-amount">
              Nilai terbaru
            </label>
            <div className="in amt num">
              <span className="cur">Rp</span>
              <input
                id="val-amount"
                className="grow"
                type="text"
                inputMode="numeric"
                value={value}
                onChange={(e) => setValue(formatRupiahInput(e.target.value))}
                required
              />
            </div>
          </div>

          <div className="f">
            <label className="fl" htmlFor="val-date">
              Tanggal penilaian
            </label>
            <input
              id="val-date"
              className="in"
              type="date"
              value={valuedOn}
              onChange={(e) => setValuedOn(e.target.value)}
              required
            />
          </div>

          <div className="f">
            <label className="fl" htmlFor="val-note">
              Catatan <span className="opt">(opsional)</span>
            </label>
            <textarea
              id="val-note"
              className="in area"
              placeholder="Mis. Harga pasar terbaru"
              value={note}
              onChange={(e) => setNote(e.target.value)}
              maxLength={500}
            />
          </div>

          <p className="note">
            <Icon name="info" size="s" />
            <span>
              Perubahan nilai hanya memperbarui histori aset, tidak mengubah saldo kas atau budget.
            </span>
          </p>

          {error ? <p className="err">{error}</p> : null}

          <button type="submit" className="btn pri" disabled={saving}>
            {saving ? 'Menyimpan...' : 'Simpan penilaian'}
          </button>
        </form>
  )
}
