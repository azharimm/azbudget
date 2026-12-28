import { Hono } from 'hono'
import { secureHeaders } from 'hono/secure-headers'
import type { AppEnv } from './env'

/**
 * Hono API mounted at `/api/*` on the same Worker as the TanStack Start app.
 * Phase 0 exposes only a health probe; feature routes arrive in later phases.
 */
export const app = new Hono<{ Bindings: AppEnv }>().basePath('/api')

app.use('*', secureHeaders())
app.use('*', async (c, next) => {
  await next()
  c.header('Cache-Control', 'no-store')
})

app.get('/health', (c) =>
  c.json({
    ok: true,
    service: 'AzBudget',
    phase: 0,
    time: new Date().toISOString(),
  }),
)

app.notFound((c) =>
  c.json(
    { error: { code: 'NOT_FOUND', message: 'API route not found.' } },
    404,
    { 'Cache-Control': 'no-store' },
  ),
)

export default app
