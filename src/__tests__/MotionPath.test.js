import { describe, it, expect, beforeEach } from 'vitest'
import * as THREE from 'three'
import { useStore } from '../store.js'
import { motionPathTimes } from '../three/motionPath.js'
import {
  initAnimation, setAnimationModel, selectEdit, scrub, stop, getMotionPathMoment, withActiveCharacterPoses,
} from '../three/animation.js'
import { initObjects, addObject, disposeObjects, getObjectMotionPathMoment, withObjectPoses } from '../three/objects.js'

const quatX = (angle) => new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), angle)

describe('motionPathTimes', () => {
  it('gives the frame before and the frame after', () => {
    const out = motionPathTimes(1, { fps: 24, count: 1, gap: 1, duration: 2 })
    expect(out.map((g) => g.side)).toEqual(['before', 'after'])
    expect(out[0].time).toBeCloseTo(1 - 1 / 24)
    expect(out[1].time).toBeCloseTo(1 + 1 / 24)
  })

  it('spaces several outlines, nearest last and strongest', () => {
    const before = motionPathTimes(1, { fps: 10, count: 3, gap: 2, duration: 2 }).filter((g) => g.side === 'before')
    expect(before.map((g) => +g.time.toFixed(3))).toEqual([0.4, 0.6, 0.8])
    expect(before[2].opacity).toBe(1)
    expect(before[0].opacity).toBeLessThan(before[1].opacity)
  })

  it('dims every outline by the chosen visibility, which stays between 5% and 100%', () => {
    const at = (visibility) => motionPathTimes(1, { fps: 24, count: 2, gap: 1, duration: 2, visibility }).map((g) => g.opacity)
    at(0.5).forEach((opacity, i) => expect(opacity).toBeCloseTo(at(1)[i] / 2))
    const set = (n) => { useStore.getState().setMotionPathOpacity(n); return useStore.getState().motionPathOpacity }
    expect([set(0.01), set(0.6), set(3)]).toEqual([0.05, 0.6, 1])
  })

  it('stays inside the animation', () => {
    expect(motionPathTimes(0, { fps: 24, count: 2, gap: 1, duration: 1 }).map((g) => g.side)).toEqual(['after', 'after'])
    expect(motionPathTimes(1, { fps: 24, count: 2, gap: 1, duration: 1 }).map((g) => g.side)).toEqual(['before', 'before'])
    expect(motionPathTimes(0, { fps: 24, count: 1, gap: 1, duration: 0 })).toEqual([])
  })
})

describe('posing the character for its outlines', () => {
  let root, arm, spare
  beforeEach(() => {
    initAnimation({
      requestRender() {}, setContinuousRender() {}, suspendPosing() {}, resumePosing() {}, onTime() {}, onEnded() {},
    })
    root = new THREE.Group()
    arm = new THREE.Bone()
    arm.name = 'Arm'
    spare = new THREE.Bone()
    spare.name = 'Spare'
    root.add(arm, spare)
    setAnimationModel({ root, bones: [arm, spare], meshes: [], clips: [] }, 'motion-path')
    selectEdit({
      tracks: { Arm: [{ time: 0, quat: quatX(0).toArray() }, { time: 1, quat: quatX(1).toArray() }] },
      root: [{ time: 0, pos: [0, 0, 0], quat: [0, 0, 0, 1] }, { time: 1, pos: [10, 0, 0], quat: [0, 0, 0, 1] }],
    }, 1)
  })

  it('shows the animation at each moment and puts an unkeyed edit back', () => {
    scrub(0.5)
    const edited = quatX(-0.7)
    arm.quaternion.copy(edited) // posed by hand, not keyed yet
    spare.quaternion.copy(quatX(0.3)) // not in the animation at all
    const seen = []
    withActiveCharacterPoses([{ time: 0.25 }, { time: 0.75 }], () => {
      seen.push({ x: root.position.x, arm: arm.quaternion.angleTo(quatX(0)), spare: spare.quaternion.angleTo(quatX(0.3)) })
    })
    expect(seen.map((s) => +s.x.toFixed(4))).toEqual([2.5, 7.5])
    expect(seen[0].arm).toBeCloseTo(0.25)
    expect(seen[1].arm).toBeCloseTo(0.75)
    expect(seen[1].spare).toBeCloseTo(0)
    expect(arm.quaternion.toArray()).toEqual(edited.toArray())
    expect(root.position.x).toBeCloseTo(5)
    expect(getMotionPathMoment()).toEqual({ time: 0.5, duration: 1 })
  })

  it('restores the character even when drawing fails', () => {
    scrub(0.5)
    expect(() => withActiveCharacterPoses([{ time: 0 }], () => { throw new Error('gl') })).toThrow('gl')
    expect(root.position.x).toBeCloseTo(5)
  })

  it('has nothing to show while stopped', () => {
    stop()
    expect(getMotionPathMoment()).toBe(null)
  })
})

describe('placing a keyed object for its outlines', () => {
  it('follows its keys and returns it to where it was', () => {
    const scene = new THREE.Scene()
    const canvas = document.createElement('canvas')
    initObjects({ scene, camera: new THREE.PerspectiveCamera(), renderer: { domElement: canvas }, controls: {}, requestRender() {} })
    const root = new THREE.Group()
    root.add(new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial()))
    const { id } = addObject({ root, meshes: root.children.slice(), clips: [] }, 'Box', 'glb', null, 'box-key')
    const key = (time, x) => ({ time, position: [x, 0, 0], quaternion: [0, 0, 0, 1], scale: [1, 1, 1] })
    useStore.setState({ objectAnimData: { 'box-key': [key(0, 0)] }, objectAnimTime: 0.5, objectAnimDuration: 1 })
    expect(getObjectMotionPathMoment(id)).toBe(null) // one key: it never moves
    useStore.setState({ objectAnimData: { 'box-key': [key(0, 0), key(1, 4)] } })
    expect(getObjectMotionPathMoment(id)).toEqual({ time: 0.5, duration: 1 })
    root.position.set(9, 9, 9)
    const seen = []
    withObjectPoses(id, [{ time: 0.25 }, { time: 0.75 }], (_, r) => seen.push(r.position.x))
    expect(seen).toEqual([1, 3])
    expect(root.position.toArray()).toEqual([9, 9, 9])
    disposeObjects()
    useStore.setState({ objectAnimData: {}, objectAnimTime: 0 })
  })
})
