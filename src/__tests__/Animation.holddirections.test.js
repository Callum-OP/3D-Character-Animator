import { beforeEach, describe, expect, it } from 'vitest'
import * as THREE from 'three'
import { useStore } from '../store.js'
import {
  initAnimation, setAnimationModel, selectEdit, selectClip, scrub, stop, clipFromTracks, findClip, exportClipJSON, importClipJSON,
  getImportedClipsData, restoreImportedClips, setLimbsFollowBody,
} from '../three/animation.js'
import { keyCharacterPosition } from '../three/keyPosition.js'
import { holdDirections } from '../three/poseHold.js'

const refs = {
  requestRender() {}, setContinuousRender() {}, getObjectByUuid: () => null,
  suspendPosing() {}, resumePosing() {}, onTime() {}, onEnded() {},
}
const DEG = Math.PI / 180
const yaw = (deg) => new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), deg * DEG).toArray()
const key = (time, deg, extra) => ({ time, quat: yaw(deg), ...extra })
const empty = { tracks: {}, root: [], meshes: {}, cameras: {}, cuts: [], morphs: {}, lights: {} }

let counter = 0
let id
let model
function load() {
  initAnimation(refs)
  const root = new THREE.Group()
  const armature = new THREE.Group()
  armature.rotation.x = -Math.PI / 2
  new THREE.Scene().add(root)
  root.add(armature)
  const bones = []
  let parent = armature
  for (const name of ['Hips', 'Chest', 'Neck', 'Head']) {
    const bone = new THREE.Bone()
    bone.name = name
    bone.position.y = 0.3
    parent.add(bone)
    bones.push(bone)
    parent = bone
  }
  model = { root, bones, skinnedMeshes: [], meshes: [], clips: [], info: {} }
  id = `hold-${++counter}`
  setAnimationModel(model, id)
  useStore.setState({
    animData: empty, animFps: 24, animDuration: 4, duration: 4, activeClipName: null, playbackSource: 'edit',
    rippleRootEdit: false, replaceEditsForward: false, blendNearbyEdits: false, playback: 'stopped',
  })
}

// How far the head has turned in the character's space since the first frame.
const headTurn = (time) => {
  scrub(0)
  const start = model.bones[3].getWorldQuaternion(new THREE.Quaternion())
  scrub(time)
  return model.bones[3].getWorldQuaternion(new THREE.Quaternion()).angleTo(start) / DEG
}

// The body turns 40 degrees while both poses have the head facing the same way; a face capture under it has the head
// "straight ahead of the chest" on many frames in between.
const bodyTurn = () => ({
  Hips: [key(0, 0), key(4, 20)],
  Chest: [key(0, 0), key(4, 20)],
  Neck: [key(0, 0), ...[0.5, 1.3, 2.2, 3, 3.8].map((t) => key(t, 1)), key(4, 0)],
  Head: [key(0, 0), ...[0.5, 1, 2, 3, 3.8].map((t) => key(t, 0)), key(4, -40)],
})

beforeEach(load)

describe('limbs aim at their next key', () => {
  it('keeps the head where both poses have it while the body turns', () => {
    selectEdit({ ...empty, tracks: bodyTurn() }, 4)
    for (let t = 0; t <= 4; t += 0.1) expect(headTurn(t)).toBeLessThan(1.5)
  })

  it('lets the body carry the head when asked to, and back', () => {
    const name = clipFromTracks(bodyTurn(), 4, 'Turn', [])
    setLimbsFollowBody(id, true)
    selectClip(name)
    expect(headTurn(3.8)).toBeGreaterThan(35)
    stop()
    setLimbsFollowBody(id, false)
    selectClip(name)
    expect(headTurn(3.8)).toBeLessThan(1.5)
  })

  it('updates clips saved with the plain curves, and keeps the choice through a save', () => {
    setLimbsFollowBody(id, true)
    const json = JSON.parse(JSON.stringify(exportClipJSON(clipFromTracks(bodyTurn(), 4, 'Turn', []))))
    delete json.heldBones // as older versions wrote it
    setLimbsFollowBody(id, false)
    selectClip(importClipJSON(json))
    expect(headTurn(3.8)).toBeLessThan(1.5)
    const saved = JSON.parse(JSON.stringify(getImportedClipsData(id)))
    load()
    setLimbsFollowBody(id, true)
    const [restored] = restoreImportedClips(id, saved)
    selectClip(restored.name)
    expect(headTurn(3.8)).toBeGreaterThan(35)
  })

  it('leaves curves that are not its own alone', () => {
    const json = JSON.parse(JSON.stringify(exportClipJSON(clipFromTracks(bodyTurn(), 4, 'Turn', []))))
    json.heldBones = []
    const head = json.clip.tracks.find((t) => t.name === 'Head.quaternion')
    head.times = [0, 4]
    head.values = [...yaw(5), ...yaw(5)]
    const clip = findClip(importClipJSON(json))
    expect(clip.tracks.find((t) => t.name === 'Head.quaternion').times).toHaveLength(2)
  })

  it('also holds while the whole character is turned', () => {
    const { Head } = bodyTurn()
    const root = [{ time: 0, pos: [0, 0, 0], quat: yaw(0) }, { time: 4, pos: [0, 0, 0], quat: yaw(40) }]
    model.bones[0].parent.rotation.x = 0
    selectEdit({ ...empty, tracks: { Head }, root }, 4)
    for (let t = 0; t <= 4; t += 0.25) expect(headTurn(t)).toBeLessThan(1.5)
  })

  it('does not change what plays when a pose is keyed in the middle of the move', () => {
    useStore.setState({ animData: { ...empty, tracks: bodyTurn() } })
    useStore.getState().setDuration(selectEdit(useStore.getState().animData, 4))
    scrub(2.5)
    keyCharacterPosition({ time: 2.5, loop: false, speed: 1 })
    expect(useStore.getState().animData.tracks.Head.some((k) => Math.abs(k.time - 2.5) < 1e-6)).toBe(true)
    for (let t = 0; t <= 4; t += 0.1) expect(headTurn(t)).toBeLessThan(2)
  })
})

describe('what still follows the body', () => {
  const held = (tracks) => holdDirections(tracks, [], model.bones, model.root).tracks

  it('joints without keys, or with the same pose at both ends', () => {
    const body = { Hips: [key(0, 0), key(4, 60)] }
    expect(held(body)).toEqual({})
    expect(held({ ...body, Head: [key(0, 10), key(4, 10)] })).toEqual({})
  })

  it('a head turned on purpose between two body poses keeps that pose', () => {
    const tracks = { Hips: [key(0, 0), key(4, 40)], Head: [key(0, 0), key(2, 50), key(4, -40)] }
    const at = held(tracks).Head.find((k) => Math.abs(k.time - 2) < 1e-6)
    expect(new THREE.Quaternion().fromArray(at.quat).angleTo(new THREE.Quaternion().fromArray(yaw(50)))).toBeLessThan(1e-3)
  })

  it('a head with no key at a body pose in between', () => {
    expect(held({ Hips: [key(0, 0), key(2, 50), key(4, 0)], Head: [key(0, 0), key(4, -20)] })).toEqual({})
  })

  it('never goes round the wrong way on a turn of more than half a circle', () => {
    const tracks = { Hips: [key(0, 0), key(4, 170)], Chest: [key(0, 0), key(4, 40)], Head: [key(0, 0), key(4, 20)] }
    const out = held(tracks)
    for (const keys of Object.values(out)) for (const k of keys) {
      expect(new THREE.Quaternion().fromArray(k.quat).angleTo(new THREE.Quaternion())).toBeLessThan(60 * DEG)
    }
  })
})
