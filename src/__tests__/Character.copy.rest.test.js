import { beforeEach, describe, expect, it } from 'vitest'
import * as THREE from 'three'
import { useStore } from '../store.js'
import { initObjects } from '../three/objects.js'
import { initPosing } from '../three/posing.js'
import { initMeshEdit } from '../three/meshedit.js'
import { getLibraryRig, initAnimation, prepareLibraryClip, setAnimationModel } from '../three/animation.js'
import { initDangle } from '../three/dangle.js'
import { initPartRig } from '../three/partRig.js'
import { __seedCharacterForTest, copyCharacterById, pasteCopiedCharacter } from '../three/scene.js'
import { libraryRigsMatch } from '../three/libraryRetarget.js'
import { clearUndoHistory } from '../three/undoHistory.js'

const scene = new THREE.Scene()
const camera = new THREE.PerspectiveCamera()
const renderer = { domElement: document.createElement('canvas') }
const controls = { enabled: true, locked: false }
const requestRender = () => {}

// Hips > Spine > Head with a twisted spine, so "rest" is not just identity everywhere.
function makeCharacter(name) {
  const root = new THREE.Group()
  root.name = name
  const hips = new THREE.Bone()
  hips.name = 'Hips'
  hips.position.set(0, 1, 0)
  const spine = new THREE.Bone()
  spine.name = 'Spine'
  spine.position.set(0, 0.4, 0)
  spine.quaternion.setFromAxisAngle(new THREE.Vector3(0, 1, 0), 0.6)
  const head = new THREE.Bone()
  head.name = 'Head'
  head.position.set(0, 0.4, 0)
  root.add(hips)
  hips.add(spine)
  spine.add(head)
  const bones = [hips, spine, head]
  const geometry = new THREE.BoxGeometry()
  const count = geometry.getAttribute('position').count
  geometry.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(new Uint16Array(count * 4), 4))
  const weights = new Float32Array(count * 4)
  for (let i = 0; i < count; i++) weights[i * 4] = 1
  geometry.setAttribute('skinWeight', new THREE.Float32BufferAttribute(weights, 4))
  const mesh = new THREE.SkinnedMesh(geometry, new THREE.MeshStandardMaterial())
  mesh.bind(new THREE.Skeleton(bones))
  root.add(mesh)
  root.updateMatrixWorld(true)
  return {
    root, bones, meshes: [mesh], skinnedMeshes: [mesh], skeleton: mesh.skeleton, clips: [],
    info: { name, clipNames: [], bones: bones.map((b) => ({ name: b.name })), meshes: [{ uuid: mesh.uuid, name: 'Body' }] },
  }
}

beforeEach(() => {
  initObjects({ scene, camera, renderer, controls, requestRender })
  initPosing({ scene, camera, renderer, controls, requestRender })
  initMeshEdit({ scene, camera, renderer, controls, requestRender })
  initAnimation({ requestRender, setContinuousRender: () => {} })
  initDangle({ requestRender })
  initPartRig({ requestRender })
  clearUndoHistory()
  useStore.setState({ characters: {}, characterOrder: [], activeCharacterId: null, sceneObjects: [], selectedObjectId: null, selectedObjectIds: [], mode: 'object' })
})

describe('copying a character that is posed', () => {
  it('still has the loaded rest pose as its animation rest, so saved library rigs match the copy', () => {
    const original = makeCharacter('Actor')
    __seedCharacterForTest('actor', original, scene)
    setAnimationModel(original, 'actor')
    const restRig = getLibraryRig()

    // Pose the original the way a playing or posed character would be when the user hits copy.
    original.bones[0].position.set(0.3, 0.8, -0.2)
    original.bones[1].quaternion.setFromAxisAngle(new THREE.Vector3(1, 0, 0), 1.1)
    original.bones[2].quaternion.setFromAxisAngle(new THREE.Vector3(0, 0, 1), -0.8)
    original.root.updateMatrixWorld(true)

    expect(copyCharacterById('actor')).toBe(true)
    const pasted = pasteCopiedCharacter()
    expect(pasted).toBeTruthy()

    // The copy is now the active character: its rest rig must be the original's rest rig, not the posed one.
    const copyRig = getLibraryRig()
    expect(libraryRigsMatch(restRig, copyRig)).toBe(true)

    // Taking the rig must not disturb the copy's current pose.
    const copyRoot = scene.children.find((child) => child.name === 'Actor Copy')
    const copyHips = copyRoot.getObjectByName('Hips')
    expect(copyHips.position.x).toBeCloseTo(0.3, 5)
  })

  it('applies a clip saved from the original to the copy without retargeting it', () => {
    const original = makeCharacter('Actor')
    __seedCharacterForTest('actor', original, scene)
    setAnimationModel(original, 'actor')
    const restRig = getLibraryRig()
    const clip = new THREE.AnimationClip('Nod', 1, [
      new THREE.QuaternionKeyframeTrack('Head.quaternion', [0, 1], [
        ...new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), 0.4).toArray(),
        ...new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), 0.9).toArray(),
      ]),
    ])
    original.bones[1].quaternion.setFromAxisAngle(new THREE.Vector3(1, 0, 0), 1.3) // posed when copied

    copyCharacterById('actor')
    pasteCopiedCharacter()
    const { retargeted } = prepareLibraryClip(clip.toJSON(), restRig)
    expect(retargeted).toBe(false)
  })
})
