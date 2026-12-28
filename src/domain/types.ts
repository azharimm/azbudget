/** Small runtime guards for shared enum values used by domain rules. */
import {
  ACCOUNT_STATUSES,
  ALLOCATION_STATUSES,
  EVENT_KINDS,
  EVENT_STATUSES,
  FUNDING_SOURCE_TYPES,
  GOAL_STATUSES,
  ITEM_KINDS,
  ITEM_MODES,
  PERIOD_STATUSES,
  REPORT_METHODS,
  REPORT_STATUSES,
} from '../shared/constants'

export type BudgetItemKindValue = (typeof ITEM_KINDS)[number]
export type ItemModeValue = (typeof ITEM_MODES)[number]
export type ReportMethodValue = (typeof REPORT_METHODS)[number]
export type ReportStatusValue = (typeof REPORT_STATUSES)[number]
export type PeriodStatusValue = (typeof PERIOD_STATUSES)[number]
export type EventKindValue = (typeof EVENT_KINDS)[number]
export type EventStatusValue = (typeof EVENT_STATUSES)[number]
export type AccountStatusValue = (typeof ACCOUNT_STATUSES)[number]
export type GoalStatusValue = (typeof GOAL_STATUSES)[number]
export type AllocationStatusValue = (typeof ALLOCATION_STATUSES)[number]
export type FundingSourceTypeValue = (typeof FUNDING_SOURCE_TYPES)[number]

function includes(values: readonly string[], value: string): boolean {
  return values.includes(value)
}

export function isItemKind(value: string): value is BudgetItemKindValue {
  return includes(ITEM_KINDS, value)
}

export function isItemMode(value: string): value is ItemModeValue {
  return includes(ITEM_MODES, value)
}

export function isReportMethod(value: string): value is ReportMethodValue {
  return includes(REPORT_METHODS, value)
}

export function isReportStatus(value: string): value is ReportStatusValue {
  return includes(REPORT_STATUSES, value)
}

export function isPeriodStatus(value: string): value is PeriodStatusValue {
  return includes(PERIOD_STATUSES, value)
}

export function isEventKind(value: string): value is EventKindValue {
  return includes(EVENT_KINDS, value)
}

export function isEventStatus(value: string): value is EventStatusValue {
  return includes(EVENT_STATUSES, value)
}

export function isAccountStatus(value: string): value is AccountStatusValue {
  return includes(ACCOUNT_STATUSES, value)
}

export function isGoalStatus(value: string): value is GoalStatusValue {
  return includes(GOAL_STATUSES, value)
}

export function isAllocationStatus(value: string): value is AllocationStatusValue {
  return includes(ALLOCATION_STATUSES, value)
}

export function isFundingSourceType(value: string): value is FundingSourceTypeValue {
  return includes(FUNDING_SOURCE_TYPES, value)
}
