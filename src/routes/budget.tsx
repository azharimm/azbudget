import { createFileRoute } from '@tanstack/react-router'
import { PhasePlaceholder } from '@/components/phase-placeholder'

export const Route = createFileRoute('/budget')({
  head: () => ({ meta: [{ title: 'AzBudget — Budget' }] }),
  component: () => <PhasePlaceholder icon="sliders-horizontal" titleEn="Budget" titleId="Budget" />,
})
