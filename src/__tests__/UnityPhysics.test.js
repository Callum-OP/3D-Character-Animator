import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import * as THREE from 'three'
import { buildUnitySetup, setupFiles } from '../three/unityPhysics.js'
import { buildCleanRig } from '../three/exportRig.js'
import { makeGameZone } from '../three/gameCloth.js'
import { disposeSoftCloth } from '../three/softcloth.js'

const decode = (s, T = Float32Array) => new T(Uint8Array.from(atob(s), (c) => c.charCodeAt(0)).buffer)

function person() {
  const root = new THREE.Group()
  const at = { mixamorigHips: 1, mixamorigSpine: 1.1, mixamorigSpine2: 1.25, mixamorigNeck: 1.42, mixamorigHead: 1.5 }
  const list = []
  let above = root
  let from = 0
  for (const [name, y] of Object.entries(at)) {
    const bone = new THREE.Bone()
    bone.name = name
    bone.position.y = y - from
    above.add(bone)
    above = bone
    from = y
    list.push(bone)
  }
  const foot = new THREE.Bone()
  foot.name = 'mixamorigLeftFoot'
  foot.position.set(0.1, -0.92, 0)
  list[0].add(foot)
  list.push(foot)
  root.updateMatrixWorld(true)
  const skeleton = new THREE.Skeleton(list)
  const tube = (name, bone, radius, top, bottom) => {
    const geo = new THREE.CylinderGeometry(radius, radius, top - bottom, 16, 12, true).translate(0, (top + bottom) / 2, 0)
    const n = geo.getAttribute('position').count
    geo.setAttribute('skinIndex', new THREE.BufferAttribute(new Uint16Array(n * 4).map((_, i) => (i % 4 ? 0 : bone)), 4))
    geo.setAttribute('skinWeight', new THREE.BufferAttribute(new Float32Array(n * 4).map((_, i) => (i % 4 ? 0 : 1)), 4))
    const mesh = new THREE.SkinnedMesh(geo, new THREE.MeshStandardMaterial({ roughness: 0.25 }))
    mesh.name = name
    root.add(mesh)
    mesh.bind(skeleton, new THREE.Matrix4())
    return mesh
  }
  return { root, body: tube('Body', 1, 0.11, 1.42, 0.98), shirt: tube('Shirt', 1, 0.16, 1.4, 0.95), jacket: tube('Jacket', 1, 0.18, 1.4, 0.9) }
}

let who
beforeEach(() => { who = person() })
afterEach(() => disposeSoftCloth())
const setupOf = (overrides, options) => {
  const meshes = [who.body, who.shirt, who.jacket]
  return buildUnitySetup(buildCleanRig(who.root), meshes, overrides, options)
}

describe('Unity physics setup', () => {
  it('writes a garment with its guides, bones and vertices', () => {
    const s = setupOf({ [who.shirt.uuid]: { softZones: [makeGameZone('tshirt', 'g', 'z')] } })
    expect(s.garments).toHaveLength(1)
    const [g] = s.garments
    expect(decode(g.at)).toHaveLength(3 * g.count)
    expect(decode(g.boneStart, Int32Array)).toHaveLength(g.count + 1)
    expect(s.bones).toContain('mixamorigSpine')
    expect(decode(s.boneAt)).toHaveLength(3 * s.bones.length)
    expect(decode(s.boneAt)[3 * s.bones.indexOf('mixamorigSpine') + 1]).toBeCloseTo(1.1)
    const [part] = g.parts
    expect(part.mesh).toBe('Shirt')
    const guide = decode(part.guide, Int32Array)
    expect(guide).toHaveLength(decode(part.weight).length)
    expect(Math.max(...guide)).toBeLessThan(g.count)
    expect(s.parts.find((p) => p.mesh === 'Shirt').materials[0].smoothness).toBeCloseTo(0.75)
  })

  it('takes every outfit, hidden ones too, each with its own cloth settings', () => {
    who.shirt.userData.animareOutfits = ['Tee']
    who.jacket.userData.animareOutfits = ['Coat']
    who.jacket.visible = false
    const hair = { ...makeGameZone('jacket', 'j', 'y'), outfits: { Coat: { range: 0.123 } } }
    const s = setupOf({ [who.shirt.uuid]: { softZones: [makeGameZone('tshirt', 'g', 'z')] }, [who.jacket.uuid]: { visible: false, softZones: [hair] } })
    expect(s.outfits).toEqual(['Tee', 'Coat'])
    expect(s.worn).toBe('Tee')
    expect(s.garments.map((g) => g.outfits)).toEqual([['Tee'], ['Coat']])
    expect(s.garments[1].range).toBeCloseTo(0.123)
    expect(s.parts.map((p) => p.mesh)).toContain('Jacket')
    expect(who.jacket.visible).toBe(false) // the live character is not touched
  })

  it('leaves cloth out when it is switched off, and packs scripts and settings', () => {
    const s = setupOf({ [who.shirt.uuid]: { softZones: [makeGameZone('tshirt', 'g', 'z')] } }, { cloth: false })
    expect(s.garments).toEqual([])
    const files = setupFiles('Assets/Animare/X', [{ name: 'Hero', fbx: 'Hero.fbx', setup: s }])
    const paths = files.map((f) => f.path)
    expect(paths).toContain('Assets/Animare/Scripts/AnimareCloth.cs')
    expect(paths).toContain('Assets/Animare/Scripts/AnimareCloth.compute')
    expect(paths).toContain('Assets/Animare/Scripts/Editor/AnimareSetup.cs')
    const json = JSON.parse(new TextDecoder().decode(files.at(-1).data))
    expect(json).toMatchObject({ kind: 'animare-setup', model: 'Hero.fbx' })
    for (const f of files) expect(f.data.length).toBeGreaterThan(50)
  })
})
