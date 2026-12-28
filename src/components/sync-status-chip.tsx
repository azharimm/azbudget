import { Link } from '@tanstack/react-router'
import { Icon } from '@/components/icon'
import { useSync } from '@/components/providers/sync-provider'
import { formatDateTime } from '@/lib/format-date'

export function SyncStatusChip({
  timezone = 'Asia/Jakarta',
  testId = 'sync-chip',
}: {
  timezone?: string
  testId?: string
}) {
  const { isOnline, syncStatus, outbox, conflicts, lastSyncedAt, syncNow } = useSync()

  const syncTimeText = lastSyncedAt ? formatDateTime(lastSyncedAt, timezone) : null

  if (syncStatus === 'conflict') {
    return (
      <span className="sync-chip warn" data-testid={testId}>
        <Icon name="git-compare" />
        Perlu ditinjau · {conflicts.length} konflik
      </span>
    )
  }

  if (syncStatus === 'syncing') {
    return (
      <span className="sync-chip info" data-testid={testId}>
        <Icon name="refresh-cw" />
        Menyinkronkan...
      </span>
    )
  }

  if (!isOnline || syncStatus === 'offline') {
    return (
      <span className="sync-chip warn" data-testid={testId}>
        <Icon name="wifi-off" />
        {outbox.length > 0
          ? `Offline · ${outbox.length} menunggu sinkron`
          : 'Offline · Cache lokal'}
      </span>
    )
  }

  if (syncStatus === 'error') {
    return (
      <button
        type="button"
        className="sync-chip danger"
        data-testid={testId}
        onClick={() => void syncNow()}
        style={{ cursor: 'pointer' }}
      >
        <Icon name="cloud-off" />
        Sinkron gagal · Draf aman
      </button>
    )
  }

  if (outbox.length > 0) {
    return (
      <button
        type="button"
        className="sync-chip warn"
        data-testid={testId}
        onClick={() => void syncNow()}
        style={{ cursor: 'pointer' }}
      >
        <Icon name="clock" />
        Menunggu sinkronisasi ({outbox.length})
      </button>
    )
  }

  return (
    <span className="sync-chip ok" data-testid={testId}>
      <Icon name="cloud" />
      {syncTimeText ? `Tersinkron · ${syncTimeText}` : 'Tersinkron'}
    </span>
  )
}

export function SyncStatusBanners({
  timezone = 'Asia/Jakarta',
  showQueueLink = true,
  provisionalCount = 0,
}: {
  timezone?: string
  showQueueLink?: boolean
  provisionalCount?: number
}) {
  const { isOnline, syncStatus, outbox, lastSyncedAt, lastError, syncNow } = useSync()
  const failedItems = outbox.filter((item) => item.status === 'failed')

  return (
    <>
      {!isOnline ? (
        <div className="banner warn" data-testid="offline-banner">
          <Icon name="wifi-off" />
          <div>
            <b>
              Mode offline — menampilkan data lokal
              {lastSyncedAt ? ` (sinkron terakhir ${formatDateTime(lastSyncedAt, timezone)})` : ''}
            </b>
            <p className="muted" style={{ fontSize: 13 }}>
              {outbox.length > 0
                ? `${outbox.length} mutasi tersimpan di perangkat ("Menunggu sinkronisasi"). Saldo sementara memuat draf lokal; perubahan dari pasangan mungkin belum masuk. Pencabutan akses dari perangkat lain baru diketahui saat tersambung kembali.`
                : 'Anda dapat membaca data tersimpan serta mencatat transaksi detail baru atau laporan ringkas baru. Perubahan pasangan mungkin belum masuk sampai perangkat tersambung kembali.'}
              {provisionalCount > 0 && outbox.length === 0 ? ` (${provisionalCount} draf sementara)` : ''}
            </p>
          </div>
          {showQueueLink && outbox.length > 0 ? (
            <div className="acts">
              <Link className="btn" to="/catat">
                Lihat antrean ({outbox.length})
              </Link>
            </div>
          ) : null}
        </div>
      ) : null}

      {isOnline && (syncStatus === 'error' || failedItems.length > 0 || lastError) ? (
        <div className="banner danger" role="alert" data-testid="sync-error-banner">
          <Icon name="cloud-off" />
          <div>
            <b>Sinkronisasi gagal — input Anda tetap aman di perangkat</b>
            <p className="muted" style={{ fontSize: 13 }}>
              {failedItems[0]?.lastErrorMessage ??
                lastError ??
                'Koneksi ke server gagal saat mengirim antrean. Coba ulang memakai ID operasi yang sama sehingga tidak menggandakan catatan.'}
            </p>
          </div>
          <div className="acts">
            <button
              type="button"
              className="btn primary"
              data-testid="sync-retry-button"
              onClick={() => void syncNow()}
            >
              <Icon name="refresh-cw" />
              Coba ulang aman
            </button>
          </div>
        </div>
      ) : null}
    </>
  )
}
