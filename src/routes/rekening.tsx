import { createFileRoute } from '@tanstack/react-router'
import { PhasePlaceholder } from '@/components/phase-placeholder'

export const Route = createFileRoute('/rekening')({
  head: () => ({ meta: [{ title: 'AzBudget — Rekening & Aset' }] }),
  component: () => (
    <PhasePlaceholder icon="wallet" titleEn="Accounts & Assets" titleId="Rekening & Aset" />
  ),
})
