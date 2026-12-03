import { describe, it, expect } from 'vitest'
import * as THREE from 'three'
import { useStore } from '../store.js'
import { initAnimation, setAnimationModel, clipFromTracks, getClipEditKeys, isClipKeysAdopted, setScratchOrigin, setSavedFingerprint } from '../three/animation.js'
import { switchToClip, switchToEditAnimation } from '../three/clipSwitch.js'
import { describeEditing, saveWorking, saveAsNew } from '../three/clipSave.js'

function build() {
  const root = new THREE.Group()
  const hips = new THREE.Bone()
  hips.name = 'Hips'
  root.add(hips)
  const mesh = new THREE.SkinnedMesh(new THREE.BufferGeometry(), new THREE.MeshBasicMaterial())
  mesh.bind(new THREE.Skeleton([hips]))
  root.add(mesh)
  return { root, bones: [hips], skinnedMeshes: [mesh], meshes: [], skeleton: mesh.skeleton, clips: [], info: {} }
}
const refs = { requestRender() {}, setContinuousRender() {}, getObjectByUuid: () => null, suspendPosing() {}, resumePosing() {}, onTime() {}, onEnded() {} }
const ID = [0, 0, 0, 1]
const TURN = [0, Math.sin(Math.PI / 4), 0, Math.cos(Math.PI / 4)]
const EMPTY = { tracks: {}, root: [], meshes: {}, cameras: {}, cuts: [], morphs: {}, lights: {} }
let n = 0
function load() {
  initAnimation(refs)
  setAnimationModel(build(), `cs-${++n}`)
  useStore.setState({ activeCharacterId: `cs-${n}`, modelInfo: { clipNames: [] }, animData: EMPTY, animDuration: 2, importedClipNames: [], playbackSource: 'edit', activeClipName: null })
  setScratchOrigin(null)
  setSavedFingerprint(null)
}

describe('saving a clip', () => {
  it('a new animation is "working" until saved, then becomes a saved clip you keep editing', () => {
    load()
    expect(describeEditing().kind).toBe('empty')
    switchToEditAnimation({ loop: false, speed: 1 })
    useStore.getState().addKeyframesAtTime([{ name: 'Hips', quat: TURN, pos: null }], 0, false)
    const before = describeEditing()
    expect(before).toMatchObject({ kind: 'working', dirty: true, canSave: true })
    const saved = saveWorking({ name: 'Wave' })
    expect(saved).toEqual({ name: 'Wave', mode: 'created' })
    expect(describeEditing()).toMatchObject({ kind: 'saved-clip', clip: 'Wave' })
    expect(isClipKeysAdopted('Wave')).toBe(true)
    // editing it afterwards keeps going into the same clip
    useStore.getState().addKeyframesAtTime([{ name: 'Hips', quat: ID, pos: null }], 1, false)
    expect(useStore.getState().animData.tracks.Hips).toHaveLength(2)
  })

  it('Save puts working keys back into the own clip they came from; Save as makes a copy', () => {
    load()
    const A = clipFromTracks({ Hips: [{ time: 0, quat: ID }, { time: 2, quat: ID }] }, 2, 'Run', [])
    useStore.getState().addImportedClipName(A)
    // pretend A was turned into working keys, then edited
    useStore.setState({ animData: { ...EMPTY, tracks: { Hips: [{ time: 0, quat: TURN }, { time: 2, quat: TURN }] } }, playbackSource: 'edit', activeClipName: null })
    setScratchOrigin(A)
    expect(describeEditing()).toMatchObject({ kind: 'working', origin: 'Run', originOwned: true, dirty: true })
    const res = saveWorking({})
    expect(res).toEqual({ name: 'Run', mode: 'updated' })
    expect(getClipEditKeys('Run').tracks.Hips[0].quat).toEqual(TURN)
    expect(describeEditing().kind).toBe('saved-clip')

    const copy = saveAsNew('Run v2')
    expect(copy).toEqual({ name: 'Run v2', mode: 'created' })
    expect(getClipEditKeys('Run').tracks.Hips[0].quat).toEqual(TURN) // the original is untouched
    expect(getClipEditKeys('Run v2')).toBeTruthy()
  })

  it('a clip that is just playing has nothing to save', () => {
    load()
    const A = clipFromTracks({ Hips: [{ time: 0, quat: ID }] }, 2, 'Idle', [])
    useStore.getState().addImportedClipName(A)
    switchToClip(A, { loop: false, speed: 1 })
    expect(describeEditing().kind).toBe('saved-clip')
    expect(saveWorking({})).toBeNull()
  })
})
