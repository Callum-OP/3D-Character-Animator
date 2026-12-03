import * as THREE from 'three'

// Pure helpers behind the Manage clips tools that rebuild a clip: smoothing in-between frames and continuing a clip
// with its own mirror image.

const MIN_GAP = 1e-4 // seconds; keys closer than this have no room for a frame between them

// Which kind of motion a clip track carries. Joint rotations are "pose"; everything that moves the body (a bone's
// position, and the whole character's position and facing — the unnamed ".position" / ".quaternion" root tracks)
// is "movement". Anything else (scale, morphs) is neither and is left alone.
export function trackChannel(track) {
  const isRoot = track.name === '.position' || track.name === '.quaternion'
  if (track.name.endsWith('.quaternion')) return isRoot ? 'movement' : 'pose'
  if (track.name.endsWith('.position')) return 'movement'
  return null
}

const quatAt = (values, i) => new THREE.Quaternion(values[i * 4], values[i * 4 + 1], values[i * 4 + 2], values[i * 4 + 3])

function logQuat(q) {
  const s = Math.hypot(q.x, q.y, q.z)
  if (s < 1e-9) return new THREE.Vector3()
  const angle = Math.atan2(s, q.w)
  return new THREE.Vector3(q.x, q.y, q.z).multiplyScalar(angle / s)
}

function expQuat(v) {
  const angle = v.length()
  if (angle < 1e-9) return new THREE.Quaternion()
  const s = Math.sin(angle) / angle
  return new THREE.Quaternion(v.x * s, v.y * s, v.z * s, Math.cos(angle))
}

// Control point that makes the curve through the keys smooth (squad); neighbours that don't exist fall back to the key.
function squadControl(prev, q, next) {
  const inv = q.clone().invert()
  const sum = new THREE.Vector3()
  if (next) sum.add(logQuat(inv.clone().multiply(next)))
  if (prev) sum.add(logQuat(inv.clone().multiply(prev)))
  return q.clone().multiply(expQuat(sum.multiplyScalar(-0.25)))
}

function squad(q0, q1, s0, s1, t) {
  const a = q0.clone().slerp(q1, t)
  const b = s0.clone().slerp(s1, t)
  return a.slerp(b, 2 * t * (1 - t))
}

// Add `count` frames inside every gap of a rotation track, on a smooth curve through the existing keys.
function blendQuaternionTrack(track, count) {
  const times = Array.from(track.times)
  const quats = times.map((_, i) => quatAt(track.values, i))
  for (let i = 1; i < quats.length; i++) if (quats[i].dot(quats[i - 1]) < 0) quats[i].set(-quats[i].x, -quats[i].y, -quats[i].z, -quats[i].w)
  const controls = quats.map((q, i) => squadControl(quats[i - 1], q, quats[i + 1]))
  const outTimes = []
  const outValues = []
  const push = (t, q) => {
    outTimes.push(t)
    outValues.push(q.x, q.y, q.z, q.w)
  }
  for (let i = 0; i < times.length; i++) {
    push(times[i], quats[i])
    if (i === times.length - 1 || times[i + 1] - times[i] < MIN_GAP) continue
    for (let k = 1; k <= count; k++) {
      const f = k / (count + 1)
      push(times[i] + (times[i + 1] - times[i]) * f, squad(quats[i], quats[i + 1], controls[i], controls[i + 1], f).normalize())
    }
  }
  return new THREE.QuaternionKeyframeTrack(track.name, outTimes, outValues)
}

// Same for a position track, with a smooth Hermite curve (tangents from the neighbouring keys).
function blendVectorTrack(track, count) {
  const times = Array.from(track.times)
  const n = track.getValueSize()
  const at = (i) => Array.from(track.values.slice(i * n, i * n + n))
  const tangent = (i) => {
    const lo = Math.max(0, i - 1)
    const hi = Math.min(times.length - 1, i + 1)
    const span = times[hi] - times[lo]
    const a = at(lo)
    const b = at(hi)
    return a.map((v, axis) => (span > 0 ? (b[axis] - v) / span : 0))
  }
  const outTimes = []
  const outValues = []
  for (let i = 0; i < times.length; i++) {
    outTimes.push(times[i])
    outValues.push(...at(i))
    if (i === times.length - 1 || times[i + 1] - times[i] < MIN_GAP) continue
    const dt = times[i + 1] - times[i]
    const p0 = at(i)
    const p1 = at(i + 1)
    const m0 = tangent(i)
    const m1 = tangent(i + 1)
    for (let k = 1; k <= count; k++) {
      const s = k / (count + 1)
      const s2 = s * s
      const s3 = s2 * s
      outTimes.push(times[i] + dt * s)
      for (let axis = 0; axis < n; axis++) {
        outValues.push(
          (2 * s3 - 3 * s2 + 1) * p0[axis] + (s3 - 2 * s2 + s) * dt * m0[axis] + (-2 * s3 + 3 * s2) * p1[axis] + (s3 - s2) * dt * m1[axis],
        )
      }
    }
  }
  return new THREE.VectorKeyframeTrack(track.name, outTimes, outValues)
}

// New tracks for a clip with `count` extra frames in every gap between keys, placed on a smooth curve instead of the
// straight line playback uses between keys. `channels` picks what gets the smoothing ({ pose, movement }); the other
// channel's tracks are returned untouched, so smoothing poses never changes where the character travels, and vice versa.
// Returns { tracks, added } — added is how many keys were inserted.
export function blendTracks(tracks, channels, count = 1) {
  const n = Math.max(1, Math.round(count))
  let added = 0
  const out = tracks.map((track) => {
    const channel = trackChannel(track)
    if (!channel || !channels[channel] || track.times.length < 2) return track
    if (track.getInterpolation() === THREE.InterpolateDiscrete) return track
    const blended = track.getValueSize() === 4 ? blendQuaternionTrack(track, n) : blendVectorTrack(track, n)
    added += blended.times.length - track.times.length
    return blended
  })
  return { tracks: out, added }
}

// The second half of "mirror and continue" for the character's own placement. `keys` are the placement keys of the
// part being mirrored ({ time, pos, quat }, starting at time 0). The result plays after them: the same path flipped
// left ↔ right across the character's own centre line, starting from where the first part ended and facing the way it
// ended, so travel carries straight on rather than jumping back to the start. With mirror=false, continue the same
// path without reflecting it. Times are offset by the last key's time, and the first key is skipped at the join.
export function mirrorRootContinuation(keys, mirror = true) {
  if (keys.length < 2) return []
  const first = keys[0]
  const last = keys[keys.length - 1]
  const firstInv = new THREE.Quaternion().fromArray(first.quat).invert()
  const lastQuat = new THREE.Quaternion().fromArray(last.quat)
  return keys.slice(1).map((k) => {
    const local = new THREE.Vector3(k.pos[0] - first.pos[0], k.pos[1] - first.pos[1], k.pos[2] - first.pos[2]).applyQuaternion(firstInv)
    if (mirror) local.x = -local.x
    const pos = local.applyQuaternion(lastQuat).add(new THREE.Vector3().fromArray(last.pos))
    const turn = firstInv.clone().multiply(new THREE.Quaternion().fromArray(k.quat))
    if (mirror) turn.set(turn.x, -turn.y, -turn.z, turn.w)
    const quat = lastQuat.clone().multiply(turn).normalize()
    return { time: last.time + (k.time - first.time), pos: pos.toArray(), quat: quat.toArray() }
  })
}
