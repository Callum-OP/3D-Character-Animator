import { beforeAll, beforeEach, describe, expect, it } from 'vitest'
import * as THREE from 'three'
import { addObject, getAllRootsForExport, initObjects, setCharacterObject, setOnObjectVisibilityChange } from '../three/objects.js'
import { initMeshEdit, setMeshEditModel } from '../three/meshedit.js'
import { isolateItem, isolateTarget, toggleIsolate } from '../three/isolate.js'
import { performUndo } from '../three/undoPriority.js'
import { useStore } from '../store.js'

const st = () => useStore.getState()
const box = () => new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshStandardMaterial())
const hero = new THREE.Group()
const roots = {}
const ids = {}

beforeAll(() => {
  const scene = new THREE.Scene()
  const env = {
    scene, camera: new THREE.PerspectiveCamera(), renderer: { domElement: document.createElement('canvas') },
    controls: { enabled: true, locked: false }, requestRender: () => {},
  }
  initObjects(env)
  initMeshEdit(env)
  setOnObjectVisibilityChange((id, visible) => st().setObjectVisible(id, visible))
  scene.add(hero)
  setCharacterObject('hero', hero, 'Hero')
  for (const name of ['Sword', 'Crate']) {
    roots[name] = new THREE.Group()
    roots[name].add(box())
    ids[name] = addObject({ root: roots[name] }, name, 'glb', null).id
  }
  hero.add(roots.Sword) // held by the character
})

beforeEach(() => {
  for (const r of [hero, roots.Sword, roots.Crate]) r.visible = true
  useStore.setState({
    mode: 'object', meshOverrides: {}, loadNotice: null,
    sceneObjects: [
      { id: 'hero', name: 'Hero', isCharacter: true, visible: true },
      { id: ids.Sword, name: 'Sword', visible: true },
      { id: ids.Crate, name: 'Crate', visible: true },
    ],
  })
})

const select = (...list) => useStore.setState({ selectedObjectId: list.at(-1), selectedObjectIds: list })
const showing = () => [hero, roots.Sword, roots.Crate].map((r) => r.visible)
const stored = () => st().sceneObjects.map((o) => o.visible)

describe('Hide everything else — objects', () => {
  it('leaves only the selection, undoes in one step, and shows the rest when used again', () => {
    select('hero')
    expect(isolateItem(isolateTarget()).label).toBe('Hide everything else')
    toggleIsolate()
    expect(showing()).toEqual([true, false, false])
    expect(stored()).toEqual([true, false, false])
    performUndo(st())
    expect(showing()).toEqual([true, true, true])
    expect(stored()).toEqual([true, true, true])
    toggleIsolate()
    expect(isolateItem(isolateTarget()).label).toBe('Show everything else')
    toggleIsolate()
    expect(showing()).toEqual([true, true, true])
  })

  it('keeps a multi-selection, and shows a selected object that was hidden', () => {
    roots.Crate.visible = false
    st().setObjectVisible(ids.Crate, false)
    select('hero', ids.Crate)
    toggleIsolate()
    expect(showing()).toEqual([true, false, true])
  })

  it('does not hide the character holding the selection, and says why', () => {
    select(ids.Sword)
    toggleIsolate()
    expect(showing()).toEqual([true, true, false])
    expect(st().loadNotice).toMatch(/Hero stayed visible/)
  })

  it('offers nothing without a selection or with nothing else in the scene', () => {
    useStore.setState({ selectedObjectId: null, selectedObjectIds: [] })
    expect(isolateItem(isolateTarget())).toBeNull()
    expect(toggleIsolate()).toBeNull()
    select('hero')
    useStore.setState({ sceneObjects: st().sceneObjects.slice(0, 1) })
    expect(isolateItem(isolateTarget())).toBeNull()
  })
})

describe('Hide other parts — Mesh mode', () => {
  it('hides the other parts of that model only, skipping parts the Face Rigger hid', () => {
    const [body, hat, mouth] = [box(), box(), box()]
    hero.add(body, hat, mouth)
    mouth.visible = false
    mouth.userData.faceRigHidden = true
    setMeshEditModel({ meshes: [body, hat, mouth] })
    useStore.setState({
      mode: 'mesh', selectedMeshUuid: body.uuid, selectedMeshUuids: [body.uuid],
      modelInfo: { meshes: [body, hat, mouth].map((m) => ({ uuid: m.uuid, name: 'x' })) },
    })
    toggleIsolate()
    expect([body.visible, hat.visible, roots.Crate.children[0].visible]).toEqual([true, false, true])
    expect(st().meshOverrides[hat.uuid].visible).toBe(false)
    expect(isolateItem(isolateTarget()).label).toBe('Show other parts')
    toggleIsolate()
    expect([hat.visible, mouth.visible]).toEqual([true, false])
  })
})

describe('getAllRootsForExport', () => {
  it('counts a prop held by a hidden character as hidden', () => {
    const names = (opts) => getAllRootsForExport(opts).map((r) => r.name).sort()
    hero.visible = false
    expect(names()).toEqual(['Crate'])
    expect(names({ includeHidden: true })).toEqual(['Crate', 'Hero', 'Sword'])
  })
})
