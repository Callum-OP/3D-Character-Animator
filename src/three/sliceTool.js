import * as THREE from 'three'
import { LineSegments2 } from 'three/examples/jsm/lines/LineSegments2.js'
import { LineSegmentsGeometry } from 'three/examples/jsm/lines/LineSegmentsGeometry.js'
import { LineMaterial } from 'three/examples/jsm/lines/LineMaterial.js'
import { getObjectRootById } from './objects.js'
import { getSceneMoment, getViewport, setViewOverlay } from './scene.js'
import { pauseAll } from './globalTransport.js'
import { useStore } from '../store.js'
import { isBlastHidden } from './debris.js'
import { meshesOfItem } from './physicsTools.js'
import { collectSoup } from './fracture.js'
import { crossPlane, soupSize } from './slicing.js'

// ---------------------------------------------------------------------------
// Choosing where an item is sliced: drawing lines over it in the view, nudging them, and showing them.
//
// A slice is kept in the item's own space, so it travels with it:
//   { id, name, whole, corners: [4 points], step, shift, lo, hi }
// The corners are two on each of two edges: 0-1 where the stroke began and 2-3 where it ended (0 and 2 near the camera).
// `step` is one unit along the slice's normal, `shift` how far it was moved from where it was drawn, within lo..hi.
//
// The preview is drawn over the finished picture on screen, never into exports, shadows or clicks.
// ---------------------------------------------------------------------------

export const MAX_SLICES = 12
const NONE = []
const COLOR = '#ff5a36'

const byItem = new Map() // item id -> its slices
let drawing = null // the item being drawn on
let shown = null // the item whose slices are on show
let nextId = 1
const listeners = new Set()
let version = 0
function changed() {
  version++
  listeners.forEach((fn) => fn())
  refresh()
}
export const subscribeSlices = (fn) => { listeners.add(fn); return () => listeners.delete(fn) }
export const getSlices = (id) => byItem.get(id) || NONE
export const getDrawingOn = () => drawing

const itemOf = (id) => useStore.getState().sceneObjects.find((o) => o.id === id)

// The slices as sliceSoup() wants them, in world space.
export function worldSlices(id) {
  const root = getObjectRootById(id)
  if (!root) return []
  root.updateWorldMatrix(true, false)
  return getSlices(id).map((s) => planeFrom(worldCorners(s, root), s.whole))
}

function worldCorners(s, root) {
  return s.corners.map((c) => new THREE.Vector3().fromArray(c).addScaledVector(_step.fromArray(s.step), s.shift).applyMatrix4(root.matrixWorld))
}
const _step = new THREE.Vector3()

export function planeFrom([a, b, c, d], whole) {
  const first = b.clone().sub(a).normalize()
  const second = d.clone().sub(c).normalize()
  const n = first.clone().cross(d.clone().sub(b)).normalize()
  const side = (origin, along, other) => {
    const s = n.clone().cross(along).normalize()
    if (s.dot(other.clone().sub(origin)) < 0) s.negate()
    return { n: s.toArray(), at: s.dot(origin) }
  }
  return { n: n.toArray(), at: n.dot(a), sides: whole ? null : [side(a, first, d), side(c, second, b)] }
}

function boxOf(id) {
  const box = new THREE.Box3()
  const root = getObjectRootById(id)
  root?.updateWorldMatrix(true, true)
  for (const mesh of meshesOfItem(id)) box.union(new THREE.Box3().setFromObject(mesh, !!mesh.isSkinnedMesh))
  return box
}
const cornersOf = (box) => [0, 1, 2, 3, 4, 5, 6, 7].map((i) => new THREE.Vector3(i & 1 ? box.max.x : box.min.x, i & 2 ? box.max.y : box.min.y, i & 4 ? box.max.z : box.min.z))

function add(id, corners, { whole, name, box }) {
  const list = getSlices(id)
  const root = getObjectRootById(id)
  const { n, at } = planeFrom(corners, whole)
  const normal = new THREE.Vector3(...n)
  if (!(normal.lengthSq() > 0.5) || list.length >= MAX_SLICES) return false
  const inverse = root.matrixWorld.clone().invert()
  const reach = cornersOf(box).map((p) => p.dot(normal) - at)
  const origin = new THREE.Vector3().applyMatrix4(inverse)
  byItem.set(id, [...list, {
    id: nextId++, name, whole: !!whole, shift: 0, lo: Math.min(...reach, 0), hi: Math.max(...reach, 0),
    corners: corners.map((c) => c.clone().applyMatrix4(inverse).toArray()),
    step: normal.applyMatrix4(inverse).sub(origin).toArray(),
  }])
  changed()
  return true
}

// A stroke across the view, from and to in -1..1 across the picture (y up).
export function addStroke(id, from, to, camera = getViewport().camera) {
  const box = boxOf(id)
  if (box.isEmpty()) return false
  camera.updateMatrixWorld()
  const ray = new THREE.Raycaster()
  const edge = ([x, y]) => {
    ray.setFromCamera(new THREE.Vector2(x, y), camera)
    const { origin, direction } = ray.ray
    const far = cornersOf(box).map((p) => p.sub(origin).dot(direction))
    const start = Math.max(Math.min(...far), 1e-3)
    return [start, Math.max(...far, start * 1.01)].map((t) => origin.clone().addScaledVector(direction, t))
  }
  return add(id, [...edge(from), ...edge(to)], { whole: false, name: 'Drawn', box })
}

// Ready-made slices through the middle: 'level', or 'upright' (left from right, as seen in the view).
export function addReadySlice(id, kind) {
  const box = boxOf(id)
  if (box.isEmpty()) return false
  const c = box.getCenter(new THREE.Vector3())
  const r = box.getSize(new THREE.Vector3()).length() * 0.5
  const { camera } = getViewport()
  const away = camera ? camera.getWorldDirection(new THREE.Vector3()).setY(0) : new THREE.Vector3(0, 0, -1)
  if (away.lengthSq() < 1e-6) away.set(0, 0, -1)
  away.normalize()
  const across = kind === 'level' ? new THREE.Vector3(-away.z, 0, away.x) : new THREE.Vector3(0, 1, 0)
  const at = (x, z) => c.clone().addScaledVector(across, x * r).addScaledVector(away, z * r)
  return add(id, [at(-1, -1), at(-1, 1), at(1, -1), at(1, 1)], { whole: true, name: kind === 'level' ? 'Level' : 'Upright', box })
}

export function moveSlice(id, slice, share) {
  byItem.set(id, getSlices(id).map((s) => (s.id === slice ? { ...s, shift: s.lo + (s.hi - s.lo) * share } : s)))
  changed()
}
export const sliceShare = (s) => (s.hi > s.lo ? (s.shift - s.lo) / (s.hi - s.lo) : 0.5)
export function removeSlice(id, slice) {
  byItem.set(id, getSlices(id).filter((s) => s.id !== slice))
  changed()
}
export function clearSlices(id) {
  byItem.delete(id)
  changed()
}

// --- drawing on the view ---------------------------------------------------------------------------------------------

let pad = null // the see-through sheet over the view that takes the strokes

export function startDrawing(id) {
  stopDrawing()
  const { canvas } = getViewport()
  const host = canvas?.parentElement
  if (!host) return
  pauseAll()
  pad = document.createElement('div')
  pad.className = 'slice-pad'
  Object.assign(pad.style, { left: `${canvas.offsetLeft}px`, top: `${canvas.offsetTop}px`, width: `${canvas.clientWidth}px`, height: `${canvas.clientHeight}px` })
  pad.innerHTML = '<svg aria-hidden="true"><line visibility="hidden" /></svg><p role="status"></p>'
  pad.querySelector('p').textContent = `Drag a line across ${itemOf(id)?.name || 'it'} to slice it. Press Esc when you are done.`
  const line = pad.querySelector('line')
  let from = null
  const spot = (e) => { const r = pad.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top, r] }
  const draw = (a, b) => { for (const [k, v] of Object.entries({ x1: a[0], y1: a[1], x2: b[0], y2: b[1], visibility: 'visible' })) line.setAttribute(k, v) }
  const drop = () => { from = null; line.setAttribute('visibility', 'hidden') }
  pad.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return
    e.preventDefault()
    from = spot(e)
    pad.setPointerCapture?.(e.pointerId)
    draw(from, from)
  })
  pad.addEventListener('pointermove', (e) => { if (from) draw(from, spot(e)) })
  pad.addEventListener('pointercancel', drop)
  pad.addEventListener('pointerup', (e) => {
    if (!from) return
    const to = spot(e)
    const begin = from
    drop()
    if (Math.hypot(to[0] - begin[0], to[1] - begin[1]) < 8) return // a click, not a line
    const part = ([x, y, r]) => [(x / r.width) * 2 - 1, 1 - (y / r.height) * 2]
    addStroke(id, part(begin), part(to))
    if (getSlices(id).length >= MAX_SLICES) stopDrawing()
  })
  pad.addEventListener('contextmenu', (e) => e.preventDefault())
  // Zooming still works while drawing.
  pad.addEventListener('wheel', (e) => { e.preventDefault(); canvas.dispatchEvent(new WheelEvent('wheel', e)) }, { passive: false })
  window.addEventListener('keydown', onKey, true)
  host.append(pad)
  drawing = id
  changed()
}

function onKey(e) {
  if (e.key !== 'Escape') return
  e.preventDefault()
  e.stopPropagation()
  stopDrawing()
}

export function stopDrawing() {
  if (!pad) return
  pad.remove()
  pad = null
  window.removeEventListener('keydown', onKey, true)
  drawing = null
  changed()
}

// --- the preview -----------------------------------------------------------------------------------------------------

let gpu = null
let soup = null // { key, soup, size }: the shape the outlines were worked out on
let outlined = '' // what the outlines on show belong to
let waiting = 0

export function showSlices(id) {
  shown = id
  refresh()
}

const isBusy = () => { const s = useStore.getState(); return s.playback === 'playing' || !!s.objectAnimPlaying }

function refresh() {
  if (shown == null || !getSlices(shown).length) {
    setViewOverlay(null)
    soup = null
    outlined = ''
    return
  }
  setViewOverlay(drawOverlay)
}

const poseKey = (id, root) => `${id}|${getSceneMoment().toFixed(4)}|${root.matrixWorld.elements.map((v) => v.toFixed(4))}`

function drawOverlay(renderer, camera) {
  const root = getObjectRootById(shown)
  if (!root?.visible || isBlastHidden(root) || isBusy()) return
  if (!gpu) {
    const flat = (opts) => new THREE.MeshBasicMaterial({ color: COLOR, side: THREE.DoubleSide, transparent: true, depthTest: false, depthWrite: false, toneMapped: false, ...opts })
    gpu = {
      scene: new THREE.Scene(),
      sheet: new THREE.Mesh(new THREE.BufferGeometry(), flat({ opacity: 0.16 })),
      cuts: new LineSegments2(new LineSegmentsGeometry(), new LineMaterial({ color: COLOR, linewidth: 3, depthTest: false, transparent: true, toneMapped: false })),
    }
    for (const x of [gpu.sheet, gpu.cuts]) { x.frustumCulled = false; gpu.scene.add(x) }
  }
  const pose = poseKey(shown, root)
  const key = `${pose}#${version}`
  if (gpu.key !== key) {
    gpu.key = key
    const list = getSlices(shown).map((s) => worldCorners(s, root))
    gpu.sheet.geometry.dispose()
    gpu.sheet.geometry = new THREE.BufferGeometry().setFromPoints(list.flatMap(([a, b, c, d]) => [a, b, c, c, b, d]))
  }
  gpu.cuts.visible = outlined === key
  if (outlined !== key && !waiting) waiting = setTimeout(() => outline(), soup?.key === pose ? 0 : 120) // after a drag, not during
  const before = { clear: renderer.autoClear, reset: renderer.info.autoReset, shadows: renderer.shadowMap.autoUpdate }
  renderer.autoClear = false
  renderer.info.autoReset = false
  renderer.shadowMap.autoUpdate = false
  try {
    renderer.render(gpu.scene, camera)
  } finally {
    renderer.autoClear = before.clear
    renderer.info.autoReset = before.reset
    renderer.shadowMap.autoUpdate = before.shadows
  }
}

// Trace on the surface exactly where every slice will cut.
function outline() {
  waiting = 0
  const root = shown != null && getObjectRootById(shown)
  if (!root || !gpu || isBusy()) return
  const pose = poseKey(shown, root)
  if (soup?.key !== pose) {
    const made = collectSoup(meshesOfItem(shown))
    soup = { key: pose, soup: made, size: soupSize(made) }
  }
  const lines = worldSlices(shown).flatMap((s) => crossPlane(soup.soup, soup.soup.tris, s, soup.size).lines)
  gpu.cuts.geometry.dispose()
  gpu.cuts.geometry = new LineSegmentsGeometry()
  gpu.cuts.geometry.setPositions(lines.length ? lines : [0, 0, 0, 0, 0, 0])
  outlined = `${pose}#${version}`
  setViewOverlay(drawOverlay)
}
