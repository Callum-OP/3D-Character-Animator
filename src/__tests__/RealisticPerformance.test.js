import { describe, it, expect, vi } from 'vitest'
import * as THREE from 'three'
import { recordOriginalMaterials, applyMaterials } from '../three/materials.js'
import { presetPatch, setSurfaceAdvancedLighting } from '../three/surfaceMaterials.js'
import { patchCommonChunk, patchLightsChunk, SHADOW_FILTER_GLSL } from '../three/shadowDarkening.js'
import { createShaderWarmup, shaderFingerprint, MAX_WAIT_MS } from '../three/shaderWarmup.js'
import { shaderErrorMayBeShadowFilter } from '../three/scene.js'

// Run a material's onBeforeCompile on three's real shader source, like the renderer does.
function compiled(material, lib) {
  const shader = {
    uniforms: THREE.UniformsUtils.clone(lib.uniforms),
    vertexShader: lib.vertexShader,
    fragmentShader: lib.fragmentShader,
  }
  material.onBeforeCompile(shader)
  return shader
}

describe('Studio / Realistic on models with unlit materials', () => {
  it('gives an unlit (MeshBasicMaterial) original the colour grade only, not the rim-light hook that cannot link on it', () => {
    const original = new THREE.MeshBasicMaterial({ color: 0x336699 })
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(), original)
    const model = { meshes: [mesh] }
    recordOriginalMaterials(model)
    for (const mode of ['standard', 'realistic']) {
      applyMaterials(model, { mode, colorGrading: 'warm' })
      expect(mesh.material).toBe(original)
      expect(String(original.customProgramCacheKey())).toContain('charanim-grade')
      expect(String(original.customProgramCacheKey())).not.toContain('charanim-rim')
      const shader = compiled(original, THREE.ShaderLib.basic)
      // the basic vertex shader writes no vNormal, so the hook must not read one (three's own fragment only
      // declares it, unused, which links fine)
      const uses = (src) => (src.match(/vNormal/g) || []).length
      expect(uses(shader.fragmentShader)).toBe(uses(THREE.ShaderLib.basic.fragmentShader))
      expect(shader.uniforms.styleColorGrading.value).toBeGreaterThan(0)
    }
  })

  it('still installs the rim-light hook on lit originals, and reads the shading normal on flat-shaded ones', () => {
    const original = new THREE.MeshStandardMaterial({ flatShading: true })
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(), original)
    const model = { meshes: [mesh] }
    recordOriginalMaterials(model)
    applyMaterials(model, { mode: 'realistic' })
    expect(String(original.customProgramCacheKey())).toContain('charanim-rim')
    const shader = compiled(original, THREE.ShaderLib.standard)
    // FLAT_SHADED shaders declare no vNormal: the rim must use `normal` there
    expect(shader.fragmentShader).toContain('#if defined( USE_NORMALMAP ) || defined( FLAT_SHADED )')
  })

  it('keeps the contact-hardening shadows when an unrelated shader fails, but still falls back for filter errors', () => {
    expect(shaderErrorMayBeShadowFilter('FRAGMENT varying vNormal does not match any VERTEX varying')).toBe(false)
    expect(shaderErrorMayBeShadowFilter("ERROR: 0:120: 'rimNormal' : undeclared identifier")).toBe(false)
    expect(shaderErrorMayBeShadowFilter("ERROR: 0:345: 'dsDiskShadow' : no matching overloaded function found")).toBe(true)
    expect(shaderErrorMayBeShadowFilter("ERROR: 0:12: 'texture2DCompare' : no matching overloaded function found")).toBe(true)
    // a driver that only says "link failed" keeps the old, cautious fallback
    expect(shaderErrorMayBeShadowFilter('')).toBe(true)
    expect(shaderErrorMayBeShadowFilter('Link failed.')).toBe(true)
  })
})

describe('cheaper shadow lookups (same picture)', () => {
  it('skips the shadow lookup where a lit-only surface faces away from the light', () => {
    const common = patchCommonChunk('// common')
    expect(common).toContain('#if ( defined( STANDARD ) || defined( LAMBERT ) || defined( PHONG ) ) && ! defined( USE_CLEARCOAT )')
    expect(common).toContain('#define DS_FACES_LIGHT( dir ) ( dot( geometryNormal, dir ) > 0.0 )')
    // toon ramps light the far side too, so everything else always looks the shadow up
    expect(common).toMatch(/#else\s+#define DS_FACES_LIGHT\( dir \) true/)
    const { source } = patchLightsChunk(THREE.ShaderChunk.lights_fragment_begin)
    expect(source.match(/DS_FACES_LIGHT\( directLight\.direction \)/g)).toHaveLength(3)
    // the light's weight in the shadow budget still uses the same facing term, so it adds nothing there either
    expect(source).toContain('saturate( dot( geometryNormal, directLight.direction ) )')
  })

  it('stops early deep inside a shadow, where every blocker search tap is blocked', () => {
    expect(SHADOW_FILTER_GLSL).toContain('if ( blockers < 0.5 ) return 1.0;')
    expect(SHADOW_FILTER_GLSL).toContain('if ( blockers > float( searchTaps ) - 0.5 ) return 0.0;')
  })
})

// A stand-in renderer: compile() creates a "program" per material whose readiness the test controls.
function fakeRenderer({ parallel = true } = {}) {
  const programs = []
  const props = new Map()
  let target = null
  const r = {
    toneMapping: THREE.NoToneMapping,
    shadowMap: { enabled: true, type: THREE.PCFShadowMap },
    extensions: { has: (name) => parallel && name === 'KHR_parallel_shader_compile' },
    info: { programs },
    properties: { get: (m) => props.get(m) || {} },
    getRenderTarget: () => target,
    setRenderTarget: vi.fn((t) => { target = t }),
    targetsDuringCompile: [],
    compile: vi.fn((subset, camera, scene) => {
      r.targetsDuringCompile.push(target)
      const mats = new Set()
      subset.traverse((o) => {
        const m = o.material
        const key = `${m.id}:${m.version}:${r.toneMapping}:${target ? 1 : 0}`
        if (!programs.some((p) => p.key === key)) {
          const p = { key, ready: false, isReady() { return this.ready } }
          programs.push(p)
          props.set(m, { currentProgram: p })
        }
        mats.add(m)
      })
      return mats
    }),
  }
  return r
}

function sceneWith(...materials) {
  const scene = new THREE.Scene()
  scene.add(new THREE.DirectionalLight())
  const meshes = materials.map((m) => {
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(), m)
    scene.add(mesh)
    return mesh
  })
  return { scene, meshes, camera: new THREE.PerspectiveCamera() }
}

describe('shader warm-up (no freeze while new shaders compile)', () => {
  it('draws straight away when the GPU cannot compile in the background (the old behaviour)', () => {
    const r = fakeRenderer({ parallel: false })
    const { scene, camera } = sceneWith(new THREE.MeshStandardMaterial())
    const w = createShaderWarmup()
    expect(w.ready(r, scene, camera)).toBe(true)
    expect(r.compile).not.toHaveBeenCalled()
  })

  it('holds the frame while new shaders compile, then draws once they are ready', () => {
    const r = fakeRenderer()
    const { scene, camera } = sceneWith(new THREE.MeshStandardMaterial())
    const w = createShaderWarmup()
    expect(w.ready(r, scene, camera, { now: 0 })).toBe(false)
    expect(w.isWaiting()).toBe(true)
    expect(w.ready(r, scene, camera, { now: 50 })).toBe(false)
    r.info.programs.forEach((p) => { p.ready = true })
    expect(w.ready(r, scene, camera, { now: 100 })).toBe(true)
    // nothing changed since: no second compile pass
    expect(w.ready(r, scene, camera, { now: 120 })).toBe(true)
    expect(r.compile).toHaveBeenCalledTimes(1)
  })

  it('only compiles what will be drawn (hidden objects are left alone)', () => {
    const r = fakeRenderer()
    const shown = new THREE.MeshStandardMaterial()
    const hidden = new THREE.MeshStandardMaterial()
    const { scene, camera, meshes } = sceneWith(shown, hidden)
    meshes[1].visible = false
    createShaderWarmup().ready(r, scene, camera)
    expect(r.info.programs.map((p) => p.key.split(':')[0])).toEqual([String(shown.id)])
  })

  it('checks again when something that picks shaders changes: the film look, or a material rebuilt', () => {
    const r = fakeRenderer()
    const mat = new THREE.MeshStandardMaterial()
    const { scene, camera } = sceneWith(mat)
    const w = createShaderWarmup()
    const settle = () => { w.ready(r, scene, camera); r.info.programs.forEach((p) => { p.ready = true }); w.ready(r, scene, camera) }
    settle()
    r.toneMapping = THREE.AgXToneMapping
    expect(w.ready(r, scene, camera)).toBe(false)
    settle()
    mat.needsUpdate = true
    expect(w.ready(r, scene, camera)).toBe(false)
    expect(r.compile).toHaveBeenCalledTimes(3)
  })

  it('ignores the version churn three causes on transparent double-sided materials every frame', () => {
    const r = fakeRenderer()
    const hair = new THREE.MeshStandardMaterial({ transparent: true, side: THREE.DoubleSide })
    const { scene, camera, meshes } = sceneWith(hair)
    const drawn = [meshes[0]]
    const before = shaderFingerprint(r, scene, drawn)
    hair.needsUpdate = true
    hair.needsUpdate = true
    expect(shaderFingerprint(r, scene, drawn)).toBe(before)
  })

  it('compiles the off-screen variant into a scratch target when camera effects draw the scene, and puts the target back', () => {
    const r = fakeRenderer()
    const { scene, camera } = sceneWith(new THREE.MeshStandardMaterial())
    const w = createShaderWarmup()
    w.ready(r, scene, camera, { offscreen: true })
    expect(r.targetsDuringCompile[0]).toBeInstanceOf(THREE.WebGLRenderTarget)
    expect(r.getRenderTarget()).toBe(null)
    w.dispose()
  })

  it('never holds the old frame for ever', () => {
    const r = fakeRenderer()
    const { scene, camera } = sceneWith(new THREE.MeshStandardMaterial())
    const w = createShaderWarmup()
    expect(w.ready(r, scene, camera, { now: 0 })).toBe(false)
    expect(w.ready(r, scene, camera, { now: MAX_WAIT_MS + 1 })).toBe(true)
  })
})

describe('Advanced lighting switch (glass)', () => {
  function glassModel() {
    const original = new THREE.MeshStandardMaterial({ color: 0xffffff })
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(), original)
    const model = { meshes: [mesh] }
    recordOriginalMaterials(model)
    const overrides = { [mesh.uuid]: { slots: { 0: presetPatch('glass') } } }
    return { model, mesh, overrides }
  }

  it('is off by default in the store', async () => {
    const { useStore } = await import('../store.js')
    expect(useStore.getState().advancedLighting).toBe(false)
  })

  it('off: glass is plain see-through, with no refraction pass', () => {
    setSurfaceAdvancedLighting(false)
    const { model, mesh, overrides } = glassModel()
    applyMaterials(model, { mode: 'realistic', overrides })
    expect(mesh.material.transmission).toBe(0)
    expect(mesh.material.transparent).toBe(true)
    expect(mesh.material.opacity).toBeLessThan(1)
  })

  it('on: glass refracts again, and switching back off undoes it', () => {
    const { model, mesh, overrides } = glassModel()
    setSurfaceAdvancedLighting(true)
    try {
      applyMaterials(model, { mode: 'realistic', overrides })
      expect(mesh.material.transmission).toBe(1)
      expect(mesh.material.opacity).toBe(1)
    } finally {
      setSurfaceAdvancedLighting(false)
    }
    applyMaterials(model, { mode: 'realistic', overrides })
    expect(mesh.material.transmission).toBe(0)
    expect(mesh.material.opacity).toBeLessThan(1)
  })
})
