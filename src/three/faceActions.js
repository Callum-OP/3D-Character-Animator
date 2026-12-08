import { getCurrentModel, requestRender } from './scene.js'
import { collectShapeKeys, readShapeKey, writeShapeKey } from '../panels/ShapeKeyPickerUtils.js'
import { resolveExpression, indexShapeKeys, isFaceShapeName, captureCanonical, canonicalShapeName } from './faceExpressions.js'
import { pushSceneHistory } from './sceneHistory.js'
import { cleanTypeName, putEntry } from './poseLibraryStore.js'

// ---------------------------------------------------------------------------
// Face expressions on the active character: apply a preset / saved expression, and save what the face shows now.
// Values are set by shape-key NAME on every mesh that has it (a face split into head / teeth / brows shares names),
// the same way the shape-key picker does. One apply = one undo step. "Key position" in Animate then keys the face.
// ---------------------------------------------------------------------------

function keysOf(model = getCurrentModel()) {
  return collectShapeKeys(model?.meshes)
}

// What the active character's face can do: { total, face: number of recognised face keys, canonical: Set }.
export function describeFaceKeys(model = getCurrentModel()) {
  const keys = keysOf(model)
  const index = indexShapeKeys(keys.map((k) => k.name))
  return { total: keys.length, face: keys.filter((k) => isFaceShapeName(k.name)).length, canonical: new Set(index.keys()) }
}

function snapshot(keys) {
  return keys.map((k) => [k, readShapeKey(k)])
}
function restore(snap) {
  for (const [k, v] of snap) writeShapeKey(k, v)
  requestRender()
}

// Apply an expression: `entry.data.values` (canonical ARKit-style names) and optional `entry.data.raw` (exact names).
//   strength  0..1.5   how strongly
//   mode      'replace' resets the other face shape keys to 0; 'add' layers it on top of the current face
// Resolves { matched, applied, missing }.
export function applyFaceEntry(entry, { strength = 1, mode = 'replace', onChange } = {}) {
  const model = getCurrentModel()
  if (!model) throw new Error('Load a character first.')
  const keys = keysOf(model)
  if (!keys.length) throw new Error('This character has no shape keys. Use Tools → Face Rigger to give it a face rig.')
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

// Set every recognised face shape key back to 0 (one undo step).
export function resetFace(onChange) {
  return applyFaceEntry({ name: 'Neutral', data: { values: {} } }, { mode: 'replace', onChange })
}

// The character's face values right now, canonical where the name is known: { values, raw }.
export function captureFace(model = getCurrentModel()) {
  const current = new Map()
  for (const k of keysOf(model)) {
    const c = canonicalShapeName(k.name)
    if (c || readShapeKey(k) > 0.001) current.set(k.name, readShapeKey(k))
  }
  return captureCanonical(current)
}

export async function saveCurrentFace(name, category) {
  if (!getCurrentModel()) throw new Error('Load a character first.')
  const { values, raw } = captureFace()
  if (!Object.keys(values).length && !Object.keys(raw).length) {
    throw new Error('The face is neutral: set some shape keys (or apply an expression and adjust it) before saving.')
  }
  const type = cleanTypeName(category)
  return putEntry({
    kind: 'face',
    name: String(name || '').trim().slice(0, 60) || 'My expression',
    ...(type ? { category: type } : {}),
    data: { values, raw },
  })
}
