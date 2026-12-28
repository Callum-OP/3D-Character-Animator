import { afterEach, describe, expect, it } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import MaterialPanel from '../panels/MaterialPanel.jsx'
import { useStore } from '../store.js'

afterEach(cleanup)

describe('style settings in the Lighting tab', () => {
  it('show only for the style they belong to, and work', () => {
    render(<MaterialPanel />)
    expect(screen.queryByText('Brush strokes')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Hand-Painted' }))
    expect(useStore.getState().materialMode).toBe('painted')
    fireEvent.change(screen.getByText('Brush strokes').closest('label').querySelector('input[type=range]'), { target: { value: '0.2' } })
    expect(useStore.getState().paintStrength).toBe(0.2)
    fireEvent.click(screen.getByRole('button', { name: 'Low-Poly' }))
    expect(screen.queryByText('Brush strokes')).toBeNull()
    fireEvent.change(screen.getByText('Detail').closest('label').querySelector('input[type=range]'), { target: { value: '0.8' } })
    expect(useStore.getState().lowPolyDetail).toBe(0.8)
    fireEvent.click(screen.getByRole('button', { name: '2D Anime' }))
    expect(useStore.getState().materialMode).toBe('drawn')
  })
})
