/**
 * Bun-only dev bindings for `bun run dev` (Vite SSR without the Cloudflare dev
 * transport). Creates a local SQLite-backed D1 binding under `.wrangler/` and
 * reads optional secrets from `.dev.vars` / the process environment.
 * This module is never part of the Cloudflare build; on Cloudflare the
 * `#azbudget-dev-env` import resolves to `dev-env.stub.ts`.
 */
import { existsSync, mkdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { applyMigrations, createBunSqliteD1, type BunSqliteDatabase } from '../../scripts/bun-d1'
import { BunMemoryKv } from '../../scripts/bun-kv'
import { BunMemoryQueue } from '../../scripts/bun-queue'
import { BunMemoryR2 } from '../../scripts/bun-r2'
import type { AppEnv } from './env'

let cached: { db: BunSqliteDatabase; env: AppEnv } | null = null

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

function buildDevEnv(): { db: BunSqliteDatabase; env: AppEnv } {
  const root = process.cwd()
  const fileVars = parseVarsFile(path.join(root, '.dev.vars'))
  const pick = (key: string): string | undefined => {
    const processValue = process.env[key]
    if (processValue !== undefined && processValue !== '') return processValue
    const fileValue = fileVars[key]
    return fileValue === undefined || fileValue === '' ? undefined : fileValue
  }

  const dbPath = pick('AZBUDGET_DEV_DB') ?? path.join(root, '.wrangler', 'azbudget-dev.sqlite')
  if (dbPath !== ':memory:') mkdirSync(path.dirname(dbPath), { recursive: true })
  const db = createBunSqliteD1(dbPath)
  applyMigrations(db, path.join(root, 'migrations'))

  // Local Bun dev supplies in-memory KV, R2, and Queue stand-ins.
  const env = {
    DB: db as unknown as D1Database,
    OAUTH_KV: new BunMemoryKv() as unknown as KVNamespace,
    BACKUPS: new BunMemoryR2() as unknown as R2Bucket,
    JOBS_QUEUE: new BunMemoryQueue() as unknown as Queue,
    APP_NAME: pick('APP_NAME') ?? 'AzBudget',
    APP_ENV: pick('APP_ENV') ?? 'development',
    GOOGLE_CLIENT_ID: pick('GOOGLE_CLIENT_ID'),
    GOOGLE_CLIENT_SECRET: pick('GOOGLE_CLIENT_SECRET'),
    GOOGLE_AUTH_ENDPOINT: pick('GOOGLE_AUTH_ENDPOINT'),
    GOOGLE_TOKEN_ENDPOINT: pick('GOOGLE_TOKEN_ENDPOINT'),
    GOOGLE_JWKS_ENDPOINT: pick('GOOGLE_JWKS_ENDPOINT'),
    AUTH_RATE_LIMIT_MAX: pick('AUTH_RATE_LIMIT_MAX'),
    INVITE_PREVIEW_RATE_LIMIT_MAX: pick('INVITE_PREVIEW_RATE_LIMIT_MAX'),
    INVITE_ACCEPT_RATE_LIMIT_MAX: pick('INVITE_ACCEPT_RATE_LIMIT_MAX'),
  } as unknown as AppEnv
  return { db, env }
}

export async function resolveDevEnv(env: AppEnv | undefined): Promise<AppEnv | undefined> {
  if (env && (env as { DB?: unknown }).DB) return env
  if (!cached) cached = buildDevEnv()
  return cached.env
}
