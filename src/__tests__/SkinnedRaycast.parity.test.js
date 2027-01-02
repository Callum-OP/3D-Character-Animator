import { describe, it, expect } from 'vitest'
import * as THREE from 'three'
import { raycastSkinned } from '../three/skinnedRaycast.js'

// three's own (slow) version: skins every point, and its kept bounds have to be measured again for every pose.
const original = THREE.SkinnedMesh.prototype.raycast
function slow(mesh, raycaster) {
  mesh.boundingBox = mesh.boundingSphere = null
  mesh.computeBoundingBox()
  mesh.computeBoundingSphere()
  const hits = []
  original.call(mesh, raycaster, hits)
  return hits.sort((a, b) => a.distance - b.distance)
}
function fast(mesh, raycaster) {
  const hits = []
  raycastSkinned.call(mesh, raycaster, hits)
  return hits.sort((a, b) => a.distance - b.distance)
}

let seed = 7
const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647)
const range = (a, b) => a + (b - a) * rnd()

function character({ morphs = false, groups = false, indexed = true, side = THREE.FrontSide } = {}) {
  let g = new THREE.CylinderGeometry(0.25, 0.3, 2, 12, 24)
  if (!indexed) g = g.toNonIndexed()
  const n = g.attributes.position.count
  const si = new Uint16Array(n * 4), sw = new Float32Array(n * 4)
  for (let i = 0; i < n; i++) {
    const t = (g.attributes.position.getY(i) + 1) * 2 // 0..4 along the bones
    const a = Math.min(3, Math.floor(t)), f = Math.min(1, t - a)
    si.set([a, Math.min(4, a + 1), 0, 0], i * 4)
    sw.set([1 - f, f, 0, 0], i * 4)
  }
  g.setAttribute('skinIndex', new THREE.BufferAttribute(si, 4))
  g.setAttribute('skinWeight', new THREE.BufferAttribute(sw, 4))
  if (morphs) {
    g.morphTargetsRelative = true
    g.morphAttributes.position = [new THREE.BufferAttribute(Float32Array.from({ length: n * 3 }, () => range(-0.2, 0.2)), 3)]
  }
  const mat = () => new THREE.MeshBasicMaterial({ side })
  if (!groups) g.clearGroups()
  const mesh = new THREE.SkinnedMesh(g, groups ? [mat(), mat(), mat()] : mat())
  const bones = Array.from({ length: 5 }, (_, i) => {
    const b = new THREE.Bone()
    b.position.y = i ? 0.5 : -1
    return b
  })
  bones.reduce((p, c) => (p.add(c), c))
  const root = new THREE.Group()
  root.add(mesh)
  mesh.add(bones[0])
  root.updateMatrixWorld(true)
  mesh.bind(new THREE.Skeleton(bones))
  return { root, mesh, bones }
}

function compare({ root, mesh, bones }, poses = 12, rays = 25) {
  let hitCount = 0
  for (let p = 0; p < poses; p++) {
    root.position.set(range(-2, 2), range(-1, 1), range(-2, 2))
    root.rotation.set(range(-3, 3), range(-3, 3), range(-3, 3))
    root.scale.setScalar(range(0.3, 3))
    for (const b of bones) {
      b.rotation.set(range(-1, 1), range(-1, 1), range(-1, 1))
      b.scale.set(range(0.7, 1.4), range(0.7, 1.4), range(0.7, 1.4))
    }
    if (mesh.morphTargetInfluences) mesh.morphTargetInfluences[0] = range(-1, 1.5)
    root.updateMatrixWorld(true)
    for (let r = 0; r < rays; r++) {
      const v = Math.floor(rnd() * mesh.geometry.attributes.position.count)
      const target = mesh.getVertexPosition(v, new THREE.Vector3()).applyMatrix4(mesh.matrixWorld)
      target.add(new THREE.Vector3(range(-0.2, 0.2), range(-0.2, 0.2), range(-0.2, 0.2)))
      const from = new THREE.Vector3(range(-6, 6), range(-6, 6), range(-6, 6))
      const ray = new THREE.Raycaster(from, target.sub(from).normalize())
      const a = slow(mesh, ray), b = fast(mesh, ray)
      expect(b.map((h) => [h.faceIndex, h.face.materialIndex])).toEqual(a.map((h) => [h.faceIndex, h.face.materialIndex]))
      b.forEach((h, i) => {
        expect(h.distance).toBe(a[i].distance)
        expect(h.uv.equals(a[i].uv)).toBe(true)
      })
      hitCount += a.length
    }
  }
  expect(hitCount).toBeGreaterThan(poses)
}

describe('the quick hit test on posed characters', () => {
  it('finds exactly what three.js finds', () => compare(character()))
  it('with shape keys', () => compare(character({ morphs: true })))
  it('with several materials, seen from both sides', () => compare(character({ groups: true, side: THREE.DoubleSide })))
  it('without an index', () => compare(character({ indexed: false })))
  it('with weights that do not add up to one', () => {
    const c = character()
    const w = c.mesh.geometry.attributes.skinWeight
    for (let i = 0; i < w.count; i += 3) w.setXYZW(i, w.getX(i) * 0.6, w.getY(i) * 0.6, 0, 0)
    compare(c)
  })
  it('notices when points are edited', () => {
    const c = character()
    compare(c, 2)
    const pos = c.mesh.geometry.attributes.position
    for (let i = 0; i < pos.count; i++) pos.setX(i, pos.getX(i) * 2.5)
    pos.needsUpdate = true
    compare(c, 4)
  })
  it('keeps to the draw range and puts it back', () => {
    const c = character()
    c.mesh.geometry.setDrawRange(150, 1200)
    compare(c, 6)
    expect(c.mesh.geometry.drawRange).toEqual({ start: 150, count: 1200 })
  })
})
