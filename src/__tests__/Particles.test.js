import { describe, it, expect, beforeEach } from 'vitest'
import * as THREE from 'three'
import { useStore } from '../store.js'
import {
  MAX_PARTICLES, PARTICLE_PRESETS, STRIDE, TransformHistory, evaluateParticles, normalizeParticles, previewSettings,
} from '../three/particleMath.js'
import { disposeParticles, particleClock, particlesGlow, updateParticles } from '../three/particles.js'
import {
  initObjects, addParticles, copyObject, pasteObject, disposeObjects, getAllRootsForExport, getObjectsForSave,
  getParticleEntries, setObjectParticles, startObjectAnimation, stopObjectAnimation,
} from '../three/objects.js'

const identity = new THREE.Matrix4().elements
const run = (raw, time, matrixAt = () => identity) => {
  const s = raw.preset && raw.count ? raw : normalizeParticles(raw)
  const out = new Float32Array(MAX_PARTICLES * STRIDE)
  const n = evaluateParticles(s, time, matrixAt, out, 0)
  return { n, out: out.slice(0, n * STRIDE) }
}
const idle = { globalTime: 0, currentTime: 0, objectAnimTime: 0, playback: 'stopped', objectAnimPlaying: false, recording: false, previewing: false }

describe('particle maths', () => {
  it('gives every preset finite, visible particles, the same every time a moment is asked for', () => {
    const up = () => new THREE.Matrix4().makeTranslation(0, 12, 0).elements
    for (const { id } of PARTICLE_PRESETS) {
      const a = run({ preset: id }, 0.5, up)
      run({ preset: id }, 3, up)
      const b = run({ preset: id }, 0.5, up)
      expect(a.n, id).toBeGreaterThan(20)
      expect([...a.out].every(Number.isFinite), id).toBe(true)
      expect(b.out).toEqual(a.out)
    }
  })

  it('has smoke already in the air at 0, but nothing before a later start or long after the end', () => {
    expect(run({ preset: 'smoke' }, 0).n).toBeGreaterThan(50)
    const timed = normalizeParticles({ preset: 'smoke', start: 2, duration: 1 })
    expect(run(timed, 1.99).n).toBe(0)
    expect(run(timed, 2.8).n).toBeGreaterThan(5)
    expect(run(timed, 3 + timed.life + 0.01).n).toBe(0)
  })

  it('fires a burst once, or again and again', () => {
    expect(run({ preset: 'burst' }, 0.3).n).toBeGreaterThan(100)
    expect(run({ preset: 'burst' }, 5.3).n).toBe(0)
    expect(run({ preset: 'burst', every: 5 }, 5.3).n).toBeGreaterThan(100)
    expect(previewSettings(normalizeParticles({ preset: 'burst', start: 9 }))).toMatchObject({ start: 0, every: 1.9 })
  })

  it('drops rain downwards and stops it at the ground', () => {
    const at = new THREE.Matrix4().makeTranslation(0, 6, 0).elements
    const { n, out } = run({ preset: 'rain' }, 1, () => at)
    for (let i = 0; i < n; i++) {
      expect(out[i * STRIDE + 1]).toBeGreaterThanOrEqual(0)
      expect(out[i * STRIDE + 4]).toBeLessThan(0)
    }
  })

  it('keeps gravity pointing down when the effect is turned upside down', () => {
    const turned = new THREE.Matrix4().makeRotationX(Math.PI).elements
    const { n, out } = run({ preset: 'sparks', speed: 0, floor: false }, 0.6, () => turned)
    let y = 0
    for (let i = 0; i < n; i++) y += out[i * STRIDE + 1]
    expect(y / n).toBeLessThan(0)
  })

  it('repairs broken settings', () => {
    const s = normalizeParticles({ preset: 'nope', count: 1e9, size: 'x', life: null, color: 'red', start: -4 })
    expect(s).toMatchObject({ preset: 'smoke', count: MAX_PARTICLES, size: 0.28, life: 4, color: '#c4c4c4', start: 0 })
  })

  it('remembers where a moving effect was', () => {
    const h = new TransformHistory()
    expect(h.at(1)).toBeNull()
    h.record(0, new THREE.Matrix4().makeTranslation(0, 0, 0).elements)
    h.record(0.1, new THREE.Matrix4().makeTranslation(1, 0, 0).elements)
    expect(h.at(0.05)[12]).toBeCloseTo(0.5)
    expect(h.at(0.2)[12]).toBe(1)
    expect(h.at(9)).toBeNull()
  })
})

describe('which moment is shown', () => {
  it('runs live while stopped, and follows the playhead otherwise', () => {
    expect(particleClock(idle).live).toBe(true)
    expect(particleClock(idle, { exact: true })).toMatchObject({ live: false, time: 0 })
    expect(particleClock({ ...idle, playback: 'playing', currentTime: 0.4 })).toMatchObject({ live: false, time: 0.4 })
    expect(particleClock({ ...idle, playback: 'playing', currentTime: 0.4, globalTime: 1.2 }, { globalRunning: true }).time).toBe(1.2)
    expect(particleClock({ ...idle, playback: 'paused', currentTime: 0.7, globalTime: 1.2 }).time).toBe(0.7) // the one that moved
  })

  it('carries on past a loop, but not in a recording or after scrubbing', () => {
    const at = (currentTime, more) => particleClock({ ...idle, playback: 'playing', currentTime, ...more }).offset
    particleClock(idle)
    at(0.9)
    expect(at(0.02)).toBeCloseTo(0.88 + 1 / 60)
    expect(particleClock({ ...idle, playback: 'paused', currentTime: 0.03 }).offset).toBeGreaterThan(0)
    expect(particleClock({ ...idle, playback: 'paused', currentTime: 0.6 }).offset).toBe(0)
    at(0.9)
    expect(at(0.1, { recording: true })).toBe(0)
    particleClock({ ...idle, playback: 'paused', currentTime: 2 }) // paused at the end, then played from the start
    expect(at(0.01)).toBe(0)
  })
})

describe('particle objects', () => {
  let scene, camera
  const draw = (options) => {
    camera.updateMatrixWorld()
    updateParticles(getParticleEntries(), { scene, camera, ...options })
    return scene.children.filter((c) => c.userData.isParticles)
  }
  beforeEach(() => {
    disposeParticles()
    disposeObjects()
    useStore.setState({ ...idle, sceneObjects: [], objectAnimData: {}, objectAttachmentData: {}, objectAnimDuration: 2, characterOrder: [], mode: 'object' })
    scene = new THREE.Scene()
    camera = new THREE.PerspectiveCamera(50, 1, 0.1, 100)
    camera.position.set(0, 1, 5)
    initObjects({
      scene, camera, renderer: { domElement: document.createElement('canvas') }, controls: { enabled: true },
      requestRender() {}, setContinuousRender() {},
    })
  })

  it('draws what exists, hides what is hidden and clears up what is gone', () => {
    addParticles({ preset: 'sparks' }, 'Sparks')
    const [entry] = getParticleEntries()
    let [mesh] = draw()
    expect(mesh.visible).toBe(true)
    expect(mesh.geometry.instanceCount).toBeGreaterThan(20)
    expect(particlesGlow()).toBe(true)
    entry.root.visible = false
    ;[mesh] = draw()
    expect(mesh.visible).toBe(false)
    updateParticles([], { scene, camera })
    expect(scene.children.some((c) => c.userData.isParticles)).toBe(false)
  })

  it('shows its marker only while editing, never in an exported frame', () => {
    addParticles({ preset: 'smoke' }, 'Smoke')
    const marker = () => scene.getObjectByName('Particle marker').visible
    draw()
    expect(marker()).toBe(true)
    draw({ onScreen: false })
    expect(marker()).toBe(false)
    useStore.setState({ mode: 'view' })
    draw()
    expect(marker()).toBe(false)
  })

  it('leaves smoke behind when the effect moves, unless it carries it along', () => {
    const meta = addParticles({ preset: 'smoke', speed: 0, area: 0 }, 'Smoke')
    const [entry] = getParticleEntries()
    const meanX = () => {
      const [mesh] = draw()
      const a = mesh.geometry.attributes.iPos.array
      let x = 0
      for (let i = 0; i < mesh.geometry.instanceCount; i++) x += a[i * 3]
      return x / mesh.geometry.instanceCount
    }
    const play = () => {
      for (let f = 1; f <= 60; f++) {
        entry.root.position.x = f / 6
        useStore.setState({ objectAnimPlaying: true, objectAnimTime: f / 30 })
        draw()
      }
      return meanX()
    }
    expect(play()).toBeLessThan(7)
    setObjectParticles(meta.id, { ...entry.particles, follow: true })
    expect(play()).toBeGreaterThan(9.5)
  })

  it('saves and copies its settings, and stays out of 3D exports', () => {
    const meta = addParticles({ preset: 'swirl', count: 42 }, 'Swirl')
    expect(getObjectsForSave({})[0]).toMatchObject({ kind: 'particles', name: 'Swirl', particles: { preset: 'swirl', count: 42 } })
    expect(getAllRootsForExport()).toEqual([])
    copyObject(meta.id)
    expect(pasteObject()).toMatchObject({ kind: 'particles', particles: { count: 42 } })
    expect(getParticleEntries()).toHaveLength(2)
  })

  it('can be played by itself, but not as extra motion next to a playing character', () => {
    addParticles({ preset: 'rain' }, 'Rain')
    expect(startObjectAnimation()).toBe(2)
    stopObjectAnimation()
    useStore.setState({ playback: 'playing' })
    expect(startObjectAnimation()).toBe(0)
  })
})
