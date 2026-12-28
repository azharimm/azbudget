import { createFileRoute } from '@tanstack/react-router'
import { BudgetPage } from '@/components/budget-page'

export const Route = createFileRoute('/budget')({
  head: () => ({ meta: [{ title: 'AzBudget — Budget' }] }),
  component: BudgetPage,
})
