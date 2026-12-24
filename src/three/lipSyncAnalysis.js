// ---------------------------------------------------------------------------
// Lip sync, part 1: from recorded speech to mouth shapes. Pure maths, no app state (see lipSync.js for the keys).
//
// Works on any language and needs no download, because it listens to the SOUND, not the words:
//  - how loud it is            -> how open the mouth is, and where the pauses are
//  - the two lowest resonances -> which vowel (they follow the tongue and lips), adjusted to the speaker's own voice
//  - hiss                      -> S / F like sounds (teeth nearly shut)
//  - a short dip in loudness   -> lips closing (M B P). T / K make the same dip, so consonants are a best guess.
// ---------------------------------------------------------------------------

export const VISEMES = ['a', 'e', 'i', 'o', 'u', 'mbp', 'fv']
const VOWELS = VISEMES.slice(0, 5)
export const ANALYSIS_HOP = 0.01 // seconds between analysed moments

const RATE = 16000 // loudness + hiss
const LPC_RATE = 8000 // resonances (all below 4 kHz)
const LPC_ORDER = 10
const SILENCE_DB = -60

// First two resonances (Hz) of each vowel for an average voice.
const VOWEL_FORMANTS = { a: [750, 1250], e: [530, 1850], i: [300, 2300], o: [500, 900], u: [320, 1050] }

const clamp01 = (v) => Math.max(0, Math.min(1, v))
const smoothstep = (lo, hi, v) => {
  const t = clamp01((v - lo) / (hi - lo))
  return t * t * (3 - 2 * t)
}
function percentile(sorted, p) {
  return sorted.length ? sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))] : 0
}

// Average the channels and resample (each output sample is the mean of the input it covers, which also keeps most
// of what is too high-pitched for the new rate from folding back in).
export function toMono(channels, fromRate, toRate) {
  const length = Math.floor((channels[0].length * toRate) / fromRate)
  const out = new Float32Array(length)
  const step = fromRate / toRate
  for (let i = 0; i < length; i++) {
    const from = Math.floor(i * step)
    const to = Math.max(from + 1, Math.min(channels[0].length, Math.floor((i + 1) * step)))
    let sum = 0
    for (const c of channels) for (let j = from; j < to; j++) sum += c[j]
    out[i] = sum / ((to - from) * channels.length)
  }
  return out
}

// Frequencies at which the LPC spectrum is looked at, with the sines worked out once.
const GRID = Array.from({ length: 84 }, (_, i) => 200 + i * 40)
const GRID_COS = GRID.map((f) => Float64Array.from({ length: LPC_ORDER + 1 }, (_, k) => Math.cos((2 * Math.PI * f * k) / LPC_RATE)))
const GRID_SIN = GRID.map((f) => Float64Array.from({ length: LPC_ORDER + 1 }, (_, k) => Math.sin((2 * Math.PI * f * k) / LPC_RATE)))

// The two lowest resonances of one windowed frame, or null when it has no clear ones.
export function formantsOf(frame) {
  const n = frame.length
  const r = new Float64Array(LPC_ORDER + 1)
  for (let k = 0; k <= LPC_ORDER; k++) {
    let sum = 0
    for (let i = k; i < n; i++) sum += frame[i] * frame[i - k]
    r[k] = sum
  }
  if (!(r[0] > 1e-9)) return null
  r[0] *= 1.0001
  // Levinson-Durbin
  const a = new Float64Array(LPC_ORDER + 1)
  const prev = new Float64Array(LPC_ORDER + 1)
  a[0] = 1
  let error = r[0]
  for (let i = 1; i <= LPC_ORDER; i++) {
    let acc = r[i]
    for (let j = 1; j < i; j++) acc += a[j] * r[i - j]
    const k = -acc / error
    prev.set(a)
    for (let j = 1; j < i; j++) a[j] = prev[j] + k * prev[i - j]
    a[i] = k
    error *= 1 - k * k
    if (!(error > 0)) return null
  }
  const mag = GRID.map((_, g) => {
    let re = 0
    let im = 0
    for (let k = 0; k <= LPC_ORDER; k++) {
      re += a[k] * GRID_COS[g][k]
      im += a[k] * GRID_SIN[g][k]
    }
    return 1 / (re * re + im * im)
  })
  const peaks = []
  for (let g = 0; g < GRID.length; g++) {
    if (mag[g] > (mag[g - 1] ?? 0) && mag[g] >= (mag[g + 1] ?? 0)) peaks.push(GRID[g])
  }
  const f1 = peaks.find((f) => f <= 1100)
  const f2 = peaks.find((f) => f > (f1 ?? Infinity) && f <= 3000)
  return f1 && f2 ? [f1, f2] : null
}

// Listen to the whole recording. Returns the raw reading per ANALYSIS_HOP, which mouthShapes() turns into weights
// (kept apart so changing the smoothness does not have to listen again).
export function analyseSpeech(channels, sampleRate) {
  const x = toMono(channels, sampleRate, RATE)
  const low = toMono([x], RATE, LPC_RATE)
  const hop = Math.round(RATE * ANALYSIS_HOP)
  const win = Math.round(RATE * 0.025)
  const count = Math.max(1, Math.ceil(x.length / hop))
  const db = new Float32Array(count)
  const tone = new Float32Array(count) // near 1 = deep / hummed, near or below 0 = hiss
  const formants = new Array(count).fill(null)

  for (let f = 0; f < count; f++) {
    const from = Math.max(0, f * hop - (win >> 1))
    const to = Math.min(x.length, from + win)
    let mean = 0
    for (let i = from; i < to; i++) mean += x[i]
    mean /= Math.max(1, to - from)
    let r0 = 0
    let r1 = 0
    let last = 0
    for (let i = from; i < to; i++) {
      const v = x[i] - mean
      r0 += v * v
      r1 += v * last
      last = v
    }
    db[f] = 10 * Math.log10(r0 / Math.max(1, to - from) + 1e-12)
    tone[f] = r0 > 1e-9 ? r1 / r0 : 1
  }

  const sorted = Float32Array.from(db).sort()
  const peak = percentile(sorted, 0.95)
  const floor = percentile(sorted, 0.1)
  const silent = peak < SILENCE_DB
  // Quietest level that still opens the mouth: well under the loud parts, but above the room's own noise.
  const quiet = Math.min(Math.max(peak - 32, floor + 4), peak - 15)

  if (!silent) {
    const lowWin = Math.round(LPC_RATE * 0.03)
    const hamming = Float64Array.from({ length: lowWin }, (_, i) => 0.54 - 0.46 * Math.cos((2 * Math.PI * i) / (lowWin - 1)))
    const frame = new Float64Array(lowWin)
    for (let f = 0; f < count; f++) {
      if (db[f] < quiet || tone[f] < 0.4) continue
      const from = Math.round(f * ANALYSIS_HOP * LPC_RATE) - (lowWin >> 1)
      for (let i = 0; i < lowWin; i++) {
        const v = low[from + i] ?? 0
        const before = low[from + i - 1] ?? 0
        frame[i] = (v - 0.95 * before) * hamming[i]
      }
      formants[f] = formantsOf(frame)
    }
  }
  return { count, db, tone, formants, peak, quiet, silent }
}

// How the speaker's resonances compare with the average voice (a child's or a small speaker's are higher).
function voiceScale(formants) {
  const ratios = formants
    .filter(Boolean)
    .map(([f1, f2]) => Math.sqrt((f1 / 480) * (f2 / 1470)))
    .sort((p, q) => p - q)
  return ratios.length < 20 ? 1 : Math.max(0.85, Math.min(1.25, percentile(ratios, 0.5)))
}

function vowelMix(f, scale) {
  const mix = VOWELS.map((v) => {
    const d1 = Math.log(f[0] / scale / VOWEL_FORMANTS[v][0]) / 0.25
    const d2 = Math.log(f[1] / scale / VOWEL_FORMANTS[v][1]) / 0.2
    return Math.exp(-(d1 * d1 + d2 * d2) / 2) + 1e-6
  })
  const total = mix.reduce((s, v) => s + v, 0)
  return mix.map((v) => v / total)
}

function blur(values, sigma) {
  const s = sigma / ANALYSIS_HOP
  const reach = Math.ceil(s * 2.5)
  if (reach < 1) return values
  const kernel = Array.from({ length: reach * 2 + 1 }, (_, i) => Math.exp(-((i - reach) ** 2) / (2 * s * s)))
  const total = kernel.reduce((p, q) => p + q, 0)
  const out = new Float32Array(values.length)
  for (let i = 0; i < values.length; i++) {
    let sum = 0
    for (let k = -reach; k <= reach; k++) sum += (values[i + k] ?? 0) * kernel[k + reach]
    out[i] = sum / total
  }
  return out
}

// How strongly each moment is a short closure: quieter than the speech on BOTH sides of it.
function closures({ count, db, tone, quiet }) {
  const out = new Float32Array(count)
  const reach = Math.round(0.11 / ANALYSIS_HOP)
  for (let f = 1; f < count - 1; f++) {
    let before = -Infinity
    let after = -Infinity
    let lowest = true
    for (let k = 1; k <= reach; k++) {
      before = Math.max(before, db[f - k] ?? -Infinity)
      after = Math.max(after, db[f + k] ?? -Infinity)
      if (k <= 4 && ((db[f - k] ?? Infinity) < db[f] || (db[f + k] ?? Infinity) < db[f])) lowest = false
    }
    const sides = Math.min(before, after)
    if (!lowest || sides < quiet + 4 || (tone[f] < 0.4 && db[f] > quiet)) continue
    // A hum (M, N) dips less than a full stop.
    out[f] = smoothstep(5, 13, sides - db[f] + (tone[f] > 0.97 ? 4 : 0))
  }
  // spread each one over about 70 ms
  const wide = new Float32Array(count)
  for (let f = 0; f < count; f++) {
    if (!out[f]) continue
    for (let k = -6; k <= 6; k++) {
      if (f + k >= 0 && f + k < count) wide[f + k] = Math.max(wide[f + k], out[f] * Math.exp(-(k * k) / 14))
    }
  }
  return wide
}

// Mouth shape weights (0..1) over time: { hop, count, a, e, i, o, u, mbp, fv }. smoothness 0 (snappy) .. 1 (soft).
export function mouthShapes(reading, { smoothness = 0.35 } = {}) {
  const { count, db, tone, formants, peak, quiet, silent } = reading
  const shapes = { hop: ANALYSIS_HOP, count }
  for (const v of VISEMES) shapes[v] = new Float32Array(count)
  if (silent) return shapes

  const scale = voiceScale(formants)
  const loudEnd = peak - 4
  let mix = [0.4, 0.3, 0.1, 0.1, 0.1] // a neutral vowel until one is heard
  for (let f = 0; f < count; f++) {
    const open = smoothstep(quiet, loudEnd, db[f])
    if (!open) continue
    if (formants[f]) {
      const next = vowelMix(formants[f], scale)
      mix = mix.map((v, i) => v + (next[i] - v) * 0.5)
    }
    const hiss = 1 - smoothstep(0.15, 0.6, tone[f])
    VOWELS.forEach((v, i) => { shapes[v][f] = open * (1 - hiss) * mix[i] })
    if (hiss > 0) {
      // Weak hiss is F-like (lip on teeth), strong hiss is S-like (teeth together, lips apart).
      const strong = smoothstep(peak - 24, peak - 14, db[f])
      const level = smoothstep(0, 0.25, open)
      shapes.fv[f] = hiss * level * (1 - strong)
      shapes.i[f] += hiss * level * strong * 0.5
    }
  }
  const sigma = 0.015 + clamp01(smoothness) * 0.065
  const closed = blur(closures(reading), 0.01)
  for (const v of VISEMES) {
    if (v === 'mbp') continue
    shapes[v] = blur(shapes[v], sigma)
    for (let f = 0; f < count; f++) shapes[v][f] *= 1 - closed[f]
  }
  shapes.mbp = closed
  return shapes
}

// The weights at `t` seconds into the recording (all 0 outside it).
export function shapesAt(shapes, t) {
  const at = t / shapes.hop
  const out = {}
  const i = Math.floor(at)
  const f = at - i
  for (const v of VISEMES) {
    const p = shapes[v][i] ?? 0
    const q = shapes[v][i + 1] ?? 0
    out[v] = p + (q - p) * f
  }
  return out
}
