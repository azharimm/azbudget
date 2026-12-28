/**
 * Goal allocation rules (PRD §10, FR-06, AC-16..AC-18).
 *
 * Allocation only earmarks money that already exists in an account. Active
 * allocations on an account can never exceed the account's recorded balance.
 * Goal progress comes from active allocations only; planned deposits in the
 * budget are a separate plan, not progress.
 */
import { insufficientBalanceError, validationError } from './errors'
import { assertNonNegativeAmount, assertPositiveAmount, sumAmounts } from './money'

export type AllocationStatus = 'active' | 'released' | 'used'
export type DepositStatus = 'no_plan' | 'not_started' | 'partial' | 'complete'

export interface GoalAllocationLike {
  id?: string
  goalId?: string
  accountId?: string
  amount: number
  status: AllocationStatus
}

/** Sum of allocations that are still active (released/used do not count). */
export function sumActiveAllocations(allocations: readonly GoalAllocationLike[]): number {
  return sumAmounts(
    allocations
      .filter((allocation) => allocation.status === 'active')
      .map((allocation) => assertPositiveAmount(allocation.amount, 'allocation.amount')),
    'activeAllocatedAmount',
  )
}

export function activeAllocatedByAccount(allocations: readonly GoalAllocationLike[]): Map<string, number> {
  const totals = new Map<string, number>()
  for (const allocation of allocations) {
    if (allocation.status !== 'active' || !allocation.accountId) continue
    assertPositiveAmount(allocation.amount, 'allocation.amount')
    totals.set(
      allocation.accountId,
      sumAmounts([totals.get(allocation.accountId) ?? 0, allocation.amount], 'activeAllocatedAmount'),
    )
  }
  return totals
}

export interface AccountAllocationAssessment {
  accountBalance: number
  allocatedAmount: number
  /** Balance not yet earmarked; negative means allocated funds exceed the balance (shortfall). */
  availableAmount: number
  /** Positive when allocations are no longer fully supported by the account balance. */
  shortfall: number
  supported: boolean
}

/** AC-16: 10m balance with 6m + 2m allocated leaves 2m unallocated and no shortfall. */
export function assessAccountAllocation(params: {
  accountBalance: number
  allocations: readonly GoalAllocationLike[]
}): AccountAllocationAssessment {
  if (!Number.isSafeInteger(params.accountBalance)) {
    throw validationError('Account balance must be an integer', { accountBalance: params.accountBalance })
  }
  const allocatedAmount = sumActiveAllocations(params.allocations)
  const availableAmount = params.accountBalance - allocatedAmount
  const shortfall = Math.max(0, -availableAmount)
  return {
    accountBalance: params.accountBalance,
    allocatedAmount,
    availableAmount,
    shortfall,
    supported: shortfall === 0,
  }
}

/**
 * Atomic capacity check: sum(active allocations) + amount <= account balance.
 * Throws INSUFFICIENT_BALANCE (409) when the remaining funds do not cover it.
 */
export function assertAllocationCapacity(params: {
  accountBalance: number
  activeAllocatedAmount: number
  amount: number
}): { availableBefore: number; availableAfter: number } {
  if (!Number.isSafeInteger(params.accountBalance)) {
    throw validationError('Account balance must be an integer', { accountBalance: params.accountBalance })
  }
  const allocated = assertNonNegativeAmount(params.activeAllocatedAmount, 'activeAllocatedAmount')
  const amount = assertPositiveAmount(params.amount, 'amount')
  const availableBefore = params.accountBalance - allocated
  if (amount > availableBefore) {
    throw insufficientBalanceError('Allocation exceeds the account balance available for goals', {
      accountBalance: params.accountBalance,
      activeAllocatedAmount: allocated,
      availableAmount: availableBefore,
      requestedAmount: amount,
    })
  }
  return { availableBefore, availableAfter: availableBefore - amount }
}

export function assertGoalAcceptsAllocation(status: 'active' | 'completed' | 'archived'): void {
  if (status !== 'active') {
    throw validationError('Goals that are completed or archived cannot receive new allocations', { status })
  }
}

export interface GoalProgress {
  allocatedAmount: number
  targetAmount: number | null
  /** active allocated / target; null when the goal has no target (percentage is hidden). */
  progressRatio: number | null
  progressPercent: number | null
  remainingToTarget: number | null
  isTargetReached: boolean
}

/** Progres = dana yang saat ini dialokasikan / target (jika target ada). */
export function computeGoalProgress(params: {
  targetAmount: number | null
  allocations: readonly GoalAllocationLike[]
}): GoalProgress {
  const allocatedAmount = sumActiveAllocations(params.allocations)
  if (params.targetAmount === null) {
    return {
      allocatedAmount,
      targetAmount: null,
      progressRatio: null,
      progressPercent: null,
      remainingToTarget: null,
      isTargetReached: false,
    }
  }
  const targetAmount = assertPositiveAmount(params.targetAmount, 'targetAmount')
  const progressRatio = allocatedAmount / targetAmount
  return {
    allocatedAmount,
    targetAmount,
    progressRatio,
    progressPercent: Math.round(progressRatio * 100),
    remainingToTarget: Math.max(0, targetAmount - allocatedAmount),
    isTargetReached: allocatedAmount >= targetAmount,
  }
}

export interface GoalDepositProgress {
  status: DepositStatus
  plannedAmount: number
  /** Actual allocation/contribution in the period; this is what adds to progress. */
  actualAllocatedAmount: number
  remainingPlanned: number
  excess: number
}

/**
 * AC-18: planned deposit 2m with 750k actually allocated is `partial`;
 * progress gains only 750k, never the 2m plan.
 */
export function classifyGoalDeposit(params: {
  plannedAmount: number
  actualAllocatedAmount: number
}): GoalDepositProgress {
  const plannedAmount = assertNonNegativeAmount(params.plannedAmount, 'plannedAmount')
  const actualAllocatedAmount = assertNonNegativeAmount(params.actualAllocatedAmount, 'actualAllocatedAmount')
  let status: DepositStatus
  if (plannedAmount === 0) status = actualAllocatedAmount > 0 ? 'complete' : 'no_plan'
  else if (actualAllocatedAmount === 0) status = 'not_started'
  else if (actualAllocatedAmount < plannedAmount) status = 'partial'
  else status = 'complete'
  return {
    status,
    plannedAmount,
    actualAllocatedAmount,
    remainingPlanned: Math.max(0, plannedAmount - actualAllocatedAmount),
    excess: Math.max(0, actualAllocatedAmount - plannedAmount),
  }
}

function planAllocationDecrease<T extends 'released' | 'used'>(params: {
  allocationAmount: number
  amount: number
  terminalStatus: T
  label: string
}): { remainingAmount: number; nextStatus: 'active' | T } {
  const allocationAmount = assertPositiveAmount(params.allocationAmount, 'allocationAmount')
  const amount = assertPositiveAmount(params.amount, 'amount')
  if (amount > allocationAmount) {
    throw validationError(`${params.label} amount exceeds the allocation`, {
      allocationAmount,
      requestedAmount: amount,
    })
  }
  const remainingAmount = allocationAmount - amount
  return {
    remainingAmount,
    nextStatus: remainingAmount === 0 ? params.terminalStatus : 'active',
  }
}

/** Release without spending: reduces/removes the allocation; never an expense. */
export function planAllocationRelease(params: {
  allocationAmount: number
  releaseAmount: number
}): { remainingAmount: number; nextStatus: 'active' | 'released' } {
  return planAllocationDecrease({
    allocationAmount: params.allocationAmount,
    amount: params.releaseAmount,
    terminalStatus: 'released',
    label: 'Release',
  })
}

/** Using goal funds reduces the allocation and records the linked expense once. */
export function planAllocationUse(params: {
  allocationAmount: number
  useAmount: number
}): { remainingAmount: number; nextStatus: 'active' | 'used' } {
  return planAllocationDecrease({
    allocationAmount: params.allocationAmount,
    amount: params.useAmount,
    terminalStatus: 'used',
    label: 'Use',
  })
}
