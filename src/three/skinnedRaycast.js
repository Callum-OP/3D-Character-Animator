import * as THREE from 'three'

// Finding what is under the pointer on a posed character, quickly.
//
// three.js skins every vertex of a SkinnedMesh on the CPU for each ray (and again for its bounds), so one click on a
// scene of detailed characters took a quarter of a second or more. Here the triangles are sorted once into small
// patches, and each patch keeps a box per bone around the vertices that bone moves. A skinned vertex always lies
// between where its bones would put it, so the moved boxes always contain the patch: only the few patches the ray
// really crosses are skinned and tested. The hits are made by three's own code, so they are the same as before.

const PATCH = 48 // triangles
const MAX_BONES = 4

const layouts = new WeakMap() // geometry -> layout
const _inverse = new THREE.Matrix4()
const _bone = new THREE.Matrix4()
const _ray = new THREE.Ray()

const versionOf = (attr) => attr?.version ?? attr?.data?.version ?? 0

// Spread 10 bits out to every third bit, for ordering triangles along a space-filling curve.
function spread(n) {
  n = (n | (n << 16)) & 0x030000ff
  n = (n | (n << 8)) & 0x0300f00f
  n = (n | (n << 4)) & 0x030c30c3
  return (n | (n << 2)) & 0x09249249
}

// The triangles in patches of neighbours. Edits that only move points keep this order.
function sortTriangles(geometry) {
  const { position } = geometry.attributes
  const index = geometry.index
  const count = Math.floor((index ? index.count : position.count) / 3)
  const corners = new Uint32Array(count * 3)
  for (let i = 0; i < corners.length; i++) corners[i] = index ? index.getX(i) : i
  const box = new THREE.Box3().setFromBufferAttribute(position)
  const size = box.getSize(new THREE.Vector3())
  const sx = 1023 / (size.x || 1), sy = 1023 / (size.y || 1), sz = 1023 / (size.z || 1)
  const keys = new Float64Array(count)
  for (let t = 0; t < count; t++) {
    const a = corners[3 * t], b = corners[3 * t + 1], c = corners[3 * t + 2]
    const x = ((position.getX(a) + position.getX(b) + position.getX(c)) / 3 - box.min.x) * sx
    const y = ((position.getY(a) + position.getY(b) + position.getY(c)) / 3 - box.min.y) * sy
    const z = ((position.getZ(a) + position.getZ(b) + position.getZ(c)) / 3 - box.min.z) * sz
    // curve position and triangle number in one sortable value
    keys[t] = (spread(x) + spread(y) * 2 + spread(z) * 4) * 4194304 + t
  }
  keys.sort()
  const order = new Uint32Array(count)
  for (let t = 0; t < count; t++) order[t] = keys[t] % 4194304
  return { count, corners, order }
}

// A box per bone for every patch, and for the whole mesh.
function measure(geometry, layout) {
  const { position, skinIndex, skinWeight } = geometry.attributes
  const { count, corners, order } = layout
  const patches = Math.ceil(count / PATCH)
  const start = new Uint32Array(patches + 1)
  const bones = []
  const boxes = []
  const loose = new Uint8Array(patches) // weights that do not add up to 1: always tested
  const whole = new Map()
  const seen = new Int32Array(position.count).fill(-1)
  const slot = new Map()
  const grow = (list, at, x, y, z) => {
    if (x < list[at]) list[at] = x
    if (y < list[at + 1]) list[at + 1] = y
    if (z < list[at + 2]) list[at + 2] = z
    if (x > list[at + 3]) list[at + 3] = x
    if (y > list[at + 4]) list[at + 4] = y
    if (z > list[at + 5]) list[at + 5] = z
  }
  const EMPTY = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity]
  for (let p = 0; p < patches; p++) {
    start[p] = bones.length
    slot.clear()
    for (let i = p * PATCH; i < Math.min(count, (p + 1) * PATCH); i++) {
      for (let k = 0; k < 3; k++) {
        const v = corners[3 * order[i] + k]
        if (seen[v] === p) continue
        seen[v] = p
        const x = position.getX(v), y = position.getY(v), z = position.getZ(v)
        let sum = 0
        for (let j = 0; j < MAX_BONES; j++) {
          const w = skinWeight.getComponent(v, j)
          if (w === 0) continue
          sum += w
          if (w < 0) loose[p] = 1
          const bone = skinIndex.getComponent(v, j)
          let at = slot.get(bone)
          if (at === undefined) {
            at = boxes.length
            slot.set(bone, at)
            bones.push(bone)
            boxes.push(...EMPTY)
          }
          grow(boxes, at, x, y, z)
          let all = whole.get(bone)
          if (!all) whole.set(bone, (all = [...EMPTY]))
          grow(all, 0, x, y, z)
        }
        if (Math.abs(sum - 1) > 1e-3 || !Number.isFinite(x + y + z)) loose[p] = 1
      }
    }
  }
  start[patches] = bones.length
  layout.patches = patches
  layout.start = start
  layout.bones = Uint16Array.from(bones)
  layout.boxes = Float32Array.from(boxes)
  layout.loose = loose
  layout.anyLoose = loose.includes(1)
  layout.whole = [...whole]
}

function layoutOf(geometry) {
  const { position, skinIndex, skinWeight } = geometry.attributes
  if (!position || !skinIndex || !skinWeight) return null
  const index = geometry.index
  let layout = layouts.get(geometry)
  if (!layout || layout.position !== position || layout.index !== index || layout.indexVersion !== versionOf(index)) {
    layout = { ...sortTriangles(geometry), position, index, indexVersion: versionOf(index), stamp: '' }
    layouts.set(geometry, layout)
  }
  const stamp = `${versionOf(position)}|${versionOf(skinIndex)}|${versionOf(skinWeight)}`
  if (layout.stamp !== stamp || layout.skinIndex !== skinIndex || layout.skinWeight !== skinWeight) {
    measure(geometry, layout)
    Object.assign(layout, { stamp, skinIndex, skinWeight })
  }
  return layout
}

// How far the shape keys in use can move any point from where it was modelled.
const reaches = new WeakMap() // morph attribute -> { version, reach }
function morphReach(mesh) {
  const geometry = mesh.geometry
  const morphs = geometry.morphAttributes.position
  const influences = mesh.morphTargetInfluences
  if (!morphs || !influences) return 0
  let total = 0
  for (let m = 0; m < morphs.length; m++) {
    if (!influences[m]) continue
    const attr = morphs[m]
    let known = reaches.get(attr)
    if (!known || known.version !== versionOf(attr) || !geometry.morphTargetsRelative) {
      let most = 0
      const base = geometry.morphTargetsRelative ? null : geometry.attributes.position
      for (let i = 0; i < attr.count; i++) {
        const x = attr.getX(i) - (base ? base.getX(i) : 0)
        const y = attr.getY(i) - (base ? base.getY(i) : 0)
        const z = attr.getZ(i) - (base ? base.getZ(i) : 0)
        most = Math.max(most, x * x + y * y + z * z)
      }
      reaches.set(attr, (known = { version: versionOf(attr), reach: Math.sqrt(most) }))
    }
    total += Math.abs(influences[m]) * known.reach
  }
  return total
}

// Grow `out` (min xyz, max xyz) by a box moved by the matrix at `at` in `mats`.
function addMovedBox(out, mats, at, box, b, pad) {
  const cx = (box[b] + box[b + 3]) / 2, cy = (box[b + 1] + box[b + 4]) / 2, cz = (box[b + 2] + box[b + 5]) / 2
  const hx = (box[b + 3] - box[b]) / 2 + pad, hy = (box[b + 4] - box[b + 1]) / 2 + pad, hz = (box[b + 5] - box[b + 2]) / 2 + pad
  for (let r = 0; r < 3; r++) {
    const m0 = mats[at + r], m1 = mats[at + 4 + r], m2 = mats[at + 8 + r]
    const c = m0 * cx + m1 * cy + m2 * cz + mats[at + 12 + r]
    const h = Math.abs(m0) * hx + Math.abs(m1) * hy + Math.abs(m2) * hz
    if (c - h < out[r]) out[r] = c - h
    if (c + h > out[r + 3]) out[r + 3] = c + h
  }
}

function rayMeetsBox(o, d, box) {
  let near = -Infinity, far = Infinity
  for (let r = 0; r < 3; r++) {
    const slack = (Math.abs(box[r]) + Math.abs(box[r + 3])) * 1e-6 + 1e-9 // rounding
    const lo = box[r] - slack, hi = box[r + 3] + slack
    if (d[r] === 0) {
      if (o[r] < lo || o[r] > hi) return false
      continue
    }
    const a = (lo - o[r]) / d[r], b = (hi - o[r]) / d[r]
    near = Math.max(near, Math.min(a, b))
    far = Math.min(far, Math.max(a, b))
  }
  return far >= Math.max(near, 0)
}

let mats = new Float64Array(0)
const _box = new Float64Array(6)
const clear = () => { _box[0] = _box[1] = _box[2] = Infinity; _box[3] = _box[4] = _box[5] = -Infinity }
const _a = new THREE.Vector3(), _b = new THREE.Vector3(), _c = new THREE.Vector3()

// Does the line cross this triangle, give or take rounding? Either side counts; three decides about sides afterwards.
function crosses(o, d, a, b, c) {
  const e1x = b.x - a.x, e1y = b.y - a.y, e1z = b.z - a.z
  const e2x = c.x - a.x, e2y = c.y - a.y, e2z = c.z - a.z
  const px = d[1] * e2z - d[2] * e2y, py = d[2] * e2x - d[0] * e2z, pz = d[0] * e2y - d[1] * e2x
  const det = e1x * px + e1y * py + e1z * pz
  if (det === 0) return false
  const tx = o[0] - a.x, ty = o[1] - a.y, tz = o[2] - a.z
  const u = (tx * px + ty * py + tz * pz) / det
  if (!(u > -1e-3 && u < 1.001)) return false
  const qx = ty * e1z - tz * e1y, qy = tz * e1x - tx * e1z, qz = tx * e1y - ty * e1x
  const v = (d[0] * qx + d[1] * qy + d[2] * qz) / det
  return v > -1e-3 && u + v < 1.002
}

// A drop-in SkinnedMesh.raycast.
export function raycastSkinned(raycaster, intersects) {
  const { geometry, skeleton } = this
  if (this.material === undefined || !skeleton) return
  const layout = layoutOf(geometry)
  if (!layout || !layout.count) return
  _inverse.copy(this.matrixWorld).invert()
  _ray.copy(raycaster.ray).applyMatrix4(_inverse)
  const o = [_ray.origin.x, _ray.origin.y, _ray.origin.z]
  const d = [_ray.direction.x, _ray.direction.y, _ray.direction.z]
  const pad = morphReach(this)

  // where every bone in use takes what is bound to it, in the mesh's own space
  const need = skeleton.bones.length * 16
  if (mats.length < need) mats = new Float64Array(need)
  clear()
  for (const [bone, box] of layout.whole) {
    if (!skeleton.bones[bone]) return
    _bone.multiplyMatrices(this.bindMatrixInverse, skeleton.bones[bone].matrixWorld).multiply(skeleton.boneInverses[bone]).multiply(this.bindMatrix)
    mats.set(_bone.elements, bone * 16)
    addMovedBox(_box, mats, bone * 16, box, 0, pad)
  }
  if (!layout.anyLoose && !rayMeetsBox(o, d, _box)) return

  const { patches, start, bones, boxes, loose, corners, order, count } = layout
  const range = geometry.drawRange
  const from = range.start, to = range.start + range.count
  try {
    for (let p = 0; p < patches; p++) {
      if (!loose[p]) {
        clear()
        for (let i = start[p]; i < start[p + 1]; i++) addMovedBox(_box, mats, bones[i] * 16, boxes, i * 6, pad)
        if (!rayMeetsBox(o, d, _box)) continue
      }
      for (let i = p * PATCH; i < Math.min(count, (p + 1) * PATCH); i++) {
        const t = order[i]
        if (3 * t < from || 3 * t + 3 > to) continue
        this.getVertexPosition(corners[3 * t], _a)
        this.getVertexPosition(corners[3 * t + 1], _b)
        this.getVertexPosition(corners[3 * t + 2], _c)
        if (!crosses(o, d, _a, _b, _c)) continue
        geometry.drawRange = { start: 3 * t, count: 3 } // three makes the hit for just this triangle
        this._computeIntersections(raycaster, intersects, _ray)
      }
    }
  } finally {
    geometry.drawRange = range
  }
}

export function installFastSkinnedRaycast() {
  THREE.SkinnedMesh.prototype.raycast = raycastSkinned
}

// Sort a character's meshes (a root, or a list of them) ahead of the first click, a piece at a time while nothing else is happening.
export function prepareSkinnedRaycast(root) {
  const queue = []
  if (Array.isArray(root)) queue.push(...root)
  else root.traverse((o) => { if (o.isSkinnedMesh) queue.push(o) })
  const later = (fn) => (typeof requestIdleCallback === 'function' ? requestIdleCallback(fn, { timeout: 4000 }) : setTimeout(fn, 50))
  const next = () => {
    const mesh = queue.shift()
    if (!mesh) return
    if (mesh.parent) layoutOf(mesh.geometry)
    later(next)
  }
  later(next)
}
