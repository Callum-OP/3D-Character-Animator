import { describe, it, expect } from 'vitest'
import * as THREE from 'three'
import { cloneForExport } from '../three/exportPose.js'

// One bone holding a 3-vertex mesh with one shape key that moves every vertex +Y by 1.
function rig() {
  const root = new THREE.Group()
  const bone = new THREE.Bone()
  bone.name = 'head'
  root.add(bone)
  const geom = new THREE.BufferGeometry()
  geom.setAttribute('position', new THREE.Float32BufferAttribute([1, 0, 0, 0, 1, 0, 0, 0, 1], 3))
  geom.setAttribute('normal', new THREE.Float32BufferAttribute([0, 0, 1, 0, 0, 1, 0, 0, 1], 3))
  geom.setAttribute('skinIndex', new THREE.Uint16BufferAttribute([0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0], 4))
  geom.setAttribute('skinWeight', new THREE.Float32BufferAttribute([1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0], 4))
  geom.morphAttributes.position = [new THREE.Float32BufferAttribute([0, 1, 0, 0, 1, 0, 0, 1, 0], 3)]
  geom.morphTargetsRelative = true
  const mesh = new THREE.SkinnedMesh(geom, new THREE.MeshBasicMaterial())
  mesh.name = 'face'
  root.add(mesh)
  root.updateMatrixWorld(true)
  mesh.bind(new THREE.Skeleton([bone]))
  mesh.updateMorphTargets()
  mesh.morphTargetDictionary = { jawOpen: 0 }
  return { root, bone, mesh }
}

describe('exporting with the pose baked in', () => {
  it('keeps the shape keys, turned with the pose, and their values', () => {
    const { root, bone, mesh } = rig()
    bone.quaternion.setFromAxisAngle(new THREE.Vector3(0, 0, 1), Math.PI / 2) // +Y now points to -X
    mesh.morphTargetInfluences[0] = 0.5
    root.updateMatrixWorld(true)
    const dup = cloneForExport(root, { pose: 'baked' })
    let out = null
    dup.traverse((o) => { if (o.isSkinnedMesh) out = o })
    const key = out.geometry.morphAttributes.position
    expect(key).toHaveLength(1)
    expect(out.geometry.morphTargetsRelative).toBe(true)
    // the key's +Y offset is turned with the head
    expect(key[0].getX(0)).toBeCloseTo(-1, 5)
    expect(key[0].getY(0)).toBeCloseTo(0, 5)
    expect(out.morphTargetInfluences).toEqual([0.5])
    expect(out.morphTargetDictionary).toEqual({ jawOpen: 0 })
    // the base shape is the posed one with the key at 0: (1,0,0) turned to (0,1,0)
    const p = out.geometry.attributes.position
    expect(p.getX(0)).toBeCloseTo(0, 5)
    expect(p.getY(0)).toBeCloseTo(1, 5)
    // and the live mesh's key value is left as it was
    expect(mesh.morphTargetInfluences[0]).toBe(0.5)
  })
})
