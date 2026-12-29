/**
 * Drizzle schema for AzBudget on Cloudflare D1 (DEV_PLAN §4.2).
 *
 * Every financial table carries `household_id`; queries must always scope by
 * it. The matching SQL migration lives in `migrations/0001_init.sql` and adds
 * triggers that Drizzle cannot express (pocket isolation/indexes and atomic
 * goal-allocation capacity).
 */
import { sql } from 'drizzle-orm'
import {
  check,
  index,
  integer,
  primaryKey,
  real,
  sqliteTable,
  text,
  uniqueIndex,
  type AnySQLiteColumn,
} from 'drizzle-orm/sqlite-core'

const AMOUNT_MAX = 999_999_999_999
const SAFE_MAX = 9_007_199_254_740_991
const LIMIT = sql.raw(String(AMOUNT_MAX))
const SAFE_LIMIT = sql.raw(String(SAFE_MAX))

const DATE_GLOB = "GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'"
const MONTH_GLOB =
  "GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]' AND substr(month, 6, 2) BETWEEN '01' AND '12'"

// ---------------------------------------------------------------------------
// Identity & access
// ---------------------------------------------------------------------------

export const users = sqliteTable(
  'users',
  {
    id: text('id').primaryKey(),
    oidcIssuer: text('oidc_issuer').notNull(),
    oidcSub: text('oidc_sub').notNull(),
    email: text('email').notNull(),
    name: text('name').notNull(),
    avatarUrl: text('avatar_url'),
    locale: text('locale').notNull().default('id'),
    theme: text('theme').notNull().default('system'),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
    deletedAt: text('deleted_at'),
  },
  (table) => [
    uniqueIndex('users_oidc_identity_unique').on(table.oidcIssuer, table.oidcSub),
    index('users_email_idx').on(table.email),
    check('users_theme_check', sql`${table.theme} IN ('light', 'dark', 'system')`),
  ],
)

export const sessions = sqliteTable(
  'sessions',
  {
    idHash: text('id_hash').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    createdAt: text('created_at').notNull(),
    expiresAt: text('expires_at').notNull(),
    lastSeenAt: text('last_seen_at').notNull(),
    revokedAt: text('revoked_at'),
    uaHash: text('ua_hash'),
  },
  (table) => [
    index('sessions_user_idx').on(table.userId),
    index('sessions_expires_idx').on(table.expiresAt),
  ],
)

export const rateLimits = sqliteTable('rate_limits', {
  key: text('key').primaryKey(),
  windowStart: integer('window_start').notNull(),
  count: integer('count').notNull(),
  expiresAt: integer('expires_at').notNull(),
})

export const households = sqliteTable(
  'households',
  {
    id: text('id').primaryKey(),
    name: text('name').notNull(),
    timezone: text('timezone').notNull().default('Asia/Jakarta'),
    currency: text('currency').notNull().default('IDR'),
    createdBy: text('created_by')
      .notNull()
      .references(() => users.id),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
    deletedAt: text('deleted_at'),
  },
  (table) => [
    index('households_created_by_idx').on(table.createdBy),
    check('households_currency_check', sql`${table.currency} = 'IDR'`),
  ],
)

export const householdMembers = sqliteTable(
  'household_members',
  {
    householdId: text('household_id')
      .notNull()
      .references(() => households.id, { onDelete: 'cascade' }),
    userId: text('user_id')
      .notNull()
      .references(() => users.id),
    role: text('role').notNull(),
    status: text('status').notNull().default('active'),
    joinedAt: text('joined_at').notNull(),
    leftAt: text('left_at'),
  },
  (table) => [
    primaryKey({ columns: [table.householdId, table.userId] }),
    // One active membership per user (one active household per account in MVP).
    uniqueIndex('household_members_one_active_per_user')
      .on(table.userId)
      .where(sql`${table.status} = 'active'`),
    index('household_members_household_status_idx').on(table.householdId, table.status),
    check('household_members_role_check', sql`${table.role} IN ('owner', 'member')`),
    check(
      'household_members_status_check',
      sql`${table.status} IN ('active', 'left', 'removed')`,
    ),
  ],
)

export const invitations = sqliteTable(
  'invitations',
  {
    id: text('id').primaryKey(),
    householdId: text('household_id')
      .notNull()
      .references(() => households.id, { onDelete: 'cascade' }),
    tokenHash: text('token_hash').notNull(),
    email: text('email'),
    createdBy: text('created_by')
      .notNull()
      .references(() => users.id),
    expiresAt: text('expires_at').notNull(),
    acceptedAt: text('accepted_at'),
    acceptedBy: text('accepted_by').references(() => users.id),
    revokedAt: text('revoked_at'),
    createdAt: text('created_at').notNull(),
  },
  (table) => [
    uniqueIndex('invitations_token_hash_unique').on(table.tokenHash),
    index('invitations_household_idx').on(table.householdId),
  ],
)

// ---------------------------------------------------------------------------
// Budget
// ---------------------------------------------------------------------------

export const budgetPeriods = sqliteTable(
  'budget_periods',
  {
    id: text('id').primaryKey(),
    householdId: text('household_id')
      .notNull()
      .references(() => households.id, { onDelete: 'cascade' }),
    month: text('month').notNull(),
    status: text('status').notNull().default('draft'),
    closedAt: text('closed_at'),
    closedBy: text('closed_by').references(() => users.id),
    closeCompleteness: text('close_completeness'),
    reopenCount: integer('reopen_count').notNull().default(0),
    revision: integer('revision').notNull().default(1),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (table) => [
    uniqueIndex('budget_periods_household_month_unique').on(table.householdId, table.month),
    index('budget_periods_household_status_idx').on(table.householdId, table.status),
    check('budget_periods_month_check', sql`${table.month} ${sql.raw(MONTH_GLOB)}`),
    check('budget_periods_status_check', sql`${table.status} IN ('draft', 'active', 'closed')`),
    check(
      'budget_periods_close_completeness_check',
      sql`${table.closeCompleteness} IS NULL OR ${table.closeCompleteness} IN ('complete', 'incomplete')`,
    ),
    check('budget_periods_reopen_count_check', sql`${table.reopenCount} >= 0`),
    check('budget_periods_revision_check', sql`${table.revision} >= 1`),
  ],
)

export const goals = sqliteTable(
  'goals',
  {
    id: text('id').primaryKey(),
    householdId: text('household_id')
      .notNull()
      .references(() => households.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    targetAmount: integer('target_amount'),
    targetDate: text('target_date'),
    ownerUserId: text('owner_user_id').references(() => users.id),
    note: text('note'),
    status: text('status').notNull().default('active'),
    completedAt: text('completed_at'),
    revision: integer('revision').notNull().default(1),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (table) => [
    index('goals_household_status_idx').on(table.householdId, table.status),
    check(
      'goals_target_amount_check',
      sql`${table.targetAmount} IS NULL OR (${table.targetAmount} BETWEEN 1 AND ${LIMIT})`,
    ),
    check('goals_target_date_check', sql`${table.targetDate} IS NULL OR ${table.targetDate} ${sql.raw(DATE_GLOB)}`),
    check('goals_status_check', sql`${table.status} IN ('active', 'completed', 'archived')`),
    check('goals_revision_check', sql`${table.revision} >= 1`),
  ],
)

export const accounts = sqliteTable(
  'accounts',
  {
    id: text('id').primaryKey(),
    householdId: text('household_id')
      .notNull()
      .references(() => households.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    type: text('type').notNull(),
    providerId: text('provider_id'),
    providerName: text('provider_name'),
    isDedicatedPocket: integer('is_dedicated_pocket').notNull().default(0),
    ownerUserId: text('owner_user_id').references(() => users.id),
    openingBalance: integer('opening_balance').notNull().default(0),
    openingDate: text('opening_date').notNull(),
    cachedBalance: integer('cached_balance').notNull().default(0),
    lastCheckedAt: text('last_checked_at'),
    status: text('status').notNull().default('active'),
    archivedAt: text('archived_at'),
    sortOrder: integer('sort_order').notNull().default(0),
    revision: integer('revision').notNull().default(1),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (table) => [
    index('accounts_household_status_idx').on(table.householdId, table.status),
    index('accounts_household_type_idx').on(table.householdId, table.type),
    check('accounts_type_check', sql`${table.type} IN ('bank', 'investment', 'cash', 'ewallet')`),
    check('accounts_dedicated_pocket_check', sql`${table.isDedicatedPocket} IN (0, 1)`),
    check(
      'accounts_dedicated_pocket_type_check',
      sql`${table.isDedicatedPocket} = 0 OR ${table.type} <> 'investment'`,
    ),
    check('accounts_status_check', sql`${table.status} IN ('active', 'archived')`),
    check('accounts_opening_balance_check', sql`${table.openingBalance} BETWEEN 0 AND ${LIMIT}`),
    check('accounts_opening_date_check', sql`${table.openingDate} ${sql.raw(DATE_GLOB)}`),
    check(
      'accounts_cached_balance_check',
      sql`${table.cachedBalance} BETWEEN -${SAFE_LIMIT} AND ${SAFE_LIMIT}`,
    ),
    check('accounts_revision_check', sql`${table.revision} >= 1`),
  ],
)

export const budgetItems = sqliteTable(
  'budget_items',
  {
    id: text('id').primaryKey(),
    householdId: text('household_id')
      .notNull()
      .references(() => households.id, { onDelete: 'cascade' }),
    periodId: text('period_id')
      .notNull()
      .references(() => budgetPeriods.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    kind: text('kind').notNull(),
    ownerUserId: text('owner_user_id').references(() => users.id),
    plannedAmount: integer('planned_amount').notNull(),
    note: text('note'),
    mode: text('mode'),
    pocketAccountId: text('pocket_account_id').references(() => accounts.id),
    goalId: text('goal_id').references(() => goals.id),
    sortOrder: integer('sort_order').notNull().default(0),
    revision: integer('revision').notNull().default(1),
    reportRevision: integer('report_revision').notNull().default(0),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (table) => [
    index('budget_items_household_period_idx').on(table.householdId, table.periodId),
    index('budget_items_household_goal_idx').on(table.householdId, table.goalId),
    // One pocket account serves at most one active summary item per period.
    uniqueIndex('budget_items_one_pocket_per_period')
      .on(table.periodId, table.pocketAccountId)
      .where(sql`${table.pocketAccountId} IS NOT NULL`),
    check('budget_items_kind_check', sql`${table.kind} IN ('expense', 'allowance', 'goal_deposit')`),
    check('budget_items_planned_amount_check', sql`${table.plannedAmount} BETWEEN 1 AND ${LIMIT}`),
    check(
      'budget_items_mode_shape_check',
      sql`(
        (${table.kind} = 'goal_deposit' AND ${table.mode} IS NULL AND ${table.goalId} IS NOT NULL AND ${table.pocketAccountId} IS NULL)
        OR
        (${table.kind} IN ('expense', 'allowance') AND ${table.mode} IN ('detail', 'summary_total', 'summary_pocket')
          AND ${table.goalId} IS NULL
          AND ((${table.mode} = 'summary_pocket' AND ${table.pocketAccountId} IS NOT NULL)
            OR (${table.mode} <> 'summary_pocket' AND ${table.pocketAccountId} IS NULL)))
      )`,
    ),
    check('budget_items_revision_check', sql`${table.revision} >= 1`),
    check('budget_items_report_revision_check', sql`${table.reportRevision} >= 0`),
  ],
)

export const budgetRevisions = sqliteTable(
  'budget_revisions',
  {
    id: text('id').primaryKey(),
    householdId: text('household_id')
      .notNull()
      .references(() => households.id, { onDelete: 'cascade' }),
    itemId: text('item_id')
      .notNull()
      .references(() => budgetItems.id, { onDelete: 'cascade' }),
    beforeAmount: integer('before_amount').notNull(),
    afterAmount: integer('after_amount').notNull(),
    reason: text('reason'),
    createdBy: text('created_by')
      .notNull()
      .references(() => users.id),
    createdAt: text('created_at').notNull(),
    operationId: text('operation_id').notNull(),
  },
  (table) => [
    uniqueIndex('budget_revisions_operation_unique').on(table.householdId, table.operationId),
    index('budget_revisions_item_idx').on(table.householdId, table.itemId, table.createdAt),
    check('budget_revisions_before_amount_check', sql`${table.beforeAmount} BETWEEN 1 AND ${LIMIT}`),
    check('budget_revisions_after_amount_check', sql`${table.afterAmount} BETWEEN 1 AND ${LIMIT}`),
  ],
)

export const fundingRecords = sqliteTable(
  'funding_records',
  {
    id: text('id').primaryKey(),
    householdId: text('household_id')
      .notNull()
      .references(() => households.id, { onDelete: 'cascade' }),
    periodId: text('period_id')
      .notNull()
      .references(() => budgetPeriods.id, { onDelete: 'cascade' }),
    itemId: text('item_id')
      .notNull()
      .references(() => budgetItems.id, { onDelete: 'cascade' }),
    amount: integer('amount').notNull(),
    sourceType: text('source_type').notNull(),
    sourceAccountId: text('source_account_id').references(() => accounts.id),
    sourceEventId: text('source_event_id').references(() => financialEvents.id),
    occurredOn: text('occurred_on').notNull(),
    note: text('note'),
    createdBy: text('created_by')
      .notNull()
      .references(() => users.id),
    createdAt: text('created_at').notNull(),
    operationId: text('operation_id').notNull(),
  },
  (table) => [
    uniqueIndex('funding_records_operation_unique').on(table.householdId, table.operationId),
    index('funding_records_item_idx').on(table.householdId, table.itemId),
    index('funding_records_period_idx').on(table.householdId, table.periodId),
    check('funding_records_amount_check', sql`${table.amount} BETWEEN 1 AND ${LIMIT}`),
    check(
      'funding_records_source_type_check',
      sql`${table.sourceType} IN ('account_transfer', 'new_income', 'external_unreconciled')`,
    ),
    check(
      'funding_records_source_shape_check',
      sql`(${table.sourceType} <> 'account_transfer' OR ${table.sourceAccountId} IS NOT NULL)
        AND (${table.sourceType} <> 'external_unreconciled' OR ${table.sourceAccountId} IS NULL)`,
    ),
    check('funding_records_occurred_on_check', sql`${table.occurredOn} ${sql.raw(DATE_GLOB)}`),
  ],
)

export const summaryReports = sqliteTable(
  'summary_reports',
  {
    id: text('id').primaryKey(),
    householdId: text('household_id')
      .notNull()
      .references(() => households.id, { onDelete: 'cascade' }),
    periodId: text('period_id')
      .notNull()
      .references(() => budgetPeriods.id, { onDelete: 'cascade' }),
    itemId: text('item_id')
      .notNull()
      .references(() => budgetItems.id, { onDelete: 'cascade' }),
    method: text('method').notNull(),
    reportedTotal: integer('reported_total'),
    reportedRemaining: integer('reported_remaining'),
    conditionDate: text('condition_date').notNull(),
    note: text('note'),
    status: text('status').notNull(),
    computedRealization: integer('computed_realization').notNull(),
    appliedAccountDelta: integer('applied_account_delta').notNull().default(0),
    baseReportId: text('base_report_id').references((): AnySQLiteColumn => summaryReports.id),
    revision: integer('revision').notNull(),
    createdBy: text('created_by')
      .notNull()
      .references(() => users.id),
    createdAt: text('created_at').notNull(),
    supersededAt: text('superseded_at'),
  },
  (table) => [
    uniqueIndex('summary_reports_item_revision_unique').on(table.itemId, table.revision),
    // Only one current (active or needs-review) snapshot per item.
    uniqueIndex('summary_reports_one_current_per_item')
      .on(table.itemId)
      .where(sql`${table.status} IN ('active', 'needs_review')`),
    index('summary_reports_item_status_idx').on(table.householdId, table.itemId, table.status),
    index('summary_reports_period_idx').on(table.householdId, table.periodId),
    check('summary_reports_method_check', sql`${table.method} IN ('total', 'pocket')`),
    check('summary_reports_status_check', sql`${table.status} IN ('active', 'superseded', 'needs_review')`),
    check(
      'summary_reports_totals_check',
      sql`(${table.reportedTotal} IS NULL OR ${table.reportedTotal} BETWEEN 0 AND ${LIMIT})
        AND (${table.reportedRemaining} IS NULL OR ${table.reportedRemaining} BETWEEN 0 AND ${LIMIT})`,
    ),
    check(
      'summary_reports_method_shape_check',
      sql`(
        (${table.method} = 'total' AND ${table.reportedTotal} IS NOT NULL AND ${table.reportedRemaining} IS NULL AND ${table.appliedAccountDelta} = 0)
        OR
        (${table.method} = 'pocket' AND ${table.reportedTotal} IS NULL AND ${table.reportedRemaining} IS NOT NULL)
      )`,
    ),
    check('summary_reports_realization_check', sql`${table.computedRealization} BETWEEN 0 AND ${LIMIT}`),
    check(
      'summary_reports_applied_delta_check',
      sql`${table.appliedAccountDelta} BETWEEN -${LIMIT} AND ${LIMIT}`,
    ),
    check('summary_reports_revision_check', sql`${table.revision} >= 1`),
    check('summary_reports_condition_date_check', sql`${table.conditionDate} ${sql.raw(DATE_GLOB)}`),
  ],
)

// ---------------------------------------------------------------------------
// Accounts, ledger, reconciliations
// ---------------------------------------------------------------------------

export const financialEvents = sqliteTable(
  'financial_events',
  {
    id: text('id').primaryKey(),
    householdId: text('household_id')
      .notNull()
      .references(() => households.id, { onDelete: 'cascade' }),
    periodId: text('period_id').references(() => budgetPeriods.id),
    kind: text('kind').notNull(),
    occurredOn: text('occurred_on').notNull(),
    description: text('description').notNull().default(''),
    note: text('note'),
    budgetItemId: text('budget_item_id').references(() => budgetItems.id),
    refundOfEventId: text('refund_of_event_id').references((): AnySQLiteColumn => financialEvents.id),
    goalId: text('goal_id').references(() => goals.id),
    status: text('status').notNull().default('posted'),
    createdBy: text('created_by')
      .notNull()
      .references(() => users.id),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
    revision: integer('revision').notNull().default(1),
    operationId: text('operation_id'),
  },
  (table) => [
    uniqueIndex('financial_events_operation_unique').on(table.householdId, table.operationId),
    index('financial_events_period_idx').on(table.householdId, table.periodId, table.kind, table.status),
    index('financial_events_item_idx').on(table.householdId, table.budgetItemId, table.status, table.occurredOn),
    index('financial_events_date_idx').on(table.householdId, table.occurredOn),
    index('financial_events_goal_idx').on(table.householdId, table.goalId),
    index('financial_events_refund_idx').on(table.householdId, table.refundOfEventId),
    check(
      'financial_events_kind_check',
      sql`${table.kind} IN ('income', 'expense', 'transfer', 'refund', 'adjustment', 'asset_purchase', 'liability_borrow', 'liability_payment', 'goal_use')`,
    ),
    check('financial_events_status_check', sql`${table.status} IN ('posted', 'scheduled', 'void')`),
    check('financial_events_occurred_on_check', sql`${table.occurredOn} ${sql.raw(DATE_GLOB)}`),
    check('financial_events_revision_check', sql`${table.revision} >= 1`),
    check('financial_events_description_length_check', sql`length(${table.description}) <= 500`),
    check('financial_events_note_length_check', sql`${table.note} IS NULL OR length(${table.note}) <= 500`),
    check('financial_events_refund_shape_check', sql`${table.kind} = 'refund' OR ${table.refundOfEventId} IS NULL`),
    check('financial_events_refund_self_check', sql`${table.refundOfEventId} IS NULL OR ${table.refundOfEventId} <> ${table.id}`),
    check('financial_events_goal_use_shape_check', sql`${table.kind} <> 'goal_use' OR ${table.goalId} IS NOT NULL`),
  ],
)

export const eventEntries = sqliteTable(
  'event_entries',
  {
    id: text('id').primaryKey(),
    eventId: text('event_id')
      .notNull()
      .references(() => financialEvents.id, { onDelete: 'cascade' }),
    householdId: text('household_id')
      .notNull()
      .references(() => households.id, { onDelete: 'cascade' }),
    accountId: text('account_id').references(() => accounts.id),
    assetId: text('asset_id').references(() => assets.id),
    liabilityId: text('liability_id').references(() => liabilities.id),
    deltaAmount: integer('delta_amount').notNull(),
  },
  (table) => [
    index('event_entries_event_idx').on(table.eventId),
    index('event_entries_account_idx').on(table.householdId, table.accountId),
    index('event_entries_asset_idx').on(table.householdId, table.assetId),
    index('event_entries_liability_idx').on(table.householdId, table.liabilityId),
    check(
      'event_entries_delta_amount_check',
      sql`${table.deltaAmount} BETWEEN -${LIMIT} AND ${LIMIT} AND ${table.deltaAmount} <> 0`,
    ),
    check(
      'event_entries_single_target_check',
      sql`((CASE WHEN ${table.accountId} IS NOT NULL THEN 1 ELSE 0 END)
        + (CASE WHEN ${table.assetId} IS NOT NULL THEN 1 ELSE 0 END)
        + (CASE WHEN ${table.liabilityId} IS NOT NULL THEN 1 ELSE 0 END)) = 1`,
    ),
  ],
)

export const accountReconciliations = sqliteTable(
  'account_reconciliations',
  {
    id: text('id').primaryKey(),
    householdId: text('household_id')
      .notNull()
      .references(() => households.id, { onDelete: 'cascade' }),
    accountId: text('account_id')
      .notNull()
      .references(() => accounts.id),
    checkedOn: text('checked_on').notNull(),
    recordedBalance: integer('recorded_balance').notNull(),
    actualBalance: integer('actual_balance').notNull(),
    difference: integer('difference').notNull(),
    adjustmentEventId: text('adjustment_event_id').references(() => financialEvents.id),
    note: text('note'),
    createdBy: text('created_by')
      .notNull()
      .references(() => users.id),
    createdAt: text('created_at').notNull(),
    operationId: text('operation_id').notNull(),
  },
  (table) => [
    uniqueIndex('account_reconciliations_operation_unique').on(table.householdId, table.operationId),
    index('account_reconciliations_account_idx').on(table.householdId, table.accountId, table.checkedOn),
    check('account_reconciliations_checked_on_check', sql`${table.checkedOn} ${sql.raw(DATE_GLOB)}`),
    check(
      'account_reconciliations_difference_check',
      sql`${table.difference} = ${table.actualBalance} - ${table.recordedBalance}`,
    ),
  ],
)

// ---------------------------------------------------------------------------
// Goals, allocations
// ---------------------------------------------------------------------------

export const goalAllocations = sqliteTable(
  'goal_allocations',
  {
    id: text('id').primaryKey(),
    householdId: text('household_id')
      .notNull()
      .references(() => households.id, { onDelete: 'cascade' }),
    goalId: text('goal_id')
      .notNull()
      .references(() => goals.id),
    accountId: text('account_id')
      .notNull()
      .references(() => accounts.id),
    amount: integer('amount').notNull(),
    status: text('status').notNull().default('active'),
    createdBy: text('created_by')
      .notNull()
      .references(() => users.id),
    createdAt: text('created_at').notNull(),
    releasedAt: text('released_at'),
    operationId: text('operation_id').notNull(),
    revision: integer('revision').notNull().default(1),
  },
  (table) => [
    uniqueIndex('goal_allocations_operation_unique').on(table.householdId, table.operationId),
    index('goal_allocations_goal_idx').on(table.householdId, table.goalId, table.status),
    index('goal_allocations_account_idx').on(table.householdId, table.accountId, table.status),
    check('goal_allocations_amount_check', sql`${table.amount} BETWEEN 1 AND ${LIMIT}`),
    check('goal_allocations_status_check', sql`${table.status} IN ('active', 'released', 'used')`),
    check(
      'goal_allocations_released_at_check',
      sql`(${table.status} = 'active' AND ${table.releasedAt} IS NULL) OR (${table.status} <> 'active' AND ${table.releasedAt} IS NOT NULL)`,
    ),
    check('goal_allocations_revision_check', sql`${table.revision} >= 1`),
  ],
)

export const goalAllocationEvents = sqliteTable(
  'goal_allocation_events',
  {
    id: text('id').primaryKey(),
    householdId: text('household_id')
      .notNull()
      .references(() => households.id, { onDelete: 'cascade' }),
    goalId: text('goal_id')
      .notNull()
      .references(() => goals.id),
    allocationId: text('allocation_id')
      .notNull()
      .references(() => goalAllocations.id),
    accountId: text('account_id')
      .notNull()
      .references(() => accounts.id),
    kind: text('kind').notNull(),
    amount: integer('amount').notNull(),
    eventId: text('event_id').references(() => financialEvents.id),
    note: text('note'),
    createdBy: text('created_by')
      .notNull()
      .references(() => users.id),
    createdAt: text('created_at').notNull(),
  },
  (table) => [
    index('goal_allocation_events_goal_idx').on(table.householdId, table.goalId, table.createdAt),
    index('goal_allocation_events_allocation_idx').on(table.householdId, table.allocationId),
    check('goal_allocation_events_amount_check', sql`${table.amount} BETWEEN 1 AND ${LIMIT}`),
    check(
      'goal_allocation_events_kind_check',
      sql`${table.kind} IN ('allocate', 'release', 'use', 'transfer_in', 'transfer_out')`,
    ),
    check('goal_allocation_events_use_shape_check', sql`${table.kind} <> 'use' OR ${table.eventId} IS NOT NULL`),
  ],
)

// ---------------------------------------------------------------------------
// Assets & liabilities
// ---------------------------------------------------------------------------

export const assets = sqliteTable(
  'assets',
  {
    id: text('id').primaryKey(),
    householdId: text('household_id')
      .notNull()
      .references(() => households.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    category: text('category').notNull(),
    ownerUserId: text('owner_user_id').references(() => users.id),
    note: text('note'),
    status: text('status').notNull().default('active'),
    revision: integer('revision').notNull().default(1),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (table) => [
    index('assets_household_status_idx').on(table.householdId, table.status),
    check('assets_status_check', sql`${table.status} IN ('active', 'archived')`),
    check('assets_revision_check', sql`${table.revision} >= 1`),
  ],
)

export const assetValuations = sqliteTable(
  'asset_valuations',
  {
    id: text('id').primaryKey(),
    assetId: text('asset_id')
      .notNull()
      .references(() => assets.id, { onDelete: 'cascade' }),
    householdId: text('household_id')
      .notNull()
      .references(() => households.id, { onDelete: 'cascade' }),
    value: integer('value').notNull(),
    valuedOn: text('valued_on').notNull(),
    note: text('note'),
    createdBy: text('created_by')
      .notNull()
      .references(() => users.id),
    createdAt: text('created_at').notNull(),
  },
  (table) => [
    index('asset_valuations_asset_idx').on(table.householdId, table.assetId, table.valuedOn, table.createdAt),
    check('asset_valuations_value_check', sql`${table.value} BETWEEN 0 AND ${LIMIT}`),
    check('asset_valuations_valued_on_check', sql`${table.valuedOn} ${sql.raw(DATE_GLOB)}`),
  ],
)

export const liabilities = sqliteTable(
  'liabilities',
  {
    id: text('id').primaryKey(),
    householdId: text('household_id')
      .notNull()
      .references(() => households.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    note: text('note'),
    status: text('status').notNull().default('active'),
    revision: integer('revision').notNull().default(1),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (table) => [
    index('liabilities_household_status_idx').on(table.householdId, table.status),
    check('liabilities_status_check', sql`${table.status} IN ('active', 'archived')`),
    check('liabilities_revision_check', sql`${table.revision} >= 1`),
  ],
)

export const liabilitySnapshots = sqliteTable(
  'liability_snapshots',
  {
    id: text('id').primaryKey(),
    liabilityId: text('liability_id')
      .notNull()
      .references(() => liabilities.id, { onDelete: 'cascade' }),
    householdId: text('household_id')
      .notNull()
      .references(() => households.id, { onDelete: 'cascade' }),
    balance: integer('balance').notNull(),
    valuedOn: text('valued_on').notNull(),
    note: text('note'),
    createdBy: text('created_by')
      .notNull()
      .references(() => users.id),
    createdAt: text('created_at').notNull(),
  },
  (table) => [
    index('liability_snapshots_liability_idx').on(
      table.householdId,
      table.liabilityId,
      table.valuedOn,
      table.createdAt,
    ),
    check('liability_snapshots_balance_check', sql`${table.balance} BETWEEN 0 AND ${LIMIT}`),
    check('liability_snapshots_valued_on_check', sql`${table.valuedOn} ${sql.raw(DATE_GLOB)}`),
  ],
)

// ---------------------------------------------------------------------------
// Reviews
// ---------------------------------------------------------------------------

export const monthlyReviews = sqliteTable(
  'monthly_reviews',
  {
    id: text('id').primaryKey(),
    householdId: text('household_id')
      .notNull()
      .references(() => households.id, { onDelete: 'cascade' }),
    periodId: text('period_id')
      .notNull()
      .references(() => budgetPeriods.id, { onDelete: 'cascade' }),
    checklistJson: text('checklist_json').notNull().default('{}'),
    note: text('note'),
    completeness: real('completeness'),
    createdBy: text('created_by')
      .notNull()
      .references(() => users.id),
    updatedAt: text('updated_at').notNull(),
    revision: integer('revision').notNull().default(1),
  },
  (table) => [
    uniqueIndex('monthly_reviews_period_unique').on(table.periodId),
    index('monthly_reviews_household_idx').on(table.householdId, table.periodId),
    check('monthly_reviews_completeness_check', sql`${table.completeness} IS NULL OR (${table.completeness} >= 0 AND ${table.completeness} <= 1)`),
    check('monthly_reviews_revision_check', sql`${table.revision} >= 1`),
  ],
)

export const reviewAcknowledgements = sqliteTable(
  'review_acknowledgements',
  {
    periodId: text('period_id')
      .notNull()
      .references(() => budgetPeriods.id, { onDelete: 'cascade' }),
    userId: text('user_id')
      .notNull()
      .references(() => users.id),
    reviewRevision: integer('review_revision').notNull(),
    acknowledgedAt: text('acknowledged_at').notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.periodId, table.userId] }),
    check('review_acknowledgements_revision_check', sql`${table.reviewRevision} >= 1`),
  ],
)

// ---------------------------------------------------------------------------
// Sync & audit infrastructure
// ---------------------------------------------------------------------------

export const syncOperations = sqliteTable(
  'sync_operations',
  {
    householdId: text('household_id')
      .notNull()
      .references(() => households.id, { onDelete: 'cascade' }),
    operationId: text('operation_id').notNull(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id),
    entityType: text('entity_type').notNull(),
    entityId: text('entity_id'),
    resultRevision: integer('result_revision'),
    responseJson: text('response_json').notNull(),
    createdAt: text('created_at').notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.householdId, table.operationId] }),
    index('sync_operations_household_created_idx').on(table.householdId, table.createdAt),
    check('sync_operations_result_revision_check', sql`${table.resultRevision} IS NULL OR ${table.resultRevision} >= 0`),
  ],
)

export const changeLog = sqliteTable(
  'change_log',
  {
    seq: integer('seq').primaryKey({ autoIncrement: true }),
    householdId: text('household_id')
      .notNull()
      .references(() => households.id, { onDelete: 'cascade' }),
    entityType: text('entity_type').notNull(),
    entityId: text('entity_id').notNull(),
    revision: integer('revision').notNull(),
    deleted: integer('deleted').notNull().default(0),
    changedAt: text('changed_at').notNull(),
  },
  (table) => [
    index('change_log_household_seq_idx').on(table.householdId, table.seq),
    index('change_log_entity_idx').on(table.householdId, table.entityType, table.entityId),
    check('change_log_deleted_check', sql`${table.deleted} IN (0, 1)`),
    check('change_log_revision_check', sql`${table.revision} >= 0`),
  ],
)

export const auditEvents = sqliteTable(
  'audit_events',
  {
    id: text('id').primaryKey(),
    householdId: text('household_id')
      .notNull()
      .references(() => households.id, { onDelete: 'cascade' }),
    actorUserId: text('actor_user_id')
      .notNull()
      .references(() => users.id),
    action: text('action').notNull(),
    entityType: text('entity_type').notNull(),
    entityId: text('entity_id').notNull(),
    beforeJson: text('before_json'),
    afterJson: text('after_json'),
    createdAt: text('created_at').notNull(),
    operationId: text('operation_id'),
  },
  (table) => [
    index('audit_events_household_created_idx').on(table.householdId, table.createdAt),
    index('audit_events_entity_idx').on(table.householdId, table.entityType, table.entityId, table.createdAt),
    index('audit_events_operation_idx').on(table.householdId, table.operationId),
  ],
)

/** All business tables in creation order (handy for schema tests / backups). */
export const schemaTables = {
  users,
  sessions,
  households,
  householdMembers,
  invitations,
  budgetPeriods,
  goals,
  accounts,
  budgetItems,
  budgetRevisions,
  fundingRecords,
  summaryReports,
  financialEvents,
  eventEntries,
  accountReconciliations,
  goalAllocations,
  goalAllocationEvents,
  assets,
  assetValuations,
  liabilities,
  liabilitySnapshots,
  monthlyReviews,
  reviewAcknowledgements,
  syncOperations,
  changeLog,
  auditEvents,
}
