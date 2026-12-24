import { useStore } from '../store.js'
import { getAudioBuffer } from './audioTrack.js'

// ---------------------------------------------------------------------------
// The sound track for a recorded video. It is mixed and encoded from the file BEFORE the shot is filmed, not captured
// as it plays, so a frame dropped while filming never leaves a gap in the sound.
// ---------------------------------------------------------------------------

const RATE = 48000
const CHANNELS = 2
const BLOCK = 4800

// encoder codec → what each muxer calls it, in order of preference
const CODECS = {
  mp4: [['mp4a.40.2', 'aac'], ['opus', 'opus']],
  webm: [['opus', 'A_OPUS']],
}

// Will any of the track be heard in a shot of this length?
export function audioInShot(track, duration) {
  return !!track && !track.muted && track.volume > 0 && track.start < duration
}

async function findConfig(container, Encoder) {
  for (const [codec, muxerCodec] of CODECS[container] || []) {
    const config = { codec, sampleRate: RATE, numberOfChannels: CHANNELS, bitrate: 160000 }
    try {
      if ((await Encoder.isConfigSupported(config)).supported) return { config, muxerCodec }
    } catch {
      // not this one
    }
  }
  return null
}

// { muxer: { codec, numberOfChannels, sampleRate }, chunks: [{ chunk, meta }] }, or null when nothing would be heard.
// Throws when there is sound but this browser cannot encode it.
export async function encodeShotAudio(container, { duration, speed = 1 }) {
  const track = useStore.getState().audioTrack
  if (!audioInShot(track, duration)) return null
  const Encoder = globalThis.AudioEncoder
  const found = Encoder && globalThis.AudioData ? await findConfig(container, Encoder) : null
  if (!found) throw new Error('This browser cannot encode sound for a video.')

  const buffer = await getAudioBuffer(track)
  const mix = new OfflineAudioContext(CHANNELS, Math.ceil((duration / speed) * RATE), RATE)
  const source = mix.createBufferSource()
  source.buffer = buffer
  source.playbackRate.value = speed
  const gain = mix.createGain()
  gain.gain.value = track.volume
  source.connect(gain).connect(mix.destination)
  source.start(track.start / speed)
  const mixed = await mix.startRendering()

  const chunks = []
  let error = null
  const encoder = new Encoder({
    output: (chunk, meta) => chunks.push({ chunk, meta }),
    error: (e) => { error = error || e },
  })
  encoder.configure(found.config)
  try {
    const planes = Array.from({ length: CHANNELS }, (_, c) => mixed.getChannelData(c))
    for (let at = 0; at < mixed.length && !error; at += BLOCK) {
      const frames = Math.min(BLOCK, mixed.length - at)
      const data = new Float32Array(frames * CHANNELS)
      planes.forEach((plane, c) => data.set(plane.subarray(at, at + frames), c * frames))
      const block = new AudioData({
        format: 'f32-planar',
        sampleRate: RATE,
        numberOfFrames: frames,
        numberOfChannels: CHANNELS,
        timestamp: Math.round((at / RATE) * 1e6),
        data,
      })
      encoder.encode(block)
      block.close()
      while (encoder.encodeQueueSize > 40 && !error) await new Promise((resolve) => setTimeout(resolve, 1))
    }
    if (!error) await encoder.flush()
  } finally {
    if (encoder.state !== 'closed') encoder.close()
  }
  if (error) throw error
  if (!chunks.length) throw new Error('The sound could not be encoded.')
  return { muxer: { codec: found.muxerCodec, numberOfChannels: CHANNELS, sampleRate: RATE }, chunks }
}
