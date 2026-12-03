import { describe, it, expect } from 'vitest'
import * as THREE from 'three'
import { blendTracks, mirrorRootContinuation } from '../three/clipTrackEdits.js'
import { keyBone, keyRoot, replaceFlags } from '../three/carryEdits.js'
import { initAnimation, setAnimationModel, mirrorSecondHalf, mirrorAndExtend, blendClipFrames, selectClip, scrub } from '../three/animation.js'

const rotZ = (angle) => new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), angle).toArray()

describe('blendTracks', () => {
  const poseTrack = () =>
    new THREE.QuaternionKeyframeTrack('Arm.quaternion', [0, 1, 2], [...rotZ(0), ...rotZ(1), ...rotZ(0)])
  const moveTrack = () => new THREE.VectorKeyframeTrack('Hips.position', [0, 1, 2], [0, 0, 0, 1, 0, 0, 3, 0, 0])

  it('adds frames to poses only, leaving movement tracks untouched', () => {
    const pose = poseTrack()
    const move = moveTrack()
    const { tracks, added } = blendTracks([pose, move], { pose: true, movement: false }, 1)
    expect(added).toBe(2)
    expect(tracks[0].times.length).toBe(5)
    expect(tracks[1]).toBe(move)
  })

  it('adds frames to movement only, including the character root', () => {
    const rootPos = new THREE.VectorKeyframeTrack('.position', [0, 1, 2], [0, 0, 0, 1, 0, 0, 3, 0, 0])
    const rootTurn = new THREE.QuaternionKeyframeTrack('.quaternion', [0, 1], [...rotZ(0), ...rotZ(1)])
    const pose = poseTrack()
    const { tracks } = blendTracks([pose, moveTrack(), rootPos, rootTurn], { pose: false, movement: true }, 2)
    expect(tracks[0]).toBe(pose)
    expect(tracks[1].times.length).toBe(7)
    expect(tracks[2].times.length).toBe(7)
    expect(tracks[3].times.length).toBe(4)
  })

  it('keeps the original keys and puts new ones on a curve through them', () => {
    const { tracks } = blendTracks([moveTrack()], { pose: false, movement: true }, 1)
    const [track] = tracks
    expect(Array.from(track.times)).toEqual([0, 0.5, 1, 1.5, 2])
    expect(track.values[6]).toBeCloseTo(1) // key at t=1 kept
    // Eases through the middle of the 1→3 stretch rather than the straight-line 2
    expect(track.values[9]).not.toBeCloseTo(2, 2)
  })
})

describe('replace edits forward', () => {
  const keys = [
    { time: 0, quat: rotZ(0), pos: [0, 0, 0] },
    { time: 1, quat: rotZ(0.5), pos: [1, 0, 0] },
    { time: 2, quat: rotZ(1), pos: [2, 0, 0] },
  ]

  it('overwrites later poses only', () => {
    const out = keyBone(keys, 0, rotZ(2), [5, 0, 0], false, replaceFlags(true, 'pose'))
    expect(out[1].quat).toEqual(rotZ(2))
    expect(out[2].quat).toEqual(rotZ(2))
    expect(out[1].pos).toEqual([1, 0, 0])
  })

  it('overwrites later movement only', () => {
    const out = keyBone(keys, 0, rotZ(2), [5, 0, 0], false, replaceFlags(true, 'movement'))
    expect(out[2].pos).toEqual([5, 0, 0])
    expect(out[2].quat).toEqual(rotZ(1))
  })

  it('replaces later character placement only when movement is in scope', () => {
    const root = [
      { time: 0, pos: [0, 0, 0], quat: [0, 0, 0, 1] },
      { time: 1, pos: [0, 0, 1], quat: [0, 0, 0, 1] },
    ]
    const key = { pos: [3, 0, 0], quat: rotZ(1) }
    expect(keyRoot(root, 0, key, replaceFlags(true, 'movement'))[1]).toMatchObject({ pos: [3, 0, 0], quat: rotZ(1) })
    expect(keyRoot(root, 0, key, replaceFlags(true, 'pose'))[1].pos).toEqual([0, 0, 1])
  })
})

describe('mirrorRootContinuation', () => {
  it('carries travel on from where the first part ended, flipped sideways', () => {
    const keys = [
      { time: 0, pos: [0, 0, 0], quat: [0, 0, 0, 1] },
      { time: 1, pos: [0.5, 0, 2], quat: [0, 0, 0, 1] },
    ]
    const [next] = mirrorRootContinuation(keys)
    expect(next.time).toBeCloseTo(2)
    expect(next.pos[0]).toBeCloseTo(0.5 - 0.5)
    expect(next.pos[2]).toBeCloseTo(4)
  })
})

function buildModel() {
  const root = new THREE.Group()
  const hips = new THREE.Bone()
  hips.name = 'Hips'
  const left = new THREE.Bone()
  left.name = 'LeftArm'
  const right = new THREE.Bone()
  right.name = 'RightArm'
  hips.add(left)
  hips.add(right)
  root.add(hips)
  const bones = [hips, left, right]
  const mesh = new THREE.SkinnedMesh(new THREE.BufferGeometry(), new THREE.MeshBasicMaterial())
  mesh.bind(new THREE.Skeleton(bones))
  root.add(mesh)
  const leftTrack = new THREE.QuaternionKeyframeTrack('LeftArm.quaternion', [0, 1, 2], [...rotZ(0), ...rotZ(-1), ...rotZ(0)])
  const clip = new THREE.AnimationClip('Wave', 2, [leftTrack])
  return { root, bones, skinnedMeshes: [mesh], meshes: [], skeleton: mesh.skeleton, clips: [clip], info: {} }
}

describe('clip tools on a model', () => {
  const setup = (id) => {
    initAnimation({ requestRender: () => {}, suspendPosing: () => {}, resumePosing: () => {}, onTime: () => {}, setContinuousRender: () => {}, onEnded: () => {} })
    setAnimationModel(buildModel(), id)
  }

  it('mirror second half keeps the length; mirror and extend doubles it', () => {
    setup('clip-edit-a')
    expect(mirrorSecondHalf('Wave', 24)).toBe('Wave (second half mirrored)')
    expect(mirrorAndExtend('Wave', 24)).toBe('Wave (mirror extended)')
  })

  it.each([
    ['upper', true], ['lower', true], ['upper', false], ['lower', false],
  ])('mirrors only the %s body when %s is the second-half operation', (region, half) => {
    initAnimation({ requestRender: () => {}, suspendPosing: () => {}, resumePosing: () => {}, onTime: () => {}, setContinuousRender: () => {}, onEnded: () => {} })
    const model = buildModel()
    const hips = model.bones[0]
    const leftLeg = new THREE.Bone()
    const rightLeg = new THREE.Bone()
    leftLeg.name = 'LeftUpLeg'
    rightLeg.name = 'RightUpLeg'
    hips.add(leftLeg, rightLeg)
    model.bones.push(leftLeg, rightLeg)
    model.clips[0].tracks[0] = new THREE.QuaternionKeyframeTrack('LeftArm.quaternion', [0, 1, 2], [...rotZ(0), ...rotZ(-1), ...rotZ(-0.3)])
    model.clips[0].tracks.push(new THREE.QuaternionKeyframeTrack('LeftUpLeg.quaternion', [0, 1, 2], [...rotZ(0), ...rotZ(-0.8), ...rotZ(0.6)]))
    model.clips[0].tracks.push(new THREE.VectorKeyframeTrack('Hips.position', [0, 2], [0, 0, 0, 2, 0, 0]))
    model.clips[0].tracks.push(new THREE.VectorKeyframeTrack('.position', [0, 2], [0, 0, 0, 2, 0, 0]))
    setAnimationModel(model, `continuation-${region}-${half}`)

    const name = half ? mirrorSecondHalf('Wave', 24, region) : mirrorAndExtend('Wave', 24, region)
    expect(name).toContain(`${region} body`)
    expect(selectClip(name, { loop: false, speed: 1 }, {})).toBe(half ? 2 : 4)
    scrub(half ? 1.5 : 2.5)
    const leftArm = model.bones[1]
    const rightArm = model.bones[2]
    const leftArmAngle = half ? -0.65 : -0.5
    const leftLegAngle = half ? -0.1 : -0.4
    expect(leftArm.quaternion.z).toBeCloseTo(Math.sin((region === 'upper' ? 0 : leftArmAngle) / 2), 3)
    expect(rightArm.quaternion.z).toBeCloseTo(Math.sin((region === 'upper' ? 0.5 : 0) / 2), 3)
    expect(leftLeg.quaternion.z).toBeCloseTo(Math.sin((region === 'lower' ? 0 : leftLegAngle) / 2), 3)
    expect(rightLeg.quaternion.z).toBeCloseTo(Math.sin((region === 'lower' ? 0.4 : 0) / 2), 3)
    expect(hips.position.x).toBeCloseTo(half ? 1.5 : 2.5)
    expect(model.root.position.x).toBeCloseTo(half ? 1.5 : 2.5)
  })

  it('blend creates a new clip with extra keys, or reports nothing to blend', () => {
    setup('clip-edit-b')
    const res = blendClipFrames('Wave', { pose: true, movement: false }, 1)
    expect(res.name).toBe('Wave (poses blended)')
    expect(res.added).toBe(2)
    expect(blendClipFrames('Wave', { pose: false, movement: true }, 1)).toEqual({ name: null, added: 0 })
    expect(blendClipFrames('Nope', { pose: true, movement: true }, 1)).toBeNull()
  })
})
