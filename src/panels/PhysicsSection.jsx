import { useState, useSyncExternalStore } from 'react'
import { useStore } from '../store.js'
import { EXPLODE_LIMITS, PUSH_DIRECTIONS, explodeItem, ragdollObjects } from '../three/physicsTools.js'

// The last settings used, kept while the panel comes and goes.
const last = { push: 0.5, direction: 'right', pieces: 20, strength: 5, effects: true }

function useSetting(key) {
  const [value, setValue] = useState(last[key])
  return [value, (v) => { last[key] = v; setValue(v) }]
}

// What the last ragdoll / explosion said, and about which item. Kept outside the panel: adding the pieces to the scene
// rebuilds it.
let said = { tool: null, id: null, text: '' }
const listeners = new Set()
function say(tool, id, text) {
  said = { tool, id, text }
  listeners.forEach((fn) => fn())
}
function useSaid(tool, id) {
  const now = useSyncExternalStore((fn) => { listeners.add(fn); return () => listeners.delete(fn) }, () => said)
  return now.tool === tool && now.id === id ? now.text : ''
}

function Slider({ label, value, min, max, step, onChange, format, title }) {
  return (
    <label className="slider-row" title={title}>
      <span className="slider-label">{label}</span>
      <input type="range" min={min} max={max} step={step} value={value} aria-label={label} onChange={(e) => onChange(Number(e.target.value))} />
      <span className="slider-value">{format(value)}</span>
    </label>
  )
}

// Ragdoll for objects: knock the selected one(s) over from where they stand at the playhead.
export function ObjectRagdoll({ id }) {
  const selected = useStore((s) => s.selectedObjectIds)
  const [push, setPush] = useSetting('push')
  const [direction, setDirection] = useSetting('direction')
  const message = useSaid('ragdoll', id)
  const ids = selected.includes(id) ? selected : [id]
  return (
    <div className="physics-section">
      <div className="movement-heading">Ragdoll</div>
      <Slider label="Push" title="How hard it is knocked. At 0% it is only dropped" value={push} min={0} max={1} step={0.05} onChange={setPush} format={(v) => `${Math.round(v * 100)}%`} />
      <label className="slider-row physics-direction">
        <span className="slider-label">Falls</span>
        <select className="select" aria-label="Fall direction" value={direction} disabled={!push} onChange={(e) => setDirection(e.target.value)}>
          {PUSH_DIRECTIONS.map((d) => <option key={d.id} value={d.id}>{d.label}</option>)}
        </select>
      </label>
      <button
        className="btn secondary"
        title="Let it fall over at the playhead, bumping into the ground and everything around it. The fall is saved as movement keys"
        onClick={() => say('ragdoll', id, ragdollObjects(ids, { push, direction }).message)}
      >
        🤸 Ragdoll{ids.length > 1 ? ` (${ids.length})` : ''}
      </button>
      {message && <div className="pose-msg" role="status">{message}</div>}
    </div>
  )
}

// Explosion for a character or an object. It sits right under the ragdoll in both places.
export function ExplodeSection({ id }) {
  const [pieces, setPieces] = useSetting('pieces')
  const [strength, setStrength] = useSetting('strength')
  const [effects, setEffects] = useSetting('effects')
  const message = useSaid('explode', id)
  const [busy, setBusy] = useState(false)

  async function onExplode() {
    setBusy(true)
    say('explode', id, 'Breaking it up…')
    await new Promise((r) => setTimeout(r, 30)) // let the message show: the work holds the window for a moment
    try {
      say('explode', id, (await explodeItem(id, { pieces, strength, effects, seed: 1 + Math.floor(Math.random() * 9000) })).message)
    } catch (err) {
      say('explode', id, `Could not explode it: ${err?.message || err}`)
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="physics-section">
      <div className="movement-heading">Explosion</div>
      <Slider label="Pieces" title="About how many chunks it breaks into" value={pieces} min={EXPLODE_LIMITS.pieces[0]} max={EXPLODE_LIMITS.pieces[1]} step={1} onChange={setPieces} format={String} />
      <Slider label="Strength" title="How hard the chunks are thrown" value={strength} min={EXPLODE_LIMITS.strength[0]} max={EXPLODE_LIMITS.strength[1]} step={0.5} onChange={setStrength} format={String} />
      <label className="toggle-row" title="Adds a Fiery explosion particle effect: a fireball that turns into smoke">
        <input type="checkbox" checked={effects} onChange={(e) => setEffects(e.target.checked)} />
        Explosion effects (fire and smoke)
      </label>
      <button className="btn secondary" disabled={busy || id == null} onClick={onExplode} title="Blow it into chunks at the playhead. They fly, fall and bump into things">
        💥 Explode
      </button>
      {message && <div className="pose-msg" role="status">{message}</div>}
    </div>
  )
}
