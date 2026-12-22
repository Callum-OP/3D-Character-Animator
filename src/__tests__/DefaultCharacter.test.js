import { beforeEach, describe, expect, it, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { useStore } from '../store.js'

const sceneMocks = vi.hoisted(() => ({
  clearProjectScene: vi.fn(),
  loadModelFile: vi.fn(),
}))

vi.mock('../three/scene.js', () => sceneMocks)

import {
  ensureDefaultCharacterForFreshSession,
  loadDefaultCharacter,
  startNewProject,
} from '../three/defaultCharacter.js'
import { beginProjectLoad, isProjectDirty, markProjectClean } from '../three/projectDirty.js'

function resetStore() {
  useStore.getState().clearAllCharacters()
  useStore.setState({
    sceneObjects: [],
    currentProject: null,
    loading: false,
    loadError: null,
    startWithSampleBaseModel: true,
  })
}

function seedCharacter(id = 'existing') {
  useStore.getState().addCharacter(id, {
    name: 'Existing character',
    clipNames: [],
    bones: [{ name: 'Hips' }],
  })
}

beforeEach(() => {
  resetStore()
  vi.clearAllMocks()
  sceneMocks.clearProjectScene.mockImplementation(() => {
    useStore.getState().clearAllCharacters()
    useStore.setState({ sceneObjects: [], currentProject: null })
  })
  sceneMocks.loadModelFile.mockImplementation(async (file) => {
    const parsed = {
      file,
      info: { name: 'Base_rigged', format: 'GLB', meshCount: 1, boneCount: 1, clipNames: [] },
    }
    useStore.getState().addCharacter('default-character', parsed.info)
    return parsed
  })
  vi.stubGlobal('fetch', vi.fn(async () => ({
    ok: true,
    status: 200,
    statusText: 'OK',
    arrayBuffer: async () => new Uint8Array([1, 2, 3]).buffer,
  })))
})

describe('built-in default character', () => {
  it('uses the requested RGB 145/145/148 base color in the bundled model', () => {
    const glb = readFileSync('public/models/Base_rigged.glb')
    const jsonLength = glb.readUInt32LE(12)
    const json = JSON.parse(glb.toString('utf8', 20, 20 + jsonLength))
    const factor = json.materials[0].pbrMetallicRoughness.baseColorFactor
    const linear = (channel) => Math.pow((channel / 255 + 0.055) / 1.055, 2.4)

    expect(factor.slice(0, 3)).toEqual([linear(145), linear(145), linear(148)])
  })

  it('starts a fresh app session with a separate default-character instance', async () => {
    await ensureDefaultCharacterForFreshSession()

    const state = useStore.getState()
    expect(sceneMocks.loadModelFile).toHaveBeenCalledOnce()
    expect(sceneMocks.loadModelFile.mock.calls[0][0]).toBeInstanceOf(File)
    expect(sceneMocks.loadModelFile.mock.calls[0][0].name).toBe('Base_rigged.glb')
    expect(sceneMocks.loadModelFile.mock.calls[0][1]).toMatchObject({ addNew: false })
    expect(state.characterOrder).toEqual(['default-character'])
    expect(state.modelInfo.name).toBe('Base_rigged')
  })

  it('starts a new project with the default character', async () => {
    seedCharacter()
    useStore.setState({ currentProject: { name: 'Old.3dcp', handle: {} } })

    await startNewProject()

    expect(sceneMocks.clearProjectScene).toHaveBeenCalledOnce()
    expect(useStore.getState().currentProject).toBeNull()
    expect(useStore.getState().characterOrder).toEqual(['default-character'])
  })

  it('does not add the default character when the app preference is disabled', async () => {
    useStore.setState({ startWithSampleBaseModel: false })

    await ensureDefaultCharacterForFreshSession()
    await startNewProject()

    expect(fetch).not.toHaveBeenCalled()
    expect(sceneMocks.loadModelFile).not.toHaveBeenCalled()
    expect(useStore.getState().characterOrder).toEqual([])
  })

  it('does not add a character when opening a project that already has characters', async () => {
    seedCharacter()

    await ensureDefaultCharacterForFreshSession({ projectWasOpened: true })

    expect(fetch).not.toHaveBeenCalled()
    expect(sceneMocks.loadModelFile).not.toHaveBeenCalled()
    expect(useStore.getState().characterOrder).toEqual(['existing'])
  })

  it('keeps an opened project with no characters empty', async () => {
    await ensureDefaultCharacterForFreshSession({ projectWasOpened: true })

    expect(fetch).not.toHaveBeenCalled()
    expect(useStore.getState().characterOrder).toEqual([])
  })

  it('does not add the default character if a project starts opening while it loads', async () => {
    let resolveFetch
    fetch.mockImplementationOnce(() => new Promise((resolve) => {
      resolveFetch = resolve
    }))

    const loadingDefault = loadDefaultCharacter()
    const endProjectLoad = beginProjectLoad()
    resolveFetch({
      ok: true,
      status: 200,
      statusText: 'OK',
      arrayBuffer: async () => new Uint8Array([1, 2, 3]).buffer,
    })

    await expect(loadingDefault).resolves.toBeNull()
    endProjectLoad()
    expect(sceneMocks.loadModelFile).not.toHaveBeenCalled()
    expect(useStore.getState().characterOrder).toEqual([])
  })

  it('does not count its own starting character as unsaved work, but does count edits made to it', async () => {
    markProjectClean()
    await ensureDefaultCharacterForFreshSession()
    expect(useStore.getState().characterOrder).toEqual(['default-character'])
    expect(isProjectDirty()).toBe(false)

    useStore.getState().addKeyframe('Hips', 0, [0, 0, 0, 1])
    expect(isProjectDirty()).toBe(true)

    // clearProjectScene marks the new project clean before the character is loaded into it
    sceneMocks.clearProjectScene.mockImplementation(() => {
      useStore.getState().clearAllCharacters()
      markProjectClean()
    })
    await startNewProject()
    expect(isProjectDirty()).toBe(false)
  })

  it('keeps work done while the default character was still loading marked as unsaved', async () => {
    markProjectClean()
    const load = sceneMocks.loadModelFile.getMockImplementation()
    sceneMocks.loadModelFile.mockImplementationOnce(async (file, options) => {
      useStore.setState({ showGrid: !useStore.getState().showGrid })
      options.shouldAbort()
      return load(file)
    })
    await loadDefaultCharacter()
    expect(isProjectDirty()).toBe(true)
  })

  it('allows the default character to be deleted', async () => {
    await loadDefaultCharacter()

    useStore.getState().removeCharacter('default-character')

    expect(useStore.getState().characterOrder).toEqual([])
    expect(useStore.getState().sceneObjects).toEqual([])
    expect(useStore.getState().modelInfo).toBeNull()
  })

  it('shows a clear error and remains usable when the bundled model fails to load', async () => {
    fetch.mockRejectedValueOnce(new Error('network unavailable'))

    await expect(loadDefaultCharacter()).rejects.toThrow('network unavailable')

    const state = useStore.getState()
    expect(state.loading).toBe(false)
    expect(state.loadError).toContain('Could not load the built-in default character')
    expect(state.loadError).toContain('still use the app')
    expect(state.characterOrder).toEqual([])
  })
})
