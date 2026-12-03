import { describe, expect, it } from 'vitest'
import * as THREE from 'three'
import {
  exportAnimationBVH, exportClipJSON, groundAnimationCharacters, groundClip, importClipJSON, initAnimation,
  getImportedClipsData, restoreImportedClips, scrub, selectClip, setAnimationModel, stop, updateAnimation, play,
} from '../three/animation.js'

function setup() {
  const parent = new THREE.Group()
  parent.rotation.z = Math.PI / 2
  parent.scale.set(2, 3, 1)
  const root = new THREE.Group()
  parent.add(root)
  const bone = new THREE.Bone()
  bone.name = 'Hips'
  root.add(bone)
  const geometry = new THREE.BufferGeometry()
  geometry.setAttribute('position', new THREE.Float32BufferAttribute([0, -1, 0, 1, 0, 0], 3))
  geometry.setAttribute('skinIndex', new THREE.Uint16BufferAttribute([0, 0, 0, 0, 0, 0, 0, 0], 4))
  geometry.setAttribute('skinWeight', new THREE.Float32BufferAttribute([1, 0, 0, 0, 1, 0, 0, 0], 4))
  const mesh = new THREE.SkinnedMesh(geometry, new THREE.MeshBasicMaterial())
  root.add(mesh)
  parent.updateMatrixWorld(true)
  mesh.bind(new THREE.Skeleton([bone]))
  const q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), Math.PI)
  const clip = new THREE.AnimationClip('Walk', 1, [
    new THREE.QuaternionKeyframeTrack('Hips.quaternion', [0, 1], [0, 0, 0, 1, ...q.toArray()]),
    new THREE.VectorKeyframeTrack('.position', [0, 1], [0, 0, 0, 2, 0, 0]),
  ])
  const model = { root, bones: [bone], meshes: [mesh], skinnedMeshes: [mesh], clips: [clip] }
  initAnimation({ requestRender() {}, suspendPosing() {}, resumePosing() {}, onTime() {}, setContinuousRender() {}, onEnded() {} })
  setAnimationModel(model, 'ground-test')
  return model
}

function lowest(model) {
  if (model.root.parent) model.root.parent.updateWorldMatrix(true, false)
  model.root.updateMatrixWorld(true)
  const mesh = model.meshes[0]
  const p = new THREE.Vector3()
  return Math.min(...Array.from({ length: mesh.geometry.attributes.position.count }, (_, i) =>
    mesh.getVertexPosition(i, p).applyMatrix4(mesh.matrixWorld).y))
}

describe('ground clip', () => {
  it('grounds the animated skinned mesh continuously, including between frames and through root travel', () => {
    const model = setup()
    const name = groundClip('Walk', 0)
    expect(name).toBe('Walk (grounded)')
    selectClip(name, { loop: false })
    for (const t of [0, 0.13, 0.5, 0.91, 1, 0.13]) {
      scrub(t)
      expect(lowest(model)).toBeCloseTo(0, 5)
    }
    play()
    updateAnimation(0.37)
    groundAnimationCharacters()
    expect(lowest(model)).toBeCloseTo(0, 5)
    stop()
    selectClip('Walk', { loop: false })
    scrub(1)
    expect(Math.abs(lowest(model))).toBeGreaterThan(0.1)
  })

  it('keeps grounding in saved clips and bakes it into BVH export', () => {
    const model = setup()
    const name = groundClip('Walk', 0)
    const json = exportClipJSON(name)
    expect(json.groundY).toBe(0)
    const restored = importClipJSON(json)
    selectClip(restored, { loop: false })
    scrub(0.37)
    expect(lowest(model)).toBeCloseTo(0, 5)
    const rootHeights = [0, 0.5, 1].map((time) => {
      scrub(time)
      return model.bones[0].getWorldPosition(new THREE.Vector3()).y
    })
    scrub(0.37)
    const bvh = exportAnimationBVH({ root: [] }, 2, 1, restored, 'clip')
    const frames = bvh.split('Frame Time:')[1].trim().split('\n').slice(1, 4)
    expect(frames).toHaveLength(3)
    frames.forEach((line, i) => expect(Number(line.split(' ')[1])).toBeCloseTo(rootHeights[i], 5))
    expect(lowest(model)).toBeCloseTo(0, 5)
  })

  it('reports when there is no visible geometry', () => {
    const model = setup()
    model.meshes[0].visible = false
    expect(() => groundClip('Walk', 0)).toThrow('no visible mesh vertices')
  })

  it('restores grounding from a project and handles clips without root position tracks', () => {
    let model = setup()
    model.clips[0].tracks = model.clips[0].tracks.filter((track) => track.name !== '.position')
    const name = groundClip('Walk', 0)
    const saved = getImportedClipsData('ground-test')
    model = setup()
    restoreImportedClips('ground-test', saved)
    selectClip(name, { loop: false })
    for (const t of [0.2, 0.8, 0.2, 0.8]) {
      scrub(t)
      expect(lowest(model)).toBeCloseTo(0, 5)
    }
    stop()
    expect(model.root.position.length()).toBeCloseTo(0, 5)
  })
})
