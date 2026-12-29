/**
 * Phase 3 shared contracts: monthly budget management, funding, editable
 * detail events, summary previews, monthly review, and history filters.
 */
import { z } from 'zod'
import {
  amountSchema,
  dateSchema,
  descriptionSchema,
  fundingSourceTypeSchema,
  itemKindSchema,
  itemModeSchema,
  monthSchema,
  nameSchema,
  nonNegativeAmountSchema,
  noteSchema,
  uuidSchema,
} from './schemas'
import { operationContextSchema, operationIdSchema } from './inputs'
import type { MemberSummary } from './auth'

export const signedAmountSchema = z
  .number()
  .int('Nominal harus bilangan bulat Rupiah')
  .min(-999_999_999_999, 'Nominal melebihi batas minimum')
  .max(999_999_999_999, 'Nominal melebihi batas maksimum')
  .refine((value) => value !== 0, 'Nominal tidak boleh nol')

// ---------------------------------------------------------------------------
// Budget periods and items
// ---------------------------------------------------------------------------

export const budgetPeriodCreateSchema = operationContextSchema.extend({
  month: monthSchema,
  copyFromMonth: monthSchema.nullable().optional(),
})
export type BudgetPeriodCreateInput = z.input<typeof budgetPeriodCreateSchema>

export const budgetItemCreateSchema = operationContextSchema.extend({
  periodId: uuidSchema,
  name: nameSchema,
  kind: itemKindSchema,
  ownerUserId: uuidSchema.nullable().optional(),
  plannedAmount: amountSchema,
  note: noteSchema.nullable().optional(),
  mode: itemModeSchema.nullable().optional(),
  pocketAccountId: uuidSchema.nullable().optional(),
  goalId: uuidSchema.nullable().optional(),
  sortOrder: z.number().int().min(0).max(999).optional(),
})
export type BudgetItemCreateInput = z.input<typeof budgetItemCreateSchema>

export const budgetItemUpdateSchema = operationContextSchema.extend({
  itemId: uuidSchema,
  baseRevision: z.number().int().min(1),
  name: nameSchema.optional(),
  ownerUserId: uuidSchema.nullable().optional(),
  note: noteSchema.nullable().optional(),
  mode: itemModeSchema.nullable().optional(),
  pocketAccountId: uuidSchema.nullable().optional(),
  goalId: uuidSchema.nullable().optional(),
  sortOrder: z.number().int().min(0).max(999).optional(),
})
export type BudgetItemUpdateInput = z.input<typeof budgetItemUpdateSchema>

export const budgetItemRevisionSchema = operationContextSchema.extend({
  itemId: uuidSchema,
  baseRevision: z.number().int().min(1),
  amount: amountSchema,
  reason: noteSchema.nullable().optional(),
})
export type BudgetItemRevisionInput = z.input<typeof budgetItemRevisionSchema>

export const budgetItemDeleteSchema = operationContextSchema.extend({
  itemId: uuidSchema,
  baseRevision: z.number().int().min(1),
})
export type BudgetItemDeleteInput = z.input<typeof budgetItemDeleteSchema>

export const fundingCreateSchema = operationContextSchema.extend({
  itemId: uuidSchema,
  amount: amountSchema,
  sourceType: fundingSourceTypeSchema,
  sourceAccountId: uuidSchema.nullable().optional(),
  occurredOn: dateSchema,
  note: noteSchema.nullable().optional(),
  alsoRevise: z.boolean().optional(),
  baseRevision: z.number().int().min(1).nullable().optional(),
})
export type FundingCreateInput = z.input<typeof fundingCreateSchema>

// ---------------------------------------------------------------------------
// Detail events: adjustment + edit/delete
// ---------------------------------------------------------------------------

export const recordAdjustmentInputSchema = operationContextSchema.extend({
  accountId: uuidSchema,
  amount: signedAmountSchema,
  occurredOn: dateSchema,
  description: descriptionSchema.optional(),
  note: noteSchema.nullable().optional(),
})
export type RecordAdjustmentInput = z.input<typeof recordAdjustmentInputSchema>

export const updateEventInputSchema = operationContextSchema.extend({
  eventId: uuidSchema,
  baseRevision: z.number().int().min(1),
  occurredOn: dateSchema.optional(),
  amount: amountSchema.optional(),
  accountId: uuidSchema.optional(),
  fromAccountId: uuidSchema.optional(),
  toAccountId: uuidSchema.optional(),
  budgetItemId: uuidSchema.nullable().optional(),
  refundOfEventId: uuidSchema.nullable().optional(),
  description: descriptionSchema.optional(),
  note: noteSchema.nullable().optional(),
})
export type UpdateEventInput = z.input<typeof updateEventInputSchema>

export const deleteEventInputSchema = operationContextSchema.extend({
  eventId: uuidSchema,
  baseRevision: z.number().int().min(1),
  reason: noteSchema.nullable().optional(),
})
export type DeleteEventInput = z.input<typeof deleteEventInputSchema>

// ---------------------------------------------------------------------------
// Summary report preview
// ---------------------------------------------------------------------------

const summaryPreviewBase = {
  itemId: uuidSchema,
  conditionDate: dateSchema,
}

export const summaryPreviewInputSchema = z.discriminatedUnion('method', [
  z.object({
    ...summaryPreviewBase,
    method: z.literal('total'),
    reportedTotal: nonNegativeAmountSchema,
  }),
  z.object({
    ...summaryPreviewBase,
    method: z.literal('pocket'),
    reportedRemaining: nonNegativeAmountSchema,
  }),
])
export type SummaryPreviewInput = z.input<typeof summaryPreviewInputSchema>

// ---------------------------------------------------------------------------
// Monthly review, close, reopen
// ---------------------------------------------------------------------------

export const remainingTreatmentSchema = z.enum([
  'keep_in_account',
  'allocate_to_goal',
  'carry_to_next_month',
])
export type RemainingFundsTreatment = z.infer<typeof remainingTreatmentSchema>

export const saveReviewInputSchema = operationContextSchema.extend({
  periodId: uuidSchema,
  checklist: z
    .array(
      z.object({
        key: z.string().trim().min(1).max(40),
        checked: z.boolean(),
      }),
    )
    .max(12)
    .default([]),
  remainingTreatment: remainingTreatmentSchema.optional().default('keep_in_account'),
  flaggedAccountIds: z.array(uuidSchema).max(50).optional().default([]),
  note: noteSchema.nullable().optional(),
  acknowledge: z.boolean().optional(),
})
export type SaveReviewInput = z.input<typeof saveReviewInputSchema>

export const acknowledgeReviewInputSchema = operationContextSchema.extend({
  periodId: uuidSchema,
})
export type AcknowledgeReviewInput = z.input<typeof acknowledgeReviewInputSchema>

export const closePeriodInputSchema = operationContextSchema.extend({
  periodId: uuidSchema,
  confirmIncomplete: z.boolean().optional(),
  reason: noteSchema.nullable().optional(),
})
export type ClosePeriodInput = z.input<typeof closePeriodInputSchema>

export const reopenPeriodInputSchema = operationContextSchema.extend({
  periodId: uuidSchema,
  reason: noteSchema.nullable().optional(),
})
export type ReopenPeriodInput = z.input<typeof reopenPeriodInputSchema>

// ---------------------------------------------------------------------------
// Response contracts
// ---------------------------------------------------------------------------

export type BudgetPeriodStatus = 'draft' | 'active' | 'closed'
export type BudgetItemKind = 'expense' | 'allowance' | 'goal_deposit'
export type BudgetItemMode = 'detail' | 'summary_total' | 'summary_pocket'
export type FundingSourceType = 'account_transfer' | 'new_income' | 'external_unreconciled'

export interface BudgetPeriodView {
  id: string
  month: string
  status: BudgetPeriodStatus
  closedAt: string | null
  closedBy: string | null
  closedByName: string | null
  closeCompleteness: 'complete' | 'incomplete' | null
  reopenCount: number
  revision: number
}

export interface BudgetRevisionView {
  id: string
  beforeAmount: number
  afterAmount: number
  reason: string | null
  createdBy: string
  createdByName: string
  createdAt: string
}

export interface FundingRecordView {
  id: string
  amount: number
  sourceType: FundingSourceType
  sourceAccountId: string | null
  sourceAccountName: string | null
  sourceEventId: string | null
  occurredOn: string
  note: string | null
  createdBy: string
  createdByName: string
  createdAt: string
  unreconciled: boolean
}

export interface SummaryReportView {
  id: string
  method: 'total' | 'pocket'
  reportedTotal: number | null
  reportedRemaining: number | null
  computedRealization: number
  appliedAccountDelta: number
  conditionDate: string
  note: string | null
  status: 'active' | 'superseded' | 'needs_review'
  revision: number
  createdBy: string
  createdByName: string
  createdAt: string
  supersededAt: string | null
  ageDays: number
  stale: boolean
  isCurrent: boolean
}

export interface DetailSourceView {
  accountId: string
  accountName: string
  amount: number
}

export interface BudgetItemView {
  id: string
  periodId: string
  name: string
  kind: BudgetItemKind
  ownerUserId: string | null
  ownerName: string
  plannedAmount: number
  note: string | null
  mode: BudgetItemMode | null
  pocketAccountId: string | null
  pocketAccountName: string | null
  goalId: string | null
  goalName: string | null
  sortOrder: number
  revision: number
  reportRevision: number
  revisionsTotal: number
  currentBudget: number
  realization: number | null
  realizationSource:
    | 'detail'
    | 'summary_total'
    | 'summary_pocket'
    | 'not_reported'
    | 'goal_deposit'
  reportId: string | null
  reportStatus: 'active' | 'needs_review' | null
  reportConditionDate: string | null
  reportCreatedAt: string | null
  reportAgeDays: number | null
  stale: boolean
  needsReview: boolean
  unreported: boolean
  varianceToPlan: number | null
  varianceToCurrent: number | null
  overPlan: boolean
  overCurrent: boolean
  fundedAmount: number
  fundingGap: number
  unfunded: boolean
  fundingSurplus: number
  hasRecords: boolean
  modeLocked: boolean
  latestEventOn: string | null
  detailSources: DetailSourceView[]
  revisions: BudgetRevisionView[]
  fundingRecords: FundingRecordView[]
  reports: SummaryReportView[]
}

export interface BudgetWorkspaceTotals {
  plannedIncome: number
  recordedIncome: number
  consumptionInitial: number
  consumptionPlan: number
  goalDepositPlan: number
  totalPlan: number
  totalInitial: number
  unallocatedIncome: number
  exceedsPlannedIncome: boolean
  fundedTotal: number
  fundingGap: number
  hasUnfunded: boolean
  reportedConsumptionRealization: number
  includesReportedUsage: boolean
  combinedLabel: string | null
  complete: boolean
  unreportedCount: number
  staleCount: number
  needsReviewCount: number
  unreportedItemIds: string[]
  staleItemIds: string[]
  needsReviewItemIds: string[]
}

export interface BudgetWarningView {
  code: 'UNBALANCED_PLAN' | 'UNFUNDED_PLAN' | 'OVER_INITIAL' | 'OVER_CURRENT'
  severity: 'danger' | 'warn'
  message: string
  itemIds?: string[]
  amount?: number
}

export interface MonthlyReviewView {
  id: string | null
  checklist: Array<{ key: string; checked: boolean }>
  remainingTreatment: RemainingFundsTreatment
  flaggedAccountIds: string[]
  note: string | null
  revision: number
  completeness: number | null
  updatedAt: string | null
  updatedBy: string | null
  acknowledgements: Array<{ userId: string; name: string; acknowledgedAt: string }>
}

export interface BudgetAccountView {
  id: string
  name: string
  type: 'bank' | 'investment' | 'cash' | 'ewallet'
  providerId: string | null
  providerName: string | null
  isDedicatedPocket: boolean
  ownerUserId: string | null
  openingBalance: number
  openingDate: string
  cachedBalance: number
  lastCheckedAt: string | null
  status: 'active' | 'archived'
}

export interface BudgetGoalView {
  id: string
  name: string
  targetAmount: number | null
  status: 'active' | 'completed' | 'archived'
  allocatedAmount: number
}

export interface BudgetWorkspace {
  household: { id: string; name: string; timezone: string; currency: string }
  today: string
  month: string
  periods: Array<{ id: string; month: string; status: BudgetPeriodStatus }>
  period: BudgetPeriodView | null
  members: MemberSummary[]
  accounts: BudgetAccountView[]
  goals: BudgetGoalView[]
  items: BudgetItemView[]
  totals: BudgetWorkspaceTotals
  warnings: BudgetWarningView[]
  review: MonthlyReviewView
  accountsUncheckedCount: number
}

export interface SummaryPreviewResult {
  itemId: string
  method: 'total' | 'pocket'
  plannedAmount: number
  currentBudget: number
  previousRealization: number | null
  previousConditionDate: string | null
  previousReportedTotal: number | null
  previousReportedRemaining: number | null
  reportedTotal: number | null
  reportedRemaining: number | null
  computedRealization: number | null
  deltaFromPrevious: number | null
  varianceToPlan: number | null
  varianceToCurrent: number | null
  overPlan: boolean
  overCurrent: boolean
  isNegative: boolean
  negativeMessage: string | null
  adjustmentDelta: number | null
  accountId: string | null
  accountBalanceAfter: number | null
  openingBalance: number | null
  totalInflows: number | null
  totalNonSpendOutflows: number | null
  inflows: number[]
  nonSpendOutflows: number[]
  conditionDate: string
  baseRevision: number
  staleWarning: string | null
}

export interface BudgetItemMutationResult {
  itemId: string
  operationId: string
  revision: number
  reportRevision: number
  currentBudget?: number
  plannedAmount?: number
  deleted?: boolean
}

export interface BudgetPeriodMutationResult {
  periodId: string
  month: string
  status: BudgetPeriodStatus
  closeCompleteness: 'complete' | 'incomplete' | null
  reopenCount: number
  revision: number
  completeness?: {
    complete: boolean
    unreportedCount: number
    staleCount: number
    needsReviewCount: number
  }
}

export interface FundingCreateResult {
  fundingId: string
  operationId: string
  itemId: string
  periodId: string
  amount: number
  sourceType: FundingSourceType
  sourceAccountId: string | null
  sourceEventId: string | null
  eventStatus: 'posted' | 'scheduled' | null
  revisedTo: number | null
  itemRevision: number
  createdAt: string
}

export interface SummaryReportResult {
  reportId: string
  operationId: string
  itemId: string
  periodId: string
  method: 'total' | 'pocket'
  status: 'active'
  revision: number
  reportRevision: number
  reportedTotal: number | null
  reportedRemaining: number | null
  computedRealization: number
  appliedAccountDelta: number
  adjustmentDelta: number
  adjustmentEventId: string | null
  accountId: string | null
  accountBalanceAfter: number | null
  baseReportId: string | null
  supersededReportId: string | null
  conditionDate: string
  note: string | null
  createdAt: string
}

export interface EventMutationResult {
  eventId: string
  operationId: string
  kind: string
  status: 'posted' | 'scheduled' | 'void'
  occurredOn: string
  periodId: string | null
  budgetItemId: string | null
  amount: number
  revision: number
  accountBalances: Array<{ accountId: string; balanceAfter: number | null }>
  snapshotsMarkedNeedsReview: string[]
  createdAt: string
  deleted?: boolean
}

export interface HistoryEntryView {
  id: string
  accountId: string | null
  accountName: string
  delta: number
}

export interface HistoryEventView {
  id: string
  kind: string
  status: 'posted' | 'scheduled' | 'void'
  occurredOn: string
  periodId: string | null
  periodMonth: string | null
  description: string
  note: string | null
  budgetItemId: string | null
  budgetItemName: string | null
  budgetItemKind: BudgetItemKind | null
  refundOfEventId: string | null
  refundOfDescription: string | null
  createdBy: string
  createdByName: string
  createdAt: string
  updatedAt: string
  revision: number
  amount: number
  entries: HistoryEntryView[]
  editable: boolean
  deletable: boolean
}

export interface HistoryFilters {
  month: string | null
  accountId: string | null
  budgetItemId: string | null
  createdBy: string | null
  search: string
  kind: string | null
  status: string | null
}

export interface HistoryResponse {
  events: HistoryEventView[]
  total: number
  filters: HistoryFilters
  accounts: Array<{ id: string; name: string; type: string; status: string }>
  items: Array<{ id: string; name: string; month: string; periodId: string }>
  members: Array<{ userId: string; name: string }>
  periods: Array<{ id: string; month: string; status: BudgetPeriodStatus }>
}

// ---------------------------------------------------------------------------
// Shared helper for validation messages used by UI forms
// ---------------------------------------------------------------------------

export const PHASE3_OPERATION_PREFIX = 'p3'

export function freshOperationId(prefix = PHASE3_OPERATION_PREFIX): string {
  const random =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID()
      : `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`
  return `${prefix}-${random}`
}

export { operationIdSchema }
