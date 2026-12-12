import { useState, useRef } from 'react'
import { useStore } from '../store.js'
import { FACE_PRESETS } from '../three/faceExpressions.js'
import { applyFaceEntry, describeFaceKeys, saveCurrentFace, faceSnapshot, setGazeLive, commitGaze, readGaze, faceSliders, beginFaceSliders, setFaceSliderLive, endFaceSliders, faceSliderSide, FACE_SLIDER_GROUPS } from '../three/faceActions.js'
import FaceThumb from './FaceThumb.jsx'
import { FxButtons, FxCheck } from './FxCards.jsx'

const QUICK = ['neutral', 'smile', 'laugh', 'sad', 'angry', 'surprised', 'blink', 'wink-l']

// Pose panel: one-click expressions for the active character's face (shape keys or Face Rigger bones), with a
// strength slider, plus the way in to the Face Rigger and the Face tab of the Pose Library.
export default function FaceExpressionSection({ onMessage }) {
  useStore((s) => s.meshVersion) // the Face Rigger bumps this when it adds / removes shape keys
  useStore((s) => s.activeCharacterId)
  const [strength, setStrength] = useState(100)
  const [add, setAdd] = useState(false)
  const target = useStore((s) => s.faceTarget || 'auto')
  const info = describeFaceKeys()
  const both = info.bones && info.face > 0
  const quick = QUICK.map((id) => FACE_PRESETS.find((p) => p.id === id)).filter(Boolean)

  const apply = (preset) => {
    try {
      const r = applyFaceEntry({ name: preset.name, data: { values: preset.values, whole: preset.whole } }, { strength: strength / 100, mode: add ? 'add' : 'replace', target })
      onMessage?.(
        preset.id === 'neutral'
          ? 'Face reset to neutral.'
          : `Applied “${preset.name}”${r.missing.length ? ` (${r.missing.length} shape${r.missing.length === 1 ? '' : 's'} not on this character)` : ''}. Key position in Animate keys it.`,
      )
    } catch (e) {
      onMessage?.(e.message || String(e))
    }
  }

  return (
    <div className="face-expressions">
      <div className={'face-status' + (info.hasFace || info.total ? '' : ' face-status-warn')}>
        {info.bones && !info.face
          ? 'Face bones (from the Face Rigger): the expressions turn them.'
          : info.face
            ? `${info.face} face shape key${info.face === 1 ? '' : 's'} found${info.bones ? ', and face bones' : ''}.`
            : info.total
              ? `${info.total} shape key${info.total === 1 ? '' : 's'}, none recognised as face shapes. Build a face rig with the Face Rigger.`
              : 'This character has no face rig yet: no face shape keys or face bones. Build one with the Face Rigger.'}
      </div>
      {both && <FaceTargetPicker />}
      {(info.hasFace || info.total > 0) && (
        <>
          <div className="face-quick">
            {quick.map((p) => (
              <button key={p.id} className="face-quick-btn" title={`Apply “${p.name}”`} onClick={() => apply(p)}>
                <FaceThumb values={p.values} />
                {p.name}
              </button>
            ))}
          </div>
          <label className="hand-slider">
            <span>Strength</span>
            <input type="range" min="0" max="150" value={strength} aria-label="Expression strength" onChange={(e) => setStrength(Number(e.target.value))} />
            <b>{strength}%</b>
          </label>
          <FxCheck checked={add} onChange={setAdd} title="Layer the expression on top of the face's current shape keys instead of replacing them">
            Add on top of the current face
          </FxCheck>
          <LookPad target={target} onMessage={onMessage} />
          <FaceSliders target={target} />
        </>
      )}
      <FxButtons wide>
        <button className="btn secondary" onClick={() => useStore.getState().setFaceRiggerOpen(true)}>Face Rigger…</button>
        <button className="btn secondary" onClick={() => useStore.getState().openPoseLibrary('face')}>Face library</button>
        {(info.hasFace || info.total > 0) && (
          <button className="btn secondary" onClick={() => saveCurrentFace(undefined, undefined, target).then((e) => onMessage?.(`Saved “${e.name}” to the library.`)).catch((e) => onMessage?.(e.message))}>
            Save face
          </button>
        )}
      </FxButtons>
    </div>
  )
}

// For a character with BOTH face shape keys and face bones: which the expressions drive (shared with the Pose Library).
export function FaceTargetPicker() {
  const target = useStore((s) => s.faceTarget || 'auto')
  return (
    <label className="autorig-check face-target" title="This character has face shape keys and face bones. Pick which the expressions move.">
      Drive{' '}
      <select value={target} aria-label="What the expressions drive" onChange={(e) => useStore.getState().setFaceTarget(e.target.value)}>
        <option value="auto">Shape keys (standard)</option>
        <option value="bones">Face bones</option>
      </select>
    </label>
  )
}

// Where the eyes look: drag the dot (as you look at the character's face: to the right is their left). It only moves
// the eyes, and expressions keep it. Double-click: straight ahead. One undo step per drag.
function LookPad({ target, onMessage }) {
  useStore((s) => s.shapeKeyVersion) // follows undo / other changes to the face
  const ref = useRef(null)
  const drag = useRef(null)
  const [live, setLive] = useState(null)
  const shown = live || readGaze(target)
  const at = (ev) => {
    const r = ref.current.getBoundingClientRect()
    let x = ((ev.clientX - r.left) / r.width) * 2 - 1
    let y = -(((ev.clientY - r.top) / r.height) * 2 - 1)
    const l = Math.hypot(x, y)
    if (l > 1) { x /= l; y /= l }
    return { x, y }
  }
  const look = (g) => {
    try {
      setGazeLive(g.x, g.y, target)
      setLive(g)
    } catch (e) {
      onMessage?.(e.message || String(e))
      drag.current = null
    }
  }
  const onDown = (ev) => {
    if (ev.button !== 0) return
    ref.current.setPointerCapture(ev.pointerId)
    drag.current = faceSnapshot()
    look(at(ev))
  }
  const onMove = (ev) => { if (drag.current) look(at(ev)) }
  const onUp = () => {
    if (!drag.current) return
    commitGaze(drag.current, () => useStore.getState().bumpShapeKeyVersion?.())
    drag.current = null
    setLive(null)
    useStore.getState().bumpShapeKeyVersion?.()
  }
  const centre = () => {
    const before = faceSnapshot()
    look({ x: 0, y: 0 })
    commitGaze(before, () => useStore.getState().bumpShapeKeyVersion?.())
    setLive(null)
    useStore.getState().bumpShapeKeyVersion?.()
  }
  return (
    <div className="face-look">
      <div
        ref={ref}
        className="face-look-pad"
        role="slider"
        aria-label="Where the eyes look"
        title="Drag to aim the eyes (right = the character's left, as you face them). Double-click: look ahead."
        onPointerDown={onDown}
        onPointerMove={onMove}
        onPointerUp={onUp}
        onPointerCancel={onUp}
        onDoubleClick={centre}
      >
        <span className="face-look-dot" style={{ left: `${50 + 50 * Math.max(-1, Math.min(1, shown.x))}%`, top: `${50 - 50 * Math.max(-1, Math.min(1, shown.y))}%` }} />
      </div>
      <div className="face-look-side">
        <b>Eyes</b>
        <span>Drag to look around</span>
        <button className="btn secondary" onClick={centre}>Look ahead</button>
      </div>
    </div>
  )
}

// Every face shape as a slider, grouped (brows, eyes, mouth …), like the hand sliders: Left, Right or Both (one slider
// moves a left / right pair together). The character's face shape keys, or, on a face made of bones, the shapes its
// face bones can make. One undo step per drag (or per run of key presses). inline: always open (the Pose Library's
// Face tab, inside its own fold); otherwise behind a "Face sliders…" button.
export function FaceSliders({ target, inline = false }) {
  useStore((s) => s.shapeKeyVersion) // follows undo, expressions and the look pad
  useStore((s) => s.poseVersion)
  useStore((s) => s.activeCharacterId)
  const [open, setOpen] = useState(inline)
  const [side, setSide] = useState('both')
  const [filter, setFilter] = useState('')
  const [, redraw] = useState(0)
  const session = useRef(null)
  const live = useRef({})
  if (!open) {
    return (
      <button className="btn secondary face-sliders-open" onClick={() => setOpen(true)} title="One slider per face shape: brows, eyes, mouth …">
        Face sliders…
      </button>
    )
  }
  const { drive, items } = faceSliders(target)
  // rows: one per shape, or (Both) one per left / right pair
  const rows = []
  const pairs = new Map()
  for (const it of items) {
    const { pair, side: s } = faceSliderSide(it.canon)
    if (!s) rows.push({ key: it.id, label: it.label, group: it.group, items: [it], hint: it.id })
    else if (side === 'both') {
      const k = `${it.group}|${pair}`
      let row = pairs.get(k)
      if (!row) {
        row = { key: k, label: it.label.replace(/ [LR]$/, ''), group: it.group, items: [], hint: '' }
        pairs.set(k, row)
        rows.push(row)
      }
      row.items.push(it)
      row.hint = row.items.map((x) => x.id).join(' + ')
    } else if (s === side) rows.push({ key: it.id, label: it.label, group: it.group, items: [it], hint: it.id })
  }
  const q = filter.trim().toLowerCase()
  const shown = q ? rows.filter((r) => r.label.toLowerCase().includes(q) || r.hint.toLowerCase().includes(q) || r.group.toLowerCase().includes(q)) : rows
  const start = () => {
    if (!session.current) session.current = beginFaceSliders(target)
  }
  const finish = () => {
    if (!session.current) return
    endFaceSliders(session.current, () => useStore.getState().bumpShapeKeyVersion?.())
    session.current = null
    live.current = {}
    useStore.getState().bumpShapeKeyVersion?.()
  }
  const change = (row, v) => {
    const oneOff = !session.current
    start()
    for (const it of row.items) {
      setFaceSliderLive(session.current, it.id, v)
      live.current[it.id] = v
    }
    redraw((n) => n + 1)
    if (oneOff) finish()
  }
  const valueOf = (row) => row.items.reduce((a, it) => a + (live.current[it.id] ?? it.value), 0) / row.items.length
  return (
    <div className={'face-sliders' + (inline ? ' face-sliders-inline' : '')}>
      {!inline && (
        <div className="face-sliders-head">
          <b>Face sliders</b>
          <button className="btn secondary" onClick={() => setOpen(false)}>Hide</button>
        </div>
      )}
      <div className="seg" role="group" aria-label="Which side of the face">
        {[['L', 'Left'], ['R', 'Right'], ['both', 'Both']].map(([key, label]) => (
          <button key={key} className={'seg-btn' + (side === key ? ' active' : '')} onClick={() => { finish(); setSide(key) }}>
            {label}
          </button>
        ))}
      </div>
      <div className="face-sliders-note">
        {!drive ? 'This character has no face shape keys or face bones yet.' : drive === 'bones' ? 'The sliders move the face bones.' : 'Each slider is one of the face shape keys.'}
        {drive && side === 'both' ? ' Both moves the left and right together.' : ''}
      </div>
      {drive && <input className="face-sliders-filter" type="search" placeholder="Find a shape (smile, blink…)" aria-label="Find a face slider" value={filter} onChange={(e) => setFilter(e.target.value)} />}
      {drive && !shown.length && <div className="face-sliders-empty">{rows.length ? 'No slider matches.' : 'Nothing on this face to slide.'}</div>}
      {FACE_SLIDER_GROUPS.map((g) => {
        const list = shown.filter((r) => r.group === g)
        if (!list.length) return null
        return (
          <div key={g} className="face-sliders-group">
            <div className="face-sliders-title">{g}</div>
            {list.map((row) => {
              const v = valueOf(row)
              return (
                <label key={row.key} className="hand-slider face-slider" title={row.hint === row.label ? row.hint : `${row.label} (${row.hint})`}>
                  <span>{row.label}</span>
                  <input
                    type="range"
                    min="0"
                    max="100"
                    value={Math.round(v * 100)}
                    aria-label={row.label}
                    onPointerDown={start}
                    onPointerUp={finish}
                    onKeyDown={start}
                    onKeyUp={finish}
                    onBlur={finish}
                    onChange={(e) => change(row, Number(e.target.value) / 100)}
                  />
                  <b>{Math.round(v * 100)}%</b>
                </label>
              )
            })}
          </div>
        )
      })}
    </div>
  )
}
