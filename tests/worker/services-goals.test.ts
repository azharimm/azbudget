import { afterEach, describe, expect, test } from 'bun:test'
import { AppError } from '@/shared/errors'
import {
  allocateToGoal,
  releaseGoalAllocation,
  useGoalFunds,
} from '@/server/services'
import { createDb } from '@/server/db/client'
import {
  getGoalAllocation,
  listGoalAllocations,
  listFinancialEvents,
} from '@/server/db/queries'
import {
  balanceOf,
  countRows,
  createAccount,
  createBudgetItem,
  createGoal,
  createPeriod,
  createTestContext,
  type TestContext,
} from '../fixtures'

let ctx: TestContext

afterEach(() => {
  ctx?.close()
})

function base() {
  return {
    householdId: ctx.householdId,
    actorUserId: ctx.userAId,
    today: ctx.today,
    now: ctx.now,
  }
}

async function op(name: string) {
  return { ...base(), operationId: `op-${name}-${crypto.randomUUID()}` }
}

async function expectAppError(promise: Promise<unknown>, code: string): Promise<AppError> {
  try {
    await promise
  } catch (error) {
    expect(error).toBeInstanceOf(AppError)
    expect((error as AppError).code as string).toBe(code)
    return error as AppError
  }
  throw new Error(`Expected AppError ${code}`)
}

describe('goal allocations (AC-16, AC-17, AC-18, S-04, S-05)', () => {
  test('AC-16 / S-04: 10m balance with 6m and 2m allocations keeps 2m unallocated', async () => {
    ctx = await createTestContext()
    const savings = await createAccount(ctx.db, {
      householdId: ctx.householdId,
      name: 'Tabungan',
      type: 'bank',
      openingBalance: 10_000_000,
    })
    const home = await createGoal(ctx.db, {
      householdId: ctx.householdId,
      name: 'Rumah',
      targetAmount: 20_000_000,
    })
    const travel = await createGoal(ctx.db, {
      householdId: ctx.householdId,
      name: 'Perjalanan',
      targetAmount: 5_000_000,
    })

    const first = await allocateToGoal(ctx.db, {
      ...(await op('alloc-home')),
      goalId: home,
      accountId: savings,
      amount: 6_000_000,
    })
    expect(first.accountAvailableAfter).toBe(4_000_000)
    expect(first.goalAllocatedAmount).toBe(6_000_000)
    expect(first.goalProgressPercent).toBe(30)

    const second = await allocateToGoal(ctx.db, {
      ...(await op('alloc-travel')),
      goalId: travel,
      accountId: savings,
      amount: 2_000_000,
    })
    expect(second.accountAvailableAfter).toBe(2_000_000)
    expect(second.goalProgressPercent).toBe(40)

    // Account balance is not reduced by allocation; goals are never double-counted.
    expect(await balanceOf(ctx.db, savings)).toBe(10_000_000)
    const db = createDb(ctx.db)
    const allocations = await listGoalAllocations(db, ctx.householdId, { accountId: savings })
    expect(allocations).toHaveLength(2)
    const activeTotal = allocations
      .filter((row) => row.status === 'active')
      .reduce((sum, row) => sum + row.amount, 0)
    expect(activeTotal).toBe(8_000_000)
    expect(10_000_000 - activeTotal).toBe(2_000_000)
    expect(await countRows(ctx.db, 'goal_allocation_events')).toBe(2)
  })

  test('AC-18 / S-05: a 2m planned deposit with 750k allocated reports partial progress', async () => {
    ctx = await createTestContext()
    const savings = await createAccount(ctx.db, {
      householdId: ctx.householdId,
      name: 'Tabungan',
      type: 'bank',
      openingBalance: 5_000_000,
    })
    const period = await createPeriod(ctx.db, { householdId: ctx.householdId, month: '2026-01' })
    const goal = await createGoal(ctx.db, {
      householdId: ctx.householdId,
      name: 'Dana Darurat',
      targetAmount: 2_000_000,
    })
    const item = await createBudgetItem(ctx.db, {
      householdId: ctx.householdId,
      periodId: period,
      name: 'Setoran Dana Darurat',
      kind: 'goal_deposit',
      plannedAmount: 2_000_000,
      mode: null,
      goalId: goal,
    })
    const result = await allocateToGoal(ctx.db, {
      ...(await op('alloc-750')),
      goalId: goal,
      accountId: savings,
      amount: 750_000,
    })
    expect(result.goalAllocatedAmount).toBe(750_000)
    expect(result.goalTargetAmount).toBe(2_000_000)
    expect(result.goalProgressPercent).toBe(38)
    expect(result.accountAvailableAfter).toBe(4_250_000)

    const itemRow = await ctx.db
      .prepare('SELECT planned_amount AS planned, goal_id AS goalId, kind FROM budget_items WHERE id = ?')
      .bind(item)
      .first<{ planned: number; goalId: string; kind: string }>()
    expect(itemRow).toEqual({ planned: 2_000_000, goalId: goal, kind: 'goal_deposit' })
    // Actual allocation stays below plan: partial.
    expect(result.goalAllocatedAmount).toBeLessThan(itemRow!.planned)
    expect(result.goalAllocatedAmount).toBeGreaterThan(0)
  })

  test('AC-17: two concurrent allocations of the same remaining funds cannot both succeed', async () => {
    ctx = await createTestContext()
    const savings = await createAccount(ctx.db, {
      householdId: ctx.householdId,
      name: 'Tabungan',
      type: 'bank',
      openingBalance: 10_000_000,
    })
    const goalA = await createGoal(ctx.db, { householdId: ctx.householdId, name: 'Rumah' })
    const goalB = await createGoal(ctx.db, { householdId: ctx.householdId, name: 'Mobil' })
    await allocateToGoal(ctx.db, {
      ...(await op('existing-6m')),
      goalId: goalA,
      accountId: savings,
      amount: 6_000_000,
    })

    // Two members race for the remaining 4m at the same time.
    const [first, second] = await Promise.allSettled([
      allocateToGoal(ctx.db, {
        ...base(),
        actorUserId: ctx.userAId,
        operationId: `op-race-a-${crypto.randomUUID()}`,
        goalId: goalA,
        accountId: savings,
        amount: 4_000_000,
      }),
      allocateToGoal(ctx.db, {
        ...base(),
        actorUserId: ctx.userBId,
        operationId: `op-race-b-${crypto.randomUUID()}`,
        goalId: goalB,
        accountId: savings,
        amount: 4_000_000,
      }),
    ])
    const fulfilled = [first, second].filter((result) => result.status === 'fulfilled')
    const rejected = [first, second].filter((result) => result.status === 'rejected')
    expect(fulfilled).toHaveLength(1)
    expect(rejected).toHaveLength(1)
    const failure = (rejected[0] as PromiseRejectedResult).reason as AppError
    expect(failure).toBeInstanceOf(AppError)
    expect(failure.code as string).toBe('INSUFFICIENT_BALANCE')

    const db = createDb(ctx.db)
    const allocations = await listGoalAllocations(db, ctx.householdId, { accountId: savings })
    const activeTotal = allocations
      .filter((row) => row.status === 'active')
      .reduce((sum, row) => sum + row.amount, 0)
    expect(activeTotal).toBe(10_000_000)
    expect(activeTotal).toBeLessThanOrEqual(await balanceOf(ctx.db, savings))
    expect(await countRows(ctx.db, 'goal_allocations')).toBe(2)
    expect(await balanceOf(ctx.db, savings)).toBe(10_000_000)
  })

  test('trigger defense-in-depth rejects a direct over-allocation insert', async () => {
    ctx = await createTestContext()
    const savings = await createAccount(ctx.db, {
      householdId: ctx.householdId,
      name: 'Tabungan',
      type: 'bank',
      openingBalance: 1_000_000,
    })
    const goal = await createGoal(ctx.db, { householdId: ctx.householdId, name: 'Rumah' })
    let thrown: unknown
    try {
      await ctx.db
        .prepare(
          `INSERT INTO goal_allocations (id, household_id, goal_id, account_id, amount, status,
             created_by, created_at, released_at, operation_id, revision)
           VALUES (?, ?, ?, ?, ?, 'active', ?, ?, NULL, ?, 1)`,
        )
        .bind(
          crypto.randomUUID(),
          ctx.householdId,
          goal,
          savings,
          2_000_000,
          ctx.userAId,
          ctx.now,
          `direct-${crypto.randomUUID()}`,
        )
        .run()
    } catch (error) {
      thrown = error
    }
    expect(thrown).toBeInstanceOf(Error)
    expect(String((thrown as Error).message)).toContain('INSUFFICIENT_BALANCE')
    expect(await countRows(ctx.db, 'goal_allocations')).toBe(0)
  })

  test('allocation replay with the same operation id does not duplicate rows', async () => {
    ctx = await createTestContext()
    const savings = await createAccount(ctx.db, {
      householdId: ctx.householdId,
      name: 'Tabungan',
      type: 'bank',
      openingBalance: 5_000_000,
    })
    const goal = await createGoal(ctx.db, { householdId: ctx.householdId, name: 'Rumah' })
    const input = {
      ...(await op('alloc-replay')),
      goalId: goal,
      accountId: savings,
      amount: 1_000_000,
    }
    const first = await allocateToGoal(ctx.db, input)
    const replay = await allocateToGoal(ctx.db, input)
    expect(replay).toEqual(first)
    expect(await countRows(ctx.db, 'goal_allocations')).toBe(1)
    expect(await countRows(ctx.db, 'goal_allocation_events')).toBe(1)
  })
})

describe('release and use goal funds', () => {
  async function allocationSetup() {
    ctx = await createTestContext()
    const savings = await createAccount(ctx.db, {
      householdId: ctx.householdId,
      name: 'Tabungan',
      type: 'bank',
      openingBalance: 10_000_000,
    })
    const period = await createPeriod(ctx.db, { householdId: ctx.householdId, month: '2026-01' })
    const detailItem = await createBudgetItem(ctx.db, {
      householdId: ctx.householdId,
      periodId: period,
      name: 'Perbaikan Rumah',
      kind: 'expense',
      plannedAmount: 2_000_000,
      mode: 'detail',
    })
    const summaryItem = await createBudgetItem(ctx.db, {
      householdId: ctx.householdId,
      periodId: period,
      name: 'Belanja Ringkas',
      kind: 'expense',
      plannedAmount: 1_000_000,
      mode: 'summary_total',
    })
    const goal = await createGoal(ctx.db, {
      householdId: ctx.householdId,
      name: 'Rumah',
      targetAmount: 5_000_000,
    })
    const allocation = await allocateToGoal(ctx.db, {
      ...(await op('alloc')),
      goalId: goal,
      accountId: savings,
      amount: 3_000_000,
    })
    return { savings, period, detailItem, summaryItem, goal, allocation }
  }

  test('partial and full release reduce the allocation without creating spending', async () => {
    const { savings, goal, allocation } = await allocationSetup()
    const partial = await releaseGoalAllocation(ctx.db, {
      ...(await op('release-partial')),
      allocationId: allocation.allocationId,
      amount: 1_000_000,
      baseRevision: 1,
    })
    expect(partial.status).toBe('active')
    expect(partial.remainingAmount).toBe(2_000_000)
    expect(partial.revision).toBe(2)
    expect(await balanceOf(ctx.db, savings)).toBe(10_000_000)

    const full = await releaseGoalAllocation(ctx.db, {
      ...(await op('release-full')),
      allocationId: allocation.allocationId,
      baseRevision: 2,
    })
    expect(full.status).toBe('released')
    expect(full.remainingAmount).toBe(0)
    expect(full.revision).toBe(3)

    const db = createDb(ctx.db)
    const row = await getGoalAllocation(db, ctx.householdId, allocation.allocationId)
    // Terminal row keeps its last remaining amount for history, excluded from active sums.
    expect(row?.status).toBe('released')
    expect(row?.amount).toBe(2_000_000)
    expect(row?.releasedAt).not.toBeNull()

    const active = (await listGoalAllocations(db, ctx.householdId, { accountId: savings })).filter(
      (item) => item.status === 'active',
    )
    expect(active).toHaveLength(0)
    expect(await countRows(ctx.db, 'financial_events')).toBe(0)

    // Released funds can be allocated again.
    const realloc = await allocateToGoal(ctx.db, {
      ...(await op('realloc')),
      goalId: goal,
      accountId: savings,
      amount: 3_000_000,
    })
    expect(realloc.accountAvailableAfter).toBe(7_000_000)
  })

  test('stale revision on release is rejected with CONFLICT', async () => {
    const { allocation } = await allocationSetup()
    await releaseGoalAllocation(ctx.db, {
      ...(await op('release-1')),
      allocationId: allocation.allocationId,
      amount: 500_000,
      baseRevision: 1,
    })
    const error = await expectAppError(
      releaseGoalAllocation(ctx.db, {
        ...(await op('release-stale')),
        allocationId: allocation.allocationId,
        amount: 500_000,
        baseRevision: 1,
      }),
      'CONFLICT',
    )
    expect(error.details).toMatchObject({ server: { revision: 2, amount: 2_500_000, status: 'active' } })
  })

  test('use on a detail budget item records spending, moves cash, and reduces the allocation', async () => {
    const { savings, detailItem, goal, allocation } = await allocationSetup()
    const result = await useGoalFunds(ctx.db, {
      ...(await op('goal-use')),
      goalId: goal,
      allocationId: allocation.allocationId,
      amount: 1_200_000,
      baseRevision: 1,
      occurredOn: '2026-01-15',
      budgetItemId: detailItem,
      description: 'Perbaikan atap',
    })
    expect(result.status).toBe('posted')
    expect(result.periodId).not.toBeNull()
    expect(result.allocationRemainingAmount).toBe(1_800_000)
    expect(result.allocationStatus).toBe('active')
    expect(result.allocationRevision).toBe(2)
    expect(result.accountBalanceAfter).toBe(8_800_000)
    expect(await balanceOf(ctx.db, savings)).toBe(8_800_000)

    const db = createDb(ctx.db)
    const events = await listFinancialEvents(db, ctx.householdId, { periodId: result.periodId ?? undefined })
    expect(events).toHaveLength(1)
    expect(events[0]?.kind).toBe('goal_use')
    expect(events[0]?.budgetItemId).toBe(detailItem)
    expect(events[0]?.goalId).toBe(goal)
    const entry = await ctx.db
      .prepare('SELECT delta_amount AS delta, account_id AS accountId FROM event_entries WHERE event_id = ?')
      .bind(result.eventId)
      .first<{ delta: number; accountId: string }>()
    expect(entry).toEqual({ delta: -1_200_000, accountId: savings })

    // Using the rest closes the allocation as `used`.
    const rest = await useGoalFunds(ctx.db, {
      ...(await op('goal-use-rest')),
      goalId: goal,
      allocationId: allocation.allocationId,
      amount: 1_800_000,
      baseRevision: 2,
      occurredOn: '2026-01-16',
      budgetItemId: detailItem,
    })
    expect(rest.allocationStatus).toBe('used')
    expect(rest.allocationRemainingAmount).toBe(0)
    expect(rest.allocationRevision).toBe(3)
    expect(await balanceOf(ctx.db, savings)).toBe(7_000_000)
    const row = await getGoalAllocation(db, ctx.householdId, allocation.allocationId)
    expect(row?.status).toBe('used')
    expect(row?.amount).toBe(1_800_000)
    expect(row?.releasedAt).not.toBeNull()
  })

  test('goal use rejects summary items, wrong-period items, over-use, and stale revision', async () => {
    const { summaryItem, goal, allocation, savings } = await allocationSetup()
    const common = {
      ...(await op('goal-use-invalid')),
      goalId: goal,
      allocationId: allocation.allocationId,
      baseRevision: 1,
      occurredOn: '2026-01-15',
    }
    await expectAppError(
      useGoalFunds(ctx.db, { ...common, amount: 100_000, budgetItemId: summaryItem }),
      'MODE_LOCKED',
    )
    await expectAppError(
      useGoalFunds(ctx.db, { ...common, amount: 3_000_001, budgetItemId: null }),
      'VALIDATION_ERROR',
    )
    await expectAppError(
      useGoalFunds(ctx.db, { ...common, baseRevision: 99, amount: 100_000, budgetItemId: null }),
      'CONFLICT',
    )
    // Wrong period item (February item used in January).
    const febPeriod = await createPeriod(ctx.db, { householdId: ctx.householdId, month: '2026-02' })
    const febItem = await createBudgetItem(ctx.db, {
      householdId: ctx.householdId,
      periodId: febPeriod,
      name: 'Perbaikan Februari',
      kind: 'expense',
      plannedAmount: 500_000,
      mode: 'detail',
    })
    await expectAppError(
      useGoalFunds(ctx.db, { ...common, amount: 100_000, budgetItemId: febItem }),
      'VALIDATION_ERROR',
    )
    expect(await balanceOf(ctx.db, savings)).toBe(10_000_000)
    expect(await countRows(ctx.db, 'financial_events')).toBe(0)
  })

  test('scheduled goal use does not move cash or reduce the allocation until posted', async () => {
    const { savings, goal, allocation } = await allocationSetup()
    const result = await useGoalFunds(ctx.db, {
      ...(await op('goal-use-future')),
      goalId: goal,
      allocationId: allocation.allocationId,
      amount: 500_000,
      baseRevision: 1,
      occurredOn: '2026-02-05',
    })
    expect(result.status).toBe('scheduled')
    expect(result.allocationStatus).toBe('active')
    expect(result.allocationRemainingAmount).toBe(3_000_000)
    expect(result.allocationRevision).toBe(1)
    expect(result.accountBalanceAfter).toBeNull()
    expect(await balanceOf(ctx.db, savings)).toBe(10_000_000)
    const db = createDb(ctx.db)
    const row = await getGoalAllocation(db, ctx.householdId, allocation.allocationId)
    expect(row?.amount).toBe(3_000_000)
    expect(row?.revision).toBe(1)
  })

  test('goal use is blocked on a pocket-linked account and in a closed period', async () => {
    const { period, goal, allocation, savings } = await allocationSetup()
    // A pocket allocation is fine on its own; detail spending from it is not.
    const pocket = await createAccount(ctx.db, {
      householdId: ctx.householdId,
      name: 'Kantong Terdanai',
      type: 'pocket',
      openingBalance: 1_000_000,
    })
    const pocketAllocation = await allocateToGoal(ctx.db, {
      ...(await op('pocket-alloc')),
      goalId: goal,
      accountId: pocket,
      amount: 500_000,
    })
    await createBudgetItem(ctx.db, {
      householdId: ctx.householdId,
      periodId: period,
      name: 'Belanja Kantong',
      kind: 'expense',
      plannedAmount: 1_000_000,
      mode: 'summary_pocket',
      pocketAccountId: pocket,
    })
    await expectAppError(
      useGoalFunds(ctx.db, {
        ...(await op('goal-use-pocket')),
        goalId: goal,
        allocationId: pocketAllocation.allocationId,
        amount: 100_000,
        baseRevision: 1,
        occurredOn: '2026-01-15',
        budgetItemId: null,
      }),
      'MODE_LOCKED',
    )

    // Closed period rejects use.
    await ctx.db
      .prepare("UPDATE budget_periods SET status = 'closed' WHERE id = ?")
      .bind(period)
      .run()
    await expectAppError(
      useGoalFunds(ctx.db, {
        ...(await op('goal-use-closed')),
        goalId: goal,
        allocationId: allocation.allocationId,
        amount: 100_000,
        baseRevision: 1,
        occurredOn: '2026-01-15',
        budgetItemId: null,
      }),
      'PERIOD_CLOSED',
    )
    expect(await balanceOf(ctx.db, savings)).toBe(10_000_000)
  })
})
