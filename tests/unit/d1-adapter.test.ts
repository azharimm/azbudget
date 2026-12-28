import { describe, expect, test } from 'bun:test'
import { createBunSqliteD1 } from '../../scripts/bun-d1'

describe('local D1 adapter (Bun SQLite)', () => {
  test('supports exec, bind/run/first/all and batch', async () => {
    const db = createBunSqliteD1(':memory:')
    try {
      await db.exec('CREATE TABLE items (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, done INTEGER NOT NULL)')
      const insert = await db.prepare('INSERT INTO items (name, done) VALUES (?, ?)').bind('Rent', false).run()
      expect(insert.success).toBe(true)
      expect(insert.meta.changes).toBe(1)
      expect(insert.meta.last_row_id).toBe(1)

      const row = await db.prepare('SELECT name, done FROM items WHERE id = ?').bind(1).first<{ name: string; done: number }>()
      expect(row).toEqual({ name: 'Rent', done: 0 })
      expect(await db.prepare('SELECT name FROM items WHERE id = ?').bind(1).first<string>('name')).toBe('Rent')
      expect(await db.prepare('SELECT name FROM items WHERE id = ?').bind(999).first()).toBeNull()

      const results = await db.batch([
        db.prepare('INSERT INTO items (name, done) VALUES (?, ?)').bind('Food', 1),
        db.prepare('SELECT COUNT(*) AS count FROM items'),
      ])
      expect(results[0]?.meta.changes).toBe(1)
      expect(results[1]?.results).toEqual([{ count: 2 }])

      const all = await db.prepare('SELECT name FROM items ORDER BY id').all<{ name: string }>()
      expect(all.results.map((item) => item.name)).toEqual(['Rent', 'Food'])
    } finally {
      db.close()
    }
  })

  test('rolls back a failing batch', async () => {
    const db = createBunSqliteD1(':memory:')
    try {
      await db.exec('CREATE TABLE items (id INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE)')
      await db.prepare('INSERT INTO items (id, name) VALUES (?, ?)').bind(1, 'Rent').run()
      await expect(
        db.batch([
          db.prepare('INSERT INTO items (id, name) VALUES (?, ?)').bind(2, 'Food'),
          db.prepare('INSERT INTO items (id, name) VALUES (?, ?)').bind(3, 'Rent'),
        ]),
      ).rejects.toThrow()
      const count = await db.prepare('SELECT COUNT(*) AS count FROM items').first<{ count: number }>()
      expect(count?.count).toBe(1)
    } finally {
      db.close()
    }
  })
})
