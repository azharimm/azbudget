import { describe, expect, test } from 'bun:test'
import * as fc from 'fast-check'
import {
  accountDeltaOf,
  addMonths,
  assertAllocationCapacity,
  assessAccountAllocation,
  assetPurchaseEffect,
  buildTransferEntries,
  classifyGoalDeposit,
  computeBudget,
  computeDetailRealization,
  computeNetWorth,
  computePlanTotals,
  latestValuation,
  liabilityBorrowEffect,
  liabilityPaymentEffect,
  planPocketReportApplication,
  previewPocketRealization,
  resolveSummaryRealization,
  valuationEffect,
  type DetailEventLike,
  type SummaryReportLike,
} from '@/domain'
import { formatRupiah, parseRupiah } from '@/shared/format'

const rupiah = fc.integer({ min: -999_999_999_999, max: 999_999_999_999 })
const positive = fc.integer({ min: 1, max: 999_999_999 })
const nonNegative = fc.integer({ min: 0, max: 999_999_999 })
const month = fc.integer({ min: 2000, max: 2099 }).chain((year) =>
  fc.integer({ min: 1, max: 12 }).map((m) => `${year}-${String(m).padStart(2, '0')}`),
)

describe('property tests: money rules', () => {
  test('formatRupiah/parseRupiah roundtrip and prefix shape', () => {
    fc.assert(
      fc.property(rupiah, (amount) => {
        const text = formatRupiah(amount)
        expect(parseRupiah(text)).toBe(amount)
        expect(text.startsWith('-Rp') || text.startsWith('Rp')).toBe(true)
      }),
    )
  })

  test('budget identity holds for any continuous revision chain', () => {
    const chain = fc
      .array(fc.integer({ min: -500_000, max: 500_000 }), { minLength: 0, maxLength: 6 })
      .chain((deltas) =>
        positive.chain((planned) => {
          const revisions: Array<{ beforeAmount: number; afterAmount: number }> = []
          let current = planned
          for (const delta of deltas) {
            const next = current + delta
            if (next < 1) break
            revisions.push({ beforeAmount: current, afterAmount: next })
            current = next
          }
          return fc.record({
            planned: fc.constant(planned),
            revisions: fc.constant(revisions),
            realized: nonNegative,
          })
        }),
      )

    fc.assert(
      fc.property(chain, ({ planned, revisions, realized }) => {
        const budget = computeBudget({ plannedAmount: planned, revisions, realizedAmount: realized })
        const sumDelta = revisions.reduce((sum, r) => sum + (r.afterAmount - r.beforeAmount), 0)
        expect(budget.currentBudget).toBe(planned + sumDelta)
        expect(budget.varianceToPlan).toBe(planned - realized)
        expect(budget.varianceToCurrent).toBe(planned + sumDelta - realized)
        expect(budget.overPlan).toBe(realized > planned)
        expect(budget.overCurrent).toBe(realized > planned + sumDelta)
      }),
    )
  })

  test('plan totals separate consumption from goal deposits', () => {
    fc.assert(
      fc.property(
        fc.array(
          fc.record({
            kind: fc.constantFrom<'expense' | 'allowance' | 'goal_deposit'>(
              'expense',
              'allowance',
              'goal_deposit',
            ),
            plannedAmount: positive,
          }),
          { maxLength: 8 },
        ),
        (items) => {
          const totals = computePlanTotals(items, null)
          const consumption = items
            .filter((item) => item.kind !== 'goal_deposit')
            .reduce((sum, item) => sum + item.plannedAmount, 0)
          const deposits = items
            .filter((item) => item.kind === 'goal_deposit')
            .reduce((sum, item) => sum + item.plannedAmount, 0)
          expect(totals.consumptionPlan).toBe(consumption)
          expect(totals.goalDepositPlan).toBe(deposits)
          expect(totals.totalPlan).toBe(consumption + deposits)
          expect(totals.unallocatedIncome).toBeNull()
        },
      ),
    )
  })

  test('detail realization equals valid expenses minus valid refunds; noise never counts', () => {
    const scenario = fc
      .array(fc.record({ amount: positive, refund: fc.option(nonNegative, { nil: undefined }) }), {
        minLength: 0,
        maxLength: 8,
      })
      .chain((expenses) =>
        fc.record({
          expenses: fc.constant(expenses),
          transfers: fc.array(positive, { maxLength: 4 }),
          scheduled: fc.array(positive, { maxLength: 4 }),
        }),
      )

    fc.assert(
      fc.property(scenario, ({ expenses, transfers, scheduled }) => {
        const events: DetailEventLike[] = []
        let expected = 0
        expenses.forEach((expense, index) => {
          const expenseId = `e${index}`
          events.push({
            id: expenseId,
            kind: 'expense',
            status: 'posted',
            occurredOn: '2026-01-05',
            budgetItemId: 'item',
            amount: expense.amount,
          })
          expected += expense.amount
          if (expense.refund !== undefined && expense.refund > 0 && expense.refund <= expense.amount) {
            events.push({
              id: `r${index}`,
              kind: 'refund',
              status: 'posted',
              occurredOn: '2026-01-06',
              budgetItemId: 'item',
              refundOfEventId: expenseId,
              amount: expense.refund,
            })
            expected -= expense.refund
          }
        })
        transfers.forEach((amount, index) => {
          events.push({
            id: `t${index}`,
            kind: 'transfer',
            status: 'posted',
            occurredOn: '2026-01-07',
            budgetItemId: 'item',
            amount,
          })
        })
        scheduled.forEach((amount, index) => {
          events.push({
            id: `s${index}`,
            kind: 'expense',
            status: 'scheduled',
            occurredOn: '2026-01-08',
            budgetItemId: 'item',
            amount,
          })
        })
        const detail = computeDetailRealization({
          budgetItemId: 'item',
          periodMonth: '2026-01',
          events,
        })
        expect(detail.realization).toBe(expected)
        expect(detail.realization).toBeGreaterThanOrEqual(0)
        expect(detail.grossExpense - detail.validRefunds).toBe(detail.realization)
      }),
    )
  })

  test('pocket formula, negative block, and report correction delta invariant', () => {
    fc.assert(
      fc.property(
        nonNegative,
        fc.array(positive, { maxLength: 6 }),
        fc.array(positive, { maxLength: 6 }),
        nonNegative,
        nonNegative,
        (opening, inflows, outflows, remaining, nextRemaining) => {
          const preview = previewPocketRealization({
            openingBalance: opening,
            inflows,
            nonSpendOutflows: outflows,
            reportedRemaining: remaining,
          })
          const expected =
            opening +
            inflows.reduce((sum, value) => sum + value, 0) -
            outflows.reduce((sum, value) => sum + value, 0) -
            remaining
          expect(preview.realization).toBe(expected)
          expect(preview.isNegative).toBe(expected < 0)
          expect(preview.wouldBlock).toBe(expected < 0)

          const previous =
            preview.realization >= 0
              ? { realization: preview.realization, appliedAccountDelta: -preview.realization }
              : null
          const plan = planPocketReportApplication({ previous, nextRealization: nextRemaining })
          const normalizeZero = (value: number) => (value === 0 ? 0 : value)
          expect(normalizeZero(plan.newAppliedAccountDelta)).toBe(normalizeZero(-nextRemaining))
          if (previous) {
            expect(normalizeZero(previous.appliedAccountDelta + plan.adjustmentDelta)).toBe(
              normalizeZero(plan.newAppliedAccountDelta),
            )
            expect(normalizeZero(plan.adjustmentDelta)).toBe(normalizeZero(previous.realization - nextRemaining))
          } else {
            expect(normalizeZero(plan.adjustmentDelta)).toBe(normalizeZero(-nextRemaining))
          }
        },
      ),
    )
  })

  test('summary realization uses only the current cumulative report', () => {
    const versions = fc
      .array(
        fc.record({
          id: fc.string({ minLength: 1, maxLength: 8 }),
          total: nonNegative,
        }),
        { minLength: 1, maxLength: 6 },
      )
      .chain((items) =>
        fc.record({
          items: fc.constant(items),
          activeIndex: fc.integer({ min: 0, max: items.length - 1 }),
        }),
      )

    fc.assert(
      fc.property(versions, ({ items, activeIndex }) => {
        const reports: SummaryReportLike[] = items.map((item, index) => ({
          id: `${item.id}-${index}`,
          method: 'total',
          status: index === activeIndex ? 'active' : 'superseded',
          revision: index + 1,
          computedRealization: item.total,
          reportedTotal: item.total,
          reportedRemaining: null,
          conditionDate: '2026-01-20',
          createdAt: '2026-01-20T10:00:00.000Z',
        }))
        const resolved = resolveSummaryRealization(reports)
        expect(resolved.realization).toBe(items[activeIndex]?.total ?? null)
        expect(resolved.status).toBe('reported')
      }),
    )
  })

  test('transfers conserve total balance and never create spending', () => {
    fc.assert(
      fc.property(positive, fc.integer({ min: -500_000_000, max: 500_000_000 }), (amount, opening) => {
        const entries = buildTransferEntries({ fromAccountId: 'a', toAccountId: 'b', amount })
        expect(entries.reduce((sum, entry) => sum + entry.deltaAmount, 0)).toBe(0)
        expect(accountDeltaOf(entries)).toBe(0)
        const fromDelta = entries[0]?.deltaAmount ?? 0
        const toDelta = entries[1]?.deltaAmount ?? 0
        expect(fromDelta).toBe(-amount)
        expect(toDelta).toBe(amount)
        expect(opening + fromDelta + toDelta).toBe(opening)
      }),
    )
  })

  test('net worth = accounts + manual assets - liabilities, goals excluded', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: -100_000_000, max: 100_000_000 }),
        nonNegative,
        nonNegative,
        nonNegative,
        (cash, assetValue, liability, fee) => {
          const worth = computeNetWorth({
            accounts: [{ id: 'a', cachedBalance: cash }],
            assets: [
              {
                id: 'asset',
                valuations: [
                  { id: 'v1', value: assetValue, valuedOn: '2026-01-20', createdAt: '2026-01-20T10:00:00.000Z' },
                ],
              },
            ],
            liabilities: [
              {
                id: 'loan',
                snapshots: [
                  { id: 's1', balance: liability, valuedOn: '2026-01-20', createdAt: '2026-01-20T10:00:00.000Z' },
                ],
              },
            ],
          })
          expect(worth.netWorth).toBe(cash + assetValue - liability)
          expect(worth.totalAssets).toBe(cash + assetValue)

          // Valuation changes net worth by the delta only; cash never moves.
          const valuation = valuationEffect({ previousValue: assetValue, nextValue: assetValue + 1 })
          expect(valuation.cashDelta).toBe(0)
          expect(valuation.netWorthDelta).toBe(1)

          // Buying an asset and borrowing principal are net-worth neutral.
          expect(assetPurchaseEffect({ amount: fee + 1 }).netWorthDelta).toBe(0)
          expect(liabilityBorrowEffect({ amount: fee + 1 }).netWorthDelta).toBe(0)
          // Paying principal is neutral; the fee reduces net worth.
          expect(liabilityPaymentEffect({ principalAmount: fee + 1, feeAmount: fee }).netWorthDelta).toBe(-fee)
        },
      ),
    )
  })

  test('goal allocation capacity boundary is exact', () => {
    fc.assert(
      fc.property(
        nonNegative,
        nonNegative,
        positive,
        (balance, allocated, amount) => {
          const available = balance - allocated
          const succeeds = amount <= available
          let threw = false
          try {
            assertAllocationCapacity({
              accountBalance: balance,
              activeAllocatedAmount: allocated,
              amount,
            })
          } catch {
            threw = true
          }
          expect(threw).toBe(!succeeds)
          const assessment = assessAccountAllocation({
            accountBalance: balance,
            allocations: allocated > 0 ? [{ amount: allocated, status: 'active' }] : [],
          })
          expect(assessment.availableAmount).toBe(available)
          expect(assessment.supported).toBe(allocated <= balance)
        },
      ),
    )
  })

  test('goal deposit classification matches plan vs actual', () => {
    fc.assert(
      fc.property(positive, nonNegative, (planned, actual) => {
        const deposit = classifyGoalDeposit({ plannedAmount: planned, actualAllocatedAmount: actual })
        if (actual === 0) expect(deposit.status).toBe('not_started')
        else if (actual < planned) expect(deposit.status).toBe('partial')
        else expect(deposit.status).toBe('complete')
        expect(deposit.remainingPlanned).toBe(Math.max(0, planned - actual))
        expect(deposit.excess).toBe(Math.max(0, actual - planned))
      }),
    )
  })

  test('month arithmetic is invertible', () => {
    fc.assert(
      fc.property(month, fc.integer({ min: -36, max: 36 }), (base, delta) => {
        expect(addMonths(addMonths(base, delta), -delta)).toBe(base)
      }),
    )
  })

  test('latest valuation is independent of input order and picks the latest date', () => {
    fc.assert(
      fc.property(
        fc.array(
          fc.record({
            id: fc.string({ minLength: 1, maxLength: 6 }),
            value: nonNegative,
            valuedOn: fc.integer({ min: 1, max: 28 }).map((day) => `2026-01-${String(day).padStart(2, '0')}`),
          }),
          { minLength: 1, maxLength: 8 },
        ),
        (valuations) => {
          const rows = valuations.map((valuation, index) => ({
            ...valuation,
            id: `${valuation.id}-${index}`,
            createdAt: `2026-01-01T00:00:${String(index).padStart(2, '0')}.000Z`,
          }))
          const latest = latestValuation(rows)
          const maxDate = rows.reduce((max, row) => (row.valuedOn > max ? row.valuedOn : max), '')
          expect(latest?.valuedOn).toBe(maxDate)
          const reversed = latestValuation([...rows].reverse())
          expect(reversed?.id).toBe(latest?.id)
        },
      ),
    )
  })
})
