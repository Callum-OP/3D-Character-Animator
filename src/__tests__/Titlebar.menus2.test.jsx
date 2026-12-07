import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent, cleanup, act } from '@testing-library/react'
import React from 'react'

vi.mock('../three/scene.js', async (importOriginal) => ({
  ...(await importOriginal()),
  setCameraToSelection: vi.fn(),
  setCameraToTarget: vi.fn(),
}))
const mirrorPose = vi.fn(() => 3)
vi.mock('../three/posing.js', async (importOriginal) => ({
  ...(await importOriginal()),
  mirrorPose: (...a) => mirrorPose(...a),
}))

import TitleBar from '../panels/TitleBar.jsx'
import { useStore } from '../store.js'
import { setCameraToSelection } from '../three/scene.js'
import { clearUndoHistory } from '../three/undoHistory.js'

const open = (name) => fireEvent.click(screen.getByRole('button', { name }))
const item = (name) => screen.getByRole('menuitem', { name })

beforeEach(() => {
  vi.clearAllMocks()
  clearUndoHistory()
  useStore.setState({
    modelInfo: { name: 'Hero', clipNames: [] },
    importedClipNames: [],
    mode: 'object',
    playback: 'stopped',
    sceneObjects: [{ id: 'a', name: 'Box', visible: true }],
    selectedObjectId: null,
    selectedObjectIds: [],
    sceneCameras: [],
    viewCameraId: null,
    transportRequest: null,
    sidebarHidden: false,
  })
})
afterEach(() => cleanup())

describe('fly-out sub-menus', () => {
  it('open with → and close with ←, keeping focus in place', async () => {
    render(<TitleBar />)
    open('Animation')
    const goTo = item('Go to')
    goTo.focus()
    fireEvent.keyDown(goTo, { key: 'ArrowRight' })
    expect(goTo.getAttribute('aria-expanded')).toBe('true')
    await act(() => new Promise((r) => requestAnimationFrame(r)))
    expect(document.activeElement).toBe(item('Start'))
    fireEvent.keyDown(document.activeElement, { key: 'ArrowLeft' })
    expect(goTo.getAttribute('aria-expanded')).toBe('false')
    expect(document.activeElement).toBe(goTo)
  })

  it('show keyboard shortcuts beside their items', () => {
    render(<TitleBar />)
    open('File')
    expect(item('Save').getAttribute('aria-keyshortcuts')).toBe('Control+S')
    expect(item('Save').textContent).toContain('Ctrl+S')
  })
})

describe('Edit menu', () => {
  it('greys out Undo and Redo when there is nothing to undo', () => {
    render(<TitleBar />)
    open('Edit')
    expect(item('Undo').disabled).toBe(true)
    expect(item('Redo').disabled).toBe(true)
  })

  it('offers the selection’s own actions under Selected …', () => {
    useStore.setState({ selectedObjectId: 'a', selectedObjectIds: ['a'] })
    render(<TitleBar />)
    open('Edit')
    fireEvent.click(item('Selected object'))
    expect(item('Delete')).toBeTruthy()
  })

  it('mirrors the pose from the Pose sub-menu', () => {
    render(<TitleBar />)
    open('Edit')
    fireEvent.click(item('Pose'))
    fireEvent.click(item('Upper body'))
    expect(mirrorPose).toHaveBeenCalledWith('upper')
  })
})

describe('View menu', () => {
  it('switches mode and frames the selection', () => {
    render(<TitleBar />)
    open('View')
    expect(screen.getByRole('menuitemradio', { name: 'Object' }).getAttribute('aria-checked')).toBe('true')
    fireEvent.click(screen.getByRole('menuitemradio', { name: 'Pose' }))
    expect(useStore.getState().mode).toBe('bone')
    open('View')
    fireEvent.click(item('Frame selected'))
    expect(setCameraToSelection).toHaveBeenCalled()
  })

  it('toggles the side panel', () => {
    render(<TitleBar />)
    open('View')
    fireEvent.click(screen.getByRole('menuitemcheckbox', { name: 'Side panel' }))
    expect(useStore.getState().sidebarHidden).toBe(true)
  })

  it('needs a camera before it can look through one', () => {
    render(<TitleBar />)
    open('View')
    expect(item('Look through camera').disabled).toBe(true)
  })
})

describe('Animation menu', () => {
  it('asks the Animate panel to step, jump and key', () => {
    render(<TitleBar />)
    open('Animation')
    fireEvent.click(item('Go to'))
    fireEvent.click(item('Next frame'))
    expect(useStore.getState().transportRequest.action).toBe('stepForward')
    open('Animation')
    fireEvent.click(item('Key Position'))
    expect(useStore.getState().transportRequest.action).toBe('keyPosition')
  })
})

describe('app-wide shortcuts', () => {
  it('claims Ctrl+S even with nothing to save, so the browser’s Save page doesn’t open', () => {
    useStore.setState({ modelInfo: null, sceneObjects: [] })
    render(<TitleBar />)
    const e = new KeyboardEvent('keydown', { key: 's', ctrlKey: true, cancelable: true })
    window.dispatchEvent(e)
    expect(e.defaultPrevented).toBe(true)
  })

  it('Ctrl+, opens Settings', () => {
    const onOpenSettings = vi.fn()
    render(<TitleBar onOpenSettings={onOpenSettings} />)
    window.dispatchEvent(new KeyboardEvent('keydown', { key: ',', ctrlKey: true, cancelable: true }))
    expect(onOpenSettings).toHaveBeenCalled()
  })
})
