import { describe, expect, it } from 'vitest'
import { clampRect } from '../panels/useFloatingPanel.js'

describe('floating panel bounds', () => {
  it('keeps a dragged panel inside the window', () => {
    expect(clampRect({ left: -200, top: -50, width: 400, height: 500 }, 1200, 800)).toEqual({ left: 8, top: 8, width: 400, height: 500 })
    expect(clampRect({ left: 1100, top: 700, width: 400, height: 500 }, 1200, 800)).toEqual({ left: 792, top: 292, width: 400, height: 500 })
  })

  it('never resizes below the minimum or beyond the window', () => {
    expect(clampRect({ left: 10, top: 10, width: 50, height: 50 }, 1200, 800)).toMatchObject({ width: 320, height: 320 })
    expect(clampRect({ left: 10, top: 10, width: 5000, height: 5000 }, 1200, 800)).toMatchObject({ width: 1184, height: 784 })
  })
})
