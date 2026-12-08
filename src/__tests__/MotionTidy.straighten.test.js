import { describe, it, expect } from 'vitest'
import * as THREE from 'three'
import { buildSkeleton } from '../three/motionTidy/skeleton.js'
import { worldAtFrame } from '../three/motionTidy/clipData.js'
import { passStraightenPath, passSteadyHead, restForwardYaw } from '../three/motionTidy/tidy.js'

const UP = new THREE.Vector3(0, 1, 0)

function bone(name, parent, position = { x: 0, y: 0, z: 0 }) {
  const b = { name, parent: parent || null, children: [], quaternion: { x: 0, y: 0, z: 0, w: 1 }, position, isBone: true }
  if (parent) parent.children.push(b)
  return b
}

function rigBones() {
  const hips = bone('Hips', null)
  const spine = bone('Spine', hips, { x: 0, y: 0.1, z: 0 })
  const spine1 = bone('Spine1', spine, { x: 0, y: 0.1, z: 0 })
  const neck = bone('Neck', spine1, { x: 0, y: 0.15, z: 0 })
  const head = bone('Head', neck, { x: 0, y: 0.1, z: 0 })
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
  return [hips, spine, spine1, neck, head, lShoulder, lArm, rShoulder, rArm, lUpLeg, lLeg, lFoot, rUpLeg, rLeg, rFoot]
}

function makeDense(skeleton, count, fps) {
  const quat = new Map()
  const pos = new Map()
  for (const name of skeleton.order) {
    const q = new Float32Array(count * 4)
    for (let i = 0; i < count; i++) q.set([0, 0, 0, 1], i * 4)
    quat.set(name, q)
    pos.set(name, null)
  }
  const times = Float32Array.from({ length: count }, (_, i) => i / fps)
  const root = { pos: new Float32Array(count * 3), quat: Float32Array.from({ length: count * 4 }, (_, i) => (i % 4 === 3 ? 1 : 0)) }
  return { fps, count, duration: times[count - 1], times, quat, pos, root }
}

function setRootYaw(dense, i, yaw) {
  const q = new THREE.Quaternion().setFromAxisAngle(UP, yaw)
  dense.root.quat.set([q.x, q.y, q.z, q.w], i * 4)
}

function rootYaw(dense, i) {
  const q = new THREE.Quaternion(...dense.root.quat.subarray(i * 4, i * 4 + 4))
  const fwd = new THREE.Vector3(0, 0, 1).applyQuaternion(q)
  return Math.atan2(fwd.x, fwd.z)
}

function pathLength(dense) {
  let len = 0
  for (let i = 1; i < dense.count; i++) {
    len += Math.hypot(dense.root.pos[i * 3] - dense.root.pos[(i - 1) * 3], dense.root.pos[i * 3 + 2] - dense.root.pos[(i - 1) * 3 + 2])
  }
  return len
}

// A walk that turns steadily from facing 20deg to 80deg, stepping the way it faces (a curve).
function curvedWalk(skeleton, count = 90, fps = 30, step = 0.03) {
  const dense = makeDense(skeleton, count, fps)
  let x = 0, z = 0
  for (let i = 0; i < count; i++) {
    const yaw = THREE.MathUtils.degToRad(20 + (60 * i) / (count - 1))
    setRootYaw(dense, i, yaw)
    if (i > 0) { x += Math.sin(yaw) * step; z += Math.cos(yaw) * step }
    dense.root.pos[i * 3] = x
    dense.root.pos[i * 3 + 2] = z
  }
  return dense
}

describe('motionTidy passStraightenPath (whole movement)', () => {
  it('unbends a turning walk: faces the rest-pose forward, travels straight ahead, keeps its distance', () => {
    const sk = buildSkeleton(rigBones())
    const dense = curvedWalk(sk)
    const before = pathLength(dense)
    const report = passStraightenPath(dense, sk, { strength: 1 })
    expect(report.changed).toBe(true)
    expect(report.axis).toBe('forward')
    for (let i = 0; i < dense.count; i++) {
      expect(rootYaw(dense, i)).toBeCloseTo(0, 1) // body faces +Z, the rig's rest forward
      expect(dense.root.pos[i * 3]).toBeCloseTo(0, 5) // no sideways travel
    }
    const travelled = dense.root.pos[(dense.count - 1) * 3 + 2]
    expect(travelled).toBeGreaterThan(before * 0.97) // unbent, not just squashed onto a line
  })

  it('uses the rig\'s loaded rest pose as forward, not its current pose', () => {
    const bones = rigBones()
    // The live bones are mid-animation (hips turned 90deg); the loaded rest faces +X (yaw 90deg).
    const restTurn = new THREE.Quaternion().setFromAxisAngle(UP, Math.PI / 2)
    const loadRest = { quats: new Map(bones.map((b) => [b, b.name === 'Hips' ? restTurn : new THREE.Quaternion()])), pos: new Map() }
    bones[0].quaternion = { x: 0, y: 0, z: 0, w: 1 }
    const sk = buildSkeleton(bones, { loadRest })
    expect(restForwardYaw(sk)).toBeCloseTo(Math.PI / 2, 3)

    const dense = curvedWalk(sk)
    passStraightenPath(dense, sk, { strength: 1 })
    const n = dense.count - 1
    // Root yaw + the hips' own (identity in the clip) = the body's facing: now +X.
    expect(rootYaw(dense, n)).toBeCloseTo(Math.PI / 2, 1)
    expect(dense.root.pos[n * 3 + 2]).toBeCloseTo(0, 5)
    expect(dense.root.pos[n * 3]).toBeGreaterThan(2)
  })

  it('"start" keeps the direction the clip starts out facing', () => {
    const sk = buildSkeleton(rigBones())
    const dense = curvedWalk(sk)
    const report = passStraightenPath(dense, sk, { strength: 1, direction: 'start' })
    expect(report.direction).toBe('start')
    const startYaw = rootYaw(dense, 0)
    expect(startYaw).toBeGreaterThan(THREE.MathUtils.degToRad(15))
    expect(startYaw).toBeLessThan(THREE.MathUtils.degToRad(35))
    for (let i = 0; i < dense.count; i++) expect(rootYaw(dense, i)).toBeCloseTo(startYaw, 1)
    const n = dense.count - 1
    // Straight along that facing: no component across it.
    const across = dense.root.pos[n * 3] * Math.cos(startYaw) - dense.root.pos[n * 3 + 2] * Math.sin(startYaw)
    expect(across).toBeCloseTo(0, 4)
  })

  it('keeps a side-step travelling sideways rather than squashing it', () => {
    const sk = buildSkeleton(rigBones())
    const dense = makeDense(sk, 30, 30)
    for (let i = 0; i < dense.count; i++) {
      dense.root.pos[i * 3] = i * 0.02 // sideways
      dense.root.pos[i * 3 + 2] = Math.sin(i) * 0.01 // a little forward/back wobble
    }
    const report = passStraightenPath(dense, sk, { strength: 1 })
    expect(report.axis).toBe('sideways')
    const n = dense.count - 1
    expect(dense.root.pos[n * 3]).toBeCloseTo(n * 0.02, 4)
    for (let i = 0; i < dense.count; i++) expect(dense.root.pos[i * 3 + 2]).toBeCloseTo(0, 5)
  })
})

describe('motionTidy passSteadyHead', () => {
  it('brings a turned, nodding head back to looking straight ahead, sharing the turn with the neck', () => {
    const sk = buildSkeleton(rigBones())
    const dense = makeDense(sk, 20, 30)
    for (let i = 0; i < dense.count; i++) {
      const q = new THREE.Quaternion().setFromEuler(new THREE.Euler(0.3 * Math.sin(i), 0.7, 0)) // looking off to one side, nodding
      dense.quat.get('Head').set([q.x, q.y, q.z, q.w], i * 4)
    }
    const report = passSteadyHead(dense, sk, { strength: 1 })
    expect(report.changed).toBe(true)
    for (let i = 0; i < dense.count; i++) {
      const head = worldAtFrame(sk, dense, i).get('Head').quat
      expect(head.angleTo(new THREE.Quaternion())).toBeLessThan(1e-3)
      // The neck took part of the correction, so the head isn't bent at the top of a still neck.
      const neckLocal = new THREE.Quaternion(...dense.quat.get('Neck').subarray(i * 4, i * 4 + 4))
      expect(neckLocal.angleTo(new THREE.Quaternion())).toBeGreaterThan(0.1)
    }
  })

  it('looks along the body\'s heading, not the rest direction, when the body is turned', () => {
    const sk = buildSkeleton(rigBones())
    const dense = makeDense(sk, 20, 30)
    for (let i = 0; i < dense.count; i++) setRootYaw(dense, i, 0.5)
    const q = new THREE.Quaternion().setFromAxisAngle(UP, -0.6)
    for (let i = 0; i < dense.count; i++) dense.quat.get('Head').set([q.x, q.y, q.z, q.w], i * 4)
    passSteadyHead(dense, sk, { strength: 1 })
    const head = worldAtFrame(sk, dense, 5).get('Head').quat
    expect(head.angleTo(new THREE.Quaternion().setFromAxisAngle(UP, 0.5))).toBeLessThan(1e-3)
  })

  it('only goes part way at a partial strength, and does nothing at 0', () => {
    const sk = buildSkeleton(rigBones())
    const dense = makeDense(sk, 5, 30)
    const q = new THREE.Quaternion().setFromAxisAngle(UP, 0.8)
    for (let i = 0; i < dense.count; i++) dense.quat.get('Head').set([q.x, q.y, q.z, q.w], i * 4)
    expect(passSteadyHead(dense, sk, { strength: 0 }).changed).toBe(false)
    passSteadyHead(dense, sk, { strength: 0.5 })
    const head = worldAtFrame(sk, dense, 0).get('Head').quat
    expect(head.angleTo(new THREE.Quaternion())).toBeCloseTo(0.4, 3)
  })

  it('warns and skips on a rig with no head', () => {
    const sk = buildSkeleton(rigBones().filter((b) => b.name !== 'Head'))
    const report = passSteadyHead(makeDense(sk, 3, 30), sk, { strength: 1 })
    expect(report.changed).toBe(false)
    expect(report.warning).toMatch(/head/i)
  })
})
