import * as THREE from 'three'
import { cloneForExport } from './exportPose.js'

// ---------------------------------------------------------------------------
// The copy of a character / prop written to .fbx (and into a Unity package).
//
// It differs from the plain glTF export (exportPose.js) in two ways, both for game engines:
//
//   * The rig is CLEAN. Many downloaded rigs carry a scale of 100 or 0.01 somewhere above the bones, or bind data
//     that disagrees with the bones. Here every bone has scale 1 and the mesh is bound exactly at the pose the
//     file opens in, so nothing is left for Blender's or Unity's importer to reconcile.
//   * It can be ANIMATED. The frames recorded by sampleCharacterAnimation become keys on this clean rig. The
//     character's travel goes on its top bones (the hips), never on the object that holds them, because
//     that is where engines look for root motion.
//
// Everything is worked out relative to where the character stands ("home"), so the same rig can be placed in a
// scene or at the origin. An animated bone's own scale is not carried over.
// ---------------------------------------------------------------------------

const _p = new THREE.Vector3()
const _q = new THREE.Quaternion()
const _s = new THREE.Vector3()
const ONE = new THREE.Vector3(1, 1, 1)

const keepsScale = (node) => !!(node.isMesh && !node.isSkinnedMesh)

// A node's transform in the clean rig, from its real one: only meshes keep a scale. Skinned meshes are placed by
// their bones alone (the glTF rule), so their own transform is dropped.
function cleanMatrix(node, matrix, out) {
  if (node.isSkinnedMesh) return out.identity()
  if (keepsScale(node)) return out.copy(matrix)
  matrix.decompose(_p, _q, _s)
  return out.compose(_p, _q, ONE)
}

function walkPair(a, b, fn) {
  fn(a, b)
  for (let i = 0; i < a.children.length; i++) walkPair(a.children[i], b.children[i], fn)
}

// root: the live object. rest: { quats, pos } to un-pose it, or null to keep the pose on screen.
// prepare(copy): swap in the materials to export while the copy still matches the original node for node.
// → { root, map: live node -> its copy, rest: copy -> clean matrix relative to the root's placement }
export function buildCleanRig(root, { rest = null, prepare = null } = {}) {
  const first = cloneForExport(root, rest ? { pose: 'rest', restQuats: rest.quats, restPositions: rest.pos } : { pose: 'current' })
  const toFirst = new Map()
  walkPair(root, first, (src, dup) => toFirst.set(src, dup))
  if (prepare) prepare(first)
  root.matrixWorld.decompose(_p, _q, _s)
  first.position.set(0, 0, 0)
  first.quaternion.identity()
  first.scale.copy(_s)
  first.updateMatrixWorld(true)

  const out = cloneForExport(first, { pose: 'baked' })
  const toOut = new Map()
  walkPair(first, out, (a, b) => toOut.set(a, b))

  const clean = new Map()
  out.updateMatrixWorld(true)
  out.traverse((n) => clean.set(n, cleanMatrix(n, n.matrixWorld, new THREE.Matrix4())))
  const local = new THREE.Matrix4()
  out.traverse((n) => {
    if (n === out) local.copy(clean.get(n))
    else local.copy(clean.get(n.parent)).invert().multiply(clean.get(n))
    local.decompose(n.position, n.quaternion, n.scale)
  })
  out.updateMatrixWorld(true)
  out.traverse((n) => {
    if (n.isSkinnedMesh) {
      n.skeleton.boneInverses = n.skeleton.bones.map((b) => (clean.get(b) || b.matrixWorld).clone().invert())
    }
  })
  const map = new Map()
  for (const [src, mid] of toFirst) {
    const dup = toOut.get(mid)
    if (dup) map.set(src, dup)
  }
  return { root: out, map, rest: clean }
}

// The nodes that move: the top bones and everything below them, plus loose parts that have no bones in them
// (eyes or a hat hanging beside the skeleton). What lies above them stays still.
function movingNodes(root) {
  const moving = new Set()
  const hasBone = (n) => n.isBone || n.children.some(hasBone)
  const hasMesh = (n) => keepsScale(n) || n.children.some(hasMesh)
  const visit = (n) => {
    if (n.isBone || (!hasBone(n) && hasMesh(n))) n.traverse((x) => { if (!x.isSkinnedMesh) moving.add(x) })
    else n.children.forEach(visit)
  }
  root.children.forEach(visit)
  return moving
}

// Collects recorded animations as keys on clean rigs; `offset` is the first frame of a recording in the file, so
// several clips can be laid end to end on one timeline.
export function createTrackBuilder(fps) {
  const channels = new Map() // node -> { frames: [], values: [] (10 per frame) }
  const morphs = new Map() // mesh -> { frames, values, size }
  let lastFrame = 0

  return {
    add(rig, sample, offset = 0) {
      const { nodes, matrices, frames } = sample
      const moving = movingNodes(rig.root)
      const used = []
      nodes.forEach((n, i) => {
        const dup = rig.map.get(n)
        if (dup && moving.has(dup)) used.push({ dup, i, now: new THREE.Matrix4() })
      })
      const now = new Map(used.map((u) => [u.dup, u.now]))
      const m = new THREE.Matrix4()
      const local = new THREE.Matrix4()
      for (let f = 0; f < frames; f++) {
        for (const u of used) cleanMatrix(u.dup, m.fromArray(matrices, (f * nodes.length + u.i) * 16), u.now)
        for (const u of used) {
          local.copy(now.get(u.dup.parent) || rig.rest.get(u.dup.parent)).invert().multiply(u.now).decompose(_p, _q, _s)
          let ch = channels.get(u.dup)
          if (!ch) channels.set(u.dup, (ch = { frames: [], values: [] }))
          const v = ch.values
          // Neighbouring keys on the same side of the sphere, or a viewer blends the long way round.
          const k = v.length - 10
          if (k >= 0 && v[k + 3] * _q.x + v[k + 4] * _q.y + v[k + 5] * _q.z + v[k + 6] * _q.w < 0) _q.set(-_q.x, -_q.y, -_q.z, -_q.w)
          ch.frames.push(offset + f)
          v.push(_p.x, _p.y, _p.z, _q.x, _q.y, _q.z, _q.w, _s.x, _s.y, _s.z)
        }
      }
      for (const [mesh, values] of sample.morphs) {
        const dup = rig.map.get(mesh)
        if (!dup) continue
        const size = values.length / frames
        let ch = morphs.get(dup)
        if (!ch) morphs.set(dup, (ch = { frames: [], values: [], size }))
        for (let f = 0; f < frames; f++) ch.frames.push(offset + f)
        for (const v of values) ch.values.push(v)
      }
      lastFrame = Math.max(lastFrame, offset + frames - 1)
    },

    // → { clip, frames, lostMorphs }. Channels that never leave the rig's rest are left out. `group` is what will be
    // written: a mesh merged away by "Combine meshes" is no longer in it, so its shape-key animation can't be kept.
    finish(group) {
      const present = new Set()
      group.traverse((n) => present.add(n))
      const tracks = []
      const part = (values, at, size) => {
        const out = new Float32Array((values.length / 10) * size)
        for (let i = 0, o = 0; i < values.length; i += 10) for (let c = 0; c < size; c++) out[o++] = values[i + at + c]
        return out
      }
      const differs = (values, rest) => values.some((v, i) => Math.abs(v - rest[i % rest.length]) > 1e-5)
      for (const [node, ch] of channels) {
        if (!present.has(node)) continue
        const times = Float32Array.from(ch.frames, (f) => f / fps)
        const pos = part(ch.values, 0, 3)
        const quat = part(ch.values, 3, 4)
        const scale = part(ch.values, 7, 3)
        if (differs(pos, node.position.toArray())) tracks.push(new THREE.VectorKeyframeTrack(`${node.uuid}.position`, times, pos))
        if (differs(quat, node.quaternion.toArray())) tracks.push(new THREE.QuaternionKeyframeTrack(`${node.uuid}.quaternion`, times, quat))
        if (keepsScale(node) && differs(scale, node.scale.toArray())) tracks.push(new THREE.VectorKeyframeTrack(`${node.uuid}.scale`, times, scale))
      }
      let lostMorphs = 0
      for (const [mesh, ch] of morphs) {
        if (!differs(ch.values, mesh.morphTargetInfluences)) continue
        if (!present.has(mesh)) {
          lostMorphs++
          continue
        }
        tracks.push(new THREE.NumberKeyframeTrack(`${mesh.uuid}.morphTargetInfluences`, Float32Array.from(ch.frames, (f) => f / fps), Float32Array.from(ch.values)))
      }
      return { clip: tracks.length ? new THREE.AnimationClip('Animation', lastFrame / fps, tracks) : null, frames: tracks.length ? lastFrame + 1 : 0, lostMorphs }
    },
  }
}

// Does the recording end in the pose it starts in (so it can repeat)? Judged on the bones' turn, relative to the
// character's top bone, so walking forwards doesn't count against it.
export function endsWhereItStarts(sample, maxDegrees = 8) {
  const { nodes, matrices, frames } = sample
  const bones = nodes.map((n, i) => [n, i]).filter(([n]) => n.isBone)
  if (!bones.length || frames < 3) return false
  const m = new THREE.Matrix4()
  const turn = (f, i) => {
    m.fromArray(matrices, (f * nodes.length + i) * 16).decompose(_p, _q, _s)
    return _q.clone()
  }
  const top0 = turn(0, bones[0][1]).invert()
  const top1 = turn(frames - 1, bones[0][1]).invert()
  return bones.every(([, i]) => {
    const start = top0.clone().multiply(turn(0, i))
    const end = top1.clone().multiply(turn(frames - 1, i))
    return THREE.MathUtils.radToDeg(start.angleTo(end)) <= maxDegrees
  })
}

// GLTFExporter plugin: name each mesh's data after its part (it writes none), which fbxExport.cjs relies on.
export const nameMeshData = () => ({
  writeMesh(mesh, meshDef) {
    if (mesh.name) meshDef.name = mesh.name
  },
})

// Unlit, toon and other viewport-only materials reach Blender as something its FBX writer can't read, and
// the texture is lost. Give the copy a standard material with the same colour and textures instead.
export function useStandardMaterials(root) {
  const cache = new Map()
  const convert = (src) => {
    if (!src || src.isMeshStandardMaterial) return src
    if (!cache.has(src)) {
      const m = new THREE.MeshStandardMaterial({ name: src.name, roughness: 1, metalness: 0 })
      if (src.color) m.color.copy(src.color)
      if (src.emissive) m.emissive.copy(src.emissive)
      for (const k of ['map', 'normalMap', 'emissiveMap', 'alphaMap', 'aoMap', 'opacity', 'transparent', 'alphaTest', 'side', 'vertexColors', 'visible']) {
        if (src[k] !== undefined) m[k] = src[k]
      }
      if (src.normalScale) m.normalScale.copy(src.normalScale)
      cache.set(src, m)
    }
    return cache.get(src)
  }
  root.traverse((o) => {
    if (o.isMesh) o.material = Array.isArray(o.material) ? o.material.map(convert) : convert(o.material)
  })
}
