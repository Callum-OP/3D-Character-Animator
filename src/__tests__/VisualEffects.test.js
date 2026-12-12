import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest'
import * as THREE from 'three'
import { initPostFX, setBloomEffect, setDepthOfField, setBlurEffect, renderPostFX, postFXNeeded } from '../three/postfx.js'
import { initShinyFloor, setShinyFloor, setShinyFloorAllowed, isShinyFloorOn, placeShinyFloor, disposeShinyFloor } from '../three/shinyFloor.js'
import { applySurface, buildPhysical, presetPatch, setReflectionEnvMap, setSurfaceAdvancedLighting } from '../three/surfaceMaterials.js'
import { toneMappingFor } from '../three/scene.js'
import { getQualityPreset } from '../three/qualityPresets.js'
import { useStore } from '../store.js'

afterEach(() => {
  vi.restoreAllMocks()
})

describe('glow (bloom)', () => {
  it('only needs the effects path while something glows', () => {
    initPostFX({})
    setDepthOfField(false)
    setBlurEffect(false)
    setBloomEffect(true, 0.8)
    expect(postFXNeeded({ glow: false })).toBe(false)
    expect(postFXNeeded({ glow: true })).toBe(true)
    setBloomEffect(false)
    expect(postFXNeeded({ glow: true })).toBe(false)
  })

  it('draws normally (returns false) when glow is on but nothing glows', () => {
    initPostFX({ toneMapping: THREE.NoToneMapping })
    setBloomEffect(true, 1)
    const draw = vi.fn()
    expect(renderPostFX(new THREE.PerspectiveCamera(), draw, { glow: false })).toBe(false)
    expect(draw).not.toHaveBeenCalled()
    setBloomEffect(false)
  })

  it('is on by default, and the shiny floor is off by default', () => {
    expect(useStore.getState().bloomEnabled).toBe(true)
    expect(useStore.getState().shinyFloor).toBe(false)
    expect(useStore.getState().toneMapping).toBe('auto')
  })
})

describe('film look (tone mapping)', () => {
  it('automatic keeps the old behaviour: filmic in Realistic only', () => {
    expect(toneMappingFor('auto', true)).toBe(THREE.ACESFilmicToneMapping)
    expect(toneMappingFor('auto', false)).toBe(THREE.NoToneMapping)
  })
  it('a chosen look applies in every lit mode', () => {
    expect(toneMappingFor('agx', false)).toBe(THREE.AgXToneMapping)
    expect(toneMappingFor('neutral', true)).toBe(THREE.NeutralToneMapping)
    expect(toneMappingFor('off', true)).toBe(THREE.NoToneMapping)
  })
  it('flat colour always shows exact colours', () => {
    expect(toneMappingFor('aces', false, true)).toBe(THREE.NoToneMapping)
  })
  it('an unknown value falls back to automatic', () => {
    expect(toneMappingFor('banana', true)).toBe(THREE.ACESFilmicToneMapping)
  })
})

describe('shiny floor', () => {
  it('shows only when wanted AND allowed, and frees its reflection when hidden', () => {
    const scene = new THREE.Scene()
    const mesh = initShinyFloor(scene, () => false)
    expect(scene.children).toContain(mesh)
    expect(isShinyFloorOn()).toBe(false)

    setShinyFloor(true, 0.7)
    expect(isShinyFloorOn()).toBe(true)
    expect(mesh.material.uniforms.uStrength.value).toBeCloseTo(0.7)

    const dispose = vi.spyOn(mesh.getRenderTarget(), 'dispose')
    setShinyFloorAllowed(false) // e.g. the Potato quality preset
    expect(isShinyFloorOn()).toBe(false)
    expect(dispose).toHaveBeenCalledTimes(1)
    setShinyFloorAllowed(true)
    expect(isShinyFloorOn()).toBe(true)

    placeShinyFloor(1, 0, 2, 5)
    expect(mesh.position.x).toBe(1)
    expect(mesh.position.z).toBe(2)
    expect(mesh.scale.x).toBe(5)

    setShinyFloor(false)
    disposeShinyFloor()
    expect(scene.children).not.toContain(mesh)
  })

  it('hides helpers only for the reflection draw and puts them back', () => {
    const scene = new THREE.Scene()
    const character = new THREE.Group()
    const gizmo = new THREE.Group()
    scene.add(character, gizmo)
    const mesh = initShinyFloor(scene, (c) => c === character)
    setShinyFloor(true)
    const renderer = {
      getDrawingBufferSize: (v) => v.set(800, 600),
    }
    // A camera below the floor: three's reflector skips its own draw, but the wrapper still runs.
    const camera = new THREE.PerspectiveCamera()
    camera.position.set(0, -5, 0)
    camera.updateMatrixWorld()
    mesh.updateMatrixWorld()
    mesh.onBeforeRender(renderer, scene, camera)
    expect(gizmo.visible).toBe(true)
    expect(character.visible).toBe(true)
    expect(mesh.getRenderTarget().width).toBe(400) // half the drawing size
    setShinyFloor(false)
    disposeShinyFloor()
  })
})

describe('reflective surfaces', () => {
  beforeEach(() => setSurfaceAdvancedLighting(true))
  afterEach(() => setSurfaceAdvancedLighting(false))

  it('without Advanced lighting a mirror only reflects what the scene gives it (the old, lighter behaviour)', () => {
    setSurfaceAdvancedLighting(false)
    setReflectionEnvMap(new THREE.Texture())
    const src = new THREE.MeshStandardMaterial({ roughness: 0.8, metalness: 0 })
    const mat = buildPhysical(src)
    applySurface(mat, src, presetPatch('mirror'))
    expect(mat.envMap).toBe(null)
  })

  it('a mirror reflects the studio even while studio lighting is off', () => {
    const env = new THREE.Texture()
    setReflectionEnvMap(env)
    const src = new THREE.MeshStandardMaterial({ roughness: 0.8, metalness: 0 })
    const mat = buildPhysical(src)
    applySurface(mat, src, presetPatch('mirror'))
    expect(mat.metalness).toBe(1)
    expect(mat.roughness).toBe(0)
    expect(mat.envMap).toBe(env)
  })

  it('matte surfaces keep using the scene environment', () => {
    const env = new THREE.Texture()
    setReflectionEnvMap(env)
    const src = new THREE.MeshStandardMaterial({ roughness: 0.8, metalness: 0 })
    const mat = buildPhysical(src)
    applySurface(mat, src, presetPatch('matte'))
    expect(mat.envMap).toBe(null)
    applySurface(mat, src, presetPatch('mirror'))
    applySurface(mat, src, presetPatch('matte')) // switching back takes the reflection away again
    expect(mat.envMap).toBe(null)
  })

  it('a model\'s own environment map is kept', () => {
    setReflectionEnvMap(new THREE.Texture())
    const own = new THREE.Texture()
    const src = new THREE.MeshStandardMaterial({ envMap: own })
    const mat = buildPhysical(src)
    applySurface(mat, src, presetPatch('chrome'))
    expect(mat.envMap).toBe(own)
  })
})

describe('quality presets', () => {
  it('Potato switches glow and the shiny floor off; the others allow them', () => {
    expect(getQualityPreset('verylow').effects).toBe(false)
    for (const id of ['high', 'standard', 'low']) expect(getQualityPreset(id).effects).not.toBe(false)
  })
})
