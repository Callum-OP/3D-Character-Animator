import * as THREE from 'three'
import { buildSlotMapping, detectFacingYaw } from '../bvh.js'
import { analyseHands } from '../handPose.js'
import { LM } from './frame.js'

// ---------------------------------------------------------------------------
// Webcam motion capture: tracked points → this character's bones, straight away.
//
// Every tracked body part becomes a turn away from rest (a "delta") in the performer's axes (see frame.js). A bone's
// pose is that delta applied to the bone's own rest pose, so it does not matter how a rig orients its bones or
// whether it rests in a T or an A pose: what is aimed is the direction from joint to joint.
//
// Points give a direction but not the roll around it. For arms and legs the roll comes from the way the elbow or knee
// bends; for hands from the palm. Parts the camera cannot see keep what they last did.
// ---------------------------------------------------------------------------

const V = (x = 0, y = 0, z = 0) => new THREE.Vector3(x, y, z)
const Q = () => new THREE.Quaternion()
const X = V(1, 0, 0)
const Y = V(0, 1, 0)
const Z = V(0, 0, 1)
const SEEN = 0.5
const DEG = Math.PI / 180
const PERSON_HIP_HEIGHT = 0.92 // metres, to turn a performer's side steps into the character's size
const smooth = (a, b, v) => {
  const t = Math.min(1, Math.max(0, (v - a) / (b - a)))
  return t * t * (3 - 2 * t)
}

// The turn that takes rest (left = +X, up = +Y) to these directions; `x` is kept exactly when lead is 'x', else `up`.
function basisQuat(x, up, lead = 'x') {
  const a = x.clone().normalize()
  const b = up.clone().normalize()
  if (lead === 'x') b.addScaledVector(a, -a.dot(b))
  else a.addScaledVector(b, -a.dot(b))
  if (a.lengthSq() < 1e-6 || b.lengthSq() < 1e-6) return null
  a.normalize()
  b.normalize()
  return Q().setFromRotationMatrix(new THREE.Matrix4().makeBasis(a, b, a.clone().cross(b)))
}

const swingTo = (from, to) => Q().setFromUnitVectors(from.clone().normalize(), to.clone().normalize())
const angleAbout = (axis, from, to) => Math.atan2(from.clone().cross(to).dot(axis), from.dot(to))
const limited = (q, max) => {
  const angle = Q().angleTo(q)
  return angle > max ? Q().slerp(q, max / angle) : q
}

export function createBodySolver(model) {
  const bones = model?.bones || []
  if (!bones.length) return null
  const names = bones.map((b) => b.name)
  const slotName = Object.fromEntries(buildSlotMapping(names, names, bones, bones).filter((s) => s.target).map((s) => [s.key, s.target]))
  const byName = new Map()
  for (const b of bones) if (!byName.has(b.name)) byName.set(b.name, b)
  const slot = Object.fromEntries(Object.entries(slotName).map(([k, n]) => [k, byName.get(n)]))

  // ---- the character at rest, in its root's own space (so where it stands and which way it is turned do not matter)
  const remembered = model.__animRest
  const restLocal = new Map(bones.map((b) => [b, (remembered?.quats.get(b) || b.quaternion).clone()]))
  const restLocalPos = new Map(bones.map((b) => [b, (remembered?.pos.get(b) || b.position).clone()]))
  const restQ = new Map()
  const restP = new Map()
  const between = new Map() // bone → turn of whatever sits between it and its parent bone
  const parentBone = new Map()
  const known = new Set(bones)
  const rootInv = new THREE.Matrix4()
  const inRoot = (o) => {
    const p = V(), q = Q(), s = V()
    new THREE.Matrix4().multiplyMatrices(rootInv, o.matrixWorld).decompose(p, q, s)
    return { p, q }
  }
  const keep = bones.map((b) => [b, b.quaternion.clone(), b.position.clone()])
  let hands = []
  try {
    for (const b of bones) {
      b.quaternion.copy(restLocal.get(b))
      b.position.copy(restLocalPos.get(b))
    }
    model.root.updateWorldMatrix(true, true)
    rootInv.copy(model.root.matrixWorld).invert()
    for (const b of bones) {
      const { p, q } = inRoot(b)
      restQ.set(b, q)
      restP.set(b, p)
    }
    for (const b of bones) {
      let up = b.parent
      while (up && !known.has(up)) up = up.parent
      parentBone.set(b, up || null)
      const parentQ = b.parent ? inRoot(b.parent).q : Q()
      between.set(b, up ? restQ.get(up).clone().invert().multiply(parentQ) : parentQ)
    }
    hands = analyseHands(bones, (b) => restLocal.get(b) || null)
  } finally {
    for (const [b, q, p] of keep) {
      b.quaternion.copy(q)
      b.position.copy(p)
    }
    model.root.updateWorldMatrix(true, true)
  }
  const depth = (b) => { let d = 0; for (let p = b.parent; p; p = p.parent) d++; return d }
  const order = [...bones].sort((a, b) => depth(a) - depth(b))

  const face = Q().setFromAxisAngle(Y, detectFacingYaw(bones, restP, Object.values(slot).filter(Boolean)))
  const faceInv = face.clone().invert()
  const restDir = (from, to) => {
    if (!from || !to) return null
    const d = restP.get(to).clone().sub(restP.get(from)).applyQuaternion(faceInv)
    return d.lengthSq() > 1e-10 ? d.normalize() : null
  }

  const limb = {}
  for (const S of ['L', 'R']) {
    const arm = restDir(slot[`upperArm.${S}`], slot[`lowerArm.${S}`])
    const leg = restDir(slot[`upperLeg.${S}`], slot[`lowerLeg.${S}`])
    // The axis the joint folds around at rest: elbows fold the forearm forwards, knees fold the shin back.
    const hinge = (dir, folds) => {
      const h = dir && dir.clone().cross(folds)
      return h && h.lengthSq() > 0.04 ? h.normalize() : null
    }
    const sole = restDir(slot[`foot.${S}`], slot[`toe.${S}`]) || Z.clone()
    sole.y = 0
    const rig = hands.find((h) => h.hand === slot[`hand.${S}`]) || hands.find((h) => h.side === S) || null
    limb[S] = {
      arm: { upper: arm, lower: restDir(slot[`lowerArm.${S}`], slot[`hand.${S}`]) || arm, hinge: hinge(arm, Z) },
      leg: { upper: leg, lower: restDir(slot[`lowerLeg.${S}`], slot[`foot.${S}`]) || leg, hinge: hinge(leg, Z.clone().negate()) },
      sole: sole.lengthSq() > 1e-4 ? sole.normalize() : Z.clone(),
      hand: rig,
      // the palm's frame at rest, in the performer's axes
      palm: rig ? faceInv.clone().multiply(restQ.get(rig.hand)).multiply(rig.frame.handLocal) : null,
    }
  }
  const hips = slot.hips || null
  const groundBones = ['foot.L', 'foot.R', 'toe.L', 'toe.R'].map((k) => slot[k]).filter(Boolean)
  const lowest = () => Math.min(...groundBones.map((b) => V().setFromMatrixPosition(b.matrixWorld).applyMatrix4(rootInv).y))
  const restLowest = groundBones.length ? Math.min(...groundBones.map((b) => restP.get(b).y)) : 0
  const sizeRatio = hips && groundBones.length ? Math.max(0, restP.get(hips).y - restLowest) / (PERSON_HIP_HEIGHT - 0.05) : 1

  // ---- what carries over from frame to frame
  let held
  let neutral
  const reset = () => {
    held = { dir: {}, roll: {}, palm: {}, fingers: {}, lastT: null, earToHead: Q().setFromAxisAngle(X, 12 * DEG), x0: null, body: null }
  }
  const clearNeutral = () => { neutral = { level: Q(), head: Q() } }
  reset()
  clearNeutral()

  const points = (f) => f.pose.map((p) => V(p[0], p[1], p[2]).applyQuaternion(neutral.level))
  const seen = (f, ...ids) => ids.every((i) => f.vis[i] >= SEEN)
  function torso(f, p) {
    if (!seen(f, LM.shoulderL, LM.shoulderR)) return null
    const across = p[LM.shoulderL].clone().sub(p[LM.shoulderR])
    const hipsSeen = seen(f, LM.hipL, LM.hipR)
    const up = hipsSeen ? p[LM.shoulderL].clone().add(p[LM.shoulderR]).sub(p[LM.hipL]).sub(p[LM.hipR]) : Y.clone()
    return { chest: basisQuat(across, up), up: up.normalize(), hipsSeen }
  }
  // Ears and nose, for when the face itself cannot be read (turned away, or too far off).
  function headFromEars(f, p) {
    if (!seen(f, LM.earL, LM.earR, LM.nose)) return null
    const across = p[LM.earL].clone().sub(p[LM.earR])
    const forward = p[LM.nose].clone().sub(p[LM.earL].clone().add(p[LM.earR]).multiplyScalar(0.5))
    return basisQuat(across, forward.cross(across))
  }

  // Aim a two-part limb. parent: the delta it hangs from. Returns the deltas of its two parts.
  function solveLimb(key, rest, parent, u, l, dt, maxRoll) {
    const upper = swingTo(rest.upper.clone().applyQuaternion(parent), u).multiply(parent)
    let roll = 0
    let sure = 0
    if (l && rest.hinge) {
      const n = u.clone().cross(l)
      sure = smooth(0.25, 0.6, n.length()) // nearly straight: which way it bends is noise
      if (sure > 0) {
        const h = rest.hinge.clone().applyQuaternion(upper)
        h.addScaledVector(u, -h.dot(u))
        if (h.lengthSq() > 1e-4) roll = Math.max(-maxRoll, Math.min(maxRoll, angleAbout(u, h.normalize(), n.normalize())))
      }
    }
    const before = held.roll[key]
    const k = before === undefined ? 1 : 1 - Math.exp(-dt / 0.09)
    held.roll[key] = (before || 0) + (roll * sure - (before || 0)) * k
    upper.premultiply(Q().setFromAxisAngle(u, held.roll[key]))
    const lower = l ? swingTo(rest.lower.clone().applyQuaternion(upper), l).multiply(upper) : upper.clone()
    return { upper, lower }
  }

  // Last seen direction from one point to another (null until it has been seen once).
  function direction(key, f, p, from, to) {
    if (seen(f, from, to)) {
      const d = p[to].clone().sub(p[from])
      if (d.lengthSq() > 1e-6) held.dir[key] = d.normalize()
    }
    return held.dir[key] ? held.dir[key].clone() : null
  }

  function palmQuat(S, h) {
    const at = (i) => V(...h[i])
    const along = at(9).sub(at(0)).normalize()
    const across = at(17).sub(at(5))
    if (S === 'R') across.negate()
    return basisQuat(across, along, 'up')
  }

  // How far each finger joint is bent: { index: [knuckle, middle, tip] } in radians.
  function fingerBends(S, h, palm) {
    const at = (i) => V(...h[i])
    const out = {}
    const normal = Z.clone().applyQuaternion(palm)
    const between3 = (a, b, c) => at(b).sub(at(a)).angleTo(at(c).sub(at(b)))
    const cap = (v, lo, hi) => Math.min(hi * DEG, Math.max(lo * DEG, v))
    for (const [finger, m] of [['index', 5], ['middle', 9], ['ring', 13], ['pinky', 17]]) {
      const hand = at(m).sub(at(0)).normalize()
      const first = at(m + 1).sub(at(m)).normalize()
      const knuckle = Math.atan2(first.dot(normal) - hand.dot(normal) * first.dot(hand), first.dot(hand))
      out[finger] = [cap(knuckle, -15, 90), cap(between3(m, m + 1, m + 2), 0, 105), cap(between3(m + 1, m + 2, m + 3), 0, 75)]
    }
    const open = at(2).sub(at(1)).angleTo(at(5).sub(at(0)))
    out.thumb = [cap(40 * DEG - open, 0, 35), cap(between3(1, 2, 3), 0, 50), cap(between3(2, 3, 4), 0, 70)]
    return out
  }

  // ---- one frame ----
  // opts: { torso, legs, hands, head, ground, sideways }. Poses the character and returns the bones it drove.
  function apply(frame, opts) {
    const dt = held.lastT == null ? 1 / 30 : Math.min(0.25, Math.max(0.001, frame.t - held.lastT))
    held.lastT = frame.t
    const delta = new Map() // bone → turn from rest, in the performer's axes
    const local = new Map() // bone → its own rotation, given directly (fingers)
    const put = (key, q) => { if (q && slot[key]) delta.set(slot[key], q) }

    const body = opts.torso || opts.legs
    const p = frame.pose && body ? points(frame) : null
    let chest = Q()
    if (body) {
      const now = p && torso(frame, p)
      if (now?.chest) {
        const pelvis = opts.legs && now.hipsSeen
          ? basisQuat(
            p[LM.hipL].clone().sub(p[LM.hipR]),
            // bent over, the pelvis tips a little less than the back does; sitting, a little further back
            now.up.clone().addScaledVector(p[LM.kneeL].clone().sub(p[LM.hipL]).normalize().add(p[LM.kneeR].clone().sub(p[LM.hipR]).normalize()), seen(frame, LM.kneeL, LM.kneeR) ? -0.17 : 0),
          )
          : null
        held.body = { chest: now.chest, pelvis: pelvis || (opts.legs ? held.body?.pelvis : null) || null }
      }
      if (held.body) {
        chest = held.body.chest.clone()
        const pelvis = held.body.pelvis || Q()
        if (opts.legs) put('hips', pelvis)
        put('spine', slot.chest ? pelvis.clone().slerp(chest, 0.5) : chest.clone())
        put('chest', chest.clone())
      }
    }

    if (opts.head) {
      let head = frame.head ? Q().set(...frame.head).multiply(neutral.head.clone().invert()) : null
      if (head) head = neutral.level.clone().multiply(head).multiply(neutral.level.clone().invert())
      const ears = p && headFromEars(frame, p)
      if (head && ears) held.earToHead.slerp(ears.clone().invert().multiply(head), 0.1) // learn how the ears sit on this head
      else if (ears) head = ears.multiply(held.earToHead)
      if (head) held.head = chest.clone().invert().multiply(head)
      if (held.head) {
        const rel = limited(held.head, 80 * DEG)
        put('neck', chest.clone().multiply(Q().slerp(rel, 0.45)))
        put('head', chest.clone().multiply(rel))
      }
    }

    if (opts.torso && p) {
      for (const S of ['L', 'R']) {
        const rest = limb[S].arm
        if (!rest.upper) continue
        const u = direction(`arm${S}`, frame, p, LM[`shoulder${S}`], LM[`elbow${S}`])
        const l = direction(`fore${S}`, frame, p, LM[`elbow${S}`], LM[`wrist${S}`])
        if (!u) continue
        const { upper, lower } = solveLimb(`arm${S}`, rest, chest, u, l, dt, 130 * DEG)
        put(`upperArm.${S}`, upper)
        solveHand(S, frame, lower, rest.lower, dt, opts.hands, put, local)
        put(`lowerArm.${S}`, lower)
      }
    }

    if (opts.legs && p) {
      for (const S of ['L', 'R']) {
        const rest = limb[S].leg
        if (!rest.upper) continue
        const u = direction(`thigh${S}`, frame, p, LM[`hip${S}`], LM[`knee${S}`])
        const l = direction(`shin${S}`, frame, p, LM[`knee${S}`], LM[`ankle${S}`])
        if (!u) continue
        const { upper, lower } = solveLimb(`leg${S}`, rest, held.body?.pelvis || Q(), u, l, dt, 75 * DEG)
        put(`upperLeg.${S}`, upper)
        put(`lowerLeg.${S}`, lower)
        const sole = direction(`sole${S}`, frame, p, LM[`heel${S}`], LM[`toe${S}`])
        if (sole) put(`foot.${S}`, swingTo(limb[S].sole.clone().applyQuaternion(lower), sole).multiply(lower))
      }
    }

    // ---- deltas → each bone's own rotation
    const world = new Map()
    const below = new Set() // driven, or under a driven bone
    for (const b of order) {
      const up = parentBone.get(b)
      const parentQ = (up ? world.get(up).clone() : Q()).multiply(between.get(b))
      const d = delta.get(b)
      if (d) b.quaternion.copy(parentQ.clone().invert().multiply(face).multiply(d).multiply(faceInv).multiply(restQ.get(b)).normalize())
      else if (local.has(b)) b.quaternion.copy(local.get(b))
      if (d || local.has(b) || (up && below.has(up))) below.add(b)
      // Above everything driven, count the body as at rest: a head turn is then added to whatever the body is doing.
      world.set(b, parentQ.multiply(below.has(b) ? b.quaternion : restLocal.get(b)))
    }

    let moved = null
    if (opts.legs && hips && held.body && groundBones.length) {
      hips.position.copy(restLocalPos.get(hips))
      model.root.updateWorldMatrix(true, true)
      rootInv.copy(model.root.matrixWorld).invert()
      const offset = V()
      if (opts.ground !== false) offset.y = restLowest - lowest() // the lower foot stands where the feet stand at rest
      if (opts.sideways && frame.hipX != null) held.x = frame.hipX
      if (opts.sideways && held.x != null) {
        if (held.x0 == null) held.x0 = held.x
        offset.x = (held.x - held.x0) * sizeRatio
      }
      offset.applyQuaternion(face)
      const at = V().setFromMatrixPosition(hips.matrixWorld).applyMatrix4(rootInv).add(offset)
      hips.position.copy(at.applyMatrix4(new THREE.Matrix4().multiplyMatrices(rootInv, hips.parent.matrixWorld).invert()))
      moved = hips
    }
    return { bones: [...delta.keys(), ...local.keys()], moved }
  }

  function solveHand(S, frame, lower, along, dt, on, put, local) {
    const rig = limb[S].hand
    const tracked = on && rig ? frame.hands[S] : null
    const palm = tracked && palmQuat(S, tracked.map((h) => V(...h).applyQuaternion(neutral.level).toArray()))
    const ease = 1 - Math.exp(-dt / 0.07)
    let rel = Q() // how the hand is turned on the forearm
    if (palm) {
      rel = limited(lower.clone().invert().multiply(palm).multiply(limb[S].palm.clone().invert()), 110 * DEG)
      held.palm[S] = { rel: held.palm[S] ? held.palm[S].rel.slerp(rel, ease) : rel, t: frame.t }
      const bends = fingerBends(S, tracked, palmQuat(S, tracked))
      const was = held.fingers[S]
      held.fingers[S] = was ? Object.fromEntries(Object.entries(bends).map(([k, b]) => [k, b.map((v, i) => was[k][i] + (v - was[k][i]) * ease)])) : bends
    } else if (held.palm[S] && frame.t - held.palm[S].t > 0.4) {
      held.palm[S].rel.slerp(Q(), ease * 0.4) // lost for a while: ease back in line with the forearm
    }
    if (held.palm[S]) rel = held.palm[S].rel.clone()
    put(`hand.${S}`, lower.clone().multiply(rel))
    // The forearm takes half of the hand's roll, or the wrist would look wrung.
    const roll = 2 * Math.atan2(V(rel.x, rel.y, rel.z).dot(along), rel.w)
    lower.multiply(Q().setFromAxisAngle(along, Math.atan2(Math.sin(roll), Math.cos(roll)) * 0.5))
    if (!held.fingers[S]) return
    for (const [finger, chain] of Object.entries(rig.fingers)) {
      chain.forEach((bone, i) => {
        const { C, restLocal: rest } = rig.frame.bones.get(bone)
        const bend = Q().setFromAxisAngle(rig.frame.curlAxis.get(bone), held.fingers[S][finger][i] || 0)
        local.set(bone, rest.clone().multiply(C).multiply(bend).multiply(C.clone().invert()).normalize())
      })
    }
  }

  return {
    slots: slotName,
    hasBody: !!(slot.hips || slot.spine || slot.chest) && !!(slot['upperArm.L'] || slot['upperArm.R']),
    hasHead: !!(slot.head || slot.neck),
    hasHands: hands.length > 0,
    apply,
    reset,
    clearNeutral,
    // The performer is standing straight and facing the camera now: whatever tilt is left is the camera's.
    setNeutral(frame, { body = true } = {}) {
      clearNeutral()
      const chest = body && frame.pose ? torso(frame, points(frame))?.chest : null
      if (chest) neutral.level = limited(chest.clone().invert(), 45 * DEG)
      if (frame.head) neutral.head = Q().set(...frame.head)
      const x = frame.hipX
      reset()
      held.x0 = x ?? null
    },
    toRest() {
      for (const b of bones) {
        b.quaternion.copy(restLocal.get(b))
        b.position.copy(restLocalPos.get(b))
      }
    },
  }
}
