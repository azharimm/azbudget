import { Link } from '@tanstack/react-router'
import { useCallback, useEffect, useState } from 'react'
import { Icon } from '@/components/icon'
import { BottomSheet } from '@/components/ui/bottom-sheet'
import { apiFetch, errorMessage } from '@/lib/api'
import { formatDateTime } from '@/lib/format-date'
import type { AuditEventView, AuditResponse } from '@/shared/phase5'

interface AuditTrailPanelProps {
  title?: string
  initialEntityType?: string | null
  initialEntityId?: string | null
}

export function AuditTrailPanel({
  title = 'Riwayat perubahan',
  initialEntityType = null,
  initialEntityId = null,
}: AuditTrailPanelProps) {
  const [entityType, setEntityType] = useState(initialEntityType ?? '')
  const [entityId, setEntityId] = useState(initialEntityId ?? '')
  const [actorUserId, setActorUserId] = useState('')
  const [search, setSearch] = useState('')
  const [data, setData] = useState<AuditResponse | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [tick, setTick] = useState(0)

  const refresh = useCallback(() => setTick((value) => value + 1), [])

  useEffect(() => {
    let active = true
    const params = new URLSearchParams()
    if (entityType) params.set('entityType', entityType)
    if (entityId) params.set('entityId', entityId)
    if (actorUserId) params.set('actorUserId', actorUserId)
    if (search.trim()) params.set('search', search.trim())
    params.set('limit', '120')

    apiFetch<AuditResponse>(`/api/audit?${params.toString()}`)
      .then((response) => {
        if (!active) return
        setData(response)
        setError(null)
        setLoading(false)
      })
      .catch((err: unknown) => {
        if (!active) return
        setError(errorMessage(err))
        setLoading(false)
      })

    return () => {
      active = false
    }
  }, [entityType, entityId, actorUserId, search, tick])

  function resetFilters() {
    setEntityType('')
    setEntityId('')
    setActorUserId('')
    setSearch('')
  }

  const events = data?.events ?? []

  return (
    <section className="col" data-testid="audit-panel">
      <div className="card">
        <div className="hrow">
          <div className="grow">
            <h2>{title}</h2>
            <p className="xs muted">
              {data ? `${data.total} catatan perubahan` : 'Memuat jejak perubahan...'} · Riwayat mencatat siapa
              yang membuat atau mengubah data.
            </p>
          </div>
          <button type="button" className="btn ghost sm3" onClick={resetFilters} data-testid="audit-reset">
            <Icon name="refresh-cw" size="s" />
            Reset
          </button>
        </div>

        <div className="f">
          <label className="fl" htmlFor="audit-search">
            Cari perubahan
          </label>
          <input
            id="audit-search"
            className="in"
            placeholder="Cari nama pos, tindakan, alasan, atau nilai..."
            value={search}
            data-testid="audit-search"
            onChange={(event) => setSearch(event.target.value)}
          />
        </div>

        <div className="grid2">
          <div className="f">
            <label className="fl" htmlFor="audit-entity-type">
              Jenis entitas
            </label>
            <select
              id="audit-entity-type"
              className="in"
              value={entityType}
              data-testid="audit-entity-type"
              onChange={(event) => {
                setEntityType(event.target.value)
                if (entityId) setEntityId('')
              }}
            >
              <option value="">Semua entitas</option>
              {(data?.entityTypes ?? []).map((entry) => (
                <option key={entry.value} value={entry.value}>
                  {entry.label}
                </option>
              ))}
            </select>
          </div>
          <div className="f">
            <label className="fl" htmlFor="audit-actor">
              Anggota
            </label>
            <select
              id="audit-actor"
              className="in"
              value={actorUserId}
              data-testid="audit-actor"
              onChange={(event) => setActorUserId(event.target.value)}
            >
              <option value="">Semua anggota</option>
              {(data?.members ?? []).map((member) => (
                <option key={member.userId} value={member.userId}>
                  {member.name}
                </option>
              ))}
            </select>
          </div>
        </div>

        {entityId ? (
          <div className="hrow">
            <span className="bdg i">Entitas terpilih</span>
            <button type="button" className="btn ghost sm3" onClick={() => setEntityId('')}>
              Tampilkan semua
            </button>
          </div>
        ) : null}
      </div>

      {error ? (
        <div className="ban r" role="alert">
          <Icon name="alert-circle" />
          <div className="grow">
            <b>Gagal memuat riwayat</b>
            <p>{error}</p>
            <div style={{ marginTop: 8 }}>
              <button type="button" className="btn sm3" onClick={refresh}>
                <Icon name="refresh-cw" size="s" />
                Coba lagi
              </button>
            </div>
          </div>
        </div>
      ) : null}

      {loading && !data ? (
        <div className="card">
          <div className="sk" style={{ height: 52 }} />
          <div className="sk" style={{ height: 52 }} />
          <p className="sm muted">Memuat riwayat perubahan...</p>
        </div>
      ) : events.length === 0 ? (
        <div className="card" data-testid="audit-empty">
          <p className="sm muted">Belum ada catatan perubahan yang cocok dengan filter ini.</p>
        </div>
      ) : (
        <div className="card flush" data-testid="audit-rows">
          {events.map((entry) => (
            <AuditEventCard key={entry.id} entry={entry} />
          ))}
        </div>
      )}
    </section>
  )
}

export function EntityAuditModal({
  entityType,
  entityId,
  title,
  onClose,
}: {
  entityType: string
  entityId: string
  title: string
  onClose: () => void
}) {
  const [data, setData] = useState<AuditResponse | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let active = true
    const params = new URLSearchParams({ entityType, entityId, limit: '100' })
    apiFetch<AuditResponse>(`/api/audit?${params.toString()}`)
      .then((response) => {
        if (!active) return
        setData(response)
        setError(null)
        setLoading(false)
      })
      .catch((err: unknown) => {
        if (!active) return
        setError(errorMessage(err))
        setLoading(false)
      })
    return () => {
      active = false
    }
  }, [entityType, entityId])

  const events = data?.events ?? []

  return (
    <BottomSheet
      open
      onClose={onClose}
      title={`Jejak perubahan · ${title}`}
      testId="entity-audit-modal"
      actions={
        <>
          <Link
            className="btn sec2"
            to="/riwayat"
            search={{ tab: 'audit', entityType, entityId }}
            onClick={onClose}
          >
            <Icon name="history" />
            Buka di Riwayat
          </Link>
          <button type="button" className="btn" onClick={onClose} data-testid="entity-audit-close">
            Tutup
          </button>
        </>
      }
    >
      <div className="col" style={{ gap: 10 }}>
        <p className="xs muted">Menampilkan siapa mengubah, kapan, nilai sebelum/sesudah, dan alasan.</p>
        {loading ? (
          <>
            <div className="sk" style={{ height: 48 }} />
            <div className="sk" style={{ height: 48 }} />
          </>
        ) : error ? (
          <div className="ban r" role="alert">
            <Icon name="alert-circle" />
            <div className="grow">{error}</div>
          </div>
        ) : events.length === 0 ? (
          <p className="sm muted" data-testid="entity-audit-empty">
            Belum ada jejak perubahan untuk entitas ini.
          </p>
        ) : (
          <div className="card flush">
            {events.map((entry) => (
              <AuditEventCard key={entry.id} entry={entry} />
            ))}
          </div>
        )}
      </div>
    </BottomSheet>
  )
}

function AuditEventCard({ entry }: { entry: AuditEventView }) {
  return (
    <div
      className="row"
      style={{ alignItems: 'flex-start' }}
      data-testid="audit-row"
      data-audit-action={entry.action}
      data-entity-type={entry.entityType}
      data-entity-id={entry.entityId}
    >
      <span className="tile i">
        <Icon name="history" />
      </span>
      <div className="grow col" style={{ gap: 6 }}>
        <div className="hrow">
          <div className="rt">
            {entry.actionLabel}
            {entry.entityLabel ? ` · ${entry.entityLabel}` : ''}
          </div>
          <span className="bdg">{entry.entityTypeLabel}</span>
        </div>
        <div className="rs">
          {entry.actorName} · {formatDateTime(entry.createdAt)}
        </div>
        {entry.reason ? (
          <p className="xs muted">Alasan: {entry.reason}</p>
        ) : null}
        {entry.changes.length > 0 ? (
          <div className="kvs">
            {entry.changes.map((change) => (
              <div className="kv" key={`${entry.id}-${change.field}`}>
                <span className="k">{change.label}</span>
                <span className="v t">
                  {change.before !== null && change.after !== null
                    ? `${change.before} → ${change.after}`
                    : change.after !== null
                      ? change.after
                      : `${change.before ?? '—'} (dihapus)`}
                </span>
              </div>
            ))}
          </div>
        ) : null}
      </div>
    </div>
  )
}
