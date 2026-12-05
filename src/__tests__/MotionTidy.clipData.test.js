import { describe, it, expect } from 'vitest'
import * as THREE from 'three'
import { buildSkeleton } from '../three/motionTidy/skeleton.js'
import { readClipDense, writeClipTracks, worldAtFrame, makeUniformTimes } from '../three/motionTidy/clipData.js'

// Real THREE.Bone instances: these tiny skeletons have too few anatomically-
// named bones for classifyBone alone, so buildSkeleton falls through to the
// hierarchy-shape guess (guessSlotsByHierarchy), which needs real
// Object3D.updateWorldMatrix/getWorldPosition — harmless here since these
// tests only exercise resampling/FK, not slot classification.
function bone(name, parent, position = { x: 0, y: 0, z: 0 }, quaternion = { x: 0, y: 0, z: 0, w: 1 }) {
  const b = new THREE.Bone()
  b.name = name
  b.position.set(position.x, position.y, position.z)
  b.quaternion.set(quaternion.x, quaternion.y, quaternion.z, quaternion.w)
  if (parent) parent.add(b)
  return b
}

describe('motionTidy/clipData makeUniformTimes', () => {
  it('spans [0, duration] inclusive at the requested fps', () => {
    const times = makeUniformTimes(1, 30)
    expect(times[0]).toBe(0)
    expect(times[times.length - 1]).toBe(1)
    expect(times.length).toBe(31)
  })
})

describe('motionTidy/clipData readClipDense', () => {
  it('resamples a constant rotation without flipping across the +/-180deg boundary', () => {
    const q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), Math.PI / 2)
    const qNeg = new THREE.Quaternion(-q.x, -q.y, -q.z, -q.w) // same rotation, opposite hemisphere
    const track = new THREE.QuaternionKeyframeTrack('Bone.quaternion', [0, 1], [q.x, q.y, q.z, q.w, qNeg.x, qNeg.y, qNeg.z, qNeg.w])
    const clip = new THREE.AnimationClip('t', 1, [track])
    const sk = buildSkeleton([bone('Bone', null)])

    const dense = readClipDense(clip, sk, 10)
    const out = dense.quat.get('Bone')
    for (let i = 0; i < dense.count; i++) {
      const f = new THREE.Quaternion(out[i * 4], out[i * 4 + 1], out[i * 4 + 2], out[i * 4 + 3])
      expect(Math.abs(f.dot(q))).toBeGreaterThan(0.999)
    }
  })

  it('falls back to the rest rotation for a bone with no track in the clip', () => {
    const restQ = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), 0.3)
    const root = bone('A', null)
    const child = bone('B', root, { x: 1, y: 0, z: 0 }, { x: restQ.x, y: restQ.y, z: restQ.z, w: restQ.w })
    const track = new THREE.QuaternionKeyframeTrack('A.quaternion', [0, 1], [0, 0, 0, 1, 0, 0, 0, 1])
    const clip = new THREE.AnimationClip('t', 1, [track])
    const sk = buildSkeleton([root, child])

    const dense = readClipDense(clip, sk, 5)
    const out = dense.quat.get('B')
    for (let i = 0; i < dense.count; i++) {
      expect(out[i * 4]).toBeCloseTo(restQ.x, 5)
      expect(out[i * 4 + 1]).toBeCloseTo(restQ.y, 5)
      expect(out[i * 4 + 2]).toBeCloseTo(restQ.z, 5)
      expect(out[i * 4 + 3]).toBeCloseTo(restQ.w, 5)
    }
  })

  it('reads a root (.position/.quaternion) track separately from bone tracks', () => {
    const root = bone('A', null)
    const posTrack = new THREE.VectorKeyframeTrack('.position', [0, 1], [0, 0, 0, 2, 0, 0])
    const quatTrack = new THREE.QuaternionKeyframeTrack('A.quaternion', [0, 1], [0, 0, 0, 1, 0, 0, 0, 1])
    const clip = new THREE.AnimationClip('t', 1, [posTrack, quatTrack])
    const sk = buildSkeleton([root])

    const dense = readClipDense(clip, sk, 2)
    expect(dense.root).not.toBeNull()
    expect(dense.root.pos[0]).toBeCloseTo(0, 5)
    expect(dense.root.pos[dense.root.pos.length - 3]).toBeCloseTo(2, 5)
  })
})

describe('motionTidy/clipData writeClipTracks', () => {
  it('round-trips frame count and endpoints for an animated bone', () => {
    const q0 = new THREE.Quaternion()
    const q1 = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), Math.PI / 2)
    const track = new THREE.QuaternionKeyframeTrack('Bone.quaternion', [0, 1], [q0.x, q0.y, q0.z, q0.w, q1.x, q1.y, q1.z, q1.w])
    const clip = new THREE.AnimationClip('t', 1, [track])
    const sk = buildSkeleton([bone('Bone', null)])

    const dense = readClipDense(clip, sk, 4)
    const out = writeClipTracks(dense, sk)
    expect(out.duration).toBe(1)
    expect(out.tracks.Bone.length).toBe(dense.count)
    expect(out.tracks.Bone[0].quat).toEqual([q0.x, q0.y, q0.z, q0.w])
    const last = out.tracks.Bone[out.tracks.Bone.length - 1]
    expect(last.quat[0]).toBeCloseTo(q1.x, 5)
    expect(last.quat[3]).toBeCloseTo(q1.w, 5)
  })

  it('uses the rest position for bones with no position track', () => {
    const root = bone('A', null, { x: 0.5, y: 0, z: 0 })
    const track = new THREE.QuaternionKeyframeTrack('A.quaternion', [0, 1], [0, 0, 0, 1, 0, 0, 0, 1])
    const clip = new THREE.AnimationClip('t', 1, [track])
    const sk = buildSkeleton([root])
    const dense = readClipDense(clip, sk, 2)
    const out = writeClipTracks(dense, sk)
    expect(out.tracks.A[0].pos).toEqual([0.5, 0, 0])
  })
})

describe('motionTidy/clipData worldAtFrame (forward kinematics)', () => {
  it('composes parent rotation into a child bone world position', () => {
    const root = bone('A', null)
    const child = bone('B', root, { x: 1, y: 0, z: 0 })
    const q0 = new THREE.Quaternion()
    const q1 = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), Math.PI / 2)
    const track = new THREE.QuaternionKeyframeTrack('A.quaternion', [0, 1], [q0.x, q0.y, q0.z, q0.w, q1.x, q1.y, q1.z, q1.w])
    const clip = new THREE.AnimationClip('t', 1, [track])
    const sk = buildSkeleton([root, child])
    const dense = readClipDense(clip, sk, 2) // frames at t=0, 0.5, 1

    const atStart = worldAtFrame(sk, dense, 0)
    expect(atStart.get('B').pos.x).toBeCloseTo(1, 5)
    expect(atStart.get('B').pos.z).toBeCloseTo(0, 5)

    const atEnd = worldAtFrame(sk, dense, dense.count - 1)
    // A 90deg rotation about Y swings local +X onto -Z (right-hand rule).
    expect(atEnd.get('B').pos.x).toBeCloseTo(0, 4)
    expect(atEnd.get('B').pos.z).toBeCloseTo(-1, 4)
  })

  it('offsets everything by a root (.position/.quaternion) track when present', () => {
    const root = bone('A', null)
    const posTrack = new THREE.VectorKeyframeTrack('.position', [0, 1], [0, 0, 0, 0, 0, 5])
    const quatTrack = new THREE.QuaternionKeyframeTrack('A.quaternion', [0, 1], [0, 0, 0, 1, 0, 0, 0, 1])
    const clip = new THREE.AnimationClip('t', 1, [posTrack, quatTrack])
    const sk = buildSkeleton([root])
    const dense = readClipDense(clip, sk, 2)
    const atEnd = worldAtFrame(sk, dense, dense.count - 1)
    expect(atEnd.get('A').pos.z).toBeCloseTo(5, 5)
  })
})
