import { getCurrentModel, requestRender } from './scene.js'
import { collectShapeKeys, readShapeKey, writeShapeKey } from '../panels/ShapeKeyPickerUtils.js'
import { resolveExpression, indexShapeKeys, isFaceShapeName, captureCanonical, canonicalShapeName, isGazeName, gazeValues, gazeOf } from './faceExpressions.js'
import { pushSceneHistory } from './sceneHistory.js'
import { useStore } from '../store.js'
import { cleanTypeName, putEntry } from './poseLibraryStore.js'
import { faceRigMode, faceRigBoneQuats, faceRigBoneNames, readFaceRigBoneValues, ownFaceBones, mayHaveOwnFaceBones, ownFaceBonePose, readOwnFaceBoneValues } from './faceRig.js'
import { FACE_SHAPE_NAMES } from './faceRigMath.js'
import { setBonesLive, beginBonesAdjust, endBonesAdjust } from './posing.js'

// ---------------------------------------------------------------------------
// Face expressions on the active character: apply a preset / saved expression, and save what the face shows now.
// Values are set by shape-key NAME on every mesh that has it (a face split into head / teeth / brows shares names),
// the same way the shape-key picker does. One apply = one undo step. "Key position" in Animate then keys the face.
//
// A character rigged with the Face Rigger's BONES has no face shape keys: there the same expressions turn its face
// bones instead (see faceRig.js faceRigBoneQuats). So does a character with face bones of its own (a game face rig,
// eye / teeth / tongue bones), whatever they are called (faceRig.js ownFaceBones); with face shape keys as well, its
// bones do the parts of an expression the shape keys have nothing for (where the eyes look, say). `target` picks which, when a character has both:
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
  const bones = faceRigMode(model) === 'bones' || mayHaveOwnFaceBones(model)
  return { total: keys.length, face, canonical: new Set(index.keys()), bones, hasFace: face > 0 || bones }
}

// Which the expressions will drive for `target` (see above): 'shapes', 'bones' or null (nothing to drive).
export function faceTargetFor(target = 'auto', model = getCurrentModel()) {
  const info = describeFaceKeys(model)
  if (target === 'bones') return info.bones ? 'bones' : null
  if (target === 'shapes') return info.total ? 'shapes' : null
  return info.face ? 'shapes' : info.bones ? 'bones' : info.total ? 'shapes' : null
}

// ---- Layers: the face, and where the eyes look ----
// An entry with data.layer 'eyes' (an eye pose) only moves the eyes. Any other entry leaves the eyes where they are,
// unless it sets them itself or keepGaze is off (Neutral from "Reset face"). Returns { values (the entry's values
// for its layer), touches(name): whether a replace may reset that shape, keeps(current): the current values the
// replace leaves in place }.
function layerOf(data, keepGaze = true) {
  const eyesOnly = data?.layer === 'eyes'
  const all = data?.values || {}
  const values = eyesOnly ? Object.fromEntries(Object.entries(all).filter(([k]) => isGazeName(k))) : all
  const gaze = eyesOnly || !keepGaze || Object.keys(values).some((k) => isGazeName(k))
  const touches = (name) => (isGazeName(name) ? gaze : !eyesOnly)
  const keeps = (current) => Object.fromEntries(Object.entries(current || {}).filter(([k]) => !touches(k)))
  return { values, eyesOnly, touches, keeps }
}

// ---- Bone faces ----
function applyFaceBones(model, entry, opts) {
  if (faceRigMode(model) !== 'bones') return applyOwnFaceBones(model, entry, opts)
  const { strength, mode, onChange, keepGaze, history = true } = opts
  const data = entry?.data || {}
  const layer = layerOf(data, keepGaze)
  const { values, matched, missing } = resolveExpression(layer.values, FACE_SHAPE_NAMES)
  const isNeutral = !Object.keys(layer.values).length
  if (!values.size && !isNeutral) {
    throw new Error(`“${entry?.name || 'This expression'}” has nothing the face bones can do (it was saved from other shape keys).`)
  }
  const s = Math.max(0, Math.min(1.5, Number(strength)))
  const current = readFaceRigBoneValues(model) || {}
  const mix = mode === 'add' ? { ...current } : layer.keeps(current)
  for (const [name, v] of values) mix[name] = (mix[name] || 0) + v * s
  const quats = faceRigBoneQuats(model, mix)
  if (history) beginBonesAdjust(faceRigBoneNames(model))
  setBonesLive(quats)
  if (history) endBonesAdjust() // one undo step, in the pose's own undo
  requestRender()
  onChange?.()
  return { matched, applied: values.size, missing }
}

// The character's own face bones (see ownFaceBones).
function applyOwnFaceBones(model, entry, { strength, mode, onChange, keepGaze, history = true }) {
  const fit = ownFaceBones(model)
  if (!fit) throw new Error(NO_FACE_MESSAGE)
  const data = entry?.data || {}
  const layer = layerOf(data, keepGaze)
  const { values, matched, missing } = resolveExpression(layer.values, fit.shapes)
  const isNeutral = !Object.keys(layer.values).length
  if (!values.size && !isNeutral) {
    throw new Error(`“${entry?.name || 'This expression'}” has nothing this character's face bones can do.`)
  }
  const s = Math.max(0, Math.min(1.5, Number(strength)))
  const current = readOwnFaceBoneValues(model, fit)
  const mix = mode === 'add' ? { ...current } : layer.keeps(current)
  for (const [name, v] of values) mix[name] = (mix[name] || 0) + v * s
  if (history) beginBonesAdjust(fit.used)
  setBonesLive(ownFaceBonePose(fit, mix))
  if (history) endBonesAdjust()
  requestRender()
  onChange?.()
  return { matched, applied: values.size, missing }
}

// Own face bones' pose, for an undo step taken with the shape keys': [[bone, quaternion, position]].
function boneSnapshot(model, names) {
  const set = new Set(names)
  return model.bones.filter((b) => set.has(b.name)).map((b) => [b, b.quaternion.clone(), b.position.clone()])
}
function restoreBones(snap) {
  for (const [b, q, p] of snap) {
    b.quaternion.copy(q)
    b.position.copy(p)
  }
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
//   keepGaze  (default on) a replace leaves where the eyes look alone, unless the entry sets the eyes (see layerOf)
//   history   (default on) one undo step; off for live changes (the look pad), which take their step when done
// Resolves { matched, applied, missing }.
export function applyFaceEntry(entry, { strength = 1, mode = 'replace', target = 'auto', onChange, keepGaze = true, history = true } = {}) {
  const model = getCurrentModel()
  if (!model) throw new Error('Load a character first.')
  const drive = faceTargetFor(target, model)
  if (!drive) throw new Error(NO_FACE_MESSAGE)
  if (drive === 'bones') return applyFaceBones(model, entry, { strength, mode, onChange, keepGaze, history })
  const keys = keysOf(model)
  const byName = new Map(keys.map((k) => [k.name, k]))
  const data = entry?.data || {}
  const layer = layerOf(data, keepGaze)
  const resolved = resolveExpression(layer.values, keys.map((k) => k.name), layer.eyesOnly ? {} : { whole: data.whole })
  const { values } = resolved
  let { matched, missing } = resolved
  if (!layer.eyesOnly) for (const [name, v] of Object.entries(data.raw || {})) if (byName.has(name)) values.set(name, Math.max(values.get(name) ?? 0, v))
  const isNeutral = !Object.keys(layer.values).length && (layer.eyesOnly || !Object.keys(data.raw || {}).length)
  // the parts the shape keys have nothing for, on the character's own face bones (eye bones for where it looks …)
  const fit = mayHaveOwnFaceBones(model) ? ownFaceBones(model) : null
  const onBones = fit ? resolveExpression(Object.fromEntries(Object.entries(layer.values).filter(([k]) => missing.includes(k))), fit.shapes) : null
  if (!values.size && !onBones?.values.size && !isNeutral) {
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
    } else if (mode === 'replace' && isFaceShapeName(k.name) && layer.touches(k.name)) {
      writeShapeKey(k, 0)
    }
  }
  let bonesBefore = null
  let bonesAfter = null
  if (fit) {
    const r = onBones
    if (r.values.size || mode === 'replace') {
      bonesBefore = boneSnapshot(model, fit.used)
      const current = readOwnFaceBoneValues(model, fit)
      const mix = mode === 'add' ? { ...current } : layer.keeps(current)
      for (const [name, v] of r.values) mix[name] = (mix[name] || 0) + v * s
      setBonesLive(ownFaceBonePose(fit, mix))
      bonesAfter = boneSnapshot(model, fit.used)
      applied += r.values.size
      matched += r.matched
      missing = missing.filter((k) => !r.values.has(k))
    }
  }
  const after = snapshot(keys)
  if (history) {
    pushSceneHistory(
      () => { restore(before); if (bonesBefore) restoreBones(bonesBefore); onChange?.() },
      () => { restore(after); if (bonesAfter) restoreBones(bonesAfter); onChange?.() },
    )
  }
  requestRender()
  onChange?.()
  return { matched, applied, missing }
}

export const NO_FACE_MESSAGE = 'This character has no face rig: no face shape keys and no face bones. Use Tools → Face Rigger to give it one.'

// Set every recognised face shape key (or face bone) back to neutral (one undo step).
export function resetFace(onChange, target = 'auto') {
  return applyFaceEntry({ name: 'Neutral', data: { values: {} } }, { mode: 'replace', onChange, target, keepGaze: false })
}

// ---- The look pad: where the eyes look, set live while dragging, one undo step when let go ----
// Everything a face change can touch on the active character: its shape keys and its bones.
export function faceSnapshot(model = getCurrentModel()) {
  if (!model) return null
  return { keys: snapshot(keysOf(model)), bones: model.bones.map((b) => [b, b.quaternion.clone(), b.position.clone()]) }
}
function restoreFace(snap) {
  restore(snap.keys)
  restoreBones(snap.bones)
  requestRender()
}
// Both eyes looking at x (-1 their right … +1 their left), y (-1 down … +1 up), now and without an undo step.
export function setGazeLive(x, y, target = 'auto') {
  return applyFaceEntry({ name: 'Look', data: { values: gazeValues(x, y), layer: 'eyes' } }, { mode: 'replace', target, history: false })
}
// The undo step for a look set with setGazeLive, from the snapshot taken before (nothing if it did not change).
export function commitGaze(before, onChange) {
  const after = faceSnapshot()
  if (!before || !after) return
  const same = before.keys.every(([, v], i) => Math.abs(v - after.keys[i][1]) < 1e-6) && before.bones.every(([, q, p], i) => q.equals(after.bones[i][1]) && p.equals(after.bones[i][2]))
  if (same) return
  pushSceneHistory(
    () => { restoreFace(before); onChange?.() },
    () => { restoreFace(after); onChange?.() },
  )
}
// Where the active character's eyes look now: { x, y } as setGazeLive takes them.
export function readGaze(target = 'auto') {
  const model = getCurrentModel()
  if (!model || !faceTargetFor(target, model)) return { x: 0, y: 0 }
  return gazeOf(captureFace(model, target).values)
}

// The character's face values right now, canonical where the name is known: { values, raw }.
export function captureFace(model = getCurrentModel(), target = 'auto') {
  if (faceTargetFor(target, model) === 'bones') {
    if (faceRigMode(model) === 'bones') return { values: readFaceRigBoneValues(model) || {}, raw: {} }
    const fit = ownFaceBones(model)
    return { values: fit ? readOwnFaceBoneValues(model, fit) : {}, raw: {} }
  }
  const current = new Map()
  for (const k of keysOf(model)) {
    const c = canonicalShapeName(k.name)
    if (c || readShapeKey(k) > 0.001) current.set(k.name, readShapeKey(k))
  }
  const out = captureCanonical(current)
  // what the character's own face bones add (where the eyes look …), for the parts its shape keys do not have
  const fit = mayHaveOwnFaceBones(model) ? ownFaceBones(model) : null
  if (fit) {
    const have = new Set([...current.keys()].map((n) => canonicalShapeName(n)).filter(Boolean))
    for (const [k, v] of Object.entries(readOwnFaceBoneValues(model, fit))) if (!have.has(k) && !(k in out.values)) out.values[k] = v
  }
  return out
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
