import { describe, expect, it } from 'vitest'
import { clampRect, resizeRect } from '../panels/useFloatingPanel.js'

describe('floating panel bounds', () => {
  it('keeps a dragged panel inside the window', () => {
    expect(clampRect({ left: -200, top: -50, width: 400, height: 500 }, 1200, 800)).toEqual({ left: 8, top: 8, width: 400, height: 500 })
    expect(clampRect({ left: 1100, top: 700, width: 400, height: 500 }, 1200, 800)).toEqual({ left: 792, top: 292, width: 400, height: 500 })
  })

  it('never resizes below the minimum or beyond the window', () => {
    expect(clampRect({ left: 10, top: 10, width: 50, height: 50 }, 1200, 800)).toMatchObject({ width: 320, height: 260 })
    expect(clampRect({ left: 10, top: 10, width: 5000, height: 5000 }, 1200, 800)).toMatchObject({ width: 1184, height: 784 })
  })

  it('resizing from the left or top keeps the opposite edge where it was', () => {
    const start = { left: 100, top: 100, width: 500, height: 400 }
    expect(resizeRect(start, 'w', -50, 0)).toEqual({ left: 50, top: 100, width: 550, height: 400 })
    expect(resizeRect(start, 'nw', 40, 30)).toEqual({ left: 140, top: 130, width: 460, height: 370 })
    expect(resizeRect(start, 'se', 20, -10)).toEqual({ left: 100, top: 100, width: 520, height: 390 })
    // Can't be dragged smaller than the minimum; the right edge still doesn't move.
    const tiny = resizeRect(start, 'w', 400, 0)
    expect(tiny.width).toBe(320)
    expect(tiny.left + tiny.width).toBe(600)
  })
})
