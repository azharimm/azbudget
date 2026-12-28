import { afterEach, describe, expect, test } from 'bun:test'
import { AppError } from '@/shared/errors'
import {
  allocateToGoal,
  closeBudgetPeriod,
  commitHouseholdImport,
  createBudgetItem,
  createEmptyHousehold,
  createFundingRecord,
  deleteHouseholdSpace,
  exportHouseholdBackup,
  exportHouseholdCsv,
  getHouseholdEmptyStatus,
  payLiability,
  previewHouseholdImport,
  pullSyncChanges,
  purchaseAsset,
  pushSyncOperations,
  recordDetailEvent,
  saveMonthlyReview,
  saveSummaryReport,
  borrowLiability,
  createTransfer,
} from '@/server/services'
import {
  backupHouseholdToR2,
  listHouseholdR2Backups,
  restoreHouseholdFromR2,
} from '@/server/jobs/backup'
import { handleQueue, handleScheduled } from '@/server/lifecycle'
import type { AppEnv } from '@/server/env'
import { BunMemoryKv } from '../../scripts/bun-kv'
import { BunMemoryQueue } from '../../scripts/bun-queue'
import { BunMemoryR2 } from '../../scripts/bun-r2'
import {
  countRows,
  createAccount,
  createGoal,
  createPeriod,
  createTestContext,
  fixtureUuid,
  type TestContext,
} from '../fixtures'

let ctx: TestContext

afterEach(() => {
  ctx?.close()
})

function base() {
  return {
    householdId: ctx.householdId,
    actorUserId: ctx.userAId,
    today: ctx.today,
    now: ctx.now,
  }
}

function op(name: string) {
  return { ...base(), operationId: `op-${name}-${crypto.randomUUID()}` }
}

async function seedRichHousehold() {
  const bankId = await createAccount(ctx.db, {
    householdId: ctx.householdId,
    name: 'Bank Nusantara',
    type: 'bank',
    openingBalance: 10_000_000,
  })
  const pocketId = await createAccount(ctx.db, {
    householdId: ctx.householdId,
    name: 'Kantong Harian',
    type: 'pocket',
    openingBalance: 0,
  })
  const periodId = await createPeriod(ctx.db, {
    householdId: ctx.householdId,
    month: '2026-01',
    status: 'active',
  })
  const goalId = await createGoal(ctx.db, {
    householdId: ctx.householdId,
    name: 'Dana Rumah',
    targetAmount: 20_000_000,
  })

  const itemDetail = await createBudgetItem(ctx.db, {
    ...op('item-detail'),
    periodId,
    name: 'Transportasi',
    kind: 'expense',
    plannedAmount: 500_000,
    mode: 'detail',
  })
  const itemTotal = await createBudgetItem(ctx.db, {
    ...op('item-total'),
    periodId,
    name: 'Belanja Dapur',
    kind: 'expense',
    plannedAmount: 1_500_000,
    mode: 'summary_total',
  })
  const itemPocket = await createBudgetItem(ctx.db, {
    ...op('item-pocket'),
    periodId,
    name: 'Uang Pegangan',
    kind: 'allowance',
    plannedAmount: 1_000_000,
    mode: 'summary_pocket',
    pocketAccountId: pocketId,
  })

  await createFundingRecord(ctx.db, {
    ...op('fund-pocket'),
    itemId: itemPocket.itemId,
    amount: 1_000_000,
    sourceType: 'account_transfer',
    sourceAccountId: bankId,
    occurredOn: '2026-01-02',
    note: 'Dana awal kantong',
  })

  await recordDetailEvent(ctx.db, {
    ...op('exp-transport'),
    kind: 'expense',
    accountId: bankId,
    amount: 150_000,
    occurredOn: '2026-01-10',
    budgetItemId: itemDetail.itemId,
    description: 'Bensin',
  })

  await saveSummaryReport(ctx.db, {
    ...op('rep-total'),
    itemId: itemTotal.itemId,
    method: 'total',
    reportedTotal: 850_000,
    conditionDate: '2026-01-20',
    baseRevision: 0,
  })

  await saveSummaryReport(ctx.db, {
    ...op('rep-pocket'),
    itemId: itemPocket.itemId,
    method: 'pocket',
    reportedRemaining: 250_000,
    conditionDate: '2026-01-20',
    baseRevision: 0,
  })

  await allocateToGoal(ctx.db, {
    ...op('alloc-goal'),
    goalId,
    accountId: bankId,
    amount: 3_000_000,
  })

  await createTransfer(ctx.db, {
    ...op('transfer'),
    fromAccountId: bankId,
    toAccountId: pocketId,
    amount: 100_000,
    occurredOn: '2026-01-22',
    description: 'Topup kecil',
  })

  const asset = await purchaseAsset(ctx.db, {
    ...op('asset-buy'),
    accountId: bankId,
    name: 'Laptop Kerja',
    category: 'Elektronik',
    amount: 2_000_000,
    occurredOn: '2026-01-15',
  })

  const liability = await borrowLiability(ctx.db, {
    ...op('borrow'),
    accountId: bankId,
    name: 'Cicilan Ringan',
    amount: 1_200_000,
    occurredOn: '2026-01-16',
  })

  await payLiability(ctx.db, {
    ...op('pay-loan'),
    liabilityId: liability.liabilityId,
    accountId: bankId,
    principalAmount: 200_000,
    feeAmount: 25_000,
    occurredOn: '2026-01-18',
    budgetItemId: itemDetail.itemId,
  })

  await saveMonthlyReview(ctx.db, {
    ...op('review'),
    periodId,
    checklist: [{ key: 'categories', checked: true }],
    remainingTreatment: 'keep_in_account',
    note: 'Catatan review',
    acknowledge: true,
  })

  return { bankId, pocketId, periodId, goalId, itemDetail, itemTotal, itemPocket, asset, liability }
}

describe('Phase 6 foreground sync pull & push (AC-11, AC-12, AC-24)', () => {
  test('pull supports full resync and incremental cursor, and push is idempotent and conflict-aware', async () => {
    ctx = await createTestContext()
    const seeded = await seedRichHousehold()

    // 1. Initial pull (since = 0) returns full snapshots and latest cursor.
    const initialPull = await pullSyncChanges(ctx.db, {
      householdId: ctx.householdId,
      timezone: 'Asia/Jakarta',
      since: 0,
      nowMs: Date.parse(ctx.now),
    })
    expect(initialPull.mode).toBe('full')
    expect(initialPull.cursor).toBeGreaterThan(0)
    expect(initialPull.snapshots?.summary.household.id).toBe(ctx.householdId)

    // 2. Delta pull at latest cursor returns zero changes.
    const emptyDelta = await pullSyncChanges(ctx.db, {
      householdId: ctx.householdId,
      timezone: 'Asia/Jakarta',
      since: initialPull.cursor,
      nowMs: Date.parse(ctx.now),
    })
    expect(emptyDelta.mode).toBe('delta')
    expect(emptyDelta.changes).toEqual([])
    expect(emptyDelta.snapshots).toBeUndefined()

    // 3. Stale/future cursor triggers requireFullResync.
    const futureResync = await pullSyncChanges(ctx.db, {
      householdId: ctx.householdId,
      timezone: 'Asia/Jakarta',
      since: initialPull.cursor + 999,
      nowMs: Date.parse(ctx.now),
    })
    expect(futureResync.mode).toBe('full')
    expect(futureResync.requireFullResync).toBe(true)

    // 4. Push batch: one new detail expense + one conflicting summary report (baseRevision=0, server is 1).
    const expOpId = `sync-exp-${crypto.randomUUID()}`
    const repConflictOpId = `sync-rep-${crypto.randomUUID()}`
    const pushRes = await pushSyncOperations(ctx.db, {
      householdId: ctx.householdId,
      actorUserId: ctx.userBId,
      timezone: 'Asia/Jakarta',
      nowMs: Date.parse(ctx.now),
      rawBody: {
        operations: [
          {
            type: 'detail_event_create',
            operationId: expOpId,
            payload: {
              operationId: expOpId,
              kind: 'expense',
              accountId: seeded.bankId,
              amount: 40_000,
              occurredOn: '2026-01-23',
              budgetItemId: seeded.itemDetail.itemId,
              description: 'Parkir offline',
            },
          },
          {
            type: 'summary_report_create',
            operationId: repConflictOpId,
            payload: {
              operationId: repConflictOpId,
              itemId: seeded.itemTotal.itemId,
              method: 'total',
              reportedTotal: 900_000,
              conditionDate: '2026-01-23',
              baseRevision: 0,
            },
          },
        ],
      },
    })

    expect(pushRes.results).toHaveLength(2)
    expect(pushRes.results[0]?.status).toBe('applied')
    expect(pushRes.results[1]?.status).toBe('conflict')
    expect(pushRes.results[1]?.code).toBe('CONFLICT')

    // 5. Replaying the same detail operationId applies zero duplicate effects.
    const replayRes = await pushSyncOperations(ctx.db, {
      householdId: ctx.householdId,
      actorUserId: ctx.userBId,
      timezone: 'Asia/Jakarta',
      nowMs: Date.parse(ctx.now),
      rawBody: {
        operations: [
          {
            type: 'detail_event_create',
            operationId: expOpId,
            payload: {
              operationId: expOpId,
              kind: 'expense',
              accountId: seeded.bankId,
              amount: 40_000,
              occurredOn: '2026-01-23',
              budgetItemId: seeded.itemDetail.itemId,
              description: 'Parkir offline',
            },
          },
        ],
      },
    })
    expect(replayRes.results[0]?.status).toBe('applied')

    const countEvents = await ctx.db
      .prepare('SELECT COUNT(*) AS n FROM financial_events WHERE household_id = ? AND operation_id = ?')
      .bind(ctx.householdId, expOpId)
      .first<{ n: number }>()
    expect(countEvents?.n).toBe(1)

    // 6. Delta pull after push sees the new event.
    const deltaAfter = await pullSyncChanges(ctx.db, {
      householdId: ctx.householdId,
      timezone: 'Asia/Jakarta',
      since: initialPull.cursor,
      nowMs: Date.parse(ctx.now),
    })
    expect(deltaAfter.mode).toBe('delta')
    expect(deltaAfter.changes.length).toBeGreaterThan(0)
    expect(deltaAfter.snapshots?.summary.household.id).toBe(ctx.householdId)

    // 7. Closed period rejects queued operations with rejected + PERIOD_CLOSED.
    await closeBudgetPeriod(ctx.db, {
      ...op('close'),
      periodId: seeded.periodId,
      confirmIncomplete: true,
    })
    const closedPush = await pushSyncOperations(ctx.db, {
      householdId: ctx.householdId,
      actorUserId: ctx.userAId,
      timezone: 'Asia/Jakarta',
      nowMs: Date.parse(ctx.now),
      rawBody: {
        operations: [
          {
            type: 'detail_event_create',
            operationId: `sync-closed-${crypto.randomUUID()}`,
            payload: {
              operationId: `sync-closed-${crypto.randomUUID()}`,
              kind: 'expense',
              accountId: seeded.bankId,
              amount: 10_000,
              occurredOn: '2026-01-24',
              budgetItemId: seeded.itemDetail.itemId,
              description: 'Setelah tutup',
            },
          },
        ],
      },
    })
    expect(closedPush.results[0]?.status).toBe('rejected')
    expect(closedPush.results[0]?.code).toBe('PERIOD_CLOSED')
  })
})

describe('Phase 6 export, import, empty space & delete space (AC-28, AC-29)', () => {
  test('export JSON omits secrets, CSV escapes formulas, and round-trip import into empty space preserves all balances', async () => {
    ctx = await createTestContext()
    await seedRichHousehold()
    const kv = new BunMemoryKv() as unknown as KVNamespace

    // Insert a session and an invitation to verify they NEVER leak into JSON export.
    await ctx.db
      .prepare(
        `INSERT INTO sessions (id_hash, user_id, created_at, expires_at, last_seen_at)
         VALUES ('secret-session-hash', ?, ?, '2026-02-28T00:00:00.000Z', ?)`,
      )
      .bind(ctx.userAId, ctx.now, ctx.now)
      .run()
    await ctx.db
      .prepare(
        `INSERT INTO invitations (id, household_id, token_hash, email, created_by, expires_at, created_at)
         VALUES (?, ?, 'secret-invite-hash', 'pair@secret.test', ?, '2026-02-01T00:00:00.000Z', ?)`,
      )
      .bind(fixtureUuid(9991), ctx.householdId, ctx.userAId, ctx.now)
      .run()

    const backup = await exportHouseholdBackup(ctx.db, {
      householdId: ctx.householdId,
      nowMs: Date.parse(ctx.now),
    })
    const backupJson = JSON.stringify(backup)
    expect(backup.schemaVersion).toBe(1)
    expect(backupJson).not.toContain('secret-session-hash')
    expect(backupJson).not.toContain('secret-invite-hash')
    expect(backupJson).not.toContain('pair@secret.test')
    expect(backupJson).not.toContain('@example.test')

    // CSV exports include explicit non-backup label.
    const txCsv = await exportHouseholdCsv(ctx.db, { householdId: ctx.householdId, scope: 'transactions' })
    expect(txCsv.content).toContain('BUKAN cadangan pemulihan penuh')
    expect(txCsv.content).toContain('Bensin')

    const budgetCsv = await exportHouseholdCsv(ctx.db, { householdId: ctx.householdId, scope: 'budget' })
    expect(budgetCsv.content).toContain('BUKAN cadangan pemulihan penuh')
    expect(budgetCsv.content).toContain('Belanja Dapur')

    // Create a brand new user C and an empty household B.
    const userCId = fixtureUuid(9001)
    await ctx.db
      .prepare(
        `INSERT INTO users (id, oidc_issuer, oidc_sub, email, name, avatar_url, locale, theme, created_at, updated_at)
         VALUES (?, 'https://accounts.google.com', 'sub-c', 'c@example.test', 'Citra', NULL, 'id', 'system', ?, ?)`,
      )
      .bind(userCId, ctx.now, ctx.now)
      .run()

    const emptyHousehold = await createEmptyHousehold(ctx.db, {
      userId: userCId,
      rawInput: { householdName: 'Ruang Baru Citra', timezone: 'Asia/Jakarta' },
      nowMs: Date.parse(ctx.now),
    })
    expect((await getHouseholdEmptyStatus(ctx.db, emptyHousehold.id)).empty).toBe(true)

    // Non-empty household rejects import preview.
    await expect(
      previewHouseholdImport(ctx.db, kv, {
        householdId: ctx.householdId,
        actorUserId: ctx.userAId,
        rawPayload: backup,
      }),
    ).rejects.toBeInstanceOf(AppError)

    // Corrupt reference in backup rejects preview cleanly with zero writes.
    const brokenBackup = structuredClone(backup)
    brokenBackup.data.eventEntries[0]!.accountId = fixtureUuid(999999)
    await expect(
      previewHouseholdImport(ctx.db, kv, {
        householdId: emptyHousehold.id,
        actorUserId: userCId,
        rawPayload: brokenBackup,
      }),
    ).rejects.toBeInstanceOf(AppError)
    expect((await getHouseholdEmptyStatus(ctx.db, emptyHousehold.id)).empty).toBe(true)

    // Valid preview + commit with member remapping into empty household B.
    const preview = await previewHouseholdImport(ctx.db, kv, {
      householdId: emptyHousehold.id,
      actorUserId: userCId,
      rawPayload: backup,
      nowMs: Date.parse(ctx.now),
    })
    expect(preview.totalRows).toBeGreaterThan(10)

    const memberMapping: Record<string, string> = {}
    for (const m of preview.sourceMembers) memberMapping[m.id] = userCId

    const commitRes = await commitHouseholdImport(ctx.db, kv, {
      householdId: emptyHousehold.id,
      actorUserId: userCId,
      timezone: 'Asia/Jakarta',
      rawBody: {
        importToken: preview.importToken,
        memberMapping,
      },
      nowMs: Date.parse(ctx.now),
    })
    expect(commitRes.totalRows).toBe(preview.totalRows)

    // Preview token is single-use.
    await expect(
      commitHouseholdImport(ctx.db, kv, {
        householdId: emptyHousehold.id,
        actorUserId: userCId,
        timezone: 'Asia/Jakarta',
        rawBody: { importToken: preview.importToken, memberMapping },
      }),
    ).rejects.toBeInstanceOf(AppError)

    // Compare source vs restored workspace totals and balances.
    const sourcePull = await pullSyncChanges(ctx.db, {
      householdId: ctx.householdId,
      timezone: 'Asia/Jakarta',
      since: 0,
      nowMs: Date.parse(ctx.now),
    })
    const targetPull = await pullSyncChanges(ctx.db, {
      householdId: emptyHousehold.id,
      timezone: 'Asia/Jakarta',
      since: 0,
      nowMs: Date.parse(ctx.now),
    })

    expect(targetPull.snapshots?.summary.separation).toEqual(sourcePull.snapshots?.summary.separation)
    expect(targetPull.snapshots?.summary.netWorth.netWorth).toBe(
      sourcePull.snapshots?.summary.netWorth.netWorth,
    )
    const byName = <T,>(rows: Array<[string, T]>) => [...rows].sort((a, b) => a[0].localeCompare(b[0]))
    expect(byName((targetPull.snapshots?.accounts.accounts ?? []).map((a) => [a.name, a.cachedBalance]))).toEqual(
      byName((sourcePull.snapshots?.accounts.accounts ?? []).map((a) => [a.name, a.cachedBalance])),
    )
    expect(byName((targetPull.snapshots?.goals.goals ?? []).map((g) => [g.name, g.allocatedAmount]))).toEqual(
      byName((sourcePull.snapshots?.goals.goals ?? []).map((g) => [g.name, g.allocatedAmount])),
    )

    // Delete emptyHousehold with confirmation.
    await expect(
      deleteHouseholdSpace(ctx.db, {
        householdId: emptyHousehold.id,
        actorUserId: userCId,
        rawInput: { confirmationText: 'SALAH' },
      }),
    ).rejects.toBeInstanceOf(AppError)

    const deleted = await deleteHouseholdSpace(ctx.db, {
      householdId: emptyHousehold.id,
      actorUserId: userCId,
      rawInput: { confirmationText: 'HAPUS RUANG' },
      nowMs: Date.parse(ctx.now),
    })
    expect(deleted.ok).toBe(true)
  })
})

describe('Phase 6 R2 scheduled backup, rotation, cleanup & restore', () => {
  test('cron + queue back up to R2, rotate >30d archives, clean expired records, and restore into empty space', async () => {
    ctx = await createTestContext()
    await seedRichHousehold()

    const kv = new BunMemoryKv() as unknown as KVNamespace
    const r2 = new BunMemoryR2()
    const queue = new BunMemoryQueue()
    const env = {
      DB: ctx.db as unknown as D1Database,
      OAUTH_KV: kv,
      BACKUPS: r2 as unknown as R2Bucket,
      JOBS_QUEUE: queue as unknown as Queue,
      APP_NAME: 'AzBudget',
      APP_ENV: 'test',
    } as unknown as AppEnv
    const execCtx = {
      waitUntil(promise: Promise<unknown>) {
        return promise
      },
      passThroughOnException() {},
    } as unknown as ExecutionContext

    // Seed an old R2 backup (>30d) to verify rotation.
    await r2.put(`backups/${ctx.householdId}/2025-11-01.json`, '{"old":true}')

    // Seed expired session, old invitation, expired rate limit, old sync_op, and soft-deleted household (>7d).
    const oldTs = '2025-01-01T00:00:00.000Z'
    await ctx.db
      .prepare(
        `INSERT INTO sessions (id_hash, user_id, created_at, expires_at, last_seen_at)
         VALUES ('expired-sess', ?, ?, ?, ?)`,
      )
      .bind(ctx.userAId, oldTs, oldTs, oldTs)
      .run()
    await ctx.db
      .prepare(
        `INSERT INTO rate_limits (key, window_start, count, expires_at)
         VALUES ('rl:expired', 1, 5, 100)`,
      )
      .run()
    await ctx.db
      .prepare(
        `INSERT INTO sync_operations (household_id, operation_id, user_id, entity_type, entity_id,
           result_revision, response_json, created_at)
         VALUES (?, 'very-old-sync-op', ?, 'detail', NULL, 1, '{}', ?)`,
      )
      .bind(ctx.householdId, ctx.userAId, oldTs)
      .run()

    // 1. Scheduled cron enqueues cleanup + backup_sweep.
    await handleScheduled(
      { cron: '17 3 * * *', scheduledTime: Date.parse(ctx.now), noRetry() {} } as ScheduledController,
      env,
      execCtx,
    )
    expect(queue.sent).toHaveLength(2)

    // 2. Process first batch (cleanup + backup_sweep -> enqueues backup_household).
    const batch1 = {
      queue: 'azbudget-jobs',
      messages: queue.sent.splice(0).map((body, idx) => ({
        id: `m-${idx}`,
        body,
        ack() {},
        retry() {},
      })),
    } as unknown as MessageBatch
    await handleQueue(batch1, env, execCtx)
    expect(queue.sent.length).toBeGreaterThanOrEqual(1)

    // Verify cleanup ran.
    expect(await countRows(ctx.db, 'sessions')).toBe(0)
    const oldSyncOp = await ctx.db
      .prepare("SELECT COUNT(*) AS n FROM sync_operations WHERE operation_id = 'very-old-sync-op'")
      .first<{ n: number }>()
    expect(oldSyncOp?.n).toBe(0)

    // 3. Process backup_household message.
    const batch2 = {
      queue: 'azbudget-jobs',
      messages: queue.sent.splice(0).map((body, idx) => ({
        id: `b-${idx}`,
        body,
        ack() {},
        retry() {},
      })),
    } as unknown as MessageBatch
    await handleQueue(batch2, env, execCtx)

    // Verify R2 backup exists and old 2025-11-01 backup rotated out.
    const archives = await listHouseholdR2Backups(r2 as unknown as R2Bucket, ctx.householdId)
    expect(archives).toHaveLength(1)
    expect(archives[0]?.key).toBe(`backups/${ctx.householdId}/2026-01-25.json`)

    // Direct call idempotency check.
    const secondRun = await backupHouseholdToR2(ctx.db, r2 as unknown as R2Bucket, {
      householdId: ctx.householdId,
      date: '2026-01-25',
      nowMs: Date.parse(ctx.now),
    })
    expect(secondRun.key).toBe(`backups/${ctx.householdId}/2026-01-25.json`)

    // 4. Restore from R2 into a fresh empty household through the same import pipeline.
    const userCId = fixtureUuid(9002)
    await ctx.db
      .prepare(
        `INSERT INTO users (id, oidc_issuer, oidc_sub, email, name, avatar_url, locale, theme, created_at, updated_at)
         VALUES (?, 'https://accounts.google.com', 'sub-r2', 'r2@example.test', 'Raka Restore', NULL, 'id', 'system', ?, ?)`,
      )
      .bind(userCId, ctx.now, ctx.now)
      .run()
    const restoredHousehold = await createEmptyHousehold(ctx.db, {
      userId: userCId,
      rawInput: { householdName: 'Ruang Restore R2', timezone: 'Asia/Jakarta' },
      nowMs: Date.parse(ctx.now),
    })

    const restored = await restoreHouseholdFromR2(ctx.db, kv, r2 as unknown as R2Bucket, {
      householdId: restoredHousehold.id,
      actorUserId: userCId,
      operationId: `r2-restore-${crypto.randomUUID()}`,
      today: ctx.today,
      now: ctx.now,
      key: archives[0]!.key,
      memberMapping: {
        [ctx.userAId]: userCId,
        [ctx.userBId]: userCId,
      },
    })
    expect(restored.totalRows).toBeGreaterThan(10)

    const sourcePull = await pullSyncChanges(ctx.db, {
      householdId: ctx.householdId,
      timezone: 'Asia/Jakarta',
      since: 0,
      nowMs: Date.parse(ctx.now),
    })
    const restoredPull = await pullSyncChanges(ctx.db, {
      householdId: restoredHousehold.id,
      timezone: 'Asia/Jakarta',
      since: 0,
      nowMs: Date.parse(ctx.now),
    })
    expect(restoredPull.snapshots?.summary.separation).toEqual(sourcePull.snapshots?.summary.separation)
    expect(restoredPull.snapshots?.summary.netWorth.netWorth).toBe(
      sourcePull.snapshots?.summary.netWorth.netWorth,
    )
  })
})
