import { useStore } from '../store.js'
import { getMeshByUuid, setMeshVisibilities } from './meshedit.js'
import { isClothEnabled } from './clothmod.js'

// ---------------------------------------------------------------------------
// Outfits: named sets of clothing parts on one character, worn one at a time.
//
// They come from a .blend's outfit collections (see electron/BLENDER.md). The converter notes on each piece's
// node which outfits it is in, and whether it was hidden there. A part in no outfit (body, hair) always stays.
// ---------------------------------------------------------------------------

// Read the converter's notes for a freshly loaded mesh → { outfits, hidden } (empty when it is in none).
// A mesh with several materials loads as a group of meshes, and then the note is on the group.
export function readOutfitTag(mesh) {
  // Mesh mode puts a pivot of its own between a part and its group: look past it.
  const parent = mesh.parent?.userData.meshEditPivot ? mesh.parent.parent : mesh.parent
  const node = mesh.userData.animareOutfits ? mesh : !parent?.isMesh ? parent : null
  const names = node?.userData.animareOutfits
  if (!Array.isArray(names)) return {}
  const outfits = names.filter((n) => typeof n === 'string' && n)
  if (!outfits.length) return {}
  return node.userData.animareHidden === true ? { outfits, hidden: true } : { outfits }
}

// "Hidden" is only how the file starts out. Left on the nodes it would be written into exports, and an
// exported outfit would come back invisible.
export function clearHiddenTags(root) {
  root.traverse((node) => {
    delete node.userData.animareHidden
  })
}

// The meshOverrides a model starts with: the outfits that are not worn are hidden.
export function initialMeshOverrides(parts) {
  const overrides = {}
  for (const part of parts || []) if (part.hidden) overrides[part.uuid] = { outline: true, shading: 'full', visible: false }
  return overrides
}

// parts: [{ uuid, outfits? }] → [{ name, uuids, worn }] in the order they appear.
export function listOutfits(parts, meshOverrides) {
  const byName = new Map()
  for (const part of parts || []) {
    for (const name of part.outfits || []) {
      if (!byName.has(name)) byName.set(name, [])
      byName.get(name).push(part.uuid)
    }
  }
  const shown = (uuid) => meshOverrides[uuid]?.visible !== false
  const list = [...byName].map(([name, uuids]) => ({ name, uuids, worn: uuids.some(shown) }))
  // A piece shared by two outfits shows with either: an outfit is only worn through it when nothing else explains it.
  for (const outfit of list) {
    if (!outfit.worn) continue
    const others = new Set(list.filter((o) => o !== outfit && o.uuids.every(shown)).flatMap((o) => o.uuids))
    if (!outfit.uuids.every(shown) && outfit.uuids.filter(shown).every((uuid) => others.has(uuid))) outfit.worn = false
  }
  return list
}

// The one outfit a model has on, or null (none, or several at once).
export function wornOutfit(parts, meshOverrides) {
  const worn = listOutfits(parts, meshOverrides).filter((o) => o.worn)
  return worn.length === 1 ? worn[0].name : null
}

// What the cloth needs to know about one model's outfits: uuid → { names, worn }, for a model that has any.
// names: the outfits a part is in (null: it is in none, so it stays on with all of them).
export function outfitsOfMeshes(meshes, meshOverrides) {
  const parts = (meshes || []).map((mesh) => ({ uuid: mesh.uuid, ...readOutfitTag(mesh) }))
  if (!parts.some((part) => part.outfits)) return new Map()
  const worn = wornOutfit(parts, meshOverrides || {})
  return new Map(parts.map((part) => [part.uuid, { names: part.outfits || null, worn }]))
}

// Put on one outfit and take off the others (name null: take them all off). One undo step.
export function wearOutfit(parts, name) {
  const { meshOverrides, setMeshesVisibility } = useStore.getState()
  const changes = []
  for (const { uuid, outfits } of parts) {
    if (!outfits?.length) continue
    // Parts the app itself is hiding aren't ours to switch (same rule as isolate.js).
    if (getMeshByUuid(uuid)?.userData.faceRigHidden || isClothEnabled(uuid)) continue
    const visible = outfits.includes(name)
    if ((meshOverrides[uuid]?.visible !== false) !== visible) changes.push({ uuid, visible })
  }
  if (!changes.length) return
  setMeshVisibilities(changes)
  setMeshesVisibility(changes)
}
