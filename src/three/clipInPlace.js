import * as THREE from 'three'

// Take the sideways/forward travel out of a clip so it plays "on the spot": the root bone keeps bobbing up and down, but
// stays where its first key put it. The travel is removed in WORLD space (the root's parent can be turned or scaled, as
// with Blender and Mixamo armatures, so a local axis is not necessarily the floor's up). Changes `clip` in place and
// returns it. `root` is the character the clip's tracks name their bones in (by name or uuid).
export function stripHorizontalRootMotion(clip, root) {
  if (!clip || !root) return clip
  const bones = new Map()
  root.traverse((o) => { if (o.isBone) { bones.set(o.name, o); bones.set(o.uuid, o) } })
  root.updateMatrixWorld(true)
  for (const track of clip.tracks) {
    const m = /^(.+)\.position$/.exec(track.name)
    if (!m || track.times.length < 2) continue
    const bone = bones.get(m[1])
    if (!bone) continue
    const toWorld = new THREE.Matrix3()
    if (bone.parent) toWorld.setFromMatrix4(bone.parent.matrixWorld)
    if (Math.abs(toWorld.determinant()) < 1e-12) continue
    const toLocal = toWorld.clone().invert()
    const first = new THREE.Vector3().fromArray(track.values, 0)
    const delta = new THREE.Vector3()
    for (let i = 0; i < track.times.length; i++) {
      delta.fromArray(track.values, i * 3).sub(first).applyMatrix3(toWorld)
      delta.x = 0
      delta.z = 0 // only the height change stays
      delta.applyMatrix3(toLocal).add(first).toArray(track.values, i * 3)
    }
  }
  return clip
}
