import { describe, it, expect, vi, beforeEach } from 'vitest'

const scene = vi.hoisted(() => ({
  playAllCharacters: vi.fn(() => ({ started: 1, minDuration: 2 })),
  stopAllCharacters: vi.fn(),
  pauseAllCharacters: vi.fn(),
  resumeAllCharacters: vi.fn(() => 0),
  scrubAllTimeline: vi.fn(),
  getAllTimelineDuration: vi.fn(() => 2),
  startGlobalClock: vi.fn(),
  pauseGlobalClock: vi.fn(),
}))
const objects = vi.hoisted(() => ({
  startObjectAnimation: vi.fn(() => 0),
  pauseObjectAnimation: vi.fn(),
  resumeObjectAnimation: vi.fn(() => 0),
  isObjectAnimationPaused: vi.fn(() => false),
  stopObjectAnimation: vi.fn(),
}))
vi.mock('../three/scene.js', () => scene)
vi.mock('../three/objects.js', () => objects)

const { playAll, pauseAll, stopAll, scrubAll, stepAll } = await import('../three/globalTransport.js')
const { useStore } = await import('../store.js')

beforeEach(() => {
  vi.clearAllMocks()
  scene.getAllTimelineDuration.mockReturnValue(2)
  scene.playAllCharacters.mockReturnValue({ started: 1, minDuration: 2 })
  scene.resumeAllCharacters.mockReturnValue(0)
  objects.startObjectAnimation.mockReturnValue(0)
  objects.isObjectAnimationPaused.mockReturnValue(false)
  useStore.setState({ playback: 'stopped', globalTime: 0, stopAtFirstClipEnd: false })
})

describe('shared transport', () => {
  it('Play all starts every character, then the shared playhead from the start', () => {
    expect(playAll()).toBe('Playing the current scene animation.')
    expect(scene.playAllCharacters).toHaveBeenCalled()
    expect(scene.startGlobalClock).toHaveBeenCalledWith(true, expect.anything())
  })

  it('counts scene motion as another thing playing', () => {
    objects.startObjectAnimation.mockReturnValue(1)
    expect(playAll()).toBe('Playing 2 active animation tracks.')
  })

  it('says so when there is nothing to play', () => {
    scene.playAllCharacters.mockReturnValue({ started: 0, minDuration: 0 })
    expect(playAll()).toMatch(/Nothing to play/)
    expect(scene.startGlobalClock).not.toHaveBeenCalled()
  })

  it('resumes from where Pause all left things instead of restarting', () => {
    useStore.setState({ playback: 'paused' })
    scene.resumeAllCharacters.mockReturnValue(2)
    expect(playAll()).toBe('Resumed all animation.')
    expect(scene.playAllCharacters).not.toHaveBeenCalled()
    expect(scene.startGlobalClock).toHaveBeenCalledWith(false)
  })

  it('Pause all and Stop all reach characters, the shared playhead and scene motion', () => {
    expect(pauseAll()).toBe('Paused all animation.')
    expect(scene.pauseGlobalClock).toHaveBeenCalled()
    expect(scene.pauseAllCharacters).toHaveBeenCalled()
    expect(objects.pauseObjectAnimation).toHaveBeenCalled()
    stopAll()
    expect(scene.stopAllCharacters).toHaveBeenCalled()
    expect(objects.stopObjectAnimation).toHaveBeenCalled()
  })

  it('scrubAll hands the time to the whole-scene scrub', () => {
    scrubAll(1.2)
    expect(scene.scrubAllTimeline).toHaveBeenCalledWith(1.2)
  })

  it('stepAll moves whole frames and stays inside the animation', () => {
    expect(stepAll(1, 24, 1)).toBeCloseTo(25 / 24, 9)
    expect(scene.scrubAllTimeline).toHaveBeenLastCalledWith(25 / 24)
    expect(stepAll(-1, 24, 1)).toBeCloseTo(23 / 24, 9)
    expect(stepAll(-1, 24, 0)).toBe(0)
    expect(stepAll(1, 24, 2)).toBe(2)
    expect(stepAll(1, 0, 0)).toBeCloseTo(1 / 24, 9) // a bad frame rate falls back to 24
  })

  it('stepAll lands on a frame even from a time between frames', () => {
    expect(stepAll(1, 24, 0.51)).toBeCloseTo(13 / 24, 9) // 0.51s is frame 12.24 -> 12, +1
  })
})
