import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import * as THREE from 'three'
import { GAME_PRESETS, getGarments, makeGameZone, planGameCloth } from '../three/gameCloth.js'
import { disposeSoftCloth, makeSoftZone, settleSoftCloth, stepSoftCloth, syncSoftCloth } from '../three/softcloth.js'
import { installRigDeltaShader } from '../three/rigDeltaShader.js'

// A small person: a skeleton 1.42 m from foot to head, a skin tube round the spine and legs, and clothes.
function person() {
  const at = {
    mixamorigHips: [null, 0, 1, 0], mixamorigSpine: ['mixamorigHips', 0, 1.1, 0], mixamorigSpine2: ['mixamorigSpine', 0, 1.25, 0],
    mixamorigNeck: ['mixamorigSpine2', 0, 1.42, 0], mixamorigHead: ['mixamorigNeck', 0, 1.5, 0],
  }
  for (const [side, x] of [['Left', 1], ['Right', -1]]) {
    at[`mixamorig${side}Arm`] = ['mixamorigSpine2', 0.18 * x, 1.38, 0]
    at[`mixamorig${side}ForeArm`] = [`mixamorig${side}Arm`, 0.42 * x, 1.38, 0]
    at[`mixamorig${side}Hand`] = [`mixamorig${side}ForeArm`, 0.66 * x, 1.38, 0]
    at[`mixamorig${side}UpLeg`] = ['mixamorigHips', 0.09 * x, 0.95, 0]
    at[`mixamorig${side}Leg`] = [`mixamorig${side}UpLeg`, 0.09 * x, 0.5, 0]
    at[`mixamorig${side}Foot`] = [`mixamorig${side}Leg`, 0.09 * x, 0.08, 0]
  }
  const root = new THREE.Group()
  const bones = {}
  for (const [name, [parent, x, y, z]] of Object.entries(at)) {
    const bone = new THREE.Bone()
    bone.name = name
    const p = parent ? at[parent].slice(1) : [0, 0, 0]
    bone.position.set(x - p[0], y - p[1], z - p[2])
    ;(parent ? bones[parent] : root).add(bone)
    bones[name] = bone
  }
  root.updateMatrixWorld(true)
  const list = Object.values(bones)
  const inverses = list.map((b) => b.matrixWorld.clone().invert())
  const meshes = []
  const tube = (name, bone, radius, top, bottom, x = 0) => {
    const geo = new THREE.CylinderGeometry(radius, radius, top - bottom, 16, 12, true).translate(x, (top + bottom) / 2, 0)
    const n = geo.getAttribute('position').count
    const index = new Uint16Array(n * 4)
    const weight = new Float32Array(n * 4)
    for (let i = 0; i < n; i++) { index[4 * i] = list.indexOf(bones[bone]); weight[4 * i] = 1 }
    geo.setAttribute('skinIndex', new THREE.BufferAttribute(index, 4))
    geo.setAttribute('skinWeight', new THREE.BufferAttribute(weight, 4))
    const mesh = new THREE.SkinnedMesh(geo, new THREE.MeshBasicMaterial())
    mesh.name = name
    root.add(mesh)
    mesh.bind(new THREE.Skeleton(list, inverses), new THREE.Matrix4())
    meshes.push(mesh)
    return mesh
  }
  tube('Body', 'mixamorigSpine', 0.11, 1.42, 0.98)
  tube('Body_Head', 'mixamorigHead', 0.09, 1.7, 1.5)
  return { root, bones, meshes, tube }
}

const run = (who, zones, frames, move = () => {}, dt = 1 / 60) => {
  syncSoftCloth([{ meshes: who.meshes, overrides: Object.fromEntries(Object.entries(zones).map(([uuid, z]) => [uuid, { softZones: [z].flat() }])) }])
  for (let f = 0; f < frames; f++) { move(f * dt); who.root.updateMatrixWorld(true); stepSoftCloth(dt) }
}
const drift = (g) => {
  let most = 0
  for (let i = 0; i < g.G; i++) most = Math.max(most, Math.hypot(g.p[3 * i] - g.T[3 * i], g.p[3 * i + 1] - g.T[3 * i + 1], g.p[3 * i + 2] - g.T[3 * i + 2]))
  return most
}
const shake = (who) => (t) => { who.root.position.x = Math.sin(t * 8) * 0.25 }

let who
beforeEach(() => { disposeSoftCloth(); who = person() })
afterEach(() => disposeSoftCloth())

describe('Game cloth presets by part name', () => {
  const plan = (...names) => {
    const meshes = names.map((name) => Object.assign(new THREE.Mesh(new THREE.BoxGeometry()), { name }))
    return Object.fromEntries(planGameCloth(meshes).map((p) => [p.mesh.name, p]))
  }
  it('finds clothes and hair, and leaves the body, face, shoes and headphones alone', () => {
    const got = plan('Body', 'HairStrands', 'Hoodie', 'HoodieCords', 'Pants', 'Shorts', 'Tshirt', 'Tshirt_Loose', 'Shoes', 'Eyelashes', 'Headphones', 'HairBand', 'ShoeTongue', 'Trunks')
    expect(Object.keys(got).sort()).toEqual(['HairStrands', 'Hoodie', 'HoodieCords', 'Pants', 'Shorts', 'Tshirt', 'Tshirt_Loose'])
    expect(got.Pants.preset).toBe('trousers')
    expect(got.Shorts.preset).toBe('shorts')
  })
  it('keeps the pieces of one garment together, and tells the shirt under a hoodie from the loose one', () => {
    const got = plan('Hoodie', 'HoodieCords', 'Tshirt', 'Tshirt_Loose')
    expect(got.HoodieCords.group).toBe(got.Hoodie.group)
    expect(got.Tshirt.preset).toBe('under')
    expect(got.Tshirt_Loose.preset).toBe('tshirt')
    expect(got.Tshirt.group).not.toBe(got.Tshirt_Loose.group)
    expect(plan('Tshirt').Tshirt.preset).toBe('tshirt')
  })
  it('goes by the group name of a part split by material', () => {
    const group = Object.assign(new THREE.Group(), { name: 'Jacket' })
    const mesh = Object.assign(new THREE.Mesh(new THREE.BoxGeometry()), { name: 'mesh_12' })
    group.add(mesh)
    expect(planGameCloth([mesh])[0].preset).toBe('jacket')
  })
})

describe('Game cloth motion', () => {
  it('keeps its modelled shape while the character stands still', () => {
    for (const preset of Object.keys(GAME_PRESETS)) {
      const cloth = who.tube(`c_${preset}`, 'mixamorigSpine', 0.15, 1.4, 0.7)
      run(who, { [cloth.uuid]: makeGameZone(preset, 'g', 'z') }, 60)
      expect(drift(getGarments()[0]), preset).toBeLessThan(1e-4)
    }
  })
  it('swings when the body moves, stays within its looseness, holds its top, and comes to rest', () => {
    const cloth = who.tube('Tshirt', 'mixamorigSpine', 0.15, 1.4, 0.8)
    const zone = { [cloth.uuid]: makeGameZone('tshirt', 'g', 'z') }
    run(who, zone, 40, shake(who))
    const g = getGarments()[0]
    expect(drift(g)).toBeGreaterThan(0.01)
    expect(g.held.some(Boolean)).toBe(true)
    for (let i = 0; i < g.G; i++) if (g.held[i]) expect(g.p[3 * i]).toBeCloseTo(g.T[3 * i], 6)
    run(who, zone, 240)
    expect(drift(g)).toBeLessThan(1e-3)
  })
  it('stays off the body', () => {
    const cloth = who.tube('Tshirt', 'mixamorigSpine', 0.13, 1.4, 0.9)
    run(who, { [cloth.uuid]: makeGameZone('tshirt', 'g', 'z') }, 0)
    const g = getGarments()[0]
    let nearest = Infinity
    for (let f = 0; f < 90; f++) {
      shake(who)(f / 60)
      who.root.updateMatrixWorld(true)
      stepSoftCloth(1 / 60)
      for (let i = 0; i < g.G; i++) if (g.p[3 * i + 1] > 0.98) nearest = Math.min(nearest, Math.hypot(g.p[3 * i] - who.root.position.x, g.p[3 * i + 2]))
    }
    expect(nearest).toBeGreaterThan(0.11) // the skin
  })
  it('moves about the same at 30 and at 120 frames a second', () => {
    const cloth = who.tube('Skirt', 'mixamorigHips', 0.18, 1.0, 0.5)
    const zone = { [cloth.uuid]: makeGameZone('skirt', 'g', 'z') }
    const peak = (dt) => {
      settleSoftCloth()
      let most = 0
      run(who, zone, 0)
      for (let t = 0; t < 1.5; t += dt) { shake(who)(t); who.root.updateMatrixWorld(true); stepSoftCloth(dt); most = Math.max(most, drift(getGarments()[0])) }
      return most
    }
    const slow = peak(1 / 30)
    const fast = peak(1 / 120)
    expect(Math.abs(slow - fast) / fast).toBeLessThan(0.35)
  })
  it('does not fling the cloth after a jump cut', () => {
    const cloth = who.tube('Tshirt', 'mixamorigSpine', 0.15, 1.4, 0.8)
    const zone = { [cloth.uuid]: makeGameZone('tshirt', 'g', 'z') }
    run(who, zone, 5)
    run(who, zone, 1, () => who.root.position.set(5, 0, 0))
    expect(drift(getGarments()[0])).toBeLessThan(1e-4)
  })
  it('works on a prop without a skeleton', () => {
    const flag = new THREE.Mesh(new THREE.PlaneGeometry(1, 1, 8, 8), new THREE.MeshBasicMaterial())
    const root = new THREE.Group().add(flag)
    const rest = flag.geometry.getAttribute('position').array.slice()
    const prop = { root, meshes: [flag] }
    run(prop, { [flag.uuid]: makeGameZone('cape', 'g', 'z') }, 30, (t) => { root.position.z = Math.sin(t * 8) * 0.3 })
    expect(flag.geometry.getAttribute('position').array.some((v, i) => Math.abs(v - rest[i]) > 0.01)).toBe(true)
    settleSoftCloth()
    expect(Array.from(flag.geometry.getAttribute('position').array)).toEqual(Array.from(rest))
  })
})

describe('Game cloth garments made of several parts', () => {
  it('moves touching parts together, so no seam opens', () => {
    const upper = who.tube('Hoodie_1', 'mixamorigSpine', 0.15, 1.4, 1.1)
    const lower = who.tube('Hoodie_2', 'mixamorigSpine', 0.15, 1.1, 0.8)
    run(who, { [upper.uuid]: makeGameZone('hoodie', 'h', 'a'), [lower.uuid]: makeGameZone('hoodie', 'h', 'b') }, 25, shake(who))
    expect(getGarments()).toHaveLength(1)
    const points = (mesh) => {
      const p = mesh.geometry.getAttribute('position')
      return Array.from({ length: p.count }, (_, i) => [mesh.userData.rest[3 * i + 1], new THREE.Vector3().fromBufferAttribute(p, i), new THREE.Vector3().fromArray(mesh.userData.rest, 3 * i)])
    }
    for (const mesh of [upper, lower]) mesh.userData.rest = getGarments()[0].parts.find((p) => p.entry.mesh === mesh).entry.rest
    let seam = 0
    for (const [y, a, ra] of points(upper)) {
      if (Math.abs(y - 1.1) > 1e-4) continue
      const b = points(lower).find(([, , rb]) => rb.distanceTo(ra) < 1e-4)
      expect(a.distanceTo(b[1])).toBeLessThan(1e-4)
      seam = Math.max(seam, a.distanceTo(ra))
    }
    expect(seam).toBeGreaterThan(0.002) // it did move
  })
  it('runs beside a Swing effect on the same part without adding up from frame to frame', () => {
    const cloth = who.tube('Hoodie', 'mixamorigSpine', 0.15, 1.4, 0.8)
    run(who, { [cloth.uuid]: [makeGameZone('hoodie', 'h', 'a'), makeSoftZone('swing', { kind: 'tris', tris: [[0, 20]], vertexCount: 63 }, 'zip')] }, 300, shake(who))
    const entry = getGarments()[0].parts[0].entry
    const now = cloth.geometry.getAttribute('position').array
    expect(Math.max(...now.map((v, i) => Math.abs(v - entry.rest[i])))).toBeLessThan(0.4)
  })
  it('forgets only the character that is taken away', () => {
    const cloth = who.tube('Tshirt', 'mixamorigSpine', 0.15, 1.4, 0.8)
    const other = person()
    const second = other.tube('Tshirt', 'mixamorigSpine', 0.15, 1.4, 0.8)
    const zones = (mesh) => ({ [mesh.uuid]: { softZones: [makeGameZone('tshirt', 'same', 'z')] } })
    syncSoftCloth([{ meshes: who.meshes, overrides: zones(cloth) }, { meshes: other.meshes, overrides: zones(second) }])
    expect(getGarments()).toHaveLength(2)
    syncSoftCloth([{ meshes: other.meshes, overrides: zones(second) }])
    expect(getGarments().map((g) => g.parts[0].entry.mesh)).toEqual([second])
  })
})

// Last: installing the shader patch cannot be undone, and the tests above read the loop's result.
describe('Game cloth on the graphics card', () => {
  it('gives the shader the same movement as the loop, and leaves nothing on the part afterwards', () => {
    const cloth = who.tube('Tshirt', 'mixamorigSpine', 0.15, 1.4, 0.8)
    const zone = { [cloth.uuid]: makeGameZone('tshirt', 'g', 'z') }
    run(who, zone, 20, shake(who))
    const { rest } = getGarments()[0].parts[0].entry
    const loop = cloth.geometry.getAttribute('position').array.slice()
    disposeSoftCloth()
    who.root.position.set(0, 0, 0)

    expect(installRigDeltaShader()).toBe(true)
    run(who, zone, 20, shake(who))
    cloth.skeleton.update() // as the renderer does before drawing
    const guide = cloth.geometry.getAttribute('gameGuide')
    expect(Array.from(cloth.geometry.getAttribute('position').array)).toEqual(Array.from(rest))
    const data = cloth.skeleton.boneTexture.image.data
    const size = cloth.skeleton.boneTexture.image.width
    const point = new THREE.Vector3()
    let moved = 0
    for (let v = 0; v < guide.count; v++) {
      const at = new THREE.Vector3().fromArray(rest, 3 * v)
      const sum = at.clone()
      for (let k = 0; k < 4; k++) {
        const packed = guide.getComponent(v, k) // the shader's gameGuideMatrix()
        if (!(packed > 1.5)) continue
        const m = new THREE.Matrix4().fromArray(data, ((size * size) / 4 + 1 - Math.floor(packed)) * 16)
        const e = m.elements
        const w = (packed - Math.floor(packed)) / 0.999
        point.set(e[0] * at.x + e[4] * at.y + e[8] * at.z + e[12], e[1] * at.x + e[5] * at.y + e[9] * at.z + e[13], e[2] * at.x + e[6] * at.y + e[10] * at.z + e[14])
        sum.addScaledVector(point, w)
      }
      expect(sum.distanceTo(point.fromArray(loop, 3 * v))).toBeLessThan(1e-4)
      moved = Math.max(moved, sum.distanceTo(at))
    }
    expect(moved).toBeGreaterThan(0.01)
    settleSoftCloth()
    expect(cloth.geometry.getAttribute('gameGuide')).toBeUndefined()
  })
})
