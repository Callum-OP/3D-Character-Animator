import { pushSceneHistory } from './sceneHistory.js'
import { useStore } from '../store.js'
import { requestRender } from './scene.js'

// ---------------------------------------------------------------------------
// Undo for shape-key sliders. A drag of a slider is ONE undo step: the values are noted at the first change of a
// gesture and the step is recorded when the gesture ends (the pointer or key is let go, or focus leaves). Single
// changes (typing a number, a "0" button) use setShapeKeysUndoable.
//
// targets: [{ mesh, idx }] (a name shared by several meshes of one face is several targets).
// After an undo or redo, store.shapeKeyVersion goes up, so panels showing shape-key values read them again.
// ---------------------------------------------------------------------------

let pending = null // [[mesh, idx, value before]]

const read = (mesh, idx) => mesh?.morphTargetInfluences?.[idx] ?? 0

function apply(list) {
  for (const [mesh, idx, v] of list) if (mesh?.morphTargetInfluences && idx < mesh.morphTargetInfluences.length) mesh.morphTargetInfluences[idx] = v
  useStore.getState().bumpShapeKeyVersion?.()
  requestRender()
}

function onGestureEnd() {
  endShapeKeyEdit()
}
function listen(on) {
  if (typeof window === 'undefined') return
  const fn = on ? window.addEventListener : window.removeEventListener
  for (const type of ['pointerup', 'pointercancel', 'keyup', 'blur']) fn.call(window, type, onGestureEnd, true)
}

// Note the values before a change (only the first call of a gesture counts). Call before writing new values.
export function beginShapeKeyEdit(targets) {
  if (pending) {
    // a later slider in the same gesture (linked keys): add any targets not yet noted
    for (const { mesh, idx } of targets) if (!pending.some(([m, i]) => m === mesh && i === idx)) pending.push([mesh, idx, read(mesh, idx)])
    return
  }
  pending = targets.map(({ mesh, idx }) => [mesh, idx, read(mesh, idx)])
  listen(true)
}

// Record the gesture as one undo step (nothing when no value changed). Safe to call more than once.
export function endShapeKeyEdit() {
  if (!pending) return false
  const before = pending
  pending = null
  listen(false)
  const after = before.map(([mesh, idx]) => [mesh, idx, read(mesh, idx)])
  if (after.every(([, , v], k) => Math.abs(v - before[k][2]) < 1e-6)) return false
  pushSceneHistory(() => apply(before), () => apply(after))
  return true
}

// One change, one undo step: set every target to `value`.
export function setShapeKeysUndoable(targets, value) {
  endShapeKeyEdit()
  beginShapeKeyEdit(targets)
  for (const { mesh, idx } of targets) if (mesh?.morphTargetInfluences) mesh.morphTargetInfluences[idx] = value
  requestRender()
  return endShapeKeyEdit()
}
