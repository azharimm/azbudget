import { createFileRoute } from '@tanstack/react-router'
import { CatatPage } from '@/components/catat-page'

export type CatatSearch = {
  kind?: 'expense' | 'income' | 'transfer' | 'refund'
  mode?: string
  item?: string
  refundOf?: string
}

export const Route = createFileRoute('/catat')({
  validateSearch: (search: Record<string, unknown>): CatatSearch => {
    const kind =
      search.kind === 'expense' ||
      search.kind === 'income' ||
      search.kind === 'transfer' ||
      search.kind === 'refund'
        ? search.kind
        : undefined
    return {
      kind,
      mode: typeof search.mode === 'string' ? search.mode : undefined,
      item: typeof search.item === 'string' ? search.item : undefined,
      refundOf: typeof search.refundOf === 'string' ? search.refundOf : undefined,
    }
  },
  head: () => ({ meta: [{ title: 'AzBudget — Catat transaksi' }] }),
  component: CatatPage,
})
