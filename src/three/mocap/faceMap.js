import { indexShapeKeys, resolveExpression } from '../faceExpressions.js'

// Webcam face values → values a character can use. Pure.

// The tracker barely reaches full strength on some shapes, and rests well above zero on others.
const GAIN = { eyeBlink: 1.25, browDown: 1.3, browInnerUp: 1.1, browOuterUp: 1.15, jawOpen: 1.15, noseSneer: 1.5 }
const REST = { eyeSquint: 0.3 } // used until a neutral face has been set
const DEAD = 0.03
const baseOf = (name) => name.replace(/(Left|Right)$/, '')

// raw: tracked ARKit values; neutral: the same, taken while the face was relaxed (or null); strength: 1 = as performed.
export function faceValues(raw, { neutral = null, strength = 1 } = {}) {
  const out = {}
  for (const [name, value] of Object.entries(raw || {})) {
    const base = baseOf(name)
    const rest = Math.min(0.6, neutral ? neutral[name] || 0 : REST[base] || 0)
    const lifted = (value - rest) / (1 - rest) - DEAD
    // Where the eyes look and how far they shut are facts, not expression: "strength" leaves them alone.
    const s = /^eye(Look|Blink)/.test(name) ? 1 : strength
    out[name] = lifted <= 0 ? 0 : Math.min(1, (lifted / (1 - DEAD)) * (GAIN[base] || 1) * s)
  }
  return out
}

// Shape-key values for a character: ARKit names where it has them, else the closest whole mouth shapes (VRM, VRoid).
// Returns { values: Map(shape key → value), missing }.
export function shapesFor(values, index) {
  const { values: out, missing } = resolveExpression(values, index)
  const lacks = new Set(missing)
  const v = (k) => values[k] || 0
  const stand = (expr, amount) => {
    for (const key of index.get(`expr:${expr}`) || []) out.set(key, Math.max(out.get(key) || 0, Math.min(1, Math.max(0, amount))))
  }
  if (lacks.has('jawOpen')) {
    const round = Math.max(v('mouthPucker'), v('mouthFunnel'))
    stand('aa', v('jawOpen') * 1.4 * (1 - round))
    stand('oh', v('jawOpen') * 1.4 * round)
  }
  if (lacks.has('mouthPucker')) stand('ou', v('mouthPucker') * (1 - v('jawOpen')))
  if (lacks.has('mouthSmileLeft')) stand('happy', (v('mouthSmileLeft') + v('mouthSmileRight')) / 2)
  return { values: out, missing }
}

export { indexShapeKeys }
