// ---------------------------------------------------------------------------
// Face Rigger maths: no three.js scene, no DOM — plain arrays in, plain arrays out.
//
// Everything here works in FACE SPACE: the character's own (root-local) space, turned so the face looks down +Z,
// +Y is up and +X is the character's LEFT (the glTF convention: a character facing +Z has its left hand at +X).
// Shape-key names follow Apple's ARKit blend shapes (jawOpen, eyeBlinkLeft …) so the generated keys work with
// the expression presets, with other tools and with face-capture data.
// ---------------------------------------------------------------------------

export const FACE_MARKERS = [
  { id: 'eye_l', label: 'Left eye (centre)', group: 'Left (+X)' },
  { id: 'lid_l', label: 'Left upper eyelid edge', group: 'Left (+X)' },
  { id: 'lidlow_l', label: 'Left lower eyelid edge', group: 'Left (+X)' },
  { id: 'corner_l', label: 'Left eye outer corner', group: 'Left (+X)' },
  { id: 'brow_l', label: 'Left eyebrow (middle)', group: 'Left (+X)' },
  { id: 'mouth_l', label: 'Left mouth corner', group: 'Left (+X)' },
  { id: 'eye_r', label: 'Right eye (centre)', group: 'Right (−X)' },
  { id: 'lid_r', label: 'Right upper eyelid edge', group: 'Right (−X)' },
  { id: 'lidlow_r', label: 'Right lower eyelid edge', group: 'Right (−X)' },
  { id: 'corner_r', label: 'Right eye outer corner', group: 'Right (−X)' },
  { id: 'brow_r', label: 'Right eyebrow (middle)', group: 'Right (−X)' },
  { id: 'mouth_r', label: 'Right mouth corner', group: 'Right (−X)' },
  { id: 'nose', label: 'Nose tip', group: 'Centre' },
  { id: 'lip_top', label: 'Upper lip (middle)', group: 'Centre' },
  { id: 'lip_bottom', label: 'Lower lip (middle)', group: 'Centre' },
  { id: 'chin', label: 'Chin', group: 'Centre' },
  { id: 'jaw', label: 'Jaw hinge (side view)', group: 'Centre' },
]
export const FACE_MARKER_IDS = FACE_MARKERS.map((m) => m.id)
const CENTRE_IDS = FACE_MARKERS.filter((m) => m.group === 'Centre').map((m) => m.id)

export function mirrorFaceId(id) {
  if (id.endsWith('_l')) return id.slice(0, -2) + '_r'
  if (id.endsWith('_r')) return id.slice(0, -2) + '_l'
  return null
}

// Fill in markers added in later versions (lower eyelid, eye corner) for layouts saved before them.
export function completeFaceMarkers(m) {
  if (!m?.eye_l || !m?.eye_r || !m?.lid_l || !m?.lid_r) return m
  const out = { ...m }
  const U = Math.abs(m.eye_l[0] - m.eye_r[0]) || 1
  for (const s of ['l', 'r']) {
    const c = m[`eye_${s}`]
    const ry = Math.max(0.05 * U, m[`lid_${s}`][1] - c[1])
    const sign = s === 'l' ? 1 : -1
    if (!out[`lidlow_${s}`]) out[`lidlow_${s}`] = [c[0], c[1] - 0.75 * ry, c[2]]
    if (!out[`corner_${s}`]) out[`corner_${s}`] = [c[0] + sign * Math.min(0.5 * U, Math.max(0.22 * U, 1.35 * ry)), c[1], c[2] - 0.05 * U]
  }
  return out
}

// ---- Shapes ----------------------------------------------------------------------------------------------
// `essential` marks the smaller set (fewer shape keys = less memory on big meshes).
export const FACE_SHAPES = [
  { name: 'jawOpen', label: 'Jaw open', essential: true },
  { name: 'jawForward', label: 'Jaw forward' },
  { name: 'jawLeft', label: 'Jaw left' },
  { name: 'jawRight', label: 'Jaw right' },
  { name: 'mouthSmileLeft', label: 'Smile (left)', essential: true },
  { name: 'mouthSmileRight', label: 'Smile (right)', essential: true },
  { name: 'mouthFrownLeft', label: 'Frown (left)', essential: true },
  { name: 'mouthFrownRight', label: 'Frown (right)', essential: true },
  { name: 'mouthStretchLeft', label: 'Mouth stretch (left)' },
  { name: 'mouthStretchRight', label: 'Mouth stretch (right)' },
  { name: 'mouthPucker', label: 'Pucker', essential: true },
  { name: 'mouthFunnel', label: 'Funnel (O shape)' },
  { name: 'mouthLeft', label: 'Mouth to the left' },
  { name: 'mouthRight', label: 'Mouth to the right' },
  { name: 'mouthUpperUpLeft', label: 'Upper lip up (left)' },
  { name: 'mouthUpperUpRight', label: 'Upper lip up (right)' },
  { name: 'mouthLowerDownLeft', label: 'Lower lip down (left)' },
  { name: 'mouthLowerDownRight', label: 'Lower lip down (right)' },
  { name: 'cheekPuff', label: 'Cheeks puffed' },
  { name: 'cheekSquintLeft', label: 'Cheek raise (left)' },
  { name: 'cheekSquintRight', label: 'Cheek raise (right)' },
  { name: 'browInnerUp', label: 'Inner brows up', essential: true },
  { name: 'browOuterUpLeft', label: 'Outer brow up (left)', essential: true },
  { name: 'browOuterUpRight', label: 'Outer brow up (right)', essential: true },
  { name: 'browDownLeft', label: 'Brow down (left)', essential: true },
  { name: 'browDownRight', label: 'Brow down (right)', essential: true },
  { name: 'eyeBlinkLeft', label: 'Blink (left)', essential: true },
  { name: 'eyeBlinkRight', label: 'Blink (right)', essential: true },
  { name: 'eyeWideLeft', label: 'Eye wide (left)', essential: true },
  { name: 'eyeWideRight', label: 'Eye wide (right)', essential: true },
  { name: 'eyeSquintLeft', label: 'Squint (left)', essential: true },
  { name: 'eyeSquintRight', label: 'Squint (right)', essential: true },
  { name: 'noseSneerLeft', label: 'Nose sneer (left)' },
  { name: 'noseSneerRight', label: 'Nose sneer (right)' },
]
export const FACE_SHAPE_NAMES = FACE_SHAPES.map((s) => s.name)
export const ESSENTIAL_SHAPE_NAMES = FACE_SHAPES.filter((s) => s.essential).map((s) => s.name)

export function shapeNamesForSet(set) {
  return set === 'essential' ? ESSENTIAL_SHAPE_NAMES : FACE_SHAPE_NAMES
}

// ---- small vector helpers ----------------------------------------------------------------------------------
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
const add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]]
const scale = (a, s) => [a[0] * s, a[1] * s, a[2] * s]
const len = (a) => Math.hypot(a[0], a[1], a[2])
const mid = (a, b) => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2]
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v))

export function smoothstep(e0, e1, x) {
  if (e0 === e1) return x < e0 ? 0 : 1
  const t = clamp((x - e0) / (e1 - e0), 0, 1)
  return t * t * (3 - 2 * t)
}
// 1 at the centre, easing to 0 at `r` (and beyond).
function falloff(d, r) {
  return 1 - smoothstep(0, r, d)
}

// ---- Derived measurements ----------------------------------------------------------------------------------
// Everything the deformers need, in units of U (the distance between the eyes), so a tiny anime head and a
// realistic one get the same relative movement.
export function faceMeasures(m) {
  const U = Math.max(1e-6, Math.abs(m.eye_l[0] - m.eye_r[0]) || len(sub(m.eye_l, m.eye_r)))
  const cx = (m.eye_l[0] + m.eye_r[0] + m.mouth_l[0] + m.mouth_r[0]) / 4
  const eyeY = (m.eye_l[1] + m.eye_r[1]) / 2
  const mouthY = (m.lip_top[1] + m.lip_bottom[1]) / 2
  const mouthW = Math.max(0.2 * U, Math.abs(m.mouth_l[0] - m.mouth_r[0]))
  const lipGap = Math.max(0.02 * U, m.lip_top[1] - m.lip_bottom[1])
  const mouthC = [cx, mouthY, Math.max(m.lip_top[2], m.lip_bottom[2])]
  // The eye opening: up to the upper lid edge, down to the lower lid edge, out to the corner (and as far the other way).
  // Rigs saved before the lower-lid and corner markers existed estimate those two.
  const eye = (s) => {
    const centre = m[`eye_${s}`]
    const lid = m[`lid_${s}`]
    const low = m[`lidlow_${s}`]
    const corner = m[`corner_${s}`]
    const ry = clamp(lid[1] - centre[1], 0.05 * U, 0.7 * U) // upper half-height
    const ryLow = low ? clamp(centre[1] - low[1], 0.03 * U, 0.7 * U) : 0.75 * ry // lower half-height
    const rx = corner ? clamp(Math.abs(corner[0] - centre[0]), 0.12 * U, 0.75 * U) : clamp(1.35 * ry, 0.22 * U, 0.5 * U) // half-width
    const r = Math.max(rx, ry, ryLow) * 1.25 // the eyeball's radius
    return { centre, lid, rx, ry, ryLow, r, ball: [centre[0], centre[1], centre[2] - r] }
  }
  return { U, cx, eyeY, mouthY, mouthW, lipGap, mouthC, eyes: { l: eye('l'), r: eye('r') } }
}

// ---- Validation ------------------------------------------------------------------------------------------------
export function validateFaceMarkers(m) {
  const problems = []
  if (!m) return ['No markers yet.']
  for (const id of FACE_MARKER_IDS) {
    const p = m[id]
    if (!Array.isArray(p) || p.length !== 3 || !p.every(Number.isFinite)) problems.push(`The ${labelOf(id)} marker is missing.`)
  }
  if (problems.length) return problems
  if (!(m.eye_l[0] > m.eye_r[0])) problems.push('The left eye should be on the +X side of the right eye (swap them, or change Facing).')
  if (!(m.mouth_l[0] > m.mouth_r[0])) problems.push('The left mouth corner should be on the +X side of the right one.')
  const eyeY = (m.eye_l[1] + m.eye_r[1]) / 2
  for (const s of ['l', 'r']) {
    if (!(m[`lid_${s}`][1] > m[`eye_${s}`][1])) problems.push(`The ${s === 'l' ? 'left' : 'right'} eyelid marker should sit above its eye.`)
    if (!(m[`brow_${s}`][1] > m[`eye_${s}`][1])) problems.push(`The ${s === 'l' ? 'left' : 'right'} eyebrow should sit above its eye.`)
    if (!(m[`lidlow_${s}`][1] < m[`eye_${s}`][1])) problems.push(`The ${s === 'l' ? 'left' : 'right'} lower eyelid marker should sit below its eye.`)
    if (!((m[`corner_${s}`][0] - m[`eye_${s}`][0]) * (s === 'l' ? 1 : -1) > 0)) problems.push(`The ${s === 'l' ? 'left' : 'right'} eye corner should be on the outer side of its eye.`)
  }
  if (!(m.nose[1] < eyeY)) problems.push('The nose tip should be below the eyes.')
  if (!(m.lip_top[1] > m.lip_bottom[1])) problems.push('The upper lip marker should be above the lower lip marker.')
  if (!(m.lip_top[1] < m.nose[1])) problems.push('The mouth should be below the nose tip.')
  if (!(m.chin[1] < m.lip_bottom[1])) problems.push('The chin should be below the lower lip.')
  if (!(m.jaw[2] < Math.min(m.lip_bottom[2], m.chin[2]))) problems.push('The jaw hinge should sit behind the mouth and chin (move it back in the side view).')
  return problems
}

function labelOf(id) {
  return (FACE_MARKERS.find((m) => m.id === id)?.label || id).toLowerCase()
}

// ---- Mirroring -----------------------------------------------------------------------------------------------
export function mirrorFacePoint(p, axisX) {
  return [2 * axisX - p[0], p[1], p[2]]
}

// Centre markers on the middle line, right side copied from the left.
export function enforceFaceMirror(m, axisX) {
  const out = { ...m }
  for (const id of CENTRE_IDS) out[id] = [axisX, m[id][1], m[id][2]]
  for (const id of FACE_MARKER_IDS) {
    if (id.endsWith('_l')) out[mirrorFaceId(id)] = mirrorFacePoint(m[id], axisX)
  }
  return out
}

// Move one marker (front view sets x,y; side view sets z,y). With mirror on, its partner follows and centre markers
// stay on the middle line.
export function moveFaceMarker(m, id, to, { mirror = false, axisX = 0 } = {}) {
  const p = [...m[id]]
  if (to.x !== undefined) p[0] = to.x
  if (to.y !== undefined) p[1] = to.y
  if (to.z !== undefined) p[2] = to.z
  const out = { ...m, [id]: p }
  if (mirror) {
    if (CENTRE_IDS.includes(id)) out[id] = [axisX, p[1], p[2]]
    const other = mirrorFaceId(id)
    if (other) out[other] = mirrorFacePoint(out[id], axisX)
  }
  return out
}

// ---- Placement --------------------------------------------------------------------------------------------------
// Proportion guess from a box around the head: used when the mesh can't be read, and as the starting point
// for detection.
export function guessFaceMarkers(box) {
  const [x0, y0, z0] = box.min
  const [x1, y1, z1] = box.max
  const W = x1 - x0
  const H = y1 - y0
  const D = z1 - z0
  const cx = (x0 + x1) / 2
  const front = z1
  const y = (f) => y0 + f * H
  const z = (f) => front - f * D
  const m = {
    eye_l: [cx + 0.2 * W, y(0.5), z(0.12)],
    lid_l: [cx + 0.2 * W, y(0.535), z(0.1)],
    lidlow_l: [cx + 0.2 * W, y(0.475), z(0.1)],
    corner_l: [cx + 0.29 * W, y(0.5), z(0.16)],
    brow_l: [cx + 0.21 * W, y(0.6), z(0.08)],
    mouth_l: [cx + 0.13 * W, y(0.22), z(0.12)],
    nose: [cx, y(0.36), z(0)],
    lip_top: [cx, y(0.245), z(0.06)],
    lip_bottom: [cx, y(0.195), z(0.07)],
    chin: [cx, y(0.1), z(0.1)],
    jaw: [cx, y(0.33), z(0.62)],
  }
  return enforceFaceMirror({ ...m, eye_r: m.eye_l, lid_r: m.lid_l, lidlow_r: m.lidlow_l, corner_r: m.corner_l, brow_r: m.brow_l, mouth_r: m.mouth_l }, cx)
}

// Bounding box of an n*3 point array (optionally only the points `keep` says yes to).
export function boxOfPoints(points, keep = null) {
  const min = [Infinity, Infinity, Infinity]
  const max = [-Infinity, -Infinity, -Infinity]
  for (let i = 0; i < points.length / 3; i++) {
    if (keep && !keep(i)) continue
    for (let k = 0; k < 3; k++) {
      const v = points[i * 3 + k]
      if (v < min[k]) min[k] = v
      if (v > max[k]) max[k] = v
    }
  }
  return { min, max }
}

// Read the markers off the face itself. `points` is the face mesh(es) in face space; `headBox` (optional) bounds the
// head, e.g. the vertices skinned to the head bone. Returns { markers, axisX, notes, box }.
export function detectFaceMarkers(points, { headBox = null } = {}) {
  const notes = []
  const n = points.length / 3
  if (n < 30) throw new Error('Not enough vertices to find a face.')
  const box = headBox || boxOfPoints(points)
  const inBox = (i) =>
    points[i * 3] >= box.min[0] && points[i * 3] <= box.max[0] &&
    points[i * 3 + 1] >= box.min[1] && points[i * 3 + 1] <= box.max[1] &&
    points[i * 3 + 2] >= box.min[2] && points[i * 3 + 2] <= box.max[2]
  const W = box.max[0] - box.min[0]
  const H = box.max[1] - box.min[1]
  const D = Math.max(1e-6, box.max[2] - box.min[2])

  // Middle line: the average x of the head is a good estimate for a symmetric face.
  let sx = 0
  let cnt = 0
  for (let i = 0; i < n; i++) if (inBox(i)) { sx += points[i * 3]; cnt++ }
  const axisX = cnt ? sx / cnt : (box.min[0] + box.max[0]) / 2

  // Front profile along the middle line: furthest-forward z in each height slice.
  const SL = 90
  const prof = new Array(SL).fill(-Infinity)
  const band = Math.max(0.035 * W, 1e-6)
  for (let i = 0; i < n; i++) {
    if (!inBox(i)) continue
    if (Math.abs(points[i * 3] - axisX) > band) continue
    const s = Math.min(SL - 1, Math.floor(((points[i * 3 + 1] - box.min[1]) / Math.max(H, 1e-9)) * SL))
    if (points[i * 3 + 2] > prof[s]) prof[s] = points[i * 3 + 2]
  }
  const ys = (s) => box.min[1] + ((s + 0.5) / SL) * H

  // Nose: most forward slice in the middle 20–75% of the head's height.
  let noseS = -1
  for (let s = Math.floor(SL * 0.2); s < Math.floor(SL * 0.75); s++) if (prof[s] > -Infinity && (noseS < 0 || prof[s] > prof[noseS])) noseS = s
  const guess = guessFaceMarkers(box)
  if (noseS < 0) {
    notes.push('could not find the nose; markers placed from proportions')
    return { markers: enforceFaceMirror(guess, axisX), axisX, notes, box }
  }
  const nose = [axisX, ys(noseS), prof[noseS]]

  // Chin: walking down from the nose, the last slice before the profile falls well back (under the chin).
  let chinS = -1
  for (let s = noseS - 2; s >= 0; s--) {
    if (prof[s] === -Infinity) continue
    if (prof[s] < nose[2] - 0.42 * D) break
    chinS = s
  }
  let L = chinS >= 0 ? nose[1] - ys(chinS) : 0
  if (!(L > 0.12 * H) || L > 0.7 * H) {
    L = Math.max(0.15 * H, nose[1] - guess.chin[1])
    notes.push('chin estimated from proportions')
  }
  const chinY = nose[1] - L

  // Proportions from the nose-to-chin length L (eye line ≈ 0.85 L above the nose tip).
  const eyeY = nose[1] + 0.8 * L
  const mouthY = nose[1] - 0.36 * L
  const halfEyes = clamp(0.21 * W, 0.12 * W, 0.3 * W)

  // Sample the front surface: furthest-forward point near (x, y).
  const surfaceZ = (x, y, r) => {
    let best = -Infinity
    for (let i = 0; i < n; i++) {
      if (!inBox(i)) continue
      if (Math.abs(points[i * 3] - x) > r || Math.abs(points[i * 3 + 1] - y) > r) continue
      if (points[i * 3 + 2] > best) best = points[i * 3 + 2]
    }
    return best
  }
  const snap = (x, y, back = 0) => {
    const z = surfaceZ(x, y, 0.04 * W)
    return [x, y, (Number.isFinite(z) ? z : nose[2] - 0.15 * D) - back]
  }

  // Refine each eye: the eye socket / opening is a dip (or a hole) in the front surface.
  const refineEye = (x0, y0) => {
    const G = 16
    const rx = 0.13 * W
    const ry = 0.1 * W
    const cell = new Array(G * G).fill(-Infinity)
    for (let i = 0; i < n; i++) {
      if (!inBox(i)) continue
      const gx = Math.floor(((points[i * 3] - (x0 - rx)) / (2 * rx)) * G)
      const gy = Math.floor(((points[i * 3 + 1] - (y0 - ry)) / (2 * ry)) * G)
      if (gx < 0 || gy < 0 || gx >= G || gy >= G) continue
      const k = gy * G + gx
      if (points[i * 3 + 2] > cell[k]) cell[k] = points[i * 3 + 2]
    }
    const filled = cell.filter((z) => z > -Infinity).sort((a, b) => a - b)
    if (filled.length < G * G * 0.3) return null
    const high = filled[Math.floor(filled.length * 0.8)]
    const dip = 0.05 * D
    let wx = 0
    let wy = 0
    let wt = 0
    for (let gy = 1; gy < G - 1; gy++) {
      for (let gx = 1; gx < G - 1; gx++) {
        const z = cell[gy * G + gx]
        const depth = z === -Infinity ? 2 * dip : high - z
        if (depth < dip) continue
        wx += (gx + 0.5) * depth
        wy += (gy + 0.5) * depth
        wt += depth
      }
    }
    if (wt <= 0) return null
    const ex = x0 - rx + (wx / wt / G) * 2 * rx
    const ey = y0 - ry + (wy / wt / G) * 2 * ry
    // the lid edge: walk up from the centre until the surface is back near the face
    let lidY = ey + 0.06 * W
    for (let gy = Math.floor(((ey - (y0 - ry)) / (2 * ry)) * G); gy < G; gy++) {
      const gx = Math.floor(((ex - (x0 - rx)) / (2 * rx)) * G)
      const z = gx >= 0 && gx < G ? cell[gy * G + gx] : -Infinity
      if (z > -Infinity && high - z < dip * 0.6) {
        lidY = y0 - ry + (gy / G) * 2 * ry
        break
      }
    }
    return { x: ex, y: ey, lidY }
  }
  let eyeL = { x: axisX + halfEyes, y: eyeY, lidY: eyeY + 0.07 * W }
  const found = refineEye(eyeL.x, eyeL.y)
  if (found && Math.abs(found.x - axisX) > 0.08 * W && Math.abs(found.y - eyeY) < 0.12 * W) eyeL = found
  else notes.push('eyes placed from proportions')
  const hy = Math.max(0.03 * W, Math.min(0.12 * W, eyeL.lidY - eyeL.y))

  const ex = Math.abs(eyeL.x - axisX)
  const m = {
    eye_l: snap(axisX + ex, eyeL.y),
    lid_l: snap(axisX + ex, eyeL.y + hy),
    lidlow_l: snap(axisX + ex, eyeL.y - 0.75 * hy),
    corner_l: snap(axisX + ex + Math.min(0.5 * ex, Math.max(1.35 * hy, 0.06 * W)), eyeL.y),
    brow_l: snap(axisX + ex * 1.05, eyeL.y + Math.max(2.4 * hy, 0.22 * L)),
    mouth_l: snap(axisX + Math.max(0.55 * ex, 0.12 * W), mouthY, 0.02 * D),
    nose,
    lip_top: snap(axisX, mouthY + 0.1 * L),
    lip_bottom: snap(axisX, mouthY - 0.1 * L),
    chin: snap(axisX, chinY + 0.08 * L),
    jaw: [axisX, nose[1] - 0.05 * L, nose[2] - 0.62 * D],
  }
  m.eye_r = m.eye_l
  m.lid_r = m.lid_l
  m.lidlow_r = m.lidlow_l
  m.corner_r = m.corner_l
  m.brow_r = m.brow_l
  m.mouth_r = m.mouth_l
  return { markers: enforceFaceMirror(m, axisX), axisX, notes, box }
}

// ---- Deformers -----------------------------------------------------------------------------------------------------
// computeFaceShapes(points, markers, opts) → { [shapeName]: Float32Array(n*3) } of face-space offsets. Shapes that
// move nothing are left out. opts.shapes limits which are built; opts.strength scales every movement.

function rotateAboutX(p, pivot, angle) {
  const y = p[1] - pivot[1]
  const z = p[2] - pivot[2]
  const c = Math.cos(angle)
  const s = Math.sin(angle)
  return [p[0], pivot[1] + y * c - z * s, pivot[2] + y * s + z * c]
}

// ---- Which side of the mouth a vertex is on, by the mesh's own connections ------------------------------------
// Lips that touch are usually two rows of vertices at the SAME spots, not joined to each other. Splitting by height
// gives both rows half the jaw, so they move together and the mouth never opens. Instead, walk the mesh from seeds
// above the mouth and below it: a vertex belongs to whichever it is closer to ALONG THE SURFACE, so the upper lip's
// row and the lower lip's row (right on top of each other, but not connected) land on opposite sides.
// Returns { lower: Float32Array (0 = upper side … 1 = lower side, -1 = not decided here), sealed } or null.
export function mouthSideField(points, index, markers, M = faceMeasures(markers)) {
  const n = points.length / 3
  const { U, cx, mouthY, mouthW, lipGap } = M
  const top = markers.nose[1]
  const bottom = markers.chin[1] - 0.1 * U
  const reach = mouthW / 2 + 0.5 * U
  const inRegion = (i) => {
    const y = points[i * 3 + 1]
    return y <= top && y >= bottom && Math.abs(points[i * 3] - cx) <= reach
  }
  const seamHalf = 0.45 * lipGap + 0.02 * U
  const inSeam = (i) => Math.abs(points[i * 3 + 1] - mouthY) <= seamHalf && Math.abs(points[i * 3] - cx) <= mouthW / 2 + 0.05 * U

  // Nodes: region vertices, welded by position (so UV seams stay joined) except along the lip seam.
  const node = new Int32Array(n).fill(-1)
  const weld = new Map()
  let count = 0
  for (let i = 0; i < n; i++) {
    if (!inRegion(i)) continue
    if (inSeam(i)) {
      node[i] = count++
      continue
    }
    const k = `${Math.round(points[i * 3] * 1e5)},${Math.round(points[i * 3 + 1] * 1e5)},${Math.round(points[i * 3 + 2] * 1e5)}`
    let g = weld.get(k)
    if (g === undefined) {
      g = count++
      weld.set(k, g)
    }
    node[i] = g
  }
  if (count < 8) return null
  const pos = new Float64Array(count * 3)
  for (let i = 0; i < n; i++) if (node[i] >= 0) for (let k = 0; k < 3; k++) pos[node[i] * 3 + k] = points[i * 3 + k]
  const adj = Array.from({ length: count }, () => [])
  const link = (a, b) => {
    const A = node[a]
    const B = node[b]
    if (A < 0 || B < 0 || A === B) return
    const d = Math.hypot(pos[A * 3] - pos[B * 3], pos[A * 3 + 1] - pos[B * 3 + 1], pos[A * 3 + 2] - pos[B * 3 + 2])
    adj[A].push(B, d)
    adj[B].push(A, d)
  }
  const tris = Math.floor((index ? index.length : n) / 3)
  for (let t = 0; t < tris; t++) {
    const a = index ? index[t * 3] : t * 3
    const b = index ? index[t * 3 + 1] : t * 3 + 1
    const c = index ? index[t * 3 + 2] : t * 3 + 2
    link(a, b)
    link(b, c)
    link(c, a)
  }
  const seeds = (test) => {
    const out = []
    for (let g = 0; g < count; g++) if (Math.abs(pos[g * 3] - cx) <= mouthW / 2 && test(pos[g * 3 + 1])) out.push(g)
    return out
  }
  const up = seeds((y) => y >= markers.lip_top[1] + 0.5 * lipGap)
  const down = seeds((y) => y <= markers.lip_bottom[1] - 0.5 * lipGap)
  if (!up.length || !down.length) return null
  const dist = (start) => {
    const d = new Float64Array(count).fill(Infinity)
    // binary heap of [distance, node]
    const heap = []
    const push = (dd, g) => {
      heap.push([dd, g])
      let i = heap.length - 1
      while (i > 0) {
        const p = (i - 1) >> 1
        if (heap[p][0] <= heap[i][0]) break
        ;[heap[p], heap[i]] = [heap[i], heap[p]]
        i = p
      }
    }
    const pop = () => {
      const topItem = heap[0]
      const last = heap.pop()
      if (heap.length) {
        heap[0] = last
        let i = 0
        for (;;) {
          const l = i * 2 + 1
          const r = l + 1
          let m = i
          if (l < heap.length && heap[l][0] < heap[m][0]) m = l
          if (r < heap.length && heap[r][0] < heap[m][0]) m = r
          if (m === i) break
          ;[heap[m], heap[i]] = [heap[i], heap[m]]
          i = m
        }
      }
      return topItem
    }
    for (const g of start) {
      d[g] = 0
      push(0, g)
    }
    while (heap.length) {
      const [dd, g] = pop()
      if (dd > d[g]) continue
      const list = adj[g]
      for (let k = 0; k < list.length; k += 2) {
        const nd = dd + list[k + 1]
        if (nd < d[list[k]]) {
          d[list[k]] = nd
          push(nd, list[k])
        }
      }
    }
    return d
  }
  const dU = dist(up)
  const dL = dist(down)
  const lower = new Float32Array(n).fill(-1)
  let seamCount = 0
  let blurry = 0
  for (let i = 0; i < n; i++) {
    const g = node[i]
    if (g < 0) continue
    const a = dU[g]
    const b = dL[g]
    let v
    if (Number.isFinite(a) && Number.isFinite(b)) v = smoothstep(0.35, 0.65, a / Math.max(1e-12, a + b))
    else if (Number.isFinite(a)) v = 0
    else if (Number.isFinite(b)) v = 1
    else continue
    lower[i] = v
    if (inSeam(i) && Math.abs(points[i * 3] - cx) < mouthW / 4) {
      seamCount++
      if (v > 0.2 && v < 0.8) blurry++
    }
  }
  // A cut mouth leaves almost nothing half-way between the sides along the lip line; a joined one leaves a whole row.
  return { lower, sealed: seamCount > 0 && blurry / seamCount > 0.2 }
}

// ---- Teeth, tongue and other pieces inside the mouth --------------------------------------------------------------
// Separate pieces of mesh (islands) that sit wholly behind the lips, in the mouth area. Each one moves as ONE piece:
// the lower ones (lower teeth, tongue) follow the jaw rigidly, the upper ones stay; no other shape bends them.
// Returns Int8Array per vertex: -1 = not an inner part, 0 = upper part, 1 = lower part (or null when there are none).
const JAW_SHAPES = new Set(['jawOpen', 'jawForward', 'jawLeft', 'jawRight'])

export function innerMouthParts(points, index, markers, M = faceMeasures(markers)) {
  const n = points.length / 3
  const { U, cx, mouthY, mouthW } = M
  const group = new Int32Array(n)
  const weld = new Map()
  let groups = 0
  for (let i = 0; i < n; i++) {
    const k = `${Math.round(points[i * 3] * 1e5)},${Math.round(points[i * 3 + 1] * 1e5)},${Math.round(points[i * 3 + 2] * 1e5)}`
    let g = weld.get(k)
    if (g === undefined) {
      g = groups++
      weld.set(k, g)
    }
    group[i] = g
  }
  const parent = new Int32Array(groups)
  for (let g = 0; g < groups; g++) parent[g] = g
  const find = (g) => {
    while (parent[g] !== g) {
      parent[g] = parent[parent[g]]
      g = parent[g]
    }
    return g
  }
  const join = (a, b) => {
    const ra = find(group[a])
    const rb = find(group[b])
    if (ra !== rb) parent[ra] = rb
  }
  const tris = Math.floor((index ? index.length : n) / 3)
  for (let t = 0; t < tris; t++) {
    const a = index ? index[t * 3] : t * 3
    const b = index ? index[t * 3 + 1] : t * 3 + 1
    const c = index ? index[t * 3 + 2] : t * 3 + 2
    join(a, b)
    join(b, c)
  }
  const reach = 0.9 * mouthW + 0.25 * U
  const front = Math.min(markers.lip_top[2], markers.lip_bottom[2]) - 0.01 * U
  const islands = new Map() // root → { inside, sumY, count }
  for (let i = 0; i < n; i++) {
    const r = find(group[i])
    let isl = islands.get(r)
    if (!isl) islands.set(r, (isl = { inside: true, sumY: 0, count: 0 }))
    const x = points[i * 3]
    const y = points[i * 3 + 1]
    const z = points[i * 3 + 2]
    if (isl.inside && (Math.abs(x - cx) > reach || y > markers.nose[1] || y < markers.chin[1] - 0.1 * U || z > front)) isl.inside = false
    isl.sumY += y
    isl.count++
  }
  let any = false
  const out = new Int8Array(n).fill(-1)
  for (let i = 0; i < n; i++) {
    const isl = islands.get(find(group[i]))
    if (!isl.inside) continue
    out[i] = isl.sumY / isl.count < mouthY ? 1 : 0
    any = true
  }
  return any ? out : null
}

// computeFaceShapes(points, markers, opts):
//   opts.index     the mesh's triangle index (0, 1, 2 … for a non-indexed mesh). Lets the jaw tell touching lips apart
//                  and find teeth / tongue (see mouthSideField, innerMouthParts); without it, height alone is used
//   opts.info      an object that is given { sealedMouth } when the lips turn out to be one joined surface
export function computeFaceShapes(points, markers, { shapes = FACE_SHAPE_NAMES, strength = 1, index = null, info = null } = {}) {
  const n = points.length / 3
  const M = faceMeasures(markers)
  const { U, cx, mouthY, mouthW, lipGap, mouthC } = M
  const want = new Set(shapes)
  const out = {}
  const P = (i) => [points[i * 3], points[i * 3 + 1], points[i * 3 + 2]]

  // Builds one shape from a per-vertex function returning an offset (or null).
  const inner = index && want.size ? innerMouthParts(points, index, markers, M) : null
  if (info) info.innerParts = inner ? inner.reduce((c, v) => c + (v >= 0 ? 1 : 0), 0) : 0
  // `exact` shapes (a blink closes the eye exactly) are not scaled by strength.
  const build = (name, fn, exact = false) => {
    if (!want.has(name)) return
    const d = new Float32Array(n * 3)
    let moved = false
    const k = exact ? 1 : strength
    const onlyJaw = !JAW_SHAPES.has(name)
    for (let i = 0; i < n; i++) {
      if (inner && onlyJaw && inner[i] >= 0) continue // teeth / tongue: only the jaw moves them
      const o = fn(P(i), i)
      if (!o) continue
      const ox = o[0] * k
      const oy = o[1] * k
      const oz = o[2] * k
      if (Math.abs(ox) + Math.abs(oy) + Math.abs(oz) < 1e-9) continue
      d[i * 3] = ox
      d[i * 3 + 1] = oy
      d[i * 3 + 2] = oz
      moved = true
    }
    if (moved) out[name] = d
  }

  // ---- shared weights ----
  const lateral = (p) => Math.abs(p[0] - cx)
  const faceSide = (p) => 1 - smoothstep(1.0 * U, 1.45 * U, lateral(p))
  // The lower jaw: everything below the lip line, the split softening out across the cheeks, fading down the neck.
  // Mesh connections are only used when the triangle index is given (a non-indexed mesh passes 0, 1, 2 …).
  const needsSides = !!index && ['jawOpen', 'jawForward', 'jawLeft', 'jawRight', 'mouthFunnel', 'mouthUpperUpLeft', 'mouthUpperUpRight', 'mouthLowerDownLeft', 'mouthLowerDownRight']
    .some((s) => want.has(s))
  const sides = needsSides ? mouthSideField(points, index, markers, M) : null
  if (info) info.sealedMouth = !!sides?.sealed
  // 0 = upper side of the mouth, 1 = lower side. By the mesh's connections across the mouth, by height out on the cheeks.
  const lowerSide = (p, i) => {
    const dx = Math.max(0, lateral(p) - mouthW / 2)
    const b = Math.max(0.18 * lipGap, 0.012 * U) + dx * 0.7
    const centre = mouthY - dx * 0.45
    const spatial = 1 - smoothstep(centre - b, centre + b, p[1])
    const topo = sides ? sides.lower[i] : -1
    if (topo < 0) return spatial
    const m = 1 - smoothstep(mouthW / 2, mouthW / 2 + 0.3 * U, lateral(p))
    return spatial + (topo - spatial) * m
  }
  const jawWeight = (p, i) => {
    if (inner && inner[i] >= 0) return inner[i] // a lower tooth row / tongue moves with the jaw as one piece
    const wv = lowerSide(p, i)
    const below = markers.chin[1] - p[1]
    const wn = 1 - smoothstep(0.1 * U, 0.75 * U, below)
    const wz = smoothstep(markers.jaw[2] - 0.1 * U, markers.jaw[2] + 0.35 * U, p[2])
    return wv * wn * wz * faceSide(p)
  }
  // Mouth area weight (ellipse round the lips).
  const mouthArea = (p, sx = 0.85, sy = 0.6) => {
    const ex = (p[0] - cx) / (sx * mouthW + 0.15 * U)
    const ey = (p[1] - mouthY) / (sy * mouthW + 0.15 * U)
    const ez = Math.max(0, mouthC[2] - p[2]) / (0.6 * U)
    return falloff(Math.hypot(ex, ey, ez), 1)
  }
  const sideOf = (s) => (s === 'l' ? 1 : -1)
  // Keeps a one-sided shape off the other half of the face (soft across the middle).
  const half = (p, s, soft = 0.12) => smoothstep(-soft * U, soft * U, (p[0] - cx) * sideOf(s))
  const corner = (s) => markers[`mouth_${s}`]

  // ---- jaw ----
  const jawAngle = 0.45 // ≈ 26° at full strength
  build('jawOpen', (p, i) => {
    const w = jawWeight(p, i)
    if (w <= 0) return null
    return scale(sub(rotateAboutX(p, markers.jaw, jawAngle), p), w)
  })
  build('jawForward', (p, i) => { const w = jawWeight(p, i); return w > 0 ? [0, 0, 0.12 * U * w] : null })
  build('jawLeft', (p, i) => { const w = jawWeight(p, i); return w > 0 ? [0.14 * U * w, 0, 0] : null })
  build('jawRight', (p, i) => { const w = jawWeight(p, i); return w > 0 ? [-0.14 * U * w, 0, 0] : null })

  // ---- mouth corners ----
  const cornerWeight = (p, s, r = 0.5) => falloff(len(sub(p, corner(s))), r * U + 0.25 * mouthW) * half(p, s, 0.05 + mouthW / U / 6)
  for (const s of ['l', 'r']) {
    const S = s === 'l' ? 'Left' : 'Right'
    const sg = sideOf(s)
    const cheek = add(corner(s), [sg * 0.18 * U, 0.38 * U, 0])
    build(`mouthSmile${S}`, (p) => {
      const w = cornerWeight(p, s)
      const wc = falloff(len(sub(p, cheek)), 0.55 * U) * half(p, s)
      if (w <= 0 && wc <= 0) return null
      return [sg * 0.08 * U * w + sg * 0.02 * U * wc, 0.17 * U * w + 0.06 * U * wc, -0.05 * U * w + 0.03 * U * wc]
    })
    build(`mouthFrown${S}`, (p) => {
      const w = cornerWeight(p, s)
      return w > 0 ? [sg * 0.02 * U * w, -0.13 * U * w, -0.01 * U * w] : null
    })
    build(`mouthStretch${S}`, (p) => {
      const w = cornerWeight(p, s, 0.55)
      return w > 0 ? [sg * 0.12 * U * w, -0.05 * U * w, -0.03 * U * w] : null
    })
    // Lip raise / lower on one side: only the lip on that side of the split.
    build(`mouthUpperUp${S}`, (p, i) => {
      const w = mouthArea(p, 0.7, 0.5) * (1 - lowerSide(p, i)) * half(p, s, 0.18) *
        falloff(Math.abs(p[0] - (cx + sg * mouthW * 0.25)), 0.5 * mouthW + 0.15 * U)
      return w > 0 ? [0, 0.1 * U * w, 0.01 * U * w] : null
    })
    build(`mouthLowerDown${S}`, (p, i) => {
      const w = mouthArea(p, 0.7, 0.5) * lowerSide(p, i) * half(p, s, 0.18) *
        falloff(Math.abs(p[0] - (cx + sg * mouthW * 0.25)), 0.5 * mouthW + 0.15 * U)
      return w > 0 ? [0, -0.1 * U * w, 0.01 * U * w] : null
    })
  }

  // ---- whole mouth ----
  build('mouthPucker', (p) => {
    const w = mouthArea(p)
    if (w <= 0) return null
    return [-(p[0] - cx) * 0.38 * w, -(p[1] - mouthY) * 0.15 * w, 0.1 * U * w]
  })
  build('mouthFunnel', (p, i) => {
    const w = mouthArea(p)
    if (w <= 0) return null
    const open = 1 - 2 * lowerSide(p, i)
    const lip = mouthArea(p, 0.45, 0.35)
    return [-(p[0] - cx) * 0.28 * w, open * 0.09 * U * lip, 0.08 * U * w]
  })
  build('mouthLeft', (p) => { const w = mouthArea(p, 0.95, 0.7); return w > 0 ? [0.14 * U * w, 0, 0] : null })
  build('mouthRight', (p) => { const w = mouthArea(p, 0.95, 0.7); return w > 0 ? [-0.14 * U * w, 0, 0] : null })

  // ---- cheeks ----
  build('cheekPuff', (p) => {
    let o = null
    for (const s of ['l', 'r']) {
      const c = add(corner(s), [sideOf(s) * 0.35 * U, 0.22 * U, -0.3 * U])
      const w = falloff(len(sub(p, c)), 0.62 * U) * half(p, s, 0.3)
      if (w <= 0) continue
      const dir = [p[0] - cx, 0, p[2] - markers.jaw[2]]
      const l = Math.hypot(dir[0], dir[2]) || 1
      const push = scale([dir[0] / l, 0, dir[2] / l], 0.13 * U * w)
      o = o ? add(o, push) : push
    }
    const lips = mouthArea(p, 0.6, 0.45)
    if (lips > 0) o = add(o || [0, 0, 0], [0, 0, 0.04 * U * lips])
    return o
  })
  for (const s of ['l', 'r']) {
    const S = s === 'l' ? 'Left' : 'Right'
    const e = M.eyes[s]
    const c = [e.centre[0] + sideOf(s) * 0.05 * U, e.centre[1] - e.ry - 0.3 * U, e.centre[2] - 0.05 * U]
    build(`cheekSquint${S}`, (p) => {
      const w = falloff(len(sub(p, c)), 0.5 * U) * half(p, s)
      return w > 0 ? [0, 0.07 * U * w, 0.015 * U * w] : null
    })
  }

  // ---- brows ----
  const browWeight = (p, s, along) => {
    // along: -1 inner end … +1 outer end of the brow; weight peaks there
    const b = markers[`brow_${s}`]
    const e = M.eyes[s]
    const halfLen = Math.max(0.3 * U, 1.1 * e.rx)
    const point = [b[0] + sideOf(s) * along * halfLen * 0.75, b[1], b[2]]
    const r = 0.45 * U
    const w = falloff(Math.hypot((p[0] - point[0]) / 1.4, p[1] - point[1], (p[2] - point[2]) * 0.8), r)
    // don't drag the eyelid along: weight ramps in between the lid and the brow
    const lidTop = e.centre[1] + e.ry
    const v = smoothstep(lidTop + 0.25 * (b[1] - lidTop), b[1] - 0.05 * (b[1] - lidTop), p[1])
    return w * v * half(p, s, 0.04)
  }
  build('browInnerUp', (p) => {
    const w = Math.max(browWeight(p, 'l', -0.9), browWeight(p, 'r', -0.9))
    return w > 0 ? [-(p[0] - cx) * 0.06 * w, 0.14 * U * w, 0] : null
  })
  for (const s of ['l', 'r']) {
    const S = s === 'l' ? 'Left' : 'Right'
    build(`browOuterUp${S}`, (p) => { const w = browWeight(p, s, 0.9); return w > 0 ? [0, 0.13 * U * w, 0] : null })
    build(`browDown${S}`, (p) => {
      const w = Math.max(browWeight(p, s, -0.6) * 1.0, browWeight(p, s, 0.4) * 0.7)
      return w > 0 ? [-sideOf(s) * 0.04 * U * w, -0.1 * U * w, 0.015 * U * w] : null
    })
  }

  // ---- eyelids ----
  // Lids slide over the eyeball: each lid vertex turns round the eyeball's horizontal axis. The upper lid travels most
  // of the way, the lower lid a little, and they meet a bit below the middle of the eye.
  const elevation = (p, e) => Math.atan2(p[1] - e.ball[1], Math.max(1e-6, p[2] - e.ball[2]))
  // Height of the lid edge across the eye: an almond (fuller than an ellipse), reaching a little past the corners so
  // the closed lid covers the whole width.
  const edgeHeight = (e, dx, upper) => {
    const t = Math.min(1, Math.abs(dx) / (1.08 * e.rx))
    return (upper ? e.ry : e.ryLow) * Math.sqrt(Math.max(0, 1 - t * t * t))
  }
  const marginAngle = (e, dx, upper) => {
    const hy = edgeHeight(e, dx, upper)
    const dz = Math.sqrt(Math.max(1e-9, e.r * e.r - dx * dx - hy * hy))
    return Math.atan2(upper ? hy : -hy, dz)
  }
  const lidWeight = (p, e, upper) => {
    const dx = p[0] - e.centre[0]
    if (Math.abs(dx) > 1.6 * e.rx) return 0
    const edge = edgeHeight(e, dx, upper)
    const h = upper ? e.ry : e.ryLow
    const dy = (p[1] - e.centre[1]) * (upper ? 1 : -1) // distance out from the middle, towards this lid
    const inner = smoothstep(edge - 0.35 * h, edge - 0.02 * h, dy) // the eye itself (inside the opening) stays
    // Only the lid's edge moves fully; the skin above it eases off quickly, so it stretches over the eye instead of the
    // whole area under the brow sliding down as a block (which looked like a thick lid).
    const outer = 1 - smoothstep(edge + 0.03 * h, edge + 0.7 * h, dy)
    const side = 1 - smoothstep(1.1 * e.rx, 1.6 * e.rx, Math.abs(dx))
    const depth = smoothstep(e.ball[2] - 0.2 * e.r, e.ball[2] + 0.4 * e.r, p[2]) // nothing at the back of the head
    return inner * outer * side * depth
  }
  const turnLid = (p, e, upper, angleFn) => {
    const w = lidWeight(p, e, upper)
    if (w <= 0) return null
    const dx = p[0] - e.centre[0]
    const ang = angleFn(dx)
    // turning about +X by a positive angle lowers the front (see rotateAboutX), so negate to move "up" by ang
    return scale(sub(rotateAboutX(p, e.ball, -ang), p), w)
  }
  for (const s of ['l', 'r']) {
    const S = s === 'l' ? 'Left' : 'Right'
    const e = M.eyes[s]
    const meet = (dx) => {
      const up = marginAngle(e, dx, true)
      const lo = marginAngle(e, dx, false)
      return lo + 0.3 * (up - lo)
    }
    const overlap = 0.04 // the upper lid closes a touch past the meeting point, so no sliver of eye is left showing
    build(`eyeBlink${S}`, (p) => {
      const a = turnLid(p, e, true, (dx) => meet(dx) - overlap - marginAngle(e, dx, true))
      const b = turnLid(p, e, false, (dx) => meet(dx) - marginAngle(e, dx, false))
      if (!a && !b) return null
      return add(a || [0, 0, 0], b || [0, 0, 0])
    }, true)
    build(`eyeWide${S}`, (p) => turnLid(p, e, true, () => 0.22))
    build(`eyeSquint${S}`, (p) => {
      const b = turnLid(p, e, false, (dx) => 0.4 * (meet(dx) - marginAngle(e, dx, false)))
      const a = turnLid(p, e, true, (dx) => 0.12 * (meet(dx) - marginAngle(e, dx, true)))
      const c = [e.centre[0], e.centre[1] - e.ry - 0.2 * U, e.centre[2] - 0.05 * U]
      const wc = falloff(len(sub(p, c)), 0.35 * U) * half(p, s) * (1 - lidWeight(p, e, false))
      let o = add(a || [0, 0, 0], b || [0, 0, 0])
      if (wc > 0) o = add(o, [0, 0.04 * U * wc, 0])
      return o
    })
  }

  // ---- nose ----
  for (const s of ['l', 'r']) {
    const S = s === 'l' ? 'Left' : 'Right'
    const c = add(markers.nose, [sideOf(s) * 0.2 * U, 0.12 * U, -0.15 * U])
    build(`noseSneer${S}`, (p) => {
      const w = falloff(len(sub(p, c)), 0.34 * U) * half(p, s, 0.08)
      return w > 0 ? [0, 0.08 * U * w, 0.01 * U * w] : null
    })
  }

  return out
}

// ---- Normals for a moved shape ----------------------------------------------------------------------------------
// Vertices at the same spot (split UV seams) share one normal, so the seams don't turn into hard edges.
export function weldGroups(positions) {
  const n = positions.length / 3
  const key = new Int32Array(n)
  const map = new Map()
  let groups = 0
  for (let i = 0; i < n; i++) {
    const k = `${Math.round(positions[i * 3] * 1e5)},${Math.round(positions[i * 3 + 1] * 1e5)},${Math.round(positions[i * 3 + 2] * 1e5)}`
    let g = map.get(k)
    if (g === undefined) {
      g = groups++
      map.set(k, g)
    }
    key[i] = g
  }
  return { key, groups }
}

// Area-weighted vertex normals (Float32Array n*3). `weld` from weldGroups (of the unmoved mesh).
export function vertexNormals(positions, index, weld = weldGroups(positions)) {
  const n = positions.length / 3
  const { key, groups } = weld
  const acc = new Float64Array(groups * 3)
  const tris = Math.floor((index ? index.length : n) / 3)
  for (let t = 0; t < tris; t++) {
    const a = index ? index[t * 3] : t * 3
    const b = index ? index[t * 3 + 1] : t * 3 + 1
    const c = index ? index[t * 3 + 2] : t * 3 + 2
    const ax = positions[a * 3], ay = positions[a * 3 + 1], az = positions[a * 3 + 2]
    const ux = positions[b * 3] - ax, uy = positions[b * 3 + 1] - ay, uz = positions[b * 3 + 2] - az
    const vx = positions[c * 3] - ax, vy = positions[c * 3 + 1] - ay, vz = positions[c * 3 + 2] - az
    const nx = uy * vz - uz * vy
    const ny = uz * vx - ux * vz
    const nz = ux * vy - uy * vx
    for (const v of [a, b, c]) {
      const g = key[v] * 3
      acc[g] += nx
      acc[g + 1] += ny
      acc[g + 2] += nz
    }
  }
  const out = new Float32Array(n * 3)
  for (let i = 0; i < n; i++) {
    const g = key[i] * 3
    const l = Math.hypot(acc[g], acc[g + 1], acc[g + 2]) || 1
    out[i * 3] = acc[g] / l
    out[i * 3 + 1] = acc[g + 1] / l
    out[i * 3 + 2] = acc[g + 2] / l
  }
  return out
}

export { mid as midPoint }
