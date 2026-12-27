// ---------------------------------------------------------------------------
// Facial expression presets, driven by shape keys.
//
// A preset is a set of ARKit-style shape-key values ({ mouthSmileLeft: 0.8, … }). Characters name their face shape
// keys in many ways (ARKit "eyeBlinkLeft", Character Creator "Eye_Blink_L", Blender "eyeBlink.L", VRM "blinkLeft",
// VRoid "Fcl_EYE_Close_L" …), so every name is read into a CANONICAL form first: the ARKit name, or one of the
// whole-expression names VRM models carry instead ("happy", "aa" …). MMD models' Japanese names are read too (MMD_NAMES). Pure: no scene, no DOM.
// ---------------------------------------------------------------------------

// ARKit shape → other base names it goes by (normalised: lower case, letters and digits only, side removed).
const ALIASES = {
  eyeBlink: ['eyeblink', 'blink', 'eyeclose', 'eyesclose', 'eyeclosed', 'eyesclosed', 'fcleyeclose', 'eyelidclose'],
  eyeWide: ['eyewide', 'eyeswide', 'eyewiden', 'eyeopen', 'eyesopen', 'eyelidwide', 'fcleyesurprised'],
  eyeSquint: ['eyesquint', 'eyessquint', 'squint', 'fcleyejoy'],
  eyeLookUp: ['eyelookup'],
  eyeLookDown: ['eyelookdown'],
  eyeLookIn: ['eyelookin'],
  eyeLookOut: ['eyelookout'],
  browInnerUp: ['fclbrwsorrow', 'browinnerup', 'browsinnerup', 'browraiseinner', 'innerbrowraise', 'browinnerraise', 'browup', 'browsup'],
  browOuterUp: ['fclbrwsurprised', 'browouterup', 'browsouterup', 'browraiseouter', 'outerbrowraise', 'browouterraise'],
  browDown: ['fclbrwangry', 'browdown', 'browsdown', 'browdrop', 'browlower', 'browslower', 'browfrown'],
  cheekPuff: ['cheekpuff', 'cheekspuff', 'cheekblow', 'cheeksblow', 'puff'],
  cheekSquint: ['cheeksquint', 'cheekraise', 'cheeksraise'],
  noseSneer: ['nosesneer', 'sneer', 'nosewrinkle', 'nosescrunch'],
  jawOpen: ['fclmthlarge', 'jawopen', 'mouthopen', 'openmouth', 'jawdrop', 'mouthwide'],
  jawForward: ['jawforward', 'jawfwd', 'jawthrust'],
  jawLeft: ['jawleft'],
  jawRight: ['jawright'],
  mouthClose: ['mouthclose', 'fclmthclose'],
  mouthSmile: ['fclmthfun', 'mouthsmile', 'smile', 'lipcornerpuller'],
  mouthFrown: ['fclmthsorrow', 'mouthfrown', 'frown', 'lipcornerdepressor'],
  mouthStretch: ['mouthstretch', 'lipstretch', 'lipstretcher'],
  mouthDimple: ['mouthdimple', 'dimple'],
  mouthPucker: ['fclmthsmall', 'mouthpucker', 'pucker', 'lippucker', 'mouthkiss', 'kiss'],
  mouthFunnel: ['mouthfunnel', 'funnel', 'lipfunnel', 'lipfunneler'],
  mouthLeft: ['mouthleft'],
  mouthRight: ['mouthright'],
  mouthRollUpper: ['mouthrollupper'],
  mouthRollLower: ['mouthrolllower'],
  mouthShrugUpper: ['mouthshrugupper'],
  mouthShrugLower: ['mouthshruglower'],
  mouthPress: ['mouthpress', 'lippress', 'lipspress'],
  mouthUpperUp: ['mouthupperup', 'upperlipup', 'upperlipraise', 'upperlipraiser', 'mouthupperlipraise'],
  mouthLowerDown: ['mouthlowerdown', 'lowerlipdown', 'lowerlipdepress', 'lowerlipdepressor', 'mouthlowerlipdepress'],
  tongueOut: ['tongueout'],
}
// Shapes that come as a left / right pair in ARKit. The rest have no side.
const SIDED = new Set([
  'eyeBlink', 'eyeWide', 'eyeSquint', 'eyeLookUp', 'eyeLookDown', 'eyeLookIn', 'eyeLookOut', 'browOuterUp', 'browDown', 'cheekSquint',
  'noseSneer', 'mouthSmile', 'mouthFrown', 'mouthStretch', 'mouthDimple', 'mouthPress', 'mouthUpperUp', 'mouthLowerDown',
])
// Whole-expression keys (VRM / VRoid / many game characters). Matched when a preset names one in `whole`.
export const WHOLE_EXPRESSIONS = {
  happy: ['happy', 'joy', 'fclalljoy', 'smileall', 'fun', 'fclallfun'],
  angry: ['angry', 'fclallangry', 'anger', 'mad'],
  sad: ['sad', 'sorrow', 'fclallsorrow', 'cry'],
  relaxed: ['relaxed', 'calm'],
  surprised: ['surprised', 'surprise', 'fclallsurprised', 'shock'],
  aa: ['aa', 'vrcvaa', 'fclmtha', 'mtha', 'visemeaa'],
  ih: ['ih', 'vrcvih', 'fclmthi', 'mthi', 'visemei', 'visemeih'],
  ou: ['ou', 'vrcvou', 'fclmthu', 'mthu', 'visemeu', 'visemeou'],
  ee: ['ee', 'vrcvee', 'fclmthe', 'mthe', 'visemee', 'visemeee'],
  oh: ['oh', 'vrcvoh', 'fclmtho', 'mtho', 'visemeo', 'visemeoh'],
}

// MMD (PMX) models name their shape keys ("morphs") in Japanese, the same few names on nearly every model. Matched on the
// whole name (no letters to normalise); where a model has two names for one shape only the closer one is listed, so a
// preset does not play both on top of each other. The value: a canonical name as canonicalShapeName returns it.
const MMD_NAMES = {
  まばたき: 'eyeBlink:both', // blink
  ウィンク: 'eyeBlinkLeft', // wink (the model's left eye)
  ウィンク右: 'eyeBlinkRight', // wink right
  笑い: 'eyeSquint:both', // laughing eyes (closed in an arc)
  びっくり: 'eyeWide:both', // surprised eyes
  怒り: 'browDown:both', // angry brows
  困る: 'browInnerUp', // troubled brows
  上: 'browOuterUp:both', // brows up
  あ: 'jawOpen', // "a" (the mouth open wide)
  い: 'expr:ih',
  う: 'mouthPucker',
  え: 'expr:ee',
  お: 'mouthFunnel',
  ん: 'mouthClose',
  口角上げ: 'mouthSmile:both', // mouth corners up
  口角下げ: 'mouthFrown:both', // mouth corners down
  口横広げ: 'mouthStretch:both', // mouth wider
}
const MMD_LOOKUP = new Map(Object.entries(MMD_NAMES).map(([k, v]) => [k.normalize('NFKC'), v]))

const BASE_LOOKUP = new Map()
for (const [base, names] of Object.entries(ALIASES)) for (const n of names) BASE_LOOKUP.set(n, base)
const WHOLE_LOOKUP = new Map()
for (const [expr, names] of Object.entries(WHOLE_EXPRESSIONS)) for (const n of names) WHOLE_LOOKUP.set(n, expr)

// A shape key's name → { base, side: 'L' | 'R' | '' } or null. Reads camelCase "Left", "_L", ".L", " L", "Left_"…
export function parseShapeName(raw) {
  let name = String(raw || '')
  // "blendShape1.eyeBlinkLeft" / "Face:jawOpen": keep the last part, unless it is just a side ("eyeBlink.L")
  const parts = name.split(/[.:|]/)
  if (parts.length > 1) {
    const last = parts[parts.length - 1]
    name = /^(l|r|left|right)$/i.test(last) ? parts.slice(-2).join('_') : last
  }
  let side = ''
  const tail = name.match(/(?:[\s_\-]+|(?<=[a-z0-9]))(Left|Right|LEFT|RIGHT|left|right|L|R)$/)
  if (tail) {
    side = tail[1][0].toUpperCase()
    name = name.slice(0, tail.index)
  } else {
    const head = name.match(/^(Left|Right|L|R)(?=[_\s\-]|[A-Z])[_\s\-]*/)
    if (head) {
      side = head[1][0].toUpperCase()
      name = name.slice(head[0].length)
    }
  }
  const norm = name.toLowerCase().replace(/[^a-z0-9]/g, '')
  if (!norm) return null
  return { norm, side }
}

// The name of the shape key the Face Rigger makes for a whole preset ("Expr Smile").
export const EXPRESSION_KEY_PREFIX = 'Expr '
export function expressionKeyName(presetName) {
  return EXPRESSION_KEY_PREFIX + presetName
}

// Canonical name of a shape key: an ARKit name ("eyeBlinkLeft"), a whole expression ("expr:happy"), a Face Rigger
// preset key ("preset:Smile") or null.
export function canonicalShapeName(raw) {
  // Face Rigger preset keys: a face shape (so Replace resets them), matched only by their own name.
  if (String(raw || '').startsWith(EXPRESSION_KEY_PREFIX)) return `preset:${String(raw).slice(EXPRESSION_KEY_PREFIX.length)}`
  const mmd = MMD_LOOKUP.get(String(raw || '').split(/[.:|]/).pop().normalize('NFKC').trim())
  if (mmd) return mmd
  // Whole names first: "mouthLeft" / "jawRight" are shapes of their own, not "mouth" on the left side.
  const last = String(raw || '').split(/[.:|]/).pop()
  const full = BASE_LOOKUP.get(last.toLowerCase().replace(/[^a-z0-9]/g, ''))
  if (full && !SIDED.has(full)) return full
  const parsed = parseShapeName(raw)
  if (!parsed) return null
  const { norm, side } = parsed
  let base = BASE_LOOKUP.get(norm)
  if (!base) {
    // VRoid style prefixes ("fclbrwangry" no; "fcleyeclose") are listed; try stripping a "fcl…" group prefix too
    const stripped = norm.replace(/^(fcl(all|brw|eye|mth|ha)?|bs|blendshape\d*|shape)/, '')
    if (stripped !== norm) base = BASE_LOOKUP.get(stripped)
  }
  if (base) {
    if (!SIDED.has(base)) return side ? `${base}:${side}` : base
    if (!side) return `${base}:both` // one key for both sides
    return `${base}${side === 'L' ? 'Left' : 'Right'}`
  }
  const whole = WHOLE_LOOKUP.get(norm + (side ? side.toLowerCase() : '')) || WHOLE_LOOKUP.get(norm)
  if (whole) return `expr:${whole}`
  return null
}

// Map from canonical name → the character's shape-key names that answer to it.
export function indexShapeKeys(names) {
  const index = new Map()
  for (const name of names) {
    const c = canonicalShapeName(name)
    if (!c) continue
    if (!index.has(c)) index.set(c, [])
    index.get(c).push(name)
  }
  return index
}

// Turn ARKit-style values into values for this character's own shape keys.
// Returns { values: Map(shapeKeyName → value), matched, missing: [canonical names nobody answered] }.
export function resolveExpression(values, names, { whole = null } = {}) {
  const index = names instanceof Map ? names : indexShapeKeys(names)
  const out = new Map()
  const missing = []
  let matched = 0
  const put = (name, v) => out.set(name, Math.max(out.get(name) ?? 0, v))
  for (const [canon, raw] of Object.entries(values || {})) {
    const v = Number(raw)
    if (!Number.isFinite(v)) continue
    const direct = index.get(canon)
    if (direct) {
      direct.forEach((n) => put(n, v))
      matched++
      continue
    }
    // ARKit "eyeBlinkLeft" on a character with one "blink" key for both eyes (and the reverse).
    const sidedMatch = canon.match(/^(.*?)(Left|Right)$/)
    if (sidedMatch && SIDED.has(sidedMatch[1])) {
      const both = index.get(`${sidedMatch[1]}:both`)
      if (both) {
        const other = Number(values[`${sidedMatch[1]}${sidedMatch[2] === 'Left' ? 'Right' : 'Left'}`]) || 0
        both.forEach((n) => put(n, (v + other) / 2))
        matched++
        continue
      }
    } else if (!SIDED.has(canon)) {
      const pair = [index.get(`${canon}:L`), index.get(`${canon}:R`)].filter(Boolean)
      if (pair.length) {
        pair.flat().forEach((n) => put(n, v))
        matched++
        continue
      }
    }
    if (canon.startsWith('expr:')) continue // optional whole expressions: not "missing"
    missing.push(canon)
  }
  // Characters that only have whole-expression keys (VRM-style): use them when the parts were not found.
  if (whole && matched < 2) {
    for (const [expr, v] of Object.entries(whole)) {
      const names2 = index.get(`expr:${expr}`)
      if (names2) {
        names2.forEach((n) => put(n, v))
        matched++
      }
    }
  }
  return { values: out, matched, missing }
}

// True when the shape key is a face shape this module knows about (so "replace" may reset it to 0).
export function isFaceShapeName(name) {
  return canonicalShapeName(name) !== null
}

// Read a character's current face values back into canonical form (for saving to the library).
// `current` is a Map or object of shapeKeyName → value. Unknown names are kept as raw.
export function captureCanonical(current) {
  const values = {}
  const raw = {}
  const entries = current instanceof Map ? [...current.entries()] : Object.entries(current || {})
  for (const [name, value] of entries) {
    if (!(value > 0.001)) continue
    const c = canonicalShapeName(name)
    const v = Math.round(value * 1000) / 1000
    if (!c) raw[name] = v
    else if (c.endsWith(':both')) {
      const base = c.slice(0, -5)
      values[`${base}Left`] = v
      values[`${base}Right`] = v
    } else if (/:[LR]$/.test(c)) {
      values[c.slice(0, -2)] = Math.max(values[c.slice(0, -2)] ?? 0, v)
    } else values[c] = v
  }
  return { values, raw }
}

// ---- Presets ----------------------------------------------------------------------------------------------------
const both = (base, v) => ({ [`${base}Left`]: v, [`${base}Right`]: v })

export const FACE_PRESETS = [
  { id: 'neutral', name: 'Neutral', category: 'Basic', values: {} },
  { id: 'blink', name: 'Eyes closed', category: 'Basic', values: { ...both('eyeBlink', 1) } },
  { id: 'wink-l', name: 'Wink (left)', category: 'Basic', values: { eyeBlinkLeft: 1, cheekSquintLeft: 0.4, mouthSmileLeft: 0.35, eyeSquintRight: 0.1 } },
  { id: 'wink-r', name: 'Wink (right)', category: 'Basic', values: { eyeBlinkRight: 1, cheekSquintRight: 0.4, mouthSmileRight: 0.35, eyeSquintLeft: 0.1 } },
  { id: 'sleepy', name: 'Sleepy', category: 'Basic', values: { ...both('eyeBlink', 0.6), browInnerUp: 0.15, jawOpen: 0.05 }, whole: { relaxed: 0.6 } },

  { id: 'smile', name: 'Smile', category: 'Happy', values: { ...both('mouthSmile', 0.75), ...both('cheekSquint', 0.3), ...both('eyeSquint', 0.15) }, whole: { happy: 0.7 } },
  { id: 'grin', name: 'Grin', category: 'Happy', values: { ...both('mouthSmile', 1), ...both('mouthStretch', 0.3), ...both('cheekSquint', 0.55), ...both('eyeSquint', 0.35), jawOpen: 0.15, ...both('mouthUpperUp', 0.25) }, whole: { happy: 1 } },
  { id: 'laugh', name: 'Laugh', category: 'Happy', values: { ...both('mouthSmile', 1), ...both('cheekSquint', 0.7), ...both('eyeSquint', 0.55), ...both('eyeBlink', 0.35), jawOpen: 0.55, browInnerUp: 0.2 }, whole: { happy: 1, aa: 0.5 } },
  { id: 'smirk', name: 'Smirk', category: 'Happy', values: { mouthSmileLeft: 0.7, mouthLeft: 0.2, cheekSquintLeft: 0.3, eyeSquintLeft: 0.15, browOuterUpRight: 0.25 } },
  { id: 'soft-smile', name: 'Soft smile', category: 'Happy', values: { ...both('mouthSmile', 0.4), ...both('eyeSquint', 0.1), browInnerUp: 0.1 }, whole: { happy: 0.4 } },

  { id: 'sad', name: 'Sad', category: 'Sad', values: { ...both('mouthFrown', 0.75), browInnerUp: 0.85, ...both('eyeBlink', 0.15), ...both('mouthLowerDown', 0.1) }, whole: { sad: 0.8 } },
  { id: 'crying', name: 'Crying', category: 'Sad', values: { ...both('mouthFrown', 1), browInnerUp: 1, ...both('eyeSquint', 0.5), ...both('eyeBlink', 0.35), jawOpen: 0.25, ...both('mouthStretch', 0.45), ...both('mouthLowerDown', 0.3) }, whole: { sad: 1 } },
  { id: 'pout', name: 'Pout', category: 'Sad', values: { mouthPucker: 0.55, ...both('mouthFrown', 0.35), browInnerUp: 0.45, jawForward: 0.1 } },

  { id: 'angry', name: 'Angry', category: 'Angry', values: { ...both('browDown', 0.9), ...both('eyeSquint', 0.4), ...both('noseSneer', 0.45), ...both('mouthFrown', 0.4), ...both('mouthUpperUp', 0.15) }, whole: { angry: 0.8 } },
  { id: 'shout', name: 'Shout', category: 'Angry', values: { ...both('browDown', 1), ...both('noseSneer', 0.7), ...both('eyeWide', 0.25), jawOpen: 0.65, ...both('mouthStretch', 0.6), ...both('mouthUpperUp', 0.5) }, whole: { angry: 1, aa: 0.6 } },
  { id: 'determined', name: 'Determined', category: 'Angry', values: { ...both('browDown', 0.5), ...both('eyeSquint', 0.3), ...both('mouthStretch', 0.2), jawForward: 0.15, ...both('mouthPress', 0.4) }, whole: { angry: 0.35 } },
  { id: 'disgust', name: 'Disgust', category: 'Angry', values: { ...both('noseSneer', 0.9), mouthUpperUpLeft: 0.7, mouthUpperUpRight: 0.45, ...both('browDown', 0.5), ...both('eyeSquint', 0.4), ...both('mouthFrown', 0.3), cheekSquintLeft: 0.35 } },

  { id: 'surprised', name: 'Surprised', category: 'Surprise', values: { browInnerUp: 1, ...both('browOuterUp', 0.9), ...both('eyeWide', 0.9), jawOpen: 0.45, mouthFunnel: 0.25 }, whole: { surprised: 1 } },
  { id: 'shocked', name: 'Scared', category: 'Surprise', values: { browInnerUp: 1, ...both('browOuterUp', 0.35), ...both('eyeWide', 1), jawOpen: 0.25, ...both('mouthStretch', 0.65), ...both('mouthLowerDown', 0.3) }, whole: { surprised: 0.7, sad: 0.3 } },
  { id: 'curious', name: 'Curious', category: 'Surprise', values: { browOuterUpLeft: 0.6, browInnerUp: 0.3, eyeWideLeft: 0.3, browDownRight: 0.25, mouthPucker: 0.15 } },

  { id: 'thinking', name: 'Thinking', category: 'Other', values: { browDownLeft: 0.4, browOuterUpRight: 0.5, mouthLeft: 0.35, eyeSquintLeft: 0.2, mouthPucker: 0.2, mouthPressLeft: 0.3 } },
  { id: 'kiss', name: 'Kiss', category: 'Other', values: { mouthPucker: 1, ...both('eyeBlink', 0.6) }, whole: { ou: 0.8 } },
  { id: 'puffed', name: 'Puffed cheeks', category: 'Other', values: { cheekPuff: 1, mouthPucker: 0.25 } },
  { id: 'bored', name: 'Bored', category: 'Other', values: { ...both('eyeBlink', 0.4), mouthRight: 0.2, ...both('mouthFrown', 0.2), jawOpen: 0.03 }, whole: { relaxed: 0.5 } },
  // the eyes rolled up and aside (an expression that sets where the eyes look itself), with Sad's brows and Disgust's mouth
  { id: 'eye-roll', name: 'Eye roll', category: 'Other', values: { ...gazeValues(0.25, 1), browInnerUp: 0.85, ...both('noseSneer', 0.9), mouthUpperUpLeft: 0.7, mouthUpperUpRight: 0.45, ...both('mouthFrown', 0.3), cheekSquintLeft: 0.35 } },

  // Mouth shapes for talking (visemes). In speech the jaw moves little (about a third of its way for the widest vowel): the
  // lips do most of it, so each vowel is mainly its lip shape.
  { id: 'v-a', name: 'A (ah)', category: 'Speech', values: { jawOpen: 0.4, ...both('mouthLowerDown', 0.35), ...both('mouthUpperUp', 0.15) }, whole: { aa: 1 } },
  { id: 'v-e', name: 'E (eh)', category: 'Speech', values: { jawOpen: 0.2, ...both('mouthStretch', 0.35), ...both('mouthSmile', 0.15), ...both('mouthLowerDown', 0.3), ...both('mouthUpperUp', 0.1) }, whole: { ee: 1 } },
  { id: 'v-i', name: 'I (ee)', category: 'Speech', values: { jawOpen: 0.08, ...both('mouthSmile', 0.35), ...both('mouthStretch', 0.3), ...both('mouthLowerDown', 0.25), ...both('mouthUpperUp', 0.1) }, whole: { ih: 1 } },
  { id: 'v-o', name: 'O (oh)', category: 'Speech', values: { jawOpen: 0.3, mouthFunnel: 0.6, mouthPucker: 0.25 }, whole: { oh: 1 } },
  { id: 'v-u', name: 'U (oo)', category: 'Speech', values: { jawOpen: 0.08, mouthPucker: 0.8, mouthFunnel: 0.25 }, whole: { ou: 1 } },
  { id: 'v-mbp', name: 'M B P', category: 'Speech', values: { ...both('mouthPress', 0.6), mouthClose: 0.02 } }, // (lip sync sets mouthClose by the jaw)
  { id: 'v-fv', name: 'F V', category: 'Speech', values: { jawOpen: 0.05, mouthRollLower: 0.6, ...both('mouthUpperUp', 0.2) } },
]

// ---- Where the eyes look ---------------------------------------------------------------------------------------
// The eyes are a layer of their own: an eye pose changes only where they look, and an expression leaves that alone
// (unless it sets the eyes itself), so a face and a look combine.
export const GAZE_NAMES = ['eyeLookUpLeft', 'eyeLookDownLeft', 'eyeLookInLeft', 'eyeLookOutLeft', 'eyeLookUpRight', 'eyeLookDownRight', 'eyeLookInRight', 'eyeLookOutRight']
// A canonical name (or a shape key's name) that is where an eye looks.
export function isGazeName(name) {
  const c = /^eyeLook/.test(name) ? name : canonicalShapeName(name)
  return !!c && /^eyeLook(Up|Down|In|Out)/.test(c)
}
// Both eyes looking at x (-1 their right … +1 their left) and y (-1 down … +1 up): eyeLook values. To their left the
// left eye turns out and the right eye in.
export function gazeValues(x, y) {
  const cx = Math.max(-1, Math.min(1, Number(x) || 0))
  const cy = Math.max(-1, Math.min(1, Number(y) || 0))
  const r = (v) => Math.round(v * 1000) / 1000
  const out = {}
  const put = (k, v) => { if (v > 0.001) out[k] = r(v) }
  put('eyeLookOutLeft', Math.max(0, cx))
  put('eyeLookInLeft', Math.max(0, -cx))
  put('eyeLookInRight', Math.max(0, cx))
  put('eyeLookOutRight', Math.max(0, -cx))
  for (const S of ['Left', 'Right']) {
    put(`eyeLookUp${S}`, Math.max(0, cy))
    put(`eyeLookDown${S}`, Math.max(0, -cy))
  }
  return out
}
// The other way round: where eyeLook values point both eyes, on average.
export function gazeOf(values = {}) {
  const v = (k) => Number(values[k]) || 0
  const x = (v('eyeLookOutLeft') - v('eyeLookInLeft') + v('eyeLookInRight') - v('eyeLookOutRight')) / 2
  const y = (v('eyeLookUpLeft') - v('eyeLookDownLeft') + v('eyeLookUpRight') - v('eyeLookDownRight')) / 2
  return { x, y }
}
const D = Math.SQRT1_2
FACE_PRESETS.push(
  { id: 'eyes-ahead', name: 'Look ahead', category: 'Eyes', layer: 'eyes', values: {} },
  { id: 'eyes-left', name: 'Look left', category: 'Eyes', layer: 'eyes', values: gazeValues(1, 0) },
  { id: 'eyes-right', name: 'Look right', category: 'Eyes', layer: 'eyes', values: gazeValues(-1, 0) },
  { id: 'eyes-up', name: 'Look up', category: 'Eyes', layer: 'eyes', values: gazeValues(0, 1) },
  { id: 'eyes-down', name: 'Look down', category: 'Eyes', layer: 'eyes', values: gazeValues(0, -1) },
  { id: 'eyes-up-left', name: 'Look up left', category: 'Eyes', layer: 'eyes', values: gazeValues(D, D) },
  { id: 'eyes-up-right', name: 'Look up right', category: 'Eyes', layer: 'eyes', values: gazeValues(-D, D) },
  { id: 'eyes-down-left', name: 'Look down left', category: 'Eyes', layer: 'eyes', values: gazeValues(D, -D) },
  { id: 'eyes-down-right', name: 'Look down right', category: 'Eyes', layer: 'eyes', values: gazeValues(-D, -D) },
  { id: 'eyes-side-left', name: 'Glance left', category: 'Eyes', layer: 'eyes', values: gazeValues(0.5, 0) },
  { id: 'eyes-side-right', name: 'Glance right', category: 'Eyes', layer: 'eyes', values: gazeValues(-0.5, 0) },
  { id: 'eyes-cross', name: 'Cross-eyed', category: 'Eyes', layer: 'eyes', values: { eyeLookInLeft: 1, eyeLookInRight: 1 } },
)

export const FACE_PRESET_CATEGORIES = [...new Set(FACE_PRESETS.map((p) => p.category))]

// A preset as a Pose Library entry.
export function facePresetEntries() {
  return FACE_PRESETS.map((p) => ({
    id: `preset:face/${p.id}`,
    source: 'preset',
    kind: 'face',
    name: p.name,
    category: p.category,
    data: { values: p.values, whole: p.whole || null, ...(p.layer ? { layer: p.layer } : {}) },
  }))
}

// ---- A little cartoon face for the cards -------------------------------------------------------------------------
// Reads canonical values (missing = 0) and returns SVG-ready numbers. Kept here so it can be tested.
export function faceThumbShape(values = {}) {
  const v = (k) => Math.max(0, Math.min(1, Number(values[k]) || 0))
  const side = (S) => {
    const blink = v(`eyeBlink${S}`)
    const wide = v(`eyeWide${S}`)
    const squint = v(`eyeSquint${S}`)
    const open = Math.max(0.04, Math.min(1.3, 1 - blink * 0.96 + wide * 0.35 - squint * 0.35))
    const browLift = v('browInnerUp') * 0.6 + v(`browOuterUp${S}`) * 0.5 - v(`browDown${S}`) * 0.7
    const browTilt = v('browInnerUp') * 0.8 - v(`browDown${S}`) * 0.9 - v(`browOuterUp${S}`) * 0.3 // + = inner end higher
    const smile = v(`mouthSmile${S}`) + v(`cheekSquint${S}`) * 0.2 - v(`mouthFrown${S}`)
    return { open, browLift, browTilt, smile, stretch: v(`mouthStretch${S}`) }
  }
  const L = side('Left')
  const R = side('Right')
  const jaw = v('jawOpen')
  const pucker = Math.max(v('mouthPucker'), v('mouthFunnel'))
  // where each eye looks, as the viewer sees it: x + = to the viewer's right (the character's left), y + = up
  const look = (S) => ({
    x: S === 'Left' ? v('eyeLookOutLeft') - v('eyeLookInLeft') : v('eyeLookInRight') - v('eyeLookOutRight'),
    y: v(`eyeLookUp${S}`) - v(`eyeLookDown${S}`),
  })
  return {
    eyes: { L: L.open, R: R.open },
    gaze: { L: look('Left'), R: look('Right') },
    brows: { L: { lift: L.browLift, tilt: L.browTilt }, R: { lift: R.browLift, tilt: R.browTilt } },
    mouth: {
      smileL: L.smile,
      smileR: R.smile,
      open: jaw * 0.9 + v('mouthFunnel') * 0.3 + (v('mouthLowerDownLeft') + v('mouthLowerDownRight')) * 0.1,
      width: Math.max(0.3, 1 + (L.stretch + R.stretch) * 0.2 - pucker * 0.55),
      shift: (v('mouthLeft') - v('mouthRight')) * 0.5,
    },
    puff: v('cheekPuff'),
  }
}
