import { queueJobSchema } from '../shared/phase6'
import type { AppEnv } from './env'
import { backupHouseholdToR2 } from './jobs/backup'
import { runCleanupJob } from './jobs/cleanup'
import { redactLogText } from './security'

/**
 * Cloudflare Queue consumer (DEV_PLAN §6B #8).
 * Dispatches idempotent cleanup, backup sweep, and per-household R2 backup
 * jobs; unknown/noop messages remain safely acked.
 */
export async function handleQueue(
  batch: MessageBatch,
  env: AppEnv,
  _ctx: ExecutionContext,
): Promise<void> {
  for (const message of batch.messages) {
    const parsed = queueJobSchema.safeParse(message.body)
    if (!parsed.success) {
      console.warn(
        JSON.stringify({
          event: 'queue.invalid_message',
          id: message.id,
        }),
      )
      message.ack()
      continue
    }

    const job = parsed.data
    try {
      if (job.kind === 'noop') {
        message.ack()
        continue
      }
      if (job.kind === 'cleanup') {
        if (env.DB) {
          await runCleanupJob(env.DB, Date.parse(job.triggeredAt) || Date.now())
        }
        message.ack()
        continue
      }
      if (job.kind === 'backup_sweep') {
        if (env.DB && env.JOBS_QUEUE) {
          const rows = await env.DB
            .prepare('SELECT id FROM households WHERE deleted_at IS NULL ORDER BY created_at, id')
            .all<{ id: string }>()
          const messages = rows.results.map((row) => ({
            body: {
              kind: 'backup_household' as const,
              householdId: row.id,
              date: job.date,
              triggeredAt: job.triggeredAt,
            },
          }))
          if (messages.length > 0) {
            await env.JOBS_QUEUE.sendBatch(messages)
          }
        }
        message.ack()
        continue
      }
      if (job.kind === 'backup_household') {
        if (env.DB && env.BACKUPS) {
          await backupHouseholdToR2(env.DB, env.BACKUPS, {
            householdId: job.householdId,
            date: job.date,
            nowMs: Date.parse(job.triggeredAt) || Date.now(),
          })
        }
        message.ack()
      }
    } catch (error) {
      console.error(
        JSON.stringify({
          event: 'queue.job_failed',
          kind: job.kind,
          message: redactLogText(error instanceof Error ? error.message : 'unknown'),
        }),
      )
      message.retry()
    }
  }
}

/**
 * Cloudflare Cron Trigger (daily at 03:17 UTC, see wrangler.jsonc).
 * Logs a structured tick and enqueues retention cleanup + R2 backup sweep
 * when DB and JOBS_QUEUE bindings are configured.
 */
export async function handleScheduled(
  controller: ScheduledController,
  env: AppEnv,
  ctx: ExecutionContext,
): Promise<void> {
  console.info(
    JSON.stringify({
      event: 'cron.tick',
      cron: controller.cron,
      environment: env.APP_ENV,
    }),
  )
  const nowMs = controller.scheduledTime || Date.now()
  const triggeredAt = new Date(nowMs).toISOString()
  const date = triggeredAt.slice(0, 10)

  if (env.JOBS_QUEUE) {
    ctx.waitUntil(
      env.JOBS_QUEUE.sendBatch([
        { body: { kind: 'cleanup', triggeredAt } },
        { body: { kind: 'backup_sweep', date, triggeredAt } },
      ]),
    )
    return
  }

  ctx.waitUntil(Promise.resolve())
}
