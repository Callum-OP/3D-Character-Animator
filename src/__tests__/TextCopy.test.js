// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest'
import { createRequire } from 'node:module'
import { hasSelectedText } from '../three/editClipboard.js'

const { textMenuTemplate } = createRequire(import.meta.url)('../../electron/textMenu.cjs')

afterEach(() => { window.getSelection().removeAllRanges(); document.body.innerHTML = '' })

describe('Copying text in the app', () => {
  it('knows when text is highlighted, so Ctrl+C copies it and not the pose', () => {
    document.body.innerHTML = '<pre id="e">Rigging failed.</pre>'
    expect(hasSelectedText()).toBe(false)
    window.getSelection().selectAllChildren(document.getElementById('e'))
    expect(hasSelectedText()).toBe(true)
  })
  it('offers Copy on highlighted text and the usual items in a text box, and stays away from the 3D view', () => {
    const roles = (p) => textMenuTemplate(p)?.map((i) => i.role).filter(Boolean)
    expect(roles({ selectionText: 'Rigging failed.' })).toEqual(['copy'])
    expect(roles({ isEditable: true, editFlags: { canPaste: true } })).toEqual(['cut', 'copy', 'paste', 'selectAll'])
    expect(textMenuTemplate({ selectionText: '' })).toBeNull()
    expect(textMenuTemplate({ selectionText: 'left over', mediaType: 'canvas' })).toBeNull()
  })
})
