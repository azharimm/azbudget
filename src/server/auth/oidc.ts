/**
 * Google OpenID Connect (authorization code + PKCE).
 *
 * Security checks implemented here:
 * - authorization code exchanged only with the matching client + PKCE verifier
 * - ID token RS256 signature verified with Google JWKS
 * - issuer, audience, expiration, issued-at, and nonce validated
 * - only basic identity claims (sub, email, name, picture) are accepted
 */
import type { AppEnv } from '../env'
import {
  DEFAULT_GOOGLE_AUTH_ENDPOINT,
  DEFAULT_GOOGLE_JWKS_ENDPOINT,
  DEFAULT_GOOGLE_TOKEN_ENDPOINT,
  OAUTH_ISSUERS,
  type SessionUser,
} from '../../shared/auth'
import { base64UrlDecodeString, base64UrlToBytes } from './crypto'

export interface GoogleOidcConfig {
  clientId: string
  clientSecret: string
  authEndpoint: string
  tokenEndpoint: string
  jwksEndpoint: string
  redirectUri: string
  fetchImpl: typeof fetch
}

export interface GoogleOidcRuntime {
  clientId: string
  clientSecret: string
  authEndpoint: string
  tokenEndpoint: string
  jwksEndpoint: string
}

export class OidcError extends Error {
  readonly reason: string

  constructor(reason: string, message: string) {
    super(message)
    this.name = 'OidcError'
    this.reason = reason
  }
}

function envString(env: AppEnv, key: string): string | undefined {
  const value = (env as unknown as Record<string, unknown>)[key]
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : undefined
}

export function readGoogleOidcRuntime(env: AppEnv): GoogleOidcRuntime | null {
  const clientId = envString(env, 'GOOGLE_CLIENT_ID')
  const clientSecret = envString(env, 'GOOGLE_CLIENT_SECRET')
  if (!clientId || !clientSecret) return null
  return {
    clientId,
    clientSecret,
    authEndpoint: envString(env, 'GOOGLE_AUTH_ENDPOINT') ?? DEFAULT_GOOGLE_AUTH_ENDPOINT,
    tokenEndpoint: envString(env, 'GOOGLE_TOKEN_ENDPOINT') ?? DEFAULT_GOOGLE_TOKEN_ENDPOINT,
    jwksEndpoint: envString(env, 'GOOGLE_JWKS_ENDPOINT') ?? DEFAULT_GOOGLE_JWKS_ENDPOINT,
  }
}

export function buildGoogleAuthorizationUrl(
  runtime: GoogleOidcRuntime,
  params: { redirectUri: string; state: string; nonce: string; codeChallenge: string },
): string {
  const url = new URL(runtime.authEndpoint)
  url.searchParams.set('client_id', runtime.clientId)
  url.searchParams.set('redirect_uri', params.redirectUri)
  url.searchParams.set('response_type', 'code')
  url.searchParams.set('scope', 'openid email profile')
  url.searchParams.set('state', params.state)
  url.searchParams.set('nonce', params.nonce)
  url.searchParams.set('code_challenge', params.codeChallenge)
  url.searchParams.set('code_challenge_method', 'S256')
  url.searchParams.set('prompt', 'select_account')
  return url.toString()
}

export async function exchangeGoogleCode(
  runtime: GoogleOidcRuntime,
  params: { code: string; redirectUri: string; codeVerifier: string },
): Promise<{ idToken: string }> {
  const body = new URLSearchParams({
    code: params.code,
    client_id: runtime.clientId,
    client_secret: runtime.clientSecret,
    redirect_uri: params.redirectUri,
    grant_type: 'authorization_code',
    code_verifier: params.codeVerifier,
  })
  let response: Response
  try {
    response = await fetch(runtime.tokenEndpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
      body,
    })
  } catch {
    throw new OidcError('token_exchange_failed', 'Google token endpoint could not be reached.')
  }
  if (!response.ok) {
    throw new OidcError('token_exchange_failed', `Google token endpoint returned HTTP ${response.status}.`)
  }
  let payload: unknown
  try {
    payload = await response.json()
  } catch {
    throw new OidcError('token_exchange_failed', 'Google token endpoint returned invalid JSON.')
  }
  const idToken = (payload as { id_token?: unknown } | null)?.id_token
  if (typeof idToken !== 'string' || idToken.length === 0) {
    throw new OidcError('token_exchange_failed', 'Google token response did not include an ID token.')
  }
  return { idToken }
}

export interface GoogleJwk extends JsonWebKey {
  kid?: string
  alg?: string
  use?: string
}

interface JwksCacheEntry {
  keys: GoogleJwk[]
  expiresAt: number
}

const jwksCache = new Map<string, JwksCacheEntry>()

/** Test helper: forget cached JWKS documents. */
export function clearJwksCache(): void {
  jwksCache.clear()
}

async function loadJwks(
  runtime: GoogleOidcRuntime,
  nowMs: number,
  forceRefresh: boolean,
): Promise<GoogleJwk[]> {
  const cached = jwksCache.get(runtime.jwksEndpoint)
  if (!forceRefresh && cached && cached.expiresAt > nowMs) return cached.keys
  let response: Response
  try {
    response = await fetch(runtime.jwksEndpoint, { headers: { Accept: 'application/json' } })
  } catch {
    throw new OidcError('jwks_unavailable', 'Google signing keys could not be fetched.')
  }
  if (!response.ok) {
    throw new OidcError('jwks_unavailable', `Google signing keys returned HTTP ${response.status}.`)
  }
  let payload: unknown
  try {
    payload = await response.json()
  } catch {
    throw new OidcError('jwks_unavailable', 'Google signing keys returned invalid JSON.')
  }
  const keys = (payload as { keys?: unknown } | null)?.keys
  if (!Array.isArray(keys) || keys.length === 0) {
    throw new OidcError('jwks_unavailable', 'Google signing keys response was empty.')
  }
  const usable = keys.filter(
    (key): key is GoogleJwk =>
      typeof key === 'object' &&
      key !== null &&
      (key as { kty?: unknown }).kty === 'RSA' &&
      typeof (key as { kid?: unknown }).kid === 'string',
  )
  if (usable.length === 0) {
    throw new OidcError('jwks_unavailable', 'Google signing keys contained no usable RSA keys.')
  }
  jwksCache.set(runtime.jwksEndpoint, {
    keys: usable,
    expiresAt: nowMs + 60 * 60 * 1000,
  })
  return usable
}

interface DecodedJwt {
  header: Record<string, unknown>
  payload: Record<string, unknown>
  signingInput: string
  signature: Uint8Array
}

function decodeJwt(token: string): DecodedJwt {
  const parts = token.split('.')
  if (parts.length !== 3 || !parts[0] || !parts[1] || !parts[2]) {
    throw new OidcError('id_token_invalid', 'ID token is malformed.')
  }
  let header: unknown
  let payload: unknown
  try {
    header = JSON.parse(base64UrlDecodeString(parts[0]))
    payload = JSON.parse(base64UrlDecodeString(parts[1]))
  } catch {
    throw new OidcError('id_token_invalid', 'ID token could not be decoded.')
  }
  if (typeof header !== 'object' || header === null || Array.isArray(header)) {
    throw new OidcError('id_token_invalid', 'ID token header is invalid.')
  }
  if (typeof payload !== 'object' || payload === null || Array.isArray(payload)) {
    throw new OidcError('id_token_invalid', 'ID token payload is invalid.')
  }
  return {
    header: header as Record<string, unknown>,
    payload: payload as Record<string, unknown>,
    signingInput: `${parts[0]}.${parts[1]}`,
    signature: base64UrlToBytes(parts[2]),
  }
}

export interface IdTokenExpectations {
  clientId: string
  nonce: string
  nowMs: number
}

/** Validates Google ID token claims. Signature verification happens separately. */
export function validateIdTokenClaims(
  payload: Record<string, unknown>,
  expected: IdTokenExpectations,
): {
  issuer: string
  subject: string
  email: string
  name: string
  avatarUrl: string | null
} {
  const issuer = typeof payload.iss === 'string' ? payload.iss : null
  if (!issuer || !(OAUTH_ISSUERS as readonly string[]).includes(issuer)) {
    throw new OidcError('id_token_issuer', 'ID token issuer is not Google.')
  }
  const audience = payload.aud
  const audienceOk =
    typeof audience === 'string'
      ? audience === expected.clientId
      : Array.isArray(audience) && audience.some((entry) => entry === expected.clientId)
  if (!audienceOk) {
    throw new OidcError('id_token_audience', 'ID token audience does not match this app.')
  }
  const nowSeconds = Math.floor(expected.nowMs / 1000)
  const expiresAt = typeof payload.exp === 'number' ? payload.exp : Number.NaN
  if (!Number.isFinite(expiresAt) || expiresAt + 60 < nowSeconds) {
    throw new OidcError('id_token_expired', 'ID token is expired.')
  }
  const issuedAt = typeof payload.iat === 'number' ? payload.iat : Number.NaN
  if (!Number.isFinite(issuedAt) || issuedAt - 300 > nowSeconds) {
    throw new OidcError('id_token_issued_at', 'ID token issue time is invalid.')
  }
  if (typeof payload.nonce !== 'string' || payload.nonce !== expected.nonce) {
    throw new OidcError('id_token_nonce', 'ID token nonce does not match this sign-in attempt.')
  }
  const subject = typeof payload.sub === 'string' ? payload.sub.trim() : ''
  if (!subject || subject.length > 255) {
    throw new OidcError('id_token_subject', 'ID token subject is missing.')
  }
  const email = typeof payload.email === 'string' ? payload.email.trim().toLowerCase() : ''
  if (!email || email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    throw new OidcError('id_token_email', 'ID token email is missing or invalid.')
  }
  if (payload.email_verified === false) {
    throw new OidcError('id_token_email', 'Google account email is not verified.')
  }
  const rawName = typeof payload.name === 'string' ? payload.name.trim().slice(0, 80) : ''
  const name = rawName || email.split('@')[0] || 'Anggota'
  const picture = typeof payload.picture === 'string' ? payload.picture.trim() : ''
  const avatarUrl = /^https?:\/\//i.test(picture) && picture.length <= 500 ? picture : null
  return {
    issuer: 'https://accounts.google.com',
    subject,
    email,
    name,
    avatarUrl,
  }
}

/**
 * Verifies an ID token end-to-end: decode, find matching JWKS key, verify
 * RS256 signature, and validate claims. Retries a forced JWKS refresh once if
 * the token references a key id that is not in cache (key rotation).
 */
export async function verifyGoogleIdToken(
  runtime: GoogleOidcRuntime,
  idToken: string,
  expected: IdTokenExpectations,
): Promise<{
  identity: { issuer: string; subject: string; email: string; name: string; avatarUrl: string | null }
}> {
  const decoded = decodeJwt(idToken)
  if (decoded.header.alg !== 'RS256') {
    throw new OidcError('id_token_alg', 'ID token algorithm must be RS256.')
  }
  const kid = typeof decoded.header.kid === 'string' ? decoded.header.kid : ''
  if (!kid) throw new OidcError('id_token_kid', 'ID token is missing a key id.')

  // Validate unsiged claims first so malformed tokens fail fast without a network call.
  const identity = validateIdTokenClaims(decoded.payload, expected)

  let keys = await loadJwks(runtime, expected.nowMs, false)
  let jwk = keys.find((key) => key.kid === kid)
  if (!jwk) {
    keys = await loadJwks(runtime, expected.nowMs, true)
    jwk = keys.find((key) => key.kid === kid)
  }
  if (!jwk) throw new OidcError('id_token_signature', 'ID token signing key was not found.')

  let cryptoKey: CryptoKey
  try {
    cryptoKey = await crypto.subtle.importKey(
      'jwk',
      jwk,
      { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
      false,
      ['verify'],
    )
  } catch {
    throw new OidcError('id_token_signature', 'ID token signing key could not be imported.')
  }
  let valid: boolean
  try {
    valid = await crypto.subtle.verify(
      'RSASSA-PKCS1-v1_5',
      cryptoKey,
      decoded.signature as unknown as BufferSource,
      new TextEncoder().encode(decoded.signingInput),
    )
  } catch {
    valid = false
  }
  if (!valid) throw new OidcError('id_token_signature', 'ID token signature is invalid.')
  return { identity }
}

/** Normalizes a database user into the public API shape. */
export function toSessionUser(row: {
  id: string
  email: string
  name: string
  avatarUrl: string | null
  locale: string
  theme: string
}): SessionUser {
  return {
    id: row.id,
    email: row.email,
    name: row.name,
    avatarUrl: row.avatarUrl,
    locale: row.locale,
    theme: row.theme,
  }
}
