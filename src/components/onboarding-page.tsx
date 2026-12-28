import { Link, useNavigate, useRouterState } from '@tanstack/react-router'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { Icon } from '@/components/icon'
import { GoogleSignInButton } from '@/components/public-nav'
import { useLocale } from '@/components/providers/locale-provider'
import { useSession } from '@/components/providers/session-provider'
import { useToast } from '@/components/providers/toast-provider'
import { apiFetch, copyText, errorMessage } from '@/lib/api'
import { TIMEZONE_OPTIONS } from '@/lib/timezones'
import { dateInTimeZone } from '@/shared/calendar'
import { formatRupiah, parseRupiah } from '@/shared/format'
import type {
  OnboardingInput,
  OnboardingResponse,
} from '@/shared/auth'

type AccountType = 'bank' | 'ewallet' | 'cash' | 'pocket'
type Owner = 'self' | 'joint'
type ItemKind = 'expense' | 'allowance' | 'goal_deposit'
type ItemMode = 'detail' | 'summary_total' | 'summary_pocket'
type StepNumber = 1 | 2 | 3 | 4

interface AccountDraft {
  key: string
  name: string
  type: AccountType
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

const ACCOUNT_TYPES: Array<{ value: AccountType; label: string }> = [
  { value: 'bank', label: 'Bank' },
  { value: 'ewallet', label: 'Dompet digital (e-wallet)' },
  { value: 'cash', label: 'Tunai' },
  { value: 'pocket', label: 'Kantong khusus (1 pos)' },
]

const ITEM_KINDS: Array<{ value: ItemKind; label: string }> = [
  { value: 'expense', label: 'Kebutuhan / pengeluaran' },
  { value: 'allowance', label: 'Uang pegangan' },
  { value: 'goal_deposit', label: 'Setoran tujuan' },
]

const ITEM_MODES: Array<{ value: ItemMode; label: string }> = [
  { value: 'detail', label: 'Detail per transaksi' },
  { value: 'summary_total', label: 'Ringkas: total kumulatif' },
  { value: 'summary_pocket', label: 'Ringkas: sisa kantong' },
]

const STEP_LABELS: Array<{ n: StepNumber; en: string; id: string }> = [
  { n: 1, en: 'Space & Invite', id: 'Ruang & Undangan' },
  { n: 2, en: 'Opening Balances', id: 'Saldo Awal' },
  { n: 3, en: 'Budget & Modes', id: 'Budget & Mode' },
  { n: 4, en: 'Shared Goals', id: 'Tujuan Bersama' },
]

function newAccount(key: string, openingDate: string): AccountDraft {
  return {
    key,
    name: 'Rekening Utama',
    type: 'bank',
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

function Field({
  label,
  htmlFor,
  hint,
  children,
}: {
  label: string
  htmlFor: string
  hint?: string
  children: ReactNode
}) {
  return (
    <div className="field">
      <label htmlFor={htmlFor}>{label}</label>
      {children}
      {hint ? (
        <small className="muted" style={{ fontSize: 11 }}>
          {hint}
        </small>
      ) : null}
    </div>
  )
}

function formatExpiry(iso: string): string {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return iso
  return date.toLocaleString('id-ID', { dateStyle: 'medium', timeStyle: 'short' })
}

export function OnboardingPage() {
  const { t } = useLocale()
  const { status, me, refresh } = useSession()
  const navigate = useNavigate()
  const pathname = useRouterState({ select: (state) => state.location.pathname })
  const toast = useToast()

  const keyCounter = useRef(1)
  const nextKey = (prefix: string) => {
    keyCounter.current += 1
    return `${prefix}-${keyCounter.current}`
  }

  const [step, setStep] = useState<StepNumber>(1)
  const [householdName, setHouseholdName] = useState('Keluarga Kami')
  const [timezone, setTimezone] = useState('Asia/Jakarta')
  const [inviteEmail, setInviteEmail] = useState('')
  const [today, setToday] = useState(() => dateInTimeZone(Date.now(), 'Asia/Jakarta'))
  const [accounts, setAccounts] = useState<AccountDraft[]>(() => [newAccount('account-1', today)])
  const [budgetItems, setBudgetItems] = useState<BudgetDraft[]>([])
  const [goals, setGoals] = useState<GoalDraft[]>([])
  const [error, setError] = useState<string | null>(null)
  const [submitting, setSubmitting] = useState(false)
  const [opening, setOpening] = useState(false)
  const [success, setSuccess] = useState<OnboardingResponse | null>(null)

  useEffect(() => {
    if (pathname === '/onboarding' && status === 'authenticated' && me?.membership && !success && !submitting) {
      void navigate({ to: '/', replace: true })
    }
  }, [pathname, status, me, success, submitting, navigate])

  function validateStep1(): string | null {
    const name = householdName.trim()
    if (!name) return 'Nama ruang keluarga wajib diisi.'
    if (name.length > 80) return 'Nama ruang keluarga maksimal 80 karakter.'
    if (/[<>]/u.test(name)) return 'Nama ruang keluarga tidak boleh memuat HTML.'
    const email = inviteEmail.trim()
    if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/u.test(email)) {
      return 'Email pasangan belum valid.'
    }
    return null
  }

  function validateAccounts(): string | null {
    if (accounts.length === 0) return 'Minimal satu rekening diperlukan.'
    for (const [index, account] of accounts.entries()) {
      const label = `Rekening ${index + 1}`
      if (!account.name.trim()) return `${label}: nama rekening wajib diisi.`
      if (account.name.trim().length > 80) return `${label}: nama rekening maksimal 80 karakter.`
      const balance = parseRupiah(account.openingBalance)
      if (balance === null || balance < 0) {
        return `${label}: saldo awal harus nominal Rupiah bulat, minimal 0.`
      }
      if (!account.openingDate) return `${label}: tanggal saldo awal wajib diisi.`
      if (account.openingDate > today) {
        return `${label}: tanggal saldo awal tidak boleh di masa depan.`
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
        return `${label}: rencana nominal harus lebih dari 0.`
      }
      if (item.kind === 'goal_deposit') {
        if (requireGoalLink && !goals.some((goal) => goal.key === item.goalKey)) {
          return `${label}: pilih tujuan untuk pos setoran tujuan (tambahkan tujuan di langkah 4 lalu kembali ke langkah 3 bila belum ada).`
        }
        continue
      }
      if (item.mode === 'summary_pocket') {
        const pocketAccountIndex = pocketIndexes.get(item.pocketKey)
        const pocket = pocketAccountIndex === undefined ? undefined : accounts[pocketAccountIndex]
        if (!pocket || pocket.type !== 'pocket') {
          return `${label}: mode sisa kantong wajib memilih rekening bertipe kantong khusus.`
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
        if (target === null || target < 1) return `${label}: target nominal harus lebih dari 0 atau dikosongkan.`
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
    if (target >= 3) {
      // Goal links may be filled after step 4 adds goals; finish() enforces them.
      const step3 = validateBudgetItems(false)
      if (step3) return step3
    }
    if (target >= 4 && !skipGoals) {
      const step4 = validateGoals()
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
    const name = householdName.trim()
    if (!name || name.length > 80 || /[<>]/u.test(name)) {
      setError(validateStep1())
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
        type: account.type,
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
      validateBudgetItems(true) ??
      (skipGoals ? null : validateGoals())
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
    const name = householdName.trim()
    if (!name || name.length > 80 || /[<>]/u.test(name)) {
      setError(validateStep1())
      return
    }
    setSubmitting(true)
    try {
      await apiFetch<{ household: unknown }>('/api/households', {
        method: 'POST',
        body: { householdName: name, timezone },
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
    toast.show(ok ? 'Tautan undangan disalin' : 'Gagal menyalin. Salin manual dari kolom tautan.', ok ? 'copy' : 'alert-circle')
  }

  if (status === 'loading') {
    return (
      <section className="card pad stack" style={{ maxWidth: 560, margin: '0 auto' }}>
        <div className="sk" style={{ height: 18, width: '40%' }} />
        <h1 style={{ fontSize: 'var(--fs-2xl)' }}>Memuat...</h1>
        <div className="sk" style={{ height: 14, width: '75%' }} />
      </section>
    )
  }

  if (status === 'anonymous') {
    return (
      <section className="card pad stack" style={{ maxWidth: 560, margin: '0 auto' }} data-testid="onboarding-login">
        <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
          <div
            className="thumb-lg"
            style={{
              background: 'var(--accent-soft)',
              color: 'var(--accent)',
              width: 48,
              height: 48,
              borderRadius: 14,
              display: 'grid',
              placeItems: 'center',
            }}
          >
            <Icon name="sparkles" size="lg" />
          </div>
          <div>
            <span className="eyebrow">{t('Sign in required', 'Masuk diperlukan')}</span>
            <h1 style={{ fontSize: 'var(--fs-2xl)', marginTop: 6 }}>
              {t('Sign in to set up your family space', 'Masuk dulu untuk membuat ruang keluarga')}
            </h1>
          </div>
        </div>
        <p className="muted">
          {t(
            'Onboarding saves real household data to your Google account. Sign in first, then invite your partner with a private link.',
            'Onboarding menyimpan data ruang keluarga nyata ke akun Google kamu. Masuk dulu, lalu undang pasangan lewat tautan privat.',
          )}
        </p>
        <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'center' }}>
          <GoogleSignInButton next="/onboarding" />
          <Link className="btn ghost" to="/">
            {t('Back to landing', 'Kembali ke beranda')}
          </Link>
        </div>
      </section>
    )
  }

  if (success) {
    const invite = success.invitation
    return (
      <section className="card pad stack" style={{ margin: '0 auto', maxWidth: 640 }} data-testid="onboarding-success">
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
          <span className="eyebrow">
            <Icon name="check" size="sm" />
            Onboarding selesai
          </span>
          <span className="badge ok">Tersimpan</span>
        </div>
        <div>
          <h1>Ruang keluarga siap</h1>
          <p className="muted" style={{ marginTop: 6 }}>
            {success.overview.household.name} sudah tersimpan tanpa data contoh
            {invite ? '. Bagikan tautan undangan privat ini ke pasangan.' : '.'}
          </p>
        </div>
        {invite ? (
          <div className="card" style={{ padding: 16, background: 'var(--card-2)', display: 'grid', gap: 10 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
              <b>{t('Private partner invite', 'Undangan privat pasangan')}</b>
              <span className="badge accent">1x pakai · 48 jam</span>
            </div>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              <input
                className="input mono"
                style={{ flex: 1, minWidth: 200 }}
                readOnly
                value={invite.url}
                aria-label="Tautan undangan"
                data-testid="invite-url"
              />
              <button type="button" className="btn" onClick={() => void handleCopyInvite()}>
                <Icon name="copy" />
                {t('Copy link', 'Salin tautan')}
              </button>
            </div>
            <small className="muted">
              Tautan ini berlaku sampai {formatExpiry(invite.expiresAt)} dan hanya ditampilkan sekarang.
              Kamu bisa membuat tautan baru di halaman Pengaturan bila diperlukan.
            </small>
          </div>
        ) : null}
        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 10, flexWrap: 'wrap' }}>
          <button
            type="button"
            className="btn primary"
            onClick={() => void openSummary()}
            disabled={opening}
            data-testid="open-summary"
          >
            <Icon name="layout-dashboard" />
            {opening ? t('Opening...', 'Membuka...') : t('Finish & open Summary', 'Selesai & buka Ringkasan')}
          </button>
        </div>
      </section>
    )
  }

  const pocketAccounts = accounts.filter((account) => account.type === 'pocket')
  const hasGoalDepositItem = budgetItems.some((item) => item.kind === 'goal_deposit')

  return (
    <div className="stack" data-testid="onboarding-wizard">
      <div
        style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap', marginBottom: 'var(--s1)' }}
        aria-label="Tahapan onboarding"
      >
        {STEP_LABELS.map((item) => (
          <span
            key={item.n}
            className={item.n === step ? 'badge accent' : item.n < step ? 'badge ok' : 'badge'}
            data-testid={`onboarding-step-${item.n}`}
          >
            {item.n < step ? <Icon name="check" size="sm" /> : null}
            {item.n}. {t(item.en, item.id)}
          </span>
        ))}
      </div>

      {step === 1 ? (
        <section className="card pad stack" data-testid="onboarding-step-panel-1">
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            <span className="eyebrow">Langkah 1 dari 4</span>
            <span className="badge">Maks. 2 akun pada MVP</span>
          </div>
          <div>
            <h1>{t('Create family space & invite partner', 'Buat ruang keluarga & undang pasangan')}</h1>
            <p className="muted" style={{ marginTop: 6 }}>
              {t(
                'Each member signs in with their own account. You can skip the invite for now and start alone; a private link can still be created later in Settings.',
                'Masing-masing masuk memakai akun sendiri. Undangan bisa dilewati dulu bila ingin mulai sendiri; tautan privat tetap bisa dibuat nanti di Pengaturan.',
              )}
            </p>
          </div>
          {error ? (
            <div className="banner danger" role="alert">
              <Icon name="alert-circle" />
              <div>{error}</div>
            </div>
          ) : null}
          <div className="form-grid">
            <Field label={t('Family space name', 'Nama ruang keluarga')} htmlFor="ob-name">
              <input
                id="ob-name"
                className="input"
                value={householdName}
                onChange={(event) => setHouseholdName(event.target.value)}
                maxLength={80}
                autoComplete="organization"
              />
            </Field>
            <Field
              label={t('Period & timezone', 'Periode & zona waktu')}
              htmlFor="ob-tz"
              hint="Periode bulanan mengikuti zona waktu ini."
            >
              <select
                id="ob-tz"
                className="input"
                value={timezone}
                onChange={(event) => {
                  const nextTimezone = event.target.value
                  setTimezone(nextTimezone)
                  setToday(dateInTimeZone(Date.now(), nextTimezone))
                }}
              >
                {TIMEZONE_OPTIONS.map((item) => (
                  <option key={item.value} value={item.value}>
                    {item.label}
                  </option>
                ))}
              </select>
            </Field>
          </div>
          <div className="card" style={{ padding: 16, background: 'var(--card-2)', display: 'grid', gap: 10 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
              <b>{t('Private partner invite (optional)', 'Undangan privat pasangan (opsional)')}</b>
              <span className="badge accent">Tautan 1x pakai · Berlaku 48 jam</span>
            </div>
            <Field
              label={t('Partner email (optional)', 'Email pasangan (opsional)')}
              htmlFor="ob-invite-email"
              hint="Bila diisi, hanya akun Google dengan email ini yang bisa menerima. Tautan undangan baru dibuat setelah onboarding selesai."
            >
              <input
                id="ob-invite-email"
                className="input"
                type="email"
                inputMode="email"
                placeholder="pasangan@contoh.com"
                value={inviteEmail}
                onChange={(event) => setInviteEmail(event.target.value)}
                autoComplete="off"
              />
            </Field>
            <small className="muted">
              Tautan saja tidak membuka data sebelum pasangan login dan menerima undangan. Kamu juga bisa membuat
              undangan nanti di Pengaturan.
            </small>
          </div>
          <div style={{ display: 'flex', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap' }}>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              <button type="button" className="btn ghost" onClick={skipInvite}>
                {t('Skip invite for now', 'Lewati undangan dulu')}
              </button>
              <button
                type="button"
                className="btn"
                disabled={submitting}
                data-testid="onboarding-create-empty"
                onClick={() => void createEmptySpaceForImport()}
              >
                <Icon name="upload" />
                {submitting ? 'Membuat...' : 'Buat ruang kosong untuk impor cadangan'}
              </button>
            </div>
            <button
              type="button"
              className="btn primary"
              onClick={() => goToStep(2)}
              data-testid="onboarding-next"
            >
              {t('Continue: Opening balances', 'Lanjut: Rekening & saldo awal')}
              <Icon name="arrow-right" />
            </button>
          </div>
        </section>
      ) : null}

      {step === 2 ? (
        <section className="card pad stack" data-testid="onboarding-step-panel-2">
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            <span className="eyebrow">Langkah 2 dari 4</span>
            <span className="badge ok">Input manual · Tanpa koneksi bank</span>
          </div>
          <div>
            <h1>{t('Accounts & dated opening balances', 'Rekening & saldo awal bertanggal')}</h1>
            <p className="muted" style={{ marginTop: 6 }}>
              {t(
                'Opening balances record starting money on an effective date—they are never counted as this month income.',
                'Saldo awal mencatat uang awal pada tanggal acuan—tidak dihitung sebagai pemasukan bulan berjalan.',
              )}
            </p>
          </div>
          {error ? (
            <div className="banner danger" role="alert">
              <Icon name="alert-circle" />
              <div>{error}</div>
            </div>
          ) : null}
          <div className="stack">
            {accounts.map((account, index) => {
              const parsedBalance = parseRupiah(account.openingBalance)
              return (
                <div
                  key={account.key}
                  className="card"
                  style={{ padding: 16, background: 'var(--card-2)', display: 'grid', gap: 12 }}
                  data-testid={`account-row-${index}`}
                >
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                    <b>Rekening {index + 1}</b>
                    {accounts.length > 1 ? (
                      <button
                        type="button"
                        className="btn ghost"
                        style={{ color: 'var(--danger)' }}
                        onClick={() => setAccounts((current) => current.filter((item) => item.key !== account.key))}
                      >
                        <Icon name="trash-2" />
                        Hapus
                      </button>
                    ) : null}
                  </div>
                  <div className="form-grid">
                    <Field label="Nama rekening" htmlFor={`acc-name-${account.key}`}>
                      <input
                        id={`acc-name-${account.key}`}
                        className="input"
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
                    </Field>
                    <Field label="Jenis rekening" htmlFor={`acc-type-${account.key}`}>
                      <select
                        id={`acc-type-${account.key}`}
                        className="input"
                        value={account.type}
                        onChange={(event) =>
                          setAccounts((current) =>
                            current.map((item) =>
                              item.key === account.key
                                ? { ...item, type: event.target.value as AccountType }
                                : item,
                            ),
                          )
                        }
                      >
                        {ACCOUNT_TYPES.map((item) => (
                          <option key={item.value} value={item.value}>
                            {item.label}
                          </option>
                        ))}
                      </select>
                    </Field>
                    <Field label="Pemilik" htmlFor={`acc-owner-${account.key}`}>
                      <select
                        id={`acc-owner-${account.key}`}
                        className="input"
                        value={account.owner}
                        onChange={(event) =>
                          setAccounts((current) =>
                            current.map((item) =>
                              item.key === account.key ? { ...item, owner: event.target.value as Owner } : item,
                            ),
                          )
                        }
                      >
                        <option value="joint">Bersama</option>
                        <option value="self">Milik saya</option>
                      </select>
                    </Field>
                    <Field
                      label="Saldo awal (Rp)"
                      htmlFor={`acc-balance-${account.key}`}
                      hint={
                        parsedBalance !== null && parsedBalance >= 0
                          ? `Terbaca: ${formatRupiah(parsedBalance)}`
                          : 'Contoh: 12500000 atau 12.500.000'
                      }
                    >
                      <input
                        id={`acc-balance-${account.key}`}
                        className="input mono"
                        inputMode="numeric"
                        value={account.openingBalance}
                        onChange={(event) =>
                          setAccounts((current) =>
                            current.map((item) =>
                              item.key === account.key ? { ...item, openingBalance: event.target.value } : item,
                            ),
                          )
                        }
                      />
                    </Field>
                    <Field
                      label="Tanggal efektif saldo awal"
                      htmlFor={`acc-date-${account.key}`}
                      hint="Tidak boleh di masa depan."
                    >
                      <input
                        id={`acc-date-${account.key}`}
                        className="input"
                        type="date"
                        max={today}
                        value={account.openingDate}
                        onChange={(event) =>
                          setAccounts((current) =>
                            current.map((item) =>
                              item.key === account.key ? { ...item, openingDate: event.target.value } : item,
                            ),
                          )
                        }
                      />
                    </Field>
                  </div>
                </div>
              )
            })}
          </div>
          <div>
            <button
              type="button"
              className="btn"
              onClick={() => {
                const key = nextKey('account')
                setAccounts((current) => [...current, newAccount(key, today)])
              }}
              disabled={accounts.length >= 12}
            >
              <Icon name="plus" />
              Tambah rekening
            </button>
          </div>
          <div className="banner info">
            <Icon name="info" />
            <div style={{ fontSize: 13 }}>
              <b>Rekening campuran vs kantong terpisah:</b> Hanya kantong terpisah milik 1 pos yang boleh
              menghitung belanja dari sisa dana. Rekening campuran memakai transaksi detail atau laporan total
              pemakaian.
            </div>
          </div>
          <div style={{ display: 'flex', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap' }}>
            <button type="button" className="btn" onClick={() => goToStep(1)}>
              Kembali
            </button>
            <button
              type="button"
              className="btn primary"
              onClick={() => goToStep(3)}
              data-testid="onboarding-next"
            >
              Lanjut: Susun budget
              <Icon name="arrow-right" />
            </button>
          </div>
        </section>
      ) : null}

      {step === 3 ? (
        <section className="card pad stack" data-testid="onboarding-step-panel-3">
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            <span className="eyebrow">Langkah 3 dari 4</span>
            <span className="badge">{timezone}</span>
          </div>
          <div>
            <h1>{t('Set monthly budget & tracking mode', 'Susun budget & pilih cara mencatat per pos')}</h1>
            <p className="muted" style={{ marginTop: 6 }}>
              {t(
                'Mode is chosen per category per month, not locked by person. Goal savings plans are tracked separately from spending.',
                'Cara mencatat dipilih per pos per bulan, bukan dikunci per orang. Rencana setoran tujuan dipisah dari belanja konsumsi.',
              )}
            </p>
          </div>
          {error ? (
            <div className="banner danger" role="alert">
              <Icon name="alert-circle" />
              <div>{error}</div>
            </div>
          ) : null}
          {budgetItems.length === 0 ? (
            <p className="muted" data-testid="budget-empty">
              Belum ada pos budget. Kamu bisa menambahkan pos sekarang atau melengkapinya nanti di halaman
              Budget.
            </p>
          ) : (
            <div className="stack">
              {budgetItems.map((item, index) => (
                <div
                  key={item.key}
                  className="card"
                  style={{ padding: 16, background: 'var(--card-2)', display: 'grid', gap: 12 }}
                  data-testid={`budget-row-${index}`}
                >
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                    <b>Pos budget {index + 1}</b>
                    <button
                      type="button"
                      className="btn ghost"
                      style={{ color: 'var(--danger)' }}
                      onClick={() => setBudgetItems((current) => current.filter((row) => row.key !== item.key))}
                    >
                      <Icon name="trash-2" />
                      Hapus
                    </button>
                  </div>
                  <div className="form-grid">
                    <Field label="Nama pos" htmlFor={`bud-name-${item.key}`}>
                      <input
                        id={`bud-name-${item.key}`}
                        className="input"
                        value={item.name}
                        onChange={(event) =>
                          setBudgetItems((current) =>
                            current.map((row) =>
                              row.key === item.key ? { ...row, name: event.target.value } : row,
                            ),
                          )
                        }
                        maxLength={80}
                        placeholder="mis. Belanja Dapur"
                      />
                    </Field>
                    <Field label="Jenis pos" htmlFor={`bud-kind-${item.key}`}>
                      <select
                        id={`bud-kind-${item.key}`}
                        className="input"
                        value={item.kind}
                        onChange={(event) =>
                          setBudgetItems((current) =>
                            current.map((row) =>
                              row.key === item.key
                                ? { ...row, kind: event.target.value as ItemKind }
                                : row,
                            ),
                          )
                        }
                      >
                        {ITEM_KINDS.map((kind) => (
                          <option key={kind.value} value={kind.value}>
                            {kind.label}
                          </option>
                        ))}
                      </select>
                    </Field>
                    <Field label="Pemilik / penanggung jawab" htmlFor={`bud-owner-${item.key}`}>
                      <select
                        id={`bud-owner-${item.key}`}
                        className="input"
                        value={item.owner}
                        onChange={(event) =>
                          setBudgetItems((current) =>
                            current.map((row) =>
                              row.key === item.key ? { ...row, owner: event.target.value as Owner } : row,
                            ),
                          )
                        }
                      >
                        <option value="joint">Bersama</option>
                        <option value="self">Milik saya</option>
                      </select>
                    </Field>
                    <Field
                      label="Rencana nominal (Rp)"
                      htmlFor={`bud-amount-${item.key}`}
                      hint={
                        parseRupiah(item.plannedAmount) !== null && (parseRupiah(item.plannedAmount) ?? 0) >= 1
                          ? `Terbaca: ${formatRupiah(parseRupiah(item.plannedAmount) ?? 0)}`
                          : 'Wajib lebih dari 0'
                      }
                    >
                      <input
                        id={`bud-amount-${item.key}`}
                        className="input mono"
                        inputMode="numeric"
                        value={item.plannedAmount}
                        onChange={(event) =>
                          setBudgetItems((current) =>
                            current.map((row) =>
                              row.key === item.key ? { ...row, plannedAmount: event.target.value } : row,
                            ),
                          )
                        }
                        placeholder="1500000"
                      />
                    </Field>
                    {item.kind === 'goal_deposit' ? (
                      <Field label="Tujuan yang didanai" htmlFor={`bud-goal-${item.key}`}>
                        <select
                          id={`bud-goal-${item.key}`}
                          className="input"
                          value={item.goalKey}
                          onChange={(event) =>
                            setBudgetItems((current) =>
                              current.map((row) =>
                                row.key === item.key ? { ...row, goalKey: event.target.value } : row,
                              ),
                            )
                          }
                        >
                          <option value="">Pilih tujuan...</option>
                          {goals.map((goal, goalIndex) => (
                            <option key={goal.key} value={goal.key}>
                              {goal.name.trim() || `Tujuan ${goalIndex + 1}`}
                            </option>
                          ))}
                        </select>
                      </Field>
                    ) : (
                      <Field label="Cara mencatat" htmlFor={`bud-mode-${item.key}`}>
                        <select
                          id={`bud-mode-${item.key}`}
                          className="input"
                          value={item.mode}
                          onChange={(event) =>
                            setBudgetItems((current) =>
                              current.map((row) =>
                                row.key === item.key ? { ...row, mode: event.target.value as ItemMode } : row,
                              ),
                            )
                          }
                        >
                          {ITEM_MODES.map((mode) => (
                            <option key={mode.value} value={mode.value}>
                              {mode.label}
                            </option>
                          ))}
                        </select>
                      </Field>
                    )}
                    {item.kind !== 'goal_deposit' && item.mode === 'summary_pocket' ? (
                      <Field label="Rekening kantong khusus" htmlFor={`bud-pocket-${item.key}`}>
                        <select
                          id={`bud-pocket-${item.key}`}
                          className="input"
                          value={item.pocketKey}
                          onChange={(event) =>
                            setBudgetItems((current) =>
                              current.map((row) =>
                                row.key === item.key ? { ...row, pocketKey: event.target.value } : row,
                              ),
                            )
                          }
                        >
                          <option value="">Pilih kantong...</option>
                          {pocketAccounts.map((account) => (
                            <option key={account.key} value={account.key}>
                              {account.name.trim() || 'Kantong'}
                            </option>
                          ))}
                        </select>
                      </Field>
                    ) : null}
                  </div>
                  {item.kind === 'goal_deposit' && goals.length === 0 ? (
                    <div className="banner info" style={{ padding: '10px 12px' }}>
                      <Icon name="info" />
                      <div style={{ fontSize: 13 }}>
                        Belum ada tujuan. Tambahkan tujuan dulu di langkah 4, lalu kembali ke sini untuk memilih
                        tujuan pos ini.
                      </div>
                    </div>
                  ) : null}
                  {item.kind !== 'goal_deposit' && item.mode === 'summary_pocket' && pocketAccounts.length === 0 ? (
                    <div className="banner warn" style={{ padding: '10px 12px' }}>
                      <Icon name="triangle-alert" />
                      <div style={{ fontSize: 13 }}>
                        Belum ada rekening bertipe kantong khusus. Tambah di langkah 2 atau pilih mode lain.
                      </div>
                    </div>
                  ) : null}
                </div>
              ))}
            </div>
          )}
          <div>
            <button
              type="button"
              className="btn"
              onClick={() => setBudgetItems((current) => [...current, newBudgetDraft(nextKey('budget'))])}
              disabled={budgetItems.length >= 50}
              data-testid="add-budget-item"
            >
              <Icon name="plus" />
              Tambah pos budget
            </button>
          </div>
          <div style={{ display: 'flex', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap' }}>
            <button type="button" className="btn" onClick={() => goToStep(2)}>
              Kembali
            </button>
            <button
              type="button"
              className="btn primary"
              onClick={() => goToStep(4)}
              data-testid="onboarding-next"
            >
              Lanjut: Tujuan bersama
              <Icon name="arrow-right" />
            </button>
          </div>
        </section>
      ) : null}

      {step === 4 ? (
        <section className="card pad stack" data-testid="onboarding-step-panel-4">
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            <span className="eyebrow">Langkah 4 dari 4 · Opsional</span>
            <span className="badge">Bisa dilewati</span>
          </div>
          <div>
            <h1>{t('Add shared financial goals', 'Tambahkan tujuan finansial bersama')}</h1>
            <p className="muted" style={{ marginTop: 6 }}>
              {t(
                'Goals tag funds inside recorded accounts so progress reflects real allocated money, not just planned deposits.',
                'Tujuan menandai sebagian dana pada rekening tercatat agar progres bersumber dari alokasi nyata, bukan sekadar rencana setoran.',
              )}
            </p>
          </div>
          {error ? (
            <div className="banner danger" role="alert">
              <Icon name="alert-circle" />
              <div>{error}</div>
            </div>
          ) : null}
          {goals.length === 0 ? (
            <p className="muted" data-testid="goals-empty">
              Belum ada tujuan. Langkah ini opsional; kamu bisa menambahkan tujuan sekarang atau nanti di halaman
              Tujuan.
            </p>
          ) : (
            <div className="stack">
              {goals.map((goal, index) => (
                <div
                  key={goal.key}
                  className="card"
                  style={{ padding: 16, background: 'var(--card-2)', display: 'grid', gap: 12 }}
                  data-testid={`goal-row-${index}`}
                >
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                    <b>Tujuan {index + 1}</b>
                    <button
                      type="button"
                      className="btn ghost"
                      style={{ color: 'var(--danger)' }}
                      onClick={() => setGoals((current) => current.filter((row) => row.key !== goal.key))}
                    >
                      <Icon name="trash-2" />
                      Hapus
                    </button>
                  </div>
                  <div className="form-grid">
                    <Field label="Nama tujuan" htmlFor={`goal-name-${goal.key}`}>
                      <input
                        id={`goal-name-${goal.key}`}
                        className="input"
                        value={goal.name}
                        onChange={(event) =>
                          setGoals((current) =>
                            current.map((row) =>
                              row.key === goal.key ? { ...row, name: event.target.value } : row,
                            ),
                          )
                        }
                        maxLength={80}
                        placeholder="mis. Dana Rumah"
                      />
                    </Field>
                    <Field
                      label="Target nominal (opsional)"
                      htmlFor={`goal-target-${goal.key}`}
                      hint="Kosongkan bila target belum ditentukan."
                    >
                      <input
                        id={`goal-target-${goal.key}`}
                        className="input mono"
                        inputMode="numeric"
                        value={goal.targetAmount}
                        onChange={(event) =>
                          setGoals((current) =>
                            current.map((row) =>
                              row.key === goal.key ? { ...row, targetAmount: event.target.value } : row,
                            ),
                          )
                        }
                        placeholder="25000000"
                      />
                    </Field>
                    <Field label="Rekening penyimpan dana" htmlFor={`goal-account-${goal.key}`}>
                      <select
                        id={`goal-account-${goal.key}`}
                        className="input"
                        value={goal.accountKey}
                        onChange={(event) =>
                          setGoals((current) =>
                            current.map((row) =>
                              row.key === goal.key ? { ...row, accountKey: event.target.value } : row,
                            ),
                          )
                        }
                      >
                        <option value="">Tanpa rekening penyimpan</option>
                        {accounts.map((account, accountIndex) => (
                          <option key={account.key} value={account.key}>
                            {account.name.trim() || `Rekening ${accountIndex + 1}`} (Saldo{' '}
                            {formatRupiah(parseRupiah(account.openingBalance) ?? 0)})
                          </option>
                        ))}
                      </select>
                    </Field>
                    <Field
                      label="Alokasi awal saat ini (Rp)"
                      htmlFor={`goal-alloc-${goal.key}`}
                      hint="Total alokasi tidak boleh melebihi saldo rekening penyimpan."
                    >
                      <input
                        id={`goal-alloc-${goal.key}`}
                        className="input mono"
                        inputMode="numeric"
                        value={goal.initialAllocation}
                        onChange={(event) =>
                          setGoals((current) =>
                            current.map((row) =>
                              row.key === goal.key ? { ...row, initialAllocation: event.target.value } : row,
                            ),
                          )
                        }
                        placeholder="0"
                      />
                    </Field>
                  </div>
                </div>
              ))}
            </div>
          )}
          <div>
            <button
              type="button"
              className="btn"
              onClick={() => setGoals((current) => [...current, newGoalDraft(nextKey('goal'))])}
              disabled={goals.length >= 20}
              data-testid="add-goal"
            >
              <Icon name="plus" />
              Tambah tujuan
            </button>
          </div>
          {hasGoalDepositItem ? (
            <div className="banner info" style={{ padding: '10px 12px' }}>
              <Icon name="info" />
              <div style={{ fontSize: 13 }}>
                Ada pos setoran tujuan di langkah 3. Tambahkan minimal satu tujuan di sini, lalu kembali ke
                langkah 3 untuk memilih tujuan pada pos setoran tersebut sebelum menyimpan.
              </div>
            </div>
          ) : null}
          <div style={{ display: 'flex', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap' }}>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              <button type="button" className="btn" onClick={() => goToStep(3)} disabled={submitting}>
                Kembali
              </button>
              {!hasGoalDepositItem ? (
                <button
                  type="button"
                  className="btn ghost"
                  onClick={() => void finish(true)}
                  disabled={submitting}
                >
                  {t('Skip goals', 'Lewati tujuan')}
                </button>
              ) : null}
            </div>
            <button
              type="button"
              className="btn primary"
              onClick={() => void finish(false)}
              disabled={submitting}
              data-testid="onboarding-finish"
            >
              <Icon name="check" />
              {submitting
                ? t('Saving...', 'Menyimpan...')
                : t('Finish & open Summary', 'Selesai & buka Ringkasan')}
            </button>
          </div>
        </section>
      ) : null}
    </div>
  )
}
