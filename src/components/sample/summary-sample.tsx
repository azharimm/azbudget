import { Link } from '@tanstack/react-router'
import { useState, type CSSProperties } from 'react'
import { Icon } from '@/components/icon'
import { useLocale } from '@/components/providers/locale-provider'
import { useToast } from '@/components/providers/toast-provider'
import { Modal } from '@/components/ui/modal'

/**
 * Illustrative Summary screen ported from Leon's `ringkasan.html` (default
 * state) using the mockup's own classes and inline styles. All numbers and
 * names are sample data; no business logic, storage or network calls happen
 * here. Demo-only chrome (state switcher, demo tag, fake cursor) is omitted.
 */
export function SummarySamplePage() {
  const { t } = useLocale()
  const toast = useToast()
  const [summaryModalOpen, setSummaryModalOpen] = useState(false)

  return (
    <>
      <div className="topbar">
        <div>
          <h1>
            {t('Household Summary', 'Ringkasan Keluarga')} ·{' '}
            <span className="muted" style={{ fontWeight: 700 }}>
              {t('December 2026', 'Desember 2026')}
            </span>
          </h1>
          <p className="topbar-sub">
            {t(
              'Raka & Sinta (Illustrative) · Timezone: Asia/Jakarta',
              'Keluarga Raka & Sinta (Ilustratif) · Zona waktu: Asia/Jakarta',
            )}
          </p>
        </div>
        <div className="topbar-acts">
          <button
            type="button"
            className="sync-chip ok"
            title={t('Show sync status', 'Tampilkan status sinkron')}
            onClick={() =>
              toast.show(
                t(
                  'Synced · Dec 28, 07:00 (illustrative data)',
                  'Tersinkron · 28 Des 07:00 (data ilustratif)',
                ),
                'cloud',
              )
            }
          >
            <Icon name="cloud" />
            {t('Synced · Dec 28, 07:00', 'Tersinkron · 28 Des 07:00')}
          </button>
          <Link className="btn" to="/budget">
            <Icon name="check-square" />
            {t('Month review', 'Review bulan')}
          </Link>
          <Link className="btn primary" to="/catat">
            <Icon name="plus" />
            {t('+ Record', '+ Catat')}
          </Link>
        </div>
      </div>

      {/* Completeness & connectivity banners BEFORE aggregates (FR-08) */}
      <div className="stack" style={{ marginBottom: 'var(--s4)' }}>
        <div className="banner warn">
          <Icon name="info" />
          <div>
            <b>
              {t(
                'Data completeness: 1 unreported category · 1 stale update (>7 days)',
                'Kelengkapan data: 1 pos belum dilaporkan · 1 pembaruan lama (>7 hari)',
              )}
            </b>
            <span className="muted" style={{ fontSize: 13 }}>
              {t(
                'Totals combine detailed entries and reported summaries (latest report: Dec 26, 2026). Unreported categories are not treated as Rp0.',
                'Total menggabungkan transaksi detail dan pemakaian yang dilaporkan (laporan terbaru: 26 Des 2026). Pos belum dilaporkan tidak diasumsikan Rp0.',
              )}
            </span>
          </div>
          <div className="acts">
            <button type="button" className="btn" onClick={() => setSummaryModalOpen(true)}>
              {t('Update summary', 'Perbarui ringkas')}
            </button>
          </div>
        </div>
      </div>

      {/* KPI Grid */}
      <section className="cols-4" style={{ marginBottom: 'var(--s5)' }}>
        <article className="kpi">
          <span className="lbl">
            {t('Initial plan', 'Rencana awal')} <Icon name="calendar" size="sm" />
          </span>
          <strong className="val">Rp5.500.000</strong>
          <span className="sub">
            {t('Consumption budget agreed Dec 1', 'Budget konsumsi disepakati 1 Des')}
          </span>
        </article>
        <article className="kpi">
          <span className="lbl">
            {t('Active budget', 'Budget berjalan')} <Icon name="sliders-horizontal" size="sm" />
          </span>
          <strong className="val">Rp5.700.000</strong>
          <span className="sub">
            {t('+Rp200.000 revision on Pocket', 'Revisi +Rp200.000 di Uang Pegangan')}
          </span>
        </article>
        <article className="kpi">
          <span className="lbl">
            {t('Reported realization', 'Realisasi tercatat')} <Icon name="receipt" size="sm" />
          </span>
          <strong className="val">Rp4.150.000</strong>
          <span className="sub">
            {t(
              'Includes reported summary spend · Excludes Rp750k goal transfer',
              'Termasuk pemakaian yang dilaporkan · Di luar setoran tujuan',
            )}
          </span>
        </article>
        <article className="kpi ok">
          <span className="lbl">
            {t('Remaining vs active', 'Selisih berjalan')} <Icon name="trending-up" size="sm" />
          </span>
          <strong className="val">+Rp1.550.000</strong>
          <span className="sub">
            {t('Goal deposits separated below', 'Setoran tujuan dipisah di bawah')}
          </span>
        </article>
      </section>

      <div className="cols-2">
        {/* Left: Categories needing attention + key status */}
        <section className="stack">
          <div className="card pad stack">
            <div className="sec-head">
              <h2>{t('Needs attention', 'Perlu perhatian')}</h2>
              <Link className="btn ghost" to="/budget">
                {t('All categories', 'Semua pos')}
              </Link>
            </div>
            <div className="rows">
              <Link className="row" to="/budget">
                <div
                  className="thumb"
                  style={{ background: 'var(--danger-soft)', color: 'var(--danger)' }}
                >
                  <Icon name="triangle-alert" />
                </div>
                <div>
                  <b>{t('Daily Household Pocket', 'Uang Pegangan Harian')}</b>
                  <small>
                    {t(
                      'Summary (pocket) · Condition Dec 26 · Exceeds initial plan by -Rp100.000',
                      'Ringkas (kantong) · Kondisi 26 Des · Melewati rencana awal -Rp100.000',
                    )}
                  </small>
                </div>
                <span className="num neg">Rp1.600.000</span>
                <span className="badge danger">{t('Over initial', 'Melewati awal')}</span>
              </Link>

              <Link className="row" to="/catat">
                <div
                  className="thumb"
                  style={{ background: 'var(--warn-soft)', color: 'var(--warn)' }}
                >
                  <Icon name="clock" />
                </div>
                <div>
                  <b>{t('Monthly Household Supplies', 'Perlengkapan Rumah')}</b>
                  <small>
                    {t(
                      'Summary (total) · Updated 10 days ago (Dec 18) · Needs update',
                      'Ringkas (total) · Diperbarui 10 hari lalu (18 Des) · Perlu diperbarui',
                    )}
                  </small>
                </div>
                <span className="num">Rp650.000</span>
                <span className="badge warn">{t('10d ago', '10h lalu')}</span>
              </Link>

              <Link className="row" to="/catat">
                <div className="thumb">
                  <Icon name="alert-circle" />
                </div>
                <div>
                  <b>{t('Snacks & Coffee', 'Jajan & Kopi')}</b>
                  <small>
                    {t(
                      'Summary (total) · Not yet reported this month (not assumed Rp0)',
                      'Ringkas (total) · Belum dilaporkan bulan ini (tidak dianggap Rp0)',
                    )}
                  </small>
                </div>
                <span className="num muted">—</span>
                <span className="badge">{t('Unreported', 'Belum dilaporkan')}</span>
              </Link>

              <Link className="row" to="/catat">
                <div className="thumb" style={{ background: 'var(--ok-soft)', color: 'var(--ok)' }}>
                  <Icon name="receipt" />
                </div>
                <div>
                  <b>{t('Transport', 'Transportasi')}</b>
                  <small>
                    {t(
                      'Detail mode · 2 entries (E-wallet & Cash) · Latest Dec 27',
                      'Mode detail · 2 transaksi (Dompet Digital & Tunai) · Terbaru 27 Des',
                    )}
                  </small>
                </div>
                <span className="num">Rp150.000</span>
                <span className="badge ok">{t('On track', 'Aman')}</span>
              </Link>
            </div>
          </div>

          <div className="card pad stack">
            <div className="sec-head">
              <h2>{t('Mode & funding clarity', 'Kejelasan mode & sumber dana')}</h2>
            </div>
            <p className="muted" style={{ fontSize: 13 }}>
              {t(
                "Summary reports on mixed bank accounts (Groceries Rp850.000) do not automatically deduct Bank Nusantara's balance. Both tracking modes are equally valid—there is no member ranking.",
                'Laporan ringkas pada rekening campuran (Belanja Dapur Rp850.000) tidak otomatis memotong saldo Bank Nusantara. Kedua cara mencatat sama-sama sah—tanpa peringkat anggota.',
              )}
            </p>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              <Link className="btn" to="/rekening">
                <Icon name="wallet" />
                {t('Check account balances', 'Cek saldo rekening')}
              </Link>
              <Link className="btn" to="/catat">
                <Icon name="arrow-left-right" />
                {t('View transfers (not spend)', 'Lihat transfer (bukan belanja)')}
              </Link>
            </div>
          </div>
        </section>

        {/* Right: Shared Goals & Monthly Deposit Plan */}
        <section className="stack">
          <div className="card pad stack">
            <div className="sec-head">
              <h2>{t('Shared goals progress', 'Progres tujuan bersama')}</h2>
              <Link className="btn ghost" to="/tujuan">
                {t('Manage goals', 'Kelola tujuan')}
              </Link>
            </div>
            <div className="stack-sm">
              <div className="bcard" style={{ padding: 14 }}>
                <div className="bcard-top">
                  <div className="bcard-title">
                    <h3>Dana Rumah</h3>
                    <small className="muted">
                      {t(
                        'Actual allocation on Bank Sentosa · Updated Dec 28',
                        'Alokasi aktual di Bank Sentosa · Diperbarui 28 Des',
                      )}
                    </small>
                  </div>
                  <span className="badge warn">{t('Partial deposit', 'Setoran sebagian')}</span>
                </div>
                <div className="meter spark" style={{ '--w': '27%' } as CSSProperties}>
                  <i />
                </div>
                <div className="bcard-foot">
                  <span className="num">
                    <b>Rp6.750.000</b> / Rp25.000.000
                  </span>
                  <span className="muted">
                    {t(
                      'Dec plan Rp2.000.000 · Allocated Rp750.000',
                      'Rencana Des Rp2.000.000 · Aktual Rp750.000',
                    )}
                  </span>
                </div>
              </div>

              <div className="bcard" style={{ padding: 14 }}>
                <div className="bcard-top">
                  <div className="bcard-title">
                    <h3>Dana Perjalanan</h3>
                    <small className="muted">
                      {t(
                        'Actual allocation on Bank Sentosa · Updated Dec 20',
                        'Alokasi aktual di Bank Sentosa · Diperbarui 20 Des',
                      )}
                    </small>
                  </div>
                  <span className="badge ok">{t('On plan', 'Sesuai rencana')}</span>
                </div>
                <div className="meter ok" style={{ '--w': '25%' } as CSSProperties}>
                  <i />
                </div>
                <div className="bcard-foot">
                  <span className="num">
                    <b>Rp2.000.000</b> / Rp8.000.000
                  </span>
                  <span className="muted">25%</span>
                </div>
              </div>

              <div className="bcard" style={{ padding: 14 }}>
                <div className="bcard-top">
                  <div className="bcard-title">
                    <h3>Dana Cadangan Kesehatan</h3>
                    <small className="muted">
                      {t(
                        'No fixed target · Tagging money in Bank Nusantara',
                        'Tanpa target nominal · Menandai dana di Bank Nusantara',
                      )}
                    </small>
                  </div>
                  <span className="badge">{t('Open goal', 'Tanpa target')}</span>
                </div>
                <div className="bcard-foot">
                  <span className="num">
                    <b>Rp3.500.000</b> {t('allocated', 'teralokasi')}
                  </span>
                  <span className="muted">
                    {t('Does not add extra asset', 'Tidak menambah aset lagi')}
                  </span>
                </div>
              </div>
            </div>
          </div>

          <div className="card pad stack-sm">
            <div className="sec-head" style={{ marginBottom: 0 }}>
              <h2>{t('Account snapshot', 'Ringkas rekening')}</h2>
              <Link className="btn ghost" to="/rekening">
                {t('Details', 'Detail')}
              </Link>
            </div>
            <div className="bcard-foot">
              <span>
                {t('Recorded net worth (dated Dec 28)', 'Kekayaan bersih tercatat (per 28 Des)')}
              </span>
              <strong className="num" style={{ fontSize: 16 }}>
                Rp23.850.000
              </strong>
            </div>
            <small className="muted">
              {t(
                '1 account unchecked since Dec 18 · Raw balances are not shown as "safe to spend".',
                '1 rekening belum diperiksa sejak 18 Des · Saldo mentah tidak ditampilkan sebagai "uang aman dibelanjakan".',
              )}
            </small>
          </div>
        </section>
      </div>

      <Modal
        open={summaryModalOpen}
        onClose={() => setSummaryModalOpen(false)}
        title={t('Update summary', 'Perbarui ringkas')}
        actions={
          <>
            <button type="button" className="btn" onClick={() => setSummaryModalOpen(false)}>
              {t('Close', 'Tutup')}
            </button>
            <button
              type="button"
              className="btn primary"
              onClick={() => {
                setSummaryModalOpen(false)
                toast.show(
                  t(
                    'Nothing was changed — this is an illustrative sample.',
                    'Tidak ada data yang diubah — ini halaman contoh.',
                  ),
                  'circle-check',
                )
              }}
            >
              {t('Got it', 'Mengerti')}
            </button>
          </>
        }
      >
        <p style={{ fontSize: 'var(--fs-sm)' }}>
          {t(
            'This is the Phase 0 sample page with illustrative data. The summary update form arrives in a later phase, after the Phase 0 foundation is approved.',
            'Ini halaman contoh Phase 0 dengan data ilustratif. Form pembaruan ringkas hadir di phase berikutnya, setelah fondasi Phase 0 disetujui.',
          )}
        </p>
        <p className="muted" style={{ fontSize: 'var(--fs-xs)' }}>
          {t(
            'No real household data is stored or sent.',
            'Tidak ada data keluarga nyata yang disimpan atau dikirim.',
          )}
        </p>
      </Modal>
    </>
  )
}
