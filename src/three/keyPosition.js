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
  getClipMorphs,
  captureLivePose,
  sampleDisplayedReference,
  captureRootPlacement,
  getRestBonePosition,
  getRootRestPlacement,
  setRootPlacement,
  setScratchOrigin,
  getStoppedPlacement,
  keepStoppedHome,
  getRestBoneQuat,
  getDrivenBoneNames,
  settleKeysAt,
} from './animation.js'
import { keepEditorKeys } from './clipSwitch.js'
import { startWorkingFromClip } from './clipSave.js'
import { easeAt } from './speedCurves.js'
import { editorKeyTimes } from './editorKeys.js'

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
  const f = span > 0 ? easeAt(k0.ease, Math.min(1, Math.max(0, (time - k0.time) / span))) : 0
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
  const f = span > 0 ? easeAt(k0.ease, Math.min(1, Math.max(0, (time - k0.time) / span))) : 0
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
  const deltas = [] // the hand changes alone, per bone: { name, dq, dp } (null = that part untouched)
  for (const item of shown.pose || []) {
    const ref = refByName.get(item.name) || item
    const keyed = sampleBoneKeys(tracks?.[item.name], time)
    const isTravelBone = !!rootBoneName && item.name === rootBoneName

    const turned = !sameQuat(item.quat, ref.quat)
    const dq = turned ? new THREE.Quaternion().fromArray(ref.quat).invert().multiply(new THREE.Quaternion().fromArray(item.quat)).normalize().toArray() : null
    let quat = item.quat
    if (keyed) {
      if (!turned) quat = keyed.quat
      else {
        // keyed · (reference⁻¹ · shown): the hand change, applied on top of the curve
        quat = new THREE.Quaternion().fromArray(keyed.quat).multiply(new THREE.Quaternion().fromArray(dq)).normalize().toArray()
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
    if (turned || moved) deltas.push({ name: item.name, dq, dp: moved ? [0, 1, 2].map((n) => item.pos[n] - ref.pos[n]) : null })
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
    root = {
      pos,
      quat,
      dp: slid ? [0, 1, 2].map((n) => shown.root.pos[n] - reference.root.pos[n]) : null,
      dq: spun ? new THREE.Quaternion().fromArray(shown.root.quat).multiply(new THREE.Quaternion().fromArray(reference.root.quat).invert()).normalize().toArray() : null,
    }
  }
  return { bones, root, deltas }
}

const st = () => useStore.getState()

// Make sure the editor holds the keys of what is playing. A clip that is only being played is turned
// into keys first (the clip itself is not touched). `reference` is what it plays here, unedited.
export function prepareEditing({ preserveMotion = true, reference = null } = {}) {
  const store = st()
  const clipName = store.playbackSource === 'clip' ? store.activeClipName : null
  const adoptedClip = !!clipName && isClipKeysAdopted(clipName)
  const fromBake = !!clipName && !adoptedClip
  let data = store.animData
  let baked = null
  let keptAs = null
  let editDuration = store.animDuration
  if (adoptedClip) {
    // Keep the edits in the editor; the clip only changes when saved.
    editDuration = Math.max(editDuration, getClipEditKeys(clipName)?.duration || 0)
    startWorkingFromClip(clipName)
    st().setAnimDuration(editDuration)
  }
  const adopted = false
  if (fromBake) {
    // The bake lays the clip's travel on top of wherever the model stands, so bake it from where the
    // clip itself would put it — a hand move is added once, later, as a change, not baked in twice.
    if (reference?.root) setRootPlacement(reference.root)
    baked = bakeClipToTracks(clipName, store.animFps, store.duration || undefined, preserveMotion)
    if (!baked) return null
    const base = overlayForClip(store.animData, clipName)
    const hasPlacement = base.root && base.root.length
    const gotTravel = preserveMotion && baked.root && baked.root.length > 1 && travels(baked.root)
    // a clip's own shape keys (a face animation, lip sync) are part of what it plays, under any keyed on top
    data = { ...base, morphs: { ...getClipMorphs(clipName), ...(base.morphs || {}) }, tracks: baked.tracks, root: gotTravel && !hasPlacement ? baked.root : base.root }
    editDuration = Math.max(baked.duration, ...allKeyTimes(data))
    const same = JSON.stringify([store.animData.tracks, store.animData.root]) === JSON.stringify([data.tracks, data.root])
    keptAs = same ? null : keepEditorKeys(clipName)
    stop()
    st().setAnimData(data)
    st().setAnimDuration(editDuration)
    st().setPlaybackSource('edit')
    setScratchOrigin(clipName) // so Save can put the keys back into this clip
  }
  return { clipName, adopted, fromBake, data, baked, keptAs, editDuration }
}

// Rebuild what plays from the editor's keys and park the playhead on `time`.
export function commitEditedKeys({ time, loop, speed, clipName, adopted, editDuration, duration = null }) {
  const next = st().animData
  if (adopted) {
    const length = Math.max(duration ?? getClipEditKeys(clipName)?.duration ?? 0, time)
    st().setAnimDuration(length)
    rebakeClipFromKeys(clipName, { tracks: next.tracks, root: next.root, meshes: next.meshes, morphs: next.morphs, duration: length })
    st().setDuration(length)
  } else {
    stop()
    st().setPlayback('stopped')
    const length = selectEdit(next, Math.max(duration ?? editDuration, time), { loop, speed })
    st().setDuration(length)
  }
  updateRootMotionTrack(next.root)
  st().setPlayback('paused')
  scrub(time)
  st().setCurrentTime(time)
  if (!adopted) st().setInsertTime(time)
}

// "Blend nearby frames": a hand change at `time` also pulls the frames around it, easing out to nothing
// over `radius` frames, so the edit is a smooth bump in the motion instead of a single jumping frame.
export function blendNeighbours({ deltas, rootDelta, tracks, rootKeys, reference, time, radius, fps, duration, only = null }) {
  const frame = 1 / (fps || 24)
  const refByName = new Map((reference?.pose || []).map((item) => [item.name, item]))
  const id = new THREE.Quaternion()
  const perTime = new Map()
  // Every frame in range, plus any existing key that sits between frames (e.g. a clip baked at another
  // rate): those must be blended too, or they stay unblended and zigzag against the blended frames.
  const round = (t) => Math.round(t * 1e6) / 1e6
  const times = new Set()
  for (let i = 1; i <= radius + 1; i++) for (const sign of [-1, 1]) times.add(round(time + sign * i * frame))
  const reach = (radius + 1) * frame
  const nearTime = (t) => Math.abs(t - time) > 1e-6 && Math.abs(t - time) < reach - 1e-6
  for (const d of deltas) {
    if (only && !only.has(d.name)) continue
    for (const k of tracks?.[d.name] || []) if (nearTime(k.time)) times.add(round(k.time))
  }
  if (rootDelta && (rootDelta.dp || rootDelta.dq)) for (const k of rootKeys || []) if (nearTime(k.time)) times.add(round(k.time))
  for (const t of times) {
    const i = Math.abs(t - time) / frame
    const w = i > radius + 1e-9 ? 0 : 0.5 * (1 + Math.cos((Math.PI * i) / (radius + 1)))
    {
      if (t < -1e-9 || t > duration + 1e-9) continue
      const list = []
      for (const d of deltas) {
        if (only && !only.has(d.name)) continue
        const tracked = !!tracks?.[d.name]?.length
        if (i > radius + 1e-9 && tracked) continue // already follows its curve there
        const ref = refByName.get(d.name)
        const base = sampleBoneKeys(tracks?.[d.name], t) || (ref ? { quat: ref.quat, pos: null } : null)
        if (!base) continue
        const quat = d.dq
          ? new THREE.Quaternion().fromArray(base.quat).multiply(id.clone().slerp(new THREE.Quaternion().fromArray(d.dq), w)).normalize().toArray()
          : base.quat
        const basePos = base.pos || (d.dp && ref ? ref.pos : null)
        const pos = d.dp && basePos ? [0, 1, 2].map((n) => basePos[n] + d.dp[n] * w) : base.pos
        list.push({ name: d.name, quat, pos: pos || null })
      }
      let root = null
      if (rootDelta && (rootDelta.dp || rootDelta.dq)) {
        const hasKeys = rootKeys && rootKeys.length
        if (!(i > radius + 1e-9 && hasKeys)) {
          const base = sampleRootKeys(rootKeys, t) || reference?.root
          if (base) {
            root = {
              pos: rootDelta.dp ? [0, 1, 2].map((n) => base.pos[n] + rootDelta.dp[n] * w) : [...base.pos],
              quat: rootDelta.dq
                ? id.clone().slerp(new THREE.Quaternion().fromArray(rootDelta.dq), w).multiply(new THREE.Quaternion().fromArray(base.quat)).normalize().toArray()
                : [...base.quat],
            }
          }
        }
      }
      if (list.length || root) perTime.set(t, { list, root })
    }
  }
  return perTime
}

// What is on screen and what the clip itself plays at `time` — the pair every edit starts from.
export function readShownAndReference(time) {
  const shown = { pose: captureLivePose(), root: captureRootPlacement() }
  const reference = hasActiveAction() ? sampleDisplayedReference(time, shown) : shown
  return { shown, reference }
}

// Key the whole character (body pose, position, face) at `time`.
//   shapes   the shape-key snapshot (captured by the caller before anything is re-armed)
// `onlyBones` limits it to those bones (Key pose / Key all posed bones); `keyPlacement` false leaves the
// character's own position out (those two buttons never move the whole character).
// Returns { keptAs, bakedFrom, root } or null.
export function keyCharacterPosition({ time, shapes = [], preserveMotion = true, loop, speed, onlyBones = null, keyPlacement = true }) {
  // 1. what the user sees now, hand edits included
  const shown = { pose: captureLivePose(), root: captureRootPlacement() }

  // 2. what this same clip plays at this time, untouched — read from the clip's own curves
  //    (scrubbing the rig would leave hand-moved bones as they are)
  //    While stopped nothing is armed, so the untouched placement is where Stop left the character: a turn
  //    or move made since is a hand change that belongs in this key, not a new home for the character.
  const armed = hasActiveAction()
  const stopped = armed ? null : getStoppedPlacement()
  //    Likewise the body: Stop shows the rest pose, so a bone turned while stopped is a change from rest.
  const restPose = () => shown.pose.map((item) => ({
    name: item.name,
    quat: getRestBoneQuat(item.name) || item.quat,
    pos: getRestBonePosition(item.name) || item.pos,
  }))
  const reference = armed ? sampleDisplayedReference(time, shown) : { pose: restPose(), root: stopped ? stopped.shown : shown.root }
  // Which bones the clip on screen plays (read before re-arming): their earlier frames show the clip, not rest.
  const driven = armed ? getDrivenBoneNames() : new Set()

  // 3. the key data that will play from now on
  const prep = prepareEditing({ preserveMotion, reference })
  if (!prep) return null
  const { baked, keptAs, adopted, clipName, fromBake, editDuration } = prep
  let { data } = prep
  // A new pose in the middle of a move: keep what the limbs play on either side of it (see poseHold.js).
  const settled = settleKeysAt(data.tracks || {}, data.root, time, onlyBones)
  if (settled !== data.tracks) {
    data = { ...data, tracks: settled }
    if (Object.keys(settled).length) st().setAnimData(data)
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
  const blend = !!st().blendNearbyEdits
  const ripple = blend ? false : st().rippleRootEdit

  // Neighbouring frames are worked out from the keys as they are NOW, before this key goes in.
  const neighbours = blend
    ? blendNeighbours({
        deltas: keyed.deltas,
        rootDelta: rootKey,
        tracks: data.tracks,
        rootKeys: data.root,
        reference,
        time,
        radius: Math.max(1, Math.min(30, Math.round(st().blendNearbyFrames) || 8)),
        fps: st().animFps,
        duration: Math.max(editDuration, time),
        only,
      })
    : null

  const keyedBones = only ? keyed.bones.filter((item) => only.has(item.name)) : keyed.bones
  const tracksBefore = st().animData.tracks || {}
  if (rootKey) st().addRootKeyframe(time, rootKey.pos, rootKey.quat, ripple)
  st().addKeyframesAtTime(keyedBones, time, ripple)
  if (shapes.length) st().addShapeKeysAtTime(shapes, time)
  if (neighbours) {
    for (const [t, { list, root }] of neighbours) {
      if (root) st().addRootKeyframe(t, root.pos, root.quat, false)
      if (list.length) st().addKeyframesAtTime(list, t, false)
    }
  }
  // A bone's first key holds back to the start, so keying it at a later frame would silently change every
  // earlier frame (frame 0 included). Pin what those frames showed with a key at 0.
  const anchors = frameZeroAnchors({
    before: tracksBefore,
    after: st().animData.tracks || {},
    names: [...keyedBones, ...(neighbours ? [...neighbours.values()].flatMap((n) => n.list) : [])].map((item) => item.name),
    reference,
    driven,
    restQuatOf: getRestBoneQuat,
    restPositionOf: getRestBonePosition,
  })
  if (anchors.length) st().addPlainKeyframesAtTime(anchors, 0)
  if (stopped) keepStoppedHome()

  // 5. rebuild what plays from the new keys and put the playhead on this time
  commitEditedKeys({ time, loop, speed, clipName, adopted, editDuration })
  return { keptAs, bakedFrom: fromBake ? clipName : null, root: rootKey }
}

const START_EPS = 1e-6

// Keys to add at time 0 so keying later frames leaves the start of the animation as it was. For each bone keyed
// in this edit whose keys used to start after 0 (or that had none): what frame 0 showed before — its old first
// key, the clip's value when the clip on screen drives it, otherwise its rest pose — unless frame 0 still shows
// that anyway. Pure: `before` / `after` are the tracks either side of the edit.
export function frameZeroAnchors({ before, after, names, reference, driven = new Set(), restQuatOf = () => null, restPositionOf = () => null }) {
  const refByName = new Map((reference?.pose || []).map((item) => [item.name, item]))
  const anchors = []
  for (const name of new Set(names)) {
    const previous = before?.[name] || []
    if (previous.some((k) => k.time <= START_EPS)) continue
    const now = after?.[name] || []
    if (!now.length || now.some((k) => k.time <= START_EPS)) continue
    let was = null
    if (previous.length) was = sampleBoneKeys(previous, 0)
    else if (driven.has(name) && refByName.has(name)) {
      const ref = refByName.get(name)
      was = { quat: ref.quat, pos: ref.pos || null }
    } else {
      const quat = restQuatOf(name)
      if (quat) was = { quat, pos: restPositionOf(name) }
    }
    if (!was) continue
    const shows = sampleBoneKeys(now, 0)
    const keepsPos = now.some((k) => k.pos)
    const pos = keepsPos ? was.pos || shows.pos : null
    if (sameQuat(shows.quat, was.quat) && (!keepsPos || samePos(shows.pos, pos))) continue
    anchors.push({ name, quat: [...was.quat], pos: pos ? [...pos] : null })
  }
  return anchors
}

function travels(keys) {
  const first = keys[0].pos
  return keys.some((k) => Math.hypot(k.pos[0] - first[0], k.pos[1] - first[1], k.pos[2] - first[2]) > 0.01)
}

function allKeyTimes(data) {
  return editorKeyTimes(data)
}
