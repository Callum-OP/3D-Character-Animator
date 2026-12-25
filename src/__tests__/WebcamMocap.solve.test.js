import { describe, it, expect } from 'vitest'
import * as THREE from 'three'
import { assignHands, buildFrame, createFrameFilter, LM, mirrorFrame, quatFromMatrix } from '../three/mocap/frame.js'
import { createBodySolver } from '../three/mocap/bodySolve.js'
import { faceValues, shapesFor, indexShapeKeys } from '../three/mocap/faceMap.js'
import { mergeTake, takeToKeys } from '../three/mocap/take.js'
import { frame, makeRig, person } from './helpers/mocapRig.js'

const deg = Math.PI / 180

const FULL = { torso: true, legs: true, hands: true, head: true, ground: true, sideways: true }

const dirOf = (rig, a, b) => {
  rig.root.updateMatrixWorld(true)
  const at = (n) => rig.bones.find((x) => x.name === n).getWorldPosition(new THREE.Vector3())
  return rig.root.worldToLocal(at(b)).sub(rig.root.worldToLocal(at(a))).normalize()
}
const run = (solver, f, opts = FULL, n = 25) => { let r; for (let i = 0; i < n; i++) r = solver.apply({ ...f, t: f.t + i / 30 }, opts); return r }
const near = (v, to, within = 2) => expect(v.angleTo(new THREE.Vector3(...to).normalize()) / deg).toBeLessThan(within)

describe('webcam mocap: aiming the body', () => {
  const bent = { elbowL: [0.18, 0.18, 0], wristL: [0.18, 0.18, 0.25], kneeR: [-0.1, 0, 0.42], ankleR: [-0.1, -0.4, 0.42] }

  for (const [label, rigOpts] of [['T pose rig', {}], ['A pose rig', { droop: 45 * deg }], ['rig facing backwards', { facing: Math.PI }]]) {
    it(`points every limb where the performer's points (${label})`, () => {
      const rig = makeRig(rigOpts)
      run(createBodySolver(rig), frame(0, { pose: person(bent) }))
      const turn = (v) => new THREE.Vector3(...v).applyAxisAngle(new THREE.Vector3(0, 1, 0), rigOpts.facing || 0).toArray()
      near(dirOf(rig, 'LeftArm', 'LeftForeArm'), turn([0, -1, 0]))
      near(dirOf(rig, 'LeftForeArm', 'LeftHand'), turn([0, 0, 1]))
      near(dirOf(rig, 'RightArm', 'RightForeArm'), turn([-1, 0, 0]))
      near(dirOf(rig, 'RightUpLeg', 'RightLeg'), turn([0, 0, 1]))
      near(dirOf(rig, 'RightLeg', 'RightFoot'), turn([0, -1, 0]))
    })
  }

  it('does not care where the character stands or which way it is turned', () => {
    const rig = makeRig()
    rig.root.position.set(4, 1, -3)
    rig.root.rotation.y = 1.1
    rig.root.scale.setScalar(2)
    run(createBodySolver(rig), frame(0, { pose: person(bent) }))
    near(dirOf(rig, 'LeftForeArm', 'LeftHand'), [0, 0, 1])
  })

  it('keeps the lower foot at its rest height when crouching', () => {
    const rig = makeRig()
    const crouch = {}
    for (const [S, s] of [['L', 1], ['R', -1]]) Object.assign(crouch, { [`knee${S}`]: [s * 0.1, -0.2, 0.37], [`ankle${S}`]: [s * 0.1, -0.42, 0.05], [`heel${S}`]: [s * 0.1, -0.47, 0], [`toe${S}`]: [s * 0.1, -0.47, 0.2] })
    const { moved } = run(createBodySolver(rig), frame(0, { pose: person(crouch) }))
    rig.root.updateMatrixWorld(true)
    const y = (n) => rig.bones.find((b) => b.name === n).getWorldPosition(new THREE.Vector3()).y
    expect(moved.name).toBe('Hips')
    expect(Math.min(y('LeftToeBase'), y('RightToeBase'), y('LeftFoot'), y('RightFoot'))).toBeCloseTo(0.02, 3)
    expect(y('Hips')).toBeLessThan(0.8)
  })

  it('holds a limb that goes out of view, and leaves alone one never seen', () => {
    const rig = makeRig()
    const solver = createBodySolver(rig)
    const hidden = Array(33).fill(1)
    hidden[LM.elbowR] = hidden[LM.wristR] = 0
    const { bones } = run(solver, frame(0, { pose: person(bent), vis: hidden }))
    expect(bones.map((b) => b.name)).not.toContain('RightArm')
    const gone = [...hidden]
    gone[LM.elbowL] = gone[LM.wristL] = 0
    run(solver, frame(2, { vis: gone }))
    near(dirOf(rig, 'LeftArm', 'LeftForeArm'), [0, -1, 0])
  })

  it('upper body leaves the hips and legs alone', () => {
    const { bones, moved } = run(createBodySolver(makeRig()), frame(0), { ...FULL, legs: false })
    expect(moved).toBeNull()
    expect(bones.some((b) => /Hips|Leg|Foot/.test(b.name))).toBe(false)
  })

  it('adds a head turn to whatever the body is doing, and measures it from the neutral pose', () => {
    const rig = makeRig()
    const solver = createBodySolver(rig)
    const yaw = (d) => new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), d * deg).toArray()
    const only = { head: true }
    solver.setNeutral(frame(0, { head: yaw(20) }), { body: false })
    const hips = rig.bones[0]
    hips.quaternion.premultiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), 1)) // the body is animated
    const before = hips.quaternion.clone()
    run(solver, frame(1, { head: yaw(50) }), only)
    rig.root.updateMatrixWorld(true)
    const head = rig.bones.find((b) => b.name === 'Head')
    const turned = head.getWorldQuaternion(new THREE.Quaternion()).multiply(head.userData.q.clone().invert())
    expect(new THREE.Euler().setFromQuaternion(turned, 'YXZ').y).toBeCloseTo(1 + 30 * deg, 2)
    expect(hips.quaternion.equals(before)).toBe(true)
  })

  it('takes a tilted camera out once the neutral pose is set', () => {
    const rig = makeRig()
    const solver = createBodySolver(rig)
    const tilt = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), 20 * deg)
    const pose = person().map((p) => new THREE.Vector3(...p).applyQuaternion(tilt).toArray())
    solver.setNeutral(frame(0, { pose }))
    run(solver, frame(1, { pose }))
    near(dirOf(rig, 'Spine', 'Spine2'), [0, 1, 0])
    near(dirOf(rig, 'LeftUpLeg', 'LeftLeg'), [0, -1, 0])
  })
})

describe('webcam mocap: frames', () => {
  it('mirroring swaps the sides, and twice is no change', () => {
    const f = frame(0, { pose: person({ wristL: [0.3, 0.9, 0.1] }), hipX: 0.2, head: [0.1, 0.2, 0.3, 0.9], face: { eyeBlinkLeft: 1, eyeBlinkRight: 0, jawOpen: 0.5, mouthLeft: 0.3 } })
    const m = mirrorFrame(f)
    expect(m.pose[LM.wristR]).toEqual([-0.3, 0.9, 0.1])
    expect(m.face).toEqual({ eyeBlinkRight: 1, eyeBlinkLeft: 0, jawOpen: 0.5, mouthRight: 0.3 })
    expect(m.hipX).toBe(-0.2)
    expect(mirrorFrame(m)).toEqual(f)
  })

  it('gives each hand to the nearer wrist, whatever order they come in', () => {
    const image = Array.from({ length: 33 }, () => ({ x: 0.5, y: 0.5 }))
    image[LM.wristL] = { x: 0.8, y: 0.5 }
    image[LM.wristR] = { x: 0.2, y: 0.5 }
    const at = (x) => [{ x, y: 0.5 }]
    expect(assignHands([at(0.22), at(0.79)], image)).toEqual({ L: 1, R: 0 })
    expect(assignHands([at(0.5)], image)).toEqual({ L: -1, R: -1 })
  })

  it('does not trust points outside the picture', () => {
    const lm = Array.from({ length: 33 }, () => ({ x: 0.5, y: 0.5, z: 0, visibility: 0.99 }))
    lm[LM.ankleL] = { x: 0.5, y: 1.3, z: 0, visibility: 0.99 }
    const f = buildFrame({ t: 0, pose: { landmarks: [lm], worldLandmarks: [lm] } })
    expect(f.vis[LM.ankleL]).toBe(0)
    expect(f.vis[LM.nose]).toBe(0.99)
  })

  it('reads the turn out of a face matrix', () => {
    const q = new THREE.Quaternion().setFromEuler(new THREE.Euler(0.3, -0.5, 0.2))
    const m = new THREE.Matrix4().compose(new THREE.Vector3(1, 2, -30), q, new THREE.Vector3(1.1, 1.1, 1.1))
    expect(new THREE.Quaternion(...quatFromMatrix(m.elements)).angleTo(q)).toBeLessThan(1e-3)
  })

  it('smoothing steadies noise but still arrives', () => {
    const filter = createFrameFilter()
    const xs = []
    for (let i = 0; i < 90; i++) {
      const x = (i < 45 ? 0 : 0.4) + (i % 2 ? 0.01 : -0.01)
      xs.push(filter.apply(frame(i / 30, { pose: person({ wristL: [x, 0, 0] }) })).pose[LM.wristL][0])
    }
    expect(Math.abs(xs[40] - xs[39])).toBeLessThan(0.01)
    expect(xs[89]).toBeCloseTo(0.4, 1)
  })
})

describe('webcam mocap: the face', () => {
  it('starts from the relaxed face, and strength leaves blinks alone', () => {
    const neutral = { mouthSmileLeft: 0.3, eyeBlinkLeft: 0.1 }
    expect(faceValues(neutral, { neutral })).toEqual({ mouthSmileLeft: 0, eyeBlinkLeft: 0 })
    const a = faceValues({ mouthSmileLeft: 0.6, eyeBlinkLeft: 0.5 }, { neutral })
    const b = faceValues({ mouthSmileLeft: 0.6, eyeBlinkLeft: 0.5 }, { neutral, strength: 2 })
    expect(b.mouthSmileLeft).toBeCloseTo(a.mouthSmileLeft * 2)
    expect(b.eyeBlinkLeft).toBe(a.eyeBlinkLeft)
  })

  it('uses a VRM character’s whole mouth shapes when it has no jaw of its own', () => {
    const { values } = shapesFor({ jawOpen: 0.6, eyeBlinkLeft: 1, eyeBlinkRight: 1, mouthSmileLeft: 0.5, mouthSmileRight: 0.5 }, indexShapeKeys(['aa', 'happy', 'blinkLeft', 'blinkRight']))
    expect(values.get('aa')).toBeGreaterThan(0.5)
    expect(values.get('happy')).toBeCloseTo(0.5)
    expect(values.get('blinkLeft')).toBe(1)
  })
})

describe('webcam mocap: a take as keys', () => {
  const quat = (a) => new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), a).toArray()
  const samples = Array.from({ length: 40 }, (_, i) => {
    const t = i * 0.05 + (i % 3) * 0.004 // cameras are not regular
    return { t, bones: { Arm: { q: quat(t) }, Hips: { q: quat(0), p: [t, 1, 0] } }, shapes: { jawOpen: t < 1 ? 0 : 1 } }
  })

  it('lands on the animation’s frames, with no more keys than it needs', () => {
    const r = takeToKeys(samples, { fps: 24, start: 1 })
    expect(r.from).toBeCloseTo(1)
    for (const k of r.tracks.Arm) expect(Math.abs(k.time * 24 - Math.round(k.time * 24))).toBeLessThan(1e-6)
    expect(r.tracks.Arm.length).toBeLessThan(25)
    expect(r.morphs.jawOpen.length).toBeLessThanOrEqual(6)
    expect(r.tracks.Hips.at(-1).pos[0]).toBeCloseTo(samples.at(-1).t, 1)
    expect(new THREE.Quaternion(...r.tracks.Arm.at(-1).quat).angleTo(new THREE.Quaternion(...quat(r.duration)))).toBeLessThan(0.02)
  })

  it('replaces only what was captured, only while the take lasts', () => {
    const key = (time) => ({ time, quat: quat(0) })
    const data = { tracks: { Arm: [key(0), key(1.5), key(9)], Leg: [key(1.5)] }, morphs: { 0: { blink: [{ time: 1.5, value: 1 }] } }, root: [1], cameras: { a: 1 } }
    const out = mergeTake(data, { tracks: { Arm: [key(1), key(2)] }, morphs: { 0: { jawOpen: [{ time: 1, value: 0.5 }] } }, from: 1, to: 2 })
    expect(out.tracks.Arm.map((k) => k.time)).toEqual([0, 1, 2, 9])
    expect(out.tracks.Leg).toEqual(data.tracks.Leg)
    expect(out.morphs[0]).toEqual({ blink: [{ time: 1.5, value: 1 }], jawOpen: [{ time: 1, value: 0.5 }] })
    expect(out.cameras).toBe(data.cameras)
    expect(data.tracks.Arm.length).toBe(3)
  })
})
