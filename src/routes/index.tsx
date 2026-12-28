import { createFileRoute, useNavigate } from '@tanstack/react-router'
import { useEffect } from 'react'
import { LandingPage } from '@/components/landing-page'
import { useSession } from '@/components/providers/session-provider'
import { RevokedPanel } from '@/components/revoked-panel'
import { SummaryPage } from '@/components/summary-page'

export const Route = createFileRoute('/')({
  head: () => ({
    meta: [
      { title: 'AzBudget — Budget & Tujuan Bersama Pasangan' },
      {
        name: 'description',
        content:
          'AzBudget — aplikasi keuangan keluarga untuk pasangan dengan kebiasaan mencatat berbeda.',
      },
    ],
  }),
  component: HomeRoute,
})

function HomeRoute() {
  const { status, me } = useSession()
  const navigate = useNavigate()
  const hasMembership = status === 'authenticated' && Boolean(me?.membership)
  const isRevoked =
    status === 'authenticated' &&
    me !== null &&
    !me.membership &&
    me.previousMembership?.status === 'removed'
  const needsOnboarding =
    status === 'authenticated' && me !== null && !me.membership && !isRevoked

  useEffect(() => {
    if (needsOnboarding) {
      void navigate({ to: '/onboarding', replace: true })
    }
  }, [needsOnboarding, navigate])

  if (hasMembership) return <SummaryPage />
  if (isRevoked) return <RevokedPanel />
  return <LandingPage />
}
