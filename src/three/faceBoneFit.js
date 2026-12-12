// ---------------------------------------------------------------------------
// Face expressions on face bones the app did not make (a game character's face rig, VRoid / MMD eye and teeth bones):
// whatever the bones are called, and in whatever language, each one is given the move and turn that best makes the
// skin it holds follow the Face Rigger's ARKit shapes (faceRigMath.js). Pure: no scene.
//
// With small moves, linear blend skinning is linear in every bone's move t and turn w (about its own origin c), counting
// what a bone passes on to the bones under it: a vertex's offset is
//   sum over the face bones a it hangs from (directly or through a bone under a) of W(i,a) * (t_a + w_a x (p_i - c_a))
// with W(i,a) its skin weight on a and the bones under a. So the bones are fitted by least squares, one shape at a
// time: only the bones holding skin the shape moves take part, and the vertices it moves most count most. A rig's brow
// or lid bone holds a wide patch of skin round its feature; weighing every vertex the same, keeping that patch still
// won over moving the feature, and a brow went up a fifth of the way.
// ---------------------------------------------------------------------------

// rows: [{ points: Float32Array (face space), links: [[vertex, boneIndex, weight] ...] }]: only the weights on
//   face bones, each already summed up its chain (see chainWeights).
// bones: [{ pivot: [x, y, z] }] (face space); U: the face's size (points are scaled by it, so moves are in U and
//   turns in radians, comparable in the fit).
// shapes: { name: [Float32Array per row] } face-space offsets of each row's vertices.
// Returns { name: Float32Array(bones * 6) } [tx, ty, tz, wx, wy, wz] per bone, moves in face units (not U).
const DAMP_TURN = 3e-3

export function fitFaceBoneMotions(rows, bones, shapes, U, quality = null) {
  const B = bones.length
  if (!B) return {}
  const J = [] // per row: per vertex, its columns [bone, W, qx, qy, qz]
  for (const row of rows) {
    const byVertex = new Map()
    const p = row.points
    for (const [v, b, w] of row.links) {
      if (!(w > 1e-4)) continue
      let list = byVertex.get(v)
      if (!list) byVertex.set(v, (list = []))
      list.push([b, w, (p[v * 3] - bones[b].pivot[0]) / U, (p[v * 3 + 1] - bones[b].pivot[1]) / U, (p[v * 3 + 2] - bones[b].pivot[2]) / U])
    }
    J.push(byVertex)
  }
  const out = {}
  for (const [name, perRow] of Object.entries(shapes)) {
    const want = (r, v) => {
      const d = perRow?.[r]
      return d ? [d[v * 3] / U, d[v * 3 + 1] / U, d[v * 3 + 2] / U] : [0, 0, 0]
    }
    // how far the shape moves anything the face bones hold
    let peak = 0
    J.forEach((byVertex, r) => {
      for (const v of byVertex.keys()) peak = Math.max(peak, Math.hypot(...want(r, v)))
    })
    if (peak < 1e-6) continue
    // and the face as a whole: bones that only hold skin the shape barely moves (the teeth in a smile, the eyeballs in
    // a blink) are not given it
    let whole = 0
    for (const d of perRow || []) if (d) for (let i = 0; i < d.length; i += 3) whole = Math.max(whole, Math.hypot(d[i], d[i + 1], d[i + 2]) / U)
    if (peak < 0.5 * whole) continue
    // the bones that hold skin it moves
    const active = new Map()
    J.forEach((byVertex, r) => {
      for (const [v, list] of byVertex) {
        if (Math.hypot(...want(r, v)) < 0.05 * peak) continue
        for (const [b] of list) if (!active.has(b)) active.set(b, active.size)
      }
    })
    if (!active.size) continue
    const N = active.size * 6
    const A = new Float64Array(N * N)
    const rhs = new Float64Array(N)
    J.forEach((byVertex, r) => {
      for (const [v, list] of byVertex) {
        const cols = list.filter(([b]) => active.has(b))
        if (!cols.length) continue
        const w3 = want(r, v)
        // the skin it moves most counts most; the still skin round it still counts
        const k = 0.03 + (Math.hypot(...w3) / peak) ** 2
        const blocks = cols.map(([b, w, qx, qy, qz]) => [active.get(b), blockOf(w, qx, qy, qz)])
        for (const [a, Ja] of blocks) {
          for (let c = 0; c < 6; c++) rhs[a * 6 + c] += k * (Ja[0][c] * w3[0] + Ja[1][c] * w3[1] + Ja[2][c] * w3[2])
          for (const [b2, Jb] of blocks) {
            for (let rr = 0; rr < 6; rr++) {
              for (let c = 0; c < 6; c++) {
                A[(a * 6 + rr) * N + b2 * 6 + c] += k * (Ja[0][rr] * Jb[0][c] + Ja[1][rr] * Jb[1][c] + Ja[2][rr] * Jb[2][c])
              }
            }
          }
        }
      }
    })
    // damping: among fits that are as good, the smaller moves win, and a bone that holds little of the moving skin is
    // not swung round to nudge it (a turn of a radian or more is no longer the small move this fit assumes)
    let mean = 0
    for (let i = 0; i < N; i++) mean += A[i * N + i] / N
    for (let i = 0; i < N; i++) A[i * N + i] += (i % 6 < 3 ? 1e-4 : DAMP_TURN) * mean + 1e-9
    const x = solveCholesky(cholesky(A, N), N, rhs)
    const m = new Float32Array(B * 6)
    for (const [b, j] of active) {
      for (let c = 0; c < 3; c++) {
        m[b * 6 + c] = x[j * 6 + c] * U
        m[b * 6 + 3 + c] = x[j * 6 + 3 + c]
      }
    }
    out[name] = m
    if (quality) {
      // how much of the wanted movement the fit makes where the shape moves most (1 = all of it)
      let dot = 0
      let norm = 0
      J.forEach((byVertex, r) => {
        for (const [v, list] of byVertex) {
          const w3 = want(r, v)
          const wl = Math.hypot(...w3)
          if (wl < 0.5 * peak) continue
          const f3 = [0, 0, 0]
          for (const [b, w, qx, qy, qz] of list) {
            const Jb = blockOf(w, qx, qy, qz)
            for (let k = 0; k < 3; k++) for (let c = 0; c < 6; c++) f3[k] += (Jb[k][c] * m[b * 6 + c]) / (c < 3 ? U : 1)
          }
          dot += f3[0] * w3[0] + f3[1] * w3[1] + f3[2] * w3[2]
          norm += wl * wl
        }
      })
      quality[name] = { core: dot / Math.max(norm, 1e-12) }
    }
  }
  return out
}

// d(offset)/d(t, w) for one bone: [W I | -W [q]x]: w x q = -[q]x w.
function blockOf(w, qx, qy, qz) {
  return [
    [w, 0, 0, 0, w * qz, -w * qy],
    [0, w, 0, -w * qz, 0, w * qx],
    [0, 0, w, w * qy, -w * qx, 0],
  ]
}

function cholesky(A, n) {
  const L = new Float64Array(n * n)
  for (let i = 0; i < n; i++) {
    for (let j = 0; j <= i; j++) {
      let s = A[i * n + j]
      for (let k = 0; k < j; k++) s -= L[i * n + k] * L[j * n + k]
      if (i === j) L[i * n + i] = Math.sqrt(Math.max(s, 1e-12))
      else L[i * n + j] = s / L[j * n + j]
    }
  }
  return L
}

function solveCholesky(L, n, b) {
  const y = new Float64Array(n)
  for (let i = 0; i < n; i++) {
    let s = b[i]
    for (let k = 0; k < i; k++) s -= L[i * n + k] * y[k]
    y[i] = s / L[i * n + i]
  }
  const x = new Float64Array(n)
  for (let i = n - 1; i >= 0; i--) {
    let s = y[i]
    for (let k = i + 1; k < n; k++) s -= L[k * n + i] * x[k]
    x[i] = s / L[i * n + i]
  }
  return x
}

// Each vertex's weight on each face bone, counting the bones under it: [[vertex, faceBoneIndex, weight]].
// weightsOf(i): [[skeletonBone, weight]]; faceIndex: Map(bone → face bone index); parentOf(bone).
export function chainWeights(n, weightsOf, faceIndex, parentOf) {
  const out = []
  for (let i = 0; i < n; i++) {
    const acc = new Map()
    for (const [bone, w] of weightsOf(i)) {
      for (let o = bone; o; o = parentOf(o)) {
        const k = faceIndex.get(o)
        if (k !== undefined) acc.set(k, (acc.get(k) || 0) + w)
      }
    }
    for (const [k, w] of acc) out.push([i, k, w])
  }
  return out
}

// The shapes' values that best make the current motion (each 0…1): non-negative least squares by coordinate descent.
// motions: { name: Float32Array(B * 6) }; current: Float32Array(B * 6) (same units); U scales moves against turns.
export function readFaceBoneMotion(motions, current, U) {
  const names = Object.keys(motions)
  const scale = (m, k) => (k % 6 < 3 ? m[k] / U : m[k])
  const N = current.length
  const vec = names.map((n) => Float64Array.from({ length: N }, (_, k) => scale(motions[n], k)))
  const target = Float64Array.from({ length: N }, (_, k) => scale(current, k))
  const norms = vec.map((v) => v.reduce((s, x) => s + x * x, 0))
  const x = new Float64Array(names.length)
  const res = Float64Array.from(target)
  for (let sweep = 0; sweep < 60; sweep++) {
    let moved = 0
    for (let s = 0; s < names.length; s++) {
      if (norms[s] < 1e-12) continue
      const v = vec[s]
      let dot = 0
      for (let k = 0; k < N; k++) dot += v[k] * res[k]
      const next = Math.min(1, Math.max(0, x[s] + dot / norms[s]))
      const d = next - x[s]
      if (!d) continue
      for (let k = 0; k < N; k++) res[k] -= d * v[k]
      x[s] = next
      moved = Math.max(moved, Math.abs(d))
    }
    if (moved < 1e-4) break
  }
  const out = {}
  names.forEach((n, s) => {
    if (x[s] >= 0.02) out[n] = Math.round(x[s] * 1000) / 1000
  })
  return out
}
