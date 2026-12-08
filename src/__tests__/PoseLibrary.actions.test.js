import { beforeEach, describe, expect, it, vi } from 'vitest'
import * as THREE from 'three'
import { makeHandRig } from './helpers/syntheticHand.js'

// The actions run against a real synthetic character; only the pieces that need the live scene are stubbed.
const h = { rigR: null, rigL: null, bones: [], rest: new Map(), undo: [], before: null }

vi.mock('../three/posing.js', () => ({
  getPoseBones: () => h.bones,
  getBoneRestQuaternion: (b) => h.rest.get(b)?.clone() ?? null,
  getPose: () => ({ format: 'pose-v1', bones: Object.fromEntries(h.bones.map((b) => [b.name, [b.quaternion.x, b.quaternion.y, b.quaternion.z, b.quaternion.w]])) }),
  applyPose: (json) => {
    let applied = 0
    const missing = []
    for (const [name, q] of Object.entries(json.bones)) {
      const bone = h.bones.find((b) => b.name === name)
      if (!bone) { missing.push(name); continue }
      bone.quaternion.set(...q); applied++
    }
    h.undo.push('apply')
    return { applied, missing }
  },
  setBonesLive: (map) => { for (const [n, q] of Object.entries(map)) h.bones.find((b) => b.name === n)?.quaternion.set(...q) },
  beginBonesAdjust: (names) => { h.before = names },
  endBonesAdjust: () => { h.undo.push('slider'); return 1 },
}))
vi.mock('../three/scene.js', () => ({ importBVHAuto: vi.fn() }))
vi.mock('../three/animation.js', () => ({
  poseFromBVHText: vi.fn(), stop: vi.fn(), pause: vi.fn(), exportClipJSON: vi.fn(), addGeneratedClip: vi.fn(), selectClip: vi.fn(),
  getLibraryRig: vi.fn(() => ({ nodes: [] })), prepareLibraryClip: vi.fn(), retargetLibraryBodyPose: vi.fn(),
  beginLibraryMapping: vi.fn(), beginBVHTextMapping: vi.fn(),
}))

const actions = await import('../three/poseLibraryActions.js')
const { useStore } = await import('../store.js')
const bone = (name) => h.bones.find((b) => b.name === name)
const angle = (name) => h.rest.get(bone(name)).angleTo(bone(name).quaternion)

beforeEach(() => {
  h.rigR = makeHandRig({ side: 'R', seed: 3, names: 'mixamo' })
  h.rigL = makeHandRig({ side: 'L', seed: 4, names: 'mixamo' })
  // one character with both hands: reuse the right rig's bones plus the left hand chain under its spine
  const left = h.rigL.hand.parent
  const spine = h.rigR.hips.children[0]
  spine.add(left)
  left.position.set(0.3, 0.2, 0)
  h.rigR.hips.updateWorldMatrix(false, true)
  h.bones = h.rigR.bones.concat(h.rigL.bones.filter((b) => b.name !== 'mixamorig:Hips' && b.name !== 'mixamorig:Spine'))
  h.rest = new Map(h.bones.map((b) => [b, b.quaternion.clone()]))
  h.undo = []
  actions.clearHandCache()
  useStore.setState({ playback: 'stopped' })
})

describe('hand poses', () => {
  const fist = actions.BASIC_HANDS.find((b) => b.id === 'fist')
  it('a basic fist on the right hand leaves the left hand alone', async () => {
    await actions.applyHandEntry({ ...fist, source: 'basic' }, { side: 'R' })
    expect(angle('mixamorig:RightHandIndex1')).toBeGreaterThan(0.5)
    expect(angle('mixamorig:LeftHandIndex1')).toBe(0)
  })
  it('both hands get it, and strength scales it', async () => {
    await actions.applyHandEntry({ ...fist, source: 'basic' }, { side: 'both', amount: 0.5 })
    const half = angle('mixamorig:RightHandIndex2')
    expect(angle('mixamorig:LeftHandIndex2')).toBeCloseTo(half, 5)
    await actions.applyHandEntry({ ...fist, source: 'basic' }, { side: 'both', amount: 1 })
    expect(angle('mixamorig:RightHandIndex2')).toBeGreaterThan(half * 1.5)
  })
  it('a saved right hand goes onto the left hand too', async () => {
    await actions.applyHandEntry({ ...fist, source: 'basic' }, { side: 'R' })
    const saved = await actions.saveCurrentHandPose('R', 'Tight')
    expect(saved.name).toBe('Tight')
    expect(saved.thumb.segs.length).toBeGreaterThan(5)
    await actions.applyHandEntry({ ...saved, source: 'mine' }, { side: 'L' })
    expect(angle('mixamorig:LeftHandMiddle1')).toBeCloseTo(angle('mixamorig:RightHandMiddle1'), 4)
  })
  it('says so when the character has no fingers', async () => {
    h.bones = h.bones.filter((b) => !/Hand\w+\d/.test(b.name)); actions.clearHandCache()
    await expect(actions.applyHandEntry({ ...fist, source: 'basic' })).rejects.toThrow(/no finger bones/)
  })
})

describe('body poses', () => {
  it('apply a saved pose but keep the fingers when asked', async () => {
    const q = new THREE.Quaternion().setFromEuler(new THREE.Euler(0.5, 0, 0))
    const bones = { 'mixamorig:Spine': [q.x, q.y, q.z, q.w], 'mixamorig:RightHandIndex1': [q.x, q.y, q.z, q.w] }
    await actions.applyBodyEntry({ source: 'mine', name: 'Lean', data: { bones } }, { keepHands: true })
    expect(angle('mixamorig:Spine')).toBeGreaterThan(0.4)
    expect(angle('mixamorig:RightHandIndex1')).toBe(0)
    await actions.applyBodyEntry({ source: 'mine', name: 'Lean', data: { bones } }, { keepHands: false })
    expect(angle('mixamorig:RightHandIndex1')).toBeGreaterThan(0.4)
  })
  it('pauses playback (never stops/resets to T-pose) so the current frame is kept', async () => {
    const { stop, pause } = await import('../three/animation.js')
    useStore.setState({ playback: 'playing', currentTime: 1.5 })
    await actions.applyBodyEntry({ source: 'mine', name: 'x', data: { bones: {} } })
    expect(pause).toHaveBeenCalled()
    expect(stop).not.toHaveBeenCalled()
    expect(useStore.getState().playback).toBe('paused')
    expect(useStore.getState().currentTime).toBe(1.5)
  })
  it('saves the current pose with a thumbnail', async () => {
    const e = await actions.saveCurrentBodyPose('Idle')
    expect(e.kind).toBe('body')
    expect(Object.keys(e.data.bones)).toContain('mixamorig:Hips')
    expect(e.thumb.segs.length).toBeGreaterThan(3)
    expect(e.data.rig).toEqual({ nodes: [] })
  })
  it('retargets saved poses before applying the keep-hands filter', async () => {
    const anim = await import('../three/animation.js')
    const q = new THREE.Quaternion().setFromEuler(new THREE.Euler(0.5, 0, 0)).toArray()
    anim.retargetLibraryBodyPose.mockReturnValue({ bones: { 'mixamorig:Spine': q, 'mixamorig:RightHandIndex1': q }, positionOffsets: null })
    const rig = { nodes: [] }
    await actions.applyBodyEntry({ source: 'mine', name: 'Lean', data: { bones: { Spine: q }, rig } })
    expect(anim.retargetLibraryBodyPose).toHaveBeenCalledWith({ Spine: q }, null, rig, {})
    expect(angle('mixamorig:Spine')).toBeGreaterThan(0.4)
    expect(angle('mixamorig:RightHandIndex1')).toBe(0)
  })
})

describe('sliders', () => {
  it('a drag is live and lands as one undo entry', () => {
    actions.beginHandAdjust('both')
    expect(h.before.length).toBe(30)
    actions.setHandCurl('both', { thumb: 1, index: 1, middle: 1, ring: 1, pinky: 1 }, 0)
    actions.setHandCurl('both', { thumb: 0.5, index: 0.5, middle: 0.5, ring: 0.5, pinky: 0.5 }, 0)
    expect(h.undo).toEqual([])
    actions.endHandAdjust()
    expect(h.undo).toEqual(['slider'])
    expect(angle('mixamorig:LeftHandRing2')).toBeGreaterThan(0.2)
  })
})

describe('animations', () => {
  it('saves a stick figure from the most expressive clip frame', async () => {
    const anim = await import('../three/animation.js')
    const clip = new THREE.AnimationClip('Wave', 2, [
      new THREE.QuaternionKeyframeTrack(
        'mixamorig:Spine.quaternion',
        [0, 1, 2],
        [0, 0, 0, 1, 0, Math.SQRT1_2, 0, Math.SQRT1_2, 0, 0, 0, 1],
      ),
    ])
    anim.exportClipJSON.mockReturnValue({ clip: clip.toJSON() })
    const entry = await actions.saveClipToLibrary('Wave')
    expect(entry.thumb.segs.length).toBeGreaterThan(3)
    expect(entry.thumb.duration).toBe(2)
  })
  it('a saved clip is added, armed and its keyframes requested', async () => {
    const anim = await import('../three/animation.js')
    anim.prepareLibraryClip.mockReturnValue({ clip: {}, retargeted: false })
    anim.addGeneratedClip.mockReturnValue('Walk')
    anim.selectClip.mockReturnValue(2.5)
    const r = await actions.applyAnimationEntry({ source: 'mine', name: 'Walk', data: { clip: {} } })
    expect(r.name).toBe('Walk')
    const s = useStore.getState()
    expect(s.activeClipName).toBe('Walk')
    expect(s.playback).toBe('paused')
    expect(s.adoptClipRequest).toBe('Walk')
  })
  it('does not adopt source editing keys after retargeting', async () => {
    const anim = await import('../three/animation.js')
    anim.prepareLibraryClip.mockReturnValue({ clip: {}, retargeted: true })
    anim.addGeneratedClip.mockReturnValue('Retargeted')
    anim.selectClip.mockReturnValue(2)
    useStore.setState({ adoptClipRequest: null })
    const result = await actions.applyAnimationEntry({ source: 'mine', name: 'Move', data: { clip: {}, rig: {} } })
    expect(result.retargeted).toBe(true)
    expect(useStore.getState().adoptClipRequest).toBeNull()
  })
  it('a preset is imported as a BVH with a name that does not clash', async () => {
    const scene = await import('../three/scene.js')
    scene.importBVHAuto.mockResolvedValue({ name: 'Run (2)' })
    useStore.setState({ importedClipNames: ['Run'] })
    globalThis.fetch = vi.fn().mockResolvedValue({ ok: true, text: async () => 'HIERARCHY' })
    const r = await actions.applyAnimationEntry({ source: 'preset', id: 'preset:animation/run.bvh', name: 'Run', url: '/x.bvh' })
    expect(scene.importBVHAuto.mock.calls[0][0].name).toBe('Run (2).bvh')
    expect(r.name).toBe('Run (2)')
  })
})

describe('retargeting by hand', () => {
  const slots = [{ key: 'hips', label: 'Hips', target: 'mixamorig:Hips', source: 'Hips', guessed: false }]
  const mapping = { name: 'x', sourceBones: ['Hips'], targetBones: ['mixamorig:Hips'], slots }

  it('only body poses and animations can be mapped; hands are placed finger by finger', () => {
    expect(actions.canRetargetManually({ kind: 'body' })).toBe(true)
    expect(actions.canRetargetManually({ kind: 'animation' })).toBe(true)
    expect(actions.canRetargetManually({ kind: 'hand' })).toBe(false)
  })

  it('opens the editor from the saved rig for your own entries', async () => {
    const anim = await import('../three/animation.js')
    anim.beginLibraryMapping.mockReturnValue(mapping)
    useStore.setState({ modelInfo: { name: 'x' } })
    const rig = { nodes: [] }
    expect(await actions.beginManualRetarget({ kind: 'body', source: 'mine', name: 'Wave', data: { rig, bones: {} } })).toBe(mapping)
    expect(anim.beginLibraryMapping).toHaveBeenCalledWith(rig, 'Wave')
  })

  it('opens the editor from the BVH text for presets', async () => {
    const anim = await import('../three/animation.js')
    anim.beginBVHTextMapping.mockResolvedValue(mapping)
    useStore.setState({ modelInfo: { name: 'x' } })
    globalThis.fetch = vi.fn().mockResolvedValue({ ok: true, text: async () => 'HIERARCHY' })
    const entry = { kind: 'animation', source: 'preset', id: 'preset:animation/run.bvh', name: 'Run', url: '/x.bvh' }
    expect(await actions.beginManualRetarget(entry)).toBe(mapping)
    expect(anim.beginBVHTextMapping).toHaveBeenCalledWith('HIERARCHY', 'Run')
  })

  it('refuses hands and an empty scene with a clear message', async () => {
    useStore.setState({ modelInfo: { name: 'x' } })
    await expect(actions.beginManualRetarget({ kind: 'hand', source: 'mine', name: 'Fist' })).rejects.toThrow(/finger by finger/)
    useStore.setState({ modelInfo: null })
    await expect(actions.beginManualRetarget({ kind: 'body', source: 'mine', name: 'Wave', data: {} })).rejects.toThrow(/Load a character/)
  })

  it('a saved pose is applied through the edited mapping', async () => {
    const anim = await import('../three/animation.js')
    const q = new THREE.Quaternion().setFromEuler(new THREE.Euler(0.5, 0, 0)).toArray()
    anim.retargetLibraryBodyPose.mockReturnValue({ bones: { 'mixamorig:Spine': q }, positionOffsets: null })
    const rig = { nodes: [] }
    await actions.applyBodyEntry({ source: 'mine', name: 'Lean', data: { bones: { Spine: q }, rig } }, { slots })
    expect(anim.retargetLibraryBodyPose).toHaveBeenLastCalledWith({ Spine: q }, null, rig, { slots })
    expect(angle('mixamorig:Spine')).toBeGreaterThan(0.4)
  })

  it('a preset pose is read through the edited mapping', async () => {
    const anim = await import('../three/animation.js')
    const q = new THREE.Quaternion().setFromEuler(new THREE.Euler(0.5, 0, 0)).toArray()
    anim.poseFromBVHText.mockResolvedValue({ 'mixamorig:Spine': q })
    globalThis.fetch = vi.fn().mockResolvedValue({ ok: true, text: async () => 'HIERARCHY' })
    await actions.applyBodyEntry({ source: 'preset', id: 'preset:body/lean.bvh', name: 'Lean', url: '/x.bvh' }, { slots })
    expect(anim.poseFromBVHText).toHaveBeenLastCalledWith('HIERARCHY', 'Lean', { slots })
  })

  it('a saved clip is retargeted through the edited mapping', async () => {
    const anim = await import('../three/animation.js')
    anim.prepareLibraryClip.mockReturnValue({ clip: {}, retargeted: true })
    anim.addGeneratedClip.mockReturnValue('Walk')
    anim.selectClip.mockReturnValue(2)
    const rig = { nodes: [] }
    await actions.applyAnimationEntry({ source: 'mine', name: 'Walk', data: { clip: {}, rig } }, { slots })
    expect(anim.prepareLibraryClip).toHaveBeenLastCalledWith({}, rig, { slots })
  })

  it('a preset clip is imported through the edited mapping', async () => {
    const scene = await import('../three/scene.js')
    scene.importBVHAuto.mockResolvedValue({ name: 'Run' })
    useStore.setState({ importedClipNames: [] })
    globalThis.fetch = vi.fn().mockResolvedValue({ ok: true, text: async () => 'HIERARCHY' })
    await actions.applyAnimationEntry({ source: 'preset', id: 'preset:animation/run.bvh', name: 'Run', url: '/x.bvh' }, { slots })
    expect(scene.importBVHAuto).toHaveBeenLastCalledWith(expect.anything(), { slots, preserveFootRest: true })
  })
})
