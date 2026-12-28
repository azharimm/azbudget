/** Indonesian date/month labels for UI (UTC-safe for YYYY-MM and YYYY-MM-DD strings). */

const MONTHS_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'Mei', 'Jun', 'Jul', 'Agu', 'Sep', 'Okt', 'Nov', 'Des']
const MONTHS_LONG = [
  'Januari',
  'Februari',
  'Maret',
  'April',
  'Mei',
  'Juni',
  'Juli',
  'Agustus',
  'September',
  'Oktober',
  'November',
  'Desember',
]

function parseParts(value: string | null | undefined): { year: number; month: number; day: number } | null {
  if (!value) return null
  const match = /^(\d{4})-(\d{2})(?:-(\d{2}))?/.exec(value)
  if (!match) return null
  const year = Number(match[1])
  const month = Number(match[2])
  const day = match[3] ? Number(match[3]) : 1
  if (!Number.isInteger(year) || !Number.isInteger(month) || month < 1 || month > 12) return null
  if (!Number.isInteger(day) || day < 1 || day > 31) return null
  return { year, month, day }
}

export function formatMonthLabel(month: string | null | undefined): string {
  const parts = parseParts(month)
  if (!parts) return month ?? ''
  return `${MONTHS_LONG[parts.month - 1]} ${parts.year}`
}

export function formatMonthShort(month: string | null | undefined): string {
  const parts = parseParts(month)
  if (!parts) return month ?? ''
  return `${MONTHS_SHORT[parts.month - 1]} ${parts.year}`
}

export function formatDateShort(date: string | null | undefined): string {
  const parts = parseParts(date)
  if (!parts) return date ?? ''
  return `${parts.day} ${MONTHS_SHORT[parts.month - 1]} ${parts.year}`
}

export function formatDateShortNoYear(date: string | null | undefined): string {
  const parts = parseParts(date)
  if (!parts) return date ?? ''
  return `${parts.day} ${MONTHS_SHORT[parts.month - 1]}`
}

export function formatDateTime(dateIso: string | null | undefined, timeZone?: string): string {
  if (!dateIso) return ''
  const date = new Date(dateIso)
  if (Number.isNaN(date.getTime())) return dateIso
  try {
    return new Intl.DateTimeFormat('id-ID', {
      day: 'numeric',
      month: 'short',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      ...(timeZone ? { timeZone } : {}),
    }).format(date)
  } catch {
    return new Intl.DateTimeFormat('id-ID', {
      day: 'numeric',
      month: 'short',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    }).format(date)
  }
}

export function nextMonthOf(month: string): string {
  const parts = parseParts(month)
  if (!parts) return month
  const year = parts.month === 12 ? parts.year + 1 : parts.year
  const monthNumber = parts.month === 12 ? 1 : parts.month + 1
  return `${year}-${String(monthNumber).padStart(2, '0')}`
}

export function prevMonthOf(month: string): string {
  const parts = parseParts(month)
  if (!parts) return month
  const year = parts.month === 1 ? parts.year - 1 : parts.year
  const monthNumber = parts.month === 1 ? 12 : parts.month - 1
  return `${year}-${String(monthNumber).padStart(2, '0')}`
}
