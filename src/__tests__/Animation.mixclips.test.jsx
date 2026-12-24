import { describe, it, expect, beforeEach, vi } from 'vitest'
import * as THREE from 'three'
import { render, screen, fireEvent, cleanup } from '@testing-library/react'
import { initAnimation, setAnimationModel, mixClips, findClip, getMixInfo, getClipDuration } from '../three/animation.js'
import { partBones, layOutKeys } from '../three/mixClips.js'
import MixClipsSection from '../panels/MixClipsSection.jsx'

const X = new THREE.Vector3(1, 0, 0)
const Y = new THREE.Vector3(0, 1, 0)
const q = (axis, a) => new THREE.Quaternion().setFromAxisAngle(axis, a)
const FPS = 30
let bones, root

const bone = (name, parent, pos) => {
  const b = new THREE.Bone()
  b.name = name
  b.position.set(...pos)
  parent.add(b)
  bones.push(b)
  return b
}
// samples f(t) over a clip
const quats = (name, dur, f, n = 24) => new THREE.QuaternionKeyframeTrack(`${name}.quaternion`,
  Array.from({ length: n + 1 }, (_, i) => (i / n) * dur), Array.from({ length: n + 1 }, (_, i) => f((i / n) * dur).toArray()).flat())
const path = (dur, f, n = 24) => new THREE.VectorKeyframeTrack('Hips.position',
  Array.from({ length: n + 1 }, (_, i) => (i / n) * dur), Array.from({ length: n + 1 }, (_, i) => f((i / n) * dur)).flat())

// A walk cycle: legs swing, hips go forwards at `speed`, everything facing `heading`.
const gait = (name, dur, swing, speed, { heading = 0, phase = 0, from = [0, 1, 0], height = 1 } = {}) => {
  const leg = (sign) => (t) => q(X, sign * swing * Math.sin((2 * Math.PI * t) / dur + phase))
  return new THREE.AnimationClip(name, dur, [
    path(dur, (t) => [from[0] + Math.sin(heading) * speed * t, height, from[2] + Math.cos(heading) * speed * t]),
    quats('Hips', dur, () => q(Y, heading)),
    quats('LeftUpLeg', dur, leg(1)),
    quats('RightUpLeg', dur, leg(-1)),
    quats('RightArm', dur, leg(0.5)),
  ])
}

function setup() {
  bones = []
  root = new THREE.Group()
  const hips = bone('Hips', root, [0, 1, 0])
  const spine = bone('Spine', hips, [0, 0.2, 0])
  const arm = (side, x) => { const s = bone(`${side}Arm`, spine, [x, 0.3, 0]); return bone(`${side}HandIndex1`, bone(`${side}Hand`, s, [x, 0, 0]), [x / 4, 0, 0]) }
  arm('Left', 0.3)
  arm('Right', -0.3)
  bone('Hair', bone('Head', bone('Neck', spine, [0, 0.4, 0]), [0, 0.1, 0]), [0, 0.2, 0])
  bone('LeftFoot', bone('LeftUpLeg', hips, [0.1, 0, 0]), [0, -1, 0])
  bone('RightFoot', bone('RightUpLeg', hips, [-0.1, 0, 0]), [0, -1, 0])
  const skinned = new THREE.SkinnedMesh(new THREE.BufferGeometry(), new THREE.MeshBasicMaterial())
  const skeleton = new THREE.Skeleton(bones)
  skinned.bind(skeleton)
  root.add(skinned)
  const wave = new THREE.AnimationClip('Wave', 1.5, [quats('RightArm', 1.5, (t) => q(X, -2 * Math.sin((Math.PI * t) / 1.5)))])
  const clips = [
    gait('Walk', 1, 0.5, 1), gait('Run', 0.6, 0.9, 3, { heading: Math.PI / 2, from: [7, 1, 4], phase: Math.PI, height: 1 }), wave,
    new THREE.AnimationClip('Salute', 0.1, [quats('RightArm', 0.1, () => q(X, -1), 2)]),
    new THREE.AnimationClip('Fall', 2, [quats('Spine', 2, (t) => q(X, t / 2)), path(2, () => [0, 1, 0])]),
  ]
  initAnimation({ requestRender() {}, suspendPosing() {}, resumePosing() {}, onTime() {}, setContinuousRender() {}, onEnded() {} })
  setAnimationModel({ root, bones, skinnedMeshes: [skinned], meshes: [], skeleton, clips, info: {} }, 1)
}

const values = (clip, track) => {
  const t = clip.tracks.find((x) => x.name === track)
  const size = t.getValueSize()
  return Array.from(t.times, (time, i) => ({ time, v: Array.from(t.values.slice(i * size, i * size + size)) }))
}
const biggestTurn = (clip, track) => {
  const k = values(clip, track)
  let worst = 0
  for (let i = 1; i < k.length; i++) worst = Math.max(worst, new THREE.Quaternion().fromArray(k[i].v).angleTo(new THREE.Quaternion().fromArray(k[i - 1].v)))
  return worst
}

beforeEach(setup)

describe('one clip, then the other', () => {
  const recipe = { kind: 'sequence', first: 'Walk', second: 'Run', firstSeconds: 3, secondSeconds: 2, fade: 0.4 }

  it('repeats short loops for as long as asked', () => {
    expect(getMixInfo('Walk')).toEqual({ duration: 1, loops: true, still: false })
    expect(getMixInfo('Fall').loops).toBe(false)
    const { name, duration } = mixClips(recipe, FPS)
    expect(name).toBe('Walk to Run')
    expect(Math.abs(duration - 5)).toBeLessThanOrEqual(0.51) // the change slides up to half a step to match the legs
    expect(findClip(name).duration).toBeCloseTo(duration)
  })

  it('travels on in a straight line, speeding up smoothly, whatever way each clip faced', () => {
    const clip = findClip(mixClips(recipe, FPS).name)
    const p = values(clip, 'Hips.position')
    const speed = p.slice(1).map((k, i) => (k.v[2] - p[i].v[2]) / (k.time - p[i].time))
    expect(speed[0]).toBeCloseTo(1, 2)
    expect(speed.at(-1)).toBeCloseTo(3, 2)
    for (let i = 1; i < speed.length; i++) {
      expect(speed[i]).toBeGreaterThan(0.95)
      expect(Math.abs(speed[i] - speed[i - 1])).toBeLessThan(0.4)
    }
    for (const k of p) {
      expect(Math.abs(k.v[0])).toBeLessThan(1e-4) // never drifts sideways
      expect(k.v[1]).toBeCloseTo(1, 4)
    }
    expect(biggestTurn(clip, 'LeftUpLeg.quaternion')).toBeLessThan(0.9 * ((2 * Math.PI) / 0.6 / FPS) * 1.4)
  })

  it('changes over where the legs agree', () => {
    // Run starts half a cycle out of step with Walk: with no matching the legs would cross to the wrong side.
    const clip = findClip(mixClips({ ...recipe, fade: 0.2 }, FPS).name)
    const swing = values(clip, 'LeftUpLeg.quaternion').map((k) => 2 * Math.asin(k.v[0]))
    let flips = 0
    for (let i = 2; i < swing.length; i++) if ((swing[i] - swing[i - 1]) * (swing[i - 1] - swing[i - 2]) < -1e-9) flips++
    // Two turning points per cycle, and nothing extra from a stutter at the change (one either way for the ends).
    expect(flips).toBeLessThanOrEqual(Math.ceil(2 * 3.5) + Math.ceil((2 * 2.1) / 0.6))
  })

  it('does not stretch a clip that cannot repeat', () => {
    const { duration } = mixClips({ ...recipe, first: 'Fall', firstSeconds: 9 }, FPS)
    expect(duration).toBeLessThan(2 + 2 + 0.3)
  })

  it('starts from the character’s home and leaves the two clips alone', () => {
    const before = JSON.stringify([findClip('Walk').toJSON().tracks, findClip('Run').toJSON().tracks])
    mixClips(recipe, FPS)
    expect(JSON.stringify([findClip('Walk').toJSON().tracks, findClip('Run').toJSON().tracks])).toBe(before)
    expect(bones[0].position.toArray()).toEqual([0, 1, 0])
  })
})

describe('both at once', () => {
  const recipe = { kind: 'layer', first: 'Walk', second: 'Wave', part: 'upper', start: 0, fade: 0.2, repeat: false }

  it('waves with the arm while the legs and travel stay exactly the walk', () => {
    const { name, duration } = mixClips(recipe, FPS)
    const clip = findClip(name)
    expect(name).toBe('Walk + Wave')
    expect(duration).toBeCloseTo(2) // whole steps, so it still loops
    for (const k of values(clip, 'LeftUpLeg.quaternion')) {
      const walk = q(X, 0.5 * Math.sin(2 * Math.PI * k.time))
      expect(new THREE.Quaternion().fromArray(k.v).angleTo(walk)).toBeLessThan(0.02)
    }
    expect(values(clip, 'Hips.position').at(-1).v[2]).toBeCloseTo(2, 3)
    const arm = values(clip, 'RightArm.quaternion')
    const mid = arm.reduce((x, y) => (Math.abs(y.time - 0.75) < Math.abs(x.time - 0.75) ? y : x))
    expect(new THREE.Quaternion().fromArray(mid.v).angleTo(q(X, -2))).toBeLessThan(0.05)
    expect(new THREE.Quaternion().fromArray(arm.at(-1).v).angleTo(new THREE.Quaternion().fromArray(arm[0].v))).toBeLessThan(0.02)
    expect(biggestTurn(clip, 'RightArm.quaternion')).toBeLessThan(0.45)
  })

  it('holds a pose for the whole walk', () => {
    const clip = findClip(mixClips({ ...recipe, second: 'Salute' }, FPS).name)
    expect(clip.duration).toBeCloseTo(1)
    for (const k of values(clip, 'RightArm.quaternion').filter((x) => x.time > 0.25 && x.time < 0.75)) {
      expect(new THREE.Quaternion().fromArray(k.v).angleTo(q(X, -1))).toBeLessThan(0.01)
    }
    expect(findClip(mixClips({ kind: 'sequence', first: 'Walk', second: 'Salute', firstSeconds: 2, secondSeconds: 3, fade: 0.4 }, FPS).name).duration).toBeCloseTo(5, 1)
  })

  it('says so when the second clip does not move that part', () => {
    expect(mixClips({ ...recipe, part: 'left' }, FPS).error).toMatch(/does not move that part/)
    expect(mixClips({ ...recipe, second: '' }, FPS).error).toMatch(/two clips/)
  })

  it('keeps repeating to the end without a jump', () => {
    const { name } = mixClips({ ...recipe, first: 'Fall', repeat: true }, FPS)
    expect(getMixInfo(name).duration).toBeCloseTo(2)
    expect(biggestTurn(findClip(name), 'RightArm.quaternion')).toBeLessThan(0.6)
  })
})

describe('helpers', () => {
  it('knows the parts of a body; fingers and hair go with what they hang from', () => {
    const names = (part) => [...partBones(bones, part)].sort()
    expect(names('right')).toEqual(['RightArm', 'RightHand', 'RightHandIndex1'])
    expect(names('head')).toEqual(['Hair', 'Head', 'Neck'])
    expect(names('arms')).toHaveLength(6)
    expect(names('upper')).toHaveLength(10)
  })
  it('lays face keys out along the new clip', () => {
    const keys = layOutKeys({ first: [{ time: 0, value: 1 }, { time: 0.5, value: 2 }] }, [{ from: 'first', at: 0, until: 1 }, { from: 'first', at: 1, until: 1.2 }])
    expect(keys).toEqual([{ time: 0, value: 1 }, { time: 0.5, value: 2 }, { time: 1, value: 1 }])
  })
})

describe('the panel', () => {
  it('makes a clip from two choices, then offers to update it', () => {
    const onMix = vi.fn(() => ({ name: 'Walk + Wave' }))
    render(<MixClipsSection clipNames={['Walk', 'Run', 'Wave']} onMix={onMix} />)
    const go = screen.getByRole('button', { name: 'Mix and play' })
    expect(go.disabled).toBe(true)
    fireEvent.click(screen.getByRole('button', { name: /Both at once/ }))
    fireEvent.change(screen.getByLabelText('Whole body does'), { target: { value: 'Walk' } })
    fireEvent.change(screen.getByLabelText('At the same time'), { target: { value: 'Wave' } })
    fireEvent.click(go)
    expect(onMix.mock.calls[0][0]).toMatchObject({ kind: 'layer', first: 'Walk', second: 'Wave', part: 'upper' })
    expect(screen.getByRole('status').textContent).toMatch(/Made Walk \+ Wave/)
    cleanup()
  })
  it('explains what is missing when there is only one clip', () => {
    render(<MixClipsSection clipNames={['Walk']} onMix={() => {}} />)
    expect(screen.getByText(/needs two clips/)).toBeTruthy()
    cleanup()
  })
})
