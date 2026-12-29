import { Link } from '@tanstack/react-router'

export function PublicNav() {
  return (
    <header className="top" style={{ justifyContent: 'space-between' }}>
      <Link className="brand" to="/" aria-label="AzBudget">
        <img src="/brand/mark.svg" alt="" width={32} height={32} />
        <span>AzBudget</span>
      </Link>
    </header>
  )
}

interface GoogleSignInButtonProps {
  /** Relative path to open after the callback; validated by the Worker. */
  next?: string
  label?: string
}

/** Official Google "G" button matching `azbudget-design` `.gbtn`. */
export function GoogleSignInButton({ next = '/', label }: GoogleSignInButtonProps) {
  const href = `/api/auth/google/start?next=${encodeURIComponent(next)}`
  return (
    <a className="gbtn" href={href} data-testid="google-signin">
      <img src="/brand/google-g.svg" alt="" width={20} height={20} />
      <span>{label ?? 'Lanjutkan dengan Google'}</span>
    </a>
  )
}
