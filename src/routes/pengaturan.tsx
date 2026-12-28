import { createFileRoute } from '@tanstack/react-router'
import { SettingsPage } from '@/components/settings-page'

export const Route = createFileRoute('/pengaturan')({
  head: () => ({ meta: [{ title: 'AzBudget — Pengaturan & Data' }] }),
  component: SettingsPage,
})
