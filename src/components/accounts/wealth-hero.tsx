import { Icon } from '@/components/icon'
import { formatDateShort } from '@/lib/format-date'
import { formatRupiah, formatRupiahSigned } from '@/shared/format'
import type { AccountsWorkspace } from '@/shared/phase4'

export type WealthTab = 'rekening' | 'aset' | 'kewajiban'

interface WealthHeroProps {
  tab: WealthTab
  workspace: AccountsWorkspace
  onOpenCheck: () => void
}

function formatAsOfRange(workspace: AccountsWorkspace): string {
  const { completeness } = workspace.netWorth
  const dates = [
    ...workspace.accounts.filter((a) => a.status === 'active').map((a) => a.lastCheckedAt ?? a.openingDate),
    completeness.latestValuationOn,
    completeness.latestLiabilityUpdateOn,
  ].filter((d): d is string => Boolean(d))
  if (dates.length === 0) return `Nilai per ${formatDateShort(completeness.asOfDate)}`
  dates.sort()
  const first = dates[0]!
  const last = dates[dates.length - 1]!
  if (first === last) return `Nilai per ${formatDateShort(last)}`
  return `Nilai per ${formatDateShort(first)} – ${formatDateShort(last)}`
}

export function WealthHero({ tab, workspace, onOpenCheck }: WealthHeroProps) {
  const { netWorth, accounts, assets, liabilities } = workspace
  const activeAccounts = accounts.filter((a) => a.status === 'active')
  const activeAssets = assets.filter((a) => a.status === 'active')
  const activeLiabilities = liabilities.filter((l) => l.status === 'active')
  const uncheckedCount = netWorth.completeness.uncheckedAccountIds.length
  const totalGoalAllocated = activeAccounts.reduce((sum, a) => sum + a.activeAllocatedAmount, 0)

  return (
    <div className="col">
      <div className="card hero">
        <div>
          <span className="lbl">Kekayaan bersih tercatat</span>
          <div className="big num" style={{ margin: '6px 0' }}>
            {formatRupiahSigned(netWorth.netWorth)}
          </div>
          <p className="xs muted">{formatAsOfRange(workspace)}</p>
        </div>

        <div className="grid2">
          <div className="stat">
            <span className="k">Total aset tercatat</span>
            <span className="v">{formatRupiah(netWorth.totalAssets)}</span>
          </div>
          <div className="stat">
            <span className="k">Kewajiban tercatat</span>
            <span className="v">{formatRupiah(netWorth.liabilitiesTotal)}</span>
          </div>
        </div>

        {uncheckedCount > 0 ? (
          <div>
            <button type="button" className="bdg" onClick={onOpenCheck}>
              <Icon name="alert-triangle" size="xs" />
              {uncheckedCount} rekening perlu diperiksa
            </button>
          </div>
        ) : null}
      </div>

      {tab === 'rekening' ? (
        <div className="card">
          <h2>Isi kekayaan tercatat</h2>
          <div className="kvs">
            <div className="kv">
              <span className="k">Saldo rekening</span>
              <span className="v">{formatRupiah(netWorth.accountsTotal)}</span>
            </div>
            <div className="kv">
              <span className="k">Aset manual</span>
              <span className="v">{formatRupiah(netWorth.manualAssetsTotal)}</span>
            </div>
            <div className="kv">
              <span className="k">Kewajiban</span>
              <span className="v">
                {netWorth.liabilitiesTotal > 0 ? `−${formatRupiah(netWorth.liabilitiesTotal)}` : formatRupiah(0)}
              </span>
            </div>
          </div>
          <p className="note">
            <Icon name="info" size="s" />
            <span>
              {formatRupiah(totalGoalAllocated)} dana tujuan sudah termasuk dalam saldo rekening dan tidak dijumlahkan lagi.
            </span>
          </p>
        </div>
      ) : null}

      {tab === 'aset' ? (
        <div className="card">
          <div className="kvs">
            <div className="kv">
              <span className="k">Rekening ({activeAccounts.length})</span>
              <span className="v">{formatRupiah(netWorth.accountsTotal)}</span>
            </div>
            <div className="kv">
              <span className="k">Aset manual ({activeAssets.length})</span>
              <span className="v">{formatRupiah(netWorth.manualAssetsTotal)}</span>
            </div>
            <div className="kv tot">
              <span className="k">Total aset tercatat</span>
              <span className="v">{formatRupiah(netWorth.totalAssets)}</span>
            </div>
          </div>
          <p className="note">
            <Icon name="info" size="s" />
            <span>Rekening dihitung sekali. Dana tujuan tidak ditambahkan lagi ke total aset.</span>
          </p>
        </div>
      ) : null}

      {tab === 'kewajiban' ? (
        <div className="card">
          <div className="kvs">
            <div className="kv">
              <span className="k">Total aset tercatat</span>
              <span className="v">{formatRupiah(netWorth.totalAssets)}</span>
            </div>
            <div className="kv">
              <span className="k">Kewajiban tercatat ({activeLiabilities.length})</span>
              <span className="v">
                {netWorth.liabilitiesTotal > 0 ? `−${formatRupiah(netWorth.liabilitiesTotal)}` : formatRupiah(0)}
              </span>
            </div>
            <div className="kv tot">
              <span className="k">Kekayaan bersih tercatat</span>
              <span className="v">{formatRupiahSigned(netWorth.netWorth)}</span>
            </div>
          </div>
          <p className="note">
            <Icon name="info" size="s" />
            <span>Pembayaran pokok kewajiban mengurangi saldo kas dan sisa hutang secara seimbang.</span>
          </p>
        </div>
      ) : null}
    </div>
  )
}
