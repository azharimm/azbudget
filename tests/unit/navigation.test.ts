import { describe, expect, test } from 'bun:test'
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { activeNavKey, MAIN_TABS, pageTitleForPath, SIDEBAR_EXTRA } from '@/lib/navigation'

const repo = path.resolve(import.meta.dir, '..', '..')
const sprite = readFileSync(path.join(repo, 'public/icons/sprite.svg'), 'utf8')

describe('navigation map', () => {
  test('main tabs have four primary destinations in order', () => {
    expect(MAIN_TABS.map((item) => item.key)).toEqual(['ringkasan', 'budget', 'tujuan', 'rekening'])
    expect(MAIN_TABS.map((item) => item.to)).toEqual(['/', '/budget', '/tujuan', '/rekening'])
    for (const item of MAIN_TABS) {
      expect(existsSync(path.join(repo, 'public/icons', `${item.icon}.svg`))).toBe(true)
      expect(sprite).toContain(`id="i-${item.icon}"`)
      expect(item.label.length).toBeGreaterThan(0)
    }
  })

  test('sidebar extra has four secondary links with valid icons', () => {
    expect(SIDEBAR_EXTRA.map((item) => item.key)).toEqual([
      'transaksi',
      'review',
      'sinkron',
      'riwayat',
    ])
    for (const item of SIDEBAR_EXTRA) {
      expect(existsSync(path.join(repo, 'public/icons', `${item.icon}.svg`))).toBe(true)
      expect(sprite).toContain(`id="i-${item.icon}"`)
      expect(item.label.length).toBeGreaterThan(0)
    }
  })

  test('activeNavKey marks the current screen', () => {
    expect(activeNavKey('/')).toBe('ringkasan')
    expect(activeNavKey('/budget')).toBe('budget')
    expect(activeNavKey('/budget/123')).toBe('budget')
    expect(activeNavKey('/tujuan')).toBe('tujuan')
    expect(activeNavKey('/rekening')).toBe('rekening')
    expect(activeNavKey('/riwayat')).toBe('transaksi')
    expect(activeNavKey('/pengaturan')).toBe('pengaturan')
    expect(activeNavKey('/tidak-ada')).toBeNull()
  })

  test('pageTitleForPath distinguishes main tabs from subpages', () => {
    expect(pageTitleForPath('/')).toEqual({ title: 'Ringkasan', isMainTab: true })
    expect(pageTitleForPath('/budget')).toEqual({ title: 'Budget', isMainTab: true })
    expect(pageTitleForPath('/catat')).toEqual({ title: 'Catat', isMainTab: false })
    expect(pageTitleForPath('/pengaturan')).toEqual({ title: 'Pengaturan', isMainTab: false })
  })
})
