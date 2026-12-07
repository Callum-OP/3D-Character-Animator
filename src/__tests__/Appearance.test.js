import { beforeEach, describe, expect, it } from 'vitest'
import { useStore, clampUiScale, APP_SETTING_DEFAULTS } from '../store.js'
import { applyAppearance, resolvePalette, resolveTheme, contrastRatio, layoutScale, nudgeRange, resetAccessibility, ACCESSIBILITY_KEYS } from '../appearance.js'

const root = document.documentElement

beforeEach(() => {
  resetAccessibility()
  useStore.getState().setUiColors({})
})

describe('appearance settings', () => {
  it('starts dark, normal size, no extras', () => {
    for (const k of ACCESSIBILITY_KEYS) expect(useStore.getState()[k]).toEqual(APP_SETTING_DEFAULTS[k])
    applyAppearance()
    expect(root.dataset.theme).toBe('dark')
    expect(root.style.getPropertyValue('--ui-text-base')).toBe('1')
    expect(root.classList.contains('ui-high-contrast')).toBe(false)
  })

  it('light theme, high contrast and sizes reach the page', () => {
    const s = useStore.getState()
    s.setUiTheme('light')
    s.setUiHighContrast(true)
    s.setUiTextScale(1.3)
    s.setUiControlScale(0.85)
    applyAppearance()
    expect(root.dataset.theme).toBe('light')
    expect(root.classList.contains('ui-high-contrast')).toBe(true)
    expect(root.classList.contains('ui-strong-focus')).toBe(true) // high contrast always shows a strong outline
    expect(root.style.getPropertyValue('--panel-bg')).toBe('#ffffff')
    expect(root.style.getPropertyValue('--ui-text-base')).toBe('1.3')
    expect(root.style.getPropertyValue('--ui-ctl')).toBe('0.85')
  })

  it('sizes stay between 80% and 150% in 5% steps', () => {
    expect(clampUiScale(3)).toBe(1.5)
    expect(clampUiScale(0.1)).toBe(0.8)
    expect(clampUiScale(1.234)).toBe(1.25)
    expect(clampUiScale('nonsense')).toBe(1)
    useStore.getState().setUiTextScale(9)
    expect(useStore.getState().uiTextScale).toBe(1.5)
  })

  it('panels widen with bigger text and controls, but never shrink below 90%', () => {
    expect(layoutScale(1, 1)).toBe(1)
    expect(layoutScale(1.5, 1.3)).toBeCloseTo(1.4)
    expect(layoutScale(0.8, 0.8)).toBe(0.9)
  })

  it('custom colours apply on top of the theme; bad values are ignored', () => {
    const s = useStore.getState()
    s.setUiColor('accent', '#2f8cff')
    s.setUiColor('text', 'red')
    const p = resolvePalette(useStore.getState())
    expect(p.accent).toBe('#2f8cff')
    expect(p.text).toBe('#e6e7ea')
    s.setUiColor('accent', null)
    expect(useStore.getState().uiColors).toEqual({})
  })

  it('"Match system" follows the OS theme', () => {
    expect(resolveTheme('system', true)).toBe('light')
    expect(resolveTheme('system', false)).toBe('dark')
    expect(resolveTheme('dark', true)).toBe('dark')
  })

  it('reset puts every accessibility setting back', () => {
    const s = useStore.getState()
    s.setUiTheme('light')
    s.setUiTextScale(1.4)
    s.setUiEasySliders(true)
    resetAccessibility()
    const after = useStore.getState()
    expect(after.uiTheme).toBe('dark')
    expect(after.uiTextScale).toBe(1)
    expect(after.uiEasySliders).toBe(false)
  })

  it('works out text contrast', () => {
    expect(contrastRatio('#000000', '#ffffff')).toBeCloseTo(21)
    expect(contrastRatio('#e6e7ea', '#1e1f24')).toBeGreaterThan(10)
    expect(contrastRatio('#777777', '#808080')).toBeLessThan(1.5)
  })

  it('nudges a slider so React sees the change, staying inside its range', () => {
    const el = document.createElement('input')
    el.type = 'range'
    el.min = '0'
    el.max = '10'
    el.step = '0.5'
    el.value = '9'
    let seen = null
    el.addEventListener('input', () => (seen = el.value))
    nudgeRange(el, 10)
    expect(seen).toBe('10')
    nudgeRange(el, -3)
    expect(el.value).toBe('8.5')
  })
})
