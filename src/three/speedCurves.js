import * as THREE from 'three'

// ---------------------------------------------------------------------------
// Speed curves: how a movement speeds up and slows down between two moments
//
// An `ease` describes one section (from a key to the next one):
//   undefined        steady speed
//   [x1, y1, x2, y2] a curve with two handles, as in CSS cubic-bezier (x = time, y = how far along, all 0..1)
//   'hold'           stay put, then jump at the end
//   'bounce'         arrive, then bounce to a rest
//   { shape, strength }  a curve or 'bounce' made gentler (below 1) or stronger (above 1)
//
// Keys made by hand carry it as `key.ease`, for the section that starts at that key. A clip with a key on nearly every
// frame has no sections to ease, so it is re-timed as a whole instead (see retimeTracks and animation.js setClipSpeed).
// ---------------------------------------------------------------------------

export const SPEED_PRESETS = [
  { id: 'steady', label: 'Steady', hint: 'The same speed all the way', ease: null },
  { id: 'in', label: 'Ease in', hint: 'Starts slowly, then speeds up', ease: [0.6, 0, 0.9, 0.6] },
  { id: 'out', label: 'Ease out', hint: 'Starts fast, then slows to a stop', ease: [0.1, 0.4, 0.4, 1] },
  { id: 'inout', label: 'Ease in & out', hint: 'Starts slowly and stops slowly. The most natural for body movement', ease: [0.5, 0, 0.5, 1] },
  { id: 'hold', label: 'Hold', hint: 'Stays still, then jumps to the next pose', ease: 'hold' },
  { id: 'bounce', label: 'Bounce', hint: 'Lands, then bounces to a rest, like a dropped ball', ease: 'bounce' },
]

export const isCurve = (ease) => Array.isArray(ease) && ease.length === 4

// --- Strength: 1 is the shape as it is, towards 0 it gets closer to steady (a bounce gets lower) ---

export const shapeOf = (ease) => ease?.shape ?? ease ?? null
export const strengthOf = (ease) => ease?.strength ?? 1
export const canChangeStrength = (ease) => isCurve(shapeOf(ease)) || shapeOf(ease) === 'bounce'

export function withStrength(ease, strength) {
  const shape = shapeOf(ease)
  return strength === 1 || !canChangeStrength(ease) ? shape : { shape, strength }
}

// The four curve numbers with the strength worked in, or null for anything that is not a curve.
const STEADY_CURVE = [1 / 3, 1 / 3, 2 / 3, 2 / 3]
export function curveOf(ease) {
  const shape = shapeOf(ease)
  if (!isCurve(shape)) return null
  const strength = strengthOf(ease)
  if (strength === 1) return shape
  return shape.map((v, i) => Math.min(1, Math.max(0, STEADY_CURVE[i] + (v - STEADY_CURVE[i]) * strength)))
}

function sameEase(a, b) {
  if (isCurve(a) && isCurve(b)) return a.every((v, i) => Math.abs(v - b[i]) < 1e-3)
  return (a || null) === (b || null)
}

export function presetIdFor(ease) {
  return SPEED_PRESETS.find((p) => sameEase(p.ease, shapeOf(ease)))?.id || 'custom'
}

function bounceAt(f) {
  const n = 7.5625
  const d = 2.75
  if (f < 1 / d) return n * f * f
  if (f < 2 / d) return n * (f - 1.5 / d) ** 2 + 0.75
  if (f < 2.5 / d) return n * (f - 2.25 / d) ** 2 + 0.9375
  return n * (f - 2.625 / d) ** 2 + 0.984375
}

const bezier = (p1, p2, u) => 3 * (1 - u) * (1 - u) * u * p1 + 3 * (1 - u) * u * u * p2 + u * u * u

// How far along (0..1) the movement is when `f` (0..1) of the section's time has passed.
export function easeAt(ease, f) {
  if (!ease || f <= 0 || f >= 1) return f
  if (ease === 'hold') return 0
  if (shapeOf(ease) === 'bounce') {
    // The fall stays the same; the strength is how high it comes back up.
    return f < 1 / 2.75 ? bounceAt(f) : 1 - (1 - bounceAt(f)) * strengthOf(ease)
  }
  const curve = curveOf(ease)
  if (!curve) return f
  let lo = 0
  let hi = 1
  for (let i = 0; i < 24; i++) {
    const mid = (lo + hi) / 2
    if (bezier(curve[0], curve[2], mid) < f) lo = mid
    else hi = mid
  }
  return bezier(curve[1], curve[3], (lo + hi) / 2)
}

// The moments a section needs so that straight lines between them look like its curve (both ends left out).
const STEP = 1 / 60
const JUMP = 1e-3
function innerTimes(start, end, ease) {
  const span = end - start
  if (!ease || !(span > 0)) return []
  if (ease === 'hold') return [end - Math.min(JUMP, span / 2)]
  const steps = Math.min(600, Math.max(12, Math.ceil(span / STEP)))
  return Array.from({ length: steps - 1 }, (_, i) => start + (span * (i + 1)) / steps)
}

// --- Keys made by hand ---------------------------------------------------------

const TIME_EPS = 1e-6
const near = (a, b) => Math.abs(a - b) <= TIME_EPS

function mix(name, a, b, f) {
  if (typeof a === 'number') return a + (b - a) * f
  if (name === 'quat' || name === 'quaternion') {
    return new THREE.Quaternion().fromArray(a).slerp(new THREE.Quaternion().fromArray(b), f).toArray()
  }
  return a.map((v, i) => v + (b[i] - v) * f)
}

// The key a sorted key list (bones, placement, parts, shape keys or objects) gives at `time`, easing included.
export function sampleKey(keys, time) {
  let i = 0
  while (i < keys.length - 1 && keys[i + 1].time <= time) i++
  const k0 = keys[i]
  const k1 = keys[i + 1]
  const out = { ...k0, time }
  delete out.ease
  if (!k1 || time <= k0.time) return out
  const f = easeAt(k0.ease, (time - k0.time) / (k1.time - k0.time))
  for (const [name, value] of Object.entries(k0)) {
    if (name !== 'time' && name !== 'ease' && value != null && k1[name] != null) out[name] = mix(name, value, k1[name], f)
  }
  return out
}

// The same movement as plain keys: eased sections become enough steady ones to follow the curve.
export function expandEasedKeys(sorted) {
  if (!sorted.some((k) => k.ease)) return sorted
  const out = []
  sorted.forEach((key, i) => {
    out.push(key)
    const next = sorted[i + 1]
    if (next) for (const t of innerTimes(key.time, next.time, key.ease)) out.push(sampleKey([key, next], t))
  })
  return out
}

// Keying a moment again keeps the speed that was chosen there.
export function keepEase(key, existing) {
  const ease = (existing || []).find((k) => near(k.time, key.time))?.ease
  return ease ? { ...key, ease } : key
}

// Set the ease of the section start → end in one key list. A list that moves through the section without a key at its
// ends gets one there first (changing nothing by itself), so the whole body follows the same curve.
export function easeSection(keys, start, end, ease) {
  const sorted = [...(keys || [])].sort((a, b) => a.time - b.time)
  if (sorted.length < 2 || end <= sorted[0].time + TIME_EPS || start >= sorted[sorted.length - 1].time - TIME_EPS) return keys
  const at = sorted.find((k) => near(k.time, start))
  const covering = at || [...sorted].reverse().find((k) => k.time < start)
  if (!ease && !covering?.ease) return keys
  const add = [start, end].filter((t) => t > sorted[0].time && t < sorted[sorted.length - 1].time && !sorted.some((k) => near(k.time, t)))
  const from = Math.max(start, sorted[0].time)
  return [...sorted, ...add.map((t) => sampleKey(sorted, t))]
    .sort((a, b) => a.time - b.time)
    .map((key) => {
      if (!near(key.time, from)) return key
      const next = { ...key }
      if (ease) next.ease = ease
      else delete next.ease
      return next
    })
}

const mapValues = (object, fn) => Object.fromEntries(Object.entries(object || {}).map(([k, v]) => [k, fn(v)]))

// The character's own movement: joints, placement, parts and shape keys. Cameras, lights and cuts keep their timing.
function characterLists(animData) {
  return [
    ...Object.values(animData?.tracks || {}),
    animData?.root || [],
    ...Object.values(animData?.meshes || {}),
    ...Object.values(animData?.morphs || {}).flatMap((byName) => Object.values(byName || {})),
  ].filter((keys) => keys?.length)
}

export function easeCharacterSections(animData, sections, ease) {
  const apply = (keys) => sections.reduce((list, s) => easeSection(list, s.start, s.end, ease), keys)
  return {
    ...animData,
    tracks: mapValues(animData.tracks, apply),
    root: apply(animData.root || []),
    meshes: mapValues(animData.meshes, apply),
    morphs: mapValues(animData.morphs, (byName) => mapValues(byName, apply)),
  }
}

// [{ start, end, ease }] between neighbouring key times.
export function sectionsFromLists(lists) {
  const times = []
  const eases = new Map()
  for (const keys of lists) {
    const lastTime = Math.max(...keys.map((k) => k.time))
    for (const key of keys) {
      const known = times.find((t) => near(t, key.time))
      const time = known ?? key.time
      if (known === undefined) times.push(time)
      if (key.ease && key.time < lastTime && !eases.has(time)) eases.set(time, key.ease)
    }
  }
  times.sort((a, b) => a - b)
  return times.slice(1).map((end, i) => ({ start: times[i], end, ease: eases.get(times[i]) || null }))
}

export const characterSections = (animData) => sectionsFromLists(characterLists(animData))

// Keys on nearly every frame (a clip turned into keys): nothing between them to ease.
export function isDense(sections, fps) {
  if (sections.length < 12) return false
  const spans = sections.map((s) => s.end - s.start).sort((a, b) => a - b)
  return spans[spans.length >> 1] * fps < 2.5
}

// --- Whole clips -----------------------------------------------------------------

// `sections` here is [{ time, ease }], the first at 0, each running to the next one or the end of the clip.
export function clipSectionRanges(sections, duration) {
  return sections.map((s, i) => ({ start: s.time, end: sections[i + 1]?.time ?? duration, ease: s.ease || null }))
}

// Which moment of the original shows at `time`.
function originalTime(ranges, time) {
  const s = ranges.find((r) => time < r.end) || ranges[ranges.length - 1]
  const span = s.end - s.start
  return span > 0 ? s.start + span * easeAt(s.ease, Math.min(1, (time - s.start) / span)) : time
}

function retimedMoments(ranges, times) {
  const out = times.filter((t) => !ranges.some((r) => r.ease && t > r.start && t < r.end))
  for (const r of ranges) if (r.ease) out.push(r.start, ...innerTimes(r.start, r.end, r.ease), r.end)
  return [...new Set(out)].sort((a, b) => a - b).filter((t, i, all) => !i || t - all[i - 1] > 1e-5)
}

export function retimeTracks(tracks, ranges) {
  if (!ranges.some((r) => r.ease)) return tracks.map((track) => track.clone())
  return tracks.map((track) => {
    const times = retimedMoments(ranges, Array.from(track.times))
    const sample = track.createInterpolant()
    const values = []
    for (const t of times) values.push(...sample.evaluate(originalTime(ranges, t)))
    const discrete = track.getInterpolation() === THREE.InterpolateDiscrete
    return new track.constructor(track.name, times, values, discrete ? THREE.InterpolateDiscrete : undefined)
  })
}

export function retimeKeys(keys, ranges) {
  if (!keys?.length || !ranges.some((r) => r.ease)) return keys
  const sorted = expandEasedKeys([...keys].sort((a, b) => a.time - b.time))
  return retimedMoments(ranges, sorted.map((k) => k.time)).map((t) => ({ ...sampleKey(sorted, originalTime(ranges, t)), time: t }))
}
