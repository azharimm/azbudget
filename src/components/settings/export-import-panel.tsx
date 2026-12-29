import { useRef, type ChangeEvent } from 'react'
import { Icon } from '@/components/icon'
import type { HouseholdEmptyStatus, ImportPreviewResponse } from '@/shared/phase6'

export function ExportPanel({
  isOnline,
  exporting,
  exportError,
  onExport,
}: {
  isOnline: boolean
  exporting: 'json' | 'csv-tx' | 'csv-budget' | null
  exportError: string | null
  onExport: (kind: 'json' | 'csv-tx' | 'csv-budget') => Promise<void>
}) {
  return (
    <div className="col" data-testid="export-panel">
      <div className="ban w" role="status">
        <Icon name="shield-check" />
        <div className="grow">
          <b>File berisi informasi keluarga</b>
          <p>Simpan dan bagikan dengan hati-hati. Token sesi dan rahasia aplikasi tidak ikut diekspor.</p>
        </div>
      </div>

      {!isOnline ? (
        <div className="ban n" role="status">
          <Icon name="wifi-off" />
          <div className="grow">
            <b>Butuh koneksi internet</b>
            <p>Ekspor cadangan penuh dan CSV mengambil data lengkap dari server.</p>
          </div>
        </div>
      ) : null}

      {exportError ? (
        <div className="ban r" role="alert">
          <Icon name="alert-circle" />
          <div className="grow">{exportError}</div>
        </div>
      ) : null}

      <div className="sec">
        <h2>Cadangan penuh</h2>
      </div>
      <div className="card">
        <div className="hrow">
          <h2>Cadangan JSON berversi</h2>
          <span className="bdg g">
            <Icon name="check" size="xs" />
            Bisa dipulihkan
          </span>
        </div>
        <p className="sm muted">
          Periode, transaksi, laporan, tujuan, aset, keterkaitan, dan riwayat.
        </p>
        <button
          type="button"
          className="btn"
          disabled={!isOnline || exporting !== null}
          data-testid="export-json-button"
          onClick={() => void onExport('json')}
        >
          <Icon name="file-json" />
          {exporting === 'json' ? 'Mengunduh...' : 'Unduh cadangan JSON'}
        </button>
      </div>

      <div className="sec">
        <h2>Untuk spreadsheet</h2>
      </div>
      <div className="card">
        <div className="hrow">
          <h2>Ekspor CSV</h2>
          <span className="bdg w">
            <Icon name="triangle-alert" size="xs" />
            Bukan cadangan
          </span>
        </div>
        <p className="sm muted">CSV tidak bisa dipakai untuk memulihkan data secara penuh.</p>
        <div className="btns" style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
          <button
            type="button"
            className="btn sec2 sm3"
            disabled={!isOnline || exporting !== null}
            data-testid="export-csv-budget"
            onClick={() => void onExport('csv-budget')}
          >
            <Icon name="file-spreadsheet" size="s" />
            {exporting === 'csv-budget' ? 'Mengunduh...' : 'Budget CSV'}
          </button>
          <button
            type="button"
            className="btn sec2 sm3"
            disabled={!isOnline || exporting !== null}
            data-testid="export-csv-transactions"
            onClick={() => void onExport('csv-tx')}
          >
            <Icon name="file-spreadsheet" size="s" />
            {exporting === 'csv-tx' ? 'Mengunduh...' : 'Transaksi CSV'}
          </button>
        </div>
      </div>
    </div>
  )
}

export function ImportPanel({
  isOnline,
  emptyStatus,
  importPreview,
  memberMapping,
  currentUserId,
  importBusy,
  importError,
  importSuccess,
  onFileSelected,
  onChangeMapping,
  onCancelPreview,
  onCommit,
}: {
  isOnline: boolean
  emptyStatus: HouseholdEmptyStatus | null
  importPreview: ImportPreviewResponse | null
  memberMapping: Record<string, string>
  currentUserId: string
  importBusy: 'preview' | 'commit' | null
  importError: string | null
  importSuccess: string | null
  onFileSelected: (event: ChangeEvent<HTMLInputElement>) => Promise<void>
  onChangeMapping: (sourceId: string, targetUserId: string) => void
  onCancelPreview: () => void
  onCommit: () => Promise<void>
}) {
  const fileInputRef = useRef<HTMLInputElement | null>(null)

  return (
    <div className="col" data-testid="import-card">
      <div className="card">
        <div className="hrow">
          <h2>Impor cadangan JSON</h2>
          <span className={emptyStatus?.empty ? 'bdg g' : 'bdg'}>
            {emptyStatus === null ? 'Memeriksa...' : emptyStatus.empty ? 'Ruang kosong' : 'Ruang terisi'}
          </span>
        </div>
        <p className="sm muted">
          Impor cadangan dilakukan online ke ruang baru yang kosong (tidak menimpa ruang berisi data) dan
          bersifat utuh atau batal.
        </p>

        {emptyStatus && !emptyStatus.empty ? (
          <div className="ban w" role="status" data-testid="import-not-empty-notice">
            <Icon name="info" />
            <div className="grow">
              <b>Ruang ini sudah berisi {emptyStatus.rowCount} catatan</b>
              <p>
                Untuk memulihkan cadangan JSON, buat ruang kosong baru setelah menghapus ruang ini atau dari akun
                baru di Onboarding.
              </p>
            </div>
          </div>
        ) : null}

        <div>
          <input
            ref={fileInputRef}
            type="file"
            accept=".json,application/json"
            aria-label="Pilih file cadangan JSON"
            data-testid="import-file-input"
            onChange={(event) => void onFileSelected(event)}
            disabled={!isOnline || importBusy !== null}
            style={{ display: 'none' }}
          />
          <button
            type="button"
            className="btn sec2"
            disabled={!isOnline || importBusy !== null}
            data-testid="import-choose-file"
            onClick={() => fileInputRef.current?.click()}
          >
            <Icon name="upload" />
            {importBusy === 'preview' ? 'Memvalidasi...' : 'Pilih file cadangan JSON'}
          </button>
        </div>
      </div>

      {importSuccess ? (
        <div className="ban g" role="status" data-testid="import-success-banner">
          <Icon name="circle-check" />
          <div className="grow">{importSuccess}</div>
        </div>
      ) : null}

      {importError ? (
        <div className="ban r" role="alert" data-testid="import-error-banner">
          <Icon name="ban" />
          <div className="grow">
            <b>Impor dibatalkan seluruhnya</b>
            <p>{importError}</p>
          </div>
        </div>
      ) : null}

      {importPreview ? (
        <div className="col" data-testid="import-preview-card">
          <div className="ban g" role="status">
            <Icon name="circle-check" />
            <div className="grow">
              <b>File valid · v{importPreview.schemaVersion}</b>
              <p>Semua keterkaitan cocok dan siap diterapkan utuh.</p>
            </div>
          </div>

          <div className="card">
            <h2>Isi cadangan</h2>
            <div className="kvs">
              <div className="kv">
                <span className="k">Periode</span>
                <span className="v t">{importPreview.counts.budgetPeriods}</span>
              </div>
              <div className="kv">
                <span className="k">Pos budget</span>
                <span className="v t">{importPreview.counts.budgetItems}</span>
              </div>
              <div className="kv">
                <span className="k">Transaksi</span>
                <span className="v t">{importPreview.counts.financialEvents}</span>
              </div>
              <div className="kv">
                <span className="k">Rekening</span>
                <span className="v t">{importPreview.counts.accounts}</span>
              </div>
              <div className="kv">
                <span className="k">Tujuan</span>
                <span className="v t">{importPreview.counts.goals}</span>
              </div>
              <div className="kv">
                <span className="k">Aset &amp; kewajiban</span>
                <span className="v t">
                  {importPreview.counts.assets + importPreview.counts.liabilities}
                </span>
              </div>
            </div>
          </div>

          {importPreview.sourceMembers.length > 0 ? (
            <div className="card">
              <h2>Petakan anggota</h2>
              {importPreview.sourceMembers.map((source) => (
                <div className="f" key={source.id}>
                  <label className="fl" htmlFor={`remap-${source.id}`}>
                    “{source.name}” di file
                  </label>
                  <select
                    id={`remap-${source.id}`}
                    className="in"
                    value={memberMapping[source.id] ?? currentUserId}
                    data-testid={`import-remap-${source.id}`}
                    onChange={(event) => onChangeMapping(source.id, event.target.value)}
                  >
                    {importPreview.targetMembers.map((target) => (
                      <option key={target.userId} value={target.userId}>
                        {target.name} ({target.email})
                      </option>
                    ))}
                  </select>
                </div>
              ))}
              <p className="note">
                <Icon name="info" size="s" />
                <span>Impor tidak mengundang atau memberi akses otomatis. Undang pasangan lagi setelahnya.</span>
              </p>
            </div>
          ) : null}

          <div style={{ display: 'flex', gap: 10 }}>
            <button
              type="button"
              className="btn ghost"
              disabled={importBusy !== null}
              onClick={onCancelPreview}
            >
              Batal
            </button>
            <button
              type="button"
              className="btn"
              style={{ flex: 1 }}
              disabled={importBusy !== null}
              data-testid="import-commit-button"
              onClick={() => void onCommit()}
            >
              <Icon name="check" />
              {importBusy === 'commit' ? 'Menerapkan...' : 'Terapkan ke ruang baru'}
            </button>
          </div>
        </div>
      ) : null}
    </div>
  )
}
