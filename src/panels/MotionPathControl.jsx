import { memo } from 'react'
import { useStore } from '../store.js'
import { MOTION_PATH_AFTER, MOTION_PATH_BEFORE } from '../three/motionPath.js'

// The Motion path toggle, and how many frames it outlines. Shown wherever something is keyed in Animate.
function MotionPathControl() {
  const on = useStore((s) => s.motionPath)
  const count = useStore((s) => s.motionPathCount)
  const gap = useStore((s) => s.motionPathGap)
  const opacity = useStore((s) => s.motionPathOpacity)
  const st = useStore.getState
  return (
    <div className="motion-path">
      <label
        className="toggle-row"
        title="Outline where the character or object is on the frames before and after the current one. Only a guide: it is hidden while playing and never appears in exports."
      >
        <input type="checkbox" checked={!!on} onChange={(e) => st().setMotionPath(e.target.checked)} />
        Motion path
        {on && (
          <span className="motion-path-key">
            <span style={{ '--swatch': MOTION_PATH_BEFORE }}>Before</span>
            <span style={{ '--swatch': MOTION_PATH_AFTER }}>After</span>
          </span>
        )}
      </label>
      {on && (
        <>
          <label className="slider-row" title="How many outlines to show on each side of the current frame">
            <span className="slider-label">Outlines each side</span>
            <input type="range" min={1} max={5} step={1} value={count} onChange={(e) => st().setMotionPathCount(e.target.value)} />
            <output className="slider-value">{count}</output>
          </label>
          <label className="slider-row" title="How many frames apart the outlines are. Raise it for slow movement, where neighbouring frames look almost the same">
            <span className="slider-label">Frames apart</span>
            <input type="range" min={1} max={12} step={1} value={gap} onChange={(e) => st().setMotionPathGap(e.target.value)} />
            <output className="slider-value">{gap}f</output>
          </label>
          <label className="slider-row" title="How strongly the outlines show. Lower it if they are too bright">
            <span className="slider-label">Visibility</span>
            <input
              type="range" min={5} max={100} step={5} value={Math.round(opacity * 100)}
              onChange={(e) => st().setMotionPathOpacity(Number(e.target.value) / 100)}
            />
            <output className="slider-value">{Math.round(opacity * 100)}%</output>
          </label>
        </>
      )}
    </div>
  )
}

export default memo(MotionPathControl)
