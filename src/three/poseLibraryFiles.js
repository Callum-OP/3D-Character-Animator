import * as THREE from 'three'
import { bvhInfo, bvhSingleFrame } from './bvhText.js'
import { animationThumbFromClipJSON } from './poseThumb.js'
import { bvhTextThumb, loadPresetText, prettify } from './poseLibraryPresets.js'
import { captureLibraryRig, libraryPoseClip, restoreSource } from './libraryRetarget.js'
import { cleanTypeName, putEntry } from './poseLibraryStore.js'

// ---------------------------------------------------------------------------
// Getting files into and out of the Pose Library.
//
// Import: a .bvh is kept as its own text (entry.data.bvh) and from then on is treated exactly like a shipped preset:
// the same retargeting, previews and thumbnails. A model file (FBX, glTF, Collada, .blend, zip…) is opened off-screen,
// its animation clips are read, empty or duplicate ones are dropped, and each one left is saved the way "Save current
// clip" saves one: the clip with the rest rig it was made for (entry.data = { clip, rig }).
//
// Export: any body pose or animation in the library, preset, imported or saved, can be written out as a .bvh file.
// ---------------------------------------------------------------------------

// Model formats that can carry animation clips.
export const MODEL_ANIMATION_EXTENSIONS = ['fbx', 'glb', 'gltf', 'dae', 'blend', 'zip', 'rar']

const extOf = (name) => (/\.([^.]+)$/.exec(String(name || ''))?.[1] || '').toLowerCase()
const stemOf = (name) => String(name || '').replace(/^.*[\\/]/, '').replace(/\.[^.]+$/, '')

// The file types the import button takes for one tab.
export function importAccept(kind) {
  return kind === 'animation' ? ['.bvh', ...MODEL_ANIMATION_EXTENSIONS.map((e) => `.${e}`)].join(',') : '.bvh'
}

// ---- Entries that are BVH text (presets and imported files) ------------------------------------------------

export function isBVHEntry(entry) {
  if (entry?.kind === 'face') return false // face expressions are shape-key values, never BVH
  return entry?.source === 'preset' || typeof entry?.data?.bvh === 'string'
}

// The whole BVH text of a preset or an imported file.
export async function entryBVHText(entry) {
  if (entry?.source === 'preset') return loadPresetText(entry)
  if (typeof entry?.data?.bvh === 'string') return entry.data.bvh
  throw new Error(`"${entry?.name || 'This entry'}" is not a BVH file.`)
}

// The one-frame BVH a body or hand pose uses: the file's last frame.
export async function entryPoseText(entry) {
  const text = await entryBVHText(entry)
  return bvhSingleFrame(text, Math.max(0, (bvhInfo(text)?.frames || 1) - 1))
}

// ---- Picking the clips worth keeping out of a model file ---------------------------------------------------

const MOVE_EPS = 1e-5

// Whether a track's values ever leave where they start (a quaternion and its negation are the same rotation).
function trackMoves(track, isQuat) {
  const size = track.getValueSize()
  const v = track.values
  if (track.times.length < 2 || v.length < size * 2) return false
  for (let i = size; i < v.length; i += size) {
    if (isQuat) {
      const dot = Math.abs(v[0] * v[i] + v[1] * v[i + 1] + v[2] * v[i + 2] + v[3] * v[i + 3])
      if (1 - dot > MOVE_EPS) return true
    } else {
      for (let k = 0; k < size; k++) if (Math.abs(v[k] - v[i + k]) > Math.max(MOVE_EPS, Math.abs(v[k]) * 1e-5)) return true
    }
  }
  return false
}

function trackTarget(track) {
  try {
    const b = THREE.PropertyBinding.parseTrackName(track.name)
    return { id: b.objectName === 'bones' ? b.objectIndex : b.nodeName, property: b.propertyName }
  } catch {
    return null
  }
}

// A short fingerprint of a moving track, so two copies of the same take count as one.
function trackPrint(track) {
  const v = track.values
  const size = track.getValueSize()
  const at = (i) => Array.from(v.slice(i * size, i * size + size)).map((x) => x.toFixed(3)).join(',')
  const n = track.times.length
  return `${track.name}:${n}:${at(0)}:${at(Math.floor(n / 2))}:${at(n - 1)}`
}

// The clips of a model that really animate its skeleton, each cut down to the tracks that drive the rig (bone
// rotations and positions). Clips with no length, clips whose bones never move (a T-pose "Take 001", a bind-pose
// placeholder) and exact copies of a clip already picked are left out. `nodes` are the rig's objects (bones and the
// non-bone parents between them).
export function pickLibraryClips(clips, nodes) {
  const ids = new Set()
  const bones = new Set()
  for (const node of nodes) {
    ids.add(node.name); ids.add(node.uuid)
    if (node.isBone) { bones.add(node.name); bones.add(node.uuid) }
  }
  const seen = new Set()
  const out = []
  for (const clip of clips || []) {
    if (!(clip?.duration > 1e-3)) continue
    const tracks = []
    const prints = []
    let moving = 0
    for (const track of clip.tracks) {
      const target = trackTarget(track)
      if (!target || !ids.has(target.id)) continue
      if (!['quaternion', 'position', 'scale'].includes(target.property)) continue
      tracks.push(track)
      if (target.property !== 'scale' && bones.has(target.id) && trackMoves(track, target.property === 'quaternion')) {
        moving++
        prints.push(trackPrint(track))
      }
    }
    if (!moving) continue
    const key = `${clip.duration.toFixed(3)}|${prints.sort().join('|')}`
    if (seen.has(key)) continue
    seen.add(key)
    out.push(new THREE.AnimationClip(clip.name, clip.duration, tracks))
  }
  return out
}

// Clip names from files are often meaningless ("mixamo.com", "Take 001", "Armature|Action"); use the file's name when
// there is one clip, and "File - Clip" when there are several.
function clipEntryName(file, clip, count) {
  const stem = prettify(stemOf(file.name)) || 'Imported clip'
  if (count <= 1) return stem
  const own = String(clip.name || '').split('|').filter(Boolean).pop() || ''
  return own ? `${stem} - ${own}` : stem
}

// ---- Import ----------------------------------------------------------------------------------------------

async function importBVHFile(file, kind, category) {
  const text = await file.text()
  const info = bvhInfo(text)
  if (!/^\s*HIERARCHY/i.test(text) || !info) throw new Error('not a BVH file')
  if (kind === 'animation' && info.frames < 2) throw new Error('only one frame - add it on the Body tab as a pose')
  let thumb
  try {
    thumb = await bvhTextThumb(text, kind, file.name)
  } catch {
    throw new Error('could not be read as BVH')
  }
  if (kind === 'hand' && !thumb.segs?.length) throw new Error('has no finger bones the library can recognise')
  return [await putEntry({
    kind,
    name: prettify(stemOf(file.name)) || 'Imported',
    ...category,
    importedFrom: file.name,
    thumb,
    data: { bvh: text },
  })]
}

async function importModelFile(file, category) {
  const { loadModel, disposeObject } = await import('./loadModel.js')
  const parsed = await loadModel(file, { autoDecimate: false })
  try {
    const bones = parsed.bones || []
    if (!bones.length) throw new Error('has no skeleton')
    if (!parsed.clips?.length) throw new Error('has no animations')
    if (new Set(bones.map((b) => b.name)).size !== bones.length) throw new Error('has bones with the same name, so its clips cannot be retargeted')
    parsed.root.updateWorldMatrix(true, true)
    const model = { root: parsed.root, bones }
    const rig = captureLibraryRig(model)
    const nodes = []
    const inRig = new Set(rig.nodes.map((n) => n.uuid))
    parsed.root.traverse((o) => { if (inRig.has(o.uuid)) nodes.push(o) })
    const clips = pickLibraryClips(parsed.clips, nodes)
    if (!clips.length) throw new Error('only has empty animations (nothing in them moves)')
    const added = []
    for (const clip of clips) {
      const json = { clip: clip.toJSON(), meshTracks: null, morphTracks: null, editKeys: null, groundY: null, inPlace: null }
      added.push(await putEntry({
        kind: 'animation',
        name: clipEntryName(file, clip, clips.length),
        ...category,
        importedFrom: file.name,
        thumb: animationThumbFromClipJSON(json, bones),
        data: { clip: json, rig },
      }))
    }
    return added
  } finally {
    disposeObject(parsed.root)
  }
}

// Add files to the library under the tab `kind`, filed under `category` (a type) when given. A .bvh becomes one
// entry; a model file (animation tab only) one entry per animation in it. Files that cannot be used are reported, not
// thrown. Resolves with { added: entries, skipped: [{ name, reason }] }.
export async function importFilesToLibrary(files, kind, category = '') {
  const clean = cleanTypeName(category)
  const field = clean ? { category: clean } : {}
  const added = []
  const skipped = []
  for (const file of files || []) {
    const ext = extOf(file.name)
    try {
      if (ext === 'bvh') added.push(...await importBVHFile(file, kind, field))
      else if (MODEL_ANIMATION_EXTENSIONS.includes(ext)) {
        if (kind !== 'animation') throw new Error('model files go on the Animation tab')
        added.push(...await importModelFile(file, field))
      } else throw new Error(kind === 'animation' ? 'not a BVH or a model with animations' : 'not a BVH file')
    } catch (e) {
      skipped.push({ name: file.name, reason: e?.message || String(e) })
    }
  }
  return { added, skipped }
}

// What to tell the person after an import.
export function describeImport({ added, skipped }) {
  const parts = []
  if (added.length) parts.push(`Added ${added.length} ${added.length === 1 ? 'entry' : 'entries'} to your library.`)
  else parts.push('Nothing was added.')
  for (const s of skipped.slice(0, 4)) parts.push(`${s.name}: ${s.reason}.`)
  if (skipped.length > 4) parts.push(`…and ${skipped.length - 4} more files skipped.`)
  return parts.join(' ')
}

// ---- Export ----------------------------------------------------------------------------------------------

const f8 = (n) => (Math.abs(n) < 1e-9 ? 0 : n).toFixed(6)
const RAD2DEG = 180 / Math.PI

// Write `clip` playing on a detached skeleton as BVH text, the same way Export > BVH writes a character's
// animation: each joint's rotation relative to its parent joint's world orientation (so scaled or mirrored parents
// come out right), the root's world position, facing turned to +Z, and the rest pose kept in a closing
// "# AnimareRestPose" line so the file retargets exactly when it comes back in. `root` is the rig's top object and
// `bones` its joints; tracks may name a bone by its name or by `ids` (a map of saved uuid -> bone name).
export function skeletonClipToBVH({ root, bones }, clip, { fps = 30, ids = null } = {}) {
  if (!bones?.length) return null
  const boneSet = new Set(bones)
  const parentOf = (b) => { let p = b.parent; while (p && !boneSet.has(p)) p = p.parent; return p || null }
  const childrenOf = new Map(bones.map((b) => [b, []]))
  const roots = []
  for (const b of bones) {
    const p = parentOf(b)
    if (p) childrenOf.get(p).push(b)
    else roots.push(b)
  }
  const count = (b) => 1 + childrenOf.get(b).reduce((n, c) => n + count(c), 0)
  const rootBone = roots.sort((x, y) => count(y) - count(x))[0]

  // The tracks, bound to the objects they move.
  const byName = new Map()
  root.traverse((o) => { if (o.name && !byName.has(o.name)) byName.set(o.name, o) })
  const bound = []
  for (const track of clip?.tracks || []) {
    const target = trackTarget(track)
    if (!target || !['quaternion', 'position', 'scale'].includes(target.property)) continue
    const node = byName.get(ids?.get(target.id) || target.id)
    if (node) bound.push({ node, property: target.property, interp: track.createInterpolant() })
  }

  const rest = []
  root.traverse((o) => { if (o !== root) rest.push({ o, p: o.position.clone(), q: o.quaternion.clone(), s: o.scale.clone() }) })
  const toRest = () => { for (const r of rest) { r.o.position.copy(r.p); r.o.quaternion.copy(r.q); r.o.scale.copy(r.s) } }

  toRest()
  root.updateMatrixWorld(true)
  const wq = (b) => b.getWorldQuaternion(new THREE.Quaternion())
  const restOffsets = new Map()
  const restRotations = new Map()
  for (const b of bones) {
    const p = b === rootBone ? null : parentOf(b)
    if (!p) { restOffsets.set(b, new THREE.Vector3()); restRotations.set(b, wq(b)); continue }
    const inv = wq(p).invert()
    restOffsets.set(b, b.getWorldPosition(new THREE.Vector3()).sub(p.getWorldPosition(new THREE.Vector3())).applyQuaternion(inv))
    restRotations.set(b, wq(b).premultiply(inv))
  }
  const restRootPosition = rootBone.getWorldPosition(new THREE.Vector3())

  const duration = Math.max(0, Number(clip?.duration) || 0)
  const numFrames = duration > 0 ? Math.max(2, Math.round(duration * fps) + 1) : 1
  const frameTime = numFrames > 1 ? duration / (numFrames - 1) : 1 / fps
  const order = []
  const collect = (b) => { order.push(b); for (const c of childrenOf.get(b)) collect(c) }
  collect(rootBone)

  const e = new THREE.Euler()
  const frames = []
  let frame0Root = null
  for (let f = 0; f < numFrames; f++) {
    const t = f * frameTime
    toRest()
    for (const { node, property, interp } of bound) {
      const v = interp.evaluate(t)
      if (property === 'quaternion') node.quaternion.set(v[0], v[1], v[2], v[3]).normalize()
      else node[property].set(v[0], v[1], v[2])
    }
    root.updateMatrixWorld(true)
    const rot = new Map()
    for (const b of order) {
      const q = wq(b)
      if (b !== rootBone) q.premultiply(wq(parentOf(b)).invert())
      else if (f === 0) frame0Root = q.clone()
      rot.set(b, q)
    }
    frames.push({ rot, rootPos: rootBone.getWorldPosition(new THREE.Vector3()) })
  }
  toRest()
  root.updateMatrixWorld(true)

  // Face +Z, like Export > BVH.
  const yawCancel = new THREE.Quaternion()
  if (frame0Root) {
    const fwd = new THREE.Vector3(0, 0, 1).applyQuaternion(frame0Root)
    if (Math.abs(fwd.y) < 0.9) yawCancel.setFromAxisAngle(new THREE.Vector3(0, 1, 0), -Math.atan2(fwd.x, fwd.z))
  }

  let out = 'HIERARCHY\n'
  const write = (b, depth) => {
    const pad = '\t'.repeat(depth)
    const isRoot = b === rootBone
    const off = restOffsets.get(b)
    out += `${pad}${isRoot ? 'ROOT' : 'JOINT'} ${b.name || 'bone'}\n${pad}{\n`
    out += `${pad}\tOFFSET ${f8(off.x)} ${f8(off.y)} ${f8(off.z)}\n`
    out += isRoot
      ? `${pad}\tCHANNELS 6 Xposition Yposition Zposition Zrotation Xrotation Yrotation\n`
      : `${pad}\tCHANNELS 3 Zrotation Xrotation Yrotation\n`
    const kids = childrenOf.get(b)
    if (!kids.length) {
      const len = off.length() || 0.1
      out += `${pad}\tEnd Site\n${pad}\t{\n${pad}\t\tOFFSET 0 ${f8(len)} 0\n${pad}\t}\n`
    } else for (const k of kids) write(k, depth + 1)
    out += `${pad}}\n`
  }
  write(rootBone, 0)

  out += `MOTION\nFrames: ${numFrames}\nFrame Time: ${frameTime.toFixed(9)}\n`
  for (const fr of frames) {
    const parts = []
    for (const b of order) {
      const q = fr.rot.get(b)
      if (b === rootBone) {
        q.premultiply(yawCancel)
        const p = fr.rootPos.applyQuaternion(yawCancel)
        parts.push(f8(p.x), f8(p.y), f8(p.z))
      }
      e.setFromQuaternion(q, 'ZXY')
      parts.push(f8(e.z * RAD2DEG), f8(e.x * RAD2DEG), f8(e.y * RAD2DEG))
    }
    out += parts.join(' ') + '\n'
  }
  const restPose = {
    root: restRootPosition.applyQuaternion(yawCancel).toArray(),
    rotations: order.map((b) => {
      const q = restRotations.get(b).clone()
      if (b === rootBone) q.premultiply(yawCancel)
      return q.toArray()
    }),
  }
  out += `# AnimareRestPose ${JSON.stringify(restPose)}\n`
  return out
}

// Whether an entry can be written out as BVH, and if not, why: { ok, reason }.
export function exportability(entry) {
  if (!entry) return { ok: false, reason: 'Nothing to export.' }
  if (entry.kind === 'face') return { ok: false, reason: 'Face expressions are shape-key values, not bone motion, so they cannot be exported as BVH.' }
  if (entry.source === 'basic' || entry.kind === 'hand' && !isBVHEntry(entry)) {
    return { ok: false, reason: 'Hand poses made in the app are stored finger by finger, so they cannot be exported as BVH.' }
  }
  if (isBVHEntry(entry)) return { ok: true }
  if (!entry.data?.rig) {
    return { ok: false, reason: 'This entry was saved before the library kept its source rig, so it cannot be exported. Save it again from its character.' }
  }
  if (entry.kind === 'animation' && entry.data?.clip) return { ok: true }
  if (entry.kind === 'body' && entry.data?.bones) return { ok: true }
  return { ok: false, reason: 'This entry has nothing to export.' }
}

// A library entry as BVH text. Presets and imported BVHs are given back unchanged; saved and imported clips and saved
// poses are written from their source rig. Resolves with { text, fileName }.
export async function entryToBVH(entry, { fps = 30 } = {}) {
  const check = exportability(entry)
  if (!check.ok) throw new Error(check.reason)
  const fileName = `${safeFileName(entry.name) || 'pose'}.bvh`
  if (isBVHEntry(entry)) return { text: await entryBVHText(entry), fileName }
  const skeleton = restoreSource(entry.data.rig)
  const ids = new Map()
  for (const node of entry.data.rig.nodes) ids.set(node.uuid, node.name)
  const json = entry.kind === 'animation' ? entry.data.clip : libraryPoseClip(entry.data.bones, entry.data.positionOffsets, entry.data.rig)
  const clip = THREE.AnimationClip.parse(json?.clip || json)
  const text = skeletonClipToBVH(skeleton, clip, { fps, ids })
  if (!text) throw new Error('This entry has no skeleton to export.')
  return { text, fileName }
}

export function safeFileName(name) {
  // eslint-disable-next-line no-control-regex
  return String(name || '').replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_').replace(/[. ]+$/, '').trim()
}

export function downloadBlob(blob, fileName) {
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = fileName
  a.click()
  setTimeout(() => URL.revokeObjectURL(url), 30000)
}

// Every exportable entry in `entries` as BVH files in one zip (names made unique). Resolves with
// { blob, count, skipped }.
export async function entriesToBVHZip(entries, { fps = 30 } = {}) {
  const { createZip } = await import('./zipStore.js')
  const zip = createZip()
  const used = new Set()
  let count = 0
  let skipped = 0
  for (const entry of entries) {
    if (!exportability(entry).ok) { skipped++; continue }
    try {
      const { text, fileName } = await entryToBVH(entry, { fps })
      let name = fileName
      for (let n = 2; used.has(name.toLowerCase()); n++) name = fileName.replace(/\.bvh$/, ` (${n}).bvh`)
      used.add(name.toLowerCase())
      await zip.add(name, new Blob([text], { type: 'text/plain' }))
      count++
    } catch {
      skipped++
    }
  }
  return { blob: zip.finish(), count, skipped }
}
