// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { BVHLoader } from 'three/examples/jsm/loaders/BVHLoader.js'
import { bvhInfo, bvhSingleFrame } from '../three/bvhText.js'
import { thumbFromParsedBVH } from '../three/poseThumb.js'

const FILES = import.meta.glob('../poseLibrary/**/*.bvh', { query: '?raw', import: 'default', eager: true })
const entries = Object.entries(FILES).map(([path, text]) => {
  const rel = path.slice(path.indexOf('poseLibrary/') + 'poseLibrary/'.length)
  return { rel, kind: rel.split('/')[0], text }
})

const TINY = [
  'HIERARCHY', 'ROOT Hips', '{', 'OFFSET 0 0 0', 'CHANNELS 6 Xposition Yposition Zposition Zrotation Xrotation Yrotation',
  'JOINT Spine', '{', 'OFFSET 0 1 0', 'CHANNELS 3 Zrotation Xrotation Yrotation', 'End Site', '{', 'OFFSET 0 1 0', '}', '}', '}',
  'MOTION', 'Frames: 3', 'Frame Time: 0.033333',
  '0 0 0 0 0 0 0 0 0', '0 0 0 0 0 0 5 0 0', '0 0 0 0 0 0 10 0 0',
  '# AnimareRestPose {"root":[0,0,0],"rotations":[[0,0,0,1],[0,0,0,1]]}', '',
].join('\n')

describe('bvhSingleFrame', () => {
  it('keeps the exact rest pose that exported BVHs store after the frames', () => {
    const one = bvhSingleFrame(TINY, 1)
    expect(one).toContain('Frames: 1')
    expect(one).toMatch(/^# AnimareRestPose \{/m)
    expect(one.split('\n').filter((l) => /^0 0 0 0 0 0 /.test(l))).toEqual(['0 0 0 0 0 0 5 0 0'])
  })

  it('still reads as a BVH for the preview', () => {
    const parsed = new BVHLoader().parse(bvhSingleFrame(TINY, 2))
    expect(parsed.clip.tracks.length).toBeGreaterThan(0)
  })

  it('leaves a file with no trailer alone', () => {
    const plain = TINY.replace(/^# AnimareRestPose.*$/m, '')
    expect(bvhSingleFrame(plain, 0)).not.toContain('AnimareRestPose')
  })
})

describe('the presets that ship with the app', () => {
  it('includes poses and animations', () => {
    expect(entries.filter((e) => e.kind === 'body').length).toBeGreaterThanOrEqual(12)
    expect(entries.filter((e) => e.kind === 'animation').length).toBeGreaterThanOrEqual(10)
  })

  for (const e of entries.filter((x) => x.kind === 'body')) {
    it(`body/${e.rel.split('/').slice(1).join('/')}     keeps its rest pose and draws a thumbnail`, () => {
      const info = bvhInfo(e.text)
          const one = bvhSingleFrame(e.text, info.frames - 1)
      expect(one).toMatch(/^# AnimareRestPose \{/m)
      const result = new BVHLoader().parse(one)
      const thumb = thumbFromParsedBVH({ skeleton: result.skeleton, clip: result.clip, name: e.rel }, 'body')
      expect(thumb.segs.length).toBeGreaterThan(20)
    })
  }

  for (const e of entries.filter((x) => x.kind === 'animation')) {
    it(`animation/${e.rel.split('/').slice(1).join('/')} is a real clip with its rest pose`, () => {
      const info = bvhInfo(e.text)
      expect(info.frames).toBeGreaterThan(15)
      expect(info.duration).toBeGreaterThan(0.6)
      expect(e.text).toMatch(/^# AnimareRestPose \{/m)
      const mid = bvhSingleFrame(e.text, Math.floor(info.frames / 2))
      const result = new BVHLoader().parse(mid)
      expect(thumbFromParsedBVH({ skeleton: result.skeleton, clip: result.clip, name: e.rel }, 'animation').segs.length).toBeGreaterThan(20)
    })
  }
})
