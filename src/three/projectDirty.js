import { useStore } from '../store.js'
import { getEditSequence, getHistoryEpoch } from './undoHistory.js'
import { askAboutUnsavedWork } from './unsavedPrompt.js'

const WATCHED = [
  'sceneObjects', 'sceneLights', 'sceneCameras', 'characterOrder',
  'objectAnimData', 'objectAttachmentData', 'objectAnimDuration',
  'materialMode', 'toonSteps', 'lowPolyDetail', 'paintStrength', 'paintSize', 'colorGrading', 'materialLook', 'ambientOcclusionStrength', 'backlightColor', 'backlightFalloff',
  'lightLinks', 'skinGlow', 'rimLightColor', 'rimSideOnly', 'rimSoftEnabled', 'rimSoftIntensity', 'rimSoftWidth',
  'rimHardEnabled', 'rimHardIntensity', 'rimHardWidth', 'rimFollowLight', 'rimFollowLightId',
  'lightIntensity', 'lightAzimuth', 'lightElevation', 'defaultLightingEnabled', 'envLightingEnabled', 'envLightingIntensity',
  'outlineEnabled', 'outlineWidth', 'outlineColor', 'outlineOpacity', 'softenEnabled', 'softenAmount',
  'showGrid', 'showGround', 'limbLimits', 'lockHipMovement', 'hipMovementMode', 'solidBackground', 'backgroundColor', 'shadows', 'night',
  'performanceMode', 'performanceBackgroundObjects', 'performanceLowPoly', 'performanceResolution', 'performanceEffects',
  'autoDecimate', 'animFps', 'animDuration', 'boneViewMode', 'stopAtFirstClipEnd', 'mainCameraFollows', 'audioTrack',
]

// Kept per character: the store holds the active character's copy, so picking another character swaps all of these at
// once. That is not an edit (adding or removing a character shows up in characterOrder).
const WATCHED_PER_CHARACTER = [
  'animData', 'meshOverrides', 'importedClipNames', 'dangleEnabled', 'dangleChains', 'partRigBodyFollow', 'limbsFollowBody',
  'ikEnabled', 'ikPins', 'flattenerEnabled', 'flatteners',
]

let dirty = false
let revision = 0
let savedSequence = getEditSequence()
let settleTimer = null

const anyChanged = (keys, state, previous) => keys.some((key) => state[key] !== previous[key])

useStore.subscribe((state, previous) => {
  const sameCharacter = state.activeCharacterId === previous.activeCharacterId
  if (anyChanged(WATCHED, state, previous) || (sameCharacter && anyChanged(WATCHED_PER_CHARACTER, state, previous))) {
    markProjectChanged()
  }
})

// For edits that neither the store nor the undo history sees.
export function markProjectChanged() {
  dirty = true
  revision++
}

export function projectSaveRevision() {
  clearTimeout(settleTimer)
  return { revision, sequence: getEditSequence(), epoch: getHistoryEpoch() }
}

export function markProjectCleanIfUnchanged(saved) {
  if (revision === saved.revision && getEditSequence() === saved.sequence && getHistoryEpoch() === saved.epoch) {
    markProjectClean()
  }
}

export function markProjectSaveFailed() {
  clearTimeout(settleTimer)
  markProjectChanged()
}

export function markProjectClean() {
  dirty = false
  savedSequence = getEditSequence()
}

export function markProjectCleanAfterLoad(settleMs = 600) {
  markProjectClean()
  clearTimeout(settleTimer)
  settleTimer = setTimeout(markProjectClean, settleMs)
}

// Changes whenever anything that counts as an edit changes (not the camera view). Used by crash recovery to
// tell whether there is something new to snapshot.
export function projectChangeStamp() {
  return `${revision}:${getEditSequence()}:${getHistoryEpoch()}`
}

// A recovered session is unsaved work: keep it marked as such, even past the settle that follows a load.
export function markProjectRecovered() {
  clearTimeout(settleTimer)
  markProjectChanged()
}

// A project is being rebuilt (open / recover): its half-built state must not be snapshotted.
let loading = 0
let loadGeneration = 0
export function beginProjectLoad() {
  loading++
  loadGeneration++
  let ended = false
  return () => {
    if (!ended) loading--
    ended = true
  }
}
export function isProjectLoading() {
  return loading > 0
}

export function getProjectLoadGeneration() {
  return loadGeneration
}

export function isProjectDirty() {
  return dirty || getEditSequence() !== savedSequence
}

export async function confirmDiscardUnsaved(verb = 'continue') {
  if (!isProjectDirty()) return true
  return askAboutUnsavedWork(verb)
}