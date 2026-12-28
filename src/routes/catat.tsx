import { createFileRoute } from '@tanstack/react-router'
import { CatatPage } from '@/components/catat-page'

export const Route = createFileRoute('/catat')({
  head: () => ({ meta: [{ title: 'AzBudget — Catat & Riwayat' }] }),
  component: CatatPage,
})
