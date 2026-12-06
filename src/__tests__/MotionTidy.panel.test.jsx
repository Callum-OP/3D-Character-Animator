import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react'
import * as THREE from 'three'

vi.mock('../three/scene.js', () => ({ getCurrentModel: vi.fn(() => null) }))
vi.mock('../three/animation.js', () => ({
  findClip: vi.fn(),
  buildEditClip: vi.fn(() => ({ name: '' })),
  addGeneratedClip: vi.fn((clip) => clip.name),
  renameClip: vi.fn((name) => name),
  removeClip: vi.fn(() => true),
  selectClip: vi.fn(() => 1),
  getClipInPlacePreference: vi.fn(() => null),
}))
vi.mock('../three/clipSwitch.js', () => ({ adoptClipKeys: vi.fn() }))
vi.mock('../dialogs.js', () => ({ confirmDialog: vi.fn(() => true) }))

import MotionTidyPanel from '../panels/MotionTidyPanel.jsx'
import { useStore } from '../store.js'
import { getCurrentModel } from '../three/scene.js'
import { findClip, buildEditClip, addGeneratedClip, removeClip, renameClip, selectClip } from '../three/animation.js'
import { confirmDialog } from '../dialogs.js'

function realBone(name, parent, position) {
  const b = new THREE.Bone()
  b.name = name
  if (position) b.position.set(position.x, position.y, position.z)
  if (parent) parent.add(b)
  return b
}

function makeTestModel() {
  const root = new THREE.Object3D()
  const hips = realBone('Hips', null)
  root.add(hips)
  const spine = realBone('Spine', hips, { x: 0, y: 0.1, z: 0 })
  return { root, bones: [hips, spine], meshes: [] }
}

function makeTestClip(fps, count) {
  const times = Array.from({ length: count }, (_, i) => i / fps)
  const values = []
  for (let i = 0; i < count; i++) {
    const q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), (i / count) * 0.2)
    values.push(q.x, q.y, q.z, q.w)
  }
  const track = new THREE.QuaternionKeyframeTrack('Spine.quaternion', times, values)
  return new THREE.AnimationClip('Walk', times[count - 1], [track])
}

describe('MotionTidyPanel', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    localStorage.clear() // the panel persists its settings here — don't let one test's preset bleed into the next
    useStore.setState({ modelInfo: null, importedClipNames: [] })
  })
  afterEach(() => { cleanup(); localStorage.clear(); useStore.setState({ modelInfo: null, importedClipNames: [] }) })

  it('asks for a character to be loaded first when there is none', () => {
    render(<MotionTidyPanel onClose={() => {}} />)
    expect(screen.getByText(/load a character first/i)).toBeTruthy()
  })

  it('closes on Escape (but not while running)', () => {
    const onClose = vi.fn()
    useStore.setState({ modelInfo: { clipNames: ['Walk'] }, importedClipNames: [] })
    render(<MotionTidyPanel onClose={onClose} />)
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(onClose).toHaveBeenCalled()
  })

  it('lists the character\'s clips and fills controls from a preset', () => {
    useStore.setState({ modelInfo: { clipNames: ['Walk', 'Idle'] }, importedClipNames: ['Imported_Dance'] })
    render(<MotionTidyPanel onClose={() => {}} />)
    const clipSelect = screen.getByLabelText('Clip')
    expect([...clipSelect.options].map((o) => o.value)).toEqual(['Walk', 'Idle', 'Imported_Dance'])

    const jointLimits = screen.getByLabelText('Joint limits')
    expect(jointLimits.checked).toBe(false)
    fireEvent.change(screen.getByLabelText('Preset'), { target: { value: 'mocapCleanup' } })
    expect(jointLimits.checked).toBe(true)
  })

  it('"Add movement" toggles foot planting, foot levelling and add-travel-from-feet together, and reflects them back', () => {
    useStore.setState({ modelInfo: { clipNames: ['Walk'] }, importedClipNames: [] })
    render(<MotionTidyPanel onClose={() => {}} />)
    const addMovement = screen.getByLabelText(/add movement/i)
    expect(addMovement.checked).toBe(false)
    expect(screen.getByLabelText('Foot planting (anti-slide)').checked).toBe(false)

    fireEvent.click(addMovement)
    expect(screen.getByLabelText('Foot planting (anti-slide)').checked).toBe(true)
    expect(screen.getByLabelText('Foot levelling').checked).toBe(true)
    expect(screen.getByLabelText('Root motion').value).toBe('addFromFeet')

    fireEvent.click(addMovement)
    expect(screen.getByLabelText('Foot planting (anti-slide)').checked).toBe(false)
    expect(screen.getByLabelText('Root motion').value).toBe('keep')
  })

  it('"Remove movement" is the opposite of "Add movement" and the two can\'t both be on', () => {
    useStore.setState({ modelInfo: { clipNames: ['Walk'] }, importedClipNames: [] })
    render(<MotionTidyPanel onClose={() => {}} />)
    const addMovement = screen.getByLabelText(/add movement/i)
    const removeMovement = screen.getByLabelText(/remove movement/i)

    fireEvent.click(addMovement)
    expect(addMovement.checked).toBe(true)
    fireEvent.click(removeMovement)
    expect(screen.getByLabelText('Root motion').value).toBe('inPlace')
    expect(removeMovement.checked).toBe(true)
    expect(addMovement.checked).toBe(false) // same underlying field — only one mode can be active
  })

  it('turning on "Add movement" switches a loop already set to "in place" to carry the travel per cycle instead of cancelling it', () => {
    useStore.setState({ modelInfo: { clipNames: ['Walk'] }, importedClipNames: [] })
    render(<MotionTidyPanel onClose={() => {}} />)
    fireEvent.click(screen.getByLabelText(/make this a seamless loop/i))
    expect(screen.getByLabelText('Root in the loop').value).toBe('inPlace')

    fireEvent.click(screen.getByLabelText(/add movement/i))
    expect(screen.getByLabelText('Root in the loop').value).toBe('perCycleOffset')
  })

  it('turning on the loop after "Add movement" is already on also picks the per-cycle-offset root mode', () => {
    useStore.setState({ modelInfo: { clipNames: ['Walk'] }, importedClipNames: [] })
    render(<MotionTidyPanel onClose={() => {}} />)
    fireEvent.click(screen.getByLabelText(/add movement/i))
    fireEvent.click(screen.getByLabelText(/make this a seamless loop/i))
    expect(screen.getByLabelText('Root in the loop').value).toBe('perCycleOffset')
  })

  it('defaults the source clip to whichever clip is already active', () => {
    useStore.setState({
      modelInfo: { clipNames: ['Walk', 'Idle'] },
      importedClipNames: [],
      playbackSource: 'clip',
      activeClipName: 'Idle',
    })
    render(<MotionTidyPanel onClose={() => {}} />)
    expect(screen.getByLabelText('Clip').value).toBe('Idle')
  })

  it("disables Replace the original for a clip baked into the model file", async () => {
    useStore.setState({ modelInfo: { clipNames: ['Walk'] }, importedClipNames: [] })
    const model = makeTestModel()
    getCurrentModel.mockReturnValue(model)
    findClip.mockReturnValue(makeTestClip(30, 10))
    render(<MotionTidyPanel onClose={() => {}} />)
    fireEvent.click(screen.getByRole('button', { name: /run/i }))
    await screen.findByRole('button', { name: /save as new clip/i })
    expect(screen.getByLabelText(/replace the original/i).disabled).toBe(true)
  })

  it('runs the pipeline on the chosen clip, reports in plain language, then saves and activates the new clip', async () => {
    useStore.setState({
      modelInfo: { clipNames: [] },
      importedClipNames: ['Walk'],
      loop: false,
      speed: 1,
      removeClipMovement: false,
      animData: { tracks: {}, root: [] },
    })
    const model = makeTestModel()
    getCurrentModel.mockReturnValue(model)
    const clip = makeTestClip(30, 10)
    findClip.mockReturnValue(clip)

    render(<MotionTidyPanel onClose={() => {}} />)
    fireEvent.click(screen.getByRole('button', { name: /run/i }))

    await screen.findByLabelText('Output clip name')

    fireEvent.click(screen.getByRole('button', { name: /save as new clip/i }))
    expect(buildEditClip).toHaveBeenCalled()
    expect(addGeneratedClip).toHaveBeenCalled()
    expect(await screen.findByText(/selected it/i)).toBeTruthy()

    // The new clip is now in the character's clip list and is the active one.
    expect(useStore.getState().importedClipNames).toContain('Walk_tidy')
    expect(useStore.getState().activeClipName).toBe('Walk_tidy')
    expect(useStore.getState().playbackSource).toBe('clip')
  })

  it('saving doesn\'t let a stale global "play in place" flag from an unrelated earlier clip suppress the new clip\'s own baked travel (regression)', async () => {
    useStore.setState({
      modelInfo: { clipNames: [] },
      importedClipNames: ['Walk'],
      loop: false,
      speed: 1,
      removeClipMovement: true, // left on from some other clip earlier in the session
      animData: { tracks: {}, root: [] },
    })
    getCurrentModel.mockReturnValue(makeTestModel())
    findClip.mockReturnValue(makeTestClip(30, 10))

    render(<MotionTidyPanel onClose={() => {}} />)
    fireEvent.click(screen.getByRole('button', { name: /run/i }))
    await screen.findByLabelText('Output clip name')
    fireEvent.click(screen.getByRole('button', { name: /save as new clip/i }))
    await screen.findByText(/selected it/i)

    expect(useStore.getState().removeClipMovement).toBe(false)
    expect(selectClip).toHaveBeenLastCalledWith('Walk_tidy', expect.objectContaining({ inPlace: false }), expect.anything())
  })

  it('replacing the original removes it and renames the result in its place (after confirmation)', async () => {
    useStore.setState({
      modelInfo: { clipNames: [] },
      importedClipNames: ['Walk'],
      loop: false,
      speed: 1,
      removeClipMovement: false,
      animData: { tracks: {}, root: [] },
    })
    getCurrentModel.mockReturnValue(makeTestModel())
    findClip.mockReturnValue(makeTestClip(30, 10))
    renameClip.mockReturnValue('Walk')

    render(<MotionTidyPanel onClose={() => {}} />)
    fireEvent.click(screen.getByRole('button', { name: /run/i }))
    await screen.findByRole('button', { name: /save as new clip/i })
    fireEvent.click(screen.getByLabelText(/replace the original/i))
    fireEvent.click(screen.getByRole('button', { name: /replace original/i }))

    expect(confirmDialog).toHaveBeenCalled()
    expect(removeClip).toHaveBeenCalledWith('Walk')
    expect(renameClip).toHaveBeenCalledWith('Walk_tidy', 'Walk')
    expect(await screen.findByText(/replaced "walk"/i)).toBeTruthy()
    expect(useStore.getState().activeClipName).toBe('Walk')
  })

  it('loops a clip longer than 4s without truncating it to a short default cap (regression)', async () => {
    // A 10s clip with a genuine ~5s cycle. The old default capped the loop
    // search at maxLoopSec=4, which couldn't see the real 5s period and
    // silently threw away roughly half the animation. DC-shifted cosine
    // (not a plain sine) so pose-distance alone can't confuse the half-
    // period point with the real one — see MotionTidy.loop.test.js.
    const fps = 10
    const count = 101 // 10s
    const period = 50 // 5s
    const times = Array.from({ length: count }, (_, i) => i / fps)
    const values = []
    for (let i = 0; i < count; i++) {
      const angle = THREE.MathUtils.degToRad(15) * (0.5 + 0.5 * Math.cos((2 * Math.PI * i) / period))
      const q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), angle)
      values.push(q.x, q.y, q.z, q.w)
    }
    const track = new THREE.QuaternionKeyframeTrack('Spine.quaternion', times, values)
    const longClip = new THREE.AnimationClip('Dance', times[count - 1], [track])

    useStore.setState({
      modelInfo: { clipNames: [] },
      importedClipNames: ['Dance'],
      loop: false,
      speed: 1,
      removeClipMovement: false,
      animData: { tracks: {}, root: [] },
    })
    getCurrentModel.mockReturnValue(makeTestModel())
    findClip.mockReturnValue(longClip)

    render(<MotionTidyPanel onClose={() => {}} />)
    fireEvent.click(screen.getByLabelText(/make this a seamless loop/i))
    fireEvent.click(screen.getByRole('button', { name: /run/i }))
    await screen.findByLabelText('Output clip name')
    fireEvent.click(screen.getByRole('button', { name: /save as new clip/i }))

    const savedDuration = buildEditClip.mock.calls.at(-1)[1]
    expect(savedDuration).toBeGreaterThan(4)
  })
})
