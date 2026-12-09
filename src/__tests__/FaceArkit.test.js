import { describe, it, expect } from 'vitest'
import * as THREE from 'three'
import { FACE_SHAPE_NAMES, computeFaceShapes, computeFaceBoneWeights, faceBonePoses, FACE_BONE_NAMES, findTongue, innerMouthParts, meshIslands, faceMeasures } from '../three/faceRigMath.js'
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
    expect(at(shapes.mouthClose, onSheet([0, -0.24]))[1]).toBeLessThan(0) // the upper lip meets it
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

import { openEdgeLoops, refineMarkersFromSkin } from '../three/faceRigMath.js'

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
