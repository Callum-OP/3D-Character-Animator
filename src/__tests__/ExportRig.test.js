import { describe, it, expect } from 'vitest'
import * as THREE from 'three'
import { initAnimation, setAnimationModel, sampleCharacterAnimation, getCharacterClips } from '../three/animation.js'
import { buildCleanRig, createTrackBuilder, endsWhereItStarts, useStandardMaterials } from '../three/exportRig.js'
import { animationRefs, awkwardCharacter, worldVertices } from './helpers/fbxRig.js'

const FPS = 10
const spec = (extra) => ({ source: 'clip', clipName: 'Walk', animData: { tracks: {} }, ...extra })

function setUp() {
  const model = awkwardCharacter()
  initAnimation(animationRefs)
  setAnimationModel(model, 'hero')
  return model
}

function exportCopy(model, sample) {
  const rig = buildCleanRig(model.root, { rest: model.__animRest })
  rig.root.position.fromArray(sample.home.pos)
  rig.root.quaternion.fromArray(sample.home.quat)
  const builder = createTrackBuilder(FPS)
  builder.add(rig, sample)
  const out = builder.finish(rig.root)
  rig.root.updateMatrixWorld(true)
  return { rig, ...out }
}

function expectClose(a, b, digits = 3) {
  expect(a.length).toBe(b.length)
  a.forEach((v, i) => v.forEach((x, c) => expect(x).toBeCloseTo(b[i][c], digits)))
}

describe('sampling and rebuilding a character for FBX', () => {
  it('plays exactly like the original, on a rig whose bones all have scale 1', () => {
    const model = setUp()
    const sample = sampleCharacterAnimation('hero', spec(), FPS)
    expect(sample.frames).toBe(11)
    const { rig, clip, frames } = exportCopy(model, sample)
    expect(frames).toBe(11)
    rig.root.traverse((n) => {
      if (n.isBone) expect(n.scale.toArray().every((s) => Math.abs(s - 1) < 1e-6)).toBe(true)
    })

    const theirs = new THREE.AnimationMixer(model.root)
    theirs.clipAction(model.clips[0]).setLoop(THREE.LoopOnce).play()
    const ours = new THREE.AnimationMixer(rig.root)
    ours.clipAction(clip).setLoop(THREE.LoopOnce).play()
    for (const t of [0, 0.3, 0.7, 0.9]) {
      theirs.setTime(t)
      ours.setTime(t)
      model.root.updateMatrixWorld(true)
      rig.root.updateMatrixWorld(true)
      const body = rig.map.get(model.mesh)
      model.skeleton.update()
      body.skeleton.update()
      expectClose(worldVertices(body), worldVertices(model.mesh))
      expectClose(worldVertices(rig.map.get(model.hat)), worldVertices(model.hat))
    }
  })

  it('leaves the live character as it was', () => {
    const model = setUp()
    model.bones[1].rotation.x = 1.1
    model.mesh.morphTargetInfluences[0] = 0.4
    model.root.updateMatrixWorld(true)
    const before = worldVertices(model.mesh)
    exportCopy(model, sampleCharacterAnimation('hero', spec(), FPS))
    expectClose(worldVertices(model.mesh), before, 6)
    expect(model.mesh.morphTargetInfluences).toEqual([0.4])
  })

  it('puts keyed travel on the hips and keeps the character object still', () => {
    const model = setUp()
    const home = model.root.position.toArray()
    const quat = model.root.quaternion.toArray()
    const animData = {
      tracks: {},
      root: [{ time: 0, pos: home, quat }, { time: 1, pos: [home[0] + 3, 0, home[2]], quat }],
    }
    const sample = sampleCharacterAnimation('hero', { source: 'edit', animData, duration: 1 }, FPS)
    const { rig, clip } = exportCopy(model, sample)
    expect(clip.tracks.map((t) => t.name)).toEqual([`${rig.map.get(model.bones[0]).uuid}.position`])
    const mixer = new THREE.AnimationMixer(rig.root)
    mixer.clipAction(clip).setLoop(THREE.LoopOnce).play()
    const x = () => rig.map.get(model.bones[0]).getWorldPosition(new THREE.Vector3()).x
    mixer.setTime(0)
    const start = x()
    mixer.setTime(0.99)
    expect(x() - start).toBeCloseTo(2.97, 2)
  })

  it('lays clips end to end', () => {
    const model = setUp()
    const sample = sampleCharacterAnimation('hero', spec(), FPS)
    const rig = buildCleanRig(model.root, { rest: model.__animRest })
    const builder = createTrackBuilder(FPS)
    builder.add(rig, sample, 0)
    builder.add(rig, sample, 11)
    const { clip, frames } = builder.finish(rig.root)
    expect(frames).toBe(22)
    expect(clip.tracks[0].times).toHaveLength(22)
    expect(clip.tracks[0].times[11]).toBeCloseTo(1.1)
  })

  it('reports shape-key animation whose mesh was merged away', () => {
    const model = setUp()
    const rig = buildCleanRig(model.root, { rest: model.__animRest })
    const builder = createTrackBuilder(FPS)
    builder.add(rig, sampleCharacterAnimation('hero', spec(), FPS))
    rig.map.get(model.mesh).removeFromParent()
    expect(builder.finish(rig.root).lostMorphs).toBe(1)
  })

  it('knows a repeating clip from one that ends elsewhere', () => {
    const model = setUp()
    // Hips turn and travel, chest returns to its start: relative to the hips, this one repeats.
    expect(endsWhereItStarts(sampleCharacterAnimation('hero', spec(), FPS))).toBe(true)
    model.clips[0].tracks[1].values.set([0.7071, 0, 0, 0.7071], 8)
    expect(endsWhereItStarts(sampleCharacterAnimation('hero', spec(), FPS))).toBe(false)
  })

  it('lists clips, and returns nothing for a missing one', () => {
    setUp()
    expect(getCharacterClips('hero')).toEqual([{ name: 'Walk', duration: 1, inPlace: false }])
    expect(sampleCharacterAnimation('hero', spec({ clipName: 'Nope' }), FPS)).toBe(null)
    expect(sampleCharacterAnimation('nobody', spec(), FPS)).toBe(null)
  })

  it('swaps unlit materials for standard ones without touching the live ones', () => {
    const model = setUp()
    const copy = model.root.clone()
    useStandardMaterials(copy)
    const hat = copy.getObjectByName('Hat')
    expect(hat.material.isMeshStandardMaterial).toBe(true)
    expect(hat.material.color.getHex()).toBe(0xff0000)
    expect(model.hat.material.isMeshBasicMaterial).toBe(true)
  })
})
