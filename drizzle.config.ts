import { defineConfig } from 'drizzle-kit'

/**
 * Drizzle Kit config for generating SQL migrations from the D1 schema.
 * Phase 0 intentionally has no business tables; Phase 1 adds them to
 * `src/server/db/schema.ts` and generates the first migration into `migrations/`.
 * Local/remote apply uses Wrangler's D1 migrations command (no D1 HTTP token needed).
 */
export default defineConfig({
  dialect: 'sqlite',
  schema: './src/server/db/schema.ts',
  out: './migrations',
})
