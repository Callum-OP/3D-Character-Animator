import { buildSlotFallbackMap, classifyBone } from './bvh.js'

// Hips and their ancestors are shared by both halves, so neither partial
// mirror changes them. Unclassified descendants inherit their limb's region.
export function mirrorBodyBones(bones, region) {
  const fallback = buildSlotFallbackMap(bones)
  const boneSet = new Set(bones)
  const result = new Set()
  for (const bone of bones) {
    let current = bone
    while (current && boneSet.has(current)) {
      const slot = classifyBone(current.name) || fallback.get(current.name)
      const role = slot?.split('.')[0]
      if (role === 'hips') break
      if (['upperLeg', 'lowerLeg', 'foot', 'toe'].includes(role)) {
        if (region === 'lower') result.add(bone)
        break
      }
      if (['spine', 'chest', 'neck', 'head', 'shoulder', 'upperArm', 'lowerArm', 'hand'].includes(role)) {
        if (region === 'upper') result.add(bone)
        break
      }
      current = current.parent
    }
  }
  return result
}
