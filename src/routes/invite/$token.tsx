import { createFileRoute } from '@tanstack/react-router'
import { InvitePage } from '@/components/invite-page'

export const Route = createFileRoute('/invite/$token')({
  head: () => ({ meta: [{ title: 'AzBudget — Undangan Ruang Keluarga' }] }),
  component: InviteRoute,
})

function InviteRoute() {
  const { token } = Route.useParams()
  return <InvitePage token={token} />
}
