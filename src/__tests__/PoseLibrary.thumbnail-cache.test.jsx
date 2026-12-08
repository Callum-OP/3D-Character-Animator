import 'fake-indexeddb/auto'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import * as THREE from 'three'

const mocks = vi.hoisted(() => ({
  get: vi.fn(async (key) => key === 'preset:animation/action/slide.bvh' ? new Blob(['old']) : null),
  put: vi.fn(async () => {}),
  render: vi.fn(async () => new Blob(['new'])),
}))

vi.mock('three', async (importOriginal) => ({
  ...await importOriginal(),
  WebGLRenderer: class {
    constructor() { this.domElement = document.createElement('canvas') }
    setPixelRatio() {}
    setClearColor() {}
    setSize() {}
    render() {}
    dispose() {}
    forceContextLoss() {}
  },
}))
vi.mock('three/examples/jsm/loaders/GLTFLoader.js', () => ({
  GLTFLoader: class {
    register() { return this } // loadModel.js registers the specular-glossiness extension on load
    load(_url, onLoad) { queueMicrotask(() => onLoad({ scene: new THREE.Group() })) }
  },
}))
vi.mock('../three/poseLibraryPresets.js', () => ({
  listPresets: (kind) => kind === 'animation' ? [{
    id: 'preset:animation/action/slide.bvh', source: 'preset', kind: 'animation',
    name: 'Slide', category: 'Action', url: '/assets/slide-newhash.bvh',
  }] : [],
  presetThumb: async () => ({ segs: [] }),
  loadPresetText: vi.fn(),
  loadPresetPoseText: vi.fn(),
}))
vi.mock('../three/poseLibraryStore.js', async (importOriginal) => ({
  ...await importOriginal(),
  getRenderedThumb: mocks.get,
  putRenderedThumb: mocks.put,
}))
vi.mock('../three/clipMovement.js', () => ({ setClipMovementRemoved: vi.fn() }))
vi.mock('../three/poseLibraryActions.js', () => ({
  applyBodyEntry: vi.fn(),
  applyHandEntry: vi.fn(),
  applyAnimationEntry: vi.fn(),
  beginManualRetarget: vi.fn(),
  canRetargetManually: vi.fn(),
  saveCurrentBodyPose: vi.fn(),
  saveCurrentHandPose: vi.fn(),
  saveClipToLibrary: vi.fn(),
  backfillAnimationThumb: vi.fn(async (entry) => entry),
  BASIC_HANDS: [],
}))
vi.mock('../three/renderedPoseThumb.js', () => ({ renderedPoseThumb: mocks.render }))

const PoseLibrary = (await import('../panels/PoseLibrary.jsx')).default
const { useStore } = await import('../store.js')

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

describe('preset rendered thumbnails', () => {
  it('does not reuse a cached image for an older version of a preset', async () => {
    vi.stubGlobal('URL', { createObjectURL: () => 'blob:new', revokeObjectURL: () => {} })
    vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
    vi.stubGlobal('requestAnimationFrame', () => 1)
    vi.stubGlobal('cancelAnimationFrame', () => {})
    useStore.setState({ poseLibraryTab: 'animation', modelInfo: { name: 'x' }, qualityPreset: 'standard' })
    render(<PoseLibrary />)
    await screen.findByTitle('Apply “Slide”')
    await waitFor(() => expect(mocks.render).toHaveBeenCalled())
    expect(mocks.get).toHaveBeenCalledWith('preset:animation/action/slide.bvh:/assets/slide-newhash.bvh')
    expect(mocks.put).toHaveBeenCalledWith(
      'preset:animation/action/slide.bvh:/assets/slide-newhash.bvh', expect.any(Blob),
    )
  })
})
