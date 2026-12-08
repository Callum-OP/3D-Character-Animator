// ---------------------------------------------------------------------------
// Motion Tidy: lightweight humanoid description, built once from the active
// character's own bones. Pure data — no React, no live scene/renderer. Bones
// are duck-typed (name, parent, children, quaternion {x,y,z,w}, position
// {x,y,z}, isBone) so a plain object tree works in tests exactly like a real
// THREE.Bone[] does in the app.
//
// Bone roles come from classifyBone/buildSlotFallbackMap (bvh.js) — the same
// classifier the mocap retargeter, limb limits and IK chains already use —
// so Motion Tidy degrades the same way they do: a rig with no recognisable
// bone names still gets a skeleton via the hierarchy-shape guess, and a rig
// missing a role (no feet, no arms...) just reports that role missing rather
// than throwing.
// ---------------------------------------------------------------------------
import { classifyBone, buildSlotFallbackMap } from '../bvh.js'
import { fingerInfo, looksLikeHand } from '../fingers.js'

const LEG_CHAIN = ['upperLeg', 'lowerLeg', 'foot', 'toe']
const ARM_CHAIN = ['shoulder', 'upperArm', 'lowerArm', 'hand']
const CORE_SLOTS = ['hips', 'spine', 'upperLeg.L', 'upperLeg.R', 'lowerLeg.L', 'lowerLeg.R', 'foot.L', 'foot.R']

function toVec3(v) {
  return v ? { x: v.x || 0, y: v.y || 0, z: v.z || 0 } : { x: 0, y: 0, z: 0 }
}
function toQuat(q) {
  return q ? { x: q.x || 0, y: q.y || 0, z: q.z || 0, w: q.w ?? 1 } : { x: 0, y: 0, z: 0, w: 1 }
}

// Root-first order (parents always precede their children) — required for
// forward kinematics in clipData.js. Bones outside `bones` (an ancestor not
// in the list) are treated as this bone's own root.
function topoOrder(bones) {
  const set = new Set(bones)
  const depth = new Map()
  const depthOf = (b) => {
    if (depth.has(b)) return depth.get(b)
    let d = 0
    for (let p = b.parent; p && set.has(p); p = p.parent) d++
    depth.set(b, d)
    return d
  }
  return [...bones].sort((a, b) => depthOf(a) - depthOf(b))
}

function boneLength(bone, childName, byName) {
  const child = childName ? byName.get(childName) : null
  if (child) {
    const p = child.position
    return Math.hypot(p?.x || 0, p?.y || 0, p?.z || 0)
  }
  // Leaf bone (hand/foot/head tip): fall back to its own offset from its parent.
  const p = bone.position
  return Math.hypot(p?.x || 0, p?.y || 0, p?.z || 0)
}

// Build { key, label, slots: { L, R } | { names } } for one chain template,
// picking the shallowest (closest to the root) candidate per slot+side when a
// rig has more than one bone classified into the same slot.
function pickChain(template, bySlotSide, order) {
  const depthIndex = new Map(order.map((b, i) => [b.name, i]))
  const pickOne = (names) => {
    if (!names || !names.length) return null
    return [...names].sort((a, b) => (depthIndex.get(a) ?? 1e9) - (depthIndex.get(b) ?? 1e9))[0]
  }
  const side = (s) => template.map((part) => pickOne(bySlotSide.get(`${part}.${s}`))).filter(Boolean)
  return { L: side('L'), R: side('R') }
}

/**
 * @param {Array} bones - bone-like objects (name, parent, children, quaternion, position, isBone)
 * @param {object} [options]
 * @param {{quats: Map, pos: Map}} [options.loadRest] - the rest / T-pose the character was loaded in, keyed by
 *   bone (animation.js keeps it on model.__animRest). The bones' live transforms can be mid-animation, so this
 *   is what "the rig's forward" and "looking straight ahead" are measured from (straighten / steady head).
 * @returns skeleton description used by clipData/analysis/tidy/loop/adjust
 */
export function buildSkeleton(bones, { loadRest = null } = {}) {
  const list = (bones || []).filter(Boolean)
  const warnings = []
  if (!list.length) {
    return { byName: new Map(), order: [], bySlot: new Map(), chains: {}, spineChain: [], neck: null, head: null,
      hips: null, pairs: new Map(), fingers: new Map(), missing: [...CORE_SLOTS], warnings: ['No bones found on this character.'] }
  }

  const fallback = buildSlotFallbackMap(list)
  const slotOf = (b) => classifyBone(b.name) || fallback.get(b.name) || null
  const order = topoOrder(list)
  const byNameRaw = new Map(order.map((b) => [b.name, b]))

  // Every bone classified into a slot, grouped — most slots get exactly one
  // bone per side; 'spine'/'chest' commonly get a whole chain (Spine, Spine1,
  // Spine2, ...) when the rig has no explicit chest bone.
  const bySlot = new Map()
  for (const b of order) {
    const slot = slotOf(b)
    if (!slot) continue
    if (!bySlot.has(slot)) bySlot.set(slot, [])
    bySlot.get(slot).push(b.name)
  }

  const legs = pickChain(LEG_CHAIN, bySlot, order)
  const arms = pickChain(ARM_CHAIN, bySlot, order)

  // Spine chain: every spine/chest bone, root-to-leaf. If the rig has a
  // distinct 'chest' bone it comes after the 'spine' bones in that order
  // naturally, since topoOrder is parent-before-child.
  const spineNames = [...(bySlot.get('spine') || []), ...(bySlot.get('chest') || [])]
  const spineChain = order.filter((b) => spineNames.includes(b.name)).map((b) => b.name)

  const hips = bySlot.get('hips')?.[0] || null
  const neck = bySlot.get('neck')?.[0] || null
  const head = bySlot.get('head')?.[0] || null

  // Left/right partner map, for mirroring (stage 2b) and for any pass that
  // needs "the other side's" bone (foot contact symmetry checks, etc).
  const pairs = new Map()
  for (const [slot, names] of bySlot) {
    const m = /^(.+)\.(L|R)$/.exec(slot)
    if (!m) continue
    const other = bySlot.get(`${m[1]}.${m[2] === 'L' ? 'R' : 'L'}`)
    if (other && other.length) pairs.set(names[0], other[0])
  }

  // Fingers: name+hierarchy based (classifyBone deliberately skips these).
  const isHand = (b) => {
    const slot = slotOf(b)
    return slot === 'hand.L' || slot === 'hand.R' || looksLikeHand(b)
  }
  const fingers = new Map() // 'L' | 'R' -> bone names
  for (const b of order) {
    if (!b.isBone) continue
    const info = fingerInfo(b, isHand)
    if (!info) continue
    // Side comes from whichever hand slot sits above this bone in the chain.
    let side = null
    for (let p = b; p; p = p.parent) {
      if (bySlot.get('hand.L')?.includes(p.name)) { side = 'L'; break }
      if (bySlot.get('hand.R')?.includes(p.name)) { side = 'R'; break }
    }
    if (!side) continue
    if (!fingers.has(side)) fingers.set(side, [])
    fingers.get(side).push(b.name)
  }

  const missing = []
  for (const slot of CORE_SLOTS) {
    if (slot === 'spine' ? spineChain.length === 0 : !bySlot.get(slot)?.length) missing.push(slot)
  }
  if (missing.some((m) => m.startsWith('foot'))) warnings.push('No feet found on this rig — foot planting, levelling and ground contact are disabled.')
  if (missing.some((m) => m.startsWith('upperLeg') || m.startsWith('lowerLeg'))) warnings.push('No legs found on this rig — root-motion-from-feet and leg-only speed are disabled.')
  if (!hips) warnings.push('No hips/pelvis bone found — facing and grounding use the lowest bone instead.')

  const byName = new Map()
  for (const b of order) {
    byName.set(b.name, {
      name: b.name,
      parent: b.parent && byNameRaw.has(b.parent.name) ? b.parent.name : null,
      children: (b.children || []).filter((c) => byNameRaw.has(c.name)).map((c) => c.name),
      slot: slotOf(b),
      restQuat: toQuat(b.quaternion),
      restPos: toVec3(b.position),
      loadRestQuat: loadRest?.quats?.get(b) ? toQuat(loadRest.quats.get(b)) : null,
      loadRestPos: loadRest?.pos?.get(b) ? toVec3(loadRest.pos.get(b)) : null,
      length: boneLength(b, (b.children || []).find((c) => byNameRaw.has(c?.name))?.name, byNameRaw),
      bone: b, // live reference (THREE.Bone) — needed by IK/limit passes that must drive real world matrices
    })
  }

  return {
    byName,
    order: order.map((b) => b.name),
    bySlot,
    chains: { legs, arms },
    spineChain,
    neck,
    head,
    hips,
    pairs,
    fingers,
    missing,
    warnings,
  }
}
