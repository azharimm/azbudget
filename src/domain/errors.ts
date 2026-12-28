/**
 * Domain error helpers. All money-rule violations use the shared AppError
 * contract so API routes can map them to the same JSON envelope.
 */
export {
  AppError,
  ERROR_CODES,
  ERROR_HTTP_STATUS,
  ERROR_MESSAGES_ID,
  isAppError,
} from '../shared/errors'
export type { ApiErrorBody, ErrorCode } from '../shared/errors'

import { AppError } from '../shared/errors'

export function validationError(message: string, details: Record<string, unknown> = {}): AppError {
  return new AppError('VALIDATION_ERROR', message, details)
}

export function periodClosedError(message = 'Period is closed', details: Record<string, unknown> = {}): AppError {
  return new AppError('PERIOD_CLOSED', message, details)
}

export function modeLockedError(message = 'Item mode is locked', details: Record<string, unknown> = {}): AppError {
  return new AppError('MODE_LOCKED', message, details)
}

export function conflictError(message = 'Revision conflict', details: Record<string, unknown> = {}): AppError {
  return new AppError('CONFLICT', message, details)
}

export function negativeRealizationError(
  message = 'Pocket report produces a negative realization',
  details: Record<string, unknown> = {},
): AppError {
  return new AppError('NEGATIVE_REALIZATION', message, details)
}

export function insufficientBalanceError(
  message = 'Insufficient available balance',
  details: Record<string, unknown> = {},
): AppError {
  return new AppError('INSUFFICIENT_BALANCE', message, details)
}

export function notFoundError(message = 'Resource not found', details: Record<string, unknown> = {}): AppError {
  return new AppError('NOT_FOUND', message, details)
}
