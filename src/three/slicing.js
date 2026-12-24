import { cut, flatTriangles, keyer } from './fracture.js'
import { sampleSurface, seededRandom } from './rigidBodies.js'

// ---------------------------------------------------------------------------
// Cutting a shape along flat slices the person chose.
//
// A slice is a plane:  { n: [x,y,z], at, sides: null | [{ n, at }, { n, at }] }
// Without `sides` it goes through everything. With them it is a stroke drawn on the screen: it cuts right through
// whatever the stroke crosses, and leaves the rest whole (an arm can be cut without the body behind the same plane).
//
// Unlike an explosion's chunks, the pieces must not grow back together: both sides of a cut have their new corners on
// the same spots, so every corner carries the cuts it lies on (`tag`) and only corners with the same tag are one.
// ---------------------------------------------------------------------------

const dot = (n, pos, v) => n[0] * pos[v * 3] + n[1] * pos[v * 3 + 1] + n[2] * pos[v * 3 + 2]

function sets(parent) {
  const find = (i) => { while (parent[i] !== i) { parent[i] = parent[parent[i]]; i = parent[i] } return i }
  return { find, join: (a, b) => { parent[find(b)] = find(a) } }
}

export function soupSize({ pos }) {
  const lo = [Infinity, Infinity, Infinity]
  const hi = [-Infinity, -Infinity, -Infinity]
  for (let i = 0; i < pos.length; i++) { const a = i % 3; if (pos[i] < lo[a]) lo[a] = pos[i]; if (pos[i] > hi[a]) hi[a] = pos[i] }
  return Math.max(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2], 1e-6)
}

// Where the plane meets the shape: { hit, rest, at, lines }.
//   hit    the triangles to cut       rest   those left alone
//   at     the plane, moved a hair if it ran exactly through corners
//   lines  the outline of the cut: 6 numbers a piece
export function crossPlane(soup, tris, slice, size) {
  const { pos } = soup
  const { n, sides } = slice
  const key = weld(soup, size)
  let at = slice.at
  const d = new Float64Array(pos.length / 3)
  const near = size * 1e-6
  for (let go = 0; go < 24; go++) {
    let clear = true
    for (let v = 0; v < d.length; v++) { d[v] = dot(n, pos, v) - at; if (Math.abs(d[v]) < near) clear = false }
    if (clear) break
    at += near * 2.7
  }
  const rest = []
  const crossing = []
  const parent = []
  const { find, join } = sets(parent)
  const edges = new Map()
  for (let i = 0; i < tris.length; i += 4) {
    const v = [tris[i], tris[i + 1], tris[i + 2]]
    const below = v.map((x) => d[x] <= 0)
    if (below[0] === below[1] && below[1] === below[2]) { rest.push(v[0], v[1], v[2], tris[i + 3]); continue }
    const id = parent.push(parent.length) - 1
    const ends = []
    for (let k = 0; k < 3; k++) {
      const a = v[k]
      const b = v[(k + 1) % 3]
      if (below[k] === below[(k + 1) % 3]) continue
      const t = d[a] / (d[a] - d[b])
      ends.push(pos[a * 3] + (pos[b * 3] - pos[a * 3]) * t, pos[a * 3 + 1] + (pos[b * 3 + 1] - pos[a * 3 + 1]) * t, pos[a * 3 + 2] + (pos[b * 3 + 2] - pos[a * 3 + 2]) * t)
      const ka = key(a)
      const kb = key(b)
      const edge = ka < kb ? `${ka}|${kb}` : `${kb}|${ka}`
      if (edges.has(edge)) join(edges.get(edge), id)
      else edges.set(edge, id)
    }
    crossing.push({ i, id, ends })
  }
  // One entry for every separate outline.
  const outlines = new Map()
  for (const c of crossing) {
    const root = find(c.id)
    let o = outlines.get(root)
    if (!o) outlines.set(root, (o = { list: [], in: [-Infinity, -Infinity], lo: [Infinity, Infinity, Infinity], hi: [-Infinity, -Infinity, -Infinity] }))
    o.list.push(c)
    for (let k = 0; k < c.ends.length; k++) { const a = k % 3; o.lo[a] = Math.min(o.lo[a], c.ends[k]); o.hi[a] = Math.max(o.hi[a], c.ends[k]) }
    if (sides) for (let k = 0; k < c.ends.length; k += 3) sides.forEach((s, j) => { o.in[j] = Math.max(o.in[j], s.n[0] * c.ends[k] + s.n[1] * c.ends[k + 1] + s.n[2] * c.ends[k + 2] - s.at) })
  }
  const all = [...outlines.values()]
  const touched = all.filter((o) => !sides || (o.in[0] > 0 && o.in[1] > 0))
  // What lies inside something that is cut (a body in its shirt) is cut with it.
  const inside = (o) => touched.some((t) => [0, 1, 2].every((a) => o.lo[a] >= t.lo[a] - near && o.hi[a] <= t.hi[a] + near))
  const hit = []
  const lines = []
  const cutting = new Set(touched)
  for (const o of all) if (!cutting.has(o) && inside(o)) cutting.add(o)
  for (const o of all) {
    for (const { i, ends } of o.list) {
      ;(cutting.has(o) ? hit : rest).push(tris[i], tris[i + 1], tris[i + 2], tris[i + 3])
      if (cutting.has(o)) lines.push(...ends)
    }
  }
  return { hit, rest, at, lines }
}

function weld(soup, size) {
  const key = keyer(soup, size)
  const seen = new Map()
  return (v) => {
    let k = seen.get(v)
    if (k === undefined) seen.set(v, (k = key(v)))
    return k
  }
}

const tagsOf = (tag) => (tag ? tag.split(',').filter(Boolean) : [])
const opposite = (t) => t.slice(0, -1) + (t.endsWith('+') ? '-' : '+')

// Cut the soup (which gains corners) along every slice.
// Returns { pieces: [{ tris, tags: ['0+', '1-'...] }], missed: [the slices that touched nothing] }
export function sliceSoup(soup, slices) {
  const size = soupSize(soup)
  const shells = shellsOf(soup, size)
  soup.tag = new Array(soup.pos.length / 3).fill('')
  let now = ''
  // Told by cut() about every corner it makes, between corners a and b (or a copy: a = b).
  const others = soup.onCorner
  soup.onCorner = (a, b, onPlane, t) => {
    others?.(a, b, onPlane, t)
    shells.push(shells[a])
    const both = soup.tag[a] === soup.tag[b] ? soup.tag[a] : tagsOf(soup.tag[a]).filter((t) => tagsOf(soup.tag[b]).includes(t)).map((t) => `${t},`).join('')
    soup.tag.push(onPlane ? `${both}${now},` : both)
  }
  let tris = soup.tris
  const missed = []
  const planes = slices.map((slice, k) => {
    const { hit, rest, at } = crossPlane(soup, tris, slice, size)
    if (!hit.length) { missed.push(k); return { ...slice, at } }
    now = `${k}-`
    const low = cut(soup, hit, slice.n, at, size)
    now = `${k}+`
    const high = cut(soup, hit, slice.n.map((x) => -x), -at, size)
    tris = rest
    for (const t of low) tris.push(t)
    for (const t of high) tris.push(t)
    return { ...slice, at }
  })
  soup.onCorner = others
  const pieces = gather(soup, partsOf(soup, tris, size, shells), planes, missed, size)
  return { pieces, missed }
}

// Which connected shell of the untouched model every corner belongs to.
function shellsOf(soup, size) {
  const out = new Array(soup.pos.length / 3).fill(-1)
  connect(soup, soup.tris, size).forEach((tris, s) => { for (let i = 0; i < tris.length; i++) if (i % 4 < 3) out[tris[i]] = s })
  return out
}

function connect(soup, tris, size) {
  const key = weld(soup, size)
  const ids = new Map()
  const parent = []
  const { find, join } = sets(parent)
  const id = (v) => {
    const k = key(v)
    let i = ids.get(k)
    if (i === undefined) ids.set(k, (i = parent.push(parent.length) - 1))
    return i
  }
  for (let i = 0; i < tris.length; i += 4) { const a = id(tris[i]); join(a, id(tris[i + 1])); join(a, id(tris[i + 2])) }
  const parts = new Map()
  for (let i = 0; i < tris.length; i += 4) {
    const root = find(id(tris[i]))
    if (!parts.has(root)) parts.set(root, [])
    parts.get(root).push(tris[i], tris[i + 1], tris[i + 2], tris[i + 3])
  }
  return [...parts.values()]
}

function partsOf(soup, tris, size, shells) {
  return connect(soup, tris, size).map((list) => {
    const part = { tris: list, tags: new Set(), shells: new Set([shells[list[0]]]), lo: [Infinity, Infinity, Infinity], hi: [-Infinity, -Infinity, -Infinity], cut: false }
    for (let i = 0; i < list.length; i++) {
      if (i % 4 === 3) continue
      for (const t of tagsOf(soup.tag[list[i]])) part.tags.add(t)
      for (let a = 0; a < 3; a++) { const x = soup.pos[list[i] * 3 + a]; part.lo[a] = Math.min(part.lo[a], x); part.hi[a] = Math.max(part.hi[a], x) }
    }
    // On both sides of one cut: the slice did not go all the way through it.
    for (const t of [...part.tags]) if (part.tags.has(opposite(t))) { part.tags.delete(t); part.tags.delete(opposite(t)) }
    part.cut = part.tags.size > 0
    part.size = Math.max(part.hi[0] - part.lo[0], part.hi[1] - part.lo[1], part.hi[2] - part.lo[2])
    return part
  })
}

// Models are made of many loose shells (eyes, hair, clothes). Put each with the piece it belongs to: the nearest one on
// the same side of every cut. Two halves of one shell never go back together.
function gather(soup, parts, planes, missed, size) {
  const random = seededRandom(3)
  for (const part of parts) {
    planes.forEach(({ n, at, sides }, k) => {
      if (sides || missed.includes(k)) return // a slice through everything also sorts what it did not cut
      const middle = [0, 1, 2].reduce((sum, a) => sum + (n[a] * (part.lo[a] + part.hi[a])) / 2, 0)
      part.tags.add(`${k}${middle > at ? '+' : '-'}`)
    })
  }
  parts.sort((a, b) => (b.cut - a.cut) || b.size - a.size)
  const groups = []
  const gapTo = (p, g) => Math.hypot(...[0, 1, 2].map((a) => Math.max(0, p.lo[a] - g.hi[a], g.lo[a] - p.hi[a])))
  for (const part of parts) {
    part.dots = sampleSurface(flatTriangles(soup, part.tris), part.size > size * 0.2 ? 160 : 16, random)
    const crumb = part.size < size * 0.004
    let home = null
    let best = Infinity
    for (const g of groups) {
      if ([...part.tags].some((t) => g.tags.has(opposite(t)))) continue
      if (!crumb && [...part.shells].some((s) => g.shells.has(s))) continue
      const gap = gapTo(part, g)
      if (part.cut && !crumb && gap > size * 0.01) continue // two cut-off ends are only one piece if they touch
      if (gap >= best) continue
      const d = between(part.dots, g.dots)
      if (d < best) { best = d; home = g }
    }
    if (!home) { groups.push({ ...part, tris: [...part.tris], dots: [...part.dots] }); continue }
    for (const t of part.tris) home.tris.push(t)
    for (const x of part.dots) home.dots.push(x)
    for (const t of part.tags) home.tags.add(t)
    for (const s of part.shells) home.shells.add(s)
    for (let a = 0; a < 3; a++) { home.lo[a] = Math.min(home.lo[a], part.lo[a]); home.hi[a] = Math.max(home.hi[a], part.hi[a]) }
  }
  return groups.map((g) => ({ tris: g.tris, tags: [...g.tags] }))
}

function between(a, b) {
  let best = Infinity
  for (let i = 0; i < a.length; i += 3) {
    for (let j = 0; j < b.length; j += 3) {
      const d = (a[i] - b[j]) ** 2 + (a[i + 1] - b[j + 1]) ** 2 + (a[i + 2] - b[j + 2]) ** 2
      if (d < best) best = d
    }
  }
  return Math.sqrt(best)
}
