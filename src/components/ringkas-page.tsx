import { useRouterState } from '@tanstack/react-router'
import { useState } from 'react'
import { SummaryPocketForm, SummaryTotalForm, useCatatWorkspace } from '@/components/catat-page'
import { ConflictListPanel } from '@/components/conflict-cards'
import { HistoryPanel } from '@/components/history-panel'
import { Icon } from '@/components/icon'
import { SyncStatusBanners, SyncStatusChip } from '@/components/sync-status-chip'
import { formatDateTime, formatMonthLabel } from '@/lib/format-date'
import { applyOutboxToBudget } from '@/lib/provisional'
import { formatRupiah } from '@/shared/format'

type RingkasMode = 'summary_total' | 'summary_pocket'

function isRingkasMode(value: string | null): value is RingkasMode {
  return value === 'summary_total' || value === 'summary_pocket'
}

export function RingkasPage() {
  const {
    isOnline,
    outbox,
    snapshotsTick,
    discardOutboxItem,
    workspace,
    loading,
    error,
    tick,
    refresh,
    setLoading,
  } = useCatatWorkspace()
  const searchStr = useRouterState({ select: (state) => state.location.searchStr })
  const query = new URLSearchParams(searchStr)
  const [queryItemId] = useState(() => query.get('item'))
  const [mode, setMode] = useState<RingkasMode | 'auto'>(() => {
    const fromQuery = query.get('mode')
    return isRingkasMode(fromQuery) ? fromQuery : 'auto'
  })

  if (loading && !workspace) {
    return (
      <div data-testid="ringkas-loading">
        <div className="topbar">
          <div>
            <h1>Laporan Ringkas</h1>
            <p className="topbar-sub">Memuat laporan ringkas...</p>
          </div>
        </div>
        <div className="card pad stack">
          <div className="sk" style={{ height: 18, width: '38%' }} />
          <div className="sk" style={{ height: 14, width: '70%' }} />
        </div>
      </div>
    )
  }

  if (!workspace) {
    return (
      <div data-testid="ringkas-error">
        <div className="topbar">
          <div>
            <h1>Laporan Ringkas</h1>
          </div>
        </div>
        <div className="card pad stack">
          <div className="banner danger" role="alert">
            <Icon name="alert-circle" />
            <div>{error ?? 'Halaman laporan ringkas belum bisa dimuat.'}</div>
          </div>
          <div>
            <button
              type="button"
              className="btn"
              onClick={() => {
                setLoading(true)
                refresh()
              }}
            >
              <Icon name="refresh-cw" />
              Coba lagi
            </button>
          </div>
        </div>
      </div>
    )
  }

  const viewWorkspace = applyOutboxToBudget(workspace, outbox)
  const queryItem = queryItemId ? viewWorkspace.items.find((item) => item.id === queryItemId) ?? null : null
  const effectiveMode: RingkasMode =
    mode !== 'auto'
      ? mode
      : queryItem?.mode === 'summary_pocket'
        ? 'summary_pocket'
        : 'summary_total'
  const period = viewWorkspace.period
  const closed = period?.status === 'closed'
  const noPeriod = !period

  return (
    <div data-testid="ringkas-page">
      <div className="topbar">
        <div>
          <h1>Laporan Ringkas</h1>
          <p className="topbar-sub">
            Laporkan total pemakaian kumulatif atau sisa dana kantong sesuai metode pos.
          </p>
        </div>
        <div className="topbar-acts">
          <SyncStatusChip timezone={viewWorkspace.household.timezone} testId="ringkas-online-chip" />
          <a className="btn ghost" href="/budget">
            <Icon name="sliders-horizontal" />
            Buka Budget
          </a>
        </div>
      </div>

      <div className="stack" style={{ marginBottom: 'var(--s4)' }}>
        <SyncStatusBanners timezone={viewWorkspace.household.timezone} showQueueLink={false} />
        <ConflictListPanel timezone={viewWorkspace.household.timezone} allowCustomEdit />
      </div>

      {outbox.length > 0 ? (
        <div className="card pad stack" data-testid="local-outbox-card" style={{ marginBottom: 'var(--s4)' }}>
          <div className="sec-head" style={{ marginBottom: 0 }}>
            <div>
              <h2>Antrean lokal di perangkat ({outbox.length})</h2>
              <small className="muted">
                Otomatis dikirim sekali saat tersambung kembali dengan ID operasi unik.
              </small>
            </div>
            <span className="badge warn">Menunggu sinkronisasi</span>
          </div>
          <div className="rows">
            {outbox.map((item) => (
              <div className="row" key={item.operationId} data-testid={`outbox-row-${item.operationId}`}>
                <div
                  className="thumb"
                  style={{
                    background: item.status === 'failed' ? 'var(--danger-soft)' : 'var(--warn-soft)',
                    color: item.status === 'failed' ? 'var(--danger)' : 'var(--warn)',
                  }}
                >
                  <Icon name={item.status === 'failed' ? 'alert-circle' : 'clock'} />
                </div>
                <div style={{ minWidth: 0 }}>
                  <b>{item.display.title}</b>
                  <small>
                    {item.display.subtitle} · Antre {formatDateTime(item.queuedAt, viewWorkspace.household.timezone)}
                    {item.status === 'failed' && item.lastErrorMessage ? ` · ${item.lastErrorMessage}` : ''}
                  </small>
                </div>
                <span className={`num${item.display.signedDelta < 0 ? ' neg' : ''}`}>
                  {item.display.signedDelta < 0
                    ? `-${formatRupiah(item.display.amount)}`
                    : formatRupiah(item.display.amount)}
                </span>
                <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                  <span className={item.status === 'failed' ? 'badge danger' : 'badge warn'}>
                    {item.status === 'failed' ? 'Perlu diperiksa' : 'Menunggu'}
                  </span>
                  <button
                    type="button"
                    className="btn ghost"
                    style={{ minHeight: 30, padding: '0 8px', fontSize: 12 }}
                    onClick={() => void discardOutboxItem(item.operationId)}
                    data-testid={`discard-outbox-${item.operationId}`}
                  >
                    Buang
                  </button>
                </div>
              </div>
            ))}
          </div>
        </div>
      ) : null}

      {closed ? (
        <div className="banner warn" data-testid="ringkas-closed-banner" style={{ marginBottom: 'var(--s4)' }}>
          <Icon name="lock" />
          <div>
            <b>{formatMonthLabel(workspace.month)} sudah ditutup · pelaporan dikunci.</b>
            <p className="muted" style={{ fontSize: 13 }}>
              Buka ulang bulan di halaman Budget untuk mengubah laporan ringkas pada periode ini.
            </p>
          </div>
          <div className="acts">
            <a className="btn" href="/budget">
              Buka Budget
            </a>
          </div>
        </div>
      ) : null}

      {noPeriod ? (
        <div className="banner info" data-testid="ringkas-no-period-banner" style={{ marginBottom: 'var(--s4)' }}>
          <Icon name="info" />
          <div>
            <b>Belum ada periode budget untuk bulan ini.</b>
            <p className="muted" style={{ fontSize: 13 }}>
              Untuk laporan ringkas, siapkan periode dan pos di halaman Budget terlebih dahulu.
            </p>
          </div>
          <div className="acts">
            <a className="btn primary" href="/budget">
              Buka Budget
            </a>
          </div>
        </div>
      ) : null}

      <div className="pills" style={{ marginBottom: 'var(--s4)' }} data-testid="ringkas-mode-pills">
        <button
          type="button"
          className="pill"
          aria-pressed={effectiveMode === 'summary_total'}
          data-testid="mode-summary_total"
          onClick={() => setMode('summary_total')}
        >
          <Icon name="sliders-horizontal" size="sm" />
          Ringkas: Total pemakaian
        </button>
        <button
          type="button"
          className="pill"
          aria-pressed={effectiveMode === 'summary_pocket'}
          data-testid="mode-summary_pocket"
          onClick={() => setMode('summary_pocket')}
        >
          <Icon name="wallet" size="sm" />
          Ringkas: Sisa kantong
        </button>
      </div>

      <div className="stack">
        {effectiveMode === 'summary_total' ? (
          <SummaryTotalForm
            workspace={viewWorkspace}
            initialItemId={queryItemId}
            closed={closed}
            isOnline={isOnline}
            onSaved={refresh}
          />
        ) : (
          <SummaryPocketForm
            workspace={viewWorkspace}
            initialItemId={queryItemId}
            closed={closed}
            isOnline={isOnline}
            onSaved={refresh}
          />
        )}
        <HistoryPanel key={`ringkas-history-${tick}-${snapshotsTick}`} compact onChanged={refresh} />
      </div>
    </div>
  )
}
