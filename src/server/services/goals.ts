/**
 * Goal allocation services: allocate, release, and use (FR-06, AC-16..AC-18).
 *
 * AC-17 concurrency: the capacity predicate
 *   sum(active allocations on account) + amount <= account.cached_balance
 * is evaluated inside the INSERT ... SELECT of the same D1 batch that writes
 * the allocation, and a SQLite trigger enforces it again as defense in depth.
 * Two simultaneous requests for the same remaining funds can therefore never
 * both succeed.
 */
import {
  assertAllocationCapacity,
  assertGoalAcceptsAllocation,
  computeGoalProgress,
  planAllocationRelease,
  planAllocationUse,
} from '../../domain/goals'
import { assertEventShape, buildGoalUseEntry } from '../../domain/ledger'
import { assertPeriodOpen, monthOfDate, resolveEventStatus } from '../../domain/period'
import { assertItemAllowsDetailEvent } from '../../domain/summary'
import { assertPocketAccountAllowsEvent } from '../../domain/pocket'
import { conflictError, insufficientBalanceError, validationError } from '../../domain/errors'
import {
  isGoalStatus,
  isItemKind,
  isItemMode,
  isPeriodStatus,
} from '../../domain/types'
import {
  allocateGoalInputSchema,
  releaseAllocationInputSchema,
  useGoalFundsInputSchema,
  type AllocateGoalInput,
  type ReleaseAllocationInput,
  type UseGoalFundsInput,
} from '../../shared/inputs'
import { createDb, type Db } from '../db/client'
import {
  getAccount,
  getBudgetItem,
  getBudgetPeriodByMonth,
  getGoal,
  getGoalAllocation,
  listBudgetItems,
  listGoalAllocations,
} from '../db/queries'
import {
  SYNC_GUARD_SQL,
  changesAt,
  expectEnum,
  newId,
  parseInput,
  replaySyncOperation,
  resolveNow,
  runBatch,
  serializeResult,
  syncGuardParams,
} from './helpers'

// ---------------------------------------------------------------------------
// Allocate
// ---------------------------------------------------------------------------

export interface AllocateGoalResult {
  allocationId: string
  operationId: string
  goalId: string
  accountId: string
  amount: number
  status: 'active'
  revision: 1
  goalAllocatedAmount: number
  goalTargetAmount: number | null
  goalProgressPercent: number | null
  accountAvailableAfter: number
  createdAt: string
}

export async function allocateToGoal(
  db: D1Database,
  rawInput: AllocateGoalInput,
): Promise<AllocateGoalResult> {
  const input = parseInput(allocateGoalInputSchema, rawInput, 'goal allocation')
  const { householdId, actorUserId, operationId, goalId, accountId, amount } = input
  const drizzleDb: Db = createDb(db)

  const replay = await replaySyncOperation<AllocateGoalResult>(drizzleDb, householdId, operationId)
  if (replay) return replay

  const [goal, account] = await Promise.all([
    getGoal(drizzleDb, householdId, goalId),
    getAccount(drizzleDb, householdId, accountId),
  ])
  if (!goal) {
    throw validationError('Goal was not found in this household', { goalId })
  }
  if (!account) {
    throw validationError('Account was not found in this household', { accountId })
  }
  if (account.status !== 'active') {
    throw validationError('Archived accounts cannot receive goal allocations', {
      accountId,
      status: account.status,
    })
  }
  const goalStatus = expectEnum(isGoalStatus, goal.status, 'goals.status')
  assertGoalAcceptsAllocation(goalStatus)

  const [accountAllocations, goalAllocations] = await Promise.all([
    listGoalAllocations(drizzleDb, householdId, { accountId }),
    listGoalAllocations(drizzleDb, householdId, { goalId }),
  ])
  const activeAllocated = accountAllocations
    .filter((allocation) => allocation.status === 'active')
    .reduce((sum, allocation) => sum + allocation.amount, 0)
  const capacity = assertAllocationCapacity({
    accountBalance: account.cachedBalance,
    activeAllocatedAmount: activeAllocated,
    amount,
  })
  const progress = computeGoalProgress({
    targetAmount: goal.targetAmount,
    allocations: [
      ...goalAllocations.map((allocation) => ({
        id: allocation.id,
        goalId: allocation.goalId,
        accountId: allocation.accountId,
        amount: allocation.amount,
        status: allocation.status as 'active' | 'released' | 'used',
      })),
      { amount, status: 'active' as const },
    ],
  })

  const now = resolveNow(input.now)
  const allocationId = newId()
  const eventId = newId()
  const auditId = newId()
  const result: AllocateGoalResult = {
    allocationId,
    operationId,
    goalId,
    accountId,
    amount,
    status: 'active',
    revision: 1,
    goalAllocatedAmount: progress.allocatedAmount,
    goalTargetAmount: goal.targetAmount,
    goalProgressPercent: progress.progressPercent,
    accountAvailableAfter: capacity.availableAfter,
    createdAt: now,
  }
  const responseJson = serializeResult(result)
  const guard = syncGuardParams(householdId, operationId)

  const statements: D1PreparedStatement[] = [
    // 1. Insert guarded by idempotency, active goal/account, and capacity predicate.
    db
      .prepare(
        `INSERT INTO goal_allocations (id, household_id, goal_id, account_id, amount, status,
           created_by, created_at, released_at, operation_id, revision)
         SELECT ?, ?, ?, ?, ?, 'active', ?, ?, NULL, ?, 1
         WHERE ${SYNC_GUARD_SQL}
           AND EXISTS (SELECT 1 FROM goals WHERE id = ? AND household_id = ? AND status = 'active')
           AND EXISTS (SELECT 1 FROM accounts WHERE id = ? AND household_id = ? AND status = 'active')
           AND (
             COALESCE((
               SELECT SUM(amount) FROM goal_allocations
               WHERE household_id = ? AND account_id = ? AND status = 'active'
             ), 0) + ?
           ) <= (
             SELECT cached_balance FROM accounts WHERE id = ? AND household_id = ? AND status = 'active'
           )`,
      )
      .bind(
        allocationId,
        householdId,
        goalId,
        accountId,
        amount,
        actorUserId,
        now,
        operationId,
        ...guard,
        goalId,
        householdId,
        accountId,
        householdId,
        householdId,
        accountId,
        amount,
        accountId,
        householdId,
      ),
    // 2. Allocation history event.
    db
      .prepare(
        `INSERT INTO goal_allocation_events (id, household_id, goal_id, allocation_id, account_id,
           kind, amount, event_id, note, created_by, created_at)
         SELECT ?, ?, ?, ?, ?, 'allocate', ?, NULL, NULL, ?, ?
         WHERE EXISTS (SELECT 1 FROM goal_allocations WHERE id = ? AND household_id = ?)
           AND ${SYNC_GUARD_SQL}`,
      )
      .bind(
        eventId,
        householdId,
        goalId,
        allocationId,
        accountId,
        amount,
        actorUserId,
        now,
        allocationId,
        householdId,
        ...guard,
      ),
    // 3. Audit.
    db
      .prepare(
        `INSERT INTO audit_events (id, household_id, actor_user_id, action, entity_type, entity_id,
           before_json, after_json, created_at, operation_id)
         SELECT ?, ?, ?, 'goal_allocation.create', 'goal_allocation', ?, NULL, ?, ?, ?
         WHERE EXISTS (SELECT 1 FROM goal_allocations WHERE id = ? AND household_id = ?)
           AND ${SYNC_GUARD_SQL}`,
      )
      .bind(
        auditId,
        householdId,
        actorUserId,
        allocationId,
        JSON.stringify({ goalId, accountId, amount, goalAllocatedAmount: progress.allocatedAmount }),
        now,
        operationId,
        allocationId,
        householdId,
        ...guard,
      ),
    // 4. Change log.
    db
      .prepare(
        `INSERT INTO change_log (household_id, entity_type, entity_id, revision, deleted, changed_at)
         SELECT ?, 'goal_allocation', ?, 1, 0, ?
         WHERE EXISTS (SELECT 1 FROM goal_allocations WHERE id = ? AND household_id = ?)
           AND ${SYNC_GUARD_SQL}`,
      )
      .bind(householdId, allocationId, now, allocationId, householdId, ...guard),
    // 5. Idempotency record last.
    db
      .prepare(
        `INSERT INTO sync_operations (household_id, operation_id, user_id, entity_type, entity_id,
           result_revision, response_json, created_at)
         SELECT ?, ?, ?, 'goal_allocation', ?, 1, ?, ?
         WHERE EXISTS (SELECT 1 FROM goal_allocations WHERE id = ? AND household_id = ?)
           AND ${SYNC_GUARD_SQL}`,
      )
      .bind(
        householdId,
        operationId,
        actorUserId,
        allocationId,
        responseJson,
        now,
        allocationId,
        householdId,
        ...guard,
      ),
  ]

  const results = await runBatch(db, statements)
  if (changesAt(results, 0) === 0) {
    const stored = await replaySyncOperation<AllocateGoalResult>(drizzleDb, householdId, operationId)
    if (stored) return stored
    const [freshGoal, freshAccount] = await Promise.all([
      getGoal(drizzleDb, householdId, goalId),
      getAccount(drizzleDb, householdId, accountId),
    ])
    if (!freshGoal) throw validationError('Goal was not found in this household', { goalId })
    if (!freshAccount) throw validationError('Account was not found in this household', { accountId })
    if (freshAccount.status !== 'active') {
      throw validationError('Archived accounts cannot receive goal allocations', {
        accountId,
        status: freshAccount.status,
      })
    }
    if (freshGoal.status !== 'active') {
      throw validationError('Goals that are completed or archived cannot receive new allocations', {
        goalId,
        status: freshGoal.status,
      })
    }
    const freshAllocations = await listGoalAllocations(drizzleDb, householdId, { accountId })
    const freshAllocated = freshAllocations
      .filter((allocation) => allocation.status === 'active')
      .reduce((sum, allocation) => sum + allocation.amount, 0)
    const availableBefore = freshAccount.cachedBalance - freshAllocated
    throw insufficientBalanceError('Allocation exceeds the account balance available for goals', {
      accountBalance: freshAccount.cachedBalance,
      activeAllocatedAmount: freshAllocated,
      availableAmount: availableBefore,
      requestedAmount: amount,
    })
  }
  return result
}

// ---------------------------------------------------------------------------
// Release
// ---------------------------------------------------------------------------

export interface ReleaseAllocationResult {
  allocationId: string
  operationId: string
  goalId: string
  accountId: string
  releasedAmount: number
  remainingAmount: number
  status: 'active' | 'released'
  revision: number
  createdAt: string
}

function allocationConflictState(allocation: {
  id: string
  revision: number
  status: string
  amount: number
}) {
  return {
    allocationId: allocation.id,
    revision: allocation.revision,
    status: allocation.status,
    amount: allocation.amount,
  }
}

export async function releaseGoalAllocation(
  db: D1Database,
  rawInput: ReleaseAllocationInput,
): Promise<ReleaseAllocationResult> {
  const input = parseInput(releaseAllocationInputSchema, rawInput, 'goal allocation release')
  const { householdId, actorUserId, operationId, allocationId, baseRevision } = input
  const drizzleDb: Db = createDb(db)

  const replay = await replaySyncOperation<ReleaseAllocationResult>(drizzleDb, householdId, operationId)
  if (replay) return replay

  const allocation = await getGoalAllocation(drizzleDb, householdId, allocationId)
  if (!allocation) {
    throw validationError('Goal allocation was not found in this household', { allocationId })
  }
  if (allocation.revision !== baseRevision) {
    throw conflictError('Goal allocation revision conflict', {
      server: allocationConflictState(allocation),
    })
  }
  if (allocation.status !== 'active') {
    throw validationError('Only active allocations can be released', {
      allocationId,
      status: allocation.status,
    })
  }
  const releaseAmount = input.amount ?? allocation.amount
  const plan = planAllocationRelease({
    allocationAmount: allocation.amount,
    releaseAmount,
  })
  const nextRevision = baseRevision + 1
  const now = resolveNow(input.now)
  const releasedAt = plan.nextStatus === 'released' ? now : null
  const storedAmount = plan.nextStatus === 'active' ? plan.remainingAmount : allocation.amount
  const eventId = newId()
  const auditId = newId()
  const result: ReleaseAllocationResult = {
    allocationId,
    operationId,
    goalId: allocation.goalId,
    accountId: allocation.accountId,
    releasedAmount: releaseAmount,
    remainingAmount: plan.remainingAmount,
    status: plan.nextStatus,
    revision: nextRevision,
    createdAt: now,
  }
  const responseJson = serializeResult(result)
  const guard = syncGuardParams(householdId, operationId)

  const statements: D1PreparedStatement[] = [
    db
      .prepare(
        `UPDATE goal_allocations
         SET amount = ?, status = ?, released_at = ?, revision = revision + 1
         WHERE id = ? AND household_id = ? AND status = 'active' AND revision = ?
           AND ${SYNC_GUARD_SQL}`,
      )
      .bind(
        storedAmount,
        plan.nextStatus,
        releasedAt,
        allocationId,
        householdId,
        baseRevision,
        ...guard,
      ),
    db
      .prepare(
        `INSERT INTO goal_allocation_events (id, household_id, goal_id, allocation_id, account_id,
           kind, amount, event_id, note, created_by, created_at)
         SELECT ?, ?, ?, ?, ?, 'release', ?, NULL, ?, ?, ?
         WHERE EXISTS (
             SELECT 1 FROM goal_allocations
             WHERE id = ? AND household_id = ? AND revision = ? AND status = ?
           )
           AND ${SYNC_GUARD_SQL}`,
      )
      .bind(
        eventId,
        householdId,
        allocation.goalId,
        allocationId,
        allocation.accountId,
        releaseAmount,
        input.note ?? null,
        actorUserId,
        now,
        allocationId,
        householdId,
        nextRevision,
        plan.nextStatus,
        ...guard,
      ),
    db
      .prepare(
        `INSERT INTO audit_events (id, household_id, actor_user_id, action, entity_type, entity_id,
           before_json, after_json, created_at, operation_id)
         SELECT ?, ?, ?, 'goal_allocation.release', 'goal_allocation', ?, ?, ?, ?, ?
         WHERE EXISTS (
             SELECT 1 FROM goal_allocations WHERE id = ? AND household_id = ? AND revision = ?
           )
           AND ${SYNC_GUARD_SQL}`,
      )
      .bind(
        auditId,
        householdId,
        actorUserId,
        allocationId,
        JSON.stringify(allocationConflictState(allocation)),
        JSON.stringify({
          allocationId,
          releasedAmount: releaseAmount,
          remainingAmount: plan.remainingAmount,
          status: plan.nextStatus,
          revision: nextRevision,
        }),
        now,
        operationId,
        allocationId,
        householdId,
        nextRevision,
        ...guard,
      ),
    db
      .prepare(
        `INSERT INTO change_log (household_id, entity_type, entity_id, revision, deleted, changed_at)
         SELECT ?, 'goal_allocation', ?, ?, 0, ?
         WHERE EXISTS (
             SELECT 1 FROM goal_allocations WHERE id = ? AND household_id = ? AND revision = ?
           )
           AND ${SYNC_GUARD_SQL}`,
      )
      .bind(householdId, allocationId, nextRevision, now, allocationId, householdId, nextRevision, ...guard),
    db
      .prepare(
        `INSERT INTO sync_operations (household_id, operation_id, user_id, entity_type, entity_id,
           result_revision, response_json, created_at)
         SELECT ?, ?, ?, 'goal_allocation', ?, ?, ?, ?
         WHERE EXISTS (
             SELECT 1 FROM goal_allocations WHERE id = ? AND household_id = ? AND revision = ?
           )
           AND ${SYNC_GUARD_SQL}`,
      )
      .bind(
        householdId,
        operationId,
        actorUserId,
        allocationId,
        nextRevision,
        responseJson,
        now,
        allocationId,
        householdId,
        nextRevision,
        ...guard,
      ),
  ]

  const results = await runBatch(db, statements)
  if (changesAt(results, 0) === 0) {
    const stored = await replaySyncOperation<ReleaseAllocationResult>(drizzleDb, householdId, operationId)
    if (stored) return stored
    const fresh = await getGoalAllocation(drizzleDb, householdId, allocationId)
    if (!fresh) throw validationError('Goal allocation was not found in this household', { allocationId })
    throw conflictError('Goal allocation revision conflict', {
      server: allocationConflictState(fresh),
    })
  }
  return result
}

// ---------------------------------------------------------------------------
// Use
// ---------------------------------------------------------------------------

export interface UseGoalFundsResult {
  eventId: string
  operationId: string
  goalId: string
  allocationId: string
  accountId: string
  amount: number
  status: 'posted' | 'scheduled'
  occurredOn: string
  periodId: string | null
  budgetItemId: string | null
  allocationRemainingAmount: number
  allocationStatus: 'active' | 'used'
  allocationRevision: number
  accountBalanceAfter: number | null
  accountRevision: number | null
  revision: 1
  createdAt: string
}

export async function useGoalFunds(
  db: D1Database,
  rawInput: UseGoalFundsInput,
): Promise<UseGoalFundsResult> {
  const input = parseInput(useGoalFundsInputSchema, rawInput, 'goal funds use')
  const { householdId, actorUserId, operationId, goalId, allocationId, baseRevision, amount } = input
  const drizzleDb: Db = createDb(db)

  const replay = await replaySyncOperation<UseGoalFundsResult>(drizzleDb, householdId, operationId)
  if (replay) return replay

  const [goal, allocation] = await Promise.all([
    getGoal(drizzleDb, householdId, goalId),
    getGoalAllocation(drizzleDb, householdId, allocationId),
  ])
  if (!goal) {
    throw validationError('Goal was not found in this household', { goalId })
  }
  if (!allocation || allocation.goalId !== goalId) {
    throw validationError('Goal allocation was not found for this goal', { goalId, allocationId })
  }
  if (allocation.revision !== baseRevision) {
    throw conflictError('Goal allocation revision conflict', {
      server: allocationConflictState(allocation),
    })
  }
  if (allocation.status !== 'active') {
    throw validationError('Only active allocations can be used', {
      allocationId,
      status: allocation.status,
    })
  }
  const account = await getAccount(drizzleDb, householdId, allocation.accountId)
  if (!account) {
    throw validationError('Account for this allocation was not found in this household', {
      accountId: allocation.accountId,
    })
  }
  if (account.status !== 'active') {
    throw validationError('Archived accounts cannot be used', {
      accountId: account.id,
      status: account.status,
    })
  }

  const plan = planAllocationUse({ allocationAmount: allocation.amount, useAmount: amount })
  const entry = buildGoalUseEntry({ accountId: account.id, amount })
  assertEventShape('goal_use', [entry])

  const month = monthOfDate(input.occurredOn)
  const period = await getBudgetPeriodByMonth(drizzleDb, householdId, month)
  if (period) {
    const periodStatus = expectEnum(isPeriodStatus, period.status, 'budget_periods.status')
    assertPeriodOpen(periodStatus, { periodId: period.id, month })
  }
  const periodId = period?.id ?? null

  const budgetItemId = input.budgetItemId ?? null
  if (budgetItemId !== null) {
    const item = await getBudgetItem(drizzleDb, householdId, budgetItemId)
    if (!item) {
      throw validationError('Budget item was not found in this household', { budgetItemId })
    }
    if (periodId === null || item.periodId !== periodId) {
      throw validationError('Budget item must belong to the same period as the goal use date', {
        budgetItemId,
        occurredOn: input.occurredOn,
      })
    }
    const itemKind = expectEnum(isItemKind, item.kind, 'budget_items.kind')
    const itemMode = item.mode === null ? null : expectEnum(isItemMode, item.mode, 'budget_items.mode')
    assertItemAllowsDetailEvent({ itemKind, mode: itemMode, eventKind: 'goal_use' })
  }

  if (periodId !== null) {
    const items = await listBudgetItems(drizzleDb, householdId, periodId)
    const pocketAccountIds = items
      .filter((item) => item.mode === 'summary_pocket' && item.pocketAccountId !== null)
      .map((item) => item.pocketAccountId as string)
    assertPocketAccountAllowsEvent({
      pocketAccountIds,
      accountId: account.id,
      eventKind: 'goal_use',
    })
  }

  const status = resolveEventStatus({ occurredOn: input.occurredOn, today: input.today })
  const isPosted = status === 'posted'
  const now = resolveNow(input.now)
  const eventId = newId()
  const entryId = newId()
  const allocationEventId = newId()
  const auditId = newId()
  const nextRevision = isPosted ? baseRevision + 1 : baseRevision
  const storedAmount = plan.nextStatus === 'active' ? plan.remainingAmount : allocation.amount
  const releasedAt = isPosted && plan.nextStatus === 'used' ? now : null
  const balanceAfter = isPosted ? account.cachedBalance - amount : null
  const accountRevisionAfter = isPosted ? account.revision + 1 : null
  const description = input.description ?? 'Pemakaian dana tujuan'
  const note = input.note ?? null

  const result: UseGoalFundsResult = {
    eventId,
    operationId,
    goalId,
    allocationId,
    accountId: account.id,
    amount,
    status,
    occurredOn: input.occurredOn,
    periodId,
    budgetItemId,
    allocationRemainingAmount: isPosted ? plan.remainingAmount : allocation.amount,
    allocationStatus: isPosted ? plan.nextStatus : 'active',
    allocationRevision: nextRevision,
    accountBalanceAfter: balanceAfter,
    accountRevision: accountRevisionAfter,
    revision: 1,
    createdAt: now,
  }
  const responseJson = serializeResult(result)
  const guard = syncGuardParams(householdId, operationId)

  const statements: D1PreparedStatement[] = []

  if (isPosted) {
    statements.push(
      db
        .prepare(
          `UPDATE goal_allocations
           SET amount = ?, status = ?, released_at = ?, revision = revision + 1
           WHERE id = ? AND household_id = ? AND status = 'active' AND revision = ?
             AND EXISTS (SELECT 1 FROM accounts WHERE id = ? AND household_id = ? AND status = 'active')
             AND ${SYNC_GUARD_SQL}`,
        )
        .bind(
          storedAmount,
          plan.nextStatus,
          releasedAt,
          allocationId,
          householdId,
          baseRevision,
          account.id,
          householdId,
          ...guard,
        ),
    )
  }

  statements.push(
    db
      .prepare(
        `INSERT INTO financial_events (id, household_id, period_id, kind, occurred_on, description, note,
           budget_item_id, refund_of_event_id, goal_id, status, created_by, created_at, updated_at, revision, operation_id)
         SELECT ?, ?, ?, 'goal_use', ?, ?, ?, ?, NULL, ?, ?, ?, ?, ?, 1, ?
         WHERE ${SYNC_GUARD_SQL}
           AND EXISTS (
             SELECT 1 FROM goal_allocations
             WHERE id = ? AND household_id = ? AND goal_id = ? AND revision = ? AND status = ?
           )
           AND NOT EXISTS (
             SELECT 1 FROM budget_periods WHERE household_id = ? AND month = ? AND status = 'closed'
           )`,
      )
      .bind(
        eventId,
        householdId,
        periodId,
        input.occurredOn,
        description,
        note,
        budgetItemId,
        goalId,
        status,
        actorUserId,
        now,
        now,
        operationId,
        ...guard,
        allocationId,
        householdId,
        goalId,
        isPosted ? nextRevision : baseRevision,
        isPosted ? plan.nextStatus : 'active',
        householdId,
        month,
      ),
  )

  statements.push(
    db
      .prepare(
        `INSERT INTO event_entries (id, event_id, household_id, account_id, asset_id, liability_id, delta_amount)
         SELECT ?, ?, ?, ?, NULL, NULL, ?
         WHERE EXISTS (SELECT 1 FROM financial_events WHERE id = ? AND household_id = ?)
           AND ${SYNC_GUARD_SQL}`,
      )
      .bind(entryId, eventId, householdId, account.id, -amount, eventId, householdId, ...guard),
  )

  if (isPosted) {
    statements.push(
      db
        .prepare(
          `UPDATE accounts
           SET cached_balance = cached_balance - ?, revision = revision + 1, updated_at = ?
           WHERE id = ? AND household_id = ? AND status = 'active'
             AND EXISTS (SELECT 1 FROM financial_events WHERE id = ? AND household_id = ?)
             AND ${SYNC_GUARD_SQL}`,
        )
        .bind(amount, now, account.id, householdId, eventId, householdId, ...guard),
      db
        .prepare(
          `INSERT INTO goal_allocation_events (id, household_id, goal_id, allocation_id, account_id,
             kind, amount, event_id, note, created_by, created_at)
           SELECT ?, ?, ?, ?, ?, 'use', ?, ?, ?, ?, ?
           WHERE EXISTS (SELECT 1 FROM financial_events WHERE id = ? AND household_id = ?)
             AND ${SYNC_GUARD_SQL}`,
        )
        .bind(
          allocationEventId,
          householdId,
          goalId,
          allocationId,
          account.id,
          amount,
          eventId,
          note,
          actorUserId,
          now,
          eventId,
          householdId,
          ...guard,
        ),
    )
  }

  statements.push(
    db
      .prepare(
        `INSERT INTO audit_events (id, household_id, actor_user_id, action, entity_type, entity_id,
           before_json, after_json, created_at, operation_id)
         SELECT ?, ?, ?, 'goal_funds.use', 'financial_event', ?, ?, ?, ?, ?
         WHERE EXISTS (SELECT 1 FROM financial_events WHERE id = ? AND household_id = ?)
           AND ${SYNC_GUARD_SQL}`,
      )
      .bind(
        auditId,
        householdId,
        actorUserId,
        eventId,
        JSON.stringify(allocationConflictState(allocation)),
        JSON.stringify({
          eventId,
          status,
          amount,
          goalId,
          allocationId,
          allocationRemainingAmount: result.allocationRemainingAmount,
          allocationStatus: result.allocationStatus,
          budgetItemId,
          occurredOn: input.occurredOn,
        }),
        now,
        operationId,
        eventId,
        householdId,
        ...guard,
      ),
    db
      .prepare(
        `INSERT INTO change_log (household_id, entity_type, entity_id, revision, deleted, changed_at)
         SELECT ?, 'financial_event', ?, 1, 0, ?
         WHERE EXISTS (SELECT 1 FROM financial_events WHERE id = ? AND household_id = ?)
           AND ${SYNC_GUARD_SQL}`,
      )
      .bind(householdId, eventId, now, eventId, householdId, ...guard),
  )

  if (isPosted) {
    statements.push(
      db
        .prepare(
          `INSERT INTO change_log (household_id, entity_type, entity_id, revision, deleted, changed_at)
           SELECT ?, 'goal_allocation', ?, ?, 0, ?
           WHERE EXISTS (SELECT 1 FROM goal_allocations WHERE id = ? AND household_id = ? AND revision = ?)
             AND ${SYNC_GUARD_SQL}`,
        )
        .bind(householdId, allocationId, nextRevision, now, allocationId, householdId, nextRevision, ...guard),
      db
        .prepare(
          `INSERT INTO change_log (household_id, entity_type, entity_id, revision, deleted, changed_at)
           SELECT ?, 'account', ?, ?, 0, ?
           WHERE EXISTS (SELECT 1 FROM accounts WHERE id = ? AND household_id = ? AND revision = ?)
             AND ${SYNC_GUARD_SQL}`,
        )
        .bind(householdId, account.id, accountRevisionAfter, now, account.id, householdId, accountRevisionAfter, ...guard),
    )
  }

  statements.push(
    db
      .prepare(
        `INSERT INTO sync_operations (household_id, operation_id, user_id, entity_type, entity_id,
           result_revision, response_json, created_at)
         SELECT ?, ?, ?, 'financial_event', ?, 1, ?, ?
         WHERE EXISTS (SELECT 1 FROM financial_events WHERE id = ? AND household_id = ?)
           AND ${SYNC_GUARD_SQL}`,
      )
      .bind(householdId, operationId, actorUserId, eventId, responseJson, now, eventId, householdId, ...guard),
  )

  const results = await runBatch(db, statements)
  if (changesAt(results, 0) === 0) {
    const stored = await replaySyncOperation<UseGoalFundsResult>(drizzleDb, householdId, operationId)
    if (stored) return stored
    const fresh = await getGoalAllocation(drizzleDb, householdId, allocationId)
    if (!fresh) throw validationError('Goal allocation was not found in this household', { allocationId })
    throw conflictError('Goal allocation revision conflict', {
      server: allocationConflictState(fresh),
    })
  }
  return result
}
