/**
 * Atomic household onboarding (PRD §8.1).
 *
 * One D1 batch creates the household, owner membership, opening-balance
 * accounts, initial monthly budget + items, optional goals with real
 * allocations, optional partner invitation, and an audit record. Opening
 * balances set `cached_balance` directly and never create income events.
 */
import { dateInTimeZone, monthInTimeZone } from '../../shared/calendar'
import { AppError } from '../../shared/errors'
import { DEFAULTS } from '../../shared/constants'
import {
  onboardingInputSchema,
  onboardingInviteSchema,
  type OnboardingInput,
} from '../../shared/auth'
import { createInvitationRecord } from './invitations'
import { newId, parseInput, runBatch } from './helpers'

export interface CompleteOnboardingResult {
  householdId: string
  month: string
  invitation: { token: string; expiresAt: string } | null
}

export async function completeOnboarding(
  db: D1Database,
  input: { userId: string; rawInput: OnboardingInput; nowMs: number },
): Promise<CompleteOnboardingResult> {
  const parsed = parseInput(onboardingInputSchema, input.rawInput, 'onboarding')
  const nowIso = new Date(input.nowMs).toISOString()
  const today = dateInTimeZone(input.nowMs, parsed.timezone)
  const month = parsed.month ?? monthInTimeZone(input.nowMs, parsed.timezone)

  parsed.accounts.forEach((account, index) => {
    if (account.openingDate > today) {
      throw new AppError('VALIDATION_ERROR', 'Opening balance date cannot be in the future.', {
        issues: [
          {
            path: `accounts.${index}.openingDate`,
            code: 'custom',
            message: 'Tanggal saldo awal tidak boleh di masa depan',
          },
        ],
      })
    }
  })

  const existing = await db
    .prepare(
      "SELECT household_id FROM household_members WHERE user_id = ? AND status = 'active' LIMIT 1",
    )
    .bind(input.userId)
    .first<{ household_id: string }>()
  if (existing) {
    throw new AppError('CONFLICT', 'This account already has an active household.', {
      householdId: existing.household_id,
    })
  }

  const householdId = newId()
  const periodId = newId()
  const accountIds = parsed.accounts.map(() => newId())
  const goalIds = parsed.goals.map(() => newId())
  const itemIds = parsed.budgetItems.map(() => newId())
  const inviteInput =
    parsed.invite === null || parsed.invite === undefined
      ? null
      : parseInput(onboardingInviteSchema, parsed.invite, 'onboarding invite')
  const invitation = inviteInput ? await createInvitationRecord(input.nowMs) : null
  const auditId = newId()

  const statements: D1PreparedStatement[] = []

  // 1. Household + owner membership.
  statements.push(
    db
      .prepare(
        `INSERT INTO households (id, name, timezone, currency, created_by, created_at, updated_at, deleted_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, NULL)`,
      )
      .bind(householdId, parsed.householdName, parsed.timezone, DEFAULTS.currency, input.userId, nowIso, nowIso),
    db
      .prepare(
        `INSERT INTO household_members (household_id, user_id, role, status, joined_at, left_at)
         VALUES (?, ?, 'owner', 'active', ?, NULL)`,
      )
      .bind(householdId, input.userId, nowIso),
  )

  // 2. Accounts with dated opening balances.
  parsed.accounts.forEach((account, index) => {
    const accountId = accountIds[index]!
    const providerId = account.type === 'cash' ? null : (account.providerId ?? null)
    const providerName = account.type === 'cash' ? null : (account.providerName ?? null)
    const isDedicatedPocket = account.type === 'investment' ? 0 : account.isDedicatedPocket ? 1 : 0
    statements.push(
      db
        .prepare(
          `INSERT INTO accounts (id, household_id, name, type, provider_id, provider_name, is_dedicated_pocket,
             owner_user_id, opening_balance, opening_date, cached_balance, last_checked_at, status, archived_at,
             sort_order, revision, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, 'active', NULL, ?, 1, ?, ?)`,
        )
        .bind(
          accountId,
          householdId,
          account.name,
          account.type,
          providerId,
          providerName,
          isDedicatedPocket,
          account.owner === 'self' ? input.userId : null,
          account.openingBalance,
          account.openingDate,
          account.openingBalance,
          index,
          nowIso,
          nowIso,
        ),
    )
  })

  // 3. Goals and initial real allocations.
  parsed.goals.forEach((goal, index) => {
    const goalId = goalIds[index]!
    statements.push(
      db
        .prepare(
          `INSERT INTO goals (id, household_id, name, target_amount, target_date, owner_user_id, note,
             status, completed_at, revision, created_at, updated_at)
           VALUES (?, ?, ?, ?, NULL, ?, NULL, 'active', NULL, 1, ?, ?)`,
        )
        .bind(goalId, householdId, goal.name, goal.targetAmount ?? null, input.userId, nowIso, nowIso),
    )
    const allocation = goal.initialAllocation ?? 0
    if (allocation > 0 && goal.accountIndex !== null && goal.accountIndex !== undefined) {
      const accountId = accountIds[goal.accountIndex]!
      const allocationId = newId()
      const allocationEventId = newId()
      statements.push(
        db
          .prepare(
            `INSERT INTO goal_allocations (id, household_id, goal_id, account_id, amount, status, created_by,
               created_at, released_at, operation_id, revision)
             VALUES (?, ?, ?, ?, ?, 'active', ?, ?, NULL, ?, 1)`,
          )
          .bind(
            allocationId,
            householdId,
            goalId,
            accountId,
            allocation,
            input.userId,
            nowIso,
            `onboarding:goal:${index}`,
          ),
        db
          .prepare(
            `INSERT INTO goal_allocation_events (id, household_id, goal_id, allocation_id, account_id, kind,
               amount, event_id, note, created_by, created_at)
             VALUES (?, ?, ?, ?, ?, 'allocate', ?, NULL, NULL, ?, ?)`,
          )
          .bind(
            allocationEventId,
            householdId,
            goalId,
            allocationId,
            accountId,
            allocation,
            input.userId,
            nowIso,
          ),
      )
    }
  })

  // 4. Initial budget period + items.
  statements.push(
    db
      .prepare(
        `INSERT INTO budget_periods (id, household_id, month, status, closed_at, closed_by,
           close_completeness, reopen_count, revision, created_at, updated_at)
         VALUES (?, ?, ?, 'active', NULL, NULL, NULL, 0, 1, ?, ?)`,
      )
      .bind(periodId, householdId, month, nowIso, nowIso),
  )
  parsed.budgetItems.forEach((item, index) => {
    const isGoalDeposit = item.kind === 'goal_deposit'
    const mode = isGoalDeposit ? null : (item.mode ?? null)
    const pocketAccountId =
      !isGoalDeposit && mode === 'summary_pocket' && item.pocketAccountIndex !== null && item.pocketAccountIndex !== undefined
        ? accountIds[item.pocketAccountIndex]!
        : null
    const goalId =
      isGoalDeposit && item.goalIndex !== null && item.goalIndex !== undefined
        ? goalIds[item.goalIndex]!
        : null
    statements.push(
      db
        .prepare(
          `INSERT INTO budget_items (id, household_id, period_id, name, kind, owner_user_id, planned_amount,
             note, mode, pocket_account_id, goal_id, sort_order, revision, report_revision, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, 0, ?, ?)`,
        )
        .bind(
          itemIds[index]!,
          householdId,
          periodId,
          item.name,
          item.kind,
          item.owner === 'self' ? input.userId : null,
          item.plannedAmount,
          item.note ?? null,
          mode,
          pocketAccountId,
          goalId,
          index,
          nowIso,
          nowIso,
        ),
    )
  })

  // 5. Optional invitation + audit trail.
  if (invitation) {
    const inviteAuditId = newId()
    statements.push(
      db
        .prepare(
          `INSERT INTO invitations (id, household_id, token_hash, email, created_by, expires_at,
             accepted_at, accepted_by, revoked_at, created_at)
           VALUES (?, ?, ?, ?, ?, ?, NULL, NULL, NULL, ?)`,
        )
        .bind(
          invitation.id,
          householdId,
          invitation.tokenHash,
          inviteInput?.email ?? null,
          input.userId,
          invitation.expiresAt,
          invitation.createdAt,
        ),
      db
        .prepare(
          `INSERT INTO audit_events (id, household_id, actor_user_id, action, entity_type, entity_id,
             before_json, after_json, created_at, operation_id)
           VALUES (?, ?, ?, 'invitation.create', 'invitation', ?, NULL, ?, ?, NULL)`,
        )
        .bind(
          inviteAuditId,
          householdId,
          input.userId,
          invitation.id,
          JSON.stringify({ email: inviteInput?.email ?? null, expiresAt: invitation.expiresAt }),
          nowIso,
        ),
    )
  }
  statements.push(
    db
      .prepare(
        `INSERT INTO audit_events (id, household_id, actor_user_id, action, entity_type, entity_id,
           before_json, after_json, created_at, operation_id)
         VALUES (?, ?, ?, 'household.create', 'household', ?, NULL, ?, ?, NULL)`,
      )
      .bind(
        auditId,
        householdId,
        input.userId,
        householdId,
        JSON.stringify({
          name: parsed.householdName,
          timezone: parsed.timezone,
          month,
          accounts: parsed.accounts.length,
          budgetItems: parsed.budgetItems.length,
          goals: parsed.goals.length,
          invited: Boolean(invitation),
        }),
        nowIso,
      ),
  )

  try {
    await runBatch(db, statements)
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    if (message.includes('household_members.user_id') || message.includes('household_members_one_active_per_user')) {
      throw new AppError('CONFLICT', 'This account already has an active household.')
    }
    throw error
  }

  return {
    householdId,
    month,
    invitation: invitation ? { token: invitation.token, expiresAt: invitation.expiresAt } : null,
  }
}
