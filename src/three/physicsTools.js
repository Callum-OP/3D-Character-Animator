import * as THREE from 'three'
import { useStore } from '../store.js'
import { getObjectRootById, getObjectMeshesById, setObjectTransform } from './objects.js'
import {
  addObjectFile, addParticleEffect, applyModelMaterials, getCharacterModels, getGroundY, getPartExportLook, getSceneMoment, getViewportCameraData,
  recordObjectsAdded, setObjectDebrisById, setObjectStyleById,
} from './scene.js'
import { recordDiscreteKeyframeEdit } from './keyframeHistory.js'
import { pauseAll, playAll, scrubAll } from './globalTransport.js'
import { isBlastHidden } from './debris.js'
import { makeBody, seededRandom, simulateRigidBodies, thinKeys } from './rigidBodies.js'
import { chunkGeometries, collectSoup, flatTriangles, fractureSoup } from './fracture.js'
import { withExportSafeMaterials } from './materialUserData.js'
import { safeFileStem } from './extractParts.js'

// ---------------------------------------------------------------------------
// Ragdoll for objects, and explosions for objects and characters.
//
// Both start from what is on screen at the playhead, work the whole fall out at once (rigidBodies.js) and put the result
// on the timeline: a falling object gets ordinary movement keys, an explosion becomes one new object (debris.js).
// ---------------------------------------------------------------------------

export const EXPLODE_LIMITS = { pieces: [4, 60], strength: [1, 12] }
export const PUSH_DIRECTIONS = [
  { id: 'right', label: 'Right' }, { id: 'left', label: 'Left' }, { id: 'away', label: 'Away from view' }, { id: 'toward', label: 'Toward view' },
]
const MAX_TRIANGLES = 600000

const inSight = (node) => {
  for (let n = node; n; n = n.parent) if (!n.visible) return false
  return !isBlastHidden(node)
}

// Every real part of the scene's characters and models that can be seen, as { mesh, root }.
function visibleParts() {
  const s = useStore.getState()
  const out = []
  for (const { model } of getCharacterModels()) for (const mesh of model.meshes) if (inSight(mesh)) out.push({ mesh, root: model.root })
  for (const item of s.sceneObjects) {
    if (item.isCharacter || item.kind !== 'model') continue
    for (const mesh of getObjectMeshesById(item.id)) if (inSight(mesh)) out.push({ mesh, root: getObjectRootById(item.id) })
  }
  return out
}

const isUnder = (node, roots) => {
  for (let n = node; n; n = n.parent) if (roots.has(n)) return true
  return false
}

const trianglesOf = (meshes) => flatTriangles(collectSoup(meshes))

// Gravity suits the size the people in the scene are drawn at (some rigs are ten times too big).
function worldScale() {
  let tallest = 0
  for (const { model } of getCharacterModels()) {
    tallest = Math.max(tallest, new THREE.Box3().setFromObject(model.root).getSize(new THREE.Vector3()).y)
  }
  const scale = tallest / 1.7
  return scale > 3 || (scale > 0 && scale < 0.33) ? scale : 1
}

// Show it: everything goes to the moment it starts, then plays on from there.
function playFrom(time) {
  scrubAll(time)
  playAll()
}

function pushDirection(id) {
  const view = getViewportCameraData()
  const away = new THREE.Vector3(0, 0, -1)
  if (view?.position && view?.target) away.fromArray(view.target).sub(new THREE.Vector3().fromArray(view.position)).setY(0)
  if (away.lengthSq() < 1e-6) away.set(0, 0, -1)
  away.normalize()
  if (id === 'away') return away
  if (id === 'toward') return away.negate()
  const right = new THREE.Vector3(-away.z, 0, away.x)
  return id === 'left' ? right.negate() : right
}

// Let objects fall from where they are. push 0..1: how hard they are knocked (0 = only dropped).
export function ragdollObjects(ids, { push = 0.5, direction = 'right' } = {}) {
  const st = useStore.getState
  const s = st()
  const items = [...new Set(ids)].map((id) => s.sceneObjects.find((o) => o.id === id)).filter((o) => o && !o.isCharacter && o.kind === 'model')
  const loose = items.filter((o) => {
    const track = s.objectAttachmentData?.[o.animationKey]
    return !o.attachedBoneName && o.attachedToObjectId == null && !track?.keys?.length && !track?.base
  })
  if (!items.length) return { ok: false, message: 'Select a 3D object first.' }
  if (!loose.length) return { ok: false, message: 'It is attached to something (or uses Pick up / release). Release it first, then let it fall.' }
  pauseAll()
  const time = getSceneMoment()
  const scale = worldScale()
  const parts = visibleParts()
  const fallers = loose.map((item) => {
    const root = getObjectRootById(item.id)
    root.updateWorldMatrix(true, true)
    return { item, root, triangles: trianglesOf(parts.filter((p) => isUnder(p.mesh, new Set([root]))).map((p) => p.mesh)) }
  }).filter((f) => f.triangles.length && f.triangles.length / 9 <= MAX_TRIANGLES)
  if (!fallers.length) return { ok: false, message: 'Nothing of it can be seen at this moment, or it is too detailed to drop.' }

  const mine = new Set(fallers.map((f) => f.root))
  const world = trianglesOf(parts.filter((p) => !isUnder(p.mesh, mine)).map((p) => p.mesh))
  const d = pushDirection(direction)
  const bodies = fallers.map(({ root, triangles }, i) => {
    const body = makeBody(triangles, { quaternion: root.quaternion.toArray(), points: 44, random: seededRandom(i + 1) })
    // How fast it must turn about its far bottom edge to just tip over; the push is a share of a bit more than that.
    let low = Infinity
    let reach = 0
    for (let k = 0; k < triangles.length; k += 3) {
      low = Math.min(low, triangles[k + 1])
      reach = Math.max(reach, (triangles[k] - body.center[0]) * d.x + (triangles[k + 2] - body.center[2]) * d.z)
    }
    const height = Math.max(body.center[1] - low, 1e-4)
    const r = Math.hypot(height, reach)
    const need = Math.sqrt((1.5 * 9.8 * scale * Math.max(r - height, 0.02 * r)) / (r * r))
    const w = Math.min(need * push * 2.5, (3.5 * scale) / r)
    body.velocity = [d.x * height * w, reach * w, d.z * height * w]
    body.spin = [d.z * w, 0, -d.x * w] // about the level axis square to the push
    return body
  })
  const run = simulateRigidBodies(bodies, { world, groundY: getGroundY(), scale, fps: s.animFps, maxDuration: 6 })

  const patch = {}
  fallers.forEach(({ item, root }, i) => {
    const body = bodies[i]
    const back = new THREE.Quaternion(...body.quaternion).invert()
    const offset = root.position.clone().sub(new THREE.Vector3(...body.center))
    const { p, q } = run.tracks[i]
    const keys = []
    for (let f = 0; f < p.length / 3; f++) {
      const turned = new THREE.Quaternion().fromArray(q, f * 4).multiply(back)
      keys.push({
        time: Math.round((time + f / run.fps) * 1e6) / 1e6,
        position: offset.clone().applyQuaternion(turned).add(new THREE.Vector3().fromArray(p, f * 3)).toArray(),
        quaternion: turned.multiply(root.quaternion).toArray(),
        scale: root.scale.toArray(),
      })
    }
    Object.assign(keys[0], { position: root.position.toArray(), quaternion: root.quaternion.toArray() }) // exactly where it stood
    // Keys from before the fall stay; anything after it would pull the object back up.
    const before = (s.objectAnimData[item.animationKey] || []).filter((key) => key.time < time - 1e-4)
    patch[item.animationKey] = [...before, ...thinKeys(keys, { position: 0.003 * scale })]
  })
  const end = time + run.duration
  recordDiscreteKeyframeEdit(() => useStore.setState((now) => ({
    objectAnimData: { ...now.objectAnimData, ...patch },
    objectAnimDuration: Math.max(now.objectAnimDuration || 2, Math.ceil(end * 10) / 10),
  })))
  playFrom(time)
  const left = items.length - fallers.length
  return {
    ok: true,
    message: `${fallers.length === 1 ? fallers[0].item.name : `${fallers.length} objects`} fell at ${time.toFixed(2)}s. The fall is saved as movement keys.` +
      (left ? ` ${left} left out (attached or hidden).` : ''),
  }
}

// Blow a character or an object to pieces at the playhead.
export async function explodeItem(id, { pieces = 20, strength = 5, effects = true, seed = 1 } = {}) {
  const st = useStore.getState
  const item = st().sceneObjects.find((o) => String(o.id) === String(id))
  if (!item || (!item.isCharacter && item.kind !== 'model')) return { ok: false, message: 'Select a character or a 3D object first.' }
  pauseAll()
  const time = getSceneMoment()
  const root = getObjectRootById(item.id)
  if (isBlastHidden(root)) return { ok: false, message: 'It has already exploded at this point. Move the playhead to before that.' }
  root.updateWorldMatrix(true, true)
  const parts = visibleParts()
  const mine = new Set([root])
  // What it wears or carries goes up with it.
  const meshes = parts.filter((p) => isUnder(p.mesh, mine)).map((p) => p.mesh)
  const soup = collectSoup(meshes, getPartExportLook)
  if (!soup.tris.length) return { ok: false, message: 'Nothing of it can be seen at this moment.' }
  if (soup.tris.length / 4 > MAX_TRIANGLES) return { ok: false, message: 'It is too detailed to break up. Reduce its triangles first.' }

  const count = Math.round(THREE.MathUtils.clamp(pieces, ...EXPLODE_LIMITS.pieces))
  const power = THREE.MathUtils.clamp(strength, ...EXPLODE_LIMITS.strength)
  const random = seededRandom(seed * 7919)
  const box = new THREE.Box3().setFromArray(flatTriangles(soup))
  const size = box.getSize(new THREE.Vector3())
  const reach = Math.max(size.x, size.y, size.z, 1e-3)
  const chunks = fractureSoup(soup, count, random)
  const scale = worldScale()

  // Everything is thrown from a little below the middle, so the pieces go up as well as out.
  const from = box.getCenter(new THREE.Vector3())
  from.y -= size.y * 0.2
  const speed = power * scale * THREE.MathUtils.clamp(Math.sqrt(reach / (1.7 * scale)), 0.65, 2.5)
  const bodies = chunks.map((tris) => {
    const body = makeBody(flatTriangles(soup, tris), { points: 18, random, solid: 0.72 })
    const out = new THREE.Vector3(...body.center).sub(from)
    if (out.lengthSq() < 1e-10) out.set(0, 1, 0)
    out.normalize()
    out.add(new THREE.Vector3(random() - 0.5, random() * 0.7, random() - 0.5).multiplyScalar(0.7)).normalize()
    body.velocity = out.multiplyScalar(speed * (0.55 + 0.75 * random())).toArray()
    body.spin = [0, 0, 0].map(() => (random() - 0.5) * power * 3.2)
    return body
  })
  const world = trianglesOf(parts.filter((p) => !isUnder(p.mesh, mine)).map((p) => p.mesh))
  const run = simulateRigidBodies(bodies, { world, groundY: getGroundY(), scale, fps: 30, maxDuration: 7 })

  // The new object's file: one node per chunk, its middle as its origin, around a pivot under the original.
  const pivot = new THREE.Vector3((box.min.x + box.max.x) / 2, box.min.y, (box.min.z + box.max.z) / 2)
  const name = `${item.name} pieces`
  const group = new THREE.Group()
  group.name = name
  const doubled = new Map() // cut open, a thin shell can be seen from inside
  const materialFor = (m) => {
    if (!doubled.has(m)) {
      const copy = m.clone()
      copy.side = THREE.DoubleSide
      doubled.set(m, copy)
    }
    return doubled.get(m)
  }
  chunks.forEach((tris, i) => {
    const node = new THREE.Group()
    node.name = `chunk_${i}`
    node.position.set(...bodies[i].center).sub(pivot)
    chunkGeometries(soup, tris, bodies[i].center).forEach(({ geometry, material }, k) => {
      const mesh = new THREE.Mesh(geometry, materialFor(material))
      mesh.name = `Piece ${i + 1}${k ? ` ${k + 1}` : ''}`
      node.add(mesh)
    })
    group.add(node)
  })
  const keep = (({ selectedObjectId, selectedObjectIds, selectedBoneName, selectedBoneNames, selectedMeshUuid, mode }) =>
    ({ selectedObjectId, selectedObjectIds, selectedBoneName, selectedBoneNames, selectedMeshUuid, mode }))(st())
  let meta
  try {
    const { GLTFExporter } = await import('three/examples/jsm/exporters/GLTFExporter.js')
    const glb = await withExportSafeMaterials(group, () => new Promise((resolve, reject) => new GLTFExporter().parse(group, resolve, reject, { binary: true })))
    meta = await addObjectFile(new File([glb], `${safeFileStem(name, 'Pieces')}.glb`, { type: 'model/gltf-binary' }), { recordHistory: false })
  } catch (err) {
    return { ok: false, message: `Could not break it up: ${err?.message || err}` }
  } finally {
    group.traverse((n) => n.geometry?.dispose())
    doubled.forEach((m) => m.dispose())
  }
  setObjectTransform(meta.id, { position: pivot.toArray() })
  if (item.style && item.style !== 'auto') setObjectStyleById(meta.id, item.style, false)

  const added = [meta.id]
  let end = time + run.duration
  if (effects) {
    const fire = addParticleEffect({ preset: 'explosion', start: time, quiet: true, seed: 1 + (seed % 9000) }, { name: `${item.name} explosion`, recordHistory: false })
    const middle = box.getCenter(new THREE.Vector3())
    setObjectTransform(fire.id, { position: middle.toArray(), scale: [1, 1, 1].map(() => THREE.MathUtils.clamp(reach / 1.7, 0.05, 40)) })
    added.push(fire.id)
    end = Math.max(end, time + fire.particles.life)
  }
  setObjectDebrisById(meta.id, {
    start: time, fps: run.fps, end,
    tracks: run.tracks.map(({ p, q }) => ({ p: p.map((v, i) => Math.round((v - pivot.getComponent(i % 3)) * 1e4) / 1e4), q: q.map((v) => Math.round(v * 1e4) / 1e4) })),
    hides: item.isCharacter ? { characters: [item.id] } : { objects: [item.animationKey] },
  })
  recordObjectsAdded(added)
  useStore.setState(keep) // stay on the thing that blew up, so another go is one Undo away
  applyModelMaterials()
  playFrom(time)
  return { ok: true, id: meta.id, message: `Exploded into ${chunks.length} pieces at ${time.toFixed(2)}s, added to Objects as “${meta.name}”. Undo puts it back together.` }
}
