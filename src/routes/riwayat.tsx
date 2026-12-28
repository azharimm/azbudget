import { createFileRoute } from '@tanstack/react-router'
import { RiwayatPage } from '@/components/history-panel'

export const Route = createFileRoute('/riwayat')({
  head: () => ({ meta: [{ title: 'AzBudget — Riwayat' }] }),
  component: RiwayatPage,
})
