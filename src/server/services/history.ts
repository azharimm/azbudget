/**
 * Household transaction history with period/account/budget item/recorder
 * filters and search (FR-03, Phase 3 UI "Riwayat").
 */
import { isValidMonthString } from '../../shared/calendar'
import { validationError } from '../../domain/errors'
import type {
  BudgetItemKind,
  BudgetPeriodStatus,
  HistoryEventView,
  HistoryResponse,
} from '../../shared/phase3'
import { isEventKind, isEventStatus, isItemKind, isPeriodStatus } from '../../domain/types'

const EDITABLE_KINDS = new Set(['income', 'expense', 'refund', 'transfer', 'adjustment'])
const DEFAULT_LIMIT = 200
const MAX_LIMIT = 500

interface EventRow {
  id: string
  kind: string
  status: string
  occurred_on: string
  description: string
  note: string | null
  budget_item_id: string | null
  budget_item_name: string | null
  budget_item_kind: string | null
  refund_of_event_id: string | null
  refund_of_description: string | null
  created_by: string
  created_by_name: string | null
  created_at: string
  updated_at: string
  revision: number
  period_id: string | null
}

interface EntryRow {
  id: string
  event_id: string
  account_id: string | null
  account_name: string | null
  delta_amount: number
}

export interface HistoryQuery {
  month?: string | null
  accountId?: string | null
  budgetItemId?: string | null
  createdBy?: string | null
  search?: string | null
  kind?: string | null
  status?: string | null
  limit?: number
}

export async function getHistory(
  db: D1Database,
  householdId: string,
  query: HistoryQuery = {},
): Promise<HistoryResponse> {
  const month = query.month?.trim() || null
  if (month !== null && !isValidMonthString(month)) {
    throw validationError('Month must be a valid YYYY-MM value', { month })
  }
  const accountId = query.accountId?.trim() || null
  const budgetItemId = query.budgetItemId?.trim() || null
  const createdBy = query.createdBy?.trim() || null
  const kind = query.kind?.trim() || null
  const status = query.status?.trim() || null
  const search = (query.search ?? '').trim()
  const limit = Math.min(MAX_LIMIT, Math.max(1, Math.trunc(query.limit ?? DEFAULT_LIMIT)))

  const eventResult = await db
    .prepare(
      `SELECT fe.id, fe.kind, fe.status, fe.occurred_on, fe.description, fe.note, fe.budget_item_id,
              bi.name AS budget_item_name, bi.kind AS budget_item_kind,
              fe.refund_of_event_id, ref.description AS refund_of_description,
              fe.created_by, u.name AS created_by_name, fe.created_at, fe.updated_at, fe.revision,
              fe.period_id
       FROM financial_events fe
       LEFT JOIN users u ON u.id = fe.created_by
       LEFT JOIN budget_items bi ON bi.id = fe.budget_item_id AND bi.household_id = fe.household_id
       LEFT JOIN financial_events ref ON ref.id = fe.refund_of_event_id AND ref.household_id = fe.household_id
       WHERE fe.household_id = ?
       ORDER BY fe.occurred_on DESC, fe.created_at DESC, fe.id DESC`,
    )
    .bind(householdId)
    .all<EventRow>()

  const entryResult = await db
    .prepare(
      `SELECT ee.id, ee.event_id, ee.account_id, a.name AS account_name, ee.delta_amount
       FROM event_entries ee
       LEFT JOIN accounts a ON a.id = ee.account_id AND a.household_id = ee.household_id
       WHERE ee.household_id = ?
       ORDER BY ee.event_id, ee.rowid`,
    )
    .bind(householdId)
    .all<EntryRow>()
  const entriesByEvent = new Map<string, EntryRow[]>()
  for (const entry of entryResult.results) {
    const list = entriesByEvent.get(entry.event_id) ?? []
    list.push(entry)
    entriesByEvent.set(entry.event_id, list)
  }

  const periodResult = await db
    .prepare(
      `SELECT id, month, status FROM budget_periods WHERE household_id = ? ORDER BY month DESC`,
    )
    .bind(householdId)
    .all<{ id: string; month: string; status: string }>()
  const periods: Array<{ id: string; month: string; status: BudgetPeriodStatus }> = periodResult.results.map(
    (row) => ({
      id: row.id,
      month: row.month,
      status: (isPeriodStatus(row.status) ? row.status : 'active') as BudgetPeriodStatus,
    }),
  )
  const periodById = new Map(periods.map((period) => [period.id, period]))
  const periodMonthSet = new Set(periods.map((period) => period.month))
  const closedMonths = new Set(periods.filter((period) => period.status === 'closed').map((period) => period.month))

  const accountResult = await db
    .prepare(
      `SELECT id, name, type, status FROM accounts WHERE household_id = ? ORDER BY sort_order, created_at, id`,
    )
    .bind(householdId)
    .all<{ id: string; name: string; type: string; status: string }>()

  const itemResult = await db
    .prepare(
      `SELECT bi.id, bi.name, bi.period_id, bp.month, bi.sort_order, bi.created_at
       FROM budget_items bi
       JOIN budget_periods bp ON bp.id = bi.period_id AND bp.household_id = bi.household_id
       WHERE bi.household_id = ?
       ORDER BY bp.month DESC, bi.sort_order ASC, bi.created_at ASC, bi.id ASC`,
    )
    .bind(householdId)
    .all<{ id: string; name: string; period_id: string; month: string }>()
  const itemMonthById = new Map(itemResult.results.map((row) => [row.id, row.month]))

  const memberResult = await db
    .prepare(
      `SELECT DISTINCT u.id AS user_id, u.name
       FROM users u
       WHERE u.id IN (
         SELECT created_by FROM financial_events WHERE household_id = ?
         UNION
         SELECT user_id FROM household_members WHERE household_id = ? AND status = 'active'
       )
       ORDER BY u.name, u.id`,
    )
    .bind(householdId, householdId)
    .all<{ user_id: string; name: string }>()

  const normalizedSearch = search.toLowerCase()
  const events: HistoryEventView[] = []
  let total = 0

  for (const row of eventResult.results) {
    const rawEntries = entriesByEvent.get(row.id) ?? []
    const entries = rawEntries.map((entry) => ({
      id: entry.id,
      accountId: entry.account_id,
      accountName: entry.account_name ?? 'Aset/Kewajiban',
      delta: entry.delta_amount,
    }))
    const occurredMonth = row.occurred_on.slice(0, 7)
    const period = row.period_id ? periodById.get(row.period_id) : undefined
    const periodMonth = period?.month ?? (periodMonthSet.has(occurredMonth) ? occurredMonth : null)

    if (month !== null && occurredMonth !== month) continue
    if (accountId !== null && !entries.some((entry) => entry.accountId === accountId)) continue
    if (budgetItemId !== null && row.budget_item_id !== budgetItemId) continue
    if (createdBy !== null && row.created_by !== createdBy) continue
    if (kind !== null && row.kind !== kind) continue
    if (status !== null && row.status !== status) continue

    const kindValue = isEventKind(row.kind) ? row.kind : row.kind
    const statusValue = isEventStatus(row.status)
      ? row.status
      : row.status === 'void'
        ? 'void'
        : 'posted'
    const createdByName = row.created_by_name ?? 'Anggota'
    const description = row.description ?? ''
    const itemName = row.budget_item_name ?? ''
    if (normalizedSearch.length > 0) {
      const haystack = [description, row.note ?? '', itemName, createdByName].join(' ').toLowerCase()
      if (!haystack.includes(normalizedSearch)) continue
    }

    total += 1
    const absentIncludingVoid =
      closedMonths.has(itemMonthById.get(row.budget_item_id ?? '') ?? '') || closedMonths.has(occurredMonth)
    const editable =
      EDITABLE_KINDS.has(row.kind) && statusValue !== 'void' && !absentIncludingVoid
    const amount =
      row.kind === 'transfer'
        ? entries.filter((entry) => entry.delta > 0).reduce((sum, entry) => sum + entry.delta, 0)
        : Math.abs(entries.reduce((sum, entry) => sum + entry.delta, 0))

    events.push({
      id: row.id,
      kind: kindValue,
      status: statusValue,
      occurredOn: row.occurred_on,
      periodId: period?.id ?? null,
      periodMonth,
      description,
      note: row.note,
      budgetItemId: row.budget_item_id,
      budgetItemName: row.budget_item_name,
      budgetItemKind: row.budget_item_kind && isItemKind(row.budget_item_kind)
        ? (row.budget_item_kind as BudgetItemKind)
        : null,
      refundOfEventId: row.refund_of_event_id,
      refundOfDescription: row.refund_of_description,
      createdBy: row.created_by,
      createdByName,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      revision: row.revision,
      amount,
      entries,
      editable,
      deletable: editable,
    })
  }

  return {
    events: events.slice(0, limit),
    total,
    filters: {
      month,
      accountId,
      budgetItemId,
      createdBy,
      search,
      kind,
      status,
    },
    accounts: accountResult.results.map((row) => ({
      id: row.id,
      name: row.name,
      type: row.type,
      status: row.status,
    })),
    items: itemResult.results.map((row) => ({
      id: row.id,
      name: row.name,
      month: row.month,
      periodId: row.period_id,
    })),
    members: memberResult.results.map((row) => ({ userId: row.user_id, name: row.name })),
    periods,
  }
}
