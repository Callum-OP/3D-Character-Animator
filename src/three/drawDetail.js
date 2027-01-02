import * as THREE from 'three'

// ---------------------------------------------------------------------------
// Drawing detailed models faster, without changing how they look.
//
// A character can have hundreds of thousands of triangles, and each one is drawn three times per frame (shadow,
// outline, colour). Files store them in an order that makes the graphics card work the same corners out again and
// again, and seen from across the room most of them are smaller than a pixel. So for each detailed part a few extra
// triangle lists are prepared in the background:
//   - the same triangles, in an order the card gets through quickly;
//   - lighter and lighter versions, each with a known distance from the real surface. In the viewport the lightest one
//     is used whose difference is well under a pixel at the distance the part is seen from.
//
// Only the DRAWING uses them: the list is put in place while a frame is drawn and the real one is put back straight
// after, so picking, editing, physics, saving and export all see the real model. The vertices are shared. Recorded and
// exported pictures always use every triangle.
// ---------------------------------------------------------------------------

const MIN_TRIANGLES = 1500 // not worth the trouble below this
const MAX_ERROR_PX = 0.35
const NORMAL_WEIGHT = 0.1
const BONE_WEIGHT = 0.1

const versionOf = (attr) => attr?.version ?? attr?.data?.version ?? 0

const known = new WeakMap() // geometry -> { index, version, count, position, positionVersion, lists: null | [{ attribute, groups, error }] }
let worker = null
let builder = null // (part) => Promise<lists>

// `build(part)` answers with the lists of drawDetailBuild.js. Without one (tests, no workers) everything is drawn as it is.
export function setDetailBuilder(build) {
  builder = build
}

export function startDetailWorker(createWorker) {
  worker?.terminate() // the view was set up again
  worker = null
  try {
    worker = createWorker()
  } catch {
    return
  }
  const waiting = new Map()
  let next = 0
  worker.onmessage = ({ data }) => {
    waiting.get(data.id)?.(data.lists)
    waiting.delete(data.id)
  }
  worker.onerror = () => {
    builder = null
    for (const done of waiting.values()) done(null)
    waiting.clear()
  }
  builder = (part) => new Promise((resolve) => {
    const id = next++
    waiting.set(id, resolve)
    worker.postMessage({ ...part, id }, [part.index.buffer, part.positions.buffer, part.attributes.buffer])
  })
}

// A repeatable spot in space for each bone. Blending these like the weights tells the simplifier where neighbouring
// vertices follow different bones, so a knee or an elbow keeps the rings of triangles it bends along.
const boneSpot = (bone, axis) => {
  const x = Math.sin((bone + 1) * 12.9898 + axis * 78.233) * 43758.5453
  return x - Math.floor(x)
}

function describe(geometry) {
  const { position, normal, uv, skinIndex, skinWeight } = geometry.attributes
  const count = position.count
  const positions = new Float32Array(count * 3)
  for (let i = 0; i < count; i++) {
    positions[3 * i] = position.getX(i)
    positions[3 * i + 1] = position.getY(i)
    positions[3 * i + 2] = position.getZ(i)
  }
  const weights = []
  if (normal) weights.push(NORMAL_WEIGHT, NORMAL_WEIGHT, NORMAL_WEIGHT)
  if (uv) weights.push(1, 1)
  if (skinIndex && skinWeight) weights.push(BONE_WEIGHT, BONE_WEIGHT, BONE_WEIGHT)
  if (!weights.length) weights.push(0)
  const stride = weights.length
  const attributes = new Float32Array(count * stride)
  for (let i = 0; i < count; i++) {
    let at = i * stride
    if (normal) {
      attributes[at++] = normal.getX(i)
      attributes[at++] = normal.getY(i)
      attributes[at++] = normal.getZ(i)
    }
    if (uv) {
      attributes[at++] = uv.getX(i)
      attributes[at++] = uv.getY(i)
    }
    if (skinIndex && skinWeight) {
      for (let k = 0; k < 4; k++) {
        const w = skinWeight.getComponent(i, k)
        if (!w) continue
        const bone = skinIndex.getComponent(i, k)
        for (let axis = 0; axis < 3; axis++) attributes[at + axis] += w * boneSpot(bone, axis)
      }
    }
  }
  return { index: Uint32Array.from(geometry.index.array), count, groups: geometry.groups.map(({ start, count: n, materialIndex }) => ({ start, count: n, materialIndex })), positions, attributes, weights }
}

function usable(geometry) {
  const { index, drawRange } = geometry
  return !!index && index.count >= MIN_TRIANGLES * 3 && index.count % 3 === 0 && !!geometry.attributes.position &&
    drawRange.start === 0 && drawRange.count === Infinity && !geometry.isInstancedBufferGeometry
}

// The prepared lists of a geometry, or null while there are none (asks for them the first time).
function listsOf(geometry, now) {
  const { index, attributes: { position } } = geometry
  let entry = known.get(geometry)
  const version = versionOf(index)
  if (!entry || entry.index !== index || entry.version !== version) {
    entry = { index, version, since: now, asked: false, lists: null }
    known.set(geometry, entry)
  }
  // Parts being edited or moved by cloth change all the time: wait until the triangles have stayed put for a moment.
  if (!entry.asked && builder && now - entry.since > 300) {
    entry.asked = true
    entry.position = position
    entry.positionVersion = versionOf(position)
    queue.push([geometry, entry])
    pump()
  }
  return entry.lists ? entry : null
}

// One part at a time: reading a part's points takes a few milliseconds, so they are spread out.
const queue = []
let pumping = false
function pump() {
  if (pumping) return
  pumping = true
  const later = typeof requestIdleCallback === 'function' ? (fn) => requestIdleCallback(fn, { timeout: 2000 }) : (fn) => setTimeout(fn, 30)
  const next = () => {
    const job = queue.shift()
    if (!job || !builder) {
      pumping = false
      return
    }
    const [geometry, entry] = job
    if (known.get(geometry) === entry && geometry.index === entry.index && versionOf(geometry.index) === entry.version) {
      Promise.resolve(builder(describe(geometry))).then((lists) => {
        if (lists) entry.lists = lists.map((l) => ({ attribute: new THREE.BufferAttribute(l.index, 1), groups: l.groups, error: l.error }))
      }).catch(() => {}).then(() => later(next))
    } else later(next)
  }
  later(next)
}

const _centre = new THREE.Vector3()
const _sphere = new THREE.Sphere()
const _bone = new THREE.Matrix4()

// How many of the part's own units one pixel covers where it comes nearest to the camera.
function unitsPerPixel(mesh, camera, height) {
  const bounds = mesh.isSkinnedMesh ? mesh.boundingSphere : mesh.geometry.boundingSphere
  if (!bounds || !Number.isFinite(bounds.radius)) return 0
  _sphere.copy(bounds).applyMatrix4(mesh.matrixWorld)
  let scale = mesh.matrixWorld.getMaxScaleOnAxis()
  if (mesh.isSkinnedMesh) { // it follows its bones, not its own place
    const { bones, boneInverses } = mesh.skeleton
    if (bones[0] && boneInverses[0]) scale = Math.max(scale, _bone.multiplyMatrices(bones[0].matrixWorld, boneInverses[0]).multiply(mesh.bindMatrix).getMaxScaleOnAxis())
  }
  if (!(scale > 0)) return 0
  const zoomed = camera.projectionMatrix.elements[5]
  if (camera.isOrthographicCamera) return 2 / (zoomed * height) / scale
  const distance = _centre.setFromMatrixPosition(camera.matrixWorld).distanceTo(_sphere.center) - _sphere.radius
  return distance > 0 ? (2 * distance) / (zoomed * height) / scale : 0
}

// A shape key in use moves points the simplifier knew nothing about (closed lips, eyelids): every triangle is drawn then.
const isReshaped = (mesh) => !!mesh.geometry.morphAttributes.position?.length && !!mesh.morphTargetInfluences?.some((v) => v !== 0)

const isSeeThrough = (material) => (Array.isArray(material) ? material.some((m) => m?.transparent) : !!material?.transparent)

/**
 * Put the quickest suitable triangle lists on everything visible; returns a function that puts the real ones back.
 * `height` is the picture's height in pixels. `exact` keeps to the list with every triangle.
 */
export function showDrawDetail(root, camera, height, { exact = false, now = performance.now() } = {}) {
  const chosen = new Map() // geometry -> { entry, level, ok }
  root.traverseVisible((mesh) => {
    const geometry = mesh.geometry
    if (!mesh.isMesh || mesh.isInstancedMesh || !geometry || !usable(geometry)) return
    if (isSeeThrough(mesh.material)) { // blended triangles are drawn in the order they are listed
      chosen.set(geometry, { ok: false })
      return
    }
    const entry = listsOf(geometry, now)
    if (!entry || chosen.get(geometry)?.ok === false) return
    const picked = chosen.get(geometry) || { entry, level: Infinity, ok: true }
    chosen.set(geometry, picked)
    let level = 0
    if (!exact && entry.lists.length > 1 && picked.level > 0) {
      const { position } = geometry.attributes
      const moved = position !== entry.position || versionOf(position) !== entry.positionVersion // cloth, sculpting
      const allowed = moved || isReshaped(mesh) ? 0 : unitsPerPixel(mesh, camera, height) * MAX_ERROR_PX
      while (level + 1 < entry.lists.length && entry.lists[level + 1].error <= allowed) level++
    }
    picked.level = Math.min(picked.level, level)
  })
  const undo = []
  for (const [geometry, { entry, level, ok }] of chosen) {
    if (!ok) continue
    const list = entry.lists[level]
    undo.push([geometry, geometry.index, geometry.groups])
    geometry.index = list.attribute
    if (geometry.groups.length) geometry.groups = list.groups
  }
  return () => {
    for (const [geometry, index, groups] of undo) {
      geometry.index = index
      geometry.groups = groups
    }
  }
}

// For tests and measurements: the lists prepared for a geometry so far.
export const preparedLists = (geometry) => known.get(geometry)?.lists || null
