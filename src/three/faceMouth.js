import * as THREE from 'three'
import { faceMeasures, lipRim } from './faceRigMath.js'

// ---------------------------------------------------------------------------
// A mouth for the inside of the face, made by the Face Rigger from the face markers: the mouth cavity (a bag behind
// the lips, so an open mouth shows a mouth and not the back of the head), upper and lower teeth, and a tongue. For
// characters with no mouth inside, or to replace one that does not work. Every vertex carries its share of the jaw
// (1 = moves with the jaw, 0 = stays with the head), which both kinds of face rig use (role 'inner' in faceRigMath).
//
// Face space as in faceRigMath: +Y up, +Z out of the face, +X the character's left. Sizes are in U (the distance
// between the eyes) so the mouth fits any head.
// ---------------------------------------------------------------------------

export const MOUTH_MODES = [
  ['keep', 'Keep as it is'],
  ['add', 'Add a mouth inside'],
  ['replace', "Replace the model's mouth inside"],
]

export const MOUTH_PARTS = [
  ['cavity', 'Mouth inside'],
  ['teethUpper', 'Upper teeth'],
  ['teethLower', 'Lower teeth'],
  ['tongue', 'Tongue'],
]

// How the teeth are made: one box per tooth, or each row as one piece (as stylised and anime characters often have),
// plain or with its canines a little pointed (enough to read as teeth) or long (fangs).
export const TEETH_STYLES = [
  ['realistic', 'Individual teeth'],
  ['simple', 'One piece (stylised)'],
  ['canines', 'One piece, pointed canines'],
  ['fangs', 'One piece, fangs'],
]

export const DEFAULT_MOUTH = {
  mode: 'keep',
  parts: { cavity: true, teethUpper: true, teethLower: true, tongue: true },
  colours: { cavity: '#6e2430', teeth: '#f1ece0', tongue: '#c25a66' },
  size: 1, // the cavity's width and height
  depth: 1, // how far back the cavity and the tongue go
  teethSize: 1,
  teethStyle: 'realistic',
  teethBack: 0, // moves the upper teeth from where they fit (in U × 0.1): positive further back, negative forward
  canineLength: 1, // how far pointed canines and fangs reach (× their usual length)
  lowerTeethBack: 0, // as teethBack, for the lower teeth (teethBack: the upper)
  lowerTilt: 0, // degrees the lower teeth lean: positive, their biting edge forward
  teethWidth: 1, // × the width the rows are fitted to (wider can come through the cheeks: the user's to judge)
  teethHeight: 1, // × how tall the teeth are (on top of teethSize)
  tongueWidth: 1,
  tongueLength: 1,
  tongueHeight: 1, // how thick the tongue is
  openLips: true, // lips that are one joined surface are cut apart along the lip line, so they can open
}

const clampNum = (v, lo, hi, d) => {
  const n = Number(v)
  return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : d
}
const isColour = (c) => typeof c === 'string' && /^#[0-9a-f]{6}$/i.test(c)

export function normalizeMouthSpec(m) {
  const d = DEFAULT_MOUTH
  const mode = MOUTH_MODES.some(([k]) => k === m?.mode) ? m.mode : 'keep'
  return {
    mode,
    parts: Object.fromEntries(MOUTH_PARTS.map(([k]) => [k, m?.parts?.[k] !== undefined ? !!m.parts[k] : d.parts[k]])),
    colours: Object.fromEntries(Object.keys(d.colours).map((k) => [k, isColour(m?.colours?.[k]) ? m.colours[k].toLowerCase() : d.colours[k]])),
    size: clampNum(m?.size, 0.5, 2, d.size),
    depth: clampNum(m?.depth, 0.5, 2, d.depth),
    teethSize: clampNum(m?.teethSize, 0.5, 1.8, d.teethSize),
    teethStyle: TEETH_STYLES.some(([k]) => k === m?.teethStyle) ? m.teethStyle : d.teethStyle,
    teethBack: clampNum(m?.teethBack, -3, 3, d.teethBack),
    canineLength: clampNum(m?.canineLength, 0, 3, d.canineLength),
    // rigs saved before the rows had their own settings moved both by teethBack
    lowerTeethBack: clampNum(m?.lowerTeethBack, -3, 3, clampNum(m?.teethBack, -3, 3, d.lowerTeethBack)),
    lowerTilt: clampNum(m?.lowerTilt, -40, 40, d.lowerTilt),
    teethWidth: clampNum(m?.teethWidth, 0.5, 1.5, d.teethWidth),
    teethHeight: clampNum(m?.teethHeight, 0.4, 2, d.teethHeight),
    tongueWidth: clampNum(m?.tongueWidth, 0.5, 1.5, d.tongueWidth),
    tongueLength: clampNum(m?.tongueLength, 0.5, 1.5, d.tongueLength),
    tongueHeight: clampNum(m?.tongueHeight, 0.4, 2.5, d.tongueHeight),
    openLips: m?.openLips !== undefined ? !!m.openLips : d.openLips,
  }
}

export const mouthWanted = (mouth) => !!mouth && mouth.mode !== 'keep' && (MOUTH_PARTS.some(([k]) => mouth.parts?.[k]) || !!mouth.openLips)
export const mouthPartsWanted = (mouth) => !!mouth && mouth.mode !== 'keep' && MOUTH_PARTS.some(([k]) => mouth.parts?.[k])

const smoothstep = (a, b, x) => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)))
  return t * t * (3 - 2 * t)
}

// The opening in the face's skin round the mouth (where the lips curl in, or where a removed mouth part was): the
// skin's open edges near the mouth, after joining vertices that share a place (UV seams are not openings).
// Returns { left, right, top, bottom, front (its depth at the middle of the lips), side (at the corners) } in face
// space, or null when the skin has no opening there.
export function skinMouthOpening(skin, markers) {
  const M = faceMeasures(markers)
  const { U, cx, mouthY, mouthW } = M
  const reachX = 0.9 * mouthW + 0.3 * U
  const near = (x, y, z) => Math.abs(x - cx) < reachX && Math.abs(y - mouthY) < 0.6 * U && z > markers.jaw[2]
  let box = null
  for (const { points, index } of skin) {
    if (!index) continue
    const n = points.length / 3
    const q = 1e-5 * U
    const weld = new Int32Array(n)
    const seen = new Map()
    for (let i = 0; i < n; i++) {
      const k = `${Math.round(points[i * 3] / q)},${Math.round(points[i * 3 + 1] / q)},${Math.round(points[i * 3 + 2] / q)}`
      if (!seen.has(k)) seen.set(k, i)
      weld[i] = seen.get(k)
    }
    const edges = new Map()
    const add = (a, b) => {
      const A = weld[a]
      const B = weld[b]
      if (A === B) return
      const k = A < B ? `${A},${B}` : `${B},${A}`
      edges.set(k, (edges.get(k) || 0) + 1)
    }
    for (let t = 0; t + 2 < index.length; t += 3) {
      add(index[t], index[t + 1])
      add(index[t + 1], index[t + 2])
      add(index[t + 2], index[t])
    }
    // the open edges, joined into loops; the mouth's is the smallest one that goes round the middle of the lips
    const parent = new Map()
    const find = (v) => {
      while (parent.get(v) !== v) {
        parent.set(v, parent.get(parent.get(v)))
        v = parent.get(v)
      }
      return v
    }
    for (const [k, count] of edges) {
      if (count !== 1) continue
      const [a, b] = k.split(',').map(Number)
      for (const v of [a, b]) if (!parent.has(v)) parent.set(v, v)
      const ra = find(a)
      const rb = find(b)
      if (ra !== rb) parent.set(ra, rb)
    }
    const loops = new Map()
    for (const v of parent.keys()) {
      const x = points[v * 3]
      const y = points[v * 3 + 1]
      const r = find(v)
      let b = loops.get(r)
      const z = points[v * 3 + 2]
      if (!b) loops.set(r, (b = { left: x, right: x, top: y, bottom: y, back: z, ahead: z, near: true, rim: [] }))
      b.back = Math.min(b.back, z)
      b.ahead = Math.max(b.ahead, z)
      b.rim.push([x, points[v * 3 + 2], y])
      b.left = Math.min(b.left, x)
      b.right = Math.max(b.right, x)
      b.top = Math.max(b.top, y)
      b.bottom = Math.min(b.bottom, y)
      if (!near(x, y, points[v * 3 + 2])) b.near = false
    }
    for (const b of loops.values()) {
      if (!lipRim(b.back, b.ahead, M)) continue
      if (!b.near || b.left > cx || b.right < cx || b.top < mouthY - 0.05 * U || b.bottom > mouthY + 0.05 * U) continue
      if (!box || (b.right - b.left) * (b.top - b.bottom) < (box.right - box.left) * (box.top - box.bottom)) box = b
    }
  }
  if (box) {
    // the depth of the rim's points nearest the middle and nearest the two ends
    const half = Math.max(1e-9, (box.right - box.left) / 2)
    const mid = (box.right + box.left) / 2
    const depth = (far) => {
      const near = [...box.rim].sort((a, b) => Math.abs(Math.abs(a[0] - mid) / half - far) - Math.abs(Math.abs(b[0] - mid) / half - far)).slice(0, 4)
      return near.reduce((a, q) => a + q[1], 0) / near.length
    }
    box.front = depth(0)
    box.side = depth(1)
    const middle = [...box.rim].sort((a, b) => Math.abs(a[0] - mid) - Math.abs(b[0] - mid)).slice(0, 4)
    box.line = middle.reduce((a, q) => a + q[2], 0) / middle.length // the height where the lips meet
    delete box.near
    delete box.rim
  }
  return box
}

// Whether a face mesh's lips are one joined surface: there is no opening in it round the middle of the mouth.
export function lipsJoined(points, index, markers) {
  return !!index && !skinMouthOpening([{ points, index }], markers)
}

// How far behind the lips' edge the mouth's lining starts and the front teeth stand (in U). With no opening to measure
// from, the lips' own thickness comes on top.
const RIM_BEHIND = 0.03
const TEETH_BEHIND = 0.05
const LIP_THICK = 0.08

// Where everything goes, from the markers (and the skin's opening, which the cavity must cover).
function mouthFrame(markers, m, opening = null, field = null) {
  const M = faceMeasures(markers)
  const { U, cx, mouthW } = M
  // where the lips really meet, when that can be measured near where the markers say
  const mouthY = opening && Math.abs(opening.line - M.mouthY) < 0.25 * U ? opening.line : M.mouthY
  const lipFront = Math.max(markers.lip_top[2], markers.lip_bottom[2])
  const cornerZ = opening ? opening.side : (markers.mouth_l[2] + markers.mouth_r[2]) / 2
  // the edge where the lips meet: measured, or a lip's thickness in from the front of them
  const edgeZ = opening ? Math.min(opening.front, lipFront) : lipFront - LIP_THICK * U
  const rimZ = edgeZ - RIM_BEHIND * U // the cavity's opening sits just inside the lips
  let W0 = (0.5 * mouthW + 0.1 * U) * m.size // past the corners, so the opening is covered from the side too
  // Well above and below the lips: a dropped jaw still looks into it. Not so far down that a chin sloping back would
  // push its lower edge (and with it the lower teeth) deep into the head.
  const up = 0.28 * U * m.size
  let down = 0.36 * U * m.size
  if (field) while (down > 0.18 * U && field.front(cx, mouthY - down) < rimZ - 0.06 * U) down -= 0.02 * U
  let H0 = (up + down) / 2
  let yc = mouthY + (up - down) / 2
  if (opening) {
    // reach past the skin's own opening on every side, so nothing behind the face shows round the edge
    const pad = 0.1 * U
    W0 = Math.max(W0, Math.max(opening.right - cx, cx - opening.left) + pad)
    const top = Math.max(yc + H0, opening.top + pad)
    const bottom = Math.min(yc - H0, opening.bottom - pad)
    yc = (top + bottom) / 2
    H0 = (top - bottom) / 2
  }
  // the opening bends back with the mouth's curve (the corners are further back than the middle of the lips)
  const bendX = Math.max(0.04 * U, rimZ - (cornerZ - 0.08 * U))
  const archFront = edgeZ - TEETH_BEHIND * U // teethBack moves the teeth once they are fitted (see generateMouthParts)
  return { M, U, cx, mouthY, mouthW, lipFront, rimZ, W0, H0, yc, bendX, bendY: 0.1 * U, D: 0.75 * U * m.depth, archFront }
}

// A bag behind the lips: rings shrinking and moving back from an opening that follows the mouth's curve. Faces point
// into the bag. Its floor goes with the jaw and its roof stays, so it stretches as the mouth opens. The rings are spaced
// evenly round the bag's curve (not evenly in depth, which left one wide cone at the back) and it closes on a single
// vertex at the back, so the back is smooth: closed on a ring of vertices all in one place, each had its own normal and
// the light (and outlines) showed a point there.
function cavityPart(F) {
  const R = 12
  const S = 36
  const pts = []
  const jaw = []
  const put = (x, y, s) => {
    const z = F.rimZ - F.bendX * (x / F.W0) ** 2 - F.bendY * (y / F.H0) ** 2 - s * F.D
    pts.push(F.cx + x, F.yc + y, z)
    jaw.push(smoothstep(0.11 * F.U, -0.16 * F.U, F.yc + y - F.mouthY))
  }
  for (let k = 0; k < R; k++) {
    const q = ((k / R) * Math.PI) / 2
    const s = Math.sin(q)
    const f = Math.cos(q)
    for (let j = 0; j < S; j++) {
      const t = (j / S) * Math.PI * 2
      put(F.W0 * f * Math.cos(t), F.H0 * f * Math.sin(t), s)
    }
  }
  put(0, 0, 1) // the back
  const back = R * S
  const index = []
  for (let k = 0; k < R; k++) {
    for (let j = 0; j < S; j++) {
      const a = k * S + j
      const b = k * S + ((j + 1) % S)
      // wound so the faces look into the bag
      if (k < R - 1) index.push(a, b, a + S, b, b + S, a + S)
      else index.push(a, b, back)
    }
  }
  return { points: new Float32Array(pts), index: new Uint32Array(index), jaw: new Float32Array(jaw), ring: S }
}

// ---- Teeth ----
const TEETH = 12 // in a row
const ARCH_PLAIN = { wide: 1, deep: 1 }
// Both kinds sit on the same arch behind the lips: x = aW sin a, z = archFront − aD (1 − cos a) for a in −amax … amax.
// `fit` scales the arch's width and depth so it fills the mouth without coming through the cheeks (see fitArch).
const ARCH_MAX = 1.25 // radians each side
function teethArch(F, m, upper, fit = ARCH_PLAIN) {
  const aW = 0.46 * F.mouthW * m.size * fit.wide
  const aD = 0.3 * F.U * m.depth * fit.deep
  const at = (a) => [F.cx + aW * Math.sin(a), F.archFront - aD * (1 - Math.cos(a))]
  // the inward normal of the arch at a (into the mouth)
  const inward = (a) => {
    const tx = aW * Math.cos(a) // d/da of the arch
    const tz = -aD * Math.sin(a)
    const l = Math.hypot(tx, tz) || 1
    return [tz / l, -tx / l]
  }
  const top = F.mouthY + (upper ? -0.015 : -0.06) * F.U // the upper teeth show under the upper lip as it opens; the lower lip covers most of the lower ones
  // a tooth's height at a: the front teeth are the biggest
  const height = (a) => (upper ? 0.12 : 0.09) * F.U * m.teethSize * m.teethHeight * (1 - 0.4 * (Math.abs(a) / ARCH_MAX))
  const th = 0.07 * F.U * m.teethSize
  // The point of a tooth `t` in from its front at height y, on the arch at (x, z) with inward normal (nx, nz), of
  // height h. The lower row leans by m.lowerTilt (degrees; positive: the biting edge forward, the root back), each tooth
  // about its own middle, so the teeth stay at the same height (a chin sloping back no longer has the roots
  // coming through it).
  const tilt = upper ? 0 : (m.lowerTilt * Math.PI) / 180
  const cos = Math.cos(tilt)
  const sin = Math.sin(tilt)
  const e = upper ? -1 : 1 // towards the biting edge
  const place = (x, z, nx, nz, y, t, h) => {
    const yMid = top - (e * h) / 2
    const dy = (y - yMid) * e
    const dn = t - th / 2
    const n2 = dn * cos - dy * sin + th / 2
    const y2 = yMid + e * (dy * cos + dn * sin)
    return [x + nx * n2, y2, z + nz * n2]
  }
  return { at, inward, top, height, th, place }
}

// One box per tooth along the arch.
function teethPart(F, m, upper, fit) {
  const pts = []
  const index = []
  const jaw = []
  const count = TEETH
  const gap = 0.012 * F.U
  const A = teethArch(F, m, upper, fit)
  const { top, th } = A
  for (let k = 0; k < count; k++) {
    const a0 = -ARCH_MAX + (2 * ARCH_MAX * k) / count
    const a1 = -ARCH_MAX + (2 * ARCH_MAX * (k + 1)) / count
    const h = A.height((a0 + a1) / 2)
    const [x0, z0] = A.at(a0)
    const [x1, z1] = A.at(a1)
    // shrink along the arch for the gap, then give the tooth its depth (inwards, towards the middle of the arch)
    const ux = x1 - x0
    const uz = z1 - z0
    const len = Math.hypot(ux, uz) || 1
    const g = Math.min(0.45 * len, gap / 2) / len
    const p0 = [x0 + ux * g, z0 + uz * g]
    const p1 = [x1 - ux * g, z1 - uz * g]
    const nx = uz / len
    const nz = -ux / len // into the mouth
    const yA = upper ? top : top - h
    const yB = upper ? top + h : top
    const P = (q, y, t) => A.place(q[0], q[1], nx, nz, y, t, h)
    const corners = [
      P(p0, yA, 0), P(p1, yA, 0), P(p1, yB, 0), P(p0, yB, 0),
      P(p0, yA, th), P(p1, yA, th), P(p1, yB, th), P(p0, yB, th),
    ]
    // the front face points out of the mouth; the rest wrap round
    const faces = [[0, 1, 2, 3], [5, 4, 7, 6], [4, 0, 3, 7], [1, 5, 6, 2], [3, 2, 6, 7], [4, 5, 1, 0]]
    for (const f of faces) {
      const base = pts.length / 3
      for (const c of f) {
        pts.push(...corners[c])
        jaw.push(upper ? 0 : 1)
      }
      index.push(base, base + 1, base + 2, base, base + 2, base + 3)
    }
  }
  return { points: new Float32Array(pts), index: new Uint32Array(index), jaw: new Float32Array(jaw), group: 24 }
}

// Where the canines are along the arch (the third tooth out from the middle).
const CANINE_AT = (2.5 * 2 * ARCH_MAX) / TEETH
// How far a one-piece row's biting edge reaches past its line at a: nothing, a little at the canines, or fangs.
function canineBump(style, upper, a, U, size) {
  const d = Math.abs(Math.abs(a) - CANINE_AT)
  // a rounded hint at the upper canines (just enough to read as teeth), barely anything at the lower ones
  if (style === 'canines') {
    const w = 0.17
    return d >= w ? 0 : (upper ? 0.022 : 0.006) * U * size * 0.5 * (1 + Math.cos((Math.PI * d) / w))
  }
  if (style === 'fangs') {
    // a fang: about one tooth wide where it leaves the row, narrowing to a point
    return upper ? 0.065 * U * size * Math.max(0, 1 - d / 0.11) ** 1.7 : 0.02 * U * size * Math.max(0, 1 - d / 0.12)
  }
  return 0
}

// A row of teeth as one piece (a band along the arch, like a gum shield), with its biting edge shaped by the style.
function teethBandPart(F, m, upper, fit) {
  const A = teethArch(F, m, upper, fit)
  const { top, th } = A
  const N = 160 // stations along the arch: enough to shape the canines and fangs smoothly
  const st = []
  for (let k = 0; k <= N; k++) {
    const a = -ARCH_MAX + (2 * ARCH_MAX * k) / N
    const [x, z] = A.at(a)
    const [nx, nz] = A.inward(a)
    const h = A.height(a)
    const bump = canineBump(m.teethStyle, upper, a, F.U, m.teethSize * m.canineLength)
    // the biting edge (towards the other row) and the root (into the gum)
    const edge = upper ? top - bump : top + bump
    const root = upper ? top + h : top - h
    // the band gets a little thinner towards its biting edge, so it reads as teeth rather than a block, and thin at the
    // tip of a canine or fang (its full thickness there showed as a flat end)
    const tEdge = 0.75 * th * (1 - 0.85 * Math.min(1, bump / (0.06 * F.U * m.teethSize)))
    const P = (y, t) => A.place(x, z, nx, nz, y, t, h)
    st.push({
      fe: P(edge, 0), fr: P(root, 0),
      be: P(edge, tEdge), br: P(root, th),
      t: [-nz, 0, nx], // along the arch
    })
  }
  const pts = []
  const index = []
  // a strip of quads between two rails, each quad turned so its normal points along `out(k)`
  const strip = (railA, railB, out) => {
    const base = pts.length / 3
    for (const s0 of st) pts.push(...s0[railA], ...s0[railB])
    for (let k = 0; k < N; k++) {
      const a = base + k * 2
      const q = [a, a + 2, a + 3, a + 1] // A_k, A_k+1, B_k+1, B_k
      addQuad(q, out(k))
    }
  }
  const addQuad = (q, want) => {
    const P = (i) => [pts[i * 3], pts[i * 3 + 1], pts[i * 3 + 2]]
    const [p0, p1, p2] = [P(q[0]), P(q[1]), P(q[2])]
    const u = [p1[0] - p0[0], p1[1] - p0[1], p1[2] - p0[2]]
    const v = [p2[0] - p0[0], p2[1] - p0[1], p2[2] - p0[2]]
    const n = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]]
    const r = n[0] * want[0] + n[1] * want[1] + n[2] * want[2] < 0 ? [q[0], q[3], q[2], q[1]] : q
    index.push(r[0], r[1], r[2], r[0], r[2], r[3])
  }
  const outFront = (k) => { const a = -ARCH_MAX + (2 * ARCH_MAX * (k + 0.5)) / N; const [nx, nz] = A.inward(a); return [-nx, 0, -nz] }
  const outBack = (k) => outFront(k).map((v) => -v)
  const edgeDir = [0, upper ? -1 : 1, 0]
  strip('fe', 'fr', outFront) // the front: what shows
  strip('be', 'br', outBack)
  strip('fe', 'be', () => edgeDir) // the biting edge
  strip('fr', 'br', () => edgeDir.map((v) => -v))
  // end caps
  for (const [s0, sgn] of [[st[0], -1], [st[N], 1]]) {
    const base = pts.length / 3
    pts.push(...s0.fe, ...s0.fr, ...s0.br, ...s0.be)
    addQuad([base, base + 1, base + 2, base + 3], s0.t.map((v) => v * sgn))
  }
  const n = pts.length / 3
  return { points: new Float32Array(pts), index: new Uint32Array(index), jaw: new Float32Array(n).fill(upper ? 0 : 1) }
}

const makeTeeth = (F, m, upper, fit) => (m.teethStyle === 'realistic' ? teethPart : teethBandPart)(F, m, upper, fit)

// A flattened dome lying on the floor of the mouth, behind the lower teeth.
function tonguePart(F, m) {
  const R = 8
  const S = 24
  const rx = 0.36 * F.mouthW * m.size * m.tongueWidth
  const ry = 0.08 * F.U * m.tongueHeight
  const rz = 0.34 * F.U * m.depth * m.tongueLength
  // its top a little under the lower teeth's biting edge (level with it, it came through them)
  const c = [F.cx, F.mouthY - 0.155 * F.U, F.archFront - 0.06 * F.U - rz]
  const pts = []
  for (let k = 0; k <= R; k++) {
    const phi = (k / R) * (Math.PI / 2) // 0 = top, π/2 = the rim
    for (let j = 0; j < S; j++) {
      const t = (j / S) * Math.PI * 2
      const r = Math.sin(phi)
      pts.push(c[0] + rx * r * Math.cos(t), c[1] + ry * Math.cos(phi), c[2] + rz * r * Math.sin(t))
    }
  }
  const index = []
  for (let k = 0; k < R; k++) {
    for (let j = 0; j < S; j++) {
      const a = k * S + j
      const b = k * S + ((j + 1) % S)
      index.push(a, b, a + S, b, b + S, a + S)
    }
  }
  return { points: new Float32Array(pts), index: new Uint32Array(index), jaw: new Float32Array(pts.length / 3).fill(1) }
}

// ---- Keeping it inside the face ----
// The face's front surface round the mouth as a grid of depths: for each cell, the frontmost bit of face in it.
// skin: the face's own meshes in face space, as { points, index } (or just their positions, when the triangles aren't
// known). The triangles are filled in, not only their vertices: on a face with fewer vertices than cells, a cell no
// front vertex fell in read the BACK of the head behind it, and the whole mouth was pushed back there. For the same
// reason nothing behind the jaw hinge counts.
export function faceFrontField(skin, markers) {
  const surfaces = skin.map((s) => (s.points ? s : { points: s, index: null }))
  const facePoints = surfaces.map((s) => s.points)
  const { U, cx, mouthY } = faceMeasures(markers)
  const cell = 0.04 * U
  const x0 = cx - 1.4 * U
  const y0 = mouthY - 1.0 * U
  const nx = Math.ceil((2.8 * U) / cell)
  const ny = Math.ceil((1.8 * U) / cell)
  const z = new Float32Array(nx * ny).fill(-Infinity)
  // the face's lower edge in each column (its jaw line seen from the front): only the front half of the head counts
  const bottom = new Float32Array(nx).fill(Infinity)
  const frontHalf = markers.jaw[2]
  for (const pts of facePoints) {
    for (let i = 0; i < pts.length; i += 3) {
      const bx = Math.floor((pts[i] - x0) / cell)
      if (bx >= 0 && bx < nx && pts[i + 2] > frontHalf) bottom[bx] = Math.min(bottom[bx], pts[i + 1])
    }
  }
  for (const pts of facePoints) {
    for (let i = 0; i < pts.length; i += 3) {
      const gx = Math.floor((pts[i] - x0) / cell)
      const gy = Math.floor((pts[i + 1] - y0) / cell)
      if (gx < 0 || gy < 0 || gx >= nx || gy >= ny) continue
      if (pts[i + 2] <= frontHalf) continue
      const k = gy * nx + gx
      if (pts[i + 2] > z[k]) z[k] = pts[i + 2]
    }
  }
  // the triangles between them, at each cell's middle
  for (const { points: P, index } of surfaces) {
    if (!index) continue
    for (let t = 0; t + 2 < index.length; t += 3) {
      const a = index[t] * 3
      const b = index[t + 1] * 3
      const c = index[t + 2] * 3
      if (P[a + 2] <= frontHalf || P[b + 2] <= frontHalf || P[c + 2] <= frontHalf) continue
      // in cells, from the middle of the first one
      const ax = (P[a] - x0) / cell - 0.5, ay = (P[a + 1] - y0) / cell - 0.5
      const bx = (P[b] - x0) / cell - 0.5, by = (P[b + 1] - y0) / cell - 0.5
      const dx = (P[c] - x0) / cell - 0.5, dy = (P[c + 1] - y0) / cell - 0.5
      const gx0 = Math.max(0, Math.ceil(Math.min(ax, bx, dx)))
      const gx1 = Math.min(nx - 1, Math.floor(Math.max(ax, bx, dx)))
      const gy0 = Math.max(0, Math.ceil(Math.min(ay, by, dy)))
      const gy1 = Math.min(ny - 1, Math.floor(Math.max(ay, by, dy)))
      if (gx0 > gx1 || gy0 > gy1) continue
      const den = (bx - ax) * (dy - ay) - (dx - ax) * (by - ay)
      if (Math.abs(den) < 1e-12) continue // edge on
      for (let gy = gy0; gy <= gy1; gy++) {
        for (let gx = gx0; gx <= gx1; gx++) {
          const v = ((gx - ax) * (dy - ay) - (dx - ax) * (gy - ay)) / den
          const w = ((bx - ax) * (gy - ay) - (gx - ax) * (by - ay)) / den
          if (v < 0 || w < 0 || v + w > 1) continue
          const d = P[a + 2] + v * (P[b + 2] - P[a + 2]) + w * (P[c + 2] - P[a + 2])
          const k = gy * nx + gx
          if (d > z[k]) z[k] = d
        }
      }
    }
  }
  // cells no vertex fell in (big triangles): the nearest filled neighbour's depth
  for (let pass = 0; pass < 6; pass++) {
    const next = z.slice()
    let left = 0
    for (let gy = 0; gy < ny; gy++) {
      for (let gx = 0; gx < nx; gx++) {
        const k = gy * nx + gx
        if (z[k] > -Infinity) continue
        let best = -Infinity
        for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
          const ax = gx + dx
          const ay = gy + dy
          if (ax >= 0 && ay >= 0 && ax < nx && ay < ny) best = Math.max(best, z[ay * nx + ax])
        }
        next[k] = best
        if (best === -Infinity) left++
      }
    }
    z.set(next)
    if (!left) break
  }
  // the shallowest skin depth within a cell's reach (a part must clear the skin a little to each side as well, and
  // beside the lips the cheek falls away fast)
  const front = (x, y) => {
    const gx = Math.floor((x - x0) / cell)
    const gy = Math.floor((y - y0) / cell)
    let best = Infinity
    for (let dy = -1; dy <= 1; dy++) {
      for (let dx = -1; dx <= 1; dx++) {
        const ax = gx + dx
        const ay = gy + dy
        if (ax >= 0 && ay >= 0 && ax < nx && ay < ny && z[ay * nx + ax] > -Infinity) best = Math.min(best, z[ay * nx + ax])
      }
    }
    return best === Infinity ? -Infinity : best
  }
  const floor = (x) => {
    const gx = Math.floor((x - x0) / cell)
    let best = -Infinity
    for (let dx = -1; dx <= 1; dx++) {
      const v = bottom[gx + dx]
      if (v !== undefined && v < Infinity) best = Math.max(best, v)
    }
    return best
  }
  return { front, floor, U }
}

// How far vertex i of `points` would have to go back to be `margin` behind the face's surface.
function needBack(points, i, field, margin) {
  const f = field.front(points[i * 3], points[i * 3 + 1])
  return f === -Infinity ? 0 : Math.max(0, points[i * 3 + 2] - (f - margin))
}

// Moves a row of teeth back by at least need(i) for each vertex i, the same on both sides and smoothly: the push is
// a + c·u² with u the distance from the middle (0 … 1 at the row's ends), so the front teeth stay as far forward as they
// can where the face curving back at the sides needs the back teeth further back, and the row keeps an even arch
// (pushing the whole row as one put the front teeth too far back; each tooth on its own made the row uneven).
// Teeth (part.group vertices each) move whole; a one-piece row moves vertex by vertex.
function pushBackEvenly(part, need, cx, U) {
  const p = part.points
  const n = p.length / 3
  let reach = 1e-9
  for (let i = 0; i < n; i++) reach = Math.max(reach, Math.abs(p[i * 3] - cx))
  const u2 = (i) => ((p[i * 3] - cx) / reach) ** 2
  const needs = []
  for (let i = 0; i < n; i++) {
    const d = need(i)
    if (d > 0) needs.push([u2(i), d])
  }
  if (!needs.length) return
  // the curve that pushes least overall: for each curvature c, the least a that meets every need
  let best = null
  for (let k = 0; k <= 40; k++) {
    const c = k * 0.01 * U
    let a = 0
    for (const [w, d] of needs) a = Math.max(a, d - c * w)
    const cost = a + c / 3 // the mean push along the row (u² averages 1/3)
    if (!best || cost < best.cost - 1e-12) best = { a, c, cost }
  }
  const push = (i) => best.a + best.c * u2(i)
  const group = part.group || 1
  for (let g = 0; g < n; g += group) {
    let back = 0
    for (let i = g; i < Math.min(n, g + group); i++) back = Math.max(back, push(i))
    if (back > 0) for (let i = g; i < Math.min(n, g + group); i++) p[i * 3 + 2] -= back
  }
}

// How far behind the face's surface the teeth and tongue are kept (the cavity: CAVITY_MARGIN).
const PART_MARGIN = 0.015
const CAVITY_MARGIN = 0.02

// Moves the parts back where they would come through the face's surface: the teeth evenly (see pushBackEvenly), the
// tongue as a whole, the cavity point by point (its rings kept in order front to back).
function fitInside(part, field, cx) {
  const { points } = part
  const n = points.length / 3
  const margin = (part.part === 'cavity' ? CAVITY_MARGIN : PART_MARGIN) * field.U
  const need = (i) => needBack(points, i, field, margin)
  if (part.part === 'cavity') {
    // its floor stays above the face's lower edge (else it hangs out under the jaw where nothing covers it)
    for (let i = 0; i < n; i++) {
      const f = field.floor(points[i * 3])
      if (f > -Infinity) points[i * 3 + 1] = Math.max(points[i * 3 + 1], f + 0.12 * field.U)
    }
    for (let i = 0; i < n; i++) points[i * 3 + 2] -= need(i)
    // each ring behind the one before it, and the back behind the last ring
    const S = part.ring
    const rings = Math.floor(n / S)
    for (let i = S; i < rings * S; i++) points[i * 3 + 2] = Math.min(points[i * 3 + 2], points[(i - S) * 3 + 2] - 0.005 * field.U)
    for (let i = rings * S; i < n; i++) {
      let z = Infinity
      for (let j = (rings - 1) * S; j < rings * S; j++) z = Math.min(z, points[j * 3 + 2])
      points[i * 3 + 2] = Math.min(points[i * 3 + 2], z - 0.005 * field.U)
    }
    return
  }
  if (part.part.startsWith('teeth')) return pushBackEvenly(part, need, cx, field.U)
  let back = 0
  for (let i = 0; i < n; i++) back = Math.max(back, need(i))
  if (back > 0) for (let i = 0; i < n; i++) points[i * 3 + 2] -= back
}

// Moves a row of teeth back (evenly, see pushBackEvenly) until it is behind the cavity's rim on its side (the bottom of the rim for
// the lower row, the top for the upper), so the cavity is round it and under it: in front of the rim, the lower
// teeth came through the lining of the lower lip and the chin as the jaw opened.
function behindRim(part, cavity, upper, U, cx) {
  const S = cavity.ring
  const c = cavity.points
  let yMid = 0
  for (let j = 0; j < S; j++) yMid += c[j * 3 + 1] / S
  const margin = 0
  const p = part.points
  const need = (i) => {
    const x = p[i * 3]
    let rim = Infinity
    for (let j = 0; j < S; j++) {
      const a = j * 3
      const b = ((j + 1) % S) * 3
      // only the rim's half on this row's side
      if (((c[a + 1] + c[b + 1]) / 2 > yMid) !== upper) continue
      const lo = Math.min(c[a], c[b])
      const hi = Math.max(c[a], c[b])
      if (x < lo || x > hi || hi - lo < 1e-9) continue
      const t = (x - c[a]) / (c[b] - c[a])
      rim = Math.min(rim, c[a + 2] + t * (c[b + 2] - c[a + 2]))
    }
    return rim < Infinity ? Math.max(0, p[i * 3 + 2] - (rim - margin)) : 0
  }
  pushBackEvenly(part, need, cx, U)
}

// Fitting moves the lower teeth back further than the tongue: its tip goes back behind them again, or it lay over them
// and showed as a pink strip along the lower lip.
function tongueBehindTeeth(tongue, teeth, F) {
  const frontOf = (p) => {
    let z = -Infinity
    for (let i = 0; i < p.length; i += 3) if (Math.abs(p[i] - F.cx) < 0.15 * F.mouthW) z = Math.max(z, p[i + 2])
    return z
  }
  const over = frontOf(tongue.points) - (frontOf(teeth.points) - 0.06 * F.U)
  if (over > 0) for (let i = 2; i < tongue.points.length; i += 3) tongue.points[i] -= over
}

// Shortens the tongue (front to back, keeping its tip) where pushing it back behind the lips took its root out through
// the back of the cavity.
function tongueInside(tongue, cavity, U) {
  const c = cavity.points
  let back = Infinity
  for (let i = 0; i < c.length / 3; i++) back = Math.min(back, c[i * 3 + 2])
  const limit = back + 0.2 * U // the back of the bag is round: the tongue lies above its deepest point
  const p = tongue.points
  let z0 = Infinity
  let z1 = -Infinity
  for (let i = 0; i < p.length / 3; i++) {
    z0 = Math.min(z0, p[i * 3 + 2])
    z1 = Math.max(z1, p[i * 3 + 2])
  }
  if (z0 >= limit || z1 <= limit) return
  const k = Math.max(0.4, (z1 - limit) / (z1 - z0))
  for (let i = 0; i < p.length / 3; i++) p[i * 3 + 2] = z1 - (z1 - p[i * 3 + 2]) * k
}

// The arch that suits the mouth: as wide as goes without its sides having to stand further back than its front teeth do
// (they would come through the cheeks or the lips' lining). A real arch runs well back into the head, so it is made
// deeper before it is made narrower: a short one had to be so narrow that a smile showed dark gaps beside the teeth.
// Pushing each tooth back on its own left one side stepped back.
function fitArch(F, m, field) {
  const margin = PART_MARGIN * field.U
  const spread = (upper, fit) => {
    const part = makeTeeth(F, m, upper, upper ? fit : lowerArch(fit))
    const n = part.points.length / 3
    let front = 0
    let all = 0
    for (let i = 0; i < n; i++) {
      const d = needBack(part.points, i, field, margin)
      all = Math.max(all, d)
      if (Math.abs(part.points[i * 3] - F.cx) < 0.15 * F.mouthW) front = Math.max(front, d)
    }
    return all - front
  }
  let best = null
  for (const wide of [1.16, 1.1, 1.05, 1, 0.94, 0.88, 0.82, 0.76, 0.7, 0.64]) {
    for (const deep of [1, 1.3, 1.6]) {
      const fit = { wide, deep }
      const s = Math.max(spread(true, fit), spread(false, fit))
      if (s <= 0.04 * field.U) return fit
      if (!best || s < best.s - 1e-9) best = { s, fit }
    }
  }
  return best.fit
}
// The lower row sits just inside the upper one.
const LOWER_ARCH = 0.95
const lowerArch = (fit) => ({ ...fit, wide: fit.wide * LOWER_ARCH })

// The cavity's walls go with the jaw no more than the skin next to them does, or its sides would come out through
// the cheeks as the mouth opens. skin: [{ points, index, jaw }] (face space, each vertex's jaw weight).
function matchSkinJaw(part, skin, U) {
  const cell = 0.08 * U
  const grid = new Map()
  const key = (x, y, z) => `${Math.floor(x / cell)},${Math.floor(y / cell)},${Math.floor(z / cell)}`
  for (const { points, jaw } of skin) {
    for (let i = 0; i < points.length / 3; i++) {
      const k = key(points[i * 3], points[i * 3 + 1], points[i * 3 + 2])
      let list = grid.get(k)
      if (!list) grid.set(k, (list = []))
      list.push(points[i * 3], points[i * 3 + 1], points[i * 3 + 2], jaw[i])
    }
  }
  const reach = 3 // cells
  const { points, jaw } = part
  for (let i = 0; i < points.length / 3; i++) {
    const x = points[i * 3]
    const y = points[i * 3 + 1]
    const z = points[i * 3 + 2]
    const gx = Math.floor(x / cell)
    const gy = Math.floor(y / cell)
    const gz = Math.floor(z / cell)
    let bd = Infinity
    let bw = 1
    for (let dx = -reach; dx <= reach; dx++) {
      for (let dy = -reach; dy <= reach; dy++) {
        for (let dz = -reach; dz <= reach; dz++) {
          const list = grid.get(`${gx + dx},${gy + dy},${gz + dz}`)
          if (!list) continue
          for (let k = 0; k < list.length; k += 4) {
            const d = (list[k] - x) ** 2 + (list[k + 1] - y) ** 2 + (list[k + 2] - z) ** 2
            if (d < bd) {
              bd = d
              bw = list[k + 3]
            }
          }
        }
      }
    }
    if (bd < Infinity) jaw[i] = Math.min(jaw[i], bw)
  }
}

// The parts, in face space: [{ part, points, index, jaw, colour }]. skin (optional): the face's own surface,
// [{ points, index, jaw }] in face space with its triangles and each vertex's jaw weight, so the parts stay behind it
// and the cavity covers its opening.
export function generateMouthParts(markers, rawMouth, skin = null) {
  const m = normalizeMouthSpec(rawMouth)
  if (!mouthPartsWanted(m)) return []
  const field = skin?.length ? faceFrontField(skin, markers) : null
  const F = mouthFrame(markers, m, skin?.length ? skinMouthOpening(skin, markers) : null, field)
  const out = []
  if (m.parts.cavity) out.push({ part: 'cavity', ...cavityPart(F), colour: m.colours.cavity })
  // both rows get the same arch, so they still meet; the user's width goes on top of the fitted one (fitting it again
  // would only undo a wider setting)
  const fitted = field ? fitArch(F, m, field) : ARCH_PLAIN
  const arch = { ...fitted, wide: fitted.wide * m.teethWidth }
  const teeth = (upper) => makeTeeth(F, m, upper, upper ? arch : lowerArch(arch))
  if (m.parts.teethUpper) out.push({ part: 'teethUpper', ...teeth(true), colour: m.colours.teeth })
  if (m.parts.teethLower) out.push({ part: 'teethLower', ...teeth(false), colour: m.colours.teeth })
  if (m.parts.tongue) out.push({ part: 'tongue', ...tonguePart(F, m), colour: m.colours.tongue })
  if (field) {
    for (const p of out) fitInside(p, field, F.cx)
    const cavity = out.find((p) => p.part === 'cavity')
    // (the upper teeth's roots go up behind the upper lip, where the skin covers them: only the lower row needs this)
    const lower = out.find((p) => p.part === 'teethLower')
    if (cavity && lower) behindRim(lower, cavity, false, field.U, F.cx)
    const tongue = out.find((p) => p.part === 'tongue')
    if (lower && tongue) tongueBehindTeeth(tongue, lower, F)
    if (cavity && tongue) tongueInside(tongue, cavity, field.U)
    if (cavity && skin.every((s) => s.jaw)) matchSkinJaw(cavity, skin, field.U)
  }
  // then the user's own setting moves them from there either way (forward, they can come through the lips: theirs
  // to judge)
  for (const p of out) {
    const back = p.part === 'teethUpper' ? m.teethBack : p.part === 'teethLower' ? m.lowerTeethBack : 0
    if (back) for (let i = 2; i < p.points.length; i += 3) p.points[i] -= 0.1 * back * F.U
  }
  return out
}

// ---- Opening joined lips ----
// Lips modelled as one surface (no cut between them) can only stretch. This finds the run of mesh edges closest to the
// lip line, from one mouth corner to the other, and gives the triangles below it their own copies of the vertices on
// it (the corners stay joined), so the lower lip can drop away from the upper one.
// points: face space; index: the triangle index. Returns { index (new), from: Int32Array (the vertex each new vertex
// copies), count } or null when no run of edges along the lips can be found.
export function cutLipLine(points, index, markers) {
  const n = points.length / 3
  const { U, cx, mouthY, mouthW } = faceMeasures(markers)
  const lipFront = Math.max(markers.lip_top[2], markers.lip_bottom[2])
  const L = markers.mouth_l
  const R = markers.mouth_r
  // the lip line: through both corners and the middle of the lips
  const lineY = (x) => {
    const [ax, ay] = x >= cx ? [L[0], L[1]] : [R[0], R[1]]
    const t = Math.min(1, Math.abs(x - cx) / Math.max(1e-9, Math.abs(ax - cx)))
    return mouthY + (ay - mouthY) * t * t
  }
  const inRegion = (i) => Math.abs(points[i * 3] - cx) <= mouthW / 2 + 0.15 * U &&
    Math.abs(points[i * 3 + 1] - mouthY) <= 0.35 * U && points[i * 3 + 2] > lipFront - 0.35 * U
  // vertices at the same spot are one node (UV seams)
  const node = new Int32Array(n).fill(-1)
  const weld = new Map()
  const members = []
  for (let i = 0; i < n; i++) {
    if (!inRegion(i)) continue
    const k = `${Math.round(points[i * 3] * 1e5)},${Math.round(points[i * 3 + 1] * 1e5)},${Math.round(points[i * 3 + 2] * 1e5)}`
    let g = weld.get(k)
    if (g === undefined) {
      g = members.length
      weld.set(k, g)
      members.push([])
    }
    node[i] = g
    members[g].push(i)
  }
  const count = members.length
  if (count < 4) return null
  const P = (g) => members[g][0]
  const adj = Array.from({ length: count }, () => new Map())
  for (let t = 0; t + 2 < index.length; t += 3) {
    for (let e = 0; e < 3; e++) {
      const A = node[index[t + e]]
      const B = node[index[t + ((e + 1) % 3)]]
      if (A < 0 || B < 0 || A === B) continue
      const a = P(A)
      const b = P(B)
      const len = Math.hypot(points[a * 3] - points[b * 3], points[a * 3 + 1] - points[b * 3 + 1], points[a * 3 + 2] - points[b * 3 + 2])
      const mx = (points[a * 3] + points[b * 3]) / 2
      const my = (points[a * 3 + 1] + points[b * 3 + 1]) / 2
      const mz = (points[a * 3 + 2] + points[b * 3 + 2]) / 2
      // cheap along the lip line on the front of the face; dear off it
      const cost = len * (1 + (60 * Math.abs(my - lineY(mx))) / U + (20 * Math.max(0, lipFront - mz)) / U)
      adj[A].set(B, cost)
      adj[B].set(A, cost)
    }
  }
  const nearest = (p) => {
    let best = -1
    let bd = Infinity
    for (let g = 0; g < count; g++) {
      const i = P(g)
      const d = (points[i * 3] - p[0]) ** 2 + (points[i * 3 + 1] - p[1]) ** 2 + (points[i * 3 + 2] - p[2]) ** 2
      if (d < bd) {
        bd = d
        best = g
      }
    }
    return best
  }
  const start = nearest(L)
  const end = nearest(R)
  if (start < 0 || end < 0 || start === end) return null
  // Dijkstra (the region is small: a plain scan for the next node is fast enough)
  const dist = new Float64Array(count).fill(Infinity)
  const prev = new Int32Array(count).fill(-1)
  const done = new Uint8Array(count)
  dist[start] = 0
  for (;;) {
    let g = -1
    let gd = Infinity
    for (let k = 0; k < count; k++) {
      if (!done[k] && dist[k] < gd) {
        gd = dist[k]
        g = k
      }
    }
    if (g < 0 || g === end) break
    done[g] = 1
    for (const [h, c] of adj[g]) {
      if (gd + c < dist[h]) {
        dist[h] = gd + c
        prev[h] = g
      }
    }
  }
  if (!Number.isFinite(dist[end])) return null
  const path = []
  for (let g = end; g >= 0; g = prev[g]) path.push(g)
  path.reverse() // from the left corner to the right
  if (path.length < 3) return null
  const onPath = new Map() // node → its place along the path (the corners left out: they stay joined)
  for (let k = 1; k < path.length - 1; k++) onPath.set(path[k], k)
  const pos = (g) => [points[P(g) * 3], points[P(g) * 3 + 1]]
  // which side of the path a triangle is on, from the path's direction at the vertex it touches
  const lower = (t, g) => {
    const k = onPath.get(g)
    const a = pos(path[k - 1])
    const b = pos(path[k + 1])
    const v = pos(g)
    let x = 0
    let y = 0
    for (let e = 0; e < 3; e++) {
      x += points[index[t + e] * 3] / 3
      y += points[index[t + e] * 3 + 1] / 3
    }
    const dx = b[0] - a[0]
    const dy = b[1] - a[1]
    return dx * (y - v[1]) - dy * (x - v[0]) > 0
  }
  const out = Uint32Array.from(index)
  const copyOf = new Map() // old vertex → its copy for the lower lip
  const from = []
  for (let t = 0; t + 2 < index.length; t += 3) {
    let touch = -1
    for (let e = 0; e < 3; e++) {
      const g = node[index[t + e]]
      if (g >= 0 && onPath.has(g)) {
        touch = g
        break
      }
    }
    if (touch < 0 || !lower(t, touch)) continue
    for (let e = 0; e < 3; e++) {
      const v = index[t + e]
      const g = node[v]
      if (g < 0 || !onPath.has(g)) continue
      let c = copyOf.get(v)
      if (c === undefined) {
        c = n + from.length
        copyOf.set(v, c)
        from.push(v)
      }
      out[t + e] = c
    }
  }
  if (!from.length) return null
  return { index: out, from: Int32Array.from(from), count: from.length }
}

// A copy of `geometry` with the cut applied: every attribute (and shape key) gets the new vertices.
export function geometryWithCut(geometry, cut) {
  const n = geometry.attributes.position.count
  const grow = (attr) => {
    const size = attr.itemSize
    const arr = new attr.array.constructor((n + cut.count) * size)
    const src = attr.array
    // interleaved or odd attributes: read through the accessor
    if (attr.isInterleavedBufferAttribute || src.length < n * size) {
      for (let i = 0; i < n; i++) for (let k = 0; k < size; k++) arr[i * size + k] = attr.getComponent(i, k)
    } else arr.set(src.subarray(0, n * size))
    for (let j = 0; j < cut.count; j++) {
      const v = cut.from[j]
      for (let k = 0; k < size; k++) arr[(n + j) * size + k] = arr[v * size + k]
    }
    const out = new THREE.BufferAttribute(arr, size, attr.normalized)
    out.name = attr.name
    return out
  }
  const g = new THREE.BufferGeometry()
  g.name = geometry.name
  for (const [name, attr] of Object.entries(geometry.attributes)) g.setAttribute(name, grow(attr))
  for (const [name, list] of Object.entries(geometry.morphAttributes)) g.morphAttributes[name] = list.map(grow)
  g.morphTargetsRelative = geometry.morphTargetsRelative
  const big = n + cut.count > 65535
  g.setIndex(new THREE.BufferAttribute(big ? cut.index : Uint16Array.from(cut.index), 1))
  for (const grp of geometry.groups) g.addGroup(grp.start, grp.count, grp.materialIndex)
  g.userData = { ...geometry.userData }
  g.computeBoundingBox()
  g.computeBoundingSphere()
  return g
}

const PART_NAMES = { cavity: 'Mouth inside', teethUpper: 'Upper teeth', teethLower: 'Lower teeth', tongue: 'Tongue' }

// Real meshes for the parts, skinned like the face mesh `face` (to `bone`, all of each vertex) so they follow the head,
// and placed beside it. `toFace` = world → face space. Call at the rest pose.
export function makeMouthMeshes(parts, { face, bone, toFace }) {
  const fromFace = toFace.clone().invert()
  const skinned = !!(face.isSkinnedMesh && face.skeleton && bone && face.skeleton.bones.includes(bone))
  // face space → the face mesh's geometry space (at rest), so the new mesh can share its place and skeleton
  face.updateMatrixWorld(true)
  // drawn at W · g (plain), or W · BI · S · B · g (skinned to one bone, S = bone world × bone inverse)
  let toGeo = face.matrixWorld.clone().invert().multiply(fromFace)
  if (skinned) {
    const bi = face.skeleton.bones.indexOf(bone)
    const S = bone.matrixWorld.clone().multiply(face.skeleton.boneInverses[bi])
    toGeo = face.bindMatrix.clone().invert().multiply(S.invert()).multiply(face.bindMatrixInverse.clone().invert()).multiply(toGeo)
  }
  // the face's place among the parts: under its parent, or (wrapped for Mesh mode, see meshedit.js) its pivot's
  const wrapped = !!face.parent?.userData?.meshEditPivot && !!face.parent.parent
  const host = wrapped ? face.parent.parent : face.parent
  face.updateMatrix()
  const hostLocal = wrapped ? (face.parent.updateMatrix(), face.parent.matrix.clone().multiply(face.matrix)) : face.matrix.clone()
  const meshes = []
  for (const p of parts) {
    const n = p.points.length / 3
    const geo = new THREE.BufferGeometry()
    const pos = new Float32Array(n * 3)
    const v = new THREE.Vector3()
    for (let i = 0; i < n; i++) {
      v.fromArray(p.points, i * 3).applyMatrix4(toGeo)
      v.toArray(pos, i * 3)
    }
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3))
    geo.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(n * 2), 2))
    geo.setIndex(new THREE.BufferAttribute(p.index, 1))
    geo.computeVertexNormals()
    const material = new THREE.MeshStandardMaterial({
      name: `${PART_NAMES[p.part]} (Face Rigger)`,
      color: new THREE.Color(p.colour),
      roughness: p.part === 'teethUpper' || p.part === 'teethLower' ? 0.35 : 0.7,
      side: p.part === 'cavity' ? THREE.DoubleSide : THREE.FrontSide,
    })
    let mesh
    if (skinned) {
      const bi = face.skeleton.bones.indexOf(bone)
      geo.setAttribute('skinIndex', new THREE.BufferAttribute(new Uint16Array(n * 4).map((_, k) => (k % 4 === 0 ? bi : 0)), 4))
      geo.setAttribute('skinWeight', new THREE.BufferAttribute(new Float32Array(n * 4).map((_, k) => (k % 4 === 0 ? 1 : 0)), 4))
      mesh = new THREE.SkinnedMesh(geo, material)
      mesh.bindMode = face.bindMode
      mesh.bind(face.skeleton, face.bindMatrix.clone())
    } else {
      mesh = new THREE.Mesh(geo, material)
    }
    mesh.name = `${PART_NAMES[p.part]} (Face Rigger)`
    // where the face is (so it shares its place and skeleton), next to the parts rather than inside the face's own
    // Mesh-mode pivot: in there it was taken out of the scene whenever the parts were unwrapped (a character switch)
    host.add(mesh)
    hostLocal.decompose(mesh.position, mesh.quaternion, mesh.scale)
    mesh.castShadow = false
    mesh.receiveShadow = true
    // never culled: a skinned mesh's bounds are worked out once, in whatever pose it is first drawn, and these parts
    // are small and move with the jaw (and the character): close up, stale bounds could hide them
    mesh.frustumCulled = false
    mesh.__faceRiggerMouth = p.part // not in userData: that is written into exported files
    mesh.__faceRiggerJaw = p.jaw
    mesh.updateMatrixWorld(true)
    meshes.push(mesh)
  }
  return meshes
}
