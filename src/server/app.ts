import { Hono, type Context, type MiddlewareHandler } from 'hono'
import type { ContentfulStatusCode } from 'hono/utils/http-status'
import type { AppEnv } from './env'
import { applySecurityHeaders, redactLogText } from './security'
import { AppError, isAppError } from '@/shared/errors'
import { LIMITS } from '@/shared/constants'
import { dateInTimeZone } from '@/shared/calendar'
import { csvExportScopeSchema } from '@/shared/phase6'
import {
  OAUTH_STATE_TTL_SECONDS,
  SESSION_COOKIE,
  type HouseholdOverview,
  type InvitationAcceptInput,
  type InvitationCreateInput,
  type InvitationPreviewResponse,
  type MeResponse,
  type OnboardingInput,
  type OnboardingResponse,
} from '@/shared/auth'
import {
  normalizeNextPath,
  pkceChallenge,
  randomToken,
  sha256Hex,
  timingSafeEqualText,
} from './auth/crypto'
import {
  clearCookie,
  isSecureRequest,
  parseCookieHeader,
  readCookie,
  serializeCookie,
} from './auth/cookies'
import {
  OidcError,
  buildGoogleAuthorizationUrl,
  exchangeGoogleCode,
  readGoogleOidcRuntime,
  verifyGoogleIdToken,
} from './auth/oidc'
import { clientIdentifier, enforceRateLimit, readRateLimitMax } from './rate-limit'
import {
  acknowledgeMonthlyReview,
  acceptInvitation,
  closeBudgetPeriod,
  completeOnboarding,
  createBudgetItem,
  createBudgetPeriod,
  createFundingRecord,
  createInvitation,
  createSession,
  createTransfer,
  deleteBudgetItem,
  deleteFinancialEvent,
  getAuditTrail,
  getBudgetWorkspace,
  getFinancialEventDetail,
  getHistory,
  getHouseholdForMember,
  getHouseholdOverview,
  getMe,
  listInvitations,
  previewInvitation,
  previewSummaryReport,
  recordAccountAdjustment,
  recordDetailEvent,
  removeMember,
  reopenBudgetPeriod,
  resolveSession,
  reviseBudgetItem,
  revokeInvitation,
  revokeSessionByHash,
  saveMonthlyReview,
  saveSummaryReport,
  updateBudgetItem,
  updateFinancialEvent,
  updateHousehold,
  updateUserProfile,
  upsertUserByOidc,
  createAccount,
  updateAccount,
  previewAccountReconcile,
  reconcileAccount,
  archiveAccount,
  getAccountsWorkspace,
  getGoalsWorkspace,
  getHouseholdSummary,
  createGoal,
  updateGoal,
  completeGoal,
  allocateToGoal,
  releaseGoalAllocation,
  useGoalFunds,
  purchaseAsset,
  recordAssetValuation,
  borrowLiability,
  payLiability,
  createManualAsset,
  createManualLiability,
  createLiabilitySnapshot,
  pullSyncChanges,
  pushSyncOperations,
  exportHouseholdBackup,
  exportHouseholdCsv,
  previewHouseholdImport,
  commitHouseholdImport,
  getHouseholdEmptyStatus,
  createEmptyHousehold,
  deleteHouseholdSpace,
  type AuthenticatedIdentity,
} from './services'

interface ApiVariables {
  auth: AuthenticatedIdentity
  requestId: string
}

type AppContext = { Bindings: AppEnv; Variables: ApiVariables }

const OAUTH_STATE_COOKIE = 'azbudget_oauth_state'
const OAUTH_STATE_PREFIX = 'oauth:state:'
const UNSAFE_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE'])

interface OAuthStateRecord {
  nonce: string
  codeVerifier: string
  next: string
  redirectUri: string
  createdAt: number
}

function requestOrigin(request: Request): string {
  const url = new URL(request.url)
  const forwardedProto = request.headers.get('x-forwarded-proto')?.split(',')[0]?.trim()
  const forwardedHost = request.headers.get('x-forwarded-host')?.split(',')[0]?.trim()
  const proto = forwardedProto || url.protocol.replace(/:$/, '')
  const host = forwardedHost || request.headers.get('host') || url.host
  return `${proto}://${host}`
}

/**
 * Cross-site request forgery guard for cookie-authenticated mutations.
 * Browsers always send Origin on fetch/forms for unsafe methods; non-browser
 * clients without Origin still pass, but a mismatched Origin or cross-site
 * fetch metadata is rejected.
 */
function assertSameOrigin(request: Request): void {
  const site = request.headers.get('sec-fetch-site')
  if (site === 'cross-site' || site === 'same-site') {
    throw new AppError('FORBIDDEN', 'Cross-site request was rejected.')
  }
  const origin = request.headers.get('origin')
  if (!origin) return
  let normalized: string
  try {
    normalized = new URL(origin).origin
  } catch {
    throw new AppError('FORBIDDEN', 'Request origin is invalid.')
  }
  const allowed = new Set([requestOrigin(request), new URL(request.url).origin])
  if (!allowed.has(normalized)) {
    throw new AppError('FORBIDDEN', 'Request origin does not match this site.')
  }
}

async function readJsonBody(request: Request): Promise<unknown> {
  const text = await request.text()
  if (!text.trim()) return {}
  try {
    return JSON.parse(text) as unknown
  } catch {
    throw new AppError('VALIDATION_ERROR', 'Request body must be valid JSON.')
  }
}

function appendCookie(c: { header: (name: string, value: string, options: { append: boolean }) => void }, cookie: string): void {
  c.header('Set-Cookie', cookie, { append: true })
}

function sessionCookie(token: string, request: Request): string {
  return serializeCookie(SESSION_COOKIE, token, {
    maxAgeSeconds: LIMITS.sessionTtlDays * 86_400,
    secure: isSecureRequest(request),
    sameSite: 'Lax',
    path: '/',
  })
}

function oauthStateCookie(state: string, request: Request): string {
  return serializeCookie(OAUTH_STATE_COOKIE, state, {
    maxAgeSeconds: OAUTH_STATE_TTL_SECONDS,
    secure: isSecureRequest(request),
    sameSite: 'Lax',
    path: '/auth/google/callback',
  })
}

function invitationUrl(request: Request, token: string): string {
  return `${requestOrigin(request)}/invite/${encodeURIComponent(token)}`
}

function languageErrorRedirect(reason: string, detail?: string): string {
  const params = new URLSearchParams({ reason })
  if (detail) params.set('detail', detail)
  return `/auth/error?${params.toString()}`
}

export const app = new Hono<AppContext>()

app.use('*', async (c, next) => {
  const requestId = c.req.header('x-request-id')?.trim() || crypto.randomUUID()
  c.set('requestId', requestId)
  if (UNSAFE_METHODS.has(c.req.method)) assertSameOrigin(c.req.raw)
  await next()
  c.header('Cache-Control', 'no-store')
  c.res = applySecurityHeaders(c.res, c.req.raw, {
    kind: 'api',
    requestId,
  })
})

const requireAuth: MiddlewareHandler<AppContext> = async (c, next) => {
  const token = readCookie(c.req.raw, SESSION_COOKIE)
  const resolution = await resolveSession(c.env.DB, token, Date.now())
  if (!resolution.ok) {
    if (token) appendCookie(c, clearCookie(SESSION_COOKIE, isSecureRequest(c.req.raw)))
    if (resolution.reason === 'expired' || resolution.reason === 'revoked') {
      throw new AppError('SESSION_EXPIRED', 'Session is no longer valid.')
    }
    throw new AppError('UNAUTHENTICATED', 'Sign in is required.')
  }
  c.set('auth', resolution.auth)
  await next()
}

function requireMembership(auth: AuthenticatedIdentity): NonNullable<AuthenticatedIdentity['membership']> {
  if (!auth.membership) {
    throw new AppError('FORBIDDEN', 'An active household membership is required.', {
      reason: 'NO_HOUSEHOLD',
    })
  }
  return auth.membership
}

// ---------------------------------------------------------------------------
// Health
// ---------------------------------------------------------------------------

app.get('/api/health', (c) =>
  c.json({
    ok: true,
    service: 'AzBudget',
    phase: 7,
    time: new Date().toISOString(),
  }),
)

// ---------------------------------------------------------------------------
// Google OIDC sign-in (authorization code + PKCE + state + nonce)
// ---------------------------------------------------------------------------

app.get('/api/auth/google/start', async (c) => {
  const request = c.req.raw
  await enforceRateLimit(c.env.DB, {
    scope: 'auth:start',
    identifier: clientIdentifier(request),
    max: readRateLimitMax(c.env.AUTH_RATE_LIMIT_MAX, 40),
    windowSeconds: 600,
  })

  const runtime = readGoogleOidcRuntime(c.env)
  if (!runtime) {
    return c.redirect(languageErrorRedirect('unavailable'), 302)
  }

  const state = randomToken(32)
  const nonce = randomToken(24)
  const codeVerifier = randomToken(48)
  const codeChallenge = await pkceChallenge(codeVerifier)
  const next = normalizeNextPath(c.req.query('next'), '/')
  const redirectUri = new URL('/auth/google/callback', requestOrigin(request)).toString()
  const record: OAuthStateRecord = {
    nonce,
    codeVerifier,
    next,
    redirectUri,
    createdAt: Date.now(),
  }
  await c.env.OAUTH_KV.put(`${OAUTH_STATE_PREFIX}${state}`, JSON.stringify(record), {
    expirationTtl: OAUTH_STATE_TTL_SECONDS,
  })

  appendCookie(c, oauthStateCookie(state, request))
  return c.redirect(
    buildGoogleAuthorizationUrl(runtime, { redirectUri, state, nonce, codeChallenge }),
    302,
  )
})

app.get('/auth/google/callback', async (c) => {
  const request = c.req.raw
  const secure = isSecureRequest(request)
  const clearStateCookie = () =>
    appendCookie(
      c,
      serializeCookie(OAUTH_STATE_COOKIE, '', {
        maxAgeSeconds: 0,
        secure,
        sameSite: 'Lax',
        path: '/auth/google/callback',
      }),
    )

  const state = c.req.query('state') ?? ''
  const code = c.req.query('code') ?? ''
  const denied = c.req.query('error')

  if (denied) {
    if (state) await c.env.OAUTH_KV.delete(`${OAUTH_STATE_PREFIX}${state}`)
    clearStateCookie()
    const reason = denied === 'access_denied' ? 'denied' : 'failed'
    return c.redirect(languageErrorRedirect(reason), 302)
  }
  if (!state || !code) {
    clearStateCookie()
    return c.redirect(languageErrorRedirect('failed', 'missing_code'), 302)
  }

  try {
    await enforceRateLimit(c.env.DB, {
      scope: 'auth:callback',
      identifier: clientIdentifier(request),
      max: readRateLimitMax(c.env.AUTH_RATE_LIMIT_MAX, 40),
      windowSeconds: 600,
    })
  } catch (error) {
    if (!isAppError(error)) throw error
    clearStateCookie()
    return c.redirect(languageErrorRedirect('rate_limited'), 302)
  }

  let record: OAuthStateRecord | null = null
  try {
    const raw = await c.env.OAUTH_KV.get(`${OAUTH_STATE_PREFIX}${state}`, 'json')
    if (raw && typeof raw === 'object') record = raw as OAuthStateRecord
  } catch {
    record = null
  }
  // State is single-use: remove it before any further processing.
  await c.env.OAUTH_KV.delete(`${OAUTH_STATE_PREFIX}${state}`)

  if (!record) {
    clearStateCookie()
    return c.redirect(languageErrorRedirect('expired'), 302)
  }
  const cookieState = parseCookieHeader(request.headers.get('cookie'))[OAUTH_STATE_COOKIE] ?? ''
  if (!cookieState || !timingSafeEqualText(cookieState, state)) {
    clearStateCookie()
    return c.redirect(languageErrorRedirect('failed', 'state_mismatch'), 302)
  }

  const runtime = readGoogleOidcRuntime(c.env)
  if (!runtime) {
    clearStateCookie()
    return c.redirect(languageErrorRedirect('unavailable'), 302)
  }

  try {
    const { idToken } = await exchangeGoogleCode(runtime, {
      code,
      redirectUri: record.redirectUri,
      codeVerifier: record.codeVerifier,
    })
    const { identity } = await verifyGoogleIdToken(runtime, idToken, {
      clientId: runtime.clientId,
      nonce: record.nonce,
      nowMs: Date.now(),
    })
    const nowMs = Date.now()
    const nowIso = new Date(nowMs).toISOString()
    const user = await upsertUserByOidc(c.env.DB, identity, nowIso)
    const session = await createSession(c.env.DB, user.id, {
      nowMs,
      userAgent: request.headers.get('user-agent'),
    })

    const resolution = await resolveSession(c.env.DB, session.token, nowMs)
    const hasMembership = resolution.ok && resolution.auth.membership !== null
    const next = normalizeNextPath(record.next, '/')
    const target = hasMembership ? next : next === '/' || next === '/onboarding' ? '/onboarding' : next

    appendCookie(c, sessionCookie(session.token, request))
    clearStateCookie()
    return c.redirect(target, 302)
  } catch (error) {
    clearStateCookie()
    if (error instanceof OidcError) {
      console.warn(JSON.stringify({ event: 'auth.callback.failed', reason: error.reason }))
      return c.redirect(languageErrorRedirect('failed', error.reason), 302)
    }
    if (isAppError(error)) {
      console.warn(JSON.stringify({ event: 'auth.callback.failed', reason: error.code }))
      return c.redirect(languageErrorRedirect('failed', error.code.toLowerCase()), 302)
    }
    console.error(
      JSON.stringify({
        event: 'auth.callback.error',
        requestId: c.get('requestId'),
        message: redactLogText(error instanceof Error ? error.message : 'unknown'),
      }),
    )
    return c.redirect(languageErrorRedirect('failed'), 302)
  }
})

// ---------------------------------------------------------------------------
// Session + profile
// ---------------------------------------------------------------------------

app.get('/api/auth/me', requireAuth, async (c) => {
  const auth = c.get('auth')
  const me = await getMe(c.env.DB, auth.user.id)
  return c.json(me satisfies MeResponse)
})

app.post('/api/auth/logout', async (c) => {
  const token = readCookie(c.req.raw, SESSION_COOKIE)
  if (token) {
    await revokeSessionByHash(c.env.DB, await sha256Hex(token), new Date().toISOString())
  }
  appendCookie(c, clearCookie(SESSION_COOKIE, isSecureRequest(c.req.raw)))
  return c.json({ ok: true })
})

app.patch('/api/me', requireAuth, async (c) => {
  const auth = c.get('auth')
  const body = await readJsonBody(c.req.raw)
  const user = await updateUserProfile(
    c.env.DB,
    auth.user.id,
    body as Parameters<typeof updateUserProfile>[2],
    new Date().toISOString(),
  )
  return c.json({ user })
})

// ---------------------------------------------------------------------------
// Onboarding
// ---------------------------------------------------------------------------

app.post('/api/onboarding', requireAuth, async (c) => {
  const auth = c.get('auth')
  const body = (await readJsonBody(c.req.raw)) as OnboardingInput
  const nowMs = Date.now()
  const result = await completeOnboarding(c.env.DB, {
    userId: auth.user.id,
    rawInput: body,
    nowMs,
  })
  const overview: HouseholdOverview = await getHouseholdOverview(c.env.DB, result.householdId)
  const response: OnboardingResponse = {
    householdId: result.householdId,
    month: result.month,
    overview,
    invitation: result.invitation
      ? {
          url: invitationUrl(c.req.raw, result.invitation.token),
          expiresAt: result.invitation.expiresAt,
        }
      : null,
  }
  return c.json(response, 201)
})

// ---------------------------------------------------------------------------
// Household overview + membership-scoped reads (AC-02)
// ---------------------------------------------------------------------------

app.get('/api/household/overview', requireAuth, async (c) => {
  const auth = c.get('auth')
  const membership = requireMembership(auth)
  const overview = await getHouseholdOverview(c.env.DB, membership.household.id)
  return c.json(overview)
})

app.patch('/api/household', requireAuth, async (c) => {
  const auth = c.get('auth')
  const membership = requireMembership(auth)
  const body = await readJsonBody(c.req.raw)
  const household = await updateHousehold(c.env.DB, {
    householdId: membership.household.id,
    actorUserId: auth.user.id,
    rawInput: body as Parameters<typeof updateHousehold>[1]['rawInput'],
    nowMs: Date.now(),
  })
  return c.json({ household })
})

app.get('/api/households/:id', requireAuth, async (c) => {
  const auth = c.get('auth')
  const result = await getHouseholdForMember(c.env.DB, c.req.param('id'), auth.user.id)
  if (!result) throw new AppError('NOT_FOUND', 'Household was not found.')
  return c.json(result)
})

app.get('/api/financial-events/:id', requireAuth, async (c) => {
  const auth = c.get('auth')
  const membership = requireMembership(auth)
  const event = await getFinancialEventDetail(
    c.env.DB,
    membership.household.id,
    c.req.param('id'),
  )
  if (!event) throw new AppError('NOT_FOUND', 'Financial event was not found.')
  return c.json(event)
})

app.delete('/api/members/:userId', requireAuth, async (c) => {
  const auth = c.get('auth')
  const membership = requireMembership(auth)
  const result = await removeMember(c.env.DB, {
    householdId: membership.household.id,
    actorUserId: auth.user.id,
    memberUserId: c.req.param('userId'),
    nowMs: Date.now(),
  })
  return c.json(result)
})

// ---------------------------------------------------------------------------
// Invitations
// ---------------------------------------------------------------------------

app.post('/api/invitations/preview', async (c) => {
  await enforceRateLimit(c.env.DB, {
    scope: 'invite:preview',
    identifier: clientIdentifier(c.req.raw),
    max: readRateLimitMax(c.env.INVITE_PREVIEW_RATE_LIMIT_MAX, 60),
    windowSeconds: 600,
  })
  const body = await readJsonBody(c.req.raw)
  const preview: InvitationPreviewResponse = await previewInvitation(
    c.env.DB,
    body as { token: string },
    Date.now(),
  )
  return c.json(preview)
})

app.post('/api/invitations/accept', requireAuth, async (c) => {
  const auth = c.get('auth')
  await enforceRateLimit(c.env.DB, {
    scope: 'invite:accept',
    identifier: `${clientIdentifier(c.req.raw)}:${auth.user.id}`,
    max: readRateLimitMax(c.env.INVITE_ACCEPT_RATE_LIMIT_MAX, 30),
    windowSeconds: 600,
  })
  const body = (await readJsonBody(c.req.raw)) as InvitationAcceptInput
  const result = await acceptInvitation(c.env.DB, {
    rawInput: body,
    userId: auth.user.id,
    userEmail: auth.user.email,
    nowMs: Date.now(),
  })
  return c.json(result)
})

app.get('/api/invitations', requireAuth, async (c) => {
  const auth = c.get('auth')
  const membership = requireMembership(auth)
  const invitations = await listInvitations(c.env.DB, {
    householdId: membership.household.id,
    actorUserId: auth.user.id,
    nowMs: Date.now(),
  })
  return c.json({ invitations })
})

app.post('/api/invitations', requireAuth, async (c) => {
  const auth = c.get('auth')
  const membership = requireMembership(auth)
  const body = (await readJsonBody(c.req.raw)) as InvitationCreateInput
  const created = await createInvitation(c.env.DB, {
    householdId: membership.household.id,
    actorUserId: auth.user.id,
    rawInput: body,
    nowMs: Date.now(),
  })
  return c.json(
    {
      invitation: created.invitation,
      url: invitationUrl(c.req.raw, created.token),
    },
    201,
  )
})

app.post('/api/invitations/:id/revoke', requireAuth, async (c) => {
  const auth = c.get('auth')
  const membership = requireMembership(auth)
  const invitation = await revokeInvitation(c.env.DB, {
    householdId: membership.household.id,
    actorUserId: auth.user.id,
    invitationId: c.req.param('id'),
    nowMs: Date.now(),
  })
  return c.json({ invitation })
})

// ---------------------------------------------------------------------------
// Phase 3: budget workspace, funding, detail events, summary reports, history
// ---------------------------------------------------------------------------

function withOperationContext(
  c: Context<AppContext>,
  membership: NonNullable<AuthenticatedIdentity['membership']>,
  body: unknown,
): Record<string, unknown> {
  const auth = c.get('auth')
  const raw =
    body !== null && typeof body === 'object' && !Array.isArray(body)
      ? (body as Record<string, unknown>)
      : {}
  return {
    ...raw,
    householdId: membership.household.id,
    actorUserId: auth.user.id,
    today: dateInTimeZone(Date.now(), membership.household.timezone),
  }
}

function queryText(value: string | undefined): string | undefined {
  return value && value.trim() ? value.trim() : undefined
}

app.get('/api/budget', requireAuth, async (c) => {
  const auth = c.get('auth')
  const membership = requireMembership(auth)
  const month = queryText(c.req.query('month')) ?? null
  const workspace = await getBudgetWorkspace(c.env.DB, {
    householdId: membership.household.id,
    month,
    nowMs: Date.now(),
  })
  return c.json(workspace)
})

app.post('/api/budget/periods', requireAuth, async (c) => {
  const auth = c.get('auth')
  const membership = requireMembership(auth)
  const body = await readJsonBody(c.req.raw)
  const result = await createBudgetPeriod(
    c.env.DB,
    withOperationContext(c, membership, body),
  )
  return c.json(result, 201)
})

app.post('/api/budget/periods/:id/close', requireAuth, async (c) => {
  const auth = c.get('auth')
  const membership = requireMembership(auth)
  const body = await readJsonBody(c.req.raw)
  const input = withOperationContext(c, membership, body)
  input.periodId = c.req.param('id')
  const result = await closeBudgetPeriod(c.env.DB, input)
  return c.json(result)
})

app.post('/api/budget/periods/:id/reopen', requireAuth, async (c) => {
  const auth = c.get('auth')
  const membership = requireMembership(auth)
  const body = await readJsonBody(c.req.raw)
  const input = withOperationContext(c, membership, body)
  input.periodId = c.req.param('id')
  const result = await reopenBudgetPeriod(c.env.DB, input)
  return c.json(result)
})

app.post('/api/budget/items', requireAuth, async (c) => {
  const auth = c.get('auth')
  const membership = requireMembership(auth)
  const body = await readJsonBody(c.req.raw)
  const result = await createBudgetItem(c.env.DB, withOperationContext(c, membership, body))
  return c.json(result, 201)
})

app.patch('/api/budget/items/:id', requireAuth, async (c) => {
  const auth = c.get('auth')
  const membership = requireMembership(auth)
  const body = await readJsonBody(c.req.raw)
  const input = withOperationContext(c, membership, body)
  input.itemId = c.req.param('id')
  const result = await updateBudgetItem(c.env.DB, input)
  return c.json(result)
})

app.delete('/api/budget/items/:id', requireAuth, async (c) => {
  const auth = c.get('auth')
  const membership = requireMembership(auth)
  const body = await readJsonBody(c.req.raw)
  const input = withOperationContext(c, membership, body)
  input.itemId = c.req.param('id')
  const result = await deleteBudgetItem(c.env.DB, input)
  return c.json(result)
})

app.post('/api/budget/items/:id/revisions', requireAuth, async (c) => {
  const auth = c.get('auth')
  const membership = requireMembership(auth)
  const body = await readJsonBody(c.req.raw)
  const input = withOperationContext(c, membership, body)
  input.itemId = c.req.param('id')
  const result = await reviseBudgetItem(c.env.DB, input)
  return c.json(result, 201)
})

app.post('/api/budget/items/:id/funding', requireAuth, async (c) => {
  const auth = c.get('auth')
  const membership = requireMembership(auth)
  const body = await readJsonBody(c.req.raw)
  const input = withOperationContext(c, membership, body)
  input.itemId = c.req.param('id')
  const result = await createFundingRecord(c.env.DB, input)
  return c.json(result, 201)
})

app.post('/api/budget/review', requireAuth, async (c) => {
  const auth = c.get('auth')
  const membership = requireMembership(auth)
  const body = await readJsonBody(c.req.raw)
  const result = await saveMonthlyReview(c.env.DB, withOperationContext(c, membership, body))
  return c.json(result)
})

app.post('/api/budget/review/acknowledge', requireAuth, async (c) => {
  const auth = c.get('auth')
  const membership = requireMembership(auth)
  const body = await readJsonBody(c.req.raw)
  const result = await acknowledgeMonthlyReview(c.env.DB, withOperationContext(c, membership, body))
  return c.json(result)
})

app.post('/api/events', requireAuth, async (c) => {
  const auth = c.get('auth')
  const membership = requireMembership(auth)
  const body = await readJsonBody(c.req.raw)
  const result = await recordDetailEvent(
    c.env.DB,
    withOperationContext(c, membership, body) as unknown as Parameters<typeof recordDetailEvent>[1],
  )
  return c.json(result, 201)
})

app.patch('/api/events/:id', requireAuth, async (c) => {
  const auth = c.get('auth')
  const membership = requireMembership(auth)
  const body = await readJsonBody(c.req.raw)
  const input = withOperationContext(c, membership, body)
  input.eventId = c.req.param('id')
  const result = await updateFinancialEvent(c.env.DB, input)
  return c.json(result)
})

app.delete('/api/events/:id', requireAuth, async (c) => {
  const auth = c.get('auth')
  const membership = requireMembership(auth)
  const body = await readJsonBody(c.req.raw)
  const input = withOperationContext(c, membership, body)
  input.eventId = c.req.param('id')
  const result = await deleteFinancialEvent(c.env.DB, input)
  return c.json(result)
})

app.post('/api/transfers', requireAuth, async (c) => {
  const auth = c.get('auth')
  const membership = requireMembership(auth)
  const body = await readJsonBody(c.req.raw)
  const result = await createTransfer(
    c.env.DB,
    withOperationContext(c, membership, body) as unknown as Parameters<typeof createTransfer>[1],
  )
  return c.json(result, 201)
})

app.post('/api/adjustments', requireAuth, async (c) => {
  const auth = c.get('auth')
  const membership = requireMembership(auth)
  const body = await readJsonBody(c.req.raw)
  const result = await recordAccountAdjustment(c.env.DB, withOperationContext(c, membership, body))
  return c.json(result, 201)
})

app.post('/api/summary-reports/preview', requireAuth, async (c) => {
  const auth = c.get('auth')
  const membership = requireMembership(auth)
  const body = await readJsonBody(c.req.raw)
  const result = await previewSummaryReport(c.env.DB, body, {
    householdId: membership.household.id,
    today: dateInTimeZone(Date.now(), membership.household.timezone),
  })
  return c.json(result)
})

app.post('/api/summary-reports', requireAuth, async (c) => {
  const auth = c.get('auth')
  const membership = requireMembership(auth)
  const body = await readJsonBody(c.req.raw)
  const result = await saveSummaryReport(
    c.env.DB,
    withOperationContext(c, membership, body) as unknown as Parameters<typeof saveSummaryReport>[1],
  )
  return c.json(result, 201)
})

app.get('/api/history', requireAuth, async (c) => {
  const auth = c.get('auth')
  const membership = requireMembership(auth)
  const limitRaw = queryText(c.req.query('limit'))
  const limit = limitRaw ? Number.parseInt(limitRaw, 10) : undefined
  const result = await getHistory(c.env.DB, membership.household.id, {
    month: queryText(c.req.query('month')) ?? null,
    accountId: queryText(c.req.query('accountId')) ?? null,
    budgetItemId: queryText(c.req.query('budgetItemId')) ?? null,
    createdBy: queryText(c.req.query('createdBy')) ?? null,
    search: queryText(c.req.query('search')) ?? null,
    kind: queryText(c.req.query('kind')) ?? null,
    status: queryText(c.req.query('status')) ?? null,
    limit: limit !== undefined && Number.isFinite(limit) ? limit : undefined,
  })
  return c.json(result)
})

app.get('/api/audit', requireAuth, async (c) => {
  const auth = c.get('auth')
  const membership = requireMembership(auth)
  const limitRaw = queryText(c.req.query('limit'))
  const limit = limitRaw ? Number.parseInt(limitRaw, 10) : undefined
  const result = await getAuditTrail(c.env.DB, membership.household.id, {
    entityType: queryText(c.req.query('entityType')) ?? null,
    entityId: queryText(c.req.query('entityId')) ?? null,
    actorUserId: queryText(c.req.query('actorUserId')) ?? null,
    search: queryText(c.req.query('search')) ?? null,
    limit: limit !== undefined && Number.isFinite(limit) ? limit : undefined,
  })
  return c.json(result)
})

// ---------------------------------------------------------------------------
// Phase 4: accounts, goals, manual assets/liabilities, household summary
// ---------------------------------------------------------------------------

app.get('/api/accounts', requireAuth, async (c) => {
  const auth = c.get('auth')
  const membership = requireMembership(auth)
  const workspace = await getAccountsWorkspace(c.env.DB, {
    householdId: membership.household.id,
    nowMs: Date.now(),
  })
  return c.json(workspace)
})

app.post('/api/accounts', requireAuth, async (c) => {
  const auth = c.get('auth')
  const membership = requireMembership(auth)
  const body = await readJsonBody(c.req.raw)
  const result = await createAccount(c.env.DB, withOperationContext(c, membership, body) as never)
  return c.json(result, 201)
})

app.patch('/api/accounts/:id', requireAuth, async (c) => {
  const auth = c.get('auth')
  const membership = requireMembership(auth)
  const body = await readJsonBody(c.req.raw)
  const input = withOperationContext(c, membership, body)
  input.accountId = c.req.param('id')
  const result = await updateAccount(c.env.DB, input)
  return c.json(result)
})

app.post('/api/accounts/:id/reconcile/preview', requireAuth, async (c) => {
  const auth = c.get('auth')
  const membership = requireMembership(auth)
  const body = await readJsonBody(c.req.raw)
  const raw =
    body !== null && typeof body === 'object' && !Array.isArray(body)
      ? (body as Record<string, unknown>)
      : {}
  const result = await previewAccountReconcile(
    c.env.DB,
    membership.household.id,
    {
      ...raw,
      accountId: c.req.param('id'),
    },
    auth.user.id,
  )
  return c.json(result)
})

app.post('/api/accounts/:id/reconcile', requireAuth, async (c) => {
  const auth = c.get('auth')
  const membership = requireMembership(auth)
  const body = await readJsonBody(c.req.raw)
  const input = withOperationContext(c, membership, body)
  input.accountId = c.req.param('id')
  const result = await reconcileAccount(c.env.DB, input)
  return c.json(result, 201)
})

app.post('/api/accounts/:id/archive', requireAuth, async (c) => {
  const auth = c.get('auth')
  const membership = requireMembership(auth)
  const body = await readJsonBody(c.req.raw)
  const input = withOperationContext(c, membership, body)
  input.accountId = c.req.param('id')
  const result = await archiveAccount(c.env.DB, input)
  return c.json(result)
})

app.get('/api/goals', requireAuth, async (c) => {
  const auth = c.get('auth')
  const membership = requireMembership(auth)
  const workspace = await getGoalsWorkspace(c.env.DB, {
    householdId: membership.household.id,
    month: queryText(c.req.query('month')) ?? null,
    nowMs: Date.now(),
  })
  return c.json(workspace)
})

app.post('/api/goals', requireAuth, async (c) => {
  const auth = c.get('auth')
  const membership = requireMembership(auth)
  const body = await readJsonBody(c.req.raw)
  const result = await createGoal(c.env.DB, withOperationContext(c, membership, body))
  return c.json(result, 201)
})

app.patch('/api/goals/:id', requireAuth, async (c) => {
  const auth = c.get('auth')
  const membership = requireMembership(auth)
  const body = await readJsonBody(c.req.raw)
  const input = withOperationContext(c, membership, body)
  input.goalId = c.req.param('id')
  const result = await updateGoal(c.env.DB, input)
  return c.json(result)
})

app.post('/api/goals/:id/complete', requireAuth, async (c) => {
  const auth = c.get('auth')
  const membership = requireMembership(auth)
  const body = await readJsonBody(c.req.raw)
  const input = withOperationContext(c, membership, body)
  input.goalId = c.req.param('id')
  const result = await completeGoal(c.env.DB, input)
  return c.json(result)
})

app.post('/api/goals/:id/allocations', requireAuth, async (c) => {
  const auth = c.get('auth')
  const membership = requireMembership(auth)
  const body = await readJsonBody(c.req.raw)
  const input = withOperationContext(c, membership, body)
  input.goalId = c.req.param('id')
  const result = await allocateToGoal(c.env.DB, input as never)
  return c.json(result, 201)
})

app.post('/api/goals/:id/allocations/:allocationId/release', requireAuth, async (c) => {
  const auth = c.get('auth')
  const membership = requireMembership(auth)
  const body = await readJsonBody(c.req.raw)
  const input = withOperationContext(c, membership, body)
  input.allocationId = c.req.param('allocationId')
  const result = await releaseGoalAllocation(c.env.DB, input as never)
  return c.json(result)
})

app.post('/api/goals/:id/use', requireAuth, async (c) => {
  const auth = c.get('auth')
  const membership = requireMembership(auth)
  const body = await readJsonBody(c.req.raw)
  const input = withOperationContext(c, membership, body)
  input.goalId = c.req.param('id')
  const result = await useGoalFunds(c.env.DB, input as never)
  return c.json(result, 201)
})

app.get('/api/assets', requireAuth, async (c) => {
  const auth = c.get('auth')
  const membership = requireMembership(auth)
  const workspace = await getAccountsWorkspace(c.env.DB, {
    householdId: membership.household.id,
    nowMs: Date.now(),
  })
  return c.json({ assets: workspace.assets, netWorth: workspace.netWorth })
})

app.post('/api/assets', requireAuth, async (c) => {
  const auth = c.get('auth')
  const membership = requireMembership(auth)
  const body = await readJsonBody(c.req.raw)
  const result = await createManualAsset(c.env.DB, withOperationContext(c, membership, body))
  return c.json(result, 201)
})

app.post('/api/assets/purchase', requireAuth, async (c) => {
  const auth = c.get('auth')
  const membership = requireMembership(auth)
  const body = await readJsonBody(c.req.raw)
  const result = await purchaseAsset(c.env.DB, withOperationContext(c, membership, body) as never)
  return c.json(result, 201)
})

app.post('/api/assets/:id/valuations', requireAuth, async (c) => {
  const auth = c.get('auth')
  const membership = requireMembership(auth)
  const body = await readJsonBody(c.req.raw)
  const input = withOperationContext(c, membership, body)
  input.assetId = c.req.param('id')
  const result = await recordAssetValuation(c.env.DB, input as never)
  return c.json(result, 201)
})

app.get('/api/liabilities', requireAuth, async (c) => {
  const auth = c.get('auth')
  const membership = requireMembership(auth)
  const workspace = await getAccountsWorkspace(c.env.DB, {
    householdId: membership.household.id,
    nowMs: Date.now(),
  })
  return c.json({ liabilities: workspace.liabilities, netWorth: workspace.netWorth })
})

app.post('/api/liabilities', requireAuth, async (c) => {
  const auth = c.get('auth')
  const membership = requireMembership(auth)
  const body = await readJsonBody(c.req.raw)
  const result = await createManualLiability(c.env.DB, withOperationContext(c, membership, body))
  return c.json(result, 201)
})

app.post('/api/liabilities/borrow', requireAuth, async (c) => {
  const auth = c.get('auth')
  const membership = requireMembership(auth)
  const body = await readJsonBody(c.req.raw)
  const result = await borrowLiability(c.env.DB, withOperationContext(c, membership, body) as never)
  return c.json(result, 201)
})

app.post('/api/liabilities/:id/payments', requireAuth, async (c) => {
  const auth = c.get('auth')
  const membership = requireMembership(auth)
  const body = await readJsonBody(c.req.raw)
  const input = withOperationContext(c, membership, body)
  input.liabilityId = c.req.param('id')
  const result = await payLiability(c.env.DB, input as never)
  return c.json(result, 201)
})

app.post('/api/liabilities/:id/snapshots', requireAuth, async (c) => {
  const auth = c.get('auth')
  const membership = requireMembership(auth)
  const body = await readJsonBody(c.req.raw)
  const input = withOperationContext(c, membership, body)
  input.liabilityId = c.req.param('id')
  const result = await createLiabilitySnapshot(c.env.DB, input)
  return c.json(result, 201)
})

app.get('/api/summary', requireAuth, async (c) => {
  const auth = c.get('auth')
  const membership = requireMembership(auth)
  const summary = await getHouseholdSummary(c.env.DB, {
    householdId: membership.household.id,
    month: queryText(c.req.query('month')) ?? null,
    nowMs: Date.now(),
  })
  return c.json(summary)
})

// ---------------------------------------------------------------------------
// Phase 6: foreground sync, export/import, empty household, delete space
// ---------------------------------------------------------------------------

app.post('/api/households', requireAuth, async (c) => {
  const auth = c.get('auth')
  await enforceRateLimit(c.env.DB, {
    scope: 'household:create',
    identifier: `${clientIdentifier(c.req.raw)}:${auth.user.id}`,
    max: 20,
    windowSeconds: 600,
  })
  const body = await readJsonBody(c.req.raw)
  const household = await createEmptyHousehold(c.env.DB, {
    userId: auth.user.id,
    rawInput: body,
    nowMs: Date.now(),
  })
  return c.json({ household }, 201)
})

app.delete('/api/household', requireAuth, async (c) => {
  const auth = c.get('auth')
  const membership = requireMembership(auth)
  await enforceRateLimit(c.env.DB, {
    scope: 'household:delete',
    identifier: `${clientIdentifier(c.req.raw)}:${auth.user.id}`,
    max: 10,
    windowSeconds: 600,
  })
  const body = await readJsonBody(c.req.raw)
  const result = await deleteHouseholdSpace(c.env.DB, {
    householdId: membership.household.id,
    actorUserId: auth.user.id,
    rawInput: body,
    nowMs: Date.now(),
  })
  return c.json(result)
})

app.get('/api/household/empty-status', requireAuth, async (c) => {
  const auth = c.get('auth')
  const membership = requireMembership(auth)
  const status = await getHouseholdEmptyStatus(c.env.DB, membership.household.id)
  return c.json(status)
})

app.get('/api/sync/pull', requireAuth, async (c) => {
  const auth = c.get('auth')
  const membership = requireMembership(auth)
  const sinceRaw = queryText(c.req.query('since'))
  const since = sinceRaw !== undefined ? Number.parseInt(sinceRaw, 10) : 0
  if (sinceRaw !== undefined && (!Number.isFinite(since) || since < 0)) {
    throw new AppError('VALIDATION_ERROR', 'Parameter since harus berupa angka non-negatif.')
  }
  const result = await pullSyncChanges(c.env.DB, {
    householdId: membership.household.id,
    timezone: membership.household.timezone,
    since,
    nowMs: Date.now(),
  })
  return c.json(result)
})

app.post('/api/sync/push', requireAuth, async (c) => {
  const auth = c.get('auth')
  const membership = requireMembership(auth)
  await enforceRateLimit(c.env.DB, {
    scope: 'sync:push',
    identifier: `${clientIdentifier(c.req.raw)}:${auth.user.id}`,
    max: 120,
    windowSeconds: 600,
  })
  const body = await readJsonBody(c.req.raw)
  const result = await pushSyncOperations(c.env.DB, {
    householdId: membership.household.id,
    actorUserId: auth.user.id,
    timezone: membership.household.timezone,
    rawBody: body,
    nowMs: Date.now(),
  })
  return c.json(result)
})

app.get('/api/export', requireAuth, async (c) => {
  const auth = c.get('auth')
  const membership = requireMembership(auth)
  await enforceRateLimit(c.env.DB, {
    scope: 'backup:export',
    identifier: `${clientIdentifier(c.req.raw)}:${auth.user.id}`,
    max: 30,
    windowSeconds: 600,
  })
  const format = queryText(c.req.query('format')) ?? 'json'
  const nowMs = Date.now()
  const today = dateInTimeZone(nowMs, membership.household.timezone)

  if (format === 'csv') {
    const scopeInput = queryText(c.req.query('scope')) ?? 'transactions'
    const parsedScope = csvExportScopeSchema.safeParse(scopeInput)
    if (!parsedScope.success) {
      throw new AppError('VALIDATION_ERROR', 'Parameter scope CSV harus transactions atau budget.')
    }
    const csv = await exportHouseholdCsv(c.env.DB, {
      householdId: membership.household.id,
      scope: parsedScope.data,
      month: queryText(c.req.query('month')) ?? null,
      nowMs,
    })
    return new Response(csv.content, {
      status: 200,
      headers: {
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': `attachment; filename="${csv.filename}"`,
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
        'X-AzBudget-Export-Notice': 'CSV bukan cadangan pemulihan penuh',
      },
    })
  }

  if (format !== 'json') {
    throw new AppError('VALIDATION_ERROR', 'Format ekspor harus json atau csv.')
  }

  const backup = await exportHouseholdBackup(c.env.DB, {
    householdId: membership.household.id,
    nowMs,
  })
  const filename = `azbudget-backup-v1-${today}.json`
  return new Response(JSON.stringify(backup, null, 2), {
    status: 200,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Content-Disposition': `attachment; filename="${filename}"`,
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    },
  })
})

app.post('/api/import/preview', requireAuth, async (c) => {
  const auth = c.get('auth')
  const membership = requireMembership(auth)
  await enforceRateLimit(c.env.DB, {
    scope: 'backup:import',
    identifier: `${clientIdentifier(c.req.raw)}:${auth.user.id}`,
    max: 30,
    windowSeconds: 600,
  })

  const rawText = await c.req.raw.text()
  const rawBytes = new TextEncoder().encode(rawText).byteLength
  if (rawBytes > LIMITS.importMaxBytes) {
    throw new AppError('VALIDATION_ERROR', 'Ukuran file impor melebihi batas maksimum 10 MiB.')
  }
  let parsedJson: unknown
  try {
    parsedJson = JSON.parse(rawText) as unknown
  } catch {
    throw new AppError('VALIDATION_ERROR', 'File cadangan harus berupa JSON yang valid.')
  }

  const payload =
    parsedJson !== null &&
    typeof parsedJson === 'object' &&
    !Array.isArray(parsedJson) &&
    'backup' in (parsedJson as Record<string, unknown>)
      ? (parsedJson as Record<string, unknown>).backup
      : parsedJson

  const preview = await previewHouseholdImport(c.env.DB, c.env.OAUTH_KV, {
    householdId: membership.household.id,
    actorUserId: auth.user.id,
    rawPayload: payload,
    rawByteLength: rawBytes,
    nowMs: Date.now(),
  })
  return c.json(preview)
})

app.post('/api/import/commit', requireAuth, async (c) => {
  const auth = c.get('auth')
  const membership = requireMembership(auth)
  await enforceRateLimit(c.env.DB, {
    scope: 'backup:import',
    identifier: `${clientIdentifier(c.req.raw)}:${auth.user.id}`,
    max: 30,
    windowSeconds: 600,
  })
  const body = await readJsonBody(c.req.raw)
  const result = await commitHouseholdImport(c.env.DB, c.env.OAUTH_KV, {
    householdId: membership.household.id,
    actorUserId: auth.user.id,
    timezone: membership.household.timezone,
    rawBody: body,
    nowMs: Date.now(),
  })
  return c.json(result, 201)
})

// ---------------------------------------------------------------------------
// Errors
// ---------------------------------------------------------------------------

app.notFound((c) => {
  const requestId = c.get('requestId') ?? crypto.randomUUID()
  return applySecurityHeaders(
    c.json(
      { error: { code: 'NOT_FOUND', message: 'API route not found.', details: {} } },
      404,
      { 'Cache-Control': 'no-store' },
    ),
    c.req.raw,
    { kind: 'api', requestId },
  )
})

app.onError((error, c) => {
  const requestId = c.get('requestId') ?? crypto.randomUUID()
  const appError = isAppError(error)
    ? error
    : new AppError('INTERNAL_ERROR', 'Unexpected server error.', {
        cause: error instanceof Error ? error.name : 'unknown',
        requestId,
      })
  if (!isAppError(error)) {
    console.error(
      JSON.stringify({
        event: 'api.error',
        requestId,
        path: new URL(c.req.url).pathname,
        message: redactLogText(error instanceof Error ? error.message : 'unknown'),
      }),
    )
  }
  const headers: Record<string, string> = {}
  if (appError.code === 'RATE_LIMITED') {
    const retryAfter = Number(appError.details.retryAfterSeconds ?? 600)
    headers['Retry-After'] = String(Math.max(1, Math.ceil(retryAfter)))
  }
  return applySecurityHeaders(
    c.json(
      appError.toEnvelope(),
      appError.status as ContentfulStatusCode,
      { ...headers, 'Cache-Control': 'no-store' },
    ),
    c.req.raw,
    { kind: 'api', requestId },
  )
})

export default app
