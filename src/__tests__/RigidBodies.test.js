import { describe, it, expect } from 'vitest'
import * as THREE from 'three'
import { makeBody, simulateRigidBodies, seededRandom, thinKeys } from '../three/rigidBodies.js'
import { collectSoup, flatTriangles, fractureSoup, chunkGeometries } from '../three/fracture.js'

function box(w, h, d, at = [0, 0, 0], turn = 0) {
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), new THREE.MeshStandardMaterial())
  mesh.position.set(...at)
  mesh.rotation.z = turn
  mesh.updateMatrixWorld(true)
  return mesh
}
const tris = (mesh) => flatTriangles(collectSoup([mesh]))
const last = (track) => ({ p: track.p.slice(-3), q: track.q.slice(-4) })
const up = (q) => new THREE.Vector3(0, 1, 0).applyQuaternion(new THREE.Quaternion(...q))
const volume = (soup, list) => {
  let v = 0
  const p = soup.pos
  for (let i = 0; i < list.length; i += 4) {
    const [a, b, c] = [0, 1, 2].map((k) => new THREE.Vector3(p[list[i + k] * 3], p[list[i + k] * 3 + 1], p[list[i + k] * 3 + 2]))
    v += a.dot(b.cross(c)) / 6
  }
  return v
}

describe('rigid bodies', () => {
  it('drops a box flat onto the ground, where it stops', () => {
    const run = simulateRigidBodies([makeBody(tris(box(1, 1, 1, [0, 2, 0])))])
    const end = last(run.tracks[0])
    expect(end.p[1]).toBeCloseTo(0.5, 1)
    expect(up(end.q).y).toBeGreaterThan(0.995)
    expect(run.duration).toBeLessThan(3)
  })

  it('leaves a standing box alone, and topples it when it is pushed', () => {
    const shape = tris(box(0.5, 2, 0.5, [0, 1, 0]))
    const still = last(simulateRigidBodies([makeBody(shape)]).tracks[0])
    expect(up(still.q).y).toBeGreaterThan(0.999)
    const pushed = last(simulateRigidBodies([makeBody(shape, { velocity: [1.6, 0, 0], spin: [0, 0, -1.6] })]).tracks[0])
    expect(Math.abs(up(pushed.q).y)).toBeLessThan(0.1)
    expect(pushed.p[1]).toBeCloseTo(0.25, 1)
  })

  it('lands on scenery, even a paper-thin floor hit very fast, and stays inside walls', () => {
    const floor = new THREE.Mesh(new THREE.PlaneGeometry(6, 6), new THREE.MeshBasicMaterial())
    floor.rotation.x = -Math.PI / 2
    floor.position.y = 1
    const wall = box(0.1, 4, 6, [2, 2, 0])
    floor.updateMatrixWorld(true)
    const world = flatTriangles(collectSoup([floor, wall]))
    const end = last(simulateRigidBodies([makeBody(tris(box(0.4, 0.4, 0.4, [0, 4, 0])), { velocity: [12, -40, 0] })], { world }).tracks[0])
    expect(end.p[1]).toBeCloseTo(1.2, 1)
    expect(end.p[0]).toBeLessThan(1.95)
  })

  it('lets bodies land on each other', () => {
    const run = simulateRigidBodies([makeBody(tris(box(1, 1, 1, [0, 0.5, 0]))), makeBody(tris(box(0.6, 0.6, 0.6, [0, 2, 0])))])
    expect(last(run.tracks[1]).p[1]).toBeCloseTo(1.3, 1)
    expect(last(run.tracks[0]).p[1]).toBeCloseTo(0.5, 1)
  })

  it('gives the same fall every time', () => {
    const go = () => simulateRigidBodies([makeBody(tris(box(1, 0.4, 0.7, [0, 2, 0], 0.7)), { spin: [1, 2, 3] })]).tracks
    expect(go()).toEqual(go())
  })

  it('thins keys without losing the movement', () => {
    const keys = Array.from({ length: 31 }, (_, i) => ({ time: i / 30, position: [i < 15 ? i : 15, 0, 0], quaternion: [0, 0, 0, 1] }))
    const thin = thinKeys(keys)
    expect(thin.length).toBeLessThan(8)
    expect(thin.some((k) => k.position[0] === 15 && k.time < 0.52)).toBe(true)
    expect(thin.at(-1)).toBe(keys.at(-1))
  })
})

describe('breaking into chunks', () => {
  it('makes solid pieces that add up to the whole', () => {
    for (const [mesh, whole] of [
      [box(1, 2, 1), 2],
      [new THREE.Mesh(new THREE.SphereGeometry(1, 24, 16), new THREE.MeshStandardMaterial()), null],
      [new THREE.Mesh(new THREE.TorusGeometry(1, 0.3, 12, 32), new THREE.MeshStandardMaterial()), null],
    ]) {
      const soup = collectSoup([mesh])
      const before = whole ?? volume(soup, soup.tris)
      const chunks = fractureSoup(soup, 12, seededRandom(4))
      expect(chunks.length).toBeGreaterThanOrEqual(12)
      const sum = chunks.reduce((s, c) => s + volume(soup, c), 0)
      expect(sum).toBeCloseTo(before, 3)
      for (const c of chunks) expect(volume(soup, c)).toBeGreaterThan(0)
    }
  })

  it('keeps each part\'s own material, and copes with an open sheet', () => {
    const a = box(1, 1, 1)
    const sheet = new THREE.Mesh(new THREE.PlaneGeometry(2, 2, 4, 4), new THREE.MeshBasicMaterial())
    sheet.position.z = 2
    const soup = collectSoup([a, sheet])
    const chunks = fractureSoup(soup, 8, seededRandom(2))
    const used = new Set(chunks.flatMap((c) => chunkGeometries(soup, c, [0, 0, 0]).map((g) => g.material)))
    expect(used).toEqual(new Set([a.material, sheet.material]))
  })
})
