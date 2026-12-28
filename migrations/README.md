# Migrations

D1 SQL migrations live in this folder (`0001_*.sql`, ...).

Phase 1 generated `0001_init.sql` from `src/server/db/schema.ts` with Drizzle Kit
and appended the custom triggers (`goal_allocations_capacity_insert/update`,
`event_entries_pocket_isolation_insert`, `household_members_max_two_insert/update`).
`meta/_journal.json` and `meta/0001_snapshot.json` keep Drizzle Kit in sync; a
subsequent `bun run db:generate` reports no schema changes.

Apply locally with `bun run db:migrate:local` (Wrangler D1 `--local`). Never edit
an applied migration in place; add a new numbered migration instead.
