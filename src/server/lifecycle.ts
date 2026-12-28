import type { AppEnv } from './env'

/**
 * Cloudflare Queue consumer wiring. Phase 0 acknowledges every message so the
 * binding and handler signature are exercised; real jobs arrive in Phase 6.
 */
export async function handleQueue(
  batch: MessageBatch,
  _env: AppEnv,
  _ctx: ExecutionContext,
): Promise<void> {
  for (const message of batch.messages) {
    message.ack()
  }
}

/**
 * Cloudflare Cron Trigger wiring (daily at 03:17 UTC, see wrangler.jsonc).
 * Phase 0 only emits a structured tick log; housekeeping/backup jobs arrive later.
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
  ctx.waitUntil(Promise.resolve())
}
