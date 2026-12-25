import { useEffect, useMemo, useRef, useState } from 'react'
import * as THREE from 'three'
import { useStore } from '../store.js'
import { getCurrentModel, applyModelMaterials, requestRender } from '../three/scene.js'
import {
  FACE_MARKERS, FACE_SHAPES, validateFaceMarkers, moveFaceMarker, enforceFaceMirror, computeFaceShapesMixed, lashesFollowLids, faceMeasures, shapeNamesForSet, faceEyePivots, resolvePartRole,
  completeFaceMarkers, FACE_BONE_NAMES, faceContext, mirrorFaceId, innerMouthParts,
} from '../three/faceRigMath.js'
import {
  FACINGS, FACE_RIG_MODES, faceRigMode, DEFAULT_FACE_STRENGTH, faceMeshCandidates, autoFindFace, samplePreview, getFaceRigSpec, buildFaceRigUndoable, removeFaceRigUndoable, faceRigShapeNames,
  ownMouthMeshIndices, partRoles, suggestMouthMode, skinRoundLips,
} from '../three/faceRig.js'
import { MOUTH_MODES, MOUTH_PARTS, TEETH_STYLES, normalizeMouthSpec, mouthWanted, generateMouthParts, cutLipLine, lipsJoined } from '../three/faceMouth.js'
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
// A dragged marker moves this much of the way the pointer goes (finer to place than 1:1), and less again with Shift held.
const DRAG_SCALE = 0.6
const FINE_DRAG_SCALE = 0.25
// the middle line's colour, and how close (px) the pointer must be to grab it
const AXIS_COLOR = 0xff9a3c
const AXIS_GRAB_PX = 7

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
  const foundAxis = useRef(0) // where the middle line was found (Reset puts it back)
  const heldBox = useRef(null) // the view's box, held still while something is dragged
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
  // Several markers picked at once (Shift/Ctrl+click, or Shift/Ctrl+drag a box): dragging one moves them all.
  // Empty = just `selected`; otherwise it holds `selected` too.
  const [picked, setPicked] = useState([])
  const [box, setBox] = useState(null) // the box being dragged out, in px within the stage
  const [view, setView] = useState('front')
  const [shapeSet, setShapeSet] = useState(existing?.shapeSet || 'full')
  const [mode, setMode] = useState(existing?.mode || 'shapes') // shape keys are the standard, so the default
  const [rigMode, setRigMode] = useState(() => (model ? faceRigMode(model) : null))
  const [expressions, setExpressions] = useState(existing ? existing.expressions !== false : true)
  const [eyes, setEyes] = useState(existing ? existing.eyes !== false : true)
  const [strength, setStrength] = useState(existing?.strength || DEFAULT_FACE_STRENGTH)
  const [mouth, setMouthState] = useState(() => normalizeMouthSpec(existing?.mouth))
  const setMouth = (patch) => setMouthState((m) => normalizeMouthSpec({ ...m, ...patch, parts: { ...m.parts, ...patch.parts }, colours: { ...m.colours, ...patch.colours } }))
  const mouthTouched = useRef(!!existing) // the user (or the saved rig) chose: never change it by itself
  const [mouthWhy, setMouthWhy] = useState(null) // why the mode was picked by itself
  const chooseMouth = (patch) => {
    if ('mode' in patch) {
      mouthTouched.current = true
      setMouthWhy(null)
    }
    setMouth(patch)
  }
  const [mouthVersion, setMouthVersion] = useState(0)
  const [lipsCutPreview, setLipsCutPreview] = useState(false) // the preview's lips were joined and are shown cut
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
  const pickable = rows.filter((r) => !r.generated)
  const shownRows = allMeshes ? pickable : pickable.filter((r) => r.headVerts > 0 || meshIndices.includes(r.index))
  const otherRows = pickable.length - pickable.filter((r) => r.headVerts > 0 || meshIndices.includes(r.index)).length
  const [presets, setPresets] = useState(() => listMarkerPresets())
  const [presetId, setPresetId] = useState('')
  const [naming, setNaming] = useState(null) // the name being typed while saving a layout

  const problems = useMemo(() => (markers ? validateFaceMarkers(markers) : []), [markers])
  const totalVerts = meshIndices.reduce((s, i) => s + (rows[i]?.verts || 0), 0)
  // the model's own mouth-inside parts (what "Replace" hides)
  const [settled, setSettled] = useState(null) // the markers as they were when last let go of
  useEffect(() => {
    if (!dragging) setSettled(markers)
  }, [markers, dragging])
  const ownMouth = useMemo(
    () => (model ? ownMouthMeshIndices(model, meshIndices, settled && !validateFaceMarkers(settled).length ? { markers: settled, facing } : null) : []),
    [model, meshIndices, settled, facing]
  )
  const expressionCount = expressions ? FACE_PRESETS.filter((p) => p.layer !== 'eyes' && Object.keys(p.values).length).length : 0
  const shapeCount = shapeNamesForSet(shapeSet).filter((n) => eyes || !/^eyeLook/.test(n)).length + expressionCount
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
      foundAxis.current = ax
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
      foundAxis.current = found.axisX
      const start = mirror ? enforceFaceMirror(found.markers, found.axisX) : found.markers
      detectedRef.current = start
      if (mkRef.current) history.current.push(mkRef.current)
      commit(start)
      setNotes(found.notes)
      if (!mouthTouched.current) {
        const s = suggestMouthMode(model, { meshIndices: keepMeshes && indices ? indices : found.meshIndices, markers: start, facing: face })
        setMouth({ mode: s.mode })
        setMouthWhy(s.why)
      }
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
      p.uncut?.geometry.dispose()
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
        t.previews.push({ index: s.index, base: s.points, mesh, role: s.role, kind: s.kind, parts: s.parts })
      }
    } catch (err) {
      setError(err?.message || String(err))
    }
    setPreviewVersion((v) => v + 1)
  }, [model, meshIndices, facing])

  // ---- the generated mouth in the preview (rebuilt when it or the markers change; not while dragging) ----
  const skinJawCache = useRef(null) // the face skin's jaw weights for the current markers (faceMouth.js needs them)
  useEffect(() => {
    const t = three.current
    if (!t) return
    for (const p of t.previews.filter((q) => q.generated)) {
      t.group.remove(p.mesh)
      p.mesh.geometry.dispose()
      p.mesh.material.dispose()
    }
    t.previews = t.previews.filter((q) => !q.generated)
    // put back what the last preview left out or cut
    for (const p of t.previews) {
      if (!p.fullIndex) continue
      p.mesh.geometry.setIndex(p.fullIndex)
      delete p.fullIndex
    }
    for (const p of t.previews) {
      if (!p.uncut) continue
      p.mesh.geometry.dispose()
      p.mesh.geometry = p.uncut.geometry
      p.base = p.uncut.base
      p.parts = p.uncut.parts
      delete p.uncut
    }
    const replacing = mouth.mode === 'replace'
    for (const p of t.previews) p.mesh.visible = !(replacing && ownMouth.includes(p.index))
    let lipsCut = false
    if (markers && !dragging && !problems.length && mouthWanted(mouth)) {
      try {
        // joined lips: cut them apart in the preview as the build will (faceRig.js addGeneratedMouth)
        const faceRows = t.previews.filter((p) => p.role === 'face' && !ownMouth.includes(p.index))
        const skinRows = skinRoundLips(faceRows.map((row) => ({ row, points: row.base })), markers).map((r) => r.row)
        const main = skinRows[0]
        if (mouth.openLips && main) {
          const index = main.mesh.geometry.index?.array || null
          if (lipsJoined(main.base, index, markers)) {
            const c = cutLipLine(main.base, index, markers)
            if (c) {
              const n = main.base.length / 3
              const base = new Float32Array((n + c.count) * 3)
              base.set(main.base)
              for (let j = 0; j < c.count; j++) base.set(main.base.subarray(c.from[j] * 3, c.from[j] * 3 + 3), (n + j) * 3)
              const g = new THREE.BufferGeometry()
              g.setAttribute('position', new THREE.Float32BufferAttribute(base.slice(), 3))
              g.setIndex(new THREE.BufferAttribute(c.index, 1))
              g.computeVertexNormals()
              main.uncut = { base: main.base, geometry: main.mesh.geometry, parts: main.parts }
              if (main.parts) {
                // the copies made along the cut belong to the same part as the vertex they copy
                const vertexSlot = new Int16Array(n + c.count)
                vertexSlot.set(main.parts.vertexSlot)
                for (let j = 0; j < c.count; j++) vertexSlot[n + j] = main.parts.vertexSlot[c.from[j]]
                main.parts = { ...main.parts, vertexSlot }
              }
              main.mesh.geometry = g
              main.base = base
              lipsCut = true
            }
          }
        }
        // the mouth's parts inside a face mesh are left out too when it is replaced, as the build does
        if (replacing) {
          for (const p of faceRows) {
            const attr = p.mesh.geometry.index
            const inner = attr && innerMouthParts(p.base, attr.array, markers)
            if (!inner) continue
            const keep = []
            const index = attr.array
            for (let k = 0; k + 2 < index.length; k += 3) {
              if (!(inner[index[k]] >= 0 && inner[index[k + 1]] >= 0 && inner[index[k + 2]] >= 0)) keep.push(index[k], index[k + 1], index[k + 2])
            }
            if (keep.length === index.length) continue
            p.fullIndex = attr
            p.mesh.geometry.setIndex(keep)
          }
        }
        const key = `${JSON.stringify(markers)}|${previewVersion}|${lipsCut}|${replacing}|${ownMouth}`
        if (skinJawCache.current?.key !== key) {
          const skin = skinRows.map((p) => {
            const index = p.mesh.geometry.index?.array || null
            const C = faceContext(p.base, markers, { index })
            const jaw = new Float32Array(p.base.length / 3)
            for (let i = 0; i < jaw.length; i++) jaw[i] = C.jawWeight([p.base[i * 3], p.base[i * 3 + 1], p.base[i * 3 + 2]], i)
            return { points: p.base, index, jaw }
          })
          skinJawCache.current = { key, skin }
        }
        for (const part of generateMouthParts(markers, mouth, skinJawCache.current.skin)) {
          const g = new THREE.BufferGeometry()
          g.setAttribute('position', new THREE.Float32BufferAttribute(part.points.slice(), 3))
          g.setIndex(new THREE.BufferAttribute(part.index, 1))
          g.computeVertexNormals()
          const side = part.part === 'cavity' ? THREE.DoubleSide : THREE.FrontSide
          const mesh = new THREE.Mesh(g, new THREE.MeshStandardMaterial({ color: part.colour, roughness: 0.7, side }))
          t.group.add(mesh)
          t.previews.push({ index: `mouth:${part.part}`, base: part.points, mesh, role: 'inner', kind: null, jawShare: part.jaw, tongue: part.part === 'tongue', generated: true })
        }
      } catch (err) {
        setError(err?.message || String(err))
      }
    }
    setLipsCutPreview(lipsCut)
    setMouthVersion((v) => v + 1)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [markers, mouth, dragging, previewVersion, problems.length, ownMouth])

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
    // one shape's movement of one mesh, worked out once
    const shapeOf = (p, name) => {
      const ck = `${markerKey}|${p.index}|${p.base.length}|${name}|${p.generated ? JSON.stringify(mouth) : ''}`
      let d = shapeCache.current.get(ck)
      if (!d) {
        const index = p.mesh.geometry.index?.array || null
        const role = roleOf(p)
        const made = computeFaceShapesMixed(p.base, markers, { shapes: [name], strength, index, role, eyePivots, jawShare: p.jawShare || null, tongue: !!p.tongue }, p.parts ? partRoles(p.parts, p.base, markers) : null)
        if (role === 'lash' && made[name]) { // lashes go where the lids go, as in the built rig
          const skins = t.previews.filter((q) => roleOf(q) === 'face')
            .map((q) => ({ points: q.base, index: q.mesh.geometry.index?.array || null, shapes: { [name]: shapeOf(q, name) } }))
            .filter((q) => q.shapes[name].length)
          if (skins.length) lashesFollowLids(p.base, index, made, markers, skins)
        }
        d = made[name] || new Float32Array(0)
        if (shapeCache.current.size > 80) shapeCache.current.clear()
        shapeCache.current.set(ck, d)
      }
      return d
    }
    for (const p of t.previews) {
      const pos = p.mesh.geometry.attributes.position
      const arr = pos.array
      arr.set(p.base)
      if (testNames && !dragging && !problems.length) {
        for (const [name, weight] of Object.entries(testNames)) {
          const d = shapeOf(p, name)
          const w = weight * testValue
          for (let i = 0; i < d.length; i++) arr[i] += d[i] * w
        }
      }
      pos.needsUpdate = true
      p.mesh.geometry.computeVertexNormals()
    }
    draw()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [testNames, testValue, markers, strength, dragging, previewVersion, problems.length, mouthVersion])

  function viewBox() {
    if (heldBox.current) return heldBox.current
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

  // Writes line points into a geometry, reusing its buffer when the size is unchanged: a new attribute on every draw
  // left the old one's GPU buffer behind, a little more on each drag step.
  function setLinePoints(geometry, pts) {
    const attr = geometry.getAttribute('position')
    if (attr && attr.array.length === pts.length) {
      attr.array.set(pts)
      attr.needsUpdate = true
      return
    }
    geometry.dispose() // frees the old buffers; the new attribute is uploaded on the next draw
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3))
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
        const on = l.id === selected || picked.includes(l.id)
        s.scale.setScalar((U * (on ? 0.06 : 0.04)) / Math.sqrt(viewState.current.zoom))
        s.material.opacity = on ? 1 : 0.8
      }
      const pts = []
      for (const [a, b] of LINKS) pts.push(...m[a], ...m[b])
      if (!t.lines) {
        t.lines = new THREE.LineSegments(new THREE.BufferGeometry(), new THREE.LineBasicMaterial({ color: 0xffffff, depthTest: false, transparent: true, opacity: 0.6 }))
        t.lines.renderOrder = 9
        t.lines.frustumCulled = false
        t.scene.add(t.lines)
      }
      setLinePoints(t.lines.geometry, pts)
      // the middle line: mirroring is about it, and the nose, lips, chin and jaw markers sit on it
      if (!t.axis) {
        t.axis = new THREE.LineSegments(new THREE.BufferGeometry(), new THREE.LineBasicMaterial({ color: AXIS_COLOR, depthTest: false, transparent: true, opacity: 0.85 }))
        t.axis.renderOrder = 9
        t.axis.frustumCulled = false
        t.scene.add(t.axis)
      }
      const top = Math.max(m.brow_l[1], m.brow_r[1]) + 0.9 * U
      const bottom = m.chin[1] - 0.6 * U
      const front = Math.max(...FACE_MARKERS.map((l) => m[l.id][2])) + 0.1 * U
      setLinePoints(t.axis.geometry, [axisX, bottom, front, axisX, top, front])
      t.axis.visible = view === 'front'
      t.axis.material.opacity = dragging && drag.current?.axis ? 1 : 0.85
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
        setLinePoints(t.rings.geometry, ring)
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
    if (prev) {
      commit(prev)
      if (mirror) setAxisX(prev.nose[0]) // the middle markers sit on the line
    }
    bump((n) => n + 1)
  }
  function redo() {
    if (!mkRef.current) return
    const next = history.current.redo(mkRef.current)
    if (next) {
      commit(next)
      if (mirror) setAxisX(next.nose[0])
    }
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
      else if (k === 'escape' && picked.length) setPicked([])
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
  // how far a drag has gone, scaled down so markers are easier to place exactly
  function dragDelta(d, world, ev) {
    return world.clone().sub(d.from).multiplyScalar(ev?.shiftKey ? FINE_DRAG_SCALE : DRAG_SCALE)
  }
  // Put the middle line at x: the middle markers move onto it and, with mirror on, the right side follows the left.
  function placeAxis(base, x) {
    setAxisX(x)
    if (mirror) return enforceFaceMirror(base, x)
    const out = { ...base }
    for (const id of ['nose', 'lip_top', 'lip_bottom', 'chin', 'jaw']) if (out[id]) out[id] = [x, out[id][1], out[id][2]]
    return out
  }
  function axisScreenX(r) {
    const t = three.current
    const p = new THREE.Vector3(axisX, mkRef.current.nose[1], mkRef.current.nose[2]).project(t.camera)
    return ((p.x + 1) / 2) * r.width
  }
  function nudgeAxis(dx) {
    if (!mkRef.current) return
    history.current.push(mkRef.current)
    commit(placeAxis(mkRef.current, axisX + dx))
    bump((n) => n + 1)
  }
  function resetAxis() {
    const m = mkRef.current
    if (!m) return
    history.current.push(m)
    commit(placeAxis(m, foundAxis.current))
    bump((n) => n + 1)
  }
  // where each marker is on the canvas, in px from its top-left
  function markerScreen(r) {
    const t = three.current
    const out = new Map()
    for (const l of FACE_MARKERS) {
      const p = new THREE.Vector3(...mkRef.current[l.id]).project(t.camera)
      out.set(l.id, [((p.x + 1) / 2) * r.width, ((1 - p.y) / 2) * r.height])
    }
    return out
  }
  const selection = () => (picked.length ? picked : [selected])
  function pickMarkers(ids, current = selection()) {
    const next = [...new Set(ids)]
    if (!next.length) return
    setPicked(next.length > 1 ? next : [])
    setSelected(next.includes(selected) && current.includes(selected) ? selected : next[next.length - 1])
  }
  // Shift/Ctrl+click: add a marker to the selection, or take it out
  function toggleMarker(id) {
    const cur = selection()
    if (!cur.includes(id)) return pickMarkers([...cur, id], cur)
    const rest = cur.filter((x) => x !== id)
    if (!rest.length) return
    setPicked(rest.length > 1 ? rest : [])
    setSelected(rest[rest.length - 1])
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
    const px = ev.clientX - r.left
    const py = ev.clientY - r.top
    let best = null
    let bestD = 14
    for (const [id, [x, y]] of markerScreen(r)) {
      const d = Math.hypot(x - px, y - py)
      if (d < bestD) {
        bestD = d
        best = id
      }
    }
    const add = ev.shiftKey || ev.ctrlKey || ev.metaKey
    canvasRef.current.setPointerCapture(ev.pointerId)
    if (add && best) {
      toggleMarker(best)
      return
    }
    if (add) {
      // a box: the markers inside it join the selection when it is let go
      drag.current = { box: true, x0: px, y0: py, r }
      setBox({ x0: px, y0: py, x1: px, y1: py })
      return
    }
    const cur = selection()
    if (!best && view === 'front' && Math.abs(axisScreenX(r) - px) <= AXIS_GRAB_PX) {
      // the middle line: drag it sideways
      drag.current = { axis: true, from: world.clone(), startAxis: axisX, start: mkRef.current }
    } else if (best && cur.length > 1 && cur.includes(best)) {
      // move the whole selection by how far the pointer goes; the grabbed marker leads (it wins a mirrored pair)
      drag.current = { group: [best, ...cur.filter((x) => x !== best)], from: world.clone(), start: mkRef.current }
      setSelected(best)
    } else {
      const id = best || selected
      setPicked([])
      setSelected(id)
      // a click off the markers puts the selected one there; grabbing a marker does not make it jump to the pointer
      if (!best) applyPoint(id, world)
      drag.current = { group: [id], from: world.clone(), start: mkRef.current }
    }
    dragStart.current = mkRef.current
    // the view frames the markers: hold it still while they move, or it slides under the pointer
    heldBox.current = viewBox()
    setDragging(true)
  }
  // Let the view follow the markers again without jumping: the pan makes up the difference.
  function releaseView() {
    const held = heldBox.current
    if (!held) return
    heldBox.current = null
    const now = viewBox()
    if (!now) return
    const mid = (b) => new THREE.Vector3(...[0, 1, 2].map((k) => (b.min[k] + b.max[k]) / 2))
    viewState.current.pan.add(mid(held).sub(mid(now)))
    const size = (b) => Math.max(b.max[1] - b.min[1], (b.max[0] - b.min[0]) * 0.9, 1e-4)
    viewState.current.zoom *= size(now) / size(held)
  }
  function moveGroup(g, world, ev) {
    const d = dragDelta(g, world, ev)
    let out = g.start
    const done = new Set()
    for (const id of g.group) {
      if (done.has(id)) continue
      const p = g.start[id]
      const to = view === 'front' ? { x: p[0] + d.x, y: p[1] + d.y } : { z: p[2] + d.z, y: p[1] + d.y }
      out = moveFaceMarker(out, id, to, { mirror, axisX })
      done.add(id)
      if (mirror) done.add(mirrorFaceId(id)) // its partner already follows, mirrored
    }
    commit(out)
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
    if (d.box) {
      setBox({ x0: d.x0, y0: d.y0, x1: ev.clientX - d.r.left, y1: ev.clientY - d.r.top })
      return
    }
    if (d.axis) {
      const dx = dragDelta(d, toWorld(ev).world, ev).x
      commit(placeAxis(d.start, d.startAxis + dx))
      return
    }
    if (d.group) return moveGroup(d, toWorld(ev).world, ev)
  }
  function onPointerUp(ev) {
    const d = drag.current
    drag.current = null
    try {
      canvasRef.current.releasePointerCapture(ev.pointerId)
    } catch {
      /* not captured */
    }
    if (d?.box) {
      const r = canvasRef.current.getBoundingClientRect()
      const x1 = ev.clientX - r.left
      const y1 = ev.clientY - r.top
      const [xa, xb] = [Math.min(d.x0, x1), Math.max(d.x0, x1)]
      const [ya, yb] = [Math.min(d.y0, y1), Math.max(d.y0, y1)]
      const inside = [...markerScreen(r)].filter(([, [x, y]]) => x >= xa && x <= xb && y >= ya && y <= yb).map(([id]) => id)
      if (inside.length) {
        const cur = selection()
        pickMarkers([...cur, ...inside], cur)
      }
      setBox(null)
      return
    }
    if (d && !d.pan && dragStart.current && dragStart.current !== mkRef.current) {
      history.current.push(dragStart.current)
    }
    releaseView()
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
    applyModelMaterials() // a made mouth gets the look the character is drawn in (it was grey until something else did this)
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
      const res = buildFaceRigUndoable(model, { facing, markers, meshIndices, shapeSet, strength, expressions, eyes, mode, mouth }, afterChange)
      const mouthNote = (res.lipsOpened ? '\nThe lips were one joined surface, so they were cut apart along the lip line: the mouth can open now.' : '') + (res.mouthParts
        ? `\nAdded a mouth inside (${res.mouthParts} part${res.mouthParts === 1 ? '' : 's'}): it opens with the jaw.${res.mouthReplaced ? ` The model's own mouth inside (${res.mouthReplaced} part${res.mouthReplaced === 1 ? '' : 's'}) is hidden while the face rig is on.` : ''}`
        : '')
      const eyesNote = res.eyeParts ? '\nEyes were found: they turn to look (eyeLook… shapes).' : ''
      if (res.mode === 'bones') {
        const notSkinned = res.skippedMeshes?.length ? `\n${res.skippedMeshes.join(', ')} ${res.skippedMeshes.length === 1 ? 'is' : 'are'} not skinned, so face bones cannot move ${res.skippedMeshes.length === 1 ? 'it' : 'them'}.` : ''
        setDone(
          `Added ${res.bones} face bones (Face_Jaw, Face_Eye_L, Face_LidUpper_L …) under the head, skinned to ${res.meshes.join(', ')}.${eyesNote}${notSkinned}\n` +
            `Pose them like any bone, or use Pose Library → Face: the expressions turn these bones. Key position keys them, and they export with the skeleton (BVH too). Ctrl+Z (in the app) undoes this.${mouthNote}`,
        )
        return
      }
      const skipped = res.skipped.length ? `\nAlready on the model, so left as they were: ${res.skipped.join(', ')}.` : ''
      const sealed = res.sealedMouth?.length
        ? `\nThe lips of ${res.sealedMouth.join(', ')} are one joined surface (the mouth has no cut), so the jaw can only stretch them, not open a gap. A model with a mouth opening will open properly.`
        : ''
      const exprs = res.expressions ? ` ${res.expressions} of them are whole expressions (“Expr Smile”, “Expr Sad” …).` : ''
      const inner = (res.innerParts ? '\nTeeth / tongue pieces inside the mouth were found: the lower ones follow the jaw as one piece.' : '') + eyesNote
      const teethUnticked = rows.filter((r) => /teeth|tooth|tongue/i.test(r.name) && !meshIndices.includes(r.index))
      const untickedNote = teethUnticked.length
        ? `\n${teethUnticked.map((r) => r.name).join(', ')} ${teethUnticked.length === 1 ? 'is' : 'are'} not ticked, so ${teethUnticked.length === 1 ? 'it stays' : 'they stay'} still when the jaw opens.`
        : ''
      setDone(
        `Added ${res.added} face shape key${res.added === 1 ? '' : 's'} to ${res.meshes.join(', ') || 'the face'}.${exprs}${skipped}${sealed}${inner}${untickedNote}\n` +
          `Try them in Pose Library → Face, or one by one with the shape-key sliders in Mesh. Key position in Animate keys the face. Ctrl+Z (in the app) undoes this.${mouthNote}`,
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
                      <div className="autorig-seg" title="The orange middle line: drag it in the front view, or nudge it here, if the face is off centre">
                        <button className="btn secondary" title="Move the middle line left" onClick={() => nudgeAxis(-0.02 * Math.abs(mkRef.current ? mkRef.current.eye_l[0] - mkRef.current.eye_r[0] : 0))} disabled={!markers}>◀ Middle</button>
                        <button className="btn secondary" title="Put the middle line back where it was found" onClick={resetAxis} disabled={!markers}>Reset</button>
                        <button className="btn secondary" title="Move the middle line right" onClick={() => nudgeAxis(0.02 * Math.abs(mkRef.current ? mkRef.current.eye_l[0] - mkRef.current.eye_r[0] : 0))} disabled={!markers}>Middle ▶</button>
                      </div>
                    </div>
                    <canvas
                      ref={canvasRef}
                      className="autorig-canvas"
                      onPointerDown={onPointerDown}
                      onPointerMove={onPointerMove}
                      onPointerUp={onPointerUp}
                      onContextMenu={(e) => e.preventDefault()}
                    />
                    {box && (
                      <div
                        className="face-select-box"
                        style={{
                          left: (canvasRef.current?.offsetLeft || 0) + Math.min(box.x0, box.x1),
                          top: (canvasRef.current?.offsetTop || 0) + Math.min(box.y0, box.y1),
                          width: Math.abs(box.x1 - box.x0),
                          height: Math.abs(box.y1 - box.y0),
                        }}
                      />
                    )}
                    {!meshIndices.length && <div className="autorig-empty">Tick the face mesh above</div>}
                    <div className="autorig-hint">
                      Wheel: zoom · right/middle-drag: pan · Shift/Ctrl+drag: select several · hold Shift while dragging: finer · orange line: the face's middle (drag it if the face is off centre) · Ctrl+Z: undo · blue rings: the eye openings the blink closes{view === 'side' ? ' · set the jaw hinge just in front of the ear' : ''}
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
                                <button
                                  key={l.id}
                                  className={'autorig-item' + (selected === l.id || picked.includes(l.id) ? ' active' : '')}
                                  title="Shift/Ctrl+click to select several"
                                  onClick={(e) => {
                                    if (e.shiftKey || e.ctrlKey || e.metaKey) toggleMarker(l.id)
                                    else {
                                      setPicked([])
                                      setSelected(l.id)
                                    }
                                  }}
                                >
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
                  <label className="face-field face-field-check" title="The eyeballs turn to look left, right, up and down (eyeLook shape keys, or the eye bones). Untick for eyes that should stay put, e.g. eyes painted on the face.">
                    <input type="checkbox" checked={eyes} onChange={(e) => setEyes(e.target.checked)} />
                    <span>Eyes look around</span>
                  </label>
                </div>
                <div className="face-mouth">
                  <div className="face-build-grid">
                    <label className="face-field" title="A mouth inside the face (the inside of the mouth, teeth, tongue), so an open mouth shows a mouth and not the back of the head. It is added with the face rig and goes when the face rig is removed.">
                      <span className="face-field-label">Inside the mouth</span>
                      <select value={mouth.mode} onChange={(e) => chooseMouth({ mode: e.target.value })} aria-label="Inside the mouth">
                        {MOUTH_MODES.map(([k, l]) => (
                          <option key={k} value={k} disabled={k === 'replace' && !ownMouth.length}>{l}{k === 'replace' && !ownMouth.length ? ' (none found)' : ''}</option>
                        ))}
                      </select>
                    </label>
                    {mouth.mode !== 'keep' && (
                      <>
                        <label className="face-field" title="How wide and tall the inside of the mouth is">
                          <span className="face-field-label">Size <b>{Math.round(mouth.size * 100)}%</b></span>
                          <input type="range" min="0.5" max="2" step="0.05" value={mouth.size} aria-label="Mouth size" onChange={(e) => setMouth({ size: Number(e.target.value) })} />
                        </label>
                        <label className="face-field" title="How far back the inside of the mouth and the tongue go">
                          <span className="face-field-label">Depth <b>{Math.round(mouth.depth * 100)}%</b></span>
                          <input type="range" min="0.5" max="2" step="0.05" value={mouth.depth} aria-label="Mouth depth" onChange={(e) => setMouth({ depth: Number(e.target.value) })} />
                        </label>
                        <label className="face-field" title="Each tooth on its own, or each row as one piece (stylised), plain, with its canines a little pointed, or with fangs.">
                          <span className="face-field-label">Teeth style</span>
                          <select value={mouth.teethStyle} aria-label="Teeth style" onChange={(e) => setMouth({ teethStyle: e.target.value })}>
                            {TEETH_STYLES.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
                          </select>
                        </label>
                        <label className="face-field">
                          <span className="face-field-label">Teeth size <b>{Math.round(mouth.teethSize * 100)}%</b></span>
                          <input type="range" min="0.5" max="1.8" step="0.05" value={mouth.teethSize} aria-label="Teeth size" onChange={(e) => setMouth({ teethSize: Number(e.target.value) })} />
                        </label>
                        {[
                          ['teethWidth', 'Teeth width', 0.5, 1.5, 'How wide the rows of teeth are, on top of the width they are fitted to (much wider, the back teeth can come through the cheeks).'],
                          ['teethHeight', 'Teeth height', 0.4, 2, 'How tall the teeth are, on top of Teeth size.'],
                        ].map(([key, name, lo, hi, tip]) => (
                          <label key={key} className="face-field" title={tip}>
                            <span className="face-field-label">{name} <b>{Math.round(mouth[key] * 100)}%</b></span>
                            <input type="range" min={lo} max={hi} step="0.05" value={mouth[key]} aria-label={name} onChange={(e) => setMouth({ [key]: Number(e.target.value) })} />
                          </label>
                        ))}
                        {(mouth.teethStyle === 'canines' || mouth.teethStyle === 'fangs') && (
                          <label className="face-field" title="How far the pointed canines or fangs reach: shorter or longer.">
                            <span className="face-field-label">Canine length <b>{Math.round(mouth.canineLength * 100)}%</b></span>
                            <input type="range" min="0" max="3" step="0.05" value={mouth.canineLength} aria-label="Canine length" onChange={(e) => setMouth({ canineLength: Number(e.target.value) })} />
                          </label>
                        )}
                        {[['teethBack', 'Upper teeth'], ['lowerTeethBack', 'Lower teeth']].map(([key, name]) => (
                          <label key={key} className="face-field" title={`Move the ${name.toLowerCase()} forward or back from where they fit behind the lips, for a jaw set back or forward (far forward, they can come through the lips).`}>
                            <span className="face-field-label">{name} position <b>{mouth[key] === 0 ? 'as fitted' : `${Math.round(Math.abs(mouth[key]) * 10) / 10} ${mouth[key] < 0 ? 'forward' : 'back'}`}</b></span>
                            <input type="range" min="-3" max="3" step="0.1" value={-mouth[key]} aria-label={`${name} position (forward or back)`} onChange={(e) => setMouth({ [key]: -Number(e.target.value) || 0 })} />
                          </label>
                        ))}
                        <label className="face-field" title="Lean the lower teeth to match the jaw: forward tips their biting edge forward and their roots back (for a chin that slopes back, where the roots would come through the skin). Each tooth leans about its middle, so they stay at the same height.">
                          <span className="face-field-label">Lower teeth tilt <b>{mouth.lowerTilt === 0 ? 'upright' : `${Math.abs(mouth.lowerTilt)}° ${mouth.lowerTilt > 0 ? 'forward' : 'back'}`}</b></span>
                          <input type="range" min="-40" max="40" step="1" value={mouth.lowerTilt} aria-label="Lower teeth tilt" onChange={(e) => setMouth({ lowerTilt: Number(e.target.value) })} />
                        </label>
                        {mouth.parts.tongue && [
                          ['tongueWidth', 'Tongue width', 0.5, 1.5, 'How wide the tongue is.'],
                          ['tongueLength', 'Tongue length', 0.5, 1.5, 'How far back the tongue reaches (its tip stays where it is).'],
                          ['tongueHeight', 'Tongue thickness', 0.4, 2.5, 'How thick the tongue is: thicker, it rises higher in the mouth.'],
                        ].map(([key, name, lo, hi, tip]) => (
                          <label key={key} className="face-field" title={tip}>
                            <span className="face-field-label">{name} <b>{Math.round(mouth[key] * 100)}%</b></span>
                            <input type="range" min={lo} max={hi} step="0.05" value={mouth[key]} aria-label={name} onChange={(e) => setMouth({ [key]: Number(e.target.value) })} />
                          </label>
                        ))}
                      </>
                    )}
                  </div>
                  {mouth.mode !== 'keep' && (
                    <div className="face-mouth-parts">
                      {MOUTH_PARTS.map(([k, l]) => (
                        <label key={k} className="face-check">
                          <input type="checkbox" checked={mouth.parts[k]} onChange={(e) => setMouth({ parts: { [k]: e.target.checked } })} />
                          <span>{l}</span>
                        </label>
                      ))}
                      <label className="face-check" title="Lips modelled as one surface can only stretch. This cuts them apart along the lip line (only when they are joined), so the mouth can open. Removing the face rig puts them back.">
                        <input type="checkbox" checked={mouth.openLips} onChange={(e) => setMouth({ openLips: e.target.checked })} />
                        <span>Open joined lips</span>
                      </label>
                      <span className="face-mouth-colours">
                        {[['cavity', 'Inside'], ['teeth', 'Teeth'], ['tongue', 'Tongue']].map(([k, l]) => (
                          <label key={k} className="face-colour" title={`${l} colour`}>
                            <input type="color" value={mouth.colours[k]} aria-label={`${l} colour`} onChange={(e) => setMouth({ colours: { [k]: e.target.value } })} />
                            <span>{l}</span>
                          </label>
                        ))}
                      </span>
                    </div>
                  )}
                  <p className="face-mouth-note">
                    {lipsCutPreview && 'The lips are one joined surface: they will be cut apart along the lip line so the mouth can open (try Jaw open in Preview). '}
                    {mouthWhy && `${mouth.mode === 'add' ? 'Add' : 'Replace'} was picked because ${mouthWhy}. `}
                    {ownMouth.length
                      ? `This model has its own mouth inside (${ownMouth.map((i) => rows[i]?.name).join(', ')}). “Replace” hides it and puts a made one in its place while the face rig is on.`
                      : 'No mouth inside was found: an open mouth may show through to the back of the head. “Add a mouth inside” makes one.'}
                  </p>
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
