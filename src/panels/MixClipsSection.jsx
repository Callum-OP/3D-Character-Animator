import { memo, useMemo, useState } from 'react'
import { useStore } from '../store.js'
import { getMixInfo } from '../three/animation.js'
import { MIX_PARTS, layeredLength } from '../three/mixClips.js'

const MAX_SECONDS = 20
const FADE_WORDS = [[0.15, 'very quick'], [0.35, 'quick'], [0.7, 'smooth'], [Infinity, 'slow']]
const fadeWord = (s) => FADE_WORDS.find(([limit]) => s <= limit)[1]
const secs = (n) => `${n.toFixed(1)}s`

// A clip shorter than this that can repeat (one or two steps of a walk) is offered for longer than it lasts.
const SHORT_LOOP = 2.5
const usualSeconds = (info) => (!info ? 3 : info.loops && info.duration < SHORT_LOOP ? 3 : Math.min(MAX_SECONDS, info.duration))

// Kept while the tab is closed and reopened.
let remembered = { kind: 'sequence', first: '', second: '', firstSeconds: null, secondSeconds: null, change: 0.4, part: 'upper', start: 0, blend: 0.25, repeat: false }
let lastMade = null // { name, characterId }

function ClipPicker({ label, value, options, onChange }) {
  return (
    <label className="mix-pick">
      <span>{label}</span>
      <select className="select" value={value} onChange={(e) => onChange(e.target.value)}>
        <option value="">Choose a clip…</option>
        {options.map((name, i) => <option key={name + i} value={name}>{name}</option>)}
      </select>
    </label>
  )
}

function Seconds({ label, value, min = 0.1, max, step = 0.1, onChange, note, title }) {
  return (
    <label className="mix-seconds" title={title}>
      <span>{label}</span>
      <input type="range" min={min} max={max} step={step} value={Math.min(max, value)} aria-label={label} onChange={(e) => onChange(Number(e.target.value))} />
      <span className="mix-value">{note || secs(value)}</span>
    </label>
  )
}

// A little timeline of what will play, to show the idea without explaining it.
function MixPicture({ kind, first, second, a, b, change, start, end, total }) {
  const at = (n) => `${Math.max(0, Math.min(100, (n / total) * 100))}%`
  const joined = kind === 'sequence'
  return (
    <div className="mix-picture" aria-hidden="true">
      <div className="mix-lane">
        <div className="mix-bar one" style={{ left: 0, width: joined ? at(a + change / 2) : '100%' }}>{first}</div>
      </div>
      <div className="mix-lane">
        <div className="mix-bar two" style={joined ? { left: at(a - change / 2), width: at(b + change / 2) } : { left: at(start), width: at(end - start) }}>{second}</div>
      </div>
    </div>
  )
}

// Animate > Mix clips. onMix(recipe, replaceName) makes the clip, plays it, and returns { name } or { error }.
function MixClipsSection({ clipNames, onMix }) {
  const characterId = useStore((s) => s.activeCharacterId)
  const activeClipName = useStore((s) => s.activeClipName)
  const [form, setForm] = useState(() => {
    const has = (name) => clipNames.includes(name)
    const first = has(remembered.first) ? remembered.first : has(activeClipName) ? activeClipName : ''
    return { ...remembered, first, second: has(remembered.second) ? remembered.second : '' }
  })
  const [result, setResult] = useState(null)
  const set = (patch) => {
    remembered = { ...form, ...patch }
    setForm(remembered)
    setResult((r) => (r?.error ? null : r))
  }

  const { kind, part, start, repeat } = form
  const first = clipNames.includes(form.first) ? form.first : ''
  const second = clipNames.includes(form.second) ? form.second : ''
  const infoA = useMemo(() => (first ? getMixInfo(first) : null), [first, characterId])
  const infoB = useMemo(() => (second ? getMixInfo(second) : null), [second, characterId])
  const ready = !!(infoA && infoB)

  const longest = (info) => (info?.loops ? Math.max(MAX_SECONDS, info.duration) : info?.duration || MAX_SECONDS)
  const a = Math.min(longest(infoA), form.firstSeconds ?? usualSeconds(infoA))
  const b = Math.min(longest(infoB), form.secondSeconds ?? usualSeconds(infoB))
  const change = Math.min(form.change, a * 0.45 * 2, b * 0.45 * 2)
  const holds = !!infoB?.still // a pose, not a movement: kept until the end
  const lastStart = infoA ? (infoA.loops ? 5 : Math.max(0, infoA.duration - 0.2)) : 5
  const from = Math.min(start, lastStart)
  const layered = ready ? layeredLength(infoA, infoB, from) : 1
  const total = kind === 'sequence' ? a + b : layered
  const end = repeat || holds ? layered : Math.min(layered, from + (infoB?.duration || 0))

  const canUpdate = !!lastMade && lastMade.characterId === characterId && lastMade.name === activeClipName &&
    clipNames.includes(lastMade.name) && first !== lastMade.name && second !== lastMade.name

  const make = (replace) => {
    const recipe = kind === 'sequence'
      ? { kind, first, second, firstSeconds: a, secondSeconds: b, fade: form.change }
      : { kind, first, second, part, start: from, fade: form.blend, repeat }
    const made = onMix(recipe, replace ? lastMade.name : null)
    if (made.name) lastMade = { name: made.name, characterId }
    setResult(made)
  }

  if (clipNames.length < 2) {
    return (
      <div className="pose-hint">
        Mixing needs two clips on this character, for example a walk and a wave. Bring in more with <b>Import BVH…</b> above,
        or with <b>Open 3D clip…</b> under 3D clip files below.
      </div>
    )
  }

  return (
    <section className="mix-clips" aria-label="Mix clips">
      <div className="mix-kinds" role="group" aria-label="How to mix">
        <button type="button" className={'mix-kind' + (kind === 'sequence' ? ' active' : '')} aria-pressed={kind === 'sequence'} onClick={() => set({ kind: 'sequence' })}>
          <span className="mix-icon" aria-hidden="true">🚶 → 🏃</span>
          <strong>One, then the other</strong>
          <small>Walk, then run, with no jump between</small>
        </button>
        <button type="button" className={'mix-kind' + (kind === 'layer' ? ' active' : '')} aria-pressed={kind === 'layer'} onClick={() => set({ kind: 'layer' })}>
          <span className="mix-icon" aria-hidden="true">🚶 + 👋</span>
          <strong>Both at once</strong>
          <small>Walk while waving</small>
        </button>
      </div>

      <div className="mix-picks">
        <ClipPicker label={kind === 'sequence' ? 'First' : 'Whole body does'} value={first} options={clipNames} onChange={(v) => set({ first: v, firstSeconds: null })} />
        <button
          type="button"
          className="btn secondary mix-swap"
          title="Swap the two clips"
          aria-label="Swap the two clips"
          disabled={!first && !second}
          onClick={() => set({ first: second, second: first, firstSeconds: form.secondSeconds, secondSeconds: form.firstSeconds })}
        >
          ⇅
        </button>
        <ClipPicker label={kind === 'sequence' ? 'Then' : 'At the same time'} value={second} options={clipNames} onChange={(v) => set({ second: v, secondSeconds: null })} />
      </div>

      {kind === 'layer' && (
        <label className="mix-pick">
          <span>Use only its</span>
          <select className="select" value={part} onChange={(e) => set({ part: e.target.value })}>
            {MIX_PARTS.map((p) => <option key={p.id} value={p.id}>{p.label}</option>)}
          </select>
        </label>
      )}

      {ready && (
        <>
          <MixPicture kind={kind} first={first} second={second} a={a} b={b} change={change} start={from} end={end} total={total} />
          {kind === 'sequence' ? (
            <>
              <Seconds label="First lasts" value={a} min={0.3} max={longest(infoA)} onChange={(v) => set({ firstSeconds: v })} title={infoA.loops ? 'This clip can repeat, so it can go on for as long as you like' : 'This clip does not repeat, so it cannot last longer than it is'} />
              <Seconds label="Second lasts" value={b} min={0.3} max={longest(infoB)} onChange={(v) => set({ secondSeconds: v })} title={infoB.loops ? 'This clip can repeat, so it can go on for as long as you like' : 'This clip does not repeat, so it cannot last longer than it is'} />
              <Seconds label="Change over" value={form.change} min={0.1} max={1.5} step={0.05} onChange={(v) => set({ change: v })} note={fadeWord(form.change)} title="How long it takes to turn from the first clip into the second" />
            </>
          ) : (
            <>
              <Seconds label="Starts at" value={from} min={0} max={lastStart} onChange={(v) => set({ start: v })} title="When the second clip begins" />
              {!(holds && from === 0) && <Seconds label="Ease in and out" value={form.blend} min={0.05} max={1} step={0.05} onChange={(v) => set({ blend: v })} note={fadeWord(form.blend)} title="How gently the body part moves into the second clip and back out of it" />}
              {!holds && <label className="toggle-row" title="Keep doing the second clip again and again until the first one ends">
                <input type="checkbox" checked={repeat} onChange={(e) => set({ repeat: e.target.checked })} />
                <span>Keep repeating it to the end</span>
              </label>}
            </>
          )}
        </>
      )}

      <div className="kf-actions">
        {canUpdate && <button type="button" className="btn" disabled={!ready} onClick={() => make(true)} title={`Make “${lastMade.name}” again with these settings`}>Update clip</button>}
        <button type="button" className={canUpdate ? 'btn secondary' : 'btn'} disabled={!ready} onClick={() => make(false)}>
          {canUpdate ? 'Make another' : 'Mix and play'}
        </button>
      </div>
      <div className="pose-hint" role="status">
        {result?.error
          ? `⚠ ${result.error}`
          : result?.name
            ? <>Made <b>{result.name}</b>. Change anything above and press <b>Update clip</b> to try again.</>
            : 'Makes a new clip. The two you picked are not changed.'}
      </div>
    </section>
  )
}

export default memo(MixClipsSection)
