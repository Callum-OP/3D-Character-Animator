// The brush-stroke picture behind the Hand-Painted style (see stylisedShading.js): a square tile covered in
// overlapping strokes, which repeats without a seam. Made once, in code, so there is no image to ship.
//
// Per pixel: R = how light this stroke is, G = how warm it is, B = its bristle marks, A unused.

export const STROKE_TILE_SIZE = 512
const STROKES = 900

// A small repeatable random generator: the same strokes every time the app runs.
function random(seed) {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

export function makeStrokeTile(size = STROKE_TILE_SIZE, strokes = STROKES) {
  const rnd = random(20261228)
  const px = new Float32Array(size * size * 3).fill(0.5)
  for (let n = 0; n < strokes; n++) {
    const cx = rnd() * size
    const cy = rnd() * size
    const angle = 0.9 + (rnd() - 0.5) * 1.5 // mostly one slant, like a painter's hand
    const half = size * (0.045 + rnd() * 0.05)
    const wide = half * (0.26 + rnd() * 0.16)
    const light = rnd()
    const warm = rnd()
    const bend = (rnd() - 0.5) * 0.5
    const bristles = Array.from({ length: 9 }, () => rnd())
    const cos = Math.cos(angle)
    const sin = Math.sin(angle)
    const reach = Math.ceil(half * 1.2)
    for (let y = -reach; y <= reach; y++) {
      for (let x = -reach; x <= reach; x++) {
        const along = (x * cos + y * sin) / half
        if (Math.abs(along) > 1) continue
        const across = (-x * sin + y * cos) / wide + bend * along * along
        if (Math.abs(across) > 1) continue
        const b = (across * 0.5 + 0.5) * (bristles.length - 1)
        const i = Math.min(bristles.length - 2, Math.floor(b))
        const bristle = bristles[i] + (bristles[i + 1] - bristles[i]) * (b - i)
        // solid in the middle; the sides are soft and the far end runs dry, bristle by bristle
        const side = Math.min(1, (1 - Math.abs(across)) * 5)
        const end = Math.min(1, (1 - Math.abs(along) - bristle * 0.35) * 6)
        const cover = side * end
        if (cover <= 0) continue
        const at = ((((Math.round(cy) + y) % size) + size) % size) * size + ((((Math.round(cx) + x) % size) + size) % size)
        px[at * 3] += (light - px[at * 3]) * cover
        px[at * 3 + 1] += (warm - px[at * 3 + 1]) * cover
        px[at * 3 + 2] += (bristle - px[at * 3 + 2]) * cover
      }
    }
  }
  const out = new Uint8Array(size * size * 4)
  for (let i = 0; i < size * size; i++) {
    for (let c = 0; c < 3; c++) out[i * 4 + c] = Math.round(px[i * 3 + c] * 255)
    out[i * 4 + 3] = 255
  }
  return out
}
