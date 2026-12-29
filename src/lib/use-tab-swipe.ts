import { useRef, type TouchEvent } from 'react'
import { MAIN_TABS, type NavPath } from '@/lib/navigation'

const EDGE_GUARD_PX = 24
const MIN_SWIPE_DISTANCE_PX = 64
const MAX_SWIPE_DURATION_MS = 600
const HORIZONTAL_DOMINANCE_RATIO = 1.5

interface SwipeStart {
  x: number
  y: number
  time: number
}

function isInteractiveOrScrollableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false
  if (target.closest('input, textarea, select, [contenteditable="true"]')) {
    return true
  }
  let node: Element | null = target
  while (node && node.id !== 'main') {
    const style = window.getComputedStyle(node)
    const overflowX = style.overflowX
    if (
      (overflowX === 'auto' || overflowX === 'scroll') &&
      node.scrollWidth > node.clientWidth + 4
    ) {
      return true
    }
    node = node.parentElement
  }
  return false
}

/**
 * Resolves the target tab path for a horizontal swipe gesture, or `null` when
 * the gesture does not meet distance/direction/boundary thresholds.
 */
export function resolveTabSwipeTarget(params: {
  pathname: string
  dx: number
  dy: number
  durationMs: number
}): NavPath | null {
  const { pathname, dx, dy, durationMs } = params
  if (durationMs > MAX_SWIPE_DURATION_MS) return null
  if (Math.abs(dx) < MIN_SWIPE_DISTANCE_PX) return null
  if (Math.abs(dx) <= Math.abs(dy) * HORIZONTAL_DOMINANCE_RATIO) return null

  const currentIndex = MAIN_TABS.findIndex((tab) => tab.to === pathname)
  if (currentIndex === -1) return null

  const nextIndex = dx < 0 ? currentIndex + 1 : currentIndex - 1
  if (nextIndex < 0 || nextIndex >= MAIN_TABS.length) return null

  return MAIN_TABS[nextIndex]?.to ?? null
}

/**
 * Enables horizontal touch swipe navigation between the 4 main mobile tabs
 * while guarding against edge-back gestures, open dialogs, and horizontal scrollers.
 */
export function useTabSwipeNavigation(params: {
  enabled: boolean
  pathname: string
  onNavigate: (to: NavPath) => void
}) {
  const { enabled, pathname, onNavigate } = params
  const startRef = useRef<SwipeStart | null>(null)

  const onTouchStart = (event: TouchEvent<HTMLElement>) => {
    startRef.current = null
    if (!enabled || event.touches.length !== 1) return
    if (document.querySelector('[role="dialog"], [aria-modal="true"]')) return

    const touch = event.touches[0]
    if (!touch) return
    if (touch.clientX < EDGE_GUARD_PX || touch.clientX > window.innerWidth - EDGE_GUARD_PX) {
      return
    }
    if (isInteractiveOrScrollableTarget(event.target)) return

    startRef.current = {
      x: touch.clientX,
      y: touch.clientY,
      time: Date.now(),
    }
  }

  const onTouchEnd = (event: TouchEvent<HTMLElement>) => {
    const start = startRef.current
    startRef.current = null
    if (!enabled || !start || event.changedTouches.length !== 1) return

    const touch = event.changedTouches[0]
    if (!touch) return

    const target = resolveTabSwipeTarget({
      pathname,
      dx: touch.clientX - start.x,
      dy: touch.clientY - start.y,
      durationMs: Date.now() - start.time,
    })
    if (target) {
      onNavigate(target)
    }
  }

  const onTouchCancel = () => {
    startRef.current = null
  }

  return { onTouchStart, onTouchEnd, onTouchCancel }
}
