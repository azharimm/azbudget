import { createFileRoute } from '@tanstack/react-router'
import { GoalsPage } from '@/components/goals-page'

export const Route = createFileRoute('/tujuan')({
  head: () => ({ meta: [{ title: 'AzBudget — Tujuan' }] }),
  component: GoalsPage,
})
