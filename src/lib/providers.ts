export type AccountCategory = 'bank' | 'investment' | 'cash' | 'ewallet'

export interface ProviderMeta {
  id: string
  name: string
  category: Exclude<AccountCategory, 'cash'>
  file: string | null
  ratio: number | null
}

export const ACCOUNT_CATEGORIES: ReadonlyArray<{
  id: AccountCategory
  label: string
  icon: string
  description: string
}> = [
  { id: 'bank', label: 'Bank', icon: 'landmark', description: 'BCA, Mandiri, BRI, dll.' },
  { id: 'investment', label: 'Investasi', icon: 'trending-up', description: 'Bibit, Stockbit, Emas' },
  { id: 'cash', label: 'Tunai', icon: 'banknote', description: 'Uang tunai di dompet' },
  { id: 'ewallet', label: 'E-Wallet', icon: 'smartphone', description: 'GoPay, OVO, DANA, dll.' },
]

export const PROVIDERS: readonly ProviderMeta[] = [
  { id: 'bca', name: 'BCA', category: 'bank', file: '/brand/providers/bca.svg', ratio: 3.195 },
  { id: 'mandiri', name: 'Mandiri', category: 'bank', file: '/brand/providers/mandiri.svg', ratio: 3.425 },
  { id: 'bri', name: 'BRI', category: 'bank', file: '/brand/providers/bri.svg', ratio: 2.667 },
  { id: 'bni', name: 'BNI', category: 'bank', file: '/brand/providers/bni.svg', ratio: 3.448 },
  { id: 'btn', name: 'BTN', category: 'bank', file: '/brand/providers/btn.svg', ratio: 1.783 },
  { id: 'jenius', name: 'Jenius', category: 'bank', file: '/brand/providers/jenius.svg', ratio: 3.817 },
  { id: 'jago', name: 'Jago', category: 'bank', file: '/brand/providers/jago.svg', ratio: 2.375 },
  { id: 'seabank', name: 'SeaBank', category: 'bank', file: '/brand/providers/seabank.svg', ratio: 3.142 },
  { id: 'superbank', name: 'SuperBank', category: 'bank', file: '/brand/providers/superbank.svg', ratio: 6.329 },
  { id: 'bibit', name: 'Bibit', category: 'investment', file: '/brand/providers/bibit.svg', ratio: 4.651 },
  { id: 'stockbit', name: 'Stockbit', category: 'investment', file: '/brand/providers/stockbit.png', ratio: 1.271 },
  { id: 'emas', name: 'Emas', category: 'investment', file: null, ratio: null },
  { id: 'gopay', name: 'GoPay', category: 'ewallet', file: '/brand/providers/gopay.svg', ratio: 4.632 },
  { id: 'ovo', name: 'OVO', category: 'ewallet', file: '/brand/providers/ovo.svg', ratio: 3.205 },
  { id: 'dana', name: 'DANA', category: 'ewallet', file: '/brand/providers/dana.svg', ratio: 3.497 },
  { id: 'shopeepay', name: 'ShopeePay', category: 'ewallet', file: '/brand/providers/shopeepay.svg', ratio: 5.208 },
]

export function providersForCategory(category: Exclude<AccountCategory, 'cash'>): ProviderMeta[] {
  return PROVIDERS.filter((p) => p.category === category)
}

export function findProvider(id: string | null | undefined): ProviderMeta | null {
  if (!id) return null
  return PROVIDERS.find((p) => p.id === id) ?? null
}
