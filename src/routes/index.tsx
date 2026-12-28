import { createFileRoute } from '@tanstack/react-router'
import { SummarySamplePage } from '@/components/sample/summary-sample'

export const Route = createFileRoute('/')({
  head: () => ({
    meta: [{ title: 'AzBudget — Ringkasan Keluarga' }],
  }),
  component: SummarySamplePage,
})
