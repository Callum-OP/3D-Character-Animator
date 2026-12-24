import { peekAudioBuffer } from './audioTrack.js'

// ---------------------------------------------------------------------------
// Plays the sound track in step with the animation.
//
// The animation's own clock leads: followTransport() is told where the playhead is whenever it moves, and the sound
// is only restarted when it has drifted noticeably (a slow frame, a jump, the loop going round), because every
// restart is a tiny gap. If the playhead stops being reported at all (a hidden tab draws nothing), the sound stops.
// ---------------------------------------------------------------------------

const MAX_DRIFT = 0.1 // seconds
const STALL_MS = 500

let ctx = null
let gain = null
let node = null // { source, startedAt (context time), offset (seconds into the sound), rate, listening }
let lastReport = 0
let watchdog = null
let onListenEnd = null

function context() {
  if (!ctx) {
    const Ctx = globalThis.AudioContext || globalThis.webkitAudioContext
    if (!Ctx) return null
    ctx = new Ctx()
    gain = ctx.createGain()
    gain.connect(ctx.destination)
  }
  return ctx
}

function stopNode() {
  clearInterval(watchdog)
  watchdog = null
  if (!node) return
  const { source, listening } = node
  node = null
  source.onended = null
  try {
    source.stop()
  } catch {
    // had already ended
  }
  source.disconnect()
  if (listening) {
    const done = onListenEnd
    onListenEnd = null
    done?.()
  }
}

function startNode(buffer, offset, rate, volume, listening = false) {
  stopNode()
  const source = ctx.createBufferSource()
  source.buffer = buffer
  source.playbackRate.value = rate
  source.connect(gain)
  gain.gain.value = volume
  source.start(0, offset)
  node = { source, startedAt: ctx.currentTime, offset, rate, buffer, listening }
  const own = node
  source.onended = () => { if (node === own) stopNode() }
}

// Where the playhead is: { playing, time, speed } with the current track (null = no sound).
export function followTransport(track, { playing, time, speed }) {
  if (!playing || !track || track.muted) {
    if (node && (!node.listening || !track)) stopNode()
    return
  }
  const buffer = peekAudioBuffer(track)
  const at = time - track.start
  // Opened as soon as anything plays, so the sound device is ready by the time the playhead reaches the sound.
  const ready = !!context()
  if (ready && ctx.state !== 'running') ctx.resume?.().catch(() => {}) // held back until a click; pressing Play is one
  if (!ready || !buffer || at < 0 || at >= buffer.duration) {
    stopNode()
    return
  }
  // The first time, the device takes a moment to open and its clock stands at 0: a sound started then would be late.
  if (ctx.state !== 'running' || !(ctx.currentTime > 0)) return
  lastReport = performance.now()
  if (node && !node.listening && node.rate === speed && node.buffer === buffer) {
    const heard = node.offset + (ctx.currentTime - node.startedAt) * node.rate
    if (Math.abs(heard - at) <= MAX_DRIFT) {
      gain.gain.value = track.volume
      return
    }
  }
  startNode(buffer, at, speed, track.volume)
  watchdog = setInterval(() => { if (performance.now() - lastReport > STALL_MS) stopNode() }, 250)
}

// Hear the sound on its own, from its beginning. `onEnd` runs when it finishes or something else stops it.
export async function listenToTrack(track, buffer, onEnd) {
  if (!context()) throw new Error('This browser cannot play sound.')
  await ctx.resume?.()
  startNode(buffer, 0, 1, track.volume, true)
  onListenEnd = onEnd
}

export function stopListening() {
  if (node?.listening) stopNode()
}

export function setListenVolume(volume) {
  if (gain) gain.gain.value = volume
}

// What is being played, as a live stream for MediaRecorder: { track, stop }, or null.
export function liveAudioStream() {
  if (!context() || !ctx.createMediaStreamDestination) return null
  const out = ctx.createMediaStreamDestination()
  gain.connect(out)
  return {
    track: out.stream.getAudioTracks()[0],
    stop: () => {
      gain.disconnect(out)
      out.stream.getTracks().forEach((t) => t.stop())
    },
  }
}
