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
    const contacts = detectFootContacts(skeleton, dense, floor, { minDuration: 0 })
    // First frame has no prior frame to measure speed from, so it still
    // reads as planted; every frame after that is sliding too fast.
    expect(Array.from(contacts.L.planted).slice(1)).toEqual(new Array(count - 1).fill(0))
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
