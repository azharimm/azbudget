import serverEntry from '@tanstack/react-start/server-entry'
import { resolveDevEnv } from '#azbudget-dev-env'
import { app } from '@/server/app'
import type { AppEnv } from '@/server/env'
import { handleQueue, handleScheduled } from '@/server/lifecycle'
import { applySecurityHeaders } from '@/server/security'

const fallbackExecutionContext = {
  waitUntil() {},
  passThroughOnException() {},
} as unknown as ExecutionContext

/**
 * Single Cloudflare Worker entry:
 * - `/api` and `/api/*` go to Hono.
 * - Everything else goes to TanStack Start's server entry (SSR + client assets).
 * - `queue` and `scheduled` are the Queue/Cron handlers documented for custom
 *   TanStack Start entrypoints on Cloudflare Workers.
 */
export default {
  async fetch(request: Request, env: AppEnv, ctx: ExecutionContext): Promise<Response> {
    const { pathname } = new URL(request.url)
    if (
      pathname === '/api' ||
      pathname.startsWith('/api/') ||
      pathname === '/auth/google/callback'
    ) {
      // TanStack Start's Bun dev runner calls fetch() without Cloudflare bindings.
      const runtimeEnv = await resolveDevEnv(env)
      if (!runtimeEnv) throw new Error('Runtime bindings are unavailable.')
      return app.fetch(request, runtimeEnv, ctx ?? fallbackExecutionContext)
    }
    const response = await serverEntry.fetch(request)
    const contentType = response.headers.get('content-type') ?? ''
    const kind = contentType.includes('text/html') ? 'document' : 'asset'
    return applySecurityHeaders(response, request, { kind })
  },
  queue: handleQueue,
  scheduled: handleScheduled,
} satisfies ExportedHandler<AppEnv>
