import { describe, it, expect } from 'vitest'
import * as THREE from 'three'
import { useStore } from '../store.js'
import { initAnimation, setAnimationModel, selectEdit, scrub, stop, getRootRestPlacement } from '../three/animation.js'
import { keyCharacterPosition } from '../three/keyPosition.js'

// Keying a frame must only change that frame (and what comes after it, with carry / replace on).
// The character's rest — its placement and pose before any key reaches it — must never change.

function buildModel() {
  const root = new THREE.Group()
  const mk = (name, x, y, z, parent) => {
    const b = new THREE.Bone()
    b.name = name
    b.position.set(x, y, z)
    parent.add(b)
    return b
  }
  const hips = mk('Hips', 0, 0.9, 0, root)
  const spine = mk('Spine', 0, 0.2, 0, hips)
  const arm = mk('LeftArm', 0.2, 0.3, 0, spine)
  const bones = [hips, spine, arm]
  const mesh = new THREE.SkinnedMesh(new THREE.BufferGeometry(), new THREE.MeshBasicMaterial())
  mesh.bind(new THREE.Skeleton(bones))
  root.add(mesh)
  return { root, bones, skinnedMeshes: [mesh], meshes: [], skeleton: mesh.skeleton, clips: [], info: {} }
}

const refs = {
  requestRender() {}, setContinuousRender() {}, getObjectByUuid: () => null,
  suspendPosing() {}, resumePosing() {}, onTime() {}, onEnded() {},
}

let counter = 0
function load(extra = {}) {
  initAnimation(refs)
  const model = buildModel()
  setAnimationModel(model, `rest-${++counter}`)
  useStore.setState({
    animData: { tracks: {}, root: [], meshes: {}, cameras: {}, cuts: [], morphs: {}, lights: {} },
    animFps: 24, animDuration: 2, duration: 2, activeClipName: null, playbackSource: 'edit',
    rippleRootEdit: false, replaceEditsForward: false, replaceEditsScope: 'both', blendNearbyEdits: false,
    ...extra,
  })
  return model
}

const yaw = (angle) => new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), angle)
const angleBetween = (a, b) => new THREE.Quaternion().fromArray(a).angleTo(new THREE.Quaternion().fromArray(b))
const IDENTITY = [0, 0, 0, 1]

function arm(time) {
  const data = useStore.getState().animData
  selectEdit(data, 2, {})
  scrub(time)
}

function key(time) {
  return keyCharacterPosition({ time, preserveMotion: true, loop: false, speed: 1 })
}

const modes = [
  ['plain', {}],
  ['carry edits forward', { rippleRootEdit: true }],
  ['replace edits forward (both)', { replaceEditsForward: true, replaceEditsScope: 'both' }],
  ['replace edits forward (movement)', { replaceEditsForward: true, replaceEditsScope: 'movement' }],
]

describe.each(modes)('rest stays put when keying a frame (%s)', (_label, extra) => {
  it('turning the whole character at a later frame leaves frame 0 and the rest placement alone', () => {
    const model = load(extra)
    arm(0)
    key(0) // a first key at frame 0, untouched
    arm(20 / 24)
    model.root.quaternion.premultiply(yaw(1))
    key(20 / 24)
    scrub(0)
    expect(angleBetween(model.root.quaternion.toArray(), IDENTITY)).toBeLessThan(1e-3)
    expect(angleBetween(getRootRestPlacement().quat, IDENTITY)).toBeLessThan(1e-3)
    scrub(20 / 24)
    expect(angleBetween(model.root.quaternion.toArray(), yaw(1).toArray())).toBeLessThan(1e-3)
    stop()
    expect(angleBetween(model.root.quaternion.toArray(), IDENTITY)).toBeLessThan(1e-3)
  })

  it('turning the whole character with no keys yet only keys that frame', () => {
    const model = load(extra)
    arm(20 / 24)
    model.root.quaternion.premultiply(yaw(1))
    key(20 / 24)
    scrub(0)
    expect(angleBetween(model.root.quaternion.toArray(), IDENTITY)).toBeLessThan(1e-3)
    stop()
    selectEdit(useStore.getState().animData, 2, {})
    expect(angleBetween(getRootRestPlacement().quat, IDENTITY)).toBeLessThan(1e-3)
  })

  it('turning a bone for the first time at a later frame does not change frame 0', () => {
    const model = load(extra)
    arm(20 / 24)
    model.bones[0].quaternion.premultiply(yaw(1))
    key(20 / 24)
    scrub(0)
    expect(angleBetween(model.bones[0].quaternion.toArray(), IDENTITY)).toBeLessThan(1e-3)
    scrub(20 / 24)
    expect(angleBetween(model.bones[0].quaternion.toArray(), yaw(1).toArray())).toBeLessThan(1e-3)
  })

  it('keying while stopped puts the turn in the key, not in the rest placement', () => {
    const model = load(extra)
    arm(0)
    key(0)
    stop()
    model.root.quaternion.premultiply(yaw(1))
    key(0)
    scrub(0)
    expect(angleBetween(model.root.quaternion.toArray(), yaw(1).toArray())).toBeLessThan(1e-3)
    expect(angleBetween(getRootRestPlacement().quat, IDENTITY)).toBeLessThan(1e-3)
  })
})
