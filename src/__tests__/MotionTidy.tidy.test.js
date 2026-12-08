import { describe, it, expect } from 'vitest'
import * as THREE from 'three'
import { buildSkeleton } from '../three/motionTidy/skeleton.js'
import { facingYawSeries, detectFloorY, detectFootContacts } from '../three/motionTidy/analysis.js'
import { worldAtFrame } from '../three/motionTidy/clipData.js'
import { passCleanup, passFacing, passSmoothing, passPosture, passGrounding, passRootMotion, passStraightenPath, passSubtleMovement, passExaggerateMovement } from '../three/motionTidy/tidy.js'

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

  // Regression: a fast gait (sprinting in particular) has a genuine flight
  // phase where NEITHER foot is planted — there's no contact to read any
  // velocity from on those frames at all. Before this fix they fell back to
  // the derived-velocity array's default of zero, which froze the root in
  // place for the whole flight phase and then jumped forward the instant a
  // foot landed again — a bursty "doesn't move, then jerks forward" result,
  // not real forward travel. Found by running the real pipeline against an
  // actual sprint mocap clip, where Hips.Z plateaued for long stretches
  // between sudden jumps. Fixed by interpolating the derived velocity
  // across those gaps instead of leaving it at zero.
  it('"addFromFeet" keeps moving smoothly through a flight phase where neither foot is planted', () => {
    const sk = buildRig()
    const count = 12
    const fps = 10
    const dense = makeStaticDense(sk, count, fps, { withRoot: true })
    // Foot is planted (and sliding backward at a steady rate) for frames
    // 1-3 and 8-10, with a long unplanted "flight" gap in between (4-7) —
    // like one footstrike, a flight phase, then the next footstrike.
    const footPos = new Float32Array(count * 3)
    const plantedArr = new Uint8Array(count)
    let slideZ = 0
    for (let i = 0; i < count; i++) {
      const stance = (i >= 1 && i <= 3) || (i >= 8 && i <= 10)
      plantedArr[i] = stance ? 1 : 0
      // Backward slide only accumulates while actually planted, same rate
      // both times, so a correct fill reproduces a constant forward speed
      // all the way through — including the gap.
      if (stance) slideZ -= 0.1
      footPos[i * 3] = 0
      footPos[i * 3 + 1] = -0.45
      footPos[i * 3 + 2] = slideZ
    }
    dense.pos.set('LeftFoot', footPos)
    const contacts = { L: { boneName: 'LeftFoot', planted: plantedArr }, R: null }
    passRootMotion(dense, sk, contacts, { mode: 'addFromFeet' })

    const z = (i) => dense.root.pos[i * 3 + 2]
    // Monotonically increasing all the way through, including the gap —
    // no plateau, no backward step.
    for (let i = 2; i < count; i++) expect(z(i)).toBeGreaterThan(z(i - 1))
    // And no sudden jump right as the gap ends compared to the steady
    // per-frame pace through the rest of the clip.
    const steadyStep = z(3) - z(2)
    const stepIntoGapEnd = z(9) - z(8)
    expect(Math.abs(stepIntoGapEnd - steadyStep)).toBeLessThan(steadyStep * 0.5)
  })

  // Regression: right at touchdown, a real foot's frame-to-frame delta can
  // still carry a burst of leftover swing motion — the foot hasn't yet
  // settled into the steady backward glide the rest of the stance shows —
  // which reads as a totally different, even reversed, instantaneous
  // velocity for that one frame. Taking that reading at face value (as a
  // naive per-frame velocity would) means the root steps BACKWARD for a
  // frame before resuming forward progress, which integrates into a
  // visible "move, stall, move" stutter once per stride. Found by
  // comparing a jog clip's per-component velocity against its own stride
  // pattern. Fixed by deriving one velocity per stance run (its median),
  // which a single contaminated edge frame can't skew.
  it('"addFromFeet" ignores a contaminated touchdown frame and keeps the stance\'s steady speed', () => {
    const sk = buildRig()
    const count = 10
    const fps = 10
    const dense = makeStaticDense(sk, count, fps, { withRoot: true })
    const footPos = new Float32Array(count * 3)
    const plantedArr = new Uint8Array(count)
    let z = 0
    for (let i = 0; i < count; i++) {
      plantedArr[i] = i >= 2 && i <= 7 ? 1 : 0
      if (i === 2) z += 0.3 // contaminated touchdown frame: jumps FORWARD, opposite the real glide
      else if (i >= 3 && i <= 7) z -= 0.1 // steady backward glide for the rest of the stance
      footPos[i * 3] = 0
      footPos[i * 3 + 1] = -0.45
      footPos[i * 3 + 2] = z
    }
    dense.pos.set('LeftFoot', footPos)
    const contacts = { L: { boneName: 'LeftFoot', planted: plantedArr }, R: null }
    passRootMotion(dense, sk, contacts, { mode: 'addFromFeet' })

    const rootZ = (i) => dense.root.pos[i * 3 + 2]
    // No backward step anywhere in the run, including right at touchdown...
    for (let i = 3; i <= 7; i++) expect(rootZ(i)).toBeGreaterThan(rootZ(i - 1))
    // ...and the step INTO touchdown matches the steady rest of the stance,
    // rather than reflecting the contaminated frame's own reversed delta.
    const touchdownStep = rootZ(2) - rootZ(1)
    const steadyStep = rootZ(5) - rootZ(4)
    expect(touchdownStep).toBeCloseTo(steadyStep, 5)
  })
})

describe('motionTidy/tidy passStraightenPath', () => {
  // buildRig's LeftUpLeg/RightUpLeg sit at pure +-X with identity rotation,
  // which bodyYawAtFrame reads as yaw 0 — i.e. facing world +Z — for every
  // frame here (no quaternion track is touched), so "straight" means "pure
  // Z, no X drift" throughout these tests.
  it('removes sideways drift from a path that curves while the character keeps facing +Z', () => {
    const sk = buildRig()
    const count = 6
    const dense = makeStaticDense(sk, count, 10, { withRoot: true })
    const curveX = [0, 0.05, 0.15, 0.3, 0.5, 0.75]
    for (let i = 0; i < count; i++) {
      dense.root.pos[i * 3] = curveX[i]
      dense.root.pos[i * 3 + 2] = i * 0.1 // steady straight-ahead progress
    }
    const report = passStraightenPath(dense, sk, { strength: 1 })
    expect(report.changed).toBe(true)
    for (let i = 0; i < count; i++) {
      expect(dense.root.pos[i * 3]).toBeCloseTo(0, 5) // all sideways drift removed
      expect(dense.root.pos[i * 3 + 2]).toBeCloseTo(i * 0.1, 5) // forward pacing untouched
    }
  })

  it('only partially straightens at a fractional strength', () => {
    const sk = buildRig()
    const count = 3
    const dense = makeStaticDense(sk, count, 10, { withRoot: true })
    dense.root.pos[1 * 3] = 0.4 // frame 1's sideways drift
    dense.root.pos[1 * 3 + 2] = 0.1
    passStraightenPath(dense, sk, { strength: 0.5 })
    expect(dense.root.pos[1 * 3]).toBeCloseTo(0.2, 5) // halfway back toward 0
  })

  it('leaves the path untouched at strength 0', () => {
    const sk = buildRig()
    const count = 3
    const dense = makeStaticDense(sk, count, 10, { withRoot: true })
    dense.root.pos[1 * 3] = 0.4
    const report = passStraightenPath(dense, sk, { strength: 0 })
    expect(report.changed).toBe(false)
    expect(dense.root.pos[1 * 3]).toBeCloseTo(0.4, 5)
  })
})

describe('motionTidy/tidy passSubtleMovement', () => {
  function angleOf(q) { return 2 * Math.acos(THREE.MathUtils.clamp(Math.abs(q.w), -1, 1)) }
  function quatAt(dense, name, i) {
    const arr = dense.quat.get(name)
    return new THREE.Quaternion(arr[i * 4], arr[i * 4 + 1], arr[i * 4 + 2], arr[i * 4 + 3])
  }
  // A sharp triangular swing (ramps up to a peak, then back down) — a
  // simple shape to check that slowing a bone down rounds off its peak
  // without needing to hand-predict the exact one-euro filter output.
  function setTriangleSwing(dense, name) {
    const arr = dense.quat.get(name)
    const peak = (dense.count - 1) / 2
    for (let i = 0; i < dense.count; i++) {
      const angle = 0.8 * (1 - Math.abs(i - peak) / peak)
      const q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), angle)
      arr.set([q.x, q.y, q.z, q.w], i * 4)
    }
  }

  it('slows upper-body rotation (spine, arms), rounding off a sharp peak, and leaves the lower body untouched', () => {
    const sk = buildRig()
    const dense = makeStaticDense(sk, 11, 30)
    setTriangleSwing(dense, 'Spine')
    setTriangleSwing(dense, 'LeftArm')
    setTriangleSwing(dense, 'LeftUpLeg')
    const originalLegPeak = angleOf(quatAt(dense, 'LeftUpLeg', 5))

    const report = passSubtleMovement(dense, sk, { upperPct: 0.8, lowerPct: 0 })
    expect(report.changed).toBe(true)
    expect(angleOf(quatAt(dense, 'Spine', 5))).toBeLessThan(0.75) // peak rounded off
    expect(angleOf(quatAt(dense, 'LeftArm', 5))).toBeLessThan(0.75)
    expect(angleOf(quatAt(dense, 'LeftUpLeg', 5))).toBeCloseTo(originalLegPeak, 5) // lower body untouched
  })

  it('slows lower-body rotation (hips, legs), rounding off a sharp peak, and leaves the upper body untouched', () => {
    const sk = buildRig()
    const dense = makeStaticDense(sk, 11, 30)
    setTriangleSwing(dense, 'Hips')
    setTriangleSwing(dense, 'LeftUpLeg')
    setTriangleSwing(dense, 'Spine')
    const originalSpinePeak = angleOf(quatAt(dense, 'Spine', 5))

    const report = passSubtleMovement(dense, sk, { upperPct: 0, lowerPct: 0.8 })
    expect(report.changed).toBe(true)
    expect(angleOf(quatAt(dense, 'Hips', 5))).toBeLessThan(0.75)
    expect(angleOf(quatAt(dense, 'LeftUpLeg', 5))).toBeLessThan(0.75)
    expect(angleOf(quatAt(dense, 'Spine', 5))).toBeCloseTo(originalSpinePeak, 5) // upper body untouched
  })

  it('is a no-op when both percentages are 0', () => {
    const sk = buildRig()
    const dense = makeStaticDense(sk, 11, 30)
    setTriangleSwing(dense, 'Spine')
    const before = angleOf(quatAt(dense, 'Spine', 5))
    const report = passSubtleMovement(dense, sk, { upperPct: 0, lowerPct: 0 })
    expect(report.changed).toBe(false)
    expect(angleOf(quatAt(dense, 'Spine', 5))).toBeCloseTo(before, 5)
  })
})

describe('motionTidy/tidy passRootMotion slow-down after the last stride', () => {
  // Foot planted (sliding back steadily) for frames 1-5, then lifted for
  // the rest of the clip — the stepping has stopped.
  function stopAfterStride(opts) {
    const sk = buildRig()
    const count = 20
    const fps = 10
    const dense = makeStaticDense(sk, count, fps, { withRoot: true })
    const footPos = new Float32Array(count * 3)
    const planted = new Uint8Array(count)
    let z = 0
    for (let i = 0; i < count; i++) {
      planted[i] = i >= 1 && i <= 5 ? 1 : 0
      if (planted[i]) z -= 0.1
      footPos[i * 3 + 1] = -0.45; footPos[i * 3 + 2] = z
    }
    dense.pos.set('LeftFoot', footPos)
    passRootMotion(dense, sk, { L: { boneName: 'LeftFoot', planted }, R: null }, { mode: 'addFromFeet', ...opts })
    return (i) => dense.root.pos[i * 3 + 2]
  }

  it('eases the body to a stop instead of gliding at full speed to the end', () => {
    const z = stopAfterStride({ slowDownSec: 0.5 })
    const strideStep = z(4) - z(3)
    expect(strideStep).toBeGreaterThan(0)
    // Decelerating right after the stride ends, never reversing...
    for (let i = 7; i < 20; i++) {
      expect(z(i) - z(i - 1)).toBeGreaterThanOrEqual(-1e-6)
      expect(z(i) - z(i - 1)).toBeLessThanOrEqual(z(i - 1) - z(i - 2) + 1e-6)
    }
    // ...and effectively stopped by the end.
    expect(z(19) - z(18)).toBeLessThan(strideStep * 0.05)
  })

  it('keeps the old full-speed hold when turned off', () => {
    const z = stopAfterStride({ slowDown: false })
    expect(z(19) - z(18)).toBeCloseTo(z(4) - z(3), 5)
  })
})

describe('motionTidy/tidy passGrounding by lowest body part, smoothed', () => {
  it('"body" grounds by whichever bone is lowest, not just the feet', () => {
    const sk = buildRig()
    const dense = makeStaticDense(sk, 3, 30, { withRoot: true })
    // Lying down: rotate the hips 90deg so the body is horizontal; the feet
    // are no longer the lowest point on their own.
    const lie = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), Math.PI / 2)
    setQuatAllFrames(dense, 'Hips', lie)
    for (let i = 0; i < 3; i++) dense.root.pos[i * 3 + 1] = 1
    passGrounding(dense, sk, { mode: 'strict', parts: 'body', groundY: 0 })
    for (let i = 0; i < 3; i++) {
      let lowest = Infinity
      for (const [, w] of worldAtFrame(sk, dense, i)) lowest = Math.min(lowest, w.pos.y)
      expect(lowest).toBeCloseTo(0, 4)
    }
  })

  it('smoothness spreads out the hop when the lowest point suddenly changes', () => {
    const sk = buildRig()
    const count = 31
    const run = (smoothness) => {
      const dense = makeStaticDense(sk, count, 30, { withRoot: true })
      // From frame 15 both legs swing up level (a sit/drop), so the lowest
      // point jumps from the feet to the hips in one frame.
      const up = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), -Math.PI / 2)
      for (const leg of ['LeftUpLeg', 'RightUpLeg']) {
        const arr = dense.quat.get(leg)
        for (let i = 15; i < count; i++) arr.set([up.x, up.y, up.z, up.w], i * 4)
      }
      passGrounding(dense, sk, { mode: 'strict', parts: 'body', groundY: 0, smoothness })
      let maxJump = 0
      for (let i = 1; i < count; i++) maxJump = Math.max(maxJump, Math.abs(dense.root.pos[i * 3 + 1] - dense.root.pos[(i - 1) * 3 + 1]))
      return maxJump
    }
    const snapped = run(0), smooth = run(1)
    expect(snapped).toBeGreaterThan(0.5) // exact grounding drops the body in one frame
    expect(smooth).toBeLessThan(snapped * 0.3) // smoothed: spread over several frames
  })
})

describe('motionTidy/tidy passExaggerateMovement', () => {
  function angleBetween(a, b) { return 2 * Math.acos(THREE.MathUtils.clamp(Math.abs(a.dot(b)), -1, 1)) }
  function quatAt(dense, name, i) {
    const arr = dense.quat.get(name)
    return new THREE.Quaternion(arr[i * 4], arr[i * 4 + 1], arr[i * 4 + 2], arr[i * 4 + 3])
  }
  function setSwing(dense, name, amp) {
    const arr = dense.quat.get(name)
    for (let i = 0; i < dense.count; i++) {
      const q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), amp * Math.sin((i / dense.count) * Math.PI * 2))
      arr.set([q.x, q.y, q.z, q.w], i * 4)
    }
  }
  function range(dense, name) {
    let max = 0
    for (let i = 0; i < dense.count; i++) for (let j = i + 1; j < dense.count; j++) max = Math.max(max, angleBetween(quatAt(dense, name, i), quatAt(dense, name, j)))
    return max
  }

  it('widens the lower body\'s swing and leaves the upper body alone', () => {
    const sk = buildRig()
    const dense = makeStaticDense(sk, 30, 30)
    setSwing(dense, 'LeftUpLeg', 0.3)
    setSwing(dense, 'LeftArm', 0.3)
    const legBefore = range(dense, 'LeftUpLeg'), armBefore = range(dense, 'LeftArm')
    const report = passExaggerateMovement(dense, sk, { lowerPct: 1, snap: false })
    expect(report.changed).toBe(true)
    expect(range(dense, 'LeftUpLeg')).toBeCloseTo(legBefore * 2, 2)
    expect(range(dense, 'LeftArm')).toBeCloseTo(armBefore, 5)
  })

  it('exaggerates around the clip\'s average pose, not the rest pose', () => {
    const sk = buildRig()
    const dense = makeStaticDense(sk, 30, 30)
    // Arm held well away from rest the whole time, with a small swing.
    const arr = dense.quat.get('LeftArm')
    for (let i = 0; i < dense.count; i++) {
      const q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), 1.0 + 0.1 * Math.sin((i / dense.count) * Math.PI * 2))
      arr.set([q.x, q.y, q.z, q.w], i * 4)
    }
    passExaggerateMovement(dense, sk, { upperPct: 1, snap: false })
    // The held angle (~1.0) stays put; only the swing around it grows.
    let sum = 0
    for (let i = 0; i < dense.count; i++) { const q = quatAt(dense, 'LeftArm', i); sum += 2 * Math.acos(Math.min(1, Math.abs(q.w))) }
    expect(sum / dense.count).toBeCloseTo(1.0, 1)
  })

  it('snap makes quick moves faster', () => {
    const sk = buildRig()
    const make = () => { const d = makeStaticDense(sk, 30, 30); setSwing(d, 'LeftArm', 0.3); return d }
    const peakStep = (d) => { let m = 0; for (let i = 1; i < d.count; i++) m = Math.max(m, angleBetween(quatAt(d, 'LeftArm', i), quatAt(d, 'LeftArm', i - 1))); return m }
    const plain = make(); passExaggerateMovement(plain, sk, { upperPct: 0.5, snap: false })
    const snappy = make(); passExaggerateMovement(snappy, sk, { upperPct: 0.5, snap: true })
    expect(peakStep(snappy)).toBeGreaterThan(peakStep(plain))
  })

  it('is a no-op at 0%', () => {
    const sk = buildRig()
    const dense = makeStaticDense(sk, 10, 30)
    setSwing(dense, 'LeftArm', 0.3)
    const before = Float32Array.from(dense.quat.get('LeftArm'))
    expect(passExaggerateMovement(dense, sk, { upperPct: 0, lowerPct: 0 }).changed).toBe(false)
    expect(dense.quat.get('LeftArm')).toEqual(before)
  })
})
