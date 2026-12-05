// ---------------------------------------------------------------------------
// Motion Tidy: optional, independent creative adjustments — speed, mirror,
// torso/head calming. Pure dense-array math; each returns a fresh dense
// object (speed/mirror change frame count or meaning enough that mutating in
// place would be confusing) plus a small report.
// ---------------------------------------------------------------------------
import * as THREE from 'three'

// ---- speed ------------------------------------------------------------------

function sampleQuatAt(arr, fps, count, t) {
  const f = THREE.MathUtils.clamp(t * fps, 0, count - 1)
  const i = Math.min(count - 2, Math.floor(f))
  const frac = f - i
  const qa = new THREE.Quaternion(arr[i * 4], arr[i * 4 + 1], arr[i * 4 + 2], arr[i * 4 + 3])
  if (frac <= 0) return qa
  const qb = new THREE.Quaternion(arr[(i + 1) * 4], arr[(i + 1) * 4 + 1], arr[(i + 1) * 4 + 2], arr[(i + 1) * 4 + 3])
  if (qa.dot(qb) < 0) qb.set(-qb.x, -qb.y, -qb.z, -qb.w)
  return qa.slerp(qb, frac)
}
function sampleVecAt(arr, dim, fps, count, t) {
  const f = THREE.MathUtils.clamp(t * fps, 0, count - 1)
  const i = Math.min(count - 2, Math.floor(f))
  const frac = f - i
  const out = new Array(dim)
  for (let d = 0; d < dim; d++) out[d] = arr[i * dim + d] * (1 - frac) + arr[(i + 1) * dim + d] * frac
  return out
}

// opts.multiplier: overall speed (2 = twice as fast / half duration).
// opts.armLegSeparate + opts.armMultiplier: arms/spine/head play at their
// OWN rate (looping within the new timeline against their own original
// duration) while legs/everything else follow `multiplier`. Warns when the
// two rates aren't simply commensurate (the loop wouldn't close cleanly).
export function applySpeed(dense, skeleton, opts = {}) {
  const multiplier = opts.multiplier ?? 1
  if (multiplier <= 0) return { pass: 'speed', changed: false, warning: 'Speed multiplier must be positive.' }
  const armMultiplier = opts.armLegSeparate ? (opts.armMultiplier ?? multiplier) : multiplier
  const newDuration = dense.duration / multiplier
  const newCount = Math.max(2, Math.round(newDuration * dense.fps) + 1)
  const times = Float32Array.from({ length: newCount }, (_, i) => Math.min(newDuration, i / dense.fps))

  const armNames = new Set()
  if (opts.armLegSeparate) {
    for (const s of ['L', 'R']) for (const n of skeleton.chains.arms?.[s] || []) armNames.add(n)
    for (const n of skeleton.spineChain) armNames.add(n)
    if (skeleton.neck) armNames.add(skeleton.neck)
    if (skeleton.head) armNames.add(skeleton.head)
  }

  const quat = new Map(), pos = new Map()
  for (const name of skeleton.order) {
    const srcQ = dense.quat.get(name)
    const srcP = dense.pos.get(name)
    const rate = armNames.has(name) ? armMultiplier : multiplier
    if (srcQ) {
      const out = new Float32Array(newCount * 4)
      for (let k = 0; k < newCount; k++) {
        let t = times[k] * rate
        if (armNames.has(name)) t %= dense.duration || 1
        const q = sampleQuatAt(srcQ, dense.fps, dense.count, t)
        out[k * 4] = q.x; out[k * 4 + 1] = q.y; out[k * 4 + 2] = q.z; out[k * 4 + 3] = q.w
      }
      quat.set(name, out)
    }
    if (srcP) {
      const out = new Float32Array(newCount * 3)
      for (let k = 0; k < newCount; k++) {
        let t = times[k] * rate
        if (armNames.has(name)) t %= dense.duration || 1
        const p = sampleVecAt(srcP, 3, dense.fps, dense.count, t)
        out.set(p, k * 3)
      }
      pos.set(name, out)
    } else pos.set(name, null)
  }
  let root = null
  if (dense.root) {
    const q = new Float32Array(newCount * 4), p = new Float32Array(newCount * 3)
    for (let k = 0; k < newCount; k++) {
      const t = times[k] * multiplier
      const qq = sampleQuatAt(dense.root.quat, dense.fps, dense.count, t)
      q[k * 4] = qq.x; q[k * 4 + 1] = qq.y; q[k * 4 + 2] = qq.z; q[k * 4 + 3] = qq.w
      p.set(sampleVecAt(dense.root.pos, 3, dense.fps, dense.count, t), k * 3)
    }
    root = { pos: p, quat: q }
  }

  const result = { fps: dense.fps, count: newCount, duration: times[newCount - 1], times, quat, pos, root }
  const report = { pass: 'speed', changed: true, multiplier, armMultiplier }
  if (opts.armLegSeparate && multiplier !== armMultiplier) {
    const ratio = multiplier / armMultiplier
    const nearInt = Math.abs(ratio - Math.round(ratio)) < 0.02 || Math.abs(1 / ratio - Math.round(1 / ratio)) < 0.02
    if (!nearInt) report.warning = 'Leg and arm speeds are not a simple multiple of each other — a loop made from this clip may not close cleanly at the seam.'
  }
  return { dense: result, report }
}

// ---- mirror -------------------------------------------------------------------

// Rest-relative world-rotation mirror (not local euler negation — correct
// for any rig): each bone takes its L/R partner's rotation relative to the
// partner's OWN rest, reflects it across the YZ plane, then re-applies it
// relative to this bone's own rest. Centre bones (no partner) mirror
// against themselves. Same idea as animation.js's mirrorClip, generalised
// to Motion Tidy's skeleton/dense shape instead of the live app model.
export function mirrorDense(skeleton, dense) {
  const quat = new Map(), pos = new Map()
  const qa = new THREE.Quaternion(), delta = new THREE.Quaternion(), after = new THREE.Quaternion()
  for (const name of skeleton.order) {
    const srcName = skeleton.pairs.get(name) || name
    const srcQ = dense.quat.get(srcName)
    if (srcQ) {
      const restSrc = skeleton.byName.get(srcName).restQuat
      const restDst = skeleton.byName.get(name).restQuat
      const restSrcInv = new THREE.Quaternion(restSrc.x, restSrc.y, restSrc.z, restSrc.w).invert()
      const restDstQ = new THREE.Quaternion(restDst.x, restDst.y, restDst.z, restDst.w)
      const out = new Float32Array(dense.count * 4)
      for (let i = 0; i < dense.count; i++) {
        qa.set(srcQ[i * 4], srcQ[i * 4 + 1], srcQ[i * 4 + 2], srcQ[i * 4 + 3])
        delta.copy(restSrcInv).multiply(qa)
        delta.set(delta.x, -delta.y, -delta.z, delta.w)
        after.copy(restDstQ).multiply(delta)
        out[i * 4] = after.x; out[i * 4 + 1] = after.y; out[i * 4 + 2] = after.z; out[i * 4 + 3] = after.w
      }
      quat.set(name, out)
    }
    const srcP = dense.pos.get(srcName)
    if (srcP) {
      const restPSrc = skeleton.byName.get(srcName).restPos
      const restPDst = skeleton.byName.get(name).restPos
      const out = new Float32Array(dense.count * 3)
      for (let i = 0; i < dense.count; i++) {
        const dx = srcP[i * 3] - restPSrc.x, dy = srcP[i * 3 + 1] - restPSrc.y, dz = srcP[i * 3 + 2] - restPSrc.z
        out[i * 3] = restPDst.x - dx; out[i * 3 + 1] = restPDst.y + dy; out[i * 3 + 2] = restPDst.z + dz
      }
      pos.set(name, out)
    } else pos.set(name, null)
  }
  let root = null
  if (dense.root) {
    const q = new Float32Array(dense.count * 4), p = new Float32Array(dense.count * 3)
    for (let i = 0; i < dense.count; i++) {
      qa.set(dense.root.quat[i * 4], dense.root.quat[i * 4 + 1], dense.root.quat[i * 4 + 2], dense.root.quat[i * 4 + 3])
      q[i * 4] = qa.x; q[i * 4 + 1] = -qa.y; q[i * 4 + 2] = -qa.z; q[i * 4 + 3] = qa.w
      p[i * 3] = -dense.root.pos[i * 3]; p[i * 3 + 1] = dense.root.pos[i * 3 + 1]; p[i * 3 + 2] = dense.root.pos[i * 3 + 2]
    }
    root = { pos: p, quat: q }
  }
  return { fps: dense.fps, count: dense.count, duration: dense.duration, times: dense.times, quat, pos, root }
}

// ---- torso / head calming ------------------------------------------------------

function clamp01(v) { return THREE.MathUtils.clamp(v, 0, 1) }

function localQuatAt(dense, skeleton, name, i) {
  const arr = dense.quat.get(name)
  if (arr) return new THREE.Quaternion(arr[i * 4], arr[i * 4 + 1], arr[i * 4 + 2], arr[i * 4 + 3])
  const r = skeleton.byName.get(name).restQuat
  return new THREE.Quaternion(r.x, r.y, r.z, r.w)
}
function writeLocal(dense, name, i, q, count) {
  let arr = dense.quat.get(name)
  if (!arr) { arr = new Float32Array(count * 4); dense.quat.set(name, arr) }
  arr[i * 4] = q.x; arr[i * 4 + 1] = q.y; arr[i * 4 + 2] = q.z; arr[i * 4 + 3] = q.w
}
function boneAxisToward(skeleton, name) {
  const info = skeleton.byName.get(name)
  const childName = info.children[0]
  if (childName) {
    const p = skeleton.byName.get(childName).restPos
    const v = new THREE.Vector3(p.x, p.y, p.z)
    if (v.lengthSq() > 1e-10) return v.normalize()
  }
  return new THREE.Vector3(0, 1, 0)
}
function splitSwingTwist(delta, axis) {
  const d = delta.clone()
  if (d.w < 0) d.set(-d.x, -d.y, -d.z, -d.w)
  const proj = d.x * axis.x + d.y * axis.y + d.z * axis.z
  const twist = new THREE.Quaternion(axis.x * proj, axis.y * proj, axis.z * proj, d.w)
  if (twist.lengthSq() < 1e-12) twist.set(0, 0, 0, 1); else twist.normalize()
  const swing = d.clone().multiply(twist.clone().invert())
  return { swing, twist }
}
function scaleRotation(q, t) { return new THREE.Quaternion().slerp(q, clamp01(t)) }

// The swingScale/twistScale-reduced version of this bone's OWN local
// rotation, relative to rest. Does not touch dense.
function ownLocalScaled(dense, skeleton, name, i, swingScale, twistScale) {
  const local = localQuatAt(dense, skeleton, name, i)
  const info = skeleton.byName.get(name)
  const rest = new THREE.Quaternion(info.restQuat.x, info.restQuat.y, info.restQuat.z, info.restQuat.w)
  const delta = rest.clone().invert().multiply(local)
  const axis = boneAxisToward(skeleton, name)
  const { swing, twist } = splitSwingTwist(delta, axis)
  const scaledSwing = scaleRotation(swing, swingScale)
  const scaledTwist = scaleRotation(twist, twistScale)
  return rest.clone().multiply(scaledSwing).multiply(scaledTwist)
}

// Scales the spine chain's rotation amplitude (opts.spineLeanPct = swing,
// opts.spineTwistPct = twist) and, separately, the head/neck's own amplitude
// (opts.headTiltPct = swing, opts.headTurnPct = twist) — each 0..1, 0 = no
// change. Arms and head/neck are then RE-SOLVED so their WORLD orientation
// stays exactly what it was (when their own pct is 0) or reflects only
// their own requested change (when it's not) — never the spine's. Mutates
// dense in place.
export function passTorsoCalm(dense, skeleton, opts = {}) {
  const leanScale = 1 - clamp01(opts.spineLeanPct ?? 0)
  const twistScale = 1 - clamp01(opts.spineTwistPct ?? 0)
  const headTiltScale = 1 - clamp01(opts.headTiltPct ?? 0)
  const headTurnScale = 1 - clamp01(opts.headTurnPct ?? 0)
  if (leanScale >= 1 && twistScale >= 1 && headTiltScale >= 1 && headTurnScale >= 1) return { pass: 'torsoCalm', changed: false }
  if (!skeleton.spineChain.length) return { pass: 'torsoCalm', changed: false, warning: 'No spine chain found.' }

  const armStarts = ['L', 'R'].map((s) => skeleton.chains.arms?.[s]?.[0]).filter(Boolean)
  const headChain = [skeleton.neck, skeleton.head].filter(Boolean)

  for (let i = 0; i < dense.count; i++) {
    let origAccum = new THREE.Quaternion()
    let newAccum = new THREE.Quaternion()
    if (skeleton.hips) {
      const hipsLocal = localQuatAt(dense, skeleton, skeleton.hips, i)
      origAccum = hipsLocal.clone(); newAccum = hipsLocal.clone()
    }
    for (const name of skeleton.spineChain) {
      const origLocal = localQuatAt(dense, skeleton, name, i)
      const newLocal = ownLocalScaled(dense, skeleton, name, i, leanScale, twistScale)
      origAccum = origAccum.clone().multiply(origLocal)
      newAccum = newAccum.clone().multiply(newLocal)
      writeLocal(dense, name, i, newLocal, dense.count)
    }
    for (const name of armStarts) {
      const origLocal = localQuatAt(dense, skeleton, name, i)
      const desiredWorld = origAccum.clone().multiply(origLocal)
      const newLocal = newAccum.clone().invert().multiply(desiredWorld)
      writeLocal(dense, name, i, newLocal, dense.count)
    }
    let ancestorOrig = origAccum, ancestorNew = newAccum
    for (const name of headChain) {
      const origLocal = localQuatAt(dense, skeleton, name, i)
      const scaledOwn = ownLocalScaled(dense, skeleton, name, i, headTiltScale, headTurnScale)
      const desiredWorld = ancestorOrig.clone().multiply(scaledOwn)
      const newLocal = ancestorNew.clone().invert().multiply(desiredWorld)
      writeLocal(dense, name, i, newLocal, dense.count)
      ancestorOrig = ancestorOrig.clone().multiply(origLocal)
      ancestorNew = desiredWorld
    }
  }
  return { pass: 'torsoCalm', changed: true }
}
