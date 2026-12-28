import { drizzle } from 'drizzle-orm/d1'
import * as schema from './schema'

/**
 * Creates a Drizzle client around the Cloudflare D1 binding (`env.DB`).
 * Kept unused in Phase 0 so the dependency and driver are wired before the
 * Phase 1 schema lands.
 */
export function createDb(database: D1Database) {
  return drizzle(database, { schema })
}
