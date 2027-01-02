import * as THREE from 'three'
import { makeClipNamesUnique, uniqueClipName } from './clipNames.js'
import { hasEditorKeys, editorKeyTimes, editorKeysFingerprint } from './editorKeys.js'
import { blendTracks, mirrorRootContinuation } from './clipTrackEdits.js'
import { mirrorBodyBones } from './mirrorBodyRegion.js'
import { findHip } from './followCharacter.js'
import { layOutKeys, layerTakes, partBones, sequenceTakes } from './mixClips.js'
import { groundCharacter } from './clipGround.js'
import { clipSectionRanges, easeAt, expandEasedKeys, retimeKeys, retimeTracks } from './speedCurves.js'
import { holdDirections, settleHeldKeys } from './poseHold.js'
import { parseBVH, retargetParsed, buildSlotMapping, buildNameMatch, mergeNames } from './bvh.js'
import { captureLibraryRig, libraryMapping, libraryPoseClip, libraryRigsMatch, retargetLibraryClip } from './libraryRetarget.js'
import {
  sampleMeshTracks,
  getMeshPlaybackSnapshot,
  applyMeshPlaybackSnapshot,
  getMeshNameByIndex,
  findMeshIndexByName,
} from './meshedit.js'
import {
  sampleCameraTracks,
  getCamerasPlaybackSnapshot,
  applyCamerasPlaybackSnapshot,
} from './cameras.js'
import {
  sampleLightTracks,
  getLightsPlaybackSnapshot,
  applyLightsPlaybackSnapshot,
} from './lights.js'

// ---------------------------------------------------------------------------
// Animation
//
// One AnimationMixer per model (rooted at model.root) plays either a baked glTF
// clip OR an in-app clip built from keyframe tracks. Both are bone-name-keyed, so
// the same mixer handles them and in-app data stays portable.
//
// Playback drives the bones, so it is mutually exclusive with interactive posing:
// starting playback suspends the gizmo (via refs), stopping restores the rest
// pose and resumes it. Rendering uses the scene's continuous loop while playing;
// scrubbing applies a single frame on demand.
//
// This module owns no scene refs directly — scene.js wires them in via
// initAnimation() to avoid an import cycle.
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// Multi-character playback
//
// Each loaded character gets its OWN entry (mixer, current action/clip, edit-
// source tracks, rest snapshots, …) in `perChar`, keyed by character id. Only
// ONE character is "active" at a time for EDITING purposes (scrubbing,
// selecting a clip, importing BVH, baking, …) — that's `activeId`, and it's
// what AnimationPanel.jsx's controls operate on. But playback is NOT limited
// to the active character: updateAnimation() advances every loaded
// character's mixer each frame, so several characters can each play their own
// clip at once. The `a` object below is a thin Proxy so the ~700 lines of
// existing clip/BVH/baking logic further down (which all read/write `a.xxx`)
// don't need touching — they transparently see "whichever character is
// currently active", exactly as before.
// ---------------------------------------------------------------------------
function newEntry(model) {
  return {
    model,
    mixer: null,
    bakedClips: model.clips || [],
    importedClips: [],
    pendingBVH: null,
    restQuats: null,
    restPos: null,
    action: null,
    clip: null,
    sourceClip: null,
    inPlace: false,
    limbsFollowBody: false, // the plain parent-relative blend between keys instead of poseHold.js
    editClip: null,
    editRoot: null,
    editMeshes: null,
    editCameras: null,
    editLights: null,
    editCuts: null,
    editMorphs: null,
    rootRest: null,
    stopRest: null, // the home placement Stop put the character back on (see stop / activate)
    stopShown: null, // what Stop left the root at, to tell whether the person has moved it since
    meshRest: null,
    morphRest: null,
    camerasRest: null,
    lightsRest: null,
    viewRest: null,
    hasViewRest: false,
    lastCut: undefined,
  }
}

const perChar = new Map() // id -> entry (same shape the old singleton `a` had)
let activeId = null // which character AnimationPanel.jsx is currently editing
let globalRefs = null // shared across all characters — renderer/store callbacks don't change per-character
const inPlaceClipCache = new WeakMap()
// Normal Play in the Animate panel only follows camera cuts/keys when the
// user opts in (see store.followCameraCuts) — otherwise a work-in-progress
// clip wouldn't keep yanking the view around while posing. Recording/
// previewing a shot in Export always wants the cuts, though, so it forces
// them on for the duration of that playback regardless of the toggle.
let forceCameraCuts = false
export function setForceCameraCuts(on) {
  forceCameraCuts = !!on
}

const a = new Proxy(
  {},
  {
    get(_, prop) {
      if (prop === 'refs') return globalRefs
      const entry = perChar.get(activeId)
      return entry ? entry[prop] : undefined
    },
    set(_, prop, value) {
      if (prop === 'refs') {
        globalRefs = value
        return true
      }
      const entry = perChar.get(activeId)
      if (entry) entry[prop] = value
      return true
    },
  },
)

const _qa = new THREE.Quaternion()
const _qb = new THREE.Quaternion()

export function initAnimation(refs) {
  globalRefs = refs
}

// Bind a freshly loaded model to `id`: new entry, new mixer, capture baked
// clips + rest pose. Becomes the active (edited) character.
export function setAnimationModel(model, id) {
  disposeEntry(id) // in case this id already had one (e.g. reloading in place)
  const entry = newEntry(model)
  entry.mixer = new THREE.AnimationMixer(model.root)
  entry.pendingLoops = 0
  entry.mixer.addEventListener('loop', (event) => {
    entry.pendingLoops += Math.abs(event.loopDelta)
  })
  entry.restQuats = new Map()
  entry.restPos = new Map()
  // The rest a character was LOADED in is remembered on the model itself, and scene.js carries it over to copies.
  // Reading the bones' live transforms every time would make a copy of a posed or playing character record that
  // pose as its "rest", so everything measured against rest (library retargeting, hand poses, stopping playback)
  // would be wrong for the copy only.
  const remembered = model.__animRest || (model.__animRest = { quats: new Map(), pos: new Map() })
  for (const b of model.bones || []) {
    if (!remembered.quats.has(b)) {
      remembered.quats.set(b, b.quaternion.clone())
      remembered.pos.set(b, b.position.clone()) // retargeted clips animate the hip's position
    }
    entry.restQuats.set(b, remembered.quats.get(b).clone())
    entry.restPos.set(b, remembered.pos.get(b).clone())
  }
  // A LoopOnce clip reaching its end fires 'finished' → report a soft pause.
  entry.mixer.addEventListener('finished', () => onFinished(id))
  perChar.set(id, entry)
  activeId = id
}

// Switch which ALREADY-loaded character AnimationPanel.jsx edits/scrubs.
// Does not touch that character's (or anyone else's) mixer/action — whatever
// is playing keeps playing exactly as it was.
export function setActiveAnimationCharacter(id) {
  activeId = id
}

// Take one character's animation entry OUT of the live set without disposing
// it (mixer, clips — incl. imported mocap — and edit state stay intact), so a
// deleted character can be restored by Undo. Returns the entry (or null).
export function detachAnimationEntry(id) {
  const entry = perChar.get(id)
  if (!entry) return null
  if (entry.action) entry.action.paused = true // nothing advances it while detached, but be explicit
  perChar.delete(id)
  if (activeId === id) activeId = null
  return entry
}

export function reattachAnimationEntry(id, entry) {
  if (!entry) return
  perChar.set(id, entry)
  activeId = id
}

// Free an entry that was detached and can no longer be restored.
export function disposeDetachedAnimationEntry(entry) {
  if (!entry || !entry.mixer) return
  entry.mixer.stopAllAction()
  entry.mixer.uncacheRoot(entry.mixer.getRoot())
}

function disposeEntry(id) {
  const entry = perChar.get(id)
  if (!entry) return
  if (entry.mixer) {
    entry.mixer.stopAllAction()
    entry.mixer.uncacheRoot(entry.mixer.getRoot())
  }
  perChar.delete(id)
  if (activeId === id) activeId = null
}

function anyPlaying() {
  for (const entry of perChar.values()) {
    if (entry.action && !entry.action.paused) return true
  }
  return false
}

// Dispose one character's animation state (called when that character is
// removed/replaced). Defaults to the active character so existing call sites
// that pass no id keep working.
export function clearAnimationModel(id = activeId) {
  disposeEntry(id)
}

// Whether ANY loaded character (active or backgrounded) currently has a
// playing action — lets scene.js know it's safe to stop the render loop.
export function isAnyPlaying() {
  return anyPlaying()
}

// Advance every loaded character's mixer (called from the scene's continuous
// loop) so several characters can each play their own clip simultaneously.
// Mesh-part tracks, camera tracks/cuts, and the UI time readout are scoped to
// whichever character is ACTIVE — those depend on other modules' own
// active-character-only state (meshedit's part gizmo, the shared viewport
// camera), so only one character's clip can drive them at a time.
export function updateAnimation(delta) {
  const uiActiveId = activeId
  // The shared scene cameras / lights can only follow one character's keys at a time. That is the active
  // character's when it has any; otherwise it falls to the first playing character that does, so keys saved on a
  // character that isn't selected (e.g. a project reopened with another character active) still play.
  const cameraDriverId = overlayDriver(uiActiveId, (entry) => entry.editCameras || entry.editCuts)
  const lightDriverId = overlayDriver(uiActiveId, (entry) => entry.editLights)
  for (const [id, entry] of perChar) {
    if (!entry.mixer) continue
    activeId = id // let the helpers below (which read through the `a` proxy) see this entry
    if (entry.action && !(entry.clip?.duration > 0)) entry.action.paused = true
    entry.mixer.update(delta)
    if (entry.action) {
      const t = entry.action.time
      sampleRoot(t) // per-model root motion — safe for every character
      if (entry.editMorphs) sampleMorphTracks(entry.editMorphs, t) // per-model morphs — safe for every character
      if (id === cameraDriverId) {
        if (entry.editCameras) sampleCameraTracks(entry.editCameras, t)
        sampleCuts(t)
      }
      if (id === lightDriverId && entry.editLights) sampleLightTracks(entry.editLights, t)
      if (id === uiActiveId) {
        if (entry.editMeshes) sampleMeshTracks(entry.editMeshes, t)
        globalRefs.onTime(t)
      }
    }
    while (entry.pendingLoops > 0) {
      entry.pendingLoops--
      globalRefs.onLoop?.(id)
    }
  }
  activeId = uiActiveId
}

function overlayDriver(uiActiveId, hasTracks) {
  const active = perChar.get(uiActiveId)
  if (active?.action && hasTracks(active)) return uiActiveId
  for (const [id, entry] of perChar) {
    if (entry.action && !entry.action.paused && hasTracks(entry)) return id
  }
  return uiActiveId
}

// Run after IK and simulated mesh updates, immediately before rendering.
export function groundAnimationCharacters() {
  for (const entry of perChar.values()) {
    if (entry.action && entry.sourceClip?.groundY != null) groundCharacter(entry.model, entry.sourceClip.groundY)
  }
}

// --- Source selection --------------------------------------------------------

// Load a clip by name (baked or imported mocap) as the active action, paused at
// t=0. Returns its duration (0 if not found).
// `animData` is optional — pass it (as scene.js's playAllCharacters and this
// panel's playback buttons do) to keep this character's root-motion
// keyframes, driven parts/morphs, and camera cuts/keys live ON TOP OF a
// baked/generated clip (ragdoll bake, BVH import, …) driving its joints.
// Callers that don't pass it (rare — a couple of internal previews) fall
// back to the clip alone, in-place, with no overlay tracks.
export function selectClip(name, opts = {}, animData = null) {
  const clip = findClip(name)
  if (!clip) return 0
  const playbackClip = opts.inPlace ? getInPlaceClip(clip) : clip
  setupOverlayTracks(withClipOverlay(overlayForClip(animData, name), clip))
  activate(playbackClip, opts, clip)
  return playbackClip.duration
}

function getInPlaceClip(clip) {
  const cached = inPlaceClipCache.get(clip)
  if (cached) return cached
  const res = sampleClipRange(clip, 30, 0, clip.duration, false, { captureHip: true })
  if (!res) return clip
  if (res.hip) {
    restitchHip(res, { anchor: null, endYaw: 0 }, { inPlace: true, matchGround: false }, true)
  }
  const inPlace = res.hip
    ? buildEditClip(res.tracks, res.duration, {})
    : clip.clone()
  if (!res.hip) inPlace.tracks = inPlace.tracks.filter((track) => track.name !== '.position')
  inPlace.name = clip.name
  inPlaceClipCache.set(clip, inPlace)
  return inPlace
}

// --- Mocap (BVH) -------------------------------------------------------------

// Step 1: parse a BVH and build the auto slot mapping for the mapping editor.
// Returns { name, sourceBones, targetBones, slots } — nothing is applied yet.
export async function beginBVHImport(file) {
  if (!a.model) throw new Error('Load a model first.')
  const parsed = await parseBVH(file)
  const targetBoneObjs = a.model.bones || []
  const targetBones = targetBoneObjs.map((b) => b.name)
  // Full name-match (fingers, spine chains, …) kept alongside the parsed BVH;
  // the slot mapping is layered on top of it at retarget time.
  parsed.autoNames = buildNameMatch(targetBones, parsed.bones)
  a.pendingBVH = parsed
  return {
    name: parsed.name,
    sourceBones: parsed.bones,
    targetBones,
    slots: buildSlotMapping(targetBones, parsed.bones, targetBoneObjs, parsed.skeleton.bones),
  }
}

// A retargeted mocap clip keeps the hip at the character's standing height on frame 0, whatever the pose is. A
// clip that opens crouched, or with a leg lifted, or just on different proportions, then starts with the feet
// floating above (or sunk below) the ground the character stands on. Shift the hip height track so the lowest foot
// on frame 0 sits where the character's lowest foot sits at rest: feet, not hips, so a crouch or a jump keeps its
// real height. Returns the shift applied in world units (0 when nothing needed doing).
function matchClipStartToGround(clip) {
  if (!a.model || !clip?.tracks?.length) return 0
  const bones = a.model.bones || []
  const feet = bones.filter((b) => /foot|ankle|toe|heel/i.test(b.name))
  if (!feet.length) return 0 // no foot bones to measure: leave the clip as it is rather than guess
  const hipBone = findMovingRootBone(clip, bones)
  const hipTrack = hipBone && clip.tracks.find((t) => {
    if (!/\.position$/.test(t.name)) return false
    const node = THREE.PropertyBinding.parseTrackName(t.name).nodeName
    return node === hipBone.name || node === hipBone.uuid
  })
  if (!hipTrack || !hipBone.parent) return 0

  const lowestFoot = () => {
    a.model.root.updateWorldMatrix(true, true)
    let low = Infinity
    for (const f of feet) low = Math.min(low, f.matrixWorld.elements[13])
    return low
  }
  restoreRest()
  const restGround = lowestFoot()
  const parentInv = new THREE.Matrix4().copy(hipBone.parent.matrixWorld).invert()

  const mixer = new THREE.AnimationMixer(a.model.root)
  const action = mixer.clipAction(clip)
  action.play()
  mixer.setTime(0)
  const startGround = lowestFoot()
  mixer.stopAllAction()
  mixer.uncacheClip(clip)
  restoreRest()

  const dy = restGround - startGround
  if (!Number.isFinite(dy) || Math.abs(dy) < 1e-5) return 0
  // The hip track lives in its parent's space (which can be scaled or rotated), so carry the world-space lift over.
  const local = new THREE.Vector3(0, dy, 0).applyMatrix3(new THREE.Matrix3().setFromMatrix4(parentInv))
  const v = hipTrack.values
  for (let i = 0; i + 2 < v.length; i += 3) {
    v[i] += local.x
    v[i + 1] += local.y
    v[i + 2] += local.z
  }
  return dy
}

// Step 2: retarget the pending BVH using the (possibly hand-edited) slot mapping
// and add the resulting clip to the playable list. Returns { name, matched, total }.
export async function applyBVHRetarget(slots, options) {
  if (!a.pendingBVH) throw new Error('No BVH is being imported.')
  const { names, hip } = mergeNames(a.pendingBVH.autoNames, slots)
  restoreRest() // the retarget measures the rig's rest pose — make sure it's in it
  const { clip, matched, total } = await retargetParsed(a.pendingBVH, a.model, names, hip, undefined, options)
  if (options?.matchGround !== false) matchClipStartToGround(clip)
  const name = addGeneratedClip(clip)
  a.pendingBVH = null
  a.refs.requestRender() // the retarget touched the rig; redraw the reset pose
  return { name, matched, total }
}

// Work out ONE pose from the first frame of a BVH, as it would look on the active character, without adding a clip
// or changing the pose on screen. Uses the same automatic bone mapping as File > Import Animation. Resolves with
// { boneName: [x, y, z, w] } for the bones the BVH actually drives (everything else is left out, so hair, cloth and
// other bones the mocap doesn't know about are never reset).
export async function poseFromBVHText(text, name = 'pose', options = {}) {
  if (!a.model) throw new Error('Load a model first.')
  const parsed = await parseBVH({ name: `${name}.bvh`, text: async () => text })
  const targetBoneObjs = a.model.bones || []
  const targetBones = targetBoneObjs.map((b) => b.name)
  parsed.autoNames = buildNameMatch(targetBones, parsed.bones)
  const slots = options.slots || buildSlotMapping(targetBones, parsed.bones, targetBoneObjs, parsed.skeleton.bones)
  const { names, hip } = mergeNames(parsed.autoNames, slots)

  // The retarget measures the rig at rest; put every bone back exactly as it was afterwards.
  const keepQuat = new Map(targetBoneObjs.map((b) => [b, b.quaternion.clone()]))
  const keepPos = new Map(targetBoneObjs.map((b) => [b, b.position.clone()]))
  const out = {}
  try {
    restoreRest()
    // feet stay flat on the floor on any rig: only the foot's turn is matched, not its pitch (rigs rest their feet at different pitches)
    const { clip } = await retargetParsed(parsed, a.model, names, hip, undefined, { preserveFootRest: true })
    const driven = new Set()
    for (const tr of clip.tracks) {
      const m = /^(.+)\.quaternion$/.exec(tr.name)
      if (m) driven.add(m[1])
    }
    const mixer = new THREE.AnimationMixer(a.model.root)
    const action = mixer.clipAction(clip)
    action.setLoop(THREE.LoopOnce, 1)
    action.clampWhenFinished = true
    action.play()
    mixer.setTime(0)
    for (const b of targetBoneObjs) {
      if (!driven.has(b.name)) continue
      const q = b.quaternion
      out[b.name] = [q.x, q.y, q.z, q.w]
    }
    mixer.stopAllAction()
    mixer.uncacheClip(clip)
  } finally {
    for (const [b, q] of keepQuat) b.quaternion.copy(q)
    for (const [b, p] of keepPos) b.position.copy(p)
    a.model.root.updateMatrixWorld(true)
    a.refs.requestRender()
  }
  return out
}

export function cancelBVHImport() {
  a.pendingBVH = null
}

// Register a programmatically built clip (e.g. a baked ragdoll fall) so it
// plays like the imported ones. The name is made unique so repeated runs
// don't collide. Returns the final name (null if no model is loaded).
export function addGeneratedClip(clip) {
  if (!a.model) return null
  const name = uniqueClipName(clip.name, new Set([...a.bakedClips, ...a.importedClips].map((c) => c.name)))
  clip.name = name
  a.importedClips.push(clip)
  return name
}

// --- Speed curve over a whole clip ---------------------------------------------
//
// A copy of the clip whose tracks are re-timed by `sections` (see speedCurves.js). The untimed originals are kept on
// it, so the curve can be changed or taken off again at any time; everything else (playback, exports, trimming, the
// library) just sees an ordinary clip.
export function addSpeedCopy(name) {
  const clip = findClip(name)
  if (!clip || !a.model) return null
  const copy = copyClipPresentationTracks(clip, clip.clone())
  copy.name = `${name} (speed)`
  copy.speedEdit = {
    source: name,
    sections: [{ time: 0, ease: null }],
    base: clip.clone(),
    meshTracks: cloneKeys(clip.charMeshTracks),
    morphTracks: cloneKeys(clip.charMorphTracks),
  }
  return addGeneratedClip(copy)
}

// { source, sections } of a clip made by addSpeedCopy, or null.
export function getClipSpeed(name) {
  const speed = a.model && findClip(name)?.speedEdit
  return speed ? { source: speed.source, sections: speed.sections } : null
}

// Re-time a speed copy in place. The caller stops it first and re-arms it afterwards if it is on screen.
export function setClipSpeed(characterId, name, sections) {
  const clip = perChar.get(characterId)?.importedClips.find((c) => c.name === name)
  if (!clip?.speedEdit) return false
  const { base, meshTracks, morphTracks } = clip.speedEdit
  const ranges = clipSectionRanges(sections, clip.duration)
  const eachList = (lists, fn) => lists && Object.fromEntries(Object.entries(lists).map(([key, keys]) => [key, fn(keys)]))
  clip.tracks = retimeTracks(base.tracks, ranges)
  clip.charMeshTracks = eachList(meshTracks, (keys) => retimeKeys(keys, ranges))
  clip.charMorphTracks = eachList(morphTracks, (byName) => eachList(byName, (keys) => retimeKeys(keys, ranges)))
  clip.speedEdit = { ...clip.speedEdit, sections }
  inPlaceClipCache.delete(clip)
  // The mixer keeps the old curves for a clip it has already played, so drop it (it is armed afresh on the next play).
  const entry = perChar.get(characterId)
  if (entry.sourceClip === clip) Object.assign(entry, { action: null, clip: null, sourceClip: null })
  entry.mixer?.uncacheClip(clip)
  return true
}

// Make a separate clip so the original can still be used without grounding.
export function groundClip(name, groundY) {
  const clip = findClip(name)
  if (!clip || !a.model) throw new Error('Select a clip and load a character first.')
  if (!Number.isFinite(groundY)) throw new Error('The ground level is invalid.')
  const root = a.model.root
  const saved = root.position.clone()
  try {
    if (!groundCharacter(a.model, groundY)) {
      throw new Error('The character has no visible mesh vertices to ground.')
    }
  } finally {
    root.position.copy(saved)
    root.updateMatrixWorld(true)
  }
  const grounded = clip.clone()
  grounded.name = `${name} (grounded)`
  grounded.charMeshTracks = cloneKeys(clip.charMeshTracks)
  grounded.charMorphTracks = cloneKeys(clip.charMorphTracks)
  grounded.editKeys = cloneKeys(clip.editKeys)
  grounded.rootFromKeys = clip.rootFromKeys
  grounded.heldBones = clip.heldBones
  grounded.groundY = groundY
  grounded.savedInPlace = clip.savedInPlace
  return addGeneratedClip(grounded)
}

// Rename an imported/generated clip (combined, trimmed, imported, ragdoll,
// etc). Clips baked into the model file itself can't be renamed — returns
// null in that case. Returns the final, deduped name on success.
export function renameClip(name, newName) {
  const clip = a.importedClips.find((c) => c.name === name)
  if (!clip) return null
  const base = (newName || '').trim() || 'Clip'
  if (base === name) return name
  const final = uniqueClipName(base, new Set([...a.bakedClips, ...a.importedClips].map((c) => c.name)))
  clip.name = final
  // Which clip the editor's keys belong to is tracked by name, so follow the rename.
  if (a.adoptedClip === name) a.adoptedClip = final
  return final
}

// Delete an imported/generated clip from the active character (combined,
// trimmed, imported, ragdoll, …). Clips baked into the model file itself can't
// be deleted — they come straight back from the file on load — so this returns
// false for them (and for unknown names). If the clip is the one currently
// loaded in the mixer it is stopped first so nothing keeps playing a clip that
// is no longer in the list.
export function removeClip(name) {
  const i = a.importedClips.findIndex((c) => c.name === name)
  if (i === -1) return false
  const clip = a.importedClips[i]
  if (a.sourceClip === clip) stop()
  if (a.adoptedClip === name) markClipKeysAdopted(null)
  a.importedClips.splice(i, 1)
  inPlaceClipCache.delete(clip)
  return true
}

// Wrap a clip's standard three.js JSON together with its (optional) baked
// mesh-transform/shape-key data (see clipFromTracks) into one plain object
// for downloading, stashing in the clip library, or a project save. Kept as
// a thin wrapper — `{ clip: <three.js AnimationClip JSON>, meshTracks,
// morphTracks }` — rather than mutating the three.js JSON shape itself,
// since AnimationClip.toJSON()/parse() are fixed-format and don't round-trip
// arbitrary extra fields.
function wrapClipJSON(clip) {
  return {
    clip: clip.toJSON(),
    meshTracks: clip.charMeshTracks || null,
    morphTracks: clip.charMorphTracks || null,
    editKeys: clip.editKeys || null, // the keyframes this clip was made from — see clipFromTracks
    heldBones: clip.heldBones || null, // joints whose curves were built by poseHold.js — see refreshHeldPoses
    groundY: clip.groundY ?? null,
    inPlace: clip.savedInPlace ?? null,
    speedEdit: clip.speedEdit ? { ...clip.speedEdit, base: clip.speedEdit.base.toJSON() } : null, // see addSpeedCopy
  }
}

// Accepts either the wrapped format above, or a bare three.js clip JSON
// (older saved clips/projects, from before mesh/morph data was carried
// alongside clips) — parses either into a live AnimationClip with its extra
// data (if any) attached.
function unwrapClipJSON(json) {
  const isWrapped = json && typeof json === 'object' && json.clip
  const clipJSON = isWrapped ? json.clip : json
  const clip = THREE.AnimationClip.parse(clipJSON)
  clip.charMeshTracks = isWrapped ? json.meshTracks || null : null
  clip.charMorphTracks = isWrapped ? json.morphTracks || null : null
  clip.editKeys = isWrapped ? json.editKeys || null : null
  clip.heldBones = isWrapped && Array.isArray(json.heldBones) ? json.heldBones : []
  if (isWrapped && Number.isFinite(json.groundY)) clip.groundY = json.groundY
  if (isWrapped && typeof json.inPlace === 'boolean') clip.savedInPlace = json.inPlace
  if (isWrapped && json.speedEdit?.base) clip.speedEdit = { ...json.speedEdit, base: THREE.AnimationClip.parse(json.speedEdit.base) }
  // The baked position track is a copy of the remembered position keys, and
  // is only kept in step with them (see rebakeClipRoot) when this is set.
  if (clip.editKeys?.root?.length) clip.rootFromKeys = true
  return clip
}

// Serialize a clip (baked or imported) to a plain JSON object, for downloading
// or stashing in the persistent clip library. Returns null if not found.
//
// Locked / pinned limbs (ikpins.js) only exist at runtime, on top of the animation. Exports have to bake them in, or
// a saved clip or BVH would come out with the feet sliding again. ikpins registers itself here (via scene.js) so this
// module needs no import of it: apply(model) solves every world-fixed pin on the model's CURRENT pose; bones(model)
// names the bones those pins move; any(model) says whether there is anything to bake.
let pinBaker = null
export function setPinBaker(baker) {
  pinBaker = baker
}

// Writes every track of `clip` at a time onto the model, every time. (An AnimationMixer only writes a value that
// changed since its last frame, so a bone the clip holds still would keep the pins' result from the frame before
// and the pins would then be solved again on top of it.)
function clipWriter(clip, root) {
  const parts = clip.tracks.map((track) => ({ binding: THREE.PropertyBinding.create(root, track.name), at: track.createInterpolant() }))
  return (t) => {
    for (const p of parts) p.binding.setValue(p.at.evaluate(t), 0)
  }
}

// A copy of `clip` whose rotation tracks for the pinned limbs are re-sampled with the pins applied, so the locks
// travel with the saved clip. Everything else in the clip (other bones, root motion, mesh/shape-key data) is
// untouched. Returns null when there is nothing to bake.
//
// The pins hold a bone at a spot in the world, so the limb they bend depends on where the body stands. Each frame is
// therefore solved with the character placed the way this clip plays on screen: from its home placement (not
// wherever the frame on screen left it), moved by the clip's own root tracks and, when it is the clip on screen,
// its position keys and "remove built-in movement".
function bakePinsIntoClip(clip, fps) {
  if (!pinBaker || !a.model || !pinBaker.any(a.model)) return null
  const names = pinBaker.bones(a.model)
  const bones = a.model.bones.filter((b) => names.has(b.name))
  if (!bones.length || !(clip.duration > 0)) return null
  const frames = Math.max(2, Math.round(clip.duration * fps) + 1)
  const root = a.model.root
  const onScreen = a.sourceClip === clip
  const played = onScreen && a.inPlace ? getInPlaceClip(clip) : clip
  const rootKeys = onScreen && a.editRoot && a.editRoot.length ? a.editRoot : null
  const savedPos = root.position.clone()
  const savedQuat = root.quaternion.clone()
  const home = getHomePlacement() || { pos: savedPos.toArray(), quat: savedQuat.toArray() }
  const savedBones = a.model.bones.map((b) => [b, b.position.clone(), b.quaternion.clone(), b.scale.clone()])
  const write = clipWriter(played, root)
  const times = []
  const values = new Map(bones.map((b) => [b, []]))
  for (let f = 0; f < frames; f++) {
    const t = (f / (frames - 1)) * clip.duration
    restoreRest()
    root.position.fromArray(home.pos)
    root.quaternion.fromArray(home.quat)
    write(t)
    if (rootKeys && (t >= rootKeys[0].time || !a.rootRest)) applyRootAt(rootKeys, t, root) // as sampleRoot does
    root.updateWorldMatrix(true, true)
    pinBaker.apply(a.model, t)
    times.push(t)
    for (const b of bones) {
      const arr = values.get(b)
      const n = arr.length
      let { x, y, z, w } = b.quaternion
      if (n >= 4 && x * arr[n - 4] + y * arr[n - 3] + z * arr[n - 2] + w * arr[n - 1] < 0) { x = -x; y = -y; z = -z; w = -w }
      arr.push(x, y, z, w)
    }
  }
  // Put back exactly what was on screen (the live mixer will not rewrite values it thinks it already set).
  for (const [b, p, q, s] of savedBones) {
    b.position.copy(p)
    b.quaternion.copy(q)
    b.scale.copy(s)
  }
  root.position.copy(savedPos)
  root.quaternion.copy(savedQuat)
  root.updateWorldMatrix(true, true)
  a.refs.requestRender()

  const baked = clip.clone()
  baked.tracks = baked.tracks.filter((tr) => !(tr.name.endsWith('.quaternion') && names.has(trackNodeName(tr.name))))
  for (const b of bones) baked.tracks.push(new THREE.QuaternionKeyframeTrack(`${b.name}.quaternion`, times, values.get(b)))
  baked.name = clip.name
  baked.charMeshTracks = clip.charMeshTracks
  baked.charMorphTracks = clip.charMorphTracks
  baked.editKeys = clip.editKeys
  baked.heldBones = (clip.heldBones || []).filter((name) => !names.has(name)) // those are the locks' own curves now
  baked.rootFromKeys = clip.rootFromKeys
  baked.groundY = clip.groundY
  baked.savedInPlace = clip.savedInPlace
  return baked
}

// opts.fps: sample rate used when locks have to be baked in (default 30).
export function exportClipJSON(name, { fps = 30 } = {}) {
  const clip = findClip(name)
  if (!clip) return null
  return wrapClipJSON(bakePinsIntoClip(clip, fps) || clip)
}

// Inspect the load-time rest rig without disturbing the current pose or playback.
function withLibraryRest(fn) {
  if (!a.model) throw new Error('Load a model first.')
  const model = a.model
  const saved = (model.bones || []).map((bone) => ({
    bone, position: bone.position.clone(), quaternion: bone.quaternion.clone(),
  }))
  try {
    restoreRest()
    model.root.updateWorldMatrix(true, true)
    return fn(model)
  } finally {
    for (const item of saved) {
      item.bone.position.copy(item.position)
      item.bone.quaternion.copy(item.quaternion)
    }
    model.root.updateWorldMatrix(true, true)
    a.refs?.requestRender()
  }
}

export function getLibraryRig() {
  return withLibraryRest(captureLibraryRig)
}

// The starting point for the retarget editor on a saved library entry: its source bones, this character's bones and
// the automatic matching, as { name, sourceBones, targetBones, slots }.
export function beginLibraryMapping(rig, name) {
  if (!rig) throw new Error('This older library entry has no source rig, so there is nothing to map. Save it again from its original character.')
  return withLibraryRest((model) => libraryMapping(rig, model, name))
}

// The same for a preset BVH file's text. Nothing is kept: the text is parsed again when the mapping is applied.
export async function beginBVHTextMapping(text, name = 'pose') {
  if (!a.model) throw new Error('Load a model first.')
  const parsed = await parseBVH({ name: `${name}.bvh`, text: async () => text })
  const targetBoneObjs = a.model.bones || []
  const targetBones = targetBoneObjs.map((b) => b.name)
  return {
    name: parsed.name || name,
    sourceBones: parsed.bones,
    targetBones,
    slots: buildSlotMapping(targetBones, parsed.bones, targetBoneObjs, parsed.skeleton.bones),
  }
}

function libraryTrackTarget(track) {
  const binding = THREE.PropertyBinding.parseTrackName(track.name)
  return binding.objectName === 'bones' ? binding.objectIndex : binding.nodeName
}

// `options.slots` is a hand-edited bone mapping from the retarget editor: it always retargets, even onto a rig that
// matches the one the clip was saved from.
export function prepareLibraryClip(json, rig, options = {}) {
  return withLibraryRest((model) => {
    if (options.slots) {
      if (!rig) throw new Error('This older library clip has no source rig, so there is nothing to map. Save it again from its original character.')
      return { clip: retargetLibraryClip(json, rig, model, options.slots), retargeted: true }
    }
    const targetRig = captureLibraryRig(model)
    const original = unwrapClipJSON(json)
    delete original.speedEdit // its untimed tracks are not matched to this rig; the timed ones below are
    if (rig && !libraryRigsMatch(rig, targetRig)) {
      return { clip: retargetLibraryClip(json, rig, model), retargeted: true }
    }
    if (rig) {
      const ids = new Map(rig.nodes.map((node, i) => [node.uuid, targetRig.nodes[i].uuid]))
      for (const track of original.tracks) {
        const id = libraryTrackTarget(track)
        if (ids.has(id)) track.name = track.name.replace(id, ids.get(id))
      }
    } else {
      const missing = original.tracks.map(libraryTrackTarget).filter((name) =>
        name && !model.root.getObjectByName(name) && !model.root.getObjectByProperty('uuid', name))
      if (missing.length) {
        throw new Error('This older library clip has no source rig and cannot be retargeted. Save it again from its original character.')
      }
    }
    return { clip: original, retargeted: false }
  })
}

export function retargetLibraryPose(bones, rig, options = {}) {
  return retargetLibraryBodyPose(bones, null, rig, options).bones
}

// A saved body pose and its hip move (`positionOffsets`, by bone name, relative to rest) on this character. The hip move
// is scaled to this character's hip height and turned to the way it faces, like a retargeted clip's hip travel.
// Resolves with { bones, positionOffsets }; positionOffsets is null when none were given, and holds only the mapped hip.
export function retargetLibraryBodyPose(bones, positionOffsets, rig, options = {}) {
  return withLibraryRest((model) => {
    if (!options.slots && libraryRigsMatch(rig, captureLibraryRig(model))) {
      return { bones: { ...bones }, positionOffsets: positionOffsets ? { ...positionOffsets } : null }
    }
    const clip = retargetLibraryClip(libraryPoseClip(bones, positionOffsets, rig), rig, model, options.slots || null)
    const result = {}
    const offsets = positionOffsets ? {} : null
    for (const track of clip.tracks) {
      const match = /^(.+)\.(quaternion|position)$/.exec(track.name)
      if (!match) continue
      const bone = model.bones.find((item) => item.name === match[1] || item.uuid === match[1])
      if (!bone) continue
      if (match[2] === 'quaternion') result[bone.name] = Array.from(track.values.slice(0, 4))
      else if (offsets) {
        // withLibraryRest has the character at rest, so the bone's own position is its rest position
        const offset = new THREE.Vector3().fromArray(track.values, 0).sub(bone.position).toArray()
        if (offset.some((value) => Math.abs(value) > 1e-6)) offsets[bone.name] = offset
      }
    }
    return { bones: result, positionOffsets: offsets }
  })
}

// Every IMPORTED/GENERATED clip (BVH imports, ragdoll bakes, combined/trimmed
// clips, …) for character `id`, serialized to plain JSON. Baked-in clips
// aren't included — they're re-extracted from the model file itself on load.
// Used by scene.js's getProjectData so this work survives a project save.
export function getImportedClipsData(id) {
  const entry = perChar.get(id)
  if (!entry || !entry.importedClips.length) return []
  return entry.importedClips.map((c) => wrapClipJSON(c))
}

// Restore previously-exported imported clips onto character `id` (call after
// setAnimationModel has created its entry, i.e. after the model has loaded).
export function restoreImportedClips(id, clipsJSON) {
  const entry = perChar.get(id)
  if (!entry || !clipsJSON || !clipsJSON.length) return []
  const restored = []
  for (const json of clipsJSON) {
    try {
      const clip = unwrapClipJSON(json)
      restored.push({ originalName: clip.name, clip })
    } catch (error) {
      console.warn('Could not restore an imported animation clip:', error)
    }
  }
  makeClipNamesUnique(restored.map((item) => item.clip), [...entry.bakedClips, ...entry.importedClips])
  entry.importedClips.push(...restored.map((item) => item.clip))
  for (const { clip } of restored) refreshHeldPoses(entry, clip)
  return restored.map(({ originalName, clip }) => ({ originalName, name: clip.name }))
}

// Parse a previously-exported clip and register it as playable, same as any
// other imported clip. Returns the final (deduped) name, or null with no model.
export function importClipJSON(json) {
  if (!a.model) return null
  const clip = unwrapClipJSON(json)
  refreshHeldPoses(perChar.get(activeId), clip)
  return addGeneratedClip(clip)
}

// --- Limbs aim at their next key (poseHold.js) --------------------------------

const NOTHING_HELD = { tracks: {}, spans: {} }

function heldPoses(entry, tracks, root) {
  if (!entry?.model?.bones || entry.limbsFollowBody || !tracks) return NOTHING_HELD
  return holdDirections(tracks, root, entry.model.bones, entry.model.root, (bone) => entry.restQuats?.get(bone) || bone.quaternion)
}

// The active character's keys with what a key at `time` would otherwise disturb written out first (see
// settleHeldKeys), plus the keys as they play. `onlyBones` are the bones about to be keyed (null = all of them).
export function settleKeysAt(tracks, root, time, onlyBones = null) {
  const held = heldPoses(perChar.get(activeId), tracks, root)
  const only = onlyBones && new Set(onlyBones)
  const byName = new Map((a.model?.bones || []).map((bone) => [bone.name, bone]))
  const affected = (name) => {
    if (!only) return true
    for (let bone = byName.get(name); bone; bone = bone.parent) if (only.has(bone.name)) return true
    return false
  }
  return settleHeldKeys(tracks, held, time, affected)
}

function quatTrackFromKeys(name, keys) {
  return new THREE.QuaternionKeyframeTrack(name + '.quaternion', keys.map((k) => k.time), keys.flatMap((k) => k.quat))
}

// Rebuild the joint curves of a clip that remembers its keys, for the character's current setting. Clips saved before
// poseHold.js existed hold the plain curves. A curve that is neither those nor ours (locked limbs baked in for an
// export) is left alone.
function refreshHeldPoses(entry, clip) {
  if (!clip.editKeys?.tracks || clip.speedEdit) return false
  const keys = clip.editKeys.tracks
  const held = heldPoses(entry, keys, clip.editKeys.root)
  const before = new Set(clip.heldBones || [])
  const now = []
  let changed = false
  clip.tracks = clip.tracks.map((track) => {
    if (!track.name.endsWith('.quaternion')) return track
    const name = track.name.slice(0, -'.quaternion'.length)
    const heldKeys = held.tracks[name]
    if (!keys[name]?.length || (!heldKeys && !before.has(name))) return track
    const plain = quatTrackFromKeys(name, expandEasedKeys([...keys[name]].sort((x, y) => x.time - y.time)))
    if (!before.has(name)) {
      const same = track.values.length === plain.values.length && track.values.every((v, i) => Math.abs(v - plain.values[i]) < 1e-5)
      if (!same) return track
    }
    changed = true
    if (!heldKeys) return plain
    now.push(name)
    return quatTrackFromKeys(name, heldKeys)
  })
  clip.heldBones = now
  return changed
}

// Choose how a character's limbs move between keys: aimed at the next key (off), or carried along by the body (on).
// Every clip that remembers its keys is rebuilt. Stop or re-arm playback around this: the mixer keeps old curves.
export function setLimbsFollowBody(id, on) {
  const entry = perChar.get(id)
  if (!entry || entry.limbsFollowBody === !!on) return
  entry.limbsFollowBody = !!on
  for (const clip of entry.importedClips) {
    if (!refreshHeldPoses(entry, clip)) continue
    inPlaceClipCache.delete(clip)
    entry.mixer?.uncacheClip(clip)
  }
}

// ---------------------------------------------------------------------------
// Clip/model bone compatibility
//
// A clip's tracks are bone-name-keyed (see the note at the top of this
// file), which is exactly what makes clips portable across models sharing
// the SAME rig — but silently wrong on a model with a DIFFERENT one: three.js's
// PropertyBinding just skips any track whose target node isn't found, so an
// incompatible clip "plays" without error and the character simply doesn't
// move (or only partially moves, if a few bone names happen to coincide).
// There's no automatic retargeting for arbitrary clips (only BVH mocap
// import has that, via bvh.js's slot mapping) — so the best we can do here
// is catch the mismatch and say so, rather than let it fail silently.
// ---------------------------------------------------------------------------

const TRACK_PROPERTY_RE = /\.(quaternion|position|scale|morphTargetInfluences\[\d+\])$/

// Pull the bone/node name a track targets, or '' for an unqualified root
// track (".position"/".quaternion" with no node — see buildEditClip above),
// or null if the property suffix isn't one we recognise.
function trackNodeName(trackName) {
  const m = trackName.match(TRACK_PROPERTY_RE)
  if (!m) return null
  let node = trackName.slice(0, trackName.length - m[0].length)
  const slash = node.lastIndexOf('/')
  if (slash >= 0) node = node.slice(slash + 1)
  return node
}

// Compare a clip's bone tracks against the currently loaded model's actual
// bones. Returns null if there's no such clip or no model loaded to check
// against; otherwise { matched, total, missing, compatible }, where
// total/matched count only bone-targeting tracks (root-motion and morph
// tracks are excluded — they don't depend on the rig) and `missing` is the
// de-duplicated list of bone names the clip needs that this model lacks.
export function getClipBoneCompatibility(name) {
  const clip = findClip(name)
  if (!clip || !a.model) return null
  const boneNames = new Set((a.model.bones || []).flatMap((b) => [b.name, b.uuid]))
  const meshUUIDs = new Set((a.model.meshes || []).map((m) => m.uuid))
  let total = 0
  let matched = 0
  const missing = []
  const seenMissing = new Set()
  for (const track of clip.tracks) {
    const node = trackNodeName(track.name)
    if (node === null || node === '' || meshUUIDs.has(node)) continue // root motion / morph track — not bone-specific
    total++
    if (boneNames.has(node)) {
      matched++
    } else if (!seenMissing.has(node)) {
      seenMissing.add(node)
      missing.push(node)
    }
  }
  return { matched, total, missing, compatible: total === 0 || matched === total }
}

// Human-readable warning for the UI, or null if the clip checks out fine (or
// has nothing bone-specific to check). This never blocks anything — the
// clip still gets imported/selected — it just surfaces the otherwise-silent
// partial failure instead of leaving the user wondering why the character
// isn't moving right.
export function describeClipBoneMismatch(name) {
  const info = getClipBoneCompatibility(name)
  if (!info || info.compatible) return null
  const pct = info.total ? Math.round((info.matched / info.total) * 100) : 0
  const shown = info.missing.slice(0, 3).join(', ')
  const more = info.missing.length > 3 ? `, +${info.missing.length - 3} more` : ''
  return (
    `"${name}" doesn't match this model's skeleton — only ${info.matched} of ${info.total} ` +
    `bone tracks matched (${pct}%). It was likely made for a different rig and won't retarget ` +
    `automatically, so the missing bones (${shown}${more}) will just stay in their rest pose.`
  )
}

// Concatenate several clips end-to-end into one new playable clip (e.g. "walk"
// then "wave"), sampled at `fps`. Order follows `names`. Returns the new
// clip's name, or null.
//
// Each clip stores its hip's position/heading in ITS OWN coordinates (a mocap
// clip typically starts at its own origin facing its own way). Naively
// concatenating those keys made the second clip snap back to its origin and
// swing round to its own heading at the seam, then carry on travelling along
// its own axes — the character "drifting off" along a path nobody keyed.
// So every clip after the first is re-based onto where the previous one left
// the character: its hip travel starts from the previous clip's end position
// and its heading is rotated to continue from the previous clip's end
// heading (see restitchHip). Two optional fallbacks on top of that:
//   opts.matchGround — (default on) keep every clip's feet on the first
//                     clip's ground level so height doesn't step at seams.
//   opts.inPlace    — drop all horizontal hip travel (walk on the spot);
//                     vertical bob and body rotation are kept.
export function combineClips(names, fps, opts = {}) {
  if (!a.model || names.length < 2) return null
  const tracks = {}
  for (const b of a.model.bones) tracks[b.name] = []
  const st = { anchor: null, endYaw: 0 }
  let offset = 0
  let any = false
  for (const name of names) {
    const clip = findClip(name)
    if (!clip) continue
    const res = sampleClipRange(clip, fps, 0, clip.duration, false, { captureHip: true })
    if (!res) continue
    if (res.hip) restitchHip(res, st, opts, !any)
    for (const boneName of Object.keys(tracks)) {
      const keys = res.tracks[boneName]
      if (!keys || !keys.length) continue
      for (let i = 0; i < keys.length; i++) {
        // A later clip's first frame lands on the same timestamp as the
        // previous clip's last frame; keeping both makes duplicate key times
        // (undefined interpolation), so the seam keeps just one.
        if (any && i === 0) continue
        const k = keys[i]
        tracks[boneName].push({ time: k.time + offset, quat: k.quat, pos: k.pos })
      }
    }
    any = true
    offset += res.duration
  }
  if (!any) return null
  for (const boneName of Object.keys(tracks)) {
    const keys = tracks[boneName]
    if (!keys.length) {
      delete tracks[boneName]
      continue
    }
    const first = keys[0]
    const rotates = keys.some((k) => !quatClose(k.quat, first.quat))
    const translates = keys.some((k) => !posClose(k.pos, first.pos))
    if (!rotates && !translates) delete tracks[boneName]
  }
  const combined = buildEditClip(tracks, offset, {})
  combined.name = names.join(' + ')
  return addGeneratedClip(combined)
}

// --- Mixing two clips (Animate > Mix clips; the maths is in mixClips.js) ---------------------------------------------

const boneOfTrack = (track, bones) => {
  const { nodeName, propertyName } = THREE.PropertyBinding.parseTrackName(track.name)
  return { propertyName, bone: bones.find((b) => b.name === nodeName || b.uuid === nodeName) || null }
}

// Is it a held pose (still), or does it end in (nearly) the pose it began in, so that it can be repeated (loops)?
const POSE_SECONDS = 0.2 // imported poses arrive as clips a few frames long
function clipNature(clip) {
  let worst = 0
  let moves = false
  const q = new THREE.Quaternion()
  for (const track of clip.tracks) {
    if (!/\.quaternion$/.test(track.name) || track.times.length < 2) continue
    if (!boneOfTrack(track, a.model.bones).bone) continue
    const v = track.values
    const first = new THREE.Quaternion().fromArray(v, 0)
    worst = Math.max(worst, first.angleTo(q.fromArray(v, v.length - 4)))
    for (let i = 4; !moves && i < v.length; i += 4) moves = first.angleTo(q.fromArray(v, i)) > 0.02
  }
  for (const track of clip.tracks) {
    if (moves || !/\.position$/.test(track.name)) continue
    const v = track.values
    for (let i = 3; !moves && i < v.length; i++) moves = Math.abs(v[i] - v[i % 3]) > 1e-3
  }
  const still = !moves || clip.duration <= POSE_SECONDS
  return { still, loops: still || worst < 0.3 }
}

// What the Mix clips panel needs to know about a clip: { duration, loops, still }, or null.
export function getMixInfo(name) {
  const clip = a.model && findClip(name)
  return clip ? { duration: clip.duration, ...clipNature(clip) } : null
}

// The bone that carries the whole body: the hips, if the legs and the back hang from them, else the top bone.
function bodyBone(bones) {
  const hip = findHip(bones)
  const under = (bone) => { for (let p = bone; p; p = p.parent) if (p === hip) return true; return false }
  const limbs = [...partBones(bones, 'upper')]
  const legs = mirrorBodyBones(bones, 'lower')
  return hip && bones.every((b) => (!legs.has(b) && !limbs.includes(b.name)) || under(b)) ? hip : findSkeletonRootBone(bones)
}

function sampleTake(clip, fps, body) {
  const res = sampleClipRange(clip, fps, 0, clip.duration, false, { captureHip: true, hipBone: body })
  const frames = []
  let yaw = 0
  for (const f of res.hip.frames) {
    const raw = hipYaw(f.quat, res.hip.restQuat, yaw)
    yaw = raw + TWO_PI * Math.round((yaw - raw) / TWO_PI)
    frames.push({ pos: f.pos.toArray(), quat: f.quat.toArray(), yaw })
  }
  const bones = { ...res.tracks }
  // The body bone's world path already includes everything above it, so those bones stay at rest.
  for (let b = body; b; b = b.parent) delete bones[b.name]
  return { duration: res.duration, ...clipNature(clip), bones, hip: { name: body.name, frames, groundY: res.hip.groundY } }
}

// Bones this clip really poses: a wave made of one arm must not drag the other arm to its rest pose.
function posedBones(clip) {
  const names = new Set()
  const q = new THREE.Quaternion()
  for (const track of clip.tracks) {
    if (!/\.quaternion$/.test(track.name)) continue
    const { bone } = boneOfTrack(track, a.model.bones)
    const rest = bone && a.restQuats.get(bone)
    if (!rest) continue
    for (let i = 0; i < track.values.length; i += 4) {
      if (rest.angleTo(q.fromArray(track.values, i)) > 0.01) {
        names.add(bone.name)
        break
      }
    }
  }
  return names
}

// Face shapes and moved parts: keyed ones are carried over key by key, baked shape curves are sampled and blended.
function mixPresentation(target, first, second, mixed, layered, takeOver) {
  const lists = (x, y) => {
    const own = layOutKeys({ first: x, second: y }, mixed.pieces)
    if (!layered) return own
    return takeOver && y?.length ? layOutKeys({ second: y }, mixed.topPieces) : own
  }
  const names = (x, y) => new Set([...Object.keys(x || {}), ...Object.keys(y || {})])
  const mesh = {}
  for (const n of names(first.charMeshTracks, second.charMeshTracks)) {
    const keys = lists(first.charMeshTracks?.[n], second.charMeshTracks?.[n])
    if (keys.length) mesh[n] = keys
  }
  const morph = {}
  for (const n of names(first.charMorphTracks, second.charMorphTracks)) {
    for (const shape of names(first.charMorphTracks?.[n], second.charMorphTracks?.[n])) {
      const keys = lists(first.charMorphTracks?.[n]?.[shape], second.charMorphTracks?.[n]?.[shape])
      if (keys.length) (morph[n] ||= {})[shape] = keys
    }
  }
  target.charMeshTracks = Object.keys(mesh).length ? cloneKeys(mesh) : null
  target.charMorphTracks = Object.keys(morph).length ? cloneKeys(morph) : null

  const curves = (clip) => new Map(clip.tracks.filter((t) => t.name.includes('morphTargetInfluences')).map((t) => [t.name, t]))
  const ca = curves(first)
  const cb = curves(second)
  const valueAt = (track, from, time, list) => {
    const piece = list.findLast((p) => p.from === from && p.at <= time + 1e-6) || list.find((p) => p.from === from)
    return piece ? Array.from(track.createInterpolant().evaluate(Math.min(track.times.at(-1), Math.max(0, time - piece.at)))) : null
  }
  for (const name of new Set([...ca.keys(), ...cb.keys()])) {
    if (layered && !ca.has(name) && !takeOver) continue
    const x = ca.get(name)
    const y = !layered || takeOver ? cb.get(name) : null
    const values = []
    for (const time of mixed.times) {
      const p = x && valueAt(x, 'first', time, mixed.pieces)
      const q = y && valueAt(y, 'second', time, layered ? mixed.topPieces : mixed.pieces)
      const size = (p || q).length
      const w = mixed.weight(time)
      for (let i = 0; i < size; i++) values.push((p?.[i] ?? 0) * (1 - (y || !layered ? w : 0)) + (q?.[i] ?? 0) * w)
    }
    target.tracks.push(new (x || y).constructor(name, mixed.times, values))
  }
}

// Make a new clip out of two. recipe:
//   { kind: 'sequence', first, second, firstSeconds, secondSeconds, fade }
//   { kind: 'layer', first, second, part, start, fade, repeat }   (first = whole body, second = the part)
// Returns { name, duration } or { error }. The clips themselves are not changed.
export function mixClips(recipe, fps, label) {
  const first = a.model && findClip(recipe.first)
  const second = a.model && findClip(recipe.second)
  if (!first || !second || !(first.duration > 0) || !(second.duration > 0)) return { error: 'Choose two clips to mix.' }
  const { bones } = a.model
  if (!bones.length) return { error: 'This model has no skeleton.' }
  const layered = recipe.kind === 'layer'
  let chosen = null
  if (layered) {
    const part = partBones(bones, recipe.part)
    if (!part.size) return { error: 'Could not tell which bones belong to that part of this character.' }
    const posed = posedBones(second)
    chosen = new Set([...part].filter((name) => posed.has(name)))
    if (!chosen.size) return { error: `“${recipe.second}” does not move that part of the body. Pick another part, or swap the two clips.` }
  }
  stop() // from home: a character parked part-way through a walk would start the new clip from there
  const body = bodyBone(bones)
  const takeA = sampleTake(first, fps, body)
  const takeB = sampleTake(second, fps, body)
  const mixed = layered
    ? layerTakes(takeA, takeB, { ...recipe, bones: chosen, fps })
    : sequenceTakes(takeA, takeB, { ...recipe, fps })

  // The body bone goes back from world space to its own, under a parent at rest.
  body.parent.updateWorldMatrix(true, false)
  const intoParent = body.parent.matrixWorld.clone().invert()
  const parentTurn = body.parent.getWorldQuaternion(new THREE.Quaternion()).invert()
  mixed.bones[body.name] = mixed.hip.map((h, i) => ({
    time: mixed.times[i],
    pos: new THREE.Vector3().fromArray(h.pos).applyMatrix4(intoParent).toArray(),
    quat: parentTurn.clone().multiply(_hq.fromArray(h.quat)).toArray(),
  }))

  const tracks = {}
  for (const bone of bones) {
    const keys = mixed.bones[bone.name]
    if (!keys?.length) continue
    for (let i = 1; i < keys.length; i++) {
      const p = keys[i - 1].quat
      const q = keys[i].quat
      if (p[0] * q[0] + p[1] * q[1] + p[2] * q[2] + p[3] * q[3] < 0) keys[i].quat = q.map((v) => -v) // same turn, short way round
    }
    const rest = { quat: a.restQuats.get(bone)?.toArray(), pos: a.restPos?.get(bone)?.toArray() }
    if (rest.quat && keys.every((k) => quatClose(k.quat, rest.quat) && posClose(k.pos, rest.pos))) continue
    tracks[bone.name] = keys
  }
  const clip = buildEditClip(tracks, mixed.duration, {})
  mixPresentation(clip, first, second, mixed, layered, layered && (recipe.part === 'upper' || recipe.part === 'head'))
  clip.name = label || (layered ? `${recipe.first} + ${recipe.second}` : `${recipe.first} to ${recipe.second}`)
  return { name: addGeneratedClip(clip), duration: mixed.duration }
}

const TWO_PI = Math.PI * 2
const _worldUp = new THREE.Vector3(0, 1, 0)
const _hv = new THREE.Vector3()
const _hq = new THREE.Quaternion()
const _hq2 = new THREE.Quaternion()
const _hq3 = new THREE.Quaternion()
const _hm = new THREE.Matrix4()
const _hs = new THREE.Vector3()
const _ht = new THREE.Vector3()

// Heading (yaw about world up) of the hip, measured as how far its WORLD
// rotation has turned away from its rest pose. `prev` is returned when the
// hip's forward axis points almost straight up/down (heading undefined).
function hipYaw(q, restQ, prev) {
  _hq.copy(restQ).invert().premultiply(q)
  _hv.set(0, 0, 1).applyQuaternion(_hq)
  if (_hv.x * _hv.x + _hv.z * _hv.z < 0.04) return prev
  return Math.atan2(_hv.x, _hv.z)
}

// Re-base one sampled clip's hip (res.hip, captured by sampleClipRange's
// captureHip option) onto the running state `st` shared across the combine,
// rewriting that bone's keys in res.tracks in place. Everything is worked out
// in WORLD space and converted back through the hip's parent matrix, so it's
// right whatever rig/axes/nesting the hip has.
function restitchHip(res, st, opts, isFirst) {
  const hip = res.hip
  const keys = res.tracks[hip.name]
  const fr = hip.frames
  if (!keys || !fr || keys.length !== fr.length || !fr.length) return

  const yaws = []
  let prev = 0
  for (let i = 0; i < fr.length; i++) {
    let y = hipYaw(fr[i].quat, hip.restQuat, prev)
    y += TWO_PI * Math.round((prev - y) / TWO_PI) // unwrap so it never jumps by 2π
    yaws.push(y)
    prev = y
  }
  const p0 = fr[0].pos
  if (isFirst || !st.anchor) {
    st.anchor = { x: p0.x, z: p0.z }
    st.endYaw = yaws[0]
  }
  // Whole-segment turn that makes this clip start facing where the previous
  // clip ended.
  const theta = st.endYaw - yaws[0]
  // Vertical: each clip is authored with its own hip height / ground, so a
  // plain concatenation steps down at one seam and back up at the next. Keep
  // every clip's feet on the same ground as the first clip's by shifting its
  // hip height (feet, not hips: a crouch or jump keeps its real hip height).
  if (isFirst || st.groundY === undefined) st.groundY = hip.groundY
  const dy = opts.matchGround !== false && Number.isFinite(hip.groundY) ? st.groundY - hip.groundY : 0
  const startOffset = Math.hypot(st.anchor.x - p0.x, st.anchor.z - p0.z)
  const touchRot = Math.abs(theta) > 1e-6 || hip.rootDriven
  const touchPos =
    !!opts.inPlace || Math.abs(theta) > 1e-6 || startOffset > 1e-6 || hip.rootDriven || Math.abs(dy) > 1e-6
  if (!touchRot && !touchPos) {
    st.anchor = { x: fr[fr.length - 1].pos.x, z: fr[fr.length - 1].pos.z }
    st.endYaw = yaws[yaws.length - 1]
    return
  }

  let lastX = st.anchor.x
  let lastZ = st.anchor.z
  let px = st.anchor.x
  let pz = st.anchor.z
  let prevQ = null
  for (let i = 0; i < fr.length; i++) {
    const f = fr[i]
    const k = keys[i]
    if (touchPos) {
      if (!opts.inPlace && i > 0) {
        _hv.set(f.pos.x - fr[i - 1].pos.x, 0, f.pos.z - fr[i - 1].pos.z).applyAxisAngle(_worldUp, theta)
        px += _hv.x
        pz += _hv.z
      }
      lastX = px
      lastZ = pz
      _hm.copy(f.parent).invert()
      _ht.set(px, f.pos.y + dy, pz).applyMatrix4(_hm)
      k.pos = [_ht.x, _ht.y, _ht.z]
    }
    if (touchRot) {
      _hq2.setFromAxisAngle(_worldUp, theta).multiply(f.quat) // new world rotation
      f.parent.decompose(_ht, _hq3, _hs)
      _hq3.invert().multiply(_hq2) // back to the hip's local space
      if (prevQ && prevQ.dot(_hq3) < 0) {
        _hq3.set(-_hq3.x, -_hq3.y, -_hq3.z, -_hq3.w)
      }
      k.quat = [_hq3.x, _hq3.y, _hq3.z, _hq3.w]
      prevQ = prevQ || new THREE.Quaternion()
      prevQ.copy(_hq3)
    }
  }
  if (!touchPos) {
    lastX = fr[fr.length - 1].pos.x
    lastZ = fr[fr.length - 1].pos.z
  }
  st.anchor = { x: lastX, z: lastZ }
  st.endYaw = yaws[yaws.length - 1] + theta
}

// Sample a clip at one time into a pose map { boneName: [x,y,z,w] } (for "apply
// frame as pose"). Leaves the rig at rest afterwards.
export function sampleClipToPose(name, time) {
  const clip = findClip(name)
  if (!clip || !a.model) return null
  const mixer = new THREE.AnimationMixer(a.model.root)
  const act = mixer.clipAction(clip)
  act.loop = THREE.LoopOnce
  act.clampWhenFinished = true
  act.play()
  mixer.setTime(Math.max(0, Math.min(time, clip.duration)))
  const out = {}
  for (const b of a.model.bones) {
    const q = b.quaternion
    out[b.name] = [q.x, q.y, q.z, q.w]
  }
  mixer.stopAllAction()
  mixer.uncacheClip(clip)
  restoreRest()
  a.refs.requestRender()
  return out
}

// Bake a clip into editable in-app keyframe tracks at the given fps. Static bones
// (unchanged across the clip) are pruned. Returns { tracks, duration }.
// `preserveMotion` (the "Keep original movement" toggle in Make your own):
// when true, the skeleton root/hip's world-space travel over the clip is
// captured alongside the bone rotations and returned as `root` keys, so a
// walk clip baked to editable tracks still carries the character forward
// instead of walking on the spot (bone tracks alone only ever held rotation).
export function bakeClipToTracks(name, fps, duration, preserveMotion = false) {
  const clip = findClip(name)
  if (!clip || !a.model) return null
  return sampleClipRange(clip, fps, 0, duration || clip.duration, true, { preserveMotion })
}

// A preserve-motion bake moves the animated hip/root-bone travel into animData.root.
// A whole-pose key captured before that bake still contains the source clip's
// absolute hip-local position. Re-inserting it unchanged applies the travel a
// second time at just that frame, so frame 0 snaps behind/ahead of the rest of
// the clip. Return the same pose with only the extracted root bone's position
// rebased to its rest coordinate; any real edit relative to the source clip is
// retained as a delta.
export function normalizeBakedPosePositions(name, pose, time, baked) {
  if (!baked?.rootBoneName || !Array.isArray(pose)) return pose
  const clip = findClip(name)
  const bone = a.model?.bones?.find((item) => item.name === baked.rootBoneName)
  const rest = bone && a.restPos?.get(bone)
  if (!clip || !rest) return pose
  const positionTrack = clip.tracks.find((track) => track.name === `${baked.rootBoneName}.position`)
  if (!positionTrack) return pose
  const sourcePosition = new THREE.Vector3().fromArray(positionTrack.createInterpolant().evaluate(
    Math.max(0, Math.min(time, clip.duration)),
  ))
  return pose.map((item) => {
    if (item?.name !== baked.rootBoneName || !Array.isArray(item.pos)) return item
    const edit = new THREE.Vector3().fromArray(item.pos).sub(sourcePosition)
    return { ...item, pos: rest.clone().add(edit).toArray() }
  })
}

// Find the bone that actually CARRIES root motion in this clip: the one with
// a `<name>.position` track. This is the authoritative signal — far more
// reliable than guessing from skeleton hierarchy, since some rigs nest the
// moving hip under an extra Armature/Root wrapper bone, or the "obvious" top
// bone in the hierarchy simply isn't the one the exporter chose to animate.
// Falls back to the old hierarchy heuristic (topmost bone) if no track has a
// position channel, so it degrades gracefully rather than finding nothing.
function findMovingRootBone(clip, bones) {
  if (!bones || !bones.length) return null
  const byName = new Map(bones.map((b) => [b.name, b]))
  if (clip) {
    for (const tr of clip.tracks) {
      if (!/\.position(\[|$)/.test(tr.name)) continue
      const parsed = THREE.PropertyBinding.parseTrackName(tr.name)
      const b = byName.get(parsed.nodeName)
      if (b) return b
    }
  }
  return findSkeletonRootBone(bones)
}

// Find the skeleton's root bone: the one whose parent isn't itself a bone in
// this skeleton. Same heuristic used for BVH export's ROOT joint. Used as a
// fallback when the clip has no explicit position track to go by.
function findSkeletonRootBone(bones) {
  if (!bones || !bones.length) return null
  const boneSet = new Set(bones)
  for (const b of bones) {
    if (!b.parent || !boneSet.has(b.parent)) return b
  }
  return bones[0]
}

// Cut a clip down to [startTime, endTime] (seconds, clamped to the clip's
// length) and register the result as a brand-new playable clip — the
// original is left untouched. Returns the new clip's name, or null.
export function trimClip(name, fps, startTime, endTime) {
  const clip = findClip(name)
  if (!clip || !a.model) return null
  const res = sampleClipRange(clip, fps, startTime, endTime)
  if (!res) return null
  const trimmed = buildEditClip(res.tracks, res.duration, {})
  trimmed.name = `${name} (trimmed)`
  copyClipPresentationTracks(clip, trimmed)
  return addGeneratedClip(trimmed)
}

// Flip an entire clip left ↔ right, frame by frame, and register the result
// as a brand-new playable clip — the original is untouched. Each bone takes
// its mirrored counterpart's rest-relative rotation at every sampled frame
// (found by the usual L/R naming conventions; see mirrorBoneName), reflected
// across the character's centre plane. Bones with no counterpart (spine,
// head…) mirror in place. Same maths as posing.js's single-frame mirrorPose,
// just applied across the whole timeline.
//
// Position is mirrored too, not just rotation: retargeted/mocap clips
// usually put all of the character's actual movement — forward travel,
// hip sway, the vertical bob that keeps a foot looking planted — on the
// hip's local POSITION rather than its rotation (see restPos). Skipping that
// left the hip sitting at its rest position throughout, so a mirrored walk
// no longer matched its own foot rotations: weight looked shifted onto the
// wrong side and feet floated or sank into the ground. Each bone's
// rest-relative position offset is reflected across the same plane as
// rotation (negate local X, keep Y/Z), so hip sway and bob carry over
// correctly onto the swapped side.
export function mirrorClip(name, fps) {
  const clip = findClip(name)
  if (!clip || !a.model || !a.restQuats || !a.restPos) return null
  // prune=false: keep every bone's full per-frame data, sampled at the same
  // time steps, so tracks line up index-for-index across bones below.
  const res = sampleClipRange(clip, fps, 0, clip.duration, false)
  if (!res) return null

  const mirrored = mirrorBoneTracks(res)
  pruneStaticTracks(mirrored)

  const mirroredClip = buildEditClip(mirrored, res.duration, {})
  mirroredClip.name = `${name} (mirrored)`
  copyClipPresentationTracks(clip, mirroredClip)
  return addGeneratedClip(mirroredClip)
}

// Drop tracks whose rotation AND position never change, same as
// sampleClipRange's own pruning — keeps rebuilt keyframe data small.
function pruneStaticTracks(tracks) {
  for (const boneName of Object.keys(tracks)) {
    const keys = tracks[boneName]
    if (!keys.length) {
      delete tracks[boneName]
      continue
    }
    const first = keys[0]
    const rotates = keys.some((k) => !quatClose(k.quat, first.quat))
    const translates = keys.some((k) => !posClose(k.pos, first.pos))
    if (!rotates && !translates) delete tracks[boneName]
  }
}

// Each bone's frames from `res` (sampleClipRange output), taken from its
// opposite-side counterpart and reflected — see mirrorClip.
function mirrorBoneTracks(res) {
  const boneNames = new Set(a.model.bones.map((b) => b.name))
  const boneByName = new Map(a.model.bones.map((b) => [b.name, b]))
  const mirrored = {}

  for (const bone of a.model.bones) {
    const destName = bone.name
    const restQuatDst = a.restQuats.get(bone)
    const restPosDst = a.restPos.get(bone)
    if (!restQuatDst || !restPosDst) continue
    const counterpart = mirrorBoneName(destName, boneNames)
    const srcName = counterpart || destName
    const srcBone = boneByName.get(srcName)
    const restQuatSrc = srcBone ? a.restQuats.get(srcBone) : null
    const restPosSrc = srcBone ? a.restPos.get(srcBone) : null
    const srcKeys = res.tracks[srcName]
    if (!restQuatSrc || !restPosSrc || !srcKeys || !srcKeys.length) continue
    const destKeys = res.tracks[destName]
    const restQuatSrcInv = restQuatSrc.clone().invert()
    const out = []
    for (let i = 0; i < srcKeys.length; i++) {
      const k = srcKeys[i]
      const time = destKeys && destKeys[i] ? destKeys[i].time : k.time

      _qa.fromArray(k.quat)
      // Rest-relative rotation of the source side…
      const delta = restQuatSrcInv.clone().multiply(_qa)
      // …reflected across the YZ plane: axis x flips, so (x,y,z,w) → (x,-y,-z,w).
      delta.set(delta.x, -delta.y, -delta.z, delta.w)
      const after = restQuatDst.clone().multiply(delta)

      // Same reflection, applied to the rest-relative POSITION offset (if
      // this bone carries one — most don't, so this is a no-op for them:
      // dx/dy/dz all stay 0 and pos ends up equal to restPosDst).
      const dx = k.pos[0] - restPosSrc.x
      const dy = k.pos[1] - restPosSrc.y
      const dz = k.pos[2] - restPosSrc.z
      const pos = [restPosDst.x - dx, restPosDst.y + dy, restPosDst.z + dz]

      out.push({ time, quat: [after.x, after.y, after.z, after.w], pos })
    }
    mirrored[destName] = out
  }
  return mirrored
}

// Continue a clip with its own mirror image. The part of the clip up to
// `fraction` of its length (1 = all of it, 0.5 = the first half) is kept, and
// that same part, flipped left ↔ right, plays straight after it. Travel
// carries on from where the first part ended instead of jumping back. For a
// partial mirror, the second-half operation leaves other tracks untouched;
// extending repeats the other bones and continues travel without reflecting it.
function mirrorContinuation(name, fps, fraction, suffix, region = 'whole') {
  const clip = findClip(name)
  if (!clip || !a.model || !a.restQuats || !a.restPos) return null
  const selected = region === 'whole' ? null : mirrorBodyBones(a.model.bones, region)
  if (selected && !selected.size) return null
  const selectedNames = selected && new Set([...selected].map((bone) => bone.name))
  const rootPos = a.model.root.position.clone()
  const rootQuat = a.model.root.quaternion.clone()
  let res
  try {
    if (selected) restoreRest()
    res = sampleClipRange(clip, fps, 0, clip.duration * fraction, false)
  } finally {
    a.model.root.position.copy(rootPos)
    a.model.root.quaternion.copy(rootQuat)
  }
  if (!res || !(res.duration > 0)) return null

  const mirrored = mirrorBoneTracks(res)
  const tracks = {}
  for (const [boneName, first] of Object.entries(res.tracks)) {
    if (selected && fraction === 0.5 && !selectedNames.has(boneName)) continue
    const keys = [...first]
    const flipped = !selected || selectedNames.has(boneName) ? mirrored[boneName] : first
    if (flipped && flipped.length > 1) {
      const start = first[0].pos
      const travels = first.some((k) => !posClose(k.pos, start))
      const end = first[first.length - 1].pos
      for (const k of flipped.slice(1)) {
        const pos = travels ? k.pos.map((v, i) => v + end[i] - flipped[0].pos[i]) : k.pos
        keys.push({ time: res.duration + k.time - flipped[0].time, quat: k.quat, pos })
      }
    }
    tracks[boneName] = keys
  }
  if (!selected) pruneStaticTracks(tracks)

  let root = null
  const rootFrames = sampleRootTracks(clip, res, rootPos, rootQuat)
  if (rootFrames && !(selected && fraction === 0.5)) {
    root = [...rootFrames, ...mirrorRootContinuation(rootFrames, !selected)]
  }

  const out = buildEditClip(tracks, res.duration * 2, {}, root)
  if (selected && fraction === 0.5) {
    const selectedBindings = new Set([...selected].flatMap((bone) => [bone.name, bone.uuid]))
    out.tracks.unshift(...clip.tracks.filter((track) => {
      const parsed = THREE.PropertyBinding.parseTrackName(track.name)
      return !selectedBindings.has(parsed.nodeName) || !['quaternion', 'position'].includes(parsed.propertyName)
    }).map((track) => track.clone()))
  }
  copyClipPresentationTracks(clip, out)
  out.name = `${name} (${suffix}${selected ? `, ${region} body` : ''})`
  return addGeneratedClip(out)
}

// The clip's own character-placement keys (the unnamed ".position" /
// ".quaternion" tracks), read at the same frame times `res` was sampled at.
// Null when the clip doesn't move the model root.
function sampleRootTracks(clip, res, basePos, baseQuat) {
  const posTrack = clip.tracks.find((t) => t.name === '.position')
  const quatTrack = clip.tracks.find((t) => t.name === '.quaternion')
  if (!posTrack && !quatTrack) return null
  const times = Object.values(res.tracks).find((keys) => keys.length)?.map((k) => k.time)
  if (!times) return null
  const posAt = posTrack?.createInterpolant()
  const quatAt = quatTrack?.createInterpolant()
  return times.map((time) => ({
    time,
    pos: posAt ? Array.from(posAt.evaluate(time)) : basePos.toArray(),
    quat: quatAt ? Array.from(quatAt.evaluate(time)) : baseQuat.toArray(),
  }))
}

// The first half of a clip followed by its mirror image — same length as the
// original, with the second half replaced by the first half flipped.
export function mirrorSecondHalf(name, fps, region = 'whole') {
  return mirrorContinuation(name, fps, 0.5, 'second half mirrored', region)
}

// The whole clip followed by its mirror image, doubling its length.
export function mirrorAndExtend(name, fps, region = 'whole') {
  return mirrorContinuation(name, fps, 1, 'mirror extended', region)
}

// A copy of a clip with extra frames between its keys on a smooth curve (see
// blendTracks). `channels` is { pose, movement } — blend either on its own,
// leaving the other exactly as it was. Returns { name, added } or null.
export function blendClipFrames(name, channels, count = 1) {
  const clip = findClip(name)
  if (!clip || !a.model) return null
  const { tracks, added } = blendTracks(clip.tracks, channels, count)
  if (!added) return { name: null, added: 0 }
  const label = channels.pose && channels.movement ? 'blended' : channels.pose ? 'poses blended' : 'movement blended'
  const blended = new THREE.AnimationClip(`${name} (${label})`, clip.duration, tracks)
  copyClipPresentationTracks(clip, blended)
  return { name: addGeneratedClip(blended), added }
}

// Turn the current in-app keyframe tracks (bone rotations only — root
// motion, props, cameras, and morphs aren't part of a mixer clip and stay
// keyframe-only) into a new playable clip. This is what lets a "Make your
// own" creation show up anywhere clips do: the clip list, Save/Export, Trim,
// Combine. Returns the final clip name, or null.
//
// `root` (animData.root) is the character's separate model-root travel
// timeline — hand-keyed "Save position" keys, or motion captured by a
// preserveMotion bake. It normally only plays back as a live overlay on top
// of whatever clip is selected (see sampleRoot/setupOverlayTracks), driven
// from the per-character animData in the store, NOT from the clip itself.
// That overlay is ephemeral: it doesn't survive Save Clip As -> Open Clip
// (a fresh session starts with empty root data), so a clip saved this way
// used to come back with its hip/root travel silently gone — pose intact,
// but feet sliding instead of the hips carrying the movement. Baking `root`
// into the clip's own tracks here (see buildEditClip) makes the clip fully
// self-contained so it survives export/import and reload correctly.
// A saved clip carries its mesh-transform and shape-key (morph) data keyed
// by NAME rather than by index. Index only means anything for the character
// it was authored on — a different model's meshes are numbered differently —
// but names (mesh names, and morph/shape-key names, which the app already
// keys by name via each mesh's morphTargetDictionary) tend to survive across
// characters that share parts, and are what let a re-applied clip skip
// gracefully over anything the target character doesn't have.
function namifyMeshTracks(tracks) {
  if (!tracks || !a.model) return null
  const out = {}
  for (const [index, keys] of Object.entries(tracks)) {
    if (!keys || !keys.length) continue
    const name = getMeshNameByIndex(Number(index))
    if (!name) continue // an unnamed mesh can't be matched back up later — skip it
    out[name] = keys
  }
  return Object.keys(out).length ? out : null
}

function namifyMorphTracks(tracks) {
  if (!tracks || !a.model) return null
  const out = {}
  for (const [index, byName] of Object.entries(tracks)) {
    if (!byName || !Object.keys(byName).length) continue
    // A mesh its name cannot find again (no name, or another mesh has the same one) is kept by number, so a face
    // animation is never lost by saving it.
    const name = getMeshNameByIndex(Number(index))
    out[name && findMeshIndexByName(name) === Number(index) ? name : `#${index}`] = byName
  }
  return Object.keys(out).length ? out : null
}

// The reverse direction: match a saved clip's name-keyed mesh/morph data back
// onto whichever character is currently active, by mesh name. Anything the
// active character doesn't have (a different mesh set, or no morph target of
// that name on the matched mesh) is silently dropped rather than erroring —
// per-mesh and per-morph-name, so a clip built on a richer character still
// applies its motion-only (or partially: whatever parts DO match) to a
// simpler one. Morph existence is re-checked per morph name at sample time
// (sampleMorphTracks already does this), so this only needs to resolve mesh
// names to the active character's mesh indices.
function denamifyMeshTracks(nameTracks) {
  if (!nameTracks || !a.model) return null
  const out = {}
  for (const [name, keys] of Object.entries(nameTracks)) {
    if (!keys || !keys.length) continue
    const index = findMeshIndexByName(name)
    if (index < 0) continue // this character has no mesh by that name — skip
    out[index] = keys
  }
  return Object.keys(out).length ? out : null
}

function denamifyMorphTracks(nameTracks) {
  if (!nameTracks || !a.model) return null
  const out = {}
  for (const [name, byName] of Object.entries(nameTracks)) {
    if (!byName || !Object.keys(byName).length) continue
    const numbered = /^#(\d+)$/.exec(name)
    const index = numbered && a.model.meshes?.[Number(numbered[1])] ? Number(numbered[1]) : findMeshIndexByName(name)
    if (index < 0) continue
    out[index] = byName
  }
  return Object.keys(out).length ? out : null
}

// Merge the currently-armed clip's own baked mesh/morph data (if it has any —
// see namifyMeshTracks/namifyMorphTracks) into the live animData overlay used
// for playback, matched against the ACTIVE character by name. The session's
// own live edits (animData.meshes/morphs, from "Make your own") take
// priority per-mesh where both exist, since those are what the user is
// actively looking at right now; the clip's baked data only fills in meshes/
// morphs the session doesn't already have an opinion on. This is what makes
// "Save Clip As" → reopen (possibly on a different character) bring shape-
// key and mesh-transform changes back, not just joint motion.
// The editor's keyed positions (and part / shape-key edits) belong to the clip
// they were keyed on. Unless "carry keyed positions across clips" is on, a clip
// that doesn't own them (it isn't the one the editor's keys were loaded from)
// plays exactly as it was made, with none of them layered on top. Cameras,
// lights and cuts are scene-level, so they are never dropped here.
export function overlayForClip(animData, name) {
  if (!animData) return animData
  const carry = !!(a.refs && a.refs.getCarryKeysAcrossClips && a.refs.getCarryKeysAcrossClips())
  if (carry || isClipKeysAdopted(name)) return animData
  const hasOverlay =
    (animData.root && animData.root.length) || hasKeys(animData.meshes) || hasMorphKeys(animData.morphs)
  if (!hasOverlay) return animData
  return { ...animData, root: [], meshes: {}, morphs: {} }
}

function withClipOverlay(animData, clip) {
  const meshFromClip = clip && clip.charMeshTracks ? denamifyMeshTracks(clip.charMeshTracks) : null
  const morphFromClip = clip && clip.charMorphTracks ? denamifyMorphTracks(clip.charMorphTracks) : null
  if (!meshFromClip && !morphFromClip) return animData
  const meshes = { ...(meshFromClip || {}), ...(animData?.meshes || {}) }
  const morphs = { ...(morphFromClip || {}), ...(animData?.morphs || {}) }
  return { ...(animData || {}), meshes, morphs }
}

function cloneKeys(value) {
  return JSON.parse(JSON.stringify(value ?? null))
}

function copyClipPresentationTracks(source, target) {
  if (!source || !target) return target
  target.charMeshTracks = cloneKeys(source.charMeshTracks)
  target.charMorphTracks = cloneKeys(source.charMorphTracks)
  if (source.groundY != null) target.groundY = source.groundY
  if (source.savedInPlace != null) target.savedInPlace = source.savedInPlace
  return target
}

// The keyframes remembered by a clip made with "Save as clip" (or reopened from
// its file): { tracks, root, duration } as copies, or null for clips that are
// pure baked motion (BVH imports, clips built into the model, trims, …).
export function getClipEditKeys(name) {
  if (!a.model || !a.bakedClips || !a.importedClips) return null
  const clip = findClip(name)
  return clip && clip.editKeys ? { ...cloneKeys(clip.editKeys), morphs: getClipMorphs(name) } : null
}

// The shape-key tracks a clip carries, as the editor holds them (by mesh number): a copy, {} when it has none.
export function getClipMorphs(name) {
  const clip = a.model && a.importedClips ? findClip(name) : null
  return cloneKeys(denamifyMorphTracks(clip?.charMorphTracks)) || {}
}

export function getClipInPlacePreference(name) {
  if (!a.model || !a.bakedClips || !a.importedClips) return null
  const clip = findClip(name)
  return typeof clip?.savedInPlace === 'boolean' ? clip.savedInPlace : null
}

export function setClipInPlacePreference(name, inPlace) {
  if (!a.model || !a.bakedClips || !a.importedClips) return false
  const clip = findClip(name)
  if (!clip) return false
  clip.savedInPlace = !!inPlace
  return true
}

// Record that the active character's editable keyframes (animData) now mirror
// the keys remembered by clip `name` (or pass null once they no longer do).
// Edits then rebuild that clip; see rebakeClipFromKeys.
export function markClipKeysAdopted(name, { sameContents = false } = {}) {
  const next = name || null
  if (sameContents) {
    // The editor already holds exactly this clip's keys (it was just saved into the clip), so the
    // undo history recorded on them stays valid.
    a.adoptedClip = next
    return
  }
  if ((a.adoptedClip || null) !== next) {
    // The editor now holds a different clip's keys (or none). Undo steps recorded against the old
    // contents must never be replayed into these ones, so the editor's contents get a new identity.
    a.adoptedClip = next
    a.ownerToken = ++ownerSeq
    if (ownerListener) ownerListener()
    return
  }
  a.adoptedClip = next
}

// Identity of what the editor's keyframes currently belong to (changes whenever another clip's
// keys are loaded into the editor, or the editor goes back to being its own animation).
let ownerSeq = 0
let ownerListener = null
export function getEditorOwnerToken() {
  return a.ownerToken || 0
}
export function onEditorOwnerChange(fn) {
  ownerListener = fn
}

export function isClipKeysAdopted(name) {
  return !!name && a.adoptedClip === name
}

// Before the editor's keyframes are about to be replaced (by another clip's keys, or by a fresh bake), keep them as a
// clip of their own so the work can never be lost. Returns the name of the clip holding them: an existing clip that
// already remembers exactly these keys, a newly saved one, or null when there was nothing to keep.
export function stashEditorKeys(animData, duration, label) {
  const tracks = animData?.tracks || {}
  const root = animData?.root || []
  if (!hasEditorKeys(animData)) return null
  const fingerprint = editorKeysFingerprint(animData)
  const same = [...a.bakedClips, ...a.importedClips].find(
    (c) => c.editKeys && editorKeysFingerprint({ ...c.editKeys, morphs: denamifyMorphTracks(c.charMorphTracks) }) === fingerprint,
  )
  if (same) return same.name
  const allTimes = editorKeyTimes(animData)
  const length = Math.max(0.1, Number(duration) || 0, ...allTimes)
  const name = clipFromTracks(tracks, length, `${label || 'Keyframes'} (recovered keys)`, root, animData.meshes, animData.morphs)
  return name
}

// --- where the editor's keys came from, and whether they are saved --------------------------
// "Working" keys are the editor's own animation (a new one, or a clip that was baked to keys).
// `scratchOrigin` is the clip they were baked from; `savedFingerprint` is the keys as last saved.
export function setScratchOrigin(name) {
  a.scratchOrigin = name || null
}
export function getScratchOrigin() {
  return a.scratchOrigin || null
}
export function setSavedFingerprint(fingerprint) {
  a.savedFingerprint = fingerprint ?? null
}
export function getSavedFingerprint() {
  return a.savedFingerprint ?? null
}

// Write the editor's keys into the existing clip `name` (an imported / made clip — never one that is
// built into the model file) and rebuild it. From then on the clip remembers its keys, like any
// clip made with Save, so editing it keeps updating it.
export function commitKeysToClip(name, keys) {
  const clip = a.importedClips.find((c) => c.name === name)
  if (!clip || !keys) return false
  const times = [...Object.values(keys.tracks || {}).flat(), ...(keys.root || [])].map((k) => k.time)
  const duration = Math.max(0.1, Number(keys.duration) || 0, ...times)
  if (!clip.editKeys) clip.editKeys = { tracks: {}, root: [], duration }
  markClipKeysAdopted(name, { sameContents: true })
  return rebakeClipFromKeys(name, { ...keys, duration })
}

// Rebuild a remembered-keys clip from edited keys (after a key was deleted,
// moved or added), swapping the new curves into the clip IN PLACE so its name,
// place in the clip list and — if it's the one on screen — playhead, pause
// state, loop and speed are all kept. Returns false if `name` isn't such a clip.
export function rebakeClipFromKeys(name, keys) {
  const clip = findClip(name)
  if (!clip || !clip.editKeys || !keys) return false
  // Only when the editing keys ARE this clip's keys (adopted) — otherwise the
  // store could hold an unrelated unsaved animation and overwrite the clip.
  if (a.adoptedClip !== name) return false
  const duration = Math.max(0.1, Number(keys.duration) || clip.editKeys.duration || 0.1)
  const root = keys.root || []
  inPlaceClipCache.delete(clip)
  const held = heldPoses(perChar.get(activeId), keys.tracks || {}, root).tracks
  const fresh = buildEditClip(keys.tracks || {}, duration, {}, root, held)
  clip.tracks = fresh.tracks
  clip.heldBones = Object.keys(held)
  clip.duration = duration
  clip.rootFromKeys = root.length > 0
  clip.editKeys = { tracks: cloneKeys(keys.tracks || {}), root: cloneKeys(root), duration }
  if (keys.meshes !== undefined) clip.charMeshTracks = namifyMeshTracks(keys.meshes)
  if (keys.morphs !== undefined) clip.charMorphTracks = namifyMorphTracks(keys.morphs)
  if (!a.mixer) return true
  // The live placement overlay mirrors the position keys too (see
  // updateRootMotionTrack); keep it in step so nothing keeps following a
  // deleted key no matter which caller remembers to refresh it.
  if (a.sourceClip === clip) a.editRoot = root.length ? [...root].sort((x, y) => x.time - y.time) : null
  const live = a.sourceClip === clip && a.action
  const saved = live
    ? {
        time: a.action.time,
        paused: a.action.paused,
        timeScale: a.action.timeScale,
        clampWhenFinished: a.action.clampWhenFinished,
        loop: a.action.loop,
      }
    : null
  if (live && a.clip && a.clip !== clip) a.mixer.uncacheClip(a.clip)
  a.mixer.uncacheClip(clip)
  if (saved) {
    const playbackClip = a.inPlace ? getInPlaceClip(clip) : clip
    const action = a.mixer.clipAction(playbackClip)
    action.reset()
    action.setLoop(saved.loop, Infinity)
    action.clampWhenFinished = saved.clampWhenFinished
    action.timeScale = saved.timeScale
    action.play()
    action.time = Math.min(saved.time, duration)
    action.paused = saved.paused
    a.action = action
    a.clip = playbackClip
    a.sourceClip = clip
    a.mixer.update(0)
    a.refs.requestRender()
  }
  return true
}

export function clipFromTracks(tracks, duration, name, root, meshes = null, morphs = null) {
  if (!a.model) return null
  const held = heldPoses(perChar.get(activeId), tracks, root).tracks
  const clip = buildEditClip(tracks, duration, {}, root, held)
  clip.heldBones = Object.keys(held)
  clip.name = name || 'My clip'
  if (root && root.length) clip.rootFromKeys = true // baked copy of animData.root — see rebakeClipRoot
  // Remember the keyframes this clip was built from. A saved clip is otherwise
  // just baked rotation curves — deleting or moving a key afterwards could only
  // touch the live editing data while the clip kept playing the old pose.
  // With the keys stored on the clip (and in its file), selecting it brings
  // them back and edits rebuild the clip from them (rebakeClipFromKeys).
  clip.editKeys = { tracks: cloneKeys(tracks), root: cloneKeys(root || []), duration }
  // Stash the active character's mesh-transform/shape-key edits on the clip
  // itself (name-keyed — see namifyMeshTracks/namifyMorphTracks) so they
  // travel with it through Save Clip As / Open Clip and project save/load,
  // instead of only living as an ephemeral per-session overlay.
  clip.charMeshTracks = namifyMeshTracks(meshes)
  clip.charMorphTracks = namifyMorphTracks(morphs)
  return addGeneratedClip(clip)
}

// Shared sampler behind bakeClipToTracks/trimClip: plays `clip` on a scratch
// mixer and records each bone's rotation every frame across [start, end],
// re-timed so the result starts at 0. Static bones are pruned.
//
// opts.preserveMotion additionally tracks the skeleton root/hip's WORLD
// travel across the span and returns it as `root` — character-placement
// keyframes in the same shape as animData.root — expressed as a delta from
// frame 0 added on top of wherever the character is currently placed. That
// way the captured movement layers on top of the character's existing
// position rather than snapping it to the hip's raw world coordinates, and
// (since bone tracks here never carry position, only rotation) nothing ends
// up double-applying the motion.
function sampleClipRange(clip, fps, startTime, endTime, prune = true, opts = {}) {
  const dur = clip.duration
  const start = Math.max(0, Math.min(startTime, dur))
  const end = Math.max(start, Math.min(endTime, dur))
  const span = end - start
  const frames = Math.max(2, Math.round(span * fps) + 1)
  const mixer = new THREE.AnimationMixer(a.model.root)
  const act = mixer.clipAction(clip)
  act.loop = THREE.LoopOnce
  act.clampWhenFinished = true
  act.play()

  const rootBone = opts.preserveMotion ? findMovingRootBone(clip, a.model.bones) : null
  const rootBoneRestPos = rootBone && a.restPos ? a.restPos.get(rootBone) : null
  const basePos = a.model.root.position.clone()
  const baseQuat = a.model.root.quaternion.clone()
  let startWorld = null
  const rootKeys = rootBone ? [] : null

  // opts.captureHip (used by combineClips): also record the hip's world
  // position/rotation (plus its parent's world matrix) every frame so the
  // caller can re-base its travel and heading. The character's own root
  // placement (clip root tracks / current position) is held fixed while
  // sampling, so only the skeleton's own motion is captured.
  const hipBone = opts.hipBone || (opts.captureHip ? findMovingRootBone(clip, a.model.bones) : null)
  const hipFrames = hipBone ? [] : null
  // Ground level of this clip = the lowest a foot gets across the whole clip
  // (falls back to the lowest bone when the rig has no foot-named bones).
  let groundBones = null
  let groundY = Infinity
  if (hipBone) {
    const feet = a.model.bones.filter((b) => /foot|ankle|toe|heel/i.test(b.name))
    groundBones = feet.length ? feet : a.model.bones
  }
  let hipRestQuat = null
  let rootBaseM = null
  if (hipBone) {
    restoreRest()
    a.model.root.updateWorldMatrix(true, true)
    hipRestQuat = hipBone.getWorldQuaternion(new THREE.Quaternion())
    rootBaseM = a.model.root.matrixWorld.clone() // where the root sits when the combined clip plays
  }

  const tracks = {}
  for (const b of a.model.bones) tracks[b.name] = []
  for (let f = 0; f < frames; f++) {
    const t = start + (span > 0 ? (f / (frames - 1)) * span : 0)
    mixer.setTime(t)
    // The mixer drives the model root too when the clip has root tracks (a
    // clip made with "keep movement"), so the hip's WORLD position/rotation
    // below already includes that travel — it gets folded into the hip.
    if (hipBone) a.model.root.updateWorldMatrix(true, true)
    for (const b of a.model.bones) {
      const q = b.quaternion
      const bp = b.position
      // Most bones only rotate, but retargeted/mocap clips typically animate
      // the hip's (or another root-like bone's) POSITION too — capture it
      // alongside rotation so nothing that keeps feet planted gets lost when
      // this range is rebuilt into a new clip (trim/combine/mirror).
      //
      // Exception: the bone we're already extracting world-space `root`
      // motion from (below) must NOT also keep its own animated local
      // position here, or the character's forward/vertical travel gets
      // applied twice — once as root motion moving the whole model, and
      // again as this bone's local offset moving just the hip within it.
      // That double motion is what made the whole body slide past its own
      // leg rotations instead of the feet staying planted. Pin it to its
      // rest-pose local position instead so no position track gets baked
      // for it at all; the root keys below carry its full travel.
      const usePos = b === rootBone && rootBoneRestPos ? [rootBoneRestPos.x, rootBoneRestPos.y, rootBoneRestPos.z] : [bp.x, bp.y, bp.z]
      tracks[b.name].push({ time: t - start, quat: [q.x, q.y, q.z, q.w], pos: usePos })
    }
    if (hipBone) {
      for (const gb of groundBones) {
        const gy = gb.matrixWorld.elements[13]
        if (gy < groundY) groundY = gy
      }
      hipFrames.push({
        pos: hipBone.getWorldPosition(new THREE.Vector3()),
        quat: hipBone.getWorldQuaternion(new THREE.Quaternion()),
        // The hip's parent as it will be at playback: the model root at its
        // base placement, not wherever this clip's root tracks have moved it.
        parent: rootBaseM
          .clone()
          .multiply(new THREE.Matrix4().copy(a.model.root.matrixWorld).invert())
          .multiply(hipBone.parent.matrixWorld),
      })
    }
    if (rootBone) {
      a.model.root.updateWorldMatrix(true, true)
      if (!startWorld) {
        // Travel is measured from frame 0, so the clip's sideways start offset is rebased onto the placement.
        // Height is not: the hip is baked at its REST height, so measure height from where the hip would stand
        // at rest on frame 0. A clip whose hip starts lower than rest (most mocap, any crouched start) then keeps
        // that height in the root keys, instead of the whole character being lifted to rest height on Key position.
        const animated = rootBone.position.clone()
        if (rootBoneRestPos) rootBone.position.copy(rootBoneRestPos)
        rootBone.updateWorldMatrix(false, false)
        const restY = rootBone.getWorldPosition(_wp).y
        rootBone.position.copy(animated)
        rootBone.updateWorldMatrix(false, false)
        startWorld = rootBone.getWorldPosition(new THREE.Vector3())
        startWorld.y = restY
      }
      rootBone.getWorldPosition(_wp)
      rootKeys.push({
        time: t - start,
        pos: [
          basePos.x + (_wp.x - startWorld.x),
          basePos.y + (_wp.y - startWorld.y),
          basePos.z + (_wp.z - startWorld.z),
        ],
        quat: [baseQuat.x, baseQuat.y, baseQuat.z, baseQuat.w],
      })
    }
  }
  mixer.stopAllAction()
  mixer.uncacheClip(clip)
  restoreRest()
  if (hipBone) {
    a.model.root.position.copy(basePos)
    a.model.root.quaternion.copy(baseQuat)
  }
  a.refs.requestRender()

  // Drop tracks whose rotation never changes (keeps the keyframe data small).
  // Skipped when this segment will be concatenated with others (prune=false):
  // a bone that's static here but posed in a later segment must still hold a
  // key through this whole span, or the combined clip snaps to the other
  // segment's pose retroactively.
  if (prune) {
    for (const boneName of Object.keys(tracks)) {
      const keys = tracks[boneName]
      const first = keys[0]
      const rotates = keys.some((k) => !quatClose(k.quat, first.quat))
      const translates = keys.some((k) => !posClose(k.pos, first.pos))
      if (!rotates && !translates) delete tracks[boneName]
    }
  }
  return {
    tracks,
    duration: span,
    root: rootKeys,
    rootBoneName: rootBone?.name || null,
    hip: hipBone
      ? {
          name: hipBone.name,
          restQuat: hipRestQuat,
          frames: hipFrames,
          groundY,
          // clip also moves the model root (unqualified ".position"/".quaternion" tracks)
          rootDriven: clip.tracks.some((t) => t.name.startsWith('.')),
        }
      : null,
  }
}

// Build the in-app clip from the full keyframe data (bone tracks + root motion
// + part motion + camera motion), and make it the active action. Bone tracks go
// through the mixer; the rest are sampled manually each frame. Returns the
// duration.
// Set up the "overlay" timelines from `animData` — root motion (character
// position), driven parts/props (meshes), morph targets, and the camera
// keyframe/cut timeline — regardless of whether the CHARACTER's own JOINT
// motion is driven by the in-app edit clip or a baked/generated one (ragdoll
// bake, BVH import, …). These sit on top of the body animation rather than
// being tied to its playback source, so e.g. a ragdoll fall can still walk
// into frame first via a root-motion keyframe, or be filmed through keyed/
// cut cameras. Shared by selectEdit and selectClip.
function setupOverlayTracks(animData) {
  const rootKeys = animData && animData.root
  a.editRoot = rootKeys && rootKeys.length ? [...rootKeys].sort((x, y) => x.time - y.time) : null
  a.editMeshes = animData && hasKeys(animData.meshes) ? sortTracks(animData.meshes) : null
  a.editMorphs = animData && hasMorphKeys(animData.morphs) ? sortMorphTracks(animData.morphs) : null
  a.editCameras = animData && hasKeys(animData.cameras) ? sortTracks(animData.cameras) : null
  a.editLights = animData && hasKeys(animData.lights) ? sortTracks(animData.lights) : null
  const cuts = animData && animData.cuts
  a.editCuts = cuts && cuts.length ? [...cuts].sort((x, y) => x.time - y.time) : null

  // Remember where the driven parts/morphs/cameras sit now, so Stop puts
  // them back.
  a.meshRest = a.editMeshes ? getMeshPlaybackSnapshot() : null
  a.morphRest = a.editMorphs ? getMorphPlaybackSnapshot(a.editMorphs) : null
  a.camerasRest = a.editCameras ? getCamerasPlaybackSnapshot() : null
  a.lightsRest = a.editLights ? getLightsPlaybackSnapshot() : null
  // Remember which camera (if any) the user was looking through before the
  // cuts take over, so Stop returns to their view.
  if (a.editCuts && !a.hasViewRest) {
    a.viewRest = a.refs.getViewCameraId ? a.refs.getViewCameraId() : null
    a.hasViewRest = true
    a.lastCut = undefined
  }
}

// Root-travel tracks for the AnimationMixer's own root object (an unqualified
// ".position"/".quaternion" name binds to a.model.root — see buildEditClip).
function makeRootTracks(root) {
  const sorted = expandEasedKeys([...root].sort((x, y) => x.time - y.time))
  const times = sorted.map((k) => k.time)
  const posValues = []
  const quatValues = []
  for (const k of sorted) {
    posValues.push(k.pos[0], k.pos[1], k.pos[2])
    quatValues.push(k.quat[0], k.quat[1], k.quat[2], k.quat[3])
  }
  return [
    new THREE.VectorKeyframeTrack('.position', times, posValues),
    new THREE.QuaternionKeyframeTrack('.quaternion', times, quatValues),
  ]
}

// A clip made with "Save as clip" carries a COPY of the position keys baked
// into its own tracks (clipFromTracks), on top of the live animData.root
// overlay the panel edits. Deleting/moving a position key only touched the
// overlay, so once the overlay was empty the stale baked copy took over again
// and playback kept following the deleted keys. Keep the baked copy in step
// with the keys instead (and keep the playhead/loop/speed untouched).
function rebakeClipRoot(keys) {
  const clip = a.sourceClip || a.clip
  if (!clip || !clip.rootFromKeys || !a.mixer || !a.action) return
  inPlaceClipCache.delete(clip)
  const { time, paused, timeScale, clampWhenFinished, loop } = a.action
  clip.tracks = clip.tracks.filter((t) => t.name !== '.position' && t.name !== '.quaternion')
  if (keys && keys.length) clip.tracks.push(...makeRootTracks(keys))
  const playbackClip = a.inPlace ? getInPlaceClip(clip) : clip
  if (a.clip !== clip) a.mixer.uncacheClip(a.clip)
  a.mixer.uncacheClip(clip)
  const action = a.mixer.clipAction(playbackClip)
  action.reset()
  action.setLoop(loop, Infinity)
  action.clampWhenFinished = clampWhenFinished
  action.timeScale = timeScale
  action.play()
  action.time = time
  action.paused = paused
  a.action = action
  a.clip = playbackClip
  a.sourceClip = clip
  a.mixer.update(0)
}

// Refresh only the separately-authored character placement keys while the
// active clip is running. This lets auto-keying update root motion without
// rebuilding or interrupting the pose animation.
export function updateRootMotionTrack(keys) {
  a.editRoot = keys && keys.length ? [...keys].sort((x, y) => x.time - y.time) : null
  if (!a.model || !a.action) return
  rebakeClipRoot(keys)
  if (a.editRoot) {
    sampleRoot(a.action.time)
  } else if (a.rootRest) {
    a.model.root.position.fromArray(a.rootRest.pos)
    a.model.root.quaternion.fromArray(a.rootRest.quat)
  }
  a.refs.requestRender()
}

export function selectEdit(animData, duration, opts = {}) {
  // Drop the previous in-app clip's cached action so rebuilds don't accumulate.
  if (a.editClip && a.mixer) a.mixer.uncacheClip(a.editClip)
  const held = heldPoses(perChar.get(activeId), animData.tracks, animData.root).tracks
  const clip = buildEditClip(animData.tracks || {}, duration, animData.morphs || {}, null, held)
  a.editClip = clip
  setupOverlayTracks(animData)
  activate(clip, opts)
  return clip.duration
}

// Apply the camera cut in effect at time t: the view switches to the camera of
// the latest cut at or before t; before the first cut it shows the pre-play
// view. Only pushes a change when the target actually differs. Skipped during
// normal Play unless the user has opted in (store.followCameraCuts) or the
// Export panel has forced cuts on for a recording/preview.
function sampleCuts(t) {
  if (!a.editCuts || !a.refs.onCameraCut) return
  const follow = forceCameraCuts || !a.refs.getFollowCameraCuts || a.refs.getFollowCameraCuts()
  if (!follow) return
  let cut = null
  for (const k of a.editCuts) {
    if (k.time <= t + 1e-6) cut = k
    else break
  }
  const target = cut ? cut.camera : null // null = the pre-play view
  if (target === a.lastCut) return
  a.lastCut = target
  a.refs.onCameraCut(target, a.viewRest)
}

function hasKeys(tracks) {
  return tracks && Object.values(tracks).some((keys) => keys && keys.length)
}

function hasMorphKeys(tracks) {
  return tracks && Object.values(tracks).some((byName) => byName && Object.values(byName).some((keys) => keys && keys.length))
}

function sortTracks(tracks) {
  const out = {}
  for (const [key, keys] of Object.entries(tracks)) {
    if (keys && keys.length) out[key] = [...keys].sort((x, y) => x.time - y.time)
  }
  return out
}

function sortMorphTracks(tracks) {
  const out = {}
  for (const [meshIndex, byName] of Object.entries(tracks || {})) {
    const sortedByName = {}
    for (const [morphName, keys] of Object.entries(byName || {})) {
      if (keys && keys.length) sortedByName[morphName] = [...keys].sort((x, y) => x.time - y.time)
    }
    if (Object.keys(sortedByName).length) out[meshIndex] = sortedByName
  }
  return out
}

function sampleMorphTracks(tracks, t) {
  if (!tracks) return
  for (const [meshIndex, byName] of Object.entries(tracks)) {
    const mesh = a.model?.meshes?.[Number(meshIndex)]
    if (!mesh?.morphTargetDictionary || !mesh.morphTargetInfluences) continue
    for (const [morphName, keys] of Object.entries(byName)) {
      if (!keys || keys.length === 0) continue
      const index = mesh.morphTargetDictionary[morphName]
      if (index == null) continue
      applyMorphKey(mesh, index, keys, t)
    }
    // NOTE: do not call mesh.updateMorphTargets() here — in three.js that
    // rebuilds morphTargetInfluences/morphTargetDictionary from scratch
    // (all-zero), which would wipe out the values just set above. The
    // renderer picks up in-place array mutations on its own.
  }
}

function applyMorphKey(mesh, index, keys, t) {
  if (!mesh.morphTargetInfluences) return
  if (t <= keys[0].time) {
    mesh.morphTargetInfluences[index] = keys[0].value
    return
  }
  const last = keys[keys.length - 1]
  if (t >= last.time) {
    mesh.morphTargetInfluences[index] = last.value
    return
  }
  let i = 0
  while (i < keys.length - 1 && keys[i + 1].time < t) i++
  const k0 = keys[i]
  const k1 = keys[i + 1]
  const span = k1.time - k0.time
  const f = span > 0 ? easeAt(k0.ease, (t - k0.time) / span) : 0
  mesh.morphTargetInfluences[index] = k0.value + (k1.value - k0.value) * f
}

function getMorphPlaybackSnapshot(tracks) {
  if (!tracks) return null
  const snap = []
  for (const [meshIndex, byName] of Object.entries(tracks)) {
    const mesh = a.model?.meshes?.[Number(meshIndex)]
    if (!mesh?.morphTargetDictionary || !mesh.morphTargetInfluences) continue
    const values = {}
    for (const [morphName] of Object.entries(byName)) {
      const index = mesh.morphTargetDictionary[morphName]
      if (index == null) continue
      values[morphName] = mesh.morphTargetInfluences[index]
    }
    if (Object.keys(values).length) snap.push({ mesh, values })
  }
  return snap.length ? snap : null
}

function applyMorphPlaybackSnapshot(snap) {
  if (!snap) return
  for (const entry of snap) {
    const mesh = entry.mesh
    if (!mesh?.morphTargetDictionary || !mesh.morphTargetInfluences) continue
    for (const [morphName, value] of Object.entries(entry.values)) {
      const index = mesh.morphTargetDictionary[morphName]
      if (index == null) continue
      mesh.morphTargetInfluences[index] = value
    }
    // (see note in sampleMorphTracks — no updateMorphTargets() call here either)
  }
}

// --- Transport ---------------------------------------------------------------

export function play() {
  if (!a.action || !(a.clip?.duration > 0)) {
    if (a.action) a.action.paused = true
    return false
  }
  a.refs.suspendPosing()
  a.action.paused = false
  a.refs.setContinuousRender(true)
  return true
}

// True if the active character has an armed (playing or paused) action — lets
// callers tell "paused, can resume" apart from "stopped, must re-arm".
export function hasActiveAction() {
  return !!a.action
}

export function getAnimationPlaybackSnapshot() {
  return {
    activeId,
    entries: new Map(
      [...perChar].map(([id, entry]) => [
        id,
        { hasAction: !!entry.action, time: entry.action?.time || 0, paused: entry.action?.paused !== false },
      ]),
    ),
  }
}

export function restoreAnimationPlaybackSnapshot(snapshot) {
  if (!snapshot) return
  for (const [id, entry] of perChar) {
    activeId = id
    const saved = snapshot.entries.get(id)
    if (!saved?.hasAction) {
      if (entry.action) stop()
      continue
    }
    if (!entry.action) continue
    scrub(saved.time)
    if (saved.paused) pause()
    else play()
  }
  activeId = snapshot.activeId
}

export function pause() {
  if (!a.action) return
  a.action.paused = true
  if (!anyPlaying()) {
    a.refs.setContinuousRender(false)
    // Only actually paused (not another clip still playing): hand control
    // back to posing/mesh-edit so parts/bones can be clicked in the frozen
    // pose, same as stop() does. This doesn't touch the current pose —
    // resumePosing()/resumeMeshEdit() just clear the "ignore picks" flag.
    a.refs.resumePosing()
  }
  a.refs.requestRender()
}

// Stop playback, return the rig to its rest pose + pre-play placement, and hand
// control back to posing.
export function stop() {
  const wasActive = !!a.clip // read before it is cleared below
  if (a.mixer) a.mixer.stopAllAction()
  a.action = null
  a.clip = null
  a.sourceClip = null
  a.inPlace = false
  if (!anyPlaying()) a.refs.setContinuousRender(false)
  restoreRest()
  // Stop shows the REST: rest pose and the character's home placement, never frame 0. Frame 0 is a frame like
  // any other — showing its position key here made a turn keyed on frame 0 look like a change to the rest.
  // Remember the placement (and what Stop left on screen) so anything done while stopped can tell a hand move,
  // which belongs in a key, from the home placement (see keyCharacterPosition and activate). Only when
  // something was actually running — pressing Stop again must not snap a character the person has since moved.
  const placement = a.rootRest ? { pos: [...a.rootRest.pos], quat: [...a.rootRest.quat] } : null
  restoreRootRest()
  if (wasActive) {
    a.stopRest = null
    a.stopShown = null
    if (placement && a.model) {
      a.stopRest = placement
      a.stopShown = { pos: a.model.root.position.toArray(), quat: a.model.root.quaternion.toArray() }
    }
  }
  applyMeshPlaybackSnapshot(a.meshRest)
  a.meshRest = null
  applyMorphPlaybackSnapshot(a.morphRest)
  a.morphRest = null
  applyCamerasPlaybackSnapshot(a.camerasRest)
  a.camerasRest = null
  applyLightsPlaybackSnapshot(a.lightsRest)
  a.lightsRest = null
  if (a.hasViewRest) {
    // Glide back to the pre-play view instead of snapping — cuts got here
    // smoothly, so leaving them the same way keeps Stop from looking like a
    // jump-cut of its own.
    if (a.refs.transitionViewCameraId) a.refs.transitionViewCameraId(a.viewRest)
    else if (a.refs.setViewCameraId) a.refs.setViewCameraId(a.viewRest)
    a.viewRest = null
    a.hasViewRest = false
    a.lastCut = undefined
  }
  a.refs.resumePosing()
  a.refs.onTime(0)
  a.refs.requestRender()
}

export function setLoop(loop) {
  if (!a.action) return
  const repeat = loop && !!(a.clip?.duration > 0)
  a.action.setLoop(repeat ? THREE.LoopRepeat : THREE.LoopOnce, Infinity)
  a.action.clampWhenFinished = !repeat
}

export function setSpeed(speed) {
  if (a.action) a.action.timeScale = speed
}

// Jump to an absolute time and apply that single frame (works paused or stopped).
// Current clip's length in seconds (0 if nothing's loaded) — used by the cloth
// modifier to know how far to bake a physics timeline across.
export function getClipDuration() {
  return a.clip ? a.clip.duration : 0
}

// Current playhead time in seconds.
export function getCurrentTime() {
  return a.action ? a.action.time : 0
}

// A whole-pose/position key captures every bone, but it must not create a
// character-root key unless the character itself was actually moved. Otherwise
// an unchanged, single root value can replace the clip's travel after that
// moment and make the character jump or stick there.
export function shouldKeyRootPlacement(pos, quat, time, animData = null, clipName = null) {
  if (!a.model || !Array.isArray(pos) || !Array.isArray(quat)) return true
  const rootKeys = animData?.root || []
  const expected = new THREE.Object3D()
  if (a.rootRest) {
    expected.position.fromArray(a.rootRest.pos)
    expected.quaternion.fromArray(a.rootRest.quat)
  } else {
    expected.position.copy(a.model.root.position)
    expected.quaternion.copy(a.model.root.quaternion)
  }

  if (rootKeys.length) {
    const sorted = [...rootKeys].sort((x, y) => x.time - y.time)
    if (time >= sorted[0].time) applyRootAt(sorted, time, expected)
  } else {
    const clip = clipName ? findClip(clipName) : a.sourceClip
    const posTrack = clip?.tracks.find((track) => track.name === '.position')
    const quatTrack = clip?.tracks.find((track) => track.name === '.quaternion')
    const boundedTime = Math.max(0, Math.min(time, clip?.duration || 0))
    if (posTrack) expected.position.fromArray(posTrack.createInterpolant().evaluate(boundedTime))
    if (quatTrack) expected.quaternion.fromArray(quatTrack.createInterpolant().evaluate(boundedTime))
  }

  const expectedPos = expected.position.toArray()
  const moved = pos.some((value, axis) => Math.abs(value - expectedPos[axis]) > 1e-5)
  const expectedQuat = expected.quaternion.toArray()
  const turned = Math.abs(new THREE.Quaternion().fromArray(quat).dot(new THREE.Quaternion().fromArray(expectedQuat))) < 1 - 1e-5
  return moved || turned
}

// What the character looks like on screen right now, read straight off the rig:
// every bone's local rotation/position plus where the whole model stands. The
// Key position flow reads this before it re-arms anything.
export function captureLivePose() {
  return (a.model?.bones || []).map((bone) => ({
    name: bone.name,
    quat: bone.quaternion.toArray(),
    pos: bone.position.toArray(),
  }))
}

export function captureRootPlacement() {
  if (!a.model) return null
  return { pos: a.model.root.position.toArray(), quat: a.model.root.quaternion.toArray() }
}

// The bone's own rest-pose local position (null when unknown).
export function getRestBonePosition(name) {
  const bone = a.model?.bones?.find((item) => item.name === name)
  const rest = bone && a.restPos?.get(bone)
  return rest ? rest.toArray() : null
}

// Where the model stands before any clip or key moves it.
export function setRootPlacement(placement) {
  if (!a.model || !placement) return
  a.model.root.position.fromArray(placement.pos)
  a.model.root.quaternion.fromArray(placement.quat)
  a.model.root.updateMatrixWorld(true)
}

export function getRootRestPlacement() {
  return a.rootRest ? { pos: [...a.rootRest.pos], quat: [...a.rootRest.quat] } : null
}

// The character's home placement (where it stands before any position key reaches it), whatever frame is on
// screen: the armed timeline's rest, or, while stopped and not moved since, the rest Stop remembered. Null when
// nothing is known beyond where the model stands now. Saving uses this, so a project saved (or auto-saved for
// crash recovery) while parked on a turned frame does not reopen with that frame's turn as the rest.
export function getHomePlacement(id = activeId) {
  const e = perChar.get(id)
  if (!e) return null
  const copy = (p) => ({ pos: [...p.pos], quat: [...p.quat] })
  if (e.rootRest) return copy(e.rootRest)
  if (!e.action && e.stopRest && e.stopShown && e.model) {
    const current = { pos: e.model.root.position.toArray(), quat: e.model.root.quaternion.toArray() }
    if (sameRootPlacement(current, e.stopShown)) return copy(e.stopRest)
  }
  return null
}

// While stopped: the home placement Stop remembered and what it left on screen ({ rest, shown }), or null when
// there is nothing armed to have stopped (a freshly loaded character, or something is armed right now).
export function getStoppedPlacement() {
  if (a.action || !a.stopRest || !a.stopShown) return null
  return { rest: { pos: [...a.stopRest.pos], quat: [...a.stopRest.quat] }, shown: { pos: [...a.stopShown.pos], quat: [...a.stopShown.quat] } }
}

// After keying a hand move made while stopped: the move now lives in a key, so the next arm must not take the
// moved placement as the new home. Treat where the character stands now as "where Stop left it".
export function keepStoppedHome() {
  if (a.action || !a.stopRest || !a.model) return
  a.stopShown = { pos: a.model.root.position.toArray(), quat: a.model.root.quaternion.toArray() }
}

// The bone's own rest-pose local rotation (null when unknown).
export function getRestBoneQuat(name) {
  const bone = a.model?.bones?.find((item) => item.name === name)
  const rest = bone && a.restQuats?.get(bone)
  return rest ? rest.toArray() : null
}

// Names of the bones whose rotation the armed clip drives (empty when nothing is armed).
export function getDrivenBoneNames() {
  const names = new Set()
  for (const track of a.clip?.tracks || []) {
    let parsed
    try { parsed = THREE.PropertyBinding.parseTrackName(track.name) } catch { continue }
    if (parsed.nodeName && parsed.propertyName === 'quaternion') names.add(parsed.nodeName)
  }
  return names
}

// What the clip on screen plays at `time` with NO hand edits applied — read from the playing
// clip's own curves instead of by re-scrubbing the rig (a scrub to the same time does not
// overwrite a bone the user has moved, because the mixer only writes values that changed).
// `shown` is { pose, root } as captured off the rig; anything the clip doesn't drive keeps
// its shown value (except the model's placement, which falls back to its rest spot).
export function sampleDisplayedReference(time, shown) {
  if (!a.model || !shown) return shown
  const clip = a.clip
  const t = clip ? Math.max(0, Math.min(time, clip.duration)) : time
  const bonePos = new Map()
  const boneQuat = new Map()
  let rootPos = null
  let rootQuat = null
  for (const track of clip?.tracks || []) {
    let parsed
    try { parsed = THREE.PropertyBinding.parseTrackName(track.name) } catch { continue }
    const value = track.createInterpolant().evaluate(t)
    if (!parsed.nodeName) {
      if (parsed.propertyName === 'position') rootPos = Array.from(value)
      else if (parsed.propertyName === 'quaternion') rootQuat = Array.from(value)
    } else if (parsed.propertyName === 'quaternion') boneQuat.set(parsed.nodeName, Array.from(value))
    else if (parsed.propertyName === 'position') bonePos.set(parsed.nodeName, Array.from(value))
  }
  const pose = shown.pose.map((item) => ({
    name: item.name,
    quat: boneQuat.get(item.name) || item.quat,
    pos: bonePos.get(item.name) || item.pos,
  }))

  // The character's own placement: the live position keys win, then the clip's baked ones, then rest.
  let root = null
  if (a.editRoot && a.editRoot.length) {
    const probe = new THREE.Object3D()
    applyRootAt(a.editRoot, t < a.editRoot[0].time && a.rootRest ? a.editRoot[0].time : t, probe)
    if (t < a.editRoot[0].time && a.rootRest) {
      probe.position.fromArray(a.rootRest.pos)
      probe.quaternion.fromArray(a.rootRest.quat)
    }
    root = { pos: probe.position.toArray(), quat: probe.quaternion.toArray() }
  } else if (rootPos || rootQuat) {
    const rest = a.rootRest || shown.root
    root = { pos: rootPos || rest.pos, quat: rootQuat || rest.quat }
  } else if (a.rootRest) {
    root = { pos: [...a.rootRest.pos], quat: [...a.rootRest.quat] }
  }
  if (!root) root = shown.root
  // A grounded clip re-seats the model's height after every frame; that is not a hand edit.
  if (a.sourceClip?.groundY != null && shown.root) root = { pos: [root.pos[0], shown.root.pos[1], root.pos[2]], quat: root.quat }
  return { pose, root }
}

export function scrub(t) {
  if (!a.action || !a.clip) return
  a.action.time = Math.max(0, Math.min(t, a.clip.duration))
  a.mixer.update(0) // apply bindings at the new time without advancing
  sampleRoot(a.action.time)
  if (a.editMeshes) sampleMeshTracks(a.editMeshes, a.action.time)
  if (a.editMorphs) sampleMorphTracks(a.editMorphs, a.action.time)
  if (a.sourceClip?.groundY != null) groundCharacter(a.model, a.sourceClip.groundY)
  if (a.editCameras) sampleCameraTracks(a.editCameras, a.action.time)
  if (a.editLights) sampleLightTracks(a.editLights, a.action.time)
  sampleCuts(a.action.time)
  a.refs.requestRender()
}

// --- BVH export --------------------------------------------------------------

const RAD2DEG = 180 / Math.PI
const DEG2RAD = Math.PI / 180
const _e = new THREE.Euler()
const _wp = new THREE.Vector3()
const _wq = new THREE.Quaternion()
const _wq3 = new THREE.Vector3()
const _upAxis = new THREE.Vector3()
const _identityQuat = new THREE.Quaternion()
const _pwq = new THREE.Quaternion()
const _bp = new THREE.Vector3()
const _pp = new THREE.Vector3()
const _pq = new THREE.Quaternion()

function fmtNum(n) {
  return (Math.abs(n) < 1e-9 ? 0 : n).toFixed(8)
}

// A bone's world-space rotation with any scale/reflection in its ancestor
// chain divided back out (Object3D.getWorldQuaternion decomposes matrixWorld,
// which — unlike reading .quaternion directly — resolves a negatively-scaled
// ("mirrored") parent into a proper rotation instead of silently ignoring the
// flip). BVH has no scale channels at all, so this is the only representation
// that can come out the other side undistorted.
function getWorldQuat(bone) {
  return bone.getWorldQuaternion(_wq2)
}
const _wq2 = new THREE.Quaternion()

// Interpolate the character root-motion keys at time t onto an object3D.
function applyRootAt(keys, t, obj) {
  if (t <= keys[0].time) return applyRootKey(obj, keys[0])
  if (t >= keys[keys.length - 1].time) return applyRootKey(obj, keys[keys.length - 1])
  let i = 0
  while (i < keys.length - 1 && keys[i + 1].time < t) i++
  const k0 = keys[i]
  const k1 = keys[i + 1]
  const span = k1.time - k0.time
  const f = span > 0 ? easeAt(k0.ease, (t - k0.time) / span) : 0
  obj.position.set(
    k0.pos[0] + (k1.pos[0] - k0.pos[0]) * f,
    k0.pos[1] + (k1.pos[1] - k0.pos[1]) * f,
    k0.pos[2] + (k1.pos[2] - k0.pos[2]) * f,
  )
  _qa.fromArray(k0.quat)
  _qb.fromArray(k1.quat)
  obj.quaternion.slerpQuaternions(_qa, _qb, f)
}

// Export the SELECTED animation (bone rotations + character root motion) as
// BVH text — whichever clip is chosen in the Animate panel's "Play a clip"
// dropdown (baked, imported/retargeted mocap, ragdoll bake, combined/trimmed
// clip, …), or the in-app hand-keyframed timeline when that's what's active.
//
// This looks the clip up BY NAME (store.activeClipName / store.playbackSource)
// rather than relying on whatever's currently armed on the live mixer
// (a.action/a.clip). Those get cleared by stop() the moment playback stops —
// pressing Stop, a preview finishing, navigating away and back — so a naive
// "sample whatever's currently playing" check very often finds nothing by the
// time someone actually clicks Export, and silently falls back to sampling
// animData.tracks (empty for a baked/imported clip) for the app's default
// timeline length. That produces a file whose every single frame is
// identical — a real single pose repeated N times, not a frozen mid-clip
// frame — which is exactly the original "only exports a pose" bug, just
// reintroduced by an export-time state check instead of a wrong data source.
// Looking the clip up by name sidesteps play state entirely: whatever's
// SELECTED gets exported, whether it's playing, paused, or stopped.
//
// Rotations use 'ZXY' Euler order to match our BVHLoader's channel order, so
// re-importing round-trips. Single-root skeletons only; the root joint's
// position channels carry the character's world motion.
// opts.inPlace: the clip is exported the way it plays with "remove built-in movement" on.
// opts.speed: bake a playback speed into the file (2 = twice as fast, so half as long), still at `fps` frames a
// second. Left out (or 1) the file keeps the animation's own timing.
export function exportAnimationBVH(animData, fps, duration, clipName, playbackSource, opts = {}) {
  if (!a.model || !a.model.bones || a.model.bones.length === 0) return null
  const bones = a.model.bones
  const boneSet = new Set(bones)
  const childrenOf = new Map(bones.map((b) => [b, []]))
  const roots = []
  for (const b of bones) {
    if (b.parent && boneSet.has(b.parent)) childrenOf.get(b.parent).push(b)
    else roots.push(b)
  }
  if (roots.length === 0) return null
  const rootBone = roots[0]
  const isRoot = (b) => b === rootBone

  // Resolve the real clip object by name (works regardless of whether it's
  // currently playing, paused, or stopped) — only fall back to building a
  // disposable clip from animData.tracks for genuine in-app hand-keyframing
  // with no baked/imported clip involved at all.
  const namedClip = playbackSource === 'clip' && clipName ? findClip(clipName) : null
  // Export exactly what plays: the editor's character-movement keys belong to the clip they were keyed on (see
  // overlayForClip). Layering them onto a different clip doubled its travel (forward and up/down) in the file.
  const exportData = namedClip ? overlayForClip(animData, clipName) : animData
  const sourceClip = namedClip && opts.inPlace ? getInPlaceClip(namedClip) : namedClip
  const totalDuration = sourceClip ? sourceClip.duration : duration
  if (!totalDuration || totalDuration <= 0) return null

  const savedBones = bones.map((bone) => ({
    bone, position: bone.position.clone(), quaternion: bone.quaternion.clone(), scale: bone.scale.clone(),
  }))
  const savedPos = a.model.root.position.clone()
  const savedQuat = a.model.root.quaternion.clone()
  restoreRest()
  a.model.root.updateWorldMatrix(true, true)

  const restOffsets = new Map()
  const restRotations = new Map()
  for (const b of bones) {
    if (isRoot(b)) {
      restOffsets.set(b, new THREE.Vector3())
      restRotations.set(b, getWorldQuat(b).clone())
      continue
    }
    b.getWorldPosition(_bp)
    b.parent.getWorldPosition(_pp)
    _pq.copy(getWorldQuat(b.parent)).invert()
    restOffsets.set(b, _bp.clone().sub(_pp).applyQuaternion(_pq))
    restRotations.set(b, getWorldQuat(b).clone().premultiply(_pq))
  }
  const restRootPosition = rootBone.getWorldPosition(new THREE.Vector3())

  // --- sample the animation frame by frame, on a throwaway mixer so this
  // never disturbs whatever the live a.mixer/a.action are doing ---
  const clip = sourceClip || buildEditClip(animData.tracks, duration, {}, null, heldPoses(perChar.get(activeId), animData.tracks, animData.root).tracks)
  const mixer = new THREE.AnimationMixer(a.model.root)
  const bvhAction = mixer.clipAction(clip)
  bvhAction.loop = THREE.LoopOnce // don't wrap when sampling the final frame
  bvhAction.clampWhenFinished = true
  bvhAction.play()

  const rootKeys = (exportData.root || []).slice().sort((x, y) => x.time - y.time)
  const groundData = namedClip?.groundY != null ? withClipOverlay(exportData, namedClip) : null
  const groundMeshes = hasKeys(groundData?.meshes) ? sortTracks(groundData.meshes) : null
  const groundMorphs = hasMorphKeys(groundData?.morphs) ? sortMorphTracks(groundData.morphs) : null
  const savedMeshes = groundMeshes ? getMeshPlaybackSnapshot() : null
  const savedMorphs = groundMorphs ? getMorphPlaybackSnapshot(groundMorphs) : null
  const speed = Number(opts.speed) > 0 ? Number(opts.speed) : 1
  const outDuration = totalDuration / speed
  const numFrames = Math.max(2, Math.round(outDuration * fps) + 1)
  const frameTime = outDuration / (numFrames - 1) // seconds between frames in the file
  const sampleStep = totalDuration / (numFrames - 1) // animation time between those frames
  const frames = []
  let frame0RootWorldQuat = null
  for (let f = 0; f < numFrames; f++) {
    const t = f * sampleStep
    mixer.setTime(t)
    if (rootKeys.length) applyRootAt(rootKeys, t, a.model.root)
    if (groundMeshes) sampleMeshTracks(groundMeshes, t)
    if (groundMorphs) sampleMorphTracks(groundMorphs, t)
    a.model.root.updateWorldMatrix(true, true)
    if (pinBaker) {
      pinBaker.apply(a.model, t) // locked / pinned limbs are part of what is exported
      a.model.root.updateWorldMatrix(true, true)
    }
    if (namedClip?.groundY != null) groundCharacter(a.model, namedClip.groundY)
    const rot = new Map()
    for (const b of bones) {
      // Rotation is taken relative to the bone's WORLD orientation (not its
      // raw local quaternion) — see the note above write(): this is what
      // makes the root joint's facing correct when the model has a wrapper
      // node above the skeleton (a common "Armature" node carrying a Z-up ->
      // Y-up correction, or similar), and what keeps any bone whose parent
      // chain includes a mirrored/negatively-scaled node (a common way rigs
      // build a symmetric left/right pair) from coming out twisted — BVH has
      // no scale channels, so the only faithful thing to export is each
      // bone's rotation relative to its parent's actual WORLD orientation.
      _wq.copy(getWorldQuat(b))
      if (!isRoot(b)) {
        _pwq.copy(getWorldQuat(b.parent)).invert()
        _wq.premultiply(_pwq)
      } else if (f === 0) {
        frame0RootWorldQuat = _wq.clone()
      }
      _e.setFromQuaternion(_wq, 'ZXY')
      rot.set(b, [_e.z * RAD2DEG, _e.x * RAD2DEG, _e.y * RAD2DEG])
    }
    rootBone.getWorldPosition(_wp)
    frames.push({ rot, rootPos: [_wp.x, _wp.y, _wp.z] })
  }

  const yawCancel = new THREE.Quaternion()
  if (frame0RootWorldQuat) {
    const fwd = _wq3.set(0, 0, 1).applyQuaternion(frame0RootWorldQuat)
    if (Math.abs(fwd.y) < 0.9) {
      yawCancel.setFromAxisAngle(_upAxis.set(0, 1, 0), -Math.atan2(fwd.x, fwd.z))
    }
  }
  if (!yawCancel.equals(_identityQuat)) {
    for (const fr of frames) {
      const rr = fr.rot.get(rootBone)
      _e.set(rr[1] * DEG2RAD, rr[2] * DEG2RAD, rr[0] * DEG2RAD, 'ZXY')
      _wq.setFromEuler(_e).premultiply(yawCancel)
      _e.setFromQuaternion(_wq, 'ZXY')
      fr.rot.set(rootBone, [_e.z * RAD2DEG, _e.x * RAD2DEG, _e.y * RAD2DEG])
      // The root's translation is likewise a world-space quantity; rotate it
      // by the same correction so position and rotation stay consistent.
      const rp = fr.rootPos
      _wp.set(rp[0], rp[1], rp[2]).applyQuaternion(yawCancel)
      fr.rootPos = [_wp.x, _wp.y, _wp.z]
    }
  }

  // --- put everything back exactly how it was before export ---
  mixer.stopAllAction()
  mixer.uncacheClip(clip)
  for (const { bone, position, quaternion, scale } of savedBones) {
    bone.position.copy(position)
    bone.quaternion.copy(quaternion)
    bone.scale.copy(scale)
  }
  a.model.root.position.copy(savedPos)
  a.model.root.quaternion.copy(savedQuat)
  applyMeshPlaybackSnapshot(savedMeshes)
  applyMorphPlaybackSnapshot(savedMorphs)
  a.model.root.updateMatrixWorld(true)

  // --- write HIERARCHY (rest offsets), collecting the channel order ---
  const order = []
  let out = 'HIERARCHY\n'
  const write = (bone, depth) => {
    const pad = '\t'.repeat(depth)
    out += `${pad}${isRoot(bone) ? 'ROOT' : 'JOINT'} ${bone.name || 'bone'}\n${pad}{\n`
    const off = restOffsets.get(bone)
    out += `${pad}\tOFFSET ${fmtNum(off.x)} ${fmtNum(off.y)} ${fmtNum(off.z)}\n`
    out += isRoot(bone)
      ? `${pad}\tCHANNELS 6 Xposition Yposition Zposition Zrotation Xrotation Yrotation\n`
      : `${pad}\tCHANNELS 3 Zrotation Xrotation Yrotation\n`
    order.push(bone)
    const kids = childrenOf.get(bone)
    if (kids.length === 0) {
      const L = off.length() || 0.1
      out += `${pad}\tEnd Site\n${pad}\t{\n${pad}\t\tOFFSET 0 ${fmtNum(L)} 0\n${pad}\t}\n`
    } else {
      for (const k of kids) write(k, depth + 1)
    }
    out += `${pad}}\n`
  }
  write(rootBone, 0)

  // --- write MOTION (channel values per frame, in the same order) ---
  out += `MOTION\nFrames: ${numFrames}\nFrame Time: ${frameTime.toFixed(9)}\n`
  for (const fr of frames) {
    const parts = []
    for (const b of order) {
      if (isRoot(b)) parts.push(fmtNum(fr.rootPos[0]), fmtNum(fr.rootPos[1]), fmtNum(fr.rootPos[2]))
      const r = fr.rot.get(b)
      parts.push(fmtNum(r[0]), fmtNum(r[1]), fmtNum(r[2]))
    }
    out += parts.join(' ') + '\n'
  }
  // BVH has no rest-rotation fields. Keep the reference pose after the motion
  // so ordinary BVH readers can still play the unchanged frame data.
  const rest = {
    root: restRootPosition.applyQuaternion(yawCancel).toArray(),
    rotations: order.map((b) => {
      const q = restRotations.get(b).clone()
      if (isRoot(b)) q.premultiply(yawCancel)
      return q.toArray()
    }),
  }
  out += `# AnimareRestPose ${JSON.stringify(rest)}\n`
  return out
}

// --- internals ---------------------------------------------------------------

// Every clip a loaded character has, in list order: [{ name, duration, inPlace }]. inPlace is the clip's own saved
// "remove built-in movement" choice.
export function getCharacterClips(id) {
  const e = perChar.get(id)
  if (!e) return []
  return [...(e.bakedClips || []), ...(e.importedClips || [])].map((c) => ({
    name: c.name, duration: c.duration, inPlace: c.savedInPlace === true,
  }))
}

// Play one animation of ANY loaded character on a throwaway mixer and record where everything is on each frame, for
// the FBX / Unity export. Like exportAnimationBVH it works from the SELECTED animation, not from what is
// armed or playing, and puts the character back exactly as it was. The recorded animation is what plays in the
// app: position keys, shape keys, locked limbs and "remove built-in movement" included.
//
// spec: { source: 'clip' | 'edit', clipName, animData, duration, inPlace, meshTracks }
//   meshTracks: also play keyed parts. Only possible for the character being edited (see updateAnimation).
// → { frames, duration, home, nodes, matrices, morphs } or null when there is nothing to play:
//   home      where the character stands before any key moves it: { pos, quat }
//   nodes     every object below the root; matrices: Float32Array, 16 per node per frame, relative to `home`
//   morphs    Map(mesh -> Float32Array of all its shape-key values per frame)
export function sampleCharacterAnimation(id, spec, fps) {
  if (!perChar.has(id)) return null
  const uiActiveId = activeId
  activeId = id
  try {
    const model = a.model
    if (!model || !model.bones || !model.bones.length) return null
    const named = spec.source === 'clip' ? findClip(spec.clipName) : null
    if (spec.source === 'clip' && !named) return null
    const data = named ? withClipOverlay(overlayForClip(spec.animData, spec.clipName), named) : spec.animData
    const clip = named ? (spec.inPlace ? getInPlaceClip(named) : named)
      : buildEditClip(spec.animData?.tracks || {}, spec.duration, {}, null, heldPoses(perChar.get(id), spec.animData?.tracks, spec.animData?.root).tracks)
    const duration = named ? clip.duration : spec.duration
    if (!(duration > 0)) return null

    const root = model.root
    const nodes = []
    root.traverse((n) => { if (n !== root) nodes.push(n) })
    const morphMeshes = nodes.filter((n) => n.isMesh && n.morphTargetInfluences && n.morphTargetInfluences.length)
    const saved = [root, ...nodes].map((n) => ({ n, p: n.position.clone(), q: n.quaternion.clone(), s: n.scale.clone() }))
    const savedMorphs = morphMeshes.map((n) => [...n.morphTargetInfluences])
    const home = getHomePlacement() || captureRootPlacement()
    const rootKeys = sortedRootKeys(data?.root)
    const meshTracks = spec.meshTracks && hasKeys(data?.meshes) ? sortTracks(data.meshes) : null
    const morphTracks = hasMorphKeys(data?.morphs) ? sortMorphTracks(data.morphs) : null

    const frames = Math.max(2, Math.round(duration * fps) + 1)
    const matrices = new Float32Array(frames * nodes.length * 16)
    const morphs = new Map(morphMeshes.map((n) => [n, new Float32Array(frames * n.morphTargetInfluences.length)]))
    const mixer = new THREE.AnimationMixer(root)
    try {
      setRootPlacement(home)
      restoreRest()
      const toHome = new THREE.Matrix4()
        .compose(new THREE.Vector3(...home.pos), new THREE.Quaternion(...home.quat), new THREE.Vector3(1, 1, 1))
        .invert()
      const action = mixer.clipAction(clip)
      action.setLoop(THREE.LoopOnce)
      action.clampWhenFinished = true
      action.play()
      const m = new THREE.Matrix4()
      for (let f = 0; f < frames; f++) {
        const t = Math.min(duration, f / fps)
        mixer.setTime(t)
        if (rootKeys.length) applyRootAt(rootKeys, t, root)
        if (meshTracks) sampleMeshTracks(meshTracks, t)
        if (morphTracks) sampleMorphTracks(morphTracks, t)
        root.updateWorldMatrix(true, true)
        if (pinBaker) {
          pinBaker.apply(model, t)
          root.updateWorldMatrix(true, true)
        }
        if (named && named.groundY != null) groundCharacter(model, named.groundY)
        for (let i = 0; i < nodes.length; i++) {
          m.multiplyMatrices(toHome, nodes[i].matrixWorld).toArray(matrices, (f * nodes.length + i) * 16)
        }
        for (const [mesh, out] of morphs) out.set(mesh.morphTargetInfluences, f * mesh.morphTargetInfluences.length)
      }
    } finally {
      mixer.stopAllAction()
      mixer.uncacheRoot(root)
      for (const { n, p, q, s } of saved) {
        n.position.copy(p)
        n.quaternion.copy(q)
        n.scale.copy(s)
      }
      morphMeshes.forEach((n, i) => n.morphTargetInfluences.splice(0, savedMorphs[i].length, ...savedMorphs[i]))
      root.updateMatrixWorld(true)
    }
    return { frames, duration, home, nodes, matrices, morphs }
  } finally {
    activeId = uiActiveId
  }
}

// Where the active character's playhead is, for the motion path. Null while nothing is armed (Stop shows the rest
// pose, which is not a frame).
export function getMotionPathMoment() {
  if (!a.model || !a.action || !(a.clip?.duration > 0)) return null
  return { time: a.action.time, duration: a.clip.duration }
}

// Pose the active character as the armed animation has it at each moment ({ time }), call draw(moment, root, meshes),
// then put everything back exactly as it was. Synchronous: nothing else ever sees these poses.
export function withActiveCharacterPoses(moments, draw) {
  if (!getMotionPathMoment()) return
  const model = a.model
  const root = model.root
  const nodes = []
  root.traverse((n) => nodes.push(n))
  const saved = nodes.map((n) => ({
    n, p: n.position.clone(), q: n.quaternion.clone(), s: n.scale.clone(), morphs: n.morphTargetInfluences?.slice(),
  }))
  // A throwaway mixer: the live one only writes values that changed, so moving its playhead and back could drop an
  // edit that has not been keyed yet.
  const mixer = new THREE.AnimationMixer(root)
  try {
    // Bones the animation doesn't drive stay as they are on screen, as they would while playing.
    if (a.rootRest) applyRootKey(root, a.rootRest)
    const action = mixer.clipAction(a.clip)
    action.setLoop(THREE.LoopOnce)
    action.clampWhenFinished = true
    action.play()
    for (const moment of moments) {
      const t = moment.time
      mixer.setTime(t)
      sampleRoot(t)
      if (a.editMeshes) sampleMeshTracks(a.editMeshes, t)
      if (a.editMorphs) sampleMorphTracks(a.editMorphs, t)
      root.updateWorldMatrix(true, true)
      if (pinBaker) {
        pinBaker.apply(model, t)
        root.updateWorldMatrix(true, true)
      }
      if (a.sourceClip?.groundY != null) groundCharacter(model, a.sourceClip.groundY)
      draw(moment, root, model.meshes || [])
    }
  } finally {
    mixer.stopAllAction()
    mixer.uncacheRoot(root)
    for (const { n, p, q, s, morphs } of saved) {
      n.position.copy(p)
      n.quaternion.copy(q)
      n.scale.copy(s)
      if (morphs) morphs.forEach((v, i) => { n.morphTargetInfluences[i] = v })
    }
    root.updateMatrixWorld(true)
  }
}

function sortedRootKeys(keys) {
  return (keys || []).slice().sort((x, y) => x.time - y.time)
}

// The home placement of any loaded character (see getHomePlacement), or where it stands now.
export function getCharacterHome(id) {
  const uiActiveId = activeId
  activeId = id
  try {
    return getHomePlacement() || captureRootPlacement()
  } finally {
    activeId = uiActiveId
  }
}

// Duration of a named clip on ANY loaded character (not just the active one),
// 0 if that character has no such clip. Read-only: the all-animation
// timeline uses it to size itself without switching the active character.
export function getCharacterClipDuration(id, name) {
  const e = perChar.get(id)
  if (!e || !name) return 0
  const c = (e.bakedClips || []).find((x) => x.name === name) || (e.importedClips || []).find((x) => x.name === name)
  return c ? c.duration : 0
}

// Exported read-only: Motion Tidy resolves "the active character's clip
// named X" the same way every other by-name clip operation (trimClip,
// mirrorClip, combineClips...) already does internally.
export function findClip(name) {
  return a.bakedClips.find((c) => c.name === name) || a.importedClips.find((c) => c.name === name)
}

// Find a bone's opposite-side counterpart by the common L/R naming schemes
// (Left/Right words, .L/.R, _l/_r, l_/r_ affixes). Returns a name present in
// `names`, or null for centre bones. Mirrors posing.js's own mirrorBoneName —
// duplicated here (rather than imported) so this module doesn't depend on
// whichever model posing.js currently has bound, since clip mirroring can run
// on any loaded character, active-for-posing or not.
const MIRROR_SIDE_PATTERNS = [
  [/Left/g, 'Right'],
  [/Right/g, 'Left'],
  [/left/g, 'right'],
  [/right/g, 'left'],
  [/LEFT/g, 'RIGHT'],
  [/RIGHT/g, 'LEFT'],
  [/([._-])L($|[._-])/g, '$1R$2'],
  [/([._-])R($|[._-])/g, '$1L$2'],
  [/([._-])l($|[._-])/g, '$1r$2'],
  [/([._-])r($|[._-])/g, '$1l$2'],
  [/^L([._-])/, 'R$1'],
  [/^R([._-])/, 'L$1'],
  [/^l([._-])/, 'r$1'],
  [/^r([._-])/, 'l$1'],
]

function mirrorBoneName(name, names) {
  for (const [re, sub] of MIRROR_SIDE_PATTERNS) {
    re.lastIndex = 0
    const swapped = name.replace(re, sub)
    if (swapped !== name && names.has(swapped)) return swapped
  }
  return null
}

function quatClose(x, y) {
  return (
    Math.abs(x[0] - y[0]) < 1e-4 &&
    Math.abs(x[1] - y[1]) < 1e-4 &&
    Math.abs(x[2] - y[2]) < 1e-4 &&
    Math.abs(x[3] - y[3]) < 1e-4
  )
}

function posClose(x, y) {
  if (!x || !y) return true
  return Math.abs(x[0] - y[0]) < 1e-5 && Math.abs(x[1] - y[1]) < 1e-5 && Math.abs(x[2] - y[2]) < 1e-5
}

// Sample the character root-motion keyframes at time t and drive model.root.
function sampleRoot(t) {
  const keys = a.editRoot
  if (!keys || keys.length === 0 || !a.model) return
  const root = a.model.root
  if (t < keys[0].time && a.rootRest) {
    root.position.fromArray(a.rootRest.pos)
    root.quaternion.fromArray(a.rootRest.quat)
    return
  }
  if (t <= keys[0].time) return applyRootKey(root, keys[0])
  if (t >= keys[keys.length - 1].time) return applyRootKey(root, keys[keys.length - 1])
  let i = 0
  while (i < keys.length - 1 && keys[i + 1].time < t) i++
  const k0 = keys[i]
  const k1 = keys[i + 1]
  const span = k1.time - k0.time
  const f = span > 0 ? easeAt(k0.ease, (t - k0.time) / span) : 0
  root.position.set(
    k0.pos[0] + (k1.pos[0] - k0.pos[0]) * f,
    k0.pos[1] + (k1.pos[1] - k0.pos[1]) * f,
    k0.pos[2] + (k1.pos[2] - k0.pos[2]) * f,
  )
  _qa.fromArray(k0.quat)
  _qb.fromArray(k1.quat)
  root.quaternion.slerpQuaternions(_qa, _qb, f)
}

function applyRootKey(root, k) {
  root.position.fromArray(k.pos)
  root.quaternion.fromArray(k.quat)
}

function sameRootPlacement(x, y) {
  const close = (p, q) => p.length === q.length && p.every((v, i) => Math.abs(v - q[i]) < 1e-9)
  return close(x.pos, y.pos) && close(x.quat, y.quat)
}

function restoreRootRest() {
  if (a.rootRest && a.model) {
    a.model.root.position.fromArray(a.rootRest.pos)
    a.model.root.quaternion.fromArray(a.rootRest.quat)
  }
  a.rootRest = null
}

function activate(clip, opts, sourceClip = clip) {
  if (!a.mixer) return
  a.mixer.stopAllAction()
  a.clip = clip
  a.sourceClip = sourceClip
  a.inPlace = !!opts.inPlace
  // Keep the original placement when rebuilding/reselecting an active
  // timeline; otherwise a scrubbed root key becomes the new "rest" position.
  if (a.model && !a.rootRest) {
    const current = { pos: a.model.root.position.toArray(), quat: a.model.root.quaternion.toArray() }
    // Right after Stop the root sits on the previous clip's first position key. Unless the person has
    // moved the character since, that is not its home — the placement from before is.
    const stillWhereStopLeftIt = a.stopShown && sameRootPlacement(current, a.stopShown)
    a.rootRest = stillWhereStopLeftIt && a.stopRest ? a.stopRest : current
    if (a.rootRest !== current) {
      a.model.root.position.fromArray(a.rootRest.pos)
      a.model.root.quaternion.fromArray(a.rootRest.quat)
    }
    a.stopRest = null
    a.stopShown = null
  }
  const action = a.mixer.clipAction(clip)
  action.reset()
  const repeat = opts.loop && clip.duration > 0
  action.setLoop(repeat ? THREE.LoopRepeat : THREE.LoopOnce, Infinity)
  action.clampWhenFinished = !repeat
  action.timeScale = opts.speed ?? 1
  action.paused = true
  action.play() // activate so the mixer evaluates it (stays put while paused)
  a.action = action
  // Arming leaves the action PAUSED, and a paused timeline is one you can pose
  // on (pause() hands control back for the same reason) — so posing only steps
  // aside while something is actually playing. Suspending here left the gizmo
  // gone after keying a position, New animation, scrubbing from Stop, etc.,
  // because those paths just flag the UI "paused" without ever resuming.
  if (anyPlaying()) a.refs.suspendPosing()
  else a.refs.resumePosing()
  a.mixer.update(0) // show frame 0
  if (sourceClip?.groundY != null) {
    sampleRoot(0)
    if (a.editMeshes) sampleMeshTracks(a.editMeshes, 0)
    if (a.editMorphs) sampleMorphTracks(a.editMorphs, 0)
    groundCharacter(a.model, sourceClip.groundY)
  }
  a.refs.onTime(0)
  a.refs.requestRender()
}

// Exported read-only: Motion Tidy's pipeline builds its tidied/looped result
// the same way trimClip/mirrorClip/combineClips do (tracks -> clip ->
// addGeneratedClip), instead of duplicating AnimationClip construction.
// `held`: joints that play other keys than their own (see heldPoses).
export function buildEditClip(tracks, duration, morphs = {}, root = null, held = {}) {
  const kfTracks = []
  // Model-root travel (see clipFromTracks above): an unqualified track name
  // (no node path, just ".position"/".quaternion") binds directly to the
  // AnimationMixer's root object — which is always a.model.root for every
  // mixer this app creates — rather than to any particular bone. That's what
  // lets this ride along in a perfectly normal, serializable AnimationClip
  // instead of needing the separate live "root" overlay to be present.
  if (root && root.length) kfTracks.push(...makeRootTracks(root))
  for (const [name, keys] of Object.entries(tracks)) {
    if (!keys || keys.length === 0) continue
    const byTime = [...keys].sort((x, y) => x.time - y.time)
    kfTracks.push(quatTrackFromKeys(name, held[name] || expandEasedKeys(byTime)))

    // Most bones only rotate, so a position track would just be redundant,
    // unchanging keyframes at the bind pose — skip it. Bones that actually
    // translate (the hip on a retargeted/mocap clip, mainly — see restPos)
    // get one too, or their contribution to foot placement/ground contact
    // would silently vanish when this clip is rebuilt from sampled data.
    const positionKeys = expandEasedKeys(byTime.filter((k) => k.pos))
    const first = positionKeys[0]?.pos
    const bone = a.model?.bones?.find((item) => item.name === name)
    const restPosition = bone && a.restPos?.get(bone)
    const translates = first && (positionKeys.some((k) => !posClose(k.pos, first)) ||
      (restPosition && !posClose(first, restPosition.toArray())))
    if (translates) {
      const posValues = []
      for (const k of positionKeys) posValues.push(k.pos[0], k.pos[1], k.pos[2])
      kfTracks.push(new THREE.VectorKeyframeTrack(name + '.position', positionKeys.map((k) => k.time), posValues))
    }
  }
  for (const [meshIndex, byName] of Object.entries(morphs)) {
    const mesh = a.model?.meshes?.[Number(meshIndex)]
    if (!mesh?.morphTargetDictionary) continue
    for (const [morphName, keys] of Object.entries(byName)) {
      if (!keys?.length) continue
      const index = mesh.morphTargetDictionary[morphName]
      if (index == null) continue
      const sorted = expandEasedKeys([...keys].sort((x, y) => x.time - y.time))
      kfTracks.push(
        new THREE.NumberKeyframeTrack(
          `${mesh.uuid}.morphTargetInfluences[${index}]`,
          sorted.map((k) => k.time),
          sorted.map((k) => k.value)
        )
      )
    }
  }
  return new THREE.AnimationClip('in-app', duration, kfTracks)
}

function restoreRest() {
  if (!a.restQuats) return
  for (const [bone, q] of a.restQuats) bone.quaternion.copy(q)
  if (a.restPos) for (const [bone, p] of a.restPos) bone.position.copy(p)
}

function onFinished(id) {
  const entry = perChar.get(id)
  if (!entry) return
  if (entry.action) entry.action.paused = true
  if (id === activeId) globalRefs.onEnded() // only the edited character's UI needs telling
  if (!anyPlaying()) {
    globalRefs.setContinuousRender(false)
    // The clip ran out and the UI now reads "paused" — give posing back, same as pause().
    globalRefs.resumePosing()
    globalRefs.requestRender()
  }
}