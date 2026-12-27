import { useStore } from '../store.js'
import { getObjectMeshesInfo } from './objects.js'
import { setActiveCharacter } from './scene.js'
import { listOutfits, wearOutfit } from './outfits.js'

// The "Outfit" entry of the right-click menus (viewport, Objects list, Parts list) and the Objects panel's
// dropdown. A target is the shape the menus use: { kind: 'objects', ids } or { kind: 'meshes', uuids }.

// The one model a target is about → { characterId, parts, overrides }, or null (several models, an image, a light…).
export function outfitModel(target, state = useStore.getState()) {
  if (target?.kind === 'objects') {
    if (target.ids.length !== 1) return null
    const id = target.ids[0]
    if (state.sceneObjects.find((o) => o.id === id)?.isCharacter) {
      const character = id === state.activeCharacterId ? state : state.characters?.[id]
      return { characterId: id, parts: character?.modelInfo?.meshes || [], overrides: character?.meshOverrides || {} }
    }
    const prop = getObjectMeshesInfo().find((g) => g.objectId === id)
    return prop ? { characterId: null, parts: prop.parts, overrides: state.meshOverrides } : null
  }
  if (target?.kind !== 'meshes') return null
  // Only the active character's parts and props' parts can be picked in Mesh mode.
  const models = [
    { characterId: state.activeCharacterId, parts: state.modelInfo?.meshes || [] },
    ...getObjectMeshesInfo().map((g) => ({ characterId: null, parts: g.parts })),
  ]
  const model = models.find(({ parts }) => target.uuids.every((uuid) => parts.some((p) => p.uuid === uuid)))
  return model ? { ...model, overrides: state.meshOverrides } : null
}

// The menu entry (a flyout, the worn outfit ticked) as a list: empty when the target has no outfits.
export function outfitItems(target, state = useStore.getState()) {
  const model = outfitModel(target, state)
  const outfits = model ? listOutfits(model.parts, model.overrides) : []
  if (!outfits.length) return []
  const worn = outfits.filter((o) => o.worn)
  return [{
    label: 'Outfit',
    value: worn.length > 1 ? 'Several' : worn[0]?.name || 'None',
    hint: 'Put on one of the outfits this model came with; the others are hidden',
    children: [
      ...outfits.map((o) => ({ id: 'outfit:' + o.name, label: o.name, checked: o.worn })),
      { separator: true },
      { id: 'outfit:', label: 'None', checked: !worn.length },
    ],
  }]
}

// Change the target's outfit (name null: none).
export function wearOutfitOn(target, name) {
  const model = outfitModel(target)
  if (!model) return
  // Parts can only be switched on the character being edited, so make it that one (as clicking it in the view does).
  if (model.characterId != null && model.characterId !== useStore.getState().activeCharacterId) setActiveCharacter(model.characterId)
  wearOutfit(model.parts, name)
}

// Runs an entry from outfitItems. Returns true when `id` was one of them.
export function runOutfitItem(id, target) {
  if (!id.startsWith('outfit:')) return false
  wearOutfitOn(target, id.slice(7) || null)
  return true
}
