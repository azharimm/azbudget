import { useCallback, useEffect, useState } from 'react'
import { Icon } from '@/components/icon'
import { Modal } from '@/components/ui/modal'
import { apiFetch, errorMessage } from '@/lib/api'
import { formatDateTime } from '@/lib/format-date'
import type { AuditEventView, AuditResponse } from '@/shared/phase5'

interface AuditTrailPanelProps {
  title?: string
  initialEntityType?: string | null
  initialEntityId?: string | null
}

export function AuditTrailPanel({
  title = 'Riwayat perubahan (Audit)',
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
    <section className="card pad stack" data-testid="audit-panel">
      <div className="sec-head" style={{ marginBottom: 0 }}>
        <div>
          <h2>{title}</h2>
          <small className="muted">
            {data ? `${data.total} catatan perubahan` : 'Memuat jejak perubahan...'} · Menampilkan siapa,
            kapan, nilai sebelum/sesudah, dan alasan tanpa skor anggota.
          </small>
        </div>
        <button type="button" className="btn ghost" onClick={resetFilters} data-testid="audit-reset">
          <Icon name="refresh-cw" />
          Reset filter
        </button>
      </div>

      <div className="form-grid">
        <div className="field">
          <label htmlFor="audit-search">Cari perubahan</label>
          <input
            id="audit-search"
            className="input"
            placeholder="Cari nama pos, tindakan, alasan, atau nilai..."
            value={search}
            data-testid="audit-search"
            onChange={(event) => setSearch(event.target.value)}
          />
        </div>
        <div className="field">
          <label htmlFor="audit-entity-type">Jenis entitas</label>
          <select
            id="audit-entity-type"
            className="input"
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
        <div className="field">
          <label htmlFor="audit-actor">Anggota yang mengubah</label>
          <select
            id="audit-actor"
            className="input"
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
        {entityId ? (
          <div className="field">
            <label>Filter entitas spesifik</label>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, minHeight: 44 }}>
              <span className="badge accent">Entitas terpilih</span>
              <button
                type="button"
                className="btn ghost"
                style={{ minHeight: 32, padding: '0 10px' }}
                onClick={() => setEntityId('')}
              >
                Tampilkan semua
              </button>
            </div>
          </div>
        ) : null}
      </div>

      {error ? (
        <div className="banner danger" role="alert">
          <Icon name="alert-circle" />
          <div>{error}</div>
          <div className="acts">
            <button type="button" className="btn" onClick={refresh}>
              <Icon name="refresh-cw" />
              Coba lagi
            </button>
          </div>
        </div>
      ) : null}

      {loading && !data ? (
        <div className="stack-sm">
          <div className="sk" style={{ height: 56 }} />
          <div className="sk" style={{ height: 56 }} />
          <p className="muted">Memuat riwayat perubahan...</p>
        </div>
      ) : events.length === 0 ? (
        <p className="muted" data-testid="audit-empty">
          Belum ada catatan perubahan yang cocok dengan filter ini.
        </p>
      ) : (
        <div className="stack-sm" data-testid="audit-rows">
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
    <Modal
      open
      onClose={onClose}
      title={`Jejak perubahan · ${title}`}
      actions={
        <>
          <a
            className="btn ghost"
            href={`/riwayat?tab=audit&entityType=${encodeURIComponent(entityType)}&entityId=${encodeURIComponent(entityId)}`}
          >
            <Icon name="history" />
            Buka di Riwayat
          </a>
          <button type="button" className="btn primary" onClick={onClose} data-testid="entity-audit-close">
            Tutup
          </button>
        </>
      }
    >
      <div className="stack-sm" data-testid="entity-audit-modal" style={{ maxHeight: '60vh', overflowY: 'auto' }}>
        <small className="muted">
          Menampilkan siapa mengubah, kapan, nilai sebelum/sesudah, dan alasan.
        </small>
        {loading ? (
          <div className="stack-sm">
            <div className="sk" style={{ height: 48 }} />
            <div className="sk" style={{ height: 48 }} />
          </div>
        ) : error ? (
          <div className="banner danger" role="alert">
            <Icon name="alert-circle" />
            <div>{error}</div>
          </div>
        ) : events.length === 0 ? (
          <p className="muted" data-testid="entity-audit-empty">
            Belum ada jejak perubahan untuk entitas ini.
          </p>
        ) : (
          events.map((entry) => <AuditEventCard key={entry.id} entry={entry} />)
        )}
      </div>
    </Modal>
  )
}

function AuditEventCard({ entry }: { entry: AuditEventView }) {
  return (
    <article
      className="bcard"
      style={{ padding: 'var(--s3) var(--s4)', gap: 'var(--s2)' }}
      data-testid="audit-row"
      data-audit-action={entry.action}
      data-entity-type={entry.entityType}
      data-entity-id={entry.entityId}
    >
      <div className="bcard-top">
        <div className="bcard-title">
          <b>
            {entry.actionLabel}
            {entry.entityLabel ? ` · ${entry.entityLabel}` : ''}
          </b>
          <small className="muted">
            {entry.entityTypeLabel} · Oleh <b>{entry.actorName}</b> · {formatDateTime(entry.createdAt)}
          </small>
        </div>
        <span className="badge">{entry.entityTypeLabel}</span>
      </div>

      {entry.reason ? (
        <div className="banner info" style={{ padding: '8px 12px' }}>
          <Icon name="info" size="sm" />
          <small>
            <b>Alasan / catatan:</b> {entry.reason}
          </small>
        </div>
      ) : null}

      {entry.changes.length > 0 ? (
        <div className="bcard-nums" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(170px, 1fr))' }}>
          {entry.changes.map((change) => (
            <div key={`${entry.id}-${change.field}`}>
              <small>{change.label}</small>
              {change.before !== null && change.after !== null ? (
                <strong>
                  <span className="muted">{change.before}</span> → {change.after}
                </strong>
              ) : change.after !== null ? (
                <strong>{change.after}</strong>
              ) : (
                <strong className="muted">{change.before ?? '—'} (dihapus)</strong>
              )}
            </div>
          ))}
        </div>
      ) : null}
    </article>
  )
}
