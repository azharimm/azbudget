/**
 * Phase 4 shared contracts: accounts, goals management, manual assets and
 * liabilities, and the household summary aggregate (FR-05..FR-08).
 */
import { z } from 'zod'
import {
  accountTypeSchema,
  amountSchema,
  dateSchema,
  descriptionSchema,
  nameSchema,
  nonNegativeAmountSchema,
  noteSchema,
  uuidSchema,
} from './schemas'
import { operationContextSchema } from './inputs'
import type { MemberSummary } from './auth'
import { freshOperationId, type BudgetWorkspace } from './phase3'
import type { NetWorthResult } from '../domain/networth'

export const PHASE4_OPERATION_PREFIX = 'p4'

/** Client-side operation id for Phase 4 mutations (prefix keeps the audit trail readable). */
export function freshPhase4OperationId(prefix = PHASE4_OPERATION_PREFIX): string {
  return freshOperationId(prefix)
}

// ---------------------------------------------------------------------------
// Inputs
// ---------------------------------------------------------------------------

export const accountCreateSchema = operationContextSchema
  .extend({
    name: nameSchema,
    type: accountTypeSchema,
    providerId: z.string().trim().min(1).max(40).nullable().optional(),
    providerName: z.string().trim().min(1).max(80).nullable().optional(),
    isDedicatedPocket: z.boolean().optional(),
    ownerUserId: uuidSchema.nullable().optional(),
    openingBalance: nonNegativeAmountSchema,
    openingDate: dateSchema,
  })
  .refine((value) => !(value.isDedicatedPocket && value.type === 'investment'), {
    message: 'Rekening investasi tidak dapat dijadikan kantong khusus',
    path: ['isDedicatedPocket'],
  })
export type AccountCreateInput = z.input<typeof accountCreateSchema>

export const accountUpdateSchema = operationContextSchema
  .extend({
    accountId: uuidSchema,
    baseRevision: z.number().int().min(1),
    name: nameSchema.optional(),
    type: accountTypeSchema.optional(),
    providerId: z.string().trim().min(1).max(40).nullable().optional(),
    providerName: z.string().trim().min(1).max(80).nullable().optional(),
    isDedicatedPocket: z.boolean().optional(),
    ownerUserId: uuidSchema.nullable().optional(),
  })
  .refine((value) => !(value.isDedicatedPocket && value.type === 'investment'), {
    message: 'Rekening investasi tidak dapat dijadikan kantong khusus',
    path: ['isDedicatedPocket'],
  })
export type AccountUpdateInput = z.input<typeof accountUpdateSchema>

export const accountReconcileSchema = operationContextSchema.extend({
  accountId: uuidSchema,
  actualBalance: nonNegativeAmountSchema,
  occurredOn: dateSchema,
  correctionType: z.enum(['adjustment', 'missing_expense']).optional(),
  budgetItemId: uuidSchema.nullable().optional(),
  description: descriptionSchema.optional(),
  note: noteSchema.nullable().optional(),
})
export type AccountReconcileInput = z.input<typeof accountReconcileSchema>

export const accountReconcilePreviewSchema = z.object({
  accountId: uuidSchema,
  actualBalance: nonNegativeAmountSchema,
})
export type AccountReconcilePreviewInput = z.input<typeof accountReconcilePreviewSchema>

export const accountArchiveSchema = operationContextSchema.extend({
  accountId: uuidSchema,
  baseRevision: z.number().int().min(1),
})
export type AccountArchiveInput = z.input<typeof accountArchiveSchema>

export const goalCreateSchema = operationContextSchema.extend({
  name: nameSchema,
  targetAmount: amountSchema.nullable().optional(),
  targetDate: dateSchema.nullable().optional(),
  ownerUserId: uuidSchema.nullable().optional(),
  note: noteSchema.nullable().optional(),
})
export type GoalCreateInput = z.input<typeof goalCreateSchema>

export const goalUpdateSchema = operationContextSchema.extend({
  goalId: uuidSchema,
  baseRevision: z.number().int().min(1),
  name: nameSchema.optional(),
  targetAmount: amountSchema.nullable().optional(),
  targetDate: dateSchema.nullable().optional(),
  ownerUserId: uuidSchema.nullable().optional(),
  note: noteSchema.nullable().optional(),
})
export type GoalUpdateInput = z.input<typeof goalUpdateSchema>

export const goalCompleteSchema = operationContextSchema.extend({
  goalId: uuidSchema,
  baseRevision: z.number().int().min(1),
})
export type GoalCompleteInput = z.input<typeof goalCompleteSchema>

export const manualAssetCreateSchema = operationContextSchema.extend({
  name: nameSchema,
  category: nameSchema,
  ownerUserId: uuidSchema.nullable().optional(),
  currentValue: nonNegativeAmountSchema,
  valuedOn: dateSchema,
  note: noteSchema.nullable().optional(),
})
export type ManualAssetCreateInput = z.input<typeof manualAssetCreateSchema>

export const manualLiabilityCreateSchema = operationContextSchema.extend({
  name: nameSchema,
  outstandingBalance: nonNegativeAmountSchema,
  valuedOn: dateSchema,
  note: noteSchema.nullable().optional(),
})
export type ManualLiabilityCreateInput = z.input<typeof manualLiabilityCreateSchema>

export const liabilitySnapshotCreateSchema = operationContextSchema.extend({
  liabilityId: uuidSchema,
  balance: nonNegativeAmountSchema,
  valuedOn: dateSchema,
  note: noteSchema.nullable().optional(),
})
export type LiabilitySnapshotCreateInput = z.input<typeof liabilitySnapshotCreateSchema>

export const assetValuationCreateSchema = z.object({
  householdId: uuidSchema,
  actorUserId: uuidSchema,
  operationId: z.string().trim().min(8).max(128),
  today: dateSchema,
  now: z.string().optional(),
  assetId: uuidSchema,
  value: nonNegativeAmountSchema,
  valuedOn: dateSchema,
  note: noteSchema.nullable().optional(),
})

// ---------------------------------------------------------------------------
// Views
// ---------------------------------------------------------------------------

export interface AccountBackingGoalView {
  goalId: string
  goalName: string
  goalStatus: 'active' | 'completed' | 'archived'
  amount: number
}

export interface AccountView {
  id: string
  name: string
  type: 'bank' | 'investment' | 'cash' | 'ewallet'
  providerId: string | null
  providerName: string | null
  isDedicatedPocket: boolean
  ownerUserId: string | null
  ownerName: string
  openingBalance: number
  openingDate: string
  cachedBalance: number
  lastCheckedAt: string | null
  status: 'active' | 'archived'
  archivedAt: string | null
  revision: number
  createdAt: string
  updatedAt: string
  activeAllocatedAmount: number
  freeAmount: number
  shortfall: number
  supported: boolean
  needsCheck: boolean
  daysSinceCheck: number | null
  backingGoals: AccountBackingGoalView[]
}

export interface AssetValuationView {
  id: string
  value: number
  valuedOn: string
  note: string | null
  createdAt: string
}

export interface AssetView {
  id: string
  name: string
  category: string
  ownerUserId: string | null
  ownerName: string
  note: string | null
  status: 'active' | 'archived'
  revision: number
  currentValue: number
  valuedOn: string | null
  valuationCount: number
  valuations: AssetValuationView[]
  createdAt: string
  updatedAt: string
}

export interface LiabilitySnapshotView {
  id: string
  balance: number
  valuedOn: string
  note: string | null
  createdAt: string
}

export interface LiabilityView {
  id: string
  name: string
  note: string | null
  status: 'active' | 'archived'
  revision: number
  currentBalance: number
  valuedOn: string | null
  snapshotCount: number
  snapshots: LiabilitySnapshotView[]
  createdAt: string
  updatedAt: string
}

export interface NetWorthCompletenessView {
  complete: boolean
  asOfDate: string
  uncheckedAccountIds: string[]
  uncheckedAccountNames: string[]
  latestValuationOn: string | null
  latestLiabilityUpdateOn: string | null
}

export interface NetWorthView extends NetWorthResult {
  completeness: NetWorthCompletenessView
}

export interface AccountsWorkspace {
  household: { id: string; name: string; timezone: string; currency: string }
  today: string
  members: MemberSummary[]
  accounts: AccountView[]
  assets: AssetView[]
  liabilities: LiabilityView[]
  netWorth: NetWorthView
}

export interface AccountMutationResult {
  accountId: string
  operationId: string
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
  revision: number
  createdAt: string
}

export interface AccountReconcilePreview {
  accountId: string
  recordedBalance: number
  actualBalance: number
  difference: number
  direction: 'increase' | 'decrease' | 'equal'
  requiresAdjustment: boolean
}

export interface AccountReconcileResult {
  reconciliationId: string | null
  accountId: string
  operationId: string
  recordedBalance: number
  actualBalance: number
  difference: number
  balanceAfter: number | null
  checkedOn: string
  correctionType: 'check' | 'adjustment' | 'missing_expense'
  adjustmentEventId: string | null
  status: 'checked' | 'corrected' | 'scheduled'
  snapshotsMarkedNeedsReview: string[]
}

export interface AccountArchiveResult {
  accountId: string
  operationId: string
  status: 'archived'
  archivedAt: string
  revision: number
}

export interface ManualAssetResult {
  assetId: string
  valuationId: string
  operationId: string
  name: string
  category: string
  currentValue: number
  valuedOn: string
  status: 'active'
  revision: 1
  createdAt: string
}

export interface ManualLiabilityResult {
  liabilityId: string
  snapshotId: string
  operationId: string
  name: string
  outstandingBalance: number
  valuedOn: string
  status: 'active'
  revision: 1
  createdAt: string
}

export interface LiabilitySnapshotResult {
  liabilityId: string
  snapshotId: string
  operationId: string
  balance: number
  valuedOn: string
  previousBalance: number
  balanceChange: number
  liabilityRevision: number
  createdAt: string
}

export interface GoalAllocationView {
  id: string
  goalId: string
  accountId: string
  accountName: string
  amount: number
  status: 'active' | 'released' | 'used'
  revision: number
  createdAt: string
  releasedAt: string | null
  lastActivityAt: string
  accountBalance: number
  accountShortfall: number
  supported: boolean
}

export interface GoalDepositPlanView {
  month: string
  status: 'no_plan' | 'not_started' | 'partial' | 'complete'
  plannedAmount: number
  actualAllocatedAmount: number
  remainingPlanned: number
  excess: number
  itemIds: string[]
  itemNames: string[]
}

export interface GoalView {
  id: string
  name: string
  targetAmount: number | null
  targetDate: string | null
  ownerUserId: string | null
  ownerName: string
  note: string | null
  status: 'active' | 'completed' | 'archived'
  completedAt: string | null
  revision: number
  createdAt: string
  updatedAt: string
  allocatedAmount: number
  progressPercent: number | null
  remainingToTarget: number | null
  isTargetReached: boolean
  withdrawnAmount: number
  allocations: GoalAllocationView[]
  backingAccountIds: string[]
  backingAccountNames: string[]
  backingShortfall: number
  hasBackingWarning: boolean
  depositPlan: GoalDepositPlanView
  lastUpdatedAt: string
}

export interface AccountBackingView {
  accountId: string
  accountName: string
  accountType: 'bank' | 'investment' | 'cash' | 'ewallet'
  accountBalance: number
  allocatedAmount: number
  availableAmount: number
  shortfall: number
  supported: boolean
  goals: Array<{ goalId: string; goalName: string; amount: number }>
}

export interface GoalShortfallView {
  accountId: string
  accountName: string
  accountBalance: number
  allocatedAmount: number
  shortfall: number
  goalNames: string[]
}

export interface GoalsWorkspaceAccount {
  id: string
  name: string
  type: 'bank' | 'investment' | 'cash' | 'ewallet'
  status: 'active' | 'archived'
  cachedBalance: number
  activeAllocatedAmount: number
  availableAmount: number
  shortfall: number
}

export interface GoalsWorkspace {
  household: { id: string; name: string; timezone: string; currency: string }
  today: string
  month: string
  members: MemberSummary[]
  goals: GoalView[]
  accounts: GoalsWorkspaceAccount[]
  backings: AccountBackingView[]
  shortfalls: GoalShortfallView[]
}

export interface GoalMutationResult {
  goalId: string
  operationId: string
  name: string
  targetAmount: number | null
  targetDate: string | null
  ownerUserId: string | null
  note: string | null
  status: 'active' | 'completed' | 'archived'
  completedAt: string | null
  revision: number
  createdAt: string
  updatedAt: string
}

// ---------------------------------------------------------------------------
// Summary aggregate
// ---------------------------------------------------------------------------

export type SummaryAttentionKind =
  | 'over_initial'
  | 'over_current'
  | 'stale'
  | 'unreported'
  | 'needs_review'
  | 'goal_deposit_partial'
  | 'goal_deposit_not_started'
  | 'account_unchecked'
  | 'account_shortfall'

export interface SummaryAttentionItem {
  id: string
  kind: SummaryAttentionKind
  severity: 'info' | 'warn' | 'danger'
  title: string
  detail: string
  amount: number | null
  itemId?: string
  goalId?: string
  accountId?: string
  href: string
}

export interface SummaryCompleteness {
  complete: boolean
  periodComplete: boolean
  accountsComplete: boolean
  goalsComplete: boolean
  asOfDate: string
  latestReportDate: string | null
  unreportedCount: number
  staleCount: number
  needsReviewCount: number
  uncheckedAccountCount: number
  goalDepositIncompleteCount: number
  shortfallCount: number
  messages: string[]
}

export interface SummaryGoalPlanTotals {
  plannedAmount: number
  actualAllocatedAmount: number
  completeCount: number
  partialCount: number
  notStartedCount: number
  noPlanCount: number
}

export interface SummarySeparation {
  consumptionInitial: number
  consumptionPlan: number
  consumptionRealization: number
  goalDepositPlan: number
  goalDepositActual: number
  fundingTotal: number
  fundingGap: number
  recordedIncome: number
  unallocatedIncome: number
}

export interface HouseholdSummaryView extends BudgetWorkspace {
  netWorth: NetWorthView
  accountBackings: AccountBackingView[]
  shortfalls: GoalShortfallView[]
  goalCards: GoalView[]
  goalPlanTotals: SummaryGoalPlanTotals
  attention: SummaryAttentionItem[]
  completeness: SummaryCompleteness
  separation: SummarySeparation
  assets: AssetView[]
  liabilities: LiabilityView[]
}

