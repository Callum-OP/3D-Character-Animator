import { useStore } from '../store.js'
import { play, stop, selectClip, selectEdit, setLimbsFollowBody } from './animation.js'
import { scrubTimeline } from './scene.js'

// Switch the active character between aiming its limbs at their next key and letting the body carry them along (see
// poseHold.js). The keys are not changed, so it can be switched back and forth. Keeps the time, and keeps playing.
export function setActiveLimbsFollowBody(on) {
  const st = useStore.getState
  const { playback, currentTime, loop, speed, playbackSource, activeClipName } = st()
  st().setLimbsFollowBody(on)
  if (playback !== 'stopped') stop()
  setLimbsFollowBody(st().activeCharacterId, on)
  if (playback === 'stopped') return
  const duration = playbackSource === 'clip' && activeClipName
    ? selectClip(activeClipName, { loop, speed, inPlace: st().removeClipMovement }, st().animData)
    : selectEdit(st().animData, st().animDuration, { loop, speed })
  st().setDuration(duration)
  scrubTimeline(currentTime)
  st().setCurrentTime(currentTime)
  st().setPlayback(playback === 'playing' && play() ? 'playing' : 'paused')
}
