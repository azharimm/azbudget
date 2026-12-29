export type NavKey = 'ringkasan' | 'budget' | 'catat' | 'ringkas' | 'tujuan' | 'rekening' | 'pengaturan'

export type NavPath = '/' | '/budget' | '/catat' | '/ringkas' | '/tujuan' | '/rekening' | '/pengaturan'

export interface NavItem {
  key: NavKey
  to: NavPath
  icon: string
  labelEn: string
  labelId: string
  mobileLabelEn?: string
  mobileLabelId?: string
}

export const SIDEBAR_ITEMS: readonly NavItem[] = [
  { key: 'ringkasan', to: '/', icon: 'layout-dashboard', labelEn: 'Summary', labelId: 'Ringkasan' },
  { key: 'budget', to: '/budget', icon: 'sliders-horizontal', labelEn: 'Budget', labelId: 'Budget' },
  { key: 'catat', to: '/catat', icon: 'receipt', labelEn: 'Record & History', labelId: 'Catat & Riwayat' },
  { key: 'ringkas', to: '/ringkas', icon: 'file-text', labelEn: 'Summary Reports', labelId: 'Laporan Ringkas' },
  { key: 'tujuan', to: '/tujuan', icon: 'target', labelEn: 'Goals', labelId: 'Tujuan' },
  { key: 'rekening', to: '/rekening', icon: 'wallet', labelEn: 'Accounts & Assets', labelId: 'Rekening & Aset' },
  { key: 'pengaturan', to: '/pengaturan', icon: 'settings', labelEn: 'Settings & Data', labelId: 'Pengaturan & Data' },
]

/** Five mobile bottom slots: Summary, Budget, + Record (centre FAB), Goals, Accounts. */
export const BOTTOM_ITEMS: readonly NavItem[] = [
  { key: 'ringkasan', to: '/', icon: 'layout-dashboard', labelEn: 'Summary', labelId: 'Ringkasan' },
  { key: 'budget', to: '/budget', icon: 'sliders-horizontal', labelEn: 'Budget', labelId: 'Budget' },
  {
    key: 'catat',
    to: '/catat',
    icon: 'plus',
    labelEn: 'Record',
    labelId: 'Catat',
    mobileLabelEn: 'Record',
    mobileLabelId: 'Catat',
  },
  { key: 'tujuan', to: '/tujuan', icon: 'target', labelEn: 'Goals', labelId: 'Tujuan' },
  {
    key: 'rekening',
    to: '/rekening',
    icon: 'wallet',
    labelEn: 'Accounts',
    labelId: 'Rekening',
    mobileLabelEn: 'Accounts',
    mobileLabelId: 'Rekening',
  },
]

export function activeNavKey(pathname: string): NavKey | null {
  if (pathname === '/') return 'ringkasan'
  for (const item of SIDEBAR_ITEMS) {
    if (item.to === '/') continue
    if (pathname === item.to || pathname.startsWith(`${item.to}/`)) return item.key
  }
  return null
}
