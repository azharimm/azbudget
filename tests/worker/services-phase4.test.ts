import { afterEach, describe, expect, test } from 'bun:test'
import { AppError } from '@/shared/errors'
import {
  allocateToGoal,
  archiveAccount,
  borrowLiability,
  completeGoal,
  createAccount,
  createGoal,
  createLiabilitySnapshot,
  createManualAsset,
  createManualLiability,
  createTransfer,
  getAccountsWorkspace,
  getGoalsWorkspace,
  getHouseholdSummary,
  payLiability,
  previewAccountReconcile,
  purchaseAsset,
  reconcileAccount,
  recordAssetValuation,
  recordDetailEvent,
  releaseGoalAllocation,
  updateAccount,
  updateGoal,
  useGoalFunds,
} from '@/server/services'
import { createDb } from '@/server/db/client'
import { getAccount, listGoalAllocations } from '@/server/db/queries'
import {
  balanceOf,
  countRows,
  createAccount as insertAccount,
  createBudgetItem,
  createGoal as insertGoal,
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

function op(name: string) {
  return { ...base(), operationId: `p4-${name}-${crypto.randomUUID()}` }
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

const SEED_BALANCE = 10_000_000

async function seedAccount(balance = SEED_BALANCE, name = 'Bank Bersama') {
  const id = await insertAccount(ctx.db, {
    householdId: ctx.householdId,
    name,
    type: 'bank',
    openingDate: '2026-01-01',
    openingBalance: balance,
  })
  // All fixture accounts start unchecked; check them so tests can opt into
  // completeness assertions deliberately.
  await ctx.db
    .prepare('UPDATE accounts SET last_checked_at = ? WHERE id = ?')
    .bind(ctx.today, id)
    .run()
  return id
}

// ---------------------------------------------------------------------------
// AC-15: account CRUD + check/reconcile + archive guards
// ---------------------------------------------------------------------------

describe('account management (FR-05, AC-15..AC-17)', () => {
  test('creates, edits and lists an account with owner validation and revision guard', async () => {
    ctx = await createTestContext()
    // Cannot create a personal account on behalf of the partner.
    await expectAppError(
      createAccount(ctx.db, {
        ...op('create-partner'),
        name: 'Dompet Pasangan',
        type: 'ewallet',
        ownerUserId: ctx.userBId,
        openingBalance: 100_000,
        openingDate: '2026-01-10',
      }),
      'FORBIDDEN',
    )

    const created = await createAccount(ctx.db, {
      ...op('create'),
      name: 'Dompet Digital',
      type: 'ewallet',
      ownerUserId: ctx.userAId,
      openingBalance: 250_000,
      openingDate: '2026-01-10',
    })
    expect(created.revision).toBe(1)
    expect(created.cachedBalance).toBe(250_000)
    expect(created.ownerUserId).toBe(ctx.userAId)

    // Partner cannot edit or archive someone else's personal account.
    await expectAppError(
      updateAccount(ctx.db, {
        ...op('partner-edit'),
        actorUserId: ctx.userBId,
        accountId: created.accountId,
        baseRevision: 1,
        name: 'Diubah Pasangan',
      }),
      'FORBIDDEN',
    )
    await expectAppError(
      archiveAccount(ctx.db, {
        ...op('partner-archive'),
        actorUserId: ctx.userBId,
        accountId: created.accountId,
        baseRevision: 1,
      }),
      'FORBIDDEN',
    )

    // Idempotent replay returns the same result.
    const replay = await createAccount(ctx.db, {
      ...base(),
      operationId: created.operationId,
      name: 'Dompet Digital',
      type: 'ewallet',
      ownerUserId: ctx.userAId,
      openingBalance: 250_000,
      openingDate: '2026-01-10',
    })
    expect(replay.accountId).toBe(created.accountId)

    const updated = await updateAccount(ctx.db, {
      ...op('update'),
      accountId: created.accountId,
      baseRevision: 1,
      name: 'Dompet Harian',
      type: 'cash',
      ownerUserId: null,
    })
    expect(updated.name).toBe('Dompet Harian')
    expect(updated.type).toBe('cash')
    expect(updated.ownerUserId).toBeNull()
    expect(updated.revision).toBe(2)

    const conflict = await expectAppError(
      updateAccount(ctx.db, {
        ...op('stale'),
        accountId: created.accountId,
        baseRevision: 1,
        name: 'Basi',
      }),
      'CONFLICT',
    )
    expect(conflict.details.server).toBeTruthy()

    const invalidOwner = await expectAppError(
      updateAccount(ctx.db, {
        ...op('owner'),
        accountId: created.accountId,
        baseRevision: 2,
        ownerUserId: '00000000-0000-4000-8000-000000000999',
      }),
      'FORBIDDEN',
    )
    expect(invalidOwner.message).toContain('dialihkan')

    // Partner cannot preview/reconcile, transfer, or record events on someone else's personal account.
    const personalA = await createAccount(ctx.db, {
      ...op('create-personal-a'),
      name: 'Mandiri Pribadi A',
      type: 'bank',
      ownerUserId: ctx.userAId,
      openingBalance: 500_000,
      openingDate: '2026-01-10',
    })
    const shared = await createAccount(ctx.db, {
      ...op('create-shared'),
      name: 'BCA Bersama',
      type: 'bank',
      ownerUserId: null,
      openingBalance: 500_000,
      openingDate: '2026-01-10',
    })

    await expectAppError(
      previewAccountReconcile(
        ctx.db,
        ctx.householdId,
        { accountId: personalA.accountId, actualBalance: 400_000 },
        ctx.userBId,
      ),
      'FORBIDDEN',
    )
    await expectAppError(
      reconcileAccount(ctx.db, {
        ...op('partner-reconcile'),
        actorUserId: ctx.userBId,
        accountId: personalA.accountId,
        actualBalance: 500_000,
        occurredOn: '2026-01-15',
      }),
      'FORBIDDEN',
    )
    await expectAppError(
      createTransfer(ctx.db, {
        ...op('partner-transfer-from'),
        actorUserId: ctx.userBId,
        fromAccountId: personalA.accountId,
        toAccountId: shared.accountId,
        amount: 50_000,
        occurredOn: '2026-01-15',
      }),
      'FORBIDDEN',
    )
    await expectAppError(
      createTransfer(ctx.db, {
        ...op('partner-transfer-to'),
        actorUserId: ctx.userBId,
        fromAccountId: shared.accountId,
        toAccountId: personalA.accountId,
        amount: 50_000,
        occurredOn: '2026-01-15',
      }),
      'FORBIDDEN',
    )
    await expectAppError(
      recordDetailEvent(ctx.db, {
        ...op('partner-expense'),
        actorUserId: ctx.userBId,
        kind: 'expense',
        accountId: personalA.accountId,
        amount: 25_000,
        occurredOn: '2026-01-15',
      }),
      'FORBIDDEN',
    )
  })

  test('AC-15: preview shows difference; equal balance records a check without ledger events', async () => {
    ctx = await createTestContext()
    const accountId = await seedAccount(SEED_BALANCE)

    const preview = await previewAccountReconcile(ctx.db, ctx.householdId, {
      accountId,
      actualBalance: 9_500_000,
    })
    expect(preview.difference).toBe(-500_000)
    expect(preview.direction).toBe('decrease')
    expect(preview.requiresAdjustment).toBe(true)

    const equal = await reconcileAccount(ctx.db, {
      ...op('check'),
      accountId,
      actualBalance: SEED_BALANCE,
      occurredOn: '2026-01-25',
      note: 'Cocok',
    })
    expect(equal.difference).toBe(0)
    expect(equal.correctionType).toBe('check')
    expect(equal.status).toBe('checked')
    expect(equal.adjustmentEventId).toBeNull()
    expect(await balanceOf(ctx.db, accountId)).toBe(SEED_BALANCE)
    expect(await countRows(ctx.db, 'financial_events')).toBe(0)
    expect(await countRows(ctx.db, 'account_reconciliations')).toBe(1)

    const db = createDb(ctx.db)
    const account = await getAccount(db, ctx.householdId, accountId)
    expect(account?.lastCheckedAt).toBe('2026-01-25')
    expect(account?.revision).toBe(2)
    expect(await countRows(ctx.db, 'audit_events', 'action = ?', ['account.reconcile'])).toBe(1)

    // Replaying the same operation returns the stored result.
    const replay = await reconcileAccount(ctx.db, {
      ...base(),
      operationId: equal.operationId,
      accountId,
      actualBalance: SEED_BALANCE,
      occurredOn: '2026-01-25',
    })
    expect(replay).toEqual(equal)
  })

  test('AC-15: non-zero difference with adjustment records a linked correction event', async () => {
    ctx = await createTestContext()
    const accountId = await seedAccount(SEED_BALANCE)

    const correct = await reconcileAccount(ctx.db, {
      ...op('adjust'),
      accountId,
      actualBalance: 9_600_000,
      occurredOn: '2026-01-25',
      description: 'Koreksi selisih bank',
    })
    expect(correct.correctionType).toBe('adjustment')
    expect(correct.difference).toBe(-400_000)
    expect(correct.balanceAfter).toBe(9_600_000)
    expect(correct.adjustmentEventId).toBeTruthy()
    expect(correct.reconciliationId).toBeTruthy()
    expect(await balanceOf(ctx.db, accountId)).toBe(9_600_000)

    const row = await ctx.db
      .prepare('SELECT adjustment_event_id, difference FROM account_reconciliations WHERE id = ?')
      .bind(correct.reconciliationId)
      .first<{ adjustment_event_id: string; difference: number }>()
    expect(row?.adjustment_event_id).toBe(correct.adjustmentEventId ?? undefined)
    expect(row?.difference).toBe(-400_000)

    // Replaying a non-zero reconcile must not apply the correction twice.
    const replay = await reconcileAccount(ctx.db, {
      ...base(),
      operationId: correct.operationId,
      accountId,
      actualBalance: 9_600_000,
      occurredOn: '2026-01-25',
    })
    expect(replay.reconciliationId).toBe(correct.reconciliationId)
    expect(await balanceOf(ctx.db, accountId)).toBe(9_600_000)
  })

  test('AC-15: missing expense correction links a detail expense to a detail budget item', async () => {
    ctx = await createTestContext()
    const accountId = await seedAccount(SEED_BALANCE)
    const periodId = await createPeriod(ctx.db, { householdId: ctx.householdId, month: '2026-01' })
    const itemId = await createBudgetItem(ctx.db, {
      householdId: ctx.householdId,
      periodId,
      name: 'Belanja Dapur',
      kind: 'expense',
      plannedAmount: 1_000_000,
      mode: 'detail',
    })

    const result = await reconcileAccount(ctx.db, {
      ...op('missing-expense'),
      accountId,
      actualBalance: 9_700_000,
      occurredOn: '2026-01-25',
      correctionType: 'missing_expense',
      budgetItemId: itemId,
    })
    expect(result.correctionType).toBe('missing_expense')
    expect(result.difference).toBe(-300_000)
    expect(result.adjustmentEventId).toBeTruthy()
    expect(await balanceOf(ctx.db, accountId)).toBe(9_700_000)
    expect(await countRows(ctx.db, 'financial_events', 'kind = ?', ['expense'])).toBe(1)
    expect(await countRows(ctx.db, 'financial_events', 'budget_item_id = ?', [itemId])).toBe(1)
    expect(await countRows(ctx.db, 'account_reconciliations')).toBe(1)

    // Negative difference cannot be an expense when actual is higher.
    const positive = await expectAppError(
      reconcileAccount(ctx.db, {
        ...op('missing-positive'),
        accountId,
        actualBalance: 10_000_000,
        occurredOn: '2026-01-25',
        correctionType: 'missing_expense',
        budgetItemId: itemId,
      }),
      'VALIDATION_ERROR',
    )
    expect(positive.message).toContain('lebih rendah')

    // Future checks are rejected.
    await expectAppError(
      reconcileAccount(ctx.db, {
        ...op('future'),
        accountId,
        actualBalance: 9_700_000,
        occurredOn: '2026-02-01',
      }),
      'VALIDATION_ERROR',
    )
  })

  test('AC-17: archive is blocked while goals are backed or balance remains, then succeeds', async () => {
    ctx = await createTestContext()
    const accountId = await seedAccount(5_000_000, 'Rekening Tujuan')
    const goalId = await insertGoal(ctx.db, {
      householdId: ctx.householdId,
      name: 'Dana Rumah',
      targetAmount: 20_000_000,
    })
    const allocation = await allocateToGoal(ctx.db, {
      ...op('alloc'),
      goalId,
      accountId,
      amount: 2_000_000,
    })

    const blockedByGoal = await expectAppError(
      archiveAccount(ctx.db, { ...op('archive-goal'), accountId, baseRevision: 1 }),
      'CONFLICT',
    )
    expect(blockedByGoal.details.reason).toBe('ACTIVE_GOAL_ALLOCATIONS')
    expect(blockedByGoal.details.goalNames).toEqual(['Dana Rumah'])

    await releaseGoalAllocation(ctx.db, {
      ...op('release'),
      allocationId: allocation.allocationId,
      baseRevision: allocation.revision,
    })

    const db = createDb(ctx.db)
    const fresh = await getAccount(db, ctx.householdId, accountId)
    const blockedByBalance = await expectAppError(
      archiveAccount(ctx.db, {
        ...op('archive-balance'),
        accountId,
        baseRevision: fresh?.revision ?? 1,
      }),
      'CONFLICT',
    )
    expect(blockedByBalance.details.reason).toBe('NON_ZERO_BALANCE')

    // Reconcile to zero, then archive succeeds.
    const zero = await reconcileAccount(ctx.db, {
      ...op('zero'),
      accountId,
      actualBalance: 0,
      occurredOn: '2026-01-25',
    })
    expect(zero.balanceAfter).toBe(0)
    const afterZero = await getAccount(db, ctx.householdId, accountId)
    const archived = await archiveAccount(ctx.db, {
      ...op('archive-ok'),
      accountId,
      baseRevision: afterZero?.revision ?? 1,
    })
    expect(archived.status).toBe('archived')
    expect(await countRows(ctx.db, 'audit_events', 'action = ?', ['account.archive'])).toBe(1)
    await expectAppError(
      reconcileAccount(ctx.db, {
        ...op('archived-check'),
        accountId,
        actualBalance: 0,
        occurredOn: '2026-01-25',
      }),
      'VALIDATION_ERROR',
    )
  })
})

// ---------------------------------------------------------------------------
// AC-18: goals with optional target, lifecycle, workspace + shortfall warning
// ---------------------------------------------------------------------------

describe('goal management and workspace (FR-06, AC-18)', () => {
  test('creates goals with optional target, edits, and completes without deleting history', async () => {
    ctx = await createTestContext()
    const created = await createGoal(ctx.db, {
      ...op('create'),
      name: 'Liburan',
      ownerUserId: ctx.userBId,
    })
    expect(created.targetAmount).toBeNull()
    expect(created.status).toBe('active')

    const updated = await updateGoal(ctx.db, {
      ...op('update'),
      goalId: created.goalId,
      baseRevision: 1,
      targetAmount: 5_000_000,
      targetDate: '2026-12-31',
      note: 'Ke Bali',
    })
    expect(updated.targetAmount).toBe(5_000_000)
    expect(updated.targetDate).toBe('2026-12-31')
    expect(updated.revision).toBe(2)

    // Clearing the optional target works via explicit null.
    const cleared = await updateGoal(ctx.db, {
      ...op('clear-target'),
      goalId: created.goalId,
      baseRevision: 2,
      targetAmount: null,
      targetDate: null,
    })
    expect(cleared.targetAmount).toBeNull()
    expect(cleared.targetDate).toBeNull()

    const completed = await completeGoal(ctx.db, {
      ...op('complete'),
      goalId: created.goalId,
      baseRevision: 3,
    })
    expect(completed.status).toBe('completed')
    expect(completed.completedAt).toBe(ctx.now)
    expect(completed.revision).toBe(4)

    await expectAppError(
      updateGoal(ctx.db, {
        ...op('edit-completed'),
        goalId: created.goalId,
        baseRevision: 4,
        name: 'Ubah',
      }),
      'VALIDATION_ERROR',
    )

    const workspace = await getGoalsWorkspace(ctx.db, {
      householdId: ctx.householdId,
      month: '2026-01',
      nowMs: Date.parse(ctx.now),
    })
    expect(workspace.goals).toHaveLength(1)
    expect(workspace.goals[0]?.status).toBe('completed')
    // Completed goals no longer count toward deposit-plan completion attention.
    const summary = await getHouseholdSummary(ctx.db, {
      householdId: ctx.householdId,
      month: '2026-01',
      nowMs: Date.parse(ctx.now),
    })
    expect(summary.completeness.goalDepositIncompleteCount).toBe(0)
  })

  test('AC-18: deposit plan partial progress, rate 75% and backing shortfall are reported', async () => {
    ctx = await createTestContext()
    const savings = await seedAccount(1_000_000, 'Tabungan')
    const period = await createPeriod(ctx.db, { householdId: ctx.householdId, month: '2026-01' })
    const goal = await insertGoal(ctx.db, {
      householdId: ctx.householdId,
      name: 'Dana Darurat',
      targetAmount: 2_000_000,
    })
    await createBudgetItem(ctx.db, {
      householdId: ctx.householdId,
      periodId: period,
      name: 'Setoran Dana Darurat',
      kind: 'goal_deposit',
      plannedAmount: 2_000_000,
      mode: null,
      goalId: goal,
    })
    const allocation = await allocateToGoal(ctx.db, {
      ...op('alloc'),
      goalId: goal,
      accountId: savings,
      amount: 750_000,
    })

    const workspace = await getGoalsWorkspace(ctx.db, {
      householdId: ctx.householdId,
      month: '2026-01',
      nowMs: Date.parse(ctx.now),
    })
    const goalView = workspace.goals.find((candidate) => candidate.id === goal)
    expect(goalView?.depositPlan.status).toBe('partial')
    expect(goalView?.depositPlan.plannedAmount).toBe(2_000_000)
    expect(goalView?.depositPlan.actualAllocatedAmount).toBe(750_000)
    expect(goalView?.depositPlan.remainingPlanned).toBe(1_250_000)
    expect(goalView?.allocatedAmount).toBe(750_000)
    expect(goalView?.progressPercent).toBe(38)
    expect(workspace.shortfalls).toHaveLength(0)

    // Spending from the account drops the balance below its active allocations
    // (pocket isolation prevents direct spending; simulate a bank correction
    // via a reconcile-to-lower value on a second account with a second goal).
    const other = await seedAccount(500_000, 'Rekening Kedua')
    const goalTwo = await insertGoal(ctx.db, {
      householdId: ctx.householdId,
      name: 'Motor',
      targetAmount: 3_000_000,
    })
    await allocateToGoal(ctx.db, {
      ...op('alloc-two'),
      goalId: goalTwo,
      accountId: other,
      amount: 500_000,
    })
    // Lower balance through reconciliation (simulating real-world difference).
    await reconcileAccount(ctx.db, {
      ...op('lower'),
      accountId: other,
      actualBalance: 200_000,
      occurredOn: '2026-01-25',
      correctionType: 'adjustment',
    })
    const afterDrop = await getGoalsWorkspace(ctx.db, {
      householdId: ctx.householdId,
      month: '2026-01',
      nowMs: Date.parse(ctx.now),
    })
    expect(afterDrop.shortfalls).toHaveLength(1)
    expect(afterDrop.shortfalls[0]?.accountId).toBe(other)
    expect(afterDrop.shortfalls[0]?.shortfall).toBe(300_000)
    const motor = afterDrop.goals.find((candidate) => candidate.id === goalTwo)
    expect(motor?.hasBackingWarning).toBe(true)
    expect(motor?.backingShortfall).toBe(300_000)

    // Use and release reduce active goal progress only.
    const used = await useGoalFunds(ctx.db, {
      ...op('use'),
      goalId: goal,
      allocationId: allocation.allocationId,
      amount: 200_000,
      baseRevision: allocation.revision,
      occurredOn: '2026-01-25',
      description: 'Beli obat',
    })
    expect(used.allocationRemainingAmount).toBe(550_000)
    const afterUse = await getGoalsWorkspace(ctx.db, {
      householdId: ctx.householdId,
      month: '2026-01',
      nowMs: Date.parse(ctx.now),
    })
    const goalAfterUse = afterUse.goals.find((candidate) => candidate.id === goal)
    expect(goalAfterUse?.allocatedAmount).toBe(550_000)
    expect(goalAfterUse?.withdrawnAmount).toBe(200_000)

    const release = await releaseGoalAllocation(ctx.db, {
      ...op('release'),
      allocationId: allocation.allocationId,
      amount: 100_000,
      baseRevision: used.allocationRevision,
    })
    expect(release.remainingAmount).toBe(450_000)
    const db = createDb(ctx.db)
    const allocations = await listGoalAllocations(db, ctx.householdId, { goalId: goal })
    expect(allocations).toHaveLength(1)
    expect(allocations[0]?.amount).toBe(450_000)
  })
})

// ---------------------------------------------------------------------------
// AC-19..AC-21: manual assets/liabilities, valuation history, net worth
// ---------------------------------------------------------------------------

describe('manual wealth and net worth (FR-07, AC-19..AC-21)', () => {
  test('AC-19: manual asset, valuation history, purchase, and net worth exclude goal earmarks', async () => {
    ctx = await createTestContext()
    const accountId = await seedAccount(5_000_000, 'Tabungan')
    const manual = await createManualAsset(ctx.db, {
      ...op('manual-asset'),
      name: 'Motor',
      category: 'Kendaraan',
      ownerUserId: ctx.userAId,
      currentValue: 8_000_000,
      valuedOn: '2026-01-10',
    })
    expect(manual.currentValue).toBe(8_000_000)
    expect(await countRows(ctx.db, 'financial_events')).toBe(0)
    expect(await countRows(ctx.db, 'asset_valuations', 'asset_id = ?', [manual.assetId])).toBe(1)

    const revalued = await recordAssetValuation(ctx.db, {
      ...op('valuation'),
      assetId: manual.assetId,
      value: 8_500_000,
      valuedOn: '2026-01-20',
      note: 'Harga pasar naik',
    })
    expect(revalued.value).toBe(8_500_000)

    const purchased = await purchaseAsset(ctx.db, {
      ...op('purchase'),
      accountId,
      name: 'Laptop',
      category: 'Elektronik',
      amount: 2_000_000,
      occurredOn: '2026-01-15',
      ownerUserId: ctx.userAId,
    })
    expect(purchased.assetValueAfter).toBe(2_000_000)
    expect(purchased.amount).toBe(2_000_000)
    expect(await balanceOf(ctx.db, accountId)).toBe(3_000_000)

    // Goal allocation on the account does not change net worth.
    const goalId = await insertGoal(ctx.db, {
      householdId: ctx.householdId,
      name: 'Dana Darurat',
      targetAmount: 3_000_000,
    })
    await allocateToGoal(ctx.db, {
      ...op('alloc'),
      goalId,
      accountId,
      amount: 1_500_000,
    })

    const workspace = await getAccountsWorkspace(ctx.db, {
      householdId: ctx.householdId,
      nowMs: Date.parse(ctx.now),
    })
    expect(workspace.netWorth.totalAssets).toBe(3_000_000 + 8_500_000 + 2_000_000)
    expect(workspace.netWorth.liabilitiesTotal).toBe(0)
    expect(workspace.netWorth.netWorth).toBe(13_500_000)
    expect(workspace.netWorth.completeness.complete).toBe(true)
    expect(workspace.assets).toHaveLength(2)
    const motor = workspace.assets.find((asset) => asset.id === manual.assetId)
    expect(motor?.valuations).toHaveLength(2)
    expect(motor?.currentValue).toBe(8_500_000)
  })

  test('AC-20/AC-21: manual liability snapshot, borrow, and principal + separate fee payment', async () => {
    ctx = await createTestContext()
    const accountId = await seedAccount(500_000, 'Rekening Utama')
    const periodId = await createPeriod(ctx.db, { householdId: ctx.householdId, month: '2026-01' })
    const feeItem = await createBudgetItem(ctx.db, {
      householdId: ctx.householdId,
      periodId,
      name: 'Bunga Bank',
      kind: 'expense',
      plannedAmount: 100_000,
      mode: 'detail',
    })

    const manual = await createManualLiability(ctx.db, {
      ...op('manual-liability'),
      name: 'Kartu Kredit',
      outstandingBalance: 1_000_000,
      valuedOn: '2026-01-05',
      note: 'Tagihan awal',
    })
    expect(manual.outstandingBalance).toBe(1_000_000)

    const snapshot = await createLiabilitySnapshot(ctx.db, {
      ...op('snapshot'),
      liabilityId: manual.liabilityId,
      balance: 750_000,
      valuedOn: '2026-01-20',
      note: 'Koreksi tagihan',
    })
    expect(snapshot.previousBalance).toBe(1_000_000)
    expect(snapshot.balanceChange).toBe(-250_000)

    const borrowed = await borrowLiability(ctx.db, {
      ...op('borrow'),
      accountId,
      name: 'Pinjaman Koperasi',
      amount: 5_000_000,
      occurredOn: '2026-01-10',
    })
    expect(borrowed.liabilityBalanceAfter).toBe(5_000_000)
    expect(await balanceOf(ctx.db, accountId)).toBe(5_500_000)

    const paid = await payLiability(ctx.db, {
      ...op('pay'),
      liabilityId: borrowed.liabilityId,
      accountId,
      principalAmount: 1_000_000,
      feeAmount: 50_000,
      occurredOn: '2026-01-25',
      budgetItemId: feeItem,
      description: 'Angsuran pertama',
    })
    expect(paid.principalAmount).toBe(1_000_000)
    expect(paid.feeAmount).toBe(50_000)
    expect(paid.liabilityBalanceAfter).toBe(4_000_000)
    expect(await balanceOf(ctx.db, accountId)).toBe(4_450_000)
    expect(await countRows(ctx.db, 'financial_events', 'kind = ?', ['expense'])).toBe(1)

    const workspace = await getAccountsWorkspace(ctx.db, {
      householdId: ctx.householdId,
      nowMs: Date.parse(ctx.now),
    })
    expect(workspace.netWorth.liabilitiesTotal).toBe(750_000 + 4_000_000)
    expect(workspace.netWorth.netWorth).toBe(4_450_000 - 4_750_000)
    expect(workspace.liabilities).toHaveLength(2)
    const updatedManual = workspace.liabilities.find((liability) => liability.id === manual.liabilityId)
    expect(updatedManual?.currentBalance).toBe(750_000)
    expect(updatedManual?.snapshots).toHaveLength(2)
  })
})

// ---------------------------------------------------------------------------
// AC-18 + FR-08: household summary completeness, attention, separation
// ---------------------------------------------------------------------------

describe('household summary aggregate (FR-08)', () => {
  test('completeness banner lists unreported, unchecked, and partial goal deposits before totals', async () => {
    ctx = await createTestContext()
    const accountId = await insertAccount(ctx.db, {
      householdId: ctx.householdId,
      name: 'Belum Dicek',
      type: 'bank',
      openingBalance: 5_000_000,
    })
    const period = await createPeriod(ctx.db, { householdId: ctx.householdId, month: '2026-01' })
    await createBudgetItem(ctx.db, {
      householdId: ctx.householdId,
      periodId: period,
      name: 'Belanja Bulanan',
      kind: 'expense',
      plannedAmount: 2_000_000,
      mode: 'summary_total',
    })
    const goal = await insertGoal(ctx.db, {
      householdId: ctx.householdId,
      name: 'Dana Darurat',
      targetAmount: 2_000_000,
    })
    await createBudgetItem(ctx.db, {
      householdId: ctx.householdId,
      periodId: period,
      name: 'Setoran Dana Darurat',
      kind: 'goal_deposit',
      plannedAmount: 2_000_000,
      mode: null,
      goalId: goal,
    })
    await allocateToGoal(ctx.db, {
      ...op('alloc'),
      goalId: goal,
      accountId,
      amount: 750_000,
    })

    const summary = await getHouseholdSummary(ctx.db, {
      householdId: ctx.householdId,
      month: '2026-01',
      nowMs: Date.parse(ctx.now),
    })
    expect(summary.month).toBe('2026-01')
    expect(summary.completeness.complete).toBe(false)
    expect(summary.completeness.periodComplete).toBe(false)
    expect(summary.completeness.accountsComplete).toBe(false)
    expect(summary.completeness.goalsComplete).toBe(false)
    expect(summary.completeness.unreportedCount).toBe(1)
    expect(summary.completeness.uncheckedAccountCount).toBe(1)
    expect(summary.completeness.goalDepositIncompleteCount).toBe(1)
    expect(summary.completeness.messages.join(' ')).toContain('1 pos belum dilaporkan')
    expect(summary.completeness.messages.join(' ')).toContain('1 rekening belum diperiksa')
    expect(summary.completeness.messages.join(' ')).toContain('1 rencana setoran tujuan belum selesai')

    const kinds = new Set(summary.attention.map((item) => item.kind))
    expect(kinds.has('unreported')).toBe(true)
    expect(kinds.has('account_unchecked')).toBe(true)
    expect(kinds.has('goal_deposit_partial')).toBe(true)

    expect(summary.goalCards).toHaveLength(1)
    expect(summary.goalCards[0]?.depositPlan.status).toBe('partial')
    expect(summary.goalPlanTotals.partialCount).toBe(1)
    expect(summary.goalPlanTotals.plannedAmount).toBe(2_000_000)
    expect(summary.goalPlanTotals.actualAllocatedAmount).toBe(750_000)

    // Consumption and goal deposit stay separated.
    expect(summary.separation.consumptionPlan).toBe(2_000_000)
    expect(summary.separation.goalDepositPlan).toBe(2_000_000)
    expect(summary.separation.goalDepositActual).toBe(750_000)

    // Goal earmarks never add to net worth.
    expect(summary.netWorth.netWorth).toBe(5_000_000)
  })

  test('marks summary complete when reports are fresh, checks recent, and deposits met', async () => {
    ctx = await createTestContext()
    const accountId = await seedAccount(5_000_000, 'Bank Lengkap')
    const period = await createPeriod(ctx.db, { householdId: ctx.householdId, month: '2026-01' })
    const itemId = await createBudgetItem(ctx.db, {
      householdId: ctx.householdId,
      periodId: period,
      name: 'Belanja Bulanan',
      kind: 'expense',
      plannedAmount: 2_000_000,
      mode: 'summary_total',
    })
    const goal = await insertGoal(ctx.db, {
      householdId: ctx.householdId,
      name: 'Dana Darurat',
      targetAmount: 2_000_000,
    })
    await createBudgetItem(ctx.db, {
      householdId: ctx.householdId,
      periodId: period,
      name: 'Setoran Dana Darurat',
      kind: 'goal_deposit',
      plannedAmount: 1_000_000,
      mode: null,
      goalId: goal,
    })
    await allocateToGoal(ctx.db, {
      ...op('alloc'),
      goalId: goal,
      accountId,
      amount: 1_000_000,
    })
    // Mark a fresh summary total report so the workspace treats it as reported.
    await ctx.db
      .prepare(
        `INSERT INTO summary_reports (id, household_id, period_id, item_id, method, reported_total,
           reported_remaining, condition_date, note, status, computed_realization, applied_account_delta,
           base_report_id, revision, created_by, created_at, superseded_at)
         VALUES (?, ?, ?, ?, 'total', 0, NULL, '2026-01-24', NULL, 'active', 0, 0, NULL, 1, ?, ?, NULL)`,
      )
      .bind(crypto.randomUUID(), ctx.householdId, period, itemId, ctx.userAId, ctx.now)
      .run()
    await ctx.db
      .prepare('UPDATE budget_items SET report_revision = 1 WHERE id = ?')
      .bind(itemId)
      .run()

    const summary = await getHouseholdSummary(ctx.db, {
      householdId: ctx.householdId,
      month: '2026-01',
      nowMs: Date.parse(ctx.now),
    })
    expect(summary.completeness.unreportedCount).toBe(0)
    expect(summary.completeness.staleCount).toBe(0)
    expect(summary.completeness.needsReviewCount).toBe(0)
    expect(summary.completeness.uncheckedAccountCount).toBe(0)
    expect(summary.completeness.goalDepositIncompleteCount).toBe(0)
    expect(summary.completeness.periodComplete).toBe(true)
    expect(summary.completeness.accountsComplete).toBe(true)
    expect(summary.completeness.goalsComplete).toBe(true)
    expect(summary.completeness.complete).toBe(true)
    expect(summary.attention).toHaveLength(0)
  })
})
