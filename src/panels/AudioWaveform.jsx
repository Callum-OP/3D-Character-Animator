import { useEffect, useRef, useState } from 'react'
import { getAudioBuffer, wavePeaks } from '../three/audioTrack.js'

// The sound track drawn where it sits on a timeline `length` seconds long, with the playhead at `time`. Clicking or
// dragging moves the playhead when `onSeek` is given.
export default function AudioWaveform({ track, length, time, onSeek, className = '' }) {
  const canvasRef = useRef(null)
  const [peaks, setPeaks] = useState(null)
  const [width, setWidth] = useState(0)
  const file = track?.file

  useEffect(() => {
    let live = true
    setPeaks(null)
    if (file) getAudioBuffer({ file }).then((buffer) => { if (live) setPeaks(wavePeaks(buffer)) }).catch(() => {})
    return () => { live = false }
  }, [file])

  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas) return undefined
    setWidth(canvas.clientWidth)
    if (typeof ResizeObserver === 'undefined') return undefined
    const watch = new ResizeObserver(() => setWidth(canvas.clientWidth))
    watch.observe(canvas)
    return () => watch.disconnect()
  }, [])

  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas || !peaks || !width || !(length > 0)) return
    const g = canvas.getContext?.('2d')
    if (!g) return
    const ratio = globalThis.devicePixelRatio || 1
    const height = canvas.clientHeight
    canvas.width = Math.round(width * ratio)
    canvas.height = Math.round(height * ratio)
    g.scale(ratio, ratio)
    g.fillStyle = getComputedStyle(canvas).color
    g.globalAlpha = track.muted ? 0.3 : 0.85
    for (let x = 0; x < width; x++) {
      const from = (((x / width) * length - track.start) / track.duration) * peaks.length
      const to = ((((x + 1) / width) * length - track.start) / track.duration) * peaks.length
      if (to <= 0 || from >= peaks.length) continue
      let top = 0
      for (let i = Math.max(0, Math.floor(from)); i < Math.min(peaks.length, Math.max(to, from + 1)); i++) top = Math.max(top, peaks[i])
      const h = Math.max(1, top * (height - 2))
      g.fillRect(x, (height - h) / 2, 1, h)
    }
  }, [peaks, width, length, track.start, track.duration, track.muted])

  const seek = (e) => {
    const box = e.currentTarget.getBoundingClientRect()
    if (box.width > 0) onSeek(Math.max(0, Math.min(1, (e.clientX - box.left) / box.width)) * length)
  }
  const at = length > 0 ? Math.max(0, Math.min(1, time / length)) * 100 : 0
  return (
    <div
      className={`audio-wave ${onSeek ? 'seekable' : ''} ${className}`}
      onPointerDown={onSeek ? (e) => { e.currentTarget.setPointerCapture?.(e.pointerId); seek(e) } : undefined}
      onPointerMove={onSeek ? (e) => { if (e.buttons & 1) seek(e) } : undefined}
    >
      <canvas ref={canvasRef} aria-hidden="true" />
      <span className="audio-wave-head" style={{ left: `${at}%` }} />
    </div>
  )
}
