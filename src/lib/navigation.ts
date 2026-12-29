export type NavKey =
  | 'ringkasan'
  | 'budget'
  | 'tujuan'
  | 'rekening'
  | 'transaksi'
  | 'review'
  | 'sinkron'
  | 'riwayat'
  | 'pengaturan'

export type NavPath =
  | '/'
  | '/budget'
  | '/tujuan'
  | '/rekening'
  | '/riwayat'
  | '/pengaturan'

export interface NavItem {
  key: NavKey
  to: NavPath
  icon: string
  label: string
  search?: Record<string, string>
}

/** 4 main tabs matching `azbudget-design` (`TABS`). */
export const MAIN_TABS: readonly NavItem[] = [
  { key: 'ringkasan', to: '/', icon: 'house', label: 'Ringkasan' },
  { key: 'budget', to: '/budget', icon: 'chart-pie', label: 'Budget' },
  { key: 'tujuan', to: '/tujuan', icon: 'target', label: 'Tujuan' },
  { key: 'rekening', to: '/rekening', icon: 'wallet', label: 'Rekening & Aset' },
]

/** Secondary links in desktop sidebar (`EXTRA`). */
export const SIDEBAR_EXTRA: readonly NavItem[] = [
  { key: 'transaksi', to: '/riwayat', icon: 'receipt', label: 'Riwayat transaksi' },
  { key: 'review', to: '/budget', icon: 'clipboard-check', label: 'Review bulan', search: { tab: 'review' } },
  { key: 'sinkron', to: '/pengaturan', icon: 'refresh-cw', label: 'Sinkronisasi', search: { section: 'sinkron' } },
  { key: 'riwayat', to: '/pengaturan', icon: 'history', label: 'Riwayat perubahan', search: { section: 'riwayat' } },
]

export const SETTINGS_SECTION_TITLES: Record<string, string> = {
  anggota: 'Anggota',
  zona: 'Zona waktu & ruang',
  preferensi: 'Preferensi',
  ekspor: 'Ekspor & cadangan',
  impor: 'Impor cadangan',
  peta: 'Petakan spreadsheet',
  sinkron: 'Sinkronisasi',
  riwayat: 'Riwayat perubahan',
  privasi: 'Privasi',
  sesi: 'Sesi perangkat',
  'hapus-ruang': 'Hapus ruang keluarga',
  'hapus-akun': 'Hapus akun pribadi',
}

export function activeNavKey(
  pathname: string,
  search?: { tab?: string; section?: string },
): NavKey | null {
  if (pathname === '/') return 'ringkasan'
  if (pathname.startsWith('/budget')) {
    return search?.tab === 'review' ? 'review' : 'budget'
  }
  if (pathname.startsWith('/tujuan')) return 'tujuan'
  if (pathname.startsWith('/rekening')) return 'rekening'
  if (pathname.startsWith('/riwayat')) return 'transaksi'
  if (pathname.startsWith('/pengaturan')) {
    if (search?.section === 'sinkron') return 'sinkron'
    if (search?.section === 'riwayat') return 'riwayat'
    return 'pengaturan'
  }
  return null
}

export function pageTitleForPath(
  pathname: string,
  search?: { tab?: string; section?: string },
): { title: string; isMainTab: boolean; backTo?: NavPath } {
  if (pathname === '/') return { title: 'Ringkasan', isMainTab: true }
  if (pathname.startsWith('/budget')) return { title: 'Budget', isMainTab: true }
  if (pathname.startsWith('/tujuan')) return { title: 'Tujuan', isMainTab: true }
  if (pathname.startsWith('/rekening')) return { title: 'Rekening & Aset', isMainTab: true }
  if (pathname.startsWith('/riwayat')) return { title: 'Riwayat transaksi', isMainTab: false }
  if (pathname.startsWith('/catat')) return { title: 'Catat', isMainTab: false }
  if (pathname.startsWith('/ringkas')) return { title: 'Pembaruan ringkas', isMainTab: false }
  if (pathname.startsWith('/pengaturan')) {
    if (search?.section) {
      return {
        title: SETTINGS_SECTION_TITLES[search.section] ?? 'Pengaturan',
        isMainTab: false,
        backTo: '/pengaturan',
      }
    }
    return { title: 'Pengaturan', isMainTab: false }
  }
  return { title: 'AzBudget', isMainTab: false }
}
