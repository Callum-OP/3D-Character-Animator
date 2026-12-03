import * as THREE from 'three'
import { useStore } from '../store.js'
import {
  stop,
  scrub,
  selectEdit,
  hasActiveAction,
  bakeClipToTracks,
  updateRootMotionTrack,
  rebakeClipFromKeys,
  getClipEditKeys,
  isClipKeysAdopted,
  overlayForClip,
  captureLivePose,
  sampleDisplayedReference,
  captureRootPlacement,
  getRestBonePosition,
  getRootRestPlacement,
  setRootPlacement,
  setScratchOrigin,
} from './animation.js'
import { keepEditorKeys } from './clipSwitch.js'

// ---------------------------------------------------------------------------
// Key position — ONE rule, whatever state the clip is in.
//
// What is on screen when the user presses Key position is the clip's own
// playback PLUS whatever they changed by hand. The keys we write must be
// "what the keys already say at this time" PLUS only those hand changes.
//
//   hand change = what is on screen  −  what the same clip plays here untouched
//
// A bone nobody touched therefore keeps exactly the value its curve already has,
// no matter how that value is stored (hip travel inside Hips.position, in the
// character's own placement, in-place playback, grounded playback, …). That is
// why a no-edit Key position can no longer move, turn or twist anything.
// ---------------------------------------------------------------------------

const POS_EPS = 1e-5
const ROT_EPS = 1e-6

function samePos(a, b) {
  return !!a && !!b && Math.abs(a[0] - b[0]) <= POS_EPS && Math.abs(a[1] - b[1]) <= POS_EPS && Math.abs(a[2] - b[2]) <= POS_EPS
}

function sameQuat(a, b) {
  if (!a || !b) return false
  const dot = a[0] * b[0] + a[1] * b[1] + a[2] * b[2] + a[3] * b[3]
  return 1 - Math.abs(dot) <= ROT_EPS
}

// Value of a key list ([{ time, quat, pos? }]) at `time`: held before the first
// key and after the last, linear / slerp between — the same way the clip plays it.
export function sampleBoneKeys(keys, time) {
  if (!keys || !keys.length) return null
  const sorted = [...keys].sort((x, y) => x.time - y.time)
  let i = 0
  while (i < sorted.length - 1 && sorted[i + 1].time <= time) i++
  const k0 = sorted[i]
  const k1 = sorted[Math.min(i + 1, sorted.length - 1)]
  const span = k1.time - k0.time
  const f = span > 0 ? Math.min(1, Math.max(0, (time - k0.time) / span)) : 0
  const q = new THREE.Quaternion().fromArray(k0.quat).slerp(new THREE.Quaternion().fromArray(k1.quat), f)
  let pos = null
  if (k0.pos) {
    const p1 = k1.pos || k0.pos
    pos = [0, 1, 2].map((n) => k0.pos[n] + (p1[n] - k0.pos[n]) * f)
  }
  return { quat: q.toArray(), pos }
}

export function sampleRootKeys(keys, time) {
  if (!keys || !keys.length) return null
  const sorted = [...keys].sort((x, y) => x.time - y.time)
  let i = 0
  while (i < sorted.length - 1 && sorted[i + 1].time <= time) i++
  const k0 = sorted[i]
  const k1 = sorted[Math.min(i + 1, sorted.length - 1)]
  const span = k1.time - k0.time
  const f = span > 0 ? Math.min(1, Math.max(0, (time - k0.time) / span)) : 0
  const quat = new THREE.Quaternion().fromArray(k0.quat).slerp(new THREE.Quaternion().fromArray(k1.quat), f)
  return { pos: [0, 1, 2].map((n) => k0.pos[n] + (k1.pos[n] - k0.pos[n]) * f), quat: quat.toArray() }
}

// Pure core. `shown` and `reference` are { pose: [{name,quat,pos}], root: {pos,quat} }.
//   shown      what is on screen now (hand edits included)
//   reference  what the clip plays at this time with no hand edits
//   tracks/root  the key data that will play from now on
//   rootBoneName / restPositionOf  the bone whose travel lives in `root`, if any
// Returns { bones: [{name,quat,pos}], root: null | {pos,quat} }.
export function composeKeyedPose({ shown, reference, tracks, rootKeys, time, rootBoneName = null, restPositionOf = () => null, rootRest = null }) {
  const refByName = new Map((reference?.pose || []).map((item) => [item.name, item]))
  const bones = []
  for (const item of shown.pose || []) {
    const ref = refByName.get(item.name) || item
    const keyed = sampleBoneKeys(tracks?.[item.name], time)
    const isTravelBone = !!rootBoneName && item.name === rootBoneName

    const turned = !sameQuat(item.quat, ref.quat)
    let quat = item.quat
    if (keyed) {
      if (!turned) quat = keyed.quat
      else {
        // keyed · (reference⁻¹ · shown): the hand change, applied on top of the curve
        const delta = new THREE.Quaternion().fromArray(ref.quat).invert().multiply(new THREE.Quaternion().fromArray(item.quat))
        quat = new THREE.Quaternion().fromArray(keyed.quat).multiply(delta).normalize().toArray()
      }
    }

    const moved = !samePos(item.pos, ref.pos)
    let pos
    if (keyed?.pos) {
      pos = moved ? [0, 1, 2].map((n) => keyed.pos[n] + item.pos[n] - ref.pos[n]) : keyed.pos
    } else if (isTravelBone) {
      // its travel lives in the character's placement; the hip itself holds its rest spot
      const rest = restPositionOf(item.name) || item.pos
      pos = moved ? [0, 1, 2].map((n) => rest[n] + item.pos[n] - ref.pos[n]) : rest
    } else {
      pos = moved ? item.pos : null
    }
    bones.push({ name: item.name, quat, pos })
  }

  // The character's own placement. Key position always leaves a position key behind (so it shows in the
  // list), but its value is the placement the keys already give at this time, plus only what the user
  // moved or turned by hand — an untouched character gets a key that changes nothing.
  let root = null
  if (shown.root && reference?.root) {
    const slid = !samePos(shown.root.pos, reference.root.pos)
    const spun = !sameQuat(shown.root.quat, reference.root.quat)
    const base = sampleRootKeys(rootKeys, time) || reference.root || rootRest
    const pos = slid ? [0, 1, 2].map((n) => base.pos[n] + shown.root.pos[n] - reference.root.pos[n]) : [...base.pos]
    let quat = [...base.quat]
    if (spun) {
      // world-space turn: shown · reference⁻¹, applied on top of the keyed heading
      const turn = new THREE.Quaternion().fromArray(shown.root.quat).multiply(new THREE.Quaternion().fromArray(reference.root.quat).invert())
      quat = turn.multiply(new THREE.Quaternion().fromArray(base.quat)).normalize().toArray()
    }
    root = { pos, quat }
  }
  return { bones, root }
}

const st = () => useStore.getState()

// Key the whole character (body pose, position, face) at `time`.
//   shapes   the shape-key snapshot (captured by the caller before anything is re-armed)
// Returns { shapeCount, keptAs, bakedFrom, root }.
// `onlyBones` limits it to those bones (Key pose / Key all posed bones); `keyPlacement` false leaves the
// character's own position out (those two buttons never move the whole character).
export function keyCharacterPosition({ time, shapes = [], preserveMotion = true, loop, speed, onlyBones = null, keyPlacement = true }) {
  const store = st()
  const clipName = store.playbackSource === 'clip' ? store.activeClipName : null
  const adopted = !!clipName && isClipKeysAdopted(clipName)
  const fromBake = !!clipName && !adopted

  // 1. what the user sees now, hand edits included
  const shown = { pose: captureLivePose(), root: captureRootPlacement() }

  // 2. what this same clip plays at this time, untouched (same in-place / ground /
  //    placement options as on screen, because it is simply played there)
  // (read from the clip's own curves — scrubbing the rig would leave hand-moved bones as they are)
  const reference = hasActiveAction() ? sampleDisplayedReference(time, shown) : shown

  // 3. the key data that will play from now on
  let data = store.animData
  let baked = null
  let keptAs = null
  let editDuration = store.animDuration
  if (fromBake) {
    // The bake lays the clip's travel on top of wherever the model stands, so bake it from where the
    // clip itself would put it — a hand move is added once, below, as a change, not baked in twice.
    if (reference.root) setRootPlacement(reference.root)
    baked = bakeClipToTracks(clipName, store.animFps, store.duration || undefined, preserveMotion)
    if (!baked) return null
    const base = overlayForClip(store.animData, clipName)
    const hasPlacement = base.root && base.root.length
    const gotTravel = preserveMotion && baked.root && baked.root.length > 1 && travels(baked.root)
    data = { ...base, tracks: baked.tracks, root: gotTravel && !hasPlacement ? baked.root : base.root }
    editDuration = Math.max(baked.duration, ...allKeyTimes(data))
    const same = JSON.stringify([store.animData.tracks, store.animData.root]) === JSON.stringify([data.tracks, data.root])
    keptAs = same ? null : keepEditorKeys(clipName)
    stop()
    st().setAnimData(data)
    st().setAnimDuration(editDuration)
    st().setPlaybackSource('edit')
    setScratchOrigin(clipName) // so Save can put the keys back into this clip
  }

  // 4. keys = curve value + the user's hand changes, nothing else
  const keyed = composeKeyedPose({
    shown,
    reference,
    tracks: data.tracks,
    rootKeys: data.root,
    time,
    rootBoneName: baked?.rootBoneName || null,
    restPositionOf: getRestBonePosition,
    rootRest: getRootRestPlacement(),
  })
  const only = onlyBones ? new Set(onlyBones) : null
  const rootKey = keyPlacement ? keyed.root : null
  if (rootKey) st().addRootKeyframe(time, rootKey.pos, rootKey.quat, st().rippleRootEdit)
  st().addKeyframesAtTime(only ? keyed.bones.filter((item) => only.has(item.name)) : keyed.bones, time, st().rippleRootEdit)
  if (shapes.length) st().addShapeKeysAtTime(shapes, time)

  // 5. rebuild what plays from the new keys and put the playhead on this time
  const next = st().animData
  if (adopted) {
    const length = Math.max(getClipEditKeys(clipName)?.duration || 0, time)
    rebakeClipFromKeys(clipName, { tracks: next.tracks, root: next.root, meshes: next.meshes, morphs: next.morphs, duration: length })
    st().setDuration(length)
  } else {
    stop()
    st().setPlayback('stopped')
    const length = selectEdit(next, Math.max(editDuration, time), { loop, speed })
    st().setDuration(length)
  }
  updateRootMotionTrack(next.root)
  st().setPlayback('paused')
  scrub(time)
  st().setCurrentTime(time)
  if (!adopted) st().setInsertTime(time)
  return { keptAs, bakedFrom: fromBake ? clipName : null, root: rootKey }
}

function travels(keys) {
  const first = keys[0].pos
  return keys.some((k) => Math.hypot(k.pos[0] - first[0], k.pos[1] - first[1], k.pos[2] - first[2]) > 0.01)
}

function allKeyTimes(data) {
  return [...Object.values(data.tracks || {}).flat(), ...(data.root || [])].map((k) => k.time)
}
