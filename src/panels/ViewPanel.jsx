import { useEffect, useState } from 'react'
import { confirmDialog } from '../dialogs.js'
import { useStore } from '../store.js'
import QualitySection from './QualitySection.jsx'
import { getQualityPreset } from '../three/qualityPresets.js'
import { hasUndoHistory, clearUndoHistory } from '../three/undoHistory.js'

// Side-panel section: viewport display toggles (grid, ground, background,
// stats). Background defaults to transparent because rendered output is meant for
// dropping into 2D art.
export default function ViewPanel() {
  const showGrid = useStore((s) => s.showGrid)
  const showGround = useStore((s) => s.showGround)
  const solidBackground = useStore((s) => s.solidBackground)
  const backgroundColor = useStore((s) => s.backgroundColor)
  const showStats = useStore((s) => s.showStats)
  const showTimelineBar = useStore((s) => s.showTimelineBar)
  const setShowTimelineBar = useStore((s) => s.setShowTimelineBar)
  const dofEnabled = useStore((s) => s.dofEnabled)
  const blurEnabled = useStore((s) => s.blurEnabled)
  const setDofEnabled = useStore((s) => s.setDofEnabled)
  const setBlurEnabled = useStore((s) => s.setBlurEnabled)
  const performanceMode = useStore((s) => s.performanceMode)
  const performanceBackgroundObjects = useStore((s) => s.performanceBackgroundObjects)
  const performanceLowPoly = useStore((s) => s.performanceLowPoly)
  const performanceResolution = useStore((s) => s.performanceResolution)
  const performanceEffects = useStore((s) => s.performanceEffects)
  const autoDecimate = useStore((s) => s.autoDecimate)
  const importTextureLimit = useStore((s) => s.importTextureLimit)
  const edgeSmoothing = useStore((s) => s.edgeSmoothing)
  const setEdgeSmoothing = useStore((s) => s.setEdgeSmoothing)
  const setImportTextureLimit = useStore((s) => s.setImportTextureLimit)
  const undoLimit = useStore((s) => s.undoLimit)
  const setShowGrid = useStore((s) => s.setShowGrid)
  const setShowGround = useStore((s) => s.setShowGround)
  const setSolidBackground = useStore((s) => s.setSolidBackground)
  const setBackgroundColor = useStore((s) => s.setBackgroundColor)
  const setShowStats = useStore((s) => s.setShowStats)
  const setPerformanceMode = useStore((s) => s.setPerformanceMode)
  const setPerformanceBackgroundObjects = useStore((s) => s.setPerformanceBackgroundObjects)
  const setPerformanceLowPoly = useStore((s) => s.setPerformanceLowPoly)
  const setPerformanceResolution = useStore((s) => s.setPerformanceResolution)
  const setPerformanceEffects = useStore((s) => s.setPerformanceEffects)
  const setAutoDecimate = useStore((s) => s.setAutoDecimate)
  const setUndoLimit = useStore((s) => s.setUndoLimit)
  const cameraIgnoresUndo = useStore((s) => s.cameraIgnoresUndo)
  const setCameraIgnoresUndo = useStore((s) => s.setCameraIgnoresUndo)
  const transformOuterRing = useStore((s) => s.transformOuterRing)
  const setTransformOuterRing = useStore((s) => s.setTransformOuterRing)

  // History recorded under the old setting still holds (or lacks) camera steps, and
  // replaying those against the new setting is what made undo misbehave — so a change
  // starts a clean history. Nothing to lose when there's no history yet: no prompt then.
  function onToggleCameraIgnoresUndo(next) {
    if (
      hasUndoHistory() &&
      !confirmDialog(
        'Changing this clears your undo and redo history, so steps recorded under the old setting can\'t cause problems. Continue?',
      )
    ) {
      return
    }
    setCameraIgnoresUndo(next)
    clearUndoHistory()
  }

  return (
    <div className="panel">
      <h2>Scene</h2>
      <p className="panel-hint">
        The background is see-through by default, so saved images layer cleanly
        into 2D art.
      </p>

      <label className="toggle-row" title="Choose what the grey outer ring does in the combined Transform widget">
        <span>Transform outer circle</span>
        <select className="select select-sm" value={transformOuterRing} onChange={(e) => setTransformOuterRing(e.target.value)}>
          <option value="resize">Resize</option>
          <option value="rotate">Rotate</option>
        </select>
      </label>
      <p className="panel-hint">The Resize tool always uses the outer circle to resize. Transform keeps rotation for bones and other selections that cannot be resized.</p>

      <label className="toggle-row">
        <input type="checkbox" checked={showGrid} onChange={(e) => setShowGrid(e.target.checked)} />
        Show floor grid
      </label>

      <label className="toggle-row" title="A solid floor under the character (it's also what a ragdoll falls onto)">
        <input
          type="checkbox"
          checked={showGround}
          onChange={(e) => setShowGround(e.target.checked)}
        />
        Show ground
      </label>

      <div className="radio-hint" style={{ margin: '2px 0 6px' }}>
        Shadows (on/off, style, softness, darkness, colour and quality) are all in the Shadows section of the Look panel.
      </div>

      <label className="toggle-row">
        <input
          type="checkbox"
          checked={solidBackground}
          onChange={(e) => setSolidBackground(e.target.checked)}
        />
        Solid background colour
      </label>

      {solidBackground && (
        <label className="toggle-row">
          <input
            type="color"
            value={backgroundColor}
            onChange={(e) => setBackgroundColor(e.target.value)}
          />
          Background colour
        </label>
      )}

      <label
        className="toggle-row"
        title="Blur things nearer or further than the focus distance, like a shallow camera lens"
      >
        <input type="checkbox" checked={dofEnabled} onChange={(e) => setDofEnabled(e.target.checked)} />
        Depth of field
      </label>

      <label className="toggle-row" title="Soften the whole view with a flat blur">
        <input type="checkbox" checked={blurEnabled} onChange={(e) => setBlurEnabled(e.target.checked)} />
        Blur
      </label>
      {(dofEnabled || blurEnabled) && (
        <p className="panel-hint">
          Camera effects apply to the whole view. Fine-tune focus distance, aperture and blur
          strength in Scene ▸ Cameras.
        </p>
      )}

      <SparkleEffects />

      <QualitySection />

      <label className="toggle-row">
        <input
          type="checkbox"
          checked={showStats}
          onChange={(e) => setShowStats(e.target.checked)}
        />
        Performance readout
      </label>

      <label className="toggle-row">
        <input
          type="checkbox"
          checked={showTimelineBar}
          onChange={(e) => setShowTimelineBar(e.target.checked)}
        />
        Timeline bar under the viewport
      </label>

      <details className="advanced-performance" style={{ marginTop: 10 }}>
        <summary style={{ cursor: 'pointer' }}>Advanced performance</summary>
        <div style={{ marginTop: 6 }}>
      <label
        className="toggle-row"
        title="Slightly lower viewport resolution for a barely noticeable performance improvement"
      >
        <input
          type="checkbox"
          checked={performanceMode}
          onChange={(e) => setPerformanceMode(e.target.checked)}
        />
        Performance mode
      </label>
      <p className="panel-hint">
        Enable extra performance controls for heavy scenes. These affect the viewport only.
      </p>

      {performanceMode && (
        <div style={{ paddingLeft: 22 }}>
          <label
            className="toggle-row"
            title="Lower the entire viewport resolution for a stronger performance boost"
          >
            <input
              type="checkbox"
              checked={performanceLowPoly}
              onChange={(e) => setPerformanceLowPoly(e.target.checked)}
            />
            Lower viewport resolution
          </label>

          {performanceLowPoly && (
            <label className="toggle-row" style={{ paddingLeft: 22 }} title="Choose the viewport render resolution">
              <span>Resolution</span>
              <select
                className="select select-sm"
                value={performanceResolution}
                onChange={(e) => setPerformanceResolution(Number(e.target.value))}
              >
                <option value={0.5}>50%</option>
                <option value={0.67}>67%</option>
                <option value={0.75}>75%</option>
                <option value={0.85}>85%</option>
              </select>
            </label>
          )}

          <label
            className="toggle-row"
            title="Hide distant props and background meshes; character models stay visible"
          >
            <input
              type="checkbox"
              checked={performanceBackgroundObjects}
              onChange={(e) => setPerformanceBackgroundObjects(e.target.checked)}
            />
            Simplify distant meshes (characters unaffected)
          </label>

          <label
            className="toggle-row"
            title="Disable real shadows and outline rendering in the viewport"
          >
            <input
              type="checkbox"
              checked={performanceEffects}
              onChange={(e) => setPerformanceEffects(e.target.checked)}
            />
            Reduce expensive effects
          </label>
        </div>
      )}

      <label className="toggle-row" title="Reduce very dense static meshes during import. Animated meshes and morph-target meshes are preserved.">
        <input
          type="checkbox"
          checked={autoDecimate}
          onChange={(e) => setAutoDecimate(e.target.checked)}
        />
        Optimize heavy meshes on import
      </label>
      <p className="panel-hint">
        Static meshes are reduced in stages at 150k, 500k and 1m vertices. Existing models are not changed.
      </p>

      <label className="toggle-row" title="Smooths jagged edges (MSAA). It multiplies the viewport's memory use, roughly 150 MB on a 1080p window. Takes effect the next time the app starts.">
        <input type="checkbox" checked={edgeSmoothing} onChange={(e) => setEdgeSmoothing(e.target.checked)} />
        Smooth edges (MSAA) — applies on next launch (Low and Very low turn it off)
      </label>

      <label className="toggle-row" title="Textures bigger than this are redrawn smaller when a model is imported. A 4096 px texture takes about 150 MB of memory, 2048 px about a quarter of that.">
        <span>Extra texture limit on import</span>
        <select value={importTextureLimit} onChange={(e) => setImportTextureLimit(e.target.value)} aria-label="Texture size on import">
          <option value={0}>Original (follow Quality)</option>
          <option value={4096}>4096 px</option>
          <option value={2048}>2048 px</option>
          <option value={1024}>1024 px</option>
          <option value={512}>512 px</option>
        </select>
      </label>
      <p className="panel-hint">
        An extra limit on top of the Quality preset: the smaller of the two is used. Original means the preset alone decides. Applies to models imported from now on.
      </p>

        </div>
      </details>

      <label className="toggle-row" title="Maximum undo and redo steps retained for each editing mode">
        <span>Undo history limit</span>
        <input
          type="number"
          min="1"
          max="1000"
          step="1"
          className="undo-limit-input"
          value={undoLimit}
          onChange={(e) => setUndoLimit(e.target.value)}
        />
      </label>

      <label className="toggle-row" title="Keep the camera out of undo and redo">
        <input
          type="checkbox"
          checked={cameraIgnoresUndo}
          onChange={(e) => onToggleCameraIgnoresUndo(e.target.checked)}
        />
        Camera is not affected by undo / redo
      </label>
      <p className="panel-hint">
        Orbiting, zooming and framing the view, placed cameras (adding, deleting, moving, aiming)
        and camera keyframes are left out of undo history, so Ctrl+Z only steps back through your
        other edits and never moves a camera. Changing this clears the undo/redo history, so steps
        recorded under the old setting can't interfere.
      </p>

      <BlenderSettings />
    </div>
  )
}
// Glow and Shiny floor: two simple switches, each with one "how much" slider.
function SparkleEffects() {
  const bloomEnabled = useStore((s) => s.bloomEnabled)
  const bloomStrength = useStore((s) => s.bloomStrength)
  const shinyFloor = useStore((s) => s.shinyFloor)
  const shinyFloorStrength = useStore((s) => s.shinyFloorStrength)
  const setBloomEnabled = useStore((s) => s.setBloomEnabled)
  const setBloomStrength = useStore((s) => s.setBloomStrength)
  const setShinyFloor = useStore((s) => s.setShinyFloor)
  const setShinyFloorStrength = useStore((s) => s.setShinyFloorStrength)
  const qualityPreset = useStore((s) => s.qualityPreset)
  const performanceMode = useStore((s) => s.performanceMode)
  const performanceEffects = useStore((s) => s.performanceEffects)
  const blockedBy = getQualityPreset(qualityPreset).effects === false
    ? `the ${getQualityPreset(qualityPreset).label} quality setting`
    : performanceMode && performanceEffects
      ? '"Reduce expensive effects"'
      : null

  return (
    <div className="sparkle-effects">
      <label className="toggle-row" title="Glowing parts (Glow material, glow regions, lights made from parts) shine with a soft halo. Only works while something glows, so it costs nothing otherwise.">
        <input type="checkbox" checked={bloomEnabled} onChange={(e) => setBloomEnabled(e.target.checked)} />
        Glow
      </label>
      {bloomEnabled && (
        <label className="slider-row" style={{ paddingLeft: 22 }}>
          <span className="slider-label">Glow size</span>
          <input
            type="range"
            min={0.1}
            max={2}
            step={0.05}
            value={bloomStrength}
            aria-label="Glow size"
            onChange={(e) => setBloomStrength(Number(e.target.value))}
          />
          <span className="slider-value">{Math.round(bloomStrength * 100)}%</span>
        </label>
      )}

      <label className="toggle-row" title="The floor reflects your characters and props, like a polished stage. Draws the scene twice, so it is a little slower.">
        <input type="checkbox" checked={shinyFloor} onChange={(e) => setShinyFloor(e.target.checked)} />
        Shiny floor
      </label>
      {shinyFloor && (
        <label className="slider-row" style={{ paddingLeft: 22 }}>
          <span className="slider-label">Shine</span>
          <input
            type="range"
            min={0.05}
            max={1}
            step={0.05}
            value={shinyFloorStrength}
            aria-label="Floor shine"
            onChange={(e) => setShinyFloorStrength(Number(e.target.value))}
          />
          <span className="slider-value">{Math.round(shinyFloorStrength * 100)}%</span>
        </label>
      )}
      {blockedBy && (bloomEnabled || shinyFloor) && (
        <p className="panel-hint">Glow and Shiny floor are switched off by {blockedBy}.</p>
      )}
    </div>
  )
}

// Desktop app only: where Blender is, for opening .blend files. The app runs the user's
// own Blender in the background to convert the file; nothing is bundled.
export function BlenderSettings() {
  const bridge = typeof window !== 'undefined' && window.animare && window.animare.blender
  const [status, setStatus] = useState(null)
  const [error, setError] = useState('')

  useEffect(() => {
    if (!bridge) return undefined
    let alive = true
    bridge.status().then((s) => alive && setStatus(s)).catch(() => {})
    return () => {
      alive = false
    }
  }, [bridge])

  if (!bridge) return null

  async function choose() {
    setError('')
    const next = await bridge.choose()
    if (next && next.error) setError(next.error)
    setStatus(next)
  }
  async function reset() {
    setError('')
    setStatus(await bridge.clear())
  }

  let summary = 'Checking…'
  if (status) {
    if (status.available) summary = `Found Blender ${status.version}`
    else if (status.tooOld) summary = `Blender ${status.version} is too old (2.80 or newer needed)`
    else if (status.path) summary = status.problem || 'Blender was found but could not be started'
    else summary = 'Blender not found'
  }

  return (
    <div className="blender-settings" style={{ marginTop: 12 }}>
      <div className="panel-subhead">Open .blend files</div>
      <p className="panel-hint">
        .blend files are converted by your own copy of Blender, run in the background (free from
        blender.org). {summary}
        {status && status.path ? ` — ${status.path}` : ''}
      </p>
      <div className="kf-actions">
        <button className="btn secondary" onClick={choose}>
          Choose Blender…
        </button>
        {status && status.source === 'chosen' && (
          <button className="btn secondary" onClick={reset} title="Go back to finding Blender automatically">
            Auto-detect
          </button>
        )}
      </div>
      {error && <p className="panel-hint" role="alert">{error}</p>}
    </div>
  )
}
