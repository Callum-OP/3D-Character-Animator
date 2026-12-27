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
  { name: 'mouthClose', label: 'Lips closed (with the jaw open)' },
  { name: 'mouthRollUpper', label: 'Upper lip rolled in' },
  { name: 'mouthRollLower', label: 'Lower lip rolled in' },
  { name: 'mouthShrugUpper', label: 'Upper lip raised (shrug)' },
  { name: 'mouthShrugLower', label: 'Lower lip pushed up (pout)' },
  { name: 'mouthPressLeft', label: 'Lips pressed (left)' },
  { name: 'mouthPressRight', label: 'Lips pressed (right)' },
  { name: 'mouthDimpleLeft', label: 'Dimple (left)' },
  { name: 'mouthDimpleRight', label: 'Dimple (right)' },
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
  // Eyes looking. The eyeballs turn when they are found (a separate eye mesh, or eyeballs inside the face mesh).
  { name: 'eyeLookUpLeft', label: 'Look up (left eye)', essential: true },
  { name: 'eyeLookUpRight', label: 'Look up (right eye)', essential: true },
  { name: 'eyeLookDownLeft', label: 'Look down (left eye)', essential: true },
  { name: 'eyeLookDownRight', label: 'Look down (right eye)', essential: true },
  { name: 'eyeLookInLeft', label: 'Look in (left eye)', essential: true },
  { name: 'eyeLookInRight', label: 'Look in (right eye)', essential: true },
  { name: 'eyeLookOutLeft', label: 'Look out (left eye)', essential: true },
  { name: 'eyeLookOutRight', label: 'Look out (right eye)', essential: true },
  // The tongue: a tongue made by the Face Rigger, or a separate tongue piece inside the mouth.
  { name: 'tongueOut', label: 'Tongue out' },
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
  // Two vertices at the same spot on the lip line are either the two touching lips or one point of one lip that a
  // texture seam doubled. First every copy is left apart: that shows which lip each is on. Then the copies on the same
  // lip are joined and it is worked out again (left apart, a patch of lip between two seams belonged to neither side
  // and tore off as the mouth opened), while the copies on opposite lips stay apart.
  const loops = openEdgeLoops(points, index)
  const first = sideField(points, index, markers, M, null, loops)
  return (first && sideField(points, index, markers, M, first.lower, loops)) || first
}
function sideField(points, index, markers, M, known, loops) {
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
  // the lip line itself, and where copies can be a cut between the lips: when the lips have no opening of their own (only
  // a cut), it runs along whatever edges the mesh has, which on one with few vertices wanders off the line
  const opened = loops.some(({ box: { min, max } }) => min[0] < cx && max[0] > cx && max[0] - min[0] > 0.3 * mouthW && max[0] - min[0] < 2.5 * U &&
    min[1] > bottom && max[1] < top && max[2] > M.mouthC[2] - 0.6 * U)
  const bandHalf = opened ? seamHalf : Math.max(seamHalf, 0.25 * U)
  const inSeam = (i) => Math.abs(points[i * 3 + 1] - mouthY) <= seamHalf && Math.abs(points[i * 3] - cx) <= mouthW / 2 + 0.05 * U
  const nearSeam = (i) => Math.abs(points[i * 3 + 1] - mouthY) <= bandHalf && Math.abs(points[i * 3] - cx) <= mouthW / 2 + (opened ? 0.05 : 0.15) * U

  // Nodes: region vertices, welded by position (so UV seams stay joined). Along the lip seam two vertices at the same
  // spot are only one point when their surfaces face the same way: touching lips face each other (the upper lip's
  // underside down, the lower lip's top up), while a seam or a mesh stored as separate triangles faces one way.
  const tris = Math.floor((index ? index.length : n) / 3)
  const normal = new Float32Array(n * 3)
  for (let t = 0; t < tris; t++) {
    const a = index ? index[t * 3] : t * 3
    const b = index ? index[t * 3 + 1] : t * 3 + 1
    const c = index ? index[t * 3 + 2] : t * 3 + 2
    if (!nearSeam(a) && !nearSeam(b) && !nearSeam(c)) continue
    const ux = points[b * 3] - points[a * 3], uy = points[b * 3 + 1] - points[a * 3 + 1], uz = points[b * 3 + 2] - points[a * 3 + 2]
    const vx = points[c * 3] - points[a * 3], vy = points[c * 3 + 1] - points[a * 3 + 1], vz = points[c * 3 + 2] - points[a * 3 + 2]
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx
    for (const v of [a, b, c]) {
      normal[v * 3] += nx
      normal[v * 3 + 1] += ny
      normal[v * 3 + 2] += nz
    }
  }
  const facing = (i, j) => normal[i * 3] * normal[j * 3] + normal[i * 3 + 1] * normal[j * 3 + 1] + normal[i * 3 + 2] * normal[j * 3 + 2] >
    0.2 * Math.hypot(normal[i * 3], normal[i * 3 + 1], normal[i * 3 + 2]) * Math.hypot(normal[j * 3], normal[j * 3 + 1], normal[j * 3 + 2])
  // A mesh stored as separate triangles (or separate quads: hard edges everywhere) has to be welded there: every spot is
  // doubled, so doubling says nothing about where the lips part. In a mesh that shares its vertices, two at the same
  // spot on the lip line are the cut between the lips.
  let soup = true
  if (index) {
    const uses = new Map() // vertex near the lip line → triangles it is in
    for (let t = 0; t < tris; t++) {
      const v = [index[t * 3], index[t * 3 + 1], index[t * 3 + 2]]
      if (v.some(nearSeam)) for (const i of v) uses.set(i, (uses.get(i) || 0) + 1)
    }
    let shared = 0
    for (const c of uses.values()) if (c > 2) shared++
    soup = shared < 0.05 * uses.size
  }
  // Copies of one spot are on the same bit of skin when triangles joined edge to edge lead from one to the other. Where
  // the lips are pinched together in one point (often just before a corner), the upper lip's copies and the lower
  // lip's are not, whatever way they face.
  const spotKey = (i) => `${Math.round(points[i * 3] * 1e5)},${Math.round(points[i * 3 + 1] * 1e5)},${Math.round(points[i * 3 + 2] * 1e5)}`
  const spotOf = new Map() // vertex on the lip line (or joined to one) → its spot
  const spots = new Map()
  const spot = (i) => {
    let g = spotOf.get(i)
    if (g === undefined) {
      const k = spotKey(i)
      g = spots.get(k)
      if (g === undefined) spots.set(k, (g = spots.size))
      spotOf.set(i, g)
    }
    return g
  }
  const skinOf = new Map()
  const patch = (i) => {
    if (!skinOf.has(i)) return i
    while (skinOf.get(i) !== i) i = skinOf.get(i)
    return i
  }
  const sharedEdges = new Map()
  for (let t = 0; t < tris; t++) {
    const v = [0, 1, 2].map((k) => (index ? index[t * 3 + k] : t * 3 + k))
    if (!v.some(nearSeam)) continue
    for (let e = 0; e < 3; e++) {
      let [a, b] = [v[e], v[(e + 1) % 3]]
      if (spot(a) > spot(b)) [a, b] = [b, a]
      for (const i of [a, b]) if (!skinOf.has(i)) skinOf.set(i, i)
      const k = `${spot(a)},${spot(b)}`
      const other = sharedEdges.get(k)
      if (!other) sharedEdges.set(k, [a, b])
      else for (const [i, j] of [[a, other[0]], [b, other[1]]]) if (patch(i) !== patch(j)) skinOf.set(patch(i), patch(j))
    }
  }
  // The rims of the openings between the lips (a slit at the front, the lips' inner edges behind it): split at their
  // ends, the top run is the upper lip's edge and the bottom run the lower lip's. Measuring from there keeps each lip
  // on its own side right up to the corners (thin lips with a short slit were otherwise half-way at the corners).
  // Only the frontmost rim (the visible lip line): the rims further in can twist round inside the mouth. It must be on
  // the skin round the lips (teeth and other pieces in the mouth have rims too).
  const island = meshIslands(points, index)
  const skinCount = new Map()
  for (let i = 0; i < n; i++) {
    if (!inRegion(i) || Math.abs(points[i * 3] - cx) > mouthW / 2 || points[i * 3 + 1] < markers.lip_top[1] + 0.5 * lipGap) continue
    skinCount.set(island[i], (skinCount.get(island[i]) || 0) + 1)
  }
  let skinIsland = -1
  for (const [id, c] of skinCount) if (skinIsland < 0 || c > skinCount.get(skinIsland)) skinIsland = id
  let rim = null
  for (const l of loops) {
    if (island[l.verts[0]] !== skinIsland) continue
    const { min, max } = l.box
    if (min[0] > cx || max[0] < cx || max[0] - min[0] > 2.5 * U || min[1] > mouthY + 0.6 * U || max[1] < mouthY - 0.6 * U) continue
    if (max[1] > top || min[1] < bottom) continue
    if (!rim || max[2] > rim.box.max[2]) rim = l
  }
  // Where the lips have an opening, that is where they part: copies of one spot clear of it (and of the line from its ends
  // to the mouth's corners) are a texture seam along one lip, not the two lips. Left apart, a strip of upper lip between
  // two seams was joined to the rest only round the mouth's corner, counted as lower lip and dropped into the mouth.
  let clearOfLips = () => false
  if (rim && lipRim(rim.box.min[2], rim.box.max[2], M) && rim.box.max[0] - rim.box.min[0] > 0.3 * mouthW) {
    const { min, max } = rim.box
    const edge = rim.verts.map((v) => [points[v * 3], points[v * 3 + 1]])
    const slack = Math.max(0.03 * U, 0.2 * lipGap)
    clearOfLips = (i) => {
      const x = points[i * 3]
      const y = points[i * 3 + 1]
      const at = clamp(x, min[0], max[0])
      const reachX = Math.max(0.1 * mouthW, Math.min(...edge.map(([ex]) => Math.abs(ex - at))) + 1e-6)
      const ys = edge.filter(([ex]) => Math.abs(ex - at) <= reachX).map(([, ey]) => ey)
      if (x < min[0]) ys.push(markers.mouth_r[1])
      if (x > max[0]) ys.push(markers.mouth_l[1])
      return y > Math.max(...ys) + slack || y < Math.min(...ys) - slack
    }
  }
  const node = new Int32Array(n).fill(-1)
  const weld = new Map()
  const seamWeld = new Map() // position → [vertex, node] already placed there
  let count = 0
  for (let i = 0; i < n; i++) {
    if (!inRegion(i)) continue
    const k = `${Math.round(points[i * 3] * 1e5)},${Math.round(points[i * 3 + 1] * 1e5)},${Math.round(points[i * 3 + 2] * 1e5)}`
    if (nearSeam(i)) {
      const here = seamWeld.get(k) || []
      const same = here.find(([j]) => patch(i) === patch(j) && facing(i, j) &&
        (known ? known[i] < 0 || known[j] < 0 || Math.abs(known[i] - known[j]) <= 0.5 : soup || clearOfLips(i)))
      node[i] = same ? same[1] : count++
      if (!same) here.push([i, node[i]])
      seamWeld.set(k, here)
      continue
    }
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
  if (rim) {
    // At the lip line the upper lip's edge faces down and the lower lip's faces up: that says which lip each point of
    // the rim is on, however the rim wanders (lips that part in the middle and touch at the sides). Checked against
    // the heights, in case the mesh is wound inside out.
    let x0 = Infinity
    let x1 = -Infinity
    for (const v of rim.verts) {
      x0 = Math.min(x0, points[v * 3])
      x1 = Math.max(x1, points[v * 3])
    }
    const span = Math.max(1e-9, x1 - x0)
    const faceDown = []
    const faceUp = []
    for (const v of rim.verts) {
      const t = (points[v * 3] - x0) / span
      if (t < 0.1 || t > 0.9 || node[v] < 0) continue // right at the corners the lips meet: left to the distances
      const ny = normal[v * 3 + 1]
      const nl = Math.hypot(normal[v * 3], ny, normal[v * 3 + 2])
      if (!(nl > 0) || Math.abs(ny) < 0.2 * nl) continue
      ;(ny < 0 ? faceDown : faceUp).push(v)
    }
    const meanY = (vs) => vs.reduce((acc, v) => acc + points[v * 3 + 1], 0) / Math.max(1, vs.length)
    const [upper, lower] = !faceUp.length || !faceDown.length || meanY(faceDown) >= meanY(faceUp) ? [faceDown, faceUp] : [faceUp, faceDown]
    for (const v of upper) up.push(node[v])
    for (const v of lower) down.push(node[v])
  }
  // A patch of lip cut off by texture seams has no way to either side: it is joined to its own bit of skin at the same
  // spot, or to whatever faces the same way there.
  {
    const reached = new Uint8Array(count)
    const spread = (from) => {
      const todo = from.filter((g) => !reached[g])
      for (const g of todo) reached[g] = 1
      while (todo.length) {
        const list = adj[todo.pop()]
        for (let k = 0; k < list.length; k += 2) {
          if (reached[list[k]]) continue
          reached[list[k]] = 1
          todo.push(list[k])
        }
      }
    }
    spread([...up, ...down].filter((g) => g >= 0))
    const doubled = [...seamWeld.values()].filter((here) => here.length > 1)
    for (let changed = true; changed;) {
      changed = false
      for (const here of doubled) {
        for (const [i, a] of here) {
          if (reached[a]) continue
          const to = here.find(([j, b]) => reached[b] && patch(i) === patch(j) && facing(i, j)) ||
            here.find(([j, b]) => reached[b] && (patch(i) === patch(j) || facing(i, j)))
          if (!to) continue
          adj[a].push(to[1], 0)
          adj[to[1]].push(a, 0)
          spread([a])
          changed = true
        }
      }
    }
  }
  const dU = pathLengths(adj, up)
  const dL = pathLengths(adj, down)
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

// How far each node is from the nearest `start` node, along the links. adj: per node [neighbour, length, neighbour, …].
function pathLengths(adj, start) {
  const d = new Float64Array(adj.length).fill(Infinity)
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

const JAW_SHAPES = new Set(['jawOpen', 'jawForward', 'jawLeft', 'jawRight'])

// ---- Separate pieces of mesh ----------------------------------------------------------------------------------------
// Island id per vertex (vertices at the same spot count as joined, so UV seams don't split an island).
export function meshIslands(points, index) {
  const n = points.length / 3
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
  const island = new Int32Array(n)
  for (let i = 0; i < n; i++) island[i] = find(group[i])
  return island
}

// ---- Teeth, tongue and other pieces inside the mouth --------------------------------------------------------------
// Separate pieces of mesh (islands) that sit wholly behind the lips, in the mouth area. Each one moves as ONE piece:
// the lower ones (lower teeth, tongue) follow the jaw rigidly, the upper ones stay; no other shape bends them.
// A mouth lump (the inside of the mouth modelled as one closed piece round the lip line, often a mesh called "Mouth")
// stays with the head: taken for the tongue it dropped with the jaw, and stretched it was pulled across the open mouth;
// both times it covered the lower teeth and the tongue.
// Returns Int8Array per vertex: -1 = not an inner part, 0 = upper part, 1 = lower part (or null when there are none).
export function innerMouthParts(points, index, markers, M = faceMeasures(markers), island = meshIslands(points, index)) {
  const n = points.length / 3
  const { U, cx, mouthW, mouthY } = M
  const reach = 0.9 * mouthW + 0.25 * U
  const front = Math.min(markers.lip_top[2], markers.lip_bottom[2]) - 0.01 * U
  const islands = new Map() // id → { inside, box, count }
  for (let i = 0; i < n; i++) {
    let isl = islands.get(island[i])
    if (!isl) islands.set(island[i], (isl = { inside: true, x0: Infinity, x1: -Infinity, y0: Infinity, y1: -Infinity, z0: Infinity, z1: -Infinity, count: 0 }))
    const x = points[i * 3]
    const y = points[i * 3 + 1]
    const z = points[i * 3 + 2]
    if (isl.inside && (Math.abs(x - cx) > reach || y > markers.nose[1] || y < markers.chin[1] - 0.1 * U || z > front)) isl.inside = false
    isl.x0 = Math.min(isl.x0, x)
    isl.x1 = Math.max(isl.x1, x)
    isl.y0 = Math.min(isl.y0, y)
    isl.y1 = Math.max(isl.y1, y)
    isl.z0 = Math.min(isl.z0, z)
    isl.z1 = Math.max(isl.z1, z)
    isl.count++
  }
  // A mouth lump: wide (most of the mouth's width) and, unlike a tooth row or a tongue, about as tall as it is wide or
  // deep, round the lip line.
  for (const isl of islands.values()) {
    const h = isl.y1 - isl.y0
    isl.lump = isl.inside && isl.count >= 8 && isl.x1 - isl.x0 > 0.4 * mouthW && h > 0.5 * Math.max(isl.x1 - isl.x0, isl.z1 - isl.z0) &&
      isl.y0 < mouthY && isl.y1 > mouthY
  }
  let any = false
  const out = new Int8Array(n).fill(-1)
  for (let i = 0; i < n; i++) {
    if (islands.get(island[i]).inside) {
      out[i] = 0
      any = true
    }
  }
  if (!any) return null
  // Upper or lower: by the middle of the piece's height (closed teeth overlap, so a lower row can reach well above the
  // lip line), and a tongue always goes with the jaw (at rest it can lie up against the roof of the mouth). A mouth
  // lump is never the tongue, nor lower.
  const tongue = findTongue(points, out.map((v, i) => (v < 0 ? -1 : islands.get(island[i]).lump ? 0 : 1)), island, M)
  for (let i = 0; i < n; i++) {
    if (out[i] < 0) continue
    const isl = islands.get(island[i])
    out[i] = !isl.lump && ((tongue && tongue[i] >= 0) || (isl.y0 + isl.y1) / 2 < mouthY) ? 1 : 0
  }
  out.lumps = [...islands].filter(([, isl]) => isl.lump).map(([id]) => id)
  return out
}

// A mouth lump that is open at the lips is a real mouth lining, a bag: its floor can go with the jaw while its roof
// stays, as a made mouth's does. (A closed lump cannot: it would be stretched across the open mouth.) Returns per vertex
// how much of the jaw it takes, by how much nearer the floor than the roof it is along the surface (so the two edges at
// the lips, on top of each other at rest, part), or -1 off such a bag; null when there is none.
function mouthBagShare(points, index, inner, island, M) {
  if (!inner?.lumps?.length) return null
  const { cx, mouthW, mouthC, U } = M
  const n = points.length / 3
  let out = null
  for (const id of inner.lumps) {
    const loops = openEdgeLoops(points, index, (t) => island[index[t * 3]] === id)
      .filter(({ box: { min, max } }) => min[0] < cx && max[0] > cx && max[0] - min[0] > 0.4 * mouthW && max[2] > mouthC[2] - 0.45 * U)
    if (!loops.length) continue
    const rim = loops.reduce((a, b) => (b.box.max[2] > a.box.max[2] ? b : a))
    const node = new Int32Array(n).fill(-1)
    const weld = new Map()
    let count = 0
    let y0 = Infinity
    let y1 = -Infinity
    for (let i = 0; i < n; i++) {
      if (island[i] !== id) continue
      const k = `${Math.round(points[i * 3] * 1e5)},${Math.round(points[i * 3 + 1] * 1e5)},${Math.round(points[i * 3 + 2] * 1e5)}`
      if (!weld.has(k)) weld.set(k, count++)
      node[i] = weld.get(k)
      y0 = Math.min(y0, points[i * 3 + 1])
      y1 = Math.max(y1, points[i * 3 + 1])
    }
    // the rim has to be the opening, not the edge of half a shell
    if (rim.box.max[1] - rim.box.min[1] > 0.6 * (y1 - y0)) continue
    const adj = Array.from({ length: count }, () => [])
    for (let t = 0; t + 2 < index.length; t += 3) {
      if (island[index[t]] !== id) continue
      for (let e = 0; e < 3; e++) {
        const a = index[t + e]
        const b = index[t + ((e + 1) % 3)]
        if (node[a] === node[b]) continue
        const d = Math.hypot(points[a * 3] - points[b * 3], points[a * 3 + 1] - points[b * 3 + 1], points[a * 3 + 2] - points[b * 3 + 2])
        adj[node[a]].push(node[b], d)
        adj[node[b]].push(node[a], d)
      }
    }
    const roof = new Set()
    const floor = new Set()
    for (let i = 0; i < n; i++) {
      if (node[i] < 0) continue
      const h = (points[i * 3 + 1] - y0) / Math.max(1e-9, y1 - y0)
      if (h > 0.75) roof.add(node[i])
      if (h < 0.12) floor.add(node[i])
    }
    const dR = pathLengths(adj, [...roof])
    const dF = pathLengths(adj, [...floor])
    out ||= new Float32Array(n).fill(-1)
    for (let i = 0; i < n; i++) if (node[i] >= 0) out[i] = smoothstep(0.25, 0.75, dR[node[i]] / Math.max(1e-12, dR[node[i]] + dF[node[i]]))
  }
  return out
}

// ---- The tongue ------------------------------------------------------------------------------------------------------------
// Among the lower pieces inside the mouth, the tongue is the one that fills the middle from front to back (a lower
// tooth row is an arch: in the middle it is only as deep as one tooth). Returns per vertex how far along the tongue it
// is, 0 at its root … 1 at its tip, or -1 off the tongue; null when there is no tongue.
export function findTongue(points, inner, island, M) {
  if (!inner) return null
  const { U, cx, mouthW } = M
  const pieces = new Map() // island → { zmin, zmax, cmin, cmax, count }
  for (let i = 0; i < inner.length; i++) {
    if (inner[i] !== 1) continue
    let t = pieces.get(island[i])
    if (!t) pieces.set(island[i], (t = { zmin: Infinity, zmax: -Infinity, cmin: Infinity, cmax: -Infinity, xmin: Infinity, xmax: -Infinity, count: 0 }))
    const z = points[i * 3 + 2]
    t.xmin = Math.min(t.xmin, points[i * 3])
    t.xmax = Math.max(t.xmax, points[i * 3])
    t.zmin = Math.min(t.zmin, z)
    t.zmax = Math.max(t.zmax, z)
    if (Math.abs(points[i * 3] - cx) < 0.15 * mouthW) {
      t.cmin = Math.min(t.cmin, z)
      t.cmax = Math.max(t.cmax, z)
    }
    t.count++
  }
  let best = null
  for (const [id, t] of pieces) {
    const depth = t.zmax - t.zmin
    if (t.count < 8 || depth < 0.08 * U || !(t.cmax > t.cmin)) continue
    if ((t.cmax - t.cmin) / depth < 0.6) continue // an arch, not a tongue
    if (depth < 0.45 * (t.xmax - t.xmin)) continue // a flat row (of teeth), not a tongue
    if (!best || t.count > best.t.count) best = { id, t }
  }
  if (!best) return null
  const out = new Float32Array(inner.length).fill(-1)
  const { zmin, zmax } = best.t
  for (let i = 0; i < inner.length; i++) {
    if (island[i] === best.id && inner[i] === 1) out[i] = Math.min(1, Math.max(0, (points[i * 3 + 2] - zmin) / (zmax - zmin)))
  }
  return out
}
// Every vertex of a mesh that is all tongue (the Face Rigger's own): along it from back to front.
export function tongueAlong(points) {
  const n = points.length / 3
  let zmin = Infinity
  let zmax = -Infinity
  for (let i = 0; i < n; i++) {
    zmin = Math.min(zmin, points[i * 3 + 2])
    zmax = Math.max(zmax, points[i * 3 + 2])
  }
  const out = new Float32Array(n)
  for (let i = 0; i < n; i++) out[i] = zmax > zmin ? (points[i * 3 + 2] - zmin) / (zmax - zmin) : 1
  return out
}
// How a tongue vertex moves for tongueOut: forward past the lips (the tip furthest) and up over the lower teeth and lip
// (it rests below them; going straight forward it came out through the chin), getting thinner and dipping past the lip.
// tip = { z: the tongue tip's depth, low: its underside's height }.
function tongueOutOffset(p, t, M, tip) {
  const { U, cx, mouthC, mouthY } = M
  const reach = Math.max(0.35 * U, mouthC[2] - tip.z + 0.4 * U)
  const dz = reach * (0.3 + 0.7 * t)
  const z = p[2] + dz
  const over = smoothstep(mouthC[2] - 0.45 * U, mouthC[2] - 0.12 * U, z)
  const past = Math.max(0, z - mouthC[2] - 0.05 * U)
  const lift = Math.min(tip.most ?? 0.3 * U, Math.max(0, mouthY + 0.03 * U - tip.low)) - 0.35 * Math.max(0, p[1] - tip.low)
  return [-(p[0] - cx) * 0.25 * t, over * lift - 0.45 * past * past / U - 0.08 * past, dz]
}
function tongueTip(points, along) {
  const tip = { z: -Infinity, low: Infinity }
  for (let i = 0; i < along.length; i++) {
    if (!(along[i] >= 0)) continue
    tip.z = Math.max(tip.z, points[i * 3 + 2])
    if (along[i] > 0.6) tip.low = Math.min(tip.low, points[i * 3 + 1])
  }
  return tip
}

// ---- Eyeballs -----------------------------------------------------------------------------------------------------------
// Which vertices are eyeballs (they turn to look, and nothing else moves them): every vertex of a mesh marked as eyes,
// or, inside a face mesh, whole islands sitting in an eye socket. Returns { part: Int8Array (-1 none, 0 left, 1 right)
// or null, pivots: { l, r } } where a pivot is the eyeball's centre (from the eyeball itself when it is a whole ball).
// True when the vertices make a whole ball no bigger than radius `most`: about as deep as wide and tall, and evenly
// round its middle (a sphere scores about 0.1, an eyeball with its cornea about 0.17; a lid or a brow far more).
function ballPiece(points, verts, most) {
  if (verts.length < 24) return false
  const lo = [Infinity, Infinity, Infinity]
  const hi = [-Infinity, -Infinity, -Infinity]
  for (const i of verts) {
    for (let k = 0; k < 3; k++) {
      lo[k] = Math.min(lo[k], points[i * 3 + k])
      hi[k] = Math.max(hi[k], points[i * 3 + k])
    }
  }
  const ext = [0, 1, 2].map((k) => hi[k] - lo[k])
  const big = Math.max(...ext)
  if (big > 2 * most || Math.min(...ext) < 0.6 * big) return false
  const c = [0, 1, 2].map((k) => (lo[k] + hi[k]) / 2)
  let sum = 0
  let sum2 = 0
  for (const i of verts) {
    const d = Math.hypot(points[i * 3] - c[0], points[i * 3 + 1] - c[1], points[i * 3 + 2] - c[2])
    sum += d
    sum2 += d * d
  }
  const mean = sum / verts.length
  return mean > 0 && Math.sqrt(Math.max(0, sum2 / verts.length - mean * mean)) / mean < 0.23
}

// The eyeballs inside a face mesh made as loose pieces of their own: on each side, the ball-shaped piece nearest that
// eye's marker (within 0.6 of the eye gap, and 0.15…0.7 of the gap across). Both sides or none: { points (for
// refineMarkersFromParts as an 'eye' part), verts (a Set of the mesh's vertices in them) }, or null.
export function eyeballIslands(points, index, markers) {
  if (!index?.length) return null
  const M = faceMeasures(markers)
  const isl = meshIslands(points, index)
  const pieces = new Map()
  for (let i = 0; i < points.length / 3; i++) {
    let p = pieces.get(isl[i])
    if (!p) pieces.set(isl[i], (p = { verts: [], sum: [0, 0, 0] }))
    p.verts.push(i)
    for (let k = 0; k < 3; k++) p.sum[k] += points[i * 3 + k]
  }
  const best = {}
  for (const p of pieces.values()) {
    if (p.verts.length < 24 || p.verts.length > 0.25 * (points.length / 3)) continue
    const c = p.sum.map((v) => v / p.verts.length)
    for (const s of ['l', 'r']) {
      const e = markers[`eye_${s}`]
      const d = Math.hypot(c[0] - e[0], c[1] - e[1])
      if (d > 0.6 * M.U || (c[0] > M.cx) !== (e[0] > M.cx)) continue
      let lo = Infinity
      let hi = -Infinity
      for (const i of p.verts) {
        lo = Math.min(lo, points[i * 3])
        hi = Math.max(hi, points[i * 3])
      }
      if (hi - lo < 0.15 * M.U || hi - lo > 0.7 * M.U || !ballPiece(points, p.verts, 0.35 * M.U)) continue
      if (!best[s] || d < best[s].d) best[s] = { d, verts: p.verts }
    }
  }
  if (!best.l || !best.r) return null
  const verts = [...best.l.verts, ...best.r.verts]
  const out = new Float32Array(verts.length * 3)
  verts.forEach((i, k) => out.set(points.subarray(i * 3, i * 3 + 3), k * 3))
  return { points: out, verts: new Set(verts) }
}

export function eyeballParts(points, index, markers, M = faceMeasures(markers), { wholeMesh = false, island = null } = {}) {
  const n = points.length / 3
  const part = new Int8Array(n).fill(-1)
  if (wholeMesh) {
    for (let i = 0; i < n; i++) part[i] = points[i * 3] >= M.cx ? 0 : 1
  } else if (index) {
    const isl = island || meshIslands(points, index)
    const stats = new Map()
    for (let i = 0; i < n; i++) {
      let s = stats.get(isl[i])
      if (!s) stats.set(isl[i], (s = { sum: [0, 0, 0], count: 0, verts: [] }))
      for (let k = 0; k < 3; k++) s.sum[k] += points[i * 3 + k]
      s.count++
      s.verts.push(i)
    }
    for (const s of stats.values()) {
      const c = s.sum.map((v) => v / s.count)
      for (const [side, e] of [[0, M.eyes.l], [1, M.eyes.r]]) {
        const r = e.r
        const off = Math.hypot(c[0] - e.ball[0], c[1] - e.ball[1], c[2] - e.ball[2])
        if (off > 0.9 * r) continue
        const inside = off <= 0.6 * r && s.verts.every((i) => Math.hypot(points[i * 3] - e.ball[0], points[i * 3 + 1] - e.ball[1], points[i * 3 + 2] - e.ball[2]) <= 1.25 * r)
        // or a whole ball of another size than the eye opening suggests (the lids cover more or less of it), so its
        // middle is not as deep as guessed: about as round as an eyeball
        if (inside || ballPiece(points, s.verts, 2.5 * r)) for (const i of s.verts) part[i] = side
      }
    }
  }
  const pivots = {}
  const wholeBall = { l: false, r: false }
  const axes = { l: null, r: null } // a whole ball's half-widths, when it is squashed (its look turns within its shape)
  const radius = { l: null, r: null } // a whole ball's radius, front to back
  for (const [side, key] of [[0, 'l'], [1, 'r']]) {
    const e = M.eyes[key]
    const min = [Infinity, Infinity, Infinity]
    const max = [-Infinity, -Infinity, -Infinity]
    let count = 0
    for (let i = 0; i < n; i++) {
      if (part[i] !== side) continue
      count++
      for (let k = 0; k < 3; k++) {
        min[k] = Math.min(min[k], points[i * 3 + k])
        max[k] = Math.max(max[k], points[i * 3 + k])
      }
    }
    if (!count) {
      pivots[key] = [...e.ball]
      continue
    }
    const c = [0, 1, 2].map((k) => (min[k] + max[k]) / 2)
    const w = Math.max(max[0] - min[0], max[1] - min[1])
    // A whole ball: its middle. Only the front of one (an iris, a pupil, a flat anime eye): the ball from the markers,
    // so every part of the eye turns about the SAME point and the iris stays on the white. A whole ball is about as deep
    // as it is wide (not a long tube: a pupil made as a deep cone), eyeball-sized and round; flat eyes (a disc, a dome,
    // a painted iris) slide instead of turning (see computeFaceShapes).
    const depth = max[2] - min[2]
    let s1 = 0
    let s2 = 0
    for (let i = 0; i < n; i++) {
      if (part[i] !== side) continue
      const d = Math.hypot(points[i * 3] - c[0], points[i * 3 + 1] - c[1], points[i * 3 + 2] - c[2])
      s1 += d
      s2 += d * d
    }
    const mean = s1 / count
    const round = mean > 0 && Math.sqrt(Math.max(0, s2 / count - mean * mean)) / mean < 0.25
    wholeBall[key] = depth > 0.6 * w && depth < 1.6 * w && w > 0.9 * e.r && round
    pivots[key] = wholeBall[key] ? c : [...e.ball]
    if (wholeBall[key]) {
      const half = [0, 1, 2].map((k) => (max[k] - min[k]) / 2)
      if (Math.min(...half) < 0.9 * Math.max(...half)) axes[key] = half
      radius[key] = half[2] // how far its front stands out from its middle: what the lids slide over
    }
  }
  return { part: part.some((v) => v >= 0) ? part : null, pivots, wholeBall, axes, radius }
}

// ---- Everything the deformers share ------------------------------------------------------------------------------------
// What a mesh is to the face (see faceRig.js meshRole):
//   'face'   skin, brows, mouth, teeth … (teeth, tongue and eyeballs inside it are still found and handled)
//   'eye'    eyeballs, irises, pupils, eye highlights: they turn to look, nothing else moves them
//   'fixed'  the white of a flat (anime) eye painted on the face: nothing moves it, the lids close over it
//   'lash'   eyelashes: they ride on the lid edge, nothing else moves them
//   'brow'   eyebrows made as their own part: only the brow shapes move them, each brow as one piece
//   'inner'  a mouth part the Face Rigger made (faceMouth.js): only the jaw moves it, by each vertex's own share
export const FACE_ROLES = ['face', 'eye', 'fixed', 'lash', 'brow', 'inner']
const LID_SHAPE = /^eye(Blink|Wide|Squint|LookUp|LookDown)/

// A part that MIGHT be brows (a small part with a hair material: see faceRig.js partKind) is brows when it sits at
// brow height over the eyes; otherwise (a moustache, a fringe) it is part of the face.
export function resolvePartRole(role, kind, points, markers) {
  if (role !== 'face' || kind !== 'brow?' || !points?.length) return role
  let minY = Infinity
  let maxY = -Infinity
  for (let i = 1; i < points.length; i += 3) {
    minY = Math.min(minY, points[i])
    maxY = Math.max(maxY, points[i])
  }
  const eyeY = (markers.eye_l[1] + markers.eye_r[1]) / 2
  const browY = (markers.brow_l[1] + markers.brow_r[1]) / 2
  const gap = Math.max(1e-6, browY - eyeY)
  const c = (minY + maxY) / 2
  return c > eyeY + 0.3 * gap && c < browY + gap && maxY - minY < 2.5 * gap ? 'brow' : role
}

// One mesh's worth of weights and helpers, used by the shape keys AND the face bones so both behave the same.
//   opts.index      the mesh's triangle index (0, 1, 2 … for a non-indexed mesh); null = no connections known
//   opts.role       see FACE_ROLES (opts.eyeMesh: true is the same as role 'eye')
//   opts.eyePivots  { l, r } where the eyes turn from, shared by every mesh of the face (see faceEyePivots)
export function faceContext(points, markers, { index = null, eyeMesh = false, role = 'face', eyePivots = null } = {}) {
  if (eyeMesh) role = 'eye'
  const M = faceMeasures(markers)
  const { U, cx, mouthY, mouthW, lipGap, mouthC } = M
  const faceRole = role === 'face'
  const island = index && faceRole ? meshIslands(points, index) : null
  const eyes = role === 'eye' || (index && faceRole)
    ? eyeballParts(points, index, markers, M, { wholeMesh: role === 'eye', island })
    : { part: null, pivots: { l: [...M.eyes.l.ball], r: [...M.eyes.r.ball] }, wholeBall: { l: false, r: false }, axes: { l: null, r: null }, radius: { l: null, r: null } }
  if (eyePivots) {
    eyes.pivots = { l: [...(eyePivots.l || eyes.pivots.l)], r: [...(eyePivots.r || eyes.pivots.r)] }
    if (eyePivots.axes) eyes.axes = { l: eyePivots.axes.l || null, r: eyePivots.axes.r || null }
    if (eyePivots.radius) eyes.radius = { l: eyePivots.radius.l || null, r: eyePivots.radius.r || null }
  }
  // A real eyeball that stands further forward than the ball guessed from the eye opening (big eyes the lids cover
  // much of): the lids slide over the real one, or closing they would pass inside it and never cover the eye.
  for (const s of ['l', 'r']) {
    const R = eyes.radius?.[s]
    const e = M.eyes[s]
    const c = eyes.pivots[s]
    if (R && c[2] + R > e.ball[2] + e.r) M.eyes[s] = { ...e, ball: [...c], r: Math.max(e.r, R) }
  }
  eyes.stay = flatEyeWhites(points, index, eyes, M, island)
  const inner = index && faceRole ? innerMouthParts(points, index, markers, M, island) : null
  const tongue = inner ? findTongue(points, inner, island, M) : null
  const bag = inner ? mouthBagShare(points, index, inner, island, M) : null
  const sides = index && faceRole ? mouthSideField(points, index, markers, M) : null

  for (const s of ['l', 'r']) M.eyes[s].browY = markers[`brow_${s}`][1]
  const lateral = (p) => Math.abs(p[0] - cx)
  const faceSide = (p) => 1 - smoothstep(1.0 * U, 1.45 * U, lateral(p))
  // 0 = upper side of the mouth, 1 = lower side. By the mesh's connections across the mouth, by height out on the cheeks.
  const lowerSide = (p, i) => {
    const dx = Math.max(0, lateral(p) - mouthW / 2)
    const b = Math.max(0.18 * lipGap, 0.012 * U) + dx * 0.35
    // Out from the mouth corner the split dips a little (the fold beside the mouth), then climbs towards the jaw hinge
    // by the ear, following the jawbone: the whole lower jaw drops, so an open mouth keeps a round chin.
    const dip = 0.25 * U
    const centre = dx <= dip
      ? mouthY - dx * 0.45
      : mouthY - dip * 0.45 + (markers.jaw[1] - (mouthY - dip * 0.45)) * Math.min(1, (dx - dip) / (0.85 * U))
    const spatial = 1 - smoothstep(centre - b, centre + b, p[1])
    const topo = sides ? sides.lower[i] : -1
    if (topo < 0) return spatial
    // The connections decide round the lips; deep inside the mouth (its lining) the height does, evenly on both sides.
    const deep = smoothstep(mouthC[2] - 0.5 * U, mouthC[2] - 0.3 * U, p[2])
    const m = (1 - smoothstep(mouthW / 2, mouthW / 2 + 0.3 * U, lateral(p))) * deep
    return spatial + (topo - spatial) * m
  }
  // How far a point at the lips goes with the jaw. An open mouth is an oval: the lower lip drops fully in its middle,
  // the upper lip stays in its middle, and both meet at corners that come part of the way down.
  const lipHang = (p, lower) => {
    // (together a little before the corner: a texture seam often ends there, and its two sides would part)
    const lx = Math.min(1, lateral(p) / Math.max(1e-9, 0.48 * mouthW))
    const open = (1 - lx * lx) ** 0.6
    return lower ? CORNER_DROP + (1 - CORNER_DROP) * open : CORNER_DROP * (1 - open)
  }
  // how much of the corners' drop the skin above and beside the mouth takes: it eases off below the nose
  const chinDrop = Math.max(1e-9, mouthY - markers.chin[1])
  const upperEase = Math.max(1.2 * lipGap, Math.min(0.9 * (markers.nose[1] - mouthY), 0.4 * U))
  const upperPull = (p) => (1 - smoothstep(0.3 * lipGap, upperEase, p[1] - mouthY)) *
    (1 - smoothstep(0, 0.5 * U, lateral(p) - mouthW / 2)) * smoothstep(mouthC[2] - 0.8 * U, mouthC[2] - 0.35 * U, p[2])
  // The lower jaw: everything below the lip line, fading down the neck and towards the ears.
  const jawWeight = (p, i) => {
    if (inner && inner[i] >= 0) { // a lower tooth row / tongue moves with the jaw as one piece; an open lining stretches
      if (!bag || bag[i] < 0) return inner[i]
      const atLips = smoothstep(mouthC[2] - 0.5 * U, mouthC[2] - 0.15 * U, p[2])
      const rim = bag[i] * lipHang(p, true) + (1 - bag[i]) * lipHang(p, false)
      return bag[i] + atLips * (rim - bag[i])
    }
    const wv = lowerSide(p, i)
    // The skin under the jaw goes with it, and the stretch is taken further down the neck: holding the under-chin back
    // pulled the chin into a point with a dent behind it.
    const below = markers.chin[1] - p[1]
    const wn = 1 - smoothstep(0.3 * U, 1.1 * U, below)
    // Fades out well behind the hinge (the back of the head). Skin near the hinge hardly moves as the jaw turns, so the
    // sides of the jaw can follow fully: fading them early left the middle dropping alone and the chin pinched to a point.
    const wz = smoothstep(markers.jaw[2] - 0.6 * U, markers.jaw[2] + 0.1 * U, p[2])
    const ws = 1 - smoothstep(1.3 * U, 1.9 * U, lateral(p))
    const lipRow = 1 - smoothstep(0.6 * lipGap, Math.max(2 * lipGap, 0.6 * chinDrop), mouthY - p[1])
    const lens = 1 - lipRow * (1 - lipHang(p, true))
    const up = wv < 1 ? (1 - wv) * lipHang(p, false) * upperPull(p) : 0
    return wv * wn * wz * ws * lens + up
  }
  // Where jawOpen takes a point: round the hinge by its weight, and the corners of the mouth draw in a little.
  const jawTurn = jawOpenPivot(markers)
  const jawOpenOffset = (p, i) => {
    const w = jawWeight(p, i)
    if (!(w > 0)) return null
    const o = scale(sub(rotateAboutX(p, jawTurn.pivot, jawTurn.angle), p), w)
    if (inner && inner[i] >= 0 && !(bag && bag[i] >= 0)) return o // (teeth and tongue keep their shape)
    const lx = lateral(p) / Math.max(1e-9, mouthW / 2)
    const side = smoothstep(0.2, 1, lx) * (1 - smoothstep(mouthW / 2, mouthW / 2 + 0.5 * U, lateral(p)))
    const row = 1 - smoothstep(0.3 * chinDrop, 0.9 * chinDrop, Math.abs(p[1] - mouthY))
    o[0] -= Math.sign(p[0] - cx) * CORNER_IN * jawTurn.drop * side * row * smoothstep(mouthC[2] - 0.5 * U, mouthC[2] - 0.15 * U, p[2])
    return o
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
  // Round a mouth corner, reaching out over the cheek but less far in along the lips (on a face whose mouth is small
  // next to its eyes the reach went right across the lips, and a smile lifted the whole lower lip off the teeth).
  const cornerWeight = (p, s, r = 0.5) => {
    const c = corner(s)
    const dx = (p[0] - c[0]) * ((c[0] - p[0]) * sideOf(s) > 0 ? 1.6 : 1)
    return falloff(Math.hypot(dx, p[1] - c[1], p[2] - c[2]), r * U + 0.25 * mouthW) * half(p, s, 0.05 + mouthW / U / 6)
  }
  // 0 across the middle of the lips … 1 at the corners and out past them: how far a corner shape may pull back
  const outward = (p) => smoothstep(0.25, 1, lateral(p) / Math.max(1e-9, mouthW / 2))
  // 1 along the lips … 0 at the corners, where both lips are one: what moves one lip alone does nothing there
  const parted = (p) => 1 - smoothstep(0.7, 0.96, lateral(p) / Math.max(1e-9, mouthW / 2))
  // one side of one lip
  const lipWeight = (p, i, s, lower) => {
    const w = mouthArea(p, 0.7, 0.5) * half(p, s, 0.18) * falloff(Math.abs(p[0] - (cx + sideOf(s) * mouthW * 0.25)), 0.5 * mouthW + 0.15 * U) * parted(p)
    const ls = lowerSide(p, i)
    return w * (lower ? ls : 1 - ls)
  }
  const cheekPoint = (s) => add(corner(s), [sideOf(s) * 0.18 * U, 0.38 * U, 0])
  const puffPoint = (s) => add(corner(s), [sideOf(s) * 0.35 * U, 0.22 * U, -0.3 * U])
  const squintPoint = (s) => {
    const e = M.eyes[s]
    return [e.centre[0] + sideOf(s) * 0.05 * U, e.centre[1] - e.ry - 0.3 * U, e.centre[2] - 0.05 * U]
  }
  const nosePoint = (s) => add(markers.nose, [sideOf(s) * 0.2 * U, 0.12 * U, -0.15 * U])
  const browPoint = (s, along) => {
    const b = markers[`brow_${s}`]
    const halfLen = Math.max(0.3 * U, 1.1 * M.eyes[s].rx)
    return [b[0] + sideOf(s) * along * halfLen * 0.75, b[1], b[2]]
  }
  const browWeight = (p, s, along) => {
    // along: -1 inner end … +1 outer end of the brow; weight peaks there
    const b = markers[`brow_${s}`]
    const e = M.eyes[s]
    const point = browPoint(s, along)
    const w = falloff(Math.hypot((p[0] - point[0]) / 1.4, p[1] - point[1], (p[2] - point[2]) * 0.8), 0.45 * U)
    // don't drag the eyelid along: weight ramps in between the lid and the brow
    const lidTop = e.centre[1] + e.ry
    // (a brow made as its own part moves whole: there is no lid in it to keep still)
    const v = role === 'brow' ? 1 : smoothstep(lidTop + 0.25 * (b[1] - lidTop), b[1] - 0.05 * (b[1] - lidTop), p[1])
    return w * v * half(p, s, 0.04)
  }
  // ---- eyelids ----
  // Lids slide over the eyeball: each lid vertex turns round the eyeball's horizontal axis.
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
  // where the lids meet when closed: a bit below the middle (the upper lid does most of the travel)
  const meet = (e, dx) => {
    const up = marginAngle(e, dx, true)
    const lo = marginAngle(e, dx, false)
    return lo + 0.3 * (up - lo)
  }
  const lidWeight = (p, e, upper) => {
    if (role === 'lash') {
      // a lash follows the lid edge it grows from: weigh it as if it sat right on that edge
      if ((p[1] >= e.centre[1]) !== upper || Math.abs(p[0] - e.centre[0]) > 1.6 * e.rx) return 0
      const edge = edgeHeight(e, p[0] - e.centre[0], upper)
      return skinLidWeight([p[0], e.centre[1] + (upper ? edge : -edge), p[2]], e, upper)
    }
    return skinLidWeight(p, e, upper)
  }
  const skinLidWeight = (p, e, upper) => {
    const dx = p[0] - e.centre[0]
    if (Math.abs(dx) > 1.6 * e.rx) return 0
    const edge = edgeHeight(e, dx, upper)
    const h = upper ? e.ry : e.ryLow
    const dy = (p[1] - e.centre[1]) * (upper ? 1 : -1) // distance out from the middle, towards this lid
    const innerW = smoothstep(edge - 0.35 * h, edge - 0.02 * h, dy) // the eye itself (inside the opening) stays
    // Only the lid's edge moves fully; the skin above it eases off quickly, so it stretches over the eye instead of the
    // whole area under the brow sliding down as a block (which looked like a thick lid). On a face with the brows close
    // over the eyes (anime) it eases off sooner, so the skin under the brows stays put.
    let reach = edge + 0.7 * h
    if (upper) reach = Math.max(edge + 0.15 * h, Math.min(reach, edge + 0.55 * (e.browY - e.centre[1] - edge)))
    const outer = 1 - smoothstep(edge + 0.03 * h, reach, dy)
    const side = 1 - smoothstep(1.1 * e.rx, 1.6 * e.rx, Math.abs(dx))
    const depth = smoothstep(e.ball[2] - 0.2 * e.r, e.ball[2] + 0.4 * e.r, p[2]) // nothing at the back of the head
    return innerW * outer * side * depth
  }
  return {
    M, U, cx, mouthY, mouthW, lipGap, mouthC, markers, inner, tongue, sides, eyes, role,
    lateral, faceSide, lowerSide, jawWeight, jawOpenOffset, mouthArea, sideOf, half, corner, cornerWeight, outward, parted, lipWeight,
    cheekPoint, puffPoint, squintPoint, nosePoint, browPoint, browWeight, edgeHeight, marginAngle, meet, lidWeight,
  }
}

const JAW_ANGLE = 0.45 // ≈ 26° at full strength, turning about the hinge marker: as wide as a jaw goes
const JAW_DROP = 1.3 // … and at full strength the chin drops no more than this × the height from the lips to the chin
const CORNER_DROP = 0.4 // the mouth corners' share of the jaw's drop
const CORNER_IN = 0.12 // how far the corners draw in as it opens, of the chin's drop

// Where the jaw turns from when it opens. A real jaw slides forward and down as it opens, so it drops more evenly than
// a pure turn about the hinge by the ear (which left the jaw's sides behind and pulled the chin into a long point).
// Turning about a point further back gives that even drop with a turn alone, so the face bones (which only turn) can
// do it too. The angle is scaled so the chin drops as far as it would about the hinge.
// A stylised face has big eyes and a small chin: with the drop sized by the eyes alone, "ah" made the lower face half as
// long again. So the drop is also held to the size of the lower face. drop = how far the chin goes (≈ down).
export function jawOpenPivot(markers) {
  const M = faceMeasures(markers)
  const j = markers.jaw
  const pivot = [j[0], j[1] + 0.1 * M.U, j[2] - 0.9 * M.U]
  const lever = (p) => Math.hypot(markers.chin[1] - p[1], markers.chin[2] - p[2])
  const drop = Math.min(JAW_ANGLE * lever(j), JAW_DROP * Math.max(0.1 * M.U, M.mouthY - markers.chin[1]))
  return { pivot, angle: drop / Math.max(1e-9, lever(pivot)), drop }
}
const LID_PAST = 0.15 // how far past the other lid's edge a closing lid may go, of the opening's height
const LID_OVERLAP = 0.04 // the upper lid closes a touch past the meeting point, so no sliver of eye is left showing
const LOOK_UP_DOWN = 0.35 // ≈ 20°
const LOOK_SIDE = 0.45 // ≈ 26°

// On a flat eye (no real eyeball on that side: eyes.radius unset), the pieces about as wide as the whole eye opening are
// its white: they stay put when the eye looks, and only the smaller pieces (iris, pupil, highlight) slide over them. Slid,
// the white poked out past the lids. Per vertex: 1 = stays. null when nothing stays.
export function flatEyeWhites(points, index, eyes, M, island = null) {
  if (!eyes.part || !index) return null
  const sides = [0, 1].filter((side) => !eyes.radius?.[side ? 'r' : 'l'])
  if (!sides.length) return null
  const isl = island || meshIslands(points, index)
  const n = points.length / 3
  const span = new Map() // island → [side, minX, maxX]
  for (let i = 0; i < n; i++) {
    const side = eyes.part[i]
    if (side < 0 || !sides.includes(side)) continue
    const x = points[i * 3]
    const o = span.get(isl[i])
    if (!o) span.set(isl[i], [side, x, x])
    else {
      o[1] = Math.min(o[1], x)
      o[2] = Math.max(o[2], x)
    }
  }
  let stay = null
  for (let i = 0; i < n; i++) {
    const o = span.get(isl[i])
    if (!o || eyes.part[i] !== o[0]) continue
    if (o[2] - o[1] >= 1.5 * M.eyes[o[0] ? 'r' : 'l'].rx) (stay ||= new Uint8Array(n))[i] = 1
  }
  return stay
}

// How far the front of an eye moves when it turns by [about X, about Y] (see eyeLookAngles): what a flat eye slides by.
// Across and up only: a flat eye keeps its depth.
function eyeSlide(e, ax, ay) {
  const front = [e.ball[0], e.ball[1], e.ball[2] + e.r]
  const t = ax ? rotateAboutX(front, e.ball, ax) : rotateAboutY(front, e.ball, ay)
  return [t[0] - front[0], t[1] - front[1], 0]
}

function rotateAboutY(p, pivot, angle) {
  const x = p[0] - pivot[0]
  const z = p[2] - pivot[2]
  const c = Math.cos(angle)
  const s = Math.sin(angle)
  return [pivot[0] + x * c + z * s, p[1], pivot[2] - x * s + z * c]
}

// How each eye turns for an eyeLook shape: [about X, about Y] in face space. A +X turn tips the front downwards; a +Y
// turn swings the front towards +X (the character's left).
export function eyeLookAngles(name) {
  const m = name.match(/^eyeLook(Up|Down|In|Out)(Left|Right)$/)
  if (!m) return null
  if (m[1] === 'Up') return [-LOOK_UP_DOWN, 0]
  if (m[1] === 'Down') return [LOOK_UP_DOWN, 0]
  // "In" is towards the nose: the left eye (at +X) swings its front towards −X
  const inward = m[2] === 'Left' ? -LOOK_SIDE : LOOK_SIDE
  return [0, m[1] === 'In' ? inward : -inward]
}

// The jaw shapes of a generated mouth part (see faceMouth.js): each vertex follows the jaw by its own share, so the
// floor of the mouth, the lower teeth and the tongue drop with the chin and the roof stays.
function innerJawShapes(points, markers, shapes, strength, jawShare, tongue = false) {
  const n = points.length / 3
  const out = {}
  if (!jawShare) return out
  const M = faceMeasures(markers)
  const { U } = M
  const jo = jawOpenPivot(markers)
  const want = new Set(shapes)
  const make = (name, fn) => {
    if (!want.has(name)) return
    const d = new Float32Array(n * 3)
    let moved = false
    for (let i = 0; i < n; i++) {
      const w = jawShare[i] * strength
      if (!(w > 1e-6)) continue
      const o = fn([points[i * 3], points[i * 3 + 1], points[i * 3 + 2]])
      d[i * 3] = o[0] * w
      d[i * 3 + 1] = o[1] * w
      d[i * 3 + 2] = o[2] * w
      moved = true
    }
    if (moved) out[name] = d
  }
  make('jawOpen', (p) => sub(rotateAboutX(p, jo.pivot, jo.angle), p))
  make('jawForward', () => [0, 0, 0.12 * U])
  make('jawLeft', () => [0.14 * U, 0, 0])
  make('jawRight', () => [-0.14 * U, 0, 0])
  if (tongue && want.has('tongueOut')) {
    const along = tongueAlong(points)
    // (a made tongue lies a set way under the lip line, wherever that was found to be: see faceMouth.js tonguePart)
    const tip = { ...tongueTip(points, along), most: 0.16 * U }
    const d = new Float32Array(n * 3)
    for (let i = 0; i < n; i++) {
      const o = tongueOutOffset([points[i * 3], points[i * 3 + 1], points[i * 3 + 2]], along[i], M, tip)
      d[i * 3] = o[0]
      d[i * 3 + 1] = o[1]
      d[i * 3 + 2] = o[2]
    }
    out.tongueOut = d
  }
  return out
}

// The lowest height a surface reaches at each point across an eye: x → height, or null when it is not there.
// surfaces: [{ points, index, use(vertex) }].
function lowerEdge(e, surfaces) {
  const N = 48
  const x0 = e.centre[0] - 1.3 * e.rx
  const step = (2.6 * e.rx) / N
  const line = new Float64Array(N + 1).fill(Infinity)
  for (const { points, index, use } of surfaces) {
    const count = Math.floor((index ? index.length : points.length / 3) / 3)
    for (let t = 0; t < count; t++) {
      const v = [0, 1, 2].map((k) => (index ? index[t * 3 + k] : t * 3 + k))
      if (!v.every(use)) continue
      for (let k = 0; k < 3; k++) {
        const a = v[k] * 3
        const b = v[(k + 1) % 3] * 3
        const from = Math.max(0, Math.ceil((Math.min(points[a], points[b]) - x0) / step))
        const to = Math.min(N, Math.floor((Math.max(points[a], points[b]) - x0) / step))
        for (let g = from; g <= to; g++) {
          const dx = points[b] - points[a]
          const u = Math.abs(dx) < 1e-12 ? 0 : (x0 + g * step - points[a]) / dx
          line[g] = Math.min(line[g], points[a + 1] + u * (points[b + 1] - points[a + 1]))
        }
      }
    }
  }
  const known = []
  for (let g = 0; g <= N; g++) if (line[g] < Infinity) known.push([x0 + g * step, line[g]])
  if (known.length < N / 3) return null
  const raw = known.map((k) => k[1])
  for (let k = 0; k < known.length; k++) { // the little steps between vertices evened out
    const near = [-2, -1, 0, 1, 2].filter((d) => raw[k + d] !== undefined && raw[k - d] !== undefined)
    known[k][1] = near.reduce((acc, d) => acc + raw[k + d], 0) / near.length
  }
  return (x) => {
    if (x <= known[0][0]) return known[0][1]
    for (let k = 1; k < known.length; k++) {
      const [bx, bv] = known[k]
      const [ax, av] = known[k - 1]
      if (x <= bx) return av + ((bv - av) * (x - ax)) / (bx - ax)
    }
    return known[known.length - 1][1]
  }
}

// ---- Eyelashes made as their own mesh ----
// A lash is stuck to the edge of a lid, so it goes where that bit of the lid went. Worked out on its own (from where the
// lid should be) it ended up inside the closed lid. Changes `shapes` (the lash's own offsets, from computeFaceShapes).
// skins: the face's meshes, as [{ points, index, shapes }].
export function lashesFollowLids(points, index, shapes, markers, skins) {
  const n = points.length / 3
  const C = faceContext(new Float32Array(0), markers)
  const { M, U } = C
  const island = meshIslands(points, index)
  for (const s of ['l', 'r']) {
    const S = s === 'l' ? 'Left' : 'Right'
    const e = M.eyes[s]
    const names = [`eyeBlink${S}`, `eyeWide${S}`, `eyeSquint${S}`, `eyeLookUp${S}`, `eyeLookDown${S}`].filter((k) => shapes[k])
    if (!names.length) continue
    // Upper or lower lashes: by the whole piece (an upper lash's outer end often hooks down past the middle of the eye).
    const pieces = new Map()
    for (let i = 0; i < n; i++) {
      if (Math.abs(points[i * 3] - e.centre[0]) > 1.6 * e.rx) continue
      const t = pieces.get(island[i]) || pieces.set(island[i], { min: Infinity, max: -Infinity }).get(island[i])
      t.min = Math.min(t.min, points[i * 3 + 1])
      t.max = Math.max(t.max, points[i * 3 + 1])
    }
    const upperPiece = (i) => {
      const { min, max } = pieces.get(island[i])
      const both = max - e.centre[1] > 0.4 * e.ry && e.centre[1] - min > 0.6 * e.ryLow // one ring round the whole eye
      return both ? points[i * 3 + 1] >= e.centre[1] : (min + max) / 2 >= e.centre[1]
    }
    // the skin of each lid (what moves with it), and how much
    const edges = [true, false].map((upper) => {
      const near = []
      for (const skin of skins) {
        for (let i = 0; i < skin.points.length / 3; i++) {
          const p = [skin.points[i * 3], skin.points[i * 3 + 1], skin.points[i * 3 + 2]]
          if (Math.abs(p[0] - e.centre[0]) > 1.6 * e.rx || Math.abs(p[1] - e.centre[1]) > 3 * Math.max(e.ry, e.ryLow)) continue
          const w = C.lidWeight(p, e, upper)
          if (w > 0.05) near.push({ skin, i, p, w })
        }
      }
      return near
    })
    // the skin in front of the eye, to keep the lashes from sinking into the moved lid
    const tris = []
    for (const skin of skins) {
      const { points: q, index: tri } = skin
      const count = Math.floor((tri ? tri.length : q.length / 3) / 3)
      for (let t = 0; t < count; t++) {
        const v = [0, 1, 2].map((k) => (tri ? tri[t * 3 + k] : t * 3 + k))
        if (v.every((i) => Math.abs(q[i * 3] - e.centre[0]) < 1.8 * e.rx && Math.abs(q[i * 3 + 1] - e.centre[1]) < 3 * Math.max(e.ry, e.ryLow) && q[i * 3 + 2] > e.ball[2])) tris.push({ skin, v })
      }
    }
    for (const name of names) {
      const d = shapes[name]
      const surface = tris.map(({ skin, v }) => {
        const m = skin.shapes[name]
        return v.map((i) => [0, 1, 2].map((k) => skin.points[i * 3 + k] + (m ? m[i * 3 + k] : 0)))
      })
      const frontAt = (x, y) => {
        let z = -Infinity
        for (const [a, b, c] of surface) {
          const det = (b[1] - c[1]) * (a[0] - c[0]) + (c[0] - b[0]) * (a[1] - c[1])
          if (Math.abs(det) < 1e-14) continue
          const u = ((b[1] - c[1]) * (x - c[0]) + (c[0] - b[0]) * (y - c[1])) / det
          const w = ((c[1] - a[1]) * (x - c[0]) + (a[0] - c[0]) * (y - c[1])) / det
          if (u < -1e-6 || w < -1e-6 || u + w > 1 + 1e-6) continue
          z = Math.max(z, u * a[2] + w * b[2] + (1 - u - w) * c[2])
        }
        return z
      }
      // each point of the lash goes with the skin it sits on …
      const mine = []
      for (let i = 0; i < n; i++) {
        const p = [points[i * 3], points[i * 3 + 1], points[i * 3 + 2]]
        if (Math.abs(p[0] - e.centre[0]) > 1.6 * e.rx || Math.abs(p[1] - e.centre[1]) > 3 * Math.max(e.ry, e.ryLow)) continue
        const lid = upperPiece(i) ? 0 : 1
        if (!edges[lid].length) continue
        const away = edges[lid].map((a) => Math.hypot(p[0] - a.p[0], p[1] - a.p[1], p[2] - a.p[2]))
        const first = Math.min(...away)
        if (first > 0.5 * U) continue
        const o = [0, 0, 0]
        let sum = 0
        edges[lid].forEach((a, k) => {
          const w = Math.exp(-(((away[k] - first) / (0.04 * U)) ** 2)) * a.w * a.w
          const m = a.skin.shapes[name]
          sum += w
          if (m) for (let x = 0; x < 3; x++) o[x] += w * m[a.i * 3 + x]
        })
        mine.push({ i, p, lid, o: o.map((v) => v / sum) })
      }
      // A closed lid: the upper lashes lie along its edge.
      if (name.startsWith('eyeBlink')) {
        const lid = lowerEdge(e, skins.filter((k) => k.shapes[name]).map((k) => {
          const w = new Map()
          return {
            points: k.points.map((v, x) => v + k.shapes[name][x]),
            index: k.index,
            use: (i) => {
              if (!w.has(i)) w.set(i, C.lidWeight([k.points[i * 3], k.points[i * 3 + 1], k.points[i * 3 + 2]], e, true) > 0.1)
              return w.get(i)
            },
          }
        }))
        const upper = new Set(mine.filter((a) => a.lid === 0).map((a) => a.i))
        const lash = lowerEdge(e, [{ points, index, use: (i) => upper.has(i) }])
        if (lid && lash) {
          // each point keeps its height over the lash's own lower edge, up to the lash's usual thickness: the tail that
          // hooks down round the corner of an open eye lies flat on a closed one
          const over = mine.filter((a) => a.lid === 0).map((a) => ({ a, h: Math.max(0, a.p[1] - lash(a.p[0])) }))
          const middle = over.filter(({ a }) => Math.abs(a.p[0] - e.centre[0]) < 0.6 * e.rx).map(({ h }) => h).sort((x, y) => x - y)
          const thick = middle.length ? middle[Math.floor(middle.length * 0.9)] : Infinity
          for (const { a, h } of over) a.y = lid(a.p[0]) + Math.min(h, thick) - a.p[1]
        }
      }
      // … evened out along the lash, so it bends in one curve
      for (const a of mine) {
        const o = [0, 0, 0]
        let sum = 0
        for (const b of mine) {
          if (b.lid !== a.lid) continue
          const w = Math.exp(-(((a.p[0] - b.p[0]) / (0.04 * U)) ** 2))
          sum += w
          for (let x = 0; x < 3; x++) o[x] += w * b.o[x]
        }
        for (let x = 0; x < 3; x++) o[x] /= sum
        if (a.y !== undefined) o[1] = a.y
        if (Math.hypot(...o) > 1e-6 * U) {
          const sunk = frontAt(a.p[0] + o[0], a.p[1] + o[1]) + 0.012 * U - (a.p[2] + o[2])
          if (sunk > 0 && sunk < 0.4 * U) o[2] += sunk
        }
        d.set(o, a.i * 3)
      }
    }
  }
  return shapes
}

// computeFaceShapes(points, markers, opts):
//   opts.index     the mesh's triangle index (0, 1, 2 … for a non-indexed mesh). Lets the jaw tell touching lips apart
//                  and find teeth, tongue and eyeballs (see mouthSideField, innerMouthParts, eyeballParts)
//   opts.eyeMesh   the whole mesh is eyeballs: only looking (and a blink, when it is no real ball) moves it
//   opts.info      given { sealedMouth, innerParts, eyeParts }
//   opts.jawShare  (role 'inner': a generated mouth part) how much each vertex goes with the jaw; only the jaw moves it
//   opts.tongue    (role 'inner') the part is a tongue: tongueOut moves it too
export function computeFaceShapes(points, markers, { shapes = FACE_SHAPE_NAMES, strength = 1, index = null, eyeMesh = false, role = 'face', eyePivots = null, info = null, jawShare = null, tongue = false } = {}) {
  const n = points.length / 3
  if (eyeMesh) role = 'eye'
  if (role === 'inner') return innerJawShapes(points, markers, shapes, strength, jawShare, tongue)
  const want = new Set(shapes.filter((name) =>
    role === 'face' || (role === 'eye' && /^eye(Look|Blink)/.test(name)) || (role === 'lash' && LID_SHAPE.test(name)) ||
    (role === 'brow' && name.startsWith('brow'))))
  const out = {}
  if (info) Object.assign(info, { sealedMouth: false, innerParts: 0, eyeParts: 0 })
  if (!want.size) return out
  eyeMesh = role === 'eye'
  const C = faceContext(points, markers, { index, role, eyePivots })
  const { M, U, cx, mouthY, mouthW, mouthC, inner, eyes } = C
  const eyePart = eyes.part
  if (info) {
    info.sides = C.sides?.lower || null
    info.sealedMouth = !!C.sides?.sealed
    info.innerParts = inner ? inner.reduce((c, v) => c + (v >= 0 ? 1 : 0), 0) : 0
    info.eyeParts = eyePart ? eyePart.reduce((c, v) => c + (v >= 0 ? 1 : 0), 0) : 0
  }
  const P = (i) => [points[i * 3], points[i * 3 + 1], points[i * 3 + 2]]

  // Builds one shape from a per-vertex function returning an offset (or null).
  // `exact` shapes (a blink closes the eye exactly; the eyes turn a set amount) are not scaled by strength.
  const build = (name, fn, exact = false) => {
    if (!want.has(name)) return
    const d = out[name] || new Float32Array(n * 3)
    let moved = false
    const k = exact ? 1 : strength
    const isJaw = JAW_SHAPES.has(name)
    const isLook = name.startsWith('eyeLook')
    const isBlink = name.startsWith('eyeBlink')
    const isTongue = name === 'tongueOut'
    for (let i = 0; i < n; i++) {
      if (inner && !isJaw && !isTongue && inner[i] >= 0) continue // teeth / tongue: only the jaw (and tongueOut) moves them
      if (eyePart && eyePart[i] >= 0 && !isLook && !isBlink) continue // eyeballs: only looking moves them (and see below)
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
  const { jawWeight, mouthArea, sideOf, cornerWeight, lipWeight, browWeight, lidWeight, marginAngle, meet, edgeHeight } = C
  // `closing`: the lid is closing, so it goes no further than the other lid's edge. Skin standing well off the ball
  // (round cartoon eyes) sweeps a wider arc than the ball's surface for the same turn, and went far past the other
  // lid, folding the skin above it down over the eye.
  const turnLid = (p, e, upper, angleFn, closing = false) => {
    const w = lidWeight(p, e, upper)
    if (w <= 0) return null
    const dx = p[0] - e.centre[0]
    let ang = angleFn(dx)
    if (closing) {
      const y = p[1] - e.ball[1]
      const z = p[2] - e.ball[2]
      const rho = Math.hypot(y, z)
      // the other lid's edge, and a little past it (the lids overlap a touch as they meet)
      const stop = (upper ? -1 : 1) * (edgeHeight(e, dx, !upper) + LID_PAST * (e.ry + e.ryLow)) + e.centre[1] - e.ball[1]
      if (rho > 1e-9 && Math.abs(stop) < rho) {
        const most = Math.asin(y / rho) - Math.asin(stop / rho) // how far round it may go (+ = down)
        if (upper && -ang > most) ang = -Math.max(0, most)
        if (!upper && ang > -most) ang = Math.max(0, -most)
      }
    }
    // turning about +X by a positive angle lowers the front (see rotateAboutX), so negate to move "up" by ang
    return scale(sub(rotateAboutX(p, e.ball, -ang), p), w)
  }
  const lookOnly = (name) => eyeMesh && !name.startsWith('eyeLook')

  // ---- jaw ----
  if (!lookOnly('jaw')) {
    build('jawOpen', C.jawOpenOffset)
    build('jawForward', (p, i) => { const w = jawWeight(p, i); return w > 0 ? [0, 0, 0.12 * U * w] : null })
    build('jawLeft', (p, i) => { const w = jawWeight(p, i); return w > 0 ? [0.14 * U * w, 0, 0] : null })
    build('jawRight', (p, i) => { const w = jawWeight(p, i); return w > 0 ? [-0.14 * U * w, 0, 0] : null })
  }

  if (!eyeMesh) {
    // ---- mouth corners and lips ----
    for (const s of ['l', 'r']) {
      const S = s === 'l' ? 'Left' : 'Right'
      const sg = sideOf(s)
      const cheek = C.cheekPoint(s)
      build(`mouthSmile${S}`, (p, i) => {
        const w = cornerWeight(p, s)
        const wc = falloff(len(sub(p, cheek)), 0.55 * U) * C.half(p, s)
        if (w <= 0 && wc <= 0) return null
        // the corners rise; the lower lip only stretches out to them (lifting it, and the chin, bared the lower teeth),
        // and the middle of the upper lip rises less (it bared the gums)
        const out = C.outward(p)
        const lift = 1 - (0.5 + 0.3 * C.lowerSide(p, i)) * (1 - out)
        return [sg * 0.08 * U * w + sg * 0.02 * U * wc, 0.17 * U * w * lift + 0.06 * U * wc, -0.05 * U * w * out + 0.03 * U * wc]
      })
      // (the corners pull down; the middle of the lips mostly stays, or the upper lip slid down over its teeth)
      build(`mouthFrown${S}`, (p) => {
        const w = cornerWeight(p, s)
        return w > 0 ? [sg * 0.02 * U * w, -0.13 * U * w * (0.4 + 0.6 * C.outward(p)), -0.01 * U * w] : null
      })
      build(`mouthStretch${S}`, (p) => { const w = cornerWeight(p, s, 0.55); return w > 0 ? [sg * 0.12 * U * w, -0.05 * U * w, -0.03 * U * w * C.outward(p)] : null })
      build(`mouthUpperUp${S}`, (p, i) => { const w = lipWeight(p, i, s, false); return w > 0 ? [0, 0.1 * U * w, 0.01 * U * w] : null })
      build(`mouthLowerDown${S}`, (p, i) => { const w = lipWeight(p, i, s, true); return w > 0 ? [0, -0.1 * U * w, 0.01 * U * w] : null })
    }
    build('mouthPucker', (p) => {
      const w = mouthArea(p)
      return w > 0 ? [-(p[0] - cx) * 0.38 * w, -(p[1] - mouthY) * 0.15 * w, 0.1 * U * w] : null
    })
    build('mouthFunnel', (p, i) => {
      const w = mouthArea(p)
      if (w <= 0) return null
      const open = 1 - 2 * C.lowerSide(p, i)
      const lip = mouthArea(p, 0.45, 0.35) * C.parted(p)
      return [-(p[0] - cx) * 0.28 * w, open * 0.09 * U * lip, 0.08 * U * w]
    })
    build('mouthLeft', (p) => { const w = mouthArea(p, 0.95, 0.7); return w > 0 ? [0.14 * U * w, 0, 0] : null })
    build('mouthRight', (p) => { const w = mouthArea(p, 0.95, 0.7); return w > 0 ? [-0.14 * U * w, 0, 0] : null })

    // ---- the rest of ARKit's mouth: closing, rolling, shrugging, pressing, dimples ----
    const { lipGap } = C
    const lipTop = markers.lip_top
    const lipBot = markers.lip_bottom
    // just the lips (not the chin or the skin under the nose): by height from the lip line
    const lipsOnly = (p, lower) => {
      const d = lower ? mouthY - p[1] : p[1] - mouthY
      return 1 - smoothstep(0.9 * lipGap, 1.7 * lipGap, d)
    }
    const bothLips = (p, i, lower) => (lipWeight(p, i, 'l', lower) + lipWeight(p, i, 'r', lower)) * lipsOnly(p, lower)
    // mouthClose: used WITH jawOpen, by the same amount: the lips go back to where they meet while the jaw stays open.
    // Exactly back at the lip line, or a slit is left; the skin between the lips and the chin takes up the stretch.
    const lipToChin = Math.max(1.7 * lipGap, 0.8 * (mouthY - markers.chin[1]))
    build('mouthClose', (p, i) => {
      const o = C.jawOpenOffset(p, i)
      if (!o) return null
      const w = (1 - smoothstep(0.7 * lipGap, lipToChin, mouthY - p[1])) *
        (1 - smoothstep(mouthW / 2, mouthW / 2 + 0.45 * U, C.lateral(p))) * smoothstep(mouthC[2] - 0.8 * U, mouthC[2] - 0.35 * U, p[2])
      return w > 0 ? scale(o, -w) : null
    })
    // a lip rolls in about a line behind it: its edge goes back into the mouth, its front turns to face the other lip
    const roll = (p, i, lower) => {
      const w = bothLips(p, i, lower)
      if (w <= 0) return null
      const m = lower ? lipBot : lipTop
      const pivot = [p[0], m[1], m[2] - 0.7 * lipGap]
      return scale(sub(rotateAboutX(p, pivot, (lower ? -1 : 1) * 0.9), p), w)
    }
    build('mouthRollUpper', (p, i) => roll(p, i, false))
    build('mouthRollLower', (p, i) => roll(p, i, true))
    build('mouthShrugUpper', (p, i) => { const w = bothLips(p, i, false); return w > 0 ? [0, 0.05 * U * w, 0.03 * U * w] : null })
    // the chin muscle pushes the lower lip up and out, and the chin with it
    const chinMid = mid(lipBot, markers.chin)
    build('mouthShrugLower', (p, i) => {
      const wl = bothLips(p, i, true)
      const wc = falloff(Math.hypot((p[0] - chinMid[0]) / 1.3, p[1] - chinMid[1], (p[2] - chinMid[2]) * 0.8), 0.45 * U) * C.lowerSide(p, i)
      const w = Math.max(wl, 0.7 * wc)
      return w > 0 ? [0, 0.06 * U * w, 0.025 * U * w] : null
    })
    for (const s of ['l', 'r']) {
      const S = s === 'l' ? 'Left' : 'Right'
      const sg = sideOf(s)
      build(`mouthPress${S}`, (p, i) => {
        const wl = lipWeight(p, i, s, true) * lipsOnly(p, true)
        const wu = lipWeight(p, i, s, false) * lipsOnly(p, false)
        if (wl <= 0 && wu <= 0) return null
        return [0, 0.03 * U * wl - 0.03 * U * wu, -0.015 * U * (wl + wu)]
      })
      build(`mouthDimple${S}`, (p) => { const w = cornerWeight(p, s, 0.45); return w > 0 ? [sg * 0.04 * U * w, 0.01 * U * w, -0.07 * U * w * C.outward(p)] : null })
    }

    // ---- cheeks ----
    build('cheekPuff', (p) => {
      let o = null
      for (const s of ['l', 'r']) {
        const w = falloff(len(sub(p, C.puffPoint(s))), 0.62 * U) * C.half(p, s, 0.3)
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
      const c = C.squintPoint(s)
      build(`cheekSquint${S}`, (p) => {
        const w = falloff(len(sub(p, c)), 0.5 * U) * C.half(p, s)
        return w > 0 ? [0, 0.07 * U * w, 0.015 * U * w] : null
      })
    }

    // ---- brows ----
    build('browInnerUp', (p) => {
      const w = Math.max(browWeight(p, 'l', -0.9), browWeight(p, 'r', -0.9))
      return w > 0 ? [-(p[0] - cx) * 0.06 * w, 0.14 * U * w, 0] : null
    })
    for (const s of ['l', 'r']) {
      const S = s === 'l' ? 'Left' : 'Right'
      build(`browOuterUp${S}`, (p) => { const w = browWeight(p, s, 0.9); return w > 0 ? [0, 0.13 * U * w, 0] : null })
      build(`browDown${S}`, (p) => {
        const w = Math.max(browWeight(p, s, -0.6), browWeight(p, s, 0.4) * 0.7)
        return w > 0 ? [-sideOf(s) * 0.04 * U * w, -0.1 * U * w, 0.015 * U * w] : null
      })
    }

    // ---- eyelids ----
    for (const s of ['l', 'r']) {
      const S = s === 'l' ? 'Left' : 'Right'
      const e = M.eyes[s]
      build(`eyeBlink${S}`, (p, i) => {
        if (eyePart && eyePart[i] >= 0) return null
        const a = turnLid(p, e, true, (dx) => meet(e, dx) - LID_OVERLAP - marginAngle(e, dx, true), true)
        const b = turnLid(p, e, false, (dx) => meet(e, dx) - marginAngle(e, dx, false), true)
        return a || b ? add(a || [0, 0, 0], b || [0, 0, 0]) : null
      }, true)
      build(`eyeWide${S}`, (p) => turnLid(p, e, true, () => 0.22))
      build(`eyeSquint${S}`, (p) => {
        const b = turnLid(p, e, false, (dx) => 0.4 * (meet(e, dx) - marginAngle(e, dx, false)), true)
        const a = turnLid(p, e, true, (dx) => 0.12 * (meet(e, dx) - marginAngle(e, dx, true)), true)
        const wc = falloff(len(sub(p, [e.centre[0], e.centre[1] - e.ry - 0.2 * U, e.centre[2] - 0.05 * U])), 0.35 * U) *
          C.half(p, s) * (1 - lidWeight(p, e, false))
        let o = add(a || [0, 0, 0], b || [0, 0, 0])
        if (wc > 0) o = add(o, [0, 0.04 * U * wc, 0])
        return o
      })
    }

    // ---- nose ----
    for (const s of ['l', 'r']) {
      const S = s === 'l' ? 'Left' : 'Right'
      const c = C.nosePoint(s)
      build(`noseSneer${S}`, (p) => {
        const w = falloff(len(sub(p, c)), 0.34 * U) * C.half(p, s, 0.08)
        return w > 0 ? [0, 0.08 * U * w, 0.01 * U * w] : null
      })
    }
  }

  // ---- eyes under a closed lid: parts that are no eyeball (a flat or bulging iris, a highlight standing off it) draw
  // back as the lid comes down, or they poke out through it ----
  for (const s of ['l', 'r']) {
    if (!eyePart || eyes.radius?.[s]) continue
    build(`eyeBlink${s === 'l' ? 'Left' : 'Right'}`, (p, i) => (eyePart[i] === (s === 'l' ? 0 : 1) ? [0, 0, -0.1 * U] : null), true)
  }

  // ---- tongue ----
  if (C.tongue && !eyeMesh) {
    const tip = tongueTip(points, C.tongue)
    build('tongueOut', (p, i) => (C.tongue[i] >= 0 ? tongueOutOffset(p, C.tongue[i], M, tip) : null))
  }

  // ---- eyes looking: the eyeballs turn, and the lids follow a little when looking up or down ----
  for (const s of ['l', 'r']) {
    const S = s === 'l' ? 'Left' : 'Right'
    const e = M.eyes[s]
    const side = s === 'l' ? 0 : 1
    const pivot = eyes.pivots[s]
    const a = eyes.axes?.[s] // a squashed ball turns within its own shape: made round, turned, squashed back
    // No real eyeball on this side (flat or dome eyes, a painted iris): every eye part slides across behind the lids, as
    // the front of the eye would move, keeping its depth. Turned about the ball behind them, flat parts swung their edges
    // out through the face.
    const flat = !eyes.radius?.[s]
    const turn = (p, ax, ay) => {
      if (flat) return add(p, eyeSlide(e, ax, ay))
      if (!a) return ax ? rotateAboutX(p, pivot, ax) : rotateAboutY(p, pivot, ay)
      const q = [0, 1, 2].map((k) => (p[k] - pivot[k]) / a[k])
      const t = ax ? rotateAboutX(q, [0, 0, 0], ax) : rotateAboutY(q, [0, 0, 0], ay)
      return [0, 1, 2].map((k) => pivot[k] + t[k] * a[k])
    }
    for (const dir of ['Up', 'Down', 'In', 'Out']) {
      const name = `eyeLook${dir}${S}`
      const [ax, ay] = eyeLookAngles(name)
      build(name, (p, i) => {
        if (eyePart && eyePart[i] >= 0) {
          if (eyePart[i] !== side || eyes.stay?.[i]) return null
          return sub(turn(p, ax, ay), p)
        }
        if (eyeMesh) return null
        if (dir === 'Up') return turnLid(p, e, true, () => 0.12)
        if (dir === 'Down') {
          const a = turnLid(p, e, true, () => -0.2)
          const b = turnLid(p, e, false, () => -0.08)
          return a || b ? add(a || [0, 0, 0], b || [0, 0, 0]) : null
        }
        return null
      }, true)
    }
  }

  return out
}

// ---- A mesh holding several parts ---------------------------------------------------------------------------------------
// One mesh with several materials can be the whole face: skin, lashes, eyes, brows, teeth (common in FBX and many
// exporters). mix = { of: per-vertex index into list, list: [role] } (faceRig.js partRoles) gives each vertex the
// role of its part; each role is worked out over the whole mesh (so the joins and islands are the same) and every
// vertex takes its own role's result. mix null: the mesh is one part (opts.role).
export function computeFaceShapesMixed(points, markers, opts = {}, mix = null) {
  const info = opts.info || {}
  const out = faceShapesByRole(points, markers, { ...opts, info }, mix)
  const lead = seamLeaders(points, opts.index, 0, info.sides || null)
  if (lead) for (const d of Object.values(out)) followSeams(d, lead, 3)
  return out
}

function faceShapesByRole(points, markers, opts, mix) {
  if (!mix || mix.list.length < 2) return computeFaceShapes(points, markers, mix ? { ...opts, role: mix.list[0] } : opts)
  const n = points.length / 3
  const out = {}
  mix.list.forEach((role, r) => {
    const part = computeFaceShapes(points, markers, { ...opts, role, info: role === 'face' ? opts.info : null })
    for (const [name, d] of Object.entries(part)) {
      let o = out[name]
      for (let i = 0; i < n; i++) {
        if (mix.of[i] !== r || !(d[i * 3] || d[i * 3 + 1] || d[i * 3 + 2])) continue
        o ||= out[name] = new Float32Array(n * 3)
        o[i * 3] = d[i * 3]
        o[i * 3 + 1] = d[i * 3 + 1]
        o[i * 3 + 2] = d[i * 3 + 2]
      }
    }
  })
  return out
}

// ---- The bone version --------------------------------------------------------------------------------------------------
// Face bones, all under the character's head bone (the lower lips under the jaw, so they ride along when it opens).
// They only ever TURN (no bone is moved), so they key, export to BVH and pose like any body bone. A bone whose part of
// the face should slide (a brow going up) has its pivot well behind that spot, so turning it swings the spot along.
// Every bone's rest orientation lines up with face space: turning about X means the same for all of them.
export const FACE_BONES = [
  { name: 'Face_Jaw', parent: null, label: 'Jaw' },
  { name: 'Face_LipLower_L', parent: 'Face_Jaw', label: 'Lower lip (left)' },
  { name: 'Face_LipLower_R', parent: 'Face_Jaw', label: 'Lower lip (right)' },
  { name: 'Face_Tongue', parent: 'Face_Jaw', label: 'Tongue' },
  { name: 'Face_LipUpper_L', parent: null, label: 'Upper lip (left)' },
  { name: 'Face_LipUpper_R', parent: null, label: 'Upper lip (right)' },
  { name: 'Face_MouthCorner_L', parent: null, label: 'Mouth corner (left)' },
  { name: 'Face_MouthCorner_R', parent: null, label: 'Mouth corner (right)' },
  { name: 'Face_Cheek_L', parent: null, label: 'Cheek (left)' },
  { name: 'Face_Cheek_R', parent: null, label: 'Cheek (right)' },
  { name: 'Face_Nose_L', parent: null, label: 'Nose (left)' },
  { name: 'Face_Nose_R', parent: null, label: 'Nose (right)' },
  { name: 'Face_BrowInner_L', parent: null, label: 'Inner brow (left)' },
  { name: 'Face_BrowInner_R', parent: null, label: 'Inner brow (right)' },
  { name: 'Face_BrowOuter_L', parent: null, label: 'Outer brow (left)' },
  { name: 'Face_BrowOuter_R', parent: null, label: 'Outer brow (right)' },
  { name: 'Face_LidUpper_L', parent: null, label: 'Upper eyelid (left)' },
  { name: 'Face_LidUpper_R', parent: null, label: 'Upper eyelid (right)' },
  { name: 'Face_LidLower_L', parent: null, label: 'Lower eyelid (left)' },
  { name: 'Face_LidLower_R', parent: null, label: 'Lower eyelid (right)' },
  { name: 'Face_Eye_L', parent: null, label: 'Eye (left)' },
  { name: 'Face_Eye_R', parent: null, label: 'Eye (right)' },
]
export const FACE_BONE_NAMES = FACE_BONES.map((b) => b.name)
const BONE = Object.fromEntries(FACE_BONE_NAMES.map((n, i) => [n, i]))

// Eyes looked for and no eyeball found on this side.
const slidingEye = (eyePivots, s) => !!eyePivots?.radius && !eyePivots.radius[s]

// Where a tongue usually sits: behind the lips, a little below the lip line.
function tongueSpot(M) {
  return [M.cx, M.mouthY - 0.12 * M.U, M.mouthC[2] - 0.45 * M.U]
}

function midPointOf(a, b) {
  return [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2]
}

// Where each face bone turns from (`pivot`) and the spot it is there to move (`tip`), in face space.
// `eyePivots` = the eyeballs' centres, when they were found in the mesh.
// version: rigs saved by older versions of the app (1) keep the pivots their clips were made with.
export function faceBoneLayout(markers, eyePivots = null, { version = 2 } = {}) {
  const C = faceContext(new Float32Array(0), markers)
  const { M, U } = C
  const depth = 0.7 * U // how far behind its spot a sliding bone turns from
  const slide = (tip) => ({ pivot: [tip[0], tip[1], tip[2] - depth], tip: [...tip] })
  const out = { Face_Jaw: { pivot: jawOpenPivot(markers).pivot, tip: [...markers.chin] } }
  // The tongue only turns too: from far below it and in front, so a small turn carries it up over the lower teeth and
  // lip and forward out of the mouth.
  const tongue = tongueSpot(M)
  out.Face_Tongue = { pivot: version < 2 ? [tongue[0], tongue[1] - 3 * U, tongue[2]] : [tongue[0], tongue[1] - 2.9 * U, tongue[2] + 1.4 * U], tip: tongue }
  for (const s of ['l', 'r']) {
    const S = s.toUpperCase()
    const corner = markers[`mouth_${s}`]
    const e = M.eyes[s]
    out[`Face_LipLower_${S}`] = slide(midPointOf(markers.lip_bottom, corner))
    out[`Face_LipUpper_${S}`] = slide(midPointOf(markers.lip_top, corner))
    out[`Face_MouthCorner_${S}`] = slide(corner)
    out[`Face_Cheek_${S}`] = slide(C.cheekPoint(s))
    out[`Face_Nose_${S}`] = slide(C.nosePoint(s))
    out[`Face_BrowInner_${S}`] = slide(C.browPoint(s, -0.9))
    out[`Face_BrowOuter_${S}`] = slide(C.browPoint(s, 0.9))
    out[`Face_LidUpper_${S}`] = { pivot: [...e.ball], tip: [e.centre[0], e.centre[1] + e.ry, e.centre[2]] }
    out[`Face_LidLower_${S}`] = { pivot: [...e.ball], tip: [e.centre[0], e.centre[1] - e.ryLow, e.centre[2]] }
    const ball = eyePivots?.[s] ? [...eyePivots[s]] : [...e.ball]
    // An eye that is no ball (a flat or dome eye, a loose iris) slides behind the lids: it turns from far behind. Turned
    // about the ball it would sit on, the iris cut into the white.
    const far = version >= 2 && slidingEye(eyePivots, s) ? 3 * U : 0
    out[`Face_Eye_${S}`] = { pivot: [ball[0], ball[1], ball[2] - far], tip: [ball[0], ball[1], ball[2] + e.r] }
  }
  return out
}

// How much each vertex belongs to each face bone: Float32Array(n * FACE_BONES.length), each vertex's total ≤ 1 (the
// rest stays with the bones it had). Filled in priority order (eyes, lids, corners, lips, nose, brows, cheeks, jaw) so
// overlapping areas share sensibly. Also returns the eyeballs' centres for the eye bones.
export function computeFaceBoneWeights(points, markers, { index = null, eyeMesh = false, role = 'face', eyePivots = null, info = null, jawShare = null, tongue = false } = {}) {
  const n = points.length / 3
  const K = FACE_BONES.length
  const weights = new Float32Array(n * K)
  if (role === 'inner') {
    // a generated mouth part: each vertex's own share goes to the jaw, the rest stays with the head
    const jaw = BONE.Face_Jaw
    const along = tongue ? tongueAlong(points) : null
    for (let i = 0; i < n; i++) {
      const share = Math.min(1, Math.max(0, jawShare ? jawShare[i] : 0))
      // a tongue: its tip all on the tongue bone (the jaw's child), its root partly on the jaw, so it stretches out
      const tw = along ? share * tongueBoneShare(along[i]) : 0
      weights[i * K + BONE.Face_Tongue] = tw
      weights[i * K + jaw] = share - tw
    }
    if (info) Object.assign(info, { sealedMouth: false, innerParts: 0, eyeParts: 0 })
    return { weights, eyePivots: null, wholeBall: { l: false, r: false } }
  }
  if (eyeMesh) role = 'eye'
  if (role === 'fixed') {
    if (info) Object.assign(info, { sealedMouth: false, innerParts: 0, eyeParts: 0 })
    return { weights, eyePivots: null }
  }
  eyeMesh = role === 'eye'
  const C = faceContext(points, markers, { index, role, eyePivots })
  const { M, inner, eyes } = C
  if (info) {
    info.sides = C.sides?.lower || null
    info.sealedMouth = !!C.sides?.sealed
    info.innerParts = inner ? inner.reduce((c, v) => c + (v >= 0 ? 1 : 0), 0) : 0
    info.eyeParts = eyes.part ? eyes.part.reduce((c, v) => c + (v >= 0 ? 1 : 0), 0) : 0
  }
  // One bone turns a whole lid by one angle, but an almond lid needs less turn towards its corners: the weight carries
  // that, so a blink still closes the lid along its whole width.
  const lidProfile = (e, dx, upper) => {
    const need = (x) => upper ? C.meet(e, x) - LID_OVERLAP - C.marginAngle(e, x, true) : C.meet(e, x) - C.marginAngle(e, x, false)
    const mid = need(0)
    return Math.abs(mid) > 1e-6 ? Math.min(1, Math.max(0, need(dx) / mid)) : 0
  }
  for (let i = 0; i < n; i++) {
    const p = [points[i * 3], points[i * 3 + 1], points[i * 3 + 2]]
    const o = i * K
    let left = 1
    const take = (bone, w) => {
      if (!(w > 1e-4) || left <= 0) return
      const t = Math.min(left, w)
      weights[o + BONE[bone]] += t
      left -= t
    }
    const eyeSide = eyes.part ? eyes.part[i] : -1
    if (eyeSide >= 0) {
      if (!eyes.stay?.[i]) take(eyeSide === 0 ? 'Face_Eye_L' : 'Face_Eye_R', 1) // a flat eye's white stays with the head
      continue
    }
    if (eyeMesh) continue
    if (inner && inner[i] >= 0) {
      if (C.tongue && C.tongue[i] >= 0) take('Face_Tongue', tongueBoneShare(C.tongue[i]))
      take('Face_Jaw', C.jawWeight(p, i))
      continue
    }
    if (role === 'brow') {
      for (const s of ['l', 'r']) {
        const S = s.toUpperCase()
        take(`Face_BrowInner_${S}`, C.browWeight(p, s, -0.9))
        take(`Face_BrowOuter_${S}`, C.browWeight(p, s, 0.9))
      }
      continue
    }
    for (const s of ['l', 'r']) {
      const S = s.toUpperCase()
      const e = M.eyes[s]
      const dx = p[0] - e.centre[0]
      take(`Face_LidUpper_${S}`, C.lidWeight(p, e, true) * lidProfile(e, dx, true))
      take(`Face_LidLower_${S}`, C.lidWeight(p, e, false) * lidProfile(e, dx, false))
    }
    if (role === 'lash') continue
    // ---- mouth and jaw ----
    // The jaw's share comes first and stays in the jaw's chain: the lower-lip bones are the jaw's children, so a
    // vertex on them still drops with it (a lip weighted to a head-parented bone stays shut when the jaw opens).
    // The mouth corners (head children) take that share only near the corner, where they drop with the jaw
    // themselves (part of the way); across the lips they took it and held the lower lip shut.
    // The lip bones follow the corners' smiles instead, so the lips still move with them.
    const jaw = Math.min(left, C.jawWeight(p, i))
    // (on a small mouth they reach less far, or they pull the upper lip down everywhere but its middle: a peak)
    const reach = Math.min(0.4, 0.5 * C.mouthW / C.U)
    const cl = C.cornerWeight(p, 'l', reach)
    const cr = C.cornerWeight(p, 'r', reach)
    const cmax = Math.max(cl, cr)
    const corners = Math.max(0, Math.min(cl + cr, left - jaw + 0.4 * jaw * cmax * cmax))
    if (corners > 1e-4) {
      take('Face_MouthCorner_L', (corners * cl) / (cl + cr))
      take('Face_MouthCorner_R', (corners * cr) / (cl + cr))
    }
    let jawLeft = Math.min(jaw, left)
    for (const s of ['l', 'r']) {
      const w = Math.min(jawLeft, C.lipWeight(p, i, s, true))
      if (w > 1e-4) {
        take(`Face_LipLower_${s.toUpperCase()}`, w)
        jawLeft -= w
      }
    }
    take('Face_Jaw', jawLeft)
    for (const s of ['l', 'r']) take(`Face_LipUpper_${s.toUpperCase()}`, C.lipWeight(p, i, s, false))
    for (const s of ['l', 'r']) take(`Face_Nose_${s.toUpperCase()}`, falloff(len(sub(p, C.nosePoint(s))), 0.34 * C.U) * C.half(p, s, 0.08))
    for (const s of ['l', 'r']) {
      const S = s.toUpperCase()
      take(`Face_BrowInner_${S}`, C.browWeight(p, s, -0.9))
      take(`Face_BrowOuter_${S}`, C.browWeight(p, s, 0.9))
    }
    for (const s of ['l', 'r']) {
      const w = Math.max(
        falloff(len(sub(p, C.cheekPoint(s))), 0.5 * C.U),
        falloff(len(sub(p, C.puffPoint(s))), 0.55 * C.U),
      ) * C.half(p, s, 0.2)
      take(`Face_Cheek_${s.toUpperCase()}`, w * 0.8)
    }
  }
  return { weights, eyePivots: eyes.pivots, wholeBall: eyes.wholeBall }
}

function tongueBoneShare(t) {
  return 0.35 + 0.65 * t
}

// The bone weights of a mesh holding several parts (see computeFaceShapesMixed).
export function computeFaceBoneWeightsMixed(points, markers, opts = {}, mix = null) {
  const info = opts.info || {}
  const res = faceBoneWeightsByRole(points, markers, { ...opts, info }, mix)
  const lead = seamLeaders(points, opts.index, 0, info.sides || null)
  if (lead) followSeams(res.weights, lead, FACE_BONES.length)
  return res
}

function faceBoneWeightsByRole(points, markers, opts, mix) {
  if (!mix || mix.list.length < 2) return computeFaceBoneWeights(points, markers, mix ? { ...opts, role: mix.list[0] } : opts)
  const n = points.length / 3
  const K = FACE_BONES.length
  const weights = new Float32Array(n * K)
  let res = null
  mix.list.forEach((role, r) => {
    const part = computeFaceBoneWeights(points, markers, { ...opts, role, info: role === 'face' ? opts.info : null })
    if (role === 'face' || !res) res = part
    for (let i = 0; i < n; i++) {
      if (mix.of[i] !== r) continue
      for (let k = 0; k < K; k++) weights[i * K + k] = part.weights[i * K + k]
    }
  })
  return { ...res, weights }
}

// Where the eyes turn from, the same for every mesh of the face: the middle of a real eyeball when one of the meshes
// has one, otherwise the ball behind the eye markers. rows: [{ points, index, role }].
export function faceEyePivots(rows, markers) {
  const M = faceMeasures(markers)
  const out = { l: [...M.eyes.l.ball], r: [...M.eyes.r.ball], axes: { l: null, r: null }, radius: { l: null, r: null } }
  const found = { l: false, r: false }
  for (const row of rows) {
    if (row.role !== 'eye' && row.role !== 'face') continue
    if (row.role === 'face' && !row.index) continue
    const { pivots, wholeBall, axes, radius } = eyeballParts(row.points, row.index, markers, M, { wholeMesh: row.role === 'eye' })
    for (const s of ['l', 'r']) {
      if (wholeBall[s] && !found[s]) {
        out[s] = pivots[s]
        out.axes[s] = axes[s]
        out.radius[s] = radius[s]
        found[s] = true
      }
    }
  }
  return out
}

const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]

// What each ARKit shape does to the face bones at full value: { shape: { bone: [x, y, z] } }, a turn (axis × angle,
// radians) about the bone's own axes, which are face space. It mirrors the shape keys: where a shape slides part of the
// face, its bone turns by the amount that carries the bone's spot that far.
export function faceBonePoses(markers, strength = 1, eyePivots = null, { version = 2 } = {}) {
  const C = faceContext(new Float32Array(0), markers)
  const { M, U, cx } = C
  const layout = faceBoneLayout(markers, eyePivots, { version })
  const raw = {} // shape → bone → { rot, move }
  const put = (shape, bone, { rot = [0, 0, 0], move = [0, 0, 0] }, exact = false) => {
    const k = exact ? 1 : strength
    raw[shape] ||= {}
    const o = (raw[shape][bone] ||= { rot: [0, 0, 0], move: [0, 0, 0] })
    for (let a = 0; a < 3; a++) {
      o.rot[a] += rot[a] * k
      o.move[a] += move[a] * k
    }
  }
  const jo = jawOpenPivot(markers)
  put('jawOpen', 'Face_Jaw', { rot: [jo.angle, 0, 0] })
  put('jawForward', 'Face_Jaw', { move: [0, 0, 0.12 * U] })
  put('jawLeft', 'Face_Jaw', { move: [0.14 * U, 0, 0] })
  put('jawRight', 'Face_Jaw', { move: [-0.14 * U, 0, 0] })
  // The mouth corners hang from the head, so they are told to go part of the jaw's way themselves
  // (more would drag the upper lip down over the teeth: the corner bone holds both lips' corners, which have a share
  // of the jaw as well).
  for (const s of ['l', 'r']) {
    const b = `Face_MouthCorner_${s.toUpperCase()}`
    const c = layout[b].tip
    put('jawOpen', b, { move: scale(sub(rotateAboutX(c, jo.pivot, jo.angle), c), 0.25) })
    put('jawForward', b, { move: [0, 0, 0.06 * U] })
    put('jawLeft', b, { move: [0.07 * U, 0, 0] })
    put('jawRight', b, { move: [-0.07 * U, 0, 0] })
  }
  for (const b of ['Face_MouthCorner_L', 'Face_MouthCorner_R', 'Face_LipUpper_L', 'Face_LipUpper_R', 'Face_LipLower_L', 'Face_LipLower_R']) {
    const px = layout[b].tip[0] - cx
    const lip = b.includes('Upper') ? 1 : b.includes('Lower') ? -1 : 0
    put('mouthPucker', b, { move: [-px * 0.38, 0, 0.1 * U] })
    put('mouthFunnel', b, { move: [-px * 0.28, lip * 0.09 * U, 0.08 * U] })
    put('mouthLeft', b, { move: [0.14 * U, 0, 0] })
    put('mouthRight', b, { move: [-0.14 * U, 0, 0] })
    if (lip) put('cheekPuff', b, { move: [0, 0, 0.04 * U] })
  }
  for (const s of ['l', 'r']) {
    const S = s === 'l' ? 'Left' : 'Right'
    const B = s.toUpperCase()
    const sg = s === 'l' ? 1 : -1
    const e = M.eyes[s]
    put('browInnerUp', `Face_BrowInner_${B}`, { move: [-(layout[`Face_BrowInner_${B}`].tip[0] - cx) * 0.06, 0.14 * U, 0] })
    // The corners lead; the lip bones (halfway to the middle) follow part of the way, so the whole lip line bends.
    const corner = (shape, move) => {
      put(shape, `Face_MouthCorner_${B}`, { move })
      put(shape, `Face_LipUpper_${B}`, { move: move.map((v) => v * 0.5) })
      put(shape, `Face_LipLower_${B}`, { move: move.map((v) => v * 0.65) }) // the lower lip's corner is mostly the jaw's
    }
    corner(`mouthSmile${S}`, [sg * 0.08 * U, 0.17 * U, -0.05 * U])
    // (the lower lip only stretches out to the rising corner: take most of its lift back)
    put(`mouthSmile${S}`, `Face_LipLower_${B}`, { move: [0, -0.65 * 0.17 * U * 0.7, 0.65 * 0.05 * U] })
    put(`mouthSmile${S}`, `Face_Cheek_${B}`, { move: [sg * 0.02 * U, 0.06 * U, 0.03 * U] })
    corner(`mouthFrown${S}`, [sg * 0.02 * U, -0.13 * U, -0.01 * U])
    corner(`mouthStretch${S}`, [sg * 0.12 * U, -0.05 * U, -0.03 * U])
    put(`mouthUpperUp${S}`, `Face_LipUpper_${B}`, { move: [0, 0.1 * U, 0.01 * U] })
    put(`mouthLowerDown${S}`, `Face_LipLower_${B}`, { move: [0, -0.1 * U, 0.01 * U] })
    put('cheekPuff', `Face_Cheek_${B}`, { move: [sg * 0.1 * U, 0, 0.08 * U] })
    put(`cheekSquint${S}`, `Face_Cheek_${B}`, { move: [0, 0.07 * U, 0.015 * U] })
    put(`noseSneer${S}`, `Face_Nose_${B}`, { move: [0, 0.08 * U, 0.01 * U] })
    put(`browOuterUp${S}`, `Face_BrowOuter_${B}`, { move: [0, 0.13 * U, 0] })
    put(`browDown${S}`, `Face_BrowInner_${B}`, { move: [-sg * 0.04 * U, -0.1 * U, 0.015 * U] })
    put(`browDown${S}`, `Face_BrowOuter_${B}`, { move: [-sg * 0.03 * U, -0.07 * U, 0.01 * U] })
    // Lids: the turn the middle of the lid needs (the weights scale it down towards the corners). A +X turn lowers
    // the front, the opposite sign to the shape keys' "up by ang".
    const upClose = -(C.meet(e, 0) - LID_OVERLAP - C.marginAngle(e, 0, true))
    const loClose = -(C.meet(e, 0) - C.marginAngle(e, 0, false))
    put(`eyeBlink${S}`, `Face_LidUpper_${B}`, { rot: [upClose, 0, 0] }, true)
    put(`eyeBlink${S}`, `Face_LidLower_${B}`, { rot: [loClose, 0, 0] }, true)
    put(`eyeWide${S}`, `Face_LidUpper_${B}`, { rot: [-0.22, 0, 0] })
    put(`eyeSquint${S}`, `Face_LidLower_${B}`, { rot: [0.4 * loClose, 0, 0] })
    put(`eyeSquint${S}`, `Face_LidUpper_${B}`, { rot: [0.12 * upClose, 0, 0] })
    put(`eyeSquint${S}`, `Face_Cheek_${B}`, { move: [0, 0.04 * U, 0] })
    for (const dir of ['Up', 'Down', 'In', 'Out']) {
      const name = `eyeLook${dir}${S}`
      const [ax, ay] = eyeLookAngles(name)
      put(name, `Face_Eye_${B}`, version >= 2 && slidingEye(eyePivots, s) ? { move: eyeSlide(e, ax, ay) } : { rot: [ax, ay, 0] }, true)
      if (dir === 'Up') put(name, `Face_LidUpper_${B}`, { rot: [-0.12, 0, 0] }, true)
      if (dir === 'Down') {
        put(name, `Face_LidUpper_${B}`, { rot: [0.2, 0, 0] }, true)
        put(name, `Face_LidLower_${B}`, { rot: [0.08, 0, 0] }, true)
      }
    }
  }
  // ---- the rest of ARKit's mouth ----
  for (const s of ['l', 'r']) {
    const B = s.toUpperCase()
    const S = s === 'l' ? 'Left' : 'Right'
    const sg = s === 'l' ? 1 : -1
    // mouthClose: the lower lip goes back up as far as the jaw took it (it rides on the jaw; a little further, as the
    // skin of the lip is not all this bone's)
    const lo = layout[`Face_LipLower_${B}`].tip
    put('mouthClose', `Face_LipLower_${B}`, { move: scale(sub(rotateAboutX(lo, jo.pivot, jo.angle), lo), -1.25) })
    put('mouthClose', `Face_LipUpper_${B}`, { move: [0, -0.02 * U, 0] })
    put('mouthClose', `Face_MouthCorner_${B}`, { move: scale(sub(rotateAboutX(layout[`Face_MouthCorner_${B}`].tip, jo.pivot, jo.angle), layout[`Face_MouthCorner_${B}`].tip), -0.25) })
    // a bone only turns its lip as a whole, so rolling in is the lips tucking in towards each other
    put('mouthRollUpper', `Face_LipUpper_${B}`, { move: [0, -0.4 * C.lipGap, -0.03 * U] })
    put('mouthRollLower', `Face_LipLower_${B}`, { move: [0, 0.4 * C.lipGap, -0.03 * U] })
    put('mouthShrugUpper', `Face_LipUpper_${B}`, { move: [0, 0.05 * U, 0.03 * U] })
    put('mouthShrugLower', `Face_LipLower_${B}`, { move: [0, 0.06 * U, 0.025 * U] })
    put(`mouthPress${S}`, `Face_LipUpper_${B}`, { move: [0, -0.03 * U, -0.015 * U] })
    put(`mouthPress${S}`, `Face_LipLower_${B}`, { move: [0, 0.03 * U, -0.015 * U] })
    put(`mouthDimple${S}`, `Face_MouthCorner_${B}`, { move: [sg * 0.04 * U, 0.01 * U, -0.07 * U] })
  }
  put('tongueOut', 'Face_Tongue', { move: [0, version < 2 ? -0.03 * U : 0.29 * U, 0.6 * U] })

  // Slides → turns: the smallest turn about the pivot that carries the tip by `move` (ω = r × d / |r|²). The part of a
  // slide straight along the bone (towards / away from its pivot) cannot be made by turning, and is left out.
  const out = {}
  for (const [shape, bones] of Object.entries(raw)) {
    out[shape] = {}
    for (const [bone, { rot, move }] of Object.entries(bones)) {
      const r = sub(layout[bone].tip, layout[bone].pivot)
      const rr = r[0] * r[0] + r[1] * r[1] + r[2] * r[2] || 1
      const w = cross(r, move)
      out[shape][bone] = [rot[0] + w[0] / rr, rot[1] + w[1] / rr, rot[2] + w[2] / rr]
    }
  }
  return out
}

// Adds up ARKit values into one turn per bone: { bone: [x, y, z] } (small turns add up as vectors).
export function mixFaceBonePose(poses, values) {
  const out = {}
  const entries = values instanceof Map ? values.entries() : Object.entries(values || {})
  for (const [shape, v] of entries) {
    const k = Number(v)
    if (!k || !poses[shape]) continue
    for (const [bone, t] of Object.entries(poses[shape])) {
      const o = (out[bone] ||= [0, 0, 0])
      for (let a = 0; a < 3; a++) o[a] += t[a] * k
    }
  }
  return out
}

// ---- Normals for a moved shape ----------------------------------------------------------------------------------
// Vertices at the same spot (split UV seams) share one normal, so the seams don't turn into hard edges.
// Pieces of one mesh that meet at a seam of their own copies of the same vertices (an inner lip surface modelled as its
// own piece, butted against the face skin) must move together there, or the face tears along the seam. Each piece's
// movement is worked out on its own, so a copy can be given another movement from the copy beside it.
// Returns, for each vertex, the vertex whose movement it takes: the copy at the same spot in the biggest piece there,
// for a vertex of a fragment (a few triangles; itself otherwise), or null when no pieces meet like that. Copies within one piece (lips
// split on purpose, texture seams) are left alone. index: triangle vertex indices; tol: how near counts as the same spot
// (only the same spot by default: where the lips nearly touch at the corners, anything wider glues them shut).
// sides (optional): per vertex, which side of the mouth it is on (see mouthSideField; null: there is no mouth here).
// A face whose texture is in many small patches is all fragments: with the sides known, every vertex just goes with the
// copies at its own spot that are on its own lip.
export function seamLeaders(points, index, tol = 0, sides = undefined) {
  if (!index?.length) return null
  const n = points.length / 3
  const parent = new Int32Array(n).map((_, i) => i)
  const find = (x) => {
    while (parent[x] !== x) x = parent[x] = parent[parent[x]]
    return x
  }
  for (let t = 0; t + 2 < index.length; t += 3) {
    const a = find(index[t]), b = find(index[t + 1]), c = find(index[t + 2])
    parent[b] = a
    parent[find(c)] = a
  }
  const piece = new Int32Array(n)
  const size = new Int32Array(n)
  const used = new Uint8Array(n)
  for (const i of index) used[i] = 1
  for (let i = 0; i < n; i++) if (used[i]) size[(piece[i] = find(i))]++
  for (let i = 0; i < n; i++) if (!used[i]) piece[i] = find(i)
  // spots: vertices at the same place, or within `tol` of each other (seams that were not snapped exactly)
  const spot = new Int32Array(n).map((_, i) => i)
  const root = (x) => {
    while (spot[x] !== x) x = spot[x] = spot[spot[x]]
    return x
  }
  const cell = tol > 0 ? tol : 1e-5
  const grid = new Map()
  const at = (i) => [Math.floor(points[i * 3] / cell), Math.floor(points[i * 3 + 1] / cell), Math.floor(points[i * 3 + 2] / cell)]
  for (let i = 0; i < n; i++) {
    const [x, y, z] = at(i)
    const k = `${x},${y},${z}`
    if (!grid.has(k)) grid.set(k, [])
    grid.get(k).push(i)
  }
  const near2 = Math.max(tol, 1e-5) ** 2
  for (let i = 0; i < n; i++) {
    const [x, y, z] = at(i)
    for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) for (let dz = -1; dz <= 1; dz++) {
      for (const j of grid.get(`${x + dx},${y + dy},${z + dz}`) || []) {
        if (j <= i || piece[j] === piece[i]) continue
        const ex = points[i * 3] - points[j * 3], ey = points[i * 3 + 1] - points[j * 3 + 1], ez = points[i * 3 + 2] - points[j * 3 + 2]
        if (ex * ex + ey * ey + ez * ez <= near2) spot[root(j)] = root(i)
      }
    }
  }
  // the vertices at each spot
  const members = new Map()
  for (let i = 0; i < n; i++) {
    if (!used[i]) continue
    const r = root(i)
    if (!members.has(r)) members.set(r, [])
    members.get(r).push(i)
  }
  if (sides !== undefined) return spotLeaders({ n, piece, size, members, sides })
  // each fragment goes with ONE bigger piece: the one it shares the most spots with (a part before another fragment, a
  // bigger one among equals). Glued to two (the upper lip at one corner, the lower at another) it would stretch.
  const shares = new Map() // fragment piece → Map(other piece → spots shared)
  for (const list of members.values()) {
    for (const i of list) {
      if (size[piece[i]] > FRAGMENT) continue
      let m = shares.get(piece[i])
      if (!m) shares.set(piece[i], (m = new Map()))
      for (const j of new Set(list.map((x) => piece[x]))) if (j !== piece[i]) m.set(j, (m.get(j) || 0) + 1)
    }
  }
  const withPiece = new Map()
  for (const [p, m] of shares) {
    let best = -1
    const rank = (q) => [size[q] > FRAGMENT ? 1 : 0, m.get(q), size[q]]
    for (const q of m.keys()) {
      if (size[q] < size[p] || (size[q] === size[p] && q > p)) continue // only ever towards the bigger piece
      if (best < 0) { best = q; continue }
      const A = rank(q), B = rank(best)
      if (A[0] > B[0] || (A[0] === B[0] && (A[1] > B[1] || (A[1] === B[1] && A[2] > B[2])))) best = q
    }
    if (best >= 0) withPiece.set(p, best)
  }
  const lead = new Int32Array(n).map((_, i) => i)
  for (let i = 0; i < n; i++) {
    const q = used[i] ? withPiece.get(piece[i]) : undefined
    if (q === undefined) continue
    const b = members.get(root(i)).find((j) => piece[j] === q)
    if (b !== undefined) lead[i] = b
  }
  // the rest of a fragment (corners it shares with nothing, or only with another piece) moves with it as one
  const anchor = new Map()
  for (let i = 0; i < n; i++) if (lead[i] !== i && withPiece.has(piece[i]) && !anchor.has(piece[i])) anchor.set(piece[i], lead[i])
  for (let i = 0; i < n; i++) {
    if (!used[i] || lead[i] !== i) continue
    const a = anchor.get(piece[i])
    if (a === undefined) continue
    lead[i] = a
  }
  // a fragment that goes with another fragment ends up with what that one goes with
  let any = false
  for (let i = 0; i < n; i++) {
    let j = lead[i]
    for (let k = 0; k < 16 && lead[j] !== j; k++) j = lead[j]
    lead[i] = j
    if (j !== i) any = true
  }
  return any ? lead : null
}

// seamLeaders when the sides of the mouth are known.
function spotLeaders({ n, piece, size, members, sides }) {
  const apart = (a, b) => a >= 0 && b >= 0 && Math.abs(a - b) > 0.5
  const side = (i) => (sides ? sides[i] : -1)
  const lead = new Int32Array(n).map((_, i) => i)
  // the copy in the biggest piece at the same spot, on the same lip
  for (const list of members.values()) {
    if (list.length < 2) continue
    const order = [...list].sort((a, b) => size[piece[b]] - size[piece[a]] || a - b)
    for (const i of order) lead[i] = order.find((j) => !apart(side(i), side(j)))
  }
  return lead.some((j, i) => j !== i) ? lead : null
}

// A piece this small (vertices) is a fragment of the surface around it, not a part with a movement of its own. Bigger
// pieces meeting at a seam keep their own: a lower lip modelled apart from the upper lip must still part from it.
const FRAGMENT = 12

// Copies each vertex's `stride` values from its seamLeaders vertex.
export function followSeams(values, lead, stride) {
  for (let i = 0; i < lead.length; i++) {
    const b = lead[i]
    if (b === i) continue
    for (let k = 0; k < stride; k++) values[i * stride + k] = values[b * stride + k]
  }
}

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

// ---- Markers from separate face parts ----------------------------------------------------------------------------------
// When the face comes in parts (eyes, brows, mouth inside as their own meshes or materials), those parts say exactly
// where the features are, which beats guessing from the skin's shape (a flat anime face has hardly any).
// parts: [{ points (face space), kind: 'eye' | 'eyewhite' | 'opening' | 'brow' | 'brow?' | 'mouth' | 'teeth' }]
// ---- Openings in the skin ------------------------------------------------------------------------------------------------
// The open edges of a mesh (edges only one triangle uses), joined into loops: the rim of every hole (eyes, mouth, neck).
// keep(t): which triangles count (a face mesh with several materials: just the skin's). Vertices at the same spot count
// as one, so UV seams don't open. Returns [{ verts: [vertex ids], box: { min, max }, cycle }], where cycle is the
// rim's vertices in order round it (null where the rim touches itself and has no one order).
export function openEdgeLoops(points, index, keep = null) {
  if (!index) return []
  const n = points.length / 3
  let span = 0
  for (let i = 0; i < points.length; i++) span = Math.max(span, Math.abs(points[i]))
  const q = Math.max(1e-9, 1e-6 * span)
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
    const k = A < B ? A * n + B : B * n + A
    edges.set(k, (edges.get(k) || 0) + 1)
  }
  for (let t = 0; t + 2 < index.length; t += 3) {
    if (keep && !keep(t / 3)) continue
    add(index[t], index[t + 1])
    add(index[t + 1], index[t + 2])
    add(index[t + 2], index[t])
  }
  const parent = new Map()
  const next = new Map() // vertex → its neighbours along open edges
  const find = (v) => {
    while (parent.get(v) !== v) {
      parent.set(v, parent.get(parent.get(v)))
      v = parent.get(v)
    }
    return v
  }
  for (const [k, count] of edges) {
    if (count !== 1) continue
    const a = Math.floor(k / n)
    const b = k % n
    if (!next.has(a)) next.set(a, [])
    if (!next.has(b)) next.set(b, [])
    next.get(a).push(b)
    next.get(b).push(a)
    for (const v of [a, b]) if (!parent.has(v)) parent.set(v, v)
    const ra = find(a)
    const rb = find(b)
    if (ra !== rb) parent.set(ra, rb)
  }
  const loops = new Map()
  for (const v of parent.keys()) {
    const r = find(v)
    let l = loops.get(r)
    if (!l) loops.set(r, (l = { verts: [], box: { min: [Infinity, Infinity, Infinity], max: [-Infinity, -Infinity, -Infinity] } }))
    l.verts.push(v)
    for (let a = 0; a < 3; a++) {
      l.box.min[a] = Math.min(l.box.min[a], points[v * 3 + a])
      l.box.max[a] = Math.max(l.box.max[a], points[v * 3 + a])
    }
  }
  const out = [...loops.values()].filter((l) => l.verts.length >= 4)
  for (const l of out) {
    l.cycle = null
    if (!l.verts.every((v) => next.get(v).length === 2)) continue
    const cycle = [l.verts[0]]
    let prev = -1
    let at = l.verts[0]
    for (;;) {
      const [p, q] = next.get(at)
      const go = p !== prev ? p : q
      if (go === l.verts[0]) break
      if (cycle.length > l.verts.length) break
      cycle.push(go)
      prev = at
      at = go
    }
    if (cycle.length === l.verts.length) l.cycle = cycle
  }
  return out
}

// A modelled face has a hole in its skin for each eye and for the mouth, and their rims ARE the lid edges and the lips'
// inner edges: the surest place for those markers. skin: [{ points, index, keep }]. Eyes and mouth without a hole round
// them keep their markers. Returns { markers, notes, eyes: bool, mouth: bool }.
// Whether an open edge from `back` to `front` in depth can be the lips: the rim of a gum, a row of teeth or a tongue sits
// well behind them or runs far back into the head; the lips' own opening does neither.
export const lipRim = (back, front, M) => front - back < 0.45 * M.U && front > M.mouthC[2] - 0.4 * M.U
export function refineMarkersFromSkin(markers, skin, axisX = 0, { eyes = true, mouth = true } = {}) {
  const m = Object.fromEntries(Object.entries(completeFaceMarkers(markers)).map(([k, v]) => [k, [...v]]))
  const notes = []
  const M = faceMeasures(m)
  const { U } = M
  const loops = []
  for (const row of skin || []) for (const l of openEdgeLoops(row.points, row.index, row.keep)) loops.push({ ...l, points: row.points })
  const P = (l, v) => [l.points[v * 3], l.points[v * 3 + 1], l.points[v * 3 + 2]]
  // The hole round a spot: the frontmost one (lips can fold in, so a mouth has a slit at the front and the inner rim of
  // the lips behind it; an eye socket can have holes at its back). A thin slit counts if the spot is just off it.
  const around = (x, y, maxW, maxH, minW, slack, ok = () => true) => {
    let best = null
    for (const l of loops) {
      const { min, max } = l.box
      const w = max[0] - min[0]
      const h = max[1] - min[1]
      if (x < min[0] || x > max[0] || y < min[1] - slack || y > max[1] + slack || w > maxW || h > maxH || w < minW) continue
      if ((!best || max[2] > best.box.max[2]) && ok(l)) best = l
    }
    return best
  }
  // the points of a rim above and below a spot across its middle
  const middle = (l, x) => {
    const pts = l.verts.map((v) => P(l, v))
    const mid = pts.filter((p) => Math.abs(p[0] - x) < 0.15 * (l.box.max[0] - l.box.min[0]))
    return mid.length >= 2 ? mid : pts
  }
  // (not the outline of a strip: lashes, a lid's shadow)
  const open = (x) => (l) => {
    const ys = middle(l, x).map((p) => p[1])
    return Math.max(...ys) - Math.min(...ys) >= 0.12 * (l.box.max[0] - l.box.min[0])
  }
  const found = { eyes: false, mouth: false }
  if (eyes) {
    for (const s of ['l', 'r']) {
      const sign = s === 'l' ? 1 : -1
      const e = m[`eye_${s}`]
      const l = around(e[0], e[1], 1.3 * U, 0.9 * U, 0.12 * U, 0.05 * U, open(e[0]))
      if (!l) continue
      const pts = l.verts.map((v) => P(l, v))
      const use = middle(l, e[0])
      const top = use.reduce((a, b) => (b[1] > a[1] ? b : a))
      const bot = use.reduce((a, b) => (b[1] < a[1] ? b : a))
      const outer = pts.reduce((a, b) => ((b[0] - a[0]) * sign > 0 ? b : a))
      if (!(top[1] > e[1]) || !(bot[1] < e[1])) {
        // the hole is there but the eye marker sits off it: put the eye in the middle of the hole
        e[0] = (l.box.min[0] + l.box.max[0]) / 2
        e[1] = (top[1] + bot[1]) / 2
      }
      m[`lid_${s}`] = [e[0], top[1], top[2]]
      m[`lidlow_${s}`] = [e[0], bot[1], bot[2]]
      m[`corner_${s}`] = [...outer]
      found.eyes = true
    }
  }
  if (mouth) {
    const y = M.mouthY
    const l = around(M.cx, y, 2.2 * U, 0.8 * U, 0.15 * U, 0.2 * U, ({ box }) => lipRim(box.min[2], box.max[2], M))
    if (l && l.box.min[1] > m.chin[1] && l.box.max[1] < m.nose[1]) {
      const pts = l.verts.map((v) => P(l, v))
      const left = pts.reduce((a, b) => (b[0] > a[0] ? b : a))
      const right = pts.reduce((a, b) => (b[0] < a[0] ? b : a))
      const w = left[0] - right[0]
      const mid = pts.filter((p) => Math.abs(p[0] - M.cx) < 0.15 * w)
      if (mid.length >= 2) {
        const lineY = mid.reduce((a, p) => a + p[1], 0) / mid.length
        const dy = lineY - y
        m.lip_top[1] += dy
        m.lip_bottom[1] += dy
      }
      m.mouth_l = [...left]
      m.mouth_r = [...right]
      found.mouth = true
    }
  }
  if (found.eyes) notes.push('eyelids from the openings in the skin')
  if (found.mouth) notes.push('mouth corners from the opening in the skin')
  return { markers: enforceFaceMirror(m, axisX), notes, ...found }
}

// Puts the lip, mouth-corner and chin markers ON the skin once their heights are settled: each takes the depth of the
// surface right behind it. (They are first placed from the vertices near them, which near a nose is its tip, and on a
// face with few vertices can be the back of the head: the mouth inside was then built out there.) The chin goes down to
// where the face really ends, when that is lower than it was found. skin: [{ points, index, keep }];
// corners: whether to settle the mouth corners too (not when they came from the skin's own opening).
// Closed lips with no opening in the skin to measure: the line between them is the sharpest crease across the front of
// the lower face (the dips under the nose and above the chin are wide and shallow). Followed out to both sides until it
// fades, it gives the corners too. depthAt(x, y) = the skin's front. Returns { y, half, cornerY } or null.
export function lipCrease(depthAt, m, U, cx) {
  const step = 0.01 * U
  const reach = 0.07 * U // within it both lips stand out from the line between them (the fold above the chin is wider)
  const creaseNear = (x, from, to) => {
    const rows = []
    for (let y = from - reach; y <= to + reach; y += step) rows.push([y, depthAt(x, y)])
    const k = Math.round(reach / step)
    let best = null
    for (let i = k; i < rows.length - k; i++) {
      const z = rows[i][1]
      if (z === null) continue
      let above = -Infinity
      let below = -Infinity
      for (let j = 1; j <= k; j++) {
        above = Math.max(above, rows[i + j][1] ?? -Infinity)
        below = Math.max(below, rows[i - j][1] ?? -Infinity)
      }
      const score = Math.min(above, below) - z
      if (score > (best?.score ?? 0)) best = { y: rows[i][0], score }
    }
    return best
  }
  const tall = m.nose[1] - m.chin[1]
  if (!(tall > 0.3 * U)) return null
  const mid = creaseNear(cx, m.chin[1] + 0.25 * tall, m.nose[1] - 0.2 * tall)
  if (!mid || mid.score < 0.015 * U) return null
  // the crease each way: the two sides must agree, or the corners stay where they were
  const follow = (sign) => {
    let y = mid.y
    let x = 0
    let miss = 0
    let end = null
    while (x < 0.6 * U && miss < 3) {
      x += 0.02 * U
      const c = creaseNear(cx + sign * x, y - 0.05 * U, y + 0.05 * U)
      if (c && c.score > 0.012 * U) {
        y = c.y
        end = [x, y]
        miss = 0
      } else miss++
    }
    return end
  }
  const l = follow(1)
  const r = follow(-1)
  const agree = l && r && Math.abs(l[0] - r[0]) < 0.12 * U && Math.min(l[0], r[0]) > 0.12 * U && Math.max(l[0], r[0]) < 0.55 * U
  return { y: mid.y, half: agree ? (l[0] + r[0]) / 2 : null, cornerY: agree ? (l[1] + r[1]) / 2 : null }
}

export function settleMarkersOnSkin(markers, skin, { corners = true, findLips = false } = {}) {
  const m = Object.fromEntries(Object.entries(markers).map(([k, v]) => [k, [...v]]))
  const { U, cx } = faceMeasures(m)
  const back = m.jaw[2] // nothing behind the jaw hinge is the front of a face
  // the triangles of the front of the lower face, once
  const lo = m.nose[1] - 2.2 * U
  const tris = []
  for (const { points: P, index, keep } of skin || []) {
    if (!index) continue
    for (let t = 0; t + 2 < index.length; t += 3) {
      const [a, b, c] = [index[t] * 3, index[t + 1] * 3, index[t + 2] * 3]
      if (Math.max(P[a + 2], P[b + 2], P[c + 2]) < back || Math.max(P[a + 1], P[b + 1], P[c + 1]) < lo || Math.min(P[a + 1], P[b + 1], P[c + 1]) > m.nose[1]) continue
      if (Math.min(Math.abs(P[a] - cx), Math.abs(P[b] - cx), Math.abs(P[c] - cx)) > 1.2 * U || (keep && !keep(t / 3))) continue
      tris.push([P[a], P[a + 1], P[a + 2], P[b], P[b + 1], P[b + 2], P[c], P[c + 1], P[c + 2]])
    }
  }
  const depthAt = (x, y) => {
    let best = -Infinity
    for (const [ax, ay, az, bx, by, bz, qx, qy, qz] of tris) {
      const den = (bx - ax) * (qy - ay) - (qx - ax) * (by - ay)
      if (Math.abs(den) < 1e-14) continue
      const v = ((x - ax) * (qy - ay) - (qx - ax) * (y - ay)) / den
      const w = ((bx - ax) * (y - ay) - (x - ax) * (by - ay)) / den
      if (v < -1e-6 || w < -1e-6 || v + w > 1 + 1e-6) continue
      best = Math.max(best, az + v * (bz - az) + w * (qz - az))
    }
    return best > back ? best : null
  }
  if (!tris.length) return m
  const lipsOn = () => {
    for (const id of ['lip_top', 'lip_bottom', ...(corners ? ['mouth_l', 'mouth_r'] : [])]) {
      const z = depthAt(m[id][0], m[id][1])
      if (z !== null) m[id][2] = z
    }
  }
  lipsOn()
  // down from the lower lip to where the surface drops back to the throat, or ends
  const chinOn = () => {
    const step = 0.02 * U
    let front = m.lip_bottom[2]
    let end = null
    for (let y = m.lip_bottom[1] - step; y > lo; y -= step) {
      const z = depthAt(cx, y)
      if (z === null || z < front - 0.35 * U) break
      front = front + 0.2 * (z - front) // follows a chin that slopes back, not a sudden drop
      end = y
    }
    if (end !== null) {
      const y = end + 0.08 * (m.nose[1] - end)
      if (y < m.chin[1] - 0.05 * U && y > lo + 0.1 * U) m.chin[1] = y
    }
    const z = depthAt(m.chin[0], m.chin[1])
    if (z !== null) m.chin[2] = z
  }
  chinOn()
  if (findLips) { // (between the nose and the chin, so once the chin is right)
    const lips = lipCrease(depthAt, m, U, cx)
    if (lips) {
      m.lip_top[1] += lips.y - (markers.lip_top[1] + markers.lip_bottom[1]) / 2
      m.lip_bottom[1] += lips.y - (markers.lip_top[1] + markers.lip_bottom[1]) / 2
      if (lips.half) {
        m.mouth_l = [cx + lips.half, lips.cornerY, m.mouth_l[2]]
        m.mouth_r = [cx - lips.half, lips.cornerY, m.mouth_r[2]]
      }
      lipsOn()
      chinOn()
    }
  }
  return m
}

export function refineMarkersFromParts(markers, parts, axisX = 0) {
  const m = Object.fromEntries(Object.entries(completeFaceMarkers(markers)).map(([k, v]) => [k, [...v]]))
  const notes = []
  if (!parts?.length) return { markers: m, notes }
  const boxOf = (kinds, sign = 0) => {
    const min = [Infinity, Infinity, Infinity]
    const max = [-Infinity, -Infinity, -Infinity]
    let count = 0
    for (const part of parts) {
      if (!kinds.includes(part.kind)) continue
      const pts = part.points
      for (let i = 0; i < pts.length; i += 3) {
        if (sign && (pts[i] - axisX) * sign <= 0) continue
        count++
        for (let k = 0; k < 3; k++) {
          min[k] = Math.min(min[k], pts[i + k])
          max[k] = Math.max(max[k], pts[i + k])
        }
      }
    }
    return count >= 3 ? { min, max, c: [0, 1, 2].map((k) => (min[k] + max[k]) / 2), size: [0, 1, 2].map((k) => max[k] - min[k]) } : null
  }
  // ---- eyes ----
  let eyesPlaced = false
  const eyeBoxes = {}
  for (const s of ['l', 'r']) {
    const sign = s === 'l' ? 1 : -1
    const iris = boxOf(['eye'], sign)
    // the painted white of a flat eye shows the opening exactly; an eyeball's white runs on under the lids
    const white = boxOf(['opening'], sign) || boxOf(['eyewhite'], sign)
    const any = boxOf(['eye', 'eyewhite', 'opening'], sign)
    if (!any) continue
    const old = { eye: m[`eye_${s}`], lid: m[`lid_${s}`], low: m[`lidlow_${s}`], corner: m[`corner_${s}`] }
    const centreBox = iris || any
    const z = any.max[2]
    const centre = [centreBox.c[0], centreBox.c[1], z]
    // A shallow eye (flat, or only the front of a ball) shows its opening; a whole ball does not.
    // (Judged on the whites when there are any: a flat pupil decal can reach oddly far back.)
    const depthBox = white || any
    const shallow = depthBox.size[2] < 0.6 * Math.max(depthBox.size[0], depthBox.size[1])
    const opening = shallow ? white || any : null
    m[`eye_${s}`] = centre
    if (opening) {
      // (only the iris to go by: the eye is wider than it)
      const outer = white ? (sign > 0 ? opening.max[0] : opening.min[0]) : centre[0] + sign * 0.8 * opening.size[0]
      m[`lid_${s}`] = [centre[0], opening.max[1], z]
      m[`lidlow_${s}`] = [centre[0], opening.min[1], z]
      m[`corner_${s}`] = [outer, centre[1], z - 0.15 * opening.size[0]]
      eyeBoxes[s] = opening
    } else {
      // keep the found lid shape, moved onto the eyeball
      for (const [id, p] of [[`lid_${s}`, old.lid], [`lidlow_${s}`, old.low], [`corner_${s}`, old.corner]]) {
        m[id] = [p[0] - old.eye[0] + centre[0], p[1] - old.eye[1] + centre[1], p[2] - old.eye[2] + centre[2]]
      }
      eyeBoxes[s] = { min: [centre[0] - 0.5 * any.size[0], m[`lidlow_${s}`][1], 0], max: [centre[0] + 0.5 * any.size[0], m[`lid_${s}`][1], 0] }
    }
    eyesPlaced = true
  }
  if (eyesPlaced) notes.push('eyes from the eye parts')
  // ---- brows: a part over each eye, not far above it ----
  let browsPlaced = false
  for (const s of ['l', 'r']) {
    const sign = s === 'l' ? 1 : -1
    const eye = eyeBoxes[s]
    const ec = m[`eye_${s}`]
    const eh = eye ? Math.max(1e-6, eye.max[1] - eye.min[1]) : Math.max(1e-6, m[`lid_${s}`][1] - m[`lidlow_${s}`][1])
    const ew = eye ? Math.max(1e-6, eye.max[0] - eye.min[0]) : 2 * Math.abs(m[`corner_${s}`][0] - ec[0])
    for (const kinds of [['brow'], ['brow?']]) {
      const b = boxOf(kinds, sign)
      if (!b) continue
      const above = b.c[1] - ec[1]
      if (above <= 0.2 * eh || above > 3 * eh || Math.abs(b.c[0] - ec[0]) > ew) continue
      m[`brow_${s}`] = [b.c[0], b.c[1], b.max[2]]
      browsPlaced = true
      break
    }
  }
  if (browsPlaced) notes.push('brows from the brow parts')
  // ---- mouth: the inside of the mouth (or the teeth) sets its middle and width ----
  const mouth = boxOf(['mouth']) || boxOf(['teeth'])
  if (mouth && mouth.size[0] > 0) {
    const half = (boxOf(['mouth']) ? 0.5 : 0.42) * mouth.size[0]
    const cy = mouth.c[1]
    const dy = cy - (m.lip_top[1] + m.lip_bottom[1]) / 2
    if (Math.abs(dy) < 2 * mouth.size[1] + 0.5 * Math.abs(m.nose[1] - m.chin[1])) {
      m.lip_top[1] += dy
      m.lip_bottom[1] += dy
      m.mouth_l = [axisX + half, cy, m.mouth_l[2]]
      m.mouth_r = [axisX - half, cy, m.mouth_r[2]]
      notes.push('mouth from the mouth parts')
    }
  }
  return { markers: enforceFaceMirror(m, axisX), notes }
}
