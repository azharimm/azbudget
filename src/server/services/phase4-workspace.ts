/**
 * Phase 4 read models and household summary aggregate (FR-08, §10.5).
 *
 * All totals are built from recorded values: goal allocations are earmarks on
 * existing accounts and never added to assets; manual assets/liabilities use
 * dated history; completeness is evaluated before totals are shown and never
 * claims a period is complete while a summary item is unreported/stale or an
 * account check is missing / unsupported.
 */
import {
  classifyGoalDeposit,
  computeGoalProgress,
  type GoalAllocationLike,
} from '../../domain/goals'
import {
  latestAssetValue,
  latestLiabilityBalance,
  latestLiabilitySnapshot,
  latestValuation,
} from '../../domain/assets'
import { computeNetWorth } from '../../domain/networth'
import { dateInTimeZone } from '../../shared/calendar'
import { AppError } from '../../shared/errors'
import { formatRupiah } from '../../shared/format'
import type {
  AccountBackingView,
  AccountView,
  AccountsWorkspace,
  AssetValuationView,
  AssetView,
  GoalAllocationView,
  GoalDepositPlanView,
  GoalShortfallView,
  GoalView,
  GoalsWorkspace,
  GoalsWorkspaceAccount,
  HouseholdSummaryView,
  LiabilitySnapshotView,
  LiabilityView,
  NetWorthView,
  SummaryAttentionItem,
  SummaryCompleteness,
  SummaryGoalPlanTotals,
  SummarySeparation,
} from '../../shared/phase4'
import { createDb, type Db } from '../db/client'
import {
  getBudgetPeriodByMonth,
  listAccounts,
  listAssetValuations,
  listAssets,
  listBudgetItems,
  listBudgetRevisions,
  listLiabilities,
  listLiabilitySnapshots,
  type AccountRow,
  type AssetRow,
  type AssetValuationRow,
  type LiabilityRow,
  type LiabilitySnapshotRow,
} from '../db/queries'
import { listActiveMembers } from './auth'
import { getBudgetWorkspace } from './budget'

export const ACCOUNT_CHECK_STALE_DAYS = 7

interface HouseholdRaw {
  id: string
  name: string
  timezone: string
  currency: string
}

interface GoalRawRow {
  id: string
  name: string
  target_amount: number | null
  target_date: string | null
  owner_user_id: string | null
  note: string | null
  status: string
  completed_at: string | null
  revision: number
  created_at: string
  updated_at: string
}

interface AllocationRawRow {
  id: string
  goal_id: string
  account_id: string
  amount: number
  status: string
  revision: number
  created_at: string
  released_at: string | null
}

interface AllocationEventRawRow {
  id: string
  goal_id: string
  allocation_id: string
  account_id: string
  kind: string
  amount: number
  created_at: string
}

interface ActiveAllocationJoinRow {
  id: string
  goal_id: string
  goal_name: string
  goal_status: string
  account_id: string
  amount: number
  created_at: string
  revision: number
}

interface GoalAccountContext {
  household: { id: string; name: string; timezone: string; currency: string }
  today: string
  members: Awaited<ReturnType<typeof listActiveMembers>>
  memberNameById: Map<string, string>
}

async function loadHouseholdContext(
  db: D1Database,
  householdId: string,
  nowMs: number,
): Promise<GoalAccountContext> {
  const household = await db
    .prepare('SELECT id, name, timezone, currency FROM households WHERE id = ? AND deleted_at IS NULL LIMIT 1')
    .bind(householdId)
    .first<HouseholdRaw>()
  if (!household) throw new AppError('NOT_FOUND', 'Household was not found.')
  const members = await listActiveMembers(db, householdId)
  return {
    household: {
      id: household.id,
      name: household.name,
      timezone: household.timezone,
      currency: household.currency,
    },
    today: dateInTimeZone(nowMs, household.timezone),
    members,
    memberNameById: new Map(members.map((member) => [member.userId, member.name])),
  }
}

function daysBetween(fromDate: string, toDate: string): number {
  const from = Date.parse(`${fromDate}T00:00:00Z`)
  const to = Date.parse(`${toDate}T00:00:00Z`)
  if (!Number.isFinite(from) || !Number.isFinite(to)) return 0
  return Math.round((to - from) / 86_400_000)
}

function mapAccountType(value: string): AccountView['type'] {
  return value === 'investment' || value === 'cash' || value === 'ewallet' ? value : 'bank'
}

function mapGoalStatus(value: string): GoalView['status'] {
  return value === 'completed' ? 'completed' : value === 'archived' ? 'archived' : 'active'
}

function mapAllocationStatus(value: string): GoalAllocationView['status'] {
  return value === 'released' ? 'released' : value === 'used' ? 'used' : 'active'
}

function maxIso(...values: Array<string | null | undefined>): string {
  let latest = ''
  for (const value of values) {
    if (value && value > latest) latest = value
  }
  return latest
}

function accountNeedsCheck(lastCheckedAt: string | null, today: string): boolean {
  if (!lastCheckedAt) return true
  return daysBetween(lastCheckedAt, today) > ACCOUNT_CHECK_STALE_DAYS
}

// ---------------------------------------------------------------------------
// Accounts, assets, liabilities workspace
// ---------------------------------------------------------------------------

interface NetWorthBundle {
  assets: AssetView[]
  liabilities: LiabilityView[]
  netWorth: NetWorthView
}

function buildWealthViews(
  context: GoalAccountContext,
  accountRows: AccountRow[],
  assetRows: AssetRow[],
  valuationRows: AssetValuationRow[],
  liabilityRows: LiabilityRow[],
  snapshotRows: LiabilitySnapshotRow[],
): NetWorthBundle {
  const valuationsByAsset = new Map<string, AssetValuationRow[]>()
  for (const valuation of valuationRows) {
    const list = valuationsByAsset.get(valuation.assetId) ?? []
    list.push(valuation)
    valuationsByAsset.set(valuation.assetId, list)
  }
  const snapshotsByLiability = new Map<string, LiabilitySnapshotRow[]>()
  for (const snapshot of snapshotRows) {
    const list = snapshotsByLiability.get(snapshot.liabilityId) ?? []
    list.push(snapshot)
    snapshotsByLiability.set(snapshot.liabilityId, list)
  }

  const assets: AssetView[] = assetRows.map((asset) => {
    const rows = valuationsByAsset.get(asset.id) ?? []
    const sorted = [...rows].sort(
      (left, right) =>
        right.valuedOn.localeCompare(left.valuedOn) ||
        right.createdAt.localeCompare(left.createdAt) ||
        right.id.localeCompare(left.id),
    )
    const latest = latestValuation(
      rows.map((row) => ({
        id: row.id,
        assetId: row.assetId,
        value: row.value,
        valuedOn: row.valuedOn,
        createdAt: row.createdAt,
      })),
    )
    const valuations: AssetValuationView[] = sorted.map((row) => ({
      id: row.id,
      value: row.value,
      valuedOn: row.valuedOn,
      note: row.note,
      createdAt: row.createdAt,
    }))
    return {
      id: asset.id,
      name: asset.name,
      category: asset.category,
      ownerUserId: asset.ownerUserId,
      ownerName: asset.ownerUserId ? context.memberNameById.get(asset.ownerUserId) ?? 'Anggota' : 'Bersama',
      note: asset.note,
      status: asset.status === 'archived' ? 'archived' : 'active',
      revision: asset.revision,
      currentValue: latestAssetValue(
        rows.map((row) => ({
          id: row.id,
          assetId: row.assetId,
          value: row.value,
          valuedOn: row.valuedOn,
          createdAt: row.createdAt,
        })),
      ),
      valuedOn: latest?.valuedOn ?? null,
      valuationCount: rows.length,
      valuations,
      createdAt: asset.createdAt,
      updatedAt: asset.updatedAt,
    }
  })

  const liabilities: LiabilityView[] = liabilityRows.map((liability) => {
    const rows = snapshotsByLiability.get(liability.id) ?? []
    const sorted = [...rows].sort(
      (left, right) =>
        right.valuedOn.localeCompare(left.valuedOn) ||
        right.createdAt.localeCompare(left.createdAt) ||
        right.id.localeCompare(left.id),
    )
    const latest = latestLiabilitySnapshot(
      rows.map((row) => ({
        id: row.id,
        liabilityId: row.liabilityId,
        balance: row.balance,
        valuedOn: row.valuedOn,
        createdAt: row.createdAt,
      })),
    )
    const snapshots: LiabilitySnapshotView[] = sorted.map((row) => ({
      id: row.id,
      balance: row.balance,
      valuedOn: row.valuedOn,
      note: row.note,
      createdAt: row.createdAt,
    }))
    return {
      id: liability.id,
      name: liability.name,
      note: liability.note,
      status: liability.status === 'archived' ? 'archived' : 'active',
      revision: liability.revision,
      currentBalance: latestLiabilityBalance(
        rows.map((row) => ({
          id: row.id,
          liabilityId: row.liabilityId,
          balance: row.balance,
          valuedOn: row.valuedOn,
          createdAt: row.createdAt,
        })),
      ),
      valuedOn: latest?.valuedOn ?? null,
      snapshotCount: rows.length,
      snapshots,
      createdAt: liability.createdAt,
      updatedAt: liability.updatedAt,
    }
  })

  const activeAccounts = accountRows.filter((account) => account.status === 'active')
  const activeAssets = assetRows.filter((asset) => asset.status === 'active')
  const activeLiabilities = liabilityRows.filter((liability) => liability.status === 'active')

  const computed = computeNetWorth({
    accounts: activeAccounts.map((account) => ({
      id: account.id,
      name: account.name,
      cachedBalance: account.cachedBalance,
      status: 'active' as const,
    })),
    assets: activeAssets.map((asset) => ({
      id: asset.id,
      name: asset.name,
      status: 'active' as const,
      valuations: (valuationsByAsset.get(asset.id) ?? []).map((row) => ({
        id: row.id,
        assetId: row.assetId,
        value: row.value,
        valuedOn: row.valuedOn,
        createdAt: row.createdAt,
      })),
    })),
    liabilities: activeLiabilities.map((liability) => ({
      id: liability.id,
      name: liability.name,
      status: 'active' as const,
      snapshots: (snapshotsByLiability.get(liability.id) ?? []).map((row) => ({
        id: row.id,
        liabilityId: row.liabilityId,
        balance: row.balance,
        valuedOn: row.valuedOn,
        createdAt: row.createdAt,
      })),
    })),
  })

  const uncheckedAccounts = activeAccounts.filter((account) => accountNeedsCheck(account.lastCheckedAt, context.today))
  let latestValuationOn: string | null = null
  for (const asset of activeAssets) {
    for (const valuation of valuationsByAsset.get(asset.id) ?? []) {
      if (!latestValuationOn || valuation.valuedOn > latestValuationOn) latestValuationOn = valuation.valuedOn
    }
  }
  let latestLiabilityUpdateOn: string | null = null
  for (const liability of activeLiabilities) {
    for (const snapshot of snapshotsByLiability.get(liability.id) ?? []) {
      if (!latestLiabilityUpdateOn || snapshot.valuedOn > latestLiabilityUpdateOn) {
        latestLiabilityUpdateOn = snapshot.valuedOn
      }
    }
  }

  return {
    assets,
    liabilities,
    netWorth: {
      ...computed,
      completeness: {
        complete: uncheckedAccounts.length === 0,
        asOfDate: context.today,
        uncheckedAccountIds: uncheckedAccounts.map((account) => account.id),
        uncheckedAccountNames: uncheckedAccounts.map((account) => account.name),
        latestValuationOn,
        latestLiabilityUpdateOn,
      },
    },
  }
}

export async function getAccountsWorkspace(
  db: D1Database,
  params: { householdId: string; nowMs?: number },
): Promise<AccountsWorkspace> {
  const nowMs = params.nowMs ?? Date.now()
  const context = await loadHouseholdContext(db, params.householdId, nowMs)
  const drizzleDb: Db = createDb(db)

  const accountRows = [...(await listAccounts(drizzleDb, params.householdId))].sort(
    (left, right) =>
      left.sortOrder - right.sortOrder ||
      left.createdAt.localeCompare(right.createdAt) ||
      left.id.localeCompare(right.id),
  )

  const allocationResult = await db
    .prepare(
      `SELECT ga.id, ga.goal_id, g.name AS goal_name, g.status AS goal_status, ga.account_id,
              ga.amount, ga.created_at, ga.revision
       FROM goal_allocations ga
       JOIN goals g ON g.id = ga.goal_id AND g.household_id = ga.household_id
       WHERE ga.household_id = ? AND ga.status = 'active'
       ORDER BY ga.created_at, ga.id`,
    )
    .bind(params.householdId)
    .all<ActiveAllocationJoinRow>()

  const allocationsByAccount = new Map<string, ActiveAllocationJoinRow[]>()
  for (const allocation of allocationResult.results) {
    const list = allocationsByAccount.get(allocation.account_id) ?? []
    list.push(allocation)
    allocationsByAccount.set(allocation.account_id, list)
  }

  const accounts: AccountView[] = accountRows.map((row) => {
    const active = (allocationsByAccount.get(row.id) ?? []).map((allocation) => ({ ...allocation, amount: Number(allocation.amount) }))
    const activeAllocatedAmount = active.reduce((sum, allocation) => sum + allocation.amount, 0)
    const freeAmount = row.cachedBalance - activeAllocatedAmount
    const shortfall = Math.max(0, -freeAmount)
    const daysSinceCheck = row.lastCheckedAt ? daysBetween(row.lastCheckedAt, context.today) : null
    const backingMap = new Map<string, AccountView['backingGoals'][number]>()
    for (const allocation of active) {
      const current = backingMap.get(allocation.goal_id)
      if (current) {
        current.amount += allocation.amount
      } else {
        backingMap.set(allocation.goal_id, {
          goalId: allocation.goal_id,
          goalName: allocation.goal_name,
          goalStatus: mapGoalStatus(allocation.goal_status),
          amount: allocation.amount,
        })
      }
    }
    return {
      id: row.id,
      name: row.name,
      type: mapAccountType(row.type),
      providerId: row.providerId ?? null,
      providerName: row.providerName ?? null,
      isDedicatedPocket: Boolean(row.isDedicatedPocket),
      ownerUserId: row.ownerUserId,
      ownerName: row.ownerUserId ? context.memberNameById.get(row.ownerUserId) ?? 'Anggota' : 'Bersama',
      openingBalance: row.openingBalance,
      openingDate: row.openingDate,
      cachedBalance: row.cachedBalance,
      lastCheckedAt: row.lastCheckedAt,
      status: row.status === 'archived' ? 'archived' : 'active',
      archivedAt: row.archivedAt,
      revision: row.revision,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
      activeAllocatedAmount,
      freeAmount,
      shortfall,
      supported: shortfall === 0,
      needsCheck: row.status === 'active' && accountNeedsCheck(row.lastCheckedAt, context.today),
      daysSinceCheck,
      backingGoals: Array.from(backingMap.values()),
    }
  })

  const [assetRows, valuationRows, liabilityRows, snapshotRows] = await Promise.all([
    listAssets(drizzleDb, params.householdId),
    listAssetValuations(drizzleDb, params.householdId),
    listLiabilities(drizzleDb, params.householdId),
    listLiabilitySnapshots(drizzleDb, params.householdId),
  ])

  const wealth = buildWealthViews(context, accountRows, assetRows, valuationRows, liabilityRows, snapshotRows)

  return {
    household: context.household,
    today: context.today,
    members: context.members,
    accounts,
    assets: wealth.assets,
    liabilities: wealth.liabilities,
    netWorth: wealth.netWorth,
  }
}

// ---------------------------------------------------------------------------
// Goals workspace
// ---------------------------------------------------------------------------

export async function getGoalsWorkspace(
  db: D1Database,
  params: { householdId: string; month?: string | null; nowMs?: number },
): Promise<GoalsWorkspace> {
  const nowMs = params.nowMs ?? Date.now()
  const context = await loadHouseholdContext(db, params.householdId, nowMs)
  const month = params.month ?? context.today.slice(0, 7)
  const drizzleDb: Db = createDb(db)

  const accountRows = [...(await listAccounts(drizzleDb, params.householdId))].sort(
    (left, right) =>
      left.sortOrder - right.sortOrder ||
      left.createdAt.localeCompare(right.createdAt) ||
      left.id.localeCompare(right.id),
  )
  const activeAccountRows = accountRows.filter((account) => account.status === 'active')
  const accountById = new Map(accountRows.map((account) => [account.id, account]))

  const goalResult = await db
    .prepare(
      `SELECT id, name, target_amount, target_date, owner_user_id, note, status, completed_at, revision,
              created_at, updated_at
       FROM goals
       WHERE household_id = ? AND status <> 'archived'
       ORDER BY CASE status WHEN 'active' THEN 0 WHEN 'completed' THEN 1 ELSE 2 END, created_at, id`,
    )
    .bind(params.householdId)
    .all<GoalRawRow>()
  const goalRows = goalResult.results

  const allocationResult = await db
    .prepare(
      `SELECT id, goal_id, account_id, amount, status, revision, created_at, released_at
       FROM goal_allocations
       WHERE household_id = ?
       ORDER BY created_at, id`,
    )
    .bind(params.householdId)
    .all<AllocationRawRow>()
  const allocationRows = allocationResult.results.map((row) => ({ ...row, amount: Number(row.amount) }))

  const eventResult = await db
    .prepare(
      `SELECT id, goal_id, allocation_id, account_id, kind, amount, created_at
       FROM goal_allocation_events
       WHERE household_id = ?
       ORDER BY created_at, id`,
    )
    .bind(params.householdId)
    .all<AllocationEventRawRow>()
  const eventRows = eventResult.results.map((row) => ({ ...row, amount: Number(row.amount) }))

  const period = await getBudgetPeriodByMonth(drizzleDb, params.householdId, month)
  const itemRows = period ? await listBudgetItems(drizzleDb, params.householdId, period.id) : []
  const depositItemsByGoal = new Map<string, Array<{ id: string; name: string; currentBudget: number }>>()
  for (const item of itemRows) {
    if (item.kind !== 'goal_deposit' || !item.goalId) continue
    const revisions = await listBudgetRevisions(drizzleDb, params.householdId, item.id)
    const revisionDelta = revisions.reduce((sum, revision) => sum + (revision.afterAmount - revision.beforeAmount), 0)
    const list = depositItemsByGoal.get(item.goalId) ?? []
    list.push({ id: item.id, name: item.name, currentBudget: item.plannedAmount + revisionDelta })
    depositItemsByGoal.set(item.goalId, list)
  }

  const activeAllocations = allocationRows.filter((allocation) => allocation.status === 'active')
  const allocatedByAccount = new Map<string, number>()
  for (const allocation of activeAllocations) {
    allocatedByAccount.set(
      allocation.account_id,
      (allocatedByAccount.get(allocation.account_id) ?? 0) + allocation.amount,
    )
  }

  const allocationsByGoal = new Map<string, AllocationRawRow[]>()
  for (const allocation of activeAllocations) {
    const list = allocationsByGoal.get(allocation.goal_id) ?? []
    list.push(allocation)
    allocationsByGoal.set(allocation.goal_id, list)
  }

  const eventsByAllocation = new Map<string, AllocationEventRawRow[]>()
  const eventsByGoal = new Map<string, AllocationEventRawRow[]>()
  for (const event of eventRows) {
    const byAlloc = eventsByAllocation.get(event.allocation_id) ?? []
    byAlloc.push(event)
    eventsByAllocation.set(event.allocation_id, byAlloc)
    const byGoal = eventsByGoal.get(event.goal_id) ?? []
    byGoal.push(event)
    eventsByGoal.set(event.goal_id, byGoal)
  }

  const goals: GoalView[] = goalRows.map((goal) => {
    const activeForGoal = allocationsByGoal.get(goal.id) ?? []
    const progress = computeGoalProgress({
      targetAmount: goal.target_amount,
      allocations: activeForGoal.map<GoalAllocationLike>((allocation) => ({
        id: allocation.id,
        goalId: allocation.goal_id,
        accountId: allocation.account_id,
        amount: allocation.amount,
        status: 'active',
      })),
    })
    const goalEvents = eventsByGoal.get(goal.id) ?? []
    const withdrawnAmount = goalEvents
      .filter((event) => event.kind === 'use')
      .reduce((sum, event) => sum + event.amount, 0)

    const allocations: GoalAllocationView[] = activeForGoal.map((allocation) => {
      const account = accountById.get(allocation.account_id)
      const accountAllocated = allocatedByAccount.get(allocation.account_id) ?? 0
      const accountBalance = account?.cachedBalance ?? 0
      const accountShortfall = Math.max(0, accountAllocated - accountBalance)
      const allocationEvents = eventsByAllocation.get(allocation.id) ?? []
      const lastActivityAt = maxIso(
        allocation.created_at,
        ...allocationEvents.map((event) => event.created_at),
      )
      return {
        id: allocation.id,
        goalId: allocation.goal_id,
        accountId: allocation.account_id,
        accountName: account?.name ?? 'Rekening',
        amount: allocation.amount,
        status: mapAllocationStatus(allocation.status),
        revision: allocation.revision,
        createdAt: allocation.created_at,
        releasedAt: allocation.released_at,
        lastActivityAt,
        accountBalance,
        accountShortfall,
        supported: accountShortfall === 0,
      }
    })

    const backingAccountIds = Array.from(new Set(activeForGoal.map((allocation) => allocation.account_id)))
    const backingAccountNames = backingAccountIds.map((id) => accountById.get(id)?.name ?? 'Rekening')
    const backingShortfall = backingAccountIds.reduce((sum, accountId) => {
      const account = accountById.get(accountId)
      if (!account) return sum
      const accountAllocated = allocatedByAccount.get(accountId) ?? 0
      return sum + Math.max(0, accountAllocated - account.cachedBalance)
    }, 0)

    const goalDepositItems = depositItemsByGoal.get(goal.id) ?? []
    const plannedAmount = goalDepositItems.reduce((sum, item) => sum + item.currentBudget, 0)
    const actualAllocatedAmount = activeForGoal
      .filter((allocation) => allocation.created_at.slice(0, 7) === month)
      .reduce((sum, allocation) => sum + allocation.amount, 0)
    const deposit = classifyGoalDeposit({ plannedAmount, actualAllocatedAmount })
    const depositPlan: GoalDepositPlanView = {
      month,
      status: deposit.status,
      plannedAmount: deposit.plannedAmount,
      actualAllocatedAmount: deposit.actualAllocatedAmount,
      remainingPlanned: deposit.remainingPlanned,
      excess: deposit.excess,
      itemIds: goalDepositItems.map((item) => item.id),
      itemNames: goalDepositItems.map((item) => item.name),
    }

    const lastUpdatedAt =
      maxIso(
        goal.updated_at,
        goal.completed_at,
        ...activeForGoal.map((allocation) => allocation.created_at),
        ...goalEvents.map((event) => event.created_at),
        ...allocations.map((allocation) => allocation.lastActivityAt),
      ) || goal.updated_at

    return {
      id: goal.id,
      name: goal.name,
      targetAmount: goal.target_amount,
      targetDate: goal.target_date,
      ownerUserId: goal.owner_user_id,
      ownerName: goal.owner_user_id ? context.memberNameById.get(goal.owner_user_id) ?? 'Anggota' : 'Bersama',
      note: goal.note,
      status: mapGoalStatus(goal.status),
      completedAt: goal.completed_at,
      revision: goal.revision,
      createdAt: goal.created_at,
      updatedAt: goal.updated_at,
      allocatedAmount: progress.allocatedAmount,
      progressPercent: progress.progressPercent,
      remainingToTarget: progress.remainingToTarget,
      isTargetReached: progress.isTargetReached,
      withdrawnAmount,
      allocations,
      backingAccountIds,
      backingAccountNames,
      backingShortfall,
      hasBackingWarning: backingShortfall > 0,
      depositPlan,
      lastUpdatedAt,
    }
  })

  const workspaceAccounts: GoalsWorkspaceAccount[] = activeAccountRows.map((account) => {
    const activeAllocatedAmount = allocatedByAccount.get(account.id) ?? 0
    const availableAmount = account.cachedBalance - activeAllocatedAmount
    return {
      id: account.id,
      name: account.name,
      type: mapAccountType(account.type),
      status: 'active',
      cachedBalance: account.cachedBalance,
      activeAllocatedAmount,
      availableAmount,
      shortfall: Math.max(0, -availableAmount),
    }
  })

  const backings: AccountBackingView[] = []
  const shortfalls: GoalShortfallView[] = []
  for (const account of activeAccountRows) {
    const allocatedAmount = allocatedByAccount.get(account.id) ?? 0
    if (allocatedAmount <= 0) continue
    const accountAllocations = activeAllocations.filter((allocation) => allocation.account_id === account.id)
    const goalMap = new Map<string, { goalId: string; goalName: string; amount: number }>()
    for (const allocation of accountAllocations) {
      const goal = goalRows.find((candidate) => candidate.id === allocation.goal_id)
      const current = goalMap.get(allocation.goal_id)
      if (current) {
        current.amount += allocation.amount
      } else {
        goalMap.set(allocation.goal_id, {
          goalId: allocation.goal_id,
          goalName: goal?.name ?? 'Tujuan',
          amount: allocation.amount,
        })
      }
    }
    const availableAmount = account.cachedBalance - allocatedAmount
    const shortfall = Math.max(0, -availableAmount)
    const backing: AccountBackingView = {
      accountId: account.id,
      accountName: account.name,
      accountType: mapAccountType(account.type),
      accountBalance: account.cachedBalance,
      allocatedAmount,
      availableAmount,
      shortfall,
      supported: shortfall === 0,
      goals: Array.from(goalMap.values()),
    }
    backings.push(backing)
    if (shortfall > 0) {
      shortfalls.push({
        accountId: account.id,
        accountName: account.name,
        accountBalance: account.cachedBalance,
        allocatedAmount,
        shortfall,
        goalNames: backing.goals.map((goal) => goal.goalName),
      })
    }
  }

  return {
    household: context.household,
    today: context.today,
    month,
    members: context.members,
    goals,
    accounts: workspaceAccounts,
    backings,
    shortfalls,
  }
}

// ---------------------------------------------------------------------------
// Household summary aggregate
// ---------------------------------------------------------------------------

function summaryModeLabel(item: {
  kind: string
  mode: string | null
}): string {
  if (item.kind === 'goal_deposit') return 'Setoran tujuan'
  if (item.mode === 'detail') return 'Detail'
  if (item.mode === 'summary_pocket') return 'Ringkas (kantong)'
  return 'Ringkas (total)'
}

export async function getHouseholdSummary(
  db: D1Database,
  params: { householdId: string; month?: string | null; nowMs?: number },
): Promise<HouseholdSummaryView> {
  const nowMs = params.nowMs ?? Date.now()
  const base = await getBudgetWorkspace(db, {
    householdId: params.householdId,
    month: params.month ?? null,
    nowMs,
  })
  const [accountsWs, goalsWs] = await Promise.all([
    getAccountsWorkspace(db, { householdId: params.householdId, nowMs }),
    getGoalsWorkspace(db, { householdId: params.householdId, month: base.month, nowMs }),
  ])

  const goalCards = goalsWs.goals.filter((goal) => goal.status === 'active')
  const activeGoalCards = goalCards

  const goalPlanTotals: SummaryGoalPlanTotals = {
    plannedAmount: 0,
    actualAllocatedAmount: 0,
    completeCount: 0,
    partialCount: 0,
    notStartedCount: 0,
    noPlanCount: 0,
  }
  for (const goal of goalCards) {
    goalPlanTotals.plannedAmount += goal.depositPlan.plannedAmount
    goalPlanTotals.actualAllocatedAmount += goal.depositPlan.actualAllocatedAmount
    if (goal.depositPlan.status === 'complete') goalPlanTotals.completeCount += 1
    else if (goal.depositPlan.status === 'partial') goalPlanTotals.partialCount += 1
    else if (goal.depositPlan.status === 'not_started') goalPlanTotals.notStartedCount += 1
    else goalPlanTotals.noPlanCount += 1
  }

  const attention: SummaryAttentionItem[] = []
  const monthHref = `/budget?month=${encodeURIComponent(base.month)}`
  let latestReportDate: string | null = null

  for (const item of base.items) {
    if (item.reportConditionDate && (!latestReportDate || item.reportConditionDate > latestReportDate)) {
      latestReportDate = item.reportConditionDate
    }
    const label = summaryModeLabel(item)
    if (item.kind !== 'goal_deposit' && item.realization !== null && item.overPlan) {
      attention.push({
        id: `over_initial:${item.id}`,
        kind: 'over_initial',
        severity: 'danger',
        title: item.name,
        detail: `${label} · Melewati rencana awal ${formatRupiah(item.varianceToPlan ?? 0)}`,
        amount: item.realization,
        itemId: item.id,
        href: monthHref,
      })
    } else if (item.kind !== 'goal_deposit' && item.realization !== null && item.overCurrent) {
      attention.push({
        id: `over_current:${item.id}`,
        kind: 'over_current',
        severity: 'danger',
        title: item.name,
        detail: `${label} · Melewati budget berjalan ${formatRupiah(item.varianceToCurrent ?? 0)}`,
        amount: item.realization,
        itemId: item.id,
        href: monthHref,
      })
    }
    if (item.unreported) {
      attention.push({
        id: `unreported:${item.id}`,
        kind: 'unreported',
        severity: 'warn',
        title: item.name,
        detail: `${label} · Belum dilaporkan bulan ini (tidak dianggap Rp0)`,
        amount: null,
        itemId: item.id,
        href: '/catat',
      })
    }
    if (item.stale) {
      attention.push({
        id: `stale:${item.id}`,
        kind: 'stale',
        severity: 'warn',
        title: item.name,
        detail: `${label} · Diperbarui ${item.reportAgeDays} hari lalu${
          item.reportConditionDate ? ` (${item.reportConditionDate})` : ''
        } · Perlu diperbarui`,
        amount: item.realization,
        itemId: item.id,
        href: '/catat',
      })
    }
    if (item.needsReview) {
      attention.push({
        id: `needs_review:${item.id}`,
        kind: 'needs_review',
        severity: 'warn',
        title: item.name,
        detail: `${label} · Perlu ditinjau karena ada mutasi mundur setelah laporan`,
        amount: item.realization,
        itemId: item.id,
        href: '/catat',
      })
    }
  }

  for (const goal of activeGoalCards) {
    const plan = goal.depositPlan
    if (plan.status === 'partial') {
      attention.push({
        id: `goal_deposit_partial:${goal.id}`,
        kind: 'goal_deposit_partial',
        severity: 'warn',
        title: goal.name,
        detail: `Rencana setoran ${formatRupiah(plan.plannedAmount)} · Aktual ${formatRupiah(
          plan.actualAllocatedAmount,
        )} (sebagian)`,
        amount: plan.remainingPlanned,
        goalId: goal.id,
        href: '/tujuan',
      })
    } else if (plan.status === 'not_started') {
      attention.push({
        id: `goal_deposit_not_started:${goal.id}`,
        kind: 'goal_deposit_not_started',
        severity: 'warn',
        title: goal.name,
        detail: `Rencana setoran ${formatRupiah(plan.plannedAmount)} belum dialokasikan`,
        amount: plan.plannedAmount,
        goalId: goal.id,
        href: '/tujuan',
      })
    }
  }

  const uncheckedAccounts = accountsWs.accounts.filter(
    (account) => account.status === 'active' && account.needsCheck,
  )
  for (const account of uncheckedAccounts) {
    attention.push({
      id: `account_unchecked:${account.id}`,
      kind: 'account_unchecked',
      severity: 'warn',
      title: account.name,
      detail: account.lastCheckedAt
        ? `Cek terakhir ${account.lastCheckedAt}${
            account.daysSinceCheck !== null ? ` (${account.daysSinceCheck} hari lalu)` : ''
          } · Perlu diperiksa`
        : 'Belum pernah diperiksa',
      amount: null,
      accountId: account.id,
      href: '/rekening',
    })
  }
  for (const shortfall of goalsWs.shortfalls) {
    attention.push({
      id: `account_shortfall:${shortfall.accountId}`,
      kind: 'account_shortfall',
      severity: 'danger',
      title: shortfall.accountName,
      detail: `Saldo ${formatRupiah(shortfall.accountBalance)} di bawah alokasi tujuan ${formatRupiah(
        shortfall.allocatedAmount,
      )}`,
      amount: shortfall.shortfall,
      accountId: shortfall.accountId,
      href: '/tujuan',
    })
  }

  const periodComplete = base.period !== null && base.totals.complete
  const uncheckedAccountCount = accountsWs.netWorth.completeness.uncheckedAccountIds.length
  const shortfallCount = goalsWs.shortfalls.length
  const accountsComplete = uncheckedAccountCount === 0 && shortfallCount === 0
  const goalDepositIncompleteCount = activeGoalCards.filter(
    (goal) => goal.depositPlan.status === 'partial' || goal.depositPlan.status === 'not_started',
  ).length
  const goalsComplete = goalDepositIncompleteCount === 0
  const complete = periodComplete && accountsComplete && goalsComplete

  const messages: string[] = []
  if (!base.period) messages.push('Belum ada periode budget untuk bulan ini')
  if (base.totals.unreportedCount > 0) messages.push(`${base.totals.unreportedCount} pos belum dilaporkan`)
  if (base.totals.staleCount > 0) messages.push(`${base.totals.staleCount} laporan perlu diperbarui (>7 hari)`)
  if (base.totals.needsReviewCount > 0) messages.push(`${base.totals.needsReviewCount} laporan perlu ditinjau`)
  if (uncheckedAccountCount > 0) messages.push(`${uncheckedAccountCount} rekening belum diperiksa`)
  if (shortfallCount > 0) messages.push(`${shortfallCount} rekening kekurangan dukungan saldo`)
  if (goalDepositIncompleteCount > 0) {
    messages.push(`${goalDepositIncompleteCount} rencana setoran tujuan belum selesai`)
  }
  if (!complete && messages.length === 0) messages.push('Data belum lengkap')

  const completeness: SummaryCompleteness = {
    complete,
    periodComplete,
    accountsComplete,
    goalsComplete,
    asOfDate: base.today,
    latestReportDate,
    unreportedCount: base.totals.unreportedCount,
    staleCount: base.totals.staleCount,
    needsReviewCount: base.totals.needsReviewCount,
    uncheckedAccountCount,
    goalDepositIncompleteCount,
    shortfallCount,
    messages,
  }

  const separation: SummarySeparation = {
    consumptionInitial: base.totals.consumptionInitial,
    consumptionPlan: base.totals.consumptionPlan,
    consumptionRealization: base.totals.reportedConsumptionRealization,
    goalDepositPlan: base.totals.goalDepositPlan,
    goalDepositActual: goalPlanTotals.actualAllocatedAmount,
    fundingTotal: base.totals.fundedTotal,
    fundingGap: base.totals.fundingGap,
    recordedIncome: base.totals.recordedIncome,
    unallocatedIncome: base.totals.unallocatedIncome,
  }

  return {
    ...base,
    netWorth: accountsWs.netWorth,
    accountBackings: goalsWs.backings,
    shortfalls: goalsWs.shortfalls,
    goalCards,
    goalPlanTotals,
    attention,
    completeness,
    separation,
    assets: accountsWs.assets,
    liabilities: accountsWs.liabilities,
  }
}
