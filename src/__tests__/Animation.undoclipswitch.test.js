import { describe, it, expect } from 'vitest'
import * as THREE from 'three'
import { useStore } from '../store.js'
import {
  initAnimation, setAnimationModel, clipFromTracks, scrub, getClipEditKeys, isClipKeysAdopted,
} from '../three/animation.js'
import { switchToClip, switchToEditAnimation } from '../three/clipSwitch.js'
import { undo, redo } from '../three/keyframeHistory.js'
import { clearUndoHistory } from '../three/undoHistory.js'
import { editFrame } from '../three/frameEdit.js'
import { setActiveCharacter } from '../three/scene.js'
import { initPosing } from '../three/posing.js'

// Regression: undo after choosing another clip used to put the PREVIOUS animation's keys into the
// clip on screen, and the clip was rebuilt from them — it turned into the previous clip.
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
const refs = {
  requestRender() {}, setContinuousRender() {}, getObjectByUuid: () => null,
  suspendPosing() {}, resumePosing() {}, onTime() {}, onEnded() {},
}
const ID = [0, 0, 0, 1]
const TURN = [0, Math.sin(Math.PI / 4), 0, Math.cos(Math.PI / 4)]
const EMPTY = { tracks: {}, root: [], meshes: {}, cameras: {}, cuts: [], morphs: {}, lights: {} }

describe('undo never replays another clip’s keys into the clip on screen', () => {
  it('keeps the selected clip intact when undoing after a clip switch', () => {
    initAnimation(refs)
    const model = build()
    setAnimationModel(model, 'undo-switch')
    useStore.setState({ activeCharacterId: 'undo-switch', modelInfo: { clipNames: [] }, animData: EMPTY, animDuration: 2 })

    const A = clipFromTracks({ Hips: [{ time: 0, quat: ID }, { time: 2, quat: ID }] }, 2, 'Clip A', [])
    const B = clipFromTracks({ Hips: [{ time: 0, quat: TURN }, { time: 2, quat: TURN }] }, 2, 'Clip B', [])
    useStore.getState().addImportedClipName?.(A)
    useStore.getState().addImportedClipName?.(B)

    // edit clip A (a recorded keyframe edit) …
    switchToClip(A, { loop: false, speed: 1 })
    expect(isClipKeysAdopted(A)).toBe(true)
    useStore.getState().addKeyframesAtTime([{ name: 'Hips', quat: ID, pos: null }], 1, false)

    // … then pick clip B and undo
    switchToClip(B, { loop: false, speed: 1 })
    expect(isClipKeysAdopted(B)).toBe(true)
    undo()
    expect(isClipKeysAdopted(B)).toBe(true)
    expect(useStore.getState().animData.tracks.Hips[0].quat).toEqual(TURN) // still B's keys
    expect(getClipEditKeys(B).tracks.Hips[0].quat).toEqual(TURN)
    scrub(0)
    expect(model.bones[0].quaternion.y).toBeCloseTo(Math.sin(Math.PI / 4), 5) // B still plays B
    redo()
    expect(getClipEditKeys(B).tracks.Hips[0].quat).toEqual(TURN)
  })

  it('still undoes edits made on the clip you are on', () => {
    initAnimation(refs)
    const model = build()
    setAnimationModel(model, 'undo-same')
    useStore.setState({ activeCharacterId: 'undo-same', modelInfo: { clipNames: [] }, animData: EMPTY, animDuration: 2 })
    const A = clipFromTracks({ Hips: [{ time: 0, quat: ID }] }, 2, 'Clip A', [])
    switchToClip(A, { loop: false, speed: 1 })
    useStore.getState().addKeyframesAtTime([{ name: 'Hips', quat: TURN, pos: null }], 1, false)
    expect(useStore.getState().animData.tracks.Hips).toHaveLength(2)
    undo()
    expect(useStore.getState().animData.tracks.Hips).toHaveLength(1)
    redo()
    expect(useStore.getState().animData.tracks.Hips).toHaveLength(2)
  })

  it('does not replay scratch-editor keys into a clip', () => {
    initAnimation(refs)
    const model = build()
    setAnimationModel(model, 'undo-scratch')
    useStore.setState({ activeCharacterId: 'undo-scratch', modelInfo: { clipNames: [] }, animData: EMPTY, animDuration: 2 })
    switchToEditAnimation({ loop: false, speed: 1 })
    useStore.getState().addKeyframesAtTime([{ name: 'Hips', quat: ID, pos: null }], 0.5, false)
    const C = clipFromTracks({ Hips: [{ time: 0, quat: TURN }, { time: 2, quat: TURN }] }, 2, 'Clip C', [])
    switchToClip(C, { loop: false, speed: 1 })
    undo()
    expect(useStore.getState().animData.tracks.Hips.every((k) => k.quat[1] > 0.7)).toBe(true)
  })

  it('restores a saved clip and its length when undoing and redoing a deleted frame while stopped', () => {
    initAnimation(refs)
    const model = build()
    initPosing({
      scene: new THREE.Scene(), camera: new THREE.PerspectiveCamera(),
      renderer: { domElement: document.createElement('canvas') },
      controls: { enabled: true, locked: false }, requestRender() {},
    })
    setActiveCharacter('undo-frame', model, { isNewLoad: true })
    useStore.setState({ modelInfo: { clipNames: [] }, animData: EMPTY, animDuration: 2, animFps: 24 })
    const root = [
      { time: 0, pos: [0, 0, 0], quat: ID },
      { time: 1 / 24, pos: [1, 0, 0], quat: ID },
      { time: 2, pos: [2, 0, 0], quat: ID },
    ]
    const name = clipFromTracks({ Hips: [{ time: 0, quat: ID }, { time: 2, quat: TURN }] }, 2, 'Frame clip', root)
    switchToClip(name, { loop: false, speed: 1 })
    clearUndoHistory()
    editFrame('delete', { time: 0, loop: false, speed: 1 })
    const data = () => useStore.getState().animData
    const length = () => useStore.getState().animDuration
    // the clip itself is untouched until it is saved
    expect(getClipEditKeys(name).duration).toBeCloseTo(2)
    expect(length()).toBeCloseTo(2 - 1 / 24)
    undo()
    expect(length()).toBeCloseTo(2)
    expect(data().root).toEqual(root)
    redo()
    expect(length()).toBeCloseTo(2 - 1 / 24)
    useStore.getState().setPlayback('stopped')
    undo()
    expect(length()).toBeCloseTo(2)
    expect(data().root).toEqual(root)
    expect(useStore.getState().playback).toBe('stopped')
    redo()
    expect(length()).toBeCloseTo(2 - 1 / 24)
    expect(data().root.map((key) => key.time)).toEqual([0, 2 - 1 / 24])
    expect(getClipEditKeys(name).root).toEqual(root)
  })
})
