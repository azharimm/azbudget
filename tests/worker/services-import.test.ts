import { afterEach, describe, expect, test } from 'bun:test'
import { AppError } from '@/shared/errors'
import { importBackup } from '@/server/services'
import type { ImportBackupDataParsed } from '@/shared/inputs'
import { createDb } from '@/server/db/client'
import { listChangeLogSince, listFinancialEvents } from '@/server/db/queries'
import {
  countRows,
  createTestContext,
  FIXTURE_NOW,
  fixtureUuid,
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

interface ImportIds {
  period: string
  bank: string
  itemDetail: string
  itemSummary: string
  expenseEvent: string
  expenseEntry: string
  goal: string
  allocation: string
  allocationEvent: string
  report: string
  revision: string
  funding: string
  reconciliation: string
  asset: string
  assetValuation1: string
  assetValuation2: string
  liability: string
  liabilitySnapshot1: string
  liabilitySnapshot2: string
  review: string
}

interface ImportFixture {
  data: ImportBackupDataParsed
  ids: ImportIds
}

function buildImportData(householdId: string, userId: string): ImportFixture {
  const now = FIXTURE_NOW
  const ids: ImportIds = {
    period: fixtureUuid(1001),
    bank: fixtureUuid(1002),
    itemDetail: fixtureUuid(1003),
    itemSummary: fixtureUuid(1004),
    expenseEvent: fixtureUuid(1005),
    expenseEntry: fixtureUuid(1006),
    goal: fixtureUuid(1007),
    allocation: fixtureUuid(1008),
    allocationEvent: fixtureUuid(1009),
    report: fixtureUuid(1010),
    revision: fixtureUuid(1011),
    funding: fixtureUuid(1012),
    reconciliation: fixtureUuid(1013),
    asset: fixtureUuid(1014),
    assetValuation1: fixtureUuid(1015),
    assetValuation2: fixtureUuid(1016),
    liability: fixtureUuid(1017),
    liabilitySnapshot1: fixtureUuid(1018),
    liabilitySnapshot2: fixtureUuid(1019),
    review: fixtureUuid(1020),
  }
  const data: ImportBackupDataParsed = {
    budgetPeriods: [
      {
        id: ids.period,
        householdId,
        month: '2026-01',
        status: 'active',
        closedAt: null,
        closedBy: null,
        closeCompleteness: null,
        reopenCount: 0,
        revision: 1,
        createdAt: now,
        updatedAt: now,
      },
    ],
    accounts: [
      {
        id: ids.bank,
        householdId,
        name: 'Bank',
        type: 'bank',
        providerId: null,
        providerName: null,
        isDedicatedPocket: false,
        ownerUserId: userId,
        openingBalance: 5_000_000,
        openingDate: '2026-01-01',
        cachedBalance: 4_850_000,
        lastCheckedAt: null,
        status: 'active',
        archivedAt: null,
        sortOrder: 0,
        revision: 2,
        createdAt: now,
        updatedAt: now,
      },
    ],
    budgetItems: [
      {
        id: ids.itemDetail,
        householdId,
        periodId: ids.period,
        name: 'Transportasi',
        kind: 'expense',
        ownerUserId: null,
        plannedAmount: 500_000,
        note: null,
        mode: 'detail',
        pocketAccountId: null,
        goalId: null,
        sortOrder: 0,
        revision: 1,
        reportRevision: 0,
        createdAt: now,
        updatedAt: now,
      },
      {
        id: ids.itemSummary,
        householdId,
        periodId: ids.period,
        name: 'Belanja',
        kind: 'expense',
        ownerUserId: null,
        plannedAmount: 1_000_000,
        note: null,
        mode: 'summary_total',
        pocketAccountId: null,
        goalId: null,
        sortOrder: 1,
        revision: 1,
        reportRevision: 1,
        createdAt: now,
        updatedAt: now,
      },
    ],
    budgetRevisions: [
      {
        id: ids.revision,
        householdId,
        itemId: ids.itemDetail,
        beforeAmount: 500_000,
        afterAmount: 600_000,
        reason: 'Tambah transportasi',
        createdBy: userId,
        createdAt: now,
        operationId: 'seed-revision-op',
      },
    ],
    fundingRecords: [
      {
        id: ids.funding,
        householdId,
        periodId: ids.period,
        itemId: ids.itemDetail,
        amount: 500_000,
        sourceType: 'account_transfer',
        sourceAccountId: ids.bank,
        sourceEventId: null,
        occurredOn: '2026-01-02',
        note: null,
        createdBy: userId,
        createdAt: now,
        operationId: 'seed-funding-op',
      },
    ],
    summaryReports: [
      {
        id: ids.report,
        householdId,
        periodId: ids.period,
        itemId: ids.itemSummary,
        method: 'total',
        reportedTotal: 600_000,
        reportedRemaining: null,
        conditionDate: '2026-01-20',
        note: null,
        status: 'active',
        computedRealization: 600_000,
        appliedAccountDelta: 0,
        baseReportId: null,
        revision: 1,
        createdBy: userId,
        createdAt: now,
        supersededAt: null,
      },
    ],
    financialEvents: [
      {
        id: ids.expenseEvent,
        householdId,
        periodId: ids.period,
        kind: 'expense',
        occurredOn: '2026-01-05',
        description: 'Bensin',
        note: null,
        budgetItemId: ids.itemDetail,
        refundOfEventId: null,
        goalId: null,
        status: 'posted',
        createdBy: userId,
        createdAt: now,
        updatedAt: now,
        revision: 1,
        operationId: 'seed-expense-op',
      },
    ],
    eventEntries: [
      {
        id: ids.expenseEntry,
        eventId: ids.expenseEvent,
        householdId,
        accountId: ids.bank,
        assetId: null,
        liabilityId: null,
        deltaAmount: -150_000,
      },
    ],
    accountReconciliations: [
      {
        id: ids.reconciliation,
        householdId,
        accountId: ids.bank,
        checkedOn: '2026-01-10',
        recordedBalance: 4_850_000,
        actualBalance: 4_850_000,
        difference: 0,
        adjustmentEventId: null,
        note: null,
        createdBy: userId,
        createdAt: now,
        operationId: 'seed-reconciliation-op',
      },
    ],
    goals: [
      {
        id: ids.goal,
        householdId,
        name: 'Rumah',
        targetAmount: 10_000_000,
        targetDate: null,
        ownerUserId: null,
        note: null,
        status: 'active',
        completedAt: null,
        revision: 1,
        createdAt: now,
        updatedAt: now,
      },
    ],
    goalAllocations: [
      {
        id: ids.allocation,
        householdId,
        goalId: ids.goal,
        accountId: ids.bank,
        amount: 1_000_000,
        status: 'active',
        createdBy: userId,
        createdAt: now,
        releasedAt: null,
        operationId: 'seed-allocation-op',
        revision: 1,
      },
    ],
    goalAllocationEvents: [
      {
        id: ids.allocationEvent,
        householdId,
        goalId: ids.goal,
        allocationId: ids.allocation,
        accountId: ids.bank,
        kind: 'allocate',
        amount: 1_000_000,
        eventId: null,
        note: null,
        createdBy: userId,
        createdAt: now,
      },
    ],
    assets: [
      {
        id: ids.asset,
        householdId,
        name: 'Motor',
        category: 'Kendaraan',
        ownerUserId: null,
        note: null,
        status: 'active',
        revision: 2,
        createdAt: now,
        updatedAt: now,
      },
    ],
    assetValuations: [
      {
        id: ids.assetValuation1,
        assetId: ids.asset,
        householdId,
        value: 1_000_000,
        valuedOn: '2026-01-05',
        note: null,
        createdBy: userId,
        createdAt: now,
      },
      {
        id: ids.assetValuation2,
        assetId: ids.asset,
        householdId,
        value: 1_200_000,
        valuedOn: '2026-01-20',
        note: null,
        createdBy: userId,
        createdAt: now,
      },
    ],
    liabilities: [
      {
        id: ids.liability,
        householdId,
        name: 'Pinjaman',
        note: null,
        status: 'active',
        revision: 2,
        createdAt: now,
        updatedAt: now,
      },
    ],
    liabilitySnapshots: [
      {
        id: ids.liabilitySnapshot1,
        liabilityId: ids.liability,
        householdId,
        balance: 5_000_000,
        valuedOn: '2026-01-05',
        note: null,
        createdBy: userId,
        createdAt: now,
      },
      {
        id: ids.liabilitySnapshot2,
        liabilityId: ids.liability,
        householdId,
        balance: 4_000_000,
        valuedOn: '2026-01-20',
        note: null,
        createdBy: userId,
        createdAt: now,
      },
    ],
    monthlyReviews: [
      {
        id: ids.review,
        householdId,
        periodId: ids.period,
        checklistJson: '{"checked":[]}',
        note: null,
        completeness: 0.5,
        createdBy: userId,
        updatedAt: now,
        revision: 1,
      },
    ],
    reviewAcknowledgements: [
      {
        periodId: ids.period,
        userId,
        reviewRevision: 1,
        acknowledgedAt: now,
      },
    ],
  }
  return { data, ids }
}

describe('atomic backup import (AC-28, AC-29)', () => {
  test('imports all rows into an empty household and is idempotent on retry', async () => {
    ctx = await createTestContext()
    const { data, ids } = buildImportData(ctx.householdId, ctx.userAId)
    const input = { ...(await op('import')), data }
    const result = await importBackup(ctx.db, input)
    expect(result.totalRows).toBeGreaterThan(0)
    expect(result.counts.budgetPeriods).toBe(1)
    expect(result.counts.accounts).toBe(1)
    expect(result.counts.financialEvents).toBe(1)
    expect(result.counts.summaryReports).toBe(1)
    expect(result.counts.goalAllocations).toBe(1)
    expect(result.counts.assetValuations).toBe(2)
    expect(result.counts.liabilitySnapshots).toBe(2)

    const db = createDb(ctx.db)
    const events = await listFinancialEvents(db, ctx.householdId)
    expect(events).toHaveLength(1)
    expect(events[0]?.id).toBe(ids.expenseEvent)
    expect(await countRows(ctx.db, 'event_entries', 'id = ?', [ids.expenseEntry])).toBe(1)
    expect(await countRows(ctx.db, 'budget_revisions', 'id = ?', [ids.revision])).toBe(1)
    expect(await countRows(ctx.db, 'funding_records', 'id = ?', [ids.funding])).toBe(1)
    expect(await countRows(ctx.db, 'goal_allocations', 'id = ?', [ids.allocation])).toBe(1)
    expect(await countRows(ctx.db, 'asset_valuations', 'asset_id = ?', [ids.asset])).toBe(2)
    expect(await countRows(ctx.db, 'liability_snapshots', 'liability_id = ?', [ids.liability])).toBe(2)
    expect(await countRows(ctx.db, 'review_acknowledgements', 'period_id = ?', [ids.period])).toBe(1)
    expect(await countRows(ctx.db, 'sync_operations', "entity_type = 'backup_import'")).toBe(1)
    expect(await countRows(ctx.db, 'audit_events', "action = 'backup.import'")).toBe(1)

    const balance = await ctx.db
      .prepare('SELECT cached_balance AS balance FROM accounts WHERE id = ?')
      .bind(ids.bank)
      .first<{ balance: number }>()
    expect(balance?.balance).toBe(4_850_000)

    const changeLog = await listChangeLogSince(db, ctx.householdId, 0)
    const expectedLogRows = result.totalRows - (result.counts.eventEntries ?? 0) - (result.counts.reviewAcknowledgements ?? 0)
    expect(changeLog.length).toBe(expectedLogRows)
    expect(changeLog.some((row) => row.entityType === 'financial_event' && row.entityId === ids.expenseEvent)).toBe(true)

    // Same operation id replays the stored result without inserting again.
    const replay = await importBackup(ctx.db, input)
    expect(replay).toEqual(result)
    expect(await countRows(ctx.db, 'financial_events')).toBe(1)
    expect(await countRows(ctx.db, 'audit_events', "action = 'backup.import'")).toBe(1)

    // A different operation id cannot import into a non-empty household.
    await expectAppError(importBackup(ctx.db, { ...(await op('import-again')), data }), 'CONFLICT')
  })

  test('AC-29: constraint failure rolls back the whole import, including the guard row', async () => {
    ctx = await createTestContext()
    const { data, ids } = buildImportData(ctx.householdId, ctx.userAId)
    // Two current reports for the same item violate the partial unique index.
    const duplicateCurrent = {
      ...data,
      summaryReports: [
        ...(data.summaryReports ?? []),
        {
          ...(data.summaryReports ?? [])[0]!,
          id: fixtureUuid(1099),
          revision: 2,
        },
      ],
    }
    const failedOp = `op-import-fail-${crypto.randomUUID()}`
    await expectAppError(
      importBackup(ctx.db, { ...base(), operationId: failedOp, data: duplicateCurrent }),
      'VALIDATION_ERROR',
    )

    for (const table of [
      'budget_periods',
      'accounts',
      'budget_items',
      'financial_events',
      'event_entries',
      'summary_reports',
      'goals',
      'goal_allocations',
      'assets',
      'asset_valuations',
      'liabilities',
      'liability_snapshots',
      'monthly_reviews',
      'review_acknowledgements',
      'audit_events',
    ]) {
      expect(await countRows(ctx.db, table)).toBe(0)
    }
    expect(await countRows(ctx.db, 'sync_operations')).toBe(0)
    expect(await countRows(ctx.db, 'change_log')).toBe(0)
    expect(await countRows(ctx.db, 'accounts', 'id = ?', [ids.bank])).toBe(0)

    // After a rollback the same operation id can be retried with corrected data.
    const success = await importBackup(ctx.db, { ...base(), operationId: failedOp, data })
    expect(success.operationId).toBe(failedOp)
    expect(await countRows(ctx.db, 'financial_events')).toBe(1)
  })

  test('AC-29: trigger violation during entry insert rolls back the batch', async () => {
    ctx = await createTestContext()
    const { data, ids } = buildImportData(ctx.householdId, ctx.userAId)
    const pocket = fixtureUuid(1050)
    const pocketItem = fixtureUuid(1051)
    const pocketEntry = fixtureUuid(1052)
    const broken: ImportBackupDataParsed = {
      ...data,
      accounts: [
        ...(data.accounts ?? []),
        {
          id: pocket,
          householdId: ctx.householdId,
          name: 'Kantong',
          type: 'bank',
          providerId: null,
          providerName: null,
          isDedicatedPocket: true,
          ownerUserId: null,
          openingBalance: 1_000_000,
          openingDate: '2026-01-01',
          cachedBalance: 850_000,
          lastCheckedAt: null,
          status: 'active',
          archivedAt: null,
          sortOrder: 1,
          revision: 1,
          createdAt: FIXTURE_NOW,
          updatedAt: FIXTURE_NOW,
        },
      ],
      budgetItems: [
        ...(data.budgetItems ?? []),
        {
          id: pocketItem,
          householdId: ctx.householdId,
          periodId: ids.period,
          name: 'Belanja Kantong',
          kind: 'expense',
          ownerUserId: null,
          plannedAmount: 500_000,
          note: null,
          mode: 'summary_pocket',
          pocketAccountId: pocket,
          goalId: null,
          sortOrder: 2,
          revision: 1,
          reportRevision: 0,
          createdAt: FIXTURE_NOW,
          updatedAt: FIXTURE_NOW,
        },
      ],
      eventEntries: [
        ...(data.eventEntries ?? []),
        {
          id: pocketEntry,
          eventId: ids.expenseEvent,
          householdId: ctx.householdId,
          accountId: pocket,
          assetId: null,
          liabilityId: null,
          deltaAmount: -150_000,
        },
      ],
    }
    await expectAppError(
      importBackup(ctx.db, { ...(await op('import-trigger')), data: broken }),
      'MODE_LOCKED',
    )
    expect(await countRows(ctx.db, 'financial_events')).toBe(0)
    expect(await countRows(ctx.db, 'event_entries')).toBe(0)
    expect(await countRows(ctx.db, 'accounts')).toBe(0)
    expect(await countRows(ctx.db, 'sync_operations')).toBe(0)
  })

  test('malformed references and cross-household rows are rejected before any write', async () => {
    ctx = await createTestContext()
    const { data, ids } = buildImportData(ctx.householdId, ctx.userAId)
    const badAck: ImportBackupDataParsed = {
      ...data,
      reviewAcknowledgements: [
        { periodId: fixtureUuid(9999), userId: ctx.userAId, reviewRevision: 1, acknowledgedAt: FIXTURE_NOW },
      ],
    }
    await expectAppError(
      importBackup(ctx.db, { ...(await op('import-bad-ack')), data: badAck }),
      'VALIDATION_ERROR',
    )

    const foreignAccount: ImportBackupDataParsed = {
      ...data,
      accounts: data.accounts?.map((row) => ({ ...row, householdId: fixtureUuid(8888) })),
    }
    await expectAppError(
      importBackup(ctx.db, { ...(await op('import-foreign')), data: foreignAccount }),
      'VALIDATION_ERROR',
    )

    const badEvent: ImportBackupDataParsed = {
      ...data,
      financialEvents: data.financialEvents?.map((row) => ({
        ...row,
        refundOfEventId: fixtureUuid(7777),
      })),
    }
    await expectAppError(
      importBackup(ctx.db, { ...(await op('import-bad-ref')), data: badEvent }),
      'VALIDATION_ERROR',
    )
    expect(await countRows(ctx.db, 'accounts')).toBe(0)
    expect(await countRows(ctx.db, 'financial_events')).toBe(0)
    expect(await countRows(ctx.db, 'sync_operations')).toBe(0)
    // Valid ids are untouched by the rejected attempts.
    expect(await countRows(ctx.db, 'budget_periods', 'id = ?', [ids.period])).toBe(0)
  })
})
