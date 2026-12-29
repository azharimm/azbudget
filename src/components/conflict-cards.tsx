import { Link } from '@tanstack/react-router'
import { useState } from 'react'
import { Icon } from '@/components/icon'
import { useSync } from '@/components/providers/sync-provider'
import { useToast } from '@/components/providers/toast-provider'
import { formatDateShort, formatDateTime } from '@/lib/format-date'
import type { ConflictRecord } from '@/lib/idb'
import { formatRupiah, parseRupiah } from '@/shared/format'

export function ConflictListPanel({
  timezone = 'Asia/Jakarta',
  itemIdFilter,
  allowCustomEdit = false,
}: {
  timezone?: string
  itemIdFilter?: string
  allowCustomEdit?: boolean
}) {
  const { conflicts, resolveConflictKeepServer, resolveConflictApplyMine } = useSync()
  const visible = itemIdFilter
    ? conflicts.filter((conflict) => conflict.itemId === itemIdFilter)
    : conflicts

  if (visible.length === 0) return null

  return (
    <div className="stack" data-testid="conflict-list">
      {visible.map((conflict) => (
        <ConflictCard
          key={conflict.operationId}
          conflict={conflict}
          timezone={timezone}
          allowCustomEdit={allowCustomEdit}
          onKeepServer={resolveConflictKeepServer}
          onApplyMine={resolveConflictApplyMine}
        />
      ))}
    </div>
  )
}

function ConflictCard({
  conflict,
  timezone,
  allowCustomEdit,
  onKeepServer,
  onApplyMine,
}: {
  conflict: ConflictRecord
  timezone: string
  allowCustomEdit: boolean
  onKeepServer: (operationId: string) => Promise<void>
  onApplyMine: (
    operationId: string,
    override?: { amount?: number; conditionDate?: string },
  ) => Promise<{ ok: boolean; error?: string }>
}) {
  const { show } = useToast()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [customValue, setCustomValue] = useState(String(conflict.mineDisplay.amount))

  const serverAmount =
    conflict.method === 'total'
      ? (conflict.serverReport?.reportedTotal ?? null)
      : (conflict.serverReport?.reportedRemaining ?? null)

  async function handleKeepServer() {
    setBusy(true)
    setError(null)
    try {
      await onKeepServer(conflict.operationId)
      show('Menggunakan data server terbaru', 'check')
    } finally {
      setBusy(false)
    }
  }

  async function handleApplyMine(overrideAmount?: number) {
    setBusy(true)
    setError(null)
    try {
      const res = await onApplyMine(
        conflict.operationId,
        overrideAmount !== undefined ? { amount: overrideAmount } : undefined,
      )
      if (!res.ok) {
        setError(res.error ?? 'Gagal menyimpan penyelesaian konflik.')
      } else {
        show('Pembaruan disimpan sebagai revisi baru', 'circle-check')
      }
    } finally {
      setBusy(false)
    }
  }

  function handleApplyCustom() {
    const parsed = parseRupiah(customValue)
    if (parsed === null || parsed < 0) {
      setError('Masukkan nominal Rupiah bulat minimal 0.')
      return
    }
    void handleApplyMine(parsed)
  }

  return (
    <div
      className="card pad stack"
      data-testid={`conflict-card-${conflict.operationId}`}
      style={{ borderColor: 'color-mix(in srgb, var(--warn) 50%, var(--line))' }}
    >
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 10,
          flexWrap: 'wrap',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
          <span className="badge warn">
            <Icon name="git-compare" size="sm" />
            Konflik dua perangkat
          </span>
          <b>
            {conflict.itemName} — Pembaruan ringkas dari revisi dasar v{conflict.baseRevision}
          </b>
        </div>
        <small className="muted">Tidak ada penimpaan diam-diam.</small>
      </div>

      <div className="compare">
        <div className="compare-box mine">
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <b>Perangkat Anda (Menunggu)</b>
            <span className="badge accent">Menunggu</span>
          </div>
          <div className="num" style={{ fontSize: 22, fontWeight: 800 }}>
            {formatRupiah(conflict.mineDisplay.amount)}
          </div>
          <small className="muted">
            {conflict.method === 'total' ? 'Total pemakaian kumulatif' : 'Sisa dana kantong'} · Kondisi{' '}
            {formatDateShort(conflict.minePayload.conditionDate)} · Antre{' '}
            {formatDateTime(conflict.detectedAt, timezone)}
          </small>
          <button
            type="button"
            className="btn"
            disabled={busy}
            data-testid="conflict-apply-mine"
            onClick={() => void handleApplyMine()}
          >
            Pakai {formatRupiah(conflict.mineDisplay.amount)} sebagai v{conflict.serverRevision + 1}
          </button>
        </div>

        <div className="compare-box theirs">
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <b>Server (Tersimpan v{conflict.serverRevision})</b>
            <span className="badge ok">Di server v{conflict.serverRevision}</span>
          </div>
          <div className="num" style={{ fontSize: 22, fontWeight: 800 }}>
            {serverAmount === null ? 'Belum ada laporan' : formatRupiah(serverAmount)}
          </div>
          <small className="muted">
            {conflict.serverReport?.conditionDate
              ? `Kondisi ${formatDateShort(conflict.serverReport.conditionDate)}`
              : 'Belum ada laporan aktif'}
            {conflict.serverReport?.computedRealization !== undefined
              ? ` · Realisasi ${formatRupiah(conflict.serverReport.computedRealization)}`
              : ''}
          </small>
          <button
            type="button"
            className="btn primary"
            disabled={busy}
            data-testid="conflict-use-server"
            onClick={() => void handleKeepServer()}
          >
            Pertahankan angka server
          </button>
        </div>
      </div>

      {allowCustomEdit ? (
        <div className="field">
          <label htmlFor={`cf-custom-${conflict.operationId}`}>
            Atau masukkan angka koreksi gabungan baru (Rp)
          </label>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            <input
              id={`cf-custom-${conflict.operationId}`}
              className="input mono"
              style={{ flex: 1, minWidth: 180 }}
              inputMode="numeric"
              value={customValue}
              data-testid="conflict-custom-input"
              onChange={(event) => setCustomValue(event.target.value)}
            />
            <button
              type="button"
              className="btn"
              disabled={busy}
              data-testid="conflict-save-custom"
              onClick={handleApplyCustom}
            >
              Simpan koreksi v{conflict.serverRevision + 1}
            </button>
          </div>
        </div>
      ) : (
        <div
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            gap: 8,
            flexWrap: 'wrap',
          }}
        >
          <small className="muted">Perlu angka gabungan baru? Buka halaman Laporan Ringkas.</small>
          <Link className="btn" to="/ringkas">
            Selesaikan di Laporan Ringkas
          </Link>
        </div>
      )}

      {error ? (
        <div className="banner danger" role="alert" data-testid="conflict-error">
          <Icon name="alert-circle" />
          <div>{error}</div>
        </div>
      ) : null}
    </div>
  )
}
