/**
 * Builds the pocket inference inputs from the ledger at one cutoff date and
 * runs the pure domain formula. Opening balance, posted movements, and the
 * reported remaining balance all share `conditionDate` (PRD §10.4).
 */
import { compareDateStrings } from '../../domain/period'
import { isEventKind } from '../../domain/types'
import {
  classifyPocketMovement,
  previewPocketRealization,
  type PocketRealizationPreview,
} from '../../domain/pocket'
import { modeLockedError, validationError } from '../../domain/errors'
import type { Db } from '../db/client'
import { listPocketEntriesUntil, type AccountRow } from '../db/queries'

export interface PocketInferenceComputation extends PocketRealizationPreview {
  inflows: number[]
  nonSpendOutflows: number[]
  ignoredEntryIds: string[]
}

export async function computePocketInferenceForAccount(
  db: Db,
  params: {
    householdId: string
    account: AccountRow
    conditionDate: string
    reportedRemaining: number
  },
): Promise<PocketInferenceComputation> {
  const { householdId, account, conditionDate, reportedRemaining } = params
  if (compareDateStrings(conditionDate, account.openingDate) === -1) {
    throw validationError('Report condition date cannot be earlier than the pocket opening date', {
      conditionDate,
      openingDate: account.openingDate,
    })
  }
  const entries = await listPocketEntriesUntil(db, householdId, account.id, conditionDate)
  const inflows: number[] = []
  const nonSpendOutflows: number[] = []
  const ignoredEntryIds: string[] = []
  for (const entry of entries) {
    if (!isEventKind(entry.eventKind)) {
      throw validationError('Unknown event kind in ledger', { eventId: entry.eventId, kind: entry.eventKind })
    }
    const movement = classifyPocketMovement(entry.eventKind, entry.deltaAmount, {
      isReportAdjustment: entry.eventKind === 'adjustment' && !entry.isReconciledAdjustment,
    })
    if (movement === 'inflow') {
      inflows.push(entry.deltaAmount)
    } else if (movement === 'non_spend_outflow') {
      nonSpendOutflows.push(-entry.deltaAmount)
    } else if (movement === 'spending') {
      throw modeLockedError('Pocket account has detail spending entries; resolve them before reporting a pocket balance', {
        accountId: account.id,
        eventId: entry.eventId,
        eventKind: entry.eventKind,
        occurredOn: entry.occurredOn,
      })
    } else {
      ignoredEntryIds.push(entry.eventId)
    }
  }
  const preview = previewPocketRealization({
    openingBalance: account.openingBalance,
    inflows,
    nonSpendOutflows,
    reportedRemaining,
  })
  return { ...preview, inflows, nonSpendOutflows, ignoredEntryIds }
}
