import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, cleanup } from '@testing-library/react'

let duration = 2
let clockRunning = false
vi.mock('../three/scene.js', () => ({
  getAllTimelineDuration: () => duration,
  isGlobalClockRunning: () => clockRunning,
}))
vi.mock('../three/globalTransport.js', () => ({
  playAll: vi.fn(() => 'Playing 2 active animation tracks.'),
  pauseAll: vi.fn(() => 'Paused all animation.'),
  stopAll: vi.fn(),
  scrubAll: vi.fn(),
  stepAll: vi.fn(),
}))

const TimelineBar = (await import('../panels/TimelineBar.jsx')).default
const transport = await import('../three/globalTransport.js')
const { useStore } = await import('../store.js')

beforeEach(() => {
  cleanup()
  vi.clearAllMocks()
  duration = 2
  clockRunning = false
  useStore.setState({
    showTimelineBar: true,
    characterOrder: ['c1'],
    recording: false,
    previewing: false,
    playback: 'stopped',
    objectAnimPlaying: false,
    globalTime: 0,
    currentTime: 0,
    animFps: 24,
  })
})

describe('timeline bar', () => {
  it('shows only when there is a character or something to play, and the setting is on', () => {
    useStore.setState({ characterOrder: [] })
    duration = 0
    const { container, rerender } = render(<TimelineBar />)
    expect(container.firstChild).toBeNull()

    duration = 1.5 // e.g. keyed scene motion with no character
    rerender(<TimelineBar />)
    expect(screen.getByRole('group', { name: 'Timeline' })).toBeTruthy()

    useStore.setState({ showTimelineBar: false })
    rerender(<TimelineBar />)
    expect(container.firstChild).toBeNull()
  })

  it('hides itself while recording or previewing a shot', () => {
    const { container } = render(<TimelineBar />)
    expect(container.firstChild).not.toBeNull()
    cleanup()
    useStore.setState({ recording: true })
    expect(render(<TimelineBar />).container.firstChild).toBeNull()
  })

  it('is inert, and says so, when there is nothing to play yet', () => {
    duration = 0
    render(<TimelineBar />)
    expect(screen.getByText('Nothing to play yet')).toBeTruthy()
    expect(screen.getByRole('slider', { name: 'Timeline' }).disabled).toBe(true)
    expect(screen.getByRole('button', { name: 'Forward one frame' }).disabled).toBe(true)
    expect(screen.getByRole('button', { name: 'Back one frame' }).disabled).toBe(true)
  })

  it('is a compact widget: icon-only buttons with play and stop between the frame steps, the range underneath', () => {
    const { container } = render(<TimelineBar />)
    const buttons = [...container.querySelectorAll('.timeline-buttons button')]
    expect(buttons.map((b) => b.getAttribute('aria-label'))).toEqual(['Back one frame', 'Play all', 'Stop all', 'Forward one frame'])
    expect(buttons.every((b) => b.textContent === '')).toBe(true)
    const bar = container.querySelector('.timeline-bar')
    expect(bar.children[0].className).toBe('timeline-buttons')
    expect(bar.children[1].querySelector('input[type=range]')).toBeTruthy()
  })

  it('Play all starts everything and shows what happened in place of the readout', () => {
    render(<TimelineBar />)
    fireEvent.click(screen.getByRole('button', { name: /Play all/ }))
    expect(transport.playAll).toHaveBeenCalledTimes(1)
    expect(screen.getByRole('status').textContent).toBe('Playing 2 active animation tracks.')
  })

  it('becomes Pause all while anything is playing, including scene motion', () => {
    useStore.setState({ objectAnimPlaying: true })
    render(<TimelineBar />)
    fireEvent.click(screen.getByRole('button', { name: /Pause all/ }))
    expect(transport.pauseAll).toHaveBeenCalledTimes(1)
    expect(transport.playAll).not.toHaveBeenCalled()
  })

  it('Stop all stops everything', () => {
    render(<TimelineBar />)
    fireEvent.click(screen.getByRole('button', { name: /Stop all/ }))
    expect(transport.stopAll).toHaveBeenCalledTimes(1)
  })

  it('dragging the range scrubs every character and object to that time', () => {
    render(<TimelineBar />)
    fireEvent.change(screen.getByRole('slider', { name: 'Timeline' }), { target: { value: '1.25' } })
    expect(transport.scrubAll).toHaveBeenCalledWith(1.25)
  })

  it('steps one frame either way from the shared playhead, and stops at the ends', () => {
    useStore.setState({ globalTime: 1 })
    render(<TimelineBar />)
    expect(screen.getByTitle('Frame 24 of 48')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Forward one frame' }))
    expect(transport.stepAll).toHaveBeenLastCalledWith(1, 24, 1)
    fireEvent.click(screen.getByRole('button', { name: 'Back one frame' }))
    expect(transport.stepAll).toHaveBeenLastCalledWith(-1, 24, 1)

    cleanup()
    useStore.setState({ globalTime: 0 })
    render(<TimelineBar />)
    expect(screen.getByRole('button', { name: 'Back one frame' }).disabled).toBe(true)
    cleanup()
    useStore.setState({ globalTime: 2 })
    render(<TimelineBar />)
    expect(screen.getByRole('button', { name: 'Forward one frame' }).disabled).toBe(true)
  })

  it('follows the active character when it is playing on its own, without Play all', () => {
    useStore.setState({ playback: 'playing', currentTime: 0.5, globalTime: 0 })
    clockRunning = false
    render(<TimelineBar />)
    expect(screen.getByText(/0\.50 \/ 2\.00s/)).toBeTruthy()
    cleanup()
    clockRunning = true
    useStore.setState({ globalTime: 1.5 })
    render(<TimelineBar />)
    expect(screen.getByText(/1\.50 \/ 2\.00s/)).toBeTruthy()
  })
})
