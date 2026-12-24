import * as THREE from 'three'
import { makeBody } from './rigidBodies.js'
import { chunkGeometries, flatTriangles } from './fracture.js'
import { clampQuaternionForBone } from './limits.js'
import { bakeDangle } from './dangle.js'

// ---------------------------------------------------------------------------
// Pieces of a character that stay limp.
//
// A cut-up or blown-up character does not have to fall as stiff lumps. Here every piece keeps its own share of the
// skeleton: the flesh around each joint is one rigid body, bodies of the same piece hang together at the real joints
// (with the character's limb limits), and where the piece was cut off there is simply no joint any more.
//
// The result has the same shape as stiff pieces (debris.js): nodes chunk_0, chunk_1... with a track each. Only here the
// nodes are bones and the meshes are skinned to them. Dangle chains (hair, tails) are run over the finished fall and
// baked in as more of those nodes. Soft cloth is not baked: its areas are carried over to the new parts, and it moves
// while playing as it always does.
// ---------------------------------------------------------------------------

const MIN_REACH = 0.04 // x height: smaller bones (fingers, the face) ride along with the bone they hang from
const MIN_BODY = 0.05 // x height: flesh smaller than this joins the body next to it
const FREE_LIMIT = 1.2 // radians a joint without limb limits may turn from how it started

// Give every corner of the soup the bones that move it: soup.infl[v] = [[bone, weight], ...], and the soft cloth areas
// it lies in: soup.areas[v], bits into soup.zones. Both are kept up to date while the soup is being cut.
export function rigSoup(soup, model, { zonesOf = () => [] } = {}) {
  const indexOf = new Map(model.bones.map((b, i) => [b, i]))
  const near = (node) => { for (let n = node; n; n = n.parent) if (indexOf.has(n)) return indexOf.get(n); return 0 }
  soup.infl = []
  soup.areas = []
  soup.zones = []
  for (const { mesh, count, own } of soup.sources) {
    const g = mesh.geometry
    const skinned = own && mesh.isSkinnedMesh && g.getAttribute('skinIndex') && g.getAttribute('skinWeight')
    const bones = skinned ? mesh.skeleton.bones.map(near) : null
    const riding = [[near(mesh), 1]]
    const rig = skinned && g.getAttribute('rigIndex') && g.getAttribute('rigWeight') // see rigDeltaShader.js
    const base = soup.infl.length
    for (let v = 0; v < count; v++) {
      soup.areas.push(0)
      if (!skinned) { soup.infl.push(riding); continue }
      const list = []
      let added = 0
      if (rig) for (let k = 0; k < 4; k++) {
        const at = g.getAttribute('rigIndex').getComponent(v, k)
        const w = g.getAttribute('rigWeight').getComponent(v, k)
        if (at > 1.5 && w > 0) { list.push([bones[at - 2], w]); added += w }
      }
      for (let k = 0; k < 4; k++) {
        const w = g.getAttribute('skinWeight').getComponent(v, k) * (1 - added)
        if (w > 0) list.push([bones[g.getAttribute('skinIndex').getComponent(v, k)] ?? 0, w])
      }
      soup.infl.push(strongest(list))
    }
    if (!own) continue
    for (const zone of zonesOf(mesh)) {
      if (soup.zones.length >= 30) break
      const bit = 1 << soup.zones.length
      soup.zones.push({ zone, mesh })
      if (zone.area?.kind !== 'tris') { for (let v = 0; v < count; v++) soup.areas[base + v] |= bit; continue }
      for (const [first, last] of zone.area.tris || []) {
        for (let i = first * 3; i < (last + 1) * 3; i++) { const v = g.index ? g.index.getX(i) : i; if (v < count) soup.areas[base + v] |= bit }
      }
    }
  }
  soup.onCorner = (a, b, onPlane, t = 0) => {
    soup.areas.push(soup.areas[a] & soup.areas[b])
    soup.infl.push(a === b ? soup.infl[a] : strongest([...soup.infl[a].map(([i, w]) => [i, w * (1 - t)]), ...soup.infl[b].map(([i, w]) => [i, w * t])]))
  }
}

function strongest(list) {
  const sum = new Map()
  for (const [i, w] of list) sum.set(i, (sum.get(i) || 0) + w)
  const out = [...sum].sort((a, b) => b[1] - a[1]).slice(0, 4)
  const total = out.reduce((s, [, w]) => s + w, 0)
  return total > 0 ? out.map(([i, w]) => [i, w / total]) : [[list[0]?.[0] ?? 0, 1]]
}

// How the skeleton is used: owner[bone] = the bone whose body it moves with; dangle = bones that swing on their own.
function readSkeleton(model, chains) {
  const bones = model.bones
  const indexOf = new Map(bones.map((b, i) => [b, i]))
  const at = bones.map((b) => b.getWorldPosition(new THREE.Vector3()))
  const turn = bones.map((b) => b.getWorldQuaternion(new THREE.Quaternion()))
  const parent = bones.map((b) => { for (let n = b.parent; n; n = n.parent) if (indexOf.has(n)) return indexOf.get(n); return -1 })
  const box = new THREE.Box3().setFromPoints(at)
  const height = Math.max(box.max.y - box.min.y, box.max.x - box.min.x, 1e-6)
  const names = new Set(chains.flatMap((c) => c.boneNames || []))
  const dangle = new Set(bones.map((b, i) => (names.has(b.name) ? i : -1)).filter((i) => i >= 0))
  const underDangle = (i) => { for (let k = i; k >= 0; k = parent[k]) if (dangle.has(k)) return true; return false }
  const reach = bones.map((_, i) => (parent[i] >= 0 ? at[i].distanceTo(at[parent[i]]) : 0))
  bones.forEach((_, i) => { if (parent[i] >= 0) reach[parent[i]] = Math.max(reach[parent[i]], at[i].distanceTo(at[parent[i]])) })
  const info = model.info?.bones?.length === bones.length ? model.info.bones : null
  const split = info && info.some((x) => x.deform) && info.some((x) => !x.deform)
  const core = bones.map((_, i) => !underDangle(i) && (!split || info[i].deform) && reach[i] >= height * MIN_REACH)
  const owner = bones.map((_, i) => {
    let k = i
    let top = i
    while (k >= 0 && !core[k]) { top = k; k = parent[k] }
    return k >= 0 ? k : top
  })
  return { bones, at, turn, parent, dangle, owner, height }
}

// Turn pieces (triangle lists of a rigged soup) into jointed bodies.
//   -> { bodies, joints, groups: [{ bodies: [index], ... }] } for simulateRigidBodies, and for finishLimp()
export function limpBodies(soup, pieces, model, chains, { random }) {
  const sk = readSkeleton(model, chains)
  const bodies = []
  const joints = []
  const groups = pieces.map((tris) => {
    // Every triangle goes to the bone that moves it most.
    const parts = new Map()
    for (let i = 0; i < tris.length; i += 4) {
      const pull = new Map()
      for (let k = 0; k < 3; k++) for (const [b, w] of soup.infl[tris[i + k]]) pull.set(sk.owner[b], (pull.get(sk.owner[b]) || 0) + w)
      let best = -1
      let most = 0
      for (const [o, w] of pull) if (w > most) { most = w; best = o }
      if (!parts.has(best)) parts.set(best, [])
      parts.get(best).push(tris[i], tris[i + 1], tris[i + 2], tris[i + 3])
    }
    const above = (o) => { for (let k = sk.parent[o]; k >= 0; k = sk.parent[k]) if (parts.has(k)) return k; return -1 }
    // Crumbs of flesh are no use as a body of their own.
    const into = new Map()
    for (;;) {
      if (parts.size < 2) break
      const small = [...parts].map(([o, list]) => ({ o, list, size: spread(soup, list) })).sort((a, b) => a.size - b.size)[0]
      if (small.size >= sk.height * MIN_BODY) break
      const middle = centre(soup, small.list)
      const below = [...parts.keys()].filter((k) => k !== small.o && above(k) === small.o)
      const up = above(small.o)
      const home = up >= 0 ? up : below[0] ?? [...parts.keys()].filter((k) => k !== small.o)
        .sort((a, b) => centre(soup, parts.get(a)).distanceTo(middle) - centre(soup, parts.get(b)).distanceTo(middle))[0]
      for (const t of small.list) parts.get(home).push(t)
      parts.delete(small.o)
      into.set(small.o, home)
    }
    const home = (o) => { while (into.has(o)) o = into.get(o); return o }

    const own = new Map() // bone -> body index
    for (const [o, list] of parts) {
      // Its box lies along the limb.
      const flesh = centre(soup, list)
      const along = flesh.clone().sub(sk.at[o])
      if (along.length() < sk.height * 0.01) along.set(0, 1, 0)
      const q = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), along.normalize())
      const body = makeBody(flatTriangles(soup, list), { points: 16, random, quaternion: q.toArray(), solid: 0.8 })
      body.tags = new Set()
      if (soup.tag) for (let i = 0; i < list.length; i++) if (i % 4 < 3 && soup.tag[list[i]]) for (const t of soup.tag[list[i]].split(',')) if (t) body.tags.add(t)
      own.set(o, bodies.push(body) - 1)
    }
    // Hang them together: each from the nearest bone above it that is in this piece. Whatever has none (two sleeves
    // caught in one chunk) is fixed to the biggest.
    const biggest = [...own.keys()].sort((a, b) => bodies[own.get(b)].mass - bodies[own.get(a)].mass)[0]
    let top = biggest
    while (above(top) >= 0) top = above(top)
    const links = new Map()
    for (const o of own.keys()) {
      if (o === top) continue
      const up = above(o)
      const a = own.get(up >= 0 ? up : top)
      const b = own.get(o)
      const pivot = up >= 0 ? sk.at[o].clone() : new THREE.Vector3(...bodies[a].center).lerp(new THREE.Vector3(...bodies[b].center), 0.5)
      links.set(o, { a, pivot })
      joints.push({ a, b, at: pivot.toArray(), limit: up >= 0 ? limbLimit(sk, up, o, bodies[a], bodies[b]) : coneLimit(bodies[a], bodies[b], 0.15) })
    }
    const order = []
    const visit = (o) => { order.push(o); for (const [c, l] of links) if (l.a === own.get(o)) visit(c) }
    visit(top)
    return { tris, own, links, order, top, home }
  })
  return { sk, bodies, joints, groups }
}

function centre(soup, tris) {
  const c = new THREE.Vector3()
  let n = 0
  for (let i = 0; i < tris.length; i++) {
    if (i % 4 === 3) continue
    c.x += soup.pos[tris[i] * 3]; c.y += soup.pos[tris[i] * 3 + 1]; c.z += soup.pos[tris[i] * 3 + 2]
    n++
  }
  return c.divideScalar(n || 1)
}
function spread(soup, tris) {
  const box = new THREE.Box3()
  const p = new THREE.Vector3()
  for (let i = 0; i < tris.length; i++) if (i % 4 < 3) box.expandByPoint(p.fromArray(soup.pos, tris[i] * 3))
  const s = box.getSize(p)
  return Math.max(s.x, s.y, s.z)
}

const _qa = new THREE.Quaternion()
const _qb = new THREE.Quaternion()
const _err = new THREE.Quaternion()
// The turn (axis x angle) that takes `is` to `should`, or null.
function correction(should, is) {
  _err.copy(is).invert().premultiply(should)
  if (_err.w < 0) _err.set(-_err.x, -_err.y, -_err.z, -_err.w)
  const s = Math.hypot(_err.x, _err.y, _err.z)
  if (s < 1e-5) return null
  const angle = 2 * Math.atan2(s, _err.w)
  return [(_err.x / s) * angle, (_err.y / s) * angle, (_err.z / s) * angle]
}

function coneLimit(a, b, most) {
  const start = new THREE.Quaternion(...a.quaternion).invert().multiply(new THREE.Quaternion(...b.quaternion))
  const rest = new THREE.Quaternion()
  return (qa, qb) => {
    rest.fromArray(qa).multiply(start)
    _qb.fromArray(qb)
    const angle = rest.angleTo(_qb)
    if (angle <= most) return null
    return correction(rest.slerp(_qb, most / angle), _qb)
  }
}

// The same limits as posing and the plain ragdoll, where the bone has them.
function limbLimit(sk, up, o, a, b) {
  const bone = sk.bones[o]
  const local = bone.quaternion.clone()
  // Only bones that have limits: one bent far out of reach is always changed.
  const known = [[1, 0, 0], [0, 1, 0], [0, 0, 1]].some((axis) => clampQuaternionForBone(bone, local.clone().multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(...axis), Math.PI * 0.98))))
  if (!known) return coneLimit(a, b, FREE_LIMIT)
  const toA = new THREE.Quaternion(...a.quaternion).invert().multiply(bone.parent.getWorldQuaternion(new THREE.Quaternion()))
  const toB = new THREE.Quaternion(...b.quaternion).invert().multiply(sk.turn[o])
  const held = new THREE.Quaternion()
  const now = new THREE.Quaternion()
  return (qa, qb) => {
    _qa.fromArray(qa).multiply(toA) // where the joint's parent has turned to
    now.fromArray(qb).multiply(toB)
    held.copy(_qa).invert().multiply(now)
    if (!clampQuaternionForBone(bone, held)) return null
    return correction(_qa.multiply(held), now)
  }
}

// Build the model of the limp pieces, standing at `foot`, and the track of every node.
//   run   what simulateRigidBodies returned
// -> { group, tracks, fps, frames, zones: Map(mesh name -> soft cloth zones) }
export function finishLimp(soup, limp, run, foot, { chains, materialFor, name }) {
  const { sk, bodies, groups } = limp
  const group = new THREE.Group()
  group.name = name
  const tracks = []
  const nodes = []
  const zones = new Map()
  const swinging = [] // the dangle chains, once per piece they are in
  const addNode = (parent, x, y, z) => {
    const node = new THREE.Bone()
    node.name = `chunk_${nodes.length}`
    node.position.set(x, y, z)
    parent.add(node)
    nodes.push(node)
    return node
  }
  groups.forEach((g, piece) => {
    const nodeOf = new Map()
    for (const o of g.order) {
      const at = sk.at[o]
      const node = addNode(group, at.x - foot.x, at.y - foot.y, at.z - foot.z)
      nodeOf.set(o, node)
      tracks[nodes.length - 1] = null
    }
    bakeBodies(g, sk, bodies, run, foot, nodes, nodeOf, tracks)
    // Hair and the like: its own bones, hanging from the piece.
    const used = new Set()
    for (let i = 0; i < g.tris.length; i++) if (i % 4 < 3) for (const [b] of soup.infl[g.tris[i]]) if (sk.dangle.has(b)) used.add(b)
    const depth = (b) => { let d = 0; for (let k = b; k >= 0; k = sk.parent[k]) d++; return d }
    const ownerNode = (b) => nodeOf.get(g.home(sk.owner[b])) || nodeOf.get(nearestOwner(g, sk, b))
    for (const b of [...used].sort((x, y) => depth(x) - depth(y))) {
      let up = sk.parent[b]
      while (up >= 0 && !nodeOf.has(up) && sk.dangle.has(up)) up = sk.parent[up]
      const hang = up >= 0 && used.has(up) && nodeOf.has(up) ? nodeOf.get(up) : ownerNode(b)
      const from = new THREE.Vector3()
      for (let n = hang; n !== group; n = n.parent) from.add(n.position)
      nodeOf.set(b, addNode(hang, sk.at[b].x - foot.x - from.x, sk.at[b].y - foot.y - from.y, sk.at[b].z - foot.z - from.z))
    }
    for (const chain of chains) {
      const names = (chain.boneNames || []).map((n) => nodeOf.get(sk.bones[[...used].find((b) => sk.bones[b].name === n)] ? [...used].find((b) => sk.bones[b].name === n) : -1)?.name).filter(Boolean)
      if (names.length) swinging.push({ ...chain, id: `${chain.id}#${piece}`, boneNames: names })
    }

    // The flesh, skinned to those nodes.
    const list = [...new Set(nodeOf.values())]
    const slot = new Map(list.map((n, i) => [n, i]))
    group.updateMatrixWorld(true)
    const skeleton = new THREE.Skeleton(list)
    chunkGeometries(soup, g.tris, foot.toArray()).forEach(({ geometry, material, source, corners }, k) => {
      const index = new Uint16Array(corners.length * 4)
      const weight = new Float32Array(corners.length * 4)
      corners.forEach((v, i) => {
        const pull = new Map()
        for (const [b, w] of soup.infl[v]) { const s = slot.get(nodeOf.get(b) || ownerNode(b)) ?? 0; pull.set(s, (pull.get(s) || 0) + w) }
        let j = 0
        for (const [s, w] of pull) { index[i * 4 + j] = s; weight[i * 4 + j] = w; j++ }
      })
      geometry.setAttribute('skinIndex', new THREE.BufferAttribute(index, 4))
      geometry.setAttribute('skinWeight', new THREE.BufferAttribute(weight, 4))
      const mesh = new THREE.SkinnedMesh(geometry, materialFor(material))
      mesh.name = `Piece_${piece + 1}_${k + 1}`
      group.add(mesh)
      mesh.updateMatrixWorld(true)
      mesh.bind(skeleton, new THREE.Matrix4())
      const kept = zonesFor(soup, source, geometry, corners)
      if (kept.length) zones.set(mesh.name, kept)
    })
  })
  let frames = Math.max(...tracks.filter(Boolean).map((t) => t.p.length / 3))
  if (swinging.length) frames = bakeChains(group, nodes, tracks, swinging, frames, run.fps)
  nodes.forEach((node, i) => { if (!tracks[i]) tracks[i] = { p: node.position.toArray(), q: node.quaternion.toArray() } })
  return { group, tracks, fps: run.fps, frames, zones }
}

function nearestOwner(g, sk, b) {
  for (let k = b; k >= 0; k = sk.parent[k]) if (g.own.has(k)) return k
  return g.top
}

// Bodies drift a hair at their joints; the bones are put exactly on them, from the top down.
function bakeBodies(g, sk, bodies, run, foot, nodes, nodeOf, tracks) {
  const count = Math.max(...g.order.map((o) => run.tracks[g.own.get(o)].p.length / 3))
  const spot = new Map()
  const back = new Map(g.order.map((o) => [o, new THREE.Quaternion(...bodies[g.own.get(o)].quaternion).invert()]))
  const byBody = new Map(g.order.map((o) => [g.own.get(o), o]))
  const out = new Map(g.order.map((o) => [o, { p: [], q: [] }]))
  const v = new THREE.Vector3()
  for (let f = 0; f < count; f++) {
    for (const o of g.order) {
      const { p, q } = run.tracks[g.own.get(o)]
      const k = Math.min(f, p.length / 3 - 1)
      const turn = new THREE.Quaternion().fromArray(q, k * 4).multiply(back.get(o))
      const link = g.links.get(o)
      const at = new THREE.Vector3()
      if (!link) at.fromArray(p, k * 3).add(v.copy(sk.at[o]).sub(_c.fromArray(bodies[g.own.get(o)].center)).applyQuaternion(turn))
      else {
        const up = byBody.get(link.a)
        const s = spot.get(up)
        at.copy(s.at).add(v.copy(link.pivot).sub(sk.at[up]).applyQuaternion(s.turn)).add(_c.copy(sk.at[o]).sub(link.pivot).applyQuaternion(turn))
      }
      spot.set(o, { at, turn })
      out.get(o).p.push(at.x - foot.x, at.y - foot.y, at.z - foot.z)
      out.get(o).q.push(turn.x, turn.y, turn.z, turn.w)
    }
  }
  for (const o of g.order) tracks[nodes.indexOf(nodeOf.get(o))] = out.get(o)
}
const _c = new THREE.Vector3()

// Run the chains over the baked fall, and a little longer so they come to rest.
function bakeChains(group, nodes, tracks, chains, frames, fps) {
  const meshes = group.children.filter((c) => c.isSkinnedMesh)
  const total = frames + Math.round(fps * 1.5)
  const moving = nodes.filter((_, i) => !tracks[i])
  const record = new Map(moving.map((n) => [n, { p: [], q: [] }]))
  const pose = (f) => {
    nodes.forEach((node, i) => {
      const t = tracks[i]
      if (!t) return
      const k = Math.min(f, t.p.length / 3 - 1)
      node.position.fromArray(t.p, k * 3)
      node.quaternion.fromArray(t.q, k * 4)
    })
    group.updateMatrixWorld(true)
  }
  const start = moving.map((n) => n.quaternion.clone())
  pose(0)
  const save = () => { for (const [n, t] of record) { t.p.push(...n.position.toArray()); t.q.push(...n.quaternion.toArray()) } }
  save()
  bakeDangle({ root: group, bones: nodes, meshes }, chains, (step) => {
    for (let f = 1; f < total; f++) { pose(f); step(1 / fps); save() }
  })
  nodes.forEach((node, i) => { if (record.has(node)) tracks[i] = record.get(node) })
  // The file holds the first moment.
  nodes.forEach((node, i) => { node.position.fromArray(tracks[i].p, 0); node.quaternion.fromArray(tracks[i].q, 0) })
  moving.forEach((n, i) => n.quaternion.copy(start[i]))
  group.updateMatrixWorld(true)
  return total
}

// The soft cloth areas of the original part, as faces of this new one.
function zonesFor(soup, source, geometry, corners) {
  const out = []
  soup.zones.forEach(({ zone, mesh }, z) => {
    if (mesh !== source) return
    const bit = 1 << z
    const index = geometry.index
    const ranges = []
    let count = 0
    for (let t = 0; t < index.count / 3; t++) {
      if (![0, 1, 2].every((k) => soup.areas[corners[index.getX(t * 3 + k)]] & bit)) continue
      count++
      const last = ranges[ranges.length - 1]
      if (last && last[1] === t - 1) last[1] = t
      else ranges.push([t, t])
    }
    if (!count) return
    const area = zone.area?.kind === 'tris' ? { kind: 'tris', tris: ranges, vertexCount: corners.length } : { kind: 'all' }
    out.push({ ...zone, id: `${zone.id}_${out.length}`, area })
  })
  return out
}
