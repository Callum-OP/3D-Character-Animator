import { useStore } from '../store.js'
import { play, stop, selectClip, setClipInPlacePreference } from './animation.js'
import { scrubTimeline } from './scene.js'
import { markProjectChanged } from './projectDirty.js'

// Play the active clip with or without its built-in travel through the scene (the "remove built-in movement" setting).
// The clip itself is never changed, so this can be switched back and forth. The Animate panel's checkbox and the Pose
// Library's "Keep movement" toggle both go through here. Keeps the time, and keeps playing if it was playing.
export function setClipMovementRemoved(on) {
  const st = useStore.getState
  const wasPlaying = st().playback === 'playing'
  const time = st().currentTime
  st().setRemoveClipMovement(on)
  const name = st().activeClipName
  if (name && setClipInPlacePreference(name, on)) markProjectChanged() // remembered with the clip
  if (st().playbackSource !== 'clip' || !name) return
  stop()
  st().setPlayback('stopped')
  const duration = selectClip(name, { loop: st().loop, speed: st().speed, inPlace: on }, st().animData)
  st().setDuration(duration)
  scrubTimeline(time)
  st().setCurrentTime(time)
  if (wasPlaying && play()) st().setPlayback('playing')
  else st().setPlayback('paused')
}
