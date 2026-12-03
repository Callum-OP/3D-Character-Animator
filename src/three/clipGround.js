import * as THREE from 'three'

// Measure the animated vertices rather than bone positions or cached bounds.
export function groundCharacter(model, groundY) {
  const root = model.root
  if (root.parent) root.parent.updateWorldMatrix(true, false)
  root.updateMatrixWorld(true)
  const point = new THREE.Vector3()
  let lowest = Infinity
  for (const mesh of model.meshes || []) {
    let node = mesh
    while (node && node !== root && node.visible) node = node.parent
    if (node !== root || !root.visible || !mesh.geometry?.attributes.position) continue
    const position = mesh.geometry.attributes.position
    for (let i = 0; i < position.count; i++) {
      mesh.getVertexPosition(i, point).applyMatrix4(mesh.matrixWorld)
      lowest = Math.min(lowest, point.y)
    }
  }
  if (!Number.isFinite(lowest)) return false
  const parentMatrix = new THREE.Matrix3()
  if (root.parent) parentMatrix.setFromMatrix4(root.parent.matrixWorld)
  if (Math.abs(parentMatrix.determinant()) < 1e-12) {
    throw new Error('Cannot ground the character because its parent has zero scale.')
  }
  point.set(0, groundY - lowest, 0).applyMatrix3(parentMatrix.invert())
  root.position.add(point)
  root.updateMatrixWorld(true)
  return true
}
