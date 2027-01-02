import * as THREE from 'three'
import { installFastSkinnedRaycast, prepareSkinnedRaycast } from './skinnedRaycast.js'
import { CombinedTransform } from './combinedTransform.js'
import { markHistoryAction, pushUndoBatch, registerUndoHistory } from './undoHistory.js'
import { poseToJSON, validatePose } from './poses.js'
import { classifyBone, detectSide, buildSlotFallbackMap } from './bvh.js'
import { mirrorBodyBones } from './mirrorBodyRegion.js'
import { solveTwoBone } from './ikpins.js'
import { followFlattener } from './flattener.js'
import { addFlattenerUniforms } from './flattenerShader.js'
import { showMarquee, hideMarquee, pointInRect } from './marquee.js'
import {
  setLimitsModel,
  clearLimitsModel,
  clampBoneLocal,
  clampQuaternionForBone,
} from './limits.js'

// ---------------------------------------------------------------------------
// Bone posing
//
// - A TransformControls gizmo attaches to the selected bone. Rotate mode is
//   plain FK: rotating a bone deforms the SkinnedMesh via the skeleton.
//   Translate mode is normally a small CCD IK solver (see solveIk): the gizmo actually
//   drags an invisible proxy target, and the selected bone's ancestor chain
//   (elbow/shoulder, knee/hip…) swings each frame to bring the bone to it,
//   naturally capped by the chain's reach and each joint's own limb limits.
//   The unlocked hip moves while torso and limb IK preserve the pose's extremities.
// - Bones have no geometry, so we draw a screen-constant dot per bone (a Points
//   cloud with sizeAttenuation off) and pick the nearest dot to the click in
//   screen space. Dots ignore depth so occluded bones stay pickable.
// - A capped undo stack records rotation edits (gizmo drag, reset, pose load) as
//   batches of { bone, before, after } quaternions. A matching redo stack is
//   cleared whenever a fresh edit lands.
// ---------------------------------------------------------------------------

const SNAP_DEG = 15 // rotation snap increment (checkbox or Shift-hold)
const DOT_SIZE_PX = 9 // bone dot diameter in pixels (screen-constant)
const PICK_THRESHOLD_PX = 12 // click must land within this of a dot to select
const DRAG_SLOP_PX = 4 // pointer travel above this is an orbit-drag, not a click

// IK move (Pose mode's Move gizmo) ------------------------------------------
const IK_CHAIN_LINKS = 3 // ancestor joints an IK move may recruit (hand -> forearm -> upper-arm -> shoulder)
const IK_ITERATIONS = 12 // CCD passes per drag tick — chains are short (≤3), so this stays cheap
// Only real limb joints extend an IK chain; hitting the spine/hips/chest/head
// (or an unclassified bone) stops the climb, so moving a hand can't drag the
// whole torso along with it.
const IK_LIMB_ROLES = new Set([
  'hand', 'lowerArm', 'upperArm', 'shoulder',
  'foot', 'lowerLeg', 'upperLeg', 'toe',
])

const BASE_COLOR = new THREE.Color(0x9aa0b4)
const SELECTED_COLOR = new THREE.Color(0xffc24a)

// Body-part overlay ("Parts" view) -------------------------------------------
// A friendlier alternative to picking individual bone dots: whole regions of
// the mesh (an upper arm, a hand, the waist…) are tinted and clickable as one
// unit. Clicking a region just selects its "control" bone — whatever gizmo
// mode is already active (Rotate/Move) is left alone, same as clicking a bone
// dot. `ik: true` marks the limb regions where Move mode's IK solver has
// something to work with (see selectBone's self-inclusive-chain fallback for
// upper arm/leg, which have no further ancestor limb joint to swing).
//
// Regions are built from the same canonical slot classification BVH retargeting
// uses (classifyBone), so this works on any rig regardless of naming scheme —
// plus two bits classifyBone deliberately doesn't cover (see SLOT_TO_REGION
// and assignTorsoChainRegions below): individual fingers/toes, and which
// third of a rig's spine chain counts as "waist" vs "torso".
//
// `control` lists slots in priority order for which bone the gizmo actually
// attaches to when the region is clicked (most tip-ward first); an empty list
// means "no slot preference — just pick the shallowest bone in the region"
// (used for fingers/toes and the torso-chain buckets, none of which have a
// dedicated classifyBone slot of their own).
const REGION_DEFS = [
  { key: 'head', label: 'Head', color: 0x4fa3ff, control: ['head'] },
  { key: 'neck', label: 'Neck', color: 0x6bb6ff, control: ['neck'] },
  { key: 'upperTorso', label: 'Upper Torso', color: 0x7ee787, control: [] },
  { key: 'lowerTorso', label: 'Lower Torso', color: 0x9be3a0, control: [] },
  { key: 'waist', label: 'Waist', color: 0xc7ecb0, control: [] },
  // `hub: true` — see computeRegionControls: prefer the bone where the
  // skeleton actually branches (into spine + both legs), not whichever
  // same-slot bone happens to be shallowest. Some rigs put one or more
  // non-deforming "root"/master control bones *above* the real pelvis, all of
  // which classify as 'hips' too (classifyBone treats "root" as a hips
  // synonym for BVH retargeting) — picking the shallowest of those would grab
  // a bone that moves the entire character instead of just the hips.
  { key: 'hips', label: 'Hips', color: 0xf0c674, control: ['hips'], hub: true },

  { key: 'upperArm.L', label: 'Left Upper Arm', color: 0xff9db3, control: ['upperArm.L', 'shoulder.L'], ik: true },
  { key: 'lowerArm.L', label: 'Left Lower Arm', color: 0xff88a1, control: ['lowerArm.L'], ik: true },
  { key: 'hand.L', label: 'Left Hand', color: 0xff7893, control: ['hand.L'], ik: true },
  { key: 'fingers.L', label: 'Left Fingers', color: 0xff2d6f, control: [], ik: true },
  { key: 'upperArm.R', label: 'Right Upper Arm', color: 0xff9db3, control: ['upperArm.R', 'shoulder.R'], ik: true },
  { key: 'lowerArm.R', label: 'Right Lower Arm', color: 0xff88a1, control: ['lowerArm.R'], ik: true },
  { key: 'hand.R', label: 'Right Hand', color: 0xff7893, control: ['hand.R'], ik: true },
  { key: 'fingers.R', label: 'Right Fingers', color: 0xff2d6f, control: [], ik: true },

  { key: 'upperLeg.L', label: 'Left Upper Leg', color: 0x8fd0ff, control: ['upperLeg.L'], ik: true },
  { key: 'lowerLeg.L', label: 'Left Lower Leg', color: 0x79c3fb, control: ['lowerLeg.L'], ik: true },
  { key: 'foot.L', label: 'Left Foot', color: 0x63b6f7, control: ['foot.L'], ik: true },
  { key: 'toes.L', label: 'Left Toes', color: 0x1e90ff, control: ['toe.L'], ik: true },
  { key: 'upperLeg.R', label: 'Right Upper Leg', color: 0x8fd0ff, control: ['upperLeg.R'], ik: true },
  { key: 'lowerLeg.R', label: 'Right Lower Leg', color: 0x79c3fb, control: ['lowerLeg.R'], ik: true },
  { key: 'foot.R', label: 'Right Foot', color: 0x63b6f7, control: ['foot.R'], ik: true },
  { key: 'toes.R', label: 'Right Toes', color: 0x1e90ff, control: ['toe.R'], ik: true },
]

// One region per finger segment: finger.<L|R>.<thumb|index|middle|ring|pinky>.<1|2|3>, titled e.g.
// "LeftIndexHand2". The plain 'fingers.L/R' regions above stay as the catch-all for hand bones that
// can't be placed on a finger (palm/metacarpal helpers, or a rig whose fingers can't be told apart).
export const FINGER_TYPES = ['thumb', 'index', 'middle', 'ring', 'pinky']
const FINGER_SEGMENT_COLORS = [0xff2d6f, 0xff0f5a, 0xe8004c] // saturated, alternating shades so fingers stand out on light skin
// Pseudo-region for dangle/cloth bones, used only by "Highlight dangle & cloth only".
const PHYSICS_REGION = 'physics'
const PHYSICS_DEF = { key: PHYSICS_REGION, label: 'Dangle & cloth', color: 0xc77dff }
const PHYSICS_OPACITY = { shown: 0.5, hover: 0.7 }
for (const [side, sideLabel] of [['L', 'Left'], ['R', 'Right']]) {
  for (const type of FINGER_TYPES) {
    for (let seg = 1; seg <= 3; seg++) {
      REGION_DEFS.push({
        key: `finger.${side}.${type}.${seg}`,
        label: `${sideLabel}${type[0].toUpperCase()}${type.slice(1)}Hand${seg}`,
        color: FINGER_SEGMENT_COLORS[seg - 1],
        control: [],
        ik: true,
      })
    }
  }
}

// The title of a region (e.g. "LeftThumbHand1", "Left Upper Arm"), or null if the key is unknown.
export function getRegionLabel(regionKey) {
  return REGION_DEFS.find((d) => d.key === regionKey)?.label || null
}

// Direct classifyBone-slot → region mapping. 'spine'/'chest' are deliberately
// left out — they're split across waist/lowerTorso/upperTorso by chain
// position instead (assignTorsoChainRegions), since classifyBone has no way
// to know which vertebra counts as which without seeing the whole chain.
const SLOT_TO_REGION = new Map([
  ['hips', 'hips'],
  ['neck', 'neck'],
  ['head', 'head'],
  ['shoulder.L', 'upperArm.L'],
  ['upperArm.L', 'upperArm.L'],
  ['lowerArm.L', 'lowerArm.L'],
  ['hand.L', 'hand.L'],
  ['shoulder.R', 'upperArm.R'],
  ['upperArm.R', 'upperArm.R'],
  ['lowerArm.R', 'lowerArm.R'],
  ['hand.R', 'hand.R'],
  ['upperLeg.L', 'upperLeg.L'],
  ['lowerLeg.L', 'lowerLeg.L'],
  ['foot.L', 'foot.L'],
  ['toe.L', 'toes.L'],
  ['upperLeg.R', 'upperLeg.R'],
  ['lowerLeg.R', 'lowerLeg.R'],
  ['foot.R', 'foot.R'],
  ['toe.R', 'toes.R'],
])

// Regions with no inherent left/right side of their own — a bone that lands
// in one of these but whose own name still carries an L/R marker is almost
// certainly a corrective (see computeRegionControls).
const CENTRELINE_REGIONS = new Set(['head', 'neck', 'hips', 'waist', 'lowerTorso', 'upperTorso'])

// Idle/hover/selected opacity for the region overlays. Idle is fully
// invisible by design — the character looks completely normal in Parts view
// until you interact with it; hover gives a light preview of what a click
// would select; selected is the only state meant to stand out.
const PART_OPACITY = { idle: 0, allSubtle: 0.12, hover: 0.18, selected: 0.8 }
// Brighter, more saturated than the bone-dot selection colour so it stays visible over light skin.
const PART_SELECTED_COLOR = 0xffb000

// Module state (mirrors the scene-manager singleton style used elsewhere).
const p = {
  scene: null,
  camera: null,
  renderer: null,
  controls: null,
  requestRender: () => {},
  requestViewRender: () => {},
  onSelect: null, // (boneName|null) => void — reports picks up to the store
  onSelectMany: null, // (names[], additive) => void — reports a box/marquee-select up to the store
  onPoseChange: null, // () => void — any pose edit (drag, undo, reset…); UI resync

  transform: null, // TransformControls
  helper: null, // transform.getHelper() (added to scene)
  gizmoMode: 'rotate', // 'rotate' (FK) | 'translate' (IK move) | 'combined' (both) — bones have no resize gizmo
  lockHipMovement: false,
  hipMovementMode: 'limit',

  ikProxy: null, // invisible Object3D the translate gizmo actually drags
  ikChain: [], // selected bone's ancestor joints (nearest first) solved by solveIk()
  ikTipRef: null, // set only when ikChain is self-inclusive (see selectBone) — the limb's
  // actual tip (hand/foot), used as the CCD position reference instead of the effector itself
  ikDragBefore: null, // Map<Bone, Quaternion> captured at IK-drag start, for undo
  hipDragBefore: null,

  model: null,
  bones: [],
  boneMap: new Map(), // name -> Bone
  // bone.name -> slot, ONLY for bones classifyBone(name) can't place itself
  // (hierarchy-shape guess — see buildSlotFallbackMap). Empty for any rig
  // whose names carry enough signal on their own. Consult via slotFor(bone).
  slotFallback: new Map(),
  // True when this model's bones (name + hierarchy guess combined) resolve
  // to too few distinct limb/torso roles to trust role-gated IK at all — some
  // exports (certain Sketchfab/game rigs) mix cloth, breast, and other extra
  // deform bones into the same branch level as the real skeleton, which can
  // fool even the hierarchy guess. When true, buildIkChain() and selectBone()
  // stop requiring IK_LIMB_ROLES and just climb real ancestor bones — Move
  // still won't respect anatomical hinge limits for this rig, but it will
  // actually move something, rather than silently doing nothing.
  looseIk: false,
  // Bone -> THREE.Quaternion, the TRUE bind pose. This is captured exactly
  // once per model (see setPoseModel) and cached on the model object itself
  // so it survives re-activation — it must NEVER be re-derived from the
  // bones' current rotation after the first capture (see setPoseModel).
  restQuats: new Map(),
  restPositions: new Map(),
  hipBone: null,
  pickable: [], // bones shown as dots / clickable (subset of bones)
  pickableNames: null, // Set of names restricting pickable, or null = all

  points: null,
  pointsGeom: null,
  pointsMat: null,

  viewMode: 'bones', // 'bones' (dot overlay) | 'parts' (body-part regions) — default matches store.boneViewMode
  showAllHighlights: false, // Parts view: tint every region faintly, not just hover/selected
  boneRegionMap: new Map(), // Bone -> region key (or null), built per model
  regionControl: new Map(), // region key -> control bone name, built per model
  partMaterials: new Map(), // region key -> shared MeshBasicMaterial
  partMeshes: [], // [{ region, mesh (SkinnedMesh overlay) }]
  partsStale: false, // the overlay below is not built yet for this model (see buildPartOverlays)
  partsOn: false, // Parts view overlay currently shown
  physicsNames: new Set(), // bone names in dangle/cloth chains or Add bones groups
  physicsKey: '',
  ignorePhysics: false, // Parts view: leave dangle/cloth bones out of the regions
  physicsOnly: false, // highlight/pick only dangle/cloth bones (Parts and Bones views)
  pickedBone: null, // bone under the last pick, set for dangle/cloth regions
  hoverPending: null, // latest pointer event awaiting the next-frame hover pick
  hoverRegion: null, // region key under the pointer in Parts view
  onGizmoModeChange: null, // (mode) => void — keeps the store's gizmo toggle in sync

  selected: null, // selected Bone (or null) — the PRIMARY bone (leader) when multiple are selected
  selectedBones: [], // full multi-selection (group Move / Rotate gizmo); [] or [selected] outside multi-select
  rotatePivot: null, // shared THREE.Object3D the Move / Rotate gizmo attaches to when >1 bones are selected
  pivotStartQuat: null, // rotatePivot's quaternion at drag start (multi-select rotate)
  groupMove: null, // { pivotStart, entries, before } during a multi-bone Move drag
  pivotBoneStarts: null, // Map<Bone, { localQuat, worldQuat, parentWorldQuat }> captured at drag start
  enabled: true, // false outside Bone mode: overlay hidden, gizmo detached, no picking
  overlayVisible: true, // the user's "Show joints" toggle (independent of mode)
  undoStack: [],
  redoStack: [],
  dragBefore: null, // selected bone's quaternion at drag start
  adjustBefore: null, // { bone, quat } captured by beginBoneAdjust (slider drags)
  adjustBatchBefore: null, // [{ bone, quat }] captured by beginBonesAdjust (hand sliders)
  pointerDown: null, // { x, y, axis } for click-vs-drag discrimination
  marquee: null, // { x0, y0 } screen-space start point while Ctrl/Cmd-dragging a box-select
  gizmoMovedDuringDrag: false, // true once an axis-grab actually rotates/moves something (see onPointerDown/Up)
  suspended: false, // true while animation playback drives the bones
  snapDeg: null, // rotation snap increment in degrees (null = free rotate)
  shiftHeld: false, // Shift temporarily inverts the snap setting
}

registerUndoHistory('bone', () => ({ undo: p.undoStack, redo: p.redoStack }))

// Classify a bone into its canonical humanoid slot for the CURRENTLY BOUND
// model: try the exact per-bone name classifier first (works for any rig with
// a normal naming vocabulary, however it's spelled), then fall back to this
// model's precomputed hierarchy-shape guess for rigs whose names carry no
// usable signal at all (auto-generated hex/numeric bone names — a real export
// artifact from some Sketchfab/game pipelines). Without the fallback such a
// rig has literally no bone classify into anything: no Body Parts regions, no
// IK move chains, no limb limits — everything downstream of classifyBone in
// this module goes through this instead of calling it directly.
function slotFor(bone) {
  return classifyBone(bone.name) || p.slotFallback.get(bone.name) || null
}

const _v = new THREE.Vector3() // scratch, reused every helper update

export function initPosing(refs) {
  installFastSkinnedRaycast()
  p.scene = refs.scene
  p.camera = refs.camera
  p.renderer = refs.renderer
  p.controls = refs.controls
  p.requestRender = refs.requestRender
  p.requestViewRender = refs.requestViewRender || refs.requestRender // only dots / handles / highlights changed: shadows stay
  p.onSelect = refs.onSelect
  p.onSelectMany = refs.onSelectMany || null
  p.onPoseChange = refs.onPoseChange || null
  p.onGizmoModeChange = refs.onGizmoModeChange || null

  const transform = new CombinedTransform(p.camera, p.renderer.domElement, { allowScale: false })
  transform.setMode('rotate')
  transform.setSpace('local')
  transform.setSize(0.8)
  // Suspend orbit while dragging the gizmo so the two don't fight (and stay
  // locked if a camera view has orbit off).
  transform.addEventListener('dragging-changed', (e) => {
    p.controls.enabled = !e.value && !p.controls.locked
  })
  transform.addEventListener('objectChange', () => {
    p.gizmoMovedDuringDrag = true // a real drag happened, not just a press on the handle's pick padding
    // Multi-select is checked FIRST: a group drags (Move) or turns (Rotate)
    // together, following the same gizmo choice as a single bone.
    if (p.selectedBones.length > 1) {
      // several bones selected → the same rotation, or the same move, on all of them
      if (isMoveDrag()) applyGroupMove()
      else applyGroupRotationDelta()
    } else if (isMoveDrag()) {
      moveSelectedTowardProxy()
    } else if (p.selected) {
      clampBoneLocal(p.selected) // keep gizmo edits inside the limb limits
    }
    notifyPoseChange() // keep the rotation sliders in sync while dragging
    p.requestRender()
  })
  transform.addEventListener('mouseDown', () => {
    if (!p.selected) return
    if (p.selectedBones.length > 1) {
      if (isMoveDrag()) beginGroupMoveDrag()
      else beginGroupRotateDrag()
    } else if (isMoveDrag()) {
      if (canMoveHip(p.selected)) p.hipDragBefore = beginHipMove(p.selected)
      else p.ikDragBefore = new Map(p.ikChain.map((b) => [b, b.quaternion.clone()]))
    } else {
      p.dragBefore = p.selected.quaternion.clone()
    }
  })
  transform.addEventListener('mouseUp', () => {
    if (p.selectedBones.length > 1) {
      if (isMoveDrag()) commitGroupMoveUndo()
      else commitGroupRotateUndo()
    } else if (isMoveDrag()) {
      if (p.hipDragBefore) {
        commitHipMoveUndo(p.hipDragBefore)
        p.hipDragBefore = null
      } else commitIkDragUndo()
    }
    else commitDragUndo()
    // Move + Rotate together: both layers sit on the bone, so bring the Move target back onto it
    if (p.gizmoMode === 'combined' && p.selected && p.selectedBones.length <= 1) p.selected.getWorldPosition(p.ikProxy.position)
    p.requestRender()
  })
  p.transform = transform

  // An invisible target the translate gizmo drags instead of the bone itself
  // — the bone's actual position is FK-derived from its ancestors' rotations,
  // so "moving" it means solving those rotations, not setting a position.
  const ikProxy = new THREE.Object3D()
  ikProxy.name = '(ik target)'
  p.scene.add(ikProxy)
  p.ikProxy = ikProxy

  // Shared pivot the gizmo attaches to when several bones are selected at once
  // (shift/ctrl-click) — see selectBones(). Parked at the group's average world
  // position; rotating it applies the SAME rotation delta to every selected bone
  // (applyGroupRotationDelta), moving it drags them all by the same offset
  // (applyGroupMove). Added directly to the scene (no parent transform), same as
  // objects.js's multi-object pivot, so its own quaternion IS its world one.
  const rotatePivot = new THREE.Object3D()
  rotatePivot.name = '(multi-bone pivot)'
  p.scene.add(rotatePivot)
  p.rotatePivot = rotatePivot

  const helper = transform.getHelper()
  // Keep the outline pass off the gizmo itself.
  helper.traverse((obj) => {
    if (!obj.material) return
    const mats = Array.isArray(obj.material) ? obj.material : [obj.material]
    for (const m of mats) m.userData.outlineParameters = { visible: false }
  })
  p.scene.add(helper)
  p.helper = helper

  // Pointer handlers for bone picking (kept alongside TransformControls' own).
  const dom = p.renderer.domElement
  p._onPointerDown = onPointerDown
  p._onPointerUp = onPointerUp
  p._onPointerMove = onPointerMove
  dom.addEventListener('pointerdown', p._onPointerDown)
  dom.addEventListener('pointerup', p._onPointerUp)
  dom.addEventListener('pointermove', p._onPointerMove)

  // Holding Shift temporarily inverts the angle-snap setting (snap when it's
  // off, free-rotate when it's on) — like precision modifiers in art programs.
  p._onKeyChange = (e) => {
    if (e.key !== 'Shift' || p.shiftHeld === (e.type === 'keydown')) return
    p.shiftHeld = e.type === 'keydown'
    applyRotationSnap()
  }
  window.addEventListener('keydown', p._onKeyChange)
  window.addEventListener('keyup', p._onKeyChange)
}

// Bind the posing system to a model: capture (or reuse) its rest rotations
// and build the pickable bone-dot overlay.
//
// setActiveCharacter calls this every time a character becomes the active
// one — including when it's merely being RE-activated (switching between
// already-loaded characters, or re-selecting a character after a project
// finishes loading and re-applying its saved pose). Only the very FIRST
// call for a given model instance happens at that model's true bind pose;
// every later call happens with the bones already sitting in whatever pose
// they were last left in.
//
// The old code re-derived p.restQuats from the bones' CURRENT rotation on
// every call. That meant re-activating a posed character (which is exactly
// what happens right after a project load re-applies its saved pose) reset
// "rest" to that saved pose — so Mirror/Symmetrise, which both work by
// comparing the current pose against rest, would see zero deflection on
// every limb and treat an already-lopsided pose as perfectly symmetrical.
//
// Fix: capture the rest map once per model instance and cache it ON the
// model object (model.__poseRestQuats), then reuse that cached map on every
// subsequent activation instead of re-sampling live bone rotations. A newly
// loaded/replaced model is a new object with no cache yet, so it still gets
// captured fresh at its actual bind pose.
export function setPoseModel(model) {
  clearPoseModel()
  p.model = model
  p.bones = model.bones || []
  p.boneMap = new Map()
  if (!model.__poseRestQuats) {
    model.__poseRestQuats = new Map()
    for (const b of p.bones) model.__poseRestQuats.set(b, b.quaternion.clone())
  }
  p.restQuats = model.__poseRestQuats
  if (!model.__poseRestPositions) {
    model.__poseRestPositions = new Map()
    for (const b of p.bones) model.__poseRestPositions.set(b, b.position.clone())
  }
  p.restPositions = model.__poseRestPositions
  for (const b of p.bones) p.boneMap.set(b.name, b)
  p.slotFallback = buildSlotFallbackMap(p.bones) // must be set before slotFor() is used below
  const rolesFound = new Set()
  for (const b of p.bones) {
    const slot = slotFor(b)
    if (slot) rolesFound.add(slot.split('.')[0])
  }
  // < 6 of the ~13 possible base roles (hips/spine/chest/neck/head/shoulder/
  // upperArm/lowerArm/hand/upperLeg/lowerLeg/foot/toe) found on the whole
  // model means classification isn't reliable enough to gate Move on — see
  // looseIk above.
  p.looseIk = rolesFound.size < 6
  setLimitsModel(model, slotFor) // measure the limb limits against this rest pose
  p.boneRegionMap = buildBoneRegionMap()
  p.hipBone = p.boneMap.get(computeRegionControls().get('hips')) || null
  buildPartOverlays(model)
  if (p.bones.length === 0) return

  // One dot per bone (buffer sized for the full set; drawRange trims it when a
  // helper-bone filter is active). Positions filled every render.
  const geom = new THREE.BufferGeometry()
  geom.setAttribute('position', new THREE.BufferAttribute(new Float32Array(p.bones.length * 3), 3))
  geom.setAttribute('color', new THREE.BufferAttribute(new Float32Array(p.bones.length * 3), 3))
  const mat = new THREE.PointsMaterial({
    size: DOT_SIZE_PX,
    sizeAttenuation: false, // constant pixel size regardless of zoom
    vertexColors: true,
    depthTest: false, // draw over the mesh so occluded bones stay visible/pickable
    depthWrite: false,
    transparent: true,
  })
  const points = new THREE.Points(geom, mat)
  points.frustumCulled = false
  points.renderOrder = 999 // on top
  points.userData.outlineParameters = { visible: false } // never outline the dots
  p.scene.add(points)
  p.points = points
  p.pointsGeom = geom
  p.pointsMat = mat

  applyPickableFilter()
  applyOverlayVisibility()
  updateBoneHelpers()
}

// Rebuild the Body Parts overlay for whichever model is currently active,
// without touching rest pose, selection, or anything else setPoseModel would
// reset. Cheap defensive re-sync for callers that finish mutating a
// character's pose/mesh/materials well after it was activated — a project
// load restores pose, mesh edits and materials in several steps AFTER the
// character was first made active, and while none of those steps are
// supposed to invalidate the overlay, calling this once everything has
// settled guarantees Body Parts hover-picking is correct from the first
// hover instead of depending on every one of those steps behaving exactly
// as expected. No-op if no model is currently set.
export function refreshPoseOverlays() {
  if (!p.model) return
  p.boneRegionMap = buildBoneRegionMap()
  buildPartOverlays(p.model)
}

// Restrict the dot overlay and click-picking to the named bones (null = all).
// Used to hide helper bones on dense game rigs — a 684-joint rig is unpickable
// with every dot drawn. Selection by name (panel, poses) still reaches every
// bone; this only trims the dots.
export function setPickableBones(names) {
  p.pickableNames = names ? new Set(names) : null
  applyPickableFilter()
  updateBoneHelpers()
  p.requestViewRender()
}

function applyPickableFilter() {
  p.pickable = p.pickableNames
    ? p.bones.filter((b) => p.pickableNames.has(b.name))
    : p.bones
  if (p.pointsGeom) p.pointsGeom.setDrawRange(0, p.pickable.length)
}

// Detach the gizmo and tear down the overlay (called on model unload).
export function clearPoseModel() {
  if (p.transform) p.transform.detach()
  p.selected = null
  p.selectedBones = []
  p.pivotStartQuat = null
  p.pivotBoneStarts = null
  p.dragBefore = null
  p.adjustBefore = null
  p.adjustBatchBefore = null
  p.ikChain = []
  p.ikTipRef = null
  p.ikDragBefore = null
  p.hipDragBefore = null
  p.suspended = false
  p.undoStack = []
  p.redoStack = []
  disposePartOverlays()
  p.boneRegionMap = new Map()
  p.regionControl = new Map()
  p.hoverRegion = null
  if (p.points) {
    p.scene.remove(p.points)
    p.pointsGeom.dispose()
    p.pointsMat.dispose()
    p.points = null
    p.pointsGeom = null
    p.pointsMat = null
  }
  p.model = null
  p.bones = []
  p.boneMap = new Map()
  p.slotFallback = new Map()
  p.looseIk = false
  p.restQuats = new Map()
  p.restPositions = new Map()
  p.hipBone = null
  p.pickable = []
  p.pickableNames = null
  clearLimitsModel()
}

// Out of sight (and out of reach of the mouse) while the character is blown to pieces.
export function setBoneDotsInSight(on) {
  p.points?.layers.set(0)
  if (!on) p.points?.layers.disableAll()
}

// Called each render (before draw) to park each dot on its bone's head and tint
// the selected one. Reads live world matrices, so it tracks bones during a drag.
export function updateBoneHelpers() {
  if (!p.enabled || p.suspended || !p.points || !p.model) return
  p.model.root.updateWorldMatrix(true, true) // refresh bone world matrices
  const pos = p.pointsGeom.attributes.position
  const col = p.pointsGeom.attributes.color
  for (let i = 0; i < p.pickable.length; i++) {
    const bone = p.pickable[i]
    // The world matrices were just refreshed for the whole model above, so read the position straight from
    // the matrix. getWorldPosition re-derives the bone's matrix and every ancestor's, bone after bone, every frame.
    _v.setFromMatrixPosition(bone.matrixWorld)
    pos.setXYZ(i, _v.x, _v.y, _v.z)
    const c = (p.selectedBones.length > 1 ? p.selectedBones.includes(bone) : bone === p.selected) ? SELECTED_COLOR : BASE_COLOR
    col.setXYZ(i, c.r, c.g, c.b)
  }
  pos.needsUpdate = true
  col.needsUpdate = true
}

// The IK chain (and, for a topmost limb joint, the limb tip to aim with) that
// Move mode uses for one bone — shared by single-bone Move and group Move.
function ikSetupFor(bone) {
  let chain = buildIkChain(bone)
  // A bone like an upper arm/leg with no shoulder/hip-equivalent link above
  // it (either the rig has none, or that link isn't recognisable by name)
  // gets an empty chain from buildIkChain — there'd be nothing for Move mode
  // to actually rotate, so dragging it would silently do nothing. In that
  // specific case, let the clicked bone rotate itself (it's a real limb
  // joint, just the topmost one available) and aim the drag at that limb's
  // tip (hand/foot) instead of the bone's own position, which never moves.
  let tipRef = null
  if (chain.length === 0) {
    const slot = slotFor(bone)
    const role = slot ? slot.split('.')[0] : null
    if (IK_LIMB_ROLES.has(role)) {
      chain = [bone]
      tipRef = findLimbTip(bone)
    } else if (p.looseIk) {
      // Unclassifiable rig and this bone has no ancestor bones to recruit
      // either (it's at or near the skeleton root) — still give it a
      // one-link "chain" of itself so Move rotates it toward the drag target
      // instead of doing nothing.
      chain = [bone]
    }
  }
  return { chain, tipRef }
}

// Select a bone by name (or null to deselect). Idempotent: safe to call from
// both the panel and the viewport pick path. While suspended (animation playing)
// we remember the selection but don't attach the gizmo.
export function selectBone(name) {
  const bone = name ? p.boneMap.get(name) || null : null
  p.selected = bone
  p.selectedBones = bone ? [bone] : []
  const ik = bone ? ikSetupFor(bone) : { chain: [], tipRef: null }
  p.ikChain = ik.chain
  p.ikTipRef = ik.tipRef
  if (!p.suspended && p.enabled) {
    attachGizmoToSelected()
  } else if (!bone && p.transform) {
    p.transform.detach()
  }
  applyOverlayVisibility() // attach/detach set helper visibility; re-apply the gates
  updatePartMaterials()
  p.requestViewRender()
}

// Select several bones at once (shift/ctrl-click) so they can be rotated
// together with one gizmo — mirrors objects.js's selectObjects() for scene
// objects. 0 or 1 names fall back to the plain selectBone() path unchanged
// (same behaviour, same IK-move support, as before multi-select existed).
// A group uses whichever gizmo is active: Rotate applies the same rotation to
// every selected bone, Move drags them all by the same offset (see applyGroupMove).
export function selectBones(names) {
  const list = Array.isArray(names) ? names : names != null ? [names] : []
  const bones = []
  const seen = new Set()
  for (const n of list) {
    const b = n ? p.boneMap.get(n) : null
    if (b && !seen.has(b)) {
      seen.add(b)
      bones.push(b)
    }
  }
  if (bones.length <= 1) {
    selectBone(bones[0] ? bones[0].name : null)
    return
  }
  p.selected = bones[bones.length - 1] // "primary" — panel/slider display, parent-nav, etc.
  p.selectedBones = bones
  p.ikChain = []
  p.ikTipRef = null
  // The group keeps whichever gizmo (Move or Rotate) is active.
  const center = new THREE.Vector3()
  for (const b of bones) center.add(b.getWorldPosition(new THREE.Vector3()))
  center.divideScalar(bones.length)
  p.rotatePivot.position.copy(center)
  p.rotatePivot.quaternion.identity()
  p.rotatePivot.updateMatrix()
  if (!p.suspended && p.enabled) attachGizmoToSelected()
  else if (p.transform) p.transform.detach()
  applyOverlayVisibility()
  updatePartMaterials()
  p.requestViewRender()
}

// Capture every selected bone's starting local/world orientation (and its
// parent's world orientation) at the start of a group-rotate drag, plus the
// pivot's own starting orientation as the reference to diff future frames
// against — see applyGroupRotationDelta.
function beginGroupRotateDrag() {
  p.pivotStartQuat = p.rotatePivot.quaternion.clone()
  const starts = new Map()
  for (const bone of p.selectedBones) {
    starts.set(bone, {
      localQuat: bone.quaternion.clone(),
      worldQuat: bone.getWorldQuaternion(new THREE.Quaternion()),
      parentWorldQuat:
        bone.parent ? bone.parent.getWorldQuaternion(new THREE.Quaternion()) : new THREE.Quaternion(),
    })
  }
  p.pivotBoneStarts = starts
}

// Apply the pivot's rotation delta (since beginGroupRotateDrag) to every
// selected bone: newWorld = delta * startWorld, converted back to that
// bone's LOCAL space via its (start-of-drag) parent world orientation — the
// same world-delta-then-reparent approach solveIk uses per joint, just
// applied once per bone instead of iteratively.
const _groupDelta = new THREE.Quaternion()
const _groupNewWorld = new THREE.Quaternion()
function applyGroupRotationDelta() {
  if (!p.pivotBoneStarts || !p.pivotStartQuat) return
  _groupDelta.copy(p.rotatePivot.quaternion).multiply(p.pivotStartQuat.clone().invert())
  for (const [bone, start] of p.pivotBoneStarts) {
    _groupNewWorld.copy(_groupDelta).multiply(start.worldQuat)
    bone.quaternion.copy(start.parentWorldQuat.clone().invert().multiply(_groupNewWorld))
    clampBoneLocal(bone)
  }
  updateBoneHelpers()
}

// Mirrors commitDragUndo/commitIkDragUndo for the group-rotate case: every
// bone that actually moved lands in ONE undo batch, so a single Ctrl+Z
// undoes the whole group edit.
function commitGroupRotateUndo() {
  const starts = p.pivotBoneStarts
  p.pivotBoneStarts = null
  p.pivotStartQuat = null
  if (!starts) return
  const changes = []
  for (const [bone, start] of starts) {
    const after = bone.quaternion.clone()
    if (!after.equals(start.localQuat)) changes.push({ bone, before: start.localQuat, after })
  }
  if (changes.length) pushUndo(changes)
}

// Attach the (already-moded) TransformControls to whatever the current
// selection/gizmo mode needs: the shared pivot for a multi-bone selection
// (always rotate — see selectBones), the bone directly for a single-bone FK
// rotate, or the IK proxy — parked on the bone's current world position —
// for a single-bone IK move.
// Which layer a drag on the gizmo belongs to: Move (IK) or Rotate (FK). With the combined tool both are on screen
// at once, so it depends on the handle that was grabbed.
function gizmoLayerMode() {
  return p.gizmoMode === 'translate' || p.gizmoMode === 'combined' ? p.gizmoMode : 'rotate'
}

function isMoveDrag() {
  return (p.transform?.activeMode || p.gizmoMode) === 'translate'
}

function attachGizmoToSelected() {
  if (!p.transform) return
  if (p.selectedBones.length > 1) {
    // A group follows the same Move / Rotate choice as a single bone: Rotate
    // turns them all together, Move drags them all by the same offset (see
    // beginGroupMoveDrag). The widget sits at the group's centre, un-rotated.
    centerGroupPivot()
    p.transform.setMode(gizmoLayerMode())
    p.transform.attach(p.rotatePivot)
    return
  }
  if (!p.selected) {
    p.transform.detach()
    return
  }
  p.transform.setMode(gizmoLayerMode())
  if (p.gizmoMode === 'combined') {
    // Move drives the IK target (parked on the bone), Rotate turns the bone itself
    p.selected.getWorldPosition(p.ikProxy.position)
    p.transform.attach(p.selected)
    p.transform.attachPart('translate', p.ikProxy)
  } else if (p.gizmoMode === 'translate') {
    p.selected.getWorldPosition(p.ikProxy.position)
    p.transform.attach(p.ikProxy)
  } else {
    p.transform.attach(p.selected)
  }
}

// Enable/disable interactive posing as a whole (Bone mode on/off). Unlike
// suspend/resume (playback-driven), this also hides the dot overlay. The
// selection is remembered so switching back re-attaches the gizmo.
export function setPosingEnabled(enabled) {
  p.enabled = enabled
  // A selected bone that isn't part of the loaded model any more (its character was deleted or replaced) must not
  // keep the gizmo alive where that bone used to be.
  if (p.selected && !p.bones.includes(p.selected)) {
    p.selected = null
    p.selectedBones = []
    if (p.transform) p.transform.detach()
  } else if (p.selectedBones.length) {
    p.selectedBones = p.selectedBones.filter((b) => p.bones.includes(b))
  }
  if (p.transform) {
    if (enabled && p.selected && !p.suspended) attachGizmoToSelected()
    else if (!enabled) p.transform.detach()
  }
  applyOverlayVisibility()
  p.requestViewRender()
}

// Suspend interactive posing while animation drives the bones: detach the gizmo
// and ignore picks. resume() re-attaches to the remembered selection.
export function suspendPosing() {
  p.suspended = true
  if (p.transform) p.transform.detach()
  applyOverlayVisibility()
  p.requestRender()
}

export function resumePosing() {
  p.suspended = false
  if (p.enabled && p.selected && p.transform) attachGizmoToSelected()
  applyOverlayVisibility()
  p.requestRender()
}

// Switch the Pose-mode gizmo between FK rotate (drag rings to bend the joint)
// and IK move (drag the joint itself; its ancestor chain swings to follow it,
// capped by its reach and each joint's own limb limits). Bones have no resize
// gizmo — there's nothing on a bone to resize.
export function setBoneGizmoMode(mode) {
  p.gizmoMode = mode === 'translate' || mode === 'combined' ? mode : 'rotate'
  if (p.transform) p.transform.setMode(p.gizmoMode)
  if (p.selected) attachGizmoToSelected()
  p.requestRender()
}

export function setLockHipMovement(locked) {
  p.lockHipMovement = !!locked
}

export function setHipMovementMode(mode) {
  p.hipMovementMode = mode === 'follow' ? 'follow' : 'limit'
}

// Debug/test surface: the gizmo mode as posing.js currently sees it.
// The gizmo itself, for tests.
export function getBoneGizmoForTest() {
  return p.transform
}

export function getBoneGizmoMode() {
  return p.gizmoMode
}

// Debug/test surface: inspect the IK chain actually built for the current
// selection, including the self-inclusive-chain fallback (see selectBone).
export function getIkDebugInfo() {
  return {
    chain: p.ikChain.map((b) => b.name),
    tipRef: p.ikTipRef ? p.ikTipRef.name : null,
    selected: p.selected ? p.selected.name : null,
  }
}

// Read a bone's current local rotation as [x, y, z, w] (for keyframing).
export function getBoneQuaternion(name) {
  const b = p.boneMap.get(name)
  if (!b) return null
  const q = b.quaternion
  return [q.x, q.y, q.z, q.w]
}

export function getBoneKeyPoses(name) {
  const bone = p.boneMap.get(name)
  if (!bone) return []
  const bones = bone === p.hipBone ? [bone, ...hipMoveJoints(bone)] : [bone]
  return [...new Set(bones)].map((item) => ({
    name: item.name, quat: item.quaternion.toArray(), pos: item.position.toArray(),
  }))
}

// All bones currently moved or rotated away from their rest pose.
// Used by "key all posed bones".
export function getPosedBones() {
  const out = []
  for (const bone of p.bones) {
    const rest = p.restQuats.get(bone)
    const restPosition = p.restPositions.get(bone)
    if ((rest && !bone.quaternion.equals(rest)) || (restPosition && !bone.position.equals(restPosition))) {
      const q = bone.quaternion
      out.push({ name: bone.name, quat: [q.x, q.y, q.z, q.w], pos: bone.position.toArray() })
    }
  }
  return out
}

// A bone's current rotation as X/Y/Z degrees RELATIVE TO ITS REST POSE, so
// (0, 0, 0) always means "straight" — far friendlier than raw quaternions.
export function getBoneEulerDelta(name) {
  const bone = p.boneMap.get(name)
  const rest = bone && p.restQuats.get(bone)
  if (!bone || !rest) return null
  const delta = rest.clone().invert().multiply(bone.quaternion)
  const e = new THREE.Euler().setFromQuaternion(delta, 'XYZ')
  return {
    x: THREE.MathUtils.radToDeg(e.x),
    y: THREE.MathUtils.radToDeg(e.y),
    z: THREE.MathUtils.radToDeg(e.z),
  }
}

// Set a bone's rotation from rest-relative X/Y/Z degrees (the panel sliders).
// Undo batching is the caller's job via beginBoneAdjust/endBoneAdjust.
export function setBoneEulerDelta(name, deg) {
  const bone = p.boneMap.get(name)
  const rest = bone && p.restQuats.get(bone)
  if (!bone || !rest) return
  const e = new THREE.Euler(
    THREE.MathUtils.degToRad(deg.x),
    THREE.MathUtils.degToRad(deg.y),
    THREE.MathUtils.degToRad(deg.z),
    'XYZ',
  )
  bone.quaternion.copy(rest).multiply(new THREE.Quaternion().setFromEuler(e))
  clampBoneLocal(bone) // slider edits respect the limb limits too
  updateBoneHelpers()
  p.requestRender()
}

// Clamp the CURRENT pose — however it was made (loaded file, mocap frame,
// mirror…) — to the limb limits, as one undoable batch. This is the explicit
// override; passive posing never rewrites an existing pose. Returns how many
// joints changed.
export function applyLimitsToPose() {
  const changes = []
  for (const bone of p.bones) {
    const before = bone.quaternion.clone()
    if (clampQuaternionForBone(bone, bone.quaternion)) {
      changes.push({ bone, before, after: bone.quaternion.clone() })
    }
  }
  if (changes.length) pushUndo(changes)
  updateBoneHelpers()
  notifyPoseChange()
  p.requestRender()
  return changes.length
}

// Bracket a continuous slider drag so it lands as ONE undo entry.
export function beginBoneAdjust(name) {
  const bone = p.boneMap.get(name)
  if (bone) p.adjustBefore = { bone, quat: bone.quaternion.clone() }
}

export function endBoneAdjust() {
  const adj = p.adjustBefore
  p.adjustBefore = null
  if (!adj || adj.bone.quaternion.equals(adj.quat)) return
  pushUndo([{ bone: adj.bone, before: adj.quat, after: adj.bone.quaternion.clone() }])
}

// --- Pose library / hand tools ---------------------------------------------
// Read access for handPose.js (which works out each hand's palm frame from the rest pose) plus a live,
// bracketed way to rotate several bones at once - the hand sliders - that still lands as ONE undo entry.

// The active character's bones (a copy of the list, same Bone objects).
export function getPoseBones() {
  return p.bones.slice()
}

// A bone's TRUE rest rotation (a copy), or null for an unknown bone.
export function getBoneRestQuaternion(bone) {
  const q = bone && p.restQuats.get(bone)
  return q ? q.clone() : null
}

// Set several bones' local rotations without touching undo: { boneName: [x, y, z, w] }.
// Call beginBonesAdjust(names) before the first change and endBonesAdjust() when the drag ends.
// map: { boneName: [x, y, z, w] } turns, or { boneName: { q: [x, y, z, w], p: [x, y, z] } } turns and positions.
export function setBonesLive(map) {
  for (const [name, v] of Object.entries(map)) {
    const bone = p.boneMap.get(name)
    if (!bone) continue
    const q = Array.isArray(v) ? v : v.q
    if (q) bone.quaternion.set(q[0], q[1], q[2], q[3])
    if (!Array.isArray(v) && v.p) bone.position.set(v.p[0], v.p[1], v.p[2])
  }
  updateBoneHelpers()
  notifyPoseChange()
  p.requestRender()
}

export function beginBonesAdjust(names) {
  const before = []
  for (const name of names) {
    const bone = p.boneMap.get(name)
    if (bone) before.push({ bone, quat: bone.quaternion.clone(), pos: bone.position.clone() })
  }
  p.adjustBatchBefore = before
}

export function endBonesAdjust() {
  const before = p.adjustBatchBefore
  p.adjustBatchBefore = null
  if (!before) return 0
  const changes = []
  for (const { bone, quat, pos } of before) {
    if (!bone.quaternion.equals(quat)) changes.push({ bone, before: quat, after: bone.quaternion.clone() })
    if (pos && !bone.position.equals(pos)) changes.push({ bone, property: 'position', before: pos, after: bone.position.clone() })
  }
  if (changes.length) pushUndo(changes)
  return changes.length
}

// Restore a single bone to its rest rotation (undoable).
export function resetBone(name) {
  const bone = p.boneMap.get(name)
  const rest = bone && p.restQuats.get(bone)
  if (!bone || !rest) return
  const changes = []
  const restPosition = p.restPositions.get(bone)
  if (bone === p.hipBone && restPosition && !bone.position.equals(restPosition)) {
    changes.push({ bone, property: 'position', before: bone.position.clone(), after: restPosition.clone() })
    bone.position.copy(restPosition)
  }
  if (!bone.quaternion.equals(rest)) {
    changes.push({ bone, before: bone.quaternion.clone(), after: rest.clone() })
    bone.quaternion.copy(rest)
  }
  if (!changes.length) return
  pushUndo(changes)
  updateBoneHelpers()
  syncGizmoAfterPose()
  notifyPoseChange()
  p.requestRender()
}

// The selected bone's parent bone name (for "select parent" navigation).
// Look up a live Bone Object3D by name on the currently active character —
// used by the Objects panel to attach a prop (gun, shield, hat...) to a bone
// so it follows posing/animation automatically via the normal scene graph.
// Names of every bone the gizmo currently drives together (length 0
// or 1 outside a multi-selection) — used by the Pose panel's "N joints
// selected" hint and by tests proving a multi-select actually took.
export function getSelectedBoneNames() {
  return p.selectedBones.map((b) => b.name)
}

// World-space box around the selected joint(s) for framing the camera: each
// joint plus the bone above it and the bones directly below it, so a joint
// frames as the little stretch of limb it belongs to rather than a single point.
// Null when nothing is selected.
export function getBoneFramingBounds(names = null) {
  const bones = names ? names.map((n) => p.boneMap.get(n)).filter(Boolean) : p.selectedBones
  if (!bones.length) return null
  const box = new THREE.Box3()
  const pos = new THREE.Vector3()
  const add = (b) => box.expandByPoint(b.getWorldPosition(pos))
  const childPos = new THREE.Vector3()
  for (const b of bones) {
    b.updateWorldMatrix(true, true)
    const here = b.getWorldPosition(new THREE.Vector3())
    add(b)
    if (b.parent && b.parent.isBone) add(b.parent)
    // Child bones, minus strays: some rigs hang an unrelated bone (a second
    // skeleton's root, say) under a joint, far from it. Keep children within a few
    // times the distance of the nearest one so a limb frames as a limb.
    const kids = b.children.filter((c) => c.isBone)
    const dists = kids.map((c) => c.getWorldPosition(childPos).distanceTo(here))
    const nearest = dists.length ? Math.min(...dists.filter((d) => d > 1e-6), Infinity) : Infinity
    kids.forEach((c, i) => {
      if (dists[i] <= nearest * 4 || nearest === Infinity) add(c)
    })
  }
  return box
}

export function getBoneByName(name) {
  return name ? p.boneMap.get(name) || null : null
}

// Debug/test surface for the body-parts overlay: which region a bone belongs
// to, and which bone a region's click resolves to. Also handy if a future
// panel wants to label the currently hovered/selected region by name.
export function getBoneRegionKey(name) {
  const bone = p.boneMap.get(name)
  return bone ? p.boneRegionMap.get(bone) || null : null
}

// Debug/test surface: the built overlay meshes, keyed by region.
export function getPartOverlayMeshes() {
  ensurePartOverlays()
  return p.partMeshes.map(({ region, mesh }) => ({ region, mesh }))
}

export function getRegionControlBoneName(regionKey) {
  ensurePartOverlays()
  return p.regionControl.get(regionKey) || null
}


export function getBoneParentName(name) {
  const bone = p.boneMap.get(name)
  const parent = bone && bone.parent
  return parent && parent.isBone && p.boneMap.has(parent.name) ? parent.name : null
}

// Turn gizmo angle snapping on (degrees) or off (null). Shift-hold inverts it.
export function setRotationSnapDeg(deg) {
  p.snapDeg = deg
  applyRotationSnap()
}

export function setTransformSpace(space) {
  if (p.transform) p.transform.setSpace(space)
  p.requestRender()
}

// Swap the camera the dot-picking projection and gizmo work against (used when
// the viewport looks through a placed camera).
export function setViewCamera(camera) {
  p.camera = camera
  if (p.transform) p.transform.camera = camera
}

export function setBonesVisible(visible) {
  p.overlayVisible = visible
  applyOverlayVisibility()
  p.requestViewRender()
}

// The dots (and gizmo) show only when the user toggle is on AND Bone mode is
// active. Hiding the helper with the overlay keeps the view clean. The helper
// additionally needs a bone attached — forcing a detached TransformControls
// visible would draw the gizmo floating at the world origin.
function applyOverlayVisibility() {
  const on = p.overlayVisible && p.enabled
  const bonesOn = on && p.viewMode !== 'parts'
  const partsOn = on && p.viewMode === 'parts'
  if (p.points) p.points.visible = bonesOn
  p.partsOn = partsOn
  if (partsOn) ensurePartOverlays()
  updatePartMaterials()
  if (p.helper) p.helper.visible = on && !!p.selected && !p.suspended
  if (!partsOn) p.hoverRegion = null
}

// Switch Pose mode's overlay between bone dots and body-part regions. Both
// share the same selection/gizmo machinery — this only changes what's drawn
// and how a click resolves to a bone.
export function setBoneViewMode(mode) {
  p.viewMode = mode === 'parts' ? 'parts' : 'bones'
  applyOverlayVisibility()
  updatePartMaterials()
  p.requestViewRender()
}

// Parts view: show every region faintly all the time, instead of only on
// hover/selection — a quick way to see the whole segmentation at a glance.
export function setShowAllPartHighlights(enabled) {
  p.showAllHighlights = !!enabled
  updatePartMaterials()
  p.requestRender()
}

// Parts view: leave dangle/cloth bones (and the mesh weighted to them) out of the highlighting and picking
// entirely. When off, they act as part of whichever limb they hang from.
export function setIgnorePhysicsParts(enabled) {
  const on = !!enabled
  if (on === p.ignorePhysics) return
  p.ignorePhysics = on
  refreshPoseOverlays()
  p.requestRender()
}

// Highlight only the dangle/cloth bones: purple regions in Parts view (picking selects the exact bone under
// the pointer). The Bones view's dots are trimmed separately through setPickableBones.
export function setShowPhysicsPartsOnly(enabled) {
  const on = !!enabled
  if (on === p.physicsOnly) return
  p.physicsOnly = on
  p.hoverRegion = null
  refreshPoseOverlays()
  p.requestRender()
}

// Tell the overlay which bones belong to dangle/cloth chains or Add bones groups. Rebuilds the overlay only
// when the set changes and it matters.
export function setPhysicsBoneNames(names) {
  const list = [...(names || [])].sort()
  const key = list.join('\n')
  if (key === p.physicsKey) return
  p.physicsKey = key
  p.physicsNames = new Set(list)
  refreshPoseOverlays()
}

// Restore every bone to its rest rotation as one undoable batch.
export function resetPose() {
  if (!p.model) return
  const changes = []
  for (const bone of p.bones) {
    const rest = p.restQuats.get(bone)
    const position = p.restPositions.get(bone)
    if (rest && !bone.quaternion.equals(rest)) {
      changes.push({ bone, before: bone.quaternion.clone(), after: rest.clone() })
      bone.quaternion.copy(rest)
    }
    if (position && !bone.position.equals(position)) {
      changes.push({ bone, property: 'position', before: bone.position.clone(), after: position.clone() })
      bone.position.copy(position)
    }
  }
  if (changes.length) pushUndo(changes)
  updateBoneHelpers()
  syncGizmoAfterPose()
  notifyPoseChange()
  p.requestRender()
}

// --- world-space mirroring helpers -------------------------------------

// Reflects a WORLD (root-relative) rotation across the character's X=0
// plane. Standard humanoid rig convention: X = left/right, Y = up,
// Z = forward. This is what makes mirroring correct regardless of how any
// individual bone's own local axes happen to be authored — unlike copying a
// bone's local rest-relative delta straight across (which only works if the
// two bones' local axes happen to agree, and otherwise flips something like
// forward/backward on the mirrored side).
function mirrorQuatAcrossX(q, out = new THREE.Quaternion()) {
  return out.set(q.x, -q.y, -q.z, q.w)
}

// Temporarily poses every bone from `localQuatMap` (falling back to its
// current quaternion when absent), then reads back each bone's world
// rotation expressed relative to the model root — i.e. in the character's
// own left-right frame, not the scene's. Restores the original pose before
// returning.
function computeRootRelativeWorldQuats(localQuatMap) {
  const saved = new Map(p.bones.map((b) => [b, b.quaternion.clone()]))
  for (const b of p.bones) {
    const q = localQuatMap.get(b)
    if (q) b.quaternion.copy(q)
  }
  p.model.root.updateWorldMatrix(true, true)
  const rootInv = new THREE.Quaternion()
  p.model.root.getWorldQuaternion(rootInv).invert()
  const result = new Map()
  for (const b of p.bones) {
    const wq = new THREE.Quaternion()
    b.getWorldQuaternion(wq)
    wq.premultiply(rootInv)
    result.set(b, wq)
  }
  for (const [b, q] of saved) b.quaternion.copy(q)
  p.model.root.updateWorldMatrix(true, true)
  return result
}

// Each mirrored/symmetrised bone's "current" world rotation needs to be
// measured in the SAME basis as its "rest" world rotation (rest-relative,
// via computeRootRelativeWorldQuats(p.restQuats)) — otherwise comparing them
// bakes in whatever an unrelated, un-mirrored ANCESTOR happens to be doing
// right now. A twisted spine sitting between the root and a pair of mirrored
// arms would otherwise leak its live rotation into the arms' delta (since
// "current" walked the live hierarchy while "rest" didn't), corrupting the
// mirror for every descendant of that ancestor even though the ancestor
// itself was never touched. Composing the bone's own CURRENT local rotation
// onto its parent's fixed REST world orientation (instead of the parent's
// live one) isolates exactly this bone's own contribution, regardless of
// what any ancestor is currently doing.
function isolatedCurrentWorldQuats(snapshot, restWorld) {
  const result = new Map()
  for (const b of p.bones) {
    const parent = b.parent
    const restParentQuat =
      parent && parent.isBone && p.boneMap.has(parent.name)
        ? restWorld.get(parent) || new THREE.Quaternion()
        : new THREE.Quaternion()
    result.set(b, restParentQuat.clone().multiply(snapshot.get(b)))
  }
  return result
}

// Converts every bone in `newWorldMap` back to a local quaternion. This is the
// exact inverse of isolatedCurrentWorldQuats: those values were measured as
// (parent's fixed REST world orientation) * (bone's own local rotation), so
// they must be un-composed with the SAME rest-parent orientation — never with
// the parent's NEW (mirrored) world rotation, even when the parent is itself
// being mirrored/symmetrised. Each bone's delta already describes only its OWN
// local motion; the parent's motion reaches the child through the normal
// bone hierarchy when the pose is rendered. Dividing by the parent's new world
// rotation here would subtract the parent's swing a second time (a straight
// arm lowered at the shoulder came out with a right-angle elbow, on both the
// mirror and symmetrise paths). Using rest parents also means chain order
// never matters — every bone resolves independently.
function resolveLocalsFromWorld(newWorldMap, restWorld) {
  const changes = []
  for (const [target, newWorld] of newWorldMap) {
    const parent = target.parent
    const restParentQuat =
      parent && parent.isBone && p.boneMap.has(parent.name)
        ? restWorld.get(parent) || new THREE.Quaternion()
        : new THREE.Quaternion()
    const after = restParentQuat.clone().invert().multiply(newWorld)
    if (!target.quaternion.equals(after)) {
      changes.push({ bone: target, before: target.quaternion.clone(), after })
      target.quaternion.copy(after)
    }
  }
  return changes
}

// Rest positions of every bone in the character's own frame (relative to the model root), used to tell the
// bones that sit on the centre line (spine, neck, head...) from side bones that simply have no partner.
function rootRelativeRestPositions() {
  const saved = new Map(p.bones.map((b) => [b, b.quaternion.clone()]))
  for (const b of p.bones) {
    const q = p.restQuats.get(b)
    if (q) b.quaternion.copy(q)
  }
  p.model.root.updateWorldMatrix(true, true)
  const rootInv = new THREE.Matrix4().copy(p.model.root.matrixWorld).invert()
  const out = new Map()
  const v = new THREE.Vector3()
  for (const b of p.bones) out.set(b, v.setFromMatrixPosition(b.matrixWorld).applyMatrix4(rootInv).clone())
  for (const [b, q] of saved) b.quaternion.copy(q)
  p.model.root.updateWorldMatrix(true, true)
  return out
}

// Bones with no left/right partner that sit on the character's centre line. A pair's own midpoint gives the
// centre line; with no pairs it is x = 0.
function centreLineBones(skip) {
  const positions = rootRelativeRestPositions()
  const mids = []
  const seen = new Set()
  for (const bone of p.bones) {
    if (seen.has(bone)) continue
    const other = p.boneMap.get(mirrorBoneName(bone.name) || '')
    if (!other || other === bone) continue
    seen.add(bone)
    seen.add(other)
    mids.push((positions.get(bone).x + positions.get(other).x) / 2)
  }
  mids.sort((a, b) => a - b)
  const centre = mids.length ? mids[Math.floor(mids.length / 2)] : 0
  let extent = 0
  for (const v of positions.values()) extent = Math.max(extent, Math.abs(v.x - centre), Math.abs(v.y), Math.abs(v.z))
  const tol = Math.max(extent * 0.03, 1e-4)
  return p.bones.filter((b) => !skip.has(b) && Math.abs(positions.get(b).x - centre) <= tol)
}

// Flip the left/right pose as one undoable batch. Only bones with a verified
// opposite-side counterpart and the centre-line bones (each its own mirror) are
// changed. Mirroring happens in world space (see mirrorQuatAcrossX) so it's
// correct regardless of each bone's own local axis conventions — this is
// what fixes limbs coming out bent the wrong way (e.g. an arm pointing
// forward ending up pointing backward after mirroring).
export function mirrorPose(region = 'whole') {
  if (!p.model || p.bones.length === 0) return 0
  const selected = region === 'whole' ? null : mirrorBodyBones(p.bones, region)
  if (selected && !selected.size) return -1
  const snapshot = new Map(p.bones.map((b) => [b, b.quaternion.clone()]))
  const restWorld = computeRootRelativeWorldQuats(p.restQuats)
  const currentWorld = isolatedCurrentWorldQuats(snapshot, restWorld)

  const processed = new Set()
  const pairs = []
  for (const bone of p.bones) {
    if (processed.has(bone)) continue
    const counterpartName = mirrorBoneName(bone.name)
    const src = counterpartName ? p.boneMap.get(counterpartName) : null
    if (!src || src === bone) continue
    processed.add(bone)
    processed.add(src)
    if (!selected || (selected.has(bone) && selected.has(src))) pairs.push([bone, src])
  }
  // Centre-line bones (spine, neck, head) have no partner: each is its own mirror, so a head turned to the
  // left ends up turned to the right.
  for (const bone of centreLineBones(processed)) {
    if (!selected || selected.has(bone)) pairs.push([bone, bone])
  }

  // Each affected bone's new world rotation is self-contained (its own rest
  // + its counterpart's rest/current), so it doesn't matter that a bone and
  // its parent might both be mirrored — no ordering dependency here.
  const newWorldMap = new Map()
  for (const [a, b] of pairs) {
    for (const [target, source] of a === b ? [[a, a]] : [[a, b], [b, a]]) {
      const restW = restWorld.get(target)
      const restSrcW = restWorld.get(source)
      const curSrcW = currentWorld.get(source)
      if (!restW || !restSrcW || !curSrcW) continue
      const deltaWorld = curSrcW.clone().multiply(restSrcW.clone().invert())
      const mirrored = mirrorQuatAcrossX(deltaWorld)
      newWorldMap.set(target, mirrored.multiply(restW))
    }
  }

  const changes = resolveLocalsFromWorld(newWorldMap, restWorld)
  if (changes.length) pushUndo(changes)
  updateBoneHelpers()
  notifyPoseChange()
  p.requestRender()
  return changes.length
}

// Average each pair's rest-relative rotation, reflected across the centre
// plane, then apply that shared result to both sides. Centre bones are
// averaged with their own reflection so the entire character becomes
// symmetrical. Paired limbs are reconciled in world space (see
// mirrorQuatAcrossX) for the same reason mirrorPose is.
export function symmetrisePose(strategy = 'average') {
  if (!p.model || p.bones.length === 0) return 0
  const snapshot = new Map(p.bones.map((b) => [b, b.quaternion.clone()]))
  const restWorld = computeRootRelativeWorldQuats(p.restQuats)
  const currentWorld = isolatedCurrentWorldQuats(snapshot, restWorld)

  const processed = new Set()
  const changes = []
  const newWorldMap = new Map()

  for (const bone of p.bones) {
    if (processed.has(bone)) continue
    const counterpartName = mirrorBoneName(bone.name)
    const counterpart = counterpartName ? p.boneMap.get(counterpartName) : null

    if (!counterpart || counterpart === bone) {
      // Centreline bone (spine, hips, head…): no side-mismatch to reconcile,
      // so this stays a plain local-space average toward zero deflection.
      processed.add(bone)
      const rest = p.restQuats.get(bone)
      const current = snapshot.get(bone)
      if (!rest || !current) continue
      const delta = rest.clone().invert().multiply(current)
      const target = strategy === 'average' ? delta.clone().slerp(new THREE.Quaternion(), 0.5) : new THREE.Quaternion()
      const after = rest.clone().multiply(target)
      if (!bone.quaternion.equals(after)) {
        changes.push({ bone, before: bone.quaternion.clone(), after })
        bone.quaternion.copy(after)
      }
      continue
    }

    processed.add(bone)
    processed.add(counterpart)

    // Normalize which of the pair is "left" so the left/right strategy
    // options mean what they say, regardless of iteration order.
    const boneIsLeft = sideKey(bone.name)?.side === 'left'
    const left = boneIsLeft ? bone : counterpart
    const right = boneIsLeft ? counterpart : bone

    const restLeftW = restWorld.get(left)
    const restRightW = restWorld.get(right)
    const curLeftW = currentWorld.get(left)
    const curRightW = currentWorld.get(right)
    if (!restLeftW || !restRightW || !curLeftW || !curRightW) continue

    // Express both sides' motion in the SAME (left) convention so they can
    // be compared/averaged directly.
    const deltaLeft = curLeftW.clone().multiply(restLeftW.clone().invert())
    const deltaRightAsLeft = mirrorQuatAcrossX(curRightW.clone().multiply(restRightW.clone().invert()))

    const shared =
      strategy === 'left' ? deltaLeft
      : strategy === 'right' ? deltaRightAsLeft
      : deltaLeft.clone().slerp(deltaRightAsLeft, 0.5)

    newWorldMap.set(left, shared.clone().multiply(restLeftW))
    newWorldMap.set(right, mirrorQuatAcrossX(shared).multiply(restRightW))
  }

  changes.push(...resolveLocalsFromWorld(newWorldMap, restWorld))

  if (changes.length) pushUndo(changes)
  updateBoneHelpers()
  notifyPoseChange()
  p.requestRender()
  return changes.length
}

// Apply a parsed pose (validated) as one undoable batch. Bones absent from this
// rig are skipped. Returns { applied, missing } for UI feedback.
export function applyPose(json) {
  validatePose(json)
  const changes = []
  const missing = []
  for (const [name, q] of Object.entries(json.bones)) {
    const bone = p.boneMap.get(name)
    if (!bone) {
      missing.push(name)
      continue
    }
    if (json.positionOffsets) {
      for (const [name] of Object.entries(json.bones)) {
        const bone = p.boneMap.get(name)
        const rest = bone && p.restPositions.get(bone)
        if (!rest) continue
        const offset = json.positionOffsets[name]
        const after = rest.clone()
        if (offset) after.add(new THREE.Vector3().fromArray(offset))
        if (!bone.position.equals(after)) {
          changes.push({ bone, property: 'position', before: bone.position.clone(), after })
          bone.position.copy(after)
        }
      }
    }
    const after = new THREE.Quaternion(q[0], q[1], q[2], q[3])
    if (!bone.quaternion.equals(after)) {
      changes.push({ bone, before: bone.quaternion.clone(), after })
      bone.quaternion.copy(after)
    }
  }
  if (missing.length) {
    console.warn(`Pose: skipped ${missing.length} bone(s) not in this rig:`, missing)
  }
  if (changes.length) pushUndo(changes)
  updateBoneHelpers()
  syncGizmoAfterPose()
  notifyPoseChange()
  p.requestRender()
  return { applied: Object.keys(json.bones).length - missing.length, missing }
}

export function getPose() {
  return poseToJSON(p.bones, p.restPositions)
}

// The same for any loaded character, without making it the one being posed.
export function getPoseOfModel(model) {
  return poseToJSON(model.bones || [], model.__poseRestPositions || new Map())
}

export function undo() {
  const batch = p.undoStack.pop()
  if (!batch) return
  for (const { bone, property, before } of batch) bone[property || 'quaternion'].copy(before)
  markHistoryAction(batch)
  p.redoStack.push(batch)
  updateBoneHelpers()
  syncGizmoAfterPose()
  notifyPoseChange()
  p.requestRender()
}

export function redo() {
  const batch = p.redoStack.pop()
  if (!batch) return
  for (const { bone, property, after } of batch) bone[property || 'quaternion'].copy(after)
  markHistoryAction(batch)
  p.undoStack.push(batch)
  updateBoneHelpers()
  syncGizmoAfterPose()
  notifyPoseChange()
  p.requestRender()
}

export function disposePosing() {
  const dom = p.renderer && p.renderer.domElement
  if (dom) {
    dom.removeEventListener('pointerdown', p._onPointerDown)
    dom.removeEventListener('pointerup', p._onPointerUp)
    dom.removeEventListener('pointermove', p._onPointerMove)
  }
  if (p._onKeyChange) {
    window.removeEventListener('keydown', p._onKeyChange)
    window.removeEventListener('keyup', p._onKeyChange)
    p._onKeyChange = null
  }
  clearPoseModel()
  if (p.helper) {
    p.scene.remove(p.helper)
    p.helper = null
  }
  if (p.transform) {
    p.transform.dispose()
    p.transform = null
  }
  if (p.ikProxy) {
    p.scene.remove(p.ikProxy)
    p.ikProxy = null
  }
  if (p.rotatePivot) {
    p.scene.remove(p.rotatePivot)
    p.rotatePivot = null
  }
  p.scene = null
  p.camera = null
  p.renderer = null
  p.controls = null
}

// --- internals ---------------------------------------------------------------

function pushUndo(batch) {
  pushUndoBatch('bone', batch)
}

function syncGizmoAfterPose() {
  if (p.enabled && !p.suspended && p.selected && p.transform) attachGizmoToSelected()
}

function notifyPoseChange() {
  if (p.onPoseChange) p.onPoseChange()
}

// The effective gizmo snap: the checkbox setting, inverted while Shift is held.
function applyRotationSnap() {
  if (!p.transform) return
  const snapOn = p.shiftHeld ? !p.snapDeg : !!p.snapDeg
  p.transform.setRotationSnap(snapOn ? THREE.MathUtils.degToRad(p.snapDeg || SNAP_DEG) : null)
}

function mirrorBoneName(name) {
  const info = sideKey(name)
  if (!info) return null
  for (const candidate of p.bones) {
    const other = sideKey(candidate.name)
    if (other && other.side !== info.side && other.key === info.key) return candidate.name
  }
  return null
}

function sideKey(name) {
  let normalized = name.toLowerCase()
  let side = null
  if (/left/.test(normalized)) {
    side = 'left'
    normalized = normalized.replace(/left/g, '{side}')
  } else if (/right/.test(normalized)) {
    side = 'right'
    normalized = normalized.replace(/right/g, '{side}')
  } else {
    const marker = /(^|[._-])([lr])(?=$|[._-])/.exec(normalized)
    if (!marker) return null
    side = marker[2] === 'l' ? 'left' : 'right'
    normalized = normalized.replace(marker[0], `${marker[1]}{side}`)
  }
  normalized = normalized.replace(/([._-])\d+$/g, '')
  return { side, key: normalized }
}

// Exposed mainly so the IK solve can be exercised directly (drag simulation
// in tests, or future scripting) without going through a simulated pointer
// drag on the TransformControls widget. The real gizmo path sets
// p.ikProxy.position itself (that's literally what dragging it does) and
// just calls solveIk() from the 'objectChange' listener above.
export function debugMoveSelectedBoneToward(worldPos) {
  if (!p.ikProxy) return null
  p.ikProxy.position.copy(worldPos)
  moveSelectedTowardProxy()
  return p.ikProxy.position.clone()
}

function canMoveHip(bone) {
  return !!bone && !p.lockHipMovement && bone === p.hipBone
}

function isDescendantOf(node, ancestor) {
  for (let parent = node.parent; parent; parent = parent.parent) {
    if (parent === ancestor) return true
  }
  return false
}

function hipMoveSetup(hip) {
  const candidates = p.bones.filter((bone) => isDescendantOf(bone, hip))
  const find = (slot, ancestor = hip) => candidates.find((bone) =>
    slotFor(bone) === slot && isDescendantOf(bone, ancestor))
  const limbs = []
  for (const side of ['L', 'R']) {
    for (const [upper, lower, end] of [
      ['upperLeg', 'lowerLeg', 'foot'],
      ['upperArm', 'lowerArm', 'hand'],
    ]) {
      const root = find(`${upper}.${side}`)
      const lowerBone = root && find(`${lower}.${side}`, root)
      const endBone = root && find(`${end}.${side}`, lowerBone || root)
      const mid = lowerBone || endBone
      const tip = endBone || mid
      if (root && mid && tip) limbs.push({ root, mid, tip })
    }
  }
  const torso = candidates.filter((bone) => ['spine', 'chest'].includes(slotFor(bone)))
  const neck = find('neck')
  let tip = neck || find('head') || torso.slice().sort((a, b) => boneDepth(b) - boneDepth(a))[0]
  function torsoChain(target) {
    const chain = []
    for (let bone = target?.parent; bone && bone !== hip; bone = bone.parent) {
      if (bone.isBone && ['spine', 'chest'].includes(slotFor(bone))) chain.push(bone)
    }
    return chain
  }
  let chain = torsoChain(tip)
  if (!chain.length) {
    const shoulder = candidates.find((bone) => /^(shoulder|upperArm)\.[LR]$/.test(slotFor(bone) || '') && torsoChain(bone).length)
    if (shoulder) {
      tip = shoulder
      chain = torsoChain(tip)
    }
  }
  return { limbs, torso: chain.length ? { tip, chain } : null }
}

function hipMoveJoints(hip) {
  const setup = hipMoveSetup(hip)
  return [
    ...(setup.torso?.chain || []),
    ...setup.limbs.flatMap(({ root, mid, tip }) => [root, mid, tip]),
  ]
}

function beginHipMove(hip) {
  p.model.root.updateWorldMatrix(true, true)
  const setup = hipMoveSetup(hip)
  const anchors = [...(setup.torso ? [setup.torso] : []), ...setup.limbs]
  for (const anchor of anchors) {
    anchor.target = anchor.tip.getWorldPosition(new THREE.Vector3())
    if (anchor.root) {
      anchor.worldRotation = anchor.tip.getWorldQuaternion(new THREE.Quaternion())
      anchor.midTarget = anchor.mid.getWorldPosition(new THREE.Vector3())
      anchor.length = anchor.root.getWorldPosition(new THREE.Vector3()).distanceTo(anchor.midTarget) +
        anchor.midTarget.distanceTo(anchor.target)
      anchor.hint = new THREE.Vector3(0, 0, slotFor(anchor.root)?.startsWith('upperLeg') ? 1 : -1)
        .transformDirection(p.model.root.matrixWorld)
    }
  }
  const joints = [
    ...(setup.torso?.chain || []),
    ...setup.limbs.flatMap(({ root, mid, tip }) => [root, mid, tip]),
  ]
  return {
    hip,
    startWorld: hip.getWorldPosition(new THREE.Vector3()),
    positions: new Map([hip, ...setup.limbs.flatMap(({ mid, tip }) => [mid, tip])]
      .map((bone) => [bone, bone.position.clone()])),
    rotations: new Map(joints.map((bone) => [bone, bone.quaternion.clone()])),
    ...setup,
  }
}

function hipAnchorTarget(anchor, hip, selected, offset) {
  const movesWithSelection = selected.some((bone) => bone !== hip &&
    (bone === anchor.tip || isDescendantOf(anchor.tip, bone)))
  return movesWithSelection ? anchor.target.clone().add(offset) : anchor.target
}

// Allow at most one percent of a limb's length for the numerical IK residual.
const HIP_ANCHOR_TOLERANCE = 0.01

function solveHipLimb(limb, target, midTarget) {
  const { root, mid, tip } = limb
  if (mid === tip) {
    ccdSolve([root], tip, target, 12, false)
  } else {
    const rootBefore = root.quaternion.clone()
    const midBefore = mid.quaternion.clone()
    const rootPosition = root.getWorldPosition(new THREE.Vector3())
    const axis = target.clone().sub(rootPosition).normalize()
    const perpendicular = midTarget.clone().sub(rootPosition)
    perpendicular.addScaledVector(axis, -perpendicular.dot(axis))
    const bends = [midTarget, midTarget.clone().addScaledVector(perpendicular, -2)]
    const tolerance = Math.max(limb.length * HIP_ANCHOR_TOLERANCE, 1e-6)
    let best = null
    for (const bendTarget of bends) {
      root.quaternion.copy(rootBefore)
      mid.quaternion.copy(midBefore)
      root.updateWorldMatrix(true, true)
      solveTwoBone(root, mid, tip, target, { hint: limb.hint, bendTarget })
      clampBoneLocal(root)
      clampBoneLocal(mid)
      root.updateWorldMatrix(true, true)
      if (tip.getWorldPosition(new THREE.Vector3()).distanceTo(target) > tolerance * 0.1) {
        ccdSolve([mid, root], tip, target, 12, false)
      }
      const error = tip.getWorldPosition(new THREE.Vector3()).distanceTo(target)
      const jointError = mid.getWorldPosition(new THREE.Vector3()).distanceTo(midTarget)
      if (!best || (error <= tolerance && best.error <= tolerance
        ? jointError < best.jointError
        : error < best.error)) {
        best = { error, jointError, root: root.quaternion.clone(), mid: mid.quaternion.clone() }
      }
    }
    root.quaternion.copy(best.root)
    mid.quaternion.copy(best.mid)
    root.updateWorldMatrix(true, true)
  }
  const parentRotation = tip.parent.getWorldQuaternion(new THREE.Quaternion())
  tip.quaternion.copy(parentRotation.invert().multiply(limb.worldRotation))
  tip.updateWorldMatrix(true, true)
  return tip.getWorldPosition(new THREE.Vector3()).distanceTo(target) / Math.max(limb.length, 1e-6)
}

function applyHipMove(state, target, selected) {
  const { hip } = state
  for (const [bone, position] of state.positions) bone.position.copy(position)
  for (const [bone, quat] of state.rotations) bone.quaternion.copy(quat)
  const offset = target.clone().sub(state.startWorld)
  if (offset.lengthSq() <= 1e-16) {
    hip.updateWorldMatrix(true, true)
    return 0
  }
  const localTarget = target.clone()
  if (hip.parent) hip.parent.worldToLocal(localTarget)
  hip.position.copy(localTarget)
  hip.updateWorldMatrix(true, true)
  if (state.torso) ccdSolve(state.torso.chain, state.torso.tip, hipAnchorTarget(state.torso, hip, selected, offset), IK_ITERATIONS, false)
  let worstError = 0
  for (const limb of state.limbs) {
    const movesWithSelection = selected.some((bone) => bone !== hip &&
      (bone === limb.tip || isDescendantOf(limb.tip, bone)))
    const limbTarget = hipAnchorTarget(limb, hip, selected, offset)
    const midTarget = movesWithSelection ? limb.midTarget.clone().add(offset) : limb.midTarget
    worstError = Math.max(worstError, solveHipLimb(limb, limbTarget, midTarget))
  }
  return worstError
}

function moveHipTo(state, target, selected = []) {
  const desired = target.clone()
  let error = applyHipMove(state, desired, selected)
  if (p.hipMovementMode === 'limit' && error > HIP_ANCHOR_TOLERANCE) {
    let low = 0
    let high = 1
    const offset = desired.clone().sub(state.startWorld)
    for (let i = 0; i < 9; i++) {
      const middle = (low + high) / 2
      error = applyHipMove(state, state.startWorld.clone().addScaledVector(offset, middle), selected)
      if (error <= HIP_ANCHOR_TOLERANCE) low = middle
      else high = middle
    }
    applyHipMove(state, state.startWorld.clone().addScaledVector(offset, low), selected)
  }
  updateBoneHelpers()
  return state.hip.getWorldPosition(new THREE.Vector3())
}

function moveSelectedTowardProxy() {
  if (canMoveHip(p.selected)) {
    const actual = moveHipTo(p.hipDragBefore || beginHipMove(p.selected), p.ikProxy.position)
    p.ikProxy.position.copy(actual)
  }
  else solveIk()
}

function hipMoveChanges(state) {
  const changes = []
  for (const [bone, before] of state.positions) {
    if (!bone.position.equals(before)) changes.push({ bone, property: 'position', before, after: bone.position.clone() })
  }
  for (const [bone, before] of state.rotations) {
    if (!bone.quaternion.equals(before)) changes.push({ bone, before, after: bone.quaternion.clone() })
  }
  return changes
}

function commitHipMoveUndo(state) {
  const changes = hipMoveChanges(state)
  if (changes.length) pushUndo(changes)
}

function commitDragUndo() {
  if (!p.selected || !p.dragBefore) return
  const after = p.selected.quaternion.clone()
  if (!after.equals(p.dragBefore)) {
    pushUndo([{ bone: p.selected, before: p.dragBefore, after }])
  }
  p.dragBefore = null
}

// The ancestor joints an IK move on `effector` is allowed to swing: nearest
// first, stopping at IK_CHAIN_LINKS or as soon as an ancestor isn't itself a
// limb joint (spine/chest/hips/neck/head, or anything unclassified). A bone
// rotating its own joint doesn't move ITS OWN position — only its ancestors'
// rotations do — so the effector bone itself is never part of the chain.
function buildIkChain(effector) {
  const chain = []
  let b = effector.parent
  while (b && b.isBone && p.boneMap.has(b.name) && chain.length < IK_CHAIN_LINKS) {
    if (!p.looseIk) {
      const slot = slotFor(b)
      const role = slot ? slot.split('.')[0] : null
      if (!IK_LIMB_ROLES.has(role)) break
    }
    chain.push(b)
    b = b.parent
  }
  return chain
}

// Walk DOWN from a limb-root bone (upper arm/leg) toward the tip of that same
// limb (hand/foot), following the single-child chain that exists before any
// finger/toe branching starts. Used only as a *position reference* for CCD
// when the clicked bone itself has to be the thing that rotates (see
// selectBone) — dragging "upper arm" needs something to visibly reach for the
// target with, and the upper arm bone's own origin never moves (it's pinned
// at the shoulder), so the hand's position is what the drag should actually
// aim.
function findLimbTip(bone) {
  let cur = bone
  for (let i = 0; i < 12; i++) {
    // hard cap: guards against any unusual rig producing a cycle-like walk
    const slot = slotFor(cur)
    const role = slot ? slot.split('.')[0] : null
    if (role === 'hand' || role === 'foot') return cur
    const kids = cur.children.filter((c) => c.isBone && p.boneMap.has(c.name))
    if (!kids.length) return cur
    cur = kids[0] // no branching before hand/foot in a normal rig, so this is unambiguous
  }
  return cur
}

const _effPos = new THREE.Vector3()
const _jPos = new THREE.Vector3()
const _toEff = new THREE.Vector3()
const _toTarget = new THREE.Vector3()
const _jWorldQuat = new THREE.Quaternion()
const _parentWorldQuat = new THREE.Quaternion()
const _deltaQuat = new THREE.Quaternion()
const _newWorldQuat = new THREE.Quaternion()

// CCD (cyclic coordinate descent): for each joint in the chain (nearest to
// the moved bone first), swing it so the vector from the joint to the bone
// points at the target instead, then clamp it to its limb limits and move on.
// Repeat a handful of passes to converge. If the target is farther than the
// chain can reach, this just leaves the limb fully extended toward it rather
// than doing anything unnatural — reach and per-joint limits are the only
// "budget", exactly like a real arm or leg.
function solveIk() {
  const effector = p.selected
  if (!effector || !p.model) return
  // Normally the effector's own position is what CCD tries to move — its
  // ancestors rotate, it doesn't. In the self-inclusive-chain case (see
  // ikSetupFor) the effector IS one of the joints being rotated, so its own
  // position barely changes; the limb's actual tip is what the drag should
  // be judged against instead.
  const posRef = p.ikTipRef || effector
  ccdSolve(p.ikChain, posRef, p.ikProxy.position) // ikProxy is a scene-root child, so this IS its world position
  // Keep the gizmo glued to the bone it's actually moving, rather than
  // letting it drift toward wherever the mouse currently is. Without this,
  // dragging past the chain's reach (or dragging a bone with no eligible
  // chain at all — e.g. the hips) leaves the handle sliding further and
  // further from the model the longer the drag continues, since nothing
  // was otherwise pulling the proxy itself back toward the actual result.
  posRef.getWorldPosition(p.ikProxy.position)
}

// One CCD solve: swing each joint of `chain` so `posRef` heads for `target`.
function ccdSolve(chain, posRef, target, iterations = IK_ITERATIONS, refresh = true) {
  if (!chain.length) return
  for (let iter = 0; iter < iterations; iter++) {
    for (const joint of chain) {
      posRef.getWorldPosition(_effPos)
      joint.getWorldPosition(_jPos)
      _toEff.copy(_effPos).sub(_jPos)
      _toTarget.copy(target).sub(_jPos)
      if (_toEff.lengthSq() < 1e-10 || _toTarget.lengthSq() < 1e-10) continue
      _toEff.normalize()
      _toTarget.normalize()
      _deltaQuat.setFromUnitVectors(_toEff, _toTarget)

      joint.getWorldQuaternion(_jWorldQuat)
      _newWorldQuat.copy(_deltaQuat).multiply(_jWorldQuat)
      if (joint.parent) joint.parent.getWorldQuaternion(_parentWorldQuat)
      else _parentWorldQuat.identity()
      joint.quaternion.copy(_parentWorldQuat.invert().multiply(_newWorldQuat))

      clampBoneLocal(joint) // each step stays inside the joint's natural range
      joint.updateWorldMatrix(true, true) // so the next joint/iteration sees the new pose
    }
  }
  if (refresh) updateBoneHelpers()
}

// --- Group Move -------------------------------------------------------------
// With several bones selected, Move drags them all by the same offset: each
// bone gets its own IK solve toward (where it started + the pivot's offset), so
// e.g. both hands follow one drag. Bones are solved parents-first and over two
// passes so a selected bone sitting on another's chain still ends up on target.
// The unlocked hip also solves its torso and limbs toward their initial positions.
const _gDelta = new THREE.Vector3()
const _gTarget = new THREE.Vector3()

function boneDepth(bone) {
  let d = 0
  for (let b = bone.parent; b; b = b.parent) d++
  return d
}

function beginGroupMoveDrag() {
  const entries = []
  const affected = new Set()
  const movingHip = p.selectedBones.find(canMoveHip)
  for (const bone of [...p.selectedBones].sort((a, b) => boneDepth(a) - boneDepth(b))) {
    const setup = ikSetupFor(bone)
    const chain = movingHip ? setup.chain.filter((joint) => joint !== movingHip) : setup.chain
    const { tipRef } = setup
    const posRef = tipRef || bone
    const hip = canMoveHip(bone) ? bone : null
    entries.push({ chain, posRef, hip, start: (hip || posRef).getWorldPosition(new THREE.Vector3()) })
    for (const joint of chain) affected.add(joint)
  }
  const before = new Map()
  for (const joint of affected) before.set(joint, joint.quaternion.clone())
  const hipMove = movingHip ? beginHipMove(movingHip) : null
  p.groupMove = { pivotStart: p.rotatePivot.position.clone(), entries, before, hipMove }
}

function applyGroupMove() {
  const g = p.groupMove
  if (!g) return
  _gDelta.copy(p.rotatePivot.position).sub(g.pivotStart)
  if (g.hipMove) {
    for (const [bone, quat] of g.before) bone.quaternion.copy(quat)
    const actual = moveHipTo(g.hipMove, g.hipMove.startWorld.clone().add(_gDelta), p.selectedBones)
    _gDelta.copy(actual).sub(g.hipMove.startWorld)
    p.rotatePivot.position.copy(g.pivotStart).add(_gDelta)
  }
  for (let pass = 0; pass < 2; pass++) {
    for (const e of g.entries) {
      if (e.hip) continue
      _gTarget.copy(e.start).add(_gDelta)
      ccdSolve(e.chain, e.posRef, _gTarget)
    }
  }
}

function commitGroupMoveUndo() {
  const g = p.groupMove
  p.groupMove = null
  if (!g) return
  const changes = []
  if (g.hipMove) changes.push(...hipMoveChanges(g.hipMove))
  for (const [bone, before] of g.before) {
    if (g.hipMove?.rotations.has(bone)) continue
    const after = bone.quaternion.clone()
    if (!after.equals(before)) changes.push({ bone, before, after })
  }
  if (changes.length) pushUndo(changes)
  centerGroupPivot() // glue the widget to where the group ended up
}

// Park the shared pivot at the group's average world position, un-rotated.
function centerGroupPivot() {
  if (p.selectedBones.length < 2) return
  const center = new THREE.Vector3()
  for (const b of p.selectedBones) center.add(b.getWorldPosition(new THREE.Vector3()))
  p.rotatePivot.position.copy(center.divideScalar(p.selectedBones.length))
  p.rotatePivot.quaternion.identity()
  p.rotatePivot.updateMatrixWorld(true)
}

function commitIkDragUndo() {
  const before = p.ikDragBefore
  p.ikDragBefore = null
  if (!before) return
  const changes = []
  for (const [bone, beforeQuat] of before) {
    const after = bone.quaternion.clone()
    if (!after.equals(beforeQuat)) changes.push({ bone, before: beforeQuat, after })
  }
  if (changes.length) pushUndo(changes)
}

// Test hooks: TransformControls' own axis hit-testing needs real WebGL
// raycasting to exercise from a unit test, so tests instead set the axis
// directly and replay the dragging-changed/objectChange events a real drag
// would fire — exactly what onPointerUp's click-vs-drag logic reacts to.
export function setGizmoAxisForTest(axis) {
  if (p.transform) p.transform.axis = axis
}
export function simulateGizmoDragForTest(actuallyMoved) {
  if (!p.transform) return
  p.transform.dispatchEvent({ type: 'dragging-changed', value: true })
  if (actuallyMoved) p.transform.dispatchEvent({ type: 'objectChange' })
  p.transform.dispatchEvent({ type: 'dragging-changed', value: false })
}
// Same idea as above, specifically for a multi-bone (group-rotate) drag: the
// rotate pivot's own gizmo mouseDown/mouseUp bracket the drag (that's what
// snapshots each bone's starting orientation and later batches the undo), so
// unlike simulateGizmoDragForTest this fires those too, in the right order.
export function simulateGroupRotateForTest(deltaQuat) {
  if (!p.transform || p.selectedBones.length <= 1) return
  p.transform.dispatchEvent({ type: 'dragging-changed', value: true })
  p.transform.dispatchEvent({ type: 'mouseDown' })
  p.rotatePivot.quaternion.copy(deltaQuat)
  p.transform.dispatchEvent({ type: 'objectChange' })
  p.transform.dispatchEvent({ type: 'mouseUp' })
  p.transform.dispatchEvent({ type: 'dragging-changed', value: false })
}

// Same idea for a multi-bone Move drag: the pivot is dragged by `offset`.
export function simulateGroupMoveForTest(offset) {
  if (!p.transform || p.selectedBones.length <= 1) return
  p.transform.dispatchEvent({ type: 'dragging-changed', value: true })
  p.transform.dispatchEvent({ type: 'mouseDown' })
  p.rotatePivot.position.add(offset)
  p.transform.dispatchEvent({ type: 'objectChange' })
  p.transform.dispatchEvent({ type: 'mouseUp' })
  p.transform.dispatchEvent({ type: 'dragging-changed', value: false })
}

export function simulateSingleMoveForTest(target) {
  if (!p.transform || p.selectedBones.length !== 1) return
  const control = p.transform._parts.translate
  control.dispatchEvent({ type: 'mouseDown' })
  p.ikProxy.position.copy(target)
  control.dispatchEvent({ type: 'objectChange' })
  control.dispatchEvent({ type: 'mouseUp' })
}

function onPointerDown(e) {
  // Record where the press started and whether it landed on a gizmo axis, so
  // pointerup can tell a bone-pick from a gizmo-drag or an orbit-drag.
  p.pointerDown = { x: e.clientX, y: e.clientY, axis: p.transform ? p.transform.axis : null }
  p.gizmoMovedDuringDrag = false

  // Ctrl/Cmd OR Shift held (and not grabbing the gizmo) arms a possible
  // box-select — confirmed as one in onPointerUp only if the drag actually
  // travels past DRAG_SLOP_PX (the SAME threshold/metric normal click-vs-
  // drag detection uses below, so a shaky click can't accidentally read as
  // a tiny box-select one way and a plain click the other); a modifier-click
  // that barely moves still falls through to the normal single-bone
  // "additive" pick below. Shift is
  // included here (not just Ctrl) because on macOS, Ctrl+click/drag is the
  // system's own "secondary click" gesture and isn't reliably delivered as a
  // normal left-button drag in every browser — Shift+drag always works.
  if (
    e.button === 0 &&
    (e.ctrlKey || e.metaKey || e.shiftKey) &&
    p.enabled &&
    !p.suspended &&
    p.viewMode === 'bones' &&
    (!p.transform || p.transform.axis === null)
  ) {
    p.marquee = { x0: e.clientX, y0: e.clientY }
    if (p.controls) p.controls.enabled = false
  }
}

function onPointerUp(e) {
  const down = p.pointerDown
  p.pointerDown = null

  if (p.marquee) {
    const { x0, y0 } = p.marquee
    p.marquee = null
    hideMarquee()
    if (p.controls) p.controls.enabled = !p.controls.locked
    if (Math.abs(e.clientX - x0) + Math.abs(e.clientY - y0) > DRAG_SLOP_PX) {
      // A real box-select drag — resolve it and skip the normal single-pick
      // logic below entirely.
      const rect = p.renderer.domElement.getBoundingClientRect()
      const rx0 = x0 - rect.left
      const ry0 = y0 - rect.top
      const rx1 = e.clientX - rect.left
      const ry1 = e.clientY - rect.top
      const names = []
      for (const bone of p.pickable) {
        bone.getWorldPosition(_v).project(p.camera)
        if (_v.z > 1) continue // behind the camera
        const sx = (_v.x * 0.5 + 0.5) * rect.width
        const sy = (-_v.y * 0.5 + 0.5) * rect.height
        if (pointInRect(sx, sy, rx0, ry0, rx1, ry1)) names.push(bone.name)
      }
      if (p.onSelectMany) p.onSelectMany(names, e.shiftKey)
      return
    }
    // Too small to count as a drag — fall through and treat it as a plain
    // (Ctrl-held, so additive) click instead.
  }

  if (p.suspended || !p.enabled) return // no picking while animation plays or mode is off
  if (!down || e.button !== 0) return
  // TransformControls' handles have a generous invisible pick region (bigger
  // than what's actually drawn) so they're easy to grab — but that padding
  // also swallows clicks aimed at a bone dot or region that merely sits near
  // the gizmo, not on it. A real drag always moves something (that's what
  // dragging IS), so only treat the click as "gizmo, not a pick" once
  // objectChange has actually fired; a press-and-release with no resulting
  // rotation/move falls through to the normal bone/region pick below.
  if (down.axis !== null && p.gizmoMovedDuringDrag) return // was actually dragging the gizmo
  if (Math.abs(e.clientX - down.x) + Math.abs(e.clientY - down.y) > DRAG_SLOP_PX) return // orbit-drag

  if (p.viewMode === 'parts') {
    if (!p.overlayVisible || !p.partMeshes.length) return
    // Reuse the hover result for a snappy click, except for dangle/cloth regions where the exact bone matters.
    const cached = p.hoverRegion && !p.physicsOnly ? p.hoverRegion : null
    selectRegion(cached || pickPartRegion(e), e.shiftKey || e.ctrlKey || e.metaKey)
    return
  }

  if (!p.points || p.points.visible === false) return
  const name = pickBoneName(e)
  const additive = e.shiftKey || e.ctrlKey || e.metaKey
  p.onSelect(name, additive) // null name on empty-space click → deselect
}

// Live hover highlight for Parts view — brightens the region under the
// pointer so it's obvious what a click will select, before committing to it.
// Also drives the box-select rectangle while a marquee drag (Ctrl/Cmd-drag)
// is in progress.
function onPointerMove(e) {
  if (p.marquee) {
    const container = p.renderer.domElement.parentElement
    if (container) {
      const rect = container.getBoundingClientRect()
      showMarquee(container, p.marquee.x0 - rect.left, p.marquee.y0 - rect.top, e.clientX - rect.left, e.clientY - rect.top)
    }
    return
  }

  if (!p.enabled || p.suspended || p.viewMode !== 'parts' || !p.overlayVisible || !p.partMeshes.length) {
    p.hoverPending = null
    if (p.hoverRegion) {
      p.hoverRegion = null
      updatePartMaterials()
      p.requestViewRender()
    }
    return
  }
  // Skip hover picking while orbiting/dragging; otherwise coalesce to one CPU-skinned raycast per frame.
  if (e.buttons) {
    p.hoverPending = null
    return
  }
  const queued = !!p.hoverPending
  p.hoverPending = { clientX: e.clientX, clientY: e.clientY }
  if (queued) return
  requestAnimationFrame(() => {
    const ev = p.hoverPending
    p.hoverPending = null
    if (!ev || !p.enabled || p.viewMode !== 'parts' || !p.partMeshes.length) return
    const region = pickPartRegion(ev)
    if (region !== p.hoverRegion) {
      p.hoverRegion = region
      updatePartMaterials()
      p.requestViewRender()
    }
  })
}

// Resolve a body-part region click to its control bone and select it. The
// gizmo mode is left exactly as the user had it — clicking a limb doesn't
// force Move mode, since that's surprising if you were mid-way through
// rotating something. Move mode (IK) still works great on these bones if the
// user switches to it themselves; see selectBone's self-inclusive-chain
// fallback for the case where a bone has no ancestor limb joint to swing.
function selectRegion(regionKey, additive) {
  if (!regionKey) {
    p.onSelect(null)
    return
  }
  const controlName = regionKey === PHYSICS_REGION ? p.pickedBone?.name : p.regionControl.get(regionKey)
  p.onSelect(controlName || null, additive)
}

const _partRaycaster = new THREE.Raycaster()
const _partNdc = new THREE.Vector2()

// Raycast pick against the region overlay meshes (accurate even on a posed
// character — SkinnedMesh applies bone transforms during raycasting, not just
// on the GPU). Returns a region key or null.
function pickPartRegion(e) {
  const rect = p.renderer.domElement.getBoundingClientRect()
  _partNdc.x = ((e.clientX - rect.left) / rect.width) * 2 - 1
  _partNdc.y = -((e.clientY - rect.top) / rect.height) * 2 + 1
  _partRaycaster.setFromCamera(_partNdc, p.camera)
  // Only the overlays of the active mode are pickable: dangle/cloth ones, or everything else.
  const meshes = p.partMeshes.filter((pm) => (pm.region === PHYSICS_REGION) === p.physicsOnly).map((pm) => pm.mesh)
  const hits = _partRaycaster.intersectObjects(meshes, false)
  p.pickedBone = null
  if (!hits.length) return null
  const found = p.partMeshes.find((pm) => pm.mesh === hits[0].object)
  if (found && found.region === PHYSICS_REGION) {
    const vertexBone = found.mesh.userData.vertexBone
    p.pickedBone = (vertexBone && hits[0].face && vertexBone[hits[0].face.a]) || null
  }
  return found ? found.region : null
}

// Recolor/re-opacity the region materials for the current selection + hover.
// Cheap (one material per region) so this can run on every selection change
// and pointer move without needing to be throttled.
function updatePartMaterials() {
  if (!p.partMaterials.size) return
  const selectedRegion = p.selected ? resolveBoneRegion(p.selected) : null
  const idleOpacity = p.showAllHighlights ? PART_OPACITY.allSubtle : PART_OPACITY.idle
  for (const def of [...REGION_DEFS, PHYSICS_DEF]) {
    const mat = p.partMaterials.get(def.key)
    if (!mat) continue
    const isSelected = def.key === selectedRegion
    const isHover = def.key === p.hoverRegion
    if (def.key === PHYSICS_REGION) {
      mat.opacity = !p.physicsOnly ? 0 : isSelected ? PART_OPACITY.selected : isHover ? PHYSICS_OPACITY.hover : PHYSICS_OPACITY.shown
    } else {
      mat.opacity = p.physicsOnly ? 0 : isSelected ? PART_OPACITY.selected : isHover ? PART_OPACITY.hover : idleOpacity
    }
    mat.color.set(isSelected ? PART_SELECTED_COLOR : def.color)
  }
  // Regions that are fully transparent are skipped by the renderer entirely (picking ignores
  // visibility), instead of drawing ~20 skinned meshes every frame for nothing.
  for (const { region, mesh } of p.partMeshes) {
    const mat = p.partMaterials.get(region)
    mesh.visible = !!p.partsOn && !!mat && mat.opacity > 0
  }
}

// The region a bone belongs to, via the precomputed per-bone map (walks up to
// the nearest classified ancestor at build time — see buildBoneRegionMap).
function resolveBoneRegion(bone) {
  return p.boneRegionMap.get(bone) || null
}

// Classify a bone directly into a region by its canonical slot (bvh.js) —
// only for slots with an unambiguous mapping (SLOT_TO_REGION). Returns null
// for 'spine'/'chest' (handled by assignTorsoChainRegions) and for anything
// classifyBone itself doesn't recognise (fingers, twist correctives, facial
// bones…) — those get resolved by inheritance in buildBoneRegionMap.
function directRegionKeyForBone(bone) {
  const slot = slotFor(bone)
  if (!slot) return null
  return SLOT_TO_REGION.get(slot) || null
}

// A bone whose region comes from inheriting its parent's, rather than its own
// slot, needs one adjustment: children of a hand/foot are fingers/toes, not
// more "hand"/"foot" — otherwise a region built by inheritance would just be
// a bigger hand/foot with no separate finger/toe highlight at all.
function substituteChildRegion(parentRegion) {
  if (parentRegion === 'hand.L') return 'fingers.L'
  if (parentRegion === 'hand.R') return 'fingers.R'
  if (parentRegion === 'foot.L') return 'toes.L'
  if (parentRegion === 'foot.R') return 'toes.R'
  return parentRegion
}

// classifyBone reports every vertebra as plain 'spine' (or 'chest') — it has
// no way to know, from one bone's name alone, whether it's near the hips or
// near the shoulders. This splits the actual spine *chain* (ordered root to
// tip) into thirds: waist / lower torso / upper torso. Sided bones (e.g. a
// rig with only "L_Chest_01_Jnt"/"R_Chest_01_Jnt" and no unsided chest bone)
// are corrective, not chain members — they're excluded from the ordering and
// bucketed straight into 'upperTorso' — unless a rig has *only* sided
// spine/chest bones, in which case they're all that's available and are used
// as-is rather than leaving the torso with no regions at all.
// Mutates `direct` in place (a plain slot->region Map, pre-inheritance).
function assignTorsoChainRegions(direct) {
  const spineBones = p.bones.filter((b) => {
    const slot = slotFor(b)
    return slot === 'spine' || slot === 'chest'
  })
  if (!spineBones.length) return

  const unsided = spineBones.filter((b) => !detectSide(b.name.toLowerCase()))
  const sided = spineBones.filter((b) => detectSide(b.name.toLowerCase()))
  const chain = (unsided.length ? unsided : spineBones).slice().sort((a, b) => boneChainDepth(a) - boneChainDepth(b))

  const buckets = ['waist', 'lowerTorso', 'upperTorso']
  const n = chain.length
  chain.forEach((bone, i) => {
    const bucketIdx = Math.min(2, Math.floor((i * 3) / n))
    direct.set(bone, buckets[bucketIdx])
  })
  if (unsided.length) {
    for (const bone of sided) direct.set(bone, 'upperTorso')
  }
}

// Every bone gets a region: bones with an unambiguous slot get it directly
// (plus the spine/chest chain, bucketed by position — see
// assignTorsoChainRegions); everything else (fingers, toes, twist/volume
// correctives, sockets…) inherits its nearest already-resolved ancestor's
// region, so a highlighted region also covers its helper bones rather than
// leaving gaps in the overlay.
function buildBoneRegionMap() {
  const direct = new Map()
  for (const b of p.bones) {
    const region = directRegionKeyForBone(b)
    if (region) direct.set(b, region)
  }
  assignTorsoChainRegions(direct)
  // Dangle/cloth bones never classify on their own: they either inherit their parent's region (as if
  // they weren't on the mesh at all) or, when ignored, belong to no region.
  for (const b of p.bones) if (p.physicsNames.has(b.name)) direct.delete(b)

  const final = new Map()
  function resolve(bone) {
    if (final.has(bone)) return final.get(bone)
    final.set(bone, null) // guard against cycles while resolving
    let region = direct.get(bone) || null
    if (!region && p.ignorePhysics && p.physicsNames.has(bone.name)) {
      final.set(bone, null)
      return null
    }
    if (!region) {
      const parent = bone.parent && bone.parent.isBone && p.boneMap.has(bone.parent.name) ? bone.parent : null
      region = substituteChildRegion(parent ? resolve(parent) : null)
    }
    final.set(bone, region)
    return region
  }
  for (const b of p.bones) resolve(b)
  if (p.physicsOnly) for (const b of p.bones) if (p.physicsNames.has(b.name)) final.set(b, PHYSICS_REGION)
  assignFingerSegments(final)
  return final
}

// --- finger segments ---------------------------------------------------------------------------------------
// Bones that inherited 'fingers.L/R' from the hand are split into one region per finger and segment. A finger
// is a chain of bones starting at a bone whose parent isn't itself a finger bone; its segments are numbered 1-3
// from the knuckle outwards (anything past the third, e.g. a tip/end bone, joins segment 3). Palm and
// metacarpal helper bones are skipped (they keep the general fingers region), except the thumb's, which counts.
// Which finger a chain is comes from the bone names (thumb/index/middle/ring/pinky/little), and when the rig
// doesn't name its fingers, from where its five chains sit on the hand.
const FINGER_NAME_TESTS = [
  ['thumb', /thumb/],
  ['index', /index/],
  ['middle', /middle|(^|[^a-z])mid([^a-z]|$)/],
  ['ring', /(?<!st|sp)ring/],
  ['pinky', /pinky|pinkie|little/],
]

function fingerTypeFromName(name) {
  const n = name.toLowerCase()
  for (const [type, re] of FINGER_NAME_TESTS) if (re.test(n)) return type
  return null
}

function isFingerHelperBone(bone) {
  const n = bone.name.toLowerCase()
  return /palm|carpal/.test(n) && !/thumb/.test(n)
}

// Finger types for chains whose bones carry no finger names, from the hand-local layout of their first bones.
// Returns an array of types (one per chain) or null if the layout isn't a recognisable hand.
function fingerTypesByLayout(hand, chains) {
  if (!hand || chains.length !== 5) return null
  hand.updateWorldMatrix(true, false)
  const local = (bone) => hand.worldToLocal(bone.getWorldPosition(new THREE.Vector3()))
  const info = chains.map((chain) => {
    const root = chain[0]
    const next = chain[1] || null
    const a = local(root)
    const dir = next ? local(next).sub(a) : new THREE.Vector3()
    return { a, dir: dir.lengthSq() > 1e-12 ? dir.normalize() : null }
  })
  // lateral axis = the line through the two roots furthest apart
  let ends = [0, 1]
  let far = -1
  for (let i = 0; i < info.length; i++) {
    for (let j = i + 1; j < info.length; j++) {
      const d = info[i].a.distanceToSquared(info[j].a)
      if (d > far) { far = d; ends = [i, j] }
    }
  }
  if (far <= 1e-12) return null
  const axis = info[ends[1]].a.clone().sub(info[ends[0]].a).normalize()
  const order = info.map((_, i) => i).sort((i, j) => info[i].a.dot(axis) - info[j].a.dot(axis)) // one end to the other
  const mean = new THREE.Vector3()
  for (const i of order.slice(1, 4)) if (info[i].dir) mean.add(info[i].dir)
  if (mean.lengthSq() > 1e-12) mean.normalize()
  const first = order[0]
  const last = order[4]
  const score = (i) => (info[i].dir && mean.lengthSq() > 0 ? info[i].dir.dot(mean) : 1)
  const sFirst = score(first)
  const sLast = score(last)
  let thumbAtStart
  if (Math.abs(sFirst - sLast) > 0.02) thumbAtStart = sFirst < sLast // the more angled end is the thumb
  else thumbAtStart = info[first].a.lengthSq() <= info[last].a.lengthSq() // else the end nearer the wrist
  const seq = thumbAtStart ? order : [...order].reverse() // thumb, index, middle, ring, pinky
  const types = new Array(chains.length)
  seq.forEach((chainIdx, k) => { types[chainIdx] = FINGER_TYPES[k] })
  return types
}

function assignFingerSegments(final) {
  for (const side of ['L', 'R']) {
    const generic = `fingers.${side}`
    const members = p.bones.filter((b) => final.get(b) === generic && !isFingerHelperBone(b))
    if (!members.length) continue
    const memberSet = new Set(members)
    const kids = new Map()
    for (const b of members) kids.set(b, [])
    const roots = []
    for (const b of members) {
      // nearest member ancestor, skipping helper bones in between
      let up = b.parent
      while (up && up.isBone && !memberSet.has(up) && final.get(up) === generic) up = up.parent
      if (up && memberSet.has(up)) kids.get(up).push(b)
      else roots.push(b)
    }
    // each chain, root first (a breadth-first walk keeps depth order)
    const chains = roots.map((root) => {
      const list = []
      const queue = [root]
      while (queue.length) {
        const bone = queue.shift()
        list.push(bone)
        queue.push(...kids.get(bone))
      }
      return list
    })
    const depthOf = new Map()
    for (const root of roots) {
      depthOf.set(root, 1)
      const queue = [root]
      while (queue.length) {
        const bone = queue.shift()
        for (const child of kids.get(bone)) {
          depthOf.set(child, depthOf.get(bone) + 1)
          queue.push(child)
        }
      }
    }
    let types = chains.map((chain) => {
      for (const bone of chain) {
        const t = fingerTypeFromName(bone.name)
        if (t) return t
      }
      return null
    })
    if (types.every((t) => !t)) {
      const hand = p.bones.find((b) => final.get(b) === `hand.${side}` && chains.some((c) => c[0].parent === b)) ||
        (chains[0] && chains[0][0].parent && chains[0][0].parent.isBone ? chains[0][0].parent : null)
      types = fingerTypesByLayout(hand, chains) || types
    }
    chains.forEach((chain, i) => {
      const type = types[i]
      if (!type) return
      for (const bone of chain) final.set(bone, `finger.${side}.${type}.${Math.min(3, depthOf.get(bone))}`)
    })
  }
}

// How many Bone ancestors sit above this bone (within the rig) — used to break
// ties in favour of the more distal (tip-ward) bone when picking a region's
// control bone.
function boneChainDepth(bone) {
  let d = 0
  let cur = bone.parent
  while (cur && cur.isBone && p.boneMap.has(cur.name)) {
    d++
    cur = cur.parent
  }
  return d
}

// How many of this bone's direct children are themselves rig bones — used to
// find the skeleton's true branch points (e.g. the pelvis, where the spine
// and both legs split off), as distinct from a non-deforming root/master
// bone above it that only ever has one child on the way down to the pelvis.
function boneChildBoneCount(bone) {
  let count = 0
  for (const child of bone.children) {
    if (child.isBone && p.boneMap.has(child.name)) count++
  }
  return count
}

// Pick each region's control bone — the one the gizmo attaches to when the
// region is clicked — preferring the most tip-ward slot in `def.control`
// (e.g. the hand over the shoulder). On ties, prefer the SHALLOWEST bone
// (closest to the rig root): many game rigs add corrective/twist "fix"
// joints (e.g. "L_Wrist_Fix_2_Jnt") as extra children *underneath* the real
// hand/foot/chest bone for fine deformation — those still classify into the
// same slot but sit deeper in the hierarchy, so picking the deepest bone
// here would grab a barely-visible corrective joint instead of the actual
// hand/foot, making a click-and-drag look like it does nothing. For centreline
// regions (torso/head/hips), a bone whose own name carries a left/right side
// marker (e.g. "R_Chest_01_Jnt") is *always* a corrective, even if it matches
// a slot no unsided bone also matches (some rigs have only sided "chest"
// correctives and no single unsided chest joint at all) — so for those
// regions, being unsided is checked before slot priority, not just as a
// tie-break after it, and a lower-priority unsided slot (e.g. "spine") wins
// over a higher-priority sided one (e.g. "chest").
function computeRegionControls() {
  const controls = new Map()
  for (const def of REGION_DEFS) {
    const centreline = CENTRELINE_REGIONS.has(def.key)
    let best = null
    let bestSidePenalty = 1
    let bestPriority = -1
    let bestChildCount = -1
    let bestDepth = Infinity
    for (const bone of p.bones) {
      if (p.boneRegionMap.get(bone) !== def.key) continue
      const slot = slotFor(bone)
      const idx = slot ? def.control.indexOf(slot) : -1
      const priority = idx === -1 ? -1 : def.control.length - idx
      const sidePenalty = centreline && detectSide(bone.name.toLowerCase()) ? 1 : 0
      const depth = boneChainDepth(bone)
      const childCount = def.hub ? boneChildBoneCount(bone) : 0
      const better =
        sidePenalty < bestSidePenalty ||
        (sidePenalty === bestSidePenalty &&
          (priority > bestPriority ||
            (priority === bestPriority &&
              (def.hub
                ? childCount > bestChildCount || (childCount === bestChildCount && depth < bestDepth)
                : depth < bestDepth))))
      if (better) {
        best = bone
        bestSidePenalty = sidePenalty
        bestPriority = priority
        bestChildCount = childCount
        bestDepth = depth
      }
    }
    if (best) controls.set(def.key, best.name)
  }
  return controls
}

// Tear down the region overlay meshes/materials (model unload or rebuild).
function disposePartOverlays() {
  for (const { mesh } of p.partMeshes) if (mesh.parent) mesh.parent.remove(mesh) // their geometry is kept, see regionSplits
  p.partsStale = false
  p.partMeshes = []
  for (const mat of p.partMaterials.values()) mat.dispose()
  p.partMaterials = new Map()
  p.regionControl = new Map()
}

// Which triangles of a mesh belong to which region, kept per mesh: going through every vertex takes a good part of a
// second on detailed characters, and each switch of character asks again with nothing changed.
const regionSplits = new WeakMap() // mesh -> { key, parts: [region, geometry], vertexBone }

function splitMeshByRegion(mesh) {
  const { index, attributes } = mesh.geometry
  const bones = mesh.skeleton.bones
  const regions = bones.map((bone) => (bone ? resolveBoneRegion(bone) : null))
  const key = [mesh.geometry, attributes.position, attributes.normal, index, index?.version, attributes.skinIndex, attributes.skinIndex.version, attributes.skinWeight, attributes.skinWeight.version, mesh.skeleton, ...regions]
  const known = regionSplits.get(mesh)
  if (known && known.key.length === key.length && known.key.every((v, i) => v === key[i])) return known
  known?.release()
  const { parts, vertexBone } = measureRegions(mesh, regions)
  const source = mesh.geometry
  const geometries = parts.map(([region, list]) => {
    const geometry = new THREE.BufferGeometry()
    for (const name of ['position', 'normal', 'skinIndex', 'skinWeight']) {
      if (attributes[name]) geometry.setAttribute(name, attributes[name])
    }
    geometry.setIndex(new THREE.BufferAttribute(list, 1))
    return [region, geometry]
  })
  const release = () => {
    source.removeEventListener('dispose', release)
    if (regionSplits.get(mesh) === split) regionSplits.delete(mesh)
    for (const [, geometry] of geometries) {
      // The points belong to the character's own mesh: disposing them along with the overlay would throw them off the
      // graphics card, and the whole character would be uploaded again on the next draw.
      const shared = geometry.attributes
      geometry.attributes = {}
      geometry.dispose()
      geometry.attributes = shared
    }
  }
  const split = { key, parts: geometries, vertexBone, release }
  source.addEventListener('dispose', release)
  regionSplits.set(mesh, split)
  return split
}

function measureRegions(mesh, regions) {
  const { position: posAttr, skinIndex: skinIdx, skinWeight: skinWt } = mesh.geometry.attributes
  const bones = mesh.skeleton.bones

  // Dominant (highest-weight) bone's region per vertex.
  const vertexRegion = new Array(posAttr.count)
  const vertexBone = new Array(posAttr.count)
  for (let i = 0; i < posAttr.count; i++) {
    let bestW = -1
    let bestBoneIdx = 0
    for (let k = 0; k < 4; k++) {
      const w = skinWt.getComponent(i, k)
      if (w > bestW) {
        bestW = w
        bestBoneIdx = skinIdx.getComponent(i, k)
      }
    }
    const bone = bones[bestBoneIdx]
    vertexBone[i] = bone || null
    vertexRegion[i] = regions[bestBoneIdx] || null
  }

  // Group triangles by region (majority vote of their 3 verts).
  const indexAttr = mesh.geometry.getIndex()
  const triCount = indexAttr ? indexAttr.count / 3 : Math.floor(posAttr.count / 3)
  const regionIndices = new Map() // region key -> number[]
  for (let t = 0; t < triCount; t++) {
    let a, b, c
    if (indexAttr) {
      a = indexAttr.getX(t * 3)
      b = indexAttr.getX(t * 3 + 1)
      c = indexAttr.getX(t * 3 + 2)
    } else {
      a = t * 3
      b = t * 3 + 1
      c = t * 3 + 2
    }
    const ra = vertexRegion[a]
    const rb = vertexRegion[b]
    const rc = vertexRegion[c]
    let region = ra
    if (rb && rb === rc && rb !== ra) region = rb
    if (!region) region = ra || rb || rc
    if (!region) continue
    if (!regionIndices.has(region)) regionIndices.set(region, [])
    regionIndices.get(region).push(a, b, c)
  }

  const IndexArray = posAttr.count > 65535 ? Uint32Array : Uint16Array
  const parts = [...regionIndices].map(([region, indices]) => [region, new IndexArray(indices)])
  return { parts, vertexBone }
}

// The clickable, tinted body-part overlay is only built once Parts view needs it; until then it is just marked as
// missing, so choosing another character in any other view costs nothing.
function buildPartOverlays(model) {
  disposePartOverlays()
  if (!(model.skinnedMeshes || []).length || p.bones.length === 0) return
  p.partsStale = true
  applyOverlayVisibility()
}

function ensurePartOverlays() {
  if (!p.partsStale || !p.model) return
  p.partsStale = false
  createPartOverlays(p.model)
}

// One transparent SkinnedMesh per (source mesh, region) pair, sharing the source mesh's geometry attributes and
// skeleton so it deforms identically — just with an index buffer trimmed to the triangles whose dominant bone falls
// in that region.
function createPartOverlays(model) {
  const meshes = model.skinnedMeshes || []

  for (const def of [...REGION_DEFS, PHYSICS_DEF]) {
    const partMat = new THREE.MeshBasicMaterial({
      color: def.color,
      transparent: true,
      opacity: PART_OPACITY.idle,
      depthTest: false, // always draw over the character mesh (matches the bone-dot overlay's
      depthWrite: false, // convention) — avoids z-fighting since this sits exactly on the surface
      side: THREE.DoubleSide,
    })
    partMat.onBeforeCompile = (shader) => addFlattenerUniforms(shader.uniforms) // follow the flatten effect
    p.partMaterials.set(def.key, partMat)
  }

  for (const mesh of meshes) {
    const geom = mesh.geometry
    if (!geom.attributes.position || !geom.attributes.skinIndex || !geom.attributes.skinWeight || !mesh.skeleton) continue
    const { parts, vertexBone } = splitMeshByRegion(mesh)

    for (const [regionKey, overlayGeom] of parts) {
      const mat = p.partMaterials.get(regionKey)
      if (!mat) continue

      const overlay = new THREE.SkinnedMesh(overlayGeom, mat)
      overlay.name = `(part overlay: ${regionKey})`
      overlay.frustumCulled = false
      overlay.renderOrder = 500 // above the character mesh, below the bone dots
      // Copy the mesh's LOCAL MATRIX directly rather than position/quaternion/
      // scale: meshes produced by the decimation/optimization pipeline can have
      // matrixAutoUpdate=false with a matrix baked directly (no synced
      // position/quaternion/scale), which silently left the overlay sitting at
      // identity transform — invisible and unpickable — while looking like it
      // "just didn't highlight". Decompose back into position/quaternion/scale
      // too so debugging tools that read those still see the right values.
      overlay.matrixAutoUpdate = false
      overlay.matrix.copy(mesh.matrix)
      overlay.matrix.decompose(overlay.position, overlay.quaternion, overlay.scale)
      overlay.bind(mesh.skeleton, mesh.bindMatrix)
      overlay.userData.outlineParameters = { visible: false } // never outline the highlight overlay
      if (regionKey === PHYSICS_REGION) overlay.userData.vertexBone = vertexBone
      followFlattener(overlay, mesh)
      mesh.parent.add(overlay)
      p.partMeshes.push({ region: regionKey, mesh: overlay })
    }
  }

  prepareSkinnedRaycast(p.partMeshes.map(({ mesh }) => mesh)) // ready before the first hover
  p.regionControl = computeRegionControls()
  if (p.partMeshes.length === 0) {
    console.warn(
      '[posing] Body Parts view: no regions could be built for this model — its bone names may not ' +
        'match any recognised bone naming convention, or its mesh has no skinning ' +
        'weights. The classic Bones (dot) view is unaffected.',
    )
  }
  applyOverlayVisibility()
  updatePartMaterials()
}

// Nearest-dot-in-screen-space pick. Returns a bone name or null. When several
// dots overlap within PICK_TIE_PX of each other (common on dense rigs, e.g. a
// hip bone sitting right behind another joint), a plain click still resolves
// to whichever is nearest the camera — but clicking again in (about) the same
// spot cycles to the next-nearest overlapping bone instead of reselecting the
// same one, so a buried bone stays reachable by clicking repeatedly.
const PICK_TIE_PX = 4
const PICK_CYCLE_PX = 6 // how close a repeat click must land to count as "same spot"

function pickBoneName(e) {
  const rect = p.renderer.domElement.getBoundingClientRect()
  const px = e.clientX - rect.left
  const py = e.clientY - rect.top

  const candidates = [] // { name, d, z }, closest-and-frontmost first
  for (const bone of p.pickable) {
    bone.getWorldPosition(_v).project(p.camera)
    if (_v.z > 1) continue // behind the camera
    const sx = (_v.x * 0.5 + 0.5) * rect.width
    const sy = (-_v.y * 0.5 + 0.5) * rect.height
    const d = Math.hypot(sx - px, sy - py)
    if (d >= PICK_THRESHOLD_PX) continue
    candidates.push({ name: bone.name, d, z: _v.z })
  }
  if (!candidates.length) {
    p.lastPick = null
    return null
  }
  candidates.sort((a, b) => (Math.abs(a.d - b.d) < PICK_TIE_PX ? a.z - b.z : a.d - b.d))

  const last = p.lastPick
  const samePlace = last && Math.hypot(px - last.px, py - last.py) <= PICK_CYCLE_PX
  const sameSet =
    samePlace &&
    last.names.length === candidates.length &&
    last.names.every((n, i) => n === candidates[i].name)
  const index = sameSet ? (last.index + 1) % candidates.length : 0

  p.lastPick = { px, py, names: candidates.map((c) => c.name), index }
  return candidates[index].name
}