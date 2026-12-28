import { createFileRoute } from '@tanstack/react-router'
import { PhasePlaceholder } from '@/components/phase-placeholder'

export const Route = createFileRoute('/catat')({
  head: () => ({ meta: [{ title: 'AzBudget — Catat & Riwayat' }] }),
  component: () => (
    <PhasePlaceholder icon="receipt" titleEn="Record & History" titleId="Catat & Riwayat" />
  ),
})
