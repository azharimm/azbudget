import { createFileRoute } from '@tanstack/react-router'
import { PhasePlaceholder } from '@/components/phase-placeholder'

export const Route = createFileRoute('/pengaturan')({
  head: () => ({ meta: [{ title: 'AzBudget — Pengaturan & Data' }] }),
  component: () => (
    <PhasePlaceholder icon="settings" titleEn="Settings & Data" titleId="Pengaturan & Data" />
  ),
})
