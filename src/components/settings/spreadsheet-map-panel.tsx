import { useNavigate } from '@tanstack/react-router'
import { useState } from 'react'
import { Icon } from '@/components/icon'
import { useToast } from '@/components/providers/toast-provider'

type RowMappingKind = 'expense' | 'deposit' | 'transfer' | 'ignore'

interface MappingRow {
  id: string
  label: string
  kind: RowMappingKind
}

const DEFAULT_ROWS: MappingRow[] = [
  { id: 'r1', label: 'Belanja dapur', kind: 'expense' },
  { id: 'r2', label: 'Tabungan rumah', kind: 'deposit' },
  { id: 'r3', label: 'Transfer antar rekening', kind: 'transfer' },
]

export function SpreadsheetMapPanel() {
  const navigate = useNavigate()
  const toast = useToast()
  const [rows, setRows] = useState<MappingRow[]>(DEFAULT_ROWS)
  const [newRowLabel, setNewRowLabel] = useState('')

  function setRowKind(id: string, kind: RowMappingKind) {
    setRows((current) => current.map((row) => (row.id === id ? { ...row, kind } : row)))
  }

  function handleAddRow() {
    const label = newRowLabel.trim()
    if (!label) return
    setRows((current) => [...current, { id: `r-${Date.now()}`, label, kind: 'expense' }])
    setNewRowLabel('')
  }

  function handleSaveMapping() {
    try {
      window.localStorage.setItem('azbudget:spreadsheet-map', JSON.stringify(rows))
    } catch {
      // Ignore storage failures.
    }
    toast.show('Pemetaan spreadsheet tersimpan', 'check')
    void navigate({ to: '/budget' })
  }

  return (
    <div className="col" data-testid="spreadsheet-map-panel">
      <p className="lead">
        Petakan baris spreadsheet lama satu per satu. Formula dan tata letak tidak diimpor otomatis.
      </p>

      {rows.map((row) => (
        <div className="card" key={row.id}>
          <span className="lbl">Baris “{row.label}”</span>
          <div className="chips">
            {(
              [
                ['expense', 'Pengeluaran'],
                ['deposit', 'Setoran'],
                ['transfer', 'Transfer'],
                ['ignore', 'Abaikan'],
              ] as const
            ).map(([kind, text]) => (
              <button
                key={kind}
                type="button"
                className={row.kind === kind ? 'chip on' : 'chip'}
                onClick={() => setRowKind(row.id, kind)}
              >
                {text}
              </button>
            ))}
          </div>
          {row.kind === 'transfer' ? (
            <p className="note">
              <Icon name="info" size="s" />
              <span>Baris transfer tidak diimpor otomatis sebagai belanja.</span>
            </p>
          ) : null}
        </div>
      ))}

      <div className="card">
        <div className="f">
          <label className="fl" htmlFor="peta-new-row">
            Tambah baris spreadsheet lain
          </label>
          <div style={{ display: 'flex', gap: 8 }}>
            <input
              id="peta-new-row"
              className="in"
              placeholder="Mis. Cicilan motor"
              value={newRowLabel}
              onChange={(event) => setNewRowLabel(event.target.value)}
            />
            <button type="button" className="btn sec2" onClick={handleAddRow}>
              Tambah
            </button>
          </div>
        </div>
      </div>

      <button type="button" className="btn" onClick={handleSaveMapping}>
        <Icon name="check" />
        Simpan pemetaan &amp; lanjut ke Budget
      </button>
    </div>
  )
}
