import { collectShapeKeys } from '../../panels/ShapeKeyPickerUtils.js'
import { faceTargetFor } from '../faceActions.js'
import { FACE_SHAPE_NAMES } from '../faceRigMath.js'
import { faceRigMode, faceRigBoneQuats, mayHaveOwnFaceBones, ownFaceBones, ownFaceBonePose } from '../faceRig.js'
import { indexShapeKeys, isFaceShapeName, resolveExpression } from '../faceExpressions.js'
import { shapesFor } from './faceMap.js'

// What turns ARKit values into this character's face, looked up once so it can run every frame.
// Returns { drive: 'shapes' | 'bones', pose(values) → { shapes: { shapeKeyName: value }, bones: { name: { q, p? } } } },
// or null when the character has no face to drive.
export function createFaceDriver(model, target = 'auto') {
  const drive = faceTargetFor(target, model)
  if (!drive) return null
  const onOwnBones = (fit, values) => {
    const out = {}
    for (const [name, v] of Object.entries(ownFaceBonePose(fit, values))) out[name] = Array.isArray(v) ? { q: v } : v
    return out
  }
  if (drive === 'bones') {
    if (faceRigMode(model) === 'bones') {
      return {
        drive,
        pose(values) {
          const mix = Object.fromEntries(resolveExpression(values, FACE_SHAPE_NAMES).values)
          return { shapes: {}, bones: Object.fromEntries(Object.entries(faceRigBoneQuats(model, mix) || {}).map(([name, q]) => [name, { q }])) }
        },
      }
    }
    const fit = ownFaceBones(model)
    if (!fit) return null
    return { drive, pose: (values) => ({ shapes: {}, bones: onOwnBones(fit, Object.fromEntries(resolveExpression(values, fit.shapes).values)) }) }
  }
  const names = collectShapeKeys(model.meshes).map((k) => k.name).filter(isFaceShapeName)
  if (!names.length) return null
  const index = indexShapeKeys(names)
  // Parts the shape keys have nothing for (often the eyes) go to the character's own face bones, if it has them.
  const fit = mayHaveOwnFaceBones(model) ? ownFaceBones(model) : null
  return {
    drive,
    pose(values) {
      const { values: shapes, missing } = shapesFor(values, index)
      let bones = {}
      if (fit && missing.length) {
        const rest = Object.fromEntries(missing.map((k) => [k, values[k]]))
        const mix = resolveExpression(rest, fit.shapes).values
        if (mix.size) bones = onOwnBones(fit, Object.fromEntries(mix))
      }
      return { shapes: Object.fromEntries(shapes), bones }
    },
  }
}
