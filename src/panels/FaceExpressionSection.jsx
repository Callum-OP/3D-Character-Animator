import { useState } from 'react'
import { useStore } from '../store.js'
import { FACE_PRESETS } from '../three/faceExpressions.js'
import { applyFaceEntry, describeFaceKeys, saveCurrentFace } from '../three/faceActions.js'
import FaceThumb from './FaceThumb.jsx'
import { FxButtons, FxCheck } from './FxCards.jsx'

const QUICK = ['neutral', 'smile', 'laugh', 'sad', 'angry', 'surprised', 'blink', 'wink-l']

// Pose panel: one-click expressions for the active character's face (shape keys), with a strength slider,
// plus the way in to the Face Rigger and the Face tab of the Pose Library.
export default function FaceExpressionSection({ onMessage }) {
  useStore((s) => s.meshVersion) // the Face Rigger bumps this when it adds / removes shape keys
  useStore((s) => s.activeCharacterId)
  const [strength, setStrength] = useState(100)
  const [add, setAdd] = useState(false)
  const info = describeFaceKeys()
  const quick = QUICK.map((id) => FACE_PRESETS.find((p) => p.id === id)).filter(Boolean)

  const apply = (preset) => {
    try {
      const r = applyFaceEntry({ name: preset.name, data: { values: preset.values, whole: preset.whole } }, { strength: strength / 100, mode: add ? 'add' : 'replace' })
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
      <div className="face-status">
        {info.face
          ? `${info.face} face shape key${info.face === 1 ? '' : 's'} found.`
          : info.total
            ? `${info.total} shape key${info.total === 1 ? '' : 's'}, none recognised as face shapes.`
            : 'No face shape keys yet.'}{' '}
        {!info.face && 'Build them with the Face Rigger.'}
      </div>
      {info.total > 0 && (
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
        </>
      )}
      <FxButtons wide>
        <button className="btn secondary" onClick={() => useStore.getState().setFaceRiggerOpen(true)}>Face Rigger…</button>
        <button className="btn secondary" onClick={() => useStore.getState().openPoseLibrary('face')}>Face library</button>
        {info.total > 0 && (
          <button className="btn secondary" onClick={() => saveCurrentFace().then((e) => onMessage?.(`Saved “${e.name}” to the library.`)).catch((e) => onMessage?.(e.message))}>
            Save face
          </button>
        )}
      </FxButtons>
    </div>
  )
}
