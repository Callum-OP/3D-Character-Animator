import { useStore } from '../store.js'
import { exportPNG, captureAnimationPNGs, getAllTimelineDuration, exportSceneModel, exportFbxModel } from './scene.js'
import { exportAnimationBVH } from './animation.js'
import { hideGizmosForShot } from './exportShot.js'
import { createZip } from './zipStore.js'

// The export actions behind both the Export panel and the title bar's File > Export menu, so a
// file saved from either place is produced by the same code and can't drift apart.
// Each one returns { ok, message } — the message is what to show the person.

// Rigged formats carry the skeleton and materials; static ones are geometry only (see exportStatic.js).
export const MODEL_FORMATS = [
  { value: 'glb', ext: 'glb', rigged: true, label: 'GLB (.glb)', hint: 'Recommended. One file with the skeleton, skin weights, materials and textures. Opens in Blender, Unity, Godot and most 3D tools.' },
  { value: 'gltf', ext: 'gltf', rigged: true, label: 'glTF (.gltf)', hint: 'The same content as GLB, written as readable JSON with the textures embedded.' },
  { value: 'fbx', ext: 'fbx', rigged: true, needsBlender: true, label: 'FBX (.fbx)', hint: 'Skeleton, materials, textures and the selected animation in one file. For Unity, Unreal, Maya and other tools that prefer FBX. Written by your own copy of Blender.' },
  { value: 'obj', ext: 'obj', rigged: false, label: 'OBJ (.obj)', hint: 'Posed shape and UVs only — no skeleton, animation or materials. Opens almost anywhere.' },
  { value: 'stl', ext: 'stl', rigged: false, label: 'STL (.stl)', hint: 'Posed shape only, no colours or UVs. Made for 3D printing and CAD.' },
  { value: 'ply', ext: 'ply', rigged: false, label: 'PLY (.ply)', hint: 'Posed shape with UVs and vertex colours, no skeleton or materials.' },
]

function download(blobOrUrl, filename, revokeAfterMs = 0) {
  const url = typeof blobOrUrl === 'string' ? blobOrUrl : URL.createObjectURL(blobOrUrl)
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  a.click()
  if (typeof blobOrUrl !== 'string') {
    if (revokeAfterMs) setTimeout(() => URL.revokeObjectURL(url), revokeAfterMs)
    else URL.revokeObjectURL(url)
  }
}

// The current view as a PNG, at the Export panel's scale, with gizmos and helpers hidden.
export function saveImagePNG(name = 'render') {
  const restoreGizmos = hideGizmosForShot()
  let size = null
  try {
    size = exportPNG(useStore.getState().exportScale, name)
  } finally {
    restoreGizmos()
  }
  if (!size) return { ok: false, message: 'Could not save the image right now.' }
  return {
    ok: true,
    message: `Saved a ${size.width}×${size.height} PNG${size.clamped ? ' (reduced to what your GPU supports)' : ''}.`,
  }
}

// Every animation frame as a numbered PNG in one zip, in order — for programs that take an image
// sequence but can't paste several images. onProgress(frame, total) is optional.
export async function saveFramesZip(name = 'render', onProgress) {
  const s = useStore.getState()
  const fps = s.exportVideoFps
  const duration = getAllTimelineDuration({ stopAtFirstClipEnd: s.stopAtFirstClipEnd })
  if (!(duration > 0)) return { ok: false, message: 'Nothing to save — make or select an animation first.' }
  const frameCount = Math.ceil(duration * fps) + 1
  const digits = Math.max(5, String(frameCount).length)
  const prefix = name.replace(/[^A-Za-z0-9._-]+/g, '_') || 'frame'
  const zip = createZip()
  const progressInterval = Math.max(1, Math.floor(frameCount / 100))
  onProgress?.(0, frameCount)
  const restoreGizmos = hideGizmosForShot()
  try {
    const result = await captureAnimationPNGs(fps, s.exportScale, async (blob, frame, total) => {
      await zip.add(`${prefix}_${String(frame + 1).padStart(digits, '0')}.png`, blob)
      if ((frame + 1) % progressInterval === 0 || frame + 1 === total) onProgress?.(frame + 1, total)
    })
    download(zip.finish(), `${prefix}_frames.zip`, 60000)
    return { ok: true, message: `Saved ${result.count} images at ${fps} fps as ${prefix}_frames.zip, numbered in order.` }
  } catch (error) {
    return { ok: false, message: `Could not save animation frames: ${error?.message || String(error)}` }
  } finally {
    restoreGizmos()
  }
}

// A clip name as a file name: drops a leading armature prefix ("Armature|Walk" → "Walk") and any characters
// Windows / macOS won't allow in a file name. Empty if nothing usable is left.
export function clipFileName(clipName) {
  const base = String(clipName || '').split('|').pop()
  // eslint-disable-next-line no-control-regex
  return base.replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_').replace(/[. ]+$/, '').trim()
}

// The current animation as a .bvh file. It is named after the clip being exported; a keyframed (edit) animation has no clip name, so it
// falls back to `name` (the character's name).
// `applySpeed`: bake the Animate panel's playback speed into the file. Left out, the Export panel's
// "Apply playback speed" setting decides; off, the file keeps the original timing.
export function saveBVH(name = 'render', { applySpeed } = {}) {
  const s = useStore.getState()
  if (applySpeed === undefined) applySpeed = !!s.exportBvhApplySpeed
  const speed = applySpeed && Number(s.speed) > 0 ? Number(s.speed) : 1
  const text = exportAnimationBVH(s.animData, s.animFps, s.animDuration, s.activeClipName, s.playbackSource, {
    inPlace: s.removeClipMovement,
    speed,
  })
  if (!text) return { ok: false, message: 'Nothing to export — make an in-app animation first.' }
  const fileName = `${(s.playbackSource === 'clip' && clipFileName(s.activeClipName)) || name}.bvh`
  download(new Blob([text], { type: 'text/plain' }), fileName)
  return {
    ok: true,
    message: speed !== 1 ? `Animation exported as ${fileName} at ${speed}× speed.` : `Animation exported as ${fileName}.`,
  }
}

// The Export panel's "Leave out hidden objects and parts", which File > Export follows too.
const hiddenOption = () => (useStore.getState().exportSkipHidden === false ? { includeHidden: true } : {})

// The whole scene as a 3D file. Pose / look / combine follow the Export panel's defaults unless given.
export async function saveSceneModel(format, name = 'scene', { poseMode, bakeLook = false, combineMeshes = false, animation = true, onStatus } = {}) {
  const info = MODEL_FORMATS.find((f) => f.value === format) || MODEL_FORMATS[0]
  if (info.value === 'fbx') {
    return exportFbxModel('fbx', name, { animation, poseMode: poseMode === 'rest' ? 'rest' : 'current', bakeLook, combineMeshes, onStatus, ...hiddenOption() })
  }
  const pose = poseMode || (info.rigged ? 'baked' : 'current')
  return exportSceneModel(info.value, name, pose, { bakeLook: info.rigged && bakeLook, combineMeshes, ...hiddenOption() })
}

// FBX and Unity files are written by the user's own Blender, which only the desktop app can start.
export const canExportFbx = () => typeof window !== 'undefined' && !!window.animare?.blender?.exportFbx
export const FBX_NEEDS_DESKTOP = 'Needs the desktop app and Blender 2.80 or newer (free from blender.org).'

// Every character and object as its own .fbx in one .unitypackage, import settings included.
// clips: 'all' | 'current' | 'none'; rig: 'auto' | 'humanoid' | 'generic'.
// "Add physics setup" (exportUnityPhysics) is a saved setting, so File > Export follows it too.
export async function saveUnityPackage(name = 'scene', { clips = 'all', rig = 'auto', bakeLook = false, combineMeshes = false, onStatus } = {}) {
  return exportFbxModel('unity', name, { clips, rig, bakeLook, combineMeshes, physics: useStore.getState().exportUnityPhysics === true, onStatus, ...hiddenOption() })
}
