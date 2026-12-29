import { describe, expect, it } from 'bun:test'
import { resolveTabSwipeTarget } from '@/lib/use-tab-swipe'

describe('resolveTabSwipeTarget', () => {
  it('moves forward on left swipe and backward on right swipe across main tabs', () => {
    expect(resolveTabSwipeTarget({ pathname: '/', dx: -90, dy: 8, durationMs: 180 })).toBe('/budget')
    expect(resolveTabSwipeTarget({ pathname: '/budget', dx: -90, dy: 5, durationMs: 180 })).toBe('/tujuan')
    expect(resolveTabSwipeTarget({ pathname: '/tujuan', dx: -90, dy: -10, durationMs: 180 })).toBe('/rekening')
    expect(resolveTabSwipeTarget({ pathname: '/rekening', dx: -90, dy: 0, durationMs: 180 })).toBeNull()

    expect(resolveTabSwipeTarget({ pathname: '/', dx: 90, dy: 0, durationMs: 180 })).toBeNull()
    expect(resolveTabSwipeTarget({ pathname: '/budget', dx: 90, dy: 10, durationMs: 180 })).toBe('/')
    expect(resolveTabSwipeTarget({ pathname: '/rekening', dx: 90, dy: 10, durationMs: 180 })).toBe('/tujuan')
  })

  it('ignores short, slow, vertical, or non-tab gestures', () => {
    expect(resolveTabSwipeTarget({ pathname: '/budget', dx: -40, dy: 0, durationMs: 120 })).toBeNull()
    expect(resolveTabSwipeTarget({ pathname: '/budget', dx: -100, dy: 0, durationMs: 750 })).toBeNull()
    expect(resolveTabSwipeTarget({ pathname: '/budget', dx: -80, dy: 70, durationMs: 180 })).toBeNull()
    expect(resolveTabSwipeTarget({ pathname: '/pengaturan', dx: -90, dy: 0, durationMs: 180 })).toBeNull()
  })
})
