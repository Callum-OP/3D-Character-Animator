// Made-up speech: a buzzing voice through resonances, so each vowel's sound is known exactly.
export const RATE = 48000

function resonate(x, freq, width) {
  const r = Math.exp((-Math.PI * width) / RATE)
  const a1 = 2 * r * Math.cos((2 * Math.PI * freq) / RATE)
  const a2 = -r * r
  const out = new Float32Array(x.length)
  let y1 = 0
  let y2 = 0
  for (let i = 0; i < x.length; i++) {
    const y = x[i] + a1 * y1 + a2 * y2
    out[i] = y
    y2 = y1
    y1 = y
  }
  return out
}

export function vowel(formants, seconds, pitch = 120) {
  let x = new Float32Array(Math.round(seconds * RATE))
  const period = RATE / pitch
  for (let t = 0; t < x.length; t += period) x[Math.floor(t)] = 1
  // a voice's own fall-off towards high frequencies
  let last = 0
  x = x.map((v) => (last = v + last * 0.97))
  for (const [f, w] of [...formants.map((f, i) => [f, 70 + i * 30]), [2700, 160], [3500, 200]]) x = resonate(x, f, w)
  const top = x.reduce((m, v) => Math.max(m, Math.abs(v)), 0)
  return x.map((v) => (v / top) * 0.5)
}

export function silence(seconds) {
  return new Float32Array(Math.round(seconds * RATE))
}

export function hiss(seconds, level) {
  let seed = 7
  let last = 0
  return Float32Array.from({ length: Math.round(seconds * RATE) }, () => {
    seed = (seed * 16807) % 2147483647
    const v = (seed / 2147483647) * 2 - 1
    const high = v - last
    last = v
    return high * level
  })
}

export function join(...parts) {
  const out = new Float32Array(parts.reduce((n, p) => n + p.length, 0))
  let at = 0
  for (const p of parts) {
    out.set(p, at)
    at += p.length
  }
  return out
}
