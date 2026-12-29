import { describe, expect, test } from 'bun:test'
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { activeNavKey, BOTTOM_ITEMS, SIDEBAR_ITEMS } from '@/lib/navigation'

const repo = path.resolve(import.meta.dir, '..', '..')
const sprite = readFileSync(path.join(repo, 'public/icons/sprite.svg'), 'utf8')

describe('navigation map', () => {
  test('sidebar has the seven workspace destinations in order', () => {
    expect(SIDEBAR_ITEMS.map((item) => item.key)).toEqual([
      'ringkasan',
      'budget',
      'catat',
      'ringkas',
      'tujuan',
      'rekening',
      'pengaturan',
    ])
    expect(SIDEBAR_ITEMS.map((item) => item.to)).toEqual([
      '/',
      '/budget',
      '/catat',
      '/ringkas',
      '/tujuan',
      '/rekening',
      '/pengaturan',
    ])
    for (const item of SIDEBAR_ITEMS) {
      expect(existsSync(path.join(repo, 'public/icons', `${item.icon}.svg`))).toBe(true)
      expect(sprite).toContain(`id="i-${item.icon}"`)
      expect(item.labelId.length).toBeGreaterThan(0)
      expect(item.labelEn.length).toBeGreaterThan(0)
    }
  })

  test('mobile bottom bar has five slots with the centre + Catat FAB', () => {
    expect(BOTTOM_ITEMS.length).toBe(5)
    expect(BOTTOM_ITEMS.map((item) => item.key)).toEqual([
      'ringkasan',
      'budget',
      'catat',
      'tujuan',
      'rekening',
    ])
    const center = BOTTOM_ITEMS[2]
    expect(center?.key).toBe('catat')
    expect(center?.icon).toBe('plus')
    expect(center?.mobileLabelId).toBe('Catat')
    expect(center?.mobileLabelEn).toBe('Record')
  })

  test('activeNavKey marks the current screen', () => {
    expect(activeNavKey('/')).toBe('ringkasan')
    expect(activeNavKey('/budget')).toBe('budget')
    expect(activeNavKey('/budget/123')).toBe('budget')
    expect(activeNavKey('/catat')).toBe('catat')
    expect(activeNavKey('/ringkas')).toBe('ringkas')
    expect(activeNavKey('/tujuan')).toBe('tujuan')
    expect(activeNavKey('/rekening')).toBe('rekening')
    expect(activeNavKey('/pengaturan')).toBe('pengaturan')
    expect(activeNavKey('/tidak-ada')).toBeNull()
  })
})
