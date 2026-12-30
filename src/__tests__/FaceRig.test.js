import { describe, it, expect } from 'vitest'
import * as THREE from 'three'
import {
  FACE_MARKER_IDS, FACE_SHAPE_NAMES, ESSENTIAL_SHAPE_NAMES, computeFaceShapes, computeFaceShapesMixed, detectFaceMarkers, validateFaceMarkers,
  enforceFaceMirror, moveFaceMarker, guessFaceMarkers, vertexNormals,
} from '../three/faceRigMath.js'
import { canonicalShapeName, resolveExpression, captureCanonical, FACE_PRESETS, faceThumbShape } from '../three/faceExpressions.js'
import { buildFaceRig, removeFaceRig, getFaceRigData, restoreFaceRig, sampleMesh, withRestPose, faceMeshCandidates, autoFindFace } from '../three/faceRig.js'

// A face 1 unit between the eyes, looking down +Z.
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

// A curved sheet of points across the front of that face.
function faceSheet(step = 0.05) {
  const pts = []
  for (let y = -1.4; y <= 2.0001; y += step) {
    for (let x = -1.2; x <= 1.2001; x += step) pts.push(x, y, 0.4 - 0.25 * x * x)
  }
  return new Float32Array(pts)
}
function nearest(points, p) {
  let best = 0
  let bd = Infinity
  for (let i = 0; i < points.length / 3; i++) {
    const d = Math.hypot(points[i * 3] - p[0], points[i * 3 + 1] - p[1])
    if (d < bd) {
      bd = d
      best = i
    }
  }
  return best
}
const at = (d, i) => [d[i * 3], d[i * 3 + 1], d[i * 3 + 2]]
const noEyeTurn = (n) => !/^eyeLook(In|Out)/.test(n) && n !== 'tongueOut' // a sheet has no eyeballs and no tongue
const ESSENTIAL_NO_EYES = ESSENTIAL_SHAPE_NAMES.filter(noEyeTurn)

describe('Face Rigger markers', () => {
  it('the example markers are valid, and mirroring keeps them valid', () => {
    expect(validateFaceMarkers(MARKERS)).toEqual([])
    const moved = moveFaceMarker(MARKERS, 'eye_l', { x: 0.6, y: 1.05 }, { mirror: true, axisX: 0 })
    expect(moved.eye_r[0]).toBeCloseTo(-0.6)
    expect(moved.eye_r[1]).toBeCloseTo(1.05)
    const centred = moveFaceMarker(MARKERS, 'nose', { x: 0.3 }, { mirror: true, axisX: 0 })
    expect(centred.nose[0]).toBe(0)
    expect(validateFaceMarkers(enforceFaceMirror(MARKERS, 0))).toEqual([])
  })
  it('catches swapped eyes and a jaw hinge in front of the chin', () => {
    const bad = { ...MARKERS, eye_l: MARKERS.eye_r, eye_r: MARKERS.eye_l, jaw: [0, 0.2, 1] }
    const problems = validateFaceMarkers(bad)
    expect(problems.some((p) => /left eye/i.test(p))).toBe(true)
    expect(problems.some((p) => /jaw hinge/i.test(p))).toBe(true)
  })
  it('guesses valid markers from a head box', () => {
    expect(validateFaceMarkers(guessFaceMarkers({ min: [-1, 0, -1], max: [1, 2.4, 1] }))).toEqual([])
  })
})

describe('Face Rigger shapes', () => {
  const pts = faceSheet()
  const shapes = computeFaceShapes(pts, MARKERS)

  it('makes every shape, and the essential set is a subset', () => {
    // a sheet has no eyeballs to turn, so looking left / right has nothing to move (up / down still moves the lids)
    for (const name of FACE_SHAPE_NAMES.filter(noEyeTurn)) expect(shapes[name], name).toBeTruthy()
    expect(shapes.eyeLookInLeft).toBeUndefined()
    expect(ESSENTIAL_SHAPE_NAMES.every((n) => FACE_SHAPE_NAMES.includes(n))).toBe(true)
    const few = computeFaceShapes(pts, MARKERS, { shapes: ['jawOpen'] })
    expect(Object.keys(few)).toEqual(['jawOpen'])
  })

  it('jawOpen drops the chin and lower lip but leaves the upper lip and forehead', () => {
    const d = shapes.jawOpen
    expect(at(d, nearest(pts, [0, -0.9]))[1]).toBeLessThan(-0.2)
    expect(at(d, nearest(pts, [0, -0.45]))[1]).toBeLessThan(-0.1)
    expect(Math.abs(at(d, nearest(pts, [0, -0.1]))[1])).toBeLessThan(0.02)
    expect(at(d, nearest(pts, [0, 1.8]))).toEqual([0, 0, 0])
  })

  it('one-sided shapes stay on their side', () => {
    const smile = shapes.mouthSmileLeft
    expect(at(smile, nearest(pts, MARKERS.mouth_l))[1]).toBeGreaterThan(0.1)
    expect(Math.abs(at(smile, nearest(pts, MARKERS.mouth_r))[1])).toBeLessThan(0.005)
    const blink = shapes.eyeBlinkLeft
    const upperLid = nearest(pts, [0.5, 1.18])
    expect(at(blink, upperLid)[1]).toBeLessThan(-0.05)
    expect(at(blink, nearest(pts, [-0.5, 1.18]))).toEqual([0, 0, 0])
    // the eye itself (middle of the opening) does not move with the lid
    expect(Math.abs(at(blink, nearest(pts, [0.5, 1.0]))[1])).toBeLessThan(0.02)
  })

  it('brows go up and down; wide eyes lift the lid', () => {
    expect(at(shapes.browInnerUp, nearest(pts, [0.25, 1.6]))[1]).toBeGreaterThan(0.05)
    expect(at(shapes.browDownRight, nearest(pts, [-0.4, 1.55]))[1]).toBeLessThan(-0.03)
    expect(at(shapes.eyeWideLeft, nearest(pts, [0.5, 1.22]))[1]).toBeGreaterThan(0.02)
  })

  it('strength scales the movement', () => {
    const half = computeFaceShapes(pts, MARKERS, { shapes: ['jawOpen'], strength: 0.5 }).jawOpen
    const i = nearest(pts, [0, -0.9])
    expect(half[i * 3 + 1]).toBeCloseTo(shapes.jawOpen[i * 3 + 1] / 2, 5)
  })
})

// A rough head: an ellipsoid with a nose, dips for the eyes and a slit for the mouth.
function headCloud() {
  const pts = []
  for (let a = 0; a < 140; a++) {
    for (let b = 1; b < 120; b++) {
      const th = (a / 140) * Math.PI * 2
      const ph = (b / 120) * Math.PI
      let x = Math.sin(ph) * Math.sin(th) * 0.8
      const y = Math.cos(ph) * 1.2 + 1.2
      let z = Math.sin(ph) * Math.cos(th) * 0.9
      if (z > 0) {
        const bump = (cx, cy, r, h) => h * Math.max(0, 1 - Math.hypot(x - cx, y - cy) / r)
        z += bump(0, 1.0, 0.18, 0.25) // nose
        z -= bump(0.28, 1.45, 0.14, 0.12) + bump(-0.28, 1.45, 0.14, 0.12) // eye sockets
        z -= bump(0, 0.62, 0.05, 0.05) // mouth slit
        x *= 1
      }
      pts.push(x, y, z)
    }
  }
  return new Float32Array(pts)
}

describe('Face Rigger detection', () => {
  it('finds a face on a simple head and places valid markers', () => {
    const { markers, axisX } = detectFaceMarkers(headCloud())
    expect(Math.abs(axisX)).toBeLessThan(0.05)
    expect(markers.nose[1]).toBeGreaterThan(0.85)
    expect(markers.nose[1]).toBeLessThan(1.15)
    expect(markers.eye_l[0]).toBeGreaterThan(0)
    expect(markers.eye_r[0]).toBeLessThan(0)
    expect(markers.eye_l[1]).toBeGreaterThan(markers.nose[1])
    expect(validateFaceMarkers(markers)).toEqual([])
    for (const id of FACE_MARKER_IDS) expect(markers[id].every(Number.isFinite)).toBe(true)
  })
})

describe('Expression names', () => {
  it('reads ARKit, Character Creator, Blender, VRM and VRoid names', () => {
    expect(canonicalShapeName('eyeBlinkLeft')).toBe('eyeBlinkLeft')
    expect(canonicalShapeName('Eye_Blink_L')).toBe('eyeBlinkLeft')
    expect(canonicalShapeName('eyeBlink.R')).toBe('eyeBlinkRight')
    expect(canonicalShapeName('blendShape1.mouthSmileRight')).toBe('mouthSmileRight')
    expect(canonicalShapeName('blinkLeft')).toBe('eyeBlinkLeft')
    expect(canonicalShapeName('Blink')).toBe('eyeBlink:both')
    expect(canonicalShapeName('Fcl_EYE_Close_R')).toBe('eyeBlinkRight')
    expect(canonicalShapeName('Fcl_ALL_Joy')).toBe('expr:happy')
    expect(canonicalShapeName('mouthLeft')).toBe('mouthLeft')
    expect(canonicalShapeName('jawRight')).toBe('jawRight')
    expect(canonicalShapeName('Jaw_Open')).toBe('jawOpen')
    expect(canonicalShapeName('Brow_Raise_Inner_L')).toBe('browInnerUp:L')
    expect(canonicalShapeName('Belly_Fat')).toBeNull()
  })
  it('resolves a preset onto differently named keys', () => {
    const smile = FACE_PRESETS.find((p) => p.id === 'smile')
    const cc = resolveExpression(smile.values, ['Mouth_Smile_L', 'Mouth_Smile_R', 'Eye_Blink_L'])
    expect(cc.values.get('Mouth_Smile_L')).toBeCloseTo(0.75)
    expect(cc.values.has('Eye_Blink_L')).toBe(false)
    const oneBlink = resolveExpression({ eyeBlinkLeft: 1, eyeBlinkRight: 0.5 }, ['Blink'])
    expect(oneBlink.values.get('Blink')).toBeCloseTo(0.75)
    const split = resolveExpression({ browInnerUp: 0.8 }, ['Brow_Raise_Inner_L', 'Brow_Raise_Inner_R'])
    expect(split.values.get('Brow_Raise_Inner_R')).toBeCloseTo(0.8)
    const vrm = resolveExpression(smile.values, ['happy', 'aa', 'blink'], { whole: smile.whole })
    expect(vrm.values.get('happy')).toBeCloseTo(0.7)
  })
  it('captures values back to canonical names', () => {
    const { values, raw } = captureCanonical(new Map([['Eye_Blink_L', 0.5], ['Blink', 0], ['Custom', 0.3], ['Brow_Raise_Inner_R', 0.4]]))
    expect(values).toEqual({ eyeBlinkLeft: 0.5, browInnerUp: 0.4 })
    expect(raw).toEqual({ Custom: 0.3 })
  })
  it('every preset only uses known names, and draws a face', () => {
    for (const p of FACE_PRESETS) {
      for (const k of Object.keys(p.values)) expect(canonicalShapeName(k), `${p.id}: ${k}`).toBe(k)
      const f = faceThumbShape(p.values)
      expect(Number.isFinite(f.mouth.open)).toBe(true)
    }
    expect(faceThumbShape({ eyeBlinkLeft: 1 }).eyes.L).toBeLessThan(0.1)
  })
})

// ---- On real three.js meshes ----

function sheetGeometry() {
  // big enough to cover the whole face even after the skinned test's bind transform shrinks it
  const g = new THREE.PlaneGeometry(3.6, 4.4, 72, 88)
  g.translate(0, 0.3, 0.3)
  return g
}

function staticModel() {
  const mesh = new THREE.Mesh(sheetGeometry(), new THREE.MeshStandardMaterial())
  mesh.name = 'Face'
  const root = new THREE.Group()
  root.add(mesh)
  root.position.set(3, 0, -2)
  root.rotation.y = 0.4 // the character can stand anywhere: face space is root-local
  root.updateMatrixWorld(true)
  return { root, meshes: [mesh], bones: [] }
}

function skinnedModel() {
  const geo = sheetGeometry()
  const n = geo.attributes.position.count
  geo.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(new Uint16Array(n * 4), 4))
  const w = new Float32Array(n * 4)
  for (let i = 0; i < n; i++) w[i * 4] = 1
  geo.setAttribute('skinWeight', new THREE.Float32BufferAttribute(w, 4))
  const root = new THREE.Group()
  const hip = new THREE.Bone()
  hip.name = 'Hips'
  const head = new THREE.Bone()
  head.name = 'Head'
  head.position.set(0, 0.5, 0)
  hip.add(head)
  root.add(hip)
  // bind with the head scaled and turned, so geometry space ≠ face space
  head.rotation.set(0.15, -0.1, 0.05)
  head.scale.setScalar(1.3)
  root.updateMatrixWorld(true)
  const mesh = new THREE.SkinnedMesh(geo, new THREE.MeshStandardMaterial())
  mesh.name = 'Head_Mesh'
  mesh.position.set(0.1, 0.2, 0)
  root.add(mesh)
  root.updateMatrixWorld(true)
  const skeleton = new THREE.Skeleton([head, hip])
  mesh.bind(skeleton)
  // now move the bone: the face should still be read the same way through the skin transform
  head.rotation.set(0, 0, 0)
  head.scale.setScalar(1)
  root.updateMatrixWorld(true)
  const model = { root, meshes: [mesh], bones: [hip, head] }
  return model
}

function shownFacePoint(model, mesh, i) {
  const v = new THREE.Vector3()
  mesh.getVertexPosition(i, v)
  v.applyMatrix4(mesh.matrixWorld)
  return v.applyMatrix4(new THREE.Matrix4().copy(model.root.matrixWorld).invert())
}

describe('Face Rigger on meshes', () => {
  for (const [label, make] of [['static mesh', staticModel], ['skinned mesh', skinnedModel]]) {
    it(`adds shape keys whose movement on screen matches the plan (${label})`, () => {
      const model = make()
      const mesh = model.meshes[0]
      const spec = { facing: '+z', markers: MARKERS, meshIndices: [0], shapeSet: 'essential', strength: 1, expressions: false }
      const res = buildFaceRig(model, spec)
      expect(res.added).toBe(ESSENTIAL_NO_EYES.length)
      expect(mesh.morphTargetDictionary.jawOpen).toBe(0)
      expect(mesh.morphTargetInfluences).toHaveLength(ESSENTIAL_NO_EYES.length)

      const { points } = withRestPose(model, () => sampleMesh(model, mesh, '+z'))
      const planned = computeFaceShapes(points, MARKERS, { shapes: ['jawOpen'] }).jawOpen
      const i = nearest(points, [0, -0.9])
      const before = shownFacePoint(model, mesh, i)
      mesh.morphTargetInfluences[mesh.morphTargetDictionary.jawOpen] = 1
      const after = shownFacePoint(model, mesh, i)
      expect(after.x - before.x).toBeCloseTo(planned[i * 3], 4)
      expect(after.y - before.y).toBeCloseTo(planned[i * 3 + 1], 4)
      expect(after.z - before.z).toBeCloseTo(planned[i * 3 + 2], 4)
      expect(before.toArray().map((v, k) => v - points[i * 3 + k]).every((v) => Math.abs(v) < 1e-4)).toBe(true)

      // save → remove → restore gives the same keys back, and the influence the user had set survives a rebuild
      const data = getFaceRigData(model)
      buildFaceRig(model, data)
      expect(mesh.morphTargetInfluences[mesh.morphTargetDictionary.jawOpen]).toBe(1)
      expect(removeFaceRig(model)).toBe(true)
      expect(mesh.geometry.morphAttributes.position).toBeUndefined()
      expect(mesh.morphTargetInfluences).toHaveLength(0)
      expect(restoreFaceRig(model, data)).toBeNull()
      expect(Object.keys(mesh.morphTargetDictionary)).toHaveLength(ESSENTIAL_NO_EYES.length)
    })
  }

  it('keeps the model’s own shape keys and skips names it already has', () => {
    const model = staticModel()
    const mesh = model.meshes[0]
    const geo = mesh.geometry
    const own = new THREE.Float32BufferAttribute(new Float32Array(geo.attributes.position.count * 3), 3)
    own.name = 'jawOpen'
    geo.morphAttributes.position = [own]
    geo.morphAttributes.normal = [new THREE.Float32BufferAttribute(new Float32Array(geo.attributes.position.count * 3), 3)]
    geo.morphTargetsRelative = true
    mesh.updateMorphTargets()
    const influences = mesh.morphTargetInfluences
    const res = buildFaceRig(model, { markers: MARKERS, meshIndices: [0], shapeSet: 'essential', expressions: false })
    expect(res.skipped).toEqual(['jawOpen'])
    expect(mesh.morphTargetInfluences).toBe(influences) // same array: animation bindings keep working
    expect(geo.morphAttributes.normal).toHaveLength(geo.morphAttributes.position.length)
    removeFaceRig(model)
    expect(geo.morphAttributes.position.map((a) => a.name)).toEqual(['jawOpen'])
    expect(mesh.morphTargetDictionary).toEqual({ jawOpen: 0 })
  })

  it('finds the face mesh by the head bone and skips hair', () => {
    const model = skinnedModel()
    const hair = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshBasicMaterial())
    hair.name = 'Hair'
    hair.position.y = 3
    model.root.add(hair)
    model.meshes.push(hair)
    model.root.updateMatrixWorld(true)
    const rows = faceMeshCandidates(model)
    expect(rows[0].likely).toBe(true)
    expect(rows[1].likely).toBe(false)
    const found = autoFindFace(model, '+z')
    expect(found.meshIndices).toEqual([0])
    for (const id of FACE_MARKER_IDS) expect(found.markers[id].every(Number.isFinite)).toBe(true)
  })

  it('takes along eyes and a mouth that a poor rig bound to another bone', () => {
    const model = skinnedModel()
    const face = model.meshes[0]
    const add = (name, y) => {
      const geo = new THREE.SphereGeometry(0.05, 8, 6)
      const n = geo.attributes.position.count
      const box = new THREE.Box3().setFromObject(model.root)
      geo.translate(0, box.min.y + (box.max.y - box.min.y) * y - face.position.y, 0)
      geo.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(new Uint16Array(n * 4).fill(1), 4)) // the hip
      geo.setAttribute('skinWeight', new THREE.Float32BufferAttribute(Float32Array.from({ length: n * 4 }, (_, i) => (i % 4 ? 0 : 1)), 4))
      const mesh = new THREE.SkinnedMesh(geo, new THREE.MeshStandardMaterial())
      mesh.name = name
      mesh.position.copy(face.position)
      model.root.add(mesh)
      model.root.updateMatrixWorld(true)
      mesh.bind(face.skeleton)
      return mesh
    }
    model.meshes.push(add('Brows', 0.95), add('MouthPlate', 0.1))
    const rows = faceMeshCandidates(model)
    expect(rows[1].likely).toBe(true)
    expect(rows[2].likely).toBe(false) // the same name far below the head is something else
  })

  it('normals: a flat sheet faces +Z', () => {
    const g = sheetGeometry()
    const nrm = vertexNormals(g.attributes.position.array, g.index.array)
    expect(nrm[2]).toBeCloseTo(1)
  })
})

import { listMarkerPresets, saveMarkerPreset, deleteMarkerPreset, markersFromPreset, fitMarkersToFace } from '../three/faceMarkerPresets.js'

describe('Saved marker layouts', () => {
  it('saves, replaces by name, lists and deletes', () => {
    localStorage.clear()
    saveMarkerPreset('Toon head', { modelName: 'toon.glb', markers: MARKERS })
    const again = saveMarkerPreset('toon head', { modelName: 'toon.glb', markers: MARKERS })
    expect(listMarkerPresets()).toHaveLength(1)
    expect(() => saveMarkerPreset('  ', { markers: MARKERS })).toThrow()
    deleteMarkerPreset(again.id)
    expect(listMarkerPresets()).toHaveLength(0)
  })
  it('is exact on the same model and fitted to the eyes on another', () => {
    const preset = saveMarkerPreset('A', { modelName: 'a.glb', markers: MARKERS })
    expect(markersFromPreset(preset, { modelName: 'a.glb', current: {} }).fitted).toBe(false)
    // another face: twice the size, somewhere else
    const other = fitMarkersToFace(MARKERS, Object.fromEntries(Object.entries(MARKERS).map(([k, p]) => [k, [p[0] * 2 + 5, p[1] * 2 + 1, p[2] * 2]])))
    const { markers, fitted } = markersFromPreset(preset, { modelName: 'b.glb', current: other })
    expect(fitted).toBe(true)
    expect(markers.chin[0]).toBeCloseTo(5)
    expect(markers.chin[1]).toBeCloseTo(MARKERS.chin[1] * 2 + 1)
    expect(validateFaceMarkers(markers)).toEqual([])
  })
})

// A flat face grid whose lip line (y = mouthY, between the corners) is either cut (two rows of vertices at the same
// spots, the upper triangles using one row and the lower triangles the other) or one joined surface.
function lipGrid(cut) {
  const step = 0.05
  const xs = []
  for (let x = -1.2; x <= 1.2001; x += step) xs.push(+x.toFixed(4))
  const ys = []
  for (let y = -1.4; y <= 1.9001; y += step) ys.push(+y.toFixed(4))
  const mouthY = -0.3
  const pts = []
  const id = new Map()
  const vert = (xi, yi) => {
    const k = `${xi},${yi}`
    if (!id.has(k)) {
      id.set(k, pts.length / 3)
      pts.push(xs[xi], ys[yi], 0.4)
    }
    return id.get(k)
  }
  const seamRow = ys.findIndex((y) => Math.abs(y - mouthY) < 1e-6)
  const dup = new Map()
  const lowerVert = (xi, yi) => {
    if (!cut || yi !== seamRow || Math.abs(xs[xi]) >= 0.4) return vert(xi, yi)
    const k = `${xi}`
    if (!dup.has(k)) {
      dup.set(k, pts.length / 3)
      pts.push(xs[xi], ys[yi], 0.4)
    }
    return dup.get(k)
  }
  const index = []
  for (let yi = 0; yi < ys.length - 1; yi++) {
    for (let xi = 0; xi < xs.length - 1; xi++) {
      // cells below the seam use the lower copy of the seam row
      const v = yi + 1 === seamRow ? lowerVert : vert
      const a = vert(xi, yi), b = vert(xi + 1, yi), c = v(xi + 1, yi + 1), d = v(xi, yi + 1)
      index.push(a, b, c, a, c, d)
    }
  }
  return { points: new Float32Array(pts), index: new Uint32Array(index), upper: [...dup.keys()].map((k) => id.get(`${k},${seamRow}`)), lower: [...dup.values()] }
}

describe('Opening the mouth', () => {
  const markers = { ...MARKERS, lip_top: [0, -0.22, 0.4], lip_bottom: [0, -0.38, 0.4], mouth_l: [0.4, -0.3, 0.4], mouth_r: [-0.4, -0.3, 0.4] }
  it('pulls apart lips that touch but are not joined', () => {
    const g = lipGrid(true)
    const info = {}
    const d = computeFaceShapes(g.points, markers, { shapes: ['jawOpen'], index: g.index, info }).jawOpen
    const mid = g.upper.findIndex((i) => Math.abs(g.points[i * 3]) < 0.03)
    const up = g.upper[mid]
    const low = g.lower[mid]
    expect(g.points[up * 3 + 1]).toBe(g.points[low * 3 + 1]) // same spot
    expect(d[low * 3 + 1]).toBeLessThan(-0.15)
    expect(Math.abs(d[up * 3 + 1])).toBeLessThan(0.01)
    expect(info.sealedMouth).toBe(false)
    // without the mesh's connections it falls back to the height split, which cannot tell them apart
    const blind = computeFaceShapes(g.points, markers, { shapes: ['jawOpen'] }).jawOpen
    expect(Math.abs(blind[low * 3 + 1] - blind[up * 3 + 1])).toBeLessThan(1e-6)
  })
  it('opens as an oval: the corners come part of the way down and in, the middle of the upper lip stays', () => {
    const g = lipGrid(true)
    const d = computeFaceShapes(g.points, markers, { shapes: ['jawOpen'], index: g.index }).jawOpen
    const near = (list, x) => list.reduce((a, b) => (Math.abs(g.points[b * 3] - x) < Math.abs(g.points[a * 3] - x) ? b : a))
    const drop = (list, x) => -d[near(list, x) * 3 + 1]
    const full = drop(g.lower, 0)
    for (const x of [0.4, -0.4]) {
      let v = 0 // the corner itself, where the lips join
      while (Math.hypot(g.points[v * 3] - x, g.points[v * 3 + 1] + 0.3) > 1e-3) v++
      expect(-d[v * 3 + 1] / full).toBeGreaterThan(0.3)
      expect(-d[v * 3 + 1] / full).toBeLessThan(0.5)
      expect(d[v * 3] * Math.sign(x)).toBeLessThan(0)
    }
    expect(drop(g.upper, 0.2)).toBeLessThan(drop(g.upper, 0.35))
  })
  it('keeps a texture seam that ends just inside the corner closed', () => {
    const g = lipGrid(true) // the last copies are at x = ±0.35
    const m = { ...markers, mouth_l: [0.36, -0.3, 0.4], mouth_r: [-0.36, -0.3, 0.4] }
    const shapes = ['jawOpen', 'mouthUpperUpLeft', 'mouthLowerDownLeft', 'mouthFunnel']
    const d = computeFaceShapes(g.points, m, { shapes, index: g.index })
    const at = (list, x) => list.find((i) => Math.abs(g.points[i * 3] - x) < 1e-3)
    for (const s of shapes) {
      expect(d[s]).toBeTruthy()
      expect(Math.abs(d[s][at(g.upper, 0.35) * 3 + 1] - d[s][at(g.lower, 0.35) * 3 + 1])).toBeLessThan(0.01)
    }
    expect(d.jawOpen[at(g.upper, 0) * 3 + 1] - d.jawOpen[at(g.lower, 0) * 3 + 1]).toBeGreaterThan(0.15)
  })
  it('keeps the jaw’s drop in proportion to a small chin', () => {
    const drop = (chinY) => jawOpenPivot({ ...markers, chin: [0, chinY, 0.35] }).drop
    const tall = drop(-1.2)
    expect(drop(-0.62)).toBeLessThan(0.6 * tall)
    expect(drop(-0.62)).toBeCloseTo(1.3 * 0.32, 5)
  })
  it('finds the line between closed lips by its crease, not the wider folds under the nose and above the chin', () => {
    const bump = (y, at, w, h) => h * Math.exp(-(((y - at) / w) ** 2))
    const face = (x, y) => {
      const side = Math.max(0, 1 - (x / 0.42) ** 2)
      return 0.4 - 0.2 * x * x + bump(y, 0.3, 0.12, 0.4) + bump(y, -0.95, 0.2, 0.15) + side * (bump(y, -0.41, 0.09, 0.1) + bump(y, -0.27, 0.05, 0.1))
    }
    const lips = lipCrease(face, { nose: [0, 0.3, 0.8], chin: [0, -0.95, 0.35] }, 1, 0)
    expect(lips.y).toBeGreaterThan(-0.36)
    expect(lips.y).toBeLessThan(-0.3)
    expect(lips.half).toBeGreaterThan(0.25)
    expect(lips.half).toBeLessThan(0.45)
    expect(lipCrease(() => 0.4, { nose: [0, 0.3, 0.8], chin: [0, -0.95, 0.35] }, 1, 0)).toBe(null) // a smooth face
  })
  it('does not take the rim of a gum or a tongue for the lips', () => {
    const M = faceMeasures(markers)
    expect(lipRim(0.3, 0.38, M)).toBe(true)
    expect(lipRim(-0.4, 0.3, M)).toBe(false) // runs back into the head
    expect(lipRim(-0.3, -0.1, M)).toBe(false) // well behind the lips
  })
  it('does not tear a face whose every quad has vertices of its own (hard edges everywhere)', () => {
    const g = lipGrid(true)
    const pts = []
    const index = []
    const from = []
    for (let q = 0; q < g.index.length; q += 6) {
      const own = new Map()
      for (let k = 0; k < 6; k++) {
        const v = g.index[q + k]
        if (!own.has(v)) {
          own.set(v, pts.length / 3)
          pts.push(g.points[v * 3], g.points[v * 3 + 1], g.points[v * 3 + 2])
          from.push(v)
        }
        index.push(own.get(v))
      }
    }
    const info = {}
    const d = computeFaceShapesMixed(new Float32Array(pts), markers, { shapes: ['jawOpen'], index: new Uint32Array(index), info }).jawOpen
    // the copies of one vertex move as one: no cracks
    const first = new Map()
    let worst = 0
    from.forEach((v, i) => {
      if (!first.has(v)) return first.set(v, i)
      worst = Math.max(worst, Math.abs(d[i * 3 + 1] - d[first.get(v) * 3 + 1]))
    })
    expect(worst).toBeLessThan(1e-4)
    // nothing in such a mesh says where the lips part, so they count as joined (and can be cut apart)
    expect(info.sealedMouth).toBe(true)
  })
  it('opens lips whose texture is in small patches without tearing either lip', () => {
    const g = lipGrid(true)
    const row = 48 // quads across (see lipGrid)
    const pts = []
    const index = []
    const from = []
    const own = new Map()
    for (let q = 0; q < g.index.length / 6; q++) {
      const patch = `${Math.floor((q % row) / 4)},${Math.floor((Math.floor(q / row) - 22) / 4)}` // a seam runs along the lips
      for (let k = 0; k < 6; k++) {
        const v = g.index[q * 6 + k]
        const key = `${patch},${v}`
        if (!own.has(key)) {
          own.set(key, pts.length / 3)
          pts.push(g.points[v * 3], g.points[v * 3 + 1], g.points[v * 3 + 2])
          from.push(v)
        }
        index.push(own.get(key))
      }
    }
    const d = computeFaceShapesMixed(new Float32Array(pts), markers, { shapes: ['jawOpen'], index: new Uint32Array(index) }).jawOpen
    const first = new Map()
    let worst = 0
    from.forEach((v, i) => {
      if (!first.has(v)) first.set(v, i)
      // (right at a corner the lips meet in a point: which of them a copy is on cannot be known)
      else if (Math.abs(Math.abs(g.points[v * 3]) - 0.4) > 0.01) worst = Math.max(worst, Math.abs(d[i * 3 + 1] - d[first.get(v) * 3 + 1]))
    })
    expect(worst).toBeLessThan(0.01) // the copies of one point move as one
  })
  it('keeps a strip of upper lip between a texture seam and the opening on the upper lip', () => {
    const g = lipGrid(true)
    const pts = [...g.points]
    const lowerRow = new Set(g.lower)
    for (let i = 0; i < pts.length / 3; i++) { // the lips stand a little apart, so the skin has an opening
      const x = pts[i * 3]
      if (Math.abs(pts[i * 3 + 1] + 0.3) < 1e-3 && Math.abs(x) < 0.39) pts[i * 3 + 1] += (lowerRow.has(i) ? -0.008 : 0.008)
    }
    // on the left half the row above the opening is doubled, from the middle to past the corner; the seam then comes
    // down to the opening in the middle, so only the corner joins the strip to the rest
    const index = [...g.index]
    const copies = new Map()
    const copy = (v) => {
      if (!copies.has(v)) {
        copies.set(v, pts.length / 3)
        pts.push(pts[v * 3], pts[v * 3 + 1], pts[v * 3 + 2])
      }
      return copies.get(v)
    }
    const near = (a, b) => Math.abs(a - b) < 1e-3
    for (let q = 0; q < index.length; q += 6) {
      const quad = index.slice(q, q + 6)
      const xs = quad.map((v) => g.points[v * 3])
      const ys = quad.map((v) => g.points[v * 3 + 1])
      if (!near(Math.min(...ys), -0.3) || Math.min(...xs) < -1e-3 || Math.max(...xs) > 0.501) continue
      quad.forEach((v, k) => { if (near(ys[k], -0.25) || near(xs[k], 0)) index[q + k] = copy(v) })
    }
    const d = computeFaceShapesMixed(new Float32Array(pts), markers, { shapes: ['jawOpen'], index: new Uint32Array(index) }).jawOpen
    expect(copies.size).toBeGreaterThan(8)
    for (const [v, c] of copies) expect(Math.abs(d[v * 3 + 1] - d[c * 3 + 1])).toBeLessThan(0.01)
    const mid = (list) => list.find((i) => Math.abs(pts[i * 3] - 0.1) < 1e-3)
    expect(d[mid(g.upper) * 3 + 1] - d[mid(g.lower) * 3 + 1]).toBeGreaterThan(0.15) // and the mouth still opens
  })
  it('says so when the lips are one joined surface', () => {
    const g = lipGrid(false)
    const info = {}
    computeFaceShapes(g.points, markers, { shapes: ['jawOpen'], index: g.index, info })
    expect(info.sealedMouth).toBe(true)
  })
  it('blink closes the same amount whatever the strength', () => {
    const pts = faceSheet()
    const a = computeFaceShapes(pts, MARKERS, { shapes: ['eyeBlinkLeft'], strength: 0.5 }).eyeBlinkLeft
    const b = computeFaceShapes(pts, MARKERS, { shapes: ['eyeBlinkLeft'], strength: 1.5 }).eyeBlinkLeft
    expect([...a]).toEqual([...b])
  })
  it('the skin well above the upper lid edge barely moves in a blink', () => {
    const pts = faceSheet()
    const d = computeFaceShapes(pts, MARKERS, { shapes: ['eyeBlinkLeft'] }).eyeBlinkLeft
    const edge = at(d, nearest(pts, [0.5, 1.2]))[1]
    const above = at(d, nearest(pts, [0.5, 1.35]))[1]
    expect(edge).toBeLessThan(-0.05)
    expect(Math.abs(above)).toBeLessThan(Math.abs(edge) * 0.35)
  })
})

import { completeFaceMarkers, innerMouthParts, jawOpenPivot, lipCrease, lipRim, faceMeasures } from '../three/faceRigMath.js'
import { expressionKeyName } from '../three/faceExpressions.js'

describe('Face Rigger: expressions as shape keys, teeth, wider blinks', () => {
  it('adds each preset as its own shape key, mixed from the parts', () => {
    const model = staticModel()
    const mesh = model.meshes[0]
    const res = buildFaceRig(model, { markers: MARKERS, meshIndices: [0], shapeSet: 'full' })
    expect(res.expressions).toBeGreaterThan(20)
    const smile = FACE_PRESETS.find((p) => p.id === 'smile')
    const geo = mesh.geometry
    const attr = (name) => geo.morphAttributes.position[mesh.morphTargetDictionary[name]].array
    const exprKey = attr(expressionKeyName('Smile'))
    const expected = new Float32Array(exprKey.length)
    for (const [part, v] of Object.entries(smile.values)) {
      const a = attr(part)
      for (let i = 0; i < a.length; i++) expected[i] += a[i] * v
    }
    let maxDiff = 0
    for (let i = 0; i < expected.length; i++) maxDiff = Math.max(maxDiff, Math.abs(expected[i] - exprKey[i]))
    expect(maxDiff).toBeLessThan(1e-6)
    expect(canonicalShapeName('Expr Smile')).toBe('preset:Smile')
    // Replace mode treats them as face keys, and a preset never drives them by accident
    expect(resolveExpression(smile.values, Object.keys(mesh.morphTargetDictionary)).values.has('Expr Smile')).toBe(false)
  })

  it('fills in the lower lid and eye corner for layouts saved before them', () => {
    const old = { ...MARKERS }
    for (const k of ['lidlow_l', 'lidlow_r', 'corner_l', 'corner_r']) delete old[k]
    const full = completeFaceMarkers(old)
    expect(validateFaceMarkers(full)).toEqual([])
    expect(full.corner_l[0]).toBeGreaterThan(full.eye_l[0])
    expect(full.corner_r[0]).toBeLessThan(full.eye_r[0])
  })

  it('moves lower teeth with the jaw as one piece and leaves upper teeth and other shapes alone', () => {
    const g = lipGrid(true)
    // two boxes of "teeth" behind the lips, one above the lip line and one below
    const teeth = (y0) => {
      const box = new THREE.BoxGeometry(0.4, 0.1, 0.1, 2, 1, 1).translate(0, y0, 0.2)
      return { pos: box.attributes.position.array, idx: box.index.array }
    }
    const up = teeth(-0.24)
    const low = teeth(-0.37)
    const n0 = g.points.length / 3
    const pts = new Float32Array([...g.points, ...up.pos, ...low.pos])
    const nUp = up.pos.length / 3
    const index = new Uint32Array([...g.index, ...up.idx.map((i) => i + n0), ...low.idx.map((i) => i + n0 + nUp)])
    const markers = { ...MARKERS, lip_top: [0, -0.22, 0.4], lip_bottom: [0, -0.38, 0.4], mouth_l: [0.4, -0.3, 0.4], mouth_r: [-0.4, -0.3, 0.4] }
    const parts = innerMouthParts(pts, index, markers)
    expect(parts[n0]).toBe(0)
    expect(parts[n0 + nUp]).toBe(1)
    expect(parts[0]).toBe(-1)
    const shapes = computeFaceShapes(pts, markers, { shapes: ['jawOpen', 'mouthSmileLeft'], index })
    // upper teeth still, lower teeth all dropping, turned round the same hinge
    for (let i = n0; i < n0 + nUp; i++) expect(at(shapes.jawOpen, i)).toEqual([0, 0, 0])
    for (let i = n0 + nUp; i < pts.length / 3; i++) expect(at(shapes.jawOpen, i)[1]).toBeLessThan(-0.1)
    for (let i = n0; i < pts.length / 3; i++) expect(at(shapes.mouthSmileLeft, i)).toEqual([0, 0, 0])
  })

  it('a mouth lump (the inside of the mouth as one closed piece) stays still, is not the tongue, and the lower teeth still drop', () => {
    const g = lipGrid(true)
    // a closed lump behind the lips about as tall as it is deep, straddling the lip line (y = -0.3), and a lower
    // tooth row below the lip line
    const lump = new THREE.SphereGeometry(0.3, 16, 12).scale(1.2, 0.75, 0.8).translate(0, -0.29, 0.05)
    const teeth = new THREE.BoxGeometry(0.4, 0.1, 0.1, 2, 1, 1).translate(0, -0.37, 0.2)
    const n0 = g.points.length / 3
    const n1 = n0 + lump.attributes.position.count
    const pts = new Float32Array([...g.points, ...lump.attributes.position.array, ...teeth.attributes.position.array])
    const index = new Uint32Array([...g.index, ...lump.index.array.map((i) => i + n0), ...teeth.index.array.map((i) => i + n1)])
    const markers = { ...MARKERS, lip_top: [0, -0.22, 0.4], lip_bottom: [0, -0.38, 0.4], mouth_l: [0.4, -0.3, 0.4], mouth_r: [-0.4, -0.3, 0.4] }
    const parts = innerMouthParts(pts, index, markers)
    const n = pts.length / 3
    for (let i = n0; i < n1; i++) expect(parts[i]).toBe(0)
    for (let i = n1; i < n; i++) expect(parts[i]).toBe(1)
    const shapes = computeFaceShapes(pts, markers, { shapes: ['jawOpen', 'tongueOut'], index })
    for (let i = n0; i < n1; i++) expect(at(shapes.jawOpen, i)).toEqual([0, 0, 0])
    for (let i = n1; i < n; i++) expect(at(shapes.jawOpen, i)[1]).toBeLessThan(-0.05)
    expect(shapes.tongueOut).toBeUndefined()
  })

  it('a blink brings the lid down across the whole width of the eye', () => {
    const pts = faceSheet(0.025)
    const d = computeFaceShapes(pts, MARKERS, { shapes: ['eyeBlinkLeft'] }).eyeBlinkLeft
    // the upper lid edge, from the middle out to near the corner, all end up at or below the lower lid's closed height
    const e = MARKERS.eye_l
    const meetY = e[1] - 0.2 // below the eye's middle: lids meet low down
    for (const dx of [-0.2, 0, 0.15, 0.24]) {
      const t = Math.abs(dx) / (1.08 * 0.3)
      const edgeY = e[1] + 0.2 * Math.sqrt(1 - t ** 3)
      const i = nearest(pts, [e[0] + dx, edgeY])
      expect(pts[i * 3 + 1] + d[i * 3 + 1], `dx ${dx}`).toBeLessThan(meetY + 0.12)
    }
  })
})

import { seamLeaders, followSeams } from '../three/faceRigMath.js'
describe('pieces of a mesh that meet at a seam', () => {
  // a big piece (two triangles) and a small one (one triangle) sharing the spot of two vertices, by copies of their own
  const points = new Float32Array([0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0, /* small piece: */ 1, 0, 0, 1, 1, 0, 2, 0.5, 0])
  const index = [0, 1, 2, 0, 2, 3, 4, 5, 6]

  it('a small piece (a fragment) moves as one with the big piece it meets', () => {
    const lead = seamLeaders(points, index)
    expect([...lead]).toEqual([0, 1, 2, 3, 1, 2, 1])
    const d = new Float32Array(7 * 3).map((_, i) => i)
    followSeams(d, lead, 3)
    expect([...d.slice(12, 15)]).toEqual([3, 4, 5])
    expect([...d.slice(15, 18)]).toEqual([6, 7, 8])
    expect([...d.slice(18, 21)]).toEqual([3, 4, 5]) // its free corner too, so it does not stretch
  })

  it('a fragment touching two parts (upper lip at one corner, lower lip at two) goes with the one it shares most', () => {
    // upper: a big piece; lower: another big piece below it; a one-triangle fragment with one corner on the upper
    // and two on the lower
    const grid = (y0) => { const p = []; for (let j = 0; j < 4; j++) for (let i = 0; i < 4; i++) p.push(i, y0 + j * 0.25, 0); return p }
    const quads = (o) => { const ix = []; for (let j = 0; j < 3; j++) for (let i = 0; i < 3; i++) { const a = o + j * 4 + i; ix.push(a, a + 1, a + 5, a, a + 5, a + 4) } return ix }
    const pts = new Float32Array([...grid(1), ...grid(-1), /* fragment: */ 0, 1, 0, 1, 0, 0, 2, -0.25 + 0.5, 0])
    // fragment corners: (0,1) = upper vertex 0; (1,0)… sits on nothing; put the other two on the lower piece's top row
    pts[32 * 3] = 0; pts[32 * 3 + 1] = 1
    pts[33 * 3] = 1; pts[33 * 3 + 1] = -0.25 // lower vertex 16+13 = 29: (1, -1+0.75)
    pts[34 * 3] = 2; pts[34 * 3 + 1] = -0.25 // lower vertex 30
    const index = [...quads(0), ...quads(16), 32, 33, 34]
    const lead = seamLeaders(pts, index)
    expect([lead[32], lead[33], lead[34]]).toEqual([29, 29, 30])
  })

  it('leaves copies within one piece alone (lips split on purpose), and pieces that only come near', () => {
    // the same spot twice in one piece
    const one = new Float32Array([0, 0, 0, 1, 0, 0, 1, 1, 0, 1, 0, 0, 2, 0, 0, 2, 1, 0])
    expect(seamLeaders(one, [0, 1, 2, 2, 3, 4, 3, 4, 5])).toBeNull()
    // nearly but not quite at the same spot
    const near = points.slice()
    near[12] += 0.001
    near[15] += 0.001
    expect(seamLeaders(near, index)).toBeNull()
  })
})

