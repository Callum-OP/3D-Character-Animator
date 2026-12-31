// @vitest-environment node
import { describe, it, expect } from 'vitest'
import { gunzipSync } from 'node:zlib'
import { assetGuid, buildTar, buildUnityPackage, looksHumanoid, modelMeta, packageEntries, textureMeta, unityClipNames } from '../three/unityPackage.js'

const bytes = (s) => new TextEncoder().encode(s)

// A minimal tar reader, checksum included, so the writer isn't tested against itself.
function readTar(buf) {
  const files = {}
  for (let at = 0; buf[at]; ) {
    const field = (o, n) => buf.toString('latin1', at + o, at + o + n).replace(/\0.*$/s, '').trim()
    const size = parseInt(field(124, 12), 8)
    let sum = 0
    for (let i = 0; i < 512; i++) sum += i >= 148 && i < 156 ? 32 : buf[at + i]
    expect(parseInt(field(148, 8), 8)).toBe(sum)
    files[field(0, 100)] = field(156, 1) === '5' ? null : buf.toString('utf8', at + 512, at + 512 + size)
    at += 512 + Math.ceil(size / 512) * 512
  }
  return files
}

describe('Unity package', () => {
  const files = [
    { path: 'Assets/Animare/Hero/Hero.fbx', data: bytes('FBX'), meta: (g) => modelMeta(g, { rig: 'humanoid' }) },
    { path: 'Assets/Animare/Hero/Textures/skin.png', data: bytes('PNG'), meta: (g) => textureMeta(g) },
  ]

  it('is a gzipped tar with an asset, meta and pathname per GUID', async () => {
    const blob = await buildUnityPackage(files)
    const tar = readTar(gunzipSync(Buffer.from(await blob.arrayBuffer())))
    const guid = assetGuid('Assets/Animare/Hero/Hero.fbx')
    expect(tar[`${guid}/asset`]).toBe('FBX')
    expect(tar[`${guid}/pathname`]).toBe('Assets/Animare/Hero/Hero.fbx')
    expect(tar[`${guid}/asset.meta`]).toContain(`guid: ${guid}`)
    const paths = Object.entries(tar).filter(([k]) => k.endsWith('/pathname')).map(([, v]) => v)
    expect(paths).toEqual([
      'Assets/Animare', 'Assets/Animare/Hero', 'Assets/Animare/Hero/Hero.fbx',
      'Assets/Animare/Hero/Textures', 'Assets/Animare/Hero/Textures/skin.png',
    ])
  })

  it('pads files to whole blocks', async () => {
    const buf = Buffer.from(await buildTar([{ name: 'a', data: new Uint8Array(513) }, { name: 'b', data: bytes('x') }]).arrayBuffer())
    expect(buf.length % 512).toBe(0)
    expect(readTar(buf).b).toBe('x')
  })

  it('GUIDs are valid, stable and different per path', () => {
    const ids = packageEntries(files).filter((e) => e.name.endsWith('/')).map((e) => e.name.slice(0, -1))
    expect(new Set(ids).size).toBe(ids.length)
    for (const id of ids) expect(id).toMatch(/^[0-9a-f]{32}$/)
    expect(assetGuid('Assets/A.fbx')).toBe(assetGuid('Assets/A.fbx'))
  })

  it('writes clips as named ranges of one take, quoting awkward names', () => {
    const meta = modelMeta('0'.repeat(32), {
      rig: 'humanoid',
      clips: [{ name: 'Walk: "fast"', firstFrame: 0, lastFrame: 30, loop: true }, { name: 'Jump', firstFrame: 31, lastFrame: 50, loop: false }],
    })
    expect(meta).toContain('name: "Walk: \\"fast\\""')
    expect(meta).toMatch(/firstFrame: 31\n\s+lastFrame: 50/)
    expect([...meta.matchAll(/loopTime: (\d)/g)].map((m) => m[1])).toEqual(['1', '0'])
    expect(meta).toContain('animationType: 3')
    expect(meta).toContain('avatarSetup: 1')
    expect(modelMeta('0'.repeat(32), {})).toMatch(/clipAnimations: \[\]\n {4}isReadable/)
  })

  it('normal maps are marked as normal maps', () => {
    expect(textureMeta('a', { normalMap: true })).toMatch(/sRGBTexture: 0[\s\S]*textureType: 1/)
    expect(textureMeta('a')).toMatch(/sRGBTexture: 1[\s\S]*textureType: 0/)
  })

  it('recognises a humanoid skeleton and rejects an incomplete one', () => {
    const side = (s) => ['Arm', 'ForeArm', 'Hand', 'UpLeg', 'Leg', 'Foot'].map((b) => `mixamorig:${s}${b}`)
    const full = ['mixamorig:Hips', 'mixamorig:Spine', 'mixamorig:Head', ...side('Left'), ...side('Right')]
    expect(looksHumanoid(full)).toBe(true)
    expect(looksHumanoid(full.filter((n) => !/RightFoot/.test(n)))).toBe(false)
    expect(looksHumanoid(['Root', 'Tail'])).toBe(false)
  })

  it('cleans clip names and keeps them apart', () => {
    expect(unityClipNames(['Armature|Walk', 'walk', 'a/b', ''])).toEqual(['Walk', 'walk 2', 'a_b', 'Animation'])
  })
})

it('faces Unity forward, and keeps a clip from lifting the character off the ground', () => {
  const meta = modelMeta('0'.repeat(32), { clips: [{ name: 'Kick', firstFrame: 0, lastFrame: 9, loop: false }], rig: 'humanoid' })
  expect(meta).toContain('bakeAxisConversion: 0')
  expect(meta).toContain('loopBlendPositionY: 1')
  expect(meta).toContain('isReadable: 0')
  expect(modelMeta('0'.repeat(32), { readable: true })).toContain('isReadable: 1')
})
