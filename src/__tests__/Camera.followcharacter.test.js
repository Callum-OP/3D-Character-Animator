import { describe, it, expect, beforeEach } from 'vitest'
import * as THREE from 'three'
import { followCharacter, findHip, followedSinceRest } from '../three/followCharacter.js'

let root, hip, camera, target, options
const frame = (over = {}) => followCharacter({ ...options, ...over })
const at = (x, y, z) => hip.position.set(x, y, z)
const bone = (name) => Object.assign(new THREE.Bone(), { name })

beforeEach(() => {
  followCharacter({ on: false })
  root = new THREE.Group()
  hip = bone('mixamorigHips')
  root.add(hip)
  at(0, 1, 0)
  camera = new THREE.PerspectiveCamera()
  camera.position.set(0, 1.5, 4)
  target = new THREE.Vector3(0, 1, 0)
  options = { on: true, root, bones: [bone('Root'), hip], camera, target, moment: 'stopped|0' }
  frame({ stopped: true })
})

describe('main camera follows the active character', () => {
  it('moves the view and what it orbits around exactly as far as the character walked', () => {
    at(0.5, 1, 3)
    expect(frame({ moment: 'paused|1' })).toBe(true)
    expect(camera.position.toArray()).toEqual([0.5, 1.5, 7])
    expect(target.toArray()).toEqual([0.5, 1, 3])
  })

  it('comes back when the timeline goes back, whatever the steps in between, and keeps an orbit made on the way', () => {
    for (let i = 1; i <= 24; i++) {
      at(0, 1 + 0.03 * Math.sin(i), i / 8)
      frame({ moment: `t${i}` })
    }
    camera.position.x += 2 // the person orbits / pans
    at(0, 1, 0)
    frame({ moment: 't0' })
    expect(camera.position.distanceTo(new THREE.Vector3(2, 1.5, 4))).toBeLessThan(1e-9)
  })

  it('ignores the bob of a walk but follows a real climb', () => {
    at(0, 1.04, 0)
    frame({ moment: 'a' })
    expect(Math.abs(camera.position.y - 1.5)).toBeLessThan(0.001)
    at(0, 4, 0)
    frame({ moment: 'b' })
    expect(camera.position.y - 1.5).toBeGreaterThan(2.7)
  })

  it('leaves the view alone when the character is dragged or posed at the same moment', () => {
    root.position.x = 5
    expect(frame()).toBe(false)
    expect(camera.position.x).toBe(0)
    root.position.x = 6 // and the timeline then carries on from there
    frame({ moment: 't1' })
    expect(camera.position.x).toBe(1)
  })

  it('does nothing when off, and does not jump when switched on, or to another character', () => {
    at(0, 1, 3)
    frame({ on: false, moment: 'x' })
    frame({ moment: 'y' })
    const other = new THREE.Group()
    other.position.x = 9
    frame({ root: other, bones: [], moment: 'z' })
    expect(camera.position.toArray()).toEqual([0, 1.5, 4])
  })

  it('knows how far the view is from its place at rest, for saving', () => {
    at(0, 1, 3)
    frame({ moment: 't1' })
    expect(followedSinceRest().z).toBeCloseTo(3)
    at(0, 1, 0)
    frame({ moment: 'stopped|0', stopped: true })
    expect(followedSinceRest().length()).toBeCloseTo(0)
  })

  it('prefers the hips over a root bone', () => {
    expect(findHip([bone('Root'), bone('LeftUpLeg'), bone('Hips')]).name).toBe('Hips')
    expect(findHip([bone('Root'), bone('Head')]).name).toBe('Root')
    expect(findHip([])).toBe(null)
  })
})
