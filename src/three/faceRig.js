import * as THREE from 'three'
import {
  detectFaceMarkers, boxOfPoints, weldGroups, vertexNormals, shapeNamesForSet, faceEyePivots, refineMarkersFromParts,
  resolvePartRole, faceContext, computeFaceShapesMixed, lashesFollowLids, refineMarkersFromSkin, settleMarkersOnSkin, innerMouthParts, FACE_SHAPE_NAMES, faceMeasures, eyeballIslands, meshIslands, openEdgeLoops,
} from './faceRigMath.js'
import { fitFaceBoneMotions, chainWeights, readFaceBoneMotion } from './faceBoneFit.js'
import { pushSceneHistory } from './sceneHistory.js'
import { detectFacingYaw, classifyBone } from './bvh.js'
import { addCharacterMeshToEdit, removeCharacterMeshFromEdit } from './meshedit.js'
import { FACE_PRESETS, resolveExpression, expressionKeyName } from './faceExpressions.js'
import { addFaceBones, removeFaceBones, faceBoneQuats, readFaceBoneValues } from './faceBones.js'
import { normalizeMouthSpec, mouthWanted, generateMouthParts, makeMouthMeshes, cutLipLine, geometryWithCut, lipsJoined } from './faceMouth.js'

// ---------------------------------------------------------------------------
// Face Rigger: turns face markers into ARKit-named shape keys on the character's own face mesh(es), or (the bone
// version, faceBones.js) into face bones under the head bone that make the same ARKit shapes when posed.
//
// The markers and the shapes live in FACE SPACE (see faceRigMath.js): the character's root-local space turned so the
// face looks down +Z. The face is read at the character's REST pose, so the result does not depend on how it was
// posed, and a saved rig rebuilds exactly the same way when a project is opened. Shape keys are applied before
// skinning, so each face-space offset is taken back through that vertex's own skinning transform.
//
// What is saved (model.__faceRig.spec, and in projects / scene layouts):
//   { version, facing, markers, meshIndices, shapeSet, strength, expressions, mode: 'shapes' | 'bones', mouth }
// mouth (faceMouth.js): a generated mouth inside, added to the character as extra meshes when the rig is built (and
// taken away with it); 'replace' also hides the model's own mouth-inside parts while the rig is there.
// ---------------------------------------------------------------------------

export const FACE_RIG_VERSION = 2
// How far the shapes move by default (1 = the full amounts in faceRigMath.js, which read as exaggerated on most faces).
export const DEFAULT_FACE_STRENGTH = 0.5
export const FACINGS = [
  ['+z', 'Front is +Z (glTF / most models)'],
  ['-z', 'Front is −Z'],
  ['+x', 'Front is +X'],
  ['-x', 'Front is −X'],
]
const FACING_ANGLE = { '+z': 0, '-z': Math.PI, '+x': -Math.PI / 2, '-x': Math.PI / 2 }

export function facingMatrix(facing = '+z') {
  return new THREE.Matrix4().makeRotationY(FACING_ANGLE[facing] ?? 0)
}

// ---- Which meshes / bones make the face ------------------------------------------------------------------
const bare = (name) => String(name || '').replace(/^.*[:|]/, '').replace(/^mixamorig\d*_?/i, '')
const NOT_FACE = /hair|hat|helmet|cap\b|hood|glass|spectacle|earring|mask|bang|fringe|ponytail/i
// a part's single material saying it is not skin: hair, or an accessory (Fortnite's "…_FaceAcc" is the hair)
const NOT_FACE_MATERIAL = /hair|hat\b|helmet|glass|spectacle|earring|fringe|ponytail|acc(essor(y|ies))?(?![a-z])/i
const FACE_EXTRAS = /brow|lash|teeth|tooth|tongue|beard|mustache|moustache|lip|mouth|eyelid|gum/i
const NOT_EYE = /lash|lid|brow(?!n)|shadow|liner|socket|patch|occlusion|moisture|tear|wet/i
// Eyeball meshes (they turn to look, nothing else moves them). Not lashes, lids, brows or make-up.
export function isEyeMeshName(name) {
  const n = bare(name)
  return /eye|cornea|iris|pupil/i.test(n) && !NOT_EYE.test(n)
}
const materialNames = (mesh) => (Array.isArray(mesh?.material) ? mesh.material : [mesh?.material]).map((m) => m?.name || '').filter(Boolean)

// What a mesh is to the face (see FACE_ROLES in faceRigMath.js), from its own name and, for a face split into one part
// per material ("Face_3" with the material "Eye Whites"), its material's name.
//   a mesh called eye / eyeball …                   → 'eye' (the whole thing turns: a real eyeball)
//   a part whose material is an iris, pupil, cornea, highlight → 'eye'
//   a part whose material is the white of an eye    → 'fixed' (a flat eye painted on the face: it stays, the lids cover it)
//   lashes                                          → 'lash'
// What a separate part tells the marker finder: 'eye' (iris, pupil, eyeball), 'eyewhite' (an eyeball's white),
// 'opening' (the painted white of a flat eye), 'brow', 'mouth', 'teeth'
// (teeth, tongue, gums), 'brow?' (a small part with a hair material: maybe brows) or null.
export function partKind(mesh) {
  // a face with its parts in one mesh is not a part itself (materialParts says what is in it)
  if (materialNames(mesh).length > 1 && meshRole(mesh) === 'face' && materialParts(mesh)) return null
  const text = `${bare(mesh?.name)} ${materialNames(mesh).join(' ')}`
  const role = meshRole(mesh)
  if (role === 'fixed') return 'opening'
  if (role === 'eye') return /white|sclera/i.test(text) ? 'eyewhite' : 'eye'
  if (role === 'lash') return null
  if (/brow/i.test(text.replace(/brown/gi, ''))) return 'brow'
  if (/mouth/i.test(text)) return 'mouth'
  if (/teeth|tooth|tongue|gum/i.test(text)) return 'teeth'
  if (/hair|fur/i.test(text) && (mesh?.geometry?.attributes?.position?.count || 0) < 4000) return 'brow?' // brows often share the hair material
  return null
}

export function meshRole(mesh) {
  const name = bare(mesh?.name)
  if (/lash/i.test(name)) return 'lash'
  if (isEyeMeshName(name)) return 'eye'
  // one mesh, several materials: it is a face (with its parts in it) when one of them is
  const names = materialNames(mesh)
  if (names.length > 1) {
    const roles = names.map((n) => materialRole(n))
    return roles.includes('face') ? 'face' : roles[0]
  }
  return materialRole(names[0] || '')
}
function materialRole(mats) {
  if (/lash/i.test(mats)) return 'lash'
  if (/iris|pupil|cornea|highlight|catch_?light/i.test(mats) && !NOT_EYE.test(mats)) return 'eye'
  if (/(eye|sclera).*white|white.*eye|sclera/i.test(mats)) return 'fixed'
  if (/eye/i.test(mats) && !NOT_EYE.test(mats) && !/skin|face|head/i.test(mats)) return 'eye'
  return 'face'
}

// The parts inside one mesh with several materials (a whole face in one mesh: skin, lashes, eyes, brows, teeth …),
// by material: { vertexSlot: Int16Array (-1 = no material), triSlot: Int16Array, slots: [{ name, role, kind, count }] },
// or null for a mesh that is one part. A vertex several materials share goes with the skin.
export function materialParts(mesh) {
  const mats = Array.isArray(mesh?.material) ? mesh.material : null
  const geo = mesh?.geometry
  const pos = geo?.attributes?.position
  if (!mats || mats.length < 2 || !geo.groups?.length || !pos) return null
  const n = pos.count
  const idx = geo.index ? geo.index.array : null
  const tris = Math.floor((idx ? idx.length : n) / 3)
  const triSlot = new Int16Array(tris).fill(-1)
  const vertexSlot = new Int16Array(n).fill(-1)
  const counts = new Array(mats.length).fill(0)
  const stand = (mat, count) => ({ name: '', material: mat, geometry: { attributes: { position: { count } } } })
  const roles = mats.map((mat) => meshRole(stand(mat, 0)))
  for (const g of geo.groups) {
    const slot = g.materialIndex ?? 0
    if (slot < 0 || slot >= mats.length) continue
    const end = Math.min(idx ? idx.length : n, g.start + (Number.isFinite(g.count) ? g.count : Infinity))
    for (let k = g.start; k < end; k++) {
      if (k % 3 === 0) triSlot[k / 3] = slot
      const v = idx ? idx[k] : k
      const old = vertexSlot[v]
      if (old === -1) counts[slot]++
      if (old === -1 || (roles[slot] === 'face' && roles[old] !== 'face')) vertexSlot[v] = slot
    }
  }
  const slots = mats.map((mat, k) => ({ name: mat?.name || '', role: roles[k], kind: partKind(stand(mat, counts[k])), count: counts[k] }))
  const used = slots.filter((sl) => sl.count)
  if (used.length < 2 || used.every((sl) => sl.role === used[0].role && !sl.kind)) return null
  return { vertexSlot, triSlot, slots }
}

// What each vertex of a several-part mesh is to the face: { of: Uint8Array, list: [role] } for computeFaceShapesMixed,
// or null (one part). A small hair-coloured part counts as brows when it sits where brows are.
export function partRoles(parts, points, markers) {
  if (!parts) return null
  const n = points.length / 3
  const slotRole = parts.slots.map((sl, k) => {
    if (sl.kind !== 'brow?') return sl.role
    const sub = []
    for (let i = 0; i < n; i++) if (parts.vertexSlot[i] === k) sub.push(points[i * 3], points[i * 3 + 1], points[i * 3 + 2])
    return resolvePartRole(sl.role, sl.kind, new Float32Array(sub), markers)
  })
  const list = []
  const of = new Uint8Array(n)
  for (let i = 0; i < n; i++) {
    const role = parts.vertexSlot[i] >= 0 ? slotRole[parts.vertexSlot[i]] : 'face'
    let r = list.indexOf(role)
    if (r < 0) r = list.push(role) - 1
    of[i] = r
  }
  return list.length > 1 ? { of, list } : null
}

export function findHeadBone(model) {
  const bones = model?.bones || []
  // exporters add a number to keep names unique ("mixamorigHead_042")
  const plain = (b) => bare(b.name).replace(/[_.]\d+$/, '')
  return (
    bones.find((b) => /^head$/i.test(plain(b))) ||
    bones.find((b) => /head$/i.test(plain(b)) && !/(fore|top|end|front|tip)head$|^head_?(top|end)/i.test(plain(b))) ||
    headByShape(model)
  )
}

// A head bone for a skeleton whose names say nothing (bone_007D …): the bones that hold the skin at the very top of
// the character, and the one they all hang from. Null when there is no skin to go by.
function headByShape(model) {
  const meshes = (model?.meshes || []).filter((m) => m.isSkinnedMesh && m.skeleton && m.geometry?.attributes?.skinIndex)
  if (!meshes.length) return null
  model.root.updateMatrixWorld(true)
  const box = new THREE.Box3().setFromObject(model.root)
  const H = box.max.y - box.min.y
  if (!(H > 0)) return null
  const top = box.max.y - 0.08 * H
  const count = new Map()
  const v = new THREE.Vector3()
  let total = 0
  for (const mesh of meshes) {
    const pos = mesh.geometry.attributes.position
    const step = Math.max(1, Math.floor(pos.count / 6000))
    for (let i = 0; i < pos.count; i += step) {
      mesh.getVertexPosition(i, v)
      mesh.localToWorld(v)
      if (v.y < top) continue
      const b = dominantBone(mesh, i)
      if (!b) continue
      count.set(b, (count.get(b) || 0) + 1)
      total++
    }
  }
  if (total < 20) return null
  // the bones holding most of it (stray ones, a raised hand say, left out), then the bone they all hang from
  const ranked = [...count.entries()].sort((a, b) => b[1] - a[1])
  const keep = []
  let covered = 0
  for (const [b, c] of ranked) {
    keep.push(b)
    covered += c
    if (covered >= 0.9 * total) break
  }
  const chain = (b) => {
    const out = []
    for (let o = b; o?.isBone; o = o.parent) out.push(o)
    return out
  }
  let common = chain(keep[0])
  for (const b of keep.slice(1)) {
    const set = new Set(chain(b))
    common = common.filter((o) => set.has(o))
  }
  return common[0] || null
}

// The head bone and the bones under it that are the head itself: not hair, a hat or the like, which can hang far below
// the face (long hair down to the knees would stretch the head's box over the whole body).
function headBoneSet(head) {
  const set = new Set()
  const visit = (o) => {
    set.add(o)
    for (const c of o.children) if (c.isBone && !NOT_FACE_BONE.test(c.name)) visit(c)
  }
  if (head) visit(head)
  return set
}

function dominantBone(mesh, i) {
  const si = mesh.geometry.attributes.skinIndex
  const sw = mesh.geometry.attributes.skinWeight
  let best = -1
  let bw = 0
  for (let k = 0; k < si.itemSize; k++) {
    const w = sw.getComponent(i, k)
    if (w > bw) {
      bw = w
      best = si.getComponent(i, k)
    }
  }
  return best >= 0 ? mesh.skeleton.bones[best] : null
}

// One row per mesh of the character: { index, name, verts, headVerts, likely }.
export function faceMeshCandidates(model) {
  const meshes = model?.meshes || []
  const head = findHeadBone(model)
  const headSet = headBoneSet(head)
  model?.root?.updateMatrixWorld(true)
  const charBox = new THREE.Box3().setFromObject(model.root)
  const topY = charBox.max.y - (charBox.max.y - charBox.min.y) * 0.16
  const rows = meshes.map((mesh, index) => {
    const pos = mesh.geometry?.attributes?.position
    const verts = pos?.count || 0
    let headVerts = 0
    if (verts && head && mesh.isSkinnedMesh && mesh.geometry.attributes.skinIndex && mesh.skeleton) {
      for (let i = 0; i < verts; i++) if (headSet.has(dominantBone(mesh, i))) headVerts++
    } else if (verts) {
      const v = new THREE.Vector3()
      for (let i = 0; i < verts; i += Math.max(1, Math.floor(verts / 4000))) {
        v.fromBufferAttribute(pos, i).applyMatrix4(mesh.matrixWorld)
        if (v.y >= topY) headVerts += Math.max(1, Math.floor(verts / 4000))
      }
    }
    const name = mesh.name || `Part ${index + 1}`
    const role = meshRole(mesh)
    const material = materialNames(mesh).join(', ')
    const extra = FACE_EXTRAS.test(name) || FACE_EXTRAS.test(material) || role !== 'face'
    // eyes, brows or a mouth that a poor rig bound to the neck: they still are where the head is
    if (extra && !headVerts && verts && head && mesh.isSkinnedMesh) {
      const box = new THREE.Box3().setFromBufferAttribute(pos).applyMatrix4(mesh.matrixWorld)
      if ((box.min.y + box.max.y) / 2 >= topY) headVerts = verts
    }
    const generated = !!mesh.__faceRiggerMouth // the Face Rigger's own mouth: never a choice
    return { index, name, material, verts, headVerts, excluded: generated || NOT_FACE.test(name), hairish: materialNames(mesh).length === 1 && NOT_FACE_MATERIAL.test(material), extra, eye: role === 'eye' || role === 'fixed', role, generated }
  })
  // the face is not a mesh whose one material says hair or an accessory (Fortnite's "…_FaceAcc" hair is bigger than the head)
  const main = rows.filter((r) => !r.excluded && !r.hairish && !r.eye && r.role !== 'lash' && r.headVerts > 0).sort((a, b) => b.headVerts - a.headVerts)[0]
  // A face split into one mesh per material: the other parts hang off the same node as the main one.
  const mainParent = main ? meshes[main.index].parent : null
  for (const r of rows) {
    const sibling = !!mainParent && meshes[r.index].parent === mainParent && r.headVerts > 0
    // a hair-material part goes with the face only when small (brows in a hair material), not as the hair itself
    const hair = r.hairish && r.headVerts > 0.25 * main?.headVerts
    r.likely = !!main && (r === main || ((r.extra || sibling) && !r.excluded && !hair && r.headVerts > 0))
  }
  return rows
}

// ---- Reading the face at rest -----------------------------------------------------------------------------------
// Run `fn` with the character's bones at their rest pose, then put them back. `onError` tidies up if fn throws.
export function withRestPose(model, fn, onError = null) {
  const bones = [...(model?.bones || [])] // a copy: bones may be added while fn runs
  const saved = bones.map((b) => [b.quaternion.clone(), b.position.clone(), b.scale.clone()])
  const rq = model?.__poseRestQuats
  const rp = model?.__poseRestPositions
  for (const b of bones) {
    const q = rq?.get(b)
    if (q) b.quaternion.copy(q)
    const p = rp?.get(b)
    if (p) b.position.copy(p)
  }
  model?.root?.updateMatrixWorld(true)
  try {
    return fn()
  } catch (err) {
    onError?.()
    throw err
  } finally {
    bones.forEach((b, i) => {
      b.quaternion.copy(saved[i][0])
      b.position.copy(saved[i][1])
      b.scale.copy(saved[i][2])
    })
    model?.root?.updateMatrixWorld(true)
  }
}

// Face-space position of every vertex (no shape keys applied), and each vertex's own linear map from geometry space
// into face space (3×3, column-major). Call inside withRestPose.
export function sampleMesh(model, mesh, facing) {
  const geo = mesh.geometry
  const pos = geo.attributes.position
  const n = pos.count
  const rootInv = new THREE.Matrix4().copy(model.root.matrixWorld).invert()
  const A = facingMatrix(facing).multiply(rootInv).multiply(mesh.matrixWorld)
  const points = new Float32Array(n * 3)
  const lin = new Float32Array(n * 9)
  const skinned = mesh.isSkinnedMesh && mesh.skeleton && geo.attributes.skinIndex && geo.attributes.skinWeight
  const a = A.elements
  const write = (i, e, x, y, z) => {
    points[i * 3] = e[0] * x + e[4] * y + e[8] * z + e[12]
    points[i * 3 + 1] = e[1] * x + e[5] * y + e[9] * z + e[13]
    points[i * 3 + 2] = e[2] * x + e[6] * y + e[10] * z + e[14]
    const o = i * 9
    lin[o] = e[0]; lin[o + 1] = e[1]; lin[o + 2] = e[2]
    lin[o + 3] = e[4]; lin[o + 4] = e[5]; lin[o + 5] = e[6]
    lin[o + 6] = e[8]; lin[o + 7] = e[9]; lin[o + 8] = e[10]
  }
  if (!skinned) {
    for (let i = 0; i < n; i++) write(i, a, pos.getX(i), pos.getY(i), pos.getZ(i))
    return { points, lin }
  }
  const sk = mesh.skeleton
  const boneMats = sk.bones.map((b, k) => new THREE.Matrix4().multiplyMatrices(b ? b.matrixWorld : new THREE.Matrix4(), sk.boneInverses[k]).elements)
  const pre = new THREE.Matrix4().multiplyMatrices(A, mesh.bindMatrixInverse)
  const bind = mesh.bindMatrix
  const si = geo.attributes.skinIndex
  const sw = geo.attributes.skinWeight
  const S = new THREE.Matrix4()
  const T = new THREE.Matrix4()
  for (let i = 0; i < n; i++) {
    const s = S.elements
    s.fill(0)
    let total = 0
    for (let k = 0; k < si.itemSize; k++) {
      const w = sw.getComponent(i, k)
      if (!w) continue
      const m = boneMats[si.getComponent(i, k)]
      if (!m) continue
      total += w
      for (let j = 0; j < 16; j++) s[j] += w * m[j]
    }
    if (total <= 1e-8) {
      write(i, a, pos.getX(i), pos.getY(i), pos.getZ(i))
      continue
    }
    T.multiplyMatrices(pre, S).multiply(bind)
    write(i, T.elements, pos.getX(i), pos.getY(i), pos.getZ(i))
  }
  return { points, lin }
}

// Face-space offset → geometry-space offset for vertex i (solves lin · g = d).
function toGeometry(lin, i, dx, dy, dz, out) {
  const o = i * 9
  const a = lin[o], b = lin[o + 3], c = lin[o + 6]
  const d = lin[o + 1], e = lin[o + 4], f = lin[o + 7]
  const g = lin[o + 2], h = lin[o + 5], k = lin[o + 8]
  const det = a * (e * k - f * h) - b * (d * k - f * g) + c * (d * h - e * g)
  if (Math.abs(det) < 1e-20) {
    out[0] = out[1] = out[2] = 0
    return
  }
  const inv = 1 / det
  out[0] = ((e * k - f * h) * dx + (c * h - b * k) * dy + (b * f - c * e) * dz) * inv
  out[1] = ((f * g - d * k) * dx + (a * k - c * g) * dy + (c * d - a * f) * dz) * inv
  out[2] = ((d * h - e * g) * dx + (b * g - a * h) * dy + (a * e - b * d) * dz) * inv
}

// ---- Auto-find ----------------------------------------------------------------------------------------------------
// Pick the face mesh(es) and place the markers. Returns { meshIndices, markers, axisX, notes }.
export function autoFindFace(model, facing = '+z', meshIndices = null) {
  const rows = faceMeshCandidates(model)
  const chosen = meshIndices?.length ? meshIndices : rows.filter((r) => r.likely).map((r) => r.index)
  if (!chosen.length) throw new Error('No face mesh found. Tick the mesh that has the face.')
  const main = chosen.map((i) => rows[i]).filter(Boolean)
    .sort((x, y) => (x.eye ? 1 : 0) - (y.eye ? 1 : 0) || y.headVerts - x.headVerts || y.verts - x.verts)[0]
  const mesh = model.meshes[main.index]
  const head = findHeadBone(model)
  const headSet = headBoneSet(head)
  return withRestPose(model, () => {
    const { points } = sampleMesh(model, mesh, facing)
    const n = points.length / 3
    let headBox = null
    let headPoints = points
    const notes = []
    if (head && mesh.isSkinnedMesh && mesh.geometry.attributes.skinIndex) {
      const mask = new Uint8Array(n)
      let count = 0
      for (let i = 0; i < n; i++) if (headSet.has(dominantBone(mesh, i))) { mask[i] = 1; count++ }
      if (count > 30) {
        headBox = boxOfPoints(points, (i) => mask[i] === 1)
        // and only that skin is read for the face: a fringe or a hat brim in front of it is not the nose
        if (count < n) {
          headPoints = new Float32Array(count * 3)
          for (let i = 0, k = 0; i < n; i++) if (mask[i]) headPoints.set(points.subarray(i * 3, i * 3 + 3), 3 * k++)
        }
      }
    }
    if (!headBox) {
      const all = boxOfPoints(points)
      const charBox = withCharacterHeight(model, facing)
      const meshH = all.max[1] - all.min[1]
      if (charBox && meshH > 0.4 * (charBox.max[1] - charBox.min[1])) {
        const top = all.max[1] - (charBox.max[1] - charBox.min[1]) * 0.14
        headBox = boxOfPoints(points, (i) => points[i * 3 + 1] >= top)
        notes.push('used the top of the mesh as the head')
      }
    }
    // eyeballs held by eye bones inside one big mesh (an MMD or game body with the face in it): a left and right pair
    // of balls, each the skin of one bone under the head. They say where the face is in a head with a hat, a skull
    // cap of hair or a fringe: the face is read from just above the eyes down.
    const eyePair = headBox && mesh.isSkinnedMesh ? eyeBallPair(mesh, points, headSet, head, headBox) : null
    let faceBox = headBox
    if (eyePair) {
      const [y, gap] = eyePair.line
      faceBox = { min: [...headBox.min], max: [...headBox.max] }
      faceBox.max[1] = Math.min(headBox.max[1], y + 0.8 * gap)
      faceBox.min[1] = Math.max(headBox.min[1], y - 3.5 * gap)
    }
    const det = detectFaceMarkers(headPoints, { headBox: faceBox })
    // Separate eye, brow and mouth parts say exactly where those are (a flat anime face has no shape to find them by).
    const parts = chosen.filter((i) => i !== main.index).map((i) => model.meshes[i]).filter((m) => m?.geometry?.attributes?.position)
      .map((m) => ({ points: sampleMesh(model, m, facing).points, kind: partKind(m) })).filter((p) => p.kind)
    // a whole face in one mesh: its eye, brow and mouth materials are parts too
    const own = materialParts(mesh)
    if (own) {
      own.slots.forEach((slot, k) => {
        if (!slot.kind || !slot.count) return
        const sub = []
        for (let i = 0; i < n; i++) if (own.vertexSlot[i] === k) sub.push(points[i * 3], points[i * 3 + 1], points[i * 3 + 2])
        parts.push({ points: new Float32Array(sub), kind: slot.kind })
      })
    }
    if (eyePair && !parts.some((p) => p.kind === 'eye')) {
      parts.push({ points: eyePair.points, kind: 'eye' })
      notes.push('eyes from the eye bones')
    }
    // eyeballs in a mesh whose name says nothing (Object_369 …): a mesh in the head that makes a ball round where the
    // eyes were found places them, as an eye part would
    if (!parts.some((p) => p.kind === 'eye')) {
      const M0 = faceMeasures(det.markers)
      for (const r of rows) {
        const m = model.meshes[r.index]
        if (m === mesh || !m?.geometry?.attributes?.position || partKind(m)) continue
        if (!chosen.includes(r.index) && (r.excluded || !(r.headVerts > 0))) continue
        const pts = sampleMesh(model, m, facing).points
        if (nearEyes(pts, M0, 1)) {
          parts.push({ points: pts, kind: 'eye' })
          notes.push('eyes from the eyeballs')
          break
        }
      }
    }
    // eyeballs made as loose balls inside the face mesh itself (one mesh for the whole head)
    let ballVerts = null
    if (!parts.some((p) => p.kind === 'eye')) {
      const balls = eyeballIslands(points, triangleIndex(mesh.geometry), det.markers)
      if (balls) {
        parts.push({ points: balls.points, kind: 'eye' })
        ballVerts = balls.verts
        notes.push('eyes from the eyeballs in the face')
      }
    }
    const refined = refineMarkersFromParts(det.markers, parts, det.axisX)
    // The holes in the skin for the eyes and the mouth are where the lids and lips really are (an eye's white part
    // can run on under the skin, and a mouth part sits behind the lips).
    const tris = triangleIndex(mesh.geometry)
    const ownSkin = own ? (t) => own.triSlot[t] < 0 || (own.slots[own.triSlot[t]].role === 'face' && !own.slots[own.triSlot[t]].kind) : null
    // Only the skin's own holes: not the eyeballs in the mesh, nor small patches lying over the eyes (a wet line, a
    // shadow strip, lashes): an eye-sized piece with one rim and no hole in it, whose rim is its own outline and not
    // the lids. (A ring of lid skin made as its own piece has a hole, the opening, and counts.)
    const pieces = meshIslands(points, tris)
    const span = new Map()
    for (let i = 0; i < pieces.length; i++) {
      let b = span.get(pieces[i])
      if (!b) span.set(pieces[i], (b = [Infinity, -Infinity, Infinity, -Infinity]))
      b[0] = Math.min(b[0], points[i * 3])
      b[1] = Math.max(b[1], points[i * 3])
      b[2] = Math.min(b[2], points[i * 3 + 1])
      b[3] = Math.max(b[3], points[i * 3 + 1])
    }
    const rims = new Map()
    for (const l of openEdgeLoops(points, tris, ownSkin)) rims.set(pieces[l.verts[0]], (rims.get(pieces[l.verts[0]]) || 0) + 1)
    const eyeSized = 0.75 * faceMeasures(refined.markers).U
    const bigPiece = (t) => {
      const k = pieces[tris[t * 3]]
      const b = span.get(k)
      return b[1] - b[0] > eyeSized || b[3] - b[2] > eyeSized || rims.get(k) !== 1
    }
    const skinOnly = (t) => !ballVerts?.has(tris[t * 3]) && bigPiece(t) && (!ownSkin || ownSkin(t))
    let skin = refineMarkersFromSkin(refined.markers, [{ points, index: tris, keep: skinOnly }], det.axisX)
    // lips can be a small piece of their own too: looked at when the rest of the skin has no mouth opening
    if (!skin.mouth) {
      const small = refineMarkersFromSkin(skin.markers, [{ points, index: tris, keep: (t) => !ballVerts?.has(tris[t * 3]) && (!ownSkin || ownSkin(t)) }], det.axisX, { eyes: false })
      if (small.mouth) skin = { ...small, eyes: skin.eyes, notes: [...skin.notes, ...small.notes] }
    }
    // no eye holes in the face's own skin: the ring of lashes or lid skin round the eye may be another of the face's
    // meshes
    if (!skin.eyes) {
      const others = chosen.map((i) => model.meshes[i]).filter((m) => m !== mesh && m?.geometry?.attributes?.position && !partKind(m))
        .map((m) => ({ points: sampleMesh(model, m, facing).points, index: triangleIndex(m.geometry) }))
      const ring = refineMarkersFromSkin(skin.markers, others, det.axisX, { mouth: false })
      if (ring.eyes) skin = { ...ring, mouth: skin.mouth, notes: [...skin.notes, ...ring.notes] }
    }
    const settled = settleMarkersOnSkin(skin.markers, [{ points, index: tris, keep: ownSkin }], {
      corners: !skin.mouth, findLips: !skin.mouth && !parts.some((p) => p.kind === 'mouth' || p.kind === 'lips'),
    })
    return { meshIndices: chosen, markers: settled, axisX: det.axisX, notes: [...notes, ...det.notes, ...refined.notes, ...skin.notes] }
  })
}

// The groups of vertices ({ list }) that are pieces of their own: hardly a triangle joins them to the rest of the mesh.
// An eyeball is one; a lid or cheek bone's skin is joined all round.
function looseGroups(index, groups) {
  const groupOf = new Map()
  const count = new Map()
  for (const g of groups) {
    for (const i of g.list) groupOf.set(i, g)
    count.set(g, { tris: 0, joined: 0 })
  }
  for (let t = 0; t + 2 < (index?.length || 0); t += 3) {
    const ga = groupOf.get(index[t])
    const gb = groupOf.get(index[t + 1])
    const gc = groupOf.get(index[t + 2])
    for (const g of new Set([ga, gb, gc])) {
      if (!g) continue
      const c = count.get(g)
      c.tris++
      if (ga !== gb || gb !== gc) c.joined++
    }
  }
  return new Set([...count].filter(([, c]) => c.tris && c.joined <= 0.05 * c.tris).map(([g]) => g))
}

// The vertices of two eyeballs in a mesh: the skin of two bones under the head (not the head itself) that each make a
// small ball, mirror images of each other across the head. Returns { points, line: [eye height, gap between them] }
// or null.
function eyeBallPair(mesh, points, headSet, head, headBox) {
  const n = points.length / 3
  const groups = new Map()
  for (let i = 0; i < n; i++) {
    const b = dominantBone(mesh, i)
    if (!b || b === head || !headSet.has(b)) continue
    let g = groups.get(b)
    if (!g) groups.set(b, (g = { list: [], lo: [Infinity, Infinity, Infinity], hi: [-Infinity, -Infinity, -Infinity] }))
    g.list.push(i)
    for (let k = 0; k < 3; k++) {
      g.lo[k] = Math.min(g.lo[k], points[i * 3 + k])
      g.hi[k] = Math.max(g.hi[k], points[i * 3 + k])
    }
  }
  const width = headBox.max[0] - headBox.min[0]
  const axis = (headBox.max[0] + headBox.min[0]) / 2
  const loose = looseGroups(triangleIndex(mesh.geometry), groups.values())
  const island = meshIslands(points, triangleIndex(mesh.geometry))
  const balls = []
  for (const g of groups.values()) {
    if (g.list.length < 8 || !loose.has(g)) continue
    const ext = [0, 1, 2].map((k) => g.hi[k] - g.lo[k])
    const big = Math.max(...ext)
    if (big > 0.3 * width || Math.min(...ext) < 0.45 * big) continue
    const members = new Set(g.list)
    if (!roundish(points, (i) => members.has(i), g.lo, g.hi)) continue
    // Only what shows: some game models keep spare eye pieces (effects, other eyes) on the same bone, behind the eye.
    const depth = new Map()
    for (const i of g.list) depth.set(island[i], Math.max(depth.get(island[i]) ?? -Infinity, points[i * 3 + 2]))
    const list = g.list.filter((i) => depth.get(island[i]) >= g.hi[2] - 0.6 * ext[2])
    const box = list.length === g.list.length ? g : boxOfPoints(points, ((keep) => (i) => keep.has(i))(new Set(list)))
    const [lo, hi] = [box.lo || box.min, box.hi || box.max]
    balls.push({ list, c: [0, 1, 2].map((k) => (lo[k] + hi[k]) / 2), size: big })
  }
  let best = null
  for (let a = 0; a < balls.length; a++) {
    for (let b = a + 1; b < balls.length; b++) {
      const A = balls[a]
      const B = balls[b]
      const size = Math.max(A.size, B.size)
      if (Math.abs(A.size - B.size) > 0.3 * size) continue
      if (Math.abs(A.c[0] - axis + (B.c[0] - axis)) > 0.5 * size || Math.abs(A.c[0] - B.c[0]) < size) continue
      if (Math.abs(A.c[1] - B.c[1]) > 0.5 * size || Math.abs(A.c[2] - B.c[2]) > 0.5 * size) continue
      // the pair furthest forward (eyes, not ear studs or a hair clip pair)
      if (!best || A.c[2] + B.c[2] > best.z) best = { z: A.c[2] + B.c[2], list: [...A.list, ...B.list], line: [(A.c[1] + B.c[1]) / 2, Math.abs(A.c[0] - B.c[0])] }
    }
  }
  if (!best) return null
  const out = new Float32Array(best.list.length * 3)
  best.list.forEach((i, k) => out.set(points.subarray(i * 3, i * 3 + 3), k * 3))
  return { points: out, line: best.line }
}

function withCharacterHeight(model, facing) {
  const R = facingMatrix(facing)
  const rootInv = new THREE.Matrix4().copy(model.root.matrixWorld).invert()
  const box = new THREE.Box3()
  const v = new THREE.Vector3()
  for (const mesh of model.meshes || []) {
    const pos = mesh.geometry?.attributes?.position
    if (!pos) continue
    const M = new THREE.Matrix4().multiplyMatrices(R, rootInv).multiply(mesh.matrixWorld)
    for (let i = 0; i < pos.count; i += Math.max(1, Math.floor(pos.count / 2000))) box.expandByPoint(v.fromBufferAttribute(pos, i).applyMatrix4(M))
  }
  return box.isEmpty() ? null : { min: box.min.toArray(), max: box.max.toArray() }
}

// Face-space copies of the chosen meshes, for the Face Rigger's own preview.
// Returns { meshes: [{ index, points, geometryIndex }] }.
export function samplePreview(model, meshIndices, facing) {
  return withRestPose(model, () =>
    meshIndices
      .map((index) => model.meshes[index])
      .filter(Boolean)
      .map((mesh) => {
        const { points } = sampleMesh(model, mesh, facing)
        return { index: model.meshes.indexOf(mesh), name: mesh.name, points, geometryIndex: triangleIndex(mesh.geometry), role: meshRole(mesh), kind: partKind(mesh), parts: materialParts(mesh) }
      }),
  )
}

// The triangle index, or 0, 1, 2 … for a non-indexed mesh (every three vertices make a triangle).
export function triangleIndex(geo) {
  if (geo.index) return geo.index.array
  const n = geo.attributes.position.count
  const seq = new Uint32Array(n - (n % 3))
  for (let i = 0; i < seq.length; i++) seq[i] = i
  return seq
}

// ---- Adding / removing shape keys ---------------------------------------------------------------------------------
function materialsOf(mesh) {
  return Array.isArray(mesh.material) ? mesh.material : [mesh.material]
}

function appendMorph(mesh, name, delta, normalDelta) {
  const geo = mesh.geometry
  const list = geo.morphAttributes.position || []
  const relative = list.length ? geo.morphTargetsRelative : true
  if (!list.length) geo.morphTargetsRelative = true
  const base = geo.attributes.position.array
  const arr = relative ? delta : Float32Array.from(delta, (v, i) => v + base[i])
  const attr = new THREE.Float32BufferAttribute(arr, 3)
  attr.name = name
  geo.morphAttributes.position = [...list, attr]
  if (geo.morphAttributes.normal) {
    const nd = normalDelta || new Float32Array(delta.length)
    const baseN = geo.attributes.normal?.array
    const narr = relative || !baseN ? nd : Float32Array.from(nd, (v, i) => v + baseN[i])
    const nattr = new THREE.Float32BufferAttribute(narr, 3)
    nattr.name = name
    geo.morphAttributes.normal = [...geo.morphAttributes.normal, nattr]
  }
  if (!mesh.morphTargetInfluences) mesh.morphTargetInfluences = []
  if (!mesh.morphTargetDictionary) mesh.morphTargetDictionary = {}
  const idx = geo.morphAttributes.position.length - 1
  // keep the SAME arrays: animation bindings already hold references to them
  mesh.morphTargetInfluences[idx] = 0
  mesh.morphTargetDictionary[name] = idx
  return idx
}

function removeMorphs(mesh, names) {
  const geo = mesh?.geometry
  const list = geo?.morphAttributes?.position
  if (!list?.length) return
  const drop = new Set()
  list.forEach((attr, i) => {
    if (names.includes(attr.name)) drop.add(i)
  })
  if (!drop.size) return
  const keep = (arr) => arr.filter((_, i) => !drop.has(i))
  geo.morphAttributes.position = keep(list)
  if (geo.morphAttributes.normal) geo.morphAttributes.normal = keep(geo.morphAttributes.normal)
  const inf = mesh.morphTargetInfluences
  if (inf) {
    const kept = keep([...inf])
    inf.length = 0
    inf.push(...kept)
  }
  const dict = mesh.morphTargetDictionary
  if (dict) {
    for (const k of Object.keys(dict)) delete dict[k]
    geo.morphAttributes.position.forEach((attr, i) => {
      dict[attr.name || `morph${i}`] = i
    })
  }
  if (!geo.morphAttributes.position.length) {
    delete geo.morphAttributes.position
    delete geo.morphAttributes.normal
  }
  for (const m of materialsOf(mesh)) if (m) m.needsUpdate = true
}

export function normalizeFaceRigSpec(spec) {
  return {
    version: spec?.version === 1 ? 1 : FACE_RIG_VERSION, // a rig saved by an older version is rebuilt as it was
    facing: FACING_ANGLE[spec?.facing] !== undefined ? spec.facing : '+z',
    markers: Object.fromEntries(Object.entries(spec?.markers || {}).map(([k, v]) => [k, [...v].map(Number)])),
    meshIndices: [...new Set((spec?.meshIndices || []).map(Number).filter(Number.isInteger))],
    shapeSet: spec?.shapeSet === 'essential' ? 'essential' : 'full',
    strength: Math.min(2, Math.max(0.2, Number(spec?.strength) || DEFAULT_FACE_STRENGTH)),
    expressions: spec?.expressions !== false, // also add the presets as shape keys
    eyes: spec?.eyes !== false, // the eyeballs turn to look (eyeLook shape keys / the eye bones hold them)
    mode: spec?.mode === 'bones' ? 'bones' : 'shapes',
    mouth: normalizeMouthSpec(spec?.mouth),
  }
}

// ---- The generated mouth (faceMouth.js) ---------------------------------------------------------------------------
// The model's own mouth-inside parts (mouth, teeth, tongue, gums made as their own meshes) near the face.
// With `where` ({ markers, facing }) also those whose names say nothing (Object_375): everything in them sits inside the
// mouth, behind the lips.
export function ownMouthMeshIndices(model, meshIndices = [], where = null) {
  const rows = faceMeshCandidates(model)
  const near = rows
    .filter((r) => !model.meshes[r.index]?.__faceRiggerMouth)
    .filter((r) => meshIndices.includes(r.index) || r.likely)
  const named = (r) => ['mouth', 'teeth'].includes(partKind(model.meshes[r.index]))
  const inside = where?.markers
    ? withRestPose(model, () => near.filter((r) => !named(r) && meshRole(model.meshes[r.index]) === 'face' && !partKind(model.meshes[r.index]) &&
        allInMouth(model, model.meshes[r.index], where)).map((r) => r.index))
    : []
  return near.filter((r) => named(r) || inside.includes(r.index)).map((r) => r.index)
}

function allInMouth(model, mesh, { markers, facing = '+z' }) {
  if (!mesh?.geometry?.attributes?.position || mesh.geometry.attributes.position.count > 40000) return false
  const inner = innerMouthParts(sampleMesh(model, mesh, facing).points, triangleIndex(mesh.geometry), markers)
  return !!inner && inner.every((v) => v >= 0)
}

// Of these face meshes ([{ points }]), the ones with the skin round the lips, the one with the most of it first. (The
// biggest mesh of a face can be its hair, its body or the glass of a helmet.)
export function skinRoundLips(meshes, markers) {
  const { U, cx, mouthY, mouthC } = faceMeasures(markers)
  const rows = meshes.map((mesh) => {
    const { points } = mesh
    let near = 0
    for (let i = 0; i < points.length; i += 3) {
      if (Math.abs(points[i] - cx) < 0.6 * U && Math.abs(points[i + 1] - mouthY) < 0.4 * U && Math.abs(points[i + 2] - mouthC[2]) < 0.4 * U) near++
    }
    return { mesh, near }
  }).sort((a, b) => b.near - a.near || b.mesh.points.length - a.mesh.points.length)
  return rows.filter((r) => r.near >= 0.25 * rows[0].near).map((r) => r.mesh)
}

// Which "Inside the mouth" option suits this face, and why (shown to the user): { mode, why }. Keep when the model's own
// mouth will work, Replace when it is there but won't (see-through teeth, a lining that is closed or has holes in it),
// Add when nothing is behind the lips.
export function suggestMouthMode(model, { meshIndices, markers, facing = '+z' }) {
  const keep = { mode: 'keep', why: null }
  const chosen = (meshIndices || []).map((i) => model.meshes?.[i]).filter((m) => m?.geometry?.attributes?.position && !m.__faceRiggerMouth)
  const own = ownMouthMeshIndices(model, meshIndices, { markers, facing }).map((i) => model.meshes[i])
  const skin = chosen.filter((m) => meshRole(m) === 'face' && !own.includes(m))
  if (!skin.length || !markers) return keep
  // (the model's own materials: the app may be drawing it with stand-ins, toon ones, that are never see-through)
  const seeThrough = (m) => [model.materials?.originals?.get?.(m) || m.material].flat().some((mat) => mat && ((mat.transparent && mat.opacity < 0.9) || mat.transmission > 0.1))
  return withRestPose(model, () => {
    const M = faceMeasures(markers)
    const { U, cx, mouthY, mouthW, mouthC } = M
    const at = (m) => ({ points: sampleMesh(model, m, facing).points, index: triangleIndex(m.geometry) })
    let inside = own.length > 0
    for (const m of own) {
      if (seeThrough(m)) return { mode: 'replace', why: `the model's own ${partKind(m) === 'teeth' ? 'teeth or tongue are' : 'mouth is'} see-through` }
    }
    for (const m of [...own, ...skin]) {
      const { points, index } = at(m)
      const pieces = meshIslands(points, index)
      const inner = innerMouthParts(points, index, markers, M, pieces)
      if (!inner) continue
      inside = true
      for (const id of inner.lumps) {
        const holes = openEdgeLoops(points, index, (t) => pieces[index[t * 3]] === id).filter((l) => l.verts.length >= 6)
        const atLips = holes.filter(({ box }) => box.max[2] > mouthC[2] - 0.45 * U && box.min[0] < cx && box.max[0] > cx)
        if (!atLips.length) return { mode: 'replace', why: "the model's own mouth is a closed shape that can't open" }
        if (holes.length > atLips.length) return { mode: 'replace', why: "the lining of the model's own mouth has holes in it" }
      }
    }
    if (inside) return keep
    // skin that turns in at the lips and goes on behind them is a mouth too
    let behind = 0
    for (const m of skin) {
      const { points } = at(m)
      for (let i = 0; i < points.length; i += 3) {
        const back = mouthC[2] - points[i + 2]
        if (Math.abs(points[i] - cx) < 0.4 * mouthW && Math.abs(points[i + 1] - mouthY) < 0.3 * U && back > 0.2 * U && back < 0.8 * U) behind++
      }
    }
    return behind >= 12 ? keep : { mode: 'add', why: 'there is nothing behind the lips' }
  })
}

// The bone the mouth hangs from: the head, or else the bone most of the face round the mouth follows.
function mouthBone(model, face, markers, facing) {
  const head = findHeadBone(model)
  if (!face.isSkinnedMesh || !face.skeleton || !face.geometry.attributes.skinIndex) return null
  if (head && face.skeleton.bones.includes(head)) return head
  const { points } = sampleMesh(model, face, facing)
  const c = [(markers.lip_top[0] + markers.lip_bottom[0]) / 2, (markers.lip_top[1] + markers.lip_bottom[1]) / 2, markers.lip_top[2]]
  let best = 0
  let bd = Infinity
  for (let i = 0; i < points.length / 3; i++) {
    const d = (points[i * 3] - c[0]) ** 2 + (points[i * 3 + 1] - c[1]) ** 2 + (points[i * 3 + 2] - c[2]) ** 2
    if (d < bd) {
      bd = d
      best = i
    }
  }
  return dominantBone(face, best)
}

// The face mesh's own mouth inside (teeth, tongue, gums or a mouth bag modelled in the same mesh as the skin): left
// out of its index, so Replace hides it as it hides separate mouth meshes. Kept, it hung in the new mouth as loose
// pieces (rigged as lower mouth parts, it dropped with the jaw). Returns { mesh, original } or null when there is none.
function trimOwnMouth(model, mesh, spec) {
  const { points } = sampleMesh(model, mesh, spec.facing)
  const index = triangleIndex(mesh.geometry)
  const inner = innerMouthParts(points, index, spec.markers)
  if (!inner) return null
  return trimTriangles(mesh, index, (t) => inner[index[t]] >= 0 && inner[index[t + 1]] >= 0 && inner[index[t + 2]] >= 0)
}

// Gives the mesh a copy of its geometry without the triangles `drop(t)` picks (t: the triangle's place in `index`).
// Returns { mesh, original } (put `original` back to undo), or null when nothing is dropped.
function trimTriangles(mesh, index, drop) {
  const inside = drop
  const original = mesh.geometry
  // material groups are ranges of the index: rebuilt over what is kept
  const groups = original.groups.length ? original.groups : [{ start: 0, count: index.length, materialIndex: 0 }]
  const keep = []
  const kept = []
  for (const grp of groups) {
    const start = keep.length
    for (let t = grp.start; t < Math.min(index.length, grp.start + grp.count); t += 3) {
      if (!inside(t)) keep.push(index[t], index[t + 1], index[t + 2])
    }
    kept.push({ start, count: keep.length - start, materialIndex: grp.materialIndex })
  }
  if (keep.length === index.length) return null
  const g = original.clone()
  g.setIndex(keep)
  g.clearGroups()
  if (original.groups.length) for (const grp of kept) g.addGroup(grp.start, grp.count, grp.materialIndex)
  mesh.geometry = g
  return { mesh, original }
}

// Adds the generated mouth (call at rest). Returns { meshes, hidden: [[mesh, wasVisible]], indices, cut, trims } or
// null; cut = { mesh, original } when the face's joined lips were cut apart, trims = [{ mesh, original }] for face
// meshes whose own mouth inside is left out (see trimOwnMouth): those meshes have a new geometry until removed.
function addGeneratedMouth(model, spec) {
  if (!mouthWanted(spec.mouth)) return null
  const chosen = spec.meshIndices.map((i) => model.meshes?.[i]).filter((m) => m?.geometry?.attributes?.position)
  const ownMouth = ownMouthMeshIndices(model, spec.meshIndices, spec).map((i) => model.meshes[i])
  // the skin round the lips (not the mouth's parts), so the generated parts stay behind it
  const skinMeshes = skinRoundLips(chosen.filter((m) => meshRole(m) === 'face' && !ownMouth.includes(m))
    .map((mesh) => ({ mesh, points: sampleMesh(model, mesh, spec.facing).points })), spec.markers).map((r) => r.mesh)
  const face = skinMeshes[0]
  if (!face?.parent) return null
  const hidden = spec.mouth.mode === 'replace' ? ownMouth.map((m) => [m, m.visible]) : []
  // marked too, so re-applying the material look (which sets each part's own visibility) keeps them hidden
  for (const [m] of hidden) {
    m.visible = false
    m.userData.faceRigHidden = true
  }
  // lips that are one surface are cut apart first, so everything after sees (and rigs) the opened mouth
  let cut = null
  if (spec.mouth.openLips) {
    const { points } = sampleMesh(model, face, spec.facing)
    const index = triangleIndex(face.geometry)
    if (lipsJoined(points, index, spec.markers)) {
      const c = cutLipLine(points, index, spec.markers)
      if (c) {
        cut = { mesh: face, original: face.geometry, vertices: c.count }
        face.geometry = geometryWithCut(face.geometry, c)
      }
    }
  }
  const trims = []
  if (spec.mouth.mode === 'replace') {
    for (const m of chosen.filter((c) => meshRole(c) === 'face' && !ownMouth.includes(c))) {
      const t = trimOwnMouth(model, m, spec)
      if (t) trims.push(t)
    }
  }
  const toFace = facingMatrix(spec.facing).multiply(new THREE.Matrix4().copy(model.root.matrixWorld).invert())
  const bone = mouthBone(model, face, spec.markers, spec.facing)
  const skin = skinMeshes.map((m) => {
    const { points } = sampleMesh(model, m, spec.facing)
    const index = triangleIndex(m.geometry)
    const C = faceContext(points, spec.markers, { index })
    const jaw = new Float32Array(points.length / 3)
    for (let i = 0; i < jaw.length; i++) jaw[i] = C.jawWeight([points[i * 3], points[i * 3 + 1], points[i * 3 + 2]], i)
    return { points, index, jaw }
  })
  const parts = generateMouthParts(spec.markers, spec.mouth, skin)
  const meshes = makeMouthMeshes(parts, { face, bone, toFace })
  const indices = []
  for (const mesh of meshes) {
    indices.push(model.meshes.length)
    model.meshes.push(mesh)
    if (model.info?.meshes) model.info.meshes.push({ uuid: mesh.uuid, name: mesh.name })
    if (mesh.isSkinnedMesh && model.skinnedMeshes) model.skinnedMeshes.push(mesh)
    model.materials?.originals?.set?.(mesh, mesh.material)
    addCharacterMeshToEdit(model, mesh)
  }
  return { meshes, hidden, indices, cut, trims }
}

function removeGeneratedMouth(model, rec) {
  if (!rec) return
  for (const mesh of rec.meshes) {
    const i = model.meshes.indexOf(mesh)
    if (i >= 0) {
      model.meshes.splice(i, 1)
      model.info?.meshes?.splice?.(i, 1)
    }
    const k = model.skinnedMeshes?.indexOf(mesh) ?? -1
    if (k >= 0) model.skinnedMeshes.splice(k, 1)
    const made = model.materials?.originals?.get?.(mesh) // what it was made with, when the app draws it with a stand-in
    if (made && made !== mesh.material) made.dispose?.()
    model.materials?.originals?.delete?.(mesh)
    removeCharacterMeshFromEdit(mesh)
    mesh.removeFromParent()
    mesh.geometry.dispose()
    mesh.material.dispose()
  }
  for (const [mesh, visible] of rec.hidden) {
    delete mesh.userData.faceRigHidden
    mesh.visible = visible
  }
  // undone in the reverse order they were made (a trim can be of a cut geometry)
  for (const t of [...(rec.trims || [])].reverse()) {
    const trimmed = t.mesh.geometry
    t.mesh.geometry = t.original
    if (trimmed !== t.original) trimmed.dispose()
  }
  if (rec.cut) {
    const opened = rec.cut.mesh.geometry
    rec.cut.mesh.geometry = rec.cut.original
    if (opened !== rec.cut.original) opened.dispose()
  }
}

// The meshes the rig is built on: the chosen ones (less any the generated mouth replaces) and the generated mouth.
function rigMeshIndices(spec, mouth) {
  const hidden = new Set((mouth?.hidden || []).map(([m]) => m))
  return { list: [...spec.meshIndices, ...(mouth?.indices || [])], hidden }
}

// A mesh's role for the deformers, and (generated mouth parts) each vertex's share of the jaw.
function rigRole(mesh, points, markers) {
  if (mesh.__faceRiggerMouth) return 'inner'
  return resolvePartRole(meshRole(mesh), partKind(mesh), points, markers)
}
// For a mesh holding several parts (see materialParts): each vertex's role.
function rigParts(mesh, points, markers) {
  return mesh.__faceRiggerMouth ? null : partRoles(materialParts(mesh), points, markers)
}

export const FACE_RIG_MODES = [
  ['shapes', 'Shape keys (standard)'],
  ['bones', 'Face bones (BVH-friendly)'],
]

// Build the face shape keys from `spec` (replacing any this character already has from the Face Rigger).
// Returns { added: number, meshes: [names], skipped: [shape names the mesh already had] }.
export function buildFaceRig(model, rawSpec) {
  const spec = normalizeFaceRigSpec(rawSpec)
  if (!spec.meshIndices.length) throw new Error('Choose at least one face mesh.')
  if (spec.mode === 'bones') return buildFaceBoneRig(model, spec)
  const keptValues = captureRigValues(model)
  removeFaceRig(model)
  let mouth = null
  const names = shapeNamesForSet(spec.shapeSet).filter((n) => spec.eyes || !/^eyeLook/.test(n))
  const added = []
  const skipped = new Set()
  const meshNames = []
  const sealed = []
  let innerParts = 0
  let eyeParts = 0
  let expressionCount = 0
  withRestPose(model, () => {
    const sampled = new Map()
    const sample = (mesh) => {
      if (!sampled.has(mesh)) sampled.set(mesh, sampleMesh(model, mesh, spec.facing))
      return sampled.get(mesh)
    }
    mouth = addGeneratedMouth(model, spec)
    const { list, hidden } = rigMeshIndices(spec, mouth)
    const roleOf = (mesh) => rigRole(mesh, sample(mesh).points, spec.markers)
    const eyePivots = faceEyePivots(spec.meshIndices.map((i) => model.meshes?.[i]).filter((m) => m?.geometry?.attributes?.position)
      .map((mesh) => ({ points: sample(mesh).points, index: triangleIndex(mesh.geometry), role: roleOf(mesh) })), spec.markers)
    // lashes last: they go where the lids went
    const isLash = (i) => !!model.meshes?.[i]?.geometry?.attributes?.position && roleOf(model.meshes[i]) === 'lash'
    const skins = []
    for (const meshIndex of [...list.filter((i) => !isLash(i)), ...list.filter(isLash)]) {
      const mesh = model.meshes?.[meshIndex]
      if (!mesh?.geometry?.attributes?.position || hidden.has(mesh)) continue
      const own = mesh.morphTargetDictionary || {}
      const todo = names.filter((n) => {
        if (n in own) skipped.add(n)
        return !(n in own)
      })
      if (!todo.length) continue
      const { points, lin } = sample(mesh)
      const geo = mesh.geometry
      const info = {}
      const role = roleOf(mesh)
      const shapes = computeFaceShapesMixed(points, spec.markers, { shapes: todo, strength: spec.strength, index: triangleIndex(geo), role, eyePivots, info, jawShare: mesh.__faceRiggerJaw || null, tongue: mesh.__faceRiggerMouth === 'tongue' }, rigParts(mesh, points, spec.markers))
      if (role === 'face') skins.push({ points, index: triangleIndex(geo), shapes })
      if (role === 'lash' && skins.length) lashesFollowLids(points, triangleIndex(geo), shapes, spec.markers, skins)
      if (info.sealedMouth && lipsJoined(points, triangleIndex(geo), spec.markers)) sealed.push(mesh.name || `Part ${meshIndex + 1}`)
      innerParts += info.innerParts || 0
      eyeParts += info.eyeParts || 0
      const n = points.length / 3
      const wantNormals = !!geo.morphAttributes.normal
      const basePos = geo.attributes.position.array
      const index = triangleIndex(geo)
      const weld = wantNormals ? weldGroups(basePos) : null
      const baseNormals = wantNormals ? vertexNormals(basePos, index, weld) : null
      const g = [0, 0, 0]
      const start = geo.morphAttributes.position?.length || 0
      const these = []
      const made = new Map() // shape name → geometry-space offsets, for the expression keys below
      for (const name of todo) {
        const d = shapes[name]
        if (!d) continue
        const delta = new Float32Array(n * 3)
        for (let i = 0; i < n; i++) {
          const dx = d[i * 3], dy = d[i * 3 + 1], dz = d[i * 3 + 2]
          if (!dx && !dy && !dz) continue
          toGeometry(lin, i, dx, dy, dz, g)
          delta[i * 3] = g[0]
          delta[i * 3 + 1] = g[1]
          delta[i * 3 + 2] = g[2]
        }
        let nd = null
        if (wantNormals) {
          const moved = Float32Array.from(basePos, (v, i) => v + delta[i])
          const after = vertexNormals(moved, index, weld)
          nd = Float32Array.from(after, (v, i) => v - baseNormals[i])
        }
        appendMorph(mesh, name, delta, nd)
        these.push(name)
        made.set(name, delta)
      }
      // The presets as shape keys of their own ("Expr Smile" …), mixed from the parts just made, so they show up
      // with the other shape-key sliders. Only the parts this mesh got count (a separate teeth mesh only has the jaw).
      if (spec.expressions && made.size) {
        for (const preset of FACE_PRESETS) {
          if (preset.layer === 'eyes') continue // where the eyes look: the eyeLook keys already are that
          const exprName = expressionKeyName(preset.name)
          if (exprName in own) continue
          const { values } = resolveExpression(preset.values, [...made.keys()])
          if (!values.size) continue
          const delta = new Float32Array(n * 3)
          let movedAny = false
          for (const [part, v] of values) {
            const d = made.get(part)
            for (let i = 0; i < d.length; i++) delta[i] += d[i] * v
            movedAny = true
          }
          if (!movedAny) continue
          let nd = null
          if (wantNormals) {
            const moved = Float32Array.from(basePos, (v, i) => v + delta[i])
            const after = vertexNormals(moved, index, weld)
            nd = Float32Array.from(after, (v, i) => v - baseNormals[i])
          }
          appendMorph(mesh, exprName, delta, nd)
          these.push(exprName)
          expressionCount++
        }
      }
      if (these.length) {
        added.push({ meshIndex, start, names: these })
        if (!mesh.__faceRiggerMouth) meshNames.push(mesh.name || `Part ${meshIndex + 1}`)
        for (const m of materialsOf(mesh)) if (m) m.needsUpdate = true
      }
    }
  }, () => removeGeneratedMouth(model, mouth))
  model.__faceRig = { spec, added, mouth }
  restoreRigValues(model, keptValues)
  return {
    mode: 'shapes', added: added.reduce((s, a) => s + a.names.length, 0), meshes: meshNames, skipped: [...skipped],
    sealedMouth: sealed, innerParts, eyeParts, expressions: expressionCount, mouthParts: mouth?.meshes.length || 0,
    mouthReplaced: (mouth?.hidden.length || 0) + (mouth?.trims?.length || 0), lipsOpened: !!mouth?.cut,
  }
}

// The bone version: face bones under the head bone, skinned to the chosen meshes (which must be skinned to it).
function buildFaceBoneRig(model, spec) {
  const head = findHeadBone(model)
  if (!head) throw new Error('Face bones need a head bone, and this character has none. Use shape keys instead.')
  const keptPose = captureBonePose(model)
  removeFaceRig(model)
  const skippedMeshes = []
  let result = null
  let mouth = null
  withRestPose(model, () => {
    const rows = []
    mouth = addGeneratedMouth(model, spec)
    const { list, hidden } = rigMeshIndices(spec, mouth)
    for (const meshIndex of list) {
      const mesh = model.meshes?.[meshIndex]
      if (!mesh?.geometry?.attributes?.position || hidden.has(mesh)) continue
      const geo = mesh.geometry
      if (!mesh.isSkinnedMesh || !mesh.skeleton || !geo.attributes.skinIndex || !geo.attributes.skinWeight) {
        skippedMeshes.push(mesh.name || `Part ${meshIndex + 1}`)
        continue
      }
      const { points } = sampleMesh(model, mesh, spec.facing)
      rows.push({ mesh, meshIndex, points, index: triangleIndex(geo), role: rigRole(mesh, points, spec.markers), parts: rigParts(mesh, points, spec.markers), jawShare: mesh.__faceRiggerJaw || null, tongue: mesh.__faceRiggerMouth === 'tongue' })
    }
    if (!rows.some((r) => r.role !== 'inner')) throw new Error('Face bones need the face mesh to be skinned to the skeleton. Use shape keys for this character.')
    const toFace = facingMatrix(spec.facing).multiply(new THREE.Matrix4().copy(model.root.matrixWorld).invert())
    const eyePivots = faceEyePivots(rows, spec.markers)
    result = addFaceBones(model, head, rows, { markers: spec.markers, toFace, strength: spec.strength, eyePivots, eyes: spec.eyes, version: spec.version })
    result.meshNames = rows.filter((r) => r.role !== 'inner').map((r) => r.mesh.name || `Part ${r.meshIndex + 1}`)
  }, () => removeGeneratedMouth(model, mouth))
  model.__faceRig = { spec, added: [], bones: result.record, mouth }
  restoreBonePose(model, keptPose)
  return {
    mode: 'bones', added: result.record.created.length, bones: result.record.created.length, meshes: result.meshNames,
    skipped: [], skippedMeshes, sealedMouth: result.info.sealedMouth, innerParts: result.info.innerParts,
    eyeParts: result.info.eyeParts, expressions: 0, mouthParts: mouth?.meshes.length || 0, mouthReplaced: (mouth?.hidden.length || 0) + (mouth?.trims?.length || 0),
    lipsOpened: !!mouth?.cut,
  }
}

// Face bone turns kept across a rebuild (by name; the rebuilt bones are new objects).
function captureBonePose(model) {
  const rec = model?.__faceRig?.bones
  if (!rec) return null
  return rec.created.map((b) => [b.name, b.quaternion.clone()])
}
function restoreBonePose(model, kept) {
  if (!kept) return
  const byName = new Map(model.bones.map((b) => [b.name, b]))
  for (const [name, q] of kept) byName.get(name)?.quaternion.copy(q)
}

// Remove the shape keys the Face Rigger added (the model's own shape keys stay).
export function removeFaceRig(model) {
  const rig = model?.__faceRig
  if (!rig) return false
  for (const { meshIndex, names } of rig.added || []) removeMorphs(model.meshes?.[meshIndex], names)
  if (rig.bones) removeFaceBones(model, rig.bones)
  removeGeneratedMouth(model, rig.mouth)
  delete model.__faceRig
  return true
}

function captureRigValues(model) {
  const out = []
  for (const { meshIndex, names } of model?.__faceRig?.added || []) {
    const mesh = model.meshes?.[meshIndex]
    for (const name of names) {
      const idx = mesh?.morphTargetDictionary?.[name]
      if (idx != null) out.push([meshIndex, name, mesh.morphTargetInfluences[idx] || 0])
    }
  }
  return out
}

function restoreRigValues(model, values) {
  for (const [meshIndex, name, v] of values) {
    const mesh = model.meshes?.[meshIndex]
    const idx = mesh?.morphTargetDictionary?.[name]
    if (idx != null) mesh.morphTargetInfluences[idx] = v
  }
}

export function getFaceRigSpec(model) {
  return model?.__faceRig ? JSON.parse(JSON.stringify(model.__faceRig.spec)) : null
}
export function hasFaceRig(model) {
  return !!model?.__faceRig
}
export function faceRigShapeNames(model) {
  return [...new Set((model?.__faceRig?.added || []).flatMap((a) => a.names))]
}
// 'shapes', 'bones', or null when there is no face rig.
export function faceRigMode(model) {
  return model?.__faceRig ? (model.__faceRig.bones ? 'bones' : 'shapes') : null
}
// The bone names the Face Rigger made (empty for a shape-key rig).
export function faceRigBoneNames(model) {
  return model?.__faceRig?.bones ? [...model.__faceRig.bones.names] : []
}
// Bone turns for ARKit values (canonical name → 0…1) on a bone face rig: { boneName: [x, y, z, w] }, or null.
export function faceRigBoneQuats(model, values) {
  const rec = model?.__faceRig?.bones
  return rec ? faceBoneQuats(rec, values) : null
}
// The current bone face read back as ARKit values (canonical name → 0…1), or null.
export function readFaceRigBoneValues(model) {
  const rec = model?.__faceRig?.bones
  return rec ? readFaceBoneValues(model, rec) : null
}

// ---- The character's own face bones (not made here) -----------------------------------------------------------
// A face rig from elsewhere (a game character's face bones, eye / teeth / tongue bones), whatever its bones are called:
// each bone under the head gets the move and turn that best makes its skin follow each ARKit shape (faceBoneFit.js).
// Worked out once, at rest, and kept with the character: { names, rest: { name: { q, p } }, motions, toLocal, U }, or
// null when there is no face to fit to (no head bone, no face found, no face bones that move it).
export function ownFaceBones(model) {
  if (!model) return null
  if (model.__ownFaceBones !== undefined) return model.__ownFaceBones
  let fit = null
  try {
    fit = fitOwnFaceBones(model)
  } catch {
    fit = null
  }
  model.__ownFaceBones = fit
  return fit
}

// Cheap: could this character have face bones of its own? (A head bone with bones under it that hold skin.)
export function mayHaveOwnFaceBones(model) {
  if (!model || model.__faceRig?.bones) return false
  if (model.__ownFaceBones !== undefined) return !!model.__ownFaceBones
  const head = findHeadBone(model)
  if (!head) return false
  const under = new Set()
  const visit = (o) => {
    for (const c of o.children) {
      if (!c.isBone || NOT_FACE_BONE.test(c.name)) continue
      under.add(c)
      visit(c)
    }
  }
  visit(head)
  if (!under.size) return false
  for (const mesh of model.meshes || []) {
    const sk = mesh.skeleton
    if (!mesh.isSkinnedMesh || !sk) continue
    if (sk.bones.some((b) => under.has(b))) return true
  }
  return false
}

// Bones under the head that are not the face, in English and as Japanese / Chinese rigs name them (hair 髪 髮 发, fringe
// 前髪 劉海 刘海, hat 帽 …), and VRM spring bones (J_Sec_*: hair, ears, ribbons) and colliders.
const NOT_FACE_BONE = /hair|髪|髮|发|劉海|刘海|帽|hat|hood|cap|ahoge|アホ毛|bang|fringe|ponytail|braid|twintail|tail|ribbon|ear(?!lier)|耳|horn|角|j_sec_|_sec_|secondary|spring|collider|phys|dyn/i

// Which way a character with no Face Rigger rig faces, in its own space, from its skeleton's left and right limbs (a VRM
// 0.x character faces -Z). Only limbs named left and right count: guessing which side a bone is on from the skeleton's
// shape assumes the facing it is meant to find. '+z' when that can't be told.
export function guessFacing(model) {
  const limbs = (model?.bones || []).filter((b) => /^(upperLeg|upperArm|shoulder|foot|hand)\.[LR]$/.test(classifyBone(b.name) || ''))
  if (limbs.length < 2) return '+z'
  return withRestPose(model, () => {
    model.root.updateMatrixWorld(true)
    const inv = new THREE.Matrix4().copy(model.root.matrixWorld).invert()
    const restP = new Map(limbs.map((b) => [b, b.getWorldPosition(new THREE.Vector3()).applyMatrix4(inv)]))
    const yaw = detectFacingYaw(limbs, restP)
    const quarter = Math.round(yaw / (Math.PI / 2))
    return { 0: '+z', 1: '+x', [-1]: '-x', 2: '-z', [-2]: '-z' }[quarter] || '+z'
  })
}

function fitOwnFaceBones(model, facing = model.__faceRig?.spec?.facing || guessFacing(model)) {
  const head = findHeadBone(model)
  if (!head) return null
  // hair, hats, ears and spring bones hang off the head too, and a fringe does hold skin near the brows, but none of
  // them make an expression (and a bone under one is not a face bone either)
  const faceBones = []
  const visit = (o) => {
    for (const c of o.children) {
      if (!c.isBone || NOT_FACE_BONE.test(c.name)) continue
      faceBones.push(c)
      visit(c)
    }
  }
  visit(head)
  if (!faceBones.length) return null
  return withRestPose(model, () => {
    const found = autoFindFace(model, facing)
    const markers = found.markers
    const M = faceMeasures(markers)
    const U = M.U
    const toFace = facingMatrix(facing).multiply(new THREE.Matrix4().copy(model.root.matrixWorld).invert())
    // the meshes: the face, and anything else held by the face bones that sits in the face (eyes, teeth, tongue)
    const faceSet = new Set(faceBones)
    const inFace = (x, y, z) =>
      x > M.cx - 2 * U && x < M.cx + 2 * U && y > markers.chin[1] - 0.6 * U && y < (markers.brow_l[1] + markers.brow_r[1]) / 2 + 0.8 * U && z > markers.jaw[2] - 0.8 * U
    const rows = []
    model.meshes.forEach((mesh, meshIndex) => {
      const geo = mesh.geometry
      if (!mesh.isSkinnedMesh || !mesh.skeleton || !geo?.attributes?.skinIndex || !geo.attributes.skinWeight) return
      const chosen = found.meshIndices.includes(meshIndex)
      if (!chosen && !mesh.skeleton.bones.some((b) => faceSet.has(b))) return
      const { points } = sampleMesh(model, mesh, facing)
      const n = points.length / 3
      if (!chosen) {
        let inside = 0
        for (let i = 0; i < n; i++) if (inFace(points[i * 3], points[i * 3 + 1], points[i * 3 + 2])) inside++
        if (inside < 0.9 * n) return
      }
      let role = rigRole(mesh, points, markers)
      // eyeballs a mesh name says nothing about (Object_373 …): a separate small mesh all round the eye markers
      if (role === 'face' && meshIndex !== found.meshIndices[0] && nearEyes(points, M)) role = 'eye'
      const index = triangleIndex(geo)
      // eyeballs inside the face's (or the whole body's) mesh, each held by its own eye bone (MMD's 目, Eye_L …)
      const eyes = role === 'face' ? eyeballsInMesh(mesh, points, index, faceSet, M) : null
      rows.push({ mesh, meshIndex, points, index, role, skip: eyes?.verts, parts: role === 'eye' ? null : rigParts(mesh, points, markers) })
      if (eyes) rows.push({ mesh, meshIndex, points: eyes.points, index: eyes.index, sub: eyes.sub, role: 'eye', parts: null })
    })
    if (!rows.length) return null
    const eyePivots = faceEyePivots(rows, markers)
    const index = new Map(faceBones.map((b, k) => [b, k]))
    const pivots = faceBones.map((b) => b.getWorldPosition(new THREE.Vector3()).applyMatrix4(toFace).toArray())
    const fitRows = []
    const shapes = {}
    rows.forEach((row, r) => {
      const { mesh, points } = row
      const si = mesh.geometry.attributes.skinIndex
      const sw = mesh.geometry.attributes.skinWeight
      const n = points.length / 3
      const weightsOf = (j) => {
        const out = []
        if (row.skip?.has(j)) return out // fitted in its eye's row
        const i = row.sub ? row.sub[j] : j
        for (let k = 0; k < si.itemSize; k++) {
          const w = sw.getComponent(i, k)
          const b = w > 0 ? mesh.skeleton.bones[si.getComponent(i, k)] : null
          if (b) out.push([b, w])
        }
        return out
      }
      const links = chainWeights(n, weightsOf, index, (o) => (o.parent?.isBone ? o.parent : null))
      fitRows.push({ points, links })
      const d = computeFaceShapesMixed(points, markers, { shapes: FACE_SHAPE_NAMES, strength: DEFAULT_FACE_STRENGTH, index: row.index, role: row.role, eyePivots }, row.parts)
      for (const [name, v] of Object.entries(d)) (shapes[name] ||= [])[r] = v
    })
    if (!fitRows.some((row) => row.links.length)) return null
    const quality = {}
    const fitted = fitFaceBoneMotions(fitRows, faceBones.map((b, k) => ({ pivot: pivots[k] })), shapes, U, quality)
    // face space → each bone's own frame: a move goes into its parent's frame, a turn into its own
    const fromFace = new THREE.Matrix4().copy(toFace).invert()
    const fromFace3 = new THREE.Matrix3().setFromMatrix4(fromFace)
    const toLocal = faceBones.map((b) => {
      const parentInv = new THREE.Matrix3().setFromMatrix4(new THREE.Matrix4().copy(b.parent.matrixWorld).invert())
      const move = parentInv.clone().multiply(fromFace3)
      const q = b.getWorldQuaternion(new THREE.Quaternion())
      const rootQ = model.root.getWorldQuaternion(new THREE.Quaternion())
      const faceQ = new THREE.Quaternion().setFromRotationMatrix(facingMatrix(facing))
      // a face-space turn axis → world (root, then undo the facing turn) → the bone's own frame
      const turn = q.clone().invert().multiply(rootQ).multiply(faceQ.clone().invert())
      return { move: move.elements.slice(), turn: turn.toArray() }
    })
    // only shapes that move something, and only bones that some shape moves
    const motions = {}
    const used = new Set()
    for (const [name, m] of Object.entries(fitted)) {
      let big = 0
      for (let b = 0; b < faceBones.length; b++) {
        const t = Math.hypot(m[b * 6], m[b * 6 + 1], m[b * 6 + 2]) / U
        const w = Math.hypot(m[b * 6 + 3], m[b * 6 + 4], m[b * 6 + 5])
        if (t > 0.002 || w > 0.003) used.add(b)
        big = Math.max(big, t, w)
      }
      if (big > 0.002) motions[name] = m
    }
    if (!used.size || !Object.keys(motions).length) return null
    const rest = {}
    for (const b of faceBones) rest[b.name] = { q: b.quaternion.toArray(), p: b.position.toArray() }
    const result = { bones: faceBones.map((b) => b.name), used: [...used].map((k) => faceBones[k].name), rest, motions, toLocal, U, shapes: Object.keys(motions), quality, meshes: rows.map((r) => `${r.mesh.name}:${r.role}:${r.points.length / 3}${r.parts ? '+parts' : ''}`), eyePivots }
    return result
  })
}

// The eyeballs inside one mesh: the vertices held mostly by one face bone that make a ball round an eye. Returns
// { verts: Set of the mesh's vertices, points, index, sub (each point's vertex in the mesh) } or null.
function eyeballsInMesh(mesh, points, index, faceSet, M) {
  const n = points.length / 3
  const byBone = new Map()
  for (let i = 0; i < n; i++) {
    const b = dominantBone(mesh, i)
    if (!faceSet.has(b)) continue
    let list = byBone.get(b)
    if (!list) byBone.set(b, (list = []))
    list.push(i)
  }
  const loose = looseGroups(index, [...byBone.values()].map((list) => ({ list })))
  const verts = new Set()
  for (const { list } of loose) {
    if (list.length < 8) continue
    const pts = new Float32Array(list.length * 3)
    list.forEach((i, k) => pts.set(points.subarray(i * 3, i * 3 + 3), k * 3))
    if (nearEyes(pts, M)) for (const i of list) verts.add(i)
  }
  if (!verts.size) return null
  const sub = [...verts].sort((a, b) => a - b)
  const at = new Map(sub.map((i, k) => [i, k]))
  const pts = new Float32Array(sub.length * 3)
  sub.forEach((i, k) => pts.set(points.subarray(i * 3, i * 3 + 3), k * 3))
  const tris = []
  for (let t = 0; t + 2 < (index?.length || 0); t += 3) {
    const a = at.get(index[t])
    const b = at.get(index[t + 1])
    const c = at.get(index[t + 2])
    if (a !== undefined && b !== undefined && c !== undefined) tris.push(a, b, c)
  }
  return { verts, points: pts, index: new Uint32Array(tris), sub }
}

// True when the points (those `keep` passes, inside the box lo…hi) lie about evenly round the box's middle, as a ball's
// do (an eyeball scores about 0.17). A curved brow or eyeliner that fills a box as big is much less even (0.29 on Jun).
function roundish(points, keep, lo, hi) {
  const c = [0, 1, 2].map((k) => (lo[k] + hi[k]) / 2)
  let sum = 0
  let sum2 = 0
  let count = 0
  for (let i = 0; i < points.length / 3; i++) {
    if (!keep(i)) continue
    const d = Math.hypot(points[i * 3] - c[0], points[i * 3 + 1] - c[1], points[i * 3 + 2] - c[2])
    sum += d
    sum2 += d * d
    count++
  }
  if (!count || !(sum > 0)) return false
  const mean = sum / count
  return Math.sqrt(Math.max(0, sum2 / count - mean * mean)) / mean < 0.23
}

// True for an eyeball mesh (one eye or both): on each side of the face its vertices make a ball (about as deep as it is
// wide and tall) round that eye. Flat parts (lashes, highlights, an iris disc) are not.
function nearEyes(points, M, reach = 0.5) {
  const n = points.length / 3
  if (n < 8) return false
  let balls = 0
  for (const s of ['l', 'r']) {
    const e = M.eyes[s]
    const lo = [Infinity, Infinity, Infinity]
    const hi = [-Infinity, -Infinity, -Infinity]
    let count = 0
    for (let i = 0; i < n; i++) {
      if ((points[i * 3] > M.cx) !== (s === 'l')) continue
      count++
      for (let k = 0; k < 3; k++) {
        lo[k] = Math.min(lo[k], points[i * 3 + k])
        hi[k] = Math.max(hi[k], points[i * 3 + k])
      }
    }
    if (!count) continue
    if (count < 8) return false
    const ext = [0, 1, 2].map((k) => hi[k] - lo[k])
    const mid = [0, 1].map((k) => (lo[k] + hi[k]) / 2)
    const big = Math.max(...ext)
    if (big > 3.5 * e.r || big < 1.2 * e.r || Math.min(...ext) < 0.45 * big) return false
    if (!roundish(points, (i) => (points[i * 3] > M.cx) === (s === 'l'), lo, hi)) return false
    if (Math.hypot(mid[0] - e.centre[0], mid[1] - e.centre[1]) > reach * M.U) return false
    balls++
  }
  return balls > 0
}

// Bone transforms for ARKit values (canonical name → 0…1): { boneName: { q: [x, y, z, w], p: [x, y, z] } }.
export function ownFaceBonePose(fit, values) {
  const B = fit.bones.length
  const sum = new Float64Array(B * 6)
  for (const [name, v] of Object.entries(values || {})) {
    const m = fit.motions[name]
    if (!m || !v) continue
    for (let k = 0; k < B * 6; k++) sum[k] += m[k] * v
  }
  const out = {}
  const used = new Set(fit.used)
  const t = new THREE.Vector3()
  const w = new THREE.Vector3()
  const q = new THREE.Quaternion()
  const turnQ = new THREE.Quaternion()
  fit.bones.forEach((name, b) => {
    if (!used.has(name)) return
    const rest = fit.rest[name]
    const L = fit.toLocal[b]
    t.set(sum[b * 6], sum[b * 6 + 1], sum[b * 6 + 2]).applyMatrix3(new THREE.Matrix3().fromArray(L.move))
    w.set(sum[b * 6 + 3], sum[b * 6 + 4], sum[b * 6 + 5]).applyQuaternion(turnQ.fromArray(L.turn))
    const angle = w.length()
    q.fromArray(rest.q)
    if (angle > 1e-9) q.multiply(new THREE.Quaternion().setFromAxisAngle(w.divideScalar(angle), angle))
    out[name] = { q: q.toArray(), p: [rest.p[0] + t.x, rest.p[1] + t.y, rest.p[2] + t.z] }
  })
  return out
}

// The character's face bones read back as ARKit values (best fit), for saving the face.
export function readOwnFaceBoneValues(model, fit) {
  const byName = new Map(model.bones.map((b) => [b.name, b]))
  const B = fit.bones.length
  const cur = new Float32Array(B * 6)
  const d = new THREE.Quaternion()
  const t = new THREE.Vector3()
  fit.bones.forEach((name, b) => {
    const bone = byName.get(name)
    const rest = fit.rest[name]
    if (!bone || !rest) return
    const L = fit.toLocal[b]
    // back to face space: the inverse of what ownFaceBonePose does
    t.set(bone.position.x - rest.p[0], bone.position.y - rest.p[1], bone.position.z - rest.p[2])
    t.applyMatrix3(new THREE.Matrix3().fromArray(L.move).invert())
    d.fromArray(rest.q).invert().multiply(bone.quaternion)
    if (d.w < 0) d.set(-d.x, -d.y, -d.z, -d.w)
    const s = Math.sqrt(Math.max(0, 1 - d.w * d.w))
    const a = 2 * Math.acos(Math.min(1, d.w))
    const w = s < 1e-9 ? new THREE.Vector3() : new THREE.Vector3(d.x / s, d.y / s, d.z / s).multiplyScalar(a)
    w.applyQuaternion(new THREE.Quaternion().fromArray(L.turn).invert())
    cur.set([t.x, t.y, t.z, w.x, w.y, w.z], b * 6)
  })
  return readFaceBoneMotion(fit.motions, cur, fit.U)
}

// ---- Undoable versions (what the dialog uses) ----------------------------------------------------------------------
export function buildFaceRigUndoable(model, spec, onChange = () => {}) {
  const before = getFaceRigSpec(model)
  const result = buildFaceRig(model, spec)
  const after = getFaceRigSpec(model)
  pushSceneHistory(
    () => {
      if (before) buildFaceRig(model, before)
      else removeFaceRig(model)
      onChange()
    },
    () => {
      buildFaceRig(model, after)
      onChange()
    },
  )
  onChange()
  return result
}

export function removeFaceRigUndoable(model, onChange = () => {}) {
  const before = getFaceRigSpec(model)
  if (!before) return false
  removeFaceRig(model)
  pushSceneHistory(
    () => {
      buildFaceRig(model, before)
      onChange()
    },
    () => {
      removeFaceRig(model)
      onChange()
    },
  )
  onChange()
  return true
}

// ---- Saving with projects / scene layouts --------------------------------------------------------------------------
export function getFaceRigData(model) {
  return getFaceRigSpec(model)
}

// Rebuild a saved face rig. Returns null when it worked, or a reason it could not.
export function restoreFaceRig(model, data) {
  if (!data) return null
  try {
    const res = buildFaceRig(model, data)
    return res.added ? null : res.mode === 'bones' ? 'no face bones could be made' : 'no face shape keys could be made'
  } catch (err) {
    return err?.message || String(err)
  }
}
