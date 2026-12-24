import * as THREE from 'three'
import { classifyBone } from './bvh.js'

// "Main camera follows the active character": the free view travels with the character while the timeline moves.
//
// Nothing here steps or smooths over time. Where the character is at a moment decides where the view is, so going
// back, scrubbing, looping and exporting all give the same picture for the same frame. Only movement that comes
// with the timeline is followed: dragging the character or posing it leaves the view alone.

const KNEE = 0.25 // of the hip height: up-and-down movement smaller than this (the bob of a walk) barely moves the view

const total = new THREE.Vector3() // how far following has moved the view, ever: only differences of this mean anything
const rest = new THREE.Vector3() // the same, last time the animation was stopped
const anchor = new THREE.Vector3()
const last = new THREE.Vector3()
const step = new THREE.Vector3()
let subject = null // { root, hip, level, knee }
let lastMoment = null

export function findHip(bones = []) {
  const hips = bones.filter((bone) => classifyBone(bone.name || '') === 'hips')
  return hips.find((bone) => /hip|pelvis/i.test(bone.name)) || hips[hips.length - 1] || null // else a "root" bone
}

// Sideways and forwards exactly; up and down softened around the height the hips have at rest.
function place(out) {
  const { hip, root, level, knee } = subject
  ;(hip || root).getWorldPosition(out)
  const rise = out.y - level
  out.y = level + rise - knee * Math.tanh(rise / knee)
  return out
}

function meet(root, bones) {
  const hip = findHip(bones)
  subject = { root, hip, level: 0, knee: 1 }
  setLevel()
}

function setLevel() {
  const y = (subject.hip || subject.root).getWorldPosition(anchor).y
  subject.level = y
  subject.knee = Math.max(1e-4, KNEE * Math.abs(y - subject.root.getWorldPosition(anchor).y) || 0.25)
}

// Call once per drawn frame, when everything is posed. `moment` is any string that changes when the timeline moves.
// Returns true when the view was moved.
export function followCharacter({ on, root, bones, camera, target, moment, playing = false, stopped = false }) {
  if (!on || !root || !camera) {
    subject = null
    return false
  }
  const known = subject?.root === root
  if (!known) meet(root, bones)
  place(anchor)
  let moved = false
  if (known && (playing || moment !== lastMoment)) {
    step.subVectors(anchor, last)
    if (step.lengthSq() > 1e-14 && Number.isFinite(step.lengthSq())) {
      camera.position.add(step)
      target?.add(step)
      camera.updateMatrixWorld()
      total.add(step)
      moved = true
    }
  }
  if (stopped) {
    setLevel()
    place(anchor)
    rest.copy(total)
  }
  last.copy(anchor)
  lastMoment = moment
  return moved
}

export const followedSoFar = () => total.clone()

// How far the view is from where it will be once the animation is stopped (what a saved project opens with).
export const followedSinceRest = () => (subject ? total.clone().sub(rest) : new THREE.Vector3())
