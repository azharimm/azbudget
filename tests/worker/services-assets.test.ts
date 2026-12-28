import { afterEach, describe, expect, test } from 'bun:test'
import { AppError } from '@/shared/errors'
import { computeNetWorth } from '@/domain'
import {
  borrowLiability,
  payLiability,
  purchaseAsset,
  recordAssetValuation,
} from '@/server/services'
import { createDb } from '@/server/db/client'
import {
  getAsset,
  getLiability,
  listAssetValuations,
  listFinancialEvents,
  listLiabilitySnapshots,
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

describe('assets (AC-19, AC-20)', () => {
  test('AC-20: buying a 1m asset moves cash to the asset; net worth does not increase', async () => {
    ctx = await createTestContext()
    const bank = await createAccount(ctx.db, {
      householdId: ctx.householdId,
      name: 'Bank',
      type: 'bank',
      openingBalance: 10_000_000,
    })
    const period = await createPeriod(ctx.db, { householdId: ctx.householdId, month: '2026-01' })
    const result = await purchaseAsset(ctx.db, {
      ...(await op('buy-asset')),
      accountId: bank,
      name: 'Motor',
      category: 'Kendaraan',
      amount: 1_000_000,
      occurredOn: '2026-01-15',
    })
    expect(result.status).toBe('posted')
    expect(result.assetValueAfter).toBe(1_000_000)
    expect(result.valuationId).not.toBeNull()
    expect(result.accountBalanceAfter).toBe(9_000_000)
    expect(result.periodId).toBe(period)
    expect(await balanceOf(ctx.db, bank)).toBe(9_000_000)

    const db = createDb(ctx.db)
    const asset = await getAsset(db, ctx.householdId, result.assetId)
    expect(asset?.name).toBe('Motor')
    const valuations = await listAssetValuations(db, ctx.householdId, result.assetId)
    expect(valuations).toHaveLength(1)
    expect(valuations[0]?.value).toBe(1_000_000)
    expect(valuations[0]?.valuedOn).toBe('2026-01-15')

    const events = await listFinancialEvents(db, ctx.householdId, { periodId: period })
    expect(events).toHaveLength(1)
    expect(events[0]?.kind).toBe('asset_purchase')
    const entries = await ctx.db
      .prepare('SELECT account_id AS accountId, asset_id AS assetId, delta_amount AS delta FROM event_entries WHERE event_id = ? ORDER BY delta_amount')
      .bind(result.eventId)
      .all<{ accountId: string | null; assetId: string | null; delta: number }>()
    expect(entries.results).toEqual([
      { accountId: bank, assetId: null, delta: -1_000_000 },
      { accountId: null, assetId: result.assetId, delta: 1_000_000 },
    ])

    // No income or expense event is created by an asset purchase.
    expect(await countRows(ctx.db, 'financial_events', "kind IN ('income','expense','refund','goal_use')")).toBe(0)

    const worth = computeNetWorth({
      accounts: [{ id: bank, cachedBalance: await balanceOf(ctx.db, bank) }],
      assets: [
        {
          id: result.assetId,
          valuations: valuations.map((valuation) => ({
            id: valuation.id,
            value: valuation.value,
            valuedOn: valuation.valuedOn,
            createdAt: valuation.createdAt,
          })),
        },
      ],
      liabilities: [],
    })
    expect(worth.totalAssets).toBe(10_000_000)
    expect(worth.netWorth).toBe(10_000_000)
  })

  test('AC-19: a valuation change updates history only, never cash/income/expense', async () => {
    ctx = await createTestContext()
    const bank = await createAccount(ctx.db, {
      householdId: ctx.householdId,
      name: 'Bank',
      type: 'bank',
      openingBalance: 10_000_000,
    })
    const purchase = await purchaseAsset(ctx.db, {
      ...(await op('buy-asset')),
      accountId: bank,
      name: 'Motor',
      category: 'Kendaraan',
      amount: 1_000_000,
      occurredOn: '2026-01-10',
    })
    const eventsBefore = await countRows(ctx.db, 'financial_events')
    const balanceBefore = await balanceOf(ctx.db, bank)

    const valuation = await recordAssetValuation(ctx.db, {
      ...(await op('valuation')),
      assetId: purchase.assetId,
      value: 1_200_000,
      valuedOn: '2026-01-20',
    })
    expect(valuation.previousValue).toBe(1_000_000)
    expect(valuation.valueChange).toBe(200_000)
    expect(valuation.netWorthDelta).toBe(200_000)
    expect(valuation.cashDelta).toBe(0)
    expect(valuation.income).toBe(0)
    expect(valuation.expense).toBe(0)
    expect(valuation.assetRevision).toBe(2)

    const db = createDb(ctx.db)
    const valuations = await listAssetValuations(db, ctx.householdId, purchase.assetId)
    expect(valuations.map((row) => row.value)).toEqual([1_000_000, 1_200_000])
    expect(await balanceOf(ctx.db, bank)).toBe(balanceBefore)
    expect(await countRows(ctx.db, 'financial_events')).toBe(eventsBefore)
    expect(await countRows(ctx.db, 'financial_events', "kind IN ('income','expense')")).toBe(0)

    // A second valuation computes change from the latest valuation.
    const next = await recordAssetValuation(ctx.db, {
      ...(await op('valuation-2')),
      assetId: purchase.assetId,
      value: 900_000,
      valuedOn: '2026-01-24',
    })
    expect(next.previousValue).toBe(1_200_000)
    expect(next.valueChange).toBe(-300_000)
    expect(next.netWorthDelta).toBe(-300_000)
  })

  test('future valuation dates are rejected and archived assets cannot be revalued', async () => {
    ctx = await createTestContext()
    const bank = await createAccount(ctx.db, {
      householdId: ctx.householdId,
      name: 'Bank',
      type: 'bank',
      openingBalance: 5_000_000,
    })
    const purchase = await purchaseAsset(ctx.db, {
      ...(await op('buy-asset')),
      accountId: bank,
      name: 'Laptop',
      category: 'Elektronik',
      amount: 2_000_000,
      occurredOn: '2026-01-10',
    })
    await expectAppError(
      recordAssetValuation(ctx.db, {
        ...(await op('future-valuation')),
        assetId: purchase.assetId,
        value: 2_500_000,
        valuedOn: '2026-01-26',
      }),
      'VALIDATION_ERROR',
    )
    await ctx.db.prepare("UPDATE assets SET status = 'archived' WHERE id = ?").bind(purchase.assetId).run()
    await expectAppError(
      recordAssetValuation(ctx.db, {
        ...(await op('archived-valuation')),
        assetId: purchase.assetId,
        value: 2_500_000,
        valuedOn: '2026-01-20',
      }),
      'VALIDATION_ERROR',
    )
    const db = createDb(ctx.db)
    expect(await listAssetValuations(db, ctx.householdId, purchase.assetId)).toHaveLength(1)
  })

  test('future-dated purchase is scheduled with no cash movement or valuation', async () => {
    ctx = await createTestContext()
    const bank = await createAccount(ctx.db, {
      householdId: ctx.householdId,
      name: 'Bank',
      type: 'bank',
      openingBalance: 5_000_000,
    })
    const result = await purchaseAsset(ctx.db, {
      ...(await op('future-buy')),
      accountId: bank,
      name: 'Sepeda',
      category: 'Kendaraan',
      amount: 1_500_000,
      occurredOn: '2026-02-10',
    })
    expect(result.status).toBe('scheduled')
    expect(result.valuationId).toBeNull()
    expect(result.assetValueAfter).toBe(0)
    expect(result.accountBalanceAfter).toBeNull()
    expect(await balanceOf(ctx.db, bank)).toBe(5_000_000)
    const db = createDb(ctx.db)
    expect(await listAssetValuations(db, ctx.householdId, result.assetId)).toHaveLength(0)
    const event = await ctx.db
      .prepare('SELECT status FROM financial_events WHERE id = ?')
      .bind(result.eventId)
      .first<{ status: string }>()
    expect(event?.status).toBe('scheduled')
  })

  test('pocket-linked account blocks asset purchase; replay is idempotent', async () => {
    ctx = await createTestContext()
    const bank = await createAccount(ctx.db, {
      householdId: ctx.householdId,
      name: 'Bank',
      type: 'bank',
      openingBalance: 5_000_000,
    })
    const period = await createPeriod(ctx.db, { householdId: ctx.householdId, month: '2026-01' })
    const pocket = await createAccount(ctx.db, {
      householdId: ctx.householdId,
      name: 'Kantong',
      type: 'pocket',
      openingBalance: 2_000_000,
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
      purchaseAsset(ctx.db, {
        ...(await op('pocket-buy')),
        accountId: pocket,
        name: 'Kursi',
        category: 'Rumah',
        amount: 200_000,
        occurredOn: '2026-01-15',
      }),
      'MODE_LOCKED',
    )
    expect(await countRows(ctx.db, 'assets')).toBe(0)

    const input = {
      ...(await op('buy-replay')),
      accountId: bank,
      name: 'Kursi',
      category: 'Rumah',
      amount: 200_000,
      occurredOn: '2026-01-15',
    }
    const first = await purchaseAsset(ctx.db, input)
    const replay = await purchaseAsset(ctx.db, input)
    expect(replay).toEqual(first)
    expect(await countRows(ctx.db, 'assets')).toBe(1)
    expect(await countRows(ctx.db, 'asset_valuations')).toBe(1)
    expect(await balanceOf(ctx.db, bank)).toBe(4_800_000)
  })
})

describe('liabilities (AC-21)', () => {
  async function liabilitySetup() {
    ctx = await createTestContext()
    const bank = await createAccount(ctx.db, {
      householdId: ctx.householdId,
      name: 'Bank',
      type: 'bank',
      openingBalance: 2_000_000,
    })
    const period = await createPeriod(ctx.db, { householdId: ctx.householdId, month: '2026-01' })
    const expenseItem = await createBudgetItem(ctx.db, {
      householdId: ctx.householdId,
      periodId: period,
      name: 'Bunga Pinjaman',
      kind: 'expense',
      plannedAmount: 500_000,
      mode: 'detail',
    })
    const summaryItem = await createBudgetItem(ctx.db, {
      householdId: ctx.householdId,
      periodId: period,
      name: 'Belanja Ringkas',
      kind: 'expense',
      plannedAmount: 500_000,
      mode: 'summary_total',
    })
    return { bank, period, expenseItem, summaryItem }
  }

  test('AC-21: borrowing is not income; principal payment is neutral; fee becomes spending', async () => {
    const { bank, period, expenseItem } = await liabilitySetup()
    const borrow = await borrowLiability(ctx.db, {
      ...(await op('borrow')),
      accountId: bank,
      name: 'Pinjaman Motor',
      amount: 5_000_000,
      occurredOn: '2026-01-05',
    })
    expect(borrow.status).toBe('posted')
    expect(borrow.liabilityBalanceAfter).toBe(5_000_000)
    expect(borrow.accountBalanceAfter).toBe(7_000_000)
    expect(await balanceOf(ctx.db, bank)).toBe(7_000_000)

    const db = createDb(ctx.db)
    const liability = await getLiability(db, ctx.householdId, borrow.liabilityId)
    expect(liability?.name as string | null | undefined).toBe('Pinjaman Motor')
    let snapshots = await listLiabilitySnapshots(db, ctx.householdId, borrow.liabilityId)
    expect(snapshots.map((row) => row.balance)).toEqual([5_000_000])
    let events = await listFinancialEvents(db, ctx.householdId, { periodId: period })
    expect(events.map((row) => row.kind).sort()).toEqual(['liability_borrow'])
    expect(await countRows(ctx.db, 'financial_events', "kind = 'income'")).toBe(0)
    expect(await countRows(ctx.db, 'event_entries', 'event_id = ?', [borrow.eventId])).toBe(2)

    const payment = await payLiability(ctx.db, {
      ...(await op('pay')),
      liabilityId: borrow.liabilityId,
      accountId: bank,
      principalAmount: 1_000_000,
      feeAmount: 50_000,
      occurredOn: '2026-01-20',
      budgetItemId: expenseItem,
      description: 'Cicilan pertama',
    })
    expect(payment.status).toBe('posted')
    expect(payment.principalAmount).toBe(1_000_000)
    expect(payment.feeAmount).toBe(50_000)
    expect(payment.feeEventId).not.toBeNull()
    expect(payment.accountBalanceAfter).toBe(5_950_000)
    expect(payment.liabilityBalanceAfter).toBe(4_000_000)
    expect(await balanceOf(ctx.db, bank)).toBe(5_950_000)

    snapshots = await listLiabilitySnapshots(db, ctx.householdId, borrow.liabilityId)
    expect(snapshots.map((row) => row.balance)).toEqual([5_000_000, 4_000_000])
    events = await listFinancialEvents(db, ctx.householdId, { periodId: period })
    const kinds = events.map((row) => row.kind).sort()
    expect(kinds).toEqual(['expense', 'liability_borrow', 'liability_payment'])
    const feeEvent = events.find((row) => row.kind === 'expense')
    expect(feeEvent?.id ?? null).toBe(payment.feeEventId)
    expect(feeEvent?.budgetItemId ?? null).toBe(expenseItem)
    expect(feeEvent?.description ?? '').toContain('Cicilan pertama')
    expect(feeEvent?.status).toBe('posted')
    const feeEntry = await ctx.db
      .prepare('SELECT account_id AS accountId, delta_amount AS delta FROM event_entries WHERE event_id = ?')
      .bind(payment.feeEventId)
      .first<{ accountId: string; delta: number }>()
    expect(feeEntry).toEqual({ accountId: bank, delta: -50_000 })

    // Net worth: cash 5.95m - liability 4m = 1.95m, i.e. initial 2m minus the 50k fee only.
    const worth = computeNetWorth({
      accounts: [{ id: bank, cachedBalance: await balanceOf(ctx.db, bank) }],
      assets: [],
      liabilities: [
        {
          id: borrow.liabilityId,
          snapshots: snapshots.map((row) => ({
            id: row.id,
            balance: row.balance,
            valuedOn: row.valuedOn,
            createdAt: row.createdAt,
          })),
        },
      ],
    })
    expect(worth.netWorth).toBe(1_950_000)
  })

  test('principal above outstanding, wrong item mode, and fee-less item link are rejected', async () => {
    const { bank, expenseItem, summaryItem } = await liabilitySetup()
    const borrow = await borrowLiability(ctx.db, {
      ...(await op('borrow')),
      accountId: bank,
      name: 'Pinjaman',
      amount: 1_000_000,
      occurredOn: '2026-01-05',
    })
    await expectAppError(
      payLiability(ctx.db, {
        ...(await op('overpay')),
        liabilityId: borrow.liabilityId,
        accountId: bank,
        principalAmount: 1_000_001,
        occurredOn: '2026-01-20',
      }),
      'VALIDATION_ERROR',
    )
    await expectAppError(
      payLiability(ctx.db, {
        ...(await op('summary-fee')),
        liabilityId: borrow.liabilityId,
        accountId: bank,
        principalAmount: 100_000,
        feeAmount: 10_000,
        occurredOn: '2026-01-20',
        budgetItemId: summaryItem,
      }),
      'MODE_LOCKED',
    )
    await expectAppError(
      payLiability(ctx.db, {
        ...(await op('no-fee-item')),
        liabilityId: borrow.liabilityId,
        accountId: bank,
        principalAmount: 100_000,
        occurredOn: '2026-01-20',
        budgetItemId: expenseItem,
      }),
      'VALIDATION_ERROR',
    )
    expect(await countRows(ctx.db, 'liability_snapshots')).toBe(1)
    expect(await countRows(ctx.db, 'financial_events')).toBe(1)
  })

  test('future-dated borrow/payment are scheduled with no balance or snapshot change', async () => {
    const { bank } = await liabilitySetup()
    const borrow = await borrowLiability(ctx.db, {
      ...(await op('future-borrow')),
      accountId: bank,
      name: 'Pinjaman Februari',
      amount: 3_000_000,
      occurredOn: '2026-02-01',
    })
    expect(borrow.status).toBe('scheduled')
    expect(borrow.snapshotId).toBeNull()
    expect(borrow.liabilityBalanceAfter).toBe(0)
    expect(borrow.accountBalanceAfter).toBeNull()
    expect(await balanceOf(ctx.db, bank)).toBe(2_000_000)
    expect(await countRows(ctx.db, 'liability_snapshots')).toBe(0)

    const postedBorrow = await borrowLiability(ctx.db, {
      ...(await op('posted-borrow')),
      accountId: bank,
      name: 'Pinjaman Januari',
      amount: 1_000_000,
      occurredOn: '2026-01-10',
    })
    expect(postedBorrow.status).toBe('posted')
    expect(await balanceOf(ctx.db, bank)).toBe(3_000_000)

    const payment = await payLiability(ctx.db, {
      ...(await op('future-pay')),
      liabilityId: postedBorrow.liabilityId,
      accountId: bank,
      principalAmount: 500_000,
      feeAmount: 25_000,
      occurredOn: '2026-02-10',
    })
    expect(payment.status).toBe('scheduled')
    expect(payment.snapshotId).toBeNull()
    expect(payment.accountBalanceAfter).toBeNull()
    expect(payment.liabilityBalanceAfter).toBe(1_000_000)
    expect(await balanceOf(ctx.db, bank)).toBe(3_000_000)
    expect(await countRows(ctx.db, 'liability_snapshots')).toBe(1)
  })

  test('pocket-linked account blocks liability payment; replay is idempotent', async () => {
    const { bank, period, expenseItem } = await liabilitySetup()
    const borrow = await borrowLiability(ctx.db, {
      ...(await op('borrow')),
      accountId: bank,
      name: 'Pinjaman',
      amount: 2_000_000,
      occurredOn: '2026-01-05',
    })
    const pocket = await createAccount(ctx.db, {
      householdId: ctx.householdId,
      name: 'Kantong',
      type: 'pocket',
      openingBalance: 1_000_000,
    })
    await createBudgetItem(ctx.db, {
      householdId: ctx.householdId,
      periodId: period,
      name: 'Belanja Kantong',
      kind: 'expense',
      plannedAmount: 500_000,
      mode: 'summary_pocket',
      pocketAccountId: pocket,
    })
    await expectAppError(
      payLiability(ctx.db, {
        ...(await op('pocket-pay')),
        liabilityId: borrow.liabilityId,
        accountId: pocket,
        principalAmount: 100_000,
        occurredOn: '2026-01-20',
      }),
      'MODE_LOCKED',
    )

    const input = {
      ...(await op('pay-replay')),
      liabilityId: borrow.liabilityId,
      accountId: bank,
      principalAmount: 500_000,
      feeAmount: 10_000,
      occurredOn: '2026-01-20',
      budgetItemId: expenseItem,
    }
    const first = await payLiability(ctx.db, input)
    const replay = await payLiability(ctx.db, input)
    expect(replay).toEqual(first)
    expect(await countRows(ctx.db, 'financial_events', "kind = 'liability_payment'")).toBe(1)
    expect(await countRows(ctx.db, 'financial_events', "kind = 'expense'")).toBe(1)
    expect(await balanceOf(ctx.db, bank)).toBe(3_490_000)
  })
})
