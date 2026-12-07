import { useEffect, useLayoutEffect, useRef, useState } from 'react'

// Building blocks for the title bar's menus, so every menu looks and behaves the same way:
//   MenuItem   a row with an optional tick (checked), a label and a right-aligned shortcut hint
//   SubMenu    a row that opens a fly-out menu to the side (hover, click, → / Enter); ← or Esc closes it
//   MenuSep / MenuLabel   a divider and a small heading
//   ContextItems   renders the item lists the right-click menus use (three/contextMenu.js), flyouts included
// Shortcut hints are written 'Ctrl+S' style; on a Mac they show as ⌘ / ⇧ / ⌥.

const isMac = typeof navigator !== 'undefined' && /Mac/i.test(navigator.platform || '')

export function shortcutText(hint) {
  if (!hint) return ''
  if (!isMac) return hint
  return hint.replace(/Ctrl\+/g, '⌘').replace(/Shift\+/g, '⇧').replace(/Alt\+/g, '⌥')
}

// The ARIA form of a hint ("Ctrl+Shift+S" → "Control+Shift+S"), for screen readers.
function ariaShortcut(hint) {
  if (!hint || / /.test(hint)) return undefined
  return hint.replace(/Ctrl\+/g, isMac ? 'Meta+' : 'Control+').replace(/Esc$/, 'Escape')
}

export function MenuItem({ label, hint, onClick, disabled, checked, radio, title, danger, className = '' }) {
  const role = checked === undefined ? 'menuitem' : radio ? 'menuitemradio' : 'menuitemcheckbox'
  return (
    <button
      type="button"
      role={role}
      aria-checked={checked === undefined ? undefined : !!checked}
      aria-keyshortcuts={ariaShortcut(hint)}
      className={'mi' + (danger ? ' mi-danger' : '') + (className ? ' ' + className : '')}
      onClick={onClick}
      disabled={disabled}
      title={title}
    >
      <span className="mi-check" aria-hidden="true">
        {checked ? (radio ? '•' : '✓') : ''}
      </span>
      <span className="mi-label">{label}</span>
      {hint && (
        <span className="mi-hint" aria-hidden="true">
          {shortcutText(hint)}
        </span>
      )}
    </button>
  )
}

export function MenuSep() {
  return <div className="titlebar-dropdown-sep" role="separator" />
}

export function MenuLabel({ children }) {
  return <div className="titlebar-dropdown-label">{children}</div>
}

// scroll: a long plain list (recent files, clips) that may need to scroll. Leave it off for a fly-out holding fly-outs
// of its own, or they'd be clipped inside it.
export function SubMenu({ label, disabled, title, children, wide = false, scroll = false }) {
  const [open, setOpen] = useState(false)
  const [flip, setFlip] = useState({ left: false, shiftUp: 0 })
  const wrapRef = useRef(null)
  const triggerRef = useRef(null)
  const flyoutRef = useRef(null)
  const timer = useRef(null)

  useEffect(() => () => clearTimeout(timer.current), [])
  useEffect(() => {
    if (disabled) setOpen(false)
  }, [disabled])

  // Keep the fly-out on screen: open to the left if there's no room on the right, and lift it if it would run off
  // the bottom.
  useLayoutEffect(() => {
    if (!open || !flyoutRef.current || !wrapRef.current) return
    const trigger = wrapRef.current.getBoundingClientRect()
    const box = flyoutRef.current.getBoundingClientRect()
    const left = trigger.right + box.width > window.innerWidth - 4
    const shiftUp = Math.max(0, trigger.top + box.height - (window.innerHeight - 8))
    setFlip((f) => (f.left === left && f.shiftUp === shiftUp ? f : { left, shiftUp }))
  }, [open])

  const firstItem = () => flyoutRef.current?.querySelector(':scope > [role^="menuitem"]:not(:disabled), :scope > .mi-sub > [role^="menuitem"]:not(:disabled)')

  function show(focusFirst) {
    clearTimeout(timer.current)
    if (disabled) return
    setOpen(true)
    if (focusFirst) requestAnimationFrame(() => firstItem()?.focus())
  }

  function onKeyDown(e) {
    if (e.target === triggerRef.current) {
      if (e.key === 'ArrowRight' && !disabled) {
        e.preventDefault()
        e.stopPropagation()
        show(true)
      }
      return
    }
    // Inside this fly-out (a nested one handles its own keys first and stops them).
    if (open && (e.key === 'ArrowLeft' || e.key === 'Escape')) {
      e.preventDefault()
      e.stopPropagation()
      setOpen(false)
      triggerRef.current?.focus()
    }
  }

  return (
    <div
      ref={wrapRef}
      className="mi-sub"
      onMouseEnter={() => show(false)}
      onMouseLeave={() => {
        clearTimeout(timer.current)
        timer.current = setTimeout(() => setOpen(false), 160)
      }}
      onKeyDown={onKeyDown}
    >
      <button
        ref={triggerRef}
        type="button"
        role="menuitem"
        aria-haspopup="menu"
        aria-expanded={open}
        className={'mi' + (open ? ' mi-open' : '')}
        disabled={disabled}
        title={title}
        // Keyboard activation (Enter / Space) has no mouse position: open and move into the fly-out.
        onClick={(e) => (open && e.detail ? setOpen(false) : show(e.detail === 0))}
      >
        <span className="mi-check" aria-hidden="true" />
        <span className="mi-label">{label}</span>
        <span className="mi-arrow" aria-hidden="true">
          ▸
        </span>
      </button>
      {open && (
        <div
          ref={flyoutRef}
          role="menu"
          aria-label={typeof label === 'string' ? label : undefined}
          className={'titlebar-dropdown mi-flyout' + (flip.left ? ' mi-flyout-left' : '') + (wide ? ' mi-flyout-wide' : '') + (scroll ? ' mi-flyout-scroll' : '')}
          style={flip.shiftUp ? { top: -5 - flip.shiftUp } : undefined}
        >
          {children}
        </div>
      )}
    </div>
  )
}

// Separators only between groups: none at the start or end, never two in a row.
function tidySeparators(items) {
  const out = []
  for (const it of items) {
    if (it.separator && (!out.length || out[out.length - 1].separator)) continue
    out.push(it)
  }
  while (out.length && out[out.length - 1].separator) out.pop()
  return out
}

export function ContextItems({ items, onRun }) {
  return tidySeparators(items).map((it, i) => {
    if (it.separator) return <MenuSep key={`sep${i}`} />
    if (it.header) return <MenuLabel key={`h${i}`}>{it.header}</MenuLabel>
    if (it.children) {
      return (
        <SubMenu key={`s${i}${it.label}`} label={it.label} disabled={it.disabled}>
          <ContextItems items={it.children} onRun={onRun} />
        </SubMenu>
      )
    }
    return (
      <MenuItem
        key={it.id || i}
        label={it.label}
        hint={it.shortcut}
        title={it.hint}
        checked={it.checked === undefined ? undefined : !!it.checked}
        disabled={it.disabled}
        danger={it.danger}
        onClick={() => onRun(it.id)}
      />
    )
  })
}
