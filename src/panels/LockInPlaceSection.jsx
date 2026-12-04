import { memo, useState } from 'react'
import { useStore } from '../store.js'
import {
  lockBonesInPlace, unlockBones, unlockAll, isLockPin,
  setLockKey, removeLockKey, clearLockKeys, normalizeLockKeys, updateIkPin,
} from '../three/ikpins.js'

const fmt = (t) => `${t.toFixed(2)}s`

function KeepPoseToggle({ checked, onChange, label }) {
  return (
    <label className="lock-toggle" title="Move the whole body so the bone reaches its spot, instead of bending the pose to get there">
      <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} aria-label={label} />
      <span>Keep pose (move body)</span>
    </label>
  )
}

// One row per locked bone: type, keep-pose toggle, and when it is on or off along the clip.
function LockRow({ pin }) {
  const time = useStore((s) => s.currentTime) || 0
  const keys = normalizeLockKeys(pin.lockKeys)
  const withRotation = !!pin.matchRotation
  return (
    <div className="lock-item">
      <div className="lock-item-head">
        <strong title={pin.boneName}>{pin.boneName}</strong>
        <button type="button" className="btn secondary" aria-label={`Unlock ${pin.boneName}`} title="Remove this lock" onClick={() => unlockBones([pin.boneName])}>✕</button>
      </div>
      <select
        value={withRotation ? 'both' : 'position'}
        disabled={!!pin.moveBody}
        aria-label={`Lock type for ${pin.boneName}`}
        onChange={(e) => updateIkPin(pin.id, { matchRotation: e.target.value === 'both' })}
      >
        <option value="position">Position only</option>
        <option value="both">Position and rotation</option>
      </select>
      <KeepPoseToggle checked={!!pin.moveBody} label={`Keep pose for ${pin.boneName}`} onChange={(v) => updateIkPin(pin.id, { moveBody: v, ...(v ? { matchRotation: false } : {}) })} />
      <div className="lock-keys">
        <button type="button" className="btn secondary" title="Locked from the playhead onward" onClick={() => setLockKey(pin.id, time, true)}>Lock @ {fmt(time)}</button>
        <button type="button" className="btn secondary" title="Unlocked from the playhead onward" onClick={() => setLockKey(pin.id, time, false)}>Unlock @ {fmt(time)}</button>
      </div>
      <div className="lock-chips">
        {keys.length === 0 && <span className="wind-hint">Locked for the whole clip</span>}
        {keys.map((k) => (
          <button
            key={k.time}
            type="button"
            className="btn secondary"
            title="Remove this key"
            aria-label={`Remove ${k.on ? 'lock' : 'unlock'} key at ${fmt(k.time)}`}
            onClick={() => removeLockKey(pin.id, k.time)}
          >
            {k.on ? 'Lock' : 'Unlock'} {fmt(k.time)} ✕
          </button>
        ))}
        {keys.length > 0 && <button type="button" className="btn secondary" onClick={() => clearLockKeys(pin.id)}>Whole clip</button>}
      </div>
    </div>
  )
}

// Animate > Character tools: hold a bone where it is in the pose on screen. Built on the IK pins.
// memo: the Animate panel re-renders every playback frame, and the long bone <select> must not.
function LockInPlaceSection() {
  const modelInfo = useStore((s) => s.modelInfo)
  const ikPins = useStore((s) => s.ikPins)
  const selectedBoneName = useStore((s) => s.selectedBoneName)
  const selectedBoneNames = useStore((s) => s.selectedBoneNames)
  const [rotation, setRotation] = useState(false)
  const [moveBody, setMoveBody] = useState(false)
  const [pick, setPick] = useState('')

  const bones = modelInfo?.bones || []
  const locks = (ikPins || []).filter(isLockPin)
  const selected = selectedBoneNames?.length ? selectedBoneNames : selectedBoneName ? [selectedBoneName] : []

  const lock = (names) => lockBonesInPlace(names, { rotation, moveBody })

  return (
    <section className="wind-controls lock-panel" aria-label="Lock in place">
      <strong>Lock in place</strong>
      <div className="lock-seg" role="group" aria-label="Lock type">
        <button type="button" className={`btn secondary${!rotation ? ' active' : ''}`} aria-pressed={!rotation} onClick={() => setRotation(false)}>Position only</button>
        <button type="button" className={`btn secondary${rotation && !moveBody ? ' active' : ''}`} aria-pressed={rotation && !moveBody} disabled={moveBody} onClick={() => setRotation(true)}>Position + rotation</button>
      </div>
      <KeepPoseToggle checked={moveBody} onChange={setMoveBody} label="Keep pose" />
      <div className="lock-add">
        <select value={pick} onChange={(e) => setPick(e.target.value)} aria-label="Bone to lock">
          <option value="">Choose a bone…</option>
          {bones.map((b) => <option key={b.name} value={b.name}>{b.name}</option>)}
        </select>
        <button type="button" className="btn" disabled={!pick} onClick={() => lock([pick])}>Lock</button>
      </div>
      <button type="button" className="btn secondary" disabled={!selected.length} onClick={() => lock(selected)}>
        Lock selected bones{selected.length ? ` (${selected.length})` : ''}
      </button>
      {locks.length > 0 && (
        <>
          {locks.map((p) => <LockRow key={p.id} pin={p} />)}
          <button type="button" className="btn secondary" onClick={() => unlockAll()}>Remove all locks</button>
        </>
      )}
    </section>
  )
}

export default memo(LockInPlaceSection)
