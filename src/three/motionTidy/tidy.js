// ---------------------------------------------------------------------------
// Motion Tidy: the individual cleanup passes. Each pass takes the dense
// per-frame array (clipData.js) plus the skeleton description and mutates
// the dense arrays IN PLACE, returning a small report of what it changed.
// Mutating in place is safe: the source clip is never touched — pipeline.js
// reads a fresh dense copy from the clip once, before any pass runs.
//
// Passes that only need per-frame LOCAL quaternion/position arrays (cleanup,
// facing, smoothing, posture, grounding, root motion) are pure array math.
// Passes that need real IK (joint limits, foot planting/levelling) drive a
// detached clone of the skeleton's bones — see buildWorkingBones below —
// never the live, visible character.
// ---------------------------------------------------------------------------
import * as THREE from 'three'
import { SMOOTHING, zeroPhaseQuat } from '../poseFinder/motion.js'
import { clampQuaternionForBone } from '../limits.js'
import { solveTwoBone } from '../ikpins.js'
import { detectPops, facingYawSeries, detectFloorY } from './analysis.js'
import { worldAtFrame } from './clipData.js'

const UP = new THREE.Vector3(0, 1, 0)

// ---- 1. Clean-up / unwrap --------------------------------------------------

// Hemisphere-continuity fix: a quaternion and its negation represent the
// same rotation, so a track can "flip" sign frame to frame with no visible
// pose change on its own, but it breaks slerp-based smoothing/looping
// downstream and can read as a 180deg pop. This is the quaternion-world
// equivalent of an euler unwrap. Mutates in place.
export function passCleanup(dense, skeleton) {
  let flips = 0
  for (const name of skeleton.order) {
    const q = dense.quat.get(name)
    if (!q) continue
    for (let i = 1; i < dense.count; i++) {
      const dot = q[(i - 1) * 4] * q[i * 4] + q[(i - 1) * 4 + 1] * q[i * 4 + 1] +
        q[(i - 1) * 4 + 2] * q[i * 4 + 2] + q[(i - 1) * 4 + 3] * q[i * 4 + 3]
      if (dot < 0) {
        q[i * 4] *= -1; q[i * 4 + 1] *= -1; q[i * 4 + 2] *= -1; q[i * 4 + 3] *= -1
        flips++
      }
    }
  }
  return { pass: 'cleanup', flips }
}

// ---- 2. Facing -------------------------------------------------------------

function median(values) {
  const s = Array.from(values).sort((a, b) => a - b)
  return s[s.length >> 1]
}

function unwrapAngles(series) {
  const out = new Float32Array(series.length)
  out[0] = series[0]
  for (let i = 1; i < series.length; i++) {
    let d = series[i] - series[i - 1]
    d -= Math.round(d / (2 * Math.PI)) * 2 * Math.PI
    out[i] = out[i - 1] + d
  }
  return out
}

function centeredMovingAverage(series, win) {
  const n = series.length
  const h = Math.max(0, (win - 1) >> 1)
  const out = new Float32Array(n)
  for (let i = 0; i < n; i++) {
    let s = 0, c = 0
    for (let k = Math.max(0, i - h); k <= Math.min(n - 1, i + h); k++) { s += series[k]; c++ }
    out[i] = s / c
  }
  return out
}

// Ground-projected yaw of a direction (vx, vz), using the same convention as
// bodyYawAtFrame: yaw 0 = +Z, positive toward +X.
function yawOf(x, z) {
  return Math.atan2(x, z)
}

function travelYaw(dense, skeleton) {
  const get = (i) => dense.root
    ? { x: dense.root.pos[i * 3], z: dense.root.pos[i * 3 + 2] }
    : (dense.pos.get(skeleton.hips) ? { x: dense.pos.get(skeleton.hips)[i * 3], z: dense.pos.get(skeleton.hips)[i * 3 + 2] } : null)
  const p0 = get(0)
  const p1 = get(dense.count - 1)
  if (!p0 || !p1) return null
  const dx = p1.x - p0.x, dz = p1.z - p0.z
  if (Math.hypot(dx, dz) < 0.05) return null
  return yawOf(dx, dz)
}

// Rotate the WHOLE clip about world Y by `deltaYaw` (a constant, or one value
// per frame) — applied to the character-placement root track if the clip has
// one, else to the hips bone (the topmost bone, so rotating it IS rotating
// the whole body — never applied to any other bone). Position is rotated as
// a displacement from frame 0, so a travelling clip keeps its path's shape
// and just turns to face a new direction.
function rotateWholeClipYaw(dense, skeleton, deltaYaw) {
  const quatArr = dense.root ? dense.root.quat : dense.quat.get(skeleton.hips)
  if (!quatArr) return false
  const posArr = dense.root ? dense.root.pos : dense.pos.get(skeleton.hips)
  const yawAt = (i) => (typeof deltaYaw === 'number' ? deltaYaw : deltaYaw[i])
  const x0 = posArr ? posArr[0] : 0
  const z0 = posArr ? posArr[2] : 0
  const q = new THREE.Quaternion(), d = new THREE.Quaternion()
  for (let i = 0; i < dense.count; i++) {
    const dy = yawAt(i)
    if (!dy) continue
    d.setFromAxisAngle(UP, dy)
    q.set(quatArr[i * 4], quatArr[i * 4 + 1], quatArr[i * 4 + 2], quatArr[i * 4 + 3])
    q.premultiply(d)
    quatArr[i * 4] = q.x; quatArr[i * 4 + 1] = q.y; quatArr[i * 4 + 2] = q.z; quatArr[i * 4 + 3] = q.w
    if (posArr) {
      const dx = posArr[i * 3] - x0, dz = posArr[i * 3 + 2] - z0
      const cos = Math.cos(dy), sin = Math.sin(dy)
      posArr[i * 3] = x0 + (dx * cos + dz * sin)
      posArr[i * 3 + 2] = z0 + (-dx * sin + dz * cos)
    }
  }
  return true
}

// opts.mode: 'keep' | 'forward' | 'travel' | 'straighten'
export function passFacing(dense, skeleton, opts = {}) {
  const mode = opts.mode || 'keep'
  if (mode === 'keep') return { pass: 'facing', mode, changed: false }

  if (mode === 'forward') {
    const series = facingYawSeries(skeleton, dense)
    const ref = median(series)
    const changed = rotateWholeClipYaw(dense, skeleton, -ref)
    return { pass: 'facing', mode, changed, appliedYawDeg: THREE.MathUtils.radToDeg(-ref) }
  }
  if (mode === 'travel') {
    const yaw = travelYaw(dense, skeleton)
    if (yaw == null) return { pass: 'facing', mode, changed: false, warning: 'No horizontal travel to align the facing to.' }
    const changed = rotateWholeClipYaw(dense, skeleton, -yaw)
    return { pass: 'facing', mode, changed, appliedYawDeg: THREE.MathUtils.radToDeg(-yaw) }
  }
  if (mode === 'straighten') {
    const series = facingYawSeries(skeleton, dense)
    const unwrapped = unwrapAngles(series)
    const win = Math.max(1, Math.round(dense.fps * (opts.driftWindowSec ?? 2)))
    const slow = centeredMovingAverage(unwrapped, win)
    const delta = new Float32Array(dense.count)
    for (let i = 0; i < dense.count; i++) delta[i] = -(slow[i] - slow[0])
    const changed = rotateWholeClipYaw(dense, skeleton, delta)
    return { pass: 'facing', mode, changed }
  }
  return { pass: 'facing', mode, changed: false }
}

// ---- 3. Smoothing, de-jitter, pop removal ----------------------------------

function angleBetweenArr(q, i, j) {
  const dot = THREE.MathUtils.clamp(
    Math.abs(q[i * 4] * q[j * 4] + q[i * 4 + 1] * q[j * 4 + 1] + q[i * 4 + 2] * q[j * 4 + 2] + q[i * 4 + 3] * q[j * 4 + 3]), -1, 1)
  return 2 * Math.acos(dot)
}

// Blend `smoothed` toward `raw` where the raw track's angular ACCELERATION is
// low (a fast but steady, intentional move) — only the noisy, high-
// acceleration frames (jitter) take the smoothed value. accelThresholdDeg is
// in degrees/sec^2 of angular acceleration.
function velocityAwareBlend(raw, smoothed, count, fps, accelThresholdDeg) {
  const dt = 1 / fps
  const speed = new Float32Array(count)
  for (let i = 1; i < count; i++) speed[i] = angleBetweenArr(raw, i - 1, i) / dt
  const accelThresh = THREE.MathUtils.degToRad(accelThresholdDeg)
  const out = new Float32Array(count * 4)
  const qa = new THREE.Quaternion(), qb = new THREE.Quaternion()
  for (let i = 0; i < count; i++) {
    const accel = i > 0 ? Math.abs(speed[i] - speed[i - 1]) / dt : 0
    const blend = THREE.MathUtils.clamp(accel / accelThresh, 0, 1)
    qa.set(raw[i * 4], raw[i * 4 + 1], raw[i * 4 + 2], raw[i * 4 + 3])
    qb.set(smoothed[i * 4], smoothed[i * 4 + 1], smoothed[i * 4 + 2], smoothed[i * 4 + 3])
    if (qa.dot(qb) < 0) qb.set(-qb.x, -qb.y, -qb.z, -qb.w)
    qa.slerp(qb, blend)
    out[i * 4] = qa.x; out[i * 4 + 1] = qa.y; out[i * 4 + 2] = qa.z; out[i * 4 + 3] = qa.w
  }
  return out
}

// opts.level: 'off'|'low'|'medium'|'high' (same feel as Pose Finder's).
// opts.velocityAware: only smooth where acceleration looks like noise.
// opts.removePops: interpolate over single-frame outliers first (default on).
export function passSmoothing(dense, skeleton, opts = {}) {
  const level = opts.level || 'off'
  const params = SMOOTHING[level]
  const removePops = opts.removePops !== false
  const report = { pass: 'smoothing', level, popsFixed: 0, bonesSmoothed: 0 }

  for (const name of skeleton.order) {
    const q = dense.quat.get(name)
    if (!q) continue

    if (removePops) {
      const pops = detectPops(dense, name, { thresholdDeg: opts.popThresholdDeg ?? 25 })
      if (pops.length) {
        const qa = new THREE.Quaternion(), qb = new THREE.Quaternion()
        for (const i of pops) {
          qa.set(q[(i - 1) * 4], q[(i - 1) * 4 + 1], q[(i - 1) * 4 + 2], q[(i - 1) * 4 + 3])
          qb.set(q[(i + 1) * 4], q[(i + 1) * 4 + 1], q[(i + 1) * 4 + 2], q[(i + 1) * 4 + 3])
          if (qa.dot(qb) < 0) qb.set(-qb.x, -qb.y, -qb.z, -qb.w)
          qa.slerp(qb, 0.5)
          q[i * 4] = qa.x; q[i * 4 + 1] = qa.y; q[i * 4 + 2] = qa.z; q[i * 4 + 3] = qa.w
        }
        report.popsFixed += pops.length
      }
    }

    if (params) {
      const smoothed = zeroPhaseQuat(q, dense.count, 1 / dense.fps, params)
      const result = opts.velocityAware
        ? velocityAwareBlend(q, smoothed, dense.count, dense.fps, opts.accelThresholdDeg ?? 600)
        : smoothed
      q.set(result)
      report.bonesSmoothed++
    }
  }
  return report
}

// ---- 5. Posture -------------------------------------------------------------

// Scale the spine chain's rotation toward rest by `uprightPct` (0 = no
// change, 1 = fully upright/rest). Each spine bone's LOCAL rotation is
// slerped toward identity independently — this is deliberately simple (the
// brief's torso-calming compensation that preserves arm/head world direction
// lives in adjust.js, stage 2b; this pass is the one-shot "straighten a
// slouch" fix, not a reversible amplitude scale).
export function passPosture(dense, skeleton, opts = {}) {
  const pct = THREE.MathUtils.clamp(opts.uprightPct ?? 0, 0, 1)
  if (!pct || !skeleton.spineChain.length) return { pass: 'posture', changed: false }
  const q = new THREE.Quaternion(), rest = new THREE.Quaternion(), id = new THREE.Quaternion()
  for (const name of skeleton.spineChain) {
    const arr = dense.quat.get(name)
    if (!arr) continue
    for (let i = 0; i < dense.count; i++) {
      q.set(arr[i * 4], arr[i * 4 + 1], arr[i * 4 + 2], arr[i * 4 + 3])
      q.slerp(id, pct)
      arr[i * 4] = q.x; arr[i * 4 + 1] = q.y; arr[i * 4 + 2] = q.z; arr[i * 4 + 3] = q.w
    }
  }
  return { pass: 'posture', changed: true, uprightPct: pct }
}

// ---- 9. Floor and grounding -------------------------------------------------

// opts.mode: 'off' | 'natural' (one global offset so the lowest point of the
// whole clip touches the floor) | 'strict' (every frame's lowest point sits
// exactly on the floor) | 'liftOnly' (only raise frames that dip below it).
export function passGrounding(dense, skeleton, opts = {}) {
  const mode = opts.mode || 'off'
  if (mode === 'off') return { pass: 'grounding', mode, changed: false }
  const floorY = opts.floorY ?? detectFloorY(skeleton, dense)
  const targetY = opts.groundY ?? 0

  const posArr = dense.root ? dense.root.pos : dense.pos.get(skeleton.hips)
  if (!posArr) return { pass: 'grounding', mode, changed: false, warning: 'No root/hips position track to ground.' }

  if (mode === 'natural') {
    const lift = targetY - floorY
    for (let i = 0; i < dense.count; i++) posArr[i * 3 + 1] += lift
    return { pass: 'grounding', mode, changed: true, liftApplied: lift }
  }

  // strict / liftOnly need the per-frame lowest point, which depends on the
  // WHOLE pose (not just the root), so walk every frame's FK once.
  const footNames = []
  for (const side of ['L', 'R']) for (const n of skeleton.chains.legs?.[side] || []) {
    const slot = skeleton.byName.get(n)?.slot
    if (slot && (slot.startsWith('foot') || slot.startsWith('toe'))) footNames.push(n)
  }
  const scanNames = footNames.length ? footNames : skeleton.order
  let framesLifted = 0
  for (let i = 0; i < dense.count; i++) {
    const world = worldAtFrame(skeleton, dense, i)
    let lowest = Infinity
    for (const n of scanNames) { const w = world.get(n); if (w && w.pos.y < lowest) lowest = w.pos.y }
    if (!Number.isFinite(lowest)) continue
    const need = targetY - lowest
    if (mode === 'strict' || (mode === 'liftOnly' && need > 0)) {
      if (Math.abs(need) > 1e-6) { posArr[i * 3 + 1] += need; framesLifted++ }
    }
  }
  return { pass: 'grounding', mode, changed: framesLifted > 0, framesLifted }
}

// ---- 10. Root motion handling ----------------------------------------------

// opts.mode: 'keep' | 'inPlace' (drop horizontal travel, keep vertical bob) |
// 'addFromFeet' (derive travel from planted-foot backward speed).
// `contacts` is detectFootContacts's output (needed for 'addFromFeet').
export function passRootMotion(dense, skeleton, contacts, opts = {}) {
  const mode = opts.mode || 'keep'
  if (mode === 'keep') return { pass: 'rootMotion', mode, changed: false }
  const posArr = dense.root ? dense.root.pos : dense.pos.get(skeleton.hips)
  if (!posArr) return { pass: 'rootMotion', mode, changed: false }

  if (mode === 'inPlace') {
    const x0 = posArr[0], z0 = posArr[2]
    for (let i = 0; i < dense.count; i++) { posArr[i * 3] = x0; posArr[i * 3 + 2] = z0 }
    return { pass: 'rootMotion', mode, changed: true }
  }

  if (mode === 'addFromFeet') {
    const speedMul = opts.speedMultiplier ?? 1
    const dt = 1 / dense.fps
    const planted = ['L', 'R'].map((s) => contacts?.[s]).filter(Boolean)
    if (!planted.length) return { pass: 'rootMotion', mode, changed: false, warning: 'No foot contact data to derive travel from.' }
    // Average horizontal velocity of whichever feet are planted this frame,
    // in world space (sign-negated: a planted foot moving backward relative
    // to the body means the body is moving forward over it).
    const vx = new Float32Array(dense.count), vz = new Float32Array(dense.count)
    const prevWorld = new Map()
    for (let i = 1; i < dense.count; i++) {
      const world = worldAtFrame(skeleton, dense, i)
      let sx = 0, sz = 0, n = 0
      for (const c of planted) {
        if (!c.planted[i]) continue
        const w = world.get(c.boneName)
        const pw = prevWorld.get(c.boneName)
        if (w && pw) { sx += -(w.pos.x - pw.x) / dt; sz += -(w.pos.z - pw.z) / dt; n++ }
      }
      if (n) { vx[i] = sx / n; vz[i] = sz / n }
      for (const c of planted) { const w = world.get(c.boneName); if (w) prevWorld.set(c.boneName, w.pos.clone()) }
    }
    let x = posArr[0], z = posArr[2]
    for (let i = 1; i < dense.count; i++) {
      x += vx[i] * dt * speedMul
      z += vz[i] * dt * speedMul
      posArr[i * 3] = x
      posArr[i * 3 + 2] = z
    }
    return { pass: 'rootMotion', mode, changed: true, speedMultiplier: speedMul }
  }
  return { pass: 'rootMotion', mode, changed: false }
}

// ---- 4. Joint limits --------------------------------------------------------

// Clamps every bone with a registered limit spec (src/three/limits.js,
// already populated for the active character via setLimitsModel when it
// loaded) to its natural range at every frame. Reuses the app's own
// swing/twist clamp — including its asymmetric hinge allowance, which is
// what gives knees/elbows "no hyperextension" for free — instead of
// duplicating ROLE_LIMITS. Requires live THREE.Bone references (skeleton.js
// keeps one per bone precisely for this).
export function passJointLimits(dense, skeleton) {
  const q = new THREE.Quaternion()
  let framesClamped = 0
  const bonesClamped = new Set()
  for (const name of skeleton.order) {
    const info = skeleton.byName.get(name)
    const arr = dense.quat.get(name)
    if (!arr || !info?.bone) continue
    for (let i = 0; i < dense.count; i++) {
      q.set(arr[i * 4], arr[i * 4 + 1], arr[i * 4 + 2], arr[i * 4 + 3])
      if (clampQuaternionForBone(info.bone, q)) {
        arr[i * 4] = q.x; arr[i * 4 + 1] = q.y; arr[i * 4 + 2] = q.z; arr[i * 4 + 3] = q.w
        framesClamped++
        bonesClamped.add(name)
      }
    }
  }
  return { pass: 'jointLimits', changed: framesClamped > 0, framesClamped, bonesClamped: [...bonesClamped] }
}

// ---- detached working bones (for IK-driven passes) -------------------------

// A free-standing clone of the skeleton's hierarchy — real THREE.Bone
// objects, parented to each other exactly like the live rig, but never
// attached to the scene/renderer. Lets foot planting/levelling reuse the
// app's real IK solvers (ikpins.js) frame by frame without ever touching the
// visible character while Motion Tidy is working on a copy in the
// background.
export function buildWorkingBones(skeleton) {
  const byName = new Map()
  for (const name of skeleton.order) {
    const info = skeleton.byName.get(name)
    const b = new THREE.Bone()
    b.name = name
    b.position.set(info.restPos.x, info.restPos.y, info.restPos.z)
    b.quaternion.set(info.restQuat.x, info.restQuat.y, info.restQuat.z, info.restQuat.w)
    byName.set(name, b)
  }
  for (const name of skeleton.order) {
    const info = skeleton.byName.get(name)
    if (info.parent) byName.get(info.parent).add(byName.get(name))
  }
  return byName
}

function setFrame(byName, skeleton, dense, frameIndex) {
  for (const name of skeleton.order) {
    const bone = byName.get(name)
    const q = dense.quat.get(name)
    const p = dense.pos.get(name)
    if (q) bone.quaternion.set(q[frameIndex * 4], q[frameIndex * 4 + 1], q[frameIndex * 4 + 2], q[frameIndex * 4 + 3])
    if (p) bone.position.set(p[frameIndex * 3], p[frameIndex * 3 + 1], p[frameIndex * 3 + 2])
  }
}

function readFrame(byName, skeleton, dense, frameIndex, names) {
  for (const name of names) {
    const bone = byName.get(name)
    const q = dense.quat.get(name)
    if (q) { q[frameIndex * 4] = bone.quaternion.x; q[frameIndex * 4 + 1] = bone.quaternion.y; q[frameIndex * 4 + 2] = bone.quaternion.z; q[frameIndex * 4 + 3] = bone.quaternion.w }
  }
}

// ---- 7. Foot planting / anti-slide ------------------------------------------

// Eased weight that is 0 at the very start/end of a stance run and 1 through
// its middle, over `easeFrames` frames each side — avoids a pop when the
// plant kicks in or releases.
function stanceWeight(planted, i, easeFrames) {
  if (!planted[i]) return 0
  let sinceStart = 0
  for (let k = i; k >= 0 && planted[k]; k--) sinceStart++
  let sinceEnd = 0
  for (let k = i; k < planted.length && planted[k]; k++) sinceEnd++
  const edge = Math.min(sinceStart, sinceEnd)
  return Math.min(1, edge / Math.max(1, easeFrames))
}

// opts.strength: 0..1 blend of the IK-held position vs the original.
// opts.easeFrames: frames of ease-in/out at each stance's edges.
// opts.protectFrames: [[start,end], ...] frame-index ranges to leave
// bit-identical (a user's own hand-fixed frames).
export function passFootPlant(skeleton, dense, contacts, opts = {}) {
  const strength = THREE.MathUtils.clamp(opts.strength ?? 1, 0, 1)
  const easeFrames = opts.easeFrames ?? Math.round(dense.fps * 0.1)
  const protect = opts.protectFrames || []
  const inProtected = (i) => protect.some(([a, b]) => i >= a && i <= b)
  const report = { pass: 'footPlant', changed: false, sides: {} }
  if (!strength) return report

  const working = buildWorkingBones(skeleton)
  const targetPos = new THREE.Vector3()
  const held = new THREE.Vector3()

  for (const side of ['L', 'R']) {
    const legNames = skeleton.chains.legs?.[side]
    const footName = contacts?.[side]?.boneName
    if (!legNames || legNames.length < 3 || !footName) continue
    const [hipName, kneeName] = legNames
    const planted = contacts[side].planted
    let holdStart = -1

    for (let i = 0; i < dense.count; i++) {
      if (inProtected(i)) { holdStart = -1; continue }
      const weight = stanceWeight(planted, i, easeFrames) * strength
      setFrame(working, skeleton, dense, i)
      const root = working.get(hipName), mid = working.get(kneeName), tip = working.get(footName)
      root.parent?.updateWorldMatrix(true, true)
      root.updateWorldMatrix(true, true)
      if (weight <= 0) { holdStart = -1; continue }

      tip.getWorldPosition(targetPos)
      if (holdStart < 0 || !planted[i - 1]) { held.copy(targetPos); holdStart = i }
      // Blend the held plant position with the foot's own (unplanted) path —
      // `weight` ramps 0->1 at stance entry/exit so there's no pop.
      targetPos.lerp(held, weight)

      solveTwoBone(root, mid, tip, targetPos, {})
      readFrame(working, skeleton, dense, i, [hipName, kneeName])
    }
    report.sides[side] = { boneName: footName }
    report.changed = true
  }
  return report
}

// ---- 8. Foot levelling -------------------------------------------------------

// While planted, swing the foot so its rest-pose "up" axis points toward
// world up (keeps the sole flat on the floor) — same idea as Pose Finder's
// levelFeet, generalised to any rig's own foot rest orientation instead of
// a fixed joint table.
export function passFootLevel(skeleton, dense, contacts, opts = {}) {
  const strength = THREE.MathUtils.clamp(opts.strength ?? 1, 0, 1)
  const easeFrames = opts.easeFrames ?? Math.round(dense.fps * 0.1)
  const report = { pass: 'footLevel', changed: false }
  if (!strength) return report

  const working = buildWorkingBones(skeleton)
  const restUp = new THREE.Vector3()
  const currentWorldUp = new THREE.Vector3()
  const worldQuat = new THREE.Quaternion()
  const parentQuat = new THREE.Quaternion()
  const swing = new THREE.Quaternion()
  const newWorld = new THREE.Quaternion()
  const newLocal = new THREE.Quaternion()

  for (const side of ['L', 'R']) {
    const footName = contacts?.[side]?.boneName
    const planted = contacts?.[side]?.planted
    if (!footName || !planted) continue
    const info = skeleton.byName.get(footName)
    // The rest-pose local axis closest to world up, expressed in the foot's
    // own rest frame — that's the axis we swing back toward vertical. (For a
    // rig whose rest pose already has the sole flat, this is just +Y.)
    restUp.set(0, 1, 0).applyQuaternion(new THREE.Quaternion(info.restQuat.x, info.restQuat.y, info.restQuat.z, info.restQuat.w).invert())

    for (let i = 0; i < dense.count; i++) {
      const weight = stanceWeight(planted, i, easeFrames) * strength
      if (weight <= 0) continue
      setFrame(working, skeleton, dense, i)
      const bone = working.get(footName)
      bone.updateWorldMatrix(true, false)
      // Where that rest-up axis is CURRENTLY pointing in world space — the
      // thing that needs to come back to vertical.
      bone.getWorldQuaternion(worldQuat)
      currentWorldUp.copy(restUp).applyQuaternion(worldQuat)
      swing.setFromUnitVectors(currentWorldUp, UP)
      // Apply that world-space correction on top of the bone's current
      // world orientation, then convert back to a local rotation.
      newWorld.copy(swing).multiply(worldQuat)
      parentQuat.copy(bone.parent ? bone.parent.getWorldQuaternion(new THREE.Quaternion()) : new THREE.Quaternion())
      newLocal.copy(parentQuat).invert().multiply(newWorld)
      bone.quaternion.slerp(newLocal, weight)
      const arr = dense.quat.get(footName)
      arr[i * 4] = bone.quaternion.x; arr[i * 4 + 1] = bone.quaternion.y; arr[i * 4 + 2] = bone.quaternion.z; arr[i * 4 + 3] = bone.quaternion.w
    }
    report.changed = true
  }
  return report
}
