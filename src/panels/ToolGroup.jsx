import { useId } from 'react'

// One fold-out group of tools in a tab. The contents exist only while it is open: the Animate panel redraws on every
// playback frame, and closed groups should cost nothing.
export default function ToolGroup({ title, hint, open, onToggle, children }) {
  const id = useId()
  return (
    <div className={'tool-group' + (open ? ' open' : '')}>
      <button type="button" className="tool-group-head" aria-expanded={open} aria-controls={open ? id : undefined} aria-label={title} onClick={onToggle}>
        <span className="tool-group-arrow" aria-hidden="true">▸</span>
        <span className="tool-group-text">
          <strong>{title}</strong>
          {hint && <small>{hint}</small>}
        </span>
      </button>
      {open && <div className="tool-group-body" id={id} role="region" aria-label={title}>{children}</div>}
    </div>
  )
}
