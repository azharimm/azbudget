import { afterEach, describe, expect, test } from 'bun:test'
import { AppError } from '@/shared/errors'
import {
  acknowledgeMonthlyReview,
  allocateToGoal,
  borrowLiability,
  closeBudgetPeriod,
  createBudgetItem,
  createBudgetPeriod,
  createFundingRecord,
  createTransfer,
  deleteBudgetItem,
  deleteFinancialEvent,
  getAuditTrail,
  getBudgetWorkspace,
  payLiability,
  purchaseAsset,
  reconcileAccount,
  recordAccountAdjustment,
  recordDetailEvent,
  reopenBudgetPeriod,
  reviseBudgetItem,
  saveMonthlyReview,
  saveSummaryReport,
  updateBudgetItem,
  updateFinancialEvent,
  useGoalFunds,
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

function base(actorUserId = ctx.userAId) {
  return {
    householdId: ctx.householdId,
    actorUserId,
    today: ctx.today,
    now: ctx.now,
  }
}

function op(name: string, actorUserId = ctx.userAId) {
  return { ...base(actorUserId), operationId: `p5-${name}-${crypto.randomUUID()}` }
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

describe('Phase 5: 7-step review, non-blocking partner acknowledgement, close/reopen & copy (FR-09, AC-22, AC-23)', () => {
  test('saves 7-step review with remaining treatment and account flags; partner acknowledges independently without blocking', async () => {
    ctx = await createTestContext()
    const bankId = await createAccount(ctx.db, {
      householdId: ctx.householdId,
      name: 'Bank Bersama',
      type: 'bank',
      openingDate: '2026-01-01',
      openingBalance: 5_000_000,
    })
    const pocketId = await createAccount(ctx.db, {
      householdId: ctx.householdId,
      name: 'Kantong Harian',
      type: 'pocket',
      openingDate: '2026-01-01',
      openingBalance: 1_000_000,
    })
    const periodId = await createPeriod(ctx.db, {
      householdId: ctx.householdId,
      month: '2026-01',
    })
    await createBudgetItem(ctx.db, {
      ...op('item-summary'),
      periodId,
      name: 'Belanja Dapur',
      kind: 'expense',
      plannedAmount: 1_000_000,
      mode: 'summary_pocket',
      pocketAccountId: pocketId,
    })

    const saved = await saveMonthlyReview(ctx.db, {
      ...op('review-a', ctx.userAId),
      periodId,
      checklist: [
        { key: 'categories', checked: true },
        { key: 'balances', checked: false },
        { key: 'goals', checked: true },
        { key: 'variance', checked: true },
        { key: 'remaining', checked: true },
        { key: 'notes', checked: true },
        { key: 'close_period', checked: true },
      ],
      remainingTreatment: 'carry_to_next_month',
      flaggedAccountIds: [bankId],
      note: 'Sisa dana dibawa sebagai pertimbangan bulan depan.',
      acknowledge: true,
    })
    expect(saved.revision).toBe(1)
    expect(saved.acknowledged).toBe(true)

    let workspace = await getBudgetWorkspace(ctx.db, {
      householdId: ctx.householdId,
      month: '2026-01',
      nowMs: Date.parse(ctx.now),
    })
    expect(workspace.review.checklist).toHaveLength(7)
    expect(workspace.review.remainingTreatment).toBe('carry_to_next_month')
    expect(workspace.review.flaggedAccountIds).toEqual([bankId])
    expect(workspace.review.acknowledgements.map((ack) => ack.userId)).toEqual([ctx.userAId])

    // AC-23: closing with unreported category is blocked until explicitly confirmed.
    const blocked = await expectAppError(
      closeBudgetPeriod(ctx.db, { ...op('close-no-confirm'), periodId }),
      'CONFLICT',
    )
    expect(blocked.details.reason).toBe('INCOMPLETE_DATA')

    // User A can close without waiting for User B's acknowledgement (non-blocking).
    const closed = await closeBudgetPeriod(ctx.db, {
      ...op('close-incomplete'),
      periodId,
      confirmIncomplete: true,
      reason: 'Tutup akhir Januari sebelum semua pos dilaporkan',
    })
    expect(closed.status).toBe('closed')
    expect(closed.closeCompleteness).toBe('incomplete')

    // Editing the review checklist/note is rejected while closed.
    await expectAppError(
      saveMonthlyReview(ctx.db, {
        ...op('review-closed-edit', ctx.userBId),
        periodId,
        checklist: [{ key: 'categories', checked: true }],
      }),
      'PERIOD_CLOSED',
    )

    // User B can still mark "sudah baca" independently even after close, and replay is idempotent.
    const ackOp = op('ack-b', ctx.userBId)
    const ack1 = await acknowledgeMonthlyReview(ctx.db, { ...ackOp, periodId })
    const ack2 = await acknowledgeMonthlyReview(ctx.db, { ...ackOp, periodId })
    expect(ack1.reviewId).toBe(saved.reviewId)
    expect(ack2.acknowledgedAt).toBe(ack1.acknowledgedAt)

    workspace = await getBudgetWorkspace(ctx.db, {
      householdId: ctx.householdId,
      month: '2026-01',
      nowMs: Date.parse(ctx.now),
    })
    expect(workspace.review.acknowledgements.map((ack) => ack.userId)).toEqual([
      ctx.userAId,
      ctx.userBId,
    ])
    expect(workspace.review.remainingTreatment).toBe('carry_to_next_month')
    expect(workspace.review.note).toBe('Sisa dana dibawa sebagai pertimbangan bulan depan.')
  })

  test('AC-22: closed period rejects every mutation on server and copying to next month never duplicates balances or transfers', async () => {
    ctx = await createTestContext()
    const bankId = await createAccount(ctx.db, {
      householdId: ctx.householdId,
      name: 'Bank Utama',
      type: 'bank',
      openingDate: '2026-01-01',
      openingBalance: 10_000_000,
    })
    const cashId = await createAccount(ctx.db, {
      householdId: ctx.householdId,
      name: 'Tunai',
      type: 'cash',
      openingDate: '2026-01-01',
      openingBalance: 500_000,
    })
    const goalId = await createGoal(ctx.db, {
      householdId: ctx.householdId,
      name: 'Dana Rumah',
      targetAmount: 20_000_000,
    })
    const allocation = await allocateToGoal(ctx.db, {
      ...op('alloc'),
      goalId,
      accountId: bankId,
      amount: 1_000_000,
    })
    const periodId = await createPeriod(ctx.db, {
      householdId: ctx.householdId,
      month: '2026-01',
    })
    const detailItem = await createBudgetItem(ctx.db, {
      ...op('item-detail'),
      periodId,
      name: 'Transportasi',
      kind: 'expense',
      plannedAmount: 500_000,
      mode: 'detail',
    })
    await reviseBudgetItem(ctx.db, {
      ...op('revise-detail'),
      itemId: detailItem.itemId,
      baseRevision: 1,
      amount: 600_000,
      reason: 'Kenaikan BBM',
    })
    const summaryItem = await createBudgetItem(ctx.db, {
      ...op('item-summary'),
      periodId,
      name: 'Makan',
      kind: 'expense',
      plannedAmount: 1_200_000,
      mode: 'summary_total',
    })
    const expense = await recordDetailEvent(ctx.db, {
      ...op('exp'),
      kind: 'expense',
      accountId: cashId,
      amount: 100_000,
      occurredOn: '2026-01-10',
      budgetItemId: detailItem.itemId,
      description: 'Bensin',
    })
    await saveSummaryReport(ctx.db, {
      ...op('sum-rep'),
      itemId: summaryItem.itemId,
      baseRevision: 0,
      method: 'total',
      reportedTotal: 400_000,
      conditionDate: ctx.today,
    })

    const openBorrow = await borrowLiability(ctx.db, {
      ...op('open-borrow'),
      name: 'Koperasi',
      accountId: bankId,
      amount: 500_000,
      occurredOn: '2026-01-18',
    })

    const cashBeforeClose = await balanceOf(ctx.db, cashId)
    const bankBeforeClose = await balanceOf(ctx.db, bankId)
    expect(cashBeforeClose).toBe(400_000)
    expect(bankBeforeClose).toBe(10_500_000)

    const closed = await closeBudgetPeriod(ctx.db, {
      ...op('close-jan'),
      periodId,
      confirmIncomplete: false,
      reason: 'Semua pos lengkap',
    })
    expect(closed.closeCompleteness).toBe('complete')

    // Every mutation targeting the closed month must fail with PERIOD_CLOSED.
    await expectAppError(
      createBudgetItem(ctx.db, {
        ...op('closed-create-item'),
        periodId,
        name: 'Pos Baru',
        kind: 'expense',
        plannedAmount: 100_000,
        mode: 'detail',
      }),
      'PERIOD_CLOSED',
    )
    await expectAppError(
      updateBudgetItem(ctx.db, {
        ...op('closed-upd-item'),
        itemId: detailItem.itemId,
        baseRevision: 2,
        name: 'Transportasi Ubah',
      }),
      'PERIOD_CLOSED',
    )
    await expectAppError(
      reviseBudgetItem(ctx.db, {
        ...op('closed-rev-item'),
        itemId: detailItem.itemId,
        baseRevision: 2,
        amount: 700_000,
      }),
      'PERIOD_CLOSED',
    )
    await expectAppError(
      deleteBudgetItem(ctx.db, {
        ...op('closed-del-item'),
        itemId: detailItem.itemId,
        baseRevision: 2,
      }),
      'PERIOD_CLOSED',
    )
    await expectAppError(
      createFundingRecord(ctx.db, {
        ...op('closed-fund'),
        itemId: detailItem.itemId,
        amount: 50_000,
        sourceType: 'new_income',
        sourceAccountId: cashId,
        occurredOn: '2026-01-15',
      }),
      'PERIOD_CLOSED',
    )
    await expectAppError(
      saveSummaryReport(ctx.db, {
        ...op('closed-report'),
        itemId: summaryItem.itemId,
        baseRevision: 1,
        method: 'total',
        reportedTotal: 500_000,
        conditionDate: '2026-01-22',
      }),
      'PERIOD_CLOSED',
    )
    await expectAppError(
      recordDetailEvent(ctx.db, {
        ...op('closed-event'),
        kind: 'expense',
        accountId: cashId,
        amount: 20_000,
        occurredOn: '2026-01-15',
        budgetItemId: detailItem.itemId,
      }),
      'PERIOD_CLOSED',
    )
    await expectAppError(
      updateFinancialEvent(ctx.db, {
        ...op('closed-edit-event'),
        eventId: expense.eventId,
        baseRevision: 1,
        amount: 150_000,
      }),
      'PERIOD_CLOSED',
    )
    await expectAppError(
      deleteFinancialEvent(ctx.db, {
        ...op('closed-void-event'),
        eventId: expense.eventId,
        baseRevision: 1,
      }),
      'PERIOD_CLOSED',
    )
    await expectAppError(
      createTransfer(ctx.db, {
        ...op('closed-transfer'),
        fromAccountId: bankId,
        toAccountId: cashId,
        amount: 50_000,
        occurredOn: '2026-01-15',
      }),
      'PERIOD_CLOSED',
    )
    await expectAppError(
      recordAccountAdjustment(ctx.db, {
        ...op('closed-adj'),
        accountId: cashId,
        amount: -10_000,
        occurredOn: '2026-01-15',
      }),
      'PERIOD_CLOSED',
    )
    await expectAppError(
      reconcileAccount(ctx.db, {
        ...op('closed-reconcile-check'),
        accountId: cashId,
        actualBalance: cashBeforeClose,
        occurredOn: '2026-01-20',
      }),
      'PERIOD_CLOSED',
    )
    await expectAppError(
      useGoalFunds(ctx.db, {
        ...op('closed-goal-use'),
        goalId,
        allocationId: allocation.allocationId,
        baseRevision: 1,
        amount: 100_000,
        occurredOn: '2026-01-20',
        budgetItemId: detailItem.itemId,
      }),
      'PERIOD_CLOSED',
    )
    await expectAppError(
      purchaseAsset(ctx.db, {
        ...op('closed-asset'),
        name: 'Sepeda',
        category: 'Kendaraan',
        accountId: bankId,
        amount: 500_000,
        occurredOn: '2026-01-20',
      }),
      'PERIOD_CLOSED',
    )
    await expectAppError(
      borrowLiability(ctx.db, {
        ...op('closed-borrow'),
        name: 'Pinjaman',
        accountId: bankId,
        amount: 500_000,
        occurredOn: '2026-01-20',
      }),
      'PERIOD_CLOSED',
    )
    await expectAppError(
      payLiability(ctx.db, {
        ...op('closed-pay'),
        liabilityId: openBorrow.liabilityId,
        accountId: bankId,
        principalAmount: 100_000,
        feeAmount: 0,
        occurredOn: '2026-01-20',
      }),
      'PERIOD_CLOSED',
    )

    // Copy closed month plan to February: preserves currentBudget as new plannedAmount,
    // keeps account balances intact, and creates zero transfers or opening events.
    const eventsBeforeCopy = await countRows(ctx.db, 'financial_events', 'household_id = ?', [
      ctx.householdId,
    ])
    const feb = await createBudgetPeriod(ctx.db, {
      ...op('copy-to-feb'),
      month: '2026-02',
      copyFromMonth: '2026-01',
    })
    expect(feb.copiedItemCount).toBe(2)
    expect(await balanceOf(ctx.db, cashId)).toBe(cashBeforeClose)
    expect(await balanceOf(ctx.db, bankId)).toBe(bankBeforeClose)
    expect(
      await countRows(ctx.db, 'financial_events', 'household_id = ?', [ctx.householdId]),
    ).toBe(eventsBeforeCopy)

    const febWorkspace = await getBudgetWorkspace(ctx.db, {
      householdId: ctx.householdId,
      month: '2026-02',
      nowMs: Date.parse(ctx.now),
    })
    const febTransport = febWorkspace.items.find((item) => item.name === 'Transportasi')
    expect(febTransport?.plannedAmount).toBe(600_000)
    expect(febTransport?.realization).toBe(0)
    expect(febTransport?.revisions).toHaveLength(0)

    // Reopen January online with a reason.
    const reopened = await reopenBudgetPeriod(ctx.db, {
      ...op('reopen-jan', ctx.userBId),
      periodId,
      reason: 'Perlu koreksi bensin',
    })
    expect(reopened.status).toBe('active')
    expect(reopened.reopenCount).toBe(1)
  })
})

describe('Phase 5: per-entity audit trail (who, when, before/after, reason, isolation)', () => {
  test('returns formatted entity audit history with filters and zero cross-household leakage', async () => {
    ctx = await createTestContext()
    const bankId = await createAccount(ctx.db, {
      householdId: ctx.householdId,
      name: 'Bank Keluarga',
      type: 'bank',
      openingDate: '2026-01-01',
      openingBalance: 4_000_000,
    })
    const periodId = await createPeriod(ctx.db, {
      householdId: ctx.householdId,
      month: '2026-01',
    })
    const item = await createBudgetItem(ctx.db, {
      ...op('item-create', ctx.userAId),
      periodId,
      name: 'Belanja Bulanan',
      kind: 'expense',
      plannedAmount: 1_000_000,
      mode: 'detail',
    })
    await reviseBudgetItem(ctx.db, {
      ...op('item-revise', ctx.userBId),
      itemId: item.itemId,
      baseRevision: 1,
      amount: 1_250_000,
      reason: 'Harga kebutuhan pokok naik',
    })
    const tx = await recordDetailEvent(ctx.db, {
      ...op('tx-create', ctx.userAId),
      kind: 'expense',
      accountId: bankId,
      amount: 200_000,
      occurredOn: '2026-01-10',
      budgetItemId: item.itemId,
      description: 'Belanja pasar',
    })
    await deleteFinancialEvent(ctx.db, {
      ...op('tx-delete', ctx.userBId),
      eventId: tx.eventId,
      baseRevision: 1,
      reason: 'Salah input nominal',
    })
    await closeBudgetPeriod(ctx.db, {
      ...op('close', ctx.userAId),
      periodId,
      reason: 'Akhir bulan',
    })
    await reopenBudgetPeriod(ctx.db, {
      ...op('reopen', ctx.userBId),
      periodId,
      reason: 'Tambahan nota',
    })

    const itemAudit = await getAuditTrail(ctx.db, ctx.householdId, {
      entityType: 'budget_item',
      entityId: item.itemId,
    })
    expect(itemAudit.total).toBe(4)
    expect(itemAudit.events.map((entry) => entry.action)).toEqual([
      'financial_event.delete',
      'expense.create',
      'budget_item.revise',
      'budget_item.create',
    ])
    const reviseEntry = itemAudit.events.find((entry) => entry.action === 'budget_item.revise')
    expect(reviseEntry?.actorName).toBe('Pasangan')
    expect(reviseEntry?.reason).toBe('Harga kebutuhan pokok naik')
    expect(reviseEntry?.changes[0]).toEqual({
      field: 'currentBudget',
      label: 'Budget berjalan',
      before: 'Rp1.000.000',
      after: 'Rp1.250.000',
    })
    const createEntry = itemAudit.events.find((entry) => entry.action === 'budget_item.create')
    expect(createEntry?.actorName).toBe('Azhar')

    const eventAudit = await getAuditTrail(ctx.db, ctx.householdId, {
      entityType: 'financial_event',
      entityId: tx.eventId,
    })
    expect(eventAudit.total).toBe(2)
    expect(eventAudit.events[0]?.action).toBe('financial_event.delete')
    expect(eventAudit.events[0]?.reason).toBe('Salah input nominal')

    const periodAudit = await getAuditTrail(ctx.db, ctx.householdId, {
      entityType: 'budget_period',
      entityId: periodId,
    })
    expect(periodAudit.events.map((entry) => entry.action)).toEqual([
      'budget_period.reopen',
      'budget_period.close',
    ])
    expect(periodAudit.events[0]?.reason).toBe('Tambahan nota')

    const searchAudit = await getAuditTrail(ctx.db, ctx.householdId, {
      search: 'kebutuhan pokok',
    })
    expect(searchAudit.total).toBe(1)
    expect(searchAudit.events[0]?.entityId).toBe(item.itemId)

    // Cross-household audit query returns empty.
    const outsiderAudit = await getAuditTrail(ctx.db, '00000000-0000-4000-8000-000000000999', {
      entityType: 'budget_item',
      entityId: item.itemId,
    })
    expect(outsiderAudit.total).toBe(0)
    expect(outsiderAudit.events).toHaveLength(0)
  })
})
