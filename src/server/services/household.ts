/**
 * Household overview, settings, and membership-scoped read helpers.
 */
import { AppError } from '../../shared/errors'
import {
  householdUpdateSchema,
  type FinancialEventDetail,
  type HouseholdOverview,
  type HouseholdSummary,
  type HouseholdUpdateInput,
} from '../../shared/auth'
import type { HouseholdRow } from '../db/queries'
import { listActiveMembers, mapHousehold, requireActiveMembershipMaybe } from './auth'
import { requireOwner } from './invitations'
import { newId, parseInput, runBatch } from './helpers'

interface RawHouseholdRow {
  id: string
  name: string
  timezone: string
  currency: string
  created_by: string
  created_at: string
  updated_at: string
  deleted_at: string | null
}

export function toHouseholdSummary(row: HouseholdRow): HouseholdSummary {
  return {
    id: row.id,
    name: row.name,
    timezone: row.timezone,
    currency: row.currency,
    createdBy: row.createdBy,
    createdAt: row.createdAt,
  }
}

export async function getHouseholdOverview(
  db: D1Database,
  householdId: string,
): Promise<HouseholdOverview> {
  const household = await db
    .prepare(
      `SELECT id, name, timezone, currency, created_by, created_at, updated_at, deleted_at
       FROM households WHERE id = ? AND deleted_at IS NULL LIMIT 1`,
    )
    .bind(householdId)
    .first<RawHouseholdRow>()
  if (!household) throw new AppError('NOT_FOUND', 'Household was not found.')

  const members = await listActiveMembers(db, householdId)

  const accountResult = await db
    .prepare(
      `SELECT id, name, type, provider_id, provider_name, is_dedicated_pocket, owner_user_id,
              opening_balance, opening_date, cached_balance, status
       FROM accounts
       WHERE household_id = ?
       ORDER BY sort_order, created_at, id`,
    )
    .bind(householdId)
    .all<{
      id: string
      name: string
      type: string
      provider_id: string | null
      provider_name: string | null
      is_dedicated_pocket: number
      owner_user_id: string | null
      opening_balance: number
      opening_date: string
      cached_balance: number
      status: string
    }>()

  const period = await db
    .prepare(
      `SELECT id, month, status FROM budget_periods
       WHERE household_id = ?
       ORDER BY month DESC LIMIT 1`,
    )
    .bind(householdId)
    .first<{ id: string; month: string; status: string }>()

  let budget: HouseholdOverview['budget'] = null
  if (period) {
    const itemResult = await db
      .prepare(
        `SELECT id, name, kind, owner_user_id, planned_amount, mode, pocket_account_id,
                goal_id, note, sort_order
         FROM budget_items
         WHERE household_id = ? AND period_id = ?
         ORDER BY sort_order, created_at, id`,
      )
      .bind(householdId, period.id)
      .all<{
        id: string
        name: string
        kind: string
        owner_user_id: string | null
        planned_amount: number
        mode: string | null
        pocket_account_id: string | null
        goal_id: string | null
        note: string | null
        sort_order: number
      }>()
    budget = {
      periodId: period.id,
      month: period.month,
      status: period.status === 'closed' ? 'closed' : period.status === 'draft' ? 'draft' : 'active',
      items: itemResult.results.map((item) => ({
        id: item.id,
        name: item.name,
        kind:
          item.kind === 'allowance' ? 'allowance' : item.kind === 'goal_deposit' ? 'goal_deposit' : 'expense',
        ownerUserId: item.owner_user_id,
        plannedAmount: item.planned_amount,
        mode:
          item.mode === 'detail' || item.mode === 'summary_total' || item.mode === 'summary_pocket'
            ? item.mode
            : null,
        pocketAccountId: item.pocket_account_id,
        goalId: item.goal_id,
        note: item.note,
        sortOrder: item.sort_order,
      })),
    }
  }

  const goalResult = await db
    .prepare(
      `SELECT id, name, target_amount, status FROM goals
       WHERE household_id = ? AND status <> 'archived'
       ORDER BY CASE status WHEN 'active' THEN 0 ELSE 1 END, created_at, id`,
    )
    .bind(householdId)
    .all<{ id: string; name: string; target_amount: number | null; status: string }>()
  const allocationResult = await db
    .prepare(
      `SELECT goal_id, COALESCE(SUM(amount), 0) AS allocated
       FROM goal_allocations
       WHERE household_id = ? AND status = 'active'
       GROUP BY goal_id`,
    )
    .bind(householdId)
    .all<{ goal_id: string; allocated: number }>()
  const allocatedByGoal = new Map(
    allocationResult.results.map((row) => [row.goal_id, Number(row.allocated)]),
  )

  return {
    household: toHouseholdSummary(mapHousehold(household)),
    members,
    accounts: accountResult.results.map((account) => ({
      id: account.id,
      name: account.name,
      type:
        account.type === 'investment' || account.type === 'cash' || account.type === 'ewallet'
          ? account.type
          : 'bank',
      providerId: account.provider_id ?? null,
      providerName: account.provider_name ?? null,
      isDedicatedPocket: Boolean(account.is_dedicated_pocket),
      ownerUserId: account.owner_user_id,
      openingBalance: account.opening_balance,
      openingDate: account.opening_date,
      cachedBalance: account.cached_balance,
      status: account.status === 'archived' ? 'archived' : 'active',
    })),
    budget,
    goals: goalResult.results.map((goal) => ({
      id: goal.id,
      name: goal.name,
      targetAmount: goal.target_amount,
      status:
        goal.status === 'completed' ? 'completed' : goal.status === 'archived' ? 'archived' : 'active',
      allocatedAmount: allocatedByGoal.get(goal.id) ?? 0,
    })),
  }
}

export async function updateHousehold(
  db: D1Database,
  input: {
    householdId: string
    actorUserId: string
    rawInput: HouseholdUpdateInput
    nowMs: number
  },
): Promise<HouseholdSummary> {
  const parsed = parseInput(householdUpdateSchema, input.rawInput, 'household update')
  await requireOwner(db, input.householdId, input.actorUserId)
  const before = await db
    .prepare(
      `SELECT id, name, timezone, currency, created_by, created_at, updated_at, deleted_at
       FROM households WHERE id = ? AND deleted_at IS NULL LIMIT 1`,
    )
    .bind(input.householdId)
    .first<RawHouseholdRow>()
  if (!before) throw new AppError('NOT_FOUND', 'Household was not found.')

  const nowIso = new Date(input.nowMs).toISOString()
  const auditId = newId()
  await runBatch(db, [
    db
      .prepare(
        `UPDATE households
         SET name = COALESCE(?, name), timezone = COALESCE(?, timezone), updated_at = ?
         WHERE id = ? AND deleted_at IS NULL`,
      )
      .bind(parsed.name ?? null, parsed.timezone ?? null, nowIso, input.householdId),
    db
      .prepare(
        `INSERT INTO audit_events (id, household_id, actor_user_id, action, entity_type, entity_id,
           before_json, after_json, created_at, operation_id)
         VALUES (?, ?, ?, 'household.update', 'household', ?, ?, ?, ?, NULL)`,
      )
      .bind(
        auditId,
        input.householdId,
        input.actorUserId,
        input.householdId,
        JSON.stringify({ name: before.name, timezone: before.timezone }),
        JSON.stringify({
          name: parsed.name ?? before.name,
          timezone: parsed.timezone ?? before.timezone,
        }),
        nowIso,
      ),
  ])
  const updated = await db
    .prepare(
      `SELECT id, name, timezone, currency, created_by, created_at, updated_at, deleted_at
       FROM households WHERE id = ? LIMIT 1`,
    )
    .bind(input.householdId)
    .first<RawHouseholdRow>()
  if (!updated) throw new AppError('NOT_FOUND', 'Household was not found.')
  return toHouseholdSummary(mapHousehold(updated))
}

/**
 * Membership-scoped household read used by `/api/households/:id`. Returns null
 * for both "does not exist" and "not a member" so routes can answer 404
 * without revealing whether the ID exists.
 */
export async function getHouseholdForMember(
  db: D1Database,
  householdId: string,
  userId: string,
): Promise<{ household: HouseholdSummary; role: 'owner' | 'member'; joinedAt: string } | null> {
  const membership = await requireActiveMembershipMaybe(db, householdId, userId)
  if (!membership) return null
  return {
    household: toHouseholdSummary(membership.household),
    role: membership.role,
    joinedAt: membership.joinedAt,
  }
}

export async function getFinancialEventDetail(
  db: D1Database,
  householdId: string,
  eventId: string,
): Promise<FinancialEventDetail | null> {
  const event = await db
    .prepare(
      `SELECT id, kind, status, occurred_on, description, note, budget_item_id, created_at, created_by
       FROM financial_events
       WHERE id = ? AND household_id = ?
       LIMIT 1`,
    )
    .bind(eventId, householdId)
    .first<{
      id: string
      kind: string
      status: string
      occurred_on: string
      description: string
      note: string | null
      budget_item_id: string | null
      created_at: string
      created_by: string
    }>()
  if (!event) return null
  const entryResult = await db
    .prepare(
      `SELECT id, account_id, delta_amount
       FROM event_entries
       WHERE household_id = ? AND event_id = ?
       ORDER BY rowid`,
    )
    .bind(householdId, eventId)
    .all<{
      id: string
      account_id: string | null
      delta_amount: number
    }>()
  return {
    id: event.id,
    kind: event.kind,
    status: event.status,
    occurredOn: event.occurred_on,
    description: event.description ?? null,
    note: event.note,
    budgetItemId: event.budget_item_id,
    createdAt: event.created_at,
    createdBy: event.created_by,
    entries: entryResult.results.map((entry) => ({
      id: entry.id,
      accountId: entry.account_id ?? '',
      delta: entry.delta_amount,
    })),
  }
}
