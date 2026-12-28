import * as THREE from 'three'
import { ensureDecimatorReady, isDecimatorReady, simplifiedIndex, triangleCount } from './decimate.js'

// ---------------------------------------------------------------------------
// Low-Poly style (materialMode 'lowpoly'): the simplified shapes
//
// Flat shading alone does nothing visible on a dense character (its triangles are smaller than a
// few pixels), so this style draws each part with far fewer, bigger triangles.
//
// Only the DRAWING is simplified. `mesh.geometry` is swapped for the light copy while the renderer
// runs and put back straight after, so picking, posing, mesh editing, physics and export all keep
// working on the real model. (Reduce detail, in decimate.js, is the tool that changes the model.)
//
// The light copy is just another triangle list over the SAME vertex data: it costs almost no
// memory, follows the skeleton, shape keys, soft cloth and vertex edits by itself, and textures
// stay in place.
// ---------------------------------------------------------------------------

const active = new Map() // mesh -> { src, index, groups, budget, geometry }
const areas = new WeakMap() // geometry -> surface area in its own units

const _a = new THREE.Vector3()
const _b = new THREE.Vector3()
const _c = new THREE.Vector3()
const _m = new THREE.Matrix4()

// How much bigger a mesh is drawn than its raw vertex data (a skinned mesh follows its bones, not its own node).
export function drawnScale(mesh) {
  const skeleton = mesh.isSkinnedMesh && mesh.skeleton
  if (skeleton && skeleton.bones[0] && skeleton.boneInverses[0]) {
    skeleton.bones[0].updateWorldMatrix(true, false)
    _m.multiplyMatrices(skeleton.bones[0].matrixWorld, skeleton.boneInverses[0]).multiply(mesh.bindMatrix)
  } else {
    mesh.updateWorldMatrix(true, false)
    _m.copy(mesh.matrixWorld)
  }
  const s = _m.getMaxScaleOnAxis()
  return Number.isFinite(s) && s > 0 ? s : 1
}

function surfaceArea(geometry) {
  if (areas.has(geometry)) return areas.get(geometry)
  const pos = geometry.attributes.position
  const index = geometry.index
  let sum = 0
  for (let t = 0, n = triangleCount(geometry); t < n; t++) {
    const at = (k) => (index ? index.getX(t * 3 + k) : t * 3 + k)
    _a.fromBufferAttribute(pos, at(0))
    _b.fromBufferAttribute(pos, at(1)).sub(_a)
    _c.fromBufferAttribute(pos, at(2)).sub(_a)
    sum += _b.cross(_c).length() / 2
  }
  areas.set(geometry, sum)
  return sum
}

// Total triangles to aim for. It grows with the square root of the model's own count, so a dense character
// and a big scenery model both come out chunky but recognisable. detail: 0 (chunkiest) .. 1 (finest).
export function lowPolyBudget(triangles, detail = 0.5) {
  const d = THREE.MathUtils.clamp(Number.isFinite(detail) ? detail : 0.5, 0, 1)
  return Math.round(Math.min(triangles, Math.max(300, 22 * Math.sqrt(triangles)) * 2 ** ((d - 0.5) * 4)))
}

const MIN_PART = 24 // a small part (an eye, a button) keeps at least this many

function drop(mesh) {
  const entry = active.get(mesh)
  if (!entry) return
  active.delete(mesh)
  release(entry)
}

// The vertex data belongs to the real geometry: let go of it first, so only the triangle list is freed.
function release(entry) {
  if (!entry.geometry) return
  entry.src.removeEventListener('dispose', entry.onDispose)
  entry.geometry.attributes = {}
  entry.geometry.dispose()
  entry.geometry = null
}

function buildGeometry(entry, src) {
  release(entry)
  const g = new THREE.BufferGeometry()
  g.name = src.name
  g.attributes = src.attributes
  g.morphAttributes = src.morphAttributes
  g.morphTargetsRelative = src.morphTargetsRelative
  g.boundingBox = src.boundingBox
  g.boundingSphere = src.boundingSphere
  g.userData = src.userData
  g.setIndex(new THREE.BufferAttribute(entry.index, 1))
  for (const gr of entry.groups) g.addGroup(gr.start, gr.count, gr.materialIndex)
  entry.src = src
  entry.geometry = g
  // Freeing the real geometry's graphics memory frees the shared vertex buffers too: start afresh after that.
  entry.onDispose = () => release(entry)
  src.addEventListener('dispose', entry.onDispose)
}

/**
 * Turn the simplified drawing of these meshes on or off. `detail` 0..1, or null for off.
 * Cheap when nothing changed. Until the simplifier has started up, the meshes are drawn in full.
 */
export function applyLowPoly(meshes, detail) {
  if (detail == null) {
    if (active.size) for (const mesh of meshes) drop(mesh)
    return
  }
  if (!isDecimatorReady()) {
    ensureDecimatorReady() // the ready handler in scene.js applies the materials again
    return
  }
  const parts = meshes.filter((m) => m.geometry && triangleCount(m.geometry) > 0)
  const total = parts.reduce((n, m) => n + triangleCount(m.geometry), 0)
  const budget = lowPolyBudget(total, detail)
  const signature = budget + '/' + total
  if (parts.every((m) => active.get(m)?.signature === signature && active.get(m).count === m.geometry.attributes.position.count)) return

  // Share the triangles out half by surface area (so facets are of similar size) and half by how detailed each
  // part was modelled (so hair, faces and cuffs keep their shape and don't sink into what is under them).
  const size = parts.map((m) => Math.sqrt(surfaceArea(m.geometry) * triangleCount(m.geometry)) * drawnScale(m))
  const whole = size.reduce((a, b) => a + b, 0) || 1
  parts.forEach((mesh, i) => {
    drop(mesh)
    const src = mesh.geometry
    const target = Math.max(MIN_PART, Math.round((budget * size[i]) / whole))
    const entry = { signature, count: src.attributes.position.count, src, geometry: null, index: null, groups: [] }
    active.set(mesh, entry)
    // A part drawn in pieces (drawRange) is left as it is: only its shading changes.
    if (target >= triangleCount(src) || src.drawRange.count !== Infinity) return
    try {
      Object.assign(entry, simplifiedIndex(src, target))
    } catch (e) {
      console.warn('Low-Poly: could not simplify', mesh.name, e)
    }
  })
}

// The geometry to draw a mesh with right now, or null for its own.
function drawnGeometry(mesh, entry) {
  if (!entry.index) return null
  const src = mesh.geometry
  if (entry.geometry && entry.src === src) return entry.geometry
  // Soft cloth and vertex edits may give the mesh a copy of its geometry: same vertices, so the same list fits.
  if (!src || !src.attributes.position || src.attributes.position.count !== entry.count) return null
  buildGeometry(entry, src)
  return entry.geometry
}

// Put the simplified shapes on; returns a function that puts the real ones back.
export function showLowPoly() {
  const undo = []
  for (const [mesh, entry] of active) {
    if (!mesh.parent) continue // taken out of the scene
    if (entry.geometry && mesh.geometry === entry.geometry) continue // a render inside a render (the shiny floor)
    const geometry = drawnGeometry(mesh, entry)
    if (!geometry) continue
    undo.push(mesh, mesh.geometry)
    mesh.geometry = geometry
  }
  return () => {
    for (let i = 0; i < undo.length; i += 2) undo[i].geometry = undo[i + 1]
  }
}

// Every draw this renderer makes (screen, outline, reflections, image / video export) uses the simplified shapes.
export function installLowPolyRendering(renderer) {
  const render = renderer.render
  renderer.render = function renderLowPoly(...args) {
    if (!active.size) return render.apply(this, args)
    const restore = showLowPoly()
    try {
      return render.apply(this, args)
    } finally {
      restore()
    }
  }
}
