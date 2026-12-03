import { beforeEach, afterEach, describe, expect, it } from 'vitest'
import * as THREE from 'three'
import { useStore } from '../store.js'
import { initAnimation, setAnimationModel, selectEdit, scrub } from '../three/animation.js'
import { applyBodyEntry, saveCurrentBodyPose } from '../three/poseLibraryActions.js'
import { deleteEntry } from '../three/poseLibraryStore.js'
import {
  initPosing, disposePosing, setPoseModel, selectBone, selectBones, setBoneGizmoMode,
  setLockHipMovement, simulateSingleMoveForTest, simulateGroupMoveForTest,
  getPose, applyPose, getPosedBones, getBoneKeyPoses, getBoneGizmoForTest, setPosingEnabled, resetBone, resetPose, undo, redo,
} from '../three/posing.js'

const world = (bone) => bone.getWorldPosition(new THREE.Vector3())
const close = (a, b) => expect(a.distanceTo(b)).toBeLessThan(1e-6)

describe('hip movement', () => {
  let root, hips, spine, shoulder, leg, object, model

  beforeEach(() => {
    const scene = new THREE.Scene()
    initPosing({
      scene, camera: new THREE.PerspectiveCamera(),
      renderer: { domElement: document.createElement('canvas') },
      controls: { enabled: true, locked: false }, requestRender: () => {},
    })
    root = new THREE.Group()
    root.position.set(3, 1, -2)
    root.rotation.set(0.1, 0.6, 0.2)
    root.scale.set(2, 1.5, 0.8)
    hips = new THREE.Bone()
    hips.name = 'Hips'
    hips.position.set(0, 1, 0)
    hips.rotation.z = 0.3
    spine = new THREE.Bone()
    spine.name = 'Spine'
    spine.position.set(0, 1, 0)
    shoulder = new THREE.Bone()
    shoulder.name = 'LeftShoulder'
    shoulder.position.set(0.5, 0.6, 0)
    spine.add(shoulder)
    leg = new THREE.Bone()
    leg.name = 'LeftUpLeg'
    leg.position.set(0.3, -0.5, 0)
    root.add(hips)
    const helper = new THREE.Group()
    helper.rotation.y = 0.4
    helper.scale.set(1, 0.8, 1.2)
    helper.add(leg)
    hips.add(spine, helper)
    object = new THREE.Object3D()
    object.position.set(1, 0, 0)
    root.add(object)
    scene.add(root)
    model = { root, bones: [hips, spine, shoulder, leg] }
    setPoseModel(model)
    setLockHipMovement(false)
    setBoneGizmoMode('translate')
    setPosingEnabled(true)
    selectBone('Hips')
  })

  afterEach(() => disposePosing())

  it('moves the hip and bends the available torso without moving the character object, with undo and redo', () => {
    expect(useStore.getState().lockHipMovement).toBe(false)
    const bones = [hips, spine, shoulder, leg]
    const before = bones.map(world)
    const localPositions = bones.slice(1).map((bone) => bone.position.clone())
    const rootPos = root.position.clone()
    const objectPos = world(object)
    const offset = new THREE.Vector3(0.4, -0.2, 0.3)
    const target = before[0].clone().add(offset)
    simulateSingleMoveForTest(target)
    ;[hips, spine, leg].forEach((bone) => {
      const i = bones.indexOf(bone)
      close(world(bone), before[i].clone().add(offset))
    })
    expect(world(shoulder).distanceTo(before[2].clone().add(offset))).toBeGreaterThan(0.01)
    const after = bones.map(world)
    bones.slice(1).forEach((bone, i) => close(bone.position, localPositions[i]))
    close(root.position, rootPos)
    close(world(object), objectPos)
    undo()
    bones.forEach((bone, i) => close(world(bone), before[i]))
    close(world(getBoneGizmoForTest()._parts.translate.object), before[0])
    redo()
    bones.forEach((bone, i) => close(world(bone), after[i]))
    close(world(getBoneGizmoForTest()._parts.translate.object), target)
  })

  it('locks hip movement when requested, and allows it again when unlocked', () => {
    const before = world(hips)
    setLockHipMovement(true)
    simulateSingleMoveForTest(before.clone().add(new THREE.Vector3(0.5, 0, 0)))
    close(world(hips), before)
    setLockHipMovement(false)
    simulateSingleMoveForTest(before.clone().add(new THREE.Vector3(0.5, 0, 0)))
    expect(world(hips).distanceTo(before)).toBeGreaterThan(0.49)
  })

  it('moves the hip with the combined gizmo too', () => {
    setBoneGizmoMode('combined')
    const before = world(hips)
    const child = world(spine)
    simulateSingleMoveForTest(before.clone().add(new THREE.Vector3(0, 0.3, 0)))
    close(world(hips), before.clone().add(new THREE.Vector3(0, 0.3, 0)))
    close(world(spine), child.clone().add(new THREE.Vector3(0, 0.3, 0)))
  })

  it('preserves offsets in saved poses, reset, and pose key data', () => {
    const original = getPose()
    const before = [hips, spine, leg].map(world)
    const offset = new THREE.Vector3(0.3, 0.1, -0.2)
    const target = before[0].clone().add(offset)
    simulateSingleMoveForTest(target)
    const moved = getPose()
    expect(Object.keys(moved.positionOffsets)).toEqual(['Hips'])
    expect(getPosedBones().map((entry) => entry.name)).toEqual(['Hips', 'Spine'])
    expect(getBoneKeyPoses('Hips').map((entry) => entry.name)).toEqual(['Hips', 'Spine'])
    resetPose()
    ;[hips, spine, leg].forEach((bone, i) => close(world(bone), before[i]))
    undo()
    close(world(hips), target)
    applyPose(original)
    ;[hips, spine, leg].forEach((bone, i) => close(world(bone), before[i]))
    applyPose(moved)
    close(world(hips), target)
    close(world(spine), before[1].clone().add(offset))
    close(world(leg), before[2].clone().add(offset))
  })

  it('resetting the hip restores its position and carries its descendants back, undoably', () => {
    const before = [hips, spine, leg].map(world)
    const offset = new THREE.Vector3(0.2, -0.1, 0)
    simulateSingleMoveForTest(before[0].clone().add(offset))
    resetBone('Hips')
    ;[hips, spine, leg].forEach((bone, i) => close(world(bone), before[i]))
    undo()
    ;[hips, spine, leg].forEach((bone, i) => close(world(bone), before[i].clone().add(offset)))
  })

  it('moves an included hip in group Move and undoes the entire edit', () => {
    selectBones(['Hips', 'Spine'])
    const before = [hips, spine, leg].map(world)
    const offset = new THREE.Vector3(0.2, 0, 0)
    simulateGroupMoveForTest(offset)
    close(world(hips), before[0].clone().add(offset))
    close(world(spine), before[1].clone().add(offset))
    close(world(leg), before[2].clone().add(offset))
    undo()
    ;[hips, spine, leg].forEach((bone, i) => close(world(bone), before[i]))
  })

  it('plays a keyed hip position and carries its descendants', () => {
    initAnimation({
      requestRender() {}, setContinuousRender() {}, getObjectByUuid: () => null,
      suspendPosing() {}, resumePosing() {}, onTime() {}, onEnded() {},
    })
    model.meshes = []
    model.skinnedMeshes = []
    model.clips = []
    model.info = {}
    setAnimationModel(model, 'hip-key-test')
    const before = [hips, spine, leg].map(world)
    const offset = new THREE.Vector3(0.4, 0.2, 0)
    const target = before[0].clone().add(offset)
    simulateSingleMoveForTest(target)
    const entries = getBoneKeyPoses('Hips')
    const tracks = Object.fromEntries(entries.map(({ name, quat, pos }) => [name, [{ time: 0, quat, pos }]]))
    resetPose()
    selectEdit({ tracks }, 1)
    scrub(0)
    close(world(hips), target)
    close(world(spine), before[1].clone().add(offset))
    close(world(leg), before[2].clone().add(offset))
  })

  it('round-trips hip movement through the pose library on the same rig', async () => {
    initAnimation({
      requestRender() {}, setContinuousRender() {}, getObjectByUuid: () => null,
      suspendPosing() {}, resumePosing() {}, onTime() {}, onEnded() {},
    })
    Object.assign(model, { meshes: [], skinnedMeshes: [], clips: [], info: {} })
    setAnimationModel(model, 'hip-library-test')
    const before = [hips, spine, leg].map(world)
    const offset = new THREE.Vector3(0.2, 0.1, 0)
    const target = before[0].clone().add(offset)
    simulateSingleMoveForTest(target)
    const entry = await saveCurrentBodyPose('Hip move test')
    try {
      resetPose()
      await applyBodyEntry(entry, { keepHands: false })
      close(world(hips), target)
      close(world(spine), before[1].clone().add(offset))
      close(world(leg), before[2].clone().add(offset))
    } finally {
      await deleteEntry(entry.id)
    }
  })
})
