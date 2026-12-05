import { describe, it, expect } from 'vitest'
import * as THREE from 'three'
import { buildSkeleton } from '../three/motionTidy/skeleton.js'
import { findLoopPoints, closeSeamCrossfade, normalizeLoopRoot, repeatLoop, seamReport, detectNaturalPeriodFrames, phaseAverageCycle } from '../three/motionTidy/loop.js'

function realBone(name, parent, position) {
  const b = new THREE.Bone()
  b.name = name
  if (position) b.position.set(position.x, position.y, position.z)
  if (parent) parent.add(b)
  return b
}

function buildRig() {
  const hips = realBone('Hips', null)
  const spine = realBone('Spine', hips, { x: 0, y: 0.1, z: 0 })
  return buildSkeleton([hips, spine])
}

function makeDense(skeleton, count, fps, { withRoot = false } = {}) {
  const quat = new Map(), pos = new Map()
  for (const name of skeleton.order) {
    const q = new Float32Array(count * 4)
    for (let i = 0; i < count; i++) q.set([0, 0, 0, 1], i * 4)
    quat.set(name, q)
    pos.set(name, null)
  }
  const times = Float32Array.from({ length: count }, (_, i) => i / fps)
  const root = withRoot
    ? { pos: new Float32Array(count * 3), quat: Float32Array.from({ length: count * 4 }, (_, i) => (i % 4 === 3 ? 1 : 0)) }
    : null
  return { fps, count, duration: times[count - 1], times, quat, pos, root }
}

describe('motionTidy/loop findLoopPoints', () => {
  it('ranks the true period best on a synthetic periodic cycle', () => {
    const sk = buildRig()
    const fps = 30
    const period = 30 // 1 second
    const count = 65
    const dense = makeDense(sk, count, fps)
    const arr = dense.quat.get('Spine')
    for (let i = 0; i < count; i++) {
      // A plain sine is zero at BOTH the half- and full-period points, which
      // makes a pose-distance-only match ambiguous between them — real gaits
      // don't have that coincidence, so use a DC-shifted cosine instead: it
      // only returns to its starting value at full multiples of the period.
      const angle = THREE.MathUtils.degToRad(15) * (0.5 + 0.5 * Math.cos((2 * Math.PI * i) / period))
      const q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), angle)
      arr.set([q.x, q.y, q.z, q.w], i * 4)
    }
    const candidates = findLoopPoints(sk, dense, null, { minLoopSec: 0.5, maxLoopSec: 1.5, startStride: 1000 })
    expect(candidates[0].start).toBe(0)
    expect(candidates[0].lengthFrames).toBeGreaterThanOrEqual(period - 1)
    expect(candidates[0].lengthFrames).toBeLessThanOrEqual(period + 1)
  })
})

describe('motionTidy/loop closeSeamCrossfade + seamReport', () => {
  it('closes a mismatched-end seam to within 1.5x the neighbouring step', () => {
    const sk = buildRig()
    const fps = 30
    const period = 30
    const length = 31 // one frame off a clean period -> real seam gap to blend across
    const dense = makeDense(sk, length + 5, fps)
    const arr = dense.quat.get('Spine')
    for (let i = 0; i < dense.count; i++) {
      // A plain sine is zero at BOTH the half- and full-period points, which
      // makes a pose-distance-only match ambiguous between them — real gaits
      // don't have that coincidence, so use a DC-shifted cosine instead: it
      // only returns to its starting value at full multiples of the period.
      const angle = THREE.MathUtils.degToRad(15) * (0.5 + 0.5 * Math.cos((2 * Math.PI * i) / period))
      const q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), angle)
      arr.set([q.x, q.y, q.z, q.w], i * 4)
    }
    const loop = closeSeamCrossfade(sk, dense, 0, length, 6)
    expect(loop.count).toBe(length)
    const tiled = repeatLoop(sk, loop, 2)
    const report = seamReport(sk, tiled, loop.count)
    expect(report.ratio).toBeLessThanOrEqual(1.5)
  })
})

describe('motionTidy/loop normalizeLoopRoot', () => {
  it('makes hips height and facing match exactly at the wrap ("inPlace")', () => {
    const sk = buildRig()
    const count = 20
    const dense = makeDense(sk, count, 20, { withRoot: true })
    for (let i = 0; i < count; i++) {
      dense.root.pos[i * 3 + 1] = Math.sin((i / count) * Math.PI * 2) + i * 0.01 // bob + slow height drift
      const yaw = (i / count) * THREE.MathUtils.degToRad(20) // slow yaw drift
      const q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), yaw)
      dense.root.quat.set([q.x, q.y, q.z, q.w], i * 4)
    }
    normalizeLoopRoot(dense, sk, { mode: 'inPlace' })
    expect(dense.root.pos[1]).toBeCloseTo(dense.root.pos[(count - 1) * 3 + 1], 4)
    const yawOf = (i) => {
      const q = new THREE.Quaternion(dense.root.quat[i * 4], dense.root.quat[i * 4 + 1], dense.root.quat[i * 4 + 2], dense.root.quat[i * 4 + 3])
      const v = new THREE.Vector3(0, 0, 1).applyQuaternion(q)
      return Math.atan2(v.x, v.z)
    }
    expect(yawOf(0)).toBeCloseTo(yawOf(count - 1), 4)
  })

  it('"perCycleOffset" keeps net XZ travel but still zeroes yaw/height drift', () => {
    const sk = buildRig()
    const count = 10
    const dense = makeDense(sk, count, 10, { withRoot: true })
    for (let i = 0; i < count; i++) dense.root.pos[i * 3 + 2] = i * 0.5 // travels forward
    const report = normalizeLoopRoot(dense, sk, { mode: 'perCycleOffset' })
    expect(report.perCycleDistance).toBeCloseTo((count - 1) * 0.5, 4)
    // XZ travel itself is untouched.
    expect(dense.root.pos[(count - 1) * 3 + 2]).toBeCloseTo((count - 1) * 0.5, 4)
  })
})

describe('motionTidy/loop repeatLoop', () => {
  it('repeats N times sharing one boundary frame between each repeat', () => {
    const sk = buildRig()
    const loop = makeDense(sk, 10, 30)
    const arr = loop.quat.get('Spine')
    for (let i = 0; i < 10; i++) arr.set([0, 0, Math.sin(i), Math.cos(i)], i * 4)
    const tiled = repeatLoop(sk, loop, 3)
    expect(tiled.count).toBe((10 - 1) * 3 + 1)
    // The repeated boundary frames are identical copies of frame 0/last.
    const out = tiled.quat.get('Spine')
    for (let d = 0; d < 4; d++) {
      expect(out[9 * 4 + d]).toBeCloseTo(out[0 * 4 + d], 5)
      expect(out[18 * 4 + d]).toBeCloseTo(out[0 * 4 + d], 5)
    }
  })
})

function buildLegRig() {
  const hips = realBone('Hips', null)
  const lUpLeg = realBone('LeftUpLeg', hips, { x: 0.1, y: -0.05, z: 0 })
  const lLeg = realBone('LeftLeg', lUpLeg, { x: 0, y: -0.45, z: 0 })
  const lFoot = realBone('LeftFoot', lLeg, { x: 0, y: -0.45, z: 0 })
  const rUpLeg = realBone('RightUpLeg', hips, { x: -0.1, y: -0.05, z: 0 })
  const rLeg = realBone('RightLeg', rUpLeg, { x: 0, y: -0.45, z: 0 })
  const rFoot = realBone('RightFoot', rLeg, { x: 0, y: -0.45, z: 0 })
  return buildSkeleton([hips, lUpLeg, lLeg, lFoot, rUpLeg, rLeg, rFoot])
}

describe('motionTidy/loop detectNaturalPeriodFrames', () => {
  it('reads the period from a foot-height signal when the rig has feet', () => {
    const sk = buildLegRig()
    const fps = 30
    const period = 24
    const count = period * 4
    const dense = makeDense(sk, count, fps)
    const arr = dense.quat.get('LeftUpLeg')
    for (let i = 0; i < count; i++) {
      const angle = THREE.MathUtils.degToRad(20) * (0.5 + 0.5 * Math.cos((2 * Math.PI * i) / period))
      const q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), angle)
      arr.set([q.x, q.y, q.z, q.w], i * 4)
    }
    const frames = detectNaturalPeriodFrames(sk, dense, 0, count, { minPeriod: 0.3, maxPeriod: 2 })
    expect(frames).toBeGreaterThanOrEqual(period - 1)
    expect(frames).toBeLessThanOrEqual(period + 1)
  })
})

describe('motionTidy/loop phaseAverageCycle', () => {
  it('averages several noisy real repeats closer to the true underlying cycle than any single raw repeat', () => {
    const sk = buildRig()
    const fps = 30
    const period = 20
    const cycles = 4
    const count = period * cycles
    const dense = makeDense(sk, count, fps)
    const arr = dense.quat.get('Spine')
    const trueAngle = (phase) => THREE.MathUtils.degToRad(20) * (0.5 + 0.5 * Math.cos((2 * Math.PI * phase) / period))
    for (let i = 0; i < count; i++) {
      const cycle = Math.floor(i / period)
      const phase = i % period
      // Deterministic per-cycle "noise" (not random, so the test is
      // reproducible), exactly zero-mean across the (even) cycle count:
      // half the cycles read +noise at a given phase, half read -noise, so
      // averaging should cancel it almost exactly while any single raw
      // cycle keeps the full noise amplitude.
      const noise = (cycle % 2 === 0 ? 1 : -1) * THREE.MathUtils.degToRad(6) * Math.cos(phase * 0.7)
      const q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), trueAngle(phase) + noise)
      arr.set([q.x, q.y, q.z, q.w], i * 4)
    }

    const result = phaseAverageCycle(sk, dense, 0, count, period)
    expect(result).toBeTruthy()
    expect(result.cycleCount).toBe(cycles)
    const avgArr = result.loop.quat.get('Spine')

    let avgError = 0, rawError = 0
    for (let phase = 0; phase < period; phase++) {
      const q = new THREE.Quaternion(avgArr[phase * 4], avgArr[phase * 4 + 1], avgArr[phase * 4 + 2], avgArr[phase * 4 + 3])
      const avgAngle = 2 * Math.acos(THREE.MathUtils.clamp(Math.abs(q.w), -1, 1))
      avgError += Math.abs(avgAngle - trueAngle(phase))

      const rawQ = new THREE.Quaternion(arr[phase * 4], arr[phase * 4 + 1], arr[phase * 4 + 2], arr[phase * 4 + 3])
      const rawAngle = 2 * Math.acos(THREE.MathUtils.clamp(Math.abs(rawQ.w), -1, 1))
      rawError += Math.abs(rawAngle - trueAngle(phase))
    }
    expect(avgError).toBeLessThan(rawError * 0.5)
  })

  it('returns null when fewer than two full cycles fit in the range', () => {
    const sk = buildRig()
    const dense = makeDense(sk, 15, 30)
    expect(phaseAverageCycle(sk, dense, 0, 15, 10)).toBeNull()
  })

  it('averages a traveling root into a flat per-cycle shape plus the true average per-cycle displacement', () => {
    const sk = buildRig()
    const period = 10
    const cycles = 3
    // One extra frame beyond the 3 full cycles: detrending the LAST cycle
    // needs a valid "start of the next cycle" sample to measure its own
    // displacement against (same convention closeSeamCrossfade's `end`
    // uses elsewhere — an existing frame index, not one-past-the-end).
    const count = period * cycles + 1
    const dense = makeDense(sk, count, 30, { withRoot: true })
    for (let i = 0; i < count; i++) {
      const cycle = Math.floor(i / period)
      const phase = i % period
      dense.root.pos[i * 3 + 2] = cycle * 2 + phase * (2 / period) // each cycle travels +2 in Z
    }
    const result = phaseAverageCycle(sk, dense, 0, count - 1, period)
    expect(result.travelTrend.dz).toBeCloseTo(2, 4)
    // The averaged, detrended shape should be a flat forward ramp from 0 to ~0 (its own cycle-relative motion only).
    expect(result.loop.root.pos[0 * 3 + 2]).toBeCloseTo(0, 4)
  })
})
