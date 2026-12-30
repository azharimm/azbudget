import { Link, useNavigate } from '@tanstack/react-router'
import { useRef, useState } from 'react'
import { Icon } from '@/components/icon'
import { Illustration } from '@/components/illustration'
import { useSession } from '@/components/providers/session-provider'
import { useToast } from '@/components/providers/toast-provider'
import { GoogleSignInButton } from '@/components/public-nav'
import { BottomSheet } from '@/components/ui/bottom-sheet'
import { ProviderLogo } from '@/components/ui/provider-logo'
import { apiFetch, copyText, errorMessage } from '@/lib/api'
import { cx } from '@/lib/cx'
import {
  ACCOUNT_CATEGORIES,
  findProvider,
  providersForCategory,
  type AccountCategory,
} from '@/lib/providers'
import { TIMEZONE_OPTIONS } from '@/lib/timezones'
import { dateInTimeZone } from '@/shared/calendar'
import { formatRupiah, formatRupiahInput, parseRupiah } from '@/shared/format'
import type { OnboardingInput, OnboardingResponse } from '@/shared/auth'

type ApiAccountType = 'bank' | 'investment' | 'cash' | 'ewallet'
type Owner = 'self' | 'joint'
type ItemKind = 'expense' | 'allowance' | 'goal_deposit'
type ItemMode = 'detail' | 'summary_total' | 'summary_pocket'
type StepNumber = 0 | 1 | 2 | 3 | 4

interface AccountDraft {
  key: string
  name: string
  category: AccountCategory
  providerId: string | null
  isPocket: boolean
  owner: Owner
  openingBalance: string
  openingDate: string
}

interface BudgetDraft {
  key: string
  name: string
  kind: ItemKind
  owner: Owner
  plannedAmount: string
  mode: ItemMode
  pocketKey: string
  goalKey: string
}

interface GoalDraft {
  key: string
  name: string
  targetAmount: string
  accountKey: string
  initialAllocation: string
}

const ITEM_KINDS: Array<{ value: ItemKind; label: string }> = [
  { value: 'expense', label: 'Kebutuhan' },
  { value: 'allowance', label: 'Uang pegangan' },
  { value: 'goal_deposit', label: 'Setoran tujuan' },
]

function newAccount(key: string, openingDate: string): AccountDraft {
  return {
    key,
    name: 'Rekening harian',
    category: 'bank',
    providerId: 'bca',
    isPocket: false,
    owner: 'joint',
    openingBalance: '0',
    openingDate,
  }
}

function newBudgetDraft(key: string): BudgetDraft {
  return {
    key,
    name: '',
    kind: 'expense',
    owner: 'joint',
    plannedAmount: '',
    mode: 'summary_total',
    pocketKey: '',
    goalKey: '',
  }
}

function newGoalDraft(key: string): GoalDraft {
  return {
    key,
    name: '',
    targetAmount: '',
    accountKey: '',
    initialAllocation: '0',
  }
}

function toApiAccountType(account: AccountDraft): ApiAccountType {
  return account.category
}

function formatExpiry(iso: string): string {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return iso
  return date.toLocaleString('id-ID', { dateStyle: 'medium', timeStyle: 'short' })
}

export function OnboardingPage() {
  const { status, me, refresh } = useSession()
  const navigate = useNavigate()
  const toast = useToast()

  const keyCounter = useRef(1)
  const nextKey = (prefix: string) => {
    keyCounter.current += 1
    return `${prefix}-${keyCounter.current}`
  }

  const [step, setStep] = useState<StepNumber>(0)
  const [householdName, setHouseholdName] = useState('Rumah Kami')
  const [displayName, setDisplayName] = useState(() => me?.user.name ?? '')
  const [timezone, setTimezone] = useState('Asia/Jakarta')
  const [agreedShared, setAgreedShared] = useState(true)
  const [inviteEmail, setInviteEmail] = useState('')
  const [today, setToday] = useState(() => dateInTimeZone(Date.now(), 'Asia/Jakarta'))
  const [accounts, setAccounts] = useState<AccountDraft[]>(() => [newAccount('account-1', today)])
  const [budgetItems, setBudgetItems] = useState<BudgetDraft[]>([])
  const [goals, setGoals] = useState<GoalDraft[]>([])
  const [error, setError] = useState<string | null>(null)
  const [submitting, setSubmitting] = useState(false)
  const [opening, setOpening] = useState(false)
  const [success, setSuccess] = useState<OnboardingResponse | null>(null)

  const [providerPickerKey, setProviderPickerKey] = useState<string | null>(null)
  const [providerSearch, setProviderSearch] = useState('')

  function validateStep1(): string | null {
    const name = householdName.trim()
    if (!name) return 'Nama ruang keluarga wajib diisi.'
    if (name.length > 80) return 'Nama ruang keluarga maksimal 80 karakter.'
    if (/[<>]/u.test(name)) return 'Nama ruang keluarga tidak boleh mengandung < atau >.'
    if (!agreedShared) return 'Centang persetujuan bahwa data terlihat oleh kedua anggota.'
    const email = inviteEmail.trim()
    if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/u.test(email)) {
      return 'Format email pasangan tidak valid.'
    }
    return null
  }

  function validateAccounts(): string | null {
    if (accounts.length === 0) return 'Tambahkan minimal satu rekening untuk mulai.'
    for (const [index, account] of accounts.entries()) {
      const label = `Rekening ${index + 1}`
      if (!account.name.trim()) return `${label}: nama rekening wajib diisi.`
      if (account.name.trim().length > 80) return `${label}: nama rekening maksimal 80 karakter.`
      const balance = parseRupiah(account.openingBalance)
      if (balance === null || balance < 0) {
        return `${label}: saldo awal harus nominal Rupiah bulat, minimal Rp0.`
      }
      if (!/^\d{4}-\d{2}-\d{2}$/u.test(account.openingDate)) {
        return `${label}: tanggal acuan saldo awal tidak valid.`
      }
    }
    return null
  }

  function validateBudgetItems(requireGoalLink: boolean): string | null {
    const pocketIndexes = new Map(accounts.map((account, index) => [account.key, index]))
    for (const [index, item] of budgetItems.entries()) {
      const label = `Pos budget ${index + 1}`
      if (!item.name.trim()) return `${label}: nama pos wajib diisi.`
      if (item.name.trim().length > 80) return `${label}: nama pos maksimal 80 karakter.`
      const amount = parseRupiah(item.plannedAmount)
      if (amount === null || amount < 1) {
        return `${label}: nominal rencana harus lebih dari Rp0.`
      }
      if (item.kind === 'goal_deposit') {
        if (requireGoalLink && !goals.some((goal) => goal.key === item.goalKey)) {
          return `${label}: pilih tujuan untuk pos setoran tujuan.`
        }
      } else if (item.mode === 'summary_pocket') {
        const pocketIdx = pocketIndexes.get(item.pocketKey)
        const pocket = pocketIdx === undefined ? undefined : accounts[pocketIdx]
        if (!pocket || !pocket.isPocket) {
          return `${label}: metode sisa dana wajib terhubung ke rekening kantong khusus.`
        }
      }
    }
    return null
  }

  function validateGoals(): string | null {
    const allocatedByAccount = new Map<string, number>()
    for (const [index, goal] of goals.entries()) {
      const label = `Tujuan ${index + 1}`
      if (!goal.name.trim()) return `${label}: nama tujuan wajib diisi.`
      if (goal.name.trim().length > 80) return `${label}: nama tujuan maksimal 80 karakter.`
      if (goal.targetAmount.trim()) {
        const target = parseRupiah(goal.targetAmount)
        if (target === null || target < 1) {
          return `${label}: target nominal harus lebih dari 0 atau dikosongkan.`
        }
      }
      const allocation = goal.initialAllocation.trim() ? parseRupiah(goal.initialAllocation) : 0
      if (allocation === null || allocation < 0) {
        return `${label}: alokasi awal harus nominal Rupiah bulat, minimal 0.`
      }
      if (allocation > 0) {
        const account = accounts.find((item) => item.key === goal.accountKey)
        if (!account) return `${label}: alokasi awal memerlukan rekening penyimpan dana.`
        const nextTotal = (allocatedByAccount.get(account.key) ?? 0) + allocation
        allocatedByAccount.set(account.key, nextTotal)
        const opening = parseRupiah(account.openingBalance) ?? 0
        if (nextTotal > opening) {
          return `${label}: total alokasi tujuan melebihi saldo rekening "${account.name.trim() || 'Rekening'}".`
        }
      }
    }
    return null
  }

  function validateForStep(target: StepNumber, skipGoals = false): string | null {
    if (target >= 1) {
      const step1 = validateStep1()
      if (step1) return step1
    }
    if (target >= 2) {
      const step2 = validateAccounts()
      if (step2) return step2
    }
    if (target >= 3 && !skipGoals) {
      const step3 = validateGoals()
      if (step3) return step3
    }
    if (target >= 4) {
      const step4 = validateBudgetItems(false)
      if (step4) return step4
    }
    return null
  }

  function goToStep(next: StepNumber) {
    setError(null)
    if (next > step) {
      const message = validateForStep(next)
      if (message) {
        setError(message)
        return
      }
    }
    setStep(next)
  }

  function skipInvite() {
    setError(null)
    const step1 = validateStep1()
    if (step1) {
      setError(step1)
      return
    }
    setInviteEmail('')
    setStep(2)
  }

  function buildPayload(skipGoals: boolean): OnboardingInput {
    const activeGoals = skipGoals ? [] : goals
    const accountIndexByKey = new Map(accounts.map((account, index) => [account.key, index]))
    const goalIndexByKey = new Map(activeGoals.map((goal, index) => [goal.key, index]))

    return {
      householdName: householdName.trim(),
      timezone,
      accounts: accounts.map((account) => ({
        name: account.name.trim(),
        type: toApiAccountType(account),
        providerId: account.category === 'cash' ? null : account.providerId,
        providerName: null,
        isDedicatedPocket: account.isPocket && account.category !== 'investment',
        owner: account.owner,
        openingBalance: parseRupiah(account.openingBalance) ?? 0,
        openingDate: account.openingDate,
      })),
      budgetItems: budgetItems.map((item) => {
        const base = {
          name: item.name.trim(),
          kind: item.kind,
          owner: item.owner,
          plannedAmount: parseRupiah(item.plannedAmount) ?? 0,
        }
        if (item.kind === 'goal_deposit') {
          return {
            ...base,
            goalIndex: goalIndexByKey.get(item.goalKey) ?? null,
            mode: null,
            pocketAccountIndex: null,
          }
        }
        return {
          ...base,
          mode: item.mode,
          pocketAccountIndex:
            item.mode === 'summary_pocket' ? (accountIndexByKey.get(item.pocketKey) ?? null) : null,
          goalIndex: null,
        }
      }),
      goals: activeGoals.map((goal) => ({
        name: goal.name.trim(),
        targetAmount: goal.targetAmount.trim() ? parseRupiah(goal.targetAmount) : null,
        accountIndex: goal.accountKey ? (accountIndexByKey.get(goal.accountKey) ?? null) : null,
        initialAllocation: goal.initialAllocation.trim() ? (parseRupiah(goal.initialAllocation) ?? 0) : 0,
      })),
      invite: inviteEmail.trim() ? { email: inviteEmail.trim().toLowerCase() } : null,
    }
  }

  async function finish(skipGoals = false) {
    if (submitting) return
    setError(null)
    const message =
      validateForStep(1) ??
      validateAccounts() ??
      (skipGoals ? null : validateGoals()) ??
      validateBudgetItems(true)
    if (message) {
      setError(message)
      return
    }
    setSubmitting(true)
    try {
      const response = await apiFetch<OnboardingResponse>('/api/onboarding', {
        method: 'POST',
        body: buildPayload(skipGoals),
      })
      if (response.invitation) {
        setSuccess(response)
        setSubmitting(false)
        return
      }
      await refresh()
      await navigate({ to: '/', replace: true })
    } catch (err) {
      setError(
        errorMessage(err, {
          CONFLICT: 'Akun ini sudah tergabung di ruang keluarga aktif. Satu akun hanya bisa punya satu ruang.',
        }),
      )
      setSubmitting(false)
    }
  }

  async function createEmptySpaceForImport() {
    if (submitting) return
    setError(null)
    setSubmitting(true)
    try {
      await apiFetch<{ household: unknown }>('/api/households', {
        method: 'POST',
        body: { householdName: householdName.trim() || 'Ruang Keluarga', timezone },
      })
      toast.show('Ruang kosong dibuat. Silakan impor cadangan JSON.', 'folder-open')
      await refresh()
      await navigate({ to: '/pengaturan', replace: true })
    } catch (err) {
      setError(
        errorMessage(err, {
          CONFLICT: 'Akun ini sudah tergabung di ruang keluarga aktif. Satu akun hanya bisa punya satu ruang.',
        }),
      )
      setSubmitting(false)
    }
  }

  async function openSummary() {
    if (opening) return
    setOpening(true)
    await refresh()
    await navigate({ to: '/', replace: true })
  }

  async function handleCopyInvite() {
    if (!success?.invitation) return
    const ok = await copyText(success.invitation.url)
    toast.show(
      ok ? 'Tautan undangan disalin' : 'Gagal menyalin. Salin manual dari kolom tautan.',
      ok ? 'copy' : 'alert-circle',
    )
  }

  if (status === 'loading') {
    return (
      <div className="narrow">
        <div className="app">
          <header className="top sub">
            <span style={{ width: 8 }} />
            <h1>Memuat…</h1>
          </header>
          <main id="main" tabIndex={-1}>
            <div className="col" aria-busy="true">
              <div className="sk" style={{ width: '100%', height: 64, borderRadius: 12 }} />
              <div className="sk" style={{ width: '100%', height: 48, borderRadius: 12 }} />
              <div className="sk" style={{ width: '100%', height: 48, borderRadius: 12 }} />
            </div>
          </main>
        </div>
      </div>
    )
  }

  if (status === 'anonymous') {
    return (
      <div className="auth" data-testid="onboarding-login">
        <div>
          <span className="brand">
            <img src="/brand/mark.svg" alt="" width={32} height={32} />
            <span>AzBudget</span>
          </span>
        </div>
        <main className="body" id="main" tabIndex={-1} style={{ padding: 0 }}>
          <Illustration name="lock" />
          <div className="col" style={{ gap: 10, textAlign: 'center' }}>
            <h1 className="title-xl">Masuk dulu untuk mulai</h1>
            <p className="muted">
              Onboarding menyimpan data ruang keluarga nyata ke akun Google kamu.
            </p>
          </div>
        </main>
        <div className="foot">
          <GoogleSignInButton next="/onboarding" />
          <Link className="btn ghost blk" to="/">
            Kembali
          </Link>
        </div>
      </div>
    )
  }

  if (success) {
    const invite = success.invitation
    return (
      <div className="narrow" data-testid="onboarding-success">
        <div className="app">
          <header className="top sub">
            <span style={{ width: 8 }} />
            <h1>Selesai</h1>
          </header>
          <main id="main" tabIndex={-1}>
            <div className="state">
              <Illustration name="done" />
              <h2>Ruang keluargamu siap</h2>
              <p>
                {success.overview.household.name} sudah tersimpan.
                {invite ? ' Bagikan tautan undangan privat ini kepada pasanganmu.' : ''}
              </p>
            </div>

            {invite ? (
              <div className="col" style={{ gap: 12 }}>
                <div className="ban g" role="status">
                  <Icon name="circle-check" />
                  <div className="grow">
                    <b>Undangan siap dibagikan</b>
                    <p>Berlaku 1x pakai sampai {formatExpiry(invite.expiresAt)}.</p>
                  </div>
                </div>
                <div className="f">
                  <span className="fl">Tautan undangan privat</span>
                  <div className="in">
                    <input
                      className="grow"
                      style={{ border: 0, background: 'none', outline: 'none' }}
                      readOnly
                      value={invite.url}
                      aria-label="Tautan undangan"
                      data-testid="invite-url"
                    />
                    <button
                      type="button"
                      className="ib"
                      style={{ width: 32, height: 32 }}
                      onClick={() => void handleCopyInvite()}
                      aria-label="Salin tautan"
                    >
                      <Icon name="copy" size="s" />
                    </button>
                  </div>
                </div>
              </div>
            ) : null}
          </main>
          <footer className="dock">
            <button
              type="button"
              className="btn"
              onClick={() => void openSummary()}
              disabled={opening}
              data-testid="open-summary"
            >
              {opening ? 'Membuka…' : 'Buka Ringkasan'}
            </button>
          </footer>
        </div>
      </div>
    )
  }

  const pocketAccounts = accounts.filter((account) => account.isPocket && account.category !== 'investment')
  const hasGoalDepositItem = budgetItems.some((item) => item.kind === 'goal_deposit')
  const activePickerAccount = providerPickerKey
    ? accounts.find((account) => account.key === providerPickerKey) ?? null
    : null

  const stepHeaders: Record<StepNumber, { title: string; back: () => void }> = {
    0: { title: 'Selamat datang', back: () => { setError(null); void navigate({ to: '/' }) } },
    1: { title: 'Buat ruang keluarga', back: () => { setError(null); setStep(0) } },
    2: { title: 'Rekening & saldo awal', back: () => { setError(null); setStep(1) } },
    3: { title: 'Tujuan finansial', back: () => { setError(null); setStep(2) } },
    4: { title: 'Susun budget', back: () => { setError(null); setStep(3) } },
  }

  return (
    <div className="narrow" data-testid="onboarding-wizard">
      <div className="app">
        <header className="top sub">
          <button
            type="button"
            className="ib"
            onClick={stepHeaders[step].back}
            aria-label="Kembali"
          >
            <Icon name="arrow-left" />
          </button>
          <h1>{stepHeaders[step].title}</h1>
        </header>

        <main id="main" tabIndex={-1}>
          {step === 0 ? (
            <>
              <h2 className="title-xl">Mulai dari mana?</h2>
              <p className="lead">
                Akun {me?.user.email ?? ''} belum tergabung di ruang keluarga mana pun.
              </p>
              <div className="card flush">
                <button
                  type="button"
                  className="row"
                  style={{ width: '100%', textAlign: 'left', border: 0, background: 'none', cursor: 'pointer' }}
                  onClick={() => setStep(1)}
                  data-testid="start-create-space"
                >
                  <span className="tile g">
                    <Icon name="house" />
                  </span>
                  <span className="grow">
                    <span className="rt" style={{ display: 'block' }}>Buat ruang keluarga</span>
                    <span className="rs" style={{ display: 'block' }}>Mulai sendiri atau bersama pasangan.</span>
                  </span>
                  <Icon name="chevron-right" size="s" className="chev" />
                </button>
                <button
                  type="button"
                  className="row"
                  style={{ width: '100%', textAlign: 'left', border: 0, background: 'none', cursor: 'pointer' }}
                  onClick={() => void createEmptySpaceForImport()}
                  disabled={submitting}
                  data-testid="start-import-space"
                >
                  <span className="tile i">
                    <Icon name="upload" />
                  </span>
                  <span className="grow">
                    <span className="rt" style={{ display: 'block' }}>Pulihkan dari cadangan</span>
                    <span className="rs" style={{ display: 'block' }}>Impor cadangan AzBudget ke ruang baru yang kosong.</span>
                  </span>
                  <Icon name="chevron-right" size="s" className="chev" />
                </button>
              </div>
              <p className="note">
                <Icon name="info" size="s" />
                <span>Satu akun aktif di satu ruang keluarga. Jika menerima undangan, buka tautan dari pasanganmu.</span>
              </p>
            </>
          ) : null}

          {step > 0 ? (
            <div className="steps" aria-label={`Langkah ${step} dari 4`}>
              <span className="sm muted b">Langkah {step} dari 4</span>
              <div className="st">
                {[1, 2, 3, 4].map((n) => (
                  <i key={n} className={n <= step ? 'on' : undefined} />
                ))}
              </div>
            </div>
          ) : null}

          {error ? (
            <div className="ban r" role="alert">
              <Icon name="circle-alert" />
              <div className="grow">
                <b>Periksa isian dulu</b>
                <p>{error}</p>
              </div>
            </div>
          ) : null}

          {step === 1 ? (
            <div className="col">
              <div className="f">
                <label className="fl" htmlFor="onb-household">Nama ruang keluarga</label>
                <div className="in">
                  <input
                    id="onb-household"
                    className="grow"
                    style={{ border: 0, background: 'none', outline: 'none' }}
                    value={householdName}
                    onChange={(event) => setHouseholdName(event.target.value)}
                    maxLength={80}
                    data-testid="onb-household-name"
                  />
                </div>
              </div>

              <div className="f">
                <label className="fl" htmlFor="onb-display-name">Nama tampilan kamu</label>
                <div className="in">
                  <input
                    id="onb-display-name"
                    className="grow"
                    style={{ border: 0, background: 'none', outline: 'none' }}
                    value={displayName}
                    onChange={(event) => setDisplayName(event.target.value)}
                    maxLength={80}
                  />
                </div>
              </div>

              <div className="f">
                <label className="fl" htmlFor="onb-timezone">Zona waktu</label>
                <div className="in">
                  <Icon name="globe" />
                  <select
                    id="onb-timezone"
                    className="grow"
                    style={{ border: 0, background: 'none', outline: 'none' }}
                    value={timezone}
                    onChange={(event) => {
                      const nextTz = event.target.value
                      setTimezone(nextTz)
                      const nextDate = dateInTimeZone(Date.now(), nextTz)
                      setToday(nextDate)
                      setAccounts((current) =>
                        current.map((acc) => ({ ...acc, openingDate: nextDate })),
                      )
                    }}
                  >
                    {TIMEZONE_OPTIONS.map((option) => (
                      <option key={option.value} value={option.value}>
                        {option.label}
                      </option>
                    ))}
                  </select>
                </div>
                <p className="hint">Periode budget mengikuti bulan kalender di zona waktu ini.</p>
              </div>

              <div className="f">
                <span className="fl">Mata uang</span>
                <div className="in dis" aria-disabled="true">
                  <span className="grow">Rupiah (IDR)</span>
                  <Icon name="lock" />
                </div>
                <p className="hint">Rupiah adalah satu-satunya mata uang saat ini.</p>
              </div>

              <div className="ban n" role="status">
                <Icon name="eye" />
                <div className="grow">
                  <b>Semua data terlihat bersama</b>
                  <p>Kedua anggota dapat melihat dan mengelola budget, rekening, dan catatan di ruang ini.</p>
                </div>
              </div>

              <button
                type="button"
                className="ckrow"
                style={{ border: 0, background: 'none', padding: 0, textAlign: 'left', cursor: 'pointer' }}
                role="checkbox"
                aria-checked={agreedShared}
                onClick={() => setAgreedShared((prev) => !prev)}
              >
                <span className={cx('chk', agreedShared && 'on')}>
                  {agreedShared ? <Icon name="check" size="xs" /> : null}
                </span>
                <span>Saya memahami bahwa semua data di ruang ini terlihat oleh kedua anggota.</span>
              </button>

              <hr className="sep" />

              <div className="f">
                <label className="fl" htmlFor="onb-invite-email">
                  Email Google pasangan <span className="opt">(opsional)</span>
                </label>
                <div className="in">
                  <Icon name="mail" />
                  <input
                    id="onb-invite-email"
                    type="email"
                    className="grow"
                    style={{ border: 0, background: 'none', outline: 'none' }}
                    value={inviteEmail}
                    onChange={(event) => setInviteEmail(event.target.value)}
                    placeholder="pasangan@gmail.com"
                  />
                </div>
                <p className="hint">
                  Undangan bersifat privat, berlaku 1x pakai (48 jam), dan bisa dibuat nanti dari Pengaturan.
                </p>
              </div>
            </div>
          ) : null}

          {step === 2 ? (
            <div className="col">
              <p className="lead">
                Catat tempat uang kalian disimpan. Saldo diperbarui manual, tanpa integrasi bank.
              </p>

              {accounts.map((account, index) => {
                const provider = findProvider(account.providerId)
                return (
                  <div key={account.key} className="card">
                    <div className="hrow">
                      <h2>Rekening {index + 1}</h2>
                      {accounts.length > 1 ? (
                        <button
                          type="button"
                          className="lnk"
                          style={{ border: 0, background: 'none', cursor: 'pointer', color: 'var(--bad-ink)' }}
                          onClick={() =>
                            setAccounts((current) => current.filter((item) => item.key !== account.key))
                          }
                        >
                          Hapus
                        </button>
                      ) : null}
                    </div>

                    <div className="f">
                      <span className="fl">Jenis rekening</span>
                      <div className="chips tchips">
                        {ACCOUNT_CATEGORIES.map((cat) => (
                          <button
                            key={cat.id}
                            type="button"
                            className={cx('chip', account.category === cat.id && 'on')}
                            onClick={() => {
                              const firstProvider =
                                cat.id === 'cash' ? null : providersForCategory(cat.id)[0]?.id ?? null
                              setAccounts((current) =>
                                current.map((item) =>
                                  item.key === account.key
                                    ? {
                                        ...item,
                                        category: cat.id,
                                        providerId: firstProvider,
                                        isPocket: cat.id === 'investment' ? false : item.isPocket,
                                      }
                                    : item,
                                ),
                              )
                            }}
                          >
                            {cat.label}
                          </button>
                        ))}
                      </div>
                    </div>

                    {account.category !== 'cash' ? (
                      <div className="f">
                        <span className="fl">Penyedia</span>
                        <button
                          type="button"
                          className="in haslg"
                          style={{ cursor: 'pointer', textAlign: 'left' }}
                          onClick={() => {
                            setProviderSearch('')
                            setProviderPickerKey(account.key)
                          }}
                        >
                          <ProviderLogo
                            providerId={account.providerId}
                            category={account.category}
                            size="sm2"
                          />
                          <span className="grow">{provider?.name ?? 'Penyedia lainnya'}</span>
                          <Icon name="chevron-down" />
                        </button>
                      </div>
                    ) : null}

                    <div className="f">
                      <label className="fl" htmlFor={`acc-name-${account.key}`}>Nama rekening</label>
                      <div className="in">
                        <input
                          id={`acc-name-${account.key}`}
                          className="grow"
                          style={{ border: 0, background: 'none', outline: 'none' }}
                          value={account.name}
                          onChange={(event) =>
                            setAccounts((current) =>
                              current.map((item) =>
                                item.key === account.key ? { ...item, name: event.target.value } : item,
                              ),
                            )
                          }
                          maxLength={80}
                        />
                      </div>
                      <p className="hint">Cukup nama tampilan. Nomor rekening tidak diperlukan.</p>
                    </div>

                    <div className="f">
                      <span className="fl">Pemilik</span>
                      <div className="seg2">
                        {(
                          [
                            ['joint', 'Bersama'],
                            ['self', 'Pribadi'],
                          ] as const
                        ).map(([value, label]) => (
                          <button
                            key={value}
                            type="button"
                            className={account.owner === value ? 'on' : undefined}
                            onClick={() =>
                              setAccounts((current) =>
                                current.map((item) =>
                                  item.key === account.key ? { ...item, owner: value } : item,
                                ),
                              )
                            }
                          >
                            {label}
                          </button>
                        ))}
                      </div>
                    </div>

                    <div className="f">
                      <label className="fl" htmlFor={`acc-bal-${account.key}`}>Saldo awal</label>
                      <div className="in amt num">
                        <span className="cur">Rp</span>
                        <input
                          id={`acc-bal-${account.key}`}
                          className="grow"
                          style={{ border: 0, background: 'none', outline: 'none', fontWeight: 700 }}
                          inputMode="numeric"
                          value={account.openingBalance}
                          onChange={(event) =>
                            setAccounts((current) =>
                              current.map((item) =>
                                item.key === account.key
                                  ? { ...item, openingBalance: formatRupiahInput(event.target.value) }
                                  : item,
                              ),
                            )
                          }
                        />
                      </div>
                      <p className="hint">Saldo awal tidak dihitung sebagai pemasukan bulan ini.</p>
                    </div>

                    <div className="f">
                      <label className="fl" htmlFor={`acc-date-${account.key}`}>Tanggal acuan saldo awal</label>
                      <div className="in">
                        <Icon name="calendar" />
                        <input
                          id={`acc-date-${account.key}`}
                          type="date"
                          className="grow"
                          style={{ border: 0, background: 'none', outline: 'none' }}
                          value={account.openingDate}
                          onChange={(event) =>
                            setAccounts((current) =>
                              current.map((item) =>
                                item.key === account.key ? { ...item, openingDate: event.target.value } : item,
                              ),
                            )
                          }
                        />
                      </div>
                    </div>

                    {account.category !== 'investment' ? (
                      <div className="f">
                        <button
                          type="button"
                          className="ckrow"
                          style={{ border: 0, background: 'none', padding: 0, textAlign: 'left', cursor: 'pointer' }}
                          role="checkbox"
                          aria-checked={account.isPocket}
                          onClick={() =>
                            setAccounts((current) =>
                              current.map((item) =>
                                item.key === account.key ? { ...item, isPocket: !item.isPocket } : item,
                              ),
                            )
                          }
                        >
                          <span className={cx('chk', account.isPocket && 'on')}>
                            {account.isPocket ? <Icon name="check" size="xs" /> : null}
                          </span>
                          <span>Jadikan kantong khusus satu pos ringkas</span>
                        </button>
                        <p className="hint">Dipakai untuk pemeriksaan sisa dana. Satu kantong hanya untuk satu pos.</p>
                      </div>
                    ) : null}
                  </div>
                )
              })}

              {accounts.length < 12 ? (
                <button
                  type="button"
                  className="btn sec2 blk"
                  onClick={() =>
                    setAccounts((current) => [...current, newAccount(nextKey('account'), today)])
                  }
                >
                  <Icon name="plus" />
                  <span>Tambah rekening lain</span>
                </button>
              ) : null}
            </div>
          ) : null}

          {step === 4 ? (
            <div className="col">
              <p className="lead">
                Tambahkan pos budget awal (opsional). Cara mencatat dipilih per pos dan keduanya sama-sama sah.
              </p>

              {budgetItems.map((item, index) => (
                <div key={item.key} className="card">
                  <div className="hrow">
                    <h2>Pos {index + 1}</h2>
                    <button
                      type="button"
                      className="lnk"
                      style={{ border: 0, background: 'none', cursor: 'pointer', color: 'var(--bad-ink)' }}
                      onClick={() =>
                        setBudgetItems((current) => current.filter((entry) => entry.key !== item.key))
                      }
                    >
                      Hapus
                    </button>
                  </div>

                  <div className="f">
                    <label className="fl" htmlFor={`item-name-${item.key}`}>Nama pos</label>
                    <div className="in">
                      <input
                        id={`item-name-${item.key}`}
                        className="grow"
                        style={{ border: 0, background: 'none', outline: 'none' }}
                        value={item.name}
                        onChange={(event) =>
                          setBudgetItems((current) =>
                            current.map((entry) =>
                              entry.key === item.key ? { ...entry, name: event.target.value } : entry,
                            ),
                          )
                        }
                        placeholder="Mis. Belanja dapur"
                      />
                    </div>
                  </div>

                  <div className="f">
                    <span className="fl">Jenis pos</span>
                    <div className="chips">
                      {ITEM_KINDS.map((kind) => (
                        <button
                          key={kind.value}
                          type="button"
                          className={cx('chip', item.kind === kind.value && 'on')}
                          onClick={() =>
                            setBudgetItems((current) =>
                              current.map((entry) =>
                                entry.key === item.key
                                  ? {
                                      ...entry,
                                      kind: kind.value,
                                      goalKey:
                                        kind.value === 'goal_deposit'
                                          ? entry.goalKey || (goals[0]?.key ?? '')
                                          : entry.goalKey,
                                    }
                                  : entry,
                              ),
                            )
                          }
                        >
                          {kind.label}
                        </button>
                      ))}
                    </div>
                  </div>

                  <div className="f">
                    <label className="fl" htmlFor={`item-amt-${item.key}`}>Nominal rencana</label>
                    <div className="in num">
                      <span className="cur">Rp</span>
                      <input
                        id={`item-amt-${item.key}`}
                        className="grow"
                        style={{ border: 0, background: 'none', outline: 'none', fontWeight: 700 }}
                        inputMode="numeric"
                        value={item.plannedAmount}
                        onChange={(event) =>
                          setBudgetItems((current) =>
                            current.map((entry) =>
                              entry.key === item.key
                                ? { ...entry, plannedAmount: formatRupiahInput(event.target.value) }
                                : entry,
                            ),
                          )
                        }
                      />
                    </div>
                  </div>

                  {item.kind === 'goal_deposit' ? (
                    <div className="f">
                      <label className="fl" htmlFor={`item-goal-${item.key}`}>
                        Tujuan finansial
                      </label>
                      <div className="in">
                        <select
                          id={`item-goal-${item.key}`}
                          className="grow"
                          style={{ border: 0, background: 'none', outline: 'none' }}
                          value={item.goalKey}
                          onChange={(event) =>
                            setBudgetItems((current) =>
                              current.map((entry) =>
                                entry.key === item.key ? { ...entry, goalKey: event.target.value } : entry,
                              ),
                            )
                          }
                        >
                          <option value="">
                            {goals.length === 0
                              ? 'Belum ada tujuan (buat di langkah sebelumnya)'
                              : 'Pilih tujuan finansial'}
                          </option>
                          {goals.map((goal, goalIdx) => (
                            <option key={goal.key} value={goal.key}>
                              {goal.name.trim() || `Tujuan ${goalIdx + 1}`}
                            </option>
                          ))}
                        </select>
                      </div>
                    </div>
                  ) : null}

                  {item.kind !== 'goal_deposit' ? (
                    <div className="f" role="radiogroup" aria-label="Cara mencatat">
                      <span className="fl">Cara mencatat</span>
                      <div className="col" style={{ gap: 8 }}>
                        <button
                          type="button"
                          className={cx('choice', item.mode === 'summary_total' && 'sel')}
                          style={{ textAlign: 'left', cursor: 'pointer' }}
                          onClick={() =>
                            setBudgetItems((current) =>
                              current.map((entry) =>
                                entry.key === item.key ? { ...entry, mode: 'summary_total' } : entry,
                              ),
                            )
                          }
                        >
                          <span className="rad" />
                          <span className="grow">
                            <span className="rt" style={{ display: 'block' }}>Total pemakaian (disarankan)</span>
                            <span className="rs" style={{ display: 'block' }}>
                              Laporkan total terpakai sejak awal bulan.
                            </span>
                          </span>
                        </button>

                        <button
                          type="button"
                          className={cx('choice', item.mode === 'summary_pocket' && 'sel')}
                          style={{ textAlign: 'left', cursor: 'pointer' }}
                          onClick={() =>
                            setBudgetItems((current) =>
                              current.map((entry) =>
                                entry.key === item.key
                                  ? {
                                      ...entry,
                                      mode: 'summary_pocket',
                                      pocketKey: entry.pocketKey || (pocketAccounts[0]?.key ?? ''),
                                    }
                                  : entry,
                              ),
                            )
                          }
                        >
                          <span className="rad" />
                          <span className="grow">
                            <span className="rt" style={{ display: 'block' }}>Pemeriksaan sisa dana</span>
                            <span className="rs" style={{ display: 'block' }}>
                              Laporkan sisa uang di kantong terpisah khusus satu pos.
                            </span>
                          </span>
                        </button>

                        <button
                          type="button"
                          className={cx('choice', item.mode === 'detail' && 'sel')}
                          style={{ textAlign: 'left', cursor: 'pointer' }}
                          onClick={() =>
                            setBudgetItems((current) =>
                              current.map((entry) =>
                                entry.key === item.key ? { ...entry, mode: 'detail' } : entry,
                              ),
                            )
                          }
                        >
                          <span className="rad" />
                          <span className="grow">
                            <span className="rt" style={{ display: 'block' }}>Transaksi detail</span>
                            <span className="rs" style={{ display: 'block' }}>
                              Catat setiap pengeluaran satu per satu.
                            </span>
                          </span>
                        </button>
                      </div>

                      {item.mode === 'summary_pocket' ? (
                        <div className="in" style={{ marginTop: 8 }}>
                          <select
                            className="grow"
                            style={{ border: 0, background: 'none', outline: 'none' }}
                            value={item.pocketKey}
                            onChange={(event) =>
                              setBudgetItems((current) =>
                                current.map((entry) =>
                                  entry.key === item.key ? { ...entry, pocketKey: event.target.value } : entry,
                                ),
                              )
                            }
                          >
                            <option value="">Pilih rekening kantong khusus</option>
                            {pocketAccounts.map((pocket) => (
                              <option key={pocket.key} value={pocket.key}>
                                {pocket.name}
                              </option>
                            ))}
                          </select>
                        </div>
                      ) : null}
                    </div>
                  ) : null}
                </div>
              ))}

              <button
                type="button"
                className="btn sec2 blk"
                onClick={() =>
                  setBudgetItems((current) => [...current, newBudgetDraft(nextKey('item'))])
                }
              >
                <Icon name="plus" />
                <span>Tambah pos budget</span>
              </button>
            </div>
          ) : null}

          {step === 3 ? (
            <div className="col">
              <div style={{ width: 180, alignSelf: 'center' }}>
                <Illustration name="jar" />
              </div>
              <h2 className="title-xl" style={{ textAlign: 'center' }}>Ada tujuan bersama?</h2>

              {goals.map((goal, index) => (
                <div key={goal.key} className="card">
                  <div className="hrow">
                    <h2>Tujuan {index + 1}</h2>
                    <button
                      type="button"
                      className="lnk"
                      style={{ border: 0, background: 'none', cursor: 'pointer', color: 'var(--bad-ink)' }}
                      onClick={() =>
                        setGoals((current) => current.filter((entry) => entry.key !== goal.key))
                      }
                    >
                      Hapus
                    </button>
                  </div>

                  <div className="f">
                    <label className="fl" htmlFor={`goal-name-${goal.key}`}>Nama tujuan</label>
                    <div className="in">
                      <input
                        id={`goal-name-${goal.key}`}
                        className="grow"
                        style={{ border: 0, background: 'none', outline: 'none' }}
                        value={goal.name}
                        onChange={(event) =>
                          setGoals((current) =>
                            current.map((entry) =>
                              entry.key === goal.key ? { ...entry, name: event.target.value } : entry,
                            ),
                          )
                        }
                        placeholder="Mis. Rumah atau Dana darurat"
                      />
                    </div>
                  </div>

                  <div className="f">
                    <label className="fl" htmlFor={`goal-target-${goal.key}`}>
                      Target nominal <span className="opt">(opsional)</span>
                    </label>
                    <div className="in num">
                      <span className="cur">Rp</span>
                      <input
                        id={`goal-target-${goal.key}`}
                        className="grow"
                        style={{ border: 0, background: 'none', outline: 'none', fontWeight: 700 }}
                        inputMode="numeric"
                        value={goal.targetAmount}
                        onChange={(event) =>
                          setGoals((current) =>
                            current.map((entry) =>
                              entry.key === goal.key
                                ? { ...entry, targetAmount: formatRupiahInput(event.target.value) }
                                : entry,
                            ),
                          )
                        }
                      />
                    </div>
                  </div>

                  <div className="f">
                    <label className="fl" htmlFor={`goal-acc-${goal.key}`}>
                      Rekening penyimpan <span className="opt">(opsional)</span>
                    </label>
                    <div className="in">
                      <select
                        id={`goal-acc-${goal.key}`}
                        className="grow"
                        style={{ border: 0, background: 'none', outline: 'none' }}
                        value={goal.accountKey}
                        onChange={(event) =>
                          setGoals((current) =>
                            current.map((entry) =>
                              entry.key === goal.key ? { ...entry, accountKey: event.target.value } : entry,
                            ),
                          )
                        }
                      >
                        <option value="">Belum ditentukan</option>
                        {accounts.map((acc) => (
                          <option key={acc.key} value={acc.key}>
                            {acc.name} ({formatRupiah(parseRupiah(acc.openingBalance) ?? 0)})
                          </option>
                        ))}
                      </select>
                    </div>
                  </div>

                  {goal.accountKey ? (
                    <div className="f">
                      <label className="fl" htmlFor={`goal-alloc-${goal.key}`}>Alokasi awal</label>
                      <div className="in num">
                        <span className="cur">Rp</span>
                        <input
                          id={`goal-alloc-${goal.key}`}
                          className="grow"
                          style={{ border: 0, background: 'none', outline: 'none', fontWeight: 700 }}
                          inputMode="numeric"
                          value={goal.initialAllocation}
                          onChange={(event) =>
                            setGoals((current) =>
                              current.map((entry) =>
                                entry.key === goal.key
                                  ? { ...entry, initialAllocation: formatRupiahInput(event.target.value) }
                                  : entry,
                              ),
                            )
                          }
                        />
                      </div>
                    </div>
                  ) : null}
                </div>
              ))}

              <button
                type="button"
                className="btn sec2 blk"
                onClick={() => setGoals((current) => [...current, newGoalDraft(nextKey('goal'))])}
              >
                <Icon name="plus" />
                <span>Tambah tujuan</span>
              </button>
            </div>
          ) : null}
        </main>

        {step > 0 ? (
          <footer className={step === 1 || step === 4 ? 'dock stack' : 'dock'}>
            {step === 1 ? (
              <>
                <button type="button" className="btn" onClick={() => goToStep(2)}>
                  Buat ruang dan lanjut
                </button>
                {inviteEmail.trim() ? (
                  <button type="button" className="btn ghost" onClick={skipInvite}>
                    Lewati undangan dulu
                  </button>
                ) : null}
              </>
            ) : null}

            {step === 2 ? (
              <button type="button" className="btn" onClick={() => goToStep(3)}>
                Lanjut atur tujuan
              </button>
            ) : null}

            {step === 3 ? (
              <button type="button" className="btn" onClick={() => goToStep(4)}>
                Lanjut
              </button>
            ) : null}

            {step === 4 ? (
              <>
                <button
                  type="button"
                  className="btn"
                  disabled={submitting}
                  onClick={() => void finish(false)}
                  data-testid="onb-finish"
                >
                  {submitting ? 'Menyimpan…' : 'Simpan dan selesai'}
                </button>
                {!hasGoalDepositItem && goals.length === 0 ? (
                  <button
                    type="button"
                    className="btn ghost"
                    disabled={submitting}
                    onClick={() => void finish(true)}
                  >
                    Lewati dulu
                  </button>
                ) : null}
              </>
            ) : null}
          </footer>
        ) : null}
      </div>

      <BottomSheet
        open={Boolean(activePickerAccount)}
        onClose={() => setProviderPickerKey(null)}
        title={
          activePickerAccount?.category === 'investment'
            ? 'Pilih penyedia investasi'
            : activePickerAccount?.category === 'ewallet'
              ? 'Pilih penyedia E-Wallet'
              : 'Pilih bank'
        }
        actions={
          <button type="button" className="btn sec2" onClick={() => setProviderPickerKey(null)}>
            Batal
          </button>
        }
      >
        {activePickerAccount && activePickerAccount.category !== 'cash' ? (
          <>
            <div className="in">
              <Icon name="search" />
              <input
                className="grow"
                style={{ border: 0, background: 'none', outline: 'none' }}
                placeholder={activePickerAccount.category === 'bank' ? 'Cari bank' : 'Cari penyedia'}
                value={providerSearch}
                onChange={(event) => setProviderSearch(event.target.value)}
              />
            </div>

            <div className="pvg">
              {providersForCategory(activePickerAccount.category)
                .filter((p) => p.name.toLowerCase().includes(providerSearch.trim().toLowerCase()))
                .map((p) => {
                  const selected = activePickerAccount.providerId === p.id
                  return (
                    <button
                      key={p.id}
                      type="button"
                      className={cx('pv', selected && 'on')}
                      style={{ cursor: 'pointer' }}
                      onClick={() => {
                        setAccounts((current) =>
                          current.map((item) =>
                            item.key === activePickerAccount.key ? { ...item, providerId: p.id } : item,
                          ),
                        )
                        setProviderPickerKey(null)
                      }}
                    >
                      <ProviderLogo providerId={p.id} category={activePickerAccount.category} size="grid" />
                      <span>{p.name}</span>
                      {selected ? (
                        <span className="tick">
                          <Icon name="check" size="xs" />
                        </span>
                      ) : null}
                    </button>
                  )
                })}

              <button
                type="button"
                className={cx('pv', activePickerAccount.providerId === 'lain' && 'on')}
                style={{ cursor: 'pointer' }}
                onClick={() => {
                  setAccounts((current) =>
                    current.map((item) =>
                      item.key === activePickerAccount.key ? { ...item, providerId: 'lain' } : item,
                    ),
                  )
                  setProviderPickerKey(null)
                }}
              >
                <ProviderLogo providerId="lain" category={activePickerAccount.category} size="grid" />
                <span>Lainnya</span>
                {activePickerAccount.providerId === 'lain' ? (
                  <span className="tick">
                    <Icon name="check" size="xs" />
                  </span>
                ) : null}
              </button>
            </div>
          </>
        ) : null}
      </BottomSheet>
    </div>
  )
}
