import * as THREE from 'three'

// ---------------------------------------------------------------------------
// The pieces of an explosion, on the timeline.
//
// An exploded thing leaves ONE new scene object: a model whose parts are the chunks (nodes named chunk_0, chunk_1...),
// with `debris` saying when it goes off, how every chunk flies (baked, see rigidBodies.js) and what it replaces:
//   { start, fps, tracks: [{ p, q }], hides: { objects: [animationKey], characters: [id] }, end, by: 'slice' | 'explode' }
// Nothing is deleted or keyed: before `start` the original shows, after it the chunks do. Take the object away (or undo)
// and the original is simply whole again.
//
// "Shows" is done with Object3D.layers, which the camera, shadows and click-picking all respect, so the person's own
// visible / hidden switches are never touched.
// ---------------------------------------------------------------------------

const isList = (v, unit) => Array.isArray(v) && v.length >= unit && v.length % unit === 0 && v.every(Number.isFinite)

// Clean debris from anywhere (a new explosion, a saved project), or null.
export function normalizeDebris(raw) {
  if (!raw || !Array.isArray(raw.tracks) || !raw.tracks.length) return null
  if (!raw.tracks.every((t) => t && isList(t.p, 3) && isList(t.q, 4) && t.p.length / 3 === t.q.length / 4)) return null
  const start = Math.max(0, Number(raw.start) || 0)
  const fps = Math.min(120, Math.max(1, Number(raw.fps) || 30))
  const frames = Math.max(...raw.tracks.map((t) => t.p.length / 3)) - 1
  return {
    start, fps, tracks: raw.tracks,
    hides: { objects: [...(raw.hides?.objects || [])], characters: [...(raw.hides?.characters || [])] },
    end: Math.max(Number(raw.end) || 0, start + frames / fps),
    ...(raw.by === 'slice' || raw.by === 'explode' ? { by: raw.by } : {}), // unknown in older projects
  }
}

// The same debris after its originals were given new ids / keys (opening or importing a project).
export function remapDebris(debris, characterIds, objectKeys) {
  const map = (list, table) => list.map((id) => table.get(id)).filter((id) => id != null)
  return { ...debris, hides: { objects: map(debris.hides.objects, objectKeys), characters: map(debris.hides.characters, characterIds) } }
}

// The pieces an item was broken into, and the pieces those were broken into in turn.
//   by   only what a 'slice' or an 'explode' made (pieces from older projects do not say, and count as either)
export function piecesOf(sceneObjects, id, by = null) {
  const found = []
  const look = (item, kind) => {
    for (const o of sceneObjects) {
      if (!o.debris || found.includes(o) || (kind && o.debris.by && o.debris.by !== kind)) continue
      const { objects, characters } = o.debris.hides
      if (!(item.isCharacter ? characters.includes(item.id) : objects.includes(item.animationKey))) continue
      found.push(o)
      look(o, null)
    }
  }
  const item = sceneObjects.find((o) => o.id === id)
  if (item) look(item, by)
  return found
}

// Gone off? At exactly `start` the original is still whole.
export const hasBlown = (debris, time) => time > debris.start + 1e-4

// When the last explosion on the timeline has finished.
export function debrisEnd(sceneObjects) {
  return (sceneObjects || []).reduce((end, item) => Math.max(end, item.debris?.end || 0), 0)
}

const chunkNodes = new WeakMap() // root -> its chunk nodes, in track order
function chunksOf(root) {
  let nodes = chunkNodes.get(root)
  if (!nodes) {
    nodes = []
    root.traverse((n) => {
      const m = /^chunk_(\d+)$/.exec(n.name)
      if (m && !n.isMesh) nodes[Number(m[1])] = n
    })
    chunkNodes.set(root, nodes)
  }
  return nodes
}

const _a = new THREE.Quaternion()
const _b = new THREE.Quaternion()
export function poseDebris(root, debris, time) {
  const at = Math.max(0, time - debris.start) * debris.fps
  chunksOf(root).forEach((node, i) => {
    const track = debris.tracks[i]
    if (!track) return
    const end = track.p.length / 3 - 1
    const k = Math.min(Math.floor(at), end)
    const next = Math.min(k + 1, end)
    const f = next > k ? at - k : 0
    const { p, q } = track
    node.position.set(p[k * 3] + (p[next * 3] - p[k * 3]) * f, p[k * 3 + 1] + (p[next * 3 + 1] - p[k * 3 + 1]) * f, p[k * 3 + 2] + (p[next * 3 + 2] - p[k * 3 + 2]) * f)
    node.quaternion.copy(_a.fromArray(q, k * 4).slerp(_b.fromArray(q, next * 4), f))
  })
}

const masked = new Map() // node -> the layers it had before it was put out of sight
const outOfSight = new Set() // the roots, for exports and the like

// Is this root (or something it rides on) blown up, or not yet blown to pieces, at the moment on screen?
export function isBlastHidden(root) {
  if (!outOfSight.size) return false
  for (let n = root; n; n = n.parent) if (outOfSight.has(n)) return true
  return false
}

// Bring the scene in line with the moment. Called before every draw.
//   entries           [{ root, debris }]
//   rootOfObject(key), rootOfCharacter(id)
export function updateDebris(entries, time, { rootOfObject, rootOfCharacter }) {
  if (!entries.length && !masked.size) return
  outOfSight.clear()
  for (const { root, debris } of entries) {
    if (!hasBlown(debris, time)) { outOfSight.add(root); continue }
    poseDebris(root, debris, time)
    if (!root.visible) continue // chunks hidden by hand: the original stays gone only while they stand in for it
    for (const key of debris.hides.objects) { const r = rootOfObject(key); if (r) outOfSight.add(r) }
    for (const id of debris.hides.characters) { const r = rootOfCharacter(id); if (r) outOfSight.add(r) }
  }
  const now = new Set()
  for (const root of outOfSight) root.traverse((n) => now.add(n))
  for (const [node, mask] of masked) {
    if (now.has(node)) continue
    node.layers.mask = mask
    masked.delete(node)
  }
  for (const node of now) {
    if (node.layers.mask === 0) continue
    masked.set(node, node.layers.mask)
    node.layers.mask = 0
  }
}

// A copy of something out of sight must not stay invisible for ever.
export function showCopy(root) {
  root.traverse((n) => { if (n.layers.mask === 0) n.layers.set(0) })
}
