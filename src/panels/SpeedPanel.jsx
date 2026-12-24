import { useState } from 'react'
import { useStore } from '../store.js'
import SpeedCurveEditor from './SpeedCurveEditor.jsx'
import {
  describeCharacterSpeed, describeObjectSpeed, makeDenseKeysAClip, setCharacterKeySpeed, setClipSections, setObjectSpeed,
} from '../three/speedEdit.js'

// The Speed section of the Animate panel, for the character's animation and for a moving object.

function SpeedDisclosure({ children }) {
  const [open, setOpen] = useState(false)
  return (
    <details className="anim-disclosure" open={open} onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary>Speed (ease in, ease out, bounce)</summary>
      {open && <div className="anim-disclosure-content">{children()}</div>}
    </details>
  )
}

const MIN_PART = 0.05 // seconds: no point splitting closer than this to another split

function ClipParts({ sections, index, time, disabled, onSections }) {
  const under = sections.find((s) => time > s.start + MIN_PART && time < s.end - MIN_PART)
  return (
    <div className="kf-actions">
      <button
        type="button"
        className="btn secondary"
        disabled={disabled || !under}
        title={under ? 'Cut the curve in two at the playhead, so each part can have its own speed' : 'Move the playhead to where you want to split first'}
        onClick={() => onSections(sections.flatMap((s) => (s === under ? [{ ...s, end: time }, { ...s, start: time, ease: null }] : [s])))}
      >
        Split at playhead
      </button>
      {index > 0 && (
        <button
          type="button"
          className="btn secondary"
          disabled={disabled}
          title="Join this part to the one before it"
          onClick={() => onSections(sections.flatMap((s, i) => (i === index ? [] : i === index - 1 ? [{ ...s, end: sections[index].end }] : [s])))}
        >
          Join to previous
        </button>
      )}
    </div>
  )
}

function CharacterSpeedBody({ onKeysChange, onScrub, onPlay, playing }) {
  const state = useStore()
  const [message, setMessage] = useState(null)
  const time = state.currentTime
  const speed = describeCharacterSpeed(state)

  if (speed.kind === 'none') {
    return <div className="kf-help">Nothing to shape yet. Choose a clip, or pose the character and press Key Position at two different times.</div>
  }
  if (speed.kind === 'dense') {
    return (
      <>
        <div className="kf-help">This animation has a key on nearly every frame, so its speed is shaped as a whole clip. Save it as a clip to carry on.</div>
        <div className="kf-actions"><button type="button" className="btn" disabled={playing} onClick={makeDenseKeysAClip}>Save as a clip</button></div>
      </>
    )
  }
  function applySections(next) {
    const made = setClipSections(next)
    if (made) setMessage(`Working on a copy called “${made}”. Your original clip is unchanged.`)
  }
  function onChange(indices, ease) {
    if (speed.kind === 'clip') {
      applySections(speed.sections.map((s, i) => (indices.includes(i) ? { ...s, ease } : s)))
      return
    }
    setCharacterKeySpeed(indices.map((i) => speed.sections[i]), ease)
    onKeysChange(time)
  }
  return (
    <>
      <SpeedCurveEditor sections={speed.sections} time={time} onChange={onChange} onSelectTime={onScrub} onPlay={onPlay} playing={playing}>
        {speed.kind === 'clip'
          ? (index) => <ClipParts sections={speed.sections} index={index} time={time} disabled={playing} onSections={applySections} />
          : null}
      </SpeedCurveEditor>
      {message && <div className="pose-msg">{message}</div>}
    </>
  )
}

export function CharacterSpeed(props) {
  const id = useStore((s) => s.activeCharacterId)
  return <SpeedDisclosure>{() => <CharacterSpeedBody key={id} {...props} />}</SpeedDisclosure>
}

function ObjectSpeedBody({ animationKey, onScrub, onPlay, playing }) {
  useStore((s) => s.objectAnimData)
  const time = useStore((s) => s.objectAnimTime)
  const sections = describeObjectSpeed(animationKey)
  if (!sections.length) return <div className="kf-help">Key the object in two places at two different times first.</div>
  return (
    <SpeedCurveEditor
      sections={sections}
      time={time}
      onChange={(indices, ease) => setObjectSpeed(animationKey, indices.map((i) => sections[i]), ease)}
      onSelectTime={onScrub}
      onPlay={onPlay}
      playing={playing}
    />
  )
}

export function ObjectSpeed(props) {
  return <ObjectSpeedBody key={props.animationKey} {...props} /> // the Animate panel puts it in a fold-out group
}
