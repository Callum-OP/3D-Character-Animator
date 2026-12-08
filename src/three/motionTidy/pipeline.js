// ---------------------------------------------------------------------------
// Motion Tidy: runs the enabled passes in the documented, fixed order and
// returns { clip, report, warnings }. `clip` is the plain {tracks, root,
// duration} shape clipData.js's writeClipTracks produces (the same shape
// animation.js's clipFromTracks/buildEditClip take) — never a THREE
// AnimationClip directly, so this stays usable off the main thread later.
//
// Order (matches the brief's own section order, with one deliberate swap):
// cleanup, facing, smoothing, joint limits, natural hands, posture,
// exaggerate movement, foot contact detection, root motion, straighten path,
// subtle movement, foot plant, foot level, grounding, avoid clipping -> protected-frame restore ->
// loop construction -> adjustments (mirror, speed, torso/head calm). Root
// motion, straighten path and subtle movement all run before foot
// plant/level/grounding — see the comments at those call sites for why.
// Limb-length safety needs no separate pass: solveTwoBone's analytic reach
// clamp already can't overstretch a limb.
// ---------------------------------------------------------------------------
import { readClipDense, writeClipTracks } from './clipData.js'
import { passCleanup, passFacing, passSmoothing, passJointLimits, passNaturalHands, passPosture, passFootPlant, passFootLevel, passGrounding, passRootMotion, passStraightenPath, passSteadyHead, passSubtleMovement, passExaggerateMovement, passAvoidClipping } from './tidy.js'
import { detectFloorY, detectFootContacts } from './analysis.js'
import { findLoopPoints, closeSeamCrossfade, closeSeamPingPong, normalizeLoopRoot, repeatLoop, removeLoopTravelForBlending, reapplyLoopTravel, detectNaturalPeriodFrames, phaseAverageCycle } from './loop.js'
import { applySpeed, mirrorDense, passTorsoCalm } from './adjust.js'

function cloneDense(dense) {
  const quat = new Map(), pos = new Map()
  for (const [k, v] of dense.quat) quat.set(k, Float32Array.from(v))
  for (const [k, v] of dense.pos) pos.set(k, v ? Float32Array.from(v) : null)
  const root = dense.root ? { pos: Float32Array.from(dense.root.pos), quat: Float32Array.from(dense.root.quat) } : null
  return { fps: dense.fps, count: dense.count, duration: dense.duration, times: Float32Array.from(dense.times), quat, pos, root }
}

// A user's own hand-fixed frame ranges [[start,end], ...] come back exactly
// as they went in, regardless of what any pass did to them — restored from
// a pristine copy taken before any pass ran.
function restoreProtectedFrames(dense, original, ranges) {
  if (!ranges || !ranges.length) return
  for (const [a, b] of ranges) {
    const lo = Math.max(0, a), hi = Math.min(dense.count - 1, b)
    for (let i = lo; i <= hi; i++) {
      for (const [name, arr] of dense.quat) { const src = original.quat.get(name); if (src) arr.set(src.subarray(i * 4, i * 4 + 4), i * 4) }
      for (const [name, arr] of dense.pos) { if (!arr) continue; const src = original.pos.get(name); if (src) arr.set(src.subarray(i * 3, i * 3 + 3), i * 3) }
      if (dense.root && original.root) {
        dense.root.quat.set(original.root.quat.subarray(i * 4, i * 4 + 4), i * 4)
        dense.root.pos.set(original.root.pos.subarray(i * 3, i * 3 + 3), i * 3)
      }
    }
  }
}

export function runPipeline(clip, skeleton, settings = {}) {
  const warnings = []
  const passes = []
  const push = (r) => { if (r) { passes.push(r); if (r.warning) warnings.push(r.warning) } }

  let dense = readClipDense(clip, skeleton, settings.fps || 30)
  const original = cloneDense(dense)

  if (settings.cleanup?.enabled !== false) push(passCleanup(dense, skeleton))
  if (settings.facing?.enabled) push(passFacing(dense, skeleton, settings.facing))
  if (settings.smoothing?.enabled) push(passSmoothing(dense, skeleton, settings.smoothing))
  if (settings.jointLimits?.enabled) push(passJointLimits(dense, skeleton))
  if (settings.naturalHands?.enabled) push(passNaturalHands(dense, skeleton))
  if (settings.posture?.enabled) push(passPosture(dense, skeleton, settings.posture))
  // Exaggeration runs BEFORE foot-contact detection (unlike subtle
  // movement): a bigger stride changes where and when each foot lands, so
  // contacts, "add travel from the feet" and foot planting should all read
  // the exaggerated legs, not the originals — otherwise the derived travel
  // would match the old, shorter stride and the feet would slide.
  if (settings.exaggerateMovement?.enabled) push(passExaggerateMovement(dense, skeleton, settings.exaggerateMovement))

  let contacts = null
  const needsContacts = settings.footPlant?.enabled || settings.footLevel?.enabled || settings.rootMotion?.mode === 'addFromFeet'
  let floorY = null
  if (needsContacts) {
    floorY = detectFloorY(skeleton, dense)
    contacts = detectFootContacts(skeleton, dense, floorY, settings.footContact)
  }
  // Root motion runs BEFORE foot planting on purpose: "add travel from the
  // feet" reads how far each planted foot slides in world space (with no
  // root compensation yet) to work out how far the body should actually
  // move. If foot planting ran first, it would already have cancelled that
  // exact slide — the very signal addFromFeet needs — leaving nothing to
  // derive travel from. Foot planting then runs on top of the now-moving
  // root to make the plant exact, cleaning up whatever small mismatch is
  // left over.
  if (settings.rootMotion?.enabled) push(passRootMotion(dense, skeleton, contacts, settings.rootMotion))
  // Straightening runs before foot planting for the same reason: footPlant's
  // IK re-aims each leg to wherever the hip ends up, so straightening the
  // hip's path here carries the legs along with it automatically.
  if (settings.straightenPath?.enabled) push(passStraightenPath(dense, skeleton, settings.straightenPath))
  // Subtle movement (upper/lower body damping) also runs before foot
  // planting, for the same reason straightening does: a damped leg needs
  // foot planting to run afterward so its new, calmer pose is what gets
  // held still, not what gets fought against.
  if (settings.subtleMovement?.enabled) push(passSubtleMovement(dense, skeleton, settings.subtleMovement))
  // After straightening, so the head looks along the new straight heading.
  if (settings.steadyHead?.enabled) push(passSteadyHead(dense, skeleton, settings.steadyHead))
  if (settings.footPlant?.enabled) push(passFootPlant(skeleton, dense, contacts, settings.footPlant))
  if (settings.footLevel?.enabled) push(passFootLevel(skeleton, dense, contacts, settings.footLevel))
  if (settings.grounding?.enabled) push(passGrounding(dense, skeleton, { floorY, ...settings.grounding }))
  if (settings.avoidClipping?.enabled) push(passAvoidClipping(skeleton, dense, settings.avoidClipping))

  if (settings.protectFrames?.length) restoreProtectedFrames(dense, original, settings.protectFrames)

  if (settings.loop?.enabled) {
    let { start, end } = settings.loop
    if (start == null || end == null) {
      if (settings.loop.findBest) {
        // Opt-in: search for the best internal loop point. For a clip with
        // lots of repeated small gestures (dance, idle fidgeting) this can
        // easily latch onto two coincidentally-similar poses a handful of
        // frames apart and call THAT the loop — technically the lowest pose
        // distance, but not what "make my clip loop" means to anyone. So
        // the default below (the whole clip) is what runs unless the user
        // explicitly asks for a search.
        const candidates = findLoopPoints(skeleton, dense, contacts, settings.loop)
        if (candidates[0]) { start = candidates[0].start; end = candidates[0].end }
      } else {
        start = 0
        end = dense.count - 1 // drop the duplicate-ish final frame, same convention repeatLoop uses
      }
    }
    if (start != null && end != null) {
      const wantsTravel = settings.loop.mode === 'perCycleOffset'
      let travelTrend = null

      if (settings.loop.method === 'phaseAverage') {
        // Builds one clean cycle out of every real repeat already in the
        // clip (e.g. a jog clip whose first few strides already loop
        // reasonably on their own) instead of only blending the two
        // endpoints together — smoother for a clip with several natural
        // repeats, at the cost of shrinking the loop to one cycle's length.
        const periodFrames = settings.loop.periodFrames || detectNaturalPeriodFrames(skeleton, dense, start, end, settings.loop)
        const averaged = phaseAverageCycle(skeleton, dense, start, end, periodFrames)
        if (averaged) {
          dense = averaged.loop
          if (wantsTravel) travelTrend = averaged.travelTrend
          const blend = Math.max(1, Math.min(settings.loop.blendFrames ?? 6, Math.floor(dense.count / 2) - 1))
          dense = closeSeamCrossfade(skeleton, dense, 0, dense.count, blend)
        } else {
          warnings.push("Couldn't find two full repeats to average in this range — used a plain crossfade across the whole range instead.")
          if (wantsTravel) travelTrend = removeLoopTravelForBlending(dense, skeleton, start, end)
          dense = closeSeamCrossfade(skeleton, dense, start, end, settings.loop.blendFrames ?? Math.round(dense.fps * 0.4))
        }
      } else if (settings.loop.method === 'pingpong') {
        dense = closeSeamPingPong(skeleton, dense, start, end)
      } else {
        // Seam-closing blends the tail's root position toward the head's —
        // right for an in-place loop, wrong for a traveling one (it would
        // compress the real travel back toward zero). For perCycleOffset,
        // flatten that travel out of the ORIGINAL data first so the blend
        // only ever sees an already-periodic position, then add the true
        // per-cycle displacement back once, across the new loop's length.
        if (wantsTravel) travelTrend = removeLoopTravelForBlending(dense, skeleton, start, end)
        dense = closeSeamCrossfade(skeleton, dense, start, end, settings.loop.blendFrames ?? Math.round(dense.fps * 0.4))
      }

      const rootReport = normalizeLoopRoot(dense, skeleton, settings.loop)
      if (travelTrend) {
        reapplyLoopTravel(dense, skeleton, travelTrend)
        rootReport.perCycleDistance = Math.hypot(travelTrend.dx, travelTrend.dz)
      }
      push(rootReport)
      if (settings.loop.repeat > 1) dense = repeatLoop(skeleton, dense, settings.loop.repeat)
    } else {
      warnings.push('No usable loop point was found in this clip.')
    }
  }

  if (settings.mirror?.enabled) { dense = mirrorDense(skeleton, dense); push({ pass: 'mirror', changed: true }) }
  if (settings.speed?.enabled) { const r = applySpeed(dense, skeleton, settings.speed); dense = r.dense; push(r.report) }
  if (settings.torsoCalm?.enabled) push(passTorsoCalm(dense, skeleton, settings.torsoCalm))

  return { clip: writeClipTracks(dense, skeleton), report: { passes }, warnings }
}
