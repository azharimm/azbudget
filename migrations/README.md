# Migrations

D1 SQL migrations will live in this folder (`0001_*.sql`, ...).

Phase 0 sets up Wrangler's D1 binding with `migrations_dir: "migrations"` and
Drizzle Kit (`drizzle.config.ts`), but intentionally contains no business tables.
Phase 1 adds the money schema to `src/server/db/schema.ts`, generates the first
migration with `bun run db:generate`, and applies it locally with
`bun run db:migrate:local`.
