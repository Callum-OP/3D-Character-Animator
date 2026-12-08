// ---------------------------------------------------------------------------
// Saved Face Rigger marker layouts, so a layout that works for a model (or a family of similar models) can be reused.
// Kept in localStorage (in memory when that is blocked). A layout is stored as placed; when it is loaded onto a
// DIFFERENT model it is moved and scaled to that face's eyes, so it fits a head of another size or position.
//   { id, name, modelName, facing, markers, savedAt }
// ---------------------------------------------------------------------------

const KEY = 'animare-face-marker-presets'
let memory = null

function read() {
  try {
    if (typeof localStorage !== 'undefined') {
      const raw = localStorage.getItem(KEY)
      const list = raw ? JSON.parse(raw) : []
      return Array.isArray(list) ? list.filter((p) => p && p.id && p.name && p.markers) : []
    }
  } catch {
    // unreadable or blocked: fall through to memory
  }
  return memory || []
}

function write(list) {
  memory = list
  try {
    if (typeof localStorage !== 'undefined') localStorage.setItem(KEY, JSON.stringify(list))
  } catch {
    // blocked: kept for this session
  }
}

export function listMarkerPresets() {
  return read().sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }))
}

// Save under `name`; a layout with the same name (any case) is replaced. Returns the stored layout.
export function saveMarkerPreset(name, { modelName = '', facing = '+z', markers }) {
  const clean = String(name || '').replace(/\s+/g, ' ').trim().slice(0, 40)
  if (!clean) throw new Error('Give the marker layout a name.')
  const list = read().filter((p) => p.name.toLowerCase() !== clean.toLowerCase())
  const preset = {
    id: `fm-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
    name: clean,
    modelName: String(modelName || ''),
    facing,
    markers: JSON.parse(JSON.stringify(markers)),
    savedAt: Date.now(),
  }
  write([...list, preset])
  return preset
}

export function deleteMarkerPreset(id) {
  write(read().filter((p) => p.id !== id))
}

const eyeFrame = (m) => ({
  mid: [0, 1, 2].map((k) => (m.eye_l[k] + m.eye_r[k]) / 2),
  span: Math.hypot(m.eye_l[0] - m.eye_r[0], m.eye_l[1] - m.eye_r[1], m.eye_l[2] - m.eye_r[2]) || 1,
})

// Move and scale `saved` markers so their eyes sit where `current`'s eyes are (uniform scale, no turning).
export function fitMarkersToFace(saved, current) {
  const a = eyeFrame(saved)
  const b = eyeFrame(current)
  const s = b.span / a.span
  const out = {}
  for (const [id, p] of Object.entries(saved)) out[id] = [0, 1, 2].map((k) => (p[k] - a.mid[k]) * s + b.mid[k])
  return out
}

// The markers to use when `preset` is loaded: exactly as saved for the same model, fitted to the face otherwise.
export function markersFromPreset(preset, { modelName, current }) {
  if (!current || (preset.modelName && preset.modelName === modelName)) return { markers: preset.markers, fitted: false }
  return { markers: fitMarkersToFace(preset.markers, current), fitted: true }
}
