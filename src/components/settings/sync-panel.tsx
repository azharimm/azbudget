import { ConflictListPanel } from '@/components/conflict-cards'
import { Icon } from '@/components/icon'
import { useSync } from '@/components/providers/sync-provider'
import { formatDateTime } from '@/lib/format-date'
import type { OutboxRecord } from '@/lib/idb'
import { formatRupiah } from '@/shared/format'

function describeOutboxItem(item: OutboxRecord): { title: string; subtitle: string } {
  if (item.type === 'detail_event_create') {
    return {
      title: `${item.display.title} · ${formatRupiah(item.display.amount)}`,
      subtitle: `${item.display.subtitle} · ${item.display.occurredOn}`,
    }
  }
  return {
    title: `${item.display.budgetItemName ?? item.display.title} · ${formatRupiah(item.display.amount)}`,
    subtitle: `Draft laporan ringkas · ${item.display.conditionDate ?? item.display.occurredOn}`,
  }
}

export function SyncPanel({ timezone = 'Asia/Jakarta' }: { timezone?: string }) {
  const {
    isOnline,
    syncStatus,
    outbox,
    conflicts,
    lastSyncedAt,
    lastError,
    syncNow,
    discardOutboxItem,
  } = useSync()

  const failedItems = outbox.filter((item) => item.status === 'failed')

  const statusMeta = (() => {
    if (syncStatus === 'conflict' || conflicts.length > 0) {
      return {
        tile: 'tile w',
        icon: 'git-compare',
        title: 'Perlu ditinjau',
        subtitle: `${conflicts.length} konflik menunggu keputusanmu.`,
      }
    }
    if (syncStatus === 'syncing') {
      return {
        tile: 'tile i',
        icon: 'refresh-cw',
        title: 'Menyinkronkan...',
        subtitle: 'Mengirim dan mengambil pembaruan terbaru.',
      }
    }
    if (!isOnline || syncStatus === 'offline') {
      return {
        tile: 'tile w',
        icon: 'wifi-off',
        title: 'Menunggu koneksi',
        subtitle:
          outbox.length > 0
            ? `${outbox.length} perubahan dikirim otomatis saat online.`
            : 'Mode offline aktif, data lokal tetap bisa dibaca.',
      }
    }
    if (syncStatus === 'error' || failedItems.length > 0 || lastError) {
      return {
        tile: 'tile r',
        icon: 'cloud-off',
        title: 'Sinkronisasi gagal',
        subtitle: failedItems[0]?.lastErrorMessage ?? lastError ?? 'Draf lokal tetap aman di perangkat.',
      }
    }
    if (outbox.length > 0) {
      return {
        tile: 'tile w',
        icon: 'clock',
        title: `Menunggu sinkronisasi (${outbox.length})`,
        subtitle: 'Siap dikirim ke server.',
      }
    }
    return {
      tile: 'tile g',
      icon: 'cloud-check',
      title: 'Tersinkron',
      subtitle: lastSyncedAt
        ? `Terakhir ${formatDateTime(lastSyncedAt, timezone)}`
        : 'Semua catatan sudah tersinkron.',
    }
  })()

  return (
    <div className="col" data-testid="sync-panel">
      <div className="card">
        <div className="hrow start">
          <span className={statusMeta.tile}>
            <Icon name={statusMeta.icon} />
          </span>
          <div className="grow">
            <h2>{statusMeta.title}</h2>
            <p className="sm muted">{statusMeta.subtitle}</p>
          </div>
        </div>
      </div>

      {!isOnline ? (
        <div className="ban n" role="status">
          <Icon name="wifi-off" />
          <div className="grow">
            <b>Menunggu koneksi</b>
            <p>Perubahan dikirim otomatis saat online.</p>
          </div>
        </div>
      ) : null}

      {conflicts.length > 0 ? (
        <>
          <div className="sec">
            <h2>Konflik perlu ditinjau</h2>
          </div>
          <ConflictListPanel timezone={timezone} allowCustomEdit />
        </>
      ) : null}

      <div className="sec">
        <h2>Antrean perubahan lokal</h2>
        <span className="xs muted">{outbox.length} item</span>
      </div>

      {outbox.length === 0 ? (
        <div className="card" data-testid="sync-queue-empty">
          <div className="hrow start">
            <span className="tile g">
              <Icon name="check" />
            </span>
            <div className="grow">
              <div className="rt">Tidak ada antrean tertunda</div>
              <div className="rs">Semua catatan di perangkat ini sudah tersinkron ke server.</div>
            </div>
          </div>
        </div>
      ) : (
        <div className="card flush" data-testid="sync-queue-list">
          {outbox.map((item) => {
            const desc = describeOutboxItem(item)
            const isFailed = item.status === 'failed'
            return (
              <div className="row" key={item.operationId} data-testid={`outbox-row-${item.operationId}`}>
                <span className={isFailed ? 'tile r' : 'tile'}>
                  <Icon name={item.type === 'detail_event_create' ? 'receipt' : 'pencil'} />
                </span>
                <div className="grow">
                  <div className="rt">{desc.title}</div>
                  <div className="rs">
                    {desc.subtitle}
                    <div style={{ marginTop: 6 }}>
                      {isFailed ? (
                        <span className="bdg r">
                          <Icon name="alert-circle" size="xs" />
                          Gagal · {item.lastErrorMessage ?? 'Coba ulang'}
                        </span>
                      ) : (
                        <span className="bdg i">
                          <Icon name="clock" size="xs" />
                          Menunggu sinkronisasi
                        </span>
                      )}
                    </div>
                  </div>
                </div>
                <div className="rr">
                  <button
                    type="button"
                    className="btn ghost sm3"
                    onClick={() => void discardOutboxItem(item.operationId)}
                    aria-label={`Hapus antrean ${desc.title}`}
                  >
                    <Icon name="trash-2" size="s" />
                  </button>
                </div>
              </div>
            )
          })}
        </div>
      )}

      <p className="note">
        <Icon name="info" size="s" />
        <span>AzBudget menyinkronkan saat dibuka dan setelah menyimpan.</span>
      </p>
      <p className="note">
        <Icon name="info" size="s" />
        <span>Penyimpanan di perangkat bisa dibersihkan browser, jadi bukan pengganti cadangan.</span>
      </p>

      <div className="acts" style={{ display: 'flex', gap: 10 }}>
        <button
          type="button"
          className="btn sec2"
          style={{ flex: 1 }}
          disabled={!isOnline || syncStatus === 'syncing'}
          data-testid="sync-now-button"
          onClick={() => void syncNow()}
        >
          <Icon name="refresh-cw" />
          {syncStatus === 'syncing' ? 'Menyinkronkan...' : 'Sinkronkan sekarang'}
        </button>
      </div>
    </div>
  )
}
