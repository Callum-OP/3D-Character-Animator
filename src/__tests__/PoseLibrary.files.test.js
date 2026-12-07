import { beforeEach, describe, expect, it, vi } from 'vitest'
import * as THREE from 'three'
import { BVHLoader } from 'three/examples/jsm/loaders/BVHLoader.js'

// A tiny rig: Hips -> Spine -> Head, Hips -> LeftUpLeg, under a non-bone "Armature" node.
function makeRig() {
  const root = new THREE.Group()
  const armature = new THREE.Object3D()
  armature.name = 'Armature'
  root.add(armature)
  const bone = (name, parent, y) => {
    const b = new THREE.Bone()
    b.name = name
    b.position.set(0, y, 0)
    parent.add(b)
    return b
  }
  const hips = bone('Hips', armature, 1)
  const spine = bone('Spine', hips, 0.3)
  const head = bone('Head', spine, 0.4)
  const leg = bone('LeftUpLeg', hips, -0.1)
  leg.position.x = 0.1
  root.updateMatrixWorld(true)
  return { root, armature, bones: [hips, spine, head, leg], hips, spine }
}

const bend = (angle) => new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), angle).toArray()

function walkClip(name = 'Walk') {
  return new THREE.AnimationClip(name, 1, [
    new THREE.QuaternionKeyframeTrack('Spine.quaternion', [0, 0.5, 1], [...bend(0), ...bend(0.6), ...bend(0)]),
    new THREE.VectorKeyframeTrack('Hips.position', [0, 1], [0, 1, 0, 0, 1, 2]),
    new THREE.NumberKeyframeTrack('Body.morphTargetInfluences[0]', [0, 1], [0, 1]),
  ])
}

const model = { parsed: null }
vi.mock('../three/loadModel.js', () => ({
  loadModel: vi.fn(async () => model.parsed),
  disposeObject: vi.fn(),
}))

const files = await import('../three/poseLibraryFiles.js')
const store = await import('../three/poseLibraryStore.js')
const { captureLibraryRig } = await import('../three/libraryRetarget.js')
const { parseBVH } = await import('../three/bvh.js')

const fileOf = (name, text) => new File([text], name)

beforeEach(() => {
  store.resetLibraryStoreForTest()
})

describe('picking clips out of a model', () => {
  it('drops empty, static and duplicate clips and keeps only rig tracks', () => {
    const rig = makeRig()
    const nodes = [rig.armature, ...rig.bones]
    const still = new THREE.AnimationClip('Take 001', 1, [
      new THREE.QuaternionKeyframeTrack('Spine.quaternion', [0, 1], [...bend(0.2), ...bend(0.2)]),
    ])
    const empty = new THREE.AnimationClip('Empty', 0, [])
    const flipped = new THREE.AnimationClip('Flipped', 1, [
      // the same rotation written as q and -q is not movement
      new THREE.QuaternionKeyframeTrack('Spine.quaternion', [0, 1], [...bend(0.2), ...bend(0.2).map((v) => -v)]),
    ])
    const picked = files.pickLibraryClips([empty, still, walkClip(), flipped, walkClip('Walk copy')], nodes)
    expect(picked.map((c) => c.name)).toEqual(['Walk'])
    expect(picked[0].tracks.map((t) => t.name)).toEqual(['Spine.quaternion', 'Hips.position'])
  })

  it('keeps two different takes', () => {
    const rig = makeRig()
    const run = new THREE.AnimationClip('Run', 1, [
      new THREE.QuaternionKeyframeTrack('Spine.quaternion', [0, 1], [...bend(0), ...bend(1)]),
    ])
    expect(files.pickLibraryClips([walkClip(), run], rig.bones).map((c) => c.name)).toEqual(['Walk', 'Run'])
  })
})

describe('importing files', () => {
  const bvh = (frames) => [
    'HIERARCHY', 'ROOT Hips', '{', '\tOFFSET 0 0 0', '\tCHANNELS 6 Xposition Yposition Zposition Zrotation Xrotation Yrotation',
    '\tJOINT Spine', '\t{', '\t\tOFFSET 0 10 0', '\t\tCHANNELS 3 Zrotation Xrotation Yrotation',
    '\t\tEnd Site', '\t\t{', '\t\t\tOFFSET 0 10 0', '\t\t}', '\t}', '}',
    'MOTION', `Frames: ${frames}`, 'Frame Time: 0.033333',
    ...Array.from({ length: frames }, (_, i) => `0 90 0 0 ${i * 5} 0 0 ${i * 3} 0`),
    '',
  ].join('\n')

  it('keeps a .bvh as its own text, filed under the chosen type', async () => {
    const { added, skipped } = await files.importFilesToLibrary([fileOf('cool_move.bvh', bvh(10))], 'animation', 'Dance')
    expect(skipped).toEqual([])
    expect(added).toHaveLength(1)
    const [entry] = await store.listEntries('animation')
    expect(entry).toMatchObject({ kind: 'animation', name: 'Cool Move', category: 'Dance', importedFrom: 'cool_move.bvh' })
    expect(entry.data.bvh).toContain('HIERARCHY')
    expect(entry.thumb.duration).toBeCloseTo(10 / 30, 2)
    expect(files.isBVHEntry(entry)).toBe(true)
    expect(await files.entryBVHText(entry)).toBe(entry.data.bvh)
    // a pose uses the file's last frame
    expect(await files.entryPoseText(entry)).toMatch(/Frames: 1\n[^\n]+\n0 90 0 0 45 0 0 27 0/)
  })

  it('turns away one-frame animations and files it cannot use, but still adds the rest', async () => {
    const { added, skipped } = await files.importFilesToLibrary([
      fileOf('still.bvh', bvh(1)),
      fileOf('notes.txt', 'hello'),
      fileOf('ok.bvh', bvh(4)),
      fileOf('character.fbx', ''),
    ], 'body')
    expect(added.map((e) => e.name)).toEqual(['Still', 'Ok'])
    expect(skipped.map((s) => s.name)).toEqual(['notes.txt', 'character.fbx'])
    const again = await files.importFilesToLibrary([fileOf('still.bvh', bvh(1))], 'animation')
    expect(again.added).toEqual([])
    expect(again.skipped[0].reason).toMatch(/one frame/)
    expect(files.describeImport(again)).toMatch(/Nothing was added.*still\.bvh/)
  })

  it('adds every real animation in a model file, with its source rig', async () => {
    const rig = makeRig()
    const idle = new THREE.AnimationClip('Armature|Idle', 2, [
      new THREE.QuaternionKeyframeTrack('Head.quaternion', [0, 2], [...bend(0), ...bend(0.3)]),
    ])
    const tpose = new THREE.AnimationClip('Take 001', 1, [new THREE.QuaternionKeyframeTrack('Head.quaternion', [0, 1], [0, 0, 0, 1, 0, 0, 0, 1])])
    model.parsed = { root: rig.root, bones: rig.bones, clips: [walkClip('mixamo.com'), tpose, idle] }
    const { added, skipped } = await files.importFilesToLibrary([fileOf('hero_moves.fbx', 'x')], 'animation')
    expect(skipped).toEqual([])
    expect(added.map((e) => e.name)).toEqual(['Hero Moves - mixamo.com', 'Hero Moves - Idle'])
    expect(added[0].data.rig.nodes.map((n) => n.name)).toEqual(captureLibraryRig({ root: rig.root, bones: rig.bones }).nodes.map((n) => n.name))
    expect(added[0].data.clip.clip.tracks.map((t) => t.name)).toEqual(['Spine.quaternion', 'Hips.position'])
    expect(added[1].thumb.duration).toBe(2)
  })

  it('reports a model with nothing that moves', async () => {
    const rig = makeRig()
    model.parsed = { root: rig.root, bones: rig.bones, clips: [] }
    const { skipped } = await files.importFilesToLibrary([fileOf('statue.glb', 'x')], 'animation')
    expect(skipped[0].reason).toMatch(/no animations/)
  })

  it('only takes model files on the Animation tab', () => {
    expect(files.importAccept('animation')).toContain('.fbx')
    expect(files.importAccept('body')).toBe('.bvh')
  })
})

describe('retargeting clips from model files', () => {
  // A loaded model lists its bones in skin order, which can put Spine2 before Spine. Slot matching took the first spine
  // bone it saw as the lowest, so the source's chest drove the character's lower spine: a ~160° "broken back".
  it('matches the spine bottom-up whatever order the bones are listed in', async () => {
    const { buildSlotMapping } = await import('../three/bvh.js')
    const src = makeRig()
    const tgt = makeRig()
    for (const b of src.bones) b.name = `mixamorig${b.name}`
    const skinOrder = (bones) => [bones[2], bones[1], bones[3], bones[0]] // Head, Spine, LeftUpLeg, Hips
    const slots = buildSlotMapping(skinOrder(tgt.bones).map((b) => b.name), skinOrder(src.bones).map((b) => b.name), skinOrder(tgt.bones), skinOrder(src.bones))
    const slot = (key) => slots.find((s) => s.key === key)
    expect(slot('hips')).toMatchObject({ target: 'Hips', source: 'mixamorigHips' })
    expect(slot('spine')).toMatchObject({ target: 'Spine', source: 'mixamorigSpine' })
  })

  it('retargets the same however the source rig lists its bones', async () => {
    const { buildNameMatch } = await import('../three/bvh.js')
    const { retargetLibraryClip } = await import('../three/libraryRetarget.js')
    const target = () => {
      const rig = makeRig()
      const mesh = new THREE.SkinnedMesh(new THREE.BufferGeometry(), new THREE.MeshBasicMaterial())
      mesh.bind(new THREE.Skeleton(rig.bones))
      rig.root.add(mesh)
      return { root: rig.root, bones: rig.bones, skinnedMeshes: [mesh] }
    }
    // Mixamo-named source ("mixamorigSpine", no separator), bones listed leaf-first
    const src = makeRig()
    for (const b of src.bones) b.name = `mixamorig${b.name}`
    const clip = new THREE.AnimationClip('Bend', 1, [
      new THREE.QuaternionKeyframeTrack('mixamorigSpine.quaternion', [0, 1], [...bend(0.1), ...bend(0.7)]),
      new THREE.QuaternionKeyframeTrack('mixamorigHips.quaternion', [0, 1], [...bend(0), ...bend(0.2)]),
    ]).toJSON()
    const run = (bones) => {
      const out = retargetLibraryClip({ clip }, captureLibraryRig({ root: src.root, bones }), target())
      const spine = out.tracks.find((t) => t.name === 'Spine.quaternion')
      return new THREE.Quaternion().fromArray(spine.values, spine.values.length - 4)
    }
    const inOrder = run(src.bones)
    const leafFirst = run([...src.bones].reverse())
    expect(inOrder.angleTo(new THREE.Quaternion().fromArray(bend(0.7)))).toBeLessThan(1e-3)
    expect(leafFirst.angleTo(inOrder)).toBeLessThan(1e-3)
    // and every Mixamo bone finds its namesake, middle spine bones included
    expect(buildNameMatch(['Spine', 'Spine1', 'Spine2'], ['mixamorigSpine', 'mixamorigSpine1', 'mixamorigSpine2']))
      .toEqual({ Spine: 'mixamorigSpine', Spine1: 'mixamorigSpine1', Spine2: 'mixamorigSpine2' })
  })
})

describe('exporting as BVH', () => {
  it('writes a saved clip from its source rig so it reads back with the same motion', async () => {
    const rig = makeRig()
    const saved = captureLibraryRig({ root: rig.root, bones: rig.bones })
    const clip = walkClip()
    const entry = { kind: 'animation', name: 'My: walk', data: { clip: { clip: clip.toJSON() }, rig: saved } }
    const { text, fileName } = await files.entryToBVH(entry)
    expect(fileName).toBe('My_ walk.bvh')
    expect(text).toMatch(/^HIERARCHY\nROOT Hips/)
    expect(text).toMatch(/Frames: 31\n/)
    expect(text).toMatch(/# AnimareRestPose /)

    const back = new BVHLoader().parse(text.replace(/^# AnimareRestPose.*$/m, ''))
    expect(back.skeleton.bones.map((b) => b.name).filter((n) => n !== 'ENDSITE')).toEqual(['Hips', 'Spine', 'Head', 'LeftUpLeg'])
    const spine = back.clip.tracks.find((t) => t.name === 'Spine.quaternion')
    const mid = new THREE.Quaternion().fromArray(spine.values, 15 * 4)
    expect(mid.angleTo(new THREE.Quaternion().fromArray(bend(0.6)))).toBeLessThan(1e-3)
    const hips = back.clip.tracks.find((t) => t.name === 'Hips.position')
    expect(hips.values[hips.values.length - 1]).toBeCloseTo(2, 4) // travels 2 forward (+Z)

    // and the app's own BVH reader accepts it with its rest pose
    const parsed = await parseBVH(fileOf('walk.bvh', text))
    expect(parsed.restPose.rotations).toHaveLength(4)
  })

  it('writes a saved body pose as a single frame', async () => {
    const rig = makeRig()
    const entry = { kind: 'body', name: 'Bow', data: { bones: { Spine: bend(0.8) }, rig: captureLibraryRig({ root: rig.root, bones: rig.bones }) } }
    const { text } = await files.entryToBVH(entry)
    expect(text).toMatch(/Frames: 1\n/)
  })

  it('says why something cannot be exported', () => {
    expect(files.exportability({ kind: 'hand', source: 'mine', data: { poses: {} } }).ok).toBe(false)
    expect(files.exportability({ kind: 'animation', source: 'mine', data: { clip: {} } }).reason).toMatch(/source rig/)
    expect(files.exportability({ kind: 'hand', data: { bvh: 'HIERARCHY' } }).ok).toBe(true)
    expect(files.exportability({ kind: 'body', source: 'preset', url: 'x' }).ok).toBe(true)
  })

  it('zips several entries with unique names, skipping what cannot be exported', async () => {
    const entries = [
      { kind: 'animation', name: 'Move', data: { bvh: 'HIERARCHY a' } },
      { kind: 'animation', name: 'Move', data: { bvh: 'HIERARCHY b' } },
      { kind: 'animation', name: 'Old', data: { clip: {} } },
    ]
    const { blob, count, skipped } = await files.entriesToBVHZip(entries)
    expect(count).toBe(2)
    expect(skipped).toBe(1)
    const bytes = new TextDecoder().decode(new Uint8Array(await blob.arrayBuffer()))
    expect(bytes).toContain('Move.bvh')
    expect(bytes).toContain('Move (2).bvh')
  })
})
