import { drizzle } from 'drizzle-orm/d1'
import * as schema from './schema'

/** Creates a Drizzle client around the Cloudflare D1 binding (`env.DB`). */
export function createDb(database: D1Database) {
  return drizzle(database, { schema })
}

export type Db = ReturnType<typeof createDb>
