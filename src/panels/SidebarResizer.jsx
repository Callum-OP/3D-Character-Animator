import { useEffect, useSyncExternalStore } from 'react'
import { layoutStore, onPanelLayoutsReset } from './useFloatingPanel.js'

// The side panel's width: drag its left edge, or focus the edge (Tab) and use ← / → (Shift for bigger steps,
// Enter to reset). Like the floating panels, a new width lasts for the session; 📌 (in the panel's header) saves it
// for next time and ⟲ returns to the default, which itself grows with Settings > Accessibility's text and control
// sizes. The edge and the header buttons share one width, kept here.

const KEY = 'sidebar'
export const SIDEBAR_MIN = 240

export function clampSidebarWidth(w, vw = typeof window !== 'undefined' ? window.innerWidth : 1600) {
  const max = Math.max(SIDEBAR_MIN, Math.min(760, Math.round(vw * 0.6)))
  return Math.round(Math.min(max, Math.max(SIDEBAR_MIN, Number(w) || SIDEBAR_MIN)))
}

let state = null // { width: number | null, remembered: boolean }, read lazily so tests start clean
const subscribers = new Set()

function current() {
  if (!state) {
    const w = layoutStore.session(KEY)?.width || layoutStore.saved(KEY)?.width
    state = { width: w ? clampSidebarWidth(w) : null, remembered: !!layoutStore.saved(KEY) }
    applyWidth(state.width)
  }
  return state
}

function update(patch) {
  state = { ...current(), ...patch }
  applyWidth(state.width)
  for (const fn of subscribers) fn()
}

function applyWidth(width) {
  if (typeof document === 'undefined') return
  const root = document.documentElement
  if (width) root.style.setProperty('--ui-sidebar-w', `${width}px`)
  else root.style.removeProperty('--ui-sidebar-w')
}

function subscribe(fn) {
  subscribers.add(fn)
  return () => subscribers.delete(fn)
}

export function setSidebarWidth(w) {
  const width = w ? clampSidebarWidth(w) : null
  layoutStore.setSession(KEY, width ? { width } : null)
  if (current().remembered) layoutStore.save(KEY, width ? { width } : null)
  update({ width })
}

export function toggleRememberSidebarWidth() {
  const s = current()
  const remembered = !s.remembered
  const width = s.width || sidebarElementWidth()
  layoutStore.save(KEY, remembered && width ? { width } : null)
  update({ remembered })
}

export function resetSidebarWidth() {
  layoutStore.setSession(KEY, null)
  layoutStore.save(KEY, null)
  update({ width: null, remembered: false })
}

function sidebarElementWidth() {
  return Math.round(document.querySelector('.sidebar')?.getBoundingClientRect().width || 0) || null
}

export function useSidebarWidth() {
  return useSyncExternalStore(subscribe, current, current)
}

// The drag strip on the panel's left edge. Lives in a zero-width strip between the viewport and the panel, so it
// doesn't scroll away with the panel's contents.
export default function SidebarResizer() {
  const { width } = useSidebarWidth()

  useEffect(() => onPanelLayoutsReset(() => update({ width: null, remembered: false })), [])
  // Keep a dragged width sensible when the window shrinks.
  useEffect(() => {
    if (!width) return undefined
    const onResize = () => {
      const next = clampSidebarWidth(width)
      if (next !== width) setSidebarWidth(next)
    }
    window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
  }, [width])

  const currentWidth = () => sidebarElementWidth() || width || 320

  function onPointerDown(e) {
    if (e.button !== 0) return
    e.preventDefault()
    const startX = e.clientX
    const startW = currentWidth()
    const move = (ev) => setSidebarWidth(startW + (startX - ev.clientX))
    const up = () => {
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', up)
      document.body.classList.remove('floating-panel-dragging')
    }
    document.body.classList.add('floating-panel-dragging')
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up)
  }

  function onKeyDown(e) {
    const step = e.shiftKey ? 64 : 16
    const w = currentWidth()
    if (e.key === 'ArrowLeft') setSidebarWidth(w + step)
    else if (e.key === 'ArrowRight') setSidebarWidth(w - step)
    else if (e.key === 'Enter' || e.key === 'Home') resetSidebarWidth()
    else return
    e.preventDefault()
  }

  return (
    <div className="sidebar-edge">
      <div
        className="sidebar-resizer"
        role="separator"
        aria-orientation="vertical"
        aria-label="Side panel width: drag, or use the left and right arrow keys. Enter resets it."
        aria-valuemin={SIDEBAR_MIN}
        aria-valuenow={width || undefined}
        tabIndex={0}
        title="Drag to resize the panel (double-click to reset)"
        onPointerDown={onPointerDown}
        onDoubleClick={resetSidebarWidth}
        onKeyDown={onKeyDown}
      />
    </div>
  )
}

// 📌 / ⟲ for the panel's width, shown in the panel's header.
export function SidebarLayoutButtons() {
  const { width, remembered } = useSidebarWidth()
  return (
    <>
      <button
        type="button"
        className={'icon-btn' + (remembered ? ' active' : '')}
        title={
          remembered
            ? 'This panel width is saved for next time. Click to stop saving it.'
            : 'Save this panel width for next time (drag the panel’s left edge to resize it)'
        }
        aria-label="Remember side panel width"
        aria-pressed={remembered}
        onClick={toggleRememberSidebarWidth}
      >
        📌
      </button>
      <button
        type="button"
        className="icon-btn"
        title={width ? 'Back to the usual panel width' : 'The panel is at its usual width (drag its left edge to resize it)'}
        aria-label="Reset side panel width"
        disabled={!width}
        onClick={resetSidebarWidth}
      >
        ⟲
      </button>
    </>
  )
}
