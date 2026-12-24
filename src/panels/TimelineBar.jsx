import { useEffect, useState } from 'react'
import { useStore } from '../store.js'
import { getAllTimelineDuration, isGlobalClockRunning } from '../three/scene.js'
import AudioWaveform from './AudioWaveform.jsx'
import { playAll, pauseAll, stopAll, scrubAll, stepAll } from '../three/globalTransport.js'

// A floating transport at the bottom of the 3D viewport: back one frame, play / pause all, stop all and forward one
// frame in a row, and a range under them to move through the whole scene's animation. It drives the same
// "All animation" timeline as the Animate panel, through the same functions, so the basic play controls are always to
// hand without opening the panel.

const Icon = ({ children }) => (
  <svg viewBox="0 0 24 24" width="16" height="16" fill="currentColor" aria-hidden="true">
    {children}
  </svg>
)
const PlayIcon = () => <Icon><path d="M8 5.5v13l11-6.5z" /></Icon>
const PauseIcon = () => <Icon><path d="M7 5h3.6v14H7zM13.4 5H17v14h-3.6z" /></Icon>
const StopIcon = () => <Icon><path d="M6.5 6.5h11v11h-11z" /></Icon>
const StepBackIcon = () => <Icon><path d="M6 5h2v14H6zM19 5.5v13l-9.5-6.5z" /></Icon>
const StepForwardIcon = () => <Icon><path d="M16 5h2v14h-2zM5 5.5v13l9.5-6.5z" /></Icon>

export default function TimelineBar() {
  const show = useStore((s) => s.showTimelineBar)
  const characterOrder = useStore((s) => s.characterOrder)
  const shotActive = useStore((s) => s.recording || s.previewing)
  const playback = useStore((s) => s.playback)
  const objectAnimPlaying = useStore((s) => s.objectAnimPlaying)
  const globalTime = useStore((s) => s.globalTime)
  const currentTime = useStore((s) => s.currentTime)
  const fps = useStore((s) => s.animFps)
  const audioTrack = useStore((s) => s.audioTrack)
  // Subscribed only so the length is worked out again whenever a clip, keyframe or object motion changes.
  useStore((s) => s.characters)
  useStore((s) => s.animData)
  useStore((s) => s.animDuration)
  useStore((s) => s.objectAnimData)
  useStore((s) => s.objectAttachmentData)
  useStore((s) => s.objectAnimDuration)
  useStore((s) => s.sceneObjects) // a particle effect can be played by itself
  useStore((s) => s.activeClipName)
  useStore((s) => s.playbackSource)
  useStore((s) => s.stopAtFirstClipEnd)

  const [note, setNote] = useState('')
  useEffect(() => {
    if (!note) return undefined
    const timer = setTimeout(() => setNote(''), 3500)
    return () => clearTimeout(timer)
  }, [note])

  const duration = getAllTimelineDuration()
  if (!show || shotActive || (characterOrder.length === 0 && !(duration > 0))) return null

  const playing = playback === 'playing' || objectAnimPlaying
  // Play all drives the shared playhead. A single character started from the Animate panel doesn't, so follow that
  // character's own time while it runs.
  const raw = playing && !isGlobalClockRunning() ? currentTime : globalTime
  const time = Math.min(Math.max(Number(raw) || 0, 0), duration || 0)
  const frame = Math.round(time * fps)
  const totalFrames = Math.max(0, Math.round(duration * fps))
  const ready = duration > 0

  return (
    <div className="timeline-bar" role="group" aria-label="Timeline">
      <div className="timeline-buttons">
        <button
          className="timeline-btn"
          aria-label="Back one frame"
          title={`Back one frame (1/${fps}s)`}
          onClick={() => stepAll(-1, fps, time)}
          disabled={!ready || frame <= 0}
        >
          <StepBackIcon />
        </button>
        <button
          className="timeline-btn"
          aria-label={playing ? 'Pause all' : 'Play all'}
          title={playing ? 'Pause all: every character and any scene motion' : 'Play all: every character and any keyed scene motion together'}
          onClick={() => setNote(playing ? pauseAll() : playAll())}
        >
          {playing ? <PauseIcon /> : <PlayIcon />}
        </button>
        <button
          className="timeline-btn"
          aria-label="Stop all"
          title="Stop all: back to the start"
          onClick={stopAll}
        >
          <StopIcon />
        </button>
        <button
          className="timeline-btn"
          aria-label="Forward one frame"
          title={`Forward one frame (1/${fps}s)`}
          onClick={() => stepAll(1, fps, time)}
          disabled={!ready || frame >= totalFrames}
        >
          <StepForwardIcon />
        </button>
      </div>
      <div className="timeline-scrub">
        <div className="timeline-track">
          {audioTrack && ready && <AudioWaveform track={audioTrack} length={duration} time={time} onSeek={scrubAll} />}
          <input
            className="timeline-range"
            type="range"
            min={0}
            max={duration || 0.0001}
            step={0.001}
            value={time}
            onChange={(e) => scrubAll(Number(e.target.value))}
            disabled={!ready}
            aria-label="Timeline"
          />
        </div>
        {/* A message from Play all / Pause all takes the readout's place for a moment, so the widget never resizes. */}
        <span
          className="timeline-readout"
          role={note ? 'status' : undefined}
          title={ready ? `Frame ${frame} of ${totalFrames}` : undefined}
        >
          {note || (ready ? `${time.toFixed(2)} / ${duration.toFixed(2)}s` : 'Nothing to play yet')}
        </span>
      </div>
    </div>
  )
}
