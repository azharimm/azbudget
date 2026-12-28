import { afterEach, describe, expect, test } from 'bun:test'
import { AppError } from '@/shared/errors'
import {
  createTransfer,
  recordDetailEvent,
  saveSummaryReport,
} from '@/server/services'
import { createDb } from '@/server/db/client'
import {
  getBudgetItem,
  listFinancialEvents,
  listSummaryReports,
} from '@/server/db/queries'
import {
  balanceOf,
  countRows,
  createAccount,
  createBudgetItem,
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

async function eventEntrySum(eventId: string): Promise<number> {
  const row = await ctx.db
    .prepare('SELECT COALESCE(SUM(delta_amount), 0) AS total FROM event_entries WHERE event_id = ?')
    .bind(eventId)
    .first<{ total: number }>()
  return row?.total ?? 0
}

describe('transfers (AC-15)', () => {
  test('2m transfer moves both balances, conserves total, and is not spending', async () => {
    ctx = await createTestContext()
    const bank = await createAccount(ctx.db, {
      householdId: ctx.householdId,
      name: 'Bank',
      type: 'bank',
      openingBalance: 5_000_000,
    })
    const wallet = await createAccount(ctx.db, {
      householdId: ctx.householdId,
      name: 'Dompet',
      type: 'cash',
      openingBalance: 500_000,
    })
    await createPeriod(ctx.db, { householdId: ctx.householdId, month: '2026-01' })

    const result = await createTransfer(ctx.db, {
      ...(await op('transfer')),
      fromAccountId: bank,
      toAccountId: wallet,
      amount: 2_000_000,
      occurredOn: '2026-01-10',
      description: 'Pindah dana',
    })
    expect(result.status).toBe('posted')
    expect(result.kind).toBe('transfer')
    expect(result.fromBalanceAfter).toBe(3_000_000)
    expect(result.toBalanceAfter).toBe(2_500_000)
    expect(await balanceOf(ctx.db, bank)).toBe(3_000_000)
    expect(await balanceOf(ctx.db, wallet)).toBe(2_500_000)
    expect((await balanceOf(ctx.db, bank)) + (await balanceOf(ctx.db, wallet))).toBe(5_500_000)
    expect(await eventEntrySum(result.eventId)).toBe(0)

    const event = await ctx.db
      .prepare('SELECT kind, status, occurred_on FROM financial_events WHERE id = ?')
      .bind(result.eventId)
      .first<{ kind: string; status: string; occurred_on: string }>()
    expect(event).toEqual({ kind: 'transfer', status: 'posted', occurred_on: '2026-01-10' })
    expect(await countRows(ctx.db, 'financial_events', 'kind = ?', ['transfer'])).toBe(1)
  })

  test('future-dated transfer is scheduled and never moves balances', async () => {
    ctx = await createTestContext()
    const bank = await createAccount(ctx.db, {
      householdId: ctx.householdId,
      name: 'Bank',
      type: 'bank',
      openingBalance: 5_000_000,
    })
    const wallet = await createAccount(ctx.db, {
      householdId: ctx.householdId,
      name: 'Dompet',
      type: 'cash',
      openingBalance: 0,
    })
    const result = await createTransfer(ctx.db, {
      ...(await op('scheduled-transfer')),
      fromAccountId: bank,
      toAccountId: wallet,
      amount: 1_000_000,
      occurredOn: '2026-02-01',
    })
    expect(result.status).toBe('scheduled')
    expect(result.fromBalanceAfter).toBeNull()
    expect(result.toBalanceAfter).toBeNull()
    expect(await balanceOf(ctx.db, bank)).toBe(5_000_000)
    expect(await balanceOf(ctx.db, wallet)).toBe(0)
    expect(await eventEntrySum(result.eventId)).toBe(0)
  })

  test('closed period rejects transfer and archived accounts are blocked', async () => {
    ctx = await createTestContext()
    const bank = await createAccount(ctx.db, {
      householdId: ctx.householdId,
      name: 'Bank',
      type: 'bank',
      openingBalance: 5_000_000,
    })
    const wallet = await createAccount(ctx.db, {
      householdId: ctx.householdId,
      name: 'Dompet',
      type: 'cash',
      openingBalance: 0,
    })
    await createPeriod(ctx.db, { householdId: ctx.householdId, month: '2026-01', status: 'closed' })
    await expectAppError(
      createTransfer(ctx.db, {
        ...(await op('closed-transfer')),
        fromAccountId: bank,
        toAccountId: wallet,
        amount: 100_000,
        occurredOn: '2026-01-10',
      }),
      'PERIOD_CLOSED',
    )
    const archived = await createAccount(ctx.db, {
      householdId: ctx.householdId,
      name: 'Lama',
      type: 'bank',
      openingBalance: 100_000,
      status: 'archived',
    })
    await expectAppError(
      createTransfer(ctx.db, {
        ...(await op('archived-transfer')),
        fromAccountId: archived,
        toAccountId: wallet,
        amount: 50_000,
        occurredOn: '2026-02-10',
      }),
      'VALIDATION_ERROR',
    )
  })

  test('same operation id replays exactly once', async () => {
    ctx = await createTestContext()
    const bank = await createAccount(ctx.db, {
      householdId: ctx.householdId,
      name: 'Bank',
      type: 'bank',
      openingBalance: 5_000_000,
    })
    const wallet = await createAccount(ctx.db, {
      householdId: ctx.householdId,
      name: 'Dompet',
      type: 'cash',
      openingBalance: 0,
    })
    const input = {
      ...(await op('retry-transfer')),
      fromAccountId: bank,
      toAccountId: wallet,
      amount: 250_000,
      occurredOn: '2026-01-10',
    }
    const first = await createTransfer(ctx.db, input)
    const second = await createTransfer(ctx.db, input)
    expect(second).toEqual(first)
    expect(await balanceOf(ctx.db, bank)).toBe(4_750_000)
    expect(await balanceOf(ctx.db, wallet)).toBe(250_000)
    expect(await countRows(ctx.db, 'financial_events')).toBe(1)
    expect(await countRows(ctx.db, 'event_entries')).toBe(2)
  })
})

describe('detail ledger events (AC-04, S-01, AC-14)', () => {
  test('AC-04 / S-01: 100k + 50k expenses on a 500k item yield 150k realization', async () => {
    ctx = await createTestContext()
    const bank = await createAccount(ctx.db, {
      householdId: ctx.householdId,
      name: 'Bank',
      type: 'bank',
      openingBalance: 1_000_000,
    })
    const period = await createPeriod(ctx.db, { householdId: ctx.householdId, month: '2026-01' })
    const item = await createBudgetItem(ctx.db, {
      householdId: ctx.householdId,
      periodId: period,
      name: 'Transportasi',
      kind: 'expense',
      plannedAmount: 500_000,
      mode: 'detail',
    })

    const first = await recordDetailEvent(ctx.db, {
      ...(await op('expense-1')),
      kind: 'expense',
      accountId: bank,
      amount: 100_000,
      occurredOn: '2026-01-05',
      budgetItemId: item,
      description: 'Bensin',
    })
    const second = await recordDetailEvent(ctx.db, {
      ...(await op('expense-2')),
      kind: 'expense',
      accountId: bank,
      amount: 50_000,
      occurredOn: '2026-01-06',
      budgetItemId: item,
      description: 'Parkir',
    })
    expect(first.status).toBe('posted')
    expect(second.accountBalanceAfter).toBe(850_000)
    expect(await balanceOf(ctx.db, bank)).toBe(850_000)

    const events = await ctx.db
      .prepare(
        `SELECT e.id, e.kind, e.status, e.budget_item_id AS budgetItemId, ee.account_id AS accountId,
                ee.delta_amount AS deltaAmount
         FROM financial_events e JOIN event_entries ee ON ee.event_id = e.id
         WHERE e.household_id = ? AND e.budget_item_id = ? ORDER BY e.occurred_on`,
      )
      .bind(ctx.householdId, item)
      .all<{ kind: string; status: string; accountId: string; deltaAmount: number }>()
    expect(events.results).toHaveLength(2)
    const spent = events.results
      .filter((row) => row.kind === 'expense' && row.status === 'posted')
      .reduce((sum, row) => sum + Math.abs(row.deltaAmount), 0)
    expect(spent).toBe(150_000)
    expect(500_000 - spent).toBe(350_000)
    expect(events.results.every((row) => row.accountId === bank)).toBe(true)

    // Detail item is a single realization source: a summary total report is blocked.
    const modeError = await expectAppError(
      saveSummaryReport(ctx.db, {
        ...(await op('detail-summary')),
        itemId: item,
        method: 'total',
        reportedTotal: 150_000,
        baseRevision: 0,
        conditionDate: '2026-01-20',
      }),
      'MODE_LOCKED',
    )
    expect(modeError.status).toBe(409)
  })

  test('summary item blocks detail expenses (AC-14)', async () => {
    ctx = await createTestContext()
    const bank = await createAccount(ctx.db, {
      householdId: ctx.householdId,
      name: 'Bank',
      type: 'bank',
      openingBalance: 1_000_000,
    })
    const period = await createPeriod(ctx.db, { householdId: ctx.householdId, month: '2026-01' })
    const item = await createBudgetItem(ctx.db, {
      householdId: ctx.householdId,
      periodId: period,
      name: 'Belanja',
      kind: 'expense',
      plannedAmount: 1_500_000,
      mode: 'summary_total',
    })
    await expectAppError(
      recordDetailEvent(ctx.db, {
        ...(await op('detail-on-summary')),
        kind: 'expense',
        accountId: bank,
        amount: 50_000,
        occurredOn: '2026-01-05',
        budgetItemId: item,
      }),
      'MODE_LOCKED',
    )
    expect(await balanceOf(ctx.db, bank)).toBe(1_000_000)
    expect(await countRows(ctx.db, 'financial_events')).toBe(0)
  })

  test('refunds reduce realization only when valid for the same item and month', async () => {
    ctx = await createTestContext()
    const bank = await createAccount(ctx.db, {
      householdId: ctx.householdId,
      name: 'Bank',
      type: 'bank',
      openingBalance: 1_000_000,
    })
    const period = await createPeriod(ctx.db, { householdId: ctx.householdId, month: '2026-01' })
    const item = await createBudgetItem(ctx.db, {
      householdId: ctx.householdId,
      periodId: period,
      name: 'Transportasi',
      kind: 'expense',
      plannedAmount: 500_000,
      mode: 'detail',
    })
    const expense = await recordDetailEvent(ctx.db, {
      ...(await op('expense')),
      kind: 'expense',
      accountId: bank,
      amount: 150_000,
      occurredOn: '2026-01-05',
      budgetItemId: item,
    })
    const refund = await recordDetailEvent(ctx.db, {
      ...(await op('refund')),
      kind: 'refund',
      accountId: bank,
      amount: 40_000,
      occurredOn: '2026-01-08',
      budgetItemId: item,
      refundOfEventId: expense.eventId,
    })
    expect(refund.status).toBe('posted')
    expect(await balanceOf(ctx.db, bank)).toBe(890_000)
    expect(await eventEntrySum(expense.eventId)).toBe(-150_000)
    expect(await eventEntrySum(refund.eventId)).toBe(40_000)

    // Refund referencing a transfer or another month is rejected.
    const transfer = await createTransfer(ctx.db, {
      ...(await op('transfer')),
      fromAccountId: bank,
      toAccountId: await createAccount(ctx.db, {
        householdId: ctx.householdId,
        name: 'Lain',
        type: 'cash',
        openingBalance: 0,
      }),
      amount: 10_000,
      occurredOn: '2026-01-09',
    })
    await expectAppError(
      recordDetailEvent(ctx.db, {
        ...(await op('bad-refund-source')),
        kind: 'refund',
        accountId: bank,
        amount: 5_000,
        occurredOn: '2026-01-10',
        budgetItemId: item,
        refundOfEventId: transfer.eventId,
      }),
      'VALIDATION_ERROR',
    )
    await expectAppError(
      recordDetailEvent(ctx.db, {
        ...(await op('bad-refund-month')),
        kind: 'refund',
        accountId: bank,
        amount: 5_000,
        occurredOn: '2026-02-10',
        budgetItemId: item,
        refundOfEventId: expense.eventId,
      }),
      'VALIDATION_ERROR',
    )
  })

  test('future-dated detail expense is scheduled and does not move the balance', async () => {
    ctx = await createTestContext()
    const bank = await createAccount(ctx.db, {
      householdId: ctx.householdId,
      name: 'Bank',
      type: 'bank',
      openingBalance: 1_000_000,
    })
    const result = await recordDetailEvent(ctx.db, {
      ...(await op('future-expense')),
      kind: 'expense',
      accountId: bank,
      amount: 75_000,
      occurredOn: '2026-02-02',
    })
    expect(result.status).toBe('scheduled')
    expect(result.accountBalanceAfter).toBeNull()
    expect(await balanceOf(ctx.db, bank)).toBe(1_000_000)
  })
})

describe('summary reports (AC-05, AC-06, AC-11, AC-12, AC-13)', () => {
  test('AC-05 / S-02: 600k then 850k cumulative yields 850k, never 1.45m', async () => {
    ctx = await createTestContext()
    const bank = await createAccount(ctx.db, {
      householdId: ctx.householdId,
      name: 'Bank',
      type: 'bank',
      openingBalance: 5_000_000,
    })
    const period = await createPeriod(ctx.db, { householdId: ctx.householdId, month: '2026-01' })
    const item = await createBudgetItem(ctx.db, {
      householdId: ctx.householdId,
      periodId: period,
      name: 'Belanja',
      kind: 'expense',
      plannedAmount: 1_500_000,
      mode: 'summary_total',
    })

    const first = await saveSummaryReport(ctx.db, {
      ...(await op('report-1')),
      itemId: item,
      method: 'total',
      reportedTotal: 600_000,
      baseRevision: 0,
      conditionDate: '2026-01-10',
    })
    expect(first.computedRealization).toBe(600_000)
    expect(first.revision).toBe(1)
    expect(first.appliedAccountDelta).toBe(0)
    expect(first.adjustmentEventId).toBeNull()

    const second = await saveSummaryReport(ctx.db, {
      ...(await op('report-2')),
      itemId: item,
      method: 'total',
      reportedTotal: 850_000,
      baseRevision: 1,
      conditionDate: '2026-01-20',
    })
    expect(second.computedRealization).toBe(850_000)
    expect(second.revision).toBe(2)
    expect(second.baseReportId).toBe(first.reportId)
    expect(second.supersededReportId).toBe(first.reportId)

    const db = createDb(ctx.db)
    const reports = await listSummaryReports(db, ctx.householdId, item)
    expect(reports).toHaveLength(2)
    expect(reports.filter((row) => row.status === 'active')).toHaveLength(1)
    const active = reports.find((row) => row.status === 'active')
    expect(active?.id).toBe(second.reportId)
    expect(active?.computedRealization).toBe(850_000)
    expect(reports.find((row) => row.id === first.reportId)?.status).toBe('superseded')

    // AC-06: total report never touches the bank balance.
    expect(await balanceOf(ctx.db, bank)).toBe(5_000_000)
    const itemRow = await getBudgetItem(db, ctx.householdId, item)
    expect(itemRow?.reportRevision).toBe(2)
  })

  test('AC-11: retry with same operation id creates only one report version', async () => {
    ctx = await createTestContext()
    const period = await createPeriod(ctx.db, { householdId: ctx.householdId, month: '2026-01' })
    const item = await createBudgetItem(ctx.db, {
      householdId: ctx.householdId,
      periodId: period,
      name: 'Belanja',
      kind: 'expense',
      plannedAmount: 1_500_000,
      mode: 'summary_total',
    })
    const input = {
      ...(await op('report-retry')),
      itemId: item,
      method: 'total' as const,
      reportedTotal: 600_000,
      baseRevision: 0,
      conditionDate: '2026-01-10',
    }
    const first = await saveSummaryReport(ctx.db, input)
    const replay = await saveSummaryReport(ctx.db, input)
    expect(replay).toEqual(first)
    expect(await countRows(ctx.db, 'summary_reports')).toBe(1)
    expect(await countRows(ctx.db, 'audit_events')).toBe(1)
  })

  test('AC-12: two devices from the same revision produce a visible conflict', async () => {
    ctx = await createTestContext()
    const period = await createPeriod(ctx.db, { householdId: ctx.householdId, month: '2026-01' })
    const item = await createBudgetItem(ctx.db, {
      householdId: ctx.householdId,
      periodId: period,
      name: 'Belanja',
      kind: 'expense',
      plannedAmount: 1_500_000,
      mode: 'summary_total',
    })
    const first = await saveSummaryReport(ctx.db, {
      ...(await op('device-a')),
      itemId: item,
      method: 'total',
      reportedTotal: 600_000,
      baseRevision: 0,
      conditionDate: '2026-01-10',
    })
    const error = await expectAppError(
      saveSummaryReport(ctx.db, {
        ...base(),
        actorUserId: ctx.userBId,
        operationId: `op-device-b-${crypto.randomUUID()}`,
        itemId: item,
        method: 'total',
        reportedTotal: 900_000,
        baseRevision: 0,
        conditionDate: '2026-01-11',
      }),
      'CONFLICT',
    )
    expect(error.status).toBe(409)
    expect(error.details).toMatchObject({
      server: {
        reportRevision: 1,
        currentReport: {
          id: first.reportId,
          revision: 1,
          computedRealization: 600_000,
          reportedTotal: 600_000,
        },
      },
    })
    // Device A's report stays intact; nothing was silently overwritten.
    expect(await countRows(ctx.db, 'summary_reports')).toBe(1)
  })

  test('report older than the current snapshot and future condition dates are rejected', async () => {
    ctx = await createTestContext()
    const period = await createPeriod(ctx.db, { householdId: ctx.householdId, month: '2026-01' })
    const item = await createBudgetItem(ctx.db, {
      householdId: ctx.householdId,
      periodId: period,
      name: 'Belanja',
      kind: 'expense',
      plannedAmount: 1_500_000,
      mode: 'summary_total',
    })
    await saveSummaryReport(ctx.db, {
      ...(await op('newer-snapshot')),
      itemId: item,
      method: 'total',
      reportedTotal: 600_000,
      baseRevision: 0,
      conditionDate: '2026-01-20',
    })
    await expectAppError(
      saveSummaryReport(ctx.db, {
        ...(await op('older-snapshot')),
        itemId: item,
        method: 'total',
        reportedTotal: 500_000,
        baseRevision: 1,
        conditionDate: '2026-01-10',
      }),
      'VALIDATION_ERROR',
    )
    await expectAppError(
      saveSummaryReport(ctx.db, {
        ...(await op('future-snapshot')),
        itemId: item,
        method: 'total',
        reportedTotal: 700_000,
        baseRevision: 1,
        conditionDate: '2026-01-26',
      }),
      'VALIDATION_ERROR',
    )
  })
})

describe('pocket reports (AC-07, AC-09, AC-10, AC-26, AC-27)', () => {
  async function pocketSetup() {
    ctx = await createTestContext()
    const bank = await createAccount(ctx.db, {
      householdId: ctx.householdId,
      name: 'Bank',
      type: 'bank',
      openingBalance: 10_000_000,
    })
    const pocket = await createAccount(ctx.db, {
      householdId: ctx.householdId,
      name: 'Kantong Belanja',
      type: 'pocket',
      openingBalance: 0,
      openingDate: '2026-01-01',
    })
    const period = await createPeriod(ctx.db, { householdId: ctx.householdId, month: '2026-01' })
    const item = await createBudgetItem(ctx.db, {
      householdId: ctx.householdId,
      periodId: period,
      name: 'Belanja Kantong',
      kind: 'expense',
      plannedAmount: 1_500_000,
      mode: 'summary_pocket',
      pocketAccountId: pocket,
    })
    return { bank, pocket, period, item }
  }

  test('AC-07: opening 0 + 1.5m + 200k - remaining 100k = 1.6m realization', async () => {
    const { bank, pocket, item } = await pocketSetup()
    await createTransfer(ctx.db, {
      ...(await op('fund-1')),
      fromAccountId: bank,
      toAccountId: pocket,
      amount: 1_500_000,
      occurredOn: '2026-01-05',
    })
    await createTransfer(ctx.db, {
      ...(await op('fund-2')),
      fromAccountId: bank,
      toAccountId: pocket,
      amount: 200_000,
      occurredOn: '2026-01-10',
    })
    const report = await saveSummaryReport(ctx.db, {
      ...(await op('pocket-report')),
      itemId: item,
      method: 'pocket',
      reportedRemaining: 100_000,
      baseRevision: 0,
      conditionDate: '2026-01-20',
    })
    expect(report.computedRealization).toBe(1_600_000)
    expect(report.appliedAccountDelta).toBe(-1_600_000)
    expect(report.adjustmentDelta).toBe(-1_600_000)
    expect(report.adjustmentEventId).not.toBeNull()
    expect(report.accountBalanceAfter).toBe(100_000)
    expect(await balanceOf(ctx.db, pocket)).toBe(100_000)

    // Detail spending on the pocket account is blocked while linked (PRD §10.5).
    await expectAppError(
      recordDetailEvent(ctx.db, {
        ...(await op('pocket-detail-expense')),
        kind: 'expense',
        accountId: pocket,
        amount: 20_000,
        occurredOn: '2026-01-21',
      }),
      'MODE_LOCKED',
    )
  })

  test('AC-09: non-spend transfer out is excluded from spending', async () => {
    const { bank, pocket, item } = await pocketSetup()
    await createTransfer(ctx.db, {
      ...(await op('fund')),
      fromAccountId: bank,
      toAccountId: pocket,
      amount: 1_500_000,
      occurredOn: '2026-01-05',
    })
    await createTransfer(ctx.db, {
      ...(await op('non-spend-out')),
      fromAccountId: pocket,
      toAccountId: bank,
      amount: 100_000,
      occurredOn: '2026-01-08',
    })
    const report = await saveSummaryReport(ctx.db, {
      ...(await op('pocket-report')),
      itemId: item,
      method: 'pocket',
      reportedRemaining: 100_000,
      baseRevision: 0,
      conditionDate: '2026-01-20',
    })
    expect(report.computedRealization).toBe(1_300_000)
    expect(await balanceOf(ctx.db, pocket)).toBe(100_000)
  })

  test('AC-10: negative realization is blocked with an explanation and no write', async () => {
    const { bank, pocket, item } = await pocketSetup()
    await createTransfer(ctx.db, {
      ...(await op('fund')),
      fromAccountId: bank,
      toAccountId: pocket,
      amount: 1_000_000,
      occurredOn: '2026-01-05',
    })
    const error = await expectAppError(
      saveSummaryReport(ctx.db, {
        ...(await op('negative-report')),
        itemId: item,
        method: 'pocket',
        reportedRemaining: 1_100_000,
        baseRevision: 0,
        conditionDate: '2026-01-20',
      }),
      'NEGATIVE_REALIZATION',
    )
    expect(error.status).toBe(422)
    expect(error.details).toMatchObject({ realization: -100_000 })
    expect(await countRows(ctx.db, 'summary_reports')).toBe(0)
    expect(await balanceOf(ctx.db, pocket)).toBe(1_000_000)
  })

  test('AC-26: correction replaces the previous applied delta exactly once', async () => {
    const { bank, pocket, item } = await pocketSetup()
    await createTransfer(ctx.db, {
      ...(await op('fund-1')),
      fromAccountId: bank,
      toAccountId: pocket,
      amount: 1_500_000,
      occurredOn: '2026-01-05',
    })
    await createTransfer(ctx.db, {
      ...(await op('fund-2')),
      fromAccountId: bank,
      toAccountId: pocket,
      amount: 200_000,
      occurredOn: '2026-01-10',
    })
    const first = await saveSummaryReport(ctx.db, {
      ...(await op('report-1')),
      itemId: item,
      method: 'pocket',
      reportedRemaining: 100_000,
      baseRevision: 0,
      conditionDate: '2026-01-20',
    })
    expect(first.computedRealization).toBe(1_600_000)
    expect(first.appliedAccountDelta).toBe(-1_600_000)
    expect(await balanceOf(ctx.db, pocket)).toBe(100_000)

    // Correction: remaining becomes 150k, realization 1.55m.
    const second = await saveSummaryReport(ctx.db, {
      ...(await op('report-2')),
      itemId: item,
      method: 'pocket',
      reportedRemaining: 150_000,
      baseRevision: 1,
      conditionDate: '2026-01-21',
    })
    expect(second.computedRealization).toBe(1_550_000)
    expect(second.appliedAccountDelta).toBe(-1_550_000)
    expect(second.adjustmentDelta).toBe(50_000)
    expect(await balanceOf(ctx.db, pocket)).toBe(150_000)

    const db = createDb(ctx.db)
    const events = await listFinancialEvents(db, ctx.householdId, { periodId: first.periodId })
    const adjustments = events.filter((event) => event.kind === 'adjustment')
    expect(adjustments).toHaveLength(2)
    const entries = await ctx.db
      .prepare(
        `SELECT ee.delta_amount AS delta FROM event_entries ee
         JOIN financial_events e ON e.id = ee.event_id
         WHERE e.household_id = ? AND e.kind = 'adjustment' ORDER BY e.created_at, e.rowid`,
      )
      .bind(ctx.householdId)
      .all<{ delta: number }>()
    expect(entries.results.map((row) => row.delta)).toEqual([-1_600_000, 50_000])
    const netApplied = entries.results.reduce((sum, row) => sum + row.delta, 0)
    expect(netApplied).toBe(-1_550_000)
    expect(netApplied).toBe(second.appliedAccountDelta)

    // Replay of the correction must not apply the +50k twice.
    const replay = await saveSummaryReport(ctx.db, {
      ...base(),
      operationId: second.operationId,
      itemId: item,
      method: 'pocket',
      reportedRemaining: 150_000,
      baseRevision: 1,
      conditionDate: '2026-01-21',
    })
    expect(replay).toEqual(second)
    expect(await balanceOf(ctx.db, pocket)).toBe(150_000)
    expect(await countRows(ctx.db, 'financial_events', 'kind = ?', ['adjustment'])).toBe(2)
  })

  test('AC-27: a backdated mutation flags the active snapshot needs_review without changing its result', async () => {
    const { bank, pocket, item } = await pocketSetup()
    await createTransfer(ctx.db, {
      ...(await op('fund-1')),
      fromAccountId: bank,
      toAccountId: pocket,
      amount: 1_500_000,
      occurredOn: '2026-01-05',
    })
    await createTransfer(ctx.db, {
      ...(await op('fund-2')),
      fromAccountId: bank,
      toAccountId: pocket,
      amount: 200_000,
      occurredOn: '2026-01-10',
    })
    const report = await saveSummaryReport(ctx.db, {
      ...(await op('report-1')),
      itemId: item,
      method: 'pocket',
      reportedRemaining: 100_000,
      baseRevision: 0,
      conditionDate: '2026-01-20',
    })
    expect(report.computedRealization).toBe(1_600_000)

    // Backdated transfer into the pocket account (before condition date).
    const backdated = await createTransfer(ctx.db, {
      ...(await op('backdated-transfer')),
      fromAccountId: bank,
      toAccountId: pocket,
      amount: 50_000,
      occurredOn: '2026-01-15',
    })
    expect(backdated.snapshotsMarkedNeedsReview).toEqual([report.reportId])

    const db = createDb(ctx.db)
    const reports = await listSummaryReports(db, ctx.householdId, item)
    const stored = reports.find((row) => row.id === report.reportId)
    expect(stored?.status).toBe('needs_review')
    // Stored realization and applied delta are untouched.
    expect(stored?.computedRealization).toBe(1_600_000)
    expect(stored?.appliedAccountDelta).toBe(-1_600_000)

    // A non-backdated mutation after the condition date does not flag it again.
    const forward = await recordDetailEvent(ctx.db, {
      ...(await op('income-after')),
      kind: 'income',
      accountId: bank,
      amount: 10_000,
      occurredOn: '2026-01-24',
    })
    expect(forward.snapshotsMarkedNeedsReview).toEqual([])
  })
})
