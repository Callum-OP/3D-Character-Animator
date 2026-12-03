import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../three/animation.js', () => ({ stop: vi.fn(), play: vi.fn(() => true), selectClip: vi.fn(() => 2.5), setClipInPlacePreference: vi.fn() }))
vi.mock('../three/scene.js', () => ({ scrubTimeline: vi.fn() }))

const animation = await import('../three/animation.js')
const scene = await import('../three/scene.js')
const { setClipMovementRemoved } = await import('../three/clipMovement.js')
const { useStore } = await import('../store.js')

beforeEach(() => {
  vi.clearAllMocks()
  useStore.setState({
    playbackSource: 'clip', activeClipName: 'Walk', currentTime: 1.2, playback: 'playing', loop: true, speed: 1,
    removeClipMovement: false, animData: {},
  })
})

describe('setClipMovementRemoved', () => {
  it('plays the active clip on the spot from the same moment, and keeps playing', () => {
    setClipMovementRemoved(true)
    expect(useStore.getState().removeClipMovement).toBe(true)
    expect(animation.selectClip).toHaveBeenCalledWith('Walk', expect.objectContaining({ inPlace: true, loop: true, speed: 1 }), {})
    expect(scene.scrubTimeline).toHaveBeenCalledWith(1.2)
    expect(useStore.getState().currentTime).toBe(1.2)
    expect(useStore.getState().duration).toBe(2.5)
    expect(useStore.getState().playback).toBe('playing')
  })

  it('stays paused when it was paused, and can be switched back', () => {
    useStore.setState({ playback: 'paused' })
    setClipMovementRemoved(true)
    expect(animation.play).not.toHaveBeenCalled()
    expect(useStore.getState().playback).toBe('paused')
    setClipMovementRemoved(false)
    expect(useStore.getState().removeClipMovement).toBe(false)
    expect(animation.selectClip).toHaveBeenLastCalledWith('Walk', expect.objectContaining({ inPlace: false }), {})
  })

  it('only remembers the setting when no clip is playing', () => {
    useStore.setState({ playbackSource: 'edit' })
    setClipMovementRemoved(true)
    expect(useStore.getState().removeClipMovement).toBe(true)
    expect(animation.selectClip).not.toHaveBeenCalled()
  })
})
