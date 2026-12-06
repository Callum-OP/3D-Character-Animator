import { useCallback, useEffect, useRef, useState } from 'react'

// Lets a fixed-position panel be dragged by its header and resized from a corner grip.
//
// The panel starts where its CSS puts it. Once moved or resized it keeps that place and size for the rest of the
// session (closing and reopening it doesn't snap it back). "Remember" also saves it, so it opens there next time
// too; "reset" puts it back to the CSS default and forgets any saved layout.

const MIN_W = 320
const MIN_H = 320
const EDGE = 8 // keep at least this much of the panel inside the window
const sessionRects = new Map()

function readSaved(key) {
  try {
    const raw = localStorage.getItem(key)
    const r = raw ? JSON.parse(raw) : null
    return r && [r.left, r.top, r.width, r.height].every(Number.isFinite) ? r : null
  } catch {
    return null
  }
}

function writeSaved(key, rect) {
  try {
    if (rect) localStorage.setItem(key, JSON.stringify(rect))
    else localStorage.removeItem(key)
  } catch {
    /* storage unavailable: the layout just lasts for the session */
  }
}

// Fit a rect inside the window: never smaller than the minimum, never larger than the window, never off-screen.
export function clampRect(r, vw = window.innerWidth, vh = window.innerHeight) {
  const width = Math.min(Math.max(r.width, MIN_W), Math.max(MIN_W, vw - EDGE * 2))
  const height = Math.min(Math.max(r.height, MIN_H), Math.max(MIN_H, vh - EDGE * 2))
  const left = Math.min(Math.max(r.left, EDGE), Math.max(EDGE, vw - width - EDGE))
  const top = Math.min(Math.max(r.top, EDGE), Math.max(EDGE, vh - height - EDGE))
  return { left: Math.round(left), top: Math.round(top), width: Math.round(width), height: Math.round(height) }
}

export function useFloatingPanel(storageKey) {
  const panelRef = useRef(null)
  const [remembered, setRemembered] = useState(() => !!readSaved(storageKey))
  const [rect, setRectState] = useState(() => {
    const r = sessionRects.get(storageKey) || readSaved(storageKey)
    return r ? clampRect(r) : null
  })
  const rememberedRef = useRef(remembered)
  rememberedRef.current = remembered

  const setRect = useCallback(
    (next) => {
      setRectState(next)
      if (next) sessionRects.set(storageKey, next)
      else sessionRects.delete(storageKey)
    },
    [storageKey],
  )

  // Save once a drag or resize finishes, not on every mouse move.
  const commit = useCallback(
    (next) => {
      if (rememberedRef.current) writeSaved(storageKey, next)
    },
    [storageKey],
  )

  useEffect(() => {
    if (!rect) return undefined
    const onResize = () => setRect(clampRect(rect))
    window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
  }, [rect, setRect])

  const startGesture = useCallback(
    (e, apply) => {
      if (e.button !== 0 || !panelRef.current) return
      e.preventDefault()
      const b = panelRef.current.getBoundingClientRect()
      const start = { x: e.clientX, y: e.clientY, left: b.left, top: b.top, width: b.width, height: b.height }
      let last = null
      const move = (ev) => {
        last = clampRect(apply(start, ev.clientX - start.x, ev.clientY - start.y))
        setRect(last)
      }
      const up = () => {
        window.removeEventListener('pointermove', move)
        window.removeEventListener('pointerup', up)
        document.body.classList.remove('floating-panel-dragging')
        if (last) commit(last)
      }
      document.body.classList.add('floating-panel-dragging')
      window.addEventListener('pointermove', move)
      window.addEventListener('pointerup', up)
    },
    [commit, setRect],
  )

  // Drag from the header's empty space; its own buttons, tabs and fields keep working as normal.
  const onDragStart = useCallback(
    (e) => {
      if (e.target.closest('button, input, select, textarea, a, label')) return
      startGesture(e, (s, dx, dy) => ({ left: s.left + dx, top: s.top + dy, width: s.width, height: s.height }))
    },
    [startGesture],
  )

  const onResizeStart = useCallback(
    (e) => startGesture(e, (s, dx, dy) => ({ left: s.left, top: s.top, width: s.width + dx, height: s.height + dy })),
    [startGesture],
  )

  const toggleRemember = useCallback(() => {
    const next = !rememberedRef.current
    setRemembered(next)
    rememberedRef.current = next
    if (next && panelRef.current) {
      const b = panelRef.current.getBoundingClientRect()
      const r = rect || clampRect({ left: b.left, top: b.top, width: b.width, height: b.height })
      writeSaved(storageKey, r)
    } else writeSaved(storageKey, null)
  }, [rect, storageKey])

  const reset = useCallback(() => {
    setRect(null)
    setRemembered(false)
    rememberedRef.current = false
    writeSaved(storageKey, null)
  }, [setRect, storageKey])

  const style = rect ? { left: rect.left, top: rect.top, width: rect.width, height: rect.height, bottom: 'auto', right: 'auto' } : undefined

  return { panelRef, style, moved: !!rect, remembered, onDragStart, onResizeStart, toggleRemember, reset }
}
