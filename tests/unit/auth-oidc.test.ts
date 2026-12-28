import { describe, expect, test } from 'bun:test'
import {
  base64UrlDecodeString,
  base64UrlEncodeString,
  base64UrlToBytes,
  bytesToBase64Url,
  normalizeNextPath,
  pkceChallenge,
  randomToken,
  sha256Hex,
  timingSafeEqualText,
} from '@/server/auth/crypto'
import {
  parseCookieHeader,
  readCookie,
  serializeCookie,
  clearCookie,
} from '@/server/auth/cookies'
import { OidcError, validateIdTokenClaims } from '@/server/auth/oidc'
import {
  DEFAULT_GOOGLE_AUTH_ENDPOINT,
  DEFAULT_GOOGLE_JWKS_ENDPOINT,
  DEFAULT_GOOGLE_TOKEN_ENDPOINT,
} from '@/shared/auth'

const NOW_MS = Date.UTC(2026, 11, 28, 10, 0, 0)

function validClaims(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    iss: 'https://accounts.google.com',
    aud: 'client-123.apps.googleusercontent.com',
    sub: 'google-sub-1',
    email: 'Owner@Example.Test',
    email_verified: true,
    name: 'Raka Owner',
    picture: 'https://lh3.googleusercontent.com/a/avatar',
    nonce: 'nonce-abc',
    iat: Math.floor(NOW_MS / 1000) - 5,
    exp: Math.floor(NOW_MS / 1000) + 3600,
    ...overrides,
  }
}

const EXPECTED = { clientId: 'client-123.apps.googleusercontent.com', nonce: 'nonce-abc', nowMs: NOW_MS }

function expectOidcReason(fn: () => unknown, reason: string): void {
  try {
    fn()
    throw new Error('Expected OidcError')
  } catch (error) {
    expect(error).toBeInstanceOf(OidcError)
    expect((error as OidcError).reason).toBe(reason)
  }
}

describe('PKCE and token crypto helpers', () => {
  test('pkceChallenge matches the RFC 7636 S256 test vector', async () => {
    const verifier = 'dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk'
    expect(await pkceChallenge(verifier)).toBe('E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM')
  })

  test('sha256Hex matches known digests and random tokens are base64url', async () => {
    expect(await sha256Hex('abc')).toBe(
      'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
    )
    const token = randomToken(32)
    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/)
    expect(randomToken(32)).not.toBe(token)
  })

  test('base64url roundtrips UTF-8 text and bytes without padding', () => {
    const encoded = base64UrlEncodeString('AzBudget — Rp1.000.000 ✓')
    expect(encoded).not.toMatch(/[+/=]/)
    expect(base64UrlDecodeString(encoded)).toBe('AzBudget — Rp1.000.000 ✓')
    expect(bytesToBase64Url(base64UrlToBytes(encoded))).toBe(encoded)
    expect(() => base64UrlToBytes('not*valid')).toThrow()
  })

  test('timingSafeEqualText compares equal-length and different-length strings', () => {
    expect(timingSafeEqualText('abc', 'abc')).toBe(true)
    expect(timingSafeEqualText('abc', 'abd')).toBe(false)
    expect(timingSafeEqualText('abc', 'abcd')).toBe(false)
    expect(timingSafeEqualText('', '')).toBe(true)
  })
})

describe('normalizeNextPath', () => {
  test('keeps safe relative paths and query strings', () => {
    expect(normalizeNextPath('/budget')).toBe('/budget')
    expect(normalizeNextPath('/invite/abc?x=1#top')).toBe('/invite/abc?x=1#top')
    expect(normalizeNextPath(undefined)).toBe('/')
    expect(normalizeNextPath(null)).toBe('/')
    expect(normalizeNextPath('')).toBe('/')
  })

  test('rejects absolute URLs, protocol-relative paths, backslashes, and control characters', () => {
    expect(normalizeNextPath('https://evil.example')).toBe('/')
    expect(normalizeNextPath('//evil.example/path')).toBe('/')
    expect(normalizeNextPath('/\\evil.example')).toBe('/')
    expect(normalizeNextPath('/ok\nLocation: evil')).toBe('/')
    expect(normalizeNextPath(`/${'a'.repeat(600)}`)).toBe('/')
    expect(normalizeNextPath('javascript:alert(1)')).toBe('/')
  })
})

describe('session cookie helpers', () => {
  test('parse and read cookies from request headers', () => {
    const request = new Request('http://localhost/', {
      headers: { cookie: 'a=1; azbudget_session=abc%3Ddef; empty=; malformed' },
    })
    expect(parseCookieHeader(request.headers.get('cookie'))).toEqual({
      a: '1',
      azbudget_session: 'abc=def',
      empty: '',
    })
    expect(readCookie(request, 'azbudget_session')).toBe('abc=def')
    expect(readCookie(request, 'empty')).toBeNull()
    expect(readCookie(request, 'missing')).toBeNull()
  })

  test('serializeCookie sets HttpOnly, SameSite, Path, Max-Age, and optional Secure', () => {
    const secure = serializeCookie('azbudget_session', 'tok en', {
      maxAgeSeconds: 3600,
      secure: true,
      sameSite: 'Lax',
      path: '/',
    })
    expect(secure).toContain('azbudget_session=tok%20en')
    expect(secure).toContain('Path=/')
    expect(secure).toContain('Max-Age=3600')
    expect(secure).toContain('HttpOnly')
    expect(secure).toContain('SameSite=Lax')
    expect(secure).toContain('Secure')
    expect(clearCookie('azbudget_session', false)).toContain('Max-Age=0')
    expect(clearCookie('azbudget_session', false)).not.toContain('Secure')
  })
})

describe('Google ID token claim validation', () => {
  test('accepts valid Google claims and normalizes identity', () => {
    const identity = validateIdTokenClaims(validClaims(), EXPECTED)
    expect(identity).toEqual({
      issuer: 'https://accounts.google.com',
      subject: 'google-sub-1',
      email: 'owner@example.test',
      name: 'Raka Owner',
      avatarUrl: 'https://lh3.googleusercontent.com/a/avatar',
    })
  })

  test('accepts both Google issuers, array audiences, and missing optional profile fields', () => {
    const legacy = validateIdTokenClaims(
      validClaims({
        iss: 'accounts.google.com',
        aud: ['other-client', 'client-123.apps.googleusercontent.com'],
        name: '',
        picture: 'http://example.test/a.png',
        email_verified: undefined,
      }),
      EXPECTED,
    )
    expect(legacy.issuer).toBe('https://accounts.google.com')
    expect(legacy.email).toBe('owner@example.test')
    expect(legacy.name).toBe('owner')

    const noPicture = validateIdTokenClaims(validClaims({ picture: 'javascript:alert(1)' }), EXPECTED)
    expect(noPicture.avatarUrl).toBeNull()
  })

  test('rejects issuer, audience, expiry, issue time, nonce, subject, email, and unverified email', () => {
    expectOidcReason(() => validateIdTokenClaims(validClaims({ iss: 'https://evil.example' }), EXPECTED), 'id_token_issuer')
    expectOidcReason(() => validateIdTokenClaims(validClaims({ aud: 'another-client' }), EXPECTED), 'id_token_audience')
    expectOidcReason(() => validateIdTokenClaims(validClaims({ aud: [] }), EXPECTED), 'id_token_audience')
    expectOidcReason(
      () => validateIdTokenClaims(validClaims({ exp: Math.floor(NOW_MS / 1000) - 120 }), EXPECTED),
      'id_token_expired',
    )
    expectOidcReason(
      () => validateIdTokenClaims(validClaims({ iat: Math.floor(NOW_MS / 1000) + 600 }), EXPECTED),
      'id_token_issued_at',
    )
    expectOidcReason(() => validateIdTokenClaims(validClaims({ nonce: 'other' }), EXPECTED), 'id_token_nonce')
    expectOidcReason(() => validateIdTokenClaims(validClaims({ sub: '' }), EXPECTED), 'id_token_subject')
    expectOidcReason(() => validateIdTokenClaims(validClaims({ email: 'not-an-email' }), EXPECTED), 'id_token_email')
    expectOidcReason(
      () => validateIdTokenClaims(validClaims({ email_verified: false }), EXPECTED),
      'id_token_email',
    )
  })

  test('documents the default Google endpoints', () => {
    expect(DEFAULT_GOOGLE_AUTH_ENDPOINT).toBe('https://accounts.google.com/o/oauth2/v2/auth')
    expect(DEFAULT_GOOGLE_TOKEN_ENDPOINT).toBe('https://oauth2.googleapis.com/token')
    expect(DEFAULT_GOOGLE_JWKS_ENDPOINT).toBe('https://www.googleapis.com/oauth2/v3/certs')
  })
})
