import { useStore } from '../../store.js'
import { getCurrentModel, requestRender, setCameraToBones, setCameraToFace, setLivePose } from '../scene.js'
import { playAll, stopAll } from '../globalTransport.js'
import { collectShapeKeys, writeShapeKey, readShapeKey } from '../../panels/ShapeKeyPickerUtils.js'
import { clipFromTracks } from '../animation.js'
import { switchToClip } from '../clipSwitch.js'
import { editKeys } from '../lipSync.js'
import { createBodySolver } from './bodySolve.js'
import { createFaceDriver } from './faceDriver.js'
import { faceValues } from './faceMap.js'
import { createFrameFilter, mirrorFrame } from './frame.js'
import { takeToKeys, morphsByMesh, mergeTake } from './take.js'

// ---------------------------------------------------------------------------
// Webcam motion capture on the active character: show each tracked frame live, record a take, turn it into keys.
//
// Showing never edits anything: the pose from before is put back when it ends, and nothing reaches the undo history
// until a take is saved. What is recorded is what the character did on screen, bone for bone.
// ---------------------------------------------------------------------------

// part: 'face' (face and head only) | 'upper' (from the waist up) | 'full'
export const DEFAULT_OPTIONS = { part: 'face', face: true, head: true, hands: true, mirror: true, smoothing: 'medium', strength: 1, sideways: false }
export const MAX_TAKE_SECONDS = 300

export function solveOptions(o) {
  return { torso: o.part !== 'face', legs: o.part === 'full', hands: o.part !== 'face' && o.hands, head: o.head, ground: true, sideways: o.sideways }
}

// Which trackers a set of options needs.
export function trackersFor(o) {
  return { face: o.face || o.head, pose: o.part !== 'face', hands: o.part !== 'face' && o.hands }
}

// What the active character can be driven by: { face, body, head, hands }.
export function describeMocap(model = getCurrentModel(), target = useStore.getState().faceTarget || 'auto') {
  if (!model) return { face: false, body: false, head: false, hands: false }
  const solver = createBodySolver(model)
  return { face: !!createFaceDriver(model, target), body: !!solver?.hasBody, head: !!solver?.hasHead, hands: !!solver?.hasHands }
}

// Turn the view to what is being captured.
export function framePart(part, model = getCurrentModel()) {
  const slots = part === 'face' && model ? createBodySolver(model)?.slots : null
  return slots?.head ? setCameraToFace(slots.head, slots.hips) : setCameraToBones(null)
}

export function createMocapSession(initial = {}) {
  let options = { ...DEFAULT_OPTIONS, ...initial }
  let model = null
  let solver = null
  let driver = null
  let keysByName = new Map()
  let bonesByName = new Map()
  let before = null // the pose to put back
  let shown = null // what is on the character now: { bones: Map(bone → { q, p }), shapes: Map(key → value) }
  let faceNeutral = null
  let lastFrame = null
  let take = null
  const filter = createFrameFilter()

  function writeShown() {
    if (!shown || !model) return
    for (const [bone, { q, p }] of shown.bones) {
      bone.quaternion.fromArray(q)
      if (p) bone.position.fromArray(p)
    }
    for (const [key, value] of shown.shapes) writeShapeKey(key, value)
  }

  function bind() {
    const next = getCurrentModel()
    if (next === model) return !!model
    // Another character is active now. The old one gets its pose back; a take cannot carry on across the two.
    release()
    if (!next) return false
    model = next
    solver = createBodySolver(model)
    driver = createFaceDriver(model, useStore.getState().faceTarget || 'auto')
    keysByName = new Map(collectShapeKeys(model.meshes).map((k) => [k.name, k]))
    bonesByName = new Map()
    for (const b of model.bones || []) if (!bonesByName.has(b.name)) bonesByName.set(b.name, b)
    before = {
      bones: (model.bones || []).map((b) => [b, b.quaternion.clone(), b.position.clone()]),
      shapes: [...keysByName.values()].map((k) => [k, readShapeKey(k)]),
    }
    setLivePose(writeShown) // while an animation plays, on top of it
    restIfWholeBody()
    return true
  }

  // Body capture starts from the rest pose, like the clip it will become; the parts it does not move stay there.
  function restIfWholeBody() {
    if (options.part !== 'face' && useStore.getState().playback !== 'playing') solver?.toRest()
  }

  function putBack() {
    if (!before) return
    for (const [b, q, p] of before.bones) {
      b.quaternion.copy(q)
      b.position.copy(p)
    }
    for (const [k, v] of before.shapes) writeShapeKey(k, v)
  }

  function release() {
    if (model) putBack()
    setLivePose(null)
    model = solver = driver = before = shown = null
    if (take) take.broken = true
    requestRender()
  }

  // Show one tracked frame. Returns { ok, body, face, hands }: what was seen in it.
  function show(raw) {
    if (!bind()) return { ok: false }
    const frame = filter.apply(options.mirror ? mirrorFrame(raw) : raw, options.smoothing)
    lastFrame = frame
    const bones = new Map()
    const shapes = new Map()
    const sample = { bones: {}, shapes: {} }
    const o = solveOptions(options)
    if (solver && (o.head || o.torso)) {
      const { bones: driven, moved } = solver.apply(frame, o)
      for (const b of driven) bones.set(b, { q: b.quaternion.toArray(), ...(b === moved ? { p: b.position.toArray() } : {}) })
    }
    if (options.face && driver && frame.face) {
      const pose = driver.pose(faceValues(frame.face, { neutral: faceNeutral, strength: options.strength }))
      for (const [name, value] of Object.entries(pose.shapes)) {
        shapes.set(keysByName.get(name), value)
        sample.shapes[name] = value
      }
      for (const [name, v] of Object.entries(pose.bones)) if (bonesByName.has(name)) bones.set(bonesByName.get(name), v)
    } else if (shown) for (const [k, v] of shown.shapes) shapes.set(k, v) // the face went out of view: hold it
    shown = { bones, shapes }
    writeShown()
    requestRender()
    if (take && !take.broken) {
      for (const [b, v] of bones) sample.bones[b.name] = v
      const t = (raw.t - (take.startedAt ??= raw.t)) * take.speed
      if (!take.samples.length || t > take.samples[take.samples.length - 1].t) take.samples.push({ t, ...sample })
    }
    return { ok: true, body: !!frame.pose, face: !!frame.face, hands: !!(frame.hands.L || frame.hands.R) }
  }

  return {
    show,
    get options() { return options },
    setOptions(patch) {
      const next = { ...options, ...patch }
      const restart = next.part !== options.part || next.mirror !== options.mirror || next.sideways !== options.sideways
      if (next.mirror !== options.mirror) {
        // what was relaxed for one side now belongs to the other
        faceNeutral = null
        solver?.clearNeutral()
      }
      const parts = restart || next.head !== options.head || next.hands !== options.hands || next.face !== options.face
      options = next
      if (!parts) return
      filter.reset()
      solver?.reset()
      if (model) {
        putBack()
        shown = null
        restIfWholeBody()
        requestRender()
      }
    },
    // The performer is relaxed and facing the camera: measure everything from here.
    setNeutral() {
      if (!lastFrame) return false
      faceNeutral = lastFrame.face ? { ...lastFrame.face } : faceNeutral
      solver?.setNeutral(lastFrame, { body: options.part !== 'face' })
      return true
    },
    clearNeutral() {
      faceNeutral = null
      solver?.clearNeutral()
      solver?.reset()
    },
    get recording() { return !!take },
    // overAnimation: play the scene from its start, so the performance is timed to it.
    startRecording({ overAnimation = false } = {}) {
      if (!bind()) throw new Error('Load a character first.')
      let playing = false
      if (overAnimation) {
        putBack()
        stopAll()
        playAll()
        playing = useStore.getState().playback === 'playing'
      }
      const { currentTime, speed } = useStore.getState()
      take = {
        model,
        characterId: useStore.getState().activeCharacterId,
        samples: [],
        startedAt: undefined,
        overAnimation: playing,
        start: playing ? 0 : currentTime || 0,
        speed: playing ? Number(speed) || 1 : 1,
        broken: false,
      }
      return { playing }
    },
    // Resolves the take, or null when nothing was tracked.
    stopRecording() {
      const done = take
      take = null
      if (!done) return null
      if (done.overAnimation) {
        stopAll()
        writeShown()
      }
      if (done.broken) throw new Error('The active character changed, so the recording was stopped. Try again.')
      const seconds = done.samples.at(-1)?.t || 0
      if (done.samples.length < 2 || !done.samples.some((s) => Object.keys(s.bones).length || Object.keys(s.shapes).length)) return null
      return { ...done, seconds, part: options.part }
    },
    // Stop showing and give the character its pose back.
    end() {
      take = null
      release()
      filter.reset()
      faceNeutral = null
      lastFrame = null
    },
  }
}

function checkTake(take) {
  if (!take) throw new Error('Record something first.')
  if (getCurrentModel() !== take.model) throw new Error('This take was recorded on another character. Make that one active to save it.')
}

// The take as a clip of its own, selected and ready to play. Returns { name, seconds }.
export function saveTakeAsClip(take, name = 'Webcam capture') {
  checkTake(take)
  const store = useStore.getState()
  const keys = takeToKeys(take.samples, { fps: store.animFps || 24, start: 0 })
  const made = clipFromTracks(keys.tracks, keys.duration, String(name).trim() || 'Webcam capture', [], null, morphsByMesh(keys.morphs, take.model.meshes))
  if (!made) throw new Error('The clip could not be made.')
  if (!useStore.getState().importedClipNames.includes(made)) store.addImportedClipName(made)
  switchToClip(made)
  return { name: made, seconds: keys.duration }
}

// The take put into what the character already plays, from where it was recorded. One undo step.
export function addTakeToAnimation(take) {
  checkTake(take)
  const { animFps } = useStore.getState()
  const keys = takeToKeys(take.samples, { fps: animFps || 24, start: take.start })
  const morphs = morphsByMesh(keys.morphs, take.model.meshes)
  const done = editKeys((animData) => mergeTake(animData, { ...keys, morphs }), keys.to)
  if (!done) throw new Error('This clip could not be turned into keyframes.')
  return { from: keys.from, to: keys.to, bakedFrom: done.fromBake ? done.clipName : null, extended: done.extended }
}
