import { describe, it, expect } from 'vitest'
import * as THREE from 'three'
import { recordOriginalMaterials, applyMaterials, disposeGeneratedMaterials } from '../three/materials.js'
import { drawnToneOf, hasDrawnHook, isInkMaterial } from '../three/drawnToon.js'
import { stripAppMaterialData } from '../three/materialUserData.js'
import { applyOutlineParams } from '../three/outline.js'
import { MODES, STYLE_PRESETS } from '../panels/MaterialPanel.jsx'

const TONES = { shadow: [0.5, 0.4, 0.6], light: [2, 2, 2], lightColor: [0.4, 0.3, 0.2], shadowSize: -0.5, lightSize: 0.1 }

function build(toon) {
  const mat = new THREE.MeshStandardMaterial({ name: 'Hair', color: 0x884422 })
  if (toon) mat.userData.animareToon = toon
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(), mat)
  const model = { meshes: [mesh] }
  recordOriginalMaterials(model)
  return { model, mesh, mat }
}

// What three would compile, from its own toon shader.
function compile(mat) {
  const lib = THREE.ShaderLib.toon
  const shader = { uniforms: THREE.UniformsUtils.clone(lib.uniforms), vertexShader: lib.vertexShader, fragmentShader: lib.fragmentShader }
  mat.onBeforeCompile(shader, {})
  return shader
}

describe('Toon style', () => {
  it('is offered as its own style and preset, separate from Cartoon', () => {
    expect(MODES.map((m) => m.label)).toEqual(expect.arrayContaining(['Toon', 'Cartoon']))
    expect(STYLE_PRESETS.find((p) => p.label === 'Toon').config.materialMode).toBe('drawn')
  })

  it('has its own material, so switching to Cartoon and back keeps both', () => {
    const { model, mesh, mat } = build()
    applyMaterials(model, { mode: 'drawn' })
    const drawn = mesh.material
    expect(hasDrawnHook(drawn)).toBe(true)
    applyMaterials(model, { mode: 'toon' })
    expect(hasDrawnHook(mesh.material)).toBe(false)
    expect(mesh.material.customProgramCacheKey()).not.toBe(drawn.customProgramCacheKey())
    applyMaterials(model, { mode: 'drawn' })
    expect(mesh.material).toBe(drawn)
    let freed = false
    drawn.addEventListener('dispose', () => { freed = true })
    disposeGeneratedMaterials(model)
    expect(freed).toBe(true)
    expect(mat.color.getHexString()).toBe('884422')
  })

  it('puts its shading into the shader, before the shadow / night step', () => {
    const { model, mesh } = build(TONES)
    applyMaterials(model, { mode: 'drawn' })
    const s = compile(mesh.material)
    expect(s.vertexShader).toContain('vDrawnShade = _shade')
    expect(s.vertexShader).toContain('uniform vec3 rimLightDir')
    const at = s.fragmentShader.indexOf('vec3 drawnTone')
    expect(at).toBeGreaterThan(0)
    expect(at).toBeLessThan(s.fragmentShader.indexOf('#include <opaque_fragment>'))
    expect(s.uniforms.drawnShadow.value.toArray()).toEqual(TONES.shadow)
    expect(s.uniforms.drawnLightColor.value.toArray()).toEqual([0.4, 0.3, 0.2, 1])
  })

  it('keeps the tones a file brings when the app cleans its own state off a material', () => {
    const { model, mesh, mat } = build(TONES)
    applyMaterials(model, { mode: 'drawn' })
    expect(mesh.material.userData.drawnUniforms).toBeDefined()
    expect(mat.userData.animareToon).toEqual(TONES)
    expect(mat.userData.drawnUniforms).toBeUndefined()
    stripAppMaterialData(mesh.material)
    expect(mesh.material.userData.drawnUniforms).toBeUndefined()
  })

  it.each([null, 'x', 5, { shadow: 'red', light: [1], shadowSize: 'big' }, { shadow: [NaN, 1, 1], lightColor: {} }])(
    'falls back to automatic tones for unusable data: %j', (raw) => {
      const t = drawnToneOf({ userData: { animareToon: raw } })
      for (const v of [...t.shadow, ...t.light, t.shadowSize, t.lightSize]) expect(Number.isFinite(v)).toBe(true)
      expect(t.lightColor).toBeNull()
    })

  it('does not outline lines that are already modelled in', () => {
    expect(isInkMaterial({ name: 'Outline' })).toBe(true)
    expect(isInkMaterial({ name: 'Brown Iris Outline' })).toBe(false)
    const ink = new THREE.MeshBasicMaterial({ name: 'Outline' })
    applyOutlineParams({ meshes: [new THREE.Mesh(new THREE.BoxGeometry(), ink)] }, 0.002)
    expect(ink.userData.outlineParameters.visible).toBe(false)
  })

  it('recovers the painted shadow of a model the app exported', () => {
    const geo = new THREE.BoxGeometry()
    geo.setAttribute('__shade', new THREE.BufferAttribute(new Float32Array(24), 1))
    recordOriginalMaterials({ meshes: [new THREE.Mesh(geo, new THREE.MeshStandardMaterial())] })
    expect(Object.keys(geo.attributes)).toContain('_shade')
    expect(Object.keys(geo.attributes)).not.toContain('__shade')
  })
})
