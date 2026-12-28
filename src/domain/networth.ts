/**
 * Recorded net worth (PRD §10, FR-07, AC-16, AC-20, AC-21).
 *
 *   kekayaan_bersih = saldo rekening + aset manual - kewajiban
 *
 * Goal allocations are earmarks inside existing accounts and are deliberately
 * NOT an input here, so earmarked funds are never added twice.
 */
import { validationError } from './errors'
import { sumAmounts } from './money'
import {
  latestAssetValue,
  latestLiabilityBalance,
  latestValuation,
  latestLiabilitySnapshot,
  type AssetValuationLike,
  type LiabilitySnapshotLike,
} from './assets'

export interface NetWorthAccountLike {
  id: string
  name?: string
  cachedBalance: number
  status?: 'active' | 'archived'
}

export interface NetWorthAssetLike {
  id: string
  name?: string
  status?: 'active' | 'archived'
  valuations: readonly AssetValuationLike[]
}

export interface NetWorthLiabilityLike {
  id: string
  name?: string
  status?: 'active' | 'archived'
  snapshots: readonly LiabilitySnapshotLike[]
}

export interface NetWorthAccountLine {
  id: string
  name: string | null
  balance: number
}

export interface NetWorthAssetLine {
  id: string
  name: string | null
  value: number
  valuedOn: string | null
}

export interface NetWorthLiabilityLine {
  id: string
  name: string | null
  balance: number
  valuedOn: string | null
}

export interface NetWorthResult {
  accountsTotal: number
  /** Manual assets (non-account) at their latest valuation. */
  manualAssetsTotal: number
  /** accountsTotal + manualAssetsTotal. Accounts are counted once. */
  totalAssets: number
  liabilitiesTotal: number
  netWorth: number
  accounts: NetWorthAccountLine[]
  assets: NetWorthAssetLine[]
  liabilities: NetWorthLiabilityLine[]
}

/**
 * Computes recorded net worth from the entities supplied by the caller.
 * Archived entities may be passed with zero balance at the caller's choice;
 * all supplied rows are included in the totals.
 */
export function computeNetWorth(params: {
  accounts: readonly NetWorthAccountLike[]
  assets: readonly NetWorthAssetLike[]
  liabilities: readonly NetWorthLiabilityLike[]
}): NetWorthResult {
  const accountLines: NetWorthAccountLine[] = params.accounts.map((account) => {
    if (!Number.isSafeInteger(account.cachedBalance)) {
      throw validationError('Account balance must be an integer', { accountId: account.id })
    }
    return { id: account.id, name: account.name ?? null, balance: account.cachedBalance }
  })
  const assetLines: NetWorthAssetLine[] = params.assets.map((asset) => {
    const latest = latestValuation(asset.valuations)
    return {
      id: asset.id,
      name: asset.name ?? null,
      value: latestAssetValue(asset.valuations),
      valuedOn: latest?.valuedOn ?? null,
    }
  })
  const liabilityLines: NetWorthLiabilityLine[] = params.liabilities.map((liability) => {
    const latest = latestLiabilitySnapshot(liability.snapshots)
    return {
      id: liability.id,
      name: liability.name ?? null,
      balance: latestLiabilityBalance(liability.snapshots),
      valuedOn: latest?.valuedOn ?? null,
    }
  })

  const accountsTotal = sumAmounts(
    accountLines.map((line) => line.balance),
    'accountsTotal',
  )
  const manualAssetsTotal = sumAmounts(
    assetLines.map((line) => line.value),
    'manualAssetsTotal',
  )
  const totalAssets = sumAmounts([accountsTotal, manualAssetsTotal], 'totalAssets')
  const liabilitiesTotal = sumAmounts(
    liabilityLines.map((line) => line.balance),
    'liabilitiesTotal',
  )
  return {
    accountsTotal,
    manualAssetsTotal,
    totalAssets,
    liabilitiesTotal,
    netWorth: totalAssets - liabilitiesTotal,
    accounts: accountLines,
    assets: assetLines,
    liabilities: liabilityLines,
  }
}
