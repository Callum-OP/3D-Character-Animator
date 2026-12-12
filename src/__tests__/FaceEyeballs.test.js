import { describe, it, expect } from 'vitest'
import * as THREE from 'three'
import { eyeballParts, eyeballIslands, computeFaceShapes, computeFaceBoneWeights, faceMeasures, FACE_BONES } from '../three/faceRigMath.js'
import { faceMeshCandidates } from '../three/faceRig.js'

// A face 1 unit between the eyes, looking down +Z. The eye opening: 0.3 out to the corner, 0.2 up, 0.15 down, so the
// eyeball guessed from it has radius 0.375 and its middle at z = 0.2 - 0.375.
const MARKERS = {
  eye_l: [0.5, 1, 0.2], eye_r: [-0.5, 1, 0.2],
  lid_l: [0.5, 1.2, 0.25], lid_r: [-0.5, 1.2, 0.25],
  lidlow_l: [0.5, 0.85, 0.25], lidlow_r: [-0.5, 0.85, 0.25],
  corner_l: [0.8, 1, 0.15], corner_r: [-0.8, 1, 0.15],
  brow_l: [0.55, 1.55, 0.3], brow_r: [-0.55, 1.55, 0.3],
  mouth_l: [0.4, -0.3, 0.3], mouth_r: [-0.4, -0.3, 0.3],
  nose: [0, 0.3, 0.8], lip_top: [0, -0.22, 0.45], lip_bottom: [0, -0.38, 0.42],
  chin: [0, -0.95, 0.35], jaw: [0, 0.2, -1.4],
}

// Loose pieces joined into one mesh: { points, index, pieces: [[first vertex, count]] }
function mesh(...geos) {
  const pts = []
  const idx = []
  const pieces = []
  for (const g of geos) {
    const base = pts.length / 3
    const p = g.attributes.position
    for (let i = 0; i < p.count; i++) pts.push(p.getX(i), p.getY(i), p.getZ(i))
    for (const i of g.index.array) idx.push(base + i)
    pieces.push([base, p.count])
  }
  return { points: new Float32Array(pts), index: new Uint32Array(idx), pieces }
}
const ball = (c, r, squash = [1, 1, 1]) => new THREE.SphereGeometry(r, 20, 14).scale(...squash).translate(...c)
const sheet = (w, h, z, cx = 0, cy = 0.3) => new THREE.PlaneGeometry(w, h, 40, 40).translate(cx, cy, z)
const strip = (c) => new THREE.BoxGeometry(0.5, 0.12, 0.02).translate(...c)
const range = ([first, count]) => Array.from({ length: count }, (_, k) => first + k)

describe('eyeballs inside the face mesh', () => {
  it('finds a whole eyeball bigger than the eye opening suggests, and not a flat strip lying over the eye', () => {
    const m = mesh(sheet(3, 3, 0.6), ball([0.5, 1, -0.06], 0.6), strip([0.5, 1, 0.25]))
    const { part, radius } = eyeballParts(m.points, m.index, MARKERS)
    expect(range(m.pieces[1]).every((i) => part[i] === 0)).toBe(true) // the left eye
    expect(range(m.pieces[0]).some((i) => part[i] >= 0)).toBe(false)
    expect(range(m.pieces[2]).some((i) => part[i] >= 0)).toBe(false)
    expect(radius.l).toBeCloseTo(0.6, 1) // front to back
  })

  it('places the eyes from a pair of eyeballs in the face mesh, and only from a pair', () => {
    const both = mesh(sheet(3, 3, 0.6), ball([0.45, 0.95, 0], 0.3), ball([-0.45, 0.95, 0], 0.3))
    const found = eyeballIslands(both.points, both.index, MARKERS)
    expect(found.verts.size).toBe(both.pieces[1][1] + both.pieces[2][1])
    const one = mesh(sheet(3, 3, 0.6), ball([0.45, 0.95, 0], 0.3))
    expect(eyeballIslands(one.points, one.index, MARKERS)).toBeNull()
  })

  it('turns a squashed eyeball within its own shape, so it never pokes out through the lids', () => {
    const c = [0.5, 1, -0.1]
    const a = [0.4, 0.4, 0.25]
    const m = mesh(ball(c, 1, a))
    const d = computeFaceShapes(m.points, MARKERS, { index: m.index, shapes: ['eyeLookOutLeft'] }).eyeLookOutLeft
    let moved = 0
    let off = 0
    for (let i = 0; i < m.points.length / 3; i++) {
      const p = [0, 1, 2].map((k) => m.points[i * 3 + k] + d[i * 3 + k])
      moved = Math.max(moved, Math.hypot(d[i * 3], d[i * 3 + 1], d[i * 3 + 2]))
      off = Math.max(off, Math.abs(Math.hypot(...p.map((v, k) => (v - c[k]) / a[k])) - 1))
    }
    expect(moved).toBeGreaterThan(0.05)
    expect(off).toBeLessThan(0.02) // still on the same egg shape
  })
})

describe('closing lids', () => {
  it('stop a little past the other lid, even when the skin stands well off the eyeball', () => {
    // round cartoon eyes: the lid skin is 0.3 in front of the eye, far off the ball guessed behind it
    const pts = []
    for (let y = 0.6; y <= 1.6; y += 0.02) for (let x = 0.25; x <= 0.75; x += 0.05) pts.push(x, y, 0.5)
    const points = new Float32Array(pts)
    const d = computeFaceShapes(points, MARKERS, { shapes: ['eyeBlinkLeft'] }).eyeBlinkLeft
    const e = faceMeasures(MARKERS).eyes.l
    const floor = e.centre[1] - e.ryLow - 0.15 * (e.ry + e.ryLow)
    let lowest = Infinity
    for (let i = 0; i < points.length / 3; i++) {
      if (points[i * 3 + 1] <= e.centre[1]) continue // the upper lid
      lowest = Math.min(lowest, points[i * 3 + 1] + d[i * 3 + 1])
    }
    expect(lowest).toBeLessThan(e.centre[1]) // it closes …
    expect(lowest).toBeGreaterThan(floor - 1e-6) // … and stops there
  })
})

describe('choosing the face mesh', () => {
  function part(name, material, cols, rows, y) {
    const geo = new THREE.PlaneGeometry(1, 1, cols, rows).translate(0, y, 0)
    const n = geo.attributes.position.count
    geo.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(new Uint16Array(n * 4), 4))
    geo.setAttribute('skinWeight', new THREE.Float32BufferAttribute(new Float32Array(n * 4).map((_, k) => (k % 4 ? 0 : 1)), 4))
    const m = new THREE.SkinnedMesh(geo, new THREE.MeshStandardMaterial({ name: material }))
    m.name = name
    return m
  }
  it('skips hair whose only material says so, even with more of the head than the face; keeps small brows in a hair material', () => {
    const root = new THREE.Group()
    const head = new THREE.Bone()
    head.name = 'Head'
    root.add(head)
    const face = part('Object_13', 'MI_F_RoseDust_Head', 20, 20, 1.7)
    const hair = part('Object_11', 'MI_F_RoseDust_FaceAcc', 30, 30, 1.8)
    const brows = part('Object_15', 'Brown Hair', 3, 2, 1.9)
    for (const m of [face, hair, brows]) root.add(m)
    root.updateMatrixWorld(true)
    for (const m of [face, hair, brows]) m.bind(new THREE.Skeleton([head]))
    const rows = faceMeshCandidates({ root, meshes: [face, hair, brows], bones: [head] })
    expect(rows.map((r) => r.likely)).toEqual([true, false, true])
  })
})

describe('flat eyes (no eyeball behind them)', () => {
  // the left eye as flat pieces: a white as wide as the eye opening, and an iris over it
  const disc = (r, z) => new THREE.CircleGeometry(r, 24).translate(0.5, 1, z)
  const m = mesh(disc(0.3, 0.18), disc(0.12, 0.19))
  const white = range(m.pieces[0])
  const iris = range(m.pieces[1])

  it('slide the iris across, keeping its depth, and leave the white where it is', () => {
    const d = computeFaceShapes(m.points, MARKERS, { index: m.index, role: 'eye', shapes: ['eyeLookOutLeft', 'eyeLookUpLeft'] })
    for (const i of white) expect(Math.hypot(d.eyeLookOutLeft[i * 3], d.eyeLookOutLeft[i * 3 + 1], d.eyeLookOutLeft[i * 3 + 2])).toBe(0)
    const out = d.eyeLookOutLeft
    const up = d.eyeLookUpLeft
    for (const i of iris) {
      expect(out[i * 3]).toBeGreaterThan(0.03) // out to the left, all by the same amount …
      expect(out[i * 3]).toBeCloseTo(out[iris[0] * 3], 6)
      expect(out[i * 3 + 2]).toBe(0) // … without swinging its edges out of the face
      expect(up[i * 3 + 1]).toBeGreaterThan(0.03)
      expect(up[i * 3 + 2]).toBe(0)
    }
  })

  it('weight the iris to the eye bone and leave the white with the head', () => {
    const { weights } = computeFaceBoneWeights(m.points, MARKERS, { index: m.index, role: 'eye' })
    const K = FACE_BONES.length
    const eye = FACE_BONES.findIndex((b) => b.name === 'Face_Eye_L')
    for (const i of white) expect(weights[i * K + eye]).toBe(0)
    for (const i of iris) expect(weights[i * K + eye]).toBe(1)
  })
})
