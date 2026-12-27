import { describe, it, expect } from 'vitest'
import { applyMaterials, recordOriginalMaterials } from '../three/materials.js'
import * as THREE from 'three'
import { faceMeasures, faceContext } from '../three/faceRigMath.js'
import { normalizeMouthSpec, mouthWanted, generateMouthParts, cutLipLine, geometryWithCut, DEFAULT_MOUTH } from '../three/faceMouth.js'
import { setMeshEditModel, clearMeshEditModel } from '../three/meshedit.js'
import { buildFaceRig, removeFaceRig, faceRigBoneQuats, faceMeshCandidates, getFaceRigData, restoreFaceRig, suggestMouthMode, skinRoundLips } from '../three/faceRig.js'

// The face of FaceRig.test.js / FaceBones.test.js: 1 unit between the eyes, looking down +Z, the mouth at y −0.3.
const MARKERS = {
  eye_l: [0.5, 1, 0.2], eye_r: [-0.5, 1, 0.2],
  lid_l: [0.5, 1.2, 0.25], lid_r: [-0.5, 1.2, 0.25],
  lidlow_l: [0.5, 0.85, 0.25], lidlow_r: [-0.5, 0.85, 0.25],
  corner_l: [0.8, 1, 0.15], corner_r: [-0.8, 1, 0.15],
  brow_l: [0.55, 1.55, 0.3], brow_r: [-0.55, 1.55, 0.3],
  mouth_l: [0.4, -0.3, 0.3], mouth_r: [-0.4, -0.3, 0.3],
  nose: [0, 0.3, 0.8], lip_top: [0, -0.22, 0.45], lip_bottom: [0, -0.38, 0.42],
  chin: [0, -0.95, 0.35], jaw: [0, 0.2, -1.4],
}
const M = faceMeasures(MARKERS)
const lipFront = Math.max(MARKERS.lip_top[2], MARKERS.lip_bottom[2])

// A flat face at z 0.3: its lips are one joined surface (no cut).
function sheet() {
  const g = new THREE.PlaneGeometry(3.6, 4.4, 72, 88)
  g.translate(0, 0.3, 0.3)
  return g
}
const pointsOf = (g) => Float32Array.from(g.attributes.position.array)
function skinOf(g) {
  const points = pointsOf(g)
  const index = g.index.array
  const C = faceContext(points, MARKERS, { index })
  const jaw = new Float32Array(points.length / 3).map((_, i) => C.jawWeight([points[i * 3], points[i * 3 + 1], points[i * 3 + 2]], i))
  return { points, index, jaw }
}
const range = (arr, k) => {
  let lo = Infinity
  let hi = -Infinity
  for (let i = k; i < arr.length; i += 3) {
    lo = Math.min(lo, arr[i])
    hi = Math.max(hi, arr[i])
  }
  return [lo, hi]
}

describe('The generated mouth: settings', () => {
  it('fills in defaults and keeps values in range', () => {
    const m = normalizeMouthSpec(undefined)
    expect(m).toEqual(DEFAULT_MOUTH)
    expect(mouthWanted(m)).toBe(false) // "keep" makes nothing
    const n = normalizeMouthSpec({ mode: 'add', size: 9, depth: -3, colours: { teeth: 'red', tongue: '#AABBCC' }, parts: { tongue: false } })
    expect(n.size).toBe(2)
    expect(n.depth).toBe(0.5)
    expect(n.colours.teeth).toBe(DEFAULT_MOUTH.colours.teeth)
    expect(n.colours.tongue).toBe('#aabbcc')
    expect(n.parts).toEqual({ cavity: true, teethUpper: true, teethLower: true, tongue: false })
    expect(normalizeMouthSpec({ mode: 'nonsense' }).mode).toBe('keep')
    expect(n.teethStyle).toBe('realistic')
    expect(normalizeMouthSpec({ teethStyle: 'fangs' }).teethStyle).toBe('fangs')
    expect(normalizeMouthSpec({ teethStyle: 'nonsense' }).teethStyle).toBe('realistic')
    expect(mouthWanted(n)).toBe(true)
  })
})

describe('The generated mouth: parts', () => {
  const parts = generateMouthParts(MARKERS, { mode: 'add' })
  const by = Object.fromEntries(parts.map((p) => [p.part, p]))

  it('makes the cavity, both rows of teeth and a tongue behind the lips', () => {
    expect(parts.map((p) => p.part)).toEqual(['cavity', 'teethUpper', 'teethLower', 'tongue'])
    for (const p of parts) {
      expect(p.index.length % 3).toBe(0)
      expect(p.jaw.length).toBe(p.points.length / 3)
      expect(range(p.points, 2)[1]).toBeLessThan(lipFront)
      const [x0, x1] = range(p.points, 0)
      expect(x0).toBeLessThan(M.cx)
      expect(x1).toBeGreaterThan(M.cx)
    }
  })

  it('fills the mouth with teeth from side to side, and keeps the tongue behind them', () => {
    const fitted = Object.fromEntries(generateMouthParts(MARKERS, { mode: 'add' }, [skinOf(sheet())]).map((p) => [p.part, p]))
    const [lo, hi] = range(fitted.teethUpper.points, 0)
    expect(hi - lo).toBeGreaterThan(0.9 * M.mouthW)
    expect(range(fitted.tongue.points, 2)[1]).toBeLessThan(range(fitted.teethLower.points, 2)[1] - 0.04 * M.U)
  })

  it('moves the lower teeth and tongue with the jaw, keeps the upper teeth, and stretches the cavity between', () => {
    expect(by.teethLower.jaw.every((w) => w === 1)).toBe(true)
    expect(by.tongue.jaw.every((w) => w === 1)).toBe(true)
    expect(by.teethUpper.jaw.every((w) => w === 0)).toBe(true)
    const { points, jaw } = by.cavity
    let roof = 0
    let floor = 0
    for (let i = 0; i < jaw.length; i++) {
      if (points[i * 3 + 1] > M.mouthY + 0.25 * M.U) roof = Math.max(roof, jaw[i])
      if (points[i * 3 + 1] < M.mouthY - 0.3 * M.U) floor = Math.max(floor, 1 - jaw[i])
    }
    expect(roof).toBe(0)
    expect(floor).toBe(0)
  })

  // the share of a part's vertex normals that point towards its middle
  const inwardShare = (part) => {
    const g = new THREE.BufferGeometry()
    g.setAttribute('position', new THREE.BufferAttribute(part.points, 3))
    g.setIndex(new THREE.BufferAttribute(part.index, 1))
    g.computeVertexNormals()
    const c = new THREE.Box3().setFromBufferAttribute(g.attributes.position).getCenter(new THREE.Vector3())
    const nrm = g.attributes.normal
    let inward = 0
    const p = new THREE.Vector3()
    const nv = new THREE.Vector3()
    for (let i = 0; i < nrm.count; i++) {
      p.fromBufferAttribute(g.attributes.position, i)
      nv.fromBufferAttribute(nrm, i)
      if (nv.dot(c.clone().sub(p)) > 0) inward++
    }
    return inward / nrm.count
  }

  it('makes the cavity face inwards (its inside is what shows) and the tongue face outwards', () => {
    expect(inwardShare(by.cavity)).toBeGreaterThan(0.8)
    expect(inwardShare(by.tongue)).toBeLessThan(0.2)
  })

  it('makes each tooth a closed box facing outwards', () => {
    const t = by.teethUpper
    const one = { points: t.points.slice(0, 24 * 3), index: Uint32Array.from(t.index.slice(0, 36)) }
    expect(inwardShare(one)).toBeLessThan(0.2)
  })

  it('keeps every part behind the face it is given', () => {
    const skin = skinOf(sheet())
    for (const p of generateMouthParts(MARKERS, { mode: 'add' }, [skin])) {
      expect(range(p.points, 2)[1]).toBeLessThan(0.3)
    }
  })

  // every vertex has its mirror across the middle of the face
  const mirrored = (points) => {
    const n = points.length / 3
    for (let i = 0; i < n; i++) {
      const x = 2 * M.cx - points[i * 3]
      let found = false
      for (let j = 0; j < n && !found; j++) {
        found = Math.abs(points[j * 3] - x) < 1e-4 && Math.abs(points[j * 3 + 1] - points[i * 3 + 1]) < 1e-4 && Math.abs(points[j * 3 + 2] - points[i * 3 + 2]) < 1e-4
      }
      if (!found) return false
    }
    return true
  }

  it('sits just behind the lips on a whole head, not back at the skull', () => {
    // the back of the head is in the same mesh as the face, far behind it
    const face = skinOf(sheet())
    const back = new THREE.PlaneGeometry(3.6, 4.4, 40, 40)
    back.translate(0, 0.3, -2.5)
    const n = face.points.length / 3
    const points = Float32Array.from([...face.points, ...back.attributes.position.array])
    const whole = { points, index: Uint32Array.from([...face.index, ...Array.from(back.index.array, (i) => i + n)]), jaw: Float32Array.from([...face.jaw, ...new Float32Array(back.attributes.position.count)]) }
    const parts = Object.fromEntries(generateMouthParts(MARKERS, normalizeMouthSpec({ mode: 'add' }), [whole]).map((p) => [p.part, p]))
    for (const k of ['teethUpper', 'teethLower', 'cavity']) {
      const front = range(parts[k].points, 2)[1]
      expect(front, k).toBeGreaterThan(0.3 - 0.35)
      expect(front, k).toBeLessThan(0.3)
    }
  })

  it('fits the teeth to the face evenly, the same on both sides', () => {
    const skin = skinOf(sheet())
    for (const teethStyle of ['realistic', 'simple']) {
      for (const p of generateMouthParts(MARKERS, { mode: 'add', teethStyle }, [skin])) {
        if (p.part.startsWith('teeth')) expect(mirrored(p.points)).toBe(true)
      }
    }
  })

  it('makes each row one piece in the stylised styles, the canines a little pointed and fangs longer', () => {
    const upper = (teethStyle) => generateMouthParts(MARKERS, { mode: 'add', teethStyle }).find((p) => p.part === 'teethUpper')
    const lower = (teethStyle) => generateMouthParts(MARKERS, { mode: 'add', teethStyle }).find((p) => p.part === 'teethLower')
    const simple = upper('simple')
    expect(simple.points.length).not.toBe(upper('realistic').points.length)
    expect(mirrored(simple.points)).toBe(true)
    expect(inwardShare(simple)).toBeLessThan(0.5)
    // the upper row's biting edge: level, then lower at the canines, then lower still with fangs
    const edge = (p) => range(p.points, 1)[0]
    const plain = edge(simple)
    const canines = edge(upper('canines'))
    const fangs = edge(upper('fangs'))
    expect(canines).toBeLessThan(plain - 0.01 * M.U)
    expect(canines).toBeGreaterThan(plain - 0.06 * M.U)
    expect(fangs).toBeLessThan(canines - 0.01 * M.U)
    // the lower row's canines rise a little
    expect(range(lower('canines').points, 1)[1]).toBeGreaterThan(range(lower('simple').points, 1)[1])
    for (const s of ['simple', 'canines', 'fangs']) {
      expect(lower(s).jaw.every((w) => w === 1)).toBe(true)
      expect(upper(s).jaw.every((w) => w === 0)).toBe(true)
    }
  })

  it('makes canines and fangs shorter or longer with their length, and none at nothing', () => {
    const edge = (spec) => range(generateMouthParts(MARKERS, { mode: 'add', ...spec }).find((p) => p.part === 'teethUpper').points, 1)[0]
    for (const teethStyle of ['canines', 'fangs']) {
      expect(edge({ teethStyle, canineLength: 0 })).toBeCloseTo(edge({ teethStyle: 'simple' }), 6)
      expect(edge({ teethStyle, canineLength: 2 })).toBeLessThan(edge({ teethStyle }) - 0.01 * M.U)
    }
    expect(normalizeMouthSpec({ canineLength: 9 }).canineLength).toBe(3)
  })

  it('sizes the teeth and the tongue by their own width, height and length', () => {
    const part = (spec, k) => generateMouthParts(MARKERS, { mode: 'add', ...spec }).find((p) => p.part === k).points
    const span = (spec, k, axis) => { const [lo, hi] = range(part(spec, k), axis); return hi - lo }
    for (const teethStyle of ['realistic', 'simple']) {
      expect(span({ teethStyle, teethWidth: 1.3 }, 'teethUpper', 0)).toBeGreaterThan(span({ teethStyle }, 'teethUpper', 0) * 1.2)
      expect(span({ teethStyle, teethHeight: 1.5 }, 'teethUpper', 1)).toBeGreaterThan(span({ teethStyle }, 'teethUpper', 1) * 1.3)
    }
    expect(span({ tongueWidth: 1.4 }, 'tongue', 0)).toBeCloseTo(span({}, 'tongue', 0) * 1.4, 5)
    expect(span({ tongueHeight: 2 }, 'tongue', 1)).toBeCloseTo(span({}, 'tongue', 1) * 2, 5)
    // longer reaches further back; its tip stays
    expect(span({ tongueLength: 1.4 }, 'tongue', 2)).toBeGreaterThan(span({}, 'tongue', 2) * 1.2)
    expect(range(part({ tongueLength: 1.4 }, 'tongue'), 2)[1]).toBeCloseTo(range(part({}, 'tongue'), 2)[1], 5)
    const n = normalizeMouthSpec({ teethWidth: 9, tongueHeight: -1 })
    expect([n.teethWidth, n.tongueHeight, normalizeMouthSpec({}).tongueLength]).toEqual([1.5, 0.4, 1])
  })

  it('closes the back of the mouth on one vertex, so it shades smoothly', () => {
    const cavity = generateMouthParts(MARKERS, { mode: 'add' }).find((p) => p.part === 'cavity')
    const n = cavity.points.length / 3
    const z = (i) => cavity.points[i * 3 + 2]
    let deepest = 0
    for (let i = 0; i < n; i++) if (z(i) < z(deepest)) deepest = i
    // the deepest point is the only vertex there (a ring of copies there each had a normal of its own)
    let there = 0
    for (let i = 0; i < n; i++) if (Math.hypot(cavity.points[i * 3] - cavity.points[deepest * 3], cavity.points[i * 3 + 1] - cavity.points[deepest * 3 + 1], z(i) - z(deepest)) < 1e-6) there++
    expect(there).toBe(1)
    expect(deepest).toBe(n - 1)
    // the last band is no wide cone: the ring before the back is close to it
    const S = cavity.ring
    let r = 0
    for (let i = n - 1 - S; i < n - 1; i++) r = Math.max(r, Math.hypot(cavity.points[i * 3] - cavity.points[deepest * 3], cavity.points[i * 3 + 1] - cavity.points[deepest * 3 + 1]))
    expect(r).toBeLessThan(0.15 * M.U)
  })

  it('moves the teeth from where they fit by the set-back, either way', () => {
    const skin = skinOf(sheet())
    const front = (teethBack) => range(generateMouthParts(MARKERS, { mode: 'add', teethBack }, [skin]).find((p) => p.part === 'teethUpper').points, 2)[1]
    expect(front(-1) - front(0)).toBeCloseTo(0.1 * M.U, 5)
    expect(front(0) - front(1)).toBeCloseTo(0.1 * M.U, 5)
  })

  it('moves the lower teeth on their own, and takes both from an older single set-back', () => {
    const skin = skinOf(sheet())
    const fronts = (spec) => {
      const ps = generateMouthParts(MARKERS, { mode: 'add', ...spec }, [skin])
      return ['teethUpper', 'teethLower'].map((k) => range(ps.find((p) => p.part === k).points, 2)[1])
    }
    const [u0, l0] = fronts({})
    const [u1, l1] = fronts({ lowerTeethBack: -1 })
    expect(u1).toBeCloseTo(u0, 6)
    expect(l1 - l0).toBeCloseTo(0.1 * M.U, 5)
    expect(normalizeMouthSpec({ teethBack: 1.5 }).lowerTeethBack).toBe(1.5)
    expect(normalizeMouthSpec({ teethBack: 1.5, lowerTeethBack: -1 }).lowerTeethBack).toBe(-1)
  })

  it('leans the lower teeth about their middle: the biting edge forward, the roots back, the same height', () => {
    for (const teethStyle of ['realistic', 'simple']) {
      const lower = (lowerTilt) => generateMouthParts(MARKERS, { mode: 'add', teethStyle, lowerTilt }).find((p) => p.part === 'teethLower').points
      const upright = lower(0)
      const leant = lower(20)
      // the front teeth (near the middle): the front of their top half further forward than before, of their bottom
      // half further back
      const mid = (pts) => (range(pts, 1)[0] + range(pts, 1)[1]) / 2
      const front = (pts, top) => {
        const y0 = mid(upright)
        let z = -Infinity
        for (let i = 0; i < pts.length / 3; i++) {
          if (Math.abs(pts[i * 3] - M.cx) > 0.06 || pts[i * 3 + 1] > y0 !== top) continue
          z = Math.max(z, pts[i * 3 + 2])
        }
        return z
      }
      expect(front(leant, true)).toBeGreaterThan(front(upright, true) + 0.005)
      expect(front(leant, false)).toBeLessThan(front(upright, false) - 0.005)
      // the same height: the middle of the row stays where it was
      expect(mid(leant)).toBeCloseTo(mid(upright), 2)
      expect(mirrored(leant)).toBe(true)
      // the upper row does not lean
      const up = (lowerTilt) => generateMouthParts(MARKERS, { mode: 'add', teethStyle, lowerTilt }).find((p) => p.part === 'teethUpper').points
      expect(Array.from(up(20))).toEqual(Array.from(up(0)))
    }
  })

  it('leaves out parts that are switched off, and makes none when kept as it is', () => {
    expect(generateMouthParts(MARKERS, { mode: 'add', parts: { tongue: false, teethUpper: false } }).map((p) => p.part)).toEqual(['cavity', 'teethLower'])
    expect(generateMouthParts(MARKERS, { mode: 'keep' })).toEqual([])
  })
})

describe('Opening joined lips', () => {
  it('cuts along the lip line between the corners, so the lips are no longer one surface', () => {
    const g = sheet()
    const points = pointsOf(g)
    const index = g.index.array
    expect(faceContext(points, MARKERS, { index }).sides.sealed).toBe(true)
    const cut = cutLipLine(points, index, MARKERS)
    expect(cut).not.toBeNull()
    // the copied vertices lie on the lip line, between the corners (not at them)
    for (const v of cut.from) {
      expect(Math.abs(points[v * 3 + 1] - M.mouthY)).toBeLessThan(0.03)
      expect(Math.abs(points[v * 3])).toBeLessThan(0.4)
    }
    expect(cut.count).toBeGreaterThan(8)
    const opened = geometryWithCut(g, cut)
    expect(opened.attributes.position.count).toBe(g.attributes.position.count + cut.count)
    expect(opened.attributes.uv.count).toBe(opened.attributes.position.count)
    const after = pointsOf(opened)
    expect(faceContext(after, MARKERS, { index: opened.index.array }).sides.sealed).toBe(false)
    // nothing moved: the new vertices sit where the ones they copy are
    for (let j = 0; j < cut.count; j++) {
      const v = cut.from[j]
      const c = g.attributes.position.count + j
      for (let k = 0; k < 3; k++) expect(after[c * 3 + k]).toBe(after[v * 3 + k])
    }
  })

  it('finds nothing to cut far from any lips', () => {
    const g = new THREE.PlaneGeometry(0.2, 0.2, 2, 2)
    g.translate(5, 5, 0)
    expect(cutLipLine(pointsOf(g), g.index.array, MARKERS)).toBeNull()
  })
})

// A skinned head (bound turned, so bind ≠ rest), as in FaceBones.test.js, and optionally a teeth part of its own.
function skinnedModel({ ownTeeth = false } = {}) {
  const geo = sheet()
  const n = geo.attributes.position.count
  geo.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(new Uint16Array(n * 4), 4))
  const w = new Float32Array(n * 4)
  for (let i = 0; i < n; i++) w[i * 4] = 1
  geo.setAttribute('skinWeight', new THREE.Float32BufferAttribute(w, 4))
  const root = new THREE.Group()
  root.position.set(2, 0, 1)
  root.rotation.y = 0.3
  const hip = new THREE.Bone()
  hip.name = 'Hips'
  const head = new THREE.Bone()
  head.name = 'Head'
  head.position.set(0, 0.5, 0)
  hip.add(head)
  root.add(hip)
  head.rotation.set(0.15, -0.1, 0.05)
  root.updateMatrixWorld(true)
  const mesh = new THREE.SkinnedMesh(geo, new THREE.MeshStandardMaterial())
  mesh.name = 'Head_Mesh'
  root.add(mesh)
  root.updateMatrixWorld(true)
  const skeleton = new THREE.Skeleton([head, hip])
  mesh.bind(skeleton)
  const meshes = [mesh]
  if (ownTeeth) {
    const tg = new THREE.BoxGeometry(0.5, 0.1, 0.1)
    tg.translate(0, -0.3, 0.1)
    const tn = tg.attributes.position.count
    tg.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(new Uint16Array(tn * 4), 4))
    tg.setAttribute('skinWeight', new THREE.Float32BufferAttribute(new Float32Array(tn * 4).map((_, k) => (k % 4 ? 0 : 1)), 4))
    const teeth = new THREE.SkinnedMesh(tg, new THREE.MeshStandardMaterial({ name: 'Teeth' }))
    teeth.name = 'Teeth'
    root.add(teeth)
    root.updateMatrixWorld(true)
    teeth.bind(skeleton)
    meshes.push(teeth)
  }
  head.rotation.set(0, 0, 0)
  root.updateMatrixWorld(true)
  return { model: { root, meshes, bones: [hip, head], skinnedMeshes: [...meshes], info: { meshes: meshes.map((m) => ({ uuid: m.uuid, name: m.name })) } }, mesh, head }
}
// Where a vertex is drawn, in face space (root-local: this head looks down +Z and is level at rest).
function shown(model, mesh, i) {
  model.root.updateMatrixWorld(true)
  const v = new THREE.Vector3()
  mesh.getVertexPosition(i, v)
  v.applyMatrix4(mesh.matrixWorld)
  return v.applyMatrix4(new THREE.Matrix4().copy(model.root.matrixWorld).invert())
}
function centre(model, mesh) {
  const box = new THREE.Box3()
  for (let i = 0; i < mesh.geometry.attributes.position.count; i++) box.expandByPoint(shown(model, mesh, i))
  return box.getCenter(new THREE.Vector3())
}

describe('Face Rigger with a generated mouth', () => {
  for (const mode of ['shapes', 'bones']) {
    it(`adds the mouth inside the face, opens it with the jaw, and takes it all away again (${mode})`, () => {
      const { model, mesh } = skinnedModel()
      const original = mesh.geometry
      const verts = original.attributes.position.count
      const res = buildFaceRig(model, { markers: MARKERS, meshIndices: [0], mode, strength: 1, mouth: { mode: 'add' } })
      expect(res.mouthParts).toBe(4)
      expect(res.lipsOpened).toBe(true) // the sheet's lips were joined
      expect(mesh.geometry.attributes.position.count).toBeGreaterThan(verts)
      expect(model.meshes.length).toBe(5)
      expect(model.info.meshes.length).toBe(5)
      const byPart = Object.fromEntries(model.__faceRig.mouth.meshes.map((m) => [m.__faceRiggerMouth, m]))
      // placed where it was made: behind the face, round the mouth (the head's bind is turned, its rest is level)
      const lower = byPart.teethLower
      const upper = byPart.teethUpper
      const restLower = centre(model, lower)
      const restUpper = centre(model, upper)
      expect(Math.abs(restLower.x)).toBeLessThan(0.05)
      expect(restLower.y).toBeLessThan(M.mouthY)
      expect(restUpper.y).toBeGreaterThan(restLower.y)
      expect(restUpper.z).toBeLessThan(0.3)
      // the generated meshes are not offered as face meshes
      expect(faceMeshCandidates(model).filter((r) => r.generated).length).toBe(4)
      expect(faceMeshCandidates(model).filter((r) => r.generated && r.likely).length).toBe(0)
      // open the jaw: the lower teeth drop, the upper ones stay
      if (mode === 'shapes') {
        for (const m of model.meshes) {
          const k = m.morphTargetDictionary?.jawOpen
          if (k != null) m.morphTargetInfluences[k] = 1
        }
      } else {
        const q = faceRigBoneQuats(model, { jawOpen: 1 })
        for (const b of model.bones) if (q[b.name]) b.quaternion.fromArray(q[b.name])
      }
      expect(centre(model, lower).y).toBeLessThan(restLower.y - 0.05)
      expect(centre(model, upper).distanceTo(restUpper)).toBeLessThan(1e-4)
      removeFaceRig(model)
      expect(model.meshes).toEqual([mesh])
      expect(model.info.meshes.length).toBe(1)
      expect(mesh.geometry).toBe(original)
      expect(lower.parent).toBeNull()
    })
  }

  it('hides the model’s own mouth parts while replacing them, and shows them again after', () => {
    const { model } = skinnedModel({ ownTeeth: true })
    const teeth = model.meshes[1]
    recordOriginalMaterials(model)
    const res = buildFaceRig(model, { markers: MARKERS, meshIndices: [0, 1], mode: 'shapes', strength: 1, mouth: { mode: 'replace', openLips: false } })
    expect(res.mouthReplaced).toBe(1)
    expect(res.lipsOpened).toBe(false)
    expect(teeth.visible).toBe(false)
    expect(teeth.morphTargetDictionary?.jawOpen).toBeUndefined() // a hidden part is not rigged
    // re-applying the material look (project load, deleting a character) sets each part's visibility: still hidden
    applyMaterials(model, { mode: 'original' })
    expect(teeth.visible).toBe(false)
    removeFaceRig(model)
    expect(teeth.visible).toBe(true)
    applyMaterials(model, { mode: 'original' })
    expect(teeth.visible).toBe(true)
  })

  it('suggests what to do with the inside of the mouth from what the model has there', () => {
    const none = skinnedModel()
    expect(suggestMouthMode(none.model, { meshIndices: [0], markers: MARKERS }).mode).toBe('add')
    const own = skinnedModel({ ownTeeth: true })
    expect(suggestMouthMode(own.model, { meshIndices: [0, 1], markers: MARKERS }).mode).toBe('keep')
    own.model.meshes[1].material.transparent = true
    own.model.meshes[1].material.opacity = 0.4
    const see = suggestMouthMode(own.model, { meshIndices: [0, 1], markers: MARKERS })
    expect(see.mode).toBe('replace')
    expect(see.why).toMatch(/see-through/)
    // the same when the app draws it with a solid toon material of its own
    const teeth = own.model.meshes[1]
    own.model.materials = { originals: new Map([[teeth, teeth.material]]) }
    teeth.material = new THREE.MeshBasicMaterial()
    expect(suggestMouthMode(own.model, { meshIndices: [0, 1], markers: MARKERS }).mode).toBe('replace')
  })

  it('fits the mouth to the skin round the lips, whatever else in the face is bigger', () => {
    const near = { points: pointsOf(sheet()) }
    const helmet = new THREE.SphereGeometry(6, 200, 100)
    expect(skinRoundLips([{ points: pointsOf(helmet) }, near], MARKERS)).toEqual([near])
  })

  it('rebuilds the same mouth from a saved rig', () => {
    const { model } = skinnedModel()
    buildFaceRig(model, { markers: MARKERS, meshIndices: [0], mode: 'shapes', mouth: { mode: 'add', size: 1.3, colours: { teeth: '#ffeedd' } } })
    const saved = getFaceRigData(model)
    expect(saved.mouth.size).toBe(1.3)
    const before = model.__faceRig.mouth.meshes.map((m) => Array.from(m.geometry.attributes.position.array))
    removeFaceRig(model)
    expect(restoreFaceRig(model, saved)).toBeNull()
    const after = model.__faceRig.mouth.meshes.map((m) => Array.from(m.geometry.attributes.position.array))
    expect(after).toEqual(before)
    expect(model.__faceRig.mouth.meshes[1].material.color.getHexString()).toBe('ffeedd')
  })

  for (const mode of ['shapes', 'bones']) {
    it(`keeps the generated mouth in the character when Mesh mode wraps and unwraps its parts (${mode})`, () => {
      const { model, mesh } = skinnedModel()
      setMeshEditModel(model) // the parts wrapped in their pivots, as in the app
      buildFaceRig(model, { markers: MARKERS, meshIndices: [0], mode, strength: 1, mouth: { mode: 'add' } })
      const generated = model.__faceRig.mouth.meshes
      const inModel = (o) => {
        for (let p = o.parent; p; p = p.parent) if (p === model.root) return true
        return false
      }
      // where they show: the face's place
      const at = (m) => { m.updateWorldMatrix(true, false); return m.matrixWorld.clone() }
      mesh.updateWorldMatrix(true, false)
      for (const m of generated) {
        const e = at(m).elements
        mesh.matrixWorld.elements.forEach((v, k) => expect(e[k]).toBeCloseTo(v, 5))
      }
      // a character switch (or refresh): unwrapped, then wrapped again
      setMeshEditModel(model)
      clearMeshEditModel()
      setMeshEditModel(model)
      for (const m of generated) {
        expect(inModel(m)).toBe(true)
        expect(m.frustumCulled).toBe(false)
      }
      // taken away cleanly: no pivots left behind
      removeFaceRig(model)
      let left = 0
      model.root.traverse((o) => { if (/Face Rigger/.test(o.name)) left++ })
      expect(left).toBe(0)
      clearMeshEditModel()
    })
  }

  it("hides the face mesh's own mouth inside (modelled in the same mesh as the skin) when replacing, and puts it back", () => {
    const skinG = sheet()
    const teethG = new THREE.BoxGeometry(0.4, 0.1, 0.1, 2, 1, 1).translate(0, -0.36, 0.15)
    const n0 = skinG.attributes.position.count
    const g = new THREE.BufferGeometry()
    g.setAttribute('position', new THREE.Float32BufferAttribute([...skinG.attributes.position.array, ...teethG.attributes.position.array], 3))
    g.setIndex([...skinG.index.array, ...teethG.index.array.map((i) => i + n0)])
    const skinTris = skinG.index.count / 3
    const mesh = new THREE.Mesh(g, new THREE.MeshStandardMaterial({ name: 'Skin' }))
    mesh.name = 'Face'
    const root = new THREE.Group()
    root.add(mesh)
    root.updateMatrixWorld(true)
    const model = { root, meshes: [mesh], bones: [], skinnedMeshes: [], info: { meshes: [{ uuid: mesh.uuid, name: mesh.name }] } }
    // added: the model's own teeth stay
    buildFaceRig(model, { markers: MARKERS, meshIndices: [0], mode: 'shapes', mouth: { mode: 'add', openLips: false } })
    expect(mesh.geometry.index.count / 3).toBe(g.index.count / 3)
    // replaced: they are left out of the face mesh, the skin is all still there
    buildFaceRig(model, { markers: MARKERS, meshIndices: [0], mode: 'shapes', mouth: { mode: 'replace', openLips: false } })
    expect(mesh.geometry).not.toBe(g)
    expect(mesh.geometry.index.count / 3).toBe(skinTris)
    expect(mesh.geometry.attributes.position.count).toBe(g.attributes.position.count) // the shape keys still line up
    // taken away: the mesh's own geometry again
    removeFaceRig(model)
    expect(mesh.geometry).toBe(g)
  })
})
