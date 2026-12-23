import { useEffect, useRef, useState } from 'react'
import { SPEED_PRESETS, canChangeStrength, curveOf, easeAt, presetIdFor, strengthOf, withStrength } from '../three/speedCurves.js'

// Picks how one section of a movement speeds up and slows down: a strip of sections, the ready-made shapes, and a
// curve with two dots to drag. Knows nothing about clips or keys (see SpeedPanel.jsx).

const clamp = (v) => Math.min(1, Math.max(0, v))
const STEADY = [1 / 3, 1 / 3, 2 / 3, 2 / 3]

// The curve as SVG points in a w × h box, progress going up.
function curvePoints(ease, x, y, w, h, steps = 40) {
  const at = (f, p) => `${(x + f * w).toFixed(2)},${(y + h - p * h).toFixed(2)}`
  if (ease === 'hold') return [at(0, 0), at(1, 0), at(1, 1)].join(' ')
  return Array.from({ length: steps + 1 }, (_, i) => at(i / steps, easeAt(ease, i / steps))).join(' ')
}

function PresetButton({ preset, active, disabled, onPick }) {
  return (
    <button type="button" className={'speed-preset' + (active ? ' active' : '')} aria-pressed={active} disabled={disabled} title={preset.hint} onClick={onPick}>
      <svg viewBox="0 0 36 24" aria-hidden="true"><polyline points={curvePoints(preset.ease, 4, 3, 28, 18)} /></svg>
      {preset.label}
    </button>
  )
}

const W = 240
const H = 150
const PAD = 14

function CurveGraph({ ease, disabled, onCommit }) {
  const svgRef = useRef(null)
  const [draft, setDraft] = useState(null) // the curve while a dot is being dragged
  const draftRef = useRef(null)
  const dragRef = useRef(-1)
  const shown = draft || ease
  const draggable = !shown || !!curveOf(shown)
  const handles = curveOf(shown) || STEADY
  const px = (f) => PAD + f * (W - 2 * PAD)
  const py = (p) => H - PAD - p * (H - 2 * PAD)

  const show = (next) => { draftRef.current = next; setDraft(next) }

  function move(e) {
    if (dragRef.current < 0) return
    const box = svgRef.current.getBoundingClientRect()
    const x = clamp((((e.clientX - box.left) / box.width) * W - PAD) / (W - 2 * PAD))
    const y = clamp((H - PAD - ((e.clientY - box.top) / box.height) * H) / (H - 2 * PAD))
    const next = [...(draftRef.current || handles)]
    next[dragRef.current * 2] = Math.round(x * 100) / 100
    next[dragRef.current * 2 + 1] = Math.round(y * 100) / 100
    show(next)
  }
  function end(keep) {
    if (dragRef.current < 0) return
    dragRef.current = -1
    const next = draftRef.current
    show(null)
    if (keep && next) onCommit(next)
  }
  function onKeyDown(e, i) {
    const step = e.shiftKey ? 0.1 : 0.05
    const by = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, step], ArrowDown: [0, -step] }[e.key]
    if (!by) return
    e.preventDefault()
    e.stopPropagation() // the arrow keys also step frames
    const next = [...handles]
    next[i * 2] = clamp(next[i * 2] + by[0])
    next[i * 2 + 1] = clamp(next[i * 2 + 1] + by[1])
    onCommit(next)
  }

  return (
    <svg
      ref={svgRef}
      className="speed-graph"
      viewBox={`0 0 ${W} ${H}`}
      role="group"
      aria-label="Speed curve"
      onPointerMove={move}
      onPointerUp={() => end(true)}
      onPointerCancel={() => end(false)}
    >
      <rect x={PAD} y={PAD} width={W - 2 * PAD} height={H - 2 * PAD} className="speed-graph-box" />
      <line x1={px(0)} y1={py(0)} x2={px(1)} y2={py(1)} className="speed-graph-steady" />
      <polyline points={curvePoints(shown, PAD, PAD, W - 2 * PAD, H - 2 * PAD, 80)} className="speed-graph-curve" />
      {draggable && !disabled && [0, 1].map((i) => (
        <g key={i}>
          <line x1={px(i)} y1={py(i)} x2={px(handles[i * 2])} y2={py(handles[i * 2 + 1])} className="speed-graph-arm" />
          <circle
            cx={px(handles[i * 2])}
            cy={py(handles[i * 2 + 1])}
            r={8}
            className="speed-graph-dot"
            tabIndex={0}
            role="slider"
            aria-label={i ? 'How it stops' : 'How it starts'}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={Math.round(handles[i * 2 + 1] * 100)}
            aria-valuetext={`${Math.round(handles[i * 2] * 100)}% across, ${Math.round(handles[i * 2 + 1] * 100)}% up`}
            onPointerDown={(e) => {
              e.preventDefault()
              dragRef.current = i
              svgRef.current.setPointerCapture?.(e.pointerId)
              e.currentTarget.focus?.()
            }}
            onKeyDown={(e) => onKeyDown(e, i)}
          />
        </g>
      ))}
    </svg>
  )
}

// The curve follows while dragging; the movement changes once, when the slider is let go.
function StrengthSlider({ ease, disabled, onDraft, onCommit }) {
  const [draft, setDraft] = useState(null)
  const value = draft ?? Math.round(strengthOf(ease) * 100)
  function commit() {
    if (draft === null) return
    setDraft(null)
    onDraft(null)
    if (draft !== Math.round(strengthOf(ease) * 100)) onCommit(withStrength(ease, draft / 100))
  }
  return (
    <label className="slider-row" title="Lower is gentler, higher is stronger. 100% is the normal shape">
      <span className="slider-label">Strength</span>
      <input
        type="range"
        min={10}
        max={200}
        step={10}
        value={value}
        disabled={disabled}
        aria-label="Strength"
        aria-valuetext={`${value}%`}
        onChange={(e) => {
          const next = Number(e.target.value)
          setDraft(next)
          onDraft(withStrength(ease, next / 100))
        }}
        onPointerUp={commit}
        onKeyUp={commit}
        onBlur={commit}
      />
      <output className="slider-value">{value}%</output>
    </label>
  )
}

export default function SpeedCurveEditor({ sections, time, onChange, onSelectTime, onPlay, playing, children }) {
  const under = Math.max(0, sections.findIndex((s) => time < s.end - 1e-6))
  const atEnd = time >= sections[sections.length - 1].end - 1e-6
  const [picked, setPicked] = useState(atEnd ? sections.length - 1 : under)
  // Follow the playhead when it is moved, but not while playing.
  useEffect(() => {
    if (!playing) setPicked(atEnd ? sections.length - 1 : under)
  }, [under, atEnd, playing, sections.length])
  const [draftEase, setDraftEase] = useState(null) // while the strength slider is being dragged
  const index = Math.min(picked, sections.length - 1)
  const section = sections[index]
  const from = sections[0].start
  const total = sections[sections.length - 1].end - from
  const x = (t) => ((t - from) / total) * 300
  const current = presetIdFor(section.ease)

  function select(i) {
    setPicked(i)
    onSelectTime(sections[i].start)
  }

  return (
    <div className="speed-editor">
      {sections.length > 1 && (
        <>
          <div className="speed-step">1. Pick a part of the movement</div>
          <svg className="speed-strip" viewBox="0 0 300 40" preserveAspectRatio="none" aria-hidden="true">
            {sections.map((s, i) => (
              <g key={s.start} className={i === index ? 'active' : ''} onClick={() => !playing && select(i)}>
                <rect x={x(s.start)} y={0} width={x(s.end) - x(s.start)} height={40} />
                <polyline points={curvePoints(s.ease, x(s.start), 6, x(s.end) - x(s.start), 28, 20)} />
              </g>
            ))}
            <line x1={x(Math.min(Math.max(time, from), from + total))} x2={x(Math.min(Math.max(time, from), from + total))} y1={0} y2={40} />
          </svg>
          <div className="speed-nav">
            <button type="button" className="frame-btn" aria-label="Previous part" disabled={playing || index === 0} onClick={() => select(index - 1)}>◀</button>
            <span>Part {index + 1} of {sections.length}: {section.start.toFixed(2)}s to {section.end.toFixed(2)}s</span>
            <button type="button" className="frame-btn" aria-label="Next part" disabled={playing || index === sections.length - 1} onClick={() => select(index + 1)}>▶</button>
          </div>
          <div className="speed-step">2. Choose how it moves</div>
        </>
      )}
      <div className="speed-presets">
        {SPEED_PRESETS.map((preset) => (
          <PresetButton key={preset.id} preset={preset} active={preset.id === current} disabled={playing} onPick={() => onChange([index], preset.ease)} />
        ))}
      </div>
      <CurveGraph key={section.start} ease={draftEase || section.ease} disabled={playing} onCommit={(ease) => onChange([index], ease)} />
      {canChangeStrength(section.ease) && (
        <StrengthSlider key={`strength-${section.start}`} ease={section.ease} disabled={playing} onDraft={setDraftEase} onCommit={(ease) => onChange([index], ease)} />
      )}
      <div className="kf-help">
        {current === 'custom' ? 'Your own curve.' : `${SPEED_PRESETS.find((p) => p.id === current).hint}.`}{' '}
        {!section.ease || curveOf(section.ease)
          ? 'Drag the dots to change it: steep is fast, flat is slow.'
          : 'Pick one of the first four to get dots you can drag.'}
      </div>
      <div className="kf-actions">
        <button type="button" className="btn" onClick={onPlay}>{playing ? '❚❚ Pause' : '▶ Play'}</button>
        {sections.length > 1 && (
          <button type="button" className="btn secondary" disabled={playing} title="Give every part this same shape" onClick={() => onChange(sections.map((_, i) => i), section.ease)}>
            Use for all parts
          </button>
        )}
      </div>
      {children?.(index)}
    </div>
  )
}
