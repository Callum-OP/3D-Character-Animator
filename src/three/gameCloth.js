import * as THREE from 'three'
import { classifyBone } from './bvh.js'
import { applyWind } from './wind.js'
import { GAME_GUIDE_ATTR, isRigDeltaShaderInstalled, packGuide } from './rigDeltaShader.js'

// ---------------------------------------------------------------------------
// Game cloth: clothes and hair that move the way they do in a game
//
// Games do not simulate the cloth itself. They hang a few bones in it, swing those, and let the cloth follow.
// This does the same, without adding bones to the character:
//
//   GUIDES    a few dozen points spread over the garment. Each hangs from the one before it, back to the
//             part that is held (a collar, a waistband, the scalp), like the bones of a cape.
//   SWING     every step a guide keeps its speed, loses some to drag, is pulled back towards the modelled
//             shape and falls. It stays the same distance from the guide it hangs from, so cloth never
//             stretches, and what hangs below is carried along.
//   BODY      limbs are capsules measured from the character's own body. A guide may not come closer to a
//             limb than the garment was modelled, so cloth stays outside the skin.
//   VERTICES  each vertex follows its four nearest guides (like skinning) before the normal skinning runs.
//
// The graphics card moves the vertices of skinned parts (see rigDeltaShader.js), so the work here depends on the
// number of guides and not on how dense the mesh is. Unskinned parts are moved by a loop instead. Parts with the same `group` share their guides (a hoodie split by material, with
// its cords and pockets), so they move as one and no seam can open.
//
// LOCKS: hair modelled as separate locks can swing lock by lock (`locks` above 0). Each lock then has guides of its own,
// one after the other from the scalp to its tip, and its vertices follow no others. Otherwise the guides are shared by
// whatever hair is near them, and long hair moves as one mass.
//
// OUTFITS: a character can come with several outfits, worn one at a time (outfits.js). Clothes of different outfits never
// share guides, touch or measure each other. A part worn with more than one (hair, the same shorts) can have its own
// settings for an outfit: they are kept in the zone, `outfits: { name: settings }`, over the ones for all outfits.
//
// It is stored as a zone of mode 'game' beside the Soft cloth and Swing zones, and softcloth.js runs it.
// The modelled shape is the resting shape: gravity only acts as far as the pose turns the cloth away from
// how it was modelled, so nothing sags when the character simply stands.
// ---------------------------------------------------------------------------

const STEP = 1 / 60
const MAX_STEPS = 5
const GRAVITY = 10
const INFLUENCES = 4
const MAX_GUIDES = 160
const MAX_LOCKS = 48 // with guides of their own, longest first; smaller pieces share
const MAX_LOCK_GUIDES = 400
const LOCK_SPACING = 0.06 // metres between the guides along a lock, at least
const REGIONS = 6 // torso, head, left arm, right arm, left leg, right leg
const TORSO = 0
const HEAD = 1
const REGION_SPREAD = 0.25 // metres: how far apart in the guide search two limbs count, on top of the real distance

const V = (label, kind, hint, values) => ({ label, kind, hint, values })
const BASE = {
  amount: 1, stiffness: 0.55, drag: 0.4, gravity: 1, carry: 0.7, range: 0.05, together: 0.4, turn: 0.6,
  hold: 'close', holdTop: 0.22, blend: 0.2, ends: 0, hem: 0, give: 0.3, spacing: 0.07, locks: 0,
}
// range, blend and spacing are in metres on a person of normal height.
export const GAME_PRESETS = {
  tshirt: V('T-shirt', 'clothes', 'Light and loose: the hem and sleeves flutter', { stiffness: 0.5, drag: 0.35, range: 0.045, blend: 0.25, holdTop: 0.2 }),
  under: V('Shirt under a jacket', 'clothes', 'Barely moves, so it never pokes through what is worn over it', { stiffness: 0.75, drag: 0.6, range: 0.01, blend: 0.3, give: 0 }),
  hoodie: V('Hoodie', 'clothes', 'Heavy and soft: the hood bobs, the body sways, the cuffs and waistband hold', { stiffness: 0.42, drag: 0.32, range: 0.05, blend: 0.18, ends: 0.8, hem: 0.45, holdTop: 0.2 }),
  jacket: V('Jacket', 'clothes', 'Stiffer than a hoodie, with an open front that swings', { stiffness: 0.5, drag: 0.35, range: 0.055, blend: 0.22, ends: 0.75, hem: 0.2, holdTop: 0.2 }),
  coat: V('Long coat / robe', 'clothes', 'Long tails that trail behind and stay off the legs', { stiffness: 0.38, drag: 0.25, range: 0.3, blend: 0.5, carry: 0.55, turn: 1, holdTop: 0.35, spacing: 0.09, give: 0.8 }),
  shorts: V('Shorts', 'clothes', 'Held at the waist, loose at the leg openings', { hold: 'top', holdTop: 0.25, stiffness: 0.5, drag: 0.35, range: 0.035, blend: 0.2 }),
  trousers: V('Trousers', 'clothes', 'A little loose down the leg, held at the waist and ankles', { hold: 'top', holdTop: 0.15, stiffness: 0.6, drag: 0.45, range: 0.014, blend: 0.35, ends: 0.8, give: 0, spacing: 0.055 }),
  skirt: V('Skirt / dress', 'clothes', 'Hangs from the waist and swings freely around the legs', { hold: 'top', holdTop: 0.2, stiffness: 0.32, drag: 0.22, range: 0.25, blend: 0.35, carry: 0.6, turn: 1, give: 0.8 }),
  cape: V('Cape / cloak', 'clothes', 'Hangs from the shoulders and streams out behind', { hold: 'top', holdTop: 0.08, stiffness: 0.3, drag: 0.22, range: 0.7, blend: 0.45, carry: 0.4, turn: 1, together: 0.3, spacing: 0.1, give: 0.8 }),
  scarf: V('Scarf / strap', 'clothes', 'Loose ends that swing', { hold: 'top', holdTop: 0.12, stiffness: 0.28, drag: 0.22, range: 0.3, blend: 0.2, turn: 1, spacing: 0.05 }),
  shortHair: V('Short hair', 'body', 'Springy tips over a still scalp', { hold: 'scalp', stiffness: 0.62, drag: 0.22, range: 0.022, blend: 0.07, gravity: 0.6, give: 0.15, spacing: 0.028, turn: 0.7, together: 0.35 }),
  longHair: V('Long hair', 'body', 'Locks that swing, trail and fall over the shoulders', { hold: 'scalp', stiffness: 0.42, drag: 0.35, range: 0.17, blend: 0.3, carry: 0.85, give: 0.6, spacing: 0.04, turn: 1, together: 0.25, locks: 0.7 }),
  tail: V('Ponytail / tail / ears', 'body', 'Held where it joins the body, free at the tip', { hold: 'near', stiffness: 0.32, drag: 0.18, range: 0.35, blend: 0.18, carry: 0.55, spacing: 0.04, turn: 1, together: 0.2 }),
}

export const isGameZone = (zone) => zone?.mode === 'game'

export function gameZoneValues(presetId) {
  return { ...BASE, ...(GAME_PRESETS[presetId] || GAME_PRESETS.tshirt).values }
}

export function makeGameZone(presetId, group, id, area = { kind: 'all' }) {
  const preset = GAME_PRESETS[presetId] ? presetId : 'tshirt'
  return { id, name: GAME_PRESETS[preset].label, mode: 'game', enabled: true, area, preset, group, ...gameZoneValues(preset) }
}

// The settings that count while `outfit` is worn (null: those for all outfits).
export function zoneInOutfit(zone, outfit) {
  const own = outfit != null && zone?.outfits?.[outfit]
  return own ? { ...zone, ...own } : zone
}

// Settings of its own for one outfit, from a preset.
export const outfitSettings = (preset) => ({ preset, name: GAME_PRESETS[preset].label, enabled: true, ...gameZoneValues(preset) })

// Can two parts be worn together? names: the outfits each is in, null for a part that is always on.
const together = (a, b) => !a || !b || a.some((name) => b.includes(name))

// What the guides are built from; everything else is read live, so a slider never restarts the motion.
const structureOf = (z) => JSON.stringify([z.area, z.hold, z.holdTop, z.blend, z.ends, z.hem, z.give, z.spacing, z.locks > 0])

// --- which preset suits which part ---------------------------------------------------------------------

const words = (name) => String(name || '').replace(/([a-z])([A-Z])/g, '$1 $2').replace(/[^A-Za-z]+/g, ' ').toLowerCase().trim()
const NOT_CLOTH = /\b(body|skin|head|face|eye|eyes|eyeballs?|iris|pupils?|brows?|eyebrows?|eyelash(es)?|lash(es)?|teeth|tongue|mouth|shoes?|boots?|soles?|socks?|gloves?|headphones?|glasses|helmet|armou?r|trunks|underwear|bra|hair ?(band|clip|pin|tie)s?)\b/
const OVER_SHIRT = new Set(['hoodie', 'jacket', 'coat'])
// what each garment is kept off, besides the skin
const LAYER_UNDER = { hoodie: ['under'], jacket: ['under'], coat: ['under'], tshirt: ['shorts', 'trousers', 'skirt'] }
const KINDS = [
  ['tail', /\b(pony ?tails?|pig ?tails?|tails?|braids?)\b/],
  ['hair', /\b(hair|hairs|fringe|bangs|locks|strands)\b/],
  ['hoodie', /\b(hoodies?|hood|sweat ?shirts?|sweaters?|jumpers?|pullovers?)\b/],
  ['coat', /\b(coats?|robes?|kimonos?|gowns?)\b/],
  ['jacket', /\b(jackets?|blazers?|vests?|cardigans?|bombers?)\b/],
  ['cape', /\b(capes?|cloaks?|poncho)\b/],
  ['scarf', /\b(scarfs?|scarves|ribbons?|straps?|sash)\b/],
  ['skirt', /\b(skirts?|dress|dresses)\b/],
  ['shorts', /\bshorts\b/],
  ['trousers', /\b(pants|trousers|jeans|joggers|leggings|slacks)\b/],
  ['tshirt', /\b(t ?shirts?|tees?|shirts?|tops?|blouses?|polos?|jersey)\b/],
]
const kindOf = (text) => (NOT_CLOTH.test(text) ? null : KINDS.find(([, re]) => re.test(text))?.[0] || null)

// The names a part goes by, best first: its own, then the group it came in (a part split by material).
function partKind(mesh, label) {
  for (const name of [label, mesh.name, mesh.parent?.isBone || mesh.parent?.isScene ? '' : mesh.parent?.name]) {
    const text = words(name)
    if (!text) continue
    if (NOT_CLOTH.test(text)) return { kind: null, text, body: true }
    const kind = kindOf(text)
    if (kind) return { kind, text }
  }
  return { kind: null, text: '' }
}

// Every part of a character that is clothing or hair → [{ mesh, preset, group }]. Parts of one garment share a
// group. `visible(mesh)` decides whether a shirt has a jacket over it; with outfits (`outfitsOf(mesh)`: the names of those
// a part is in, null for none) it is what each outfit has in it, worn or not. A shirt that is under a jacket in one outfit
// and on its own in another also gets `outfits`: { name: the preset it needs there }.
export function planGameCloth(meshes, { labelOf = () => '', visible = () => true, outfitsOf = () => null } = {}) {
  const found = []
  const all = [...new Set((meshes || []).flatMap((mesh) => outfitsOf(mesh) || []))]
  for (const mesh of meshes || []) {
    const { kind, text } = partKind(mesh, labelOf(mesh))
    if (kind) found.push({ mesh, kind, loose: /\bloose\b/.test(text), names: outfitsOf(mesh) || null })
  }
  const outers = found.filter((f) => OVER_SHIRT.has(f.kind))
  const covered = (outfit) => outers.some((f) => (outfit == null ? visible(f.mesh) : !f.names || f.names.includes(outfit)))
  return found.map(({ mesh, kind, loose, names }) => {
    let preset = kind
    if (kind === 'hair') preset = hairReach(mesh) > 0.16 ? 'longHair' : 'shortHair'
    // a second, looser shirt is the one worn on its own
    let outfits
    if (kind === 'tshirt' && !loose) {
      const worn = all.length ? names || all : [null]
      const under = worn.filter(covered)
      if (under.length === worn.length) preset = 'under'
      else if (under.length) outfits = Object.fromEntries(under.map((name) => [name, 'under']))
    }
    // the same garment in two outfits is one; two different ones that happen to have the same name are not
    const own = names && names.length < all.length ? `@${[...names].sort().join('+')}` : ''
    return { mesh, preset, group: `auto:${kind}${loose ? ':loose' : ''}${own}`, ...(outfits && { outfits }) }
  })
}

// How far hair hangs below the base of the skull, in metres.
function hairReach(mesh) {
  const body = bodyOf([mesh])
  const at = mesh.geometry?.getAttribute('position')
  if (!body.head || !at) return 0
  const b = mesh.isSkinnedMesh ? mesh.bindMatrix : mesh.matrixWorld
  let low = Infinity
  for (let i = 0; i < at.count; i += 7) low = Math.min(low, _a.fromBufferAttribute(at, i).applyMatrix4(b).dot(body.up))
  return (body.head.dot(body.up) - low) / body.unit
}

// --- the body: limbs as capsules, in the space the character was modelled in ------------------------------

const _a = new THREE.Vector3()
const _b = new THREE.Vector3()
const _c = new THREE.Vector3()
const _m = new THREE.Matrix4()

function bodyOf(meshes) {
  const skinned = meshes.find((m) => m.isSkinnedMesh && m.skeleton)
  const none = { bones: [], regionOf: new Map(), segments: [], up: null, unit: 0, head: null, key: null }
  if (!skinned) return none
  const { bones, boneInverses } = skinned.skeleton
  const at = bones.map((_, i) => new THREE.Vector3().setFromMatrixPosition(_m.copy(boneInverses[i]).invert()))
  const index = new Map(bones.map((bone, i) => [bone, i]))
  const slot = {}
  const spine = []
  const regionOf = new Map()
  bones.forEach((bone, i) => {
    const key = classifyBone(bone.name)
    if (key === 'spine' || key === 'chest') spine.push(i)
    if (key && !(key in slot)) slot[key] = i
  })
  const regionFor = (bone) => {
    for (let b = bone; b?.isBone; b = b.parent) {
      const key = classifyBone(b.name)
      if (!key) continue
      if (key === 'head' || key === 'neck') return HEAD
      const side = key.endsWith('.r') || key.endsWith('.R') || /right/i.test(key.split('.')[1] || '') ? 1 : 0
      if (/^(upperArm|lowerArm|hand)/.test(key)) return 2 + side
      if (/^(upperLeg|lowerLeg|foot|toe)/.test(key)) return 4 + side
      return TORSO
    }
    return TORSO
  }
  for (const bone of bones) regionOf.set(bone, regionFor(bone))
  const sides = [...new Set(Object.keys(slot).map((k) => k.split('.')[1]).filter(Boolean))]
  const foot = sides.map((s) => slot[`foot.${s}`]).find((i) => i != null)
  if (slot.head == null || foot == null) return { ...none, bones, regionOf, index }

  const up = _a.subVectors(at[slot.head], at[foot]).clone()
  const height = up.length()
  const big = Math.max(Math.abs(up.x), Math.abs(up.y), Math.abs(up.z)) // snapped to an axis: heads are not right above feet
  up.set(...[up.x, up.y, up.z].map((v) => (Math.abs(v) === big ? Math.sign(v) : 0)))
  const unit = height / 1.42
  const segments = []
  const add = (from, to, region, radius) => {
    if (from == null || to == null || from === to) return
    segments.push({ from: bones[from], to: bones[to], a: at[from], b: at[to], region, radius: radius * unit, tip: null })
  }
  const chest = spine.length ? spine[spine.length - 1] : null
  if (chest != null) {
    add(slot.hips ?? spine[0], chest, TORSO, 0.12)
    add(chest, slot.neck ?? slot.head, TORSO, 0.1)
  } else add(slot.hips, slot.neck ?? slot.head, TORSO, 0.12)
  for (const s of sides) {
    const region = regionOf.get(bones[slot[`upperArm.${s}`]]) ?? 2
    add(slot[`upperArm.${s}`], slot[`lowerArm.${s}`], region, 0.045)
    add(slot[`lowerArm.${s}`], slot[`hand.${s}`], region, 0.035)
    const leg = regionOf.get(bones[slot[`upperLeg.${s}`]]) ?? 4
    add(slot[`upperLeg.${s}`], slot[`lowerLeg.${s}`], leg, 0.07)
    add(slot[`lowerLeg.${s}`], slot[`foot.${s}`], leg, 0.05)
  }
  // the skull has no bone at its far end: a point above the head bone, carried by it
  const top = at[slot.head].clone().addScaledVector(up, 0.12 * unit)
  segments.push({ from: bones[slot.head], to: bones[slot.head], a: at[slot.head], b: top, region: HEAD, radius: 0.09 * unit, tip: _c.copy(top).applyMatrix4(boneInverses[slot.head]).clone() })
  return { bones, index, regionOf, segments, up, unit, head: at[slot.head], at }
}

function nearOnSegment(p, a, b, out) {
  out.subVectors(b, a)
  const len2 = out.lengthSq()
  const t = len2 > 1e-12 ? Math.max(0, Math.min(1, _c.subVectors(p, a).dot(out) / len2)) : 0
  out.multiplyScalar(t).add(a)
  return t
}

// Skin vertices (for how close a garment sits) and from them how thick each limb is.
const SKIN = /\b(body|skin|head|face|scalp)\b/
const isSkin = (m, garmentMeshes) => !garmentMeshes.has(m) && m.isSkinnedMesh && [m.name, m.parent?.name].some((n) => SKIN.test(words(n)))
function measureSkin(body, named) {
  const points = []
  const normals = []
  const dist = body.segments.map(() => [])
  for (const mesh of named) {
    const at = mesh.geometry.getAttribute('position')
    const si = mesh.geometry.getAttribute('skinIndex')
    const sw = mesh.geometry.getAttribute('skinWeight')
    const nm = mesh.geometry.getAttribute('normal')
    if (!at || !si || !sw) continue
    const stride = Math.max(1, Math.floor(at.count / 6000))
    for (let v = 0; v < at.count; v += stride) {
      _a.fromBufferAttribute(at, v).applyMatrix4(mesh.bindMatrix)
      points.push(_a.x, _a.y, _a.z)
      if (nm) _c.fromBufferAttribute(nm, v).transformDirection(mesh.bindMatrix)
      else _c.set(0, 0, 0)
      normals.push(_c.x, _c.y, _c.z)
      let best = 0
      for (let k = 1; k < 4; k++) if (sw.getComponent(v, k) > sw.getComponent(v, best)) best = k
      const region = body.regionOf.get(mesh.skeleton.bones[si.getComponent(v, best)])
      let near = Infinity
      let seg = -1
      let along = 0
      body.segments.forEach((s, i) => {
        if (s.region !== region) return
        const t = nearOnSegment(_a, s.a, s.b, _b)
        const d = _b.distanceTo(_a)
        if (d < near) { near = d; seg = i; along = t }
      })
      if (seg >= 0 && along > 0 && along < 1) dist[seg].push(near)
    }
  }
  body.segments.forEach((s, i) => {
    if (dist[i].length < 20) return
    dist[i].sort((x, y) => x - y)
    s.radius = dist[i][Math.floor(dist[i].length * 0.8)]
  })
  body.skin = Float32Array.from(points)
  body.skinNormals = Float32Array.from(normals)
}

// --- building a garment --------------------------------------------------------------------------------

const smooth = (x) => {
  const t = Math.max(0, Math.min(1, x))
  return t * t * (3 - 2 * t)
}

function verticesOf(entry, area) {
  const n = entry.nVerts
  if (area?.kind !== 'tris') return { list: Array.from({ length: n }, (_, i) => i), edge: null }
  const inside = new Uint8Array(n)
  const picked = new Set()
  for (const [first, last] of area.tris || []) for (let t = first; t <= last; t++) picked.add(t)
  const corner = (t, k) => (entry.index ? entry.index.getX(3 * t + k) : 3 * t + k)
  const total = Math.floor((entry.index ? entry.index.count : n) / 3)
  for (const t of picked) if (t < total) for (let k = 0; k < 3; k++) inside[corner(t, k)] = 1
  // where the area meets the rest of the part it is held (by place, so a UV seam does not hide the join)
  const key = (v) => `${entry.rest[3 * v].toFixed(5)},${entry.rest[3 * v + 1].toFixed(5)},${entry.rest[3 * v + 2].toFixed(5)}`
  const outside = new Set()
  for (let t = 0; t < total; t++) if (!picked.has(t)) for (let k = 0; k < 3; k++) outside.add(key(corner(t, k)))
  const list = []
  const edge = new Uint8Array(n)
  for (let v = 0; v < n; v++) {
    if (!inside[v]) continue
    list.push(v)
    if (outside.has(key(v))) edge[v] = 1
  }
  return { list, edge }
}

// The separate locks of a hair mesh: pieces that are not joined to each other (vertices at the same place count as
// joined). -> { of: lock of each vertex in `total`, count }, lock 0 being all pieces too short to swing by themselves, or
// null when the hair is not made of locks.
function findLocks(parts, total, unit) {
  const pieces = [] // { size, members }
  let start = 0
  for (let p = 0; p < parts.length; p++) {
    const { entry } = parts[p]
    const { bv, index, nVerts } = entry
    const root = new Int32Array(nVerts)
    const seen = new Map()
    const cell = 1e-5 * unit
    for (let v = 0; v < nVerts; v++) {
      const key = `${Math.round(bv[3 * v] / cell)},${Math.round(bv[3 * v + 1] / cell)},${Math.round(bv[3 * v + 2] / cell)}`
      const same = seen.get(key)
      root[v] = same ?? v
      if (same == null) seen.set(key, v)
    }
    const find = (v) => {
      while (root[v] !== v) v = root[v] = root[root[v]]
      return v
    }
    const corners = index ? index.count : nVerts
    for (let c = 0; c + 2 < corners; c += 3) {
      const a = find(index ? index.getX(c) : c)
      root[find(index ? index.getX(c + 1) : c + 1)] = a
      root[find(index ? index.getX(c + 2) : c + 2)] = a
    }
    const byRoot = new Map()
    for (; start < total.length && total[start][0] === p; start++) {
      const v = total[start][1]
      const r = find(v)
      let piece = byRoot.get(r)
      if (!piece) { byRoot.set(r, (piece = { lo: [Infinity, Infinity, Infinity], hi: [-Infinity, -Infinity, -Infinity], members: [] })); pieces.push(piece) }
      piece.members.push(start)
      for (let k = 0; k < 3; k++) {
        piece.lo[k] = Math.min(piece.lo[k], bv[3 * v + k])
        piece.hi[k] = Math.max(piece.hi[k], bv[3 * v + k])
      }
    }
  }
  for (const piece of pieces) piece.size = Math.hypot(...piece.hi.map((h, k) => h - piece.lo[k])) / unit
  const long = pieces.filter((piece) => piece.size > 2 * LOCK_SPACING).sort((a, b) => b.size - a.size).slice(0, MAX_LOCKS)
  if (long.length < 3) return null
  const of = new Int32Array(total.length)
  long.forEach((piece, i) => { for (const m of piece.members) of[m] = i + 1 })
  return { of, count: long.length }
}

// `worn`: { points, normals } of the clothes worn under this garment, which it has to stay outside of as well.
function buildGarment(parts, body, worn = null) {
  const cfg = parts[0].cfg
  const first = parts[0].entry
  let up = body.up
  let unit = body.unit
  if (!up) {
    // no recognisable skeleton: up is the world's, seen from the part
    _m.fromArray(first.mw).invert()
    up = new THREE.Vector3(0, 1, 0).transformDirection(_m)
    const e = first.mw
    unit = first.unit / (Math.hypot(e[0], e[1], e[2]) || 1)
  }

  // every vertex: where it was modelled (metres) and which limbs carry it
  const total = []
  for (let p = 0; p < parts.length; p++) {
    const { list, edge } = verticesOf(parts[p].entry, parts[p].cfg.area)
    parts[p].list = list
    for (const v of list) total.push([p, v, edge ? edge[v] : 0])
  }
  const n = total.length
  if (!n) return null
  const DIM = 3 + REGIONS
  const X = new Float32Array(n * DIM)
  const slots = parts.map(({ entry }) => {
    const g = entry.geo
    return { si: g.getAttribute('skinIndex'), sw: g.getAttribute('skinWeight'), bones: entry.mesh.skeleton?.bones || [] }
  })
  for (let i = 0; i < n; i++) {
    const [p, v] = total[i]
    const bv = parts[p].entry.bv
    for (let k = 0; k < 3; k++) X[i * DIM + k] = bv[3 * v + k] / unit
    if (!parts[p].entry.skinned) continue
    const { si, sw, bones } = slots[p]
    for (let k = 0; k < 4; k++) {
      const w = sw.getComponent(v, k)
      if (w > 0) X[i * DIM + 3 + (body.regionOf.get(bones[si.getComponent(v, k)]) ?? TORSO)] += w * REGION_SPREAD
    }
  }
  const d2 = (i, j) => {
    let s = 0
    for (let k = 0; k < DIM; k++) {
      const d = X[i * DIM + k] - X[j * DIM + k]
      s += d * d
    }
    return s
  }

  // guides: spread evenly, each new one where the garment is furthest from any so far
  const locks = cfg.locks > 0 && cfg.hold === 'scalp' ? findLocks(parts, total, unit) : null
  const guides = []
  const lock = [] // of each guide
  const spacing2 = Math.max(0.01, cfg.spacing ?? 0.07) ** 2
  const height = (i) => X[i * DIM] * up.x + X[i * DIM + 1] * up.y + X[i * DIM + 2] * up.z
  const spread = (members, apart2, most, name) => {
    const stride = Math.max(1, Math.floor(members.length / 5000))
    const pool = members.filter((_, i) => i % stride === 0)
    const far = new Float32Array(pool.length).fill(Infinity)
    let next = pool.reduce((best, i) => (height(i) > height(best) ? i : best), pool[0])
    for (let count = 0; count < most; count++) {
      guides.push(next)
      lock.push(name)
      let worst = -1
      let at = -1
      for (let s = 0; s < pool.length; s++) {
        const d = d2(pool[s], next)
        if (d < far[s]) far[s] = d
        if (far[s] > worst) { worst = far[s]; at = s }
      }
      if (worst < apart2) break
      next = pool[at]
    }
  }
  if (locks) {
    const members = Array.from({ length: locks.count + 1 }, () => [])
    for (let i = 0; i < n; i++) members[locks.of[i]].push(i)
    const each = Math.floor(MAX_LOCK_GUIDES / (locks.count + 1))
    members.forEach((list, k) => { if (list.length) spread(list, Math.max(spacing2, LOCK_SPACING ** 2), each, k) })
  } else spread(Array.from({ length: n }, (_, i) => i), spacing2, MAX_GUIDES, 0)
  const G = guides.length
  const P = guides.map((i) => new THREE.Vector3(X[i * DIM], X[i * DIM + 1], X[i * DIM + 2]))
  const H = guides.map(height)
  const region = guides.map((i) => {
    let best = 0
    for (let r = 1; r < REGIONS; r++) if (X[i * DIM + 3 + r] > X[i * DIM + 3 + best]) best = r
    return best
  })

  // how far from the skin each guide sits
  const skin = body.skin || new Float32Array(0)
  const wall = new Float32Array(G * 4) // which way is out of the skin next to each, and how far in it may go
  const room = new Float32Array(G) // how much of that is free, with a shirt in between
  const skinAt = Float64Array.from(skin, (x) => x / unit)
  const wornAt = worn && Float64Array.from(worn.points, (x) => x / unit)
  const nearest = (points, p, best) => {
    const { x, y, z } = p
    let at = -1
    for (let s = 0; s < points.length; s += 3) {
      const dx = points[s] - x
      const dy = points[s + 1] - y
      const dz = points[s + 2] - z
      const d = dx * dx + dy * dy + dz * dz
      if (d < best) { best = d; at = s }
    }
    return [best, at]
  }
  const gap = P.map((p, g) => {
    const [best, at] = nearest(skinAt, p, Infinity)
    if (at < 0) return 0
    const d = Math.sqrt(best)
    room[g] = d
    // the shirt in between, where there is one: its nearest point on the way from the skin to here
    if (worn) {
      const [near, on] = nearest(wornAt, p, best)
      if (on >= 0) {
        room[g] = Math.sqrt(near)
        if (room[g] < 0.08) {
          for (let k = 0; k < 3; k++) wall[4 * g + k] = worn.normals[on + k]
          wall[4 * g + 3] = room[g] * (cfg.give ?? 0.3)
          return d
        }
      }
    }
    if (d < 0.08) {
      for (let k = 0; k < 3; k++) wall[4 * g + k] = body.skinNormals[at + k]
      wall[4 * g + 3] = d * (cfg.give ?? 0.3)
    }
    return d
  })

  // what is held
  const top = Math.max(...H)
  const bottom = Math.min(...H)
  const band = top - Math.max(0, Math.min(0.9, cfg.holdTop ?? 0.2)) * (top - bottom)
  const held = new Uint8Array(G)
  const headAt = body.head ? body.head.dot(up) / unit : null
  if (cfg.hold === 'scalp' && headAt != null && skin.length) {
    for (let g = 0; g < G; g++) if (region[g] === HEAD && H[g] > headAt + 0.02 && gap[g] < 0.014) held[g] = 1
  } else if (cfg.hold === 'near' && skin.length) {
    const near = Math.min(...gap)
    for (let g = 0; g < G; g++) if (gap[g] < near + 0.015) held[g] = 1
  } else if (cfg.hold === 'close') {
    const inBand = gap.filter((_, g) => H[g] >= band).sort((x, y) => x - y)
    const limit = Math.max(0.025, inBand[Math.floor(inBand.length / 2)] ?? 0)
    for (let g = 0; g < G; g++) if (H[g] >= band && gap[g] <= limit) held[g] = 1
  } else {
    for (let g = 0; g < G; g++) if (H[g] >= band) held[g] = 1
  }
  // a picked area is held along its edge
  if (total.some((t) => t[2])) {
    held.fill(0)
    for (let g = 0; g < G; g++) {
      for (let i = 0; i < n; i += 1) if (total[i][2] && d2(i, guides[g]) < spacing2 * 0.3) { held[g] = 1; break }
    }
  }
  // every lock grows from the head at its highest point
  if (locks) {
    const roots = new Map()
    for (let g = 0; g < G; g++) if (lock[g] && !(H[g] <= H[roots.get(lock[g])])) roots.set(lock[g], g)
    for (const g of roots.values()) held[g] = 1
  }
  if (!held.includes(1)) held[H.indexOf(top)] = 1

  // what hangs from what: the way back to a held guide in short hops
  const depth = new Float64Array(G).fill(Infinity)
  const cost = new Float64Array(G).fill(Infinity)
  const parent = new Int32Array(G).fill(-1)
  const done = new Uint8Array(G)
  const order = []
  for (let g = 0; g < G; g++) if (held[g]) cost[g] = depth[g] = 0
  for (let round = 0; round < G; round++) {
    let g = -1
    for (let i = 0; i < G; i++) if (!done[i] && (g < 0 || cost[i] < cost[g])) g = i
    done[g] = 1
    order.push(g)
    for (let i = 0; i < G; i++) {
      if (done[i] || (lock[i] && lock[i] !== lock[g])) continue // a lock hangs from itself only
      const hop = d2(guides[g], guides[i])
      if (cost[g] + hop < cost[i]) {
        cost[i] = cost[g] + hop
        parent[i] = g
        depth[i] = depth[g] + P[g].distanceTo(P[i])
      }
    }
  }

  // how far each may move: more with distance from what is held, less at cuffs, ankles and a ribbed hem
  const blend = Math.max(0.01, cfg.blend ?? 0.2)
  const lim = Float32Array.from(depth, (d) => smooth(d / blend))
  for (let r = 2; r < REGIONS; r++) {
    const [one, two] = body.segments.filter((s) => s.region === r)
    if (!two) continue
    const l1 = one.a.distanceTo(one.b)
    const l2 = two.a.distanceTo(two.b)
    const along = P.map((p, g) => {
      if (region[g] !== r) return 0
      _a.copy(p).multiplyScalar(unit)
      const t1 = nearOnSegment(_a, one.a, one.b, _b)
      const near1 = _b.distanceTo(_a)
      const t2 = nearOnSegment(_a, two.a, two.b, _b)
      return near1 < _b.distanceTo(_a) ? (t1 * l1) / (l1 + l2) : (l1 + t2 * l2) / (l1 + l2)
    })
    const end = Math.max(...along)
    if (end < 0.8) continue // a short sleeve or leg is open at its end
    for (let g = 0; g < G; g++) if (region[g] === r) lim[g] *= 1 - (cfg.ends || 0) * smooth((along[g] - end + 0.2) / 0.15)
  }
  if (cfg.hem) for (let g = 0; g < G; g++) if (region[g] === TORSO) lim[g] *= 1 - cfg.hem * smooth((bottom + 0.12 - H[g]) / 0.1)

  // a sleeve or trouser leg moves less where it fits closely (a knee, an elbow)
  if (skin.length && (cfg.hold === 'close' || cfg.hold === 'top')) {
    for (let g = 0; g < G; g++) if (region[g] >= 2) lim[g] *= 0.3 + 0.7 * smooth(gap[g] / 0.02)
  }

  // neighbours that keep it moving as one cloth
  const near = 5
  const nbr = new Int32Array(G * near).fill(-1)
  for (let g = 0; g < G; g++) {
    // (a lock: the locks beside it)
    const list = guides.map((i, j) => [d2(i, guides[g]), j]).filter(([, j]) => j !== g && !(lock[g] && lock[j] === lock[g])).sort((x, y) => x[0] - y[0])
    for (let k = 0; k < near && k < list.length; k++) nbr[g * near + k] = list[k][1]
  }

  // which limbs each has to stay out of, and by how much
  const hits = []
  const hitAt = new Int32Array(G + 1) // hits of guide g: hitAt[g] up to hitAt[g + 1]
  for (let g = 0; g < G; g++) {
    hitAt[g] = hits.length
    if (held[g]) continue
    _a.copy(P[g]).multiplyScalar(unit)
    // its own limb last: that one has the final say
    const limbs = body.segments.map((s, i) => [s, i, region[g] === s.region]).sort((x, y) => x[2] - y[2])
    limbs.forEach(([s, i, mine]) => {
      const arm = s.region === 2 || s.region === 3
      if (!mine && (region[g] === 2 || region[g] === 3 || (arm && !locks))) return // sleeves only mind their own arm; locks fall over the shoulders
      nearOnSegment(_a, s.a, s.b, _b)
      const d = _b.distanceTo(_a) / unit
      // its own limb: as thick as it is right here (what lies between it and the skin is the gap). Another limb
      // that swings into it: as thick as that limb is in general.
      const own = d - room[g] * (cfg.give ?? 0.3)
      hits.push(g, i, mine ? own : Math.min(own, s.radius / unit + (locks ? 0.03 : 0.012)))
    })
  }

  hitAt[G] = hits.length

  // each vertex follows its nearest guides; those that only follow held ones never move and are left out
  for (const part of parts) { part.verts = []; part.at = []; part.count = []; part.gi = []; part.gw = [] }
  const C = new Float32Array(G * DIM)
  guides.forEach((i, g) => C.set(X.subarray(i * DIM, i * DIM + DIM), g * DIM))
  const own = new Map() // lock -> its guides
  lock.forEach((k, g) => (own.get(k) || own.set(k, []).get(k)).push(g))
  const bestD = new Float64Array(INFLUENCES + 1)
  const bestG = new Int32Array(INFLUENCES + 1)
  for (let i = 0; i < n; i++) {
    bestD.fill(Infinity)
    bestG.fill(-1)
    const o = i * DIM
    for (const g of own.get(locks ? locks.of[i] : 0)) {
      const c = g * DIM
      const worst = bestD[INFLUENCES]
      const ax = X[o] - C[c], ay = X[o + 1] - C[c + 1], az = X[o + 2] - C[c + 2]
      let d = ax * ax + ay * ay + az * az
      if (d >= worst) continue
      for (let k = 3; k < DIM; k++) { const e = X[o + k] - C[c + k]; d += e * e }
      if (d >= worst) continue
      let k = INFLUENCES
      while (k > 0 && bestD[k - 1] > d) { bestD[k] = bestD[k - 1]; bestG[k] = bestG[k - 1]; k-- }
      bestD[k] = d
      bestG[k] = g
    }
    const edge = bestG[INFLUENCES] < 0 ? Infinity : Math.sqrt(bestD[INFLUENCES])
    let sum = 0
    let moves = false
    const w = [0, 0, 0, 0]
    for (let k = 0; k < INFLUENCES; k++) {
      if (bestG[k] < 0) continue
      const d = Math.sqrt(bestD[k])
      // fades to nothing at the fifth guide, so the choice of four never shows as a crease
      w[k] = edge === Infinity ? 1 / (d + 1e-3) : (1 - d / (edge + 1e-6)) ** 2 + 1e-9
      sum += w[k]
      if (!held[bestG[k]]) moves = true
    }
    if (!moves || total[i][2]) continue
    const part = parts[total[i][0]]
    // held guides add nothing and tiny shares cannot be seen: only the rest are kept, which halves the work
    let count = 0
    for (let k = 0; k < INFLUENCES; k++) {
      if (bestG[k] < 0 || held[bestG[k]] || w[k] < 0.02 * sum) continue
      part.gi.push(bestG[k] * 12)
      part.gw.push(w[k] / sum)
      count++
    }
    if (!count) continue
    const v = total[i][1]
    const { bv } = part.entry
    part.verts.push(v)
    part.count.push(count)
    part.at.push(bv[3 * v], bv[3 * v + 1], bv[3 * v + 2])
  }
  for (const part of parts) {
    part.verts = Int32Array.from(part.verts)
    part.count = Uint8Array.from(part.count)
    part.at = Float32Array.from(part.at)
    part.gi = Uint16Array.from(part.gi)
    part.gw = Float32Array.from(part.gw)
    part.list = null
  }

  // No two locks are alike: each is a little stiffer or looser than the next, so they drift apart as they swing.
  const vary = locks ? Float32Array.from(lock, (k) => 2 * ((k * 0.61803398875) % 1) - 1) : null

  // the skin weights of the vertex each guide sits on
  const source = guides.map((i) => {
    const [p, v] = total[i]
    const { entry } = parts[p]
    const bones = []
    if (entry.skinned) {
      let sum = 0
      for (let k = 0; k < 4; k++) {
        const w = slots[p].sw.getComponent(v, k)
        if (w > 0) { bones.push([slots[p].si.getComponent(v, k) * 16, w]); sum += w }
      }
      for (const b of bones) b[1] /= sum
    }
    return { entry, bones, at: [entry.bv[3 * v], entry.bv[3 * v + 1], entry.bv[3 * v + 2]] }
  })

  return {
    parts, cfg, body, G, unit, up, source, order, parent, held, depth, lim, near, nbr, region, gap, lock, vary,
    hits: Float32Array.from(hits), hitAt, wall,
    outward: new Float32Array(G * 3), // `wall`, as the pose has turned it
    rest: new Float32Array(G * 3), // gravity the modelled shape already holds up
    segs: body.segments.map(() => new Float32Array(6)),
    S: new Float32Array(G * 12), // guide's skinning, model → world
    A: new Float32Array(G * 12), // what its vertices get on top, in model space
    T: new Float32Array(G * 3), T0: new Float32Array(G * 3), // where the pose puts it now / last frame
    p: new Float32Array(G * 3), v: new Float32Array(G * 3), old: new Float32Array(G * 3), goal: new Float32Array(G * 3),
    g: new Float32Array(G * 3), q: new Float32Array(G * 4),
    ready: false, scale: 1,
  }
}

// The outer side of the shirts worn under a jacket or hoodie, where they were modelled.
function wornUnder(parts) {
  const points = []
  const normals = []
  for (const { entry } of parts) {
    const { bv, geo, nVerts, mesh } = entry
    const nm = geo.getAttribute('normal')
    if (!nm || !entry.skinned) continue
    const stride = Math.max(1, Math.floor(nVerts / 4000))
    for (let v = 0; v < nVerts; v += stride) {
      points.push(bv[3 * v], bv[3 * v + 1], bv[3 * v + 2])
      _c.fromBufferAttribute(nm, v).transformDirection(mesh.bindMatrix)
      normals.push(_c.x, _c.y, _c.z)
    }
  }
  return points.length ? { points, normals } : null
}

// --- running -------------------------------------------------------------------------------------------

// Skinning of every guide this frame, where the pose puts it, and which way it falls.
function poseGuides(z) {
  const { S, T, g, source, up } = z
  applyWind(_wind)
  const pull = GRAVITY * (z.cfg.gravity ?? 1)
  for (let i = 0; i < z.G; i++) {
    const { entry, bones, at } = source[i]
    const m = entry.mw
    let a = 0, b = 0, c = 0, d = 0, e = 0, f = 0, h = 0, j = 0, k = 0, x = 0, y = 0, t = 0
    if (bones.length) {
      const bm = entry.bm
      for (const [o, w] of bones) {
        a += w * bm[o]; b += w * bm[o + 1]; c += w * bm[o + 2]
        d += w * bm[o + 4]; e += w * bm[o + 5]; f += w * bm[o + 6]
        h += w * bm[o + 8]; j += w * bm[o + 9]; k += w * bm[o + 10]
        x += w * bm[o + 12]; y += w * bm[o + 13]; t += w * bm[o + 14]
      }
    } else a = e = k = 1
    const s = i * 12 // columns: x axis, y axis, z axis, move
    const col = (o, u, v, w, one) => {
      S[s + o] = m[0] * u + m[4] * v + m[8] * w + (one ? m[12] : 0)
      S[s + o + 1] = m[1] * u + m[5] * v + m[9] * w + (one ? m[13] : 0)
      S[s + o + 2] = m[2] * u + m[6] * v + m[10] * w + (one ? m[14] : 0)
    }
    col(0, a, b, c); col(3, d, e, f); col(6, h, j, k); col(9, x, y, t, true)
    for (let r = 0; r < 3; r++) T[3 * i + r] = S[s + r] * at[0] + S[s + 3 + r] * at[1] + S[s + 6 + r] * at[2] + S[s + 9 + r]
    // which way was up when it was modelled, as the pose has turned it
    const ux = S[s] * up.x + S[s + 3] * up.y + S[s + 6] * up.z
    const uy = S[s + 1] * up.x + S[s + 4] * up.y + S[s + 7] * up.z
    const uz = S[s + 2] * up.x + S[s + 5] * up.y + S[s + 8] * up.z
    const len = Math.hypot(ux, uy, uz) || 1
    if (i === 0) z.scale = len * z.unit // world units per metre
    g[3 * i] = _wind.x
    g[3 * i + 1] = _wind.y - pull
    g[3 * i + 2] = _wind.z
    const nx = z.wall[4 * i], ny = z.wall[4 * i + 1], nz = z.wall[4 * i + 2]
    for (let r = 0; r < 3; r++) z.outward[3 * i + r] = (S[s + r] * nx + S[s + 3 + r] * ny + S[s + 6 + r] * nz) / len
    z.rest[3 * i] = (pull * ux) / len
    z.rest[3 * i + 1] = (pull * uy) / len
    z.rest[3 * i + 2] = (pull * uz) / len
  }
  // The modelled shape already holds itself up, so that much of gravity is taken off again. Not along a piece that
  // hangs down: its own length holds it there, and the pull is what brings a lock of hair back down after a jump.
  for (let i = 0; i < z.G; i++) {
    const j = z.parent[i]
    let x = z.rest[3 * i], y = z.rest[3 * i + 1], w = z.rest[3 * i + 2]
    if (j >= 0) {
      const dx = T[3 * i] - T[3 * j], dy = T[3 * i + 1] - T[3 * j + 1], dz = T[3 * i + 2] - T[3 * j + 2]
      const along = (x * dx + y * dy + w * dz) / (dx * dx + dy * dy + dz * dz || 1)
      if (along < 0) { x -= dx * along; y -= dy * along; w -= dz * along }
    }
    g[3 * i] += x
    g[3 * i + 1] += y
    g[3 * i + 2] += w
  }
  z.body.segments.forEach((s, i) => {
    const o = z.segs[i]
    const e = s.from.matrixWorld.elements
    o[0] = e[12]; o[1] = e[13]; o[2] = e[14]
    if (s.tip) { _a.copy(s.tip).applyMatrix4(s.from.matrixWorld); o[3] = _a.x; o[4] = _a.y; o[5] = _a.z } else {
      const t = s.to.matrixWorld.elements
      o[3] = t[12]; o[4] = t[13]; o[5] = t[14]
    }
  })
}
const _wind = new THREE.Vector3()

// How far point (x, y, z) is from a limb; leaves the way out in `out`.
const out = [0, 0, 0]
function fromLimb(o, x, y, z) {
  const dx = o[3] - o[0], dy = o[4] - o[1], dz = o[5] - o[2]
  const len2 = dx * dx + dy * dy + dz * dz
  let t = len2 > 1e-12 ? ((x - o[0]) * dx + (y - o[1]) * dy + (z - o[2]) * dz) / len2 : 0
  t = t < 0 ? 0 : t > 1 ? 1 : t
  out[0] = x - o[0] - dx * t
  out[1] = y - o[1] - dy * t
  out[2] = z - o[2] - dz * t
  return Math.sqrt(out[0] * out[0] + out[1] * out[1] + out[2] * out[2])
}

export function keepOut(z, g) {
  const { hits, hitAt, segs, p, goal, scale, outward, wall, lim, cfg } = z
  const i = 3 * g
  for (let h = hitAt[g]; h < hitAt[g + 1]; h += 3) {
    const o = segs[hits[h + 1]]
    let want = hits[h + 2] * scale
    // On the other side of the limb, though it cannot swing far enough to have gone round: a shove or a long frame threw
    // it through. Back to the side, from where it finds its way home; else it would be pushed out in front.
    fromLimb(o, goal[i], goal[i + 1], goal[i + 2])
    const [ax, ay, az] = out
    let d = fromLimb(o, p[i], p[i + 1], p[i + 2])
    const across = out[0] * ax + out[1] * ay + out[2] * az
    const away = ax * ax + ay * ay + az * az
    const most = (cfg.range ?? 0.05) * scale * lim[g]
    if (across < 0 && away > 1e-9 && most * most < away + Math.min(want * want, away)) {
      const back = across / away
      p[i] -= ax * back
      p[i + 1] -= ay * back
      p[i + 2] -= az * back
      d = fromLimb(o, p[i], p[i + 1], p[i + 2])
    }
    if (d >= want) continue
    const [ox, oy, oz] = out
    // the pose itself may put it closer (a bent knee, crossed legs): then that is close enough
    if (z.region[g] === z.body.segments[hits[h + 1]].region || z.region[g] >= 4) want = Math.min(want, fromLimb(o, goal[i], goal[i + 1], goal[i + 2]))
    if (d >= want || d < 1e-9) continue
    const push = (want - d) / d
    p[i] += ox * push
    p[i + 1] += oy * push
    p[i + 2] += oz * push
  }
  // the skin right next to it
  const nx = outward[i], ny = outward[i + 1], nz = outward[i + 2]
  if (nx || ny || nz) {
    const inward = -((p[i] - goal[i]) * nx + (p[i + 1] - goal[i + 1]) * ny + (p[i + 2] - goal[i + 2]) * nz) - wall[4 * g + 3] * scale
    if (inward > 0) { p[i] += nx * inward; p[i + 1] += ny * inward; p[i + 2] += nz * inward }
  }
}

// The same distance from the one it hangs from as the pose has it: cloth does not stretch.
function keepLength(z, a, b, hx, hy, hz) {
  const { p, goal } = z
  const length = Math.hypot(goal[a] - goal[b], goal[a + 1] - goal[b + 1], goal[a + 2] - goal[b + 2]) || 1e-9
  let x = p[a] - p[b], y = p[a + 1] - p[b + 1], w = p[a + 2] - p[b + 2]
  const d = Math.sqrt(x * x + y * y + w * w)
  if (d > 1e-9) { x *= length / d; y *= length / d; w *= length / d } else { x = hx; y = hy; w = hz }
  p[a] = p[b] + x; p[a + 1] = p[b + 1] + y; p[a + 2] = p[b + 2] + w
}

function withinRange(z, i, range) {
  const { p, goal } = z
  const x = p[3 * i] - goal[3 * i], y = p[3 * i + 1] - goal[3 * i + 1], w = p[3 * i + 2] - goal[3 * i + 2]
  const d = Math.sqrt(x * x + y * y + w * w)
  const max = range * z.lim[i]
  if (d <= max) return
  const s = d > 0 ? max / d : 0
  p[3 * i] = goal[3 * i] + x * s
  p[3 * i + 1] = goal[3 * i + 1] + y * s
  p[3 * i + 2] = goal[3 * i + 2] + w * s
}

function step(z, h, f0, f1) {
  const { cfg, order, parent, held, p, v, old, goal, T, T0, g, q, near, nbr, scale } = z
  const s = cfg.stiffness ?? 0.55
  const k = Math.max(8, 1080 * s * s)
  const keep = Math.exp(-(2 + 32 * (cfg.drag ?? 0.4)) * h)
  const carry = cfg.carry ?? 0.7
  const ride = carry * 0.5 // the share of the body's movement it simply goes along with, so a bounce does not throw it about
  const range = (cfg.range ?? 0.05) * scale
  const df = (f1 - f0) / h
  const apart = z.vary ? Math.max(0, Math.min(1, cfg.locks ?? 0)) : 0
  for (let i = 0; i < p.length; i++) p[i] += ride * (T[i] - T0[i]) * (f1 - f0)
  old.set(p)
  for (let i = 0; i < goal.length; i++) goal[i] = T0[i] + (T[i] - T0[i]) * f1
  for (const i of order) {
    const a = 3 * i
    if (held[i]) {
      p[a] = goal[a]; p[a + 1] = goal[a + 1]; p[a + 2] = goal[a + 2]
      q[4 * i] = q[4 * i + 1] = q[4 * i + 2] = 0; q[4 * i + 3] = 1
      continue
    }
    const j = parent[i]
    const b = 3 * j
    // where it hangs when the one above has swung: its modelled place, turned with that one
    const rx = goal[a] - goal[b], ry = goal[a + 1] - goal[b + 1], rz = goal[a + 2] - goal[b + 2]
    turn(q, j, rx, ry, rz)
    const hx = vec[0], hy = vec[1], hz = vec[2]
    const own = apart ? 1 + 0.5 * apart * z.vary[i] : 1
    const kOwn = k * own
    const keepOwn = apart ? keep ** (2 - own) : keep
    const home = [p[b] + hx, p[b + 1] + hy, p[b + 2] + hz]
    for (let r = 0; r < 3; r++) {
      const along = carry * (1 - ride) * (T[a + r] - T0[a + r]) * df
      v[a + r] = along + (v[a + r] - along) * keepOwn + (kOwn * (home[r] - p[a + r]) + g[a + r] * scale) * h
      p[a + r] += v[a + r] * h
    }
    keepLength(z, a, b, hx, hy, hz)
    withinRange(z, i, range)
    swing(q, j, i, hx, hy, hz, p[a] - p[b], p[a + 1] - p[b + 1], p[a + 2] - p[b + 2])
  }
  // neighbours share their swing, so it moves as cloth and not as separate strings; then the body has the last word
  const mix = 1 - (1 - Math.min(1, cfg.together ?? 0.4) * 0.6 * (1 - 0.9 * apart)) ** (h / STEP)
  const from = z.shared || (z.shared = new Float32Array(p.length))
  for (let i = 0; i < p.length; i++) from[i] = p[i] - goal[i]
  for (const i of order) {
    if (held[i]) continue
    const a = 3 * i
    const j = parent[i]
    const b = 3 * j
    for (let r = 0; r < 3; r++) {
      let sum = 0
      let count = 0
      for (let e = i * near; e < (i + 1) * near; e++) if (nbr[e] >= 0) { sum += from[3 * nbr[e] + r]; count++ }
      if (count) p[a + r] += (sum / count - from[a + r]) * mix
    }
    turn(q, j, goal[a] - goal[b], goal[a + 1] - goal[b + 1], goal[a + 2] - goal[b + 2])
    const [hx, hy, hz] = vec
    keepLength(z, a, b, hx, hy, hz)
    withinRange(z, i, range)
    keepOut(z, i)
    swing(q, j, i, hx, hy, hz, p[a] - p[b], p[a + 1] - p[b + 1], p[a + 2] - p[b + 2])
  }
  const fastest = 12 * scale
  for (const i of order) {
    for (let r = 3 * i; r < 3 * i + 3; r++) v[r] = Math.max(-fastest, Math.min(fastest, (p[r] - old[r]) / h))
  }
}

const vec = [0, 0, 0]
function turn(q, j, x, y, z) {
  const a = q[4 * j], b = q[4 * j + 1], c = q[4 * j + 2], w = q[4 * j + 3]
  const tx = 2 * (b * z - c * y), ty = 2 * (c * x - a * z), tz = 2 * (a * y - b * x)
  vec[0] = x + w * tx + b * tz - c * ty
  vec[1] = y + w * ty + c * tx - a * tz
  vec[2] = z + w * tz + a * ty - b * tx
}
// q[i] = the shortest turn from (hx, hy, hz) to (x, y, z), on top of q[j]
function swing(q, j, i, hx, hy, hz, x, y, z) {
  const l = Math.sqrt((hx * hx + hy * hy + hz * hz) * (x * x + y * y + z * z)) || 1e-9
  let a = hy * z - hz * y, b = hz * x - hx * z, c = hx * y - hy * x, w = l + hx * x + hy * y + hz * z
  let n = Math.sqrt(a * a + b * b + c * c + w * w)
  if (n < 1e-6 * l) { a = b = c = 0; w = n = 1 }
  a /= n; b /= n; c /= n; w /= n
  const e = q[4 * j], f = q[4 * j + 1], g = q[4 * j + 2], h = q[4 * j + 3]
  q[4 * i] = w * e + a * h + b * g - c * f
  q[4 * i + 1] = w * f - a * g + b * h + c * e
  q[4 * i + 2] = w * g + a * f - b * e + c * h
  q[4 * i + 3] = w * h - a * e - b * f - c * g
}

// What each guide adds to its vertices: its swing about its own place, taken back through its skinning.
function writeGuides(z) {
  const { S, A, T, p, q, held } = z
  const amount = Math.max(0, Math.min(1, z.cfg.amount ?? 1))
  const twist = amount * (z.cfg.turn ?? 0.6)
  for (let i = 0; i < z.G; i++) {
    const s = 12 * i
    if (held[i]) { A.fill(0, s, s + 12); continue }
    let x = q[4 * i] * twist, y = q[4 * i + 1] * twist, w = q[4 * i + 2] * twist
    const sign = q[4 * i + 3] < 0 ? -1 : 1
    let u = 1 - twist + twist * q[4 * i + 3] * sign
    x *= sign; y *= sign; w *= sign
    const n = Math.sqrt(x * x + y * y + w * w + u * u) || 1
    x /= n; y /= n; w /= n; u /= n
    // R − 1
    const R = [
      -2 * (y * y + w * w), 2 * (x * y + u * w), 2 * (x * w - u * y),
      2 * (x * y - u * w), -2 * (x * x + w * w), 2 * (y * w + u * x),
      2 * (x * w + u * y), 2 * (y * w - u * x), -2 * (x * x + y * y),
    ]
    const a = S[s], b = S[s + 1], c = S[s + 2], d = S[s + 3], e = S[s + 4], f = S[s + 5], g = S[s + 6], h = S[s + 7], k = S[s + 8]
    const c0 = e * k - f * h, c1 = f * g - d * k, c2 = d * h - e * g
    const det = a * c0 + b * c1 + c * c2
    if (Math.abs(det) < 1e-18) { A.fill(0, s, s + 12); continue }
    const I = [c0, c * h - b * k, b * f - c * e, c1, a * k - c * g, c * d - a * f, c2, b * g - a * h, a * e - b * d]
    const t = 3 * i
    for (let col = 0; col < 4; col++) {
      let vx = S[s + 3 * col], vy = S[s + 3 * col + 1], vz = S[s + 3 * col + 2]
      if (col === 3) { vx -= T[t]; vy -= T[t + 1]; vz -= T[t + 2] }
      let wx = R[0] * vx + R[3] * vy + R[6] * vz
      let wy = R[1] * vx + R[4] * vy + R[7] * vz
      let wz = R[2] * vx + R[5] * vy + R[8] * vz
      if (col === 3) { wx += (p[t] - T[t]) * amount; wy += (p[t + 1] - T[t + 1]) * amount; wz += (p[t + 2] - T[t + 2]) * amount }
      A[s + 3 * col] = (I[0] * wx + I[3] * wy + I[6] * wz) / det
      A[s + 3 * col + 1] = (I[1] * wx + I[4] * wy + I[7] * wz) / det
      A[s + 3 * col + 2] = (I[2] * wx + I[5] * wy + I[8] * wz) / det
    }
  }
}

function writeVertices(part, A) {
  const { entry, verts, at, count, gi, gw } = part
  const [l0, l1, l2, l3, l4, l5, l6, l7, l8] = entry.bindInvLin
  const arr = entry.attr.array
  for (let n = 0, e = 0; n < verts.length; n++) {
    const x = at[3 * n], y = at[3 * n + 1], z = at[3 * n + 2]
    let dx = 0, dy = 0, dz = 0
    for (const end = e + count[n]; e < end; e++) {
      const w = gw[e]
      const o = gi[e]
      dx += w * (A[o] * x + A[o + 3] * y + A[o + 6] * z + A[o + 9])
      dy += w * (A[o + 1] * x + A[o + 4] * y + A[o + 7] * z + A[o + 10])
      dz += w * (A[o + 2] * x + A[o + 5] * y + A[o + 8] * z + A[o + 11])
    }
    const v = 3 * verts[n]
    arr[v] += l0 * dx + l3 * dy + l6 * dz
    arr[v + 1] += l1 * dx + l4 * dy + l7 * dz
    arr[v + 2] += l2 * dx + l5 * dy + l8 * dz
  }
}

// --- handing the guides to the graphics card ---------------------------------------------------------------

const rooms = new Map() // skeleton -> how many guide matrices it has to carry

// Which slots each garment gets on each skeleton its parts use, and each vertex's guides as an attribute.
function assignSlots() {
  rooms.clear()
  for (const z of garments.values()) {
    z.outputs = new Map() // skeleton -> first slot
    for (const part of z.parts) {
      const { mesh, skinned, nVerts } = part.entry
      if (!skinned || !isRigDeltaShaderInstalled()) { part.attr = null; continue }
      const { skeleton } = mesh
      if (!z.outputs.has(skeleton)) {
        const first = rooms.get(skeleton) || 0
        z.outputs.set(skeleton, first)
        rooms.set(skeleton, first + z.G)
      }
      const base = z.outputs.get(skeleton)
      if (part.attr && part.base === base) continue
      detach(part)
      const data = new Float32Array(nVerts * 4)
      for (let n = 0, e = 0; n < part.verts.length; n++) {
        for (let k = 0; k < part.count[n]; k++, e++) data[4 * part.verts[n] + k] = packGuide(base + part.gi[e] / 12, part.gw[e])
      }
      part.base = base
      part.attr = new THREE.BufferAttribute(data, 4)
    }
  }
}

// The attribute is only on the part while it moves, so copies and exports of its geometry never see it.
function detach(part) {
  const { geo } = part.entry
  if (part.attr && geo.getAttribute(GAME_GUIDE_ATTR) === part.attr) geo.deleteAttribute(GAME_GUIDE_ATTR)
}

// Room for the guides behind the bones. Skeleton.update() only writes its own bones, so they stay put.
function matricesOf(skeleton) {
  const data = skeleton.boneMatrices
  const need = skeleton.bones.length + rooms.get(skeleton)
  if (data.length >= need * 16 && skeleton.boneTexture?.image.data === data) return data
  const size = Math.max(4, Math.ceil(Math.sqrt(need * 4) / 4) * 4)
  const bigger = new Float32Array(size * size * 4)
  bigger.set(data.subarray(0, skeleton.bones.length * 16))
  skeleton.boneTexture?.dispose()
  skeleton.boneMatrices = bigger
  skeleton.boneTexture = new THREE.DataTexture(bigger, size, size, THREE.RGBAFormat, THREE.FloatType)
  skeleton.boneTexture.needsUpdate = true
  return bigger
}

function sendGuides(z) {
  const { A, G } = z
  for (const [skeleton, first] of z.outputs) {
    const data = matricesOf(skeleton)
    for (let i = 0; i < G; i++) {
      const o = data.length - 16 * (first + i + 1)
      for (let col = 0; col < 4; col++) {
        data[o + 4 * col] = A[12 * i + 3 * col]
        data[o + 4 * col + 1] = A[12 * i + 3 * col + 1]
        data[o + 4 * col + 2] = A[12 * i + 3 * col + 2]
      }
    }
    skeleton.boneTexture.needsUpdate = true
  }
}

const isShown = (mesh) => {
  for (let o = mesh; o; o = o.parent) if (!o.visible) return false
  return true
}

let garments = new Map() // key -> garment

// Garments as they were with the other outfits on: changing back picks them up instead of building them again.
let putAway = [] // newest first
const MAX_PUT_AWAY = 40
const sameParts = (z, parts) => z.parts.length === parts.length && z.parts.every((p, i) => p.entry === parts[i].entry)

export const getGarments = () => [...garments.values()]

// wanted: [{ entry, cfg }] for every running game zone; meshes: every mesh there is (to find the body).
// outfits: mesh uuid → { names, worn } for the parts of models that have outfits (outfits.js, outfitsOfMeshes).
export function syncGameCloth(wanted, meshes, outfits = new Map()) {
  const next = makeGarments(wanted, meshes, outfits, garments, putAway)
  const gone = [...garments.values()].filter((z) => next.get(z.key) !== z)
  for (const z of gone) {
    z.ready = false
    z.parts.forEach(detach)
  }
  const wantedEntries = new Set(wanted.map((w) => w.entry))
  putAway = [...gone, ...putAway].filter((z) => next.get(z.key) !== z && z.parts.every((p) => wantedEntries.has(p.entry))).slice(0, MAX_PUT_AWAY)
  garments = next
  assignSlots()
}

// The same garments, built apart from the ones that are running (for the Unity export, unityPhysics.js).
export const buildGarments = (wanted, meshes, outfits = new Map()) => [...makeGarments(wanted, meshes, outfits, new Map()).values()]

// -> key → garment; one from `running` is used again when nothing it is built from has changed.
function makeGarments(wanted, meshes, outfits, running, before = []) {
  // the outfits a part is seen in: only the worn one for what is on now, its own for what is put away
  const seenIn = (mesh) => {
    const o = outfits.get(mesh.uuid)
    if (!o) return null
    return o.worn != null && (!o.names || o.names.includes(o.worn)) ? [o.worn] : o.names
  }
  const groups = new Map()
  for (const { entry, cfg } of wanted) {
    const key = `${entry.root.uuid}|${cfg.group || cfg.id}`
    if (!groups.has(key)) groups.set(key, [])
    groups.get(key).push({ entry, cfg })
  }
  const next = new Map()
  const bodies = new Map()
  const garmentMeshes = new Set(wanted.map((w) => w.entry.mesh))
  for (const [key, parts] of groups) {
    // a shirt under a jacket keeps the jacket off itself, and a waistband the loose shirt that hangs over it
    const { root } = parts[0].entry
    const worn = seenIn(parts[0].entry.mesh)
    const under = LAYER_UNDER[parts[0].cfg.preset]
    const inner = under ? wanted.filter((w) => w.entry.root === root && under.includes(w.cfg.preset) && together(worn, outfits.get(w.entry.mesh.uuid)?.names)) : []
    const own = meshes.filter((m) => { for (let o = m; o; o = o.parent) if (o === root) return true; return false })
    // a character can have a body for each outfit: only the one under this garment counts
    const skin = own.filter((m) => isSkin(m, garmentMeshes) && together(worn, outfits.get(m.uuid)?.names))
    const bodyKey = [root, ...(outfits.size ? skin : [])].map((o) => o.uuid).join()
    const built = [...[...parts, ...inner].map(({ entry, cfg }) => `${entry.geo.uuid}:${structureOf(cfg)}`), bodyKey].join('|')
    const now = running.get(key)
    const have = now?.built === built ? now : before.find((z) => z.key === key && z.built === built && sameParts(z, parts))
    if (have) {
      have.cfg = parts[0].cfg
      next.set(key, have)
      continue
    }
    let body = bodies.get(bodyKey)
    if (!body) {
      body = bodyOf(own.length ? own : [parts[0].entry.mesh])
      measureSkin(body, skin)
      bodies.set(bodyKey, body)
    }
    const garment = buildGarment(parts, body, inner.length ? wornUnder(inner) : null)
    if (!garment) continue
    garment.built = built
    garment.key = key
    next.set(key, garment)
  }
  return next
}

// Forget the garments these meshes are part of (what is left of them is built again by the next sync).
export function dropGameCloth(meshes) {
  putAway = putAway.filter((z) => !z.parts.some((p) => meshes.has(p.entry.mesh)))
  for (const [key, z] of garments) {
    if (!z.parts.some((p) => meshes.has(p.entry.mesh))) continue
    z.parts.forEach(detach)
    garments.delete(key)
  }
}

// Back to the clean pose; it starts again from there on the next step.
export function resetGameCloth(mesh = null) {
  for (const z of garments.values()) {
    if (mesh && !z.parts.some((p) => p.entry.mesh === mesh)) continue
    z.ready = false
    z.parts.forEach(detach)
  }
}

// One frame. `begin(entry, write)` readies a part's skinning and, to `write` to them, puts its vertices back.
export function stepGameCloth(dt, begin) {
  for (const z of garments.values()) {
    const shown = z.parts.filter((part) => isShown(part.entry.mesh))
    if (!shown.length) { z.ready = false; continue }
    for (const part of z.parts) begin(part.entry, !part.attr && shown.includes(part))
    poseGuides(z)
    const { T, T0, p, v, q, scale } = z
    let jump = !z.ready
    for (let i = 0; i < T.length && !jump; i += 3) jump = Math.hypot(T[i] - T0[i], T[i + 1] - T0[i + 1], T[i + 2] - T0[i + 2]) > 0.6 * scale
    if (jump) {
      // a cut, a scrub or the start: begin from the pose
      T0.set(T)
      p.set(T)
      v.fill(0)
      for (let i = 0; i < z.G; i++) { q[4 * i] = q[4 * i + 1] = q[4 * i + 2] = 0; q[4 * i + 3] = 1 }
      z.ready = true
    }
    const time = Math.min(Math.max(dt || 0, 0), MAX_STEPS * STEP)
    if (time > 0) {
      const n = Math.max(1, Math.ceil(time / STEP - 0.05))
      for (let s = 0; s < n; s++) step(z, time / n, s / n, (s + 1) / n)
      T0.set(T)
    }
    writeGuides(z)
    sendGuides(z)
    for (const part of shown) {
      if (!part.attr) writeVertices(part, z.A)
      else if (part.entry.geo.getAttribute(GAME_GUIDE_ATTR) !== part.attr) part.entry.geo.setAttribute(GAME_GUIDE_ATTR, part.attr)
    }
  }
}
