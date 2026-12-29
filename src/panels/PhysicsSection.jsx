import { useEffect, useState, useSyncExternalStore } from 'react'
import { useStore } from '../store.js'
import { EXPLODE_LIMITS, PUSH_DIRECTIONS, explodeItem, putTogether, ragdollObjects, sliceItem } from '../three/physicsTools.js'
import { piecesOf } from '../three/debris.js'
import {
  MAX_SLICES, addReadySlice, clearSlices, getDrawingOn, getSlices, moveSlice, removeSlice, showSlices, sliceShare, startDrawing, stopDrawing, subscribeSlices, worldSlices,
} from '../three/sliceTool.js'

// The last settings used, kept while the panel comes and goes.
const last = { push: 0.5, direction: 'right', pieces: 20, strength: 5, effects: true, after: 'fall', part: 0.35, limp: true }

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

// A character's pieces can bend like a ragdoll. Things without bones have nothing to bend.
function LimpToggle({ id, value, onChange }) {
  const has = useStore((s) => {
    const item = s.sceneObjects.find((o) => o.id === id)
    return !!item?.isCharacter && (id === s.activeCharacterId ? s.modelInfo : s.characters?.[id]?.modelInfo)?.bones?.length > 1
  })
  if (!has) return null
  return (
    <label className="toggle-row" title="Every piece keeps its joints, so arms and legs fold and flop, and hair, tails and soft cloth keep moving. Off: each piece falls as one stiff lump">
      <input type="checkbox" checked={value} onChange={(e) => onChange(e.target.checked)} />
      Limp pieces (ragdoll)
    </label>
  )
}

// Shown while the item is in pieces somewhere on the timeline.
const useInPieces = (id, by) => useStore((s) => piecesOf(s.sceneObjects, id, by).length > 0)
function PutTogether({ id, by, tool, disabled }) {
  if (!useInPieces(id, by)) return null
  return (
    <button
      className="btn secondary" disabled={disabled} title="Remove the pieces and their fall, so it is whole again. Ctrl+Z brings the pieces back"
      onClick={() => { if (putTogether(id, by)) say(tool, id, 'Back in one piece.') }}
    >
      🩹 Put back together
    </button>
  )
}

// Explosion for a character or an object. It sits right under the ragdoll in both places.
export function ExplodeSection({ id }) {
  const [pieces, setPieces] = useSetting('pieces')
  const [strength, setStrength] = useSetting('strength')
  const [effects, setEffects] = useSetting('effects')
  const [limp, setLimp] = useSetting('limp')
  const message = useSaid('explode', id)
  const [busy, setBusy] = useState(false)

  async function onExplode() {
    setBusy(true)
    say('explode', id, 'Breaking it up…')
    await new Promise((r) => setTimeout(r, 30)) // let the message show: the work holds the window for a moment
    try {
      say('explode', id, (await explodeItem(id, { pieces, strength, effects, limp, seed: 1 + Math.floor(Math.random() * 9000) })).message)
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
      <LimpToggle id={id} value={limp} onChange={setLimp} />
      <button className="btn secondary" disabled={busy || id == null} onClick={onExplode} title="Blow it into chunks at the playhead. They fly, fall and bump into things">
        💥 Explode
      </button>
      <PutTogether id={id} by="explode" tool="explode" disabled={busy} />
      {message && <div className="pose-msg" role="status">{message}</div>}
    </div>
  )
}

const AFTER = [
  { id: 'fall', label: 'Fall apart', hint: 'The pieces come loose and drop.' },
  { id: 'explode', label: 'Explode', hint: 'The pieces are blown apart.' },
  { id: 'separate', label: 'Separate objects', hint: 'Nothing moves. Every piece becomes its own object that you can move, animate or drop, in place of the original.' },
]

// Slice a character or an object where the person says: draw lines over it in the view, then choose what happens.
// onSeparate: told before a character's pieces are selected as objects, so that their tools can be open for the message.
export function SliceSection({ id, onSeparate }) {
  const slices = useSyncExternalStore(subscribeSlices, () => getSlices(id))
  const drawing = useSyncExternalStore(subscribeSlices, getDrawingOn) === id
  const [after, setAfter] = useSetting('after')
  const [part, setPart] = useSetting('part')
  const [strength, setStrength] = useSetting('strength')
  const [effects, setEffects] = useSetting('effects')
  const [limp, setLimp] = useSetting('limp')
  const message = useSaid('slice', id)
  const [busy, setBusy] = useState(false)
  const sliced = useInPieces(id, 'slice')
  const full = slices.length >= MAX_SLICES

  // The slices show in the view while these controls are open.
  useEffect(() => {
    showSlices(id)
    return () => { stopDrawing(); showSlices(null) }
  }, [id])

  // Clearing also takes back a slice already made, or its fall would go on playing over every clip.
  function onClear() {
    clearSlices(id)
    say('slice', id, putTogether(id, 'slice') ? 'Slices cleared, and it is back in one piece.' : '')
  }

  async function onSlice() {
    stopDrawing()
    setBusy(true)
    if (after === 'separate') onSeparate?.()
    say('slice', id, 'Slicing…')
    await new Promise((r) => setTimeout(r, 30)) // let the message show
    try {
      const done = await sliceItem(id, worldSlices(id), { mode: after, push: part, strength, effects, limp, seed: 1 + Math.floor(Math.random() * 9000) })
      say('slice', done.ok && after === 'separate' ? done.id : id, done.message) // the original's panel is gone with it
    } catch (err) {
      say('slice', id, `Could not slice it: ${err?.message || err}`)
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="physics-section">
      <div className="movement-heading">Slice</div>
      <button
        className={'btn' + (drawing ? '' : ' secondary')}
        aria-pressed={drawing}
        disabled={id == null || busy || (full && !drawing)}
        title="Drag lines across it in the view, as many as you like. Each line cuts through what it crosses"
        onClick={() => (drawing ? stopDrawing() : startDrawing(id))}
      >
        {drawing ? '✓ Done drawing' : '✏️ Draw slices'}
      </button>
      <div className="kf-actions">
        <button className="btn secondary" disabled={id == null || busy || full} title="Add a flat slice through the middle" onClick={() => addReadySlice(id, 'level')}>+ Level</button>
        <button className="btn secondary" disabled={id == null || busy || full} title="Add a slice from top to bottom through the middle, as you see it now" onClick={() => addReadySlice(id, 'upright')}>+ Upright</button>
      </div>
      {!slices.length && <div className="kf-help">Draw a line across it wherever you want a cut. The outline shows where it will go through.</div>}
      {slices.length > 0 && (
        <div className="slice-list">
          {slices.map((s, i) => (
            <div className="slice-row" key={s.id}>
              <span>{i + 1}. {s.name}</span>
              <input
                type="range" min={0} max={1} step={0.005} value={sliceShare(s)} disabled={busy}
                aria-label={`Move slice ${i + 1}`} title="Move this slice" onChange={(e) => moveSlice(id, s.id, Number(e.target.value))}
              />
              <button className="kf-del" disabled={busy} aria-label={`Remove slice ${i + 1}`} title="Remove this slice" onClick={() => removeSlice(id, s.id)}>×</button>
            </div>
          ))}
          {(slices.length > 1 || sliced) && <button className="btn secondary" disabled={busy} title={sliced ? 'Remove the slices and put it back together' : 'Remove all the slices'} onClick={onClear}>Clear slices</button>}
        </div>
      )}
      <div className="field-label">Then</div>
      <div className="seg" role="group" aria-label="What happens to the pieces">
        {AFTER.map((a) => (
          <button key={a.id} className={'seg-btn' + (after === a.id ? ' active' : '')} aria-pressed={after === a.id} title={a.hint} onClick={() => setAfter(a.id)}>{a.label}</button>
        ))}
      </div>
      <div className="kf-help">{AFTER.find((a) => a.id === after).hint}</div>
      {after === 'fall' && <Slider label="Push" title="How far the pieces slide apart. At 0% they only come loose" value={part} min={0} max={1} step={0.05} onChange={setPart} format={(v) => `${Math.round(v * 100)}%`} />}
      {after === 'explode' && (
        <>
          <Slider label="Strength" title="How hard the pieces are thrown" value={strength} min={EXPLODE_LIMITS.strength[0]} max={EXPLODE_LIMITS.strength[1]} step={0.5} onChange={setStrength} format={String} />
          <label className="toggle-row" title="Adds a Fiery explosion particle effect: a fireball that turns into smoke">
            <input type="checkbox" checked={effects} onChange={(e) => setEffects(e.target.checked)} />
            Explosion effects (fire and smoke)
          </label>
        </>
      )}
      {after !== 'separate' && <LimpToggle id={id} value={limp} onChange={setLimp} />}
      <button className="btn secondary" disabled={busy || id == null || !slices.length} onClick={onSlice} title={slices.length ? 'Slice it at the playhead' : 'Add a slice first'}>
        🔪 Slice
      </button>
      <PutTogether id={id} by="slice" tool="slice" disabled={busy} />
      {message && <div className="pose-msg" role="status">{message}</div>}
    </div>
  )
}
