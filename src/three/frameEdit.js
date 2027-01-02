import { useStore } from '../store.js'
import { prepareEditing, commitEditedKeys, readShownAndReference, sampleBoneKeys, sampleRootKeys } from './keyPosition.js'
import { settleKeysAt } from './animation.js'
import { recordDiscreteKeyframeEdit } from './keyframeHistory.js'

// Frame tools: Insert frame before / after the current frame, Delete the current frame.
// They work on whole frames of the timeline (every bone, the character's position, shape keys, objects):
//   insert   opens a one-frame gap, and fills the new frame with the pose the animation already had
//            there, so it is a real frame you can pose — not an empty hole
//   delete   removes the frame and closes the gap, so the animation gets one frame shorter
// A clip that is only being played is turned into keys first (the clip itself is not touched).

const EPS = 1e-6

function mapEachKeyList(animData, fn) {
  const tracks = {}
  for (const [name, keys] of Object.entries(animData.tracks || {})) tracks[name] = fn(keys)
  const meshes = {}
  for (const [idx, keys] of Object.entries(animData.meshes || {})) meshes[idx] = fn(keys)
  const cameras = {}
  for (const [name, keys] of Object.entries(animData.cameras || {})) cameras[name] = fn(keys)
  const lights = {}
  for (const [name, keys] of Object.entries(animData.lights || {})) lights[name] = fn(keys)
  const morphs = {}
  for (const [idx, byName] of Object.entries(animData.morphs || {})) {
    morphs[idx] = {}
    for (const [morph, keys] of Object.entries(byName || {})) morphs[idx][morph] = fn(keys || [])
  }
  return {
    ...animData,
    tracks,
    root: fn(animData.root || []),
    meshes,
    cameras,
    lights,
    cuts: fn(animData.cuts || []),
    morphs,
  }
}

// Move every key at/after `from` by `delta` seconds (`inclusive`: keys exactly at `from` move too).
export function shiftKeys(animData, from, delta, inclusive) {
  const moves = (k) => (inclusive ? k.time > from - EPS : k.time > from + EPS)
  return mapEachKeyList(animData, (keys) => keys.map((k) => (moves(k) ? { ...k, time: k.time + delta } : k)))
}

export function removeKeysAt(animData, time) {
  const next = mapEachKeyList(animData, (keys) => keys.filter((k) => Math.abs(k.time - time) > EPS))
  for (const name of Object.keys(next.tracks)) if (!next.tracks[name].length) delete next.tracks[name]
  return next
}

export function deleteFrameKeys(animData, time, frame) {
  const next = mapEachKeyList(animData, (keys) => keys
    .filter((key) => key.time < time - EPS || key.time >= time + frame - EPS)
    .map((key) => key.time >= time + frame - EPS ? { ...key, time: Math.max(0, key.time - frame) } : key))
  for (const name of Object.keys(next.tracks)) if (!next.tracks[name].length) delete next.tracks[name]
  return next
}

// Give every animated bone (and the character's position) a key at `time` holding what it already plays
// there, so the frame can be posed on its own.
export function fillFrameAt(animData, time) {
  const tracks = {}
  for (const [name, keys] of Object.entries(animData.tracks || {})) {
    if (keys.some((k) => Math.abs(k.time - time) <= EPS)) {
      tracks[name] = keys
      continue
    }
    const at = sampleBoneKeys(keys, time)
    const key = { time, quat: at.quat }
    if (at.pos) key.pos = at.pos
    tracks[name] = [...keys, key].sort((x, y) => x.time - y.time)
  }
  let root = animData.root || []
  if (root.length && !root.some((k) => Math.abs(k.time - time) <= EPS)) {
    const at = sampleRootKeys(root, time)
    root = [...root, { time, pos: at.pos, quat: at.quat }].sort((x, y) => x.time - y.time)
  }
  return { ...animData, tracks, root }
}

function lastKeyTime(animData) {
  let max = 0
  const eat = (keys) => keys.forEach((k) => (max = Math.max(max, k.time)))
  mapEachKeyList(animData, (keys) => {
    eat(keys)
    return keys
  })
  return max
}

const st = () => useStore.getState()

// op: 'before' | 'after' | 'delete'. Returns { time, frames, keptAs } or null.
export function editFrame(op, { time, preserveMotion = true, loop, speed } = {}) {
  const fps = st().animFps || 24
  const frame = 1 / fps
  const t = Math.max(0, Math.round(time * fps) / fps)

  const { reference } = readShownAndReference(t)
  const prep = prepareEditing({ preserveMotion, reference })
  if (!prep) return null
  const { keptAs, adopted, clipName, editDuration } = prep
  // Inserting a frame keys the whole body there: keep what the limbs play on either side (see poseHold.js).
  const data = op === 'delete' ? prep.data : { ...prep.data, tracks: settleKeysAt(prep.data.tracks || {}, prep.data.root, t) }

  let next
  let landOn = t
  let duration
  if (op === 'after') {
    next = fillFrameAt(shiftKeys(data, t, frame, false), t + frame)
    landOn = t + frame
    duration = editDuration + frame
  } else if (op === 'before') {
    next = fillFrameAt(shiftKeys(data, t, frame, true), t)
    duration = editDuration + frame
  } else if (op === 'delete') {
    if (editDuration - frame < 0.1 - EPS) return null // keep at least a tiny animation
    next = deleteFrameKeys(data, t, frame)
    duration = Math.max(0.1, editDuration - frame, lastKeyTime(next))
    landOn = Math.min(t, duration)
  } else {
    return null
  }
  duration = Math.max(duration, lastKeyTime(next))

  recordDiscreteKeyframeEdit(() => useStore.setState({ animData: next, animDuration: duration }))
  commitEditedKeys({ time: landOn, loop, speed, clipName, adopted, editDuration, duration })
  return { time: landOn, frames: Math.round(duration * fps), keptAs }
}
