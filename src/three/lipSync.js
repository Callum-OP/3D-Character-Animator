import { useStore } from '../store.js'
import { getCurrentModel } from './scene.js'
import { FACE_PRESETS, resolveExpression } from './faceExpressions.js'
import { faceTargetFor, NO_FACE_MESSAGE } from './faceActions.js'
import { FACE_SHAPE_NAMES } from './faceRigMath.js'
import { faceRigMode, faceRigBoneQuats, ownFaceBones, ownFaceBonePose } from './faceRig.js'
import { collectShapeKeys } from '../panels/ShapeKeyPickerUtils.js'
import { prepareEditing, commitEditedKeys, readShownAndReference } from './keyPosition.js'
import { isClipKeysAdopted, pause } from './animation.js'
import { recordDiscreteKeyframeEdit } from './keyframeHistory.js'
import { getAudioBuffer } from './audioTrack.js'
import { VISEMES, analyseSpeech, mouthShapes, shapesAt } from './lipSyncAnalysis.js'

// ---------------------------------------------------------------------------
// Lip sync, part 2: the sound track's speech as ordinary mouth keys on the active character.
//
// The keys go where the character's face is driven from: its face shape keys, or its face bones. Each one is marked
// `lip: true`, so running it again (another recording, start time, strength) replaces its own keys, wherever they
// are. While the recording runs the mouth belongs to the lip sync, so other mouth keys in that stretch make way;
// eyes, brows, body and everything before and after it are left alone.
// ---------------------------------------------------------------------------

const PRESET_OF = Object.fromEntries(VISEMES.map((v) => [v, FACE_PRESETS.find((p) => p.id === `v-${v}`)]))
const EPS = 1e-6

// Keep only the samples a straight line between their neighbours would not already give (Ramer-Douglas-Peucker).
// rows: arrays of numbers, one per time. Returns the indexes to keep.
export function essentialSamples(times, rows, tolerance) {
  if (rows.length <= 2) return rows.map((_, i) => i)
  const keep = new Set([0, rows.length - 1])
  const stack = [[0, rows.length - 1]]
  while (stack.length) {
    const [from, to] = stack.pop()
    let worst = tolerance
    let at = -1
    for (let i = from + 1; i < to; i++) {
      const f = (times[i] - times[from]) / (times[to] - times[from])
      for (let k = 0; k < rows[i].length; k++) {
        const off = Math.abs(rows[i][k] - (rows[from][k] + (rows[to][k] - rows[from][k]) * f))
        if (off > worst) {
          worst = off
          at = i
        }
      }
    }
    if (at >= 0) {
      keep.add(at)
      stack.push([from, at], [at, to])
    }
  }
  return [...keep].sort((a, b) => a - b)
}

// The moments to key: every frame of the animation (at least 20 a second, or a low frame rate would miss closures)
// while the recording runs, ending with the mouth at rest.
export function keyTimes(start, duration, fps) {
  const rate = fps * Math.max(1, Math.ceil(20 / fps))
  const first = Math.floor(start * rate + EPS)
  const last = Math.ceil((start + duration) * rate - EPS)
  return Array.from({ length: Math.max(2, last - first + 1) }, (_, i) => (first + i) / rate)
}

// An existing track with new lip keys put in: older lip keys go, and so does anything else inside the stretch.
export function mergeLipKeys(existing, lipKeys, from, to) {
  const kept = (existing || []).filter((k) => !k.lip && (k.time < from - EPS || k.time > to + EPS))
  return [...kept, ...lipKeys].sort((a, b) => a.time - b.time)
}

// animData without any lip sync keys (the same object when it had none).
export function withoutLipKeys(animData) {
  let changed = false
  const strip = (byName) => {
    const out = {}
    for (const [name, keys] of Object.entries(byName || {})) {
      const kept = (keys || []).filter((k) => !k.lip)
      if (kept.length !== (keys || []).length) changed = true
      if (kept.length) out[name] = kept
    }
    return out
  }
  const tracks = strip(animData.tracks)
  const morphs = {}
  for (const [mesh, byName] of Object.entries(animData.morphs || {})) {
    const kept = strip(byName)
    if (Object.keys(kept).length) morphs[mesh] = kept
  }
  return changed ? { ...animData, tracks, morphs } : animData
}

// How many lip sync keys there are.
export function countLipKeys(animData) {
  let count = 0
  const add = (byName) => { for (const keys of Object.values(byName || {})) for (const k of keys || []) if (k.lip) count++ }
  add(animData?.tracks)
  for (const byName of Object.values(animData?.morphs || {})) add(byName)
  return count
}

// In speech the jaw is slow and the lips are quick: it drifts along at about the height of the syllables while the lips
// close and part. Opened and shut with every sound it chattered. So the jaw follows a smoothed line, and where the lips
// must meet (M, B, P) mouthClose brings them together over it. Only for a face that has a real mouthClose shape;
// otherwise the jaw is what closes the mouth. Returns one { jaw, close } (0..1) per time.
const JAW_SLOWNESS = 0.07 // seconds
export function jawAndLips(times, weights, strength = 1) {
  const at = (w) => VISEMES.reduce((sum, v) => sum + w[v] * (PRESET_OF[v].values.jawOpen || 0), 0)
  const last = weights.length - 1
  const raw = weights.map((w, i) => (i === 0 || i === last ? 0 : at(w)))
  return weights.map((w, i) => {
    if (i === 0 || i === last) return { jaw: 0, close: 0 }
    let sum = 0
    let total = 0
    const add = (j) => {
      const k = Math.exp(-(((times[j] - times[i]) / JAW_SLOWNESS) ** 2) / 2)
      sum += raw[j] * k
      total += k
      return k > 0.01
    }
    add(i)
    for (let j = i - 1; j >= 0 && add(j); j--);
    for (let j = i + 1; j <= last && add(j); j++);
    const jaw = Math.max(0, Math.min(1, (sum / total) * strength))
    return { jaw, close: jaw * Math.min(1, w.mbp || 0) }
  })
}
// The shape keys that open the jaw and that close the lips over it, or null when the face has not got both.
function jawAndCloseNames(names) {
  const find = (shape) => [...resolveExpression({ [shape]: 1 }, names).values.keys()]
  const close = find('mouthClose').filter((n) => /mouth[\s_.-]*close/i.test(n))
  const jaw = find('jawOpen')
  return close.length && jaw.length ? { jaw, close } : null
}

// Mouth keys for shape keys: { shapeKeyName: [{ time, value, lip }] }.
export function shapeKeyLipTracks(names, times, weights, strength) {
  const perViseme = VISEMES.map((v) => resolveExpression(PRESET_OF[v].values, names, { whole: PRESET_OF[v].whole }).values)
  const used = new Set(perViseme.flatMap((m) => [...m.keys()]))
  const slow = jawAndCloseNames(names)
  const mouth = slow && jawAndLips(times, weights, strength)
  const out = {}
  for (const name of used) {
    const rows = weights.map((w, i) => {
      if (slow?.jaw.includes(name)) return [mouth[i].jaw]
      if (slow?.close.includes(name)) return [mouth[i].close]
      if (i === 0 || i === weights.length - 1) return [0]
      let sum = 0
      VISEMES.forEach((v, k) => { sum += w[v] * (perViseme[k].get(name) || 0) })
      return [Math.max(0, Math.min(1, sum * strength))]
    })
    if (!rows.some(([v]) => v > 0.01)) continue
    out[name] = essentialSamples(times, rows, 0.015).map((i) => ({ time: times[i], value: rows[i][0], lip: true }))
  }
  return out
}

// Mouth keys for face bones: { boneName: [{ time, quat, pos?, lip }] }. poseOf(values) → { bone: { q, p? } }.
export function boneLipTracks(poseOf, shapeNames, times, weights, strength) {
  const perViseme = VISEMES.map((v) => resolveExpression(PRESET_OF[v].values, shapeNames).values)
  const slow = jawAndCloseNames(shapeNames)
  const mouth = slow && jawAndLips(times, weights, strength)
  const poses = weights.map((w, i) => {
    const values = {}
    if (i > 0 && i < weights.length - 1) {
      VISEMES.forEach((v, k) => {
        for (const [name, amount] of perViseme[k]) values[name] = (values[name] || 0) + w[v] * amount * strength
      })
      for (const name of Object.keys(values)) values[name] = Math.min(1, values[name])
      if (slow) {
        for (const name of slow.jaw) values[name] = mouth[i].jaw
        for (const name of slow.close) values[name] = mouth[i].close
      }
    }
    return poseOf(values)
  })
  const out = {}
  for (const name of Object.keys(poses[0] || {})) {
    const rest = poses[0][name]
    // The same way round throughout, so the values between two keys can be compared.
    const quats = poses.map((p) => {
      const q = p[name].q
      return q.reduce((s, v, i) => s + v * rest.q[i], 0) < 0 ? q.map((v) => -v) : q
    })
    const spread = (rows, from) => rows.reduce((m, r) => Math.max(m, ...r.map((v, i) => Math.abs(v - from[i]))), 0)
    const turns = spread(quats, rest.q) > 1e-4
    const slide = rest.p ? spread(poses.map((p) => p[name].p), rest.p) : 0
    const slides = slide > 1e-7
    if (!turns && !slides) continue
    // Positions are put on the same scale as the turns, so one tolerance suits both.
    const rows = poses.map((p, i) => [...quats[i], ...(slides ? p[name].p.map((v) => (v / slide) * 0.1) : [])])
    out[name] = essentialSamples(times, rows, 0.0015).map((i) => ({
      time: times[i],
      quat: [...quats[i]],
      ...(slides ? { pos: [...poses[i][name].p] } : {}),
      lip: true,
    }))
  }
  return out
}

const readings = new WeakMap() // AudioBuffer -> analysis

function bonePoser(model) {
  if (faceRigMode(model) === 'bones') {
    return {
      names: FACE_SHAPE_NAMES,
      poseOf: (values) => Object.fromEntries(Object.entries(faceRigBoneQuats(model, values)).map(([name, q]) => [name, { q }])),
    }
  }
  const fit = ownFaceBones(model)
  return fit ? { names: fit.shapes, poseOf: (values) => ownFaceBonePose(fit, values) } : null
}

// Put new keys into the editor and show them. A clip that is only being played becomes editable keys first, the same
// way Key position does it (the clip itself is not changed).
export function editKeys(change, minDuration = 0) {
  const st = useStore.getState
  if (st().playback === 'playing') {
    pause()
    st().setPlayback('paused')
  }
  const time = st().currentTime || 0
  const prep = prepareEditing({ reference: readShownAndReference(time).reference })
  if (!prep) return null
  const length = Math.max(prep.editDuration, minDuration)
  // Keys and length in one change, so one undo puts both back.
  recordDiscreteKeyframeEdit(() => useStore.setState((s) => ({ animData: change(s.animData), animDuration: length })))
  const { loop, speed } = st()
  commitEditedKeys({ time, loop, speed, clipName: prep.clipName, adopted: prep.adopted, editDuration: length })
  return { ...prep, extended: length > prep.editDuration + EPS, length }
}

// Work out the mouth for the scene's sound track and key it on the active character.
// Resolves { keys, drive, bakedFrom, keptAs, extended, length }.
export async function generateLipSync({ strength = 1, smoothness = 0.35 } = {}) {
  const model = getCurrentModel()
  if (!model) throw new Error('Load a character first.')
  const { audioTrack: track, faceTarget } = useStore.getState()
  if (!track) throw new Error('Import a sound first.')
  const drive = faceTargetFor(faceTarget || 'auto', model)
  if (!drive) throw new Error(NO_FACE_MESSAGE)
  const buffer = await getAudioBuffer(track)
  await new Promise((resolve) => setTimeout(resolve, 0)) // let "Listening…" show before the heavy part
  let reading = readings.get(buffer)
  if (!reading) {
    const channels = Array.from({ length: buffer.numberOfChannels }, (_, i) => buffer.getChannelData(i))
    reading = analyseSpeech(channels, buffer.sampleRate)
    readings.set(buffer, reading)
  }
  if (reading.silent) throw new Error('This recording is silent, so there is nothing to lip sync.')
  if (getCurrentModel() !== model) throw new Error('The character changed while the sound was being analysed. Try again.')
  if (useStore.getState().audioTrack?.file !== track.file) throw new Error('The sound changed while it was being analysed. Try again.')

  const start = useStore.getState().audioTrack.start
  const shapes = mouthShapes(reading, { smoothness })
  const times = keyTimes(start, buffer.duration, useStore.getState().animFps || 24)
  const weights = times.map((t) => shapesAt(shapes, t - start))
  const from = times[0]
  const to = times[times.length - 1]

  let change
  if (drive === 'shapes') {
    const byName = shapeKeyLipTracks(collectShapeKeys(model.meshes).map((k) => k.name), times, weights, strength)
    if (!Object.keys(byName).length) throw new Error('This character has no mouth shape keys that lip sync can use. Use Tools → Face Rigger to add them.')
    change = (animData) => {
      const clean = withoutLipKeys(animData)
      const morphs = { ...(clean.morphs || {}) }
      model.meshes.forEach((mesh, index) => {
        for (const [name, keys] of Object.entries(byName)) {
          if (mesh.morphTargetDictionary?.[name] == null) continue
          morphs[index] = { ...(morphs[index] || {}), [name]: mergeLipKeys(morphs[index]?.[name], keys, from, to) }
        }
      })
      return { ...clean, morphs }
    }
  } else {
    const poser = bonePoser(model)
    const byName = poser ? boneLipTracks(poser.poseOf, poser.names, times, weights, strength) : {}
    if (!Object.keys(byName).length) throw new Error('This character’s face bones cannot move its mouth.')
    change = (animData) => {
      const clean = withoutLipKeys(animData)
      const tracks = { ...(clean.tracks || {}) }
      for (const [name, keys] of Object.entries(byName)) tracks[name] = mergeLipKeys(tracks[name], keys, from, to)
      return { ...clean, tracks }
    }
  }
  const done = editKeys(change, to)
  if (!done) throw new Error('This clip could not be turned into keyframes.')
  return {
    keys: countLipKeys(useStore.getState().animData),
    drive,
    bakedFrom: done.fromBake ? done.clipName : null,
    keptAs: done.keptAs,
    extended: done.extended,
    length: done.length,
  }
}

// The lip sync keys that belong to what is on screen (0 while another clip plays).
export function shownLipKeys(s = useStore.getState()) {
  if (s.playbackSource === 'clip' && !isClipKeysAdopted(s.activeClipName)) return 0
  return countLipKeys(s.animData)
}

export function removeLipSync() {
  if (!shownLipKeys()) return false
  return !!editKeys(withoutLipKeys)
}
