import { cleanPartName } from './three/partNames.js'
import { mergeLook } from './three/surfaceMaterials.js'
import { TEXTURE_LOOK_DEFAULT, presetLook, normalizeMaterialLook } from './three/textureLookOptions.js'
import { create } from 'zustand'
import { setUndoHistoryLimit } from './three/undoHistory.js'
import { DEFAULT_NIGHT, normalizeNight, DEFAULT_SHADOWS, normalizeShadows, shadowStyleValues, shadowsFromLegacy } from './three/shadowSettings.js'
import { normalizeVideoFps } from './three/exportSize.js'
import { easeAt, keepEase } from './three/speedCurves.js'
import { keyBone, keyRoot, keyTransform, replaceFlags } from './three/carryEdits.js'

// These are app-wide preferences rather than project content. They are kept
// in their own local-storage record so opening a project cannot overwrite the
// user's preferred viewport and look defaults.
const APP_SETTINGS_FIELDS = [
  'undoLimit', 'cameraIgnoresUndo', 'settingsVersion',
  'startWithSampleBaseModel',
  'exportScale', 'exportImageResolution', 'exportVideoResolution', 'exportAspect',
  'exportVideoFps', 'exportVideoQuality', 'exportVideoFormat', 'showTargetFrameRateInPreview', 'exportBvhApplySpeed', 'exportSkipHidden', 'exportUnityPhysics',
  'showGrid', 'showGround', 'solidBackground', 'backgroundColor', 'shadows', 'showStats', 'showTimelineBar',
  'performanceMode', 'performanceBackgroundObjects', 'performanceLowPoly',
  'performanceResolution', 'performanceEffects', 'autoDecimate', 'importTextureLimit', 'edgeSmoothing', 'qualityPreset', 'advancedLighting',
  'motionPath', 'motionPathCount', 'motionPathGap', 'motionPathOpacity',
  'windEnabled', 'windDirection', 'windStrength', 'windFluctuation',
  'materialMode', 'toonSteps', 'lowPolyDetail', 'paintStrength', 'paintSize', 'colorGrading', 'materialLook', 'ambientOcclusionStrength',
  'backlightColor', 'backlightFalloff', 'rimLightColor', 'rimSideOnly',
  'rimSoftEnabled', 'rimSoftIntensity', 'rimSoftWidth', 'rimHardEnabled',
  'rimHardIntensity', 'rimHardWidth', 'rimFollowLight', 'rimFollowLightId', 'skinGlow',
  'lightIntensity', 'lightAzimuth', 'lightElevation', 'defaultLightingEnabled',
  'envLightingEnabled', 'envLightingIntensity', 'outlineEnabled', 'outlineWidth',
  'outlineColor', 'outlineOpacity', 'softenEnabled', 'softenAmount',
  'dofEnabled', 'dofFocusDistance', 'dofAperture', 'dofMaxBlur',
  'blurEnabled', 'blurAmount', 'transformOuterRing',
  'bloomEnabled', 'bloomStrength', 'shinyFloor', 'shinyFloorStrength', 'toneMapping',
  // Appearance & accessibility (see src/appearance.js)
  'uiTheme', 'uiHighContrast', 'uiTextScale', 'uiControlScale', 'uiReduceMotion', 'uiStrongFocus',
  'uiEasySliders', 'uiReadableFont', 'uiTextSpacing', 'uiUnderlineLinks', 'uiColors',
  'sidebarHidden',
]

function appSettingsOnly(state) {
  return Object.fromEntries(APP_SETTINGS_FIELDS.map((key) => [key, state[key]]))
}

// Text and control sizes: 80%–150%, in 5% steps. Anything else (a typo in saved settings) comes back in range.
export const UI_SCALE_MIN = 0.8
export const UI_SCALE_MAX = 1.5
export function clampUiScale(v) {
  const n = Number(v)
  if (!Number.isFinite(n)) return 1
  return Math.round(Math.min(UI_SCALE_MAX, Math.max(UI_SCALE_MIN, n)) * 20) / 20
}

// Linear-interpolate a character root-motion track's position at time `t`,
// as it stood BEFORE the edit being applied — used by addRootKeyframe's
// ripple mode to work out how far the character actually moved so it can
// carry that same delta onto every later keyframe. Returns null when there's
// nothing to interpolate against yet.
function sampleRootPosAt(keys, t) {
  if (!keys || !keys.length) return null
  const sorted = [...keys].sort((a, b) => a.time - b.time)
  if (t <= sorted[0].time) return sorted[0].pos
  const last = sorted[sorted.length - 1]
  if (t >= last.time) return last.pos
  for (let i = 0; i < sorted.length - 1; i++) {
    const a = sorted[i]
    const b = sorted[i + 1]
    if (t >= a.time && t <= b.time) {
      const f = (b.time - a.time) > 0 ? easeAt(a.ease, (t - a.time) / (b.time - a.time)) : 0
      return [0, 1, 2].map((i) => a.pos[i] + (b.pos[i] - a.pos[i]) * f)
    }
  }
  return last.pos
}

// Central app state. Only serializable / UI-facing data lives here.
// The heavy Three.js objects (scene, meshes, skeleton) are deliberately kept
// OUT of the store — they live in the scene manager (src/three/scene.js) and
// are referenced by mutable module state, not React state. Putting live GPU
// objects in a reactive store would cause needless re-renders and retain memory.
// ---------------------------------------------------------------------------
// Multi-character support
//
// Only these fields are per-character. Everything else in the store (view
// toggles, material mode, scene objects/cameras/lights, etc.) is shared
// across the whole scene. The ACTIVE character's fields are kept "flattened"
// at the top level of the store (unchanged shape from before), so existing
// panels/scene code that reads e.g. store.modelInfo or store.selectedBoneName
// keep working untouched — they transparently read/write the active
// character. Switching the active character snapshots the flat fields into
// `characters[id]` and loads the newly-active character's fields back out.
// ---------------------------------------------------------------------------
const CHARACTER_FIELDS = [
  'modelInfo',
  'meshOverrides',
  'selectedBoneName',
  'selectedBoneNames',
  'selectedMeshUuid',
  'selectedMeshUuids',
  'boneFilter',
  'deformOnly',
  'playback',
  'playbackSource',
  'activeClipName',
  'removeClipMovement',
  'limbsFollowBody',
  'importedClipNames',
  'duration',
  'currentTime',
  'animData',
  'insertTime',
  'poseClipboard',
  'softClothEnabled',
  'dangleEnabled',
  'dangleChains',
  'partRigBodyFollow',
  'ikEnabled',
  'ikPins',
  'flattenerEnabled',
  'flatteners',
]

function snapshotCharacterFields(s) {
  const snap = {}
  for (const k of CHARACTER_FIELDS) snap[k] = s[k]
  return snap
}

// Everything needed to put a deleted character back exactly as it was: its
// per-character state (live at the top level when it's the active one, else in
// the registry), its slot in the roster and its row in the scene list.
export function captureCharacterRecord(s, id) {
  const fields = s.activeCharacterId === id ? snapshotCharacterFields(s) : s.characters[id]
  if (!fields) return null
  const sceneIndex = s.sceneObjects.findIndex((o) => o.id === id)
  return {
    id,
    fields: { ...fields },
    orderIndex: s.characterOrder.indexOf(id),
    sceneMeta: sceneIndex >= 0 ? { ...s.sceneObjects[sceneIndex] } : null,
    sceneIndex,
  }
}

function defaultCharacterFields(modelInfo) {
  return {
    modelInfo,
    meshOverrides: {},
    selectedBoneName: null,
    selectedBoneNames: [],
    selectedMeshUuid: null,
    selectedMeshUuids: [],
    boneFilter: '',
    deformOnly: !!(
      modelInfo &&
      modelInfo.bones &&
      modelInfo.bones.some((b) => b.deform) &&
      modelInfo.bones.some((b) => !b.deform)
    ),
    playback: 'stopped',
    playbackSource: 'edit', // every character starts on its own editable default clip — keying works straight away
    activeClipName: null,
    removeClipMovement: false,
    limbsFollowBody: false,
    importedClipNames: [],
    duration: 0,
    currentTime: 0,
    animData: { tracks: {}, root: [], meshes: {}, cameras: {}, cuts: [], morphs: {}, lights: {} },
    insertTime: 0,
    poseClipboard: null,
    softClothEnabled: true,
    dangleEnabled: true,
    dangleChains: [],
    partRigBodyFollow: true,
    ikEnabled: true,
    ikPins: [],
    flattenerEnabled: true,
    flatteners: [],
  }
}

// A position key is saved together with a full-body pose key AND the character's
// shape-key layout at the same time. These keep the shape keys in step when a
// position key is deleted or moved.
function morphsWithoutTimes(morphs, times) {
  if (!morphs) return morphs
  const near = (k) => times.some((t) => Math.abs(k.time - t) <= 1e-6)
  const out = {}
  for (const [meshIndex, byName] of Object.entries(morphs)) {
    const kept = {}
    for (const [morphName, keys] of Object.entries(byName || {})) {
      const next = (keys || []).filter((k) => !near(k))
      if (next.length) kept[morphName] = next
    }
    if (Object.keys(kept).length) out[meshIndex] = kept
  }
  return out
}

function morphsMovedTime(morphs, fromTime, toTime) {
  if (!morphs) return morphs
  const near = (t) => Math.abs(t - fromTime) <= 1e-6
  const out = {}
  for (const [meshIndex, byName] of Object.entries(morphs)) {
    const moved = {}
    for (const [morphName, keys] of Object.entries(byName || {})) {
      const moving = (keys || []).filter((k) => near(k.time)).map((k) => ({ ...k, time: toTime }))
      if (!moving.length) {
        moved[morphName] = keys
        continue
      }
      const kept = keys.filter((k) => !near(k.time) && Math.abs(k.time - toTime) > 1e-6)
      moved[morphName] = [...kept, ...moving].sort((a, b) => a.time - b.time)
    }
    out[meshIndex] = moved
  }
  return out
}

export const useStore = create((set) => ({
  // ---- Current project file (Open/Save/Save As target) ----
  // { name, handle } | null — "handle" is a FileSystemFileHandle on the web,
  // or a plain native file path on the Electron build (see projectStore.js).
  // Lives here (not as component-local state) so both the sidebar's Project
  // panel and the title bar's File menu act on the same open file.
  currentProject: null,
  setCurrentProject: (value) =>
    set((s) => ({ currentProject: typeof value === 'function' ? value(s.currentProject) : value })),
  lastProjectSave: null,
  setLastProjectSave: (value) => set({ lastProjectSave: value }),

  // ---- Multi-character registry ----
  // characters: { [id]: { ...CHARACTER_FIELDS } } — snapshot for every
  // character that ISN'T currently active. The active one's copy of these
  // fields lives at the top level (see CHARACTER_FIELDS above).
  characters: {},
  characterOrder: [], // display order of character ids
  activeCharacterId: null,

  // Register a newly-loaded model as a brand-new character. Does not touch
  // any existing character. Becomes the active character.
  addCharacter: (id, modelInfo) =>
    set((s) => {
      const characters = { ...s.characters }
      if (s.activeCharacterId) characters[s.activeCharacterId] = snapshotCharacterFields(s)
      const fields = defaultCharacterFields(modelInfo)
      return {
        loading: false,
        loadError: null,
        characters,
        characterOrder: [...s.characterOrder, id],
        activeCharacterId: id,
        ...fields,
        selectedObjectId: id,
        selectedObjectIds: [id],
        selectedCameraId: null,
        selectedLightId: null,
        sceneObjects: [
          { id, name: modelInfo.name, isCharacter: true, characterId: id, visible: true },
          ...s.sceneObjects,
        ],
      }
    }),

  // Undo of a character delete: reinstate it at its old roster/scene-list slot
  // and make it the active character again (see captureCharacterRecord).
  restoreCharacter: (record) =>
    set((s) => {
      const { id, fields } = record
      const characters = { ...s.characters }
      if (s.activeCharacterId && s.activeCharacterId !== id) {
        characters[s.activeCharacterId] = snapshotCharacterFields(s)
      }
      delete characters[id] // the active character's fields live at the top level
      const characterOrder = s.characterOrder.filter((cid) => cid !== id)
      const at = record.orderIndex >= 0 ? Math.min(record.orderIndex, characterOrder.length) : characterOrder.length
      characterOrder.splice(at, 0, id)
      const sceneObjects = s.sceneObjects.filter((o) => o.id !== id)
      if (record.sceneMeta) {
        const sceneAt = record.sceneIndex >= 0 ? Math.min(record.sceneIndex, sceneObjects.length) : 0
        sceneObjects.splice(sceneAt, 0, record.sceneMeta)
      }
      return {
        loading: false,
        loadError: null,
        characters,
        characterOrder,
        activeCharacterId: id,
        ...fields,
        sceneObjects,
        selectedObjectId: id,
        selectedObjectIds: [id],
        selectedCameraId: null,
        selectedLightId: null,
      }
    }),

  // Switch which character's pose/anim/mesh-edit state is "live" at the top
  // level. Scene code should follow this up by re-pointing the posing/
  // animation/mesh-edit engines at that character's Three.js objects.
  setActiveCharacterId: (id) =>
    set((s) => {
      if (id === s.activeCharacterId) {
        return id != null
          ? { selectedObjectId: id, selectedObjectIds: [id], selectedCameraId: null, selectedLightId: null }
          : {}
      }
      const characters = { ...s.characters }
      if (s.activeCharacterId) characters[s.activeCharacterId] = snapshotCharacterFields(s)
      const next = id != null ? characters[id] || defaultCharacterFields(null) : defaultCharacterFields(null)
      return {
        characters,
        activeCharacterId: id,
        ...next,
        selectedObjectId: id,
        selectedObjectIds: id != null ? [id] : [],
        selectedCameraId: null,
        selectedLightId: null,
      }
    }),

  // Remove a character entirely (call after disposing its Three.js objects).
  removeCharacter: (id) =>
    set((s) => {
      const characters = { ...s.characters }
      delete characters[id]
      const characterOrder = s.characterOrder.filter((cid) => cid !== id)
      const wasActive = s.activeCharacterId === id
      const nextActiveId = wasActive ? characterOrder[0] || null : s.activeCharacterId
      const nextFields = wasActive
        ? nextActiveId
          ? characters[nextActiveId] || defaultCharacterFields(null)
          : defaultCharacterFields(null)
        : {}
      return {
        characters,
        characterOrder,
        activeCharacterId: nextActiveId,
        sceneObjects: s.sceneObjects.filter((o) => o.id !== id),
        selectedObjectId: s.selectedObjectId === id ? null : s.selectedObjectId,
        selectedObjectIds: s.selectedObjectIds.filter((oid) => oid !== id),
        ...nextFields,
      }
    }),


  // ---- Interaction mode ----
  // 'view'   — navigate only: no gizmos, no picking, no selection at all.
  // 'object' — click a prop/image/camera/light to select + gizmo it (this
  //            used to be called 'view', which was confusing since it did
  //            pick things — renamed, and a real look-only 'view' added).
  // 'bone'   — pose the skeleton (bone dots + rotate gizmo).
  // 'mesh'   — move/rotate/scale individual parts (eyes, hair…) of the character.
  // Selections are remembered across mode switches; only the active mode's
  // gizmo and picking are live.
  mode: 'bone',
  setMode: (mode) => set({ mode }),

  // ---- Loaded model info (metadata only, mirrors what's in the scene) ----
  modelInfo: null, // { name, meshCount, boneCount, clipNames: string[] }
  loading: false,
  loadError: null,

  // A non-fatal heads-up after an import that worked (e.g. textures it refers to weren't
  // provided). Cleared when the next import starts.
  loadNotice: null,
  setLoadNotice: (loadNotice) => set({ loadNotice }),
  setLoading: (loading) => set(loading ? { loading, loadError: null, loadNotice: null } : { loading, loadError: null }),
  setLoadError: (loadError) => set({ loadError, loading: false }),
  // Replaces the ACTIVE character's data in place (legacy single-character
  // load path, still used when re-loading over the currently active
  // character rather than adding a new one alongside it).
  setModelInfo: (modelInfo) =>
    set((s) => {
      const id = s.activeCharacterId || 'character'
      const fields = defaultCharacterFields(modelInfo)
      return {
        loading: false,
        loadError: null,
        ...fields,
        characters: { ...s.characters, [id]: fields },
        characterOrder: s.characterOrder.includes(id) ? s.characterOrder : [...s.characterOrder, id],
        activeCharacterId: id,
        selectedObjectId: id,
        selectedObjectIds: [id],
        selectedCameraId: null,
        selectedLightId: null,
        // The character is a movable entry (kept first) in the objects list.
        sceneObjects: [
          { id, name: modelInfo.name, isCharacter: true, characterId: id, visible: true },
          ...s.sceneObjects.filter((o) => o.id !== id),
        ],
      }
    }),
  clearModel: () =>
    set((s) => {
      const id = s.activeCharacterId || 'character'
      const characters = { ...s.characters }
      delete characters[id]
      const characterOrder = s.characterOrder.filter((cid) => cid !== id)
      const nextActiveId = characterOrder[0] || null
      const nextFields = nextActiveId ? characters[nextActiveId] || defaultCharacterFields(null) : defaultCharacterFields(null)
      return {
        loadError: null,
        ...nextFields,
        characters,
        characterOrder,
        activeCharacterId: nextActiveId,
        sceneObjects: s.sceneObjects.filter((o) => o.id !== id),
        selectedObjectId: s.selectedObjectId === id ? null : s.selectedObjectId,
        selectedObjectIds: s.selectedObjectIds.filter((oid) => oid !== id),
      }
    }),

  // Wipe EVERY character at once (full reset: New Project / loading another
  // project). clearModel() only knows about the active character: with several
  // loaded it left the others in sceneObjects, and promoted the next
  // character's fields (modelInfo etc.) to the top level just before the
  // registry was emptied — which is what kept a ghost character showing in the
  // Character section with an Unload button after New Project.
  clearAllCharacters: () =>
    set((s) => ({
      loadError: null,
      ...defaultCharacterFields(null),
      characters: {},
      characterOrder: [],
      activeCharacterId: null,
      sceneObjects: s.sceneObjects.filter((o) => !o.isCharacter),
      selectedObjectId: null,
      selectedObjectIds: [],
    })),

  // ---- Viewport display toggles ----
  showGrid: true,
  showGround: false, // solid ground plane
  solidBackground: false, // false = transparent (the default, for compositing)
  backgroundColor: '#202127',
  // Every shadow control lives in this one object (see three/shadowSettings.js for what each
  // field means). Realistic, contact-hardening shadows are the default.
  shadows: { ...DEFAULT_SHADOWS },
  // Night mode: a dark wash over the whole scene (see shadowSettings.js). Saved with the
  // project; deliberately NOT an app-wide setting, so the app never opens in the dark.
  night: { ...DEFAULT_NIGHT },
  settingsVersion: 3, // bump when a default changes in a way saved settings should pick up
  startWithSampleBaseModel: true,
  setStartWithSampleBaseModel: (startWithSampleBaseModel) => set({ startWithSampleBaseModel: !!startWithSampleBaseModel }),
  showStats: false, // FPS / memory readout overlay
  showTimelineBar: true, // play / scrub strip under the viewport
  windEnabled: false,
  windDirection: [1, 0, 0],
  windStrength: 5,
  windFluctuation: 1,
  undoLimit: 100,
  // When on, nothing about the camera is recorded in undo/redo: view orbit/zoom/
  // framing, placed cameras (add/delete/move/aim) and camera keyframes, so Ctrl+Z
  // never moves or removes a camera, and Redo isn't wiped by camera moves.
  cameraIgnoresUndo: false,
  setCameraIgnoresUndo: (cameraIgnoresUndo) => set({ cameraIgnoresUndo: !!cameraIgnoresUndo }),
  performanceMode: false, // reserved master for performance controls
  performanceBackgroundObjects: false, // hide distant props from the viewport; characters are unaffected
  performanceLowPoly: false, // stronger global viewport resolution reduction
  performanceResolution: 0.5, // viewport scale used by lower resolution mode
  performanceEffects: false, // disable expensive outline and shadow passes
  showHelp: false, // help & shortcuts overlay
  autoRiggerOpen: false, // Auto Rigger dialog (desktop only)
  faceRiggerOpen: false, // Face Rigger dialog (works in the browser too)
  faceTarget: 'auto', // what face expressions drive on a character with both: 'auto' (shape keys) | 'bones'
  poseLibraryTab: null, // 'body' | 'hand' | 'animation' | 'face' while the Pose Library panel is open, else null
  lastPoseLibraryTab: 'body', // the tab the Pose Library opens on next time
  adoptClipRequest: null, // clip name the Animate panel should load the remembered keyframes of (set by the Pose Library)

  setShowGrid: (showGrid) => set({ showGrid }),
  setShowGround: (showGround) => set({ showGround }),
  setSolidBackground: (solidBackground) => set({ solidBackground }),
  setBackgroundColor: (backgroundColor) => set({ backgroundColor }),
  // Change any part of the shadow setup: setShadows({ size: 6 }), setShadows({ enabled: false }).
  // Always stored complete and valid (clamped, defaults filled in).
  setShadows: (patch) => set((s) => ({ shadows: normalizeShadows({ ...s.shadows, ...patch }) })),
  // Apply a named shadow style (see SHADOW_STYLES): sets size / contact-hardening / darkness only,
  // so the master switch, quality and colour are left as the user had them.
  applyShadowStyle: (id) =>
    set((s) => {
      const values = shadowStyleValues(id)
      return Object.keys(values).length ? { shadows: normalizeShadows({ ...s.shadows, ...values }) } : {}
    }),
  setShowStats: (showStats) => set({ showStats }),
  setShowTimelineBar: (showTimelineBar) => set({ showTimelineBar }),
  setWindEnabled: (windEnabled) => set({ windEnabled: !!windEnabled }),
  setWindDirection: (windDirection) =>
    set({
      windDirection: Array.from({ length: 3 }, (_, i) =>
        Math.max(-1, Math.min(1, Number(windDirection?.[i]) || 0)),
      ),
    }),
  setWindStrength: (windStrength) =>
    set({ windStrength: Math.max(0, Math.min(100, Number(windStrength) || 0)) }),
  setWindFluctuation: (windFluctuation) =>
    set({ windFluctuation: Math.max(0, Math.min(1, Number(windFluctuation) || 0)) }),
  setUndoLimit: (undoLimit) => {
    const normalized = setUndoHistoryLimit(undoLimit)
    set({ undoLimit: normalized })
  },
  setPerformanceMode: (performanceMode) => set({ performanceMode }),
  setPerformanceBackgroundObjects: (performanceBackgroundObjects) => set({ performanceBackgroundObjects }),
  setPerformanceLowPoly: (performanceLowPoly) => set({ performanceLowPoly }),
  setPerformanceResolution: (performanceResolution) => set({ performanceResolution }),
  setPerformanceEffects: (performanceEffects) => set({ performanceEffects }),
  setShowHelp: (showHelp) => set({ showHelp }),
  setAutoRiggerOpen: (autoRiggerOpen) => set({ autoRiggerOpen }),
  setFaceRiggerOpen: (faceRiggerOpen) => set({ faceRiggerOpen: !!faceRiggerOpen }),
  setFaceTarget: (faceTarget) => set({ faceTarget: faceTarget === 'bones' ? 'bones' : 'auto' }),
  toggleHelp: () => set((s) => ({ showHelp: !s.showHelp })),
  openPoseLibrary: (poseLibraryTab = 'body') => set({ poseLibraryTab, lastPoseLibraryTab: poseLibraryTab }),
  closePoseLibrary: () => set({ poseLibraryTab: null }),
  requestAdoptClipKeys: (adoptClipRequest) => set({ adoptClipRequest }),

  // Import-time decimation only affects static meshes; skinned meshes are
  // preserved because Three's SimplifyModifier does not retain skin weights.
  autoDecimate: true,
  setAutoDecimate: (autoDecimate) => set({ autoDecimate }),
  // Quality preset (High / Standard / Low / Very low, see three/qualityPresets.js): how much memory and GPU
  // time the app may use. App-wide, not saved in projects.
  qualityPreset: 'standard',
  setQualityPreset: (qualityPreset) => set({ qualityPreset }),
  // An extra limit (px, longest side) on textures when a model is imported, on top of the preset's; 0 = none.
  // See three/textureImport.js.
  // Smooth edges with MSAA. Costs graphics memory (roughly 4x the canvas); read once when the viewport starts.
  edgeSmoothing: true,
  setEdgeSmoothing: (edgeSmoothing) => set({ edgeSmoothing: !!edgeSmoothing }),
  // Advanced lighting (Settings > Quality): real glass refraction, studio reflections on shiny surfaces and
  // background shader building. Off by default: glass alone makes every frame draw the scene twice.
  advancedLighting: false,
  setAdvancedLighting: (advancedLighting) => set({ advancedLighting: !!advancedLighting }),
  importTextureLimit: 0, // an extra, stricter limit (Advanced); the Quality preset sets the normal one
  setImportTextureLimit: (importTextureLimit) => set({ importTextureLimit: Number(importTextureLimit) || 0 }),

  // ---- Export ----
  exportScale: 2, // PNG resolution multiplier (1× / 2× / 4×) — used when image size is 'viewport'
  exportImageResolution: 'viewport', // 'viewport' (× exportScale) or a fixed preset: 720p…8k
  exportVideoResolution: '1080p', // 'viewport' or a fixed preset: 720p / 1080p / 1440p / 4k
  exportAspect: 'viewport', // 'viewport' or 16:9 / 9:16 / 1:1 / 4:3 / 21:9 (images + video)
  exportVideoFps: 30, // 24 / 30 / 60
  showTargetFrameRateInPreview: true,
  exportVideoQuality: 'high', // 'standard' | 'high' | 'max' (sets the bitrate)
  exportVideoFormat: 'mp4', // 'mp4' (falls back to webm if unsupported) | 'webm'
  exportBvhApplySpeed: false, // bake the Animate panel's playback speed into an exported .bvh
  exportSkipHidden: true, // leave hidden objects and parts out of exported 3D files
  exportUnityPhysics: false, // Unity package: add scripts, cloth / hair physics, outfits and a prefab
  recording: false, // true while capturing a video
  previewing: false, // true while playing a shot preview (no capture)

  setExportScale: (exportScale) => set({ exportScale }),
  setExportImageResolution: (exportImageResolution) => set({ exportImageResolution }),
  setExportVideoResolution: (exportVideoResolution) => set({ exportVideoResolution }),
  setExportAspect: (exportAspect) => set({ exportAspect }),
  setExportVideoFps: (exportVideoFps) => set({ exportVideoFps: normalizeVideoFps(exportVideoFps) }),
  setShowTargetFrameRateInPreview: (showTargetFrameRateInPreview) => set({ showTargetFrameRateInPreview: !!showTargetFrameRateInPreview }),
  setExportVideoQuality: (exportVideoQuality) => set({ exportVideoQuality }),
  setExportVideoFormat: (exportVideoFormat) => set({ exportVideoFormat }),
  setExportBvhApplySpeed: (exportBvhApplySpeed) => set({ exportBvhApplySpeed: !!exportBvhApplySpeed }),
  setExportSkipHidden: (exportSkipHidden) => set({ exportSkipHidden: !!exportSkipHidden }),
  setExportUnityPhysics: (exportUnityPhysics) => set({ exportUnityPhysics: !!exportUnityPhysics }),
  setRecording: (recording) => set({ recording }),
  setPreviewing: (previewing) => set({ previewing }),

  // ---- Material mode ----
  // 'unlit' is the default: raw base colour, no lighting — shows the
  // model's flat colours exactly and side-steps FBX lighting artifacts.
  materialMode: 'unlit', // 'unlit' | 'drawn' (shown as Toon) | 'toon' (shown as Cartoon) | 'soft' | 'painted' | 'lowpoly' | 'standard' (shown as Studio) | 'realistic'
  toonSteps: 3, // number of shadow bands in toon (Cartoon) mode
  lowPolyDetail: 0.5, // Low-Poly mode: 0 = biggest facets .. 1 = finest (see three/lowPoly.js)
  paintStrength: 0.6, // Hand-Painted mode: how visible the brush strokes are, 0..1
  paintSize: 1, // Hand-Painted mode: brush size, 1 = normal
  colorGrading: 'none', // 'none' | 'warm' | 'cool' | 'bleach' | 'cinematic'
  // Look > Material: what the surfaces themselves are made of (textures, colours, finish) —
  // separate from the lighting above, and stackable with it. See three/textureLook.js.
  materialLook: { ...TEXTURE_LOOK_DEFAULT },
  ambientOcclusionStrength: 0.15,
  backlightColor: '#ffffff',
  backlightFalloff: 0.15,
  lightLinks: {}, // light id -> character id[]; empty means every character

  setMaterialMode: (materialMode) => set({ materialMode }),
  // Film look (tone mapping): 'auto' (filmic in Realistic only, as it always was), 'aces' (punchy),
  // 'agx' (gentle), 'neutral' (true colours) or 'off'.
  toneMapping: 'auto',
  setToneMapping: (toneMapping) => set({ toneMapping }),
  setToonSteps: (toonSteps) => set({ toonSteps }),
  setLowPolyDetail: (lowPolyDetail) => set({ lowPolyDetail }),
  setPaintStrength: (paintStrength) => set({ paintStrength }),
  setPaintSize: (paintSize) => set({ paintSize }),
  setColorGrading: (colorGrading) => set({ colorGrading }),
  // Change any of the material controls; once you've touched one by hand it is no longer "the preset".
  setMaterialLook: (patch) =>
    set((s) => ({ materialLook: { ...s.materialLook, ...patch, preset: patch.preset || 'custom' } })),
  applyMaterialLookPreset: (id) => set((s) => ({ materialLook: presetLook(id, s.materialLook) })),
  setAmbientOcclusionStrength: (ambientOcclusionStrength) => set({ ambientOcclusionStrength }),
  setBacklightColor: (backlightColor) => set({ backlightColor }),
  setBacklightFalloff: (backlightFalloff) => set({ backlightFalloff }),
  setLightLink: (lightId, characterIds) =>
    set((s) => ({ lightLinks: { ...s.lightLinks, [lightId]: characterIds } })),

  // How much of the edge glow (rim light, edge light, Toon's bright edge) characters' skin gets:
  // 0 = none .. 1 = all of it. Style presets leave it alone. See three/skinParts.js.
  skinGlow: 0.5,
  setSkinGlow: (skinGlow) => set({ skinGlow }),

  // ---- Rim (edge) light — Cartoon / Soft Anime modes only ----
  // Soft and Hard are independent layers that can both be on at once, each
  // with its own strength and width. Off by default so existing projects
  // render unchanged.
  rimLightColor: '#ffffff',
  rimSideOnly: false, // restrict the rim to just the side facing the light horizontally

  rimSoftEnabled: false,
  rimSoftIntensity: 0.6,
  rimSoftWidth: 0.5, // 0 = thin, tight glow · 1 = broad, reaches further inward

  rimHardEnabled: false,
  rimHardIntensity: 0.8,
  rimHardWidth: 0.35, // 0 = hairline · 1 = thick band

  // When on, the rim's colour + direction are read live from a chosen scene
  // light (see sceneLights above) instead of the manual colour picker / key
  // light direction — e.g. drop a Directional light in behind the character,
  // tint it, and the rim just follows it. Falls back to the manual settings
  // if the chosen light no longer exists.
  rimFollowLight: false,
  rimFollowLightId: null,

  setRimLightColor: (rimLightColor) => set({ rimLightColor }),
  setRimSideOnly: (rimSideOnly) => set({ rimSideOnly }),
  setRimSoftEnabled: (rimSoftEnabled) => set({ rimSoftEnabled }),
  setRimSoftIntensity: (rimSoftIntensity) => set({ rimSoftIntensity }),
  setRimSoftWidth: (rimSoftWidth) => set({ rimSoftWidth }),
  setRimHardEnabled: (rimHardEnabled) => set({ rimHardEnabled }),
  setRimHardIntensity: (rimHardIntensity) => set({ rimHardIntensity }),
  setRimHardWidth: (rimHardWidth) => set({ rimHardWidth }),
  setRimFollowLight: (rimFollowLight) => set({ rimFollowLight }),
  setRimFollowLightId: (rimFollowLightId) => set({ rimFollowLightId }),

  // ---- Key light (affects Toon/Standard modes only; ignored by Unlit) ----
  lightIntensity: 2.0,
  lightAzimuth: 35, // degrees around the model (0 = front, +ve = to the right)
  lightElevation: 45, // degrees above the horizon
  defaultLightingEnabled: true, // built-in key + ambient light; off = lit only by placed lights / env lighting

  setLightIntensity: (lightIntensity) => set({ lightIntensity }),
  setLightAzimuth: (lightAzimuth) => set({ lightAzimuth }),
  setLightElevation: (lightElevation) => set({ lightElevation }),
  setDefaultLightingEnabled: (defaultLightingEnabled) => set({ defaultLightingEnabled }),

  // ---- Environment (studio HDRI-style) fill lighting — Studio / Realistic modes
  // only. Off by default so it
  // never changes an existing project's look until turned on. ----
  envLightingEnabled: false,
  envLightingIntensity: 1.0,

  setEnvLightingEnabled: (envLightingEnabled) => set({ envLightingEnabled }),
  setEnvLightingIntensity: (envLightingIntensity) => set({ envLightingIntensity }),

  // ---- Outline (inverted-hull, works in every material mode) ----
  outlineEnabled: false,
  outlineWidth: 0.003, // screen-space thickness; starts very thin
  outlineColor: '#11131a',
  outlineOpacity: 1,

  setOutlineEnabled: (outlineEnabled) => set({ outlineEnabled }),
  setOutlineWidth: (outlineWidth) => set({ outlineWidth }),
  setOutlineColor: (outlineColor) => set({ outlineColor }),
  setOutlineOpacity: (outlineOpacity) => set({ outlineOpacity }),

  // ---- Shading softening ----
  // Global: lifts toon shadows (flatter) and thins the outline everywhere.
  softenEnabled: false,
  softenAmount: 0.4, // 0..1

  setSoftenEnabled: (softenEnabled) => set({ softenEnabled }),
  setSoftenAmount: (softenAmount) => set({ softenAmount }),

  // ---- Camera effects: Depth of Field + uniform Blur ----
  dofEnabled: false,
  dofFocusDistance: 5, // world units from the camera where things are sharp
  dofAperture: 0.3, // 0..1, how quickly things blur away from focus
  dofMaxBlur: 12, // px, blur radius at maximum defocus
  blurEnabled: false,
  blurAmount: 6, // px, flat screen-space blur radius

  setDofEnabled: (dofEnabled) => set({ dofEnabled }),
  setDofFocusDistance: (dofFocusDistance) => set({ dofFocusDistance }),
  setDofAperture: (dofAperture) => set({ dofAperture }),
  setDofMaxBlur: (dofMaxBlur) => set({ dofMaxBlur }),
  setBlurEnabled: (blurEnabled) => set({ blurEnabled }),
  setBlurAmount: (blurAmount) => set({ blurAmount }),

  // ---- Glow + shiny floor (see three/postfx.js, three/shinyFloor.js) ----
  // Glow only does any work while something in the scene glows, so it is on by default.
  // The shiny floor draws the scene a second time, so it is off until asked for.
  bloomEnabled: true,
  bloomStrength: 0.8, // 0..2
  shinyFloor: false,
  shinyFloorStrength: 0.5, // 0..1
  setBloomEnabled: (bloomEnabled) => set({ bloomEnabled }),
  setBloomStrength: (bloomStrength) => set({ bloomStrength }),
  setShinyFloor: (shinyFloor) => set({ shinyFloor }),
  setShinyFloorStrength: (shinyFloorStrength) => set({ shinyFloorStrength }),

  // Apply a bundled "Style" preset (see STYLE_PRESETS in MaterialPanel.jsx) —
  // one atomic update covering material mode, lighting and outline, so the
  // viewport doesn't flash through intermediate states. Per-mesh overrides
  // and env-lighting are deliberately left alone so a model-specific tweak
  // (e.g. a flattened face) survives switching styles.
  // A Look preset may carry `shadowStyle: <id>`; it is applied to the shadows object.
  applyStylePreset: (preset) =>
    set((s) => {
      const { shadowStyle, ...rest } = preset || {}
      const values = shadowStyleValues(shadowStyle)
      return Object.keys(values).length ? { ...rest, shadows: normalizeShadows({ ...s.shadows, ...values }) } : { ...rest }
    }),

  // Per-mesh overrides, keyed by mesh uuid: { outline: bool, shading: mode }.
  // Absent entry => defaults (outline on, 'full' shading). Cleared on load.
  // Used to e.g. drop the outline and flatten shading on a face mesh.
  meshOverrides: {},

  setMeshOutline: (uuid, outline) =>
    set((s) => ({
      meshOverrides: {
        ...s.meshOverrides,
        [uuid]: { shading: 'full', ...s.meshOverrides[uuid], outline },
      },
    })),
  setMeshShading: (uuid, shading) =>
    set((s) => ({
      meshOverrides: {
        ...s.meshOverrides,
        [uuid]: { outline: true, ...s.meshOverrides[uuid], shading },
      },
    })),
  setMeshOutlineWidth: (uuid, outlineWidth) =>
    set((s) => ({
      meshOverrides: {
        ...s.meshOverrides,
        [uuid]: { outline: true, ...s.meshOverrides[uuid], outlineWidth },
      },
    })),
  // Switch transparency (alpha textures) on/off for a set of meshes — one entry
  // per mesh in the per-mesh override map. A character that isn't the active one
  // keeps its overrides in the roster, so the write goes there instead.
  setMeshesAlpha: (uuids, alpha, characterId = null) =>
    set((s) => {
      const patch = (map) => {
        const next = { ...map }
        for (const uuid of uuids) next[uuid] = { outline: true, shading: 'full', ...map[uuid], alpha }
        return next
      }
      if (characterId != null && characterId !== s.activeCharacterId && s.characters[characterId]) {
        const c = s.characters[characterId]
        return { characters: { ...s.characters, [characterId]: { ...c, meshOverrides: patch(c.meshOverrides || {}) } } }
      }
      return { meshOverrides: patch(s.meshOverrides) }
    }),

  // Recolour a set of meshes — one entry per mesh in the per-mesh override map,
  // so it saves/loads, copies with a character and applies to props exactly
  // like the other per-mesh settings. `patch` is { color?: '#rrggbb'|null,
  // solid?: bool }; color: null clears the tint (and the solid flag) so the
  // part goes back to its loaded colours. 'solid' replaces the texture with the
  // flat colour instead of multiplying (tinting) it. A character that isn't the
  // active one keeps its overrides in the roster, so the write goes there.
  setMeshesColor: (uuids, patch, characterId = null) =>
    set((s) => {
      const write = (map) => {
        const next = { ...map }
        for (const uuid of uuids) {
          const merged = { outline: true, shading: 'full', ...map[uuid], ...patch }
          if (merged.color == null) {
            delete merged.color
            delete merged.solid
          }
          next[uuid] = merged
        }
        return next
      }
      if (characterId != null && characterId !== s.activeCharacterId && s.characters[characterId]) {
        const c = s.characters[characterId]
        return { characters: { ...s.characters, [characterId]: { ...c, meshOverrides: write(c.meshOverrides || {}) } } }
      }
      return { meshOverrides: write(s.meshOverrides) }
    }),

  // Reduce detail (see three/decimate.js): keep `ratio` (0.01 .. 1) of each target part's triangles.
  // Stored per part in the override map, so it saves/loads and copies with the part. ratio >= 1
  // clears it (full detail). `protect` keeps open edges / material borders fixed. A character that
  // isn't the active one keeps its overrides in the roster, so the write goes there.
  setMeshesDecimate: (uuids, patch, characterId = null) =>
    set((s) => {
      const write = (map) => {
        const next = { ...map }
        for (const uuid of uuids) {
          const base = { outline: true, shading: 'full', ...map[uuid] }
          const merged = { ratio: 1, protect: true, ...(base.decimate || {}), ...patch }
          if (!(merged.ratio < 0.9995)) delete base.decimate
          else base.decimate = { ratio: Math.max(0.01, merged.ratio), protect: merged.protect !== false }
          next[uuid] = base
        }
        return next
      }
      if (characterId != null && characterId !== s.activeCharacterId && s.characters[characterId]) {
        const c = s.characters[characterId]
        return { characters: { ...s.characters, [characterId]: { ...c, meshOverrides: write(c.meshOverrides || {}) } } }
      }
      return { meshOverrides: write(s.meshOverrides) }
    }),

  // Reduce texture size (see three/textureReduce.js): cap the textures of each target part at `max` px
  // on the longest side (null = as loaded). Stored per part in the override map, like the colour.
  setMeshesTextureMax: (uuids, max, characterId = null) =>
    set((s) => {
      const write = (map) => {
        const next = { ...map }
        for (const uuid of uuids) {
          const base = { outline: true, shading: 'full', ...map[uuid] }
          if (max) base.textureMax = Math.round(max)
          else delete base.textureMax
          next[uuid] = base
        }
        return next
      }
      if (characterId != null && characterId !== s.activeCharacterId && s.characters[characterId]) {
        const c = s.characters[characterId]
        return { characters: { ...s.characters, [characterId]: { ...c, meshOverrides: write(c.meshOverrides || {}) } } }
      }
      return { meshOverrides: write(s.meshOverrides) }
    }),

  // Edit ONE material of each target mesh (see three/surfaceMaterials.js): `targets` is
  // [{ uuid, slot }], `patch` a partial SlotLook where null removes a setting. Lives in
  // the per-mesh override map, so it saves/loads and copies like the other per-mesh
  // settings, and the whole-mesh colour (setMeshesColor) is left alone.
  setMeshesSlot: (targets, patch, characterId = null) =>
    set((s) => {
      const write = (map) => {
        const next = { ...map }
        for (const { uuid, slot } of targets) {
          const base = { outline: true, shading: 'full', ...next[uuid] }
          const slots = { ...(base.slots || {}) }
          const look = mergeLook(slots[slot], patch)
          if (look) slots[slot] = look
          else delete slots[slot]
          if (Object.keys(slots).length) base.slots = slots
          else delete base.slots
          next[uuid] = base
        }
        return next
      }
      if (characterId != null && characterId !== s.activeCharacterId && s.characters[characterId]) {
        const c = s.characters[characterId]
        return { characters: { ...s.characters, [characterId]: { ...c, meshOverrides: write(c.meshOverrides || {}) } } }
      }
      return { meshOverrides: write(s.meshOverrides) }
    }),

  // Per-part look switches in one go: { alpha?, outline?, castShadow?, shadowImmune?, rimImmune?, nightImmune?, name? }.
  // castShadow only ever stores `false` (the default is "casts"), so a cleared flag leaves the
  // override entry as it was before. A character that isn't the active one keeps its overrides in
  // the roster, so the write goes there.
  setMeshesLook: (uuids, patch, characterId = null) =>
    set((s) => {
      const write = (map) => {
        const next = { ...map }
        for (const uuid of uuids) {
          const merged = { outline: true, shading: 'full', ...map[uuid], ...patch }
          if (merged.castShadow !== false) delete merged.castShadow
          if (merged.flatten !== false) delete merged.flatten
          if (merged.flatShade !== false) delete merged.flatShade
          // Light & shadow switches that only ever store `true` (the default is "off").
          if (!merged.shadowImmune) delete merged.shadowImmune
          if (!merged.rimImmune) delete merged.rimImmune
          if (!merged.nightImmune) delete merged.nightImmune
          // A renamed part: an empty name goes back to the one the model came with.
          if ('name' in merged) {
            const clean = cleanPartName(merged.name)
            if (clean) merged.name = clean
            else delete merged.name
          }
          next[uuid] = merged
        }
        return next
      }
      if (characterId != null && characterId !== s.activeCharacterId && s.characters[characterId]) {
        const c = s.characters[characterId]
        return { characters: { ...s.characters, [characterId]: { ...c, meshOverrides: write(c.meshOverrides || {}) } } }
      }
      return { meshOverrides: write(s.meshOverrides) }
    }),

  setMeshVisible: (uuid, visible) =>
    set((s) => ({
      meshOverrides: {
        ...s.meshOverrides,
        [uuid]: { outline: true, shading: 'full', ...s.meshOverrides[uuid], visible },
      },
    })),

  // Several parts in one update. changes: [{ uuid, visible }]
  setMeshesVisibility: (changes) =>
    set((s) => {
      const meshOverrides = { ...s.meshOverrides }
      for (const { uuid, visible } of changes) {
        meshOverrides[uuid] = { outline: true, shading: 'full', ...meshOverrides[uuid], visible }
      }
      return { meshOverrides }
    }),

  // ---- Dangle bones (gravity/physics on selected bones — hair, accessories) ----
  // dangleChains: [{ id, name, boneNames, type, stiffness, gravity, damping, collideWithBones, collideWithMesh, collideWithSelf }]
  // per active character (see CHARACTER_FIELDS). boneNames is a flat set —
  // dangle.js works out the parent/child structure from the live skeleton.
  dangleEnabled: true,
  dangleChains: [],
  // Between keys, let the body carry the head and limbs along instead of aiming them at their next key (poseHold.js).
  limbsFollowBody: false,
  setLimbsFollowBody: (limbsFollowBody) => set({ limbsFollowBody: !!limbsFollowBody }),
  partRigBodyFollow: true,
  setPartRigBodyFollow: (partRigBodyFollow) => set({ partRigBodyFollow: !!partRigBodyFollow }),
  softClothEnabled: true,
  setSoftClothEnabled: (softClothEnabled) => set({ softClothEnabled: !!softClothEnabled }),

  setDangleEnabled: (dangleEnabled) => set({ dangleEnabled }),

  addDangleChain: (name, boneNames, type = 'dangle') =>
    set((s) => ({
      dangleChains: [
        ...s.dangleChains,
        {
          id: `dangle_${Date.now()}_${Math.floor(Math.random() * 1000)}`,
          name,
          boneNames,
          type: type === 'cloth' ? 'cloth' : 'dangle',
          stiffness: type === 'cloth' ? 0.4 : 0.15,
          gravity: type === 'cloth' ? 0.35 : 1,
          damping: type === 'cloth' ? 0.55 : 0.8,
          collideWithBones: false,
          collideWithMesh: false,
          collideWithSelf: false,
        },
      ],
    })),

  removeDangleChain: (id) =>
    set((s) => ({ dangleChains: s.dangleChains.filter((c) => c.id !== id) })),

  updateDangleChain: (id, patch) =>
    set((s) => ({
      dangleChains: s.dangleChains.map((c) => (c.id === id ? { ...c, ...patch } : c)),
    })),

  // ---- IK pins (hold hands / feet / any bone on a marker while the animation plays) ----
  // ikPins (per active character, see CHARACTER_FIELDS):
  //   [{ id, name, boneName, chainLength, enabled, weight, matchRotation,
  //      attachObjectId (null = fixed in the world), position, quaternion }]
  // position / quaternion are world values, or relative to the object when attached.
  // Edits go through three/ikpins.js (it records the undo steps and moves the markers).
  ikEnabled: true,
  ikPins: [],
  selectedIkPinId: null,
  showIkMarkers: true,
  setIkEnabled: (ikEnabled) => set({ ikEnabled }),
  setIkPins: (ikPins) => set({ ikPins }),
  setSelectedIkPinId: (selectedIkPinId) => set({ selectedIkPinId }),
  setShowIkMarkers: (showIkMarkers) => set({ showIkMarkers }),

  // ---- Flattener (flatten a head toward the camera for the 2D anime look) ----
  // flatteners (per active character, see CHARACTER_FIELDS), edited through three/flattener.js:
  //   [{ id, name, boneName, enabled, strength, start, falloff, thickness, headSize, pivotLocal, upLocal }]
  flattenerEnabled: true,
  flatteners: [],
  showFlattenerGuide: false,
  setFlattenerEnabled: (flattenerEnabled) => set({ flattenerEnabled }),
  setShowFlattenerGuide: (showFlattenerGuide) => set({ showFlattenerGuide }),

  // ---- Bone posing ----
  selectedBoneName: null, // "primary" bone — last one clicked; drives the panel's single-target controls
  selectedBoneNames: [], // full multi-selection (rotate-only group gizmo); always includes selectedBoneName when non-empty
  boneFilter: '', // text filter for the bone tree
  deformOnly: false, // hide helper bones (_end/twist/vol/DEF- rule; set per rig on load)
  transformSpace: 'local', // gizmo rotation space: 'local' | 'world'
  showBones: true, // show the pickable bone-dot overlay + gizmo
  // Pose mode's overlay style: 'bones' is the classic per-joint dot overlay;
  // 'parts' highlights whole body-part regions (arm, leg, torso…) instead —
  // click a region to select and move its whole limb via IK, without having
  // to find and click the exact joint dot.
  boneViewMode: 'bones', // default to the Bones overlay; saved/restored per-project (see getProjectData/applyProjectData)
  setBoneViewMode: (boneViewMode) => set({ boneViewMode }),
  transformOuterRing: 'resize', // what the grey outer ring of the combined Transform widget does: 'resize' | 'rotate'
  setTransformOuterRing: (mode) => set({ transformOuterRing: mode === 'rotate' ? 'rotate' : 'resize' }),

  // ---- Appearance & accessibility (applied to the page by src/appearance.js) ----
  uiTheme: 'dark', // 'dark' | 'light' | 'system'
  uiHighContrast: false,
  uiTextScale: 1, // text size multiplier, UI_SCALE_MIN..UI_SCALE_MAX
  uiControlScale: 1, // button / field / slider size multiplier
  uiReduceMotion: 'system', // 'system' (follow the OS) | 'on' | 'off'
  uiStrongFocus: false, // thick, always-obvious keyboard focus outline
  uiEasySliders: false, // larger slider hit area, Shift+arrow big steps, mouse wheel on a focused slider
  uiReadableFont: false, // a wide, clear font with a little extra letter spacing
  uiTextSpacing: false, // more space between lines
  uiUnderlineLinks: false,
  uiColors: {}, // per-colour overrides on top of the theme: { accent: '#...', ... }
  sidebarHidden: false, // title bar toggle / Ctrl+B: hide the side panel for a full-width 3D view
  setSidebarHidden: (v) => set({ sidebarHidden: !!v }),
  toggleSidebar: () => set((s) => ({ sidebarHidden: !s.sidebarHidden })),
  setUiTheme: (uiTheme) => set({ uiTheme: ['light', 'system'].includes(uiTheme) ? uiTheme : 'dark' }),
  setUiHighContrast: (v) => set({ uiHighContrast: !!v }),
  setUiTextScale: (v) => set({ uiTextScale: clampUiScale(v) }),
  setUiControlScale: (v) => set({ uiControlScale: clampUiScale(v) }),
  setUiReduceMotion: (v) => set({ uiReduceMotion: ['on', 'off'].includes(v) ? v : 'system' }),
  setUiStrongFocus: (v) => set({ uiStrongFocus: !!v }),
  setUiEasySliders: (v) => set({ uiEasySliders: !!v }),
  setUiReadableFont: (v) => set({ uiReadableFont: !!v }),
  setUiTextSpacing: (v) => set({ uiTextSpacing: !!v }),
  setUiUnderlineLinks: (v) => set({ uiUnderlineLinks: !!v }),
  setUiColor: (key, value) =>
    set((s) => {
      const uiColors = { ...s.uiColors }
      // null, or anything that isn't #rrggbb, means "use the theme's colour".
      if (typeof value === 'string' && /^#[0-9a-f]{6}$/i.test(value)) uiColors[key] = value.toLowerCase()
      else delete uiColors[key]
      return { uiColors }
    }),
  setUiColors: (uiColors) => set({ uiColors: uiColors && typeof uiColors === 'object' ? { ...uiColors } : {} }),
  showAllPartHighlights: false, // Parts view: tint every region faintly, not just hover/selected
  setShowAllPartHighlights: (showAllPartHighlights) => set({ showAllPartHighlights }),
  ignorePhysicsParts: false, // Parts view: leave dangle/cloth bones out of the regions (off = they act as part of their limb)
  setIgnorePhysicsParts: (ignorePhysicsParts) => set({ ignorePhysicsParts }),
  showPhysicsPartsOnly: false, // Bones + Parts views: highlight only dangle/cloth bone chains
  setShowPhysicsPartsOnly: (showPhysicsPartsOnly) => set({ showPhysicsPartsOnly }),
  rotationSnap: false, // rotate in 15° steps (hold Shift for the opposite)
  limbLimits: true, // keep new poses (and the ragdoll) inside natural joint ranges
  lockHipMovement: false,
  hipMovementMode: 'limit',
  poseClipboard: null, // a copied pose ({ format:'pose-v1', bones:{...} }) for paste
  // Bumped by the posing engine on every pose edit (gizmo drag, undo, reset…)
  // so the rotation sliders can re-read the selected bone's angles.
  poseVersion: 0,

  setPoseClipboard: (poseClipboard) => set({ poseClipboard }),
  setRotationSnap: (rotationSnap) => set({ rotationSnap }),
  setLimbLimits: (limbLimits) => set({ limbLimits }),
  setLockHipMovement: (lockHipMovement) => set({ lockHipMovement }),
  setHipMovementMode: (mode) => set({ hipMovementMode: mode === 'follow' ? 'follow' : 'limit' }),
  bumpPoseVersion: () => set((s) => ({ poseVersion: s.poseVersion + 1 })),

  // Pose (bone) mode's gizmo: 'rotate' is plain FK; 'translate' is an IK move
  // (drag a joint and its ancestor chain swings to follow, within its reach
  // and limb limits). No 'scale' — a bone has no size of its own.
  boneGizmoMode: 'rotate',
  setBoneGizmoMode: (boneGizmoMode) => set({ boneGizmoMode }),

  // Box/marquee-select support: set the whole selection at once from
  // everything the drag-rectangle enclosed. `additive` merges with the
  // current selection (Shift held at release) instead of replacing it.
  setBoneSelection: (names, additive) =>
    set((s) => {
      const merged = additive ? [...new Set([...s.selectedBoneNames, ...names])] : [...names]
      return {
        selectedBoneName: merged.length ? merged[merged.length - 1] : null,
        selectedBoneNames: merged,
        selectedObjectId: null,
        selectedObjectIds: [],
        selectedCameraId: null,
        selectedLightId: null,
      }
    }),

  setSelectedBoneName: (selectedBoneName) =>
    // Selecting a bone deselects any scene object/camera/light (one gizmo at a time).
    set(
      selectedBoneName != null
        ? { selectedBoneName, selectedBoneNames: [selectedBoneName], selectedObjectId: null, selectedObjectIds: [], selectedCameraId: null, selectedLightId: null }
        : { selectedBoneName, selectedBoneNames: [] },
    ),
  // Shift/Ctrl-click support: add or remove one bone from the current
  // selection instead of replacing it, so several joints can be rotated
  // together with one gizmo (rotate mode only — see posing.js's selectBones).
  // A plain click (additive=false) behaves like setSelectedBoneName.
  toggleBoneSelection: (name, additive) =>
    set((s) => {
      if (!additive) {
        return {
          selectedBoneName: name,
          selectedBoneNames: name != null ? [name] : [],
          selectedObjectId: null,
          selectedObjectIds: [],
          selectedCameraId: null,
          selectedLightId: null,
        }
      }
      const already = s.selectedBoneNames.includes(name)
      const selectedBoneNames = already
        ? s.selectedBoneNames.filter((n) => n !== name)
        : [...s.selectedBoneNames, name]
      const selectedBoneName = already
        ? (s.selectedBoneName === name ? selectedBoneNames[selectedBoneNames.length - 1] ?? null : s.selectedBoneName)
        : name
      return {
        selectedBoneName,
        selectedBoneNames,
        selectedObjectId: null,
        selectedObjectIds: [],
        selectedCameraId: null,
        selectedLightId: null,
      }
    }),

  // ---- Mesh editing (Mesh mode) ----
  selectedMeshUuid: null, // "primary" part — last one picked; drives the panel's single-part controls
  // A part the 3D view's right-click menu asked to rename: the Parts panel turns that row into a text box.
  partRenameRequest: null,
  setPartRenameRequest: (uuid) => set({ partRenameRequest: uuid }),
  selectedMeshUuids: [], // full multi-selection (group gizmo); always includes selectedMeshUuid when non-empty
  meshGizmoMode: 'translate', // 'translate' | 'rotate' | 'scale'
  // When on, dragging a shape key also drives same-named shape keys on other
  // meshes of this character that sit close by (e.g. teeth/eyes/eyebrows
  // exported as separate meshes from the face). Off = only the selected mesh.
  linkedShapeKeys: true,
  // Bumped by the mesh-edit engine on every edit (gizmo drag, undo, reset…)
  // so the transform fields can re-read the selected part's values.
  meshVersion: 0,
  // Bumped when shape-key values change behind the panels' backs (undo / redo of a slider), so they read them again.
  shapeKeyVersion: 0,

  setSelectedMeshUuid: (selectedMeshUuid) =>
    set({ selectedMeshUuid, selectedMeshUuids: selectedMeshUuid != null ? [selectedMeshUuid] : [] }),

  // Shift/Ctrl-click: add or remove one part from the current selection
  // instead of replacing it, so several parts can be moved/rotated/resized/
  // recoloured together. A plain click (additive=false) behaves like
  // setSelectedMeshUuid. Mirrors toggleBoneSelection / toggleObjectSelection.
  toggleMeshSelection: (uuid, additive) =>
    set((s) => {
      if (!additive) {
        return { selectedMeshUuid: uuid, selectedMeshUuids: uuid != null ? [uuid] : [] }
      }
      if (uuid == null) return {}
      const already = s.selectedMeshUuids.includes(uuid)
      const selectedMeshUuids = already
        ? s.selectedMeshUuids.filter((u) => u !== uuid)
        : [...s.selectedMeshUuids, uuid]
      const selectedMeshUuid = already
        ? (s.selectedMeshUuid === uuid ? selectedMeshUuids[selectedMeshUuids.length - 1] ?? null : s.selectedMeshUuid)
        : uuid
      return { selectedMeshUuid, selectedMeshUuids }
    }),

  // Box/marquee-select: set the whole selection from everything the drag
  // rectangle enclosed. `additive` (Shift held at release) merges with the
  // current selection instead of replacing it.
  setMeshSelection: (uuids, additive) =>
    set((s) => {
      const merged = additive ? [...new Set([...s.selectedMeshUuids, ...uuids])] : [...uuids]
      return {
        selectedMeshUuid: merged.length ? merged[merged.length - 1] : null,
        selectedMeshUuids: merged,
      }
    }),
  setMeshGizmoMode: (meshGizmoMode) => set({ meshGizmoMode }),
  setLinkedShapeKeys: (linkedShapeKeys) => set({ linkedShapeKeys }),
  bumpMeshVersion: () => set((s) => ({ meshVersion: s.meshVersion + 1 })),
  bumpShapeKeyVersion: () => set((s) => ({ shapeKeyVersion: s.shapeKeyVersion + 1 })),

  setBoneFilter: (boneFilter) => set({ boneFilter }),
  setDeformOnly: (deformOnly) => set({ deformOnly }),
  // Bones view: leave the bones of dangle chains / Add bones groups out of the dots and the bone list.
  hideDangleBones: false,
  setHideDangleBones: (hideDangleBones) => set({ hideDangleBones }),
  setTransformSpace: (transformSpace) => set({ transformSpace }),
  setShowBones: (showBones) => set({ showBones }),

  // ---- Scene objects (props / backgrounds) ----
  sceneObjects: [], // [{ id, name, format }] — independent of the character
  objectAnimData: {}, // { [animationKey]: [{ time, position, quaternion, scale }] }
  objectAttachmentData: {}, // { [animationKey]: { base, keys: [{ time, boneName, characterId, transform }] } }
  objectAnimDuration: 2,
  objectAnimTime: 0,
  objectAnimPlaying: false,
  audioTrack: null, // the scene's sound: { file, name, duration, start, volume, muted } (see three/audioTrack.js)
  globalTime: 0, // playhead of the "All animation" timeline (every character + object at once)
  setGlobalTime: (globalTime) => set({ globalTime }),
  stopAtFirstClipEnd: false,
  setStopAtFirstClipEnd: (stopAtFirstClipEnd) => set({ stopAtFirstClipEnd }),
  objectAutoKeyMovement: false,
  setObjectAnimDuration: (objectAnimDuration) => set({ objectAnimDuration }),
  setObjectAnimTime: (objectAnimTime) => set({ objectAnimTime }),
  setObjectAnimPlaying: (objectAnimPlaying) => set({ objectAnimPlaying }),
  setObjectAutoKeyMovement: (objectAutoKeyMovement) => set({ objectAutoKeyMovement }),
  // `carryAfter` (Carry edits forward): a new size is also applied to every later key of this object.
  addObjectTransformKeyframe: (animationKey, time, transform, carryAfter = false) =>
    set((s) => {
      const objectAnimData = { ...s.objectAnimData }
      objectAnimData[animationKey] = keyTransform(objectAnimData[animationKey], time, transform, carryAfter)
      return { objectAnimData }
    }),
  deleteObjectTransformKeyframe: (animationKey, time) =>
    set((s) => {
      const objectAnimData = { ...s.objectAnimData }
      const keys = (objectAnimData[animationKey] || []).filter((key) => Math.abs(key.time - time) > 1e-6)
      if (keys.length) objectAnimData[animationKey] = keys
      else delete objectAnimData[animationKey]
      return { objectAnimData }
    }),
  // Batch version: removes several keys in one store update so it is a single undo step.
  deleteObjectTransformKeyframes: (animationKey, times) =>
    set((s) => {
      const near = (key) => times.some((t) => Math.abs(key.time - t) <= 1e-6)
      const objectAnimData = { ...s.objectAnimData }
      const keys = (objectAnimData[animationKey] || []).filter((key) => !near(key))
      if (keys.length) objectAnimData[animationKey] = keys
      else delete objectAnimData[animationKey]
      return { objectAnimData }
    }),
  removeObjectAnimationTrack: (animationKey) =>
    set((s) => {
      if (
        !animationKey ||
        (!s.objectAnimData[animationKey] && !s.objectAttachmentData[animationKey])
      ) return {}
      const objectAnimData = { ...s.objectAnimData }
      delete objectAnimData[animationKey]
      const objectAttachmentData = { ...s.objectAttachmentData }
      delete objectAttachmentData[animationKey]
      return { objectAnimData, objectAttachmentData }
    }),
  clearObjectAnimation: () =>
    set({ objectAnimData: {}, objectAttachmentData: {}, objectAnimTime: 0, objectAnimPlaying: false }),
  selectedObjectId: null, // "primary" selection — last one clicked; drives the panel's single-target controls
  selectedObjectIds: [], // full multi-selection (always includes selectedObjectId when non-empty)
  objectMode: 'translate', // gizmo mode: 'translate' | 'rotate' | 'scale'

  addSceneObject: (obj) =>
    set((s) => ({
      sceneObjects: [...s.sceneObjects, { visible: true, ...obj }],
      selectedObjectId: obj.id,
      selectedObjectIds: [obj.id],
      selectedBoneName: null, selectedBoneNames: [], // mutually exclusive with bone/camera/light selection
      selectedCameraId: null,
      selectedLightId: null,
      // …and with a selected mesh PART. Mesh mode has its own Move/Rotate/Resize gizmo
      // on the picked part, and nothing else clears it when a new object is selected —
      // so importing/pasting an object while in Mesh mode left that gizmo sitting on the
      // previously selected part, with the new object's gizmo hidden (Object-mode only).
      // The new object is the selection now: drop the part and show its gizmo.
      selectedMeshUuid: null,
      selectedMeshUuids: [],
      mode: s.mode === 'mesh' ? 'object' : s.mode,
    })),
  setObjectVisible: (id, visible) =>
    set((s) => ({
      sceneObjects: s.sceneObjects.map((o) => (o.id === id ? { ...o, visible } : o)),
    })),
  // Several objects in one update. changes: [{ id, visible }]
  setObjectsVisibility: (changes) =>
    set((s) => {
      const next = new Map(changes.map((c) => [c.id, c.visible]))
      return { sceneObjects: s.sceneObjects.map((o) => (next.has(o.id) ? { ...o, visible: next.get(o.id) } : o)) }
    }),
  setObjectStyle: (id, style) =>
    set((s) => ({
      sceneObjects: s.sceneObjects.map((o) => (o.id === id ? { ...o, style } : o)),
    })),
  renameSceneObject: (id, name) =>
    set((s) => ({
      sceneObjects: s.sceneObjects.map((o) => (o.id === id ? { ...o, name } : o)),
    })),
  setObjectOutline: (id, outline) =>
    set((s) => ({
      sceneObjects: s.sceneObjects.map((o) => (o.id === id ? { ...o, outline } : o)),
    })),
  setNight: (patch) => set((s) => ({ night: normalizeNight({ ...s.night, ...patch }) })),
  // Per object or character: ignore Night mode (stays in full daylight).
  setObjectNightImmune: (id, nightImmune) =>
    set((s) => ({
      sceneObjects: s.sceneObjects.map((o) => (o.id === id ? { ...o, nightImmune } : o)),
    })),
  // Per object or character: never darkened by shadows from other objects.
  setObjectShadowImmune: (id, shadowImmune) =>
    set((s) => ({
      sceneObjects: s.sceneObjects.map((o) => (o.id === id ? { ...o, shadowImmune } : o)),
    })),
  // Per object or character: ignores rim lighting (the edge highlight of the Lighting tab).
  setObjectRimImmune: (id, rimImmune) =>
    set((s) => ({
      sceneObjects: s.sceneObjects.map((o) => (o.id === id ? { ...o, rimImmune } : o)),
    })),
  // Soft cloth / swing zones (see three/softcloth.js): replace a mesh's whole zone list.
  setMeshSoftZones: (uuid, zones) =>
    set((s) => {
      const base = { outline: true, shading: 'full', ...s.meshOverrides[uuid] }
      if (zones && zones.length) base.softZones = zones
      else delete base.softZones
      return { meshOverrides: { ...s.meshOverrides, [uuid]: base } }
    }),

  // Regions (per-face looks, see three/regions.js): replace a mesh's whole region list.
  setMeshRegions: (uuid, regions) =>
    set((s) => {
      const base = { outline: true, shading: 'full', ...s.meshOverrides[uuid] }
      if (regions && regions.length) base.regions = regions
      else delete base.regions
      return { meshOverrides: { ...s.meshOverrides, [uuid]: base } }
    }),
  // Mirror a light's range / cone / preset changes into the panel's list entry.
  patchSceneLight: (id, patch) =>
    set((s) => ({
      sceneLights: s.sceneLights.map((lt) => (lt.id === id ? { ...lt, ...patch } : lt)),
    })),
  setObjectCastShadow: (id, castShadow) =>
    set((s) => ({
      sceneObjects: s.sceneObjects.map((o) => (o.id === id ? { ...o, castShadow } : o)),
    })),
  // attachedBoneName: null when un-attached, else the bone it's parented to
  // (e.g. a sword riding the character's right-hand bone).
  setObjectAttachment: (id, attachedBoneName) =>
    set((s) => ({
      sceneObjects: s.sceneObjects.map((o) => (o.id === id ? { ...o, attachedBoneName } : o)),
    })),
  // Which prop (if any) an object is attached to — shown on its row, and what Attach to object edits.
  setObjectParent: (id, attachedToObjectId) =>
    set((s) => ({
      sceneObjects: s.sceneObjects.map((o) => (o.id === id ? { ...o, attachedToObjectId } : o)),
    })),
  setObjectAttachmentTrack: (animationKey, track) =>
    set((s) => ({
      objectAttachmentData: { ...s.objectAttachmentData, [animationKey]: track },
    })),
  removeObjectAttachmentKey: (animationKey, time) =>
    set((s) => {
      const track = s.objectAttachmentData[animationKey]
      if (!track) return {}
      const keys = track.keys.filter((key) => Math.abs(key.time - time) > 1e-6)
      const objectAttachmentData = { ...s.objectAttachmentData }
      if (keys.length) objectAttachmentData[animationKey] = { ...track, keys }
      else delete objectAttachmentData[animationKey]
      return { objectAttachmentData }
    }),
  removeObjectAttachmentTrack: (animationKey) =>
    set((s) => {
      if (!animationKey || !s.objectAttachmentData[animationKey]) return {}
      const objectAttachmentData = { ...s.objectAttachmentData }
      delete objectAttachmentData[animationKey]
      return { objectAttachmentData }
    }),
  removeSceneObject: (id) =>
    set((s) => ({
      sceneObjects: s.sceneObjects.filter((o) => o.id !== id),
      selectedObjectId: s.selectedObjectId === id ? null : s.selectedObjectId,
      selectedObjectIds: s.selectedObjectIds.filter((oid) => oid !== id),
    })),
  // Replace the selection outright with a single object (or clear it). Used
  // by plain (non-modifier) clicks, cycling through the list, and anywhere
  // else that should collapse a multi-selection back down to one.
  setSelectedObjectId: (id) =>
    set(
      id != null
        ? {
            selectedObjectId: id,
            selectedObjectIds: [id],
            selectedBoneName: null,
            selectedBoneNames: [],
            selectedCameraId: null,
            selectedLightId: null,
          }
        : { selectedObjectId: id, selectedObjectIds: [] },
    ),
  // Shift/Ctrl-click support: add or remove one object from the current
  // selection instead of replacing it, so several props/characters can be
  // moved, rotated or resized together with one gizmo. A plain click
  // (additive=false) behaves like setSelectedObjectId.
  toggleObjectSelection: (id, additive) =>
    set((s) => {
      if (!additive) {
        return {
          selectedObjectId: id,
          selectedObjectIds: id != null ? [id] : [],
          selectedBoneName: null,
          selectedBoneNames: [],
          selectedCameraId: null,
          selectedLightId: null,
        }
      }
      const already = s.selectedObjectIds.includes(id)
      const selectedObjectIds = already
        ? s.selectedObjectIds.filter((oid) => oid !== id)
        : [...s.selectedObjectIds, id]
      const selectedObjectId = already
        ? (s.selectedObjectId === id ? selectedObjectIds[selectedObjectIds.length - 1] ?? null : s.selectedObjectId)
        : id
      return {
        selectedObjectId,
        selectedObjectIds,
        selectedBoneName: null,
        selectedBoneNames: [],
        selectedCameraId: null,
        selectedLightId: null,
      }
    }),

  // Box/marquee-select support: set the whole object selection at once from
  // everything the drag-rectangle enclosed. `additive` merges with the
  // current selection (Shift held at release) instead of replacing it.
  setObjectSelection: (ids, additive) =>
    set((s) => {
      const merged = additive ? [...new Set([...s.selectedObjectIds, ...ids])] : [...ids]
      return {
        selectedObjectId: merged.length ? merged[merged.length - 1] : null,
        selectedObjectIds: merged,
        selectedBoneName: null,
        selectedBoneNames: [],
        selectedCameraId: null,
        selectedLightId: null,
      }
    }),
  setObjectMode: (objectMode) => set({ objectMode }),

  // ---- Scene cameras ----
  sceneClipboardType: null,
  setSceneClipboardType: (sceneClipboardType) => set({ sceneClipboardType }),
  sceneCameras: [], // [{ id, name, fov }] — placeable cameras, independent of the model
  // Which scene object (prop/character id) each camera / light is attached to —
  // { [cameraId]: objectId }. Absent = free-standing.
  cameraAttachments: {},
  lightAttachments: {},
  setCameraAttachment: (id, objectId) =>
    set((s) => {
      const next = { ...s.cameraAttachments }
      if (objectId == null) delete next[id]
      else next[id] = objectId
      return { cameraAttachments: next }
    }),
  setLightAttachment: (id, objectId) =>
    set((s) => {
      const next = { ...s.lightAttachments }
      if (objectId == null) delete next[id]
      else next[id] = objectId
      return { lightAttachments: next }
    }),
  selectedCameraId: null, // camera the gizmo is attached to
  cameraGizmoMode: 'translate', // 'translate' | 'rotate'
  viewCameraId: null, // camera the viewport looks through (null = free view)

  addSceneCamera: (cam) =>
    set((s) => ({
      sceneCameras: [...s.sceneCameras, cam],
      selectedCameraId: cam.id,
      selectedObjectId: null, // one gizmo at a time
      selectedObjectIds: [],
      selectedBoneName: null,
      selectedBoneNames: [],
      selectedLightId: null,
    })),
  removeSceneCamera: (id) =>
    set((s) => ({
      sceneCameras: s.sceneCameras.filter((cam) => cam.id !== id),
      selectedCameraId: s.selectedCameraId === id ? null : s.selectedCameraId,
      viewCameraId: s.viewCameraId === id ? null : s.viewCameraId,
    })),
  // Camera keyframes and cuts are stored under the camera's NAME, so a rename has to
  // move them across or the camera would lose its animation.
  renameSceneCamera: (id, name) =>
    set((s) => {
      const old = s.sceneCameras.find((cam) => cam.id === id)?.name
      if (old == null || old === name) return {}
      const cameras = { ...(s.animData.cameras || {}) }
      if (cameras[old]) {
        cameras[name] = cameras[old]
        delete cameras[old]
      }
      const cuts = (s.animData.cuts || []).map((k) => (k.camera === old ? { ...k, camera: name } : k))
      return {
        sceneCameras: s.sceneCameras.map((cam) => (cam.id === id ? { ...cam, name } : cam)),
        animData: { ...s.animData, cameras, cuts },
      }
    }),
  setSceneCameras: (sceneCameras) => set({ sceneCameras }),
  setSelectedCameraId: (id) =>
    set(
      id != null
        ? { selectedCameraId: id, selectedObjectId: null, selectedObjectIds: [], selectedBoneName: null, selectedBoneNames: [], selectedLightId: null }
        : { selectedCameraId: id },
    ),
  setCameraGizmoMode: (cameraGizmoMode) => set({ cameraGizmoMode }),
  setCameraFov: (id, fov) =>
    set((s) => ({
      sceneCameras: s.sceneCameras.map((cam) => (cam.id === id ? { ...cam, fov } : cam)),
    })),
  setViewCameraId: (viewCameraId) => set({ viewCameraId }),

  // ---- Scene lights ----
  sceneLights: [], // [{ id, name, color, intensity, castShadow, directional }] — placeable lights
  selectedLightId: null, // light the gizmo is attached to

  addSceneLight: (light) =>
    set((s) => ({
      sceneLights: [...s.sceneLights, { visible: true, ...light }],
      selectedLightId: light.id,
      selectedObjectId: null, // one gizmo at a time
      selectedObjectIds: [],
      selectedCameraId: null,
      selectedBoneName: null,
      selectedBoneNames: [],
    })),
  removeSceneLight: (id) =>
    set((s) => ({
      sceneLights: s.sceneLights.filter((lt) => lt.id !== id),
      selectedLightId: s.selectedLightId === id ? null : s.selectedLightId,
    })),
  // Light keyframes are stored under the light's NAME — move them with a rename.
  renameSceneLight: (id, name) =>
    set((s) => {
      const old = s.sceneLights.find((lt) => lt.id === id)?.name
      if (old == null || old === name) return {}
      const lights = { ...(s.animData.lights || {}) }
      if (lights[old]) {
        lights[name] = lights[old]
        delete lights[old]
      }
      return {
        sceneLights: s.sceneLights.map((lt) => (lt.id === id ? { ...lt, name } : lt)),
        animData: { ...s.animData, lights },
      }
    }),
  setSceneLights: (sceneLights) => set({ sceneLights }),
  setSceneLightVisible: (id, visible) =>
    set((s) => ({
      sceneLights: s.sceneLights.map((light) => (light.id === id ? { ...light, visible } : light)),
    })),
  setSelectedLightId: (id) =>
    set(
      id != null
        ? { selectedLightId: id, selectedObjectId: null, selectedObjectIds: [], selectedCameraId: null, selectedBoneName: null, selectedBoneNames: [] }
        : { selectedLightId: id },
    ),
  setLightColor: (id, color) =>
    set((s) => ({
      sceneLights: s.sceneLights.map((lt) => (lt.id === id ? { ...lt, color } : lt)),
    })),
  // Renamed from setLightIntensity: that name collided with the key-light
  // intensity setter above (single arg, global) and was silently shadowing
  // it, so the key-light slider in MaterialPanel was calling this per-prop
  // setter instead — wrong signature, no effect.
  setPropLightIntensity: (id, intensity) =>
    set((s) => ({
      sceneLights: s.sceneLights.map((lt) => (lt.id === id ? { ...lt, intensity } : lt)),
    })),
  setLightCastShadow: (id, castShadow) =>
    set((s) => ({
      sceneLights: s.sceneLights.map((lt) => (lt.id === id ? { ...lt, castShadow } : lt)),
    })),
  setLightDirectional: (id, directional) =>
    set((s) => ({
      sceneLights: s.sceneLights.map((lt) => (lt.id === id ? { ...lt, directional } : lt)),
    })),

  // ---- Animation ----
  playback: 'stopped', // 'stopped' | 'playing' | 'paused'
  // Camera cuts/keys move the VIEW itself, which is disorienting while you're
  // mid-edit on a normal Play. Off by default — Export's Preview/Record
  // buttons apply them regardless of this toggle, since that's the point of
  // a recorded shot.
  // The free view travels with the active character as the timeline moves (see three/followCharacter.js). Per project.
  mainCameraFollows: false,
  setMainCameraFollows: (on) => set({ mainCameraFollows: !!on }),
  followCameraCuts: false,
  setFollowCameraCuts: (followCameraCuts) => set({ followCameraCuts }),
  // Off (default): each clip plays only its own keyed positions — a clip with
  // none plays exactly as it was made. On: the character's keyed positions /
  // part and shape-key edits stay layered on top of whichever clip is chosen.
  carryKeysAcrossClips: false,
  setCarryKeysAcrossClips: (carryKeysAcrossClips) => set({ carryKeysAcrossClips }),
  removeClipMovement: false,
  setRemoveClipMovement: (removeClipMovement) => set({ removeClipMovement }),
  playbackSource: 'edit', // 'clip' (baked) | 'edit' (in-app keyframes)
  activeClipName: null, // selected clip (baked or imported)
  importedClipNames: [], // names of retargeted BVH mocap clips
  loop: true,
  speed: 1,
  manageClipsRequested: false, // set by the title bar's Animation > Manage clips…; the Animate panel opens its clip tools and clears it
  setManageClipsRequested: (manageClipsRequested) => set({ manageClipsRequested }),
  // Title bar Animation menu → Animate panel: { action: 'playPause' | 'stepBack' | 'stepForward' | 'start' | 'end' |
  // 'keyPosition', n } (n makes repeats distinct). The Animate panel runs it with its own handlers and clears it.
  transportRequest: null,
  requestTransport: (action) => set((s) => ({ transportRequest: { action, n: (s.transportRequest?.n || 0) + 1 } })),
  clearTransportRequest: () => set({ transportRequest: null }),
  // When true, editing a root (character world-placement) keyframe shifts
  // every LATER keyframe by the same delta — so nudging where a walk clip
  // is at frame 20 carries every step after it along, instead of leaving
  // them planted where they were.
  rippleRootEdit: false,
  // Blend nearby frames: a keyed edit also eases the frames around it toward it (radius in frames).
  blendNearbyEdits: false,
  blendNearbyFrames: 8,
  // "Replace edits forward": instead of carrying the change, every later key takes the new value outright.
  // Scope is 'movement' (position + facing), 'pose' (joint rotations) or 'both'. Off whenever carrying is on.
  replaceEditsForward: false,
  replaceEditsScope: 'both',
  // When true, dragging the character with the move gizmo while building a
  // "Make your own" clip automatically records a root keyframe at the
  // playhead — no need to remember to press "Keyframe position" afterwards.
  autoKeyMovement: false,
  clipSpeedVersion: 0, // bumped when a clip's speed curve changes (the clip itself lives in the animation engine)
  // Motion path: outline the frames before and after the current one (see motionPath.js).
  motionPath: false,
  motionPathCount: 1, // outlines on each side
  motionPathGap: 1, // frames between them
  motionPathOpacity: 1, // how strongly they show, 0.05 to 1
  duration: 0, // current source duration (seconds)
  currentTime: 0, // playhead (updated during playback)

  setPlayback: (playback) => set({ playback }),
  setPlaybackSource: (playbackSource) => set({ playbackSource }),
  setActiveClipName: (activeClipName) => set({ activeClipName }),
  addImportedClipName: (name) =>
    set((s) => ({ importedClipNames: [...s.importedClipNames, name] })),
  renameImportedClipName: (oldName, newName) =>
    set((s) => ({
      importedClipNames: s.importedClipNames.map((n) => (n === oldName ? newName : n)),
    })),
  removeImportedClipName: (name) =>
    set((s) => ({ importedClipNames: s.importedClipNames.filter((n) => n !== name) })),
  setLoop: (loop) => set({ loop }),
  setSpeed: (speed) => set({ speed }),
  setRippleRootEdit: (rippleRootEdit) =>
    set((s) => ({
      rippleRootEdit,
      replaceEditsForward: rippleRootEdit ? false : s.replaceEditsForward,
      blendNearbyEdits: rippleRootEdit ? false : s.blendNearbyEdits,
    })),
  setBlendNearbyEdits: (blendNearbyEdits) =>
    set((s) => ({
      blendNearbyEdits,
      rippleRootEdit: blendNearbyEdits ? false : s.rippleRootEdit,
      replaceEditsForward: blendNearbyEdits ? false : s.replaceEditsForward,
    })),
  setBlendNearbyFrames: (n) => set({ blendNearbyFrames: Math.max(1, Math.min(30, Math.round(Number(n)) || 8)) }),
  setReplaceEditsForward: (replaceEditsForward) =>
    set((s) => ({
      replaceEditsForward,
      rippleRootEdit: replaceEditsForward ? false : s.rippleRootEdit,
      blendNearbyEdits: replaceEditsForward ? false : s.blendNearbyEdits,
    })),
  setReplaceEditsScope: (replaceEditsScope) => set({ replaceEditsScope }),
  setAutoKeyMovement: (autoKeyMovement) => set({ autoKeyMovement }),
  setMotionPath: (motionPath) => set({ motionPath: !!motionPath }),
  setMotionPathCount: (n) => set({ motionPathCount: Math.max(1, Math.min(5, Math.round(Number(n)) || 1)) }),
  setMotionPathOpacity: (n) => set({ motionPathOpacity: Math.max(0.05, Math.min(1, Number(n) || 1)) }),
  setMotionPathGap: (n) => set({ motionPathGap: Math.max(1, Math.min(12, Math.round(Number(n)) || 1)) }),
  setDuration: (duration) => set({ duration }),
  setCurrentTime: (currentTime) => set({ currentTime }),

  // In-app keyframe animation. tracks: { [boneName]: [{ time, quat:[x,y,z,w] }] }
  animFps: 24,
  animDuration: 2,
  insertTime: 0, // where "Add keyframe" inserts (seconds)
  // tracks = bone rotations; root = character world motion [{ time, pos:[3], quat:[4] }];
  // meshes = part motion keyed by mesh INDEX [{ time, pos:[3], quat:[4], scale:[3] }];
  // cameras = camera transforms keyed by NAME [{ time, pos:[3], quat:[4], scale:[3]? }];
  // lights = light transforms keyed by NAME [{ time, pos:[3], quat:[4]?, scale:[3]?, color, intensity }];
  // cuts = camera switches [{ time, camera: name }] — the view hard-cuts to that
  // camera from that time on during playback (one cut per time)
  animData: { tracks: {}, root: [], meshes: {}, cameras: {}, cuts: [], lights: {} },

  setAnimFps: (animFps) => set({ animFps }),
  setAnimDuration: (animDuration) => set({ animDuration }),
  setInsertTime: (insertTime) => set({ insertTime }),
  setAnimData: (animData) =>
    set({
      animData: {
        tracks: animData.tracks || {},
        root: animData.root || [],
        meshes: animData.meshes || {},
        cameras: animData.cameras || {},
        cuts: animData.cuts || [],
        morphs: animData.morphs || {},
        lights: animData.lights || {},
      },
    }),
  clearAnim: () =>
    set({ animData: { tracks: {}, root: [], meshes: {}, cameras: {}, cuts: [], morphs: {}, lights: {} } }),

  // Insert/replace a camera cut: from this time on, the view is this camera.
  addCameraCut: (time, camera) =>
    set((s) => {
      const cuts = (s.animData.cuts || []).filter((k) => k.time !== time)
      cuts.push({ time, camera })
      cuts.sort((a, b) => a.time - b.time)
      return { animData: { ...s.animData, cuts } }
    }),
  deleteCameraCut: (time) =>
    set((s) => ({
      animData: {
        ...s.animData,
        cuts: (s.animData.cuts || []).filter((k) => Math.abs(k.time - time) > 1e-6),
      },
    })),

  // Insert/replace a part keyframe (full local position + rotation + scale).
  // `carryAfter` (Carry edits forward): a new size is also applied to every later key of this part.
  addMeshKeyframe: (index, time, key, carryAfter = false) =>
    set((s) => {
      const meshes = { ...(s.animData.meshes || {}) }
      meshes[index] = keyTransform(meshes[index], time, key, carryAfter)
      return { animData: { ...s.animData, meshes } }
    }),

  // Insert/replace a camera keyframe (world position + rotation), by camera name.
  addCameraKeyframe: (name, time, key) =>
    set((s) => {
      const cameras = { ...(s.animData.cameras || {}) }
      const keys = (cameras[name] || []).filter((k) => k.time !== time)
      keys.push({ time, ...key })
      keys.sort((a, b) => a.time - b.time)
      cameras[name] = keys
      return { animData: { ...s.animData, cameras } }
    }),
  deleteCameraKeyframe: (name, time) =>
    set((s) => {
      const cameras = { ...(s.animData.cameras || {}) }
      const keys = (cameras[name] || []).filter((key) => Math.abs(key.time - time) > 1e-6)
      if (keys.length) cameras[name] = keys
      else delete cameras[name]
      return { animData: { ...s.animData, cameras } }
    }),

  deleteCameraKeyframes: (name, times) =>
    set((s) => {
      const cameras = { ...(s.animData.cameras || {}) }
      const keys = (cameras[name] || []).filter((key) => !times.some((t) => Math.abs(key.time - t) <= 1e-6))
      if (keys.length) cameras[name] = keys
      else delete cameras[name]
      return { animData: { ...s.animData, cameras } }
    }),

  // Insert/replace a light keyframe (position + colour + intensity), by light name.
  // Replace a light's / camera's whole keyframe list (a copied object's lights carry theirs along).
  setLightKeyframes: (name, keys) =>
    set((s) => ({ animData: { ...s.animData, lights: { ...(s.animData.lights || {}), [name]: keys } } })),
  setCameraKeyframes: (name, keys) =>
    set((s) => ({ animData: { ...s.animData, cameras: { ...(s.animData.cameras || {}), [name]: keys } } })),
  addLightKeyframe: (name, time, key) =>
    set((s) => {
      const lights = { ...(s.animData.lights || {}) }
      const keys = (lights[name] || []).filter((k) => k.time !== time)
      keys.push({ time, ...key })
      keys.sort((a, b) => a.time - b.time)
      lights[name] = keys
      return { animData: { ...s.animData, lights } }
    }),
  deleteLightKeyframe: (name, time) =>
    set((s) => {
      const lights = { ...(s.animData.lights || {}) }
      const keys = (lights[name] || []).filter((key) => Math.abs(key.time - time) > 1e-6)
      if (keys.length) lights[name] = keys
      else delete lights[name]
      return { animData: { ...s.animData, lights } }
    }),
  deleteLightKeyframes: (name, times) =>
    set((s) => {
      const lights = { ...(s.animData.lights || {}) }
      const keys = (lights[name] || []).filter((key) => !times.some((t) => Math.abs(key.time - t) <= 1e-6))
      if (keys.length) lights[name] = keys
      else delete lights[name]
      return { animData: { ...s.animData, lights } }
    }),

  // Insert/replace a character root-motion keyframe (world position + rotation).
  // When `rippleAfter` is true (the "ripple edit" toggle), every existing
  // keyframe strictly after `time` is shifted by the same position delta as
  // this edit — e.g. dragging the character further along mid-clip carries
  // every later step forward with it instead of leaving them behind, so the
  // rest of the walk still lines up with the new position.
  addRootKeyframe: (time, pos, quat, rippleAfter = false) =>
    set((s) => {
      const existing = s.animData.root || []
      const flags = replaceFlags(s.replaceEditsForward, s.replaceEditsScope)
      if (flags) return { animData: { ...s.animData, root: keyRoot(existing, time, { pos, quat }, flags) } }
      let root = existing.filter((k) => Math.abs(k.time - time) > 1e-6)
      if (rippleAfter) {
        const before = sampleRootPosAt(existing, time)
        if (before) {
          const dx = pos[0] - before[0]
          const dy = pos[1] - before[1]
          const dz = pos[2] - before[2]
          if (dx || dy || dz) {
            root = root.map((k) =>
              k.time > time
                ? { ...k, pos: [k.pos[0] + dx, k.pos[1] + dy, k.pos[2] + dz] }
                : k,
            )
          }
        }
      }
      root.push(keepEase({ time, pos, quat }, existing))
      root.sort((a, b) => a.time - b.time)
      return { animData: { ...s.animData, root } }
    }),
  // A position key is saved together with a full-body pose key at the same time
  // (see onCharacterKeyframe), and moveRootKeyframe carries that pose along — so
  // deleting the position key has to remove the pose with it, otherwise the
  // animation still runs on to (and ends on) the deleted key's pose.
  deleteRootKeyframe: (time) =>
    set((s) => {
      const near = (k) => Math.abs(k.time - time) <= 1e-6
      const tracks = {}
      for (const [name, keys] of Object.entries(s.animData.tracks || {})) {
        const kept = keys.filter((k) => !near(k))
        if (kept.length) tracks[name] = kept
      }
      return {
        animData: {
          ...s.animData,
          root: (s.animData.root || []).filter((k) => !near(k)),
          tracks,
          morphs: morphsWithoutTimes(s.animData.morphs, [time]),
        },
      }
    }),
  // Batch delete (multi-select): same as deleteRootKeyframe for each time, but one
  // store update so Ctrl+Z restores the whole selection in a single step.
  deleteRootKeyframes: (times) =>
    set((s) => {
      const near = (k) => times.some((t) => Math.abs(k.time - t) <= 1e-6)
      const tracks = {}
      for (const [name, keys] of Object.entries(s.animData.tracks || {})) {
        const kept = keys.filter((k) => !near(k))
        if (kept.length) tracks[name] = kept
      }
      return {
        animData: {
          ...s.animData,
          root: (s.animData.root || []).filter((k) => !near(k)),
          tracks,
          morphs: morphsWithoutTimes(s.animData.morphs, times),
        },
      }
    }),
  moveRootKeyframe: (fromTime, toTime) =>
    set((s) => {
      if (fromTime === toTime) return s
      const near = (time) => Math.abs(time - fromTime) <= 1e-6
      const root = (s.animData.root || []).filter((key) =>
        !near(key.time) && Math.abs(key.time - toTime) > 1e-6,
      )
      const movingRoot = (s.animData.root || []).find((key) => near(key.time))
      if (movingRoot) {
        root.push({ ...movingRoot, time: toTime })
        root.sort((a, b) => a.time - b.time)
      }

      const tracks = { ...s.animData.tracks }
      for (const [name, keys] of Object.entries(tracks)) {
        const moving = keys.filter((key) => near(key.time)).map((key) => ({ ...key, time: toTime }))
        if (!moving.length) continue
        const kept = keys.filter((key) => !near(key.time) && Math.abs(key.time - toTime) > 1e-6)
        tracks[name] = [...kept, ...moving].sort((a, b) => a.time - b.time)
      }
      return { animData: { ...s.animData, root, tracks, morphs: morphsMovedTime(s.animData.morphs, fromTime, toTime) } }
    }),

  // Remove every keyframe (joints, position, parts, cameras, lights) at a given time.
  deleteAllAtTime: (time) =>
    set((s) => {
      const near = (k) => Math.abs(k.time - time) <= 1e-6
      const tracks = {}
      for (const [name, keys] of Object.entries(s.animData.tracks)) {
        const kept = keys.filter((k) => !near(k))
        if (kept.length) tracks[name] = kept
      }
      const root = (s.animData.root || []).filter((k) => !near(k))
      const meshes = {}
      for (const [idx, keys] of Object.entries(s.animData.meshes || {})) {
        const kept = keys.filter((k) => !near(k))
        if (kept.length) meshes[idx] = kept
      }
      const cameras = {}
      for (const [name, keys] of Object.entries(s.animData.cameras || {})) {
        const kept = keys.filter((k) => !near(k))
        if (kept.length) cameras[name] = kept
      }
      const lights = {}
      for (const [name, keys] of Object.entries(s.animData.lights || {})) {
        const kept = keys.filter((k) => !near(k))
        if (kept.length) lights[name] = kept
      }
      const cuts = (s.animData.cuts || []).filter((k) => !near(k))
      const morphs = {}
      for (const [meshIndex, byName] of Object.entries(s.animData.morphs || {})) {
        const kept = {}
        for (const [morphName, keys] of Object.entries(byName || {})) {
          const next = (keys || []).filter((k) => !near(k))
          if (next.length) kept[morphName] = next
        }
        if (Object.keys(kept).length) morphs[meshIndex] = kept
      }
      return { animData: { tracks, root, meshes, cameras, cuts, morphs, lights } }
    }),

  // Insert/replace a keyframe for one bone at a time. `carryAfter` (Carry edits forward) also gives every later key
  // of this bone the same change the bone just got compared with what the animation had at this time.
  addKeyframe: (name, time, quat, carryAfter = false) =>
    set((s) => {
      const keys = keyBone(s.animData.tracks[name], time, quat, null, carryAfter, replaceFlags(s.replaceEditsForward, s.replaceEditsScope))
      return { animData: { ...s.animData, tracks: { ...s.animData.tracks, [name]: keys } } }
    }),

  // Key several bones at the same time (for "key all posed bones"). With `carryAfter`, each bone that actually moved
  // carries its own change forward; bones that did not move are left exactly as they were.
  addKeyframesAtTime: (list, time, carryAfter = false) =>
    set((s) => {
      const tracks = { ...s.animData.tracks }
      const flags = replaceFlags(s.replaceEditsForward, s.replaceEditsScope)
      for (const { name, quat, pos } of list) {
        tracks[name] = keyBone(tracks[name], time, quat, pos, carryAfter, flags)
      }
      return { animData: { ...s.animData, tracks } }
    }),

  // Insert-or-replace keys at `time` and nothing else: no carrying or replacing onto later keys. Used to pin a
  // bone's earlier value at frame 0 when its first key goes in later (see keyCharacterPosition).
  addPlainKeyframesAtTime: (list, time) =>
    set((s) => {
      const tracks = { ...s.animData.tracks }
      for (const { name, quat, pos } of list) tracks[name] = keyBone(tracks[name], time, quat, pos, false, null)
      return { animData: { ...s.animData, tracks } }
    }),

  deleteKeyframe: (name, time) =>
    set((s) => {
      const tracks = { ...s.animData.tracks }
      const keys = (tracks[name] || []).filter((k) => k.time !== time)
      if (keys.length) tracks[name] = keys
      else delete tracks[name]
      return { animData: { ...s.animData, tracks } }
    }),

  // Morphs: { [meshIndex]: { [morphName]: [{ time, value }] } }
  // Keyed by the mesh's stable index (not mesh.uuid — uuids are regenerated
  // every time the model file is reloaded, which would silently orphan
  // saved shape-key tracks after a save/reload round trip).
  addMorphKeyframe: (meshIndex, morphName, time, value) =>
    set((s) => {
      const existingMorphs = { ...(s.animData.morphs || {}) }
      const meshMorphs = { ...(existingMorphs[meshIndex] || {}) }
      const keys = (meshMorphs[morphName] || []).filter((k) => k.time !== time)
      keys.push(keepEase({ time, value }, meshMorphs[morphName]))
      keys.sort((a, b) => a.time - b.time)
      meshMorphs[morphName] = keys
      existingMorphs[meshIndex] = meshMorphs
      return { animData: { ...s.animData, morphs: existingMorphs } }
    }),

  // Key every shape key on a mesh at once, at their CURRENT slider values —
  // this is what the per-shape "Key" button actually calls now. A shape-key
  // channel with only a single keyframe holds that value across the WHOLE
  // timeline (same as a bone with one key), so keying just the one shape
  // that changed (e.g. "Angry" going to 1 at the midpoint) left every other
  // shape's earlier key (e.g. "Neutral" = 1 at the start) holding forward
  // right through to the end — they all end up fully blended together for
  // the whole clip instead of crossfading, which is why playback looked
  // stuck on whichever shape happened to read as most dominant. Snapshotting
  // every shape on the mesh at this time (mirroring addKeyframesAtTime for
  // bones) means the ones the user brought back down to 0 actually get a
  // 0-key here too, so they properly ramp down instead of holding on.
  addMorphKeyframesAtTime: (meshIndex, list, time) =>
    set((s) => {
      const existingMorphs = { ...(s.animData.morphs || {}) }
      const meshMorphs = { ...(existingMorphs[meshIndex] || {}) }
      for (const { morphName, value } of list) {
        const keys = (meshMorphs[morphName] || []).filter((k) => k.time !== time)
        keys.push(keepEase({ time, value }, meshMorphs[morphName]))
        keys.sort((a, b) => a.time - b.time)
        meshMorphs[morphName] = keys
      }
      existingMorphs[meshIndex] = meshMorphs
      return { animData: { ...s.animData, morphs: existingMorphs } }
    }),

  // Key the shape-key layout of SEVERAL meshes at once (one store update, so
  // one undo step): `entries` = [{ meshIndex, list: [{ morphName, value }] }].
  // Used by "Key position", which saves the whole character's pose, position
  // and face/shape-key layout together.
  addShapeKeysAtTime: (entries, time) =>
    set((s) => {
      if (!entries || !entries.length) return {}
      const morphs = { ...(s.animData.morphs || {}) }
      for (const { meshIndex, list } of entries) {
        const meshMorphs = { ...(morphs[meshIndex] || {}) }
        for (const { morphName, value } of list) {
          const keys = (meshMorphs[morphName] || []).filter((k) => k.time !== time)
          keys.push(keepEase({ time, value }, meshMorphs[morphName]))
          keys.sort((a, b) => a.time - b.time)
          meshMorphs[morphName] = keys
        }
        morphs[meshIndex] = meshMorphs
      }
      return { animData: { ...s.animData, morphs } }
    }),

  // Insert N blank frames at `atTime`: every keyframe (joints, root, parts,
  // cameras, cuts, morphs) at or after that time is pushed later by
  // frames/fps seconds, leaving a hold/gap in the timeline. animDuration is
  // extended if the shift pushes past the current end. Operates on the
  // active character's animData only (each character has its own timeline).
  insertBlankFrames: (atTime, frames) =>
    set((s) => {
      const delta = frames / (s.animFps || 24)
      if (!(delta > 0)) return {}
      const cutoff = atTime - 1e-6
      const shift = (k) => (k.time > cutoff ? { ...k, time: k.time + delta } : k)

      const tracks = {}
      for (const [name, keys] of Object.entries(s.animData.tracks || {})) {
        tracks[name] = keys.map(shift)
      }
      const root = (s.animData.root || []).map(shift)
      const meshes = {}
      for (const [idx, keys] of Object.entries(s.animData.meshes || {})) {
        meshes[idx] = keys.map(shift)
      }
      const cameras = {}
      for (const [name, keys] of Object.entries(s.animData.cameras || {})) {
        cameras[name] = keys.map(shift)
      }
      const lights = {}
      for (const [name, keys] of Object.entries(s.animData.lights || {})) {
        lights[name] = keys.map(shift)
      }
      const cuts = (s.animData.cuts || []).map(shift)
      const morphs = {}
      for (const [meshIndex, byName] of Object.entries(s.animData.morphs || {})) {
        const next = {}
        for (const [morphName, keys] of Object.entries(byName || {})) {
          next[morphName] = keys.map(shift)
        }
        morphs[meshIndex] = next
      }

      let maxTime = s.animDuration
      for (const keys of Object.values(tracks)) for (const k of keys) maxTime = Math.max(maxTime, k.time)
      for (const k of root) maxTime = Math.max(maxTime, k.time)
      for (const keys of Object.values(meshes)) for (const k of keys) maxTime = Math.max(maxTime, k.time)
      for (const keys of Object.values(cameras)) for (const k of keys) maxTime = Math.max(maxTime, k.time)
      for (const keys of Object.values(lights)) for (const k of keys) maxTime = Math.max(maxTime, k.time)
      for (const k of cuts) maxTime = Math.max(maxTime, k.time)

      return {
        animData: { tracks, root, meshes, cameras, cuts, morphs, lights },
        animDuration: Math.max(s.animDuration, maxTime),
      }
    }),

  deleteMorphKeyframe: (meshIndex, morphName, time) =>
    set((s) => {
      const existingMorphs = { ...(s.animData.morphs || {}) }
      const meshMorphs = { ...(existingMorphs[meshIndex] || {}) }
      const keys = (meshMorphs[morphName] || []).filter((k) => k.time !== time)
      if (keys.length) meshMorphs[morphName] = keys
      else delete meshMorphs[morphName]
      if (Object.keys(meshMorphs).length) existingMorphs[meshIndex] = meshMorphs
      else delete existingMorphs[meshIndex]
      return { animData: { ...s.animData, morphs: existingMorphs } }
    }),
}))

// Hydrate and save only app-wide preferences. Keeping this separate from the
// project store means opening a project never replaces the user's defaults.
const APP_SETTINGS_STORAGE_KEY = '3d-animator-app-settings'

// v1 -> v2: shadow strength/softness defaulted to 0.15 for a while, which left real shadows
// almost invisible. v2 -> v3: the shadow controls were rebuilt as one `shadows` object with a
// realistic default. The old values were the result of the old (confusing) controls rather than
// a deliberate look, so a v3 start keeps only what is still meaningful (shadows on/off and
// blob-vs-real) and takes the new realistic defaults for everything else.
export function migrateAppSettings(saved) {
  const next = { ...saved }
  if (next.exportVideoFps !== undefined) next.exportVideoFps = normalizeVideoFps(next.exportVideoFps)
  const legacy = ['showShadow', 'shadowMapping', 'shadowSoftness', 'shadowStrength', 'shadowType', 'shadowQuality', 'shadowTint']
  if ((next.settingsVersion || 1) < 3 && next.shadows === undefined) {
    const old = shadowsFromLegacy(next)
    next.shadows = {
      ...DEFAULT_SHADOWS,
      enabled: old.enabled,
      quality: old.quality === 'blob' ? 'blob' : DEFAULT_SHADOWS.quality,
    }
  } else if (next.shadows !== undefined) {
    next.shadows = normalizeShadows(next.shadows)
  }
  if (next.materialLook !== undefined) next.materialLook = normalizeMaterialLook(next.materialLook) // older saves lack newer controls
  if (next.transformOuterRing !== undefined) next.transformOuterRing = next.transformOuterRing === 'rotate' ? 'rotate' : 'resize'
  if (next.uiTextScale !== undefined) next.uiTextScale = clampUiScale(next.uiTextScale)
  if (next.uiControlScale !== undefined) next.uiControlScale = clampUiScale(next.uiControlScale)
  if (next.uiColors !== undefined && (typeof next.uiColors !== 'object' || !next.uiColors)) next.uiColors = {}
  for (const k of legacy) delete next[k]
  delete next.settingsVersion // the store's current version is re-saved below
  return next
}
// The built-in value of every app setting, taken before saved preferences are loaded: the settings
// dialog's Reset buttons put a group of settings back to these.
export const APP_SETTING_DEFAULTS = Object.freeze(appSettingsOnly(useStore.getState()))

if (typeof localStorage !== 'undefined') {
  try {
    const saved = JSON.parse(localStorage.getItem(APP_SETTINGS_STORAGE_KEY) || 'null')
    if (saved && typeof saved === 'object') {
      useStore.setState(migrateAppSettings(saved))
    }
    const undoLimit = setUndoHistoryLimit(useStore.getState().undoLimit)
    useStore.setState({ undoLimit })
  } catch {
    // Ignore malformed preferences and continue with the built-in defaults.
  }
  useStore.subscribe((state) => {
    localStorage.setItem(APP_SETTINGS_STORAGE_KEY, JSON.stringify(appSettingsOnly(state)))
  })
}