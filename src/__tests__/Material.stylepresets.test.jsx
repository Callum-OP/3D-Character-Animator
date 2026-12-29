import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import * as THREE from 'three'
import MaterialPanel from '../panels/MaterialPanel.jsx'
import MaterialLookPanel from '../panels/MaterialLookPanel.jsx'
import { useStore } from '../store.js'
import { applyMaterials, recordOriginalMaterials } from '../three/materials.js'
import { extractPalette } from '../three/textureLook.js'
import { lookExportNotes } from '../three/bakeLook.js'
import {
  MATCHING_LOOKS, TEXTURE_LOOK_DEFAULT, TEXTURE_LOOK_PRESETS, isTextureLookActive, normalizeMaterialLook, presetLook, resolveTextureLook,
} from '../three/textureLookOptions.js'

const MODES = ['unlit', 'drawn', 'toon', 'soft', 'painted', 'lowpoly', 'standard', 'realistic']
const look = (patch) => resolveTextureLook({ ...TEXTURE_LOOK_DEFAULT, ...patch }, 'character')

function build() {
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshStandardMaterial({ map: new THREE.Texture() }))
  const model = { meshes: [mesh] }
  recordOriginalMaterials(model)
  return { mesh, model }
}
// The shader three would compile for the mesh's material now.
function compile(material) {
  const lib = material.isMeshBasicMaterial ? 'basic' : material.isMeshToonMaterial ? 'toon' : 'physical'
  const { vertexShader, fragmentShader } = THREE.ShaderLib[lib]
  const shader = { uniforms: {}, vertexShader, fragmentShader }
  material.onBeforeCompile(shader, null)
  return shader
}

beforeEach(() => useStore.setState({ materialLook: { ...TEXTURE_LOOK_DEFAULT } }))
afterEach(cleanup)

describe('brush strokes on the surface', () => {
  it.each(MODES)('are in the shader only while switched on (%s lighting)', (mode) => {
    const { mesh, model } = build()
    applyMaterials(model, { mode, textureLook: look({ colour: 'vivid' }) })
    const plainKey = mesh.material.customProgramCacheKey()
    expect(compile(mesh.material).fragmentShader).not.toContain('tlStrokeMap')

    applyMaterials(model, { mode, textureLook: look({ colour: 'vivid', strokes: 0.5 }) })
    expect(mesh.material.customProgramCacheKey()).not.toBe(plainKey)
    const on = compile(mesh.material)
    expect(on.vertexShader).toContain('vTlPos = position')
    expect(on.fragmentShader).toContain('tlDab = tlStrokeSample()')
    expect(on.fragmentShader).toContain('vec2 tlDabUv = vMapUv') // the texture is dabbed too
    expect(on.fragmentShader).toContain('diffuseColor.rgb *= max( 1.0 + tlDab.x')
    expect(on.uniforms.tlStroke.value.x).toBe(0.5)

    applyMaterials(model, { mode, textureLook: look({ colour: 'vivid' }) })
    expect(mesh.material.customProgramCacheKey()).toBe(plainKey)
  })

  it('strength and size change live, without a recompile; a bigger brush means fewer tiles', () => {
    const { mesh, model } = build()
    applyMaterials(model, { mode: 'drawn', textureLook: look({ strokes: 0.5 }) })
    const { version } = mesh.material
    const tiles = mesh.material.userData.texLookUniforms.tlStroke.value.y
    applyMaterials(model, { mode: 'drawn', textureLook: look({ strokes: 0.8, strokeSize: 2 }) })
    expect(mesh.material.version).toBe(version)
    expect(mesh.material.userData.texLookUniforms.tlStroke.value.x).toBeCloseTo(0.8)
    expect(mesh.material.userData.texLookUniforms.tlStroke.value.y).toBeCloseTo(tiles / 2)
  })

  it('are a look of their own, survive saving, and are reported as not exportable', () => {
    expect(isTextureLookActive({ ...TEXTURE_LOOK_DEFAULT, strokes: 0.3 })).toBe(true)
    expect(normalizeMaterialLook({ strokes: 0.3, strokeSize: 2 })).toMatchObject({ strokes: 0.3, strokeSize: 2 })
    expect(normalizeMaterialLook({ strokes: 9, strokeSize: 0 })).toMatchObject({ strokes: 1, strokeSize: 0.3 })
    expect(normalizeMaterialLook({})).toMatchObject({ strokes: 0, strokeSize: 1 }) // a project saved before they existed
    expect(lookExportNotes(presetLook('handpainted'))).toEqual(['brush strokes'])
    expect(lookExportNotes(presetLook('toon'))).toEqual([])
  })
})

describe('materials that match a lighting style', () => {
  it('exist as presets', () => {
    for (const id of Object.values(MATCHING_LOOKS).flat()) expect(TEXTURE_LOOK_PRESETS.some((p) => p.id === id)).toBe(true)
  })

  it('"keep small shapes" keeps a small patch of a clearly different colour', () => {
    const samples = Float32Array.from(Array.from({ length: 1000 }, (_, i) => (i < 990 ? [0.8, 0.8, 0.8] : [0.9, 0.4, 0.1])).flat())
    const kept = (detail) => extractPalette(samples, look({ detail })).length
    expect(kept('regions')).toBe(1)
    expect(kept('shapes')).toBe(2)
  })

  it('are never applied by a lighting preset, only by their own button, which also takes them off', () => {
    render(<MaterialPanel />)
    fireEvent.click(screen.getByRole('button', { name: 'Hand-Painted' }))
    expect(useStore.getState().materialLook.preset).toBe('original')
    const button = screen.getByRole('button', { name: 'Hand-Painted material' })
    fireEvent.click(button)
    expect(useStore.getState().materialLook).toMatchObject({ preset: 'handpainted', strokes: 0.4 })
    fireEvent.click(button)
    expect(isTextureLookActive(useStore.getState().materialLook)).toBe(false)
    fireEvent.click(screen.getByRole('button', { name: '2D Anime' }))
    expect(screen.getByRole('button', { name: 'Toon material' })).toBeTruthy()
    expect(screen.getByRole('button', { name: '2D Anime material' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Studio' }))
    expect(screen.queryByText('Matching material')).toBeNull()
  })

  it('the Material tab has the strokes slider, and the brush size once strokes are on', () => {
    render(<MaterialLookPanel />)
    const slider = () => document.querySelector('input[type=range][aria-label="Brush strokes"]')
    expect(document.querySelector('input[type=range][aria-label="Brush size"]')).toBeNull()
    fireEvent.change(slider(), { target: { value: '0.5' } })
    fireEvent.change(document.querySelector('input[type=range][aria-label="Brush size"]'), { target: { value: '2' } })
    expect(useStore.getState().materialLook).toMatchObject({ strokes: 0.5, strokeSize: 2 })
  })
})
