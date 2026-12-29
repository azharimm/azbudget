/**
 * Illustrative fixtures for Phase 1 tests: S-01..S-06 from PRD §14, AC
 * scenarios from PRD §19, and helpers that seed a migrated in-memory D1.
 */
import { applyMigrations, createBunSqliteD1, type BunSqliteDatabase } from '../../scripts/bun-d1'

/** Deterministic canonical UUID (v4-shaped) for fixtures. */
export function fixtureUuid(n: number): string {
  return `00000000-0000-4000-8000-${n.toString().padStart(12, '0')}`
}

export const FIXTURE_TODAY = '2026-01-25'
export const FIXTURE_NOW = '2026-01-25T10:00:00.000Z'

export interface TestContext {
  db: BunSqliteDatabase
  householdId: string
  userAId: string
  userBId: string
  today: string
  now: string
  close: () => void
}

export function createTestDb(): BunSqliteDatabase {
  const db = createBunSqliteD1(':memory:')
  applyMigrations(db)
  return db
}

export interface SeedBaseOptions {
  householdId?: string
  userAId?: string
  userBId?: string
  householdName?: string
  timezone?: string
}

/** Seeds two users, one household, and active owner/member memberships. */
export async function seedBase(
  db: BunSqliteDatabase,
  options: SeedBaseOptions = {},
): Promise<{ householdId: string; userAId: string; userBId: string }> {
  const householdId = options.householdId ?? fixtureUuid(100)
  const userAId = options.userAId ?? fixtureUuid(101)
  const userBId = options.userBId ?? fixtureUuid(102)
  const now = FIXTURE_NOW
  await db.batch([
    db
      .prepare(
        `INSERT INTO users (id, oidc_issuer, oidc_sub, email, name, avatar_url, locale, theme, created_at, updated_at)
         VALUES (?, 'https://accounts.google.com', ?, ?, 'Azhar', NULL, 'id', 'system', ?, ?)`,
      )
      .bind(userAId, `sub-a-${userAId}`, `a-${userAId}@example.test`, now, now),
    db
      .prepare(
        `INSERT INTO users (id, oidc_issuer, oidc_sub, email, name, avatar_url, locale, theme, created_at, updated_at)
         VALUES (?, 'https://accounts.google.com', ?, ?, 'Pasangan', NULL, 'id', 'system', ?, ?)`,
      )
      .bind(userBId, `sub-b-${userBId}`, `b-${userBId}@example.test`, now, now),
    db
      .prepare(
        `INSERT INTO households (id, name, timezone, currency, created_by, created_at, updated_at)
         VALUES (?, ?, ?, 'IDR', ?, ?, ?)`,
      )
      .bind(householdId, options.householdName ?? 'Keluarga Uji', options.timezone ?? 'Asia/Jakarta', userAId, now, now),
    db
      .prepare(
        `INSERT INTO household_members (household_id, user_id, role, status, joined_at)
         VALUES (?, ?, 'owner', 'active', ?)`,
      )
      .bind(householdId, userAId, now),
    db
      .prepare(
        `INSERT INTO household_members (household_id, user_id, role, status, joined_at)
         VALUES (?, ?, 'member', 'active', ?)`,
      )
      .bind(householdId, userBId, now),
  ])
  return { householdId, userAId, userBId }
}

export async function createTestContext(options: SeedBaseOptions = {}): Promise<TestContext> {
  const db = createTestDb()
  const base = await seedBase(db, options)
  return {
    db,
    ...base,
    today: FIXTURE_TODAY,
    now: FIXTURE_NOW,
    close: () => db.close(),
  }
}

export interface CreateAccountOptions {
  id?: string
  householdId: string
  name: string
  type: 'bank' | 'investment' | 'cash' | 'ewallet' | 'pocket'
  providerId?: string | null
  providerName?: string | null
  isDedicatedPocket?: boolean
  openingBalance?: number
  openingDate?: string
  cachedBalance?: number
  ownerUserId?: string | null
  status?: 'active' | 'archived'
  sortOrder?: number
}

export async function createAccount(
  db: BunSqliteDatabase,
  options: CreateAccountOptions,
): Promise<string> {
  const id = options.id ?? fixtureUuid(200 + Math.floor(Math.random() * 100000))
  const openingBalance = options.openingBalance ?? 0
  const now = FIXTURE_NOW
  const dbType = options.type === 'pocket' ? 'bank' : options.type
  const isDedicatedPocket = options.isDedicatedPocket ?? options.type === 'pocket'
  await db
    .prepare(
      `INSERT INTO accounts (id, household_id, name, type, provider_id, provider_name, is_dedicated_pocket,
         owner_user_id, opening_balance, opening_date, cached_balance, last_checked_at, status, archived_at,
         sort_order, revision, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, NULL, ?, 1, ?, ?)`,
    )
    .bind(
      id,
      options.householdId,
      options.name,
      dbType,
      options.providerId ?? null,
      options.providerName ?? null,
      isDedicatedPocket ? 1 : 0,
      options.ownerUserId ?? null,
      openingBalance,
      options.openingDate ?? '2026-01-01',
      options.cachedBalance ?? openingBalance,
      options.status ?? 'active',
      options.sortOrder ?? 0,
      now,
      now,
    )
    .run()
  return id
}

export interface CreatePeriodOptions {
  id?: string
  householdId: string
  month: string
  status?: 'draft' | 'active' | 'closed'
}

export async function createPeriod(
  db: BunSqliteDatabase,
  options: CreatePeriodOptions,
): Promise<string> {
  const id = options.id ?? fixtureUuid(300 + Math.floor(Math.random() * 100000))
  const now = FIXTURE_NOW
  await db
    .prepare(
      `INSERT INTO budget_periods (id, household_id, month, status, closed_at, closed_by, close_completeness,
         reopen_count, revision, created_at, updated_at)
       VALUES (?, ?, ?, ?, NULL, NULL, NULL, 0, 1, ?, ?)`,
    )
    .bind(id, options.householdId, options.month, options.status ?? 'active', now, now)
    .run()
  return id
}

export interface CreateBudgetItemOptions {
  id?: string
  householdId: string
  periodId: string
  name: string
  kind: 'expense' | 'allowance' | 'goal_deposit'
  plannedAmount: number
  mode?: 'detail' | 'summary_total' | 'summary_pocket' | null
  pocketAccountId?: string | null
  goalId?: string | null
  sortOrder?: number
  reportRevision?: number
  ownerUserId?: string | null
}

export async function createBudgetItem(
  db: BunSqliteDatabase,
  options: CreateBudgetItemOptions,
): Promise<string> {
  const id = options.id ?? fixtureUuid(400 + Math.floor(Math.random() * 100000))
  const now = FIXTURE_NOW
  await db
    .prepare(
      `INSERT INTO budget_items (id, household_id, period_id, name, kind, owner_user_id, planned_amount,
         note, mode, pocket_account_id, goal_id, sort_order, revision, report_revision, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?, ?, 1, ?, ?, ?)`,
    )
    .bind(
      id,
      options.householdId,
      options.periodId,
      options.name,
      options.kind,
      options.ownerUserId ?? null,
      options.plannedAmount,
      options.mode ?? null,
      options.pocketAccountId ?? null,
      options.goalId ?? null,
      options.sortOrder ?? 0,
      options.reportRevision ?? 0,
      now,
      now,
    )
    .run()
  return id
}

export interface CreateGoalOptions {
  id?: string
  householdId: string
  name: string
  targetAmount?: number | null
  targetDate?: string | null
  ownerUserId?: string | null
}

export async function createGoal(db: BunSqliteDatabase, options: CreateGoalOptions): Promise<string> {
  const id = options.id ?? fixtureUuid(500 + Math.floor(Math.random() * 100000))
  const now = FIXTURE_NOW
  await db
    .prepare(
      `INSERT INTO goals (id, household_id, name, target_amount, target_date, owner_user_id, note,
         status, completed_at, revision, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, NULL, 'active', NULL, 1, ?, ?)`,
    )
    .bind(
      id,
      options.householdId,
      options.name,
      options.targetAmount ?? null,
      options.targetDate ?? null,
      options.ownerUserId ?? null,
      now,
      now,
    )
    .run()
  return id
}

export async function balanceOf(db: BunSqliteDatabase, accountId: string): Promise<number> {
  const row = await db
    .prepare('SELECT cached_balance AS balance FROM accounts WHERE id = ?')
    .bind(accountId)
    .first<{ balance: number }>()
  if (!row) throw new Error(`Account ${accountId} not found`)
  return row.balance
}

export async function countRows(
  db: BunSqliteDatabase,
  table: string,
  where = '1 = 1',
  params: unknown[] = [],
): Promise<number> {
  const row = await db
    .prepare(`SELECT COUNT(*) AS count FROM ${table} WHERE ${where}`)
    .bind(...params)
    .first<{ count: number }>()
  return row?.count ?? 0
}

// ---------------------------------------------------------------------------
// Pure scenario fixtures S-01..S-06 (PRD §14)
// ---------------------------------------------------------------------------

export const SCENARIO_S01 = {
  name: 'S-01 Anggota mencatat detail',
  plannedAmount: 500_000,
  expenses: [
    { account: 'e-wallet', amount: 100_000 },
    { account: 'tunai', amount: 50_000 },
  ],
  expectedRealization: 150_000,
  expectedVarianceToPlan: 350_000,
} as const

export const SCENARIO_S02 = {
  name: 'S-02 Pasangan memperbarui total pemakaian',
  plannedAmount: 1_500_000,
  reportedTotals: [600_000, 850_000],
  expectedRealization: 850_000,
} as const

export const SCENARIO_S03 = {
  name: 'S-03 Tambahan dana tanpa revisi budget',
  plannedAmount: 1_500_000,
  openingBalance: 0,
  inflows: [1_500_000, 200_000],
  reportedRemaining: 100_000,
  expectedRealization: 1_600_000,
  revisedAmount: 1_700_000,
  expectedVarianceToPlan: -100_000,
  expectedVarianceToCurrent: 100_000,
} as const

export const SCENARIO_S04 = {
  name: 'S-04 Rekening menyimpan beberapa tujuan',
  accountBalance: 10_000_000,
  allocations: [
    { goal: 'Rumah', amount: 6_000_000 },
    { goal: 'Perjalanan', amount: 2_000_000 },
  ],
  expectedUnallocated: 2_000_000,
} as const

export const SCENARIO_S05 = {
  name: 'S-05 Setoran masih berupa rencana',
  plannedDeposit: 2_000_000,
  actualAllocated: 750_000,
  expectedStatus: 'partial',
} as const

export const SCENARIO_S06 = {
  name: 'S-06 Pasangan belum memperbarui',
  reportCreatedAt: '2026-01-15T10:00:00.000Z',
  nowIso: '2026-01-25T10:00:00.000Z',
  expectedStale: true,
  expectedDaysSince: 10,
} as const

export const SCENARIO_AC = {
  ac04: { planned: 500_000, expense: 150_000, expectedRealization: 150_000, expectedVariance: 350_000 },
  ac05: { totals: [600_000, 850_000], expectedRealization: 850_000 },
  ac07: { opening: 0, inflows: [1_500_000, 200_000], remaining: 100_000, expectedRealization: 1_600_000 },
  ac08: { planned: 1_500_000, revised: 1_700_000, realization: 1_600_000 },
  ac09: { opening: 0, inflows: [1_500_000], nonSpendOutflows: [100_000], remaining: 100_000, expectedRealization: 1_300_000 },
  ac15: { amount: 2_000_000 },
  ac16: { balance: 10_000_000, allocations: [6_000_000, 2_000_000], unallocated: 2_000_000 },
  ac17: { balance: 10_000_000, existing: 6_000_000, requested: 4_000_000 },
  ac18: { plannedDeposit: 2_000_000, actualAllocated: 750_000 },
  ac19: { purchaseValue: 1_000_000, nextValue: 1_200_000 },
  ac20: { purchaseValue: 1_000_000 },
  ac21: { borrow: 5_000_000, principal: 1_000_000, fee: 50_000 },
} as const
