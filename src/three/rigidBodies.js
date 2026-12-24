// ---------------------------------------------------------------------------
// Rigid bodies: solid things that fall, topple, bounce and come to rest (the object ragdoll and the pieces of an
// explosion). Like the character ragdoll it is run once and BAKED, so the result can be scrubbed, looped and recorded.
//
// Plain numbers in, plain numbers out; no scene access. Each body is a set of points on its surface plus a box:
//   points against the ground   a plane
//   points against the world    its triangles. A point has gone through when the line from the body's middle to that
//                               point crosses one, which works for thin floors and the inside of rooms, not only solids
//   points against other bodies their boxes
// Contacts are solved with friction and a little bounce (sequential impulses). Nothing is random: same input, same fall.
// ---------------------------------------------------------------------------

const STEP = 1 / 120
const ITERATIONS = 8
const BOUNCE = 0.22
const FRICTION = 0.6
const SETTLE_TIME = 0.35
const MAX_SPEED = 60
const JOINT_DRAG = 4 // how fast a limp joint stops swinging, a second

// --- the world's triangles, in a tree so that a short line only meets the few near it ------------------------------

export function buildTriangleTree(tris) {
  const count = Math.floor((tris?.length || 0) / 9)
  if (!count) return null
  const order = new Uint32Array(count)
  const mid = new Float32Array(count * 3)
  for (let i = 0; i < count; i++) {
    order[i] = i
    for (let a = 0; a < 3; a++) mid[i * 3 + a] = (tris[i * 9 + a] + tris[i * 9 + 3 + a] + tris[i * 9 + 6 + a]) / 3
  }
  const nodes = [] // { box: [6], left, right } or { box, from, to }
  const make = (from, to) => {
    const box = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity]
    for (let i = from; i < to; i++) {
      const o = order[i] * 9
      for (let k = 0; k < 9; k++) {
        const a = k % 3
        const v = tris[o + k]
        if (v < box[a]) box[a] = v
        if (v > box[a + 3]) box[a + 3] = v
      }
    }
    const index = nodes.push({ box, from, to, left: -1, right: -1 }) - 1
    if (to - from > 6) {
      let axis = 0
      let widest = -1
      for (let a = 0; a < 3; a++) {
        let lo = Infinity
        let hi = -Infinity
        for (let i = from; i < to; i++) {
          const v = mid[order[i] * 3 + a]
          if (v < lo) lo = v
          if (v > hi) hi = v
        }
        if (hi - lo > widest) { widest = hi - lo; axis = a }
      }
      if (widest > 0) {
        order.subarray(from, to).sort((a, b) => mid[a * 3 + axis] - mid[b * 3 + axis])
        const half = (from + to) >> 1
        nodes[index].left = make(from, half)
        nodes[index].right = make(half, to)
      }
    }
    return index
  }
  make(0, count)
  return { tris, order, nodes }
}

const stack = []
const hit = { t: 0, nx: 0, ny: 0, nz: 0 }

// First triangle crossed going from a to b: fills `hit` (how far along, and its normal turned towards a).
function firstHit(tree, ax, ay, az, bx, by, bz) {
  const dx = bx - ax
  const dy = by - ay
  const dz = bz - az
  let best = 1
  let found = false
  stack.length = 0
  stack.push(0)
  while (stack.length) {
    const node = tree.nodes[stack.pop()]
    const b = node.box
    let lo = 0
    let hi = best
    if (Math.abs(dx) > 1e-12) {
      const p = (b[0] - ax) / dx, q = (b[3] - ax) / dx
      lo = Math.max(lo, Math.min(p, q)); hi = Math.min(hi, Math.max(p, q))
    } else if (ax < b[0] || ax > b[3]) continue
    if (Math.abs(dy) > 1e-12) {
      const p = (b[1] - ay) / dy, q = (b[4] - ay) / dy
      lo = Math.max(lo, Math.min(p, q)); hi = Math.min(hi, Math.max(p, q))
    } else if (ay < b[1] || ay > b[4]) continue
    if (Math.abs(dz) > 1e-12) {
      const p = (b[2] - az) / dz, q = (b[5] - az) / dz
      lo = Math.max(lo, Math.min(p, q)); hi = Math.min(hi, Math.max(p, q))
    } else if (az < b[2] || az > b[5]) continue
    if (lo > hi + 1e-9) continue
    if (node.left >= 0) { stack.push(node.left, node.right); continue }
    for (let i = node.from; i < node.to; i++) {
      const o = tree.order[i] * 9
      const T = tree.tris
      const e1x = T[o + 3] - T[o], e1y = T[o + 4] - T[o + 1], e1z = T[o + 5] - T[o + 2]
      const e2x = T[o + 6] - T[o], e2y = T[o + 7] - T[o + 1], e2z = T[o + 8] - T[o + 2]
      const nx = e1y * e2z - e1z * e2y, ny = e1z * e2x - e1x * e2z, nz = e1x * e2y - e1y * e2x
      const det = -(dx * nx + dy * ny + dz * nz)
      if (Math.abs(det) < 1e-14) continue
      const sx = ax - T[o], sy = ay - T[o + 1], sz = az - T[o + 2]
      const t = (sx * nx + sy * ny + sz * nz) / det
      if (t < 0 || t > best) continue
      const cx = sy * dz - sz * dy, cy = sz * dx - sx * dz, cz = sx * dy - sy * dx
      const u = (e2x * cx + e2y * cy + e2z * cz) / det
      const v = -(e1x * cx + e1y * cy + e1z * cz) / det
      if (u < -1e-6 || v < -1e-6 || u + v > 1 + 1e-6) continue
      const len = Math.hypot(nx, ny, nz) || 1
      const side = det > 0 ? 1 / len : -1 / len
      best = t
      found = true
      hit.nx = nx * side; hit.ny = ny * side; hit.nz = nz * side
    }
  }
  hit.t = best
  return found
}

// --- making a body out of a shape -----------------------------------------------------------------------------------

export function seededRandom(seed) {
  let s = (seed | 0) + 0x6d2b79f5
  return () => {
    s = (s + 0x6d2b79f5) | 0
    let t = Math.imul(s ^ (s >>> 15), 1 | s)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

// `n` points spread evenly over a surface (flat list of triangles), as a flat list of positions.
export function sampleSurface(tris, n, random) {
  const count = Math.floor(tris.length / 9)
  const sums = new Float64Array(count)
  let total = 0
  for (let i = 0; i < count; i++) {
    const o = i * 9
    const ax = tris[o + 3] - tris[o], ay = tris[o + 4] - tris[o + 1], az = tris[o + 5] - tris[o + 2]
    const bx = tris[o + 6] - tris[o], by = tris[o + 7] - tris[o + 1], bz = tris[o + 8] - tris[o + 2]
    total += Math.hypot(ay * bz - az * by, az * bx - ax * bz, ax * by - ay * bx)
    sums[i] = total
  }
  const out = new Float64Array(n * 3)
  if (!(total > 0)) {
    for (let i = 0; i < n * 3; i++) out[i] = tris[i % 3] || 0
    return out
  }
  for (let i = 0; i < n; i++) {
    const at = ((i + random()) / n) * total
    let lo = 0
    let hi = count - 1
    while (lo < hi) {
      const m = (lo + hi) >> 1
      if (sums[m] < at) lo = m + 1
      else hi = m
    }
    let u = random()
    let v = random()
    if (u + v > 1) { u = 1 - u; v = 1 - v }
    const o = lo * 9
    for (let a = 0; a < 3; a++) out[i * 3 + a] = tris[o + a] + u * (tris[o + 3 + a] - tris[o + a]) + v * (tris[o + 6 + a] - tris[o + a])
  }
  return out
}

const rotate = (q, x, y, z, out) => {
  const [qx, qy, qz, qw] = q
  const tx = 2 * (qy * z - qz * y), ty = 2 * (qz * x - qx * z), tz = 2 * (qx * y - qy * x)
  out[0] = x + qw * tx + qy * tz - qz * ty
  out[1] = y + qw * ty + qz * tx - qx * tz
  out[2] = z + qw * tz + qx * ty - qy * tx
  return out
}

// tris: the shape where it stands now, in world space. quaternion: which way its box is turned.
// solid: how much of its box the shape fills (a jagged chunk less than a crate), for bumping into other bodies.
export function makeBody(tris, { quaternion = [0, 0, 0, 1], points = 26, random = seededRandom(1), velocity = [0, 0, 0], spin = [0, 0, 0], solid = 1 } = {}) {
  const samples = sampleSurface(tris, Math.max(120, points * 5), random)
  const n = samples.length / 3
  const center = [0, 0, 0]
  for (let i = 0; i < samples.length; i++) center[i % 3] += samples[i] / n
  const inverse = [-quaternion[0], -quaternion[1], -quaternion[2], quaternion[3]]
  const v = [0, 0, 0]
  const local = (src, i) => rotate(inverse, src[i] - center[0], src[i + 1] - center[1], src[i + 2] - center[2], v)

  const lo = [Infinity, Infinity, Infinity]
  const hi = [-Infinity, -Infinity, -Infinity]
  // The outermost corner in each of 26 directions: what it really stands on and lands on.
  const directions = []
  for (let x = -1; x <= 1; x++) for (let y = -1; y <= 1; y++) for (let z = -1; z <= 1; z++) if (x || y || z) directions.push([x, y, z])
  const far = directions.map(() => ({ d: -Infinity, p: null }))
  for (let i = 0; i + 2 < tris.length; i += 3) {
    local(tris, i)
    for (let a = 0; a < 3; a++) { if (v[a] < lo[a]) lo[a] = v[a]; if (v[a] > hi[a]) hi[a] = v[a] }
    for (let k = 0; k < 26; k++) {
      const d = directions[k][0] * v[0] + directions[k][1] * v[1] + directions[k][2] * v[2]
      if (d > far[k].d + 1e-9) { far[k].d = d; far[k].p = [v[0], v[1], v[2]] }
    }
  }
  const size = Math.max(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2], 1e-4)
  const chosen = []
  const gap = (p) => {
    let best = Infinity
    for (const c of chosen) best = Math.min(best, (c[0] - p[0]) ** 2 + (c[1] - p[1]) ** 2 + (c[2] - p[2]) ** 2)
    return best
  }
  for (const f of far) if (f.p && gap(f.p) > (size * 0.02) ** 2) chosen.push(f.p)
  // Then the rest of the surface, each time the spot furthest from those already taken.
  const pool = []
  for (let i = 0; i < samples.length; i += 3) { local(samples, i); pool.push([v[0], v[1], v[2]]) }
  const near = pool.map(gap)
  while (chosen.length < points && pool.length) {
    let k = 0
    for (let i = 1; i < near.length; i++) if (near[i] > near[k]) k = i
    if (!(near[k] > (size * 0.04) ** 2)) break
    const p = pool[k]
    chosen.push(p)
    for (let i = 0; i < pool.length; i++) near[i] = Math.min(near[i], (pool[i][0] - p[0]) ** 2 + (pool[i][1] - p[1]) ** 2 + (pool[i][2] - p[2]) ** 2)
  }

  const thin = size * 0.03
  const half = [0, 1, 2].map((a) => Math.max((hi[a] - lo[a]) / 2, thin))
  const middle = [0, 1, 2].map((a) => (hi[a] + lo[a]) / 2)
  const mass = Math.max(half[0] * half[1] * half[2] * 8, 1e-9)
  const inertia = [0, 1, 2].map((a) => (mass / 3) * (half[(a + 1) % 3] ** 2 + half[(a + 2) % 3] ** 2))
  let radius = 0
  for (const p of chosen) radius = Math.max(radius, Math.hypot(...p))
  return {
    center, quaternion: [...quaternion], points: chosen.flat(), half: half.map((h) => h * solid), middle, radius: Math.max(radius, thin), mass, inertia,
    velocity: [...velocity], spin: [...spin],
  }
}

// --- the simulation -------------------------------------------------------------------------------------------------

function live(body) {
  const n = body.points.length / 3
  return {
    x: [...body.center], q: [...body.quaternion], v: [...body.velocity], w: [...body.spin],
    R: new Float64Array(9), points: body.points, world: new Float64Array(n * 3), n,
    half: body.half, middle: body.middle, radius: body.radius,
    im: 1 / body.mass, ii: body.inertia.map((i) => 1 / Math.max(i, 1e-15)),
    J: new Float64Array(9), // inverse inertia, in world axes
    ignore: new Uint8Array(n), // points that started inside the scenery: left alone until they are out
    still: 0, asleep: false, moved: false,
  }
}

function place(b) {
  const [x, y, z, w] = b.q
  const R = b.R
  R[0] = 1 - 2 * (y * y + z * z); R[1] = 2 * (x * y - z * w); R[2] = 2 * (x * z + y * w)
  R[3] = 2 * (x * y + z * w); R[4] = 1 - 2 * (x * x + z * z); R[5] = 2 * (y * z - x * w)
  R[6] = 2 * (x * z - y * w); R[7] = 2 * (y * z + x * w); R[8] = 1 - 2 * (x * x + y * y)
  for (let i = 0; i < 3; i++) {
    for (let j = 0; j < 3; j++) {
      b.J[i * 3 + j] = R[i * 3] * b.ii[0] * R[j * 3] + R[i * 3 + 1] * b.ii[1] * R[j * 3 + 1] + R[i * 3 + 2] * b.ii[2] * R[j * 3 + 2]
    }
  }
  const p = b.points
  for (let i = 0; i < p.length; i += 3) {
    b.world[i] = b.x[0] + R[0] * p[i] + R[1] * p[i + 1] + R[2] * p[i + 2]
    b.world[i + 1] = b.x[1] + R[3] * p[i] + R[4] * p[i + 1] + R[5] * p[i + 2]
    b.world[i + 2] = b.x[2] + R[6] * p[i] + R[7] * p[i + 1] + R[8] * p[i + 2]
  }
}

// How easily body b gives way at offset r in direction n.
function give(b, rx, ry, rz, nx, ny, nz) {
  const cx = ry * nz - rz * ny, cy = rz * nx - rx * nz, cz = rx * ny - ry * nx
  const J = b.J
  return b.im + cx * (J[0] * cx + J[1] * cy + J[2] * cz) + cy * (J[3] * cx + J[4] * cy + J[5] * cz) + cz * (J[6] * cx + J[7] * cy + J[8] * cz)
}

function shove(b, rx, ry, rz, px, py, pz) {
  b.v[0] += px * b.im; b.v[1] += py * b.im; b.v[2] += pz * b.im
  const cx = ry * pz - rz * py, cy = rz * px - rx * pz, cz = rx * py - ry * px
  const J = b.J
  b.w[0] += J[0] * cx + J[1] * cy + J[2] * cz
  b.w[1] += J[3] * cx + J[4] * cy + J[5] * cz
  b.w[2] += J[6] * cx + J[7] * cy + J[8] * cz
}

const speedOf = (b) => Math.hypot(b.v[0], b.v[1], b.v[2]) + Math.hypot(b.w[0], b.w[1], b.w[2]) * b.radius

// bodies: from makeBody. Returns { fps, frames, duration, tracks: [{ p: [x,y,z,...], q: [x,y,z,w,...] }] }, one entry
// per frame; a body that has come to rest stops adding frames (it holds its last one).
//   world        flat triangle list the bodies bump into
//   groundY      the ground; null = none
//   scale        1 = metres and a person-sized world
//   maxDuration  seconds
//   seams        [{ a, b, n, at }]: bodies a and b start with their flat cut faces together, a on the side n points to.
//                They rest and slide on that face until they have come apart; their boxes would overlap there.
//   joints       [{ a, b, at, limit }]: bodies a and b hang together at the point `at`, like a shoulder. limit(qa, qb), given
//                how they are turned, says how b has to turn to be allowed ([x,y,z], axis times angle), or null
export function simulateRigidBodies(bodies, { world = null, groundY = 0, scale = 1, fps = 30, maxDuration = 6, seams = [], joints = [] } = {}) {
  const tree = buildTriangleTree(world)
  const all = bodies.map(live)
  const gravity = 9.8 * scale
  const slop = 0.002 * scale
  const rate = Math.max(1, Math.min(120, Number(fps) || 30))
  const tracks = all.map(() => ({ p: [], q: [] }))
  const round = (v) => Math.round(v * 1e5) / 1e5
  const save = (b, track) => { track.p.push(...b.x.map(round)); track.q.push(...b.q.map(round)) }
  all.forEach((b, i) => { place(b); save(b, tracks[i]) })

  // Something that starts below the ground (a basement) is not thrown up to it.
  const floorOf = all.map((b) => {
    if (groundY === null) return -Infinity
    if (b.x[1] >= groundY) return groundY
    let low = Infinity
    for (let i = 1; i < b.world.length; i += 3) low = Math.min(low, b.world[i])
    return low
  })
  const apart = new Uint8Array(all.length * all.length) // pairs that may collide: once they have been clear of each other
  const contacts = []

  // Bodies that hang together come to rest, and wake, together.
  const island = all.map((b) => [b])
  const jointed = new Set() // pairs that never bump into each other
  const hinges = joints.map(({ a, b, at, limit }) => {
    jointed.add(Math.min(a, b) * all.length + Math.max(a, b))
    if (island[a] !== island[b]) {
      const from = island[b]
      for (const body of from) island[a].push(body)
      for (const body of from) island[all.indexOf(body)] = island[a]
    }
    const local = (o) => { const d = [0, 1, 2].map((i) => at[i] - o.x[i]); return [0, 1, 2].map((i) => o.R[i] * d[0] + o.R[3 + i] * d[1] + o.R[6 + i] * d[2]) }
    return { a: all[a], b: all[b], la: local(all[a]), lb: local(all[b]), limit }
  })
  all.forEach((b, i) => { b.mates = island[i]; b.linked = island[i].length > 1 })
  const wake = (b) => { for (const mate of b.mates) { mate.asleep = false; mate.still = 0 } }
  const iterations = joints.length ? ITERATIONS + 6 : ITERATIONS

  // A seam as two planes, one riding on each body, for the points of the other.
  const seamOf = new Map()
  for (const { a, b, n, at } of seams) {
    const [k, j, s] = a < b ? [a, b, 1] : [b, a, -1]
    const face = (points, on, dir) => {
      const o = all[on]
      const R = o.R
      const turned = [0, 1, 2].map((i) => R[i] * n[0] * dir + R[3 + i] * n[1] * dir + R[6 + i] * n[2] * dir)
      return { a: all[points], b: o, n: turned, at: dir * (at - n[0] * o.x[0] - n[1] * o.x[1] - n[2] * o.x[2]), skip: null }
    }
    seamOf.set(k * all.length + j, [face(k, j, s), face(j, k, -s)])
  }
  const pointsOnFace = (f) => {
    const { a, b, n } = f
    const R = b.R
    const first = !f.skip
    if (first) f.skip = new Uint8Array(a.n)
    for (let i = 0; i < a.world.length; i += 3) {
      if (f.skip[i / 3]) continue
      const dx = a.world[i] - b.x[0], dy = a.world[i + 1] - b.x[1], dz = a.world[i + 2] - b.x[2]
      const l = [R[0] * dx + R[3] * dy + R[6] * dz, R[1] * dx + R[4] * dy + R[7] * dz, R[2] * dx + R[5] * dy + R[8] * dz]
      const depth = f.at - (n[0] * l[0] + n[1] * l[1] + n[2] * l[2])
      if (depth <= 0) continue
      if (first && depth > a.radius * 0.05) { f.skip[i / 3] = 1; continue } // it bulges past the cut: not part of the face
      if ([0, 1, 2].some((k) => Math.abs(l[k] - b.middle[k]) > b.half[k] * 1.02 + slop)) continue
      contacts.push({
        a, b, x: a.world[i], y: a.world[i + 1], z: a.world[i + 2], depth,
        nx: R[0] * n[0] + R[1] * n[1] + R[2] * n[2], ny: R[3] * n[0] + R[4] * n[1] + R[5] * n[2], nz: R[6] * n[0] + R[7] * n[1] + R[8] * n[2],
      })
    }
  }

  const pointsInBox = (a, b, first) => {
    let deepest = 0
    for (let i = 0; i < a.world.length; i += 3) {
      const dx = a.world[i] - b.x[0], dy = a.world[i + 1] - b.x[1], dz = a.world[i + 2] - b.x[2]
      const R = b.R
      const l = [R[0] * dx + R[3] * dy + R[6] * dz - b.middle[0], R[1] * dx + R[4] * dy + R[7] * dz - b.middle[1], R[2] * dx + R[5] * dy + R[8] * dz - b.middle[2]]
      let axis = -1
      let depth = Infinity
      for (let k = 0; k < 3; k++) {
        const d = b.half[k] - Math.abs(l[k])
        if (d <= 0) { axis = -1; break }
        if (d < depth) { depth = d; axis = k }
      }
      if (axis < 0) continue
      deepest = Math.max(deepest, depth)
      if (first) continue
      const s = l[axis] < 0 ? -1 : 1
      contacts.push({ a, b, x: a.world[i], y: a.world[i + 1], z: a.world[i + 2], nx: R[axis] * s, ny: R[3 + axis] * s, nz: R[6 + axis] * s, depth })
    }
    return deepest
  }

  const total = Math.round(maxDuration / STEP)
  let nextFrame = 1
  let frames = 0
  for (let step = 0; step < total; step++) {
    contacts.length = 0
    for (let k = 0; k < all.length; k++) {
      const a = all[k]
      if (!a.asleep) {
        a.v[1] -= gravity * STEP
        for (let i = 0; i < a.world.length; i += 3) {
          const x = a.world[i], y = a.world[i + 1], z = a.world[i + 2]
          if (y < floorOf[k]) contacts.push({ a, b: null, x, y, z, nx: 0, ny: 1, nz: 0, depth: floorOf[k] - y })
          if (!tree) continue
          if (!firstHit(tree, a.x[0], a.x[1], a.x[2], x, y, z)) { a.ignore[i / 3] = 0; continue }
          const depth = (1 - hit.t) * -((x - a.x[0]) * hit.nx + (y - a.x[1]) * hit.ny + (z - a.x[2]) * hit.nz)
          if (step === 0 && depth > a.radius * 0.08) a.ignore[i / 3] = 1
          if (!a.ignore[i / 3]) contacts.push({ a, b: null, x, y, z, nx: hit.nx, ny: hit.ny, nz: hit.nz, depth })
        }
      }
      for (let j = k + 1; j < all.length; j++) {
        const b = all[j]
        if (a.asleep && b.asleep) continue
        const pair = k * all.length + j
        if (jointed.has(pair)) continue
        const reach = a.radius + b.radius
        const near = (a.x[0] - b.x[0]) ** 2 + (a.x[1] - b.x[1]) ** 2 + (a.x[2] - b.x[2]) ** 2 < reach * reach
        if (!near) { apart[pair] = 1; continue }
        const from = contacts.length
        const deepest = Math.max(pointsInBox(a, b, !apart[pair]), pointsInBox(b, a, !apart[pair]))
        if (!apart[pair] && deepest <= Math.min(a.radius, b.radius) * 0.06) apart[pair] = 1
        if (!apart[pair]) seamOf.get(pair)?.forEach(pointsOnFace)
        if (contacts.length > from) { // a moving one wakes one that lies still
          if (a.asleep && speedOf(b) > 0.35 * scale) wake(a)
          if (b.asleep && speedOf(a) > 0.35 * scale) wake(b)
        }
      }
    }

    for (const c of contacts) {
      const { a, b } = c
      c.ax = c.x - a.x[0]; c.ay = c.y - a.x[1]; c.az = c.z - a.x[2]
      c.movesA = !a.asleep
      c.movesB = !!b && !b.asleep
      if (b) { c.bx = c.x - b.x[0]; c.by = c.y - b.x[1]; c.bz = c.z - b.x[2] }
      const k = (c.movesA ? give(a, c.ax, c.ay, c.az, c.nx, c.ny, c.nz) : 0) + (c.movesB ? give(b, c.bx, c.by, c.bz, c.nx, c.ny, c.nz) : 0)
      c.mass = k > 0 ? 1 / k : 0
      c.push = 0
      c.tx = 0; c.ty = 0; c.tz = 0
      relative(c)
      const vn = rel[0] * c.nx + rel[1] * c.ny + rel[2] * c.nz
      c.bounce = vn < -0.8 * scale ? -vn * BOUNCE : 0
    }
    const rows = hinges.length ? hingeRows(hinges) : []
    for (let it = 0; it < iterations; it++) {
      for (const r of rows) solveRow(r)
      for (const c of contacts) {
        if (!c.mass) continue
        relative(c)
        const vn = rel[0] * c.nx + rel[1] * c.ny + rel[2] * c.nz
        const before = c.push
        c.push = Math.max(0, before + (c.bounce - vn) * c.mass)
        const dn = c.push - before
        apply(c, c.nx * dn, c.ny * dn, c.nz * dn)
        // Friction: stop it sliding, as far as the pressure on it allows.
        relative(c)
        const vn2 = rel[0] * c.nx + rel[1] * c.ny + rel[2] * c.nz
        const sx = rel[0] - vn2 * c.nx, sy = rel[1] - vn2 * c.ny, sz = rel[2] - vn2 * c.nz
        const slide = Math.hypot(sx, sy, sz)
        if (slide < 1e-9) continue
        const dx = sx / slide, dy = sy / slide, dz = sz / slide
        const k = (c.movesA ? give(c.a, c.ax, c.ay, c.az, dx, dy, dz) : 0) + (c.movesB ? give(c.b, c.bx, c.by, c.bz, dx, dy, dz) : 0)
        const px = c.tx, py = c.ty, pz = c.tz
        c.tx -= sx / k; c.ty -= sy / k; c.tz -= sz / k
        const grip = Math.hypot(c.tx, c.ty, c.tz)
        const most = FRICTION * c.push
        if (grip > most) { const f = most / grip; c.tx *= f; c.ty *= f; c.tz *= f }
        apply(c, c.tx - px, c.ty - py, c.tz - pz)
      }
    }
    // Ease overlapping things apart by moving them, which adds no speed. Only as far as the deepest contact asks.
    const lift = new Map()
    for (const c of contacts) {
      const d = Math.min(Math.max(0, c.depth - slop) * 0.2, 0.02 * scale)
      if (!d) continue
      const share = c.movesB ? (c.movesA ? 0.5 : 0) : 1
      if (c.movesA) raise(lift, c.a, c.nx, c.ny, c.nz, d * (c.b ? share : 1))
      if (c.movesB) raise(lift, c.b, -c.nx, -c.ny, -c.nz, d * (1 - share))
    }

    let awake = 0
    const touching = new Set()
    for (const c of contacts) { touching.add(c.a); if (c.b) touching.add(c.b) }
    for (const b of all) {
      if (b.asleep) continue
      const speed = Math.hypot(...b.v)
      if (speed > MAX_SPEED * scale) for (let a = 0; a < 3; a++) b.v[a] *= (MAX_SPEED * scale) / speed
      const drag = 1 - 0.05 * STEP
      // Limp things are full of small tugs: the longer they lie, the more they are held still.
      const turnDrag = 1 - (touching.has(b) ? (b.linked ? 3 + Math.min(step * STEP, 6) : 1.6) : 0.15) * STEP
      const from = [...b.x]
      const up = lift.get(b)
      for (let a = 0; a < 3; a++) {
        b.v[a] *= drag
        b.w[a] *= turnDrag
        b.x[a] += b.v[a] * STEP + (up ? up[a] : 0)
      }
      // The middle must never pass through a wall, however fast it goes.
      if (tree && firstHit(tree, from[0], from[1], from[2], b.x[0], b.x[1], b.x[2])) {
        const t = Math.max(0, hit.t - 0.02)
        for (let a = 0; a < 3; a++) b.x[a] = from[a] + (b.x[a] - from[a]) * t
        const n = [hit.nx, hit.ny, hit.nz]
        const into = b.v[0] * n[0] + b.v[1] * n[1] + b.v[2] * n[2]
        if (into < 0) for (let a = 0; a < 3; a++) { b.v[a] -= n[a] * into * (1 + BOUNCE); b.x[a] += n[a] * slop }
      }
      turn(b)
      place(b)
      const quiet = b.linked
        ? Math.hypot(...b.v) < 0.16 * scale && Math.hypot(...b.w) < 1.2
        : touching.has(b) && Math.hypot(...b.v) < 0.07 * scale && Math.hypot(...b.w) < 0.25
      b.still = quiet ? b.still + STEP : 0
    }
    for (const b of all) {
      if (b.asleep) continue
      if (b.mates.every((mate) => mate.asleep || mate.still >= SETTLE_TIME)) b.asleep = true
      else awake++
    }
    for (const b of all) if (b.asleep) { b.v.fill(0); b.w.fill(0) }

    const time = (step + 1) * STEP
    if (time + 1e-9 >= nextFrame / rate) {
      frames = nextFrame
      all.forEach((b, i) => {
        const track = tracks[i]
        const have = track.p.length / 3
        if (b.asleep && have > frames - 1) {
          // resting: one last frame, then hold
          if (!b.parked) save(b, track)
          b.parked = true
          return
        }
        if (b.asleep && b.parked) return
        // woken again: fill the pause it lay still through
        for (let f = have; f < frames; f++) { track.p.push(...track.p.slice(-3)); track.q.push(...track.q.slice(-4)) }
        save(b, track)
        b.parked = b.asleep
      })
      nextFrame++
    }
    if (!awake && nextFrame - 1 === Math.ceil(time * rate - 1e-6)) break
  }
  return { fps: rate, frames, duration: frames / rate, tracks }
}

// --- joints ---------------------------------------------------------------------------------------------------------

// This step's equations: three to hold the two ends together, one to bring a joint bent too far back.
function hingeRows(hinges) {
  const rows = []
  for (const { a, b, la, lb, limit } of hinges) {
    if (a.asleep && b.asleep) continue
    const arm = (o, l) => [0, 1, 2].map((i) => o.R[i * 3] * l[0] + o.R[i * 3 + 1] * l[1] + o.R[i * 3 + 2] * l[2])
    const ra = arm(a, la)
    const rb = arm(b, lb)
    // Flesh resists turning.
    const d = [0, 1, 2].map((i) => a.w[i] - b.w[i])
    const turning = Math.hypot(...d)
    if (turning > 1e-6) {
      const n = d.map((v) => v / turning)
      twist(a, b, n, (-turning * JOINT_DRAG * STEP) / (turnGive(a, n) + turnGive(b, n)))
    }
    for (let i = 0; i < 3; i++) {
      const n = [i === 0 ? 1 : 0, i === 1 ? 1 : 0, i === 2 ? 1 : 0]
      const gap = a.x[i] + ra[i] - b.x[i] - rb[i]
      const k = (a.asleep ? 0 : give(a, ...ra, ...n)) + (b.asleep ? 0 : give(b, ...rb, ...n))
      rows.push({
        a, b, movesA: !a.asleep, movesB: !b.asleep, ax: ra[0], ay: ra[1], az: ra[2], bx: rb[0], by: rb[1], bz: rb[2],
        n, mass: k > 0 ? 1 / k : 0, want: (-gap * 0.2) / STEP,
      })
    }
    const over = limit?.(a.q, b.q)
    const angle = over ? Math.hypot(...over) : 0
    if (angle > 1e-3) {
      const n = over.map((v) => v / angle)
      const k = turnGive(a, n) + turnGive(b, n)
      if (k > 0) rows.push({ a, b, n, turn: true, mass: 1 / k, want: Math.min((angle * 0.1) / STEP, 5), push: 0 })
    }
  }
  return rows
}

function solveRow(r) {
  if (r.turn) {
    const speed = [0, 1, 2].reduce((s, i) => s + (r.b.w[i] - r.a.w[i]) * r.n[i], 0)
    const before = r.push
    r.push = Math.max(0, before + (r.want - speed) * r.mass) // it may turn back faster, never be held
    twist(r.a, r.b, r.n, before - r.push)
    return
  }
  relative(r)
  const p = (r.want - rel[0] * r.n[0] - rel[1] * r.n[1] - rel[2] * r.n[2]) * r.mass
  apply(r, r.n[0] * p, r.n[1] * p, r.n[2] * p)
}

const turned = (b, n) => { const J = b.J; return [0, 1, 2].map((i) => J[i * 3] * n[0] + J[i * 3 + 1] * n[1] + J[i * 3 + 2] * n[2]) }
const turnGive = (b, n) => { if (b.asleep) return 0; const t = turned(b, n); return t[0] * n[0] + t[1] * n[1] + t[2] * n[2] }
// Turn a by p about n, and b the other way.
function twist(a, b, n, p) {
  if (!Number.isFinite(p)) return
  if (!a.asleep) { const t = turned(a, n); for (let i = 0; i < 3; i++) a.w[i] += t[i] * p }
  if (!b.asleep) { const t = turned(b, n); for (let i = 0; i < 3; i++) b.w[i] -= t[i] * p }
}

const rel = [0, 0, 0]
// How fast the two sides move against each other at a contact.
function relative(c) {
  const { a, b } = c
  rel[0] = a.v[0] + a.w[1] * c.az - a.w[2] * c.ay
  rel[1] = a.v[1] + a.w[2] * c.ax - a.w[0] * c.az
  rel[2] = a.v[2] + a.w[0] * c.ay - a.w[1] * c.ax
  if (!b) return
  rel[0] -= b.v[0] + b.w[1] * c.bz - b.w[2] * c.by
  rel[1] -= b.v[1] + b.w[2] * c.bx - b.w[0] * c.bz
  rel[2] -= b.v[2] + b.w[0] * c.by - b.w[1] * c.bx
}

function apply(c, px, py, pz) {
  if (c.movesA) shove(c.a, c.ax, c.ay, c.az, px, py, pz)
  if (c.movesB) shove(c.b, c.bx, c.by, c.bz, -px, -py, -pz)
}

function raise(lift, b, nx, ny, nz, d) {
  if (!(d > 0)) return
  let m = lift.get(b)
  if (!m) lift.set(b, (m = [0, 0, 0]))
  const have = m[0] * nx + m[1] * ny + m[2] * nz
  if (have >= d) return
  m[0] += nx * (d - have); m[1] += ny * (d - have); m[2] += nz * (d - have)
}

function turn(b) {
  const [x, y, z, w] = b.q
  const [wx, wy, wz] = b.w
  const h = STEP / 2
  const q = [x + h * (wx * w + wy * z - wz * y), y + h * (wy * w + wz * x - wx * z), z + h * (wz * w + wx * y - wy * x), w - h * (wx * x + wy * y + wz * z)]
  const len = Math.hypot(...q) || 1
  b.q = q.map((v) => v / len)
}

// Drop the keys a straight blend between their neighbours already gives, so the key list stays short.
export function thinKeys(keys, { position = 0.002, angle = 0.01 } = {}) {
  if (keys.length < 3) return keys
  const fits = (a, b, k) => {
    const f = (k.time - a.time) / (b.time - a.time)
    if (Math.hypot(...k.position.map((v, i) => v - (a.position[i] + (b.position[i] - a.position[i]) * f))) > position) return false
    const dot = a.quaternion.reduce((s, v, i) => s + v * b.quaternion[i], 0)
    const mix = a.quaternion.map((v, i) => v + ((dot < 0 ? -1 : 1) * b.quaternion[i] - v) * f)
    const len = Math.hypot(...mix) || 1
    const same = Math.min(1, Math.abs(k.quaternion.reduce((s, v, i) => s + v * mix[i], 0) / len))
    return 2 * Math.acos(same) <= angle
  }
  const out = [keys[0]]
  let from = 0
  while (from < keys.length - 1) {
    let to = from + 1
    while (to + 1 < keys.length && to - from < 15) {
      let good = true
      for (let i = from + 1; i <= to && good; i++) good = fits(keys[from], keys[to + 1], keys[i])
      if (!good) break
      to++
    }
    out.push(keys[to])
    from = to
  }
  return out
}
