/**
 * Phase 6 shared contracts: foreground sync pull/push, versioned JSON/CSV
 * export, atomic import preview/commit, household creation/deletion, and R2
 * backup/cleanup job payloads (DEV_PLAN §5.2, §5.3C, §6A, §6B, AC-24..AC-29).
 */
import { z } from 'zod'
import { dateSchema, nameSchema, timezoneSchema, uuidSchema } from './schemas'
import {
  importBackupDataSchema,
  operationContextSchema,
  operationIdSchema,
  recordDetailEventInputSchema,
  saveSummaryReportInputSchema,
} from './inputs'
import type { BudgetWorkspace, HistoryResponse } from './phase3'
import type { AccountsWorkspace, GoalsWorkspace, HouseholdSummaryView } from './phase4'

export const PHASE6_OPERATION_PREFIX = 'p6'

export const BACKUP_SCHEMA_VERSION = 1

export function freshPhase6OperationId(prefix = PHASE6_OPERATION_PREFIX): string {
  const random =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID()
      : `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`
  return `${prefix}-${random}`
}

// ---------------------------------------------------------------------------
// Foreground sync contracts (/api/sync/pull & /api/sync/push)
// ---------------------------------------------------------------------------

/**
 * Only new detail transactions (`income`, `expense`, `refund`) and new summary
 * reports (`total`, `pocket`) with `baseRevision` may queue offline (PRD §12).
 */
export const OFFLINE_SYNC_OPERATION_TYPES = [
  'detail_event_create',
  'summary_report_create',
] as const

export const syncDetailEventPayloadSchema = recordDetailEventInputSchema
  .omit({
    householdId: true,
    actorUserId: true,
    today: true,
    now: true,
  })

export const syncSummaryReportPayloadSchema = z.discriminatedUnion('method', [
  saveSummaryReportInputSchema.options[0].omit({
    householdId: true,
    actorUserId: true,
    today: true,
    now: true,
  }),
  saveSummaryReportInputSchema.options[1].omit({
    householdId: true,
    actorUserId: true,
    today: true,
    now: true,
  }),
])

export const syncPushItemSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('detail_event_create'),
    operationId: operationIdSchema,
    payload: syncDetailEventPayloadSchema,
  }),
  z.object({
    type: z.literal('summary_report_create'),
    operationId: operationIdSchema,
    payload: syncSummaryReportPayloadSchema,
  }),
])
export type SyncPushItem = z.input<typeof syncPushItemSchema>

export const syncPushRequestSchema = z.object({
  operations: z
    .array(syncPushItemSchema)
    .min(1, 'Minimal satu operasi diperlukan untuk sinkronisasi')
    .max(50, 'Maksimal 50 operasi per pengiriman sinkronisasi'),
})
export type SyncPushRequest = z.input<typeof syncPushRequestSchema>

export interface SyncChangeItem {
  seq: number
  entityType: string
  entityId: string
  revision: number
  deleted: boolean
  changedAt: string
}

export interface SyncPullResponse {
  mode: 'full' | 'delta'
  requireFullResync: boolean
  cursor: number
  serverTime: string
  today: string
  householdId: string
  changes: SyncChangeItem[]
  hasMore: boolean
  snapshots?: {
    summary: HouseholdSummaryView
    budget: BudgetWorkspace
    accounts: AccountsWorkspace
    goals: GoalsWorkspace
    history: HistoryResponse
  }
}

export type SyncPushResultStatus = 'applied' | 'conflict' | 'rejected'

export interface SyncPushOperationResult {
  operationId: string
  type: (typeof OFFLINE_SYNC_OPERATION_TYPES)[number]
  status: SyncPushResultStatus
  code?: string
  message?: string
  details?: Record<string, unknown>
  result?: unknown
}

export interface SyncPushResponse {
  cursor: number
  syncedAt: string
  results: SyncPushOperationResult[]
}

// ---------------------------------------------------------------------------
// Backup export & import contracts (FR-10, AC-28, AC-29)
// ---------------------------------------------------------------------------

export const backupMemberSchema = z.object({
  id: uuidSchema,
  name: nameSchema,
})

export const backupFileV1Schema = z.object({
  schemaVersion: z.literal(BACKUP_SCHEMA_VERSION),
  app: z.literal('AzBudget'),
  exportedAt: z.string().min(1),
  sourceHousehold: z.object({
    id: uuidSchema,
    name: nameSchema,
    timezone: timezoneSchema,
    currency: z.literal('IDR'),
  }),
  members: z.array(backupMemberSchema).min(1).max(10),
  data: importBackupDataSchema,
})
export type AzBudgetBackupV1 = z.output<typeof backupFileV1Schema>

export const importPreviewRequestSchema = z.object({
  backup: z.unknown(),
})

export interface ImportPreviewCounts {
  budgetPeriods: number
  budgetItems: number
  budgetRevisions: number
  fundingRecords: number
  summaryReports: number
  accounts: number
  financialEvents: number
  eventEntries: number
  accountReconciliations: number
  goals: number
  goalAllocations: number
  goalAllocationEvents: number
  assets: number
  assetValuations: number
  liabilities: number
  liabilitySnapshots: number
  monthlyReviews: number
  reviewAcknowledgements: number
}

export interface ImportPreviewResponse {
  importToken: string
  expiresAt: string
  schemaVersion: number
  exportedAt: string
  sourceHousehold: {
    id: string
    name: string
    timezone: string
  }
  sourceMembers: Array<{ id: string; name: string }>
  targetMembers: Array<{ userId: string; name: string; email: string; role: 'owner' | 'member' }>
  defaultMemberMapping: Record<string, string>
  counts: ImportPreviewCounts
  totalRows: number
}

export const importCommitRequestSchema = z.object({
  importToken: z.string().trim().min(20).max(128),
  operationId: operationIdSchema.optional(),
  memberMapping: z.record(uuidSchema, uuidSchema).default({}),
})
export type ImportCommitRequest = z.input<typeof importCommitRequestSchema>

export interface HouseholdEmptyStatus {
  empty: boolean
  rowCount: number
}

export const emptyHouseholdCreateSchema = z.object({
  householdName: nameSchema,
  timezone: timezoneSchema,
})
export type EmptyHouseholdCreateInput = z.input<typeof emptyHouseholdCreateSchema>

export const deleteHouseholdSchema = z.object({
  confirmationText: z.string().trim().min(1),
})
export type DeleteHouseholdInput = z.input<typeof deleteHouseholdSchema>

export const csvExportScopeSchema = z.enum(['transactions', 'budget'])
export type CsvExportScope = z.infer<typeof csvExportScopeSchema>

// ---------------------------------------------------------------------------
// Queue & Cron jobs
// ---------------------------------------------------------------------------

export const queueJobSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('noop') }),
  z.object({
    kind: z.literal('cleanup'),
    triggeredAt: z.string().min(1),
  }),
  z.object({
    kind: z.literal('backup_sweep'),
    date: dateSchema,
    triggeredAt: z.string().min(1),
  }),
  z.object({
    kind: z.literal('backup_household'),
    householdId: uuidSchema,
    date: dateSchema,
    triggeredAt: z.string().min(1),
  }),
])
export type QueueJobMessage = z.infer<typeof queueJobSchema>

export const restoreFromR2Schema = operationContextSchema.extend({
  key: z.string().trim().min(1).max(300),
  memberMapping: z.record(uuidSchema, uuidSchema).default({}),
})
