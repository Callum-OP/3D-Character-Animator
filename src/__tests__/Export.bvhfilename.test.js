import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../three/animation.js', () => ({ exportAnimationBVH: () => 'HIERARCHY\nMOTION\n' }))
vi.mock('../three/scene.js', () => ({}))
vi.mock('../three/exportShot.js', () => ({ hideGizmosForShot: () => () => {} }))

import { useStore } from '../store.js'
import { saveBVH, clipFileName } from '../three/exportActions.js'

let downloaded
beforeEach(() => {
  downloaded = null
  URL.createObjectURL = () => 'blob:x'
  URL.revokeObjectURL = () => {}
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function () { downloaded = this.download })
})

describe('mocap export file name', () => {
  it('is named after the selected clip', () => {
    useStore.setState({ playbackSource: 'clip', activeClipName: 'Walk Cycle' })
    const res = saveBVH('Hero')
    expect(downloaded).toBe('Walk Cycle.bvh')
    expect(res.message).toContain('Walk Cycle.bvh')
  })

  it('falls back to the character name for a keyframed animation', () => {
    useStore.setState({ playbackSource: 'edit', activeClipName: 'Walk Cycle' })
    saveBVH('Hero')
    expect(downloaded).toBe('Hero.bvh')
  })

  it('makes clip names safe as file names', () => {
    expect(clipFileName('Armature|Run')).toBe('Run')
    expect(clipFileName('a/b:c*?"<>\d.')).toBe('a_b_c_____d')
    expect(clipFileName('')).toBe('')
  })
})
