import { Vector3 } from 'three'
import { buildGarments, isGameZone, zoneInOutfit } from './gameCloth.js'
import { outfitsOfMeshes, readOutfitTag } from './outfits.js'
import { plainMeta } from './unityPackage.js'
import clothScript from './unity/AnimareCloth.cs?raw'
import clothCompute from './unity/AnimareCloth.compute?raw'
import dataScript from './unity/AnimareClothData.cs?raw'
import outfitScript from './unity/AnimareOutfits.cs?raw'
import setupScript from './unity/AnimareSetup.cs?raw'

// ---------------------------------------------------------------------------
// "Add physics setup" of the Unity export: what a character needs in Unity to move as it does here.
//
// Game cloth (gameCloth.js) is worked out once from the model: which guides there are, what hangs from what, and which
// guides each vertex follows. All of that is written to <name>_setup.json beside the .fbx. The scripts in ./unity go
// into the package too:
//   AnimareCloth      the same steps as gameCloth.js, run by Unity's job system. CHANGE BOTH TOGETHER.
//                     AnimareCloth.compute moves the vertices on the graphics card: doing that on the processor and
//                     sending the meshes over every frame is what made it slow.
//   AnimareOutfits    puts on one outfit at a time (outfits.js)
//   AnimareSetup      (editor) turns the .json and the .fbx into a prefab when the package is imported
//
// It is built on the clean copy that becomes the .fbx (exportRig.js): one unit is a metre, and every vertex is where the
// file has it. An FBX does not keep the order of the vertices, so they are found again in Unity by place and UV.
// ---------------------------------------------------------------------------

export const SETUP_VERSION = 1
const IDENTITY = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]

function base64(array) {
  const bytes = new Uint8Array(array.buffer, array.byteOffset, array.byteLength)
  let text = ''
  for (let i = 0; i < bytes.length; i += 0x8000) text += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000))
  return btoa(text)
}
const floats = (list) => base64(Float32Array.from(list))
const ints = (list) => base64(Int32Array.from(list))

// What gameCloth.js needs to know of a part, for one that is not on screen.
function entryOf(mesh, root) {
  const geo = mesh.geometry
  const at = geo.getAttribute('position')
  const bv = new Float32Array(at.count * 3)
  for (let v = 0; v < at.count; v++) { bv[3 * v] = at.getX(v); bv[3 * v + 1] = at.getY(v); bv[3 * v + 2] = at.getZ(v) }
  return { mesh, geo, root, index: geo.index || null, nVerts: at.count, skinned: true, bv, rest: bv, mw: Float32Array.from(IDENTITY), unit: 1 }
}

// Every part needs a name of its own: that is how it is found again in Unity.
function nameApart(root, parts) {
  const taken = new Set()
  root.traverse((n) => { if (!parts.includes(n)) taken.add(n.name.toLowerCase()) })
  for (const mesh of parts) {
    const base = mesh.name || 'Part'
    let name = base
    for (let i = 2; taken.has(name.toLowerCase()); i++) name = `${base}_${i}`
    taken.add(name.toLowerCase())
    mesh.name = name
  }
}

// Where a bone is in the pose the parts were made in.
function restPlace(bone, used) {
  for (const { copy } of used) {
    const i = copy.skeleton ? copy.skeleton.bones.indexOf(bone) : -1
    if (i >= 0) return new Vector3().setFromMatrixPosition(copy.skeleton.boneInverses[i].clone().invert()).toArray()
  }
  return [0, 0, 0]
}

const materialInfo = (m) => ({
  opacity: m?.opacity ?? 1,
  transparent: !!m?.transparent,
  cutoff: m?.alphaTest || 0,
  doubleSided: m?.side === 2,
  smoothness: 1 - (m?.roughness ?? 1),
  metallic: m?.metalness ?? 0,
})

function garmentData(z, bones) {
  const c = z.cfg
  const start = [0]
  const bone = []
  const weight = []
  for (const s of z.source) {
    for (const [o, w] of s.bones) { bone.push(bones.index(s.entry.mesh.skeleton.bones[o / 16])); weight.push(w) }
    start.push(bone.length)
  }
  return {
    name: c.name || c.preset || 'Cloth',
    outfits: [],
    amount: c.amount ?? 1, stiffness: c.stiffness ?? 0.55, drag: c.drag ?? 0.4, gravity: c.gravity ?? 1, carry: c.carry ?? 0.7,
    range: c.range ?? 0.05, together: c.together ?? 0.4, turn: c.turn ?? 0.6, locks: z.vary ? c.locks ?? 0 : 0,
    unit: z.unit,
    up: z.up.toArray(),
    count: z.G,
    near: z.near,
    at: floats(z.source.flatMap((s) => s.at)),
    boneStart: ints(start), bone: ints(bone), boneWeight: floats(weight),
    order: ints(z.order), parent: ints(z.parent), held: ints(z.held), region: ints(z.region), neighbours: ints(z.nbr),
    limit: floats(z.lim), vary: floats(z.vary || []), wall: floats(z.wall),
    hits: floats(z.hits), hitStart: ints(z.hitAt),
    limbs: z.body.segments.map((s) => ({
      from: bones.index(s.from), to: s.tip ? -1 : bones.index(s.to), tip: s.b.toArray(), region: s.region,
    })),
    parts: z.parts.filter((p) => p.verts.length).map((p) => {
      const uv = p.entry.geo.getAttribute('uv')
      return {
        mesh: p.entry.mesh.name,
        at: floats(p.at),
        uv: uv ? floats(Array.from(p.verts).flatMap((v) => [uv.getX(v), 1 - uv.getY(v)])) : '',
        count: ints(p.count), guide: ints(Array.from(p.gi, (o) => o / 12)), weight: floats(p.gw),
      }
    }),
  }
}

// built: the clean copy (buildCleanRig) that is about to be written; it gets every outfit's parts showing.
// meshes / overrides: the live character's parts and their settings. → the setup, as an object for the .json
export function buildUnitySetup(built, meshes, overrides, { cloth = true } = {}) {
  const pairs = meshes.map((live) => ({ live, copy: built.map.get(live), tag: readOutfitTag(live) })).filter((p) => p.copy)
  const worn = [...outfitsOfMeshes(meshes, overrides).values()][0]?.worn ?? null
  const shown = (mesh) => { for (let o = mesh; o && o !== built.root; o = o.parent) if (!o.visible) return false; return true }
  for (const { live, copy, tag } of pairs) {
    if (!tag.outfits || live.userData.faceRigHidden) continue
    for (let o = copy; o && o !== built.root; o = o.parent) o.visible = true
  }
  const used = pairs.filter((p) => shown(p.copy))
  nameApart(built.root, used.map((p) => p.copy))

  const boneList = []
  const bones = { index: (b) => { let i = boneList.indexOf(b); if (i < 0) i = boneList.push(b) - 1; return i } }
  const outfits = [...new Set(used.flatMap((p) => p.tag.outfits || []))]
  const garments = []
  const seen = new Map()
  if (cloth) {
    const entries = new Map()
    const entry = (mesh) => entries.get(mesh) || entries.set(mesh, entryOf(mesh, built.root)).get(mesh)
    for (const outfit of outfits.length ? outfits : [null]) {
      const on = used.filter((p) => !p.tag.outfits || p.tag.outfits.includes(outfit))
      const wanted = []
      for (const { live, copy } of on) {
        if (!copy.isSkinnedMesh || !copy.geometry.getAttribute('skinIndex')) continue
        for (const zone of overrides[live.uuid]?.softZones || []) {
          if (!isGameZone(zone)) continue
          const { outfits: _, ...cfg } = zoneInOutfit(zone, outfit)
          if (cfg.enabled !== false) wanted.push({ entry: entry(copy), cfg })
        }
      }
      const names = new Map(outfits.length ? on.map((p) => [p.copy.uuid, { names: p.tag.outfits || null, worn: outfit }]) : [])
      for (const z of buildGarments(wanted, on.map((p) => p.copy), names)) {
        // the same garment in two outfits is written once
        const same = JSON.stringify([z.key, z.built, z.parts[0].cfg])
        let data = seen.get(same)
        if (!data) {
          data = garmentData(z, bones)
          if (!data.parts.length) continue
          seen.set(same, data)
          garments.push(data)
        }
        if (outfit != null) data.outfits.push(outfit)
      }
    }
  }
  for (const g of garments) if (g.outfits.length === outfits.length) g.outfits = []
  return {
    version: SETUP_VERSION,
    outfits,
    worn: worn ?? outfits[0] ?? '',
    bones: boneList.map((b) => b.name),
    boneAt: floats(boneList.flatMap((b) => restPlace(b, used))), // how Unity finds which way its axes are mirrored
    parts: used.map(({ copy, tag }) => ({ mesh: copy.name, outfits: tag.outfits || [], materials: [copy.material].flat().map(materialInfo) })),
    garments,
  }
}

// → what the message after exporting says about it
export function describeSetup({ name, setup }) {
  const guides = setup.garments.length
  const cloth = guides ? `${guides} moving piece${guides === 1 ? '' : 's'} of cloth and hair` : 'no moving cloth or hair (add Game cloth in Animare first)'
  return `${name}: ${cloth}${setup.outfits.length > 1 ? `, ${setup.outfits.length} outfits` : ''}.`
}

const SCRIPTS = 'Assets/Animare/Scripts'
const RUNTIME = {
  name: 'Animare.Runtime', rootNamespace: '', references: ['Unity.Burst'], autoReferenced: true,
  versionDefines: [{ name: 'com.unity.burst', expression: '1.0.0', define: 'ANIMARE_BURST' }],
}
const EDITOR = { name: 'Animare.Editor', rootNamespace: '', references: ['Animare.Runtime'], includePlatforms: ['Editor'], autoReferenced: true }

// models: [{ name, fbx, setup }] → package files. The scripts have one fixed place, shared by every export.
export function setupFiles(folder, models) {
  const enc = new TextEncoder()
  const file = (path, text) => ({ path, data: enc.encode(text), meta: plainMeta })
  return [
    file(`${SCRIPTS}/Animare.Runtime.asmdef`, JSON.stringify(RUNTIME, null, 2)),
    file(`${SCRIPTS}/AnimareCloth.cs`, clothScript),
    file(`${SCRIPTS}/AnimareCloth.compute`, clothCompute),
    file(`${SCRIPTS}/AnimareClothData.cs`, dataScript),
    file(`${SCRIPTS}/AnimareOutfits.cs`, outfitScript),
    file(`${SCRIPTS}/Editor/Animare.Editor.asmdef`, JSON.stringify(EDITOR, null, 2)),
    file(`${SCRIPTS}/Editor/AnimareSetup.cs`, setupScript),
    ...models.map(({ name, fbx, setup }) => file(`${folder}/${name}_setup.json`, JSON.stringify({ kind: 'animare-setup', name, model: fbx, ...setup }))),
  ]
}
