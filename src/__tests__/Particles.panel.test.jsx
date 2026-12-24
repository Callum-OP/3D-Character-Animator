import { describe, it, expect, beforeEach } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'
import * as THREE from 'three'
import { useStore } from '../store.js'
import { initObjects, getParticleEntries, undo as undoObject } from '../three/objects.js'
import { getAllTimelineDuration, getProjectData, removeObjectById, setParticleSettings } from '../three/scene.js'
import { redoScene, undoScene } from '../three/sceneHistory.js'
import ObjectsPanel from '../panels/ObjectsPanel.jsx'
import { objectMenu } from '../panels/rowMenus.js'

const current = () => useStore.getState().sceneObjects.find((o) => o.kind === 'particles')

describe('particles in the Objects panel', () => {
  beforeEach(() => {
    for (const o of useStore.getState().sceneObjects) removeObjectById(o.id, false)
    initObjects({
      scene: new THREE.Scene(), camera: new THREE.PerspectiveCamera(), renderer: { domElement: document.createElement('canvas') },
      controls: { enabled: true }, requestRender() {}, setContinuousRender() {},
    })
  })

  it('adds an effect, changes it as one undo step per drag, and removes it with undo', () => {
    render(<ObjectsPanel />)
    fireEvent.change(screen.getByLabelText('Add particles'), { target: { value: 'sparks' } })
    expect(current()).toMatchObject({ name: 'Sparks', particles: { preset: 'sparks' } })
    const before = current().particles.life
    fireEvent.change(screen.getByRole('slider', { name: 'Lifetime', hidden: true }), { target: { value: 0.5 } })
    fireEvent.change(screen.getByRole('slider', { name: 'Lifetime', hidden: true }), { target: { value: 0.7 } })
    expect(current().particles.life).toBeGreaterThan(6)
    expect(getParticleEntries()[0].particles).toBe(current().particles)
    undoScene()
    expect(current().particles.life).toBe(before)
    redoScene()
    expect(current().particles.life).toBeGreaterThan(6)
    undoScene()
    undoObject()
    expect(current()).toBeUndefined()
  })

  it('makes the scene playable, is saved with it, and keeps its timing when the effect is swapped', () => {
    render(<ObjectsPanel />)
    fireEvent.change(screen.getByLabelText('Add particles'), { target: { value: 'smoke' } })
    expect(getAllTimelineDuration()).toBe(useStore.getState().objectAnimDuration)
    setParticleSettings(current().id, { start: 1.5 })
    setParticleSettings(current().id, { preset: 'rain' })
    expect(current().particles).toMatchObject({ preset: 'rain', count: 1200, start: 1.5 })
    expect(getProjectData().objects).toMatchObject([{ kind: 'particles', particles: { preset: 'rain' } }])
    const labels = objectMenu([current()], { boneNames: [] }).items.map((i) => i.header || i.label)
    expect(labels).toContain('Duplicate')
    expect(labels).not.toContain('Light & shadow')
  })
})
