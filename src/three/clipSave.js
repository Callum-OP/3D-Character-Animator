import { useStore } from '../store.js'
import {
  clipFromTracks,
  commitKeysToClip,
  getClipEditKeys,
  getScratchOrigin,
  setScratchOrigin,
  getSavedFingerprint,
  setSavedFingerprint,
  isClipKeysAdopted,
  markClipKeysAdopted,
  stop,
} from './animation.js'
import { switchToClip } from './clipSwitch.js'
import { askAboutUnsavedWork } from './unsavedPrompt.js'

// Saving a clip, in one place.
//
//   saved clip   a clip that remembers its keys. Every edit already goes into the clip, so there is
//                nothing left to "apply" — it can be saved to a file or copied under a new name.
//   working      the editor's own keys: a new animation, or a clip that was turned into keys.
//                Save puts them into the clip they came from (when it is one of your own clips) or
//                into a new clip; Save as always makes a new clip.
//   playing      a clip being played untouched. Nothing to save yet.

const fingerprintOf = (data) => JSON.stringify([data?.tracks || {}, data?.root || []])

function hasKeys(data) {
  return Object.values(data?.tracks || {}).some((keys) => keys?.length) || (data?.root || []).length > 0
}

// A clip that remembers its keys is being edited: the changes stay in the editor (as working keys that
// know which clip they came from) until the user saves; the clip itself is not touched. Returns true
// when the clip's keys were turned into working keys.
export function startWorkingFromClip(name) {
  if (!name || !isClipKeysAdopted(name)) return false
  const stored = getClipEditKeys(name)
  stop()
  markClipKeysAdopted(null, { sameContents: true })
  setScratchOrigin(name)
  setSavedFingerprint(fingerprintOf(stored))
  useStore.getState().setPlaybackSource('edit')
  return true
}

export function describeEditing(state = useStore.getState()) {
  const { playbackSource: source, activeClipName: clip, animData, importedClipNames } = state
  const keyed = hasKeys(animData)
  if (source === 'clip' && clip) {
    if (isClipKeysAdopted(clip)) return { kind: 'saved-clip', clip, dirty: false, canSave: false }
    return { kind: 'playing', clip, dirty: false, canSave: false }
  }
  const origin = getScratchOrigin()
  const originOwned = !!origin && (importedClipNames || []).includes(origin)
  if (!keyed) return { kind: 'empty', origin: null, dirty: false, canSave: false }
  const dirty = fingerprintOf(animData) !== getSavedFingerprint()
  return { kind: 'working', origin, originOwned, dirty, canSave: dirty }
}

export function suggestedClipName(info = describeEditing()) {
  if (info.kind === 'working' && info.origin) return `${info.origin} (edited)`
  if (info.kind === 'saved-clip') return `${info.clip} (copy)`
  return 'My clip'
}

function currentKeys() {
  const { animData, animDuration } = useStore.getState()
  const times = [...Object.values(animData.tracks || {}).flat(), ...(animData.root || [])].map((k) => k.time)
  return {
    tracks: animData.tracks,
    root: animData.root,
    meshes: animData.meshes,
    morphs: animData.morphs,
    duration: Math.max(Number(animDuration) || 0, ...times),
  }
}

function showClip(name, { loop, speed } = {}) {
  const store = useStore.getState()
  if (!store.importedClipNames.includes(name)) store.addImportedClipName(name)
  store.setActiveClipName(name)
  switchToClip(name, { loop, speed })
}

// Save the working keys. Goes back into the clip they came from when that is one of your own clips;
// otherwise makes a new clip (named `name`, or a sensible default). Returns { name, mode }.
export function saveWorking({ name, loop, speed } = {}) {
  const info = describeEditing()
  if (info.kind !== 'working') return null
  const keys = currentKeys()
  const store = useStore.getState()
  if (info.originOwned && !name) {
    if (!commitKeysToClip(info.origin, keys)) return null
    setSavedFingerprint(fingerprintOf(store.animData))
    showClip(info.origin, { loop, speed })
    return { name: info.origin, mode: 'updated' }
  }
  return makeNewClip(name || suggestedClipName(info), keys, { loop, speed })
}

// Save the clip being edited (or the working keys) as a brand-new clip. The original is left alone.
export function saveAsNew(name, { loop, speed } = {}) {
  const info = describeEditing()
  if (info.kind === 'saved-clip') {
    const stored = getClipEditKeys(info.clip)
    if (!stored) return null
    return makeNewClip(name || suggestedClipName(info), { ...currentKeys(), duration: Math.max(stored.duration || 0, currentKeys().duration) }, { loop, speed })
  }
  if (info.kind !== 'working') return null
  return makeNewClip(name || suggestedClipName(info), currentKeys(), { loop, speed })
}

function makeNewClip(name, keys, opts) {
  const made = clipFromTracks(keys.tracks, keys.duration, name, keys.root, keys.meshes, keys.morphs)
  if (!made) return null
  setSavedFingerprint(fingerprintOf(useStore.getState().animData))
  showClip(made, opts)
  return { name: made, mode: 'created' }
}

// The editor's keys
// are about to be replaced (another clip picked, a new animation started). When they hold unsaved work, ask:
// Save puts them into the clip (or a new one), Don't save drops them, Cancel stays put. Resolves true to go ahead.
export function hasUnsavedClipEdits() {
  const info = describeEditing()
  return info.kind === 'working' && info.dirty
}

// Runs `go` straight away when nothing is unsaved, otherwise after the box is answered with Save / Don't save.
export function afterClipSaveGuard(verb, go) {
  if (!hasUnsavedClipEdits()) {
    go()
    return
  }
  confirmDiscardClipEdits(verb).then((ok) => {
    if (ok) go()
  })
}

export async function confirmDiscardClipEdits(verb = 'switch to another clip') {
  const info = describeEditing()
  if (info.kind !== 'working' || !info.dirty) return true
  const target = info.origin ? `“${info.origin}”` : 'your animation'
  const ok = await askAboutUnsavedWork(verb, {
    title: `Save changes to ${target}?`,
    save: async () => {
      if (!saveWorking()) throw new Error("the clip couldn't be saved")
    },
  })
  if (!ok) return false
  if (describeEditing().kind === 'working' && describeEditing().dirty) {
    // Don't save: drop the keys so they are not kept as a recovered clip.
    markClipKeysAdopted(null)
    useStore.getState().clearAnim()
    forgetEditorOrigin()
    markEditorSaved()
  }
  return true
}

// The editor no longer holds unsaved work (cleared, or a clip's keys were loaded).
export function markEditorSaved() {
  setSavedFingerprint(fingerprintOf(useStore.getState().animData))
}
export function forgetEditorOrigin() {
  setScratchOrigin(null)
}
