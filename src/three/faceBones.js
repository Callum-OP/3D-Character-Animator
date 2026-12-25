import * as THREE from 'three'
import { FACE_BONES, FACE_BONE_NAMES, computeFaceBoneWeightsMixed, faceBoneLayout, faceBonePoses, mixFaceBonePose } from './faceRigMath.js'
import { ensureSkinAttributes, refreshSkeleton, reindexForRemovedBones, notifyBonesChanged } from './partRig.js'
import { lipsJoined } from './faceMouth.js'

// ---------------------------------------------------------------------------
// The Face Rigger's bone version: real bones under the head bone, skinned to the face with the same weights the shape
// keys use. They only turn, so they pose, key and export (BVH, glTF) like any other bone.
//
// faceRig.js calls these with the character at its rest pose (inside withRestPose) and keeps the record on
// model.__faceRig.bones = { names, created, skeletons: [{ skeleton, start }], skin: [{ mesh, verts, oldIdx, oldW }],
// rest: { boneName: [x, y, z, w] }, poses }.
// ---------------------------------------------------------------------------

const quatFromTurn = (t, out = new THREE.Quaternion()) => {
  const a = Math.hypot(t[0], t[1], t[2])
  if (a < 1e-9) return out.identity()
  return out.setFromAxisAngle(new THREE.Vector3(t[0] / a, t[1] / a, t[2] / a), a)
}

const EYE_BONES = ['Face_Eye_L', 'Face_Eye_R'].map((n) => FACE_BONE_NAMES.indexOf(n)).filter((k) => k >= 0)

function uniqueBoneName(base, used) {
  let name = base
  let n = 2
  while (used.has(name)) name = `${base}_${n++}`
  used.add(name)
  return name
}

// mesh rows: [{ mesh, meshIndex, points, index, role }], all skinned. `toFace` = world → face space.
export function addFaceBones(model, head, meshes, { markers, toFace, strength, eyePivots: sharedPivots = null, eyes = true, version = 2 }) {
  const K = FACE_BONES.length
  const info = { sealedMouth: [], innerParts: 0, eyeParts: 0 }
  // weights first: they also say where the eyeballs are
  let eyePivots = sharedPivots
  const perMesh = meshes.map((row) => {
    const i = {}
    const res = computeFaceBoneWeightsMixed(row.points, markers, { index: row.index, role: row.role || 'face', eyePivots: sharedPivots, info: i, jawShare: row.jawShare || null, tongue: !!row.tongue }, row.parts || null)
    if (i.sealedMouth && lipsJoined(row.points, row.index, markers)) info.sealedMouth.push(row.mesh.name || `Part ${row.meshIndex + 1}`)
    info.innerParts += i.innerParts
    info.eyeParts += i.eyeParts
    if (i.eyeParts && !eyePivots) eyePivots = res.eyePivots
    // eyes that don't turn: the eye bones are made (a rig keeps one layout) but hold nothing
    if (!eyes) for (const k of EYE_BONES) for (let v = k; v < res.weights.length; v += K) res.weights[v] = 0
    return { ...row, weights: res.weights }
  })
  const layout = faceBoneLayout(markers, eyePivots, { version })

  // ---- bones ----
  const fromFace = toFace.clone().invert()
  const used = new Set((model.bones || []).map((b) => b.name))
  const names = FACE_BONE_NAMES.map((n) => uniqueBoneName(n, used))
  const created = []
  const restWorld = [] // each bone's world matrix at rest
  const local = [] // each bone's matrix in its parent
  FACE_BONES.forEach((def, k) => {
    const parentK = def.parent ? FACE_BONE_NAMES.indexOf(def.parent) : -1
    const parentWorld = parentK >= 0 ? restWorld[parentK] : head.matrixWorld
    const pv = layout[def.name].pivot
    const world = fromFace.clone().multiply(new THREE.Matrix4().makeTranslation(pv[0], pv[1], pv[2]))
    const L = parentWorld.clone().invert().multiply(world)
    const bone = new THREE.Bone()
    bone.name = names[k]
    L.decompose(bone.position, bone.quaternion, bone.scale)
    restWorld[k] = world
    local[k] = L
    created[k] = bone
  })
  FACE_BONES.forEach((def, k) => {
    const parentK = def.parent ? FACE_BONE_NAMES.indexOf(def.parent) : -1
    ;(parentK >= 0 ? created[parentK] : head).add(created[k])
  })

  // ---- skeletons: each gets the bones with inverses made from ITS OWN bind of the head ----
  const skeletons = [...new Set(perMesh.map((r) => r.mesh.skeleton))]
  const skeletonRecs = skeletons.map((skeleton) => {
    const hi = skeleton.bones.indexOf(head)
    const headBind = hi >= 0 && skeleton.boneInverses[hi] ? skeleton.boneInverses[hi].clone().invert() : head.matrixWorld.clone()
    const bind = []
    FACE_BONES.forEach((def, k) => {
      const parentK = def.parent ? FACE_BONE_NAMES.indexOf(def.parent) : -1
      bind[k] = (parentK >= 0 ? bind[parentK] : headBind).clone().multiply(local[k])
    })
    const start = skeleton.bones.length
    skeleton.bones.push(...created)
    skeleton.boneInverses.push(...bind.map((m) => m.clone().invert()))
    refreshSkeleton(skeleton)
    return { skeleton, start }
  })

  // ---- skin: the face bones take their share, the bones each vertex already had keep the rest ----
  const skin = []
  for (const row of perMesh) {
    const { mesh, weights } = row
    ensureSkinAttributes(mesh.geometry)
    const start = skeletonRecs.find((s) => s.skeleton === mesh.skeleton).start
    const si = mesh.geometry.attributes.skinIndex
    const sw = mesh.geometry.attributes.skinWeight
    const n = si.count
    const verts = []
    for (let i = 0; i < n; i++) {
      let total = 0
      for (let k = 0; k < K; k++) total += weights[i * K + k]
      if (total > 1e-4) verts.push(i)
    }
    const oldIdx = new Uint32Array(verts.length * 4)
    const oldW = new Float32Array(verts.length * 4)
    const cand = []
    verts.forEach((v, n4) => {
      cand.length = 0
      let face = 0
      for (let k = 0; k < K; k++) {
        const w = weights[v * K + k]
        if (w > 1e-4) {
          cand.push([start + k, w])
          face += w
        }
      }
      for (let k = 0; k < 4; k++) {
        oldIdx[n4 * 4 + k] = si.array[v * 4 + k]
        oldW[n4 * 4 + k] = sw.array[v * 4 + k]
        const w = sw.array[v * 4 + k] * (1 - face)
        if (w > 1e-4) cand.push([si.array[v * 4 + k], w])
      }
      cand.sort((a, b) => b[1] - a[1])
      let sum = 0
      for (let k = 0; k < 4 && k < cand.length; k++) sum += cand[k][1]
      for (let k = 0; k < 4; k++) {
        si.array[v * 4 + k] = k < cand.length ? cand[k][0] : 0
        sw.array[v * 4 + k] = k < cand.length && sum > 0 ? cand[k][1] / sum : 0
      }
    })
    si.needsUpdate = true
    sw.needsUpdate = true
    skin.push({ mesh, verts: Uint32Array.from(verts), oldIdx, oldW })
  }

  model.bones.push(...created)
  if (model.__poseRestQuats) for (const b of created) model.__poseRestQuats.set(b, b.quaternion.clone())
  if (model.__poseRestPositions) for (const b of created) model.__poseRestPositions.set(b, b.position.clone())
  const record = {
    names,
    created,
    skeletons: skeletonRecs,
    skin,
    rest: Object.fromEntries(created.map((b) => [b.name, b.quaternion.toArray()])),
    poses: faceBonePoses(markers, strength, eyePivots, { version }),
  }
  notifyBonesChanged(model)
  return { record, info }
}

// Takes the face bones off again and gives every vertex back its own weights.
export function removeFaceBones(model, record) {
  if (!record) return
  for (const { mesh, verts, oldIdx, oldW } of record.skin) {
    const si = mesh.geometry?.attributes?.skinIndex
    const sw = mesh.geometry?.attributes?.skinWeight
    if (!si || !sw) continue
    verts.forEach((v, n) => {
      for (let k = 0; k < 4; k++) {
        si.array[v * 4 + k] = oldIdx[n * 4 + k]
        sw.array[v * 4 + k] = oldW[n * 4 + k]
      }
    })
    si.needsUpdate = true
    sw.needsUpdate = true
  }
  const count = record.created.length
  for (const { skeleton } of record.skeletons) {
    const start = skeleton.bones.indexOf(record.created[0])
    if (start < 0) continue
    if (start + count < skeleton.bones.length) reindexForRemovedBones(model, skeleton, start, count) // bones added later
    skeleton.bones.splice(start, count)
    skeleton.boneInverses.splice(start, count)
    refreshSkeleton(skeleton)
  }
  const gone = new Set(record.created)
  for (let i = model.bones.length - 1; i >= 0; i--) if (gone.has(model.bones[i])) model.bones.splice(i, 1)
  for (const b of record.created) {
    b.removeFromParent()
    model.__poseRestQuats?.delete(b)
    model.__poseRestPositions?.delete(b)
  }
  notifyBonesChanged(model)
}

// The face bones' turns for some ARKit values (canonical names → 0…1): { boneName: [x, y, z, w] } (rest × turn).
// Bones the values don't touch go back to rest, so applying a face replaces the last one.
export function faceBoneQuats(record, values) {
  const turns = mixFaceBonePose(record.poses, values)
  const out = {}
  const q = new THREE.Quaternion()
  const t = new THREE.Quaternion()
  FACE_BONE_NAMES.forEach((logical, k) => {
    const name = record.names[k]
    q.fromArray(record.rest[name])
    const turn = turns[logical]
    if (turn) q.multiply(quatFromTurn(turn, t))
    out[name] = q.toArray()
  })
  return out
}

// Reads the current face back as ARKit values (best fit, for "Save current face" in bone mode): each shape's share
// of the current turns, solved one bone group at a time by least squares on the shapes' own turns.
export function readFaceBoneValues(model, record) {
  const byName = new Map(model.bones.map((b) => [b.name, b]))
  const turns = {} // logical bone → current turn vector
  const inv = new THREE.Quaternion()
  const d = new THREE.Quaternion()
  FACE_BONE_NAMES.forEach((logical, k) => {
    const bone = byName.get(record.names[k])
    if (!bone) return
    inv.fromArray(record.rest[record.names[k]]).invert()
    d.copy(inv).multiply(bone.quaternion)
    if (d.w < 0) d.set(-d.x, -d.y, -d.z, -d.w)
    const s = Math.sqrt(Math.max(0, 1 - d.w * d.w))
    const a = 2 * Math.acos(Math.min(1, d.w))
    turns[logical] = s < 1e-9 ? [0, 0, 0] : [(d.x / s) * a, (d.y / s) * a, (d.z / s) * a]
  })
  // Greedy fit: shapes in order, each takes what is left along its own direction (clamped to 0…1).
  const left = JSON.parse(JSON.stringify(turns))
  const values = {}
  for (const [shape, bones] of Object.entries(record.poses)) {
    let dot = 0
    let norm = 0
    for (const [bone, t] of Object.entries(bones)) {
      const r = left[bone] || [0, 0, 0]
      for (let a = 0; a < 3; a++) {
        dot += r[a] * t[a]
        norm += t[a] * t[a]
      }
    }
    if (norm < 1e-12) continue
    const v = Math.min(1, Math.max(0, dot / norm))
    if (v < 0.02) continue
    values[shape] = Math.round(v * 1000) / 1000
    for (const [bone, t] of Object.entries(bones)) {
      const r = left[bone] || (left[bone] = [0, 0, 0])
      for (let a = 0; a < 3; a++) r[a] -= t[a] * v
    }
  }
  return values
}
