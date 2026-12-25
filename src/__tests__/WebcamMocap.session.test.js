import { beforeEach, describe, expect, it, vi } from 'vitest'
import * as THREE from 'three'
import { frame, makeRig, person } from './helpers/mocapRig.js'

let model = null
let live = null
vi.mock('../three/scene.js', async (original) => ({ ...(await original()), getCurrentModel: () => model, setLivePose: (fn) => { live = fn }, requestRender: () => {}, setCameraToFace: (...a) => toFace(...a), setCameraToBones: (...a) => toBones(...a) }))
const toFace = vi.fn()
const toBones = vi.fn()
const playAll = vi.fn()
const stopAll = vi.fn()
vi.mock('../three/globalTransport.js', () => ({ playAll: () => playAll(), stopAll: () => stopAll() }))

const { useStore } = await import('../store.js')
const { initAnimation, setAnimationModel, addGeneratedClip, scrub } = await import('../three/animation.js')
const { switchToClip } = await import('../three/clipSwitch.js')
const { undo } = await import('../three/keyframeHistory.js')
const { addTakeToAnimation, createMocapSession, describeMocap, framePart, saveTakeAsClip } = await import('../three/mocap/session.js')

const st = () => useStore.getState()
const bone = (name, m = model) => m.bones.find((b) => b.name === name)
const smile = () => model.meshes[0].morphTargetInfluences[0]

function character() {
  const rig = makeRig()
  const mesh = new THREE.Mesh(new THREE.BufferGeometry(), new THREE.MeshBasicMaterial())
  mesh.name = 'Face'
  const names = ['mouthSmileLeft', 'mouthSmileRight', 'jawOpen']
  mesh.morphTargetDictionary = Object.fromEntries(names.map((n, i) => [n, i]))
  mesh.morphTargetInfluences = names.map(() => 0)
  rig.root.add(mesh)
  rig.meshes = [mesh]
  return rig
}
const armUp = { elbowL: [0.18, 0.75, 0], wristL: [0.18, 1, 0] }
const face = (v) => ({ mouthSmileLeft: v, mouthSmileRight: v, jawOpen: 0 })
// one second in front of the camera: an arm goes up and a smile comes
const perform = (session, from = 100) => {
  for (let i = 0; i <= 30; i++) session.show(frame(from + i / 30, { pose: person(i > 8 ? armUp : {}), face: face(i > 8 ? 0.8 : 0) }))
}

beforeEach(() => {
  vi.clearAllMocks()
  const noop = () => {}
  initAnimation({ suspendPosing: noop, resumePosing: noop, setContinuousRender: noop, requestRender: noop, onTime: noop, onEnded: noop, getCarryKeysAcrossClips: () => false })
  live = null
  model = character()
  setAnimationModel(model, 'c1')
  st().clearAnim()
  useStore.setState({ activeCharacterId: 'c1', characterOrder: ['c1'], playbackSource: 'edit', activeClipName: null, importedClipNames: [], animDuration: 1, animFps: 24, playback: 'stopped', currentTime: 0, faceTarget: 'auto', loop: false, speed: 1 })
})

describe('webcam mocap session', () => {
  it('knows what a character can do', () => {
    expect(describeMocap()).toEqual({ face: true, body: true, head: true, hands: false })
    framePart('face')
    expect(toFace).toHaveBeenCalledWith('Head', 'Hips')
    framePart('full')
    expect(toBones).toHaveBeenCalledWith(null)
    model = null
    expect(describeMocap().body).toBe(false)
  })

  it('poses the character live, edits nothing, and puts the pose back at the end', () => {
    bone('LeftArm').rotation.z += 0.3
    model.meshes[0].morphTargetInfluences[0] = 0.2
    const before = model.bones.map((b) => b.quaternion.toArray())
    const data = st().animData
    const session = createMocapSession({ part: 'full', mirror: false })
    perform(session)
    expect(smile()).toBeGreaterThan(0.6)
    expect(bone('LeftArm').quaternion.toArray()).not.toEqual(before[model.bones.indexOf(bone('LeftArm'))])
    expect(st().animData).toBe(data)
    session.end()
    model.bones.forEach((b, i) => b.quaternion.toArray().forEach((v, k) => expect(v).toBeCloseTo(before[i][k], 6)))
    expect(smile()).toBeCloseTo(0.2)
    expect(live).toBeNull()
  })

  it('stays on top of an animation that writes the same bones', () => {
    const session = createMocapSession({ part: 'full', mirror: false })
    perform(session)
    const posed = bone('LeftArm').quaternion.clone()
    bone('LeftArm').quaternion.identity()
    live()
    expect(bone('LeftArm').quaternion.angleTo(posed)).toBeLessThan(1e-6)
  })

  it('saves a take as a clip that plays what was performed', () => {
    const session = createMocapSession({ part: 'full', mirror: false })
    session.show(frame(99))
    session.startRecording()
    perform(session)
    const end = bone('LeftArm').quaternion.clone()
    const take = session.stopRecording()
    expect(take.seconds).toBeCloseTo(1)
    session.end()
    const { name } = saveTakeAsClip(take, 'Wave')
    expect(name).toBe('Wave')
    expect(st().importedClipNames).toContain('Wave')
    expect(st().activeClipName).toBe('Wave')
    scrub(0.999)
    expect(bone('LeftArm').quaternion.angleTo(end)).toBeLessThan(0.03)
    expect(smile()).toBeGreaterThan(0.6)
    scrub(0)
    expect(smile()).toBeLessThan(0.05)
  })

  it('adds a face to a body clip from the playhead, keeps the body, and undoes in one step', () => {
    const clip = addGeneratedClip(new THREE.AnimationClip('Walk', 3, [new THREE.QuaternionKeyframeTrack('LeftUpLeg.quaternion', [0, 3], [0, 0, 0, 1, 0, 0.7071, 0, 0.7071])]))
    useStore.setState({ importedClipNames: [clip] })
    switchToClip(clip)
    scrub(1)
    useStore.setState({ currentTime: 1 })
    const session = createMocapSession({ part: 'face', head: false })
    session.show(frame(99))
    session.startRecording()
    perform(session)
    const take = session.stopRecording()
    session.end()
    const r = addTakeToAnimation(take)
    expect(r).toMatchObject({ from: 1, bakedFrom: 'Walk' })
    const { animData } = st()
    expect(animData.tracks.LeftUpLeg.length).toBeGreaterThan(1)
    expect(animData.tracks.LeftArm).toBeUndefined()
    const keys = animData.morphs[0].mouthSmileLeft
    expect(keys[0].time).toBeCloseTo(1)
    expect(keys.at(-1).time).toBeCloseTo(2)
    undo()
    expect(st().animData.morphs?.[0]?.mouthSmileLeft).toBeUndefined()
  })

  it('performing over the animation plays it from the start and is timed at its speed', () => {
    playAll.mockImplementation(() => useStore.setState({ playback: 'playing', speed: 2 }))
    useStore.setState({ currentTime: 0.7 })
    const session = createMocapSession({ part: 'face' })
    session.show(frame(99))
    expect(session.startRecording({ overAnimation: true }).playing).toBe(true)
    perform(session)
    const take = session.stopRecording()
    expect(take.start).toBe(0)
    expect(take.seconds).toBeCloseTo(2)
    expect(stopAll).toHaveBeenCalledTimes(2)
  })

  it('gives nothing back when nobody was in the picture', () => {
    const session = createMocapSession({ part: 'full' })
    session.startRecording()
    for (let i = 0; i < 5; i++) session.show(frame(i / 30, { pose: null, vis: null, head: null }))
    expect(session.stopRecording()).toBeNull()
  })

  it('stops a take when another character becomes active, and leaves the first one as it was', () => {
    const first = model
    const before = bone('LeftArm').quaternion.clone()
    const session = createMocapSession({ part: 'full', mirror: false })
    session.show(frame(99))
    session.startRecording()
    perform(session)
    model = character()
    session.show(frame(120))
    expect(bone('LeftArm', first).quaternion.angleTo(before)).toBeLessThan(1e-6)
    expect(() => session.stopRecording()).toThrow(/character changed/)
  })

  it('will not save a take onto another character', () => {
    const session = createMocapSession({ part: 'full' })
    session.show(frame(99))
    session.startRecording()
    perform(session)
    const take = session.stopRecording()
    session.end()
    model = character()
    expect(() => saveTakeAsClip(take)).toThrow(/another character/)
    expect(() => addTakeToAnimation(take)).toThrow(/another character/)
  })
})
