// ---------------------------------------------------------------------------
// Motion Tidy: clip <-> dense per-frame array, at a chosen fps.
//
// Reading relies on THREE's own KeyframeTrack interpolants rather than a
// hand-rolled resampler: a QuaternionKeyframeTrack's interpolant already
// slerps between keys (shortest path, no euler round-trip), so sampling it on
// a uniform grid IS the "resample by quaternion slerp" the brief asks for,
// with no extra code to get wrong. Writing back produces the same sparse
// {time, quat, pos} per-bone shape buildEditClip/clipFromTracks already take
// (see animation.js), one key per dense frame.
//
// No React, no live scene/renderer — only THREE's plain data classes
// (AnimationClip, KeyframeTrack, Quaternion, Vector3), so this is testable
// with a synthetic AnimationClip and no model loaded.
// ---------------------------------------------------------------------------
import * as THREE from 'three'

export function makeUniformTimes(duration, fps) {
  const count = Math.max(2, Math.round(duration * fps) + 1)
  const times = new Float32Array(count)
  for (let i = 0; i < count; i++) times[i] = Math.min(duration, i / fps)
  return times
}

function trackNodeName(name) {
  return THREE.PropertyBinding.parseTrackName(name).nodeName
}

// Read a THREE.AnimationClip into a dense per-frame array at `fps`.
// `skeleton` (buildSkeleton's output) supplies the rest pose used for any
// bone the clip doesn't actually animate, so an unanimated bone keeps its
// rest rotation instead of silently flattening to identity.
export function readClipDense(clip, skeleton, fps) {
  const duration = clip.duration
  const times = makeUniformTimes(duration, fps)
  const count = times.length
  const quatTracks = new Map()
  const posTracks = new Map()
  let rootQuatTrack = null
  let rootPosTrack = null
  for (const track of clip.tracks) {
    const node = trackNodeName(track.name)
    const isQuat = /\.quaternion$/.test(track.name)
    const isPos = /\.position$/.test(track.name)
    if (node === '' || node == null) {
      if (isQuat) rootQuatTrack = track
      if (isPos) rootPosTrack = track
      continue
    }
    if (isQuat) quatTracks.set(node, track)
    else if (isPos) posTracks.set(node, track)
  }

  const quat = new Map()
  const pos = new Map()
  const q = new THREE.Quaternion()
  const p = new THREE.Vector3()
  for (const name of skeleton.order) {
    const info = skeleton.byName.get(name)
    const qTrack = quatTracks.get(name)
    const pTrack = posTracks.get(name)
    const qOut = new Float32Array(count * 4)
    const pOut = pTrack ? new Float32Array(count * 3) : null
    const qInterp = qTrack ? qTrack.createInterpolant() : null
    const pInterp = pTrack ? pTrack.createInterpolant() : null
    for (let i = 0; i < count; i++) {
      if (qInterp) {
        const v = qInterp.evaluate(times[i])
        q.set(v[0], v[1], v[2], v[3])
      } else {
        q.copy(info.restQuat)
      }
      qOut[i * 4] = q.x; qOut[i * 4 + 1] = q.y; qOut[i * 4 + 2] = q.z; qOut[i * 4 + 3] = q.w
      if (pOut) {
        const v = pInterp.evaluate(times[i])
        pOut[i * 3] = v[0]; pOut[i * 3 + 1] = v[1]; pOut[i * 3 + 2] = v[2]
      }
    }
    quat.set(name, qOut)
    pos.set(name, pOut)
  }

  let root = null
  if (rootQuatTrack || rootPosTrack) {
    const rq = new Float32Array(count * 4)
    const rp = new Float32Array(count * 3)
    const qInterp = rootQuatTrack ? rootQuatTrack.createInterpolant() : null
    const pInterp = rootPosTrack ? rootPosTrack.createInterpolant() : null
    for (let i = 0; i < count; i++) {
      if (qInterp) { const v = qInterp.evaluate(times[i]); q.set(v[0], v[1], v[2], v[3]) } else q.identity()
      rq[i * 4] = q.x; rq[i * 4 + 1] = q.y; rq[i * 4 + 2] = q.z; rq[i * 4 + 3] = q.w
      if (pInterp) { const v = pInterp.evaluate(times[i]); p.set(v[0], v[1], v[2]) } else p.set(0, 0, 0)
      rp[i * 3] = p.x; rp[i * 3 + 1] = p.y; rp[i * 3 + 2] = p.z
    }
    root = { pos: rp, quat: rq }
  }

  return { fps, count, duration, times, quat, pos, root }
}

// Dense array -> the sparse {time, quat, pos} per-bone shape that
// buildEditClip/clipFromTracks (animation.js) build a THREE.AnimationClip
// from. One key per dense frame — simplest and correct; nothing downstream
// needs key-count pruning (sampleClipRange-fed callers like mirrorClip don't
// prune either until pruneStaticTracks runs on the result).
export function writeClipTracks(dense, skeleton) {
  const tracks = {}
  for (const name of skeleton.order) {
    const q = dense.quat.get(name)
    const p = dense.pos.get(name)
    if (!q) continue
    const keys = []
    for (let i = 0; i < dense.count; i++) {
      const key = { time: dense.times[i], quat: [q[i * 4], q[i * 4 + 1], q[i * 4 + 2], q[i * 4 + 3]] }
      if (p) key.pos = [p[i * 3], p[i * 3 + 1], p[i * 3 + 2]]
      else {
        const rp = skeleton.byName.get(name).restPos
        key.pos = [rp.x, rp.y, rp.z]
      }
      keys.push(key)
    }
    tracks[name] = keys
  }
  let root = null
  if (dense.root) {
    root = []
    for (let i = 0; i < dense.count; i++) {
      root.push({
        time: dense.times[i],
        pos: [dense.root.pos[i * 3], dense.root.pos[i * 3 + 1], dense.root.pos[i * 3 + 2]],
        quat: [dense.root.quat[i * 4], dense.root.quat[i * 4 + 1], dense.root.quat[i * 4 + 2], dense.root.quat[i * 4 + 3]],
      })
    }
  }
  return { tracks, root, duration: dense.duration }
}

const _p = new THREE.Vector3()
const _q = new THREE.Quaternion()

// World position/rotation of every bone at one dense frame, via forward
// kinematics over the skeleton hierarchy (root-first order guarantees each
// bone's parent is already resolved). Allocates fresh Vector3/Quaternion per
// bone so callers can hold onto the result frame-to-frame if useful.
export function worldAtFrame(skeleton, dense, frameIndex) {
  const out = new Map()
  for (const name of skeleton.order) {
    const info = skeleton.byName.get(name)
    const q = dense.quat.get(name)
    const p = dense.pos.get(name)
    const localQuat = q
      ? new THREE.Quaternion(q[frameIndex * 4], q[frameIndex * 4 + 1], q[frameIndex * 4 + 2], q[frameIndex * 4 + 3])
      : new THREE.Quaternion(info.restQuat.x, info.restQuat.y, info.restQuat.z, info.restQuat.w)
    const localPos = p
      ? new THREE.Vector3(p[frameIndex * 3], p[frameIndex * 3 + 1], p[frameIndex * 3 + 2])
      : new THREE.Vector3(info.restPos.x, info.restPos.y, info.restPos.z)

    const parent = info.parent ? out.get(info.parent) : null
    let worldPos, worldQuat
    if (parent) {
      worldQuat = parent.quat.clone().multiply(localQuat)
      worldPos = localPos.clone().applyQuaternion(parent.quat).add(parent.pos)
    } else {
      worldQuat = localQuat.clone()
      worldPos = localPos.clone()
      if (dense.root) {
        _q.set(dense.root.quat[frameIndex * 4], dense.root.quat[frameIndex * 4 + 1], dense.root.quat[frameIndex * 4 + 2], dense.root.quat[frameIndex * 4 + 3])
        _p.set(dense.root.pos[frameIndex * 3], dense.root.pos[frameIndex * 3 + 1], dense.root.pos[frameIndex * 3 + 2])
        worldQuat = _q.clone().multiply(worldQuat)
        worldPos = worldPos.clone().applyQuaternion(_q).add(_p)
      }
    }
    out.set(name, { pos: worldPos, quat: worldQuat })
  }
  return out
}
