import { useStore } from '../store.js'
import { clearProjectScene, loadModelFile } from './scene.js'
import { getProjectLoadGeneration, isProjectDirty, markProjectClean } from './projectDirty.js'

export const DEFAULT_CHARACTER_URL = `${import.meta.env.BASE_URL}models/Base_rigged.glb`

let startupProjectDecision = null
let resolveStartupProjectDecision = null

export function beginStartupProjectCheck() {
  if (startupProjectDecision) return
  startupProjectDecision = new Promise((resolve) => {
    resolveStartupProjectDecision = resolve
  })
}

export function finishStartupProjectCheck(projectWasOpened) {
  if (!resolveStartupProjectDecision) return
  resolveStartupProjectDecision(projectWasOpened)
  resolveStartupProjectDecision = null
  startupProjectDecision = null
}

export async function waitForStartupProjectCheck() {
  return startupProjectDecision ? startupProjectDecision : false
}

export async function loadDefaultCharacter() {
  const store = useStore.getState()
  const loadGeneration = getProjectLoadGeneration()
  store.setLoading(true)
  try {
    const response = await fetch(DEFAULT_CHARACTER_URL)
    if (!response.ok) {
      throw new Error(`The bundled character could not be downloaded (${response.status} ${response.statusText || 'request failed'}).`)
    }
    const file = new File([await response.arrayBuffer()], 'Base_rigged.glb', {
      type: 'model/gltf-binary',
    })
    if (getProjectLoadGeneration() !== loadGeneration) {
      store.setLoading(false)
      return null
    }
    // The app adding its own starting character is not a change to save. Anything the person did before it
    // arrived still is, so this is read again at the last moment, just before the character goes in.
    let untouched = !isProjectDirty()
    const character = await loadModelFile(file, {
      addNew: false,
      shouldAbort: () => {
        untouched = !isProjectDirty()
        return getProjectLoadGeneration() !== loadGeneration
      },
    })
    if (character && untouched) markProjectClean()
    return character
  } catch (error) {
    const detail = error?.message || String(error)
    store.setLoadError(`Could not load the built-in default character: ${detail} You can still use the app and load another model from a file.`)
    throw error
  }
}

export async function ensureDefaultCharacterForFreshSession({ projectWasOpened = false } = {}) {
  if (projectWasOpened) return null
  const store = useStore.getState()
  if (!store.startWithSampleBaseModel) return null
  if (store.characterOrder.length || store.modelInfo) return null
  return loadDefaultCharacter()
}

export async function startNewProject() {
  clearProjectScene()
  useStore.getState().setCurrentProject(null)
  if (!useStore.getState().startWithSampleBaseModel) return null
  return loadDefaultCharacter()
}
