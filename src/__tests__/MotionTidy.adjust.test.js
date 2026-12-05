import { describe, it, expect } from 'vitest'
import * as THREE from 'three'
import { buildSkeleton } from '../three/motionTidy/skeleton.js'
import { worldAtFrame } from '../three/motionTidy/clipData.js'
import { applySpeed, mirrorDense, passTorsoCalm } from '../three/motionTidy/adjust.js'

function bone(name, parent, position = { x: 0, y: 0, z: 0 }) {
  const b = { name, parent: parent || null, children: [], quaternion: { x: 0, y: 0, z: 0, w: 1 }, position, isBone: true }
  if (parent) parent.children.push(b)
  return b
}

function makeDense(skeleton, count, fps) {
  const quat = new Map(), pos = new Map()
  for (const name of skeleton.order) {
    const q = new Float32Array(count * 4)
    for (let i = 0; i < count; i++) q.set([0, 0, 0, 1], i * 4)
    quat.set(name, q)
    pos.set(name, null)
  }
  const times = Float32Array.from({ length: count }, (_, i) => i / fps)
  return { fps, count, duration: times[count - 1], times, quat, pos, root: null }
}

function setQuat(dense, name, i, q) {
  dense.quat.get(name).set([q.x, q.y, q.z, q.w], i * 4)
}

describe('motionTidy/adjust applySpeed', () => {
  function armLegRig() {
    const hips = bone('Hips', null)
    const spine = bone('Spine', hips, { x: 0, y: 0.1, z: 0 })
    const lArm = bone('LeftArm', spine, { x: 0.3, y: 0, z: 0 })
    const lUpLeg = bone('LeftUpLeg', hips, { x: 0.1, y: -0.05, z: 0 })
    const lLeg = bone('LeftLeg', lUpLeg, { x: 0, y: -0.45, z: 0 })
    const rUpLeg = bone('RightUpLeg', hips, { x: -0.1, y: -0.05, z: 0 })
    const rLeg = bone('RightLeg', rUpLeg, { x: 0, y: -0.45, z: 0 })
    return buildSkeleton([hips, spine, lArm, lUpLeg, lLeg, rUpLeg, rLeg])
  }

  it('keeps duration x multiplier constant', () => {
    const sk = armLegRig()
    const dense = makeDense(sk, 31, 30) // 1.0s
    const { dense: out } = applySpeed(dense, sk, { multiplier: 2 })
    expect(out.duration * 2).toBeCloseTo(dense.duration, 3)
  })

  it('warns when arm/leg speeds are not simply commensurate, not when they are', () => {
    const sk = armLegRig()
    const dense = makeDense(sk, 31, 30)
    const commensurate = applySpeed(dense, sk, { multiplier: 2, armLegSeparate: true, armMultiplier: 1 })
    expect(commensurate.report.warning).toBeUndefined()
    const notCommensurate = applySpeed(dense, sk, { multiplier: 2, armLegSeparate: true, armMultiplier: 1.3 })
    expect(notCommensurate.report.warning).toBeTruthy()
  })
})

describe('motionTidy/adjust mirrorDense', () => {
  function rig() {
    const hips = bone('Hips', null)
    const spine = bone('Spine', hips, { x: 0, y: 0.1, z: 0 })
    const lShoulder = bone('LeftShoulder', spine, { x: 0.15, y: 0, z: 0 })
    const lArm = bone('LeftArm', lShoulder, { x: 0.1, y: 0, z: 0 })
    const rShoulder = bone('RightShoulder', spine, { x: -0.15, y: 0, z: 0 })
    const rArm = bone('RightArm', rShoulder, { x: -0.1, y: 0, z: 0 })
    const lUpLeg = bone('LeftUpLeg', hips, { x: 0.1, y: -0.05, z: 0 })
    const rUpLeg = bone('RightUpLeg', hips, { x: -0.1, y: -0.05, z: 0 })
    return buildSkeleton([hips, spine, lShoulder, lArm, rShoulder, rArm, lUpLeg, rUpLeg])
  }

  it('mirroring twice gives the original back', () => {
    const sk = rig()
    const dense = makeDense(sk, 3, 30)
    const q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), 0.7)
    for (let i = 0; i < 3; i++) setQuat(dense, 'LeftArm', i, q)
    const once = mirrorDense(sk, dense)
    const twice = mirrorDense(sk, once)
    const arr = twice.quat.get('LeftArm')
    for (let i = 0; i < 3; i++) {
      expect(arr[i * 4]).toBeCloseTo(q.x, 4)
      expect(arr[i * 4 + 1]).toBeCloseTo(q.y, 4)
      expect(arr[i * 4 + 2]).toBeCloseTo(q.z, 4)
      expect(arr[i * 4 + 3]).toBeCloseTo(q.w, 4)
    }
  })

  it('leaves an already-symmetric pose unchanged', () => {
    const sk = rig()
    const dense = makeDense(sk, 1, 30)
    const q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), 0.4)
    const mirroredQ = new THREE.Quaternion(q.x, -q.y, -q.z, q.w) // same reflection mirrorDense itself uses, rest=identity here
    setQuat(dense, 'LeftArm', 0, q)
    setQuat(dense, 'RightArm', 0, mirroredQ)
    const mirrored = mirrorDense(sk, dense)
    const l = mirrored.quat.get('LeftArm')
    const r = mirrored.quat.get('RightArm')
    expect(l[0]).toBeCloseTo(q.x, 4); expect(l[1]).toBeCloseTo(q.y, 4); expect(l[2]).toBeCloseTo(q.z, 4); expect(l[3]).toBeCloseTo(q.w, 4)
    expect(r[0]).toBeCloseTo(mirroredQ.x, 4); expect(r[1]).toBeCloseTo(mirroredQ.y, 4); expect(r[2]).toBeCloseTo(mirroredQ.z, 4); expect(r[3]).toBeCloseTo(mirroredQ.w, 4)
  })
})

describe('motionTidy/adjust passTorsoCalm', () => {
  function rig() {
    const hips = bone('Hips', null)
    const spine = bone('Spine', hips, { x: 0, y: 0.1, z: 0 })
    const spine1 = bone('Spine1', spine, { x: 0, y: 0.1, z: 0 })
    const lShoulder = bone('LeftShoulder', spine1, { x: 0.15, y: 0, z: 0 })
    const lArm = bone('LeftArm', lShoulder, { x: 0.1, y: 0, z: 0 })
    const rShoulder = bone('RightShoulder', spine1, { x: -0.15, y: 0, z: 0 })
    const rArm = bone('RightArm', rShoulder, { x: -0.1, y: 0, z: 0 })
    const neck = bone('Neck', spine1, { x: 0, y: 0.1, z: 0 })
    const head = bone('Head', neck, { x: 0, y: 0.1, z: 0 })
    return buildSkeleton([hips, spine, spine1, lShoulder, lArm, rShoulder, rArm, neck, head])
  }

  it('reduces spine lean and keeps arm/head world direction unchanged (head sliders at 0)', () => {
    const sk = rig()
    const dense = makeDense(sk, 1, 30)
    const lean = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), THREE.MathUtils.degToRad(20))
    const armSwing = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), 0.6)
    const headTurn = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), 0.3)
    setQuat(dense, 'Spine', 0, lean)
    setQuat(dense, 'Spine1', 0, lean)
    setQuat(dense, 'LeftArm', 0, armSwing)
    setQuat(dense, 'Neck', 0, headTurn)

    const before = worldAtFrame(sk, dense, 0)
    passTorsoCalm(dense, sk, { spineLeanPct: 0.5 })
    const after = worldAtFrame(sk, dense, 0)

    // Spine itself visibly changed (amplitude reduced).
    const spineArr = dense.quat.get('Spine')
    const spineQ = new THREE.Quaternion(spineArr[0], spineArr[1], spineArr[2], spineArr[3])
    const spineAngle = 2 * Math.acos(THREE.MathUtils.clamp(Math.abs(spineQ.w), -1, 1))
    expect(spineAngle).toBeCloseTo(THREE.MathUtils.degToRad(10), 2)

    // Arm and head world orientation preserved despite the spine change.
    expect(Math.abs(before.get('LeftArm').quat.dot(after.get('LeftArm').quat))).toBeGreaterThan(0.999)
    expect(Math.abs(before.get('Head').quat.dot(after.get('Head').quat))).toBeGreaterThan(0.999)
  })

  it('does nothing when every slider is 0', () => {
    const sk = rig()
    const dense = makeDense(sk, 1, 30)
    const lean = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), 0.3)
    setQuat(dense, 'Spine', 0, lean)
    const report = passTorsoCalm(dense, sk, {})
    expect(report.changed).toBe(false)
  })
})
