// ---------------------------------------------------------------------------
// Motion Tidy: named presets. Each just fills in pipeline settings — plain
// data, same shape pipeline.js's `runPipeline(clip, skeleton, settings)`
// consumes. Mirrors poseFinder/presets.js's {label, description, settings}
// shape so the panel can reuse the same "choosePreset" pattern.
// ---------------------------------------------------------------------------

export const MOTION_TIDY_PRESETS = {
  mocapCleanup: {
    label: 'Mocap clean-up (general)',
    description: 'Fixes the usual mocap problems: foot slide, jitter, floor penetration and joint over-rotation.',
    settings: {
      cleanup: { enabled: true },
      smoothing: { enabled: true, level: 'medium', velocityAware: true, removePops: true },
      jointLimits: { enabled: true },
      footPlant: { enabled: true, strength: 1 },
      footLevel: { enabled: true, strength: 1 },
      grounding: { enabled: true, mode: 'liftOnly' },
    },
  },
  handKeyedLight: {
    label: 'Hand-keyed clean-up (light touch)',
    description: 'Only pop removal and a gentle floor fix — leaves deliberate hand-keyed poses alone.',
    settings: {
      cleanup: { enabled: true },
      smoothing: { enabled: true, level: 'low', velocityAware: true, removePops: true },
      grounding: { enabled: true, mode: 'liftOnly' },
    },
  },
  walkLoopInPlace: {
    label: 'Walk/jog/run loop (in place)',
    description: 'Cleans up a locomotion clip and turns it into a seamless, in-place loop.',
    settings: {
      cleanup: { enabled: true },
      smoothing: { enabled: true, level: 'low', velocityAware: true },
      footPlant: { enabled: true, strength: 1 },
      footLevel: { enabled: true, strength: 1 },
      grounding: { enabled: true, mode: 'liftOnly' },
      rootMotion: { enabled: true, mode: 'inPlace' },
      // findBest: a walk/jog/run has a clear, repeating stride (and a strong
      // foot-contact signal to confirm it with), so searching for the best
      // one- or two-stride loop inside a longer capture is safe and is the
      // whole point of this preset.
      loop: { enabled: true, findBest: true, method: 'crossfade', mode: 'inPlace', repeat: 1, maxLoopSec: 3 },
    },
  },
  walkLoopWithTravel: {
    label: 'Walk/jog/run with travel',
    description: 'Same clean-up and loop, but keeps (or derives) real forward travel instead of walking on the spot.',
    settings: {
      cleanup: { enabled: true },
      smoothing: { enabled: true, level: 'low', velocityAware: true },
      footPlant: { enabled: true, strength: 1 },
      footLevel: { enabled: true, strength: 1 },
      grounding: { enabled: true, mode: 'liftOnly' },
      rootMotion: { enabled: true, mode: 'addFromFeet', speedMultiplier: 1 },
      loop: { enabled: true, findBest: true, method: 'crossfade', mode: 'perCycleOffset', repeat: 1, maxLoopSec: 3 },
    },
  },
  danceLoop: {
    label: 'Dance loop',
    description: 'Lighter clean-up (keeps expressive, fast moves) and a long-blend loop for freeform motion. Uses the whole clip as the loop — freeform dance rarely has a clean short cycle to search for.',
    settings: {
      cleanup: { enabled: true },
      smoothing: { enabled: true, level: 'low', velocityAware: true },
      jointLimits: { enabled: true },
      grounding: { enabled: true, mode: 'liftOnly' },
      loop: { enabled: true, method: 'crossfade', blendFrames: 18, mode: 'inPlace', repeat: 1 },
    },
  },
  idleLoop: {
    label: 'Idle loop',
    description: 'Minimal clean-up, floor fix, and a short-blend loop for a subtle standing-idle clip.',
    settings: {
      cleanup: { enabled: true },
      smoothing: { enabled: true, level: 'low' },
      grounding: { enabled: true, mode: 'liftOnly' },
      loop: { enabled: true, method: 'crossfade', blendFrames: 8, mode: 'inPlace', repeat: 1 },
    },
  },
  floorOnly: {
    label: 'Floor-only fix',
    description: 'Touches nothing but the floor contact — raises frames that dip below ground, nothing else.',
    settings: {
      cleanup: { enabled: true },
      grounding: { enabled: true, mode: 'liftOnly' },
    },
  },
  poseFix: {
    label: 'Pose fix (single pose)',
    description: 'For a single frame/pose: floor level, foot levelling, and joint limits only.',
    settings: {
      cleanup: { enabled: true },
      jointLimits: { enabled: true },
      footLevel: { enabled: true, strength: 1 },
      grounding: { enabled: true, mode: 'strict' },
    },
  },
  minimal: {
    label: 'Minimal (smoothing + floor only)',
    description: 'The lightest possible pass: de-jitter and a floor fix, nothing that could change the performance.',
    settings: {
      cleanup: { enabled: true },
      smoothing: { enabled: true, level: 'low', velocityAware: true },
      grounding: { enabled: true, mode: 'liftOnly' },
    },
  },
}

export const MOTION_TIDY_PRESET_LIST = Object.entries(MOTION_TIDY_PRESETS).map(([key, p]) => ({ key, ...p }))
