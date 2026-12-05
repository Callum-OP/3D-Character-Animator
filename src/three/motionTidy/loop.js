// ---------------------------------------------------------------------------
// Motion Tidy: loop construction — finding where a clip loops best, closing
// the seam, and making the root periodic. Pure dense-array math; nothing
// here touches the original clip (pipeline.js reads a fresh dense copy).
// ---------------------------------------------------------------------------
import * as THREE from 'three'
import { poseDistance, findStridePeriod } from './analysis.js'
import { worldAtFrame } from './clipData.js'

// ---- loop-point finder ------------------------------------------------------

function footPhaseDiff(contacts, i, j) {
  if (!contacts) return 0
  let diff = 0, n = 0
  for (const side of ['L', 'R']) {
    const c = contacts[side]
    if (!c) continue
    diff += c.planted[i] === c.planted[j] ? 0 : 1
    n++
  }
  return n ? diff / n : 0
}

function rootPosArrOf(dense, skeleton) {
  return dense.root ? dense.root.pos : dense.pos.get(skeleton.hips)
}

function velocityAt(posArr, i, fps) {
  if (!posArr || i <= 0) return { x: 0, z: 0 }
  return { x: (posArr[i * 3] - posArr[(i - 1) * 3]) * fps, z: (posArr[i * 3 + 2] - posArr[(i - 1) * 3 + 2]) * fps }
}

function velocityDiff(skeleton, dense, i, j) {
  const posArr = rootPosArrOf(dense, skeleton)
  if (!posArr) return 0
  const a = velocityAt(posArr, i, dense.fps), b = velocityAt(posArr, j, dense.fps)
  return Math.hypot(a.x - b.x, a.z - b.z)
}

// Scores every candidate (start, end) loop within [minLoopSec, maxLoopSec],
// combining pose similarity, root-height match, foot-phase match and
// velocity match (brief's four criteria). Candidates are swept at native
// frame resolution for `end`, and every `startStride` frames for `start`, to
// keep an O(count^2) search tractable on long clips — pipeline.js is
// responsible for chunking/yielding around calls on very long clips.
// Returns the top `topN` candidates, best (lowest score) first.
export function findLoopPoints(skeleton, dense, contacts, opts = {}) {
  const fps = dense.fps
  const minLen = Math.max(1, Math.round((opts.minLoopSec ?? 0.3) * fps))
  const maxLen = Math.min(dense.count - 1, Math.round((opts.maxLoopSec ?? dense.duration) * fps))
  const startStride = Math.max(1, opts.startStride ?? Math.ceil(dense.count / 60))
  const heightWeight = opts.heightWeight ?? 2
  const footWeight = opts.footWeight ?? 1
  const velWeight = opts.velWeight ?? 0.5
  const posArr = rootPosArrOf(dense, skeleton)

  const candidates = []
  for (let start = 0; start + minLen < dense.count; start += startStride) {
    for (let len = minLen; len <= maxLen && start + len < dense.count; len++) {
      const end = start + len
      const pose = poseDistance(skeleton, dense, start, end)
      const heightDiff = posArr ? Math.abs(posArr[start * 3 + 1] - posArr[end * 3 + 1]) : 0
      const footPhase = footPhaseDiff(contacts, start, end)
      const vel = velocityDiff(skeleton, dense, start, end)
      const score = pose + heightDiff * heightWeight + footPhase * footWeight + vel * velWeight
      candidates.push({ start, end, lengthFrames: len, score, pose, heightDiff, footPhase, vel })
    }
  }
  candidates.sort((a, b) => a.score - b.score)
  return candidates.slice(0, opts.topN ?? 5)
}

// ---- small shared helpers ----------------------------------------------------

function smoothstep(t) {
  t = THREE.MathUtils.clamp(t, 0, 1)
  return t * t * (3 - 2 * t)
}

function sliceDense(skeleton, dense, start, end) {
  const L = end - start
  const quat = new Map(), pos = new Map()
  for (const name of skeleton.order) {
    const srcQ = dense.quat.get(name)
    if (srcQ) {
      const q = new Float32Array(L * 4)
      q.set(srcQ.subarray(start * 4, start * 4 + L * 4))
      quat.set(name, q)
    }
    const srcP = dense.pos.get(name)
    if (srcP) {
      const p = new Float32Array(L * 3)
      p.set(srcP.subarray(start * 3, start * 3 + L * 3))
      pos.set(name, p)
    } else pos.set(name, null)
  }
  let root = null
  if (dense.root) {
    root = {
      pos: Float32Array.from(dense.root.pos.subarray(start * 3, start * 3 + L * 3)),
      quat: Float32Array.from(dense.root.quat.subarray(start * 4, start * 4 + L * 4)),
    }
  }
  const times = Float32Array.from({ length: L }, (_, i) => i / dense.fps)
  return { fps: dense.fps, count: L, duration: (L - 1) / dense.fps, times, quat, pos, root }
}

// ---- seam closing ------------------------------------------------------------

// Blends the tail into the head with a smoothstep weight, then rotates
// playback to start right after the blended section — the blended frames
// land AT the wrap point instead of mid-clip. `blendFrames` is N.
export function closeSeamCrossfade(skeleton, dense, start, end, blendFrames) {
  const loop = sliceDense(skeleton, dense, start, end)
  const L = loop.count
  const N = Math.max(1, Math.min(blendFrames, Math.floor(L / 2)))
  const qa = new THREE.Quaternion(), qb = new THREE.Quaternion()

  const blendQuatTrack = (arr) => {
    for (let k = 0; k < N; k++) {
      const w = smoothstep(k / N)
      const tailI = L - N + k
      qa.set(arr[tailI * 4], arr[tailI * 4 + 1], arr[tailI * 4 + 2], arr[tailI * 4 + 3])
      qb.set(arr[k * 4], arr[k * 4 + 1], arr[k * 4 + 2], arr[k * 4 + 3])
      if (qa.dot(qb) < 0) qb.set(-qb.x, -qb.y, -qb.z, -qb.w)
      qa.slerp(qb, w)
      arr[tailI * 4] = qa.x; arr[tailI * 4 + 1] = qa.y; arr[tailI * 4 + 2] = qa.z; arr[tailI * 4 + 3] = qa.w
    }
  }
  const blendPosTrack = (arr) => {
    for (let k = 0; k < N; k++) {
      const w = smoothstep(k / N)
      const tailI = L - N + k
      for (let d = 0; d < 3; d++) arr[tailI * 3 + d] = arr[tailI * 3 + d] * (1 - w) + arr[k * 3 + d] * w
    }
  }
  const rotateQuatTrack = (arr) => {
    const out = new Float32Array(L * 4)
    for (let k = 0; k < L; k++) { const s = (k + N) % L; out.set(arr.subarray(s * 4, s * 4 + 4), k * 4) }
    return out
  }
  const rotatePosTrack = (arr) => {
    const out = new Float32Array(L * 3)
    for (let k = 0; k < L; k++) { const s = (k + N) % L; out.set(arr.subarray(s * 3, s * 3 + 3), k * 3) }
    return out
  }

  for (const [name, arr] of loop.quat) { blendQuatTrack(arr); loop.quat.set(name, rotateQuatTrack(arr)) }
  for (const [name, arr] of loop.pos) { if (!arr) continue; blendPosTrack(arr); loop.pos.set(name, rotatePosTrack(arr)) }
  if (loop.root) {
    blendQuatTrack(loop.root.quat); loop.root.quat = rotateQuatTrack(loop.root.quat)
    blendPosTrack(loop.root.pos); loop.root.pos = rotatePosTrack(loop.root.pos)
  }
  return loop
}

// Simple fallback: forward then reverse. Always seamless by construction
// (the reversal meets itself exactly at both ends) but doubles the length
// and reverses travel on the way back — label it clearly as a fallback in UI.
export function closeSeamPingPong(skeleton, dense, start, end) {
  const forward = sliceDense(skeleton, dense, start, end)
  const L = forward.count
  const total = L * 2 - 2
  const quat = new Map(), pos = new Map()
  const mapIndex = (k) => (k < L ? k : L - 1 - (k - (L - 1)))
  for (const name of skeleton.order) {
    const srcQ = forward.quat.get(name)
    if (srcQ) {
      const out = new Float32Array(total * 4)
      for (let k = 0; k < total; k++) { const s = mapIndex(k); out.set(srcQ.subarray(s * 4, s * 4 + 4), k * 4) }
      quat.set(name, out)
    }
    const srcP = forward.pos.get(name)
    if (srcP) {
      const out = new Float32Array(total * 3)
      for (let k = 0; k < total; k++) { const s = mapIndex(k); out.set(srcP.subarray(s * 3, s * 3 + 3), k * 3) }
      pos.set(name, out)
    } else pos.set(name, null)
  }
  let root = null
  if (forward.root) {
    const q = new Float32Array(total * 4), p = new Float32Array(total * 3)
    for (let k = 0; k < total; k++) {
      const s = mapIndex(k)
      q.set(forward.root.quat.subarray(s * 4, s * 4 + 4), k * 4)
      p.set(forward.root.pos.subarray(s * 3, s * 3 + 3), k * 3)
    }
    root = { pos: p, quat: q }
  }
  const times = Float32Array.from({ length: total }, (_, i) => i / dense.fps)
  return { fps: dense.fps, count: total, duration: (total - 1) / dense.fps, times, quat, pos, root }
}

// ---- root-in-a-loop ----------------------------------------------------------

// opts.mode: 'inPlace' (zero net XZ drift and net yaw drift over the loop) |
// 'perCycleOffset' (keep net XZ travel as a per-cycle offset for engines
// that tile root motion, but still zero net yaw/height drift) |
// 'resetAtSeam' (snap position/yaw back to frame 0's at the very last frame,
// a harder cut than the linear-ramp removal the other two modes use).
// Always makes hips height and facing periodic (equal at both ends).
export function normalizeLoopRoot(loop, skeleton, opts = {}) {
  const mode = opts.mode || 'inPlace'
  const posArr = loop.root ? loop.root.pos : loop.pos.get(skeleton.hips)
  const quatArr = loop.root ? loop.root.quat : loop.quat.get(skeleton.hips)
  if (!posArr || !quatArr) return { pass: 'loopRoot', mode, changed: false }
  const L = loop.count

  const yawOf = (i) => {
    const q = new THREE.Quaternion(quatArr[i * 4], quatArr[i * 4 + 1], quatArr[i * 4 + 2], quatArr[i * 4 + 3])
    const v = new THREE.Vector3(0, 0, 1).applyQuaternion(q)
    return Math.atan2(v.x, v.z)
  }
  let yawDrift = yawOf(L - 1) - yawOf(0)
  yawDrift -= Math.round(yawDrift / (2 * Math.PI)) * 2 * Math.PI
  const heightDrift = posArr[(L - 1) * 3 + 1] - posArr[1]
  const dx = posArr[(L - 1) * 3] - posArr[0]
  const dz = posArr[(L - 1) * 3 + 2] - posArr[2]
  const perCycleDistance = Math.hypot(dx, dz)

  const removeXZ = mode !== 'perCycleOffset'
  const q = new THREE.Quaternion(), d = new THREE.Quaternion()
  for (let i = 0; i < L; i++) {
    const t = L > 1 ? i / (L - 1) : 0
    // Remove the yaw drift with a linearly-ramping counter-rotation, and
    // always remove height drift (bob should repeat, not climb/sink).
    const dy = -yawDrift * t
    if (dy) {
      d.setFromAxisAngle(new THREE.Vector3(0, 1, 0), dy)
      q.set(quatArr[i * 4], quatArr[i * 4 + 1], quatArr[i * 4 + 2], quatArr[i * 4 + 3])
      q.premultiply(d)
      quatArr[i * 4] = q.x; quatArr[i * 4 + 1] = q.y; quatArr[i * 4 + 2] = q.z; quatArr[i * 4 + 3] = q.w
    }
    posArr[i * 3 + 1] -= heightDrift * t
    if (removeXZ) {
      posArr[i * 3] -= dx * t
      posArr[i * 3 + 2] -= dz * t
    }
  }
  if (mode === 'resetAtSeam') {
    posArr[(L - 1) * 3] = posArr[0]
    posArr[(L - 1) * 3 + 1] = posArr[1]
    posArr[(L - 1) * 3 + 2] = posArr[2]
    quatArr.set(quatArr.subarray(0, 4), (L - 1) * 4)
  }
  return { pass: 'loopRoot', mode, changed: true, perCycleDistance: removeXZ ? 0 : perCycleDistance }
}

// For a traveling loop (root mode 'perCycleOffset'): the seam-closing pass
// blends the tail's root position toward the head's, which is right for an
// in-place loop (their positions SHOULD end up matching) but wrong for one
// that's meant to keep moving — it would compress the real travel back
// toward zero. Call this on the ORIGINAL dense data before closeSeam*, then
// reapplyLoopTravel after closeSeam*/normalizeLoopRoot, so the blend only
// ever sees a flat, already-periodic position (matching what every other
// mode wants), and the true per-cycle displacement is added back once,
// across the new loop's own length, afterwards.
export function removeLoopTravelForBlending(dense, skeleton, start, end) {
  const posArr = dense.root ? dense.root.pos : dense.pos.get(skeleton.hips)
  if (!posArr) return null
  const dx = posArr[end * 3] - posArr[start * 3]
  const dz = posArr[end * 3 + 2] - posArr[start * 3 + 2]
  const span = end - start
  if (span <= 0) return null
  for (let i = start; i <= end && i < dense.count; i++) {
    const t = (i - start) / span
    posArr[i * 3] -= dx * t
    posArr[i * 3 + 2] -= dz * t
  }
  return { dx, dz }
}

export function reapplyLoopTravel(loop, skeleton, trend) {
  if (!trend) return
  const posArr = loop.root ? loop.root.pos : loop.pos.get(skeleton.hips)
  if (!posArr) return
  const L = loop.count
  for (let i = 0; i < L; i++) {
    const t = L > 1 ? i / (L - 1) : 0
    posArr[i * 3] += trend.dx * t
    posArr[i * 3 + 2] += trend.dz * t
  }
}

// ---- repeat + seam report -----------------------------------------------------

export function repeatLoop(skeleton, loop, times) {
  const n = Math.max(1, Math.round(times))
  if (n === 1) return loop
  const L = loop.count
  const total = (L - 1) * n + 1 // shared boundary frame between repeats
  const quat = new Map(), pos = new Map()
  for (const name of skeleton.order) {
    const srcQ = loop.quat.get(name)
    if (srcQ) {
      const out = new Float32Array(total * 4)
      for (let r = 0; r < n; r++) out.set(srcQ.subarray(0, (L - 1) * 4), r * (L - 1) * 4)
      out.set(srcQ.subarray((L - 1) * 4, L * 4), (total - 1) * 4)
      quat.set(name, out)
    }
    const srcP = loop.pos.get(name)
    if (srcP) {
      const out = new Float32Array(total * 3)
      for (let r = 0; r < n; r++) out.set(srcP.subarray(0, (L - 1) * 3), r * (L - 1) * 3)
      out.set(srcP.subarray((L - 1) * 3, L * 3), (total - 1) * 3)
      pos.set(name, out)
    } else pos.set(name, null)
  }
  let root = null
  if (loop.root) {
    const q = new Float32Array(total * 4), p = new Float32Array(total * 3)
    for (let r = 0; r < n; r++) {
      q.set(loop.root.quat.subarray(0, (L - 1) * 4), r * (L - 1) * 4)
      p.set(loop.root.pos.subarray(0, (L - 1) * 3), r * (L - 1) * 3)
    }
    q.set(loop.root.quat.subarray((L - 1) * 4, L * 4), (total - 1) * 4)
    p.set(loop.root.pos.subarray((L - 1) * 3, L * 3), (total - 1) * 3)
    root = { pos: p, quat: q }
  }
  const times_ = Float32Array.from({ length: total }, (_, i) => i / loop.fps)
  return { fps: loop.fps, count: total, duration: (total - 1) / loop.fps, times: times_, quat, pos, root }
}

// Traffic-light seam quality: the wrap step (last frame -> first frame)
// compared with the clip's own average neighbouring step. good <= 1.3x,
// ok <= 2x, else poor. Computed by conceptually tiling the loop twice —
// callers pass a loop already repeated at least once (repeatLoop(loop, 2))
// so index L-1 -> L is a real wrap in the array, not an assumption.
export function seamReport(skeleton, tiledLoop, singleLoopLength) {
  const L = singleLoopLength
  let wrapStep = 0, neighbourSum = 0, neighbourCount = 0, n = 0
  const qa = new THREE.Quaternion(), qb = new THREE.Quaternion()
  for (const name of skeleton.order) {
    const arr = tiledLoop.quat.get(name)
    if (!arr) continue
    qa.set(arr[(L - 1) * 4], arr[(L - 1) * 4 + 1], arr[(L - 1) * 4 + 2], arr[(L - 1) * 4 + 3])
    qb.set(arr[L * 4], arr[L * 4 + 1], arr[L * 4 + 2], arr[L * 4 + 3])
    wrapStep += 2 * Math.acos(THREE.MathUtils.clamp(Math.abs(qa.dot(qb)), -1, 1))
    n++
    for (let i = 1; i < L - 1; i++) {
      qa.set(arr[(i - 1) * 4], arr[(i - 1) * 4 + 1], arr[(i - 1) * 4 + 2], arr[(i - 1) * 4 + 3])
      qb.set(arr[i * 4], arr[i * 4 + 1], arr[i * 4 + 2], arr[i * 4 + 3])
      neighbourSum += 2 * Math.acos(THREE.MathUtils.clamp(Math.abs(qa.dot(qb)), -1, 1))
      neighbourCount++
    }
  }
  wrapStep /= Math.max(1, n)
  const avgNeighbourStep = neighbourSum / Math.max(1, neighbourCount)
  const ratio = avgNeighbourStep > 1e-9 ? wrapStep / avgNeighbourStep : (wrapStep < 1e-6 ? 1 : Infinity)
  const quality = ratio <= 1.3 ? 'good' : ratio <= 2 ? 'ok' : 'poor'
  const hint = quality === 'good' ? null : 'Try a longer crossfade blend, or pick a different loop end frame.'
  return { wrapStep, avgNeighbourStep, ratio, quality, hint }
}

// ---- phase-averaged cycle -----------------------------------------------------

// Natural period (in frames) of the motion within [start, end), via
// autocorrelation of a phase signal — a foot's world height when the rig has
// one (the classic gait signal: alternating stance/swing), falling back to
// "pose distance from the range's own first frame" for a rig with no feet.
export function detectNaturalPeriodFrames(skeleton, dense, start, end, opts = {}) {
  const span = end - start
  const signal = new Float32Array(span)
  const footName = skeleton.bySlot.get('foot.L')?.[0] || skeleton.bySlot.get('foot.R')?.[0]
  if (footName) {
    for (let i = 0; i < span; i++) signal[i] = worldAtFrame(skeleton, dense, start + i).get(footName).pos.y
  } else {
    for (let i = 0; i < span; i++) signal[i] = poseDistance(skeleton, dense, start, start + i)
  }
  const { period } = findStridePeriod(signal, dense.fps, opts)
  return Math.max(2, Math.round(period * dense.fps))
}

function averageQuatCycles(src, start, L, cycleCount) {
  const out = new Float32Array(L * 4)
  const avg = new THREE.Quaternion(), sample = new THREE.Quaternion()
  for (let i = 0; i < L; i++) {
    for (let c = 0; c < cycleCount; c++) {
      const frame = start + c * L + i
      sample.set(src[frame * 4], src[frame * 4 + 1], src[frame * 4 + 2], src[frame * 4 + 3])
      if (c === 0) avg.copy(sample)
      else {
        if (avg.dot(sample) < 0) sample.set(-sample.x, -sample.y, -sample.z, -sample.w)
        avg.slerp(sample, 1 / (c + 1)) // incremental circular mean — each new sample pulled in at its fair 1/(c+1) share
      }
    }
    out[i * 4] = avg.x; out[i * 4 + 1] = avg.y; out[i * 4 + 2] = avg.z; out[i * 4 + 3] = avg.w
  }
  return out
}

function averageVecCycles(src, dim, start, L, cycleCount) {
  const out = new Float32Array(L * dim)
  for (let i = 0; i < L; i++) {
    for (let d = 0; d < dim; d++) {
      let sum = 0
      for (let c = 0; c < cycleCount; c++) sum += src[(start + c * L + i) * dim + d]
      out[i * dim + d] = sum / cycleCount
    }
  }
  return out
}

// Root position needs detrending before averaging: each cycle has its own
// (possibly different) net displacement from travel, so averaging the raw
// positions would blur cycles that started at different points along a
// traveling path. Detrend each cycle against ITS OWN start/end first,
// average the now-comparable shapes, and separately average the per-cycle
// displacements themselves (a more robust velocity estimate than reading it
// off a single cycle) — returned as `trend` for the caller to reapply once
// across the final loop length, the same way a single-range crossfade does.
function averageRootCyclesDetrended(src, start, L, cycleCount) {
  const out = new Float32Array(L * 3)
  let dxSum = 0, dzSum = 0
  const cycleDx = [], cycleDz = []
  for (let c = 0; c < cycleCount; c++) {
    const f0 = start + c * L, f1 = f0 + L
    const dx = src[f1 * 3] - src[f0 * 3]
    const dz = src[f1 * 3 + 2] - src[f0 * 3 + 2]
    cycleDx.push(dx); cycleDz.push(dz)
    dxSum += dx; dzSum += dz
  }
  const avgDx = dxSum / cycleCount, avgDz = dzSum / cycleCount
  for (let i = 0; i < L; i++) {
    const t = i / L
    let sx = 0, sy = 0, sz = 0
    for (let c = 0; c < cycleCount; c++) {
      const f0 = start + c * L
      sx += (src[(f0 + i) * 3] - src[f0 * 3]) - cycleDx[c] * t
      sy += src[(f0 + i) * 3 + 1]
      sz += (src[(f0 + i) * 3 + 2] - src[f0 * 3 + 2]) - cycleDz[c] * t
    }
    out[i * 3] = sx / cycleCount
    out[i * 3 + 1] = sy / cycleCount
    out[i * 3 + 2] = sz / cycleCount
  }
  return { avg: out, trend: { dx: avgDx, dz: avgDz } }
}

// Builds one clean cycle by averaging every real repeat of it found within
// [start, end) — directly "using the other existing poses in the clip to
// fill the gap" instead of only blending the two endpoints together. Needs
// at least 2 full cycles to average; returns null otherwise (caller should
// fall back to a plain crossfade). The averaged cycle still gets its own
// small crossfade afterwards (pipeline.js) since averaging alone doesn't
// guarantee frame L-1 meets frame 0 exactly.
export function phaseAverageCycle(skeleton, dense, start, end, periodFrames) {
  const L = Math.max(2, Math.round(periodFrames))
  const cycleCount = Math.floor((end - start) / L)
  if (cycleCount < 2) return null

  const quat = new Map(), pos = new Map()
  for (const name of skeleton.order) {
    const srcQ = dense.quat.get(name)
    if (srcQ) quat.set(name, averageQuatCycles(srcQ, start, L, cycleCount))
    const srcP = dense.pos.get(name)
    pos.set(name, srcP ? averageVecCycles(srcP, 3, start, L, cycleCount) : null)
  }
  let root = null, travelTrend = null
  if (dense.root) {
    const avgQuat = averageQuatCycles(dense.root.quat, start, L, cycleCount)
    const { avg: avgPos, trend } = averageRootCyclesDetrended(dense.root.pos, start, L, cycleCount)
    root = { pos: avgPos, quat: avgQuat }
    travelTrend = trend
  }
  const times = Float32Array.from({ length: L }, (_, i) => i / dense.fps)
  const loop = { fps: dense.fps, count: L, duration: (L - 1) / dense.fps, times, quat, pos, root }
  return { loop, travelTrend, cycleCount }
}
