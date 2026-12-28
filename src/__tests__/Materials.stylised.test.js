import { beforeAll, describe, expect, it } from 'vitest'
import * as THREE from 'three'
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js'
import { recordOriginalMaterials, applyMaterials, disposeGeneratedMaterials } from '../three/materials.js'
import { hasLowPolyHook, hasPaintedHook } from '../three/stylisedShading.js'
import { installLowPolyRendering, lowPolyBudget, showLowPoly } from '../three/lowPoly.js'
import { ensureDecimatorReady, triangleCount } from '../three/decimate.js'
import { stripAppMaterialData } from '../three/materialUserData.js'
import { LOOK_HISTORY_KEYS } from '../three/lookHistory.js'
import { MODES, STYLE_PRESETS } from '../panels/MaterialPanel.jsx'
import { STYLE_OPTIONS } from '../panels/rowMenus.js'

const preset = (label) => STYLE_PRESETS.find((p) => p.label === label).config

function build(geometry = new THREE.SphereGeometry(1, 64, 48), material = new THREE.MeshStandardMaterial({ color: 0x884422 })) {
  const mesh = new THREE.Mesh(geometry, material)
  new THREE.Group().add(mesh)
  const model = { meshes: [mesh] }
  recordOriginalMaterials(model)
  return { model, mesh, geometry }
}

function compile(mat) {
  const lib = THREE.ShaderLib.toon
  const shader = { uniforms: THREE.UniformsUtils.clone(lib.uniforms), vertexShader: lib.vertexShader, fragmentShader: lib.fragmentShader }
  mat.onBeforeCompile(shader, {})
  return shader
}

// What a render draws with.
function drawn(mesh) {
  const restore = showLowPoly()
  const geometry = mesh.geometry
  restore()
  return geometry
}

beforeAll(() => ensureDecimatorReady())

describe('the new styles', () => {
  it('2D Anime is exactly Hard Anime with the Toon shading picked', () => {
    expect(preset('2D Anime')).toEqual({ ...preset('Hard Anime'), materialMode: 'drawn' })
  })

  it('are offered as presets, lighting modes and per-prop styles, and their settings undo', () => {
    for (const mode of ['painted', 'lowpoly']) {
      expect(MODES.map((m) => m.value)).toContain(mode)
      expect(STYLE_OPTIONS.map((m) => m.value)).toContain(mode)
    }
    expect(preset('Hand-Painted').materialMode).toBe('painted')
    expect(preset('Low-Poly').materialMode).toBe('lowpoly')
    expect(LOOK_HISTORY_KEYS).toEqual(expect.arrayContaining(['lowPolyDetail', 'paintStrength', 'paintSize']))
  })

  it.each([['painted', hasPaintedHook], ['lowpoly', hasLowPolyHook]])('%s has its own cached material and shader', (mode, has) => {
    const { model, mesh } = build()
    applyMaterials(model, { mode })
    const mat = mesh.material
    expect(has(mat)).toBe(true)
    const f = compile(mat).fragmentShader
    expect(f.indexOf('vec3 styTone')).toBeGreaterThan(0)
    expect(f.indexOf('vec3 styTone')).toBeLessThan(f.indexOf('#include <opaque_fragment>'))
    applyMaterials(model, { mode: 'toon' })
    expect(has(mesh.material)).toBe(false)
    applyMaterials(model, { mode })
    expect(mesh.material).toBe(mat)
    let freed = false
    mat.addEventListener('dispose', () => { freed = true })
    stripAppMaterialData(mat)
    expect(mat.userData.stylisedUniforms).toBeUndefined()
    disposeGeneratedMaterials(model)
    expect(freed).toBe(true)
  })

  it('brush settings are live uniforms, and brush size ignores the scale a file was made in', () => {
    const { model, mesh } = build()
    applyMaterials(model, { mode: 'painted', paintSize: 1 })
    const u = mesh.material.userData.stylisedUniforms
    const normal = u.paintScale.value
    applyMaterials(model, { mode: 'painted', paintSize: 2, paintStrength: 0 })
    expect(u.paintScale.value).toBeCloseTo(normal / 2)
    expect(u.paintStrength.value).toBe(0)
    mesh.scale.setScalar(0.01)
    applyMaterials(model, { mode: 'painted', paintSize: 1 })
    expect(u.paintScale.value).toBeCloseTo(normal * 0.01)
  })
})

describe('Low-Poly shapes', () => {
  it('draws fewer triangles over the same vertices, and leaves the real model alone', () => {
    const { model, mesh, geometry } = build()
    applyMaterials(model, { mode: 'lowpoly', lowPolyDetail: 0.5 })
    expect(mesh.geometry).toBe(geometry)
    const low = drawn(mesh)
    const middling = triangleCount(low)
    expect(middling).toBeLessThan(triangleCount(geometry) / 2)
    expect(low.attributes.position).toBe(geometry.attributes.position)
    expect(mesh.geometry).toBe(geometry)
    applyMaterials(model, { mode: 'lowpoly', lowPolyDetail: 0 })
    expect(triangleCount(drawn(mesh))).toBeLessThan(middling)
    applyMaterials(model, { mode: 'toon' })
    expect(drawn(mesh)).toBe(geometry)
  })

  it('puts the real shape back even when a draw fails, and copes with a render inside a render', () => {
    const { model, mesh, geometry } = build()
    applyMaterials(model, { mode: 'lowpoly' })
    const seen = []
    const renderer = { render(inner, fail) {
      seen.push(mesh.geometry)
      if (inner) renderer.render(false)
      seen.push(mesh.geometry)
      if (fail) throw new Error('lost')
    } }
    installLowPolyRendering(renderer)
    renderer.render(true)
    expect(new Set(seen).size).toBe(1)
    expect(seen[0]).not.toBe(geometry)
    expect(() => renderer.render(false, true)).toThrow('lost')
    expect(mesh.geometry).toBe(geometry)
    disposeGeneratedMaterials(model)
    expect(drawn(mesh)).toBe(geometry)
  })

  it('follows a copied geometry, and never frees the vertices it borrows', () => {
    const { model, mesh, geometry } = build()
    applyMaterials(model, { mode: 'lowpoly' })
    const first = drawn(mesh)
    let borrowed = null
    first.addEventListener('dispose', () => { borrowed = Object.keys(first.attributes) })
    mesh.geometry = geometry.clone() // soft cloth does this
    const second = drawn(mesh)
    expect(borrowed).toEqual([])
    expect(second.attributes.position).toBe(mesh.geometry.attributes.position)
    mesh.geometry.dispose()
    expect(drawn(mesh)).not.toBe(second)
  })

  it('works on unindexed parts and keeps material groups', () => {
    const g = new THREE.SphereGeometry(1, 48, 32).toNonIndexed()
    const half = Math.floor(g.attributes.position.count / 6) * 3
    g.clearGroups()
    g.addGroup(0, half, 0)
    g.addGroup(half, g.attributes.position.count - half, 1)
    const { model, mesh } = build(g, [new THREE.MeshStandardMaterial(), new THREE.MeshStandardMaterial()])
    applyMaterials(model, { mode: 'lowpoly' })
    const low = drawn(mesh)
    expect(low.groups.map((x) => x.materialIndex)).toEqual([0, 1])
    expect(low.groups[1].start + low.groups[1].count).toBe(low.index.count)
    expect(low.index.count).toBeLessThan(g.attributes.position.count)
  })

  it('keeps small separate pieces, like strands of hair', () => {
    const small = new THREE.SphereGeometry(0.02, 12, 8).translate(3, 0, 0)
    const g = mergeGeometries([new THREE.SphereGeometry(1, 96, 64), small])
    const { model, mesh } = build(g)
    applyMaterials(model, { mode: 'lowpoly', lowPolyDetail: 0 })
    const { index, attributes } = drawn(mesh)
    let kept = 0
    for (let i = 0; i < index.count; i++) if (attributes.position.getX(index.getX(i)) > 2) kept++
    expect(kept / 3).toBeGreaterThanOrEqual(8)
  })

  it('never asks for more triangles than there are', () => {
    expect(lowPolyBudget(50, 1)).toBe(50)
    expect(lowPolyBudget(50000, 0)).toBeLessThan(lowPolyBudget(50000, 1))
  })
})
