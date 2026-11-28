import { describe, expect, it } from 'vitest'
import * as THREE from 'three'
import { captureLibraryRig, retargetLibraryClip } from '../three/libraryRetarget.js'

// A small synthetic humanoid built from WORLD rest data, so two versions of it can share the same body shape while
// their bones are rolled differently (as a Mixamo rig's hands and feet are compared with an auto-rigged character).
const V = (x, y, z) => new THREE.Vector3(x, y, z)
const SIDES = [['Left', 1], ['Right', -1]]

function spec(roll) {
  const bones = [
    { n: 'Hips', p: V(0, 1, 0), parent: null },
    { n: 'Spine', p: V(0, 1.15, 0), parent: 'Hips' },
    { n: 'Spine1', p: V(0, 1.3, 0), parent: 'Spine' },
    { n: 'Spine2', p: V(0, 1.45, 0), parent: 'Spine1' },
    { n: 'Neck', p: V(0, 1.6, 0), parent: 'Spine2' },
    { n: 'Head', p: V(0, 1.7, 0), parent: 'Neck' },
  ]
  for (const [side, s] of SIDES) {
    bones.push(
      { n: `${side}Shoulder`, p: V(0.1 * s, 1.55, 0), parent: 'Spine2' },
      { n: `${side}Arm`, p: V(0.25 * s, 1.55, 0), parent: `${side}Shoulder`, axis: V(s, 0, 0) },
      { n: `${side}ForeArm`, p: V(0.55 * s, 1.55, 0), parent: `${side}Arm`, axis: V(s, 0, 0) },
      { n: `${side}Hand`, p: V(0.8 * s, 1.55, 0), parent: `${side}ForeArm`, axis: V(s, 0, 0), roll: roll.hand },
      { n: `${side}HandMiddle1`, p: V(0.9 * s, 1.55, 0), parent: `${side}Hand`, axis: V(s, 0, 0), roll: roll.hand },
      { n: `${side}HandMiddle2`, p: V(0.95 * s, 1.55, 0), parent: `${side}HandMiddle1`, axis: V(s, 0, 0), roll: roll.hand },
      { n: `${side}HandIndex1`, p: V(0.9 * s, 1.55, 0.03), parent: `${side}Hand`, axis: V(s, 0, 0), roll: roll.hand },
      { n: `${side}HandIndex2`, p: V(0.95 * s, 1.55, 0.03), parent: `${side}HandIndex1`, axis: V(s, 0, 0), roll: roll.hand },
      { n: `${side}UpLeg`, p: V(0.1 * s, 0.95, 0), parent: 'Hips', axis: V(0, -1, 0) },
      { n: `${side}Leg`, p: V(0.1 * s, 0.5, 0), parent: `${side}UpLeg`, axis: V(0, -1, 0) },
      { n: `${side}Foot`, p: V(0.1 * s, 0.08, -0.02), parent: `${side}Leg`, axis: V(0, -0.3, 1), roll: roll.foot },
      { n: `${side}ToeBase`, p: V(0.1 * s, 0.02, 0.15), parent: `${side}Foot`, axis: V(0, 0, 1), roll: roll.foot },
    )
  }
  return bones
}

function build(prefix, roll) {
  const root = new THREE.Group()
  const list = spec(roll)
  const worldQ = new Map()
  const byName = new Map()
  const bones = list.map((item) => {
    const bone = new THREE.Bone()
    bone.name = prefix + item.n
    byName.set(item.n, bone)
    const q = new THREE.Quaternion()
    if (item.roll) q.setFromAxisAngle((item.axis || V(0, 1, 0)).clone().normalize(), item.roll)
    worldQ.set(item.n, q)
    return bone
  })
  list.forEach((item, i) => {
    const bone = bones[i]
    if (!item.parent) {
      bone.position.copy(item.p)
      bone.quaternion.copy(worldQ.get(item.n))
      root.add(bone)
      return
    }
    const parent = list.find((x) => x.n === item.parent)
    const parentQ = worldQ.get(item.parent)
    bone.position.copy(item.p).sub(parent.p).applyQuaternion(parentQ.clone().invert())
    bone.quaternion.copy(parentQ.clone().invert().multiply(worldQ.get(item.n)))
    byName.get(item.parent).add(bone)
  })
  const mesh = new THREE.SkinnedMesh(new THREE.BufferGeometry(), new THREE.MeshBasicMaterial())
  mesh.bind(new THREE.Skeleton(bones))
  root.add(mesh)
  root.updateMatrixWorld(true)
  return { root, bones, skinnedMeshes: [mesh], clips: [] }
}

const snapshot = (model) => model.bones.map((b) => [b, b.position.clone(), b.quaternion.clone()])
const restore = (model, snap) => { for (const [b, p, q] of snap) { b.position.copy(p); b.quaternion.copy(q) } model.root.updateMatrixWorld(true) }

// A motion whose FIRST FRAME is not the rest pose: arms raised, knees bent, hands and feet turned, hips swaying.
function motion(model) {
  const axisAngle = (x, y, z, a) => new THREE.Quaternion().setFromAxisAngle(V(x, y, z).normalize(), a)
  const frames = [0, 1, 2, 3].map((i) => i * 0.25)
  const tracks = []
  const plain = (name) => name.replace(/^mixamorig/, '')
  for (const bone of model.bones) {
    const name = plain(bone.name)
    const values = []
    frames.forEach((t, i) => {
      const q = bone.quaternion.clone()
      if (/Arm$/.test(name)) q.premultiply(axisAngle(0, 0, 1, (/^Left/.test(name) ? 1 : -1) * (0.6 + 0.3 * i)))
      if (/ForeArm$/.test(name)) q.premultiply(axisAngle(0, 1, 0, 0.5 + 0.2 * i))
      if (/Hand$/.test(name)) q.premultiply(axisAngle(1, 0, 0, 0.7 - 0.3 * i)).premultiply(axisAngle(0, 1, 0, 0.3 * i))
      if (/Middle1$|Index1$/.test(name)) q.premultiply(axisAngle(0, 0, 1, 0.5 + 0.2 * i))
      if (/UpLeg$/.test(name)) q.premultiply(axisAngle(1, 0, 0, -0.4 - 0.2 * i))
      if (/Leg$/.test(name) && !/UpLeg$/.test(name)) q.premultiply(axisAngle(1, 0, 0, 0.8 + 0.1 * i))
      if (/Foot$/.test(name)) q.premultiply(axisAngle(1, 0, 0, 0.3 - 0.2 * i)).premultiply(axisAngle(0, 1, 0, 0.2 * i))
      if (name === 'Hips') q.premultiply(axisAngle(0, 1, 0, 0.15 * i))
      values.push(...q.toArray())
    })
    tracks.push(new THREE.QuaternionKeyframeTrack(`${bone.name}.quaternion`, frames, values))
  }
  return new THREE.AnimationClip('Move', frames[frames.length - 1], tracks)
}

function poseAt(model, clip, time) {
  const byName = new Map(model.bones.map((b) => [b.name, b]))
  for (const track of clip.tracks) {
    const bone = byName.get(track.name.replace('.quaternion', '') ) || model.bones.find((b) => b.uuid === track.name.replace('.quaternion', ''))
    if (!bone) continue
    const interpolant = track.createInterpolant()
    bone.quaternion.fromArray(interpolant.evaluate(time))
  }
  model.root.updateMatrixWorld(true)
}

const worldQuats = (model) => new Map(model.bones.map((b) => [b.name.replace(/^mixamorig/, ''), b.getWorldQuaternion(new THREE.Quaternion())]))

describe('library retarget between rigs whose hands and feet are rolled differently', () => {
  it('round-trips a clip whose first frame is not the rest pose without mangling hands, feet or fingers', () => {
    const a = build('', { hand: 0, foot: 0 })
    const b = build('mixamorig', { hand: 0.6, foot: 0.35 })
    const restA = snapshot(a)
    const restB = snapshot(b)
    const rigA = captureLibraryRig(a)
    const rigB = captureLibraryRig(b)
    const clipA = motion(a)

    const onB = retargetLibraryClip({ clip: clipA.toJSON() }, rigA, b)
    const backOnA = retargetLibraryClip({ clip: onB.toJSON() }, rigB, a)

    const worst = new Map()
    for (const time of [0, 0.25, 0.5, 0.75]) {
      poseAt(a, clipA, time)
      const expected = worldQuats(a)
      restore(a, restA)
      poseAt(a, backOnA, time)
      const got = worldQuats(a)
      restore(a, restA)
      for (const [name, q] of expected) {
        const degrees = THREE.MathUtils.radToDeg(q.angleTo(got.get(name)))
        worst.set(name, Math.max(worst.get(name) || 0, degrees))
      }
    }
    for (const name of ['LeftHand', 'RightHand', 'LeftHandMiddle1', 'RightHandIndex2', 'LeftFoot', 'RightFoot', 'LeftToeBase', 'RightToeBase', 'Head', 'LeftArm']) {
      expect(worst.get(name), name).toBeLessThan(1)
    }
    restore(b, restB)
  })

  it('puts the target hands and feet where the source has them, measured along the bones', () => {
    const a = build('', { hand: 0, foot: 0 })
    const b = build('mixamorig', { hand: 0.6, foot: 0.35 })
    const restA = snapshot(a)
    const restB = snapshot(b)
    const clipA = motion(a)
    const onB = retargetLibraryClip({ clip: clipA.toJSON() }, captureLibraryRig(a), b)
    const direction = (model, from, to, prefix) => {
      const f = model.bones.find((x) => x.name === prefix + from)
      const t = model.bones.find((x) => x.name === prefix + to)
      return t.getWorldPosition(new THREE.Vector3()).sub(f.getWorldPosition(new THREE.Vector3())).normalize()
    }
    for (const time of [0, 0.5, 0.75]) {
      poseAt(a, clipA, time)
      poseAt(b, onB, time)
      for (const [from, to] of [['LeftHand', 'LeftHandMiddle1'], ['RightHand', 'RightHandMiddle1'], ['LeftFoot', 'LeftToeBase'], ['RightFoot', 'RightToeBase'], ['LeftLeg', 'LeftFoot']]) {
        const angle = THREE.MathUtils.radToDeg(direction(a, from, to, '').angleTo(direction(b, from, to, 'mixamorig')))
        expect(angle, `${from} at ${time}`).toBeLessThan(2)
      }
      restore(a, restA)
      restore(b, restB)
    }
  })
})
