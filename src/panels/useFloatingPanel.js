import { useCallback, useEffect, useRef, useState } from 'react'

// Lets a panel be moved by dragging its header and resized from any side or corner.
//
// The panel starts where its CSS puts it (the Pose Library at the left, a tool popup centred). Once moved or resized
// it keeps that place and size for the rest of the session: closing and reopening doesn't snap it back. "Remember"
// (📌) also saves it, so it opens there next time; "Reset" (⟲) puts it back to the CSS default and forgets any saved
// layout. Settings > Customise > "Reset panel sizes" does that for every panel at once.

export const MIN_W = 320
export const MIN_H = 260
const EDGE = 8 // keep at least this much space between the panel and the window edge
const PREFIX = 'animare.layout.'
const sessionRects = new Map()
const listeners = new Set()

function readSaved(key) {
  try {
    const raw = localStorage.getItem(PREFIX + key)
    const r = raw ? JSON.parse(raw) : null
    return r && [r.left, r.top, r.width, r.height].every(Number.isFinite) ? r : null
  } catch {
    return null
  }
}

function writeSaved(key, rect) {
  try {
    if (rect) localStorage.setItem(PREFIX + key, JSON.stringify(rect))
    else localStorage.removeItem(PREFIX + key)
  } catch {
    /* storage unavailable: the layout just lasts for the session */
  }
}

// Fit a rect inside the window: never smaller than the minimum, never larger than the window, never off-screen.
export function clampRect(r, vw = window.innerWidth, vh = window.innerHeight, minW = MIN_W, minH = MIN_H) {
  const width = Math.min(Math.max(r.width, minW), Math.max(minW, vw - EDGE * 2))
  const height = Math.min(Math.max(r.height, minH), Math.max(minH, vh - EDGE * 2))
  const left = Math.min(Math.max(r.left, EDGE), Math.max(EDGE, vw - width - EDGE))
  const top = Math.min(Math.max(r.top, EDGE), Math.max(EDGE, vh - height - EDGE))
  return { left: Math.round(left), top: Math.round(top), width: Math.round(width), height: Math.round(height) }
}

// New rect for dragging edge `edge` ('n', 'se', …) by (dx, dy) from `s`. The opposite side stays put.
export function resizeRect(s, edge, dx, dy, minW = MIN_W, minH = MIN_H) {
  let { left, top, width, height } = s
  if (edge.includes('e')) width = s.width + dx
  if (edge.includes('s')) height = s.height + dy
  if (edge.includes('w')) {
    width = Math.max(minW, s.width - dx)
    left = s.left + s.width - width
  }
  if (edge.includes('n')) {
    height = Math.max(minH, s.height - dy)
    top = s.top + s.height - height
  }
  return { left, top, width, height }
}

// Every panel's saved and session layout, so they all open at their default place and size again.
export function resetAllPanelLayouts() {
  sessionRects.clear()
  try {
    for (const k of Object.keys(localStorage)) if (k.startsWith(PREFIX)) localStorage.removeItem(k)
  } catch {
    /* no storage */
  }
  for (const fn of listeners) fn()
}

// For layouts that aren't a floating rect (the side panel's width): run `fn` when every layout is reset.
export function onPanelLayoutsReset(fn) {
  listeners.add(fn)
  return () => listeners.delete(fn)
}

// Session / saved storage shared with those layouts, so "Reset panel sizes" clears them too.
export const layoutStore = {
  session: (key) => sessionRects.get(key) || null,
  setSession: (key, value) => (value ? sessionRects.set(key, value) : sessionRects.delete(key)),
  saved: (key) => {
    try {
      return JSON.parse(localStorage.getItem(PREFIX + key) || 'null')
    } catch {
      return null
    }
  },
  save: (key, value) => {
    try {
      if (value) localStorage.setItem(PREFIX + key, JSON.stringify(value))
      else localStorage.removeItem(PREFIX + key)
    } catch {
      /* no storage */
    }
  },
}

export function hasCustomPanelLayouts() {
  if (sessionRects.size) return true
  try {
    return Object.keys(localStorage).some((k) => k.startsWith(PREFIX))
  } catch {
    return false
  }
}

export function useFloatingPanel(key, { minWidth = MIN_W, minHeight = MIN_H } = {}) {
  const panelRef = useRef(null)
  const [remembered, setRemembered] = useState(() => !!readSaved(key))
  const [rect, setRectState] = useState(() => {
    const r = sessionRects.get(key) || readSaved(key)
    return r ? clampRect(r, undefined, undefined, minWidth, minHeight) : null
  })
  const rememberedRef = useRef(remembered)
  rememberedRef.current = remembered

  const setRect = useCallback(
    (next) => {
      setRectState(next)
      if (next) sessionRects.set(key, next)
      else sessionRects.delete(key)
    },
    [key],
  )

  // "Reset panel sizes" in Settings.
  useEffect(() => {
    const onReset = () => {
      setRectState(null)
      setRemembered(false)
      rememberedRef.current = false
    }
    listeners.add(onReset)
    return () => listeners.delete(onReset)
  }, [])

  // The window got smaller: pull the panel back inside it.
  useEffect(() => {
    if (!rect) return undefined
    const onResize = () => setRect(clampRect(rect, undefined, undefined, minWidth, minHeight))
    window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
  }, [rect, setRect, minWidth, minHeight])

  const startGesture = useCallback(
    (e, apply) => {
      if (e.button !== 0 || !panelRef.current) return
      e.preventDefault()
      e.stopPropagation()
      const b = panelRef.current.getBoundingClientRect()
      const start = { x: e.clientX, y: e.clientY, left: b.left, top: b.top, width: b.width, height: b.height }
      let last = null
      const move = (ev) => {
        last = clampRect(apply(start, ev.clientX - start.x, ev.clientY - start.y), undefined, undefined, minWidth, minHeight)
        setRect(last)
      }
      const up = () => {
        window.removeEventListener('pointermove', move)
        window.removeEventListener('pointerup', up)
        window.removeEventListener('pointercancel', up)
        document.body.classList.remove('floating-panel-dragging')
        if (last && rememberedRef.current) writeSaved(key, last)
        // A drag that ends over a popup's backdrop must not count as a click on it (that closes the popup).
        if (last) {
          const swallow = (ce) => ce.stopPropagation()
          window.addEventListener('click', swallow, { capture: true, once: true })
          setTimeout(() => window.removeEventListener('click', swallow, { capture: true }), 0)
        }
      }
      document.body.classList.add('floating-panel-dragging')
      window.addEventListener('pointermove', move)
      window.addEventListener('pointerup', up)
      window.addEventListener('pointercancel', up)
    },
    [key, setRect, minWidth, minHeight],
  )

  // Drag from the header's empty space; its own buttons, tabs and fields keep working as normal.
  const onDragStart = useCallback(
    (e) => {
      if (e.target.closest('button, input, select, textarea, a, label, [role="tab"]')) return
      startGesture(e, (s, dx, dy) => ({ left: s.left + dx, top: s.top + dy, width: s.width, height: s.height }))
    },
    [startGesture],
  )

  const onResizeStart = useCallback(
    (e, edge = 'se') => startGesture(e, (s, dx, dy) => resizeRect(s, edge, dx, dy, minWidth, minHeight)),
    [startGesture, minWidth, minHeight],
  )

  const toggleRemember = useCallback(() => {
    const next = !rememberedRef.current
    setRemembered(next)
    rememberedRef.current = next
    if (next && panelRef.current) {
      const b = panelRef.current.getBoundingClientRect()
      const r = rect || clampRect({ left: b.left, top: b.top, width: b.width, height: b.height }, undefined, undefined, minWidth, minHeight)
      writeSaved(key, r)
    } else writeSaved(key, null)
  }, [rect, key, minWidth, minHeight])

  const reset = useCallback(() => {
    setRect(null)
    setRemembered(false)
    rememberedRef.current = false
    writeSaved(key, null)
  }, [setRect, key])

  const style = rect
    ? { left: rect.left, top: rect.top, width: rect.width, height: rect.height, right: 'auto', bottom: 'auto' }
    : undefined

  return { panelRef, rect, style, moved: !!rect, remembered, onDragStart, onResizeStart, toggleRemember, reset }
}
