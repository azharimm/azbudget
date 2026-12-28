import { createFileRoute } from '@tanstack/react-router'
import { OnboardingPage } from '@/components/onboarding-page'

export const Route = createFileRoute('/onboarding')({
  head: () => ({ meta: [{ title: 'AzBudget — Onboarding Ruang Keluarga' }] }),
  component: OnboardingPage,
})
