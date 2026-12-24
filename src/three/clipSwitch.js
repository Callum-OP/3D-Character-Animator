import { hasEditorKeys, editorKeyTimes, editorKeysFingerprint } from './editorKeys.js'
import { confirmDialog } from '../dialogs.js'
import { useStore } from '../store.js'
import { runWithoutHistoryCapture } from './undoHistory.js'
import {
  stop,
  selectClip,
  selectEdit,
  getClipEditKeys,
  getClipInPlacePreference,
  markClipKeysAdopted,
  isClipKeysAdopted,
  rebakeClipFromKeys,
  stashEditorKeys,
  describeClipBoneMismatch,
} from './animation.js'

// Choosing which clip the active character plays. The Animate panel and the title bar's
// Animation menu both go through here, so picking a clip does exactly the same thing from either.

// Keep the editor's current keyframes as a clip (and list it) before they get replaced. Returns the clip's name,
// or null when the editor held nothing.
export function keepEditorKeys(label) {
  const st = useStore.getState
  const name = stashEditorKeys(st().animData, st().animDuration, label)
  if (name && !st().importedClipNames.includes(name)) st().addImportedClipName(name)
  return name
}

// A clip made with "Save as clip" remembers the keyframes it was built from. Selecting it loads
// those keys back into the editor so edits rebuild the clip rather than only touching a live
// overlay. Returns true when the editor now mirrors the clip's keys. Never throws away unsaved
// keyframes: they are kept as a clip of their own when they are replaced.
export function adoptClipKeys(name) {
  const st = useStore.getState
  const keys = name ? getClipEditKeys(name) : null
  if (!keys) {
    markClipKeysAdopted(null)
    return false
  }
  const cur = st().animData
  // With "carry keys across clips" on, the shape keys in the editor are meant to stay on whatever plays next.
  const carry = !!st().carryKeysAcrossClips
  const own = (data) => (carry ? { ...data, morphs: null } : data)
  const hasCurrent = Object.keys(cur.tracks || {}).length > 0 || hasEditorKeys(own(cur))
  // The editor already holds this clip's keys as its working copy, so anything keyed there since is newer than what
  // the clip remembers. Fold it into the clip; loading the remembered keys would silently undo that work.
  if (isClipKeysAdopted(name) && hasCurrent) {
    if (editorKeysFingerprint(own(cur)) !== editorKeysFingerprint(own(keys))) {
      const times = editorKeyTimes(own(cur))
      rebakeClipFromKeys(name, {
        tracks: cur.tracks,
        root: cur.root,
        ...(carry ? {} : { morphs: cur.morphs || {} }),
        duration: Math.max(keys.duration || 0, ...times),
      })
    }
    return true
  }
  const identical = editorKeysFingerprint(own(cur)) === editorKeysFingerprint(own(keys))
  if (!identical) {
    // No question to answer: whatever the editor held is kept as its own clip first, so nothing is lost,
    // and the clip you picked is always the one you are editing.
    if (hasCurrent) keepEditorKeys('Editor keys')
    runWithoutHistoryCapture(() => {
      st().setAnimData({ ...cur, tracks: keys.tracks, root: keys.root, ...(carry ? {} : { morphs: keys.morphs || {} }) })
    })
  }
  // Identical keys: the editor's contents did not change, so the undo history stays valid.
  markClipKeysAdopted(name, { sameContents: identical })
  return true
}

// Make `name` the clip on screen, paused on its first frame. Returns the bone-mismatch warning
// for the clip (or null) so the caller can show it. `loop` / `speed` default to the store's.
export function switchToClip(name, { loop, speed } = {}) {
  const st = useStore.getState
  const rememberedInPlace = getClipInPlacePreference(name)
  if (rememberedInPlace != null) st().setRemoveClipMovement(rememberedInPlace)
  const opts = { loop: loop ?? st().loop, speed: speed ?? st().speed }
  st().setActiveClipName(name)
  stop()
  st().setPlaybackSource('clip')
  adoptClipKeys(name)
  const duration = selectClip(name, { ...opts, inPlace: st().removeClipMovement }, st().animData)
  st().setDuration(duration)
  st().setCurrentTime(0)
  st().setPlayback('paused')
  return describeClipBoneMismatch(name)
}

// Back to the character's own editable keyframe animation (no saved clip selected).
export function switchToEditAnimation({ loop, speed } = {}) {
  const st = useStore.getState
  stop()
  markClipKeysAdopted(null)
  st().setActiveClipName(null)
  st().setPlaybackSource('edit')
  st().setInsertTime(0)
  st().setCurrentTime(0)
  const duration = selectEdit(st().animData, st().animDuration, { loop: loop ?? st().loop, speed: speed ?? st().speed })
  st().setDuration(duration)
  st().setPlayback('paused')
}
