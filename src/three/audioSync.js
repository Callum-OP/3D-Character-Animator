import { useStore } from '../store.js'
import { isGlobalClockRunning } from './scene.js'
import { followTransport } from './audioPlayback.js'

// Keeps the sound track with whichever playhead is running: Play all / Preview / Record have the shared one, a single
// character or object played from its own panel has its own (the same choice the timeline bar makes).
export function transportOf(s, globalRunning) {
  const playing = s.playback === 'playing' || !!s.objectAnimPlaying
  const time = globalRunning ? s.globalTime : s.playback === 'playing' ? s.currentTime : s.objectAnimTime
  return { playing, time: Number(time) || 0, speed: Number(s.speed) || 1 }
}

const WATCHED = ['audioTrack', 'playback', 'objectAnimPlaying', 'globalTime', 'currentTime', 'objectAnimTime', 'speed']

useStore.subscribe((s, prev) => {
  if (!s.audioTrack && !prev.audioTrack) return
  if (WATCHED.every((key) => s[key] === prev[key])) return
  followTransport(s.audioTrack, transportOf(s, isGlobalClockRunning()))
})
