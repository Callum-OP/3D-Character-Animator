import * as THREE from 'three'

// three draws every shadow with one shared depth material. A program for parts with shape keys differs from one for
// parts without, so with both kinds in a scene it looked up the right program again for every part, on every frame.
// Here each kind of part gets a depth material of its own, which three then keeps the program of.

const byKind = new Map()
const ours = new WeakSet()

// three makes a separate depth material for these itself (holes cut by a texture, displaced points, clipping).
const isSpecial = (m) => !!m && (m.alphaTest > 0 || !!m.displacementMap || !!m.clippingPlanes?.length)

export function shareShadowMaterial(mesh) {
  const current = mesh.customDepthMaterial
  if (current && !ours.has(current)) return // someone else's choice
  const { material, geometry } = mesh
  const special = Array.isArray(material) ? material.some(isSpecial) : isSpecial(material)
  if (special || mesh.isInstancedMesh || mesh.isBatchedMesh) {
    if (current) mesh.customDepthMaterial = undefined
    return
  }
  const { position, normal, color } = geometry?.morphAttributes || {}
  const kind = `${mesh.isSkinnedMesh ? 1 : 0}|${position?.length || 0}|${normal?.length || 0}|${color?.length || 0}`
  let shared = byKind.get(kind)
  if (!shared) {
    shared = new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking }) // as three's own
    byKind.set(kind, shared)
    ours.add(shared)
  }
  if (current !== shared) mesh.customDepthMaterial = shared
}
