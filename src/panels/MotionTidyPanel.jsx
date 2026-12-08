import { useEffect, useMemo, useState } from 'react'
import './MotionTidy.css'
import { useStore } from '../store.js'
import { confirmDialog } from '../dialogs.js'
import { getCurrentModel } from '../three/scene.js'
import { findClip, buildEditClip, addGeneratedClip, renameClip, removeClip, selectClip } from '../three/animation.js'
import { adoptClipKeys } from '../three/clipSwitch.js'
import { buildSkeleton } from '../three/motionTidy/skeleton.js'
import { runPipeline } from '../three/motionTidy/pipeline.js'
import { MOTION_TIDY_PRESET_LIST, MOTION_TIDY_PRESETS } from '../three/motionTidy/presets.js'
import EditableValue from './EditableValue.jsx'
import { useFloatingPanel } from './useFloatingPanel.js'
import { FloatingFrame, PanelLayoutTools } from './PanelLayout.jsx'
import CloseIcon from './CloseIcon.jsx'

// Bumped from v1: that version's default for loop.maxLoopSec was a flat 4
// seconds, which silently capped the loop search on anything longer and cut
// most of it away. Bumping the key means anyone who already has the old,
// bad default cached in their browser gets the fixed default instead of it
// carrying forward forever.
const STORAGE_KEY = 'motionTidySettings.v2'
const NO_NAMES = []

// One settings object (not Pose Finder's flat per-field useState) because
// Motion Tidy's options are inherently nested per pass — this mirrors the
// exact shape pipeline.js's runPipeline(clip, skeleton, settings) consumes,
// so presets, reset-section and save/restore are all plain object ops.
function defaultSettings() {
  return {
    fps: 30,
    cleanup: { enabled: true },
    facing: { enabled: false, mode: 'keep' },
    smoothing: { enabled: false, level: 'off', velocityAware: true, removePops: true },
    jointLimits: { enabled: false },
    naturalHands: { enabled: false },
    posture: { enabled: false, uprightPct: 0 },
    footPlant: { enabled: false, strength: 1 },
    footLevel: { enabled: false, strength: 1 },
    // parts: 'feet' grounds by the feet/toes; 'body' by whichever part is
    // lowest on each frame (knee, hips, back...). smoothness (strict only)
    // blurs the per-frame correction so the body glides instead of hopping.
    grounding: { enabled: false, mode: 'off', parts: 'feet', smoothness: 0 },
    avoidClipping: { enabled: false, strength: 1, radiusFactor: 0.4 },
    // slowDown: with 'addFromFeet', ease the travel to a stop after the last
    // stride (and soften sudden drops between strides) instead of gliding
    // on at full speed. On by default.
    rootMotion: { enabled: false, mode: 'keep', speedMultiplier: 1, slowDown: true, slowDownSec: 0.35 },
    // direction: 'rest' faces/travels along the rig's own rest-pose (T-pose) forward; 'start' keeps the way the clip starts out.
    straightenPath: { enabled: false, strength: 1, direction: 'rest' },
    steadyHead: { enabled: false, strength: 0.6 },
    subtleMovement: { enabled: false, upperPct: 0, lowerPct: 0 },
    exaggerateMovement: { enabled: false, upperPct: 0, lowerPct: 0, snap: true },
    // findBest: false means "use the whole clip" (pipeline.js) — the safe
    // default for "make my already-complete clip loop". Turning it on
    // searches for the best internal loop point instead, for turning a
    // longer, non-looping capture into a tight loop; it can still land on a
    // short coincidentally-similar pair of poses in repetitive motion
    // (dance, idle fidgeting), which is why minLoopSec defaults well above
    // "practically instant" rather than to something tiny.
    // maxLoopSec: null = no cap, consider up to the whole clip — a fixed
    // number here would silently truncate any longer clip to that length.
    loop: { enabled: false, findBest: false, method: 'crossfade', blendFrames: 12, mode: 'inPlace', repeat: 1, minLoopSec: 1, maxLoopSec: null },
    mirror: { enabled: false },
    speed: { enabled: false, multiplier: 1, armLegSeparate: false, armMultiplier: 1 },
    torsoCalm: { enabled: false, spineLeanPct: 0, spineTwistPct: 0, headTiltPct: 0, headTurnPct: 0 },
  }
}

// One level deep: a saved/preset object that only overrides e.g.
// `loop.enabled` must not wipe out `loop`'s other fields back to undefined
// (a plain top-level spread would, since `incoming.loop` replaces
// `base.loop` wholesale) — that's exactly what let a stale cached
// `maxLoopSec` survive a default-value fix, and would silently bite the
// same way for any other field a preset doesn't mention.
function mergeSettings(base, incoming) {
  const out = { ...base }
  for (const key of Object.keys(incoming || {})) {
    const value = incoming[key]
    out[key] = value && typeof value === 'object' && !Array.isArray(value) ? { ...base[key], ...value } : value
  }
  return out
}

// Settings persist per browser session (no per-project precedent to follow
// here — Pose Finder's own settings reset every time it's reopened).
function loadSettings() {
  try {
    const raw = typeof localStorage !== 'undefined' ? localStorage.getItem(STORAGE_KEY) : null
    if (!raw) return defaultSettings()
    return mergeSettings(defaultSettings(), JSON.parse(raw))
  } catch {
    return defaultSettings()
  }
}

const ORDER_STEPS = [
  'Clean-up: fix sign-discontinuous rotations',
  'Facing: optionally turn the whole clip to face forward, along travel, or straighten drift',
  'Smoothing + pop removal',
  'Joint limits (elbows, knees, fingers — natural ranges, no hyperextension)',
  'Posture: optional upright correction on the spine',
  'Exaggerate movement: wider, snappier upper and/or lower body (before foot contacts are read)',
  'Foot contact detection (used by the two passes below)',
  'Foot planting: anti-slide while a foot is down',
  'Foot levelling: keep the sole flat while planted',
  'Floor and grounding',
  'Root motion: keep, in place, or add travel from the feet (easing to a stop after the last stride)',
  'Subtle movement: slower upper and/or lower body',
  '— then, if enabled — Loop construction (find/close the seam, make the root periodic, repeat)',
  '— then, if enabled — Adjustments: mirror, speed, torso/head calming',
]

export default function MotionTidyPanel({ onClose }) {
  const layout = useFloatingPanel('motionTidy', { minWidth: 420, minHeight: 300 })
  const modelInfo = useStore((s) => s.modelInfo)
  const importedClipNames = useStore((s) => s.importedClipNames)
  const activeClipName = useStore((s) => s.activeClipName)
  const playbackSource = useStore((s) => s.playbackSource)
  const hasCharacter = !!modelInfo

  const clipNames = useMemo(() => [...(modelInfo?.clipNames || NO_NAMES), ...importedClipNames], [modelInfo, importedClipNames])
  const [sourceName, setSourceName] = useState(null)
  const [presetKey, setPresetKey] = useState('')
  const [settings, setSettings] = useState(loadSettings)
  const [outputName, setOutputName] = useState('')
  const [replaceOriginal, setReplaceOriginal] = useState(false)

  const [running, setRunning] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [result, setResult] = useState(null) // { clip, report, warnings }

  const sourceIsBaked = !!sourceName && !!modelInfo?.clipNames?.includes(sourceName)

  // Defaults to whichever clip is already selected/playing for this
  // character — the common case is "I'm looking at a clip, go tidy it."
  useEffect(() => {
    if (sourceName || clipNames.length === 0) return
    const preferred = playbackSource === 'clip' && activeClipName && clipNames.includes(activeClipName) ? activeClipName : clipNames[0]
    setSourceName(preferred)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [clipNames])
  useEffect(() => { if (sourceName) setOutputName(`${sourceName}_tidy`) }, [sourceName])
  useEffect(() => { if (sourceIsBaked) setReplaceOriginal(false) }, [sourceIsBaked])
  useEffect(() => {
    try { if (typeof localStorage !== 'undefined') localStorage.setItem(STORAGE_KEY, JSON.stringify(settings)) } catch { /* best-effort */ }
  }, [settings])
  useEffect(() => {
    const onKey = (e) => {
      if (e.key === 'Escape' && !running) onClose()
      if (e.key === 'Enter' && !running && e.target?.tagName !== 'SELECT') onRun() // eslint-disable-line no-use-before-define
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [running, onClose, sourceName, settings])

  function patch(section, fields) {
    setSettings((s) => ({ ...s, [section]: { ...s[section], ...fields } }))
  }
  // "Add movement" is sugar over three Advanced settings rather than its own
  // separate state: foot planting (hold each foot still while it's down),
  // foot levelling, and root motion's "add travel from the feet" (derive how
  // far the body should move from how far the planted foot would otherwise
  // slide). Its checked state is read back FROM those settings — not a
  // parallel flag — so it always reflects what will actually run, even if
  // the user tweaks the same fields directly in Advanced afterwards.
  const addMovementOn = settings.rootMotion.enabled && settings.rootMotion.mode === 'addFromFeet'
  // "Remove movement" is the opposite: just root motion's "in place" mode
  // (drop horizontal travel, keep vertical bob), on its own — it doesn't
  // need foot planting/levelling to make sense.
  const removeMovementOn = settings.rootMotion.enabled && settings.rootMotion.mode === 'inPlace'
  function toggleAddMovement(on) {
    if (on) {
      patch('footPlant', { enabled: true })
      patch('footLevel', { enabled: true })
      patch('rootMotion', { enabled: true, mode: 'addFromFeet' })
      // The loop's own "in place" root mode would otherwise cancel the
      // travel this just added (it zeroes net drift across the loop, which
      // is right for a loop that should NOT travel, but wrong here) — if
      // the loop is on and still at that default, switch it to "keep
      // travel as a per-cycle offset" so the two settings agree.
      if (settings.loop.enabled && settings.loop.mode === 'inPlace') patch('loop', { mode: 'perCycleOffset' })
    } else {
      patch('footPlant', { enabled: false })
      patch('footLevel', { enabled: false })
      patch('rootMotion', { enabled: false, mode: 'keep' })
    }
  }
  // "Keep every pose on the ground" is sugar over Advanced grounding: strict
  // mode (every frame), grounded by whichever body part is lowest, with a
  // smoothness amount so it doesn't hop. Read back from the settings like
  // Add movement is.
  const groundPosesOn = settings.grounding.enabled && settings.grounding.mode === 'strict' && settings.grounding.parts === 'body'
  function toggleGroundPoses(on) {
    patch('grounding', on
      ? { enabled: true, mode: 'strict', parts: 'body', smoothness: settings.grounding.smoothness || 0.5 }
      : { enabled: false, mode: 'off', parts: 'feet' })
  }
  function toggleRemoveMovement(on) {
    patch('rootMotion', on ? { enabled: true, mode: 'inPlace' } : { enabled: false, mode: 'keep' })
  }
  function toggleLoop(on) {
    const fields = { enabled: on }
    // Same agreement, the other direction: turning the loop on while "Add
    // movement" is already active shouldn't silently flatten the travel it
    // adds back to a standstill.
    if (on && addMovementOn && settings.loop.mode === 'inPlace') fields.mode = 'perCycleOffset'
    patch('loop', fields)
  }
  function resetSection(section) {
    setSettings((s) => ({ ...s, [section]: defaultSettings()[section] }))
  }
  function choosePreset(key) {
    setPresetKey(key)
    if (!key) return
    setSettings((s) => mergeSettings({ ...defaultSettings(), fps: s.fps }, MOTION_TIDY_PRESETS[key].settings))
  }

  async function onRun() {
    setError(''); setNotice(''); setResult(null)
    if (!sourceName) { setError('Choose a source clip first.'); return }
    setRunning(true)
    try {
      const model = getCurrentModel()
      if (!model || !model.bones?.length) throw new Error('Load a character first.')
      const clip = findClip(sourceName)
      if (!clip) throw new Error(`Could not find the clip "${sourceName}".`)
      const skeleton = buildSkeleton(model.bones, { loadRest: model.__animRest })
      // No dedicated worker yet (see README) — this at least yields once so
      // the Run click itself paints before the pipeline runs synchronously.
      await new Promise((resolve) => setTimeout(resolve, 0))
      const out = runPipeline(clip, skeleton, settings)
      if (skeleton.warnings.length) out.warnings = [...skeleton.warnings, ...out.warnings]
      setResult(out)
    } catch (err) {
      setError(err.message || String(err))
    } finally {
      setRunning(false)
    }
  }

  // Select + activate a saved clip exactly the way the Animate panel's own
  // "arm a clip" flow does (trim/mirror/etc.) — this is also Motion Tidy's
  // whole "preview": since Save never touches the source clip unless the
  // user explicitly confirms Replace, simply making the result the active,
  // playable clip is a safe, simple stand-in for a dedicated preview UI.
  // Deliberately NOT using getClipInPlacePreference/the global
  // removeClipMovement flag here (unlike the Animate panel's own "arm a
  // clip" flow): that flag is a leftover runtime "strip travel at playback
  // time" layer meant for a plain mocap import that hasn't had its root
  // motion decided yet. A Motion Tidy result HAS already decided — its
  // baked root track already is whatever the Add/Remove movement settings
  // produced — so playing it through that extra layer too would silently
  // re-strip travel we just added, and would do so based on a GLOBAL flag
  // that could still be left over "true" from an unrelated clip earlier in
  // the session. Always play the clip's own data as saved.
  function activateClip(name) {
    const store = useStore.getState()
    store.setPlaybackSource('clip')
    store.setActiveClipName(name)
    adoptClipKeys(name)
    store.setRemoveClipMovement(false)
    const newDuration = selectClip(name, { loop: store.loop, speed: store.speed, inPlace: false }, store.animData)
    store.setDuration(newDuration)
    store.setCurrentTime(0)
    store.setPlayback('paused')
  }

  function onSave() {
    if (!result) return
    setError(''); setNotice('')
    try {
      const { tracks, root, duration } = result.clip
      const clip = buildEditClip(tracks, duration, {}, root)
      clip.name = outputName || `${sourceName}_tidy`
      const finalName = addGeneratedClip(clip)
      if (!finalName) throw new Error('Could not save the result — load a character first.')
      const store = useStore.getState()
      store.addImportedClipName(finalName) // shows up in the Animate panel's clip list immediately

      if (replaceOriginal) {
        if (!confirmDialog(`Replace "${sourceName}" with this result? This cannot be undone.`)) {
          activateClip(finalName)
          setNotice(`Saved as a new clip: "${finalName}" (replace was cancelled).`)
          setSourceName(finalName)
          return
        }
        removeClip(sourceName)
        store.removeImportedClipName(sourceName)
        const renamed = renameClip(finalName, sourceName) || sourceName
        store.renameImportedClipName(finalName, renamed)
        activateClip(renamed)
        setNotice(`Replaced "${sourceName}" with the tidied result.`)
        setSourceName(renamed)
      } else {
        activateClip(finalName)
        setNotice(`Saved as "${finalName}" and selected it — play/scrub it from the Animate panel like any other clip. The source clip was not changed.`)
        setSourceName(finalName)
      }
    } catch (err) {
      setError(err.message || String(err))
    }
  }

  const PASS_LABELS = {
    cleanup: (p) => p.flips ? `Fixed ${p.flips} rotation discontinuit${p.flips === 1 ? 'y' : 'ies'}.` : null,
    facing: (p) => p.changed ? `Facing adjusted (${p.mode}).` : null,
    smoothing: (p) => (p.popsFixed || p.bonesSmoothed) ? `Smoothing: removed ${p.popsFixed} glitch${p.popsFixed === 1 ? '' : 'es'}, smoothed ${p.bonesSmoothed} bone track${p.bonesSmoothed === 1 ? '' : 's'}.` : null,
    jointLimits: (p) => p.changed ? `Joint limits: adjusted ${p.framesClamped} frame-bone combination${p.framesClamped === 1 ? '' : 's'} back into range.` : null,
    naturalHands: (p) => p.changed ? `Natural hand poses: adjusted ${p.framesClamped} finger-frame combination${p.framesClamped === 1 ? '' : 's'}.` : null,
    posture: (p) => p.changed ? 'Posture straightened.' : null,
    footPlant: (p) => p.changed ? 'Foot planting applied (anti-slide).' : null,
    footLevel: (p) => p.changed ? 'Foot levelling applied.' : null,
    grounding: (p) => {
      if (!p.changed) return null
      if (p.framesLifted == null) return 'Grounding offset applied.'
      const frames = `${p.framesLifted} frame${p.framesLifted === 1 ? '' : 's'}`
      if (p.mode === 'strict') return `Grounding: put ${frames} on the floor by their lowest ${p.parts === 'body' ? 'body part' : 'foot'}${p.smoothness ? `, smoothed ${Math.round(p.smoothness * 100)}%` : ''}.`
      return `Grounding: lifted ${frames} that dipped below the floor.`
    },
    rootMotion: (p) => p.changed ? `Root motion: ${p.mode === 'inPlace' ? 'moved in place' : `travel added from the feet${p.slowDown ? ', easing to a stop after the last stride' : ''}`}.` : null,
    straightenPath: (p) => p.changed ? `Movement straightened: turns taken out, facing ${p.direction === 'start' ? 'the way the clip starts' : 'the rig’s rest-pose forward'}, travelling in a straight line${p.axis === 'sideways' ? ' (sideways)' : ''}.` : null,
    steadyHead: (p) => p.changed ? 'Head steadied to look straight ahead.' : null,
    subtleMovement: (p) => p.changed ? 'Upper and/or lower body movement slowed down.' : null,
    exaggerateMovement: (p) => p.changed ? `Exaggerated ${[p.upperPct && 'upper', p.lowerPct && 'lower'].filter(Boolean).join(' and ')} body movement.` : null,
    avoidClipping: (p) => p.changed ? `Avoided clipping: nudged ${p.sides?.join(' and ')} hand${p.sides?.length === 1 ? '' : 's'} clear of the body on ${p.framesChanged} frame${p.framesChanged === 1 ? '' : 's'}.` : null,
    loopRoot: (p) => p.changed ? 'Loop seam closed and the root made periodic.' : null,
    mirror: () => 'Mirrored left/right.',
    speed: (p) => `Speed ×${p.multiplier}${p.armMultiplier !== p.multiplier ? ` (arms ×${p.armMultiplier})` : ''}.`,
    torsoCalm: (p) => p.changed ? 'Torso/head calming applied.' : null,
  }
  const reportLines = (result?.report?.passes || []).map((p) => PASS_LABELS[p.pass]?.(p)).filter(Boolean)

  return (
    <div className="mt-backdrop" onClick={() => !running && onClose()}>
      <FloatingFrame layout={layout} maxWidth={980}>
      <div className="mt-dialog" role="dialog" aria-modal="true" aria-label="Tidy Poses">
        <div className="mt-head drag-handle" onPointerDown={layout.onDragStart}>
          <div>
            <span className="mt-eyebrow">Animate</span>
            <h2>Tidy Poses</h2>
          </div>
          <div className="panel-layout-tools">
            <PanelLayoutTools layout={layout} name="window" />
            <button className="icon-btn danger" title="Close (Esc)" aria-label="Close Tidy Poses" disabled={running} onClick={onClose}><CloseIcon /></button>
          </div>
        </div>

        {!hasCharacter && <div className="mt-card"><p className="mt-dim">Load a character first — Tidy Poses works on the active character's own clips.</p></div>}

        {hasCharacter && (
          <>
            <div className="mt-card">
              <p className="mt-dim">Cleans up foot sliding, jitter and floor clipping, and can make it loop seamlessly. Never changes the original unless asked.</p>
              <div className="mt-grid">
                <label className="mt-field">Clip
                  <select value={sourceName || ''} disabled={running} onChange={(e) => setSourceName(e.target.value)}
                    title="Which of this character's clips to clean up or loop">
                    {clipNames.length === 0 && <option value="">No clips yet</option>}
                    {clipNames.map((n) => <option key={n} value={n}>{n}</option>)}
                  </select>
                </label>
                <label className="mt-field">Preset
                  <select value={presetKey} disabled={running} onChange={(e) => choosePreset(e.target.value)}
                    title="A ready-made combination of settings for a common situation — start here, then fine-tune in Advanced settings if you want to">
                    <option value="">(custom)</option>
                    {MOTION_TIDY_PRESET_LIST.map((p) => <option key={p.key} value={p.key}>{p.label}</option>)}
                  </select>
                </label>
              </div>
              {presetKey && <p className="mt-dim">{MOTION_TIDY_PRESETS[presetKey].description}</p>}
            </div>

            <div className="mt-card">
              <label className="mt-toggle" title="Smooths the join so the clip can repeat forever with no visible jump">
                <input type="checkbox" checked={settings.loop.enabled} disabled={running} onChange={(e) => toggleLoop(e.target.checked)} />
                <span><strong>Make this a seamless loop</strong><small>Off by default. Turn this on if you want the clip to repeat forever (a walk, an idle, a dance) instead of just playing once.</small></span>
              </label>
            </div>

            <div className="mt-card">
              <div className="mt-toggle-group">
                <label className="mt-toggle-row" title="Adds movement based on how the feet plant and move. While a foot is on the ground it's held in place, and the body is moved to follow it — so if the raw clip shows a foot sliding back, the body ends up moving forward over it instead, the way it would when you're actually walking.">
                  <input type="checkbox" checked={addMovementOn} disabled={running} onChange={(e) => toggleAddMovement(e.target.checked)} />
                  <span><strong>Add movement</strong><small>Off by default. Turn this on for a clip that walks (or moves its feet) on the spot with little or no travel — it works out realistic forward movement from the footsteps themselves. Combined with the loop above, the travel carries over each time it repeats instead of being flattened out.</small></span>
                </label>
                {addMovementOn && (
                  <div className="mt-sub-options">
                    <label className="mt-check" title="When the footsteps stop, the body eases to a halt instead of gliding on at walking speed until the clip ends. Also softens any sudden drop in speed between strides. Speeding up is never delayed.">
                      <input type="checkbox" checked={settings.rootMotion.slowDown !== false} disabled={running}
                        onChange={(e) => patch('rootMotion', { slowDown: e.target.checked })} />
                      <span>Slow down after a stride ends</span>
                    </label>
                    {settings.rootMotion.slowDown !== false && (
                      <label className="slider-row" title="How long the body takes to come to a stop once the stepping ends — shorter is a sharp stop, longer carries more momentum.">
                        <span className="slider-label">Slow-down time</span>
                        <input type="range" min="0.1" max="1.5" step="0.05" value={settings.rootMotion.slowDownSec ?? 0.35} disabled={running}
                          onChange={(e) => patch('rootMotion', { slowDownSec: +e.target.value })} />
                        <EditableValue value={settings.rootMotion.slowDownSec ?? 0.35} min={0.1} max={1.5} disabled={running}
                          onChange={(v) => patch('rootMotion', { slowDownSec: v })}
                          format={(v) => v.toFixed(2) + 's'} toInput={(v) => +v.toFixed(2)} fromInput={(v) => v}
                          label="Slow-down time" />
                      </label>
                    )}
                  </div>
                )}
                <label className="mt-toggle-row" title="The opposite of Add movement: drops any existing forward/sideways travel so the clip plays on the spot, keeping only the up-and-down bob.">
                  <input type="checkbox" checked={removeMovementOn} disabled={running} onChange={(e) => toggleRemoveMovement(e.target.checked)} />
                  <span><strong>Remove movement</strong><small>Off by default. Turn this on if the clip already travels and you want it to stay in one spot instead — the character's own footwork is untouched.</small></span>
                </label>
                <label className="mt-toggle-row" title="Straightens the whole movement: takes out any turning or curve, turns the body to face straight ahead (the way the character faces in its rest / T-pose, unless you choose otherwise), and keeps the travel on one straight line in that direction. The legs follow along automatically, and the natural sway within each stride is kept. Best for a clip that's meant to go straight (a walk, jog, run); skip it for one that's meant to turn.">
                  <input type="checkbox" checked={settings.straightenPath.enabled} disabled={running} onChange={(e) => patch('straightenPath', { enabled: e.target.checked })} />
                  <span><strong>Straighten movement</strong><small>Off by default. Turn this on if the movement curves, turns or wavers when it should go straight ahead.</small></span>
                </label>
                {settings.straightenPath.enabled && (
                  <div style={{ marginTop: 6 }}>
                    <label className="mt-field">Face
                      <select value={settings.straightenPath.direction || 'rest'} disabled={running}
                        title="Which way the straightened movement faces and travels"
                        onChange={(e) => patch('straightenPath', { direction: e.target.value })}>
                        <option value="rest">Forward (the rig's rest / T-pose direction)</option>
                        <option value="start">The way the clip starts out facing</option>
                      </select>
                    </label>
                    <label className="slider-row" title="How straight to make it: 0 leaves the movement as it is, 100% is fully straight">
                      <span className="slider-label">Strength</span>
                      <input type="range" min="0" max="1" step="0.05" value={settings.straightenPath.strength ?? 1} disabled={running}
                        onChange={(e) => patch('straightenPath', { strength: +e.target.value })} />
                      <EditableValue value={settings.straightenPath.strength ?? 1} min={0} max={1} disabled={running}
                        onChange={(v) => patch('straightenPath', { strength: v })}
                        format={(v) => Math.round(v * 100) + '%'} toInput={(v) => Math.round(v * 100)} fromInput={(v) => v / 100}
                        label="Straighten strength" />
                    </label>
                  </div>
                )}
              </div>
            </div>

            <div className="mt-card">
              <label className="mt-toggle" title="Slows down the upper body's and/or lower body's own movement independently — e.g. keep a sprint's legs driving the pace as-is while reining in exaggerated arm swing, or the reverse. Mainly a speed change: each joint keeps moving through roughly the same positions, just a little more sluggishly, which only slightly softens how wide it swings and leans that little bit closer to the body rather than further from it.">
                <input type="checkbox" checked={settings.subtleMovement.enabled} disabled={running}
                  onChange={(e) => patch('subtleMovement', { enabled: e.target.checked, upperPct: e.target.checked ? (settings.subtleMovement.upperPct || settings.subtleMovement.lowerPct || 0.3) : 0, lowerPct: e.target.checked ? settings.subtleMovement.lowerPct : 0 })} />
                <span><strong>Subtle movement</strong><small>Off by default. Turn this on to make the upper body (torso, head, arms) and/or lower body (hips, legs) move more sluggishly, independently of each other.</small></span>
              </label>
              {settings.subtleMovement.enabled && (
                <div style={{ marginTop: 10 }}>
                  <label className="slider-row" title="How much to slow the torso, head and arms' own movement — 0 leaves it alone, 1 is as sluggish as this goes. Mostly keeps the same positions, just reached more slowly, with only a small lean closer to the body.">
                    <span className="slider-label">Upper body</span>
                    <input type="range" min="0" max="1" step="0.05" value={settings.subtleMovement.upperPct} disabled={running}
                      onChange={(e) => patch('subtleMovement', { upperPct: +e.target.value })} />
                    <EditableValue value={settings.subtleMovement.upperPct} min={0} max={1} disabled={running}
                      onChange={(v) => patch('subtleMovement', { upperPct: v })}
                      format={(v) => Math.round(v * 100) + '%'} toInput={(v) => Math.round(v * 100)} fromInput={(v) => v / 100}
                      label="Upper body slowdown" />
                  </label>
                  <label className="slider-row" title="How much to slow the hips and legs' own movement — 0 leaves it alone, 1 is as sluggish as this goes. Foot planting (if enabled) still holds a grounded foot in place afterward.">
                    <span className="slider-label">Lower body</span>
                    <input type="range" min="0" max="1" step="0.05" value={settings.subtleMovement.lowerPct} disabled={running}
                      onChange={(e) => patch('subtleMovement', { lowerPct: +e.target.value })} />
                    <EditableValue value={settings.subtleMovement.lowerPct} min={0} max={1} disabled={running}
                      onChange={(v) => patch('subtleMovement', { lowerPct: v })}
                      format={(v) => Math.round(v * 100) + '%'} toInput={(v) => Math.round(v * 100)} fromInput={(v) => v / 100}
                      label="Lower body slowdown" />
                  </label>
                </div>
              )}
            </div>

            <div className="mt-card">
              <label className="mt-toggle" title="Moves the character up or down on every frame so its lowest body part — a foot when standing, a knee when kneeling, the hips or back when sitting or lying — always touches the floor. Same idea as grounding a clip in the Animate panel, but with a smoothness control so it doesn't hop whenever a different part becomes the lowest.">
                <input type="checkbox" checked={groundPosesOn} disabled={running} onChange={(e) => toggleGroundPoses(e.target.checked)} />
                <span><strong>Keep every pose on the ground</strong><small>Off by default. Turn this on so the character is always touching the floor by whichever part is lowest — useful for floor work, crawls, sits and get-ups, not just standing clips. Turn it off for jumps.</small></span>
              </label>
              {groundPosesOn && (
                <div style={{ marginTop: 10 }}>
                  <label className="slider-row" title="0 snaps every frame exactly onto the floor (can hop when the lowest part changes). Higher values glide between those corrections — smoother, but a contact may hover or dip very slightly while it catches up.">
                    <span className="slider-label">Smoothness</span>
                    <input type="range" min="0" max="1" step="0.05" value={settings.grounding.smoothness ?? 0} disabled={running}
                      onChange={(e) => patch('grounding', { smoothness: +e.target.value })} />
                    <EditableValue value={settings.grounding.smoothness ?? 0} min={0} max={1} disabled={running}
                      onChange={(v) => patch('grounding', { smoothness: v })}
                      format={(v) => Math.round(v * 100) + '%'} toInput={(v) => Math.round(v * 100)} fromInput={(v) => v / 100}
                      label="Grounding smoothness" />
                  </label>
                </div>
              )}
            </div>

            <div className="mt-card">
              <label className="mt-toggle" title="The opposite of Subtle movement: makes the upper body and/or lower body move further and faster, independently — a bigger stride, a broader arm swing, punchier gestures. Each joint swings further either side of where it usually sits, and quick moves get quicker. Joints are still kept inside their natural range.">
                <input type="checkbox" checked={settings.exaggerateMovement.enabled} disabled={running}
                  onChange={(e) => patch('exaggerateMovement', { enabled: e.target.checked, upperPct: e.target.checked ? (settings.exaggerateMovement.upperPct || settings.exaggerateMovement.lowerPct || 0.3) : 0, lowerPct: e.target.checked ? settings.exaggerateMovement.lowerPct : 0 })} />
                <span><strong>Exaggerate movement</strong><small>Off by default. Turn this on to make the arms and/or legs move further and faster — e.g. a bigger, bouncier stride, or broader arm swings — independently of each other.</small></span>
              </label>
              {settings.exaggerateMovement.enabled && (
                <div style={{ marginTop: 10 }}>
                  <label className="slider-row" title="How much further and faster the torso, head and arms move — 0 leaves them alone, 100% roughly doubles how far they swing.">
                    <span className="slider-label">Upper body</span>
                    <input type="range" min="0" max="1" step="0.05" value={settings.exaggerateMovement.upperPct} disabled={running}
                      onChange={(e) => patch('exaggerateMovement', { upperPct: +e.target.value })} />
                    <EditableValue value={settings.exaggerateMovement.upperPct} min={0} max={1} disabled={running}
                      onChange={(v) => patch('exaggerateMovement', { upperPct: v })}
                      format={(v) => Math.round(v * 100) + '%'} toInput={(v) => Math.round(v * 100)} fromInput={(v) => v / 100}
                      label="Upper body exaggeration" />
                  </label>
                  <label className="slider-row" title="How much further and faster the hips and legs move — 0 leaves them alone, 100% roughly doubles the stride's swing. Pair with Add movement or foot planting so the feet still grip the floor.">
                    <span className="slider-label">Lower body</span>
                    <input type="range" min="0" max="1" step="0.05" value={settings.exaggerateMovement.lowerPct} disabled={running}
                      onChange={(e) => patch('exaggerateMovement', { lowerPct: +e.target.value })} />
                    <EditableValue value={settings.exaggerateMovement.lowerPct} min={0} max={1} disabled={running}
                      onChange={(v) => patch('exaggerateMovement', { lowerPct: v })}
                      format={(v) => Math.round(v * 100) + '%'} toInput={(v) => Math.round(v * 100)} fromInput={(v) => v / 100}
                      label="Lower body exaggeration" />
                  </label>
                  <label className="mt-check" title="Also sharpens quick moves so they land harder, not just wider. Turn off to only widen the range and keep the original timing feel.">
                    <input type="checkbox" checked={settings.exaggerateMovement.snap !== false} disabled={running}
                      onChange={(e) => patch('exaggerateMovement', { snap: e.target.checked })} />
                    <span>Snappier (speed up quick moves too)</span>
                  </label>
                </div>
              )}
            </div>

            <details className="mt-details">
              <summary>Advanced settings</summary>
              <p className="mt-dim">The preset above already sets these sensibly — only change them if you know what you're after. Defaults are safe: an already-clean clip should come out almost unchanged.</p>

              <p className="mt-subhead">Clean up</p>
              <div className="mt-grid">
                <label className="mt-field">Facing
                  <select value={settings.facing.mode} disabled={running} onChange={(e) => patch('facing', { enabled: e.target.value !== 'keep', mode: e.target.value })}
                    title="Which way the character faces afterwards. Turns the WHOLE clip together — never just one limb.">
                    <option value="keep">Keep as is</option>
                    <option value="forward">Face forward</option>
                    <option value="travel">Face the direction it travels</option>
                    <option value="straighten">Straighten drift (keep turns, remove slow wander)</option>
                  </select>
                </label>
                <label className="mt-field">Smoothing
                  <select value={settings.smoothing.level} disabled={running}
                    onChange={(e) => patch('smoothing', { enabled: e.target.value !== 'off', level: e.target.value })}
                    title="Removes small shaky jitter. Higher settings smooth more, but can soften fast, deliberate moves too — see 'Velocity-aware' below.">
                    <option value="off">Off</option><option value="low">Low</option><option value="medium">Medium</option><option value="high">High</option>
                  </select>
                </label>
                <label className="mt-field">Grounding
                  <select value={settings.grounding.mode} disabled={running} onChange={(e) => patch('grounding', { enabled: e.target.value !== 'off', mode: e.target.value })}
                    title="Keeps the character from floating above or sinking into the floor. 'Lift only' is the gentlest option and usually the best choice.">
                    <option value="off">Off</option>
                    <option value="liftOnly">Lift only frames below the floor</option>
                    <option value="natural">Natural (one offset, keeps its own bob)</option>
                    <option value="strict">Strict (every frame exactly on the floor)</option>
                  </select>
                </label>
                <label className="mt-field">Ground by
                  <select value={settings.grounding.parts || 'feet'} disabled={running || !settings.grounding.enabled || settings.grounding.mode === 'natural'}
                    onChange={(e) => patch('grounding', { parts: e.target.value })}
                    title="What counts as touching the floor. 'Feet' is right for standing clips; 'Lowest body part' also grounds knees, hips or the back for kneeling, sitting or lying poses.">
                    <option value="feet">Feet</option>
                    <option value="body">Lowest body part</option>
                  </select>
                </label>
                <label className="mt-field">Grounding smoothness
                  <input type="range" min="0" max="1" step="0.05" value={settings.grounding.smoothness ?? 0} disabled={running || settings.grounding.mode !== 'strict'}
                    title="Strict mode only: 0 snaps every frame exactly onto the floor; higher values glide between corrections so the body doesn't hop"
                    onChange={(e) => patch('grounding', { smoothness: +e.target.value })} />
                </label>
                <label className="mt-field">Root motion
                  <select value={settings.rootMotion.mode} disabled={running} onChange={(e) => patch('rootMotion', { enabled: e.target.value !== 'keep', mode: e.target.value })}
                    title="What happens to the character's forward travel. 'In place' removes it — handy before making a walk loop. 'Add travel from the feet' works out real movement from the footsteps to fix sliding.">
                    <option value="keep">Keep travel as-is</option>
                    <option value="inPlace">In place (no travel)</option>
                    <option value="addFromFeet">Add travel from the feet</option>
                  </select>
                </label>
              </div>

              <div className="mt-row">
                <label className="mt-check" title="Tries to only smooth the shaky parts, leaving fast, deliberate moves (a punch, a kick) alone">
                  <input type="checkbox" checked={settings.smoothing.velocityAware} disabled={running || settings.smoothing.level === 'off'}
                    onChange={(e) => patch('smoothing', { velocityAware: e.target.checked })} />
                  <span>Velocity-aware smoothing</span>
                </label>
                <label className="mt-check" title="Fixes single-frame glitches — a frame that jumps away from its neighbours and right back, usually mocap noise">
                  <input type="checkbox" checked={settings.smoothing.removePops} disabled={running}
                    onChange={(e) => patch('smoothing', { removePops: e.target.checked })} />
                  <span>Remove single-frame glitches</span>
                </label>
                <label className="mt-check" title="Gently pulls elbows, knees and fingers back into a natural range and fixes 180° flips. Leaves an already-natural pose alone.">
                  <input type="checkbox" checked={settings.jointLimits.enabled} disabled={running}
                    onChange={(e) => patch('jointLimits', { enabled: e.target.checked })} />
                  <span>Joint limits</span>
                </label>
                <label className="mt-check" title="Pulls fingers and thumbs back into a natural range — curled through the palm or over-splayed. Works even with Joint limits off, so you can fix just the hands.">
                  <input type="checkbox" checked={settings.naturalHands.enabled} disabled={running}
                    onChange={(e) => patch('naturalHands', { enabled: e.target.checked })} />
                  <span>Natural hand poses</span>
                </label>
                <label className="mt-check" title="Straightens a forward lean or backward arch in the spine">
                  <input type="checkbox" checked={settings.posture.enabled} disabled={running}
                    onChange={(e) => patch('posture', { enabled: e.target.checked, uprightPct: e.target.checked ? (settings.posture.uprightPct || 0.3) : 0 })} />
                  <span>Posture</span>
                </label>
              </div>

              <p className="mt-subhead">Feet</p>
              <div className="mt-row">
                <label className="mt-check" title="Stops a planted foot sliding around while it's on the ground">
                  <input type="checkbox" checked={settings.footPlant.enabled} disabled={running}
                    onChange={(e) => patch('footPlant', { enabled: e.target.checked })} />
                  <span>Foot planting (anti-slide)</span>
                </label>
                <label className="mt-check" title="Keeps a planted foot's sole flat on the floor instead of tipped on its toe or heel">
                  <input type="checkbox" checked={settings.footLevel.enabled} disabled={running}
                    onChange={(e) => patch('footLevel', { enabled: e.target.checked })} />
                  <span>Foot levelling</span>
                </label>
              </div>
              <div className="mt-grid">
                <label className="mt-field">Foot plant strength
                  <input type="range" min="0" max="1" step="0.05" value={settings.footPlant.strength} disabled={running || !settings.footPlant.enabled}
                    title="How firmly to hold the foot in place — 1 is fully locked, lower values blend it with the original motion"
                    onChange={(e) => patch('footPlant', { strength: +e.target.value })} />
                </label>
                <label className="mt-field">Foot level strength
                  <input type="range" min="0" max="1" step="0.05" value={settings.footLevel.strength} disabled={running || !settings.footLevel.enabled}
                    title="How strongly to flatten the sole, same idea as the foot planting strength"
                    onChange={(e) => patch('footLevel', { strength: +e.target.value })} />
                </label>
                <label className="mt-field">Posture amount
                  <input type="range" min="0" max="1" step="0.05" value={settings.posture.uprightPct} disabled={running || !settings.posture.enabled}
                    title="How much to straighten the spine — 0 leaves it alone, 1 makes it fully upright"
                    onChange={(e) => patch('posture', { uprightPct: +e.target.value })} />
                </label>
                <label className="mt-field">Travel speed ×
                  <input type="number" min="0.1" max="5" step="0.1" value={settings.rootMotion.speedMultiplier} disabled={running || settings.rootMotion.mode !== 'addFromFeet'}
                    title="Speeds up or slows down the travel worked out from the footsteps, without changing the footstep timing itself"
                    onChange={(e) => patch('rootMotion', { speedMultiplier: +e.target.value || 1 })} />
                </label>
              </div>

              <p className="mt-subhead">Arms</p>
              <label className="mt-check" title="Whenever a hand gets too close to the spine/chest/head line, nudges just that arm outward until it clears — for an arm or hand that clips through the body during a dance or gesture. Never moves the torso, and never affects a hand that's already clear.">
                <input type="checkbox" checked={settings.avoidClipping.enabled} disabled={running}
                  onChange={(e) => patch('avoidClipping', { enabled: e.target.checked })} />
                <span>Avoid clipping through the body</span>
              </label>
              <div className="mt-grid">
                <label className="mt-field">Avoid-clipping strength
                  <input type="range" min="0" max="1" step="0.05" value={settings.avoidClipping.strength} disabled={running || !settings.avoidClipping.enabled}
                    title="How fully to push the hand clear — 1 pushes it all the way outside, lower values blend partway"
                    onChange={(e) => patch('avoidClipping', { strength: +e.target.value })} />
                </label>
                <label className="mt-field">Clipping margin
                  <input type="range" min="0.1" max="1" step="0.05" value={settings.avoidClipping.radiusFactor} disabled={running || !settings.avoidClipping.enabled}
                    title="How much space to keep around the body, as a fraction of shoulder width — bigger keeps hands further away"
                    onChange={(e) => patch('avoidClipping', { radiusFactor: +e.target.value })} />
                </label>
              </div>
              <button className="btn secondary" disabled={running} onClick={() => {
                resetSection('facing'); resetSection('smoothing'); resetSection('jointLimits'); resetSection('naturalHands'); resetSection('posture')
                resetSection('footPlant'); resetSection('footLevel'); resetSection('grounding'); resetSection('rootMotion'); resetSection('straightenPath'); resetSection('steadyHead'); resetSection('subtleMovement'); resetSection('exaggerateMovement'); resetSection('avoidClipping')
              }}>Reset clean-up settings</button>

              <p className="mt-subhead">Loop (only used when "Make this a seamless loop" above is on)</p>
              <label className="mt-check" title="By default the WHOLE clip becomes the loop. Turn this on to instead search for a shorter, better-matching loop inside it — useful for a longer, non-looping capture, but can occasionally lock onto a short coincidentally-similar pair of poses in very repetitive motion (check the result).">
                <input type="checkbox" checked={settings.loop.findBest} disabled={running || !settings.loop.enabled}
                  onChange={(e) => patch('loop', { findBest: e.target.checked })} />
                <span>Automatically find the best loop point (instead of using the whole clip)</span>
              </label>
              <div className="mt-grid">
                <label className="mt-field">Seam method
                  <select value={settings.loop.method} disabled={running || !settings.loop.enabled} onChange={(e) => patch('loop', { method: e.target.value })}
                    title="How the end of the clip joins back to the start. Crossfade blends just the two ends — smooth and usually fine. Average repeated cycles uses every real repeat already in the clip to build one clean cycle, smoother for a clip (like a jog) that already loops a few times on its own, but shrinks the result to one cycle's length. Ping-pong (play forward then backward) always works, but doubles the length and reverses on the way back.">
                    <option value="crossfade">Crossfade</option>
                    <option value="phaseAverage">Average repeated cycles (smoothest if the clip already repeats)</option>
                    <option value="pingpong">Ping-pong (simple fallback)</option>
                  </select>
                </label>
                <label className="mt-field">Blend frames
                  <input type="number" min="1" max="60" value={settings.loop.blendFrames} disabled={running || !settings.loop.enabled || settings.loop.method === 'pingpong'}
                    title="How many frames to blend across the join. More frames hide a bigger mismatch but soften more of the ending."
                    onChange={(e) => patch('loop', { blendFrames: Math.max(1, +e.target.value || 12) })} />
                </label>
                <label className="mt-field">Root in the loop
                  <select value={settings.loop.mode} disabled={running || !settings.loop.enabled} onChange={(e) => patch('loop', { mode: e.target.value })}
                    title="What happens to the character's travel across the loop. 'In place' is the safest default for a loop that repeats in one spot.">
                    <option value="inPlace">In place</option>
                    <option value="perCycleOffset">Keep travel as a per-cycle offset</option>
                    <option value="resetAtSeam">Reset at the seam</option>
                  </select>
                </label>
                <label className="mt-field">Repeat count
                  <input type="number" min="1" max="20" value={settings.loop.repeat} disabled={running || !settings.loop.enabled}
                    title="How many times to repeat the loop in the saved clip. Leave at 1 if a game or engine will loop it itself."
                    onChange={(e) => patch('loop', { repeat: Math.max(1, +e.target.value || 1) })} />
                </label>
                <label className="mt-field">Minimum loop length (s)
                  <input type="number" min="0.1" step="0.1" value={settings.loop.minLoopSec} disabled={running || !settings.loop.enabled || !settings.loop.findBest}
                    title="The shortest section of the clip the search is allowed to consider — keep this reasonably high for repetitive motion (dance, idle fidgeting), or it can find a short coincidentally-similar pair of poses instead of a real loop"
                    onChange={(e) => patch('loop', { minLoopSec: +e.target.value || 1 })} />
                </label>
                <label className="mt-field">Maximum loop length (s)
                  <input type="number" min="0.1" step="0.1" value={settings.loop.maxLoopSec ?? ''} placeholder="whole clip" disabled={running || !settings.loop.enabled || !settings.loop.findBest}
                    title="The longest section of the clip the search is allowed to consider. Leave blank to allow up to the whole clip."
                    onChange={(e) => patch('loop', { maxLoopSec: e.target.value === '' ? null : +e.target.value || null })} />
                </label>
              </div>
              <p className="mt-dim">With "Automatically find the best loop point" off (the default), the whole clip becomes the loop. With it on, the loop point is searched for within the bounds above. Picking it by hand (numeric or by dragging markers) needs a live scrubber — not wired up yet, see README.</p>
              <button className="btn secondary" disabled={running} onClick={() => resetSection('loop')}>Reset loop settings</button>

              <p className="mt-subhead">Adjust</p>
              <div className="mt-row">
                <label className="mt-check" title="Flips the whole clip left ↔ right">
                  <input type="checkbox" checked={settings.mirror.enabled} disabled={running} onChange={(e) => patch('mirror', { enabled: e.target.checked })} />
                  <span>Mirror left ↔ right</span>
                </label>
                <label className="mt-check" title="Speeds up or slows down the whole clip">
                  <input type="checkbox" checked={settings.speed.enabled} disabled={running} onChange={(e) => patch('speed', { enabled: e.target.checked })} />
                  <span>Speed</span>
                </label>
                <label className="mt-check" title="Tones down an exaggerated spine or head movement — the arms and head still end up facing the same way in the world">
                  <input type="checkbox" checked={settings.torsoCalm.enabled} disabled={running}
                    onChange={(e) => patch('torsoCalm', { enabled: e.target.checked, spineLeanPct: e.target.checked ? (settings.torsoCalm.spineLeanPct || 0.3) : 0 })} />
                  <span>Torso / head calming</span>
                </label>
                <label className="mt-check" title="Turns the head (shared with the neck) toward looking straight ahead, level, in the direction the body is heading: takes out nodding, bobbing turns and a head left looking off to one side">
                  <input type="checkbox" checked={settings.steadyHead.enabled} disabled={running}
                    onChange={(e) => patch('steadyHead', { enabled: e.target.checked })} />
                  <span>Steady head</span>
                </label>
              </div>
              {settings.speed.enabled && (
                <div className="mt-grid">
                  <label className="mt-field">Speed ×
                    <input type="number" min="0.25" max="4" step="0.05" value={settings.speed.multiplier} disabled={running}
                      title="2 plays twice as fast (half the length); 0.5 plays at half speed (double the length)"
                      onChange={(e) => patch('speed', { multiplier: +e.target.value || 1 })} />
                  </label>
                  <label className="mt-check" style={{ alignSelf: 'end' }} title="Lets the arms keep swinging at their own speed while the legs speed up or slow down — stops a sped-up walk looking like frantic arm-flapping">
                    <input type="checkbox" checked={settings.speed.armLegSeparate} disabled={running}
                      onChange={(e) => patch('speed', { armLegSeparate: e.target.checked })} />
                    <span>Slow the arms separately from the legs</span>
                  </label>
                  {settings.speed.armLegSeparate && (
                    <label className="mt-field">Arm speed ×
                      <input type="number" min="0.25" max="4" step="0.05" value={settings.speed.armMultiplier} disabled={running}
                        title="The arms' own speed multiplier, independent of the legs above"
                        onChange={(e) => patch('speed', { armMultiplier: +e.target.value || 1 })} />
                    </label>
                  )}
                </div>
              )}
              {settings.torsoCalm.enabled && (
                <div className="mt-grid">
                  <label className="mt-field">Spine side-lean
                    <input type="range" min="0" max="1" step="0.05" value={settings.torsoCalm.spineLeanPct} disabled={running}
                      title="How much to reduce the spine's side-to-side lean — 0 leaves it alone, 1 removes almost all of it"
                      onChange={(e) => patch('torsoCalm', { spineLeanPct: +e.target.value })} />
                  </label>
                  <label className="mt-field">Spine twist
                    <input type="range" min="0" max="1" step="0.05" value={settings.torsoCalm.spineTwistPct} disabled={running}
                      title="How much to reduce the spine's twisting — 0 leaves it alone, 1 removes almost all of it"
                      onChange={(e) => patch('torsoCalm', { spineTwistPct: +e.target.value })} />
                  </label>
                  <label className="mt-field">Head turn
                    <input type="range" min="0" max="1" step="0.05" value={settings.torsoCalm.headTurnPct} disabled={running}
                      title="How much to reduce how far the head turns — 0 leaves it alone, 1 removes almost all of it"
                      onChange={(e) => patch('torsoCalm', { headTurnPct: +e.target.value })} />
                  </label>
                  <label className="mt-field">Head tilt
                    <input type="range" min="0" max="1" step="0.05" value={settings.torsoCalm.headTiltPct} disabled={running}
                      title="How much to reduce how far the head tilts — 0 leaves it alone, 1 removes almost all of it"
                      onChange={(e) => patch('torsoCalm', { headTiltPct: +e.target.value })} />
                  </label>
                </div>
              )}
              {settings.steadyHead.enabled && (
                <div className="mt-grid">
                  <label className="mt-field">Head steadiness
                    <input type="range" min="0" max="1" step="0.05" value={settings.steadyHead.strength} disabled={running}
                      title="How much to steady the head — 0 leaves it alone, 1 holds it level and looking straight ahead"
                      onChange={(e) => patch('steadyHead', { strength: +e.target.value })} />
                  </label>
                </div>
              )}
              <p className="mt-dim">Symmetrise, trim/reverse/hold and ease-in/out aren't wired up yet — see README.</p>

              <p className="mt-subhead">Other</p>
              <div className="mt-grid">
                <label className="mt-field">Working fps
                  <input type="number" min="1" max="120" value={settings.fps} disabled={running}
                    title="How many samples per second to process at. 30 works for almost everything — only change this if you know your clip needs a different rate."
                    onChange={(e) => setSettings((s) => ({ ...s, fps: Math.max(1, Math.min(120, +e.target.value || 30)) }))} />
                </label>
              </div>
              <p className="mt-dim">Works on the whole clip. Picking a sub-range and stitching several ranges together are not wired up yet — see README.</p>

              <details className="mt-order">
                <summary>What happens, and in what order</summary>
                <ol>{ORDER_STEPS.map((s) => <li key={s}>{s}</li>)}</ol>
              </details>
            </details>

            <div className="mt-card">
              <h3>Run &amp; save</h3>
              <div className="mt-row">
                {!running && <button className="btn" disabled={!sourceName} title="Processes the clip with the settings above — doesn't change or save anything yet" onClick={onRun}>Run (Enter)</button>}
                {running && <span className="mt-dim">Processing…</span>}
              </div>

              {error && <div className="mt-err" role="alert">{error}</div>}

              {result && (
                <div className="mt-report">
                  {reportLines.length > 0
                    ? <ul>{reportLines.map((line, i) => <li key={i}>{line}</li>)}</ul>
                    : <p className="mt-dim">Nothing needed changing — this clip already came out clean.</p>}
                  {result.warnings.length > 0 && (
                    <ul>{result.warnings.map((w, i) => <li key={i} className="mt-warn">{w}</li>)}</ul>
                  )}
                  <div className="mt-grid">
                    <label className="mt-field">Output clip name
                      <input type="text" value={outputName} title="The name for the saved result" onChange={(e) => setOutputName(e.target.value)} />
                    </label>
                  </div>
                  <div className="mt-row">
                    <label className="mt-check" title={sourceIsBaked ? "Clips built into the model file can't be replaced — save as new instead" : 'Overwrites the source clip instead of creating a new one (asks you to confirm first)'}>
                      <input type="checkbox" checked={replaceOriginal} disabled={sourceIsBaked} onChange={(e) => setReplaceOriginal(e.target.checked)} />
                      <span>Replace the original (with confirmation)</span>
                    </label>
                  </div>
                  <div className="mt-row">
                    <button className="btn" title="Saves the result as a new clip (or replaces the original, if checked above) and selects it so you can play it right away" onClick={onSave}>{replaceOriginal ? 'Replace original' : 'Save as new clip'}</button>
                  </div>
                  {notice && <p className="mt-ok">{notice}</p>}
                </div>
              )}
              <p className="mt-dim">Non-destructive: the source clip is never touched until you explicitly choose to replace it. Saving selects the result as the active clip so you can play/scrub it right away.</p>
            </div>
          </>
        )}
      </div>
      </FloatingFrame>
    </div>
  )
}
