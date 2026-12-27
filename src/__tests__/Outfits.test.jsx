import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import React from 'react'
import * as THREE from 'three'
import OutfitPicker from '../panels/OutfitPicker.jsx'
import { initMeshEdit, setMeshEditModel } from '../three/meshedit.js'
import { clearHiddenTags, initialMeshOverrides, listOutfits, readOutfitTag } from '../three/outfits.js'
import { clearUndoHistory } from '../three/undoHistory.js'
import { performUndo } from '../three/undoPriority.js'
import { useStore } from '../store.js'
import ObjectsPanel from '../panels/ObjectsPanel.jsx'
import { objectMenu, partMenu } from '../panels/rowMenus.js'
import { getContextMenuItems, runContextMenuAction } from '../three/contextMenu.js'
import { __seedCharacterForTest, setActiveCharacter, storeMeshVisible } from '../three/scene.js'

const st = () => useStore.getState()
const root = new THREE.Group()
const meshes = {}
const PARTS = { Body: null, Shirt: ['Casual'], Shoes: ['Casual', 'School'], Blazer: ['School'], Plate: ['Armor'] }
let parts

beforeAll(() => {
  const scene = new THREE.Scene()
  initMeshEdit({
    scene, camera: new THREE.PerspectiveCamera(), renderer: { domElement: document.createElement('canvas') },
    controls: { enabled: true, locked: false }, requestRender: () => {},
    onVisibilityChange: (uuid, visible) => st().setMeshVisible(uuid, visible),
  })
  scene.add(root)
  for (const [name, outfits] of Object.entries(PARTS)) {
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshStandardMaterial())
    mesh.name = name
    if (outfits) mesh.userData.animareOutfits = outfits
    if (name === 'Blazer' || name === 'Plate') mesh.userData.animareHidden = true
    root.add((meshes[name] = mesh))
  }
  parts = Object.values(meshes).map((m) => ({ uuid: m.uuid, name: m.name, ...readOutfitTag(m) }))
  setMeshEditModel({ root, meshes: Object.values(meshes) })
})

beforeEach(() => {
  clearUndoHistory()
  const meshOverrides = initialMeshOverrides(parts)
  for (const m of Object.values(meshes)) m.visible = meshOverrides[m.uuid]?.visible !== false
  useStore.setState({ meshOverrides, mode: 'mesh' })
})
afterEach(cleanup)

const showing = () => Object.keys(meshes).filter((n) => meshes[n].visible)
const stored = () => Object.keys(meshes).filter((n) => st().meshOverrides[meshes[n].uuid]?.visible !== false)
const pick = (label) => fireEvent.change(screen.getByLabelText('Outfit'), { target: { value: label ? 'o:' + label : '' } })
const chosen = () => screen.getByLabelText('Outfit').selectedOptions[0].textContent.trim()

describe('Outfits', () => {
  it('starts in the outfit the file was wearing', () => {
    expect(showing()).toEqual(['Body', 'Shirt', 'Shoes'])
    render(<OutfitPicker parts={parts} />)
    expect(chosen()).toBe('Casual') // not School, though it shares the shoes
  })

  it('switches outfit, keeping the body and the shared shoes, and undoes in one step', () => {
    render(<OutfitPicker parts={parts} />)
    pick('School')
    expect(showing()).toEqual(['Body', 'Shoes', 'Blazer'])
    expect(stored()).toEqual(showing())
    expect(chosen()).toBe('School')
    performUndo(st())
    expect(showing()).toEqual(['Body', 'Shirt', 'Shoes'])
    expect(stored()).toEqual(showing())
  })

  it('can take everything off', () => {
    render(<OutfitPicker parts={parts} />)
    pick(null)
    expect(showing()).toEqual(['Body'])
    expect(chosen()).toBe('None')
  })

  it('says so when several outfits show', () => {
    useStore.setState({ meshOverrides: {} })
    render(<OutfitPicker parts={parts} />)
    expect(chosen()).toBe('Several at once')
  })

  it('is not there for a model without outfits', () => {
    const { container } = render(<OutfitPicker parts={[{ uuid: 'x', name: 'Body' }]} />)
    expect(container.innerHTML).toBe('')
  })

  it('an outfit with one piece hidden by hand is still the one worn', () => {
    const over = { ...st().meshOverrides, [meshes.Shoes.uuid]: { visible: false } }
    expect(listOutfits(parts, over).filter((o) => o.worn).map((o) => o.name)).toEqual(['Casual'])
  })

  it('reads the tag off the group of a garment with several materials, ignores bad ones, and drops the hidden flag', () => {
    const group = new THREE.Group()
    group.userData = { animareOutfits: ['School'], animareHidden: true }
    const half = new THREE.Mesh()
    group.add(half)
    expect(readOutfitTag(half)).toEqual({ outfits: ['School'], hidden: true })
    clearHiddenTags(group)
    expect(readOutfitTag(half)).toEqual({ outfits: ['School'] })
    const pivot = new THREE.Object3D() // Mesh mode's own wrapper
    pivot.userData.meshEditPivot = true
    group.add(pivot)
    pivot.add(half)
    expect(readOutfitTag(half)).toEqual({ outfits: ['School'] })
    group.userData.animareOutfits = 'School'
    expect(readOutfitTag(half)).toEqual({})
  })
})

describe('Outfits: quick access', () => {
  const flyout = (items) => items.find((i) => i.label === 'Outfit')
  const ticked = (item) => item.children.filter((c) => c.checked).map((c) => c.label)
  const HERO = { kind: 'objects', ids: ['hero'] }
  const hero = () => st().sceneObjects.find((o) => o.id === 'hero')
  let other

  beforeAll(() => {
    const seed = (id, r, list, info) => {
      const parsed = { root: r, meshes: list, skinnedMeshes: [], bones: [], clips: [], info: { name: id, bones: [], clipNames: [], meshes: info } }
      __seedCharacterForTest(id, parsed, new THREE.Scene())
    }
    seed('hero', root, Object.values(meshes), parts)
    other = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshStandardMaterial())
    const otherRoot = new THREE.Group()
    otherRoot.add(other)
    seed('other', otherRoot, [other], [{ uuid: other.uuid, name: 'Body' }])
  })
  beforeEach(() => {
    setActiveCharacter('hero')
    const meshOverrides = initialMeshOverrides(parts)
    for (const m of Object.values(meshes)) m.visible = meshOverrides[m.uuid]?.visible !== false
    useStore.setState({ meshOverrides, mode: 'object' })
    clearUndoHistory()
  })

  it('is in the right-click menu of the character, and works', () => {
    const item = flyout(getContextMenuItems(HERO))
    expect(item.value).toBe('Casual')
    expect(ticked(item)).toEqual(['Casual'])
    runContextMenuAction('outfit:School', HERO)
    expect(showing()).toEqual(['Body', 'Shoes', 'Blazer'])
    runContextMenuAction('outfit:', HERO)
    expect(ticked(flyout(getContextMenuItems(HERO)))).toEqual(['None'])
  })

  it('is in the right-click menu of a part in Mesh mode, and in the Parts list menu', () => {
    const target = { kind: 'meshes', uuids: [meshes.Body.uuid] }
    expect(flyout(getContextMenuItems(target)).value).toBe('Casual')
    const menu = partMenu(target.uuids, {})
    expect(flyout(menu.items).value).toBe('Casual')
    menu.run('outfit:Armor')
    expect(showing()).toEqual(['Body', 'Plate'])
  })

  it('is not offered for several objects at once, or a character without outfits', () => {
    expect(flyout(getContextMenuItems({ kind: 'objects', ids: ['hero', 'other'] }))).toBeUndefined()
    expect(flyout(getContextMenuItems({ kind: 'objects', ids: ['other'] }))).toBeUndefined()
  })

  it('has a dropdown in the Objects panel while the character is selected', () => {
    render(<ObjectsPanel />)
    expect(chosen()).toBe('Casual')
    pick('School')
    expect(showing()).toEqual(['Body', 'Shoes', 'Blazer'])
    expect(chosen()).toBe('School')
  })

  it('the Objects list menu changes a character that is not the active one', () => {
    setActiveCharacter('other')
    const menu = objectMenu([hero()], {})
    expect(flyout(menu.items).value).toBe('Casual')
    menu.run('outfit:School')
    expect(st().activeCharacterId).toBe('hero')
    expect(showing()).toEqual(['Body', 'Shoes', 'Blazer'])
    expect(stored()).toEqual(showing())
  })

  it('undoing after switching to another character is still noted with the one that wore it', () => {
    storeMeshVisible(meshes.Shirt.uuid, false)
    expect(st().meshOverrides[meshes.Shirt.uuid].visible).toBe(false)
    setActiveCharacter('other')
    storeMeshVisible(meshes.Shirt.uuid, true)
    expect(st().meshOverrides[meshes.Shirt.uuid]).toBeUndefined()
    expect(st().characters.hero.meshOverrides[meshes.Shirt.uuid].visible).toBe(true)
  })
})
