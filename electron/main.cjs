'use strict'
// Electron shell for Animare 3D Animator.
// The frontend is the existing Vite build in ../dist, served over a private
// app:// scheme (a secure context, so IndexedDB, File System Access, fetch() of
// bundled assets etc. behave like they do on the hosted site). A small preload
// bridge (preload.cjs) exposes native Open/Save dialogs and plain fs
// read/write over IPC as window.animare — used by projectStore.js/
// clipLibrary.js instead of the browser's File System Access API, whose
// FileSystemFileHandles lose their permission grant across app restarts
// (see the "Recent Projects/Clips" re-open path).

const { app, BrowserWindow, Menu, protocol, net, shell, session, ipcMain, dialog } = require('electron')
const path = require('node:path')
const fs = require('node:fs')
const fsp = require('node:fs/promises')
const { pathToFileURL } = require('node:url')
const { registerBlenderIpc } = require('./blender.cjs')
const { registerAutoRigIpc } = require('./autorig.cjs')
const { registerPoseEngineIpc } = require('./poseEngine.cjs')
const { writeFileSafely } = require('./safeWrite.cjs')
const { isOwnOrigin: matchesOwnOrigin, isAllowedPermission } = require('./origin.cjs')
const { attachTextMenu } = require('./textMenu.cjs')

const DIST = path.join(__dirname, '..', 'dist')
const DEV_URL = process.env.ELECTRON_START_URL || ''
const APP_ORIGIN = 'app://app'
const ICON = path.join(__dirname, '..', 'build', 'icon.png')
const PRELOAD = path.join(__dirname, 'preload.cjs')

// --- GPU -------------------------------------------------------------------
// Hardware acceleration is left ON (never call app.disableHardwareAcceleration).
// ignore-gpu-blocklist stops Chromium silently falling back to software WebGL
// on drivers it is over-cautious about (notably Windows-on-ARM).
app.commandLine.appendSwitch('ignore-gpu-blocklist')
// Raise V8's old-space ceiling so a heavy project (large meshes/textures
// round-tripped through base64 in .3dcp saves, big undo history, several
// loaded characters) doesn't hit the default heap limit and white-screen;
// this only raises the ceiling; see clearProjectScene/disposeScene work
// below for what actually keeps steady-state usage down.
// --expose-gc lets the app ask for one collection after a project is cleared (see src/three/memoryTrim.js).
app.commandLine.appendSwitch('js-flags', '--max-old-space-size=4096 --expose-gc')

protocol.registerSchemesAsPrivileged([
  {
    scheme: 'app',
    privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true },
  },
])

if (!app.requestSingleInstanceLock()) {
  app.quit()
}

let mainWindow = null

// --- Opening .3dcp files from the OS (double-click / "Open with") -----------
// Windows hands the file path to the app as a command-line argument: on first
// launch in process.argv, and for an already-running instance via the
// 'second-instance' event (single-instance lock above). macOS uses 'open-file'.
// The path is held in `pendingOpenPath` until the renderer says it is ready
// (animare:take-pending-open), after which paths are pushed straight to it.
const PROJECT_EXT = '.3dcp'
let pendingOpenPath = null
let rendererReady = false

function findProjectArg(argv) {
  for (const arg of argv.slice(1)) {
    if (typeof arg !== 'string' || arg.startsWith('-')) continue
    if (!arg.toLowerCase().endsWith(PROJECT_EXT)) continue
    try {
      if (fs.statSync(arg).isFile()) return path.resolve(arg)
    } catch {
      /* not a real file — ignore */
    }
  }
  return null
}

function openProjectPath(filePath) {
  if (!filePath) return
  if (mainWindow && rendererReady && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('animare:open-file', filePath)
  } else {
    pendingOpenPath = filePath
  }
}

pendingOpenPath = findProjectArg(process.argv)

app.on('open-file', (event, filePath) => {
  event.preventDefault()
  if (filePath.toLowerCase().endsWith(PROJECT_EXT)) openProjectPath(path.resolve(filePath))
})

function isOwnOrigin(url) {
  return matchesOwnOrigin(url, DEV_URL)
}

function registerAppProtocol() {
  protocol.handle('app', (request) => {
    const { pathname } = new URL(request.url)
    let rel = decodeURIComponent(pathname)
    if (rel === '/' || rel === '') rel = '/index.html'
    const file = path.normalize(path.join(DIST, rel))
    // Never serve anything outside dist/ (path traversal guard).
    if (file !== DIST && !file.startsWith(DIST + path.sep)) {
      return new Response('Forbidden', { status: 403 })
    }
    return net.fetch(pathToFileURL(file).toString())
  })
}

// --- Confirm dialogs + refocus ---------------------------------------------
// The page's own window.confirm() leaves the window half focused on Windows: buttons still click, but
// native form controls (the <select> popups, e.g. the clip dropdown) stop responding until another
// native dialog has opened and closed. So confirms are shown from here instead, as a message box
// parented to the window (same kind of dialog as Open/Save, which restores focus properly), and keyboard
// focus is handed back to the page afterwards. The call is synchronous so the renderer's
// `if (!confirm(...)) return` call sites stay as they are.
// Only the page contents are re-focused, and only while the window already has focus. Never blur()/focus() the
// window itself: on Windows blur() hands the foreground to another app (File Explorer) and the app is then not
// allowed to take it back, which just flashes both taskbar buttons red.
function refocusWindow(win) {
  if (!win || win.isDestroyed() || !win.isFocused()) return
  win.webContents.focus()
}

function registerDialogIpc() {
  ipcMain.on('animare:confirm', (e, message) => {
    const win = BrowserWindow.fromWebContents(e.sender) || mainWindow
    const choice = dialog.showMessageBoxSync(win, {
      type: 'question',
      buttons: ['OK', 'Cancel'],
      defaultId: 0,
      cancelId: 1,
      noLink: true,
      title: 'Animare 3D Animator',
      message: String(message ?? ''),
    })
    e.returnValue = choice === 0
    refocusWindow(win)
  })

  // Also used after the page's own <input type=file> pickers, which have the same focus problem.
  ipcMain.on('animare:refocus', (e) => {
    refocusWindow(BrowserWindow.fromWebContents(e.sender) || mainWindow)
  })

  // The app's theme changed: match the native caption buttons to its title bar. Only #rrggbb colours are accepted.
  ipcMain.on('animare:titlebar-colors', (e, colors) => {
    const win = BrowserWindow.fromWebContents(e.sender)
    const hex = (v) => (typeof v === 'string' && /^#[0-9a-f]{6}$/i.test(v) ? v : null)
    const color = hex(colors?.color)
    const symbolColor = hex(colors?.symbolColor)
    if (!win || win.isDestroyed() || !color || !symbolColor || typeof win.setTitleBarOverlay !== 'function') return
    try {
      win.setTitleBarOverlay({ color, symbolColor, height: 35 })
    } catch {
      /* platforms without a title bar overlay (macOS) */
    }
  })
}

// --- Native file dialogs / fs, exposed to the renderer via preload.cjs -----
// Paths (unlike FileSystemFileHandles) never go stale, so these back the
// Open/Save/Save As and Recent Projects/Clips flows on desktop builds.
function registerFileIpc() {
  ipcMain.handle('animare:pick-open-file', async (_e, opts = {}) => {
    const { canceled, filePaths } = await dialog.showOpenDialog(mainWindow, {
      properties: ['openFile'],
      filters: opts.filters || [{ name: 'All Files', extensions: ['*'] }],
    })
    if (canceled || !filePaths?.length) return null
    return filePaths[0]
  })

  ipcMain.handle('animare:pick-save-file', async (_e, opts = {}) => {
    const { canceled, filePath } = await dialog.showSaveDialog(mainWindow, {
      defaultPath: opts.suggestedName || undefined,
      filters: opts.filters || [{ name: 'All Files', extensions: ['*'] }],
    })
    if (canceled || !filePath) return null
    return filePath
  })

  ipcMain.handle('animare:read-file', async (_e, filePath) => {
    return fsp.readFile(filePath, 'utf-8')
  })

  // Saves are written safely (see safeWrite.cjs) and tracked, so the window can't close - and the app can't quit -
  // in the middle of one. Saves to the same file run one after another, never two at once.
  ipcMain.handle('animare:write-file', (_e, filePath, contents) => {
    const previous = lastWriteByPath.get(filePath) || Promise.resolve()
    const job = previous.catch(() => {}).then(() => writeFileSafely(filePath, contents)).then(() => true)
    const tracked = job.finally(() => {
      pendingWrites.delete(tracked)
      if (lastWriteByPath.get(filePath) === tracked) lastWriteByPath.delete(filePath)
    })
    pendingWrites.add(tracked)
    lastWriteByPath.set(filePath, tracked)
    return tracked
  })

  ipcMain.handle('animare:base-name', (_e, filePath) => path.basename(filePath))

  // The renderer calls this once on startup: it returns the .3dcp the app was
  // launched with (if any) and marks the renderer ready for live open-file pushes.
  ipcMain.handle('animare:take-pending-open', () => {
    rendererReady = true
    const p = pendingOpenPath
    pendingOpenPath = null
    return p
  })

  // Opening .blend files by running the user's own Blender (see blender.cjs).
  registerBlenderIpc({ ipcMain, dialog, app })
  registerAutoRigIpc({ ipcMain, app })
  registerPoseEngineIpc({ ipcMain, app })
}

// --- Closing the window --------------------------------------------------------
// Closing is handed to the renderer first so it can ask "Save changes?" when there is unsaved
// work (see src/panels/CloseGuard.jsx). The renderer answers right away that it heard (ack),
// then either confirms (closeNow) or, if the person cancels, does nothing and the window stays.
// If it never acknowledges — it crashed or is frozen — the window closes anyway rather than
// becoming impossible to close.
// Writes in progress. The window waits for them before it closes.
const pendingWrites = new Set()
const lastWriteByPath = new Map()
let closeApproved = false
let closeAckTimer = null
let quitRequested = false // File > Quit: on macOS closing the window alone leaves the app running
const CLOSE_ACK_MS = 5000

function registerCloseIpc() {
  ipcMain.on('animare:close-ack', () => {
    clearTimeout(closeAckTimer)
    closeAckTimer = null
  })
  ipcMain.on('animare:close-now', () => {
    clearTimeout(closeAckTimer)
    closeAckTimer = null
    closeApproved = true
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.close()
  })
  // The person picked Cancel on the "Save changes?" box: a Quit that started it is dropped.
  ipcMain.on('animare:close-cancelled', () => {
    quitRequested = false
  })
  // File > Quit goes through exactly the same path as the window's X button.
  ipcMain.on('animare:quit', () => {
    quitRequested = true
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.close()
    else app.quit()
  })
}

function hardenSession() {
  session.defaultSession.setPermissionRequestHandler((wc, permission, callback, details) => {
    callback(isAllowedPermission(permission, details.mediaTypes) && isOwnOrigin(details.requestingUrl || wc.getURL()))
  })
  session.defaultSession.setPermissionCheckHandler((wc, permission, origin, details) => {
    return isAllowedPermission(permission, details?.mediaType ? [details.mediaType] : []) && isOwnOrigin(origin)
  })
}

function buildMenu() {
  // No default menu: it carries the browser-zoom, reload and devtools accelerators
  // (Ctrl +/-/0, Ctrl+R, ...) which fight the app's own viewport zoom and shortcuts.
  // macOS still needs an Edit menu or copy/paste stops working in text fields.
  if (process.platform === 'darwin') {
    Menu.setApplicationMenu(
      Menu.buildFromTemplate([{ role: 'appMenu' }, { role: 'editMenu' }, { role: 'windowMenu' }]),
    )
  } else {
    Menu.setApplicationMenu(null)
  }
}

// GPU/renderer crash recovery: reload at most 3 times per 30 s so a genuinely
// broken GPU can't spin forever.
const crashTimes = []
function recoverRenderer(win) {
  const now = Date.now()
  while (crashTimes.length && now - crashTimes[0] > 30000) crashTimes.shift()
  crashTimes.push(now)
  if (crashTimes.length > 3 || win.isDestroyed()) return
  win.webContents.reload()
}

function createWindow() {
  const win = new BrowserWindow({
    width: 1400,
    height: 900,
    minWidth: 900,
    minHeight: 600,
    show: false,
    backgroundColor: '#101114',
    title: 'Animare 3D Animator',
    icon: fs.existsSync(ICON) ? ICON : undefined,
    autoHideMenuBar: true,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false,
      preload: PRELOAD,
    },
    titleBarStyle: 'hidden',
    titleBarOverlay: {
      color: '#1e1e1e', // Background color of the title bar area
      symbolColor: '#ffffff', // Color of the minimize/maximize/close icons
      height: 35
    },
  })
  mainWindow = win
  closeApproved = false // a fresh window (e.g. reopened on macOS) must ask again
  const wc = win.webContents

  // Lock page/pinch zoom at 100%. The app zooms the 3D camera itself (wheel,
  // trackpad pinch and the on-screen +/- buttons); browser-level zoom would
  // scale the whole UI instead.
  wc.setVisualZoomLevelLimits(1, 1)
  wc.on('did-finish-load', () => wc.setZoomFactor(1))

  win.once('ready-to-show', () => win.show())

  // A reload (crash recovery) wipes the renderer's listeners, so wait for it to
  // check in again before pushing any more open-file requests.
  wc.on('did-start-loading', () => {
    rendererReady = false
  })

  // External links open in the system browser, never in-app.
  wc.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) shell.openExternal(url)
    return { action: 'deny' }
  })
  wc.on('will-navigate', (e, url) => {
    if (isOwnOrigin(url)) return
    e.preventDefault()
    if (/^https?:\/\//i.test(url)) shell.openExternal(url)
  })

  wc.on('render-process-gone', (_e, details) => {
    console.error('[renderer gone]', details.reason, details.exitCode)
    if (details.reason !== 'clean-exit') recoverRenderer(win)
  })

  attachTextMenu(win, Menu)

  wc.on('unresponsive', () => {
    console.warn('[renderer unresponsive] UI thread is blocked; not auto-reloading (could be a long export/decimate) — will recover if it later crashes.')
  })

  if (!app.isPackaged) {
    wc.on('before-input-event', (e, input) => {
      const devtools = input.key === 'F12' || (input.control && input.shift && input.key.toLowerCase() === 'i')
      if (input.type === 'keyDown' && devtools) {
        wc.toggleDevTools()
        e.preventDefault()
      }
    })
  }

  win.loadURL(DEV_URL || `${APP_ORIGIN}/index.html`)
  win.on('close', (event) => {
    // Ask a live renderer immediately so it can observe failures; otherwise wait for writes before closing.
    if (pendingWrites.size && (closeApproved || !rendererReady || wc.isDestroyed() || wc.isCrashed())) {
      event.preventDefault()
      Promise.allSettled([...pendingWrites]).then(() => {
        if (!win.isDestroyed()) win.close()
      })
      return
    }
    if (closeApproved || !rendererReady || wc.isDestroyed() || wc.isCrashed()) return
    event.preventDefault()
    if (closeAckTimer) return // already asking
    wc.send('animare:close-requested')
    closeAckTimer = setTimeout(() => {
      closeAckTimer = null
      closeApproved = true
      if (!win.isDestroyed()) win.close()
    }, CLOSE_ACK_MS)
  })
  win.on('closed', () => {
    if (mainWindow === win) mainWindow = null
  })
}

app.on('second-instance', (_event, argv) => {
  openProjectPath(findProjectArg(argv))
  if (!mainWindow) return
  if (mainWindow.isMinimized()) mainWindow.restore()
  mainWindow.focus()
})

// Chromium restarts a crashed GPU process by itself; the renderer's WebGL
// context-loss handlers (src/three/scene.js) do the visual recovery. Log for diagnosis.
app.on('child-process-gone', (_e, details) => {
  if (details.type === 'GPU') console.error('[gpu process gone]', details.reason, details.exitCode)
})

app.whenReady().then(() => {
  registerAppProtocol()
  registerFileIpc()
  registerDialogIpc()
  registerCloseIpc()
  hardenSession()
  buildMenu()
  createWindow()
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
  })
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin' || quitRequested) app.quit()
})
