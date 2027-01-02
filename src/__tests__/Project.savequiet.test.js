import { afterEach, describe, expect, it } from 'vitest'
import * as THREE from 'three'
import { initObjects } from '../three/objects.js'
import { getPose, initPosing } from '../three/posing.js'
import { initMeshEdit } from '../three/meshedit.js'
import { initAnimation } from '../three/animation.js'
import { __seedCharacterForTest, __setViewCameraRefsForTest, clearProjectScene, getProjectData, setActiveCharacter } from '../three/scene.js'
import { useStore } from '../store.js'

function character(name, angle) {
  const root = new THREE.Group()
  const bones = ['Hips', 'Spine', 'LeftArm'].map((n) => Object.assign(new THREE.Bone(), { name: n }))
  root.add(bones[0])
  bones[0].add(bones[1])
  bones[1].add(bones[2])
  const model = {
    root, bones, meshes: [], skinnedMeshes: [], clips: [], file: new File([name], name + '.glb'),
    info: { name, bones: bones.map((b) => ({ name: b.name })), meshes: [], clipNames: [] },
  }
  model.turn = () => bones[2].rotation.set(0, 0, angle)
  return model
}

afterEach(() => clearProjectScene())

// Crash recovery gathers the whole project while someone is working: it must not touch what they are doing.
describe('gathering the project', () => {
  it('reads every character without selecting or switching anything', () => {
    const scene = new THREE.Scene()
    const camera = new THREE.PerspectiveCamera()
    const controls = { enabled: true, locked: false, target: new THREE.Vector3(), update: () => {} }
    const refs = { scene, camera, controls, renderer: { domElement: document.createElement('canvas') }, requestRender: () => {} }
    initObjects(refs)
    initPosing(refs)
    initMeshEdit(refs)
    initAnimation({ requestRender: () => {}, suspendPosing: () => {}, resumePosing: () => {}, onTime: () => {} })
    __setViewCameraRefsForTest(camera, controls)
    const models = { a: character('A', 0.5), b: character('B', -0.25) }
    for (const [id, model] of Object.entries(models)) {
      __seedCharacterForTest(id, model, scene)
      setActiveCharacter(id, model, { isNewLoad: true })
      model.turn()
      useStore.setState({ dangleEnabled: id === 'a' })
    }
    const poses = {}
    for (const id of ['a', 'b']) {
      setActiveCharacter(id)
      poses[id] = getPose()
    }
    setActiveCharacter('a')
    useStore.getState().setSelectedObjectId(null)
    const before = useStore.getState()
    let changes = 0
    const stop = useStore.subscribe(() => changes++)
    const data = getProjectData()
    stop()
    expect(changes).toBe(0)
    expect(useStore.getState()).toBe(before)
    const by = Object.fromEntries(data.characters.map((c) => [c.id, c]))
    expect(by.a.pose).toEqual(poses.a)
    expect(by.b.pose).toEqual(poses.b)
    expect(by.a.pose).not.toEqual(by.b.pose)
    expect([by.a.dangleEnabled, by.b.dangleEnabled]).toEqual([true, false])
    expect([by.a.isActive, by.b.isActive]).toEqual([true, false])
  })
})
