/**
 * Command input schemas for the Phase 1 atomic services. Later API routes
 * reuse these as payload contracts; service functions additionally take
 * trusted context (`householdId`, `actorUserId`, `operationId`, `today`).
 */
import { z } from 'zod'
import {
  accountReconciliationSchema,
  accountSchema,
  amountSchema,
  assetSchema,
  assetValuationSchema,
  budgetItemSchema,
  budgetPeriodSchema,
  budgetRevisionSchema,
  dateSchema,
  descriptionSchema,
  eventEntrySchema,
  financialEventSchema,
  fundingRecordSchema,
  goalAllocationEventSchema,
  goalAllocationSchema,
  goalSchema,
  liabilitySchema,
  liabilitySnapshotSchema,
  monthlyReviewSchema,
  nameSchema,
  nonNegativeAmountSchema,
  noteSchema,
  reviewAcknowledgementSchema,
  summaryReportSchema,
  timestampSchema,
  uuidSchema,
} from './schemas'

export const operationIdSchema = z
  .string()
  .trim()
  .min(8, 'operation_id minimal 8 karakter')
  .max(128, 'operation_id maksimal 128 karakter')
  .regex(/^[A-Za-z0-9_.:-]+$/, 'operation_id hanya boleh huruf, angka, titik, titik dua, garis bawah, atau tanda hubung')

export const operationContextSchema = z.object({
  householdId: uuidSchema,
  actorUserId: uuidSchema,
  operationId: operationIdSchema,
  /** Today's date in the household timezone (YYYY-MM-DD), injected by the caller. */
  today: dateSchema,
  /** Optional server clock override for deterministic tests (UTC ISO timestamp). */
  now: timestampSchema.optional(),
})

// ---------------------------------------------------------------------------
// Accounts & transfers
// ---------------------------------------------------------------------------

export const transferInputSchema = operationContextSchema.extend({
  fromAccountId: uuidSchema,
  toAccountId: uuidSchema,
  amount: amountSchema,
  occurredOn: dateSchema,
  description: descriptionSchema.optional(),
  note: noteSchema.nullable().optional(),
})
export type TransferInput = z.input<typeof transferInputSchema>

// ---------------------------------------------------------------------------
// Detail ledger events (income, expense, refund)
// ---------------------------------------------------------------------------

export const DETAIL_EVENT_KINDS = ['income', 'expense', 'refund'] as const
export const detailEventKindSchema = z.enum(DETAIL_EVENT_KINDS)
export type DetailEventKind = (typeof DETAIL_EVENT_KINDS)[number]

export const recordDetailEventInputSchema = operationContextSchema.extend({
  kind: detailEventKindSchema,
  accountId: uuidSchema,
  amount: amountSchema,
  occurredOn: dateSchema,
  budgetItemId: uuidSchema.nullable().optional(),
  refundOfEventId: uuidSchema.nullable().optional(),
  description: descriptionSchema.optional(),
  note: noteSchema.nullable().optional(),
})
export type RecordDetailEventInput = z.input<typeof recordDetailEventInputSchema>

// ---------------------------------------------------------------------------
// Summary reports
// ---------------------------------------------------------------------------

const summaryReportBase = {
  householdId: uuidSchema,
  actorUserId: uuidSchema,
  operationId: operationIdSchema,
  today: dateSchema,
  now: timestampSchema.optional(),
  itemId: uuidSchema,
  /** Expected current `budget_items.report_revision` (optimistic concurrency). */
  baseRevision: z.number().int().min(0),
  conditionDate: dateSchema,
  note: noteSchema.nullable().optional(),
}

export const saveSummaryReportInputSchema = z.discriminatedUnion('method', [
  z.object({
    ...summaryReportBase,
    method: z.literal('total'),
    reportedTotal: nonNegativeAmountSchema,
  }),
  z.object({
    ...summaryReportBase,
    method: z.literal('pocket'),
    reportedRemaining: nonNegativeAmountSchema,
  }),
])
export type SaveSummaryReportInput = z.input<typeof saveSummaryReportInputSchema>

// ---------------------------------------------------------------------------
// Goals
// ---------------------------------------------------------------------------

export const allocateGoalInputSchema = operationContextSchema.extend({
  goalId: uuidSchema,
  accountId: uuidSchema,
  amount: amountSchema,
})
export type AllocateGoalInput = z.input<typeof allocateGoalInputSchema>

export const releaseAllocationInputSchema = operationContextSchema.extend({
  allocationId: uuidSchema,
  /** Omit/null to release the whole remaining allocation. */
  amount: amountSchema.nullable().optional(),
  baseRevision: z.number().int().min(1),
  note: noteSchema.nullable().optional(),
})
export type ReleaseAllocationInput = z.input<typeof releaseAllocationInputSchema>

export const useGoalFundsInputSchema = operationContextSchema.extend({
  goalId: uuidSchema,
  allocationId: uuidSchema,
  amount: amountSchema,
  baseRevision: z.number().int().min(1),
  occurredOn: dateSchema,
  budgetItemId: uuidSchema.nullable().optional(),
  description: descriptionSchema.optional(),
  note: noteSchema.nullable().optional(),
})
export type UseGoalFundsInput = z.input<typeof useGoalFundsInputSchema>

// ---------------------------------------------------------------------------
// Assets & liabilities
// ---------------------------------------------------------------------------

export const purchaseAssetInputSchema = operationContextSchema.extend({
  accountId: uuidSchema,
  name: nameSchema,
  category: nameSchema,
  amount: amountSchema,
  occurredOn: dateSchema,
  ownerUserId: uuidSchema.nullable().optional(),
  note: noteSchema.nullable().optional(),
})
export type PurchaseAssetInput = z.input<typeof purchaseAssetInputSchema>

export const recordAssetValuationInputSchema = operationContextSchema.extend({
  assetId: uuidSchema,
  value: nonNegativeAmountSchema,
  valuedOn: dateSchema,
  note: noteSchema.nullable().optional(),
})
export type RecordAssetValuationInput = z.input<typeof recordAssetValuationInputSchema>

export const borrowLiabilityInputSchema = operationContextSchema.extend({
  accountId: uuidSchema,
  name: nameSchema,
  amount: amountSchema,
  occurredOn: dateSchema,
  note: noteSchema.nullable().optional(),
})
export type BorrowLiabilityInput = z.input<typeof borrowLiabilityInputSchema>

export const payLiabilityInputSchema = operationContextSchema.extend({
  liabilityId: uuidSchema,
  accountId: uuidSchema,
  principalAmount: amountSchema,
  feeAmount: nonNegativeAmountSchema.optional(),
  occurredOn: dateSchema,
  budgetItemId: uuidSchema.nullable().optional(),
  description: descriptionSchema.optional(),
  note: noteSchema.nullable().optional(),
})
export type PayLiabilityInput = z.input<typeof payLiabilityInputSchema>

// ---------------------------------------------------------------------------
// Backup import (atomic; into an empty household)
// ---------------------------------------------------------------------------

export const importBackupDataSchema = z.object({
  budgetPeriods: z.array(budgetPeriodSchema).default([]),
  budgetItems: z.array(budgetItemSchema).default([]),
  budgetRevisions: z.array(budgetRevisionSchema).default([]),
  fundingRecords: z.array(fundingRecordSchema).default([]),
  summaryReports: z.array(summaryReportSchema).default([]),
  accounts: z.array(accountSchema).default([]),
  financialEvents: z.array(financialEventSchema).default([]),
  eventEntries: z.array(eventEntrySchema).default([]),
  accountReconciliations: z.array(accountReconciliationSchema).default([]),
  goals: z.array(goalSchema).default([]),
  goalAllocations: z.array(goalAllocationSchema).default([]),
  goalAllocationEvents: z.array(goalAllocationEventSchema).default([]),
  assets: z.array(assetSchema).default([]),
  assetValuations: z.array(assetValuationSchema).default([]),
  liabilities: z.array(liabilitySchema).default([]),
  liabilitySnapshots: z.array(liabilitySnapshotSchema).default([]),
  monthlyReviews: z.array(monthlyReviewSchema).default([]),
  reviewAcknowledgements: z.array(reviewAcknowledgementSchema).default([]),
})

export type ImportBackupData = z.input<typeof importBackupDataSchema>
export type ImportBackupDataParsed = z.output<typeof importBackupDataSchema>

const HOUSEHOLD_SCOPED_IMPORT_KEYS = [
  'budgetPeriods',
  'budgetItems',
  'budgetRevisions',
  'fundingRecords',
  'summaryReports',
  'accounts',
  'financialEvents',
  'eventEntries',
  'accountReconciliations',
  'goals',
  'goalAllocations',
  'goalAllocationEvents',
  'assets',
  'assetValuations',
  'liabilities',
  'liabilitySnapshots',
  'monthlyReviews',
] as const

export const importBackupInputSchema = operationContextSchema
  .extend({
    data: importBackupDataSchema,
  })
  .superRefine((value, ctx) => {
    for (const key of HOUSEHOLD_SCOPED_IMPORT_KEYS) {
      const rows = value.data[key] as ReadonlyArray<{ householdId: string }>
      for (const [index, row] of rows.entries()) {
        if (row.householdId !== value.householdId) {
          ctx.addIssue({
            code: 'custom',
            path: ['data', key, index, 'householdId'],
            message: 'Semua baris impor wajib milik ruang keluarga tujuan',
          })
        }
      }
    }
  })
export type ImportBackupInput = z.input<typeof importBackupInputSchema>
