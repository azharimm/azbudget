/**
 * Calendar primitives shared by Zod schemas and the pure domain layer.
 * Dates are plain `YYYY-MM-DD` strings; months are `YYYY-MM` strings.
 */
import { DATE_PATTERN, MONTH_PATTERN } from './constants'

export function isValidMonthString(value: string): boolean {
  return MONTH_PATTERN.test(value)
}

/** Checks shape and real calendar day (rejects 2026-02-30, 2026-13-01, ...). */
export function isValidDateString(value: string): boolean {
  const match = DATE_PATTERN.exec(value)
  if (!match) return false
  const year = Number(value.slice(0, 4))
  const month = Number(value.slice(5, 7))
  const day = Number(value.slice(8, 10))
  if (month < 1 || month > 12 || day < 1) return false
  const daysInMonth = new Date(Date.UTC(year, month, 0)).getUTCDate()
  return day <= daysInMonth
}

/** Month key (`YYYY-MM`) for a validated date string. */
export function monthOfDate(date: string): string {
  return date.slice(0, 7)
}

export function isValidIanaTimeZone(value: string): boolean {
  if (!/^[A-Za-z_]+(?:\/[A-Za-z0-9_+-]+)*$/.test(value) || value.length > 64) return false
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: value })
    return true
  } catch {
    return false
  }
}

/** Local calendar date (`YYYY-MM-DD`) for a timestamp in an IANA timezone. */
export function dateInTimeZone(nowMs: number, timeZone: string): string {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(new Date(nowMs))
  const get = (type: string) => parts.find((part) => part.type === type)?.value ?? ''
  return `${get('year')}-${get('month')}-${get('day')}`
}

/** Local month key (`YYYY-MM`) for a timestamp in an IANA timezone. */
export function monthInTimeZone(nowMs: number, timeZone: string): string {
  return dateInTimeZone(nowMs, timeZone).slice(0, 7)
}
