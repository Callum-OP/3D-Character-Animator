import { describe, it, expect, afterEach } from 'vitest'
import * as THREE from 'three'
import { buildSkeleton } from '../three/motionTidy/skeleton.js'
import { worldAtFrame } from '../three/motionTidy/clipData.js'
import { passJointLimits, passFootPlant, passFootLevel } from '../three/motionTidy/tidy.js'
import { setLimitsModel, clearLimitsModel } from '../three/limits.js'

function realBone(name, parent, position) {
  const b = new THREE.Bone()
  b.name = name
  if (position) b.position.set(position.x, position.y, position.z)
  if (parent) parent.add(b)
  return b
}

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

afterEach(() => clearLimitsModel())

describe('motionTidy/tidy passJointLimits', () => {
  // Elbow axis = local +X (toward LeftHand). Rotating about +Y swings that
  // axis into the hyperextension side (back: 8deg); about -Y into the
  // normal curl side (fwd: 145deg) — see src/three/limits.js's hinge math.
  function buildArm() {
    const root = new THREE.Object3D() // identity: facing +Z
    const hips = realBone('Hips', null)
    root.add(hips)
    const spine = realBone('Spine', hips, { x: 0, y: 0.1, z: 0 })
    const lShoulder = realBone('LeftShoulder', spine, { x: 0.15, y: 0, z: 0 })
    const lArm = realBone('LeftArm', lShoulder, { x: 0.1, y: 0, z: 0 })
    const lForeArm = realBone('LeftForeArm', lArm, { x: 0.25, y: 0, z: 0 })
    const lHand = realBone('LeftHand', lForeArm, { x: 0.25, y: 0, z: 0 })
    const bones = [hips, spine, lShoulder, lArm, lForeArm, lHand]
    root.updateMatrixWorld(true)
    setLimitsModel({ bones, root })
    return buildSkeleton(bones)
  }

  function swingAngle(arr) {
    const q = new THREE.Quaternion(arr[0], arr[1], arr[2], arr[3])
    return 2 * Math.acos(THREE.MathUtils.clamp(Math.abs(q.w), -1, 1))
  }

  it('clamps an elbow bent far past hyperextension down near its 8deg limit', () => {
    const sk = buildArm()
    const dense = makeStaticDense(sk, 1, 30)
    const bent = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), THREE.MathUtils.degToRad(170))
    dense.quat.get('LeftForeArm').set([bent.x, bent.y, bent.z, bent.w], 0)
    passJointLimits(dense, sk)
    const angleDeg = THREE.MathUtils.radToDeg(swingAngle(dense.quat.get('LeftForeArm')))
    expect(angleDeg).toBeGreaterThan(5)
    expect(angleDeg).toBeLessThan(12)
  })

  it('leaves a moderate bend within the normal (fwd) range untouched', () => {
    const sk = buildArm()
    const dense = makeStaticDense(sk, 1, 30)
    const bent = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, -1, 0), THREE.MathUtils.degToRad(100))
    dense.quat.get('LeftForeArm').set([bent.x, bent.y, bent.z, bent.w], 0)
    const report = passJointLimits(dense, sk)
    expect(report.bonesClamped).not.toContain('LeftForeArm')
    const angleDeg = THREE.MathUtils.radToDeg(swingAngle(dense.quat.get('LeftForeArm')))
    expect(angleDeg).toBeCloseTo(100, 0)
  })

  it('clamps a bend past the normal 145deg range too', () => {
    const sk = buildArm()
    const dense = makeStaticDense(sk, 1, 30)
    const bent = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, -1, 0), THREE.MathUtils.degToRad(170))
    dense.quat.get('LeftForeArm').set([bent.x, bent.y, bent.z, bent.w], 0)
    passJointLimits(dense, sk)
    const angleDeg = THREE.MathUtils.radToDeg(swingAngle(dense.quat.get('LeftForeArm')))
    expect(angleDeg).toBeLessThan(150)
    expect(angleDeg).toBeGreaterThan(140)
  })
})

describe('motionTidy/tidy passFootPlant', () => {
  function buildLeg() {
    const hips = realBone('Hips', null)
    const lUpLeg = realBone('LeftUpLeg', hips, { x: 0.1, y: -0.05, z: 0 })
    const lLeg = realBone('LeftLeg', lUpLeg, { x: 0, y: -0.45, z: 0 })
    const lFoot = realBone('LeftFoot', lLeg, { x: 0, y: -0.45, z: 0 })
    return buildSkeleton([hips, lUpLeg, lLeg, lFoot])
  }

  it('removes most of a constant-speed foot slide during stance, with no pop at entry/exit', () => {
    const sk = buildLeg()
    const fps = 20
    const count = 20
    const dense = makeStaticDense(sk, count, fps)
    const footPos = new Float32Array(count * 3)
    const planted = new Uint8Array(count)
    for (let i = 0; i < count; i++) {
      const stance = i >= 3 && i <= 16
      planted[i] = stance ? 1 : 0
      footPos[i * 3] = stance ? (i - 3) * 0.01 : 0 // slides 0.01/frame during stance
      footPos[i * 3 + 1] = stance ? -0.45 : -0.3 // lifted while swinging
      footPos[i * 3 + 2] = 0
    }
    dense.pos.set('LeftFoot', footPos)
    const contacts = { L: { boneName: 'LeftFoot', planted }, R: null }

    passFootPlant(sk, dense, contacts, { strength: 1, easeFrames: 2 })

    const worldX = (i) => worldAtFrame(sk, dense, i).get('LeftFoot').pos.x
    // Deep in the stance (past the ease-in ramp), the corrected foot should
    // barely move — nowhere near the original 0.01m/frame raw slide.
    const mid = [6, 7, 8, 9, 10, 11, 12, 13].map(worldX)
    expect(Math.max(...mid) - Math.min(...mid)).toBeLessThan(0.02)

    // No pop: frame-to-frame world movement stays bounded through the whole
    // clip, including the stance entry/exit the ease ramps across.
    let maxStep = 0
    for (let i = 1; i < count; i++) maxStep = Math.max(maxStep, Math.abs(worldX(i) - worldX(i - 1)))
    expect(maxStep).toBeLessThan(0.1)
  })
})

describe('motionTidy/tidy passFootLevel', () => {
  it('swings a tilted, planted foot back toward a flat sole', () => {
    const hips = realBone('Hips', null)
    const lUpLeg = realBone('LeftUpLeg', hips, { x: 0.1, y: -0.05, z: 0 })
    const lLeg = realBone('LeftLeg', lUpLeg, { x: 0, y: -0.45, z: 0 })
    const lFoot = realBone('LeftFoot', lLeg, { x: 0, y: -0.45, z: 0 })
    const sk = buildSkeleton([hips, lUpLeg, lLeg, lFoot])
    const count = 3
    const dense = makeStaticDense(sk, count, 30)
    const tilt = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), THREE.MathUtils.degToRad(30))
    for (let i = 0; i < count; i++) dense.quat.get('LeftFoot').set([tilt.x, tilt.y, tilt.z, tilt.w], i * 4)
    const contacts = { L: { boneName: 'LeftFoot', planted: new Uint8Array(count).fill(1) }, R: null }

    const tiltAngle = (arr, i) => {
      const q = new THREE.Quaternion(arr[i * 4], arr[i * 4 + 1], arr[i * 4 + 2], arr[i * 4 + 3])
      const up = new THREE.Vector3(0, 1, 0).applyQuaternion(q)
      return up.angleTo(new THREE.Vector3(0, 1, 0))
    }
    const before = tiltAngle(dense.quat.get('LeftFoot'), 1)
    passFootLevel(sk, dense, contacts, { strength: 1, easeFrames: 0 })
    const after = tiltAngle(dense.quat.get('LeftFoot'), 1)
    expect(after).toBeLessThan(before * 0.3)
  })
})
