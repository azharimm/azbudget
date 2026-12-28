/**
 * Worker bindings for AzBudget.
 *
 * `Env` is generated from `wrangler.jsonc` via `bun run cf-typegen`:
 * D1 `DB`, KV `OAUTH_KV`, R2 `BACKUPS`, Queue `JOBS_QUEUE`, and the plain vars.
 * Auth secrets and optional endpoint overrides are runtime-only (Wrangler
 * secrets / `.dev.vars` / test env) and never committed.
 */
export interface AuthRuntimeEnv {
  GOOGLE_CLIENT_ID?: string
  GOOGLE_CLIENT_SECRET?: string
  /** Optional overrides used by local/test OIDC providers. Defaults point at Google. */
  GOOGLE_AUTH_ENDPOINT?: string
  GOOGLE_TOKEN_ENDPOINT?: string
  GOOGLE_JWKS_ENDPOINT?: string
  /** Optional rate-limit overrides (requests per 10 minutes). */
  AUTH_RATE_LIMIT_MAX?: string
  INVITE_PREVIEW_RATE_LIMIT_MAX?: string
  INVITE_ACCEPT_RATE_LIMIT_MAX?: string
}

export type AppEnv = Env & AuthRuntimeEnv
