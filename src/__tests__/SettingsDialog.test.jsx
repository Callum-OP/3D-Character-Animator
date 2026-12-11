import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { render, screen, fireEvent, cleanup } from '@testing-library/react'

vi.mock('../dialogs.js', () => ({ confirmDialog: () => true }))
vi.mock('../panels/ViewPanel.jsx', () => ({ default: () => <div>viewport controls</div> }))

import { useStore, APP_SETTING_DEFAULTS } from '../store.js'
import { resetAccessibility } from '../appearance.js'
import SettingsDialog, { resetViewportSettings } from '../panels/SettingsDialog.jsx'

beforeEach(() => {
  resetAccessibility()
  useStore.getState().setUiColors({})
  useStore.setState({ startWithSampleBaseModel: true })
})
afterEach(cleanup)

describe('Settings dialog', () => {
  it('has Viewport, Accessibility and Customise tabs, each with its own reset', () => {
    render(<SettingsDialog onClose={() => {}} />)
    expect(screen.getAllByRole('tab').map((t) => t.textContent)).toEqual(['🖥️Viewport', '♿Accessibility', '🎨Customise'])
    expect(screen.getByRole('button', { name: /Reset viewport/ })).toBeTruthy()
    fireEvent.click(screen.getByRole('tab', { name: /Accessibility/ }))
    expect(screen.getByRole('button', { name: /Reset accessibility/ })).toBeTruthy()
    fireEvent.click(screen.getByRole('tab', { name: /Customise/ }))
    expect(screen.getByRole('button', { name: /Reset colours & layout/ })).toBeTruthy()
  })

  it('text and control size go up and down with the − / + buttons, then reset', () => {
    render(<SettingsDialog onClose={() => {}} />)
    fireEvent.click(screen.getByRole('tab', { name: /Accessibility/ }))
    fireEvent.click(screen.getByRole('button', { name: 'Larger text size' }))
    fireEvent.click(screen.getByRole('button', { name: 'Larger text size' }))
    expect(useStore.getState().uiTextScale).toBe(1.1)
    fireEvent.click(screen.getByRole('button', { name: 'Smaller control size' }))
    expect(useStore.getState().uiControlScale).toBe(0.95)
    fireEvent.click(screen.getByRole('checkbox', { name: /High contrast/ }))
    fireEvent.click(screen.getByRole('radio', { name: 'Light' }))
    fireEvent.click(screen.getByRole('button', { name: /Reset accessibility/ }))
    const s = useStore.getState()
    expect([s.uiTextScale, s.uiControlScale, s.uiHighContrast, s.uiTheme]).toEqual([1, 1, false, 'dark'])
  })

  it('Customise sets an accent preset and resets colours', () => {
    render(<SettingsDialog onClose={() => {}} />)
    fireEvent.click(screen.getByRole('tab', { name: /Customise/ }))
    fireEvent.click(screen.getByRole('button', { name: 'Ocean' }))
    expect(useStore.getState().uiColors.accent).toBe('#2f8cff')
    fireEvent.click(screen.getByRole('button', { name: /Reset colours & layout/ }))
    expect(useStore.getState().uiColors).toEqual({})
  })

  it('Reset viewport puts the viewport preferences back to how the app starts', () => {
    useStore.setState({ showGrid: false, solidBackground: true, backgroundColor: '#ff0000', performanceMode: true, qualityPreset: 'low' })
    resetViewportSettings()
    const s = useStore.getState()
    for (const k of ['showGrid', 'solidBackground', 'backgroundColor', 'performanceMode', 'qualityPreset']) {
      expect(s[k]).toEqual(APP_SETTING_DEFAULTS[k])
    }
  })

  it('offers the enabled-by-default sample base model startup preference', () => {
    expect(APP_SETTING_DEFAULTS.startWithSampleBaseModel).toBe(true)
    useStore.setState({ startWithSampleBaseModel: true })
    render(<SettingsDialog onClose={() => {}} />)

    const toggle = screen.getByRole('checkbox', { name: /Start with the sample base model/ })
    expect(toggle.checked).toBe(true)
    fireEvent.click(toggle)
    expect(useStore.getState().startWithSampleBaseModel).toBe(false)
  })

  it('Esc closes it and the tabs move with the arrow keys', () => {
    const onClose = vi.fn()
    render(<SettingsDialog onClose={onClose} />)
    const first = screen.getByRole('tab', { name: /Viewport/ })
    fireEvent.keyDown(first, { key: 'ArrowDown' })
    expect(screen.getByRole('tab', { name: /Accessibility/ }).getAttribute('aria-selected')).toBe('true')
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(onClose).toHaveBeenCalled()
  })
})
