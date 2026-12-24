import { useState } from 'react'
import { useStore } from '../store.js'
import { addParticleEffect, setParticleSettings } from '../three/scene.js'
import { PARTICLE_LIMITS, PARTICLE_PRESETS, particlePreset } from '../three/particleMath.js'
import EditableValue from './EditableValue.jsx'

const percent = { format: (v) => `${Math.round(v * 100)}%`, toInput: (v) => Math.round(v * 100), fromInput: (v) => v / 100 }
const seconds = { format: (v) => `${v.toFixed(1)}s` }

// `curve` 2 gives the low end of a wide range more room on the slider.
const MAIN = [
  { key: 'count', label: 'Amount', curve: 2, max: 3000, format: (v) => String(Math.round(v)), hint: 'How many particles there are at once' },
  { key: 'size', label: 'Size', curve: 2, max: 1.5, format: (v) => v.toFixed(v < 0.1 ? 3 : 2), hint: 'How big each one is, in metres' },
  { key: 'speed', label: 'Speed', curve: 2, max: 15, format: (v) => v.toFixed(1), hint: 'How fast they set off' },
  { key: 'area', label: 'Area', curve: 2, max: 30, format: (v) => v.toFixed(1), hint: 'How wide the space they come from is, in metres' },
  { key: 'brightness', label: 'Brightness', max: 6, format: (v) => v.toFixed(1), hint: 'Above 1 they shine when Glow is on (Lighting)' },
  { key: 'opacity', label: 'Opacity', ...percent, hint: 'How solid they look' },
]
const MOTION = [
  { key: 'life', label: 'Lifetime', max: 10, ...seconds, hint: 'How long each particle lasts' },
  { key: 'spread', label: 'Spread', curve: 2, ...percent, hint: '0% = all one way, 100% = every direction' },
  { key: 'gravity', label: 'Gravity', min: -3, max: 15, format: (v) => v.toFixed(1), hint: 'Pulls them down. Below zero they float up' },
]
const TIMING = [
  { key: 'start', label: 'Starts at', max: 30, ...seconds, hint: 'When it begins on the timeline. At 0 a continuous effect is already going on the first frame' },
  { key: 'duration', label: 'Lasts', max: 30, format: (v) => (v > 0 ? `${v.toFixed(1)}s` : 'always'), hint: 'How long it goes on for. 0 = it never stops' },
]
const REPEAT = { key: 'every', label: 'Repeats', max: 10, format: (v) => (v > 0 ? `${v.toFixed(1)}s` : 'once'), hint: 'Seconds between bursts. 0 = only once' }

export function AddParticles() {
  const [failed, setFailed] = useState(null)
  return (
    <>
      <select
        className="select particle-add"
        aria-label="Add particles"
        title="Add smoke, sparks, rain or a magic effect to the scene"
        value=""
        onChange={(e) => {
          try {
            addParticleEffect(e.target.value)
            useStore.getState().setMode('object')
            setFailed(null)
          } catch (err) {
            setFailed(err.message || String(err))
          }
        }}
      >
        <option value="" disabled>+ Add particles…</option>
        {PARTICLE_PRESETS.map((p) => <option key={p.id} value={p.id}>{p.icon} {p.label}</option>)}
      </select>
      {failed && <div className="pose-msg">{failed}</div>}
    </>
  )
}

export default function ParticleSection({ id, settings }) {
  const change = (patch) => setParticleSettings(id, patch)

  const slider = ({ key, label, hint, curve = 1, format, toInput, fromInput, ...range }) => {
    const [lo, hi] = PARTICLE_LIMITS[key]
    const min = range.min ?? lo
    const max = range.max ?? hi
    const value = settings[key]
    const at = Math.pow(Math.min(1, Math.max(0, (value - min) / (max - min))), 1 / curve)
    return (
      <label className="slider-row" title={hint} key={key}>
        <span className="slider-label">{label}</span>
        <input
          type="range" min={0} max={1} step={0.001} value={at} aria-label={label} aria-valuetext={format(value)}
          onChange={(e) => change({ [key]: min + (max - min) * Math.pow(Number(e.target.value), curve) })}
        />
        <EditableValue
          value={value} min={lo} max={hi} label={label} format={format} toInput={toInput} fromInput={fromInput}
          onChange={(v) => change({ [key]: v })}
        />
      </label>
    )
  }

  return (
    <div className="joint-controls particle-section">
      <div className="joint-header">
        <span className="joint-name">Particles</span>
        <span className="joint-parent">{particlePreset(settings.preset).label}</span>
      </div>
      <label className="slider-row particle-kind" title="Changing this starts again from that effect's own settings">
        <span className="slider-label">Effect</span>
        <select className="select" value={settings.preset} onChange={(e) => change({ preset: e.target.value })}>
          {PARTICLE_PRESETS.map((p) => <option key={p.id} value={p.id}>{p.icon} {p.label}</option>)}
        </select>
      </label>
      {MAIN.map(slider)}
      <div className="particle-colors">
        <label title="Colour when each particle appears">
          <input type="color" value={settings.color} onChange={(e) => change({ color: e.target.value })} /> Start colour
        </label>
        <label title="Colour by the time it fades away">
          <input type="color" value={settings.colorEnd} onChange={(e) => change({ colorEnd: e.target.value })} /> End colour
        </label>
      </div>
      <details>
        <summary>Movement and timing</summary>
        {MOTION.map(slider)}
        <label className="toggle-row" title="Every particle at once, instead of a steady stream">
          <input type="checkbox" checked={settings.burst} onChange={(e) => change({ burst: e.target.checked })} />
          All at once (burst)
        </label>
        {TIMING.map(slider)}
        {settings.burst && slider(REPEAT)}
        <label className="toggle-row" title="Particles disappear when they reach the ground (height 0)">
          <input type="checkbox" checked={settings.floor} onChange={(e) => change({ floor: e.target.checked })} />
          Stop at the ground
        </label>
        <label className="toggle-row" title="On: particles already in the air move along with the effect. Off: they are left behind, like smoke from a moving torch">
          <input type="checkbox" checked={settings.follow} onChange={(e) => change({ follow: e.target.checked })} />
          Carry particles along when it moves
        </label>
      </details>
      <p className="radio-hint">
        Start and length only show while playing or scrubbing. Until then the effect runs non-stop so you can see it.
        To fix it to a hand or object, right-click it in the list and choose Attach.
      </p>
    </div>
  )
}
