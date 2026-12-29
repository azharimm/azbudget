import { createFileRoute } from '@tanstack/react-router'
import { SettingsPage } from '@/components/settings-page'

export const Route = createFileRoute('/pengaturan')({
  validateSearch: (search: Record<string, unknown>): { section?: string } => ({
    section: typeof search.section === 'string' ? search.section : undefined,
  }),
  head: () => ({ meta: [{ title: 'AzBudget — Pengaturan & Data' }] }),
  component: SettingsPage,
})
