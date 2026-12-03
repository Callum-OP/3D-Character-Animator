import { describe, it, expect } from 'vitest'
import * as THREE from 'three'
import { useStore } from '../store.js'
import {
  initAnimation, setAnimationModel, selectClip, selectEdit, scrub, stop,
  clipFromTracks, bakeClipToTracks, exportClipJSON, importClipJSON,
  addGeneratedClip, isClipKeysAdopted, getClipEditKeys,
} from '../three/animation.js'
import { switchToClip } from '../three/clipSwitch.js'
import { keyCharacterPosition, composeKeyedPose } from '../three/keyPosition.js'

// A mocap-like rig (Hips carries the travel, with a start offset like Dash vault's
// 1.14 m) and a clip that moves the hips, spine and one leg. Every scenario presses
// Key position at frame 0 WITHOUT touching anything and must leave every world
// transform exactly as it was.
function buildModel() {
  const root = new THREE.Group()
  const mk = (name, x, y, z, parent) => {
    const b = new THREE.Bone()
    b.name = name
    b.position.set(x, y, z)
    parent.add(b)
    return b
  }
  const hips = mk('Hips', 0, 0.9, 0, root)
  const spine = mk('Spine', 0, 0.2, 0, hips)
  const upLeg = mk('LeftUpLeg', 0.1, -0.05, 0, hips)
  const leg = mk('LeftLeg', 0, -0.45, 0, upLeg)
  const foot = mk('LeftFoot', 0, -0.45, 0, leg)
  const bones = [hips, spine, upLeg, leg, foot]
  const mesh = new THREE.SkinnedMesh(new THREE.BufferGeometry(), new THREE.MeshBasicMaterial())
  mesh.bind(new THREE.Skeleton(bones))
  root.add(mesh)

  const q = (x, y, z) => new THREE.Quaternion().setFromEuler(new THREE.Euler(x, y, z)).toArray()
  const times = [0, 0.5, 1, 1.5, 2]
  const clip = new THREE.AnimationClip('Dash vault', 2, [
    new THREE.VectorKeyframeTrack('Hips.position', times, [
      -0.06, 0.9, 1.14, -0.06, 0.7, 2.0, -0.06, 0.8, 3.0, -0.06, 0.9, 4.0, -0.06, 0.9, 5.0,
    ]),
    new THREE.QuaternionKeyframeTrack('Hips.quaternion', times, [
      ...q(0, 0, 0), ...q(0.1, 0, 0), ...q(0.3, 0.2, 0), ...q(0.1, 0.1, 0), ...q(0, 0, 0),
    ]),
    new THREE.QuaternionKeyframeTrack('Spine.quaternion', [0, 2], [...q(0.2, 0, 0), ...q(-0.1, 0.3, 0)]),
    new THREE.QuaternionKeyframeTrack('LeftUpLeg.quaternion', times, [
      ...q(-0.6, 0, 0), ...q(0.4, 0, 0), ...q(-0.8, 0, 0), ...q(0.2, 0, 0), ...q(-0.4, 0, 0),
    ]),
    new THREE.QuaternionKeyframeTrack('LeftLeg.quaternion', times, [
      ...q(0.9, 0, 0), ...q(0.1, 0, 0), ...q(1.2, 0, 0), ...q(0.3, 0, 0), ...q(0.8, 0, 0),
    ]),
  ])
  return { root, bones, skinnedMeshes: [mesh], meshes: [], skeleton: mesh.skeleton, clips: [clip], info: {} }
}

const refs = {
  requestRender() {}, setContinuousRender() {}, getObjectByUuid: () => null,
  suspendPosing() {}, resumePosing() {}, onTime() {}, onEnded() {},
}

let counter = 0
function load() {
  initAnimation(refs)
  const model = buildModel()
  setAnimationModel(model, `kp-${++counter}`)
  useStore.setState({
    animData: { tracks: {}, root: [], meshes: {}, cameras: {}, cuts: [], morphs: {}, lights: {} },
    animFps: 24, animDuration: 2, duration: 2, activeClipName: null, playbackSource: 'edit',
    rippleRootEdit: false, replaceEditsForward: false,
  })
  return model
}

const FRAMES = [0, 10, 20, 30, 40]
function sample(model) {
  const out = []
  for (const f of FRAMES) {
    scrub(f / 24)
    model.root.updateWorldMatrix(true, true)
    const hip = model.bones[0]
    const foot = model.bones[4]
    out.push({
      root: model.root.position.toArray(),
      rootQuat: model.root.quaternion.toArray(),
      hipsLocal: hip.position.toArray(),
      hipsWorld: hip.getWorldPosition(new THREE.Vector3()).toArray(),
      footWorld: foot.getWorldPosition(new THREE.Vector3()).toArray(),
      quats: model.bones.map((b) => b.quaternion.toArray()),
    })
  }
  return out
}

function expectSame(a, b) {
  a.forEach((frame, i) => {
    for (const key of ['root', 'hipsLocal', 'hipsWorld', 'footWorld']) {
      frame[key].forEach((v, n) => expect(v, `${key}[${n}] @frame ${FRAMES[i]}`).toBeCloseTo(b[i][key][n], 4))
    }
    frame.quats.forEach((q, bi) => {
      const dot = Math.abs(q[0] * b[i].quats[bi][0] + q[1] * b[i].quats[bi][1] + q[2] * b[i].quats[bi][2] + q[3] * b[i].quats[bi][3])
      expect(dot, `bone ${bi} @frame ${FRAMES[i]}`).toBeCloseTo(1, 5)
    })
  })
}

function pressKeyPosition(model, time = 0, { land = true } = {}) {
  if (land) scrub(time) // the user is standing on this frame when they press the button
  return keyCharacterPosition({
    time,
    preserveMotion: true,
    loop: false,
    speed: 1,
  })
}

// "Edit keyframes" with no key pressed: the baseline Key position must equal.
function bakeOnly(name) {
  const res = bakeClipToTracks(name, 24, 2, true)
  const data = { ...useStore.getState().animData, tracks: res.tracks, root: res.root }
  useStore.getState().setAnimData(data)
  useStore.getState().setAnimDuration(2)
  useStore.getState().setPlaybackSource('edit')
  useStore.getState().setActiveClipName(name)
  selectEdit(data, 2, {})
  stop()
  selectEdit(data, 2, {})
}

function showClip(name) {
  useStore.getState().setActiveClipName(name)
  useStore.getState().setPlaybackSource('clip')
  switchToClip(name, { loop: false, speed: 1 })
}

describe('Key position never moves anything it was not asked to move', () => {
  it('A. fresh imported clip: a no-edit key at 0 equals just baking the clip', () => {
    const model = load()
    bakeOnly('Dash vault')
    const baseline = sample(model)

    const model2 = load()
    showClip('Dash vault')
    expect(pressKeyPosition(model2)).toBeTruthy()
    expectSame(sample(model2), baseline)
  })

  it('A2. …and the baked clip still travels the same way as the original (only the start point is rebased)', () => {
    const model = load()
    showClip('Dash vault')
    const original = sample(model)
    pressKeyPosition(model)
    const after = sample(model)
    const shift = after[0].hipsWorld.map((v, n) => v - original[0].hipsWorld[n])
    after.forEach((frame, i) => {
      frame.hipsWorld.forEach((v, n) => expect(v - original[i].hipsWorld[n]).toBeCloseTo(shift[n], 3))
    })
  })

  it('B. converted to edit keys first, then keyed', () => {
    const model = load()
    bakeOnly('Dash vault')
    const before = sample(model)
    pressKeyPosition(model)
    expectSame(sample(model), before)
  })

  it('C. saved as a clip in this session, then keyed (adopted branch)', () => {
    const model = load()
    bakeOnly('Dash vault')
    const { tracks, root } = useStore.getState().animData
    const name = clipFromTracks(tracks, 2, 'My dash', root)
    showClip(name)
    expect(isClipKeysAdopted(name)).toBe(true)
    const before = sample(model)
    pressKeyPosition(model)
    expectSame(sample(model), before)
    expect(isClipKeysAdopted(name)).toBe(true)
  })

  it('D/E. saved to a file, reopened, selected, keyed', () => {
    const model = load()
    bakeOnly('Dash vault')
    const { tracks, root } = useStore.getState().animData
    const name = clipFromTracks(tracks, 2, 'My dash', root)
    const json = JSON.parse(JSON.stringify(exportClipJSON(name)))

    const model2 = load()
    const reopened = importClipJSON(json)
    useStore.getState().addImportedClipName?.(reopened)
    showClip(reopened)
    expect(getClipEditKeys(reopened)).toBeTruthy()
    const before = sample(model2)
    pressKeyPosition(model2)
    expectSame(sample(model2), before)
  })

  it('keys a mid-clip frame without disturbing the frames around it', () => {
    const baselineModel = load()
    bakeOnly('Dash vault')
    const baseline = sample(baselineModel)

    const model = load()
    showClip('Dash vault')
    pressKeyPosition(model, 20 / 24)
    expectSame(sample(model), baseline)
  })

  it('a real hand edit is kept: bending a limb at frame 0 changes that bone and nothing else', () => {
    const baselineModel = load()
    bakeOnly('Dash vault')
    const baseline = sample(baselineModel)

    const model = load()
    showClip('Dash vault')
    scrub(0)
    model.bones[3].quaternion.multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), 0.5))
    pressKeyPosition(model, 0, { land: false })
    const after = sample(model)
    const dot = Math.abs(after[0].quats[3].reduce((s, v, i) => s + v * baseline[0].quats[3][i], 0))
    expect(dot).toBeLessThan(0.9999) // the knee is bent at frame 0
    after[0].hipsWorld.forEach((v, n) => expect(v).toBeCloseTo(baseline[0].hipsWorld[n], 4))
    for (const bi of [0, 1, 2]) {
      const same = Math.abs(after[0].quats[bi].reduce((s, v, i) => s + v * baseline[0].quats[bi][i], 0))
      expect(same).toBeCloseTo(1, 5) // other bones untouched
    }
    for (let i = 2; i < FRAMES.length; i++) {
      after[i].hipsWorld.forEach((v, n) => expect(v).toBeCloseTo(baseline[i].hipsWorld[n], 3))
    }
  })

  it('only a hand move changes where the position key sits', () => {
    const model = load()
    showClip('Dash vault')
    scrub(0)
    model.root.position.x += 2
    const result = pressKeyPosition(model, 0, { land: false })
    expect(result.root).toBeTruthy()
    scrub(0)
    expect(model.root.position.x).toBeCloseTo(result.root.pos[0], 4)
    expect(model.root.position.x).toBeCloseTo(2, 3)
    // …and a no-edit key leaves a position key that holds exactly where the character already was
    const model2 = load()
    showClip('Dash vault')
    scrub(0)
    const standing = model2.root.position.toArray()
    const result2 = pressKeyPosition(model2, 0, { land: false })
    result2.root.pos.forEach((v, n) => expect(v).toBeCloseTo(standing[n], 5))
  })
})

describe('composeKeyedPose (pure)', () => {
  it('uses the curve value for untouched bones and applies hand changes as deltas', () => {
    const idq = [0, 0, 0, 1]
    const turned = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), 0.5).toArray()
    const out = composeKeyedPose({
      shown: { pose: [{ name: 'A', quat: idq, pos: [0, 5, 0] }, { name: 'B', quat: turned, pos: [0, 0, 0] }], root: { pos: [0, 0, 0], quat: idq } },
      reference: { pose: [{ name: 'A', quat: idq, pos: [0, 5, 0] }, { name: 'B', quat: idq, pos: [0, 0, 0] }], root: { pos: [0, 0, 0], quat: idq } },
      tracks: { A: [{ time: 0, quat: turned, pos: [1, 1, 1] }], B: [{ time: 0, quat: idq }] },
      rootKeys: [], time: 0,
    })
    expect(out.bones[0].quat).toEqual(turned) // untouched: the curve's value
    expect(out.bones[0].pos).toEqual([1, 1, 1])
    expect(out.bones[1].quat[0]).toBeCloseTo(turned[0], 6) // hand change on top of the curve
    expect(out.root.pos).toEqual([0, 0, 0]) // untouched character: a key that changes nothing
  })
})
