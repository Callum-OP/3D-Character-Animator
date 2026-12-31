import { crc32 } from './zipStore.js'
import { classifyBone } from './bvh.js'

// ---------------------------------------------------------------------------
// Writing a .unitypackage: double-click it (or Assets > Import Package) and the models arrive in the project with
// their import settings already made.
//
// The format is a gzipped tar with one folder per asset, named by the asset's GUID:
//     <guid>/asset        the file itself (absent for a folder)
//     <guid>/asset.meta   its import settings, as Unity's YAML
//     <guid>/pathname     where it goes in the project ("Assets/…")
// Unity fills in every setting a .meta leaves out, so only the ones that matter are written.
// ---------------------------------------------------------------------------

// The same path always gets the same GUID: importing a newer export of the same thing UPDATES the assets in the
// project (scenes keep their references) instead of adding copies.
export function assetGuid(path) {
  const enc = new TextEncoder()
  let out = ''
  for (let i = 0; i < 4; i++) out += crc32(enc.encode(`animare:${i}:${path.toLowerCase()}:${i * 7919}`)).toString(16).padStart(8, '0')
  return out
}

const yamlString = (s) => JSON.stringify(String(s)) // a double-quoted YAML string is a JSON string

function folderMeta(guid) {
  return `fileFormatVersion: 2\nguid: ${guid}\nfolderAsset: yes\nDefaultImporter:\n  externalObjects: {}\n  userData: \n  assetBundleName: \n  assetBundleVariant: \n`
}

export function textureMeta(guid, { normalMap = false } = {}) {
  return `fileFormatVersion: 2
guid: ${guid}
TextureImporter:
  externalObjects: {}
  serializedVersion: 7
  mipmaps:
    mipMapMode: 0
    enableMipMap: 1
    sRGBTexture: ${normalMap ? 0 : 1}
  bumpmap:
    convertToNormalMap: 0
  maxTextureSize: 4096
  nPOTScale: 1
  alphaUsage: 1
  alphaIsTransparency: ${normalMap ? 0 : 1}
  textureType: ${normalMap ? 1 : 0}
  textureShape: 1
  userData: 
  assetBundleName: 
  assetBundleVariant: 
`
}

// Any other file (a script, a text file) with Unity's own defaults.
export const plainMeta = (guid) => `fileFormatVersion: 2\nguid: ${guid}\n`

// clips: [{ name, firstFrame, lastFrame, loop }] — ranges of the file's single take.
// bakeAxisConversion stays off: with it, a model that faces the viewer here has its back to Unity's forward (+Z).
// readable: scripts may read the mesh (Unity keeps a second copy of it in memory then).
export function modelMeta(guid, { clips = [], rig = 'none', takeName = 'Take 001', readable = false } = {}) {
  const animationType = { none: 0, generic: 2, humanoid: 3 }[rig] ?? 0
  const clipYaml = clips.map((c) => `    - serializedVersion: 16
      name: ${yamlString(c.name)}
      takeName: ${yamlString(takeName)}
      internalID: 0
      firstFrame: ${c.firstFrame}
      lastFrame: ${c.lastFrame}
      wrapMode: 0
      orientationOffsetY: 0
      level: 0
      cycleOffset: 0
      loop: 0
      hasAdditiveReferencePose: 0
      loopTime: ${c.loop ? 1 : 0}
      loopBlend: 0
      loopBlendOrientation: 0
      loopBlendPositionY: 1
      loopBlendPositionXZ: 0
      keepOriginalOrientation: 1
      keepOriginalPositionY: 1
      keepOriginalPositionXZ: 1
      heightFromFeet: 0
      mirror: 0
      bodyMask: 01000000010000000100000001000000010000000100000001000000010000000100000001000000010000000100000001000000
      curves: []
      events: []
      transformMask: []
      maskType: 3
      maskSource: {instanceID: 0}
      additiveReferencePoseFrame: 0
`).join('')
  return `fileFormatVersion: 2
guid: ${guid}
ModelImporter:
  serializedVersion: 22200
  internalIDToNameTable: []
  externalObjects: {}
  materials:
    materialImportMode: 2
    materialName: 0
    materialSearch: 1
    materialLocation: 1
  animations:
    legacyGenerateAnimations: 4
    bakeSimulation: 0
    resampleCurves: 1
    animationCompression: 1
    animationRotationError: 0.5
    animationPositionError: 0.5
    animationScaleError: 0.5
    animationWrapMode: 0
    clipAnimations:${clips.length ? `\n${clipYaml}` : ' []\n'}    isReadable: ${readable ? 1 : 0}
  meshes:
    globalScale: 1
    importVisibility: 1
    importBlendShapes: 1
    importCameras: 0
    importLights: 0
    useFileUnits: 1
    useFileScale: 1
    bakeAxisConversion: 0
    weldVertices: 1
  tangentSpace:
    normalSmoothAngle: 60
    normalImportMode: 0
    tangentImportMode: 3
    blendShapeNormalImportMode: 1
  importAnimation: ${clips.length ? 1 : 0}
  animationType: ${animationType}
  avatarSetup: ${animationType === 0 ? 0 : 1}
  autoGenerateAvatarMappingIfUnspecified: 1
  userData: 
  assetBundleName: 
  assetBundleVariant: 
`
}

// Unity's Humanoid rig needs all of these; anything less must be Generic or the import reports an error.
const HUMANOID_REQUIRED = ['hips', 'spine', 'head', ...['upperArm', 'lowerArm', 'hand', 'upperLeg', 'lowerLeg', 'foot'].flatMap((s) => [`${s}.L`, `${s}.R`])]
export function looksHumanoid(boneNames) {
  const found = new Set((boneNames || []).map((n) => classifyBone(n)))
  if (found.has('chest')) found.add('spine')
  return HUMANOID_REQUIRED.every((slot) => found.has(slot))
}

// Clip names as Unity should show them: no "Armature|" prefix, nothing a file name can't hold, no repeats.
export function unityClipNames(names) {
  const taken = new Set()
  return names.map((raw) => {
    // eslint-disable-next-line no-control-regex
    const base = String(raw || '').split('|').pop().replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_').trim() || 'Animation'
    let name = base
    for (let i = 2; taken.has(name.toLowerCase()); i++) name = `${base} ${i}`
    taken.add(name.toLowerCase())
    return name
  })
}

// files: [{ path: 'Assets/…', data: Uint8Array, meta: (guid) => string }]. Folders are added for you.
// → [{ name, data }] in tar order (separate from the tar itself so it can be tested).
export function packageEntries(files) {
  const enc = new TextEncoder()
  const out = []
  const folders = new Set()
  const add = (path, data, meta) => {
    const guid = assetGuid(path)
    out.push({ name: `${guid}/`, data: null })
    if (data) out.push({ name: `${guid}/asset`, data })
    out.push({ name: `${guid}/asset.meta`, data: enc.encode(meta(guid)) })
    out.push({ name: `${guid}/pathname`, data: enc.encode(path) })
  }
  for (const f of files) {
    const parts = f.path.split('/')
    for (let i = 2; i < parts.length; i++) {
      const dir = parts.slice(0, i).join('/')
      if (!folders.has(dir)) {
        folders.add(dir)
        add(dir, null, folderMeta)
      }
    }
    add(f.path, f.data, f.meta)
  }
  return out
}

export function buildTar(entries, mtime = Math.floor(Date.now() / 1000)) {
  const enc = new TextEncoder()
  const parts = []
  for (const { name, data } of entries) {
    const size = data ? data.length : 0
    const head = new Uint8Array(512)
    const put = (at, text) => head.set(enc.encode(text), at)
    const octal = (at, len, n) => put(at, n.toString(8).padStart(len - 1, '0') + '\0')
    put(0, name)
    octal(100, 8, data ? 0o644 : 0o755)
    octal(108, 8, 0)
    octal(116, 8, 0)
    octal(124, 12, size)
    octal(136, 12, mtime)
    put(148, '        ') // the checksum counts its own field as spaces
    put(156, data ? '0' : '5')
    put(257, 'ustar\0' + '00')
    octal(148, 7, head.reduce((n, b) => n + b, 0))
    head[155] = 32
    parts.push(head)
    if (size) {
      parts.push(data)
      if (size % 512) parts.push(new Uint8Array(512 - (size % 512)))
    }
  }
  parts.push(new Uint8Array(1024))
  return new Blob(parts)
}

export async function buildUnityPackage(files) {
  const packed = buildTar(packageEntries(files)).stream().pipeThrough(new CompressionStream('gzip'))
  return new Blob([await new Response(packed).arrayBuffer()], { type: 'application/gzip' })
}
