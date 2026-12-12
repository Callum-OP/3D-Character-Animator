import { describe, it, expect } from 'vitest'
import * as THREE from 'three'
import {
  initObjects,
  setCharacterObject,
  pickObjectId,
  selectObject,
  setObjectsEnabled,
  isObjectGizmoAttached,
} from '../three/objects.js'

// Regression tests for two Object-mode bugs:
//  1) Clicking the character itself did nothing — pickObjectId() only ever
//     raycast o.objects (props/images), deliberately skipping characterRoots
//     (a leftover from when characters were only posed via Bone mode).
//  2) The Move/Rotate/Resize gizmo stayed attached/visible after switching
//     away from Object mode until the next click in the new mode, because
//     nothing ever told TransformControls to detach on a mode change.

function makeRefs() {
  const scene = new THREE.Scene()
  const camera = new THREE.OrthographicCamera(-10, 10, 10, -10, 0.1, 100)
  camera.position.set(0, 0, 10)
  camera.lookAt(0, 0, 0)
  camera.updateMatrixWorld(true)
  const dom = document.createElement('canvas')
  dom.setPointerCapture = () => {}
  dom.releasePointerCapture = () => {}
  const renderer = { domElement: dom }
  const controls = { enabled: true, locked: false }
  return { scene, camera, renderer, controls, requestRender: () => {} }
}

describe('Object mode: clicking the character selects it', () => {
  it('pickObjectId() hits a registered character root, not just props', () => {
    const refs = makeRefs()
    initObjects(refs)

    const charRoot = new THREE.Mesh(
      new THREE.BoxGeometry(2, 2, 2),
      new THREE.MeshStandardMaterial(),
    )
    refs.scene.add(charRoot)
    charRoot.updateMatrixWorld(true)
    setCharacterObject('char-1', charRoot, 'TestChar')

    // Camera looks down -Z at the origin; the 2x2x2 box sits there too, so
    // dead-centre NDC (0, 0) must hit it.
    const id = pickObjectId(0, 0)
    expect(id).toBe('char-1')
  })
})

describe('Object mode: gizmo does not linger after switching modes', () => {
  it('setObjectsEnabled(false) detaches the gizmo even though something stays selected', () => {
    const refs = makeRefs()
    initObjects(refs)

    const charRoot = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshStandardMaterial())
    refs.scene.add(charRoot)
    setCharacterObject('char-2', charRoot, 'TestChar2')

    selectObject('char-2')
    expect(isObjectGizmoAttached()).toBe(true)

    // Leaving Object mode (e.g. switching to View/Pose/Mesh) must detach the
    // gizmo right away, not leave it on screen until the next click.
    setObjectsEnabled(false)
    expect(isObjectGizmoAttached()).toBe(false)

    // Re-entering Object mode should bring the gizmo back to the same
    // selection without needing to click again.
    setObjectsEnabled(true)
    expect(isObjectGizmoAttached()).toBe(true)
  })
})
describe('Object mode: a posed character stays clickable', () => {
  // SkinnedMesh#raycast caches its bounds the first time it is tested. Moving the body away from that spot
  // with the bones (a lock that moves the body, IK, keyed hip travel…) left every later click testing the
  // stale bounds, so the character could not be selected at all, however often it was clicked.
  it('still hits the character after its bones have moved it somewhere else', () => {
    const refs = makeRefs()
    initObjects(refs)

    const root = new THREE.Group()
    const hips = new THREE.Bone()
    hips.name = 'Hips'
    root.add(hips)
    const geometry = new THREE.BoxGeometry(2, 2, 2)
    const count = geometry.getAttribute('position').count
    geometry.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(new Array(count * 4).fill(0), 4))
    geometry.setAttribute('skinWeight', new THREE.Float32BufferAttribute(Array.from({ length: count * 4 }, (_, i) => (i % 4 === 0 ? 1 : 0)), 4))
    const mesh = new THREE.SkinnedMesh(geometry, new THREE.MeshBasicMaterial())
    root.add(mesh)
    mesh.bind(new THREE.Skeleton([hips]))
    root.position.set(0, -6, 0) // below the other tests' characters, which sit at the origin
    refs.scene.add(root)
    root.updateMatrixWorld(true)
    setCharacterObject('char-skinned', root, 'Skinned')

    expect(pickObjectId(0, -0.6)).toBe('char-skinned') // first pick caches the bounds where it stands

    hips.position.set(6, 0, 0) // the body moves over by 6 (the character's root stays put)
    root.updateMatrixWorld(true)
    mesh.skeleton.update()
    expect(pickObjectId(0.6, -0.6)).toBe('char-skinned') // where the body is drawn now (6, -6) of ±10
    expect(pickObjectId(0, -0.6)).toBe(null) // and no longer where it used to be
  })
})
