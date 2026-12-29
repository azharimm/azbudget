/**
 * Phase 2 auth test harness: migrated in-memory D1, in-memory KV, a fake
 * Google OIDC provider (same code path as production), and thin request helpers.
 */
import { createFakeGoogleProvider, type FakeGoogleAccount, type FakeGoogleProvider } from '../../scripts/fake-google'
import { BunMemoryKv } from '../../scripts/bun-kv'
import type { AppEnv } from '@/server/env'
import { app } from '@/server/app'
import { dateInTimeZone } from '@/shared/calendar'
import { createTestDb } from './index'
import type { BunSqliteDatabase } from '../../scripts/bun-d1'

export const TEST_ORIGIN = 'http://localhost'
export const TEST_CLIENT_ID = 'azbudget-test-client.apps.googleusercontent.com'
export const TEST_CLIENT_SECRET = 'azbudget-test-secret'
export const TEST_IP = '203.0.113.10'

export const DEFAULT_GOOGLE_ACCOUNTS: FakeGoogleAccount[] = [
  { sub: 'google-sub-owner', email: 'owner@example.test', name: 'Raka Owner' },
  { sub: 'google-sub-partner', email: 'partner@example.test', name: 'Sinta Partner' },
  { sub: 'google-sub-outsider', email: 'outsider@example.test', name: 'Tono Outsider' },
  { sub: 'google-sub-fourth', email: 'fourth@example.test', name: 'Dewi Fourth' },
]

let providerCounter = 0

export interface AuthTestHarness {
  db: BunSqliteDatabase
  kv: BunMemoryKv
  env: AppEnv
  provider: FakeGoogleProvider
  close: () => void
}

export interface AuthHarnessOptions {
  accounts?: FakeGoogleAccount[]
  envOverrides?: Record<string, string | undefined>
}

export async function createAuthHarness(options: AuthHarnessOptions = {}): Promise<AuthTestHarness> {
  const db = createTestDb()
  const kv = new BunMemoryKv()
  providerCounter += 1
  const baseUrl = `http://fake-google-${providerCounter}.test`
  const provider = await createFakeGoogleProvider({
    clientId: TEST_CLIENT_ID,
    clientSecret: TEST_CLIENT_SECRET,
    baseUrl,
    accounts: options.accounts ?? DEFAULT_GOOGLE_ACCOUNTS,
  })
  const env = {
    DB: db,
    OAUTH_KV: kv,
    APP_NAME: 'AzBudget',
    APP_ENV: 'test',
    GOOGLE_CLIENT_ID: TEST_CLIENT_ID,
    GOOGLE_CLIENT_SECRET: TEST_CLIENT_SECRET,
    GOOGLE_AUTH_ENDPOINT: provider.authorizationEndpoint,
    GOOGLE_TOKEN_ENDPOINT: provider.tokenEndpoint,
    GOOGLE_JWKS_ENDPOINT: provider.jwksEndpoint,
    ...options.envOverrides,
  } as unknown as AppEnv

  const originalFetch = globalThis.fetch
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const request =
      input instanceof Request
        ? input
        : new Request(input instanceof URL ? input.toString() : input, init)
    const handled = await provider.handle(request)
    if (handled) return handled
    return originalFetch(request)
  }) as typeof fetch

  return {
    db,
    kv,
    env,
    provider,
    close: () => {
      globalThis.fetch = originalFetch
      db.close()
    },
  }
}

export function readSetCookie(response: Response, name: string): string | null {
  const cookies = response.headers.getSetCookie()
  for (const cookie of cookies) {
    const [pair] = cookie.split(';')
    if (!pair) continue
    const index = pair.indexOf('=')
    if (index <= 0) continue
    if (pair.slice(0, index).trim() === name) {
      return decodeURIComponent(pair.slice(index + 1).trim())
    }
  }
  return null
}

export function findSetCookie(response: Response, name: string): string | null {
  return (
    response.headers
      .getSetCookie()
      .find((cookie) => cookie.startsWith(`${name}=`)) ?? null
  )
}

export interface SignInResult {
  startResponse: Response
  callbackResponse: Response
  sessionToken: string
  sessionCookie: string
  callbackLocation: URL
  user: FakeGoogleAccount
}

export interface SignInOptions {
  accountIndex?: number
  next?: string
  ip?: string
  existingOAuthCookie?: string
}

/**
 * Runs the full browser-equivalent sign-in against the fake provider:
 * /api/auth/google/start -> provider account choice -> /auth/google/callback.
 */
export async function signInWithFakeGoogle(
  harness: AuthTestHarness,
  options: SignInOptions = {},
): Promise<SignInResult> {
  const ip = options.ip ?? TEST_IP
  const query = options.next ? `?next=${encodeURIComponent(options.next)}` : ''
  const startResponse = await app.request(
    `${TEST_ORIGIN}/api/auth/google/start${query}`,
    { headers: { 'cf-connecting-ip': ip } },
    harness.env,
  )
  if (startResponse.status !== 302) {
    throw new Error(`Google start did not redirect (status ${startResponse.status})`)
  }
  const authUrl = new URL(startResponse.headers.get('location') ?? '')
  const chooseUrl = new URL(authUrl.toString())
  chooseUrl.searchParams.set('account', String(options.accountIndex ?? 0))
  const authorize = await harness.provider.handle(new Request(chooseUrl.toString()))
  if (!authorize || authorize.status !== 302) {
    throw new Error('Fake Google provider did not authorize the account')
  }
  const callbackLocation = new URL(authorize.headers.get('location') ?? '')
  const oauthCookie =
    options.existingOAuthCookie ?? readSetCookie(startResponse, 'azbudget_oauth_state') ?? ''
  const callbackResponse = await app.request(
    `${TEST_ORIGIN}${callbackLocation.pathname}${callbackLocation.search}`,
    {
      headers: {
        cookie: `azbudget_oauth_state=${oauthCookie}`,
        'cf-connecting-ip': ip,
      },
    },
    harness.env,
  )
  const sessionToken = readSetCookie(callbackResponse, 'azbudget_session') ?? ''
  const finalLocation = new URL(callbackResponse.headers.get('location') ?? '/', TEST_ORIGIN)
  return {
    startResponse,
    callbackResponse,
    sessionToken,
    sessionCookie: sessionToken ? `azbudget_session=${sessionToken}` : '',
    callbackLocation: finalLocation,
    user: harness.provider.accounts[options.accountIndex ?? 0]!,
  }
}

export interface ApiRequestOptions {
  method?: string
  cookie?: string
  body?: unknown
  headers?: Record<string, string>
}

export async function apiRequest(
  harness: AuthTestHarness,
  path: string,
  options: ApiRequestOptions = {},
): Promise<Response> {
  const method = options.method ?? 'GET'
  const headers: Record<string, string> = {
    Origin: TEST_ORIGIN,
    ...options.headers,
  }
  if (options.cookie) headers.Cookie = options.cookie
  let body: string | undefined
  if (options.body !== undefined) {
    headers['Content-Type'] = 'application/json'
    body = JSON.stringify(options.body)
  }
  return app.request(`${TEST_ORIGIN}${path}`, { method, headers, body }, harness.env)
}

export function sampleOnboardingInput(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  const today = dateInTimeZone(Date.now(), 'Asia/Jakarta')
  return {
    householdName: 'Keluarga Raka & Sinta',
    timezone: 'Asia/Jakarta',
    accounts: [
      {
        name: 'Bank Bersama',
        type: 'bank',
        owner: 'joint',
        openingBalance: 5_000_000,
        openingDate: today,
      },
      {
        name: 'Dompet Dapur',
        type: 'bank',
        isDedicatedPocket: true,
        owner: 'joint',
        openingBalance: 500_000,
        openingDate: today,
      },
    ],
    budgetItems: [
      {
        name: 'Belanja Dapur',
        kind: 'expense',
        owner: 'joint',
        plannedAmount: 1_500_000,
        mode: 'summary_pocket',
        pocketAccountIndex: 1,
      },
      {
        name: 'Transportasi',
        kind: 'expense',
        owner: 'self',
        plannedAmount: 600_000,
        mode: 'detail',
      },
      {
        name: 'Dana Darurat',
        kind: 'goal_deposit',
        owner: 'joint',
        plannedAmount: 500_000,
        goalIndex: 0,
      },
    ],
    goals: [
      {
        name: 'Dana Darurat',
        targetAmount: 10_000_000,
        accountIndex: 0,
        initialAllocation: 250_000,
      },
    ],
    invite: null,
    ...overrides,
  }
}
