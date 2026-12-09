import { beforeEach, describe, expect, it } from 'vitest'
import * as THREE from 'three'
import { useStore } from '../store.js'
import { performUndo, performRedo } from '../three/undoPriority.js'
import { clearUndoHistory } from '../three/undoHistory.js'
import { beginShapeKeyEdit, endShapeKeyEdit, setShapeKeysUndoable } from '../three/shapeKeyHistory.js'
import { initObjects } from '../three/objects.js'
import { initPosing, setPoseModel, beginBoneAdjust, endBoneAdjust, setBoneEulerDelta } from '../three/posing.js'
import { initPartRig } from '../three/partRig.js'
import { __seedCharacterForTest } from '../three/scene.js'
import { buildFaceRig } from '../three/faceRig.js'
import { applyFaceEntry } from '../three/faceActions.js'

function meshWithKeys(names) {
  const g = new THREE.BoxGeometry()
  g.morphAttributes.position = names.map(() => new THREE.Float32BufferAttribute(new Float32Array(g.attributes.position.count * 3), 3))
  const mesh = new THREE.Mesh(g, new THREE.MeshBasicMaterial())
  mesh.updateMorphTargets()
  names.forEach((n, i) => (mesh.morphTargetDictionary[n] = i))
  return mesh
}
const undo = () => performUndo(useStore.getState())
const redo = () => performRedo(useStore.getState())

describe('Shape-key undo', () => {
  beforeEach(() => clearUndoHistory())

  it('records a whole slider drag as one step, and undoes and redoes it', () => {
    const face = meshWithKeys(['jawOpen', 'mouthSmileLeft'])
    const teeth = meshWithKeys(['jawOpen'])
    const targets = [{ mesh: face, idx: 0 }, { mesh: teeth, idx: 0 }]
    face.morphTargetInfluences[0] = 0.1
    for (const v of [0.2, 0.5, 0.8]) {
      beginShapeKeyEdit(targets) // every change of the drag calls it: only the first counts
      face.morphTargetInfluences[0] = v
      teeth.morphTargetInfluences[0] = v
    }
    const before = useStore.getState().shapeKeyVersion
    expect(endShapeKeyEdit()).toBe(true)
    undo()
    expect(face.morphTargetInfluences[0]).toBeCloseTo(0.1)
    expect(teeth.morphTargetInfluences[0]).toBe(0)
    expect(useStore.getState().shapeKeyVersion).toBeGreaterThan(before) // the sliders re-read
    redo()
    expect(face.morphTargetInfluences[0]).toBeCloseTo(0.8)
    expect(teeth.morphTargetInfluences[0]).toBeCloseTo(0.8)
    // one step only: a second undo goes back to 0.1 and no further
    undo()
    undo()
    expect(face.morphTargetInfluences[0]).toBeCloseTo(0.1)
  })

  it('ends the step when the pointer is let go', () => {
    const face = meshWithKeys(['browInnerUp'])
    beginShapeKeyEdit([{ mesh: face, idx: 0 }])
    face.morphTargetInfluences[0] = 0.6
    window.dispatchEvent(new Event('pointerup'))
    face.morphTargetInfluences[0] = 0.9 // after the gesture: not part of it
    undo()
    expect(face.morphTargetInfluences[0]).toBe(0)
  })

  it('records nothing when nothing changed', () => {
    const face = meshWithKeys(['eyeBlinkLeft'])
    face.morphTargetInfluences[0] = 0.4
    beginShapeKeyEdit([{ mesh: face, idx: 0 }])
    expect(endShapeKeyEdit()).toBe(false)
    expect(setShapeKeysUndoable([{ mesh: face, idx: 0 }], 0.4)).toBe(false)
  })

  it('makes a single change (a typed value, the 0 button) one step', () => {
    const face = meshWithKeys(['cheekPuff'])
    face.morphTargetInfluences[0] = 0.7
    expect(setShapeKeysUndoable([{ mesh: face, idx: 0 }], 0)).toBe(true)
    expect(face.morphTargetInfluences[0]).toBe(0)
    undo()
    expect(face.morphTargetInfluences[0]).toBeCloseTo(0.7)
  })
})

// ---- Face bones: they are ordinary bones to the pose tools, so turning one (slider, gizmo, expression) undoes ----

const MARKERS = {
  eye_l: [0.5, 1, 0.2], eye_r: [-0.5, 1, 0.2], lid_l: [0.5, 1.2, 0.25], lid_r: [-0.5, 1.2, 0.25],
  lidlow_l: [0.5, 0.85, 0.25], lidlow_r: [-0.5, 0.85, 0.25], corner_l: [0.8, 1, 0.15], corner_r: [-0.8, 1, 0.15],
  brow_l: [0.55, 1.55, 0.3], brow_r: [-0.55, 1.55, 0.3], mouth_l: [0.4, -0.3, 0.3], mouth_r: [-0.4, -0.3, 0.3],
  nose: [0, 0.3, 0.8], lip_top: [0, -0.22, 0.45], lip_bottom: [0, -0.38, 0.42], chin: [0, -0.95, 0.35], jaw: [0, 0.2, -1.4],
}

function faceCharacter() {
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

describe('Face bone undo', () => {
  const scene = new THREE.Scene()
  const refs = { scene, camera: new THREE.PerspectiveCamera(), renderer: { domElement: document.createElement('canvas') }, controls: { enabled: true }, requestRender: () => {} }

  function setup() {
    initObjects(refs)
    initPosing(refs)
    initPartRig({ requestRender: () => {} })
    clearUndoHistory()
    const model = faceCharacter()
    __seedCharacterForTest('face', model, scene)
    buildFaceRig(model, { markers: MARKERS, meshIndices: [0], mode: 'bones', strength: 1 })
    setPoseModel(model) // what the app's bones-changed hook does
    clearUndoHistory()
    return model
  }

  it('undoes and redoes turning a face bone with the rotation sliders', () => {
    const model = setup()
    const jaw = model.bones.find((b) => b.name === 'Face_Jaw')
    const rest = jaw.quaternion.clone()
    beginBoneAdjust('Face_Jaw')
    setBoneEulerDelta('Face_Jaw', { x: 10, y: 0, z: 0 })
    setBoneEulerDelta('Face_Jaw', { x: 20, y: 0, z: 0 })
    endBoneAdjust()
    const turned = jaw.quaternion.clone()
    expect(turned.angleTo(rest)).toBeGreaterThan(0.3)
    undo()
    expect(jaw.quaternion.angleTo(rest)).toBeLessThan(1e-6)
    redo()
    expect(jaw.quaternion.angleTo(turned)).toBeLessThan(1e-6)
  })

  it('undoes an expression applied to the face bones as one step', () => {
    const model = setup()
    const jaw = model.bones.find((b) => b.name === 'Face_Jaw')
    const rest = jaw.quaternion.clone()
    applyFaceEntry({ name: 'Open', data: { values: { jawOpen: 1, mouthSmileLeft: 1 } } }, { target: 'bones' })
    expect(jaw.quaternion.angleTo(rest)).toBeGreaterThan(0.1)
    undo()
    expect(jaw.quaternion.angleTo(rest)).toBeLessThan(1e-6)
    for (const name of model.__faceRig.bones.names) {
      const b = model.bones.find((x) => x.name === name)
      expect(b.quaternion.angleTo(new THREE.Quaternion().fromArray(model.__faceRig.bones.rest[name]))).toBeLessThan(1e-6)
    }
  })
})
