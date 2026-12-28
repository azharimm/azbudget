/**
 * Security headers and log redaction helpers shared across Hono API routes,
 * Cloudflare Worker SSR HTML responses, and Queue/Cron lifecycle handlers.
 */
import { isSecureRequest } from './auth/cookies'

export const API_CSP =
  "default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'"

/**
 * Strict self-only CSP for HTML pages:
 * - No third-party scripts (Google OAuth uses full redirect, never GSI script)
 * - No external network hosts (`connect-src 'self'`), objects, or framing
 * - Allows inline bootstrap scripts emitted by ThemeProvider and TanStack Start
 */
export const DOCUMENT_CSP = [
  "default-src 'self'",
  "script-src 'self' 'unsafe-inline'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "font-src 'self'",
  "connect-src 'self'",
  "worker-src 'self'",
  "manifest-src 'self'",
  "object-src 'none'",
  "base-uri 'self'",
  "frame-ancestors 'none'",
  "form-action 'self'",
].join('; ')

export const PERMISSIONS_POLICY =
  'camera=(), microphone=(), geolocation=(), payment=(), usb=()'

/**
 * Strips emails, Bearer/session/OIDC tokens, cookie fragments, and monetary
 * figures before writing operational error logs (DEV_PLAN §9.1).
 */
export function redactLogText(input: string, maxLength = 140): string {
  const redacted = input
    .replaceAll(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, '[redacted-email]')
    .replaceAll(/Bearer\s+[A-Za-z0-9._~+/=-]+/gi, 'Bearer [redacted]')
    .replaceAll(/(?:cookie|session|token|secret|authorization)\s*[:=]\s*[^\s,;]+/gi, '[redacted-secret]')
    .replaceAll(/Rp\s*[\d.,]+/gi, '[redacted-amount]')
    .replaceAll(/\b[A-Za-z0-9_-]{24,}\b/g, '[redacted-token]')
    .replaceAll(/\s+/g, ' ')
    .trim()
  if (redacted.length <= maxLength) return redacted
  return `${redacted.slice(0, maxLength - 3)}...`
}

export function applySecurityHeaders(
  response: Response,
  request: Request,
  options: { kind: 'api' | 'document' | 'asset'; requestId?: string },
): Response {
  const headers = new Headers(response.headers)
  headers.set('X-Content-Type-Options', 'nosniff')
  headers.set('X-Frame-Options', 'DENY')
  headers.set('Referrer-Policy', 'strict-origin-when-cross-origin')
  headers.set('Permissions-Policy', PERMISSIONS_POLICY)
  if (options.kind !== 'asset') {
    headers.set('Cross-Origin-Opener-Policy', 'same-origin')
    headers.set(
      'Content-Security-Policy',
      options.kind === 'api' ? API_CSP : DOCUMENT_CSP,
    )
  }
  if (isSecureRequest(request)) {
    headers.set('Strict-Transport-Security', 'max-age=31536000; includeSubDomains')
  }
  if (options.requestId) {
    headers.set('X-Request-Id', options.requestId)
  }
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  })
}
