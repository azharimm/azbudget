import { createFileRoute } from '@tanstack/react-router'
import { BudgetPage } from '@/components/budget-page'

export interface BudgetSearch {
  tab?: 'pemakaian' | 'rencana' | 'review'
  month?: string
}

export const Route = createFileRoute('/budget')({
  validateSearch: (search: Record<string, unknown>): BudgetSearch => {
    const out: BudgetSearch = {}
    if (search.tab === 'pemakaian' || search.tab === 'rencana' || search.tab === 'review') {
      out.tab = search.tab
    }
    if (typeof search.month === 'string') {
      out.month = search.month
    }
    return out
  },
  head: () => ({ meta: [{ title: 'AzBudget — Budget' }] }),
  component: BudgetPage,
})
