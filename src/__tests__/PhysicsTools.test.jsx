import { describe, it, expect, beforeEach } from 'vitest'
import { act, render, screen, fireEvent } from '@testing-library/react'
import * as THREE from 'three'
import { useStore } from '../store.js'
import {
  addObject, copyObject, getAllRootsForExport, getDebrisEntries, getObjectAnimationDuration, getObjectRootById,
  getObjectsForSave, initObjects, pasteObject, setObjectDebris, undo as undoObjects,
} from '../three/objects.js'
import { getAllTimelineDuration, removeObjectById } from '../three/scene.js'
import { undo as undoKeys } from '../three/keyframeHistory.js'
import { isBlastHidden, normalizeDebris, remapDebris, updateDebris } from '../three/debris.js'
import { putTogether, ragdollObjects } from '../three/physicsTools.js'
import { evaluateParticles, normalizeParticles, STRIDE } from '../three/particleMath.js'
import { addReadySlice, getSlices } from '../three/sliceTool.js'
import { ExplodeSection, ObjectRagdoll, SliceSection } from '../panels/PhysicsSection.jsx'
import AnimationPanel from '../panels/AnimationPanel.jsx'

let scene
function prop(name, w, h, d, x = 0) {
  const root = new THREE.Group()
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(w, h, d).translate(0, h / 2, 0), new THREE.MeshStandardMaterial())
  root.add(mesh)
  root.position.x = x
  const meta = addObject({ root, meshes: [mesh] }, name, 'glb', new File(['x'], `${name}.glb`))
  useStore.getState().addSceneObject(meta)
  return meta
}
const chunk = (i) => { const g = new THREE.Group(); g.name = `chunk_${i}`; g.add(new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshStandardMaterial())); return g }
const keysOf = (meta) => useStore.getState().objectAnimData[meta.animationKey]

beforeEach(() => {
  for (const o of useStore.getState().sceneObjects) removeObjectById(o.id, false)
  useStore.setState({ objectAnimData: {}, objectAnimDuration: 2, objectAnimTime: 0, globalTime: 0, currentTime: 0, objectAnimPlaying: false })
  scene = new THREE.Scene()
  initObjects({ scene, camera: new THREE.PerspectiveCamera(), renderer: { domElement: document.createElement('canvas') }, controls: { enabled: true }, requestRender() {}, setContinuousRender() {} })
})

describe('object ragdoll', () => {
  it('topples an object onto its side as movement keys, in one undo step', () => {
    const shelf = prop('Shelf', 0.4, 1.6, 0.4)
    expect(ragdollObjects([shelf.id], { push: 0.6 }).ok).toBe(true)
    const keys = keysOf(shelf)
    expect(keys[0].time).toBe(0)
    expect(keys[0].position).toEqual([0, 0, 0])
    const up = new THREE.Vector3(0, 1, 0).applyQuaternion(new THREE.Quaternion(...keys.at(-1).quaternion))
    expect(Math.abs(up.y)).toBeLessThan(0.1)
    expect(getObjectAnimationDuration()).toBeGreaterThanOrEqual(keys.at(-1).time)
    undoKeys()
    expect(keysOf(shelf)).toBeUndefined()
    expect(useStore.getState().objectAnimDuration).toBe(2)
  })

  it('stops against another object, and keeps the keys from before the fall', () => {
    const table = prop('Table', 1, 0.5, 1)
    const ball = prop('Crate', 0.3, 0.3, 0.3)
    getObjectRootById(ball.id).position.y = 2
    const early = { time: 0, position: [0, 3, 0], quaternion: [0, 0, 0, 1], scale: [1, 1, 1] }
    useStore.setState({ objectAnimData: { [ball.animationKey]: [early, { ...early, time: 1.8 }] }, objectAnimTime: 1 })
    ragdollObjects([ball.id], { push: 0 })
    const keys = keysOf(ball)
    expect(keys[0]).toBe(early)
    expect(keys[1]).toMatchObject({ time: 1, position: [0, 2, 0] })
    expect(keys.at(-1).position[1]).toBeCloseTo(0.5, 1)
    expect(keysOf(table)).toBeUndefined()
  })

  it('has its controls in a panel, and says when nothing can fall', () => {
    const box = prop('Box', 0.3, 1, 0.3)
    render(<><ObjectRagdoll id={box.id} /><ExplodeSection id={box.id} /></>)
    expect(screen.getByRole('button', { name: /Explode/ })).toBeTruthy()
    expect(screen.getByLabelText(/Explosion effects/).checked).toBe(true)
    fireEvent.click(screen.getByRole('button', { name: /Ragdoll/ }))
    expect(screen.getByRole('status').textContent).toMatch(/Box fell/)
    expect(ragdollObjects([]).ok).toBe(false)
  })
})

describe('the object tools in the Animate panel', () => {
  it('fold away, open one at a time, and stay open when the panel is rebuilt', () => {
    const box = prop('Box', 0.3, 1, 0.3)
    useStore.setState({ modelInfo: null, selectedObjectId: box.id, selectedObjectIds: [box.id] })
    const { unmount } = render(<AnimationPanel />)
    expect(screen.getByRole('button', { name: /Key selected object/ })).toBeTruthy() // the basics are never folded away
    expect(screen.queryByRole('button', { name: /💥 Explode/ })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Pick up / release' }))
    expect(screen.getByLabelText(/^Pick up at/)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Ragdoll, slice and explode' }))
    expect(screen.queryByLabelText(/^Pick up at/)).toBeNull()
    expect(screen.getByRole('button', { name: /💥 Explode/ })).toBeTruthy()
    unmount()
    render(<AnimationPanel />)
    expect(screen.getByRole('button', { name: /💥 Explode/ })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Speed' }))
    expect(screen.getByText(/Key the object in two places/)).toBeTruthy()
  })
})

describe('the pieces of an explosion', () => {
  const debris = (key) => ({ start: 1, fps: 30, end: 4, tracks: [{ p: [0, 1, 0, 0, 2, 0], q: [0, 0, 0, 1, 0, 0, 0, 1] }], hides: { objects: [key], characters: [] } })
  const show = (time) => updateDebris(getDebrisEntries(), time, {
    rootOfObject: (key) => getObjectRootById(useStore.getState().sceneObjects.find((o) => o.animationKey === key)?.id), rootOfCharacter: () => null,
  })
  function pair() {
    const original = prop('Crate', 1, 1, 1)
    const root = new THREE.Group()
    root.add(chunk(0))
    const pieces = addObject({ root, meshes: [root.children[0].children[0]] }, 'Crate pieces', 'glb', new File(['x'], 'p.glb'))
    useStore.getState().addSceneObject({ ...pieces, debris: setObjectDebris(pieces.id, debris(original.animationKey)) })
    return { original: getObjectRootById(original.id), pieces: root, id: pieces.id, key: original.animationKey }
  }

  it('swaps the original for its pieces after the blast and back, without touching visible', () => {
    const { original, pieces, id } = pair()
    show(1)
    expect([isBlastHidden(original), isBlastHidden(pieces)]).toEqual([false, true])
    expect(getAllRootsForExport({ includeHidden: true }).map((r) => r.root)).toEqual([original])
    show(1 + 1 / 60)
    expect([isBlastHidden(original), isBlastHidden(pieces)]).toEqual([true, false])
    expect(original.children[0].layers.mask).toBe(0)
    expect(pieces.children[0].position.y).toBeCloseTo(1.5)
    expect(getAllRootsForExport().map((r) => r.root)).toEqual([pieces])
    expect([original.visible, pieces.visible]).toEqual([true, true])
    show(0)
    expect(original.children[0].layers.mask).toBe(1)
    show(2)
    removeObjectById(id, false)
    show(2)
    expect(original.children[0].layers.mask).toBe(1)
  })

  it('Clear slices also takes away the pieces of a slice, and one undo brings them back', () => {
    const { original, id, key } = pair()
    const item = useStore.getState().sceneObjects.find((o) => o.animationKey === key)
    addReadySlice(item.id, 'level') // while it is still whole
    const mark = (by) => useStore.setState((s) => ({ sceneObjects: s.sceneObjects.map((o) => (o.id === id ? { ...o, debris: { ...o.debris, by } } : o)) }))
    show(2)
    expect(isBlastHidden(original)).toBe(true)
    mark('explode')
    expect(putTogether(item.id, 'slice')).toBe(false)
    mark('slice')
    render(<SliceSection id={item.id} />)
    expect(screen.getByRole('button', { name: /Put back together/ })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Clear slices' }))
    expect(getSlices(item.id)).toHaveLength(0)
    expect(getObjectRootById(id)).toBeFalsy()
    show(2)
    expect(isBlastHidden(original)).toBe(false)
    expect(original.children[0].layers.mask).toBe(1)
    expect(screen.queryByRole('button', { name: /Put back together/ })).toBeNull()
    act(() => { undoObjects() })
    show(2)
    expect(isBlastHidden(original)).toBe(true)
    fireEvent.click(screen.getByRole('button', { name: /Put back together/ }))
    show(2)
    expect(isBlastHidden(original)).toBe(false)
  })

  it('counts towards the length, is saved and copied, and follows new ids', () => {
    const { id, key } = pair()
    expect(getAllTimelineDuration()).toBe(4)
    expect(getObjectsForSave({}).find((o) => o.debris).debris.hides.objects).toEqual([key])
    copyObject(id)
    const made = pasteObject()
    expect(made.debris.tracks).toHaveLength(1)
    const moved = remapDebris(made.debris, new Map(), new Map([[key, 'new']]))
    expect(moved.hides).toEqual({ objects: ['new'], characters: [] })
    expect(normalizeDebris({ tracks: [{ p: [0, 0], q: [1] }] })).toBeNull()
  })
})

describe('the fiery explosion effect', () => {
  it('starts as flame and ends as rising smoke', () => {
    const s = normalizeParticles({ preset: 'explosion', start: 1, quiet: true })
    const out = new Float32Array(3000 * STRIDE)
    const at = (time) => {
      const n = evaluateParticles(s, time, () => new THREE.Matrix4().elements, out)
      let heat = 0
      let y = 0
      for (let i = 0; i < n; i++) { heat += out[i * STRIDE + 11] / n; y += out[i * STRIDE + 1] / n }
      return { n, heat, y }
    }
    expect(at(0.9).n).toBe(0)
    expect(at(1.15).heat).toBeGreaterThan(0.8)
    const smoke = at(2.8)
    expect(smoke.n).toBeGreaterThan(40)
    expect(smoke.heat).toBeLessThan(0.02)
    expect(smoke.y).toBeGreaterThan(at(1.15).y)
    expect(at(6).n).toBe(0)
  })
})
