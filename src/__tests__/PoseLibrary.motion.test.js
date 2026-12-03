// @vitest-environment node
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import * as THREE from 'three'
import { BVHLoader } from 'three/examples/jsm/loaders/BVHLoader.js'
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js'
import { retargetPreviewBVH } from '../three/posePreviewRetarget.js'
import slide from '../poseLibrary/animation/action/slide.bvh?raw'
import sneak from '../poseLibrary/animation/locomotion/sneak.bvh?raw'
import sprint from '../poseLibrary/animation/locomotion/sprint.bvh?raw'

function sourceClip(text) {
  const { skeleton, clip } = new BVHLoader().parse(text)
  const root = skeleton.getBoneByName('Hips')
  const mixer = new THREE.AnimationMixer(root)
  mixer.clipAction(clip).play()
  return {
    clip,
    frame(index) {
      mixer.setTime(Math.min(index * 0.033333, clip.duration - 0.00001))
      root.updateMatrixWorld(true)
    },
    position(name) {
      return skeleton.getBoneByName(name).getWorldPosition(new THREE.Vector3())
    },
  }
}

function elbowAngle(pose, side) {
  const arm = pose.position(`${side}Arm`)
  const elbow = pose.position(`${side}ForeArm`)
  const hand = pose.position(`${side}Hand`)
  return THREE.MathUtils.radToDeg(arm.sub(elbow).angleTo(hand.sub(elbow)))
}

describe('polished animation presets', () => {
  it('ends the slide with the character standing up', async () => {
    const file = fs.readFileSync('public/models/Base_rigged.glb')
    const gltf = await new GLTFLoader().parseAsync(
      file.buffer.slice(file.byteOffset, file.byteOffset + file.byteLength), '',
    )
    const root = gltf.scene
    const clip = await retargetPreviewBVH(slide, root, 'Slide')
    const mixer = new THREE.AnimationMixer(root)
    mixer.clipAction(clip).play()
    mixer.setTime(clip.duration - 0.00001)
    root.updateMatrixWorld(true)
    expect(root.getObjectByName('Head').getWorldPosition(new THREE.Vector3()).y).toBeGreaterThan(1.4)
  })

  it('leans the sneak forward while keeping the feet above the floor', () => {
    const pose = sourceClip(sneak)
    for (const frame of [0, 10, 20, 30]) {
      pose.frame(frame)
      const hips = pose.position('Hips')
      const head = pose.position('Head')
      expect(hips.y).toBeLessThan(0.75)
      expect(head.y - hips.y).toBeLessThan(0.4)
      expect(head.z - hips.z).toBeGreaterThan(0.25)
      expect(pose.position('LeftToeBase').y).toBeGreaterThan(0)
      expect(pose.position('RightToeBase').y).toBeGreaterThan(0)
    }
  })

  it('loops the sprint cleanly', () => {
    const run = sourceClip(sprint)
    for (const track of run.clip.tracks.filter((track) => track.name.endsWith('.quaternion'))) {
      const first = new THREE.Quaternion().fromArray(track.values, 0)
      const last = new THREE.Quaternion().fromArray(track.values, track.values.length - 4)
      expect(first.angleTo(last)).toBeLessThan(0.001)
    }
  })
})
