export interface TimezoneOption {
  value: string
  label: string
}

/** Indonesian zones offered in onboarding and household settings. */
export const TIMEZONE_OPTIONS: readonly TimezoneOption[] = [
  { value: 'Asia/Jakarta', label: 'Asia/Jakarta (WIB · Rupiah IDR)' },
  { value: 'Asia/Makassar', label: 'Asia/Makassar (WITA · Rupiah IDR)' },
  { value: 'Asia/Jayapura', label: 'Asia/Jayapura (WIT · Rupiah IDR)' },
]
