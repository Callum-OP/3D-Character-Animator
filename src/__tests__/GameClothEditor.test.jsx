import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import * as THREE from 'three'
import { useStore } from '../store.js'
import GameClothEditor from '../panels/GameClothEditor.jsx'
import SoftClothEditor from '../panels/SoftClothEditor.jsx'
import { dressCharacter, undressCharacter } from '../three/gameClothActions.js'
import { disposeSoftCloth } from '../three/softcloth.js'
import { performUndo } from '../three/undoPriority.js'
import { clearUndoHistory } from '../three/undoHistory.js'

const part = (name) => Object.assign(new THREE.Mesh(new THREE.PlaneGeometry(1, 1, 3, 3), new THREE.MeshBasicMaterial()), { name })
const zones = (mesh) => useStore.getState().meshOverrides[mesh.uuid]?.softZones || []
let hoodie, cords, body
beforeEach(() => {
  disposeSoftCloth()
  clearUndoHistory()
  useStore.setState({ meshOverrides: {} })
  hoodie = part('Hoodie')
  cords = part('HoodieCords')
  body = part('Body')
})
afterEach(() => { cleanup(); disposeSoftCloth() })

describe('Game cloth editor', () => {
  it('suggests the preset for the part, adds one garment to all selected parts, and undoes it in one step', () => {
    render(<GameClothEditor meshes={[hoodie, cords]} siblings={[hoodie, cords, body]} />)
    expect(screen.getByRole('combobox').value).toBe('hoodie')
    fireEvent.click(screen.getByRole('button', { name: 'Add game cloth' }))
    expect(zones(hoodie)[0]).toMatchObject({ mode: 'game', preset: 'hoodie' })
    expect(zones(cords)[0].group).toBe(zones(hoodie)[0].group)
    performUndo(useStore.getState())
    expect(zones(hoodie)).toHaveLength(0)
    expect(zones(cords)).toHaveLength(0)
  })
  it('changes and removes every part of the garment, also the ones not selected', () => {
    dressCharacter({ meshes: [hoodie, cords, body] })
    render(<GameClothEditor meshes={[hoodie]} siblings={[hoodie, cords, body]} />)
    fireEvent.change(screen.getAllByRole('slider', { name: 'Springiness' })[0], { target: { value: '0.9' } })
    expect(zones(cords)[0].stiffness).toBe(0.9)
    fireEvent.click(screen.getByRole('button', { name: 'Remove game cloth' }))
    expect(zones(hoodie)).toHaveLength(0)
    expect(zones(cords)).toHaveLength(0)
  })
  it('dressing a character keeps what is already set up, and removing leaves other effects', () => {
    useStore.getState().setMeshSoftZones(hoodie.uuid, [{ id: 'zip', mode: 'swing', enabled: true, area: { kind: 'all' } }])
    const model = { meshes: [hoodie, cords, body] }
    expect(dressCharacter(model)).toEqual({ found: 2, added: 1 })
    expect(zones(body)).toHaveLength(0)
    expect(dressCharacter(model)).toEqual({ found: 2, added: 0 })
    undressCharacter(model)
    expect(zones(hoodie).map((z) => z.id)).toEqual(['zip'])
    expect(zones(cords)).toHaveLength(0)
  })
  it('leaves Game cloth out of the Soft cloth list, and adding a soft effect keeps it', () => {
    dressCharacter({ meshes: [hoodie] })
    render(<SoftClothEditor mesh={hoodie} />)
    fireEvent.click(screen.getByRole('button', { name: 'Add effect' }))
    expect(zones(hoodie).map((z) => z.mode)).toEqual(['game', 'soft'])
  })
})
