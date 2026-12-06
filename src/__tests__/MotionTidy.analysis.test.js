import { describe, it, expect } from 'vitest'
import * as THREE from 'three'
import { buildSkeleton } from '../three/motionTidy/skeleton.js'
import { detectFloorY, facingYawSeries, bodyYawAtFrame, detectFootContacts, detectPops, findStridePeriod } from '../three/motionTidy/analysis.js'
import { worldAtFrame } from '../three/motionTidy/clipData.js'

function bone(name, parent, position = { x: 0, y: 0, z: 0 }) {
  const b = { name, parent: parent || null, children: [], quaternion: { x: 0, y: 0, z: 0, w: 1 }, position, isBone: true }
  if (parent) parent.children.push(b)
  return b
}

// A small named rig (enough slots for classifyBone alone, no hierarchy-guess
// needed) with legs, feet, shoulders/arms and a spine — what the analysis
// passes below (floor, facing, foot contact) all read from.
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
  return { skeleton: buildSkeleton(all), bones: { hips, lFoot, rFoot } }
}

// A dense array with every bone at its rest pose, for `count` uniform frames
// at `fps`. Individual bones can be overridden per-test with setQuat/setPos.
function makeStaticDense(skeleton, count, fps) {
  const quat = new Map()
  const pos = new Map()
  for (const name of skeleton.order) {
    const q = new Float32Array(count * 4)
    for (let i = 0; i < count; i++) q.set([0, 0, 0, 1], i * 4)
    quat.set(name, q)
    pos.set(name, null)
  }
  const times = Float32Array.from({ length: count }, (_, i) => i / fps)
  return { fps, count, duration: times[count - 1], times, quat, pos, root: null }
}

function setQuatAllFrames(dense, name, q) {
  const arr = dense.quat.get(name)
  for (let i = 0; i < dense.count; i++) arr.set([q.x, q.y, q.z, q.w], i * 4)
}

describe('motionTidy/analysis detectFloorY', () => {
  it('finds the lowest foot height across the clip', () => {
    const { skeleton } = buildRig()
    const dense = makeStaticDense(skeleton, 3, 30)
    expect(detectFloorY(skeleton, dense)).toBeCloseTo(-0.95, 5)
  })
})

describe('motionTidy/analysis facing', () => {
  it('reads yaw 0 for a rig facing +Z at rest', () => {
    const { skeleton } = buildRig()
    const dense = makeStaticDense(skeleton, 1, 30)
    const world = worldAtFrame(skeleton, dense, 0)
    expect(bodyYawAtFrame(skeleton, world)).toBeCloseTo(0, 4)
  })

  it('tracks a 90deg hip turn as a 90deg facing change', () => {
    const { skeleton } = buildRig()
    const dense = makeStaticDense(skeleton, 2, 30)
    const q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), Math.PI / 2)
    setQuatAllFrames(dense, 'Hips', q)
    const series = facingYawSeries(skeleton, dense)
    expect(series[0]).toBeCloseTo(Math.PI / 2, 3)
    expect(series[1]).toBeCloseTo(Math.PI / 2, 3)
  })
})

describe('motionTidy/analysis detectFootContacts', () => {
  it('marks a lifted foot as swing and a grounded, still foot as stance', () => {
    const { skeleton } = buildRig()
    const count = 10
    const dense = makeStaticDense(skeleton, count, 10) // dt = 0.1s
    const footPos = dense.pos.get('LeftFoot') || new Float32Array(count * 3)
    for (let i = 0; i < count; i++) {
      const lifted = i >= 5
      footPos[i * 3] = 0
      footPos[i * 3 + 1] = lifted ? -0.15 : -0.45 // +0.3m above rest while swinging
      footPos[i * 3 + 2] = 0
    }
    dense.pos.set('LeftFoot', footPos)

    const floor = detectFloorY(skeleton, dense)
    const contacts = detectFootContacts(skeleton, dense, floor, { minDuration: 0 })
    expect(Array.from(contacts.L.planted)).toEqual([1, 1, 1, 1, 1, 0, 0, 0, 0, 0])
    // The untouched right foot stays planted the whole clip.
    expect(Array.from(contacts.R.planted)).toEqual(new Array(count).fill(1))
  })

  it('treats a foot sliding at floor height (no lift) as swing, via the speed term', () => {
    const { skeleton } = buildRig()
    const count = 6
    const dense = makeStaticDense(skeleton, count, 10)
    const footPos = new Float32Array(count * 3)
    for (let i = 0; i < count; i++) {
      footPos[i * 3] = i * 0.5 // sliding fast along X, height unchanged
      footPos[i * 3 + 1] = -0.45
      footPos[i * 3 + 2] = 0
    }
    dense.pos.set('LeftFoot', footPos)
    const floor = detectFloorY(skeleton, dense)
    // An explicit speedThreshold here: this is a mechanism test (does the
    // speed term exclude a fast-moving foot at all), not a test of the
    // adaptive default. The default threshold is a percentile of the
    // foot's OWN speed distribution (see detectFootContacts) precisely so
    // it scales with how fast the whole clip's gait is — a foot that
    // slides at one single uniform speed for the entire clip, with no
    // slower moment anywhere, has no "quiet" percentile to find and would
    // trivially read as planted throughout under the adaptive default.
    // Real sliding artifacts always carry some frame-to-frame variation, so
    // this isn't a gap in practice; it's just not what this test is about.
    const contacts = detectFootContacts(skeleton, dense, floor, { minDuration: 0, speedThreshold: 1 })
    // First frame has no prior frame to measure speed from, so it still
    // reads as planted; every frame after that is sliding too fast.
    expect(Array.from(contacts.L.planted).slice(1)).toEqual(new Array(count - 1).fill(0))
  })

  it('scales the adaptive speed threshold to the gait pace, separating a fast gait\'s stance from swing just as well as a slow one', () => {
    const { skeleton } = buildRig()
    // A "stance, slower stance, swing" cycle repeated 3x, at two different
    // paces (speeds all 5x larger in the fast version) — mimicking how a
    // jog or sprint's residual stance-phase speed is proportionally higher
    // than a walk's, not just absolutely noisier.
    const stepsSlow = [0, 0.02, 0.06, 0.5, 1.1, 1.6, 0.6, 0.05]
    const buildFor = (steps) => {
      const count = steps.length * 3
      const dense = makeStaticDense(skeleton, count, 10)
      const footPos = new Float32Array(count * 3)
      let x = 0
      for (let i = 0; i < count; i++) {
        x += steps[i % steps.length]
        footPos[i * 3] = x
        footPos[i * 3 + 1] = -0.45 // never lifts — speed term alone must separate stance/swing
        footPos[i * 3 + 2] = 0
      }
      dense.pos.set('LeftFoot', footPos)
      return dense
    }
    const slow = buildFor(stepsSlow)
    const fast = buildFor(stepsSlow.map((v) => v * 5))
    const floorSlow = detectFloorY(skeleton, slow)
    const floorFast = detectFloorY(skeleton, fast)
    const plantedSlow = Array.from(detectFootContacts(skeleton, slow, floorSlow, { minDuration: 0 }).L.planted)
    const plantedFast = Array.from(detectFootContacts(skeleton, fast, floorFast, { minDuration: 0 }).L.planted)
    // Same step pattern, same relative stance/swing shape at both paces —
    // the adaptive threshold should classify them the same way.
    expect(plantedFast).toEqual(plantedSlow)
    // And it should actually be discriminating something, not marking
    // everything (or nothing) planted.
    expect(plantedSlow.some((v) => v === 1)).toBe(true)
    expect(plantedSlow.some((v) => v === 0)).toBe(true)
  })

  // Regression: the ankle (foot bone) sits persistently elevated above the
  // ground by the foot's own height, even with the sole completely flat —
  // only the toe genuinely reaches the floor. Comparing the ankle's height
  // against a toe-anchored floor (which is what detectFloorY measures, since
  // it scans feet AND toes for the lowest point) could never read "near the
  // floor", so every frame of a real walk read as swing — found by running
  // this against real reference mocap, see the Tidy Poses tool's history.
  it("reads stance from the toe's height, not the ankle's, when the rig has a toe bone", () => {
    const hips = bone('Hips', null)
    const lUpLeg = bone('LeftUpLeg', hips, { x: 0.1, y: -0.05, z: 0 })
    const lLeg = bone('LeftLeg', lUpLeg, { x: 0, y: -0.45, z: 0 })
    const lFoot = bone('LeftFoot', lLeg, { x: 0, y: -0.45, z: 0 })
    const lToe = bone('LeftToeBase', lFoot, { x: 0, y: -0.15, z: 0.12 }) // toe sits 15cm below the ankle at rest
    const skeleton = buildSkeleton([hips, lUpLeg, lLeg, lFoot, lToe])
    const count = 4
    const dense = makeStaticDense(skeleton, count, 10)
    // The ankle (LeftFoot) never moves — stays exactly at its rest height
    // the whole time, 15cm above the toe, for every frame including "stance".
    // Only the toe and the whole-leg lateral position change.
    const toePos = new Float32Array(count * 3)
    for (let i = 0; i < count; i++) {
      toePos[i * 3] = 0 // toe genuinely stationary (planted) for all 4 frames
      toePos[i * 3 + 1] = -0.15
      toePos[i * 3 + 2] = 0.12
    }
    dense.pos.set('LeftToeBase', toePos)

    const floor = detectFloorY(skeleton, dense) // anchored to the toe's height, well below the ankle's
    const ankleHeight = worldAtFrame(skeleton, dense, 0).get('LeftFoot').pos.y - floor
    // Bigger than even the current, deliberately loose default height
    // threshold (see detectFootContacts) — so this only passes because the
    // check reads the toe, not merely because the threshold is generous.
    expect(ankleHeight).toBeGreaterThan(0.1)

    const contacts = detectFootContacts(skeleton, dense, floor, { minDuration: 0 })
    expect(Array.from(contacts.L.planted)).toEqual(new Array(count).fill(1))
    expect(contacts.L.boneName).toBe('LeftFoot') // still reports/holds the ankle, not the toe
  })

  // Regression: a brief gap shorter than minDuration used to always get
  // bridged over, no matter how fast the motion inside it was — fine for
  // 1-2 frames of threshold-edge noise, but found to wrongly merge a real,
  // if very short, swing into one long "planted" run on a slow "sneak"
  // clip, where even a genuine swing can be only 2-3 frames (its peak speed
  // was still ~8x the stance speed threshold — clearly real motion, not
  // noise). minRunFilter now refuses to bridge a gap containing a frame
  // whose speed clearly (>2x) exceeds the threshold.
  it('does not bridge a brief gap that contains a clear speed spike, even though it is shorter than minDuration', () => {
    const { skeleton } = buildRig()
    const count = 11
    const dense = makeStaticDense(skeleton, count, 10) // dt = 0.1s
    const footPos = new Float32Array(count * 3)
    const deltas = [0, 0.01, 0.01, 0.01, 0.01, 1.0, 1.0, 0.01, 0.01, 0.01, 0.01] // speeds: 0,.1,.1,.1,.1,10,10,.1,.1,.1,.1
    let x = 0
    for (let i = 0; i < count; i++) {
      x += deltas[i]
      footPos[i * 3] = x
      footPos[i * 3 + 1] = -0.45
      footPos[i * 3 + 2] = 0
    }
    dense.pos.set('LeftFoot', footPos)
    const floor = detectFloorY(skeleton, dense)
    // minDuration 0.3s -> minRun 3 frames, longer than the 2-frame gap at
    // indices 5-6, so the gap would normally be bridged on duration alone.
    const contacts = detectFootContacts(skeleton, dense, floor, { minDuration: 0.3, speedThreshold: 1 })
    expect(Array.from(contacts.L.planted)).toEqual([1, 1, 1, 1, 1, 0, 0, 1, 1, 1, 1])
  })

  it('still bridges a brief gap that only marginally (not clearly) exceeds the speed threshold', () => {
    const { skeleton } = buildRig()
    const count = 11
    const dense = makeStaticDense(skeleton, count, 10)
    const footPos = new Float32Array(count * 3)
    const deltas = [0, 0.01, 0.01, 0.01, 0.01, 0.13, 0.13, 0.01, 0.01, 0.01, 0.01] // speeds: 0,.1,.1,.1,.1,1.3,1.3,.1,.1,.1,.1
    let x = 0
    for (let i = 0; i < count; i++) {
      x += deltas[i]
      footPos[i * 3] = x
      footPos[i * 3 + 1] = -0.45
      footPos[i * 3 + 2] = 0
    }
    dense.pos.set('LeftFoot', footPos)
    const floor = detectFloorY(skeleton, dense)
    const contacts = detectFootContacts(skeleton, dense, floor, { minDuration: 0.3, speedThreshold: 1 })
    expect(Array.from(contacts.L.planted)).toEqual(new Array(count).fill(1))
  })
})

describe('motionTidy/analysis detectPops', () => {
  it('flags a single-frame rotation spike between two otherwise-identical frames', () => {
    const { skeleton } = buildRig()
    const dense = makeStaticDense(skeleton, 10, 30)
    const spike = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), Math.PI / 2)
    dense.quat.get('LeftArm').set([spike.x, spike.y, spike.z, spike.w], 5 * 4)
    expect(detectPops(dense, 'LeftArm')).toEqual([5])
  })

  it('does not flag a smooth, sustained rotation', () => {
    const { skeleton } = buildRig()
    const dense = makeStaticDense(skeleton, 20, 30)
    const arr = dense.quat.get('LeftArm')
    for (let i = 0; i < 20; i++) {
      const q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), (i / 19) * Math.PI)
      arr.set([q.x, q.y, q.z, q.w], i * 4)
    }
    expect(detectPops(dense, 'LeftArm')).toEqual([])
  })
})

describe('motionTidy/analysis findStridePeriod', () => {
  it('finds the known period of a synthetic periodic signal', () => {
    const fps = 30
    const truePeriod = 1.0
    const n = fps * 5
    const signal = Float32Array.from({ length: n }, (_, i) => Math.sin((2 * Math.PI * i) / fps / truePeriod))
    const { period } = findStridePeriod(signal, fps, { minPeriod: 0.3, maxPeriod: 2 })
    expect(period).toBeCloseTo(truePeriod, 1)
  })
})
