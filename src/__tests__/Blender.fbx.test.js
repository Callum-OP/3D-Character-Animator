import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest'
import { createRequire } from 'node:module'
import { spawnSync } from 'node:child_process'
import { deflateSync, crc32 } from 'node:zlib'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import * as THREE from 'three'
import { GLTFExporter } from 'three/examples/jsm/exporters/GLTFExporter.js'
import { blenderPath } from './helpers/blendFixtures.js'
import { animationRefs, awkwardCharacter, worldVertices } from './helpers/fbxRig.js'
import { initAnimation, setAnimationModel, sampleCharacterAnimation } from '../three/animation.js'
import { buildCleanRig, createTrackBuilder, nameMeshData, useStandardMaterials } from '../three/exportRig.js'

const require = createRequire(import.meta.url)
const { exportFbx } = require('../../electron/fbxExport.cjs')
const { registerBlenderIpc } = require('../../electron/blender.cjs')

const glbStub = Buffer.concat([Buffer.from('glTF'), Buffer.alloc(20)])

describe('exportFbx without Blender', () => {
  // Stands in for Blender: writes what the script would.
  const fake = (seen) => async (_cmd, args) => {
    const root = args.at(-1)
    const job = JSON.parse(fs.readFileSync(path.join(root, 'job.json'), 'utf8'))
    Object.assign(seen, { args, job, root })
    fs.mkdirSync(path.join(root, 'out/Textures'), { recursive: true })
    for (const m of job.models) fs.writeFileSync(path.join(root, 'out', m.fbx), 'Kaydara')
    fs.writeFileSync(path.join(root, 'out/Textures/n.png'), 'png')
    fs.writeFileSync(path.join(root, 'result.json'), JSON.stringify({ models: job.models.map((m) => ({ fbx: m.fbx, normalMaps: ['n.png'] })) }))
    return { code: 0, log: '' }
  }

  it('makes file names safe and unique, returns every file and cleans up', async () => {
    const seen = {}
    const r = await exportFbx({
      blenderPath: 'blender', embedTextures: false, runner: fake(seen),
      models: [{ name: '../He:ro', glb: glbStub, fps: 24, frames: 5 }, { name: '_He_ro', glb: glbStub }, { name: '_he_ro', glb: glbStub }],
    })
    const names = r.models.map((m) => m.fbx)
    expect(new Set(names.map((n) => n.toLowerCase())).size).toBe(3)
    for (const n of names) expect(n).not.toMatch(/[/\\:]/)
    expect(r.files.map((f) => f.path)).toContain('Textures/n.png')
    expect(seen.job.models[0]).toMatchObject({ fps: 24, frames: 5 })
    expect(seen.args).toContain('--disable-autoexec')
    expect(fs.existsSync(seen.root)).toBe(false)
  })

  it('explains a failure and rejects anything that is not a glb', async () => {
    const runner = async () => ({ code: 3, log: 'RuntimeError: out of cheese' })
    await expect(exportFbx({ blenderPath: 'b', models: [{ name: 'a', glb: glbStub }], runner })).rejects.toThrow(/could not write the FBX[\s\S]*out of cheese/)
    await expect(exportFbx({ blenderPath: 'b', models: [{ name: 'a', glb: Buffer.from('nope') }], runner })).rejects.toThrow(/not valid/)
  })

  it('is reachable over IPC, and says so when Blender is missing', async () => {
    const handlers = {}
    const exportStub = vi.fn(async () => ({ files: [], models: [], warnings: [] }))
    let found = { path: 'blender', available: true, version: '5.2' }
    registerBlenderIpc({
      ipcMain: { handle: (n, fn) => { handlers[n] = fn } }, dialog: {}, app: { getPath: () => os.tmpdir() },
      deps: { getStatus: async () => found, exportFbx: exportStub },
    })
    const call = () => handlers['animare:blender-export-fbx'](null, { models: [1], embedTextures: false })
    expect(await call()).toMatchObject({ ok: true, blenderVersion: '5.2' })
    expect(exportStub).toHaveBeenCalledWith({ blenderPath: 'blender', models: [1], embedTextures: false })
    found = { path: null }
    expect(await call()).toMatchObject({ ok: false, code: 'not-found' })
  })
})

function png(rgba) {
  const chunk = (type, data) => {
    const body = Buffer.concat([Buffer.from(type), data])
    const out = Buffer.alloc(body.length + 8)
    out.writeUInt32BE(data.length, 0)
    body.copy(out, 4)
    out.writeUInt32BE(crc32(body), body.length + 4)
    return out
  }
  const head = Buffer.from([0, 0, 0, 4, 0, 0, 0, 4, 8, 6, 0, 0, 0])
  const row = Buffer.concat([Buffer.from([0]), ...Array(4).fill(Buffer.from(rgba))])
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', head), chunk('IDAT', deflateSync(Buffer.concat(Array(4).fill(row)))), chunk('IEND', Buffer.alloc(0))])
}

// A quad with a tinted, cut-out colour texture and a normal map: what a hair card looks like.
function texturedGlb() {
  const pad = (b) => Buffer.concat([b, Buffer.alloc((4 - (b.length % 4)) % 4)])
  const parts = [
    Buffer.from(new Float32Array([0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0]).buffer),
    Buffer.from(new Float32Array([0, 1, 1, 1, 1, 0, 0, 0]).buffer),
    Buffer.from(new Uint16Array([0, 1, 2, 0, 2, 3]).buffer),
    pad(png([255, 255, 255, 128])),
    pad(png([128, 128, 255, 255])),
  ]
  let at = 0
  const bufferViews = parts.map((p) => ({ buffer: 0, byteOffset: (at += p.length) - p.length, byteLength: p.length }))
  const bin = Buffer.concat(parts)
  let text = JSON.stringify({
    asset: { version: '2.0' }, scene: 0, scenes: [{ nodes: [0] }], nodes: [{ mesh: 0, name: 'Card' }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0, TEXCOORD_0: 1 }, indices: 2, material: 0 }] }],
    materials: [{
      name: 'Hair', alphaMode: 'MASK', alphaCutoff: 0.5, normalTexture: { index: 1 },
      pbrMetallicRoughness: { baseColorTexture: { index: 0 }, baseColorFactor: [1, 0.2140411, 0, 1], metallicFactor: 0 },
    }],
    textures: [{ source: 0 }, { source: 1 }],
    images: [{ bufferView: 3, mimeType: 'image/png' }, { bufferView: 4, mimeType: 'image/png' }],
    accessors: [
      { bufferView: 0, componentType: 5126, count: 4, type: 'VEC3', min: [0, 0, 0], max: [1, 1, 0] },
      { bufferView: 1, componentType: 5126, count: 4, type: 'VEC2' },
      { bufferView: 2, componentType: 5123, count: 6, type: 'SCALAR' },
    ],
    bufferViews, buffers: [{ byteLength: bin.length }],
  })
  while (text.length % 4) text += ' '
  const json = Buffer.from(text)
  const head = Buffer.alloc(20)
  head.write('glTF')
  head.writeUInt32LE(2, 4)
  head.writeUInt32LE(28 + json.length + bin.length, 8)
  head.writeUInt32LE(json.length, 12)
  head.write('JSON', 16)
  const binHead = Buffer.alloc(8)
  binHead.writeUInt32LE(bin.length, 0)
  binHead.write('BIN\0', 4)
  return Buffer.concat([head, json, binHead, bin])
}

// Reads the .fbx files back with Blender's importer and reports what is in them.
const READ_BACK = String.raw`
import bpy, json, os, sys
root = sys.argv[sys.argv.index('--') + 1]
out = {}
for name in ('Hero', 'Card'):
    bpy.ops.wm.read_factory_settings(use_empty=True)
    bpy.context.scene.render.fps = 10
    bpy.ops.import_scene.fbx(filepath=os.path.join(root, name + '.fbx'))
    sc = bpy.context.scene
    r = out[name] = {'objects': {o.name: o.type for o in sc.objects}, 'actions': [a.name for a in bpy.data.actions],
        'bones': [b.name for a in bpy.data.armatures for b in a.bones],
        'boneScale': [list(p.matrix.to_scale()) for o in sc.objects if o.type == 'ARMATURE' for p in o.pose.bones],
        'objectScale': {o.name: list(o.matrix_world.to_scale()) for o in sc.objects},
        'range': [min([a.frame_range[0] for a in bpy.data.actions] or [0]), max([a.frame_range[1] for a in bpy.data.actions] or [0])],
        'images': {i.name: [list(i.size), list(i.pixels[:4]) if i.size[0] else None] for i in bpy.data.images},
        'materials': {}, 'frames': {}}
    for m in bpy.data.materials:
        b = next((n for n in m.node_tree.nodes if n.type == 'BSDF_PRINCIPLED'), None)
        r['materials'][m.name] = {'linked': [s.name for s in b.inputs if s.is_linked], 'color': list(b.inputs['Base Color'].default_value)}
    if name == 'Hero':
        first = r['range'][0]
        for f in (0, 3, 7, 10):
            sc.frame_set(int(first) + f)
            dg = bpy.context.evaluated_depsgraph_get()
            r['frames'][f] = {}
            for o in sc.objects:
                if o.type == 'MESH':
                    e = o.evaluated_get(dg); me = e.to_mesh()
                    r['frames'][f][o.name] = [list(e.matrix_world @ v.co) for v in me.vertices]
                    e.to_mesh_clear()
json.dump(out, open(os.path.join(root, 'read.json'), 'w'))
`

describe.skipIf(!blenderPath)('real Blender: glb → fbx → read back', () => {
  let dir
  let read
  let result
  const expected = {}

  beforeAll(async () => {
    const model = awkwardCharacter()
    initAnimation(animationRefs)
    setAnimationModel(model, 'hero')
    const sample = sampleCharacterAnimation('hero', { source: 'clip', clipName: 'Walk', animData: { tracks: {} } }, 10)
    const rig = buildCleanRig(model.root, { rest: model.__animRest, prepare: useStandardMaterials })
    rig.root.position.fromArray(sample.home.pos)
    rig.root.quaternion.fromArray(sample.home.quat)
    const builder = createTrackBuilder(10)
    builder.add(rig, sample)
    const { clip, frames } = builder.finish(rig.root)
    const glb = await new Promise((ok, no) => new GLTFExporter().register(nameMeshData).parse(rig.root, ok, no, { binary: true, animations: [clip] }))

    const mixer = new THREE.AnimationMixer(model.root)
    const action = mixer.clipAction(model.clips[0]).setLoop(THREE.LoopOnce)
    action.clampWhenFinished = true
    action.play()
    for (const f of [0, 3, 7, 10]) {
      mixer.setTime(f / 10)
      model.root.updateMatrixWorld(true)
      model.skeleton.update()
      expected[f] = { Body: worldVertices(model.mesh), Hat: worldVertices(model.hat) }
    }

    result = await exportFbx({
      blenderPath, embedTextures: false,
      models: [{ name: 'Hero', glb: new Uint8Array(glb), fps: 10, frames }, { name: 'Card', glb: texturedGlb() }],
    })
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'animare-fbxread-'))
    for (const f of result.files) {
      fs.mkdirSync(path.dirname(path.join(dir, f.path)), { recursive: true })
      fs.writeFileSync(path.join(dir, f.path), f.data)
    }
    fs.writeFileSync(path.join(dir, 'read.py'), READ_BACK)
    const r = spawnSync(blenderPath, ['-b', '--factory-startup', '--python-exit-code', '3', '--python', path.join(dir, 'read.py'), '--', dir], { encoding: 'utf8', timeout: 100000 })
    if (r.status !== 0) throw new Error(r.stdout + r.stderr)
    read = JSON.parse(fs.readFileSync(path.join(dir, 'read.json'), 'utf8'))
  }, 240000)
  afterAll(() => dir && fs.rmSync(dir, { recursive: true, force: true }))

  it('keeps the skeleton, at scale 1, with nothing extra', () => {
    expect(read.Hero.bones).toEqual(expect.arrayContaining(['Hips', 'Chest', 'Head']))
    expect(read.Hero.bones).toHaveLength(3)
    expect(read.Hero.objects).toEqual({ HeroRoot: 'EMPTY', Armature: 'ARMATURE', Body: 'MESH', Hat: 'MESH' })
    for (const s of read.Hero.boneScale) s.forEach((v) => expect(v).toBeCloseTo(1, 3))
    for (const s of Object.values(read.Hero.objectScale)) s.forEach((v) => expect(v).toBeCloseTo(v > 0.5 ? 1 : 0.01, 3))
  })

  it('moves every vertex where the app shows it, on every frame checked', () => {
    // Blender is Z-up: (x, y, z) in the app is (x, -z, y) there. Vertex order isn't kept, so match by nearest.
    for (const [f, meshes] of Object.entries(expected)) {
      for (const [name, verts] of Object.entries(meshes)) {
        const got = read.Hero.frames[f][name]
        for (const [x, y, z] of verts) {
          const d = Math.min(...got.map((g) => Math.hypot(g[0] - x, g[1] + z, g[2] - y)))
          expect(d, `${name} frame ${f}`).toBeLessThan(0.004)
        }
      }
    }
  })

  it('has one take covering the whole clip', () => {
    expect(read.Hero.range[1] - read.Hero.range[0]).toBeCloseTo(10, 1)
    expect(read.Hero.actions.every((n) => n.includes('Take 001'))).toBe(true)
  })

  it('keeps textures, with the tint baked in and the normal map identified', () => {
    expect(result.files.map((f) => f.path).sort()).toEqual(['Card.fbx', 'Hero.fbx', 'Textures/Card_Hair_BaseColor.png', 'Textures/Card_Hair_Normal.png'])
    expect(result.models[1].normalMaps).toEqual(['Card_Hair_Normal.png'])
    expect(read.Card.materials.Hair.linked).toEqual(expect.arrayContaining(['Base Color', 'Alpha', 'Normal']))
    const [size, px] = read.Card.images.Card_Hair_BaseColor
    expect(size).toEqual([4, 4])
    ;[1, 0.5, 0, 0.5].forEach((v, i) => expect(px[i]).toBeCloseTo(v, 1))
    expect(read.Hero.materials.Hat.color[0]).toBeGreaterThan(0.9)
    expect(read.Hero.materials.Hat.color[1]).toBeLessThan(0.1)
  })
})
