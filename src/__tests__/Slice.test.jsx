import { describe, it, expect, beforeEach } from 'vitest'
import { render, screen, fireEvent, act } from '@testing-library/react'
import * as THREE from 'three'
import { useStore } from '../store.js'
import { addObject, copyObject, getObjectRootById, initObjects, pasteObject, setObjectTransform } from '../three/objects.js'
import { removeObjectById } from '../three/scene.js'
import { collectSoup, flatTriangles } from '../three/fracture.js'
import { sliceSoup } from '../three/slicing.js'
import { addReadySlice, addStroke, clearSlices, getSlices, moveSlice, worldSlices } from '../three/sliceTool.js'
import { makeBody, simulateRigidBodies } from '../three/rigidBodies.js'
import { sliceItem } from '../three/physicsTools.js'
import { SliceSection } from '../panels/PhysicsSection.jsx'

const box = (w, h, d, x = 0, y = 0, z = 0) => new THREE.Mesh(new THREE.BoxGeometry(w, h, d).translate(x, y, z), new THREE.MeshStandardMaterial())
const through = (n, at) => ({ n: new THREE.Vector3(...n).normalize().toArray(), at, sides: null })
// How much a closed shape holds: right only if every hole is filled the right way round.
function volume(soup, tris) {
  const f = flatTriangles(soup, tris)
  let sum = 0
  for (let i = 0; i < f.length; i += 9) {
    sum += (f[i] * (f[i + 4] * f[i + 8] - f[i + 5] * f[i + 7]) + f[i + 1] * (f[i + 5] * f[i + 6] - f[i + 3] * f[i + 8]) + f[i + 2] * (f[i + 3] * f[i + 7] - f[i + 4] * f[i + 6])) / 6
  }
  return sum
}
const cutUp = (meshes, slices) => {
  const soup = collectSoup(meshes)
  const got = sliceSoup(soup, slices)
  return { ...got, volumes: got.pieces.map((p) => volume(soup, p.tris)).sort((a, b) => a - b) }
}

describe('cutting along slices', () => {
  it('makes closed pieces that add up to the whole, even exactly through corners', () => {
    const cube = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1, 2, 2, 2), new THREE.MeshStandardMaterial())
    const { volumes, missed } = cutUp([cube], [through([0, 1, 0], 0), through([1, 0, 0], 0.25), through([0, 1, 0], 5)])
    expect(missed).toEqual([2])
    expect(volumes).toHaveLength(4)
    ;[0.125, 0.125, 0.375, 0.375].forEach((v, i) => expect(volumes[i]).toBeCloseTo(v, 3))
  })

  it('keeps parallel and slanted cuts apart', () => {
    const { volumes } = cutUp([box(1, 3, 1)], [through([0.3, 1, 0], -0.5), through([-0.3, 1, 0], 0.5)])
    expect(volumes).toHaveLength(3)
    expect(volumes.reduce((a, b) => a + b)).toBeCloseTo(3, 3)
  })

  it('a drawn stroke cuts only what it crosses', () => {
    // A fork: two prongs on one handle, joined into one closed shape.
    const shape = new THREE.Shape([[0, 0], [3, 0], [3, 3], [2, 3], [2, 1], [1, 1], [1, 3], [0, 3]].map((p) => new THREE.Vector2(...p)))
    const fork = new THREE.Mesh(new THREE.ExtrudeGeometry(shape, { depth: 1, bevelEnabled: false }), new THREE.MeshStandardMaterial())
    const level = through([0, 1, 0], 2)
    expect(cutUp([fork], [level]).volumes).toHaveLength(3)
    const stroke = { ...level, sides: [{ n: [1, 0, 0], at: -1 }, { n: [-1, 0, 0], at: -1.5 }] } // x from -1 to 1.5
    const { volumes } = cutUp([fork], [stroke])
    expect(volumes).toHaveLength(2)
    expect(volumes[0]).toBeCloseTo(1, 3)
    expect(volumes[1]).toBeCloseTo(6, 3)
  })

  it('a ring needs two cuts to come apart', () => {
    const ring = new THREE.Mesh(new THREE.TorusGeometry(1, 0.2, 12, 40), new THREE.MeshStandardMaterial())
    const top = { n: [1, 0, 0], at: 0.03, sides: [{ n: [0, 1, 0], at: 0.2 }, { n: [0, -1, 0], at: -9 }] }
    const bottom = { n: [1, 0, 0], at: 0.03, sides: [{ n: [0, -1, 0], at: 0.2 }, { n: [0, 1, 0], at: -9 }] }
    expect(cutUp([ring], [top]).volumes).toHaveLength(1)
    expect(cutUp([ring], [top, bottom]).volumes).toHaveLength(2)
  })

  it('loose parts stay with the piece they sit on', () => {
    const soup = collectSoup([box(1, 2, 1), box(0.1, 0.1, 0.1, 0, 0.8, 0.5), box(1.1, 0.4, 1.1, 0, 0, 0)]) // a body, its nose, a belt
    const { pieces } = sliceSoup(soup, [through([0, 1, 0], 0.1)])
    expect(pieces).toHaveLength(2)
    const top = flatTriangles(soup, pieces.find((p) => p.tags.includes('0+')).tris)
    const has = (x, y) => { for (let i = 0; i < top.length; i += 3) if (Math.abs(top[i] - x) < 1e-6 && Math.abs(top[i + 1] - y) < 1e-6) return true; return false }
    expect([has(0.05, 0.85), has(0.55, 0.2), has(0.55, -0.2)]).toEqual([true, true, false])
    // The cut face covers the body and the belt around it, once each.
    let face = 0
    for (let i = 0; i < top.length; i += 9) {
      if ([1, 4, 7].some((k) => Math.abs(top[i + k] - 0.1) > 1e-6)) continue
      face += Math.abs((top[i + 3] - top[i]) * (top[i + 8] - top[i + 2]) - (top[i + 6] - top[i]) * (top[i + 5] - top[i + 2])) / 2
    }
    expect(face).toBeCloseTo(1.21, 3)
  })
})

describe('pieces that start face to face', () => {
  it('rest on a slanted cut and do not sink through it', () => {
    const soup = collectSoup([box(1, 2, 1, 0, 1, 0)])
    const slices = [through([0.35, 1, 0], 1)]
    const { pieces } = sliceSoup(soup, slices)
    const bodies = pieces.map((p) => makeBody(flatTriangles(soup, p.tris), { points: 30 })) // boxes that overlap at the cut
    const [a, b] = pieces[0].tags[0] === '0+' ? [0, 1] : [1, 0]
    const drop = (seams) => { const { p } = simulateRigidBodies(bodies, { groundY: 0, maxDuration: 1.5, seams }).tracks[a]; return p.at(-2) }
    expect(drop([{ a, b, ...slices[0] }])).toBeGreaterThan(bodies[a].center[1] - 0.15)
    expect(drop([])).toBeLessThan(bodies[a].center[1] - 0.3)
  })
})

describe('choosing slices', () => {
  let meta
  const camera = new THREE.PerspectiveCamera(50, 1, 0.1, 100)
  beforeEach(() => {
    for (const o of useStore.getState().sceneObjects) removeObjectById(o.id, false)
    useStore.setState({ objectAnimData: {}, objectAnimTime: 0, globalTime: 0, currentTime: 0, objectAnimPlaying: false })
    initObjects({ scene: new THREE.Scene(), camera, renderer: { domElement: document.createElement('canvas') }, controls: { enabled: true }, requestRender() {}, setContinuousRender() {} })
    camera.position.set(0, 1, 5)
    camera.lookAt(0, 1, 0)
    const mesh = box(1, 2, 1, 0, 1, 0)
    const root = new THREE.Group()
    root.add(mesh)
    meta = addObject({ root, meshes: [mesh] }, 'Crate', 'glb', new File(['x'], 'c.glb'))
    useStore.getState().addSceneObject(meta)
  })

  it('a line across the view becomes a slice there, which moves with the object', () => {
    expect(addStroke(meta.id, [-0.8, 0], [0.8, 0], camera)).toBe(true)
    let [s] = worldSlices(meta.id)
    expect(Math.abs(s.n[1])).toBeCloseTo(1)
    expect(s.at / s.n[1]).toBeCloseTo(1)
    expect(s.sides.every((e) => e.n[1] * 1 + -e.at > -9)).toBe(true)
    setObjectTransform(meta.id, { position: [0, 3, 0], scale: [2, 2, 2] })
    ;[s] = worldSlices(meta.id)
    expect(s.at / s.n[1]).toBeCloseTo(5)
    moveSlice(meta.id, getSlices(meta.id)[0].id, s.n[1] > 0 ? 1 : 0)
    ;[s] = worldSlices(meta.id)
    expect(s.at / s.n[1]).toBeCloseTo(7) // up to its top
  })

  it('has controls for adding, moving and removing slices, and choosing what happens', async () => {
    clearSlices(meta.id)
    render(<SliceSection id={meta.id} />)
    const go = screen.getByRole('button', { name: /🔪 Slice/ })
    expect(go.disabled).toBe(true)
    expect(screen.queryByLabelText(/Limp pieces/)).toBeNull() // a crate has no joints
    fireEvent.click(screen.getByRole('button', { name: '+ Level' }))
    fireEvent.click(screen.getByRole('button', { name: '+ Upright' }))
    expect(getSlices(meta.id)).toHaveLength(2)
    fireEvent.change(screen.getByLabelText('Move slice 1'), { target: { value: '0.25' } })
    const [s] = worldSlices(meta.id)
    expect([0.5, 1.5]).toContain(Math.round((s.at / s.n[1]) * 100) / 100)
    fireEvent.click(screen.getByLabelText('Remove slice 2'))
    expect(go.disabled).toBe(false)
    expect(screen.getByLabelText('Push')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Explode' }))
    expect(screen.getByLabelText('Strength')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Separate objects' }))
    expect(screen.queryByLabelText('Strength')).toBeNull()
    act(() => clearSlices(meta.id))
    expect(go.disabled).toBe(true)
  })

  it('offers limp pieces for a character with bones, except when nothing will move', () => {
    useStore.setState({ sceneObjects: [{ id: 'c9', name: 'Ann', isCharacter: true }], activeCharacterId: 'c9', modelInfo: { bones: [{ name: 'a' }, { name: 'b' }] } })
    render(<SliceSection id="c9" />)
    fireEvent.click(screen.getByRole('button', { name: 'Fall apart' }))
    const box = screen.getByLabelText(/Limp pieces/)
    expect(box.checked).toBe(true)
    fireEvent.click(box)
    expect(box.checked).toBe(false)
    fireEvent.click(box)
    fireEvent.click(screen.getByRole('button', { name: 'Separate objects' }))
    expect(screen.queryByLabelText(/Limp pieces/)).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Fall apart' }))
    useStore.setState({ sceneObjects: [], activeCharacterId: null, modelInfo: null })
  })

  it('a copy of something with bones follows its own bones', () => {
    const bone = new THREE.Bone()
    const mesh = new THREE.SkinnedMesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshStandardMaterial())
    const root = new THREE.Group()
    root.add(bone, mesh)
    mesh.bind(new THREE.Skeleton([bone]))
    const item = addObject({ root, meshes: [mesh] }, 'Limb', 'glb', new File(['x'], 'l.glb'))
    copyObject(item.id)
    const copy = getObjectRootById(pasteObject().id)
    expect(copy.children[1].skeleton.bones[0]).toBe(copy.children[0])
    expect(mesh.skeleton.bones[0]).toBe(bone)
  })

  it('says so when a slice misses, and leaves the object alone', async () => {
    addReadySlice(meta.id, 'level')
    expect((await sliceItem(meta.id, [through([0, 1, 0], 9)], {})).message).toMatch(/None of the slices touch/)
    expect((await sliceItem(meta.id, [], {})).ok).toBe(false)
    expect(getObjectRootById(meta.id)).toBeTruthy()
  })
})
