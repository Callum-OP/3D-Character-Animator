import * as THREE from 'three'
import { clone as cloneSkeleton } from 'three/examples/jsm/utils/SkeletonUtils.js'
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js'
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js'
import { loadModel, disposeObject, classifyBones } from './loadModel.js'
import { initialMeshOverrides, outfitsOfMeshes } from './outfits.js'
import {
  installShadowDarkening,
  setShadowDarkness,
  setShadowTint as setShadowTintUniform,
  setNightLook,
  revertShadowFilter,
  isShadowFilterInstalled,
  shadowFilterA,
  shadowFilterB,
} from './shadowDarkening.js'
import { resolveShadowQuality, computeShadowFilter, chooseShadowMapSize, normalizeShadows, normalizeNight, shadowsFromProject } from './shadowSettings.js'
import { VideoCapture, findVideoConfig, webCodecsAvailable } from './videoCapture.js'
import { audioTrackForSave, restoreAudioTrack } from './audioTrack.js'
import { audioInShot, encodeShotAudio } from './audioExport.js'
import { liveAudioStream } from './audioPlayback.js'
import { computeOutputSize, videoBitrate, pickVideoFormat, normalizeVideoFps, MAX_VIDEO_SIDE } from './exportSize.js'
import { setDecimatorReadyHandler, isDecimated } from './decimate.js'
import { installLowPolyRendering } from './lowPoly.js'
import { shareShadowMaterial } from './shadowMaterials.js'
import { showDrawDetail, startDetailWorker } from './drawDetail.js'
import DetailWorker from './drawDetail.worker.js?worker&inline'
import { bakeLookIntoMaterials, lookExportNotes } from './bakeLook.js'
import { createShadowRefresh, canReuseShadows, cullSignature, planKeyShadow } from './shadowReuse.js'
import { trimMemory } from './memoryTrim.js'
import { getQualityPreset, effectiveTextureMax, effectiveEdgeSmoothing, frameIntervalFor, DEFAULT_QUALITY_PRESET } from './qualityPresets.js'
import { estimateTextureMB } from './textureImport.js'
import { fitShadowExtents, needsRefit, collectFloorReceivers, probeFloor } from './shadowFit.js'
import {
  recordOriginalMaterials,
  applyMaterials,
  materialsForExport,
  getTransparentMeshes,
  updateRimLightMaterials,
  restoreOriginalMaterials,
  disposeGeneratedMaterials,
  syncMeshMaterialFlags,
} from './materials.js'
import {
  initOutline,
  getOutlineEffect,
  setOutlineEnabled,
  applyOutlineParams,
  disposeOutline,
} from './outline.js'
import {
  initPostFX,
  resizePostFX,
  setDepthOfField,
  setBlurEffect,
  setBloomEffect,
  setPostFXEdgeSmoothing,
  renderPostFX,
  postFXNeeded,
  disposePostFX,
} from './postfx.js'
import { createShaderWarmup } from './shaderWarmup.js'
import {
  initShinyFloor,
  setShinyFloor,
  setShinyFloorAllowed,
  placeShinyFloor,
  disposeShinyFloor,
} from './shinyFloor.js'
import { setReflectionEnvMap, setSurfaceAdvancedLighting } from './surfaceMaterials.js'
import {
  initPosing,
  setPoseModel,
  clearPoseModel,
  updateBoneHelpers,
  setBoneDotsInSight,
  disposePosing,
  suspendPosing,
  resumePosing,
  getBoneByName,
  getBoneFramingBounds,
  setViewCamera as setPosingViewCamera,
  refreshPoseOverlays,
} from './posing.js'
import {
  initCameras,
  getCameraById,
  getCameraRigById,
  getCameraIdByName,
  setActiveCameraBody,
  getCamerasData,
  applyCamerasData,
  attachCameraToRoot,
  detachCameraFromObject,
  getAttachedCamerasData,
  addCameraOnObject,
  withdrawCamera,
  reinstateCamera,
  disposeWithdrawnCamera,
  clearCameras,
  disposeCameras,
  setViewCamera as setCamerasViewCamera,
} from './cameras.js'
import {
  initLights,
  addLight,
  removeLight,
  selectLight,
  setLightColor,
  setLightIntensity,
  setLightCastShadow,
  setLightDirectional,
  setLightLinks,
  getLightRimSource,
  getLightById,
  getLightsData,
  applyLightsData,
  attachLightToRoot,
  detachLightFromObject,
  getAttachedLightsData,
  addLightOnObject,
  uniqueLightName,
  withdrawLight,
  reinstateLight,
  disposeWithdrawnLight,
  clearLights,
  disposeLights,
  setViewCamera as setLightsViewCamera,
  updateLightSources,
  applyLightEffects,
  restoreLightEffects,
  setPlacedLightShadowSize,
  lightDataForPreset,
} from './lights.js'
import {
  initClothMod,
  disposeClothMod,
  clearAllCloth,
  clearClothForMeshes,
  stepClothLive,
  resetCloth,
  isClothEnabled,
  refreshClothForStyleChange,
  followIdleClothPose,
} from './clothmod.js'
import {
  initDangle,
  setDangleConfig,
  stepDangleLive,
  clearDangle,
  resetDangle,
  resetDanglePose,
  snapshotDangle,
  collectDescendantBoneNames,
  rebuildRigChainsUndoable,
  regroupRigChainsUndoable,
  getDangleChainsForRig,
} from './dangle.js'
import {
  initSoftCloth,
  disposeSoftCloth,
  syncSoftCloth,
  stepSoftCloth,
  settleSoftCloth,
  restoreSoftRest,
  resetSoftCloth,
  restoreSoftRestForMeshes,
  clearSoftClothForMeshes,
  suspendSoftCloth,
  resumeSoftCloth,
} from './softcloth.js'
import { getFaceRigData, restoreFaceRig } from './faceRig.js'
import { initPartRig, getPartRigData, restorePartRigs, getPartRigEntries, invalidatePartRigGeometry, updatePartRig, setPartRigBodyFollow } from './partRig.js'
import { initMeshSymmetry, getSymmetryData, restoreSymmetry, mirrorMeshes } from './meshSymmetry.js'
import { combineMeshes as combineExportMeshes, describeCombine } from './combineMeshes.js'
import { STATIC_FORMATS, bakeStaticMeshes, writeStaticModel } from './exportStatic.js'
import { installFlattenerShader } from './flattenerShader.js'
import { installRigDeltaShader } from './rigDeltaShader.js'
import { advanceWind, setWindConfig } from './wind.js'
import {
  initFlattener,
  disposeFlattener,
  setFlattenerConfig,
  clearFlattener,
  updateFlattenerGuides,
} from './flattener.js'
import { setIkTimeSource, initIk, disposeIk, setIkConfig, clearIk, stepIkPins, writePins as writeIkPins, applyFixedPinsForModel, fixedPinBonesForModel, hasFixedPinsForModel } from './ikpins.js'
import {
  initAnimation,
  setAnimationModel,
  setActiveAnimationCharacter,
  clearAnimationModel,
  detachAnimationEntry,
  reattachAnimationEntry,
  disposeDetachedAnimationEntry,
  isAnyPlaying,
  updateAnimation,
  groundAnimationCharacters,
  scrub,
  selectClip,
  selectEdit,
  getClipDuration,
  getCharacterClipDuration,
  getAnimationPlaybackSnapshot,
  restoreAnimationPlaybackSnapshot,
  updateRootMotionTrack,
  play,
  pause,
  hasActiveAction,
  getHomePlacement,
  stop,
  getImportedClipsData,
  restoreImportedClips,
  setLimbsFollowBody,
  beginBVHImport,
  applyBVHRetarget,
  setPinBaker,
  getCurrentTime,
  getCharacterClips,
  getCharacterHome,
  sampleCharacterAnimation,
  getMotionPathMoment,
  withActiveCharacterPoses,
} from './animation.js'
import { updateParticles, particleClock, particlesGlow, disposeParticles } from './particles.js'
import { updateDebris, isBlastHidden, debrisEnd, remapDebris } from './debris.js'
import { normalizeParticles, particlePreset } from './particleMath.js'
import { posedWorldBox } from './skinBounds.js'
import { findHip, followCharacter, followedSoFar, followedSinceRest } from './followCharacter.js'
import { motionPathTimes, renderMotionPath, disposeMotionPath } from './motionPath.js'
import { startWorkingFromClip } from './clipSave.js'
import {
  initMeshEdit,
  setMeshEditModel,
  clearMeshEditModel,
  updateMeshEditHelpers,
  disposeMeshEdit,
  getMeshEditsData,
  getMeshEditsForMeshes,
  applyMeshEditsData,
  applyMeshEditsToMeshes,
  suspendMeshEdit,
  resumeMeshEdit,
  registerObjectMeshes,
  unregisterObjectMeshes,
  setMeshVisible as setMeshVisibleInScene,
  getMeshWorldBounds,
  getMeshByUuid,
  isObjectMesh,

  setMeshesVisible as setMeshesVisibleInScene,
  setViewCamera as setMeshEditViewCamera,
} from './meshedit.js'
import {
  initObjects,
  addObject,
  addImage,
  addParticles,
  getParticleEntries,
  getDebrisEntries,
  setObjectDebris,
  getObjectRootByAnimationKey,
  setObjectParticles,
  copyObject,
  pasteObject,
  hasCopiedObject,
  clearCopiedObject,
  setObjectVisible,
  setObjectTransform,
  getObjectMaterialModelForMesh,
  setObjectStyle,
  setObjectOutline,
  renameObject,
  getObjectDescendantIds,
  attachObjectToObject,
  detachObjectFromObject,
  canAttachObjectToObject,
  getObjectParentId,
  isObjectRoot,
  applyAllObjectStyles,
  getObjectMaterialModelById,
  setObjectCastShadow,
  removeObject,
  detachObjectSoft,
  reattachObjectSoft,
  disposeObjectEntry,
  resetObject,
  disposeObjects,
  setCharacterObject,
  setOnObjectMoveCommit,
  setOnObjectVisibilityChange,
  clearCharacterObject,
  resyncObjectGizmo,
  getObjectsData,
  applyObjectsData,
  getObjectsForSave,
  getObjectMeshesById,
  attachObjectToBone,
  detachObject,
  getObjectAttachment,
  keyObjectAttachment,
  clearObjectAttachmentTrack,
  removeObjectAttachmentKey,
  detachObjectsForCharacter,
  setViewCamera as setObjectsViewCamera,
  updateAllObjectRimLight,
  getObjectRootById,
  getObjectAnimationKeyForRoot,
  getObjectRoots,
  getAllRootsForExport,
  getRigSources,
  stepObjectAnimation,
  getObjectAnimationDuration,
  stopObjectAnimation,
  startObjectAnimation,
  pauseObjectAnimation,
  isObjectAnimationPaused,
  resumeObjectAnimation,
  scrubObjectAnimation,
  getAllPropMeshes,
  getObjectMeshesInfo,
  getObjectMotionPathMoment,
  withObjectPoses,
} from './objects.js'
import { getPose, getPoseOfModel, applyPose, setPosingEnabled } from './posing.js'
import { detectFacingYaw } from './bvh.js'
import { useStore, captureCharacterRecord } from '../store.js'
import { releaseFollowersOf, getContentBounds } from './attach.js'
import { describeMissingFiles, describeBlendConversion } from './modelBundle.js'
import { clearUndoHistory, pushUndoBatch, runWithoutHistoryCapture } from './undoHistory.js'
import { beginProjectLoad, markProjectClean, markProjectCleanAfterLoad } from './projectDirty.js'
import { resolveTextureLook, normalizeMaterialLook, TEXTURE_LOOK_DEFAULT } from './textureLookOptions.js'
import { withExportSafeMaterials } from './materialUserData.js'
import { bakeRigSource } from './rigSource.js'
import { buildPartsGroup, safeFileStem } from './extractParts.js'
import { bakeRegionsForExport, fromRanges, setRegionsRenderHook } from './regions.js'
import { analyseSurface, outwardDirection, adjustDirection, faceOfObject, averageSurfaceColor, lightColourFrom } from './lightFromPart.js'
import { getOriginalMaterials } from './surfaceMaterials.js'
import { pushSceneHistory, runAsOneSceneStep } from './sceneHistory.js'
import { installFastSkinnedRaycast, prepareSkinnedRaycast } from './skinnedRaycast.js'

installFastSkinnedRaycast()

// ---------------------------------------------------------------------------
// Scene manager (module singleton)
//
// Holds all the live Three.js objects. It is intentionally NOT React state:
// the viewport owns a single long-lived WebGL context, and panels talk to it
// through these functions rather than through props.
//
// Rendering is ON DEMAND. We do not run a requestAnimationFrame loop when idle.
// A frame is drawn only when something visibly changed: the camera moved, a
// model loaded, or a toggle flipped. `requestRender()` coalesces multiple
// change events in a single tick into one draw. A continuous loop mode exists
// for later phases (animation playback) but stays off by default.
// ---------------------------------------------------------------------------

const state = {
  renderer: null,
  pixelRatio: 1,
  scene: null,
  camera: null,
  controls: null,
  container: null,
  gridHelper: null,
  ground: null, // solid ground plane (toggleable)
  capturingFrames: false, // an image sequence is being exported: every frame is an exact moment
  groundY: 0, // floor height (where the ground/shadow planes sit)
  shadow: null, // cheap blob ground shadow
  shadowReceiver: null, // plane that catches real cast shadows
  shadowFit: null, // { center, half } the key light's shadow camera is currently fitted to
  shadowFloorY: null, // height the shadow receiver/blob currently sits at (follows the surface under the character)
  shadowFloorProbeAt: 0,
  shadowSurfaceBelow: false, // a real receiving mesh is under the active character
  // The complete shadow setup (see three/shadowSettings.js). Set only through setShadowSettings();
  // shadowOn / shadowMap are derived from it there (master switch / real shadow mapping vs blob).
  shadowCfg: normalizeShadows(null),
  nightCfg: normalizeNight(null),
  bgSolid: false,
  bgColor: '#000000',
  shadowOn: true,
  shadowMap: true,
  dirLight: null,
  ambientLight: null,
  defaultLightingOn: true,
  lightDir: new THREE.Vector3(0.3, 0.6, 0.7), // unit direction to the key light
  pmremGenerator: null,
  envMap: null, // baked studio-room environment texture, for IBL fill lighting
  contextLost: false, // WebGL context currently lost (GPU reset/crash); rendering paused
  envLightingOn: false,
  bloomWanted: false, // Glow setting
  bloomStrength: 0.8,
  bloomOn: false, // ... and allowed by the Quality preset / performance settings
  glowCheckedAt: 0,
  glowFound: false,
  shinyFloorWanted: false,
  shinyFloorStrength: 0.5,
  toneMappingChoice: 'auto', // Film look (see setToneMappingChoice)
  realisticMode: false,
  flatMode: false,
  modelCenter: new THREE.Vector3(0, 1, 0),
  modelRadius: 1, // ~max model dimension, for light distance + shadow camera

  currentModel: null, // parsed result for the ACTIVE character (or null) — same object as characters.get(activeCharacterId)
  characters: new Map(), // id -> parsed model result, for every loaded character (active + inactive)
  activeCharacterId: null,
  viewCamera: null, // placed camera the viewport looks through (null = free view)
  transitionCamera: null, // scratch PerspectiveCamera used while gliding between views
  camTransition: null, // { elapsed, duration, fromPos, fromQuat, fromFov, toPos, toQuat, toFov, finalId } while gliding

  renderScheduled: false,
  quality: getQualityPreset(DEFAULT_QUALITY_PRESET), // the Quality preset in force (see qualityPresets.js)
  qualityFrameInterval: 0, // ms between frames while playing (0 = every display frame)
  lastQualityFrameAt: 0,
  shadowRefresh: createShadowRefresh(), // has something other than the camera changed since the last draw? (see shadowReuse.js)
  cullSignature: 0, // which roots the last draw hid (a change means a caster came into / left the shadow pass)
  continuous: false, // when true, render every frame (for animation playback)
  continuousReasons: new Set(), // who's asking for a continuous loop right now ('anim', 'cloth', …)
  animId: 0,
  clock: null, // THREE.Clock for per-frame deltas while playing
  fps: 0, // smoothed frames-per-second while playing (for the stats readout)
  lastRenderAt: 0,
  performanceMode: false,
  performanceBackgroundObjects: false,
  performanceLowPoly: false,
  performanceResolution: 0.5,
  performanceEffects: false,
  outlineBeforePerformance: false,
  recorder: null, // MediaRecorder while capturing a video
  recordingFrameInterval: 0, // limit rendering to the export frame rate while recording
  lastRecordingFrameAt: -Infinity,
  lastPreviewFrameAt: -Infinity,
  recordedChunks: [],
  videoCapture: null, // WebCodecs MP4 capture in progress (see videoCapture.js)
  recorderStarting: false,
  recordingMeta: null, // { ext, blobType, restore } for the recording in progress
  outputOverride: null, // { width, height } while rendering at a fixed export size
  resizeObserver: null,
  shaderWarmup: createShaderWarmup(), // new shaders compile in the background instead of freezing (see shaderWarmup.js)
  advancedLighting: false, // Settings > Quality > Advanced lighting (see setAdvancedLighting)
  shaderRetryTimer: null,
}

// How far the floor grid floats above the ground plane (world units), so they never z-fight.
const GRID_LIFT = 0.002

// Fallback map size; the real one follows the Shadow quality setting (see shadowSettings.js).
const SHADOW_MAP_SIZE = 4096

// Bake the studio room into an environment texture, then free the room's own geometry and materials (only the
// baked texture is kept).
function bakeStudioEnvironment(generator) {
  const room = new RoomEnvironment()
  try {
    return generator.fromScene(room, 0.04).texture
  } finally {
    room.dispose?.()
  }
}

export function initScene(container) {
  installShadowDarkening() // before any material compiles
  installFlattenerShader()
  installRigDeltaShader() // added bones swing on top of the body's own skinning (Add bones > Blend clothing with body)
  if (state.renderer) return // already initialised

  state.container = container
  const width = container.clientWidth || 1
  const height = container.clientHeight || 1

  // --- Renderer ---
  // alpha:true + no scene.background => transparent output (for compositing).
  // preserveDrawingBuffer:true is required so we can read pixels for PNG export.
  // antialias:true for clean edges.
  let renderer
  try {
    renderer = new THREE.WebGLRenderer({
      alpha: true,
      // Edge smoothing (MSAA) multiplies the canvas's colour and depth memory; it can only be chosen when the
      // viewport starts, so the setting (View panel) applies from the next launch.
      antialias: effectiveEdgeSmoothing(useStore.getState().qualityPreset, useStore.getState().edgeSmoothing),
      preserveDrawingBuffer: true,
    })
  } catch (err) {
    const message =
      err?.message || 'This browser environment cannot create a WebGL context.'
    useStore.getState().setLoadError(
      `Unable to start the 3D viewport. ${message}`,
    )
    return
  }

  if (!renderer?.domElement) {
    useStore.getState().setLoadError(
      'Unable to start the 3D viewport. The browser did not create a rendering canvas.',
    )
    return
  }
  // High-DPI displays multiply every lit fragment and shadow sample. Keep the
  // viewport crisp without letting a 4K phone/laptop panel dominate the GPU.
  state.pixelRatio = Math.min(window.devicePixelRatio, 1.5)
  state.quality = getQualityPreset(useStore.getState().qualityPreset)
  state.qualityFrameInterval = frameIntervalFor(state.quality.id)
  renderer.setPixelRatio(getPerformancePixelRatio()) // cap DPR (memory); the Quality preset may lower it further
  renderer.setSize(width, height)
  renderer.setClearColor(0x000000, 0) // fully transparent clear
  renderer.outputColorSpace = THREE.SRGBColorSpace
  renderer.shadowMap.enabled = false // enabled only when real shadows are on
  renderer.shadowMap.type = THREE.PCFShadowMap
  if (typeof Worker === 'function') {
    startDetailWorker(() => new DetailWorker())
  }
  installLowPolyRendering(renderer) // the Low-Poly style draws simplified shapes (see lowPoly.js)
  container.appendChild(renderer.domElement)
  state.renderer = renderer

  // Safety net for the custom shadow filter (see shadowDarkening.js): if the GPU or
  // driver refuses to link a shader, fall back to three's stock shadow filtering and
  // rebuild every material once, instead of leaving objects invisible.
  renderer.debug.onShaderError = (gl, program, glVertexShader, glFragmentShader) => {
    const logs = [gl.getProgramInfoLog(program), gl.getShaderInfoLog(glVertexShader), gl.getShaderInfoLog(glFragmentShader)]
    console.error('Shader failed to compile:', ...logs)
    // Only an error the filter could have caused is worth the fallback: it rebuilds every material (a long
    // stall) and swaps the contact-hardening shadows for plain ones for the rest of the session.
    if (!shaderErrorMayBeShadowFilter(logs.join('\n'))) return
    if (!revertShadowFilter()) return
    console.warn('Switched to the standard shadow filter after a shader error.')
    applyShadowFilter() // the standard filter wants a plain blur radius, not the contact-hardening one
    state.scene?.traverse((obj) => {
      const mats = Array.isArray(obj.material) ? obj.material : obj.material ? [obj.material] : []
      for (const m of mats) m.needsUpdate = true
    })
    requestRender()
  }

  // Wrap the renderer for the (optional) inverted-hull outline pass.
  initOutline(renderer)

  // Optional camera effects: depth of field, uniform blur and glow.
  initPostFX(renderer)
  resizePostFX(width, height, getPerformancePixelRatio())
  // The effects pass draws off-screen without MSAA; it smooths edges itself when the canvas would have.
  setPostFXEdgeSmoothing(!!renderer.getContextAttributes?.()?.antialias)

  // --- Scene ---
  const scene = new THREE.Scene()
  // No scene.background => transparent by default. Toggled on via setBackground.
  state.scene = scene

  // --- Environment (studio) lighting ---
  // A soft, neutral studio-room environment map baked once via PMREM, used as
  // image-based fill lighting: a generic studio environment lights the scene so
  // nothing ever looks unlit/flat even before any lights are placed. It only
  // affects materials that read scene.environment (Standard mode); Toon/Unlit
  // are untouched. Off by default so it never changes an existing project's
  // look — see setEnvironmentLighting.
  const pmremGenerator = new THREE.PMREMGenerator(renderer)
  state.pmremGenerator = pmremGenerator
  state.envMap = bakeStudioEnvironment(pmremGenerator)
  // Mirror / chrome / gold surfaces reflect this even while studio lighting is off, so they never
  // turn black (see surfaceMaterials.js).
  setReflectionEnvMap(state.envMap)

  // --- WebGL context loss ---
  // The GPU process can reset under heavy load (or be restarted after a driver
  // crash). preventDefault() on 'webglcontextlost' tells the browser we want the
  // context back; three.js re-creates its GL state and re-uploads geometry and
  // textures itself on restore. The one thing it can't rebuild is the baked
  // environment map (render-target contents are gone), so that is re-baked here.
  const canvas = renderer.domElement
  canvas.addEventListener('webglcontextlost', (e) => {
    e.preventDefault()
    state.contextLost = true
  })
  canvas.addEventListener('webglcontextrestored', () => {
    state.contextLost = false
    state.shaderWarmup.reset() // every program has to be built again
    try {
      const oldMap = state.envMap
      state.pmremGenerator?.dispose()
      state.pmremGenerator = new THREE.PMREMGenerator(renderer)
      state.envMap = bakeStudioEnvironment(state.pmremGenerator)
      if (state.scene && state.scene.environment === oldMap) state.scene.environment = state.envMap
      setReflectionEnvMap(state.envMap)
      // Mirror-like surfaces hold the studio map directly; point them at the re-baked one.
      state.scene?.traverse((obj) => {
        const mats = Array.isArray(obj.material) ? obj.material : obj.material ? [obj.material] : []
        for (const m of mats) {
          if (m.envMap === oldMap) {
            m.envMap = state.envMap
            m.needsUpdate = true
          }
        }
      })
    } catch (err) {
      console.warn('Could not rebuild the environment map after context restore', err)
    }
    requestRender()
  })

  // --- Camera ---
  const camera = new THREE.PerspectiveCamera(45, width / height, 0.01, 1000)
  camera.position.set(0, 1.5, 3)
  state.camera = camera

  // --- Controls ---
  // enableDamping is OFF so on-demand rendering stays trivial: each pointer move
  // fires 'change' once and a single frame is drawn. Damping would need a loop
  // to settle. (Revisit if the motion feels too stiff.)
  const controls = new OrbitControls(camera, renderer.domElement)
  controls.enableDamping = false
  controls.target.set(0, 1, 0)
  // Zoom is handled entirely by our own wheel listener + dollyViewport below
  // (shared with the on-screen +/- buttons), rather than OrbitControls' own
  // wheel handling — this keeps wheel/trackpad and the buttons feeling
  // identical, and sidesteps input setups where OrbitControls' built-in
  // 'wheel' listener doesn't behave as expected.
  controls.enableZoom = false
  controls.addEventListener('start', () => {
    state.viewDragBefore = snapshotViewportView()
    // Orbiting is fragment-bound with lit materials and the outline pass. A
    // temporary lower DPR keeps interaction responsive; the final frame is
    // rendered at the normal quality as soon as the drag ends.
    if (!state.outputOverride && getPerformancePixelRatio() > 1.25) renderer.setPixelRatio(1.25)
  })
  controls.addEventListener('end', () => {
    // Every click in the view ends here too. Setting the ratio empties the canvas even when it is the same, and only
    // the camera can have moved, so the shadows can stay as they are.
    if (renderer.getPixelRatio() !== getPerformancePixelRatio()) renderer.setPixelRatio(getPerformancePixelRatio())
    commitViewportView(state.viewDragBefore)
    state.viewDragBefore = null
    requestCameraRender()
  })
  controls.addEventListener('change', requestCameraRender)
  controls.update()
  state.controls = controls

  // --- Wheel / trackpad zoom ---
  // Proportional to scroll distance so it feels continuous (a light trackpad
  // scroll nudges the camera slightly, a hard mouse-wheel flick moves it a
  // lot) rather than the fixed per-click step the on-screen buttons use.
  // deltaMode varies by device/browser: 0 = pixels (most trackpads/precision
  // mice), 1 = lines (many mouse wheels), 2 = pages (rare) — normalise all of
  // them to an approximate pixel distance before scaling.
  const onWheel = (e) => {
    e.preventDefault()
    let pixelDelta = e.deltaY
    if (e.deltaMode === 1) pixelDelta *= 18
    else if (e.deltaMode === 2) pixelDelta *= window.innerHeight
    dollyViewport(-pixelDelta, { smooth: true })  // was: dollyViewport(pixelDelta, { smooth: true })
  }
  renderer.domElement.addEventListener('wheel', onWheel, { passive: false })

  // --- Keyboard (accessibility) ---
  // The view can be focused with Tab. Then the arrow keys pan, Shift / Ctrl + arrows orbit (OrbitControls' own key
  // handling) and + / − zoom, like the on-screen buttons.
  const canvasEl = renderer.domElement
  canvasEl.tabIndex = 0
  canvasEl.classList.add('viewport-canvas-focus')
  canvasEl.setAttribute('role', 'application')
  canvasEl.setAttribute('aria-label', '3D view. Arrow keys pan, Shift plus arrow keys orbit, plus and minus zoom.')
  controls.keyPanSpeed = 14
  controls.listenToKeyEvents(canvasEl)
  const onViewKey = (e) => {
    if (e.ctrlKey || e.metaKey || e.altKey) return
    if (e.key === '+' || e.key === '=') dollyViewport(-1)
    else if (e.key === '-' || e.key === '_') dollyViewport(1)
    else return
    e.preventDefault()
  }
  canvasEl.addEventListener('keydown', onViewKey)
  state.disposeWheel = () => {
    canvasEl.removeEventListener('wheel', onWheel)
    canvasEl.removeEventListener('keydown', onViewKey)
    controls.stopListenToKeyEvents?.()
  }

  // --- Bone posing (gizmo + pickable bone dots) ---
  initPosing({
    scene,
    camera,
    renderer,
    controls,
    requestRender,
    requestViewRender: requestCameraRender,
    // Report viewport picks up to the store; the Viewport effect then drives
    // the actual gizmo attach via selectBone (single source of truth).
    onSelect: (name, additive) => useStore.getState().toggleBoneSelection(name, additive),
    // Box/marquee-select (Ctrl/Cmd-drag) — see posing.js's onPointerUp.
    onSelectMany: (names, additive) => useStore.getState().setBoneSelection(names, additive),
    // Any pose edit bumps a counter so the rotation sliders re-read the bone.
    onPoseChange: () => useStore.getState().bumpPoseVersion(),
    // Clicking a body-part region (Parts view) can auto-switch the gizmo to
    // Move (IK) — keep the toolbar toggle in sync when that happens.
    onGizmoModeChange: (mode) => useStore.getState().setBoneGizmoMode(mode),
  })

  // Reduce detail needs its (WebAssembly) simplifier; parts saved as reduced are applied the moment it is ready.
  setDecimatorReadyHandler(() => applyModelMaterials()) // the simplifier is loaded the first time a reduced part needs it

  // --- Mesh editing (part gizmo + click-to-pick, active in Mesh mode) ---
  initMeshEdit({
    scene,
    camera,
    renderer,
    controls,
    requestRender,
    requestViewRender: requestCameraRender,
    // Shift/Ctrl-click adds/removes a part (same wiring as bones above).
    onSelect: (uuid, additive) => useStore.getState().toggleMeshSelection(uuid, additive),
    // Box/marquee-select (Shift/Ctrl-drag) — see meshedit.js's onPointerUp.
    onSelectMany: (uuids, additive) => useStore.getState().setMeshSelection(uuids, additive),
    onChange: () => useStore.getState().bumpMeshVersion(),
    onVisibilityChange: storeMeshVisible,
  })

  // --- Animation (baked clips + in-app keyframing) ---
  state.clock = new THREE.Clock()
  initAnimation({
    requestRender,
    setContinuousRender,
    getObjectByUuid: (uuid) => state.currentModel?.root?.getObjectByProperty?.('uuid', uuid) || null,
    // Playback drives bones AND keyed parts, so both editors step aside.
    suspendPosing: () => {
      suspendPosing()
      suspendMeshEdit()
    },
    resumePosing: () => {
      resumePosing()
      resumeMeshEdit()
    },
    onTime: (t) => useStore.getState().setCurrentTime(t),
    // A looping clip went back to its first frame: hair, cloth and anything else swinging must not carry
    // the last frame's motion into it (upside down at the end = flung upwards at the start).
    onLoop: (id) => {
      resetDanglePose(id)
      for (const mesh of state.characters.get(id)?.meshes || []) resetSoftCloth(mesh)
    },
    onEnded: () => useStore.getState().setPlayback('paused'),
    // Camera cuts: glide the view to the cut camera (by name); a null cut
    // means "before the first cut" → glide back to the pre-play view. A cut
    // naming a deleted camera is ignored (the view just stays put).
    onCameraCut: (name, restViewId) => {
      const targetId = name == null ? restViewId ?? null : getCameraIdByName(name)
      if (name != null && targetId == null) return // cut names a deleted camera — ignore
      transitionViewCameraTo(targetId)
    },
    getFollowCameraCuts: () => useStore.getState().followCameraCuts,
    getCarryKeysAcrossClips: () => useStore.getState().carryKeysAcrossClips,
    getViewCameraId: () => useStore.getState().viewCameraId,
    setViewCameraId: (id) => useStore.getState().setViewCameraId(id),
    transitionViewCameraId: (id) => transitionViewCameraTo(id),
  })

  // --- Scene objects (props / backgrounds with a move/rotate/scale gizmo) ---
  initObjects({
    scene,
    camera,
    renderer,
    controls,
    requestRender,
    requestViewRender: requestCameraRender,
    setContinuousRender: (on) => setContinuousRender(on, 'object-animation'),
    resolveBone: (boneName, characterId, characterName) => {
      const model = [...state.characters.values()].find((candidate) => candidate.info.name === characterName) ||
        state.characters.get(characterId) ||
        state.currentModel
      return model?.bones?.find((bone) => bone.name === boneName) || null
    },
  })
  setOnObjectVisibilityChange((id, visible) => useStore.getState().setObjectVisible(id, visible))
  // "Auto-save movement": when the toggle is on and the object being dragged
  // is the active character, drop a root-motion keyframe at the playhead —
  // makes a mocap/borrowed clip "your own" without a separate manual step.
  setOnObjectMoveCommit((root) => {
    const st = useStore.getState()
    const fps = st.animFps || 24
    const animationKey = getObjectAnimationKeyForRoot(root)
    if (animationKey && st.objectAutoKeyMovement) {
      const raw = st.objectAnimTime || 0
      const t = Math.round(raw * fps) / fps
      st.addObjectTransformKeyframe(animationKey, t, {
        position: root.position.toArray(),
        quaternion: root.quaternion.toArray(),
        scale: root.scale.toArray(),
      }, st.rippleRootEdit)
      return
    }
    if (
      !st.autoKeyMovement ||
      !state.currentModel ||
      root !== state.currentModel.root
    ) return
    const raw = st.currentTime || 0
    const t = Math.round(raw * fps) / fps
    st.addRootKeyframe(t, root.position.toArray(), root.quaternion.toArray(), st.rippleRootEdit)
    updateRootMotionTrack(useStore.getState().animData.root)
  })

  // --- Placeable cameras (frame shots, look through them, keyframe them) ---
  initCameras({
    scene,
    camera,
    renderer,
    controls,
    requestRender,
    requestViewRender: requestCameraRender,
    getSceneScale: () => state.modelRadius,
  })

  initFlattener({ scene, requestRender })
  initSoftCloth({ requestRender })
  setRegionsRenderHook(requestRender)

  // --- IK pins: markers that hold a hand / foot / limb in place while an animation plays ---
  initIk({
    scene,
    camera,
    renderer,
    controls,
    requestRender,
    requestViewRender: requestCameraRender,
    getSceneScale: () => state.modelRadius,
  })
  // Saved clips and exported BVH bake locked / pinned limbs in (see animation.js).
  setIkTimeSource(getCurrentTime)
  setPinBaker({ apply: applyFixedPinsForModel, bones: fixedPinBonesForModel, any: hasFixedPinsForModel })

  // --- Placeable point lights (add and move light sources around the scene) ---
  initLights({
    scene,
    camera,
    renderer,
    controls,
    requestRender,
    requestViewRender: requestCameraRender,
    getSceneScale: () => state.modelRadius,
    getPlacement: (sceneScale) => {
      const direction = camera.getWorldDirection(new THREE.Vector3())
      const distanceToTarget = camera.position.distanceTo(controls.target)
      const distance = Math.max(sceneScale * 0.5, Math.min(sceneScale * 3, distanceToTarget * 0.65))
      return camera.position.clone().add(direction.multiplyScalar(distance))
    },
    onChange: updateFollowedRimLight,
  })

  // --- Cloth modifier (drape a selected mesh against the rest of the character) ---
  initClothMod({
    scene,
    camera,
    renderer,
    controls,
    requestRender,
    // Cloth playback shares the same continuous loop as animation playback
    // (see setContinuousRender's reason-counting below) instead of running
    // its own separate requestAnimationFrame — one loop, one clock, no risk
    // of the two stepping out of sync or fighting over on/off state.
    setContinuousRender: (on) => setContinuousRender(on, 'cloth'),
  })

  // --- Dangle bones (gravity/physics on selected bones — hair, accessories) ---
  initDangle({ requestRender: () => requestRender() })
  stopWatchingOutfits?.()
  stopWatchingOutfits = useStore.subscribe(watchOutfits)
  initPartRig({ scene: state.scene, requestRender: () => requestRender(), onBonesChanged: refreshRigBones })
  initMeshSymmetry({
    requestRender: () => requestRender(),
    // read the clean pose, not a mid-swing one
    beforeEdit: () => restoreSoftRest(),
    // soft cloth keeps its own copy of the rest positions: rebuild it from the edited geometry
    afterEdit: (meshes) => {
      for (const mesh of meshes) invalidatePartRigGeometry(mesh.geometry)
      clearSoftClothForMeshes(meshes)
      refreshSoftCloth()
    },
    blockReason: (mesh) => {
      if (isDecimated(mesh)) return 'Turn off Reduce detail on this part first, then mirror it.'
      if (isClothEnabled(mesh.uuid)) return 'Turn off Cloth physics on this part first, then mirror it.'
      return null
    },
  })

  // --- Lights (only affect Toon/Standard modes; harmless in Unlit) ---
  const dirLight = new THREE.DirectionalLight(0xffffff, 2.0)
  dirLight.position.set(2, 4, 3)
  dirLight.castShadow = false // enabled only in "realistic shadows" mode
  state.keyShadowWanted = false // what the settings ask for; the light itself only casts while something can cast on it (see planKeyShadow)
  // Resolution follows the Shadow quality setting (applyShadowMode); performance mode drops it.
  dirLight.shadow.mapSize.set(SHADOW_MAP_SIZE, SHADOW_MAP_SIZE)
  dirLight.shadow.bias = -0.0005
  scene.add(dirLight)
  scene.add(dirLight.target) // shadow camera aims at the model via this target
  state.dirLight = dirLight

  const ambientLight = new THREE.AmbientLight(0xffffff, 0.6)
  scene.add(ambientLight)
  state.ambientLight = ambientLight

  // --- Grid helper (toggleable) ---
  const gridHelper = new THREE.GridHelper(10, 20, 0x555a66, 0x33363f)
  gridHelper.position.y = GRID_LIFT
  scene.add(gridHelper)
  state.gridHelper = gridHelper

  // --- Solid ground plane (toggleable; also the floor the ragdoll lands on) ---
  const ground = new THREE.Mesh(
    new THREE.CircleGeometry(1, 64),
    new THREE.MeshStandardMaterial({ color: 0x2b2e36, roughness: 1, metalness: 0 }),
  )
  ground.rotation.x = -Math.PI / 2
  ground.scale.set(10, 10, 1)
  ground.renderOrder = -2 // draw before the blob shadow (which skips depth writes)
  ground.receiveShadow = true
  ground.visible = false
  ground.material.userData.outlineParameters = { visible: false } // never outline it
  scene.add(ground)
  state.ground = ground

  // --- Shiny floor (optional planar reflection; off by default, see shinyFloor.js) ---
  // Only characters, props and lights appear in the reflection.
  initShinyFloor(scene, isReflectedInFloor)
  placeShinyFloor(0, 0, 0, 10)

  // --- Blob ground shadow (cheap: a soft radial sprite, not shadow mapping) ---
  const shadow = new THREE.Mesh(
    new THREE.PlaneGeometry(1, 1),
    new THREE.MeshBasicMaterial({
      map: makeShadowTexture(),
      transparent: true,
      depthWrite: false,
      opacity: 0.6,
    }),
  )
  shadow.rotation.x = -Math.PI / 2 // lay flat on the ground
  shadow.renderOrder = -1 // draw before the model
  shadow.material.userData.outlineParameters = { visible: false } // never outline it
  scene.add(shadow)
  state.shadow = shadow

  // --- Real cast-shadow receiver (transparent plane that shows only shadows) ---
  const receiver = new THREE.Mesh(
    new THREE.PlaneGeometry(1, 1),
    new THREE.ShadowMaterial({ opacity: 0.35 }),
  )
  receiver.rotation.x = -Math.PI / 2
  receiver.receiveShadow = true
  receiver.visible = false
  receiver.material.userData.outlineParameters = { visible: false }
  scene.add(receiver)
  state.shadowReceiver = receiver

  // --- Sync initial UI toggles from the store ---
  const s = useStore.getState()
  setGridVisible(s.showGrid)
  setGroundVisible(s.showGround)
  setBackground(s.solidBackground, s.backgroundColor)
  setLightSettings(s.lightIntensity, s.lightAzimuth, s.lightElevation)
  setDefaultLightingEnabled(s.defaultLightingEnabled)
  setEnvironmentLighting(s.envLightingEnabled, s.envLightingIntensity)
  setOutlineEnabled(s.outlineEnabled)
  setShadowSettings(s.shadows)
  setNightSettings(s.night)
  setDepthOfField(s.dofEnabled, s.dofFocusDistance, s.dofAperture, s.dofMaxBlur)
  setBlurEffect(s.blurEnabled, s.blurAmount)
  state.bloomWanted = !!s.bloomEnabled
  state.bloomStrength = s.bloomStrength
  state.shinyFloorWanted = !!s.shinyFloor
  state.shinyFloorStrength = s.shinyFloorStrength
  state.toneMappingChoice = s.toneMapping || 'auto'
  state.realisticMode = s.materialMode === 'realistic'
  state.flatMode = s.materialMode === 'unlit'
  applyToneMapping()
  applyFancyEffects()

  // --- Resize handling ---
  const resizeObserver = new ResizeObserver(() => handleResize())
  resizeObserver.observe(container)
  state.resizeObserver = resizeObserver

  requestRender()
}

// Could this shader error come from the custom shadow filter (shadowDarkening.js)? A log that names
// something else entirely (a varying from another hook, say) means no; an empty or vague log (some
// drivers say only "link failed") keeps the old, cautious answer of yes.
export function shaderErrorMayBeShadowFilter(log) {
  const text = String(log || '')
  if (/shadow|uShadowFilter|dsDisk|dsFiltered|dsNoise|dsGolden|texture2DCompare|unpackRGBAToDepth/i.test(text)) return true
  const namesSomethingElse = /ERROR:\s*\d+:\d+:/i.test(text) || /varying\s+\w+\s+does not match/i.test(text)
  return !namesSomethingElse
}

// Coalesced single-frame render. Multiple calls in one tick => one draw.
export function requestRender() {
  state.shadowRefresh.markChanged() // anything may have moved: redraw the shadow maps too
  scheduleRender()
}

// The camera moved and nothing else did (orbit / pan / zoom). Cast shadows do not depend on where the
// viewer stands, so this frame can reuse the shadow maps of the last one — the shadow pass is a large
// share of the cost of every frame in a scene with real shadows and lights.
function requestCameraRender() {
  scheduleRender()
}

function scheduleRender() {
  if (state.continuous || state.renderScheduled || !state.renderer) return
  state.renderScheduled = true
  requestAnimationFrame(() => {
    state.renderScheduled = false
    renderOnce({ cameraOnly: !state.shadowRefresh.take(), mayWait: true })
  })
}

// Manual zoom fallback (on-screen +/- buttons).
export function dollyViewport(direction, { smooth = false } = {}) {
  const { camera, controls } = state
  if (!camera || !controls) return
  const offset = camera.position.clone().sub(controls.target)
  const distance = offset.length()
  if (distance < 1e-6) return
  beginDollyHistory()
  const factor = smooth
    ? Math.pow(0.9985, direction) // ~0.15% per pixel of scroll, smooth and continuous
    : direction < 0
      ? 0.85
      : 1 / 0.85
  const minDistance = controls.minDistance ?? 0
  const maxDistance = controls.maxDistance ?? Infinity
  const nextDistance = Math.min(maxDistance, Math.max(minDistance, distance * factor))
  offset.multiplyScalar(nextDistance / distance)
  camera.position.copy(controls.target).add(offset)
  controls.update()
  requestRender()
}

function snapshotViewportView() {
  if (!state.camera || !state.controls) return null
  return {
    position: state.camera.position.clone(),
    quaternion: state.camera.quaternion.clone(),
    target: state.controls.target.clone(),
    zoom: state.camera.zoom,
    followed: followedSoFar(),
  }
}

// How far the view has followed the character since the snapshot was taken: the same framing is now this far along.
function followedSince(snapshot) {
  return snapshot.followed ? followedSoFar().sub(snapshot.followed) : new THREE.Vector3()
}

function applyViewportView(snapshot) {
  if (!snapshot || !state.camera || !state.controls) return
  const along = followedSince(snapshot)
  state.camera.position.copy(snapshot.position).add(along)
  state.camera.quaternion.copy(snapshot.quaternion)
  state.camera.zoom = snapshot.zoom
  state.camera.updateProjectionMatrix()
  state.controls.target.copy(snapshot.target).add(along)
  state.controls.update()
  requestRender()
}

function sameViewportView(a, b) {
  if (!a || !b || !a.quaternion.equals(b.quaternion) || a.zoom !== b.zoom) return false
  // Following the character is not a change of view (rounding aside, once it has moved).
  const along = b.followed && a.followed ? b.followed.clone().sub(a.followed) : null
  if (!along || along.lengthSq() === 0) return a.position.equals(b.position) && a.target.equals(b.target)
  return a.position.clone().add(along).distanceTo(b.position) < 1e-6 && a.target.clone().add(along).distanceTo(b.target) < 1e-6
}

function commitViewportView(before, after = snapshotViewportView()) {
  if (useStore.getState().cameraIgnoresUndo) return // setting: the camera stays out of undo/redo
  // Record a step only when the view really moved. (This used to be inverted: orbits
  // recorded nothing while every plain click on the canvas recorded an empty step that
  // undid to nothing — and wiped the redo history.)
  if (!before || !after || sameViewportView(before, after)) return
  pushSceneHistory(
    () => applyViewportView(before),
    () => applyViewportView(after),
    undefined,
    { viewOnly: true },
  )
}

function beginDollyHistory() {
  if (state.dollyUndoTimer) clearTimeout(state.dollyUndoTimer)
  if (!state.dollyUndoBefore) state.dollyUndoBefore = snapshotViewportView()
  state.dollyUndoTimer = setTimeout(() => {
    commitViewportView(state.dollyUndoBefore)
    state.dollyUndoBefore = null
    state.dollyUndoTimer = null
  }, 220)
}

function commitFramingChange(frame) {
  const before = snapshotViewportView()
  frame()
  commitViewportView(before)
}

// mayWait: an on-screen frame (not an export or a recording frame) may be held back while new shaders
// compile in the background; the viewport keeps the previous frame meanwhile (see shaderWarmup.js).
function renderOnce({ cameraOnly = false, mayWait = false } = {}) {
  if (!state.renderer || state.contextLost) return
  const now = typeof performance !== 'undefined' ? performance.now() : 0
  if (state.lastRenderAt > 0 && now > state.lastRenderAt) {
    const frameRate = 1000 / (now - state.lastRenderAt)
    state.fps = state.fps ? state.fps * 0.9 + frameRate * 0.1 : frameRate
  }
  state.lastRenderAt = now
  // While playing, the tick already solved this frame; for a one-off render (a scrub, a pose edit, a moved
  // marker) solve here. A camera-only frame (orbiting) changed no pose, so it skips it.
  // An image sequence has stepped its own physics for this exact frame (see stepCapturedFrame): leave it alone.
  const alreadySolved = state.continuous || state.capturingFrames
  if (!cameraOnly && !alreadySolved) stepIkPins()
  updateFlattenerGuides() // the chin line, when it is switched on
  if (!cameraOnly && !alreadySolved) settleSoftCloth() // not playing: the clean pose
  followIdleClothPose() // keep enabled-but-not-draping cloth tracking the body/gizmo, not frozen
  if (!cameraOnly) groundAnimationCharacters()
  if (!cameraOnly) followActiveCharacter()
  updateBoneHelpers() // park bone dots on their (possibly just-moved) bones
  updateMeshEditHelpers() // keep the part-selection box hugging its mesh
  updateLightSources() // ghost source sphere on the selected light + size-driven shadow softness
  const camera = state.viewCamera || state.camera
  if (camera === state.camera) updateFreeCameraClipping()
  // One clock for the pieces of an explosion and the effects around them, so they always agree.
  const particleEntries = getParticleEntries()
  const moment = particleEntries.length || getDebrisEntries().length
    ? particleClock(useStore.getState(), { globalRunning: globalClock, exact: state.capturingFrames })
    : null
  showDebrisAt(moment)
  setBoneDotsInSight(state.currentModel?.root?.visible !== false && !isBlastHidden(state.currentModel?.root))
  updateParticles(particleEntries, {
    moment,
    scene: state.scene,
    camera,
    floorY: state.groundY,
    globalRunning: globalClock,
    onScreen: mayWait,
    exact: state.capturingFrames,
    redraw: requestCameraRender, // particles cast no shadows, so the shadow maps can stay as they are
  })
  if (mayWait && !shadersReadyFor(camera)) return
  const culledBefore = state.cullSignature
  const restoreCulling = applyRenderCulling(camera)
  // Reuse the last shadow maps only on a camera-only frame (see requestCameraRender) where the set of
  // casters in the shadow pass is also unchanged (an object coming into view must get its shadow drawn).
  const shadowMap = state.renderer.shadowMap || {}
  shadowMap.autoUpdate = !canReuseShadows({ cameraOnly, continuous: state.continuous, signatureBefore: culledBefore, signatureAfter: state.cullSignature })
  let restoreDetail = () => {}
  try {
    // Flicker: lights with a built-in effect are dimmed for THIS draw only (put back in finally).
    applyLightEffects()
    // Route through the outline effect. When the outline is disabled it falls
    // straight through to renderer.render, so there's no overhead when it's off.
    const effect = getOutlineEffect()
    const drawScene = () => {
      if (effect) effect.render(state.scene, camera)
      else state.renderer.render(state.scene, camera)
    }
    // Camera effects (DOF/blur) render the scene into an offscreen target and
    // blur it; when both are off this is a no-op and we draw straight to screen.
    restoreDetail = showDrawDetail(state.scene, camera, state.renderer.domElement.height, { exact: !mayWait, now })
    const usedPostFX = renderPostFX(camera, drawScene, { glow: state.bloomOn && sceneHasGlow() })
    if (!usedPostFX) drawScene()
    // Same task as the draw, so the canvas still holds this frame.
    if (state.videoCapture) state.videoCapture.onFrame(now)
  } finally {
    restoreDetail()
    shadowMap.autoUpdate = true // every other draw (exports, previews) refreshes them as usual
    restoreLightEffects()
    restoreCulling()
  }
  if (mayWait) { // on-screen frames only, never an exported or recorded one
    drawMotionPath(camera)
    if (viewOverlay && isPlainView()) viewOverlay(state.renderer, camera)
  }
}

const isPlainView = (s = useStore.getState()) => !s.recording && !s.previewing && !state.recorder && !state.videoCapture && !state.outputOverride

// A guide drawn over the finished picture on screen: fn(renderer, camera), or null.
let viewOverlay = null
export function setViewOverlay(fn) {
  if (!fn && !viewOverlay) return
  viewOverlay = fn
  requestCameraRender() // nothing in the scene itself changed
}

// Something that poses the active character live (webcam capture): run every frame while an animation plays, after it
// has posed the character. null to stop.
let livePose = null
export function setLivePose(fn) {
  livePose = fn
}

// What the person is looking through, and the canvas it is drawn on.
export function getViewport() {
  return { camera: state.viewCamera || state.camera, canvas: state.renderer?.domElement }
}

function showDebrisAt(moment) {
  updateDebris(getDebrisEntries(), moment?.time || 0, {
    rootOfObject: getObjectRootByAnimationKey,
    rootOfCharacter: (id) => state.characters.get(id)?.root,
  })
}

// The free view ("main camera") travels with the active character while the timeline moves, if that is switched on.
function followActiveCharacter() {
  const s = useStore.getState()
  const playing = s.playback === 'playing' || !!s.objectAnimPlaying
  followCharacter({
    on: s.mainCameraFollows,
    root: state.currentModel?.root,
    bones: state.currentModel?.bones,
    camera: state.camera,
    target: state.controls?.target,
    moment: [s.playback, s.activeClipName, getCurrentTime(), s.currentTime, s.globalTime, s.objectAnimPlaying, s.objectAnimTime].join('|'),
    playing,
    stopped: s.playback === 'stopped' && !s.objectAnimPlaying && !isObjectAnimationPaused(),
  })
}

// Motion path: outline the selected keyed object, or else the active character, on the neighbouring frames.
function drawMotionPath(camera) {
  const s = useStore.getState()
  if (!s.motionPath || !isPlainView(s)) return
  if (state.continuousReasons.has('anim') || state.continuousReasons.has('object-animation')) return // playing
  const objectMoment = getObjectMotionPathMoment(s.selectedObjectId)
  const moment = objectMoment || getMotionPathMoment()
  if (!moment) return
  const shown = objectMoment ? getObjectRootById(s.selectedObjectId) : state.currentModel?.root
  if (!shown?.visible) return
  const ghosts = motionPathTimes(moment.time, {
    fps: s.animFps || 24, count: s.motionPathCount, gap: s.motionPathGap, duration: moment.duration, visibility: s.motionPathOpacity,
  })
  renderMotionPath(state.renderer, camera, ghosts, objectMoment
    ? (moments, draw) => withObjectPoses(s.selectedObjectId, moments, draw)
    : withActiveCharacterPoses)
}

export function refreshMotionPath() {
  if (!useStore.getState().motionPath) disposeMotionPath()
  requestCameraRender() // nothing in the scene itself changed
}

// Are the shaders this frame needs compiled? If some are still compiling in the background, ask again
// shortly (a playing timeline asks on its own next tick) and keep the previous frame on screen.
function shadersReadyFor(camera) {
  if (!state.advancedLighting) return true // draw at once, as before (Advanced lighting turns the warm-up on)
  const offscreen = postFXNeeded({ glow: state.bloomOn && sceneHasGlow() })
  if (state.shaderWarmup.ready(state.renderer, state.scene, camera, { offscreen })) return true
  if (!state.continuous && !state.shaderRetryTimer) {
    state.shaderRetryTimer = setTimeout(() => {
      state.shaderRetryTimer = null
      requestRender()
    }, 16)
  }
  return false
}

// Hide whole prop/character roots from the color pass when they are outside
// the current view — unless they could still throw a shadow into it.
//
// IMPORTANT: a shadow caster must stay on the default layer and visible. three's
// shadow pass tests each object's layers against the MAIN camera's layers (not
// the shadow camera's), so parking an off-screen caster on a "shadow-only" layer
// the main camera ignores silently removes it from the shadow map — which is
// what made props and characters near the edge of view stop casting shadows.
// Off-screen meshes are still frustum-culled per mesh in the colour pass, so
// leaving them visible costs very little.
//
// Same pass also gathers the casters' bounds so the key light's shadow camera
// can be fitted to the whole scene (see updateShadowFit).
const _cullBox = new THREE.Box3()
const _meshInverse = new THREE.Matrix4()
const _cullSpheres = [] // reused bounding spheres (see applyRenderCulling)

function applyRenderCulling(camera) {
  if (!camera || !state.scene) return () => {}

  const viewFrustum = makeCameraFrustum(camera)
  const shadowCamera = state.dirLight?.shadow?.camera
  let anotherShadowLight = false
  state.scene.traverse((obj) => {
    if (obj.isLight && obj.castShadow && obj !== state.dirLight) anotherShadowLight = true
  })
  const shadowEnabled = state.shadowMap && (state.keyShadowWanted || anotherShadowLight)
  const shadowFrustum = shadowEnabled && shadowCamera ? makeCameraFrustum(shadowCamera) : null
  const objectRoots = getObjectRoots()
  const objectRootSet = new Set(objectRoots)
  const roots = new Set(objectRoots)
  for (const model of state.characters.values()) roots.add(model.root)
  const changed = []
  const casterSpheres = []
  let focusSphere = null // the active character's
  let reach = 0 // how far the characters have got from the middle of the ground disc
  const meshSpheres = [] // three's own (out of date) spheres, put back after the draw
  const refreshMeshSphere = (mesh, box) => {
    meshSpheres.push([mesh, mesh.boundingSphere])
    _meshInverse.copy(mesh.matrixWorld).invert()
    mesh.boundingSphere = box.getBoundingSphere(new THREE.Sphere()).applyMatrix4(_meshInverse)
  }
  const characterRoots = new Set([...state.characters.values()].map((model) => model.root))
  let casterSphereCount = 0
  const maxCasterRadius = Math.max(state.modelRadius * 10, 20)

  for (const root of roots) {
    if (!root || !root.visible) continue
    root.updateMatrixWorld(true)
    // Scratch objects, reused every frame (this runs for every root on every draw).
    const sphere = _cullSpheres[casterSphereCount] || (_cullSpheres[casterSphereCount] = new THREE.Sphere())
    posedWorldBox(root, _cullBox, refreshMeshSphere).getBoundingSphere(sphere)
    if (characterRoots.has(root) && sphere.radius > 0 && state.ground) {
      reach = Math.max(reach, Math.hypot(sphere.center.x - state.ground.position.x, sphere.center.z - state.ground.position.z))
    }
    const inView = viewFrustum.intersectsSphere(sphere)
    const distantBackground = ((state.performanceMode && state.performanceBackgroundObjects) || state.quality.hideDistant) &&
      objectRootSet.has(root) && camera.position.distanceTo(sphere.center) > Math.max(6, state.modelRadius * 4)

    let castsShadow = false
    if (shadowEnabled && !distantBackground) {
      root.traverse((obj) => {
        if (!obj.isMesh || !obj.castShadow) return
        castsShadow = true
        shareShadowMaterial(obj)
      })
      if (castsShadow && sphere.radius > 0 && sphere.radius <= maxCasterRadius) {
        casterSpheres.push(sphere)
        if (root === state.currentModel?.root) focusSphere = sphere
        casterSphereCount++ // that Sphere is now taken; the next root gets the next one
      }
    }
    if (inView && !distantBackground) continue

    // Out of view: keep it only if it can still shadow something in view.
    // Other light types may use cube or point-light shadow cameras, so their
    // exact projected receiver region is not available here; keeping these
    // casters is conservative.
    const keepForShadow = !distantBackground && castsShadow && (
      shadowFrustum?.intersectsSphere(sphere) || anotherShadowLight
    )
    if (keepForShadow) continue
    changed.push({ root, visible: root.visible })
    root.visible = false
  }

  if (shadowEnabled) updateShadowFit(casterSpheres, focusSphere)
  if (shadowEnabled || state.shadow?.visible) updateShadowFloor()
  growGround(reach)
  syncKeyShadowAllocation(casterSpheres.length > 0)

  state.cullSignature = cullSignature(changed.map((c) => c.root))

  return () => {
    for (const previous of changed) previous.root.visible = previous.visible
    for (const [mesh, sphere] of meshSpheres) mesh.boundingSphere = sphere
  }
}

// The key light only casts while something can cast on it, so an empty scene (nothing loaded, or right
// after New Project) holds no shadow map at all (see planKeyShadow).
function syncKeyShadowAllocation(hasCasters) {
  const dl = state.dirLight
  if (!dl) return
  const plan = planKeyShadow({ wanted: state.keyShadowWanted, hasCasters, castShadow: dl.castShadow, hasMap: !!dl.shadow.map })
  if (plan.change) dl.castShadow = plan.cast
  if (plan.freeMap) {
    dl.shadow.map.dispose()
    dl.shadow.map = null
  }
}

// Refit the key light's shadow camera to every caster in the scene, so props
// and characters that were added or moved after the first model loaded are
// still inside the shadow map. Re-fits only on a meaningful change.
function updateShadowFit(casterSpheres, focus) {
  const next = fitShadowExtents(casterSpheres, {
    minHalf: Math.max(state.modelRadius * 3, 1),
    maxHalf: Math.max(state.modelRadius * 20, 10),
    focus,
  })
  if (!next || !needsRefit(state.shadowFit, next)) return
  state.shadowFit = next
  positionLight()
}

// Keep the shadow receiver (and blob) on the surface under the active
// character rather than at the height the model happened to load at — saved
// projects restore the character's transform AFTER load, so a character
// standing on a raised map used to cast its shadow onto a plane far below it.
// The invisible shadow-catching plane is only a stand-in floor for scenes with
// nothing to land shadows on. It is an endless flat sheet, so wherever a real
// surface exists (a map, a platform, the ground disc) it must stay hidden —
// otherwise its shadows hang in mid-air past the edge of that surface, or show
// through walls and across other levels. Real meshes receive shadows themselves.
function syncShadowReceiverVisibility() {
  if (!state.shadowReceiver) return
  const realOn = !(state.performanceMode && state.performanceEffects) && state.shadowOn && state.shadowMap
  state.shadowReceiver.visible = !!realOn && !state.shadowSurfaceBelow && !state.ground?.visible
}

// Where a character stands: under its hips, because a walking clip carries the body away from the root.
const _hipAt = new THREE.Vector3()
function standingSpot(model, out) {
  model.root.getWorldPosition(out)
  if (state.standing?.root !== model.root) state.standing = { root: model.root, hip: findHip(model.bones) }
  if (state.standing.hip) {
    state.standing.hip.getWorldPosition(_hipAt)
    out.x = _hipAt.x
    out.z = _hipAt.z
  }
  return out
}

// The ground disc reaches past every character, so one that walks off is still on it (and has somewhere to cast a
// shadow). It keeps its usual size while they are in its inner half.
function growGround(reach) {
  const base = state.groundRadius
  if (!state.ground || !base || !Number.isFinite(reach)) return
  const radius = Math.max(base, reach + base * 0.5)
  if (state.ground.scale.x !== radius) state.ground.scale.set(radius, radius, 1)
}

const _feet = new THREE.Vector3()
const _probedAt = new THREE.Vector3()

function updateShadowFloor() {
  const model = state.currentModel
  if (!model?.root) return
  const feet = standingSpot(model, _feet)
  // The receiver lies under everything the key light can shadow, wherever that has moved to.
  if (state.shadowReceiver) {
    const { center, half } = state.shadowFit || { center: feet, half: 0 }
    const size = Math.max(state.modelRadius * 6, half * 3)
    state.shadowReceiver.position.set(center.x, state.shadowReceiver.position.y, center.z)
    state.shadowReceiver.scale.set(size, size, 1)
  }
  if (state.shadow) state.shadow.position.set(feet.x, state.shadow.position.y, feet.z)
  const now = typeof performance !== 'undefined' ? performance.now() : 0
  const jumped = _probedAt.distanceTo(feet) > state.modelRadius * 0.25 // scrubbed or exporting: do not wait
  if (now - state.shadowFloorProbeAt < 150 && !jumped) return
  state.shadowFloorProbeAt = now
  _probedAt.copy(feet)
  const roots = getObjectRoots()
  let floorY = state.groundY
  let surfaceBelow = false
  if (roots.length) {
    const probe = probeFloor(collectFloorReceivers(roots), feet, {
      startAbove: Math.max(state.modelRadius * 0.25, 0.1),
      fallback: state.groundY,
    })
    floorY = probe.y
    surfaceBelow = probe.hit
  }
  if (surfaceBelow !== state.shadowSurfaceBelow) {
    state.shadowSurfaceBelow = surfaceBelow
    syncShadowReceiverVisibility()
  }
  if (state.shadowFloorY !== null && Math.abs(floorY - state.shadowFloorY) < 1e-4) return
  state.shadowFloorY = floorY
  const lift = state.modelRadius * 0.001
  if (state.shadowReceiver) state.shadowReceiver.position.y = floorY + lift
  if (state.shadow) state.shadow.position.y = floorY + lift * 2
}

function makeCameraFrustum(camera) {
  camera.updateMatrixWorld(true)
  const matrix = new THREE.Matrix4().multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse)
  return new THREE.Frustum().setFromProjectionMatrix(matrix)
}

function updateFreeCameraClipping() {
  if (!state.camera || !state.controls) return
  const distance = state.camera.position.distanceTo(state.controls.target)
  const radius = Math.max(state.modelRadius, 0.5)
  const near = Math.max(0.01, radius * 0.001)
  const far = Math.max(distance + radius * 8, radius * 20)
  if (state.camera.near === near && state.camera.far === far) return
  state.camera.near = near
  state.camera.far = far
  state.camera.updateProjectionMatrix()
}

// Continuous render loop, used later for animation playback. Off by default.
// `reason` lets more than one system (animation playback, live cloth) ask for
// the loop without turning it off under each other's feet — the loop only
// actually stops once nobody has an active reason left.
export function setContinuousRender(on, reason = 'anim') {
  if (on) state.continuousReasons.add(reason)
  else state.continuousReasons.delete(reason)
  const shouldRun = state.continuousReasons.size > 0
  if (shouldRun === state.continuous) return
  state.continuous = shouldRun
  if (shouldRun) {
    // Playback is already the busiest path: keep animation responsive on
    // high-DPI displays and restore the full viewport ratio when idle.
    state.renderer?.setPixelRatio(getPerformancePixelRatio())
    if (state.clock) state.clock.getDelta() // reset delta so the first frame isn't a big jump
    const tick = () => {
      if (!state.continuous) return
      state.animId = requestAnimationFrame(tick)
      if (state.capturingFrames) {
        // An image sequence steps time itself; real time must not move anything in between.
        state.clock?.getDelta()
        return
      }
      const now = performance.now()
      const store = useStore.getState()
      const previewFrameInterval =
        store.previewing && store.showTargetFrameRateInPreview
          ? 1000 / normalizeVideoFps(store.exportVideoFps)
          : 0
      if (
        state.recordingFrameInterval &&
        now - state.lastRecordingFrameAt < state.recordingFrameInterval - 2 // half a refresh of slack, or 30 fps on a 60 Hz screen keeps landing on 50 ms
      ) return
      if (state.recordingFrameInterval) state.lastRecordingFrameAt = now
      else if (previewFrameInterval) {
        if (now - state.lastPreviewFrameAt < previewFrameInterval - 2) return
        state.lastPreviewFrameAt = now
      } else if (state.qualityFrameInterval) {
        // The Quality preset's frame-rate cap (the animation clock keeps real time: skipped frames just make the next one cover more)
        if (now - state.lastQualityFrameAt < state.qualityFrameInterval - 2) return
        state.lastQualityFrameAt = now
      }
      const delta = state.clock ? state.clock.getDelta() : 0
      const speed = Number(useStore.getState().speed) || 1
      const animationDelta =
        globalClock && !globalClockLoop && globalClockDuration > 0
          ? Math.min(delta, Math.max(0, globalClockDuration - useStore.getState().globalTime) / speed)
          : delta
      // Smoothed FPS for the stats readout (only meaningful while playing).
      if (delta > 0) state.fps = state.fps * 0.9 + (1 / delta) * 0.1
      // Guarded: a thrown error in any one step (mixer, cloth playback, the
      // render call itself…) used to silently kill this frame's draw call —
      // since the next rAF was already scheduled above, playback LOOKED like
      // it was still running (time kept advancing) while the screen just
      // never updated again. Catch here so one bad frame logs a warning and
      // gets skipped instead of freezing everything after it.
      try {
        advanceWind(animationDelta)
        updateAnimation(animationDelta) // advance the mixer before drawing
        stepObjectAnimation(animationDelta, globalClock ? globalClockLoop : undefined)
        livePose?.() // webcam capture, on top of what plays
        stepIkPins() // hold pinned hands / feet on their markers (after the animation and any moving object)
        advanceGlobalClock(animationDelta)
        stepClothLive(animationDelta) // step any LIVE cloth sims, following the current pose
        stepDangleLive(animationDelta) // swing any dangle (hair/accessory) bones under gravity
        if (getDebrisEntries().length) showDebrisAt(particleClock(useStore.getState(), { globalRunning: globalClock })) // the cloth on the pieces follows them
        stepSoftCloth(animationDelta) // soft cloth / swing zones on parts (after every pose change above)
        updateCamTransition(animationDelta) // glide any in-progress camera cut
        resyncObjectGizmo() // keep a character's model gizmo attached to its moving animated root
        // A recording needs every frame drawn; otherwise a frame whose shaders are still compiling is skipped.
        renderOnce({ mayWait: !state.recorder && !state.videoCapture && !state.recordingFrameInterval })
      } catch (err) {
        console.error('Render tick failed, skipping this frame:', err)
      }
    }
    state.animId = requestAnimationFrame(tick)
  } else {
    cancelAnimationFrame(state.animId)
    state.renderer?.setPixelRatio(getPerformancePixelRatio())
    state.fps = 0
    requestRender()
  }
}

// Move the playhead.
export function scrubTimeline(t) {
  scrub(t)
  resyncObjectGizmo()
}

// After keyframes change behind the engine's back (undo/redo), re-bake the
// active character's keyframe-edit playback so the viewport and timeline agree.
// Leaves playback paused at the same time, or stopped at the rest pose.
export function refreshEditPlayback() {
  if (!state.activeCharacterId) return
  const before = useStore.getState()
  const t = before.currentTime
  const wasStopped = before.playback === 'stopped'
  if (before.playbackSource === 'clip' && before.activeClipName) {
    // Undo/redo changed the editor's keys: keep them as unsaved working keys rather than rewriting the clip.
    if (!startWorkingFromClip(before.activeClipName)) return
  }
  const s = useStore.getState()
  if (s.playbackSource !== 'edit' || wasStopped) return
  const d = selectEdit(s.animData, s.animDuration, { loop: s.loop, speed: s.speed })
  s.setDuration(d)
  s.setPlayback('paused')
  s.setCurrentTime(Math.min(t, d))
  s.setInsertTime(Math.min(t, d))
  scrub(Math.min(t, d))
  requestRender()
}

function handleResize() {
  const { container, renderer, camera } = state
  if (!container || !renderer) return
  // While exporting at a fixed size the canvas keeps that size (and the
  // viewport just letterboxes it); the window can still be resized freely.
  const override = state.outputOverride
  const width = override ? override.width : container.clientWidth || 1
  const height = override ? override.height : container.clientHeight || 1
  if (override) {
    renderer.setPixelRatio(1)
    renderer.setSize(width, height, false)
  } else {
    renderer.setSize(width, height)
  }
  camera.aspect = width / height
  camera.updateProjectionMatrix()
  if (state.viewCamera) {
    state.viewCamera.aspect = width / height
    state.viewCamera.updateProjectionMatrix()
  }
  resizePostFX(width, height, override ? 1 : getPerformancePixelRatio())
  requestRender()
}

// Aspect ratio the scene is currently being drawn at (the viewport, or the fixed
// export size while recording / saving an image).
function getViewAspect() {
  if (state.outputOverride) return state.outputOverride.width / state.outputOverride.height
  return (state.container?.clientWidth || 1) / (state.container?.clientHeight || 1)
}

// ---------------------------------------------------------------------------
// Model loading / disposal
// ---------------------------------------------------------------------------

let characterIdCounter = 0
let characterClipboard = null

// Load a model file as the ACTIVE character.
//   addNew=false (default): replaces the active character in place (legacy
//     single-character behaviour — used by "load a different character").
//   addNew=true: keeps every existing character in the scene and adds this
//     one alongside them as a new, separately-posable character.
export async function loadModelFile(file, { addNew = false, shouldAbort = null } = {}) {
  const store = useStore.getState()
  const shouldFrameInitialCharacter = state.characters.size === 0 && store.sceneObjects.length === 0
  const isAddition = !state.currentModel || (addNew && !!state.currentModel)
  const previousCharacterState = isAddition ? captureCharacterUndoContext(store) : null
  store.setLoading(true)
  try {
    const parsed = await loadModel(file, { autoDecimate: store.autoDecimate, textureMax: effectiveTextureMax(store.qualityPreset, store.importTextureLimit), meshMax: getQualityPreset(store.qualityPreset).meshBudget })
    if (shouldAbort?.()) {
      disposeObject(parsed.root)
      store.setLoading(false)
      return null
    }
    parsed.file = parsed.persistFile || file // retain the source blob so the model can be saved to a project (a .blend's converted .glb)
    prepareModelTextures(parsed)

    let id
    if (addNew && state.currentModel) {
      id = `char_${++characterIdCounter}`
      // Space new arrivals out along X so they don't spawn stacked on top of
      // one another; the user can reposition freely afterwards.
      parsed.root.position.x += state.characters.size * 1.5
    } else {
      // Replacing the active character (or this is the very first load).
      id = state.activeCharacterId || 'character'
      disposeCharacter(id) // free the previous occupant of this slot FIRST
    }

    state.scene.add(parsed.root)
    parsed.root.traverse((o) => {
      if (o.isMesh) {
        o.castShadow = true
        o.receiveShadow = true
      }
    })
    prepareSkinnedRaycast(parsed.root)
    state.characters.set(id, parsed)
    setCharacterObject(id, parsed.root, parsed.info.name) // make the character movable

    // Record the as-loaded (Standard/PBR) materials, then apply the active mode
    // + shading/outline settings. Non-destructive — originals are kept.
    recordOriginalMaterials(parsed)
    applyModelMaterials()

    if (addNew && state.currentModel) {
      useStore.getState().addCharacter(id, parsed.info)
    } else {
      useStore.getState().setModelInfo(parsed.info)
    }
    // Only the first character establishes the initial viewport. Adding or
    // replacing another character must leave the user's current view alone.
    setActiveCharacter(id, parsed, { frame: shouldFrameInitialCharacter, isNewLoad: true })
    const activeCharacter = useStore.getState()
    setFlattenerConfig(id, parsed, activeCharacter.flattenerEnabled, activeCharacter.flatteners)
    hideUnwornOutfits(parsed)
    if (isAddition) recordCharacterAdded(id, previousCharacterState)

    requestRender()
    return parsed
  } catch (err) {
    store.setLoadError(err.message || String(err))
    throw err
  }
}

// Undo / redo of hiding a part: note it with the character that owns the part, which may no longer be the active one.
export function storeMeshVisible(uuid, visible) {
  const s = useStore.getState()
  const owner = Object.keys(s.characters).find(
    (id) => id !== String(s.activeCharacterId) && s.characters[id]?.modelInfo?.meshes?.some((m) => m.uuid === uuid),
  )
  if (!owner) return s.setMeshVisible(uuid, visible)
  const character = s.characters[owner]
  const meshOverrides = {
    ...character.meshOverrides,
    [uuid]: { outline: true, shading: 'full', ...character.meshOverrides?.[uuid], visible },
  }
  useStore.setState({ characters: { ...s.characters, [owner]: { ...character, meshOverrides } } })
}

// A model can bring outfits it isn't wearing (see outfits.js): those parts start hidden.
function hideUnwornOutfits(parsed) {
  const hidden = initialMeshOverrides(parsed.info.meshes)
  if (!Object.keys(hidden).length) return
  useStore.setState((s) => ({ meshOverrides: { ...s.meshOverrides, ...hidden } }))
  for (const mesh of parsed.meshes) if (hidden[mesh.uuid]) mesh.visible = false
}

// Make `id` the character that posing / mesh-edit / the transform gizmo
// operate on. Every OTHER loaded character stays in the scene exactly as
// posed AND KEEPS PLAYING its own animation/cloth in the background — only
// posing/mesh-edit are single-character-at-a-time by nature (there's one
// gizmo). `isNewLoad` is set by loadModelFile for a character's very first
// activation, which is when a fresh animation mixer needs to be created.
export function setActiveCharacter(id, parsedArg, { frame = false, isNewLoad = false } = {}) {
  const parsed = parsedArg || state.characters.get(id)
  if (!parsed) return
  if (state.activeCharacterId && state.activeCharacterId !== id) {
    clearPoseModel()
    clearMeshEditModel()
    // NOTE: animation and cloth are intentionally left running. Animation's
    // mixer keeps advancing every loaded character each frame regardless of
    // which one is active (see animation.js's updateAnimation), and cloth is
    // keyed per-mesh — so switching who you're EDITING doesn't interrupt
    // anyone else's playback or drape.
  }
  state.currentModel = parsed
  state.activeCharacterId = id
  setPoseModel(parsed) // capture rest pose + build the bone-dot overlay
  setMeshEditModel(parsed) // capture part rest transforms for Mesh mode
  if (isNewLoad) {
    setAnimationModel(parsed, id) // brand-new character: fresh mixer + baked clips
  } else {
    setActiveAnimationCharacter(id) // already loaded: just refocus editing, keep playing
  }
  useStore.getState().setActiveCharacterId(id)
  if (frame) frameCameraToObject(parsed.root)
  requestRender()
}

// Push the ACTIVE character's dangle-chain settings (store's dangleEnabled /
// dangleChains) into the physics engine. Called from a Viewport effect
// whenever either changes — toggling the master switch, adding/removing a
// chain, or dragging a stiffness/gravity/damping slider.
export function syncActiveDangleConfig(enabled, chains, windEnabled, windDirection, windStrength, windFluctuation) {
  setWindConfig(windEnabled, windDirection, windStrength, windFluctuation)
  if (!state.activeCharacterId || !state.currentModel) return
  setDangleConfig(state.activeCharacterId, state.currentModel, enabled, chains)
}

export function syncActivePartRigBodyFollow(enabled) {
  if (!state.currentModel) return
  setPartRigBodyFollow(state.currentModel, enabled)
  refreshPoseOverlays()
  requestRender()
}

// Snap the active character's dangle bones back onto its current pose,
// killing any in-flight swing — used right after creating a chain (so it
// doesn't lurch in from wherever its bones happened to be) and by a panel
// "reset" action.
export function resetActiveDangle(chainId) {
  if (!state.activeCharacterId) return
  resetDangle(state.activeCharacterId, chainId)
  requestRender()
}

// "Reset dangle poses": rebuild the active character's Add bones dangle chains from their rigs (default
// settings, current bones), then snap them onto the pose. Returns how many rigs were rebuilt.
export function resetDangleChainsToRigs() {
  if (!state.activeCharacterId || !state.currentModel) return 0
  const model = state.currentModel
  const count = rebuildRigChainsUndoable(getPartRigEntries(model), (root) => collectDescendantBoneNames(model, root, 64))
  if (count) resetActiveDangle()
  return count
}

// Every bone that belongs to a dangle chain (dangle or cloth type) or to an Add bones group on the ACTIVE
// character, rigged cloth bones included whether or not the group has physics on yet. Used by the Pose
// panel's "Hide dangle & cloth bones" toggle.
export function getPhysicsBoneNames(chains) {
  const names = new Set((chains || []).flatMap((c) => c.boneNames || []))
  if (state.currentModel) {
    for (const rig of getPartRigEntries(state.currentModel)) (rig.boneNames || []).forEach((n) => names.add(n))
  }
  return names
}

// "Reset bone physics": do what opening every Add bones group with Edit and pressing Update with no changes does —
// rebuild its bones from its own settings and re-point its dangle chains at them — then settle the simulation.
// A group other groups hang off can't be rebuilt in place (same rule as Update), so its chains are reset to the
// group's defaults instead. One undo step. Returns { updated, chainsOnly }.
export function reapplyAddBonesGroups() {
  const none = { updated: 0, chainsOnly: 0 }
  if (!state.activeCharacterId || !state.currentModel) return none
  const model = state.currentModel
  const descend = (root) => collectDescendantBoneNames(model, root, 64)
  const result = { ...none }
  runAsOneSceneStep(() => {
    for (const entry of [...getPartRigEntries(model)]) {
      if (!entry.result) continue
      const entries = getPartRigEntries(model)
      const before = { id: entry.id, label: entry.label, boneNames: entry.boneNames, rootBoneNames: entry.rootBoneNames }
      const chainIds = getDangleChainsForRig(useStore.getState().dangleChains, entry, entries).map((c) => c.id)
      const res = updatePartRig(model, entry.id, { label: entry.label, options: entry.options })
      if (res.ok) {
        regroupRigChainsUndoable(chainIds, { id: res.entry.id, name: res.entry.label }, before, res.entry, descend)
        result.updated++
      } else if (rebuildRigChainsUndoable([entry], descend)) {
        result.chainsOnly++
      }
    }
  })
  if (result.updated || result.chainsOnly) resetActiveDangle()
  return result
}

// Bone name + every bone hanging off it in the ACTIVE character's skeleton —
// the "add this bone and its whole dangling tail" convenience the Pose
// panel's dangle section uses so picking one hair/ponytail root bone sweeps
// up the rest of the strand automatically.
export function collectActiveDangleDescendants(boneName) {
  if (!state.currentModel) return [boneName]
  return collectDescendantBoneNames(state.currentModel, boneName)
}

// Suspend/resume orbiting for the duration of a Ctrl/Cmd-drag box-select in
// Object mode (see Viewport.jsx) — mirrors how a TransformControls drag
// already disables orbit while it's in progress.
export function setOrbitSuspended(suspended) {
  if (!state.controls) return
  state.controls.enabled = !suspended && !state.controls.locked
}

// Start every loaded character playing whatever clip/edit-source IT currently
// has selected (each character remembers its own activeClipName/playbackSource/
// animData — see the store's per-character fields). Characters with nothing
// selected are left alone. `loop`/`speed` default to the shared transport
// settings but can be overridden (e.g. a recorded shot always plays once,
// regardless of the loop toggle). Returns { started, maxDuration } —
// maxDuration is the longest of the clips just armed (seconds), 0 if none.
export function playAllCharacters({ loop, speed, stopAtFirstClipEnd = false } = {}) {
  const store = useStore.getState()
  const opts = { loop: stopAtFirstClipEnd ? false : (loop ?? store.loop), speed: speed ?? store.speed }
  const uiActiveId = state.activeCharacterId
  let started = 0
  let maxDuration = 0
  let minDuration = Infinity
  const transports = {}
  for (const id of store.characterOrder) {
    if (!state.characters.has(id)) continue
    const c = id === uiActiveId ? store : store.characters[id]
    if (!c) continue
    setActiveAnimationCharacter(id) // point the animation module's `a` proxy at this character
    let durSec = 0
    if (c.playbackSource === 'edit') {
      durSec = selectEdit(c.animData, store.animDuration, opts)
    } else if (c.activeClipName) {
      durSec = selectClip(c.activeClipName, { ...opts, inPlace: c.removeClipMovement }, c.animData)
    }
    if (durSec > 0) {
      if (play()) {
        started++
        maxDuration = Math.max(maxDuration, durSec)
        minDuration = Math.min(minDuration, durSec)
        transports[id] = { playback: 'playing', currentTime: getCurrentTime(), duration: durSec }
      }
    }
  }
  setActiveAnimationCharacter(uiActiveId) // restore whichever character the UI is focused on
  if (started > 0) {
    syncCharacterTransports(transports)
    useStore.setState({ playback: 'playing' })
    requestRender()
  }
  return { started, maxDuration, minDuration: started ? minDuration : 0 }
}

// Write each character's own transport state (playback, playhead and, for a keyframe edit, the insert point) after
// an "All animation" action, so every character's individual timeline shows where Play all / Stop all / the shared
// scrubber left it. The focused character lives in the flat store fields, every other one in `characters[id]`
// (it is loaded from there when it's selected). `updates` maps id → partial fields.
function syncCharacterTransports(updates) {
  const ids = Object.keys(updates)
  if (!ids.length) return
  useStore.setState((s) => {
    const patch = {}
    let characters = null
    for (const id of ids) {
      const u = updates[id]
      if (id === s.activeCharacterId) {
        Object.assign(patch, u)
        if ('currentTime' in u && s.playbackSource === 'edit') patch.insertTime = u.currentTime
      } else if (s.characters[id]) {
        characters = characters || { ...s.characters }
        const next = { ...characters[id], ...u }
        if ('currentTime' in u && next.playbackSource === 'edit') next.insertTime = u.currentTime
        characters[id] = next
      }
    }
    if (characters) patch.characters = characters
    return patch
  })
}

// --- All-animation timeline ---------------------------------------------------
// One shared playhead over every loaded character AND every keyed object, so
// the whole scene can be scrubbed / played / paused together. Each character
// keeps its own clip and each object its own track; this just drives them all
// from a single time (a shorter clip holds its last pose, or loops when Loop
// is on, exactly as it would under Play all).
let globalClock = false // true while Play all is running, advancing globalTime
let globalClockDuration = 0

function hasKeys(v) {
  if (Array.isArray(v)) return v.length > 0
  if (v && typeof v === 'object') return Object.values(v).some(hasKeys)
  return false
}

function objectKeysExist(store) {
  return Object.values(store.objectAnimData || {}).some((keys) => keys && keys.length) ||
    Object.values(store.objectAttachmentData || {}).some((track) => track?.keys?.length) ||
    debrisEnd(store.sceneObjects) > 0
}

function standaloneCameraLightKeysExist(store) {
  return !(store.characterOrder || []).length &&
    (Object.values(store.animData?.cameras || {}).some((keys) => keys?.length) ||
      Object.values(store.animData?.lights || {}).some((keys) => keys?.length))
}

// A particle effect moves by itself, so a scene with nothing else to play can still be played and recorded.
function particlesExist(store) {
  return (store.sceneObjects || []).some((item) => item.kind === 'particles')
}

// Length of the whole scene's animation in seconds: the longest of every
// character's selected clip / keyframe edit and the object-motion duration.
// Read-only (never switches the active character), so safe to call in render.
export function getAllTimelineDuration({ stopAtFirstClipEnd = false } = {}) {
  const store = useStore.getState()
  const uiActiveId = state.activeCharacterId
  let max = 0
  const characterDurations = []
  for (const id of store.characterOrder) {
    if (!state.characters.has(id)) continue
    const c = id === uiActiveId ? store : store.characters[id]
    if (!c) continue
    let d = 0
    if (c.playbackSource === 'edit') d = hasKeys(c.animData) ? store.animDuration : 0
    else if (c.activeClipName) d = getCharacterClipDuration(id, c.activeClipName)
    if (d > 0) {
      characterDurations.push(d)
      if (d > max) max = d
    }
  }
  if (stopAtFirstClipEnd && characterDurations.length) {
    max = Math.min(...characterDurations)
    return max
  }
  if (objectKeysExist(store) || standaloneCameraLightKeysExist(store)) {
    max = Math.max(max, getObjectAnimationDuration(store))
  }
  if (!(max > 0) && particlesExist(store)) max = getObjectAnimationDuration(store)
  return max
}

// Put every character and object at time `t` and leave them paused there
// (Play all then carries on from this point).
export function scrubAllTimeline(t) {
  const store = useStore.getState()
  const opts = { loop: store.loop, speed: store.speed }
  const total = getAllTimelineDuration()
  const time = Math.max(0, Math.min(Number(t) || 0, total))
  const wrap = (dur) => (store.loop && dur > 0 && time > dur ? time % dur : time)
  const uiActiveId = state.activeCharacterId
  let any = false
  let uiTime = null
  const transports = {}
  for (const id of store.characterOrder) {
    if (!state.characters.has(id)) continue
    const c = id === uiActiveId ? store : store.characters[id]
    if (!c) continue
    setActiveAnimationCharacter(id)
    if (!hasActiveAction()) {
      let durSec = 0
      if (c.playbackSource === 'edit') durSec = hasKeys(c.animData) ? selectEdit(c.animData, store.animDuration, opts) : 0
      else if (c.activeClipName) durSec = selectClip(c.activeClipName, { ...opts, inPlace: c.removeClipMovement }, c.animData)
      if (!(durSec > 0)) continue
    }
    pause()
    const at = wrap(getClipDuration())
    scrub(at)
    any = true
    if (id === uiActiveId) uiTime = at
    transports[id] = { playback: 'paused', currentTime: at }
  }
  setActiveAnimationCharacter(uiActiveId)
  syncCharacterTransports(transports)
  if (objectKeysExist(store) || standaloneCameraLightKeysExist(store) || (!any && particlesExist(store))) {
    if (store.objectAnimPlaying) pauseObjectAnimation()
    else if (!isObjectAnimationPaused()) {
      startObjectAnimation() // takes the rest snapshot Stop restores to…
      pauseObjectAnimation() // …then holds at the scrub time instead of running
    }
    scrubObjectAnimation(wrap(getObjectAnimationDuration(store)))
  }
  globalClock = false
  globalClockDuration = total
  const patch = { globalTime: time }
  if (any) patch.playback = 'paused'
  if (uiTime !== null) patch.currentTime = uiTime
  useStore.setState(patch)
  requestRender()
  return transports
}

// Called by the Play-all / resume buttons once everything has been started, to
// make the shared playhead follow along. `fromStart` restarts it at 0.
export function startGlobalClock(fromStart, options = {}) {
  const store = useStore.getState()
  const stopAtFirstClipEnd = options.stopAtFirstClipEnd ?? store.stopAtFirstClipEnd
  globalClockDuration = options.duration ?? getAllTimelineDuration({ stopAtFirstClipEnd })
  if (!(globalClockDuration > 0)) {
    globalClock = false
    return false
  }
  globalClockLoop = options.loop ?? (store.loop && !stopAtFirstClipEnd)
  const cur = store.globalTime
  if (fromStart || (globalClockDuration > 0 && cur >= globalClockDuration)) useStore.setState({ globalTime: 0 })
  globalClock = true
  return true
}

let globalClockLoop = true

// True while Play all's shared playhead is running (the timeline bar follows the active character instead when not).
export function isGlobalClockRunning() {
  return globalClock
}

export function pauseGlobalClock() {
  globalClock = false
}

function advanceGlobalClock(delta) {
  if (!globalClock) return
  const s = useStore.getState()
  if (!(globalClockDuration > 0)) {
    globalClock = false
    useStore.setState({ globalTime: 0 })
    return
  }
  let t = s.globalTime + Math.max(0, delta) * (Number(s.speed) || 1)
  const d = globalClockDuration
  if (d > 0 && t >= d) {
    if (globalClockLoop) t %= d
    else {
      t = d
      globalClock = false
    }
  }
  useStore.setState({ globalTime: t })
  if (!globalClock && d > 0 && t >= d) {
    pauseAllCharacters()
    pauseObjectAnimation()
  }
}

// Freeze every loaded character mid-clip (keeps each one's place, unlike stop).
export function pauseAllCharacters() {
  globalClock = false
  const store = useStore.getState()
  const uiActiveId = state.activeCharacterId
  const transports = {}
  for (const id of store.characterOrder) {
    if (!state.characters.has(id)) continue
    setActiveAnimationCharacter(id)
    pause()
    if (hasActiveAction()) transports[id] = { playback: 'paused', currentTime: getCurrentTime() }
  }
  setActiveAnimationCharacter(uiActiveId)
  syncCharacterTransports(transports)
  useStore.setState({ playback: 'paused' })
  requestRender()
}

// Continue every paused character from where it was frozen. Returns how many
// had something armed to resume (0 means nothing was paused — start fresh).
export function resumeAllCharacters() {
  const store = useStore.getState()
  const uiActiveId = state.activeCharacterId
  let resumed = 0
  const transports = {}
  for (const id of store.characterOrder) {
    if (!state.characters.has(id)) continue
    setActiveAnimationCharacter(id)
    if (!hasActiveAction()) continue
    if (play()) {
      resumed++
      transports[id] = { playback: 'playing' }
    }
  }
  setActiveAnimationCharacter(uiActiveId)
  syncCharacterTransports(transports)
  if (resumed > 0) {
    useStore.setState({ playback: 'playing' })
    requestRender()
  }
  return resumed
}

// Stop every loaded character's playback (used by the Stop-all button and
// before a preview/recording pass, so a shot always starts from a clean rest).
export function stopAllCharacters() {
  const store = useStore.getState()
  const uiActiveId = state.activeCharacterId
  const transports = {}
  for (const id of store.characterOrder) {
    if (!state.characters.has(id)) continue
    setActiveAnimationCharacter(id)
    stop()
    resetCharacterPhysics(id)
    transports[id] = { playback: 'stopped', currentTime: 0 }
  }
  setActiveAnimationCharacter(uiActiveId)
  syncCharacterTransports(transports)
  globalClock = false
  useStore.setState({ playback: 'stopped', currentTime: 0, globalTime: 0 })
}

// Put one character's physics back on its stopped pose: dangle bones, soft cloth / swing zones and the
// full cloth simulation. stop() only returns the rig and meshes to rest, so anything simulated on top
// would otherwise stay wherever the last frame left it.
export function resetCharacterPhysics(id) {
  resetDanglePose(id)
  const meshes = state.characters.get(id)?.meshes || []
  restoreSoftRestForMeshes(meshes)
  for (const mesh of meshes) resetCloth(mesh.uuid)
  requestRender()
}

// Stop button for the focused character: same as Stop all, but for just this one.
export function stopActiveCharacter() {
  stop()
  if (state.activeCharacterId) resetCharacterPhysics(state.activeCharacterId)
}


// and drop it from the registry). If it was the active one, another loaded
// character (if any) becomes active.
// Test seam: register an already-parsed model as a loaded character without a
// WebGL context or file load (loadModelFile needs both). Mirrors the registry
// part of loadModelFile; not used by the app.
export function __seedCharacterForTest(id, parsed, threeScene, { recordHistory = false } = {}) {
  const previousState = recordHistory ? captureCharacterUndoContext(useStore.getState()) : null
  if (!state.scene) state.scene = threeScene
  state.scene.add(parsed.root)
  state.characters.set(id, parsed)
  setCharacterObject(id, parsed.root, parsed.info.name)
  useStore.getState().addCharacter(id, parsed.info)
  state.activeCharacterId = id
  state.currentModel = parsed
  if (recordHistory) recordCharacterAdded(id, previousState)
}

export function removeCharacter(id, recordHistory = true) {
  if (!recordHistory) {
    removeCharacterForGood(id)
    return
  }
  if (!state.characters.has(id)) return
  const batch = makeCharacterDeleteBatch(id)
  if (!removeCharacterPresence(batch)) return
  pushUndoBatch('object', batch)
}

export function copyCharacterById(id) {
  const source = state.characters.get(id)
  const record = captureCharacterRecord(useStore.getState(), id)
  if (!source || !record) return false
  const model = cloneCharacterModel(source)
  const fields = structuredClone(record.fields)
  fields.meshOverrides = remapMeshOverrides(fields.meshOverrides, source, model)
  const importedClips = getImportedClipsData(id)
  clearCopiedObject()
  clearCopiedCharacterData()
  characterClipboard = {
    model,
    fields,
    importedClips,
  }
  return true
}

export function pasteCopiedCharacter() {
  if (!characterClipboard || !state.scene) return null
  const previousState = captureCharacterUndoContext(useStore.getState())
  const model = cloneCharacterModel(characterClipboard.model)
  const id = `char_${++characterIdCounter}`
  model.info = { ...model.info, name: `${model.info.name} Copy` }
  model.root.name = model.info.name

  state.scene.add(model.root)
  state.characters.set(id, model)
  setCharacterObject(id, model.root, model.info.name)
  recordOriginalMaterials(model)
  useStore.getState().addCharacter(id, model.info)
  useStore.setState((store) => ({
    sceneObjects: store.sceneObjects.map((entry) =>
      entry.id === id ? { ...entry, visible: model.root.visible } : entry,
    ),
  }))
  setActiveCharacter(id, model, { isNewLoad: true })
  setLimbsFollowBody(id, !!characterClipboard.fields.limbsFollowBody)
  const restoredClips = restoreImportedClips(id, characterClipboard.importedClips)

  const fields = structuredClone(characterClipboard.fields)
  fields.importedClipNames = restoredClips.map((clip) => clip.name)
  fields.meshOverrides = remapMeshOverrides(fields.meshOverrides, characterClipboard.model, model)
  useStore.setState({
    ...fields,
    modelInfo: model.info,
    selectedBoneName: null,
    selectedBoneNames: [],
    selectedMeshUuid: null,
    selectedMeshUuids: [],
    poseClipboard: null,
    playback: 'stopped',
    currentTime: 0,
  })
  setDangleConfig(id, model, fields.dangleEnabled, fields.dangleChains)
  setIkConfig(id, model, fields.ikEnabled, fields.ikPins)
  setFlattenerConfig(id, model, fields.flattenerEnabled, fields.flatteners)
  applyModelMaterials()
  recordCharacterAdded(id, previousState)
  requestRender()
  return { id, name: model.info.name, isCharacter: true }
}

function remapMeshOverrides(overrides, source, target) {
  const result = {}
  for (let i = 0; i < (source.meshes || []).length; i++) {
    const sourceMesh = source.meshes[i]
    const targetMesh = target.meshes[i]
    const override = overrides?.[sourceMesh.uuid]
    if (targetMesh && override) result[targetMesh.uuid] = override
  }
  return result
}

export function hasCopiedCharacterData() {
  return !!characterClipboard
}

export function clearCopiedCharacterData() {
  if (!characterClipboard) return
  disposeObject(characterClipboard.model.root)
  characterClipboard = null
}

// The bone list changed (bones were added to, or taken off, a mesh part): bring the pose system and the
// panels' bone list up to date.
function refreshRigBones(model) {
  model.info = { ...model.info, boneCount: model.bones.length, bones: classifyBones(model.bones) }
  let owner = null
  for (const [cid, m] of state.characters) if (m === model) owner = cid
  if (owner) {
    const store = useStore.getState()
    const data = store.activeCharacterId === owner ? store : store.characters[owner]
    if (data) setDangleConfig(owner, model, data.dangleEnabled !== false, data.dangleChains)
  }
  if (state.currentModel === model) {
    setPoseModel(model)
    useStore.setState({ modelInfo: model.info })
  } else if (owner) {
    useStore.setState((s) => (s.characters[owner] ? { characters: { ...s.characters, [owner]: { ...s.characters[owner], modelInfo: model.info } } } : {}))
  }
}

function cloneCharacterModel(source) {
  const root = cloneSkeleton(source.root)
  const sourceNodes = []
  const clonedNodes = []
  source.root.traverse((node) => sourceNodes.push(node))
  root.traverse((node) => clonedNodes.push(node))
  const nodeMap = new Map(sourceNodes.map((node, index) => [node, clonedNodes[index]]))
  // SkeletonUtils.clone gives every skinned mesh its OWN Skeleton, and three's Skeleton.clone() even hands
  // that copy the SAME boneInverses array as the source. Both break added bones: the rig code expects every
  // mesh of a character to share one skeleton (as a loaded model does), so bones added to / removed from the
  // copy would reach only some meshes (stretched, exploding meshes) and, through the shared array, the
  // original too. Rebuild one independent skeleton per source skeleton and bind every mesh that used it.
  const rebuiltSkeletons = new Map()
  sourceNodes.forEach((node, index) => {
    const copy = clonedNodes[index]
    if (!node.isSkinnedMesh || !copy || !copy.isSkinnedMesh || !node.skeleton) return
    let skeleton = rebuiltSkeletons.get(node.skeleton)
    if (!skeleton) {
      const bones = node.skeleton.bones.map((bone) => nodeMap.get(bone))
      if (bones.some((bone) => !bone)) return
      skeleton = new THREE.Skeleton(bones, node.skeleton.boneInverses.map((matrix) => matrix.clone()))
      rebuiltSkeletons.set(node.skeleton, skeleton)
    }
    copy.bind(skeleton, node.bindMatrix.clone())
  })
  // What merely rides on the character (a light's or camera's mount, a prop attached to a bone)
  // is not part of it: the clone would carry unregistered phantom copies of them.
  sourceNodes.forEach((node, index) => {
    if (node !== source.root && ((node.userData && node.userData.isAttachMount) || isObjectRoot(node))) {
      clonedNodes[index].removeFromParent()
    }
  })
  const overlays = []
  root.traverse((node) => {
    if (node.isSkinnedMesh && node.name.startsWith('(part overlay: ')) overlays.push(node)
  })
  for (const overlay of overlays) overlay.parent?.remove(overlay)
  const textureCopies = new Map()

  const cloneMaterial = (material) => {
    if (!material) return material
    const copy = material.clone()
    for (const key of Object.keys(copy)) {
      const texture = copy[key]
      if (!texture?.isTexture) continue
      if (!textureCopies.has(texture)) textureCopies.set(texture, texture.clone())
      copy[key] = textureCopies.get(texture)
    }
    return copy
  }
  const cloneMaterialValue = (material) =>
    Array.isArray(material) ? material.map(cloneMaterial) : cloneMaterial(material)

  const meshes = (source.meshes || []).map((mesh) => {
    const cloned = nodeMap.get(mesh)
    if (mesh.geometry) cloned.geometry = mesh.geometry.clone()
    const original = source.materials?.originals?.get(mesh) || mesh.material
    cloned.material = cloneMaterialValue(original)
    return cloned
  })
  const bones = (source.bones || []).map((bone) => nodeMap.get(bone))
  const skinnedMeshes = (source.skinnedMeshes || []).map((mesh) => nodeMap.get(mesh))
  const infoMeshes = meshes.map((mesh, index) => ({
    ...(source.info?.meshes?.[index] || {}),
    uuid: mesh.uuid,
  }))
  const info = { ...source.info, meshes: infoMeshes }
  const poseRestQuats = source.__poseRestQuats
    ? new Map([...source.__poseRestQuats]
      .map(([bone, quaternion]) => [nodeMap.get(bone), quaternion.clone()])
      .filter(([bone]) => bone))
    : undefined
  const remapBoneMap = (map) => new Map([...map]
    .map(([bone, value]) => [nodeMap.get(bone), value.clone()])
    .filter(([bone]) => bone))
  const animRest = source.__animRest
    ? { quats: remapBoneMap(source.__animRest.quats), pos: remapBoneMap(source.__animRest.pos) }
    : undefined
  const skeletonMap = new Map((source.skinnedMeshes || [])
    .map((mesh) => [mesh.skeleton, nodeMap.get(mesh)?.skeleton])
    .filter(([, skeleton]) => skeleton))
  const cloneRigEntry = (entry) => {
    const { result, ...saved } = entry
    if (!result) return saved

    const meshResults = (result.meshes || [result]).map((meshResult) => {
      const mesh = nodeMap.get(meshResult.mesh)
      if (!mesh) return null
      return {
        ...meshResult,
        mesh,
        verts: meshResult.verts.slice(),
        oldIdx: meshResult.oldIdx.slice(),
        oldW: meshResult.oldW.slice(),
        newIdx: meshResult.newIdx.slice(),
        newW: meshResult.newW.slice(),
      }
    })
    const created = result.created.map((bone) => nodeMap.get(bone))
    const skeletons = (result.skeletons || []).map((skeleton) => skeletonMap.get(skeleton))
    if (meshResults.some((item) => !item) || created.some((bone) => !bone) || skeletons.some((skeleton) => !skeleton)) {
      return saved
    }

    return {
      ...saved,
      result: {
        ...result,
        meshes: meshResults,
        created,
        parents: new Map([...result.parents].map(([bone, parent]) => [nodeMap.get(bone), nodeMap.get(parent)])),
        skeletons,
        newInverses: result.newInverses.map((matrix) => matrix.clone()),
      },
    }
  }
  return {
    ...source,
    root,
    meshes,
    bones,
    skinnedMeshes,
    skeleton: skinnedMeshes.find((mesh) => mesh.skeleton)?.skeleton || null,
    materials: null,
    info,
    __poseRestQuats: poseRestQuats,
    __poseRestPositions: source.__poseRestPositions ? remapBoneMap(source.__poseRestPositions) : undefined,
    __animRest: animRest,
    __rigAdds: (source.__rigAdds || []).map(cloneRigEntry),
    __faceRig: cloneFaceRig(source.__faceRig),
  }

  // The Face Rigger's record. Shape keys are found by mesh index (the same in the copy); face bones point at real
  // bones, skeletons and meshes, so those are swapped for the copy's own. Unmappable: kept as a recipe only.
  function cloneFaceRig(rig) {
    if (!rig) return undefined
    const out = { ...rig, spec: JSON.parse(JSON.stringify(rig.spec)), added: (rig.added || []).map((a) => ({ ...a, names: [...a.names] })) }
    if (rig.mouth) {
      // the generated mouth's meshes are the copy's own (cloned with the root); its marks are not, so they are copied
      const meshes = rig.mouth.meshes.map((m) => {
        const c = nodeMap.get(m)
        if (c) {
          c.__faceRiggerMouth = m.__faceRiggerMouth
          c.__faceRiggerJaw = m.__faceRiggerJaw
        }
        return c
      })
      const cut = rig.mouth.cut ? { ...rig.mouth.cut, mesh: nodeMap.get(rig.mouth.cut.mesh), original: rig.mouth.cut.original.clone() } : null
      const trims = (rig.mouth.trims || []).map((t) => ({ mesh: nodeMap.get(t.mesh), original: t.original.clone() }))
      out.mouth = meshes.every(Boolean) && (!cut || cut.mesh) && trims.every((t) => t.mesh)
        ? { ...rig.mouth, meshes, hidden: rig.mouth.hidden.map(([m, v]) => [nodeMap.get(m), v]).filter(([m]) => m), cut, trims }
        : null
    }
    if (!rig.bones) return out
    const r = rig.bones
    const created = r.created.map((bone) => nodeMap.get(bone))
    const skeletons = r.skeletons.map(({ skeleton, start }) => ({ skeleton: skeletonMap.get(skeleton), start }))
    const skin = r.skin.map((item) => ({ ...item, mesh: nodeMap.get(item.mesh), verts: item.verts.slice(), oldIdx: item.oldIdx.slice(), oldW: item.oldW.slice() }))
    if (created.some((b) => !b) || skeletons.some((s) => !s.skeleton) || skin.some((s) => !s.mesh)) {
      delete out.bones
      return out
    }
    out.bones = { ...r, names: [...r.names], created, skeletons, skin }
    return out
  }
}

function captureCharacterUndoContext(store) {
  return {
    activeCharacterId: state.activeCharacterId,
    mode: store.mode,
    selectedObjectId: store.selectedObjectId,
    selectedObjectIds: [...(store.selectedObjectIds || [])],
    selectedCameraId: store.selectedCameraId,
    selectedLightId: store.selectedLightId,
  }
}

function recordCharacterAdded(id, previousState) {
  pushUndoBatch('object', makeCharacterAddBatch(id, previousState))
}

function makeCharacterAddBatch(id, previousState) {
  const batch = {
    entries: [],
    kind: 'add-character',
    id,
    rec: null,
    prevMode: null,
    run(direction) {
      if (direction === 'undo') {
        if (!removeCharacterPresence(batch)) return
        if (previousState?.activeCharacterId && state.characters.has(previousState.activeCharacterId)) {
          setActiveCharacter(previousState.activeCharacterId)
        }
        if (previousState) {
          useStore.setState({
            mode: previousState.mode,
            selectedObjectId: previousState.selectedObjectId,
            selectedObjectIds: previousState.selectedObjectIds,
            selectedCameraId: previousState.selectedCameraId,
            selectedLightId: previousState.selectedLightId,
          })
        }
      } else {
        restoreCharacterPresence(batch)
      }
    },
    discard() {
      discardDetachedCharacter(batch)
    },
  }
  return batch
}

// Permanent removal (no undo step): frees everything immediately.
function removeCharacterForGood(id) {
  disposeCharacter(id)
  useStore.getState().removeCharacter(id)
  afterCharacterRemoved(id)
}

// Shared tail of every removal: pick a new active character if the removed one
// was active, and fall back to Object mode when only props remain.
function afterCharacterRemoved(id) {
  const remaining = [...state.characters.keys()]
  if (state.activeCharacterId === id) {
    state.activeCharacterId = null
    state.currentModel = null
    if (remaining.length) setActiveCharacter(remaining[0])
  }
  const store = useStore.getState()
  if (remaining.length === 0 && store.sceneObjects.some((object) => !object.isCharacter)) store.setMode('object')
  requestRender()
}

// --- Undoable character delete ------------------------------------------------
// Deleting detaches the character from the scene and every engine (animation,
// cloth, dangle, posing, mesh-edit) but keeps its model, mixer (with any
// imported mocap clips), materials and per-character state alive, so Undo can
// put it back exactly as it was — pose, mesh edits, keyframes and all. The
// resources are only freed (discard) once the delete can no longer be undone.
// Not restored: cloth simulation (re-enable it on the garment) and props that
// were glued to its bones (they stay in the scene as free props).
function detachCharacterSoft(id) {
  const model = state.characters.get(id)
  if (!model) return null
  const store = useStore.getState()
  const record = {
    id,
    model,
    storeRecord: captureCharacterRecord(store, id),
    animEntry: null,
  }
  if (state.activeCharacterId === id) {
    clearPoseModel()
    clearMeshEditModel()
  }
  record.animEntry = detachAnimationEntry(id)
  if (!isAnyPlaying()) setContinuousRender(false)
  clearClothForMeshes(model.meshes, { restoreVisible: true })
  clearSoftClothForMeshes(model.meshes)
  clearDangle(id)
  releaseFollowersOf(model.root)
  const detachedIds = detachObjectsForCharacter(id)
  for (const objId of detachedIds) useStore.getState().setObjectAttachment(objId, null)
  clearCharacterObject(id)
  state.scene.remove(model.root)
  state.characters.delete(id)
  if (state.currentModel === model) state.currentModel = null
  return record
}

function removeCharacterPresence(batch) {
  const rec = detachCharacterSoft(batch.id)
  if (!rec) return false
  batch.rec = rec
  batch.prevMode = useStore.getState().mode
  runWithoutHistoryCapture(() => {
    useStore.getState().removeCharacter(batch.id)
  })
  afterCharacterRemoved(batch.id)
  return true
}

function restoreCharacterPresence(batch) {
  const rec = batch.rec
  if (!rec || !rec.storeRecord) return false
  const { id, model } = rec
  state.scene.add(model.root)
  state.characters.set(id, model)
  setCharacterObject(id, model.root, model.info.name)
  reattachAnimationEntry(id, rec.animEntry)
  runWithoutHistoryCapture(() => {
    useStore.getState().restoreCharacter(rec.storeRecord)
  })
  setActiveCharacter(id, model) // re-point posing / mesh-edit / animation at it
  const fields = rec.storeRecord.fields
  setDangleConfig(id, model, fields.dangleEnabled, fields.dangleChains)
  setIkConfig(id, model, fields.ikEnabled, fields.ikPins)
  setFlattenerConfig(id, model, fields.flattenerEnabled, fields.flatteners)
  applyModelMaterials() // re-apply the current Look settings
  // Deleting the last character forced Object mode; put the old mode back.
  if (batch.prevMode && useStore.getState().mode !== batch.prevMode) useStore.getState().setMode(batch.prevMode)
  batch.rec = null
  requestRender()
  return true
}

function makeCharacterDeleteBatch(id) {
  const batch = {
    entries: [], // presence steps carry no transform snapshots
    kind: 'delete-character',
    id,
    rec: null, // set while the character is detached (deleted)
    prevMode: null,
    run(direction) {
      if (direction === 'undo') restoreCharacterPresence(batch)
      else removeCharacterPresence(batch)
    },
    // Dropped from history while detached -> nothing can bring it back; free it.
    discard() {
      discardDetachedCharacter(batch)
    },
  }
  return batch
}

function discardDetachedCharacter(batch) {
  const rec = batch.rec
  if (!rec) return
  batch.rec = null
  disposeDetachedAnimationEntry(rec.animEntry)
  restoreOriginalMaterials(rec.model)
  disposeGeneratedMaterials(rec.model)
  disposeObject(rec.model.root)
}

// Free one character's Three.js graph without touching any other loaded
// character. Internal helper for both replace-in-place loads and removeCharacter.
function disposeCharacter(id) {
  const model = state.characters.get(id)
  if (!model) return
  if (state.activeCharacterId === id) {
    clearPoseModel()
    clearMeshEditModel()
  }
  clearAnimationModel(id) // only THIS character's mixer/action
  if (!isAnyPlaying()) setContinuousRender(false)
  clearClothForMeshes(model.meshes) // only THIS character's cloth, others keep simulating
  clearSoftClothForMeshes(model.meshes)
  clearDangle(id) // only THIS character's dangle chains
  clearIk(id) // and its IK markers
  clearFlattener(id) // and its flattener
  releaseFollowersOf(model.root) // lights/cameras mounted on it go back to the scene
  // Props riding this character's bones -> back into the scene, not disposed
  // along with the skeleton (disposeObject below would otherwise free their
  // geometry too, since a bone's children are part of its subtree).
  const detachedIds = detachObjectsForCharacter(id)
  for (const objId of detachedIds) useStore.getState().setObjectAttachment(objId, null)
  clearCharacterObject(id)
  restoreOriginalMaterials(model)
  disposeGeneratedMaterials(model)
  state.scene.remove(model.root)
  disposeObject(model.root)
  state.characters.delete(id)
  if (state.currentModel === model) state.currentModel = null
}



// ---------------------------------------------------------------------------
// Scene objects (props / backgrounds) — independent of the character model
// ---------------------------------------------------------------------------

// Load a file and add it as a movable scene object (does NOT replace the
// character). Selects it so the gizmo is ready. Errors propagate to the caller.
export async function addObjectFile(file, { animationKey, recordHistory = true } = {}) {
  const shouldFrameInitialObject = state.characters.size === 0 && useStore.getState().sceneObjects.length === 0
  const quality = useStore.getState()
  const parsed = await loadModel(file, { textureMax: effectiveTextureMax(quality.qualityPreset, quality.importTextureLimit), meshMax: getQualityPreset(quality.qualityPreset).meshBudget })
  const meta = addObject(parsed, parsed.info.name, parsed.info.format, parsed.persistFile || file, animationKey)
  registerObjectMeshes(meta.id, parsed.meshes) // makes its parts pickable/editable in Mesh mode
  useStore.getState().addSceneObject(meta) // sets selectedObjectId = meta.id
  if (state.characters.size === 0) useStore.getState().setMode('object')
  hideUnwornOutfits(parsed)
  applyModelMaterials() // pick up the current Look settings immediately
  if (recordHistory) recordObjectAdded(meta.id)
  if (shouldFrameInitialObject) setCameraToObject(meta.id)
  requestRender()
  return meta
}

// Import a model file (.fbx/.glb/.gltf/.obj/.dae/.stl/.ply, or a .zip bundle) without the caller having to say
// whether it's a character or a prop: parse it once just to check for a
// skeleton, dispose that throwaway parse immediately (nothing from it is
// added to the scene — this is purely a probe, so it must not leak), then
// hand the file to whichever *real*, already-tested path fits — loadModelFile
// (as a brand-new character, never replacing the active one) if it's rigged,
// addObjectFile (a static prop) if it isn't. Used by the title bar's unified
// "Import Model…", so a person never has to know or care which panel a given
// file "belongs" to.
// Import a BVH file straight onto the active character, using the
// retarget's own best-guess bone mapping — no manual mapping-review step
// (for that, use the Animate panel's own Import BVH, which shows the
// mapping editor before applying). This does exactly the same store
// bookkeeping AnimationPanel's onRetarget does right after
// applyBVHRetarget (registering the clip name, selecting it, resetting
// playback to paused at t=0) — that bookkeeping is NOT part of
// applyBVHRetarget itself (animation.js deliberately has no store
// dependency), so a caller that skips it produces a clip that's retargeted
// in memory but invisible to the Animate panel's clip list and, because
// getProjectData saves importedClipNames from the store rather than the
// mixer's own list, silently missing from "importedClipNames" on save
// even though the underlying keyframe data (importedClips) is still there.
// This one shared function is what both the title bar and any future
// "quick BVH import" entry point should call, so that bookkeeping can't be
// forgotten again — see Titlebar.bvhimport.test.js.
export async function importBVHAuto(file, options) {
  const { slots: editedSlots, ...retargetOptions } = options || {}
  const guess = await beginBVHImport(file)
  // `slots` is a hand-edited mapping from a retarget editor; without it the automatic guess is used.
  const { name, matched, total } = await applyBVHRetarget(editedSlots || guess.slots, retargetOptions)
  const s = useStore.getState()
  s.addImportedClipName(name)
  s.setPlaybackSource('clip')
  s.setActiveClipName(name)
  const duration = selectClip(name, { loop: s.loop, speed: s.speed, inPlace: s.removeClipMovement }, s.animData)
  s.setDuration(duration)
  s.setCurrentTime(0)
  s.setPlayback('paused')
  return { name, matched, total }
}

// A bare USD file is a static scene (this importer reads no skeletons), so it is a prop: no probe load. The probe
// would read a big scene (seconds, hundreds of MB) twice just to learn that.
const isBareUsdFile = (file) => /\.(usdz|usd|usda|usdc)$/i.test(file?.name || '')

export async function importModelAuto(file) {
  useStore.getState().setLoading(true)
  try {
    if (isBareUsdFile(file)) {
      const meta = await addObjectFile(file)
      return { kind: 'object', name: meta.name }
    }
    const probe = await loadModel(file, { autoDecimate: false })
    const isRigged = !!(probe.info?.bones?.length)
    // Computed from the probe, shown once the real import has succeeded.
    const noticeName = probe.info?.name || file.name
    const notice = [describeMissingFiles(noticeName, probe.info?.bundle), describeBlendConversion(noticeName, probe.info?.bundle)].filter(Boolean).join(' ') || null
    disposeObject(probe.root)
    if (isRigged) {
      const parsed = await loadModelFile(file, { addNew: true })
      useStore.getState().setLoadNotice(notice)
      return { kind: 'character', name: parsed.info.name }
    }
    const meta = await addObjectFile(file)
    useStore.getState().setLoadNotice(notice)
    return { kind: 'object', name: meta.name }
  } catch (error) {
    if (useStore.getState().loading) useStore.getState().setLoadError(error.message || String(error))
    throw error
  } finally {
    if (useStore.getState().loading) useStore.getState().setLoading(false)
  }
}

// Load an image file and add it as a movable reference plane. Like addObjectFile
// it does NOT replace the character and selects the new plane so the gizmo is
// ready. Errors propagate to the caller.
export async function addImageFile(file, { animationKey } = {}) {
  const shouldFrameInitialObject = state.characters.size === 0 && useStore.getState().sceneObjects.length === 0
  const { texture, aspect } = await loadImageTexture(file)
  const name = file.name.replace(/\.[^.]+$/, '')
  const meta = addImage(texture, name, aspect, file, animationKey)
  useStore.getState().addSceneObject({ ...meta, kind: 'image' })
  recordObjectAdded(meta.id)
  if (shouldFrameInitialObject) setCameraToObject(meta.id)
  requestRender()
  return meta
}

// Add a particle effect by preset ('smoke', 'sparks', 'rain'...) or from saved settings, and select it.
export function addParticleEffect(settings, { name, animationKey, recordHistory = true } = {}) {
  const clean = normalizeParticles(typeof settings === 'string' ? { preset: settings } : settings)
  const preset = particlePreset(clean.preset)
  const meta = addParticles(clean, name || preset.label, animationKey)
  getObjectRootById(meta.id).position.y = preset.height
  useStore.getState().addSceneObject(meta)
  if (recordHistory) recordObjectAdded(meta.id)
  requestRender()
  return meta
}

// Every loaded character, as { id, model }.
export function getCharacterModels() {
  return [...state.characters].map(([id, model]) => ({ id, model }))
}

// Which moment the viewport is showing, in seconds (the playhead that moved last).
export function getSceneMoment() {
  return particleClock(useStore.getState(), { globalRunning: globalClock }).time
}

// Make an object the pieces of an explosion (see debris.js), on the live object and in the list.
export function setObjectDebrisById(id, raw) {
  const debris = setObjectDebris(id, raw)
  if (debris) useStore.setState((s) => ({ sceneObjects: s.sceneObjects.map((item) => (item.id === id ? { ...item, debris } : item)) }))
  return debris
}

// Log several objects that were added together as one undo step. `instead`: the item they take the place of, which
// goes in the same step (an object is deleted; a character is only hidden, so its rig and clips are kept).
export function recordObjectsAdded(ids, { instead = null } = {}) {
  const batches = ids.map((id) => pushPresenceBatch('add', id))
  const gone = instead && !instead.isCharacter ? pushPresenceBatch('delete', instead.id) : null
  const swap = (away) => {
    if (instead?.isCharacter) setObjectVisibleById(instead.id, !away, false)
    else if (gone) away ? removePresence(gone) : restorePresence(gone)
  }
  swap(true)
  pushUndoBatch('object', {
    entries: [],
    kind: 'add',
    run(direction) {
      if (direction === 'undo') {
        for (const b of [...batches].reverse()) removePresence(b)
        swap(false)
      } else {
        for (const b of batches) restorePresence(b)
        swap(true)
      }
      requestRender()
    },
    discard() {
      batches.forEach((b) => b.discard())
      gone?.discard()
    },
  })
}

// Take several objects out of the scene as one undo step.
export function removeObjectsTogether(ids) {
  const batches = ids.map((id) => pushPresenceBatch('delete', id)).filter((b) => removePresence(b))
  if (!batches.length) return
  pushUndoBatch('object', {
    entries: [],
    kind: 'delete',
    run(direction) {
      if (direction === 'undo') for (const b of [...batches].reverse()) restorePresence(b)
      else for (const b of batches) removePresence(b)
      requestRender()
    },
    discard() { batches.forEach((b) => b.discard()) },
  })
  requestRender()
}

// What a part really looks like, for writing it into a file: its materials with every edit, and its geometry when
// painted regions have to be split off. { material, geometry? }
export function getPartExportLook(mesh) {
  let owner = getObjectMaterialModelForMesh(mesh)
  let overrides = useStore.getState().meshOverrides
  if (!owner) {
    for (const [id, c] of state.characters) {
      if (!c.meshes.includes(mesh)) continue
      owner = c
      if (id !== state.activeCharacterId) overrides = useStore.getState().characters[id]?.meshOverrides || {}
    }
  }
  const ov = overrides[mesh.uuid]
  const material = (owner && materialsForExport(owner, mesh, ov)) || mesh.material
  if (!ov?.regions || mesh.isSkinnedMesh) return { material }
  return bakeRegionsForExport(mesh, ov.regions, material) || { material }
}

// Change an effect's settings. A slider drag arrives as many small changes: they become one undo step.
let particleStep = null
export function setParticleSettings(id, patch) {
  const before = useStore.getState().sceneObjects.find((item) => item.id === id)?.particles
  if (!before) return
  const apply = (settings) => {
    const particles = setObjectParticles(id, settings)
    if (!particles) return
    useStore.setState((s) => ({ sceneObjects: s.sceneObjects.map((item) => (item.id === id ? { ...item, particles } : item)) }))
  }
  // Another preset starts from that preset's own values, keeping when it happens.
  const next = normalizeParticles(patch.preset && patch.preset !== before.preset
    ? { start: before.start, duration: before.duration, seed: before.seed, follow: before.follow, ...patch }
    : { ...before, ...patch })
  apply(next)
  const what = `${id}:${Object.keys(patch).join()}`
  const now = Date.now()
  if (particleStep && particleStep.what === what && now - particleStep.at < 700) {
    particleStep.after = next
    particleStep.at = now
    return
  }
  const step = { what, at: now, before, after: next }
  particleStep = step
  pushSceneHistory(
    () => { particleStep = null; apply(step.before) },
    () => { particleStep = null; apply(step.after) },
  )
}

// Decode an image File into a THREE.Texture (+ its width/height aspect ratio).
function loadImageTexture(file) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file)
    new THREE.TextureLoader().load(
      url,
      (texture) => {
        URL.revokeObjectURL(url)
        texture.colorSpace = THREE.SRGBColorSpace // treat the image as sRGB
        const img = texture.image
        const aspect = img && img.height ? img.width / img.height : 1
        resolve({ texture, aspect })
      },
      undefined,
      () => {
        URL.revokeObjectURL(url)
        reject(new Error('Could not read that image file.'))
      },
    )
  })
}

// --- Undoable add / delete of props & images ---------------------------------
// One "presence" step per add or delete, living in the object undo history.
// Delete = soft-detach (resources kept alive for Undo); the batch frees them in
// discard() once it can no longer be undone/redone back into the scene.
function removePresence(batch) {
  const store = useStore.getState()
  const index = store.sceneObjects.findIndex((o) => o.id === batch.id)
  const meta = index >= 0 ? store.sceneObjects[index] : null
  const rec = detachObjectSoft(batch.id)
  if (!rec) return false
  batch.rec = rec
  batch.meta = meta
  batch.index = index
  batch.track = store.objectAnimData?.[rec.entry.animationKey] || null
  // The keyframe recorder must not log the track removal as its own step.
  runWithoutHistoryCapture(() => {
    unregisterObjectMeshes(batch.id) // drop its parts from Mesh mode
    useStore.getState().removeSceneObject(batch.id)
    useStore.getState().removeObjectAnimationTrack(rec.entry.animationKey)
  })
  requestRender()
  return true
}

function restorePresence(batch) {
  const rec = batch.rec
  if (!rec) return false
  reattachObjectSoft(rec)
  const { entry } = rec
  runWithoutHistoryCapture(() => {
    const store = useStore.getState()
    if (batch.meta) {
      const sceneObjects = [...store.sceneObjects]
      sceneObjects.splice(Math.min(Math.max(batch.index, 0), sceneObjects.length), 0, batch.meta)
      useStore.setState({
        sceneObjects,
        selectedObjectId: entry.id,
        selectedObjectIds: [entry.id],
        selectedBoneName: null,
        selectedBoneNames: [],
        selectedCameraId: null,
        selectedLightId: null,
      })
    }
    if (rec.wasAttached) useStore.getState().setObjectAttachment(entry.id, null)
    if (batch.track) {
      useStore.setState((s) => ({ objectAnimData: { ...s.objectAnimData, [entry.animationKey]: batch.track } }))
    }
  })
  if (entry.meshes?.length) registerObjectMeshes(entry.id, entry.meshes)
  batch.rec = null
  requestRender()
  return true
}

function pushPresenceBatch(kind, id, companions = null) {
  const batch = {
    companions, // lights / cameras / child props that travel with this object (see pasteCopiedObject)
    entries: [], // presence steps carry no transform snapshots
    kind, // 'add' | 'delete'
    id,
    rec: null, // set while the object is detached (removed)
    meta: null,
    index: -1,
    track: null,
    // Undo of a delete / redo of an add puts the object back; the other two take it out.
    run(direction) {
      const putBack = (kind === 'delete') === (direction === 'undo')
      if (putBack) {
        restorePresence(batch)
        if (batch.companions) batch.companions.reinstate()
      } else {
        if (batch.companions) batch.companions.withdraw()
        removePresence(batch)
      }
    },
    // Dropped from history while detached -> nothing can bring it back; free it.
    discard() {
      if (batch.rec) {
        disposeObjectEntry(batch.rec.entry)
        batch.rec = null
      }
      if (batch.companions) batch.companions.discard()
    },
  }
  return batch
}

// Log that a prop/image was just added (undo removes it, redo brings it back).
function recordObjectAdded(id, companions = null) {
  pushUndoBatch('object', pushPresenceBatch('add', id, companions))
}

export function removeObjectById(id, recordHistory = true) {
  const target = useStore.getState().sceneObjects.find((o) => o.id === id)
  if (target?.isCharacter) {
    removeCharacter(id, recordHistory) // characters live in their own registry
    return
  }
  if (!recordHistory) {
    // Permanent removal (scene teardown): free everything now, no undo step.
    unregisterObjectMeshes(id) // drop its parts from Mesh mode before the geometry is disposed
    removeObject(id)
    useStore.getState().removeSceneObject(id)
    requestRender()
    return
  }
  const meta = target
  if (!meta) return
  const batch = pushPresenceBatch('delete', id)
  if (!removePresence(batch)) return
  pushUndoBatch('object', batch)
}

// Show/hide a prop, image, or the character (updates the scene + the store).
export function setObjectVisibleById(id, visible, recordHistory = true) {
  setObjectVisible(id, visible, recordHistory)
  useStore.getState().setObjectVisible(id, visible)
}

export function setMeshVisibleByUuid(uuid, visible) {
  setMeshVisibleInScene(uuid, visible)
  useStore.getState().setMeshVisible(uuid, visible)
}

// Show/hide several parts at once (a multi-selection's eye icon / H key) as a
// single undo step.
export function setMeshesVisibleByUuids(uuids, visible) {
  setMeshesVisibleInScene(uuids, visible)
  const st = useStore.getState()
  for (const uuid of uuids) st.setMeshVisible(uuid, visible)
}

// Lights and cameras that ride on the copied objects, remembered at copy time (object id ->
// { lights, cameras }, placed relative to that object, each light/camera carrying a snapshot of
// its keyframes) so the paste can rebuild them as real, listed, animated items on the copies.
let attachedClipboard = new Map()

const cloneKeys = (keys) => (keys && keys.length ? JSON.parse(JSON.stringify(keys)) : [])

export function copyObjectById(id) {
  const copied = copyObject(id)
  attachedClipboard = new Map()
  if (copied) {
    clearCopiedCharacterData()
    const animData = useStore.getState().animData
    for (const objectId of [id, ...getObjectDescendantIds(id)]) {
      attachedClipboard.set(objectId, {
        lights: getAttachedLightsData(objectId).map((d) => ({ ...d, keys: cloneKeys(animData.lights?.[d.sourceName]) })),
        cameras: getAttachedCamerasData(objectId).map((d) => ({ ...d, keys: cloneKeys(animData.cameras?.[d.sourceName]) })),
      })
    }
  }
  return copied
}

// Paste the copied object — and the props, lights and cameras attached to it — exactly where the
// original is. The lights and cameras are made properly (listed, saved with the project, with
// the same keyframes), and undoing the paste takes all of it away in one step.
export function pasteCopiedObject() {
  const result = pasteObject()
  if (!result) return null
  const { created, ...meta } = result
  const store = useStore.getState()
  for (const item of created) {
    store.addSceneObject(item.meta)
    registerObjectMeshes(item.meta.id, getObjectMeshesById(item.meta.id))
  }

  const lightIds = []
  const cameraIds = []
  runWithoutHistoryCapture(() => {
    for (const item of created) {
      const attached = attachedClipboard.get(item.sourceId)
      if (!attached) continue
      for (const data of attached.lights) {
        const made = addLightOnObject(data, item.root, item.meta.id)
        useStore.getState().addSceneLight(made)
        if (data.keys.length) useStore.getState().setLightKeyframes(made.name, cloneKeys(data.keys))
        lightIds.push(made.id)
      }
      for (const data of attached.cameras) {
        const made = addCameraOnObject(data, item.root, item.meta.id)
        useStore.getState().addSceneCamera(made)
        if (data.keys.length) useStore.getState().setCameraKeyframes(made.name, cloneKeys(data.keys))
        cameraIds.push(made.id)
      }
    }
  })
  // adding lights/cameras selects them; the pasted object is what should be selected
  useStore.setState({
    selectedObjectId: meta.id,
    selectedObjectIds: [meta.id],
    selectedLightId: null,
    selectedCameraId: null,
  })

  recordObjectAdded(meta.id, makePasteCompanions(created, lightIds, cameraIds))
  return meta
}

// Everything a pasted object brought with it besides itself, so one undo / redo moves it all.
function makePasteCompanions(created, lightIds, cameraIds) {
  const kids = created.slice(1) // parent first; [0] is the batch's own object
  const hasAny = kids.length || lightIds.length || cameraIds.length
  if (!hasAny) return null
  const kidBatches = kids.map((k) => pushPresenceBatch('add', k.meta.id))
  const rootId = created[0].meta.id
  let lightRecs = []
  let cameraRecs = []
  return {
    withdraw() {
      lightRecs = lightIds.map((id) => withdrawLight(id)).filter(Boolean)
      cameraRecs = cameraIds.map((id) => withdrawCamera(id)).filter(Boolean)
      for (const batch of [...kidBatches].reverse()) removePresence(batch)
    },
    reinstate() {
      for (const batch of kidBatches) restorePresence(batch)
      kids.forEach((k) => attachObjectToObject(k.meta.id, k.meta.attachedToObjectId))
      for (const rec of lightRecs) reinstateLight(rec, rec.objectId != null ? getObjectRootById(rec.objectId) : null)
      for (const rec of cameraRecs) reinstateCamera(rec, rec.objectId != null ? getObjectRootById(rec.objectId) : null)
      lightRecs = []
      cameraRecs = []
      useStore.setState({ selectedObjectId: rootId, selectedObjectIds: [rootId], selectedLightId: null, selectedCameraId: null })
    },
    discard() {
      lightRecs.forEach(disposeWithdrawnLight)
      cameraRecs.forEach(disposeWithdrawnCamera)
      kidBatches.forEach((b) => b.discard())
    },
  }
}

export function hasCopiedObjectData() {
  return hasCopiedObject()
}

// Style/outline a prop (updates the scene + the store). 'auto' matches the
// character's current Look; an explicit mode pins the prop regardless.
// Each of these is one undo step (pass record = false when restoring a saved project or
// replaying an undo, so loading never fills the history).
function sceneObjectMeta(id) {
  return useStore.getState().sceneObjects.find((o) => o.id === id)
}

export function setObjectStyleById(id, style, record = true) {
  const before = sceneObjectMeta(id)?.style ?? 'auto'
  if (record && before !== style) {
    pushSceneHistory(
      () => setObjectStyleById(id, before, false),
      () => setObjectStyleById(id, style, false),
    )
  }
  setObjectStyle(id, style)
  useStore.getState().setObjectStyle(id, style)
}

export function setObjectOutlineById(id, outline, record = true) {
  const before = sceneObjectMeta(id)?.outline ?? null
  if (record && before !== outline) {
    pushSceneHistory(
      () => setObjectOutlineById(id, before, false),
      () => setObjectOutlineById(id, outline, false),
    )
  }
  setObjectOutline(id, outline)
  useStore.getState().setObjectOutline(id, outline)
}

// Toggle whether a prop casts shadows (updates the scene + the store).
export function setObjectCastShadowById(id, castShadow, record = true) {
  const before = sceneObjectMeta(id)?.castShadow !== false
  if (record && before !== (castShadow !== false)) {
    pushSceneHistory(
      () => setObjectCastShadowById(id, before, false),
      () => setObjectCastShadowById(id, castShadow, false),
    )
  }
  setObjectCastShadow(id, castShadow)
  useStore.getState().setObjectCastShadow(id, castShadow)
}

// Rename a prop, image or character (updates the scene + the store).
export function renameObjectById(id, name) {
  const applied = renameObject(id, name)
  if (applied) useStore.getState().renameSceneObject(id, applied)
  return applied
}

export function resetObjectById(id) {
  resetObject(id)
}

// ---------------------------------------------------------------------------
// Bone attachment (props parented to a character bone, e.g. a sword in a hand)
// ---------------------------------------------------------------------------

// Attach a prop to a bone by name on the currently active character (updates
// the scene + the store). Passing boneName=null/'' detaches it back into the
// scene at its current world position.
export function setObjectAttachmentById(id, boneName) {
  clearObjectAttachmentTrack(id)
  if (!boneName) {
    detachObject(id)
    useStore.getState().setObjectAttachment(id, null)
    requestRender()
    return
  }
  const bone = getBoneByName(boneName)
  if (!bone) return
  attachObjectToBone(id, bone, boneName, state.activeCharacterId)
  useStore.getState().setObjectAttachment(id, boneName)
  requestRender()
}

export function keyObjectAttachmentById(id, boneName, time) {
  const characterId = boneName ? state.activeCharacterId : null
  const characterName = boneName ? state.currentModel?.info.name : null
  return keyObjectAttachment(id, boneName, time, characterId, characterName, (name, idForBone, nameForBone) => {
    const model = [...state.characters.values()].find((candidate) => candidate.info.name === nameForBone) ||
      state.characters.get(idForBone) ||
      state.currentModel
    return model?.bones?.find((bone) => bone.name === name) || null
  })
}

export function clearObjectAttachmentTimeline(id) {
  clearObjectAttachmentTrack(id)
}

export function removeObjectAttachmentKeyById(id, time) {
  return removeObjectAttachmentKey(id, time)
}

// ---------------------------------------------------------------------------
// View-through-camera: render the viewport from a placed camera
// ---------------------------------------------------------------------------

// Switch the viewport to look through a placed camera (or null = free view).
// Orbit is locked while inside a camera (the camera is moved with its gizmo or
// keyframes, not by orbiting); every gizmo/picker is retargeted to the active
// camera so interaction still works in the camera view.
export function setViewCameraById(id) {
  const cam = id != null ? getCameraById(id) : null
  // A hard set always wins over a glide that's still in flight. Without this a
  // leftover glide (the previous shot's restore, or a camera cut) keeps running
  // and, when it finishes, writes its OLD destination back into the store —
  // yanking the view off the camera mid-recording.
  state.camTransition = null
  state.viewCamera = cam
  setActiveCameraBody(!!cam) // hide every camera body while looking through one
  if (cam && state.container) {
    cam.aspect = getViewAspect()
    cam.updateProjectionMatrix()
  }
  if (state.controls) {
    state.controls.locked = !!cam
    state.controls.enabled = !cam
  }
  const active = cam || state.camera
  setPosingViewCamera(active)
  setMeshEditViewCamera(active)
  setObjectsViewCamera(active)
  setCamerasViewCamera(active)
  setLightsViewCamera(active)
  requestRender()
}

// Glide the viewport from whatever it's currently looking through to camera
// `id` (or null = free view) over `duration` seconds, instead of hard-cutting.
// Drives a scratch camera each frame (see updateCamTransition) and swaps in
// the real target camera once the glide finishes.
const _wPos = new THREE.Vector3()
const _wQuat = new THREE.Quaternion()

// A placed camera (from getCameraById) is a child of its rig Group — the rig
// carries the actual position/rotation (including any "Key camera" motion),
// while the camera itself sits at local identity. Reading .position/
// .quaternion straight off it is always ~origin/identity, regardless of
// where it visually is — that's what was sending the glide to the floor.
// This always resolves the true WORLD transform, for a rig-parented camera
// or a parentless one (the free camera) alike.
function worldTransformOf(cam) {
  cam.getWorldPosition(_wPos)
  cam.getWorldQuaternion(_wQuat)
  return { pos: _wPos.clone(), quat: _wQuat.clone() }
}

export function transitionViewCameraTo(id, duration = 0.6) {
  const targetCam = id != null ? getCameraById(id) : state.camera
  if (!targetCam) return setViewCameraById(id)
  const fromCam = state.viewCamera || state.camera
  if (fromCam === targetCam) return // already there

  const from = worldTransformOf(fromCam)
  const to = worldTransformOf(targetCam)

  if (!state.transitionCamera) state.transitionCamera = state.camera.clone()
  const tc = state.transitionCamera
  tc.position.copy(from.pos)
  tc.quaternion.copy(from.quat)
  tc.fov = fromCam.fov
  tc.near = targetCam.near
  tc.far = targetCam.far
  tc.aspect = getViewAspect()
  tc.updateProjectionMatrix()

  state.viewCamera = tc
  setActiveCameraBody(true) // hide every camera body while gliding between shots
  if (state.controls) {
    state.controls.locked = true
    state.controls.enabled = false
  }
  const active = tc
  setPosingViewCamera(active)
  setMeshEditViewCamera(active)
  setObjectsViewCamera(active)
  setCamerasViewCamera(active)
  setLightsViewCamera(active)

  state.camTransition = {
    elapsed: 0,
    duration: Math.max(0.05, duration),
    fromPos: from.pos,
    fromQuat: from.quat,
    fromFov: fromCam.fov,
    toPos: to.pos,
    toQuat: to.quat,
    toFov: targetCam.fov,
    finalId: id,
  }
  requestRender()
}

const _tPos = new THREE.Vector3()
const _tQuat = new THREE.Quaternion()

// Advance an in-progress camera glide by `delta` seconds. Called every frame
// from the continuous render loop; a no-op when nothing is transitioning.
// Re-samples the target's WORLD transform every frame (not just at the
// start) — if the target is itself mid-keyframe-motion (a "Key camera" rig
// still animating, or another cut's rig that's driven by a track), gliding
// toward a moving target instead of a stale snapshot keeps this correct.
function updateCamTransition(delta) {
  const tr = state.camTransition
  if (!tr) return
  tr.elapsed += delta
  const f = Math.min(1, tr.elapsed / tr.duration)
  const eased = f < 0.5 ? 2 * f * f : 1 - Math.pow(-2 * f + 2, 2) / 2 // ease-in-out
  const targetCam = tr.finalId != null ? getCameraById(tr.finalId) : state.camera
  if (targetCam) {
    const to = worldTransformOf(targetCam)
    tr.toPos.copy(to.pos)
    tr.toQuat.copy(to.quat)
    tr.toFov = targetCam.fov
  }
  _tPos.lerpVectors(tr.fromPos, tr.toPos, eased)
  _tQuat.slerpQuaternions(tr.fromQuat, tr.toQuat, eased)
  const tc = state.transitionCamera
  tc.position.copy(_tPos)
  tc.quaternion.copy(_tQuat)
  tc.fov = tr.fromFov + (tr.toFov - tr.fromFov) * eased
  tc.updateProjectionMatrix()
  if (f >= 1) {
    state.camTransition = null
    if (state.controls) {
      state.controls.locked = state.viewCamera != null && state.viewCamera !== tc
      state.controls.enabled = state.viewCamera == null
    }
    // Land on the real camera object (not the scratch clone) exactly on
    // target, and sync the store so the Cameras panel's "current view"
    // indicator matches — going through the store here (rather than calling
    // setViewCameraById directly) means Viewport's viewCameraId effect does
    // the swap, so there's exactly one place that ever hard-sets the camera.
    useStore.getState().setViewCameraId(tr.finalId)
    // If the store already held this id the store write above is a no-op and
    // the Viewport effect never fires, which would leave the view stuck on the
    // scratch glide camera (frozen, no longer following the real camera's
    // keyframes). Landing on the real camera directly is idempotent.
    setViewCameraById(tr.finalId)
  }
}

// Finish any in-flight camera glide immediately, landing exactly on its
// destination. Used before a preview/recording starts so the shot is framed
// from the settled view instead of a half-finished glide.
export function settleCameraTransition() {
  const tr = state.camTransition
  if (!tr) return false
  state.camTransition = null
  useStore.getState().setViewCameraId(tr.finalId)
  setViewCameraById(tr.finalId)
  return true
}

export function isCameraTransitionActive() {
  return !!state.camTransition
}

// Test seams: drive the camera glide without a WebGL render loop.
export function __setViewCameraRefsForTest(camera, controls = null) {
  state.camera = camera
  state.controls = controls
  state.container = state.container || { clientWidth: 100, clientHeight: 100 }
}
export function __setRendererForTest(renderer, container) {
  state.renderer = renderer
  state.container = container
}
export function __applyOutputSizeForTest(width, height) {
  return applyOutputSize(width, height)
}
export function __tickCameraTransitionForTest(delta) {
  updateCamTransition(delta)
}
export function __getViewCameraForTest() {
  return state.viewCamera
}

// Current character root transform (for "keyframe position" root motion).
export function getCharacterRootTransform() {
  if (!state.currentModel) return null
  const r = state.currentModel.root
  return { pos: r.position.toArray(), quat: r.quaternion.toArray() }
}

// ---------------------------------------------------------------------------
// Export: PNG, video recording, fullscreen
// ---------------------------------------------------------------------------

function timestamp() {
  const d = new Date()
  const p = (n) => String(n).padStart(2, '0')
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}_${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`
}

function downloadBlob(blob, filename) {
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  a.click()
  URL.revokeObjectURL(url)
}

// Runs fn (which must copy what it needs before returning) with everything the user has hidden in `root` showing:
// the object itself, props riding on it, and parts. What the app hides for its own reasons, such as a mouth the
// Face Rigger replaced, stays hidden. Nothing is drawn in between, so the viewport never shows it.
function withHiddenShown(root, fn) {
  const s = useStore.getState()
  const maps = [s.meshOverrides]
  for (const [id, c] of Object.entries(s.characters)) if (id !== String(s.activeCharacterId)) maps.push(c?.meshOverrides || {})
  const shown = []
  root.traverse((node) => {
    if (node.visible) return
    const hiddenPart = node.isMesh && !node.userData.faceRigHidden && maps.some((map) => map[node.uuid]?.visible === false)
    if (node === root || isObjectRoot(node) || hiddenPart) shown.push(node)
  })
  for (const node of shown) node.visible = true
  try {
    return fn()
  } finally {
    for (const node of shown) node.visible = false
  }
}

const nothingToExport = () => getAllRootsForExport({ includeHidden: true }).length
  ? 'Nothing to export — everything is hidden. Show something, or switch off "Leave out hidden objects and parts" in the Export panel.'
  : 'Nothing to export — load a character or add an object first.'

// Export every visible character and prop combined into a single .glb/.gltf
// file (or, for the geometry-only formats .obj / .stl / .ply, one static mesh file — see
// exportStatic.js), each one baked at its current saved position/rotation/scale. Props
// riding a bone (attachObjectToBone) are flattened onto that world transform
// too, so the exported file is a plain static layout — a "photo" of the
// scene's arrangement, not a rig or an animation (use "Export animation
// (.bvh)" for that). GLTFExporter and SkeletonUtils are dynamically imported
// since this is a rarely-used, moderately heavy code path.
//
// NOTE: three.js does not ship an FBX exporter (only FBXLoader, for reading
// .fbx in), so there is no in-app "Save as .fbx". The .glb this produces can
// be opened in Blender and re-exported as .fbx in a couple of clicks if an
// .fbx is specifically needed.
// poseMode: 'current' (default) exports the pose on screen; 'rest' exports every
// character in its un-posed rest pose (on the export copy only — the live
// character is never touched). See exportPose.js. The static formats have no skeleton
// to bake, so for them 'baked' means 'current'.
export async function exportSceneModel(format = 'glb', name = 'scene', poseMode = 'current', { bakeLook = false, combineMeshes: combineOption = false, includeHidden = false } = {}) {
  const items = getAllRootsForExport({ includeHidden })
  if (!items.length) {
    return { ok: false, message: nothingToExport() }
  }
  suspendSoftCloth() // a file always gets the clean pose, never a mid-swing one
  // Blended clothing keeps its added-bone share in a shader-only offset; a file needs the real skin weights.
  const blended = [...state.characters.values()].filter((c) => c.__partRigBodyFollow)
  for (const c of blended) setPartRigBodyFollow(c, false)
  try {
    const staticInfo = STATIC_FORMATS[format] || null
    const [gltfModule, { cloneForExport }] = await Promise.all([
      staticInfo ? null : import('three/examples/jsm/exporters/GLTFExporter.js'),
      import('./exportPose.js'),
    ])
    // "Include Material look in export": the Look > Material settings baked into the files' real materials.
    const look = useStore.getState().materialLook
    const lookApplies = resolveTextureLook(look, 'character') !== null || resolveTextureLook(look, 'object') !== null
    const bake = bakeLook && lookApplies && !staticInfo ? { look, cache: new Map(), stats: { baked: 0, failed: 0 } } : null

    // Fresh, transform-less parent: every child below gets its WORLD matrix
    // baked into its local transform, so nesting (e.g. a prop parented under
    // a character's bone) collapses into one flat, self-contained group.
    const exportGroup = new THREE.Group()
    exportGroup.name = 'Scene'
    for (const { root, name: objName } of items) {
      root.updateWorldMatrix(true, false)
      // Preserves SkinnedMesh <-> skeleton/bone bindings, keeps the model's
      // original inverse-bind data, and (poseMode 'rest') un-poses the copy.
      const model = [...state.characters.values()].find((c) => c.root === root)
      const clonePose = staticInfo ? (poseMode === 'rest' ? 'rest' : 'current') : poseMode
      const copy = () => cloneForExport(root, { pose: clonePose, restQuats: model?.__poseRestQuats || null })
      const dup = includeHidden ? withHiddenShown(root, copy) : copy()
      dup.name = objName || dup.name
      root.matrixWorld.decompose(dup.position, dup.quaternion, dup.scale)
      if (!staticInfo) useExportMaterials(root, dup, model, bake) // static files carry no materials
      exportGroup.add(dup)
    }

    if (staticInfo) {
      // Geometry-only formats: bake every mesh to its posed world-space shape, then write it.
      const { group, meshes } = bakeStaticMeshes(exportGroup, { merge: combineOption })
      if (!meshes) return { ok: false, message: 'Nothing to export — there are no visible meshes.' }
      downloadBlob(await writeStaticModel(format, group), `${name}_${timestamp()}.${staticInfo.ext}`)
      const n = items.length
      return {
        ok: true,
        message:
          `Exported ${n} object${n === 1 ? '' : 's'} as .${staticInfo.ext} — geometry only (no skeleton, animation or materials).` +
          (combineOption && meshes > 1 ? ` Merged ${meshes} meshes into one.` : ''),
      }
    }
    // "Combine meshes": the copy being exported gets its meshes merged (the live scene is never touched)
    const combineReport = combineOption ? combineExportMeshes(exportGroup) : null
    const textureReport = checkExportTextures(exportGroup)

    const binary = format !== 'gltf'
    const exporter = new gltfModule.GLTFExporter()
    // The app's live shader state lives on material.userData and would otherwise be
    // written into the file (bloating it and breaking re-import) — hide it while exporting.
    const result = await withExportSafeMaterials(exportGroup, () => new Promise((resolve, reject) => {
      exporter.parse(exportGroup, resolve, reject, { binary, onlyVisible: true })
    }))

    const blob = binary
      ? new Blob([result], { type: 'model/gltf-binary' })
      : new Blob([JSON.stringify(result, null, 2)], { type: 'application/json' })
    const ext = binary ? 'glb' : 'gltf'
    downloadBlob(blob, `${name}_${timestamp()}.${ext}`)
    const n = items.length
    let message = `Exported ${n} object${n === 1 ? '' : 's'} as .${ext}`
    if (textureReport.embedded) {
      message += ` with ${textureReport.embedded} texture${textureReport.embedded === 1 ? '' : 's'} embedded in the file`
    }
    message += '.'
    if (combineReport) message += ` ${describeCombine(combineReport)}`
    if (textureReport.unreadable) {
      message += ` ${textureReport.unreadable} texture${textureReport.unreadable === 1 ? ' was' : 's were'} not ready to embed and left out.`
    }
    if (bake) {
      message += ` Material look baked into ${bake.stats.baked} material${bake.stats.baked === 1 ? '' : 's'}.`
      if (bake.stats.failed) message += ` ${bake.stats.failed} could not be baked and keep their own look.`
      const notes = lookExportNotes(look)
      if (notes.length) message += ` Not included (drawn from the lighting on screen): ${notes.join(' and ')}.`
    } else if (bakeLook && !lookApplies) {
      message += ' Material look is Original, so there was nothing to bake.'
    }
    return { ok: true, message }
  } catch (err) {
    return { ok: false, message: 'Export failed: ' + (err && err.message ? err.message : String(err)) }
  } finally {
    for (const c of blended) setPartRigBodyFollow(c, true)
    resumeSoftCloth()
  }
}

// ---------------------------------------------------------------------------
// Export: .fbx and Unity package (desktop app + the user's own Blender)
//
// Each model is built as a clean rig with its animation (exportRig.js), written as a .glb, and turned into an .fbx by
// Blender (electron/fbxExport.cjs).
//   'fbx'    one file: everything visible where it stands, with the animation that is selected
//   'unity'  one .fbx per character and per object, each at its own origin, with every clip, in a .unitypackage
// ---------------------------------------------------------------------------

const FBX_WEB_MESSAGE =
  'FBX and Unity export need the desktop app, which uses your own copy of Blender (free from blender.org) to write the file. ' +
  'In the browser, export a GLB instead.'

function fbxBridge() {
  const b = typeof window !== 'undefined' && window.animare && window.animare.blender
  return b && b.exportFbx ? b : null
}

// What a character can play: its selected animation, or (all) every clip plus the in-app animation if it has keys.
function animationSpecs(id, all) {
  const store = useStore.getState()
  const isActive = id === state.activeCharacterId
  const c = isActive ? store : store.characters[id]
  if (!c) return []
  const animData = c.animData
  const keyed = hasKeys(animData) || (animData?.root || []).length > 0
  const common = { animData, meshTracks: isActive }
  const edit = { ...common, source: 'edit', name: 'In-app animation', duration: store.animDuration }
  const clips = getCharacterClips(id).filter((k) => k.duration > 0)
  const spec = (k) => ({
    ...common, source: 'clip', name: k.name, clipName: k.name,
    inPlace: k.name === c.activeClipName ? !!c.removeClipMovement : k.inPlace,
  })
  if (all) return [...clips.map(spec), ...(keyed ? [edit] : [])]
  if (c.playbackSource === 'edit') return keyed ? [edit] : []
  return clips.filter((k) => k.name === c.activeClipName).map(spec)
}

const breathe = () => new Promise((resolve) => setTimeout(resolve, 0)) // let the progress text paint

export async function exportFbxModel(target, name = 'scene', {
  animation = true, poseMode = 'current', clips = 'all', rig = 'auto', bakeLook = false, combineMeshes: combineWanted = false, includeHidden = false, physics = false, onStatus = () => {},
} = {}) {
  const bridge = fbxBridge()
  if (!bridge) return { ok: false, message: FBX_WEB_MESSAGE }
  const unity = target === 'unity'
  const setUp = unity && physics // scripts, cloth and a prefab with it: those need the parts to stay apart
  const combineOption = combineWanted && !setUp
  const all = getAllRootsForExport({ includeHidden })
  // A prop held by a bone is already inside its character, and moves with it there.
  const isInside = (root) => all.some((other) => other.root !== root && !!root.parent && isWithin(root.parent, other.root))
  const items = all.filter((item) => !isInside(item.root))
  if (!items.length) return { ok: false, message: nothingToExport() }

  suspendSoftCloth()
  const blended = [...state.characters.values()].filter((c) => c.__partRigBodyFollow)
  for (const c of blended) setPartRigBodyFollow(c, false)
  let restored = false
  const restore = () => {
    if (restored) return
    restored = true
    for (const c of blended) setPartRigBodyFollow(c, true)
    resumeSoftCloth()
  }
  try {
    const [{ GLTFExporter }, rigs, unityPackage, unityPhysics] = await Promise.all([
      import('three/examples/jsm/exporters/GLTFExporter.js'),
      import('./exportRig.js'),
      import('./unityPackage.js'),
      setUp ? import('./unityPhysics.js') : null,
    ])
    const look = useStore.getState().materialLook
    const lookApplies = resolveTextureLook(look, 'character') !== null || resolveTextureLook(look, 'object') !== null
    const bake = bakeLook && lookApplies ? { look, cache: new Map(), stats: { baked: 0, failed: 0 } } : null
    const fps = Math.min(120, Math.max(1, Math.round(useStore.getState().animFps) || 30))

    const jobs = [] // { name, glb, fps, frames, clips, rig }
    const notes = []
    let lostMorphs = 0
    let unreadable = 0
    let animatedCharacters = 0
    let clipCount = 0

    const writeGlb = async (group, builder) => {
      if (combineOption) combineExportMeshes(group)
      const { clip, frames, lostMorphs: lost } = builder.finish(group)
      lostMorphs += lost
      unreadable += checkExportTextures(group).unreadable
      const glb = await withExportSafeMaterials(group, () => new Promise((resolve, reject) => {
        new GLTFExporter().register(rigs.nameMeshData).parse(group, resolve, reject, { binary: true, onlyVisible: true, animations: clip ? [clip] : [] })
      }))
      return { glb: new Uint8Array(glb), fps, frames }
    }

    const scene = new THREE.Group()
    scene.name = 'Scene'
    let builder = rigs.createTrackBuilder(fps)
    for (const { root, name: objName } of items) {
      const id = [...state.characters.entries()].find(([, c]) => c.root === root)?.[0]
      const model = id != null ? state.characters.get(id) : null
      onStatus(`Preparing ${objName}…`)
      await breathe()

      // Animations first: they play on the live character, which is put back afterwards.
      const samples = []
      if (model && (unity ? clips !== 'none' : animation)) {
        for (const spec of animationSpecs(id, unity && clips === 'all')) {
          const sample = sampleCharacterAnimation(id, spec, fps)
          if (sample) samples.push({ name: spec.name, sample })
          await breathe()
        }
      }
      // An animated file must open in the rest pose: that is what its keys (and Unity's Humanoid rig) start from.
      const useRest = !!model && (unity || samples.length > 0 || poseMode === 'rest')
      const rest = useRest ? model.__animRest || { quats: model.__poseRestQuats, pos: null } : null
      root.updateWorldMatrix(true, true)
      const build = () => rigs.buildCleanRig(root, {
        rest,
        prepare: (copy) => {
          useExportMaterials(root, copy, model, bake)
          rigs.useStandardMaterials(copy)
        },
      })
      const built = includeHidden ? withHiddenShown(root, build) : build()
      built.root.name = objName || built.root.name

      // Where it stands. Position keys are measured from the character's home, not from the frame on screen.
      const home = model ? samples[0]?.sample.home || getCharacterHome(id) : null
      if (unity) {
        built.root.position.set(0, home ? home.pos[1] : 0, 0) // keep the height that puts its feet on the floor
        built.root.quaternion.identity()
      } else if (samples.length) {
        built.root.position.fromArray(home.pos)
        built.root.quaternion.fromArray(home.quat)
      } else {
        root.matrixWorld.decompose(built.root.position, built.root.quaternion, new THREE.Vector3())
      }
      built.root.updateMatrixWorld(true)

      if (samples.length) animatedCharacters++
      if (!unity) {
        for (const { sample } of samples) builder.add(built, sample)
        clipCount += samples.length
        scene.add(built.root)
        continue
      }

      // Clips are laid end to end on one timeline and cut apart again by Unity's import settings.
      const clipNames = unityPackage.unityClipNames(samples.map((s) => s.name))
      const ranges = []
      let at = 0
      samples.forEach(({ sample }, i) => {
        builder.add(built, sample, at)
        ranges.push({ name: clipNames[i], firstFrame: at, lastFrame: at + sample.frames - 1, loop: rigs.endsWhereItStarts(sample) })
        at += sample.frames
      })
      const bones = model ? model.bones || [] : []
      let rigType = 'none'
      if (bones.length) {
        const fits = unityPackage.looksHumanoid(bones.map((b) => b.name))
        rigType = rig === 'auto' ? (fits ? 'humanoid' : 'generic') : rig
      }
      let setup = null
      if (setUp && model) {
        onStatus(`Working out the cloth and hair of ${objName}…`)
        await breathe()
        const s = useStore.getState()
        const character = id === state.activeCharacterId ? s : s.characters[id]
        setup = unityPhysics.buildUnitySetup(built, model.meshes, character?.meshOverrides || {}, { cloth: character?.softClothEnabled !== false })
      }
      onStatus(`Packing ${objName}…`)
      const out = await writeGlb(built.root, builder)
      builder = rigs.createTrackBuilder(fps)
      const used = out.frames ? ranges : []
      clipCount += used.length
      jobs.push({ name: objName || 'Model', ...out, clips: used, rig: rigType, setup })
    }
    if (!unity) jobs.push({ name, ...(await writeGlb(scene, builder)) })
    restore() // the scene is no longer needed; don't hold cloth still while Blender works

    onStatus(unity ? `Blender is writing ${jobs.length} FBX file${jobs.length === 1 ? '' : 's'}…` : 'Blender is writing the FBX file…')
    const result = await bridge.exportFbx({
      models: jobs.map(({ name: n, glb, fps: f, frames }) => ({ name: n, glb, fps: f, frames })),
      embedTextures: !unity,
    })
    if (!result || !result.ok) return { ok: false, message: (result && result.error) || 'Blender could not write the FBX file.' }

    if (combineOption && lostMorphs) notes.push('Shape-key animation was left out because Combine meshes is on.')
    if (unreadable) notes.push(`${unreadable} texture${unreadable === 1 ? ' was' : 's were'} not ready to embed and left out.`)
    if (objectKeysExist(useStore.getState())) notes.push('Object motion is not included.')
    if (bake && bake.stats.failed) notes.push(`${bake.stats.failed} materials could not take the Material look and keep their own.`)
    for (const w of result.warnings || []) if (/could not write texture/i.test(w)) notes.push(w)
    const tail = notes.length ? ` ${notes.join(' ')}` : ''
    const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`

    if (!unity) {
      const file = result.files.find((f) => /\.fbx$/i.test(f.path))
      if (!file) return { ok: false, message: 'Blender did not return an FBX file.' }
      downloadBlob(new Blob([file.data], { type: 'application/octet-stream' }), `${name}_${timestamp()}.fbx`)
      const motion = clipCount ? `, with the animation of ${plural(animatedCharacters, 'character')} at ${fps} fps` : animation ? ' (no animation is selected)' : ''
      return { ok: true, message: `Exported ${plural(items.length, 'object')} as .fbx${motion}.${tail}` }
    }

    const safe = (s) => String(s).replace(/[<>:"/\\|?*]/g, '_').trim() || 'Animare'
    const folder = `Assets/Animare/${safe(name)}`
    const normalMaps = new Set(result.models.flatMap((m) => m.normalMaps || []))
    const files = result.files.map((f) => {
      const path = `${folder}/${f.path}`
      const index = result.models.findIndex((m) => m.fbx === f.path)
      if (index >= 0) {
        const job = jobs[index]
        return { path, data: f.data, meta: (guid) => unityPackage.modelMeta(guid, { clips: job.clips, rig: job.rig, readable: !!job.setup }) }
      }
      return { path, data: f.data, meta: (guid) => unityPackage.textureMeta(guid, { normalMap: normalMaps.has(f.path.split('/').pop()) }) }
    })
    const withSetup = result.models.map((m, i) => ({ fbx: m.fbx, name: m.fbx.replace(/\.fbx$/i, ''), setup: jobs[i].setup })).filter((m) => m.setup)
    if (withSetup.length) files.push(...unityPhysics.setupFiles(folder, withSetup))
    if (combineWanted && setUp) notes.push('Combine meshes was left off, because the physics setup needs the separate parts.')
    onStatus('Packing the Unity package…')
    downloadBlob(await unityPackage.buildUnityPackage(files), `${safe(name)}_${timestamp()}.unitypackage`)
    const humanoids = jobs.filter((j) => j.rig === 'humanoid').length
    return {
      ok: true,
      message:
        `Unity package saved: ${plural(jobs.length, 'model')}${clipCount ? `, ${plural(clipCount, 'animation clip')}` : ''}` +
        `${humanoids ? `, ${humanoids} set up as Humanoid` : ''}. Double-click it with your Unity project open; it goes in ${folder}.` +
        `${withSetup.length ? ` ${withSetup.map((m) => unityPhysics.describeSetup(m)).join(' ')} Unity makes the prefab${withSetup.length === 1 ? '' : 's'} right after importing.` : ''}` +
        (notes.length ? ` ${notes.join(' ')}` : ''),
    }
  } catch (err) {
    return { ok: false, message: 'Export failed: ' + (err && err.message ? err.message : String(err)) }
  } finally {
    restore()
  }
}

function isWithin(node, root) {
  for (let n = node; n; n = n.parent) if (n === root) return true
  return false
}

// Swap the export copy's materials for the model's real ones (see materialsForExport): the
// viewport may be showing a toon / unlit stand-in, but the FILE should carry the actual
// materials — textures, roughness / metalness, normal maps and the Material editor's edits.
// `src` and `dup` are the live root and its export clone; their node trees match one to one.
function useExportMaterials(src, dup, characterModel, bake = null) {
  const s = useStore.getState()
  let model = characterModel || null
  let overrides = s.meshOverrides
  if (model) {
    const id = [...state.characters.entries()].find(([, c]) => c === model)?.[0]
    const character = id === s.activeCharacterId ? s : s.characters[id]
    overrides = character?.meshOverrides || {}
  }
  const srcMeshes = []
  const dupMeshes = []
  ;(function walk(a, b) {
    if (a.isMesh) {
      srcMeshes.push(a)
      dupMeshes.push(b)
    }
    for (let i = 0; i < a.children.length; i++) walk(a.children[i], b.children[i])
  })(src, dup)
  for (let i = 0; i < srcMeshes.length; i++) {
    const mesh = srcMeshes[i]
    const owner = model && model.meshes.includes(mesh) ? model : getObjectMaterialModelForMesh(mesh)
    const ov = overrides[mesh.uuid]
    const material = owner ? materialsForExport(owner, mesh, ov) : null
    if (material) dupMeshes[i].material = material
    // Regions are a viewport shader effect: write them as real materials on regrouped faces.
    const baked = ov && ov.regions ? bakeRegionsForExport(mesh, ov.regions, material || mesh.material) : null
    if (baked) {
      dupMeshes[i].geometry = baked.geometry
      dupMeshes[i].material = baked.material
    }
    // Look > Material, written into the file's real materials (see bakeLook.js).
    const resolved = bake && owner ? resolveTextureLook(bake.look, model ? 'character' : 'object') : null
    if (resolved) {
      const done = bakeLookIntoMaterials(dupMeshes[i].material, {
        mesh,
        sources: owner.materials && owner.materials.originals.get(mesh),
        slotLooks: ov && ov.slots,
        look: resolved,
        cache: bake.cache,
      })
      dupMeshes[i].material = done.material
      bake.stats.baked += done.baked
      bake.stats.failed += done.failed
    }
  }
  // The pink / cyan region highlight is a viewport aid, never part of a file.
  const helpers = []
  dup.traverse((o) => {
    if (o.userData && o.userData.isRegionOverlay) helpers.push(o)
  })
  for (const h of helpers) h.parent.remove(h)
}

// How many distinct textures the export will carry, and how many are not decoded yet (an
// image still loading would be written as a blank). Surfaced in the export message so a
// missing texture is never a silent surprise.
const TEXTURE_SLOTS = ['map', 'normalMap', 'emissiveMap', 'roughnessMap', 'metalnessMap', 'aoMap', 'alphaMap', 'clearcoatMap', 'clearcoatRoughnessMap']
function checkExportTextures(root) {
  const seen = new Set()
  let embedded = 0
  let unreadable = 0
  root.traverse((obj) => {
    if (!obj.isMesh) return
    for (const mat of Array.isArray(obj.material) ? obj.material : [obj.material]) {
      if (!mat) continue
      for (const slot of TEXTURE_SLOTS) {
        const tex = mat[slot]
        if (!tex || seen.has(tex)) continue
        seen.add(tex)
        const img = tex.image
        const ready = !!img && (img.width > 0 || img.naturalWidth > 0) && img.complete !== false
        if (ready) embedded++
        else unreadable++
      }
    }
  })
  return { embedded, unreadable }
}

// Put a real light where a part of the scene is — a tail light, a lit window, a lamp shade —
// instead of hunting for that spot and placing one by hand. One light per selected part, or
// (with `regionId`) one for a painted region of the part. The light sits just off the surface,
// takes the part's colour, and — for a cone preset — shines outward along the way the surface
// faces. When the part belongs to an object (a car) the light is attached to it, so it travels
// with the object.
export function createLightFromParts(uuids, { regionId = null, presetId = 'glow', useSurfaceColour = true, aimMode = 'smart', aim = null } = {}) {
  const meshes = [...new Set(uuids || [])].map((u) => getMeshByUuid(u)).filter(Boolean)
  if (!meshes.length) return { ok: false, message: 'Select a part first.' }
  const base = lightDataForPreset(presetId)
  if (!base) return { ok: false, message: 'Unknown light preset.' }
  if (meshes.length > 12) return { ok: false, message: 'That would make more than 12 lights at once. Select fewer parts.' }

  const s = useStore.getState()
  const made = []
  for (const mesh of meshes) {
    const ov = s.meshOverrides[mesh.uuid]
    const region = regionId && meshes.length === 1 && ov && ov.regions ? ov.regions.find((r) => r.id === regionId) : null
    const tris = region ? fromRanges(region.tris) : null
    const surface = analyseSurface(mesh, tris)
    const owner = getObjectMaterialModelForMesh(mesh)
    const ownerRoot = owner ? getObjectRootById(owner.id) : null
    const centreOf = new THREE.Box3()
    if (region) {
      // a region sits on the part: point away from the middle of the part itself
      mesh.geometry.boundingBox || mesh.geometry.computeBoundingBox()
      centreOf.copy(mesh.geometry.boundingBox).applyMatrix4(mesh.matrixWorld)
    } else {
      // a whole part: point away from the middle of the object it belongs to
      getContentBounds(ownerRoot || mesh, centreOf)
    }
    // Which side of the WHOLE object the part sits on (a car's front, a building's east wall)
    const faceDir = ownerRoot ? faceOfObject(surface.position, ownerRoot) : null
    const detected = outwardDirection(surface, centreOf.getCenter(new THREE.Vector3()), { mode: aimMode, faceDir })
    const direction = aim ? adjustDirection(detected, aim) : detected
    const position = surface.position.clone().addScaledVector(detected, Math.max(surface.size * 0.1, 0.02))

    let colour = base.color
    if (useSurfaceColour) {
      const look = region && region.look
      const picked = look && (look.glow > 0 ? look.glowColor || look.color : look.mode === 'solid' ? look.color : null)
      colour = lightColourFrom(picked || averageSurfaceColor(mesh, tris, getOriginalMaterials(mesh)))
    }
    const meta = addLight({
      data: {
        ...base,
        color: colour,
        position: position.toArray(),
        direction: base.directional ? direction.toArray() : undefined,
      },
    })
    useStore.getState().addSceneLight(meta)
    if (owner) attachLightToObject(meta.id, owner.id)
    made.push({ ...meta, uuid: mesh.uuid, colour })
  }
  requestRender()
  const names = made.map((m) => m.name).join(', ')
  return {
    ok: true,
    ids: made.map((m) => m.id),
    items: made.map((m) => ({ id: m.id, uuid: m.uuid, colour: m.colour })),
    message: `Made ${made.length === 1 ? 'light' : made.length + ' lights'} ${names}${made.length ? ' (find ' + (made.length === 1 ? 'it' : 'them') + ' in the Lights tab)' : ''}.`,
  }
}

// --- Props attached to props, and merging props into one ------------------------

// Attach a prop to another prop (so it follows it), or with parentId null let it go. Returns
// false when that isn't allowed (a prop can't go inside its own subtree).
export function setObjectParentById(id, parentId) {
  if (parentId == null) return detachObjectFromObject(id)
  return attachObjectToObject(id, parentId)
}

export function canAttachObjects(childId, parentId) {
  return canAttachObjectToObject(childId, parentId)
}

// Turn several props into ONE new object (a car out of its body, wheels and lamps). The parts are
// baked together like "turn parts into an object", at their exact world placement with the new
// pivot under the footprint. Lights, cameras and props that were attached to any of the
// originals are re-attached to the new object and keep their place, so they follow it. The
// originals are removed; one Ctrl+Z brings all of it back.
export async function mergeObjectsToOne(ids) {
  const s = useStore.getState()
  const list = [...new Set(ids || [])].map((id) => s.sceneObjects.find((o) => o.id === id)).filter(Boolean)
  if (list.length < 2) return { ok: false, message: 'Select two or more objects to merge.' }
  if (list.some((o) => o.isCharacter)) {
    return { ok: false, message: "Characters can't be merged into an object (the skeleton bends them). Merge props and scenery." }
  }
  if (list.some((o) => o.kind !== 'model')) return { ok: false, message: 'Only 3D models can be merged — leave reference images out of the selection.' }

  const idSet = new Set(list.map((o) => o.id))
  const uuids = []
  for (const o of list) {
    for (const mesh of getObjectMeshesById(o.id)) {
      if (s.meshOverrides[mesh.uuid]?.visible !== false) uuids.push(mesh.uuid) // a hidden part stays out
    }
  }
  if (!uuids.length) return { ok: false, message: 'Nothing visible to merge — every part of those objects is hidden.' }

  // What rides on the originals and must move across (and move back on undo).
  const lightMoves = s.sceneLights.filter((l) => idSet.has(s.lightAttachments[l.id])).map((l) => ({ id: l.id, from: s.lightAttachments[l.id] }))
  const cameraMoves = s.sceneCameras.filter((c) => idSet.has(s.cameraAttachments[c.id])).map((c) => ({ id: c.id, from: s.cameraAttachments[c.id] }))
  const childMoves = s.sceneObjects
    .filter((o) => o.attachedToObjectId != null && idSet.has(o.attachedToObjectId) && !idSet.has(o.id))
    .map((o) => ({ id: o.id, from: o.attachedToObjectId }))
  const hadAnimation = list.some((o) => (s.objectAnimData?.[o.animationKey] || []).length)

  const made = await extractPartsToObject(uuids, { removeOriginals: false, recordHistory: false, name: `${list[0].name} merged` })
  if (!made.ok) return made
  const newId = made.id

  const moveRiders = (toFor) => {
    for (const m of lightMoves) attachLightToObject(m.id, toFor(m))
    for (const m of cameraMoves) attachCameraToObject(m.id, toFor(m))
    for (const m of childMoves) attachObjectToObject(m.id, toFor(m))
  }
  const addBatch = pushPresenceBatch('add', newId)
  const deleteBatches = list.map((o) => pushPresenceBatch('delete', o.id))
  const selectIds = (selected) => useStore.setState({
    selectedObjectId: selected[0], selectedObjectIds: selected, selectedLightId: null, selectedCameraId: null,
  })

  // forward: riders hop across first, then the originals leave
  moveRiders(() => newId)
  deleteBatches.forEach((b) => removePresence(b))
  selectIds([newId])
  pushUndoBatch('object', {
    entries: [],
    kind: 'merge',
    run(direction) {
      if (direction === 'undo') {
        removePresence(addBatch) // lets its riders go into the scene, ready to hop back
        for (const b of [...deleteBatches].reverse()) restorePresence(b)
        moveRiders((m) => m.from)
        selectIds(list.map((o) => o.id))
      } else {
        restorePresence(addBatch)
        moveRiders(() => newId)
        deleteBatches.forEach((b) => removePresence(b))
        selectIds([newId])
      }
      requestRender()
    },
    discard() {
      addBatch.discard()
      deleteBatches.forEach((b) => b.discard())
    },
  })
  requestRender()
  let message = `Merged ${list.length} objects into "${useStore.getState().sceneObjects.find((o) => o.id === newId)?.name || 'one object'}".`
  const carried = lightMoves.length + cameraMoves.length + childMoves.length
  if (carried) message += ` ${carried} attached ${carried === 1 ? 'item now follows' : 'items now follow'} the new object.`
  if (hadAnimation) message += ' Movement keyframes on the originals did not carry over.'
  return { ok: true, message, id: newId }
}

// Turn parts of the scene into a brand-new object of their own (a car out of a scene full of
// cars). The parts are baked — world placement, geometry, materials with their textures and
// any colour / surface edits — into a self-contained .glb that becomes the new object's file,
// so it saves with the project and behaves like any other imported object. The new object
// sits exactly where the originals were, with its pivot under its footprint.
// removeOriginals: hide the source parts (a "move"); false leaves them in place (a "copy").
export async function extractPartsToObject(uuids, { removeOriginals = true, recordHistory = true, name = null } = {}) {
  const meshes = [...new Set(uuids || [])].map((u) => getMeshByUuid(u)).filter(Boolean)
  if (!meshes.length) return { ok: false, message: 'Select one or more parts first.' }
  if (meshes.some((m) => m.isSkinnedMesh)) {
    return {
      ok: false,
      message: "Parts of a rigged character can't be turned into objects (the skeleton bends them). Parts of objects and scenery can.",
    }
  }
  suspendSoftCloth() // the new object is made from the clean pose
  try {
    const { GLTFExporter } = await import('three/examples/jsm/exporters/GLTFExporter.js')
    const s = useStore.getState()
    const owners = new Map()
    const materialFor = (mesh) => {
      let owner = owners.get(mesh)
      if (owner === undefined) {
        owner = getObjectMaterialModelForMesh(mesh)
        if (!owner) for (const c of state.characters.values()) if (c.meshes.includes(mesh)) owner = c
        owners.set(mesh, owner || null)
      }
      return owner ? materialsForExport(owner, mesh, s.meshOverrides[mesh.uuid]) : null
    }
    const stem = safeFileStem(name || (meshes.length === 1 ? meshes[0].name : meshes[0].name ? `${meshes[0].name} group` : ''), 'Extracted object')
    const bakeFor = (mesh) => {
      const ov = s.meshOverrides[mesh.uuid]
      return ov && ov.regions ? bakeRegionsForExport(mesh, ov.regions, materialFor(mesh) || mesh.material) : null
    }
    const { group, pivot } = buildPartsGroup(meshes, materialFor, stem, bakeFor)
    const textureReport = checkExportTextures(group)
    const glb = await withExportSafeMaterials(
      group,
      () => new Promise((resolve, reject) => new GLTFExporter().parse(group, resolve, reject, { binary: true })),
    )
    const file = new File([glb], `${stem}.glb`, { type: 'model/gltf-binary' })
    const meta = await addObjectFile(file, { recordHistory })
    setObjectTransform(meta.id, { position: pivot.toArray() })
    if (removeOriginals) setMeshesVisibleByUuids(meshes.map((m) => m.uuid), false)
    applyModelMaterials()
    requestRender()
    let message = `Made "${meta.name}" from ${meshes.length} part${meshes.length === 1 ? '' : 's'}${removeOriginals ? ' (originals hidden)' : ''}.`
    if (textureReport.unreadable) message += ` ${textureReport.unreadable} texture${textureReport.unreadable === 1 ? ' was' : 's were'} not ready and left out.`
    return { ok: true, message, id: meta.id }
  } catch (err) {
    return { ok: false, message: 'Could not make an object from those parts: ' + (err && err.message ? err.message : String(err)) }
  } finally {
    resumeSoftCloth()
  }
}

// Largest canvas side the GPU will give us (texture + viewport limits).
function getMaxOutputSide() {
  try {
    const gl = state.renderer.getContext()
    const dims = gl.getParameter(gl.MAX_VIEWPORT_DIMS)
    const tex = state.renderer.capabilities.maxTextureSize || 4096
    return Math.max(256, Math.min(tex, dims?.[0] || tex, dims?.[1] || tex))
  } catch {
    return 4096
  }
}

// What a save/record would produce right now, for the Export panel's caption.
export function previewOutputSize(kind) {
  const s = useStore.getState()
  const w = state.container?.clientWidth || 1
  const h = state.container?.clientHeight || 1
  const isVideo = kind === 'video'
  const resolution = isVideo ? s.exportVideoResolution : s.exportImageResolution
  if (resolution === 'viewport' && s.exportAspect === 'viewport') {
    const ratio = isVideo ? state.pixelRatio : (s.exportScale || 1) * state.pixelRatio
    return { width: Math.floor(w * ratio), height: Math.floor(h * ratio), clamped: false, requested: null }
  }
  return computeOutputSize({
    resolution,
    aspect: s.exportAspect,
    viewportW: w * (resolution === 'viewport' ? (isVideo ? state.pixelRatio : (s.exportScale || 1) * state.pixelRatio) : 1),
    viewportH: h * (resolution === 'viewport' ? (isVideo ? state.pixelRatio : (s.exportScale || 1) * state.pixelRatio) : 1),
    maxSide: isVideo ? Math.min(getMaxOutputSide(), MAX_VIDEO_SIDE) : getMaxOutputSide(),
    evenSizes: isVideo,
  })
}

// Render at an exact pixel size (device pixel ratio 1) until the returned
// restore function is called. Cameras are re-aspected to match; the on-screen
// canvas is letterboxed so it never looks stretched.
function applyOutputSize(width, height) {
  const renderer = state.renderer
  const canvas = renderer.domElement
  state.outputOverride = { width, height }
  canvas.style.objectFit = 'contain'
  handleResize()
  return () => {
    state.outputOverride = null
    canvas.style.objectFit = ''
    renderer.setPixelRatio(getPerformancePixelRatio())
    handleResize()
  }
}

// Save the current frame as a PNG. Size comes from the Export panel: either the
// viewport × `scale` (legacy "1×/2×/4×"), or a fixed preset like 1080p / 4K / 8K
// in the chosen aspect (clamped to what the GPU supports). Transparent
// background is preserved (alpha), so it drops into 2D art. Returns the pixel
// size actually written, or null if nothing could be exported.
function preparePNGOutput(scale) {
  if (!state.renderer || !state.container || state.outputOverride) return null
  const s = useStore.getState()
  const w = state.container.clientWidth || 1
  const h = state.container.clientHeight || 1
  const fixed = s.exportImageResolution !== 'viewport' || s.exportAspect !== 'viewport'
  const size = fixed
    ? computeOutputSize({
        resolution: s.exportImageResolution,
        aspect: s.exportAspect,
        viewportW: w * (s.exportImageResolution === 'viewport' ? scale : 1),
        viewportH: h * (s.exportImageResolution === 'viewport' ? scale : 1),
        maxSide: getMaxOutputSide(),
        evenSizes: false,
      })
    : null
  let restore
  if (size) {
    restore = applyOutputSize(size.width, size.height)
  } else {
    state.renderer.setSize(w * scale, h * scale, false) // false: keep CSS size, bigger buffer
    restore = () => {
      state.renderer.setSize(w, h, false)
      requestRender()
    }
  }
  return { restore, clamped: !!size?.clamped }
}

export function exportPNG(scale = 2, name = 'render') {
  const output = preparePNGOutput(scale)
  if (!output) return null
  renderOnce()
  const out = { width: state.renderer.domElement.width, height: state.renderer.domElement.height, clamped: output.clamped }
  state.renderer.domElement.toBlob((blob) => {
    if (blob) downloadBlob(blob, `${name}_${timestamp()}.png`)
    output.restore()
    requestRender()
  }, 'image/png')
  return out
}

// Render the current scene to a PNG without downloading it. The output-size
// settings match exportPNG so a copied image is the same as a saved image.
export async function capturePNG(scale = 2) {
  const output = preparePNGOutput(scale)
  if (!output) throw new Error('The image cannot be captured right now.')
  try {
    renderOnce()
    const blob = await new Promise((resolve, reject) => {
      state.renderer.domElement.toBlob((value) => {
        if (value) resolve(value)
        else reject(new Error('The browser could not create a PNG image.'))
      }, 'image/png')
    })
    return blob
  } finally {
    output.restore()
    requestRender()
  }
}

// Physics refuses to move further than this in one step (see MAX_DT in dangle.js and softcloth.js).
const CAPTURE_MAX_STEP = 1 / 30

// Move the whole scene from one moment of an image sequence to the next, physics included, in the same order as
// the playback tick. Physics gets exactly the time between the two moments, however long an image takes to save.
// Below 30 fps it goes there in several smaller steps. `times` remembers where each character's clip was.
function stepCapturedFrame(from, to, times) {
  const steps = Math.max(1, Math.ceil((to - from) / CAPTURE_MAX_STEP - 1e-6))
  const dt = (to - from) / steps
  for (let i = 1; i <= steps; i++) {
    advanceWind(dt)
    const transports = scrubAllTimeline(i === steps ? to : from + dt * i)
    for (const [id, { currentTime }] of Object.entries(transports)) {
      if (currentTime < times[id]) { // a shorter clip went round: nothing carries over, as in playback
        resetDanglePose(id)
        for (const mesh of state.characters.get(id)?.meshes || []) resetSoftCloth(mesh)
      }
      times[id] = currentTime
    }
    stepIkPins()
    if (dt > 0) {
      stepClothLive(dt)
      stepDangleLive(dt)
    }
    if (getDebrisEntries().length) showDebrisAt(particleClock(useStore.getState(), { exact: true }))
    stepSoftCloth(dt)
    updateCamTransition(dt)
  }
  requestRender() // shadows follow what the physics moved
}

// Sample the scene on the export FPS grid and return each frame as a PNG in
// order, with cloth, hair and other physics running from the first frame on as
// they do in a video. The original playhead, pose, and playback state are restored even if
// rendering or the caller's clipboard write fails.
export async function captureAnimationPNGs(fps, scale = 2, onFrame = () => {}) {
  if (!Number.isFinite(fps) || fps <= 0) throw new Error('Choose a valid frame rate.')
  const before = useStore.getState()
  const duration = getAllTimelineDuration({ stopAtFirstClipEnd: before.stopAtFirstClipEnd })
  if (!(duration > 0)) throw new Error('Nothing to copy — make or select an animation first.')

  const animationSnapshot = getAnimationPlaybackSnapshot()
  const objectSnapshot = {
    started: before.objectAnimPlaying || isObjectAnimationPaused(),
    playing: before.objectAnimPlaying,
    time: before.objectAnimTime,
  }
  const clockSnapshot = { active: globalClock, duration: globalClockDuration, loop: globalClockLoop }
  const frameCount = Math.ceil(duration * fps) + 1
  const restoreTime = before.playback === 'stopped'
    ? 0
    : clockSnapshot.active ? before.globalTime : before.currentTime

  const restoreDangle = snapshotDangle()
  state.capturingFrames = true
  try {
    // Start like a video does: at the first frame, with nothing swinging yet.
    const times = {}
    scrubAllTimeline(0)
    settleCameraTransition()
    for (const id of state.characters.keys()) resetCharacterPhysics(id)
    resetSoftCloth()
    let at = 0
    for (let frame = 0; frame < frameCount; frame++) {
      const time = Math.min(frame / fps, duration)
      stepCapturedFrame(at, time, times)
      at = time
      const blob = await capturePNG(scale)
      await onFrame(blob, frame, frameCount)
    }
    return { count: frameCount, duration }
  } finally {
    state.capturingFrames = false
    scrubAllTimeline(restoreTime)
    restoreAnimationPlaybackSnapshot(animationSnapshot)
    if (before.playback === 'stopped') for (const id of state.characters.keys()) resetCharacterPhysics(id)
    else restoreDangle()
    if (objectSnapshot.started) {
      scrubObjectAnimation(objectSnapshot.time)
      if (objectSnapshot.playing) resumeObjectAnimation()
      else pauseObjectAnimation()
    } else {
      stopObjectAnimation()
    }
    globalClock = clockSnapshot.active
    globalClockDuration = clockSnapshot.duration
    globalClockLoop = clockSnapshot.loop
    if (clockSnapshot.active) {
      startGlobalClock(false, { duration: clockSnapshot.duration, loop: clockSnapshot.loop })
    }
    useStore.setState({
      playback: before.playback,
      currentTime: before.currentTime,
      globalTime: before.globalTime,
      objectAnimPlaying: before.objectAnimPlaying,
      objectAnimTime: before.objectAnimTime,
    })
    requestRender()
  }
}

// True if the browser can record the canvas to a video.
export function canRecordVideo() {
  if (webCodecsAvailable()) return true
  return typeof MediaRecorder !== 'undefined' && !!state.renderer?.domElement?.captureStream
}

// Briefly match a shot PREVIEW to the recording's shape (not its pixel count)
// so framing is what the video will show. No-op when the shape follows the viewport.
export function beginPreviewFraming() {
  const s = useStore.getState()
  if (!state.renderer || state.outputOverride || s.exportAspect === 'viewport') return () => {}
  const size = computeOutputSize({
    resolution: '720p',
    aspect: s.exportAspect,
    viewportW: 1,
    viewportH: 1,
    maxSide: getMaxOutputSide(),
  })
  return applyOutputSize(size.width, size.height)
}

// Start recording the live canvas using the Export panel's video settings
// (resolution, aspect, frame rate, quality, container). Resolves to details of
// what is being recorded, or null if unsupported / it could not start.
//
// Both MP4 (H.264) and WebM (VP9/VP8) are encoded with WebCodecs + a muxer, so
// every frame carries an explicit timestamp and the file has a real duration
// and seek index. MediaRecorder (wall-clock timestamps, no duration, ends up
// truncated or frozen when the encoder stalls) is only the last resort for
// browsers without WebCodecs. The encoder is warmed up here, before playback
// starts, so the opening frames aren't lost to encoder start-up.
// Call beginRecordingClock() the moment playback starts.
// `duration` (seconds of animation) and `speed` say which part of the scene's sound the video needs.
export async function startRecording({ duration = 0, speed = 1 } = {}) {
  if (state.recorder || state.videoCapture || state.recorderStarting || state.outputOverride) return null
  const s = useStore.getState()
  const wantMp4 = s.exportVideoFormat === 'mp4'
  const canWebCodecs = webCodecsAvailable()
  if (!canWebCodecs && !canRecordVideo()) return null
  state.recorderStarting = true
  try {
    const fps = normalizeVideoFps(s.exportVideoFps)
    const size = previewOutputSize('video')
    const fixed = s.exportVideoResolution !== 'viewport' || s.exportAspect !== 'viewport'
    const restore = fixed ? applyOutputSize(size.width, size.height) : () => {}
    renderOnce() // give the stream a correctly-sized first frame
    const canvas = state.renderer.domElement
    const width = canvas.width - (canvas.width % 2) // encoders need even sizes
    const height = canvas.height - (canvas.height % 2)
    const bitrate = videoBitrate({ width, height, fps, quality: s.exportVideoQuality })
    const info = { width, height, fps, bitrate, clamped: size.clamped, fellBack: false, ext: 'webm', soundFailed: false }
    const wantsSound = audioInShot(s.audioTrack, duration)

    if (canWebCodecs) {
      // Requested container first; if the browser can't encode it, the other one
      // (MP4 → WebM) before giving up on WebCodecs altogether.
      const order = wantMp4 ? ['mp4', 'webm'] : ['webm']
      for (const container of order) {
        try {
          const config = await findVideoConfig(container, { width, height, fps, bitrate })
          if (!config) continue
          // Literal specifiers: Vite can only bundle (and chunk) a dynamic import it can read.
          const muxerLib = container === 'mp4' ? await import('mp4-muxer') : await import('webm-muxer')
          // A video without its sound is still worth having, so a failure here is reported, not fatal.
          let audio = null
          if (wantsSound) {
            try {
              audio = await encodeShotAudio(container, { duration, speed })
            } catch (err) {
              console.warn('The sound could not be added to the video:', err)
            }
          }
          const capture = new VideoCapture({
            audio,
            canvas,
            width,
            height,
            fps,
            config,
            container,
            Muxer: muxerLib.Muxer,
            ArrayBufferTarget: muxerLib.ArrayBufferTarget,
            manualStart: true, // timestamps start when playback does (beginRecordingClock)
          })
          state.videoCapture = capture
          state.recordingFrameInterval = 1000 / fps
          state.lastRecordingFrameAt = -Infinity
          state.recordingMeta = { ext: container, blobType: capture.mime, restore }
          await capture.warmUp(() => renderOnce()) // pay the encoder's start-up cost now
          if (capture.error) throw capture.error
          return { ...info, ext: container, fellBack: wantMp4 && container !== 'mp4', soundFailed: wantsSound && !audio }
        } catch (err) {
          console.warn(`WebCodecs ${container} recording failed, trying the next option:`, err)
          state.videoCapture?.cancel()
          state.videoCapture = null
          state.recordingMeta = null
        }
      }
    }

    // MediaRecorder path (WebM, or MP4 unavailable → WebM).
    if (!canRecordVideo()) {
      restore()
      return null
    }
    const format = pickVideoFormat('webm', (t) => MediaRecorder.isTypeSupported(t))
    let recorder = null
    let stream = null
    let liveSound = null
    const restoreAll = () => {
      liveSound?.stop()
      restore()
    }
    try {
      stream = canvas.captureStream(fps)
      liveSound = wantsSound ? liveAudioStream() : null
      if (liveSound?.track) {
        stream.addTrack(liveSound.track)
        format.mimeType = 'video/webm' // the exact type names a video codec only, which would refuse a sound track
      }
      const attempts = [
        { mimeType: format.mimeType || undefined, videoBitsPerSecond: bitrate },
        { mimeType: format.mimeType || undefined },
        undefined,
      ]
      for (const options of attempts) {
        try {
          recorder = new MediaRecorder(stream, options)
          break
        } catch {
          recorder = null
        }
      }
      if (!recorder) throw new Error('MediaRecorder could not be created')
    } catch {
      stream?.getTracks().forEach((track) => track.stop())
      restoreAll()
      return null
    }
    state.recordedChunks = []
    recorder.ondataavailable = (e) => {
      if (e.data && e.data.size) state.recordedChunks.push(e.data)
    }
    try {
      recorder.start(1000) // flush a chunk every second so long recordings don't sit in one buffer
    } catch {
      stream.getTracks().forEach((track) => track.stop())
      restoreAll()
      return null
    }
    state.recorder = recorder
    state.recordingFrameInterval = 1000 / fps
    state.lastRecordingFrameAt = -Infinity
    state.recordingMeta = { ext: 'webm', blobType: format.blobType, restore: restoreAll, startedAt: performance.now() } // startedAt re-anchored by beginRecordingClock()
    return { ...info, ext: 'webm', fellBack: wantMp4, soundFailed: wantsSound && !liveSound?.track }
  } finally {
    state.recorderStarting = false
  }
}

// Playback has just started: frame timestamps are measured from this moment.
export function beginRecordingClock() {
  const now = performance.now()
  state.videoCapture?.begin(now)
  if (state.recordingMeta && state.recorder) state.recordingMeta.startedAt = now
}

// Stop recording and download the video. Resolves { ok, error? } once the file
// has been written (MP4 needs a moment to flush the encoder).
export async function stopRecordingAndDownload(name = 'animation') {
  const meta = state.recordingMeta || { ext: 'webm', blobType: 'video/webm', restore: () => {} }
  const capture = state.videoCapture
  if (capture) {
    state.videoCapture = null
    state.recordingMeta = null
    state.recordingFrameInterval = 0
    state.lastRecordingFrameAt = -Infinity
    capture.stopCapturing(typeof performance !== 'undefined' ? performance.now() : 0) // last frame, at recording size
    meta.restore()
    requestRender()
    try {
      const blob = await capture.finish()
      downloadBlob(blob, `${name}_${timestamp()}.${capture.ext}`)
      return { ok: true, dropped: capture.dropped }
    } catch (error) {
      return { ok: false, error }
    }
  }
  const recorder = state.recorder
  if (!recorder) return { ok: false }
  return new Promise((resolve) => {
    const stoppedAt = performance.now()
    recorder.onstop = async () => {
      let blob = new Blob(state.recordedChunks, { type: meta.blobType })
      state.recordedChunks = []
      meta.restore()
      requestRender()
      if (meta.ext === 'webm' && meta.startedAt != null) {
        // MediaRecorder writes WebM with no duration, so players show no scrub
        // bar. Writing the duration into the header fixes that. (Never fails:
        // on anything unexpected it hands back the original file.)
        try {
          const { default: fixWebmDuration } = await import('fix-webm-duration')
          blob = await fixWebmDuration(blob, Math.max(1, Math.round(stoppedAt - meta.startedAt)), { logger: false })
        } catch {
          // keep the unpatched file
        }
      }
      downloadBlob(blob, `${name}_${timestamp()}.${meta.ext}`)
      resolve({ ok: true })
    }
    state.recorder = null
    state.recordingMeta = null
    state.recordingFrameInterval = 0
    state.lastRecordingFrameAt = -Infinity
    recorder.stop()
  })
}

// Enter fullscreen on the viewport (Esc exits — browser default).
export function enterFullscreen() {
  // The itch.io embed owns fullscreen and may reject the app's request while
  // trying to lock orientation.
  if (window.self !== window.top) return
  const el = state.container && state.container.parentElement
  if (!el || !el.requestFullscreen) return
  // Fullscreen and orientation locking are optional and can be rejected by
  // embedded browsers such as itch.io's game frame.
  el.requestFullscreen().catch(() => {})
}

// ---------------------------------------------------------------------------
// Scene save / load (layout: character + object transforms + current pose)
// ---------------------------------------------------------------------------

// Capture where the orbit camera is currently looking from — position, orbit
// target and FOV — so a save can restore the exact view instead of leaving it
// wherever it happened to be (e.g. framed for a since-resized character).
// Zoom done via OrbitControls scroll is a dolly (camera moves along its view
// direction), so `position` alone already captures it; no separate zoom field
// needed.
// atRest: the view as it will be with the animation stopped. A project opens stopped, so one saved part-way while the
// view is following the character must not open looking at where the character had got to.
export function getViewportCameraData({ atRest = false } = {}) {
  if (!state.camera || !state.controls) return null
  const back = atRest ? followedSinceRest() : new THREE.Vector3()
  return {
    position: state.camera.position.clone().sub(back).toArray(),
    target: state.controls.target.clone().sub(back).toArray(),
    fov: state.camera.fov,
  }
}

// Restore a previously captured viewport camera. Called AFTER models/objects
// are loaded (which auto-frame the camera to fit) so this has the final say —
// otherwise a saved "zoomed in on tiny character" view would get overwritten
// by the auto-frame's own guess.
export function applyViewportCameraData(data) {
  if (!data || !state.camera || !state.controls) return
  if (Array.isArray(data.position)) state.camera.position.fromArray(data.position)
  if (Array.isArray(data.target)) state.controls.target.fromArray(data.target)
  if (typeof data.fov === 'number') state.camera.fov = data.fov
  state.camera.updateProjectionMatrix()
  state.controls.update()
  requestRender()
}

// Capture the placement of the character and every prop, plus the current pose.
// NOTE: this stores TRANSFORMS, not geometry — reload the same files, then Load
// scene to restore where everything sat.
export function getSceneData() {
  const data = {
    format: 'scene-v1',
    objects: getObjectsData(),
    cameras: getCamerasData(),
    lights: getLightsData(),
    viewportCamera: getViewportCameraData({ atRest: true }),
  }
  if (state.currentModel) {
    const root = state.currentModel.root
    const home = getHomePlacement()
    data.character = {
      name: state.currentModel.info.name,
      position: home ? home.pos : root.position.toArray(),
      quaternion: home ? home.quat : root.quaternion.toArray(),
      scale: root.scale.toArray(),
      meshSymmetry: getSymmetryData(state.currentModel),
      partRigs: getPartRigData(state.currentModel),
      partRigBodyFollow: useStore.getState().partRigBodyFollow,
      faceRig: getFaceRigData(state.currentModel),
      pose: getPose(),
      meshEdits: getMeshEditsData(),
    }
  }
  return data
}

// Apply a saved scene layout to what's currently loaded (matched by name).
export function applySceneData(json) {
  if (!json || json.format !== 'scene-v1') {
    throw new Error('Not a valid scene file (expected format "scene-v1").')
  }
  if (json.character && state.currentModel) {
    const root = state.currentModel.root
    const model = state.currentModel
    const c = json.character
    if (c.position) root.position.fromArray(c.position)
    if (c.quaternion) root.quaternion.fromArray(c.quaternion)
    if (c.scale) root.scale.fromArray(c.scale)
    // Bones added to hair / capes / hoods come back first: the saved pose, dangle chains and IK pins may name them.
    // Mirrored / symmetrised parts come back first, so bones added afterwards were planned on the right surface.
    if (c.meshSymmetry && c.meshSymmetry.length) restoreSymmetry(model, c.meshSymmetry)
    if (c.partRigs && c.partRigs.length) {
      const skipped = []
      restorePartRigs(model, c.partRigs, { onSkip: (entry) => skipped.push(entry) })
      if (skipped.length) useStore.getState().setLoadNotice(formatPartRigRestoreNotice(skipped))
    }
    useStore.getState().setPartRigBodyFollow(!!c.partRigBodyFollow)
    setPartRigBodyFollow(model, !!c.partRigBodyFollow)
    // Face Rigger shape keys come back before the pose (they are built at the rest pose).
    if (c.faceRig) {
      const reason = restoreFaceRig(model, c.faceRig)
      if (reason) useStore.getState().setLoadNotice(`Could not restore the face rig (${reason}).`)
    }
    if (c.pose) {
      try {
        applyPose(c.pose)
      } catch {
        /* pose from a different rig — skip */
      }
    }
    applyMeshEditsData(c.meshEdits)
  }
  applyObjectsData(json.objects, getBoneByName)
  // Sync the store's per-object attachment flag (drives the panel's dropdown)
  // now that objects.js has resolved/applied whatever attachment was saved.
  {
    const st = useStore.getState()
    for (const so of st.sceneObjects) {
      const att = getObjectAttachment(so.id)
      st.setObjectAttachment(so.id, att ? att.boneName : null)
    }
  }
  if (Array.isArray(json.cameras)) {
    clearCameras()
    const metas = applyCamerasData(json.cameras)
    useStore.setState({ sceneCameras: metas, selectedCameraId: null, viewCameraId: null, cameraAttachments: {} })
    reapplyCameraAttachments(json.cameras, metas)
  }
  if (Array.isArray(json.lights)) {
    clearLights()
    const metas = applyLightsData(json.lights)
    useStore.setState({ sceneLights: metas, selectedLightId: null, lightAttachments: {} })
    reapplyLightAttachments(json.lights, metas)
  }
  if (json.viewportCamera) applyViewportCameraData(json.viewportCamera)
  requestRender()
}

function formatPartRigRestoreNotice(skipped) {
  const items = skipped.slice(0, 3).map(({ label, reason }) => `${label} (${reason})`)
  const more = skipped.length > items.length ? ` and ${skipped.length - items.length} more` : ''
  return `Could not restore added-bone rigs: ${items.join(', ')}${more}.`
}

// ---------------------------------------------------------------------------
// Full project save / load (model + props + images + pose seq + style settings)
//
// Unlike the transforms-only scene file above, this captures the actual source
// FILE BLOBS so a whole session can be restored. The record is stored in
// IndexedDB by ProjectPanel; here we only build and apply the data.
// ---------------------------------------------------------------------------

// The style settings we persist (a subset of the store that isn't derivable).
// Deliberately excludes anything per-character (mesh overrides, pose, anim) —
// those live inside each entry of the `characters` array instead.
function collectSettings() {
  const s = useStore.getState()
  return {
    mode: s.mode, // Object / Pose / Mesh: a project reopens in the mode it was saved in
    materialMode: s.materialMode,
    toonSteps: s.toonSteps,
    lowPolyDetail: s.lowPolyDetail,
    paintStrength: s.paintStrength,
    paintSize: s.paintSize,
    colorGrading: s.colorGrading,
    materialLook: s.materialLook,
    ambientOcclusionStrength: s.ambientOcclusionStrength,
    backlightColor: s.backlightColor,
    backlightFalloff: s.backlightFalloff,
    lightLinks: s.lightLinks,
    rimLightColor: s.rimLightColor,
    rimSideOnly: s.rimSideOnly,
    rimSoftEnabled: s.rimSoftEnabled,
    rimSoftIntensity: s.rimSoftIntensity,
    rimSoftWidth: s.rimSoftWidth,
    rimHardEnabled: s.rimHardEnabled,
    rimHardIntensity: s.rimHardIntensity,
    rimHardWidth: s.rimHardWidth,
    skinGlow: s.skinGlow,
    rimFollowLight: s.rimFollowLight,
    // Save the light's position in the list, not its runtime id — ids aren't
    // stable across a reload (see the restore-side comment near applyLightsData).
    rimFollowLightIndex: (() => {
      const idx = s.sceneLights.findIndex((lt) => lt.id === s.rimFollowLightId)
      return idx < 0 ? null : idx
    })(),
    lightIntensity: s.lightIntensity,
    lightAzimuth: s.lightAzimuth,
    lightElevation: s.lightElevation,
    defaultLightingEnabled: s.defaultLightingEnabled,
    envLightingEnabled: s.envLightingEnabled,
    envLightingIntensity: s.envLightingIntensity,
    toneMapping: s.toneMapping,
    outlineEnabled: s.outlineEnabled,
    outlineWidth: s.outlineWidth,
    outlineColor: s.outlineColor,
    outlineOpacity: s.outlineOpacity,
    softenEnabled: s.softenEnabled,
    softenAmount: s.softenAmount,
    showGrid: s.showGrid,
    showGround: s.showGround,
    limbLimits: s.limbLimits,
    lockHipMovement: s.lockHipMovement,
    hipMovementMode: s.hipMovementMode,
    solidBackground: s.solidBackground,
    backgroundColor: s.backgroundColor,
    shadows: s.shadows,
    night: s.night,
    performanceMode: s.performanceMode,
    performanceBackgroundObjects: s.performanceBackgroundObjects,
    performanceLowPoly: s.performanceLowPoly,
    performanceResolution: s.performanceResolution,
    performanceEffects: s.performanceEffects,
    autoDecimate: s.autoDecimate,
    animFps: s.animFps,
    animDuration: s.animDuration,
    boneViewMode: s.boneViewMode, // 'bones' or 'parts' — which Pose overlay was showing
    mainCameraFollows: s.mainCameraFollows,
    stopAtFirstClipEnd: s.stopAtFirstClipEnd, // Play all / preview / export end when the first clip ends
  }
}

// Per-mesh overrides are keyed by mesh uuid, but uuids are regenerated every
// time the same file is reloaded. Remap to the mesh's INDEX so it survives a
// save→reload round-trip (index order is stable for the same file).
function meshOverridesByIndexFor(model, overridesByUuid) {
  const meshes = (model && model.info.meshes) || []
  const uuidToIndex = new Map(meshes.map((mesh, i) => [mesh.uuid, i]))
  const byIndex = {}
  for (const [uuid, ov] of Object.entries(overridesByUuid || {})) {
    const idx = uuidToIndex.get(uuid)
    if (idx != null) byIndex[idx] = ov
  }
  return byIndex
}

function meshOverridesFromIndex(model, byIndex) {
  const meshes = (model && model.info.meshes) || []
  const out = {}
  for (const [idx, ov] of Object.entries(byIndex || {})) {
    const mesh = meshes[Number(idx)]
    if (mesh) out[mesh.uuid] = ov
  }
  return out
}

// Build a complete, serializable-to-IndexedDB project record. Captures EVERY
// loaded character (not just the active one), each read where it stands: nothing is selected, switched or redrawn,
// so crash recovery can do this while someone is working.
// IK pin markers attached to an object are saved as that object's position in the scene list (ids
// don't survive a reload); the transform is already relative to the object.
export function ikPinsForSave(pins) {
  const objects = useStore.getState().sceneObjects
  return (pins || []).map((pin) => {
    const { attachObjectId, ...rest } = pin
    const idx = attachObjectId != null ? objects.findIndex((o) => o.id === attachObjectId) : -1
    return { ...rest, attachedObjectIndex: idx >= 0 ? idx : null }
  })
}

export function ikPinsFromSave(saved, objects = useStore.getState().sceneObjects) {
  return (saved || []).map((pin) => {
    const { attachedObjectIndex, ...rest } = pin
    const target = attachedObjectIndex != null ? objects[attachedObjectIndex] : null
    return { ...rest, attachObjectId: target ? target.id : null }
  })
}

export function getProjectData() {
  const s = useStore.getState()
  const characters = []

  for (const id of s.characterOrder) {
    const model = state.characters.get(id)
    if (!model || !model.file) continue

    const live = id === state.activeCharacterId ? s : s.characters[id] || {}
    const home = getHomePlacement(id)

    characters.push({
      id,
      // the name shown in the Objects list (it can have been renamed; the file name is not it)
      name: s.sceneObjects.find((o) => o.id === id)?.name,
      fileName: model.file.name,
      blob: model.file,
      transform: {
        // the home placement, not wherever the frame on screen has put the character
        position: home ? home.pos : model.root.position.toArray(),
        quaternion: home ? home.quat : model.root.quaternion.toArray(),
        scale: model.root.scale.toArray(),
      },
      pose: getPoseOfModel(model),
      meshEdits: getMeshEditsForMeshes(model.meshes),
      meshOverridesByIndex: meshOverridesByIndexFor(model, live.meshOverrides),
      hidden: !model.root.visible || undefined,
      nightImmune: isNightImmune(model) || undefined,
      shadowImmune: isShadowImmune(model) || undefined,
      rimImmune: isRimImmune(model) || undefined,
      animData: live.animData,
      // BVH imports, ragdoll bakes, combined/trimmed clips — anything NOT
      // baked into the model file itself, so it isn't lost on reload.
      importedClips: getImportedClipsData(id),
      importedClipNames: live.importedClipNames,
      activeClipName: live.activeClipName,
      playbackSource: live.playbackSource,
      meshSymmetry: getSymmetryData(model),
      partRigs: getPartRigData(model),
      partRigBodyFollow: live.partRigBodyFollow,
      limbsFollowBody: live.limbsFollowBody || undefined,
      faceRig: getFaceRigData(model),
      dangleEnabled: live.dangleEnabled,
      dangleChains: live.dangleChains,
      ikEnabled: live.ikEnabled,
      ikPins: ikPinsForSave(live.ikPins),
      flattenerEnabled: live.flattenerEnabled,
      flatteners: live.flatteners,
      isActive: id === state.activeCharacterId,
    })
  }

  return {
    format: 'project-v2',
    settings: collectSettings(),
    characters,
    objects: getObjectsForSave(s.meshOverrides),
    objectAnimData: s.objectAnimData,
    objectAttachmentData: s.objectAttachmentData,
    objectAnimDuration: s.objectAnimDuration,
    audio: audioTrackForSave(),
    cameras: getCamerasData(),
    lights: getLightsData(),
    // The orbit view itself (position/target/fov) — restored last in
    // applyProjectData, after character loads have done their own
    // auto-framing, so a project reloads looking exactly like it did when
    // saved instead of re-framed for whatever size the character loaded at.
    viewportCamera: getViewportCameraData({ atRest: true }),
  }
}

// Tear down everything currently in the scene — every character, every prop/
// image, every camera and light — back to a blank session. Shared by
// applyProjectData's "load a project" reset and the sidebar's "Clear" button
// (New Project), so there's exactly one place that has to remember every
// piece of state a full reset needs to touch.
export function clearProjectScene() {
  const store = useStore.getState()
  stopObjectAnimation()
  store.clearObjectAnimation()
  store.setObjectAnimDuration(2)
  restoreAudioTrack(null)
  for (const id of store.sceneObjects.filter((o) => !o.isCharacter).map((o) => o.id)) {
    removeObjectById(id, false)
  }
  setViewCameraById(null)
  clearCameras()
  useStore.setState({ sceneCameras: [], selectedCameraId: null, viewCameraId: null })
  clearLights()
  useStore.setState({ sceneLights: [], selectedLightId: null })
  disposeCurrentModel()
  // A blank project starts with a blank undo history too.
  clearUndoHistory()
  runWithoutHistoryCapture(() => useStore.setState({ stopAtFirstClipEnd: false, mainCameraFollows: false, materialLook: { ...TEXTURE_LOOK_DEFAULT } })) // per-project settings
  markProjectClean() // a blank project has nothing to lose
  requestRender() // draws the empty scene, which also lets the shadow map go (see syncKeyShadowAllocation)
  trimMemory(state.renderer)
}

// Explosions that came with those props: point them at the characters and props they blew up, as they are known now.
function reconnectDebris(restoredObjects, characterIds) {
  const keys = new Map(restoredObjects.map((r) => [r.obj.animationKey, r.animationKey]))
  for (const { obj, id } of restoredObjects) {
    const debris = obj.debris && useStore.getState().sceneObjects.find((item) => item.id === id)?.debris
    if (debris) setObjectDebrisById(id, remapDebris(debris, characterIds, keys))
  }
}

// Props that were attached to another prop: once every prop exists, re-parent them (their saved transform is
// already relative to the parent) and put that transform back. `restoredObjects` come from restoreObjectRecord;
// parents are found by the SAVED animation key (obj.animationKey), whatever key each prop ended up with.
function reattachRestoredObjectParents(restoredObjects) {
  const idByKey = new Map(restoredObjects.filter((r) => r.obj.animationKey).map((r) => [r.obj.animationKey, r.id]))
  for (const { obj, id } of restoredObjects) {
    const parentId = obj.attachedToKey ? idByKey.get(obj.attachedToKey) : null
    if (parentId == null) continue
    if (attachObjectToObject(id, parentId, { keepLocal: true })) setObjectTransform(id, obj.transform)
  }
}

// Rebuild ONE saved prop / image from its project record: the file, then its name, bone attachment, transform,
// visibility, per-part overrides and look settings. `animationKey` is the prop's keyframe-track key: omitted, the
// prop gets a fresh one (an import, where the saved key could already belong to a prop in this project).
// Shared by opening a project and by importing one. Returns { obj, id, animationKey }.
async function restoreObjectRecord(obj, { animationKey = obj.animationKey, attachTo = null } = {}) {
  const file = obj.blob ? new File([obj.blob], obj.fileName) : null
  const meta = obj.kind === 'particles'
    ? addParticleEffect(obj.particles, { name: obj.name, animationKey })
    : obj.kind === 'image'
    ? await addImageFile(file, { animationKey })
    : await addObjectFile(file, { animationKey })
  // The list shows the name it was saved under (it may have been renamed), not the file's.
  if (obj.name && obj.name !== meta.name) renameObjectById(meta.id, obj.name)
  // Re-attach to its bone (if any) BEFORE applying the saved transform —
  // attaching reparents-and-preserves-current-world-position, which we
  // then immediately overwrite with the saved (already bone-local) TRS.
  if (obj.attachedBoneName) {
    // a prop worn on a bone goes onto the character named by `attachTo` (an import), else the active one
    const wearer = attachTo && state.characters.has(attachTo) ? attachTo : null
    const previous = state.activeCharacterId
    if (wearer && wearer !== previous) setActiveCharacter(wearer)
    setObjectAttachmentById(meta.id, obj.attachedBoneName)
    if (wearer && wearer !== previous) setActiveCharacter(previous)
  }
  setObjectTransform(meta.id, obj.transform)
  setObjectVisibleById(meta.id, obj.visible !== false, false)
  if (obj.debris) setObjectDebrisById(meta.id, obj.debris)
  // Restore this prop's per-part (mesh) overrides — saved keyed by mesh
  // INDEX (see objectMeshOverridesByIndex in objects.js), remapped here
  // onto whatever fresh uuids this load just gave its meshes.
  if (obj.meshOverridesByIndex) {
    const meshes = getObjectMeshesById(meta.id)
    const patch = {}
    for (const [idx, ov] of Object.entries(obj.meshOverridesByIndex)) {
      const mesh = meshes[Number(idx)]
      if (mesh) patch[mesh.uuid] = ov
    }
    if (Object.keys(patch).length) {
      useStore.setState((s2) => ({ meshOverrides: { ...s2.meshOverrides, ...patch } }))
    }
  }
  // Parts of this prop that were moved with the gizmo (saved by mesh index).
  if (obj.meshEdits) applyMeshEditsToMeshes(getObjectMeshesById(meta.id), obj.meshEdits)
  if (obj.kind !== 'image' && obj.kind !== 'particles') {
    // 'lit' is the old (pre-styles) save field: false meant "flat/unlit".
    // Map it onto the new style system so older project files still work.
    const style = obj.style || (obj.lit === false ? 'unlit' : 'auto')
    if (style !== 'auto') setObjectStyleById(meta.id, style, false)
    // 'off' / 'on' (or an older save's true) are the person's own choice; anything else follows the style
    if (obj.outline === 'off') setObjectOutlineById(meta.id, false, false)
    else if (obj.outline === 'on' || obj.outline === true) setObjectOutlineById(meta.id, true, false)
    if (obj.castShadow === false) setObjectCastShadowById(meta.id, false, false)
    if (obj.nightImmune) setObjectNightImmuneById(meta.id, true, false)
    if (obj.shadowImmune) setObjectShadowImmuneById(meta.id, true, false)
    if (obj.rimImmune) setObjectRimImmuneById(meta.id, true, false)
  }
  return { obj, id: meta.id, animationKey: meta.animationKey }
}

// Rebuild ONE saved character from its project record: the model, then everything saved with it (transform,
// pose, mesh edits and overrides, clips, Add bones rigs, dangle / IK / Flattener settings). Shared by opening a
// project and by importing one into the current project. Returns the new character's id; it is left active.
async function restoreCharacterRecord(c, { addNew, legacyAnimData = null, skippedPartRigs, pendingIk }) {
  await loadModelFile(new File([c.blob], c.fileName), { addNew })
  const id = state.activeCharacterId // whatever we just loaded is now active
  const model = state.characters.get(id)
  if (c.name) renameObjectById(id, c.name)

  if (c.transform) {
    model.root.position.fromArray(c.transform.position)
    model.root.quaternion.fromArray(c.transform.quaternion)
    model.root.scale.fromArray(c.transform.scale)
  }
  if (c.meshSymmetry?.length) restoreSymmetry(model, c.meshSymmetry)
  if (c.partRigs?.length) {
    restorePartRigs(model, c.partRigs, {
      onSkip: (entry) => skippedPartRigs.push({ ...entry, characterName: c.name || model.info.name }),
    })
  }
  // Face Rigger shape keys: rebuilt from the saved markers, at the rest pose, before the saved pose goes on.
  if (c.faceRig) {
    const reason = restoreFaceRig(model, c.faceRig)
    if (reason) useStore.getState().setLoadNotice(`Could not restore the face rig of ${c.name || model.info.name} (${reason}).`)
  }
  if (c.pose) {
    try {
      applyPose(c.pose)
    } catch {
      /* pose from a different rig — skip */
    }
  }
  applyMeshEditsData(c.meshEdits)
  if (c.hidden) setObjectVisibleById(id, false, false)
  if (c.nightImmune) setObjectNightImmuneById(id, true, false)
  if (c.shadowImmune) setObjectShadowImmuneById(id, true, false)
  if (c.rimImmune) setObjectRimImmuneById(id, true, false)
  if (c.meshOverridesByIndex) {
    useStore.setState({ meshOverrides: meshOverridesFromIndex(model, c.meshOverridesByIndex) })
  }
  // project-v1 saves (from before multi-character support) may have kept
  // the keyframe data at the top level (record.animData) instead of on
  // the character record itself — fall back to that so genuinely old save
  // files don't lose their animation, without touching the normal (v2,
  // per-character) path above.
  if (c.animData) useStore.setState({ animData: c.animData })
  else if (legacyAnimData) {
    useStore.setState({ animData: legacyAnimData })
  }
  // Restore any imported/generated clips (BVH, ragdoll bakes, combined/
  // trimmed) — these live on the model's mixer entry, not in animData, so
  // they need their own restore step — then bring back which clip/tab was
  // selected so the panel looks exactly like it did when saved.
  setLimbsFollowBody(id, !!c.limbsFollowBody)
  const restoredClips = restoreImportedClips(id, c.importedClips)
  // Legacy selection looked up baked clips first, before their names were deduplicated.
  const activeImportedClip = !(model.originalClipNames || model.info.clipNames).includes(c.activeClipName)
    ? restoredClips.find((clip) => clip.originalName === c.activeClipName)
    : null
  const restoredClipName = activeImportedClip?.name ?? c.activeClipName ?? null
  useStore.setState({
    importedClipNames: restoredClips.map((clip) => clip.name),
    activeClipName: restoredClipName,
    playbackSource: c.playbackSource || 'edit',
    // The transport (Play button, scrubber) reads the clip's length from the store, so a reloaded project must
    // restore it too; left at 0 the Play button stays disabled until something else (Play all) arms the clip.
    ...(c.playbackSource === 'clip' && restoredClipName ? { duration: getCharacterClipDuration(id, restoredClipName) } : {}),
    dangleEnabled: c.dangleEnabled ?? true,
    dangleChains: c.dangleChains || [],
    partRigBodyFollow: !!c.partRigBodyFollow,
    limbsFollowBody: !!c.limbsFollowBody,
    ikEnabled: c.ikEnabled ?? true,
    ikPins: [],
    flattenerEnabled: c.flattenerEnabled ?? true,
    flatteners: c.flatteners || [],
  })
  setFlattenerConfig(id, model, c.flattenerEnabled ?? true, c.flatteners || [])
  setDangleConfig(id, model, c.dangleEnabled ?? true, c.dangleChains || [])
  setPartRigBodyFollow(model, !!c.partRigBodyFollow)
  pendingIk.push({ id, model, enabled: c.ikEnabled ?? true, saved: c.ikPins || [] })
  return id
}

// Restore a project record: tear down the current session, then rebuild every
// character, props/images, style settings and pose sequence from the saved
// blobs. Async — models are re-parsed from their blobs.
export async function applyProjectData(record) {
  const endLoad = beginProjectLoad()
  try {
    return await applyProjectDataNow(record)
  } finally {
    endLoad()
  }
}

async function applyProjectDataNow(record) {
  if (!record || (record.format !== 'project-v1' && record.format !== 'project-v2')) {
    throw new Error('Not a valid saved project.')
  }
  const store = useStore.getState()

  // 1. Clear the current props/images, cameras and every character.
  clearProjectScene()


  const pendingIk = [] // each character's saved IK pins, applied once the objects exist (step 4d)

  // 2. Load every saved character. Older (project-v1) saves have a single
  // `record.character` instead of a `record.characters` array — normalise.
  const characterRecords = record.format === 'project-v1'
    ? (record.character ? [record.character] : [])
    : record.characters || []

  // The import policy must be in place before the saved model blobs are
  // parsed; the rest of the saved settings can safely be restored afterward.
  if (record.settings?.autoDecimate !== undefined) {
    useStore.setState({ autoDecimate: record.settings.autoDecimate })
  }
  if (record.settings?.performanceMode !== undefined) {
    useStore.setState({ performanceMode: record.settings.performanceMode })
  }
  if (record.settings?.performanceBackgroundObjects !== undefined) {
    useStore.setState({ performanceBackgroundObjects: record.settings.performanceBackgroundObjects })
  }
  if (record.settings?.performanceLowPoly !== undefined) {
    useStore.setState({ performanceLowPoly: record.settings.performanceLowPoly })
  }
  if (record.settings?.performanceResolution !== undefined) {
    useStore.setState({ performanceResolution: record.settings.performanceResolution })
  }
  if (record.settings?.performanceEffects !== undefined) {
    useStore.setState({ performanceEffects: record.settings.performanceEffects })
  }

  let activeIdToRestore = null
  const newCharacterIds = new Map() // saved id -> id here
  const skippedPartRigs = []
  for (let i = 0; i < characterRecords.length; i++) {
    const c = characterRecords[i]
    if (!c.blob) continue
    // The first character replaces the (already-empty) active slot; every
    // subsequent one is added alongside it as its own character.
    const id = await restoreCharacterRecord(c, { addNew: i > 0, legacyAnimData: record.format === 'project-v1' ? record.animData : null, skippedPartRigs, pendingIk })
    newCharacterIds.set(c.id, id)
    if (c.isActive || (record.format === 'project-v1' && i === 0)) activeIdToRestore = id
  }
  if (skippedPartRigs.length) {
    const byRig = skippedPartRigs.map((entry) => ({
      ...entry,
      label: `${entry.characterName}: ${entry.label}`,
    }))
    useStore.getState().setLoadNotice(formatPartRigRestoreNotice(byRig))
  }
  if (activeIdToRestore) setActiveCharacter(activeIdToRestore)

  // 3. Apply saved settings (AFTER the loads, which would otherwise reset them).
  const st = record.settings || {}
  // Legacy project-v1 saves kept mesh overrides at the top level of settings —
  // they already landed on the single character above via c.meshOverridesByIndex
  // in the branch above only for v2; handle the v1 shape here too.
  if (record.format === 'project-v1' && st.meshOverridesByIndex && state.currentModel) {
    useStore.setState({
      meshOverrides: meshOverridesFromIndex(state.currentModel, st.meshOverridesByIndex),
    })
  }
  const patch = {}
  for (const k of [
    'materialMode', 'toonSteps', 'lowPolyDetail', 'paintStrength', 'paintSize', 'colorGrading', 'materialLook',
    'ambientOcclusionStrength', 'backlightColor', 'backlightFalloff', 'lightLinks',
    'rimLightColor', 'rimSideOnly',
    'rimSoftEnabled', 'rimSoftIntensity', 'rimSoftWidth',
    'rimHardEnabled', 'rimHardIntensity', 'rimHardWidth', 'skinGlow',
    'lightIntensity', 'lightAzimuth', 'lightElevation', 'defaultLightingEnabled',
    'envLightingEnabled', 'envLightingIntensity', 'toneMapping',
    'outlineEnabled', 'outlineWidth', 'outlineColor', 'outlineOpacity', 'softenEnabled', 'softenAmount',
    'showGrid', 'showGround', 'limbLimits', 'lockHipMovement', 'hipMovementMode', 'solidBackground', 'backgroundColor', 'autoDecimate',
    'animFps', 'animDuration', 'boneViewMode',
  ]) {
    if (st[k] !== undefined) patch[k] = st[k]
  }
  // Shadows: new projects carry a `shadows` object; projects saved by the old shadow system
  // carry loose showShadow / shadowSoftness / ... fields, converted here. A project that says
  // nothing about shadows leaves the current setup alone.
  // Night mode is per project: one that never used it opens in daylight.
  patch.night = normalizeNight(st.night)
  const loadedShadows = shadowsFromProject(st, useStore.getState().shadows)
  if (loadedShadows) patch.shadows = loadedShadows
  // Per-project: a save from before this existed (or a project that never
  // turned it on) opens with it OFF, rather than inheriting the last project's.
  patch.stopAtFirstClipEnd = st.stopAtFirstClipEnd === true
  patch.mainCameraFollows = st.mainCameraFollows === true
  // The material look is per project too: one that never set it opens with the model's own materials.
  patch.materialLook = normalizeMaterialLook(st.materialLook)
  useStore.setState(patch) // Viewport effects push these into the scene reactively
  // Apply saved shared style settings immediately to every loaded character;
  // the active-character UI effect alone would leave inactive models behind.
  applyModelMaterials()

  // 4. Re-add props/images in order, restoring transform + visibility.
  const restoredObjects = []
  for (const obj of record.objects || []) {
    if (!obj.blob && obj.kind !== 'particles') continue
    restoredObjects.push(await restoreObjectRecord(obj))
  }

  reattachRestoredObjectParents(restoredObjects)
  reconnectDebris(restoredObjects, newCharacterIds)

  const objectAnimData = record.objectAnimData || {}
  const objectAttachmentData = record.objectAttachmentData || {}
  const latestObjectKeyTime = [
    ...Object.values(objectAnimData).map((keys) => keys?.[keys.length - 1]?.time || 0),
    ...Object.values(objectAttachmentData).map((track) => track?.keys?.[track.keys.length - 1]?.time || 0),
  ].reduce((latest, time) => Math.max(latest, time), 0)
  useStore.setState({
    objectAnimData,
    objectAttachmentData,
    objectAnimDuration: Math.max(Number(record.objectAnimDuration) || 2, latestObjectKeyTime),
    objectAnimTime: 0,
    objectAnimPlaying: false,
  })

  restoreAudioTrack(record.audio)

  // 4b. Recreate the placed cameras (procedural — no blobs involved).
  if (Array.isArray(record.cameras) && record.cameras.length) {
    const metas = applyCamerasData(record.cameras)
    useStore.setState({ sceneCameras: metas, selectedCameraId: null, viewCameraId: null, cameraAttachments: {} })
    reapplyCameraAttachments(record.cameras, metas)
  }

  // 4c. Recreate the placed lights (procedural — no blobs involved).
  if (Array.isArray(record.lights) && record.lights.length) {
    const metas = applyLightsData(record.lights)
    useStore.setState({ sceneLights: metas, selectedLightId: null, lightAttachments: {} })
    reapplyLightAttachments(record.lights, metas)
    // Light ids aren't stable across a save/load (each restore mints new
    // ones) — st.rimFollowLightIndex is the saved light's position in the
    // list instead, remapped to whatever id it got this time.
    if (st.rimFollowLight && st.rimFollowLightIndex != null && metas[st.rimFollowLightIndex]) {
      useStore.setState({ rimFollowLight: true, rimFollowLightId: metas[st.rimFollowLightIndex].id })
      applyModelMaterials()
    }
  }

  // 4d. IK pins: now that the objects exist, markers attached to one can find it again.
  for (const { id, model, enabled, saved } of pendingIk) {
    const pins = ikPinsFromSave(saved)
    writeIkPins(id, pins)
    setIkConfig(id, model, enabled, pins)
  }

  // 5. (animData is already restored per-character inside the load loop
  // above — see step 2 — so there's nothing left to do here.)

  // 6. Restore the saved view LAST — loadModelFile auto-frames the camera to
  // fit whatever just loaded, so doing this any earlier would get clobbered.
  // Falls back to whatever auto-frame already did if the project predates
  // this field (older saves simply won't have `viewportCamera`).
  if (record.viewportCamera) applyViewportCameraData(record.viewportCamera)

  // 7. Re-sync the Body Parts overlay now that pose, mesh edits and materials
  // have all finished being restored — see refreshPoseOverlays for why this
  // needs to happen after everything else, not just once inside the load
  // loop above.
  refreshPoseOverlays()

  // 8. Selection and gizmos. Nothing from the previous project may stay selected (a bone, part or object of a
  // character that no longer exists would keep a gizmo parked where it used to be), so select the active
  // character, then open in the mode the project was saved in, then re-point the gizmos at what is really here.
  {
    const activeId = state.activeCharacterId
    useStore.setState({
      selectedObjectId: activeId ?? null,
      selectedObjectIds: activeId ? [activeId] : [],
      selectedBoneName: null,
      selectedBoneNames: [],
      selectedMeshUuid: null,
      selectedMeshUuids: [],
      selectedCameraId: null,
      selectedLightId: null,
    })
    const savedMode = record.settings?.mode
    if (savedMode === 'object' || savedMode === 'bone' || savedMode === 'mesh') {
      const hasCharacter = state.characters.size > 0
      useStore.getState().setMode(!hasCharacter && savedMode !== 'object' ? 'object' : savedMode)
    }
    resyncObjectGizmo()
    setPosingEnabled(useStore.getState().mode === 'bone')
  }

  // The freshly loaded project starts with a clean undo history — the add/key
  // steps recorded while rebuilding it aren't things a person did.
  clearUndoHistory()
  markProjectCleanAfterLoad() // what is on screen is what is on disk

  requestRender()
}

// Import another project INTO the current one: every character (with its pose, clips, Add bones rigs, dangle /
// mesh physics, IK pins, Flattener settings...), prop and image, with their keyframes, and any light that was
// attached to one of them, is added as it was saved. Nothing already in the scene is touched, and nothing about
// the scene itself is taken from the file: lighting, shadows, night mode, background, outline, the material
// look, the grid and the camera view all stay as they are. Free-standing lights and cameras are not brought in
// (they would change this scene's lighting and shots). Returns a summary for the caller to show.
export async function importProjectData(record) {
  if (!record || (record.format !== 'project-v1' && record.format !== 'project-v2')) {
    throw new Error('Not a valid saved project.')
  }
  const characterRecords = record.format === 'project-v1'
    ? (record.character ? [record.character] : [])
    : record.characters || []
  const objectRecords = (record.objects || []).filter((o) => o.blob || o.kind === 'particles')
  if (!characterRecords.some((c) => c.blob) && !objectRecords.length) {
    return { characters: 0, objects: 0, lights: 0, skippedPartRigs: [] }
  }

  const before = useStore.getState()
  const originalActiveId = state.activeCharacterId
  const knownIds = new Set(before.sceneObjects.map((o) => o.id))
  const viewCamera = getViewportCameraData() // loading a model frames the camera; the view must not move
  const skippedPartRigs = []
  const pendingIk = []
  const importedCharacterIds = []
  const newCharacterIds = new Map() // saved id -> id here
  let importedActiveId = null
  let restoredObjects = []
  let lightCount = 0

  try {
    for (const c of characterRecords) {
      if (!c.blob) continue
      const id = await restoreCharacterRecord(c, {
        addNew: state.characters.size > 0,
        legacyAnimData: record.format === 'project-v1' ? record.animData : null,
        skippedPartRigs,
        pendingIk,
      })
      importedCharacterIds.push(id)
      newCharacterIds.set(c.id, id)
      if (c.isActive) importedActiveId = id
    }
    if (importedActiveId == null) importedActiveId = importedCharacterIds[importedCharacterIds.length - 1] ?? null

    // Back to the character the person was working on; props are restored with it active, the same way a
    // prop added by hand is.
    if (originalActiveId && state.activeCharacterId !== originalActiveId) setActiveCharacter(originalActiveId)

    // Props and images, each with a fresh keyframe key (the saved one could already be in use here).
    for (const obj of objectRecords) {
      restoredObjects.push(await restoreObjectRecord(obj, { animationKey: null, attachTo: importedActiveId }))
    }
    reattachRestoredObjectParents(restoredObjects)
    reconnectDebris(restoredObjects, newCharacterIds)

    // Keyframes: carry each prop's tracks over to the key it was given here.
    const savedAnim = record.objectAnimData || {}
    const savedAttach = record.objectAttachmentData || {}
    const animPatch = {}
    const attachPatch = {}
    let latest = 0
    for (const { obj, animationKey } of restoredObjects) {
      const track = obj.animationKey ? savedAnim[obj.animationKey] : null
      const attach = obj.animationKey ? savedAttach[obj.animationKey] : null
      if (track?.length) {
        animPatch[animationKey] = track
        latest = Math.max(latest, track[track.length - 1]?.time || 0)
      }
      if (attach) {
        attachPatch[animationKey] = attach
        latest = Math.max(latest, attach.keys?.[attach.keys.length - 1]?.time || 0)
      }
    }
    if (Object.keys(animPatch).length || Object.keys(attachPatch).length) {
      useStore.setState((s) => ({
        objectAnimData: { ...s.objectAnimData, ...animPatch },
        objectAttachmentData: { ...s.objectAttachmentData, ...attachPatch },
        objectAnimDuration: Math.max(s.objectAnimDuration || 2, Number(record.objectAnimDuration) || 0, latest),
      }))
    }

    // What came in, in the order the saved object indexes assume (characters first, then props).
    const imported = new Set([...importedCharacterIds, ...restoredObjects.map((r) => r.id)])
    const importedObjects = useStore.getState().sceneObjects.filter((o) => imported.has(o.id) && !knownIds.has(o.id))

    // Lights that were attached to something that came in belong to it (a car's headlights...); loose lights stay out.
    const attachedLights = (record.lights || []).filter((item) => item && item.attachedObjectIndex != null && importedObjects[item.attachedObjectIndex])
    if (attachedLights.length) {
      const metas = []
      for (const item of attachedLights) {
        const [meta] = applyLightsData([{ ...item, name: uniqueLightName(item.name || 'Light') }])
        metas.push(meta)
      }
      useStore.setState((s) => ({
        sceneLights: [...s.sceneLights.filter((l) => !metas.some((m) => m.id === l.id)), ...metas],
        selectedLightId: s.selectedLightId,
      }))
      reapplyLightAttachments(attachedLights, metas, importedObjects)
      lightCount = metas.length
    }

    // IK pins that were pinned to an imported prop.
    for (const { id, model, enabled, saved } of pendingIk) {
      const pins = ikPinsFromSave(saved, importedObjects)
      writeIkPins(id, pins)
      setIkConfig(id, model, enabled, pins)
    }
  } finally {
    if (useStore.getState().loading) useStore.getState().setLoading(false)
    applyViewportCameraData(viewCamera)
    if (originalActiveId && state.activeCharacterId !== originalActiveId && state.characters.has(originalActiveId)) {
      setActiveCharacter(originalActiveId)
    }
    refreshPoseOverlays()
    applyModelMaterials() // the scene's own look, applied to what came in
    refreshSoftCloth() // mesh physics saved with what came in
    resyncObjectGizmo()
    requestRender()
  }

  // The undo steps recorded while rebuilding aren't things a person did, and undoing half an import would leave
  // the rest behind; the history starts afresh from here.
  clearUndoHistory()
  if (skippedPartRigs.length) {
    const byRig = skippedPartRigs.map((entry) => ({ ...entry, label: `${entry.characterName}: ${entry.label}` }))
    useStore.getState().setLoadNotice(formatPartRigRestoreNotice(byRig))
  }
  return {
    characters: importedCharacterIds.length,
    objects: restoredObjects.length,
    lights: lightCount,
    skippedPartRigs,
  }
}

// Dispose EVERY loaded character (full reset — used by the "clear" button and
// full scene teardown). To remove a single character instead, use removeCharacter().
export function disposeCurrentModel() {
  for (const id of [...state.characters.keys()]) disposeCharacter(id)
  state.activeCharacterId = null
  state.currentModel = null
  useStore.getState().clearAllCharacters()
  if (useStore.getState().sceneObjects.some((object) => !object.isCharacter)) useStore.getState().setMode('object')
}

// Frame the camera so the whole model fits comfortably in view, and point the
// orbit target at its centre.
function frameCameraToObject(object) {
  const box = getContentBounds(object)
  if (box.isEmpty()) {
    if (!getParticleEntries().some((e) => e.root === object)) return
    // A particle effect has no shape of its own: look at the space around it.
    box.setFromCenterAndSize(object.getWorldPosition(new THREE.Vector3()), new THREE.Vector3(2.5, 2.5, 2.5))
    placeCameraOnBox(box)
    return
  }
  placeCameraOnBox(box)
  placeShadowUnder(box)
}

// Aim the orbit camera at `box` from a 3/4 angle, far enough back that the
// largest dimension fits. `yaw` turns that viewing angle about the vertical
// axis (used to look at a character from the way it faces). Moves nothing but
// the camera — no ground or shadow changes, so it's safe for framing a part.
function placeCameraOnBox(box, yaw = 0, from = [0.5, 0.35, 1]) {
  const size = box.getSize(new THREE.Vector3())
  const center = box.getCenter(new THREE.Vector3())

  const maxDim = Math.max(size.x, size.y, size.z)
  const fov = (state.camera.fov * Math.PI) / 180
  // Distance so the largest dimension fits the vertical FOV, with padding.
  let dist = (maxDim / 2 / Math.tan(fov / 2)) * 1.4
  dist = Math.max(dist, 0.1)

  // Place the camera off to the front-side at a pleasant 3/4 angle.
  const dir = new THREE.Vector3(...from).normalize()
  if (yaw) dir.applyAxisAngle(new THREE.Vector3(0, 1, 0), yaw)
  state.camera.position.copy(center.clone().add(dir.multiplyScalar(dist)))

  // Adjust clipping planes to the model's scale so it never gets clipped.
  state.camera.near = Math.max(dist / 1000, 0.001)
  state.camera.far = dist * 100
  state.camera.updateProjectionMatrix()

  state.controls.target.copy(center)
  state.controls.update()
}

// Park the ground shadows under the model and size the shadow camera. Scale-aware
// so it works for both metre-scale glTF and centimetre-scale FBX.
// Park the ground, grid, and shadows at y = 0, scale-aware for the model size.
function placeShadowUnder(box) {
  const size = box.getSize(new THREE.Vector3())
  const center = box.getCenter(new THREE.Vector3())
  const maxDim = Math.max(size.x, size.y, size.z)
  state.modelCenter.copy(center)
  state.modelRadius = Math.max(maxDim, 0.5)
  state.groundY = 0 // Ground floor is fixed at y = 0
  
  // A newly framed model starts from the default fit; the next shadow pass
  // refits to every caster and re-probes the floor under the character.
  state.shadowFit = null
  state.shadowFloorY = null
  state.shadowFloorProbeAt = 0

  if (state.ground) {
    const r = maxDim * 6
    state.groundRadius = r
    state.ground.scale.set(r, r, 1)
    // Ground plane sits right at y = 0
    state.ground.position.set(center.x, 0, center.z)
    placeShinyFloor(center.x, 0, center.z, r)
  }
  
  // The grid sits a hair above the ground plane (and the shiny floor), so the two never z-fight:
  // at exactly y = 0 the grid all but vanished whenever a camera effect drew the frame off-screen.
  if (state.gridHelper) state.gridHelper.position.y = GRID_LIFT
  
  if (state.shadow) {
    const footprint = Math.max(size.x, size.z) * 0.7
    state.shadow.scale.set(footprint, footprint, 1)
    // Blob shadow sits slightly above y = 0 so it renders on top of the ground
    state.shadow.position.set(center.x, 0.002, center.z)
  }
  
  if (state.shadowReceiver) {
    const r = maxDim * 6
    state.shadowReceiver.scale.set(r, r, 1)
    // Real shadow receiver sits right at y = 0 (or a tiny hair above if needed to prevent z-fighting)
    state.shadowReceiver.position.set(center.x, 0, center.z)
  }
  
  positionLight()
  if (realShadowsOn()) applyShadowMapSize() // a new subject can change how wide the shadow camera is
}

// Position the key light along its direction, high and far enough out to cast
// shadows across the character and nearby props without wasting map texels on
// empty space. `r` ~ the model's max dimension.
function positionLight() {
  const dl = state.dirLight
  if (!dl) return
  const r = state.modelRadius
  // Until a shadow pass has fitted the camera to the scene's casters, cover
  // ±3× the model size around the model; afterwards use the fitted extents.
  const center = state.shadowFit?.center || state.modelCenter
  const half = state.shadowFit?.half ?? Math.max(r * 3, 1)
  const depth = Math.max(r * 5, half * 1.8) // sphere of casters must fit between near and far
  const dist = Math.max(10, r * 6, half * 2) // high & far so the frustum sits above the scene
  dl.position.copy(center).addScaledVector(state.lightDir, dist)
  dl.target.position.copy(center)
  dl.target.updateMatrixWorld()

  const cam = dl.shadow.camera
  cam.left = -half
  cam.right = half
  cam.top = half
  cam.bottom = -half
  cam.near = Math.max(0.01, dist - depth)
  cam.far = dist + depth
  cam.updateProjectionMatrix()
  // Scale-aware normal bias: a couple of shadow-map texels in world units keeps
  // acne away without peter-panning, however far the frustum was stretched.
  const texel = (half * 2) / (dl.shadow.mapSize.x || SHADOW_MAP_SIZE)
  dl.shadow.normalBias = Math.max(texel * 2, r * 0.004)
  applyShadowFilter() // texel size and depth range just changed
}

// ---------------------------------------------------------------------------
// Display toggles (called from panels via the store subscription in Viewport)
// ---------------------------------------------------------------------------

export function setGridVisible(visible) {
  if (state.gridHelper) state.gridHelper.visible = visible
  requestRender()
}

export function setGroundVisible(visible) {
  if (state.ground) state.ground.visible = visible
  syncShadowReceiverVisibility()
  requestRender()
}

// The floor height (world Y) that the ground/shadow planes sit at — the surface
// a ragdolling character falls onto.
export function getGroundY() {
  return state.groundY
}

function getPerformancePixelRatio() {
  if (state.outputOverride) return 1 // exact export pixels, no device-ratio scaling
  // state.pixelRatio is the device ratio (capped) that exports size themselves by; the Quality preset can
  // lower what the live viewport draws at.
  const base = Math.min(state.pixelRatio, state.quality.pixelRatioCap)
  return state.performanceLowPoly ? Math.min(base, state.performanceResolution) : base
}

// Apply a Quality preset (qualityPresets.js) to the running viewport. Edge smoothing (MSAA) is chosen when the
// viewport starts, so that part waits for the next launch; textures and mesh limits apply to models imported
// or opened from now on.
export function setQualityPreset(id) {
  state.quality = getQualityPreset(id)
  state.qualityFrameInterval = frameIntervalFor(state.quality.id)
  if (state.renderer) {
    state.renderer.setPixelRatio(getPerformancePixelRatio())
    resizePostFX(state.container?.clientWidth || 1, state.container?.clientHeight || 1, getPerformancePixelRatio())
  }
  if (state.shadowCfg) state.shadowMap = !getShadowQuality().blob // the shadow-quality ceiling changed
  applyShadowMode() // (also re-sizes the shadow maps)
  applyFancyEffects()
  requestRender()
}

function applyPerformanceSettings() {
  if (state.renderer) state.renderer.setPixelRatio(getPerformancePixelRatio())
  applyShadowMode()
  applyFancyEffects()
  requestRender()
}

export function setPerformanceMode(on) {
  state.performanceMode = !!on
}

export function setPerformanceBackgroundObjects(on) {
  state.performanceBackgroundObjects = !!on
  requestRender()
}

export function setPerformanceLowPoly(on) {
  state.performanceLowPoly = !!on
  if (state.renderer) state.renderer.setPixelRatio(getPerformancePixelRatio())
  requestRender()
}

export function setPerformanceResolution(resolution) {
  state.performanceResolution = Math.min(1, Math.max(0.25, Number(resolution) || 0.5))
  if (state.renderer) state.renderer.setPixelRatio(getPerformancePixelRatio())
  requestRender()
}

export function setPerformanceEffects(on) {
  const enabled = !!on
  const outline = getOutlineEffect()
  if (outline && enabled && state.performanceMode) {
    state.outlineBeforePerformance = outline.enabled
    outline.enabled = false
  } else if (outline && !enabled && state.performanceMode) {
    outline.enabled = state.outlineBeforePerformance
  }
  state.performanceEffects = enabled
  applyPerformanceSettings()
}

// ---------------------------------------------------------------------------
// Shadows. ONE entry point, setShadowSettings(), takes the complete setup from the store
// (see three/shadowSettings.js for what each field means) and everything below derives from
// it: the key light's shadow map, its filter, how dark/tinted shadows are, the blob fallback
// and the catch-all receiver plane.
// ---------------------------------------------------------------------------

// Real shadow-map shadows are in use (rather than the blob, or nothing).
function realShadowsOn() {
  return !(state.performanceMode && state.performanceEffects) && state.shadowOn && state.shadowMap
}

// What the current Shadow quality setting means on this GPU.
function getShadowQuality() {
  return resolveShadowQuality(state.shadowCfg.quality, {
    maxTextureSize: state.renderer?.capabilities?.maxTextureSize,
    performance: state.performanceMode,
    cap: state.quality.shadowCap,
  })
}

export function setShadowSettings(next) {
  const cfg = normalizeShadows(next)
  state.shadowCfg = cfg
  state.shadowOn = cfg.enabled
  state.shadowMap = !getShadowQuality().blob // the project's quality, as limited by the Quality preset
  setShadowTintUniform(cfg.tint)
  syncAllMeshFlags()
  applyShadowMode()
}

// Re-apply the settings-driven material flags (self-shadowing, night immunity) to every mesh.
function syncAllMeshFlags() {
  if (!state.scene) return
  const meshes = []
  state.scene.traverse((o) => {
    if (o.isMesh) meshes.push(o)
  })
  syncMeshMaterialFlags(meshes)
  requestRender()
}

// ---------------------------------------------------------------------------
// Night mode: a dark wash over everything, as if a huge object blocked the light. It is a
// multiplier at the end of every lit AND flat material (shadowDarkening.js), so it needs no
// lights; the solid background colour is darkened to match. Objects flagged nightImmune
// (see setObjectNightImmuneById) are skipped.
// ---------------------------------------------------------------------------
export function setNightSettings(next) {
  const cfg = normalizeNight(next)
  state.nightCfg = cfg
  setNightLook(cfg.enabled ? cfg.strength : 0, cfg.tint, cfg.affectLights)
  applyBackgroundColour()
  requestRender()
}

export function getNightSettings() {
  return state.nightCfg
}

// The background shows through where nothing is drawn, so it gets the same wash.
function applyBackgroundColour() {
  if (!state.scene || !state.bgSolid) return
  const c = new THREE.Color(state.bgColor)
  const n = state.nightCfg
  if (n && n.enabled && n.strength > 0) {
    const t = new THREE.Color(1, 1, 1)
    const probe = new THREE.Color(n.tint)
    const luma = 0.2126 * probe.r + 0.7152 * probe.g + 0.0722 * probe.b
    if (luma > 1e-4) t.setRGB(Math.min(2, probe.r / luma), Math.min(2, probe.g / luma), Math.min(2, probe.b / luma))
    const k = 1 - n.strength
    c.setRGB(c.r * k * (1 + (t.r - 1) * n.strength), c.g * k * (1 + (t.g - 1) * n.strength), c.b * k * (1 + (t.b - 1) * n.strength))
  }
  state.scene.background = c
}

// Make one object / character ignore Night mode (updates the scene + the store).
export function setObjectNightImmuneById(id, immune, record = true) {
  const model = state.characters.get(id) || getObjectMaterialModelById(id)
  if (record && model && model.meshes) {
    const before = isNightImmune(model)
    if (before !== !!immune) {
      pushSceneHistory(
        () => setObjectNightImmuneById(id, before, false),
        () => setObjectNightImmuneById(id, !!immune, false),
      )
    }
  }
  if (model && model.meshes) {
    for (const mesh of model.meshes) {
      if (immune) mesh.userData.nightImmune = true
      else delete mesh.userData.nightImmune
    }
    syncMeshMaterialFlags(model.meshes)
  }
  useStore.getState().setObjectNightImmune(id, !!immune)
  requestRender()
}

// Make one object / character immune to shadows cast by OTHER objects (it still casts its
// own, and still follows Night mode). Updates the scene + the store.
export function setObjectShadowImmuneById(id, immune, record = true) {
  const model = state.characters.get(id) || getObjectMaterialModelById(id)
  if (record && model && model.meshes) {
    const before = isShadowImmune(model)
    if (before !== !!immune) {
      pushSceneHistory(
        () => setObjectShadowImmuneById(id, before, false),
        () => setObjectShadowImmuneById(id, !!immune, false),
      )
    }
  }
  if (model && model.meshes) {
    for (const mesh of model.meshes) {
      if (immune) mesh.userData.shadowImmune = true
      else delete mesh.userData.shadowImmune
    }
    syncMeshMaterialFlags(model.meshes)
  }
  useStore.getState().setObjectShadowImmune(id, !!immune)
  requestRender()
}

// How many materials among the loaded characters and objects carry a normal or bump map — the
// only thing the Material tab's "Flatten" bumps has to act on (many stylised models have none).
export function countBumpMappedMaterials() {
  let count = 0
  const scan = (model) => {
    if (!model || !model.materials || !model.materials.originals) return
    for (const original of model.materials.originals.values()) {
      for (const m of Array.isArray(original) ? original : [original]) {
        if (m && (m.normalMap || m.bumpMap)) count++
      }
    }
  }
  for (const o of useStore.getState().sceneObjects) scan(state.characters.get(o.id) || getObjectMaterialModelById(o.id))
  return count
}

// Make one object / character ignore rim lighting (the edge highlight from the Lighting tab).
// Updates the scene + the store; undoable.
export function setObjectRimImmuneById(id, immune, record = true) {
  const model = state.characters.get(id) || getObjectMaterialModelById(id)
  if (record && model && model.meshes) {
    const before = isRimImmune(model)
    if (before !== !!immune) {
      pushSceneHistory(
        () => setObjectRimImmuneById(id, before, false),
        () => setObjectRimImmuneById(id, !!immune, false),
      )
    }
  }
  if (model && model.meshes) {
    for (const mesh of model.meshes) {
      if (immune) mesh.userData.rimImmune = true
      else delete mesh.userData.rimImmune
    }
    syncMeshMaterialFlags(model.meshes)
  }
  useStore.getState().setObjectRimImmune(id, !!immune)
  requestRender()
}

function isRimImmune(model) {
  return !!(model && model.meshes && model.meshes.some((m) => m.userData && m.userData.rimImmune))
}

function isShadowImmune(model) {
  return !!(model && model.meshes && model.meshes.some((m) => m.userData && m.userData.shadowImmune))
}

// Does anything in this object / character ignore Night mode? (for saving)
function isNightImmune(model) {
  return !!(model && model.meshes && model.meshes.some((m) => m.userData && m.userData.nightImmune))
}

// Current (normalised) shadow setup. Mainly for tests and debugging.
export function getShadowSettings() {
  return state.shadowCfg
}

// Push size / contact-hardening / quality into the key light and the shared shader uniforms
// (see computeShadowFilter). Called whenever any input changes, including the shadow camera
// itself (positionLight), because texel size depends on its extent.
function applyShadowFilter() {
  const dl = state.dirLight
  if (!dl) return
  const quality = getShadowQuality()
  if (quality.blob) return
  const cfg = state.shadowCfg
  const cam = dl.shadow.camera
  const filter = computeShadowFilter({
    contact: cfg.contact,
    size: cfg.size,
    mapSize: dl.shadow.mapSize.x || SHADOW_MAP_SIZE,
    taps: quality.taps,
    maxBlurCap: quality.maxBlur,
    half: (cam.right - cam.left) / 2 || 1,
    depthRange: cam.far - cam.near,
    modelRadius: state.modelRadius,
    advanced: isShadowFilterInstalled(),
  })
  dl.shadow.radius = filter.radius
  shadowFilterA.value.set(filter.a[0], filter.a[1], filter.a[2], filter.a[3])
  shadowFilterB.value.set(filter.b[0], 0, 0, 0)
}

// How dark and what colour shadows are on the catch-all receiver plane and the blob. (On real
// surfaces the same two numbers drive the per-pixel darkening in shadowDarkening.js.)
function applyShadowLook() {
  const { darkness, tint } = state.shadowCfg
  if (state.shadowReceiver) {
    const neutral = new THREE.Color(tint).getHex() === 0xffffff
    const mat = state.shadowReceiver.material
    mat.opacity = darkness
    mat.color.set(neutral ? 0x000000 : tint).multiplyScalar(neutral ? 1 : 0.25)
  }
  // The blob texture is already ~55% black at its centre, so scale to land on the same visual
  // darkness as the real shadow at the default.
  if (state.shadow) state.shadow.material.opacity = Math.min(1, darkness * 1.1)
}

// Strength of the per-pixel darkening on real surfaces (see shadowDarkening.js).
// Only active while real shadow-map shadows are on.
function updateShadowDarkness() {
  setShadowDarkness(realShadowsOn() ? state.shadowCfg.darkness : 0)
  requestRender()
}

// Make the key light's shadow map the right size for the current quality + light size (see
// chooseShadowMapSize), reallocating it only if that changed.
function applyShadowMapSize() {
  const dl = state.dirLight
  if (!dl) return
  const quality = getShadowQuality()
  if (quality.blob) return
  const cfg = state.shadowCfg
  const cam = dl.shadow.camera
  const size = chooseShadowMapSize({
    qualityMapSize: quality.mapSize,
    contact: cfg.contact,
    size: cfg.size,
    half: (cam.right - cam.left) / 2 || 1,
    modelRadius: state.modelRadius,
    maxBlurCap: quality.maxBlur,
  })
  const shadow = dl.shadow
  if (shadow.mapSize.x !== size) {
    shadow.mapSize.set(size, size)
    if (shadow.map) {
      shadow.map.dispose()
      shadow.map = null
    }
    positionLight() // normal bias depends on texel size (also refreshes the filter)
  }
}

function applyShadowMode() {
  const realOn = realShadowsOn()
  const blobOn = state.shadowOn && !state.shadowMap
  if (state.renderer) state.renderer.shadowMap.enabled = realOn
  if (state.shadow) state.shadow.visible = blobOn
  applyShadowLook()
  syncShadowReceiverVisibility()
  updateShadowDarkness()
  if (state.dirLight) {
    state.keyShadowWanted = realOn
    state.dirLight.castShadow = realOn
    const quality = getShadowQuality()
    if (!quality.blob) setPlacedLightShadowSize(quality.lightSize)
    if (realOn) applyShadowMapSize()
    applyShadowFilter() // tap count, size and contact-hardening follow the settings
  }
  requestRender()
}

// ---------------------------------------------------------------------------
// Camera effects: Depth of Field + uniform Blur (see three/postfx.js)
// ---------------------------------------------------------------------------

// focusDistance/maxBlurPx are in world units / pixels; aperture (0..1) sets how
// quickly out-of-focus areas ramp up to the max blur.
export function setDofSettings(enabled, focusDistance, aperture, maxBlurPx) {
  setDepthOfField(enabled, focusDistance, aperture, maxBlurPx)
  requestRender()
}

// blurPx is a flat screen-space blur radius in pixels, independent of depth.
export function setBlurSettings(enabled, blurPx) {
  setBlurEffect(enabled, blurPx)
  requestRender()
}

// A soft radial gradient used as the blob-shadow texture (opaque centre → clear
// edge). Generated once on a small canvas — no external asset.
function makeShadowTexture() {
  const size = 128
  const canvas = document.createElement('canvas')
  canvas.width = canvas.height = size
  const ctx = canvas.getContext('2d')
  const g = ctx.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2)
  g.addColorStop(0, 'rgba(0,0,0,0.55)')
  g.addColorStop(0.6, 'rgba(0,0,0,0.25)')
  g.addColorStop(1, 'rgba(0,0,0,0)')
  ctx.fillStyle = g
  ctx.fillRect(0, 0, size, size)
  return new THREE.CanvasTexture(canvas)
}

// Live renderer stats for the (optional) corner readout. Proves the low-overhead
// claim: triangle/draw counts, GPU resource counts, JS heap, and playback FPS.
export function getStats() {
  if (!state.renderer) return null
  const info = state.renderer.info
  const mem = typeof performance !== 'undefined' && performance.memory
  return {
    fps: state.fps > 0 ? Math.round(state.fps) : 0,
    triangles: info.render.triangles,
    calls: info.render.calls,
    geometries: info.memory.geometries,
    textures: info.memory.textures,
    textureMB: Math.round(estimateTextureMB(state.scene)),
    heapMB: mem ? Math.round(mem.usedJSHeapSize / 1048576) : null,
  }
}

export function setBackground(solid, color) {
  if (!state.scene) return
  state.bgSolid = !!solid
  state.bgColor = color
  if (solid) {
    applyBackgroundColour()
  } else {
    state.scene.background = null // transparent
  }
  requestRender()
}

// ---------------------------------------------------------------------------
// Material mode + lighting
// ---------------------------------------------------------------------------

// Re-apply materials + outline to every loaded character from the shared scene
// settings. Each character keeps its own mesh overrides, but material style is
// global across the scene. This is the single entry point for any
// material/shading/outline-width change.
// uuids of the meshes of a scene object (character or model prop) that were
// loaded with transparency / alpha textures — empty when there's nothing for the
// "Transparency" switch to do, which is when the panel hides it.
export function getTransparentMeshUuidsForObject(object) {
  if (!object) return []
  const model = object.isCharacter ? state.characters.get(object.id) : getObjectMaterialModelById(object.id)
  return getTransparentMeshes(model).map((mesh) => mesh.uuid)
}

// Does this one part have transparency / alpha textures of its own (so its Transparency switch
// does something)? Works for a character's parts and for a prop's.
export function meshHasAlpha(uuid) {
  const mesh = getMeshByUuid(uuid)
  if (!mesh) return false
  for (const model of state.characters.values()) {
    if (model.meshes && model.meshes.includes(mesh)) return getTransparentMeshes(model).includes(mesh)
  }
  const owner = getObjectMaterialModelForMesh(mesh)
  return !!owner && getTransparentMeshes(owner).includes(mesh)
}

// uuids of EVERY mesh of a scene object (character or model prop) — what the
// Objects panel's colour picker recolours as a whole.
export function getMeshUuidsForObject(object) {
  if (!object) return []
  const model = object.isCharacter ? state.characters.get(object.id) : getObjectMaterialModelById(object.id)
  return model && model.meshes ? model.meshes.map((mesh) => mesh.uuid) : []
}

// Make the soft cloth / swing effects match the saved zones of every character and prop.
// Cheap enough to call on every slider tick (it only rebuilds a zone when its shape changed).
// Changing outfit (also by undo) changes which cloth settings count. Watches the parts' visibility for that.
let stopWatchingOutfits = null
let wornBefore = ''
function watchOutfits(s, before) {
  if (s.meshOverrides === before.meshOverrides && s.characters === before.characters) return
  const worn = []
  for (const [id, model] of state.characters) {
    const overrides = (id === s.activeCharacterId ? s : s.characters[id])?.meshOverrides
    const first = outfitsOfMeshes(model.meshes, overrides).values().next().value
    if (first) worn.push([id, first.worn])
  }
  const now = JSON.stringify(worn)
  if (now === wornBefore) return
  wornBefore = now
  refreshSoftCloth()
}

export function refreshSoftCloth() {
  const s = useStore.getState()
  const groups = []
  for (const [id, model] of state.characters) {
    const character = id === s.activeCharacterId ? s : s.characters[id]
    groups.push({
      meshes: model.meshes,
      overrides: character?.meshOverrides || {},
      enabled: character?.softClothEnabled !== false,
      outfits: outfitsOfMeshes(model.meshes, character?.meshOverrides),
    })
  }
  const props = getAllPropMeshes()
  const byUuid = new Map(props.map((mesh) => [mesh.uuid, mesh]))
  const outfits = new Map(getObjectMeshesInfo().flatMap((prop) => [...outfitsOfMeshes(prop.parts.map((p) => byUuid.get(p.uuid)).filter(Boolean), s.meshOverrides)]))
  groups.push({ meshes: props, overrides: s.meshOverrides, outfits })
  syncSoftCloth(groups)
}

export function applyModelMaterials() {
  const s = useStore.getState()
  // anything below that copies a part's geometry must see the clean pose, not a mid-swing one
  restoreSoftRest()
  applyCharacterLightLinks(s)
  const soften = s.softenEnabled ? s.softenAmount : 0
  // Rim colour/direction normally come from the manual picker + key light —
  // but if "follow a scene light" is on and that light still exists, use its
  // actual colour + direction instead, so a placed rim/fill light drives the
  // shading directly.
  const rimLight = getCurrentRimLight(s)
  // Props/backgrounds follow the same style pipeline regardless of whether a
  // character is loaded yet — 'auto' ones track this change live, pinned
  // ones just pick up the shared toon/soften/rim/outline settings while
  // keeping their own mode.
  applyAllObjectStyles({
    mode: s.materialMode,
    toonSteps: s.toonSteps,
    lowPolyDetail: s.lowPolyDetail,
    paintStrength: s.paintStrength,
    paintSize: s.paintSize,
    soften,
    colorGrading: s.colorGrading,
    textureLook: resolveTextureLook(s.materialLook, 'object'), // Look > Material, for props & scenery
    ambientOcclusionStrength: s.ambientOcclusionStrength,
    backlightColor: s.backlightColor,
    backlightFalloff: s.backlightFalloff,
    shadowStrength: s.shadows.darkness, // toon styling follows the shadow darkness
    rimLight,
    outlineWidth: s.outlineWidth,
    outlineColor: s.outlineColor,
    outlineOpacity: s.outlineOpacity,
    overrides: s.meshOverrides, // per-part visibility (H key / eye icon) — same map the character uses
  })
  const materialOptions = {
    mode: s.materialMode,
    toonSteps: s.toonSteps,
    lowPolyDetail: s.lowPolyDetail,
    paintStrength: s.paintStrength,
    paintSize: s.paintSize,
    soften,
    colorGrading: s.colorGrading,
    textureLook: resolveTextureLook(s.materialLook, 'character'), // Look > Material, for characters
    ambientOcclusionStrength: s.ambientOcclusionStrength,
    backlightColor: s.backlightColor,
    backlightFalloff: s.backlightFalloff,
    shadowStrength: s.shadows.darkness, // toon styling follows the shadow darkness
    rimLight,
    skinGlow: s.skinGlow,
  }
  for (const [id, model] of state.characters) {
    const character = id === s.activeCharacterId ? s : s.characters[id]
    applyMaterials(model, { ...materialOptions, overrides: character?.meshOverrides || {} })
    applyOutlineParams(
      model,
      s.outlineWidth,
      soften,
      character?.meshOverrides || {},
      s.outlineColor,
      s.outlineOpacity,
    )
  }
  refreshSoftCloth()
  // Cloth proxies live outside the model's own scene graph (see clothmod.js),
  // so applyMaterials' traversal never touches them — just rebuild any
  // active drapes so their proxy material picks up the new style.
  refreshClothForStyleChange()
  // applyMaterials sets mesh.visible from the stored per-mesh override for
  // every mesh, with no idea that cloth has its own hidden real-mesh +
  // visible-proxy setup going on. Toggling visibility off/on for a cloth mesh
  // re-ran this and stomped the real mesh back to visible=true — leaving it
  // stacked right on top of its own still-visible draped proxy, which reads
  // as the mesh having been duplicated. Re-assert the hide here.
  for (const model of state.characters.values()) {
    for (const mesh of model.meshes) {
      if (isClothEnabled(mesh.uuid)) mesh.visible = false
    }
  }
  requestRender()
}

function getCurrentRimLight(s) {
  let rimColor = s.rimLightColor
  let rimDir = state.lightDir
  if (s.rimFollowLight && s.rimFollowLightId != null) {
    const source = getLightRimSource(s.rimFollowLightId)
    if (source) {
      rimColor = source.color
      rimDir = source.direction
    }
  }
  return {
    color: rimColor,
    direction: rimDir,
    sideOnly: s.rimSideOnly,
    soft: { enabled: s.rimSoftEnabled, intensity: s.rimSoftIntensity, width: s.rimSoftWidth },
    hard: { enabled: s.rimHardEnabled, intensity: s.rimHardIntensity, width: s.rimHardWidth },
  }
}

function updateFollowedRimLight() {
  const s = useStore.getState()
  if (!s.rimFollowLight || s.rimFollowLightId == null) return
  const rimLight = getCurrentRimLight(s)
  if (state.currentModel) updateRimLightMaterials(state.currentModel, rimLight)
  updateAllObjectRimLight(rimLight)
}

// Toggle the outline pass on/off (width/visibility come from applyModelMaterials).
export function setOutlineToggle(enabled) {
  setOutlineEnabled(state.performanceMode && state.performanceEffects ? false : enabled)
  requestRender()
}

// Toggle the built-in key + ambient light off entirely, e.g. to light the
// scene only with placed lights (Lights panel) and/or the studio environment
// map. Uses .visible rather than zeroing intensity so it also stops
// contributing to the shadow-mapped key light's cast shadow.
export function setDefaultLightingEnabled(enabled) {
  state.defaultLightingOn = !!enabled
  if (state.dirLight) state.dirLight.visible = state.defaultLightingOn
  if (state.ambientLight) state.ambientLight.visible = state.defaultLightingOn
  requestRender()
}

// Position + brighten the key directional light from spherical angles. Azimuth
// sweeps around the vertical axis (0 = straight in front, +ve = to the right),
// elevation lifts it above the horizon. Radius is arbitrary — only direction
// matters for a DirectionalLight.
export function setLightSettings(intensity, azimuthDeg, elevationDeg) {
  if (!state.dirLight) return
  state.dirLight.intensity = intensity
  // The flat fill light follows the brightness a little at the dark end, so a brightness of 0
  // is properly dim rather than still half-lit. At 1 and above it is the same 0.6 as always.
  if (state.ambientLight) state.ambientLight.intensity = 0.6 * (0.6 + 0.4 * Math.min(1, Math.max(0, intensity)))

  const az = (azimuthDeg * Math.PI) / 180
  const el = (elevationDeg * Math.PI) / 180
  state.lightDir.set(
    Math.cos(el) * Math.sin(az),
    Math.sin(el),
    Math.cos(el) * Math.cos(az),
  )
  positionLight() // reposition the light + shadow camera along the new direction
  // Rim light (Cartoon/Soft Anime) is gated by this same direction, so keep it
  // in sync whenever the key light moves. Updating its uniforms directly is
  // important here: rebuilding every character, prop, outline and cloth proxy
  // on every slider tick makes light adjustment needlessly expensive.
  updateLightDrivenMaterials()
  requestRender()
}

// Update only shader state that depends on the key-light direction. The actual
// Three.js light and shadow camera are updated by setLightSettings above; all
// other material state is unchanged during a light drag.
function updateLightDrivenMaterials() {
  const s = useStore.getState()
  const rimLight = getCurrentRimLight(s)
  for (const model of state.characters.values()) {
    updateRimLightMaterials(model, rimLight)
  }
  updateAllObjectRimLight(rimLight)
}

// Toggle the baked studio-room environment map used as image-based fill
// light. `intensity` scales it via
// Scene.environmentIntensity — the key/ambient lights above are unaffected,
// so this only adds soft all-round fill + reflections on top of them.
export function setEnvironmentLighting(enabled, intensity = 1) {
  if (!state.scene) return
  state.envLightingOn = !!enabled
  state.scene.environment = enabled ? state.envMap : null
  state.scene.environmentIntensity = intensity
  requestRender()
}

// Advanced lighting (Settings > Quality, off by default). On: glass refracts what is behind it, shiny
// surfaces reflect the studio even without environment lighting, and new shaders build in the background
// (the last frame stays up meanwhile) instead of freezing the app. Off: glass is plain see-through and the
// app draws every change at once, as it always did: lighter on modest PCs.
export function setAdvancedLighting(on) {
  const next = !!on
  setSurfaceAdvancedLighting(next)
  if (state.advancedLighting === next) return
  state.advancedLighting = next
  state.shaderWarmup.reset()
  if (state.renderer) applyModelMaterials() // glass and reflections are part of each material
  requestRender()
}

// Tone mapping ("Film look" in Look). 'auto' keeps the long-standing behaviour: Realistic mode
// renders with filmic (ACES) tone mapping for natural highlight roll-off and contrast, every other
// mode has none, so existing looks don't change. The other choices apply in every lit mode.
export const TONE_MAPPINGS = {
  aces: THREE.ACESFilmicToneMapping,
  agx: THREE.AgXToneMapping,
  neutral: THREE.NeutralToneMapping,
  off: THREE.NoToneMapping,
}

export function toneMappingFor(choice, realistic, flat = false) {
  if (flat) return THREE.NoToneMapping // Flat colour shows the exact colours
  if (choice && choice !== 'auto' && TONE_MAPPINGS[choice] !== undefined) return TONE_MAPPINGS[choice]
  return realistic ? THREE.ACESFilmicToneMapping : THREE.NoToneMapping
}

function applyToneMapping() {
  if (!state.renderer) return
  const next = toneMappingFor(state.toneMappingChoice, state.realisticMode, state.flatMode)
  if (state.renderer.toneMapping === next) return
  state.renderer.toneMapping = next
  state.renderer.toneMappingExposure = 1
  requestRender()
}

export function setRealisticToneMapping(on, flat = false) {
  state.realisticMode = !!on
  state.flatMode = !!flat
  applyToneMapping()
}

export function setToneMappingChoice(choice) {
  state.toneMappingChoice = choice || 'auto'
  applyToneMapping()
}

// ---------------------------------------------------------------------------
// Glow (bloom) and the shiny floor. Both are settings the user turns on or off; the Quality preset
// (Potato) and "Reduce expensive effects" switch them off without changing the setting.
// ---------------------------------------------------------------------------

function fancyEffectsAllowed() {
  return state.quality.effects !== false && !(state.performanceMode && state.performanceEffects)
}

function applyFancyEffects() {
  const allowed = fancyEffectsAllowed()
  state.bloomOn = allowed && !!state.bloomWanted
  setBloomEffect(state.bloomOn, state.bloomStrength)
  setShinyFloorAllowed(allowed)
  setShinyFloor(state.shinyFloorWanted, state.shinyFloorStrength)
  state.glowCheckedAt = 0 // look again on the next frame
  requestRender()
}

export function setGlowSettings(enabled, strength) {
  state.bloomWanted = !!enabled
  if (strength != null) state.bloomStrength = strength
  applyFancyEffects()
}

export function setShinyFloorSettings(enabled, strength) {
  state.shinyFloorWanted = !!enabled
  if (strength != null) state.shinyFloorStrength = strength
  applyFancyEffects()
}

// Scene children drawn into the shiny floor's reflection: characters, props/images and lights.
function isReflectedInFloor(child) {
  if (child.isLight || child.userData.isParticles) return true
  for (const model of state.characters.values()) if (model.root === child) return true
  return isObjectRoot(child)
}

// Does anything visible glow? (a glowing material, a glow region, or an emissive texture). Glow only
// runs while something does, so an ordinary scene never pays for it. Checked at most twice a
// second; the walk itself is cheap.
const GLOW_CHECK_MS = 500
function sceneHasGlow() {
  const now = typeof performance !== 'undefined' ? performance.now() : 0
  if (state.glowCheckedAt && now - state.glowCheckedAt < GLOW_CHECK_MS && !state.outputOverride) return state.glowFound
  state.glowCheckedAt = now
  state.glowFound = false
  if (!state.scene) return false
  const glows = (m) => {
    if (!m || m.visible === false) return false
    if (m.emissive && m.emissiveIntensity > 0 && (m.emissive.r + m.emissive.g + m.emissive.b) * m.emissiveIntensity > 0.05) return true
    const rg = m.userData && m.userData.regionUniforms && m.userData.regionUniforms.rgGlow
    if (rg) for (const v of rg.value) if (v.w > 0) return true
    return false
  }
  const visit = (obj) => {
    if (state.glowFound || !obj.visible) return
    if (obj.isMesh) {
      const mats = Array.isArray(obj.material) ? obj.material : [obj.material]
      if (mats.some(glows)) {
        state.glowFound = true
        return
      }
    }
    for (const child of obj.children) visit(child)
  }
  state.glowFound = particlesGlow()
  visit(state.scene)
  return state.glowFound
}

// ---------------------------------------------------------------------------
// Teardown (called when the Viewport unmounts)
// ---------------------------------------------------------------------------

export function disposeScene() {
  if (state.shaderRetryTimer) clearTimeout(state.shaderRetryTimer)
  state.shaderRetryTimer = null
  state.shaderWarmup.dispose()
  if (state.dollyUndoTimer) clearTimeout(state.dollyUndoTimer)
  state.dollyUndoTimer = null
  state.dollyUndoBefore = null
  state.viewDragBefore = null
  setContinuousRender(false)
  disposeCurrentModel()
  disposeParticles()
  disposeObjects()
  disposeCameras()
  disposeShinyFloor()
  disposeIk()
  disposeFlattener()
  disposeSoftCloth()
  disposeLights()
  disposeClothMod()
  disposePosing()
  disposeMeshEdit()
  disposeOutline()
  disposePostFX()
  disposeMotionPath()

  if (state.resizeObserver) {
    state.resizeObserver.disconnect()
    state.resizeObserver = null
  }
  if (state.disposeWheel) {
    state.disposeWheel()
    state.disposeWheel = null
  }
  if (state.controls) {
    state.controls.removeEventListener('change', requestRender)
    state.controls.dispose()
    state.controls = null
  }
  if (state.gridHelper) {
    state.gridHelper.geometry.dispose()
    state.gridHelper.material.dispose()
    state.gridHelper = null
  }
  if (state.ground) {
    state.ground.geometry.dispose()
    state.ground.material.dispose()
    state.ground = null
  }
  if (state.shadow) {
    state.shadow.geometry.dispose()
    if (state.shadow.material.map) state.shadow.material.map.dispose()
    state.shadow.material.dispose()
    state.shadow = null
  }
  if (state.shadowReceiver) {
    state.shadowReceiver.geometry.dispose()
    state.shadowReceiver.material.dispose()
    state.shadowReceiver = null
  }
  if (state.envMap) {
    state.envMap.dispose()
    state.envMap = null
  }
  if (state.pmremGenerator) {
    state.pmremGenerator.dispose()
    state.pmremGenerator = null
  }
  if (state.renderer) {
    state.renderer.dispose()
    state.renderer.forceContextLoss()
    if (state.renderer.domElement && state.renderer.domElement.parentNode) {
      state.renderer.domElement.parentNode.removeChild(state.renderer.domElement)
    }
    state.renderer = null
  }
  state.scene = null
  state.camera = null
  state.container = null
}

// Expose current model reference for panels that need live objects later.
// Viewport buttons (Mesh mode): mirror, or symmetrise from `side`, the selected parts of the active character.
export function mirrorSelectedMeshes(kind, side = 'left') {
  const model = state.currentModel
  const uuids = new Set(useStore.getState().selectedMeshUuids || [])
  const meshes = (model?.meshes || []).filter((m) => uuids.has(m.uuid))
  return mirrorMeshes(model, meshes, kind, side)
}

export function getCurrentModel() {
  return state.currentModel
}

// Any loaded character's model by id (the active one or not), or null.
export function getCharacterModelById(id) {
  return state.characters.get(id) || null
}

function prepareModelTextures(model) {
  if (!state.renderer) return
  const anisotropy = Math.min(4, state.renderer.capabilities.getMaxAnisotropy())
  const seen = new Set()
  for (const mesh of model.meshes) {
    const materials = Array.isArray(mesh.material) ? mesh.material : [mesh.material]
    for (const material of materials) {
      if (!material) continue
      for (const value of Object.values(material)) {
        if (value?.isTexture && !seen.has(value)) {
          value.anisotropy = anisotropy
          value.needsUpdate = true
          seen.add(value)
        }
      }
    }
  }
}

function applyCharacterLightLinks(s) {
  const ids = s.characterOrder || []
  for (const [index, id] of ids.entries()) {
    const model = state.characters.get(id)
    if (!model?.root) continue
    model.root.layers.enable(0)
    if (index + 1 < 32) model.root.layers.enable(index + 1)
  }
  if (state.camera) {
    state.camera.layers.enable(0)
    ids.forEach((_, index) => {
      if (index + 1 < 32) state.camera.layers.enable(index + 1)
    })
  }
  setLightLinks(s.lightLinks || {}, ids)
}

// Explicitly frame a prop or character without changing selection or its
// transform. Normal loading deliberately never calls this after the initial
// scene subject has established the viewport.
// Where an object's centre currently sits on screen, in CSS pixels relative to
// the viewport canvas (null if it can't be projected or is behind the camera).
// Lets React overlays — like the on-canvas resize dial — follow an object.
export function getObjectScreenPosition(id) {
  const object = getObjectRootById(id)
  if (!object || !state.camera || !state.renderer) return null
  const box = getContentBounds(object)
  if (box.isEmpty()) return null
  const centre = box.getCenter(new THREE.Vector3()).project(state.camera)
  if (centre.z > 1) return null
  const el = state.renderer.domElement
  const w = el.clientWidth
  const h = el.clientHeight
  return { x: ((centre.x + 1) / 2) * w, y: ((1 - centre.y) / 2) * h, width: w, height: h }
}

export function setCameraToObject(id) {
  const object = getObjectRootById(id)
  if (!object) return
  commitFramingChange(() => frameCameraToObject(object))
}

// Which way the active character faces (yaw about Y from +Z), so framing one of
// its parts looks at it from the front even when the model is authored facing -Z.
function activeCharacterFacingYaw() {
  const model = state.characters.get(state.activeCharacterId)
  if (!model || !model.bones || !model.bones.length) return 0
  model.root.updateMatrixWorld(true)
  const restP = new Map(model.bones.map((b) => [b, b.getWorldPosition(new THREE.Vector3())]))
  return detectFacingYaw(model.bones, restP)
}

// Frame one mesh part (Mesh mode's selection). Same orbit-around-it behaviour as
// "Set camera to object", without touching the ground or shadows.
export function setCameraToMesh(uuid) {
  const box = getMeshWorldBounds(uuid)
  if (!box || box.isEmpty()) return false
  const mesh = getMeshByUuid(uuid)
  const yaw = mesh && !isObjectMesh(mesh) ? activeCharacterFacingYaw() : 0
  commitFramingChange(() => placeCameraOnBox(box, yaw))
  return true
}

// Frame the selected joint(s) (Pose mode's selection) — the joint and the stretch
// of limb around it, never tighter than a small fraction of the whole character.
export function setCameraToBones(names = null) {
  const box = getBoneFramingBounds(names)
  if (!box || box.isEmpty()) return false
  const size = box.getSize(new THREE.Vector3())
  const minSize = Math.max(state.modelRadius * 0.18, 0.05)
  const extra = (minSize - Math.max(size.x, size.y, size.z)) / 2
  if (extra > 0) box.expandByScalar(extra)
  commitFramingChange(() => placeCameraOnBox(box, activeCharacterFacingYaw()))
  return true
}

// Look at the active character's face, nearly straight on. The head joint sits at the base of the skull, so the head is
// taken to be above it, sized from the length of the body (hips to head).
export function setCameraToFace(headName, hipsName) {
  const model = state.characters.get(state.activeCharacterId)
  const at = (name) => model?.bones?.find((b) => b.name === name)?.getWorldPosition(new THREE.Vector3())
  model?.root.updateMatrixWorld(true)
  const head = at(headName)
  if (!head) return false
  const hips = at(hipsName)
  const size = (hips ? head.distanceTo(hips) * 0.5 : 0) || state.modelRadius * 0.3
  head.y += size * 0.35
  const box = new THREE.Box3().setFromCenterAndSize(head, new THREE.Vector3(size, size, size).multiplyScalar(1.1))
  commitFramingChange(() => placeCameraOnBox(box, activeCharacterFacingYaw(), [0.15, 0.05, 1]))
  return true
}

// What the "frame selected" button / F key would frame right now: the selected
// part in Mesh mode, the selected joint(s) in Pose mode, else the selected
// object. Null when nothing is selected to frame.
export function getFramingTarget() {
  const s = useStore.getState()
  if (s.mode === 'mesh' && s.selectedMeshUuid) return { kind: 'mesh', uuid: s.selectedMeshUuid }
  if (s.mode === 'bone' && s.selectedBoneNames.length > 0) return { kind: 'bones', names: s.selectedBoneNames }
  if (s.selectedObjectId != null) return { kind: 'object', id: s.selectedObjectId }
  return null
}

export function setCameraToSelection() {
  const target = getFramingTarget()
  if (!target) return false
  if (target.kind === 'mesh') return setCameraToMesh(target.uuid)
  if (target.kind === 'bones') return setCameraToBones(target.names)
  setCameraToObject(target.id)
  return true
}

// --- Attaching lights / cameras to objects -----------------------------------
// Parent a light or camera under a prop's or character's root so it rides along
// with that object. `objectId` is a scene-object id (prop or character); null
// detaches it again, leaving it where it is in the world.
export function attachLightToObject(lightId, objectId) {
  if (objectId == null) return detachLightFromObject(lightId)
  const root = getObjectRootById(objectId)
  if (root) attachLightToRoot(lightId, root, objectId)
}

export function attachCameraToObject(cameraId, objectId) {
  if (objectId == null) return detachCameraFromObject(cameraId)
  const root = getObjectRootById(objectId)
  if (root) attachCameraToRoot(cameraId, root, objectId)
}

// On load, saved attachments are an index into the scene-object list (ids don't
// survive a reload). Objects are restored before lights/cameras, so by now that
// index points at the same object again. The saved transform is already relative
// to the object, hence keepLocal.
function reapplyAttachments(saved, metas, attach, objects = useStore.getState().sceneObjects) {
  saved.forEach((item, i) => {
    const idx = item && item.attachedObjectIndex
    const target = idx != null ? objects[idx] : null
    const root = target ? getObjectRootById(target.id) : null
    if (root && metas[i]) attach(metas[i].id, root, target.id, { keepLocal: true })
  })
}
function reapplyLightAttachments(saved, metas, objects) {
  reapplyAttachments(saved, metas, attachLightToRoot, objects)
}
function reapplyCameraAttachments(saved, metas) {
  reapplyAttachments(saved, metas, attachCameraToRoot)
}

export function setCameraToTarget(kind, id) {
  const target = kind === 'camera'
    ? getCameraRigById(id)
    : kind === 'light'
      ? getLightById(id)
      : getObjectRootById(id)
  if (!target) return
  commitFramingChange(() => frameCameraToObject(target))
}

// Auto Rigger source: one scene character / object, as a real textured .glb in its REST pose, plus a
// ready-to-show preview group (grey, translucent, same frame). Works on an export copy: the live scene is
// never touched.
//  * Textures and materials travel with it (a plain geometry file would come back white).
//  * It is written in the object's OWN space: the scene SCALE is kept (so the size matches what you see),
//    but not its position or rotation, so the rigged copy does not inherit "where the original stands".
export async function exportRigSource(id) {
  const root = getObjectRootById(id)
  if (!root) throw new Error('That object is no longer in the scene.')
  suspendSoftCloth()
  const blended = [...state.characters.values()].filter((c) => c.__partRigBodyFollow)
  for (const c of blended) setPartRigBodyFollow(c, false)
  try {
    const [{ GLTFExporter }, { cloneForExport }] = await Promise.all([import('three/examples/jsm/exporters/GLTFExporter.js'), import('./exportPose.js')])
    root.updateWorldMatrix(true, false)
    const model = [...state.characters.values()].find((c) => c.root === root)
    const worldScale = new THREE.Vector3()
    root.matrixWorld.decompose(new THREE.Vector3(), new THREE.Quaternion(), worldScale)
    const ownSpace = (dup) => {
      dup.position.set(0, 0, 0)
      dup.quaternion.identity()
      dup.scale.copy(worldScale)
    }
    // the file: the object in its rest pose, baked to plain geometry that KEEPS its real materials
    // (a skinned file would be misread by Blender; a plain geometry format would lose the textures)
    const dup = cloneForExport(root, { pose: 'rest', restQuats: model?.__poseRestQuats || null })
    ownSpace(dup)
    dup.updateMatrixWorld(true)
    useExportMaterials(root, dup, model, null)
    const src = await bakeRigSource(dup, { name: 'scene-object' })
    return { name: 'scene-object.glb', data: src.data, group: src.group, box: src.box }
  } finally {
    for (const c of blended) setPartRigBodyFollow(c, true)
    resumeSoftCloth()
  }
}
