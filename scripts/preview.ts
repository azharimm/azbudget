/**
 * Local preview of the built Worker under Bun.
 *
 * `vite preview` with @cloudflare/vite-plugin relies on Miniflare's undici
 * dispatcher, which Bun's fetch() ignores (oven-sh/bun#39247). This script
 * serves dist/client and forwards every other request to the built Worker
 * bundle in dist/server/index.js. A local SQLite-backed D1 binding stands in
 * for Cloudflare D1 so `/api/health` and later phases run offline.
 */
import { existsSync, mkdirSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import type { AppEnv } from '../src/server/env'
import { applyMigrations, createBunSqliteD1 } from './bun-d1'
import { BunMemoryKv } from './bun-kv'
import { BunMemoryQueue } from './bun-queue'
import { BunMemoryR2 } from './bun-r2'
import { createFakeGoogleProvider, type FakeGoogleAccount } from './fake-google'

const root = path.resolve(import.meta.dir, '..')
const clientDir = path.join(root, 'dist/client')
const serverEntryPath = path.join(root, 'dist/server/index.js')
const wranglerConfigPath = path.join(root, 'dist/server/wrangler.json')
const port = Number(process.env.PORT ?? 4173)

if (!existsSync(serverEntryPath) || !existsSync(clientDir)) {
  console.error('Missing build output. Run `bun run build` first.')
  process.exit(1)
}

const builtVars = existsSync(wranglerConfigPath)
  ? ((JSON.parse(readFileSync(wranglerConfigPath, 'utf8')) as { vars?: Record<string, string> }).vars ?? {})
  : {}

function parseVarsFile(filePath: string): Record<string, string> {
  if (!existsSync(filePath)) return {}
  const vars: Record<string, string> = {}
  for (const rawLine of readFileSync(filePath, 'utf8').split(/\r?\n/)) {
    const line = rawLine.trim()
    if (!line || line.startsWith('#')) continue
    const index = line.indexOf('=')
    if (index <= 0) continue
    const key = line.slice(0, index).trim()
    let value = line.slice(index + 1).trim()
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1)
    }
    if (key) vars[key] = value
  }
  return vars
}

const fileVars = parseVarsFile(path.join(root, '.dev.vars'))
const pick = (key: string): string | undefined => {
  const processValue = process.env[key]
  if (processValue !== undefined && processValue !== '') return processValue
  const fileValue = fileVars[key]
  if (fileValue !== undefined && fileValue !== '') return fileValue
  return builtVars[key]
}

const dbPath = pick('AZBUDGET_PREVIEW_DB') ?? pick('AZBUDGET_DEV_DB') ?? path.join(root, '.wrangler', 'azbudget-preview.sqlite')
if (dbPath !== ':memory:') mkdirSync(path.dirname(dbPath), { recursive: true })
const db = createBunSqliteD1(dbPath)
applyMigrations(db, path.join(root, 'migrations'))

const previewBaseUrl = `http://127.0.0.1:${port}`

/**
 * Local preview never talks to real Google. It mounts the same fake OIDC
 * provider used by tests at /__fake-google/* and points the Worker's optional
 * endpoint overrides there, while keeping the client id/secret from
 * `.dev.vars`/env (or local-only fallbacks) so the real OIDC code path runs.
 */
const FAKE_GOOGLE_ACCOUNTS: FakeGoogleAccount[] = [
  { sub: 'preview-owner', email: 'owner@example.test', name: 'Rina Pratama' },
  { sub: 'preview-partner', email: 'partner@example.test', name: 'Dimas Pratama' },
  { sub: 'preview-outsider', email: 'outsider@example.test', name: 'Sari Lestari' },
  { sub: 'preview-fourth', email: 'fourth@example.test', name: 'Bima Saputra' },
  { sub: 'preview-fifth', email: 'fifth@example.test', name: 'Nadia Kusuma' },
  { sub: 'preview-sixth', email: 'sixth@example.test', name: 'Arif Hidayat' },
  { sub: 'preview-seventh', email: 'seventh@example.test', name: 'Maya Anggraini' },
  { sub: 'preview-eighth', email: 'eighth@example.test', name: 'Fajar Nugroho' },
]

const fakeGoogle = await createFakeGoogleProvider({
  clientId: pick('GOOGLE_CLIENT_ID') ?? 'azbudget-local-fake-client',
  clientSecret: pick('GOOGLE_CLIENT_SECRET') ?? 'azbudget-local-fake-secret',
  baseUrl: previewBaseUrl,
  accounts: FAKE_GOOGLE_ACCOUNTS,
})

const env = {
  DB: db as unknown as D1Database,
  OAUTH_KV: new BunMemoryKv() as unknown as KVNamespace,
  BACKUPS: new BunMemoryR2() as unknown as R2Bucket,
  JOBS_QUEUE: new BunMemoryQueue() as unknown as Queue,
  APP_NAME: pick('APP_NAME') ?? 'AzBudget',
  APP_ENV: pick('APP_ENV') ?? 'preview',
  GOOGLE_CLIENT_ID: fakeGoogle.clientId,
  GOOGLE_CLIENT_SECRET: pick('GOOGLE_CLIENT_SECRET') ?? 'azbudget-local-fake-secret',
  GOOGLE_AUTH_ENDPOINT: fakeGoogle.authorizationEndpoint,
  GOOGLE_TOKEN_ENDPOINT: fakeGoogle.tokenEndpoint,
  GOOGLE_JWKS_ENDPOINT: fakeGoogle.jwksEndpoint,
  AUTH_RATE_LIMIT_MAX: pick('AUTH_RATE_LIMIT_MAX'),
  INVITE_PREVIEW_RATE_LIMIT_MAX: pick('INVITE_PREVIEW_RATE_LIMIT_MAX'),
  INVITE_ACCEPT_RATE_LIMIT_MAX: pick('INVITE_ACCEPT_RATE_LIMIT_MAX'),
} as unknown as AppEnv

const workerModule = (await import(serverEntryPath)) as {
  default: {
    fetch(request: Request, env: AppEnv, ctx: ExecutionContext): Promise<Response>
  }
}
const worker = workerModule.default

const executionContext = {
  waitUntil() {},
  passThroughOnException() {},
} as unknown as ExecutionContext

const MIME_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
  '.json': 'application/json',
  '.webmanifest': 'application/manifest+json',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
}

function resolveStaticFile(pathname: string): string | null {
  let decoded: string
  try {
    decoded = decodeURIComponent(pathname)
  } catch {
    return null
  }
  if (decoded.includes('\0')) return null
  const candidate = path.resolve(clientDir, `.${decoded}`)
  if (!candidate.startsWith(clientDir + path.sep)) return null
  if (!existsSync(candidate) || !statSync(candidate).isFile()) return null
  return candidate
}

function staticResponse(filePath: string, method: string): Response {
  const extension = path.extname(filePath)
  const headers: Record<string, string> = {
    'Content-Type': MIME_TYPES[extension] ?? 'application/octet-stream',
    'Cache-Control': 'public, max-age=3600',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'strict-origin-when-cross-origin',
  }
  if (method === 'HEAD') {
    headers['Content-Length'] = String(statSync(filePath).size)
    return new Response(null, { headers })
  }
  return new Response(Bun.file(filePath), { headers })
}

const server = Bun.serve({
  port,
  hostname: '127.0.0.1',
  async fetch(request) {
    const url = new URL(request.url)
    const fakeResponse = await fakeGoogle.handle(request)
    if (fakeResponse) return fakeResponse
    if (request.method === 'GET' || request.method === 'HEAD') {
      const filePath = resolveStaticFile(url.pathname)
      if (filePath) return staticResponse(filePath, request.method)
    }
    return worker.fetch(request, env, executionContext)
  },
})

console.log(`AzBudget built preview on ${previewBaseUrl}`)
console.log('Local fake Google accounts: ' + FAKE_GOOGLE_ACCOUNTS.map((account) => account.email).join(', '))

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, () => {
    server.stop(true)
    db.close()
    process.exit(0)
  })
}
