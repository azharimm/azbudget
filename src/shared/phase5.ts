/**
 * Phase 5 shared contracts: full 7-step review read acknowledgements and
 * per-entity audit history views (FR-09, AC-22, AC-23).
 */
import { z } from 'zod'
import { remainingTreatmentSchema } from './phase3'

export const AUDIT_ENTITY_TYPES = [
  'budget_period',
  'budget_item',
  'funding_record',
  'summary_report',
  'financial_event',
  'account',
  'goal',
  'goal_allocation',
  'asset',
  'liability',
  'monthly_review',
  'household',
  'invitation',
] as const

export type AuditEntityType = (typeof AUDIT_ENTITY_TYPES)[number]

export const auditQuerySchema = z.object({
  entityType: z.string().trim().max(40).optional(),
  entityId: z.string().trim().max(80).optional(),
  actorUserId: z.string().trim().max(80).optional(),
  search: z.string().trim().max(120).optional(),
  limit: z.number().int().min(1).max(300).optional(),
})

export interface AuditFieldChange {
  field: string
  label: string
  before: string | null
  after: string | null
}

export interface AuditEventView {
  id: string
  action: string
  actionLabel: string
  entityType: string
  entityTypeLabel: string
  entityId: string
  entityLabel: string | null
  actorUserId: string
  actorName: string
  createdAt: string
  reason: string | null
  changes: AuditFieldChange[]
}

export interface AuditResponse {
  events: AuditEventView[]
  total: number
  filters: {
    entityType: string | null
    entityId: string | null
    actorUserId: string | null
    search: string
  }
  members: Array<{ userId: string; name: string }>
  entityTypes: Array<{ value: string; label: string }>
}

export interface ReviewAcknowledgeResult {
  periodId: string
  reviewId: string
  reviewRevision: number
  acknowledgedAt: string
  operationId: string
}

export const REMAINING_TREATMENT_OPTIONS = [
  {
    value: remainingTreatmentSchema.enum.keep_in_account,
    label: 'Tetap di rekening',
    description: 'Dana tetap berada di rekening masing-masing dan berlanjut ke bulan berikutnya.',
  },
  {
    value: remainingTreatmentSchema.enum.allocate_to_goal,
    label: 'Alokasi ke tujuan',
    description: 'Tandai sebagian sisa dana di rekening ke tujuan keluarga dari layar Tujuan.',
  },
  {
    value: remainingTreatmentSchema.enum.carry_to_next_month,
    label: 'Dana tersedia bulan depan',
    description: 'Pertimbangkan sisa ini saat menyusun rencana bulan depan tanpa saldo awal ganda.',
  },
] as const
