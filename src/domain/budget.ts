/**
 * Budget and revision rules (PRD §10.1).
 *
 *   budget_berjalan     = rencana_awal + jumlah_revisi
 *   selisih_terhadap_awal = rencana_awal - realisasi
 *   selisih_berjalan    = budget_berjalan - realisasi
 *
 * `plannedAmount` is the original plan fixed when the period starts; every
 * revision records (beforeAmount, afterAmount) and contributes after - before.
 * Funding records never change either budget figure.
 */
import { validationError } from './errors'
import { assertNonNegativeAmount, assertPositiveAmount, sumAmounts } from './money'

export interface BudgetRevisionLike {
  beforeAmount: number
  afterAmount: number
}

export type BudgetItemKind = 'expense' | 'allowance' | 'goal_deposit'

/** Signed contribution of one revision: after - before. */
export function revisionDelta(revision: BudgetRevisionLike): number {
  assertRevisionAmounts(revision)
  return revision.afterAmount - revision.beforeAmount
}

function assertRevisionAmounts(revision: BudgetRevisionLike): void {
  assertPositiveAmount(revision.beforeAmount, 'beforeAmount')
  assertPositiveAmount(revision.afterAmount, 'afterAmount')
}

/** Revisions must form a continuous chain starting from the original plan. */
export function assertRevisionChain(plannedAmount: number, revisions: readonly BudgetRevisionLike[]): void {
  assertPositiveAmount(plannedAmount, 'plannedAmount')
  let expectedBefore = plannedAmount
  for (const [index, revision] of revisions.entries()) {
    assertRevisionAmounts(revision)
    if (revision.beforeAmount !== expectedBefore) {
      throw validationError('Budget revision chain is broken', {
        index,
        expectedBefore,
        actualBefore: revision.beforeAmount,
      })
    }
    expectedBefore = revision.afterAmount
  }
}

/** Sum of revision deltas (after - before), validated against the chain. */
export function sumRevisions(plannedAmount: number, revisions: readonly BudgetRevisionLike[]): number {
  assertRevisionChain(plannedAmount, revisions)
  return sumAmounts(
    revisions.map((revision) => revisionDelta(revision)),
    'revisionsTotal',
  )
}

export interface BudgetCalculationInput {
  plannedAmount: number
  revisions?: readonly BudgetRevisionLike[]
  /** Realization is optional: a summary item that has not been reported has no number. */
  realizedAmount?: number | null
}

export interface BudgetCalculation {
  plannedAmount: number
  revisionCount: number
  revisionsTotal: number
  /** Rencana awal + jumlah revisi. */
  currentBudget: number
  /** null when realization is not available (belum dilaporkan), never treated as zero. */
  realizedAmount: number | null
  /** plannedAmount - realizedAmount; negative means over the original plan. */
  varianceToPlan: number | null
  /** currentBudget - realizedAmount; negative means over the running budget. */
  varianceToCurrent: number | null
  overPlan: boolean
  overCurrent: boolean
}

export function computeBudget(input: BudgetCalculationInput): BudgetCalculation {
  const plannedAmount = assertPositiveAmount(input.plannedAmount, 'plannedAmount')
  const revisions = input.revisions ?? []
  const revisionsTotal = sumRevisions(plannedAmount, revisions)
  const currentBudget = sumAmounts([plannedAmount, revisionsTotal], 'currentBudget')
  if (currentBudget < 1) {
    throw validationError('Running budget must stay positive', { plannedAmount, revisionsTotal })
  }
  const realizedAmount = input.realizedAmount ?? null
  if (realizedAmount !== null && !Number.isSafeInteger(realizedAmount)) {
    throw validationError('Realized amount must be an integer', { realizedAmount })
  }
  const varianceToPlan = realizedAmount === null ? null : plannedAmount - realizedAmount
  const varianceToCurrent = realizedAmount === null ? null : currentBudget - realizedAmount
  return {
    plannedAmount,
    revisionCount: revisions.length,
    revisionsTotal,
    currentBudget,
    realizedAmount,
    varianceToPlan,
    varianceToCurrent,
    overPlan: varianceToPlan !== null && varianceToPlan < 0,
    overCurrent: varianceToCurrent !== null && varianceToCurrent < 0,
  }
}

export interface PlanItemLike {
  kind: BudgetItemKind
  plannedAmount: number
  revisions?: readonly BudgetRevisionLike[]
}

export interface PlanTotals {
  /** Planned spending for `expense` + `allowance` items (current budget). */
  consumptionPlan: number
  /** Planned goal deposits, kept separate from consumption. */
  goalDepositPlan: number
  totalPlan: number
  plannedIncome: number | null
  /** plannedIncome - totalPlan (negative when the plan exceeds planned income). */
  unallocatedIncome: number | null
  exceedsPlannedIncome: boolean
  balanced: boolean
}

export function computePlanTotals(items: readonly PlanItemLike[], plannedIncome: number | null = null): PlanTotals {
  const consumptionParts: number[] = []
  const goalDepositParts: number[] = []
  for (const item of items) {
    const current = computeBudget({ plannedAmount: item.plannedAmount, revisions: item.revisions ?? [] }).currentBudget
    if (item.kind === 'goal_deposit') goalDepositParts.push(current)
    else consumptionParts.push(current)
  }
  const consumptionPlan = sumAmounts(consumptionParts, 'consumptionPlan')
  const goalDepositPlan = sumAmounts(goalDepositParts, 'goalDepositPlan')
  const totalPlan = sumAmounts([consumptionPlan, goalDepositPlan], 'totalPlan')
  const normalizedIncome = plannedIncome === null ? null : assertNonNegativeAmount(plannedIncome, 'plannedIncome')
  const unallocatedIncome = normalizedIncome === null ? null : normalizedIncome - totalPlan
  return {
    consumptionPlan,
    goalDepositPlan,
    totalPlan,
    plannedIncome: normalizedIncome,
    unallocatedIncome,
    exceedsPlannedIncome: unallocatedIncome !== null && unallocatedIncome < 0,
    balanced: unallocatedIncome !== null && unallocatedIncome >= 0,
  }
}

export interface FundingRecordLike {
  amount: number
  sourceType?: 'account_transfer' | 'new_income' | 'external_unreconciled'
}

export interface FundingStatus {
  fundedAmount: number
  /** Remaining amount that still has no declared funding (never negative). */
  gap: number
  /** Funding declared above the running budget (possible when budget was revised down). */
  surplus: number
  fullyFunded: boolean
  unfunded: boolean
}

/** Funding is informational: it never mutates the budget or its revisions. */
export function computeFundingStatus(params: {
  currentBudget: number
  records: readonly FundingRecordLike[]
}): FundingStatus {
  const currentBudget = assertPositiveAmount(params.currentBudget, 'currentBudget')
  const fundedAmount = sumAmounts(
    params.records.map((record) => assertPositiveAmount(record.amount, 'funding.amount')),
    'fundedAmount',
  )
  const difference = fundedAmount - currentBudget
  return {
    fundedAmount,
    gap: Math.max(0, -difference),
    surplus: Math.max(0, difference),
    fullyFunded: difference >= 0,
    unfunded: difference < 0,
  }
}
