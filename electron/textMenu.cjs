'use strict'
// Right-click menu for text. Electron has none of its own, so without this nothing in the app (an error message, a
// path, a text box) could be copied or pasted with the mouse. Panels with their own right-click menu cancel the
// event, which keeps this one away.

// params: what Electron's 'context-menu' event says about the spot. → menu template, or null when there is no text there.
function textMenuTemplate(params = {}) {
  const { isEditable, selectionText = '', editFlags = {}, mediaType } = params
  if (mediaType === 'canvas') return null // the 3D view: right-drag moves the camera
  if (isEditable) {
    return [
      { role: 'cut', enabled: editFlags.canCut !== false },
      { role: 'copy', enabled: editFlags.canCopy !== false },
      { role: 'paste', enabled: editFlags.canPaste !== false },
      { type: 'separator' },
      { role: 'selectAll' },
    ]
  }
  return selectionText.trim() ? [{ role: 'copy' }] : null
}

function attachTextMenu(win, Menu) {
  win.webContents.on('context-menu', (_e, params) => {
    const template = textMenuTemplate(params)
    if (template) Menu.buildFromTemplate(template).popup({ window: win })
  })
}

module.exports = { textMenuTemplate, attachTextMenu }
