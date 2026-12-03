// @vitest-environment node
import { describe, expect, it } from 'vitest'
import * as THREE from 'three'
import { BVHLoader } from 'three/examples/jsm/loaders/BVHLoader.js'
import climb from '../poseLibrary/animation/action/corner_wall_climb.bvh?raw'

describe('corner wall climb preset', () => {
  it('finishes within four seconds and keeps its elbows flexed through the climb', () => {
    const { skeleton, clip } = new BVHLoader().parse(climb)
    expect(clip.duration).toBeLessThanOrEqual(4)

    const root = skeleton.getBoneByName('Hips')
    const mixer = new THREE.AnimationMixer(root)
    mixer.clipAction(clip).play()
    const straight = { Left: 0, Right: 0 }
    const samples = 100
    for (let i = 0; i < samples; i++) {
      mixer.setTime((clip.duration - 0.00001) * i / (samples - 1))
      root.updateMatrixWorld(true)
      for (const side of ['Left', 'Right']) {
        const [arm, elbow, hand] = ['Arm', 'ForeArm', 'Hand'].map((name) =>
          skeleton.getBoneByName(side + name).getWorldPosition(new THREE.Vector3()))
        const angle = arm.sub(elbow).angleTo(hand.sub(elbow))
        if (THREE.MathUtils.radToDeg(angle) > 165) straight[side]++
      }
    }
    expect(straight.Left).toBeLessThan(samples / 5)
    expect(straight.Right).toBeLessThan(samples / 5)
  })
})
