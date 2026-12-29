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
    <div className="col" data-testid="conflict-list">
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
  const [selectedChoice, setSelectedChoice] = useState<'server' | 'mine'>('server')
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
    <div className="col" data-testid={`conflict-card-${conflict.operationId}`}>
      <div className="ban w" role="status">
        <Icon name="git-compare" />
        <div className="grow">
          <b>Perlu ditinjau</b>
          <p>
            {conflict.itemName} diperbarui di dua perangkat dari revisi dasar v{conflict.baseRevision}.
          </p>
        </div>
      </div>

      <div
        className={selectedChoice === 'mine' ? 'choice sel' : 'choice'}
        role="radio"
        aria-checked={selectedChoice === 'mine'}
        tabIndex={0}
        onClick={() => setSelectedChoice('mine')}
        onKeyDown={(event) => {
          if (event.key === 'Enter' || event.key === ' ') {
            event.preventDefault()
            setSelectedChoice('mine')
          }
        }}
      >
        <span className="rad" />
        <div className="grow col" style={{ gap: 8 }}>
          <div className="hrow">
            <b>Perangkatmu</b>
            <span className="bdg">Di perangkatmu</span>
          </div>
          <div className="mid num">{formatRupiah(conflict.mineDisplay.amount)}</div>
          <p className="sm muted">
            {conflict.method === 'total' ? 'Total pemakaian' : 'Sisa dana kantong'} · kondisi{' '}
            {formatDateShort(conflict.minePayload.conditionDate)}
            <br />
            Diinput {formatDateTime(conflict.detectedAt, timezone)}
          </p>
          <button
            type="button"
            className="btn sec2 sm3"
            disabled={busy}
            data-testid="conflict-apply-mine"
            onClick={(event) => {
              event.stopPropagation()
              void handleApplyMine()
            }}
          >
            Pakai {formatRupiah(conflict.mineDisplay.amount)} sebagai v{conflict.serverRevision + 1}
          </button>
        </div>
      </div>

      <div
        className={selectedChoice === 'server' ? 'choice sel' : 'choice'}
        role="radio"
        aria-checked={selectedChoice === 'server'}
        tabIndex={0}
        onClick={() => setSelectedChoice('server')}
        onKeyDown={(event) => {
          if (event.key === 'Enter' || event.key === ' ') {
            event.preventDefault()
            setSelectedChoice('server')
          }
        }}
      >
        <span className="rad" />
        <div className="grow col" style={{ gap: 8 }}>
          <div className="hrow">
            <b>Server (v{conflict.serverRevision})</b>
            <span className="bdg i">Di server</span>
          </div>
          <div className="mid num">
            {serverAmount === null ? 'Belum ada laporan' : formatRupiah(serverAmount)}
          </div>
          <p className="sm muted">
            {conflict.serverReport?.conditionDate
              ? `Kondisi ${formatDateShort(conflict.serverReport.conditionDate)}`
              : 'Belum ada laporan aktif'}
            {conflict.serverReport?.computedRealization !== undefined
              ? ` · Realisasi ${formatRupiah(conflict.serverReport.computedRealization)}`
              : ''}
          </p>
          <button
            type="button"
            className="btn sm3"
            disabled={busy}
            data-testid="conflict-use-server"
            onClick={(event) => {
              event.stopPropagation()
              void handleKeepServer()
            }}
          >
            Pertahankan angka server
          </button>
        </div>
      </div>

      {allowCustomEdit ? (
        <div className="card">
          <div className="f">
            <label className="fl" htmlFor={`cf-custom-${conflict.operationId}`}>
              Isi angka perbaikan gabungan baru (Rp)
            </label>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              <input
                id={`cf-custom-${conflict.operationId}`}
                className="in num"
                style={{ flex: 1, minWidth: 160 }}
                inputMode="numeric"
                value={customValue}
                data-testid="conflict-custom-input"
                onChange={(event) => setCustomValue(event.target.value)}
              />
              <button
                type="button"
                className="btn sec2"
                disabled={busy}
                data-testid="conflict-save-custom"
                onClick={handleApplyCustom}
              >
                Simpan koreksi v{conflict.serverRevision + 1}
              </button>
            </div>
          </div>
        </div>
      ) : (
        <div className="hrow">
          <span className="sm muted">Perlu isi angka gabungan baru?</span>
          <Link className="btn sec2 sm3" to="/budget">
            Buka Budget
          </Link>
        </div>
      )}

      {error ? (
        <div className="ban r" role="alert" data-testid="conflict-error">
          <Icon name="alert-circle" />
          <div className="grow">{error}</div>
        </div>
      ) : null}

      <p className="note">
        <Icon name="info" size="s" />
        <span>Pilih salah satu atau isi angka yang benar. Tidak ada yang ditimpa otomatis.</span>
      </p>
    </div>
  )
}
