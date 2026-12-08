import { describe, it, expect, vi, beforeEach } from 'vitest'
import * as THREE from 'three'

const cameraSpy = vi.hoisted(() => ({ sample: vi.fn() }))
vi.mock('../three/cameras.js', () => ({
  sampleCameraTracks: (tracks, t) => cameraSpy.sample(tracks, t),
  getCamerasPlaybackSnapshot: () => [],
  applyCamerasPlaybackSnapshot: () => {},
}))

import { initAnimation, setAnimationModel, setActiveAnimationCharacter, selectClip, play, updateAnimation } from '../three/animation.js'

// Regression: camera keys are stored per character, but during Play all only the SELECTED character's camera
// keys were sampled. A project reopened with a different character selected (e.g. "City Cafe": keys on the
// first Y Bot, the second one active) played every character but left the camera frozen.
function buildFakeModel() {
  const root = new THREE.Group()
  const hips = new THREE.Bone()
  hips.name = 'Hips'
  root.add(hips)
  const skinnedMesh = new THREE.SkinnedMesh(new THREE.BufferGeometry(), new THREE.MeshBasicMaterial())
  skinnedMesh.bind(new THREE.Skeleton([hips]))
  root.add(skinnedMesh)
  const track = new THREE.QuaternionKeyframeTrack('Hips.quaternion', [0, 1], [0, 0, 0, 1, 0, 0.3826834, 0, 0.9238795])
  return { root, bones: [hips], skinnedMeshes: [skinnedMesh], meshes: [], skeleton: null, clips: [new THREE.AnimationClip('Walk', 1, [track])], info: {} }
}

const emptyAnim = () => ({ tracks: {}, root: [], meshes: {}, cameras: {}, cuts: [], morphs: {}, lights: {} })
const cameraKeys = (x) => ({ 'Camera 1': [{ time: 0, pos: [x, 0, 0], quat: [0, 0, 0, 1] }, { time: 1, pos: [x + 1, 0, 0], quat: [0, 0, 0, 1] }] })

function startCharacter(id, animData) {
  setAnimationModel(buildFakeModel(), id)
  setActiveAnimationCharacter(id)
  selectClip('Walk', { loop: true }, animData)
  play()
}

describe('camera keys during multi-character playback', () => {
  beforeEach(() => {
    cameraSpy.sample.mockReset()
    initAnimation({
      requestRender: () => {}, setContinuousRender: () => {}, getObjectByUuid: () => null,
      suspendPosing: () => {}, resumePosing: () => {}, onTime: () => {},
    })
  })

  it('plays camera keys saved on a character that is not selected', () => {
    startCharacter('keyed', { ...emptyAnim(), cameras: cameraKeys(5) })
    startCharacter('selected', emptyAnim())
    setActiveAnimationCharacter('selected')

    updateAnimation(0.5)

    expect(cameraSpy.sample).toHaveBeenCalledTimes(1)
    expect(cameraSpy.sample.mock.calls[0][0]['Camera 1'][0].pos[0]).toBe(5)
  })

  it('still lets the selected character drive the camera when it has its own keys', () => {
    startCharacter('other', { ...emptyAnim(), cameras: cameraKeys(5) })
    startCharacter('selected', { ...emptyAnim(), cameras: cameraKeys(20) })
    setActiveAnimationCharacter('selected')

    updateAnimation(0.5)

    expect(cameraSpy.sample).toHaveBeenCalledTimes(1)
    expect(cameraSpy.sample.mock.calls[0][0]['Camera 1'][0].pos[0]).toBe(20)
  })
})
