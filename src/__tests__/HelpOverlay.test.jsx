import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, screen, fireEvent, cleanup, within, act } from '@testing-library/react'
import React from 'react'
import HelpOverlay from '../panels/HelpOverlay.jsx'
import { useStore } from '../store.js'

afterEach(() => {
  cleanup()
  useStore.setState({ showHelp: false })
})

describe('Help & Shortcuts window', () => {
  it('renders nothing until opened', () => {
    const { container } = render(<HelpOverlay />)
    expect(container.innerHTML).toBe('')
  })

  it('opens on Getting started, with tabs for Shortcuts and Tips', () => {
    useStore.setState({ showHelp: true })
    render(<HelpOverlay />)
    const dialog = screen.getByRole('dialog', { name: 'Help & Shortcuts' })
    expect(within(dialog).getByRole('tab', { name: /Getting started/ }).getAttribute('aria-selected')).toBe('true')
    expect(within(dialog).getByText('Load a character')).toBeTruthy()
    fireEvent.keyDown(within(dialog).getByRole('tab', { name: /Getting started/ }), { key: 'ArrowDown' })
    expect(within(dialog).getByRole('tab', { name: /Shortcuts/ }).getAttribute('aria-selected')).toBe('true')
    expect(within(dialog).getByText('Play / pause the animation')).toBeTruthy()
  })

  it('filters shortcuts by search', () => {
    useStore.setState({ showHelp: true })
    render(<HelpOverlay />)
    fireEvent.click(screen.getByRole('tab', { name: /Shortcuts/ }))
    fireEvent.change(screen.getByRole('searchbox', { name: 'Search shortcuts' }), { target: { value: 'undo' } })
    expect(screen.getByText('Undo the latest edit across modes')).toBeTruthy()
    expect(screen.queryByText('Play / pause the animation')).toBeNull()
    fireEvent.change(screen.getByRole('searchbox', { name: 'Search shortcuts' }), { target: { value: 'zzzz' } })
    expect(screen.getByText(/No shortcuts match/)).toBeTruthy()
  })

  it('closes with Esc and the close button', () => {
    useStore.setState({ showHelp: true })
    render(<HelpOverlay />)
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(useStore.getState().showHelp).toBe(false)
    act(() => useStore.setState({ showHelp: true }))
    fireEvent.click(screen.getByRole('button', { name: 'Close help' }))
    expect(useStore.getState().showHelp).toBe(false)
  })

  it('Tips can open Settings', () => {
    const onOpenSettings = vi.fn()
    useStore.setState({ showHelp: true })
    render(<HelpOverlay onOpenSettings={onOpenSettings} />)
    fireEvent.click(screen.getByRole('tab', { name: /Tips/ }))
    fireEvent.click(screen.getByRole('button', { name: 'Open Settings' }))
    expect(onOpenSettings).toHaveBeenCalled()
    expect(useStore.getState().showHelp).toBe(false)
  })
})

describe('Help key caps', () => {
  it('shows the + key as a key, not an empty combo', () => {
    useStore.setState({ showHelp: true })
    const { container } = render(<HelpOverlay />)
    fireEvent.click(screen.getByRole('tab', { name: /Shortcuts/ }))
    const caps = [...container.querySelectorAll('kbd')].map((k) => k.textContent)
    expect(caps).toContain('+')
    expect(caps).not.toContain('')
  })
})
