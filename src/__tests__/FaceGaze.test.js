import { beforeEach, describe, expect, it } from 'vitest'
import * as THREE from 'three'
import { useStore } from '../store.js'
import { performUndo } from '../three/undoPriority.js'
import { clearUndoHistory } from '../three/undoHistory.js'
import { initObjects } from '../three/objects.js'
import { initPosing, setPoseModel } from '../three/posing.js'
import { initPartRig } from '../three/partRig.js'
import { __seedCharacterForTest } from '../three/scene.js'
import { buildFaceRig } from '../three/faceRig.js'
import { applyFaceEntry, resetFace, faceSnapshot, setGazeLive, commitGaze, readGaze } from '../three/faceActions.js'
import { gazeValues, gazeOf, isGazeName, FACE_PRESETS, facePresetEntries } from '../three/faceExpressions.js'

const undo = () => performUndo(useStore.getState())
const preset = (id) => facePresetEntries().find((e) => e.id === `preset:face/${id}`)

describe('where the eyes look, as values', () => {
  it('turns both eyes the same way: to their left the left eye turns out and the right eye in', () => {
    expect(gazeValues(1, 0)).toEqual({ eyeLookOutLeft: 1, eyeLookInRight: 1 })
    expect(gazeValues(-1, 0)).toEqual({ eyeLookInLeft: 1, eyeLookOutRight: 1 })
    expect(gazeValues(0, 1)).toEqual({ eyeLookUpLeft: 1, eyeLookUpRight: 1 })
    expect(gazeValues(0, 0)).toEqual({})
  })
  it('reads the look back', () => {
    const g = gazeOf(gazeValues(0.4, -0.7))
    expect(g.x).toBeCloseTo(0.4)
    expect(g.y).toBeCloseTo(-0.7)
  })
  it('knows an eye-look shape by any of its usual names', () => {
    for (const n of ['eyeLookInRight', 'eyeLookUp_L', 'EyeLookOutLeft']) expect(isGazeName(n)).toBe(true)
    for (const n of ['eyeBlinkLeft', 'jawOpen', 'Fcl_EYE_Joy']) expect(isGazeName(n)).toBe(false)
  })
  it('has eye poses, filed under Eyes, that only move the eyes', () => {
    const eyes = FACE_PRESETS.filter((p) => p.category === 'Eyes')
    expect(eyes.length).toBeGreaterThanOrEqual(9)
    for (const p of eyes) {
      expect(p.layer).toBe('eyes')
      for (const k of Object.keys(p.values)) expect(isGazeName(k)).toBe(true)
    }
    expect(preset('eyes-left').data.layer).toBe('eyes')
  })
})

// ---- on a character ----
const NAMES = ['jawOpen', 'mouthSmileLeft', 'mouthSmileRight', 'eyeLookOutLeft', 'eyeLookInLeft', 'eyeLookInRight', 'eyeLookOutRight', 'eyeLookUpLeft', 'eyeLookUpRight', 'eyeLookDownLeft', 'eyeLookDownRight']
function keyedCharacter() {
  const g = new THREE.BoxGeometry()
  g.morphAttributes.position = NAMES.map(() => new THREE.Float32BufferAttribute(new Float32Array(g.attributes.position.count * 3), 3))
  const mesh = new THREE.Mesh(g, new THREE.MeshBasicMaterial())
  mesh.name = 'Face'
  mesh.updateMorphTargets()
  NAMES.forEach((n, i) => (mesh.morphTargetDictionary[n] = i))
  const root = new THREE.Group()
  root.add(mesh)
  return { root, bones: [], meshes: [mesh], skinnedMeshes: [], clips: [], info: { name: 'Keys', clipNames: [], bones: [], meshes: [{ uuid: mesh.uuid, name: 'Face' }] } }
}
const scene = new THREE.Scene()
const refs = { scene, camera: new THREE.PerspectiveCamera(), renderer: { domElement: document.createElement('canvas') }, controls: { enabled: true }, requestRender: () => {} }

describe('eye poses and expressions on shape keys', () => {
  let mesh
  const v = (n) => mesh.morphTargetInfluences[mesh.morphTargetDictionary[n]]
  beforeEach(() => {
    initObjects(refs)
    initPosing(refs)
    initPartRig({ requestRender: () => {} })
    clearUndoHistory()
    const model = keyedCharacter()
    __seedCharacterForTest('keys', model, scene)
    mesh = model.meshes[0]
  })

  it('keeps where the eyes look when an expression is applied, and the expression when the eyes move', () => {
    applyFaceEntry(preset('eyes-left'))
    expect(v('eyeLookOutLeft')).toBe(1)
    applyFaceEntry({ name: 'Smile', data: { values: { mouthSmileLeft: 0.8, mouthSmileRight: 0.8 } } })
    expect(v('mouthSmileLeft')).toBeCloseTo(0.8)
    expect(v('eyeLookOutLeft')).toBe(1) // still looking left
    applyFaceEntry(preset('eyes-up'))
    expect(v('eyeLookOutLeft')).toBe(0)
    expect(v('eyeLookUpLeft')).toBe(1)
    expect(v('mouthSmileLeft')).toBeCloseTo(0.8) // still smiling
    applyFaceEntry(preset('eyes-ahead'))
    expect(v('eyeLookUpLeft')).toBe(0)
    expect(v('mouthSmileLeft')).toBeCloseTo(0.8)
  })

  it('lets an expression that sets the eyes set them, and Reset face clears both', () => {
    applyFaceEntry(preset('eyes-left'))
    applyFaceEntry({ name: 'Eye roll smile', data: { values: { mouthSmileLeft: 1, eyeLookUpLeft: 1 } } })
    expect(v('eyeLookUpLeft')).toBe(1)
    expect(v('eyeLookOutLeft')).toBe(0) // the expression's own look replaced the last one
    resetFace()
    expect(v('eyeLookUpLeft')).toBe(0)
    expect(v('mouthSmileLeft')).toBe(0)
  })

  it('aims the eyes live from the look pad and undoes the whole drag as one step', () => {
    applyFaceEntry({ name: 'Smile', data: { values: { mouthSmileLeft: 0.5 } } })
    const before = faceSnapshot()
    for (const x of [0.2, 0.5, 0.9]) setGazeLive(x, 0.3)
    commitGaze(before)
    expect(readGaze().x).toBeCloseTo(0.9)
    expect(readGaze().y).toBeCloseTo(0.3)
    expect(v('mouthSmileLeft')).toBeCloseTo(0.5)
    undo()
    expect(readGaze().x).toBeCloseTo(0)
    expect(v('mouthSmileLeft')).toBeCloseTo(0.5) // the smile was before the drag
  })
})

// ---- on Face Rigger bones ----
const MARKERS = {
  eye_l: [0.5, 1, 0.5], eye_r: [-0.5, 1, 0.5], lid_l: [0.5, 1.12, 0.55], lid_r: [-0.5, 1.12, 0.55],
  brow_l: [0.55, 1.55, 0.3], brow_r: [-0.55, 1.55, 0.3], mouth_l: [0.4, -0.3, 0.3], mouth_r: [-0.4, -0.3, 0.3],
  nose: [0, 0.3, 0.8], lip_top: [0, -0.22, 0.45], lip_bottom: [0, -0.38, 0.42], chin: [0, -0.95, 0.35], jaw: [0, 0.2, -1.4],
}
function boneCharacter() {
  const geo = new THREE.PlaneGeometry(3.6, 4.4, 36, 44)
  geo.translate(0, 0.3, 0.3)
  const n = geo.attributes.position.count
  geo.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(new Uint16Array(n * 4).fill(0), 4))
  geo.setAttribute('skinWeight', new THREE.Float32BufferAttribute(new Float32Array(n * 4).map((_, k) => (k % 4 ? 0 : 1)), 4))
  const root = new THREE.Group()
  const head = new THREE.Bone()
  head.name = 'Head'
  root.add(head)
  const mesh = new THREE.SkinnedMesh(geo, new THREE.MeshStandardMaterial())
  mesh.name = 'Face'
  root.add(mesh)
  root.updateMatrixWorld(true)
  mesh.bind(new THREE.Skeleton([head]))
  return {
    root, bones: [head], meshes: [mesh], skinnedMeshes: [mesh], clips: [],
    info: { name: 'Face', clipNames: [], bones: [{ name: 'Head' }], meshes: [{ uuid: mesh.uuid, name: 'Face' }] },
    __poseRestQuats: new Map([[head, head.quaternion.clone()]]),
  }
}

describe('eye poses and expressions on face bones', () => {
  it('keeps the eye bones turned when an expression is applied', () => {
    initObjects(refs)
    initPosing(refs)
    initPartRig({ requestRender: () => {} })
    clearUndoHistory()
    const model = boneCharacter()
    __seedCharacterForTest('bones', model, scene)
    buildFaceRig(model, { markers: MARKERS, meshIndices: [0], mode: 'bones', strength: 1 })
    setPoseModel(model)
    const eye = model.bones.find((b) => b.name === 'Face_Eye_L')
    const jaw = model.bones.find((b) => b.name === 'Face_Jaw')
    const rest = eye.quaternion.clone()
    applyFaceEntry(preset('eyes-left'), { target: 'bones' })
    const looking = eye.quaternion.clone()
    expect(looking.angleTo(rest)).toBeGreaterThan(0.1)
    applyFaceEntry({ name: 'Open', data: { values: { jawOpen: 1 } } }, { target: 'bones' })
    expect(jaw.quaternion.angleTo(new THREE.Quaternion().fromArray(model.__faceRig.bones.rest.Face_Jaw))).toBeGreaterThan(0.1)
    expect(eye.quaternion.angleTo(looking)).toBeLessThan(1e-3) // still looking left
    applyFaceEntry(preset('eyes-ahead'), { target: 'bones' })
    expect(eye.quaternion.angleTo(rest)).toBeLessThan(1e-3)
    expect(jaw.quaternion.angleTo(new THREE.Quaternion().fromArray(model.__faceRig.bones.rest.Face_Jaw))).toBeGreaterThan(0.1) // mouth still open
  })

  // a face with a left eyeball of its own: how much of the eyeball the left eye bone holds
  function eyeHeld(eyes, id) {
    initObjects(refs)
    initPosing(refs)
    initPartRig({ requestRender: () => {} })
    const model = boneCharacter()
    const geo = new THREE.SphereGeometry(0.22, 16, 12)
    geo.translate(0.5, 1, 0.3)
    const n = geo.attributes.position.count
    geo.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(new Uint16Array(n * 4).fill(0), 4))
    geo.setAttribute('skinWeight', new THREE.Float32BufferAttribute(new Float32Array(n * 4).map((_, k) => (k % 4 ? 0 : 1)), 4))
    const ball = new THREE.SkinnedMesh(geo, new THREE.MeshStandardMaterial({ name: 'Eye' }))
    ball.name = 'Eyeball_L'
    model.root.add(ball)
    model.root.updateMatrixWorld(true)
    ball.bind(model.meshes[0].skeleton)
    model.meshes.push(ball)
    model.skinnedMeshes.push(ball)
    model.info.meshes.push({ uuid: ball.uuid, name: ball.name })
    __seedCharacterForTest(id, model, scene)
    buildFaceRig(model, { markers: MARKERS, meshIndices: [0, 1], mode: 'bones', strength: 1, eyes })
    const eyeIndex = ball.skeleton.bones.findIndex((b) => b.name === 'Face_Eye_L')
    const si = ball.geometry.attributes.skinIndex
    const sw = ball.geometry.attributes.skinWeight
    let held = 0
    for (let i = 0; i < si.count; i++) for (let k = 0; k < 4; k++) if (si.getComponent(i, k) === eyeIndex && sw.getComponent(i, k) > 0) held++
    return { held, n, model }
  }

  it('builds eye bones that hold nothing when the eyes should not turn', () => {
    const on = eyeHeld(true, 'eyes-on')
    expect(on.held).toBeGreaterThan(on.n / 2) // the eyeball turns with its bone
    const off = eyeHeld(false, 'eyes-off')
    expect(off.held).toBe(0)
    expect(off.model.__faceRig.spec.eyes).toBe(false)
  })
})
