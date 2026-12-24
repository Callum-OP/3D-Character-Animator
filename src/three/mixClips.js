import * as THREE from 'three'
import { buildSlotFallbackMap, classifyBone } from './bvh.js'

// Mixing two clips into a new one (Animate > Mix clips):
//   sequenceTakes  one clip, then the other, with the change smoothed ("walk, then run")
//   layerTakes     both at once: one clip for the whole body, another for part of it ("walk while waving")
//
// Works on "takes": clips already sampled frame by frame (see mixClips in animation.js). Everything here is maths on
// those samples; nothing touches the scene.
//
// A take: { duration, loops, still, bones: { name: [{ quat, pos }] }, hip: { name, frames: [{ pos, quat, yaw }], groundY } }
// `still` is a held pose rather than a movement: it lasts as long as it is needed (and counts as looping).
// Hip frames are in world space, because travel and heading have to carry on across clips; the rest is local.

const UP = new THREE.Vector3(0, 1, 0)
const LOOP_EASE = 0.25 // over the last part of a repeated cycle, whatever it misses its first frame by is made up
const STRIDE = 0.6 // seconds: enough to find the same foot forward, without noticeably changing the lengths asked for
const STRAIGHT = 0.17 // radians: a loop that ends turned less than this is a straight walk, not a curve

const ease = (x) => { const t = Math.min(1, Math.max(0, x)); return t * t * (3 - 2 * t) }
const mix = (a, b, w) => a + (b - a) * w

const _a = new THREE.Quaternion()
const _b = new THREE.Quaternion()
const _turn = new THREE.Quaternion()

export function slerp(a, b, w) {
  if (w <= 0) return a
  if (w >= 1) return b
  _a.fromArray(a)
  return _a.slerp(_b.fromArray(b), w).toArray()
}
// `value`, corrected by `share` of the gap between where a cycle ends and where it began. A perfect loop is untouched.
const closeQuat = (quat, last, first, share) => {
  if (share <= 0) return quat
  _b.fromArray(first).multiply(_a.fromArray(last).invert())
  if (_b.w < 0) _b.set(-_b.x, -_b.y, -_b.z, -_b.w)
  return _a.identity().slerp(_b, share).multiply(_b.fromArray(quat)).toArray()
}
const close3 = (pos, last, first, share) => (share <= 0 ? pos : pos.map((v, i) => v + (first[i] - last[i]) * share))
const lerp3 = (a, b, w) => (w <= 0 ? a : w >= 1 ? b : [mix(a[0], b[0], w), mix(a[1], b[1], w), mix(a[2], b[2], w)])
const turned = (quat, yaw) => (yaw ? _turn.setFromAxisAngle(UP, yaw).multiply(_a.fromArray(quat)).toArray() : quat)
const turnXZ = (x, z, yaw) => [x * Math.cos(yaw) + z * Math.sin(yaw), z * Math.cos(yaw) - x * Math.sin(yaw)]

// Where in a take a moment falls. Looping takes go round and round; others hold their last frame.
function locate(take, time) {
  if (take.still) return { cycle: 0, i: 0, f: 0, lean: 0 }
  const frames = take.hip.frames.length - 1
  let cycle = 0
  let local = Math.max(0, time)
  if (take.loops) {
    cycle = Math.floor(local / take.duration + 1e-9)
    local = Math.max(0, local - cycle * take.duration)
  }
  const at = Math.min(frames, (local / take.duration) * frames)
  const i = Math.min(frames - 1, Math.floor(at))
  const lean = take.loops ? ease((local / take.duration - (1 - LOOP_EASE)) / LOOP_EASE) : 0
  return { cycle, i, f: at - i, lean }
}

function boneAt(take, name, spot) {
  const keys = take.bones[name]
  if (!keys) return null
  const { i, f, lean } = spot
  const end = keys[keys.length - 1]
  const quat = closeQuat(slerp(keys[i].quat, keys[i + 1].quat, f), end.quat, keys[0].quat, lean)
  const pos = close3(lerp3(keys[i].pos, keys[i + 1].pos, f), end.pos, keys[0].pos, lean)
  return { quat, pos }
}

function hipAt(take, spot) {
  const { frames } = take.hip
  const { cycle, i, f, lean } = spot
  const first = frames[0]
  const last = frames[frames.length - 1]
  const p = lerp3(frames[i].pos, frames[i + 1].pos, f)
  let quat = slerp(frames[i].quat, frames[i + 1].quat, f)
  let yaw = mix(frames[i].yaw, frames[i + 1].yaw, f)
  let [x, y, z] = p
  if (take.loops && !take.still) {
    const bend = Math.abs(last.yaw - first.yaw) > STRAIGHT ? last.yaw - first.yaw : 0
    quat = closeQuat(quat, last.quat, turned(first.quat, bend), lean)
    yaw += (first.yaw + bend - last.yaw) * lean
    y += (first.pos[1] - last.pos[1]) * lean
    // Every cycle sets off from where the one before arrived.
    let bx = first.pos[0]
    let bz = first.pos[2]
    for (let c = 0; c < cycle; c++) {
      const [dx, dz] = turnXZ(last.pos[0] - first.pos[0], last.pos[2] - first.pos[2], bend * c)
      bx += dx
      bz += dz
    }
    const [dx, dz] = turnXZ(x - first.pos[0], z - first.pos[2], bend * cycle)
    x = bx + dx
    z = bz + dz
    quat = turned(quat, bend * cycle)
    yaw += bend * cycle
  }
  return { pos: [x, y, z], quat, yaw }
}

const isLeg = (name) => /^(upperLeg|lowerLeg|foot)/.test(classifyBone(name) || '')

// How unlike the two clips look while one would be changing into the other. Legs count most: a left step melting into
// a right step is what makes a crossfade look like skating.
function mismatch(from, to, start, fade, names) {
  let sum = 0
  for (let s = 0; s <= 4; s++) {
    const a = locate(from, start + (fade * s) / 4)
    const b = locate(to, (fade * s) / 4)
    for (const { name, weight } of names) {
      const angle = _a.fromArray(boneAt(from, name, a).quat).angleTo(_b.fromArray(boneAt(to, name, b).quat))
      sum += weight * angle * angle
    }
  }
  return sum
}

// The best moment to begin the change, near the one asked for.
function findStart(from, to, wanted, fade) {
  const names = Object.keys(from.bones).filter((n) => to.bones[n]).map((name) => ({ name, weight: isLeg(name) ? 4 : 0.15 }))
  if (from.still || to.still) return wanted
  const reach = Math.min(STRIDE, from.duration * (from.loops ? 0.5 : 0.2))
  const low = Math.max(0, wanted - reach)
  const high = from.loops ? wanted + reach : wanted // a clip that does not loop has nothing after its end
  let best = wanted
  let bestCost = Infinity
  for (let i = 0; i <= 24; i++) {
    const start = mix(low, high, i / 24)
    const cost = mismatch(from, to, start, fade, names) + 1e-4 * Math.abs(start - wanted)
    if (cost < bestCost) [best, bestCost] = [start, cost]
  }
  return best
}

function meanYawGap(from, to, start, fade) {
  let sum = 0
  for (let s = 0; s <= 8; s++) sum += hipAt(from, locate(from, start + (fade * s) / 8)).yaw - hipAt(to, locate(to, (fade * s) / 8)).yaw
  return sum / 9
}

const STILL_SECONDS = 3 // two held poses together: how long to hold them

// A looping main clip goes round as many whole times as the other needs, so the result still loops.
function layout(base, top, start) {
  const once = start + (top.still ? (base.still ? STILL_SECONDS : 0) : top.duration)
  if (base.still) return { once, duration: once }
  const duration = base.loops ? Math.max(1, Math.ceil(once / base.duration - 0.05)) * base.duration : base.duration
  return { once, duration }
}

// How long both-at-once lasts, for the panel's picture. Takes { duration, loops, still }.
export function layeredLength(base, top, start) {
  return layout(base, top, start).duration
}

function grid(duration, fps) {
  const frames = Math.max(1, Math.round(duration * fps))
  return Array.from({ length: frames + 1 }, (_, i) => (i / frames) * duration)
}

// How long a take really plays when asked for `seconds`: only a looping one can go on past its end.
const playable = (take, seconds) => (take.loops ? seconds : Math.min(seconds, take.duration))

export function sequenceTakes(first, second, { firstSeconds, secondSeconds, fade, fps }) {
  const lengthA = playable(first, firstSeconds)
  const lengthB = playable(second, secondSeconds)
  const change = Math.max(1 / fps, Math.min(fade, lengthA * 0.45, lengthB * 0.45))
  const endA = playable(first, lengthA + change / 2)
  const start = findStart(first, second, Math.max(0, endA - change), change)
  const duration = start + playable(second, lengthB + change / 2)
  const theta = meanYawGap(first, second, start, change)
  const lift = Number.isFinite(first.hip.groundY - second.hip.groundY) ? first.hip.groundY - second.hip.groundY : 0
  const names = new Set([...Object.keys(first.bones), ...Object.keys(second.bones)])
  const times = grid(duration, fps)
  const out = { duration, bones: {}, hip: [], times }
  for (const name of names) out.bones[name] = []
  let x = 0
  let z = 0
  let before = null
  for (const time of times) {
    const w = ease((time - start) / change)
    const a = locate(first, time)
    const b = locate(second, time - start)
    for (const name of names) {
      const from = boneAt(first, name, a)
      const to = boneAt(second, name, b)
      out.bones[name].push({ time, quat: slerp((from || to).quat, (to || from).quat, w), pos: lerp3((from || to).pos, (to || from).pos, w) })
    }
    const ha = hipAt(first, a)
    const hb = hipAt(second, b)
    if (!before) [x, z] = [ha.pos[0], ha.pos[2]]
    else {
      // Speeds are blended, not places: the character carries on from wherever it has got to.
      const [bx, bz] = turnXZ(hb.pos[0] - before.b.pos[0], hb.pos[2] - before.b.pos[2], theta)
      const half = (w + before.w) / 2
      x += mix(ha.pos[0] - before.a.pos[0], bx, half)
      z += mix(ha.pos[2] - before.a.pos[2], bz, half)
    }
    before = { a: ha, b: hb, w }
    out.hip.push({ pos: [x, mix(ha.pos[1], hb.pos[1] + lift, w), z], quat: slerp(ha.quat, turned(hb.quat, theta), w) })
  }
  out.pieces = [
    ...pieces(first, 0, start + change / 2, 'first'),
    ...pieces(second, start, duration, 'second').map((p) => ({ ...p, cutFrom: start + change / 2 })),
  ]
  out.weight = (time) => ease((time - start) / change)
  out.start = start
  out.change = change
  return out
}

// Which stretches of a clip land where, for keys that are carried over as they are (faces, moved parts).
function pieces(take, at, until, from) {
  const list = []
  for (let t = at; t < until - 1e-6; t += take.duration) {
    list.push({ from, at: t, until: Math.min(until, t + take.duration) })
    if (!take.loops) break
    if (take.still) {
      list[0].until = until
      break
    }
  }
  return list
}

export function layerTakes(base, top, { bones, start = 0, fade = 0.25, repeat = false, fps }) {
  const { once, duration } = layout(base, top, start)
  const from = Math.min(start, duration)
  const end = repeat || top.still ? duration : Math.min(duration, once)
  const endless = top.still || (repeat && top.loops)
  // A top clip that does not loop fades back to the main one between goes, so it never jumps.
  const weight = (time) => {
    if (time < from || time > end) return 0
    if (top.still) return from > 0 ? ease((time - from) / Math.max(1e-6, fade)) : 1 // held: nothing to ease back out of
    const local = endless ? time - from : (time - from) % top.duration
    const span = endless ? end - from : Math.min(top.duration, end - (time - local))
    if (!endless && time > from && local < 1e-6) return 0
    const f = Math.max(1e-6, Math.min(fade, span * 0.45))
    return Math.min(ease(local / f), ease((span - local) / f))
  }
  const times = grid(duration, fps)
  const out = { duration, bones: {}, hip: [], times, weight }
  const single = { ...top, loops: top.still }
  for (const name of Object.keys(base.bones)) out.bones[name] = []
  for (const time of times) {
    const at = locate(base, time)
    const w = weight(time)
    const local = Math.max(0, time - from)
    const topAt = endless ? locate(top, local) : locate(single, repeat ? local % top.duration : local)
    for (const name of Object.keys(base.bones)) {
      const under = boneAt(base, name, at)
      const over = w > 0 && bones.has(name) ? boneAt(top, name, topAt) : null
      out.bones[name].push(over
        ? { time, quat: slerp(under.quat, over.quat, w), pos: lerp3(under.pos, over.pos, w) }
        : { time, ...under })
    }
    const { pos, quat } = hipAt(base, at)
    out.hip.push({ pos, quat })
  }
  out.pieces = pieces(base, 0, duration, 'first')
  out.topPieces = repeat || top.still ? pieces({ ...top, loops: true }, from, end, 'second') : [{ from: 'second', at: from, until: end }]
  return out
}

// Keys of one list ([{ time, ... }]) laid out along `pieces`. sources: { first: keys, second: keys }.
export function layOutKeys(sources, list) {
  const out = []
  for (const piece of list) {
    for (const key of sources[piece.from] || []) {
      const time = piece.at + key.time
      if (time > piece.until + 1e-6 || time < (piece.cutFrom ?? 0) - 1e-6) continue
      if (out.length && time - out[out.length - 1].time < 1e-4) continue
      out.push({ ...key, time })
    }
  }
  return out
}

export const MIX_PARTS = [
  { id: 'upper', label: 'Upper body' },
  { id: 'arms', label: 'Both arms' },
  { id: 'right', label: 'Right arm' },
  { id: 'left', label: 'Left arm' },
  { id: 'head', label: 'Head' },
]

// The bones of a body part. Fingers, hair and other extras go with the limb they hang from.
export function partBones(bones, part) {
  const guessed = buildSlotFallbackMap(bones)
  const known = new Set(bones)
  const result = new Set()
  for (const bone of bones) {
    for (let at = bone; at && known.has(at); at = at.parent) {
      const slot = classifyBone(at.name) || guessed.get(at.name)
      if (!slot) continue
      const [role, side] = slot.split('.')
      const arm = ['shoulder', 'upperArm', 'lowerArm', 'hand'].includes(role)
      const head = role === 'neck' || role === 'head'
      if (
        (part === 'upper' && (arm || head || role === 'spine' || role === 'chest')) ||
        (part === 'arms' && arm) ||
        (part === 'right' && arm && side === 'R') ||
        (part === 'left' && arm && side === 'L') ||
        (part === 'head' && head)
      ) result.add(bone.name)
      break
    }
  }
  return result
}
