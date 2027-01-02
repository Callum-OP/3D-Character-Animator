import * as THREE from 'three'
import { easeAt, expandEasedKeys, sampleKey } from './speedCurves.js'

// ---------------------------------------------------------------------------
// Aiming each joint at its next key, whatever the body does on the way
//
// A joint's keys are stored relative to its parent. Blending them as they are makes the head ride along with a turning
// body and only look back once its own key arrives, even when both poses have it facing the same way. Here the
// blend between two keys is done on the direction the joint faces in the character's space instead, and turned
// back into parent-relative keys. The keyed poses themselves never change, only the way between them.
//
// Only plain moves are treated this way: both ends keyed, and no joint above keyed in between. Where the body has poses
// of its own in between, or a joint isn't keyed, it is carried along by the body as before.
//
// Two body poses can also have leftover keys on a single joint between them that say nothing but "stay as you are"
// (a face capture laid under a body turn). They hold the joint against the body, not against the world, so they don't
// count as poses; what little movement they have is kept on top of the blend.
// ---------------------------------------------------------------------------

const TIME_EPS = 1e-4
const MIN_SPAN = 0.06 // seconds; shorter gaps (dense captures) have no way between to speak of
const MIN_TURN = 0.5 * (Math.PI / 180)
const IDLE_TURN = 6 * (Math.PI / 180) // keys this close to a body pose are "stay as you are"
const REDUNDANT_TURN = 0.5 * (Math.PI / 180)
const STEP = 1 / 30
const WIND_STEPS = 12

const quatOf = (array) => new THREE.Quaternion().fromArray(array)
const near = (a, b) => Math.abs(a - b) <= TIME_EPS
const turnBetween = (a, b) => 2 * Math.acos(Math.min(1, Math.abs(a.dot(b))))
const byTime = (keys) => [...keys].sort((a, b) => a.time - b.time)

// Index of the last key at or before `time` (0 when there is none).
function keyBefore(keys, time) {
  let lo = 0
  let hi = keys.length - 1
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1
    if (keys[mid].time <= time) lo = mid
    else hi = mid - 1
  }
  return lo
}

function quatAt(keys, time) {
  const i = keyBefore(keys, time)
  const k0 = keys[i]
  const k1 = keys[i + 1]
  const q = quatOf(k0.quat)
  if (!k1 || time <= k0.time) return q
  return q.slerp(quatOf(k1.quat), easeAt(k0.ease, (time - k0.time) / (k1.time - k0.time)))
}

const hasTimeInside = (times, start, end) => times.some((t) => t > start + TIME_EPS && t < end - TIME_EPS)

// The keys that change the movement: one lying on the straight way between its neighbours doesn't.
function turningTimes(keys) {
  const kept = []
  keys.forEach((key, i) => {
    const prev = kept[kept.length - 1]
    const next = keys[i + 1]
    if (prev && next && !prev.ease && !key.ease) {
      const between = quatOf(prev.quat).slerp(quatOf(next.quat), (key.time - prev.time) / (next.time - prev.time))
      if (turnBetween(between, quatOf(key.quat)) < REDUNDANT_TURN) return
    }
    kept.push(key)
  })
  return kept.map((k) => k.time)
}

// Keys of one joint that only hold it against the body between two body poses → the keys left as poses.
function posesOf(keys, bodyTimes) {
  const dropped = new Set()
  const at = bodyTimes.map((t) => keys.findIndex((k) => near(k.time, t)))
  for (let n = 1; n < bodyTimes.length; n++) {
    const from = at[n - 1]
    const to = at[n]
    if (from < 0 || to < 0 || to - from < 2) continue
    const inner = keys.slice(from + 1, to)
    const idle = [keys[from], keys[to]].some((pose) => {
      const q = quatOf(pose.quat)
      return inner.every((k) => turnBetween(quatOf(k.quat), q) < IDLE_TURN)
    })
    if (idle) for (const k of inner) dropped.add(k)
  }
  return dropped.size ? keys.filter((k) => !dropped.has(k)) : keys
}

// The movement of a dropped key list on top of its body pose, fading to nothing at both poses.
function detailOf(from, to, inner) {
  if (!inner.length) return null
  const a = quatOf(from.quat)
  const b = quatOf(to.quat)
  // Measured from whichever the keys stay closest to: either pose, or the plain blend between them.
  const bases = [() => a, () => b, (k) => a.clone().slerp(b, (k.time - from.time) / (to.time - from.time))]
  const drift = (base) => Math.max(...inner.map((k) => turnBetween(quatOf(k.quat), base(k))))
  const base = bases.reduce((best, next) => (drift(next) < drift(best) ? next : best))
  const still = [0, 0, 0, 1]
  return [
    { time: from.time, quat: still },
    ...inner.map((k) => ({ time: k.time, quat: base(k).clone().invert().multiply(quatOf(k.quat)).toArray() })),
    { time: to.time, quat: still },
  ]
}

// How far along (0..1) the move from → to is at `time`, with the speed curves of the keys it passes.
function progressAt(keys, from, to, time) {
  const i = keyBefore(keys, time)
  const k0 = keys[i]
  const k1 = keys[i + 1]
  if (!k1 || time >= to.time) return 1
  const moment = k0.time + (k1.time - k0.time) * easeAt(k0.ease, (time - k0.time) / (k1.time - k0.time))
  return (moment - from.time) / (to.time - from.time)
}

// tracks   { boneName: [{ time, quat, pos?, ease? }] }, rootKeys the same for the character's placement
// bones    the rig's bones (Object3D), modelRoot the object the placement keys move
// restQuatOf(bone)  the rotation of a bone without keys
// Returns { tracks, spans } holding only the joints that change:
//   tracks   their keys as they should play, easing already worked in
//   spans    { boneName: [{ start, end }] } where they differ from the plain keys
export function holdDirections(tracks, rootKeys, bones, modelRoot, restQuatOf = (bone) => bone.quaternion) {
  const out = { tracks: {}, spans: {} }
  const boneSet = new Set(bones)
  const keyed = (name) => tracks?.[name]?.length > 0
  const joints = new Map() // object -> { up, rest, keys, poseTimes, turns }
  const root = { up: null, rest: new THREE.Quaternion(), keys: null, poseTimes: [], turns: [] }
  if (rootKeys?.length) {
    const keys = byTime(rootKeys)
    const first = quatOf(keys[0].quat)
    if (keys.some((k) => turnBetween(quatOf(k.quat), first) > REDUNDANT_TURN)) {
      const turns = turningTimes(keys)
      Object.assign(root, { keys, poseTimes: turns, turns })
    }
  }

  const facing = (joint, time) => {
    const q = joint.keys ? quatAt(joint.keys, time) : joint.rest.clone()
    for (let j = joint.up; j; j = j.up) q.premultiply(j.keys ? quatAt(j.keys, time) : j.rest)
    return q
  }

  const visit = (object) => {
    const known = joints.get(object)
    if (known) return known
    // Anything between the bones and the model root (an "Armature" node) is a fixed turn.
    const up = object.parent && object.parent !== modelRoot ? visit(object.parent) : root
    const joint = { up, rest: boneSet.has(object) ? restQuatOf(object).clone() : object.quaternion.clone(), keys: null, poseTimes: [], turns: [] }
    joints.set(object, joint)
    if (!boneSet.has(object) || !keyed(object.name)) return joint
    const keys = byTime(tracks[object.name])
    joint.keys = keys
    joint.poseTimes = keys.map((k) => k.time)

    const above = []
    for (let j = up; j; j = j.up) if (j.keys) above.push(j)
    if (!above.length || keys.length < 2) {
      joint.turns = turningTimes(keys)
      return joint
    }
    const bodyTimes = [...new Set(above.flatMap((j) => j.poseTimes))].sort((a, b) => a - b).filter((t, i, all) => !i || !near(t, all[i - 1]))
    const poses = posesOf(keys, bodyTimes)
    joint.poseTimes = poses.map((k) => k.time)
    joint.turns = turningTimes(poses)

    const replaced = []
    for (let i = 0; i < poses.length - 1; i++) {
      const from = poses[i]
      const to = poses[i + 1]
      const a = quatOf(from.quat)
      const b = quatOf(to.quat)
      if (to.time - from.time < MIN_SPAN || turnBetween(a, b) < MIN_TURN) continue // rides along: nothing to hold
      if (above.some((j) => hasTimeInside(j.turns, from.time, to.time))) continue

      // Follow the move the plain keys make: which way round the joint turns, and whether the body turns at all.
      const startUp = facing(up, from.time)
      const start = startUp.clone().multiply(a)
      const last = start.clone()
      let bodyTurns = 0
      for (let n = 1; n <= WIND_STEPS; n++) {
        const f = n / WIND_STEPS
        const upNow = facing(up, from.time + (to.time - from.time) * f)
        bodyTurns = Math.max(bodyTurns, turnBetween(upNow, startUp))
        const q = upNow.multiply(a.clone().slerp(b, f))
        if (q.dot(last) < 0) q.set(-q.x, -q.y, -q.z, -q.w)
        last.copy(q)
      }
      if (bodyTurns < MIN_TURN) continue
      // More than half a turn: the short way would be the wrong way round, through the body.
      const wrong = last.dot(start) < 0
      const inner = keys.filter((k) => k.time > from.time + TIME_EPS && k.time < to.time - TIME_EPS)
      if (wrong && !inner.length) continue
      const end = facing(up, to.time).multiply(b)
      const detail = detailOf(from, to, inner)

      const moments = [from.time, to.time, ...inner.map((k) => k.time)]
      const steps = Math.ceil((to.time - from.time) / STEP)
      for (let n = 1; n < steps; n++) moments.push(from.time + ((to.time - from.time) * n) / steps)
      // Speed curves, on this joint or above it, need their own closer moments.
      for (const j of [joint, ...above]) {
        if (!j.keys.some((k) => k.ease)) continue
        for (const k of expandEasedKeys(j.keys)) if (k.time > from.time && k.time < to.time) moments.push(k.time)
      }
      for (const j of above) for (const k of j.keys) if (k.time > from.time && k.time < to.time) moments.push(k.time)
      moments.sort((x, y) => x - y)

      const made = []
      for (const time of moments) {
        if (made.length && time - made[made.length - 1].time < 1e-5) continue
        const f = progressAt(keys, from, to, time)
        const q = wrong
          ? a.clone().slerp(b, f)
          : facing(up, time).invert().multiply(start.clone().slerp(end, f))
        if (detail) q.multiply(quatAt(detail, time))
        made.push({ ...sampleKey(keys.slice(keyBefore(keys, time)), time), quat: q.normalize().toArray() })
      }
      // The poses are exactly the keys.
      made[0].quat = [...from.quat]
      made[made.length - 1].quat = [...to.quat]
      replaced.push({ start: from.time, end: to.time, keys: made })
    }
    if (!replaced.length) return joint

    const played = []
    for (const key of expandEasedKeys(keys)) {
      if (!replaced.some((r) => key.time >= r.start - 1e-6 && key.time <= r.end + 1e-6)) played.push(key)
    }
    for (const r of replaced) played.push(...r.keys)
    played.sort((x, y) => x.time - y.time)
    joint.keys = played
      .filter((k, i) => !i || k.time - played[i - 1].time > 1e-6)
      .map(({ ease: _ease, ...k }) => k)
    out.tracks[object.name] = joint.keys
    out.spans[object.name] = replaced.map(({ start, end }) => ({ start, end }))
    return joint
  }
  for (const bone of bones) visit(bone)
  return out
}

// The same movement written into the keys around `time`, so new keys can go in there without changing what plays: the
// keys a joint has inside a held span take the values they play, and it gets one at `time`. `wants(name)` limits that
// last part. Returns `tracks` itself when nothing needs it.
export function settleHeldKeys(tracks, held, time, wants = () => true) {
  let next = tracks
  for (const [name, spans] of Object.entries(held.spans)) {
    const span = spans.find((s) => time > s.start + TIME_EPS && time < s.end - TIME_EPS)
    if (!span) continue
    const played = held.tracks[name]
    const keys = byTime(tracks[name]).map((k) =>
      k.time > span.start + TIME_EPS && k.time < span.end - TIME_EPS ? { ...k, quat: quatAt(played, k.time).toArray() } : k,
    )
    if (wants(name) && !keys.some((k) => near(k.time, time))) {
      const at = { ...sampleKey(byTime(tracks[name]), time), quat: quatAt(played, time).toArray() }
      keys.push(at)
      keys.sort((a, b) => a.time - b.time)
    }
    if (next === tracks) next = { ...tracks }
    next[name] = keys
  }
  return next
}
