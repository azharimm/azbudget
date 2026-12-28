import { Link } from '@tanstack/react-router'
import { Icon } from '@/components/icon'
import { GoogleSignInButton } from '@/components/public-nav'
import { useLocale } from '@/components/providers/locale-provider'
import { useSession } from '@/components/providers/session-provider'

/**
 * Public landing ported from Leon's `landing.html` (hero, illustrative
 * preview, three principles, start steps). Illustrative numbers are clearly
 * labelled; actions use the real Google OIDC route or in-app onboarding.
 */
export function LandingPage() {
  const { t } = useLocale()
  const { status, me } = useSession()
  const authenticatedNoSpace = status === 'authenticated' && me !== null && !me.membership

  return (
    <>
      <section className="lnd-hero">
        <div className="lnd-copy">
          <span className="eyebrow">
            <Icon name="users" size="sm" />
            {t('AzBudget · Shared family space', 'AzBudget · Ruang keuangan bersama')}
          </span>
          <h1>
            {t(
              "Know what's left this month and where shared goals stand, without forcing identical tracking habits.",
              'Tahu uang bulan ini tersisa berapa dan tujuan bersama sudah sampai mana, tanpa harus punya kebiasaan mencatat yang sama.',
            )}
          </h1>
          <p className="muted lnd-lead">
            {t(
              'One member can log every receipt in detail; the other can simply update cumulative spend or separated pocket balance periodically. Both see one clear, honest household summary.',
              'Satu anggota bisa mencatat transaksi rinci; pasangan cukup memperbarui total pemakaian atau sisa dana kantong terpisah secara berkala. Keduanya melihat satu ringkasan keluarga yang jujur dan mudah dipahami.',
            )}
          </p>
          <div className="lnd-cta">
            {authenticatedNoSpace ? (
              <Link className="btn primary lg" to="/onboarding" data-testid="landing-onboarding">
                <Icon name="sparkles" />
                <span>{t('Set up your family space', 'Siapkan ruang keluarga')}</span>
              </Link>
            ) : (
              <GoogleSignInButton next="/" />
            )}
            <a className="btn lg" href="#prinsip">
              <Icon name="shield-check" />
              <span>{t('See the principles', 'Lihat prinsipnya')}</span>
            </a>
          </div>
          <div className="lnd-notes">
            <span>
              <Icon name="shield-check" size="sm" />
              {t(
                'Google sign-in · Only basic identity; never reads Sheets, Drive, or Keep',
                'Masuk dengan Google · Hanya identitas dasar; tidak membaca Sheets, Drive, atau Keep',
              )}
            </span>
            <span>
              <Icon name="eye" size="sm" />
              {t(
                'Shared space for up to 2 accounts · No partner score or leaderboard',
                'Ruang bersama maks. 2 akun · Tanpa skor atau peringkat pasangan',
              )}
            </span>
          </div>
        </div>

        <div className="lnd-preview card pad">
          <div className="lnd-prev-head">
            <div>
              <small className="muted">
                {t('Illustrative preview · Dec 2026', 'Pratinjau ilustratif · Des 2026')}
              </small>
              <strong>{t('Household Summary', 'Ringkasan Keluarga')}</strong>
            </div>
            <span className="badge warn">
              <Icon name="clock" size="sm" />
              {t('1 category needs update', '1 pos perlu diperbarui')}
            </span>
          </div>
          <div className="lnd-kpis">
            <div className="lnd-kpi">
              <small>{t('Active budget', 'Budget berjalan')}</small>
              <strong className="num">Rp6.500.000</strong>
            </div>
            <div className="lnd-kpi">
              <small>{t('Reported spend', 'Realisasi tercatat')}</small>
              <strong className="num">Rp4.150.000</strong>
            </div>
          </div>
          <div className="lnd-modes">
            <div className="lnd-mode">
              <div className="lnd-mode-h">
                <span className="badge accent">{t('Detail mode', 'Mode detail')}</span>
                <small className="muted">{t('Transport', 'Transportasi')}</small>
              </div>
              <div className="num">
                <b>Rp150.000</b> / Rp500.000
              </div>
              <small className="muted">
                {t(
                  '2 receipts logged · Source: E-wallet & Cash',
                  '2 transaksi rinci · Sumber: Dompet Digital & Tunai',
                )}
              </small>
            </div>
            <div className="lnd-mode">
              <div className="lnd-mode-h">
                <span className="badge">{t('Summary mode', 'Mode ringkas')}</span>
                <small className="muted">{t('Groceries', 'Belanja Dapur')}</small>
              </div>
              <div className="num">
                <b>Rp850.000</b> / Rp1.500.000
              </div>
              <small className="muted">
                {t(
                  'Cumulative reported · Updated Dec 26',
                  'Dilaporkan kumulatif · Diperbarui 26 Des',
                )}
              </small>
            </div>
          </div>
          <div className="banner info" style={{ padding: '10px 12px' }}>
            <Icon name="info" />
            <div style={{ fontSize: 12 }}>
              <b>{t('Honest data completeness', 'Kejujuran kelengkapan data')}</b>{' '}
              {t(
                'Mixed bank accounts are not auto-deducted by summary updates; transfers are never counted as spending.',
                'Rekening campuran tidak otomatis dikurangi laporan ringkas; transfer bukan pengeluaran.',
              )}
            </div>
          </div>
        </div>
      </section>

      <section className="lnd-sec" id="prinsip">
        <div className="lnd-sec-h">
          <span className="eyebrow">{t('Core principles', 'Prinsip utama')}</span>
          <h2>
            {t(
              'Designed for different habits, one shared picture',
              'Dirancang untuk dua kebiasaan berbeda, satu pemahaman bersama',
            )}
          </h2>
        </div>
        <div className="cols">
          <article className="card pad lift stack-sm">
            <div className="thumb-lg">
              <Icon name="sliders-horizontal" size="lg" />
            </div>
            <h3>{t('Per-category input mode', 'Mode per pos per bulan')}</h3>
            <p className="muted">
              {t(
                'Choose Detail (per transaction) or Summary (cumulative spend or separated pocket balance) per category—never locked by person.',
                'Pilih Detail (per transaksi) atau Ringkas (total pemakaian atau sisa dana kantong terpisah) per pos—tidak dikunci berdasarkan orang.',
              )}
            </p>
          </article>
          <article className="card pad lift stack-sm">
            <div className="thumb-lg">
              <Icon name="clock" size="lg" />
            </div>
            <h3>{t('Dates & completeness upfront', 'Tanggal & kelengkapan di depan')}</h3>
            <p className="muted">
              {t(
                'Unreported categories stay "Unreported" instead of fake zero; stale updates (>7 days) show their condition date clearly.',
                'Pos belum dilaporkan tidak dipalsukan jadi Rp0; pembaruan lama (>7 hari) tampil dengan tanggal kondisi dan ajakan perbarui.',
              )}
            </p>
          </article>
          <article className="card pad lift stack-sm">
            <div className="thumb-lg">
              <Icon name="target" size="lg" />
            </div>
            <h3>{t('No double counting', 'Anti hitung ganda')}</h3>
            <p className="muted">
              {t(
                'Budget, actual funding, account transfers, and goal allocations stay separate. Goal funds do not inflate total assets.',
                'Budget, pendanaan, transfer rekening, dan alokasi tujuan dipisah tegas. Dana tujuan tidak menambah total aset lagi.',
              )}
            </p>
          </article>
        </div>
      </section>

      <section className="lnd-sec">
        <div className="card pad lnd-flows">
          <div>
            <h2>{t('From sign-in to a real family space', 'Dari masuk sampai ruang keluarga siap')}</h2>
            <p className="muted" style={{ marginTop: 6 }}>
              {t(
                'Start with Google sign-in, finish the four-step onboarding, then optionally invite your partner with a private one-time link.',
                'Mulai dengan masuk Google, selesaikan onboarding empat langkah, lalu undang pasangan lewat tautan privat sekali pakai bila perlu.',
              )}
            </p>
          </div>
          <div className="lnd-flow-links">
            <Link className="btn" to="/onboarding">
              <Icon name="sparkles" />
              {t('Onboarding wizard', 'Wizard onboarding')}
            </Link>
            {authenticatedNoSpace ? (
              <Link className="btn primary" to="/onboarding">
                <Icon name="arrow-right" />
                {t('Continue setup', 'Lanjutkan pengaturan')}
              </Link>
            ) : (
              <GoogleSignInButton next="/" />
            )}
          </div>
        </div>
      </section>

      <footer className="lnd-foot muted">
        <span>
          {t(
            'AzBudget · Shared budget and goals for couples with different tracking habits',
            'AzBudget · Budget & tujuan bersama untuk pasangan dengan kebiasaan mencatat berbeda',
          )}
        </span>
        <a href="#prinsip">{t('Privacy principles', 'Prinsip privasi')}</a>
      </footer>
    </>
  )
}
