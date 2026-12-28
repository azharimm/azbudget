/**
 * Local fake Google OIDC provider for tests, `bun run preview`, and E2E.
 *
 * It implements the same authorization-code + PKCE + RS256 ID token flow the
 * real Google endpoints implement, so the Worker's production OIDC code path
 * is exercised end to end without ever enabling a login bypass. It is never
 * imported by the production Worker bundle.
 */
import { bytesToBase64Url, pkceChallenge, randomToken } from '../src/server/auth/crypto'

export interface FakeGoogleAccount {
  sub: string
  email: string
  name: string
  picture?: string
  emailVerified?: boolean
}

export interface FakeGoogleProviderOptions {
  clientId: string
  clientSecret: string
  baseUrl: string
  accounts: FakeGoogleAccount[]
  kid?: string
  now?: () => number
  idTokenTtlSeconds?: number
}

interface PendingAuthorization {
  account: FakeGoogleAccount
  redirectUri: string
  nonce: string
  codeChallenge: string
  expiresAt: number
}

export interface FakeGoogleProvider {
  readonly clientId: string
  readonly authorizationEndpoint: string
  readonly tokenEndpoint: string
  readonly jwksEndpoint: string
  readonly accounts: FakeGoogleAccount[]
  handle(request: Request): Promise<Response | null>
  reset(): void
}

function encodeJson(value: unknown): string {
  return bytesToBase64Url(new TextEncoder().encode(JSON.stringify(value)))
}

function escapeHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;')
}

export async function createFakeGoogleProvider(
  options: FakeGoogleProviderOptions,
): Promise<FakeGoogleProvider> {
  const now = options.now ?? (() => Date.now())
  const kid = options.kid ?? 'fake-google-key-1'
  const ttlSeconds = options.idTokenTtlSeconds ?? 3600
  const base = options.baseUrl.replace(/\/+$/u, '')
  const authorizationEndpoint = `${base}/__fake-google/auth`
  const tokenEndpoint = `${base}/__fake-google/token`
  const jwksEndpoint = `${base}/__fake-google/jwks`
  const codes = new Map<string, PendingAuthorization>()

  const keyPair = (await crypto.subtle.generateKey(
    {
      name: 'RSASSA-PKCS1-v1_5',
      modulusLength: 2048,
      publicExponent: new Uint8Array([1, 0, 1]),
      hash: 'SHA-256',
    },
    true,
    ['sign', 'verify'],
  )) as CryptoKeyPair
  const publicJwk = (await crypto.subtle.exportKey('jwk', keyPair.publicKey)) as JsonWebKey & {
    kid?: string
    alg?: string
    use?: string
  }
  publicJwk.kid = kid
  publicJwk.alg = 'RS256'
  publicJwk.use = 'sig'

  const signIdToken = async (claims: Record<string, unknown>): Promise<string> => {
    const header = encodeJson({ alg: 'RS256', typ: 'JWT', kid })
    const payload = encodeJson(claims)
    const signingInput = `${header}.${payload}`
    const signature = await crypto.subtle.sign(
      'RSASSA-PKCS1-v1_5',
      keyPair.privateKey,
      new TextEncoder().encode(signingInput),
    )
    return `${signingInput}.${bytesToBase64Url(new Uint8Array(signature))}`
  }

  const json = (body: unknown, status = 200): Response =>
    new Response(JSON.stringify(body), {
      status,
      headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
    })

  const handleAuthGet = (url: URL): Response => {
    const clientId = url.searchParams.get('client_id')
    const redirectUri = url.searchParams.get('redirect_uri')
    const state = url.searchParams.get('state') ?? ''
    const nonce = url.searchParams.get('nonce') ?? ''
    const codeChallenge = url.searchParams.get('code_challenge') ?? ''
    const challengeMethod = url.searchParams.get('code_challenge_method')
    if (clientId !== options.clientId) return json({ error: 'invalid_client' }, 400)
    if (!redirectUri) return json({ error: 'invalid_request', detail: 'redirect_uri required' }, 400)
    if (challengeMethod !== 'S256' || !codeChallenge) {
      return json({ error: 'invalid_request', detail: 'PKCE S256 required' }, 400)
    }

    const deny = url.searchParams.get('deny')
    if (deny) {
      const target = new URL(redirectUri)
      target.searchParams.set('error', 'access_denied')
      target.searchParams.set('state', state)
      return new Response(null, { status: 302, headers: { Location: target.toString() } })
    }

    const accountIndex = url.searchParams.get('account')
    if (accountIndex !== null) {
      const account = options.accounts[Number.parseInt(accountIndex, 10)]
      if (!account) return json({ error: 'invalid_request', detail: 'unknown account' }, 400)
      const code = randomToken(24)
      codes.set(code, {
        account,
        redirectUri,
        nonce,
        codeChallenge,
        expiresAt: now() + 120_000,
      })
      const target = new URL(redirectUri)
      target.searchParams.set('code', code)
      target.searchParams.set('state', state)
      return new Response(null, { status: 302, headers: { Location: target.toString() } })
    }

    const linkFor = (params: Record<string, string>): string => {
      const link = new URL(authorizationEndpoint)
      for (const [key, value] of url.searchParams.entries()) link.searchParams.set(key, value)
      for (const [key, value] of Object.entries(params)) link.searchParams.set(key, value)
      return escapeHtml(link.toString())
    }

    const accountLinks = options.accounts
      .map(
        (account, index) =>
          `<a class="account" data-testid="fake-google-account-${index}" href="${linkFor({ account: String(index) })}"><strong>${escapeHtml(account.name)}</strong><span>${escapeHtml(account.email)}</span></a>`,
      )
      .join('')
    const html = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Fake Google Sign-in (local/test only)</title>
<style>
body{font-family:system-ui,sans-serif;background:#f6f8fc;color:#111827;margin:0;display:grid;place-items:center;min-height:100vh;padding:24px}
.card{background:#fff;border:1px solid #e5e7eb;border-radius:20px;padding:28px;max-width:400px;width:100%;box-shadow:0 12px 32px rgba(15,23,42,.08)}
h1{font-size:22px;margin:0 0 6px}p{color:#6b7280;font-size:14px;margin:0 0 20px}
.account{display:flex;flex-direction:column;gap:2px;padding:12px 14px;border:1px solid #e5e7eb;border-radius:12px;margin-bottom:10px;text-decoration:none;color:inherit}
.account:hover{border-color:#2563eb;background:#eff6ff}.account span{font-size:13px;color:#6b7280}
.deny{display:inline-block;margin-top:8px;color:#6b7280;font-size:13px}
</style></head><body><main class="card" data-testid="fake-google-page">
<h1>Choose an account</h1><p>Local fake Google provider for AzBudget tests and preview only.</p>
${accountLinks}
<a class="deny" data-testid="fake-google-deny" href="${linkFor({ deny: '1' })}">Cancel / deny access</a>
</main></body></html>`
    return new Response(html, { status: 200, headers: { 'Content-Type': 'text/html; charset=utf-8' } })
  }

  const handleToken = async (request: Request): Promise<Response> => {
    let form: URLSearchParams
    const contentType = request.headers.get('content-type') ?? ''
    if (contentType.includes('application/json')) {
      const payload = (await request.json()) as Record<string, string>
      form = new URLSearchParams(payload)
    } else {
      form = new URLSearchParams(await request.text())
    }
    const get = (key: string) => form.get(key) ?? ''
    if (get('grant_type') !== 'authorization_code') return json({ error: 'unsupported_grant_type' }, 400)
    if (get('client_id') !== options.clientId || get('client_secret') !== options.clientSecret) {
      return json({ error: 'invalid_client' }, 401)
    }
    const code = get('code')
    const pending = codes.get(code)
    if (!pending) return json({ error: 'invalid_grant', detail: 'unknown or used code' }, 400)
    if (pending.expiresAt <= now()) {
      codes.delete(code)
      return json({ error: 'invalid_grant', detail: 'code expired' }, 400)
    }
    if (get('redirect_uri') !== pending.redirectUri) {
      return json({ error: 'invalid_grant', detail: 'redirect_uri mismatch' }, 400)
    }
    const verifier = get('code_verifier')
    if (!verifier || (await pkceChallenge(verifier)) !== pending.codeChallenge) {
      return json({ error: 'invalid_grant', detail: 'PKCE verification failed' }, 400)
    }
    codes.delete(code)

    const nowSeconds = Math.floor(now() / 1000)
    const claims: Record<string, unknown> = {
      iss: 'https://accounts.google.com',
      aud: options.clientId,
      sub: pending.account.sub,
      email: pending.account.email,
      email_verified: pending.account.emailVerified ?? true,
      name: pending.account.name,
      nonce: pending.nonce,
      iat: nowSeconds,
      exp: nowSeconds + ttlSeconds,
    }
    if (pending.account.picture) claims.picture = pending.account.picture
    const idToken = await signIdToken(claims)
    return json({
      access_token: randomToken(24),
      token_type: 'Bearer',
      expires_in: ttlSeconds,
      scope: 'openid email profile',
      id_token: idToken,
    })
  }

  return {
    clientId: options.clientId,
    authorizationEndpoint,
    tokenEndpoint,
    jwksEndpoint,
    accounts: options.accounts,
    reset() {
      codes.clear()
    },
    async handle(request: Request): Promise<Response | null> {
      const url = new URL(request.url)
      if (url.origin + url.pathname === authorizationEndpoint) {
        if (request.method !== 'GET') return json({ error: 'method_not_allowed' }, 405)
        return handleAuthGet(url)
      }
      if (url.origin + url.pathname === tokenEndpoint) {
        if (request.method !== 'POST') return json({ error: 'method_not_allowed' }, 405)
        return handleToken(request)
      }
      if (url.origin + url.pathname === jwksEndpoint) {
        return json({ keys: [publicJwk] })
      }
      return null
    },
  }
}
