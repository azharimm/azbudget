import { createFileRoute } from '@tanstack/react-router'
import { PhasePlaceholder } from '@/components/phase-placeholder'

export const Route = createFileRoute('/tujuan')({
  head: () => ({ meta: [{ title: 'AzBudget — Tujuan' }] }),
  component: () => <PhasePlaceholder icon="target" titleEn="Goals" titleId="Tujuan" />,
})
