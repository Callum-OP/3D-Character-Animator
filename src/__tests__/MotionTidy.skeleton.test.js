import { describe, it, expect } from 'vitest'
import { buildSkeleton } from '../three/motionTidy/skeleton.js'

// A small Mixamo-style rig built from plain duck-typed bones (name, parent,
// children, quaternion, position, isBone) — no real THREE.Object3D needed
// since classifyBone/buildSkeleton only read those fields.
function bone(name, parent, position = { x: 0, y: 0, z: 0 }) {
  const b = { name, parent: parent || null, children: [], quaternion: { x: 0, y: 0, z: 0, w: 1 }, position, isBone: true }
  if (parent) parent.children.push(b)
  return b
}

function buildHumanoid({ withFeet = true } = {}) {
  const hips = bone('Hips', null)
  const spine = bone('Spine', hips, { x: 0, y: 0.1, z: 0 })
  const spine1 = bone('Spine1', spine, { x: 0, y: 0.1, z: 0 })
  const spine2 = bone('Spine2', spine1, { x: 0, y: 0.1, z: 0 })
  const neck = bone('Neck', spine2, { x: 0, y: 0.1, z: 0 })
  const head = bone('Head', neck, { x: 0, y: 0.1, z: 0 })
  const lShoulder = bone('LeftShoulder', spine2, { x: 0.1, y: 0, z: 0 })
  const lArm = bone('LeftArm', lShoulder, { x: 0.1, y: 0, z: 0 })
  const lForeArm = bone('LeftForeArm', lArm, { x: 0.25, y: 0, z: 0 })
  const lHand = bone('LeftHand', lForeArm, { x: 0.25, y: 0, z: 0 })
  const lThumb1 = bone('LeftHandThumb1', lHand, { x: 0.02, y: 0, z: 0.02 })
  const lThumb2 = bone('LeftHandThumb2', lThumb1, { x: 0.02, y: 0, z: 0.02 })
  const rShoulder = bone('RightShoulder', spine2, { x: -0.1, y: 0, z: 0 })
  const rArm = bone('RightArm', rShoulder, { x: -0.1, y: 0, z: 0 })
  const rForeArm = bone('RightForeArm', rArm, { x: -0.25, y: 0, z: 0 })
  const rHand = bone('RightHand', rForeArm, { x: -0.25, y: 0, z: 0 })
  const lUpLeg = bone('LeftUpLeg', hips, { x: 0.1, y: -0.05, z: 0 })
  const lLeg = bone('LeftLeg', lUpLeg, { x: 0, y: -0.45, z: 0 })
  const rUpLeg = bone('RightUpLeg', hips, { x: -0.1, y: -0.05, z: 0 })
  const rLeg = bone('RightLeg', rUpLeg, { x: 0, y: -0.45, z: 0 })
  const bones = [hips, spine, spine1, spine2, neck, head, lShoulder, lArm, lForeArm, lHand, lThumb1, lThumb2,
    rShoulder, rArm, rForeArm, rHand, lUpLeg, lLeg, rUpLeg, rLeg]
  if (withFeet) {
    const lFoot = bone('LeftFoot', lLeg, { x: 0, y: -0.45, z: 0 })
    const lToe = bone('LeftToeBase', lFoot, { x: 0, y: 0, z: 0.15 })
    const rFoot = bone('RightFoot', rLeg, { x: 0, y: -0.45, z: 0 })
    const rToe = bone('RightToeBase', rFoot, { x: 0, y: 0, z: 0.15 })
    bones.push(lFoot, lToe, rFoot, rToe)
  }
  return bones
}

describe('motionTidy/skeleton buildSkeleton', () => {
  it('classifies a well-named rig with no missing core slots', () => {
    const sk = buildSkeleton(buildHumanoid())
    expect(sk.missing).toEqual([])
    expect(sk.hips).toBe('Hips')
    expect(sk.neck).toBe('Neck')
    expect(sk.head).toBe('Head')
  })

  it('orders bones root-first (parents before children)', () => {
    const sk = buildSkeleton(buildHumanoid())
    const idx = (name) => sk.order.indexOf(name)
    expect(idx('Hips')).toBeLessThan(idx('Spine'))
    expect(idx('Spine')).toBeLessThan(idx('Spine1'))
    expect(idx('LeftUpLeg')).toBeLessThan(idx('LeftLeg'))
    expect(idx('LeftLeg')).toBeLessThan(idx('LeftFoot'))
  })

  it('builds leg and arm chains in root-to-leaf order', () => {
    const sk = buildSkeleton(buildHumanoid())
    expect(sk.chains.legs.L).toEqual(['LeftUpLeg', 'LeftLeg', 'LeftFoot', 'LeftToeBase'])
    expect(sk.chains.legs.R).toEqual(['RightUpLeg', 'RightLeg', 'RightFoot', 'RightToeBase'])
    expect(sk.chains.arms.L).toEqual(['LeftShoulder', 'LeftArm', 'LeftForeArm', 'LeftHand'])
    expect(sk.chains.arms.R).toEqual(['RightShoulder', 'RightArm', 'RightForeArm', 'RightHand'])
  })

  it('builds the spine chain root-to-leaf', () => {
    const sk = buildSkeleton(buildHumanoid())
    expect(sk.spineChain).toEqual(['Spine', 'Spine1', 'Spine2'])
  })

  it('pairs left/right bones both ways', () => {
    const sk = buildSkeleton(buildHumanoid())
    expect(sk.pairs.get('LeftFoot')).toBe('RightFoot')
    expect(sk.pairs.get('RightFoot')).toBe('LeftFoot')
    expect(sk.pairs.get('LeftHand')).toBe('RightHand')
  })

  it('finds fingers under the correct hand, excluding the hand bone itself', () => {
    const sk = buildSkeleton(buildHumanoid())
    expect(sk.fingers.get('L')).toEqual(['LeftHandThumb1', 'LeftHandThumb2'])
    expect(sk.fingers.has('R')).toBe(false)
    expect(sk.bySlot.get('hand.L')).not.toContain('LeftHandThumb1')
  })

  it('degrades gracefully and warns when feet are missing', () => {
    const sk = buildSkeleton(buildHumanoid({ withFeet: false }))
    expect(sk.missing).toContain('foot.L')
    expect(sk.missing).toContain('foot.R')
    expect(sk.warnings.some((w) => /feet/i.test(w))).toBe(true)
    // Legs still resolve as far as they go.
    expect(sk.chains.legs.L).toEqual(['LeftUpLeg', 'LeftLeg'])
  })

  it('returns an empty-but-safe skeleton for no bones', () => {
    const sk = buildSkeleton([])
    expect(sk.order).toEqual([])
    expect(sk.warnings.length).toBeGreaterThan(0)
  })

  it('records rest pose and bone length per bone', () => {
    const sk = buildSkeleton(buildHumanoid())
    const upLeg = sk.byName.get('LeftUpLeg')
    expect(upLeg.restQuat).toEqual({ x: 0, y: 0, z: 0, w: 1 })
    expect(upLeg.length).toBeCloseTo(0.45, 5) // distance to LeftLeg
    expect(upLeg.parent).toBe('Hips')
    expect(upLeg.children).toEqual(['LeftLeg'])
  })
})
