// ---------------------------------------------------------------------------
// Webcam motion capture: one tracked frame, as every other mocap file sees it.
//
//   { t,                      seconds
//     pose: [[x, y, z] × 33]  MediaPipe body points in metres around the hips, or null
//     vis:  [0…1 × 33]        how sure it is of each point
//     hipX,                   how far sideways the hips are in the picture, in metres, or null
//     hands: { L, R },        21 points each, or null
//     head: [x, y, z, w],     the head's turn, or null
//     face: { jawOpen: 0.4 …} ARKit shapes, or null }
//
// Axes are the character's when it faces the viewer: +X is the performer's left, +Y up, +Z towards the camera.
// (MediaPipe has y down and z away from the camera.) Pure: no scene, no DOM.
// ---------------------------------------------------------------------------

export const LM = {
  nose: 0, earL: 7, earR: 8, shoulderL: 11, shoulderR: 12, elbowL: 13, elbowR: 14, wristL: 15, wristR: 16,
  hipL: 23, hipR: 24, kneeL: 25, kneeR: 26, ankleL: 27, ankleR: 28, heelL: 29, heelR: 30, toeL: 31, toeR: 32,
}
// The point on the other side of the body, for every body point.
const SWAP = [0, 4, 5, 6, 1, 2, 3, 8, 7, 10, 9, 12, 11, 14, 13, 16, 15, 18, 17, 20, 19, 22, 21, 24, 23, 26, 25, 28, 27, 30, 29, 32, 31]

const toAxes = (p) => [p.x, -p.y, -p.z]
const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2])
const mid = (a, b) => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2]

// The rotation in a column-major 4×4 matrix (MediaPipe's face matrix), as a quaternion.
export function quatFromMatrix(m) {
  const col = (i) => {
    const l = Math.hypot(m[i], m[i + 1], m[i + 2]) || 1
    return [m[i] / l, m[i + 1] / l, m[i + 2] / l]
  }
  const [a, b, c] = [col(0), col(4), col(8)]
  const tr = a[0] + b[1] + c[2]
  let q
  if (tr > 0) {
    const s = Math.sqrt(tr + 1) * 2
    q = [(b[2] - c[1]) / s, (c[0] - a[2]) / s, (a[1] - b[0]) / s, s / 4]
  } else if (a[0] > b[1] && a[0] > c[2]) {
    const s = Math.sqrt(1 + a[0] - b[1] - c[2]) * 2
    q = [s / 4, (b[0] + a[1]) / s, (c[0] + a[2]) / s, (b[2] - c[1]) / s]
  } else if (b[1] > c[2]) {
    const s = Math.sqrt(1 + b[1] - a[0] - c[2]) * 2
    q = [(b[0] + a[1]) / s, s / 4, (c[1] + b[2]) / s, (c[0] - a[2]) / s]
  } else {
    const s = Math.sqrt(1 + c[2] - a[0] - b[1]) * 2
    q = [(c[0] + a[2]) / s, (c[1] + b[2]) / s, s / 4, (a[1] - b[0]) / s]
  }
  const l = Math.hypot(...q) || 1
  return q.map((v) => v / l)
}

// Which tracked hand belongs to which arm: the wrist it is nearest to in the picture. (MediaPipe's own left / right
// label depends on whether the picture is mirrored, and is sometimes the same for both hands.)
export function assignHands(handPoints, poseImage, aspect = 1) {
  const out = { L: -1, R: -1 }
  if (!poseImage) return out
  const pairs = []
  handPoints.forEach((pts, i) => {
    for (const [side, w] of [['L', LM.wristL], ['R', LM.wristR]]) {
      const d = Math.hypot((pts[0].x - poseImage[w].x) * aspect, pts[0].y - poseImage[w].y)
      if (d < 0.18) pairs.push({ i, side, d })
    }
  })
  pairs.sort((a, b) => a.d - b.d)
  for (const p of pairs) if (out[p.side] < 0 && out.L !== p.i && out.R !== p.i) out[p.side] = p.i
  return out
}

// MediaPipe's three results → one frame. Any of them may be missing.
export function buildFrame({ t, face, pose, hands, width = 4, height = 3 }) {
  const frame = { t, pose: null, vis: null, hipX: null, hands: { L: null, R: null }, head: null, face: null }
  const image = pose?.landmarks?.[0]
  const world = pose?.worldLandmarks?.[0]
  const aspect = width / height
  if (image && world) {
    frame.pose = world.map(toAxes)
    // Points outside the picture are guesses, however sure the model says it is.
    frame.vis = image.map((p, i) => (p.x < -0.02 || p.x > 1.02 || p.y < -0.02 || p.y > 1.02 ? 0 : (p.visibility ?? world[i].visibility ?? 1)))
    const flat = (i) => [image[i].x * aspect, image[i].y, 0]
    const inPicture = dist(mid(flat(LM.shoulderL), flat(LM.shoulderR)), mid(flat(LM.hipL), flat(LM.hipR)))
    const inMetres = dist(mid(frame.pose[LM.shoulderL], frame.pose[LM.shoulderR]).slice(0, 2).concat(0), mid(frame.pose[LM.hipL], frame.pose[LM.hipR]).slice(0, 2).concat(0))
    if (inPicture > 0.05) frame.hipX = ((image[LM.hipL].x + image[LM.hipR].x) / 2 - 0.5) * aspect * (inMetres / inPicture)
  }
  if (hands?.landmarks?.length) {
    const at = assignHands(hands.landmarks, image, aspect)
    for (const side of ['L', 'R']) if (at[side] >= 0) frame.hands[side] = hands.worldLandmarks[at[side]].map(toAxes)
  }
  const matrix = face?.facialTransformationMatrixes?.[0]?.data
  if (matrix) frame.head = quatFromMatrix(matrix)
  const shapes = face?.faceBlendshapes?.[0]?.categories
  if (shapes) {
    frame.face = {}
    for (const c of shapes) if (c.categoryName && !c.categoryName.startsWith('_')) frame.face[c.categoryName] = c.score
  }
  return frame
}

const swapSide = (name) => name.replace(/(Left|Right)$/, (s) => (s === 'Left' ? 'Right' : 'Left'))

// The same performance as seen in a mirror: left and right change places.
export function mirrorFrame(f) {
  const flip = (p) => [-p[0], p[1], p[2]]
  return {
    ...f,
    pose: f.pose && SWAP.map((i) => flip(f.pose[i])),
    vis: f.vis && SWAP.map((i) => f.vis[i]),
    hipX: f.hipX == null ? null : -f.hipX,
    hands: { L: f.hands.R && f.hands.R.map(flip), R: f.hands.L && f.hands.L.map(flip) },
    head: f.head && [f.head[0], -f.head[1], -f.head[2], f.head[3]],
    face: f.face && Object.fromEntries(Object.entries(f.face).map(([k, v]) => [swapSide(k), v])),
  }
}

// ---- Smoothing -----------------------------------------------------------------------------------------------
// One Euro filter: steady when still, quick when moving. minCutoff (Hz): lower is steadier; beta: higher follows
// fast moves more closely.
export const SMOOTHNESS = {
  low: { minCutoff: 3, beta: 1.5 },
  medium: { minCutoff: 1.4, beta: 0.8 },
  high: { minCutoff: 0.6, beta: 0.4 },
}
const alphaOf = (cutoff, dt) => 1 / (1 + 1 / (2 * Math.PI * cutoff * dt))

function euro(prev, value, dt, { minCutoff, beta }) {
  // One speed for the whole point, so it does not bend its path axis by axis.
  const speed = value.map((v, i) => (v - prev.x[i]) / dt)
  const da = alphaOf(1, dt)
  const dx = speed.map((v, i) => prev.dx[i] + da * (v - prev.dx[i]))
  const a = alphaOf(minCutoff + beta * Math.hypot(...dx), dt)
  return { x: value.map((v, i) => prev.x[i] + a * (v - prev.x[i])), dx }
}

export function createFrameFilter() {
  let state = new Map()
  let last = null
  const run = (key, value, dt, params) => {
    const prev = state.get(key)
    // new, or back after a gap: start from where it is instead of gliding there
    const next = prev && dt && dt < 0.5 && prev.t === last ? euro(prev, value, dt, params) : { x: [...value], dx: value.map(() => 0) }
    next.t = null
    state.set(key, next)
    return next.x
  }
  return {
    reset() { state = new Map(); last = null },
    apply(f, level = 'medium') {
      const dt = last == null ? 0 : Math.max(1e-3, f.t - last)
      const p = SMOOTHNESS[level] || SMOOTHNESS.medium
      // Lips and lids are quick and small: scale the settings to them, or blinks and speech go missing.
      const facePar = { minCutoff: p.minCutoff * 2.5, beta: p.beta * 2 }
      const headPar = { minCutoff: p.minCutoff, beta: p.beta * 2 }
      const out = { ...f, hands: { L: null, R: null } }
      if (f.pose) out.pose = f.pose.map((v, i) => run(`p${i}`, v, dt, p))
      if (f.hipX != null) out.hipX = run('hipX', [f.hipX], dt, { minCutoff: p.minCutoff * 0.4, beta: p.beta * 0.5 })[0]
      for (const s of ['L', 'R']) if (f.hands[s]) out.hands[s] = f.hands[s].map((v, i) => run(`${s}${i}`, v, dt, { minCutoff: p.minCutoff, beta: p.beta * 4 }))
      if (f.head) {
        const prev = state.get('head')
        const same = !prev || prev.x.reduce((s, v, i) => s + v * f.head[i], 0) >= 0
        const q = run('head', same ? f.head : f.head.map((v) => -v), dt, headPar)
        const l = Math.hypot(...q) || 1
        out.head = q.map((v) => v / l)
      }
      if (f.face) out.face = Object.fromEntries(Object.entries(f.face).map(([k, v]) => [k, run(`f:${k}`, [v], dt, facePar)[0]]))
      for (const s of state.values()) if (s.t === null) s.t = f.t
      last = f.t
      return out
    },
  }
}
