import { useId } from 'react'
import { faceThumbShape } from '../three/faceExpressions.js'

const INK = '#2a2e33'

// The small face's eye: a plain dark oval, nudged the way it looks.
function DotEye({ cx, cy, open, gaze }) {
  const k = 1.125 // a little bigger than the first faces' eyes
  if (open < 0.14) {
    return <path d={`M${cx - 7 * k} ${cy} Q${cx} ${cy + (2 + open * 10) * k} ${cx + 7 * k} ${cy}`} stroke={INK} strokeWidth="2.6" fill="none" strokeLinecap="round" />
  }
  const x = cx + gaze.x * 3.2 * k
  const y = cy - gaze.y * 2.6 * k
  const ry = Math.max(1.5, 6 * open) * k
  return <ellipse cx={x} cy={y} rx={6.5 * k} ry={ry} fill={INK} />
}

// The eyes-only picture's eye (eye poses): a white with a big iris that moves the way the eye looks, or a curved line
// when closed. size scales it from the 16-unit-wide eye.
function Eye({ id, cx, cy, open, gaze, size = 1 }) {
  if (open < 0.14) {
    return <path d={`M${cx - 8 * size} ${cy} Q${cx} ${cy + (2 + open * 10) * size} ${cx + 8 * size} ${cy}`} stroke={INK} strokeWidth={2.6 * Math.sqrt(size)} fill="none" strokeLinecap="round" />
  }
  const rx = 8 * size
  const ry = Math.max(1.5, 10 * open) * size // tall, as cartoon eyes are
  const r = 6.8 * size // the iris: nearly the eye's whole height
  const ix = cx + gaze.x * 3.4 * size
  const iy = cy + 0.8 * size - gaze.y * 3.6 * size
  return (
    <g>
      <clipPath id={id}><ellipse cx={cx} cy={cy} rx={rx} ry={ry} /></clipPath>
      <ellipse cx={cx} cy={cy} rx={rx} ry={ry} fill="#fbfbf8" />
      <g clipPath={`url(#${id})`}>
        <circle cx={ix} cy={iy} r={r} fill="#5a86b4" />
        <circle cx={ix} cy={iy} r={r * 0.55} fill={INK} />
        <circle cx={ix + r * 0.35} cy={iy - r * 0.38} r={r * 0.24} fill="#fff" />
      </g>
      <ellipse cx={cx} cy={cy} rx={rx} ry={ry} fill="none" stroke={INK} strokeWidth={1.1 * Math.sqrt(size)} />
    </g>
  )
}

// A tiny cartoon face drawn from ARKit-style values: brows, eyes (and where they look) and mouth follow the expression.
// The character's LEFT is on the viewer's right, as when looking at a face. eyesOnly: just the two eyes, close up
// (for eye poses, where the look is all there is to see).
export default function FaceThumb({ values, className = 'face-thumb', eyesOnly = false }) {
  const uid = useId().replace(/:/g, '')
  const f = faceThumbShape(values || {})
  if (eyesOnly) {
    return (
      <svg className={className} viewBox="0 0 100 100" aria-hidden="true">
        <rect x="4" y="16" width="92" height="68" rx="30" fill="#e6d3c4" />
        <Eye id={`${uid}r`} cx={29} cy={50} open={f.eyes.R} gaze={f.gaze.R} size={2.4} />
        <Eye id={`${uid}l`} cx={71} cy={50} open={f.eyes.L} gaze={f.gaze.L} size={2.4} />
      </svg>
    )
  }
  const brow = (inner, outer, b) => {
    const y = 31 - b.lift * 8
    return <line x1={inner} y1={y - b.tilt * 4} x2={outer} y2={y + b.tilt * 2} stroke={INK} strokeWidth="3" strokeLinecap="round" />
  }
  const m = f.mouth
  const cx = 50 + m.shift * 12
  const hw = 14 * m.width
  const yL = 71 - m.smileL * 7 // viewer's right
  const yR = 71 - m.smileR * 7 // viewer's left
  const mid = 71 + (m.smileL + m.smileR) * 3
  const open = Math.min(1.2, m.open)
  const top = `M${cx - hw} ${yR} Q${cx} ${mid - open * 3} ${cx + hw} ${yL}`
  const mouth =
    open > 0.06
      ? <path d={`${top} Q${cx} ${mid + 4 + open * 18} ${cx - hw} ${yR} Z`} fill="#5b2a2a" stroke={INK} strokeWidth="2.2" strokeLinejoin="round" />
      : <path d={`M${cx - hw} ${yR} Q${cx} ${mid} ${cx + hw} ${yL}`} stroke={INK} strokeWidth="2.6" fill="none" strokeLinecap="round" />
  return (
    <svg className={className} viewBox="0 0 100 100" aria-hidden="true">
      <ellipse cx="50" cy="54" rx={38 + f.puff * 4} ry="42" fill="#e6d3c4" />
      {f.puff > 0.05 && (
        <>
          <circle cx="24" cy="66" r={6 + f.puff * 6} fill="#e9b8a8" opacity="0.7" />
          <circle cx="76" cy="66" r={6 + f.puff * 6} fill="#e9b8a8" opacity="0.7" />
        </>
      )}
      {brow(42, 26, f.brows.R)}
      {brow(58, 74, f.brows.L)}
      <DotEye cx={34} cy={45} open={f.eyes.R} gaze={f.gaze.R} />
      <DotEye cx={66} cy={45} open={f.eyes.L} gaze={f.gaze.L} />
      {mouth}
    </svg>
  )
}
