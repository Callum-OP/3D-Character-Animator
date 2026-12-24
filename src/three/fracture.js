import * as THREE from 'three'
import { sampleSurface } from './rigidBodies.js'

// ---------------------------------------------------------------------------
// Breaking a shape into solid chunks.
//
// Points are scattered over the surface and every bit of the model goes to its nearest one (a Voronoi split): each chunk
// is the whole model cut by the planes halfway to the other points. Where a cut goes through a closed shape the hole is
// filled, so the pieces are solid; open sheets (hair cards, a skirt) stay sheets. Pieces of one chunk that do not touch
// (two fingers) are separated afterwards.
// ---------------------------------------------------------------------------

// The triangles of some meshes exactly as they look now (pose and shape keys applied), in world space.
//   lookOf(mesh) -> { geometry?, material? } to use instead of the mesh's own
//   apart: keep the materials of different meshes apart, so every triangle can be traced to its mesh (soup.madeOf)
export function collectSoup(meshes, lookOf = null, { apart = false } = {}) {
  const soup = { pos: [], nrm: [], uv: [], col: [], tris: [], materials: [], madeOf: [], sources: [], colored: false }
  const p = new THREE.Vector3()
  const q = new THREE.Vector3()
  const normalMatrix = new THREE.Matrix3()
  for (const mesh of meshes) {
    mesh.updateWorldMatrix(true, false)
    const look = lookOf?.(mesh) || {}
    const geometry = look.geometry || mesh.geometry
    const material = look.material || mesh.material
    const position = geometry?.getAttribute('position')
    if (!position) continue
    const normal = geometry.getAttribute('normal')
    const uv = geometry.getAttribute('uv')
    const color = geometry.getAttribute('color')
    const own = geometry === mesh.geometry // a rewritten geometry has the same corners only when the mesh is a plain one
    normalMatrix.getNormalMatrix(mesh.matrixWorld)
    const base = soup.pos.length / 3
    const firstSlot = apart ? soup.materials.length : 0
    soup.sources.push({ mesh, count: position.count, own })
    for (let i = 0; i < position.count; i++) {
      if (own) mesh.getVertexPosition(i, p)
      else p.fromBufferAttribute(position, i)
      if (!normal) q.set(0, 0, 0)
      else if (mesh.isSkinnedMesh && own) {
        // Bend the normal with the skin: where does a point just above the surface go?
        const e = 1e-3
        const n = _n.fromBufferAttribute(normal, i)
        THREE.Mesh.prototype.getVertexPosition.call(mesh, i, q)
        mesh.applyBoneTransform(i, q.addScaledVector(n, e))
        q.sub(p).applyMatrix3(_m3.setFromMatrix4(mesh.matrixWorld)).normalize()
      } else q.fromBufferAttribute(normal, i).applyMatrix3(normalMatrix).normalize()
      p.applyMatrix4(mesh.matrixWorld)
      soup.pos.push(p.x, p.y, p.z)
      soup.nrm.push(q.x, q.y, q.z)
      soup.uv.push(uv ? uv.getX(i) : 0, uv ? uv.getY(i) : 0)
      soup.col.push(color ? color.getX(i) : 1, color ? color.getY(i) : 1, color ? color.getZ(i) : 1)
    }
    if (color) soup.colored = true
    const index = geometry.index
    const count = index ? index.count : position.count
    const flip = mesh.matrixWorld.determinant() < 0
    const list = Array.isArray(material) ? material : [material]
    const groups = Array.isArray(material) && geometry.groups.length ? geometry.groups : [{ start: 0, count, materialIndex: 0 }]
    for (const group of groups) {
      const mat = list[group.materialIndex] || list[0]
      let m = soup.materials.indexOf(mat, firstSlot)
      if (m < 0) { m = soup.materials.push(mat) - 1; soup.madeOf[m] = mesh }
      const end = Math.min(count, group.start + group.count)
      for (let i = group.start; i + 2 < end; i += 3) {
        const a = base + (index ? index.getX(i) : i)
        const b = base + (index ? index.getX(i + 1) : i + 1)
        const c = base + (index ? index.getX(i + 2) : i + 2)
        soup.tris.push(a, flip ? c : b, flip ? b : c, m)
      }
    }
  }
  // Models without normals (or with broken ones) get the flat ones.
  const { pos, nrm, tris } = soup
  for (let i = 0; i < tris.length; i += 4) {
    for (let k = 0; k < 3; k++) {
      const v = tris[i + k] * 3
      if (Math.abs(nrm[v]) + Math.abs(nrm[v + 1]) + Math.abs(nrm[v + 2]) > 1e-6) continue
      faceNormal(pos, tris[i], tris[i + 1], tris[i + 2], p)
      nrm[v] = p.x; nrm[v + 1] = p.y; nrm[v + 2] = p.z
    }
  }
  return soup
}
const _n = new THREE.Vector3()
const _m3 = new THREE.Matrix3()

function faceNormal(pos, a, b, c, out) {
  const o = a * 3
  const ux = pos[b * 3] - pos[o], uy = pos[b * 3 + 1] - pos[o + 1], uz = pos[b * 3 + 2] - pos[o + 2]
  const vx = pos[c * 3] - pos[o], vy = pos[c * 3 + 1] - pos[o + 1], vz = pos[c * 3 + 2] - pos[o + 2]
  out.set(uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx)
  return out.lengthSq() > 0 ? out.normalize() : out.set(0, 1, 0)
}

// The corners of some of a soup's triangles as one flat list (9 numbers a triangle).
export function flatTriangles(soup, tris = soup.tris) {
  const out = new Float32Array((tris.length / 4) * 9)
  let o = 0
  for (let i = 0; i < tris.length; i += 4) {
    for (let k = 0; k < 3; k++) {
      const v = tris[i + k] * 3
      out[o++] = soup.pos[v]; out[o++] = soup.pos[v + 1]; out[o++] = soup.pos[v + 2]
    }
  }
  return out
}

// Break the soup into about `pieces` chunks: a list of triangle lists into the same soup (which gains the cut corners).
export function fractureSoup(soup, pieces, random) {
  if (!soup.tris.length) return []
  const flat = flatTriangles(soup)
  const samples = sampleSurface(flat, Math.max(200, pieces * 12), random)
  const size = extent(soup.pos)
  const seeds = spread(samples, pieces, random)
  const chunks = []
  for (let i = 0; i < seeds.length; i++) {
    // Nearest neighbours first: they throw most of the model away at once.
    const others = seeds.map((s, j) => ({ s, j, d: distance2(s, seeds[i]) })).filter((o) => o.j !== i && o.d > 1e-18).sort((a, b) => a.d - b.d)
    let tris = soup.tris
    for (const { s, d } of others) {
      if (!tris.length) break
      const len = Math.sqrt(d)
      const n = [(s[0] - seeds[i][0]) / len, (s[1] - seeds[i][1]) / len, (s[2] - seeds[i][2]) / len]
      const at = (n[0] * (s[0] + seeds[i][0]) + n[1] * (s[1] + seeds[i][1]) + n[2] * (s[2] + seeds[i][2])) / 2
      tris = cut(soup, tris, n, at, size)
    }
    if (tris.length) chunks.push(...separate(soup, tris, size))
  }
  return chunks
}

const distance2 = (a, b) => (a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2 + (a[2] - b[2]) ** 2

function extent(pos) {
  const lo = [Infinity, Infinity, Infinity]
  const hi = [-Infinity, -Infinity, -Infinity]
  for (let i = 0; i < pos.length; i++) { const a = i % 3; if (pos[i] < lo[a]) lo[a] = pos[i]; if (pos[i] > hi[a]) hi[a] = pos[i] }
  return Math.max(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2], 1e-6)
}

// Evenly scattered but not regular: each new point is the best of a few random candidates.
function spread(samples, count, random) {
  const at = (i) => [samples[i * 3], samples[i * 3 + 1], samples[i * 3 + 2]]
  const n = samples.length / 3
  const out = [at(Math.floor(random() * n))]
  while (out.length < count) {
    let best = null
    let gap = -1
    for (let k = 0; k < 8; k++) {
      const c = at(Math.floor(random() * n))
      const d = Math.min(...out.map((o) => distance2(o, c)))
      if (d > gap) { gap = d; best = c }
    }
    if (!(gap > 0)) break
    out.push(best)
  }
  return out
}

// Keep what lies on the near side of the plane n.x = at, and fill the hole.
// soup.onCorner(a, b, onPlane, t), if set, is told of every corner made: t of the way from a to b, or a copy (a = b).
export function cut(soup, tris, n, at, size) {
  const { pos, nrm, uv, col } = soup
  const side = (v) => n[0] * pos[v * 3] + n[1] * pos[v * 3 + 1] + n[2] * pos[v * 3 + 2] - at
  const made = new Map()
  // The corner where an edge meets the plane. Always worked out from the kept end, so both triangles sharing the edge
  // (even across a texture seam, where the corners are separate) get exactly the same spot.
  const between = (inside, outside, di, dout) => {
    const key = inside * 67108864 + outside
    let v = made.get(key)
    if (v !== undefined) return v
    const t = di / (di - dout)
    v = pos.length / 3
    for (let k = 0; k < 3; k++) {
      pos.push(pos[inside * 3 + k] + (pos[outside * 3 + k] - pos[inside * 3 + k]) * t)
      col.push(col[inside * 3 + k] + (col[outside * 3 + k] - col[inside * 3 + k]) * t)
    }
    for (let k = 0; k < 2; k++) uv.push(uv[inside * 2 + k] + (uv[outside * 2 + k] - uv[inside * 2 + k]) * t)
    const x = [0, 1, 2].map((k) => nrm[inside * 3 + k] + (nrm[outside * 3 + k] - nrm[inside * 3 + k]) * t)
    const len = Math.hypot(...x) || 1
    nrm.push(x[0] / len, x[1] / len, x[2] / len)
    soup.onCorner?.(inside, outside, true, t)
    made.set(key, v)
    return v
  }
  const out = []
  const edges = [] // from, to, material: the rim of the hole, running the way the fill needs it
  for (let i = 0; i < tris.length; i += 4) {
    const m = tris[i + 3]
    const v = [tris[i], tris[i + 1], tris[i + 2]]
    const d = v.map(side)
    const kept = (d[0] <= 0) + (d[1] <= 0) + (d[2] <= 0)
    if (kept === 3) { out.push(v[0], v[1], v[2], m); continue }
    if (kept === 0) continue
    // Turn it so the odd one out comes first.
    let k = 0
    while ((d[k] <= 0) !== (kept === 1)) k++
    const a = v[k], b = v[(k + 1) % 3], c = v[(k + 2) % 3]
    const da = d[k], db = d[(k + 1) % 3], dc = d[(k + 2) % 3]
    if (kept === 1) {
      const ab = between(a, b, da, db)
      const ac = between(a, c, da, dc)
      out.push(a, ab, ac, m)
      edges.push(ac, ab, m)
    } else {
      const ab = between(b, a, db, da)
      const ac = between(c, a, dc, da)
      out.push(ab, b, c, m, ab, c, ac, m)
      edges.push(ab, ac, m)
    }
  }
  if (edges.length) fill(soup, out, edges, n, size)
  return out
}

// Corners with the same key are one: on the same spot and, when slicing, on the same side of every cut (soup.tag).
export function keyer({ pos, tag }, size) {
  const grid = 1e6 / size
  return (v) => `${Math.round(pos[v * 3] * grid)},${Math.round(pos[v * 3 + 1] * grid)},${Math.round(pos[v * 3 + 2] * grid)}${tag ? `:${tag[v]}` : ''}`
}

// Close the hole: join the rim's edges into loops and fill each loop (leaving out the loops inside it).
function fill(soup, out, edges, n, size) {
  const { pos, nrm, uv, col } = soup
  const key = keyer(soup, size)
  const starts = new Map()
  for (let i = 0; i < edges.length; i += 3) {
    const from = key(edges[i])
    if (from === key(edges[i + 1])) continue
    if (!starts.has(from)) starts.set(from, [])
    starts.get(from).push(i)
  }
  const u = Math.abs(n[1]) < 0.9 ? [n[2], 0, -n[0]] : [0, -n[2], n[1]]
  const ul = Math.hypot(...u)
  u.forEach((x, i) => { u[i] = x / ul })
  const w = [n[1] * u[2] - n[2] * u[1], n[2] * u[0] - n[0] * u[2], n[0] * u[1] - n[1] * u[0]]
  const flat = (v) => new THREE.Vector2(
    pos[v * 3] * u[0] + pos[v * 3 + 1] * u[1] + pos[v * 3 + 2] * u[2],
    pos[v * 3] * w[0] + pos[v * 3 + 1] * w[1] + pos[v * 3 + 2] * w[2],
  )

  const loops = []
  for (const [first, list] of starts) {
    while (list.length) {
      const ring = []
      let at = first
      let m = 0
      let closed = false
      for (;;) {
        const next = starts.get(at)
        if (!next?.length) break // an open sheet: nothing to fill
        const e = next.pop()
        ring.push(edges[e])
        m = edges[e + 2]
        at = key(edges[e + 1])
        if (at === first) { closed = true; break }
      }
      if (closed && ring.length > 2) {
        const points = ring.map(flat)
        const area = THREE.ShapeUtils.area(points)
        if (Math.abs(area) > size * size * 1e-9) loops.push({ ring, points, area: Math.abs(area), way: Math.sign(area), m, holes: [], solid: true })
      }
    }
  }
  loops.sort((a, b) => b.area - a.area)
  loops.forEach((loop, i) => {
    for (let j = i - 1; j >= 0; j--) {
      if (!inside(loop.points[0], loops[j].points)) continue
      // Running the other way round it is a hole; the same way, something solid inside (a body in its shirt), which
      // gets a face of its own. Either way the outer face leaves room for it.
      if (loops[j].solid) {
        loops[j].holes.push(loop)
        loop.solid = loop.way === loops[j].way
      }
      break
    }
  })
  for (const loop of loops) {
    if (!loop.solid) continue
    const ring = loop.ring.concat(...loop.holes.map((h) => h.ring))
    const points = loop.points.concat(...loop.holes.map((h) => h.points))
    const base = pos.length / 3
    for (const v of ring) {
      pos.push(pos[v * 3], pos[v * 3 + 1], pos[v * 3 + 2])
      col.push(col[v * 3], col[v * 3 + 1], col[v * 3 + 2])
      uv.push(uv[v * 2], uv[v * 2 + 1])
      nrm.push(n[0], n[1], n[2])
      soup.onCorner?.(v, v, false)
    }
    for (const [a, b, c] of THREE.ShapeUtils.triangulateShape(loop.points, loop.holes.map((h) => h.points))) {
      const turn = (points[b].x - points[a].x) * (points[c].y - points[a].y) - (points[b].y - points[a].y) * (points[c].x - points[a].x)
      if (turn >= 0) out.push(base + a, base + b, base + c, loop.m)
      else out.push(base + a, base + c, base + b, loop.m)
    }
  }
}

function inside(p, ring) {
  let is = false
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const a = ring[i], b = ring[j]
    if ((a.y > p.y) !== (b.y > p.y) && p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x) is = !is
  }
  return is
}

// Split one chunk into the parts that hang together. Loose bits that sit against each other (an eye in its socket,
// strands of hair) stay together.
function separate(soup, tris, size) {
  const key = keyer(soup, size)
  const ids = new Map()
  const parent = []
  const find = (i) => { while (parent[i] !== i) { parent[i] = parent[parent[i]]; i = parent[i] } return i }
  const idOf = new Map()
  const id = (v) => {
    let i = idOf.get(v)
    if (i !== undefined) return i
    const k = key(v)
    i = ids.get(k)
    if (i === undefined) { i = parent.length; parent.push(i); ids.set(k, i) }
    idOf.set(v, i)
    return i
  }
  for (let i = 0; i < tris.length; i += 4) {
    const a = find(id(tris[i]))
    parent[find(id(tris[i + 1]))] = a
    parent[find(id(tris[i + 2]))] = a
  }
  const parts = new Map()
  for (let i = 0; i < tris.length; i += 4) {
    const root = find(id(tris[i]))
    let part = parts.get(root)
    if (!part) parts.set(root, (part = { tris: [], lo: [Infinity, Infinity, Infinity], hi: [-Infinity, -Infinity, -Infinity] }))
    part.tris.push(tris[i], tris[i + 1], tris[i + 2], tris[i + 3])
    for (let k = 0; k < 3; k++) {
      for (let a = 0; a < 3; a++) {
        const x = soup.pos[tris[i + k] * 3 + a]
        if (x < part.lo[a]) part.lo[a] = x
        if (x > part.hi[a]) part.hi[a] = x
      }
    }
  }
  const near = size * 0.01
  const groups = []
  for (const part of [...parts.values()].sort((a, b) => b.tris.length - a.tris.length)) {
    const home = groups.find((g) => [0, 1, 2].every((a) => part.lo[a] <= g.hi[a] + near && part.hi[a] >= g.lo[a] - near))
    if (!home) { groups.push(part); continue }
    for (const t of part.tris) home.tris.push(t)
    for (let a = 0; a < 3; a++) { home.lo[a] = Math.min(home.lo[a], part.lo[a]); home.hi[a] = Math.max(home.hi[a], part.hi[a]) }
  }
  return groups.map((g) => g.tris)
}

// One chunk as geometry, with `center` as its origin: a list of { geometry, material, source, corners }, where source is
// the mesh it came from (see `apart`) and corners the soup's corner behind every vertex.
export function chunkGeometries(soup, tris, center) {
  const byMaterial = new Map()
  for (let i = 0; i < tris.length; i += 4) {
    const m = tris[i + 3]
    let g = byMaterial.get(m)
    if (!g) byMaterial.set(m, (g = { map: new Map(), pos: [], nrm: [], uv: [], col: [], index: [] }))
    for (let k = 0; k < 3; k++) {
      const v = tris[i + k]
      let at = g.map.get(v)
      if (at === undefined) {
        at = g.map.size
        g.map.set(v, at)
        for (let a = 0; a < 3; a++) g.pos.push(soup.pos[v * 3 + a] - center[a])
        g.nrm.push(soup.nrm[v * 3], soup.nrm[v * 3 + 1], soup.nrm[v * 3 + 2])
        g.uv.push(soup.uv[v * 2], soup.uv[v * 2 + 1])
        g.col.push(soup.col[v * 3], soup.col[v * 3 + 1], soup.col[v * 3 + 2])
      }
      g.index.push(at)
    }
  }
  return [...byMaterial].map(([m, g]) => {
    const geometry = new THREE.BufferGeometry()
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(g.pos, 3))
    geometry.setAttribute('normal', new THREE.Float32BufferAttribute(g.nrm, 3))
    geometry.setAttribute('uv', new THREE.Float32BufferAttribute(g.uv, 2))
    if (soup.colored && soup.materials[m]?.vertexColors) geometry.setAttribute('color', new THREE.Float32BufferAttribute(g.col, 3))
    geometry.setIndex(g.index)
    return { geometry, material: soup.materials[m], source: soup.madeOf[m], corners: [...g.map.keys()] }
  })
}
