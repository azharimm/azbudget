/**
 * Period, date, freshness, and closed-month rules (PRD §10, FR-03, FR-04, FR-09).
 * Dates are `YYYY-MM-DD` strings in the household's timezone; months are
 * `YYYY-MM`. Lexicographic comparison is chronological for both formats.
 */
import { DAY_MS, STALE_REPORT_THRESHOLD_DAYS } from '../shared/constants'
import { isValidDateString, isValidMonthString, monthOfDate } from '../shared/calendar'
import { periodClosedError, validationError } from './errors'

export { isValidDateString, isValidMonthString, monthOfDate } from '../shared/calendar'

export type PeriodStatusLike = 'draft' | 'active' | 'closed'

export function compareDateStrings(left: string, right: string): -1 | 0 | 1 {
  assertDate(left)
  assertDate(right)
  if (left < right) return -1
  if (left > right) return 1
  return 0
}

function assertDate(date: string): string {
  if (!isValidDateString(date)) {
    throw validationError('Date must be a valid YYYY-MM-DD calendar date', { date })
  }
  return date
}

function assertMonth(month: string): string {
  if (!isValidMonthString(month)) {
    throw validationError('Month must be a valid YYYY-MM value', { month })
  }
  return month
}

/** Today's date (`YYYY-MM-DD`) in the given IANA timezone. */
export function todayInTimeZone(timeZone: string, now: Date = new Date()): string {
  let parts: Intl.DateTimeFormatPart[]
  try {
    parts = new Intl.DateTimeFormat('en-US', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).formatToParts(now)
  } catch {
    throw validationError('Invalid IANA timezone', { timeZone })
  }
  const pick = (type: Intl.DateTimeFormatPartTypes) => parts.find((part) => part.type === type)?.value ?? ''
  return `${pick('year')}-${pick('month')}-${pick('day')}`
}

export function addMonths(month: string, delta: number): string {
  assertMonth(month)
  if (!Number.isInteger(delta)) throw validationError('Month delta must be an integer', { delta })
  const year = Number(month.slice(0, 4))
  const monthIndex = Number(month.slice(5, 7)) - 1 + delta
  const nextYear = year + Math.floor(monthIndex / 12)
  const nextMonth = ((monthIndex % 12) + 12) % 12
  if (nextYear < 1 || nextYear > 9999) {
    throw validationError('Resulting month is out of range', { month, delta })
  }
  return `${String(nextYear).padStart(4, '0')}-${String(nextMonth + 1).padStart(2, '0')}`
}

export function previousMonth(month: string): string {
  return addMonths(month, -1)
}

export function nextMonth(month: string): string {
  return addMonths(month, 1)
}

export function daysInMonth(month: string): number {
  assertMonth(month)
  const year = Number(month.slice(0, 4))
  const monthNumber = Number(month.slice(5, 7))
  return new Date(Date.UTC(year, monthNumber, 0)).getUTCDate()
}

/** Inclusive first/last date of a month, plus the first date of the next month. */
export function monthBounds(month: string): { start: string; end: string; nextStart: string } {
  assertMonth(month)
  const lastDay = daysInMonth(month)
  const next = nextMonth(month)
  return {
    start: `${month}-01`,
    end: `${month}-${String(lastDay).padStart(2, '0')}`,
    nextStart: `${next}-01`,
  }
}

export function monthEndDate(month: string): string {
  return monthBounds(month).end
}

/** Whole-day difference (to - from); can be negative. */
export function daysBetweenDates(from: string, to: string): number {
  assertDate(from)
  assertDate(to)
  const fromMs = Date.UTC(Number(from.slice(0, 4)), Number(from.slice(5, 7)) - 1, Number(from.slice(8, 10)))
  const toMs = Date.UTC(Number(to.slice(0, 4)), Number(to.slice(5, 7)) - 1, Number(to.slice(8, 10)))
  return Math.round((toMs - fromMs) / DAY_MS)
}

export function isFutureDate(date: string, today: string): boolean {
  return compareDateStrings(date, today) === 1
}

export function isTodayOrPast(date: string, today: string): boolean {
  return compareDateStrings(date, today) <= 0
}

/** A record dated after `today` is a plan/draft and never counted as realization. */
export function resolveEventStatus(params: { occurredOn: string; today: string }): 'posted' | 'scheduled' {
  return isFutureDate(params.occurredOn, params.today) ? 'scheduled' : 'posted'
}

export function isCountedStatus(status: string): boolean {
  return status === 'posted'
}

/** Throws PERIOD_CLOSED when the period is closed; draft and active are mutable. */
export function assertPeriodOpen(status: PeriodStatusLike, details: Record<string, unknown> = {}): void {
  if (status === 'closed') {
    throw periodClosedError('Period is closed and rejects mutations', details)
  }
}

/**
 * Changing an event date must not touch a closed month (old or new).
 * Returns the old/new month keys after validating both periods.
 */
export function assertDateChangeAllowed(params: {
  fromDate: string
  toDate: string
  statusByMonth: Readonly<Record<string, PeriodStatusLike | undefined>>
}): { fromMonth: string; toMonth: string } {
  const fromMonth = monthOfDate(assertDate(params.fromDate))
  const toMonth = monthOfDate(assertDate(params.toDate))
  for (const month of new Set([fromMonth, toMonth])) {
    const status = params.statusByMonth[month]
    if (status === 'closed') {
      throw periodClosedError('Event date change touches a closed period', { month })
    }
  }
  return { fromMonth, toMonth }
}

/** 'Perlu diperbarui' when more than 7 days have passed since the report was input. */
export function isReportStale(inputAtIso: string, nowIso: string): boolean {
  const inputAt = Date.parse(inputAtIso)
  const now = Date.parse(nowIso)
  if (Number.isNaN(inputAt) || Number.isNaN(now)) {
    throw validationError('Freshness check requires valid timestamps', { inputAtIso, nowIso })
  }
  return now - inputAt > STALE_REPORT_THRESHOLD_DAYS * DAY_MS
}

export interface ReportFreshness {
  ageMs: number
  ageDays: number
  stale: boolean
  /** Client copy key: 'stale' renders "Perlu diperbarui". */
  label: 'fresh' | 'stale'
}

export function reportFreshness(inputAtIso: string, nowIso: string): ReportFreshness {
  const inputAt = Date.parse(inputAtIso)
  const now = Date.parse(nowIso)
  if (Number.isNaN(inputAt) || Number.isNaN(now)) {
    throw validationError('Freshness check requires valid timestamps', { inputAtIso, nowIso })
  }
  const ageMs = Math.max(0, now - inputAt)
  const stale = ageMs > STALE_REPORT_THRESHOLD_DAYS * DAY_MS
  return {
    ageMs,
    ageDays: Math.floor(ageMs / DAY_MS),
    stale,
    label: stale ? 'stale' : 'fresh',
  }
}
