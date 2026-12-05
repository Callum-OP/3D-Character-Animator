// ---------------------------------------------------------------------------
// Motion Tidy: read-only analysis over a dense clip — floor level, facing,
// foot contact (stance/swing), jitter/pop detection, stride period. Nothing
// here mutates `dense`; tidy.js/loop.js consume these reports.
// ---------------------------------------------------------------------------
import * as THREE from 'three'
import { worldAtFrame } from './clipData.js'

function footAndToeNames(skeleton) {
  const out = []
  for (const side of ['L', 'R']) {
    for (const n of skeleton.chains.legs?.[side] || []) {
      const slot = skeleton.byName.get(n)?.slot
      if (slot && (slot.startsWith('foot') || slot.startsWith('toe'))) out.push(n)
    }
  }
  return out
}

// Lowest world Y any foot/toe bone reaches across the whole clip (falls back
// to every bone when the rig has no feet — same "make do" spirit as
// groundCharacter's lowest-vertex measurement, just over bones instead of
// mesh vertices since this module has no mesh to sample).
export function detectFloorY(skeleton, dense) {
  const names = footAndToeNames(skeleton)
  const scan = names.length ? names : skeleton.order
  let floor = Infinity
  for (let i = 0; i < dense.count; i++) {
    const world = worldAtFrame(skeleton, dense, i)
    for (const n of scan) {
      const w = world.get(n)
      if (w && w.pos.y < floor) floor = w.pos.y
    }
  }
  return Number.isFinite(floor) ? floor : 0
}

const FACING_BASES = ['upperLeg', 'upperArm', 'shoulder']
const FACING_SNAP = (12 * Math.PI) / 180

// Ground-projected body yaw at one already-computed frame (world: the Map
// from worldAtFrame), 0 = facing +Z. Same "left x up" convention as
// bvh.js's detectFacingYaw, but read from the ANIMATED pose at this frame
// (that function reads the REST pose for retargeting; this reads the
// clip's own motion, which is Motion Tidy's actual job). Returns null when
// no L/R pair is spread out enough to carry a signal (e.g. feet together).
export function bodyYawAtFrame(skeleton, world) {
  for (const base of FACING_BASES) {
    const lName = skeleton.bySlot.get(`${base}.L`)?.[0]
    const rName = skeleton.bySlot.get(`${base}.R`)?.[0]
    const l = lName && world.get(lName)
    const r = rName && world.get(rName)
    if (!l || !r) continue
    const lx = l.pos.x - r.pos.x
    const lz = l.pos.z - r.pos.z
    if (Math.hypot(lx, lz) < 0.02) continue
    return Math.atan2(-lz, lx)
  }
  return null
}

// Per-frame facing yaw across the whole clip. Frames with no signal hold the
// previous frame's yaw (a momentary feet-together pose shouldn't look like
// the character spun around).
export function facingYawSeries(skeleton, dense) {
  const out = new Float32Array(dense.count)
  let prev = 0
  for (let i = 0; i < dense.count; i++) {
    const yaw = bodyYawAtFrame(skeleton, worldAtFrame(skeleton, dense, i))
    out[i] = yaw == null ? prev : yaw
    prev = out[i]
  }
  return out
}

// Smooth a run of fewer than `minRun` same-valued samples away by extending
// its predecessor — the hysteresis/min-duration guard foot contact detection
// needs so one noisy frame doesn't flicker stance/swing. Leading runs with no
// predecessor are left as-is (nothing to extend from).
function minRunFilter(raw, minRun) {
  const out = Uint8Array.from(raw)
  let i = 0
  while (i < out.length) {
    let j = i
    while (j < out.length && out[j] === out[i]) j++
    if (j - i < minRun && i > 0) {
      for (let k = i; k < j; k++) out[k] = out[i - 1]
    }
    i = j
  }
  return out
}

// Per foot: height above the floor and speed relative to the hips (so a
// plant during forward travel doesn't read as "moving" just because the
// character as a whole is). A frame counts as planted when it's near the
// floor AND nearly still relative to the hips; minDuration (seconds) removes
// single-frame flicker at the edges.
export function detectFootContacts(skeleton, dense, floorY, opts = {}) {
  const heightThreshold = opts.heightThreshold ?? 0.05
  const speedThreshold = opts.speedThreshold ?? 0.15
  const minRun = Math.max(1, Math.round((opts.minDuration ?? 0.05) * dense.fps))
  const dt = 1 / dense.fps

  const result = {}
  for (const side of ['L', 'R']) {
    const footName = skeleton.bySlot.get(`foot.${side}`)?.[0]
    if (!footName) { result[side] = null; continue }
    const heights = new Float32Array(dense.count)
    const speeds = new Float32Array(dense.count)
    const raw = new Uint8Array(dense.count)
    let prevFoot = null
    let prevHip = null
    for (let i = 0; i < dense.count; i++) {
      const world = worldAtFrame(skeleton, dense, i)
      const foot = world.get(footName)
      const hip = skeleton.hips ? world.get(skeleton.hips) : null
      heights[i] = foot.pos.y - floorY
      if (prevFoot && hip && prevHip) {
        const relDx = (foot.pos.x - prevFoot.x) - (hip.pos.x - prevHip.x)
        const relDz = (foot.pos.z - prevFoot.z) - (hip.pos.z - prevHip.z)
        speeds[i] = Math.hypot(relDx, relDz) / dt
      }
      raw[i] = heights[i] <= heightThreshold && speeds[i] <= speedThreshold ? 1 : 0
      prevFoot = foot.pos.clone()
      prevHip = hip ? hip.pos.clone() : null
    }
    result[side] = { boneName: footName, planted: minRunFilter(raw, minRun), heights, speeds }
  }
  return result
}

function angleBetween(a, b) {
  const d = THREE.MathUtils.clamp(Math.abs(a.dot(b)), -1, 1)
  return 2 * Math.acos(d)
}

// Single-frame outliers on one bone's rotation track: a frame whose jump away
// from BOTH neighbours is large, while the neighbours themselves are close to
// each other (i.e. skipping over this frame barely changes anything — the
// frame itself is the glitch, not a genuinely fast move).
export function detectPops(dense, boneName, opts = {}) {
  const thresholdRad = THREE.MathUtils.degToRad(opts.thresholdDeg ?? 25)
  const q = dense.quat.get(boneName)
  if (!q) return []
  const qa = new THREE.Quaternion(), qb = new THREE.Quaternion(), qc = new THREE.Quaternion()
  const out = []
  for (let i = 1; i < dense.count - 1; i++) {
    qa.set(q[(i - 1) * 4], q[(i - 1) * 4 + 1], q[(i - 1) * 4 + 2], q[(i - 1) * 4 + 3])
    qb.set(q[i * 4], q[i * 4 + 1], q[i * 4 + 2], q[i * 4 + 3])
    qc.set(q[(i + 1) * 4], q[(i + 1) * 4 + 1], q[(i + 1) * 4 + 2], q[(i + 1) * 4 + 3])
    const toPrev = angleBetween(qa, qb)
    const toNext = angleBetween(qb, qc)
    const skip = angleBetween(qa, qc)
    if (toPrev > thresholdRad && toNext > thresholdRad && skip < Math.min(toPrev, toNext) * 0.5) out.push(i)
  }
  return out
}

function isFingerBone(skeleton, name) {
  for (const list of skeleton.fingers.values()) if (list.includes(name)) return true
  return false
}

// Average per-bone rotation angle between two frames, over the "body" —
// every bone except fingers and the hips/root bone itself (whose own yaw is
// expected to differ between loop candidates and is handled separately by
// the loop's own facing/root matching, not by pose similarity). Used by the
// loop-point finder to score how alike two frames' poses are.
export function poseDistance(skeleton, dense, i, j) {
  let total = 0, n = 0
  const qa = new THREE.Quaternion(), qb = new THREE.Quaternion()
  for (const name of skeleton.order) {
    if (name === skeleton.hips || isFingerBone(skeleton, name)) continue
    const q = dense.quat.get(name)
    if (!q) continue
    qa.set(q[i * 4], q[i * 4 + 1], q[i * 4 + 2], q[i * 4 + 3])
    qb.set(q[j * 4], q[j * 4 + 1], q[j * 4 + 2], q[j * 4 + 3])
    total += angleBetween(qa, qb)
    n++
  }
  return n ? total / n : 0
}

// Autocorrelation period finder for a periodic scalar signal (foot height,
// hand phase, facing yaw...). Returns the FUNDAMENTAL period: a true period T
// also scores highly at every harmonic 2T, 3T, ... (same waveform lined up
// with itself twice over), so picking the single highest-scoring lag over
// the whole search range tends to land on a harmonic instead. Taking the
// smallest lag within 95% of the best score found picks the fundamental
// while still tolerating the harmonics being marginally higher from finite-
// window edge effects.
export function findStridePeriod(signal, fps, { minPeriod = 0.3, maxPeriod = 2.0 } = {}) {
  const n = signal.length
  let mean = 0
  for (let i = 0; i < n; i++) mean += signal[i]
  mean /= n
  const centered = Float32Array.from(signal, (v) => v - mean)
  const minLag = Math.max(1, Math.round(minPeriod * fps))
  const maxLag = Math.min(n - 1, Math.round(maxPeriod * fps))
  const scores = new Map()
  let bestScore = -Infinity
  for (let lag = minLag; lag <= maxLag; lag++) {
    let sum = 0
    for (let i = 0; i + lag < n; i++) sum += centered[i] * centered[i + lag]
    sum /= n - lag
    scores.set(lag, sum)
    if (sum > bestScore) bestScore = sum
  }
  let bestLag = minLag
  if (bestScore > 0) {
    const cutoff = bestScore * 0.95
    for (let lag = minLag; lag <= maxLag; lag++) {
      if (scores.get(lag) >= cutoff) { bestLag = lag; break }
    }
  }
  return { period: bestLag / fps, lag: bestLag, score: scores.get(bestLag) }
}
