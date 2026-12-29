import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { cx } from '@/lib/cx'

interface BottomSheetProps {
  open: boolean
  onClose: () => void
  title: string
  children: ReactNode
  actions?: ReactNode
  className?: string
  testId?: string
}

const EASE = 'transform 220ms cubic-bezier(.2,.8,.2,1), height 220ms cubic-bezier(.2,.8,.2,1)'
const CLOSE_SHARE = 0.3
const FLICK_SPEED = 0.6

/**
 * Draggable bottom sheet ported from `azbudget-design/sheet.js`:
 * - Pull down from `.grab` handle (or top of scrollable `.sheet-body`) past 30% or with a flick to close.
 * - Tall sheets rest at `78dvh` and expand to `96dvh` when pulled up or handle-tapped.
 * - Desktop (`>=1024px`) renders as a centred modal dialog with the handle.
 */
export function BottomSheet({
  open,
  onClose,
  title,
  children,
  actions,
  className,
  testId,
}: BottomSheetProps) {
  const scrimRef = useRef<HTMLDivElement>(null)
  const sheetRef = useRef<HTMLDivElement>(null)
  const grabRef = useRef<HTMLButtonElement>(null)
  const bodyRef = useRef<HTMLDivElement>(null)
  const [tall, setTall] = useState(false)
  const [expanded, setExpanded] = useState(false)

  const dragRef = useRef<{
    x: number
    y: number
    id: number | null
    grab: boolean
    on: boolean
    h: number
    top: number
    dy: number
    t: number
    pts: Array<{ y: number; t: number }>
    can: boolean
    tall: boolean
  } | null>(null)
  const restHRef = useRef(0)
  const closingRef = useRef(false)
  const swallowRef = useRef(false)
  const g0TopRef = useRef(0)

  const prefersReducedMotion = () =>
    typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches

  const overflows = useCallback(() => {
    const body = bodyRef.current
    return body ? body.scrollHeight > body.clientHeight + 1 : false
  }, [])

  const syncTouchAction = useCallback(() => {
    const body = bodyRef.current
    if (!body) return
    body.style.touchAction = overflows() || body.scrollTop > 0 ? 'pan-y' : 'none'
  }, [overflows])

  const measure = useCallback(() => {
    const body = bodyRef.current
    const grab = grabRef.current
    if (!body || !grab) return
    setTall(body.scrollHeight + grab.offsetHeight > window.innerHeight * 0.96 + 1)
  }, [])

  const triggerClose = useCallback(() => {
    if (closingRef.current) return
    closingRef.current = true
    const scrim = scrimRef.current
    const sheet = sheetRef.current
    if (!sheet || !scrim || prefersReducedMotion()) {
      onClose()
      return
    }
    sheet.style.transition = EASE
    sheet.style.transform = `translateY(${window.innerHeight - g0TopRef.current + 40}px)`
    scrim.style.setProperty('--fade-t', 'opacity 220ms ease')
    scrim.style.setProperty('--fade', '0')
    window.setTimeout(() => {
      setExpanded(false)
      onClose()
    }, 230)
  }, [onClose])

  useEffect(() => {
    if (!open) {
      closingRef.current = false
      dragRef.current = null
      document.body.classList.remove('has-sheet')
      return
    }

    closingRef.current = false
    document.body.classList.add('has-sheet')
    const sheet = sheetRef.current
    const scrim = scrimRef.current
    if (sheet) {
      sheet.style.transition = ''
      sheet.style.transform = ''
      sheet.style.height = ''
    }
    if (scrim) {
      scrim.style.setProperty('--fade-t', 'none')
      scrim.style.setProperty('--fade', '1')
    }
    measure()
    syncTouchAction()

    const onResize = () => {
      if (!expanded && !dragRef.current && !closingRef.current && sheetRef.current) {
        sheetRef.current.style.height = ''
        measure()
        syncTouchAction()
      }
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        if (sheetRef.current) g0TopRef.current = sheetRef.current.getBoundingClientRect().top
        triggerClose()
      }
    }
    window.addEventListener('resize', onResize)
    window.addEventListener('keydown', onKeyDown)
    return () => {
      document.body.classList.remove('has-sheet')
      window.removeEventListener('resize', onResize)
      window.removeEventListener('keydown', onKeyDown)
    }
  }, [open, expanded, measure, syncTouchAction, triggerClose])

  if (!open) return null

  const anim = (on: boolean) => {
    if (sheetRef.current) {
      sheetRef.current.style.transition = on && !prefersReducedMotion() ? EASE : ''
    }
  }
  const fade = (value: number, on: boolean) => {
    if (scrimRef.current) {
      scrimRef.current.style.setProperty('--fade-t', on && !prefersReducedMotion() ? 'opacity 220ms ease' : 'none')
      scrimRef.current.style.setProperty('--fade', String(value))
    }
  }
  const setH = (h: number | null) => {
    if (sheetRef.current) sheetRef.current.style.height = h == null ? '' : `${h}px`
  }
  const maxH = () => Math.round(window.innerHeight * 0.96)

  const settle = (nextExpanded: boolean) => {
    setExpanded(nextExpanded)
    anim(true)
    if (sheetRef.current) sheetRef.current.style.transform = ''
    fade(1, true)
    if (nextExpanded) {
      setH(maxH())
    } else if (sheetRef.current?.style.height) {
      setH(restHRef.current)
      const done = () => {
        if (!nextExpanded && !dragRef.current && !closingRef.current) {
          setH(null)
          syncTouchAction()
        }
      }
      if (prefersReducedMotion()) done()
      else window.setTimeout(done, 240)
    }
    syncTouchAction()
  }

  const begin = (x: number, y: number, id: number | null, onGrab: boolean) => {
    const sheet = sheetRef.current
    const body = bodyRef.current
    if (!sheet || !body) return
    const rect = sheet.getBoundingClientRect()
    if (!expanded) restHRef.current = rect.height
    dragRef.current = {
      x,
      y,
      id,
      grab: onGrab,
      on: false,
      h: rect.height,
      top: rect.top,
      dy: 0,
      t: 0,
      pts: [{ y, t: performance.now() }],
      can: onGrab || body.scrollTop <= 0,
      tall: expanded || overflows(),
    }
    g0TopRef.current = rect.top
  }

  const apply = (t: number) => {
    const g = dragRef.current
    const sheet = sheetRef.current
    if (!g || !sheet) return
    g.t = t
    sheet.style.transform = t ? `translateY(${t}px)` : ''
    fade(t > 0 ? Math.max(0, 1 - t / g.h) : 1, false)
  }

  const move = (x: number, y: number) => {
    const g = dragRef.current
    const sheet = sheetRef.current
    if (!g || !sheet) return false
    const dx = x - g.x
    const dy = y - g.y
    if (!g.on) {
      if (Math.abs(dy) < 6 && Math.abs(dx) < 6) return false
      if (!g.can || Math.abs(dx) > Math.abs(dy) || (!g.grab && dy < 0 && overflows())) {
        dragRef.current = null
        return false
      }
      g.on = true
      anim(false)
      sheet.classList.add('dragging')
      if (g.id != null) {
        try {
          sheet.setPointerCapture(g.id)
        } catch {
          // ignore
        }
      }
      window.getSelection()?.removeAllRanges()
    }
    g.dy = dy
    g.pts.push({ y, t: performance.now() })
    if (g.pts.length > 6) g.pts.shift()
    if (expanded && dy > 0) {
      const shrink = Math.min(dy, g.h - restHRef.current)
      setH(g.h - shrink)
      let rest = dy - shrink
      if (g.h < restHRef.current) rest = dy
      if (g.id != null && !g.grab) {
        setH(g.h)
        rest = dy
      }
      apply(rest)
      return true
    }
    if (dy < 0) {
      if (g.tall && !expanded) {
        setH(Math.min(maxH(), g.h - dy))
        apply(0)
      } else {
        apply(Math.max(-24, dy / 6))
      }
      return true
    }
    if (!expanded) setH(null)
    apply(dy)
    return true
  }

  const end = () => {
    const c = dragRef.current
    dragRef.current = null
    if (!c || !c.on) return
    sheetRef.current?.classList.remove('dragging')
    swallowRef.current = true
    window.setTimeout(() => {
      swallowRef.current = false
    }, 60)
    const now = performance.now()
    const p = c.pts.filter((q) => now - q.t < 120)
    let v = 0
    if (p.length > 1) {
      const a = p[0]
      const z = p[p.length - 1]
      if (a && z && z.t > a.t) v = (z.y - a.y) / (z.t - a.t)
    }
    const t = c.t || 0
    if (t > c.h * CLOSE_SHARE || (t > 0 && v > FLICK_SPEED)) {
      g0TopRef.current = c.top
      triggerClose()
      return
    }
    if (expanded) {
      settle(!(!c.grab ? false : c.dy > 60 || v > FLICK_SPEED))
      return
    }
    if (c.tall && c.dy < 0) {
      settle(c.dy < -30 || v < -FLICK_SPEED)
      return
    }
    settle(false)
  }

  const eligible = (target: EventTarget | null) =>
    !closingRef.current && !(target instanceof Element && target.closest('input,textarea,select'))

  return (
    <div
      ref={scrimRef}
      className={cx('scrim', tall && 'tall')}
      onMouseDown={(event) => {
        if (event.target === scrimRef.current) {
          if (sheetRef.current) g0TopRef.current = sheetRef.current.getBoundingClientRect().top
          triggerClose()
        }
      }}
    >
      <div
        ref={sheetRef}
        className={cx('sheet', className)}
        role="dialog"
        aria-modal="true"
        aria-label={title}
        data-testid={testId}
        onPointerDown={(event) => {
          if (!event.isPrimary || event.button !== 0 || !eligible(event.target)) return
          const onGrab = Boolean(event.target instanceof Element && event.target.closest('.grab'))
          if (event.pointerType === 'touch' && !onGrab && overflows()) return
          begin(event.clientX, event.clientY, event.pointerId, onGrab)
          if (onGrab && grabRef.current) {
            event.preventDefault()
            try {
              grabRef.current.setPointerCapture(event.pointerId)
            } catch {
              // ignore
            }
          }
        }}
        onPointerMove={(event) => {
          if (dragRef.current && dragRef.current.id === event.pointerId) {
            if (move(event.clientX, event.clientY)) event.preventDefault()
          }
        }}
        onPointerUp={(event) => {
          if (dragRef.current && dragRef.current.id === event.pointerId) end()
        }}
        onPointerCancel={(event) => {
          if (dragRef.current && dragRef.current.id === event.pointerId) end()
        }}
        onDragStart={(event) => event.preventDefault()}
        onClickCapture={(event) => {
          if (swallowRef.current) {
            event.preventDefault()
            event.stopPropagation()
            return
          }
          if (event.target instanceof Element && event.target.closest('.grab')) {
            if (expanded || overflows()) {
              if (!expanded && sheetRef.current) {
                restHRef.current = sheetRef.current.getBoundingClientRect().height
              }
              anim(false)
              setH(restHRef.current)
              void sheetRef.current?.offsetHeight
              settle(!expanded)
            } else if (event.detail === 0 && sheetRef.current) {
              g0TopRef.current = sheetRef.current.getBoundingClientRect().top
              triggerClose()
            }
          }
        }}
      >
        <button
          ref={grabRef}
          className="grab"
          type="button"
          aria-label="Geser ke bawah untuk menutup"
          aria-expanded={expanded}
        >
          <i />
        </button>
        <div
          ref={bodyRef}
          className="sheet-body"
          onScroll={syncTouchAction}
          onTouchStart={(event) => {
            if (event.touches.length !== 1 || !overflows() || !eligible(event.target)) return
            const touch = event.touches[0]
            if (touch) begin(touch.clientX, touch.clientY, null, false)
          }}
          onTouchMove={(event) => {
            const g = dragRef.current
            if (!g || g.id !== null) return
            const touch = event.touches[0]
            if (!touch) return
            if (!g.on && g.can && touch.clientY > g.y && event.cancelable) event.preventDefault()
            if (move(touch.clientX, touch.clientY) && event.cancelable) event.preventDefault()
          }}
          onTouchEnd={() => {
            if (dragRef.current && dragRef.current.id === null) end()
          }}
          onTouchCancel={() => {
            if (dragRef.current && dragRef.current.id === null) end()
          }}
        >
          <h2>{title}</h2>
          {children}
          {actions ? <div className="acts">{actions}</div> : null}
        </div>
      </div>
    </div>
  )
}
