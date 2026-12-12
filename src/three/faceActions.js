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
// Face bones cannot be read back exactly (several shapes can make much the same move), so the values last set on them
// are kept with the character, with the pose they made: while the bones still hold that pose, those are the face's
// values; once something else moved them (posing, undo, a clip), they are read back from the bones instead.
function bonePoseSig(model, names) {
  const set = new Set(names)
  const out = []
  for (const b of model.bones) if (set.has(b.name)) out.push(...b.quaternion.toArray(), ...b.position.toArray())
  return out
}
function rememberBoneValues(model, names, values) {
  model.__faceBoneValues = { names, values: { ...values }, sig: bonePoseSig(model, names) }
}
function recallBoneValues(model, names, read) {
  const m = model.__faceBoneValues
  if (m && m.names.length === names.length && m.names.every((n, i) => n === names[i])) {
    const sig = bonePoseSig(model, names)
    if (sig.length === m.sig.length && sig.every((v, i) => Math.abs(v - m.sig[i]) < 1e-6)) return { ...m.values }
  }
  return read()
}
function faceRigBoneValuesNow(model) {
  return recallBoneValues(model, faceRigBoneNames(model), () => readFaceRigBoneValues(model) || {})
}
function ownFaceBoneValuesNow(model, fit) {
  return recallBoneValues(model, fit.used, () => readOwnFaceBoneValues(model, fit))
}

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
  const current = faceRigBoneValuesNow(model)
  const mix = mode === 'add' ? { ...current } : layer.keeps(current)
  for (const [name, v] of values) mix[name] = (mix[name] || 0) + v * s
  const quats = faceRigBoneQuats(model, mix)
  if (history) beginBonesAdjust(faceRigBoneNames(model))
  setBonesLive(quats)
  rememberBoneValues(model, faceRigBoneNames(model), mix)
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
  const current = ownFaceBoneValuesNow(model, fit)
  const mix = mode === 'add' ? { ...current } : layer.keeps(current)
  for (const [name, v] of values) mix[name] = (mix[name] || 0) + v * s
  if (history) beginBonesAdjust(fit.used)
  setBonesLive(ownFaceBonePose(fit, mix))
  rememberBoneValues(model, fit.used, mix)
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
      const current = ownFaceBoneValuesNow(model, fit)
      const mix = mode === 'add' ? { ...current } : layer.keeps(current)
      for (const [name, v] of r.values) mix[name] = (mix[name] || 0) + v * s
      setBonesLive(ownFaceBonePose(fit, mix))
      rememberBoneValues(model, fit.used, mix)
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
    if (faceRigMode(model) === 'bones') return { values: faceRigBoneValuesNow(model), raw: {} }
    const fit = ownFaceBones(model)
    return { values: fit ? ownFaceBoneValuesNow(model, fit) : {}, raw: {} }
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
    for (const [k, v] of Object.entries(ownFaceBoneValuesNow(model, fit))) if (!have.has(k) && !(k in out.values)) out.values[k] = v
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

// ---- Face sliders: one slider per face shape, on shape keys or on face bones ----
// Shape keys: one slider per face shape key (by its own name; every mesh with that name moves). Face bones (the Face
// Rigger's or the character's own): one slider per ARKit shape they can make, turning the bones the way the expressions
// do. Each drag is one undo step (beginFaceSliders … endFaceSliders).
export const FACE_SLIDER_GROUPS = ['Brows', 'Eyes', 'Looking', 'Cheeks & nose', 'Jaw', 'Mouth', 'Tongue', 'Whole expressions', 'Other']
const GROUP_RULES = [['Brows', /^brow/], ['Looking', /^eyeLook/], ['Eyes', /^eye/], ['Cheeks & nose', /^(cheek|nose)/], ['Jaw', /^jaw/], ['Mouth', /^mouth/], ['Tongue', /^tongue/]]
const PART_WORDS = new Set(['mouth', 'brow', 'cheek', 'nose', 'jaw', 'tongue', 'eye'])

export function faceSliderGroup(canon) {
  if (!canon) return 'Other'
  if (canon.startsWith('expr:') || canon.startsWith('preset:')) return 'Whole expressions'
  for (const [g, re] of GROUP_RULES) if (re.test(canon)) return g
  return 'Other'
}

// "mouthSmileLeft" → "Smile L", "eyeBlink:both" → "Blink (both)", "jawLeft" → "Left" (a way the jaw moves, not a side);
// whole expressions and unknown names as they are.
const DIRECTION_SHAPES = new Set(['jawLeft', 'jawRight', 'mouthLeft', 'mouthRight'])
export function faceSliderLabel(canon, raw = canon) {
  if (!canon || canon.startsWith('expr:') || canon.startsWith('preset:')) return raw
  let [base, side] = canon.split(':')
  const sided = !DIRECTION_SHAPES.has(base) && base.match(/^(.+?)(Left|Right)$/)
  if (sided) {
    base = sided[1]
    side = sided[2] === 'Left' ? 'L' : 'R'
  }
  const words = base.replace(/([A-Z])/g, ' $1').toLowerCase().trim().split(/\s+/)
  if (words.length > 1 && PART_WORDS.has(words[0])) words.shift()
  if (side === 'both') words.push('(both)')
  else if (side === 'L' || side === 'R') words.push(side)
  const s = words.join(' ')
  return s.charAt(0).toUpperCase() + s.slice(1)
}

// Which side of the face a shape is for: { pair: the shape without its side, side: 'L' | 'R' | null }. Shapes with a
// left and a right (smile, blink, brow down …) pair up, so one slider can move both.
export function faceSliderSide(canon) {
  if (!canon) return { pair: null, side: null }
  const [base, tag] = canon.split(':')
  if (tag === 'L' || tag === 'R') return { pair: base, side: tag }
  const m = !DIRECTION_SHAPES.has(base) && base.match(/^(.+?)(Left|Right)$/)
  if (m) return { pair: m[1], side: m[2] === 'Left' ? 'L' : 'R' }
  return { pair: null, side: null }
}

const SHAPE_ORDER = new Map(FACE_SHAPE_NAMES.map((n, i) => [n, i]))
const sliderSort = (a, b) =>
  FACE_SLIDER_GROUPS.indexOf(a.group) - FACE_SLIDER_GROUPS.indexOf(b.group) ||
  (SHAPE_ORDER.get(a.canon) ?? 1e6) - (SHAPE_ORDER.get(b.canon) ?? 1e6) ||
  a.label.localeCompare(b.label)

// The active character's face sliders: { drive: 'shapes' | 'bones' | null, items: [{ id, canon, label, group, value }] }.
// id is the shape key's name (shapes) or the ARKit name (bones).
export function faceSliders(target = 'auto', model = getCurrentModel()) {
  const drive = model ? faceTargetFor(target, model) : null
  if (!drive) return { drive: null, items: [] }
  let items
  if (drive === 'shapes') {
    items = keysOf(model)
      .map((k) => [k, canonicalShapeName(k.name)])
      .filter(([, canon]) => canon)
      .map(([k, canon]) => ({ id: k.name, canon, label: faceSliderLabel(canon, k.name), group: faceSliderGroup(canon), value: readShapeKey(k) }))
  } else {
    const own = faceRigMode(model) !== 'bones'
    const fit = own ? ownFaceBones(model) : null
    const names = own ? fit?.shapes || [] : FACE_SHAPE_NAMES
    const values = (own ? fit && ownFaceBoneValuesNow(model, fit) : faceRigBoneValuesNow(model)) || {}
    items = names.map((n) => ({ id: n, canon: n, label: faceSliderLabel(n), group: faceSliderGroup(n), value: values[n] || 0 }))
  }
  return { drive, items: items.sort(sliderSort) }
}

// Start a slider change: what to undo to, and (bones) the face's values to change one of.
export function beginFaceSliders(target = 'auto') {
  const model = getCurrentModel()
  const drive = model ? faceTargetFor(target, model) : null
  if (!drive) return null
  const session = { model, drive, before: faceSnapshot(model), base: null, fit: null }
  if (drive === 'bones') {
    if (faceRigMode(model) === 'bones') session.base = faceRigBoneValuesNow(model)
    else {
      session.fit = ownFaceBones(model)
      session.base = session.fit ? ownFaceBoneValuesNow(model, session.fit) : {}
    }
  }
  return session
}

// Set one slider (0…1) now, without an undo step.
export function setFaceSliderLive(session, id, value) {
  if (!session) return
  const v = Math.max(0, Math.min(1, Number(value) || 0))
  const { model } = session
  if (session.drive === 'shapes') {
    const key = keysOf(model).find((k) => k.name === id)
    if (key) writeShapeKey(key, v)
  } else {
    session.base[id] = v
    if (session.fit) {
      setBonesLive(ownFaceBonePose(session.fit, session.base))
      rememberBoneValues(model, session.fit.used, session.base)
    } else {
      const quats = faceRigBoneQuats(model, session.base)
      if (quats) setBonesLive(quats)
      rememberBoneValues(model, faceRigBoneNames(model), session.base)
    }
  }
  requestRender()
}

// Finish: one undo step for everything since beginFaceSliders (nothing if it did not change).
export function endFaceSliders(session, onChange) {
  if (session) commitGaze(session.before, onChange)
}
