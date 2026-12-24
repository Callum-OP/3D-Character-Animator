import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest'
import { render, screen, fireEvent, cleanup } from '@testing-library/react'
import { useStore } from '../store.js'
import { getProjectData, applyProjectData, clearProjectScene } from '../three/scene.js'
import { importAudioFile, removeAudioTrack, updateAudioTrack, isAudioFile, wavePeaks } from '../three/audioTrack.js'
import { followTransport } from '../three/audioPlayback.js'
import { transportOf } from '../three/audioSync.js'
import { encodeShotAudio } from '../three/audioExport.js'
import { VideoCapture } from '../three/videoCapture.js'
import { undoScene } from '../three/sceneHistory.js'
import { isProjectDirty, markProjectClean } from '../three/projectDirty.js'
import AudioPanel from '../panels/AudioPanel.jsx'
import { forgetAccordionStates, openAccordion } from '../panels/Accordion.jsx'

const st = () => useStore.getState()
const makeBuffer = (duration = 4) => ({ duration, numberOfChannels: 1, sampleRate: 100, getChannelData: () => new Float32Array(duration * 100).fill(0.5) })
let decode = async () => makeBuffer()
class FakeOffline {
  decodeAudioData() { return decode() }
}
const sources = []
let clock = 0
class FakeContext {
  state = 'running'
  destination = {}
  get currentTime() { return clock }
  createGain() { return { gain: { value: 1 }, connect() {}, disconnect() {} } }
  createBufferSource() {
    const s = { playbackRate: { value: 1 }, connect() {}, disconnect() {}, start: vi.fn(), stop: vi.fn() }
    sources.push(s)
    return s
  }
  async resume() {}
}
const wav = (name = 'voice.wav') => {
  const f = new File(['sound'], name, { type: 'audio/wav' })
  f.arrayBuffer = async () => new ArrayBuffer(8)
  return f
}

beforeEach(() => {
  globalThis.OfflineAudioContext = FakeOffline
  globalThis.AudioContext = FakeContext
  decode = async () => makeBuffer()
  followTransport(null, { playing: false, time: 0, speed: 1 })
  sources.length = 0
  useStore.setState({ audioTrack: null })
})
afterEach(cleanup)

describe('the sound track', () => {
  it('is imported, undone, and counts as a change to the project', async () => {
    markProjectClean()
    await importAudioFile(wav())
    expect(st().audioTrack).toMatchObject({ name: 'voice.wav', duration: 4, start: 0, volume: 1, muted: false })
    expect(isProjectDirty()).toBe(true)
    removeAudioTrack()
    expect(st().audioTrack).toBeNull()
    undoScene()
    expect(st().audioTrack.name).toBe('voice.wav')
  })

  it('refuses other files, unreadable ones and very long ones, keeping what was there', async () => {
    await importAudioFile(wav('first.wav'))
    await expect(importAudioFile(new File(['x'], 'model.glb'))).rejects.toThrow(/audio file/)
    decode = async () => { throw new Error('bad') }
    await expect(importAudioFile(wav('broken.wav'))).rejects.toThrow(/could not be read/)
    decode = async () => ({ ...makeBuffer(1), duration: 5000 })
    await expect(importAudioFile(wav('long.wav'))).rejects.toThrow(/minutes long/)
    expect(st().audioTrack.name).toBe('first.wav')
    expect(isAudioFile({ name: 'a.MP3' })).toBe(true)
  })

  it('is saved in the project and comes back; New Project clears it', async () => {
    await importAudioFile(wav())
    updateAudioTrack({ start: 1.5, volume: 0.4 })
    const saved = getProjectData()
    clearProjectScene()
    expect(st().audioTrack).toBeNull()
    await applyProjectData(saved)
    expect(st().audioTrack).toMatchObject({ name: 'voice.wav', start: 1.5, volume: 0.4, duration: 4 })
    expect(st().audioTrack.file).toBe(saved.audio.blob)
    delete saved.audio // a project from before sound existed
    await applyProjectData(saved)
    expect(st().audioTrack).toBeNull()
  })

  it('draws its loudness', () => {
    const peaks = wavePeaks(makeBuffer(), 10)
    expect([...peaks]).toEqual(Array(10).fill(1))
  })
})

describe('playing with the animation', () => {
  const play = (time, extra = {}) => followTransport(st().audioTrack, { playing: true, time, speed: 1, ...extra })
  beforeEach(async () => {
    await importAudioFile(wav())
    updateAudioTrack({ start: 1 })
    clock = 10
  })

  it('starts when the playhead reaches it, stays put while in step, and restarts after a jump', () => {
    play(0.5)
    expect(sources).toHaveLength(0)
    play(1.25)
    expect(sources[0].start).toHaveBeenCalledWith(0, 0.25)
    clock = 11
    play(2.28)
    expect(sources).toHaveLength(1)
    play(3.5) // jumped
    expect(sources[0].stop).toHaveBeenCalled()
    expect(sources[1].start).toHaveBeenCalledWith(0, 2.5)
    play(1.1) // looped
    expect(sources).toHaveLength(3)
  })

  it('waits for the sound device to open', () => {
    clock = 0
    play(1.5)
    expect(sources).toHaveLength(0)
    clock = 0.01
    play(1.6)
    expect(sources).toHaveLength(1)
  })

  it('stops for pause, its own end, and mute; follows the speed', () => {
    play(1.5)
    followTransport(st().audioTrack, { playing: false, time: 1.5, speed: 1 })
    expect(sources[0].stop).toHaveBeenCalled()
    play(2, { speed: 2 })
    expect(sources[1].playbackRate.value).toBe(2)
    play(5.5)
    expect(sources[1].stop).toHaveBeenCalled()
    updateAudioTrack({ muted: true })
    play(2)
    expect(sources).toHaveLength(2)
  })

  it('follows the shared playhead, or the one that is running', () => {
    const s = { playback: 'playing', objectAnimPlaying: false, globalTime: 1, currentTime: 2, objectAnimTime: 3, speed: 1 }
    expect(transportOf(s, true).time).toBe(1)
    expect(transportOf(s, false).time).toBe(2)
    expect(transportOf({ ...s, playback: 'stopped', objectAnimPlaying: true }, false).time).toBe(3)
    expect(transportOf({ ...s, playback: 'paused' }, false).playing).toBe(false)
  })
})

describe('in recorded videos', () => {
  it('nothing to encode when there is no sound, it is muted, or it starts after the shot', async () => {
    expect(await encodeShotAudio('mp4', { duration: 2 })).toBeNull()
    await importAudioFile(wav())
    updateAudioTrack({ start: 5 })
    expect(await encodeShotAudio('mp4', { duration: 2 })).toBeNull()
    updateAudioTrack({ start: 0, muted: true })
    expect(await encodeShotAudio('mp4', { duration: 2 })).toBeNull()
    updateAudioTrack({ muted: false })
    await expect(encodeShotAudio('mp4', { duration: 2 })).rejects.toThrow(/cannot encode sound/) // jsdom has no encoder
  })

  it('is written alongside the pictures, and stops where they do', async () => {
    const written = []
    let options = null
    class Muxer {
      constructor(o) { options = o }
      addVideoChunk(c) { written.push(['v', c.timestamp]) }
      addAudioChunk(c) { written.push(['a', c.timestamp]) }
      finalize() {}
    }
    class Encoder {
      encodeQueueSize = 0
      constructor({ output }) { this.output = output }
      configure() {}
      encode(frame) { this.output({ timestamp: frame.timestamp }, {}) }
      async flush() {}
      close() {}
    }
    class Frame {
      constructor(_, { timestamp }) { this.timestamp = timestamp }
      close() {}
    }
    const chunk = (timestamp) => ({ chunk: { timestamp }, meta: {} })
    const capture = new VideoCapture({
      canvas: {}, width: 2, height: 2, fps: 10, config: { codec: 'avc1' }, Muxer, ArrayBufferTarget: class { buffer = new ArrayBuffer(1) },
      EncoderClass: Encoder, FrameClass: Frame,
      audio: { muxer: { codec: 'aac', numberOfChannels: 2, sampleRate: 48000 }, chunks: [0, 50000, 100000, 150000, 900000].map(chunk) },
    })
    capture.onFrame(0)
    capture.onFrame(100)
    capture.onFrame(200)
    await capture.finish()
    expect(options.audio.codec).toBe('aac')
    expect(written).toEqual([['a', 0], ['v', 0], ['a', 50000], ['a', 100000], ['v', 100000], ['a', 150000], ['v', 200000]])
  })
})

describe('Sound & lip sync panel', () => {
  it('offers to import, then shows the controls', async () => {
    forgetAccordionStates()
    openAccordion('animate-sound', { scroll: false })
    const { container } = render(<AudioPanel />)
    expect(screen.getByRole('button', { name: 'Import sound…' })).toBeTruthy()
    fireEvent.change(container.querySelector('input[type=file]'), { target: { files: [wav()] } })
    fireEvent.change(await screen.findByLabelText('Sound volume'), { target: { value: '0.5' } })
    expect(st().audioTrack.volume).toBe(0.5)
    expect(screen.getByRole('button', { name: /Listen/ })).toBeTruthy()
  })
})
