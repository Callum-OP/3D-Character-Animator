import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import React from 'react'

vi.mock('../three/scene.js', () => ({
  exportPNG: vi.fn(),
  capturePNG: vi.fn(async () => new Blob(['png'], { type: 'image/png' })),
  captureAnimationPNGs: vi.fn(async (fps, scale, onFrame) => {
    const count = Math.ceil(fps) + 1
    for (let frame = 0; frame < count; frame++) {
      await onFrame(new Blob([String(frame)], { type: 'image/png' }), frame, count)
    }
    return { count, duration: 1 }
  }),
  getAllTimelineDuration: vi.fn(() => 1),
  previewOutputSize: vi.fn(() => ({ width: 100, height: 100 })),
  exportSceneModel: vi.fn(async () => ({ ok: true, message: 'Exported.' })),
  exportFbxModel: vi.fn(async () => ({ ok: true, message: 'Wrote FBX.' })),
  enterFullscreen: vi.fn(),
}))
vi.mock('../three/animation.js', () => ({ exportAnimationBVH: vi.fn() }))
vi.mock('../three/exportShot.js', () => ({
  runExportShot: vi.fn(),
  canRecordVideo: () => false,
  resolveShotView: () => ({}),
  hideGizmosForShot: vi.fn(() => () => {}),
}))

import ExportPanel from '../panels/ExportPanel.jsx'
import { forgetAccordionStates } from '../panels/Accordion.jsx'
import { capturePNG, captureAnimationPNGs, exportFbxModel, exportSceneModel } from '../three/scene.js'
import { hideGizmosForShot } from '../three/exportShot.js'
import * as fsAccess from '../three/fsAccess.js'
import { useStore } from '../store.js'

let originalClipboard
afterEach(() => {
  cleanup()
  forgetAccordionStates()
  vi.clearAllMocks()
  vi.restoreAllMocks()
  if (originalClipboard === undefined) delete navigator.clipboard
  else Object.defineProperty(navigator, 'clipboard', { configurable: true, value: originalClipboard })
  originalClipboard = undefined
  vi.unstubAllGlobals()
  useStore.getState().setExportVideoFps(30)
  useStore.getState().setShowTargetFrameRateInPreview(true)
})

// Only Export video starts open; open another group by its title.
function openSection(title) {
  const head = screen.getByRole('button', { name: new RegExp(title) })
  if (head.getAttribute('aria-expanded') !== 'true') fireEvent.click(head)
}

function enableImageClipboard() {
  originalClipboard = navigator.clipboard
  const write = vi.fn().mockResolvedValue(undefined)
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { write } })
  vi.stubGlobal('ClipboardItem', class {
    constructor(data) {
      this.data = data
    }
  })
  return write
}

describe('Export panel — Include Material look in export', () => {
  it('is off by default and passes the choice to the scene export', async () => {
    render(<ExportPanel />)
    openSection('Export 3D model')
    const box = screen.getByLabelText('Include Material look in export')
    expect(box.checked).toBe(false)
    fireEvent.click(screen.getByText('Save as .glb'))
    await waitFor(() => expect(exportSceneModel).toHaveBeenCalledTimes(1))
    expect(exportSceneModel.mock.calls[0][3]).toEqual({ bakeLook: false, combineMeshes: false })

    fireEvent.click(box)
    fireEvent.click(screen.getByText('Save as .glb'))
    await waitFor(() => expect(exportSceneModel).toHaveBeenCalledTimes(2))
    expect(exportSceneModel.mock.calls[1][3]).toEqual({ bakeLook: true, combineMeshes: false })
  })
})

describe('Export panel — copy images', () => {
  it('copies a PNG without downloading it', async () => {
    const write = enableImageClipboard()
    render(<ExportPanel />)
    openSection('Export image')
    fireEvent.click(screen.getByRole('button', { name: 'Copy image' }))

    await waitFor(() => expect(write).toHaveBeenCalledTimes(1))
    expect(capturePNG).toHaveBeenCalledWith(2)
    expect(await write.mock.calls[0][0][0].data['image/png']).toBeInstanceOf(Blob)
    await waitFor(() => expect(screen.getByText('Copied a 100×100 PNG to the clipboard.')).toBeTruthy())
  })

  it('reports clipboard failures instead of claiming the image was copied', async () => {
    const write = enableImageClipboard()
    write.mockRejectedValueOnce(new Error('Permission denied'))
    const restore = vi.fn()
    hideGizmosForShot.mockReturnValueOnce(restore)
    render(<ExportPanel />)
    openSection('Export image')
    fireEvent.click(screen.getByRole('button', { name: 'Copy image' }))

    await waitFor(() => expect(screen.getByText('Could not copy the image: Permission denied')).toBeTruthy())
    expect(screen.queryByText(/Copied a .* PNG/)).toBeNull()
    expect(screen.getByRole('button', { name: 'Copy image' }).disabled).toBe(false)
    expect(restore).toHaveBeenCalledOnce()
  })

  it('reports an image capture failure and restores the gizmos', async () => {
    const write = enableImageClipboard()
    const restore = vi.fn()
    hideGizmosForShot.mockReturnValueOnce(restore)
    capturePNG.mockRejectedValueOnce(new Error('Capture failed'))
    render(<ExportPanel />)
    openSection('Export image')
    fireEvent.click(screen.getByRole('button', { name: 'Copy image' }))

    await waitFor(() => expect(screen.getByText('Could not copy the image: Capture failed')).toBeTruthy())
    expect(write).toHaveBeenCalledOnce()
    await expect(write.mock.calls[0][0][0].data['image/png']).rejects.toThrow('Capture failed')
    expect(restore).toHaveBeenCalledOnce()
    expect(screen.getByRole('button', { name: 'Copy image' }).disabled).toBe(false)
  })

  it('reports when image clipboard writing is unavailable', () => {
    originalClipboard = navigator.clipboard
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: undefined })
    vi.stubGlobal('ClipboardItem', undefined)
    render(<ExportPanel />)
    openSection('Export image')
    fireEvent.click(screen.getByRole('button', { name: 'Copy image' }))

    expect(screen.getByText('Clipboard image copying is not supported in this browser.')).toBeTruthy()
    expect(capturePNG).not.toHaveBeenCalled()
  })

  it('starts the clipboard write in the click handler before capture finishes', async () => {
    let resolveCapture
    capturePNG.mockReturnValueOnce(new Promise((resolve) => { resolveCapture = resolve }))
    const write = enableImageClipboard()
    render(<ExportPanel />)
    openSection('Export image')
    fireEvent.click(screen.getByRole('button', { name: 'Copy image' }))

    expect(write).toHaveBeenCalledOnce()
    expect(screen.getByText('Copying image…')).toBeTruthy()
    resolveCapture(new Blob(['png'], { type: 'image/png' }))
    await waitFor(() => expect(screen.getByText('Copied a 100×100 PNG to the clipboard.')).toBeTruthy())
  })

  it('waits for capture to finish before restoring gizmos after clipboard denial', async () => {
    let resolveCapture
    capturePNG.mockReturnValueOnce(new Promise((resolve) => { resolveCapture = resolve }))
    const write = enableImageClipboard()
    write.mockRejectedValueOnce(new DOMException('Denied', 'NotAllowedError'))
    const restore = vi.fn()
    hideGizmosForShot.mockReturnValueOnce(restore)
    vi.spyOn(fsAccess, 'inCrossOriginFrame').mockReturnValue(true)
    render(<ExportPanel />)
    openSection('Export image')
    fireEvent.click(screen.getByRole('button', { name: 'Copy image' }))

    await Promise.resolve()
    expect(restore).not.toHaveBeenCalled()
    resolveCapture(new Blob(['png'], { type: 'image/png' }))
    await waitFor(() => expect(screen.getByText(/hosting page may block clipboard access/)).toBeTruthy())
    expect(screen.getByText(/Save the image as a PNG instead/)).toBeTruthy()
    expect(restore).toHaveBeenCalledOnce()
  })

  it('suggests a PNG when the clipboard API is unavailable in an embedded page', () => {
    originalClipboard = navigator.clipboard
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: undefined })
    vi.spyOn(fsAccess, 'inCrossOriginFrame').mockReturnValue(true)
    render(<ExportPanel />)
    openSection('Export image')
    fireEvent.click(screen.getByRole('button', { name: 'Copy image' }))

    expect(screen.getByText(/hosting page may block clipboard access/)).toBeTruthy()
    expect(capturePNG).not.toHaveBeenCalled()
  })

  it('saves every animation frame as a numbered PNG in one zip, in order', async () => {
    let zipBlob = null
    let fileName = null
    URL.createObjectURL = vi.fn((blob) => { zipBlob = blob; return 'blob:zip' })
    URL.revokeObjectURL = vi.fn()
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function () { fileName = this.download })
    try {
      render(<ExportPanel />)
      fireEvent.change(screen.getByLabelText('Custom FPS'), { target: { value: '24' } })
      openSection('Export image')
      fireEvent.click(screen.getByRole('button', { name: 'Save all as images (zip)' }))

      await waitFor(() => expect(click).toHaveBeenCalledTimes(1))
      expect(captureAnimationPNGs).toHaveBeenCalledWith(24, 2, expect.any(Function))
      expect(fileName).toBe('render_frames.zip')
      const bytes = Buffer.from(await zipBlob.arrayBuffer())
      // central directory: entry count, then names in frame order
      const eocd = bytes.length - 22
      expect(bytes.readUInt32LE(eocd)).toBe(0x06054b50)
      expect(bytes.readUInt16LE(eocd + 10)).toBe(25)
      const names = []
      for (let at = bytes.readUInt32LE(eocd + 16), i = 0; i < 25; i++) {
        const len = bytes.readUInt16LE(at + 28)
        names.push(bytes.subarray(at + 46, at + 46 + len).toString())
        at += 46 + len
      }
      expect(names[0]).toBe('render_00001.png')
      expect(names[24]).toBe('render_00025.png')
      expect([...names].sort()).toEqual(names)
      await waitFor(() => expect(screen.getByText(/Saved 25 images/)).toBeTruthy())
    } finally {
      click.mockRestore()
    }
  })

})

describe('Export panel — custom frame rate', () => {
  it('accepts a custom FPS and keeps the preset buttons in sync', () => {
    render(<ExportPanel />)
    const input = screen.getByLabelText('Custom FPS')

    fireEvent.change(input, { target: { value: '48' } })
    expect(useStore.getState().exportVideoFps).toBe(48)
    expect(input.value).toBe('48')

    fireEvent.change(input, { target: { value: '29.97' } })
    expect(useStore.getState().exportVideoFps).toBe(29.97)
    expect(screen.getByText(/29\.97 fps, about/)).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: '24' }))
    expect(useStore.getState().exportVideoFps).toBe(24)
    expect(input.value).toBe('24')
  })

  it('bounds manually entered frame rates when editing ends', () => {
    render(<ExportPanel />)
    const input = screen.getByLabelText('Custom FPS')

    fireEvent.change(input, { target: { value: '240' } })
    fireEvent.blur(input)

    expect(useStore.getState().exportVideoFps).toBe(240)
    expect(input.value).toBe('240')
  })
})

describe('Export panel — preview frame rate', () => {
  it('uses the target frame rate in preview by default and saves the toggle preference', () => {
    render(<ExportPanel />)
    const toggle = screen.getByLabelText('Show target frame rate in preview')

    expect(toggle.checked).toBe(true)
    expect(useStore.getState().showTargetFrameRateInPreview).toBe(true)

    fireEvent.click(toggle)
    expect(useStore.getState().showTargetFrameRateInPreview).toBe(false)
    expect(JSON.parse(localStorage.getItem('3d-animator-app-settings')).showTargetFrameRateInPreview).toBe(false)
  })
})

describe('Export panel — Combine meshes into one', () => {
  it('is off by default and passes the choice to the scene export', async () => {
    render(<ExportPanel />)
    openSection('Export 3D model')
    const box = screen.getByLabelText('Combine meshes into one')
    expect(box.checked).toBe(false)
    fireEvent.click(screen.getByText('Save as .glb'))
    await waitFor(() => expect(exportSceneModel).toHaveBeenCalledTimes(1))
    expect(exportSceneModel.mock.calls[0][3]).toEqual({ bakeLook: false, combineMeshes: false })

    fireEvent.click(box)
    fireEvent.click(screen.getByText('Save as .glb'))
    await waitFor(() => expect(exportSceneModel).toHaveBeenCalledTimes(2))
    expect(exportSceneModel.mock.calls[1][3]).toEqual({ bakeLook: false, combineMeshes: true })
  })
})

describe('Export panel — layout', () => {
  const TITLES = ['Export video', 'Export image', 'Export mocap', 'Export 3D model', 'Export to Unity']
  const heads = () => TITLES.map((t) => screen.getByRole('button', { name: new RegExp(t) }))

  it('has the five groups in priority order, with only Export video open', () => {
    render(<ExportPanel />)
    const all = heads()
    expect(all.map((h) => h.getAttribute('aria-expanded'))).toEqual(['true', 'false', 'false', 'false', 'false'])
    for (let i = 1; i < all.length; i++) {
      expect(all[i - 1].compareDocumentPosition(all[i]) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    }
    // preview + record are the first things in the open group
    expect(screen.getByRole('button', { name: '▶ Preview video' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Record video' })).toBeTruthy()
    // the others' controls are not on the page until opened
    expect(screen.queryByRole('button', { name: 'Save image (PNG)' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Export mocap file (bvh)' })).toBeNull()
    expect(screen.queryByText('Save as .glb')).toBeNull()
  })

  it('gives every group exactly one orange main action, and keeps the rest grey', () => {
    render(<ExportPanel />)
    TITLES.slice(1).forEach(openSection)
    const sections = document.querySelectorAll('.acc')
    expect(sections).toHaveLength(5)
    const main = [...sections].map((s) => [...s.querySelectorAll('button.btn:not(.secondary)')].map((b) => b.textContent))
    expect(main).toEqual([['Record video'], ['Save image (PNG)'], ['Export mocap file (bvh)'], ['Save as .glb'], ['Save Unity package']])
  })

  it('keeps each group open or closed as you left it when the panel is reopened', () => {
    const first = render(<ExportPanel />)
    openSection('Export 3D model')
    fireEvent.click(screen.getByRole('button', { name: /Export video/ })) // close the default one
    first.unmount()
    render(<ExportPanel />)
    expect(heads().map((h) => h.getAttribute('aria-expanded'))).toEqual(['false', 'false', 'false', 'true', 'false'])
  })

  it('shows a result next to the button that made it', async () => {
    render(<ExportPanel />)
    openSection('Export 3D model')
    fireEvent.click(screen.getByText('Save as .glb'))
    await waitFor(() => expect(screen.getByText('Exported.')).toBeTruthy())
    const section = screen.getByText('Exported.').closest('.acc')
    expect(section.textContent).toContain('Export 3D model')
  })
})

describe('Export panel — 3D model formats', () => {
  const format = () => screen.getByLabelText('3D model format')

  it('defaults to GLB, listing rigged formats before static ones', () => {
    render(<ExportPanel />)
    openSection('Export 3D model')
    expect(format().value).toBe('glb')
    expect([...format().querySelectorAll('option')].map((o) => o.value)).toEqual(['glb', 'gltf', 'fbx', 'obj', 'stl', 'ply'])
    expect([...format().querySelectorAll('optgroup')].map((g) => g.label)).toEqual(['Rigged, with materials', 'Static mesh (geometry only)'])
  })

  it('exports the chosen format, relabels the button and sends the right options', async () => {
    render(<ExportPanel />)
    openSection('Export 3D model')
    fireEvent.change(format(), { target: { value: 'obj' } })
    fireEvent.click(screen.getByText('Save as .obj'))
    await waitFor(() => expect(exportSceneModel).toHaveBeenCalledTimes(1))
    // static formats: current pose, no material baking
    expect(exportSceneModel.mock.calls[0]).toEqual(['obj', 'render', 'current', { bakeLook: false, combineMeshes: false }])
  })

  it('static formats offer current/rest pose only and hide the material-look option', async () => {
    render(<ExportPanel />)
    openSection('Export 3D model')
    expect([...screen.getByLabelText('Pose').querySelectorAll('option')].map((o) => o.value)).toEqual(['baked', 'current', 'rest'])
    expect(screen.queryByLabelText('Include Material look in export')).toBeTruthy()

    fireEvent.change(format(), { target: { value: 'stl' } })
    expect([...screen.getByLabelText('Pose').querySelectorAll('option')].map((o) => o.value)).toEqual(['current', 'rest'])
    expect(screen.queryByLabelText('Include Material look in export')).toBeNull()
    expect(screen.getByLabelText('Combine meshes into one')).toBeTruthy() // still applies

    fireEvent.change(screen.getByLabelText('Pose'), { target: { value: 'rest' } })
    fireEvent.click(screen.getByLabelText('Combine meshes into one'))
    fireEvent.click(screen.getByText('Save as .stl'))
    await waitFor(() => expect(exportSceneModel).toHaveBeenCalledTimes(1))
    expect(exportSceneModel.mock.calls[0]).toEqual(['stl', 'render', 'rest', { bakeLook: false, combineMeshes: true }])
  })

  it('keeps the rigged pose choice when switching formats back and forth', () => {
    render(<ExportPanel />)
    openSection('Export 3D model')
    fireEvent.change(screen.getByLabelText('Pose'), { target: { value: 'rest' } })
    fireEvent.change(format(), { target: { value: 'ply' } })
    fireEvent.change(format(), { target: { value: 'gltf' } })
    expect(screen.getByLabelText('Pose').value).toBe('rest')
    expect(screen.getByText('Save as .gltf')).toBeTruthy()
  })
})

describe('Export panel — FBX and Unity (need the desktop app and Blender)', () => {
  afterEach(() => delete window.animare)
  const chooseFbx = () => {
    openSection('Export 3D model')
    fireEvent.change(screen.getByLabelText('3D model format'), { target: { value: 'fbx' } })
  }

  it('are offered but switched off in the browser, with the reason shown', () => {
    render(<ExportPanel />)
    chooseFbx()
    openSection('Export to Unity')
    expect(screen.getByText('Save as .fbx').disabled).toBe(true)
    expect(screen.getByText('Save Unity package').disabled).toBe(true)
    expect(screen.getAllByText(/Needs the desktop app and Blender/).length).toBe(2)
  })

  it('send the chosen options in the desktop app', async () => {
    window.animare = { blender: { exportFbx: vi.fn() } }
    render(<ExportPanel />)
    chooseFbx()
    fireEvent.click(screen.getByLabelText('Include animation'))
    fireEvent.click(screen.getByText('Save as .fbx'))
    await waitFor(() => expect(screen.getByText('Wrote FBX.')).toBeTruthy())
    expect(exportFbxModel).toHaveBeenLastCalledWith('fbx', 'render', expect.objectContaining({ animation: false, poseMode: 'current' }))

    openSection('Export to Unity')
    fireEvent.change(screen.getByLabelText('Unity clips'), { target: { value: 'current' } })
    fireEvent.change(screen.getByLabelText('Unity rig'), { target: { value: 'generic' } })
    fireEvent.click(screen.getByText('Save Unity package'))
    await waitFor(() => expect(exportFbxModel).toHaveBeenCalledTimes(2))
    expect(exportFbxModel).toHaveBeenLastCalledWith('unity', 'render', expect.objectContaining({ clips: 'current', rig: 'generic' }))
  })
})

describe('Leave out hidden objects and parts', () => {
  it('is on by default, and switching it off exports the hidden things too', async () => {
    const { saveSceneModel } = await import('../three/exportActions.js')
    const { useStore } = await import('../store.js')
    exportSceneModel.mockClear()
    await saveSceneModel('glb', 'a')
    expect(exportSceneModel.mock.calls[0][3].includeHidden).toBeUndefined()
    useStore.getState().setExportSkipHidden(false)
    await saveSceneModel('glb', 'a')
    expect(exportSceneModel.mock.calls[1][3].includeHidden).toBe(true)
    useStore.getState().setExportSkipHidden(true)
  })
})

describe('Unity physics setup', () => {
  it('is off to begin with, and keeps the parts apart when it is on', async () => {
    window.animare = { blender: { exportFbx: vi.fn() } }
    try {
      render(<ExportPanel />)
      openSection('Export to Unity')
      const toggle = screen.getByLabelText('Add physics setup')
      const save = screen.getByRole('button', { name: 'Save Unity package' })
      expect(toggle.checked).toBe(false)
      fireEvent.click(save)
      await waitFor(() => expect(exportFbxModel).toHaveBeenLastCalledWith('unity', expect.anything(), expect.objectContaining({ physics: false })))
      await waitFor(() => expect(toggle.disabled).toBe(false))
      fireEvent.click(toggle)
      const combine = screen.getAllByLabelText(/Combine each/).at(-1)
      expect(combine.disabled).toBe(true)
      fireEvent.click(save)
      await waitFor(() => expect(exportFbxModel).toHaveBeenLastCalledWith('unity', expect.anything(), expect.objectContaining({ physics: true })))
    } finally {
      delete window.animare
      useStore.getState().setExportUnityPhysics(false)
    }
  })
})
