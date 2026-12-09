import { useEffect, useMemo, useRef, useState } from 'react'
import * as THREE from 'three'
import { useStore } from '../store.js'
import { getCurrentModel, requestRender } from '../three/scene.js'
import {
  FACE_MARKERS, FACE_SHAPES, validateFaceMarkers, moveFaceMarker, enforceFaceMirror, computeFaceShapes, faceMeasures, shapeNamesForSet, faceEyePivots, resolvePartRole,
  completeFaceMarkers, FACE_BONE_NAMES,
} from '../three/faceRigMath.js'
import {
  FACINGS, FACE_RIG_MODES, faceRigMode, DEFAULT_FACE_STRENGTH, faceMeshCandidates, autoFindFace, samplePreview, getFaceRigSpec, buildFaceRigUndoable, removeFaceRigUndoable, faceRigShapeNames,
} from '../three/faceRig.js'
import { FACE_PRESETS, resolveExpression } from '../three/faceExpressions.js'
import { createHistory } from '../three/autoRigMath.js'
import { listMarkerPresets, saveMarkerPreset, deleteMarkerPreset, markersFromPreset } from '../three/faceMarkerPresets.js'
import { confirmDialog } from '../dialogs.js'
import { useFloatingPanel } from './useFloatingPanel.js'
import { FloatingFrame, PanelLayoutTools } from './PanelLayout.jsx'
import CloseIcon from './CloseIcon.jsx'

// Lines drawn between markers so the face's layout is easy to read.
const LINKS = [
  ['eye_l', 'lid_l'], ['eye_r', 'lid_r'], ['eye_l', 'lidlow_l'], ['eye_r', 'lidlow_r'], ['eye_l', 'corner_l'], ['eye_r', 'corner_r'],
  ['mouth_l', 'lip_top'], ['lip_top', 'mouth_r'], ['mouth_r', 'lip_bottom'], ['lip_bottom', 'mouth_l'],
  ['lip_bottom', 'chin'], ['jaw', 'chin'],
]
const COLORS = { Centre: 0xffd24a, 'Left (+X)': 0x4aa8ff, 'Right (−X)': 0xff6a5a }
const MIN_ZOOM = 0.3
const MAX_ZOOM = 10

export default function FaceRiggerDialog() {
  const open = useStore((s) => s.faceRiggerOpen)
  const setOpen = useStore((s) => s.setFaceRiggerOpen)
  const characterId = useStore((s) => s.activeCharacterId)
  if (!open) return null
  return <Dialog key={characterId || 'none'} onClose={() => setOpen(false)} />
}

function Dialog({ onClose }) {
  const model = getCurrentModel()
  const layout = useFloatingPanel('faceRigger', { minWidth: 480, minHeight: 360 })
  const canvasRef = useRef(null)
  const three = useRef(null) // { renderer, scene, camera, group, previews, markers, lines, rings }
  const drag = useRef(null)
  const dragStart = useRef(null)
  const mkRef = useRef(null)
  const history = useRef(createHistory())
  const viewState = useRef({ zoom: 1, pan: new THREE.Vector3() })
  const shapeCache = useRef(new Map()) // `${key}|${mesh}|${shape}` → Float32Array
  const [, bump] = useState(0)

  const rows = useMemo(() => (model ? faceMeshCandidates(model) : []), [model])
  const existing = useMemo(() => (model ? getFaceRigSpec(model) : null), [model])
  const [meshIndices, setMeshIndices] = useState(() => existing?.meshIndices || rows.filter((r) => r.likely).map((r) => r.index))
  const [facing, setFacing] = useState(existing?.facing || '+z')
  const [markers, setMarkers] = useState(null)
  const [axisX, setAxisX] = useState(0)
  const [mirror, setMirror] = useState(true)
  const [selected, setSelected] = useState('eye_l')
  const [view, setView] = useState('front')
  const [shapeSet, setShapeSet] = useState(existing?.shapeSet || 'full')
  const [mode, setMode] = useState(existing?.mode || 'shapes') // shape keys are the standard, so the default
  const [rigMode, setRigMode] = useState(() => (model ? faceRigMode(model) : null))
  const [expressions, setExpressions] = useState(existing ? existing.expressions !== false : true)
  const [strength, setStrength] = useState(existing?.strength || DEFAULT_FACE_STRENGTH)
  const [test, setTest] = useState('')
  const [testValue, setTestValue] = useState(1)
  const [notes, setNotes] = useState([])
  const [error, setError] = useState(null)
  const [done, setDone] = useState(null)
  const [rigged, setRigged] = useState(() => !!existing)
  const [previewVersion, setPreviewVersion] = useState(0)
  const [dragging, setDragging] = useState(false)
  const detectedRef = useRef(null)
  // The mesh list shows the head's meshes (and anything ticked); the body, clothes and shoes only on request.
  const [allMeshes, setAllMeshes] = useState(false)
  const shownRows = allMeshes ? rows : rows.filter((r) => r.headVerts > 0 || meshIndices.includes(r.index))
  const otherRows = rows.length - rows.filter((r) => r.headVerts > 0 || meshIndices.includes(r.index)).length
  const [presets, setPresets] = useState(() => listMarkerPresets())
  const [presetId, setPresetId] = useState('')
  const [naming, setNaming] = useState(null) // the name being typed while saving a layout

  const problems = useMemo(() => (markers ? validateFaceMarkers(markers) : []), [markers])
  const totalVerts = meshIndices.reduce((s, i) => s + (rows[i]?.verts || 0), 0)
  const expressionCount = expressions ? FACE_PRESETS.filter((p) => Object.keys(p.values).length).length : 0
  const shapeCount = shapeNamesForSet(shapeSet).length + expressionCount
  const memoryMB = (totalVerts * shapeCount * 12) / (1024 * 1024)

  function commit(next) {
    mkRef.current = next
    setMarkers(next)
  }

  // ---- initial markers: the saved rig, or found on the face ----
  useEffect(() => {
    if (!model) return
    if (existing?.markers && Object.keys(existing.markers).length) {
      const saved = completeFaceMarkers(existing.markers) // rigs from before the lower-lid / corner markers
      const ax = (saved.eye_l[0] + saved.eye_r[0]) / 2
      setAxisX(ax)
      detectedRef.current = saved
      commit(saved)
      return
    }
    runAutoFind(meshIndices.length ? meshIndices : null, facing)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  function runAutoFind(indices, face, keepMeshes = true) {
    setError(null)
    try {
      const found = autoFindFace(model, face, indices)
      if (!keepMeshes || !indices) setMeshIndices(found.meshIndices)
      setAxisX(found.axisX)
      const start = mirror ? enforceFaceMirror(found.markers, found.axisX) : found.markers
      detectedRef.current = start
      if (mkRef.current) history.current.push(mkRef.current)
      commit(start)
      setNotes(found.notes)
      viewState.current.zoom = 1
      viewState.current.pan.set(0, 0, 0)
      bump((n) => n + 1)
    } catch (err) {
      setError(err?.message || String(err))
    }
  }

  // ---- preview renderer ----
  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas) return undefined
    let renderer
    try {
      renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true })
    } catch {
      setError('The 3D preview could not start (WebGL is unavailable).')
      return undefined
    }
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2))
    const scene = new THREE.Scene()
    scene.add(new THREE.HemisphereLight(0xffffff, 0x555566, 1.5))
    const key = new THREE.DirectionalLight(0xffffff, 1.6)
    key.position.set(1, 2, 3)
    scene.add(key)
    const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, -100, 100)
    const group = new THREE.Group()
    scene.add(group)
    three.current = { renderer, scene, camera, group, previews: [], markers: new Map(), lines: null, rings: null }
    return () => {
      const t = three.current
      t?.scene.traverse((o) => {
        o.geometry?.dispose?.()
        o.material?.dispose?.()
      })
      renderer.dispose()
      renderer.forceContextLoss()
      three.current = null
    }
  }, [])

  // ---- (re)build the preview meshes when the chosen meshes or facing change ----
  useEffect(() => {
    const t = three.current
    if (!t || !model) return
    for (const p of t.previews) {
      t.group.remove(p.mesh)
      p.mesh.geometry.dispose()
      p.mesh.material.dispose()
    }
    t.previews = []
    shapeCache.current.clear()
    try {
      for (const s of samplePreview(model, meshIndices, facing)) {
        const g = new THREE.BufferGeometry()
        g.setAttribute('position', new THREE.Float32BufferAttribute(s.points.slice(), 3))
        if (s.geometryIndex) g.setIndex(new THREE.BufferAttribute(s.geometryIndex.slice(), 1))
        g.computeVertexNormals()
        const mesh = new THREE.Mesh(g, new THREE.MeshStandardMaterial({ color: 0xc9c4c0, roughness: 0.8, side: THREE.DoubleSide }))
        t.group.add(mesh)
        t.previews.push({ index: s.index, base: s.points, mesh, role: s.role, kind: s.kind })
      }
    } catch (err) {
      setError(err?.message || String(err))
    }
    setPreviewVersion((v) => v + 1)
  }, [model, meshIndices, facing])

  // ---- test deformation on the preview (not while dragging: it is recomputed when the drag ends) ----
  const testNames = useMemo(() => {
    if (!test) return null
    if (test.startsWith('shape:')) return { [test.slice(6)]: 1 }
    const preset = FACE_PRESETS.find((p) => `preset:${p.id}` === test)
    if (!preset) return null
    const available = shapeNamesForSet(shapeSet)
    const { values } = resolveExpression(preset.values, available)
    return Object.fromEntries(values)
  }, [test, shapeSet])

  useEffect(() => {
    const t = three.current
    if (!t || !markers) return
    const markerKey = JSON.stringify(markers) + '|' + strength
    const roleOf = (p) => resolvePartRole(p.role, p.kind, p.base, markers)
    // every eye part turns about the same point (see faceEyePivots); worked out once per marker layout
    const pivotKey = `pivots|${JSON.stringify(markers)}|${t.previews.map((p) => p.index).join(',')}`
    let eyePivots = shapeCache.current.get(pivotKey)
    if (testNames && !dragging && !problems.length && !eyePivots) {
      eyePivots = faceEyePivots(t.previews.map((p) => ({ points: p.base, index: p.mesh.geometry.index?.array || null, role: roleOf(p) })), markers)
      shapeCache.current.set(pivotKey, eyePivots)
    }
    for (const p of t.previews) {
      const pos = p.mesh.geometry.attributes.position
      const arr = pos.array
      arr.set(p.base)
      if (testNames && !dragging && !problems.length) {
        for (const [name, weight] of Object.entries(testNames)) {
          const ck = `${markerKey}|${p.index}|${name}`
          let d = shapeCache.current.get(ck)
          if (!d) {
            if (shapeCache.current.size > 80) shapeCache.current.clear()
            d = computeFaceShapes(p.base, markers, { shapes: [name], strength, index: p.mesh.geometry.index?.array || null, role: roleOf(p), eyePivots })[name] || new Float32Array(0)
            shapeCache.current.set(ck, d)
          }
          const w = weight * testValue
          for (let i = 0; i < d.length; i++) arr[i] += d[i] * w
        }
      }
      pos.needsUpdate = true
      p.mesh.geometry.computeVertexNormals()
    }
    draw()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [testNames, testValue, markers, strength, dragging, previewVersion, problems.length])

  function viewBox() {
    const m = mkRef.current
    if (!m) return null
    const pts = Object.values(m)
    const min = [0, 1, 2].map((k) => Math.min(...pts.map((p) => p[k])))
    const max = [0, 1, 2].map((k) => Math.max(...pts.map((p) => p[k])))
    return { min, max }
  }

  function frame() {
    const t = three.current
    const box = viewBox()
    if (!t || !box) return
    const canvas = canvasRef.current
    const w = canvas.clientWidth || 600
    const h = canvas.clientHeight || 600
    t.renderer.setSize(w, h, false)
    const H = Math.max(box.max[1] - box.min[1], (box.max[0] - box.min[0]) * 0.9, 1e-4)
    const { zoom, pan } = viewState.current
    const c = new THREE.Vector3((box.min[0] + box.max[0]) / 2, (box.min[1] + box.max[1]) / 2, (box.min[2] + box.max[2]) / 2).add(pan)
    const half = (H * 0.85) / zoom
    const aspect = w / h
    const cam = t.camera
    cam.left = -half * aspect
    cam.right = half * aspect
    cam.top = half
    cam.bottom = -half
    cam.near = -200 * H
    cam.far = 200 * H
    if (view === 'front') cam.position.set(c.x, c.y, c.z + 20 * H)
    else cam.position.set(c.x + 20 * H, c.y, c.z)
    cam.up.set(0, 1, 0)
    cam.lookAt(c)
    cam.updateProjectionMatrix()
    cam.updateMatrixWorld(true)
  }

  function draw() {
    const t = three.current
    const m = mkRef.current
    if (!t) return
    frame()
    if (m) {
      const U = Math.abs(m.eye_l[0] - m.eye_r[0]) || 1
      for (const l of FACE_MARKERS) {
        let s = t.markers.get(l.id)
        if (!s) {
          s = new THREE.Mesh(new THREE.SphereGeometry(1, 12, 8), new THREE.MeshBasicMaterial({ color: COLORS[l.group], depthTest: false, transparent: true }))
          s.renderOrder = 10
          t.scene.add(s)
          t.markers.set(l.id, s)
        }
        s.position.fromArray(m[l.id])
        s.scale.setScalar((U * (l.id === selected ? 0.06 : 0.04)) / Math.sqrt(viewState.current.zoom))
        s.material.opacity = l.id === selected ? 1 : 0.8
      }
      const pts = []
      for (const [a, b] of LINKS) pts.push(...m[a], ...m[b])
      if (!t.lines) {
        t.lines = new THREE.LineSegments(new THREE.BufferGeometry(), new THREE.LineBasicMaterial({ color: 0xffffff, depthTest: false, transparent: true, opacity: 0.6 }))
        t.lines.renderOrder = 9
        t.lines.frustumCulled = false
        t.scene.add(t.lines)
      }
      t.lines.geometry.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3))
      // the eye openings the eyelid shapes will close: should match the eyes in the front view
      if (!problems.length) {
        const meas = faceMeasures(m)
        const ring = []
        for (const s of ['l', 'r']) {
          const e = meas.eyes[s]
          // the same almond the eyelid shapes use (faceRigMath: edgeHeight)
          const at = (t, upper) => {
            const x = t * 1.08 * e.rx
            const h = (upper ? e.ry : -e.ryLow) * Math.sqrt(Math.max(0, 1 - Math.abs(t) ** 3))
            return [e.centre[0] + x, e.centre[1] + h, e.centre[2]]
          }
          for (const upper of [true, false]) {
            for (let k = 0; k < 24; k++) ring.push(...at(-1 + (2 * k) / 24, upper), ...at(-1 + (2 * (k + 1)) / 24, upper))
          }
        }
        if (!t.rings) {
          t.rings = new THREE.LineSegments(new THREE.BufferGeometry(), new THREE.LineBasicMaterial({ color: 0x4aa8ff, depthTest: false, transparent: true, opacity: 0.5 }))
          t.rings.renderOrder = 8
          t.rings.frustumCulled = false
          t.scene.add(t.rings)
        }
        t.rings.geometry.setAttribute('position', new THREE.Float32BufferAttribute(ring, 3))
        t.rings.visible = view === 'front'
      } else if (t.rings) t.rings.visible = false
    }
    t.renderer.render(t.scene, t.camera)
  }
  useEffect(draw)
  useEffect(() => {
    const onResize = () => draw()
    window.addEventListener('resize', onResize)
    const ro = typeof ResizeObserver !== 'undefined' && canvasRef.current ? new ResizeObserver(onResize) : null
    if (ro) ro.observe(canvasRef.current)
    return () => {
      window.removeEventListener('resize', onResize)
      ro?.disconnect()
    }
  })

  // ---- zoom / pan ----
  function toWorld(ev) {
    const t = three.current
    const r = canvasRef.current.getBoundingClientRect()
    const ndc = new THREE.Vector3(((ev.clientX - r.left) / r.width) * 2 - 1, -(((ev.clientY - r.top) / r.height) * 2 - 1), 0)
    return { world: ndc.clone().unproject(t.camera), r }
  }
  function zoomBy(factor, ev) {
    if (!mkRef.current) return
    const vs = viewState.current
    const before = ev ? toWorld(ev).world : null
    vs.zoom = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, vs.zoom * factor))
    frame()
    if (before) vs.pan.add(before.sub(toWorld(ev).world))
    draw()
    bump((n) => n + 1)
  }
  function fitView() {
    viewState.current.zoom = 1
    viewState.current.pan.set(0, 0, 0)
    draw()
    bump((n) => n + 1)
  }
  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas) return undefined
    const onWheel = (ev) => {
      if (!mkRef.current) return
      ev.preventDefault()
      zoomBy(Math.exp(-ev.deltaY * 0.0015), ev)
    }
    canvas.addEventListener('wheel', onWheel, { passive: false })
    return () => canvas.removeEventListener('wheel', onWheel)
  })

  // ---- marker undo / redo (the dialog's own, so the app's history behind it is untouched) ----
  function undo() {
    if (!mkRef.current) return
    const prev = history.current.undo(mkRef.current)
    if (prev) commit(prev)
    bump((n) => n + 1)
  }
  function redo() {
    if (!mkRef.current) return
    const next = history.current.redo(mkRef.current)
    if (next) commit(next)
    bump((n) => n + 1)
  }
  useEffect(() => {
    const onKey = (e) => {
      const tag = e.target?.tagName
      // typing in a field (e.g. naming a marker layout): leave its keys alone, Escape included
      if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA') return
      const mod = e.ctrlKey || e.metaKey
      const k = e.key.toLowerCase()
      let handled = true
      if (mod && k === 'z' && !e.shiftKey) undo()
      else if (mod && (k === 'y' || (k === 'z' && e.shiftKey))) redo()
      else if (!mod && (k === '+' || k === '=')) zoomBy(1.25)
      else if (!mod && (k === '-' || k === '_')) zoomBy(0.8)
      else if (!mod && k === '0') fitView()
      else if (k === 'escape') onClose()
      else handled = false
      if (handled) {
        e.preventDefault()
        e.stopImmediatePropagation()
      }
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  })

  // ---- dragging markers (front view sets X,Y — side view sets Z,Y) ----
  function applyPoint(id, world) {
    const to = view === 'front' ? { x: world.x, y: world.y } : { z: world.z, y: world.y }
    commit(moveFaceMarker(mkRef.current, id, to, { mirror, axisX }))
  }
  function onPointerDown(ev) {
    if (!mkRef.current) return
    if (ev.button === 1 || ev.button === 2) {
      drag.current = { pan: true, x: ev.clientX, y: ev.clientY }
      canvasRef.current.setPointerCapture(ev.pointerId)
      return
    }
    if (ev.button !== 0) return
    const { world, r } = toWorld(ev)
    const t = three.current
    let best = null
    let bestD = 14
    for (const l of FACE_MARKERS) {
      const p = new THREE.Vector3(...mkRef.current[l.id]).project(t.camera)
      const d = Math.hypot(((p.x + 1) / 2) * r.width - (ev.clientX - r.left), ((1 - p.y) / 2) * r.height - (ev.clientY - r.top))
      if (d < bestD) {
        bestD = d
        best = l.id
      }
    }
    const id = best || selected
    setSelected(id)
    drag.current = { id }
    dragStart.current = mkRef.current
    setDragging(true)
    canvasRef.current.setPointerCapture(ev.pointerId)
    applyPoint(id, world)
  }
  function onPointerMove(ev) {
    const d = drag.current
    if (!d) return
    if (d.pan) {
      const before = toWorld({ clientX: d.x, clientY: d.y }).world
      const after = toWorld(ev).world
      viewState.current.pan.add(before.sub(after))
      d.x = ev.clientX
      d.y = ev.clientY
      draw()
      return
    }
    applyPoint(d.id, toWorld(ev).world)
  }
  function onPointerUp(ev) {
    const d = drag.current
    drag.current = null
    try {
      canvasRef.current.releasePointerCapture(ev.pointerId)
    } catch {
      /* not captured */
    }
    if (d && !d.pan && dragStart.current && dragStart.current !== mkRef.current) {
      history.current.push(dragStart.current)
    }
    dragStart.current = null
    setDragging(false)
    bump((n) => n + 1)
  }

  function onToggleMirror(on) {
    setMirror(on)
    if (on && mkRef.current) {
      history.current.push(mkRef.current)
      commit(enforceFaceMirror(mkRef.current, axisX))
    }
  }
  function onReset() {
    if (!detectedRef.current) return
    history.current.push(mkRef.current)
    commit(mirror ? enforceFaceMirror(detectedRef.current, axisX) : detectedRef.current)
  }
  // ---- saved marker layouts ----
  const modelName = model?.info?.name || ''
  function onLoadPreset(id) {
    setPresetId(id)
    const preset = presets.find((p) => p.id === id)
    if (!preset || !mkRef.current) return
    const fromPreset = markersFromPreset({ ...preset, markers: completeFaceMarkers(preset.markers) }, { modelName, current: mkRef.current })
    const { fitted } = fromPreset
    const next = fromPreset.markers
    history.current.push(mkRef.current)
    if (preset.facing && preset.facing !== facing && !fitted) setFacing(preset.facing)
    commit(mirror ? enforceFaceMirror(next, axisX) : next)
    setNotes(fitted ? [`“${preset.name}” was made on another model, so it was fitted to this face's eyes: check the eyes first`] : [])
  }
  function onSavePreset() {
    try {
      const saved = saveMarkerPreset(naming, { modelName, facing, markers: mkRef.current })
      setPresets(listMarkerPresets())
      setPresetId(saved.id)
      setNaming(null)
    } catch (err) {
      setError(err?.message || String(err))
    }
  }
  function onDeletePreset() {
    const preset = presets.find((p) => p.id === presetId)
    if (!preset || !confirmDialog(`Delete the saved marker layout “${preset.name}”?`)) return
    deleteMarkerPreset(preset.id)
    setPresets(listMarkerPresets())
    setPresetId('')
  }

  function toggleMesh(index, on) {
    setMeshIndices((list) => (on ? [...new Set([...list, index])].sort((a, b) => a - b) : list.filter((i) => i !== index)))
  }
  function onFacing(next) {
    setFacing(next)
    runAutoFind(meshIndices.length ? meshIndices : null, next)
  }

  // ---- build / remove ----
  const afterChange = () => {
    setRigged(!!getFaceRigSpec(model))
    setRigMode(faceRigMode(model))
    useStore.getState().bumpMeshVersion?.()
    requestRender()
  }
  function onBuild() {
    setError(null)
    setDone(null)
    if (problems.length) {
      setError(problems.join('\n'))
      return
    }
    try {
      const res = buildFaceRigUndoable(model, { facing, markers, meshIndices, shapeSet, strength, expressions, mode }, afterChange)
      const eyes = res.eyeParts ? '\nEyes were found: they turn to look (eyeLook… shapes).' : ''
      if (res.mode === 'bones') {
        const notSkinned = res.skippedMeshes?.length ? `\n${res.skippedMeshes.join(', ')} ${res.skippedMeshes.length === 1 ? 'is' : 'are'} not skinned, so face bones cannot move ${res.skippedMeshes.length === 1 ? 'it' : 'them'}.` : ''
        setDone(
          `Added ${res.bones} face bones (Face_Jaw, Face_Eye_L, Face_LidUpper_L …) under the head, skinned to ${res.meshes.join(', ')}.${eyes}${notSkinned}\n` +
            'Pose them like any bone, or use Pose Library → Face: the expressions turn these bones. Key position keys them, and they export with the skeleton (BVH too). Ctrl+Z (in the app) undoes this.',
        )
        return
      }
      const skipped = res.skipped.length ? `\nAlready on the model, so left as they were: ${res.skipped.join(', ')}.` : ''
      const sealed = res.sealedMouth?.length
        ? `\nThe lips of ${res.sealedMouth.join(', ')} are one joined surface (the mouth has no cut), so the jaw can only stretch them, not open a gap. A model with a mouth opening will open properly.`
        : ''
      const exprs = res.expressions ? ` ${res.expressions} of them are whole expressions (“Expr Smile”, “Expr Sad” …).` : ''
      const inner = (res.innerParts ? '\nTeeth / tongue pieces inside the mouth were found: the lower ones follow the jaw as one piece.' : '') + eyes
      const teethUnticked = rows.filter((r) => /teeth|tooth|tongue/i.test(r.name) && !meshIndices.includes(r.index))
      const untickedNote = teethUnticked.length
        ? `\n${teethUnticked.map((r) => r.name).join(', ')} ${teethUnticked.length === 1 ? 'is' : 'are'} not ticked, so ${teethUnticked.length === 1 ? 'it stays' : 'they stay'} still when the jaw opens.`
        : ''
      setDone(
        `Added ${res.added} face shape key${res.added === 1 ? '' : 's'} to ${res.meshes.join(', ') || 'the face'}.${exprs}${skipped}${sealed}${inner}${untickedNote}\n` +
          'Try them in Pose Library → Face, or one by one with the shape-key sliders in Mesh. Key position in Animate keys the face. Ctrl+Z (in the app) undoes this.',
      )
    } catch (err) {
      setError(err?.message || String(err))
    }
  }
  function onRemove() {
    setError(null)
    const names = faceRigShapeNames(model)
    const was = faceRigMode(model)
    if (removeFaceRigUndoable(model, afterChange)) {
      setDone(was === 'bones' ? 'Removed the face bones. Ctrl+Z (in the app) brings them back.' : `Removed ${names.length} face shape keys. Ctrl+Z (in the app) brings them back.`)
    }
  }

  const groups = useMemo(() => {
    const g = {}
    for (const l of FACE_MARKERS) (g[l.group] ||= []).push(l)
    return g
  }, [])
  const h = history.current

  return (
    <div className="autorig-backdrop" onClick={onClose}>
      <FloatingFrame layout={layout} maxWidth={1180}>
        <div className="autorig-dialog face-rigger" role="dialog" aria-modal="true" aria-label="Face Rigger">
          <div className="autorig-head drag-handle" onPointerDown={layout.onDragStart}>
            <div>
              <span className="autorig-eyebrow">Rigging</span>
              <h2>Face Rigger</h2>
              <p className="autorig-intro">
                Gives the character’s face expressions: jaw, smile, frown, brows, blinks, squints, eyes looking and more, as shape keys (named like Apple
                ARKit’s, so face presets and other tools understand them) or as face bones. Check the markers in the front and side views, then build.
                Runs in the app: nothing is uploaded.
              </p>
            </div>
            <div className="panel-layout-tools">
              <PanelLayoutTools layout={layout} name="window" />
              <button className="icon-btn danger" title="Close" aria-label="Close Face Rigger" onClick={onClose}><CloseIcon /></button>
            </div>
          </div>

          {!model ? (
            <div className="autorig-card"><p className="autorig-note">Load a character first, then open the Face Rigger again.</p></div>
          ) : (
            <>
              <section className="autorig-card">
                <h3><span className="autorig-step">1</span>Find the face</h3>
                <div className="face-mesh-list" role="group" aria-label="Face meshes">
                  {shownRows.map((r) => (
                    <label key={r.index} className="autorig-check" title={`${r.verts.toLocaleString()} vertices${r.headVerts ? ` · ${r.headVerts.toLocaleString()} on the head` : ''}`}>
                      <input type="checkbox" checked={meshIndices.includes(r.index)} onChange={(e) => toggleMesh(r.index, e.target.checked)} />
                      {r.name}{r.material && r.material !== r.name ? <span className="face-mesh-material"> · {r.material}</span> : null}{r.likely ? ' ★' : ''}
                    </label>
                  ))}
                </div>
                {otherRows > 0 && (
                  <button className="face-link" onClick={() => setAllMeshes((v) => !v)}>
                    {allMeshes ? 'Show only the head’s meshes' : `Show the other ${otherRows} mesh${otherRows === 1 ? '' : 'es'} (body, clothes…)`}
                  </button>
                )}
                <div className="autorig-source">
                  <button className="btn secondary" onClick={() => runAutoFind(null, facing, false)} title="Pick the face mesh and place the markers again">Auto-find face</button>
                  <button className="btn secondary" onClick={() => runAutoFind(meshIndices, facing)} disabled={!meshIndices.length} title="Place the markers again on the ticked meshes">Re-place markers</button>
                  <label className="autorig-check face-facing">
                    Facing
                    <select value={facing} onChange={(e) => onFacing(e.target.value)}>
                      {FACINGS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
                    </select>
                  </label>
                </div>
                <p className="autorig-note">★ = found automatically. Tick the face, and any separate eyebrows, eyelashes, teeth and eyes (eyes turn to look; a flat eye’s white stays put). Leave hair unticked.</p>
              </section>

              <section className="autorig-card">
                <h3><span className="autorig-step">2</span>Place the face markers</h3>
                <div className="autorig-grid">
                  <div className="autorig-stage">
                    <div className="autorig-viewbar">
                      <div className="autorig-seg">
                        <button className={'btn secondary' + (view === 'front' ? ' active' : '')} onClick={() => setView('front')}>Front (X, Y)</button>
                        <button className={'btn secondary' + (view === 'side' ? ' active' : '')} onClick={() => setView('side')}>Side (Z, Y)</button>
                      </div>
                      <div className="autorig-seg">
                        <button className="btn secondary" title="Zoom out (−)" onClick={() => zoomBy(0.8)}>−</button>
                        <button className="btn secondary" title="Zoom in (+)" onClick={() => zoomBy(1.25)}>+</button>
                        <button className="btn secondary" title="Fit to window (0)" onClick={fitView}>Fit</button>
                      </div>
                      <div className="autorig-seg">
                        <button className="btn secondary" title="Undo (Ctrl+Z)" onClick={undo} disabled={!h.canUndo()}>Undo</button>
                        <button className="btn secondary" title="Redo (Ctrl+Shift+Z)" onClick={redo} disabled={!h.canRedo()}>Redo</button>
                      </div>
                      <label className="autorig-check"><input type="checkbox" checked={mirror} onChange={(e) => onToggleMirror(e.target.checked)} /> Mirror left ↔ right</label>
                    </div>
                    <canvas
                      ref={canvasRef}
                      className="autorig-canvas"
                      onPointerDown={onPointerDown}
                      onPointerMove={onPointerMove}
                      onPointerUp={onPointerUp}
                      onContextMenu={(e) => e.preventDefault()}
                    />
                    {!meshIndices.length && <div className="autorig-empty">Tick the face mesh above</div>}
                    <div className="autorig-hint">
                      Wheel: zoom · right/middle-drag: pan · Ctrl+Z: undo · blue rings: the eye openings the blink closes{view === 'side' ? ' · set the jaw hinge just in front of the ear' : ''}
                    </div>
                  </div>
                  <div className="autorig-side">
                    {markers && (
                      <>
                        <div className="autorig-list">
                          {Object.entries(groups).map(([g, items]) => (
                            <div key={g}>
                              <div className="autorig-group">{g}</div>
                              {items.map((l) => (
                                <button key={l.id} className={'autorig-item' + (selected === l.id ? ' active' : '')} onClick={() => setSelected(l.id)}>
                                  <span className="autorig-dot" style={{ background: '#' + COLORS[l.group].toString(16).padStart(6, '0') }} />
                                  {l.label}
                                </button>
                              ))}
                            </div>
                          ))}
                        </div>
                        <button className="btn secondary" onClick={onReset} disabled={!detectedRef.current}>Reset markers</button>
                        <div className="face-presets">
                          {naming === null ? (
                            <>
                              <select
                                value={presetId}
                                onChange={(e) => onLoadPreset(e.target.value)}
                                aria-label="Saved marker layouts"
                                title="Load a marker layout you saved. On another model it is fitted to that face's eyes."
                              >
                                <option value="">{presets.length ? `Saved markers (${presets.length})…` : 'No saved markers yet'}</option>
                                {presets.map((p) => <option key={p.id} value={p.id}>{p.name}{p.modelName === modelName ? ' (this model)' : ''}</option>)}
                              </select>
                              <div className="face-presets-row">
                                <button className="btn secondary" title="Save these markers to reuse later" onClick={() => setNaming(presets.find((p) => p.id === presetId)?.name || modelName.replace(/\.[^.]+$/, ''))}>Save markers…</button>
                                {presetId && <button className="btn secondary danger" title="Delete the chosen saved layout" onClick={onDeletePreset}>Delete</button>}
                              </div>
                            </>
                          ) : (
                            <>
                              <input
                                type="text"
                                autoFocus
                                value={naming}
                                maxLength={40}
                                placeholder="Name for these markers"
                                aria-label="Name for these markers"
                                onChange={(e) => setNaming(e.target.value)}
                                onKeyDown={(e) => {
                                  e.stopPropagation()
                                  if (e.key === 'Enter' && naming.trim()) onSavePreset()
                                  if (e.key === 'Escape') setNaming(null)
                                }}
                              />
                              <div className="face-presets-row">
                                <button className="btn" onClick={onSavePreset} disabled={!naming.trim()}>Save</button>
                                <button className="btn secondary" onClick={() => setNaming(null)}>Cancel</button>
                              </div>
                            </>
                          )}
                        </div>
                      </>
                    )}
                  </div>
                </div>
                {markers && (
                  <p className="autorig-note">
                    {notes.length ? `Markers placed automatically: ${notes.join('; ')}. ` : 'Markers placed automatically from the shape of the face. '}
                    Check the eyes, eyelids and mouth corners in the front view, and the jaw hinge in the side view.
                  </p>
                )}
              </section>

              <section className="autorig-card">
                <h3><span className="autorig-step">3</span>Try it and build</h3>
                <div className="face-build-grid">
                  <label className="face-field" title="Shape keys are the usual way (ARKit blendshapes). Face bones pose, key and export like body bones, BVH included.">
                    <span className="face-field-label">Make</span>
                    <select value={mode} onChange={(e) => setMode(e.target.value)} aria-label="Rig type">
                      {FACE_RIG_MODES.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
                    </select>
                  </label>
                  <label className="face-field" title="How far every shape moves. Raise it for cartoon faces, lower it for subtle ones.">
                    <span className="face-field-label">Strength <b>{Math.round(strength * 100)}%</b></span>
                    <input type="range" min="0.2" max="1.5" step="0.05" value={strength} aria-label="Strength" onChange={(e) => setStrength(Number(e.target.value))} />
                  </label>
                  <label className="face-field">
                    <span className="face-field-label">Preview</span>
                    <select value={test} onChange={(e) => setTest(e.target.value)} aria-label="Preview a shape or expression">
                      <option value="">Nothing (neutral)</option>
                      <optgroup label="Expressions">
                        {FACE_PRESETS.filter((p) => Object.keys(p.values).length).map((p) => <option key={p.id} value={`preset:${p.id}`}>{p.name}</option>)}
                      </optgroup>
                      <optgroup label="Single shapes">
                        {FACE_SHAPES.filter((s) => mode === 'bones' || shapeSet === 'full' || s.essential).map((s) => <option key={s.name} value={`shape:${s.name}`}>{s.label} ({s.name})</option>)}
                      </optgroup>
                    </select>
                  </label>
                  <label className={'face-field' + (test ? '' : ' is-disabled')}>
                    <span className="face-field-label">Preview amount <b>{Math.round(testValue * 100)}%</b></span>
                    <input type="range" min="0" max="1" step="0.01" value={testValue} aria-label="Preview amount" onChange={(e) => setTestValue(Number(e.target.value))} disabled={!test} />
                  </label>
                  {mode === 'shapes' && (
                    <>
                      <label className="face-field" title="The essential set skips jaw sideways, lip raises, stretch, cheek puff and nose sneer, and uses less memory.">
                        <span className="face-field-label">Shapes</span>
                        <select value={shapeSet} onChange={(e) => setShapeSet(e.target.value)} aria-label="Which shapes">
                          <option value="full">All {FACE_SHAPES.length}</option>
                          <option value="essential">Essential {shapeNamesForSet('essential').length}</option>
                        </select>
                      </label>
                      <label className="face-field face-field-check" title="Adds each preset (Smile, Sad, Angry, Wink …) as one shape key too, so they are in the shape-key sliders. Uses more memory.">
                        <input type="checkbox" checked={expressions} onChange={(e) => setExpressions(e.target.checked)} />
                        <span>Also add the expressions as shape keys</span>
                      </label>
                    </>
                  )}
                </div>
                {problems.length > 0 && <pre className="autorig-problems">{problems.join('\n')}</pre>}
                {error && <pre className="autorig-error">{error}</pre>}
                {done && <pre className="autorig-done">{done}</pre>}
                <div className="face-actions">
                  <span className="face-estimate">
                    {mode === 'bones'
                      ? `${FACE_BONE_NAMES.length} face bones under the head`
                      : `${totalVerts.toLocaleString()} vertices × ${shapeCount} shapes ≈ ${memoryMB < 1 ? '<1' : Math.round(memoryMB)} MB`}
                  </span>
                  {rigged && <button className="btn secondary danger" onClick={onRemove}>{rigMode === 'bones' ? 'Remove face bones' : 'Remove face shape keys'}</button>}
                  <button className="btn" onClick={onBuild} disabled={!markers || !meshIndices.length || problems.length > 0}>
                    {!rigged
                      ? (mode === 'bones' ? 'Build face bones' : 'Build face shape keys')
                      : rigMode === mode
                        ? (mode === 'bones' ? 'Rebuild face bones' : 'Rebuild face shape keys')
                        : (mode === 'bones' ? 'Switch to face bones' : 'Switch to shape keys')}
                  </button>
                </div>
              </section>
            </>
          )}
        </div>
      </FloatingFrame>
    </div>
  )
}
