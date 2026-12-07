// Shared pieces for panels made movable / resizable with useFloatingPanel.

const EDGES = ['n', 's', 'e', 'w', 'ne', 'nw', 'se', 'sw']

// Invisible grab strips along every side and corner (the bottom-right one shows a small grip).
export function ResizeHandles({ layout }) {
  return EDGES.map((edge) => (
    <div key={edge} className={`rz rz-${edge}`} aria-hidden="true" onPointerDown={(e) => layout.onResizeStart(e, edge)} />
  ))
}

// 📌 remember this position and size for next time · ⟲ put the panel back where it started.
export function PanelLayoutTools({ layout, name = 'panel' }) {
  return (
    <div className="panel-layout-tools">
      <button
        type="button"
        className={'pl-layout-btn' + (layout.remembered ? ' active' : '')}
        title={
          layout.remembered
            ? `This ${name}'s position and size are saved for next time. Click to stop saving them.`
            : `Save this ${name}'s position and size for next time (drag its title to move it, its edges to resize)`
        }
        aria-label={`Remember ${name} position and size`}
        aria-pressed={layout.remembered}
        onClick={layout.toggleRemember}
      >
        📌
      </button>
      {layout.moved && (
        <button
          type="button"
          className="pl-layout-btn"
          title={`Put the ${name} back in its usual place and size`}
          aria-label={`Reset ${name} position and size`}
          onClick={layout.reset}
        >
          ⟲
        </button>
      )}
    </div>
  )
}

// The sized, positioned box for a tool popup (Pose Finder, Tidy Poses, Auto Rigger). Its content scrolls inside; the
// frame itself doesn't, so the resize handles stay on its edges. Centred until it's moved or resized.
export function FloatingFrame({ layout, maxWidth, children }) {
  return (
    <div
      ref={layout.panelRef}
      className={'popup-frame' + (layout.moved ? ' floating-moved' : '')}
      style={layout.moved ? layout.style : { maxWidth }}
      onClick={(e) => e.stopPropagation()}
    >
      {children}
      <ResizeHandles layout={layout} />
    </div>
  )
}
