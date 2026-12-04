import { useStore } from '../store.js'
import {
  registerUndoHistory,
  pushUndoBatch,
  markHistoryAction,
  getHistorySequence,
  isHistoryCaptureSuspended,
} from './undoHistory.js'
import { refreshEditPlayback } from './scene.js'
import { scrubObjectAnimation } from './objects.js'
import { getEditorOwnerToken, onEditorOwnerChange } from './animation.js'

// Undo/redo for keyframes — both the character timeline (joint/root/part/
// camera/light/morph keys, cuts) and object motion keys.
//
// Every keyframe edit in the app is a store mutation that replaces `animData`
// (per character) and/or `objectAnimData` with a new object, so rather than
// threading history calls through every button, this watches the store and
// records a before/after pair whenever either changes. Each pair is one undo
// step in its own 'keyframe' history, ordered against bone/mesh/object edits by
// the shared history sequence, so Ctrl+Z walks back through everything in the
// order it happened.

const stacks = { undo: [], redo: [] }
registerUndoHistory('keyframe', () => stacks)

const COALESCE_MS = 400 // rapid edits (dragging a slider, nudging a key) merge into one step
let applying = false
let lastRecord = { batch: null, at: 0 }

export function recordDiscreteKeyframeEdit(fn) {
  lastRecord = { batch: null, at: 0 }
  try {
    return fn()
  } finally {
    lastRecord = { batch: null, at: 0 }
  }
}

// "Camera is not affected by undo/redo": camera keyframes (animData.cameras) and
// camera cuts (animData.cuts) are left out of this history. The timeline data is
// replaced wholesale on every edit, but the parts an edit didn't touch keep their
// identity, so "only the camera parts changed" is a cheap reference comparison.
const CAMERA_PARTS = ['cameras', 'cuts']
function onlyCameraPartsDiffer(a, b) {
  if (!a || !b) return false
  const keys = new Set([...Object.keys(a), ...Object.keys(b)])
  for (const key of keys) {
    if (CAMERA_PARTS.includes(key)) continue
    if (a[key] !== b[key]) return false
  }
  return true
}
// `animData` with its camera parts swapped for the ones currently live, so an
// undo/redo leaves the camera exactly as it is.
function keepCameraParts(snapAnimData, liveAnimData) {
  const next = { ...snapAnimData }
  for (const key of CAMERA_PARTS) {
    if (liveAnimData && key in liveAnimData) next[key] = liveAnimData[key]
    else delete next[key]
  }
  return next
}

function charSnap(s) {
  return { animData: s.animData, animDuration: s.animDuration }
}
function objSnap(s) {
  return { objectAnimData: s.objectAnimData, objectAnimDuration: s.objectAnimDuration }
}

export function setAnimDurationUndoable(duration) {
  const before = useStore.getState()
  if (before.animDuration === duration) return
  const owner = getEditorOwnerToken()
  before.setAnimDuration(duration)
  const after = useStore.getState()
  pushUndoBatch('keyframe', {
    entries: [],
    characterId: before.activeCharacterId,
    owner,
    char: { before: charSnap(before), after: charSnap(after) },
    obj: null,
  })
  lastRecord = { batch: null, at: 0 }
}

function record(s, prev) {
  if (applying || isHistoryCaptureSuspended()) return
  // Character data changing because the character itself changed (switched,
  // loaded, replaced, removed) is not a keyframe edit.
  const sameCharacter =
    s.activeCharacterId === prev.activeCharacterId && s.modelInfo === prev.modelInfo
  const ignoreCamera = !!s.cameraIgnoresUndo
  const charChanged =
    sameCharacter &&
    s.animData !== prev.animData &&
    !(ignoreCamera && onlyCameraPartsDiffer(prev.animData, s.animData))
  const objChanged = s.objectAnimData !== prev.objectAnimData
  if (!charChanged && !objChanged) return

  const now = Date.now()
  const top = stacks.undo[stacks.undo.length - 1]
  if (
    top &&
    top === lastRecord.batch &&
    now - lastRecord.at < COALESCE_MS &&
    top.historyOrder === getHistorySequence() &&
    top.characterId === s.activeCharacterId &&
    top.owner === getEditorOwnerToken() &&
    stacks.redo.length === 0
  ) {
    // Same gesture: keep the original "before", extend the "after".
    if (charChanged) {
      top.char = top.char ? { before: top.char.before, after: charSnap(s) } : { before: charSnap(prev), after: charSnap(s) }
    }
    if (objChanged) {
      top.obj = top.obj ? { before: top.obj.before, after: objSnap(s) } : { before: objSnap(prev), after: objSnap(s) }
    }
    lastRecord.at = now
    return
  }

  const batch = {
    entries: [],
    characterId: s.activeCharacterId,
    owner: getEditorOwnerToken(),
    char: charChanged ? { before: charSnap(prev), after: charSnap(s) } : null,
    obj: objChanged ? { before: objSnap(prev), after: objSnap(s) } : null,
  }
  pushUndoBatch('keyframe', batch)
  lastRecord = { batch, at: now }
}

let unsubscribe = null
export function startKeyframeHistory() {
  if (unsubscribe) return
  unsubscribe = useStore.subscribe(record)
}
startKeyframeHistory()

// A step recorded while the editor held another clip's keys (or its own scratch animation) would,
// if replayed now, put that other animation's keys into the clip on screen — and the clip would be
// rebuilt from them (it "turns into the previous clip"). Steps only apply to what they were made on.
function isStale(batch) {
  if (!batch.char) return false
  const s = useStore.getState()
  return batch.characterId === s.activeCharacterId && batch.owner !== getEditorOwnerToken()
}

function dropStale() {
  for (const stack of [stacks.undo, stacks.redo]) {
    for (let i = stack.length - 1; i >= 0; i--) {
      if (isStale(stack[i])) stack.splice(i, 1)[0].discard?.()
    }
  }
  lastRecord = { batch: null, at: 0 }
}
onEditorOwnerChange(dropStale)

function applyBatch(batch, which) {
  const s = useStore.getState()
  const patch = {}
  let touchedActiveChar = false
  if (batch.char) {
    const snap = batch.char[which]
    const ignoreCamera = !!s.cameraIgnoresUndo
    if (batch.characterId === s.activeCharacterId) {
      patch.animData = ignoreCamera ? keepCameraParts(snap.animData, s.animData) : snap.animData
      patch.animDuration = snap.animDuration
      touchedActiveChar = true
    } else if (s.characters[batch.characterId]) {
      // That character isn't the one on screen any more; its saved timeline
      // lives in the per-character registry.
      const live = s.characters[batch.characterId]
      patch.characters = {
        ...s.characters,
        [batch.characterId]: {
          ...live,
          animData: ignoreCamera ? keepCameraParts(snap.animData, live.animData) : snap.animData,
          animDuration: snap.animDuration,
        },
      }
    }
  }
  if (batch.obj) {
    const snap = batch.obj[which]
    patch.objectAnimData = snap.objectAnimData
    patch.objectAnimDuration = snap.objectAnimDuration
  }
  applying = true
  try {
    useStore.setState(patch)
  } finally {
    applying = false
  }
  if (touchedActiveChar) refreshEditPlayback()
  if (batch.obj && !useStore.getState().objectAnimPlaying) {
    scrubObjectAnimation(useStore.getState().objectAnimTime)
  }
  lastRecord = { batch: null, at: 0 }
}

export function undo() {
  dropStale()
  const batch = stacks.undo.pop()
  if (!batch) return
  applyBatch(batch, 'before')
  markHistoryAction(batch)
  stacks.redo.push(batch)
}

export function redo() {
  dropStale()
  const batch = stacks.redo.pop()
  if (!batch) return
  applyBatch(batch, 'after')
  markHistoryAction(batch)
  stacks.undo.push(batch)
}
