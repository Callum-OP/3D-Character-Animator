import { describe, it, expect } from 'vitest'
import * as THREE from 'three'
import { FACE_SHAPE_NAMES, computeFaceShapes, computeFaceBoneWeights, faceBonePoses, FACE_BONE_NAMES, findTongue, innerMouthParts, meshIslands, faceMeasures } from '../three/faceRigMath.js'
import { normalizeFaceRigSpec } from '../three/faceRig.js'
import { FACE_PRESETS } from '../three/faceExpressions.js'

// The full ARKit set (52 shapes), and what the ten that complete it do.
const ARKIT_52 = [
  'browDownLeft', 'browDownRight', 'browInnerUp', 'browOuterUpLeft', 'browOuterUpRight', 'cheekPuff', 'cheekSquintLeft',
  'cheekSquintRight', 'eyeBlinkLeft', 'eyeBlinkRight', 'eyeLookDownLeft', 'eyeLookDownRight', 'eyeLookInLeft', 'eyeLookInRight',
  'eyeLookOutLeft', 'eyeLookOutRight', 'eyeLookUpLeft', 'eyeLookUpRight', 'eyeSquintLeft', 'eyeSquintRight', 'eyeWideLeft',
  'eyeWideRight', 'jawForward', 'jawLeft', 'jawOpen', 'jawRight', 'mouthClose', 'mouthDimpleLeft', 'mouthDimpleRight',
  'mouthFrownLeft', 'mouthFrownRight', 'mouthFunnel', 'mouthLeft', 'mouthLowerDownLeft', 'mouthLowerDownRight', 'mouthPressLeft',
  'mouthPressRight', 'mouthPucker', 'mouthRight', 'mouthRollLower', 'mouthRollUpper', 'mouthShrugLower', 'mouthShrugUpper',
  'mouthSmileLeft', 'mouthSmileRight', 'mouthStretchLeft', 'mouthStretchRight', 'mouthUpperUpLeft', 'mouthUpperUpRight',
  'noseSneerLeft', 'noseSneerRight', 'tongueOut',
]

const MARKERS = {
  eye_l: [0.5, 1, 0.2], eye_r: [-0.5, 1, 0.2], lid_l: [0.5, 1.2, 0.25], lid_r: [-0.5, 1.2, 0.25],
  lidlow_l: [0.5, 0.85, 0.25], lidlow_r: [-0.5, 0.85, 0.25], corner_l: [0.8, 1, 0.15], corner_r: [-0.8, 1, 0.15],
  brow_l: [0.55, 1.55, 0.3], brow_r: [-0.55, 1.55, 0.3], mouth_l: [0.4, -0.3, 0.3], mouth_r: [-0.4, -0.3, 0.3],
  nose: [0, 0.3, 0.8], lip_top: [0, -0.22, 0.45], lip_bottom: [0, -0.38, 0.42], chin: [0, -0.95, 0.35], jaw: [0, 0.2, -1.4],
}

// a face sheet (triangulated) plus, inside the mouth, a lower tooth arch and a tongue, each its own piece
function faceWithMouth() {
  const pts = []
  const idx = []
  const step = 0.05
  const nx = 49
  let ny = 0
  for (let y = -1.4; y <= 2.0001; y += step, ny++) {
    for (let k = 0; k < nx; k++) {
      const x = -1.2 + k * step
      pts.push(x, y, 0.4 - 0.25 * x * x)
    }
  }
  for (let j = 0; j < ny - 1; j++) {
    for (let k = 0; k < nx - 1; k++) {
      const a = j * nx + k
      idx.push(a, a + 1, a + nx, a + 1, a + nx + 1, a + nx)
    }
  }
  const addGeo = (g) => {
    const base = pts.length / 3
    pts.push(...g.attributes.position.array)
    for (const v of g.index.array) idx.push(base + v)
    return [base, g.attributes.position.count]
  }
  const tongue = new THREE.BoxGeometry(0.5, 0.1, 0.6, 4, 1, 6).translate(0, -0.42, 0)
  const tongueRange = addGeo(tongue)
  // the arch: a bent strip of thin boxes, as deep as a tooth in the middle
  const arch = []
  for (let k = 0; k <= 8; k++) {
    const a = -1.2 + (2.4 * k) / 8
    arch.push(new THREE.BoxGeometry(0.06, 0.08, 0.05).translate(0.35 * Math.sin(a), -0.36, 0.33 - 0.35 * (1 - Math.cos(a))))
  }
  // weld the boxes into one piece: share a vertex between neighbours by putting them all into one index
  const archBase = pts.length / 3
  for (const g of arch) addGeo(g)
  for (let k = 0; k < arch.length - 1; k++) idx.push(archBase + k * 24, archBase + (k + 1) * 24, archBase + k * 24 + 1)
  return { points: new Float32Array(pts), index: new Uint32Array(idx), tongueRange, archBase, archCount: pts.length / 3 - archBase }
}
function nearest(points, p, from = 0, to = points.length / 3) {
  let best = from
  let bd = Infinity
  for (let i = from; i < to; i++) {
    const d = Math.hypot(points[i * 3] - p[0], points[i * 3 + 1] - p[1], p.length > 2 ? points[i * 3 + 2] - p[2] : 0)
    if (d < bd) {
      bd = d
      best = i
    }
  }
  return best
}
const at = (d, i) => [d[i * 3], d[i * 3 + 1], d[i * 3 + 2]]

describe('ARKit 52', () => {
  const face = faceWithMouth()
  const sheetEnd = face.tongueRange[0]
  const shapes = computeFaceShapes(face.points, MARKERS, { index: face.index })
  const onSheet = (p) => nearest(face.points, p, 0, sheetEnd)

  it('names all 52 ARKit shapes, and makes each one on a face with a tongue', () => {
    expect([...FACE_SHAPE_NAMES].sort()).toEqual([...ARKIT_52].sort())
    for (const name of ARKIT_52.filter((n) => !/^eyeLook(In|Out)/.test(n))) expect(shapes[name], name).toBeTruthy()
  })

  it('every shape the face presets use is one the rigger makes', () => {
    const used = new Set(FACE_PRESETS.flatMap((p) => Object.keys(p.values)))
    for (const name of used) expect(FACE_SHAPE_NAMES, name).toContain(name)
  })

  it('mouthClose brings the lower lip back up while the jaw is open; the chin stays down', () => {
    const lip = onSheet([0, -0.36])
    const chin = onSheet([0, -0.9])
    const open = at(shapes.jawOpen, lip)[1]
    const closed = open + at(shapes.mouthClose, lip)[1]
    expect(open).toBeLessThan(-0.05)
    expect(Math.abs(closed)).toBeLessThan(0.35 * Math.abs(open))
    expect(Math.abs(at(shapes.mouthClose, chin)[1])).toBeLessThan(0.2 * Math.abs(at(shapes.jawOpen, chin)[1]))
    // all along the lips, the corners as well, both lips are back exactly where they were
    for (const x of [-0.4, -0.2, 0, 0.2, 0.4]) {
      for (const y of [-0.24, -0.3, -0.34]) {
        const v = onSheet([x, y])
        for (const k of [0, 1, 2]) expect(at(shapes.jawOpen, v)[k] + at(shapes.mouthClose, v)[k], `${x},${y}`).toBeCloseTo(0, 5)
      }
    }
  })

  it('rolling a lip in takes its edge back into the mouth and leaves the chin and nose', () => {
    expect(at(shapes.mouthRollLower, onSheet([0, -0.33]))[2]).toBeLessThan(-0.02)
    expect(at(shapes.mouthRollUpper, onSheet([0, -0.27]))[2]).toBeLessThan(-0.02)
    expect(at(shapes.mouthRollLower, onSheet([0, -0.9]))).toEqual([0, 0, 0])
    expect(at(shapes.mouthRollUpper, onSheet([0, 0.3]))).toEqual([0, 0, 0])
  })

  it('pressing and dimples stay on their side; shrugs move the right lip', () => {
    const lowL = onSheet([0.2, -0.36])
    const upL = onSheet([0.2, -0.25])
    expect(at(shapes.mouthPressLeft, lowL)[1]).toBeGreaterThan(0.005)
    expect(at(shapes.mouthPressLeft, upL)[1]).toBeLessThan(-0.005)
    expect(Math.abs(at(shapes.mouthPressLeft, onSheet([-0.25, -0.36]))[1])).toBeLessThan(0.002)
    expect(at(shapes.mouthDimpleLeft, onSheet([0.4, -0.3]))[2]).toBeLessThan(-0.03)
    expect(Math.abs(at(shapes.mouthDimpleLeft, onSheet([-0.4, -0.3]))[2])).toBeLessThan(0.002)
    expect(at(shapes.mouthShrugLower, onSheet([0, -0.4]))[1]).toBeGreaterThan(0.03)
    expect(at(shapes.mouthShrugUpper, onSheet([0, -0.25]))[1]).toBeGreaterThan(0.02)
    expect(Math.abs(at(shapes.mouthShrugUpper, onSheet([0, -0.4]))[1])).toBeLessThan(0.01)
  })

  it('finds the tongue (not the tooth arch) and puts it out past the lips', () => {
    const M = faceMeasures(MARKERS)
    const island = meshIslands(face.points, face.index)
    const inner = innerMouthParts(face.points, face.index, MARKERS, M, island)
    const tongue = findTongue(face.points, inner, island, M)
    const [t0, tn] = face.tongueRange
    for (let i = t0; i < t0 + tn; i++) expect(tongue[i]).toBeGreaterThanOrEqual(0)
    for (let i = face.archBase; i < face.archBase + face.archCount; i++) expect(tongue[i]).toBe(-1)
    const tip = nearest(face.points, [0, -0.42, 0.3], t0, t0 + tn)
    const root = nearest(face.points, [0, -0.42, -0.3], t0, t0 + tn)
    expect(face.points[tip * 3 + 2] + at(shapes.tongueOut, tip)[2]).toBeGreaterThan(MARKERS.lip_top[2] + 0.1)
    expect(at(shapes.tongueOut, root)[2]).toBeLessThan(at(shapes.tongueOut, tip)[2])
    expect(at(shapes.tongueOut, face.archBase)).toEqual([0, 0, 0]) // the teeth stay
    expect(at(shapes.tongueOut, onSheet([0, -0.36]))).toEqual([0, 0, 0]) // so does the lip
  })

  it('a made tongue (a generated mouth part) puts itself out too', () => {
    const g = new THREE.SphereGeometry(0.2, 12, 8).scale(1, 0.3, 1.4).translate(0, -0.42, 0)
    const pts = g.attributes.position.array
    const jaw = new Float32Array(pts.length / 3).fill(1)
    const d = computeFaceShapes(pts, MARKERS, { role: 'inner', jawShare: jaw, tongue: true })
    expect(d.tongueOut).toBeTruthy()
    expect(computeFaceShapes(pts, MARKERS, { role: 'inner', jawShare: jaw }).tongueOut).toBeUndefined()
  })

  it('the tongue comes out over the lower lip, not through the chin', () => {
    const M = faceMeasures(MARKERS)
    const flat = M.mouthY - 0.13 * M.U // where a made tongue lies (faceMouth.js tonguePart)
    const g = new THREE.SphereGeometry(0.2, 12, 8, 0, Math.PI * 2, 0, Math.PI / 2).scale(1, 0.35, 1.4).translate(0, flat, 0)
    const pts = g.attributes.position.array
    const d = computeFaceShapes(pts, MARKERS, { role: 'inner', jawShare: new Float32Array(pts.length / 3).fill(1), tongue: true }).tongueOut
    let crossing = 0
    for (let i = 0; i < pts.length; i += 3) {
      const z = pts[i + 2] + d[i + 2]
      if (z < M.mouthC[2] - 0.1 * M.U || z > M.mouthC[2] + 0.05 * M.U) continue
      crossing++
      expect(pts[i + 1] + d[i + 1]).toBeGreaterThan(M.mouthY - 0.01)
    }
    expect(crossing).toBeGreaterThan(0)
  })

  it('face bones: a tongue bone on the jaw, and a pose for every shape', () => {
    const poses = faceBonePoses(MARKERS)
    for (const name of ARKIT_52) expect(poses[name], name).toBeTruthy()
    expect(Object.keys(poses.tongueOut)).toEqual(['Face_Tongue'])
    const K = FACE_BONE_NAMES.length
    const T = FACE_BONE_NAMES.indexOf('Face_Tongue')
    const { weights } = computeFaceBoneWeights(face.points, MARKERS, { index: face.index })
    const tip = nearest(face.points, [0, -0.42, 0.3], face.tongueRange[0], face.tongueRange[0] + face.tongueRange[1])
    expect(weights[tip * K + T]).toBeGreaterThan(0.9)
    expect(weights[face.archBase * K + T]).toBe(0)
  })
})

import { openEdgeLoops, refineMarkersFromSkin, lashesFollowLids, faceEyePivots, faceBoneLayout } from '../three/faceRigMath.js'

// A flat face grid with holes cut out: two eye openings and a mouth slit, all where `holes` says.
function holedFace(holes) {
  const pts = []
  const idx = []
  const step = 0.05
  const nx = 49
  const ny = 69
  for (let j = 0; j < ny; j++) for (let k = 0; k < nx; k++) pts.push(-1.2 + k * step, -1.4 + j * step, 0.4)
  for (let j = 0; j < ny - 1; j++) {
    for (let k = 0; k < nx - 1; k++) {
      const x = -1.2 + (k + 0.5) * step
      const y = -1.4 + (j + 0.5) * step
      if (holes.some((h) => ((x - h.x) / h.w) ** 2 + ((y - h.y) / h.h) ** 2 < 1)) continue
      const a = j * nx + k
      idx.push(a, a + 1, a + nx + 1, a, a + nx + 1, a + nx)
    }
  }
  return { points: new Float32Array(pts), index: new Uint32Array(idx) }
}

describe('Face Rigger: markers from the openings in the skin', () => {
  const holes = [
    { x: 0.5, y: 1.02, w: 0.26, h: 0.1 },
    { x: -0.5, y: 1.02, w: 0.26, h: 0.1 },
    { x: 0, y: -0.3, w: 0.36, h: 0.04 },
  ]
  it('finds each hole as one loop with its rim in order', () => {
    const { points, index } = holedFace(holes)
    const loops = openEdgeLoops(points, index)
    // the three holes and the grid's outer edge
    expect(loops).toHaveLength(4)
    for (const l of loops) {
      expect(l.cycle).not.toBeNull()
      expect(l.cycle).toHaveLength(l.verts.length)
      // each step round the rim is to a neighbouring grid point
      for (let k = 0; k < l.cycle.length; k++) {
        const a = l.cycle[k]
        const b = l.cycle[(k + 1) % l.cycle.length]
        expect(Math.hypot(points[a * 3] - points[b * 3], points[a * 3 + 1] - points[b * 3 + 1])).toBeLessThan(0.051 * Math.SQRT2)
      }
    }
  })
  it('moves the lids and mouth corners onto the holes', () => {
    const { points, index } = holedFace(holes)
    // markers a little off: corners too narrow, lids too far open
    const off = { ...MARKERS, mouth_l: [0.3, -0.27, 0.4], mouth_r: [-0.3, -0.27, 0.4], lid_l: [0.5, 1.25, 0.4], lid_r: [-0.5, 1.25, 0.4] }
    const { markers } = refineMarkersFromSkin(off, [{ points, index }])
    expect(Math.abs(markers.mouth_l[0] - 0.36)).toBeLessThan(0.06)
    expect(Math.abs(markers.mouth_r[0] + 0.36)).toBeLessThan(0.06)
    expect(Math.abs(markers.mouth_l[1] + 0.3)).toBeLessThanOrEqual(0.051) // (one grid step)
    expect(Math.abs(markers.lid_l[1] - 1.12)).toBeLessThan(0.05)
    expect(markers.lidlow_l[1]).toBeLessThan(markers.lid_l[1])
    // mirrored
    expect(markers.lid_r[1]).toBeCloseTo(markers.lid_l[1])
  })
})

describe('Eyelids, lashes and eyes that are not balls', () => {
  // the skin round one eye: a grid over an eyeball with an oval hole in it
  function lidSkin() {
    const e = faceMeasures(MARKERS).eyes.l
    const pts = []
    const index = []
    const R = 14
    const S = 48
    for (let r = 0; r <= R; r++) {
      for (let k = 0; k < S; k++) {
        const a = (k / S) * Math.PI * 2
        const x = Math.cos(a) * e.rx * (1 + r * 0.06)
        const y = Math.sin(a) * (Math.sin(a) > 0 ? e.ry : e.ryLow) * (1 + r * 0.12)
        pts.push(e.centre[0] + x, e.centre[1] + y, e.ball[2] + Math.sqrt(Math.max(0.01, (e.r * 1.03) ** 2 - x * x - y * y)))
      }
    }
    for (let r = 0; r < R; r++) for (let k = 0; k < S; k++) {
      const a = r * S + k
      const b = r * S + ((k + 1) % S)
      index.push(a, a + S, b, b, a + S, b + S)
    }
    return { points: new Float32Array(pts), index: new Uint32Array(index), e }
  }

  it('lays the upper lashes along the closed lid, in front of the skin', () => {
    const { points, index, e } = lidSkin()
    const N = 20
    const pts = []
    const idx = []
    for (let k = 0; k <= N; k++) { // a thin band on the upper lid's edge
      const x = (k / N * 2 - 1) * 0.9 * e.rx
      const y = e.ry * Math.sqrt(1 - (x / e.rx) ** 2)
      for (const h of [0, 0.05]) pts.push(e.centre[0] + x, e.centre[1] + y + h, e.ball[2] + Math.sqrt(Math.max(0.01, (e.r * 1.03) ** 2 - x * x - y * y)) + 0.01)
      if (k) idx.push(2 * k - 2, 2 * k, 2 * k - 1, 2 * k - 1, 2 * k, 2 * k + 1)
    }
    const lash = new Float32Array(pts)
    const lashIndex = new Uint32Array(idx)
    const skin = computeFaceShapes(points, MARKERS, { shapes: ['eyeBlinkLeft'], index })
    const d = computeFaceShapes(lash, MARKERS, { shapes: ['eyeBlinkLeft'], index: lashIndex, role: 'lash' })
    lashesFollowLids(lash, lashIndex, d, MARKERS, [{ points, index, shapes: skin }])
    const moved = lash.map((v, i) => v + d.eyeBlinkLeft[i])
    const lid = points.map((v, i) => v + skin.eyeBlinkLeft[i])
    for (let k = 3; k <= N - 3; k++) {
      const [x, y, z] = moved.subarray(k * 6, k * 6 + 3)
      let edge = Infinity // the closed upper lid's lowest point about here
      let front = -Infinity
      for (let i = 0; i < 48 * 15; i++) {
        if (points[i * 3 + 1] <= e.centre[1] || Math.abs(lid[i * 3] - x) > 0.05) continue
        edge = Math.min(edge, lid[i * 3 + 1])
        if (Math.abs(lid[i * 3 + 1] - y) < 0.03) front = Math.max(front, lid[i * 3 + 2])
      }
      expect(Math.abs(y - edge)).toBeLessThan(0.06)
      expect(z).toBeGreaterThan(front - 0.02)
    }
  })

  it('draws a flat eye back under a closing lid, and leaves a real eyeball where it is', () => {
    const e = faceMeasures(MARKERS).eyes.l
    const disc = new THREE.CircleGeometry(0.15, 16).translate(e.centre[0], e.centre[1], e.centre[2] + 0.05)
    const flat = computeFaceShapes(disc.attributes.position.array, MARKERS, { shapes: ['eyeBlinkLeft'], index: disc.index.array, role: 'eye' })
    expect(flat.eyeBlinkLeft[2]).toBeLessThan(0)
    const ball = new THREE.SphereGeometry(e.r, 24, 16).translate(...e.ball)
    const row = { points: ball.attributes.position.array, index: ball.index.array, role: 'eye' }
    const real = computeFaceShapes(row.points, MARKERS, { shapes: ['eyeBlinkLeft'], index: row.index, role: 'eye', eyePivots: faceEyePivots([row], MARKERS) })
    expect(real.eyeBlinkLeft).toBeUndefined()
  })

  it('keeps the bone pivots of rigs saved by older versions', () => {
    const flatEyes = { ...faceEyePivots([], MARKERS) }
    const old = faceBoneLayout(MARKERS, flatEyes, { version: 1 })
    const now = faceBoneLayout(MARKERS, flatEyes)
    const e = faceMeasures(MARKERS).eyes.l
    expect(old.Face_Eye_L.pivot).toEqual(e.ball)
    expect(now.Face_Eye_L.pivot[2]).toBeLessThan(e.ball[2] - 1)
    expect(old.Face_Tongue.pivot[2]).toBeCloseTo(old.Face_Tongue.tip[2])
    expect(normalizeFaceRigSpec({ version: 1 }).version).toBe(1)
    expect(normalizeFaceRigSpec({}).version).toBe(2)
  })
})
