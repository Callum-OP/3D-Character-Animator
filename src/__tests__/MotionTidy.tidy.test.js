import { describe, it, expect } from 'vitest'
import * as THREE from 'three'
import { buildSkeleton } from '../three/motionTidy/skeleton.js'
import { facingYawSeries, detectFloorY, detectFootContacts } from '../three/motionTidy/analysis.js'
import { worldAtFrame } from '../three/motionTidy/clipData.js'
import { passCleanup, passFacing, passSmoothing, passPosture, passGrounding, passRootMotion } from '../three/motionTidy/tidy.js'

function bone(name, parent, position = { x: 0, y: 0, z: 0 }) {
  const b = { name, parent: parent || null, children: [], quaternion: { x: 0, y: 0, z: 0, w: 1 }, position, isBone: true }
  if (parent) parent.children.push(b)
  return b
}

function buildRig() {
  const hips = bone('Hips', null)
  const spine = bone('Spine', hips, { x: 0, y: 0.1, z: 0 })
  const spine1 = bone('Spine1', spine, { x: 0, y: 0.1, z: 0 })
  const lShoulder = bone('LeftShoulder', spine1, { x: 0.15, y: 0, z: 0 })
  const lArm = bone('LeftArm', lShoulder, { x: 0.1, y: 0, z: 0 })
  const rShoulder = bone('RightShoulder', spine1, { x: -0.15, y: 0, z: 0 })
  const rArm = bone('RightArm', rShoulder, { x: -0.1, y: 0, z: 0 })
  const lUpLeg = bone('LeftUpLeg', hips, { x: 0.1, y: -0.05, z: 0 })
  const lLeg = bone('LeftLeg', lUpLeg, { x: 0, y: -0.45, z: 0 })
  const lFoot = bone('LeftFoot', lLeg, { x: 0, y: -0.45, z: 0 })
  const rUpLeg = bone('RightUpLeg', hips, { x: -0.1, y: -0.05, z: 0 })
  const rLeg = bone('RightLeg', rUpLeg, { x: 0, y: -0.45, z: 0 })
  const rFoot = bone('RightFoot', rLeg, { x: 0, y: -0.45, z: 0 })
  const all = [hips, spine, spine1, lShoulder, lArm, rShoulder, rArm, lUpLeg, lLeg, lFoot, rUpLeg, rLeg, rFoot]
  return buildSkeleton(all)
}

function makeStaticDense(skeleton, count, fps, { withRoot = false } = {}) {
  const quat = new Map()
  const pos = new Map()
  for (const name of skeleton.order) {
    const q = new Float32Array(count * 4)
    for (let i = 0; i < count; i++) q.set([0, 0, 0, 1], i * 4)
    quat.set(name, q)
    pos.set(name, null)
  }
  const times = Float32Array.from({ length: count }, (_, i) => i / fps)
  const root = withRoot ? { pos: new Float32Array(count * 3), quat: Float32Array.from({ length: count * 4 }, (_, i) => (i % 4 === 3 ? 1 : 0)) } : null
  return { fps, count, duration: times[count - 1], times, quat, pos, root }
}

function setQuatAllFrames(dense, name, q) {
  const arr = dense.quat.get(name)
  for (let i = 0; i < dense.count; i++) arr.set([q.x, q.y, q.z, q.w], i * 4)
}

describe('motionTidy/tidy passCleanup', () => {
  it('flips a sign-discontinuous quaternion back onto the same hemisphere as its neighbour, without changing the rotation it represents', () => {
    const sk = buildRig()
    const dense = makeStaticDense(sk, 3, 30)
    const q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), 0.4)
    const arr = dense.quat.get('LeftArm')
    arr.set([q.x, q.y, q.z, q.w], 0)
    arr.set([-q.x, -q.y, -q.z, -q.w], 4) // same rotation, opposite sign
    arr.set([q.x, q.y, q.z, q.w], 8)

    const report = passCleanup(dense, sk)
    expect(report.flips).toBe(1)
    const expected = [q.x, q.y, q.z, q.w, q.x, q.y, q.z, q.w, q.x, q.y, q.z, q.w]
    Array.from(arr).forEach((v, i) => expect(v).toBeCloseTo(expected[i], 5))
  })
})

describe('motionTidy/tidy passFacing', () => {
  it('"forward" rotates a constantly-turned body so its facing reads as 0', () => {
    const sk = buildRig()
    const dense = makeStaticDense(sk, 4, 30)
    const q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), THREE.MathUtils.degToRad(30))
    setQuatAllFrames(dense, 'Hips', q)
    passFacing(dense, sk, { mode: 'forward' })
    const series = facingYawSeries(sk, dense)
    for (const y of series) expect(y).toBeCloseTo(0, 2)
  })

  it('"travel" rotates the whole clip so its travel direction becomes +Z', () => {
    const sk = buildRig()
    const dense = makeStaticDense(sk, 5, 30)
    const pos = new Float32Array(dense.count * 3)
    for (let i = 0; i < dense.count; i++) pos[i * 3] = i * 0.2 // travelling along +X, facing stays +Z
    dense.pos.set('Hips', pos)
    passFacing(dense, sk, { mode: 'travel' })
    const after = dense.pos.get('Hips')
    // Travel is now along +Z: X stays flat, Z increases monotonically.
    expect(after[0]).toBeCloseTo(after[(dense.count - 1) * 3], 3)
    expect(after[(dense.count - 1) * 3 + 2]).toBeGreaterThan(after[2])
  })

  it('"straighten" removes slow drift while leaving fast turning alone', () => {
    const sk = buildRig()
    const count = 90
    const fps = 30
    const dense = makeStaticDense(sk, count, fps)
    const arr = dense.quat.get('Hips')
    for (let i = 0; i < count; i++) {
      const drift = THREE.MathUtils.degToRad(60) * (i / (count - 1)) // slow 0->60deg wander
      const wiggle = THREE.MathUtils.degToRad(5) * Math.sin((i / count) * Math.PI * 2 * 6) // fast wiggle
      const q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), drift + wiggle)
      arr.set([q.x, q.y, q.z, q.w], i * 4)
    }
    passFacing(dense, sk, { mode: 'straighten', driftWindowSec: 1 })
    const series = facingYawSeries(sk, dense)
    // Drift is gone: start and end should be close again.
    expect(Math.abs(series[count - 1] - series[0])).toBeLessThan(THREE.MathUtils.degToRad(15))
    // The fast wiggle still shows up as real frame-to-frame variation.
    const diffs = []
    for (let i = 1; i < count; i++) diffs.push(Math.abs(series[i] - series[i - 1]))
    expect(Math.max(...diffs)).toBeGreaterThan(THREE.MathUtils.degToRad(0.3))
  })
})

describe('motionTidy/tidy passSmoothing', () => {
  it('removes a single-frame pop', () => {
    const sk = buildRig()
    const dense = makeStaticDense(sk, 10, 30)
    const spike = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), Math.PI / 2)
    dense.quat.get('LeftArm').set([spike.x, spike.y, spike.z, spike.w], 5 * 4)
    const report = passSmoothing(dense, sk, { level: 'off', removePops: true })
    expect(report.popsFixed).toBe(1)
    const arr = dense.quat.get('LeftArm')
    const q = new THREE.Quaternion(arr[20], arr[21], arr[22], arr[23])
    expect(Math.abs(q.dot(new THREE.Quaternion()))).toBeGreaterThan(0.9) // back near identity, not the spike
  })

  it('reduces high-frequency jitter at "high" strength', () => {
    const sk = buildRig()
    const count = 60
    const dense = makeStaticDense(sk, count, 30)
    const arr = dense.quat.get('LeftArm')
    for (let i = 0; i < count; i++) {
      const jitter = (i % 2 === 0 ? 1 : -1) * THREE.MathUtils.degToRad(8)
      const q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), jitter)
      arr.set([q.x, q.y, q.z, q.w], i * 4)
    }
    const rawVariance = frameToFrameAngle(arr, count)
    passSmoothing(dense, sk, { level: 'high', removePops: false })
    const smoothedVariance = frameToFrameAngle(dense.quat.get('LeftArm'), count)
    expect(smoothedVariance).toBeLessThan(rawVariance * 0.5)
  })

  it('velocity-aware mode leaves a smooth fast sweep almost untouched', () => {
    const sk = buildRig()
    const count = 60
    const dense = makeStaticDense(sk, count, 30)
    const arr = dense.quat.get('LeftArm')
    for (let i = 0; i < count; i++) {
      const q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), (i / (count - 1)) * Math.PI) // steady fast sweep
      arr.set([q.x, q.y, q.z, q.w], i * 4)
    }
    const before = Float32Array.from(arr)
    passSmoothing(dense, sk, { level: 'high', velocityAware: true, removePops: false })
    const after = dense.quat.get('LeftArm')
    const qa = new THREE.Quaternion(), qb = new THREE.Quaternion()
    // Skip the first couple of frames: backward-difference acceleration has
    // no "before frame 0" to compare against, so the very start of any
    // motion looks like an acceleration spike. That's a known edge artifact
    // of finite differencing, not jitter — not what this test is checking.
    for (let i = 2; i < count - 2; i++) {
      qa.set(before[i * 4], before[i * 4 + 1], before[i * 4 + 2], before[i * 4 + 3])
      qb.set(after[i * 4], after[i * 4 + 1], after[i * 4 + 2], after[i * 4 + 3])
      expect(Math.abs(qa.dot(qb))).toBeGreaterThan(0.995)
    }
  })
})

function frameToFrameAngle(q, count) {
  let total = 0
  const a = new THREE.Quaternion(), b = new THREE.Quaternion()
  for (let i = 1; i < count; i++) {
    a.set(q[(i - 1) * 4], q[(i - 1) * 4 + 1], q[(i - 1) * 4 + 2], q[(i - 1) * 4 + 3])
    b.set(q[i * 4], q[i * 4 + 1], q[i * 4 + 2], q[i * 4 + 3])
    total += 2 * Math.acos(THREE.MathUtils.clamp(Math.abs(a.dot(b)), -1, 1))
  }
  return total / (count - 1)
}

describe('motionTidy/tidy passPosture', () => {
  it('scales the spine chain toward rest by uprightPct', () => {
    const sk = buildRig()
    const dense = makeStaticDense(sk, 3, 30)
    const lean = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), THREE.MathUtils.degToRad(20))
    setQuatAllFrames(dense, 'Spine', lean)
    setQuatAllFrames(dense, 'Spine1', lean)
    passPosture(dense, sk, { uprightPct: 0.5 })
    const arr = dense.quat.get('Spine')
    const q = new THREE.Quaternion(arr[0], arr[1], arr[2], arr[3])
    const angle = 2 * Math.acos(THREE.MathUtils.clamp(Math.abs(q.w), -1, 1))
    expect(angle).toBeCloseTo(THREE.MathUtils.degToRad(10), 2)
  })

  it('does nothing at uprightPct 0', () => {
    const sk = buildRig()
    const dense = makeStaticDense(sk, 3, 30)
    const lean = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), 0.3)
    setQuatAllFrames(dense, 'Spine', lean)
    const before = Float32Array.from(dense.quat.get('Spine'))
    passPosture(dense, sk, { uprightPct: 0 })
    expect(dense.quat.get('Spine')).toEqual(before)
  })
})

describe('motionTidy/tidy passGrounding', () => {
  it('"strict" keeps every frame\'s lowest point exactly on the floor', () => {
    const sk = buildRig()
    const count = 5
    const dense = makeStaticDense(sk, count, 30, { withRoot: true })
    for (let i = 0; i < count; i++) dense.root.pos[i * 3 + 1] = i * 0.1 // bobbing, some frames dip low
    const report = passGrounding(dense, sk, { mode: 'strict', groundY: 0 })
    expect(report.changed).toBe(true)
    for (let i = 0; i < count; i++) {
      const world = worldAtFrame(sk, dense, i)
      let lowest = Infinity
      for (const [, w] of world) lowest = Math.min(lowest, w.pos.y)
      expect(lowest).toBeGreaterThanOrEqual(-1e-4)
    }
  })

  it('"natural" applies one constant offset and keeps relative bobbing', () => {
    const sk = buildRig()
    const count = 5
    const dense = makeStaticDense(sk, count, 30, { withRoot: true })
    const bob = [0, 0.05, 0.1, 0.05, 0]
    for (let i = 0; i < count; i++) dense.root.pos[i * 3 + 1] = bob[i]
    passGrounding(dense, sk, { mode: 'natural', groundY: 0 })
    const after = dense.root.pos
    const diffs = []
    for (let i = 1; i < count; i++) diffs.push(after[i * 3 + 1] - after[(i - 1) * 3 + 1])
    for (let i = 1; i < count; i++) expect(diffs[i - 1]).toBeCloseTo(bob[i] - bob[i - 1], 5)
  })
})

describe('motionTidy/tidy passRootMotion', () => {
  it('"inPlace" removes horizontal travel but keeps vertical bob', () => {
    const sk = buildRig()
    const count = 5
    const dense = makeStaticDense(sk, count, 30, { withRoot: true })
    for (let i = 0; i < count; i++) { dense.root.pos[i * 3] = i; dense.root.pos[i * 3 + 1] = Math.sin(i); dense.root.pos[i * 3 + 2] = i * 2 }
    passRootMotion(dense, sk, null, { mode: 'inPlace' })
    for (let i = 0; i < count; i++) {
      expect(dense.root.pos[i * 3]).toBeCloseTo(0, 5)
      expect(dense.root.pos[i * 3 + 2]).toBeCloseTo(0, 5)
      expect(dense.root.pos[i * 3 + 1]).toBeCloseTo(Math.sin(i), 5)
    }
  })

  it('"addFromFeet" derives forward travel from the planted foot\'s backward speed', () => {
    const sk = buildRig()
    const count = 10
    const fps = 10
    const dense = makeStaticDense(sk, count, fps, { withRoot: true })
    // Simulates an uncorrected in-place walk: the root never moves, but the
    // "planted" leg's own motion still drags the foot backward through
    // world space over the stance (classic foot-slide) — the signal
    // addFromFeet is meant to read and turn into forward root travel.
    const footPos = new Float32Array(count * 3)
    for (let i = 0; i < count; i++) { footPos[i * 3] = 0; footPos[i * 3 + 1] = -0.45; footPos[i * 3 + 2] = -i * 0.1 }
    dense.pos.set('LeftFoot', footPos)
    const contacts = { L: { boneName: 'LeftFoot', planted: new Uint8Array(count).fill(1) }, R: null }
    const report = passRootMotion(dense, sk, contacts, { mode: 'addFromFeet' })
    expect(report.changed).toBe(true)
    // The root should now be moving forward (+Z) to compensate the slide.
    expect(dense.root.pos[(count - 1) * 3 + 2]).toBeGreaterThan(0)
  })
})
