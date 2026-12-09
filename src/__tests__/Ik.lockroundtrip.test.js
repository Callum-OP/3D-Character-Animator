import { describe, it, expect, beforeAll, beforeEach } from 'vitest'
import * as THREE from 'three'
import { useStore } from '../store.js'
import { initObjects } from '../three/objects.js'
import {
  initIk, setIkConfig, clearIk, stepIkPins, setIkTimeSource, lockBonesInPlace, setLockKey,
  applyFixedPinsForModel, fixedPinBonesForModel, hasFixedPinsForModel,
} from '../three/ikpins.js'
import { initAnimation, setAnimationModel, selectClip, scrub, stop, exportClipJSON, importClipJSON, setPinBaker } from '../three/animation.js'
import { keyCharacterPosition } from '../three/keyPosition.js'

// Lock a foot, unlock it on the last frame, Key position there, then save the clip to a file and open it again.
// The reopened clip must move the leg the way the clip played on screen with the lock on.

const CHAR = 1
let scene, model, now = 0

// Hips -> UpLeg -> Leg -> Foot. The clip walks the hips forward (travel in Hips.position) and moves the leg.
function buildModel() {
  const root = new THREE.Group()
  const mk = (name, x, y, z, parent) => { const b = new THREE.Bone(); b.name = name; b.position.set(x, y, z); parent.add(b); return b }
  const hips = mk('Hips', 0, 1, 0, root)
  const up = mk('LeftUpLeg', 0, 0, 0, hips)
  const low = mk('LeftLeg', 0, -0.5, 0, up)
  const foot = mk('LeftFoot', 0, -0.5, 0, low)
  const bones = [hips, up, low, foot]
  const mesh = new THREE.SkinnedMesh(new THREE.BufferGeometry(), new THREE.MeshBasicMaterial())
  mesh.bind(new THREE.Skeleton(bones))
  root.add(mesh)
  const times = [0, 0.5, 1]
  const rx = (v) => new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), v).toArray()
  const clip = new THREE.AnimationClip('Walk', 1, [
    new THREE.VectorKeyframeTrack('Hips.position', times, [0, 0.94, 0, 0.03, 0.9, 0.15, 0, 0.92, 0.3]),
    new THREE.QuaternionKeyframeTrack('LeftUpLeg.quaternion', times, [...rx(-0.25), ...rx(-0.1), ...rx(-0.3)]),
    new THREE.QuaternionKeyframeTrack('LeftLeg.quaternion', times, [...rx(0.5), ...rx(0.3), ...rx(0.6)]),
    new THREE.QuaternionKeyframeTrack('LeftFoot.quaternion', times, [...rx(0), ...rx(0.5), ...rx(-0.4)]),
  ])
  return { root, bones, skinnedMeshes: [mesh], meshes: [], skeleton: mesh.skeleton, clips: [clip], info: {} }
}

const refs = { requestRender: () => {}, suspendPosing: () => {}, resumePosing: () => {}, onTime: () => {}, setContinuousRender: () => {}, getObjectByUuid: () => null }

beforeAll(() => {
  scene = new THREE.Scene()
  const camera = new THREE.PerspectiveCamera(50, 1, 0.1, 100)
  camera.updateMatrixWorld(true)
  const r = { scene, camera, renderer: { domElement: document.createElement('canvas') }, controls: { enabled: true, locked: false }, requestRender: () => {}, getSceneScale: () => 2 }
  initObjects(r)
  initIk(r)
  initAnimation(refs)
  setPinBaker({ apply: applyFixedPinsForModel, bones: fixedPinBonesForModel, any: hasFixedPinsForModel })
  setIkTimeSource(() => now)
})

beforeEach(() => {
  clearIk(CHAR)
  if (model) scene.remove(model.root)
  model = buildModel()
  scene.add(model.root)
  setAnimationModel(model, `rt-${Math.random()}`)
  useStore.setState({
    activeCharacterId: CHAR, characters: {}, ikPins: [], ikEnabled: true, sceneObjects: [],
    modelInfo: { bones: model.bones.map((b) => ({ name: b.name })) },
    animData: { tracks: {}, root: [], meshes: {}, cameras: {}, cuts: [], morphs: {}, lights: {} },
    animFps: 10, animDuration: 1, duration: 1, activeClipName: 'Walk', playbackSource: 'clip',
    rippleRootEdit: false, replaceEditsForward: false, replaceEditsScope: 'both', blendNearbyEdits: false,
    importedClipNames: [],
  })
  setIkConfig(CHAR, model, true, [])
})

const TIMES = [0, 0.2, 0.4, 0.6, 0.8, 1]

// The pose of the leg relative to the hips (so where the whole body stands does not matter).
function legPose(t, pins) {
  now = t
  scrub(t)
  model.root.updateMatrixWorld(true)
  if (pins) stepIkPins()
  model.root.updateMatrixWorld(true)
  return model.bones.slice(1).map((b) => b.quaternion.clone())
}

function playClip(name, pins) {
  stop()
  setIkConfig(CHAR, model, pins, useStore.getState().ikPins)
  selectClip(name, {}, useStore.getState().animData)
  return TIMES.map((t) => legPose(t, pins))
}

const worstAngle = (x, y) => Math.max(...x.flatMap((frame, i) => frame.map((q, j) => q.angleTo(y[i][j]))))

describe.each([['position only', false], ['position and rotation', true]])('locked foot survives save → reopen (%s)', (_l, rotation) => {
  it('saving the clip while parked on the last frame after Key position bakes the lock as it plays', () => {
    selectClip('Walk', {}, useStore.getState().animData)
    legPose(0.3, true)
    lockBonesInPlace(['LeftFoot'], { characterId: CHAR, rotation })
    setLockKey(useStore.getState().ikPins[0].id, 1, false)
    legPose(1, true)
    keyCharacterPosition({ time: 1, preserveMotion: true, loop: false, speed: 1 })
    legPose(1, true) // parked on the last frame, where the body has walked forward

    const json = JSON.parse(JSON.stringify(exportClipJSON('Walk')))
    const shown = playClip('Walk', true) // the clip as it plays with the lock on
    const back = importClipJSON(json)
    const reopened = playClip(back, false) // the file, opened somewhere without the lock
    expect(worstAngle(shown, reopened)).toBeLessThan(0.01)
    const reopenedLocked = playClip(back, true) // opened in the same scene, the lock still on
    expect(worstAngle(shown, reopenedLocked)).toBeLessThan(0.01)
  })
})
