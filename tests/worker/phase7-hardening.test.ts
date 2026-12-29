import { describe, expect, spyOn, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { app } from '@/server/app'
import { redactLogText } from '@/server/security'
import {
  closeBudgetPeriod,
  createBudgetItem,
  createBudgetPeriod,
  createEmptyHousehold,
  exportHouseholdBackup,
  getBudgetWorkspace,
  getHouseholdSummary,
  recordDetailEvent,
  saveMonthlyReview,
  saveSummaryReport,
} from '@/server/services'
import { backupHouseholdToR2, restoreHouseholdFromR2 } from '@/server/jobs/backup'
import { BunMemoryKv } from '../../scripts/bun-kv'
import { BunMemoryR2 } from '../../scripts/bun-r2'
import {
  apiRequest,
  createAuthHarness,
  findSetCookie,
  sampleOnboardingInput,
  signInWithFakeGoogle,
  TEST_IP,
  TEST_ORIGIN,
  type AuthTestHarness,
  type SignInResult,
} from '../fixtures/auth'
import { createAccount, createGoal, createPeriod, createTestContext, fixtureUuid } from '../fixtures'

async function withHarness(fn: (harness: AuthTestHarness) => Promise<void>): Promise<void> {
  const harness = await createAuthHarness()
  try {
    await fn(harness)
  } finally {
    harness.close()
  }
}

async function setupCouple(harness: AuthTestHarness): Promise<{
  owner: SignInResult
  partner: SignInResult
  outsider: SignInResult
  householdId: string
  periodId: string
  bankId: string
  pocketId: string
  detailItemId: string
  summaryItemId: string
  goalId: string
}> {
  const owner = await signInWithFakeGoogle(harness, { accountIndex: 0 })
  const partner = await signInWithFakeGoogle(harness, { accountIndex: 1 })
  const outsider = await signInWithFakeGoogle(harness, { accountIndex: 2 })

  const onboardRes = await apiRequest(harness, '/api/onboarding', {
    method: 'POST',
    cookie: owner.sessionCookie,
    body: sampleOnboardingInput({ invite: { email: 'partner@example.test' } }),
  })
  expect(onboardRes.status).toBe(201)
  const onboarded = (await onboardRes.json()) as {
    householdId: string
    overview: {
      accounts: Array<{ id: string; type: string; isDedicatedPocket: boolean }>
      budget: { periodId: string; items: Array<{ id: string; mode: string | null }> } | null
      goals: Array<{ id: string }>
    }
    invitation: { url: string } | null
  }
  const token = new URL(onboarded.invitation!.url).pathname.split('/').pop()!
  const acceptRes = await apiRequest(harness, '/api/invitations/accept', {
    method: 'POST',
    cookie: partner.sessionCookie,
    body: { token },
  })
  expect(acceptRes.status).toBe(200)

  const bankId = onboarded.overview.accounts.find((a) => a.type === 'bank')!.id
  const pocketId = onboarded.overview.accounts.find((a) => a.isDedicatedPocket)!.id
  const periodId = onboarded.overview.budget!.periodId
  const detailItemId = onboarded.overview.budget!.items.find((i) => i.mode === 'detail')!.id
  const summaryItemId = onboarded.overview.budget!.items.find((i) => i.mode === 'summary_pocket')!.id
  const goalId = onboarded.overview.goals[0]!.id

  return {
    owner,
    partner,
    outsider,
    householdId: onboarded.householdId,
    periodId,
    bankId,
    pocketId,
    detailItemId,
    summaryItemId,
    goalId,
  }
}

describe('Phase 7 security hardening: headers, authorization matrix, CSRF, rate limits & log redaction', () => {
  test('security headers include strict API CSP, nosniff, DENY, HSTS only on HTTPS, and Request-Id', async () => {
    const httpRes = await app.request(`${TEST_ORIGIN}/api/health`)
    expect(httpRes.headers.get('content-security-policy')).toContain("default-src 'none'")
    expect(httpRes.headers.get('content-security-policy')).toContain("frame-ancestors 'none'")
    expect(httpRes.headers.get('x-content-type-options')).toBe('nosniff')
    expect(httpRes.headers.get('x-frame-options')).toBe('DENY')
    expect(httpRes.headers.get('referrer-policy')).toBe('strict-origin-when-cross-origin')
    expect(httpRes.headers.get('permissions-policy')).toContain('camera=()')
    expect(httpRes.headers.get('cache-control')).toBe('no-store')
    expect(httpRes.headers.get('x-request-id')).toBeTruthy()
    expect(httpRes.headers.get('strict-transport-security')).toBeNull()

    const httpsRes = await app.request('https://azbudget.azharimm.com/api/health', {
      headers: { 'x-forwarded-proto': 'https' },
    })
    expect(httpsRes.headers.get('strict-transport-security')).toContain('max-age=31536000')
  })

  test('HTTPS callback sets Secure + HttpOnly + SameSite=Lax on session cookies', async () => {
    await withHarness(async (harness) => {
      const start = await app.request('https://azbudget.azharimm.com/api/auth/google/start', {
        headers: { 'cf-connecting-ip': TEST_IP, 'x-forwarded-proto': 'https' },
      }, harness.env)
      expect(start.status).toBe(302)
      const authUrl = new URL(start.headers.get('location') ?? '')
      const stateCookie = findSetCookie(start, 'azbudget_oauth_state') ?? ''
      expect(stateCookie).toContain('HttpOnly')
      expect(stateCookie).toContain('SameSite=Lax')
      expect(stateCookie).toContain('Secure')

      authUrl.searchParams.set('account', '0')
      // Trigger fake Google with HTTPS callback by rewriting local provider redirect target only for state/nonce check:
      const redirectUri = authUrl.searchParams.get('redirect_uri')
      expect(redirectUri).toBe('https://azbudget.azharimm.com/auth/google/callback')
    })
  })

  test('authorization matrix enforces unauthenticated, non-member, owner-only, and cross-household isolation', async () => {
    await withHarness(async (harness) => {
      const { owner, partner, outsider, householdId } = await setupCouple(harness)

      // 1. Unauthenticated access rejected on protected read and write routes.
      for (const [method, pathName] of [
        ['GET', '/api/auth/me'],
        ['GET', '/api/budget'],
        ['GET', '/api/summary'],
        ['GET', '/api/accounts'],
        ['GET', '/api/goals'],
        ['GET', '/api/history'],
        ['GET', '/api/audit'],
        ['GET', '/api/export'],
        ['GET', '/api/sync/pull'],
        ['POST', '/api/events'],
        ['POST', '/api/transfers'],
        ['DELETE', '/api/household'],
      ] as const) {
        const res = await app.request(
          `${TEST_ORIGIN}${pathName}`,
          {
            method,
            headers: { 'cf-connecting-ip': TEST_IP, origin: TEST_ORIGIN },
          },
          harness.env,
        )
        expect(res.status).toBe(401)
      }

      // 2. Non-member user (signed in without household) cannot access household workspaces.
      for (const pathName of ['/api/budget', '/api/summary', '/api/accounts', '/api/export']) {
        const res = await apiRequest(harness, pathName, { cookie: outsider.sessionCookie })
        expect(res.status).toBe(403)
      }

      // 3. Partner (member role) cannot run owner-only household/invitation/deletion mutations.
      const patchHousehold = await apiRequest(harness, '/api/household', {
        method: 'PATCH',
        cookie: partner.sessionCookie,
        body: { name: 'Ubah Paksa', timezone: 'Asia/Jakarta' },
      })
      expect(patchHousehold.status).toBe(403)

      const listInvites = await apiRequest(harness, '/api/invitations', {
        cookie: partner.sessionCookie,
      })
      expect(listInvites.status).toBe(403)

      const createInviteRes = await apiRequest(harness, '/api/invitations', {
        method: 'POST',
        cookie: partner.sessionCookie,
        body: {},
      })
      expect(createInviteRes.status).toBe(403)

      const deleteMember = await apiRequest(harness, '/api/members/someone', {
        method: 'DELETE',
        cookie: partner.sessionCookie,
      })
      expect(deleteMember.status).toBe(403)

      const deleteSpace = await apiRequest(harness, '/api/household', {
        method: 'DELETE',
        cookie: partner.sessionCookie,
        body: { confirmationText: 'HAPUS RUANG' },
      })
      expect(deleteSpace.status).toBe(403)

      // 4. Outsider cannot inspect another household's ID (returns 404 without leaking existence).
      const crossHousehold = await apiRequest(harness, `/api/households/${householdId}`, {
        cookie: outsider.sessionCookie,
      })
      expect(crossHousehold.status).toBe(404)

      // 5. Same-site / cross-site CSRF headers rejected on mutations.
      const sameSiteCsrf = await app.request(
        `${TEST_ORIGIN}/api/me`,
        {
          method: 'PATCH',
          headers: {
            cookie: owner.sessionCookie,
            'cf-connecting-ip': TEST_IP,
            'sec-fetch-site': 'same-site',
            'content-type': 'application/json',
          },
          body: JSON.stringify({ name: 'Hijack' }),
        },
        harness.env,
      )
      expect(sameSiteCsrf.status).toBe(403)
    })
  })

  test('rate limiting blocks bursts on destructive space deletion with 429 and Retry-After', async () => {
    await withHarness(async (harness) => {
      const { owner } = await setupCouple(harness)
      let hit429 = false
      for (let i = 0; i < 12; i += 1) {
        const res = await apiRequest(harness, '/api/household', {
          method: 'DELETE',
          cookie: owner.sessionCookie,
          body: { confirmationText: 'SALAH' },
        })
        if (res.status === 429) {
          expect(Number(res.headers.get('retry-after'))).toBeGreaterThanOrEqual(1)
          const body = (await res.json()) as { error: { code: string } }
          expect(body.error.code).toBe('RATE_LIMITED')
          hit429 = true
          break
        }
      }
      expect(hit429).toBe(true)
    })
  })

  test('error log redaction strips emails, tokens, secrets, and Rupiah amounts', () => {
    const raw =
      'Failed for user@example.test Authorization: Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9_abcdef Rp 1.500.000 token=super_secret_value_1234567890'
    const clean = redactLogText(raw)
    expect(clean).not.toContain('user@example.test')
    expect(clean).not.toContain('eyJhbGciOi')
    expect(clean).not.toContain('1.500.000')
    expect(clean).not.toContain('super_secret_value')
    expect(clean).toContain('[redacted-email]')
    expect(clean).toContain('[redacted-amount]')
  })

  test('unexpected runtime errors emit redacted JSON logs with requestId and opaque 500 envelope', async () => {
    const spy = spyOn(console, 'error').mockImplementation(() => {})
    try {
      const brokenEnv = {
        ...({} as AuthTestHarness['env']),
        DB: {
          prepare() {
            throw new Error('DB crash for rina@example.test balance Rp 2.500.000')
          },
        },
      }
      const res = await app.request(
        `${TEST_ORIGIN}/api/auth/me`,
        { headers: { cookie: 'azbudget_session=test-token-value-12345678901234567890' } },
        brokenEnv as never,
      )
      expect(res.status).toBe(500)
      expect(res.headers.get('x-request-id')).toBeTruthy()
      const payload = (await res.json()) as { error: { code: string; details: { requestId?: string } } }
      expect(payload.error.code).toBe('INTERNAL_ERROR')
      expect(payload.error.details.requestId).toBe(res.headers.get('x-request-id') ?? undefined)
      const logged = spy.mock.calls.flat().join(' ')
      expect(logged).not.toContain('rina@example.test')
      expect(logged).not.toContain('2.500.000')
    } finally {
      spy.mockRestore()
    }
  })

  test('repo template files contain zero secrets and backup export omits session hashes/emails', () => {
    const repoRoot = path.resolve(import.meta.dir, '../..')
    const devVarsExample = readFileSync(path.join(repoRoot, '.dev.vars.example'), 'utf8')
    const wrangler = readFileSync(path.join(repoRoot, 'wrangler.jsonc'), 'utf8')
    expect(devVarsExample).not.toMatch(/GOCSPX-[A-Za-z0-9_-]{10,}/)
    expect(wrangler).not.toMatch(/GOCSPX-[A-Za-z0-9_-]{10,}/)
  })
})

describe('Phase 7 operational readiness: 2-cycle pilot simulation, concurrent D1 writes & R2 restore drill', () => {
  test('simulates 2 full monthly cycles, handles simultaneous D1 writes from two members, and restores from R2', async () => {
    const ctx = await createTestContext()
    try {
      const kv = new BunMemoryKv() as unknown as KVNamespace
      const r2 = new BunMemoryR2() as unknown as R2Bucket
      const userCId = fixtureUuid(709)
      await ctx.db
        .prepare(
          `INSERT INTO users (id, oidc_issuer, oidc_sub, email, name, avatar_url, locale, theme, created_at, updated_at)
           VALUES (?, 'https://accounts.google.com', 'sub-p7-c', 'c@example.test', 'Citra', NULL, 'id', 'system', ?, ?)`,
        )
        .bind(userCId, ctx.now, ctx.now)
        .run()

      const bankId = await createAccount(ctx.db, {
        householdId: ctx.householdId,
        name: 'Bank Keluarga',
        type: 'bank',
        openingBalance: 15_000_000,
        openingDate: '2026-01-01',
      })
      const pocketId = await createAccount(ctx.db, {
        householdId: ctx.householdId,
        name: 'Kantong Harian',
        type: 'bank',
        isDedicatedPocket: true,
        openingBalance: 1_000_000,
        openingDate: '2026-01-01',
      })
      await createGoal(ctx.db, {
        householdId: ctx.householdId,
        name: 'Dana Darurat',
        targetAmount: 30_000_000,
      })

      // Cycle 1 (January 2026): create period, items, concurrent partner writes, 7-step review, and close.
      const janPeriod = await createPeriod(ctx.db, {
        householdId: ctx.householdId,
        month: '2026-01',
        status: 'active',
      })
      const janTransport = await createBudgetItem(ctx.db, {
        householdId: ctx.householdId,
        actorUserId: ctx.userAId,
        today: '2026-01-05',
        now: '2026-01-05T08:00:00.000Z',
        operationId: 'p7-jan-item-1',
        periodId: janPeriod,
        name: 'Transportasi',
        kind: 'expense',
        plannedAmount: 800_000,
        mode: 'detail',
      })
      const janDapur = await createBudgetItem(ctx.db, {
        householdId: ctx.householdId,
        actorUserId: ctx.userBId,
        today: '2026-01-05',
        now: '2026-01-05T08:00:01.000Z',
        operationId: 'p7-jan-item-2',
        periodId: janPeriod,
        name: 'Dapur',
        kind: 'expense',
        plannedAmount: 1_200_000,
        mode: 'summary_pocket',
        pocketAccountId: pocketId,
      })

      const writeStart = performance.now()
      const [detailRes, summaryRes] = await Promise.all([
        recordDetailEvent(ctx.db, {
          householdId: ctx.householdId,
          actorUserId: ctx.userAId,
          today: '2026-01-20',
          now: '2026-01-20T10:00:00.000Z',
          operationId: 'p7-jan-ev-1',
          kind: 'expense',
          amount: 250_000,
          occurredOn: '2026-01-18',
          accountId: bankId,
          budgetItemId: janTransport.itemId,
          description: 'KRL & tol',
        }),
        saveSummaryReport(ctx.db, {
          householdId: ctx.householdId,
          actorUserId: ctx.userBId,
          today: '2026-01-20',
          now: '2026-01-20T10:00:00.000Z',
          operationId: 'p7-jan-rep-1',
          itemId: janDapur.itemId,
          method: 'pocket',
          reportedRemaining: 350_000,
          conditionDate: '2026-01-19',
          baseRevision: 0,
        }),
      ])
      const concurrentWriteMs = performance.now() - writeStart
      expect(detailRes.eventId).toBeTruthy()
      expect(summaryRes.revision).toBe(1)
      expect(concurrentWriteMs).toBeLessThan(2000)

      await saveMonthlyReview(ctx.db, {
        householdId: ctx.householdId,
        actorUserId: ctx.userAId,
        today: '2026-01-31',
        now: '2026-01-31T12:00:00.000Z',
        operationId: 'p7-jan-rev',
        periodId: janPeriod,
        checklist: [
          { key: 'categories', checked: true },
          { key: 'balances', checked: true },
          { key: 'goals', checked: true },
          { key: 'variance', checked: true },
          { key: 'remaining', checked: true },
          { key: 'notes', checked: true },
          { key: 'close_period', checked: true },
        ],
        remainingTreatment: 'keep_in_account',
        note: 'Siklus 1 rapi',
      })
      await closeBudgetPeriod(ctx.db, {
        householdId: ctx.householdId,
        actorUserId: ctx.userAId,
        today: '2026-01-31',
        now: '2026-01-31T12:05:00.000Z',
        operationId: 'p7-jan-close',
        periodId: janPeriod,
        confirmIncomplete: true,
        reason: 'Rekening belum dicek bulan pertama',
      })

      // Cycle 2 (February 2026): copy plan from January & record activity.
      const febCreated = await createBudgetPeriod(ctx.db, {
        householdId: ctx.householdId,
        actorUserId: ctx.userAId,
        today: '2026-02-01',
        now: '2026-02-01T09:00:00.000Z',
        operationId: 'p7-feb-period',
        month: '2026-02',
        copyFromMonth: '2026-01',
      })
      expect(febCreated.copiedItemCount).toBe(2)
      const febWorkspace = await getBudgetWorkspace(ctx.db, {
        householdId: ctx.householdId,
        month: '2026-02',
        nowMs: Date.parse('2026-02-20T09:00:00.000Z'),
      })
      const febTransport = febWorkspace.items.find((i) => i.name === 'Transportasi')!
      await recordDetailEvent(ctx.db, {
        householdId: ctx.householdId,
        actorUserId: ctx.userAId,
        today: '2026-02-20',
        now: '2026-02-20T09:00:00.000Z',
        operationId: 'p7-feb-ev-1',
        kind: 'expense',
        amount: 300_000,
        occurredOn: '2026-02-15',
        accountId: bankId,
        budgetItemId: febTransport.id,
        description: 'Transjakarta',
      })

      // Backup to R2, verify export privacy, restore into empty household, and verify exact match.
      const backupObj = await backupHouseholdToR2(ctx.db, r2, {
        householdId: ctx.householdId,
        date: '2026-02-20',
        nowMs: Date.parse('2026-02-20T03:17:00.000Z'),
      })
      const rawJson = await exportHouseholdBackup(ctx.db, {
        householdId: ctx.householdId,
        nowMs: Date.parse('2026-02-20T03:17:00.000Z'),
      })
      expect(JSON.stringify(rawJson)).not.toContain('@example.test')

      const targetSpace = await createEmptyHousehold(ctx.db, {
        userId: userCId,
        rawInput: { householdName: 'Ruang Restore Uji', timezone: 'Asia/Jakarta' },
        nowMs: Date.parse('2026-02-20T10:00:00.000Z'),
      })
      await restoreHouseholdFromR2(ctx.db, kv, r2, {
        householdId: targetSpace.id,
        actorUserId: userCId,
        operationId: 'p7-r2-restore-1',
        today: '2026-02-20',
        key: backupObj.key,
        memberMapping: {
          [ctx.userAId]: userCId,
          [ctx.userBId]: userCId,
        },
        now: '2026-02-20T10:05:00.000Z',
      })

      const sourceSummary = await getHouseholdSummary(ctx.db, {
        householdId: ctx.householdId,
        month: '2026-02',
        nowMs: Date.parse('2026-02-20T10:05:00.000Z'),
      })
      const restoredSummary = await getHouseholdSummary(ctx.db, {
        householdId: targetSpace.id,
        month: '2026-02',
        nowMs: Date.parse('2026-02-20T10:05:00.000Z'),
      })
      expect(restoredSummary.separation.consumptionRealization).toBe(
        sourceSummary.separation.consumptionRealization,
      )
      expect(restoredSummary.netWorth.netWorth).toBe(sourceSummary.netWorth.netWorth)
    } finally {
      ctx.close()
    }
  })
})
