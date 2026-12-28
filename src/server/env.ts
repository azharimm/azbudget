/**
 * Worker bindings for AzBudget.
 *
 * `Env` is generated from `wrangler.jsonc` via `bun run cf-typegen`:
 * D1 `DB`, KV `OAUTH_KV`, R2 `BACKUPS`, Queue `JOBS_QUEUE`, and the plain vars.
 * Secrets (OAuth client credentials, cookie secret) are added as optional fields
 * in Phase 2 when they are first used.
 */
export type AppEnv = Env
