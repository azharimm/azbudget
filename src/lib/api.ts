import { ERROR_MESSAGES_ID, type ApiErrorBody, type ErrorCode } from '@/shared/errors'

/** Error thrown by `apiFetch` for non-2xx Worker responses. */
export class ApiClientError extends Error {
  readonly code: ErrorCode | string
  readonly status: number
  readonly details: Record<string, unknown>

  constructor(
    code: ErrorCode | string,
    message: string,
    status: number,
    details: Record<string, unknown> = {},
  ) {
    super(message)
    this.name = 'ApiClientError'
    this.code = code
    this.status = status
    this.details = details
  }
}

export interface ApiFetchOptions extends Omit<RequestInit, 'body'> {
  /** Plain JSON body; the client sets Content-Type and serializes it. */
  body?: unknown
}

export const SESSION_INVALID_EVENT = 'azbudget:session-invalid'

function dispatchSessionInvalid(code: string): void {
  if (typeof window === 'undefined') return
  window.dispatchEvent(new CustomEvent(SESSION_INVALID_EVENT, { detail: { code } }))
}

/** Fetch wrapper for the same-origin Worker API with the shared error envelope. */
export async function apiFetch<T>(path: string, options: ApiFetchOptions = {}): Promise<T> {
  const { body, headers: inputHeaders, ...init } = options
  const headers = new Headers(inputHeaders)
  headers.set('Accept', 'application/json')
  let serializedBody: string | undefined
  if (body !== undefined) {
    headers.set('Content-Type', 'application/json')
    serializedBody = JSON.stringify(body)
  }

  const response = await fetch(path, {
    ...init,
    headers,
    body: serializedBody,
    credentials: 'same-origin',
    cache: 'no-store',
  })

  let payload: unknown = null
  const text = await response.text()
  if (text) {
    try {
      payload = JSON.parse(text) as unknown
    } catch {
      payload = null
    }
  }

  if (!response.ok) {
    const envelope = (payload as Partial<ApiErrorBody> | null)?.error
    const code = envelope?.code ?? 'INTERNAL_ERROR'
    const apiError = new ApiClientError(
      code,
      envelope?.message ?? ERROR_MESSAGES_ID.INTERNAL_ERROR,
      response.status,
      envelope?.details ?? {},
    )
    if (response.status === 401 && (code === 'UNAUTHENTICATED' || code === 'SESSION_EXPIRED')) {
      dispatchSessionInvalid(code)
    }
    throw apiError
  }

  return payload as T
}

function firstValidationIssueMessage(details: Record<string, unknown>): string | null {
  const issues = details.issues
  if (!Array.isArray(issues)) return null
  for (const issue of issues) {
    if (issue && typeof issue === 'object' && 'message' in issue) {
      const message = (issue as { message?: unknown }).message
      if (typeof message === 'string' && message.trim()) return message
    }
  }
  return null
}

/** Indonesian client copy derived from a stable error code, never raw server text. */
export function errorMessage(error: unknown, overrides: Partial<Record<string, string>> = {}): string {
  if (error instanceof ApiClientError) {
    const override = overrides[error.code]
    if (override) return override
    if (error.code === 'VALIDATION_ERROR') {
      const issue = firstValidationIssueMessage(error.details)
      if (issue) return issue
    }
    if (error.code in ERROR_MESSAGES_ID) {
      return ERROR_MESSAGES_ID[error.code as ErrorCode]
    }
    return ERROR_MESSAGES_ID.INTERNAL_ERROR
  }
  if (error instanceof TypeError) {
    return 'Tidak dapat terhubung ke server. Periksa koneksi lalu coba lagi.'
  }
  return ERROR_MESSAGES_ID.INTERNAL_ERROR
}

/** Copies text with the async Clipboard API and a legacy fallback for non-secure contexts. */
export async function copyText(text: string): Promise<boolean> {
  try {
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text)
      return true
    }
  } catch {
    // Fall through to the legacy textarea copy.
  }
  if (typeof document === 'undefined') return false
  try {
    const textarea = document.createElement('textarea')
    textarea.value = text
    textarea.setAttribute('readonly', '')
    textarea.style.position = 'fixed'
    textarea.style.opacity = '0'
    document.body.appendChild(textarea)
    textarea.select()
    const ok = document.execCommand('copy')
    document.body.removeChild(textarea)
    return ok
  } catch {
    return false
  }
}
