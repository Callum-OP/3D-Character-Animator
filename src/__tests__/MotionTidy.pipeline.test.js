import { describe, it, expect } from 'vitest'
import * as THREE from 'three'
import { buildSkeleton } from '../three/motionTidy/skeleton.js'
import { runPipeline } from '../three/motionTidy/pipeline.js'
import { MOTION_TIDY_PRESETS } from '../three/motionTidy/presets.js'

function bone(name, parent, position = { x: 0, y: 0, z: 0 }) {
  const b = { name, parent: parent || null, children: [], quaternion: { x: 0, y: 0, z: 0, w: 1 }, position, isBone: true }
  if (parent) parent.children.push(b)
  return b
}

function buildRig() {
  const hips = bone('Hips', null)
  const spine = bone('Spine', hips, { x: 0, y: 0.1, z: 0 })
  const lUpLeg = bone('LeftUpLeg', hips, { x: 0.1, y: -0.05, z: 0 })
  const lLeg = bone('LeftLeg', lUpLeg, { x: 0, y: -0.45, z: 0 })
  const lFoot = bone('LeftFoot', lLeg, { x: 0, y: -0.45, z: 0 })
  const rUpLeg = bone('RightUpLeg', hips, { x: -0.1, y: -0.05, z: 0 })
  const rLeg = bone('RightLeg', rUpLeg, { x: 0, y: -0.45, z: 0 })
  const rFoot = bone('RightFoot', rLeg, { x: 0, y: -0.45, z: 0 })
  return buildSkeleton([hips, spine, lUpLeg, lLeg, lFoot, rUpLeg, rLeg, rFoot])
}

function buildClip(fps, count, spineAngles) {
  const times = Array.from({ length: count }, (_, i) => i / fps)
  const values = []
  for (let i = 0; i < count; i++) {
    const q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), spineAngles[i])
    values.push(q.x, q.y, q.z, q.w)
  }
  const track = new THREE.QuaternionKeyframeTrack('Spine.quaternion', times, values)
  return new THREE.AnimationClip('t', times[count - 1], [track])
}

describe('motionTidy/pipeline runPipeline', () => {
  it('returns the input unchanged when every pass is off', () => {
    const sk = buildRig()
    const fps = 30
    const count = 10
    const angles = Array.from({ length: count }, (_, i) => (i / (count - 1)) * 0.5)
    const clip = buildClip(fps, count, angles)

    const { clip: out, report } = runPipeline(clip, sk, { fps, cleanup: { enabled: false } })
    expect(report.passes.length).toBe(0)
    expect(out.tracks.Spine.length).toBe(count)
    for (let i = 0; i < count; i++) {
      const q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), angles[i])
      const [x, y, z, w] = out.tracks.Spine[i].quat
      expect(Math.abs(x * q.x + y * q.y + z * q.z + w * q.w)).toBeGreaterThan(0.9999)
    }
  })

  it('keeps protected frames bit-identical while other frames are changed by an enabled pass', () => {
    const sk = buildRig()
    const fps = 30
    const count = 20
    const angles = Array.from({ length: count }, (_, i) => (i % 2 === 0 ? 1 : -1) * 0.15) // jittery, high-freq
    const clip = buildClip(fps, count, angles)

    const { clip: out } = runPipeline(clip, sk, {
      fps,
      smoothing: { enabled: true, level: 'high', removePops: false },
      protectFrames: [[5, 9]],
    })

    for (let i = 5; i <= 9; i++) {
      const q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), angles[i])
      const [x, y, z, w] = out.tracks.Spine[i].quat
      expect(Math.abs(x * q.x + y * q.y + z * q.z + w * q.w)).toBeGreaterThan(0.9999)
    }
    // Frame 15 sits in a jittery, unprotected region away from both clip
    // boundaries (where the zero-phase filter's forward/backward averaging
    // has less effect) — smoothing should have visibly changed it.
    const q15 = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), angles[15])
    const [x, y, z, w] = out.tracks.Spine[15].quat
    expect(Math.abs(x * q15.x + y * q15.y + z * q15.z + w * q15.w)).toBeLessThan(0.999)
  })

  it('runs the "minimal" preset end to end without throwing', () => {
    const sk = buildRig()
    const fps = 30
    const count = 15
    const angles = Array.from({ length: count }, (_, i) => Math.sin(i))
    const clip = buildClip(fps, count, angles)
    const { clip: out, report, warnings } = runPipeline(clip, sk, { fps, ...MOTION_TIDY_PRESETS.minimal.settings })
    expect(out.tracks.Spine.length).toBe(count)
    expect(Array.isArray(report.passes)).toBe(true)
    expect(Array.isArray(warnings)).toBe(true)
  })

  it('"loop" with findBest off (the default) uses the whole clip, not a short internal match', () => {
    const sk = buildRig()
    const fps = 10
    const count = 101 // 10s — long enough, and repetitive enough (DC-shifted
    // cosine with a 1s period), that a pose-distance search would happily
    // find a much shorter "loop" if it were allowed to look for one.
    const period = 10
    const angles = Array.from({ length: count }, (_, i) =>
      THREE.MathUtils.degToRad(15) * (0.5 + 0.5 * Math.cos((2 * Math.PI * i) / period)))
    const clip = buildClip(fps, count, angles)

    const { clip: out } = runPipeline(clip, sk, { fps, loop: { enabled: true } })
    // Whole-clip convention: count-1 frames (drops the duplicate-ish last frame).
    expect(out.tracks.Spine.length).toBe(count - 1)
  })

  it('"loop" with findBest on searches for (and finds) the true short period', () => {
    const sk = buildRig()
    const fps = 10
    const count = 101
    const period = 10 // 1s
    const angles = Array.from({ length: count }, (_, i) =>
      THREE.MathUtils.degToRad(15) * (0.5 + 0.5 * Math.cos((2 * Math.PI * i) / period)))
    const clip = buildClip(fps, count, angles)

    const { clip: out } = runPipeline(clip, sk, {
      fps,
      loop: { enabled: true, findBest: true, minLoopSec: 0.5, maxLoopSec: 2 },
    })
    expect(out.tracks.Spine.length).toBeGreaterThanOrEqual(period - 1)
    expect(out.tracks.Spine.length).toBeLessThanOrEqual(period + 1)
  })

  it('"Add movement" combo (foot planting + add-travel-from-feet) derives real travel instead of the two passes cancelling each other out', () => {
    // Foot planting must NOT run before "add travel from the feet": planting
    // would already hold the foot still, erasing the exact backward-slide
    // signal addFromFeet needs to read. This clip simulates an in-place
    // mocap walk: the hip never translates, but the thigh itself swings the
    // leg (and its attached foot) backward over time, same as real
    // uncompensated mocap foot-slide looks like.
    const sk = buildRig()
    const fps = 20
    const count = 40 // 2s, with a gentle enough rotation rate to stay under the
    // default planted-speed threshold throughout (a faster swing would get
    // classified as swing instead of stance — not the thing this test is
    // checking).
    const times = Array.from({ length: count }, (_, i) => i / fps)
    const leftValues = []
    const rightValues = []
    const rootValues = []
    const rightLift = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), 1.2) // held clear of the floor throughout, so it never dilutes the average with a zero
    for (let i = 0; i < count; i++) {
      const theta = (i / (count - 1)) * 0.15
      const q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), theta)
      leftValues.push(q.x, q.y, q.z, q.w)
      rightValues.push(rightLift.x, rightLift.y, rightLift.z, rightLift.w)
      rootValues.push(0, 0, 0)
    }
    const leftTrack = new THREE.QuaternionKeyframeTrack('LeftUpLeg.quaternion', times, leftValues)
    const rightTrack = new THREE.QuaternionKeyframeTrack('RightUpLeg.quaternion', times, rightValues)
    const rootTrack = new THREE.VectorKeyframeTrack('.position', times, rootValues)
    const clip = new THREE.AnimationClip('t', times[count - 1], [leftTrack, rightTrack, rootTrack])

    const { clip: out } = runPipeline(clip, sk, {
      fps,
      footPlant: { enabled: true, strength: 1 },
      rootMotion: { enabled: true, mode: 'addFromFeet' },
    })

    expect(out.root).toBeTruthy()
    const lastZ = out.root[out.root.length - 1].pos[2]
    // Exact magnitude depends on the adaptive speed-threshold percentile
    // (see detectFootContacts); what matters here is "real travel", not a
    // specific number.
    expect(lastZ).toBeGreaterThan(0.05)
  })

  function buildOnTheSpotJogClip() {
    const fps = 20
    const count = 40
    const times = Array.from({ length: count }, (_, i) => i / fps)
    const leftValues = []
    const rightValues = []
    const rootValues = []
    const rightLift = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), 1.2)
    for (let i = 0; i < count; i++) {
      const theta = (i / (count - 1)) * 0.15
      const q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), theta)
      leftValues.push(q.x, q.y, q.z, q.w)
      rightValues.push(rightLift.x, rightLift.y, rightLift.z, rightLift.w)
      rootValues.push(0, 0, 0)
    }
    const leftTrack = new THREE.QuaternionKeyframeTrack('LeftUpLeg.quaternion', times, leftValues)
    const rightTrack = new THREE.QuaternionKeyframeTrack('RightUpLeg.quaternion', times, rightValues)
    const rootTrack = new THREE.VectorKeyframeTrack('.position', times, rootValues)
    return { fps, clip: new THREE.AnimationClip('t', times[count - 1], [leftTrack, rightTrack, rootTrack]) }
  }

  it('"addFromFeet" travel survives a loop with root mode "perCycleOffset" (regression: the panel now picks this automatically when both are on)', () => {
    const sk = buildRig()
    const { fps, clip } = buildOnTheSpotJogClip()
    const { clip: out } = runPipeline(clip, sk, {
      fps,
      footPlant: { enabled: true, strength: 1 },
      rootMotion: { enabled: true, mode: 'addFromFeet' },
      loop: { enabled: true, mode: 'perCycleOffset' },
    })
    const lastZ = out.root[out.root.length - 1].pos[2]
    expect(lastZ).toBeGreaterThan(0.05)
  })

  it('"addFromFeet" travel is intentionally flattened by a loop root mode of "inPlace" (that mode\'s whole job)', () => {
    const sk = buildRig()
    const { fps, clip } = buildOnTheSpotJogClip()
    const { clip: out } = runPipeline(clip, sk, {
      fps,
      footPlant: { enabled: true, strength: 1 },
      rootMotion: { enabled: true, mode: 'addFromFeet' },
      loop: { enabled: true, mode: 'inPlace' },
    })
    const firstZ = out.root[0].pos[2]
    const lastZ = out.root[out.root.length - 1].pos[2]
    expect(lastZ).toBeCloseTo(firstZ, 4)
  })

  it('"phaseAverage" seam method shrinks a multi-cycle clip down to one averaged cycle', () => {
    // buildRig() here has unanimated feet, so auto-detection (which prefers a
    // foot-height signal when the rig has feet) would read a flat line and
    // fall back to its floor — that path belongs to detectNaturalPeriodFrames's
    // own tests (MotionTidy.loop.test.js); this test is only checking that
    // the pipeline wires an explicit period through correctly.
    const sk = buildRig()
    const fps = 30
    const period = 20
    const cycles = 4
    const count = period * cycles
    const angles = Array.from({ length: count }, (_, i) => {
      const phase = i % period
      return THREE.MathUtils.degToRad(15) * (0.5 + 0.5 * Math.cos((2 * Math.PI * phase) / period))
    })
    const clip = buildClip(fps, count, angles)

    const { clip: out, warnings } = runPipeline(clip, sk, {
      fps,
      loop: { enabled: true, method: 'phaseAverage', periodFrames: period },
    })
    expect(warnings).toEqual([])
    expect(out.tracks.Spine.length).toBeGreaterThanOrEqual(period - 2)
    expect(out.tracks.Spine.length).toBeLessThanOrEqual(period + 2)
  })

  it('"phaseAverage" falls back to a plain crossfade (with a warning) when the range has fewer than two full cycles', () => {
    const sk = buildRig()
    const fps = 30
    const count = 15 // too short for two cycles of anything reasonable
    const angles = Array.from({ length: count }, (_, i) => (i / count) * 0.3)
    const clip = buildClip(fps, count, angles)

    const { clip: out, warnings } = runPipeline(clip, sk, {
      fps,
      loop: { enabled: true, method: 'phaseAverage', periodFrames: count }, // forces "only one cycle fits"
    })
    expect(warnings.some((w) => /crossfade/i.test(w))).toBe(true)
    expect(out.tracks.Spine.length).toBe(count - 1) // the plain-crossfade fallback's whole-clip convention
  })

  it('wires "Natural hand poses" and "Avoid clipping" through without throwing, degrading gracefully on a rig with no hands/arms', () => {
    const sk = buildRig() // no arms or fingers on this rig
    const fps = 30
    const count = 10
    const angles = Array.from({ length: count }, (_, i) => (i / (count - 1)) * 0.2)
    const clip = buildClip(fps, count, angles)

    const { clip: out, warnings } = runPipeline(clip, sk, {
      fps,
      naturalHands: { enabled: true },
      avoidClipping: { enabled: true },
    })
    expect(out.tracks.Spine.length).toBe(count)
    expect(warnings.some((w) => /no finger/i.test(w))).toBe(true)
    expect(warnings.some((w) => /no arms/i.test(w))).toBe(true)
  })
})
