import { describe, it, expect } from 'vitest'
import { render, screen } from '@testing-library/react'
import { useStore } from '../store.js'
import FaceRiggerDialog from '../panels/FaceRiggerDialog.jsx'
import FaceThumb from '../panels/FaceThumb.jsx'
import { FACE_PRESETS } from '../three/faceExpressions.js'

describe('Face Rigger UI', () => {
  it('opens from the store and asks for a character when none is loaded', () => {
    useStore.setState({ faceRiggerOpen: true })
    render(<FaceRiggerDialog />)
    expect(screen.getByRole('dialog', { name: 'Face Rigger' })).toBeTruthy()
    expect(screen.getByText(/Load a character first/)).toBeTruthy()
    useStore.setState({ faceRiggerOpen: false })
  })
  it('draws a face for every preset', () => {
    for (const p of FACE_PRESETS) {
      const { container, unmount } = render(<FaceThumb values={p.values} />)
      expect(container.querySelector('svg path, svg ellipse')).toBeTruthy()
      unmount()
    }
  })
})
