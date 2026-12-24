import { describe, it, vi, expect, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent, cleanup, within, act } from '@testing-library/react'
import React from 'react'

vi.mock('../three/Viewport.jsx', () => ({
  default: () => React.createElement('div', { 'data-testid': 'viewport-stub' }),
}))

import App from '../App.jsx'
import { useStore } from '../store.js'
import * as THREE from 'three'
import { initAnimation, setAnimationModel, addGeneratedClip, removeClip, selectClip, getCharacterClipDuration } from '../three/animation.js'

const rowOf = (name) =>
  Array.from(document.querySelectorAll('.clip-row')).find((r) => r.querySelector('.clip-name')?.textContent === name)

const emptyAnim = () => ({ tracks: {}, root: [], meshes: {}, cameras: {}, cuts: [], morphs: {}, lights: {} })

function setup() {
  const a = addGeneratedClip(new THREE.AnimationClip('Wave', 2, []))
  const b = addGeneratedClip(new THREE.AnimationClip('Jump', 1, []))
  useStore.setState({
    modelInfo: { name: 'TestChar', bones: [{ name: 'Hips', deform: true, depth: 0 }], meshCount: 1, boneCount: 1, clipNames: ['Walk'] },
    mode: 'object',
    playbackSource: 'clip',
    activeClipName: null,
    importedClipNames: [a, b],
    playback: 'stopped',
    animDuration: 2,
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
  fireEvent.click(screen.getByRole('tab', { name: 'Clips' }))
}

beforeEach(() => {
  window.confirm = vi.fn(() => true)
  initAnimation({
    requestRender: () => {}, suspendPosing: () => {}, resumePosing: () => {},
    onTime: () => {}, onEnded: () => {}, setContinuousRender: () => {},
  })
  setAnimationModel({ root: new THREE.Group(), bones: [], meshes: [], clips: [new THREE.AnimationClip('Walk', 1, [])] }, 1)
})
afterEach(cleanup)

describe('removeClip (engine)', () => {
  it('removes imported clips only, never built-in ones', () => {
    addGeneratedClip(new THREE.AnimationClip('Wave', 2, []))
    expect(removeClip('Walk')).toBe(false)
    expect(selectClip('Walk')).toBe(1)
    expect(removeClip('Wave')).toBe(true)
    expect(getCharacterClipDuration(1, 'Wave')).toBe(0)
    expect(removeClip('Wave')).toBe(false)
  })
})

describe('Clips on this character', () => {
  it('lists every clip, built-in ones flagged, and deletes an imported clip from the menu', () => {
    setup()
    expect(screen.getByText(/Clips on this character \(3\)/)).toBeTruthy()
    expect(screen.getByText('built in')).toBeTruthy()
    const row = rowOf('Wave')
    fireEvent.click(within(row).getByLabelText('Clip options'))
    fireEvent.click(screen.getByText('Delete clip'))
    expect(useStore.getState().importedClipNames).toEqual(['Jump'])
    expect(rowOf('Wave')).toBeUndefined()
    expect(getCharacterClipDuration(1, 'Wave')).toBe(0)
  })

  it('offers no rename or delete for a built-in clip', () => {
    setup()
    const row = rowOf('Walk')
    fireEvent.click(within(row).getByLabelText('Clip options'))
    expect(screen.queryByText('Delete clip')).toBeNull()
    expect(screen.queryByText('Rename')).toBeNull()
    expect(screen.getByText('Trim…')).toBeTruthy()
    expect(screen.queryByText('Mirror upper body ↔')).toBeNull()
    expect(screen.queryByText('Mirror lower body ↔')).toBeNull()
    expect(within(screen.getByRole('menu')).getByText('Mirror second half')).toBeTruthy()
    fireEvent.keyDown(document.body, { key: 'Escape' })
    fireEvent.click(screen.getByRole('button', { name: 'Edit this clip' }))
    expect(screen.getByText('Mirror second half')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Whole body' }).getAttribute('aria-pressed')).toBe('true')
    fireEvent.click(screen.getByRole('button', { name: 'Above hips' }))
    expect(screen.getByRole('button', { name: 'Above hips' }).getAttribute('aria-pressed')).toBe('true')
    expect(screen.getByRole('button', { name: 'Whole body' }).getAttribute('aria-pressed')).toBe('false')
  })

  it('creates and selects a grounded copy of the active clip', () => {
    const root = new THREE.Group()
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(1, 2, 1), new THREE.MeshBasicMaterial())
    root.add(mesh)
    setAnimationModel({ root, bones: [], meshes: [mesh], clips: [new THREE.AnimationClip('Walk', 1, [])] }, 1)
    setup()
    fireEvent.click(rowOf('Walk'))
    fireEvent.click(screen.getByRole('button', { name: 'Edit this clip' }))
    fireEvent.click(screen.getByRole('button', { name: 'Ground clip' }))
    expect(useStore.getState().activeClipName).toBe('Walk (grounded)')
    expect(useStore.getState().importedClipNames).toContain('Walk (grounded)')
    expect(rowOf('Walk')).toBeTruthy()
    expect(new THREE.Box3().setFromObject(root, true).min.y).toBeCloseTo(0)
  })

  it('uses the selected body region for the clip row continuation action', () => {
    const root = new THREE.Group()
    const hips = new THREE.Bone()
    hips.name = 'Hips'
    const left = new THREE.Bone()
    left.name = 'LeftArm'
    const right = new THREE.Bone()
    right.name = 'RightArm'
    hips.add(left, right)
    root.add(hips)
    const track = new THREE.QuaternionKeyframeTrack('LeftArm.quaternion', [0, 1], [0, 0, 0, 1, 0, 0, 0.3, 0.953939])
    setAnimationModel({ root, bones: [hips, left, right], meshes: [], clips: [new THREE.AnimationClip('Walk', 1, [track])] }, 1)
    setup()
    fireEvent.click(screen.getByRole('button', { name: 'Edit this clip' }))
    fireEvent.click(screen.getByRole('button', { name: 'Above hips' }))
    fireEvent.click(within(rowOf('Walk')).getByLabelText('Clip options'))
    fireEvent.click(within(screen.getByRole('menu')).getByText('Mirror second half'))
    expect(useStore.getState().activeClipName).toBe('Walk (second half mirrored, upper body)')
  })

  it('renames inline and keeps the renamed clip selected', () => {
    setup()
    fireEvent.click(rowOf('Wave'))
    expect(useStore.getState().activeClipName).toBe('Wave')
    const row = rowOf('Wave')
    fireEvent.click(within(row).getByLabelText('Clip options'))
    fireEvent.click(screen.getByText('Rename'))
    const input = screen.getByLabelText('Name')
    fireEvent.change(input, { target: { value: 'Big wave' } })
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(useStore.getState().importedClipNames).toEqual(['Big wave', 'Jump'])
    expect(useStore.getState().activeClipName).toBe('Big wave')
  })

  it('deleting the active clip lands on a neighbouring clip', () => {
    setup()
    fireEvent.click(rowOf('Jump'))
    const row = rowOf('Jump')
    fireEvent.click(within(row).getByLabelText('Clip options'))
    fireEvent.click(screen.getByText('Delete clip'))
    expect(useStore.getState().activeClipName).toBe('Wave')
    expect(useStore.getState().playbackSource).toBe('clip')
  })

  it('combines checked clips in selection order without changing the active clip on check', () => {
    setup()
    expect(screen.queryByRole('button', { name: /^Combine/ })).toBeNull() // appears once something is ticked
    fireEvent.click(screen.getByLabelText('Select Jump for combining'))
    const combine = screen.getByRole('button', { name: /^Combine/ })
    expect(combine.disabled).toBe(true)
    expect(useStore.getState().activeClipName).toBeNull()
    fireEvent.click(screen.getByLabelText('Select Walk for combining'))
    expect(combine.disabled).toBe(false)
    expect(within(rowOf('Jump')).getByTitle('Combine order').textContent).toBe('1')
    expect(within(rowOf('Walk')).getByTitle('Combine order').textContent).toBe('2')
    fireEvent.click(combine)
    expect(useStore.getState().activeClipName).toBe('Jump + Walk')
    expect(useStore.getState().importedClipNames).toContain('Jump + Walk')
    expect(screen.queryByRole('button', { name: /^Combine/ })).toBeNull()
  })

  it('keeps selection consistent when clips are renamed or deleted from the menu', () => {
    setup()
    fireEvent.click(screen.getByLabelText('Select Wave for combining'))
    fireEvent.click(screen.getByLabelText('Select Jump for combining'))
    fireEvent.click(within(rowOf('Wave')).getByLabelText('Clip options'))
    fireEvent.click(screen.getByText('Rename'))
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Big wave' } })
    fireEvent.keyDown(screen.getByLabelText('Name'), { key: 'Enter' })
    expect(screen.getByLabelText('Select Big wave for combining').checked).toBe(true)
    expect(screen.queryByLabelText('Delete Walk')).toBeNull()
    window.confirm.mockReturnValueOnce(false)
    fireEvent.click(within(rowOf('Jump')).getByLabelText('Clip options'))
    fireEvent.click(screen.getByText('Delete clip'))
    expect(rowOf('Jump')).toBeTruthy()
    expect(screen.getByRole('button', { name: /^Combine/ }).disabled).toBe(false)
    fireEvent.click(within(rowOf('Jump')).getByLabelText('Clip options'))
    fireEvent.click(screen.getByText('Delete clip'))
    expect(rowOf('Jump')).toBeUndefined()
    expect(screen.getByRole('button', { name: /^Combine/ }).disabled).toBe(true)
    expect(useStore.getState().activeClipName).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Clear selection' }))
    expect(screen.getByLabelText('Select Big wave for combining').checked).toBe(false)
  })

  it('deletes checked imported clips together, keeping built-in clips and selecting a survivor', () => {
    setup()
    fireEvent.click(rowOf('Jump'))
    fireEvent.click(screen.getByLabelText('Select Wave for combining'))
    fireEvent.click(screen.getByLabelText('Select Walk for combining'))
    fireEvent.click(screen.getByLabelText('Select Jump for combining'))
    window.confirm.mockReturnValueOnce(false)
    fireEvent.click(screen.getByLabelText('Delete Wave'))
    expect(useStore.getState().importedClipNames).toEqual(['Wave', 'Jump'])
    expect(screen.getByLabelText('Select Wave for combining').checked).toBe(true)
    fireEvent.click(screen.getByLabelText('Delete Wave'))
    expect(window.confirm).toHaveBeenLastCalledWith(expect.stringContaining('Built-in clips cannot be deleted'))
    expect(useStore.getState().importedClipNames).toEqual([])
    expect(getCharacterClipDuration(1, 'Wave')).toBe(0)
    expect(getCharacterClipDuration(1, 'Jump')).toBe(0)
    expect(useStore.getState().activeClipName).toBe('Walk')
    expect(screen.getByLabelText('Select Walk for combining').checked).toBe(true)
    expect(screen.getByRole('button', { name: /^Combine/ }).disabled).toBe(true)
  })

  it('deletes only an unchecked row, leaving checked clips selected', () => {
    setup()
    fireEvent.click(screen.getByLabelText('Select Wave for combining'))
    fireEvent.click(screen.getByLabelText('Select Walk for combining'))
    fireEvent.click(screen.getByLabelText('Delete Jump'))
    expect(useStore.getState().importedClipNames).toEqual(['Wave'])
    expect(screen.getByLabelText('Select Wave for combining').checked).toBe(true)
    expect(screen.getByLabelText('Select Walk for combining').checked).toBe(true)
  })

  it('returns to editable animation when all clips including the active clip are deleted', () => {
    setup()
    act(() => useStore.setState({ modelInfo: { ...useStore.getState().modelInfo, clipNames: [] } }))
    fireEvent.click(rowOf('Jump'))
    fireEvent.click(screen.getByLabelText('Select Wave for combining'))
    fireEvent.click(screen.getByLabelText('Select Jump for combining'))
    fireEvent.click(screen.getByLabelText('Delete Wave'))
    expect(useStore.getState().importedClipNames).toEqual([])
    expect(useStore.getState().activeClipName).toBeNull()
    expect(useStore.getState().playbackSource).toBe('edit')
  })

  it('clears combine selection when changing characters, even if clip names overlap', () => {
    setup()
    fireEvent.click(screen.getByLabelText('Select Wave for combining'))
    fireEvent.click(screen.getByLabelText('Select Walk for combining'))
    act(() => useStore.setState({ activeCharacterId: 2 }))
    expect(screen.getByLabelText('Select Wave for combining').checked).toBe(false)
    expect(screen.queryByRole('button', { name: /^Combine/ })).toBeNull()
  })
})

describe('the tools under the clip controls', () => {
  it('are two tabs, with one group folded out at a time', () => {
    setup()
    const tabs = within(screen.getByRole('tablist', { name: 'More animation tools' })).getAllByRole('tab')
    expect(tabs.length).toBeLessThanOrEqual(2)
    const edit = screen.getByRole('button', { name: 'Edit this clip' })
    const files = screen.getByRole('button', { name: '3D clip files' })
    expect(edit.getAttribute('aria-expanded')).toBe('false')
    fireEvent.click(edit)
    expect(screen.getByRole('button', { name: 'Ground clip' })).toBeTruthy()
    fireEvent.click(files)
    expect(screen.queryByRole('button', { name: 'Ground clip' })).toBeNull()
    expect(screen.getByRole('button', { name: 'Open 3D clip…' })).toBeTruthy()
    expect(rowOf('Walk')).toBeTruthy() // the list stays
  })

  it('Trim… on a clip shows the trim controls straight away', () => {
    setup()
    fireEvent.click(within(rowOf('Walk')).getByLabelText('Clip options'))
    fireEvent.click(screen.getByText('Trim…'))
    expect(screen.getByRole('button', { name: 'Create trimmed clip' })).toBeTruthy()
  })
})
