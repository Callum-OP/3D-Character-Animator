import { describe, it, expect } from 'vitest'
import { shiftKeys, removeKeysAt, fillFrameAt, deleteFrameKeys } from '../three/frameEdit.js'

const ID = [0, 0, 0, 1]
const Q90 = [0, Math.sin(Math.PI / 4), 0, Math.cos(Math.PI / 4)]
const data = () => ({
  tracks: { Hips: [{ time: 0, quat: ID }, { time: 1, quat: Q90 }, { time: 2, quat: ID }] },
  root: [{ time: 0, pos: [0, 0, 0], quat: ID }, { time: 2, pos: [0, 0, 4], quat: ID }],
  meshes: {}, cameras: {}, cuts: [], morphs: { 0: { Smile: [{ time: 1, value: 1 }] } }, lights: {},
})

describe('frame editing helpers', () => {
  it('shifts later keys (exclusive) or this frame too (inclusive)', () => {
    const after = shiftKeys(data(), 1, 0.5, false)
    expect(after.tracks.Hips.map((k) => k.time)).toEqual([0, 1, 2.5])
    expect(after.root.map((k) => k.time)).toEqual([0, 2.5])
    const before = shiftKeys(data(), 1, 0.5, true)
    expect(before.tracks.Hips.map((k) => k.time)).toEqual([0, 1.5, 2.5])
    expect(before.morphs[0].Smile[0].time).toBe(1.5)
  })

  it('removes the keys at a frame, dropping tracks that become empty', () => {
    const d = removeKeysAt({ ...data(), tracks: { Hips: [{ time: 1, quat: ID }] } }, 1)
    expect(d.tracks.Hips).toBeUndefined()
  })

  it('deletes off-grid keys within the frame and shifts later keys without negative times', () => {
    const keys = [{ time: 0 }, { time: 0.02 }, { time: 0.04 }, { time: 0.06 }]
    const d = deleteFrameKeys({
      tracks: { Hips: keys }, root: keys, meshes: { 0: keys }, cameras: { Cam: keys },
      lights: { Light: keys }, cuts: keys, morphs: { 0: { Smile: keys } },
    }, 0, 0.04)
    for (const list of [d.tracks.Hips, d.root, d.meshes[0], d.cameras.Cam, d.lights.Light, d.cuts, d.morphs[0].Smile]) {
      expect(list).toHaveLength(2)
      expect(list[0].time).toBe(0)
      expect(list[1].time).toBeCloseTo(0.02)
    }
  })

  it('fills a new frame with what the animation already played there', () => {
    const d = fillFrameAt(data(), 0.5)
    const key = d.tracks.Hips.find((k) => k.time === 0.5)
    expect(key.quat[1]).toBeCloseTo(Math.sin(Math.PI / 8), 5) // half way to the 90° turn
    expect(d.root.find((k) => k.time === 0.5).pos[2]).toBeCloseTo(1, 5)
  })
})
