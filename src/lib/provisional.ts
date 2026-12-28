/**
 * Applies pending local outbox drafts as clearly marked provisional adjustments
 * over cached server snapshots while offline or waiting to sync (PRD §12).
 */
import type { OutboxRecord } from '@/lib/idb'
import type { BudgetWorkspace, HistoryEventView, HistoryResponse } from '@/shared/phase3'
import type { HouseholdSummaryView } from '@/shared/phase4'

export function applyOutboxToSummary(
  summary: HouseholdSummaryView,
  outbox: OutboxRecord[],
): {
  summary: HouseholdSummaryView
  provisionalCount: number
  provisionalSpendDelta: number
} {
  if (outbox.length === 0) {
    return { summary, provisionalCount: 0, provisionalSpendDelta: 0 }
  }

  let spendDelta = 0
  const itemDelta = new Map<string, number>()

  for (const op of outbox) {
    if (op.type === 'detail_event_create') {
      const payload = op.payload
      if (payload.occurredOn <= summary.completeness.asOfDate) {
        if (payload.kind === 'expense') {
          spendDelta += payload.amount
          if (payload.budgetItemId) {
            itemDelta.set(payload.budgetItemId, (itemDelta.get(payload.budgetItemId) ?? 0) + payload.amount)
          }
        } else if (payload.kind === 'refund') {
          spendDelta -= payload.amount
          if (payload.budgetItemId) {
            itemDelta.set(payload.budgetItemId, (itemDelta.get(payload.budgetItemId) ?? 0) - payload.amount)
          }
        }
      }
    } else if (op.type === 'summary_report_create') {
      const payload = op.payload
      const existingItem = summary.items.find((item) => item.id === payload.itemId)
      if (existingItem && payload.method === 'total') {
        const previous = existingItem.realization ?? 0
        const nextVal = payload.reportedTotal
        spendDelta += nextVal - previous
        itemDelta.set(payload.itemId, nextVal - previous)
      }
    }
  }

  const nextRealization = summary.separation.consumptionRealization + spendDelta
  const nextItems = summary.items.map((item) => {
    const delta = itemDelta.get(item.id)
    if (delta === undefined || delta === 0) return item
    const nextItemRealization = (item.realization ?? 0) + delta
    return {
      ...item,
      realization: nextItemRealization,
      unreported: false,
      varianceToPlan: item.plannedAmount - nextItemRealization,
      varianceToCurrent: item.currentBudget - nextItemRealization,
      overPlan: nextItemRealization > item.plannedAmount,
      overCurrent: nextItemRealization > item.currentBudget,
    }
  })

  return {
    provisionalCount: outbox.length,
    provisionalSpendDelta: spendDelta,
    summary: {
      ...summary,
      items: nextItems,
      separation: {
        ...summary.separation,
        consumptionRealization: nextRealization,
      },
    },
  }
}

export function applyOutboxToBudget(
  workspace: BudgetWorkspace,
  outbox: OutboxRecord[],
): BudgetWorkspace {
  if (outbox.length === 0) return workspace
  const accountDeltas = new Map<string, number>()
  for (const op of outbox) {
    if (op.type === 'detail_event_create' && op.payload.occurredOn <= workspace.today) {
      const delta = op.payload.kind === 'expense' ? -op.payload.amount : op.payload.amount
      accountDeltas.set(op.payload.accountId, (accountDeltas.get(op.payload.accountId) ?? 0) + delta)
    }
  }
  if (accountDeltas.size === 0) return workspace
  return {
    ...workspace,
    accounts: workspace.accounts.map((account) => {
      const delta = accountDeltas.get(account.id)
      return delta ? { ...account, cachedBalance: account.cachedBalance + delta } : account
    }),
  }
}

export function outboxToPendingHistoryEvents(
  outbox: OutboxRecord[],
  actorUserId: string,
  actorName: string,
): HistoryEventView[] {
  const detailItems: Array<Extract<OutboxRecord, { type: 'detail_event_create' }>> = []
  for (const item of outbox) {
    if (item.type === 'detail_event_create') detailItems.push(item)
  }
  return detailItems
    .map((item) => {
      const payload = item.payload
      const signedDelta = payload.kind === 'expense' ? -payload.amount : payload.amount
      return {
        id: `pending:${item.operationId}`,
        kind: payload.kind,
        status: 'posted' as const,
        occurredOn: payload.occurredOn,
        periodId: null,
        periodMonth: payload.occurredOn.slice(0, 7),
        description: payload.description || item.display.title,
        note: payload.note ?? null,
        budgetItemId: payload.budgetItemId ?? null,
        budgetItemName: item.display.budgetItemName,
        budgetItemKind: null,
        refundOfEventId: payload.refundOfEventId ?? null,
        refundOfDescription: null,
        createdBy: actorUserId,
        createdByName: actorName,
        createdAt: item.queuedAt,
        updatedAt: item.queuedAt,
        revision: 0,
        amount: payload.amount,
        entries: [
          {
            id: `pending-entry:${item.operationId}`,
            accountId: payload.accountId,
            accountName: item.display.accountName ?? 'Rekening',
            delta: signedDelta,
          },
        ],
        editable: false,
        deletable: false,
      }
    })
    .reverse()
}

export function applyOutboxToHistory(
  history: HistoryResponse,
  outbox: OutboxRecord[],
  actorUserId: string,
  actorName: string,
): HistoryResponse {
  const pendingEvents = outboxToPendingHistoryEvents(outbox, actorUserId, actorName)
  if (pendingEvents.length === 0) return history
  return {
    ...history,
    events: [...pendingEvents, ...history.events],
    total: history.total + pendingEvents.length,
  }
}
