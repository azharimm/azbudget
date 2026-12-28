/** Shared labels/icons for Phase 3 Budget, Catat and Riwayat screens. */

export const ITEM_KIND_LABEL: Record<string, string> = {
  expense: 'Kebutuhan',
  allowance: 'Uang pegangan',
  goal_deposit: 'Setoran tujuan',
}

export const ITEM_KIND_ICON: Record<string, string> = {
  expense: 'receipt',
  allowance: 'wallet',
  goal_deposit: 'target',
}

export function itemModeLabel(mode: string | null, kind?: string): string {
  if (kind === 'goal_deposit') return 'Setoran tujuan'
  if (mode === 'detail') return 'Mode detail'
  if (mode === 'summary_pocket') return 'Ringkas: Sisa dana'
  if (mode === 'summary_total') return 'Ringkas: Total'
  return 'Belum diatur'
}

export const FUNDING_SOURCE_LABEL: Record<string, string> = {
  account_transfer: 'Transfer rekening',
  new_income: 'Pemasukan baru',
  external_unreconciled: 'Dana di luar rekening',
}

export const EVENT_KIND_LABEL: Record<string, string> = {
  income: 'Pemasukan',
  expense: 'Pengeluaran',
  transfer: 'Transfer',
  refund: 'Pengembalian',
  adjustment: 'Koreksi',
  asset_purchase: 'Pembelian aset',
  liability_borrow: 'Pinjaman masuk',
  liability_payment: 'Pembayaran pinjaman',
  goal_use: 'Pemakaian dana tujuan',
}

export const EVENT_KIND_ICON: Record<string, string> = {
  income: 'trending-up',
  expense: 'receipt',
  transfer: 'arrow-left-right',
  refund: 'rotate-ccw',
  adjustment: 'edit-3',
  asset_purchase: 'landmark',
  liability_borrow: 'arrow-left-right',
  liability_payment: 'arrow-right',
  goal_use: 'target',
}

export const EVENT_STATUS_LABEL: Record<string, string> = {
  posted: 'Tercatat',
  scheduled: 'Terjadwal',
  void: 'Dibatalkan',
}

export const ACCOUNT_TYPE_LABEL: Record<string, string> = {
  bank: 'Bank',
  ewallet: 'Dompet digital',
  cash: 'Tunai',
  pocket: 'Kantong khusus',
}

export const ACCOUNT_TYPE_ICON: Record<string, string> = {
  bank: 'landmark',
  ewallet: 'smartphone',
  cash: 'wallet',
  pocket: 'wallet',
}

export function rupiahDeltaClass(amount: number | null): string {
  if (amount === null) return 'muted'
  if (amount < 0) return 'neg'
  if (amount > 0) return 'pos'
  return ''
}
