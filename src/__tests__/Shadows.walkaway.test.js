import { describe, it, expect } from 'vitest'
import * as THREE from 'three'
import { skinnedWorldBox, posedWorldBox } from '../three/skinBounds.js'
import { fitShadowExtents } from '../three/shadowFit.js'

// A two-bone column, 2 high, weights blended half way up.
function column({ rootScale = 1 } = {}) {
  const geometry = new THREE.CylinderGeometry(0.2, 0.2, 2, 8, 8).translate(0, 1, 0)
  const p = geometry.attributes.position
  const index = []
  const weight = []
  for (let i = 0; i < p.count; i++) {
    const t = Math.min(1, Math.max(0, p.getY(i) - 0.5))
    index.push(0, 1, 0, 0)
    weight.push(1 - t, t, 0, 0)
  }
  geometry.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(index, 4))
  geometry.setAttribute('skinWeight', new THREE.Float32BufferAttribute(weight, 4))
  const hips = new THREE.Bone()
  const spine = new THREE.Bone()
  spine.position.y = 1
  hips.add(spine)
  const mesh = new THREE.SkinnedMesh(geometry, new THREE.MeshBasicMaterial())
  const root = new THREE.Group()
  root.scale.setScalar(rootScale)
  root.add(hips, mesh)
  root.updateMatrixWorld(true)
  mesh.bind(new THREE.Skeleton([hips, spine]))
  return { root, mesh, hips, spine }
}

const exact = (mesh) => {
  const box = new THREE.Box3()
  const v = new THREE.Vector3()
  for (let i = 0; i < mesh.geometry.attributes.position.count; i++) box.expandByPoint(mesh.getVertexPosition(i, v).applyMatrix4(mesh.matrixWorld))
  return box
}

describe('finding a character that a clip has carried away from its root', () => {
  for (const rootScale of [1, 0.01]) {
    it(`contains every posed vertex, without being far too big (root scale ${rootScale})`, () => {
      const { root, mesh, hips, spine } = column({ rootScale })
      for (const [x, z, bend] of [[0, 0, 0], [0, 9, 0.4], [-20, 25, 1.5]]) {
        hips.position.set(x / rootScale, 0, z / rootScale)
        spine.rotation.z = bend
        root.updateMatrixWorld(true)
        const truth = exact(mesh)
        const box = skinnedWorldBox(mesh)
        expect(box.clone().expandByScalar(1e-4).containsBox(truth)).toBe(true)
        expect(box.getSize(new THREE.Vector3()).length()).toBeLessThan(3 * truth.getSize(new THREE.Vector3()).length())
      }
    })
  }

  it('reports the moved place even though three has cached the old one, and leaves that cache alone', () => {
    const { root, mesh, hips } = column()
    new THREE.Box3().setFromObject(root)
    const cached = mesh.boundingBox
    hips.position.z = 25
    root.updateMatrixWorld(true)
    expect(new THREE.Box3().setFromObject(root).getCenter(new THREE.Vector3()).z).toBeCloseTo(0) // the trap
    expect(posedWorldBox(root).getCenter(new THREE.Vector3()).z).toBeCloseTo(25)
    expect(mesh.boundingBox).toBe(cached)
  })

  it('still measures ordinary meshes the ordinary way', () => {
    const root = new THREE.Group()
    const box = new THREE.Mesh(new THREE.BoxGeometry(1, 2, 3))
    box.position.set(4, 0, 0)
    root.add(box)
    root.updateMatrixWorld(true)
    expect(posedWorldBox(root).equals(new THREE.Box3().setFromObject(root))).toBe(true)
  })
})

describe('casters too spread out for one shadow map', () => {
  const at = (x, r = 1) => new THREE.Sphere(new THREE.Vector3(x, 0, 0), r)
  it('keeps the active character covered', () => {
    const focus = at(100)
    const spheres = [at(0), focus]
    expect(Math.abs(100 - fitShadowExtents(spheres, { maxHalf: 20 }).center.x)).toBeGreaterThan(20) // without focus: lost
    const fit = fitShadowExtents(spheres, { maxHalf: 20, focus })
    expect(Math.abs(100 - fit.center.x) + focus.radius).toBeLessThanOrEqual(20)
  })
  it('changes nothing when everything fits', () => {
    const spheres = [at(0), at(6)]
    expect(fitShadowExtents(spheres, { maxHalf: 20, focus: spheres[1] })).toEqual(fitShadowExtents(spheres, { maxHalf: 20 }))
  })
})
