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
    fireEvent.click(screen.getByRole('button', { name: /Key position/ }))
    expect(screen.getByRole('status', { name: 'Clip status' }).textContent).toMatch(/unsaved changes/i)

    fireEvent.click(within(screen.getByRole('status', { name: 'Clip status' })).getByRole('button', { name: 'Save' }))
    const input = screen.getByLabelText('Clip name')
    fireEvent.change(input, { target: { value: 'Wave' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save clip' }))

    expect(st().activeClipName).toBe('Wave')
    expect(st().playbackSource).toBe('clip')
    const text = screen.getByRole('status', { name: 'Clip status' }).textContent
    expect(text).toMatch(/Editing “Wave”/)
    expect(screen.getByRole('button', { name: 'Save to file…' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Save as copy…' })).toBeTruthy()
  })
})
