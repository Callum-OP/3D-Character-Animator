import { FxCollapse, FxCheck, FxEditor, FxIntro, FxSection, FxField, FxHelp, FxButtons } from './FxCards.jsx'
import { useEffect, useMemo, useState } from 'react'
import { useStore } from '../store.js'
import {
  getMeshDelta,
  setMeshDelta,
  getMeshKeyValue,
  resetAllMeshes,
  getLinkedMorphTargets,
  getMeshIndex,
  getMeshByUuid,
  isObjectMesh,
} from '../three/meshedit.js'
import {
  getCurrentModel,
  requestRender,
  setMeshVisibleByUuid,

  setMeshesVisibleByUuids,
  extractPartsToObject,
  applyModelMaterials,
} from '../three/scene.js'
import { getObjectMeshesInfo } from '../three/objects.js'
import { performUndo, performRedo } from '../three/undoPriority.js'
import {
  FABRIC_PRESETS,
  isClothEnabled,
  enableCloth,
  disableCloth,
  resetCloth,
  setPinTool,
  setBrushSize,
  clearPins,
  saveVertexGroup,
  setClothPlaying,
  isClothPlaying,
  stepClothOnce,
  applyFabricPreset,
  setClothShrinkwrap,
  isClothShrinkwrap,
} from '../three/clothmod.js'
import EditableValue from './EditableValue.jsx'
import OutfitPicker from './OutfitPicker.jsx'
import { beginShapeKeyEdit } from '../three/shapeKeyHistory.js'
import ColorControl from './ColorControl.jsx'
import MaterialEditor from './MaterialEditor.jsx'
import RegionEditor from './RegionEditor.jsx'
import PartRigSection from './PartRigSection.jsx'
import CopyEffectsSection from './CopyEffectsSection.jsx'
import SymmetrySection from './SymmetrySection.jsx'
import { isRigCapable } from '../three/partRig.js'
import DecimateEditor from './DecimateEditor.jsx'
import TextureReduceEditor from './TextureReduceEditor.jsx'
import { isolateItem, toggleIsolate } from '../three/isolate.js'
import { useRowMenu, RowMenuButton, RowName } from './rowMenu.jsx'
import { partMenu, partTargets } from './rowMenus.js'
import LightFromPart from './LightFromPart.jsx'
import { withGlowRegion } from '../three/glowRegions.js'
import { meshHasAlpha, refreshSoftCloth } from '../three/scene.js'
import SoftClothEditor from './SoftClothEditor.jsx'
import GameClothEditor from './GameClothEditor.jsx'
import { dressCharacter, undressCharacter } from '../three/gameClothActions.js'
import { isGameZone } from '../three/gameCloth.js'
import { recordOverrideEdit, setPartLook, renamePart } from '../three/materialHistory.js'
import { partDisplayName } from '../three/partNames.js'

// Side-panel section for Mesh mode: pick a part of the character (eyes, hair,
// clothing…) and move, rotate, resize or recolour it. Click a part in the
// viewport or in the list below; Shift/Ctrl-click adds more parts, and
// Shift/Ctrl-dragging a box in the viewport selects every part inside it.
// Values are offsets from where the part started, so 0 / 0° / 1× always means
// "untouched".
const MODES = [
  { value: 'translate', label: 'Move', title: 'Drag arrows to move the part (W)' },
  { value: 'rotate', label: 'Rotate', title: 'Drag rings to turn the part (E)' },
  { value: 'scale', label: 'Resize', title: 'Drag handles to resize the part (R)' },
  { value: 'combined', label: 'Transform', title: 'Move, Rotate and Resize together; the grey outer ring turns it around the view (T)' },
]

const AXES = ['X', 'Y', 'Z']

export default function MeshPanel() {
  const modelInfo = useStore((s) => s.modelInfo)
  const selectedMeshUuid = useStore((s) => s.selectedMeshUuid)
  const shapeKeyVersion = useStore((s) => s.shapeKeyVersion) // shape-key undo / redo: read the values again
  const selectedMeshUuids = useStore((s) => s.selectedMeshUuids)
  const setSelectedMeshUuid = useStore((s) => s.setSelectedMeshUuid)
  const toggleMeshSelection = useStore((s) => s.toggleMeshSelection)
  const setMeshesColor = useStore((s) => s.setMeshesColor)
  const meshGizmoMode = useStore((s) => s.meshGizmoMode)
  const setMeshGizmoMode = useStore((s) => s.setMeshGizmoMode)
  const meshOverrides = useStore((s) => s.meshOverrides)
  const softClothEnabled = useStore((s) => s.softClothEnabled !== false)
  const setSoftClothEnabled = useStore((s) => s.setSoftClothEnabled)
  const partRenameRequest = useStore((s) => s.partRenameRequest)
  const setPartRenameRequest = useStore((s) => s.setPartRenameRequest)
  const [renamingUuid, setRenamingUuid] = useState(null)
  const flatteners = useStore((s) => s.flatteners)
  const linkedShapeKeys = useStore((s) => s.linkedShapeKeys)
  const setLinkedShapeKeys = useStore((s) => s.setLinkedShapeKeys)
  const animData = useStore((s) => s.animData)
  const animFps = useStore((s) => s.animFps)
  const insertTime = useStore((s) => s.insertTime)
  useStore((s) => s.sceneObjects) // re-render the prop-parts list as props are added/removed
  const st = useStore.getState
  useStore((s) => s.meshVersion) // re-render on every mesh edit (gizmo drag, undo…)
  const [, setMorphVersion] = useState(0)
  const [extracting, setExtracting] = useState(false)
  const [extractMsg, setExtractMsg] = useState('')
  const [morphEntries, setMorphEntries] = useState([])
  const [morphValues, setMorphValues] = useState({})
  const [clothVersion, setClothVersion] = useState(0)
  const [pickedClothMode, setClothMode] = useState(null) // 'game', 'soft' (soft cloth / swing) or 'full' (the simulation); null = what suits the part
  const [dressMsg, setDressMsg] = useState('')
  const [pinTool, setPinToolState] = useState('add')
  const [brushSize, setBrushSizeState] = useState(3)
  const [fabricPreset, setFabricPreset] = useState('cotton')
  const [shrinkwrap, setShrinkwrapState] = useState(false)
  const rowMenu = useRowMenu()

  const currentModel = getCurrentModel()
  const meshes = modelInfo?.meshes || []
  const selectedMeta = meshes.find((mesh) => mesh.uuid === selectedMeshUuid) || null
  const characterMesh = selectedMeta
    ? currentModel?.meshes?.find((mesh) => mesh.uuid === selectedMeta.uuid) || null
    : null
  // Props are pickable in Mesh mode too (see meshedit.js's registerObjectMeshes) but
  // aren't part of the character's mesh list — fall back to a direct lookup so
  // clicking a prop's part (in the viewport, or the list below) still drives the
  // gizmo + these controls. isObjectMesh gates the character-only sections below
  // (cloth/morphs/keyframing) which don't apply to a standalone prop part.
  const objectMesh = !characterMesh && selectedMeshUuid ? getMeshByUuid(selectedMeshUuid) : null
  const selectedMesh = characterMesh || objectMesh
  const selectedClothMeshes = selectedMeshUuids
    .map((uuid) => currentModel?.meshes?.find((mesh) => mesh.uuid === uuid) || getMeshByUuid(uuid))
    .filter(Boolean)
  const rigMeshUuids = selectedMeshUuids.filter((uuid) =>
    currentModel?.meshes?.some((mesh) => mesh.uuid === uuid && isRigCapable(mesh)),
  )
  const isPropPart = !!objectMesh && isObjectMesh(objectMesh)
  const selectedIndex = selectedMeta ? meshes.indexOf(selectedMeta) : -1
  const delta = selectedMesh ? getMeshDelta(selectedMesh.uuid) : null
  const keyCount = selectedIndex >= 0 ? (animData.meshes?.[selectedIndex] || []).length : 0
  const snap = (t) => Math.round(t * animFps) / animFps
  const objectPartGroups = getObjectMeshesInfo()
  const multi = selectedMeshUuids.length > 1
  const isolateOn = selectedMeshUuid ? { kind: 'meshes', uuids: multi ? selectedMeshUuids : [selectedMeshUuid] } : null
  const isolate = isolateItem(isolateOn)
  // The colour controls edit EVERY selected part; what they show is the
  // primary (last-picked) part's current colour.
  const colorOverride = selectedMeshUuid ? meshOverrides[selectedMeshUuid] : null

  async function onExtract(removeOriginals, uuids = selectedMeshUuids) {
    setExtracting(true)
    try {
      const result = await extractPartsToObject(uuids, { removeOriginals })
      setExtractMsg(result.message)
      if (result.ok) setSelectedMeshUuid(null)
    } finally {
      setExtracting(false)
    }
  }

  function applyColor(patch) {
    if (!selectedMeshUuids.length) return
    recordOverrideEdit(selectedMeshUuids, () => setMeshesColor(selectedMeshUuids, patch))
    applyModelMaterials()
  }

  // Row click in the lists below: plain click selects just that part (or, if
  // it's the only one selected, deselects it); Shift/Ctrl/Cmd-click adds or
  // removes it from the selection — the same behaviour as the Objects panel.
  // A part's name: the one it was given here, else the one it came with in the model file.
  const labelOf = (uuid, loaded) => partDisplayName(meshOverrides[uuid], loaded)

  // "Rename" in the 3D view's right-click menu: turn that part's row into a text box.
  useEffect(() => {
    if (partRenameRequest == null) return
    setRenamingUuid(partRenameRequest)
    setPartRenameRequest(null)
  }, [partRenameRequest])

  function onRowClick(e, uuid) {
    if (e.detail > 1) return // the second click of a double-click (rename) should not toggle the selection again
    const additive = e.shiftKey || e.ctrlKey || e.metaKey
    if (additive) toggleMeshSelection(uuid, true)
    else if (selectedMeshUuids.length <= 1) setSelectedMeshUuid(uuid === selectedMeshUuid ? null : uuid)
    else setSelectedMeshUuid(uuid)
  }

  function forceRerender() {
    setMorphVersion((v) => v + 1)
  }

  const clothOn = selectedMesh ? isClothEnabled(selectedMesh.uuid) : false
  const clothEditorOn = multi ? selectedClothMeshes.some((mesh) => isClothEnabled(mesh.uuid)) : clothOn
  const softZoneCount = useStore((s) => (selectedMesh ? (s.meshOverrides[selectedMesh.uuid]?.softZones || []).filter((z) => z.enabled !== false).length : 0))

  // A part that already has soft effects, or the full simulation, opens on those.
  const selectedZones = selectedClothMeshes.flatMap((mesh) => meshOverrides[mesh.uuid]?.softZones || [])
  const wantedClothMode = pickedClothMode || (clothOn ? 'full' : selectedZones.length && !selectedZones.some(isGameZone) ? 'soft' : 'game')
  const clothMode = wantedClothMode === 'full' && (multi || isPropPart) ? 'game' : wantedClothMode
  const hasGameCloth = meshes.some((mesh) => (meshOverrides[mesh.uuid]?.softZones || []).some(isGameZone))

  function onDress() {
    const { found, added } = dressCharacter(currentModel)
    setDressMsg(
      added
        ? `Added physics to ${added} item${added === 1 ? '' : 's'}. Play an animation to see it; select a part to adjust it.`
        : found
          ? 'Every piece of clothing and hair already has it.'
          : 'No parts are named like clothing or hair. Select a part and add Game cloth under Mesh Physics.',
    )
  }

  function onUndress() {
    undressCharacter(currentModel)
    setDressMsg('')
  }

  function onToggleSoftCloth(enabled) {
    setSoftClothEnabled(enabled)
    refreshSoftCloth()
  }

  function bumpCloth() {
    setClothVersion((v) => v + 1)
  }

  function onToggleCloth(on) {
    if (!selectedMesh || !currentModel) return
    if (on) {
      // the two can't both drive a part: switch its soft zones off first
      const soft = useStore.getState().meshOverrides[selectedMesh.uuid]?.softZones
      if (soft && soft.some((z) => z.enabled !== false)) {
        recordOverrideEdit([selectedMesh.uuid], () =>
          useStore.getState().setMeshSoftZones(selectedMesh.uuid, soft.map((z) => ({ ...z, enabled: false }))),
        null,
        { discrete: true },
        )
        refreshSoftCloth()
      }
      const others = currentModel.meshes.filter((mesh) => mesh !== selectedMesh && mesh.visible)
      enableCloth(selectedMesh, others, { preset: fabricPreset, shrinkwrap })
    } else {
      disableCloth(selectedMesh.uuid)
      setClothPlaying(false)
    }
    bumpCloth()
  }

  function onFabricPreset(name) {
    setFabricPreset(name)
    if (selectedMesh && clothOn) applyFabricPreset(selectedMesh.uuid, name)
  }

  function onShrinkwrap(on) {
    setShrinkwrapState(on)
    if (selectedMesh && clothOn) setClothShrinkwrap(selectedMesh.uuid, on)
  }

  function onPinTool(tool) {
    setPinToolState(tool)
    setPinTool(tool)
  }

  function onBrushSize(n) {
    setBrushSizeState(n)
    setBrushSize(n)
  }

  function onKeyPart(uuid) {
    const index = meshes.findIndex((m) => m.uuid === uuid)
    if (index < 0) return
    const key = getMeshKeyValue(uuid)
    if (!key) return
    st().addMeshKeyframe(index, snap(insertTime), key, st().rippleRootEdit)
  }

  // The menu for a part row. If the row is part of a multi-selection it acts on all of
  // them, otherwise on just that part (and right-clicking an unselected row selects it).
  function buildMenu(uuid) {
    if (!selectedMeshUuids.includes(uuid)) setSelectedMeshUuid(uuid)
    return partMenu(partTargets(uuid), {
      nameOf: (u) => labelOf(u, meshes.find((m) => m.uuid === u)?.name || objectPartGroups.flatMap((g) => g.parts).find((x) => x.uuid === u)?.name),
      startRename: setRenamingUuid,
      isCharacterPart: (u) => meshes.some((m) => m.uuid === u),
      keyPart: onKeyPart,
      extract: onExtract,
      extracting,
    })
  }

  // One row of a parts list: name, eye, ⋯. Same for the character's parts and for props.
  function renderPartRow(part) {
    const hidden = meshOverrides[part.uuid]?.visible === false
    return (
      <div
        key={part.uuid}
        className={'obj-row' + (selectedMeshUuids.includes(part.uuid) ? ' selected' : '') + (multi && part.uuid === selectedMeshUuid ? ' obj-row-primary' : '')}
        title={labelOf(part.uuid, part.name)}
        onClick={(e) => onRowClick(e, part.uuid)}
        onContextMenu={(e) => {
          const { items, run } = buildMenu(part.uuid)
          rowMenu.openAt(e, items, run)
        }}
      >
        <div className="obj-row-main">
          <RowName
            editing={renamingUuid === part.uuid}
            value={labelOf(part.uuid, part.name)}
            style={hidden ? { opacity: 0.45 } : undefined}
            onCommit={(name) => {
              renamePart(part.uuid, name)
              setRenamingUuid(null)
            }}
            onCancel={() => setRenamingUuid(null)}
            onDoubleClick={() => setRenamingUuid(part.uuid)}
          >
            {labelOf(part.uuid, part.name)}
          </RowName>
          <button
            className="obj-eye"
            title={hidden ? 'Show this part' : 'Hide this part'}
            onClick={(e) => {
              e.stopPropagation()
              // Eye on a part that's part of a multi-selection flips the
              // whole selection together.
              if (selectedMeshUuids.length > 1 && selectedMeshUuids.includes(part.uuid)) setMeshesVisibleByUuids(selectedMeshUuids, hidden)
              else setMeshVisibleByUuid(part.uuid, hidden)
            }}
          >
            {hidden ? '🙈' : '👁'}
          </button>
          <RowMenuButton
            label="Part options"
            onOpen={(e) => {
              const { items, run } = buildMenu(part.uuid)
              rowMenu.openFromButton(e, items, run)
            }}
          />
        </div>
      </div>
    )
  }

  useEffect(() => {
    if (!selectedMesh || !selectedMesh.morphTargetInfluences) {
      setMorphEntries([])
      setMorphValues({})
      return
    }

    const dictionary = selectedMesh.morphTargetDictionary || {}
    const namesByIndex = new Map(
      Object.entries(dictionary).map(([name, idx]) => [Number(idx), name]),
    )
    const positionMorphs = selectedMesh.geometry?.morphAttributes?.position || []
    const entries = Array.from(selectedMesh.morphTargetInfluences, (_, idx) => ({
      idx,
      name:
        namesByIndex.get(idx) ||
        positionMorphs[idx]?.name ||
        `Shape key ${idx + 1}`,
    }))
    setMorphEntries(entries)

    const values = {}
    for (let i = 0; i < selectedMesh.morphTargetInfluences.length; i += 1) {
      values[i] = selectedMesh.morphTargetInfluences[i]
    }
    setMorphValues(values)
  }, [
    selectedMesh?.uuid,
    selectedMesh?.morphTargetInfluences?.length,
    selectedMesh?.morphTargetDictionary,
    selectedMesh?.geometry?.morphAttributes?.position?.length,
    shapeKeyVersion,
  ])

  if (!modelInfo && objectPartGroups.length === 0) {
    return (
      <div className="panel">
        <h2>Parts</h2>
        <div className="empty">Load a character or object to edit its parts.</div>
      </div>
    )
  }

  return (
    <div className="panel mesh-panel">
      <h2>Parts</h2>
      <p className="panel-hint">
        Pick a part of the character or an object, then drag the gizmo to move, rotate or resize just that piece.
      </p>

      <FxEditor className="mesh-panel-tools">
        <FxSection
          step="STEP 1"
          title="Choose parts"
          count={meshes.length + objectPartGroups.reduce((total, group) => total + group.parts.length, 0)}
          label="Parts list and transform tools"
        >
          <div className="seg" title="What the gizmo does when you drag it">
            {MODES.map((mo) => (
              <button
                key={mo.value}
                className={'seg-btn' + (meshGizmoMode === mo.value ? ' active' : '')}
                title={mo.title}
                onClick={() => setMeshGizmoMode(mo.value)}
              >
                {mo.label}
              </button>
            ))}
          </div>

          <FxButtons wide>
            <button className="btn secondary" onClick={() => performUndo(useStore.getState())} title="Undo the latest edit (Ctrl+Z)">
              Undo
            </button>
            <button className="btn secondary" onClick={() => performRedo(useStore.getState())} title="Redo the latest undone edit (Ctrl+Shift+Z)">
              Redo
            </button>
            <button className="btn secondary" onClick={resetAllMeshes} title="Put every part back where it started">
              Reset all
            </button>
          </FxButtons>
          {isolate && (
            <FxButtons wide>
              <button className="btn secondary" onClick={() => toggleIsolate(isolateOn)} title={`${isolate.hint} (${isolate.shortcut})`}>
                {isolate.label}
              </button>
            </FxButtons>
          )}

          <OutfitPicker parts={meshes} />
          {currentModel && meshes.length > 0 && (
            <>
              <FxButtons wide>
                <button className="btn secondary" onClick={onDress} title="Finds the hoodie, shirt, jacket, shorts, hair and so on by name, and gives each the Game cloth preset that suits it">
                  Add cloth &amp; hair physics
                </button>
                {hasGameCloth && (
                  <button className="btn secondary" onClick={onUndress} title="Take Game cloth off every part of this character">
                    Remove
                  </button>
                )}
              </FxButtons>
              {dressMsg && <FxHelp>{dressMsg}</FxHelp>}
            </>
          )}
          <div className="mesh-part-lists">
            {meshes.length > 0 && (
              <div className="obj-list">
                {meshes.map((mesh) => renderPartRow(mesh))}
              </div>
            )}
            {objectPartGroups.map((group) => (
              <div key={group.objectId} className="obj-list">
                <div className="joint-parent" title={group.objectName}>
                  {group.objectName}
                </div>
                <OutfitPicker parts={group.parts} />
                {group.parts.map((part) => renderPartRow(part))}
              </div>
            ))}
          </div>
          <FxHelp>Right-click a part or use ⋯ to hide, reset, frame, key, or extract it as an object.</FxHelp>
          {extractMsg && <div className="pose-msg">{extractMsg}</div>}
        </FxSection>
      </FxEditor>
      {rowMenu.element}

      {multi && (
        <FxEditor className="mesh-transform">
          <FxSection step="SELECTED PARTS" title={`${selectedMeshUuids.length} parts selected`} label="Multi-part transform">
            <FxHelp>Drag the 3D gizmo to move, rotate, or resize the selected parts together.</FxHelp>
          </FxSection>
        </FxEditor>
      )}

      {selectedMesh && delta && !multi && (
        <FxEditor className="mesh-transform">
          <FxSection
            step="SELECTED PART"
            title={labelOf(selectedMesh.uuid, selectedMesh.name)}
            count={keyCount || null}
            countLabel={keyCount ? `${keyCount} keys` : undefined}
            label="Selected part transform"
            actions={
              <RowMenuButton
                label="Part options"
                onOpen={(e) => {
                  const { items, run } = buildMenu(selectedMesh.uuid)
                  rowMenu.openFromButton(e, items, run)
                }}
              />
            }
          >
            <XformRow
              label="Move"
              values={delta.offset}
              format={(v) => v.toFixed(2)}
              onChange={(offset) => setMeshDelta(selectedMesh.uuid, { offset })}
            />
            <XformRow
              label="Rotate"
              values={delta.rotation}
              format={(v) => Math.round(v) + '°'}
              onChange={(rotation) => setMeshDelta(selectedMesh.uuid, { rotation })}
            />
            <XformRow
              label="Resize"
              values={delta.scale}
              format={(v) => v.toFixed(2) + '×'}
              onChange={(scale) => setMeshDelta(selectedMesh.uuid, { scale })}
            />
          </FxSection>
        </FxEditor>
      )}

      <FxCollapse title="Effects" hint="copy or clear added bones and mesh physics">
        <CopyEffectsSection />
      </FxCollapse>

      {selectedMesh && morphEntries.length > 0 && !isPropPart && (
            <FxCollapse title="Shape keys" hint={morphEntries.length}>
              <label
                className="morph-label"
                style={{ display: 'flex', alignItems: 'center', gap: 6, marginBottom: 6 }}
                title="When on, moving a shape key also moves same-named shape keys on other nearby parts of this character (e.g. separate teeth/eyes/eyebrows meshes). Turn off to edit only this mesh, or once you have several characters loaded and don't want them to affect each other."
              >
                <input
                  type="checkbox"
                  checked={linkedShapeKeys}
                  onChange={(e) => setLinkedShapeKeys(e.target.checked)}
                />
                Link matching shape keys on nearby parts
              </label>
              {morphEntries.map(({ idx, name }) => {
                const value = morphValues[idx] ?? 0
                return (
                  <div key={`${selectedMesh.uuid}-${idx}`} className="morph-row">
                    <label className="morph-label">{name}</label>
                    <input
                      type="range"
                      min={0}
                      max={1}
                      step={0.01}
                      value={value}
                      onChange={(e) => {
                        const nextValue = Math.min(1, Math.max(0, parseFloat(e.target.value)))
                        if (!Number.isFinite(nextValue)) return
                        // one undo step per drag (recorded when it is let go)
                        beginShapeKeyEdit([
                          { mesh: selectedMesh, idx },
                          ...(linkedShapeKeys ? getLinkedMorphTargets(selectedMesh, name) : []),
                        ])
                        selectedMesh.morphTargetInfluences[idx] = nextValue
                        setMorphValues((prev) => ({ ...prev, [idx]: nextValue }))
                        if (linkedShapeKeys) {
                          for (const link of getLinkedMorphTargets(selectedMesh, name)) {
                            link.mesh.morphTargetInfluences[link.idx] = nextValue
                          }
                        }
                        requestRender()
                      }}
                    />
                    <span className="morph-value">{value.toFixed(2)}</span>
                    <button
                      className="btn secondary"
                      onClick={() => {
                        const t = snap(insertTime)
                        // Key every shape key on this mesh at its current
                        // value, not just this row — otherwise shapes that
                        // were keyed earlier (e.g. "Neutral" at the start)
                        // keep holding their old value forward through the
                        // whole clip once a later shape (e.g. "Angry"/
                        // "Shocked") gets its own single key, since a track
                        // with one key holds constant across the whole
                        // timeline. Snapshotting all of them here means the
                        // ones currently back at 0 actually get a 0-key too,
                        // so the expressions crossfade instead of stacking.
                        const allValues = morphEntries.map((e) => ({
                          morphName: e.name,
                          value: morphValues[e.idx] ?? 0,
                        }))
                        st().addMorphKeyframesAtTime(getMeshIndex(selectedMesh), allValues, t)
                        if (linkedShapeKeys) {
                          for (const { morphName: linkName, value } of allValues) {
                            for (const link of getLinkedMorphTargets(selectedMesh, linkName)) {
                              st().addMorphKeyframe(getMeshIndex(link.mesh), linkName, t, value)
                            }
                          }
                        }
                      }}
                      title={`Save all shape key values on “${labelOf(selectedMesh.uuid, selectedMesh.name)}” at the current insert time (Key Position in Animate also saves them for the whole character)`}
                    >
                      Key
                    </button>
                  </div>
                )
              })}
            </FxCollapse>
          )}

      {selectedMeshUuids.length > 0 && (
        <FxCollapse title="Colour (whole part)" hint={multi ? `${selectedMeshUuids.length} parts` : labelOf(selectedMesh?.uuid, selectedMesh?.name)} defaultOpen>
          <ColorControl
            color={colorOverride?.color || null}
            solid={!!colorOverride?.solid}
            onChange={applyColor}
            onClear={() => applyColor({ color: null })}
          />
        </FxCollapse>
      )}

      {selectedMeshUuids.length > 0 && (
        <FxCollapse title="Part settings" hint={multi ? `${selectedMeshUuids.length} parts` : labelOf(selectedMesh?.uuid, selectedMesh?.name)} defaultOpen>
          <div className="fx-subhead">Look</div>
          {selectedMeshUuids.some((u) => meshHasAlpha(u)) && (
            <FxCheck
              checked={meshOverrides[selectedMeshUuid]?.alpha !== false}
              onChange={(v) => setPartLook(selectedMeshUuids.filter((u) => meshHasAlpha(u)), { alpha: v })}
              title="Off = this part is drawn solid, so see-through textures stop showing what is behind them"
            >
              Transparency
            </FxCheck>
          )}
          <FxCheck checked={meshOverrides[selectedMeshUuid]?.outline !== false} onChange={(v) => setPartLook(selectedMeshUuids, { outline: v })} title="Draw the ink outline around this part">
            Ink outline
          </FxCheck>
          {flatteners.length > 0 && (
            <FxCheck
              checked={meshOverrides[selectedMeshUuid]?.flatten !== false}
              onChange={(v) => setPartLook(selectedMeshUuids, { flatten: v })}
              title="Off = the flattener leaves this part 3D (keep ear tips, hair strands or glasses round)"
            >
              Flattened (flattener)
            </FxCheck>
          )}
          {flatteners.length > 0 && meshOverrides[selectedMeshUuid]?.flatten !== false && (
            <FxCheck
              checked={meshOverrides[selectedMeshUuid]?.flatShade !== false}
              onChange={(v) => setPartLook(selectedMeshUuids, { flatShade: v })}
              title="Off = the shape is flattened but the part keeps its own lighting. Try this on hair if it shows dark patches."
            >
              Flatten its lighting too
            </FxCheck>
          )}

          <div className="fx-subhead">Light &amp; shadow</div>
          <FxCheck checked={meshOverrides[selectedMeshUuid]?.castShadow !== false} onChange={(v) => setPartLook(selectedMeshUuids, { castShadow: v })} title="Off = this part throws no shadow">
            Casts shadows
          </FxCheck>
          <FxCheck checked={!meshOverrides[selectedMeshUuid]?.shadowImmune} onChange={(v) => setPartLook(selectedMeshUuids, { shadowImmune: !v })} title="Off = shadows from other objects never fall on this part">
            Receives shadows
          </FxCheck>
          <FxCheck checked={!!meshOverrides[selectedMeshUuid]?.rimImmune} onChange={(v) => setPartLook(selectedMeshUuids, { rimImmune: v })} title="On = the edge highlight from the Lighting tab's rim light never touches this part">
            Ignore rim lighting
          </FxCheck>
          <FxCheck checked={!meshOverrides[selectedMeshUuid]?.nightImmune} onChange={(v) => setPartLook(selectedMeshUuids, { nightImmune: !v })} title="Off = this part stays in daylight when Night mode is on">
            Darkens at night
          </FxCheck>
        </FxCollapse>
      )}

      {selectedMeshUuids.length > 0 && (
        <FxCollapse title="Turn into a light" hint="glowing parts, headlights…">
        <LightFromPart
          uuids={selectedMeshUuids}
          label={selectedMeshUuids.length > 1 ? `Turn ${selectedMeshUuids.length} parts into lights` : 'Turn into a light'}
          onCreated={(result, { glow }) => {
            if (!glow) return
            // The part itself should look lit too: a whole-part glow region in the light's colour.
            const overrides = useStore.getState().meshOverrides
            const next = {}
            for (const item of result.items) {
              const mesh = getMeshByUuid(item.uuid)
              const regions = withGlowRegion(mesh, (overrides[item.uuid] && overrides[item.uuid].regions) || [], item.colour)
              if (regions) next[item.uuid] = regions
            }
            const uuids = Object.keys(next)
            if (!uuids.length) return
            recordOverrideEdit(uuids, () => uuids.forEach((u) => useStore.getState().setMeshRegions(u, next[u])))
            applyModelMaterials()
          }}
        />
        </FxCollapse>
      )}

      {selectedMeshUuids.length === 1 && selectedMeshUuid && !isPropPart && (
        <FxCollapse title="Mirror & symmetrise" hint="match one side to the other">
          <SymmetrySection
            meshUuid={selectedMeshUuid}
            resolveMesh={(uuid) => currentModel?.meshes?.find((m) => m.uuid === uuid) || null}
            partsList={(currentModel?.meshes || []).filter((m) => m.uuid !== selectedMeshUuid)}
            labelFor={(m) => labelOf(m.uuid, m.name)}
          />
        </FxCollapse>
      )}

      {selectedMeshUuid && !isPropPart && (rigMeshUuids.length > 0 || selectedMeshUuids.length === 1) && (
        <FxCollapse title="Add bones" hint="hair, hoods, capes…">
          <PartRigSection
            meshUuid={selectedMeshUuid}
            meshUuids={rigMeshUuids.length ? rigMeshUuids : [selectedMeshUuid]}
            resolveMesh={(uuid) => currentModel?.meshes?.find((m) => m.uuid === uuid) || null}
          />
        </FxCollapse>
      )}

      {selectedMeshUuids.length === 1 && selectedMeshUuid && (
        <FxCollapse title="Paint regions" hint="headlights, windows, trim…">
          <RegionEditor
            meshUuid={selectedMeshUuid}
            resolveMesh={(uuid) => currentModel?.meshes?.find((m) => m.uuid === uuid) || getMeshByUuid(uuid)}
          />
        </FxCollapse>
      )}

      {selectedMeshUuids.length > 0 && selectedMeshUuid && (
        <MaterialEditor
          selectedMeshUuids={selectedMeshUuids}
          primaryUuid={selectedMeshUuid}
          resolveMesh={(uuid) => currentModel?.meshes?.find((m) => m.uuid === uuid) || getMeshByUuid(uuid)}
        />
      )}

      {selectedMeshUuids.length > 0 && selectedMeshUuid && (
        <DecimateEditor
          selectedMeshUuids={selectedMeshUuids}
          primaryUuid={selectedMeshUuid}
          resolveMesh={(uuid) => currentModel?.meshes?.find((m) => m.uuid === uuid) || getMeshByUuid(uuid)}
        />
      )}

      {selectedMeshUuids.length > 0 && selectedMeshUuid && (
        <TextureReduceEditor
          selectedMeshUuids={selectedMeshUuids}
          primaryUuid={selectedMeshUuid}
          resolveMesh={(uuid) => currentModel?.meshes?.find((m) => m.uuid === uuid) || getMeshByUuid(uuid)}
        />
      )}

      {selectedMesh && (
        <FxCollapse title="Mesh Physics" hint={clothOn
                ? 'full simulation on'
                : !isPropPart && !softClothEnabled
                  ? 'soft effects paused'
                : softZoneCount
                  ? `${softZoneCount} soft effect${softZoneCount === 1 ? '' : 's'}`
                : multi
                  ? `soft motion across ${selectedClothMeshes.length} parts`
                  : 'soft motion, or drape a cape…'}>
          <div className="fx-buttons" role="group" aria-label="Cloth type">
              <button
                className={`btn ${clothMode === 'game' ? '' : 'secondary'}`}
                aria-pressed={clothMode === 'game'}
                onClick={() => setClothMode('game')}
                title="Clothes and hair the way games do them: presets for hoodies, shirts, jackets, shorts, hair and more"
              >
                Game cloth
              </button>
              <button
                className={`btn ${clothMode === 'soft' ? '' : 'secondary'}`}
                aria-pressed={clothMode === 'soft'}
                onClick={() => setClothMode('soft')}
                title="Cheap and quick: parts of the cloth follow the animation on a spring (jackets, sleeves, hoods, zip pulls)"
              >
                Soft cloth &amp; swing
              </button>
              {!multi && !isPropPart && <button
                className={`btn ${clothMode === 'full' ? '' : 'secondary'}`}
                aria-pressed={clothMode === 'full'}
                onClick={() => setClothMode('full')}
                title="The full cloth simulation: drapes and collides with the body (capes, skirts, sashes). Heavier."
              >
                Full simulation
              </button>}
          </div>
          {!isPropPart && (
            <div className="fx-effects fx-toggle soft-cloth-master">
              <FxCheck
                checked={softClothEnabled}
                onChange={onToggleSoftCloth}
                title="Pause or resume every Game cloth, Soft cloth and Swing effect on this character. Full cloth simulation and prop effects are unaffected."
              >
                Enable cloth &amp; hair physics
              </FxCheck>
              {!softClothEnabled && (
                <FxHelp>Game cloth, soft cloth and swing are paused for this character. Your effect settings are kept; full cloth simulation is unaffected.</FxHelp>
              )}
            </div>
          )}
          {clothMode === 'game' && (
            <GameClothEditor meshes={selectedClothMeshes.length ? selectedClothMeshes : [selectedMesh]} siblings={isPropPart ? null : currentModel?.meshes} clothOn={clothEditorOn} />
          )}
          {clothMode === 'soft' && (
            <SoftClothEditor mesh={selectedMesh} meshes={selectedClothMeshes} clothOn={clothEditorOn} />
          )}
          {clothMode === 'full' && !isPropPart && !multi && (
            <FxEditor>
              <FxIntro eyebrow="FULL SIMULATION" title="Drape cloth over the body" note="Heavier than soft cloth · re-pose, then switch off and on to redrape">
                Drape this mesh (a cape, skirt, sash…) against the rest of the character using its current pose.
              </FxIntro>

              <div className="fx-effects fx-toggle">
                <FxCheck
                  checked={clothOn}
                  onChange={onToggleCloth}
                  title="Drape this mesh (a cape, skirt, sash…) against the rest of the character using its current pose. Re-pose, then toggle off/on to redrape against the new pose."
                >
                  Enable cloth simulation
                </FxCheck>
              </div>

              {clothOn && (
                <>
                  <FxSection step="STEP 1" title="Fabric and drape" label="Fabric and drape">
                    <FxField label="Fabric">
                      <select value={fabricPreset} onChange={(e) => onFabricPreset(e.target.value)}>
                        {Object.keys(FABRIC_PRESETS).map((name) => (
                          <option key={name} value={name}>
                            {name[0].toUpperCase() + name.slice(1)}
                          </option>
                        ))}
                      </select>
                    </FxField>
                    <FxCheck
                      checked={clothOn ? isClothShrinkwrap(selectedMesh.uuid) : shrinkwrap}
                      onChange={onShrinkwrap}
                      title="Pull the cloth tight against the body instead of hanging loose — good for t-shirts, gloves, anything skin-tight rather than a cape or skirt."
                    >
                      Shrinkwrap to body
                    </FxCheck>
                    <FxButtons wide>
                      <button
                        className="btn secondary"
                        onClick={() => {
                          setClothPlaying(!isClothPlaying())
                          bumpCloth()
                        }}
                      >
                        {isClothPlaying() ? '❚❚ Pause' : '▶ Drape'}
                      </button>
                      <button className="btn secondary" onClick={() => stepClothOnce()}>
                        ⤼ Step
                      </button>
                      <button
                        className="btn secondary"
                        onClick={() => {
                          resetCloth(selectedMesh.uuid)
                          bumpCloth()
                        }}
                      >
                        ↺ Reset
                      </button>
                    </FxButtons>
                  </FxSection>

                  <FxSection step="STEP 2" title="Pins" label="Pins">
                    <FxHelp>
                      Pins hold cloth to the body (e.g. a collar or waistband) and move with it once saved — starts pinned along
                      the top edge; use the brush to add/remove pins, then save the group.
                    </FxHelp>
                    <FxButtons wide>
                      <button className={'btn secondary' + (pinTool === 'add' ? ' active' : '')} onClick={() => onPinTool('add')}>
                        📌 Pin
                      </button>
                      <button className={'btn secondary' + (pinTool === 'del' ? ' active' : '')} onClick={() => onPinTool('del')}>
                        ✂ Unpin
                      </button>
                    </FxButtons>
                    <label className="slider-row">
                      <span className="slider-label">Brush size</span>
                      <input type="range" min={1} max={12} step={1} value={brushSize} onChange={(e) => onBrushSize(Number(e.target.value))} />
                      <span className="slider-value">{brushSize}</span>
                    </label>
                    <FxButtons wide>
                      <button
                        className="btn secondary fx-btn-main"
                        onClick={() => {
                          saveVertexGroup(selectedMesh.uuid)
                          setPinToolState(null)
                          bumpCloth()
                        }}
                      >
                        💾 Save Vertex Group
                      </button>
                      <button
                        className="btn secondary danger"
                        title="Remove every pin from this part"
                        onClick={() => {
                          clearPins(selectedMesh.uuid)
                          bumpCloth()
                        }}
                      >
                        Clear pins
                      </button>
                    </FxButtons>
                  </FxSection>
                </>
              )}
            </FxEditor>
          )}
        </FxCollapse>
      )}

      <div className="pose-hint">
        Click a part or a name to select, then drag the gizmo. Shift/Ctrl-click
        adds more parts; Shift/Ctrl-drag a box in the viewport to select every
        part inside it (Shift also keeps the current selection). W/E/R switch
        Move/Rotate/Resize · Esc deselects · Ctrl+Z undoes. Parts attached to the
        skeleton keep following it — an offset eye still turns with the head.
        Object parts don't have shape keys, cloth or keyframing, but move,
        rotate, resize, undo and reset all work the same way.
      </div>
    </div>
  )
}

// One transform row: a label and three click-to-type axis values.
function XformRow({ label, values, format, onChange }) {
  return (
    <div className="xform-row">
      <span className="xform-label">{label}</span>
      {AXES.map((axis, i) => (
        <EditableValue
          key={axis}
          className="xform-value"
          label={`${label} ${axis}`}
          value={values[i]}
          format={format}
          onChange={(v) => {
            const next = values.slice()
            next[i] = v
            onChange(next)
          }}
        />
      ))}
    </div>
  )
}