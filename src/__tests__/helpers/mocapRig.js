import * as THREE from 'three'
import { LM } from '../../three/mocap/frame.js'

// A humanoid with oddly turned bones, so anything that trusts a bone's own axes shows up. droop: arms' rest angle.
export function makeRig({ droop = 0, facing = 0 } = {}) {
  const root = new THREE.Group()
  const bones = []
  let seed = 1
  const add = (name, parent, at) => {
    const b = new THREE.Bone()
    b.name = name
    b.userData.at = new THREE.Vector3(...at).applyAxisAngle(new THREE.Vector3(0, 1, 0), facing)
    b.userData.q = new THREE.Quaternion().setFromEuler(new THREE.Euler(seed * 0.7, seed * 1.3, seed * 0.4))
    seed++
    ;(parent || root).add(b)
    bones.push(b)
    const pq = parent ? parent.userData.q : new THREE.Quaternion()
    const pp = parent ? parent.userData.at : new THREE.Vector3()
    b.quaternion.copy(pq.clone().invert().multiply(b.userData.q))
    b.position.copy(b.userData.at.clone().sub(pp).applyQuaternion(pq.clone().invert()))
    return b
  }
  const hips = add('Hips', null, [0, 1, 0])
  const spine = add('Spine', hips, [0, 1.15, 0])
  const chest = add('Spine2', spine, [0, 1.3, 0])
  const neck = add('Neck', chest, [0, 1.5, 0])
  add('Head', neck, [0, 1.6, 0])
  for (const [S, s] of [['Left', 1], ['Right', -1]]) {
    const out = (d) => [s * (0.2 + d * Math.cos(droop)), 1.45 - d * Math.sin(droop), 0]
    const sh = add(`${S}Shoulder`, chest, [s * 0.05, 1.45, 0])
    const arm = add(`${S}Arm`, sh, out(0))
    const fore = add(`${S}ForeArm`, arm, out(0.3))
    add(`${S}Hand`, fore, out(0.55))
    const up = add(`${S}UpLeg`, hips, [s * 0.1, 0.95, 0])
    const leg = add(`${S}Leg`, up, [s * 0.1, 0.5, 0])
    const foot = add(`${S}Foot`, leg, [s * 0.1, 0.08, 0])
    add(`${S}ToeBase`, foot, [s * 0.1, 0.02, 0.12])
  }
  root.updateMatrixWorld(true)
  return { root, bones, meshes: [], clips: [], info: { clipNames: [], bones: bones.map((b) => ({ name: b.name })) } }
}

// Someone standing with their arms out, in the performer's axes.
export function person(change = {}) {
  const p = Array.from({ length: 33 }, () => [0, 0.6, 0.1])
  const set = (k, v) => { p[LM[k]] = v }
  set('nose', [0, 0.62, 0.12]); set('earL', [0.07, 0.65, 0]); set('earR', [-0.07, 0.65, 0])
  for (const [S, s] of [['L', 1], ['R', -1]]) {
    set(`shoulder${S}`, [s * 0.18, 0.45, 0]); set(`elbow${S}`, [s * 0.45, 0.45, 0]); set(`wrist${S}`, [s * 0.7, 0.45, 0])
    set(`hip${S}`, [s * 0.1, 0, 0]); set(`knee${S}`, [s * 0.1, -0.42, 0]); set(`ankle${S}`, [s * 0.1, -0.82, 0])
    set(`heel${S}`, [s * 0.1, -0.87, -0.05]); set(`toe${S}`, [s * 0.1, -0.87, 0.15])
  }
  for (const [k, v] of Object.entries(change)) set(k, v)
  return p
}
export const frame = (t, extra = {}) => ({ t, pose: person(), vis: Array(33).fill(1), hipX: 0, hands: { L: null, R: null }, head: [0, 0, 0, 1], face: null, ...extra })
