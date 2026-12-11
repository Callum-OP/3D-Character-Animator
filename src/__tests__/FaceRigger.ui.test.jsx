import { describe, it, expect } from 'vitest'
import { render, screen, fireEvent, act } from '@testing-library/react'
import * as THREE from 'three'
import { __seedCharacterForTest } from '../three/scene.js'
import { initObjects } from '../three/objects.js'
import { initPosing } from '../three/posing.js'
import { initPartRig } from '../three/partRig.js'
import { buildFaceRig, getFaceRigSpec } from '../three/faceRig.js'
import { useStore } from '../store.js'
import FaceRiggerDialog from '../panels/FaceRiggerDialog.jsx'
import FaceThumb from '../panels/FaceThumb.jsx'
import { FACE_PRESETS } from '../three/faceExpressions.js'

describe('Face Rigger UI', () => {
  it('opens from the store and asks for a character when none is loaded', () => {
    useStore.setState({ faceRiggerOpen: true })
    render(<FaceRiggerDialog />)
    expect(screen.getByRole('dialog', { name: 'Face Rigger' })).toBeTruthy()
    expect(screen.getByText(/Load a character first/)).toBeTruthy()
    useStore.setState({ faceRiggerOpen: false })
  })
  it('shows where the eyes look: both eyes move to the side looked at, and eye poses get a close-up of the eyes', () => {
    const eyeX = (container) => [...container.querySelectorAll('ellipse[fill="#2a2e33"]')].map((c) => +c.getAttribute('cx'))
    const ahead = render(<FaceThumb values={{}} />)
    const [r0, l0] = eyeX(ahead.container)
    ahead.unmount()
    // looking to the character's left = the viewer's right
    const left = render(<FaceThumb values={{ eyeLookOutLeft: 1, eyeLookInRight: 1 }} />)
    const [r1, l1] = eyeX(left.container)
    left.unmount()
    expect(r1).toBeGreaterThan(r0 + 2)
    expect(l1).toBeGreaterThan(l0 + 2)
    const eyes = render(<FaceThumb values={{ eyeLookUpLeft: 1, eyeLookUpRight: 1 }} eyesOnly />)
    expect(eyes.container.querySelectorAll('circle[fill="#5a86b4"]')).toHaveLength(2) // irises
    expect(eyes.container.querySelector('path')).toBeNull() // no mouth or brows, just the eyes
    eyes.unmount()
  })
  it('draws a face for every preset', () => {
    for (const p of FACE_PRESETS) {
      const { container, unmount } = render(<FaceThumb values={p.values} />)
      expect(container.querySelector('svg path, svg ellipse')).toBeTruthy()
      unmount()
    }
  })

  it('rebuilds a face rig from the dialog without an error', async () => {
    const MARKERS = {
      eye_l: [0.5, 1, 0.5], eye_r: [-0.5, 1, 0.5], lid_l: [0.5, 1.12, 0.55], lid_r: [-0.5, 1.12, 0.55],
      brow_l: [0.55, 1.55, 0.3], brow_r: [-0.55, 1.55, 0.3], mouth_l: [0.4, -0.3, 0.3], mouth_r: [-0.4, -0.3, 0.3],
      nose: [0, 0.3, 0.8], lip_top: [0, -0.22, 0.45], lip_bottom: [0, -0.38, 0.42], chin: [0, -0.95, 0.35], jaw: [0, 0.2, -1.4],
    }
    const scene = new THREE.Scene()
    const refs = { scene, camera: new THREE.PerspectiveCamera(), renderer: { domElement: document.createElement('canvas') }, controls: { enabled: true }, requestRender: () => {} }
    initObjects(refs)
    initPosing(refs)
    initPartRig({ requestRender: () => {} })
    const geo = new THREE.PlaneGeometry(3.6, 4.4, 36, 44).translate(0, 0.3, 0.3)
    const mesh = new THREE.Mesh(geo, new THREE.MeshStandardMaterial())
    mesh.name = 'Face'
    const root = new THREE.Group()
    root.add(mesh)
    root.updateMatrixWorld(true)
    const model = { root, bones: [], meshes: [mesh], skinnedMeshes: [], clips: [], info: { name: 'Face', clipNames: [], bones: [], meshes: [{ uuid: mesh.uuid, name: 'Face' }] } }
    __seedCharacterForTest('ui-face', model, scene)
    buildFaceRig(model, { markers: MARKERS, meshIndices: [0], mode: 'shapes', expressions: false })
    useStore.setState({ faceRiggerOpen: true })
    const { unmount } = render(<FaceRiggerDialog />)
    const build = screen.getByRole('button', { name: /Rebuild face shape keys/ })
    await act(async () => {
      fireEvent.click(build)
      await new Promise((r) => setTimeout(r, 50))
    })
    expect(document.querySelector('.autorig-error')).toBeNull()
    expect(document.querySelector('.autorig-done')?.textContent).toMatch(/face shape keys/)
    expect(getFaceRigSpec(model).eyes).toBe(true)
    unmount()
    useStore.setState({ faceRiggerOpen: false })
  })
})
