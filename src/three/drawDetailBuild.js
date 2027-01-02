// The work behind drawDetail.js, kept free of three.js so the worker that runs it stays small.

const STEPS = [0.5, 0.5, 0.5, 0.5] // each list keeps about half of the one before it
const WORTH_IT = 0.8 // a list that saves less than this is not kept

/**
 * part: { index: Uint32Array, count (vertices), groups: [{ start, count, materialIndex }], positions: Float32Array,
 *         attributes: Float32Array, weights: number[] }
 * Returns lists of { index, groups, error }, finest first. The first draws exactly the same triangles as `part.index`,
 * in an order the graphics card gets through faster; the error of the others is how far (in the part's own units)
 * their surface can be from the real one.
 */
export function buildTriangleLists(part, encoder, simplifier) {
  const { index, count, groups, positions, attributes, weights } = part
  const ranges = groups.length ? groups : [{ start: 0, count: index.length, materialIndex: 0 }]
  const Index = count > 65535 ? Uint32Array : Uint16Array
  const pack = (pieces, error) => {
    const out = new Index(pieces.reduce((n, p) => n + p.length, 0))
    let at = 0
    const packed = pieces.map((piece, i) => {
      const group = { start: at, count: piece.length, materialIndex: ranges[i].materialIndex }
      out.set(reorder(piece, count, encoder), at)
      at += piece.length
      return group
    })
    return { index: out, groups: groups.length ? packed : [], error }
  }
  let pieces = ranges.map((r) => index.slice(r.start, Math.min(index.length, r.start + r.count)))
  const lists = [pack(pieces, 0)]
  const scale = simplifier.getScale(positions, 3)
  const stride = weights.length
  let error = 0
  for (const step of STEPS) {
    let worst = 0
    const next = pieces.map((piece) => {
      const target = Math.max(3, Math.floor((piece.length * step) / 3) * 3)
      const [reduced, err] = simplifier.simplifyWithAttributes(piece, positions, 3, attributes, stride, weights, null, target, 1, ranges.length > 1 ? ['LockBorder'] : [])
      worst = Math.max(worst, err)
      return reduced
    })
    const before = pieces.reduce((n, p) => n + p.length, 0)
    if (next.reduce((n, p) => n + p.length, 0) > before * WORTH_IT) break
    pieces = next
    error += worst * scale
    lists.push(pack(pieces, error))
  }
  return lists
}

// The same triangles, ordered so that the ones sharing corners are drawn close together.
function reorder(piece, count, encoder) {
  const out = piece.slice()
  const [remap] = encoder.reorderMesh(out, true, false) // also renumbers the vertices: undone here, they stay put
  const original = new Uint32Array(remap.length)
  for (let v = 0; v < remap.length; v++) if (remap[v] !== 0xffffffff) original[remap[v]] = v
  for (let i = 0; i < out.length; i++) out[i] = original[out[i]]
  return out
}
