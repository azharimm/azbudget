import { Link } from '@tanstack/react-router'
import { Icon } from '@/components/icon'
import { Illustration } from '@/components/illustration'
import { GoogleSignInButton } from '@/components/public-nav'

interface ReasonCopy {
  title: string
  body: string
}

function copyForReason(reason: string | null): ReasonCopy {
  switch (reason) {
    case 'expired':
      return {
        title: 'Sesi login sudah kedaluwarsa',
        body: 'Proses masuk Google terlalu lama atau sudah pernah dipakai. Silakan coba masuk lagi.',
      }
    case 'denied':
      return {
        title: 'Login dengan Google dibatalkan',
        body: 'Kamu membatalkan langkah izin. AzBudget hanya memakai identitas dasar dan tidak mengakses Sheets, Drive, atau Keep.',
      }
    case 'rate_limited':
      return {
        title: 'Terlalu banyak percobaan masuk',
        body: 'Tunggu beberapa menit sebelum mencoba masuk dengan Google lagi.',
      }
    case 'unavailable':
      return {
        title: 'Login Google belum dikonfigurasi',
        body: 'Server ini belum memiliki kredensial Google OAuth. Minta pengelola mengatur client ID dan secret.',
      }
    default:
      return {
        title: 'Belum berhasil masuk',
        body: 'Login dengan Google dibatalkan atau gagal. Coba lagi.',
      }
  }
}

export function AuthErrorPage({ reason, detail }: { reason?: string; detail?: string }) {
  const copy = copyForReason(reason ?? null)

  return (
    <div className="auth" data-testid="auth-error-page">
      <div>
        <span className="brand">
          <img src="/brand/mark.svg" alt="" width={32} height={32} />
          <span>AzBudget</span>
        </span>
      </div>

      <main className="body" id="main" tabIndex={-1} style={{ padding: 0 }}>
        <Illustration name="lockbad" />
        <div className="col" style={{ gap: 10, textAlign: 'center' }}>
          <h1 className="title-xl">{copy.title}</h1>
          <p className="muted">{copy.body}</p>
          {detail ? <p className="xs muted">{detail}</p> : null}
        </div>
      </main>

      <div className="foot">
        <GoogleSignInButton next="/" label="Coba lagi dengan Google" />
        <Link className="btn ghost blk" to="/">
          <Icon name="arrow-left" />
          <span>Kembali</span>
        </Link>
      </div>
    </div>
  )
}
