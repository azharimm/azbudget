import { createFileRoute } from '@tanstack/react-router'
import { AccountsPage } from '@/components/accounts-page'

export const Route = createFileRoute('/rekening')({
  head: () => ({ meta: [{ title: 'AzBudget — Rekening, Aset & Kewajiban' }] }),
  component: AccountsPage,
})
