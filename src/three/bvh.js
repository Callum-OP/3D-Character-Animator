// ---------------------------------------------------------------------------
// BVH mocap import + retargeting
//
import * as THREE from 'three'

// A BVH carries its own skeleton (hierarchy + motion) that rarely matches the
// character's rig. We RETARGET the motion onto the character.
//
// We do REST-RELATIVE retargeting: for each mapped bone we take the mocap bone's
// world-space rotation *relative to its own rest* and apply that same delta on
// top of the character bone's rest orientation (plus a rest-direction alignment
// so A-pose rigs follow T-pose mocap; see retargetParsed). This just adds the
// motion — unlike copying absolute orientation (three's SkeletonUtils), which
// snaps limbs to the mocap skeleton's axes and makes them point the wrong way.
//
// The hard part is the bone-name map. Different pipelines share no substrings
// (for example "LeftForeArm", "LeftElbow", "DEF-forearm.L"), so plain string
// matching fails. Instead we classify every bone into a canonical
// HUMANOID SLOT (by keyword + side) and join the two skeletons on those slots.
// The user can then fix any slot by hand before retargeting.
//
// BVHLoader + SkeletonUtils are code-split (dynamic import); they only load when
// the user imports mocap.
// ---------------------------------------------------------------------------

// Canonical humanoid slots, in a sensible display order. Keys with .L/.R are the
// sided limbs.
export const HUMANOID_SLOTS = [
  { key: 'hips', label: 'Hips' },
  { key: 'spine', label: 'Spine' },
  { key: 'chest', label: 'Chest' },
  { key: 'neck', label: 'Neck' },
  { key: 'head', label: 'Head' },
  { key: 'shoulder.L', label: 'Shoulder L' },
  { key: 'upperArm.L', label: 'Upper arm L' },
  { key: 'lowerArm.L', label: 'Forearm L' },
  { key: 'hand.L', label: 'Hand L' },
  { key: 'shoulder.R', label: 'Shoulder R' },
  { key: 'upperArm.R', label: 'Upper arm R' },
  { key: 'lowerArm.R', label: 'Forearm R' },
  { key: 'hand.R', label: 'Hand R' },
  { key: 'upperLeg.L', label: 'Thigh L' },
  { key: 'lowerLeg.L', label: 'Shin L' },
  { key: 'foot.L', label: 'Foot L' },
  { key: 'toe.L', label: 'Toe L' },
  { key: 'upperLeg.R', label: 'Thigh R' },
  { key: 'lowerLeg.R', label: 'Shin R' },
  { key: 'foot.R', label: 'Foot R' },
  { key: 'toe.R', label: 'Toe R' },
]

// Detect which body side a bone name refers to ('L' | 'R' | '').
export function detectSide(n) {
  if (/right/.test(n)) return 'R'
  if (/left/.test(n)) return 'L'
  // .r / _r / -r / space r  (as a delimited token), and leading "r." etc.
  if (/[._\- ]r([._\- 0-9]|$)/.test(n) || /(^|[^a-z])r[._\-]/.test(n)) return 'R'
  if (/[._\- ]l([._\- 0-9]|$)/.test(n) || /(^|[^a-z])l[._\-]/.test(n)) return 'L'
  return ''
}

// Classify a bone name into a canonical slot key, or null if it isn't a core
// humanoid bone (fingers, twist/volume correctives, facial bones, sockets etc.
// are skipped). Order matters: more specific keywords are tested before generic
// ones. Keyword tests run on a separator-collapsed copy so "upper_arm_l",
// "UpperArm.L" and "upperarm_l_015" all read the same.
export function classifyBone(rawName) {
  const n = rawName.toLowerCase()
  const c = n.replace(/[ _.:-]/g, '') // collapsed for keyword tests
  const side = detectSide(n)
  const sided = (base) => (side ? `${base}.${side}` : null) // needs a side to place

  // Skip fingers / twist / helper bones outright.
  if (/thumb|index|middle|ring|pinky|pinkie|little|finger|twist|palm|metacarpal/.test(n)) return null
  // Facial bones ("eye_ball" must not read as a toe), correctives, attachments.
  // "face" also excludes rigs that carry a separate face-direction/orientation
  // helper bone (not a deforming joint) alongside the real Head bone.
  if (/eye|jaw|tongue|teeth|breast|cheek|brow|lip|nose|hair|face/.test(n)) return null
  if (/(^|_)vol(ume)?(_|$)|cloth|socket|weapon|(^|_)ik(_|$)|_end(_\d+)*$/.test(n)) return null

  // Legs & feet (before generic torso).
  if (/toe|toebase|ball/.test(c)) return sided('toe')
  if (/foot|ankle/.test(c)) return sided('foot')
  if (/upleg|upperleg|thigh/.test(c)) return sided('upperLeg')
  // A SIDED "hip" (LeftHip/RightHip) is the thigh in many BVH rigs — only the
  // unsided Hips/pelvis is the root (handled far below).
  if (side && /hip/.test(c)) return sided('upperLeg')
  if (/lowerleg|shin|calf|knee/.test(c)) return sided('lowerLeg')
  if (/leg/.test(c)) return sided('lowerLeg') // plain "leg" (e.g. LeftLeg = shin)

  // Arms & hands.
  if (/forearm|lowerarm|elbow/.test(c)) return sided('lowerArm')
  if (/shoulder|clavicle|collar/.test(c)) return sided('shoulder')
  if (/hand|wrist/.test(c)) return sided('hand')
  if (/arm/.test(c)) return sided('upperArm') // after forearm/shoulder handled

  // Torso / head (usually unsided).
  if (/head/.test(c)) return 'head'
  if (/neck/.test(c)) return 'neck'
  if (!side && /chest|upperchest/.test(c)) return 'chest'
  if (/spine|torso|abdomen/.test(c)) return 'spine'
  if (/hip|pelvis|root/.test(c)) return 'hips'

  return null
}

// How good a match a bone name is for a slot. Rigify DEF- (deform) bones beat
// everything; a real pelvis ("hips"/"pelvis") beats a root-ish fallback like
// "_rootJoint" or "root" — those sit at the ground/armature origin, and hip
// mocap applied there swings the whole body around the wrong pivot.
function slotQuality(key, name) {
  const def = /^def-/i.test(name) ? 2 : 0
  const corrective = /(?:^|[_-])(?:fix|armor)(?:[_-]|\d|$)/i.test(name) ? -2 : 0
  if (key === 'hips') return def + corrective + (/hip|pelvis/i.test(name) ? 2 : 1)
  return def + corrective + 2
}

// Best bone per slot, keyed by slot. Multi-bone spine chains are resolved by
// hierarchy order: the first spine bone fills 'spine' and (when the rig has no
// explicit chest bone) the last one fills 'chest' — Spine/Spine1/Spine2
// and game rigs' spine_01..spine_05 both land sensibly.
function firstBySlot(names) {
  const out = {}
  const quality = {}
  const spines = []
  for (const name of names) {
    const key = classifyBone(name)
    if (!key) continue
    if (key === 'spine') spines.push(name)
    const q = slotQuality(key, name)
    if (!(key in out) || q > quality[key]) {
      out[key] = name
      quality[key] = q
    }
  }
  const anatomicalSpines = spines.filter((s) => !/(?:^|[_-])(?:fix|armor)(?:[_-]|\d|$)/i.test(s))
  const defSpines = anatomicalSpines.filter((s) => /^def-/i.test(s))
  const chain = defSpines.length ? defSpines : anatomicalSpines.length ? anatomicalSpines : spines
  if (chain.length) {
    out.spine = chain[0] // names arrive parent-first, so [0] is the lowest
    if (!out.chest && chain.length > 1) out.chest = chain[chain.length - 1]
  }
  return out
}

// Follow a chain of bones that each have exactly one (in-skeleton) child,
// stopping at a branch point or a dead end. Used by guessSlotsByHierarchy to
// walk spines, necks, arms and legs without caring what anything is named.
function singleChildChain(start, bones) {
  const chain = []
  let cur = start
  while (cur) {
    chain.push(cur)
    const kids = cur.children.filter((c) => bones.includes(c))
    if (kids.length !== 1) break
    cur = kids[0]
  }
  return chain
}

// Spread a chain of bones (in parent-to-child order) across a canonical
// template of slot names, e.g. 4 arm bones -> [shoulder, upperArm, lowerArm,
// hand]. Shorter chains skip the least essential slots first (the template is
// ordered so the middle entries are dropped before the ends): a 3-bone arm
// with no separate shoulder still lands upperArm/lowerArm/hand correctly.
function assignChainToTemplate(chain, template, side, assign) {
  const n = chain.length
  if (n === 0) return
  for (let i = 0; i < n; i++) {
    const ti = n >= template.length ? Math.round((i * (template.length - 1)) / (n - 1)) : i
    const key = side ? `${template[ti]}.${side}` : template[ti]
    assign(key, chain[i])
  }
}

// End of the settled run from `start` (see singleChildChain) — the bone
// where a branch either forks again or stops. Comparisons use THIS instead
// of `start` itself because some rigs put a joint's actual bone-length on
// its CHILD's translation and only a rotation on the joint itself, so the
// immediate child can sit at (essentially) the same position as its parent —
// the real up/down or left/right divergence only shows up once the chain
// has actually gone somewhere.
function chainEnd(start, bones) {
  const chain = singleChildChain(start, bones)
  return chain[chain.length - 1]
}

// Pick whichever of X or Z shows the bigger spread across a set of world
// positions. Left/right isn't always on the same axis — BVH-style
// rigs conventionally split on X, but plenty of others (this function was
// hardened against a Minecraft-style rig that does) split on Z instead.
function lateralAxis(positions) {
  const xs = positions.map((p) => p.x)
  const zs = positions.map((p) => p.z)
  const spreadX = Math.max(...xs) - Math.min(...xs)
  const spreadZ = Math.max(...zs) - Math.min(...zs)
  return spreadZ > spreadX ? 'z' : 'x'
}

// Total number of other bones hanging off `bone` (its full subtree, not
// just direct children). Used to tell a real limb/torso continuation apart
// from a decorative one-off bone that happens to sit at a similar height or
// side — a stray fringe/antenna/jiggle bone parented at the wrong level
// might reach just as high, or just as far sideways, as the real chest or
// arm, but it won't have anywhere near as much hanging off it.
function countDescendants(bone, bones) {
  let n = 0
  const stack = bone.children.filter((c) => bones.includes(c))
  while (stack.length) {
    const cur = stack.pop()
    n++
    for (const c of cur.children) if (bones.includes(c)) stack.push(c)
  }
  return n
}


// hierarchy and rest-pose positions — rather than bone names. This is the
// fallback used when a skeleton's bones carry no usable names at all
// ("Bone01", "Joint_3", numeric BVH/GLTF exports, …), so retargeting still
// has a starting point instead of forcing the user to map every slot by
// hand.
//
// Assumptions (true of essentially every humanoid rig, mocap or character
// model alike): walking down from the topmost bone through any single-child
// "pass-through" joints (a root-motion bone above the real pelvis, etc.)
// eventually reaches the hips — the first real branch point, or a dead end
// if there isn't one. From there, one branch goes up (spine) and, usually,
// two go down (legs, split left/right). The spine ends at another branch
// point (chest) with one branch going further up (neck/head) and two going
// sideways (arms, split left/right). All comparisons use the world position
// of where each branch actually settles (chainEnd), and whichever of X/Z has
// the bigger spread is treated as "sideways" for that branch point, so this
// works whether a rig encodes bone length in the joint's own offset or
// pushes it onto a child, and whichever axis a given rig treats as left/right.
// Anything that doesn't fit this shape is simply left unassigned — the
// caller/user fills those gaps in by hand.
export function guessSlotsByHierarchy(bones) {
  const out = {}
  if (!bones || bones.length === 0) return out

  // BVH "End Site" placeholders (chain terminators with no animation of
  // their own) all share the literal name "ENDSITE" — and some exporters
  // produce other duplicate names too. Since a guessed slot is later looked
  // up BY NAME, assigning one of these is ambiguous: it silently resolves to
  // whichever same-named bone comes first, so every slot that lands on a
  // shared name ends up pointing at the exact same physical bone. Strip
  // those out and only reason about uniquely-named, real bones.
  const nameCount = new Map()
  for (const b of bones) nameCount.set(b.name, (nameCount.get(b.name) || 0) + 1)
  // Cloth/physics-sim strands ("cloth_0114_012" and the like) are real bones
  // the model can still pose, but they're noise for figuring out the
  // ANATOMY: a skirt or cape can easily out-number and out-branch the actual
  // skeleton (dozens of near-identical 2-bone dangly chains), which throws
  // off "biggest subtree" / "most children" comparisons below if they're
  // left in the running.
  const CLOTH_RE = /^cloth[-_]/i
  const real = bones.filter(
    (b) => b.name && b.name !== 'ENDSITE' && nameCount.get(b.name) === 1 && !CLOTH_RE.test(b.name),
  )
  if (real.length === 0) return out

  const topRoot = real.find((b) => !b.parent || !real.includes(b.parent)) || real[0]
  topRoot.updateWorldMatrix(true, true)

  const worldPos = new Map()
  for (const b of real) worldPos.set(b, b.getWorldPosition(new THREE.Vector3()))

  const used = new Set()
  const assign = (key, bone) => {
    if (!bone || used.has(bone) || out[key]) return
    out[key] = bone.name
    used.add(bone)
  }

  // Walk through any single-child pass-through bones above the real hips
  // (a "root motion" bone, an armature wrapper joint, etc.) to find the
  // actual pelvis: the first branch point, or a dead end if none exists.
  const hipsChain = singleChildChain(topRoot, real)
  const hips = hipsChain[hipsChain.length - 1]
  assign('hips', hips)

  // Split the hips' direct children into "settles upward" (spine) vs.
  // "settles downward" (legs) by comparing each branch's chain-end Y
  // against the hips itself.
  const hipsY = worldPos.get(hips).y
  const hipsKids = hips.children.filter((c) => real.includes(c))
  const hipsBranches = hipsKids.map((k) => ({ bone: k, end: chainEnd(k, real) }))
  const spineCandidates = hipsBranches.filter((b) => worldPos.get(b.end).y >= hipsY - 1e-4).map((b) => b.bone)
  const legCandidates = hipsBranches.filter((b) => worldPos.get(b.end).y < hipsY - 1e-4).map((b) => b.bone)

  // Legs: left/right by whichever axis actually separates them (leave
  // unsplit if there aren't two).
  const legTemplate = ['upperLeg', 'lowerLeg', 'foot', 'toe']
  if (legCandidates.length >= 1) {
    const ax = lateralAxis(legCandidates.map((k) => worldPos.get(chainEnd(k, real))))
    legCandidates.sort((a, b) => worldPos.get(chainEnd(a, real))[ax] - worldPos.get(chainEnd(b, real))[ax])
    assignChainToTemplate(singleChildChain(legCandidates[0], real), legTemplate, 'L', assign)
    if (legCandidates.length >= 2) {
      const right = legCandidates[legCandidates.length - 1]
      assignChainToTemplate(singleChildChain(right, real), legTemplate, 'R', assign)
    }
  }

  // Spine: walk up from the hips along single-child bones until a branch
  // (the chest, where the neck and both arms split off) or a dead end. When
  // several branches "settle upward", prefer whichever has the richest
  // subtree hanging off it (the real torso continues on to a full chest,
  // arms, head and fingers) rather than whichever simply reaches highest —
  // a decorative bone (a stray fringe/collar/hair bone parented straight off
  // the hips) can easily sit higher than the real chest while having almost
  // nothing attached to it, and picking by height alone latches onto that
  // instead. Height only breaks a tie between two similarly-rich branches.
  if (spineCandidates.length > 0) {
    spineCandidates.sort((a, b) => {
      const byRichness = countDescendants(chainEnd(b, real), real) - countDescendants(chainEnd(a, real), real)
      if (byRichness !== 0) return byRichness
      return worldPos.get(chainEnd(b, real)).y - worldPos.get(chainEnd(a, real)).y
    })
    const spineChain = singleChildChain(spineCandidates[0], real)
    assign('spine', spineChain[0])
    if (spineChain.length > 1) assign('chest', spineChain[spineChain.length - 1])
    const chest = spineChain[spineChain.length - 1]
    resolveNeckAndArms(chest, real, worldPos, assign)
  }

  return out
}

// From the chest, repeatedly resolve each fork into "continues the torso
// centrally" (neck) vs "peels off sideways" (an arm) until there's nowhere
// left to fork — most rigs only need to do this once (chest -> neck + both
// arms as direct siblings), but some non-standard exports attach the two
// arms at different depths (one straight off the chest, the other a level
// or two further up whatever the chest's "central" continuation is), so
// this keeps going instead of assuming the first fork is the only one.
// Ranks candidates by |lateral offset| together with how much hangs off
// them (countDescendants), since a stray decorative bone (collar, breast,
// hair) can have a similar sideways offset to a real arm but nowhere near
// as much attached to it — fingers, a forearm/hand chain, etc.
function resolveNeckAndArms(chest, real, worldPos, assign) {
  const armTemplate = ['shoulder', 'upperArm', 'lowerArm', 'hand']
  const foundArms = [] // up to 2: { bone, axisPos }
  let cur = chest
  let guard = 0
  while (cur && guard++ < 12) {
    const kids = cur.children.filter((c) => real.includes(c))
    if (kids.length === 0) break
    if (kids.length === 1) {
      cur = kids[0] // still just a pass-through joint — keep walking
      continue
    }
    const info = kids.map((k) => ({ bone: k, end: chainEnd(k, real) }))
    const ax = lateralAxis(info.map((i) => worldPos.get(i.end)))
    const curAxisPos = worldPos.get(cur)[ax]
    const ranked = info
      .map((i) => ({
        bone: i.bone,
        axisPos: worldPos.get(i.end)[ax],
        lateral: Math.abs(worldPos.get(i.end)[ax] - curAxisPos),
        richness: countDescendants(i.bone, real),
      }))
      .sort((a, b) => b.lateral * (1 + b.richness) - a.lateral * (1 + a.richness))

    let central = null
    for (const cand of ranked) {
      // An arm sits off to one side; don't take a second one on the SAME
      // side (that's almost always something else — a breast/collar bone
      // sitting near an already-found arm, not a second limb).
      const sameSideTaken = foundArms.some((a) => Math.sign(a.axisPos - curAxisPos || 1) === Math.sign(cand.axisPos - curAxisPos || 1))
      if (cand.lateral > 0.02 && foundArms.length < 2 && !sameSideTaken) {
        foundArms.push(cand)
      } else if (!central) {
        central = cand // whatever's left over/unclaimed continues the torso
      }
    }
    if (!central) break
    cur = central.bone
  }

  if (cur && cur !== chest) {
    const neckChain = singleChildChain(cur, real)
    assign(neckChain.length > 1 ? 'neck' : 'head', neckChain[0])
    if (neckChain.length > 1) assign('head', neckChain[neckChain.length - 1])
  }

  foundArms.sort((a, b) => a.axisPos - b.axisPos)
  if (foundArms.length >= 1) {
    assignChainToTemplate(singleChildChain(foundArms[0].bone, real), armTemplate, 'L', assign)
  }
  if (foundArms.length >= 2) {
    const right = foundArms[foundArms.length - 1]
    assignChainToTemplate(singleChildChain(right.bone, real), armTemplate, 'R', assign)
  }
}

// Build a bone.name -> canonical slot map from a skeleton's SHAPE alone
// (guessSlotsByHierarchy), for callers that classify a MODEL'S OWN bones by
// role — the Body Parts overlay, limb limits, IK chain roles — rather than
// matching two skeletons' names against each other like retargeting does.
// Some exports (Sketchfab/game-engine hex-named rigs — "bone_0059_0312" and
// the like) carry no naming signal at all, so classifyBone(name) returns null
// for literally every bone; without a fallback, such a model gets no Body
// Parts regions and no IK move chains anywhere; a rig with recognizable bone
// names works fine, so this only kicks in once classifyBone already
// found too little to work with (same "< 4 slots" threshold classifyOrGuess
// uses below). Callers should still try classifyBone(bone.name) FIRST and only
// consult this map for bones that come back null — it only ever names one
// bone per canonical slot (see guessSlotsByHierarchy), while classifyBone can
// (and for well-named rigs, should) classify many bones into the same slot
// (every spine vertebra, say).
export function buildSlotFallbackMap(bones) {
  const byName = new Map()
  if (!bones || bones.length === 0) return byName
  const names = bones.map((b) => b.name)
  if (Object.keys(firstBySlot(names)).length >= 4) return byName // names already carry enough signal
  const guessed = guessSlotsByHierarchy(bones)
  for (const [slotKey, boneName] of Object.entries(guessed)) byName.set(boneName, slotKey)
  return byName
}

// Classify a skeleton's bones into slots by name; if that finds too few
// (generic/anonymous bone names — a common problem for some character models, 
// e.g. "Bone_01", "Bone_02"),
// then fall back to guessing the rest from the skeleton's shape. Returns the slot
// map plus which keys were filled by the position guess rather than a name.
// Slot matching reads bone names parent-first (the first spine bone found is the lowest). A loaded model lists its
// bones in skin order, which can put Spine2 before Spine (or start at a fingertip), and then the chest was matched to
// the lower spine and the back folded over. When the bones themselves are known, order the names by depth (stable,
// so siblings keep their order).
function parentFirst(names, boneObjs) {
  if (!boneObjs?.length) return names
  const depth = new Map()
  for (const b of boneObjs) {
    let d = 0
    for (let p = b.parent; p; p = p.parent) d++
    if (b.name && !depth.has(b.name)) depth.set(b.name, d)
  }
  return names
    .map((name, i) => ({ name, i, d: depth.has(name) ? depth.get(name) : Infinity }))
    .sort((a, b) => a.d - b.d || a.i - b.i)
    .map((x) => x.name)
}

function classifyOrGuess(names, boneObjs) {
  const map = firstBySlot(names)
  const guessedKeys = new Set()
  if (boneObjs && boneObjs.length && Object.keys(map).length < 4) {
    const guessed = guessSlotsByHierarchy(boneObjs)
    for (const key of Object.keys(guessed)) {
      if (!map[key]) {
        map[key] = guessed[key]
        guessedKeys.add(key)
      }
    }
  }
  return { map, guessedKeys }
}

// Build the initial slot mapping (auto-guess) between a target rig and a mocap
// skeleton: [{ key, label, target, source, guessed }].
//
// `targetBones`/`sourceBones` (optional) are the live THREE.Bone arrays for
// each skeleton. When a skeleton's bone NAMES don't yield enough recognizable
// slots — generic/numeric names, a custom pipeline, an anonymised export,
// etc. — we fall back to guessSlotsByHierarchy to fill in the gaps from bone
// positions instead, on WHICHEVER side needs it (the mocap file, the
// character rig, or both), and flag which slots were filled that way
// (`guessed: true`) so the mapping editor can prompt the user to double-check
// them. Slots the name pass DID find always win; the position guess only
// ever fills in what's missing, and simply leaves a slot blank if it can't
// confidently place it (rather than guessing badly) — the same "make do with
// what's there" behaviour the mapping editor already relies on for
// hand-fixing a mapping.
export function buildSlotMapping(targetNames, sourceNames, targetBones, sourceBones) {
  const { map: t, guessedKeys: tGuessed } = classifyOrGuess(parentFirst(targetNames, targetBones), targetBones)
  const { map: s, guessedKeys: sGuessed } = classifyOrGuess(parentFirst(sourceNames, sourceBones), sourceBones)
  return HUMANOID_SLOTS.map((slot) => ({
    key: slot.key,
    label: slot.label,
    target: t[slot.key] || '',
    source: s[slot.key] || '',
    guessed: tGuessed.has(slot.key) || sGuessed.has(slot.key),
  }))
}

// Normalize a bone name for direct matching across conventions: drop case, the
// DEF- and namespace prefixes, separators, and a trailing "bb" marker. So
// "spine2_bb_" ~ "Spine2", "lefthandindex1_bb_" ~ "LeftHandIndex1", and
// "rig:LeftArm" ~ "leftarm", "mixamorigSpine1" ~ "Spine1".
function normBoneName(n) {
  return n
    .toLowerCase()
    .replace(/^[^:]+:/, '')
    .replace(/^def-/, '')
    // Mixamo's prefix with no separator after it ("mixamorigSpine1", as FBX files often name them)
    .replace(/^mixamorig\d*/, '')
    .replace(/[ _.:-]/g, '')
    .replace(/bb$/, '')
}

// Some FBX→glTF pipelines append "_0NN" uniquifying suffixes to bone names;
// strip them so those rigs still name-match.
function stripUniqueSuffix(n) {
  return n.replace(/_0\d+$/, '')
}

function fingerSlot(name) {
  const n = name.toLowerCase()
  if (/metacarpal|palm|_end/.test(n)) return null
  const side = detectSide(n)
  const finger = /(thumb|index|middle|ring|pinky|little)/.exec(n)
  if (!side || !finger) return null
  const segment = new RegExp(`${finger[0]}[^0-9]*0?([1-4])(?:[^0-9]|$)`).exec(n)?.[1] || '1'
  return `${finger[0]}.${side}.${segment}`
}

// Direct name match across the whole skeleton (exact, then normalized, then
// normalized with the Sketchfab suffix stripped). Catches every bone when the
// two rigs share a naming scheme — including fingers and multi-bone spine
// chains the 21 canonical slots can't represent.
export function buildNameMatch(targetBones, sourceBones) {
  const byNorm = new Map()
  const byFinger = new Map()
  for (const sb of sourceBones) {
    const k = normBoneName(sb)
    if (!byNorm.has(k)) byNorm.set(k, sb)
    const finger = fingerSlot(sb)
    if (finger && !byFinger.has(finger)) byFinger.set(finger, sb)
  }
  const names = {}
  for (const tb of targetBones) {
    if (sourceBones.includes(tb)) {
      names[tb] = tb
      continue
    }
    const m =
      byNorm.get(normBoneName(tb)) ||
      byNorm.get(normBoneName(stripUniqueSuffix(tb))) ||
      byFinger.get(fingerSlot(tb))
    if (m) names[tb] = m
  }
  return names
}

// Merge the auto name-match with the (possibly hand-edited) slot mapping into
// retargetClip's { names, hip }. Slots win for the core bones they cover: a
// filled slot sets/overrides the mapping; a slot whose mocap side was cleared
// removes it (so you can explicitly un-map a core bone).
export function mergeNames(autoNames, slots) {
  const names = { ...(autoNames || {}) }
  let hip = null
  for (const s of slots) {
    if (s.target && s.source) {
      names[s.target] = s.source
      if (s.key === 'hips') hip = s.source
    } else if (s.target && !s.source) {
      delete names[s.target]
    }
  }
  return { names, hip }
}

// Parse a BVH File into { skeleton, clip, bones, name }. No retargeting yet — the
// UI shows the mapping editor first.
export async function parseBVH(file) {
  const { BVHLoader } = await import('three/examples/jsm/loaders/BVHLoader.js')
  let text = await file.text()
  const marker = /^# AnimareRestPose(?: (.*))?\r?$/m.exec(text)
  let restPose = null
  if (marker) {
    try {
      restPose = JSON.parse(marker[1])
      if (!restPose || typeof restPose !== 'object') throw new Error('Invalid rest pose')
    } catch {
      throw new Error('The BVH contains an invalid Animare rest pose.')
    }
    text = text.replace(marker[0], '')
  }
  const result = new BVHLoader().parse(text)
  if (!result || !result.clip || !result.skeleton) {
    throw new Error('Could not parse this BVH file.')
  }
  return {
    skeleton: result.skeleton,
    clip: result.clip,
    bones: result.skeleton.bones.map((b) => b.name),
    name: file.name.replace(/\.bvh$/i, ''),
    restPose,
  }
}

// Which way does this character face, as a yaw about world Y measured from +Z
// (the way BVH data faces)? Read from the rest pose's left/right bone pairs — the
// character's left side points along its forward × up, so a character facing +Z
// has its left on +X. Returns 0 (assume +Z) when no left/right pair can be found
// or the character is within a few degrees of +Z, so ordinary characters get
// exactly what they got before.
//
// Mocap is authored facing +Z. Without this, a character that is actually
// authored facing -Z (VRM 0.x and many Blender/Sketchfab exports, or one turned
// around in the scene) gets the motion applied in world space: arms and legs
// swing to its back instead of its front.
const FACING_SNAP = (12 * Math.PI) / 180
export function detectFacingYaw(tgtBones, restP, preferred = null, snap = true) {
  const fallback = buildSlotFallbackMap(tgtBones)
  const slotOf = (b) => classifyBone(b.name) || fallback.get(b.name) || null
  const bySlot = new Map()
  const consider = (b) => {
    const slot = slotOf(b)
    if (slot && !bySlot.has(slot)) bySlot.set(slot, b)
  }
  // Bones the mapping actually drives win over lookalikes (twist/helper bones).
  if (preferred) for (const b of preferred) consider(b)
  for (const b of tgtBones) consider(b)
  for (const base of ['upperLeg', 'upperArm', 'shoulder', 'foot', 'hand']) {
    const left = bySlot.get(`${base}.L`)
    const right = bySlot.get(`${base}.R`)
    const pl = left && restP.get(left)
    const pr = right && restP.get(right)
    if (!pl || !pr) continue
    const lx = pl.x - pr.x
    const lz = pl.z - pr.z
    if (Math.hypot(lx, lz) < 0.02) continue // pair is not spread sideways — no signal
    // forward = left × up = (-lz, 0, lx)
    const yaw = Math.atan2(-lz, lx)
    return snap && Math.abs(yaw) < FACING_SNAP ? 0 : yaw
  }
  return 0
}

// Retarget a parsed BVH onto the model using a confirmed name map. Returns
// { clip, matched, total }; the clip has plain `Bone.quaternion` tracks plus a
// `.position` track on the hip bone carrying the mocap's root translation
// (scaled to the character's hip height), and plays on the model.root mixer.
//
// On top of the rest-relative delta, each mapped bone gets a REST ALIGNMENT:
// the world rotation that swings its rest bone direction onto the source's
// rest bone direction. That way an A-pose character correctly follows T-pose
// mocap (without it, the A-pose arm droop is baked into every frame). A yaw
// correction from the hip's first frame keeps the character facing where its
// rest pose faces, even when the mocap data faces sideways. The whole motion is
// also turned to the direction the character itself faces (see detectFacingYaw),
// so characters authored facing -Z or turned around still swing their limbs to
// their FRONT.
export function retargetParsed(parsed, model, names, hip, clipName, { preserveFootRest = false } = {}) {
  const target = model.skinnedMeshes && model.skinnedMeshes[0]
  if (!target) throw new Error('This model has no skinned mesh to retarget mocap onto.')
  if (Object.keys(names).length === 0) {
    throw new Error('No bones are mapped — map at least the hips and a few limbs.')
  }

  const srcBones = parsed.skeleton.bones
  const srcByName = new Map(srcBones.map((b) => [b.name, b]))
  const updateSource = () => srcBones[0].updateWorldMatrix(false, true)
  const tgtBones = model.bones && model.bones.length ? model.bones : target.skeleton.bones

  // Source rotation tracks (BVH shares one time array across channels).
  const srcTracks = []
  for (const tr of parsed.clip.tracks) {
    const m = /^(.+)\.quaternion$/.exec(tr.name)
    if (m && srcByName.has(m[1])) srcTracks.push({ bone: srcByName.get(m[1]), values: tr.values })
  }
  if (srcTracks.length === 0) throw new Error('This BVH has no rotation data.')
  // Source position tracks (usually just the root) — they carry the mocap's
  // world travel, which becomes the target hip's translation.
  const srcPosTracks = []
  for (const tr of parsed.clip.tracks) {
    const m = /^(.+)\.position$/.exec(tr.name)
    if (m && srcByName.has(m[1])) srcPosTracks.push({ bone: srcByName.get(m[1]), values: tr.values })
  }
  const times = parsed.clip.tracks.find((t) => /\.quaternion$/.test(t.name)).times
  const numFrames = times.length
  const restPose = parsed.restPose
  if (restPose) {
    const validVector = (v, size) => Array.isArray(v) && v.length === size && v.every(Number.isFinite)
    if (!validVector(restPose.root, 3) || !Array.isArray(restPose.rotations) ||
        restPose.rotations.length !== srcTracks.length ||
        !restPose.rotations.every((q) => validVector(q, 4) && q.some((v) => v !== 0))) {
      throw new Error('The BVH contains an invalid Animare rest pose.')
    }
  }

  // --- Rest world orientations & positions ---
  // BVH offsets cannot describe rest rotations. Our exports include that pose
  // separately; for other files retain the first-frame calibration heuristic.
  // A saved library rig (`useSourceRest`) already sits at its true rest pose, so its bones must NOT be re-posed
  // from the clip's first frame: that would make frame 0 the "rest" and bake the pose into every later frame.
  for (const [index, { bone, values }] of srcTracks.entries()) {
    if (parsed.useSourceRest) continue
    if (restPose) bone.quaternion.fromArray(restPose.rotations[index]).normalize()
    else bone.quaternion.set(values[0], values[1], values[2], values[3])
  }
  const origPos = new Map(srcPosTracks.map(({ bone }) => [bone, bone.position.clone()]))
  if (!parsed.useSourceRest) for (const { bone, values } of srcPosTracks) {
    bone.position.set(values[0], values[1], values[2])
  }
  if (restPose) srcBones[0].position.fromArray(restPose.root)
  srcBones[0].updateWorldMatrix(false, true)
  const restSrcW = new Map()
  const restSrcP = new Map()
  for (const b of srcBones) {
    restSrcW.set(b, b.getWorldQuaternion(new THREE.Quaternion()))
    restSrcP.set(b, b.getWorldPosition(new THREE.Vector3()))
  }
  // Leave the source skeleton back at true identity for everything below
  // (rest-direction alignment, yaw-fix, per-frame posing) that expects to
  // pose it explicitly itself. Position-tracked bones (normally just the
  // hip) go back to their ORIGINAL construction-time offset, not zero — for
  // the root that's conventionally (0,0,0) already, but this must not assume
  // that; it has to actually restore what BVHLoader put there.
  if (!parsed.useSourceRest) for (const b of srcBones) b.quaternion.identity()
  for (const { bone } of srcPosTracks) bone.position.copy(origPos.get(bone))
  srcBones[0].updateWorldMatrix(false, true)
  // For unannotated files the yaw-fix compares frame 0's hip orientation against raw
  // identity specifically (BVH's own "facing +Z" convention), NOT against
  // the frame-0-based restSrcW above — those are now the same thing for the
  // hip, which would silently zero out the yaw check. Capture it here, while
  // the skeleton is still sitting at identity.
  const identityHipW = hip && srcByName.has(hip) ? srcByName.get(hip).getWorldQuaternion(new THREE.Quaternion()) : null

  // Target rest = the pose the bones are in right now (the caller restores the
  // load-time rest first). Deliberately NOT skeleton.pose(): that rebuilds the
  // bind pose from inverse bind matrices in the skinned mesh's frame, which
  // tips the whole rig over when the armature sits under transformed parent
  // nodes (Sketchfab exports wrap models in rotated/scaled groups).
  model.root.updateMatrixWorld(true)
  const restTgtW = new Map()
  const restTgtL = new Map()
  const restTgtP = new Map()
  const parentRestW = new Map()
  for (const b of tgtBones) {
    restTgtW.set(b, b.getWorldQuaternion(new THREE.Quaternion()))
    restTgtL.set(b, b.quaternion.clone())
    restTgtP.set(b, b.getWorldPosition(new THREE.Vector3()))
    parentRestW.set(b, b.parent ? b.parent.getWorldQuaternion(new THREE.Quaternion()) : new THREE.Quaternion())
  }

  // Process parents before children so a bone's parent world is already known.
  const depthOf = (b) => {
    let d = 0
    let n = b.parent
    while (n) {
      d++
      n = n.parent
    }
    return d
  }
  const order = [...tgtBones].sort((a, b) => depthOf(a) - depthOf(b))
  const mapped = tgtBones.filter((b) => names[b.name] && srcByName.has(names[b.name]))
  const mappedSet = new Set(mapped)
  const out = new Map()
  for (const b of mapped) out.set(b, new Float32Array(numFrames * 4))

  // The mocap's world frame faces +Z; carry it into the direction this character
  // actually faces. `faceQ` turns source-world vectors into target-world ones.
  // Files that carry their exact rest pose (Animare BVH exports, saved library rigs) keep their own facing.
  const exactRest = !!restPose || !!parsed.useSourceRest
  const sourceYaw = exactRest ? detectFacingYaw(srcBones, restSrcP, null, false) : 0
  const faceQ = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), detectFacingYaw(tgtBones, restTgtP, mapped, !exactRest) - sourceYaw)
  const faceInv = faceQ.clone().invert()

  // --- Rest alignment (auto T-pose) ---
  // For each mapped bone, the world rotation swinging its rest bone direction
  // (towards its nearest mapped descendant) onto the source's rest direction.
  // With it, "source at rest" makes the character MIMIC the source's rest shape
  // instead of keeping its own — so A-pose rigs follow T-pose mocap correctly.
  const align = new Map()
  {
    const tDir = new THREE.Vector3()
    const sDir = new THREE.Vector3()
    // A bone can have more than one mapped branch below it — Hips leads to
    // BOTH the spine and the two thighs; Spine2/chest leads to BOTH the neck
    // and the two shoulders. Collect the first mapped bone on every branch
    // instead of stopping at whichever branch happens to be first in the
    // loaded file's children order (glTF/FBX exporters don't all preserve
    // Blender's creation order), then prefer the branch that continues the
    // same body region (torso -> spine/chest/neck/head before torso -> limb).
    // Anchoring a hip's rest alignment on a thigh instead of the spine bakes
    // a constant sideways tilt into the hips (and everything above them) on
    // every single frame — exactly the "one hip permanently cocked up" look.
    // Hands prefer the middle finger, whose direction is more stable than the short, angled thumb.
    const collectBranches = (node) => {
      const out = []
      const visit = (n) => {
        if (mappedSet.has(n)) {
          out.push(n)
          return
        }
        for (const c of n.children) visit(c)
      }
      for (const c of node.children) visit(c)
      return out
    }
    const branchRank = (parent, n) => {
      if (/^hand\./.test(classifyBone(parent.name) || '')) {
        const name = n.name.toLowerCase()
        if (/middle/.test(name)) return 0
        if (/index|ring|pinky|pinkie|little/.test(name)) return 1
        if (/thumb/.test(name)) return 2
      }
      const slot = classifyBone(n.name) || ''
      if (/^(spine|chest|neck|head)/.test(slot)) return 0
      if (/^(shoulder|upperArm)\./.test(slot)) return 1
      return 2
    }
    const fingerRank = (n) => {
      const f = (fingerSlot(n.name) || '').split('.')[0]
      const i = ['middle', 'ring', 'index', 'pinky', 'little', 'thumb'].indexOf(f)
      return i < 0 ? 9 : i
    }
    for (const b of mapped) {
      const branches = collectBranches(b)
      if (branches.length === 0) continue
      // A hand has several finger branches. Anchor it on the middle finger (it runs along the hand), never the
      // thumb, which points a different way and would twist the whole hand.
      const isHand = /^hand\./.test(classifyBone(b.name) || '')
      branches.sort((a, c) => (isHand ? fingerRank(a) - fingerRank(c) : branchRank(b, a) - branchRank(b, c)))
      const childT = branches[0]
      const srcBone = srcByName.get(names[b.name])
      const childS = srcByName.get(names[childT.name])
      if (!childS || childS === srcBone) continue
      tDir.copy(restTgtP.get(childT)).sub(restTgtP.get(b))
      sDir.copy(restSrcP.get(childS)).sub(restSrcP.get(srcBone)).applyQuaternion(faceQ)
      if (preserveFootRest && /^foot\./.test(classifyBone(b.name) || '')) {
        tDir.y = 0
        sDir.y = 0
      }
      if (tDir.lengthSq() < 1e-10 || sDir.lengthSq() < 1e-10) continue
      align.set(b, new THREE.Quaternion().setFromUnitVectors(tDir.normalize(), sDir.normalize()))
    }
    // A bone with no mapped child to aim at (the last finger bone or the head) used to be left UNaligned
    // while its parent was turned onto the source's direction, so on an A-pose clip the tip stayed in the rig's own
    // rest direction and snapped up/back against the rest of the chain. A BVH makes this common: its last joint is
    // an unnamed "End Site", so even a finger's last deforming bone has no mapped child. Such a bone follows the
    // same alignment as its nearest aligned mapped ancestor instead (it continues that bone's direction).
    for (const b of mapped) {
      // Toe bones retain their separate foot-rest retarget behavior.
      if (align.has(b) || /^toe\./.test(classifyBone(b.name) || '')) continue
      for (let p = b.parent; p; p = p.parent) {
        if (mappedSet.has(p) && align.has(p)) {
          align.set(b, align.get(p).clone())
          break
        }
      }
    }
    // Fingers move with their hand: every finger bone (tips and thumbs included) takes the HAND's alignment instead
    // of its own. Aligning each segment on its own swings it towards the source's finger shape by a different
    // amount than its parent, which bent fingertips (leaf bones had no alignment at all) and hooked the thumb away
    // from the hand even for a perfectly neutral clip. Sharing the hand's swing keeps the character's own finger
    // shape relative to its hand and lets the mocap's world-space deltas do the moving.
    for (const b of mapped) {
      if (!fingerSlot(b.name)) continue
      let p = b.parent
      while (p && !(mappedSet.has(p) && !fingerSlot(p.name))) p = p.parent
      const A = p && align.get(p)
      if (A) align.set(b, A.clone())
      else align.delete(b)
    }
    if (preserveFootRest) {
      // Keep the character's toe rest pose relative to the foot, just as fingers follow the hand.
      for (const b of mapped) {
        if (!/^toe\./.test(classifyBone(b.name) || '')) continue
        let p = b.parent
        while (p && !(mappedSet.has(p) && /^foot\./.test(classifyBone(p.name) || ''))) p = p.parent
        const A = p && align.get(p)
        if (A) align.set(b, A.clone())
        else align.delete(b)
      }
    }
  }

  // --- Yaw correction + hip translation setup (needs the frame-0 source pose) ---
  const srcHip = hip ? srcByName.get(hip) || null : null
  const tgtHip = srcHip ? mapped.find((b) => names[b.name] === hip) || null : null
  const yawFix = new THREE.Quaternion()
  let hipScale = 1
  const srcHipStart = new THREE.Vector3()
  const hipParentInv = new THREE.Matrix4()
  if (srcHip) {
    for (const { bone, values } of srcTracks) {
      bone.quaternion.set(values[0], values[1], values[2], values[3])
    }
    for (const { bone, values } of srcPosTracks) {
      bone.position.set(values[0], values[1], values[2])
    }
    updateSource()
    // How much the hips have yawed away from the mocap rest at frame 0 — undo
    // it so the character starts out facing wherever its rest pose faces.
    const d0 = (identityHipW || restSrcW.get(srcHip))
      .clone()
      .invert()
      .premultiply(srcHip.getWorldQuaternion(new THREE.Quaternion()))
    const fwd = new THREE.Vector3(0, 0, 1).applyQuaternion(d0)
    if (!exactRest && Math.abs(fwd.y) < 0.9) {
      // (skip when frame 0 has the body pitched vertical — yaw is meaningless)
      yawFix.setFromAxisAngle(new THREE.Vector3(0, 1, 0), -Math.atan2(fwd.x, fwd.z))
    }
    if (tgtHip) {
      if (restPose || parsed.useSourceRest) {
        srcHipStart.copy(restSrcP.get(srcHip))
        // The rest is the reference, so a first frame with the hips shifted over one foot keeps that shift. But a
        // file's rest can have been captured somewhere else in the scene (one preset's sat 6 m from its first frame),
        // which would start the clip that far from the character. A hip cannot get further than its own height from
        // where it stands without the feet moving, so past that the clip starts, along the ground, where the
        // character stands. Height still comes from the rest (a clip that starts crouched stays crouched).
        const first = srcHip.getWorldPosition(new THREE.Vector3())
        if (Math.hypot(first.x - srcHipStart.x, first.z - srcHipStart.z) > Math.max(srcHipStart.y, 0.01)) {
          srcHipStart.x = first.x
          srcHipStart.z = first.z
        }
      } else srcHip.getWorldPosition(srcHipStart)
      const tgtY = restTgtP.get(tgtHip).y
      hipScale = srcHipStart.y > 1e-4 && tgtY > 1e-4 ? tgtY / srcHipStart.y : 1
      if (tgtHip.parent) hipParentInv.copy(tgtHip.parent.matrixWorld).invert()
    }
  }
  const hipPos = tgtHip ? new Float32Array(numFrames * 3) : null

  const D = new THREE.Quaternion()
  const desired = new THREE.Quaternion()
  const scratch = new THREE.Quaternion()
  const curSrcW = new THREE.Quaternion()
  const computedW = new Map()
  const hipW = new THREE.Vector3()

  for (let i = 0; i < numFrames; i++) {
    // Pose the source skeleton at this frame.
    for (const { bone, values } of srcTracks) {
      const o = i * 4
      bone.quaternion.set(values[o], values[o + 1], values[o + 2], values[o + 3])
    }
    for (const { bone, values } of srcPosTracks) {
      const o = i * 3
      bone.position.set(values[o], values[o + 1], values[o + 2])
    }
    updateSource()

    // Hip translation: source hip movement since frame 0, scaled to the
    // character's hip height, yaw-corrected, re-anchored on the target hip's
    // rest position, then expressed in the hip's parent space.
    if (hipPos) {
      srcHip.getWorldPosition(hipW).sub(srcHipStart).multiplyScalar(hipScale).applyQuaternion(yawFix).applyQuaternion(faceQ)
      hipW.add(restTgtP.get(tgtHip)).applyMatrix4(hipParentInv)
      const o = i * 3
      hipPos[o] = hipW.x
      hipPos[o + 1] = hipW.y
      hipPos[o + 2] = hipW.z
    }

    computedW.clear()
    for (const b of order) {
      const parentW = (b.parent && computedW.get(b.parent)) || parentRestW.get(b)
      let localQ
      const srcBone = srcByName.get(names[b.name])
      if (srcBone) {
        srcBone.getWorldQuaternion(curSrcW)
        // delta = curSrc * restSrc⁻¹  (world-space rotation since the mocap rest)
        D.copy(restSrcW.get(srcBone)).invert().premultiply(curSrcW)
        // desiredWorld = yawFix * (face * delta * face⁻¹) * align * restTargetWorld
        // — the mocap's world-space delta, re-expressed in the direction the character faces
        desired.copy(yawFix).multiply(faceQ).multiply(D).multiply(faceInv)
        const A = align.get(b)
        if (A) desired.multiply(A)
        desired.multiply(restTgtW.get(b))
        // localRotation = parentWorld⁻¹ * desiredWorld
        localQ = scratch.copy(parentW).invert().multiply(desired).clone()
      } else {
        localQ = restTgtL.get(b) // unmapped bones hold their rest pose
      }
      computedW.set(b, new THREE.Quaternion().copy(parentW).multiply(localQ))

      const arr = out.get(b)
      if (arr) {
        const o = i * 4
        let { x, y, z, w } = localQ
        // Keep quaternions in the same hemisphere as the previous frame so the
        // mixer's slerp doesn't take the long way round (avoids popping).
        if (i > 0 && x * arr[o - 4] + y * arr[o - 3] + z * arr[o - 2] + w * arr[o - 1] < 0) {
          x = -x
          y = -y
          z = -z
          w = -w
        }
        arr[o] = x
        arr[o + 1] = y
        arr[o + 2] = z
        arr[o + 3] = w
      }
    }
  }

  // Leave the character back in its rest pose.
  for (const b of tgtBones) b.quaternion.copy(restTgtL.get(b))
  model.root.updateMatrixWorld(true)

  const outTimes = Array.from(times)
  const tracks = []
  for (const [b, values] of out) {
    // FBX rigs can contain multiple same-named bone nodes; bind to the exact
    // skeleton bone whenever name lookup would resolve to a different object.
    const nodeName = model.root.getObjectByName(b.name) === b ? b.name : b.uuid
    tracks.push(new THREE.QuaternionKeyframeTrack(nodeName + '.quaternion', outTimes, Array.from(values)))
  }
  if (hipPos) {
    const nodeName = model.root.getObjectByName(tgtHip.name) === tgtHip ? tgtHip.name : tgtHip.uuid
    tracks.push(new THREE.VectorKeyframeTrack(nodeName + '.position', outTimes, Array.from(hipPos)))
  }
  const clip = new THREE.AnimationClip(clipName || parsed.name, times[numFrames - 1], tracks)
  return { clip, matched: mapped.length, total: tgtBones.length }
}