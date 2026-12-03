import { describe, expect, it } from 'vitest'
import * as THREE from 'three'
import { analyseHands, analyticHandPose, BASIC_HANDS, handPoseToBoneQuats } from '../three/handPose.js'
import { makeHandRig } from './helpers/syntheticHand.js'

const BONE_RADIUS_PER_LENGTH = 0.36

function segmentDistance(p1, q1, p2, q2) {
  // sampled: plenty accurate for a clearance check
  let best = Infinity
  for (let i = 0; i <= 12; i++) {
    const a = p1.clone().lerp(q1, i / 12)
    for (let j = 0; j <= 12; j++) best = Math.min(best, a.distanceTo(p2.clone().lerp(q2, j / 12)))
  }
  return best
}

function fistClearance(h, rig) {
  const fist = BASIC_HANDS.find((b) => b.id === 'fist')
  const quats = handPoseToBoneQuats(rig, analyticHandPose(rig, fist), 1)
  for (const [name, q] of Object.entries(quats)) h.bones.find((b) => b.name === name).quaternion.set(...q)
  h.hips.updateWorldMatrix(false, true)
  const segs = []
  for (const [finger, chain] of Object.entries(rig.fingers)) {
    const pts = chain.map((b) => b.getWorldPosition(new THREE.Vector3()))
    pts.push(h.tip(finger))
    for (let i = 0; i + 1 < pts.length; i++) segs.push({ finger, i, a: pts[i], b: pts[i + 1], r: BONE_RADIUS_PER_LENGTH * pts[i].distanceTo(pts[i + 1]) })
  }
  let worst = Infinity
  for (const t of segs.filter((s) => s.finger === 'thumb' && s.i >= 1)) {
    for (const o of segs.filter((s) => s.finger !== 'thumb')) {
      worst = Math.min(worst, segmentDistance(t.a, t.b, o.a, o.b) / (t.r + o.r))
    }
  }
  return worst
}

describe('a closed fist', () => {
  for (const side of ['R', 'L']) {
    for (const seed of [1, 2, 3, 4]) {
      it(`${side} hand #${seed}: the thumb crosses over the curled fingers instead of through them`, () => {
        const h = makeHandRig({ side, seed, names: seed % 2 ? 'mixamo' : 'blender' })
        const [rig] = analyseHands(h.bones, h.restQuatOf)
        // distance between the thumb and any finger, as a share of their combined thickness: under 1 means overlapping
        expect(fistClearance(h, rig)).toBeGreaterThan(0.9)
      })
    }
  }

  it('is worked out once per hand, not again on every call', () => {
    const h = makeHandRig({ side: 'R', seed: 1 })
    const [rig] = analyseHands(h.bones, h.restQuatOf)
    const fist = BASIC_HANDS.find((b) => b.id === 'fist')
    analyticHandPose(rig, fist)
    const cached = rig.frame.wrapScale.size
    for (let i = 0; i < 5; i++) analyticHandPose(rig, fist)
    expect(rig.frame.wrapScale.size).toBe(cached)
  })

  it('leaves the bones where they were after measuring', () => {
    const h = makeHandRig({ side: 'L', seed: 2 })
    const [rig] = analyseHands(h.bones, h.restQuatOf)
    const before = h.bones.map((b) => b.quaternion.toArray())
    analyticHandPose(rig, BASIC_HANDS.find((b) => b.id === 'fist'))
    expect(h.bones.map((b) => b.quaternion.toArray())).toEqual(before)
  })
})
