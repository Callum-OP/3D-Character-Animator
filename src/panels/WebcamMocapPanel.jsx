import { useEffect, useRef, useState } from 'react'
import './PoseFinder.css'
import './WebcamMocap.css'
import { useStore } from '../store.js'
import { cameraSupported, createTracker, listCameras, openCamera } from '../three/mocap/tracker.js'
import { addTakeToAnimation, createMocapSession, DEFAULT_OPTIONS, describeMocap, framePart, MAX_TAKE_SECONDS, saveTakeAsClip, trackersFor } from '../three/mocap/session.js'
import { useFloatingPanel } from './useFloatingPanel.js'
import { PanelLayoutTools, ResizeHandles } from './PanelLayout.jsx'
import CloseIcon from './CloseIcon.jsx'

const PARTS = [
  { id: 'face', label: 'Face & head', tip: 'Sit close, with your whole face in the picture.' },
  { id: 'upper', label: 'Upper body', tip: 'Keep your head, elbows and hands in the picture. The legs are left alone.' },
  { id: 'full', label: 'Full body', tip: 'Step back until your head and feet are both in the picture.' },
]
const BONES = [[11, 12], [11, 13], [13, 15], [12, 14], [14, 16], [11, 23], [12, 24], [23, 24], [23, 25], [25, 27], [24, 26], [26, 28], [27, 31], [28, 32]]
const HAND = [[0, 1, 2, 3, 4], [0, 5, 6, 7, 8], [0, 9, 10, 11, 12], [0, 13, 14, 15, 16], [0, 17, 18, 19, 20]]

// What the tracker sees, drawn over the camera picture.
function drawOverlay(canvas, video, image, part) {
  const ctx = canvas?.getContext?.('2d')
  if (!ctx) return
  const w = (canvas.width = video.videoWidth || 640)
  const h = (canvas.height = video.videoHeight || 480)
  const path = (pts, ids) => {
    ctx.beginPath()
    ids.forEach((i, k) => ctx[k ? 'lineTo' : 'moveTo'](pts[i].x * w, pts[i].y * h))
    ctx.stroke()
  }
  ctx.lineWidth = Math.max(2, w / 240)
  if (image.pose) {
    ctx.strokeStyle = '#4fd1c5'
    for (const [a, b] of BONES) {
      if (part === 'upper' && a >= 23) continue
      if ((image.pose[a].visibility ?? 1) > 0.5 && (image.pose[b].visibility ?? 1) > 0.5) path(image.pose, [a, b])
    }
  }
  ctx.strokeStyle = '#ffb454'
  for (const hand of image.hands) for (const f of HAND) path(hand, f)
  if (image.face) {
    ctx.fillStyle = 'rgba(255,255,255,0.75)'
    const r = Math.max(2, w / 260)
    for (let i = 0; i < image.face.length; i += 3) ctx.fillRect(image.face[i].x * w - r / 2, image.face[i].y * h - r / 2, r, r)
  }
}

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const clock = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`

// Webcam → motion capture, live on the active character. It is not a modal: the character stays in view beside it.
export default function WebcamMocapPanel({ onClose }) {
  const layout = useFloatingPanel('webcamMocap', { minWidth: 340, minHeight: 320 })
  const hasCharacter = useStore((s) => !!s.modelInfo)
  const characterId = useStore((s) => s.activeCharacterId)
  const meshVersion = useStore((s) => s.meshVersion) // the Face Rigger bumps this
  const faceTarget = useStore((s) => s.faceTarget)
  const [options, setOptions] = useState(DEFAULT_OPTIONS)
  const [can, setCan] = useState({ face: false, body: false, head: false, hands: false })
  const [phase, setPhase] = useState('off') // off | starting | on
  const [cameras, setCameras] = useState([])
  const [camera, setCamera] = useState('')
  const [processor, setProcessor] = useState('auto')
  const [seen, setSeen] = useState({ text: '', cost: 0 })
  const [count, setCount] = useState(0)
  const [recording, setRecording] = useState(null) // seconds so far
  const [length, setLength] = useState(0)
  const [delay, setDelay] = useState(3)
  const [overAnimation, setOverAnimation] = useState(false)
  const [take, setTake] = useState(null)
  const [name, setName] = useState('')
  const [error, setError] = useState('')
  const [note, setNote] = useState('')

  const videoRef = useRef(null)
  const canvasRef = useRef(null)
  const live = useRef(null) // { session, tracker, stream, needs, stopped }
  const optionsRef = useRef(options)
  optionsRef.current = options
  const recRef = useRef({ limit: 0, from: 0 })
  const countId = useRef(0)

  useEffect(() => { setCan(hasCharacter ? describeMocap() : { face: false, body: false, head: false, hands: false }) }, [hasCharacter, characterId, meshVersion, faceTarget])

  const change = (patch) => {
    const next = { ...optionsRef.current, ...patch }
    setOptions(next)
    const l = live.current
    if (!l) return
    l.session.setOptions(patch)
    const needs = trackersFor(next)
    l.tracker.prepare(needs).then(() => { l.needs = needs }).catch((err) => setError(err.message))
  }

  function stopCamera() {
    countId.current++
    setCount(0)
    const l = live.current
    live.current = null
    if (l) {
      l.stopped = true
      l.session.end()
      l.tracker?.close()
      l.stream?.getTracks().forEach((t) => t.stop())
    }
    if (videoRef.current) videoRef.current.srcObject = null
    setRecording(null)
    setPhase('off')
  }
  useEffect(() => stopCamera, []) // eslint-disable-line react-hooks/exhaustive-deps

  function finishRecording() {
    const l = live.current
    setRecording(null)
    if (!l?.session.recording) return
    try {
      const made = l.session.stopRecording()
      if (!made) throw new Error('Nothing was tracked while recording. Check that you are in the picture, then try again.')
      setTake(made)
      setName(made.part === 'face' ? 'Face capture' : 'Webcam capture')
      setNote('')
    } catch (err) { setError(err.message) }
  }

  // Turning off while recording keeps what was recorded so far.
  function turnOff() {
    finishRecording()
    stopCamera()
  }

  function loop(l) {
    if (l.stopped) return
    const video = videoRef.current
    try {
      if (video && video.readyState >= 2 && video.currentTime !== l.at) {
        l.at = video.currentTime
        const out = l.tracker.track(video, l.needs)
        if (out) {
          const r = l.session.show(out.frame)
          drawOverlay(canvasRef.current, video, out.image, optionsRef.current.part)
          const now = performance.now()
          if (now - (l.told || 0) > 250) {
            l.told = now
            const need = l.needs
            const missing = [need.pose && !r.body && 'body', need.face && !out.image.face && optionsRef.current.part === 'face' && 'face'].filter(Boolean)
            setSeen({ text: missing.length ? `Can’t see your ${missing.join(' or ')}` : 'Tracking', ok: !missing.length, cost: l.tracker.cost })
            if (l.session.recording) setRecording((now - recRef.current.from) / 1000)
          }
          if (l.session.recording && now - recRef.current.from >= recRef.current.limit * 1000) finishRecording()
        }
      }
      l.fails = 0
    } catch (err) {
      // One bad frame is skipped; a tracker that keeps failing is stopped rather than left looping.
      if (++l.fails > 10) {
        turnOff()
        setError(`Tracking stopped: ${err.message || err}. Try “Processor” under More settings.`)
        return
      }
    }
    requestAnimationFrame(() => loop(l))
  }

  async function startCamera(deviceId = camera, how = processor) {
    stopCamera()
    setError('')
    setPhase('starting')
    const l = { session: createMocapSession(optionsRef.current), tracker: createTracker({ processor: how }), stream: null, needs: {}, stopped: false, at: -1, fails: 0 }
    live.current = l
    try {
      l.stream = await openCamera(deviceId)
      if (l.stopped) return l.stream.getTracks().forEach((t) => t.stop())
      l.stream.getVideoTracks()[0]?.addEventListener('ended', () => {
        if (live.current !== l) return
        turnOff()
        setError('The camera was unplugged or turned off.')
      })
      const video = videoRef.current
      video.srcObject = l.stream
      await video.play()
      listCameras().then(setCameras).catch(() => {})
      const needs = trackersFor(optionsRef.current)
      await l.tracker.prepare(needs)
      if (l.stopped) return
      l.needs = trackersFor(optionsRef.current)
      setPhase('on')
      loop(l)
    } catch (err) {
      if (live.current !== l) return
      stopCamera()
      setError(err.message || String(err))
    }
  }

  // Counts down on the picture; resolves false when it was called off.
  async function countdown(seconds) {
    const id = ++countId.current
    for (let s = seconds; s > 0; s--) {
      setCount(s)
      await wait(1000)
      if (id !== countId.current) return false
    }
    setCount(0)
    return !!live.current
  }

  async function onNeutral() {
    if (!(await countdown(3))) return
    setNote(live.current.session.setNeutral() ? 'Neutral pose set.' : 'You were not in the picture. Try again.')
  }

  async function onRecord() {
    setError('')
    setNote('')
    setTake(null)
    if (!(await countdown(delay))) return
    try {
      const { playing } = live.current.session.startRecording({ overAnimation })
      if (overAnimation && !playing) setNote('There is no animation to play yet, so only you are being recorded.')
      recRef.current = { from: performance.now(), limit: length || MAX_TAKE_SECONDS }
      setRecording(0)
    } catch (err) { setError(err.message) }
  }
  function onStop() {
    if (count) {
      countId.current++
      setCount(0)
    } else finishRecording()
  }

  // Saving shows the result, so the live picture has to let go of the character first.
  function save(how) {
    const kept = take
    stopCamera()
    setError('')
    try {
      if (how === 'clip') {
        const r = saveTakeAsClip(kept, name)
        setNote(`Saved as the clip “${r.name}” (${r.seconds.toFixed(1)} s). Press Play to see it.`)
      } else {
        const r = addTakeToAnimation(kept)
        setNote(`Added to the animation from ${r.from.toFixed(1)} s to ${r.to.toFixed(1)} s. Ctrl+Z takes it out again.`)
      }
      setTake(null)
    } catch (err) { setError(err.message) }
  }

  const on = phase === 'on'
  const busy = recording !== null || count > 0
  const part = PARTS.find((p) => p.id === options.part)
  const cannot = !hasCharacter
    ? 'Load a character first.'
    : options.part === 'face'
      ? !can.face && !can.head
        ? 'This character has no face or head bone to drive. Use Tools → Face Rigger to give it a face.'
        : !can.face && 'This character has no face shapes, so only its head will move. Tools → Face Rigger can add them.'
      : !can.body && 'This character has no arms and spine this can recognise. Use Tools → Rig a character first.'
  const blocked = !hasCharacter || (options.part === 'face' ? !can.face && !can.head : !can.body)
  const check = (key, label, disabled, title) => (
    <label className="pf-check" title={title}>
      <input type="checkbox" checked={options[key] && !disabled} disabled={disabled || busy} onChange={(e) => change({ [key]: e.target.checked })} />
      {label}
    </label>
  )

  return (
    <div ref={layout.panelRef} className="pl-panel wm-panel" style={layout.style} role="dialog" aria-label="Webcam motion capture">
      <div className="pl-head" onPointerDown={layout.onDragStart}>
        <strong>Webcam motion capture</strong>
        <div className="pl-head-tools">
          <PanelLayoutTools layout={layout} name="window" />
          <button className="icon-btn danger" title="Close" aria-label="Close webcam motion capture" onClick={onClose}><CloseIcon /></button>
        </div>
      </div>

      <div className="wm-body">
      <div className={'wm-stage' + (options.mirror ? ' mirrored' : '')}>
        <video ref={videoRef} muted playsInline aria-label="Camera picture" />
        <canvas ref={canvasRef} aria-hidden="true" hidden={!on} />
        {phase !== 'on' && (
          <div className="wm-empty">
            {phase === 'starting' ? 'Starting the camera and trackers…' : 'Your character copies you, live. The picture is processed on this device: it is never saved or sent anywhere.'}
          </div>
        )}
        {count > 0 && <div className="wm-count" role="status">{count}</div>}
        {recording !== null && <div className="wm-rec">● {clock(recording)}</div>}
      </div>

      <div className="wm-seg" role="group" aria-label="What to capture">
        {PARTS.map((p) => (
          <button key={p.id} className={'pl-chip' + (options.part === p.id ? ' active' : '')} aria-pressed={options.part === p.id} disabled={busy} title={p.tip} onClick={() => change({ part: p.id })}>{p.label}</button>
        ))}
      </div>
      <div className="pf-dim">{part.tip}</div>
      {cannot && <div className={blocked ? 'pf-err' : 'pf-warn'}>{cannot}</div>}
      {error && <div className="pf-err" role="alert">{error}</div>}

      <div className="wm-row">
        {phase === 'off'
          ? <button className="btn" disabled={blocked || !cameraSupported()} onClick={() => startCamera()}>Start camera</button>
          : <button className="btn secondary" onClick={turnOff}>Turn camera off</button>}
        {on && <button className="btn secondary" disabled={busy} title="Face the camera with a relaxed face, standing or sitting straight. Your movement is measured from there." onClick={onNeutral}>Set neutral pose</button>}
        <button className="btn secondary" disabled={!hasCharacter} title="Turn the view to the part of the character you are capturing" onClick={() => framePart(options.part)}>Frame {options.part === 'face' ? 'face' : 'body'}</button>
      </div>
      {!cameraSupported() && <div className="pf-warn">The camera is not available here. Use the desktop app, or open the site over https.</div>}
      {on && <div className={seen.ok ? 'pf-ok' : 'pf-dim'}>{seen.text}{seen.cost > 80 ? ' · slow on this computer: capture fewer parts for smoother motion' : ''}</div>}

      {on && (
        <div className="wm-card">
          <div className="wm-row">
            {busy
              ? <button className="btn" onClick={onStop}>■ {count ? 'Cancel' : 'Stop recording'}</button>
              : <button className="btn" disabled={blocked} onClick={onRecord}>● Record</button>}
          </div>
          <div className="wm-row">
            <label className="pf-dim">Countdown{' '}
              <select value={delay} disabled={busy} onChange={(e) => setDelay(+e.target.value)}>
                {[0, 3, 5, 10].map((s) => <option key={s} value={s}>{s ? `${s} s` : 'None'}</option>)}
              </select>
            </label>
            <label className="pf-dim">Stop{' '}
              <select value={length} disabled={busy} onChange={(e) => setLength(+e.target.value)}>
                <option value={0}>when I press Stop</option>
                {[5, 10, 20, 30, 60].map((s) => <option key={s} value={s}>after {s} s</option>)}
              </select>
            </label>
          </div>
          <label className="pf-check" title="Plays the scene, with its sound, from the start while you perform. Good for adding a face to a body animation, or acting to a voice.">
            <input type="checkbox" checked={overAnimation} disabled={busy} onChange={(e) => setOverAnimation(e.target.checked)} />
            Play the animation while I record
          </label>
        </div>
      )}

      {take && !busy && (
        <div className="wm-card">
          <h3>Take: {take.seconds.toFixed(1)} s</h3>
          <input type="text" value={name} aria-label="Clip name" maxLength={60} onChange={(e) => setName(e.target.value)} />
          <div className="wm-row">
            <button className="btn" onClick={() => save('clip')}>Save as new clip</button>
            <button className="btn secondary" title={`Replaces only what was captured, from ${take.start.toFixed(1)} s on. The rest of the animation stays.`} onClick={() => save('add')}>Add to current animation</button>
            <button className="btn secondary" onClick={() => setTake(null)}>Discard</button>
          </div>
        </div>
      )}
      {note && <div className="pf-ok" role="status">{note}</div>}

      <details className="wm-card">
        <summary>More settings</summary>
        <div className="pf-grid">
          {check('mirror', 'Mirror me', false, 'On: raise your right hand and the character raises the hand on the same side of the screen. Off: it raises its own right hand.')}
          {check('face', 'Facial expression', !can.face)}
          {check('head', 'Head movement', !can.head)}
          {options.part !== 'face' && check('hands', 'Hands and fingers', !can.hands)}
          {options.part === 'full' && check('sideways', 'Follow side steps', false, 'The character moves sideways with you. Moving towards or away from the camera is not followed.')}
        </div>
        <label className="pf-field">Expression strength: {Math.round(options.strength * 100)}%
          <input type="range" min="0.5" max="2" step="0.05" value={options.strength} disabled={busy} onChange={(e) => change({ strength: +e.target.value })} />
        </label>
        <div className="pf-grid">
          <label className="pf-field">Smoothing
            <select value={options.smoothing} disabled={busy} onChange={(e) => change({ smoothing: e.target.value })}>
              <option value="low">Low (quickest)</option>
              <option value="medium">Medium</option>
              <option value="high">High (steadiest)</option>
            </select>
          </label>
          <label className="pf-field">Processor
            <select value={processor} disabled={busy} title="If the character jumps about or nothing is tracked, try the other one" onChange={(e) => { setProcessor(e.target.value); if (phase !== 'off') startCamera(camera, e.target.value) }}>
              <option value="auto">Automatic</option>
              <option value="gpu">Graphics card</option>
              <option value="cpu">Main processor</option>
            </select>
          </label>
          {cameras.length > 1 && (
            <label className="pf-field">Camera
              <select value={camera || cameras[0].id} disabled={busy} onChange={(e) => { setCamera(e.target.value); if (phase !== 'off') startCamera(e.target.value) }}>
                {cameras.map((c) => <option key={c.id} value={c.id}>{c.label}</option>)}
              </select>
            </label>
          )}
        </div>
      </details>
      </div>
      <ResizeHandles layout={layout} />
    </div>
  )
}
