import { useStore } from '../store.js'
import {
  copyObjectById,
  pasteCopiedObject,
  hasCopiedObjectData,
  copyCharacterById,
  pasteCopiedCharacter,
  hasCopiedCharacterData,
  setMeshVisibleByUuid,
  setMeshesVisibleByUuids,
  setObjectVisibleById,
} from './scene.js'
import { applyPose, getPose, resetPose } from './posing.js'
import { getMeshDelta, setMeshDelta } from './meshedit.js'
import { copySceneItem, hasSceneClipboard, pasteSceneItem } from './sceneClipboard.js'
import { setLightVisible } from './lights.js'

let meshClipboard = null
let objectClipboardType = 'object'

// Whether text on the page is highlighted: Ctrl+C is then meant for that text (an error message, say), not for the
// pose or object, which would otherwise be copied in its place.
export function hasSelectedText() {
  const sel = typeof window === 'undefined' ? null : window.getSelection?.()
  return !!sel && !sel.isCollapsed && sel.toString().trim() !== ''
}

export function copyCurrentEdit(state = useStore.getState()) {
  if (state.mode === 'object' && state.selectedCameraId != null) {
    return copySceneItem('camera', state.selectedCameraId)
  }
  if (state.mode === 'object' && state.selectedLightId != null) {
    return copySceneItem('light', state.selectedLightId)
  }
  if (state.mode === 'bone' && state.modelInfo) {
    state.setPoseClipboard(getPose())
    return 'pose'
  }
  if (state.mode === 'object' && state.selectedObjectId != null) {
    const selected = state.sceneObjects.find((entry) => entry.id === state.selectedObjectId)
    if (selected?.isCharacter) {
      const copied = copyCharacterById(state.selectedObjectId)
      if (!copied) return null
      objectClipboardType = 'character'
      useStore.getState().setSceneClipboardType(null)
      return 'character'
    }
    const copied = copyObjectById(state.selectedObjectId)
    if (!copied) return null
    objectClipboardType = 'object'
    useStore.getState().setSceneClipboardType(null)
    return 'object'
  }
  if (state.mode === 'mesh' && state.selectedMeshUuid) {
    meshClipboard = getMeshDelta(state.selectedMeshUuid)
    return meshClipboard ? 'mesh' : null
  }
  return null
}

export function pasteCurrentEdit(state = useStore.getState()) {
  if (state.mode === 'bone' && state.poseClipboard) {
    return { type: 'pose', result: applyPose(state.poseClipboard) }
  }
  if (state.mode === 'object') {
    if (hasSceneClipboard()) return pasteSceneItem()
    if (objectClipboardType === 'character' && hasCopiedCharacterData()) {
      const result = pasteCopiedCharacter()
      return result ? { type: 'character', result } : null
    }
    const result = pasteCopiedObject()
    return result ? { type: 'object', result } : null
  }
  if (state.mode === 'mesh' && state.selectedMeshUuid && meshClipboard) {
    setMeshDelta(state.selectedMeshUuid, meshClipboard)
    return { type: 'mesh' }
  }
  return null
}

export function cutCurrentEdit(state = useStore.getState()) {
  if (state.mode !== 'bone' || !state.modelInfo) return null
  state.setPoseClipboard(getPose())
  resetPose()
  return 'pose'
}

export function toggleCurrentVisibility(state = useStore.getState()) {
  if (state.mode === 'mesh' && state.selectedMeshUuid) {
    const hidden = state.meshOverrides[state.selectedMeshUuid]?.visible === false
    // With several parts selected, H flips them all to the primary part's
    // opposite state (so a mixed selection ends up uniform), as one undo step.
    const group = state.selectedMeshUuids || []
    if (group.length > 1) setMeshesVisibleByUuids(group, hidden)
    else setMeshVisibleByUuid(state.selectedMeshUuid, hidden)
    return { type: 'mesh', visible: hidden }
  }
  if (state.mode === 'object' && state.selectedObjectId != null) {
    const object = state.sceneObjects.find((entry) => entry.id === state.selectedObjectId)
    if (!object) return null
    const visible = object.visible === false
    setObjectVisibleById(object.id, visible)
    return { type: 'object', visible }
  }
  if (state.mode === 'object' && state.selectedLightId != null) {
    const light = state.sceneLights.find((entry) => entry.id === state.selectedLightId)
    if (!light) return null
    const visible = light.visible === false
    setLightVisible(state.selectedLightId, visible)
    return { type: 'light', visible }
  }
  return null
}

export function canCopyCurrentEdit(state = useStore.getState()) {
  if (state.mode === 'bone') return !!state.modelInfo
  if (state.mode === 'object') {
    if (state.selectedCameraId != null) return true
    if (state.selectedLightId != null) return true
    const selected = state.sceneObjects.find((entry) => entry.id === state.selectedObjectId)
    return !!selected
  }
  if (state.mode === 'mesh') return !!state.selectedMeshUuid
  return false
}

export function canPasteCurrentEdit(state = useStore.getState()) {
  if (state.mode === 'bone') return !!state.poseClipboard
  if (state.mode === 'object') {
    if (hasSceneClipboard()) return true
    return objectClipboardType === 'character'
      ? hasCopiedCharacterData()
      : hasObjectClipboard()
  }
  if (state.mode === 'mesh') return !!meshClipboard
  return false
}

function hasObjectClipboard() {
  return hasCopiedObjectData()
}