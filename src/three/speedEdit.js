import { useStore } from '../store.js'
import { addSpeedCopy, getClipSpeed, setClipSpeed, selectClip, scrub, stop, getMotionPathMoment } from './animation.js'
import { characterSections, clipSectionRanges, easeCharacterSections, easeSection, isDense, sectionsFromLists } from './speedCurves.js'
import { describeEditing, saveAsNew } from './clipSave.js'
import { switchToClip } from './clipSwitch.js'
import { recordDiscreteKeyframeEdit } from './keyframeHistory.js'
import { scrubObjectAnimation } from './objects.js'
import { pushSceneHistory } from './sceneHistory.js'

// What the Speed tool is shaping, and how a change is applied. See speedCurves.js for the curves themselves.

const st = () => useStore.getState()

// → { kind, sections: [{ start, end, ease }] }
//   keys   sections between hand-made keys
//   dense  working keys on nearly every frame: they have to become a clip first
//   clip   one curve over the whole clip, or over the parts it has been split into
//   none   nothing to shape yet
export function describeCharacterSpeed(state = st()) {
  const editing = describeEditing(state)
  if (editing.kind === 'working' || editing.kind === 'saved-clip') {
    const sections = characterSections(state.animData)
    if (!isDense(sections, state.animFps || 24)) return { kind: sections.length ? 'keys' : 'none', sections }
    if (editing.kind === 'working') return { kind: 'dense', sections: [] }
  }
  if (state.playbackSource !== 'clip' || !state.activeClipName || !(state.duration > 0)) return { kind: 'none', sections: [] }
  const speed = getClipSpeed(state.activeClipName)
  return {
    kind: 'clip',
    source: speed?.source || null,
    sections: clipSectionRanges(speed?.sections || [{ time: 0, ease: null }], state.duration),
  }
}

export function setCharacterKeySpeed(sections, ease) {
  recordDiscreteKeyframeEdit(() => st().setAnimData(easeCharacterSections(st().animData, sections, ease)))
}

export function describeObjectSpeed(animationKey, state = st()) {
  const keys = state.objectAnimData[animationKey] || []
  return keys.length ? sectionsFromLists([keys]) : []
}

export function setObjectSpeed(animationKey, sections, ease) {
  const keys = sections.reduce((list, s) => easeSection(list, s.start, s.end, ease), st().objectAnimData[animationKey] || [])
  recordDiscreteKeyframeEdit(() => useStore.setState({ objectAnimData: { ...st().objectAnimData, [animationKey]: keys } }))
  scrubObjectAnimation(st().objectAnimTime)
}

// Working keys on every frame → a clip, which can then be shaped as a whole.
export function makeDenseKeysAClip() {
  return saveAsNew(undefined, { loop: st().loop, speed: st().speed })
}

function applyClipSections(characterId, name, sections) {
  const s = st()
  const onScreen = s.activeCharacterId === characterId && s.playbackSource === 'clip' && s.activeClipName === name
  const time = getMotionPathMoment()?.time ?? s.currentTime
  if (onScreen) stop()
  const done = setClipSpeed(characterId, name, sections)
  useStore.setState({ clipSpeedVersion: s.clipSpeedVersion + 1 })
  if (!done || !onScreen) return
  // Show the new timing at the same moment.
  const duration = selectClip(name, { loop: s.loop, speed: s.speed, inPlace: s.removeClipMovement }, s.animData)
  scrub(time)
  st().setDuration(duration)
  st().setCurrentTime(time)
  st().setPlayback('paused')
}

// `ranges` as describeCharacterSpeed gives them. The first change to a clip makes a copy to work on, so the clip you
// started from is never altered. Returns the copy's name when one was made.
export function setClipSections(ranges) {
  const characterId = st().activeCharacterId
  const sections = ranges.map((r) => ({ time: r.start, ease: r.ease || null }))
  let name = st().activeClipName
  let made = null
  if (!getClipSpeed(name)) {
    const time = st().currentTime
    made = addSpeedCopy(name)
    if (!made) return null
    name = made
    st().addImportedClipName(made)
    switchToClip(made)
    scrub(time)
    st().setCurrentTime(time)
  }
  const before = getClipSpeed(name).sections
  applyClipSections(characterId, name, sections)
  pushSceneHistory(() => applyClipSections(characterId, name, before), () => applyClipSections(characterId, name, sections))
  return made
}
