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

describe('Game cloth settings per outfit', () => {
  const wear = (name) => useStore.setState((s) => ({ meshOverrides: Object.fromEntries([shirt, jacket, tee, hair].map((m) => [m.uuid, { ...s.meshOverrides[m.uuid], visible: !m.userData.animareOutfits || m.userData.animareOutfits.includes(name) }])) }))
  let shirt, jacket, tee, hair, meshes
  beforeEach(() => {
    const tagged = (name, outfits) => Object.assign(part(name), { userData: { animareOutfits: outfits } })
    jacket = tagged('Jacket', ['School'])
    shirt = tagged('Shirt', ['School'])
    tee = tagged('Tee', ['Sport'])
    hair = part('Hair')
    meshes = [jacket, shirt, tee, hair]
    wear('School')
    dressCharacter({ meshes })
  })
  it('sets up every outfit at once, whichever is worn', () => {
    expect(zones(shirt)[0].preset).toBe('under')
    expect(zones(tee)[0].preset).toBe('tshirt')
  })
  it('gives hair its own settings in one outfit and leaves the others alone', () => {
    const { rerender } = render(<GameClothEditor meshes={[hair]} siblings={meshes} />)
    const before = zones(hair)[0].stiffness
    fireEvent.click(screen.getByLabelText('Own settings in School'))
    fireEvent.change(screen.getByRole('slider', { name: 'Springiness' }), { target: { value: '0.95' } })
    expect(zones(hair)[0].stiffness).toBe(before)
    expect(zones(hair)[0].outfits.School.stiffness).toBe(0.95)
    expect(screen.getByRole('slider', { name: 'Springiness' }).value).toBe('0.95')
    wear('Sport')
    rerender(<GameClothEditor meshes={[hair]} siblings={[...meshes]} />)
    expect(screen.getByLabelText('Own settings in Sport').checked).toBe(false)
    expect(Number(screen.getByRole('slider', { name: 'Springiness' }).value)).toBeCloseTo(before)
    wear('School')
    rerender(<GameClothEditor meshes={[hair]} siblings={[...meshes]} />)
    fireEvent.click(screen.getByLabelText('Own settings in School'))
    expect(zones(hair)[0].outfits).toBeUndefined()
    performUndo(useStore.getState())
    expect(zones(hair)[0].outfits.School.stiffness).toBe(0.95)
  })
  it('does not offer it for clothes that are only in one outfit, or for a model with one', () => {
    const { unmount } = render(<GameClothEditor meshes={[jacket]} siblings={meshes} />)
    expect(screen.queryByLabelText(/Own settings/)).toBe(null)
    unmount()
    render(<GameClothEditor meshes={[hair]} siblings={[jacket, shirt, hair]} />)
    expect(screen.queryByLabelText(/Own settings/)).toBe(null)
  })
})
