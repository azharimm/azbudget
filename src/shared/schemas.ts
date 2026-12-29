/**
 * Zod schemas and validation limits for AzBudget. These are the shared
 * contract for API payloads, imports/exports, and D1 row validation.
 */
import { z } from 'zod'
import { isValidDateString, isValidIanaTimeZone, isValidMonthString } from './calendar'
import {
  ACCOUNT_STATUSES,
  ACCOUNT_TYPES,
  ALLOCATION_EVENT_KINDS,
  ALLOCATION_STATUSES,
  ASSET_STATUSES,
  CLOSE_COMPLETENESS_VALUES,
  DEFAULTS,
  EVENT_KINDS,
  EVENT_STATUSES,
  FUNDING_SOURCE_TYPES,
  GOAL_STATUSES,
  ITEM_KINDS,
  ITEM_MODES,
  LIABILITY_STATUSES,
  LIMITS,
  MEMBER_ROLES,
  MEMBER_STATUSES,
  PERIOD_STATUSES,
  REPORT_METHODS,
  REPORT_STATUSES,
  THEMES,
  UUID_PATTERN,
} from './constants'

const CONTROL_CHARS = /\p{Cc}/u
const HTML_TAG = /<\/?[a-zA-Z!][^>]*>/

function hasDisallowedControlChar(value: string, allowLineBreaks: boolean): boolean {
  for (const char of value) {
    if (!CONTROL_CHARS.test(char)) continue
    if (allowLineBreaks && (char === '\t' || char === '\n' || char === '\r')) continue
    return true
  }
  return false
}

function isPlainName(value: string): boolean {
  return !hasDisallowedControlChar(value, false) && !HTML_TAG.test(value)
}

function isPlainNote(value: string): boolean {
  return !hasDisallowedControlChar(value, true) && !HTML_TAG.test(value)
}

// ---------------------------------------------------------------------------
// Primitive scalars
// ---------------------------------------------------------------------------

export const uuidSchema = z.string().regex(UUID_PATTERN, 'Harus berupa UUID yang valid')
export const idSchema = uuidSchema

export const monthSchema = z
  .string()
  .refine(isValidMonthString, 'Bulan harus berformat YYYY-MM yang valid')

export const dateSchema = z
  .string()
  .refine(isValidDateString, 'Tanggal harus berformat YYYY-MM-DD dan merupakan tanggal kalender yang valid')

export const timestampSchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/, 'Waktu harus berupa timestamp UTC ISO-8601')
  .refine((value) => !Number.isNaN(Date.parse(value)), 'Waktu tidak valid')

export const timezoneSchema = z
  .string()
  .min(1)
  .max(64)
  .refine(isValidIanaTimeZone, 'Zona waktu harus berupa nama zona IANA yang valid')

export const currencySchema = z.literal(DEFAULTS.currency)

export const emailSchema = z
  .string()
  .trim()
  .toLowerCase()
  .max(254)
  .regex(/^[^\s@]+@[^\s@]+\.[^\s@]+$/, 'Email tidak valid')

/** Positive integer Rupiah: 1 .. 999,999,999,999. */
export const amountSchema = z
  .number()
  .int('Nominal harus bilangan bulat Rupiah')
  .min(LIMITS.amountMin, 'Nominal harus lebih dari nol')
  .max(LIMITS.amountMax, 'Nominal melebihi batas maksimum')

/** Cumulative totals and remaining balances may be zero. */
export const nonNegativeAmountSchema = z
  .number()
  .int('Nominal harus bilangan bulat Rupiah')
  .min(0, 'Nominal tidak boleh negatif')
  .max(LIMITS.amountMax, 'Nominal melebihi batas maksimum')

/** Balance values derived from sums (may be negative, must stay safe integers). */
export const balanceAmountSchema = z
  .number()
  .int('Saldo harus bilangan bulat Rupiah')
  .refine(Number.isSafeInteger, 'Saldo di luar jangkauan aman')

/** Signed delta in account/asset/liability entries: -MAX .. MAX, nonzero. */
export const deltaAmountSchema = z
  .number()
  .int('Perubahan nilai harus bilangan bulat Rupiah')
  .min(-LIMITS.amountMax, 'Perubahan nilai melebihi batas minimum')
  .max(LIMITS.amountMax, 'Perubahan nilai melebihi batas maksimum')
  .refine((value) => value !== 0, 'Perubahan nilai tidak boleh nol')

export const nameSchema = z
  .string()
  .trim()
  .min(LIMITS.nameMinLength, 'Nama wajib diisi')
  .max(LIMITS.nameMaxLength, 'Nama maksimal 80 karakter')
  .refine(isPlainName, 'Nama hanya boleh teks biasa tanpa karakter kontrol atau HTML')

export const noteSchema = z
  .string()
  .trim()
  .max(LIMITS.noteMaxLength, 'Catatan maksimal 500 karakter')
  .refine(isPlainNote, 'Catatan hanya boleh teks biasa tanpa karakter kontrol atau HTML')

export const descriptionSchema = z
  .string()
  .trim()
  .max(LIMITS.noteMaxLength, 'Deskripsi maksimal 500 karakter')
  .refine(isPlainNote, 'Deskripsi hanya boleh teks biasa tanpa karakter kontrol atau HTML')

export const nullableNoteSchema = noteSchema.nullable()

// ---------------------------------------------------------------------------
// Enums
// ---------------------------------------------------------------------------

export const memberRoleSchema = z.enum(MEMBER_ROLES)
export const memberStatusSchema = z.enum(MEMBER_STATUSES)
export const periodStatusSchema = z.enum(PERIOD_STATUSES)
export const closeCompletenessSchema = z.enum(CLOSE_COMPLETENESS_VALUES)
export const itemKindSchema = z.enum(ITEM_KINDS)
export const itemModeSchema = z.enum(ITEM_MODES)
export const fundingSourceTypeSchema = z.enum(FUNDING_SOURCE_TYPES)
export const reportMethodSchema = z.enum(REPORT_METHODS)
export const reportStatusSchema = z.enum(REPORT_STATUSES)
export const accountTypeSchema = z.enum(ACCOUNT_TYPES)
export const accountStatusSchema = z.enum(ACCOUNT_STATUSES)
export const eventKindSchema = z.enum(EVENT_KINDS)
export const eventStatusSchema = z.enum(EVENT_STATUSES)
export const allocationStatusSchema = z.enum(ALLOCATION_STATUSES)
export const allocationEventKindSchema = z.enum(ALLOCATION_EVENT_KINDS)
export const goalStatusSchema = z.enum(GOAL_STATUSES)
export const assetStatusSchema = z.enum(ASSET_STATUSES)
export const liabilityStatusSchema = z.enum(LIABILITY_STATUSES)
export const themeSchema = z.enum(THEMES)
export const localeSchema = z.string().trim().min(2).max(16)

// ---------------------------------------------------------------------------
// Entity schemas (camelCase rows matching the D1 schema)
// ---------------------------------------------------------------------------

export const userSchema = z.object({
  id: uuidSchema,
  oidcIssuer: z.string().min(1).max(255),
  oidcSub: z.string().min(1).max(255),
  email: emailSchema,
  name: nameSchema,
  avatarUrl: z.string().url().max(2048).nullable(),
  locale: localeSchema,
  theme: themeSchema,
  createdAt: timestampSchema,
  updatedAt: timestampSchema,
  deletedAt: timestampSchema.nullable(),
})

export const sessionSchema = z.object({
  idHash: z.string().min(1).max(128),
  userId: uuidSchema,
  createdAt: timestampSchema,
  expiresAt: timestampSchema,
  lastSeenAt: timestampSchema,
  revokedAt: timestampSchema.nullable(),
  uaHash: z.string().max(128).nullable(),
})

export const householdSchema = z.object({
  id: uuidSchema,
  name: nameSchema,
  timezone: timezoneSchema,
  currency: currencySchema,
  createdBy: uuidSchema,
  createdAt: timestampSchema,
  updatedAt: timestampSchema,
  deletedAt: timestampSchema.nullable(),
})

export const householdMemberSchema = z.object({
  householdId: uuidSchema,
  userId: uuidSchema,
  role: memberRoleSchema,
  status: memberStatusSchema,
  joinedAt: timestampSchema,
  leftAt: timestampSchema.nullable(),
})

export const invitationSchema = z.object({
  id: uuidSchema,
  householdId: uuidSchema,
  tokenHash: z.string().min(1).max(128),
  email: emailSchema.nullable(),
  createdBy: uuidSchema,
  expiresAt: timestampSchema,
  acceptedAt: timestampSchema.nullable(),
  acceptedBy: uuidSchema.nullable(),
  revokedAt: timestampSchema.nullable(),
  createdAt: timestampSchema,
})

export const budgetPeriodSchema = z.object({
  id: uuidSchema,
  householdId: uuidSchema,
  month: monthSchema,
  status: periodStatusSchema,
  closedAt: timestampSchema.nullable(),
  closedBy: uuidSchema.nullable(),
  closeCompleteness: closeCompletenessSchema.nullable(),
  reopenCount: z.number().int().min(0),
  revision: z.number().int().min(1),
  createdAt: timestampSchema,
  updatedAt: timestampSchema,
})

export const budgetItemSchema = z.object({
  id: uuidSchema,
  householdId: uuidSchema,
  periodId: uuidSchema,
  name: nameSchema,
  kind: itemKindSchema,
  ownerUserId: uuidSchema.nullable(),
  plannedAmount: amountSchema,
  note: nullableNoteSchema,
  mode: itemModeSchema.nullable(),
  pocketAccountId: uuidSchema.nullable(),
  goalId: uuidSchema.nullable(),
  sortOrder: z.number().int(),
  revision: z.number().int().min(1),
  reportRevision: z.number().int().min(0),
  createdAt: timestampSchema,
  updatedAt: timestampSchema,
})

export const budgetRevisionSchema = z.object({
  id: uuidSchema,
  householdId: uuidSchema,
  itemId: uuidSchema,
  beforeAmount: amountSchema,
  afterAmount: amountSchema,
  reason: nullableNoteSchema,
  createdBy: uuidSchema,
  createdAt: timestampSchema,
  operationId: z.string().min(1).max(128),
})

export const fundingRecordSchema = z.object({
  id: uuidSchema,
  householdId: uuidSchema,
  periodId: uuidSchema,
  itemId: uuidSchema,
  amount: amountSchema,
  sourceType: fundingSourceTypeSchema,
  sourceAccountId: uuidSchema.nullable(),
  sourceEventId: uuidSchema.nullable(),
  occurredOn: dateSchema,
  note: nullableNoteSchema,
  createdBy: uuidSchema,
  createdAt: timestampSchema,
  operationId: z.string().min(1).max(128),
})

export const summaryReportSchema = z
  .object({
    id: uuidSchema,
    householdId: uuidSchema,
    periodId: uuidSchema,
    itemId: uuidSchema,
    method: reportMethodSchema,
    reportedTotal: nonNegativeAmountSchema.nullable(),
    reportedRemaining: nonNegativeAmountSchema.nullable(),
    conditionDate: dateSchema,
    note: nullableNoteSchema,
    status: reportStatusSchema,
    computedRealization: nonNegativeAmountSchema,
    appliedAccountDelta: z
      .number()
      .int()
      .min(-LIMITS.amountMax)
      .max(LIMITS.amountMax),
    baseReportId: uuidSchema.nullable(),
    revision: z.number().int().min(1),
    createdBy: uuidSchema,
    createdAt: timestampSchema,
    supersededAt: timestampSchema.nullable(),
  })
  .refine((row) => (row.method === 'total' ? row.reportedTotal !== null : row.reportedRemaining !== null), {
    message: 'Laporan total wajib punya reportedTotal; laporan kantong wajib punya reportedRemaining',
  })

export const accountSchema = z.object({
  id: uuidSchema,
  householdId: uuidSchema,
  name: nameSchema,
  type: accountTypeSchema,
  providerId: z.string().trim().min(1).max(40).nullable().optional().default(null),
  providerName: z.string().trim().min(1).max(80).nullable().optional().default(null),
  isDedicatedPocket: z.boolean().optional().default(false),
  ownerUserId: uuidSchema.nullable(),
  openingBalance: nonNegativeAmountSchema,
  openingDate: dateSchema,
  cachedBalance: balanceAmountSchema,
  lastCheckedAt: timestampSchema.nullable(),
  status: accountStatusSchema,
  archivedAt: timestampSchema.nullable(),
  sortOrder: z.number().int(),
  revision: z.number().int().min(1),
  createdAt: timestampSchema,
  updatedAt: timestampSchema,
})

export const financialEventSchema = z.object({
  id: uuidSchema,
  householdId: uuidSchema,
  periodId: uuidSchema.nullable(),
  kind: eventKindSchema,
  occurredOn: dateSchema,
  description: descriptionSchema,
  note: nullableNoteSchema,
  budgetItemId: uuidSchema.nullable(),
  refundOfEventId: uuidSchema.nullable(),
  goalId: uuidSchema.nullable(),
  status: eventStatusSchema,
  createdBy: uuidSchema,
  createdAt: timestampSchema,
  updatedAt: timestampSchema,
  revision: z.number().int().min(1),
  operationId: z.string().min(1).max(128).nullable(),
})

export const eventEntrySchema = z
  .object({
    id: uuidSchema,
    eventId: uuidSchema,
    householdId: uuidSchema,
    accountId: uuidSchema.nullable(),
    assetId: uuidSchema.nullable(),
    liabilityId: uuidSchema.nullable(),
    deltaAmount: deltaAmountSchema,
  })
  .refine(
    (row) => [row.accountId, row.assetId, row.liabilityId].filter((value) => value !== null).length === 1,
    { message: 'Setiap baris entri wajib memiliki tepat satu target' },
  )

export const accountReconciliationSchema = z.object({
  id: uuidSchema,
  householdId: uuidSchema,
  accountId: uuidSchema,
  checkedOn: dateSchema,
  recordedBalance: balanceAmountSchema,
  actualBalance: balanceAmountSchema,
  difference: z.number().int().refine(Number.isSafeInteger),
  adjustmentEventId: uuidSchema.nullable(),
  note: nullableNoteSchema,
  createdBy: uuidSchema,
  createdAt: timestampSchema,
  operationId: z.string().min(1).max(128),
})

export const goalSchema = z.object({
  id: uuidSchema,
  householdId: uuidSchema,
  name: nameSchema,
  targetAmount: amountSchema.nullable(),
  targetDate: dateSchema.nullable(),
  ownerUserId: uuidSchema.nullable(),
  note: nullableNoteSchema,
  status: goalStatusSchema,
  completedAt: timestampSchema.nullable(),
  revision: z.number().int().min(1),
  createdAt: timestampSchema,
  updatedAt: timestampSchema,
})

export const goalAllocationSchema = z.object({
  id: uuidSchema,
  householdId: uuidSchema,
  goalId: uuidSchema,
  accountId: uuidSchema,
  amount: amountSchema,
  status: allocationStatusSchema,
  createdBy: uuidSchema,
  createdAt: timestampSchema,
  releasedAt: timestampSchema.nullable(),
  operationId: z.string().min(1).max(128),
  revision: z.number().int().min(1),
})

export const goalAllocationEventSchema = z.object({
  id: uuidSchema,
  householdId: uuidSchema,
  goalId: uuidSchema,
  allocationId: uuidSchema,
  accountId: uuidSchema,
  kind: allocationEventKindSchema,
  amount: amountSchema,
  eventId: uuidSchema.nullable(),
  note: nullableNoteSchema,
  createdBy: uuidSchema,
  createdAt: timestampSchema,
})

export const assetSchema = z.object({
  id: uuidSchema,
  householdId: uuidSchema,
  name: nameSchema,
  category: nameSchema,
  ownerUserId: uuidSchema.nullable(),
  note: nullableNoteSchema,
  status: assetStatusSchema,
  revision: z.number().int().min(1),
  createdAt: timestampSchema,
  updatedAt: timestampSchema,
})

export const assetValuationSchema = z.object({
  id: uuidSchema,
  assetId: uuidSchema,
  householdId: uuidSchema,
  value: nonNegativeAmountSchema,
  valuedOn: dateSchema,
  note: nullableNoteSchema,
  createdBy: uuidSchema,
  createdAt: timestampSchema,
})

export const liabilitySchema = z.object({
  id: uuidSchema,
  householdId: uuidSchema,
  name: nameSchema,
  note: nullableNoteSchema,
  status: liabilityStatusSchema,
  revision: z.number().int().min(1),
  createdAt: timestampSchema,
  updatedAt: timestampSchema,
})

export const liabilitySnapshotSchema = z.object({
  id: uuidSchema,
  liabilityId: uuidSchema,
  householdId: uuidSchema,
  balance: nonNegativeAmountSchema,
  valuedOn: dateSchema,
  note: nullableNoteSchema,
  createdBy: uuidSchema,
  createdAt: timestampSchema,
})

export const monthlyReviewSchema = z.object({
  id: uuidSchema,
  householdId: uuidSchema,
  periodId: uuidSchema,
  checklistJson: z.string().max(10_000),
  note: nullableNoteSchema,
  completeness: z.number().min(0).max(1).nullable(),
  createdBy: uuidSchema,
  updatedAt: timestampSchema,
  revision: z.number().int().min(1),
})

export const reviewAcknowledgementSchema = z.object({
  periodId: uuidSchema,
  userId: uuidSchema,
  reviewRevision: z.number().int().min(1),
  acknowledgedAt: timestampSchema,
})

export const syncOperationSchema = z.object({
  householdId: uuidSchema,
  operationId: z.string().min(1).max(128),
  userId: uuidSchema,
  entityType: z.string().min(1).max(64),
  entityId: uuidSchema.nullable(),
  resultRevision: z.number().int().min(0).nullable(),
  responseJson: z.string(),
  createdAt: timestampSchema,
})

export const changeLogEntrySchema = z.object({
  seq: z.number().int().min(1),
  householdId: uuidSchema,
  entityType: z.string().min(1).max(64),
  entityId: uuidSchema,
  revision: z.number().int().min(0),
  deleted: z.boolean(),
  changedAt: timestampSchema,
})

export const auditEventSchema = z.object({
  id: uuidSchema,
  householdId: uuidSchema,
  actorUserId: uuidSchema,
  action: z.string().min(1).max(80),
  entityType: z.string().min(1).max(64),
  entityId: uuidSchema,
  beforeJson: z.string().nullable(),
  afterJson: z.string().nullable(),
  createdAt: timestampSchema,
  operationId: z.string().min(1).max(128).nullable(),
})
