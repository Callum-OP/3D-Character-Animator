import * as THREE from 'three'
import { useStore } from '../store.js'
import { getObjectRootById, getObjectMeshesById, setObjectTransform } from './objects.js'
import {
  addObjectFile, addParticleEffect, applyModelMaterials, getCharacterModels, getGroundY, getPartExportLook, getSceneMoment, refreshSoftCloth, getViewportCameraData,
  recordObjectsAdded, removeObjectById, removeObjectsTogether, setObjectDebrisById, setObjectStyleById,
} from './scene.js'
import { recordDiscreteKeyframeEdit } from './keyframeHistory.js'
import { pauseAll, playAll, scrubAll } from './globalTransport.js'
import { isBlastHidden, piecesOf } from './debris.js'
import { makeBody, seededRandom, simulateRigidBodies, thinKeys } from './rigidBodies.js'
import { chunkGeometries, collectSoup, flatTriangles, fractureSoup } from './fracture.js'
import { sliceSoup } from './slicing.js'
import { finishLimp, limpBodies, rigSoup } from './limpBodies.js'
import { withExportSafeMaterials } from './materialUserData.js'
import { safeFileStem } from './extractParts.js'

// ---------------------------------------------------------------------------
// Ragdoll for objects, and explosions and slices for objects and characters.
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

// The parts of an item that can be seen now, with what it wears or carries (own: without what is attached to an object).
export function meshesOfItem(id, { own = false } = {}) {
  const root = getObjectRootById(id)
  if (!root) return []
  if (own) return getObjectMeshesById(id).filter(inSight)
  const mine = new Set([root])
  return visibleParts().filter((p) => isUnder(p.mesh, mine)).map((p) => p.mesh)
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

// The settings kept per character: the active one's are in the store itself.
const settingsOf = (id) => { const s = useStore.getState(); return id === s.activeCharacterId ? s : s.characters?.[id] || {} }

// The item as one loose shape at the playhead, ready to be broken up: { item, time, soup, model, chains } or { error }.
// limp: with its skeleton, if it has one (model is null otherwise).
function takeApart(id, { own = false, limp = false } = {}) {
  const item = useStore.getState().sceneObjects.find((o) => String(o.id) === String(id))
  if (!item || (!item.isCharacter && item.kind !== 'model')) return { error: 'Select a character or a 3D object first.' }
  pauseAll()
  const time = getSceneMoment()
  const root = getObjectRootById(item.id)
  if (isBlastHidden(root)) return { error: 'It is already in pieces at this point. Move the playhead to before that, or put it back together first.' }
  root.updateWorldMatrix(true, true)
  const body = limp && item.isCharacter && getCharacterModels().find((c) => c.id === item.id)?.model
  const model = body?.bones?.length > 1 ? body : null
  const soup = collectSoup(meshesOfItem(item.id, { own: own && !item.isCharacter }), getPartExportLook, { apart: !!model })
  if (!soup.tris.length) return { error: 'Nothing of it can be seen at this moment.' }
  if (soup.tris.length / 4 > MAX_TRIANGLES) return { error: 'It is too detailed to break up. Reduce its triangles first.' }
  const mine = model ? settingsOf(item.id) : {}
  if (model) {
    rigSoup(soup, model, {
      zonesOf: (mesh) => (mine.softClothEnabled === false ? [] : (mine.meshOverrides?.[mesh.uuid]?.softZones || []).filter((z) => z && z.enabled !== false && z.mode !== 'game')),
    })
  }
  return { item, time, soup, model, chains: mine.dangleEnabled === false ? [] : mine.dangleChains || [] }
}

function measure(soup, tris) {
  const box = new THREE.Box3().setFromArray(flatTriangles(soup, tris))
  const size = box.getSize(new THREE.Vector3())
  return { box, size, reach: Math.max(size.x, size.y, size.z, 1e-3), foot: new THREE.Vector3((box.min.x + box.max.x) / 2, box.min.y, (box.min.z + box.max.z) / 2) }
}

// Add chunks to the scene as one new object standing at `foot`: one node per chunk, its middle as its origin.
function addChunks(item, name, soup, chunks, centers, foot) {
  return addBuilt(item, name, foot, (materialFor) => {
    const group = new THREE.Group()
    group.name = name
    chunks.forEach((tris, i) => {
      const node = new THREE.Group()
      node.name = `chunk_${i}`
      node.position.set(...centers[i]).sub(foot)
      chunkGeometries(soup, tris, centers[i]).forEach(({ geometry, material }, k) => {
        const mesh = new THREE.Mesh(geometry, materialFor(material))
        mesh.name = `Piece ${i + 1}${k ? ` ${k + 1}` : ''}`
        node.add(mesh)
      })
      group.add(node)
    })
    return group
  })
}

// Write what build(materialFor) makes to a file and load that as a new object, so it is saved and copied like any other.
async function addBuilt(item, name, foot, build) {
  const doubled = new Map() // cut open, a thin shell can be seen from inside
  const materialFor = (m) => {
    if (!doubled.has(m)) {
      const copy = m.clone()
      copy.side = THREE.DoubleSide
      doubled.set(m, copy)
    }
    return doubled.get(m)
  }
  const group = build(materialFor)
  let meta
  try {
    const { GLTFExporter } = await import('three/examples/jsm/exporters/GLTFExporter.js')
    const glb = await withExportSafeMaterials(group, () => new Promise((resolve, reject) => new GLTFExporter().parse(group, resolve, reject, { binary: true })))
    meta = await addObjectFile(new File([glb], `${safeFileStem(name, 'Pieces')}.glb`, { type: 'model/gltf-binary' }), { recordHistory: false })
  } finally {
    group.traverse((n) => n.geometry?.dispose())
    doubled.forEach((m) => m.dispose())
  }
  setObjectTransform(meta.id, { position: foot.toArray() })
  if (item.style && item.style !== 'auto') setObjectStyleById(meta.id, item.style, false)
  return meta
}

// Make a broken item whole again: its pieces go, with the fire of the blast. One undo step. Returns whether there were any.
export function putTogether(id, by = null) {
  const { sceneObjects } = useStore.getState()
  const pieces = piecesOf(sceneObjects, id, by)
  if (!pieces.length) return false
  const broken = [sceneObjects.find((o) => o.id === id), ...pieces]
  const fires = sceneObjects.filter((o) => o.particles?.preset === 'explosion' && o.particles.quiet &&
    pieces.some((p) => Math.abs(p.debris.start - o.particles.start) < 1e-3) && broken.some((b) => o.name === `${b.name} explosion`))
  removeObjectsTogether([...pieces, ...fires].map((o) => o.id))
  return true
}

const selectionNow = () => (({ selectedObjectId, selectedObjectIds, selectedBoneName, selectedBoneNames, selectedMeshUuid, mode }) =>
  ({ selectedObjectId, selectedObjectIds, selectedBoneName, selectedBoneNames, selectedMeshUuid, mode }))(useStore.getState())

// Thrown from a little below the middle, so the pieces go up as well as out.
function blast(bodies, { box, size, reach }, power, scale, random) {
  const from = box.getCenter(new THREE.Vector3())
  from.y -= size.y * 0.2
  const speed = power * scale * THREE.MathUtils.clamp(Math.sqrt(reach / (1.7 * scale)), 0.65, 2.5)
  for (const body of bodies) {
    const out = new THREE.Vector3(...body.center).sub(from)
    if (out.lengthSq() < 1e-10) out.set(0, 1, 0)
    out.normalize()
    out.add(new THREE.Vector3(random() - 0.5, random() * 0.7, random() - 0.5).multiplyScalar(0.7)).normalize()
    body.velocity = out.multiplyScalar(speed * (0.55 + 0.75 * random())).toArray()
    body.spin = [0, 0, 0].map(() => (random() - 0.5) * power * 3.2)
  }
}

// Let the bodies go, and put the result in the scene: the pieces take the item's place from this moment on.
//   limp   from limpBodies(): the pieces' bodies are jointed, and `bodies` is all of them
async function setLoose({ item, time, soup, chains }, { name, chunks, bodies, seams, limp = null, effects, seed, by }) {
  const shape = measure(soup)
  const mine = new Set([getObjectRootById(item.id)])
  const world = trianglesOf(visibleParts().filter((p) => !isUnder(p.mesh, mine)).map((p) => p.mesh))
  const run = simulateRigidBodies(bodies, { world, groundY: getGroundY(), scale: worldScale(), fps: 30, maxDuration: 7, seams, joints: limp?.joints })
  const keep = selectionNow()
  const { foot } = shape
  let soft = null
  const meta = limp
    ? await addBuilt(item, name, foot, (materialFor) => {
      soft = finishLimp(soup, limp, run, foot, { chains, materialFor, name })
      return soft.group
    })
    : await addChunks(item, name, soup, chunks, bodies.map((b) => b.center), foot)
  const added = [meta.id]
  let end = time + (soft ? soft.frames / soft.fps : run.duration)
  if (effects) {
    const fire = addParticleEffect({ preset: 'explosion', start: time, quiet: true, seed: 1 + (seed % 9000) }, { name: `${item.name} explosion`, recordHistory: false })
    const middle = shape.box.getCenter(new THREE.Vector3())
    setObjectTransform(fire.id, { position: middle.toArray(), scale: [1, 1, 1].map(() => THREE.MathUtils.clamp(shape.reach / 1.7, 0.05, 40)) })
    added.push(fire.id)
    end = Math.max(end, time + fire.particles.life)
  }
  const tidy = (v) => Math.round(v * 1e4) / 1e4
  setObjectDebrisById(meta.id, {
    start: time, fps: run.fps, end, by,
    tracks: soft ? soft.tracks.map(({ p, q }) => ({ p: p.map(tidy), q: q.map(tidy) })) : run.tracks.map(({ p, q }, i) => {
      const back = new THREE.Quaternion(...bodies[i].quaternion).invert() // a body's box may have started turned; its piece did not
      const turns = []
      for (let f = 0; f < q.length; f += 4) turns.push(...new THREE.Quaternion().fromArray(q, f).multiply(back).toArray())
      return { p: p.map((v, k) => tidy(v - foot.getComponent(k % 3))), q: turns.map(tidy) }
    }),
    hides: item.isCharacter ? { characters: [item.id] } : { objects: [item.animationKey] },
  })
  if (soft?.zones.size) dress(meta.id, soft.zones)
  recordObjectsAdded(added)
  useStore.setState(keep) // stay on the thing that broke, so another go is one Undo away
  applyModelMaterials()
  playFrom(time)
  return meta
}

// Put soft cloth areas on an object's parts, by part name.
function dress(id, zones) {
  const patch = {}
  for (const mesh of getObjectMeshesById(id)) if (zones.has(mesh.name)) patch[mesh.uuid] = { softZones: zones.get(mesh.name) }
  useStore.setState((s) => ({ meshOverrides: { ...s.meshOverrides, ...Object.fromEntries(Object.entries(patch).map(([k, v]) => [k, { ...s.meshOverrides[k], ...v }])) } }))
  refreshSoftCloth()
}

// Give jointed bodies the motion worked out for their piece as a whole. A limp piece also starts to topple a little, or
// a pair of legs would stand there on its own.
function setInMotion(limp, wholes, { foot, size }, scale) {
  const lean = pushDirection('toward')
  limp.groups.forEach(({ own }, i) => {
    const v = new THREE.Vector3(...wholes[i].velocity)
    const w = new THREE.Vector3(...wholes[i].spin)
    const middle = new THREE.Vector3(...wholes[i].center)
    for (const k of own.values()) {
      const at = new THREE.Vector3(...limp.bodies[k].center)
      const tip = 0.35 * scale * ((at.y - foot.y) / Math.max(size.y, 1e-6))
      limp.bodies[k].velocity = w.clone().cross(at.sub(middle)).add(v).addScaledVector(lean, tip).toArray()
      limp.bodies[k].spin = w.toArray()
    }
  })
}

// Blow a character or an object to pieces at the playhead.
//   limp   a character's pieces keep bending at their joints (see limpBodies.js)
export async function explodeItem(id, { pieces = 20, strength = 5, effects = true, limp: wantLimp = false, seed = 1 } = {}) {
  const got = takeApart(id, { limp: wantLimp })
  if (got.error) return { ok: false, message: got.error }
  const { item, time, soup } = got
  const count = Math.round(THREE.MathUtils.clamp(pieces, ...EXPLODE_LIMITS.pieces))
  const power = THREE.MathUtils.clamp(strength, ...EXPLODE_LIMITS.strength)
  const random = seededRandom(seed * 7919)
  const shape = measure(soup)
  const chunks = fractureSoup(soup, count, random)
  const bodies = chunks.map((tris) => makeBody(flatTriangles(soup, tris), { points: 18, random, solid: 0.72 }))
  blast(bodies, shape, power, worldScale(), random)
  let meta
  try {
    const limp = got.model && limpBodies(soup, chunks, got.model, got.chains, { random })
    if (limp) setInMotion(limp, bodies, shape, worldScale())
    meta = await setLoose(got, { name: `${item.name} pieces`, chunks, bodies: limp ? limp.bodies : bodies, limp, effects, seed, by: 'explode' })
  } catch (err) {
    return { ok: false, message: `Could not break it up: ${err?.message || err}` }
  }
  return { ok: true, id: meta.id, message: `Exploded into ${chunks.length} pieces at ${time.toFixed(2)}s, added to Objects as “${meta.name}”. Undo puts it back together.` }
}

const MAX_SLICED = 60
const MAX_SEPARATE = 30

// Which way round to put the pieces' boxes, so that they lie flat along the cuts.
function boxTurn(slices) {
  const up = new THREE.Vector3(...slices[0].n)
  const side = new THREE.Vector3()
  for (const c of [...slices.slice(1).map((s) => new THREE.Vector3(...s.n)), new THREE.Vector3(1, 0, 0), new THREE.Vector3(0, 0, 1)]) {
    side.copy(c).addScaledVector(up, -c.dot(up))
    if (side.lengthSq() > 0.05) break
  }
  side.normalize()
  return new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().makeBasis(side, up, side.clone().cross(up))).toArray()
}

// A nudge along every cut: what is on top slides off (downhill if the cut slopes), what stands side by side parts.
function partAlong(bodies, pieces, slices, push, scale, reach) {
  const speed = push * 2.4 * scale * Math.sqrt(THREE.MathUtils.clamp(reach / (1.7 * scale), 0.1, 4))
  const right = pushDirection('right')
  bodies.forEach((body, i) => {
    const go = new THREE.Vector3()
    for (const tag of pieces[i].tags) {
      const n = new THREE.Vector3(...slices[Number.parseInt(tag, 10)].n).multiplyScalar(tag.endsWith('+') ? 1 : -1) // away from the cut
      const flat = new THREE.Vector3(n.x, 0, n.z)
      if (Math.abs(n.y) < 0.6) go.addScaledVector(flat.normalize(), 0.6)
      else if (n.y > 0) go.add(flat.length() > 0.1 ? flat.normalize() : right)
    }
    if (go.length() > 1.6) go.setLength(1.6)
    go.multiplyScalar(speed)
    body.velocity = go.toArray()
    body.spin = [(go.z / body.radius) * 0.35, 0, (-go.x / body.radius) * 0.35]
  })
}

// Every two pieces with a cut between them, by the cut that parts them most.
function seamsOf(bodies, pieces, slices) {
  const seams = []
  for (let i = 0; i < pieces.length; i++) {
    for (let j = i + 1; j < pieces.length; j++) {
      let best = null
      for (const tag of pieces[i].tags) {
        const k = Number.parseInt(tag, 10)
        if (!pieces[j].tags.includes(`${k}${tag.endsWith('+') ? '-' : '+'}`)) continue
        const { n, at } = slices[k]
        const gap = Math.abs(n.reduce((sum, x, a) => sum + x * (bodies[i].center[a] - bodies[j].center[a]), 0))
        if (!best || gap > best.gap) best = { gap, k, n, at, a: tag.endsWith('+') ? i : j, b: tag.endsWith('+') ? j : i }
      }
      if (best) seams.push(best)
    }
  }
  return seams
}

// Cut a character or an object along chosen slices (see slicing.js), at the playhead.
//   mode 'fall'      the pieces come apart and drop
//        'explode'   they are blown apart
//        'separate'  nothing moves: every piece becomes an object of its own, in place of the original
//   limp   a character's pieces keep bending at their joints (not for 'separate')
export async function sliceItem(id, slices, { mode = 'fall', push = 0.35, strength = 5, effects = true, limp: wantLimp = false, seed = 1 } = {}) {
  if (!slices.length) return { ok: false, message: 'Draw a slice first.' }
  const separate = mode === 'separate'
  const got = takeApart(id, { own: separate, limp: wantLimp && !separate })
  if (got.error) return { ok: false, message: got.error }
  const { item, time, soup } = got
  const shape = measure(soup)
  const { pieces, missed } = sliceSoup(soup, slices)
  if (missed.length === slices.length) return { ok: false, message: 'None of the slices touch it at this moment. Move them, or draw new ones.' }
  if (pieces.length < 2) return { ok: false, message: 'The slices do not cut all the way through, so it is still in one piece. Add another where it still holds together.' }
  const most = separate ? MAX_SEPARATE : MAX_SLICED
  if (pieces.length > most) return { ok: false, message: `That makes ${pieces.length} pieces, more than the ${most} this can handle. Use fewer slices.` }
  const chunks = pieces.map((p) => p.tris)
  const note = missed.length ? ` ${missed.length === 1 ? 'One slice' : `${missed.length} slices`} did not touch it.` : ''

  if (separate) {
    const added = []
    try {
      for (let i = 0; i < chunks.length; i++) {
        const { box, foot } = measure(soup, chunks[i])
        added.push((await addChunks(item, `${item.name} ${i + 1}`, soup, [chunks[i]], [box.getCenter(new THREE.Vector3()).toArray()], foot)).id)
      }
    } catch (err) {
      added.forEach((one) => removeObjectById(one, false))
      return { ok: false, message: `Could not slice it: ${err?.message || err}` }
    }
    recordObjectsAdded(added, { instead: item })
    useStore.setState({ selectedObjectId: added[0], selectedObjectIds: [added[0]] })
    applyModelMaterials()
    return {
      ok: true, id: added[0], ids: added,
      message: `Now ${added.length} separate objects, “${item.name} 1” to “${item.name} ${added.length}”. ` +
        (item.isCharacter ? 'The character is hidden, not deleted.' : 'They replace the original.') + ` Undo puts it back.${note}`,
    }
  }

  const scale = worldScale()
  const random = seededRandom(seed * 7919)
  const quaternion = boxTurn(slices)
  const bodies = chunks.map((tris) => makeBody(flatTriangles(soup, tris), { points: 30, random, quaternion }))
  const boom = mode === 'explode'
  if (boom) blast(bodies, shape, THREE.MathUtils.clamp(strength, ...EXPLODE_LIMITS.strength), scale, random)
  else partAlong(bodies, pieces, slices, THREE.MathUtils.clamp(push, 0, 1), scale, shape.reach)
  let meta
  try {
    let seams = seamsOf(bodies, pieces, slices)
    const limp = got.model && limpBodies(soup, chunks, got.model, got.chains, { random })
    if (limp) {
      setInMotion(limp, bodies, shape, scale)
      // The cut face belongs to the bodies that were cut.
      const cutAt = (piece, tag) => [...limp.groups[piece].own.values()].filter((b) => limp.bodies[b].tags.has(tag))
      seams = seams.flatMap(({ a, b, k, n, at }) => cutAt(a, `${k}+`).flatMap((x) => cutAt(b, `${k}-`).map((y) => ({ a: x, b: y, n, at }))))
    }
    meta = await setLoose(got, { name: `${item.name} slices`, chunks, bodies: limp ? limp.bodies : bodies, seams, limp, effects: boom && effects, seed, by: 'slice' })
  } catch (err) {
    return { ok: false, message: `Could not slice it: ${err?.message || err}` }
  }
  return { ok: true, id: meta.id, message: `Sliced into ${chunks.length} pieces at ${time.toFixed(2)}s, added to Objects as “${meta.name}”. Undo puts it back together.${note}` }
}
