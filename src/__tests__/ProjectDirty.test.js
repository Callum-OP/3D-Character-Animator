import { beforeEach, describe, expect, it } from 'vitest'
import { useStore } from '../store.js'
import { isProjectDirty, markProjectClean } from '../three/projectDirty.js'
import { clearUndoHistory } from '../three/undoHistory.js'

const st = () => useStore.getState()
const info = (name) => ({ name, clipNames: [], bones: [{ name: 'Hips' }] })

beforeEach(() => {
  st().clearAllCharacters()
  st().addCharacter('a', info('A'))
  st().addCharacter('b', info('B'))
  markProjectClean()
})

describe('what counts as unsaved work', () => {
  it('picking another character does not, even when their data differs', () => {
    useStore.setState({ dangleChains: [{ id: 'hair' }], importedClipNames: ['Walk'] })
    markProjectClean()
    st().setActiveCharacterId('a')
    st().setActiveCharacterId('b')
    expect(st().importedClipNames).toEqual(['Walk'])
    expect(isProjectDirty()).toBe(false)
  })

  it('clearing the undo history does not', () => {
    clearUndoHistory()
    expect(isProjectDirty()).toBe(false)
  })

  it.each([
    ['a new clip', () => st().addImportedClipName('Mocap')],
    ['dangle physics', () => useStore.setState({ dangleChains: [{ id: 'hair' }] })],
    ['IK pins', () => st().setIkPins([{ id: 'pin' }])],
    ['a flattener', () => useStore.setState({ flatteners: [{ id: 'flat' }] })],
    ['a keyframe', () => st().addKeyframe('Hips', 0, [0, 0, 0, 1])],
    ['adding a character', () => st().addCharacter('c', info('C'))],
    ['removing a character', () => st().removeCharacter('b')],
  ])('%s does', (_label, edit) => {
    edit()
    expect(isProjectDirty()).toBe(true)
  })
})
