import { Link } from '@tanstack/react-router'
import { useEffect, useMemo, useState, type FormEvent } from 'react'
import { Icon } from '@/components/icon'
import { useToast } from '@/components/providers/toast-provider'
import { BottomSheet } from '@/components/ui/bottom-sheet'
import { ProviderLogo } from '@/components/ui/provider-logo'
import { apiFetch, errorMessage } from '@/lib/api'
import { cx } from '@/lib/cx'
import { formatDateShort } from '@/lib/format-date'
import {
  ACCOUNT_CATEGORIES,
  findProvider,
  providersForCategory,
  type AccountCategory,
} from '@/lib/providers'
import { formatRupiah, formatRupiahInput, formatRupiahSigned, parseRupiah } from '@/shared/format'
import type { MemberSummary } from '@/shared/auth'
import type { BudgetWorkspace } from '@/shared/phase3'
import {
  freshPhase4OperationId,
  type AccountArchiveResult,
  type AccountMutationResult,
  type AccountReconcilePreview,
  type AccountReconcileResult,
  type AccountView,
} from '@/shared/phase4'

export const CATEGORY_LABEL: Record<AccountCategory, string> = {
  bank: 'Bank',
  investment: 'Investasi',
  cash: 'Tunai',
  ewallet: 'E-Wallet',
}

export function accountProviderLabel(account: Pick<AccountView, 'type' | 'providerId' | 'providerName'>): string {
  if (account.type === 'cash') return 'Tunai'
  if (account.providerId === 'lain') return account.providerName?.trim() || 'Lainnya'
  const found = findProvider(account.providerId)
  if (found) return found.name
  return CATEGORY_LABEL[account.type]
}

export function ownerDisplayName(
  ownerUserId: string | null,
  ownerName: string,
  meId?: string,
): string {
  if (!ownerUserId) return 'Bersama'
  if (ownerUserId === meId) return ownerName
  return ownerName
}

// ---------------------------------------------------------------------------
// 3-Step Add Account Sheet (rek-baru -> rek-baru-penyedia -> rek-form)
// ---------------------------------------------------------------------------

interface CreateAccountSheetProps {
  open: boolean
  today: string
  members: MemberSummary[]
  meId?: string
  onClose: () => void
  onCreated: () => void
}

export function CreateAccountSheet({
  open,
  today,
  members,
  meId,
  onClose,
  onCreated,
}: CreateAccountSheetProps) {
  const [step, setStep] = useState<1 | 2 | 3>(1)
  const [category, setCategory] = useState<AccountCategory>('bank')

  const title =
    step === 1
      ? 'Tambah rekening'
      : step === 2
        ? `Pilih penyedia ${CATEGORY_LABEL[category]}`
        : 'Detail rekening'

  return (
    <BottomSheet
      open={open}
      onClose={() => {
        setStep(1)
        setCategory('bank')
        onClose()
      }}
      title={title}
      testId="sheet-create-account"
    >
      {open ? (
        <CreateAccountForm
          today={today}
          members={members}
          meId={meId}
          step={step}
          setStep={setStep}
          category={category}
          setCategory={setCategory}
          onClose={() => {
            setStep(1)
            setCategory('bank')
            onClose()
          }}
          onCreated={onCreated}
        />
      ) : null}
    </BottomSheet>
  )
}

function CreateAccountForm({
  today,
  members: _members,
  meId,
  step,
  setStep,
  category,
  setCategory,
  onClose,
  onCreated,
}: Omit<CreateAccountSheetProps, 'open'> & {
  step: 1 | 2 | 3
  setStep: (s: 1 | 2 | 3) => void
  category: AccountCategory
  setCategory: (c: AccountCategory) => void
}) {
  const { show } = useToast()
  const [providerId, setProviderId] = useState<string | null>('bca')
  const [providerName, setProviderName] = useState('')
  const [providerSearch, setProviderSearch] = useState('')
  const [name, setName] = useState('')
  const [ownerUserId, setOwnerUserId] = useState<string | null>(null)
  const [openingBalance, setOpeningBalance] = useState('0')
  const [openingDate, setOpeningDate] = useState(today)
  const [isDedicatedPocket, setIsDedicatedPocket] = useState(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const filteredProviders = useMemo(() => {
    if (category === 'cash') return []
    const list = providersForCategory(category)
    const q = providerSearch.trim().toLowerCase()
    if (!q) return list
    return list.filter((p) => p.name.toLowerCase().includes(q))
  }, [category, providerSearch])

  function selectCategory(next: AccountCategory) {
    setCategory(next)
    setProviderSearch('')
    setError(null)
    if (next === 'cash') {
      setProviderId(null)
      setProviderName('')
      setStep(3)
    } else {
      if (next === 'investment') setIsDedicatedPocket(false)
      setStep(2)
    }
  }

  function selectProvider(nextId: string) {
    setProviderId(nextId)
    if (nextId !== 'lain') setProviderName('')
    setError(null)
    setStep(3)
  }

  async function handleSubmit(e: FormEvent) {
    e.preventDefault()
    if (!name.trim()) {
      setError('Nama tampilan wajib diisi.')
      return
    }
    if (category !== 'cash' && providerId === 'lain' && !providerName.trim()) {
      setError('Nama penyedia wajib diisi jika memilih Lainnya.')
      return
    }
    const parsedBalance = parseRupiah(openingBalance)
    if (parsedBalance === null || parsedBalance < 0) {
      setError('Saldo awal tidak valid.')
      return
    }

    setSaving(true)
    setError(null)
    try {
      await apiFetch<AccountMutationResult>('/api/accounts', {
        method: 'POST',
        body: {
          operationId: freshPhase4OperationId('acc-create'),
          name: name.trim(),
          type: category,
          providerId: category === 'cash' ? null : providerId,
          providerName: category !== 'cash' && providerId === 'lain' ? providerName.trim() : null,
          isDedicatedPocket: category === 'investment' ? false : isDedicatedPocket,
          ownerUserId,
          openingBalance: parsedBalance,
          openingDate,
        },
      })
      show(`Rekening "${name.trim()}" berhasil ditambahkan.`, 'success')
      onCreated()
      onClose()
    } catch (err) {
      setError(errorMessage(err))
    } finally {
      setSaving(false)
    }
  }

  return (
    <>
      <div className="steps" style={{ marginBottom: 16 }}>
        <span className="sm muted b">Langkah {step} dari 3</span>
        <div className="st">
          <i className={cx(step >= 1 && 'on')} />
          <i className={cx(step >= 2 && 'on')} />
          <i className={cx(step >= 3 && 'on')} />
        </div>
      </div>

      {step === 1 ? (
        <div className="col">
          <p className="lead" style={{ marginBottom: 12 }}>
            Rekening jenis apa yang mau ditambahkan?
          </p>
          <div className="col tcards">
            {ACCOUNT_CATEGORIES.map((cat) => (
              <button
                key={cat.id}
                type="button"
                className="tcard"
                style={{ width: '100%', textAlign: 'left', cursor: 'pointer' }}
                onClick={() => selectCategory(cat.id)}
              >
                <span className={cx('tile', cat.id === 'investment' ? 'a' : 'g')}>
                  <Icon name={cat.icon} />
                </span>
                <span className="grow">
                  <span className="rt">{cat.label}</span>
                  <span className="rs">{cat.description}</span>
                </span>
                <Icon name="chevron-right" size="s" className="chev" />
              </button>
            ))}
          </div>
        </div>
      ) : null}

      {step === 2 && category !== 'cash' ? (
        <div className="col" style={{ gap: 12 }}>
          <div className="in">
            <Icon name="search" size="s" />
            <input
              type="search"
              placeholder={`Cari penyedia ${CATEGORY_LABEL[category].toLowerCase()}...`}
              value={providerSearch}
              onChange={(e) => setProviderSearch(e.target.value)}
              aria-label="Cari penyedia"
            />
          </div>

          {filteredProviders.length === 0 ? (
            <div className="state">
              <p className="muted">Tidak ada penyedia yang cocok dengan "{providerSearch}".</p>
              <button
                type="button"
                className="btn sec2 sm3"
                onClick={() => selectProvider('lain')}
              >
                Pakai "Lainnya"
              </button>
            </div>
          ) : (
            <div className="pvg">
              {filteredProviders.map((p) => (
                <button
                  key={p.id}
                  type="button"
                  className={cx('pv', providerId === p.id && 'on')}
                  onClick={() => selectProvider(p.id)}
                >
                  <ProviderLogo providerId={p.id} category={category} size="grid" />
                  <span>{p.name}</span>
                </button>
              ))}
              <button
                type="button"
                className={cx('pv', providerId === 'lain' && 'on')}
                onClick={() => selectProvider('lain')}
              >
                <ProviderLogo providerId="lain" category={category} size="grid" />
                <span>Lainnya</span>
              </button>
            </div>
          )}

          <div style={{ display: 'flex', justifyContent: 'space-between', marginTop: 4 }}>
            <button type="button" className="btn ghost sm3" onClick={() => setStep(1)}>
              <Icon name="arrow-left" size="s" />
              Ganti jenis
            </button>
          </div>
        </div>
      ) : null}

      {step === 3 ? (
        <form className="col" style={{ gap: 14 }} onSubmit={handleSubmit}>
          <div className="f">
            <span className="fl">Jenis rekening</span>
            <button
              type="button"
              className="in sel2"
              onClick={() => setStep(1)}
              aria-label={`Jenis rekening: ${CATEGORY_LABEL[category]}`}
            >
              <Icon
                name={ACCOUNT_CATEGORIES.find((c) => c.id === category)?.icon ?? 'landmark'}
              />
              <span className="grow" style={{ textAlign: 'left' }}>
                {CATEGORY_LABEL[category]}
              </span>
              <Icon name="chevron-down" />
            </button>
          </div>

          {category !== 'cash' ? (
            <div className="f">
              <span className="fl">Penyedia</span>
              <button
                type="button"
                className="in sel2 haslg"
                onClick={() => setStep(2)}
              >
                <ProviderLogo providerId={providerId} category={category} size="sm2" />
                <span className="grow" style={{ textAlign: 'left' }}>
                  {providerId === 'lain'
                    ? 'Lainnya'
                    : (findProvider(providerId)?.name ?? 'Pilih penyedia')}
                </span>
                <Icon name="chevron-down" />
              </button>
            </div>
          ) : null}

          {category !== 'cash' && providerId === 'lain' ? (
            <div className="f">
              <label className="fl" htmlFor="acc-provider-name">
                Nama penyedia
              </label>
              <input
                id="acc-provider-name"
                className="in"
                type="text"
                placeholder="Mis. Bank Syariah Indonesia"
                value={providerName}
                onChange={(e) => setProviderName(e.target.value)}
                maxLength={80}
                required
              />
            </div>
          ) : null}

          <div className="f">
            <label className="fl" htmlFor="acc-name">
              Nama tampilan
            </label>
            <input
              id="acc-name"
              className="in"
              type="text"
              placeholder={
                category === 'cash'
                  ? 'Mis. Uang tunai'
                  : category === 'investment'
                    ? 'Mis. Reksa Dana Bibit'
                    : 'Mis. Rekening harian'
              }
              value={name}
              onChange={(e) => setName(e.target.value)}
              maxLength={80}
              required
            />
          </div>

          <div className="f">
            <span className="fl">Pemilik</span>
            <div className="seg2">
              {meId ? (
                <button
                  type="button"
                  className={cx(ownerUserId === meId && 'on')}
                  aria-pressed={ownerUserId === meId}
                  onClick={() => setOwnerUserId(meId)}
                >
                  Milik saya
                </button>
              ) : null}
              <button
                type="button"
                className={cx(ownerUserId === null && 'on')}
                aria-pressed={ownerUserId === null}
                onClick={() => setOwnerUserId(null)}
              >
                Bersama
              </button>
            </div>
            <p className="xs muted">
              {ownerUserId !== null
                ? 'Terlihat oleh berdua. Hanya kamu yang dapat mengubah detail atau mengarsipkan rekening ini.'
                : 'Terlihat dan dapat dikelola oleh kedua anggota.'}
            </p>
          </div>

          <div className="f">
            <label className="fl" htmlFor="acc-opening-balance">
              Saldo awal
            </label>
            <div className="in amt num">
              <span className="cur">Rp</span>
              <input
                id="acc-opening-balance"
                className="grow"
                type="text"
                inputMode="numeric"
                value={openingBalance}
                onChange={(e) => setOpeningBalance(formatRupiahInput(e.target.value))}
                required
              />
            </div>
          </div>

          <div className="f">
            <label className="fl" htmlFor="acc-opening-date">
              Tanggal saldo awal
            </label>
            <input
              id="acc-opening-date"
              className="in"
              type="date"
              value={openingDate}
              onChange={(e) => setOpeningDate(e.target.value)}
              required
            />
          </div>

          {category !== 'investment' ? (
            <div className="f">
              <label
                className="ckrow"
                style={{ cursor: 'pointer' }}
              >
                <input
                  type="checkbox"
                  checked={isDedicatedPocket}
                  onChange={(e) => setIsDedicatedPocket(e.target.checked)}
                  style={{ position: 'absolute', opacity: 0, width: 1, height: 1 }}
                />
                <span className={cx('chk', isDedicatedPocket && 'on')}>
                  {isDedicatedPocket ? <Icon name="check" size="xs" /> : null}
                </span>
                <span>Jadikan kantong khusus satu pos ringkas</span>
              </label>
              <p className="hint">
                Dipakai untuk pemeriksaan sisa dana. Satu kantong hanya untuk satu pos.
              </p>
            </div>
          ) : null}

          {error ? <p className="err">{error}</p> : null}

          <button type="submit" className="btn pri" disabled={saving}>
            {saving ? 'Menyimpan...' : 'Simpan rekening'}
          </button>
        </form>
      ) : null}
    </>
  )
}

// ---------------------------------------------------------------------------
// Account Detail Sheet (rek-*)
// ---------------------------------------------------------------------------

interface AccountDetailSheetProps {
  account: AccountView | null
  meId?: string
  onClose: () => void
  onCheckBalance: (account: AccountView) => void
  onEdit: (account: AccountView) => void
  onArchive: (account: AccountView) => void
  onOpenAudit: (account: AccountView) => void
}

const GOAL_COLORS = ['var(--primary)', 'var(--accent)', '#5A8F7B', '#C97B63']

export function AccountDetailSheet({
  account,
  meId,
  onClose,
  onCheckBalance,
  onEdit,
  onArchive,
  onOpenAudit,
}: AccountDetailSheetProps) {
  if (!account) {
    return (
      <BottomSheet open={false} onClose={onClose} title="Detail rekening">
        {null}
      </BottomSheet>
    )
  }

  const providerLabel = accountProviderLabel(account)
  const subtitle =
    account.type === 'cash'
      ? 'Tunai'
      : `${CATEGORY_LABEL[account.type]} · ${providerLabel}`
  const isArchived = account.status === 'archived'
  const canManage = !account.ownerUserId || account.ownerUserId === meId

  return (
    <BottomSheet
      open={Boolean(account)}
      onClose={onClose}
      title={account.name}
      testId="sheet-account-detail"
    >
      <div className="col" style={{ gap: 14 }}>
        <div className="card">
          <div className="chosen">
            <ProviderLogo providerId={account.providerId} category={account.type} size="big2" />
            <div className="grow">
              <div className="rt">{account.name}</div>
              <div className="rs">{subtitle}</div>
            </div>
          </div>
          <hr className="sep" />
          <div>
            <span className="lbl">Saldo tercatat</span>
            <div className={cx('big num', account.cachedBalance < 0 && 'neg')}>
              {formatRupiahSigned(account.cachedBalance)}
            </div>
          </div>
          <div className="wrap">
            <span className="bdg">
              <Icon name="user" size="xs" />
              {ownerDisplayName(account.ownerUserId, account.ownerName, meId)}
            </span>
            {account.needsCheck ? (
              <span className="bdg a">
                <Icon name="alert-triangle" size="xs" />
                Perlu diperiksa
              </span>
            ) : account.lastCheckedAt ? (
              <span className="bdg g">
                <Icon name="check" size="xs" />
                Diperiksa {formatDateShort(account.lastCheckedAt)}
              </span>
            ) : null}
            {account.isDedicatedPocket ? (
              <span className="bdg g">
                <Icon name="wallet" size="xs" />
                Kantong khusus
              </span>
            ) : null}
          </div>
        </div>

        {!isArchived && canManage ? (
          <div className="btns">
            <button
              type="button"
              className="btn sec2 sm3"
              onClick={() => onCheckBalance(account)}
            >
              Periksa saldo
            </button>
            <Link
              to="/catat"
              className="btn sec2 sm3"
              onClick={onClose}
            >
              <Icon name="arrow-left-right" />
              Transfer
            </Link>
          </div>
        ) : null}

        <div className="card">
          <h2>Pembagian dana rekening</h2>
          {account.backingGoals.length > 0 ? (
            <div className="bar seg" role="img" aria-label="Pembagian alokasi">
              {account.backingGoals.map((g, idx) => (
                <i
                  key={g.goalId}
                  style={{
                    flex: Math.max(g.amount, 1),
                    background: GOAL_COLORS[idx % GOAL_COLORS.length],
                  }}
                />
              ))}
              {account.freeAmount > 0 ? (
                <i style={{ flex: account.freeAmount, background: 'var(--line-strong)' }} />
              ) : null}
            </div>
          ) : null}
          <div className="kvs">
            {account.backingGoals.map((g, idx) => (
              <div key={g.goalId} className="kv">
                <span className="k">
                  <span className={cx('dot', idx % 2 === 1 && 'a')} />
                  {g.goalName}
                </span>
                <span className="v">{formatRupiah(g.amount)}</span>
              </div>
            ))}
            <div className={cx('kv', account.backingGoals.length === 0 && 'tot')}>
              <span className="k">
                {account.backingGoals.length > 0 ? <span className="dot n" /> : null}
                Belum dialokasikan
              </span>
              <span className={cx('v', account.shortfall > 0 && 'neg')}>
                {formatRupiahSigned(account.freeAmount)}
              </span>
            </div>
          </div>
          {account.backingGoals.length > 0 ? (
            <p className="note">
              <Icon name="info" size="s" />
              <span>
                Dana tujuan menandai sebagian saldo ini. Nilai rekening tetap{' '}
                {formatRupiahSigned(account.cachedBalance)}.
              </span>
            </p>
          ) : null}
          {account.shortfall > 0 ? (
            <p className="note warn">
              <Icon name="alert-triangle" size="s" />
              <span>
                Saldo rekening kurang {formatRupiah(account.shortfall)} untuk menutup seluruh alokasi tujuan.
              </span>
            </p>
          ) : null}
        </div>

        <div className="card flush">
          <Link to="/riwayat" className="row" onClick={onClose}>
            <span className="tile">
              <Icon name="history" />
            </span>
            <span className="grow">
              <span className="rt">Riwayat rekening</span>
              <span className="rs">Lihat semua mutasi di Riwayat transaksi</span>
            </span>
            <Icon name="chevron-right" size="s" className="chev" />
          </Link>
          {!isArchived ? (
            canManage ? (
              <>
                <button
                  type="button"
                  className="row"
                  style={{ width: '100%', textAlign: 'left', cursor: 'pointer' }}
                  onClick={() => onEdit(account)}
                >
                  <span className="tile">
                    <Icon name="pencil" />
                  </span>
                  <span className="grow">
                    <span className="rt">Ubah detail rekening</span>
                    <span className="rs">Nama, jenis, penyedia, atau pemilik</span>
                  </span>
                  <Icon name="chevron-right" size="s" className="chev" />
                </button>
                <button
                  type="button"
                  className="row"
                  style={{ width: '100%', textAlign: 'left', cursor: 'pointer' }}
                  onClick={() => onArchive(account)}
                >
                  <span className="tile">
                    <Icon name="archive" />
                  </span>
                  <span className="grow">
                    <span className="rt">Arsipkan rekening</span>
                    <span className="rs">Sembunyikan dari daftar aktif</span>
                  </span>
                  <Icon name="chevron-right" size="s" className="chev" />
                </button>
              </>
            ) : (
              <p className="xs muted" style={{ padding: '4px 2px' }}>
                Rekening pribadi milik {account.ownerName}. Hanya pemilik yang dapat mengubah detail atau mengarsipkannya.
              </p>
            )
          ) : null}
          <button
            type="button"
            className="row"
            style={{ width: '100%', textAlign: 'left', cursor: 'pointer' }}
            onClick={() => onOpenAudit(account)}
          >
            <span className="tile">
              <Icon name="file-text" />
            </span>
            <span className="grow">
              <span className="rt">Riwayat perubahan</span>
              <span className="rs">Jejak audit rekening ini</span>
            </span>
            <Icon name="chevron-right" size="s" className="chev" />
          </button>
        </div>
      </div>
    </BottomSheet>
  )
}

// ---------------------------------------------------------------------------
// Edit Account Sheet (rek-ubah)
// ---------------------------------------------------------------------------

interface EditAccountSheetProps {
  account: AccountView | null
  members: MemberSummary[]
  meId?: string
  onClose: () => void
  onUpdated: () => void
  onOpenCheck: (account: AccountView) => void
}

export function EditAccountSheet({
  account,
  members,
  meId,
  onClose,
  onUpdated,
  onOpenCheck,
}: EditAccountSheetProps) {
  return (
    <BottomSheet
      open={Boolean(account)}
      onClose={onClose}
      title="Ubah detail rekening"
      testId="sheet-edit-account"
    >
      {account ? (
        <EditAccountForm
          key={`${account.id}:${account.revision}`}
          account={account}
          members={members}
          meId={meId}
          onClose={onClose}
          onUpdated={onUpdated}
          onOpenCheck={onOpenCheck}
        />
      ) : null}
    </BottomSheet>
  )
}

function EditAccountForm({
  account,
  meId,
  onClose,
  onUpdated,
  onOpenCheck,
}: Omit<EditAccountSheetProps, 'account'> & { account: AccountView }) {
  const { show } = useToast()
  const [name, setName] = useState(account.name)
  const [category, setCategory] = useState<AccountCategory>(account.type)
  const [providerId, setProviderId] = useState<string | null>(account.providerId)
  const [providerName, setProviderName] = useState(account.providerName ?? '')
  const [pickingProvider, setPickingProvider] = useState(false)
  const [ownerUserId, setOwnerUserId] = useState<string | null>(account.ownerUserId)
  const [isDedicatedPocket, setIsDedicatedPocket] = useState(account.isDedicatedPocket)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)

  async function handleSubmit(e: FormEvent) {
    e.preventDefault()
    if (!name.trim()) {
      setError('Nama tampilan wajib diisi.')
      return
    }
    setSaving(true)
    setError(null)
    try {
      await apiFetch<AccountMutationResult>(`/api/accounts/${account.id}`, {
        method: 'PATCH',
        body: {
          operationId: freshPhase4OperationId('acc-edit'),
          baseRevision: account.revision,
          name: name.trim(),
          type: category,
          providerId: category === 'cash' ? null : providerId,
          providerName: category !== 'cash' && providerId === 'lain' ? providerName.trim() : null,
          isDedicatedPocket: category === 'investment' ? false : isDedicatedPocket,
          ownerUserId,
        },
      })
      show('Detail rekening diperbarui.', 'success')
      onUpdated()
      onClose()
    } catch (err) {
      setError(errorMessage(err))
    } finally {
      setSaving(false)
    }
  }

  return pickingProvider && category !== 'cash' ? (
          <div className="col" style={{ gap: 12 }}>
            <div className="pvg">
              {providersForCategory(category).map((p) => (
                <button
                  key={p.id}
                  type="button"
                  className={cx('pv', providerId === p.id && 'on')}
                  onClick={() => {
                    setProviderId(p.id)
                    setProviderName('')
                    setPickingProvider(false)
                  }}
                >
                  <ProviderLogo providerId={p.id} category={category} size="grid" />
                  <span>{p.name}</span>
                </button>
              ))}
              <button
                type="button"
                className={cx('pv', providerId === 'lain' && 'on')}
                onClick={() => {
                  setProviderId('lain')
                  setPickingProvider(false)
                }}
              >
                <ProviderLogo providerId="lain" category={category} size="grid" />
                <span>Lainnya</span>
              </button>
            </div>
            <button type="button" className="btn ghost sm" onClick={() => setPickingProvider(false)}>
              Batal
            </button>
          </div>
        ) : (
          <form className="col" style={{ gap: 14 }} onSubmit={handleSubmit}>
            <div className="f">
              <label className="fl" htmlFor="edit-acc-name">
                Nama tampilan
              </label>
              <input
                id="edit-acc-name"
                className="in"
                type="text"
                value={name}
                onChange={(e) => setName(e.target.value)}
                maxLength={80}
                required
              />
            </div>

            <div className="f">
              <label className="fl" htmlFor="edit-acc-type">
                Jenis rekening
              </label>
              <select
                id="edit-acc-type"
                className="in"
                value={category}
                onChange={(e) => {
                  const next = e.target.value as AccountCategory
                  setCategory(next)
                  if (next === 'cash') {
                    setProviderId(null)
                    setProviderName('')
                  } else if (next !== category) {
                    setProviderId(providersForCategory(next)[0]?.id ?? 'lain')
                  }
                  if (next === 'investment') setIsDedicatedPocket(false)
                }}
              >
                {ACCOUNT_CATEGORIES.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.label}
                  </option>
                ))}
              </select>
            </div>

            {category !== 'cash' ? (
              <div className="f">
                <span className="fl">Penyedia</span>
                <button
                  type="button"
                  className="in sel2 haslg"
                  onClick={() => setPickingProvider(true)}
                >
                  <ProviderLogo providerId={providerId} category={category} size="sm2" />
                  <span className="grow" style={{ textAlign: 'left' }}>
                    {providerId === 'lain'
                      ? providerName || 'Lainnya'
                      : (findProvider(providerId)?.name ?? 'Pilih penyedia')}
                  </span>
                  <Icon name="chevron-down" />
                </button>
              </div>
            ) : null}

            {category !== 'cash' && providerId === 'lain' ? (
              <div className="f">
                <label className="fl" htmlFor="edit-provider-name">
                  Nama penyedia
                </label>
                <input
                  id="edit-provider-name"
                  className="in"
                  type="text"
                  value={providerName}
                  onChange={(e) => setProviderName(e.target.value)}
                  maxLength={80}
                />
              </div>
            ) : null}

            <div className="f">
              <span className="fl">Pemilik</span>
              <div className="seg2">
                {meId ? (
                  <button
                    type="button"
                    className={cx(ownerUserId === meId && 'on')}
                    aria-pressed={ownerUserId === meId}
                    onClick={() => setOwnerUserId(meId)}
                  >
                    Milik saya
                  </button>
                ) : null}
                <button
                  type="button"
                  className={cx(ownerUserId === null && 'on')}
                  aria-pressed={ownerUserId === null}
                  onClick={() => setOwnerUserId(null)}
                >
                  Bersama
                </button>
              </div>
              <p className="xs muted">
                {ownerUserId !== null
                  ? 'Terlihat oleh berdua. Hanya kamu yang dapat mengubah detail atau mengarsipkan rekening ini.'
                  : 'Terlihat dan dapat dikelola oleh kedua anggota.'}
              </p>
            </div>

            <div className="f">
              <span className="fl">Saldo awal</span>
              <div className="in dis num" aria-disabled="true">
                <span className="grow">{formatRupiah(account.openingBalance)}</span>
                <Icon name="lock" />
              </div>
              <p className="hint">
                Efektif {formatDateShort(account.openingDate)}. Untuk menyelaraskan saldo, pakai{' '}
                <button
                  type="button"
                  className="lnk"
                  style={{ display: 'inline', padding: 0, border: 0, background: 'none', cursor: 'pointer' }}
                  onClick={() => onOpenCheck(account)}
                >
                  Periksa saldo
                </button>
                .
              </p>
            </div>

            {category !== 'investment' ? (
              <div className="f">
                <label className="ckrow" style={{ cursor: 'pointer' }}>
                  <input
                    type="checkbox"
                    checked={isDedicatedPocket}
                    onChange={(e) => setIsDedicatedPocket(e.target.checked)}
                    style={{ position: 'absolute', opacity: 0, width: 1, height: 1 }}
                  />
                  <span className={cx('chk', isDedicatedPocket && 'on')}>
                    {isDedicatedPocket ? <Icon name="check" size="xs" /> : null}
                  </span>
                  <span>Jadikan kantong khusus satu pos ringkas</span>
                </label>
                <p className="hint">
                  Dipakai untuk pemeriksaan sisa dana. Satu kantong hanya untuk satu pos.
                </p>
              </div>
            ) : null}

            {error ? <p className="err">{error}</p> : null}

            <button type="submit" className="btn pri" disabled={saving}>
              {saving ? 'Menyimpan...' : 'Simpan perubahan'}
            </button>
          </form>
        )
}

// ---------------------------------------------------------------------------
// Check / Reconcile Balance Sheet (periksa-saldo)
// ---------------------------------------------------------------------------

interface CheckBalanceSheetProps {
  open: boolean
  accounts: AccountView[]
  initialAccountId: string | null
  meId?: string
  today: string
  onClose: () => void
  onReconciled: () => void
}

type CorrectionChoice = 'adjustment' | 'missing_expense' | 'check_only'

export function CheckBalanceSheet({
  open,
  accounts,
  initialAccountId,
  meId,
  today,
  onClose,
  onReconciled,
}: CheckBalanceSheetProps) {
  return (
    <BottomSheet open={open} onClose={onClose} title="Periksa saldo" testId="sheet-check-balance">
      {open ? (
        <CheckBalanceForm
          key={initialAccountId ?? 'default'}
          accounts={accounts}
          initialAccountId={initialAccountId}
          meId={meId}
          today={today}
          onClose={onClose}
          onReconciled={onReconciled}
        />
      ) : null}
    </BottomSheet>
  )
}

function CheckBalanceForm({
  accounts,
  initialAccountId,
  meId,
  today,
  onClose,
  onReconciled,
}: Omit<CheckBalanceSheetProps, 'open'>) {
  const { show } = useToast()
  const activeAccounts = useMemo(
    () =>
      accounts.filter(
        (a) => a.status === 'active' && (!meId || !a.ownerUserId || a.ownerUserId === meId),
      ),
    [accounts, meId],
  )
  const initialTarget =
    activeAccounts.find((a) => a.id === initialAccountId) ??
    activeAccounts.find((a) => a.needsCheck) ??
    activeAccounts[0]
  const [accountId, setAccountId] = useState(initialTarget?.id ?? '')
  const [occurredOn, setOccurredOn] = useState(today)
  const [actualBalance, setActualBalance] = useState(
    initialTarget ? formatRupiahInput(String(Math.max(0, initialTarget.cachedBalance))) : '',
  )
  const [choice, setChoice] = useState<CorrectionChoice>('adjustment')
  const [budgetItemId, setBudgetItemId] = useState('')
  const [note, setNote] = useState('')
  const [preview, setPreview] = useState<AccountReconcilePreview | null>(null)
  const [detailItems, setDetailItems] = useState<Array<{ id: string; name: string }>>([])
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const selectedAccount = activeAccounts.find((a) => a.id === accountId) ?? null

  useEffect(() => {
    if (!accountId) return
    const parsed = parseRupiah(actualBalance)
    if (parsed === null || parsed < 0) return
    let active = true
    apiFetch<AccountReconcilePreview>(`/api/accounts/${accountId}/reconcile/preview`, {
      method: 'POST',
      body: { actualBalance: parsed },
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
  }, [accountId, actualBalance])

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
        setBudgetItemId((prev) =>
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

  async function handleSubmit(e: FormEvent) {
    e.preventDefault()
    if (!selectedAccount) return
    const parsed = parseRupiah(actualBalance)
    if (parsed === null || parsed < 0) {
      setError('Saldo nyata wajib diisi.')
      return
    }
    const diff = preview ? preview.difference : parsed - selectedAccount.cachedBalance
    const effectiveBalance = choice === 'check_only' ? selectedAccount.cachedBalance : parsed
    const correctionType =
      choice === 'check_only' || diff === 0
        ? undefined
        : choice === 'missing_expense'
          ? 'missing_expense'
          : 'adjustment'

    if (correctionType === 'missing_expense' && !budgetItemId) {
      setError('Pilih pos budget detail untuk mencatat belanja yang belum tercatat.')
      return
    }

    setSaving(true)
    setError(null)
    try {
      const res = await apiFetch<AccountReconcileResult>(`/api/accounts/${selectedAccount.id}/reconcile`, {
        method: 'POST',
        body: {
          operationId: freshPhase4OperationId('acc-check'),
          actualBalance: effectiveBalance,
          occurredOn,
          correctionType,
          budgetItemId: correctionType === 'missing_expense' ? budgetItemId : null,
          description: note.trim() || undefined,
          note: note.trim() || null,
        },
      })
      show(
        res.status === 'checked'
          ? `Saldo ${selectedAccount.name} ditandai sudah diperiksa.`
          : `Saldo ${selectedAccount.name} diselaraskan.`,
        'success',
      )
      onReconciled()
      onClose()
    } catch (err) {
      setError(errorMessage(err))
    } finally {
      setSaving(false)
    }
  }

  const parsedActual = parseRupiah(actualBalance) ?? 0
  const recorded = preview?.recordedBalance ?? selectedAccount?.cachedBalance ?? 0
  const diff = preview?.difference ?? parsedActual - recorded

  return (
    <form className="col" style={{ gap: 14 }} onSubmit={handleSubmit}>
        <div className="f">
          <label className="fl" htmlFor="chk-account">
            Rekening
          </label>
          <select
            id="chk-account"
            className="in"
            value={accountId}
            onChange={(e) => {
              const nextId = e.target.value
              setAccountId(nextId)
              const acc = activeAccounts.find((a) => a.id === nextId)
              if (acc) setActualBalance(formatRupiahInput(String(Math.max(0, acc.cachedBalance))))
            }}
          >
            {activeAccounts.map((acc) => (
              <option key={acc.id} value={acc.id}>
                {acc.name} ({formatRupiahSigned(acc.cachedBalance)})
              </option>
            ))}
          </select>
        </div>

        <div className="f">
          <label className="fl" htmlFor="chk-date">
            Tanggal pemeriksaan
          </label>
          <input
            id="chk-date"
            className="in"
            type="date"
            value={occurredOn}
            onChange={(e) => setOccurredOn(e.target.value)}
            required
          />
        </div>

        <div className="f">
          <label className="fl" htmlFor="chk-actual">
            Saldo nyata sekarang
          </label>
          <div className="in amt num">
            <span className="cur">Rp</span>
            <input
              id="chk-actual"
              className="grow"
              type="text"
              inputMode="numeric"
              value={actualBalance}
              onChange={(e) => setActualBalance(formatRupiahInput(e.target.value))}
              required
            />
          </div>
        </div>

        <div className="card">
          <div className="kvs">
            <div className="kv">
              <span className="k">Saldo tercatat</span>
              <span className="v">{formatRupiahSigned(recorded)}</span>
            </div>
            <div className="kv">
              <span className="k">Saldo nyata</span>
              <span className="v">{formatRupiah(parsedActual)}</span>
            </div>
            <div className="kv tot">
              <span className="k">Selisih</span>
              <span className={cx('v', diff < 0 && 'neg', diff > 0 && 'pos')}>
                {formatRupiahSigned(diff)}
              </span>
            </div>
          </div>
        </div>

        <div className="f" role="radiogroup" aria-label="Jenis koreksi">
          <span className="fl">Jenis koreksi</span>
          <div className="col" style={{ gap: 8 }}>
            <button
              type="button"
              className={cx('choice', choice === 'adjustment' && 'sel')}
              role="radio"
              aria-checked={choice === 'adjustment'}
              style={{ textAlign: 'left', cursor: 'pointer' }}
              onClick={() => setChoice('adjustment')}
            >
              <span className="rad" />
              <div className="grow">
                <div className="rt">Penyesuaian saldo</div>
                <div className="rs">Menyelaraskan saldo tanpa menambah realisasi budget.</div>
              </div>
            </button>

            {diff < 0 ? (
              <button
                type="button"
                className={cx('choice', choice === 'missing_expense' && 'sel')}
                role="radio"
                aria-checked={choice === 'missing_expense'}
                style={{ textAlign: 'left', cursor: 'pointer' }}
                onClick={() => setChoice('missing_expense')}
              >
                <span className="rad" />
                <div className="grow">
                  <div className="rt">Belanja yang belum tercatat</div>
                  <div className="rs">Mencatat pengeluaran detail dan menambah realisasi pos.</div>
                </div>
              </button>
            ) : null}

            <button
              type="button"
              className={cx('choice', choice === 'check_only' && 'sel')}
              role="radio"
              aria-checked={choice === 'check_only'}
              style={{ textAlign: 'left', cursor: 'pointer' }}
              onClick={() => setChoice('check_only')}
            >
              <span className="rad" />
              <div className="grow">
                <div className="rt">Hanya tandai sudah diperiksa</div>
                <div className="rs">Saldo tercatat tidak diubah.</div>
              </div>
            </button>
          </div>
        </div>

        {choice === 'missing_expense' && diff < 0 ? (
          <div className="f">
            <label className="fl" htmlFor="chk-budget-item">
              Pos budget detail
            </label>
            <select
              id="chk-budget-item"
              className="in"
              value={budgetItemId}
              onChange={(e) => setBudgetItemId(e.target.value)}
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
          <label className="fl" htmlFor="chk-note">
            Alasan <span className="opt">(opsional)</span>
          </label>
          <textarea
            id="chk-note"
            className="in area"
            placeholder="Tambahkan catatan pemeriksaan"
            value={note}
            onChange={(e) => setNote(e.target.value)}
            maxLength={500}
          />
        </div>

        {error ? <p className="err">{error}</p> : null}

        <button type="submit" className="btn pri" disabled={saving || !selectedAccount}>
          {saving ? 'Menyimpan...' : 'Simpan pemeriksaan'}
        </button>
      </form>
  )
}

// ---------------------------------------------------------------------------
// Archive Sheet (arsip / arsip-tertahan)
// ---------------------------------------------------------------------------

interface ArchiveAccountSheetProps {
  account: AccountView | null
  onClose: () => void
  onArchived: () => void
}

export function ArchiveAccountSheet({
  account,
  onClose,
  onArchived,
}: ArchiveAccountSheetProps) {
  const { show } = useToast()
  const [archiving, setArchiving] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const blockedByGoals = Boolean(account && account.backingGoals.length > 0)
  const blockedByBalance = Boolean(account && account.cachedBalance !== 0)
  const isBlocked = blockedByGoals || blockedByBalance

  async function handleConfirm() {
    if (!account) return
    setArchiving(true)
    setError(null)
    try {
      await apiFetch<AccountArchiveResult>(`/api/accounts/${account.id}/archive`, {
        method: 'POST',
        body: {
          operationId: freshPhase4OperationId('acc-archive'),
          baseRevision: account.revision,
        },
      })
      show(`Rekening "${account.name}" diarsipkan.`, 'success')
      onArchived()
      onClose()
    } catch (err) {
      setError(errorMessage(err))
    } finally {
      setArchiving(false)
    }
  }

  return (
    <BottomSheet
      open={Boolean(account)}
      onClose={onClose}
      title={isBlocked ? 'Belum bisa diarsipkan' : 'Arsipkan rekening?'}
      testId="sheet-archive-account"
    >
      {account ? (
        <div className="col" style={{ gap: 14 }}>
          {isBlocked ? (
            <>
              <div className="banner warn">
                <Icon name="alert-triangle" size="s" />
                <div>
                  <strong>Rekening masih aktif dipakai</strong>
                  <p style={{ marginTop: 4 }}>
                    {blockedByGoals
                      ? `Rekening masih menopang ${account.backingGoals.map((g) => g.goalName).join(', ')}. Lepas atau pindahkan alokasi di halaman Tujuan terlebih dahulu.`
                      : `Saldo rekening masih ${formatRupiahSigned(account.cachedBalance)}. Nolkan saldo melalui Transfer atau Periksa saldo terlebih dahulu.`}
                  </p>
                </div>
              </div>
              <div className="btns">
                {blockedByGoals ? (
                  <Link to="/tujuan" className="btn pri" onClick={onClose}>
                    Buka Tujuan
                  </Link>
                ) : (
                  <Link to="/catat" className="btn pri" onClick={onClose}>
                    Buka Transfer
                  </Link>
                )}
                <button type="button" className="btn sec" onClick={onClose}>
                  Tutup
                </button>
              </div>
            </>
          ) : (
            <>
              <p className="muted">
                Rekening <strong>{account.name}</strong> akan disembunyikan dari daftar aktif. Riwayat
                transaksinya tetap aman dan bisa dilihat di daftar terarsip.
              </p>
              {error ? <p className="err">{error}</p> : null}
              <div className="btns">
                <button
                  type="button"
                  className="btn pri"
                  disabled={archiving}
                  onClick={handleConfirm}
                >
                  {archiving ? 'Mengarsipkan...' : 'Ya, arsipkan'}
                </button>
                <button type="button" className="btn sec" onClick={onClose}>
                  Batal
                </button>
              </div>
            </>
          )}
        </div>
      ) : null}
    </BottomSheet>
  )
}

// ---------------------------------------------------------------------------
// Archived Accounts List Sheet (rek-arsip-daftar / rek-arsip-kosong)
// ---------------------------------------------------------------------------

interface ArchivedAccountsSheetProps {
  open: boolean
  accounts: AccountView[]
  onClose: () => void
  onSelectAccount: (account: AccountView) => void
}

export function ArchivedAccountsSheet({
  open,
  accounts,
  onClose,
  onSelectAccount,
}: ArchivedAccountsSheetProps) {
  return (
    <BottomSheet
      open={open}
      onClose={onClose}
      title="Rekening terarsip"
      testId="sheet-archived-accounts"
    >
      {accounts.length === 0 ? (
        <div className="state">
          <p className="muted">Belum ada rekening yang diarsipkan.</p>
        </div>
      ) : (
        <div className="card flush">
          {accounts.map((acc) => (
            <button
              key={acc.id}
              type="button"
              className="row arow2"
              style={{ width: '100%', textAlign: 'left', cursor: 'pointer' }}
              onClick={() => onSelectAccount(acc)}
            >
              <ProviderLogo providerId={acc.providerId} category={acc.type} />
              <div className="grow">
                <div className="hrow">
                  <span className="rt grow">{acc.name}</span>
                  <span className="v b">{formatRupiahSigned(acc.cachedBalance)}</span>
                </div>
                <div className="rs">
                  {accountProviderLabel(acc)}
                  {acc.archivedAt ? ` · Diarsipkan ${formatDateShort(acc.archivedAt.slice(0, 10))}` : ''}
                </div>
              </div>
            </button>
          ))}
        </div>
      )}
    </BottomSheet>
  )
}
