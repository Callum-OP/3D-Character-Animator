// ---------------------------------------------------------------------------
// Particle effects, the maths: smoke, sparks, rain and magic.
//
// Everything here is a PURE function of (settings, time): particle number 37 is always in the same place at 1.25 s.
// There is no simulation to step, so the timeline can be scrubbed backwards, a video or image sequence always shows the
// same thing, and nothing has to be baked or saved. particles.js draws the result.
// ---------------------------------------------------------------------------

export const MAX_PARTICLES = 3000

// `look` is fixed by the preset; everything else in a preset is a starting value the user can change.
//   shape     puff | streak | star
//   additive  adds light (sparks, magic) instead of covering what is behind it (smoke)
//   grow      size at the end of a particle's life, as a multiple of its size at birth
//   drag      how quickly the air slows it
//   stretch   seconds of its own movement a streak is long
//   ring      starts on the rim of the area instead of anywhere in it
//   swirl     turns per second around the effect's upright axis
//   box       fills the area as a box, not a flat disc
//   fire      starts as glowing flame (`color`) and cools into smoke (`colorEnd`)
export const PARTICLE_PRESETS = [
  {
    id: 'smoke', label: 'Smoke', icon: '💨', hint: 'Soft drifting smoke, for a chimney, a fire or a wreck',
    look: { shape: 'puff', additive: false, grow: 4, drag: 0.35, sway: 0.25 }, height: 0,
    count: 110, life: 4, size: 0.28, speed: 0.65, spread: 0.08, gravity: -0.08, area: 0.15, brightness: 1, opacity: 0.4,
    color: '#c4c4c4', colorEnd: '#7d7d7d',
  },
  {
    id: 'sparks', label: 'Sparks', icon: '🎇', hint: 'Hot sparks that fly out and fall, for grinding, welding or broken wires',
    look: { shape: 'streak', additive: true, grow: 0.4, drag: 0.9, stretch: 0.045 }, height: 1,
    count: 110, life: 0.9, size: 0.022, speed: 3.4, spread: 0.3, gravity: 7, area: 0.04, brightness: 3, opacity: 1,
    color: '#ffd27a', colorEnd: '#ff4a0c', floor: true,
  },
  {
    id: 'rain', label: 'Rain', icon: '🌧️', hint: 'Rain falling over an area. Tilt it for wind',
    look: { shape: 'streak', additive: false, grow: 1, drag: 0, stretch: 0.04, down: true, steady: true }, height: 6,
    count: 1200, life: 1, size: 0.012, speed: 9, spread: 0.004, gravity: 0, area: 9, brightness: 1, opacity: 0.4,
    color: '#cfdcea', colorEnd: '#cfdcea', floor: true,
  },
  {
    id: 'sparkle', label: 'Magic sparkles', icon: '✨', hint: 'Twinkling stars floating around something enchanted',
    look: { shape: 'star', additive: true, grow: 0.6, drag: 0.4, sway: 0.18, twinkle: true, box: true }, height: 1,
    count: 80, life: 2.2, size: 0.11, speed: 0.12, spread: 1, gravity: -0.12, area: 1.2, brightness: 2.2, opacity: 1,
    color: '#8fe3ff', colorEnd: '#b56bff',
  },
  {
    id: 'swirl', label: 'Magic swirl', icon: '🌀', hint: 'A rising spiral around a character or object',
    look: { shape: 'star', additive: true, grow: 0.3, drag: 0, swirl: 0.55, ring: true, twinkle: true, steady: true }, height: 0,
    count: 220, life: 2.6, size: 0.09, speed: 0.75, spread: 0, gravity: 0, area: 1.1, brightness: 2.4, opacity: 1,
    color: '#7dffcf', colorEnd: '#3f8cff',
  },
  {
    id: 'burst', label: 'Magic burst', icon: '💥', hint: 'One flash of stars thrown out in every direction, for casting a spell',
    look: { shape: 'star', additive: true, grow: 0.2, drag: 3, twinkle: true }, height: 1,
    count: 180, life: 1.2, size: 0.12, speed: 4.5, spread: 1, gravity: 0.6, area: 0.05, brightness: 3, opacity: 1,
    color: '#ffe08a', colorEnd: '#ff4fd8', burst: true,
  },
  {
    id: 'explosion', label: 'Fiery explosion', icon: '🔥', hint: 'A ball of fire that turns into a rising cloud of smoke',
    look: { shape: 'puff', additive: false, fire: true, grow: 2.8, drag: 5, sway: 0.25 }, height: 0.6,
    count: 170, life: 3, size: 0.3, speed: 6, spread: 1, gravity: -1.4, area: 0.3, brightness: 1.7, opacity: 0.5,
    color: '#ffb840', colorEnd: '#57514d', burst: true,
  },
]

export const particlePreset = (id) => PARTICLE_PRESETS.find((p) => p.id === id) || PARTICLE_PRESETS[0]

// Limits of every number the user can set.
export const PARTICLE_LIMITS = {
  count: [1, MAX_PARTICLES], life: [0.1, 10], size: [0.002, 3], speed: [0, 20], spread: [0, 1], gravity: [-10, 20],
  area: [0, 40], brightness: [0.1, 6], opacity: [0.02, 1], start: [0, 600], duration: [0, 600], every: [0, 60], seed: [0, 9999],
}

const isColor = (c) => typeof c === 'string' && /^#[0-9a-f]{6}$/i.test(c)

// Clean settings from anywhere (a preset, the panel, a saved project). Anything missing or broken takes the preset's value.
export function normalizeParticles(raw) {
  const preset = particlePreset(raw?.preset)
  const base = { start: 0, duration: 0, every: 0, seed: 1, ...preset }
  const out = { preset: preset.id }
  for (const [key, [lo, hi]] of Object.entries(PARTICLE_LIMITS)) {
    const given = raw?.[key]
    const v = given === null || given === undefined || given === '' || !Number.isFinite(Number(given)) ? base[key] : Number(given)
    out[key] = Math.min(hi, Math.max(lo, v))
  }
  out.count = Math.round(out.count)
  out.seed = Math.round(out.seed)
  out.color = isColor(raw?.color) ? raw.color : base.color
  out.colorEnd = isColor(raw?.colorEnd) ? raw.colorEnd : base.colorEnd
  out.burst = !!(raw?.burst ?? base.burst)
  out.floor = !!(raw?.floor ?? base.floor)
  out.follow = !!raw?.follow
  out.quiet = !!raw?.quiet // made by an explosion: does not show off while the timeline is at rest
  return out
}

// While nothing is playing the effect is shown running, so it can be tuned: timed effects ignore their start and end,
// and a single burst goes off again and again.
export function previewSettings(s) {
  return { ...s, start: 0, duration: 0, every: s.burst ? s.every || s.life + 0.7 : 0 }
}

// Runs on and on from before the first frame, so a looping playback need not restart it.
export const isEndless = (s) => !s.burst && !(s.start > 0) && !(s.duration > 0)

// Fixed random number in [0, 1) for particle i, in its k-th life; `c` picks which of its random numbers.
function rnd(i, k, c, seed) {
  let h = Math.imul(i + 1, 374761393) ^ Math.imul(k + 7, 668265263) ^ Math.imul(c + 3, 1274126177) ^ Math.imul(seed + 11, 1103515245)
  h = Math.imul(h ^ (h >>> 15), 2246822519)
  h = Math.imul(h ^ (h >>> 13), 3266489917)
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296
}

const smooth = (a, b, x) => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)))
  return t * t * (3 - 2 * t)
}

// Per particle: x y z, velocity x y z, size, rotation, shape seed, how far through its colours (0..1), opacity,
// heat (1 = burning and giving off light, 0 = not).
export const STRIDE = 12

// Work out every particle alive at `time`. Fills `out` (Float32Array, STRIDE numbers each, world space); returns how many.
//   matrixAt(bornAt)  the effect's world matrix (16 numbers) when that particle was born, so a moving effect leaves a trail
//   floorY            the ground, for effects that stop there
export function evaluateParticles(s, time, matrixAt, out, floorY = 0) {
  const look = particlePreset(s.preset).look
  const end = s.duration > 0 ? s.start + s.duration : Infinity
  const every = s.every > 0 ? Math.max(s.every, s.life) : 0
  const cosMax = Math.cos(s.spread * Math.PI)
  const drag = look.drag || 0
  const sway = look.sway || 0
  let n = 0

  for (let i = 0; i < s.count; i++) {
    let k = 0
    let born
    if (s.burst) {
      if (time < s.start) break
      if (every) k = Math.floor((time - s.start) / every)
      born = s.start + k * every
      if (born >= end) continue
      born += rnd(i, k, 0, s.seed) * 0.05
    } else {
      k = Math.floor((time - s.start) / s.life - i / s.count)
      born = s.start + (k + i / s.count) * s.life
      if (s.start > 0 && born < s.start) continue
      if (born >= end) continue
    }
    const age = time - born
    let life = look.steady ? s.life : s.life * (0.65 + 0.35 * rnd(i, k, 1, s.seed))
    const flash = look.fire && i % 3 === 0 // a third are flames only: gone before the smoke
    if (flash) life *= 0.2
    if (age < 0 || age >= life) continue
    const f = age / life

    // Where it starts, in the effect's own space.
    const r = (s.area / 2) * (look.ring ? 0.94 + 0.06 * rnd(i, k, 2, s.seed) : Math.sqrt(rnd(i, k, 2, s.seed)))
    const a0 = rnd(i, k, 3, s.seed) * Math.PI * 2
    const a = a0 + (look.swirl || 0) * Math.PI * 2 * age
    let px = Math.cos(a) * r
    let pz = Math.sin(a) * r
    let py = 0
    if (look.box) {
      px = (rnd(i, k, 2, s.seed) - 0.5) * s.area
      py = (rnd(i, k, 9, s.seed) - 0.5) * s.area
      pz = (rnd(i, k, 3, s.seed) - 0.5) * s.area
    }

    // Which way it goes: within `spread` of straight up (or down, for rain).
    const cos = 1 - rnd(i, k, 4, s.seed) * (1 - cosMax)
    const sin = Math.sqrt(Math.max(0, 1 - cos * cos))
    const az = rnd(i, k, 5, s.seed) * Math.PI * 2
    const speed = s.speed * (look.steady ? 0.94 + 0.12 * rnd(i, k, 6, s.seed) : 0.5 + 0.7 * rnd(i, k, 6, s.seed))
    const lx = Math.cos(az) * sin * speed
    const ly = (look.down ? -cos : cos) * speed
    const lz = Math.sin(az) * sin * speed

    const m = matrixAt(born)
    const scale = Math.cbrt(Math.abs(
      m[0] * (m[5] * m[10] - m[6] * m[9]) - m[4] * (m[1] * m[10] - m[2] * m[9]) + m[8] * (m[1] * m[6] - m[2] * m[5]),
    )) || 1

    // Slowed by the air, pulled straight down by gravity (which stays "down" however the effect is turned).
    const slow = drag > 0 ? Math.exp(-drag * age) : 1
    const travel = drag > 0 ? (1 - slow) / drag : age
    const g = -s.gravity * scale
    const fall = drag > 0 ? (g / drag) * (age - travel) : 0.5 * g * age * age
    const vx = m[0] * lx + m[4] * ly + m[8] * lz
    const vy = m[1] * lx + m[5] * ly + m[9] * lz
    const vz = m[2] * lx + m[6] * ly + m[10] * lz
    let x = m[0] * px + m[4] * py + m[8] * pz + m[12] + vx * travel
    let y = m[1] * px + m[5] * py + m[9] * pz + m[13] + vy * travel + fall
    let z = m[2] * px + m[6] * py + m[10] * pz + m[14] + vz * travel
    if (sway) {
      const w = sway * scale * Math.min(1.6, age)
      const p1 = rnd(i, k, 7, s.seed) * 6.283
      const p2 = rnd(i, k, 8, s.seed) * 6.283
      x += w * (Math.sin(age * 1.7 + p1) - Math.sin(p1)) * 0.5
      y += w * (Math.sin(age * 1.3 + p2 + 2) - Math.sin(p2 + 2)) * 0.25
      z += w * (Math.sin(age * 1.5 + p2) - Math.sin(p2)) * 0.5
    }
    if (s.floor && y < floorY) continue

    let alpha = s.opacity
    if (look.shape === 'puff') alpha *= smooth(0, 0.12, f) * (1 - smooth(0.35, 1, f))
    else if (!look.down) alpha *= smooth(0, 0.06, f) * (1 - smooth(0.55, 1, f))
    if (look.twinkle) alpha *= 0.55 + 0.45 * Math.sin(age * (9 + 8 * rnd(i, k, 7, s.seed)) + a0 * 3)
    if (alpha <= 0.002) continue

    const o = n * STRIDE
    out[o] = x
    out[o + 1] = y
    out[o + 2] = z
    out[o + 3] = vx * slow
    out[o + 4] = vy * slow + (drag > 0 ? g * travel : g * age)
    out[o + 5] = vz * slow
    out[o + 6] = s.size * scale * (0.7 + 0.6 * rnd(i, k, 10, s.seed)) * (1 + (look.grow - 1) * f)
    out[o + 7] = look.shape === 'puff' ? a0 + (rnd(i, k, 11, s.seed) - 0.5) * age * 0.8 : 0
    out[o + 8] = rnd(i, k, 12, s.seed)
    out[o + 9] = f
    out[o + 10] = alpha
    out[o + 11] = 0
    if (look.fire) {
      const burning = s.life * (0.06 + 0.13 * rnd(i, k, 13, s.seed))
      out[o + 11] = flash ? 1 : 1 - smooth(burning * 0.5, burning * 1.6, age)
      if (flash) out[o + 6] *= 0.8
    }
    n++
  }
  return n
}

// ---------------------------------------------------------------------------
// Where the effect was, moment by moment, so smoke from a moving torch hangs in the air behind it. Filled in as frames
// are drawn. A particle born at a moment that was never drawn uses the nearest one known, or where the effect is now.
// ---------------------------------------------------------------------------
const PER_SECOND = 30
const REACH = 15 // how many slots away a neighbour may be

export class TransformHistory {
  constructor(limit = 20000) {
    this.limit = limit
    this.slots = new Map() // slot number -> { t, m }
    this.scratch = new Float64Array(16)
  }

  clear() {
    this.slots.clear()
  }

  record(t, elements) {
    const key = Math.floor(t * PER_SECOND + 1e-6)
    this.slots.set(key, { t, m: Float64Array.from(elements) })
    if (this.slots.size > this.limit) this.slots.delete(this.slots.keys().next().value)
  }

  // The matrix at time t, or null when nothing near it was drawn.
  at(t) {
    const key = Math.floor(t * PER_SECOND + 1e-6)
    let before = null
    let after = null
    for (let i = 0; i <= REACH && !before; i++) {
      const e = this.slots.get(key - i)
      if (e && e.t <= t) before = e
    }
    for (let i = 0; i <= REACH && !after; i++) {
      const e = this.slots.get(key + i)
      if (e && e.t > t) after = e
    }
    if (!before || !after) return (before || after)?.m || null
    const f = (t - before.t) / (after.t - before.t)
    for (let i = 0; i < 16; i++) this.scratch[i] = before.m[i] + (after.m[i] - before.m[i]) * f
    return this.scratch
  }

  earliest() {
    return this.slots.values().next().value?.m || null
  }
}
