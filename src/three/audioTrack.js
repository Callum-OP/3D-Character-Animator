import { useStore } from '../store.js'
import { pushSceneHistory } from './sceneHistory.js'

// ---------------------------------------------------------------------------
// The scene's sound track: one audio file, placed on the "All animation" timeline.
//
// store.audioTrack = { file (Blob), name, duration, start, volume, muted } or null. The file itself is kept (it is
// what a project saves); the decoded samples are only a cache, made when first needed.
// audioPlayback.js plays it, audioExport.js puts it in videos, lipSync.js listens to it.
// ---------------------------------------------------------------------------

export const AUDIO_ACCEPT = '.wav,.mp3,.ogg,.oga,.opus,.m4a,.aac,.flac,audio/*'
export const MAX_AUDIO_SECONDS = 600 // decoded sound is large: about 23 MB a minute in stereo
const MAX_AUDIO_BYTES = 200 * 1024 * 1024
const DECODE_RATE = 48000

let decoded = { file: null, promise: null, buffer: null }

export function isAudioFile(file) {
  return !!file && (/^audio\//.test(file.type || '') || /\.(wav|mp3|ogg|oga|opus|m4a|aac|flac)$/i.test(file.name || ''))
}

async function decodeFile(file) {
  const Offline = globalThis.OfflineAudioContext
  if (!Offline) throw new Error('This browser cannot read audio files.')
  // An offline context decodes without needing a click first, so a project can restore its sound as it opens.
  return new Offline(1, 1, DECODE_RATE).decodeAudioData(await file.arrayBuffer())
}

function decode(file) {
  if (decoded.file === file) return decoded.promise
  const entry = { file, buffer: null, promise: null }
  entry.promise = decodeFile(file).then(
    (buffer) => (entry.buffer = buffer),
    (err) => {
      if (decoded === entry) decoded = { file: null, promise: null, buffer: null } // let it be tried again
      throw err
    },
  )
  decoded = entry
  return entry.promise
}

export function getAudioBuffer(track = useStore.getState().audioTrack) {
  if (!track) return Promise.reject(new Error('Import a sound first.'))
  return decode(track.file)
}

// The decoded sound if it is ready now, else null (and it starts getting ready).
export function peekAudioBuffer(track = useStore.getState().audioTrack) {
  if (!track) return null
  if (decoded.file === track.file && decoded.buffer) return decoded.buffer
  decode(track.file).catch(() => {})
  return null
}

function setTrack(audioTrack) {
  useStore.setState({ audioTrack })
  if (!audioTrack) decoded = { file: null, promise: null, buffer: null } // free the samples
}

function changeTrack(next) {
  const before = useStore.getState().audioTrack
  setTrack(next)
  pushSceneHistory(() => setTrack(before), () => setTrack(next))
}

export async function importAudioFile(file) {
  if (!isAudioFile(file)) throw new Error('Choose an audio file: WAV, MP3, OGG, M4A or FLAC.')
  if (file.size > MAX_AUDIO_BYTES) throw new Error('This audio file is too large (over 200 MB).')
  const previous = decoded
  let buffer
  try {
    buffer = await decode(file)
  } catch {
    if (!decoded.file) decoded = previous
    throw new Error(`“${file.name}” could not be read. It may be damaged, or in a format this browser cannot play.`)
  }
  if (buffer.duration > MAX_AUDIO_SECONDS) {
    decoded = previous
    throw new Error(`This sound is ${Math.ceil(buffer.duration / 60)} minutes long. The most is ${MAX_AUDIO_SECONDS / 60} minutes.`)
  }
  const old = useStore.getState().audioTrack
  changeTrack({ file, name: file.name, duration: buffer.duration, start: 0, volume: old?.volume ?? 1, muted: false })
  return useStore.getState().audioTrack
}

export function removeAudioTrack() {
  if (useStore.getState().audioTrack) changeTrack(null)
}

export function updateAudioTrack(patch) {
  const track = useStore.getState().audioTrack
  if (!track) return
  const next = { ...track, ...patch }
  next.start = Math.max(0, Number(next.start) || 0)
  next.volume = Math.max(0, Math.min(1, Number(next.volume) || 0))
  useStore.setState({ audioTrack: next })
}

// ---- Projects ----
export function audioTrackForSave() {
  const t = useStore.getState().audioTrack
  return t ? { blob: t.file, name: t.name, duration: t.duration, start: t.start, volume: t.volume, muted: t.muted } : null
}

export function restoreAudioTrack(saved) {
  if (!saved?.blob) {
    setTrack(null)
    return
  }
  setTrack({
    file: saved.blob,
    name: saved.name || 'Sound',
    duration: Number(saved.duration) || 0,
    start: Math.max(0, Number(saved.start) || 0),
    volume: Number.isFinite(saved.volume) ? saved.volume : 1,
    muted: !!saved.muted,
  })
}

// ---- Waveform ----
const peaksOf = new WeakMap()
// Loudest sample in each of `count` equal slices, 0..1 against the loudest in the file.
export function wavePeaks(buffer, count = 1200) {
  const known = peaksOf.get(buffer)
  if (known) return known
  const peaks = new Float32Array(count)
  for (let c = 0; c < buffer.numberOfChannels; c++) {
    const data = buffer.getChannelData(c)
    const size = data.length / count
    for (let i = 0; i < count; i++) {
      const to = Math.min(data.length, Math.ceil((i + 1) * size))
      for (let j = Math.floor(i * size); j < to; j++) {
        const v = Math.abs(data[j])
        if (v > peaks[i]) peaks[i] = v
      }
    }
  }
  const top = peaks.reduce((m, v) => Math.max(m, v), 0)
  if (top > 0) for (let i = 0; i < count; i++) peaks[i] /= top
  peaksOf.set(buffer, peaks)
  return peaks
}
