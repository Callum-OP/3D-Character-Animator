import { getCurrentModel, requestRender } from './scene.js'
import { collectShapeKeys, readShapeKey, writeShapeKey } from '../panels/ShapeKeyPickerUtils.js'
import { resolveExpression, indexShapeKeys, isFaceShapeName, captureCanonical, canonicalShapeName } from './faceExpressions.js'
import { pushSceneHistory } from './sceneHistory.js'
import { useStore } from '../store.js'
import { cleanTypeName, putEntry } from './poseLibraryStore.js'
import { faceRigMode, faceRigBoneQuats, faceRigBoneNames, readFaceRigBoneValues } from './faceRig.js'
import { FACE_SHAPE_NAMES } from './faceRigMath.js'
import { setBonesLive, beginBonesAdjust, endBonesAdjust } from './posing.js'

// ---------------------------------------------------------------------------
// Face expressions on the active character: apply a preset / saved expression, and save what the face shows now.
// Values are set by shape-key NAME on every mesh that has it (a face split into head / teeth / brows shares names),
// the same way the shape-key picker does. One apply = one undo step. "Key position" in Animate then keys the face.
//
// A character rigged with the Face Rigger's BONES has no face shape keys: there the same expressions turn its face
// bones instead (see faceRig.js faceRigBoneQuats). `target` picks which, when a character has both:
//   'auto'    shape keys when it has face shape keys (the usual, ARKit way), otherwise face bones
//   'shapes' / 'bones'
// ---------------------------------------------------------------------------

function keysOf(model = getCurrentModel()) {
  return collectShapeKeys(model?.meshes)
}

// What the active character's face can do: { total, face: number of recognised face keys, canonical: Set }.
// bones: the Face Rigger's face bones are there; hasFace: anything at all can make an expression.
export function describeFaceKeys(model = getCurrentModel()) {
  const keys = keysOf(model)
  const index = indexShapeKeys(keys.map((k) => k.name))
  const face = keys.filter((k) => isFaceShapeName(k.name)).length
  const bones = faceRigMode(model) === 'bones'
  return { total: keys.length, face, canonical: new Set(index.keys()), bones, hasFace: face > 0 || bones }
}

// Which the expressions will drive for `target` (see above): 'shapes', 'bones' or null (nothing to drive).
export function faceTargetFor(target = 'auto', model = getCurrentModel()) {
  const info = describeFaceKeys(model)
  if (target === 'bones') return info.bones ? 'bones' : null
  if (target === 'shapes') return info.total ? 'shapes' : null
  return info.face ? 'shapes' : info.bones ? 'bones' : info.total ? 'shapes' : null
}

// ---- Bone faces ----
function applyFaceBones(model, entry, { strength, mode, onChange }) {
  const data = entry?.data || {}
  const { values, matched, missing } = resolveExpression(data.values || {}, FACE_SHAPE_NAMES)
  const isNeutral = !Object.keys(data.values || {}).length
  if (!values.size && !isNeutral) {
    throw new Error(`“${entry?.name || 'This expression'}” has nothing the face bones can do (it was saved from other shape keys).`)
  }
  const s = Math.max(0, Math.min(1.5, Number(strength)))
  const mix = mode === 'add' ? { ...(readFaceRigBoneValues(model) || {}) } : {}
  for (const [name, v] of values) mix[name] = (mix[name] || 0) + v * s
  const quats = faceRigBoneQuats(model, mix)
  beginBonesAdjust(faceRigBoneNames(model))
  setBonesLive(quats)
  endBonesAdjust() // one undo step, in the pose's own undo
  requestRender()
  onChange?.()
  return { matched, applied: values.size, missing }
}

function snapshot(keys) {
  return keys.map((k) => [k, readShapeKey(k)])
}
function restore(snap) {
  for (const [k, v] of snap) writeShapeKey(k, v)
  useStore.getState().bumpShapeKeyVersion?.() // the shape-key sliders show the restored values
  requestRender()
}

// Apply an expression: `entry.data.values` (canonical ARKit-style names) and optional `entry.data.raw` (exact names).
//   strength  0..1.5   how strongly
//   mode      'replace' resets the other face shape keys to 0; 'add' layers it on top of the current face
// Resolves { matched, applied, missing }.
export function applyFaceEntry(entry, { strength = 1, mode = 'replace', target = 'auto', onChange } = {}) {
  const model = getCurrentModel()
  if (!model) throw new Error('Load a character first.')
  const drive = faceTargetFor(target, model)
  if (!drive) throw new Error(NO_FACE_MESSAGE)
  if (drive === 'bones') return applyFaceBones(model, entry, { strength, mode, onChange })
  const keys = keysOf(model)
  const byName = new Map(keys.map((k) => [k.name, k]))
  const data = entry?.data || {}
  const { values, matched, missing } = resolveExpression(data.values || {}, keys.map((k) => k.name), { whole: data.whole })
  for (const [name, v] of Object.entries(data.raw || {})) if (byName.has(name)) values.set(name, Math.max(values.get(name) ?? 0, v))
  const isNeutral = !Object.keys(data.values || {}).length && !Object.keys(data.raw || {}).length
  if (!values.size && !isNeutral) {
    throw new Error(`None of “${entry?.name || 'this expression'}”’s face shapes are on this character. Use Tools → Face Rigger to add them.`)
  }
  const before = snapshot(keys)
  const s = Math.max(0, Math.min(1.5, Number(strength)))
  let applied = 0
  for (const k of keys) {
    const target = values.get(k.name)
    if (target !== undefined) {
      const v = target * s
      writeShapeKey(k, mode === 'add' ? readShapeKey(k) + v : v)
      applied++
    } else if (mode === 'replace' && isFaceShapeName(k.name)) {
      writeShapeKey(k, 0)
    }
  }
  const after = snapshot(keys)
  pushSceneHistory(() => { restore(before); onChange?.() }, () => { restore(after); onChange?.() })
  requestRender()
  onChange?.()
  return { matched, applied, missing }
}

export const NO_FACE_MESSAGE = 'This character has no face rig: no face shape keys and no face bones. Use Tools → Face Rigger to give it one.'

// Set every recognised face shape key (or face bone) back to neutral (one undo step).
export function resetFace(onChange, target = 'auto') {
  return applyFaceEntry({ name: 'Neutral', data: { values: {} } }, { mode: 'replace', onChange, target })
}

// The character's face values right now, canonical where the name is known: { values, raw }.
export function captureFace(model = getCurrentModel(), target = 'auto') {
  if (faceTargetFor(target, model) === 'bones') return { values: readFaceRigBoneValues(model) || {}, raw: {} }
  const current = new Map()
  for (const k of keysOf(model)) {
    const c = canonicalShapeName(k.name)
    if (c || readShapeKey(k) > 0.001) current.set(k.name, readShapeKey(k))
  }
  return captureCanonical(current)
}

export async function saveCurrentFace(name, category, target = 'auto') {
  if (!getCurrentModel()) throw new Error('Load a character first.')
  if (!faceTargetFor(target)) throw new Error(NO_FACE_MESSAGE)
  const { values, raw } = captureFace(getCurrentModel(), target)
  if (!Object.keys(values).length && !Object.keys(raw).length) {
    throw new Error('The face is neutral: set some shape keys or face bones (or apply an expression and adjust it) before saving.')
  }
  const type = cleanTypeName(category)
  return putEntry({
    kind: 'face',
    name: String(name || '').trim().slice(0, 60) || 'My expression',
    ...(type ? { category: type } : {}),
    data: { values, raw },
  })
}
