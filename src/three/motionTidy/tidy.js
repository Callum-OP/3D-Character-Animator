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
import { detectPops, facingYawSeries, detectFloorY, bodyYawAtFrame } from './analysis.js'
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

// Zero-phase Gaussian blur of a scalar series (edges renormalised, so the
// first/last frames aren't pulled toward zero). sigma is in frames; <= 0
// returns a plain copy.
function gaussianSmooth(values, sigma) {
  const n = values.length
  const out = new Float64Array(n)
  if (!(sigma > 0)) { out.set(values); return out }
  const radius = Math.ceil(sigma * 3)
  const kernel = new Float64Array(radius * 2 + 1)
  for (let k = -radius; k <= radius; k++) kernel[k + radius] = Math.exp(-(k * k) / (2 * sigma * sigma))
  for (let i = 0; i < n; i++) {
    let sum = 0, wsum = 0
    for (let k = -radius; k <= radius; k++) {
      const j = i + k
      if (j < 0 || j >= n || !Number.isFinite(values[j])) continue
      const w = kernel[k + radius]
      sum += values[j] * w; wsum += w
    }
    out[i] = wsum > 0 ? sum / wsum : values[i]
  }
  return out
}

// opts.mode: 'off' | 'natural' (one global offset so the lowest point of the
// whole clip touches the floor) | 'strict' (every frame's lowest point sits
// exactly on the floor) | 'liftOnly' (only raise frames that dip below it).
// opts.parts: 'feet' (default — feet/toes decide where the floor is) |
// 'body' (whichever bone is lowest on that frame: a foot when standing, a
// knee when kneeling, the hips/spine when sitting or lying down — "ground
// every pose by whatever part is actually touching the floor").
// opts.smoothness (0..1, strict only): 0 snaps every frame exactly onto the
// floor, which can make the body hop up and down whenever the lowest part
// changes (heel to toe, foot to knee, a stride's foot swap). Higher values
// blur the per-frame correction over up to ~0.3s so it glides instead —
// the trade-off being a contact can hover or dip very slightly while the
// correction catches up.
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
  if (opts.parts !== 'body') {
    for (const side of ['L', 'R']) for (const n of skeleton.chains.legs?.[side] || []) {
      const slot = skeleton.byName.get(n)?.slot
      if (slot && (slot.startsWith('foot') || slot.startsWith('toe'))) footNames.push(n)
    }
  }
  const scanNames = footNames.length ? footNames : skeleton.order
  const need = new Float64Array(dense.count).fill(NaN)
  for (let i = 0; i < dense.count; i++) {
    const world = worldAtFrame(skeleton, dense, i)
    let lowest = Infinity
    for (const n of scanNames) { const w = world.get(n); if (w && w.pos.y < lowest) lowest = w.pos.y }
    if (Number.isFinite(lowest)) need[i] = targetY - lowest
  }

  let offsets = need
  const smoothness = THREE.MathUtils.clamp(opts.smoothness ?? 0, 0, 1)
  if (mode === 'strict' && smoothness > 0) offsets = gaussianSmooth(need, smoothness * 0.3 * dense.fps / 2)

  let framesLifted = 0
  for (let i = 0; i < dense.count; i++) {
    const d = offsets[i]
    if (!Number.isFinite(d)) continue
    if (mode === 'strict' || (mode === 'liftOnly' && d > 0)) {
      if (Math.abs(d) > 1e-6) { posArr[i * 3 + 1] += d; framesLifted++ }
    }
  }
  return { pass: 'grounding', mode, parts: opts.parts === 'body' ? 'body' : 'feet', smoothness: mode === 'strict' ? smoothness : 0, changed: framesLifted > 0, framesLifted }
}

// ---- 10. Root motion handling ----------------------------------------------

// Linearly interpolates across runs of frames with no valid value
// (`valid[i]` falsy), using the nearest valid value on each side of the
// run as endpoints. A run with a valid value on only one side (the start
// or end of the whole array) just holds that one value across the run; a
// run with no valid value anywhere is left untouched (stays at whatever
// `arr` already had — the caller's own default, e.g. 0).
function fillGaps(arr, valid) {
  const n = arr.length
  let i = 0
  while (i < n) {
    if (valid[i]) { i++; continue }
    let j = i
    while (j < n && !valid[j]) j++
    const leftVal = i > 0 ? arr[i - 1] : null
    const rightVal = j < n ? arr[j] : null
    if (leftVal == null && rightVal == null) { i = j; continue }
    for (let k = i; k < j; k++) {
      if (leftVal == null) arr[k] = rightVal
      else if (rightVal == null) arr[k] = leftVal
      else arr[k] = leftVal + (rightVal - leftVal) * ((k - i + 1) / (j - i + 1))
    }
    i = j
  }
}

// One foot's horizontal velocity across the clip, in world space
// (sign-negated: a planted foot moving backward relative to the body means
// the body is moving forward over it) — constant across each whole stance
// run rather than read frame by frame. Right at touchdown (and, to a
// lesser extent, right before liftoff) the frame-to-frame delta still
// spans the swing-to-stance transition — the foot is still catching up
// from its fast swing, not yet settled into the slower, steady backward
// glide that actually tracks the body's speed — so those 1-2 edge frames'
// readings can come out as a totally different, even reversed, direction
// from the rest of the same stance. Found by comparing a jog clip's
// per-component velocity against its own stride pattern, where every
// touchdown's first couple of frames read opposite-sign from the steady
// value just a frame or two later, and integrating that noise straight
// into position produced a visible "move, stall, move" stutter once per
// stride. Taking the PER-RUN MEDIAN rather than per-frame values discards
// those edge outliers automatically (they're always a minority within a
// run) without needing to guess how many frames to trim, which also means
// it degrades gracefully on a short run (a sprint's brief ground contact)
// instead of needing a fixed erosion depth that would eat such a run
// entirely.
function perFootVelocity(skeleton, dense, contact, dt) {
  const n = dense.count
  const rawX = new Float32Array(n), rawZ = new Float32Array(n)
  let prevPos = null
  for (let i = 0; i < n; i++) {
    const w = worldAtFrame(skeleton, dense, i).get(contact.boneName)
    if (prevPos) { rawX[i] = -(w.pos.x - prevPos.x) / dt; rawZ[i] = -(w.pos.z - prevPos.z) / dt }
    prevPos = w.pos.clone()
  }
  const vx = new Float32Array(n), vz = new Float32Array(n), has = new Uint8Array(n)
  for (const [start, end] of plantedRuns(contact.planted)) {
    const from = Math.max(start, 1) // frame 0 has no preceding frame to diff against
    if (from > end) continue
    const xs = [], zs = []
    for (let i = from; i <= end; i++) { xs.push(rawX[i]); zs.push(rawZ[i]) }
    const mx = median(xs), mz = median(zs)
    for (let i = start; i <= end; i++) { vx[i] = mx; vz[i] = mz; has[i] = 1 }
  }
  return { vx, vz, has }
}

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
    // Each foot's own (per-run-median) velocity, then averaged across
    // whichever feet are actually planted on a given frame (double-support
    // in a walk has both; most of a jog or sprint's stride has only one,
    // or briefly none at all).
    const perFoot = planted.map((c) => perFootVelocity(skeleton, dense, c, dt))
    const vx = new Float32Array(dense.count), vz = new Float32Array(dense.count)
    const hasVelocity = new Uint8Array(dense.count)
    for (let i = 0; i < dense.count; i++) {
      let sx = 0, sz = 0, n = 0
      for (const f of perFoot) { if (f.has[i]) { sx += f.vx[i]; sz += f.vz[i]; n++ } }
      if (n) { vx[i] = sx / n; vz[i] = sz / n; hasVelocity[i] = 1 }
    }
    // No foot is planted on plenty of frames in a fast gait (sprinting has
    // a genuine flight phase with both feet off the ground) — those frames
    // have no contact to read a velocity from at all. Leaving them at the
    // array's default zero would freeze the root in place for the whole
    // flight phase, then suddenly jump forward the instant a foot lands —
    // exactly the bursty "doesn't move, then jerks forward" look this is
    // meant to fix. Linearly interpolating between the last known speed
    // going into the gap and the next known speed coming out of it carries
    // the motion through smoothly instead; a gap with no speed on either
    // side (leading/trailing the whole clip) just holds the nearest one.
    // Slow down after a stride ends (on unless opts.slowDown === false).
    // Without it, the frames after the LAST planted step have no contact to
    // read a speed from, so fillGaps holds that step's full speed all the
    // way to the end of the clip — the body keeps gliding forward at walking
    // pace after the feet have stopped. Treating that trailing stretch as
    // "speed 0" and letting a release envelope bring the speed down over
    // `slowDownSec` instead gives a natural deceleration. The same envelope
    // also softens any sudden drop in speed between strides (e.g. the last
    // short braking step), while leaving speed-ups untouched.
    const slowDown = opts.slowDown !== false
    let lastPlanted = -1
    if (slowDown) {
      for (let i = dense.count - 1; i >= 0; i--) if (hasVelocity[i]) { lastPlanted = i; break }
      if (lastPlanted >= 0) for (let i = lastPlanted + 1; i < dense.count; i++) { vx[i] = 0; vz[i] = 0; hasVelocity[i] = 1 }
    }
    fillGaps(vx, hasVelocity)
    fillGaps(vz, hasVelocity)
    if (slowDown) easeSpeedDrops(vx, vz, dt, Math.max(0.01, opts.slowDownSec ?? 0.35))
    let x = posArr[0], z = posArr[2]
    for (let i = 1; i < dense.count; i++) {
      x += vx[i] * dt * speedMul
      z += vz[i] * dt * speedMul
      posArr[i * 3] = x
      posArr[i * 3 + 2] = z
    }
    return { pass: 'rootMotion', mode, changed: true, speedMultiplier: speedMul, slowDown }
  }
  return { pass: 'rootMotion', mode, changed: false }
}

// Release-only envelope on a 2D velocity series, in place: the speed may
// rise instantly (a stride starting keeps its punch) but can only fall at a
// smooth, momentum-like rate — it covers ~95% of any drop in `timeSec`.
// While it's coasting down, the direction is held from the last frame that
// was still moving, so a stop doesn't swing the body sideways.
function easeSpeedDrops(vx, vz, dt, timeSec) {
  const alpha = 1 - Math.exp(-dt / (timeSec / 3))
  let speed = Math.hypot(vx[0], vz[0])
  let dirX = 0, dirZ = 0
  if (speed > 1e-9) { dirX = vx[0] / speed; dirZ = vz[0] / speed }
  for (let i = 1; i < vx.length; i++) {
    const raw = Math.hypot(vx[i], vz[i])
    if (raw >= speed) {
      speed = raw
      if (raw > 1e-9) { dirX = vx[i] / raw; dirZ = vz[i] / raw }
      continue
    }
    speed += (raw - speed) * alpha
    // Still moving meaningfully in its own right: follow its heading.
    if (raw > speed * 0.25 && raw > 1e-9) { dirX = vx[i] / raw; dirZ = vz[i] / raw }
    vx[i] = dirX * speed; vz[i] = dirZ * speed
  }
}

// Torso-only yaw per frame — same convention as analysis.js's
// bodyYawAtFrame (yaw 0 = +Z, positive toward +X), but always reads the
// shoulder line specifically rather than trying legs first the way
// facingYawSeries does. "Facing" is a torso/head concept, not a legs one —
// the legs swing through a much wider angle than the torso does during
// locomotion as a normal part of the gait, which isn't what "which way is
// the character facing" is asking about.
function torsoYawAtFrame(skeleton, world) {
  const lName = skeleton.bySlot.get('shoulder.L')?.[0]
  const rName = skeleton.bySlot.get('shoulder.R')?.[0]
  const l = lName && world.get(lName)
  const r = rName && world.get(rName)
  if (!l || !r) return null
  const lx = l.pos.x - r.pos.x, lz = l.pos.z - r.pos.z
  if (Math.hypot(lx, lz) < 0.02) return null
  return Math.atan2(-lz, lx)
}

function torsoYawSeries(skeleton, dense) {
  const out = new Float32Array(dense.count)
  let prev = 0
  for (let i = 0; i < dense.count; i++) {
    const yaw = torsoYawAtFrame(skeleton, worldAtFrame(skeleton, dense, i))
    out[i] = yaw == null ? prev : yaw
    prev = out[i]
  }
  return out
}

// The skeleton's world pose in the rest / T-pose it was loaded in (no root track): what "forward" means for
// this rig. skeleton.js keeps the loaded rest when it was given one (loadRestQuat), else the bones' own.
export function restWorld(skeleton) {
  const quat = new Map(), pos = new Map()
  for (const name of skeleton.order) {
    const info = skeleton.byName.get(name)
    const q = info.loadRestQuat || info.restQuat
    const p = info.loadRestPos || info.restPos
    quat.set(name, Float32Array.of(q.x, q.y, q.z, q.w))
    pos.set(name, Float32Array.of(p.x, p.y, p.z))
  }
  return worldAtFrame(skeleton, { count: 1, quat, pos, root: null }, 0)
}

// Facing yaw at one frame: the shoulder line when the rig has shoulders (the torso is what "facing" means; legs
// swing much wider during a stride), else the hips/legs.
function facingYawOfWorld(skeleton, world) {
  const hasShoulders = skeleton.bySlot.get('shoulder.L')?.[0] && skeleton.bySlot.get('shoulder.R')?.[0]
  return (hasShoulders ? torsoYawAtFrame(skeleton, world) : null) ?? bodyYawAtFrame(skeleton, world)
}

// The rig's own forward in its rest / T-pose (yaw, same convention as everywhere here). 0 (= +Z) if unreadable.
export function restForwardYaw(skeleton) {
  return facingYawOfWorld(skeleton, restWorld(skeleton)) ?? 0
}

// The body's heading per frame with its quick sway (stride twist) averaged out: unwrapped, so a full turn
// reads as 2*PI rather than jumping back.
function slowHeadingSeries(dense, skeleton, windowSec) {
  const hasShoulders = skeleton.bySlot.get('shoulder.L')?.[0] && skeleton.bySlot.get('shoulder.R')?.[0]
  const series = hasShoulders ? torsoYawSeries(skeleton, dense) : facingYawSeries(skeleton, dense)
  const win = Math.max(1, Math.round(dense.fps * windowSec))
  return centeredLocalLinear(unwrapAngles(series), win)
}

// Like a centred moving average, but fits a straight line over each window and reads it at the frame: the same
// in the middle of a clip, but a steady turn near the start / end isn't pulled toward the middle's value (a
// plain average lags there, leaving the first and last frames still part-turned).
function centeredLocalLinear(series, win) {
  const n = series.length
  const h = Math.max(1, (win - 1) >> 1)
  const out = new Float32Array(n)
  for (let i = 0; i < n; i++) {
    const lo = Math.max(0, i - h), hi = Math.min(n - 1, i + h)
    const c = hi - lo + 1
    if (c < 3) { out[i] = series[i]; continue }
    let st = 0, sy = 0
    for (let k = lo; k <= hi; k++) { st += k; sy += series[k] }
    const mt = st / c, my = sy / c
    let num = 0, den = 0
    for (let k = lo; k <= hi; k++) { num += (k - mt) * (series[k] - my); den += (k - mt) * (k - mt) }
    out[i] = my + (den ? num / den : 0) * (i - mt)
  }
  return out
}

// Straightens the WHOLE movement, not just the path:
//  1. Turns are taken out. The body's slow heading (its stride sway averaged over ~1 s) is turned, frame by
//     frame, to one fixed direction, and the travel is unbent with it: each frame's step is turned by the same
//     amount, so a walk that curved becomes a straight walk of the same length and pacing.
//  2. That direction is the rig's own forward in its rest / T-pose (opts.direction 'rest', the default), or
//     the direction the clip starts out facing ('start').
//  3. What sideways wobble is left is removed by putting the path on one straight line through the start:
//     straight ahead (forwards or backwards), or straight sideways for a clip that mostly travels sideways
//     (a side-step).
// Quick sway within a stride (hip / torso twist) is kept, it's part of the gait. Runs on the root track if the
// clip has one, else the hips. Placed before foot planting in the pipeline: footPlant's IK re-aims each leg to
// wherever the hip ends up, so the legs follow the new straight line with no separate per-limb logic.
// opts.strength 0..1 blends from the original (0) to fully straight (1).
export function passStraightenPath(dense, skeleton, opts = {}) {
  const strength = THREE.MathUtils.clamp(opts.strength ?? 1, 0, 1)
  const report = { pass: 'straightenPath', changed: false }
  if (!strength) return report
  const quatArr = dense.root ? dense.root.quat : dense.quat.get(skeleton.hips)
  const posArr = dense.root ? dense.root.pos : dense.pos.get(skeleton.hips)
  if (!quatArr && !posArr) return report
  const n = dense.count

  const slow = slowHeadingSeries(dense, skeleton, opts.turnWindowSec ?? 1)
  const target = (opts.direction || 'rest') === 'start' ? slow[0] : restForwardYaw(skeleton)
  // Per-frame turn: from where the body is heading to the target, the nearest way round. One whole-turn offset
  // for the clip (not per frame), so a clip that really does spin round keeps the spin's continuity.
  const wrap = (a) => a - Math.round(a / (2 * Math.PI)) * 2 * Math.PI
  let meanHeading = 0
  for (let i = 0; i < n; i++) meanHeading += slow[i] / n // unwrapped, so a plain mean is fine
  const base = wrap(target - meanHeading) + meanHeading // target, expressed near the clip's own headings
  const turn = new Float32Array(n)
  for (let i = 0; i < n; i++) turn[i] = (base - slow[i]) * strength

  // 1. Turn the body.
  if (quatArr) {
    const q = new THREE.Quaternion(), d = new THREE.Quaternion()
    for (let i = 0; i < n; i++) {
      if (!turn[i]) continue
      d.setFromAxisAngle(UP, turn[i])
      q.set(quatArr[i * 4], quatArr[i * 4 + 1], quatArr[i * 4 + 2], quatArr[i * 4 + 3]).premultiply(d)
      quatArr[i * 4] = q.x; quatArr[i * 4 + 1] = q.y; quatArr[i * 4 + 2] = q.z; quatArr[i * 4 + 3] = q.w
    }
  }

  if (posArr) {
    // 2. Unbend the travel: each frame's step turned with the body, then added up again from the start.
    const x0 = posArr[0], z0 = posArr[2]
    const px = new Float64Array(n), pz = new Float64Array(n)
    px[0] = x0; pz[0] = z0
    for (let i = 1; i < n; i++) {
      const dx = posArr[i * 3] - posArr[(i - 1) * 3], dz = posArr[i * 3 + 2] - posArr[(i - 1) * 3 + 2]
      const a = (turn[i] + turn[i - 1]) / 2
      const c = Math.cos(a), sn = Math.sin(a)
      px[i] = px[i - 1] + dx * c + dz * sn
      pz[i] = pz[i - 1] - dx * sn + dz * c
    }
    // 3. One straight line: ahead, or sideways when that's mostly how it travels.
    const facing = base * strength + slow[0] * (1 - strength) // the direction the body now heads
    let ax = Math.sin(facing), az = Math.cos(facing)
    const netX = px[n - 1] - x0, netZ = pz[n - 1] - z0
    report.axis = 'forward'
    // Sideways only when clearly so (over ~63deg off ahead): a forward walk that drifted is still a forward walk.
    if (Math.hypot(netX, netZ) > 0.05 && Math.abs(netX * az - netZ * ax) > 2 * Math.abs(netX * ax + netZ * az)) {
      ;[ax, az] = [az, -ax]
      report.axis = 'sideways'
    }
    for (let i = 0; i < n; i++) {
      const along = (px[i] - x0) * ax + (pz[i] - z0) * az
      posArr[i * 3] = THREE.MathUtils.lerp(px[i], x0 + ax * along, strength)
      posArr[i * 3 + 2] = THREE.MathUtils.lerp(pz[i], z0 + az * along, strength)
    }
  }
  report.changed = true
  report.direction = (opts.direction || 'rest') === 'start' ? 'start' : 'rest'
  return report
}

// Steady head: turns the head (and neck, sharing the turn half-and-half when the head hangs straight off it)
// toward looking straight ahead, the way it does in the rest / T-pose, in the direction the body is generally
// heading (its heading averaged over ~1 s, so the head doesn't copy the stride's sway). Takes out nodding, head
// bob-turns and a head left looking off to one side. opts.strength 0..1: 0 leaves the head alone, 1 holds it
// fully steady and level.
export function passSteadyHead(dense, skeleton, opts = {}) {
  const strength = THREE.MathUtils.clamp(opts.strength ?? 0.6, 0, 1)
  const report = { pass: 'steadyHead', changed: false }
  if (!strength) return report
  const head = skeleton.head
  const headArr = head && dense.quat.get(head)
  if (!headArr) return { ...report, warning: 'No head bone found on this rig: Steady head was skipped.' }
  const headInfo = skeleton.byName.get(head)
  const neck = skeleton.neck && headInfo.parent === skeleton.neck && dense.quat.get(skeleton.neck) ? skeleton.neck : null
  const neckArr = neck ? dense.quat.get(neck) : null
  const neckParent = neck ? skeleton.byName.get(neck).parent : null

  const rest = restWorld(skeleton)
  const restYaw = facingYawOfWorld(skeleton, rest) ?? 0
  const restHead = rest.get(head).quat
  const slow = slowHeadingSeries(dense, skeleton, opts.followSec ?? 1)

  const id = new THREE.Quaternion()
  const yawQ = new THREE.Quaternion(), target = new THREE.Quaternion(), fix = new THREE.Quaternion()
  const half = new THREE.Quaternion(), tmp = new THREE.Quaternion(), inv = new THREE.Quaternion()
  for (let i = 0; i < dense.count; i++) {
    const world = worldAtFrame(skeleton, dense, i)
    const headWorld = world.get(head).quat
    yawQ.setFromAxisAngle(UP, slow[i] - restYaw)
    target.copy(yawQ).multiply(restHead)
    // fix: the world turn that takes the head from where it looks to straight ahead, scaled by strength.
    fix.copy(target).multiply(inv.copy(headWorld).invert())
    if (fix.w < 0) fix.set(-fix.x, -fix.y, -fix.z, -fix.w)
    fix.copy(id.clone().slerp(fix, strength))

    let newHeadParentWorld
    if (neck) {
      half.copy(id.clone().slerp(fix, 0.5))
      const neckWorld = half.clone().multiply(world.get(neck).quat)
      const parentWorld = neckParent ? world.get(neckParent).quat : id
      tmp.copy(parentWorld).invert().multiply(neckWorld) // neck local
      neckArr[i * 4] = tmp.x; neckArr[i * 4 + 1] = tmp.y; neckArr[i * 4 + 2] = tmp.z; neckArr[i * 4 + 3] = tmp.w
      newHeadParentWorld = neckWorld
    } else {
      newHeadParentWorld = headInfo.parent ? world.get(headInfo.parent).quat : id
    }
    const newHeadWorld = fix.clone().multiply(headWorld)
    tmp.copy(newHeadParentWorld).invert().multiply(newHeadWorld) // head local
    headArr[i * 4] = tmp.x; headArr[i * 4 + 1] = tmp.y; headArr[i * 4 + 2] = tmp.z; headArr[i * 4 + 3] = tmp.w
  }
  // Keep each track on one hemisphere so later slerp-based passes (smoothing, loop blends) don't flip.
  for (const arr of [neckArr, headArr]) {
    if (!arr) continue
    for (let i = 1; i < dense.count; i++) {
      const dot = arr[(i - 1) * 4] * arr[i * 4] + arr[(i - 1) * 4 + 1] * arr[i * 4 + 1] + arr[(i - 1) * 4 + 2] * arr[i * 4 + 2] + arr[(i - 1) * 4 + 3] * arr[i * 4 + 3]
      if (dot < 0) for (let k = 0; k < 4; k++) arr[i * 4 + k] *= -1
    }
  }
  report.changed = true
  return report
}

// Slows down one bone's own local rotation — the primitive both
// passSubtleMovement sliders use. The main lever is speed, not position:
// `pct` lowers the cutoff of the same zero-phase one-euro filter
// passSmoothing (above) uses elsewhere in this file, so the bone reacts
// more sluggishly to its own original motion. Softening the transitions
// this way naturally rounds off the sharpest peaks too (any low-pass does
// that as a side effect), which is a modest, mostly-unavoidable amount of
// "moves less wide" — on top of that we nudge the result a *little*
// further toward rest, by at most 15% of `pct`, and only ever toward rest,
// never away from it, so what little position change there is leans
// consistently closer to the body rather than further from it. Zero-phase
// means no lag, so a footfall or a hand hit doesn't land on a different
// frame than it used to.
function dampBoneSpeed(dense, skeleton, name, pct) {
  const arr = dense.quat.get(name)
  if (!arr) return
  const n = arr.length / 4
  if (n < 2) return
  const info = skeleton.byName.get(name)
  const rest = new THREE.Quaternion(info.restQuat.x, info.restQuat.y, info.restQuat.z, info.restQuat.w)
  const restInv = rest.clone().invert()

  const minCutoff = THREE.MathUtils.lerp(20, 3.0, pct)
  const smoothed = zeroPhaseQuat(arr, n, 1 / dense.fps, { minCutoff, beta: 0 })

  const nudge = pct * 0.15
  const q = new THREE.Quaternion()
  for (let i = 0; i < n; i++) {
    q.set(smoothed[i * 4], smoothed[i * 4 + 1], smoothed[i * 4 + 2], smoothed[i * 4 + 3])
    const delta = restInv.clone().multiply(q)
    const nudged = nudge > 0 ? new THREE.Quaternion().slerp(delta, 1 - nudge) : delta
    const out = rest.clone().multiply(nudged)
    arr[i * 4] = out.x; arr[i * 4 + 1] = out.y; arr[i * 4 + 2] = out.z; arr[i * 4 + 3] = out.w
  }
}

// opts.upperPct / opts.lowerPct (0..1 each): slows down the upper body's
// (spine/chest, neck, head, both arms) or lower body's (hips, both legs)
// own movement, independently — e.g. keep a sprint's legs driving the pace
// as-is while reining in exaggerated arm swing, or the reverse. A bone not
// in either selected half is untouched. Deliberately placed before foot
// planting in the pipeline (see pipeline.js), same reasoning as
// passStraightenPath: a slowed leg's new pose is what foot planting then
// holds still for a planted foot — running this AFTER foot planting would
// touch its precise holding rotation too and reintroduce sliding.
export function passSubtleMovement(dense, skeleton, opts = {}) {
  const upperPct = THREE.MathUtils.clamp(opts.upperPct ?? 0, 0, 1)
  const lowerPct = THREE.MathUtils.clamp(opts.lowerPct ?? 0, 0, 1)
  const report = { pass: 'subtleMovement', changed: false }
  if (!upperPct && !lowerPct) return report

  const upperNames = []
  if (upperPct) {
    upperNames.push(...skeleton.spineChain)
    if (skeleton.neck) upperNames.push(skeleton.neck)
    if (skeleton.head) upperNames.push(skeleton.head)
    for (const s of ['L', 'R']) upperNames.push(...(skeleton.chains.arms?.[s] || []))
  }
  const lowerNames = []
  if (lowerPct) {
    if (skeleton.hips) lowerNames.push(skeleton.hips)
    for (const s of ['L', 'R']) lowerNames.push(...(skeleton.chains.legs?.[s] || []))
  }
  if (!upperNames.length && !lowerNames.length) return { ...report, warning: 'No matching bones found for the selected body half(s).' }

  for (const name of upperNames) dampBoneSpeed(dense, skeleton, name, upperPct)
  for (const name of lowerNames) dampBoneSpeed(dense, skeleton, name, lowerPct)
  return { pass: 'subtleMovement', changed: true, upperPct, lowerPct }
}

function upperBodyNames(skeleton) {
  const out = [...skeleton.spineChain]
  if (skeleton.neck) out.push(skeleton.neck)
  if (skeleton.head) out.push(skeleton.head)
  for (const s of ['L', 'R']) out.push(...(skeleton.chains.arms?.[s] || []))
  return out
}
function lowerBodyNames(skeleton) {
  const out = []
  if (skeleton.hips) out.push(skeleton.hips)
  for (const s of ['L', 'R']) out.push(...(skeleton.chains.legs?.[s] || []))
  return out
}

// q raised to the power k (k may be > 1): same axis, k times the angle.
// The angle is capped just short of a half turn so a big boost can't wrap
// around and flip to the other side.
function powQuat(q, k, out = new THREE.Quaternion()) {
  let { x, y, z, w } = q
  if (w < 0) { x = -x; y = -y; z = -z; w = -w }
  const s = Math.hypot(x, y, z)
  if (s < 1e-9) return out.set(0, 0, 0, 1)
  const angle = Math.min(2 * Math.atan2(s, w) * k, Math.PI * 0.98)
  const h = Math.sin(angle / 2) / s
  return out.set(x * h, y * h, z * h, Math.cos(angle / 2))
}

// The opposite of dampBoneSpeed: makes one bone move further and faster.
// Two parts, both scaled by `pct` (0..1):
//  - Range: every frame's rotation is pushed further away from the bone's
//    own AVERAGE rotation across the clip (not its rest pose — a rig whose
//    rest is a T-pose would otherwise fling arms that hang at the sides even
//    further up). Up to 2x the swing at pct 1, so a leg's stride or an arm's
//    swing reaches further either side of where it normally sits.
//  - Snap (opts.snap, default on): the fast detail (what a low-pass filter
//    would remove) is boosted on top, so quick moves get quicker and land
//    harder — the speed-up half of "exaggerate". Zero-phase, so nothing
//    lands on a different frame.
function exaggerateBone(dense, skeleton, name, pct, snap) {
  const arr = dense.quat.get(name)
  if (!arr) return
  const n = arr.length / 4
  if (n < 2) return
  const samples = []
  for (let i = 0; i < n; i++) samples.push(new THREE.Quaternion(arr[i * 4], arr[i * 4 + 1], arr[i * 4 + 2], arr[i * 4 + 3]))
  const mean = averageQuats(samples)
  const meanInv = mean.clone().invert()
  const gain = 1 + pct

  const q = new THREE.Quaternion(), delta = new THREE.Quaternion()
  for (let i = 0; i < n; i++) {
    q.copy(samples[i])
    delta.copy(meanInv).multiply(q)
    powQuat(delta, gain, delta)
    q.copy(mean).multiply(delta)
    arr[i * 4] = q.x; arr[i * 4 + 1] = q.y; arr[i * 4 + 2] = q.z; arr[i * 4 + 3] = q.w
  }

  if (snap) {
    const smoothed = zeroPhaseQuat(arr, n, 1 / dense.fps, { minCutoff: 2.5, beta: 0 })
    const base = new THREE.Quaternion()
    const boost = 1 + pct * 0.6
    for (let i = 0; i < n; i++) {
      base.set(smoothed[i * 4], smoothed[i * 4 + 1], smoothed[i * 4 + 2], smoothed[i * 4 + 3])
      q.set(arr[i * 4], arr[i * 4 + 1], arr[i * 4 + 2], arr[i * 4 + 3])
      delta.copy(base).invert().multiply(q)
      powQuat(delta, boost, delta)
      q.copy(base).multiply(delta)
      arr[i * 4] = q.x; arr[i * 4 + 1] = q.y; arr[i * 4 + 2] = q.z; arr[i * 4 + 3] = q.w
    }
  }

  // Keep the result inside the joint's natural range when the rig has
  // limits registered (a boosted elbow or knee must never bend backwards).
  const bone = skeleton.byName.get(name)?.bone
  if (bone) {
    for (let i = 0; i < n; i++) {
      q.set(arr[i * 4], arr[i * 4 + 1], arr[i * 4 + 2], arr[i * 4 + 3])
      if (clampQuaternionForBone(bone, q)) { arr[i * 4] = q.x; arr[i * 4 + 1] = q.y; arr[i * 4 + 2] = q.z; arr[i * 4 + 3] = q.w }
    }
  }
}

// opts.upperPct / opts.lowerPct (0..1 each): the opposite of
// passSubtleMovement — makes the upper body (spine, neck, head, arms) and/or
// lower body (hips, legs) move further and faster, independently. E.g. give
// a walk a bigger, bouncier stride without touching the arms, or make arm
// gestures broader and punchier while the legs stay as they are.
// opts.snap (default true): also sharpen quick moves, not just widen them.
// Runs before foot-contact detection in the pipeline (see pipeline.js), so
// contacts, travel-from-feet and foot planting all see the bigger stride.
export function passExaggerateMovement(dense, skeleton, opts = {}) {
  const upperPct = THREE.MathUtils.clamp(opts.upperPct ?? 0, 0, 1)
  const lowerPct = THREE.MathUtils.clamp(opts.lowerPct ?? 0, 0, 1)
  const report = { pass: 'exaggerateMovement', changed: false }
  if (!upperPct && !lowerPct) return report
  const upper = upperPct ? upperBodyNames(skeleton) : []
  const lower = lowerPct ? lowerBodyNames(skeleton) : []
  if (!upper.length && !lower.length) return { ...report, warning: 'No matching bones found for the selected body half(s).' }
  const snap = opts.snap !== false
  for (const name of upper) exaggerateBone(dense, skeleton, name, upperPct, snap)
  for (const name of lower) exaggerateBone(dense, skeleton, name, lowerPct, snap)
  return { pass: 'exaggerateMovement', changed: true, upperPct, lowerPct }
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

// Same clamp as passJointLimits, scoped to just finger/thumb bones (already
// classified in skeleton.fingers) — lets a user fix curled-through-the-palm
// or over-splayed fingers without also constraining body joints, or do both
// independently. "Anatomically accurate" rather than "replace with the
// closest hand-pose-library pose": that alternative would need a similarity
// search against the pose library plus a decision for every frame in a
// clip, and would look like discrete snapping between poses rather than a
// clean fix — this reuses the same proven per-bone limit clamp instead.
export function passNaturalHands(dense, skeleton) {
  const fingerNames = [...skeleton.fingers.values()].flat()
  if (!fingerNames.length) return { pass: 'naturalHands', changed: false, warning: 'No finger bones found on this rig.' }
  const q = new THREE.Quaternion()
  let framesClamped = 0
  const bonesClamped = new Set()
  for (const name of fingerNames) {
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
  return { pass: 'naturalHands', changed: framesClamped > 0, framesClamped, bonesClamped: [...bonesClamped] }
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

// Contiguous [start, end] (inclusive) index ranges where planted[i] is truthy.
function plantedRuns(planted) {
  const runs = []
  let start = -1
  for (let i = 0; i < planted.length; i++) {
    if (planted[i] && start < 0) start = i
    else if (!planted[i] && start >= 0) { runs.push([start, i - 1]); start = -1 }
  }
  if (start >= 0) runs.push([start, planted.length - 1])
  return runs
}

// The average of a list of quaternions — component-sum-then-normalize,
// a good approximation as long as the samples are reasonably close
// together (true here: one stance run, not the whole clip). Each sample is
// flipped to the same hemisphere as the first before summing (q and -q are
// the same rotation, but cancel out under a naive sum).
function averageQuats(quats) {
  const first = quats[0]
  let sx = 0, sy = 0, sz = 0, sw = 0
  for (const q of quats) {
    let { x, y, z, w } = q
    if (x * first.x + y * first.y + z * first.z + w * first.w < 0) { x = -x; y = -y; z = -z; w = -w }
    sx += x; sy += y; sz += z; sw += w
  }
  return new THREE.Quaternion(sx, sy, sz, sw).normalize()
}

// While planted, pulls the foot's WORLD orientation toward the AVERAGE
// world orientation it held across that whole stance — damping out
// within-stance wobble without assuming what a "correct" stance angle
// should be. Works in world space (via FK through the current hip/knee,
// not just the foot's own local track) because passFootPlant's two-bone IK
// runs first and only constrains the foot's WORLD POSITION, leaving the
// hip/knee free to roll around the leg's own axis — which it does, a
// little differently frame to frame, as the solver's bend-plane shifts —
// so the foot's world orientation can drift even while its own local
// rotation is perfectly constant. Found by comparing the foot's world "up"
// direction against its (stable) local rotation on real walk mocap.
// Earlier versions tried to derive an explicit "flat sole" target from the
// rig's geometry (rest-pose axes, then an exact cross-product sole normal,
// then one perpendicular to the foot's own length axis) — all of them
// either baked in a fixed bias (a flat-footed target is simply wrong for a
// forefoot/midfoot strike, common in a jog or sprint, which plants at a
// real non-flat angle on purpose) or turned out to be sensitive to exactly
// which frame or bone was used as the reference. Averaging the run's own
// world orientation sidesteps all of that: whatever the foot was actually
// doing through this stance, on average, IS the target.
export function passFootLevel(skeleton, dense, contacts, opts = {}) {
  const strength = THREE.MathUtils.clamp(opts.strength ?? 1, 0, 1)
  const easeFrames = opts.easeFrames ?? Math.round(dense.fps * 0.1)
  const report = { pass: 'footLevel', changed: false }
  if (!strength) return report

  const working = buildWorkingBones(skeleton)
  const worldQuat = new THREE.Quaternion()
  const parentQuat = new THREE.Quaternion()
  const newWorld = new THREE.Quaternion()
  const newLocal = new THREE.Quaternion()

  for (const side of ['L', 'R']) {
    const footName = contacts?.[side]?.boneName
    const planted = contacts?.[side]?.planted
    if (!footName) continue
    const arr = dense.quat.get(footName)
    if (!arr) continue

    for (const [start, end] of plantedRuns(planted)) {
      const worldQuats = []
      for (let i = start; i <= end; i++) {
        setFrame(working, skeleton, dense, i)
        const bone = working.get(footName)
        bone.updateWorldMatrix(true, false)
        worldQuats.push(bone.getWorldQuaternion(new THREE.Quaternion()))
      }
      const avgWorld = averageQuats(worldQuats)

      for (let i = start; i <= end; i++) {
        const weight = stanceWeight(planted, i, easeFrames) * strength
        if (weight <= 0) continue
        setFrame(working, skeleton, dense, i)
        const bone = working.get(footName)
        bone.updateWorldMatrix(true, false)
        bone.getWorldQuaternion(worldQuat)
        const target = avgWorld.clone()
        if (worldQuat.dot(target) < 0) target.set(-target.x, -target.y, -target.z, -target.w)
        newWorld.copy(worldQuat).slerp(target, weight)
        parentQuat.copy(bone.parent ? bone.parent.getWorldQuaternion(new THREE.Quaternion()) : new THREE.Quaternion())
        newLocal.copy(parentQuat).invert().multiply(newWorld)
        bone.quaternion.copy(newLocal)
        arr[i * 4] = bone.quaternion.x; arr[i * 4 + 1] = bone.quaternion.y; arr[i * 4 + 2] = bone.quaternion.z; arr[i * 4 + 3] = bone.quaternion.w
      }
    }
    report.changed = true
  }
  return report
}

// ---- avoid clipping ---------------------------------------------------------

function nearestPointOnSegment(a, b, p, out) {
  const abx = b.x - a.x, aby = b.y - a.y, abz = b.z - a.z
  const len2 = abx * abx + aby * aby + abz * abz
  const t = len2 > 1e-12 ? THREE.MathUtils.clamp(((p.x - a.x) * abx + (p.y - a.y) * aby + (p.z - a.z) * abz) / len2, 0, 1) : 0
  out.set(a.x + abx * t, a.y + aby * t, a.z + abz * t)
  return out.distanceTo(p)
}

// Closest point (and distance) on a polyline (a sequence of connected
// segments) to `p`. Used to treat the spine chain as a rough torso
// "capsule" centreline for the hand/arm to stay outside of.
function nearestPointOnPolyline(points, p, out) {
  let bestDist = Infinity
  const candidate = new THREE.Vector3()
  for (let i = 0; i < points.length - 1; i++) {
    const d = nearestPointOnSegment(points[i], points[i + 1], p, candidate)
    if (d < bestDist) { bestDist = d; out.copy(candidate) }
  }
  return bestDist
}

// Nudges a hand outward, with the minimum two-bone IK correction, whenever
// it comes within `radiusFactor` x shoulder-width of the spine/head
// centreline — the common "hand/forearm sinks into the belly or chest"
// clipping case. The radius is relative to the character's own shoulder
// width rather than an absolute number specifically so it works regardless
// of whether the rig is modelled in metres, centimetres, or anything else.
// Only ever moves the arm that's clipping; never touches the torso itself.
export function passAvoidClipping(skeleton, dense, opts = {}) {
  const strength = THREE.MathUtils.clamp(opts.strength ?? 1, 0, 1)
  const report = { pass: 'avoidClipping', changed: false }
  if (!strength) return report
  if (!skeleton.hips || !skeleton.spineChain.length) return { ...report, warning: 'No spine chain found — cannot check for clipping.' }

  const armsBySide = {}
  for (const side of ['L', 'R']) {
    const chain = skeleton.chains.arms?.[side]
    if (chain && chain.length >= 3) armsBySide[side] = chain
  }
  if (!Object.keys(armsBySide).length) return { ...report, warning: 'No arms found — cannot check for clipping.' }

  const centrelineNames = [skeleton.hips, ...skeleton.spineChain, ...(skeleton.neck ? [skeleton.neck] : []), ...(skeleton.head ? [skeleton.head] : [])]
  const radiusFactor = opts.radiusFactor ?? 0.4
  const working = buildWorkingBones(skeleton)

  const shoulderL = new THREE.Vector3(), shoulderR = new THREE.Vector3()
  const handPos = new THREE.Vector3(), nearest = new THREE.Vector3(), dir = new THREE.Vector3(), target = new THREE.Vector3()
  let framesChanged = 0
  const sidesTouched = new Set()

  for (let i = 0; i < dense.count; i++) {
    setFrame(working, skeleton, dense, i)
    working.get(skeleton.hips).updateWorldMatrix(true, true)

    let shoulderWidth = null
    if (armsBySide.L && armsBySide.R) {
      working.get(armsBySide.L[0]).getWorldPosition(shoulderL)
      working.get(armsBySide.R[0]).getWorldPosition(shoulderR)
      shoulderWidth = shoulderL.distanceTo(shoulderR)
    }
    if (!shoulderWidth) continue
    const radius = radiusFactor * shoulderWidth
    const centreline = centrelineNames.map((n) => working.get(n).getWorldPosition(new THREE.Vector3()))

    for (const side of Object.keys(armsBySide)) {
      const chain = armsBySide[side]
      const handName = chain[chain.length - 1]
      const handBone = working.get(handName)
      handBone.getWorldPosition(handPos)
      const dist = nearestPointOnPolyline(centreline, handPos, nearest)
      if (dist >= radius) continue

      dir.copy(handPos).sub(nearest)
      if (dir.lengthSq() < 1e-10) dir.set(side === 'L' ? 1 : -1, 0, 0)
      dir.normalize()
      target.copy(nearest).addScaledVector(dir, radius)
      target.lerp(handPos, 1 - strength) // strength < 1 only partially pushes it out

      const root = working.get(chain[chain.length - 3])
      const mid = working.get(chain[chain.length - 2])
      solveTwoBone(root, mid, handBone, target, {})
      readFrame(working, skeleton, dense, i, [chain[chain.length - 3], chain[chain.length - 2]])
      framesChanged++
      sidesTouched.add(side)
    }
  }
  return { pass: 'avoidClipping', changed: framesChanged > 0, framesChanged, sides: [...sidesTouched] }
}
