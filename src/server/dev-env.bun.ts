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

  // KV, R2 and Queue bindings are only used by later phases and are supplied
  // by Cloudflare in the real Worker; Phase 0's local API only needs D1 + vars.
  const env = {
    DB: db as unknown as D1Database,
    APP_NAME: pick('APP_NAME') ?? 'AzBudget',
    APP_ENV: pick('APP_ENV') ?? 'development',
  } as unknown as AppEnv
  return { db, env }
}

export async function resolveDevEnv(env: AppEnv | undefined): Promise<AppEnv | undefined> {
  if (env && (env as { DB?: unknown }).DB) return env
  if (!cached) cached = buildDevEnv()
  return cached.env
}
