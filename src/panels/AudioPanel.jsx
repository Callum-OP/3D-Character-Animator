import { useEffect, useMemo, useRef, useState } from 'react'
import { useStore } from '../store.js'
import Accordion from './Accordion.jsx'
import AudioWaveform from './AudioWaveform.jsx'
import EditableValue from './EditableValue.jsx'
import { AUDIO_ACCEPT, getAudioBuffer, importAudioFile, removeAudioTrack, updateAudioTrack } from '../three/audioTrack.js'
import { listenToTrack, setListenVolume, stopListening } from '../three/audioPlayback.js'
import { getAllTimelineDuration } from '../three/scene.js'
import { pauseAll, scrubAll } from '../three/globalTransport.js'
import { describeFaceKeys } from '../three/faceActions.js'
import { generateLipSync, removeLipSync, shownLipKeys } from '../three/lipSync.js'

// Animate > Sound & lip sync: the scene's sound track, and mouth keys made from the speech in it.
export default function AudioPanel() {
  const track = useStore((s) => s.audioTrack)
  return (
    <Accordion id="animate-sound" remember icon="🔊" title="Sound & lip sync" subtitle={track ? track.name : 'Add a voice or music'}>
      <SoundSection track={track} />
    </Accordion>
  )
}

function SoundSection({ track }) {
  const fileRef = useRef(null)
  const [message, setMessage] = useState(null)
  const [busy, setBusy] = useState(false)
  const [listening, setListening] = useState(false)
  const globalTime = useStore((s) => s.globalTime)
  const shotActive = useStore((s) => s.recording || s.previewing)
  // Subscribed only so the timeline length is worked out again when an animation changes.
  useStore((s) => s.animDuration)
  useStore((s) => s.animData)
  useStore((s) => s.characters)
  useStore((s) => s.activeClipName)

  useEffect(() => stopListening, [])

  async function onFile(e) {
    const file = e.target.files?.[0]
    e.target.value = ''
    if (!file) return
    setBusy(true)
    setMessage(`Reading “${file.name}”…`)
    try {
      stopListening()
      await importAudioFile(file)
      setMessage(null)
    } catch (err) {
      setMessage(err.message || String(err))
    }
    setBusy(false)
  }

  async function onListen() {
    if (listening) {
      stopListening()
      return
    }
    try {
      pauseAll()
      await listenToTrack(track, await getAudioBuffer(track), () => setListening(false))
      setListening(true)
    } catch (err) {
      setMessage(err.message || String(err))
    }
  }

  const picker = <input ref={fileRef} type="file" accept={AUDIO_ACCEPT} style={{ display: 'none' }} onChange={onFile} />

  if (!track) {
    return (
      <>
        <div className="kf-help">
          Add a voice recording or music. It plays along with Play all, is saved in the project and goes into recorded
          videos. A voice can also move a character’s mouth.
        </div>
        {picker}
        <button className="btn" disabled={busy} onClick={() => fileRef.current?.click()}>Import sound…</button>
        {message && <div className="pose-msg" role="status">{message}</div>}
      </>
    )
  }

  const animation = getAllTimelineDuration()
  const end = track.start + track.duration
  const length = Math.max(animation, end)
  return (
    <>
      {picker}
      <AudioWaveform track={track} length={length} time={globalTime} onSeek={animation > 0 && !shotActive ? scrubAll : undefined} />
      <div className="kf-actions">
        <button className="btn secondary" onClick={onListen} disabled={shotActive} title="Hear the sound on its own, from its beginning">
          {listening ? '■ Stop' : '▶ Listen'}
        </button>
        <button className="btn secondary" disabled={busy} onClick={() => fileRef.current?.click()}>Replace…</button>
        <button className="btn secondary danger" onClick={() => { stopListening(); removeAudioTrack(); setMessage(null) }} title="Take the sound out of the project (Undo brings it back). Lip sync keys stay.">
          Remove
        </button>
      </div>
      <div className="slider-row">
        <span className="slider-label">Starts at</span>
        <input
          type="range" min={0} max={Math.max(animation, track.start, 1)} step={0.01} value={track.start}
          aria-label="Sound start time" onChange={(e) => updateAudioTrack({ start: Number(e.target.value) })}
        />
        <EditableValue value={track.start} min={0} max={3600} onChange={(start) => updateAudioTrack({ start })} format={(v) => `${v.toFixed(2)}s`} label="Sound start time (seconds)" />
      </div>
      <div className="slider-row">
        <span className="slider-label">Volume</span>
        <input
          type="range" min={0} max={1} step={0.01} value={track.volume} aria-label="Sound volume"
          onChange={(e) => {
            const volume = Number(e.target.value)
            updateAudioTrack({ volume })
            setListenVolume(volume)
          }}
        />
        <span className="slider-value">{Math.round(track.volume * 100)}%</span>
      </div>
      <label className="toggle-row" title="A muted sound is left out of recorded videos too">
        <input type="checkbox" checked={track.muted} onChange={(e) => updateAudioTrack({ muted: e.target.checked })} />
        Mute (also in recorded videos)
      </label>
      {animation > 0 && end > animation + 0.05 && (
        <div className="kf-help">
          The animation ends at {animation.toFixed(2)}s, before the sound does ({end.toFixed(2)}s), so the rest is not heard.
        </div>
      )}
      <LipSyncSection setMessage={setMessage} disabled={shotActive} />
      {message && <div className="pose-msg" role="status">{message}</div>}
    </>
  )
}

function LipSyncSection({ setMessage, disabled }) {
  const [strength, setStrength] = useState(100)
  const [smoothness, setSmoothness] = useState(35)
  const [busy, setBusy] = useState(false)
  const activeId = useStore((s) => s.activeCharacterId)
  const name = useStore((s) => s.sceneObjects.find((o) => o.id === activeId)?.name || s.modelInfo?.name)
  const animData = useStore((s) => s.animData)
  const source = useStore((s) => s.playbackSource)
  const clip = useStore((s) => s.activeClipName)
  // counted again only when the keys or the clip change, not every frame of playback
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const keys = useMemo(() => shownLipKeys(), [animData, source, clip])
  useStore((s) => s.meshVersion) // the Face Rigger bumps this when it adds / removes a face rig

  if (!activeId) return <div className="kf-help">Load a character to lip sync it to this sound.</div>
  const face = describeFaceKeys()

  async function onGenerate() {
    setBusy(true)
    setMessage('Listening to the sound…')
    try {
      const r = await generateLipSync({ strength: strength / 100, smoothness: smoothness / 100 })
      setMessage([
        `Lip sync added to ${name}.`,
        r.bakedFrom ? `“${r.bakedFrom}” was turned into editable keyframes for it; the clip itself is unchanged.` : null,
        r.keptAs ? `Your previous keyframes were kept as the clip “${r.keptAs}”.` : null,
        r.extended ? `The animation now lasts ${r.length.toFixed(2)}s, to the end of the sound.` : null,
        'Press Play all to see it.',
      ].filter(Boolean).join(' '))
    } catch (err) {
      setMessage(err.message || String(err))
    }
    setBusy(false)
  }

  return (
    <div className="lip-sync">
      <div className="field-label">Lip sync: {name}</div>
      {face.hasFace || face.total > 0 ? (
        <>
          <div className="kf-help">
            Makes mouth keyframes from the voice in this sound. Works best with one clear voice and no music. Vowels and
            pauses follow the voice; lip-closing sounds (M, B, P) are a best guess.
          </div>
          <label className="slider-row">
            <span className="slider-label">Strength</span>
            <input type="range" min={20} max={150} step={5} value={strength} aria-label="Lip sync strength" onChange={(e) => setStrength(Number(e.target.value))} />
            <span className="slider-value">{strength}%</span>
          </label>
          <label className="slider-row" title="Low: quick, crisp mouth shapes. High: softer, calmer ones.">
            <span className="slider-label">Smooth</span>
            <input type="range" min={0} max={100} step={5} value={smoothness} aria-label="Lip sync smoothness" onChange={(e) => setSmoothness(Number(e.target.value))} />
            <span className="slider-value">{smoothness}%</span>
          </label>
          <div className="kf-actions">
            <button className="btn" disabled={busy || disabled} onClick={onGenerate} title="Replaces the mouth keys while the sound plays. Eyes, brows and body are left alone.">
              {busy ? 'Working…' : keys ? 'Redo lip sync' : 'Generate lip sync'}
            </button>
            {keys > 0 && (
              <button className="btn secondary danger" disabled={busy || disabled} onClick={() => { if (removeLipSync()) setMessage('Lip sync removed.') }}>
                Remove lip sync
              </button>
            )}
          </div>
        </>
      ) : (
        <>
          <div className="kf-help">This character has no face shape keys or face bones yet, so its mouth cannot move.</div>
          <button className="btn secondary" onClick={() => useStore.getState().setFaceRiggerOpen(true)}>Face Rigger…</button>
        </>
      )}
    </div>
  )
}
