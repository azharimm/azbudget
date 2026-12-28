/**
 * Household-scoped D1 query helpers (DEV_PLAN §4.1).
 *
 * Every financial query takes `householdId` explicitly and includes it in the
 * WHERE clause (and in joins on child tables). There is intentionally no
 * helper that fetches a financial row by id alone.
 */
import { and, asc, desc, eq, gt, gte, inArray, lte, type SQL } from 'drizzle-orm'
import type { Db } from './client'
import {
  accountReconciliations,
  accounts,
  assetValuations,
  assets,
  auditEvents,
  budgetItems,
  budgetPeriods,
  budgetRevisions,
  changeLog,
  eventEntries,
  financialEvents,
  fundingRecords,
  goalAllocationEvents,
  goalAllocations,
  goals,
  householdMembers,
  households,
  liabilitySnapshots,
  liabilities,
  monthlyReviews,
  reviewAcknowledgements,
  summaryReports,
  syncOperations,
  users,
} from './schema'

export type HouseholdRow = typeof households.$inferSelect
export type UserRow = typeof users.$inferSelect
export type HouseholdMemberRow = typeof householdMembers.$inferSelect
export type BudgetPeriodRow = typeof budgetPeriods.$inferSelect
export type BudgetItemRow = typeof budgetItems.$inferSelect
export type BudgetRevisionRow = typeof budgetRevisions.$inferSelect
export type FundingRecordRow = typeof fundingRecords.$inferSelect
export type SummaryReportRow = typeof summaryReports.$inferSelect
export type AccountRow = typeof accounts.$inferSelect
export type FinancialEventRow = typeof financialEvents.$inferSelect
export type EventEntryRow = typeof eventEntries.$inferSelect
export type GoalRow = typeof goals.$inferSelect
export type GoalAllocationRow = typeof goalAllocations.$inferSelect
export type GoalAllocationEventRow = typeof goalAllocationEvents.$inferSelect
export type AssetRow = typeof assets.$inferSelect
export type AssetValuationRow = typeof assetValuations.$inferSelect
export type LiabilityRow = typeof liabilities.$inferSelect
export type LiabilitySnapshotRow = typeof liabilitySnapshots.$inferSelect
export type MonthlyReviewRow = typeof monthlyReviews.$inferSelect
export type SyncOperationRow = typeof syncOperations.$inferSelect
export type ChangeLogRow = typeof changeLog.$inferSelect
export type AuditEventRow = typeof auditEvents.$inferSelect

// ---------------------------------------------------------------------------
// Household & membership
// ---------------------------------------------------------------------------

export async function getHousehold(db: Db, householdId: string): Promise<HouseholdRow | null> {
  const rows = await db.select().from(households).where(eq(households.id, householdId)).limit(1)
  return rows[0] ?? null
}

export async function listHouseholdMembers(db: Db, householdId: string): Promise<HouseholdMemberRow[]> {
  return db
    .select()
    .from(householdMembers)
    .where(eq(householdMembers.householdId, householdId))
    .orderBy(asc(householdMembers.joinedAt), asc(householdMembers.userId))
}

// ---------------------------------------------------------------------------
// Budget periods, items, revisions, funding, reports
// ---------------------------------------------------------------------------

export async function getBudgetPeriod(db: Db, householdId: string, periodId: string): Promise<BudgetPeriodRow | null> {
  const rows = await db
    .select()
    .from(budgetPeriods)
    .where(and(eq(budgetPeriods.householdId, householdId), eq(budgetPeriods.id, periodId)))
    .limit(1)
  return rows[0] ?? null
}

export async function getBudgetPeriodByMonth(
  db: Db,
  householdId: string,
  month: string,
): Promise<BudgetPeriodRow | null> {
  const rows = await db
    .select()
    .from(budgetPeriods)
    .where(and(eq(budgetPeriods.householdId, householdId), eq(budgetPeriods.month, month)))
    .limit(1)
  return rows[0] ?? null
}

export async function listBudgetPeriods(db: Db, householdId: string): Promise<BudgetPeriodRow[]> {
  return db
    .select()
    .from(budgetPeriods)
    .where(eq(budgetPeriods.householdId, householdId))
    .orderBy(asc(budgetPeriods.month))
}

export async function getBudgetItem(db: Db, householdId: string, itemId: string): Promise<BudgetItemRow | null> {
  const rows = await db
    .select()
    .from(budgetItems)
    .where(and(eq(budgetItems.householdId, householdId), eq(budgetItems.id, itemId)))
    .limit(1)
  return rows[0] ?? null
}

export async function listBudgetItems(
  db: Db,
  householdId: string,
  periodId?: string,
): Promise<BudgetItemRow[]> {
  const where: SQL | undefined =
    periodId === undefined
      ? eq(budgetItems.householdId, householdId)
      : and(eq(budgetItems.householdId, householdId), eq(budgetItems.periodId, periodId))
  return db
    .select()
    .from(budgetItems)
    .where(where)
    .orderBy(asc(budgetItems.sortOrder), asc(budgetItems.createdAt), asc(budgetItems.id))
}

export async function listBudgetRevisions(
  db: Db,
  householdId: string,
  itemId: string,
): Promise<BudgetRevisionRow[]> {
  return db
    .select()
    .from(budgetRevisions)
    .where(and(eq(budgetRevisions.householdId, householdId), eq(budgetRevisions.itemId, itemId)))
    .orderBy(asc(budgetRevisions.createdAt), asc(budgetRevisions.id))
}

export async function listFundingRecords(
  db: Db,
  householdId: string,
  itemId?: string,
): Promise<FundingRecordRow[]> {
  const where: SQL | undefined =
    itemId === undefined
      ? eq(fundingRecords.householdId, householdId)
      : and(eq(fundingRecords.householdId, householdId), eq(fundingRecords.itemId, itemId))
  return db
    .select()
    .from(fundingRecords)
    .where(where)
    .orderBy(asc(fundingRecords.occurredOn), asc(fundingRecords.createdAt), asc(fundingRecords.id))
}

export async function listSummaryReports(
  db: Db,
  householdId: string,
  itemId: string,
): Promise<SummaryReportRow[]> {
  return db
    .select()
    .from(summaryReports)
    .where(and(eq(summaryReports.householdId, householdId), eq(summaryReports.itemId, itemId)))
    .orderBy(asc(summaryReports.revision), asc(summaryReports.id))
}

export async function getSummaryReport(
  db: Db,
  householdId: string,
  reportId: string,
): Promise<SummaryReportRow | null> {
  const rows = await db
    .select()
    .from(summaryReports)
    .where(and(eq(summaryReports.householdId, householdId), eq(summaryReports.id, reportId)))
    .limit(1)
  return rows[0] ?? null
}

/** Current snapshot = status active or needs_review (at most one by unique index). */
export async function getCurrentSummaryReport(
  db: Db,
  householdId: string,
  itemId: string,
): Promise<SummaryReportRow | null> {
  const rows = await db
    .select()
    .from(summaryReports)
    .where(
      and(
        eq(summaryReports.householdId, householdId),
        eq(summaryReports.itemId, itemId),
        inArray(summaryReports.status, ['active', 'needs_review']),
      ),
    )
    .limit(1)
  return rows[0] ?? null
}

// ---------------------------------------------------------------------------
// Accounts and ledger
// ---------------------------------------------------------------------------

export async function getAccount(db: Db, householdId: string, accountId: string): Promise<AccountRow | null> {
  const rows = await db
    .select()
    .from(accounts)
    .where(and(eq(accounts.householdId, householdId), eq(accounts.id, accountId)))
    .limit(1)
  return rows[0] ?? null
}

export async function listAccounts(db: Db, householdId: string): Promise<AccountRow[]> {
  return db
    .select()
    .from(accounts)
    .where(eq(accounts.householdId, householdId))
    .orderBy(asc(accounts.sortOrder), asc(accounts.createdAt), asc(accounts.id))
}

export async function getFinancialEvent(
  db: Db,
  householdId: string,
  eventId: string,
): Promise<FinancialEventRow | null> {
  const rows = await db
    .select()
    .from(financialEvents)
    .where(and(eq(financialEvents.householdId, householdId), eq(financialEvents.id, eventId)))
    .limit(1)
  return rows[0] ?? null
}

export async function listFinancialEvents(
  db: Db,
  householdId: string,
  filter: { periodId?: string; budgetItemId?: string; fromDate?: string; toDate?: string } = {},
): Promise<FinancialEventRow[]> {
  const conditions: SQL[] = [eq(financialEvents.householdId, householdId)]
  if (filter.periodId !== undefined) conditions.push(eq(financialEvents.periodId, filter.periodId))
  if (filter.budgetItemId !== undefined) conditions.push(eq(financialEvents.budgetItemId, filter.budgetItemId))
  if (filter.fromDate !== undefined) conditions.push(gte(financialEvents.occurredOn, filter.fromDate))
  if (filter.toDate !== undefined) conditions.push(lte(financialEvents.occurredOn, filter.toDate))
  return db
    .select()
    .from(financialEvents)
    .where(conditions.length === 1 ? conditions[0] : and(...conditions))
    .orderBy(asc(financialEvents.occurredOn), asc(financialEvents.createdAt), asc(financialEvents.id))
}

export async function listEventEntries(
  db: Db,
  householdId: string,
  eventId: string,
): Promise<EventEntryRow[]> {
  return db
    .select()
    .from(eventEntries)
    .where(and(eq(eventEntries.householdId, householdId), eq(eventEntries.eventId, eventId)))
    .orderBy(asc(eventEntries.id))
}

export interface PocketEntryRow {
  eventId: string
  eventKind: typeof financialEvents.$inferSelect.kind
  occurredOn: string
  deltaAmount: number
  /** True when this adjustment event is linked from an account reconciliation (manual correction). */
  isReconciledAdjustment: boolean
}

/**
 * Posted entries that affected one account up to and including the cutoff date,
 * regardless of which period row they belong to. Used for pocket inference so
 * opening balance, inflows, outflows, and the ending snapshot share one cutoff.
 */
export async function listPocketEntriesUntil(
  db: Db,
  householdId: string,
  accountId: string,
  cutoffDate: string,
): Promise<PocketEntryRow[]> {
  const rows = await db
    .select({
      eventId: financialEvents.id,
      eventKind: financialEvents.kind,
      occurredOn: financialEvents.occurredOn,
      deltaAmount: eventEntries.deltaAmount,
      reconciliationId: accountReconciliations.id,
    })
    .from(eventEntries)
    .innerJoin(
      financialEvents,
      and(eq(eventEntries.eventId, financialEvents.id), eq(eventEntries.householdId, financialEvents.householdId)),
    )
    .leftJoin(
      accountReconciliations,
      and(
        eq(accountReconciliations.adjustmentEventId, financialEvents.id),
        eq(accountReconciliations.householdId, financialEvents.householdId),
      ),
    )
    .where(
      and(
        eq(eventEntries.householdId, householdId),
        eq(eventEntries.accountId, accountId),
        eq(financialEvents.status, 'posted'),
        lte(financialEvents.occurredOn, cutoffDate),
      ),
    )
    .orderBy(asc(financialEvents.occurredOn), asc(financialEvents.createdAt), asc(financialEvents.id))
  return rows.map((row) => ({
    eventId: row.eventId,
    eventKind: row.eventKind,
    occurredOn: row.occurredOn,
    deltaAmount: row.deltaAmount,
    isReconciledAdjustment: row.reconciliationId !== null,
  }))
}

// ---------------------------------------------------------------------------
// Goals
// ---------------------------------------------------------------------------

export async function getGoal(db: Db, householdId: string, goalId: string): Promise<GoalRow | null> {
  const rows = await db
    .select()
    .from(goals)
    .where(and(eq(goals.householdId, householdId), eq(goals.id, goalId)))
    .limit(1)
  return rows[0] ?? null
}

export async function listGoals(db: Db, householdId: string): Promise<GoalRow[]> {
  return db
    .select()
    .from(goals)
    .where(eq(goals.householdId, householdId))
    .orderBy(asc(goals.createdAt), asc(goals.id))
}

export async function getGoalAllocation(
  db: Db,
  householdId: string,
  allocationId: string,
): Promise<GoalAllocationRow | null> {
  const rows = await db
    .select()
    .from(goalAllocations)
    .where(and(eq(goalAllocations.householdId, householdId), eq(goalAllocations.id, allocationId)))
    .limit(1)
  return rows[0] ?? null
}

export async function listGoalAllocations(
  db: Db,
  householdId: string,
  filter: { goalId?: string; accountId?: string } = {},
): Promise<GoalAllocationRow[]> {
  const conditions: SQL[] = [eq(goalAllocations.householdId, householdId)]
  if (filter.goalId !== undefined) conditions.push(eq(goalAllocations.goalId, filter.goalId))
  if (filter.accountId !== undefined) conditions.push(eq(goalAllocations.accountId, filter.accountId))
  return db
    .select()
    .from(goalAllocations)
    .where(conditions.length === 1 ? conditions[0] : and(...conditions))
    .orderBy(asc(goalAllocations.createdAt), asc(goalAllocations.id))
}

export async function listGoalAllocationEvents(
  db: Db,
  householdId: string,
  filter: { goalId?: string; allocationId?: string } = {},
): Promise<GoalAllocationEventRow[]> {
  const conditions: SQL[] = [eq(goalAllocationEvents.householdId, householdId)]
  if (filter.goalId !== undefined) conditions.push(eq(goalAllocationEvents.goalId, filter.goalId))
  if (filter.allocationId !== undefined) conditions.push(eq(goalAllocationEvents.allocationId, filter.allocationId))
  return db
    .select()
    .from(goalAllocationEvents)
    .where(conditions.length === 1 ? conditions[0] : and(...conditions))
    .orderBy(asc(goalAllocationEvents.createdAt), asc(goalAllocationEvents.id))
}

// ---------------------------------------------------------------------------
// Assets, liabilities, reviews
// ---------------------------------------------------------------------------

export async function getAsset(db: Db, householdId: string, assetId: string): Promise<AssetRow | null> {
  const rows = await db
    .select()
    .from(assets)
    .where(and(eq(assets.householdId, householdId), eq(assets.id, assetId)))
    .limit(1)
  return rows[0] ?? null
}

export async function listAssets(db: Db, householdId: string): Promise<AssetRow[]> {
  return db
    .select()
    .from(assets)
    .where(eq(assets.householdId, householdId))
    .orderBy(asc(assets.createdAt), asc(assets.id))
}

export async function listAssetValuations(
  db: Db,
  householdId: string,
  assetId?: string,
): Promise<AssetValuationRow[]> {
  const where: SQL | undefined =
    assetId === undefined
      ? eq(assetValuations.householdId, householdId)
      : and(eq(assetValuations.householdId, householdId), eq(assetValuations.assetId, assetId))
  return db
    .select()
    .from(assetValuations)
    .where(where)
    .orderBy(asc(assetValuations.valuedOn), asc(assetValuations.createdAt), asc(assetValuations.id))
}

export async function getLiability(
  db: Db,
  householdId: string,
  liabilityId: string,
): Promise<LiabilityRow | null> {
  const rows = await db
    .select()
    .from(liabilities)
    .where(and(eq(liabilities.householdId, householdId), eq(liabilities.id, liabilityId)))
    .limit(1)
  return rows[0] ?? null
}

export async function listLiabilities(db: Db, householdId: string): Promise<LiabilityRow[]> {
  return db
    .select()
    .from(liabilities)
    .where(eq(liabilities.householdId, householdId))
    .orderBy(asc(liabilities.createdAt), asc(liabilities.id))
}

export async function listLiabilitySnapshots(
  db: Db,
  householdId: string,
  liabilityId?: string,
): Promise<LiabilitySnapshotRow[]> {
  const where: SQL | undefined =
    liabilityId === undefined
      ? eq(liabilitySnapshots.householdId, householdId)
      : and(eq(liabilitySnapshots.householdId, householdId), eq(liabilitySnapshots.liabilityId, liabilityId))
  return db
    .select()
    .from(liabilitySnapshots)
    .where(where)
    .orderBy(asc(liabilitySnapshots.valuedOn), asc(liabilitySnapshots.createdAt), asc(liabilitySnapshots.id))
}

export async function listMonthlyReviews(db: Db, householdId: string, periodId: string): Promise<MonthlyReviewRow[]> {
  return db
    .select()
    .from(monthlyReviews)
    .where(and(eq(monthlyReviews.householdId, householdId), eq(monthlyReviews.periodId, periodId)))
}

/** review_acknowledgements has no household_id; scope through budget_periods. */
export async function listReviewAcknowledgements(
  db: Db,
  householdId: string,
  periodId: string,
) {
  return db
    .select({
      periodId: reviewAcknowledgements.periodId,
      userId: reviewAcknowledgements.userId,
      reviewRevision: reviewAcknowledgements.reviewRevision,
      acknowledgedAt: reviewAcknowledgements.acknowledgedAt,
    })
    .from(reviewAcknowledgements)
    .innerJoin(budgetPeriods, eq(reviewAcknowledgements.periodId, budgetPeriods.id))
    .where(and(eq(budgetPeriods.householdId, householdId), eq(reviewAcknowledgements.periodId, periodId)))
    .orderBy(asc(reviewAcknowledgements.acknowledgedAt), asc(reviewAcknowledgements.userId))
}

// ---------------------------------------------------------------------------
// Idempotency, change log, audit
// ---------------------------------------------------------------------------

export async function getSyncOperation(
  db: Db,
  householdId: string,
  operationId: string,
): Promise<SyncOperationRow | null> {
  const rows = await db
    .select()
    .from(syncOperations)
    .where(and(eq(syncOperations.householdId, householdId), eq(syncOperations.operationId, operationId)))
    .limit(1)
  return rows[0] ?? null
}

export async function listChangeLogSince(
  db: Db,
  householdId: string,
  afterSeq: number,
  limit = 500,
): Promise<ChangeLogRow[]> {
  return db
    .select()
    .from(changeLog)
    .where(and(eq(changeLog.householdId, householdId), gt(changeLog.seq, afterSeq)))
    .orderBy(asc(changeLog.seq))
    .limit(limit)
}

export async function listAuditEvents(
  db: Db,
  householdId: string,
  filter: { entityType?: string; entityId?: string } = {},
): Promise<AuditEventRow[]> {
  const conditions: SQL[] = [eq(auditEvents.householdId, householdId)]
  if (filter.entityType !== undefined) conditions.push(eq(auditEvents.entityType, filter.entityType))
  if (filter.entityId !== undefined) conditions.push(eq(auditEvents.entityId, filter.entityId))
  return db
    .select()
    .from(auditEvents)
    .where(conditions.length === 1 ? conditions[0] : and(...conditions))
    .orderBy(desc(auditEvents.createdAt), desc(auditEvents.id))
}
