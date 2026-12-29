import { useStore } from '../store.js'
import { recordOverrideEdit } from './materialHistory.js'
import { refreshSoftCloth } from './scene.js'
import { newZoneId } from './softcloth.js'
import { isClothEnabled } from './clothmod.js'
import { isGameZone, makeGameZone, planGameCloth } from './gameCloth.js'

// Adding, changing and removing Game cloth (see gameCloth.js). Each call is one undo step.

const zonesOf = (uuid) => useStore.getState().meshOverrides[uuid]?.softZones || []
export const gameZoneOf = (uuid) => zonesOf(uuid).find(isGameZone) || null

// updates: { uuid: zones }
function commit(updates, discrete = true) {
  const uuids = Object.keys(updates)
  if (!uuids.length) return 0
  recordOverrideEdit(uuids, () => uuids.forEach((uuid) => useStore.getState().setMeshSoftZones(uuid, updates[uuid])), null, { discrete })
  refreshSoftCloth()
  return uuids.length
}

const withGame = (uuid, zone) => [...zonesOf(uuid).filter((z) => !isGameZone(z)), zone]

// Every piece of clothing and hair the character has, by the names of its parts. Hidden outfits are set up too,
// so they are ready when they are worn. Parts that already have Game cloth keep their settings.
export function dressCharacter(model) {
  const { meshOverrides } = useStore.getState()
  const shown = (mesh) => meshOverrides[mesh.uuid]?.visible !== false
  const plan = planGameCloth(model?.meshes, { visible: shown, labelOf: (mesh) => meshOverrides[mesh.uuid]?.name || '' })
  const updates = {}
  const groups = new Set()
  for (const { mesh, preset, group } of plan) {
    if (gameZoneOf(mesh.uuid) || isClothEnabled(mesh.uuid)) continue
    updates[mesh.uuid] = withGame(mesh.uuid, makeGameZone(preset, group, newZoneId()))
    groups.add(group)
  }
  commit(updates)
  return { found: plan.length, added: groups.size }
}

export function undressCharacter(model) {
  const updates = {}
  for (const mesh of model?.meshes || []) if (gameZoneOf(mesh.uuid)) updates[mesh.uuid] = zonesOf(mesh.uuid).filter((z) => !isGameZone(z))
  return commit(updates)
}

// Put one garment on the given parts: they share their guides and move as one.
export function addGameCloth(meshes, preset, areas = null) {
  const group = newZoneId()
  const updates = {}
  for (const mesh of meshes) updates[mesh.uuid] = withGame(mesh.uuid, makeGameZone(preset, group, newZoneId(), areas?.[mesh.uuid]))
  return commit(updates)
}

// Change a garment on every part it is made of. siblings: the parts of the same character or prop.
export function updateGarment(siblings, group, patch, discrete = false) {
  const updates = {}
  for (const mesh of siblings) {
    if (!zonesOf(mesh.uuid).some((z) => isGameZone(z) && z.group === group)) continue
    updates[mesh.uuid] = zonesOf(mesh.uuid).map((z) => (isGameZone(z) && z.group === group ? { ...z, ...patch } : z))
  }
  return commit(updates, discrete)
}

export function removeGarment(siblings, group) {
  const updates = {}
  for (const mesh of siblings) {
    const zones = zonesOf(mesh.uuid)
    if (zones.some((z) => isGameZone(z) && z.group === group)) updates[mesh.uuid] = zones.filter((z) => !(isGameZone(z) && z.group === group))
  }
  return commit(updates)
}
