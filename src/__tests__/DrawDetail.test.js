import { afterEach, describe, expect, it } from 'vitest'
import * as THREE from 'three'
import { MeshoptEncoder } from 'meshoptimizer/meshopt_encoder.module.js'
import { MeshoptSimplifier } from 'meshoptimizer/meshopt_simplifier.module.js'
import { buildTriangleLists } from '../three/drawDetailBuild.js'
import { preparedLists, setDetailBuilder, showDrawDetail } from '../three/drawDetail.js'
import { shareShadowMaterial } from '../three/shadowMaterials.js'

const ready = Promise.all([MeshoptEncoder.ready, MeshoptSimplifier.ready])
const build = async (part) => {
  await ready
  return buildTriangleLists(part, MeshoptEncoder, MeshoptSimplifier)
}
const wait = (ms) => new Promise((r) => setTimeout(r, ms))
const camera = (z) => {
  const c = new THREE.PerspectiveCamera(35, 1, 0.1, 1000)
  c.position.z = z
  c.updateMatrixWorld()
  return c
}
const triangles = (index) => {
  const list = []
  // the same corners in the same turn, whichever comes first
  for (let i = 0; i < index.count; i += 3) {
    const t = [index.getX(i), index.getX(i + 1), index.getX(i + 2)]
    const k = t.indexOf(Math.min(...t))
    list.push([t[k], t[(k + 1) % 3], t[(k + 2) % 3]].join())
  }
  return list.sort()
}

async function prepared(mesh) {
  const scene = new THREE.Scene()
  scene.add(mesh)
  mesh.geometry.computeBoundingSphere()
  scene.updateMatrixWorld(true)
  setDetailBuilder(build)
  showDrawDetail(scene, camera(5), 1000, { now: 0 })()
  showDrawDetail(scene, camera(5), 1000, { now: 1000 })()
  for (let i = 0; i < 100 && !preparedLists(mesh.geometry); i++) await wait(20)
  return scene
}
const drawnWith = (scene, mesh, z, options) => {
  const restore = showDrawDetail(scene, camera(z), 1000, options)
  const index = mesh.geometry.index
  const groups = mesh.geometry.groups
  restore()
  return { index, groups }
}
const ball = (material = new THREE.MeshBasicMaterial()) => new THREE.Mesh(new THREE.SphereGeometry(1, 96, 64), material)

afterEach(() => setDetailBuilder(null))

describe('drawing detail', () => {
  it('draws exactly the same triangles up close, and always when told to be exact', async () => {
    const mesh = ball()
    const own = mesh.geometry.index
    const scene = await prepared(mesh)
    for (const near of [drawnWith(scene, mesh, 1.05), drawnWith(scene, mesh, 400, { exact: true })]) {
      expect(near.index).not.toBe(own)
      expect(triangles(near.index)).toEqual(triangles(own))
    }
  })

  it('uses a lighter list from far away, and puts the real one back after the draw', async () => {
    const mesh = ball()
    const own = mesh.geometry.index
    const scene = await prepared(mesh)
    const far = drawnWith(scene, mesh, 60)
    expect(far.index.count).toBeLessThan(own.count / 2)
    expect(mesh.geometry.index).toBe(own)
    const lists = preparedLists(mesh.geometry)
    for (let i = 1; i < lists.length; i++) expect(lists[i].error).toBeGreaterThan(lists[i - 1].error)
  })

  it('keeps every triangle while the points are moved (cloth, sculpting) or a shape key is on', async () => {
    const mesh = ball()
    const own = mesh.geometry.index
    const scene = await prepared(mesh)
    mesh.geometry.attributes.position.needsUpdate = true
    expect(drawnWith(scene, mesh, 60).index.count).toBe(own.count)

    const face = ball()
    face.geometry.morphAttributes.position = [face.geometry.attributes.position.clone()]
    face.updateMorphTargets()
    const faceScene = await prepared(face)
    expect(drawnWith(faceScene, face, 60).index.count).toBeLessThan(own.count)
    face.morphTargetInfluences[0] = 0.5
    expect(drawnWith(faceScene, face, 60).index.count).toBe(own.count)
  })

  it('leaves see-through parts and parts drawn in pieces alone', async () => {
    const glass = ball(new THREE.MeshBasicMaterial({ transparent: true }))
    const scene = await prepared(glass)
    expect(drawnWith(scene, glass, 60).index).toBe(glass.geometry.index)
    const piece = ball()
    const other = await prepared(piece)
    piece.geometry.setDrawRange(0, 300)
    expect(drawnWith(other, piece, 60).index).toBe(piece.geometry.index)
  })

  it('forgets the lists when the triangles change', async () => {
    const mesh = ball()
    const scene = await prepared(mesh)
    const cut = new THREE.BufferAttribute(mesh.geometry.index.array.slice(0, 15000), 1)
    mesh.geometry.setIndex(cut)
    expect(drawnWith(scene, mesh, 60).index).toBe(cut)
  })

  it('keeps each material on its own triangles', async () => {
    const mesh = ball([new THREE.MeshBasicMaterial(), new THREE.MeshBasicMaterial()])
    const { geometry } = mesh
    const half = Math.floor(geometry.index.count / 6) * 3
    geometry.addGroup(0, half, 0)
    geometry.addGroup(half, geometry.index.count - half, 1)
    const own = geometry.groups
    const scene = await prepared(mesh)
    const near = drawnWith(scene, mesh, 1.05)
    const part = (index, g) => triangles({ count: g.count, getX: (i) => index.getX(g.start + i) })
    own.forEach((g, i) => {
      expect(near.groups[i].materialIndex).toBe(g.materialIndex)
      expect(part(near.index, near.groups[i])).toEqual(part(geometry.index, g))
    })
    expect(geometry.groups).toBe(own)
  })
})

describe('shadow materials', () => {
  it('shares one per kind of part, and leaves special ones to three', () => {
    const a = ball()
    const b = ball()
    const face = ball()
    face.geometry.morphAttributes.position = [face.geometry.attributes.position.clone()]
    const leaf = ball(new THREE.MeshBasicMaterial({ alphaTest: 0.5 }))
    const own = ball()
    own.customDepthMaterial = new THREE.MeshDepthMaterial()
    const before = own.customDepthMaterial
    for (const m of [a, b, face, leaf, own]) shareShadowMaterial(m)
    expect(a.customDepthMaterial).toBe(b.customDepthMaterial)
    expect(face.customDepthMaterial).not.toBe(a.customDepthMaterial)
    expect(leaf.customDepthMaterial).toBeUndefined()
    expect(own.customDepthMaterial).toBe(before)
    a.material = new THREE.MeshBasicMaterial({ alphaTest: 0.5 })
    shareShadowMaterial(a)
    expect(a.customDepthMaterial).toBeUndefined()
  })
})
