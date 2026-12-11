import { describe, it, expect } from 'vitest'
import * as THREE from 'three'
import { fitFaceBoneMotions, chainWeights, readFaceBoneMotion } from '../three/faceBoneFit.js'
import { canonicalShapeName } from '../three/faceExpressions.js'
import { findHeadBone, guessFacing } from '../three/faceRig.js'

// a patch of points round (cx, cy, 0), all held by one bone
const patch = (cx, cy, r = 0.5, n = 5) => {
  const pts = []
  for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) pts.push(cx + r * (i / (n - 1) - 0.5) * 2, cy + r * (j / (n - 1) - 0.5) * 2, 0.1 * ((i + j) % 2))
  return new Float32Array(pts)
}

describe('fitting face bones of any name to the face shapes', () => {
  const U = 2
  const points = patch(0, 0)
  const n = points.length / 3
  const rows = [{ points, links: Array.from({ length: n }, (_, v) => [v, 0, 1]) }]
  const bones = [{ pivot: [0, 0, 0] }]

  it('finds the move that makes a shape that is a move', () => {
    const d = new Float32Array(n * 3)
    for (let v = 0; v < n; v++) d[v * 3 + 1] = 0.05
    const quality = {}
    const m = fitFaceBoneMotions(rows, bones, { up: [d] }, U, quality).up
    expect(m[1]).toBeCloseTo(0.05, 3)
    expect(Math.abs(m[0]) + Math.abs(m[2]) + Math.abs(m[3]) + Math.abs(m[4]) + Math.abs(m[5])).toBeLessThan(1e-3)
    expect(quality.up.core).toBeGreaterThan(0.95)
  })

  it('finds the turn that makes a shape that is a turn', () => {
    const w = 0.04 // about z
    const d = new Float32Array(n * 3)
    for (let v = 0; v < n; v++) {
      d[v * 3] = -w * points[v * 3 + 1]
      d[v * 3 + 1] = w * points[v * 3]
    }
    const m = fitFaceBoneMotions(rows, bones, { turn: [d] }, U).turn
    expect(m[5]).toBeCloseTo(w, 2)
    expect(Math.hypot(m[0], m[1], m[2])).toBeLessThan(2e-3)
  })

  it('gives no bone a shape that hardly moves the skin the bones hold (the teeth in a smile)', () => {
    // the skin that moves is held by no face bone; the bone's own skin barely moves
    const a = patch(0, 0)
    const b = patch(3, 0)
    const pts = new Float32Array([...a, ...b])
    const N = pts.length / 3
    const links = Array.from({ length: n }, (_, k) => [n + k, 0, 1])
    const d = new Float32Array(N * 3)
    for (let v = 0; v < N; v++) d[v * 3 + 1] = v < n ? 0.1 : 0.01
    expect(fitFaceBoneMotions([{ points: pts, links }], [{ pivot: [3, 0, 0] }], { smile: [d] }, U).smile).toBeUndefined()
    // when the bone's skin is what moves, it is given the shape
    for (let v = n; v < N; v++) d[v * 3 + 1] = 0.1
    expect(fitFaceBoneMotions([{ points: pts, links }], [{ pivot: [3, 0, 0] }], { smile: [d] }, U).smile[1]).toBeCloseTo(0.1, 2)
  })

  it('reads the shape amounts back off a pose', () => {
    const motions = { a: Float32Array.from([0.1, 0, 0, 0, 0, 0]), b: Float32Array.from([0, 0, 0, 0, 0, 0.2]) }
    const pose = Float32Array.from([0.1 * 0.6, 0, 0, 0, 0, 0.2 * 0.25])
    expect(readFaceBoneMotion(motions, pose, U)).toEqual({ a: 0.6, b: 0.25 })
  })

  it('counts a weight on a bone under a face bone for the face bone too', () => {
    const parent = { name: 'jaw' }
    const child = { name: 'jawTip', parent }
    const index = new Map([[parent, 0]])
    const links = chainWeights(2, (i) => (i === 0 ? [[child, 0.7], [parent, 0.3]] : []), index, (o) => o.parent || null)
    expect(links).toEqual([[0, 0, 1]])
  })
})

describe('face shape names in other languages and from VRoid', () => {
  it.each([
    ['まばたき', 'eyeBlink:both'],
    ['ウィンク', 'eyeBlinkLeft'],
    ['ウィンク右', 'eyeBlinkRight'],
    ['あ', 'jawOpen'],
    ['お', 'mouthFunnel'],
    ['困る', 'browInnerUp'],
    ['怒り', 'browDown:both'],
    ['口角上げ', 'mouthSmile:both'],
    ['Fcl_MTH_Large', 'jawOpen'],
    ['Fcl_BRW_Angry', 'browDown'],
    ['Fcl_EYE_Joy', 'eyeSquint'],
  ])('%s', (raw, want) => {
    const got = canonicalShapeName(raw)
    // a side-less name may come back for both sides
    expect([want, `${want}:both`]).toContain(got)
  })
})

describe('the head and facing of a character with its own rig', () => {
  const skeleton = (names, { faceZ = 1 } = {}) => {
    const root = new THREE.Group()
    const make = (name, parent, p) => {
      const b = new THREE.Bone()
      b.name = name
      b.position.set(...p)
      parent.add(b)
      return b
    }
    const hips = make(names.hips, root, [0, 1, 0])
    const neck = make(names.neck, hips, [0, 0.5, 0])
    const head = make(names.head, neck, [0, 0.1, 0])
    // the left side is on +X when facing +Z, on -X when facing -Z
    const s = faceZ
    const armL = make(names.armL, hips, [0.2 * s, 0.4, 0])
    const armR = make(names.armR, hips, [-0.2 * s, 0.4, 0])
    root.updateMatrixWorld(true)
    return { root, bones: [hips, neck, head, armL, armR], meshes: [], head }
  }

  it('finds a head bone with a number added to its name', () => {
    const m = skeleton({ hips: 'mixamorigHips_01', neck: 'mixamorigNeck_041', head: 'mixamorigHead_042', armL: 'mixamorigLeftArm_10', armR: 'mixamorigRightArm_20' })
    expect(findHeadBone(m)).toBe(m.head)
  })

  it('tells a character facing -Z from its named left and right arms', () => {
    const names = { hips: 'Hips', neck: 'Neck', head: 'Head', armL: 'LeftUpperArm', armR: 'RightUpperArm' }
    expect(guessFacing(skeleton(names))).toBe('+z')
    expect(guessFacing(skeleton(names, { faceZ: -1 }))).toBe('-z')
  })

  it('does not guess the facing from bones whose names say nothing', () => {
    const names = { hips: 'bone_0001', neck: 'bone_0002', head: 'bone_0003', armL: 'bone_0004', armR: 'bone_0005' }
    expect(guessFacing(skeleton(names, { faceZ: -1 }))).toBe('+z')
  })
})

