import { describe, it, expect } from 'vitest'
import * as THREE from 'three'
import { collectSoup } from '../three/fracture.js'
import { sliceSoup } from '../three/slicing.js'
import { finishLimp, limpBodies, rigSoup } from '../three/limpBodies.js'
import { makeBody, seededRandom, simulateRigidBodies } from '../three/rigidBodies.js'

// A pole 4 high, standing on the ground, with a joint at every metre and one swinging tail bone at the top.
function pole() {
  const g = new THREE.BoxGeometry(0.4, 4, 0.4, 1, 16, 1).translate(0, 2, 0)
  const index = []
  const weight = []
  for (let i = 0; i < g.attributes.position.count; i++) {
    const y = g.attributes.position.getY(i)
    index.push(y > 3.7 ? 4 : Math.min(3, Math.floor(y - 1e-6 < 0 ? 0 : y - 1e-6)), 0, 0, 0)
    weight.push(1, 0, 0, 0)
  }
  g.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(index, 4))
  g.setAttribute('skinWeight', new THREE.Float32BufferAttribute(weight, 4))
  const bones = [0, 1, 1, 1, 0.7].map((y, i) => { const b = new THREE.Bone(); b.name = i === 4 ? 'tail' : `b${i}`; b.position.y = y; return b })
  bones.forEach((b, i) => i && bones[i - 1].add(b))
  const mesh = new THREE.SkinnedMesh(g, new THREE.MeshStandardMaterial())
  const root = new THREE.Group()
  root.add(bones[0], mesh)
  root.updateMatrixWorld(true)
  mesh.bind(new THREE.Skeleton(bones))
  return { root, bones, meshes: [mesh] }
}

function cutPole({ chains = [], zone = null } = {}) {
  const model = pole()
  const soup = collectSoup(model.meshes, null, { apart: true })
  rigSoup(soup, model, { zonesOf: () => (zone ? [zone] : []) })
  const { pieces } = sliceSoup(soup, [{ n: [0, 1, 0], at: 1.5, sides: null }])
  const limp = limpBodies(soup, pieces.map((p) => p.tris), model, chains, { random: seededRandom(1) })
  for (const b of limp.bodies) b.velocity = [b.center[1] * 0.4, 0, 0]
  const run = simulateRigidBodies(limp.bodies, { groundY: 0, maxDuration: 5, joints: limp.joints })
  const built = finishLimp(soup, limp, run, new THREE.Vector3(), { chains, materialFor: (m) => m, name: 'x' })
  return { soup, pieces, limp, run, built }
}

describe('limp pieces', () => {
  it('joints hold while the bodies fall, and nothing sinks into the ground', () => {
    const cube = (y) => new THREE.BoxGeometry(0.2, 0.9, 0.2).translate(0, y, 0).toNonIndexed().attributes.position.array
    const bodies = [makeBody(cube(2.5)), makeBody(cube(3.5), { velocity: [2, 0, 0] })]
    const { tracks } = simulateRigidBodies(bodies, { groundY: 0, maxDuration: 5, joints: [{ a: 0, b: 1, at: [0, 3, 0] }] })
    const end = (i, f, y) => new THREE.Vector3(0, y, 0).applyQuaternion(new THREE.Quaternion().fromArray(tracks[i].q, f * 4)).add(new THREE.Vector3().fromArray(tracks[i].p, f * 3))
    let worst = 0
    for (let f = 0; f < tracks[0].p.length / 3; f++) worst = Math.max(worst, end(0, f, 3 - bodies[0].center[1]).distanceTo(end(1, f, 3 - bodies[1].center[1])))
    expect(worst).toBeLessThan(0.08)
    expect(Math.min(tracks[0].p.at(-2), tracks[1].p.at(-2))).toBeGreaterThan(0.03)
  })

  it('a cut severs the skeleton there and leaves the other joints', () => {
    const { limp, pieces } = cutPole()
    expect(pieces).toHaveLength(2)
    const pieceOf = (b) => limp.groups.findIndex((g) => [...g.own.values()].includes(b))
    expect(limp.joints.length).toBe(limp.bodies.length - 2)
    expect(limp.joints.every(({ a, b }) => pieceOf(a) === pieceOf(b))).toBe(true)
  })

  it('pieces bend as they land, starting exactly where they were', () => {
    const { built, soup, pieces } = cutPole()
    const nodes = []
    built.group.traverse((n) => { if (/^chunk_\d+$/.test(n.name)) nodes[+n.name.slice(6)] = n })
    expect(built.tracks).toHaveLength(nodes.length)
    expect(built.tracks.every((t) => t.p.length / 3 === t.q.length / 4 && [...t.p, ...t.q].every(Number.isFinite))).toBe(true)
    const pose = (last) => {
      nodes.forEach((n, i) => { const t = built.tracks[i]; const f = last ? t.p.length / 3 - 1 : 0; n.position.fromArray(t.p, f * 3); n.quaternion.fromArray(t.q, f * 4) })
      built.group.updateMatrixWorld(true)
      const box = new THREE.Box3()
      const v = new THREE.Vector3()
      for (const m of built.group.children.filter((c) => c.isSkinnedMesh)) for (let i = 0; i < m.geometry.attributes.position.count; i++) box.expandByPoint(m.getVertexPosition(i, v).applyMatrix4(m.matrixWorld))
      return box
    }
    const first = pose(false)
    expect(first.min.y).toBeCloseTo(0, 2)
    expect(first.max.y).toBeCloseTo(4, 2)
    const last = pose(true)
    expect(last.max.y).toBeLessThan(2)
    expect(last.min.y).toBeGreaterThan(-0.15)
    // Bones of one piece no longer all point the same way.
    const turns = built.tracks.map((t) => new THREE.Quaternion().fromArray(t.q, t.q.length - 4))
    expect(Math.max(...turns.flatMap((a) => turns.map((b) => a.angleTo(b))))).toBeGreaterThan(0.1)
    expect(pieces.flatMap((p) => p.tris).every((x, i) => i % 4 === 3 || soup.infl[x])).toBe(true)
  })

  it('dangle bones get a motion of their own, and soft cloth areas come along', () => {
    const chains = [{ id: 'c', boneNames: ['tail'], stiffness: 0.05, gravity: 1, damping: 0.4 }]
    const { built, limp } = cutPole({ chains, zone: { id: 'z', mode: 'soft', area: { kind: 'all' } } })
    const tail = built.tracks.length - 1
    expect(built.tracks.length).toBe(limp.bodies.length + 1)
    const { q } = built.tracks[tail]
    const from = new THREE.Quaternion().fromArray(q, 0)
    let most = 0
    for (let f = 0; f < q.length; f += 4) most = Math.max(most, from.angleTo(new THREE.Quaternion().fromArray(q, f)))
    expect(most).toBeGreaterThan(0.05)
    expect(built.zones.size).toBe(2)
  })
})
