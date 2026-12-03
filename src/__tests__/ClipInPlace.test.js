import { describe, expect, it } from 'vitest'
import * as THREE from 'three'
import { stripHorizontalRootMotion } from '../three/clipInPlace.js'

// A character whose root's parent is turned (like a Blender or Mixamo armature), so a local axis is not the floor's up.
function setup(parentTurn) {
  const root = new THREE.Group()
  const armature = new THREE.Group()
  armature.quaternion.setFromEuler(parentTurn)
  const hips = new THREE.Bone(); hips.name = 'Hips'
  root.add(armature); armature.add(hips)
  root.updateMatrixWorld(true)
  return { root, armature, hips }
}
function clipOf(path) {
  const times = path.map((_, i) => i / 10)
  return new THREE.AnimationClip('walk', 1, [new THREE.VectorKeyframeTrack('Hips.position', times, path.flat())])
}
const worldPath = (clip, armature) => {
  const track = clip.tracks[0]
  return Array.from({ length: track.times.length }, (_, i) => new THREE.Vector3().fromArray(track.values, i * 3).applyQuaternion(armature.quaternion))
}

describe('stripHorizontalRootMotion', () => {
  it('keeps the bobbing and drops the travel when the parent is not turned', () => {
    const { root, armature } = setup(new THREE.Euler(0, 0, 0))
    const clip = clipOf([[0, 1, 0], [0.2, 1.1, 0.5], [0.4, 0.95, 1.0], [0.6, 1.05, 1.6]])
    stripHorizontalRootMotion(clip, root)
    const w = worldPath(clip, armature)
    w.forEach((p) => { expect(p.x).toBeCloseTo(0, 6); expect(p.z).toBeCloseTo(0, 6) })
    expect(w.map((p) => +p.y.toFixed(3))).toEqual([1, 1.1, 0.95, 1.05])
  })

  it('works in world space when the root bone lives in a turned parent (local Z is up)', () => {
    const { root, armature } = setup(new THREE.Euler(-Math.PI / 2, 0, 0)) // local +Z becomes world +Y... here local Y becomes world -Z
    const clip = clipOf([[0, 0, 1], [0.3, 0.5, 1.2], [0.6, 1.2, 0.9]])
    const before = worldPath(clipOf([[0, 0, 1], [0.3, 0.5, 1.2], [0.6, 1.2, 0.9]]), armature)
    stripHorizontalRootMotion(clip, root)
    const after = worldPath(clip, armature)
    after.forEach((p, i) => {
      expect(p.x).toBeCloseTo(after[0].x, 6)
      expect(p.z).toBeCloseTo(after[0].z, 6)
      expect(p.y - after[0].y).toBeCloseTo(before[i].y - before[0].y, 6) // the height change survives
    })
  })

  it('leaves clips without a root track, and a missing root, alone', () => {
    const { root } = setup(new THREE.Euler())
    const clip = new THREE.AnimationClip('x', 1, [new THREE.QuaternionKeyframeTrack('Hips.quaternion', [0, 1], [0, 0, 0, 1, 0, 0, 0, 1])])
    expect(stripHorizontalRootMotion(clip, root)).toBe(clip)
    expect(stripHorizontalRootMotion(clip, null)).toBe(clip)
  })
})
