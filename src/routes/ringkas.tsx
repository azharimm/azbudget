import { createFileRoute } from '@tanstack/react-router'
import { RingkasPage } from '@/components/ringkas-page'

export const Route = createFileRoute('/ringkas')({
  head: () => ({ meta: [{ title: 'AzBudget — Laporan Ringkas' }] }),
  component: RingkasPage,
})
