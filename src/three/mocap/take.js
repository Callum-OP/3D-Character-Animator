import * as THREE from 'three'
import { essentialSamples } from '../lipSync.js'

// ---------------------------------------------------------------------------
// A recorded take → ordinary keyframes. The camera's frames come at uneven times, so the take is first read at the
// animation's own frames, then keys a straight line would give anyway are dropped, which keeps it editable. Pure.
//
// samples: [{ t, bones: { name: { q, p? } }, shapes: { shapeKeyName: value } }], t in seconds from the take's start.
// ---------------------------------------------------------------------------

const EPS = 1e-6
const lerp = (a, b, f) => a + (b - a) * f

export function takeToKeys(samples, { fps = 24, start = 0 } = {}) {
  const empty = { tracks: {}, morphs: {}, from: start, to: start, duration: 0 }
  if (!samples?.length) return empty
  const first = Math.round(start * fps)
  const count = Math.max(2, Math.round(samples[samples.length - 1].t * fps) + 1)
  const times = Array.from({ length: count }, (_, i) => (first + i) / fps)
  // For each name, the samples that have it (a part can come into view later on).
  const collect = (part) => {
    const byName = {}
    for (const s of samples) for (const [name, value] of Object.entries(s[part] || {})) (byName[name] = byName[name] || []).push({ t: s.t, value })
    return byName
  }
  const read = (list, mix) => {
    let i = 0
    return times.map((_, k) => {
      const t = k / fps
      while (i < list.length - 2 && list[i + 1].t < t) i++
      const a = list[i]
      const b = list[Math.min(i + 1, list.length - 1)]
      const f = b.t > a.t ? Math.min(1, Math.max(0, (t - a.t) / (b.t - a.t))) : 0
      return mix(a.value, b.value, f)
    })
  }

  const tracks = {}
  const qa = new THREE.Quaternion(), qb = new THREE.Quaternion()
  for (const [name, list] of Object.entries(collect('bones'))) {
    let last = null
    const quats = read(list, (a, b, f) => {
      const q = qa.fromArray(a.q).slerp(qb.fromArray(b.q), f).toArray()
      const same = !last || q.reduce((s, v, i) => s + v * last[i], 0) >= 0
      return (last = same ? q : q.map((v) => -v))
    })
    const slides = list.every((s) => s.value.p)
    const places = slides ? read(list, (a, b, f) => a.p.map((v, i) => lerp(v, b.p[i], f))) : null
    let scale = 0
    if (places) for (const p of places) for (let i = 0; i < 3; i++) scale = Math.max(scale, Math.abs(p[i] - places[0][i]))
    // Positions are put on the same footing as the turns, so one tolerance suits both.
    const rows = quats.map((q, i) => (scale > 1e-7 ? [...q, ...places[i].map((v) => (v / scale) * 0.2)] : q))
    tracks[name] = essentialSamples(times, rows, 0.002).map((i) => ({ time: times[i], quat: quats[i], ...(places ? { pos: places[i] } : {}) }))
  }
  const morphs = {}
  for (const [name, list] of Object.entries(collect('shapes'))) {
    const rows = read(list, (a, b, f) => [lerp(a, b, f)])
    morphs[name] = essentialSamples(times, rows, 0.01).map((i) => ({ time: times[i], value: rows[i][0] }))
  }
  return { tracks, morphs, from: times[0], to: times[count - 1], duration: times[count - 1] - times[0] }
}

// Shape-key tracks by name → by mesh number, as the editor holds them.
export function morphsByMesh(morphs, meshes) {
  const out = {}
  ;(meshes || []).forEach((mesh, index) => {
    for (const [name, keys] of Object.entries(morphs)) {
      if (mesh.morphTargetDictionary?.[name] == null) continue
      out[index] = out[index] || {}
      out[index][name] = keys.map((k) => ({ ...k }))
    }
  })
  return out
}

const mergeKeys = (existing, added, from, to) =>
  [...(existing || []).filter((k) => k.time < from - EPS || k.time > to + EPS), ...added].sort((a, b) => a.time - b.time)

// animData with the take put in: what was captured replaces those parts for as long as the take lasts; everything
// else, and everything before and after it, stays.
export function mergeTake(animData, { tracks, morphs, from, to }) {
  const nextTracks = { ...(animData.tracks || {}) }
  for (const [name, keys] of Object.entries(tracks)) nextTracks[name] = mergeKeys(nextTracks[name], keys, from, to)
  const nextMorphs = { ...(animData.morphs || {}) }
  for (const [mesh, byName] of Object.entries(morphs)) {
    nextMorphs[mesh] = { ...(nextMorphs[mesh] || {}) }
    for (const [name, keys] of Object.entries(byName)) nextMorphs[mesh][name] = mergeKeys(nextMorphs[mesh][name], keys, from, to)
  }
  return { ...animData, tracks: nextTracks, morphs: nextMorphs }
}
