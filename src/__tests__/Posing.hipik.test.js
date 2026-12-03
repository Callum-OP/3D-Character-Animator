import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import fs from 'node:fs'
import * as THREE from 'three'
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js'
import {
  initPosing, disposePosing, setPoseModel, selectBone, selectBones, setPosingEnabled,
  setBoneGizmoMode, setLockHipMovement, setHipMovementMode, simulateSingleMoveForTest, simulateGroupMoveForTest,
  getBoneGizmoForTest, getBoneKeyPoses, getPose, applyPose, undo, redo,
} from '../three/posing.js'
import { setLimitsEnabled } from '../three/limits.js'
import { initAnimation, setAnimationModel, selectEdit, scrub } from '../three/animation.js'

const pos = (bone) => bone.getWorldPosition(new THREE.Vector3())
const rot = (bone) => bone.getWorldQuaternion(new THREE.Quaternion())
const distance = (bone, start) => pos(bone).distanceTo(start)

function makeRig() {
  const root = new THREE.Group()
  root.position.set(1, 0.3, -2)
  root.rotation.y = 0.3
  const bones = {}
  const add = (name, parent, x, y, z) => {
    const bone = new THREE.Bone()
    bone.name = name
    bone.position.set(x, y, z)
    parent.add(bone)
    bones[name] = bone
    return bone
  }
  const hips = add('Hips', root, 0, 1, 0)
  const spine = add('Spine', hips, 0, 0.15, 0)
  const chest = add('Spine1', spine, 0, 0.3, 0)
  add('Neck', chest, 0, 0.3, 0)
  for (const [side, sign] of [['Left', 1], ['Right', -1]]) {
    const upperArm = add(`${side}Arm`, chest, sign * 0.22, 0.15, 0)
    const elbow = add(`${side}ForeArm`, upperArm, sign * 0.3, 0, 0.12)
    add(`${side}Hand`, elbow, sign * 0.3, 0, -0.12)
    const thigh = add(`${side}UpLeg`, hips, sign * 0.18, -0.08, 0)
    const knee = add(`${side}Leg`, thigh, 0, -0.45, 0.12)
    add(`${side}Foot`, knee, 0, -0.45, -0.12)
  }
  root.updateMatrixWorld(true)
  return { root, bones: Object.values(bones), byName: bones, meshes: [], skinnedMeshes: [], clips: [], info: {} }
}

describe('hip movement IK', () => {
  let rig, b, offset
  beforeEach(() => {
    const scene = new THREE.Scene()
    initPosing({
      scene, camera: new THREE.PerspectiveCamera(), renderer: { domElement: document.createElement('canvas') },
      controls: { enabled: true, locked: false }, requestRender() {},
    })
    rig = makeRig()
    b = rig.byName
    scene.add(rig.root)
    setPoseModel(rig)
    setLimitsEnabled(false)
    setPosingEnabled(true)
    setLockHipMovement(false)
    setHipMovementMode('limit')
    setBoneGizmoMode('translate')
    selectBone('Hips')
    offset = new THREE.Vector3(0.04, -0.04, 0.02)
  })

  afterEach(() => {
    disposePosing()
    setLimitsEnabled(true)
  })

  it('bends the torso and limbs while keeping reachable hands and feet in place', () => {
    const names = ['Hips', 'Spine', 'Neck', 'LeftUpLeg', 'RightUpLeg', 'LeftLeg', 'RightLeg', 'LeftFoot', 'RightFoot', 'LeftForeArm', 'RightForeArm', 'LeftHand', 'RightHand']
    const before = Object.fromEntries(names.map((name) => [name, pos(b[name])]))
    const rotations = Object.fromEntries(['LeftHand', 'RightHand', 'LeftFoot', 'RightFoot'].map((name) => [name, rot(b[name])]))
    const rootPosition = rig.root.position.clone()
    simulateSingleMoveForTest(before.Hips.clone().add(offset))
    expect(distance(b.Hips, before.Hips.clone().add(offset))).toBeLessThan(1e-6)
    expect(rig.root.position.distanceTo(rootPosition)).toBeLessThan(1e-6)
    expect(b.Spine.quaternion.angleTo(new THREE.Quaternion())).toBeGreaterThan(0.02)
    expect(b.LeftUpLeg.quaternion.angleTo(new THREE.Quaternion())).toBeGreaterThan(0.02)
    expect(b.RightUpLeg.quaternion.angleTo(new THREE.Quaternion())).toBeGreaterThan(0.02)
    for (const name of ['LeftHand', 'RightHand', 'LeftFoot', 'RightFoot']) {
      expect(distance(b[name], before[name]), name).toBeLessThan(0.015)
      expect(rot(b[name]).angleTo(rotations[name]), name).toBeLessThan(0.01)
    }
    undo()
    for (const name of names) expect(distance(b[name], before[name]), name).toBeLessThan(1e-6)
    redo()
    for (const name of ['LeftHand', 'RightHand', 'LeftFoot', 'RightFoot']) expect(distance(b[name], before[name]), name).toBeLessThan(0.015)
  })

  it('solves each drag tick from the original pose and restores it when dragged back', () => {
    const initialPose = getPose()
    const start = pos(b.Hips)
    const control = getBoneGizmoForTest()._parts.translate
    control.dispatchEvent({ type: 'mouseDown' })
    control.object.position.copy(start.clone().add(offset))
    control.dispatchEvent({ type: 'objectChange' })
    control.object.position.copy(start)
    control.dispatchEvent({ type: 'objectChange' })
    control.dispatchEvent({ type: 'mouseUp' })
    expect(pos(b.Hips).distanceTo(start)).toBeLessThan(1e-6)
    expect(getPose().positionOffsets).toEqual(initialPose.positionOffsets)
    for (const [name, q] of Object.entries(initialPose.bones)) {
      expect(b[name].quaternion.angleTo(new THREE.Quaternion().fromArray(q)), name).toBeLessThan(1e-6)
    }
  })

  it('does not add an undo step for a stationary hip drag', () => {
    const start = pos(b.Hips)
    simulateSingleMoveForTest(start.clone().add(offset))
    simulateSingleMoveForTest(pos(b.Hips))
    undo()
    expect(pos(b.Hips).distanceTo(start)).toBeLessThan(1e-6)
  })

  it('preserves local bone positions under a scaled and rotated character', () => {
    rig.root.scale.set(1.3, 0.8, 1.1)
    rig.root.rotation.set(0.1, 0.3, -0.15)
    rig.root.updateWorldMatrix(true, true)
    const names = ['LeftLeg', 'RightLeg', 'LeftFoot', 'RightFoot', 'LeftForeArm', 'RightForeArm', 'LeftHand', 'RightHand']
    const before = Object.fromEntries(names.map((name) => [name, b[name].position.clone()]))
    simulateSingleMoveForTest(pos(b.Hips).add(offset))
    for (const name of names) expect(b[name].position.distanceTo(before[name]), name).toBeLessThan(1e-6)
  })

  it('limits distant hip movement without stretching limbs and keeps the gizmo on the hip', () => {
    const start = pos(b.Hips)
    const feet = [pos(b.LeftFoot), pos(b.RightFoot)]
    const positions = new Map(rig.bones.filter((bone) => bone !== b.Hips).map((bone) => [bone, bone.position.clone()]))
    const control = getBoneGizmoForTest()._parts.translate
    simulateSingleMoveForTest(start.clone().add(new THREE.Vector3(0, 3, 0)))
    expect(pos(b.Hips).distanceTo(start)).toBeLessThan(1)
    expect(control.object.position.distanceTo(pos(b.Hips))).toBeLessThan(1e-6)
    expect(distance(b.LeftFoot, feet[0])).toBeLessThan(0.015)
    expect(distance(b.RightFoot, feet[1])).toBeLessThan(0.015)
    for (const [bone, position] of positions) expect(bone.position.distanceTo(position), bone.name).toBeLessThan(1e-8)
  })

  it('lets extremities follow distant hips without stretching bones or changing their orientation', () => {
    setHipMovementMode('follow')
    const start = pos(b.Hips)
    const names = ['LeftHand', 'RightHand', 'LeftFoot', 'RightFoot']
    const before = Object.fromEntries(names.map((name) => [name, pos(b[name])]))
    const orientations = Object.fromEntries(names.map((name) => [name, rot(b[name])]))
    const positions = new Map(rig.bones.filter((bone) => bone !== b.Hips).map((bone) => [bone, bone.position.clone()]))
    simulateSingleMoveForTest(start.clone().add(offset))
    for (const name of names) expect(distance(b[name], before[name]), name).toBeLessThan(0.015)
    undo()
    const target = start.clone().add(new THREE.Vector3(0, 3, 0))
    simulateSingleMoveForTest(target)
    expect(distance(b.Hips, target)).toBeLessThan(1e-6)
    for (const name of names) {
      expect(distance(b[name], before[name]), name).toBeGreaterThan(0.5)
      expect(rot(b[name]).angleTo(orientations[name]), name).toBeLessThan(1e-6)
    }
    for (const [bone, position] of positions) expect(bone.position.distanceTo(position), bone.name).toBeLessThan(1e-8)
    undo()
    expect(distance(b.Hips, start)).toBeLessThan(1e-6)
    redo()
    expect(distance(b.Hips, target)).toBeLessThan(1e-6)
  })

  it('preserves the solved pose in saved data and hip animation keys', () => {
    initAnimation({
      requestRender() {}, setContinuousRender() {}, getObjectByUuid: () => null,
      suspendPosing() {}, resumePosing() {}, onTime() {}, onEnded() {},
    })
    setAnimationModel(rig, 'hip-ik-test')
    const original = getPose()
    const startEntries = getBoneKeyPoses('Hips')
    const initial = Object.fromEntries(['Hips', 'Neck', 'LeftHand', 'RightFoot'].map((name) => [name, pos(b[name])]))
    simulateSingleMoveForTest(pos(b.Hips).add(offset))
    const moved = getPose()
    const expected = Object.fromEntries(['Hips', 'Neck', 'LeftHand', 'RightFoot'].map((name) => [name, pos(b[name])]))
    const entries = getBoneKeyPoses('Hips')
    expect(entries.map((entry) => entry.name)).toEqual(expect.arrayContaining(['Hips', 'Spine', 'LeftUpLeg', 'RightFoot', 'LeftArm', 'RightHand']))
    const starts = new Map(startEntries.map((entry) => [entry.name, entry]))
    const tracks = Object.fromEntries(entries.map(({ name, quat, pos: position }) => [name, [
      { time: 0, quat: starts.get(name).quat, pos: starts.get(name).pos },
      { time: 1, quat, pos: position },
    ]]))
    applyPose(original)
    applyPose(moved)
    for (const [name, point] of Object.entries(expected)) expect(distance(b[name], point), name).toBeLessThan(1e-6)
    applyPose(original)
    selectEdit({ tracks }, 1)
    scrub(0)
    for (const [name, point] of Object.entries(initial)) expect(distance(b[name], point), name).toBeLessThan(1e-5)
    scrub(1)
    for (const [name, point] of Object.entries(expected)) expect(distance(b[name], point), name).toBeLessThan(1e-5)
  })

  it('solves unselected extremities during group movement and restores all joints on undo', () => {
    selectBones(['Hips', 'LeftHand'])
    offset.set(-0.08, -0.03, 0.02)
    const initial = Object.fromEntries(['Hips', 'LeftHand', 'RightHand', 'LeftFoot', 'RightFoot'].map((name) => [name, pos(b[name])]))
    simulateGroupMoveForTest(offset)
    expect(distance(b.Hips, initial.Hips.clone().add(offset))).toBeLessThan(1e-6)
    expect(distance(b.LeftHand, initial.LeftHand.clone().add(offset))).toBeLessThan(0.02)
    for (const name of ['RightHand', 'LeftFoot', 'RightFoot']) expect(distance(b[name], initial[name]), name).toBeLessThan(0.02)
    undo()
    for (const [name, point] of Object.entries(initial)) expect(distance(b[name], point), name).toBeLessThan(1e-6)
  })

  it('uses the limited hip displacement for other selected bones in a large group move', () => {
    selectBones(['Hips', 'LeftHand'])
    const hip = pos(b.Hips)
    const hand = pos(b.LeftHand)
    const foot = pos(b.RightFoot)
    simulateGroupMoveForTest(new THREE.Vector3(0, 3, 0))
    const actual = pos(b.Hips).sub(hip)
    expect(actual.length()).toBeLessThan(1)
    expect(distance(b.LeftHand, hand.add(actual))).toBeLessThan(0.03)
    expect(distance(b.RightFoot, foot)).toBeLessThan(0.015)
    undo()
    expect(distance(b.Hips, hip)).toBeLessThan(1e-6)
  })

  it('keeps reachable feet near their starting positions with limb limits enabled', () => {
    setLimitsEnabled(true)
    const feet = [pos(b.LeftFoot), pos(b.RightFoot)]
    simulateSingleMoveForTest(pos(b.Hips).add(offset))
    expect(distance(b.LeftFoot, feet[0])).toBeLessThan(0.04)
    expect(distance(b.RightFoot, feet[1])).toBeLessThan(0.04)
  })

  it('stabilizes limbs on the bundled character with the default joint limits', async () => {
    const file = fs.readFileSync('public/models/Base_rigged.glb')
    const gltf = await new GLTFLoader().parseAsync(Uint8Array.from(file).buffer, '')
    const bones = []
    gltf.scene.traverse((node) => { if (node.isBone) bones.push(node) })
    const byName = Object.fromEntries(bones.map((bone) => [bone.name, bone]))
    setPoseModel({ root: gltf.scene, bones })
    setLimitsEnabled(true)
    selectBone('Hips')
    const names = ['Hips', 'LeftFoot', 'RightFoot', 'LeftHand', 'RightHand', 'LeftLeg', 'RightLeg', 'LeftForeArm', 'RightForeArm']
    const before = Object.fromEntries(names.map((name) => [name, pos(byName[name])]))
    const orientations = Object.fromEntries(names.slice(1).map((name) => [name, rot(byName[name])]))
    const legLength = before.Hips.distanceTo(before.LeftFoot)
    const move = new THREE.Vector3(legLength * 0.05, -legLength * 0.05, 0)
    const localPositions = new Map(bones.filter((bone) => bone !== byName.Hips).map((bone) => [bone, bone.position.clone()]))
    const footVertices = []
    gltf.scene.updateMatrixWorld(true)
    gltf.scene.traverse((mesh) => {
      if (!mesh.isSkinnedMesh) return
      const indices = mesh.geometry.attributes.skinIndex
      const weights = mesh.geometry.attributes.skinWeight
      if (!indices || !weights) return
      const feet = new Set(mesh.skeleton.bones.flatMap((bone, index) => bone === byName.LeftFoot || bone === byName.RightFoot ? [index] : []))
      for (let i = 0; i < indices.count; i++) {
        let weight = 0
        for (let j = 0; j < 4; j++) if (feet.has(indices.getComponent(i, j))) weight += weights.getComponent(i, j)
        if (weight > 0.99) footVertices.push({ mesh, index: i, before: mesh.localToWorld(mesh.getVertexPosition(i, new THREE.Vector3())) })
      }
    })
    expect(footVertices.length).toBeGreaterThan(0)
    simulateSingleMoveForTest(before.Hips.clone().add(move))
    expect(distance(byName.Hips, before.Hips)).toBeGreaterThan(move.length() * 0.2)
    for (const name of ['LeftFoot', 'RightFoot', 'LeftHand', 'RightHand']) {
      expect(distance(byName[name], before[name]), name).toBeLessThan(legLength * 0.02)
      expect(rot(byName[name]).angleTo(orientations[name]), name).toBeLessThan(0.03)
    }
    gltf.scene.updateMatrixWorld(true)
    for (const { mesh, index, before: vertex } of footVertices) {
      expect(mesh.localToWorld(mesh.getVertexPosition(index, new THREE.Vector3())).distanceTo(vertex)).toBeLessThan(legLength * 0.03)
    }
    for (const [bone, position] of localPositions) expect(bone.position.distanceTo(position), bone.name).toBeLessThan(1e-8)
    setHipMovementMode('follow')
    simulateSingleMoveForTest(before.Hips.clone().add(new THREE.Vector3(0, legLength * 3, 0)))
    for (const [bone, position] of localPositions) expect(bone.position.distanceTo(position), bone.name).toBeLessThan(1e-8)
    for (const name of ['LeftFoot', 'RightFoot', 'LeftHand', 'RightHand']) {
      expect(distance(byName[name], before[name]), name).toBeGreaterThan(legLength)
      expect(rot(byName[name]).angleTo(orientations[name]), name).toBeLessThan(0.03)
    }
  })
})
