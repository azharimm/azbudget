/**
 * Validation limits and product defaults shared by API schemas, domain rules,
 * D1 constraints, and tests. Values follow DEV_PLAN §4.5 / PRD §10-§16.
 */
export const LIMITS = {
  /** Positive money amounts: 1 .. 999,999,999,999 Rupiah (integer). */
  amountMin: 1,
  amountMax: 999_999_999_999,
  nameMinLength: 1,
  nameMaxLength: 80,
  noteMaxLength: 500,
  /** Backup JSON file ceiling (10 MiB). */
  importMaxBytes: 10 * 1024 * 1024,
  /** Maximum operations accepted in one sync/push batch. */
  syncPushMaxOperations: 50,
  sessionTtlDays: 30,
  invitationTtlHours: 48,
  /** Reports older than this many days since input are labelled "Perlu diperbarui". */
  staleReportDays: 7,
  /** Maximum active members in one household (MVP). */
  maxHouseholdMembers: 2,
} as const

export const DEFAULTS = {
  timezone: 'Asia/Jakarta',
  currency: 'IDR',
  locale: 'id',
  theme: 'system',
} as const

export const CURRENCY_IDR = 'IDR'
export const LOCALE_ID = 'id'
export const STALE_REPORT_THRESHOLD_DAYS = LIMITS.staleReportDays
export const DAY_MS = 86_400_000

/** `YYYY-MM`, months 01-12. */
export const MONTH_PATTERN = /^\d{4}-(0[1-9]|1[0-2])$/
/** `YYYY-MM-DD` shape; calendar validity is checked separately. */
export const DATE_PATTERN = /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/
/** Canonical RFC 4122/9562 UUID (versions 1-8, variant 8/9/a/b). */
export const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i

export const MEMBER_ROLES = ['owner', 'member'] as const
export const MEMBER_STATUSES = ['active', 'left', 'removed'] as const
export const PERIOD_STATUSES = ['draft', 'active', 'closed'] as const
export const CLOSE_COMPLETENESS_VALUES = ['complete', 'incomplete'] as const
export const ITEM_KINDS = ['expense', 'allowance', 'goal_deposit'] as const
export const ITEM_MODES = ['detail', 'summary_total', 'summary_pocket'] as const
export const FUNDING_SOURCE_TYPES = ['account_transfer', 'new_income', 'external_unreconciled'] as const
export const REPORT_METHODS = ['total', 'pocket'] as const
export const REPORT_STATUSES = ['active', 'superseded', 'needs_review'] as const
export const ACCOUNT_TYPES = ['bank', 'investment', 'cash', 'ewallet'] as const
export const ACCOUNT_STATUSES = ['active', 'archived'] as const
export const EVENT_KINDS = [
  'income',
  'expense',
  'transfer',
  'refund',
  'adjustment',
  'asset_purchase',
  'liability_borrow',
  'liability_payment',
  'goal_use',
] as const
export const EVENT_STATUSES = ['posted', 'scheduled', 'void'] as const
export const ALLOCATION_STATUSES = ['active', 'released', 'used'] as const
export const ALLOCATION_EVENT_KINDS = ['allocate', 'release', 'use', 'transfer_in', 'transfer_out'] as const
export const GOAL_STATUSES = ['active', 'completed', 'archived'] as const
export const ASSET_STATUSES = ['active', 'archived'] as const
export const LIABILITY_STATUSES = ['active', 'archived'] as const
export const THEMES = ['light', 'dark', 'system'] as const
export const REVIEW_COMPLETENESS = ['complete', 'incomplete'] as const
