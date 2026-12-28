import { describe, expect, spyOn, test } from 'bun:test'
import worker from '@/server'
import { app } from '@/server/app'
import type { AppEnv } from '@/server/env'
import { handleQueue, handleScheduled } from '@/server/lifecycle'

const env = {
  APP_NAME: 'AzBudget',
  APP_ENV: 'test',
} as unknown as AppEnv

const ctx = {
  waitUntil() {},
  passThroughOnException() {},
} as unknown as ExecutionContext

describe('Hono API mounted at /api', () => {
  test('GET /api/health returns a no-store JSON probe', async () => {
    const response = await app.request('/api/health')
    expect(response.status).toBe(200)
    expect(response.headers.get('content-type')).toContain('application/json')
    expect(response.headers.get('cache-control')).toBe('no-store')
    expect(response.headers.get('x-content-type-options')).toBe('nosniff')
    expect(response.headers.get('x-frame-options')).toBe('DENY')
    expect(response.headers.get('referrer-policy')).toBe('strict-origin-when-cross-origin')
    expect(response.headers.get('content-security-policy')).toContain("default-src 'none'")
    expect(response.headers.get('x-request-id')).toBeTruthy()

    const body = (await response.json()) as { ok: boolean; service: string; phase: number; time: string }
    expect(body.ok).toBe(true)
    expect(body.service).toBe('AzBudget')
    expect(body.phase).toBe(7)
    expect(Number.isNaN(Date.parse(body.time))).toBe(false)
    expect(Object.keys(body).sort()).toEqual(['ok', 'phase', 'service', 'time'])
  })

  test('unknown API routes return the shared JSON error envelope', async () => {
    const response = await app.request('/api/not-yet')
    expect(response.status).toBe(404)
    expect(response.headers.get('cache-control')).toBe('no-store')
    expect(await response.json()).toEqual({
      error: { code: 'NOT_FOUND', message: 'API route not found.', details: {} },
    })
  })

  test('the custom server entry routes /api/* to Hono', async () => {
    const health = await worker.fetch(new Request('http://localhost/api/health'), env, ctx)
    expect(health.status).toBe(200)
    expect(((await health.json()) as { ok: boolean }).ok).toBe(true)

    const missing = await worker.fetch(new Request('http://localhost/api/unknown'), env, ctx)
    expect(missing.status).toBe(404)
    expect(((await missing.json()) as { error: { code: string } }).error.code).toBe('NOT_FOUND')
  })
})

describe('Cloudflare Queue and Cron wiring', () => {
  test('queue handler acknowledges every message in the batch', async () => {
    const acked: string[] = []
    const retried: string[] = []
    const batch = {
      queue: 'azbudget-jobs',
      messages: [
        { id: '1', body: { kind: 'noop' }, ack: () => acked.push('1'), retry: () => retried.push('1') },
        { id: '2', body: { kind: 'noop' }, ack: () => acked.push('2'), retry: () => retried.push('2') },
      ],
    } as unknown as MessageBatch

    await handleQueue(batch, env, ctx)
    expect(acked).toEqual(['1', '2'])
    expect(retried).toEqual([])
  })

  test('scheduled handler logs a structured tick and keeps the event alive', async () => {
    const info = spyOn(console, 'info').mockImplementation(() => {})
    let waited: Promise<unknown> | undefined
    const scheduledCtx = {
      waitUntil(promise: Promise<unknown>) {
        waited = promise
      },
      passThroughOnException() {},
    } as unknown as ExecutionContext
    try {
      await handleScheduled(
        { cron: '17 3 * * *', scheduledTime: Date.now(), noRetry() {} } as ScheduledController,
        env,
        scheduledCtx,
      )
      expect(info).toHaveBeenCalledTimes(1)
      const logged = JSON.parse(String(info.mock.calls[0]?.[0])) as Record<string, unknown>
      expect(logged).toEqual({ event: 'cron.tick', cron: '17 3 * * *', environment: 'test' })
      expect(waited).toBeInstanceOf(Promise)
      await waited
    } finally {
      info.mockRestore()
    }
  })
})
