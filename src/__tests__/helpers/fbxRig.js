import * as THREE from 'three'

// A character built the awkward way downloads often are: the skeleton hangs under a node that is turned on its side
// and scaled by 0.01, the character stands away from the origin, and it is loaded in a pose other than its bind.
export function awkwardCharacter() {
  const root = new THREE.Group()
  root.name = 'HeroRoot'
  const armature = new THREE.Group()
  armature.name = 'Armature'
  armature.rotation.x = -Math.PI / 2
  armature.scale.setScalar(0.01)
  root.add(armature)
  const bone = (name, parent, y) => {
    const b = new THREE.Bone()
    b.name = name
    b.position.set(0, 0, y)
    parent.add(b)
    return b
  }
  const hips = bone('Hips', armature, 100)
  const chest = bone('Chest', hips, 50)
  const head = bone('Head', chest, 50)
  chest.rotation.set(0.2, 0.1, 0)

  const geometry = new THREE.BoxGeometry(0.4, 1.2, 0.2, 1, 6, 1).translate(0, 1.5, 0)
  const pos = geometry.attributes.position
  const index = []
  const weight = []
  for (let i = 0; i < pos.count; i++) {
    const t = Math.min(1.999, Math.max(0, (pos.getY(i) - 0.9) / 0.6))
    const j = Math.floor(t)
    index.push(j, j + 1, 0, 0)
    weight.push(1 - (t - j), t - j, 0, 0)
  }
  geometry.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(index, 4))
  geometry.setAttribute('skinWeight', new THREE.Float32BufferAttribute(weight, 4))
  geometry.morphAttributes.position = [new THREE.Float32BufferAttribute(new Float32Array(pos.count * 3).fill(0.05), 3)]
  geometry.morphTargetsRelative = true
  const mesh = new THREE.SkinnedMesh(geometry, new THREE.MeshStandardMaterial({ name: 'Skin' }))
  mesh.name = 'Body'
  mesh.morphTargetDictionary = { smile: 0 }
  mesh.morphTargetInfluences = [0]
  root.add(mesh)
  const hat = new THREE.Mesh(new THREE.BoxGeometry(20, 20, 10), new THREE.MeshBasicMaterial({ name: 'Hat', color: 0xff0000 }))
  hat.name = 'Hat'
  hat.position.set(0, 0, 30)
  head.add(hat)
  root.updateMatrixWorld(true)
  mesh.bind(new THREE.Skeleton([hips, chest, head]))

  const q = (x, y, z) => new THREE.Quaternion().setFromEuler(new THREE.Euler(x, y, z)).toArray()
  const clip = new THREE.AnimationClip('Walk', 1, [
    new THREE.QuaternionKeyframeTrack('Hips.quaternion', [0, 1], [...q(0, 0, 0), ...q(0, 0, 0.6)]),
    new THREE.QuaternionKeyframeTrack('Chest.quaternion', [0, 0.5, 1], [...q(0.2, 0.1, 0), ...q(0.9, 0, 0.3), ...q(0.2, 0.1, 0)]),
    new THREE.VectorKeyframeTrack('Hips.position', [0, 1], [0, 0, 100, 0, -80, 120]),
    new THREE.NumberKeyframeTrack('Body.morphTargetInfluences', [0, 1], [0, 1]),
  ])
  root.position.set(2, 0, -1)
  root.rotation.y = 0.7
  root.updateMatrixWorld(true)
  return { root, bones: [hips, chest, head], skinnedMeshes: [mesh], meshes: [mesh, hat], skeleton: mesh.skeleton, clips: [clip], info: {}, mesh, hat }
}

export const animationRefs = {
  requestRender() {}, suspendPosing() {}, resumePosing() {}, onTime() {}, setContinuousRender() {},
}

// Every vertex of a mesh as it is on screen, in world space.
export function worldVertices(mesh) {
  const v = new THREE.Vector3()
  return Array.from({ length: mesh.geometry.attributes.position.count }, (_, i) => {
    mesh.getVertexPosition(i, v)
    return v.applyMatrix4(mesh.matrixWorld).toArray()
  })
}
