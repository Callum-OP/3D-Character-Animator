import { describe, it, vi, expect, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent, cleanup, act, within } from '@testing-library/react'
import React from 'react'
import * as THREE from 'three'

vi.mock('../three/Viewport.jsx', () => ({
  default: () => React.createElement('div', { 'data-testid': 'viewport-stub' }),
}))

// A character with a face split over two meshes, and a root to key.
const charRoot = new THREE.Group()
const hips = new THREE.Bone()
hips.name = 'Hips'
charRoot.add(hips)
const mesh = (names) => {
  const m = new THREE.Mesh() // a real scene node, so animation bindings can find it
  m.name = 'M'
  m.morphTargetDictionary = Object.fromEntries(names.map((n, i) => [n, i]))
  m.morphTargetInfluences = names.map(() => 0)
  charRoot.add(m)
  return m
}
const head = mesh(['Smile'])
const teeth = mesh(['Smile'])
const fakeModel = { root: charRoot, bones: [hips], meshes: [head, teeth], clips: [], info: {} }

vi.mock('../three/scene.js', async (importOriginal) => {
  const actual = await importOriginal()
  return { ...actual, getCurrentModel: () => fakeModel }
})
vi.mock('../three/objects.js', async (importOriginal) => {
  const actual = await importOriginal()
  return { ...actual, getObjectRootById: () => charRoot }
})

import App from '../App.jsx'
import { useStore } from '../store.js'
import { initAnimation, setAnimationModel } from '../three/animation.js'
import { undo, redo } from '../three/keyframeHistory.js'
import { clearUndoHistory } from '../three/undoHistory.js'

const emptyAnim = () => ({ tracks: {}, root: [], meshes: {}, cameras: {}, cuts: [], morphs: {}, lights: {} })
const st = () => useStore.getState()

beforeEach(() => {
  window.confirm = vi.fn(() => true)
  initAnimation({
    requestRender: () => {},
    suspendPosing: () => {},
    resumePosing: () => {},
    onTime: () => {},
    onEnded: () => {},
    setContinuousRender: () => {},
  })
  setAnimationModel(fakeModel, 1)
  head.morphTargetInfluences.fill(0)
  teeth.morphTargetInfluences.fill(0)
  useStore.setState({
    modelInfo: { name: 'TestChar', bones: [{ name: 'Hips', deform: true, depth: 0 }], meshCount: 2, boneCount: 1, clipNames: [] },
    mode: 'object',
    playbackSource: 'edit',
    activeClipName: null,
    playback: 'stopped',
    rippleRootEdit: false,
    replaceEditsForward: false,
    replaceEditsScope: 'both',
    blendNearbyEdits: false,
    autoKeyMovement: false,
    animDuration: 4,
    currentTime: 0,
    animData: emptyAnim(),
    sceneObjects: [{ id: 1, name: 'TestChar', isCharacter: true, characterId: 1, visible: true }],
    activeCharacterId: 1,
    selectedObjectId: 1,
    selectedObjectIds: [1],
    objectAnimData: {},
  })
  render(React.createElement(App))
  fireEvent.click(screen.getByText('Animate'))
})
afterEach(cleanup)

describe('Save in the Animate panel', () => {
  it('shows unsaved changes after keying, then Save as… names a clip and keeps editing it', () => {
    expect(screen.getByRole('status', { name: 'Clip status' }).textContent).toMatch(/nothing keyed yet/i)
    fireEvent.click(screen.getByRole('button', { name: /Key Position/ }))
    expect(screen.getByRole('status', { name: 'Clip status' }).textContent).toMatch(/unsaved changes/i)

    const saveAs = screen.getByRole('button', { name: 'Save as…' })
    const save = within(saveAs.parentElement).getByRole('button', { name: 'Save' })
    expect(save.closest('[role="status"]')).toBeNull()
    expect(save.parentElement).toBe(saveAs.parentElement)
    fireEvent.click(save)
    const input = screen.getByLabelText('Clip name')
    fireEvent.change(input, { target: { value: 'Wave' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save clip' }))

    expect(st().activeClipName).toBe('Wave')
    expect(st().playbackSource).toBe('clip')
    const text = screen.getByRole('status', { name: 'Clip status' }).textContent
    expect(text).toMatch(/Showing “Wave”/)
    expect(screen.getByRole('button', { name: 'Save as…' })).toBeTruthy()
    // saving to a .3dclip file lives in its own menu
    fireEvent.click(screen.getByRole('tab', { name: 'Clips' }))
    fireEvent.click(screen.getByRole('button', { name: '3D clip files' }))
    expect(screen.getByRole('button', { name: 'Open 3D clip…' })).toBeTruthy()
    expect(within(screen.getByRole('region', { name: '3D clip files' })).getByRole('button', { name: 'Save' }).disabled).toBe(false)
  })
})

describe('Essentials are always in view', () => {
  it('Import BVH sits right next to New, and is never tucked away', () => {
    const importBtn = screen.getByRole('button', { name: 'Import BVH…' })
    const newBtn = screen.getByRole('button', { name: 'New animation' })
    expect(importBtn.parentElement).toBe(newBtn.parentElement)
    expect(importBtn.closest('details')).toBeNull()
  })

  it('shows Key Position and Carry edits forward on the same row', () => {
    const key = screen.getByRole('button', { name: 'Key Position' })
    expect(key.className).toMatch(/key-position-btn/)
    const movement = screen.getByRole('region', { name: 'Character Movement Keys' })
    expect(within(movement).getByText("Save the character's pose and position on a frame within the clip.")).toBeTruthy()
    expect(within(movement).getByRole('button', { name: /Key Position/ })).toBe(key)
    expect(within(movement).getByRole('button', { name: /Carry edits forward/ }).parentElement).toBe(key.parentElement)
    expect(within(movement).queryByRole('button', { name: /Replace edits forward/ })).toBeNull()
    expect(within(movement).getByLabelText('Auto-key changes')).toBeTruthy()
    expect(within(movement).getByLabelText('Blend nearby frames')).toBeTruthy()
    expect(within(movement).getByRole('button', { name: 'Add Frame Before' })).toBeTruthy()
    expect(within(movement).getByRole('button', { name: 'Add Frame After' })).toBeTruthy()
    expect(within(movement).getByRole('button', { name: 'Delete Frame' })).toBeTruthy()
    fireEvent.click(key)
    expect(Object.keys(st().animData.root || []).length).toBeGreaterThan(0)
    expect(screen.getByText(/Saved the pose and position/)).toBeTruthy()
  })

  it('offers replace and its scope under the forward mode and switches back to carry', () => {
    const carry = screen.getByRole('button', { name: /Carry edits forward/ })
    fireEvent.click(carry)
    expect(st().rippleRootEdit).toBe(true)
    const replace = screen.getByRole('button', { name: /Replace edits forward/ })
    const scope = screen.getByLabelText('What replace edits forward replaces')
    expect(replace.parentElement).toBe(scope.parentElement)
    fireEvent.change(scope, { target: { value: 'movement' } })
    fireEvent.click(replace)
    expect(st().replaceEditsForward).toBe(true)
    expect(replace.textContent).toContain('✓')
    expect(carry.textContent).toContain('✓')
    expect(st().rippleRootEdit).toBe(false)
    expect(st().replaceEditsScope).toBe('movement')
    expect(carry.getAttribute('aria-pressed')).toBe('true')
    fireEvent.click(replace)
    expect(st().rippleRootEdit).toBe(true)
    expect(st().replaceEditsForward).toBe(false)
    fireEvent.click(replace)
    fireEvent.click(carry)
    expect(st().rippleRootEdit).toBe(false)
    expect(st().replaceEditsForward).toBe(false)
    expect(screen.queryByRole('button', { name: /Replace edits forward/ })).toBeNull()
  })

  it('Blend nearby frames is a plain toggle with a spread slider, and excludes Carry edits forward', () => {
    const autoKey = screen.getByLabelText('Auto-key changes')
    expect(autoKey.closest('.keyframe-toggles')).toBe(screen.getByLabelText('Blend nearby frames').closest('.keyframe-toggles'))
    fireEvent.click(autoKey)
    expect(st().autoKeyMovement).toBe(true)
    expect(screen.queryByLabelText('Blend spread in frames')).toBeNull()
    fireEvent.click(screen.getByLabelText('Blend nearby frames'))
    expect(st().blendNearbyEdits).toBe(true)
    const spread = screen.getByLabelText('Blend spread in frames')
    const readout = spread.parentElement.querySelector('output')
    fireEvent.change(spread, { target: { value: '1' } })
    expect(readout.textContent).toBe('+1f')
    fireEvent.change(spread, { target: { value: '15' } })
    expect(readout.textContent).toBe('+15f')
    fireEvent.click(screen.getByRole('button', { name: /Carry edits forward/ }))
    expect(st().blendNearbyEdits).toBe(false)
  })

  it('Insert frame / Delete frame change the length of the animation', () => {
    fireEvent.click(screen.getByRole('button', { name: /Key Position/ }))
    const before = st().animDuration
    fireEvent.click(screen.getByRole('button', { name: 'Add Frame After' }))
    expect(st().animDuration).toBeGreaterThan(before)
    expect(screen.getByText(/Inserted a frame after/)).toBeTruthy()
  })

  it('undoes and redoes a duration edit', () => {
    clearUndoHistory()
    fireEvent.change(screen.getByRole('spinbutton', { name: /Duration/ }), { target: { value: '3' } })
    expect(st().animDuration).toBe(3)
    act(() => undo())
    expect(st().animDuration).toBe(4)
    act(() => redo())
    expect(st().animDuration).toBe(3)
  })

  it('undoes a frame deletion separately from the key created before it', () => {
    clearUndoHistory()
    fireEvent.click(screen.getByRole('button', { name: /Key Position/ }))
    expect(st().animData.root).toHaveLength(1)
    fireEvent.click(screen.getByRole('button', { name: 'Delete Frame' }))
    expect(st().animData.root).toHaveLength(0)
    act(() => undo())
    expect(st().animData.root).toHaveLength(1)
    expect(st().animDuration).toBe(4)
    act(() => undo())
    expect(st().animData.root).toHaveLength(0)
    act(() => redo())
    act(() => redo())
    expect(st().animData.root).toHaveLength(0)
    expect(st().animDuration).toBeCloseTo(4 - 1 / st().animFps)
  })
})
