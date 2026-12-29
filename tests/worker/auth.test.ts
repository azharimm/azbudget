import { describe, expect, test } from 'bun:test'
import { app } from '@/server/app'
import { sha256Hex } from '@/server/auth/crypto'
import { monthInTimeZone } from '@/shared/calendar'
import type { HouseholdOverview, InvitationPreviewResponse, MeResponse, OnboardingResponse } from '@/shared/auth'
import {
  apiRequest,
  createAuthHarness,
  findSetCookie,
  readSetCookie,
  sampleOnboardingInput,
  signInWithFakeGoogle,
  TEST_CLIENT_ID,
  TEST_IP,
  TEST_ORIGIN,
  type AuthHarnessOptions,
  type AuthTestHarness,
  type SignInResult,
} from '../fixtures/auth'

async function withHarness(
  fn: (harness: AuthTestHarness) => Promise<void>,
  options: AuthHarnessOptions = {},
): Promise<void> {
  const harness = await createAuthHarness(options)
  try {
    await fn(harness)
  } finally {
    harness.close()
  }
}

async function onboardOwner(
  harness: AuthTestHarness,
  options: { accountIndex?: number; input?: Record<string, unknown>; invite?: unknown } = {},
): Promise<{ signIn: SignInResult; response: Response; body: OnboardingResponse }> {
  const signIn = await signInWithFakeGoogle(harness, { accountIndex: options.accountIndex ?? 0 })
  expect(signIn.callbackResponse.status).toBe(302)
  const input =
    options.input ??
    sampleOnboardingInput(options.invite === undefined ? {} : { invite: options.invite })
  const response = await apiRequest(harness, '/api/onboarding', {
    method: 'POST',
    cookie: signIn.sessionCookie,
    body: input,
  })
  const body = (await response.json()) as OnboardingResponse
  return { signIn, response, body }
}

async function createInvite(
  harness: AuthTestHarness,
  cookie: string,
  body: Record<string, unknown> = {},
): Promise<{ status: number; body: { invitation?: { id: string; status: string }; url?: string; error?: { code: string } } }> {
  const response = await apiRequest(harness, '/api/invitations', { method: 'POST', cookie, body })
  return { status: response.status, body: (await response.json()) as never }
}

// ---------------------------------------------------------------------------
// Google OIDC sign-in
// ---------------------------------------------------------------------------

describe('Google OIDC sign-in', () => {
  test('start redirects to the authorization endpoint with PKCE S256, state, and nonce', async () => {
    await withHarness(async (harness) => {
      const response = await app.request(
        `${TEST_ORIGIN}/api/auth/google/start?next=%2Fbudget%3Fmonth%3D2026-12`,
        { headers: { 'cf-connecting-ip': TEST_IP } },
        harness.env,
      )
      expect(response.status).toBe(302)
      const location = new URL(response.headers.get('location') ?? '')
      expect(location.origin + location.pathname).toBe(harness.provider.authorizationEndpoint)
      expect(location.searchParams.get('client_id')).toBe(TEST_CLIENT_ID)
      expect(location.searchParams.get('redirect_uri')).toBe(`${TEST_ORIGIN}/auth/google/callback`)
      expect(location.searchParams.get('response_type')).toBe('code')
      expect(location.searchParams.get('scope')).toBe('openid email profile')
      expect(location.searchParams.get('code_challenge_method')).toBe('S256')
      const state = location.searchParams.get('state') ?? ''
      const nonce = location.searchParams.get('nonce') ?? ''
      const challenge = location.searchParams.get('code_challenge') ?? ''
      expect(state.length).toBeGreaterThanOrEqual(32)
      expect(nonce.length).toBeGreaterThanOrEqual(24)
      expect(challenge.length).toBeGreaterThanOrEqual(32)

      const stored = (await harness.kv.get(`oauth:state:${state}`, 'json')) as {
        nonce: string
        codeVerifier: string
        next: string
        redirectUri: string
      }
      expect(stored.nonce).toBe(nonce)
      expect(stored.next).toBe('/budget?month=2026-12')
      expect(stored.redirectUri).toBe(`${TEST_ORIGIN}/auth/google/callback`)
      expect(stored.codeVerifier.length).toBeGreaterThanOrEqual(43)
      expect(stored.codeVerifier).not.toBe(challenge)

      const oauthCookie = findSetCookie(response, 'azbudget_oauth_state') ?? ''
      expect(oauthCookie).toContain(`azbudget_oauth_state=${state}`)
      expect(oauthCookie).toContain('HttpOnly')
      expect(oauthCookie).toContain('SameSite=Lax')
      expect(oauthCookie).toContain('Path=/auth/google/callback')
      expect(oauthCookie).toContain('Max-Age=600')
      expect(oauthCookie).not.toContain('Secure')
    })
  })

  test('callback verifies PKCE + ID token, creates a hashed D1 session, and redirects to onboarding', async () => {
    await withHarness(async (harness) => {
      const signIn = await signInWithFakeGoogle(harness, { accountIndex: 0 })
      expect(signIn.callbackResponse.status).toBe(302)
      expect(signIn.sessionToken.length).toBeGreaterThanOrEqual(40)
      expect(signIn.callbackLocation.pathname).toBe('/onboarding')

      const sessionCookie = findSetCookie(signIn.callbackResponse, 'azbudget_session') ?? ''
      expect(sessionCookie).toContain('HttpOnly')
      expect(sessionCookie).toContain('Path=/')
      expect(sessionCookie).toContain('SameSite=Lax')
      expect(sessionCookie).toContain('Max-Age=2592000')
      expect(sessionCookie).not.toContain('Secure')

      const clearedOAuth = findSetCookie(signIn.callbackResponse, 'azbudget_oauth_state') ?? ''
      expect(clearedOAuth).toContain('Max-Age=0')

      const meResponse = await apiRequest(harness, '/api/auth/me', { cookie: signIn.sessionCookie })
      expect(meResponse.status).toBe(200)
      const me = (await meResponse.json()) as MeResponse
      expect(me.user.email).toBe('owner@example.test')
      expect(me.user.name).toBe('Raka Owner')
      expect(me.user.locale).toBe('id')
      expect(me.user.theme).toBe('system')
      expect(me.membership).toBeNull()
      expect(me.members).toEqual([])
      expect(me.previousMembership).toBeNull()

      const userRow = await harness.db
        .prepare('SELECT oidc_issuer, oidc_sub, email FROM users WHERE id = ?')
        .bind(me.user.id)
        .first<{ oidc_issuer: string; oidc_sub: string; email: string }>()
      expect(userRow).toEqual({
        oidc_issuer: 'https://accounts.google.com',
        oidc_sub: 'google-sub-owner',
        email: 'owner@example.test',
      })

      const sessionRow = await harness.db
        .prepare('SELECT id_hash, user_id, revoked_at, expires_at FROM sessions WHERE user_id = ?')
        .bind(me.user.id)
        .first<{ id_hash: string; user_id: string; revoked_at: string | null; expires_at: string }>()
      expect(sessionRow).not.toBeNull()
      expect(sessionRow?.id_hash).toBe(await sha256Hex(signIn.sessionToken))
      expect(sessionRow?.id_hash).not.toBe(signIn.sessionToken)
      expect(sessionRow?.revoked_at).toBeNull()
      const days = (Date.parse(sessionRow!.expires_at) - Date.now()) / 86_400_000
      expect(days).toBeGreaterThan(29.9)
      expect(days).toBeLessThanOrEqual(30.01)

      // OAuth state is single-use and removed from KV after callback.
      const authorizationUrl = new URL(signIn.startResponse.headers.get('location') ?? '')
      const state = authorizationUrl.searchParams.get('state') ?? ''
      expect(await harness.kv.get(`oauth:state:${state}`)).toBeNull()

      // Second sign-in of the same Google account reuses the same user row.
      const second = await signInWithFakeGoogle(harness, { accountIndex: 0 })
      expect(second.callbackResponse.status).toBe(302)
      const userCount = await harness.db.prepare('SELECT COUNT(*) AS total FROM users').first<{ total: number }>()
      expect(Number(userCount?.total)).toBe(1)
      const sessionCount = await harness.db.prepare('SELECT COUNT(*) AS total FROM sessions').first<{ total: number }>()
      expect(Number(sessionCount?.total)).toBe(2)
      // Existing member signing in later lands on the requested relative page.
      const memberAgain = await signInWithFakeGoogle(harness, { accountIndex: 0, next: '/budget' })
      expect(memberAgain.callbackLocation.pathname).toBe('/budget')
    })
  })

  test('sign-in normalizes email and preserves a safe next path for non-members', async () => {
    await withHarness(
      async (harness) => {
        const signIn = await signInWithFakeGoogle(harness, {
          accountIndex: 0,
          next: '/invite/abc123',
        })
        expect(signIn.callbackResponse.status).toBe(302)
        expect(signIn.callbackLocation.pathname).toBe('/invite/abc123')
        const me = (await (
          await apiRequest(harness, '/api/auth/me', { cookie: signIn.sessionCookie })
        ).json()) as MeResponse
        expect(me.user.email).toBe('raka@example.test')
        expect(me.user.avatarUrl).toBeNull()
      },
      {
        accounts: [
          {
            sub: 'google-sub-raka',
            email: 'Raka@Example.Test',
            name: 'Raka',
            picture: 'javascript:alert(1)',
          },
        ],
      },
    )

    await withHarness(async (harness) => {
      const signIn = await signInWithFakeGoogle(harness, {
        accountIndex: 0,
        next: 'https://evil.example/steal',
      })
      expect(signIn.callbackLocation.pathname).toBe('/onboarding')
    })
  })

  test('rejects state mismatch, replayed state, denied consent, failed exchange, and nonce mismatch', async () => {
    await withHarness(async (harness) => {
      // State mismatch: browser cookie does not match the query state.
      const start = await app.request(
        `${TEST_ORIGIN}/api/auth/google/start`,
        { headers: { 'cf-connecting-ip': TEST_IP } },
        harness.env,
      )
      const authUrl = new URL(start.headers.get('location') ?? '')
      const choose = new URL(authUrl.toString())
      choose.searchParams.set('account', '0')
      const authorize = await harness.provider.handle(new Request(choose.toString()))
      const callbackUrl = new URL(authorize?.headers.get('location') ?? '')
      const mismatch = await app.request(
        `${TEST_ORIGIN}${callbackUrl.pathname}${callbackUrl.search}`,
        { headers: { cookie: 'azbudget_oauth_state=not-the-state', 'cf-connecting-ip': TEST_IP } },
        harness.env,
      )
      expect(mismatch.status).toBe(302)
      expect(mismatch.headers.get('location')).toBe('/auth/error?reason=failed&detail=state_mismatch')
      expect(findSetCookie(mismatch, 'azbudget_session')).toBeNull()
      const usersAfterMismatch = await harness.db.prepare('SELECT COUNT(*) AS total FROM users').first<{ total: number }>()
      expect(Number(usersAfterMismatch?.total)).toBe(0)

      // Missing state in KV (expired or reused).
      const state = authUrl.searchParams.get('state') ?? ''
      const expiredState = await app.request(
        `${TEST_ORIGIN}${callbackUrl.pathname}${callbackUrl.search}`,
        { headers: { cookie: `azbudget_oauth_state=${state}`, 'cf-connecting-ip': TEST_IP } },
        harness.env,
      )
      expect(expiredState.headers.get('location')).toBe('/auth/error?reason=expired')

      // Consent denied at the provider.
      const startDenied = await app.request(
        `${TEST_ORIGIN}/api/auth/google/start`,
        { headers: { 'cf-connecting-ip': TEST_IP } },
        harness.env,
      )
      const deniedAuthUrl = new URL(startDenied.headers.get('location') ?? '')
      deniedAuthUrl.searchParams.set('deny', '1')
      const deniedAuthorize = await harness.provider.handle(new Request(deniedAuthUrl.toString()))
      const deniedCallbackUrl = new URL(deniedAuthorize?.headers.get('location') ?? '')
      const deniedState = readSetCookie(startDenied, 'azbudget_oauth_state') ?? ''
      const denied = await app.request(
        `${TEST_ORIGIN}${deniedCallbackUrl.pathname}${deniedCallbackUrl.search}`,
        { headers: { cookie: `azbudget_oauth_state=${deniedState}`, 'cf-connecting-ip': TEST_IP } },
        harness.env,
      )
      expect(denied.headers.get('location')).toBe('/auth/error?reason=denied')

      // Invalid authorization code -> token exchange fails.
      const startBadCode = await app.request(
        `${TEST_ORIGIN}/api/auth/google/start`,
        { headers: { 'cf-connecting-ip': TEST_IP } },
        harness.env,
      )
      const badCodeAuthUrl = new URL(startBadCode.headers.get('location') ?? '')
      const badCodeState = readSetCookie(startBadCode, 'azbudget_oauth_state') ?? ''
      const badCode = await app.request(
        `${TEST_ORIGIN}/auth/google/callback?code=unknown-code&state=${badCodeState}`,
        { headers: { cookie: `azbudget_oauth_state=${badCodeState}`, 'cf-connecting-ip': TEST_IP } },
        harness.env,
      )
      expect(badCode.headers.get('location')).toBe('/auth/error?reason=failed&detail=token_exchange_failed')
      expect(badCodeAuthUrl.searchParams.get('state')).toBeTruthy()

      // Nonce mismatch: provider signs the original nonce, KV expects a different one.
      const startNonce = await app.request(
        `${TEST_ORIGIN}/api/auth/google/start`,
        { headers: { 'cf-connecting-ip': TEST_IP } },
        harness.env,
      )
      const nonceAuthUrl = new URL(startNonce.headers.get('location') ?? '')
      const nonceState = nonceAuthUrl.searchParams.get('state') ?? ''
      const nonceCookie = readSetCookie(startNonce, 'azbudget_oauth_state') ?? ''
      const stored = (await harness.kv.get(`oauth:state:${nonceState}`, 'json')) as Record<string, unknown>
      await harness.kv.put(
        `oauth:state:${nonceState}`,
        JSON.stringify({ ...stored, nonce: 'different-nonce' }),
        { expirationTtl: 600 },
      )
      const nonceChoose = new URL(nonceAuthUrl.toString())
      nonceChoose.searchParams.set('account', '0')
      const nonceAuthorize = await harness.provider.handle(new Request(nonceChoose.toString()))
      const nonceCallbackUrl = new URL(nonceAuthorize?.headers.get('location') ?? '')
      const nonceMismatch = await app.request(
        `${TEST_ORIGIN}${nonceCallbackUrl.pathname}${nonceCallbackUrl.search}`,
        { headers: { cookie: `azbudget_oauth_state=${nonceCookie}`, 'cf-connecting-ip': TEST_IP } },
        harness.env,
      )
      expect(nonceMismatch.headers.get('location')).toBe('/auth/error?reason=failed&detail=id_token_nonce')
      expect(findSetCookie(nonceMismatch, 'azbudget_session')).toBeNull()

      const finalUsers = await harness.db.prepare('SELECT COUNT(*) AS total FROM users').first<{ total: number }>()
      expect(Number(finalUsers?.total)).toBe(0)
      const finalSessions = await harness.db.prepare('SELECT COUNT(*) AS total FROM sessions').first<{ total: number }>()
      expect(Number(finalSessions?.total)).toBe(0)
    })
  })

  test('start redirects to the error page when Google credentials are missing', async () => {
    await withHarness(
      async (harness) => {
        const response = await app.request(
          `${TEST_ORIGIN}/api/auth/google/start`,
          { headers: { 'cf-connecting-ip': TEST_IP } },
          harness.env,
        )
        expect(response.status).toBe(302)
        expect(response.headers.get('location')).toBe('/auth/error?reason=unavailable')
      },
      { envOverrides: { GOOGLE_CLIENT_ID: undefined, GOOGLE_CLIENT_SECRET: undefined } },
    )
  })

  test('rejects cross-origin unsafe requests and cross-site fetch metadata', async () => {
    await withHarness(async (harness) => {
      const crossOrigin = await app.request(
        `${TEST_ORIGIN}/api/auth/logout`,
        {
          method: 'POST',
          headers: { Origin: 'https://evil.example', 'Content-Type': 'application/json' },
          body: '{}',
        },
        harness.env,
      )
      expect(crossOrigin.status).toBe(403)
      const body = (await crossOrigin.json()) as { error: { code: string } }
      expect(body.error.code).toBe('FORBIDDEN')

      const crossSite = await app.request(
        `${TEST_ORIGIN}/api/invitations/preview`,
        {
          method: 'POST',
          headers: {
            Origin: TEST_ORIGIN,
            'Sec-Fetch-Site': 'cross-site',
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ token: 'x'.repeat(32) }),
        },
        harness.env,
      )
      expect(crossSite.status).toBe(403)

      // Same-origin unsafe request still works (unknown token -> 404).
      const sameOrigin = await app.request(
        `${TEST_ORIGIN}/api/invitations/preview`,
        {
          method: 'POST',
          headers: { Origin: TEST_ORIGIN, 'Content-Type': 'application/json' },
          body: JSON.stringify({ token: 'x'.repeat(32) }),
        },
        harness.env,
      )
      expect(sameOrigin.status).toBe(404)
    })
  })
})

// ---------------------------------------------------------------------------
// Sessions, profile, settings
// ---------------------------------------------------------------------------

describe('Sessions and profile settings', () => {
  test('logout revokes the session server-side and clears the cookie', async () => {
    await withHarness(async (harness) => {
      const first = await signInWithFakeGoogle(harness, { accountIndex: 0 })
      const second = await signInWithFakeGoogle(harness, { accountIndex: 0 })

      const logout = await apiRequest(harness, '/api/auth/logout', {
        method: 'POST',
        cookie: first.sessionCookie,
        body: {},
      })
      expect(logout.status).toBe(200)
      expect(await logout.json()).toEqual({ ok: true })
      const cleared = findSetCookie(logout, 'azbudget_session') ?? ''
      expect(cleared).toContain('Max-Age=0')

      const afterLogout = await apiRequest(harness, '/api/auth/me', { cookie: first.sessionCookie })
      expect(afterLogout.status).toBe(401)
      const error = (await afterLogout.json()) as { error: { code: string } }
      expect(error.error.code).toBe('SESSION_EXPIRED')

      // The other session for the same account still works.
      const stillValid = await apiRequest(harness, '/api/auth/me', { cookie: second.sessionCookie })
      expect(stillValid.status).toBe(200)
    })
  })

  test('expired sessions and missing sessions return 401 with distinct codes', async () => {
    await withHarness(async (harness) => {
      const missing = await apiRequest(harness, '/api/auth/me')
      expect(missing.status).toBe(401)
      expect(((await missing.json()) as { error: { code: string } }).error.code).toBe('UNAUTHENTICATED')

      const invalid = await apiRequest(harness, '/api/auth/me', { cookie: 'azbudget_session=bogus' })
      expect(invalid.status).toBe(401)
      expect(((await invalid.json()) as { error: { code: string } }).error.code).toBe('UNAUTHENTICATED')

      const signIn = await signInWithFakeGoogle(harness, { accountIndex: 0 })
      await harness.db
        .prepare('UPDATE sessions SET expires_at = ? WHERE id_hash = ?')
        .bind(new Date(Date.now() - 60_000).toISOString(), await sha256Hex(signIn.sessionToken))
        .run()
      const expired = await apiRequest(harness, '/api/auth/me', { cookie: signIn.sessionCookie })
      expect(expired.status).toBe(401)
      expect(((await expired.json()) as { error: { code: string } }).error.code).toBe('SESSION_EXPIRED')
      expect(findSetCookie(expired, 'azbudget_session')).toContain('Max-Age=0')
    })
  })

  test('PATCH /api/me updates profile preferences and validates empty input', async () => {
    await withHarness(async (harness) => {
      const signIn = await signInWithFakeGoogle(harness, { accountIndex: 0 })
      const updated = await apiRequest(harness, '/api/me', {
        method: 'PATCH',
        cookie: signIn.sessionCookie,
        body: { name: 'Raka Pratama', locale: 'en', theme: 'dark' },
      })
      expect(updated.status).toBe(200)
      const body = (await updated.json()) as { user: MeResponse['user'] }
      expect(body.user.name).toBe('Raka Pratama')
      expect(body.user.locale).toBe('en')
      expect(body.user.theme).toBe('dark')

      const me = (await (
        await apiRequest(harness, '/api/auth/me', { cookie: signIn.sessionCookie })
      ).json()) as MeResponse
      expect(me.user.name).toBe('Raka Pratama')
      expect(me.user.theme).toBe('dark')

      const empty = await apiRequest(harness, '/api/me', {
        method: 'PATCH',
        cookie: signIn.sessionCookie,
        body: {},
      })
      expect(empty.status).toBe(422)
      expect(((await empty.json()) as { error: { code: string } }).error.code).toBe('VALIDATION_ERROR')

      const unauth = await apiRequest(harness, '/api/me', { method: 'PATCH', body: { name: 'X' } })
      expect(unauth.status).toBe(401)
    })
  })
})

// ---------------------------------------------------------------------------
// Onboarding
// ---------------------------------------------------------------------------

describe('Atomic onboarding', () => {
  test('creates household, owner, dated accounts, budget, goal allocation, and invitation in one batch', async () => {
    await withHarness(async (harness) => {
      const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jakarta' }).format(new Date())
      const expectedMonth = monthInTimeZone(Date.now(), 'Asia/Jakarta')
      const signIn = await signInWithFakeGoogle(harness, { accountIndex: 0 })
      const before = Date.now()
      const response = await apiRequest(harness, '/api/onboarding', {
        method: 'POST',
        cookie: signIn.sessionCookie,
        body: sampleOnboardingInput({ invite: { email: null } }),
      })
      expect(response.status).toBe(201)
      const body = (await response.json()) as OnboardingResponse
      expect(body.month).toBe(expectedMonth)
      expect(body.householdId).toBeTruthy()

      const overview = body.overview
      expect(overview.household.name).toBe('Keluarga Raka & Sinta')
      expect(overview.household.timezone).toBe('Asia/Jakarta')
      expect(overview.household.currency).toBe('IDR')
      expect(overview.members.length).toBe(1)
      expect(overview.members[0]?.role).toBe('owner')
      expect(overview.members[0]?.email).toBe('owner@example.test')

      expect(overview.accounts.length).toBe(2)
      const bank = overview.accounts[0]!
      const pocket = overview.accounts[1]!
      expect(bank.name).toBe('Bank Bersama')
      expect(bank.type).toBe('bank')
      expect(bank.openingBalance).toBe(5_000_000)
      expect(bank.cachedBalance).toBe(5_000_000)
      expect(bank.openingDate).toBe(today)
      expect(bank.ownerUserId).toBeNull()
      expect(pocket.type).toBe('bank')
      expect(pocket.isDedicatedPocket).toBe(true)
      expect(pocket.cachedBalance).toBe(500_000)

      expect(overview.budget).not.toBeNull()
      expect(overview.budget?.month).toBe(expectedMonth)
      expect(overview.budget?.status).toBe('active')
      const items = overview.budget?.items ?? []
      expect(items.length).toBe(3)
      expect(items[0]?.name).toBe('Belanja Dapur')
      expect(items[0]?.mode).toBe('summary_pocket')
      expect(items[0]?.pocketAccountId).toBe(pocket.id)
      expect(items[0]?.ownerUserId).toBeNull()
      expect(items[1]?.mode).toBe('detail')
      expect(items[1]?.ownerUserId).toBe(overview.members[0]?.userId)
      expect(items[2]?.kind).toBe('goal_deposit')
      expect(items[2]?.mode).toBeNull()
      expect(items[2]?.goalId).toBe(overview.goals[0]?.id)

      expect(overview.goals.length).toBe(1)
      expect(overview.goals[0]?.name).toBe('Dana Darurat')
      expect(overview.goals[0]?.targetAmount).toBe(10_000_000)
      expect(overview.goals[0]?.allocatedAmount).toBe(250_000)

      expect(body.invitation).not.toBeNull()
      expect(body.invitation?.url).toMatch(new RegExp(`^${TEST_ORIGIN}/invite/[A-Za-z0-9_-]{20,}$`))
      const token = body.invitation!.url.split('/invite/')[1]!
      const expiresInMs = Date.parse(body.invitation!.expiresAt) - before
      expect(expiresInMs).toBeGreaterThan(47.9 * 3_600_000)
      expect(expiresInMs).toBeLessThanOrEqual(48.01 * 3_600_000)

      // Opening balances are dated snapshots, not income events.
      const eventCount = await harness.db
        .prepare('SELECT COUNT(*) AS total FROM financial_events WHERE household_id = ?')
        .bind(body.householdId)
        .first<{ total: number }>()
      expect(Number(eventCount?.total)).toBe(0)
      const accountCount = await harness.db
        .prepare('SELECT COUNT(*) AS total FROM accounts WHERE household_id = ?')
        .bind(body.householdId)
        .first<{ total: number }>()
      expect(Number(accountCount?.total)).toBe(2)
      const allocation = await harness.db
        .prepare('SELECT goal_id, account_id, amount, status FROM goal_allocations WHERE household_id = ?')
        .bind(body.householdId)
        .first<{ goal_id: string; account_id: string; amount: number; status: string }>()
      expect(allocation).toEqual({
        goal_id: overview.goals[0]?.id ?? '',
        account_id: bank.id,
        amount: 250_000,
        status: 'active',
      })
      const allocationEvents = await harness.db
        .prepare('SELECT kind, amount FROM goal_allocation_events WHERE household_id = ?')
        .bind(body.householdId)
        .all<{ kind: string; amount: number }>()
      expect(allocationEvents.results).toEqual([{ kind: 'allocate', amount: 250_000 }])

      const invite = await harness.db
        .prepare('SELECT token_hash, email, accepted_at, revoked_at, created_by FROM invitations WHERE household_id = ?')
        .bind(body.householdId)
        .first<{ token_hash: string; email: string | null; accepted_at: string | null; revoked_at: string | null; created_by: string }>()
      expect(invite?.token_hash).toBe(await sha256Hex(token))
      expect(invite?.token_hash).not.toBe(token)
      expect(invite?.email).toBeNull()
      expect(invite?.accepted_at).toBeNull()
      expect(invite?.revoked_at).toBeNull()
      expect(invite?.created_by).toBe(overview.members[0]?.userId)

      const auditActions = await harness.db
        .prepare('SELECT action FROM audit_events WHERE household_id = ? ORDER BY action')
        .bind(body.householdId)
        .all<{ action: string }>()
      expect(auditActions.results.map((row) => row.action)).toEqual(['household.create', 'invitation.create'])

      const me = (await (
        await apiRequest(harness, '/api/auth/me', { cookie: signIn.sessionCookie })
      ).json()) as MeResponse
      expect(me.membership?.householdId).toBe(body.householdId)
      expect(me.membership?.role).toBe('owner')
      expect(me.members.length).toBe(1)

      // A second active household for the same account is rejected.
      const duplicate = await apiRequest(harness, '/api/onboarding', {
        method: 'POST',
        cookie: signIn.sessionCookie,
        body: sampleOnboardingInput(),
      })
      expect(duplicate.status).toBe(409)
      expect(((await duplicate.json()) as { error: { code: string } }).error.code).toBe('CONFLICT')
      const householdCount = await harness.db
        .prepare('SELECT COUNT(*) AS total FROM households WHERE created_by = ?')
        .bind(me.user.id)
        .first<{ total: number }>()
      expect(Number(householdCount?.total)).toBe(1)

      // Overview API returns the same real household data for members.
      const overviewResponse = await apiRequest(harness, '/api/household/overview', {
        cookie: signIn.sessionCookie,
      })
      expect(overviewResponse.status).toBe(200)
      const overviewBody = (await overviewResponse.json()) as HouseholdOverview
      expect(overviewBody.household.id).toBe(body.householdId)
      expect(overviewBody.accounts.length).toBe(2)
    })
  })

  test('rejects invalid onboarding input and leaves no partial rows behind', async () => {
    await withHarness(async (harness) => {
      const signIn = await signInWithFakeGoogle(harness, { accountIndex: 0 })

      const allocationTooLarge = await apiRequest(harness, '/api/onboarding', {
        method: 'POST',
        cookie: signIn.sessionCookie,
        body: sampleOnboardingInput({
          goals: [{ name: 'Dana Darurat', targetAmount: 10_000_000, accountIndex: 0, initialAllocation: 9_000_000 }],
        }),
      })
      expect(allocationTooLarge.status).toBe(422)
      const badInput = (await allocationTooLarge.json()) as { error: { code: string; details: { issues?: Array<{ path: string }> } } }
      expect(badInput.error.code).toBe('VALIDATION_ERROR')
      expect(badInput.error.details.issues?.some((issue) => issue.path.includes('initialAllocation'))).toBe(true)

      const futureDate = await apiRequest(harness, '/api/onboarding', {
        method: 'POST',
        cookie: signIn.sessionCookie,
        body: sampleOnboardingInput({
          accounts: [
            {
              name: 'Bank Bersama',
              type: 'bank',
              owner: 'joint',
              openingBalance: 5_000_000,
              openingDate: '2999-01-01',
            },
          ],
          budgetItems: [],
          goals: [],
        }),
      })
      expect(futureDate.status).toBe(422)

      const nonPocket = await apiRequest(harness, '/api/onboarding', {
        method: 'POST',
        cookie: signIn.sessionCookie,
        body: sampleOnboardingInput({
          budgetItems: [
            {
              name: 'Belanja',
              kind: 'expense',
              owner: 'joint',
              plannedAmount: 100_000,
              mode: 'summary_pocket',
              pocketAccountIndex: 0,
            },
          ],
          goals: [],
        }),
      })
      expect(nonPocket.status).toBe(422)

      const counts = await Promise.all(
        ['households', 'household_members', 'accounts', 'budget_periods', 'budget_items', 'goals', 'invitations'].map(
          async (table) =>
            harness.db.prepare(`SELECT COUNT(*) AS total FROM ${table}`).first<{ total: number }>(),
        ),
      )
      expect(counts.map((row) => Number(row?.total ?? -1))).toEqual([0, 0, 0, 0, 0, 0, 0])
    })
  })

  test('rejects onboarding without a session and overview without a household', async () => {
    await withHarness(async (harness) => {
      const noSession = await apiRequest(harness, '/api/onboarding', {
        method: 'POST',
        body: sampleOnboardingInput(),
      })
      expect(noSession.status).toBe(401)

      const signIn = await signInWithFakeGoogle(harness, { accountIndex: 0 })
      const noHousehold = await apiRequest(harness, '/api/household/overview', {
        cookie: signIn.sessionCookie,
      })
      expect(noHousehold.status).toBe(403)
      const body = (await noHousehold.json()) as { error: { code: string; details: { reason?: string } } }
      expect(body.error.code).toBe('FORBIDDEN')
      expect(body.error.details.reason).toBe('NO_HOUSEHOLD')
    })
  })
})

// ---------------------------------------------------------------------------
// Invitations and membership
// ---------------------------------------------------------------------------

describe('Invitations and household membership', () => {
  test('private invite can be previewed, accepted once by the partner, and fills the 2-member capacity', async () => {
    await withHarness(async (harness) => {
      const { signIn: owner, body: onboarding } = await onboardOwner(harness)
      expect(onboarding.householdId).toBeTruthy()

      const created = await createInvite(harness, owner.sessionCookie, {})
      expect(created.status).toBe(201)
      expect(created.body.url).toMatch(new RegExp(`^${TEST_ORIGIN}/invite/`))
      expect(created.body.invitation?.status).toBe('active')
      const token = created.body.url!.split('/invite/')[1]!

      // The raw token is never stored; only its hash is.
      const stored = await harness.db
        .prepare('SELECT token_hash, expires_at FROM invitations WHERE id = ?')
        .bind(created.body.invitation!.id)
        .first<{ token_hash: string; expires_at: string }>()
      expect(stored?.token_hash).toBe(await sha256Hex(token))
      expect(stored?.token_hash).not.toBe(token)

      const previewResponse = await apiRequest(harness, '/api/invitations/preview', {
        method: 'POST',
        body: { token },
      })
      expect(previewResponse.status).toBe(200)
      const preview = (await previewResponse.json()) as InvitationPreviewResponse
      expect(preview.householdName).toBe('Keluarga Raka & Sinta')
      expect(preview.inviterName).toBe('Raka Owner')
      expect(preview.inviterEmail).toBe('owner@example.test')
      expect(preview.timezone).toBe('Asia/Jakarta')
      expect(preview.currency).toBe('IDR')
      expect(preview.expiresInHours).toBeGreaterThan(47)
      expect(preview.expiresInHours).toBeLessThanOrEqual(48)

      const invalidPreview = await apiRequest(harness, '/api/invitations/preview', {
        method: 'POST',
        body: { token: 'too-short' },
      })
      expect(invalidPreview.status).toBe(422)

      const unknownPreview = await apiRequest(harness, '/api/invitations/preview', {
        method: 'POST',
        body: { token: 'z'.repeat(32) },
      })
      expect(unknownPreview.status).toBe(404)

      // Partner signs in, accepts, and immediately sees household data.
      const partner = await signInWithFakeGoogle(harness, { accountIndex: 1 })
      expect(partner.callbackLocation.pathname).toBe('/onboarding')
      const accept = await apiRequest(harness, '/api/invitations/accept', {
        method: 'POST',
        cookie: partner.sessionCookie,
        body: { token },
      })
      expect(accept.status).toBe(200)
      const accepted = (await accept.json()) as { householdId: string; role: string; joinedAt: string }
      expect(accepted.householdId).toBe(onboarding.householdId)
      expect(accepted.role).toBe('member')
      expect(Number.isNaN(Date.parse(accepted.joinedAt))).toBe(false)

      const partnerMe = (await (
        await apiRequest(harness, '/api/auth/me', { cookie: partner.sessionCookie })
      ).json()) as MeResponse
      expect(partnerMe.membership?.householdId).toBe(onboarding.householdId)
      expect(partnerMe.membership?.role).toBe('member')
      expect(partnerMe.members.map((member) => member.email).sort()).toEqual([
        'owner@example.test',
        'partner@example.test',
      ])
      expect(partnerMe.previousMembership).toBeNull()

      const partnerOverview = await apiRequest(harness, '/api/household/overview', {
        cookie: partner.sessionCookie,
      })
      expect(partnerOverview.status).toBe(200)
      const partnerOverviewBody = (await partnerOverview.json()) as HouseholdOverview
      expect(partnerOverviewBody.accounts.length).toBe(2)
      expect(partnerOverviewBody.members.length).toBe(2)

      const inviteRow = await harness.db
        .prepare('SELECT accepted_at, accepted_by FROM invitations WHERE id = ?')
        .bind(created.body.invitation!.id)
        .first<{ accepted_at: string | null; accepted_by: string | null }>()
      expect(inviteRow?.accepted_at).not.toBeNull()
      expect(inviteRow?.accepted_by).toBe(partnerMe.user.id)

      // Same token is single-use, even for a different account.
      const reusedPreview = await apiRequest(harness, '/api/invitations/preview', {
        method: 'POST',
        body: { token },
      })
      expect(reusedPreview.status).toBe(410)
      expect(((await reusedPreview.json()) as { error: { code: string } }).error.code).toBe('INVITE_USED')

      const fourth = await signInWithFakeGoogle(harness, { accountIndex: 3 })
      const reusedAccept = await apiRequest(harness, '/api/invitations/accept', {
        method: 'POST',
        cookie: fourth.sessionCookie,
        body: { token },
      })
      expect(reusedAccept.status).toBe(410)
      expect(((await reusedAccept.json()) as { error: { code: string } }).error.code).toBe('INVITE_USED')

      // Household is now full: a new invite cannot be created or previewed as active.
      const full = await createInvite(harness, owner.sessionCookie, {})
      expect(full.status).toBe(409)
      expect(full.body.error?.code).toBe('HOUSEHOLD_FULL')

      const listResponse = await apiRequest(harness, '/api/invitations', { cookie: owner.sessionCookie })
      expect(listResponse.status).toBe(200)
      const list = (await listResponse.json()) as {
        invitations: Array<{ id: string; status: string; email: string | null }>
      }
      expect(list.invitations.length).toBe(1)
      const acceptedInvite = list.invitations.find((invitation) => invitation.id === created.body.invitation!.id)
      expect(acceptedInvite?.status).toBe('used')
      expect(JSON.stringify(list)).not.toContain(token)
    })
  })

  test('email-restricted invitations only accept the matching verified Google email', async () => {
    await withHarness(async (harness) => {
      const { signIn: owner } = await onboardOwner(harness)
      const input = { email: 'Partner@Example.Test' }
      const created = await createInvite(harness, owner.sessionCookie, input)
      expect(created.status).toBe(201)
      const token = created.body.url!.split('/invite/')[1]!

      const stored = await harness.db
        .prepare('SELECT email FROM invitations WHERE id = ?')
        .bind(created.body.invitation!.id)
        .first<{ email: string }>()
      expect(stored?.email).toBe('partner@example.test')

      const outsider = await signInWithFakeGoogle(harness, { accountIndex: 2 })
      const wrongEmail = await apiRequest(harness, '/api/invitations/accept', {
        method: 'POST',
        cookie: outsider.sessionCookie,
        body: { token },
      })
      expect(wrongEmail.status).toBe(403)
      expect(((await wrongEmail.json()) as { error: { code: string } }).error.code).toBe('FORBIDDEN')
      // The invite remains usable for the right account.
      const partner = await signInWithFakeGoogle(harness, { accountIndex: 1 })
      const accepted = await apiRequest(harness, '/api/invitations/accept', {
        method: 'POST',
        cookie: partner.sessionCookie,
        body: { token },
      })
      expect(accepted.status).toBe(200)
    })
  })

  test('expired and revoked invitations return distinct 410 codes', async () => {
    await withHarness(async (harness) => {
      const { signIn: owner } = await onboardOwner(harness)

      const expiring = await createInvite(harness, owner.sessionCookie, {})
      const expiringToken = expiring.body.url!.split('/invite/')[1]!
      await harness.db
        .prepare('UPDATE invitations SET expires_at = ? WHERE id = ?')
        .bind(new Date(Date.now() - 60_000).toISOString(), expiring.body.invitation!.id)
        .run()

      const expiredPreview = await apiRequest(harness, '/api/invitations/preview', {
        method: 'POST',
        body: { token: expiringToken },
      })
      expect(expiredPreview.status).toBe(410)
      expect(((await expiredPreview.json()) as { error: { code: string } }).error.code).toBe('INVITE_EXPIRED')

      const partner = await signInWithFakeGoogle(harness, { accountIndex: 1 })
      const expiredAccept = await apiRequest(harness, '/api/invitations/accept', {
        method: 'POST',
        cookie: partner.sessionCookie,
        body: { token: expiringToken },
      })
      expect(expiredAccept.status).toBe(410)
      expect(((await expiredAccept.json()) as { error: { code: string } }).error.code).toBe('INVITE_EXPIRED')

      const revocable = await createInvite(harness, owner.sessionCookie, {})
      const revocableToken = revocable.body.url!.split('/invite/')[1]!
      const revokeResponse = await apiRequest(
        harness,
        `/api/invitations/${revocable.body.invitation!.id}/revoke`,
        { method: 'POST', cookie: owner.sessionCookie, body: {} },
      )
      expect(revokeResponse.status).toBe(200)
      const revoked = (await revokeResponse.json()) as { invitation: { status: string; revokedAt: string } }
      expect(revoked.invitation.status).toBe('revoked')
      expect(revoked.invitation.revokedAt).toBeTruthy()

      const revokedPreview = await apiRequest(harness, '/api/invitations/preview', {
        method: 'POST',
        body: { token: revocableToken },
      })
      expect(revokedPreview.status).toBe(410)
      expect(((await revokedPreview.json()) as { error: { code: string } }).error.code).toBe('INVITE_REVOKED')

      const revokedAccept = await apiRequest(harness, '/api/invitations/accept', {
        method: 'POST',
        cookie: partner.sessionCookie,
        body: { token: revocableToken },
      })
      expect(revokedAccept.status).toBe(410)
      expect(((await revokedAccept.json()) as { error: { code: string } }).error.code).toBe('INVITE_REVOKED')

      const missingRevoke = await apiRequest(harness, '/api/invitations/does-not-exist/revoke', {
        method: 'POST',
        cookie: owner.sessionCookie,
        body: {},
      })
      expect(missingRevoke.status).toBe(404)

      const list = (await (
        await apiRequest(harness, '/api/invitations', { cookie: owner.sessionCookie })
      ).json()) as { invitations: Array<{ id: string; status: string }> }
      const statuses = Object.fromEntries(list.invitations.map((row) => [row.id, row.status]))
      expect(statuses[expiring.body.invitation!.id]).toBe('expired')
      expect(statuses[revocable.body.invitation!.id]).toBe('revoked')
    })
  })

  test('one account can belong to only one active household', async () => {
    await withHarness(async (harness) => {
      const { signIn: ownerA } = await onboardOwner(harness, { accountIndex: 0 })
      const invite = await createInvite(harness, ownerA.sessionCookie, {})
      const token = invite.body.url!.split('/invite/')[1]!

      // Partner already owns their own space from onboarding.
      const { signIn: ownerB, response } = await onboardOwner(harness, { accountIndex: 1 })
      expect(response.status).toBe(201)
      const accept = await apiRequest(harness, '/api/invitations/accept', {
        method: 'POST',
        cookie: ownerB.sessionCookie,
        body: { token },
      })
      expect(accept.status).toBe(409)
      expect(((await accept.json()) as { error: { code: string } }).error.code).toBe('CONFLICT')

      // Invite was not consumed by the rejected attempt.
      const row = await harness.db
        .prepare('SELECT accepted_at FROM invitations WHERE id = ?')
        .bind(invite.body.invitation!.id)
        .first<{ accepted_at: string | null }>()
      expect(row?.accepted_at).toBeNull()

      const memberRows = await harness.db
        .prepare('SELECT COUNT(*) AS total FROM household_members WHERE status = ?')
        .bind('active')
        .first<{ total: number }>()
      expect(Number(memberRows?.total)).toBe(2)
    })
  })

  test('only the owner manages invitations; removing the partner revokes access immediately', async () => {
    await withHarness(async (harness) => {
      const { signIn: owner, body: onboarding } = await onboardOwner(harness)
      const invite = await createInvite(harness, owner.sessionCookie, {})
      const token = invite.body.url!.split('/invite/')[1]!
      const partner = await signInWithFakeGoogle(harness, { accountIndex: 1 })
      const accept = await apiRequest(harness, '/api/invitations/accept', {
        method: 'POST',
        cookie: partner.sessionCookie,
        body: { token },
      })
      expect(accept.status).toBe(200)
      const partnerMe = (await (
        await apiRequest(harness, '/api/auth/me', { cookie: partner.sessionCookie })
      ).json()) as MeResponse
      const ownerId = onboarding.overview.members[0]!.userId
      const partnerId = partnerMe.user.id

      // Member cannot manage invitations or household settings.
      const memberCreate = await createInvite(harness, partner.sessionCookie, {})
      expect(memberCreate.status).toBe(403)
      expect(memberCreate.body.error?.code).toBe('FORBIDDEN')
      const memberList = await apiRequest(harness, '/api/invitations', { cookie: partner.sessionCookie })
      expect(memberList.status).toBe(403)
      const memberRevoke = await apiRequest(
        harness,
        `/api/invitations/${invite.body.invitation!.id}/revoke`,
        { method: 'POST', cookie: partner.sessionCookie, body: {} },
      )
      expect(memberRevoke.status).toBe(403)
      const memberUpdateHousehold = await apiRequest(harness, '/api/household', {
        method: 'PATCH',
        cookie: partner.sessionCookie,
        body: { name: 'Diambil Alih' },
      })
      expect(memberUpdateHousehold.status).toBe(403)
      const memberRemove = await apiRequest(harness, `/api/members/${ownerId}`, {
        method: 'DELETE',
        cookie: partner.sessionCookie,
      })
      expect(memberRemove.status).toBe(403)

      // Owner can update profile and household; household timezone is validated.
      const ownerProfile = await apiRequest(harness, '/api/me', {
        method: 'PATCH',
        cookie: owner.sessionCookie,
        body: { name: 'Raka Owner Baru' },
      })
      expect(ownerProfile.status).toBe(200)
      const householdUpdate = await apiRequest(harness, '/api/household', {
        method: 'PATCH',
        cookie: owner.sessionCookie,
        body: { name: 'Rumah Tangga Baru', timezone: 'Asia/Makassar' },
      })
      expect(householdUpdate.status).toBe(200)
      const updatedHousehold = (await householdUpdate.json()) as {
        household: { name: string; timezone: string }
      }
      expect(updatedHousehold.household.name).toBe('Rumah Tangga Baru')
      expect(updatedHousehold.household.timezone).toBe('Asia/Makassar')
      const badTimezone = await apiRequest(harness, '/api/household', {
        method: 'PATCH',
        cookie: owner.sessionCookie,
        body: { timezone: 'Mars/Olympus' },
      })
      expect(badTimezone.status).toBe(422)

      // Owner cannot remove themselves.
      const selfRemove = await apiRequest(harness, `/api/members/${ownerId}`, {
        method: 'DELETE',
        cookie: owner.sessionCookie,
      })
      expect(selfRemove.status).toBe(422)

      const remove = await apiRequest(harness, `/api/members/${partnerId}`, {
        method: 'DELETE',
        cookie: owner.sessionCookie,
      })
      expect(remove.status).toBe(200)
      expect(await remove.json()).toEqual({ ok: true })

      const removedRow = await harness.db
        .prepare('SELECT role, status, left_at FROM household_members WHERE household_id = ? AND user_id = ?')
        .bind(onboarding.householdId, partnerId)
        .first<{ role: string; status: string; left_at: string | null }>()
      expect(removedRow?.status).toBe('removed')
      expect(removedRow?.left_at).not.toBeNull()

      // Removed partner loses access on the very next request, even with a valid session.
      const partnerAfter = await apiRequest(harness, '/api/auth/me', { cookie: partner.sessionCookie })
      expect(partnerAfter.status).toBe(200)
      const meAfter = (await partnerAfter.json()) as MeResponse
      expect(meAfter.membership).toBeNull()
      expect(meAfter.members).toEqual([])
      expect(meAfter.previousMembership).toEqual({
        householdId: onboarding.householdId,
        householdName: 'Rumah Tangga Baru',
        status: 'removed',
        leftAt: removedRow?.left_at ?? null,
      })

      const partnerOverview = await apiRequest(harness, '/api/household/overview', {
        cookie: partner.sessionCookie,
      })
      expect(partnerOverview.status).toBe(403)
      const partnerHousehold = await apiRequest(harness, `/api/households/${onboarding.householdId}`, {
        cookie: partner.sessionCookie,
      })
      expect(partnerHousehold.status).toBe(404)

      const ownerOverview = await apiRequest(harness, '/api/household/overview', {
        cookie: owner.sessionCookie,
      })
      expect(ownerOverview.status).toBe(200)
      const ownerOverviewBody = (await ownerOverview.json()) as HouseholdOverview
      expect(ownerOverviewBody.members.length).toBe(1)
      expect(ownerOverviewBody.household.name).toBe('Rumah Tangga Baru')

      // Removing the partner frees a member slot so the owner can invite again.
      const newInvite = await createInvite(harness, owner.sessionCookie, {})
      expect(newInvite.status).toBe(201)

      const auditActions = await harness.db
        .prepare("SELECT action FROM audit_events WHERE household_id = ? AND action LIKE 'membership.%' ORDER BY action")
        .bind(onboarding.householdId)
        .all<{ action: string }>()
      expect(auditActions.results.map((row) => row.action)).toEqual([
        'membership.join',
        'membership.remove',
      ])
    })
  })
})

// ---------------------------------------------------------------------------
// Cross-household isolation (AC-02)
// ---------------------------------------------------------------------------

describe('Membership-scoped access (AC-02)', () => {
  test('household and financial event IDs from another household return 404', async () => {
    await withHarness(async (harness) => {
      const { signIn: ownerA, body: onboardingA } = await onboardOwner(harness, { accountIndex: 0 })
      const { signIn: ownerB, body: onboardingB } = await onboardOwner(harness, { accountIndex: 2 })
      expect(onboardingA.householdId).not.toBe(onboardingB.householdId)

      const userA = onboardingA.overview.members[0]!.userId
      const accountA = onboardingA.overview.accounts[0]!.id
      const now = new Date().toISOString()
      const eventId = '00000000-0000-4000-8000-000000000777'
      await harness.db.batch([
        harness.db
          .prepare(
            `INSERT INTO financial_events (id, household_id, period_id, kind, occurred_on, description, note,
               budget_item_id, refund_of_event_id, goal_id, status, created_by, created_at, updated_at, revision, operation_id)
             VALUES (?, ?, NULL, 'expense', ?, 'Belanja rahasia', NULL, NULL, NULL, NULL, 'posted', ?, ?, ?, 1, NULL)`,
          )
          .bind(eventId, onboardingA.householdId, now.slice(0, 10), userA, now, now),
        harness.db
          .prepare(
            `INSERT INTO event_entries (id, event_id, household_id, account_id, asset_id, liability_id, delta_amount)
             VALUES (?, ?, ?, ?, NULL, NULL, -15000)`,
          )
          .bind('00000000-0000-4000-8000-000000000778', eventId, onboardingA.householdId, accountA),
      ])

      // Members of household A can read their own records.
      const ownHousehold = await apiRequest(harness, `/api/households/${onboardingA.householdId}`, {
        cookie: ownerA.sessionCookie,
      })
      expect(ownHousehold.status).toBe(200)
      const ownEvent = await apiRequest(harness, `/api/financial-events/${eventId}`, {
        cookie: ownerA.sessionCookie,
      })
      expect(ownEvent.status).toBe(200)
      const eventBody = (await ownEvent.json()) as {
        id: string
        description: string
        entries: Array<{ accountId: string; delta: number }>
      }
      expect(eventBody.id).toBe(eventId)
      expect(eventBody.description).toBe('Belanja rahasia')
      expect(eventBody.entries.length).toBe(1)
      expect(eventBody.entries[0]?.accountId).toBe(accountA)
      expect(eventBody.entries[0]?.delta).toBe(-15000)

      // Outsider from household B gets 404 for both IDs, never 403 that reveals existence.
      const foreignHousehold = await apiRequest(harness, `/api/households/${onboardingA.householdId}`, {
        cookie: ownerB.sessionCookie,
      })
      expect(foreignHousehold.status).toBe(404)
      expect(((await foreignHousehold.json()) as { error: { code: string } }).error.code).toBe('NOT_FOUND')
      const foreignEvent = await apiRequest(harness, `/api/financial-events/${eventId}`, {
        cookie: ownerB.sessionCookie,
      })
      expect(foreignEvent.status).toBe(404)
      expect(((await foreignEvent.json()) as { error: { code: string } }).error.code).toBe('NOT_FOUND')

      // Outsider's own overview shows only their own household.
      const overviewB = (await (
        await apiRequest(harness, '/api/household/overview', { cookie: ownerB.sessionCookie })
      ).json()) as HouseholdOverview
      expect(overviewB.household.id).toBe(onboardingB.householdId)
      expect(overviewB.household.name).toBe('Keluarga Raka & Sinta')

      // Unauthenticated calls are rejected before any lookup.
      const noAuthHousehold = await apiRequest(harness, `/api/households/${onboardingA.householdId}`)
      expect(noAuthHousehold.status).toBe(401)
      const noAuthEvent = await apiRequest(harness, `/api/financial-events/${eventId}`)
      expect(noAuthEvent.status).toBe(401)

      // Unknown IDs also return 404 for members.
      const missingHousehold = await apiRequest(harness, '/api/households/unknown-id', {
        cookie: ownerA.sessionCookie,
      })
      expect(missingHousehold.status).toBe(404)
      const missingEvent = await apiRequest(harness, '/api/financial-events/unknown-id', {
        cookie: ownerA.sessionCookie,
      })
      expect(missingEvent.status).toBe(404)
    })
  })
})

// ---------------------------------------------------------------------------
// Rate limiting
// ---------------------------------------------------------------------------

describe('Rate limiting', () => {
  test('auth start is limited per client IP with RATE_LIMITED and Retry-After', async () => {
    await withHarness(
      async (harness) => {
        const results: Response[] = []
        for (let attempt = 0; attempt < 3; attempt += 1) {
          results.push(
            await app.request(
              `${TEST_ORIGIN}/api/auth/google/start`,
              { headers: { 'cf-connecting-ip': '198.51.100.7' } },
              harness.env,
            ),
          )
        }
        expect(results[0]?.status).toBe(302)
        expect(results[1]?.status).toBe(302)
        expect(results[2]?.status).toBe(429)
        const body = (await results[2]!.json()) as { error: { code: string; details: { retryAfterSeconds: number } } }
        expect(body.error.code).toBe('RATE_LIMITED')
        expect(body.error.details.retryAfterSeconds).toBeGreaterThan(0)
        expect(Number(results[2]?.headers.get('retry-after'))).toBeGreaterThan(0)

        // A different IP still gets through.
        const otherIp = await app.request(
          `${TEST_ORIGIN}/api/auth/google/start`,
          { headers: { 'cf-connecting-ip': '198.51.100.8' } },
          harness.env,
        )
        expect(otherIp.status).toBe(302)

        const stored = await harness.db
          .prepare('SELECT key, count FROM rate_limits')
          .all<{ key: string; count: number }>()
        expect(stored.results.length).toBeGreaterThanOrEqual(1)
        expect(stored.results.every((row) => row.key !== '198.51.100.7')).toBe(true)
      },
      { envOverrides: { AUTH_RATE_LIMIT_MAX: '2' } },
    )
  })

  test('invitation preview rate limit applies per IP', async () => {
    await withHarness(
      async (harness) => {
        for (let attempt = 0; attempt < 2; attempt += 1) {
          const response = await app.request(
            `${TEST_ORIGIN}/api/invitations/preview`,
            {
              method: 'POST',
              headers: {
                Origin: TEST_ORIGIN,
                'Content-Type': 'application/json',
                'cf-connecting-ip': '198.51.100.20',
              },
              body: JSON.stringify({ token: 'z'.repeat(32) }),
            },
            harness.env,
          )
          expect(response.status).toBe(404)
        }
        const limited = await app.request(
          `${TEST_ORIGIN}/api/invitations/preview`,
          {
            method: 'POST',
            headers: {
              Origin: TEST_ORIGIN,
              'Content-Type': 'application/json',
              'cf-connecting-ip': '198.51.100.20',
            },
            body: JSON.stringify({ token: 'z'.repeat(32) }),
          },
          harness.env,
        )
        expect(limited.status).toBe(429)
        expect(((await limited.json()) as { error: { code: string } }).error.code).toBe('RATE_LIMITED')
      },
      { envOverrides: { INVITE_PREVIEW_RATE_LIMIT_MAX: '2' } },
    )
  })
})
