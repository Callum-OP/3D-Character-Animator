import { useStore } from '../store.js'
import {
  playAllCharacters,
  stopAllCharacters,
  pauseAllCharacters,
  resumeAllCharacters,
  scrubAllTimeline,
  getAllTimelineDuration,
  startGlobalClock,
  pauseGlobalClock,
} from './scene.js'
import {
  startObjectAnimation,
  pauseObjectAnimation,
  resumeObjectAnimation,
  isObjectAnimationPaused,
  stopObjectAnimation,
} from './objects.js'

// The "All animation" controls: play, pause, stop and scrub every character and scene item together. The Animate
// panel and the timeline bar under the viewport both run these, so they always behave the same.

// Play everything, or carry on from where Pause all left it. Resolves with a short message for the caller to show.
export function playAll() {
  const store = useStore.getState()
  const reachedFirstClipEnd =
    store.stopAtFirstClipEnd &&
    store.playback === 'paused' &&
    store.globalTime >= getAllTimelineDuration({ stopAtFirstClipEnd: true }) - 1e-3
  if (reachedFirstClipEnd) {
    stopAllCharacters()
    stopObjectAnimation()
  }
  // Paused part-way (via Pause all)? Pick up where everything left off rather than restarting every clip from 0.
  const charactersResumed = !reachedFirstClipEnd && store.playback === 'paused' ? resumeAllCharacters() : 0
  const objectResumed = !reachedFirstClipEnd && isObjectAnimationPaused() ? (resumeObjectAnimation() > 0 ? 1 : 0) : 0
  if (charactersResumed + objectResumed > 0) {
    startGlobalClock(false)
    return 'Resumed all animation.'
  }
  const { started: charactersStarted, minDuration } = playAllCharacters({
    stopAtFirstClipEnd: store.stopAtFirstClipEnd,
  })
  const objectStarted = startObjectAnimation() > 0 ? 1 : 0
  const started = charactersStarted + objectStarted
  if (started > 0) {
    startGlobalClock(true, {
      duration: store.stopAtFirstClipEnd && charactersStarted ? minDuration : undefined,
      stopAtFirstClipEnd: store.stopAtFirstClipEnd,
    })
  }
  return started > 1
    ? `Playing ${started} active animation tracks.`
    : started === 1
      ? 'Playing the current scene animation.'
      : 'Nothing to play — pick a clip or create object motion first.'
}

export function pauseAll() {
  pauseGlobalClock()
  pauseAllCharacters()
  pauseObjectAnimation()
  return 'Paused all animation.'
}

export function stopAll() {
  stopAllCharacters() // also resets the all-animation playhead
  stopObjectAnimation()
}

// Put every character and object at `time` and hold them there.
export function scrubAll(time) {
  scrubAllTimeline(time)
}

// Move the shared playhead by whole frames (negative goes back), staying inside the animation.
export function stepAll(frames, fps, from) {
  const rate = Number(fps) > 0 ? Number(fps) : 24
  const duration = getAllTimelineDuration()
  const frame = Math.round((Number(from) || 0) * rate) + Math.round(frames)
  const time = Math.min(Math.max(frame / rate, 0), duration)
  scrubAllTimeline(time)
  return time
}
