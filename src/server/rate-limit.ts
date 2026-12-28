/**
 * D1-backed fixed-window rate limiter for unauthenticated / sensitive
 * endpoints (Google sign-in, invitation preview, invitation accept).
 * Keys are SHA-256 hashes so raw IP addresses are not persisted.
 */
import { AppError } from '../shared/errors'
import { sha256Hex } from './auth/crypto'

export interface RateLimitOptions {
  scope: string
  identifier: string
  max: number
  windowSeconds: number
  nowMs?: number
}

/** Best-effort client IP from Cloudflare / proxy headers. */
export function clientIdentifier(request: Request): string {
  const cf = request.headers.get('cf-connecting-ip')
  if (cf && cf.trim()) return cf.trim()
  const forwarded = request.headers.get('x-forwarded-for')
  if (forwarded) {
    const first = forwarded.split(',')[0]?.trim()
    if (first) return first
  }
  const realIp = request.headers.get('x-real-ip')
  if (realIp && realIp.trim()) return realIp.trim()
  return 'local'
}

export function readRateLimitMax(value: string | undefined, fallback: number): number {
  if (!value) return fallback
  const parsed = Number.parseInt(value, 10)
  if (!Number.isFinite(parsed) || parsed < 1) return fallback
  return Math.min(parsed, 100_000)
}

export async function enforceRateLimit(db: D1Database, options: RateLimitOptions): Promise<void> {
  const nowMs = options.nowMs ?? Date.now()
  const windowMs = options.windowSeconds * 1000
  const windowStart = Math.floor(nowMs / windowMs) * windowMs
  const expiresAt = windowStart + windowMs
  const key = await sha256Hex(`ratelimit:${options.scope}:${options.identifier}`)

  const row = await db
    .prepare(
      `INSERT INTO rate_limits (key, window_start, count, expires_at)
       VALUES (?, ?, 1, ?)
       ON CONFLICT(key) DO UPDATE SET
         count = CASE WHEN rate_limits.window_start = excluded.window_start THEN rate_limits.count + 1 ELSE 1 END,
         window_start = excluded.window_start,
         expires_at = excluded.expires_at
       RETURNING count, window_start, expires_at`,
    )
    .bind(key, windowStart, expiresAt)
    .first<{ count: number; window_start: number; expires_at: number }>()

  const count = Number(row?.count ?? 1)
  if (count > options.max) {
    const retryAfterSeconds = Math.max(1, Math.ceil((Number(row?.expires_at ?? expiresAt) - nowMs) / 1000))
    throw new AppError('RATE_LIMITED', 'Too many attempts. Please wait and try again.', {
      retryAfterSeconds,
    })
  }
}
