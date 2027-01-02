import * as THREE from 'three'

// Where a character's mesh really is, posed. three.js works out a skinned mesh's bounds once and keeps them, so after
// a clip has carried the body away from its root everything that asks "where is it?" (the shadow light, off-screen
// culling) still looks at the starting place. Re-skinning every vertex per frame is far too slow; instead each bone
// gets a sphere around the vertices it moves, once, and a pose only has to move those spheres. A skinned vertex always
// lies between where its bones would put it, so the moved spheres contain it.

const RECHECK_MS = 1000 // edited geometry (sculpted, cloth) is measured again, but not on every frame
const MIN_WEIGHT = 0.01

const cache = new WeakMap() // points -> { skinIndex, skinWeight, version, at, bones: [{ index, sphere }] }; shared by the meshes drawn over a character
const _v = new THREE.Vector3()
const _m = new THREE.Matrix4()
const _toWorld = new THREE.Matrix4()
const _s = new THREE.Sphere()
const _box = new THREE.Box3()

function boneSpheres(mesh, now) {
  const { position, skinIndex, skinWeight } = mesh.geometry.attributes
  if (!position || !skinIndex || !skinWeight) return null
  const version = position.version ?? position.data?.version ?? 0
  const known = cache.get(position)
  if (known && known.skinIndex === skinIndex && known.skinWeight === skinWeight && (known.version === version || now - known.at < RECHECK_MS)) return known.bones
  const boxes = new Map()
  for (let i = 0; i < position.count; i++) {
    _v.fromBufferAttribute(position, i)
    for (let k = 0; k < 4; k++) {
      if (skinWeight.getComponent(i, k) < MIN_WEIGHT) continue
      const bone = skinIndex.getComponent(i, k)
      let box = boxes.get(bone)
      if (!box) boxes.set(bone, (box = new THREE.Box3()))
      box.expandByPoint(_v)
    }
  }
  const bones = [...boxes].map(([index, box]) => ({ index, sphere: box.getBoundingSphere(new THREE.Sphere()) }))
  cache.set(position, { skinIndex, skinWeight, version, at: now, bones })
  return bones
}

// World box around a skinned mesh as it is posed now (matrices must be up to date). Null when it has no usable skin.
export function skinnedWorldBox(mesh, out = new THREE.Box3(), now = performance.now()) {
  const skeleton = mesh.skeleton
  const bones = skeleton && boneSpheres(mesh, now)
  if (!bones?.length) return null
  out.makeEmpty()
  _toWorld.multiplyMatrices(mesh.matrixWorld, mesh.bindMatrixInverse)
  for (const { index, sphere } of bones) {
    const bone = skeleton.bones[index]
    if (!bone) continue
    _m.multiplyMatrices(_toWorld, bone.matrixWorld).multiply(skeleton.boneInverses[index]).multiply(mesh.bindMatrix)
    _s.copy(sphere).applyMatrix4(_m)
    if (Number.isFinite(_s.radius) && Number.isFinite(_s.center.x + _s.center.y + _s.center.z)) out.union(_s.getBoundingBox(_box))
  }
  return out.isEmpty() ? null : out
}

const _part = new THREE.Box3()

// Like Box3.setFromObject(root), but right for posed characters. `onSkinned(mesh, worldBox)` hears about each one.
export function posedWorldBox(root, out = new THREE.Box3(), onSkinned = null) {
  out.makeEmpty()
  const now = performance.now()
  root.traverse((obj) => {
    if (!obj.geometry) return
    if (obj.isSkinnedMesh) {
      const box = skinnedWorldBox(obj, _part, now)
      if (box) {
        out.union(box)
        onSkinned?.(obj, box)
        return
      }
    }
    const owner = obj.boundingBox !== undefined ? obj : obj.geometry // instanced and skinned meshes keep their own
    if (owner.boundingBox === null) owner.computeBoundingBox()
    if (owner.boundingBox && !owner.boundingBox.isEmpty()) out.union(_part.copy(owner.boundingBox).applyMatrix4(obj.matrixWorld))
  })
  return out
}
