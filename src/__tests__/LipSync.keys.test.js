import { beforeEach, describe, it, expect, vi } from 'vitest'
import * as THREE from 'three'
import { RATE, vowel, silence, join } from './helpers/speech.js'

const samples = join(silence(0.2), vowel([750, 1250], 0.5), silence(0.3), vowel([320, 1050], 0.5), silence(0.2))
const buffer = { numberOfChannels: 1, sampleRate: RATE, length: samples.length, duration: samples.length / RATE, getChannelData: () => samples }
let model = null
vi.mock('../three/audioTrack.js', async (original) => ({ ...(await original()), getAudioBuffer: async () => buffer }))
vi.mock('../three/scene.js', async (original) => ({ ...(await original()), getCurrentModel: () => model }))

const { useStore } = await import('../store.js')
const { initAnimation, setAnimationModel, clipFromTracks, scrub, addGeneratedClip } = await import('../three/animation.js')
const { generateLipSync, removeLipSync, countLipKeys, essentialSamples, keyTimes, mergeLipKeys, boneLipTracks, shapeKeyLipTracks, jawAndLips } = await import('../three/lipSync.js')
const { FACE_PRESETS } = await import('../three/faceExpressions.js')
const { undo } = await import('../three/keyframeHistory.js')
const { switchToClip } = await import('../three/clipSwitch.js')
const { describeEditing, saveWorking } = await import('../three/clipSave.js')

const st = () => useStore.getState()
const NAMES = ['jawOpen', 'mouthFunnel', 'mouthPucker', 'mouthSmileLeft', 'mouthSmileRight', 'mouthStretchLeft', 'mouthStretchRight', 'mouthPressLeft', 'mouthPressRight', 'eyeBlinkLeft']

function makeModel(names = NAMES) {
  const root = new THREE.Group()
  const hips = new THREE.Bone()
  hips.name = 'Hips'
  root.add(hips)
  const mesh = new THREE.Mesh(new THREE.BufferGeometry(), new THREE.MeshBasicMaterial())
  mesh.name = 'Face'
  mesh.morphTargetDictionary = Object.fromEntries(names.map((n, i) => [n, i]))
  mesh.morphTargetInfluences = names.map(() => 0)
  root.add(mesh)
  return { root, bones: [hips], meshes: [mesh], clips: [], info: { clipNames: [], bones: [{ name: 'Hips' }] } }
}
const jaw = () => st().animData.morphs[0].jawOpen
const valueAt = (keys, t) => {
  const i = keys.findIndex((k) => k.time >= t)
  if (i <= 0) return keys[Math.max(0, i)].value
  const [p, q] = [keys[i - 1], keys[i]]
  return p.value + ((q.value - p.value) * (t - p.time)) / (q.time - p.time)
}

beforeEach(() => {
  const noop = () => {}
  initAnimation({
    suspendPosing: noop, resumePosing: noop, setContinuousRender: noop, requestRender: noop, onTime: noop, onEnded: noop,
    getCarryKeysAcrossClips: () => false,
  })
  model = makeModel()
  setAnimationModel(model, 'c1')
  st().clearAnim()
  useStore.setState({
    activeCharacterId: 'c1', characterOrder: ['c1'], playbackSource: 'edit', activeClipName: null, importedClipNames: [],
    animDuration: 1, animFps: 24, playback: 'stopped', currentTime: 0, faceTarget: 'auto', loop: false, speed: 1,
    audioTrack: { file: new Blob(['x']), name: 'voice.wav', duration: buffer.duration, start: 0, volume: 1, muted: false },
  })
})

describe('lip sync keys', () => {
  it('opens the mouth with the voice, shuts it in the pause, and ends shut', async () => {
    const r = await generateLipSync()
    expect(r.drive).toBe('shapes')
    expect(valueAt(jaw(), 0.45)).toBeGreaterThan(0.25)
    expect(valueAt(jaw(), 0.85)).toBeLessThan(0.05)
    expect(valueAt(st().animData.morphs[0].mouthPucker, 1.25)).toBeGreaterThan(0.3)
    expect(jaw().at(-1).value).toBe(0)
    expect(st().animData.morphs[0].eyeBlinkLeft).toBeUndefined()
  })

  it('makes the animation long enough, and the engine plays it', async () => {
    const r = await generateLipSync()
    expect(r.extended).toBe(true)
    expect(st().animDuration).toBeGreaterThanOrEqual(buffer.duration - 1e-6)
    scrub(0.45)
    expect(model.meshes[0].morphTargetInfluences[0]).toBeGreaterThan(0.25)
  })

  it('one undo takes the keys and the new length away again', async () => {
    await generateLipSync()
    undo()
    expect(countLipKeys(st().animData)).toBe(0)
    expect(st().animDuration).toBe(1)
  })

  it('redoing it after moving the sound replaces its own keys and keeps the others', async () => {
    st().addShapeKeysAtTime([{ meshIndex: 0, list: [{ morphName: 'eyeBlinkLeft', value: 1 }] }], 0.5)
    await generateLipSync()
    st().addMorphKeyframe(0, 'jawOpen', 9, 0.7) // by hand, after the recording
    useStore.setState((s) => ({ audioTrack: { ...s.audioTrack, start: 3 } }))
    await generateLipSync()
    const lip = jaw().filter((k) => k.lip)
    expect(lip[0].time).toBeCloseTo(3)
    expect(valueAt(jaw(), 3.45)).toBeGreaterThan(0.25)
    expect(jaw().find((k) => k.time === 9)).toEqual({ time: 9, value: 0.7 })
    expect(st().animData.morphs[0].eyeBlinkLeft).toEqual([{ time: 0.5, value: 1 }])
    expect(removeLipSync()).toBe(true)
    expect(jaw()).toEqual([{ time: 9, value: 0.7 }])
  })

  it('on a clip that is only being played, works on a copy of its motion', async () => {
    const name = addGeneratedClip(new THREE.AnimationClip('Walk', 2, [
      new THREE.QuaternionKeyframeTrack('Hips.quaternion', [0, 2], [0, 0, 0, 1, 0, 0.7071, 0, 0.7071]),
    ]))
    useStore.setState({ importedClipNames: [name], activeClipName: name, playbackSource: 'clip', duration: 2 })
    switchToClip(name)
    const r = await generateLipSync()
    expect(r.bakedFrom).toBe(name)
    expect(st().playbackSource).toBe('edit')
    expect(st().animData.tracks.Hips.length).toBeGreaterThan(1)
    expect(countLipKeys(st().animData)).toBeGreaterThan(5)
    expect(st().animDuration).toBeCloseTo(2)
  })

  it('counts as unsaved work, is saved into a clip, and does not follow you onto another clip', async () => {
    const other = clipFromTracks({ Hips: [{ time: 0, quat: [0, 0, 0, 1] }, { time: 1, quat: [0, 0.7071, 0, 0.7071] }] }, 1, 'Other', [])
    st().addImportedClipName(other)
    await generateLipSync()
    expect(describeEditing()).toMatchObject({ kind: 'working', canSave: true })
    const saved = saveWorking({ name: 'Talk' })
    const spoken = countLipKeys(st().animData)
    switchToClip(other)
    expect(countLipKeys(st().animData)).toBe(0)
    switchToClip(saved.name)
    expect(countLipKeys(st().animData)).toBe(spoken)
    scrub(0.45)
    expect(model.meshes[0].morphTargetInfluences[0]).toBeGreaterThan(0.25)
  })

  it('unsaved lip sync is kept as a clip when another clip replaces it', async () => {
    const other = clipFromTracks({ Hips: [{ time: 0, quat: [0, 0, 0, 1] }] }, 1, 'Other', [])
    st().addImportedClipName(other)
    await generateLipSync()
    switchToClip(other)
    const kept = st().importedClipNames.find((n) => /recovered keys/.test(n))
    expect(kept).toBeTruthy()
    switchToClip(kept)
    expect(countLipKeys(st().animData)).toBeGreaterThan(5)
  })

  it('says so when the character has no face to move', async () => {
    model = makeModel([])
    setAnimationModel(model, 'c1')
    await expect(generateLipSync()).rejects.toThrow(/no face rig/)
  })
})

describe('lip sync building blocks', () => {
  it('keys every frame, more often at a very low frame rate', () => {
    expect(keyTimes(0, 1, 24)).toHaveLength(25)
    expect(keyTimes(0, 1, 12)).toHaveLength(25)
    expect(keyTimes(1.01, 0.5, 24)[0]).toBeCloseTo(1)
  })
  it('drops samples a straight line already gives', () => {
    expect(essentialSamples([0, 1, 2, 3, 4], [[0], [1], [2], [1], [0]], 0.01)).toEqual([0, 2, 4])
  })
  it('clears other keys only while the recording runs', () => {
    const keys = mergeLipKeys([{ time: 0, value: 1 }, { time: 2, value: 1 }, { time: 5, value: 1 }, { time: 7, value: 1, lip: true }], [{ time: 1, value: 0, lip: true }, { time: 3, value: 0, lip: true }], 1, 3)
    expect(keys.map((k) => k.time)).toEqual([0, 1, 3, 5])
  })
  it('uses whole-mouth shapes on characters that only have those (VRM)', () => {
    const none = { a: 0, e: 0, i: 0, o: 0, u: 0, mbp: 0, fv: 0 }
    const tracks = shapeKeyLipTracks(['aa', 'ih', 'ou', 'ee', 'oh', 'blink'], [0, 1, 2], [none, { ...none, a: 1 }, none], 1)
    expect(Object.keys(tracks)).toEqual(['aa'])
    expect(tracks.aa.map((k) => k.value)).toEqual([0, 1, 0])
  })
  it('turns face bones, and leaves out the ones the mouth does not use', () => {
    const none = { a: 0, e: 0, i: 0, o: 0, u: 0, mbp: 0, fv: 0 }
    const poseOf = (v) => {
      const q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), (v.jawOpen || 0) * 0.5).toArray()
      return { Jaw: { q }, Eye: { q: [0, 0, 0, 1] }, Lip: { q: [0, 0, 0, 1], p: [0, -(v.jawOpen || 0) * 0.02, 0] } }
    }
    const tracks = boneLipTracks(poseOf, ['jawOpen'], [0, 1, 2], [none, { ...none, a: 1 }, none], 1)
    expect(Object.keys(tracks).sort()).toEqual(['Jaw', 'Lip'])
    expect(tracks.Jaw.map((k) => k.time)).toEqual([0, 1, 2])
    const jaw = FACE_PRESETS.find((p) => p.id === 'v-a').values.jawOpen
    expect(tracks.Jaw[1].quat[0]).toBeCloseTo(Math.sin(jaw * 0.25))
    expect(tracks.Lip[1].pos[1]).toBeCloseTo(-jaw * 0.02)
    expect(tracks.Jaw[1].lip).toBe(true)
  })
  it('talks with the lips more than the jaw: an M in the middle of a word closes the lips over a jaw that stays open', () => {
    const none = { a: 0, e: 0, i: 0, o: 0, u: 0, mbp: 0, fv: 0 }
    const times = Array.from({ length: 41 }, (_, i) => i * 0.02)
    const weights = times.map((t, i) => (i === 0 || i === 40 ? none : Math.abs(t - 0.4) < 0.05 ? { ...none, mbp: 1 } : { ...none, a: 1 }))
    const mouth = jawAndLips(times, weights)
    expect(mouth[20].jaw).toBeGreaterThan(0.15) // it does not snap shut …
    expect(mouth[20].close).toBeCloseTo(mouth[20].jaw, 5) // … the lips meet over it
    expect(mouth[10].close).toBe(0)
    const at = (keys, t) => {
      const k = keys.findIndex((q) => q.time >= t - 1e-9)
      const [a, b] = [keys[Math.max(0, k - 1)], keys[k]]
      return b.time === a.time ? b.value : a.value + ((b.value - a.value) * (t - a.time)) / (b.time - a.time)
    }
    const both = shapeKeyLipTracks(['jawOpen', 'mouthClose'], times, weights, 1)
    expect(at(both.jawOpen, 0.4)).toBeGreaterThan(0.12)
    expect(at(both.mouthClose, 0.4)).toBeCloseTo(at(both.jawOpen, 0.4), 1)
    // a face that cannot close its lips over an open jaw shuts the jaw instead
    expect(at(shapeKeyLipTracks(['jawOpen'], times, weights, 1).jawOpen, 0.4)).toBeLessThan(0.02)
  })
  it('opens the jaw less than half way for every speech sound', () => {
    for (const p of FACE_PRESETS.filter((q) => q.category === 'Speech')) expect(p.values.jawOpen || 0, p.name).toBeLessThan(0.5)
  })
})
