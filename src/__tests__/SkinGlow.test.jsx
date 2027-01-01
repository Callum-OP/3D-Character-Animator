import { describe, it, expect, afterEach } from 'vitest'
import { render, screen, fireEvent, cleanup } from '@testing-library/react'
import * as THREE from 'three'
import { recordOriginalMaterials, applyMaterials } from '../three/materials.js'
import { skinFromName } from '../three/skinParts.js'
import { useStore } from '../store.js'
import MaterialPanel from '../panels/MaterialPanel.jsx'

afterEach(cleanup)

function build(...names) {
  const meshes = names.map(([mesh, mat]) => {
    const m = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshStandardMaterial({ name: mat }))
    m.name = mesh
    return m
  })
  const model = { meshes }
  recordOriginalMaterials(model)
  return model
}
const glows = (model) => model.meshes.map((m) => m.material.userData.skinGlow)

describe('Skin glow', () => {
  it('tells skin from clothes and hair by name', () => {
    for (const n of ['N00_000_00_Body_00_SKIN', 'Std_Skin_Head', 'Face', 'leftArm']) expect(skinFromName(n), n).toBe(true)
    for (const n of ['BodySuit', 'N00_Tops_01_CLOTH', 'HairBack', 'FaceMask']) expect(skinFromName(n), n).toBe(false)
    for (const n of ['Mesh_0', 'Headband', '', undefined]) expect(skinFromName(n), String(n)).toBe(null)
  })

  it.each(['toon', 'soft', 'drawn', 'painted', 'lowpoly', 'standard', 'realistic'])('dims only the skin in %s', (mode) => {
    const model = build(['Body', 'Skin'], ['Body', 'Tops_CLOTH'], ['Thing', ''])
    applyMaterials(model, { mode, skinGlow: 0.5 })
    expect(glows(model)).toEqual([0.5, 1, 1])
  })

  it('covers a model whose parts have no telling names, and a part renamed by the user', () => {
    const model = build(['Mesh_0', 'mat'], ['Mesh_1', 'Hair'])
    applyMaterials(model, { mode: 'toon', skinGlow: 0.2 })
    expect(glows(model)).toEqual([0.2, 1])
    applyMaterials(model, { mode: 'toon', skinGlow: 0.2, overrides: { [model.meshes[1].uuid]: { name: 'Skin' } } })
    expect(glows(model)).toEqual([1, 0.2])
  })

  it('updates a compiled shader live, and leaves props alone', () => {
    const model = build(['Body', 'Skin'])
    applyMaterials(model, { mode: 'drawn' })
    const mat = model.meshes[0].material
    const lib = THREE.ShaderLib.toon
    const shader = { uniforms: THREE.UniformsUtils.clone(lib.uniforms), vertexShader: lib.vertexShader, fragmentShader: lib.fragmentShader }
    mat.onBeforeCompile(shader, {})
    expect(shader.uniforms.skinGlow.value).toBe(1)
    applyMaterials(model, { mode: 'drawn', skinGlow: 0 })
    expect(shader.uniforms.skinGlow.value).toBe(0)
    expect(shader.fragmentShader.indexOf('uniform float skinGlow')).toBeLessThan(shader.fragmentShader.indexOf('* skinGlow'))
  })

  it('has a slider that starts at 50%', () => {
    useStore.setState({ materialMode: 'toon' })
    render(<MaterialPanel />)
    const slider = screen.getAllByRole('slider', { name: /skin glow/i })[0]
    expect(slider.value).toBe('0.5')
    fireEvent.change(slider, { target: { value: '0.2' } })
    expect(useStore.getState().skinGlow).toBe(0.2)
  })
})
