import { createFileRoute } from '@tanstack/react-router'
import { AuthErrorPage } from '@/components/auth-error-page'

interface AuthErrorSearch {
  reason?: string
  detail?: string
}

export const Route = createFileRoute('/auth/error')({
  validateSearch: (search: Record<string, unknown>): AuthErrorSearch => ({
    reason: typeof search.reason === 'string' ? search.reason : undefined,
    detail: typeof search.detail === 'string' ? search.detail : undefined,
  }),
  head: () => ({ meta: [{ title: 'AzBudget — Kendala Masuk' }] }),
  component: AuthErrorRoute,
})

function AuthErrorRoute() {
  const { reason, detail } = Route.useSearch()
  return <AuthErrorPage reason={reason} detail={detail} />
}
