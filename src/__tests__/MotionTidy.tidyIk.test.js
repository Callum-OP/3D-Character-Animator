import { describe, it, expect, afterEach } from 'vitest'
import * as THREE from 'three'
import { buildSkeleton } from '../three/motionTidy/skeleton.js'
import { worldAtFrame } from '../three/motionTidy/clipData.js'
import { passJointLimits, passNaturalHands, passFootPlant, passFootLevel, passAvoidClipping } from '../three/motionTidy/tidy.js'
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

describe('motionTidy/tidy passNaturalHands', () => {
  function buildHandRig() {
    const root = new THREE.Object3D()
    const hips = realBone('Hips', null)
    root.add(hips)
    const spine = realBone('Spine', hips, { x: 0, y: 0.1, z: 0 })
    const lShoulder = realBone('LeftShoulder', spine, { x: 0.15, y: 0, z: 0 })
    const lArm = realBone('LeftArm', lShoulder, { x: 0.1, y: 0, z: 0 })
    const lForeArm = realBone('LeftForeArm', lArm, { x: 0.25, y: 0, z: 0 })
    const lHand = realBone('LeftHand', lForeArm, { x: 0.25, y: 0, z: 0 })
    const lThumb = realBone('LeftHandThumb1', lHand, { x: 0.02, y: 0, z: 0.02 })
    const bones = [hips, spine, lShoulder, lArm, lForeArm, lHand, lThumb]
    root.updateMatrixWorld(true)
    setLimitsModel({ bones, root })
    return buildSkeleton(bones)
  }

  it('clamps an over-bent thumb without touching a normal elbow bend', () => {
    const sk = buildHandRig()
    const dense = makeStaticDense(sk, 1, 30)
    const overBent = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), THREE.MathUtils.degToRad(120)) // past thumbBase's 55deg swing
    dense.quat.get('LeftHandThumb1').set([overBent.x, overBent.y, overBent.z, overBent.w], 0)
    const elbowBend = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, -1, 0), THREE.MathUtils.degToRad(100)) // within the elbow's normal range
    dense.quat.get('LeftForeArm').set([elbowBend.x, elbowBend.y, elbowBend.z, elbowBend.w], 0)

    const report = passNaturalHands(dense, sk)
    expect(report.bonesClamped).toContain('LeftHandThumb1')
    expect(report.bonesClamped).not.toContain('LeftForeArm') // never touches body joints

    const thumbArr = dense.quat.get('LeftHandThumb1')
    const q = new THREE.Quaternion(thumbArr[0], thumbArr[1], thumbArr[2], thumbArr[3])
    const angle = THREE.MathUtils.radToDeg(2 * Math.acos(THREE.MathUtils.clamp(Math.abs(q.w), -1, 1)))
    expect(angle).toBeLessThan(90) // pulled back from 120 toward the ~55deg limit

    const elbowArr = dense.quat.get('LeftForeArm')
    const eq = new THREE.Quaternion(elbowArr[0], elbowArr[1], elbowArr[2], elbowArr[3])
    const elbowAngle = THREE.MathUtils.radToDeg(2 * Math.acos(THREE.MathUtils.clamp(Math.abs(eq.w), -1, 1)))
    expect(elbowAngle).toBeCloseTo(100, 0) // left exactly alone
  })

  it('warns and does nothing when the rig has no fingers', () => {
    const hips = realBone('Hips', null)
    const sk = buildSkeleton([hips])
    const dense = makeStaticDense(sk, 1, 30)
    const report = passNaturalHands(dense, sk)
    expect(report.changed).toBe(false)
    expect(report.warning).toMatch(/no finger/i)
  })
})

describe('motionTidy/tidy passAvoidClipping', () => {
  function buildBody() {
    const hips = realBone('Hips', null)
    const spine = realBone('Spine', hips, { x: 0, y: 0.3, z: 0 })
    const neck = realBone('Neck', spine, { x: 0, y: 0.3, z: 0 })
    const lShoulder = realBone('LeftShoulder', spine, { x: 0.2, y: 0.1, z: 0 })
    const lArm = realBone('LeftArm', lShoulder, { x: 0.1, y: 0, z: 0 })
    const lForeArm = realBone('LeftForeArm', lArm, { x: 0.25, y: 0, z: 0 })
    const lHand = realBone('LeftHand', lForeArm, { x: 0.25, y: 0, z: 0 })
    const rShoulder = realBone('RightShoulder', spine, { x: -0.2, y: 0.1, z: 0 })
    const rArm = realBone('RightArm', rShoulder, { x: -0.1, y: 0, z: 0 })
    const rForeArm = realBone('RightForeArm', rArm, { x: -0.25, y: 0, z: 0 })
    const rHand = realBone('RightHand', rForeArm, { x: -0.25, y: 0, z: 0 })
    return buildSkeleton([hips, spine, neck, lShoulder, lArm, lForeArm, lHand, rShoulder, rArm, rForeArm, rHand])
  }

  it('pushes a hand that clips through the torso back outside the capsule radius', () => {
    const sk = buildBody()
    const dense = makeStaticDense(sk, 1, 30)
    // Bend the shoulder down/forward and the elbow back, folding the
    // forearm+hand in toward the spine — well short of full arm extension,
    // so the IK correction below has somewhere to go (not already at reach
    // limits in the direction it needs to push).
    const armRot = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), THREE.MathUtils.degToRad(-100))
    const elbowRot = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), THREE.MathUtils.degToRad(-100))
    dense.quat.get('LeftArm').set([armRot.x, armRot.y, armRot.z, armRot.w], 0)
    dense.quat.get('LeftForeArm').set([elbowRot.x, elbowRot.y, elbowRot.z, elbowRot.w], 0)

    const before = worldAtFrame(sk, dense, 0)
    const distBefore = before.get('LeftHand').pos.distanceTo(before.get('Spine').pos)
    const shoulderWidth = before.get('LeftShoulder').pos.distanceTo(before.get('RightShoulder').pos)
    expect(distBefore).toBeLessThan(shoulderWidth * 0.4) // confirms the setup actually clips

    const report = passAvoidClipping(sk, dense, { strength: 1 })
    expect(report.changed).toBe(true)

    const after = worldAtFrame(sk, dense, 0)
    const handAfter = after.get('LeftHand').pos
    const dAfter = Math.min(
      handAfter.distanceTo(after.get('Hips').pos),
      handAfter.distanceTo(after.get('Spine').pos),
      handAfter.distanceTo(after.get('Neck').pos),
    )
    expect(dAfter).toBeGreaterThanOrEqual(shoulderWidth * 0.4 - 1e-3)
  })

  it('does nothing when nothing is clipping', () => {
    const sk = buildBody()
    const dense = makeStaticDense(sk, 1, 30) // rest pose: arms held out to the sides, well clear of the torso
    const report = passAvoidClipping(sk, dense, { strength: 1 })
    expect(report.changed).toBe(false)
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
  function buildLeg() {
    const hips = realBone('Hips', null)
    const lUpLeg = realBone('LeftUpLeg', hips, { x: 0.1, y: -0.05, z: 0 })
    const lLeg = realBone('LeftLeg', lUpLeg, { x: 0, y: -0.45, z: 0 })
    const lFoot = realBone('LeftFoot', lLeg, { x: 0, y: -0.45, z: 0 })
    return buildSkeleton([hips, lUpLeg, lLeg, lFoot])
  }

  const angleFrom = (a, b) => THREE.MathUtils.radToDeg(2 * Math.acos(THREE.MathUtils.clamp(Math.abs(a.dot(b)), -1, 1)))

  // Targets the stance run's OWN average angle, not world-up: a forefoot/
  // midfoot strike (common in a jog or sprint) plants at a real, consistent
  // non-flat angle on purpose, and forcing that flat would "correct" it
  // into a walk-like pose that doesn't match the gait (found by comparing
  // a jog clip's output against its own source data — see passFootLevel's
  // own comment). So a foot that's EQUALLY tilted for the whole stance,
  // with nothing to average away, is left alone.
  it('leaves a foot held at a constant, non-flat angle alone', () => {
    const sk = buildLeg()
    const count = 5
    const dense = makeStaticDense(sk, count, 30)
    const tilt = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), THREE.MathUtils.degToRad(30))
    for (let i = 0; i < count; i++) dense.quat.get('LeftFoot').set([tilt.x, tilt.y, tilt.z, tilt.w], i * 4)
    const contacts = { L: { boneName: 'LeftFoot', planted: new Uint8Array(count).fill(1) }, R: null }

    passFootLevel(sk, dense, contacts, { strength: 1, easeFrames: 0 })

    const arr = dense.quat.get('LeftFoot')
    const after = new THREE.Quaternion(arr[8], arr[9], arr[10], arr[11]) // frame 2
    expect(angleFrom(after, tilt)).toBeLessThan(2) // same tilt throughout — nothing to average out
  })

  // The core behaviour: one brief outlier frame surrounded by a stable
  // majority angle gets pulled back toward that majority (the run's
  // average), not toward flat/world-up and not left untouched.
  it('pulls a brief outlier frame back toward the stance run\'s own average angle', () => {
    const sk = buildLeg()
    const count = 5
    const dense = makeStaticDense(sk, count, 30)
    const steadyTilt = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), THREE.MathUtils.degToRad(20))
    const outlierTilt = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), THREE.MathUtils.degToRad(45))
    for (let i = 0; i < count; i++) dense.quat.get('LeftFoot').set([steadyTilt.x, steadyTilt.y, steadyTilt.z, steadyTilt.w], i * 4)
    dense.quat.get('LeftFoot').set([outlierTilt.x, outlierTilt.y, outlierTilt.z, outlierTilt.w], 2 * 4) // one bad frame in the middle
    const contacts = { L: { boneName: 'LeftFoot', planted: new Uint8Array(count).fill(1) }, R: null }

    passFootLevel(sk, dense, contacts, { strength: 1, easeFrames: 0 })

    const arr = dense.quat.get('LeftFoot')
    const after = new THREE.Quaternion(arr[8], arr[9], arr[10], arr[11]) // the outlier frame
    // Pulled back close to the steady majority angle (20deg)...
    expect(angleFrom(after, steadyTilt)).toBeLessThan(5)
    // ...and nowhere near flat/identity (confirms it targeted the run's own
    // data, not world-up).
    expect(angleFrom(after, new THREE.Quaternion())).toBeGreaterThan(10)
  })

  it('treats separate stance runs independently, each averaging only its own frames', () => {
    const sk = buildLeg()
    const count = 24
    const dense = makeStaticDense(sk, count, 30)
    const tiltA = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), THREE.MathUtils.degToRad(15))
    const tiltB = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), THREE.MathUtils.degToRad(-25))
    const planted = new Uint8Array(count)
    for (let i = 0; i < count; i++) {
      const inRunA = i >= 0 && i <= 9 // 10-frame run
      const inRunB = i >= 14 && i <= 23 // 10-frame run, separated by a swing gap
      planted[i] = inRunA || inRunB ? 1 : 0
      const q = inRunA ? tiltA : inRunB ? tiltB : new THREE.Quaternion()
      dense.quat.get('LeftFoot').set([q.x, q.y, q.z, q.w], i * 4)
    }
    // One outlier frame in each run — diluted by the other 9 steady frames,
    // so each run's average still lands close to its own majority angle.
    const outlier = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), THREE.MathUtils.degToRad(50))
    dense.quat.get('LeftFoot').set([outlier.x, outlier.y, outlier.z, outlier.w], 1 * 4)
    dense.quat.get('LeftFoot').set([outlier.x, outlier.y, outlier.z, outlier.w], 15 * 4)
    const contacts = { L: { boneName: 'LeftFoot', planted }, R: null }

    passFootLevel(sk, dense, contacts, { strength: 1, easeFrames: 0 })

    const arr = dense.quat.get('LeftFoot')
    const frame1 = new THREE.Quaternion(arr[4], arr[5], arr[6], arr[7])
    const frame15 = new THREE.Quaternion(arr[60], arr[61], arr[62], arr[63])
    // Each run's outlier is pulled toward ITS OWN run's angle, not the other run's.
    expect(angleFrom(frame1, tiltA)).toBeLessThan(angleFrom(frame1, tiltB))
    expect(angleFrom(frame1, tiltA)).toBeLessThan(9)
    expect(angleFrom(frame15, tiltB)).toBeLessThan(angleFrom(frame15, tiltA))
    expect(angleFrom(frame15, tiltB)).toBeLessThan(9)
  })
})
