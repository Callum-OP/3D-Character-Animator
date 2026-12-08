import { faceThumbShape } from '../three/faceExpressions.js'

// A tiny cartoon face drawn from ARKit-style values: brows, eyes and mouth follow the expression.
// The character's LEFT is on the viewer's right, as when looking at a face.
export default function FaceThumb({ values, className = 'face-thumb' }) {
  const f = faceThumbShape(values || {})
  const eye = (cx, open) =>
    open < 0.14
      ? <path d={`M${cx - 7} 45 Q${cx} ${47 + open * 10} ${cx + 7} 45`} stroke="#2a2e33" strokeWidth="2.6" fill="none" strokeLinecap="round" />
      : <ellipse cx={cx} cy={45} rx={6.5} ry={Math.max(1.5, 6 * open)} fill="#2a2e33" />
  const brow = (inner, outer, b) => {
    const y = 31 - b.lift * 8
    return <line x1={inner} y1={y - b.tilt * 4} x2={outer} y2={y + b.tilt * 2} stroke="#2a2e33" strokeWidth="3" strokeLinecap="round" />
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
      ? <path d={`${top} Q${cx} ${mid + 4 + open * 18} ${cx - hw} ${yR} Z`} fill="#5b2a2a" stroke="#2a2e33" strokeWidth="2.2" strokeLinejoin="round" />
      : <path d={`M${cx - hw} ${yR} Q${cx} ${mid} ${cx + hw} ${yL}`} stroke="#2a2e33" strokeWidth="2.6" fill="none" strokeLinecap="round" />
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
      {eye(34, f.eyes.R)}
      {eye(66, f.eyes.L)}
      {mouth}
    </svg>
  )
}
