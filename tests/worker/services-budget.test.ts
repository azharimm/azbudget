import { afterEach, describe, expect, test } from 'bun:test'
import { AppError } from '@/shared/errors'
import {
  closeBudgetPeriod,
  createBudgetItem,
  createBudgetPeriod,
  createFundingRecord,
  createTransfer,
  deleteBudgetItem,
  deleteFinancialEvent,
  getBudgetWorkspace,
  getHistory,
  previewSummaryReport,
  recordAccountAdjustment,
  recordDetailEvent,
  reopenBudgetPeriod,
  reviseBudgetItem,
  saveMonthlyReview,
  saveSummaryReport,
  updateBudgetItem,
  updateFinancialEvent,
} from '@/server/services'
import {
  balanceOf,
  countRows,
  createAccount,
  createGoal,
  createPeriod,
  createTestContext,
  type TestContext,
} from '../fixtures'

let ctx: TestContext

afterEach(() => {
  ctx?.close()
})

function context() {
  return {
    householdId: ctx.householdId,
    actorUserId: ctx.userAId,
    today: ctx.today,
    now: ctx.now,
  }
}

function withOp<const T extends Record<string, unknown>>(
  name: string,
  extra: T,
): ReturnType<typeof context> & { operationId: string } & T
function withOp(name: string): ReturnType<typeof context> & { operationId: string }
function withOp(name: string, extra: Record<string, unknown> = {}) {
  return {
    ...context(),
    operationId: `op-${name}-${crypto.randomUUID()}`,
    ...extra,
  }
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

async function seedMonthWithAccounts() {
  ctx = await createTestContext()
  const bank = await createAccount(ctx.db, {
    householdId: ctx.householdId,
    name: 'Bank Nusantara',
    type: 'bank',
    openingBalance: 12_500_000,
  })
  const wallet = await createAccount(ctx.db, {
    householdId: ctx.householdId,
    name: 'Dompet Digital',
    type: 'ewallet',
    openingBalance: 1_100_000,
  })
  const pocket = await createAccount(ctx.db, {
    householdId: ctx.householdId,
    name: 'Kantong Harian',
    type: 'pocket',
    openingBalance: 0,
  })
  const periodId = await createPeriod(ctx.db, {
    householdId: ctx.householdId,
    month: '2026-01',
  })
  return { bank, wallet, pocket, periodId }
}

describe('budget periods, items, revisions and copy', () => {
  test('creates items, revises with a before/after chain, and copies only plan structure', async () => {
    const { bank, pocket, periodId } = await seedMonthWithAccounts()
    const goalId = await createGoal(ctx.db, {
      householdId: ctx.householdId,
      name: 'Dana Rumah',
      targetAmount: 25_000_000,
    })

    const transport = await createBudgetItem(
      ctx.db,
      withOp('item-transport', {
        periodId,
        name: 'Transportasi',
        kind: 'expense',
        plannedAmount: 500_000,
        mode: 'detail',
        ownerUserId: ctx.userAId,
      }),
    )
    const pocketItem = await createBudgetItem(
      ctx.db,
      withOp('item-pocket', {
        periodId,
        name: 'Uang Pegangan Harian',
        kind: 'allowance',
        plannedAmount: 1_500_000,
        mode: 'summary_pocket',
        pocketAccountId: pocket,
      }),
    )
    await createBudgetItem(
      ctx.db,
      withOp('item-goal', {
        periodId,
        name: 'Setoran Dana Rumah',
        kind: 'goal_deposit',
        plannedAmount: 2_000_000,
        goalId,
      }),
    )

    // Pocket account cannot be linked to a second item in the same period.
    await expectAppError(
      createBudgetItem(
        ctx.db,
        withOp('item-pocket-dup', {
          periodId,
          name: 'Kantong Lain',
          kind: 'allowance',
          plannedAmount: 100_000,
          mode: 'summary_pocket',
          pocketAccountId: pocket,
        }),
      ),
      'MODE_LOCKED',
    )

    // Goal deposit shape errors are validation errors with Indonesian issue text.
    const shapeError = await expectAppError(
      createBudgetItem(
        ctx.db,
        withOp('item-bad-goal', {
          periodId,
          name: 'Salah',
          kind: 'goal_deposit',
          plannedAmount: 100_000,
        }),
      ),
      'VALIDATION_ERROR',
    )
    expect(JSON.stringify(shapeError.details)).toContain('tujuan')

    // Revise transport: 500k -> 600k.
    const revised = await reviseBudgetItem(
      ctx.db,
      withOp('revise-transport', {
        itemId: transport.itemId,
        baseRevision: 1,
        amount: 600_000,
        reason: 'Naik karena bensin',
      }),
    )
    expect(revised.currentBudget).toBe(600_000)
    expect(revised.revision).toBe(2)

    // Stale revision conflicts instead of overwriting.
    await expectAppError(
      reviseBudgetItem(
        ctx.db,
        withOp('revise-stale', {
          itemId: transport.itemId,
          baseRevision: 1,
          amount: 700_000,
        }),
      ),
      'CONFLICT',
    )

    // Funding a pocket item does not change its plan.
    const funding = await createFundingRecord(
      ctx.db,
      withOp('fund-pocket', {
        itemId: pocketItem.itemId,
        amount: 1_500_000,
        sourceType: 'account_transfer',
        sourceAccountId: bank,
        occurredOn: '2026-01-05',
      }),
    )
    expect(funding.revisedTo).toBeNull()
    expect(await balanceOf(ctx.db, bank)).toBe(11_000_000)
    expect(await balanceOf(ctx.db, pocket)).toBe(1_500_000)

    const workspace = await getBudgetWorkspace(ctx.db, {
      householdId: ctx.householdId,
      month: '2026-01',
      nowMs: Date.parse(ctx.now),
    })
    const transportView = workspace.items.find((item) => item.id === transport.itemId)!
    expect(transportView.plannedAmount).toBe(500_000)
    expect(transportView.currentBudget).toBe(600_000)
    expect(transportView.revisionsTotal).toBe(100_000)
    expect(transportView.revisions).toHaveLength(1)
    expect(transportView.revisions[0]!.beforeAmount).toBe(500_000)
    expect(transportView.revisions[0]!.afterAmount).toBe(600_000)
    expect(transportView.revisions[0]!.reason).toBe('Naik karena bensin')

    const pocketView = workspace.items.find((item) => item.id === pocketItem.itemId)!
    expect(pocketView.currentBudget).toBe(1_500_000)
    expect(pocketView.fundedAmount).toBe(1_500_000)
    expect(pocketView.fundingGap).toBe(0)
    expect(pocketView.fundingRecords).toHaveLength(1)
    expect(pocketView.fundingRecords[0]!.sourceEventId).toBe(funding.sourceEventId)
    expect(pocketView.realization).toBeNull()
    expect(pocketView.unreported).toBe(true)

    // Total plan 600k + 1.5m + 2m = 4.1m exceeds recorded income (0).
    expect(workspace.totals.totalPlan).toBe(4_100_000)
    expect(workspace.totals.consumptionPlan).toBe(2_100_000)
    expect(workspace.totals.goalDepositPlan).toBe(2_000_000)
    expect(workspace.totals.exceedsPlannedIncome).toBe(true)
    expect(workspace.warnings.some((warning) => warning.code === 'UNBALANCED_PLAN')).toBe(true)
    expect(workspace.totals.complete).toBe(false)

    // Copy to February copies structure and current plan only (no funding/reports).
    const copied = await createBudgetPeriod(
      ctx.db,
      withOp('period-feb', { month: '2026-02', copyFromMonth: '2026-01' }),
    )
    expect(copied.copiedItemCount).toBe(3)
    const febWorkspace = await getBudgetWorkspace(ctx.db, {
      householdId: ctx.householdId,
      month: '2026-02',
      nowMs: Date.parse(ctx.now),
    })
    expect(febWorkspace.period?.month).toBe('2026-02')
    const copiedTransport = febWorkspace.items.find((item) => item.name === 'Transportasi')!
    expect(copiedTransport.plannedAmount).toBe(600_000)
    expect(copiedTransport.currentBudget).toBe(600_000)
    expect(copiedTransport.revisions).toHaveLength(0)
    expect(copiedTransport.fundingRecords).toHaveLength(0)
    expect(copiedTransport.reports).toHaveLength(0)
    const copiedPocket = febWorkspace.items.find((item) => item.name === 'Uang Pegangan Harian')!
    expect(copiedPocket.mode).toBe('summary_pocket')
    expect(copiedPocket.pocketAccountId).toBe(pocket)
    expect(copiedPocket.fundingRecords).toHaveLength(0)
    expect(copiedPocket.realization).toBeNull()

    // Duplicate month creation is a conflict; duplicate operation replays cleanly.
    await expectAppError(
      createBudgetPeriod(ctx.db, withOp('period-feb-dup', { month: '2026-02' })),
      'CONFLICT',
    )

    // Deleting a referenced item is blocked.
    const deleteError = await expectAppError(
      deleteBudgetItem(
        ctx.db,
        withOp('delete-pocket', { itemId: pocketItem.itemId, baseRevision: 1 }),
      ),
      'VALIDATION_ERROR',
    )
    expect(JSON.stringify(deleteError.details)).toContain('tidak bisa dihapus')
  })

  test('update item metadata, lock mode after records exist, and delete unreferenced items', async () => {
    const { wallet, periodId } = await seedMonthWithAccounts()
    const item = await createBudgetItem(
      ctx.db,
      withOp('item-detail', {
        periodId,
        name: 'Transportasi',
        kind: 'expense',
        plannedAmount: 500_000,
        mode: 'detail',
      }),
    )
    const updated = await updateBudgetItem(
      ctx.db,
      withOp('update-item', {
        itemId: item.itemId,
        baseRevision: 1,
        name: 'Transportasi Harian',
        ownerUserId: ctx.userBId,
        note: 'Bensin & parkir',
      }),
    )
    expect(updated.revision).toBe(2)

    // Create an expense so mode becomes locked.
    await recordDetailEvent(ctx.db, withOp('detail', {
      kind: 'expense',
      accountId: wallet,
      amount: 100_000,
      occurredOn: '2026-01-10',
      budgetItemId: item.itemId,
      description: 'Bensin',
    }))

    await expectAppError(
      updateBudgetItem(
        ctx.db,
        withOp('update-mode-locked', {
          itemId: item.itemId,
          baseRevision: 2,
          mode: 'summary_total',
        }),
      ),
      'MODE_LOCKED',
    )
    const deleteError = await expectAppError(
      deleteBudgetItem(ctx.db, withOp('delete-referenced', { itemId: item.itemId, baseRevision: 2 })),
      'VALIDATION_ERROR',
    )
    expect(deleteError.code).toBe('VALIDATION_ERROR')

    const unused = await createBudgetItem(
      ctx.db,
      withOp('item-unused', {
        periodId,
        name: 'Pos Kosong',
        kind: 'expense',
        plannedAmount: 50_000,
        mode: 'detail',
      }),
    )
    const deleted = await deleteBudgetItem(
      ctx.db,
      withOp('delete-unused', { itemId: unused.itemId, baseRevision: 1 }),
    )
    expect(deleted.deleted).toBe(true)
    const remaining = await countRows(ctx.db, 'budget_items', 'id = ?', [unused.itemId])
    expect(remaining).toBe(0)
  })
})

describe('funding never mutates budget unless an explicit revision is chosen', () => {
  test('account transfer, new income, external funds, explicit revision and idempotency', async () => {
    const { bank, pocket, periodId } = await seedMonthWithAccounts()
    const item = await createBudgetItem(
      ctx.db,
      withOp('item-pocket', {
        periodId,
        name: 'Uang Pegangan Harian',
        kind: 'allowance',
        plannedAmount: 1_500_000,
        mode: 'summary_pocket',
        pocketAccountId: pocket,
      }),
    )
    // Recorded income for the month (also used by workspace income totals).
    await recordDetailEvent(ctx.db, withOp('income', {
      kind: 'income',
      accountId: bank,
      amount: 8_500_000,
      occurredOn: '2026-01-01',
      description: 'Gaji',
    }))

    const transferFunding = await createFundingRecord(
      ctx.db,
      withOp('fund-transfer', {
        itemId: item.itemId,
        amount: 1_500_000,
        sourceType: 'account_transfer',
        sourceAccountId: bank,
        occurredOn: '2026-01-05',
      }),
    )
    expect(transferFunding.sourceEventId).not.toBeNull()
    expect(transferFunding.eventStatus).toBe('posted')
    expect(transferFunding.revisedTo).toBeNull()
    expect(await balanceOf(ctx.db, bank)).toBe(19_500_000)
    expect(await balanceOf(ctx.db, pocket)).toBe(1_500_000)

    const incomeFunding = await createFundingRecord(
      ctx.db,
      withOp('fund-income', {
        itemId: item.itemId,
        amount: 200_000,
        sourceType: 'new_income',
        occurredOn: '2026-01-06',
        note: 'Tambahan dari hadiah',
      }),
    )
    expect(incomeFunding.sourceAccountId).toBe(pocket)
    expect(await balanceOf(ctx.db, pocket)).toBe(1_700_000)
    expect(incomeFunding.revisedTo).toBeNull()

    const externalFunding = await createFundingRecord(
      ctx.db,
      withOp('fund-external', {
        itemId: item.itemId,
        amount: 50_000,
        sourceType: 'external_unreconciled',
        occurredOn: '2026-01-07',
        note: 'Uang tunai di luar rekening',
      }),
    )
    expect(externalFunding.sourceAccountId).toBeNull()
    expect(externalFunding.sourceEventId).toBeNull()
    expect(externalFunding.eventStatus).toBeNull()

    // Duplicate submit with the same operation id returns the same record.
    const duplicateOp = withOp('fund-external-dup', {
      itemId: item.itemId,
      amount: 10_000,
      sourceType: 'external_unreconciled',
      occurredOn: '2026-01-08',
    })
    const first = await createFundingRecord(ctx.db, duplicateOp)
    const replay = await createFundingRecord(ctx.db, duplicateOp)
    expect(replay.fundingId).toBe(first.fundingId)
    expect(await countRows(ctx.db, 'funding_records', 'id = ?', [first.fundingId])).toBe(1)

    // Explicit revision with funding: 1.5m -> 1.7m.
    const revisedFunding = await createFundingRecord(
      ctx.db,
      withOp('fund-revise', {
        itemId: item.itemId,
        amount: 200_000,
        sourceType: 'new_income',
        occurredOn: '2026-01-09',
        alsoRevise: true,
        baseRevision: 1,
      }),
    )
    expect(revisedFunding.revisedTo).toBe(1_700_000)
    expect(revisedFunding.itemRevision).toBe(2)
    expect(await balanceOf(ctx.db, pocket)).toBe(1_900_000)

    const workspace = await getBudgetWorkspace(ctx.db, {
      householdId: ctx.householdId,
      month: '2026-01',
      nowMs: Date.parse(ctx.now),
    })
    const view = workspace.items[0]!
    expect(view.plannedAmount).toBe(1_500_000)
    expect(view.currentBudget).toBe(1_700_000)
    expect(view.revisionsTotal).toBe(200_000)
    expect(view.revisions).toHaveLength(1)
    expect(view.fundedAmount).toBe(1_500_000 + 200_000 + 50_000 + 10_000 + 200_000)
    expect(view.fundingRecords).toHaveLength(5)
    expect(view.fundingRecords.some((record) => record.unreconciled)).toBe(true)
    // Recorded income includes salary 8.5m + two new income fundings 400k.
    expect(workspace.totals.recordedIncome).toBe(8_900_000)
    expect(workspace.totals.exceedsPlannedIncome).toBe(false)

    // External funding cannot reference an account; transfer needs a source.
    await expectAppError(
      createFundingRecord(
        ctx.db,
        withOp('fund-bad-external', {
          itemId: item.itemId,
          amount: 10_000,
          sourceType: 'external_unreconciled',
          sourceAccountId: bank,
          occurredOn: '2026-01-10',
        }),
      ),
      'VALIDATION_ERROR',
    )
    await expectAppError(
      createFundingRecord(
        ctx.db,
        withOp('fund-bad-transfer', {
          itemId: item.itemId,
          amount: 10_000,
          sourceType: 'account_transfer',
          occurredOn: '2026-01-10',
        }),
      ),
      'VALIDATION_ERROR',
    )
  })

  test('funding date must stay inside the budget period month', async () => {
    const { bank, pocket, periodId } = await seedMonthWithAccounts()
    const item = await createBudgetItem(
      ctx.db,
      withOp('item-pocket', {
        periodId,
        name: 'Kantong',
        kind: 'allowance',
        plannedAmount: 500_000,
        mode: 'summary_pocket',
        pocketAccountId: pocket,
      }),
    )
    const error = await expectAppError(
      createFundingRecord(
        ctx.db,
        withOp('fund-wrong-month', {
          itemId: item.itemId,
          amount: 100_000,
          sourceType: 'account_transfer',
          sourceAccountId: bank,
          occurredOn: '2026-02-01',
        }),
      ),
      'VALIDATION_ERROR',
    )
    expect(JSON.stringify(error.details)).toContain('bulan periode')
  })
})

describe('summary reports: preview, versions, staleness, negative block and mode lock', () => {
  test('cumulative total reports replace each other (never summed) and replay idempotently', async () => {
    const { periodId } = await seedMonthWithAccounts()
    const item = await createBudgetItem(
      ctx.db,
      withOp('item-total', {
        periodId,
        name: 'Belanja Dapur',
        kind: 'expense',
        plannedAmount: 1_500_000,
        mode: 'summary_total',
      }),
    )
    const preview1 = await previewSummaryReport(
      ctx.db,
      {
        itemId: item.itemId,
        method: 'total',
        reportedTotal: 600_000,
        conditionDate: '2026-01-18',
      },
      { householdId: ctx.householdId, today: ctx.today },
    )
    expect(preview1.computedRealization).toBe(600_000)
    expect(preview1.previousRealization).toBeNull()
    expect(preview1.varianceToPlan).toBe(900_000)
    expect(preview1.overPlan).toBe(false)

    const saveOp = withOp('save-total-1', {
      itemId: item.itemId,
      method: 'total',
      reportedTotal: 600_000,
      conditionDate: '2026-01-18',
      baseRevision: 0,
    })
    const saved1 = await saveSummaryReport(ctx.db, saveOp)
    expect(saved1.computedRealization).toBe(600_000)
    expect(saved1.reportRevision).toBe(1)
    const replay = await saveSummaryReport(ctx.db, saveOp)
    expect(replay.reportId).toBe(saved1.reportId)
    expect(await countRows(ctx.db, 'summary_reports', 'item_id = ?', [item.itemId])).toBe(1)

    // Stale base revision conflicts with the server's current report state.
    const conflict = await expectAppError(
      saveSummaryReport(
        ctx.db,
        withOp('save-stale', {
          itemId: item.itemId,
          method: 'total',
          reportedTotal: 700_000,
          conditionDate: '2026-01-19',
          baseRevision: 0,
        }),
      ),
      'CONFLICT',
    )
    expect(JSON.stringify(conflict.details)).toContain('reportRevision')

    const preview2 = await previewSummaryReport(
      ctx.db,
      {
        itemId: item.itemId,
        method: 'total',
        reportedTotal: 850_000,
        conditionDate: '2026-01-25',
      },
      { householdId: ctx.householdId, today: ctx.today },
    )
    expect(preview2.computedRealization).toBe(850_000)
    expect(preview2.previousRealization).toBe(600_000)
    expect(preview2.deltaFromPrevious).toBe(250_000)
    expect(preview2.varianceToPlan).toBe(650_000)

    const saved2 = await saveSummaryReport(
      ctx.db,
      withOp('save-total-2', {
        itemId: item.itemId,
        method: 'total',
        reportedTotal: 850_000,
        conditionDate: '2026-01-25',
        baseRevision: 1,
      }),
    )
    expect(saved2.computedRealization).toBe(850_000)
    expect(saved2.reportRevision).toBe(2)

    const workspace = await getBudgetWorkspace(ctx.db, {
      householdId: ctx.householdId,
      month: '2026-01',
      nowMs: Date.parse('2026-01-27T10:00:00.000Z'),
    })
    const view = workspace.items[0]!
    expect(view.realization).toBe(850_000)
    expect(view.reports).toHaveLength(2)
    expect(view.reports.filter((report) => report.isCurrent)).toHaveLength(1)
    expect(view.reportConditionDate).toBe('2026-01-25')
    expect(view.stale).toBe(false)
    expect(workspace.totals.reportedConsumptionRealization).toBe(850_000)

    // Report condition date cannot move backwards or be in the future.
    await expectAppError(
      previewSummaryReport(
        ctx.db,
        {
          itemId: item.itemId,
          method: 'total',
          reportedTotal: 900_000,
          conditionDate: '2026-01-20',
        },
        { householdId: ctx.householdId, today: ctx.today },
      ),
      'VALIDATION_ERROR',
    )
    await expectAppError(
      previewSummaryReport(
        ctx.db,
        {
          itemId: item.itemId,
          method: 'total',
          reportedTotal: 900_000,
          conditionDate: '2026-02-01',
        },
        { householdId: ctx.householdId, today: ctx.today },
      ),
      'VALIDATION_ERROR',
    )

    // Staleness is based on input time: > 7 days marks "Perlu diperbarui".
    const staleWorkspace = await getBudgetWorkspace(ctx.db, {
      householdId: ctx.householdId,
      month: '2026-01',
      nowMs: Date.parse('2026-02-10T10:00:00.000Z'),
    })
    expect(staleWorkspace.items[0]!.stale).toBe(true)
    expect(staleWorkspace.totals.staleCount).toBe(1)
    expect(staleWorkspace.totals.complete).toBe(false)
  })

  test('pocket inference preview matches save, blocks negative realization, and adjusts balance once', async () => {
    const { bank, pocket, periodId } = await seedMonthWithAccounts()
    const item = await createBudgetItem(
      ctx.db,
      withOp('item-pocket', {
        periodId,
        name: 'Uang Pegangan Harian',
        kind: 'allowance',
        plannedAmount: 1_500_000,
        mode: 'summary_pocket',
        pocketAccountId: pocket,
      }),
    )
    await createFundingRecord(
      ctx.db,
      withOp('fund-1', {
        itemId: item.itemId,
        amount: 1_500_000,
        sourceType: 'account_transfer',
        sourceAccountId: bank,
        occurredOn: '2026-01-02',
      }),
    )
    await createFundingRecord(
      ctx.db,
      withOp('fund-2', {
        itemId: item.itemId,
        amount: 200_000,
        sourceType: 'new_income',
        occurredOn: '2026-01-03',
      }),
    )

    const preview = await previewSummaryReport(
      ctx.db,
      {
        itemId: item.itemId,
        method: 'pocket',
        reportedRemaining: 100_000,
        conditionDate: '2026-01-25',
      },
      { householdId: ctx.householdId, today: ctx.today },
    )
    expect(preview.openingBalance).toBe(0)
    expect(preview.totalInflows).toBe(1_700_000)
    expect(preview.totalNonSpendOutflows).toBe(0)
    expect(preview.computedRealization).toBe(1_600_000)
    expect(preview.isNegative).toBe(false)
    expect(preview.adjustmentDelta).toBe(-1_600_000)
    expect(preview.accountBalanceAfter).toBe(100_000)
    expect(preview.varianceToPlan).toBe(-100_000)
    expect(preview.overPlan).toBe(true)

    const saved = await saveSummaryReport(
      ctx.db,
      withOp('save-pocket', {
        itemId: item.itemId,
        method: 'pocket',
        reportedRemaining: 100_000,
        conditionDate: '2026-01-25',
        baseRevision: 0,
      }),
    )
    expect(saved.computedRealization).toBe(preview.computedRealization ?? Number.NaN)
    expect(saved.adjustmentDelta).toBe(preview.adjustmentDelta ?? Number.NaN)
    expect(await balanceOf(ctx.db, pocket)).toBe(100_000)

    // Negative inference is previewed honestly but never saved.
    const negativePreview = await previewSummaryReport(
      ctx.db,
      {
        itemId: item.itemId,
        method: 'pocket',
        reportedRemaining: 1_850_000,
        conditionDate: '2026-01-25',
      },
      { householdId: ctx.householdId, today: ctx.today },
    )
    expect(negativePreview.isNegative).toBe(true)
    expect(negativePreview.computedRealization).toBe(-150_000)
    expect(negativePreview.adjustmentDelta).toBeNull()
    expect(negativePreview.negativeMessage).toContain('Realisasi negatif')
    const negativeError = await expectAppError(
      saveSummaryReport(
        ctx.db,
        withOp('save-negative', {
          itemId: item.itemId,
          method: 'pocket',
          reportedRemaining: 1_850_000,
          conditionDate: '2026-01-25',
          baseRevision: 1,
        }),
      ),
      'NEGATIVE_REALIZATION',
    )
    expect(negativeError.status).toBe(422)
    expect(await balanceOf(ctx.db, pocket)).toBe(100_000)
    expect(await countRows(ctx.db, 'summary_reports', 'item_id = ?', [item.itemId])).toBe(1)

    // Revise the budget separately to 1.7m: variance vs initial stays negative.
    await reviseBudgetItem(
      ctx.db,
      withOp('revise-pocket', {
        itemId: item.itemId,
        baseRevision: 1,
        amount: 1_700_000,
        reason: 'Tambahan dana',
      }),
    )
    const workspace = await getBudgetWorkspace(ctx.db, {
      householdId: ctx.householdId,
      month: '2026-01',
      nowMs: Date.parse('2026-01-27T10:00:00.000Z'),
    })
    const view = workspace.items[0]!
    expect(view.plannedAmount).toBe(1_500_000)
    expect(view.currentBudget).toBe(1_700_000)
    expect(view.realization).toBe(1_600_000)
    expect(view.varianceToPlan).toBe(-100_000)
    expect(view.varianceToCurrent).toBe(100_000)
    expect(view.overPlan).toBe(true)
    expect(view.overCurrent).toBe(false)
    expect(workspace.warnings.some((warning) => warning.code === 'OVER_INITIAL')).toBe(true)
  })

  test('backdated pocket movement after condition date flags the current report needs_review', async () => {
    const { bank, pocket, periodId } = await seedMonthWithAccounts()
    const item = await createBudgetItem(
      ctx.db,
      withOp('item-pocket', {
        periodId,
        name: 'Kantong',
        kind: 'allowance',
        plannedAmount: 500_000,
        mode: 'summary_pocket',
        pocketAccountId: pocket,
      }),
    )
    await createFundingRecord(
      ctx.db,
      withOp('fund', {
        itemId: item.itemId,
        amount: 500_000,
        sourceType: 'account_transfer',
        sourceAccountId: bank,
        occurredOn: '2026-01-02',
      }),
    )
    await saveSummaryReport(
      ctx.db,
      withOp('save', {
        itemId: item.itemId,
        method: 'pocket',
        reportedRemaining: 200_000,
        conditionDate: '2026-01-20',
        baseRevision: 0,
      }),
    )
    // Backdated funding on Jan 10 changes the basis of the Jan 20 snapshot.
    await createFundingRecord(
      ctx.db,
      withOp('fund-backdated', {
        itemId: item.itemId,
        amount: 100_000,
        sourceType: 'account_transfer',
        sourceAccountId: bank,
        occurredOn: '2026-01-10',
      }),
    )
    const workspace = await getBudgetWorkspace(ctx.db, {
      householdId: ctx.householdId,
      month: '2026-01',
      nowMs: Date.parse('2026-01-27T10:00:00.000Z'),
    })
    const view = workspace.items[0]!
    expect(view.needsReview).toBe(true)
    expect(view.reportStatus).toBe('needs_review')
    expect(workspace.totals.needsReviewCount).toBe(1)
    expect(workspace.totals.complete).toBe(false)
  })

  test('mode locks reject cross-mode reports and detail records (AC-14)', async () => {
    const { wallet, periodId } = await seedMonthWithAccounts()
    const summaryItem = await createBudgetItem(
      ctx.db,
      withOp('item-total', {
        periodId,
        name: 'Belanja Dapur',
        kind: 'expense',
        plannedAmount: 1_500_000,
        mode: 'summary_total',
      }),
    )
    const detailItem = await createBudgetItem(
      ctx.db,
      withOp('item-detail', {
        periodId,
        name: 'Transportasi',
        kind: 'expense',
        plannedAmount: 500_000,
        mode: 'detail',
      }),
    )

    // Detail record on a summary item is blocked.
    await expectAppError(
      recordDetailEvent(ctx.db, withOp('detail-on-summary', {
        kind: 'expense',
        accountId: wallet,
        amount: 50_000,
        occurredOn: '2026-01-10',
        budgetItemId: summaryItem.itemId,
      })),
      'MODE_LOCKED',
    )

    // Summary report on a detail item is blocked, both preview and save.
    await expectAppError(
      previewSummaryReport(
        ctx.db,
        {
          itemId: detailItem.itemId,
          method: 'total',
          reportedTotal: 100_000,
          conditionDate: '2026-01-20',
        },
        { householdId: ctx.householdId, today: ctx.today },
      ),
      'MODE_LOCKED',
    )

    // Wrong method for the item's mode is blocked.
    await expectAppError(
      previewSummaryReport(
        ctx.db,
        {
          itemId: summaryItem.itemId,
          method: 'pocket',
          reportedRemaining: 100_000,
          conditionDate: '2026-01-20',
        },
        { householdId: ctx.householdId, today: ctx.today },
      ),
      'MODE_LOCKED',
    )

    // After a report exists, changing the mode is blocked.
    await saveSummaryReport(
      ctx.db,
      withOp('save-total', {
        itemId: summaryItem.itemId,
        method: 'total',
        reportedTotal: 600_000,
        conditionDate: '2026-01-18',
        baseRevision: 0,
      }),
    )
    await expectAppError(
      updateBudgetItem(
        ctx.db,
        withOp('change-mode', {
          itemId: summaryItem.itemId,
          baseRevision: 1,
          mode: 'detail',
        }),
      ),
      'MODE_LOCKED',
    )

    // Detail event on a detail item works and locks mode change too.
    await recordDetailEvent(ctx.db, withOp('detail', {
      kind: 'expense',
      accountId: wallet,
      amount: 100_000,
      occurredOn: '2026-01-12',
      budgetItemId: detailItem.itemId,
      description: 'Bensin',
    }))
    await expectAppError(
      updateBudgetItem(
        ctx.db,
        withOp('change-detail-mode', {
          itemId: detailItem.itemId,
          baseRevision: 1,
          mode: 'summary_total',
        }),
      ),
      'MODE_LOCKED',
    )
  })
})

describe('detail event edit, void, future dates, adjustments and closed-month guard', () => {
  test('edit reverses and reapplies balances atomically with audit; delete voids and restores', async () => {
    const { wallet, periodId } = await seedMonthWithAccounts()
    const item = await createBudgetItem(
      ctx.db,
      withOp('item', {
        periodId,
        name: 'Transportasi',
        kind: 'expense',
        plannedAmount: 500_000,
        mode: 'detail',
      }),
    )
    const created = await recordDetailEvent(ctx.db, withOp('expense', {
      kind: 'expense',
      accountId: wallet,
      amount: 100_000,
      occurredOn: '2026-01-10',
      budgetItemId: item.itemId,
      description: 'Bensin',
    }))
    expect(await balanceOf(ctx.db, wallet)).toBe(1_000_000)

    const updated = await updateFinancialEvent(
      ctx.db,
      withOp('edit-expense', {
        eventId: created.eventId,
        baseRevision: 1,
        amount: 150_000,
        description: 'Bensin + parkir',
      }),
    )
    expect(updated.revision).toBe(2)
    expect(updated.amount).toBe(150_000)
    expect(await balanceOf(ctx.db, wallet)).toBe(950_000)
    expect(await countRows(ctx.db, 'audit_events', 'entity_id = ? AND action = ?', [created.eventId, 'financial_event.update'])).toBe(1)
    expect(await countRows(ctx.db, 'change_log', 'entity_id = ? AND revision = 2', [created.eventId])).toBe(1)

    // Stale revision conflicts with the server snapshot.
    const conflict = await expectAppError(
      updateFinancialEvent(
        ctx.db,
        withOp('edit-stale', {
          eventId: created.eventId,
          baseRevision: 1,
          amount: 120_000,
        }),
      ),
      'CONFLICT',
    )
    expect(JSON.stringify(conflict.details)).toContain('server')

    // Move the expense to another account: old account restored, new account charged.
    const bank = await createAccount(ctx.db, {
      householdId: ctx.householdId,
      name: 'Bank Lain',
      type: 'bank',
      openingBalance: 2_000_000,
    })
    const moved = await updateFinancialEvent(
      ctx.db,
      withOp('edit-account', {
        eventId: created.eventId,
        baseRevision: 2,
        accountId: bank,
      }),
    )
    expect(moved.revision).toBe(3)
    expect(await balanceOf(ctx.db, wallet)).toBe(1_100_000)
    expect(await balanceOf(ctx.db, bank)).toBe(1_850_000)

    // Void via delete restores the account and keeps the audit trail.
    const deleted = await deleteFinancialEvent(
      ctx.db,
      withOp('void-expense', {
        eventId: created.eventId,
        baseRevision: 3,
        reason: 'Salah catat',
      }),
    )
    expect(deleted.status).toBe('void')
    expect(await balanceOf(ctx.db, bank)).toBe(2_000_000)
    expect(await countRows(ctx.db, 'audit_events', 'entity_id = ? AND action = ?', [created.eventId, 'financial_event.delete'])).toBe(1)
    await expectAppError(
      updateFinancialEvent(
        ctx.db,
        withOp('edit-void', {
          eventId: created.eventId,
          baseRevision: 4,
          amount: 10_000,
        }),
      ),
      'VALIDATION_ERROR',
    )
    const workspace = await getBudgetWorkspace(ctx.db, {
      householdId: ctx.householdId,
      month: '2026-01',
      nowMs: Date.parse(ctx.now),
    })
    expect(workspace.items[0]!.realization).toBe(0)
  })

  test('future-dated events are scheduled until their date arrives', async () => {
    const { wallet, periodId } = await seedMonthWithAccounts()
    await createBudgetItem(
      ctx.db,
      withOp('item', {
        periodId,
        name: 'Transportasi',
        kind: 'expense',
        plannedAmount: 500_000,
        mode: 'detail',
      }),
    )
    const future = await recordDetailEvent(ctx.db, withOp('future-expense', {
      kind: 'expense',
      accountId: wallet,
      amount: 75_000,
      occurredOn: '2026-02-02',
      description: 'Servis bulan depan',
    }))
    expect(future.status).toBe('scheduled')
    expect(future.periodId).toBeNull()
    expect(future.accountBalanceAfter).toBeNull()
    expect(await balanceOf(ctx.db, wallet)).toBe(1_100_000)

    // Moving it into the open month posts it.
    const posted = await updateFinancialEvent(
      ctx.db,
      withOp('move-to-jan', {
        eventId: future.eventId,
        baseRevision: 1,
        occurredOn: '2026-01-20',
      }),
    )
    expect(posted.status).toBe('posted')
    expect(posted.periodId).toBe(periodId)
    expect(await balanceOf(ctx.db, wallet)).toBe(1_025_000)
  })

  test('refund links to original expense and reduces realization', async () => {
    const { wallet, periodId } = await seedMonthWithAccounts()
    const item = await createBudgetItem(
      ctx.db,
      withOp('item', {
        periodId,
        name: 'Transportasi',
        kind: 'expense',
        plannedAmount: 500_000,
        mode: 'detail',
      }),
    )
    const expense = await recordDetailEvent(ctx.db, withOp('expense', {
      kind: 'expense',
      accountId: wallet,
      amount: 100_000,
      occurredOn: '2026-01-10',
      budgetItemId: item.itemId,
      description: 'Bensin',
    }))
    await recordDetailEvent(ctx.db, withOp('refund', {
      kind: 'refund',
      accountId: wallet,
      amount: 30_000,
      occurredOn: '2026-01-11',
      budgetItemId: item.itemId,
      refundOfEventId: expense.eventId,
      description: 'Cashback',
    }))
    const workspace = await getBudgetWorkspace(ctx.db, {
      householdId: ctx.householdId,
      month: '2026-01',
      nowMs: Date.parse(ctx.now),
    })
    const view = workspace.items[0]!
    expect(view.realization).toBe(70_000)
    expect(view.detailSources).toHaveLength(1)
    expect(view.detailSources[0]!.amount).toBe(100_000)
  })

  test('manual adjustment links a reconciliation row and updates balance with audit', async () => {
    const { bank, pocket } = await seedMonthWithAccounts()
    const result = await recordAccountAdjustment(
      ctx.db,
      withOp('adjust', {
        accountId: pocket,
        amount: -25_000,
        occurredOn: '2026-01-12',
        description: 'Koreksi kas kantong',
      }),
    )
    expect(result.kind).toBe('adjustment')
    expect(result.status).toBe('posted')
    expect(result.amount).toBe(-25_000)
    expect(await balanceOf(ctx.db, pocket)).toBe(-25_000)
    const reconciliation = await ctx.db
      .prepare('SELECT adjustment_event_id, difference, actual_balance, recorded_balance FROM account_reconciliations WHERE adjustment_event_id = ?')
      .bind(result.eventId)
      .first<{ adjustment_event_id: string; difference: number; actual_balance: number; recorded_balance: number }>()
    expect(reconciliation).toEqual({
      adjustment_event_id: result.eventId,
      difference: -25_000,
      actual_balance: -25_000,
      recorded_balance: 0,
    })
    expect(await countRows(ctx.db, 'audit_events', 'entity_id = ? AND action = ?', [result.eventId, 'adjustment.create'])).toBe(1)

    // A positive correction adds funds.
    const positive = await recordAccountAdjustment(
      ctx.db,
      withOp('adjust-plus', {
        accountId: bank,
        amount: 50_000,
        occurredOn: '2026-01-13',
        description: 'Bunga bank',
      }),
    )
    expect(positive.amount).toBe(50_000)
    expect(await balanceOf(ctx.db, bank)).toBe(12_550_000)
  })

  test('closed periods reject edits, deletes, detail records and cross-month moves; reopen restores access', async () => {
    const { bank, wallet, periodId } = await seedMonthWithAccounts()
    const febPeriod = await createPeriod(ctx.db, {
      householdId: ctx.householdId,
      month: '2026-02',
    })
    const item = await createBudgetItem(
      ctx.db,
      withOp('item', {
        periodId,
        name: 'Transportasi',
        kind: 'expense',
        plannedAmount: 500_000,
        mode: 'detail',
      }),
    )
    const event = await recordDetailEvent(ctx.db, withOp('expense', {
      kind: 'expense',
      accountId: wallet,
      amount: 100_000,
      occurredOn: '2026-01-10',
      budgetItemId: item.itemId,
    }))

    const closed = await closeBudgetPeriod(
      ctx.db,
      withOp('close-jan', { periodId, confirmIncomplete: true }),
    )
    expect(closed.status).toBe('closed')
    expect(closed.closeCompleteness).toBe('complete')

    await expectAppError(
      updateFinancialEvent(
        ctx.db,
        withOp('edit-closed', {
          eventId: event.eventId,
          baseRevision: 1,
          amount: 120_000,
        }),
      ),
      'PERIOD_CLOSED',
    )
    await expectAppError(
      deleteFinancialEvent(
        ctx.db,
        withOp('void-closed', { eventId: event.eventId, baseRevision: 1 }),
      ),
      'PERIOD_CLOSED',
    )
    await expectAppError(
      recordDetailEvent(ctx.db, withOp('detail-closed', {
        kind: 'expense',
        accountId: wallet,
        amount: 10_000,
        occurredOn: '2026-01-15',
        budgetItemId: item.itemId,
      })),
      'PERIOD_CLOSED',
    )
    await expectAppError(
      createTransfer(ctx.db, withOp('transfer-closed-2', {
        fromAccountId: bank,
        toAccountId: wallet,
        amount: 10_000,
        occurredOn: '2026-01-15',
      })),
      'PERIOD_CLOSED',
    )
    // Moving from closed January to open February is blocked too.
    await expectAppError(
      updateFinancialEvent(
        ctx.db,
        withOp('move-cross-month', {
          eventId: event.eventId,
          baseRevision: 1,
          occurredOn: '2026-02-01',
        }),
      ),
      'PERIOD_CLOSED',
    )

    const reopened = await reopenBudgetPeriod(ctx.db, withOp('reopen-jan', { periodId }))
    expect(reopened.status).toBe('active')
    expect(reopened.reopenCount).toBe(1)
    const edited = await updateFinancialEvent(
      ctx.db,
      withOp('edit-after-reopen', {
        eventId: event.eventId,
        baseRevision: 1,
        amount: 120_000,
      }),
    )
    expect(edited.status).toBe('posted')
    expect(await balanceOf(ctx.db, wallet)).toBe(980_000)

    // Moving the event into the open February period updates period_id.
    const moved = await updateFinancialEvent(
      ctx.db,
      withOp('move-feb', {
        eventId: event.eventId,
        baseRevision: 2,
        occurredOn: '2026-02-01',
        budgetItemId: null,
      }),
    )
    expect(moved.periodId).toBe(febPeriod)
    // Feb 1 is still in the future relative to today (Jan 25), so it becomes scheduled.
    expect(moved.status).toBe('scheduled')
    expect(await balanceOf(ctx.db, wallet)).toBe(1_100_000)
  })
})

describe('monthly review, close/reopen completeness and history filters', () => {
  test('review saves checklist, note and acknowledgement; incomplete close needs explicit confirmation', async () => {
    const { bank, pocket, periodId } = await seedMonthWithAccounts()
    const item = await createBudgetItem(
      ctx.db,
      withOp('item-pocket', {
        periodId,
        name: 'Uang Pegangan',
        kind: 'allowance',
        plannedAmount: 500_000,
        mode: 'summary_pocket',
        pocketAccountId: pocket,
      }),
    )
    const reviewOp = withOp('review', {
      periodId,
      checklist: [
        { key: 'categories', checked: true },
        { key: 'balances', checked: false },
      ],
      note: 'Perlu cek kantong',
      acknowledge: true,
    })
    const review = await saveMonthlyReview(ctx.db, reviewOp)
    expect(review.revision).toBe(1)
    expect(review.acknowledged).toBe(true)
    const replay = await saveMonthlyReview(ctx.db, reviewOp)
    expect(replay.reviewId).toBe(review.reviewId)
    expect(await countRows(ctx.db, 'review_acknowledgements', 'period_id = ?', [periodId])).toBe(1)

    const blocked = await expectAppError(
      closeBudgetPeriod(ctx.db, withOp('close-blocked', { periodId })),
      'CONFLICT',
    )
    expect(blocked.details.reason).toBe('INCOMPLETE_DATA')
    expect(blocked.details.completeness).toMatchObject({
      complete: false,
      unreportedCount: 1,
    })

    const closed = await closeBudgetPeriod(
      ctx.db,
      withOp('close-confirmed', { periodId, confirmIncomplete: true }),
    )
    expect(closed.status).toBe('closed')
    expect(closed.closeCompleteness).toBe('incomplete')

    // Workspace shows the closed period and review acknowledgements.
    const workspace = await getBudgetWorkspace(ctx.db, {
      householdId: ctx.householdId,
      month: '2026-01',
      nowMs: Date.parse(ctx.now),
    })
    expect(workspace.period?.status).toBe('closed')
    expect(workspace.period?.closedByName).toBeTruthy()
    expect(workspace.review.checklist).toHaveLength(2)
    expect(workspace.review.note).toBe('Perlu cek kantong')
    expect(workspace.review.acknowledgements).toHaveLength(1)

    // Funding and item changes are blocked while closed.
    await expectAppError(
      createFundingRecord(
        ctx.db,
        withOp('fund-closed', {
          itemId: item.itemId,
          amount: 100_000,
          sourceType: 'new_income',
          occurredOn: '2026-01-15',
        }),
      ),
      'PERIOD_CLOSED',
    )
    await expectAppError(
      updateBudgetItem(
        ctx.db,
        withOp('update-closed', { itemId: item.itemId, baseRevision: 1, name: 'Lain' }),
      ),
      'PERIOD_CLOSED',
    )

    // History marks events in the closed month as not editable.
    const history = await getHistory(ctx.db, ctx.householdId, { month: '2026-01' })
    expect(history.periods[0]!.status).toBe('closed')
    for (const event of history.events) {
      expect(event.editable).toBe(false)
    }
    expect(bank).toBeTruthy()
  })

  test('history filters by period, account, item, recorder, search, kind and status', async () => {
    const { bank, wallet, periodId } = await seedMonthWithAccounts()
    const item = await createBudgetItem(
      ctx.db,
      withOp('item', {
        periodId,
        name: 'Transportasi',
        kind: 'expense',
        plannedAmount: 500_000,
        mode: 'detail',
      }),
    )
    await recordDetailEvent(ctx.db, {
      ...context(),
      actorUserId: ctx.userAId,
      operationId: `op-hist-1-${crypto.randomUUID()}`,
      kind: 'income',
      accountId: bank,
      amount: 1_000_000,
      occurredOn: '2026-01-02',
      description: 'Gaji bulanan',
    })
    await recordDetailEvent(ctx.db, {
      ...context(),
      actorUserId: ctx.userBId,
      operationId: `op-hist-2-${crypto.randomUUID()}`,
      kind: 'expense',
      accountId: wallet,
      amount: 100_000,
      occurredOn: '2026-01-10',
      budgetItemId: item.itemId,
      description: 'Bensin mingguan',
    })
    await createTransfer(ctx.db, withOp('transfer', {
      fromAccountId: bank,
      toAccountId: wallet,
      amount: 200_000,
      occurredOn: '2026-01-15',
      description: 'Isi dompet',
    }))

    const all = await getHistory(ctx.db, ctx.householdId, {})
    expect(all.total).toBe(3)
    expect(all.accounts).toHaveLength(3)
    expect(all.items).toHaveLength(1)
    expect(all.members.length).toBeGreaterThanOrEqual(2)

    const byAccount = await getHistory(ctx.db, ctx.householdId, { accountId: wallet })
    expect(byAccount.total).toBe(2)
    expect(byAccount.events.every((event) => event.entries.some((entry) => entry.accountId === wallet))).toBe(true)

    const byItem = await getHistory(ctx.db, ctx.householdId, { budgetItemId: item.itemId })
    expect(byItem.total).toBe(1)
    expect(byItem.events[0]!.budgetItemName).toBe('Transportasi')

    const byRecorder = await getHistory(ctx.db, ctx.householdId, { createdBy: ctx.userBId })
    expect(byRecorder.total).toBe(1)
    expect(byRecorder.events[0]!.createdByName).toBe('Pasangan')

    const bySearch = await getHistory(ctx.db, ctx.householdId, { search: 'bensin' })
    expect(bySearch.total).toBe(1)
    expect(bySearch.events[0]!.description).toBe('Bensin mingguan')

    const byKind = await getHistory(ctx.db, ctx.householdId, { kind: 'transfer' })
    expect(byKind.total).toBe(1)
    expect(byKind.events[0]!.amount).toBe(200_000)

    const byMonth = await getHistory(ctx.db, ctx.householdId, { month: '2026-02' })
    expect(byMonth.total).toBe(0)

    const editable = await getHistory(ctx.db, ctx.householdId, { kind: 'expense' })
    expect(editable.events[0]!.editable).toBe(true)
    expect(editable.events[0]!.deletable).toBe(true)
  })
})
