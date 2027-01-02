import { memo, useCallback, useEffect, useRef, useState } from 'react'
import { confirmDialog } from '../dialogs.js'
import { useStore } from '../store.js'
import EditableValue from './EditableValue.jsx'
import RetargetEditor from './RetargetEditor.jsx'
import LockInPlaceSection from './LockInPlaceSection.jsx'
import MixClipsSection from './MixClipsSection.jsx'
import ToolGroup from './ToolGroup.jsx'
import MotionPathControl from './MotionPathControl.jsx'
import { CharacterSpeed, ObjectSpeed } from './SpeedPanel.jsx'
import ShapeKeyPicker from './ShapeKeyPicker.jsx'
import ReplaceForwardControl from './ReplaceForwardControl.jsx'
import { useRowMenu, RowMenuButton, RowName } from './rowMenu.jsx'
import { applyKeyClick, isTimeSelected, pruneSelection, timesToDelete } from './keySelection.js'
import {
  selectClip,
  selectEdit,
  play,
  pause,
  stop,
  hasActiveAction,
  setLoop as engineSetLoop,
  setSpeed as engineSetSpeed,
  beginBVHImport,
  applyBVHRetarget,
  cancelBVHImport,
  sampleClipToPose,
  bakeClipToTracks,
  trimClip,
  mirrorClip,
  mirrorSecondHalf,
  mirrorAndExtend,
  blendClipFrames,
  groundClip,
  combineClips,
  mixClips,
  clipFromTracks,
  addGeneratedClip,
  exportClipJSON,
  importClipJSON,
  renameClip,
  removeClip,
  getCharacterClipDuration,
  describeClipBoneMismatch,
  updateRootMotionTrack,
  getClipEditKeys,
  getClipInPlacePreference,
  isClipKeysAdopted,
  markClipKeysAdopted,
  overlayForClip,
  setScratchOrigin,
} from '../three/animation.js'
import { runWithoutHistoryCapture } from '../three/undoHistory.js'
import { recordDiscreteKeyframeEdit, setAnimDurationUndoable } from '../three/keyframeHistory.js'
import { keyCharacterPosition } from '../three/keyPosition.js'
import { editFrame } from '../three/frameEdit.js'
import { describeEditing, saveWorking, saveAsNew, suggestedClipName, markEditorSaved, forgetEditorOrigin, startWorkingFromClip, afterClipSaveGuard } from '../three/clipSave.js'
import { adoptClipKeys, keepEditorKeys, switchToClip, switchToEditAnimation } from '../three/clipSwitch.js'
import { setClipMovementRemoved } from '../three/clipMovement.js'
import { setActiveLimbsFollowBody } from '../three/limbFollow.js'
import { recordOverrideEdit } from '../three/materialHistory.js'
import {
  listRecentClips,
  removeRecentClip,
  openRecentClip,
  openClipFromDisk,
  openClipFromFileObject,
  saveClipAs,
  saveClipToHandle,
  hasFileSystemAccess as hasClipFileSystemAccess,
} from '../three/clipLibrary.js'
import { getBoneKeyPoses, getPosedBones, applyPose } from '../three/posing.js'
import { saveClipToLibrary } from '../three/poseLibraryActions.js'
import {
  getCurrentModel,
  refreshSoftCloth,
  getGroundY,
  scrubTimeline,
  stopActiveCharacter,
  scrubAllTimeline,
  getAllTimelineDuration,
  keyObjectAttachmentById,
  removeObjectAttachmentKeyById,
  reapplyAddBonesGroups,
} from '../three/scene.js'
import { setAllDangleCollisionsUndoable } from '../three/dangle.js'
import * as THREE from 'three'
import { simulateRagdollClip } from '../three/ragdoll.js'
import { isBlastHidden } from '../three/debris.js'
import { ObjectRagdoll, ExplodeSection, SliceSection } from './PhysicsSection.jsx'
import {
  getObjectRoots,
  getObjectRootById,
  startObjectAnimation,
  pauseObjectAnimation,
  stopObjectAnimation,
  scrubObjectAnimation,
} from '../three/objects.js'
import { playAll, pauseAll, stopAll, scrubAll } from '../three/globalTransport.js'
import { getCameraKeyValue } from '../three/cameras.js'
import { getLightKeyValue } from '../three/lights.js'

// Collect every keyframe time across joints, the character position, parts and
// cameras, with a count of what's keyed at each — for the overview/manage list.
// True if a captured root-motion track actually goes anywhere (beyond float
// noise) — used to tell "this clip really does walk" apart from "there was
// nothing to preserve".
function rootTravels(keys) {
  if (!keys || keys.length < 2) return false
  const first = keys[0].pos
  let maxDist = 0
  for (const k of keys) {
    const d = Math.hypot(k.pos[0] - first[0], k.pos[1] - first[1], k.pos[2] - first[2])
    if (d > maxDist) maxDist = d
  }
  return maxDist > 0.01
}

// The character's shape-key layout right now, as [{ meshIndex, list: [{ morphName, value }] }]
// ready for addShapeKeysAtTime. A shape key is included if it is currently
// above 0 OR already has keys on the timeline — so one that was brought back
// down to 0 still gets its 0-key and ramps down instead of holding its old
// value (a track with a single key holds across the whole clip). Characters
// whose shape keys were never touched add nothing to the timeline.
function captureShapeKeys() {
  const meshes = getCurrentModel()?.meshes || []
  const existing = useStore.getState().animData.morphs || {}
  const out = []
  meshes.forEach((mesh, meshIndex) => {
    const dict = mesh.morphTargetDictionary
    const influences = mesh.morphTargetInfluences
    if (!dict || !influences) return
    const tracks = existing[meshIndex] || {}
    const list = []
    for (const [morphName, idx] of Object.entries(dict)) {
      const value = influences[idx] ?? 0
      if (value > 1e-4 || tracks[morphName]?.length) list.push({ morphName, value })
    }
    if (list.length) out.push({ meshIndex, list })
  })
  return out
}

// True if a mesh/morph track map has at least one non-empty entry.
// `nested` = true for morph maps ({ meshIndex: { morphName: keys[] } }),
// false for plain mesh transform maps ({ meshIndex: keys[] }).
function hasAny(tracks, nested = false) {
  if (!tracks) return false
  return Object.values(tracks).some((v) =>
    nested ? v && Object.values(v).some((keys) => keys && keys.length) : v && v.length,
  )
}

function collectKeyframes(animData) {
  const map = new Map()
  const entry = (t) => {
    const e = map.get(t) || { time: t, joints: 0, pos: false, parts: 0, cameras: 0, lights: 0, morphs: 0, cut: null }
    map.set(t, e)
    return e
  }
  // Lip sync keys (k.lip) are left out: there is one nearly every frame, and they are managed in Sound & lip sync.
  for (const keys of Object.values(animData.tracks || {})) {
    for (const k of keys) if (!k.lip) entry(k.time).joints++
  }
  for (const k of animData.root || []) entry(k.time).pos = true
  for (const keys of Object.values(animData.meshes || {})) {
    for (const k of keys) entry(k.time).parts++
  }
  for (const keys of Object.values(animData.cameras || {})) {
    for (const k of keys) entry(k.time).cameras++
  }
  for (const keys of Object.values(animData.lights || {})) {
    for (const k of keys) entry(k.time).lights++
  }
  for (const byName of Object.values(animData.morphs || {})) {
    for (const keys of Object.values(byName || {})) {
      for (const k of keys) if (!k.lip) entry(k.time).morphs++
    }
  }
  for (const k of animData.cuts || []) entry(k.time).cut = k.camera
  return [...map.values()].sort((a, b) => a.time - b.time)
}

// One-frame back/forward stepping on the fps grid, with a typeable frame
// number — so you can land exactly on "the next frame" instead of nudging a
// slider and guessing. `onChange` receives a time in seconds.
function FrameStepper({ time, duration, fps, onChange }) {
  const frame = Math.round(time * fps)
  const total = Math.max(0, Math.round(duration * fps))
  const toTime = (f) => Math.min(Math.max(f / fps, 0), duration || 0)
  return (
    <div className="frame-row">
      <button
        className="frame-btn"
        title={`Back one frame (1/${fps}s)`}
        onClick={() => onChange(toTime(frame - 1))}
        disabled={frame <= 0}
      >
        ◀
      </button>
      <span className="frame-label">
        Frame{' '}
        <EditableValue
          value={frame}
          min={0}
          max={total}
          onChange={(f) => onChange(toTime(Math.round(f)))}
          format={(f) => `${Math.round(f)}`}
          className="frame-num"
          label="Frame number"
        />{' '}
        / {total}
      </span>
      <button
        className="frame-btn"
        title={`Forward one frame (1/${fps}s)`}
        onClick={() => onChange(toTime(frame + 1))}
        disabled={frame >= total}
      >
        ▶
      </button>
    </div>
  )
}

// The object tools group left open. Kept outside the panel: an explosion rebuilds it, and its message should stay in view.
let lastObjectGroup = null

function ObjectMovementEditor({ onScrub, onCharacterKeyframe, onCharacterTrackChange }) {
  const allSceneObjects = useStore((s) => s.sceneObjects)
  const selectedObjectId = useStore((s) => s.selectedObjectId)
  const selectedCameraId = useStore((s) => s.selectedCameraId)
  const selectedLightId = useStore((s) => s.selectedLightId)
  const sceneCameras = useStore((s) => s.sceneCameras)
  const sceneLights = useStore((s) => s.sceneLights)
  const activeCharacterId = useStore((s) => s.activeCharacterId)
  const objectAnimData = useStore((s) => s.objectAnimData)
  const hasParticles = useStore((s) => s.sceneObjects.some((item) => item.kind === 'particles' || item.debris))
  const objectAttachmentData = useStore((s) => s.objectAttachmentData)
  const globalTime = useStore((s) => s.globalTime)
  const duration = useStore((s) => s.objectAnimDuration)
  const time = useStore((s) => s.objectAnimTime)
  const playing = useStore((s) => s.objectAnimPlaying)
  const autoKey = useStore((s) => s.objectAutoKeyMovement)
  const fps = useStore((s) => s.animFps)
  const loop = useStore((s) => s.loop)
  const modelInfo = useStore((s) => s.modelInfo)
  const animData = useStore((s) => s.animData)
  const currentTime = useStore((s) => s.currentTime)
  const playback = useStore((s) => s.playback)
  const source = useStore((s) => s.playbackSource)
  const animDuration = useStore((s) => s.animDuration)
  const autoKeyMovement = useStore((s) => s.autoKeyMovement)
  const rippleRootEdit = useStore((s) => s.rippleRootEdit)
  const insertTime = useStore((s) => s.insertTime)
  const selected =
    allSceneObjects.find((object) => object.id === selectedObjectId) ||
    (!selectedObjectId && selectedCameraId == null && selectedLightId == null && modelInfo
      ? allSceneObjects.find((object) => object.isCharacter && object.characterId === activeCharacterId)
      : null)
  const selectedCamera = sceneCameras.find((camera) => camera.id === selectedCameraId) || null
  const selectedLight = sceneLights.find((light) => light.id === selectedLightId) || null
  const isCharacter = !!selected?.isCharacter
  const standaloneSceneMotion = !modelInfo
  const keys = selected?.animationKey ? objectAnimData[selected.animationKey] || [] : []
  const attachmentTrack = selected?.animationKey ? objectAttachmentData[selected.animationKey] : null
  const transformKeys = selectedCamera
    ? animData.cameras?.[selectedCamera.name] || []
    : selectedLight
      ? animData.lights?.[selectedLight.name] || []
      : []
  const sceneMotionDuration = Math.max(
    Number(duration) || 2,
    transformKeys[transformKeys.length - 1]?.time || 0,
  )
  const activeClipName = useStore((s) => s.activeClipName)
  const carryKeysAcrossClips = useStore((s) => s.carryKeysAcrossClips)
  // A clip that doesn't own the editor's position keys plays without them (unless
  // carrying is on), so don't list them as if they were part of it either.
  const characterKeys =
    source === 'clip' && activeClipName && !carryKeysAcrossClips && !isClipKeysAdopted(activeClipName)
      ? []
      : animData.root || []
  const characterTime = Math.min(currentTime, source === 'edit' ? animDuration : duration)
  const characterPlaying = playback === 'playing'
  const [message, setMessage] = useState('')
  const [group, setGroup] = useState(lastObjectGroup)
  const toggleGroup = (id) => {
    lastObjectGroup = group === id ? null : id
    setGroup(lastObjectGroup)
  }
  const st = useStore.getState

  // Multi-select for the key lists below (Ctrl/Cmd-click toggles, Shift-click
  // selects a range). Pressing × on a selected row deletes the whole selection.
  const [selectedKeyTimes, setSelectedKeyTimes] = useState([])
  const keyAnchorRef = useRef(null)
  const activeKeyTimes = selectedCamera || selectedLight
    ? transformKeys.map((k) => k.time)
    : isCharacter
      ? characterKeys.map((k) => k.time)
      : keys.map((k) => k.time)
  const keyTrackId = selectedCamera
    ? `camera:${selectedCamera.id}`
    : selectedLight
      ? `light:${selectedLight.id}`
      : `object:${selected?.id ?? ''}`
  useEffect(() => {
    setSelectedKeyTimes([])
    keyAnchorRef.current = null
  }, [keyTrackId])
  useEffect(() => {
    setSelectedKeyTimes((prev) => {
      const next = pruneSelection(prev, activeKeyTimes)
      return next.length === prev.length ? prev : next
    })
  }, [activeKeyTimes.join('|')])
  // Returns true when the click was a selection gesture (so callers skip scrubbing).
  function onKeyRowClick(event, time) {
    const result = applyKeyClick({
      selection: selectedKeyTimes,
      anchor: keyAnchorRef.current,
      times: activeKeyTimes,
      time,
      shift: event.shiftKey,
      toggle: event.ctrlKey || event.metaKey,
    })
    keyAnchorRef.current = result.anchor
    setSelectedKeyTimes(result.selection)
    return result.handled
  }
  const isDeleteKey = (event) =>
    !event.ctrlKey && !event.metaKey && !event.altKey &&
    (event.key === 'x' || event.key === 'X' || event.key === 'Delete' || event.key === 'Backspace')
  function deleteCharacterKeys(times) {
    recordDiscreteKeyframeEdit(() => st().deleteRootKeyframes(times))
    setSelectedKeyTimes([])
    onCharacterTrackChange?.(characterTime)
  }
  function deleteTransformKeys(times) {
    const track = selectedCamera || selectedLight
    if (!track) return
    if (selectedCamera) st().deleteCameraKeyframes(selectedCamera.name, times)
    else st().deleteLightKeyframes(selectedLight.name, times)
    setSelectedKeyTimes([])
  }
  const keyRowClass = (time) => (isTimeSelected(selectedKeyTimes, time) ? ' selected' : '')
  const keyDeleteTitle = (time, single) =>
    isTimeSelected(selectedKeyTimes, time) && selectedKeyTimes.length > 1
      ? `Delete the ${selectedKeyTimes.length} selected keyframes`
      : single

  function onKeyframe() {
    if (selectedCamera) {
      const key = getCameraKeyValue(selectedCamera.id)
      if (!key) return
      const keyTime = Math.round((standaloneSceneMotion ? time : insertTime) * fps) / fps
      st().addCameraKeyframe(selectedCamera.name, keyTime, { pos: key.pos, quat: key.quat, scale: key.scale })
      setMessage(`Saved ${selectedCamera.name} at ${keyTime.toFixed(2)}s.`)
      return
    }
    if (selectedLight) {
      const key = getLightKeyValue(selectedLight.id)
      if (!key) return
      const keyTime = Math.round((standaloneSceneMotion ? time : insertTime) * fps) / fps
      st().addLightKeyframe(selectedLight.name, keyTime, {
        pos: key.pos,
        quat: key.quat,
        scale: key.scale,
        color: key.color,
        intensity: key.intensity,
      })
      setMessage(`Saved ${selectedLight.name} at ${keyTime.toFixed(2)}s.`)
      return
    }
    const root = selected && getObjectRootById(selected.id)
    if (!root) return
    const keyTime = Math.round((isCharacter ? characterTime : time) * fps) / fps
    if (isCharacter) {
      const key = {
        time: keyTime,
        pos: root.position.toArray(),
        quat: root.quaternion.toArray(),
      }
      if (onCharacterKeyframe) onCharacterKeyframe(key)
      else st().addRootKeyframe(keyTime, key.pos, key.quat, rippleRootEdit)
      setMessage(`Saved ${selected.name}'s position at ${keyTime.toFixed(2)}s.`)
      return
    }
    if (!selected.animationKey) return
    st().addObjectTransformKeyframe(selected.animationKey, keyTime, {
      position: root.position.toArray(),
      quaternion: root.quaternion.toArray(),
      scale: root.scale.toArray(),
    }, rippleRootEdit)
    setMessage(`Saved ${selected.name} at ${keyTime.toFixed(2)}s. Add another key at a different time to create a smooth transition.`)
  }

  function onPlay() {
    if (playing) {
      pauseObjectAnimation()
      return
    }
    if (!startObjectAnimation()) setMessage('Add at least one object keyframe before playing.')
  }

  function keyAttachment(boneName) {
    if (!selected?.animationKey) return
    const ok = keyObjectAttachmentById(selected.id, boneName, globalTime)
    setMessage(
      ok
        ? `${boneName ? `Attach to ${boneName}` : 'Release object'} keyed at ${globalTime.toFixed(2)}s.`
        : `Could not attach to "${boneName}" on the active character.`,
    )
  }

  function goToAttachmentKey(keyTime) {
    scrubAllTimeline(keyTime)
  }

  function onSetTransformKeyTime(time) {
    const snapped = Math.round(time * fps) / fps
    if (standaloneSceneMotion) {
      scrubObjectAnimation(snapped)
      return
    }
    st().setInsertTime(snapped)
    if (modelInfo) onScrub(snapped)
    else st().setCurrentTime(snapped)
  }

  if (selectedCamera || selectedLight) {
    const cameraTrack = !!selectedCamera
    const item = selectedCamera || selectedLight
    return (
      <div className="movement-track">
        <div className="movement-heading">{cameraTrack ? 'Camera movement' : 'Light movement'}</div>
        <p className="panel-hint">
          Move, rotate, or resize the selected {cameraTrack ? 'camera' : 'light'} in Object mode and key its transform on the Animate timeline.
        </p>
        {standaloneSceneMotion ? (
          <>
            <div className="kf-numbers">
              <label>
                Duration
                <input
                  type="number"
                  min={0.1}
                  step={0.1}
                  value={duration}
                  onChange={(event) => st().setObjectAnimDuration(Math.max(0.1, Number(event.target.value)))}
                />
                s
              </label>
            </div>
            <label className="slider-row">
              <span className="slider-label">Time</span>
              <input
                type="range"
                min={0}
                max={sceneMotionDuration}
                step={1 / fps}
                value={Math.min(time, sceneMotionDuration)}
                disabled={playing}
                onChange={(event) => scrubObjectAnimation(Number(event.target.value))}
              />
              <EditableValue
                value={time}
                min={0}
                max={sceneMotionDuration}
                onChange={scrubObjectAnimation}
                format={(value) => `${value.toFixed(2)}s`}
                label="Camera or light animation time"
              />
            </label>
            <div className="kf-actions">
              <button className="btn secondary" onClick={() => scrubObjectAnimation(0)} disabled={playing}>Start</button>
              <button className="btn secondary" onClick={() => scrubObjectAnimation(sceneMotionDuration)} disabled={playing}>End</button>
              <button className="btn" onClick={onPlay} disabled={!playing && !transformKeys.length}>
                {playing ? 'Pause' : 'Play'}
              </button>
            </div>
          </>
        ) : (
          <>
            <div className="kf-numbers">
              <label>
                Duration
                <input
                  type="number"
                  min={0.1}
                  step={0.1}
                  value={animDuration}
                  onChange={(event) => setAnimDurationUndoable(Math.max(0.1, Number(event.target.value)))}
                />
                s
              </label>
            </div>
            <label className="slider-row">
              <span className="slider-label">Key time</span>
              <input
                type="range"
                min={0}
                max={animDuration}
                step={1 / fps}
                value={Math.min(insertTime, animDuration)}
                onChange={(event) => onSetTransformKeyTime(Number(event.target.value))}
              />
              <EditableValue
                value={insertTime}
                min={0}
                max={animDuration}
                onChange={onSetTransformKeyTime}
                format={(value) => `${value.toFixed(2)}s`}
                label="Camera or light key time"
              />
            </label>
          </>
        )}
        <div className="kf-actions">
          <button className="btn secondary" onClick={onKeyframe} disabled={standaloneSceneMotion && playing}>
            Key selected {cameraTrack ? 'camera' : 'light'}{transformKeys.length ? ` (${transformKeys.length})` : ''}
          </button>
        </div>
        {transformKeys.length > 0 && (
          <div className="kf-list" style={{ marginTop: 8 }}>
            {transformKeys.map((key) => (
              <div
                key={key.time}
                className={'kf-list-row' + (Math.abs(key.time - (standaloneSceneMotion ? time : currentTime)) < 1e-4 ? ' active' : '') + keyRowClass(key.time)}
                title="Select this transform key on the timeline (Ctrl/Cmd-click or Shift-click to select several)"
                role="button"
                tabIndex={0}
                onClick={(event) => {
                  if (onKeyRowClick(event, key.time)) return
                  onSetTransformKeyTime(key.time)
                }}
                onKeyDown={(event) => {
                  if (event.target !== event.currentTarget) return
                  if (event.key === 'Enter' || event.key === ' ') {
                    event.preventDefault()
                    onSetTransformKeyTime(key.time)
                  } else if (isDeleteKey(event)) {
                    event.preventDefault()
                    event.stopPropagation()
                    deleteTransformKeys(timesToDelete(selectedKeyTimes, key.time))
                  }
                }}
              >
                <span className="kf-time">{key.time.toFixed(2)}s</span>
                <span className="kf-what">{item.name} transform</span>
                <button
                  className="kf-del"
                  title={keyDeleteTitle(key.time, `Delete this ${cameraTrack ? 'camera' : 'light'} keyframe`)}
                  onClick={(event) => {
                    event.stopPropagation()
                    deleteTransformKeys(timesToDelete(selectedKeyTimes, key.time))
                  }}
                >
                  ×
                </button>
              </div>
            ))}
          </div>
        )}
        {message && <div className="pose-msg">{message}</div>}
      </div>
    )
  }

  if (isCharacter) {
    return (
      <div className={!modelInfo?.bones?.length ? 'movement-track' : undefined}>
        {!modelInfo?.bones?.length && (
          <>
            <div className="movement-heading">Character Movement Keys</div>
            <div className="kf-help">Save the character's position as it moves.</div>
            <ShapeKeyPicker />
            <label className="toggle-row" title="Automatically save a position key when you finish moving or turning the character.">
              <input
                type="checkbox"
                checked={!!autoKeyMovement}
                onChange={(event) => st().setAutoKeyMovement(event.target.checked)}
              />
              Auto-key changes
            </label>
            <MotionPathControl />
          </>
        )}
        {characterKeys.length > 0 && (
          <div className="kf-list" style={{ marginTop: 8 }}>
            {characterKeys.map((key) => (
              <div
                key={key.time}
                className={'kf-list-row' + (Math.abs(key.time - characterTime) < 1e-4 ? ' active' : '') + keyRowClass(key.time)}
                title="Select this position on the timeline (Ctrl/Cmd-click or Shift-click to select several)"
                role="button"
                tabIndex={0}
                onClick={(event) => {
                  if (onKeyRowClick(event, key.time)) return
                  onScrub(key.time)
                }}
                onKeyDown={(event) => {
                  if (event.target !== event.currentTarget) return
                  if (event.key === 'Enter' || event.key === ' ') {
                    event.preventDefault()
                    onScrub(key.time)
                  } else if (isDeleteKey(event)) {
                    event.preventDefault()
                    event.stopPropagation()
                    deleteCharacterKeys(timesToDelete(selectedKeyTimes, key.time))
                  }
                }}
              >
                <span onClick={(event) => event.stopPropagation()}>
                  <EditableValue
                    value={key.time}
                    min={0}
                    max={source === 'edit' ? animDuration : duration}
                    onChange={(nextTime) => {
                      const snappedTime = Math.round(nextTime * fps) / fps
                      recordDiscreteKeyframeEdit(() => st().moveRootKeyframe(key.time, snappedTime))
                      onCharacterTrackChange?.(snappedTime)
                    }}
                    format={(value) => `${value.toFixed(2)}s`}
                    className="kf-time"
                    label={`Position key time, currently ${key.time.toFixed(2)} seconds`}
                  />
                </span>
                <span className="kf-what">{selected.name} position</span>
                <button
                  className="kf-del"
                  title={keyDeleteTitle(key.time, 'Delete this position keyframe')}
                  onClick={(event) => {
                    event.stopPropagation()
                    deleteCharacterKeys(timesToDelete(selectedKeyTimes, key.time))
                  }}
                >
                  ×
                </button>
              </div>
            ))}
          </div>
        )}
        {message && <div className="pose-msg">{message}</div>}
      </div>
    )
  }

  return (
    <div className="panel movement-panel">
      <div className="movement-heading">Object movement</div>
      <p className="panel-hint">
        Move the selected object, set a time, and key its position. Playback smoothly transitions between keys.
      </p>

      <div className="kf-numbers">
        <label>
          Duration
          <input
            type="number"
            min={0.1}
            step={0.1}
            value={duration}
            onChange={(event) => st().setObjectAnimDuration(Math.max(0.1, Number(event.target.value)))}
          />
          s
        </label>
      </div>

      <label className="slider-row">
        <span className="slider-label">Time</span>
        <input
          type="range"
          min={0}
          max={duration}
          step={1 / fps}
          value={Math.min(time, duration)}
          disabled={playing}
          onChange={(event) => scrubObjectAnimation(Number(event.target.value))}
        />
        <EditableValue
          value={time}
          min={0}
          max={duration}
          onChange={scrubObjectAnimation}
          format={(value) => value.toFixed(2) + 's'}
          label="Animation time"
        />
      </label>

      <div className="kf-actions">
        <button className="btn secondary" onClick={() => scrubObjectAnimation(0)} disabled={playing}>Start</button>
        <button className="btn secondary" onClick={() => scrubObjectAnimation(duration)} disabled={playing}>End</button>
        <button className="btn secondary" onClick={onKeyframe} disabled={!selected || playing}>
          Key selected object{keys.length ? ` (${keys.length})` : ''}
        </button>
        <button
          className="btn secondary"
          onClick={() => st().setRippleRootEdit(!rippleRootEdit)}
          aria-pressed={rippleRootEdit}
          title="When you key a new size, give every later key of this object the same change in size."
        >
          {rippleRootEdit ? '✓ ' : ''}Carry 
        </button>
      </div>

      <div className="kf-actions" style={{ marginTop: 8 }}>
        <button className="btn" onClick={onPlay} disabled={!playing && !hasParticles && !Object.values(objectAnimData).some((track) => track.length)}>
          {playing ? 'Pause' : 'Play'}
        </button>
        <button className="btn secondary" onClick={stopObjectAnimation}>Stop</button>
        <label className="toggle-row" style={{ flex: '0 0 auto', margin: 0 }}>
          <input type="checkbox" checked={loop} onChange={(event) => st().setLoop(event.target.checked)} />
          Loop
        </label>
      </div>

      <label className="toggle-row" style={{ marginTop: 8 }} title="Save a keyframe automatically whenever you finish moving the selected object.">
        <input type="checkbox" checked={autoKey} onChange={(event) => st().setObjectAutoKeyMovement(event.target.checked)} />
        Auto-key when moving objects
      </label>
      <MotionPathControl />

      {keys.length > 0 && (
        <div className="kf-list" style={{ marginTop: 8 }}>
          {keys.map((key) => (
            <div
              key={key.time}
              className={'kf-list-row' + (Math.abs(key.time - time) < 1e-4 ? ' active' : '') + keyRowClass(key.time)}
              title="Ctrl/Cmd-click or Shift-click to select several keys"
              onClick={(event) => { onKeyRowClick(event, key.time) }}
            >
              <button
                className="kf-time"
                onClick={(event) => {
                  if (event.shiftKey || event.ctrlKey || event.metaKey) return // let the row handle selection
                  scrubObjectAnimation(key.time)
                }}
              >
                {key.time.toFixed(2)}s
              </button>
              <span className="kf-what">{selected.name}</span>
              <button
                className="kf-del"
                title={keyDeleteTitle(key.time, 'Delete this keyframe')}
                onClick={(event) => {
                  event.stopPropagation()
                  const doomed = timesToDelete(selectedKeyTimes, key.time)
                  st().deleteObjectTransformKeyframes(selected.animationKey, doomed)
                  setSelectedKeyTimes([])
                }}
              >
                ×
              </button>
            </div>
          ))}
        </div>
      )}

      {selected.animationKey && (
        <ToolGroup title="Speed" hint="Start slowly, stop softly or bounce" open={group === 'speed'} onToggle={() => toggleGroup('speed')}>
          <ObjectSpeed animationKey={selected.animationKey} onScrub={scrubObjectAnimation} onPlay={onPlay} playing={playing} />
        </ToolGroup>
      )}
      {selected.kind === 'model' && (
        <ToolGroup title="Ragdoll, slice and explode" hint="Fall over, be cut up, or burst into pieces" open={group === 'ragdoll'} onToggle={() => toggleGroup('ragdoll')}>
          <ObjectRagdoll id={selected.id} />
          <SliceSection id={selected.id} />
          <ExplodeSection id={selected.id} />
        </ToolGroup>
      )}
      {selected.animationKey && (
        <ToolGroup
          title="Pick up / release"
          hint={selected.attachedBoneName ? `Attached to ${selected.attachedBoneName}` : 'Put it in a hand, then set it down'}
          open={group === 'attach'}
          onToggle={() => toggleGroup('attach')}
        >
          <p className="panel-hint">
            Set the All animation playhead to the action time, choose a hand or other bone and key it.
            Later, press <b>Key release</b> to let go or set the object down.
          </p>
          <label className="field-label" htmlFor="attachment-bone-select">Pick up at {globalTime.toFixed(2)}s</label>
          <div className="radio-hint" style={{ marginBottom: 4 }} aria-live="polite">
            {selected.attachedBoneName
              ? `Currently attached to ${selected.attachedBoneName}.`
              : 'Currently free in the scene.'}
          </div>
          <select
            id="attachment-bone-select"
            className="select"
            value={selected.attachedBoneName || ''}
            disabled={playing || playback === 'playing' || !modelInfo?.bones?.length}
            onChange={(event) => {
              if (event.target.value) keyAttachment(event.target.value)
            }}
            aria-describedby="attachment-key-help"
          >
            <option value="">Choose a bone…</option>
            {(modelInfo?.bones || []).map((bone) => (
              <option key={bone.name} value={bone.name}>{bone.name}</option>
            ))}
          </select>
          <button
            className="btn secondary"
            style={{ marginTop: 6 }}
            disabled={playing || playback === 'playing'}
            onClick={() => keyAttachment(null)}
          >
            Key release / set down at {globalTime.toFixed(2)}s
          </button>
          <div id="attachment-key-help" className="radio-hint" style={{ marginTop: 4 }}>
            Choosing a bone keys pickup. Use Key release / set down to detach at the current All animation time.
            Pause playback before changing attachment.
          </div>
          {attachmentTrack?.keys?.length > 0 && (
            <div className="kf-list" aria-label={`${selected.name} attachment events`} style={{ marginTop: 8 }}>
              {attachmentTrack.keys.map((key) => (
                <div
                  key={key.time}
                  className={'kf-list-row' + (Math.abs(key.time - globalTime) < 1e-3 ? ' active' : '')}
                >
                  <button
                    className="kf-time"
                    onClick={() => goToAttachmentKey(key.time)}
                    title="Move the All animation playhead to this pickup/release"
                    aria-label={`Go to ${key.boneName ? `pickup on ${key.boneName}` : 'release'} at ${key.time.toFixed(2)} seconds`}
                  >
                    {key.time.toFixed(2)}s
                  </button>
                  <span className="kf-what">
                    {key.boneName
                      ? `Pick up · ${key.characterName || 'character'} / ${key.boneName}`
                      : 'Release / set down'}
                  </span>
                  <button
                    className="kf-del"
                    title="Delete this pickup/release key"
                    aria-label={`Delete attachment key at ${key.time.toFixed(2)} seconds`}
                    onClick={() => removeObjectAttachmentKeyById(selected.id, key.time)}
                  >
                    ×
                  </button>
                </div>
              ))}
            </div>
          )}
        </ToolGroup>
      )}

      {message && <div className="pose-msg">{message}</div>}
    </div>
  )
}

// Side-panel section: play baked clips or author a simple in-app keyframe
// animation. Playback drives the bones, so it's mutually exclusive with posing —
// the engine suspends the gizmo while a clip is armed and restores the rest pose
// on Stop.
// The clip dropdown lives in a panel that re-renders on every frame while anything plays (currentTime,
// globalTime ...). A controlled native <select> that is re-rendered that often gets its option state
// rewritten under the open popup, and the browser closes it again at once - so the dropdown looked dead
// whenever another character was playing. Memoised on its real inputs, it only re-renders when the
// active clip or the list of clips actually changes.
const NO_CLIP_NAMES = []
const ClipSelect = memo(function ClipSelect({ value, bakedNames, importedNames, onChange }) {
  const names = [...(bakedNames || []), ...(importedNames || [])]
  return (
    <select
      className="select"
      value={value || ''}
      onChange={(e) => onChange(e.target.value)}
      aria-label="Character motion clip"
    >
      <option value="">Choose a motion clip…</option>
      {names.map((name, i) => (
        <option key={i} value={name}>
          {name || `(clip ${i + 1})`}
        </option>
      ))}
    </select>
  )
})

export default function AnimationPanel() {
  const modelInfo = useStore((s) => s.modelInfo)
  const sceneObjects = useStore((s) => s.sceneObjects)
  const selectedObjectId = useStore((s) => s.selectedObjectId)
  const selectedCameraId = useStore((s) => s.selectedCameraId)
  const selectedLightId = useStore((s) => s.selectedLightId)
  const sceneCameras = useStore((s) => s.sceneCameras)
  const sceneLights = useStore((s) => s.sceneLights)
  const activeCharacterId = useStore((s) => s.activeCharacterId)
  const selectedBoneName = useStore((s) => s.selectedBoneName)
  const windEnabled = useStore((s) => s.windEnabled)
  const windDirection = useStore((s) => s.windDirection)
  const windStrength = useStore((s) => s.windStrength)
  const windFluctuation = useStore((s) => s.windFluctuation)
  const dangleChains = useStore((s) => s.dangleChains)
  const meshOverrides = useStore((s) => s.meshOverrides)

  const playback = useStore((s) => s.playback)
  const source = useStore((s) => s.playbackSource)
  const activeClipName = useStore((s) => s.activeClipName)
  const removeClipMovement = useStore((s) => s.removeClipMovement)
  const loop = useStore((s) => s.loop)
  const speed = useStore((s) => s.speed)
  const duration = useStore((s) => s.duration)
  const currentTime = useStore((s) => s.currentTime)

  const animFps = useStore((s) => s.animFps)
  const animDuration = useStore((s) => s.animDuration)
  const insertTime = useStore((s) => s.insertTime)
  const animData = useStore((s) => s.animData)

  const importedClipNames = useStore((s) => s.importedClipNames)
  const carryKeysAcrossClips = useStore((s) => s.carryKeysAcrossClips)
  const rippleRootEdit = useStore((s) => s.rippleRootEdit)
  const replaceEditsForward = useStore((s) => s.replaceEditsForward)
  const blendNearbyEdits = useStore((s) => s.blendNearbyEdits)
  const limbsFollowBody = useStore((s) => s.limbsFollowBody)
  const blendNearbyFrames = useStore((s) => s.blendNearbyFrames)
  const autoKeyMovement = useStore((s) => s.autoKeyMovement)
  const characterOrder = useStore((s) => s.characterOrder)
  const stopAtFirstClipEnd = useStore((s) => s.stopAtFirstClipEnd)
  const setStopAtFirstClipEnd = useStore((s) => s.setStopAtFirstClipEnd)
  const objectAnimData = useStore((s) => s.objectAnimData)
  const objectAttachmentData = useStore((s) => s.objectAttachmentData)
  const allDebris = useStore((s) => s.sceneObjects.some((item) => item.debris))
  const hasObjectAnimation =
    allDebris ||
    Object.values(objectAnimData || {}).some((keys) => keys && keys.length) ||
    Object.values(objectAttachmentData || {}).some((track) => track?.keys?.length) ||
    (characterOrder.length === 0 &&
      (Object.values(animData.cameras || {}).some((keys) => keys?.length) ||
        Object.values(animData.lights || {}).some((keys) => keys?.length)))
  const objectAnimPlaying = useStore((s) => s.objectAnimPlaying)
  // Anything at all running (the active character, or scene motion). Other
  // characters' playing state isn't in the store, but Play all / Pause all
  // start and stop them together with the active one.
  const anythingPlaying = playback === 'playing' || objectAnimPlaying
  // "All animation" timeline: one playhead over every character + scene item.
  // `characters` is subscribed only so the length re-computes when any
  // character's clip / keyframes change.
  const globalTime = useStore((s) => s.globalTime)
  useStore((s) => s.characters)
  const hasParticles = useStore((s) => s.sceneObjects.some((item) => item.kind === 'particles'))
  const globalDuration = characterOrder.length > 0 || hasObjectAnimation || hasParticles ? getAllTimelineDuration() : 0

  const st = useStore.getState // for imperative setters inside handlers
  function selectActiveClip(name, opts, data = st().animData, inPlace = removeClipMovement) {
    return selectClip(name, { ...opts, inPlace }, data)
  }
  const model = getCurrentModel()
  const meshPhysicsZones = (model?.meshes || [])
    .flatMap((mesh) => meshOverrides[mesh.uuid]?.softZones || [])
    .filter((zone) => zone.mode === 'soft')
  const allDangleCollisionsEnabled = dangleChains.length > 0 && dangleChains.every((chain) =>
    chain.collideWithBones === true && chain.collideWithMesh === true && chain.collideWithSelf === true,
  )
  const allMeshPhysicsCollisionsEnabled = meshPhysicsZones.length > 0 && meshPhysicsZones.every((zone) =>
    zone.collideWithMeshes === true && (zone.mode !== 'soft' || zone.collideWithSelf === true),
  )

  function setAllMeshPhysicsCollisions(enabled) {
    const currentModel = getCurrentModel()
    if (!currentModel) return
    const updates = {}
    for (const mesh of currentModel.meshes || []) {
      const zones = st().meshOverrides[mesh.uuid]?.softZones || []
      if (zones.some((zone) => zone.mode === 'soft')) {
        updates[mesh.uuid] = zones.map((zone) => zone.mode === 'soft'
          ? { ...zone, collideWithMeshes: enabled, collideWithSelf: enabled }
          : zone)
      }
    }
    const uuids = Object.keys(updates)
    if (!uuids.length) return
    recordOverrideEdit(
      uuids,
      () => uuids.forEach((uuid) => st().setMeshSoftZones(uuid, updates[uuid])),
      activeCharacterId,
      { discrete: true },
    )
    refreshSoftCloth()
  }
  const bvhRef = useRef(null)
  const clipFileRef = useRef(null)
  const clipChangeRef = useRef(null) // always the latest onClipChange, so ClipSelect gets a stable callback
  const handleClipSelect = useCallback((name) => clipChangeRef.current?.(name), [])
  const [bvhMsg, setBvhMsg] = useState(null)
  const [clipBoneWarning, setClipBoneWarning] = useState(null) // set when a selected/imported clip doesn't match this model's bones
  const [recentClips, setRecentClips] = useState([])
  const [trimOpen, setTrimOpen] = useState(false)
  const [blendCount, setBlendCount] = useState(1) // frames added between each pair of keys by the blend tools
  const [mirrorRegion, setMirrorRegion] = useState('whole')
  const [trimRange, setTrimRange] = useState([0, 0]) // [start, end] seconds
  const [extrasTab, setExtrasTab] = useState(null) // 'clips' | 'character': which tools tab is open, if any
  const [extrasGroup, setExtrasGroup] = useState({ clips: null, character: null }) // the group folded out in each (one at a time)
  const toggleGroup = (tab, id) => setExtrasGroup((cur) => ({ ...cur, [tab]: cur[tab] === id ? null : id }))
  const clipFilesRef = useRef(new Map()) // clip name -> the .3dclip file it was opened from / saved to
  const [saveNaming, setSaveNaming] = useState(null) // { name } while the Save as… name form is open
  const [combineSel, setCombineSel] = useState([]) // checked clip names, in combine order
  const [combineMatchGround, setCombineMatchGround] = useState(true) // keep feet on the same ground level across clips
  const [combineInPlace, setCombineInPlace] = useState(false) // strip horizontal hip travel from the combined clip
  const [bvhBusy, setBvhBusy] = useState(false)
  const [kfMsg, setKfMsg] = useState(null) // feedback after adding a keyframe
  const [blankFrames, setBlankFrames] = useState(4) // how many frames to insert
  const [ragdollMsg, setRagdollMsg] = useState(null) // feedback after a ragdoll bake
  const [boneResetMsg, setBoneResetMsg] = useState(null) // feedback after Reset bone physics
  const [renamingClip, setRenamingClip] = useState(null) // clip name being renamed in the "Clips on this character" list
  const [trimTarget, setTrimTarget] = useState(null) // which clip the Trim panel is cutting
  const clipMenu = useRowMenu()
  // "Keep original movement" — when baking a clip (e.g. mocap) to editable
  // keyframes, also carry over the root/hip's world travel so a walk clip
  // doesn't end up walking on the spot once it's editable.
  const [preserveMotion, setPreserveMotion] = useState(true)
  // When a BVH is parsed, this holds the mapping editor state until the user
  // confirms (Retarget) or cancels: { name, sourceBones, targetBones, slots }.
  const [mapping, setMapping] = useState(null)
  const selectedSceneObject =
    sceneObjects.find((object) => object.id === selectedObjectId) ||
    (!selectedObjectId && selectedCameraId == null && selectedLightId == null && modelInfo
      ? sceneObjects.find((object) => object.isCharacter && object.characterId === activeCharacterId)
      : null)
  const hasTransformItemSelected =
    !!selectedSceneObject ||
    sceneCameras.some((camera) => camera.id === selectedCameraId) ||
    sceneLights.some((light) => light.id === selectedLightId)
  const hasCharacterSelected = selectedSceneObject
    ? !!selectedSceneObject.isCharacter
    : selectedCameraId == null && selectedLightId == null && !!modelInfo

  useEffect(() => {
    refreshRecentClips()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  useEffect(() => {
    setCombineSel([])
  }, [activeCharacterId])

  // The title bar's Animation > Manage clips… asks for the clip tools to be open.
  const manageClipsRequested = useStore((s) => s.manageClipsRequested)
  useEffect(() => {
    if (!manageClipsRequested) return
    setExtrasTab('clips')
    useStore.getState().setManageClipsRequested(false)
  }, [manageClipsRequested])

  useEffect(() => {
    const available = [...(modelInfo?.clipNames || NO_CLIP_NAMES), ...importedClipNames]
    setCombineSel((sel) => {
      const remaining = sel.filter((name) => available.includes(name))
      return remaining.length === sel.length ? sel : remaining
    })
  }, [modelInfo, importedClipNames])

  // Transport actions shared by the keyboard and the title bar's Animation menu (which asks via the store):
  // play / pause, step a frame, jump to the start or end, and Key Position. Returns whether it did anything.
  function runTransport(action) {
    if (!modelInfo || !hasCharacterSelected) return false
    if (action === 'playPause') {
      onPauseToggle()
      return true
    }
    if (action === 'keyPosition') {
      if (playback === 'playing') return false
      onKeyPositionHere()
      return true
    }
    const end = source === 'edit' ? animDuration : duration
    if (source !== 'edit' && !activeClipName) return false
    const frame = (t) => Math.min(Math.max(t, 0), end)
    if (action === 'stepBack' || action === 'stepForward') {
      const dir = action === 'stepBack' ? -1 : 1
      onScrub(frame((Math.round(currentTime * animFps) + dir) / animFps))
      return true
    }
    if (action === 'start') {
      onScrub(0)
      return true
    }
    if (action === 'end') {
      onScrub(frame(end))
      return true
    }
    return false
  }

  // Space = play/pause, ←/→ = step a frame, Home / End = jump to the start / end, K = Key Position. Re-registered
  // every render so the handler always closes over fresh state; ignored while typing in a field or inside a dialog.
  useEffect(() => {
    function onKey(e) {
      const tag = e.target.tagName
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || e.target.isContentEditable)
        return
      if (e.target.closest?.('[role="dialog"], [role="menu"], [role="slider"], [role="separator"]')) return
      if (e.ctrlKey || e.metaKey || e.altKey) return
      if (!modelInfo || !hasCharacterSelected) return
      if (e.key === ' ') {
        // Space is the transport toggle everywhere outside text fields — a
        // clicked button keeps focus, so blur it or its native Space activation
        // fires on keyup too. Buttons remain keyboard-activatable via Enter.
        e.preventDefault()
        if (tag === 'BUTTON') e.target.blur()
        runTransport('playPause')
        return
      }
      const action = {
        ArrowLeft: 'stepBack',
        ArrowRight: 'stepForward',
        Home: 'start',
        End: 'end',
        k: 'keyPosition',
        K: 'keyPosition',
      }[e.key]
      // The 3D view uses the arrow keys itself when it has focus (pan / orbit).
      if (!action || (e.key.startsWith('Arrow') && tag === 'CANVAS')) return
      if (runTransport(action)) e.preventDefault()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  })

  // The title bar's Animation menu asks for the same actions through the store.
  const transportRequest = useStore((s) => s.transportRequest)
  useEffect(() => {
    if (!transportRequest) return
    st().clearTransportRequest()
    runTransport(transportRequest.action)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [transportRequest])

  // These effects must run on every render, even when nothing is
  // loaded — see the comment on the early returns just below for why moving
  // them here (above both `if (!modelInfo) return null` and `if (!hasClips
  // && !hasBones) return null`) is not just tidiness but a correctness fix:
  // conditionally skipping hooks after an early return is a rules-of-hooks
  // violation (React error #300, "rendered fewer hooks than expected") the
  // moment this component re-renders with modelInfo flipping from set to
  // null on the SAME mounted instance — exactly what happens on Clear, and
  // during a project reload's brief moment with no character loaded yet.
  // AnimationPanel stays mounted across both (unlike BonePanel/MeshPanel,
  // which unmount via their own Accordion's `mode === …` condition in
  // App.jsx), so it's the one place in this file that previously called
  // hooks after a conditional return. See Titlebar.blackscreen.test.js.
  // A clip put on the character from the Pose Library asks for its remembered keyframes to be loaded here.
  const adoptRequest = useStore((s) => s.adoptClipRequest)
  useEffect(() => {
    if (!adoptRequest) return
    st().requestAdoptClipKeys(null)
    if (st().activeClipName === adoptRequest) adoptClipKeys(adoptRequest)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [adoptRequest])
  useEffect(() => {
    if (!modelInfo || !hasCharacterSelected || source !== 'edit' || Math.abs(insertTime - currentTime) <= 1e-6) return
    if (playback === 'playing') {
      st().setInsertTime(currentTime)
    } else {
      if (playback === 'stopped') {
        const editDuration = selectEdit(animData, animDuration, { loop, speed })
        st().setDuration(editDuration)
        st().setPlayback('paused')
      }
      scrubTimeline(insertTime)
      st().setCurrentTime(insertTime)
    }
  }, [currentTime, insertTime, playback, source, st, modelInfo, hasCharacterSelected, animData, animDuration, loop, speed])
  // "All animation" timeline: shown in every Animate view (character selected,
  // or a prop / nothing selected) whenever a character is loaded. In a scene
  // with only props the object's own transport already drives every object,
  // so a second bar there would just duplicate it.
  const globalTimelineSection = (
    <>
      {/* All animation: one timeline for every character and scene item */}
      {(characterOrder.length > 0 || hasObjectAnimation) && (
        <div className="global-timeline">
          <div className="field-label">All animation</div>
          <div className="kf-help">
            One timeline for every character and scene item. Each keeps its own clip or motion — this
            plays, pauses and scrubs them all together.
          </div>
          <div className="transport">
            <button
              className="btn"
              onClick={anythingPlaying ? onPauseAll : onPlayAll}
              title={
                anythingPlaying
                  ? 'Pause every loaded character and any object motion (Play all resumes)'
                  : 'Play every loaded character and any keyed object motion at the same time'
              }
            >
              {anythingPlaying ? '❚❚ Pause all' : '▶ Play all'}
              {characterOrder.length > 0 ? ` (${characterOrder.length})` : ''}
            </button>
            <button className="btn secondary" onClick={onStopAll}>
              ■ Stop all
            </button>
          </div>
          <label className="toggle-row" style={{ marginTop: 6 }}>
            <input
              type="checkbox"
              checked={stopAtFirstClipEnd}
              onChange={(event) => setStopAtFirstClipEnd(event.target.checked)}
            />
            Stop when the shortest character clip ends
          </label>
          <div className="scrub-row">
            <input
              type="range"
              min={0}
              max={globalDuration || 0.0001}
              step={0.001}
              value={Math.min(globalTime, globalDuration || 0)}
              onChange={(e) => onScrubAll(Number(e.target.value))}
              disabled={globalDuration <= 0}
              aria-label="All animation timeline"
            />
            <EditableValue
              className="scrub-time"
              value={Math.min(globalTime, globalDuration || 0)}
              min={0}
              max={globalDuration || 0}
              onChange={onScrubAll}
              format={(v) => `${v.toFixed(2)} / ${(globalDuration || 0).toFixed(2)}s`}
              label="All animation time (seconds)"
            />
          </div>
          {globalDuration > 0 && (
            <FrameStepper
              time={Math.min(globalTime, globalDuration)}
              duration={globalDuration}
              fps={animFps}
              onChange={onScrubAll}
            />
          )}
          {globalDuration <= 0 && (
            <div className="empty" style={{ padding: '6px 8px' }}>
              Nothing to play yet — pick a clip or key some scene-item motion.
            </div>
          )}
        </div>
      )}
    </>
  )

  if (!modelInfo || !hasCharacterSelected) {
    return (
      <>
        {hasTransformItemSelected && <ObjectMovementEditor onScrub={onScrub} />}
        {characterOrder.length > 0 && globalTimelineSection}
      </>
    )
  }

  const bakedNames = modelInfo.clipNames || NO_CLIP_NAMES
  const clipNames = [...bakedNames, ...importedClipNames]
  const bones = modelInfo.bones || []
  const hasBones = bones.length > 0
  // The clip source is available if there are baked clips, imported mocap, OR a
  // skeleton to import mocap onto.
  const hasClips = clipNames.length > 0
  // What the editor is holding and whether it is saved (see three/clipSave.js)
  const editing = describeEditing({ playbackSource: source, activeClipName, animData, importedClipNames })
  if (!hasClips && !hasBones) {
    return (
      <>
        {hasTransformItemSelected && <ObjectMovementEditor onScrub={onScrub} />}
        {characterOrder.length > 0 && globalTimelineSection}
      </>
    )
  }

  const displayDuration = source === 'edit' ? animDuration : duration
  const snap = (t) => Math.round(t * animFps) / animFps // to the fps grid
  const boneKeys = (selectedBoneName && animData.tracks[selectedBoneName]) || []
  const allKeyframes = collectKeyframes(source === 'clip' && activeClipName ? overlayForClip(animData, activeClipName) : animData)

  // --- transport handlers ---------------------------------------------------

  function onSourceChange(next) {
    if (next === 'clip' && !activeClipName) {
      onUseDefaultClip()
      return
    }
    stop()
    st().setPlayback('stopped')
    st().setCurrentTime(0)
    if (next === 'edit') st().setInsertTime(0)
    st().setPlaybackSource(next)
    if (next === 'clip' && activeClipName) {
      adoptClipKeys(activeClipName)
      const d = selectActiveClip(activeClipName, { loop, speed }, st().animData)
      st().setDuration(d)
      st().setPlayback('paused')
      setClipBoneWarning(describeClipBoneMismatch(activeClipName))
    } else if (next === 'edit') {
      st().setDuration(animDuration)
    }
  }

  // The character's own editable animation — every character starts on it, so
  // Key position / Key pose work straight away with no "New animation" step.
  // Its length is the Duration field next to the clip picker.
  function onUseDefaultClip() {
    switchToEditAnimation({ loop, speed })
    setClipBoneWarning(null)
  }

  function onClipChange(name) {
    if (!name) {
      onUseDefaultClip()
      return
    }
    afterClipSaveGuard('switch to another clip', () => setClipBoneWarning(switchToClip(name, { loop, speed })))
  }
  clipChangeRef.current = onClipChange

  // Carry keyed positions across clips: re-arm the clip on screen so what plays
  // matches the new setting straight away.
  function onCarryKeysToggle(on) {
    st().setCarryKeysAcrossClips(on)
    if (source === 'clip' && activeClipName) {
      stop()
      st().setPlayback('stopped')
      st().setCurrentTime(0)
      const d = selectActiveClip(activeClipName, { loop, speed }, st().animData)
      st().setDuration(d)
      st().setPlayback('paused')
    }
  }

  function onRemoveClipMovementToggle(on) {
    setClipMovementRemoved(on)
  }

  function onPlay() {
    if (source === 'edit') {
      if (playback === 'stopped' || !hasActiveAction()) {
        const d = selectEdit(animData, animDuration, { loop, speed })
        st().setDuration(d)
        scrubTimeline(Math.min(st().currentTime, d))
      }
    } else if (!activeClipName) {
      return
    } else if (playback === 'stopped' || !hasActiveAction()) {
      // Nothing armed yet (e.g. a freshly loaded project, whatever the transport label says): arm the clip first
      const d = selectActiveClip(activeClipName, { loop, speed }, animData)
      st().setDuration(d)
    }
    if (play()) st().setPlayback('playing')
    else {
      st().setPlayback('paused')
      setKfMsg('This clip has one pose frame, so there is nothing to play.')
    }
  }

  function onPauseToggle() {
    if (playback === 'playing') {
      pause()
      st().setPlayback('paused')
    } else {
      onPlay()
    }
  }

  function onStop() {
    stopActiveCharacter() // rig + hair/cloth/mesh physics back to rest, like Stop all
    st().setPlayback('stopped')
    st().setCurrentTime(0)
    st().setInsertTime(0)
  }

  // Start every loaded character playing whatever it currently has selected
  // (this one's included) — lets several characters perform their own clips
  // at the same time.
  function onPlayAll() {
    setKfMsg(playAll())
  }

  function onPauseAll() {
    setKfMsg(pauseAll())
  }

  function onStopAll() {
    stopAll()
  }

  // Drag the all-animation playhead: every character and object jumps to that
  // time and holds there (paused).
  function onScrubAll(t) {
    scrubAll(t)
  }

  function onScrub(t) {
    // Arm the source if we're stopped so there's an action to evaluate.
    if (playback === 'stopped') {
      if (source === 'edit') {
        const d = selectEdit(animData, animDuration, { loop, speed })
        st().setDuration(d)
      } else if (activeClipName) {
        selectActiveClip(activeClipName, { loop, speed }, animData)
      }
      st().setPlayback('paused')
    } else if (playback === 'playing') {
      pause()
      st().setPlayback('paused')
    }
    scrubTimeline(t)
    st().setCurrentTime(t)
    if (source === 'edit') st().setInsertTime(t)
  }

  function refreshCharacterAtTime(time) {
    const store = st()
    if (source === 'edit') {
      selectEdit(store.animData, store.animDuration, { loop, speed })
    } else if (activeClipName) {
      selectActiveClip(activeClipName, { loop, speed }, store.animData)
    } else {
      return
    }
    scrubTimeline(time)
    store.setCurrentTime(time)
    store.setPlayback('paused')
  }

  // Key position saves the whole character at this time: where it stands, its
  // body pose AND its current shape-key (face) layout — same idea as keying a
  // pose, so there's no separate shape-key step to remember. Returns how many
  // shape-key values were keyed.
  function onCharacterKeyframe({ time }) {
    // Read the live shape-key values first: re-arming the clip below scrubs the character.
    const shapes = captureShapeKeys()
    // No clip chosen = the default clip (a legacy/loaded project may still say 'clip').
    if (source === 'clip' && !activeClipName) st().setPlaybackSource('edit')
    const shapeCount = shapes.reduce((n, e) => n + e.list.length, 0)
    // One rule for every kind of clip (see three/keyPosition.js): only what you changed by hand is keyed.
    const result = recordDiscreteKeyframeEdit(() =>
      keyCharacterPosition({ time, shapes, preserveMotion, loop, speed }))
    if (result?.keptAs) {
      setBvhMsg(`Your previous editor keyframes were kept as the clip “${result.keptAs}”.`)
    }
    return shapeCount
  }

  // Called after position keys are deleted or moved. Position keys carry a
  // full-body pose key at the same time, so the baked playback clip must be
  // REBUILT from the store every time — merely re-sampling the old clip (what
  // this did unless playback was fully stopped) left the deleted pose baked
  // in, so the character still changed pose there with no key shown.
  function onCharacterTrackChange(time) {
    if (st().playback === 'playing') {
      pause()
      st().setPlayback('paused')
    }
    const store = st()
    if (source === 'clip' && activeClipName) startWorkingFromClip(activeClipName)
    if (st().playbackSource === 'edit') {
      selectEdit(store.animData, store.animDuration, { loop, speed })
    } else if (activeClipName) {
      selectActiveClip(activeClipName, { loop, speed }, st().animData)
    }
    store.setPlayback('paused')
    updateRootMotionTrack(st().animData.root)
    scrubTimeline(time)
    st().setCurrentTime(time)
    if (st().playbackSource === 'edit') st().setInsertTime(time)
  }

  function onLoop(v) {
    st().setLoop(v)
    engineSetLoop(v)
  }

  function onSpeed(v) {
    st().setSpeed(v)
    engineSetSpeed(v)
  }

  // --- keyframe handlers ----------------------------------------------------

  function onAddKey() {
    if (!selectedBoneName) return
    const poses = getBoneKeyPoses(selectedBoneName)
    if (!poses.length) return
    const t = snap(currentTime)
    recordDiscreteKeyframeEdit(() => keyCharacterPosition({
      time: t, preserveMotion, loop, speed, keyPlacement: false, onlyBones: poses.map((item) => item.name),
    }))
    setKfMsg(
      `Saved “${selectedBoneName}” at ${t.toFixed(2)}s. Now move the time slider, change the pose, add another keyframe — then Play.`,
    )
  }

  function onKeyAll() {
    const posed = getPosedBones()
    if (!posed.length) {
      setKfMsg('Nothing to save — pose a joint (drag a ring) first, then add a keyframe.')
      return
    }
    const t = snap(currentTime)
    recordDiscreteKeyframeEdit(() => keyCharacterPosition({
      time: t, preserveMotion, loop, speed, keyPlacement: false, onlyBones: posed.map((item) => item.name),
    }))
    setKfMsg(`Saved ${posed.length} posed joint(s) at ${t.toFixed(2)}s${st().rippleRootEdit ? ', carrying the changes onto later keys' : ''}.`)
  }

  // Insert N blank/hold frames at the insert time: every keyframe at or after
  // that point shifts later, opening a gap (a pause/hold) in the timeline
  // without disturbing the poses already either side of it.
  function onInsertBlank() {
    const n = Math.round(blankFrames)
    if (!n || n <= 0) return
    const t = snap(insertTime)
    recordDiscreteKeyframeEdit(() => st().insertBlankFrames(t, n))
    refreshCharacterAtTime(t)
    setKfMsg(
      `Inserted ${n} blank frame${n === 1 ? '' : 's'} (${(n / animFps).toFixed(2)}s) at ${t.toFixed(2)}s — everything after that time shifted later.`,
    )
  }

  // Raw "download the whole keyframe timeline as anim-v1 JSON" / "load one
  // back" buttons used to live here, as a second way to save the same work
  // "Save as clip" already covers. That's now the one path: turn what
  // you've keyframed into a clip, then use Open Clip / Save Clip As on it
  // like anything else under "Play a clip".

  // --- mocap (BVH) + clip-to-pose/keyframes ---------------------------------

  async function onPickBVH(e) {
    const file = e.target.files && e.target.files[0]
    e.target.value = ''
    if (!file) return
    setBvhBusy(true)
    setBvhMsg(null)
    try {
      stop()
      st().setPlayback('stopped')
      st().setCurrentTime(0)
      const result = await beginBVHImport(file) // parse + auto-guess mapping
      setMapping(result)
    } catch (err) {
      setBvhMsg(err.message || String(err))
    } finally {
      setBvhBusy(false)
    }
  }

  async function onRetarget(slots) {
    setBvhBusy(true)
    try {
      const { name, matched, total } = await applyBVHRetarget(slots || mapping.slots)
      st().addImportedClipName(name)
      st().setPlaybackSource('clip')
      st().setActiveClipName(name)
      const d = selectActiveClip(name, { loop, speed }, animData)
      st().setDuration(d)
      st().setCurrentTime(0)
      st().setPlayback('paused')
      setMapping(null)
      setBvhMsg(`Imported "${name}" — retargeted ${matched} mapped bone(s).`)
    } catch (err) {
      setBvhMsg(err.message || String(err))
    } finally {
      setBvhBusy(false)
    }
  }

  function onCancelMapping() {
    cancelBVHImport()
    setMapping(null)
  }

  function onApplyFrameAsPose() {
    if (!activeClipName) return
    const map = sampleClipToPose(activeClipName, currentTime)
    if (!map) return
    stop()
    st().setPlayback('stopped')
    st().setCurrentTime(0)
    applyPose({ format: 'pose-v1', bones: map })
    setBvhMsg(`Applied frame @ ${currentTime.toFixed(2)}s as the current pose.`)
  }

  // Drop the character limply from whatever it looks like right now (a manual
  // pose, or a paused clip frame), bake the fall as a clip and play it.
  function onRagdoll() {
    if (playback === 'playing') {
      pause() // freeze the current frame — the fall starts from what's on screen
      st().setPlayback('paused')
    }
    const obstacles = []
    for (const root of getObjectRoots()) {
      if (!root.visible || isBlastHidden(root)) continue
      root.updateWorldMatrix(true, true)
      root.traverse((obj) => {
        if (obj.isMesh) obstacles.push(new THREE.Box3().setFromObject(obj))
      })
    }

    const res = simulateRagdollClip(getCurrentModel(), {
      groundY: getGroundY(),
      fps: animFps,
      limits: st().limbLimits,
      obstacles,
    })
    if (!res) {
      setRagdollMsg('This model has no skeleton to ragdoll.')
      return
    }
    const name = addGeneratedClip(res.clip)
    st().addImportedClipName(name)
    st().setPlaybackSource('clip')
    st().setActiveClipName(name)
    const d = selectActiveClip(name, { loop, speed }, animData)
    st().setDuration(d)
    st().setCurrentTime(0)
    play()
    st().setPlayback('playing')
    setRagdollMsg(`Flop! Saved as the clip “${name}” — replay it any time from the clip list.`)
  }

  function onBake({ time = currentTime } = {}) {
    if (activeClipName) setScratchOrigin(activeClipName) // so Save can put the keys back into this clip
    if (!activeClipName) return
    const res = bakeClipToTracks(activeClipName, animFps, duration || undefined, preserveMotion)
    if (!res) return
    // Guard against a capture that found no real travel (e.g. a clip with no
    // position data to preserve) silently wiping out root keys the user
    // already set up by hand — only treat the bake as "kept the movement"
    // when it actually moved by a meaningful amount.
    const gotRoot = preserveMotion && res.root && res.root.length > 1 && rootTravels(res.root)
    // Layer clip travel over authored character placement rather than
    // replacing the user's position keys with the baked clip's path.
    // Start from what this clip actually plays: keys that belong to another clip
    // are left behind unless carrying is on.
    const base = overlayForClip(animData, activeClipName)
    const nextData = {
      ...base,
      tracks: res.tracks,
      // If the editor already has the clip's placement track, the bake sampled
      // that same motion. Adding it again turns every later frame into travel
      // plus travel, which is the teleport/jump users see after round-tripping
      // a clip and editing its model root.
      root: gotRoot && !(base.root && base.root.length) ? res.root : base.root,
    }
    const editDuration = Math.max(res.duration, ...collectKeyframes(nextData).map((key) => key.time))
    const editTime = Math.min(time, editDuration)
    stop()
    // Baking replaces the editor's keyframes with this clip's, so keep any others as a clip rather than lose them.
    const sameKeys = JSON.stringify([animData.tracks, animData.root]) === JSON.stringify([nextData.tracks, nextData.root])
    const keptAs = sameKeys ? null : keepEditorKeys(activeClipName)
    st().setAnimData(nextData)
    st().setAnimDuration(editDuration)
    st().setPlaybackSource('edit')
    st().setPlayback('stopped')
    const editClipDuration = selectEdit(nextData, editDuration, { loop, speed })
    st().setDuration(editClipDuration)
    st().setPlayback('paused')
    scrubTimeline(editTime)
    st().setCurrentTime(editTime)
    st().setInsertTime(editTime)

    setBvhMsg(
      (keptAs ? `Your previous editor keyframes were kept as the clip “${keptAs}”. ` : '') +
      (gotRoot
        ? `Baked ${Object.keys(res.tracks).length} moving track(s) to keyframes, plus its original movement (${res.root.length} root key(s)) — it'll still walk forward.`
        : preserveMotion
        ? `Baked ${Object.keys(res.tracks).length} moving track(s) to keyframes. No root/hip travel was found in this clip to carry over.`
          : `Baked ${Object.keys(res.tracks).length} moving track(s) to keyframes.`),
    )
  }

  function onNewAnimation() {
    afterClipSaveGuard('start a new animation', startNewAnimation)
  }

  function startNewAnimation() {
    if (playback !== 'stopped') stop()
    markClipKeysAdopted(null) // the cleared editor no longer holds any clip's keys
    st().clearAnim()
    forgetEditorOrigin()
    markEditorSaved()
    st().setPlaybackSource('edit')
    st().setActiveClipName(null)
    st().setAnimDuration(2)
    st().setCurrentTime(0)
    st().setInsertTime(0)
    const emptyData = useStore.getState().animData
    const d = selectEdit(emptyData, 2, { loop, speed })
    st().setDuration(d)
    st().setPlayback('paused')
    setKfMsg('New animation ready. Pose the character at the playhead, then add a keyframe.')
  }

  // --- saving ------------------------------------------------------------------
  // Save: put the working keys back into the clip they came from (one of your own clips), or into a
  // new clip. Save as…: always a new clip, named in the little form below the buttons.
  function afterSave(res) {
    setSaveNaming(null)
    setClipBoneWarning(null)
    setKfMsg(
      res.mode === 'updated'
        ? `Saved your changes into the clip “${res.name}”.`
        : `Saved as the clip “${res.name}”.`,
    )
  }

  function onSave() {
    // A new animation with nothing to go back into needs a name first.
    if (editing.kind === 'working' && !editing.originOwned) {
      setSaveNaming({ name: suggestedClipName(editing) })
      return
    }
    const res = saveWorking({ loop, speed })
    if (res) afterSave(res)
  }

  function onConfirmSaveAs() {
    const name = (saveNaming?.name || '').trim()
    if (!name) return
    const res = saveAsNew(name, { loop, speed })
    if (res) afterSave(res)
  }

  function onSaveEditToLibrary() {
    const name = editing.kind === 'saved-clip' ? editing.clip : saveAsNew(undefined, { loop, speed })?.name
    if (!name) return
    saveClipToLibrary(name)
      .then((e) => setKfMsg(`“${name}” is saved and “${e.name}” was added to the Pose Library.`))
      .catch((e) => setKfMsg(e.message))
  }

  // --- the big Key position button, and the frame tools -----------------------------
  function onKeyPositionHere() {
    const t = snap(currentTime)
    const shapeCount = onCharacterKeyframe({ time: t })
    setKfMsg(
      `Saved the pose and position at ${t.toFixed(2)}s (frame ${Math.round(t * animFps)})` +
        (shapeCount ? ` with ${shapeCount} shape-key value${shapeCount === 1 ? '' : 's'}.` : '.'),
    )
  }

  function onFrameEdit(op) {
    const res = editFrame(op, { time: snap(currentTime), preserveMotion, loop, speed })
    if (!res) {
      setKfMsg(op === 'delete' ? 'An animation needs at least a few frames — nothing deleted.' : 'Nothing to change here.')
      return
    }
    if (res.keptAs) setBvhMsg(`Your previous editor keyframes were kept as the clip “${res.keptAs}”.`)
    setKfMsg(
      op === 'delete'
        ? `Deleted the frame — the animation is now ${res.frames} frames.`
        : `Inserted a frame ${op === 'before' ? 'before' : 'after'} — the animation is now ${res.frames} frames.`,
    )
  }

  // The clip a .3dclip file action applies to: the one being played or edited.
  const fileClip = editing.kind === 'saved-clip' || editing.kind === 'playing' ? editing.clip : null
  async function onSaveClipFile({ as = false } = {}) {
    if (!fileClip) return
    const json = exportClipJSON(fileClip)
    if (!json) return
    try {
      const known = as ? null : clipFilesRef.current.get(fileClip)
      const res = known ? await saveClipToHandle(known, json) : await saveClipAs(json, fileClip)
      if (res?.handle) clipFilesRef.current.set(fileClip, res.handle)
      setBvhMsg(`Saved “${res.name}”.`)
      refreshRecentClips()
    } catch (err) {
      if (err?.name !== 'AbortError') setBvhMsg('Save failed: ' + (err.message || String(err)))
    }
  }

  function onCommitClipRename(oldName, text) {
    setRenamingClip(null)
    if (!(text || '').trim()) return // an empty name just cancels
    const finalName = renameClip(oldName, text)
    if (!finalName) {
      setBvhMsg("Clips built into the model file itself can't be renamed.")
      return
    }
    if (finalName === oldName) return
    st().renameImportedClipName(oldName, finalName)
    if (st().activeClipName === oldName) st().setActiveClipName(finalName)
    setCombineSel((sel) => sel.map((n) => (n === oldName ? finalName : n)))
    setTrimTarget((t) => (t === oldName ? finalName : t))
    setBvhMsg(`Renamed to “${finalName}”.`)
  }

  // Delete an imported/generated clip from this character. Clips built into the
  // model file come back on every load, so they're not offered for deletion.
  function onDeleteClip(name, useSelection = false) {
    if (!importedClipNames.includes(name)) return
    const names = useSelection && combineSel.includes(name)
      ? combineSel.filter((n) => importedClipNames.includes(n))
      : [name]
    const skippedBuiltIn = useSelection && combineSel.includes(name) && combineSel.length > names.length
    const prompt = names.length === 1
      ? `Delete the clip “${name}” from this character? This can't be undone.`
      : `Delete ${names.length} selected clips from this character? This can't be undone.`
    if (!confirmDialog(prompt + (skippedBuiltIn ? ' Built-in clips cannot be deleted.' : ''))) return
    const active = st().activeClipName
    if (names.includes(active)) stop()
    const deleted = names.filter((n) => {
      if (!removeClip(n)) return false
      st().removeImportedClipName(n)
      return true
    })
    const deletedSet = new Set(deleted)
    setCombineSel((sel) => sel.filter((n) => !deletedSet.has(n)))
    if (deletedSet.has(trimTarget)) setTrimOpen(false)
    if (deletedSet.has(renamingClip)) setRenamingClip(null)
    if (deletedSet.has(active)) {
      // Land on a neighbouring clip so the Manage clips list stays open, or on the
      // character's own editable animation when this was the last clip.
      const activeIndex = clipNames.indexOf(active)
      const remaining = clipNames.filter((n) => !deletedSet.has(n))
      const next = clipNames.slice(0, activeIndex).reverse().find((n) => !deletedSet.has(n)) || remaining[0]
      if (next) onClipChange(next)
      else onUseDefaultClip()
    }
    const failed = names.filter((n) => !deletedSet.has(n))
    if (failed.length) setBvhMsg(`Could not delete: ${failed.join(', ')}.${deleted.length ? ` Deleted ${deleted.length} clip(s).` : ''}`)
    else setBvhMsg(deleted.length === 1 ? `Deleted “${deleted[0]}”.` : `Deleted ${deleted.length} clips.`)
  }

  // Make sure `name` is the clip on screen before a tool that works on the active clip runs.
  function ensureClipActive(name) {
    if (st().activeClipName !== name || st().playbackSource !== 'clip') onClipChange(name)
  }

  // The ⋯ / right-click menu for one row of "Clips on this character".
  function openClipMenu(e, name, fromButton) {
    const imported = importedClipNames.includes(name)
    const items = [
      ...(imported ? [{ id: 'rename', label: 'Rename' }] : []),
      { id: 'save', label: 'Save clip as…' },
      { separator: true },
      { id: 'trim', label: 'Trim…' },
      { id: 'mirror', label: 'Mirror left ↔ right' },
      { id: 'mirror-half', label: 'Mirror second half' },
      { id: 'mirror-extend', label: 'Mirror and add to end' },
      { separator: true },
      { id: 'blend-poses', label: 'Blend poses between frames' },
      { id: 'blend-movement', label: 'Blend movement between frames' },
      ...(imported ? [{ separator: true }, { id: 'delete', label: 'Delete clip', danger: true }] : []),
    ]
    const run = (id) => {
      if (id === 'rename') setRenamingClip(name)
      else if (id === 'delete') onDeleteClip(name)
      else if (id === 'save') onSaveClipAs(name)
      else if (id === 'trim') onOpenTrim(name)
      else if (id === 'mirror') onMirrorClip(name)
      else if (id === 'mirror-half') onMirrorContinue(name, true)
      else if (id === 'mirror-extend') onMirrorContinue(name, false)
      else if (id === 'blend-poses') onBlendClip(name, { pose: true, movement: false })
      else if (id === 'blend-movement') onBlendClip(name, { pose: false, movement: true })
    }
    if (fromButton) clipMenu.openFromButton(e, items, run)
    else clipMenu.openAt(e, items, run)
  }

  // --- clip files (Open Clip / Save Clip As / Recent Clips) -----------------
  //
  // One file-based flow, matching the Project panel: a clip is a real file
  // on disk, "Save Clip As…" writes it out, "Open Clip…" reads one back in,
  // and Recent Clips is a quick-access list of the last few (with real file
  // handles where the browser supports them, so reopening doesn't need a
  // picker). This replaces the old three-button spread of a browser-only
  // "library" plus a separate download/upload pair.

  // Bring a freshly-registered clip (from a file) straight into the
  // transport, paused on frame 0 — mirrors what BVH retarget/ragdoll do.
  function armClip(name) {
    const rememberedInPlace = getClipInPlacePreference(name)
    if (rememberedInPlace != null) st().setRemoveClipMovement(rememberedInPlace)
    st().addImportedClipName(name)
    st().setPlaybackSource('clip')
    st().setActiveClipName(name)
    adoptClipKeys(name)
    const d = selectActiveClip(name, { loop, speed }, st().animData)
    st().setDuration(d)
    st().setCurrentTime(0)
    st().setPlayback('paused')
    setClipBoneWarning(describeClipBoneMismatch(name))
  }

  async function refreshRecentClips() {
    try {
      setRecentClips(await listRecentClips())
    } catch {
      /* IndexedDB unavailable (e.g. private mode) — leave the list empty */
    }
  }

  async function onSaveClipAs(clipName = activeClipName) {
    if (!clipName) return
    const json = exportClipJSON(clipName)
    if (!json) return
    try {
      const { name, handle } = await saveClipAs(json, clipName)
      if (handle) clipFilesRef.current.set(clipName, handle)
      setBvhMsg(`Saved “${name}”.`)
      refreshRecentClips()
    } catch (err) {
      if (err?.name !== 'AbortError') setBvhMsg('Save failed: ' + (err.message || String(err)))
    }
  }

  async function onOpenClip() {
    try {
      if (hasClipFileSystemAccess()) {
        const { json, name, handle } = await openClipFromDisk()
        const clipName = importClipJSON(json)
        if (!clipName) throw new Error('Load a model first.')
        if (handle) clipFilesRef.current.set(clipName, handle)
        armClip(clipName)
        setBvhMsg(`Opened “${name}”.`)
        refreshRecentClips()
      } else {
        clipFileRef.current?.click()
      }
    } catch (err) {
      if (err?.message === 'FILE_SYSTEM_ACCESS_UNAVAILABLE') {
        clipFileRef.current?.click() // picker refused (e.g. itch.io iframe) → plain file input
      } else if (err?.name !== 'AbortError') {
        setBvhMsg('Open failed: ' + (err.message || String(err)))
      }
    }
  }

  function onImportClipFile(e) {
    const file = e.target.files && e.target.files[0]
    e.target.value = ''
    if (!file) return
    openClipFromFileObject(file)
      .then(({ json, name }) => {
        const clipName = importClipJSON(json)
        if (!clipName) throw new Error('Load a model first.')
        armClip(clipName)
        setBvhMsg(`Opened “${name}”.`)
        refreshRecentClips()
      })
      .catch((err) => setBvhMsg(err.message || String(err)))
  }

  async function onOpenRecentClip(recent) {
    try {
      const { json, name, handle } = await openRecentClip(recent)
      const clipName = importClipJSON(json)
      if (!clipName) throw new Error('Load a model first.')
      if (handle) clipFilesRef.current.set(clipName, handle)
      armClip(clipName)
      setBvhMsg(`Opened “${name}”.`)
      refreshRecentClips()
    } catch (err) {
      setBvhMsg('Could not reopen that file: ' + (err.message || String(err)))
    }
  }

  async function onRemoveRecentClip(id, e) {
    e.stopPropagation()
    try {
      await removeRecentClip(id)
      refreshRecentClips()
    } catch {
      /* ignore */
    }
  }

  // --- trim ------------------------------------------------------------------

  function onOpenTrim(clipName = activeClipName) {
    if (!clipName) return
    ensureClipActive(clipName) // brings its length into the store so the range starts at the full clip
    setTrimTarget(clipName)
    setTrimRange([0, st().duration || 0])
    setTrimOpen(true)
    setExtrasTab('clips') // its controls are in Edit this clip
    setExtrasGroup((cur) => ({ ...cur, clips: 'edit' }))
  }

  function onConfirmTrim() {
    if (!trimTarget) return
    const [start, end] = trimRange
    if (end <= start) {
      setBvhMsg('The trim end has to be after the start.')
      return
    }
    const newName = trimClip(trimTarget, animFps, start, end)
    if (!newName) return
    setTrimOpen(false)
    armClip(newName)
    setBvhMsg(
      `Created “${newName}” from ${start.toFixed(2)}s–${end.toFixed(2)}s. The original clip is untouched.`,
    )
  }

    // --- mirror ------------------------------------------------------------

  function onMirrorClip(clipName = activeClipName) {
    if (!clipName) return
    const newName = mirrorClip(clipName, animFps)
    if (!newName) {
      setBvhMsg("Couldn't mirror that clip.")
      return
    }
    armClip(newName)
    setBvhMsg(`Created “${newName}” — the whole clip flipped left ↔ right. The original clip is untouched.`)
  }

  function onBlendClip(clipName, channels) {
    if (!clipName) return
    const res = blendClipFrames(clipName, channels, blendCount)
    if (!res) {
      setBvhMsg("Couldn't blend that clip.")
      return
    }
    if (!res.name) {
      setBvhMsg(`Nothing to blend in “${clipName}” — it has no ${channels.pose ? 'pose' : 'movement'} keys with a gap between them.`)
      return
    }
    armClip(res.name)
    setBvhMsg(`Created “${res.name}” with ${res.added} new frame${res.added === 1 ? '' : 's'} blended in. The original clip is untouched.`)
  }

  function onGroundClip() {
    try {
      const name = groundClip(activeClipName, getGroundY())
      armClip(name)
      setBvhMsg(`Created “${name}” — the lowest visible part stays on the ground. The original clip is untouched.`)
    } catch (err) {
      setBvhMsg(`Could not ground the clip: ${err.message || String(err)}`)
    }
  }

  function onMirrorContinue(clipName, half) {
    if (!clipName) return
    const newName = half ? mirrorSecondHalf(clipName, animFps, mirrorRegion) : mirrorAndExtend(clipName, animFps, mirrorRegion)
    if (!newName) {
      setBvhMsg(mirrorRegion === 'whole' ? "Couldn't mirror that clip." : `Couldn't mirror that clip or identify its ${mirrorRegion} body bones.`)
      return
    }
    armClip(newName)
    setBvhMsg(
      half
        ? `Created “${newName}” — the first half, then its ${mirrorRegion === 'whole' ? 'mirror image' : `mirrored ${mirrorRegion} body`}. The original clip is untouched.`
        : `Created “${newName}” — the clip continued with its ${mirrorRegion === 'whole' ? 'mirror image' : `mirrored ${mirrorRegion} body`}. The original clip is untouched.`,
    )
  }

  // --- combine -----------------------------------------------------------

  function toggleCombineSel(name) {
    setCombineSel((sel) => (sel.includes(name) ? sel.filter((n) => n !== name) : [...sel, name]))
  }

  function onConfirmCombine() {
    if (combineSel.length < 2) return
    const newName = combineClips(combineSel, animFps, {
      matchGround: combineMatchGround,
      inPlace: combineInPlace,
    })
    if (!newName) return
    setCombineSel([])
    // The combined clip carries ALL its movement itself. Character-movement
    // keys left in the editor (e.g. from the last clip you selected) would be
    // layered on top of it on every play, so the model travels twice.
    const cur = st().animData
    if ((cur.root || []).length) {
      const adopted = activeClipName && isClipKeysAdopted(activeClipName) ? getClipEditKeys(activeClipName) : null
      const mirrorsClip = adopted && JSON.stringify(adopted.root || []) === JSON.stringify(cur.root)
      if (
        mirrorsClip ||
        confirmDialog(
          'The editor still has character-movement keys. They would play on top of the combined clip and add extra movement. Clear them? (Cancel keeps them.)',
        )
      ) {
        runWithoutHistoryCapture(() => {
          st().setAnimData({ ...cur, root: [] })
        })
      }
    }
    armClip(newName)
    setBvhMsg(`Combined ${combineSel.length} clips into “${newName}”, in the order you picked them.`)
  }

  // Animate > Mix clips. `replace` names an earlier try to take the place of.
  function onMixClips(recipe, replace) {
    const made = mixClips(recipe, animFps)
    if (made.error) return made
    let { name } = made
    if (replace && removeClip(replace)) {
      st().removeImportedClipName(replace)
      name = renameClip(name, replace) || name
    }
    armClip(name)
    play()
    st().setPlayback('playing')
    return { name }
  }

  const playing = playback === 'playing'

  return (
    <>
    <div className="panel">
      <h2>Character animation</h2>
      <p className="panel-hint">
        Play a clip as-is, edit its poses, or start a new animation. Character movement is a separate track on the same playhead.
      </p>

      <div className="clip-source-row">
        <ClipSelect
          value={activeClipName}
          bakedNames={bakedNames}
          importedNames={importedClipNames}
          onChange={handleClipSelect}
        />
      </div>
      {hasBones && (
        <div className="clip-actions-row">
          <button
            className="btn secondary"
            aria-label="New animation"
            title="Start a new, empty animation"
            onClick={onNewAnimation}
          >
            ＋ New
          </button>
          <button
            className="btn"
            onClick={() => bvhRef.current?.click()}
            disabled={bvhBusy}
            title="Import a mocap animation (.bvh) onto this character"
          >
            {bvhBusy ? 'Importing…' : 'Import BVH…'}
          </button>
        </div>
      )}

      {hasBones && (
        <>
        <div className="clip-actions-row">
          <button
            className="btn"
            onClick={onSave}
            disabled={!(editing.kind === 'working' && editing.canSave)}
            title={editing.kind !== 'working'
              ? 'Nothing to save yet — make a change first'
              : editing.originOwned
                ? `Put these changes back into “${editing.origin}”`
                : 'Save this animation as a clip you can pick, combine and export'}
          >
            Save
          </button>
          <button
            className="btn secondary"
            onClick={() => setSaveNaming({ name: suggestedClipName(editing) })}
            disabled={editing.kind !== 'working' && editing.kind !== 'saved-clip'}
            title="Save as a new clip and leave the original alone"
          >
            Save as…
          </button>
        </div>
        {editing.kind === 'saved-clip' && (
          <div className="clip-save-row">
            <span className="clip-file-hint">To a file: 3D clip files ▸ Save</span>
          </div>
        )}
        {saveNaming && (
          <div className="clip-save-row">
            <input
              className="text-input"
              aria-label="Clip name"
              autoFocus
              value={saveNaming.name}
              onChange={(e) => setSaveNaming({ name: e.target.value })}
              onKeyDown={(e) => {
                if (e.key === 'Enter') onConfirmSaveAs()
                if (e.key === 'Escape') setSaveNaming(null)
              }}
            />
            <button className="btn" onClick={onConfirmSaveAs} disabled={!saveNaming.name.trim()}>
              Save clip
            </button>
            <button className="btn secondary" onClick={() => setSaveNaming(null)}>
              Cancel
            </button>
          </div>
        )}
        </>
      )}

      {hasBones && (
        <div className={'clip-status clip-status-' + editing.kind} role="status" aria-label="Clip status">
          <div className="clip-status-text">
            {editing.kind === 'empty' && (
              <>New animation — nothing keyed yet. Pose the character, then press <b>Key Position</b>.</>
            )}
            {editing.kind === 'playing' && (
              <>Playing “{editing.clip}”. Key a frame to start editing it — the clip itself only changes when you save.</>
            )}
            {editing.kind === 'saved-clip' && (
              <>Showing “{editing.clip}”. Key a frame to edit it — changes stay unsaved until you press Save.</>
            )}
            {editing.kind === 'working' && (
              <>
                {editing.origin ? <>Editing “{editing.origin}”</> : <>New animation</>}
                {' — '}
                {editing.dirty ? <b className="clip-unsaved">● unsaved changes</b> : <>saved</>}
              </>
            )}
          </div>

        </div>
      )}

      <input ref={bvhRef} type="file" accept=".bvh" style={{ display: 'none' }} onChange={onPickBVH} />
      <input
        ref={clipFileRef}
        type="file"
        accept=".3dclip,.json,application/json"
        style={{ display: 'none' }}
        onChange={onImportClipFile}
      />

      {source === 'edit' && hasBones && (
        <div className="kf-numbers" style={{ marginTop: 8 }}>
          <label>
            Duration
            <input
              type="number"
              min={0.1}
              step={0.1}
              value={animDuration}
              onChange={(e) => setAnimDurationUndoable(Math.max(0.1, Number(e.target.value)))}
            />
            s
          </label>
        </div>
      )}

      {bvhMsg && <div className="pose-msg">{bvhMsg}</div>}

      {/* Mocap bone-mapping editor */}
      {mapping && (
        <RetargetEditor
          mapping={mapping}
          onChange={setMapping}
          onApply={onRetarget}
          onCancel={onCancelMapping}
          busy={bvhBusy}
        />
      )}

      {hasBones && (
        <div className="keyframe-editor">
          <section className="movement-track" aria-labelledby="character-movement-keys-heading">
          <div className="movement-heading" id="character-movement-keys-heading">
            Character Movement Keys {playback === 'playing' && '(press Pause or Stop to edit)'}
          </div>
          <div className="kf-help">Save the character's pose and position on a frame within the clip.</div>
          <div className="kf-actions key-position-row">
            <button
              className="btn key-position-btn"
              onClick={onKeyPositionHere}
              disabled={playback === 'playing'}
              title="Save the character's current pose, position and face to the current frame in the clip"
            >
              Key Position
            </button>
            <button
              className="btn secondary"
              onClick={() => {
                if (replaceEditsForward) st().setReplaceEditsForward(false)
                else st().setRippleRootEdit(!rippleRootEdit)
              }}
              aria-pressed={rippleRootEdit || replaceEditsForward}
              title={replaceEditsForward
                ? 'Edits are applied forward using Replace edits forward. Turn this off to edit only the current frame.'
                : 'Carry the change you make to every later key: each bone you pose differently here moves by the same amount in all later frames, on top of whatever they already do.'}
            >
              {rippleRootEdit || replaceEditsForward ? '✓ ' : ''}Carry edits forward
            </button>
          </div>
          {(rippleRootEdit || replaceEditsForward) && (
            <div className="kf-actions keyframe-forward-actions">
              <ReplaceForwardControl />
            </div>
          )}
          <div className="keyframe-toggles">
            <label
              className="toggle-row"
              title="Automatically save a position key when you finish moving or turning the character. Pose and face edits still need Key Position."
            >
              <input
                type="checkbox"
                checked={!!autoKeyMovement}
                onChange={(e) => st().setAutoKeyMovement(e.target.checked)}
              />
              Auto-key changes
            </label>
            <label
              className="toggle-row"
              title="Pull the frames around the one you key toward your edit, easing out smoothly, instead of changing one frame on its own."
            >
              <input
                type="checkbox"
                checked={!!blendNearbyEdits}
                onChange={(e) => st().setBlendNearbyEdits(e.target.checked)}
              />
              Blend nearby frames
            </label>
          </div>
          {blendNearbyEdits && (
            <label className="slider-row" title="How many frames either side are pulled along (the edit fades out over them)">
              <span className="slider-label">Spread</span>
              <input
                type="range"
                min={1}
                max={30}
                step={1}
                value={blendNearbyFrames}
                aria-label="Blend spread in frames"
                onChange={(e) => st().setBlendNearbyFrames(Number(e.target.value))}
              />
              <output className="slider-value">+{blendNearbyFrames}f</output>
            </label>
          )}
          <MotionPathControl />
          <ShapeKeyPicker />

          {selectedSceneObject?.isCharacter && (
            <ObjectMovementEditor
              onScrub={onScrub}
              onCharacterKeyframe={onCharacterKeyframe}
              onCharacterTrackChange={onCharacterTrackChange}
            />
          )}

          <div className="frame-edit-actions" role="group" aria-label="Frame tools">
            <button
              className="btn secondary"
              onClick={() => onFrameEdit('before')}
              disabled={playing}
              title="Add a new frame before this one. Everything from this frame on moves one frame later."
            >
              Add Frame Before
            </button>
            <button
              className="btn secondary"
              onClick={() => onFrameEdit('after')}
              disabled={playing}
              title="Add a new frame after this one. Everything after this frame moves one frame later."
            >
              Add Frame After
            </button>
            <button
              className="btn secondary danger"
              onClick={() => onFrameEdit('delete')}
              disabled={playing}
              title="Delete this frame and close the gap, so the animation is one frame shorter"
            >
              Delete Frame
            </button>
          </div>

          {kfMsg && <div className="pose-msg">{kfMsg}</div>}
          </section>

          {editing.kind !== 'playing' && (
          <details className="anim-disclosure">
            <summary>Advanced keyframe tools</summary>
            <div className="anim-disclosure-content">
              <label className="anim-fps-field">
                Frames per second
                <input
                  type="number"
                  min={1}
                  step={1}
                  value={animFps}
                  onChange={(e) => st().setAnimFps(Math.max(1, Math.round(Number(e.target.value))))}
                />
              </label>

              <div className="kf-actions" style={{ alignItems: 'center', marginTop: 8 }}>
                <input
                  type="number"
                  min={1}
                  step={1}
                  value={blankFrames}
                  onChange={(e) => setBlankFrames(Math.max(1, Math.round(Number(e.target.value))))}
                  className="text-input"
                  style={{ width: 60 }}
                  title="How many blank frames to insert"
                  aria-label="Blank frames to insert"
                />
                <button
                  className="btn secondary"
                  onClick={onInsertBlank}
                  title="Push every keyframe at or after the insert time later by this many frames, opening a hold/gap"
                >
                  Insert blank frames
                </button>
              </div>


              {/* All keyframes: click a row to jump there (re-pose + re-key to edit),
                  or delete it. The dot marks whichever the selected joint is keyed at. */}
              <div className="field-label" style={{ marginTop: 10 }}>
                All keyframes ({allKeyframes.length})
              </div>
              <div className="kf-list">
                {allKeyframes.length === 0 && (
                  <div className="empty" style={{ padding: '6px 8px' }}>
                    None yet — add keyframes above, then Play.
                  </div>
                )}
                {allKeyframes.map((k) => {
                  const hasSelBone =
                    selectedBoneName &&
                    (animData.tracks[selectedBoneName] || []).some(
                      (b) => Math.abs(b.time - k.time) < 1e-6,
                    )
                  return (
                    <div
                      key={k.time}
                      className={'kf-list-row' + (Math.abs(k.time - currentTime) < 1e-4 ? ' active' : '')}
                      title="Jump here (then re-pose and re-key to edit)"
                      onClick={() => onScrub(k.time)}
                    >
                      <span className="kf-time">{k.time.toFixed(2)}s</span>
                      <span className="kf-what">
                        {k.joints > 0 && (
                          <span className={'kf-tag' + (hasSelBone ? ' sel' : '')}>
                            {k.joints} joint{k.joints > 1 ? 's' : ''}
                          </span>
                        )}
                        {k.pos && <span className="kf-tag pos">position</span>}
                        {k.parts > 0 && (
                          <span className="kf-tag">
                            {k.parts} part{k.parts > 1 ? 's' : ''}
                          </span>
                        )}
                        {k.cameras > 0 && (
                          <span className="kf-tag pos">
                            {k.cameras} camera{k.cameras > 1 ? 's' : ''}
                          </span>
                        )}
                        {k.lights > 0 && (
                          <span className="kf-tag pos">
                            {k.lights} light{k.lights > 1 ? 's' : ''}
                          </span>
                        )}
                        {k.morphs > 0 && <span className="kf-tag">{k.morphs} shape key{k.morphs > 1 ? 's' : ''}</span>}
                        {k.cut && <span className="kf-tag pos">✂ {k.cut}</span>}
                      </span>
                      <button
                        className="kf-del"
                        title="Delete all keyframes at this time"
                        onClick={(e) => {
                          e.stopPropagation()
                          recordDiscreteKeyframeEdit(() => st().deleteAllAtTime(k.time))
                          onCharacterTrackChange(st().currentTime)
                        }}
                      >
                        ×
                      </button>
                    </div>
                  )
                })}
              </div>

              {selectedBoneName && boneKeys.length > 0 && (
                <button
                  className="btn secondary danger"
                  style={{ marginTop: 6 }}
                  onClick={() => {
                    recordDiscreteKeyframeEdit(() => st().deleteKeyframe(selectedBoneName, snap(currentTime)))
                    onCharacterTrackChange(st().currentTime)
                  }}
                  title={`Remove only ${selectedBoneName}'s keyframe at the current time`}
                >
                  Delete “{selectedBoneName}” key here
                </button>
              )}

              <div className="kf-actions" style={{ marginTop: 8 }}>
                <button className="btn secondary danger" disabled={source !== 'edit'} onClick={() => recordDiscreteKeyframeEdit(() => st().clearAnim())}>
                  Clear
                </button>
              </div>
            </div>
          </details>
          )}
        </div>
      )}

      {hasBones && (
        <CharacterSpeed onKeysChange={onCharacterTrackChange} onScrub={onScrub} onPlay={onPauseToggle} playing={playback === 'playing'} />
      )}

      {selectedSceneObject && (!selectedSceneObject.isCharacter || !hasBones) && (
        <ObjectMovementEditor
          onScrub={onScrub}
          onCharacterKeyframe={onCharacterKeyframe}
          onCharacterTrackChange={onCharacterTrackChange}
        />
      )}

      {/* More tools — two tabs, each with a few fold-out groups */}
      {!mapping && (
        <div className="anim-extras">
          {clipBoneWarning && activeClipName && (
            <div className="pose-msg pose-msg-warn">⚠ {clipBoneWarning}</div>
          )}
          <div className="anim-extras-tabs" role="tablist" aria-label="More animation tools">
            {[
              ['clips', 'Clips'],
              ...(hasBones ? [['character', 'Character']] : []),
            ].map(([id, label]) => (
              <button
                key={id}
                role="tab"
                aria-selected={extrasTab === id}
                className={'seg-btn' + (extrasTab === id ? ' active' : '')}
                onClick={() => setExtrasTab((cur) => (cur === id ? null : id))}
              >
                {label}
              </button>
            ))}
          </div>

          {extrasTab === 'clips' && (
            <div className="anim-extras-body" role="tabpanel" aria-label="Clips">
              <div className="field-label">
                Clips on this character ({clipNames.length})
              </div>
              <div className="kf-help">
                Click a clip to use it. Tick several to join them end to end, or to delete them together.
              </div>
              <div className="kf-list" style={{ maxHeight: 220 }}>
                {clipNames.map((name, i) => {
                  const imported = importedClipNames.includes(name)
                  const length = getCharacterClipDuration(activeCharacterId, name)
                  const pos = combineSel.indexOf(name)
                  return (
                    <div
                      key={name + i}
                      className={'kf-list-row clip-row' + (name === activeClipName ? ' active' : '')}
                      title={imported ? 'Click to select. Double-click to rename.' : 'Click to select. Built into the model file.'}
                      onClick={() => {
                        if (renamingClip === name) return
                        if (name !== activeClipName) onClipChange(name)
                      }}
                      onContextMenu={(e) => openClipMenu(e, name, false)}
                    >
                      <input
                        type="checkbox"
                        aria-label={`Select ${name || `clip ${i + 1}`} for combining`}
                        checked={pos !== -1}
                        onClick={(e) => e.stopPropagation()}
                        onChange={() => toggleCombineSel(name)}
                      />
                      <RowName
                        className="clip-name"
                        editing={renamingClip === name}
                        value={name}
                        onCommit={(text) => onCommitClipRename(name, text)}
                        onCancel={() => setRenamingClip(null)}
                        onDoubleClick={() => imported && setRenamingClip(name)}
                      >
                        {name || `(clip ${i + 1})`}
                      </RowName>
                      {pos !== -1 && <span className="kf-tag" title="Combine order">{pos + 1}</span>}
                      {!imported && <span className="kf-tag" title="Comes from the model file, so it can't be renamed or deleted">built in</span>}
                      {length > 0 && <span className="clip-len">{length.toFixed(1)}s</span>}
                      <RowMenuButton label="Clip options" onOpen={(e) => openClipMenu(e, name, true)} />
                      {imported && (
                        <button
                          type="button"
                          className="obj-del"
                          aria-label={`Delete ${name}`}
                          title={pos !== -1 ? 'Delete checked imported clips' : 'Delete clip'}
                          onClick={(e) => {
                            e.stopPropagation()
                            onDeleteClip(name, true)
                          }}
                        >
                          ×
                        </button>
                      )}
                    </div>
                  )
                })}
              </div>
              <p className="obj-row-hint">Right-click a clip (or press ⋯) to rename, save, trim, mirror or delete it.</p>
              {clipMenu.element}

              {combineSel.length > 0 && (
                <div className="clip-join">
              <label
                style={{ display: 'flex', alignItems: 'center', gap: 6, marginTop: 4, fontSize: 12 }}
                title="Shift each clip's hip height so its lowest foot sits at the same ground level as the first clip's. Stops the character dipping or popping up at the joins."
              >
                <input
                  type="checkbox"
                  checked={combineMatchGround}
                  onChange={(e) => setCombineMatchGround(e.target.checked)}
                />
                Keep feet on the same ground level
              </label>
              <label
                style={{ display: 'flex', alignItems: 'center', gap: 6, marginTop: 4, fontSize: 12 }}
                title="Remove all forward/sideways hip travel baked into the clips so the character stays on the spot (up/down bob is kept)."
              >
                <input
                  type="checkbox"
                  checked={combineInPlace}
                  onChange={(e) => setCombineInPlace(e.target.checked)}
                />
                Keep on the spot (no movement)
              </label>
              <div className="kf-actions" style={{ marginTop: 6 }}>
                <button
                  className="btn secondary clip-combine"
                  onClick={onConfirmCombine}
                  disabled={combineSel.length < 2}
                >
                  Combine {combineSel.length > 1 ? `(${combineSel.length})` : ''}
                </button>
                <button className="btn secondary" onClick={() => setCombineSel([])}>
                  Clear selection
                </button>
              </div>
                </div>
              )}
              <label
                className="toggle-row"
                style={{ marginTop: 6, marginBottom: 6 }}
                title="Off: each clip plays only the positions keyed on it, and a clip with none plays as it was made. On: your keyed positions and part/shape-key edits stay on top of whichever clip you pick, new or existing."
              >
                <input
                  type="checkbox"
                  checked={!!carryKeysAcrossClips}
                  onChange={(e) => onCarryKeysToggle(e.target.checked)}
                />
                <span>Carry keyed positions to other clips</span>
              </label>
              {hasBones && (
                <label
                  className="toggle-row"
                  style={{ marginBottom: 6 }}
                  title="Off: between two keys the head and limbs go straight to where the next key points them, even while the body turns. On: they ride along with the body and turn back when their key arrives. Applies to every keyed clip on this character."
                >
                  <input type="checkbox" checked={!!limbsFollowBody} onChange={(e) => setActiveLimbsFollowBody(e.target.checked)} />
                  <span>Head and limbs follow body turns</span>
                </label>
              )}

              {hasBones && (
              <ToolGroup title="Mix two clips" hint="Walk into a run, or wave while walking" open={extrasGroup.clips === 'mix'} onToggle={() => toggleGroup('clips', 'mix')}>
                <MixClipsSection key={activeCharacterId} clipNames={clipNames} onMix={onMixClips} />
              </ToolGroup>
              )}
              <ToolGroup title="Edit this clip" hint="Trim, mirror, smooth, keep on the ground" open={extrasGroup.clips === 'edit'} onToggle={() => toggleGroup('clips', 'edit')}>
              {source === 'clip' && activeClipName && (
                <label
                  className="toggle-row"
                  title="Keeps the clip's poses and turning, but removes its built-in horizontal travel so the character stays in place. The original clip is unchanged."
                >
                  <input
                    type="checkbox"
                    checked={!!removeClipMovement}
                    onChange={(e) => onRemoveClipMovementToggle(e.target.checked)}
                  />
                  <span>Remove built-in movement (in place)</span>
                </label>
              )}
              <div className="field-label">
                {activeClipName ? `Editing “${activeClipName}”` : 'Pick a clip in the list first'}
              </div>
              <div className="kf-help">
                Each button makes a new clip and leaves the original untouched.
              </div>
              <div className="kf-actions" style={{ marginTop: 4 }}>
                <button
                  className="btn secondary"
                  disabled={!activeClipName}
                  onClick={onGroundClip}
                  title="Keep the lowest visible point of the character on the ground throughout this clip."
                >
                  Ground clip
                </button>
                <button className="btn secondary" disabled={!activeClipName} onClick={() => onOpenTrim(activeClipName)} title="Keep only part of the clip">
                  Trim…
                </button>
              </div>
              {trimOpen && trimTarget && (
                <div className="map-editor">
                  <div className="field-label" style={{ marginTop: 4 }}>
                    Trim “{trimTarget}”
                  </div>
                  <div className="map-hint">
                    Pick the range to keep — the rest is dropped. Saved as a new clip
                    named “{trimTarget} (trimmed)”; the original is untouched.
                  </div>
                  <label className="slider-row">
                    <span className="slider-label">Start</span>
                    <input
                      type="range"
                      min={0}
                      max={duration || 0}
                      step={1 / animFps}
                      value={trimRange[0]}
                      onChange={(e) =>
                        setTrimRange(([, end]) => [Math.min(Number(e.target.value), end), end])
                      }
                    />
                    <EditableValue
                      value={trimRange[0]}
                      min={0}
                      max={duration || 0}
                      onChange={(v) => setTrimRange(([, end]) => [Math.min(v, end), end])}
                      format={(v) => v.toFixed(2) + 's'}
                      label="Trim start (seconds)"
                    />
                  </label>
                  <label className="slider-row">
                    <span className="slider-label">End</span>
                    <input
                      type="range"
                      min={0}
                      max={duration || 0}
                      step={1 / animFps}
                      value={trimRange[1]}
                      onChange={(e) =>
                        setTrimRange(([start]) => [start, Math.max(Number(e.target.value), start)])
                      }
                    />
                    <EditableValue
                      value={trimRange[1]}
                      min={0}
                      max={duration || 0}
                      onChange={(v) => setTrimRange(([start]) => [start, Math.max(v, start)])}
                      format={(v) => v.toFixed(2) + 's'}
                      label="Trim end (seconds)"
                    />
                  </label>
                  <div className="kf-actions" style={{ marginTop: 8 }}>
                    <button className="btn" onClick={onConfirmTrim}>
                      Create trimmed clip
                    </button>
                    <button className="btn secondary" onClick={() => setTrimOpen(false)}>
                      Cancel
                    </button>
                  </div>
                </div>
              )}
              <label className="toggle-row" title="How many frames to add between each pair of keys">
                <span>Extra frames between keys</span>
                <input
                  type="number"
                  min={1}
                  max={8}
                  step={1}
                  value={blendCount}
                  onChange={(e) => setBlendCount(Math.min(8, Math.max(1, Math.round(Number(e.target.value)) || 1)))}
                  style={{ width: 56 }}
                />
              </label>
              <div className="kf-actions" style={{ marginTop: 4 }}>
                <button
                  className="btn secondary"
                  disabled={!activeClipName}
                  onClick={() => onBlendClip(activeClipName, { pose: true, movement: false })}
                  title="Adds frames between the keys on a smooth curve, so joints ease from one pose to the next. Where the character travels is not changed. Makes a new clip."
                >
                  Smooth poses
                </button>
                <button
                  className="btn secondary"
                  disabled={!activeClipName}
                  onClick={() => onBlendClip(activeClipName, { pose: false, movement: true })}
                  title="Add frames between the keys on a smooth curve for position and facing, so travel flows. The poses are not changed."
                >
                  Smooth movement
                </button>
              </div>
              <div className="field-label" style={{ marginTop: 8 }}>Mirror continuation</div>
              <div className="kf-help">Choose which body part to mirror in the continuation. Upper and lower body leave the hips unmirrored.</div>
              <div className="seg" role="group" aria-label="Body part to mirror">
                {[
                  ['whole', 'Whole body'],
                  ['upper', 'Above hips'],
                  ['lower', 'Below hips'],
                ].map(([region, label]) => (
                  <button
                    key={region}
                    className={'seg-btn' + (mirrorRegion === region ? ' active' : '')}
                    aria-pressed={mirrorRegion === region}
                    onClick={() => setMirrorRegion(region)}
                  >
                    {label}
                  </button>
                ))}
              </div>
              <div className="kf-actions" style={{ marginTop: 4 }}>
                <button
                  className="btn secondary"
                  disabled={!activeClipName}
                  onClick={() => onMirrorContinue(activeClipName, true)}
                  title="Mirror the chosen body part from the first half into the second half."
                >
                  Mirror second half
                </button>
                <button
                  className="btn secondary"
                  disabled={!activeClipName}
                  onClick={() => onMirrorContinue(activeClipName, false)}
                  title="Add a continuation of the clip with the chosen body part mirrored left ↔ right."
                >
                  Mirror and add to end
                </button>
              </div>
              </ToolGroup>
              <ToolGroup title="3D clip files" hint="Save a clip to a file, or open one" open={extrasGroup.clips === 'files'} onToggle={() => toggleGroup('clips', 'files')}>
              <p className="panel-hint">
                A <b>.3dclip</b> file holds one animation clip for sharing or backup: its bone movement, the
                character’s position keys, shape-key (face) and mesh tracks, the ground / in-place settings and the
                keyframes it was made from, so it opens still editable. BVH only carries bone movement — use{' '}
                <b>Import BVH…</b> (next to New) for mocap.
              </p>
              <div className="field-label">
                Clip file{fileClip ? `: “${fileClip}”` : ''}
              </div>
              <div className="clip-actions-row">
                <button className="btn" onClick={() => onSaveClipFile({ as: false })} disabled={!fileClip}
                  title={fileClip && clipFilesRef.current.get(fileClip) ? 'Save back to the file this clip came from' : 'Save this clip to a .3dclip file'}>
                  Save
                </button>
                <button className="btn secondary" onClick={() => onSaveClipFile({ as: true })} disabled={!fileClip}
                  title="Save a copy to a new .3dclip file">
                  Save As…
                </button>
              </div>
              {!fileClip && (
                <div className="kf-help">Pick a clip, or Save your animation as a clip first (at the top), then save it to a file here.</div>
              )}
              <div className="clip-actions-row" style={{ marginTop: 6 }}>
                <button className="btn secondary" onClick={onOpenClip} title="Open a clip saved earlier (.3dclip)">
                  Open 3D clip…
                </button>
                <button
                  className="btn secondary"
                  onClick={onSaveEditToLibrary}
                  disabled={editing.kind === 'empty' || editing.kind === 'playing'}
                  title="Keep this animation in the Pose Library (titlebar)"
                >
                  Add to Pose Library
                </button>
              </div>
              {recentClips.length > 0 && (
                <>
                  <div className="field-label" style={{ marginTop: 10 }}>
                    Recent Clips ({recentClips.length})
                  </div>
                  <div className="kf-list">
                    {recentClips.map((r) => (
                      <div
                        key={r.id}
                        className="kf-list-row"
                        title={r.handle ? 'Open this clip' : 'No file handle in this browser — use "Open Clip…"'}
                      >
                        <span
                          className="kf-time"
                          style={{ cursor: r.handle ? 'pointer' : 'default' }}
                          onClick={() => r.handle && onOpenRecentClip(r)}
                        >
                          {r.name}
                        </span>
                        <span className="kf-what" />
                        <button
                          className="kf-del"
                          title="Remove from this list (does not delete the file)"
                          onClick={(e) => onRemoveRecentClip(r.id, e)}
                        >
                          ×
                        </button>
                      </div>
                    ))}
                  </div>
                </>
              )}
              </ToolGroup>
            </div>
          )}

          {extrasTab === 'character' && hasBones && (
            <div className="anim-extras-body" role="tabpanel" aria-label="Character">
              <ToolGroup title="Keys and poses" hint="Key one joint or the whole pose" open={extrasGroup.character === 'keys'} onToggle={() => toggleGroup('character', 'keys')}>
                <div className="kf-actions">
                  <button
                    className="btn secondary"
                    onClick={onAddKey}
                    disabled={!selectedBoneName || playback === 'playing'}
                    title="Save only the selected joint's rotation at the current frame"
                  >
                    Key selected joint
                  </button>
                  <button
                    className="btn secondary"
                    onClick={onKeyAll}
                    disabled={playback === 'playing'}
                    title="Save every joint you've posed at the current frame, without the character's position"
                  >
                    Key whole pose
                  </button>
                </div>
            {source === 'clip' && activeClipName && (
              <>
                <button className="btn secondary" style={{ marginTop: 6 }} onClick={onApplyFrameAsPose} title="Freeze the current frame as an editable pose">
                  Use as pose
                </button>
                <label
                  style={{ display: 'flex', alignItems: 'center', gap: 6, marginTop: 6, fontSize: 12 }}
                  title="Also carry over the clip's original forward/side movement as position keyframes when editing."
                >
                  <input
                    type="checkbox"
                    checked={preserveMotion}
                    onChange={(e) => setPreserveMotion(e.target.checked)}
                  />
                  Keep original movement when editing
                </label>
              </>
            )}
              </ToolGroup>
              <ToolGroup title="Lock in place" hint="Hold a hand or foot where it is" open={extrasGroup.character === 'lock'} onToggle={() => toggleGroup('character', 'lock')}>
            <LockInPlaceSection />
              </ToolGroup>
              <ToolGroup title="Ragdoll, slice and explode" hint="Fall limply, be cut up, or burst into pieces" open={extrasGroup.character === 'ragdoll'} onToggle={() => toggleGroup('character', 'ragdoll')}>
            {!mapping && (
              <>
                <button
                  className="btn secondary"
                  style={{ marginTop: 8 }}
                  onClick={onRagdoll}
                  title="Let the character fall limply to the ground from its current pose — the fall is saved as a clip"
                >
                  🤸 Ragdoll to ground
                </button>
                {ragdollMsg && <div className="pose-msg">{ragdollMsg}</div>}
                <SliceSection id={activeCharacterId} onSeparate={() => { lastObjectGroup = 'ragdoll' }} />
                <ExplodeSection id={activeCharacterId} />
              </>
            )}
              </ToolGroup>
              <ToolGroup title="Wind and physics" hint="Wind, collisions, reset swinging bones" open={extrasGroup.character === 'physics'} onToggle={() => toggleGroup('character', 'physics')}>
            <section className="wind-controls" aria-label="Character tools">
              <div className="wind-heading">
                <div>
                  <strong>Wind simulation</strong>
                  <div className="wind-hint">Gusts and side-to-side sway affect enabled pose and cloth physics while animating.</div>
                </div>
                <button
                  type="button"
                  className={'btn secondary' + (windEnabled ? ' active' : '')}
                  aria-pressed={windEnabled}
                  onClick={() => st().setWindEnabled(!windEnabled)}
                >
                  {windEnabled ? 'On' : 'Off'}
                </button>
              </div>
              {windEnabled && (
                <div className="wind-fields">
                  <label className="slider-row">
                    <span className="slider-label">Strength</span>
                    <input
                      type="range"
                      min={0}
                      max={100}
                      step={1}
                      value={windStrength ?? 5}
                      onChange={(e) => st().setWindStrength(Number(e.target.value))}
                      aria-label="Wind strength"
                    />
                    <output className="slider-value">{(windStrength ?? 5).toFixed(0)} m/s²</output>
                  </label>
                  <label className="slider-row">
                    <span className="slider-label">Fluctuation</span>
                    <input
                      type="range"
                      min={0}
                      max={100}
                      step={1}
                      value={(windFluctuation ?? 1) * 100}
                      onChange={(e) => st().setWindFluctuation(Number(e.target.value) / 100)}
                      aria-label="Wind fluctuation"
                    />
                    <output className="slider-value">{Math.round((windFluctuation ?? 1) * 100)}%</output>
                  </label>
                  {['X', 'Y', 'Z'].map((axis, i) => (
                    <label className="slider-row" key={axis}>
                      <span className="slider-label">Direction {axis}</span>
                      <input
                        type="range"
                        min={-1}
                        max={1}
                        step={0.1}
                        value={windDirection?.[i] ?? (i === 0 ? 1 : 0)}
                        onChange={(e) => {
                          const next = [...(windDirection || [1, 0, 0])]
                          next[i] = Number(e.target.value)
                          st().setWindDirection(next)
                        }}
                        aria-label={`Wind direction ${axis}`}
                      />
                      <output className="slider-value">
                        {(windDirection?.[i] ?? (i === 0 ? 1 : 0)).toFixed(1)}
                      </output>
                    </label>
                  ))}
                  <div className="wind-hint">Direction is normalized automatically (world X/Y/Z).</div>
                </div>
              )}
              <div className="character-tools-collisions">
                <div className="character-tools-collision-row">
                  <span>
                    <strong>Reset bone physics</strong>
                    <span className="wind-hint">Rebuilds every Add bones group from its own settings (like Edit, then Update with no changes) and settles the dangle chains.</span>
                  </span>
                  <button
                    type="button"
                    className="btn secondary"
                    onClick={() => {
                      const r = reapplyAddBonesGroups()
                      const total = r.updated + r.chainsOnly
                      setBoneResetMsg(
                        total
                          ? `Reset ${total} Add bones group${total === 1 ? '' : 's'}${r.chainsOnly ? ` (${r.chainsOnly} only had their dangle chains reset because other groups hang off them)` : ''}. Ctrl+Z undoes it.`
                          : 'There are no Add bones groups to reset.',
                      )
                    }}
                  >
                    Reset
                  </button>
                </div>
                {boneResetMsg && <div className="pose-msg">{boneResetMsg}</div>}
                <strong>Collisions</strong>
                <div className="character-tools-collision-row">
                  <span>
                    <strong>Dangle collisions</strong>
                    <span className="wind-hint">Stops all pose dangle chains (hair, clothes, accessories) passing through the body and meshes.</span>
                  </span>
                  <button
                    type="button"
                    className="btn secondary"
                    aria-pressed={allDangleCollisionsEnabled}
                    disabled={!dangleChains.length}
                    onClick={() => setAllDangleCollisionsUndoable(!allDangleCollisionsEnabled)}
                  >
                    {allDangleCollisionsEnabled ? 'Disable all collisions' : 'Enable all collisions'}
                  </button>
                </div>
                <div className="character-tools-collision-row">
                  <span>
                    <strong>Mesh physics collisions</strong>
                    <span className="wind-hint">Stops all soft-cloth zones passing through other meshes or themselves.</span>
                  </span>
                  <button
                    type="button"
                    className="btn secondary"
                    aria-pressed={allMeshPhysicsCollisionsEnabled}
                    disabled={!meshPhysicsZones.length}
                    onClick={() => setAllMeshPhysicsCollisions(!allMeshPhysicsCollisionsEnabled)}
                  >
                    {allMeshPhysicsCollisionsEnabled ? 'Disable all collisions' : 'Enable all collisions'}
                  </button>
                </div>
              </div>
            </section>
              </ToolGroup>
            </div>
          )}
        </div>
      )}

      <div className="character-transport">
        <div className="transport">
          <button className="btn" onClick={onPauseToggle} disabled={source === 'clip' && (!activeClipName || !(displayDuration > 0))} title={source === 'clip' && !(displayDuration > 0) ? 'This clip contains a single static pose.' : ''}>
            {playing ? '❚❚ Pause' : '▶ Play'}
          </button>
          <button className="btn secondary" onClick={onStop} disabled={playback === 'stopped'}>
            ■ Stop
          </button>
        </div>

        <div className="scrub-row">
          <input
            type="range"
            min={0}
            max={displayDuration || 0.0001}
            step={0.001}
            value={Math.min(currentTime, displayDuration || 0)}
            onChange={(e) => onScrub(Number(e.target.value))}
          />
          <EditableValue
            className="scrub-time"
            value={currentTime}
            min={0}
            max={displayDuration || 0}
            onChange={onScrub}
            format={(v) => `${v.toFixed(2)} / ${(displayDuration || 0).toFixed(2)}s`}
            label="Current time (seconds)"
          />
        </div>

        {displayDuration > 0 && (
          <FrameStepper
            time={Math.min(currentTime, displayDuration)}
            duration={displayDuration}
            fps={animFps}
            onChange={onScrub}
          />
        )}

        <div className="anim-opts">
          <label className="toggle-row" style={{ padding: 0 }}>
            <input type="checkbox" checked={loop} onChange={(e) => onLoop(e.target.checked)} />
            Loop
          </label>
          <label className="slider-row" style={{ flex: 1 }}>
            <span className="slider-label">Speed</span>
            <input
              type="range"
              min={0.1}
              max={2}
              step={0.1}
              value={speed}
              onChange={(e) => onSpeed(Number(e.target.value))}
            />
            <EditableValue
              value={speed}
              min={0.1}
              max={2}
              onChange={onSpeed}
              format={(v) => v.toFixed(1) + '×'}
              label="Playback speed"
            />
          </label>
        </div>
      </div>
      {globalTimelineSection}
    </div>
    </>
  )
}