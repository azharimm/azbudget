import { describe, expect, test } from 'bun:test'
import {
  AppError,
  assertAllocationCapacity,
  assertDateChangeAllowed,
  assertGoalAcceptsAllocation,
  assertItemAllowsDetailEvent,
  assertModeChangeAllowed,
  assertPeriodOpen,
  assertPocketAccountAllowsEvent,
  assertReportMethodMatchesMode,
  assertRevisionChain,
  assertSingleRealizationSource,
  assetPurchaseEffect,
  assessAccountAllocation,
  buildAssetPurchaseEntries,
  buildLiabilityBorrowEntries,
  buildLiabilityPaymentEntries,
  buildTransferEntries,
  classifyGoalDeposit,
  classifyPocketMovement,
  computeAccountBalance,
  computeBudget,
  computeDetailRealization,
  computeFundingStatus,
  computeGoalProgress,
  computeNetWorth,
  computePlanTotals,
  cumulativeReportDelta,
  daysBetweenDates,
  isReportStale,
  itemHasRealizationRecords,
  latestAssetValue,
  latestValuation,
  liabilityBorrowEffect,
  liabilityPaymentEffect,
  planAllocationRelease,
  planAllocationUse,
  planPocketReportApplication,
  previewPocketRealization,
  realizeDetail,
  reportFreshness,
  resolveEventStatus,
  resolveSummaryRealization,
  revisionDelta,
  shouldMarkSnapshotNeedsReview,
  sumRevisions,
  valuationEffect,
  assertEntryShape,
  assertEventShape,
  addMonths,
  monthBounds,
  buildPeriodSummary,
  type DetailEventLike,
  type SummaryReportLike,
} from '@/domain'
import { formatRupiah } from '@/shared/format'
import {
  SCENARIO_AC,
  SCENARIO_S01,
  SCENARIO_S02,
  SCENARIO_S05,
  SCENARIO_S06,
} from '../fixtures'

function expectAppError(fn: () => unknown, code: string): AppError {
  try {
    fn()
  } catch (error) {
    expect(error).toBeInstanceOf(AppError)
    expect((error as AppError).code as string).toBe(code)
    return error as AppError
  }
  throw new Error(`Expected AppError ${code}`)
}

const report = (overrides: Partial<SummaryReportLike> & { id: string }): SummaryReportLike => ({
  method: 'total',
  status: 'active',
  revision: 1,
  computedRealization: 0,
  reportedTotal: null,
  reportedRemaining: null,
  conditionDate: '2026-01-20',
  createdAt: '2026-01-20T10:00:00.000Z',
  ...overrides,
})

describe('budget and revisions (PRD §10.1, AC-04, AC-08, S-03)', () => {
  test('AC-04: planned 500k with 150k realization gives 350k remaining', () => {
    const budget = computeBudget({ plannedAmount: 500_000, realizedAmount: 150_000 })
    expect(budget.currentBudget).toBe(500_000)
    expect(budget.varianceToPlan).toBe(350_000)
    expect(budget.varianceToCurrent).toBe(350_000)
    expect(budget.overPlan).toBe(false)
    expect(budget.overCurrent).toBe(false)
  })

  test('AC-08 / S-03: revision to 1.7m with 1.6m realization', () => {
    const revisions = [{ beforeAmount: 1_500_000, afterAmount: 1_700_000 }]
    expect(revisionDelta(revisions[0]!)).toBe(200_000)
    expect(sumRevisions(1_500_000, revisions)).toBe(200_000)
    const budget = computeBudget({
      plannedAmount: 1_500_000,
      revisions,
      realizedAmount: 1_600_000,
    })
    expect(budget.currentBudget).toBe(1_700_000)
    expect(budget.varianceToPlan).toBe(-100_000)
    expect(budget.varianceToCurrent).toBe(100_000)
    expect(budget.overPlan).toBe(true)
    expect(budget.overCurrent).toBe(false)
  })

  test('revision chain must be continuous starting from the original plan', () => {
    expect(() =>
      assertRevisionChain(1_500_000, [
        { beforeAmount: 1_500_000, afterAmount: 1_700_000 },
        { beforeAmount: 1_700_000, afterAmount: 1_600_000 },
      ]),
    ).not.toThrow()
    const error = expectAppError(
      () => assertRevisionChain(1_500_000, [{ beforeAmount: 1_400_000, afterAmount: 1_700_000 }]),
      'VALIDATION_ERROR',
    )
    expect(error.details).toMatchObject({ expectedBefore: 1_500_000, actualBefore: 1_400_000 })
  })

  test('funding records never change budget or revision math', () => {
    const funding = computeFundingStatus({
      currentBudget: 1_500_000,
      records: [{ amount: 1_500_000, sourceType: 'account_transfer' }, { amount: 200_000, sourceType: 'new_income' }],
    })
    expect(funding.fundedAmount).toBe(1_700_000)
    expect(funding.gap).toBe(0)
    expect(funding.surplus).toBe(200_000)
    expect(funding.fullyFunded).toBe(true)
    const budget = computeBudget({ plannedAmount: 1_500_000, realizedAmount: 1_600_000 })
    expect(budget.varianceToCurrent).toBe(-100_000)
  })

  test('goal deposit plans are separated from consumption totals', () => {
    const totals = computePlanTotals(
      [
        { kind: 'expense', plannedAmount: 1_500_000 },
        { kind: 'allowance', plannedAmount: 500_000 },
        { kind: 'goal_deposit', plannedAmount: 2_000_000 },
      ],
      5_000_000,
    )
    expect(totals.consumptionPlan).toBe(2_000_000)
    expect(totals.goalDepositPlan).toBe(2_000_000)
    expect(totals.totalPlan).toBe(4_000_000)
    expect(totals.unallocatedIncome).toBe(1_000_000)
    expect(totals.exceedsPlannedIncome).toBe(false)
  })
})

describe('detail realization (PRD §10.2, AC-04, S-01)', () => {
  const events: DetailEventLike[] = [
    {
      id: 'e1',
      kind: 'expense',
      status: 'posted',
      occurredOn: '2026-01-05',
      budgetItemId: 'item-1',
      amount: 100_000,
    },
    {
      id: 'e2',
      kind: 'expense',
      status: 'posted',
      occurredOn: '2026-01-06',
      budgetItemId: 'item-1',
      amount: 50_000,
    },
    {
      id: 't1',
      kind: 'transfer',
      status: 'posted',
      occurredOn: '2026-01-07',
      budgetItemId: 'item-1',
      amount: 200_000,
    },
    {
      id: 's1',
      kind: 'expense',
      status: 'scheduled',
      occurredOn: '2026-02-01',
      budgetItemId: 'item-1',
      amount: 75_000,
    },
    {
      id: 'other',
      kind: 'expense',
      status: 'posted',
      occurredOn: '2026-01-08',
      budgetItemId: 'item-2',
      amount: 90_000,
    },
  ]

  test('S-01 / AC-04: 100k + 50k expenses = 150k realization; transfers and scheduled ignored', () => {
    const detail = computeDetailRealization({
      budgetItemId: 'item-1',
      periodMonth: '2026-01',
      events,
    })
    expect(detail.grossExpense).toBe(150_000)
    expect(detail.validRefunds).toBe(0)
    expect(detail.realization).toBe(SCENARIO_S01.expectedRealization)
    expect(detail.expenseEventIds).toEqual(['e1', 'e2'])
    expect(realizeDetail({ budgetItemId: 'item-1', periodMonth: '2026-01', events })).toBe(150_000)
  })

  test('valid refunds reduce realization; refunds from another item or month are ignored', () => {
    const withRefunds: DetailEventLike[] = [
      ...events,
      {
        id: 'r1',
        kind: 'refund',
        status: 'posted',
        occurredOn: '2026-01-09',
        budgetItemId: 'item-1',
        refundOfEventId: 'e1',
        amount: 40_000,
      },
      {
        id: 'r2',
        kind: 'refund',
        status: 'posted',
        occurredOn: '2026-01-10',
        budgetItemId: 'item-1',
        refundOfEventId: 'other',
        amount: 10_000,
      },
      {
        id: 'r3',
        kind: 'refund',
        status: 'posted',
        occurredOn: '2026-02-01',
        budgetItemId: 'item-1',
        refundOfEventId: 'e1',
        amount: 5_000,
      },
      {
        id: 'r4',
        kind: 'refund',
        status: 'scheduled',
        occurredOn: '2026-01-11',
        budgetItemId: 'item-1',
        refundOfEventId: 'e1',
        amount: 7_000,
      },
    ]
    const detail = computeDetailRealization({
      budgetItemId: 'item-1',
      periodMonth: '2026-01',
      events: withRefunds,
    })
    expect(detail.grossExpense).toBe(150_000)
    expect(detail.validRefunds).toBe(40_000)
    expect(detail.realization).toBe(110_000)
    expect(detail.refundEventIds).toEqual(['r1'])
    expect(detail.invalidRefundEventIds).toEqual(['r2'])
  })
})

describe('summary reports (PRD §10.3, §10.6, AC-05, AC-13, AC-14, AC-26)', () => {
  test('AC-05 / S-02: 600k then 850k cumulative reports yield 850k, never 1.45m', () => {
    const v1 = report({
      id: 'r1',
      status: 'superseded',
      revision: 1,
      reportedTotal: 600_000,
      createdAt: '2026-01-10T10:00:00.000Z',
    })
    const v2 = report({ id: 'r2', status: 'active', revision: 2, reportedTotal: 850_000 })
    const resolved = resolveSummaryRealization([v1, v2])
    expect(resolved.status).toBe('reported')
    expect(resolved.realization).toBe(SCENARIO_S02.expectedRealization)
    expect(resolved.realization).not.toBe(1_450_000)
    expect(cumulativeReportDelta(600_000, 850_000)).toBe(250_000)
  })

  test('AC-13: an item without a current report is not_reported (null), never zero', () => {
    const resolved = resolveSummaryRealization([])
    expect(resolved).toEqual({ status: 'not_reported', realization: null, method: null, report: null })
    const supersededOnly = resolveSummaryRealization([
      report({ id: 'r1', status: 'superseded', reportedTotal: 600_000 }),
    ])
    expect(supersededOnly.realization).toBeNull()
  })

  test('two current reports for one item are rejected as a data error', () => {
    expectAppError(
      () =>
        resolveSummaryRealization([
          report({ id: 'r1', reportedTotal: 600_000 }),
          report({ id: 'r2', reportedTotal: 850_000, status: 'needs_review' }),
        ]),
      'VALIDATION_ERROR',
    )
  })

  test('a needs_review snapshot keeps its stored realization with a review status', () => {
    const resolved = resolveSummaryRealization([
      report({ id: 'r1', status: 'needs_review', reportedTotal: 850_000 }),
    ])
    expect(resolved.status).toBe('needs_review')
    expect(resolved.realization).toBe(850_000)
  })

  test('AC-14: report method must match the locked item mode', () => {
    expect(() =>
      assertReportMethodMatchesMode({ itemKind: 'expense', mode: 'summary_total', method: 'total' }),
    ).not.toThrow()
    expect(() =>
      assertReportMethodMatchesMode({ itemKind: 'expense', mode: 'summary_pocket', method: 'pocket' }),
    ).not.toThrow()
    expectAppError(
      () => assertReportMethodMatchesMode({ itemKind: 'expense', mode: 'summary_total', method: 'pocket' }),
      'MODE_LOCKED',
    )
    expectAppError(
      () => assertReportMethodMatchesMode({ itemKind: 'expense', mode: 'detail', method: 'total' }),
      'MODE_LOCKED',
    )
    expectAppError(
      () => assertReportMethodMatchesMode({ itemKind: 'goal_deposit', mode: null, method: 'total' }),
      'MODE_LOCKED',
    )
  })

  test('AC-14: an item cannot have both detail records and a summary report', () => {
    const detailEvent: DetailEventLike = {
      id: 'e1',
      kind: 'expense',
      status: 'posted',
      occurredOn: '2026-01-05',
      budgetItemId: 'item-1',
      amount: 100_000,
    }
    expectAppError(
      () =>
        assertSingleRealizationSource({
          itemId: 'item-1',
          mode: 'summary_total',
          events: [detailEvent],
          reports: [],
          periodMonth: '2026-01',
        }),
      'MODE_LOCKED',
    )
    expectAppError(
      () =>
        assertSingleRealizationSource({
          itemId: 'item-1',
          mode: 'detail',
          events: [],
          reports: [report({ id: 'r1', reportedTotal: 100_000 })],
          periodMonth: '2026-01',
        }),
      'MODE_LOCKED',
    )
    expectAppError(
      () =>
        assertItemAllowsDetailEvent({
          itemKind: 'expense',
          mode: 'summary_total',
          eventKind: 'expense',
        }),
      'MODE_LOCKED',
    )
    expect(() =>
      assertItemAllowsDetailEvent({ itemKind: 'expense', mode: 'detail', eventKind: 'expense' }),
    ).not.toThrow()
    expect(
      itemHasRealizationRecords({ itemId: 'item-1', events: [detailEvent], reports: [] }),
    ).toBe(true)
    expectAppError(
      () =>
        assertModeChangeAllowed({
          currentMode: 'detail',
          nextMode: 'summary_total',
          hasRealizationRecords: true,
        }),
      'MODE_LOCKED',
    )
  })

  test('AC-13: period summary marks unreported summary items incomplete and never fakes zero', () => {
    const summary = buildPeriodSummary({
      month: '2026-01',
      nowIso: '2026-01-25T10:00:00.000Z',
      items: [
        {
          id: 'detail-item',
          name: 'Transportasi',
          kind: 'expense',
          mode: 'detail',
          plannedAmount: 500_000,
          events: [
            {
              id: 'e1',
              kind: 'expense',
              status: 'posted',
              occurredOn: '2026-01-05',
              budgetItemId: 'detail-item',
              amount: 150_000,
            },
          ],
          reports: [],
        },
        {
          id: 'summary-item',
          name: 'Belanja',
          kind: 'expense',
          mode: 'summary_total',
          plannedAmount: 1_500_000,
          events: [],
          reports: [],
        },
      ],
    })
    const detailItem = summary.items.find((item) => item.itemId === 'detail-item')
    const summaryItem = summary.items.find((item) => item.itemId === 'summary-item')
    expect(detailItem?.realization).toBe(150_000)
    expect(summaryItem?.realization).toBeNull()
    expect(summaryItem?.unreported).toBe(true)
    expect(summaryItem?.realizationSource).toBe('not_reported')
    expect(summary.totals.unreportedItemIds).toEqual(['summary-item'])
    expect(summary.totals.unreportedCount).toBe(1)
    expect(summary.totals.complete).toBe(false)
    expect(summary.totals.reportedConsumptionRealization).toBe(150_000)
    expect(summary.totals.includesReportedUsage).toBe(false)
    expect(summary.totals.combinedLabel).toBeNull()
  })

  test('S-06: a report older than 7 days is stale, still shown with its date', () => {
    expect(isReportStale('2026-01-18T10:00:00.000Z', '2026-01-25T10:00:00.000Z')).toBe(false)
    expect(isReportStale('2026-01-17T09:59:59.000Z', '2026-01-25T10:00:00.000Z')).toBe(true)
    const freshness = reportFreshness(SCENARIO_S06.reportCreatedAt, SCENARIO_S06.nowIso)
    expect(freshness.ageDays).toBe(SCENARIO_S06.expectedDaysSince)
    expect(freshness.stale).toBe(true)
    expect(freshness.label).toBe('stale')

    const summary = buildPeriodSummary({
      month: '2026-01',
      nowIso: SCENARIO_S06.nowIso,
      items: [
        {
          id: 'summary-item',
          name: 'Belanja',
          kind: 'expense',
          mode: 'summary_total',
          plannedAmount: 1_500_000,
          events: [],
          reports: [
            report({
              id: 'r1',
              reportedTotal: 850_000,
              createdAt: SCENARIO_S06.reportCreatedAt,
              conditionDate: '2026-01-15',
            }),
          ],
        },
      ],
    })
    expect(summary.items[0]?.realization).toBe(850_000)
    expect(summary.items[0]?.stale).toBe(true)
    expect(summary.items[0]?.reportConditionDate).toBe('2026-01-15')
    expect(summary.totals.staleItemIds).toEqual(['summary-item'])
    expect(summary.totals.complete).toBe(false)
  })

  test('combined detail and summary gets the required label', () => {
    const summary = buildPeriodSummary({
      month: '2026-01',
      nowIso: '2026-01-25T10:00:00.000Z',
      items: [
        {
          id: 'detail-item',
          name: 'Transportasi',
          kind: 'expense',
          mode: 'detail',
          plannedAmount: 500_000,
          events: [
            {
              id: 'e1',
              kind: 'expense',
              status: 'posted',
              occurredOn: '2026-01-05',
              budgetItemId: 'detail-item',
              amount: 150_000,
            },
          ],
          reports: [],
        },
        {
          id: 'summary-item',
          name: 'Belanja',
          kind: 'expense',
          mode: 'summary_total',
          plannedAmount: 1_500_000,
          events: [],
          reports: [
            report({
              id: 'r1',
              reportedTotal: 850_000,
              createdAt: '2026-01-24T10:00:00.000Z',
            }),
          ],
        },
        {
          id: 'goal-item',
          name: 'Setoran rumah',
          kind: 'goal_deposit',
          mode: null,
          plannedAmount: 2_000_000,
          events: [],
          reports: [],
        },
      ],
    })
    expect(summary.totals.includesReportedUsage).toBe(true)
    expect(summary.totals.combinedLabel).toBe('Termasuk pemakaian yang dilaporkan')
    expect(summary.totals.goalDepositPlanned).toBe(2_000_000)
    expect(summary.totals.consumptionPlanned).toBe(2_000_000)
    expect(summary.totals.reportedConsumptionRealization).toBe(1_000_000)
    expect(summary.totals.complete).toBe(true)
    expect(summary.items.find((item) => item.itemId === 'goal-item')?.realization).toBeNull()
  })
})

describe('pocket inference and application (PRD §10.4, §10.5, AC-07..AC-10, AC-26, AC-27)', () => {
  test('AC-07: opening 0 + 1.5m + 200k - remaining 100k = 1.6m realization', () => {
    const preview = previewPocketRealization({
      openingBalance: 0,
      inflows: [1_500_000, 200_000],
      nonSpendOutflows: [],
      reportedRemaining: 100_000,
    })
    expect(preview.realization).toBe(SCENARIO_AC.ac07.expectedRealization)
    expect(preview.isNegative).toBe(false)
    expect(preview.wouldBlock).toBe(false)
    expect(formatRupiah(preview.realization)).toBe('Rp1.600.000')
  })

  test('AC-09: non-spend transfer out is excluded from spending', () => {
    const preview = previewPocketRealization({
      openingBalance: 0,
      inflows: [1_500_000],
      nonSpendOutflows: [100_000],
      reportedRemaining: 100_000,
    })
    expect(preview.realization).toBe(SCENARIO_AC.ac09.expectedRealization)
    expect(preview.totalNonSpendOutflows).toBe(100_000)
  })

  test('AC-10: negative realization is reported raw and blocks saving', () => {
    const preview = previewPocketRealization({
      openingBalance: 0,
      inflows: [1_000_000],
      nonSpendOutflows: [],
      reportedRemaining: 1_100_000,
    })
    expect(preview.realization).toBe(-100_000)
    expect(preview.isNegative).toBe(true)
    expect(preview.wouldBlock).toBe(true)
    expect(formatRupiah(preview.realization)).toBe('-Rp100.000')
  })

  test('AC-26: corrections replace the previous applied delta exactly once', () => {
    const first = planPocketReportApplication({ previous: null, nextRealization: 1_000_000 })
    expect(first.newAppliedAccountDelta).toBe(-1_000_000)
    expect(first.adjustmentDelta).toBe(-1_000_000)

    const correctionDown = planPocketReportApplication({
      previous: { realization: 1_000_000, appliedAccountDelta: -1_000_000 },
      nextRealization: 700_000,
    })
    expect(correctionDown.newAppliedAccountDelta).toBe(-700_000)
    expect(correctionDown.adjustmentDelta).toBe(300_000)
    expect(
      correctionDown.previousAppliedAccountDelta + correctionDown.adjustmentDelta,
    ).toBe(correctionDown.newAppliedAccountDelta)

    const correctionUp = planPocketReportApplication({
      previous: { realization: 700_000, appliedAccountDelta: -700_000 },
      nextRealization: 900_000,
    })
    expect(correctionUp.newAppliedAccountDelta).toBe(-900_000)
    expect(correctionUp.adjustmentDelta).toBe(-200_000)
  })

  test('pocket movement classification and isolation', () => {
    expect(classifyPocketMovement('transfer', 1_500_000)).toBe('inflow')
    expect(classifyPocketMovement('transfer', -100_000)).toBe('non_spend_outflow')
    expect(classifyPocketMovement('adjustment', -50_000)).toBe('non_spend_outflow')
    expect(classifyPocketMovement('adjustment', -1_000_000, { isReportAdjustment: true })).toBe('ignored')
    expect(classifyPocketMovement('expense', -50_000)).toBe('spending')
    expect(classifyPocketMovement('goal_use', -50_000)).toBe('spending')
    expect(classifyPocketMovement('asset_purchase', -50_000)).toBe('spending')
    expect(classifyPocketMovement('liability_payment', -50_000)).toBe('spending')
    expectAppError(
      () =>
        assertPocketAccountAllowsEvent({
          pocketAccountIds: ['pocket-1'],
          accountId: 'pocket-1',
          eventKind: 'expense',
        }),
      'MODE_LOCKED',
    )
    expect(() =>
      assertPocketAccountAllowsEvent({
        pocketAccountIds: ['pocket-1'],
        accountId: 'pocket-1',
        eventKind: 'income',
      }),
    ).not.toThrow()
    expect(() =>
      assertPocketAccountAllowsEvent({
        pocketAccountIds: ['pocket-1'],
        accountId: 'bank-1',
        eventKind: 'expense',
      }),
    ).not.toThrow()
  })

  test('AC-27: only an active snapshot older than the mutation needs review', () => {
    expect(
      shouldMarkSnapshotNeedsReview({
        status: 'active',
        conditionDate: '2026-01-20',
        mutationOccurredOn: '2026-01-15',
      }),
    ).toBe(true)
    expect(
      shouldMarkSnapshotNeedsReview({
        status: 'active',
        conditionDate: '2026-01-20',
        mutationOccurredOn: '2026-01-20',
      }),
    ).toBe(false)
    expect(
      shouldMarkSnapshotNeedsReview({
        status: 'active',
        conditionDate: '2026-01-20',
        mutationOccurredOn: '2026-01-21',
      }),
    ).toBe(false)
    expect(
      shouldMarkSnapshotNeedsReview({
        status: 'superseded',
        conditionDate: '2026-01-20',
        mutationOccurredOn: '2026-01-15',
      }),
    ).toBe(false)
    expect(
      shouldMarkSnapshotNeedsReview({
        status: 'needs_review',
        conditionDate: '2026-01-20',
        mutationOccurredOn: '2026-01-15',
      }),
    ).toBe(false)
  })
})

describe('ledger shapes and transfer (PRD §10.2, AC-15)', () => {
  test('transfer has two balanced entries and sums to zero', () => {
    const entries = buildTransferEntries({ fromAccountId: 'a', toAccountId: 'b', amount: 2_000_000 })
    expect(entries).toEqual([
      { accountId: 'a', deltaAmount: -2_000_000 },
      { accountId: 'b', deltaAmount: 2_000_000 },
    ])
    expect(() => assertEventShape('transfer', entries)).not.toThrow()
    expect(entries.reduce((sum, entry) => sum + entry.deltaAmount, 0)).toBe(0)
    expectAppError(
      () => assertEventShape('transfer', [{ accountId: 'a', deltaAmount: -2_000_000 }]),
      'VALIDATION_ERROR',
    )
    expectAppError(
      () =>
        assertEventShape('transfer', [
          { accountId: 'a', deltaAmount: -2_000_000 },
          { accountId: 'a', deltaAmount: 2_000_000 },
        ]),
      'VALIDATION_ERROR',
    )
    expectAppError(
      () => assertEntryShape({ accountId: 'a', assetId: 'x', deltaAmount: 1 }),
      'VALIDATION_ERROR',
    )
  })

  test('asset, borrow and payment builders satisfy their event shapes', () => {
    const purchase = buildAssetPurchaseEntries({ accountId: 'a', assetId: 'asset', amount: 1_000_000 })
    expect(() => assertEventShape('asset_purchase', purchase)).not.toThrow()
    const borrow = buildLiabilityBorrowEntries({ accountId: 'a', liabilityId: 'l', amount: 5_000_000 })
    expect(() => assertEventShape('liability_borrow', borrow)).not.toThrow()
    const payment = buildLiabilityPaymentEntries({
      accountId: 'a',
      liabilityId: 'l',
      principalAmount: 1_000_000,
    })
    expect(() => assertEventShape('liability_payment', payment)).not.toThrow()
  })

  test('account balance = opening balance + posted deltas', () => {
    const balance = computeAccountBalance({
      openingBalance: 10_000_000,
      entries: [
        { accountId: 'a', deltaAmount: -2_000_000 },
        { accountId: 'b', deltaAmount: 2_000_000 },
        { accountId: 'a', deltaAmount: -150_000 },
      ],
    })
    // The transfer pair nets to zero; only the -150k expense reduces the total.
    expect(balance).toBe(9_850_000)
  })
})

describe('goals (PRD §10, FR-06, AC-16..AC-18, S-04, S-05)', () => {
  test('AC-16 / S-04: 10m balance with 6m + 2m allocations leaves 2m unallocated', () => {
    const assessment = assessAccountAllocation({
      accountBalance: 10_000_000,
      allocations: [
        { id: 'a1', goalId: 'g1', accountId: 'acc', amount: 6_000_000, status: 'active' },
        { id: 'a2', goalId: 'g2', accountId: 'acc', amount: 2_000_000, status: 'active' },
        { id: 'a3', goalId: 'g1', accountId: 'acc', amount: 1_000_000, status: 'released' },
      ],
    })
    expect(assessment.allocatedAmount).toBe(8_000_000)
    expect(assessment.availableAmount).toBe(2_000_000)
    expect(assessment.shortfall).toBe(0)
    expect(assessment.supported).toBe(true)
  })

  test('AC-17: capacity check rejects allocation above available funds', () => {
    expect(() =>
      assertAllocationCapacity({ accountBalance: 10_000_000, activeAllocatedAmount: 6_000_000, amount: 4_000_000 }),
    ).not.toThrow()
    const error = expectAppError(
      () =>
        assertAllocationCapacity({
          accountBalance: 10_000_000,
          activeAllocatedAmount: 6_000_000,
          amount: 4_000_001,
        }),
      'INSUFFICIENT_BALANCE',
    )
    expect(error.details).toMatchObject({ availableAmount: 4_000_000, requestedAmount: 4_000_001 })
  })

  test('AC-18 / S-05: planned deposit 2m with 750k allocated is partial; progress uses 750k', () => {
    const deposit = classifyGoalDeposit({ plannedAmount: 2_000_000, actualAllocatedAmount: 750_000 })
    expect(deposit.status).toBe(SCENARIO_S05.expectedStatus)
    expect(deposit.actualAllocatedAmount).toBe(750_000)
    expect(deposit.remainingPlanned).toBe(1_250_000)
    const progress = computeGoalProgress({
      targetAmount: 2_000_000,
      allocations: [{ amount: 750_000, status: 'active' }],
    })
    expect(progress.allocatedAmount).toBe(750_000)
    expect(progress.progressPercent).toBe(38)
    expect(progress.isTargetReached).toBe(false)
    expect(progress.remainingToTarget).toBe(1_250_000)
  })

  test('release and use reduce the allocation; only use records an expense', () => {
    expect(planAllocationRelease({ allocationAmount: 1_000_000, releaseAmount: 400_000 })).toEqual({
      remainingAmount: 600_000,
      nextStatus: 'active',
    })
    expect(planAllocationRelease({ allocationAmount: 600_000, releaseAmount: 600_000 })).toEqual({
      remainingAmount: 0,
      nextStatus: 'released',
    })
    expect(planAllocationUse({ allocationAmount: 750_000, useAmount: 750_000 })).toEqual({
      remainingAmount: 0,
      nextStatus: 'used',
    })
    expectAppError(
      () => planAllocationUse({ allocationAmount: 750_000, useAmount: 800_000 }),
      'VALIDATION_ERROR',
    )
    expect(() => assertGoalAcceptsAllocation('active')).not.toThrow()
    expectAppError(() => assertGoalAcceptsAllocation('completed'), 'VALIDATION_ERROR')
  })
})

describe('assets, liabilities, net worth (PRD §10, FR-07, AC-19..AC-21)', () => {
  test('AC-19: valuation change affects history only, no cash/income/expense', () => {
    const effect = valuationEffect({ previousValue: 1_000_000, nextValue: 1_200_000 })
    expect(effect).toEqual({
      cashDelta: 0,
      assetDelta: 200_000,
      liabilityDelta: 0,
      income: 0,
      expense: 0,
      netWorthDelta: 200_000,
    })
    const latest = latestValuation([
      { id: 'v1', value: 1_000_000, valuedOn: '2026-01-10', createdAt: '2026-01-10T10:00:00.000Z' },
      { id: 'v2', value: 1_200_000, valuedOn: '2026-01-20', createdAt: '2026-01-20T10:00:00.000Z' },
      { id: 'v3', value: 900_000, valuedOn: '2026-01-15', createdAt: '2026-01-21T10:00:00.000Z' },
    ])
    expect(latest?.id).toBe('v2')
    expect(latestAssetValue([])).toBe(0)
  })

  test('AC-20: buying a 1m asset moves cash to asset; net worth unchanged', () => {
    const effect = assetPurchaseEffect({ amount: 1_000_000 })
    expect(effect.cashDelta).toBe(-1_000_000)
    expect(effect.assetDelta).toBe(1_000_000)
    expect(effect.expense).toBe(0)
    expect(effect.netWorthDelta).toBe(0)
    const worth = computeNetWorth({
      accounts: [{ id: 'bank', name: 'Bank', cachedBalance: 9_000_000 }],
      assets: [
        {
          id: 'asset',
          name: 'Motor',
          valuations: [
            { id: 'v1', value: 1_000_000, valuedOn: '2026-01-20', createdAt: '2026-01-20T10:00:00.000Z' },
          ],
        },
      ],
      liabilities: [],
    })
    expect(worth.accountsTotal).toBe(9_000_000)
    expect(worth.manualAssetsTotal).toBe(1_000_000)
    expect(worth.netWorth).toBe(10_000_000)
  })

  test('AC-21: borrow is not income; principal payment neutral; fee is expense', () => {
    const borrow = liabilityBorrowEffect({ amount: 5_000_000 })
    expect(borrow.cashDelta).toBe(5_000_000)
    expect(borrow.liabilityDelta).toBe(5_000_000)
    expect(borrow.income).toBe(0)
    expect(borrow.netWorthDelta).toBe(0)
    const payment = liabilityPaymentEffect({ principalAmount: 1_000_000, feeAmount: 50_000 })
    expect(payment.cashDelta).toBe(-1_050_000)
    expect(payment.liabilityDelta).toBe(-1_000_000)
    expect(payment.expense).toBe(50_000)
    expect(payment.income).toBe(0)
    expect(payment.netWorthDelta).toBe(-50_000)
    const worth = computeNetWorth({
      accounts: [{ id: 'bank', cachedBalance: 3_950_000 }],
      assets: [],
      liabilities: [
        {
          id: 'loan',
          name: 'Pinjaman',
          snapshots: [
            { id: 's1', balance: 4_000_000, valuedOn: '2026-01-25', createdAt: '2026-01-25T10:00:00.000Z' },
          ],
        },
      ],
    })
    expect(worth.liabilitiesTotal).toBe(4_000_000)
    expect(worth.netWorth).toBe(-50_000)
  })

  test('AC-16: goal allocations are never added again to net worth', () => {
    const worth = computeNetWorth({
      accounts: [{ id: 'savings', cachedBalance: 10_000_000 }],
      assets: [],
      liabilities: [],
    })
    expect(worth.accountsTotal).toBe(10_000_000)
    expect(worth.totalAssets).toBe(10_000_000)
    expect(worth.netWorth).toBe(10_000_000)
  })
})

describe('periods and calendar (PRD §10.9)', () => {
  test('future dates are scheduled and never posted', () => {
    expect(resolveEventStatus({ occurredOn: '2026-01-26', today: '2026-01-25' })).toBe('scheduled')
    expect(resolveEventStatus({ occurredOn: '2026-01-25', today: '2026-01-25' })).toBe('posted')
    expect(resolveEventStatus({ occurredOn: '2026-01-24', today: '2026-01-25' })).toBe('posted')
  })

  test('closed periods reject mutations', () => {
    expect(() => assertPeriodOpen('active')).not.toThrow()
    expect(() => assertPeriodOpen('draft')).not.toThrow()
    expectAppError(() => assertPeriodOpen('closed', { month: '2026-01' }), 'PERIOD_CLOSED')
  })

  test('changing a date that touches a closed month is blocked', () => {
    expect(() =>
      assertDateChangeAllowed({
        fromDate: '2026-01-31',
        toDate: '2026-02-01',
        statusByMonth: { '2026-01': 'active', '2026-02': 'active' },
      }),
    ).not.toThrow()
    expectAppError(
      () =>
        assertDateChangeAllowed({
          fromDate: '2026-01-31',
          toDate: '2026-02-01',
          statusByMonth: { '2026-01': 'closed', '2026-02': 'active' },
        }),
      'PERIOD_CLOSED',
    )
  })

  test('month helpers and day differences', () => {
    expect(addMonths('2026-01', 1)).toBe('2026-02')
    expect(addMonths('2026-01', -1)).toBe('2025-12')
    expect(monthBounds('2026-02')).toEqual({ start: '2026-02-01', end: '2026-02-28', nextStart: '2026-03-01' })
    expect(daysBetweenDates('2026-01-15', '2026-01-25')).toBe(10)
  })
})
