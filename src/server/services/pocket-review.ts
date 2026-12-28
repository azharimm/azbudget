/**
 * Detects active pocket snapshots whose basis is changed by a backdated
 * mutation (PRD §10.4, FR-04, AC-27). The snapshot is flagged `needs_review`;
 * its stored realization is left untouched so the change is visible, not silent.
 */
import { shouldMarkSnapshotNeedsReview } from '../../domain/pocket'
import { isReportStatus } from '../../domain/types'
import type { Db } from '../db/client'
import { getCurrentSummaryReport, listBudgetItems } from '../db/queries'

export interface AffectedPocketSnapshot {
  reportId: string
  itemId: string
  pocketAccountId: string
  conditionDate: string
}

export async function findAffectedPocketReports(
  db: Db,
  householdId: string,
  params: { periodId: string | null; accountIds: readonly string[]; mutationOccurredOn: string },
): Promise<AffectedPocketSnapshot[]> {
  if (params.periodId === null || params.accountIds.length === 0) return []
  const items = await listBudgetItems(db, householdId, params.periodId)
  const affected: AffectedPocketSnapshot[] = []
  for (const item of items) {
    if (item.mode !== 'summary_pocket' || item.pocketAccountId === null) continue
    if (!params.accountIds.includes(item.pocketAccountId)) continue
    const current = await getCurrentSummaryReport(db, householdId, item.id)
    if (!current) continue
    if (!isReportStatus(current.status)) continue
    if (
      !shouldMarkSnapshotNeedsReview({
        status: current.status,
        conditionDate: current.conditionDate,
        mutationOccurredOn: params.mutationOccurredOn,
      })
    ) {
      continue
    }
    affected.push({
      reportId: current.id,
      itemId: item.id,
      pocketAccountId: item.pocketAccountId,
      conditionDate: current.conditionDate,
    })
  }
  return affected
}
