import { useStore } from '../store.js'
import { getObjectAncestorIds, getObjectMeshesInfo, setObjectVisibilities } from './objects.js'
import { getMeshByUuid, setMeshVisibilities } from './meshedit.js'
import { isClothEnabled } from './clothmod.js'

// ---------------------------------------------------------------------------
// "Hide everything else": leave only the selection showing. Used again, it brings the rest back.
//
// Object mode works on whole characters / props / images, Mesh mode on the other parts of the same model(s).
// Lights and cameras are left alone: hiding the lights would leave the selection in the dark.
// A target is the same shape the right-click menu uses: { kind: 'objects', ids } or { kind: 'meshes', uuids }.
// ---------------------------------------------------------------------------

// What the selection is right now, or null when there is nothing to isolate.
export function isolateTarget(state = useStore.getState()) {
  if (state.mode === 'mesh') {
    if (!state.selectedMeshUuid) return null
    const group = state.selectedMeshUuids || []
    return { kind: 'meshes', uuids: group.length > 1 ? group : [state.selectedMeshUuid] }
  }
  if (state.mode === 'object' && state.selectedObjectId != null) {
    const group = state.selectedObjectIds || []
    return { kind: 'objects', ids: group.length > 1 ? group : [state.selectedObjectId] }
  }
  return null
}

function objectPlan(ids, state) {
  const chosen = new Set(ids)
  // Hiding what the selection is attached to (the hero holding the sword) would hide the selection as well.
  const carriers = new Set(ids.flatMap((id) => getObjectAncestorIds(id)).filter((id) => !chosen.has(id)))
  const keep = state.sceneObjects.filter((o) => chosen.has(o.id) || carriers.has(o.id))
  return {
    keep: keep.map((o) => o.id),
    others: state.sceneObjects.filter((o) => !chosen.has(o.id) && !carriers.has(o.id)).map((o) => o.id),
    carriers: keep.filter((o) => carriers.has(o.id)).map((o) => o.name),
    isHidden: (id) => state.sceneObjects.find((o) => o.id === id)?.visible === false,
  }
}

function partPlan(uuids, state) {
  const chosen = new Set(uuids)
  const models = [state.modelInfo?.meshes || [], ...getObjectMeshesInfo().map((g) => g.parts)]
  // Parts the app itself is hiding (a mouth the Face Rigger replaced, a part drawn by the cloth preview) aren't ours to switch.
  const switchable = (uuid) => !getMeshByUuid(uuid)?.userData.faceRigHidden && !isClothEnabled(uuid)
  return {
    keep: uuids.filter(switchable),
    others: models
      .filter((parts) => parts.some((p) => chosen.has(p.uuid)))
      .flatMap((parts) => parts.map((p) => p.uuid))
      .filter((uuid) => !chosen.has(uuid) && switchable(uuid)),
    carriers: [],
    isHidden: (uuid) => state.meshOverrides[uuid]?.visible === false,
  }
}

function planFor(target, state) {
  const plan = target?.kind === 'objects' ? objectPlan(target.ids, state) : target?.kind === 'meshes' ? partPlan(target.uuids, state) : null
  if (!plan || !plan.others.length) return null
  // Already alone on screen → the next use shows the rest again.
  const isolated = plan.others.every(plan.isHidden) && !plan.keep.some(plan.isHidden)
  return { ...plan, isolated }
}

// The menu entry / button for a target: { id, label, shortcut, hint }, or null when there is nothing else to hide.
export function isolateItem(target, state = useStore.getState()) {
  const plan = planFor(target, state)
  if (!plan) return null
  const what = target.kind === 'meshes' ? 'other parts' : 'everything else'
  return {
    id: 'isolate',
    label: `${plan.isolated ? 'Show' : 'Hide'} ${what}`,
    shortcut: 'Shift+H',
    hint: target.kind === 'meshes'
      ? 'Leave only the selected part(s) of this model showing. Use it again to show the rest'
      : 'Leave only the selection showing (lights stay on). Use it again to show the rest',
  }
}

// Hide everything but the target, or show it all again. One undo step.
export function toggleIsolate(target = isolateTarget(), state = useStore.getState()) {
  const plan = planFor(target, state)
  if (!plan) return null
  const visible = plan.isolated
  const changes = [
    ...plan.others.map((id) => ({ id, visible })),
    ...plan.keep.map((id) => ({ id, visible: true })),
  ].filter(({ id, visible: next }) => plan.isHidden(id) === next)
  if (target.kind === 'meshes') {
    setMeshVisibilities(changes.map(({ id, visible: next }) => ({ uuid: id, visible: next })))
    state.setMeshesVisibility(changes.map(({ id, visible: next }) => ({ uuid: id, visible: next })))
  } else {
    setObjectVisibilities(changes)
    state.setObjectsVisibility(changes)
    if (!visible && plan.carriers.length) {
      state.setLoadNotice(`${plan.carriers.join(', ')} stayed visible because the selection is attached to it.`)
    }
  }
  return { visible }
}
