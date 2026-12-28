import { afterEach, describe, expect, test } from 'bun:test'
import { AppError } from '@/shared/errors'
import { recordDetailEvent } from '@/server/services'
import { createDb } from '@/server/db/client'
import {
  getAccount,
  getAsset,
  getBudgetItem,
  getFinancialEvent,
  getGoalAllocation,
  getLiability,
  listAccounts,
  listBudgetItems,
  listFinancialEvents,
} from '@/server/db/queries'
import {
  countRows,
  createAccount,
  createBudgetItem,
  createGoal,
  createPeriod,
  createTestContext,
  fixtureUuid,
  seedBase,
  type TestContext,
} from '../fixtures'

let ctx: TestContext

afterEach(() => {
  ctx?.close()
})

async function expectRawError(run: () => Promise<unknown>, needle: string) {
  let thrown: unknown
  try {
    await run()
  } catch (error) {
    thrown = error
  }
  expect(thrown).toBeInstanceOf(Error)
  expect(String((thrown as Error).message)).toContain(needle)
}

describe('migration 0001_init constraints and triggers', () => {
  test('creates all 26 domain tables, indexes, and the five triggers', async () => {
    ctx = await createTestContext()
    const tables = await ctx.db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name")
      .all<{ name: string }>()
    const names = tables.results.map((row) => row.name)
    for (const table of [
      'users',
      'sessions',
      'households',
      'household_members',
      'invitations',
      'budget_periods',
      'budget_items',
      'budget_revisions',
      'funding_records',
      'summary_reports',
      'accounts',
      'financial_events',
      'event_entries',
      'account_reconciliations',
      'goals',
      'goal_allocations',
      'goal_allocation_events',
      'assets',
      'asset_valuations',
      'liabilities',
      'liability_snapshots',
      'monthly_reviews',
      'review_acknowledgements',
      'sync_operations',
      'change_log',
      'audit_events',
    ]) {
      expect(names).toContain(table)
    }
    // Phase 2 adds the D1-backed `rate_limits` table via migration 0002.
    expect(names).toContain('rate_limits')
    expect(names.filter((name) => name !== 'rate_limits')).toHaveLength(26)

    const indexes = await ctx.db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND name NOT LIKE 'sqlite_%'")
      .all<{ name: string }>()
    const indexNames = indexes.results.map((row) => row.name)
    expect(indexNames).toContain('summary_reports_one_current_per_item')
    expect(indexNames).toContain('budget_items_one_pocket_per_period')
    expect(indexNames).toContain('household_members_one_active_per_user')
    expect(indexNames).toContain('budget_periods_household_month_unique')
    expect(indexNames).toContain('financial_events_operation_unique')

    const triggers = await ctx.db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'trigger' ORDER BY name")
      .all<{ name: string }>()
    expect(triggers.results.map((row) => row.name)).toEqual([
      'event_entries_pocket_isolation_insert',
      'goal_allocations_capacity_insert',
      'goal_allocations_capacity_update',
      'household_members_max_two_insert',
      'household_members_max_two_update',
    ])
  })

  test('household membership is capped at two active members', async () => {
    ctx = await createTestContext()
    const thirdUser = fixtureUuid(103)
    await ctx.db
      .prepare(
        `INSERT INTO users (id, oidc_issuer, oidc_sub, email, name, avatar_url, locale, theme, created_at, updated_at)
         VALUES (?, 'https://accounts.google.com', ?, ?, 'Ketiga', NULL, 'id', 'system', ?, ?)`,
      )
      .bind(thirdUser, `sub-c-${thirdUser}`, `c-${thirdUser}@example.test`, ctx.now, ctx.now)
      .run()
    await expectRawError(
      () =>
        ctx.db
          .prepare(
            `INSERT INTO household_members (household_id, user_id, role, status, joined_at)
             VALUES (?, ?, 'member', 'active', ?)`,
          )
          .bind(ctx.householdId, thirdUser, ctx.now)
          .run(),
      'HOUSEHOLD_FULL',
    )
    // A left member does not count; reactivating it is blocked.
    await ctx.db
      .prepare(
        `INSERT INTO household_members (household_id, user_id, role, status, joined_at)
         VALUES (?, ?, 'member', 'left', ?)`,
      )
      .bind(ctx.householdId, thirdUser, ctx.now)
      .run()
    await expectRawError(
      () =>
        ctx.db
          .prepare("UPDATE household_members SET status = 'active' WHERE household_id = ? AND user_id = ?")
          .bind(ctx.householdId, thirdUser)
          .run(),
      'HOUSEHOLD_FULL',
    )
    expect(await countRows(ctx.db, 'household_members', 'household_id = ? AND status = ?', [ctx.householdId, 'active'])).toBe(2)
  })

  test('goal allocation capacity trigger rejects over-allocation on insert and update', async () => {
    ctx = await createTestContext()
    const bank = await createAccount(ctx.db, {
      householdId: ctx.householdId,
      name: 'Bank',
      type: 'bank',
      openingBalance: 1_000_000,
    })
    const goal = await createGoal(ctx.db, { householdId: ctx.householdId, name: 'Rumah' })
    const allocationId = fixtureUuid(2001)
    await ctx.db
      .prepare(
        `INSERT INTO goal_allocations (id, household_id, goal_id, account_id, amount, status,
           created_by, created_at, released_at, operation_id, revision)
         VALUES (?, ?, ?, ?, 700000, 'active', ?, ?, NULL, 'seed-alloc-1', 1)`,
      )
      .bind(allocationId, ctx.householdId, goal, bank, ctx.userAId, ctx.now)
      .run()
    await expectRawError(
      () =>
        ctx.db
          .prepare(
            `INSERT INTO goal_allocations (id, household_id, goal_id, account_id, amount, status,
               created_by, created_at, released_at, operation_id, revision)
             VALUES (?, ?, ?, ?, 400000, 'active', ?, ?, NULL, 'seed-alloc-2', 1)`,
          )
          .bind(fixtureUuid(2002), ctx.householdId, goal, bank, ctx.userAId, ctx.now)
          .run(),
      'INSUFFICIENT_BALANCE',
    )
    await expectRawError(
      () =>
        ctx.db
          .prepare("UPDATE goal_allocations SET amount = 1200000 WHERE id = ?")
          .bind(allocationId)
          .run(),
      'INSUFFICIENT_BALANCE',
    )
    // Non-active rows (released) are excluded from the active capacity sum.
    await ctx.db
      .prepare("UPDATE goal_allocations SET status = 'released', amount = 700000, released_at = ? WHERE id = ?")
      .bind(ctx.now, allocationId)
      .run()
    await ctx.db
      .prepare(
        `INSERT INTO goal_allocations (id, household_id, goal_id, account_id, amount, status,
           created_by, created_at, released_at, operation_id, revision)
         VALUES (?, ?, ?, ?, 1000000, 'active', ?, ?, NULL, 'seed-alloc-3', 1)`,
      )
      .bind(fixtureUuid(2003), ctx.householdId, goal, bank, ctx.userAId, ctx.now)
      .run()
    expect(
      await countRows(ctx.db, 'goal_allocations', 'household_id = ? AND status = ?', [ctx.householdId, 'active']),
    ).toBe(1)
  })

  test('pocket isolation trigger rejects detail spending entries on a linked pocket account', async () => {
    ctx = await createTestContext()
    const pocket = await createAccount(ctx.db, {
      householdId: ctx.householdId,
      name: 'Kantong',
      type: 'pocket',
      openingBalance: 1_000_000,
    })
    const period = await createPeriod(ctx.db, { householdId: ctx.householdId, month: '2026-01' })
    await createBudgetItem(ctx.db, {
      householdId: ctx.householdId,
      periodId: period,
      name: 'Belanja Kantong',
      kind: 'expense',
      plannedAmount: 500_000,
      mode: 'summary_pocket',
      pocketAccountId: pocket,
    })
    const eventId = fixtureUuid(2101)
    await ctx.db
      .prepare(
        `INSERT INTO financial_events (id, household_id, period_id, kind, occurred_on, description, note,
           budget_item_id, refund_of_event_id, goal_id, status, created_by, created_at, updated_at, revision, operation_id)
         VALUES (?, ?, ?, 'expense', '2026-01-10', 'Belanja', NULL, NULL, NULL, NULL, 'posted', ?, ?, ?, 1, 'seed-expense')`,
      )
      .bind(eventId, ctx.householdId, period, ctx.userAId, ctx.now, ctx.now)
      .run()
    await expectRawError(
      () =>
        ctx.db
          .prepare(
            `INSERT INTO event_entries (id, event_id, household_id, account_id, asset_id, liability_id, delta_amount)
             VALUES (?, ?, ?, ?, NULL, NULL, -50000)`,
          )
          .bind(fixtureUuid(2102), eventId, ctx.householdId, pocket)
          .run(),
      'MODE_LOCKED',
    )
    // A non-spending transfer entry on the pocket account is still allowed.
    const transferId = fixtureUuid(2103)
    await ctx.db
      .prepare(
        `INSERT INTO financial_events (id, household_id, period_id, kind, occurred_on, description, note,
           budget_item_id, refund_of_event_id, goal_id, status, created_by, created_at, updated_at, revision, operation_id)
         VALUES (?, ?, ?, 'transfer', '2026-01-10', 'Isi kantong', NULL, NULL, NULL, NULL, 'posted', ?, ?, ?, 1, 'seed-transfer')`,
      )
      .bind(transferId, ctx.householdId, period, ctx.userAId, ctx.now, ctx.now)
      .run()
    await ctx.db
      .prepare(
        `INSERT INTO event_entries (id, event_id, household_id, account_id, asset_id, liability_id, delta_amount)
         VALUES (?, ?, ?, ?, NULL, NULL, 50000)`,
      )
      .bind(fixtureUuid(2104), transferId, ctx.householdId, pocket)
      .run()
    expect(await countRows(ctx.db, 'event_entries', 'event_id = ?', [transferId])).toBe(1)
  })

  test('CHECK, FK, and partial unique constraints reject invalid rows', async () => {
    ctx = await createTestContext()
    const bank = await createAccount(ctx.db, {
      householdId: ctx.householdId,
      name: 'Bank',
      type: 'bank',
      openingBalance: 1_000_000,
    })
    const period = await createPeriod(ctx.db, { householdId: ctx.householdId, month: '2026-01' })

    // CHECK: planned_amount must be positive.
    await expectRawError(
      () =>
        ctx.db
          .prepare(
            `INSERT INTO budget_items (id, household_id, period_id, name, kind, owner_user_id, planned_amount,
               note, mode, pocket_account_id, goal_id, sort_order, revision, report_revision, created_at, updated_at)
             VALUES (?, ?, ?, 'Nol', 'expense', NULL, 0, NULL, 'detail', NULL, NULL, 0, 1, 0, ?, ?)`,
          )
          .bind(fixtureUuid(2201), ctx.householdId, period, ctx.now, ctx.now)
          .run(),
      'CHECK',
    )

    // CHECK: event entry delta cannot be zero.
    const eventId = fixtureUuid(2202)
    await ctx.db
      .prepare(
        `INSERT INTO financial_events (id, household_id, period_id, kind, occurred_on, description, note,
           budget_item_id, refund_of_event_id, goal_id, status, created_by, created_at, updated_at, revision, operation_id)
         VALUES (?, ?, ?, 'income', '2026-01-10', 'Gaji', NULL, NULL, NULL, NULL, 'posted', ?, ?, ?, 1, 'seed-income')`,
      )
      .bind(eventId, ctx.householdId, period, ctx.userAId, ctx.now, ctx.now)
      .run()
    await expectRawError(
      () =>
        ctx.db
          .prepare(
            `INSERT INTO event_entries (id, event_id, household_id, account_id, asset_id, liability_id, delta_amount)
             VALUES (?, ?, ?, ?, NULL, NULL, 0)`,
          )
          .bind(fixtureUuid(2203), eventId, ctx.householdId, bank)
          .run(),
      'CHECK',
    )

    // FK: an event cannot reference a period that does not exist.
    await expectRawError(
      () =>
        ctx.db
          .prepare(
            `INSERT INTO financial_events (id, household_id, period_id, kind, occurred_on, description, note,
               budget_item_id, refund_of_event_id, goal_id, status, created_by, created_at, updated_at, revision, operation_id)
             VALUES (?, ?, ?, 'income', '2026-01-10', 'Gaji', NULL, NULL, NULL, NULL, 'posted', ?, ?, ?, 1, 'seed-bad-fk')`,
          )
          .bind(fixtureUuid(2204), ctx.householdId, fixtureUuid(9999), ctx.userAId, ctx.now, ctx.now)
          .run(),
      'FOREIGN KEY',
    )

    // Partial unique: only one active/needs_review summary report per item.
    const item = await createBudgetItem(ctx.db, {
      householdId: ctx.householdId,
      periodId: period,
      name: 'Belanja',
      kind: 'expense',
      plannedAmount: 500_000,
      mode: 'summary_total',
    })
    const reportSql = `INSERT INTO summary_reports (id, household_id, period_id, item_id, method, reported_total,
        reported_remaining, condition_date, note, status, computed_realization, applied_account_delta,
        base_report_id, revision, created_by, created_at, superseded_at)
      VALUES (?, ?, ?, ?, 'total', ?, NULL, '2026-01-20', NULL, ?, ?, 0, NULL, ?, ?, ?, NULL)`
    await ctx.db
      .prepare(reportSql)
      .bind(fixtureUuid(2205), ctx.householdId, period, item, 500_000, 'active', 500_000, 1, ctx.userAId, ctx.now)
      .run()
    await expectRawError(
      () =>
        ctx.db
          .prepare(reportSql)
          .bind(fixtureUuid(2206), ctx.householdId, period, item, 600_000, 'needs_review', 600_000, 2, ctx.userAId, ctx.now)
          .run(),
      'UNIQUE',
    )
    // Superseding the first frees the slot for the next current report.
    await ctx.db
      .prepare("UPDATE summary_reports SET status = 'superseded', superseded_at = ? WHERE id = ?")
      .bind(ctx.now, fixtureUuid(2205))
      .run()
    await ctx.db
      .prepare(reportSql)
      .bind(fixtureUuid(2206), ctx.householdId, period, item, 600_000, 'active', 600_000, 2, ctx.userAId, ctx.now)
      .run()
    expect(await countRows(ctx.db, 'summary_reports', "status = 'active' AND item_id = ?", [item])).toBe(1)
  })
})

describe('household-scoped queries and services (AC-02 boundary)', () => {
  test('queries never return rows from another household', async () => {
    ctx = await createTestContext()
    const other = await seedBase(ctx.db, {
      householdId: fixtureUuid(301),
      userAId: fixtureUuid(302),
      userBId: fixtureUuid(303),
      householdName: 'Keluarga Lain',
    })
    const periodA = await createPeriod(ctx.db, { householdId: ctx.householdId, month: '2026-01' })
    const periodB = await createPeriod(ctx.db, { householdId: other.householdId, month: '2026-01' })
    const bankA = await createAccount(ctx.db, {
      householdId: ctx.householdId,
      name: 'Bank A',
      type: 'bank',
      openingBalance: 1_000_000,
    })
    const bankB = await createAccount(ctx.db, {
      householdId: other.householdId,
      name: 'Bank B',
      type: 'bank',
      openingBalance: 2_000_000,
    })
    const itemA = await createBudgetItem(ctx.db, {
      householdId: ctx.householdId,
      periodId: periodA,
      name: 'Pos A',
      kind: 'expense',
      plannedAmount: 500_000,
      mode: 'detail',
    })
    await createBudgetItem(ctx.db, {
      householdId: other.householdId,
      periodId: periodB,
      name: 'Pos B',
      kind: 'expense',
      plannedAmount: 500_000,
      mode: 'detail',
    })
    const goalA = await createGoal(ctx.db, { householdId: ctx.householdId, name: 'Tujuan A' })
    const goalB = await createGoal(ctx.db, { householdId: other.householdId, name: 'Tujuan B' })
    await ctx.db
      .prepare(
        `INSERT INTO goal_allocations (id, household_id, goal_id, account_id, amount, status,
           created_by, created_at, released_at, operation_id, revision)
         VALUES (?, ?, ?, ?, 500000, 'active', ?, ?, NULL, 'seed-scope-a', 1)`,
      )
      .bind(fixtureUuid(3101), ctx.householdId, goalA, bankA, ctx.userAId, ctx.now)
      .run()
    await ctx.db
      .prepare(
        `INSERT INTO goal_allocations (id, household_id, goal_id, account_id, amount, status,
           created_by, created_at, released_at, operation_id, revision)
         VALUES (?, ?, ?, ?, 500000, 'active', ?, ?, NULL, 'seed-scope-b', 1)`,
      )
      .bind(fixtureUuid(3102), other.householdId, goalB, bankB, other.userAId, ctx.now)
      .run()
    const eventA = await recordDetailEvent(ctx.db, {
      householdId: ctx.householdId,
      actorUserId: ctx.userAId,
      operationId: `op-scope-${crypto.randomUUID()}`,
      today: ctx.today,
      now: ctx.now,
      kind: 'expense',
      accountId: bankA,
      amount: 100_000,
      occurredOn: '2026-01-10',
      budgetItemId: itemA,
    })

    const db = createDb(ctx.db)
    // Own household sees its rows.
    expect(await getAccount(db, ctx.householdId, bankA)).not.toBeNull()
    expect(await getBudgetItem(db, ctx.householdId, itemA)).not.toBeNull()
    expect(await getGoalAllocation(db, ctx.householdId, fixtureUuid(3101))).not.toBeNull()
    expect(await getFinancialEvent(db, ctx.householdId, eventA.eventId)).not.toBeNull()
    // Cross-household lookups return null / only own rows.
    expect(await getAccount(db, ctx.householdId, bankB)).toBeNull()
    expect(await getAccount(db, other.householdId, bankA)).toBeNull()
    expect(await getGoalAllocation(db, other.householdId, fixtureUuid(3101))).toBeNull()
    expect(await getFinancialEvent(db, other.householdId, eventA.eventId)).toBeNull()
    expect(await getAsset(db, ctx.householdId, fixtureUuid(999))).toBeNull()
    expect(await getLiability(db, ctx.householdId, fixtureUuid(999))).toBeNull()
    expect((await listAccounts(db, ctx.householdId)).map((row) => row.id)).toEqual([bankA])
    expect((await listBudgetItems(db, ctx.householdId)).map((row) => row.id)).toEqual([itemA])
    expect((await listFinancialEvents(db, ctx.householdId)).map((row) => row.id)).toEqual([eventA.eventId])
    expect(await listFinancialEvents(db, other.householdId)).toHaveLength(0)
  })

  test('services reject cross-household account and item ids with no writes', async () => {
    ctx = await createTestContext()
    const other = await seedBase(ctx.db, {
      householdId: fixtureUuid(401),
      userAId: fixtureUuid(402),
      userBId: fixtureUuid(403),
    })
    const periodB = await createPeriod(ctx.db, { householdId: other.householdId, month: '2026-01' })
    const bankB = await createAccount(ctx.db, {
      householdId: other.householdId,
      name: 'Bank B',
      type: 'bank',
      openingBalance: 2_000_000,
    })
    const itemB = await createBudgetItem(ctx.db, {
      householdId: other.householdId,
      periodId: periodB,
      name: 'Pos B',
      kind: 'expense',
      plannedAmount: 500_000,
      mode: 'detail',
    })
    const error = (await recordDetailEvent(ctx.db, {
      householdId: ctx.householdId,
      actorUserId: ctx.userAId,
      operationId: `op-cross-${crypto.randomUUID()}`,
      today: ctx.today,
      now: ctx.now,
      kind: 'expense',
      accountId: bankB,
      amount: 100_000,
      occurredOn: '2026-01-10',
      budgetItemId: itemB,
    }).catch((caught: unknown) => caught)) as AppError
    expect(error).toBeInstanceOf(AppError)
    expect(error.code as string).toBe('VALIDATION_ERROR')
    expect(await countRows(ctx.db, 'financial_events')).toBe(0)
    expect(await countRows(ctx.db, 'sync_operations')).toBe(0)
    // Victim household balance is untouched.
    expect(await ctx.db.prepare('SELECT cached_balance AS b FROM accounts WHERE id = ?').bind(bankB).first<{ b: number }>()).toEqual({ b: 2_000_000 })
  })
})
