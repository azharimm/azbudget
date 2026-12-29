import { Link } from '@tanstack/react-router'
import { Icon } from '@/components/icon'
import { Illustration } from '@/components/illustration'
import { useSession } from '@/components/providers/session-provider'
import { GoogleSignInButton } from '@/components/public-nav'

/**
 * Login / landing screen ported from `azbudget-design/screens/login.html`.
 */
export function LandingPage() {
  const { status, me } = useSession()
  const authenticatedNoSpace = status === 'authenticated' && me !== null && !me.membership

  return (
    <div className="auth">
      <div>
        <span className="brand">
          <img src="/brand/mark.svg" alt="" width={32} height={32} />
          <span>AzBudget</span>
        </span>
      </div>

      <main className="body" id="main" tabIndex={-1} style={{ padding: 0 }}>
        <Illustration name="couple" />
        <div className="col" style={{ gap: 10, textAlign: 'center' }}>
          <h1 className="title-xl">Atur keuangan rumah, berdua</h1>
          <p className="muted">
            Tahu uang bulan ini tersisa berapa dan tujuan bersama sudah sampai mana, tanpa harus
            punya kebiasaan mencatat yang sama.
          </p>
        </div>
      </main>

      <div className="foot">
        {authenticatedNoSpace ? (
          <Link className="btn blk" to="/onboarding" data-testid="landing-onboarding">
            <Icon name="house" />
            <span>Mulai ruang keluarga</span>
          </Link>
        ) : (
          <GoogleSignInButton next="/" />
        )}
        <p className="sm muted">
          Setiap anggota masuk dengan akunnya sendiri. Login hanya memakai identitas dasar dan
          tidak memberi akses ke Keep, Drive, atau spreadsheet.
        </p>
      </div>
    </div>
  )
}
