import { describe, it, expect } from 'vitest'
import * as THREE from 'three'
import {
  computeFaceShapes, faceMeasures, FACE_BONE_NAMES, faceBonePoses, eyeLookAngles, refineMarkersFromParts, resolvePartRole,
  computeFaceBoneWeights,
} from '../three/faceRigMath.js'
import {
  buildFaceRig, removeFaceRig, getFaceRigData, restoreFaceRig, faceRigMode, faceRigBoneQuats, readFaceRigBoneValues,
  faceRigBoneNames, isEyeMeshName, faceMeshCandidates, meshRole, partKind,
} from '../three/faceRig.js'

// Same face as FaceRig.test.js: 1 unit between the eyes, looking down +Z.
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
const M = faceMeasures(MARKERS)

function sheetGeometry() {
  const g = new THREE.PlaneGeometry(3.6, 4.4, 72, 88)
  g.translate(0, 0.3, 0.3)
  return g
}
function eyeGeometry(s, radius = 0.8) {
  const e = M.eyes[s]
  const g = new THREE.SphereGeometry(radius * e.r, 12, 8)
  g.translate(...e.ball)
  return g
}
// Points + index of several geometries joined into one mesh (separate islands).
function joined(geos) {
  const pts = []
  const idx = []
  let base = 0
  for (const g of geos) {
    const pos = g.attributes.position
    for (let i = 0; i < pos.count; i++) pts.push(pos.getX(i), pos.getY(i), pos.getZ(i))
    for (const v of g.index.array) idx.push(v + base)
    base += pos.count
  }
  return { points: new Float32Array(pts), index: new Uint32Array(idx), counts: geos.map((g) => g.attributes.position.count) }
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

describe('Eyes looking', () => {
  const { points, index, counts } = joined([sheetGeometry(), eyeGeometry('l'), eyeGeometry('r')])
  const leftStart = counts[0]
  const rightStart = counts[0] + counts[1]
  const info = {}
  const shapes = computeFaceShapes(points, MARKERS, { index, info })

  it('finds eyeballs inside the face mesh and turns only them', () => {
    expect(info.eyeParts).toBe(counts[1] + counts[2])
    const e = M.eyes.l
    // front of the left eye: looking in (towards the nose, −X) moves it to −X; the right eye stays
    const front = nearest(points, [e.ball[0], e.ball[1], e.ball[2] + 0.8 * e.r], leftStart, rightStart)
    const d = shapes.eyeLookInLeft
    expect(d[front * 3]).toBeLessThan(-0.05 * e.r)
    for (let i = rightStart; i < points.length / 3; i++) expect(Math.abs(d[i * 3]) + Math.abs(d[i * 3 + 1])).toBe(0)
    // looking out turns it the other way, up raises the front
    expect(shapes.eyeLookOutLeft[front * 3]).toBeGreaterThan(0.05 * e.r)
    expect(shapes.eyeLookUpLeft[front * 3 + 1]).toBeGreaterThan(0.05 * e.r)
    expect(shapes.eyeLookDownLeft[front * 3 + 1]).toBeLessThan(-0.05 * e.r)
  })

  it('nothing else moves the eyeballs (a blink slides the lid over them)', () => {
    for (const name of ['eyeBlinkLeft', 'eyeWideLeft', 'browDownLeft', 'jawOpen']) {
      const d = shapes[name]
      for (let i = leftStart; i < points.length / 3; i++) expect(Math.abs(d[i * 3]) + Math.abs(d[i * 3 + 1]) + Math.abs(d[i * 3 + 2]), name).toBe(0)
    }
  })

  it('the lids follow a little when looking up and down', () => {
    const lid = nearest(points, [0.5, 1.2], 0, leftStart)
    expect(shapes.eyeLookDownLeft[lid * 3 + 1]).toBeLessThan(0)
    expect(shapes.eyeLookUpLeft[lid * 3 + 1]).toBeGreaterThan(0)
  })

  it('the turn directions are mirrored between the eyes', () => {
    expect(eyeLookAngles('eyeLookInLeft')[1]).toBeCloseTo(-eyeLookAngles('eyeLookInRight')[1])
    expect(eyeLookAngles('eyeLookUpLeft')).toEqual(eyeLookAngles('eyeLookUpRight'))
  })

  it('recognises eye meshes by name', () => {
    for (const n of ['Eyes', 'Eye_L', 'CC_Base_Eye', 'eyeball_right', 'Genesis8FemaleEyes', 'Cornea']) expect(isEyeMeshName(n), n).toBe(true)
    for (const n of ['Eyelashes', 'Eyebrows', 'EyeOcclusion', 'Eye Moisture', 'Face', 'Teeth']) expect(isEyeMeshName(n), n).toBe(false)
  })

  it('a separate eye mesh only gets the look shapes', () => {
    const face = new THREE.Mesh(sheetGeometry(), new THREE.MeshStandardMaterial())
    face.name = 'Face'
    const eyesGeo = joined([eyeGeometry('l'), eyeGeometry('r')])
    const g = new THREE.BufferGeometry()
    g.setAttribute('position', new THREE.BufferAttribute(eyesGeo.points, 3))
    g.setIndex(new THREE.BufferAttribute(eyesGeo.index, 1))
    const eyes = new THREE.Mesh(g, new THREE.MeshStandardMaterial())
    eyes.name = 'Eyes'
    const root = new THREE.Group()
    root.add(face, eyes)
    root.updateMatrixWorld(true)
    const model = { root, meshes: [face, eyes], bones: [] }
    expect(faceMeshCandidates(model)[1].eye).toBe(true)
    buildFaceRig(model, { markers: MARKERS, meshIndices: [0, 1], shapeSet: 'full', expressions: false })
    const names = Object.keys(eyes.morphTargetDictionary)
    expect(names.length).toBe(8)
    expect(names.every((n) => n.startsWith('eyeLook'))).toBe(true)
    expect(face.morphTargetDictionary.eyeLookInLeft).toBeUndefined() // nothing in the face turns sideways
    expect(face.morphTargetDictionary.eyeBlinkLeft).toBeDefined()
  })
})

// ---- Face bones ----

function skinnedModel() {
  const sheet = sheetGeometry()
  const eyes = [eyeGeometry('l'), eyeGeometry('r')]
  const all = joined([sheet, ...eyes])
  const geo = new THREE.BufferGeometry()
  geo.setAttribute('position', new THREE.BufferAttribute(all.points, 3))
  geo.setIndex(new THREE.BufferAttribute(all.index, 1))
  const n = all.points.length / 3
  geo.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(new Uint16Array(n * 4), 4))
  const w = new Float32Array(n * 4)
  for (let i = 0; i < n; i++) w[i * 4] = 1
  geo.setAttribute('skinWeight', new THREE.Float32BufferAttribute(w, 4))
  const root = new THREE.Group()
  root.position.set(2, 0, 1)
  root.rotation.y = 0.3
  const hip = new THREE.Bone()
  hip.name = 'Hips'
  const head = new THREE.Bone()
  head.name = 'Head'
  head.position.set(0, 0.5, 0)
  hip.add(head)
  root.add(hip)
  head.rotation.set(0.15, -0.1, 0.05) // bound turned: bind ≠ rest
  root.updateMatrixWorld(true)
  const mesh = new THREE.SkinnedMesh(geo, new THREE.MeshStandardMaterial())
  mesh.name = 'Head_Mesh'
  root.add(mesh)
  root.updateMatrixWorld(true)
  mesh.bind(new THREE.Skeleton([head, hip]))
  head.rotation.set(0, 0, 0)
  root.updateMatrixWorld(true)
  return { model: { root, meshes: [mesh], bones: [hip, head] }, mesh, head, eyeStart: all.counts[0] }
}

function shown(model, mesh, i) {
  model.root.updateMatrixWorld(true)
  const v = new THREE.Vector3()
  mesh.getVertexPosition(i, v)
  v.applyMatrix4(mesh.matrixWorld)
  return v.applyMatrix4(new THREE.Matrix4().copy(model.root.matrixWorld).invert())
}
function allShown(model, mesh) {
  const out = []
  for (let i = 0; i < mesh.geometry.attributes.position.count; i++) out.push(shown(model, mesh, i))
  return out
}
function pose(model, values) {
  const quats = faceRigBoneQuats(model, values)
  for (const b of model.bones) if (quats[b.name]) b.quaternion.fromArray(quats[b.name])
  model.root.updateMatrixWorld(true)
}
// Face-space point of vertex i at rest (root-local, facing +Z, the head is level here).
function restIndexNear(rest, p, from = 0, to = rest.length) {
  let best = from
  let bd = Infinity
  for (let i = from; i < to; i++) {
    const d = Math.hypot(rest[i].x - p[0], rest[i].y - p[1], p.length > 2 ? rest[i].z - p[2] : 0)
    if (d < bd) {
      bd = d
      best = i
    }
  }
  return best
}

describe('Face Rigger: the bone version', () => {
  it('adds face bones under the head without moving anything', () => {
    const { model, mesh, head } = skinnedModel()
    const before = allShown(model, mesh)
    const res = buildFaceRig(model, { markers: MARKERS, meshIndices: [0], mode: 'bones', strength: 1 })
    expect(res.mode).toBe('bones')
    expect(res.bones).toBe(FACE_BONE_NAMES.length)
    expect(faceRigMode(model)).toBe('bones')
    expect(mesh.skeleton.bones).toHaveLength(2 + FACE_BONE_NAMES.length)
    expect(model.bones).toHaveLength(2 + FACE_BONE_NAMES.length)
    const jaw = model.bones.find((b) => b.name === 'Face_Jaw')
    expect(jaw.parent).toBe(head)
    expect(model.bones.find((b) => b.name === 'Face_LipLower_L').parent).toBe(jaw)
    const after = allShown(model, mesh)
    let worst = 0
    after.forEach((v, i) => { worst = Math.max(worst, v.distanceTo(before[i])) })
    expect(worst).toBeLessThan(1e-4)
    // weights still add up to 1
    const sw = mesh.geometry.attributes.skinWeight
    for (let i = 0; i < sw.count; i += 97) expect(sw.getX(i) + sw.getY(i) + sw.getZ(i) + sw.getW(i)).toBeCloseTo(1, 4)
  })

  it('posing the bones opens the jaw, closes the eyes and turns the eyeballs', () => {
    const { model, mesh, eyeStart } = skinnedModel()
    buildFaceRig(model, { markers: MARKERS, meshIndices: [0], mode: 'bones', strength: 1 })
    const rest = allShown(model, mesh)
    const chin = restIndexNear(rest, [0, -0.9], 0, eyeStart)
    const brow = restIndexNear(rest, [0, 1.9], 0, eyeStart)
    pose(model, { jawOpen: 1 })
    expect(shown(model, mesh, chin).y - rest[chin].y).toBeLessThan(-0.2)
    expect(shown(model, mesh, brow).distanceTo(rest[brow])).toBeLessThan(1e-4)

    pose(model, { eyeBlinkLeft: 1 })
    const lid = restIndexNear(rest, [0.5, 1.15], 0, eyeStart)
    expect(shown(model, mesh, lid).y - rest[lid].y).toBeLessThan(-0.05)
    const lidR = restIndexNear(rest, [-0.5, 1.15], 0, eyeStart)
    expect(shown(model, mesh, lidR).distanceTo(rest[lidR])).toBeLessThan(1e-4)

    pose(model, { eyeLookInLeft: 1 })
    const e = M.eyes.l
    const front = restIndexNear(rest, [e.ball[0], e.ball[1], e.ball[2] + 0.8 * e.r], eyeStart)
    expect(shown(model, mesh, front).x - rest[front].x).toBeLessThan(-0.05 * e.r)

    pose(model, { mouthSmileLeft: 1 })
    const corner = restIndexNear(rest, [0.4, -0.3], 0, eyeStart)
    expect(shown(model, mesh, corner).y - rest[corner].y).toBeGreaterThan(0.03)
  })

  it('reads the current face back as ARKit values', () => {
    const { model } = skinnedModel()
    buildFaceRig(model, { markers: MARKERS, meshIndices: [0], mode: 'bones' })
    pose(model, { jawOpen: 0.6, browInnerUp: 1 })
    const back = readFaceRigBoneValues(model)
    expect(back.jawOpen).toBeCloseTo(0.6, 1)
    expect(back.browInnerUp).toBeGreaterThan(0.8)
    expect(back.eyeBlinkLeft).toBeUndefined()
  })

  it('every bone the poses use exists, and the poses only turn', () => {
    const poses = faceBonePoses(MARKERS, 1)
    for (const bones of Object.values(poses)) {
      for (const [bone, turn] of Object.entries(bones)) {
        expect(FACE_BONE_NAMES).toContain(bone)
        expect(turn).toHaveLength(3)
        expect(turn.every(Number.isFinite)).toBe(true)
      }
    }
  })

  it('removing gives the skeleton and the skin back; saving rebuilds it', () => {
    const { model, mesh } = skinnedModel()
    const skinBefore = mesh.geometry.attributes.skinIndex.array.slice()
    const weightBefore = mesh.geometry.attributes.skinWeight.array.slice()
    buildFaceRig(model, { markers: MARKERS, meshIndices: [0], mode: 'bones' })
    const data = getFaceRigData(model)
    expect(data.mode).toBe('bones')
    // rebuilding keeps the pose of the face bones
    pose(model, { jawOpen: 1 })
    const q = model.bones.find((b) => b.name === 'Face_Jaw').quaternion.clone()
    buildFaceRig(model, data)
    expect(model.bones.find((b) => b.name === 'Face_Jaw').quaternion.angleTo(q)).toBeLessThan(1e-6)
    expect(mesh.skeleton.bones).toHaveLength(2 + FACE_BONE_NAMES.length)
    expect(removeFaceRig(model)).toBe(true)
    expect(mesh.skeleton.bones).toHaveLength(2)
    expect(mesh.skeleton.boneInverses).toHaveLength(2)
    expect(model.bones).toHaveLength(2)
    expect(model.bones[1].children).toHaveLength(0)
    expect(Array.from(mesh.geometry.attributes.skinIndex.array)).toEqual(Array.from(skinBefore))
    expect(Array.from(mesh.geometry.attributes.skinWeight.array)).toEqual(Array.from(weightBefore))
    expect(restoreFaceRig(model, data)).toBeNull()
    expect(faceRigBoneNames(model)).toEqual(FACE_BONE_NAMES)
  })

  it('needs a skinned face and a head bone', () => {
    const mesh = new THREE.Mesh(sheetGeometry(), new THREE.MeshStandardMaterial())
    const root = new THREE.Group()
    root.add(mesh)
    root.updateMatrixWorld(true)
    expect(() => buildFaceRig({ root, meshes: [mesh], bones: [] }, { markers: MARKERS, meshIndices: [0], mode: 'bones' })).toThrow(/head bone/)
  })
})

// ---- Faces split into parts (one mesh per material), flat anime eyes ----

const part = (name, material, geo = new THREE.BoxGeometry(0.1, 0.1, 0.1)) => {
  const m = new THREE.Mesh(geo, new THREE.MeshStandardMaterial())
  m.name = name
  m.material.name = material
  return m
}
const box = (min, max) => {
  const pts = []
  for (const x of [min[0], max[0]]) for (const y of [min[1], max[1]]) for (const z of [min[2], max[2]]) pts.push(x, y, z)
  return new Float32Array(pts)
}

describe('Face Rigger: faces made of parts', () => {
  it('tells eyes, painted eye whites, lashes and brows apart by mesh and material names', () => {
    expect(meshRole(part('Eyeballs002', 'Eye Whites'))).toBe('eye') // a whole eyeball turns
    expect(meshRole(part('Face002_3', 'Eye Whites'))).toBe('fixed') // a painted white stays
    expect(meshRole(part('Face002_4', 'Brown Iris'))).toBe('eye') // "Brown" is not "brow"
    expect(meshRole(part('Face002_5', 'Black Pupil'))).toBe('eye')
    expect(meshRole(part('Face002_2', 'Eyelashes'))).toBe('lash')
    expect(meshRole(part('Highlights', 'Eye Highlights'))).toBe('eye')
    expect(meshRole(part('Face002', 'Skin Face'))).toBe('face')
    expect(partKind(part('Face002_1', 'Brown Hair'))).toBe('brow?')
    expect(partKind(part('Face002_6', 'Mouth'))).toBe('mouth')
    expect(partKind(part('Face002_8', 'TeethWhite'))).toBe('teeth')
    expect(partKind(part('Face002_3', 'Eye Whites'))).toBe('opening')
  })

  it('a small hair part over the eyes is brows; one by the mouth is not', () => {
    expect(resolvePartRole('face', 'brow?', box([0.3, 1.5, 0.3], [0.8, 1.6, 0.35]), MARKERS)).toBe('brow')
    expect(resolvePartRole('face', 'brow?', box([-0.3, -0.2, 0.4], [0.3, -0.1, 0.5]), MARKERS)).toBe('face')
  })

  it('places the eyes, brows and mouth from their parts', () => {
    const guess = { ...MARKERS, eye_l: [0.5, 1.3, 0.2], eye_r: [-0.5, 1.3, 0.2], brow_l: [0.55, 1.9, 0.3], brow_r: [-0.55, 1.9, 0.3] }
    const parts = [
      { kind: 'opening', points: box([0.25, 0.85, 0.2], [0.75, 1.15, 0.25]) },
      { kind: 'opening', points: box([-0.75, 0.85, 0.2], [-0.25, 1.15, 0.25]) },
      { kind: 'eye', points: box([0.4, 0.9, 0.24], [0.6, 1.1, 0.26]) },
      { kind: 'eye', points: box([-0.6, 0.9, 0.24], [-0.4, 1.1, 0.26]) },
      { kind: 'brow?', points: box([0.3, 1.45, 0.3], [0.8, 1.55, 0.32]) },
      { kind: 'brow?', points: box([-0.8, 1.45, 0.3], [-0.3, 1.55, 0.32]) },
      { kind: 'mouth', points: box([-0.35, -0.4, 0.1], [0.35, -0.2, 0.3]) },
    ]
    const { markers, notes } = refineMarkersFromParts(guess, parts, 0)
    expect(markers.eye_l[0]).toBeCloseTo(0.5)
    expect(markers.eye_l[1]).toBeCloseTo(1.0)
    expect(markers.lid_l[1]).toBeCloseTo(1.15)
    expect(markers.lidlow_l[1]).toBeCloseTo(0.85)
    expect(markers.corner_l[0]).toBeCloseTo(0.75)
    expect(markers.brow_l[1]).toBeCloseTo(1.5)
    expect(markers.mouth_l[0]).toBeCloseTo(0.35)
    expect(markers.eye_r[0]).toBeCloseTo(-0.5)
    expect(notes).toHaveLength(3)
  })

  it('brows made as a part only follow the brow shapes, and move as one piece', () => {
    const pts = box([0.3, 1.45, 0.3], [0.8, 1.6, 0.32])
    const shapes = computeFaceShapes(pts, MARKERS, { role: 'brow' })
    expect(Object.keys(shapes).every((n) => n.startsWith('brow'))).toBe(true)
    expect(shapes.eyeBlinkLeft).toBeUndefined()
    const up = shapes.browOuterUpLeft
    expect(up[1]).toBeGreaterThan(0) // the lower edge rises too (no lid ramp)
  })

  it('lashes ride on the lid edge, and only the lid shapes move them', () => {
    const e = M.eyes.l
    const tip = [e.centre[0], e.centre[1] + e.ry + 0.4 * e.ry, e.centre[2]] // a lash sticking up past the lid edge
    const pts = new Float32Array(tip)
    const shapes = computeFaceShapes(pts, MARKERS, { role: 'lash' })
    expect(Object.keys(shapes).every((n) => /^eye(Blink|Wide|Squint|LookUp|LookDown)/.test(n))).toBe(true)
    expect(shapes.eyeBlinkLeft[1]).toBeLessThan(-0.5 * e.ry) // carried right down with the lid
    const { weights } = computeFaceBoneWeights(pts, MARKERS, { role: 'lash' })
    expect(weights[FACE_BONE_NAMES.indexOf('Face_LidUpper_L')]).toBeGreaterThan(0.9)
  })

  it('a painted eye white is moved by nothing', () => {
    const pts = box([0.3, 0.9, 0.2], [0.7, 1.1, 0.25])
    expect(computeFaceShapes(pts, MARKERS, { role: 'fixed' })).toEqual({})
  })
})
