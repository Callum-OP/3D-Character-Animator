import { afterEach, describe, expect, it } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import BonePanel from '../panels/BonePanel.jsx'
import { useStore } from '../store.js'

afterEach(() => {
  cleanup()
  useStore.setState({ modelInfo: null, lockHipMovement: false, hipMovementMode: 'limit' })
})

describe('hip movement control', () => {
  it('starts unchecked and updates the lock when clicked', () => {
    useStore.setState({
      modelInfo: { name: 'Test', bones: [{ name: 'Hips', deform: true }] },
      lockHipMovement: false,
    })
    render(<BonePanel />)
    const checkbox = screen.getByRole('checkbox', { name: 'Lock hip movement' })
    expect(checkbox.checked).toBe(false)
    fireEvent.click(checkbox)
    expect(checkbox.checked).toBe(true)
    expect(useStore.getState().lockHipMovement).toBe(true)
  })

  it('lets users select the hip range behavior and disables it while locked', () => {
    useStore.setState({ modelInfo: { name: 'Test', bones: [{ name: 'Hips', deform: true }] }, lockHipMovement: false, hipMovementMode: 'limit' })
    render(<BonePanel />)
    const mode = screen.getByRole('combobox', { name: 'Hip movement range' })
    expect(mode.value).toBe('limit')
    fireEvent.change(mode, { target: { value: 'follow' } })
    expect(useStore.getState().hipMovementMode).toBe('follow')
    fireEvent.click(screen.getByRole('checkbox', { name: 'Lock hip movement' }))
    expect(mode.disabled).toBe(true)
  })
})
