/**
 * Phase 5 per-entity audit trail reader (FR-09 / DEV_PLAN §Phase 5):
 * surfaces who changed what, when, before/after values, and reason in plain
 * Indonesian without member scores or contribution comparisons.
 */
import { validationError } from '../../domain/errors'
import { formatRupiah, formatRupiahSigned } from '../../shared/format'
import {
  AUDIT_ENTITY_TYPES,
  auditQuerySchema,
  type AuditEventView,
  type AuditFieldChange,
  type AuditResponse,
} from '../../shared/phase5'

interface AuditRow {
  id: string
  actor_user_id: string
  actor_name: string | null
  action: string
  entity_type: string
  entity_id: string
  before_json: string | null
  after_json: string | null
  created_at: string
}

const ENTITY_TYPE_LABELS: Record<string, string> = {
  budget_period: 'Periode budget',
  budget_item: 'Pos budget',
  funding_record: 'Pendanaan pos',
  summary_report: 'Laporan ringkas',
  financial_event: 'Transaksi',
  account: 'Rekening',
  goal: 'Tujuan',
  goal_allocation: 'Alokasi tujuan',
  asset: 'Aset',
  liability: 'Kewajiban',
  monthly_review: 'Review bulanan',
  household: 'Ruang keluarga',
  household_member: 'Anggota ruang',
  invitation: 'Undangan',
}

const ACTION_LABELS: Record<string, string> = {
  'budget_period.create': 'Buat periode budget',
  'budget_period.close': 'Tutup bulan',
  'budget_period.reopen': 'Buka ulang bulan',
  'budget_item.create': 'Tambah pos budget',
  'budget_item.update': 'Ubah pos budget',
  'budget_item.revise': 'Revisi budget',
  'budget_item.delete': 'Hapus pos budget',
  'funding.create': 'Tambah pendanaan pos',
  'summary_report.create': 'Simpan laporan ringkas',
  'summary_report.needs_review': 'Tandai laporan perlu ditinjau',
  'monthly_review.save': 'Simpan review bulanan',
  'monthly_review.acknowledge': 'Tandai sudah membaca review',
  'income.create': 'Catat pemasukan',
  'expense.create': 'Catat pengeluaran',
  'refund.create': 'Catat pengembalian',
  'transfer.create': 'Catat transfer rekening',
  'adjustment.create': 'Catat koreksi saldo',
  'financial_event.update': 'Ubah transaksi',
  'financial_event.delete': 'Batalkan transaksi',
  'account.create': 'Tambah rekening',
  'account.update': 'Ubah rekening',
  'account.reconcile': 'Pemeriksaan saldo rekening',
  'account.report_adjustment': 'Penyesuaian saldo dari laporan kantong',
  'account.archive': 'Arsipkan rekening',
  'goal.create': 'Tambah tujuan',
  'goal.update': 'Ubah tujuan',
  'goal.complete': 'Tandai tujuan selesai',
  'goal_allocation.create': 'Alokasi dana tujuan',
  'goal_allocation.release': 'Lepas alokasi tujuan',
  'goal_funds.use': 'Pakai dana tujuan',
  'asset.create': 'Catat aset manual',
  'asset.purchase': 'Beli aset dari kas',
  'asset.valuation': 'Perbarui nilai aset',
  'liability.create': 'Catat kewajiban manual',
  'liability.borrow': 'Catat pinjaman masuk',
  'liability.snapshot': 'Perbarui saldo kewajiban',
  'liability.payment': 'Bayar pokok kewajiban',
  'household.create': 'Buat ruang keluarga',
  'household.update': 'Ubah pengaturan ruang',
  'invitation.create': 'Buat undangan',
  'invitation.revoke': 'Cabut undangan',
  'membership.join': 'Anggota bergabung',
  'membership.remove': 'Keluarkan anggota',
  'backup.import': 'Impor cadangan',
}

const FIELD_LABELS: Record<string, string> = {
  month: 'Bulan',
  status: 'Status',
  closeCompleteness: 'Kelengkapan penutupan',
  reopenCount: 'Jumlah buka ulang',
  name: 'Nama',
  kind: 'Jenis',
  mode: 'Mode',
  plannedAmount: 'Rencana awal',
  currentBudget: 'Budget berjalan',
  beforeAmount: 'Budget sebelum revisi',
  afterAmount: 'Budget sesudah revisi',
  amount: 'Nominal',
  sourceType: 'Sumber dana',
  occurredOn: 'Tanggal transaksi',
  description: 'Keterangan',
  note: 'Catatan',
  reason: 'Alasan',
  method: 'Metode ringkas',
  reportedTotal: 'Total dilaporkan',
  reportedRemaining: 'Sisa dana dilaporkan',
  computedRealization: 'Realisasi terhitung',
  appliedAccountDelta: 'Delta saldo kantong',
  adjustmentDelta: 'Penyesuaian saldo',
  conditionDate: 'Tanggal kondisi',
  type: 'Tipe rekening',
  cachedBalance: 'Saldo tercatat',
  actualBalance: 'Saldo nyata',
  difference: 'Selisih',
  lastCheckedAt: 'Terakhir diperiksa',
  correctionType: 'Jenis pemeriksaan',
  targetAmount: 'Target nominal',
  targetDate: 'Tanggal target',
  completedAt: 'Tanggal selesai',
  goalAllocatedAmount: 'Total alokasi tujuan',
  remainingAmount: 'Sisa alokasi',
  allocationRemainingAmount: 'Sisa alokasi',
  allocationStatus: 'Status alokasi',
  value: 'Nilai aset',
  valuedOn: 'Tanggal penilaian',
  balance: 'Sisa kewajiban',
  outstandingBalance: 'Sisa kewajiban',
  principal: 'Pembayaran pokok',
  principalAmount: 'Pembayaran pokok',
  fee: 'Biaya/bunga',
  feeAmount: 'Biaya/bunga',
  liabilityBalanceAfter: 'Sisa kewajiban sesudah bayar',
  remainingTreatment: 'Perlakuan sisa dana',
  completeness: 'Kelengkapan review',
  acknowledged: 'Konfirmasi baca',
  timezone: 'Zona waktu',
  copiedItemCount: 'Jumlah pos disalin',
  copyFromMonth: 'Disalin dari bulan',
  category: 'Kategori aset',
}

const RUPIAH_FIELDS = new Set([
  'plannedAmount',
  'currentBudget',
  'beforeAmount',
  'afterAmount',
  'amount',
  'reportedTotal',
  'reportedRemaining',
  'computedRealization',
  'appliedAccountDelta',
  'cachedBalance',
  'actualBalance',
  'targetAmount',
  'goalAllocatedAmount',
  'remainingAmount',
  'allocationRemainingAmount',
  'value',
  'balance',
  'outstandingBalance',
  'principal',
  'principalAmount',
  'fee',
  'feeAmount',
  'liabilityBalanceAfter',
])

const SIGNED_RUPIAH_FIELDS = new Set(['adjustmentDelta', 'difference'])

const VALUE_LABELS: Record<string, string> = {
  active: 'Aktif',
  closed: 'Ditutup',
  draft: 'Draf',
  archived: 'Diarsipkan',
  completed: 'Selesai',
  posted: 'Tercatat',
  scheduled: 'Terjadwal',
  void: 'Dibatalkan',
  superseded: 'Digantikan',
  needs_review: 'Perlu ditinjau',
  complete: 'Lengkap',
  incomplete: 'Belum lengkap',
  detail: 'Mode detail',
  summary_total: 'Ringkas: Total',
  summary_pocket: 'Ringkas: Sisa dana',
  total: 'Total kumulatif',
  pocket: 'Sisa dana kantong',
  expense: 'Pengeluaran',
  allowance: 'Uang pegangan',
  goal_deposit: 'Setoran tujuan',
  income: 'Pemasukan',
  refund: 'Pengembalian',
  transfer: 'Transfer',
  adjustment: 'Koreksi saldo',
  check: 'Cek saldo cocok',
  missing_expense: 'Pengeluaran terlewat',
  bank: 'Bank',
  ewallet: 'Dompet digital',
  cash: 'Tunai',
  pocket_account: 'Kantong khusus',
  keep_in_account: 'Tetap di rekening',
  allocate_to_goal: 'Alokasi ke tujuan',
  carry_to_next_month: 'Dana tersedia bulan depan',
  account_transfer: 'Transfer rekening',
  new_income: 'Pemasukan baru',
  external_unreconciled: 'Dana di luar rekening',
}

const IGNORED_DIFF_FIELDS = new Set([
  'id',
  'revision',
  'reportRevision',
  'eventId',
  'periodId',
  'itemId',
  'accountId',
  'fromAccountId',
  'toAccountId',
  'budgetItemId',
  'refundOfEventId',
  'goalId',
  'allocationId',
  'assetId',
  'liabilityId',
  'valuationId',
  'snapshotId',
  'revisionId',
  'fundingId',
  'reportId',
  'budgetItemId',
  'reconciliationId',
  'adjustmentEventId',
  'sourceEventId',
  'feeEventId',
  'sourceAccountId',
  'ownerUserId',
  'pocketAccountId',
  'mutationEventId',
  'copiedItems',
  'accountIds',
  'checklist',
  'flaggedAccountIds',
  'confirmIncomplete',
  'manual',
  'archivedAt',
  'acknowledgedAt',
  'reviewRevision',
  'alsoRevise',
])

function parseJsonObject(raw: string | null): Record<string, unknown> | null {
  if (!raw) return null
  try {
    const parsed = JSON.parse(raw) as unknown
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null
  } catch {
    return null
  }
}

function formatFieldValue(field: string, value: unknown): string | null {
  if (value === null || value === undefined) return null
  if (typeof value === 'boolean') return value ? 'Ya' : 'Tidak'
  if (typeof value === 'number') {
    if (SIGNED_RUPIAH_FIELDS.has(field)) return formatRupiahSigned(value)
    if (RUPIAH_FIELDS.has(field)) return formatRupiah(value)
    if (field === 'completeness') return value >= 1 ? 'Lengkap' : 'Belum lengkap'
    return String(value)
  }
  if (typeof value === 'string') {
    if (!value.trim()) return null
    if (field === 'type' && value === 'investment') return 'Investasi'
    if (field === 'type' && value === 'pocket') return 'Kantong khusus'
    if (VALUE_LABELS[value]) return VALUE_LABELS[value]
    return value
  }
  if (Array.isArray(value)) return `${value.length} item`
  return null
}

function extractReason(
  beforeObj: Record<string, unknown> | null,
  afterObj: Record<string, unknown> | null,
): string | null {
  for (const source of [afterObj, beforeObj]) {
    if (!source) continue
    for (const key of ['reason', 'note']) {
      const value = source[key]
      if (typeof value === 'string' && value.trim()) {
        if (key === 'reason' && value === 'backdated_mutation') {
          return 'Mutasi mundur setelah tanggal kondisi laporan'
        }
        return value.trim()
      }
    }
  }
  return null
}

function buildFieldChanges(
  action: string,
  beforeObj: Record<string, unknown> | null,
  afterObj: Record<string, unknown> | null,
): AuditFieldChange[] {
  // Special case: budget revision has beforeAmount & afterAmount inside afterObj.
  if (action === 'budget_item.revise' && afterObj) {
    const beforeAmt = formatFieldValue('beforeAmount', afterObj.beforeAmount)
    const afterAmt = formatFieldValue('afterAmount', afterObj.afterAmount)
    const changes: AuditFieldChange[] = [
      { field: 'currentBudget', label: 'Budget berjalan', before: beforeAmt, after: afterAmt },
    ]
    if (typeof afterObj.reason === 'string' && afterObj.reason.trim()) {
      changes.push({ field: 'reason', label: 'Alasan revisi', before: null, after: afterObj.reason.trim() })
    }
    return changes
  }

  const keys = new Set<string>([
    ...Object.keys(beforeObj ?? {}),
    ...Object.keys(afterObj ?? {}),
  ])
  const changes: AuditFieldChange[] = []
  for (const key of keys) {
    if (IGNORED_DIFF_FIELDS.has(key) || key === 'reason') continue
    const beforeFormatted = formatFieldValue(key, beforeObj?.[key])
    const afterFormatted = formatFieldValue(key, afterObj?.[key])
    if (beforeFormatted === null && afterFormatted === null) continue
    if (beforeObj && afterObj && beforeFormatted === afterFormatted) continue
    changes.push({
      field: key,
      label: FIELD_LABELS[key] ?? key,
      before: beforeFormatted,
      after: afterFormatted,
    })
  }
  return changes.slice(0, 8)
}

export interface AuditQuery {
  entityType?: string | null
  entityId?: string | null
  actorUserId?: string | null
  search?: string | null
  limit?: number
}

export async function getAuditTrail(
  db: D1Database,
  householdId: string,
  rawQuery: AuditQuery = {},
): Promise<AuditResponse> {
  const parsed = auditQuerySchema.safeParse({
    entityType: rawQuery.entityType?.trim() || undefined,
    entityId: rawQuery.entityId?.trim() || undefined,
    actorUserId: rawQuery.actorUserId?.trim() || undefined,
    search: rawQuery.search?.trim() || undefined,
    limit: rawQuery.limit,
  })
  if (!parsed.success) {
    throw validationError('Filter riwayat perubahan tidak valid', {
      issues: parsed.error.issues,
    })
  }
  const entityType = parsed.data.entityType || null
  const entityId = parsed.data.entityId || null
  const actorUserId = parsed.data.actorUserId || null
  const search = (parsed.data.search ?? '').trim()
  const limit = parsed.data.limit ?? 120

  const [
    auditRows,
    memberRows,
    periodRows,
    itemRows,
    accountRows,
    goalRows,
    assetRows,
    liabilityRows,
    eventRows,
    reviewRows,
    reportRows,
    fundingRows,
  ] = await Promise.all([
    db
      .prepare(
        `SELECT ae.id, ae.actor_user_id, u.name AS actor_name, ae.action, ae.entity_type,
                ae.entity_id, ae.before_json, ae.after_json, ae.created_at
         FROM audit_events ae
         LEFT JOIN users u ON u.id = ae.actor_user_id
         WHERE ae.household_id = ?
         ORDER BY ae.created_at DESC, ae.rowid DESC`,
      )
      .bind(householdId)
      .all<AuditRow>(),
    db
      .prepare(
        `SELECT DISTINCT u.id AS user_id, u.name
         FROM users u
         WHERE u.id IN (
           SELECT actor_user_id FROM audit_events WHERE household_id = ?
           UNION
           SELECT user_id FROM household_members WHERE household_id = ? AND status = 'active'
         )
         ORDER BY u.name, u.id`,
      )
      .bind(householdId, householdId)
      .all<{ user_id: string; name: string }>(),
    db
      .prepare(`SELECT id, month FROM budget_periods WHERE household_id = ?`)
      .bind(householdId)
      .all<{ id: string; month: string }>(),
    db
      .prepare(
        `SELECT bi.id, bi.name, bp.month
         FROM budget_items bi
         JOIN budget_periods bp ON bp.id = bi.period_id AND bp.household_id = bi.household_id
         WHERE bi.household_id = ?`,
      )
      .bind(householdId)
      .all<{ id: string; name: string; month: string }>(),
    db
      .prepare(`SELECT id, name FROM accounts WHERE household_id = ?`)
      .bind(householdId)
      .all<{ id: string; name: string }>(),
    db
      .prepare(`SELECT id, name FROM goals WHERE household_id = ?`)
      .bind(householdId)
      .all<{ id: string; name: string }>(),
    db
      .prepare(`SELECT id, name FROM assets WHERE household_id = ?`)
      .bind(householdId)
      .all<{ id: string; name: string }>(),
    db
      .prepare(`SELECT id, name FROM liabilities WHERE household_id = ?`)
      .bind(householdId)
      .all<{ id: string; name: string }>(),
    db
      .prepare(`SELECT id, kind, description, budget_item_id FROM financial_events WHERE household_id = ?`)
      .bind(householdId)
      .all<{ id: string; kind: string; description: string; budget_item_id: string | null }>(),
    db
      .prepare(
        `SELECT mr.id, bp.month
         FROM monthly_reviews mr
         JOIN budget_periods bp ON bp.id = mr.period_id AND bp.household_id = mr.household_id
         WHERE mr.household_id = ?`,
      )
      .bind(householdId)
      .all<{ id: string; month: string }>(),
    db
      .prepare(
        `SELECT sr.id, sr.item_id AS budget_item_id, bi.name AS item_name, bp.month
         FROM summary_reports sr
         JOIN budget_items bi ON bi.id = sr.item_id AND bi.household_id = sr.household_id
         JOIN budget_periods bp ON bp.id = bi.period_id AND bp.household_id = bi.household_id
         WHERE sr.household_id = ?`,
      )
      .bind(householdId)
      .all<{ id: string; budget_item_id: string; item_name: string; month: string }>(),
    db
      .prepare(
        `SELECT fr.id, fr.item_id AS budget_item_id, bi.name AS item_name, bp.month
         FROM funding_records fr
         JOIN budget_items bi ON bi.id = fr.item_id AND bi.household_id = fr.household_id
         JOIN budget_periods bp ON bp.id = bi.period_id AND bp.household_id = bi.household_id
         WHERE fr.household_id = ?`,
      )
      .bind(householdId)
      .all<{ id: string; budget_item_id: string; item_name: string; month: string }>(),
  ])

  const relatedReportIds = new Set<string>()
  const relatedFundingIds = new Set<string>()
  const relatedEventIds = new Set<string>()

  const labelMap = new Map<string, string>()
  for (const row of periodRows.results) labelMap.set(`budget_period:${row.id}`, `Periode ${row.month}`)
  for (const row of itemRows.results) labelMap.set(`budget_item:${row.id}`, `${row.name} (${row.month})`)
  for (const row of accountRows.results) labelMap.set(`account:${row.id}`, row.name)
  for (const row of goalRows.results) labelMap.set(`goal:${row.id}`, row.name)
  for (const row of assetRows.results) labelMap.set(`asset:${row.id}`, row.name)
  for (const row of liabilityRows.results) labelMap.set(`liability:${row.id}`, row.name)
  for (const row of eventRows.results) {
    labelMap.set(
      `financial_event:${row.id}`,
      row.description.trim() || VALUE_LABELS[row.kind] || row.kind,
    )
    if (entityType === 'budget_item' && entityId && row.budget_item_id === entityId) {
      relatedEventIds.add(row.id)
    }
  }
  for (const row of reviewRows.results) labelMap.set(`monthly_review:${row.id}`, `Review ${row.month}`)
  for (const row of reportRows.results) {
    labelMap.set(`summary_report:${row.id}`, `${row.item_name} (${row.month})`)
    if (entityType === 'budget_item' && entityId && row.budget_item_id === entityId) {
      relatedReportIds.add(row.id)
    }
  }
  for (const row of fundingRows.results) {
    labelMap.set(`funding_record:${row.id}`, `${row.item_name} (${row.month})`)
    if (entityType === 'budget_item' && entityId && row.budget_item_id === entityId) {
      relatedFundingIds.add(row.id)
    }
  }

  const normalizedSearch = search.toLowerCase()
  const matched: AuditEventView[] = []

  for (const row of auditRows.results) {
    if (entityType === 'budget_item' && entityId) {
      const isDirectItem = row.entity_type === 'budget_item' && row.entity_id === entityId
      const isRelatedReport = row.entity_type === 'summary_report' && relatedReportIds.has(row.entity_id)
      const isRelatedFunding = row.entity_type === 'funding_record' && relatedFundingIds.has(row.entity_id)
      const isRelatedEvent = row.entity_type === 'financial_event' && relatedEventIds.has(row.entity_id)
      if (!isDirectItem && !isRelatedReport && !isRelatedFunding && !isRelatedEvent) continue
    } else {
      if (entityType && row.entity_type !== entityType) continue
      if (entityId && row.entity_id !== entityId) continue
    }
    if (actorUserId && row.actor_user_id !== actorUserId) continue

    const beforeObj = parseJsonObject(row.before_json)
    const afterObj = parseJsonObject(row.after_json)
    const fallbackName =
      (typeof afterObj?.name === 'string' && afterObj.name) ||
      (typeof beforeObj?.name === 'string' && beforeObj.name) ||
      (typeof afterObj?.description === 'string' && afterObj.description) ||
      (typeof afterObj?.month === 'string' && `Periode ${afterObj.month}`) ||
      (typeof beforeObj?.month === 'string' && `Periode ${beforeObj.month}`) ||
      null
    const entityLabel = labelMap.get(`${row.entity_type}:${row.entity_id}`) ?? fallbackName
    const actionLabel = ACTION_LABELS[row.action] ?? row.action
    const entityTypeLabel = ENTITY_TYPE_LABELS[row.entity_type] ?? row.entity_type
    const actorName = row.actor_name ?? 'Anggota'
    const reason = extractReason(beforeObj, afterObj)
    const changes = buildFieldChanges(row.action, beforeObj, afterObj)

    if (normalizedSearch.length > 0) {
      const haystack = [
        actionLabel,
        entityTypeLabel,
        entityLabel ?? '',
        actorName,
        reason ?? '',
        ...changes.flatMap((change) => [change.label, change.before ?? '', change.after ?? '']),
      ]
        .join(' ')
        .toLowerCase()
      if (!haystack.includes(normalizedSearch)) continue
    }

    matched.push({
      id: row.id,
      action: row.action,
      actionLabel,
      entityType: row.entity_type,
      entityTypeLabel,
      entityId: row.entity_id,
      entityLabel,
      actorUserId: row.actor_user_id,
      actorName,
      createdAt: row.created_at,
      reason,
      changes,
    })
  }

  return {
    events: matched.slice(0, limit),
    total: matched.length,
    filters: {
      entityType,
      entityId,
      actorUserId,
      search,
    },
    members: memberRows.results.map((row) => ({ userId: row.user_id, name: row.name })),
    entityTypes: AUDIT_ENTITY_TYPES.map((value) => ({
      value,
      label: ENTITY_TYPE_LABELS[value] ?? value,
    })),
  }
}
