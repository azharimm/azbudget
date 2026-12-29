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
      <Link
        className="bdg w"
        to="/pengaturan"
        search={{ section: 'sinkron' }}
        data-testid={testId}
      >
        <Icon name="git-compare" size="xs" />
        Perlu ditinjau · {conflicts.length} konflik
      </Link>
    )
  }

  if (syncStatus === 'syncing') {
    return (
      <span className="bdg i" data-testid={testId}>
        <Icon name="refresh-cw" size="xs" />
        Menyinkronkan...
      </span>
    )
  }

  if (!isOnline || syncStatus === 'offline') {
    return (
      <Link
        className="bdg w"
        to="/pengaturan"
        search={{ section: 'sinkron' }}
        data-testid={testId}
      >
        <Icon name="wifi-off" size="xs" />
        {outbox.length > 0
          ? `Offline · ${outbox.length} menunggu`
          : 'Offline · Cache lokal'}
      </Link>
    )
  }

  if (syncStatus === 'error') {
    return (
      <button
        type="button"
        className="bdg r"
        data-testid={testId}
        onClick={() => void syncNow()}
        style={{ cursor: 'pointer', border: 0 }}
      >
        <Icon name="cloud-off" size="xs" />
        Sinkron gagal · Draf aman
      </button>
    )
  }

  if (outbox.length > 0) {
    return (
      <button
        type="button"
        className="bdg w"
        data-testid={testId}
        onClick={() => void syncNow()}
        style={{ cursor: 'pointer', border: 0 }}
      >
        <Icon name="clock" size="xs" />
        Menunggu sinkron ({outbox.length})
      </button>
    )
  }

  return (
    <span className="bdg g" data-testid={testId}>
      <Icon name="cloud" size="xs" />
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
        <div className="ban n" role="status" data-testid="offline-banner">
          <Icon name="wifi-off" />
          <div className="grow">
            <b>
              Mode offline — menampilkan data lokal
              {lastSyncedAt ? ` (sinkron terakhir ${formatDateTime(lastSyncedAt, timezone)})` : ''}
            </b>
            <p>
              {outbox.length > 0
                ? `${outbox.length} perubahan menunggu koneksi di perangkat. Saldo sementara memuat draf lokal.`
                : 'Anda dapat membaca data tersimpan serta mencatat transaksi detail atau laporan ringkas.'}
              {provisionalCount > 0 && outbox.length === 0 ? ` (${provisionalCount} draf sementara)` : ''}
            </p>
            {showQueueLink && outbox.length > 0 ? (
              <div style={{ marginTop: 8 }}>
                <Link className="btn sec2 sm3" to="/pengaturan" search={{ section: 'sinkron' }}>
                  Lihat antrean ({outbox.length})
                </Link>
              </div>
            ) : null}
          </div>
        </div>
      ) : null}

      {isOnline && (syncStatus === 'error' || failedItems.length > 0 || lastError) ? (
        <div className="ban r" role="alert" data-testid="sync-error-banner">
          <Icon name="cloud-off" />
          <div className="grow">
            <b>Sinkronisasi gagal — draf tetap aman di perangkat</b>
            <p>
              {failedItems[0]?.lastErrorMessage ??
                lastError ??
                'Koneksi ke server gagal saat mengirim antrean. Coba ulang dengan aman tanpa menggandakan catatan.'}
            </p>
            <div style={{ marginTop: 8 }}>
              <button
                type="button"
                className="btn sm3"
                data-testid="sync-retry-button"
                onClick={() => void syncNow()}
              >
                <Icon name="refresh-cw" size="s" />
                Coba ulang aman
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </>
  )
}
