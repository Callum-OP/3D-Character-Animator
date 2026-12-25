import { PRIVACY_POLICY_URL } from '../links.js'
import { AUDIO_ACCEPT, importAudioFile } from '../three/audioTrack.js'
import { autoRigAvailable } from '../three/autoRig.js'
import { openAccordion } from './Accordion.jsx'
import { isolateItem, isolateTarget, toggleIsolate } from '../three/isolate.js'
import { MODEL_FORMATS, FBX_NEEDS_DESKTOP, canExportFbx, saveImagePNG, saveFramesZip, saveBVH, saveSceneModel, saveUnityPackage } from '../three/exportActions.js'
import { switchToClip, switchToEditAnimation } from '../three/clipSwitch.js'
import { afterClipSaveGuard } from '../three/clipSave.js'
import SaveErrorDialog from './SaveErrorDialog.jsx'
import { confirmDiscardUnsaved, markProjectSaveFailed } from '../three/projectDirty.js'
import { useEffect, useRef, useState } from 'react'
import { useStore } from '../store.js'
import {
  getProjectData,
  applyProjectData,
  importModelAuto,
  importBVHAuto,
  setObjectVisibleById,
  playAllCharacters,
  stopAllCharacters,
  stopActiveCharacter,
  startGlobalClock,
  getAllTimelineDuration,
  addParticleEffect,
} from '../three/scene.js'
import {
  beginStartupProjectCheck,
  finishStartupProjectCheck,
  startNewProject,
} from '../three/defaultCharacter.js'
import {
  hasFileSystemAccess,
  listRecentProjects,
  openRecentProject,
  openProjectFromDisk,
  openProjectFromFileObject,
  openProjectFromPath,
  saveProjectToHandle,
  saveProjectAs,
} from '../three/projectStore.js'
import { pickFileWithInput } from '../three/fsAccess.js'
import { importProjectFromFile } from '../three/importProject.js'
import { modelFileFromInput, MODEL_ACCEPT } from '../three/modelBundle.js'
import { play, pause, stop, hasActiveAction, selectClip, selectEdit, setLoop as engineSetLoop, setSpeed as engineSetSpeed } from '../three/animation.js'
import { runExportShot, canRecordVideo } from '../three/exportShot.js'
import {
  getPose,
  applyPose,
  resetPose,
  mirrorPose,
  symmetrisePose,
} from '../three/posing.js'
import { startObjectAnimation, stopObjectAnimation } from '../three/objects.js'
import { performUndo, performRedo } from '../three/undoPriority.js'
import { peekUndoHistory } from '../three/undoHistory.js'
import { isProjectDirty } from '../three/projectDirty.js'
import { getContextMenuItems, runContextMenuAction } from '../three/contextMenu.js'
import { setCameraToSelection, setCameraToTarget } from '../three/scene.js'
import { resetAllPanelLayouts } from './useFloatingPanel.js'
import { resetSidebarWidth } from './SidebarResizer.jsx'
import { MenuItem, MenuSep, MenuLabel, SubMenu, ContextItems } from './MenuParts.jsx'
import { addLightAndSelect, addCameraAndSelect } from '../three/addSceneItems.js'
import { PARTICLE_PRESETS } from '../three/particleMath.js'
import {
  canCopyCurrentEdit,
  canPasteCurrentEdit,
  copyCurrentEdit,
  pasteCurrentEdit,
  toggleCurrentVisibility,
} from '../three/editClipboard.js'

const SPEEDS = [0.25, 0.5, 1, 1.5, 2]

// Undo / Redo say what they'll act on: "Undo pose change".
const UNDO_NAMES = {
  bone: 'pose change',
  object: 'object change',
  mesh: 'mesh edit',
  keyframe: 'keyframe edit',
  scene: 'scene change',
  look: 'look change',
}

const VIEW_MODES = [
  { value: 'view', label: 'View', key: '1', title: 'Just look around — nothing is selectable' },
  { value: 'object', label: 'Object', key: '2', title: 'Select and move props, characters, cameras and lights' },
  { value: 'bone', label: 'Pose', key: '3', title: 'Select joints and bend or move them', needsCharacter: true },
  { value: 'mesh', label: 'Mesh', key: '4', title: 'Move, rotate or resize parts like eyes and hair' },
]

const TRANSFORM_TOOLS = [
  { value: 'translate', label: 'Move', key: 'W' },
  { value: 'rotate', label: 'Rotate', key: 'E' },
  { value: 'scale', label: 'Resize', key: 'R' },
]

// What's selected right now, in the shape the right-click menu uses, so Edit ▸ Selected offers the same actions.
function selectionTarget(s) {
  if (s.mode === 'mesh') {
    const uuids = s.selectedMeshUuids?.length ? s.selectedMeshUuids : s.selectedMeshUuid ? [s.selectedMeshUuid] : []
    return uuids.length ? { kind: 'meshes', uuids: [...uuids] } : null
  }
  if (s.mode !== 'object') return null
  if (s.selectedCameraId != null) return { kind: 'camera', id: s.selectedCameraId }
  if (s.selectedLightId != null) return { kind: 'light', id: s.selectedLightId }
  const ids = s.selectedObjectIds?.length ? s.selectedObjectIds : s.selectedObjectId != null ? [s.selectedObjectId] : []
  return ids.length ? { kind: 'objects', ids: [...ids] } : null
}

function selectionLabelFor(target, s) {
  if (!target) return ''
  if (target.kind === 'meshes') return target.uuids.length > 1 ? `Selected ${target.uuids.length} parts` : 'Selected part'
  if (target.kind === 'camera') return 'Selected camera'
  if (target.kind === 'light') return 'Selected light'
  if (target.ids.length > 1) return `Selected ${target.ids.length} objects`
  return s.sceneObjects.find((o) => o.id === target.ids[0])?.isCharacter ? 'Selected character' : 'Selected object'
}

const fullscreenSupported = typeof document !== 'undefined' && !!document.documentElement?.requestFullscreen
function toggleFullscreen() {
  if (document.fullscreenElement) document.exitFullscreen?.()
  else document.documentElement.requestFullscreen?.().catch(() => {})
}

// A dropdown row with a title and a one-line description under it, so a menu explains itself.
// Desktop app: the window's own minimise / maximise / close buttons are drawn over the right end of the title bar.
// How wide they are comes from the Window Controls Overlay API where available; otherwise a typical Windows width.
// (macOS puts its buttons on the left, and a browser has none.)
function useCaptionButtonsGap() {
  const [gap, setGap] = useState(0)
  useEffect(() => {
    if (typeof window === 'undefined' || !window.animare) return undefined
    const wco = navigator.windowControlsOverlay
    const mac = /Mac/i.test(navigator.platform || navigator.userAgent || '')
    const measure = () => {
      if (wco?.visible && typeof wco.getTitlebarAreaRect === 'function') {
        const r = wco.getTitlebarAreaRect()
        setGap(Math.max(0, Math.round(window.innerWidth - (r.x + r.width))))
      } else setGap(mac ? 0 : 140)
    }
    measure()
    wco?.addEventListener?.('geometrychange', measure)
    window.addEventListener('resize', measure)
    return () => {
      wco?.removeEventListener?.('geometrychange', measure)
      window.removeEventListener('resize', measure)
    }
  }, [])
  return gap
}

// Title bar icons: simple line drawings in the current text colour, so they follow every theme.
const TitleIcon = ({ children }) => (
  <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    {children}
  </svg>
)
const HelpIcon = () => (
  <TitleIcon>
    <circle cx="12" cy="12" r="9" />
    <path d="M9.4 9.3a2.7 2.7 0 0 1 5.2.9c0 1.8-2.6 2.3-2.6 3.9" />
    <circle cx="12" cy="17.2" r="0.4" fill="currentColor" />
  </TitleIcon>
)
const GEAR_TEETH = Array.from({ length: 8 }, (_, i) => {
  const a = (i * Math.PI) / 4
  return [12 + Math.cos(a) * 7.4, 12 + Math.sin(a) * 7.4, 12 + Math.cos(a) * 9.8, 12 + Math.sin(a) * 9.8]
})
const GearIcon = () => (
  <TitleIcon>
    <circle cx="12" cy="12" r="6.2" />
    <circle cx="12" cy="12" r="2.4" />
    {GEAR_TEETH.map(([x1, y1, x2, y2], i) => (
      <line key={i} x1={x1} y1={y1} x2={x2} y2={y2} strokeWidth="2.8" strokeLinecap="butt" />
    ))}
  </TitleIcon>
)
// A window with its right-hand panel filled in while the side panel is showing (like VS Code's layout toggle).
const PanelIcon = ({ shown }) => (
  <TitleIcon>
    <rect x="3" y="4.5" width="18" height="15" rx="2" />
    <line x1="15" y1="4.5" x2="15" y2="19.5" />
    {shown && <rect x="15" y="4.5" width="6" height="15" rx="1" fill="currentColor" stroke="none" opacity="0.55" />}
  </TitleIcon>
)

function RichItem({ title, desc, onClick, disabled, tip }) {
  return (
    <button role="menuitem" className="titlebar-rich" onClick={onClick} disabled={disabled} title={tip}>
      <span className="titlebar-rich-title">{title}</span>
      {desc && <span className="titlebar-rich-desc">{desc}</span>}
    </button>
  )
}

// A VS Code-style menu row that sits above the viewport/sidebar and shares
// the same window-drag strip as the native minimize/maximize/close buttons
// (drawn by Electron's titleBarOverlay — see electron/main.cjs). The row
// itself is `-webkit-app-region: drag` so it still drags the window; each
// interactive bit (menu buttons, their dropdown items) is carved out with
// `no-drag`, exactly the pattern VS Code and Windows Terminal use.
//
// It reuses the exact same project-file functions as ProjectPanel.jsx and
// shares its "current open file" via the store's currentProject field, so
// opening from here and saving from the sidebar (or vice versa) stay in
// sync — there's only one place that actually owns the file I/O. Likewise
// video export shares exportShot.js with the Export panel.
const MENU_ORDER = ['file', 'edit', 'view', 'animation', 'tools', 'help']

export default function TitleBar({ onOpenSettings, onOpenPoseFinder, onOpenWebcamMocap, onOpenMotionTidy }) {
  const [openMenu, setOpenMenu] = useState(null) // 'file' | 'edit' | 'animation' | 'tools' | 'help' | null
  const [recents, setRecents] = useState([])
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState(null)
  const [saveError, setSaveError] = useState(null)
  const rootRef = useRef(null)
  const modelInputRef = useRef(null)
  const modelFolderInputRef = useRef(null)
  const bvhInputRef = useRef(null)
  const audioInputRef = useRef(null)

  const current = useStore((s) => s.currentProject)
  const setCurrent = useStore((s) => s.setCurrentProject)
  const setLastProjectSave = useStore((s) => s.setLastProjectSave)
  const importedClipNames = useStore((s) => s.importedClipNames)
  const bakedClipNames = useStore((s) => s.modelInfo?.clipNames)
  const videoFormat = useStore((s) => s.exportVideoFormat)
  const canQuit = typeof window !== 'undefined' && !!window.animare?.quit
  const poseFinderAvailable = typeof window !== 'undefined' && !!window.animare?.pose
  const toggleHelp = useStore((s) => s.toggleHelp)
  const sidebarHidden = useStore((s) => s.sidebarHidden)
  const captionGap = useCaptionButtonsGap()
  const toggleSidebar = useStore((s) => s.toggleSidebar)
  const setAutoRiggerOpen = useStore((s) => s.setAutoRiggerOpen)
  const setFaceRiggerOpen = useStore((s) => s.setFaceRiggerOpen)
  const openPoseLibrary = useStore((s) => s.openPoseLibrary)
  const closePoseLibrary = useStore((s) => s.closePoseLibrary)
  const poseLibraryTab = useStore((s) => s.poseLibraryTab)
  const lastPoseLibraryTab = useStore((s) => s.lastPoseLibraryTab)
  const hasCharacter = useStore((s) => !!s.modelInfo)
  const sceneObjects = useStore((s) => s.sceneObjects)
  const hasObjectAnimation = useStore(
    (s) =>
      Object.values(s.objectAnimData || {}).some((keys) => keys && keys.length) ||
      Object.values(s.objectAttachmentData || {}).some((track) => track?.keys?.length) ||
      s.sceneObjects.some((item) => item.kind === 'particles' || item.debris),
  )
  const hasSceneContent = hasCharacter || sceneObjects.length > 0
  const fsAccess = hasFileSystemAccess()
  const exportScale = useStore((s) => s.exportScale)
  const exportPoseMode = 'baked' // matches the Export panel's default; adjust there for other modes
  const mode = useStore((s) => s.mode)
  const selectedObjectId = useStore((s) => s.selectedObjectId)
  const selectedMeshUuid = useStore((s) => s.selectedMeshUuid)
  const meshOverrides = useStore((s) => s.meshOverrides)
  const poseClipboard = useStore((s) => s.poseClipboard)
  const setPoseClipboard = useStore((s) => s.setPoseClipboard)
  const playback = useStore((s) => s.playback)
  const playbackSource = useStore((s) => s.playbackSource)
  const activeClipName = useStore((s) => s.activeClipName)
  const loop = useStore((s) => s.loop)
  const speed = useStore((s) => s.speed)
  const canRecord = canRecordVideo()
  const nativeApp = typeof window !== 'undefined' && !!window.animare?.isElectron
  const showGrid = useStore((s) => s.showGrid)
  const showGround = useStore((s) => s.showGround)
  const showStats = useStore((s) => s.showStats)
  const showTimelineBar = useStore((s) => s.showTimelineBar)
  const sceneCameras = useStore((s) => s.sceneCameras)
  const viewCameraId = useStore((s) => s.viewCameraId)
  const mainCameraFollows = useStore((s) => s.mainCameraFollows)
  const selectedCameraId = useStore((s) => s.selectedCameraId)
  const transformTool = useStore((s) =>
    s.mode === 'mesh' ? s.meshGizmoMode : s.selectedCameraId != null ? s.cameraGizmoMode : s.objectMode,
  )
  const [fullscreen, setFullscreen] = useState(() => typeof document !== 'undefined' && !!document.fullscreenElement)
  useEffect(() => {
    const onChange = () => setFullscreen(!!document.fullscreenElement)
    document.addEventListener('fullscreenchange', onChange)
    return () => document.removeEventListener('fullscreenchange', onChange)
  }, [])
  // The open project's name and whether it has unsaved changes, shown in the title bar and the File menu.
  const [projectDirty, setProjectDirty] = useState(false)
  useEffect(() => {
    const check = () => setProjectDirty(isProjectDirty())
    check()
    const t = setInterval(check, 1000)
    return () => clearInterval(t)
  }, [openMenu])

  // Desktop build: load a .3dcp the OS opened us with (double-click / "Open with"),
  // both at launch and while the app is already running.
  useEffect(() => {
    const native = typeof window !== 'undefined' ? window.animare : null
    if (!native?.isElectron || !native.takePendingOpenFile) return
    beginStartupProjectCheck()
    let cancelled = false
    const openPath = async (filePath) => {
      if (!filePath || cancelled) {
        finishStartupProjectCheck(false)
        return
      }
      if (!(await confirmDiscardUnsaved('open another project'))) {
        finishStartupProjectCheck(false)
        return
      }
      setBusy(true)
      setMsg(null)
      try {
        const opened = await openProjectFromPath(filePath)
        if (cancelled) return
        await applyProjectData(opened.record)
        setCurrent({ name: opened.name, handle: opened.handle })
        finishStartupProjectCheck(true)
      } catch (e) {
        setMsg(e?.message || String(e))
        finishStartupProjectCheck(false)
      } finally {
        setBusy(false)
      }
    }
    const off = native.onOpenFile?.(openPath)
    native.takePendingOpenFile().then(openPath).catch(() => finishStartupProjectCheck(false))
    return () => {
      cancelled = true
      off?.()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  useEffect(() => {
    if (openMenu !== 'file') return
    listRecentProjects().then(setRecents).catch(() => setRecents([]))
  }, [openMenu])


  useEffect(() => {
    if (!msg) return
    const t = setTimeout(() => setMsg(null), 5000)
    return () => clearTimeout(t)
  }, [msg])

  // App-wide file shortcuts, like any desktop app: Ctrl+S / Ctrl+Shift+S / Ctrl+O (and Ctrl+N / Ctrl+Q in the desktop
  // app, where the browser doesn't own them), Ctrl+, for Settings and F11 for full screen. The handlers are re-read
  // from a ref so they always see the current project.
  const shortcutsRef = useRef({})
  useEffect(() => {
    function onKey(e) {
      const h = shortcutsRef.current
      const mod = e.ctrlKey || e.metaKey
      const key = e.key.toLowerCase()
      if (e.key === 'F11' && !mod && fullscreenSupported) {
        e.preventDefault()
        toggleFullscreen()
        return
      }
      if (!mod || e.altKey) return
      let action
      if (key === 's') action = e.shiftKey ? h.saveAs : h.save
      else if (key === 'o' && !e.shiftKey) action = h.open
      else if (key === ',' && !e.shiftKey) action = h.settings
      else if (key === 'n' && !e.shiftKey && h.native) action = h.newProject
      else if (key === 'q' && !e.shiftKey && h.canQuit) action = h.quit
      if (action === undefined) return
      // Claimed even when it can't run right now (nothing to save yet), so the browser's own "Save page" doesn't open.
      e.preventDefault()
      if (action && !h.busy) action()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  // Close on outside click / Escape, same as any menu bar.
  useEffect(() => {
    if (!openMenu) return
    function onDown(e) {
      if (rootRef.current && !rootRef.current.contains(e.target)) setOpenMenu(null)
    }
    function onKey(e) {
      const root = rootRef.current
      if (e.key === 'Escape') {
        // Back to the menu's own button, so keyboard users don't lose their place.
        root?.querySelector('[data-menu][aria-expanded="true"]')?.focus()
        setOpenMenu(null)
        return
      }
      if (!root) return
      // Keyboard: ↑ / ↓ / Home / End move through the open menu, ← / → go to the next menu.
      // Only the items of the menu that has focus (an open fly-out is a menu of its own).
      const menu = document.activeElement?.closest?.('[role="menu"]') || root.querySelector('.titlebar-dropdown')
      if (!menu || !root.contains(menu)) return
      const items = [...menu.querySelectorAll('[role^="menuitem"]')].filter((el) => !el.disabled && el.closest('[role="menu"]') === menu)
      const at = items.indexOf(document.activeElement)
      let next = null
      if (e.key === 'ArrowDown') next = items[at < 0 ? 0 : (at + 1) % items.length]
      else if (e.key === 'ArrowUp') next = items[at < 0 ? items.length - 1 : (at - 1 + items.length) % items.length]
      else if (e.key === 'Home' && at >= 0) next = items[0]
      else if (e.key === 'End' && at >= 0) next = items[items.length - 1]
      else if ((e.key === 'ArrowRight' || e.key === 'ArrowLeft') && (at >= 0 || document.activeElement?.classList.contains('titlebar-menu-btn'))) {
        const order = MENU_ORDER
        const i = order.indexOf(openMenu)
        const target = order[(i + (e.key === 'ArrowRight' ? 1 : -1) + order.length) % order.length]
        e.preventDefault()
        setOpenMenu(target)
        root.querySelector(`[data-menu="${target}"]`)?.focus()
        return
      }
      if (next) {
        e.preventDefault()
        next.focus()
      }
    }
    window.addEventListener('mousedown', onDown)
    window.addEventListener('keydown', onKey)
    return () => {
      window.removeEventListener('mousedown', onDown)
      window.removeEventListener('keydown', onKey)
    }
  }, [openMenu])

  function toggleMenu(name) {
    setOpenMenu((m) => (m === name ? null : name))
  }

  async function withMenuClosed(fn, saving = false) {
    setOpenMenu(null)
    setBusy(true)
    setMsg(null)
    try {
      await fn()
    } catch (e) {
      if (e?.name !== 'AbortError') {
        if (saving) {
          markProjectSaveFailed()
          setSaveError(e)
        }
        else setMsg(e.message || String(e))
      }
    } finally {
      setBusy(false)
    }
  }

  // ---- File: New Project / Open / Save / Save As / Recent ----

  const onOpen = () =>
    withMenuClosed(async () => {
      if (!(await confirmDiscardUnsaved('open another project'))) return
      let opened
      if (fsAccess) {
        try {
          opened = await openProjectFromDisk()
        } catch (e) {
          // Picker refused by the browser (e.g. embedded on itch.io): use a plain file chooser.
          if (e?.message !== 'FILE_SYSTEM_ACCESS_UNAVAILABLE') throw e
        }
      }
      if (!opened) {
        const file = await pickFileWithInput('.3dcp,application/json')
        if (!file) return
        opened = await openProjectFromFileObject(file)
      }
      await applyProjectData(opened.record)
      setCurrent({ name: opened.name, handle: opened.handle })
    })

  const onImportProject = () =>
    withMenuClosed(async () => {
      const result = await importProjectFromFile()
      if (result) setMsg(result.message)
    })

  const onOpenRecentFile = (recent) =>
    withMenuClosed(async () => {
      if (!(await confirmDiscardUnsaved('open another project'))) return
      const { record, handle, name } = await openRecentProject(recent)
      await applyProjectData(record)
      setCurrent({ name, handle })
    })

  const onSave = () =>
    withMenuClosed(async () => {
      const data = getProjectData()
      if (current?.handle) {
        const { name, savedAt } = await saveProjectToHandle(current.handle, { name: current.name, ...data })
        setCurrent((c) => ({ ...c, name }))
        setLastProjectSave({ name, savedAt })
      } else {
        const { handle, name, savedAt } = await saveProjectAs({ name: current?.name || 'Untitled', ...data }, current?.name)
        setCurrent({ name, handle })
        setLastProjectSave({ name, savedAt })
      }
    }, true)

  const onSaveAs = () =>
    withMenuClosed(async () => {
      const data = getProjectData()
      const { handle, name, savedAt } = await saveProjectAs({ name: current?.name || 'Untitled', ...data }, current?.name)
      setCurrent({ name, handle })
      setLastProjectSave({ name, savedAt })
    }, true)

  const onNewProject = () =>
    withMenuClosed(async () => {
      if (!(await confirmDiscardUnsaved('start a new project'))) return
      await startNewProject()
    })

  function onPlay() {
    setOpenMenu(null)
    const s = useStore.getState()
    if (playbackSource === 'edit') {
      s.setDuration(selectEdit(s.animData, s.animDuration, { loop, speed }))
    } else if ((playback === 'stopped' || !hasActiveAction()) && activeClipName) {
      s.setDuration(selectClip(activeClipName, { loop, speed, inPlace: s.removeClipMovement }, s.animData))
    }
    if (play()) s.setPlayback('playing')
    else {
      s.setPlayback('paused')
      setMsg('This clip has one pose frame, so there is nothing to play.')
    }
  }

  function onPause() {
    setOpenMenu(null)
    pause()
    useStore.getState().setPlayback('paused')
  }

  function onStop() {
    setOpenMenu(null)
    stopActiveCharacter()
    useStore.getState().setPlayback('stopped')
    useStore.getState().setCurrentTime(0)
  }

  function onPlayAll() {
    setOpenMenu(null)
    const store = useStore.getState()
    const reachedFirstClipEnd =
      store.stopAtFirstClipEnd &&
      store.playback === 'paused' &&
      store.globalTime >= getAllTimelineDuration({ stopAtFirstClipEnd: true }) - 1e-3
    if (reachedFirstClipEnd) {
      stopAllCharacters()
      stopObjectAnimation()
    }
    const { started: charactersStarted, minDuration } = playAllCharacters({
      stopAtFirstClipEnd: store.stopAtFirstClipEnd,
    })
    const objectStarted = startObjectAnimation() > 0 ? 1 : 0
    const started = charactersStarted + objectStarted
    if (started > 0) {
      startGlobalClock(true, {
        duration: store.stopAtFirstClipEnd && charactersStarted ? minDuration : undefined,
        stopAtFirstClipEnd: store.stopAtFirstClipEnd,
      })
    }
    setMsg(started ? `Playing ${started} active animation track${started === 1 ? '' : 's'} across the scene.` : 'Nothing to play — select a clip or create object motion first.')
  }

  function onStopAll() {
    setOpenMenu(null)
    stopAllCharacters()
    stopObjectAnimation()
  }

  // ---- File > Import ----
  // One picker for models: whichever file is chosen, importModelAuto (in
  // scene.js) decides character-vs-prop by whether the file has a skeleton,
  // so there's nothing to ask the user up front.
  function onPickImportModel() {
    setOpenMenu(null)
    modelInputRef.current?.click()
  }
  function onPickImportModelFolder() {
    setOpenMenu(null)
    modelFolderInputRef.current?.click()
  }
  // Handles a single file, several files picked together (a model + its textures)
  // and a picked folder — all packed into one file by modelFileFromInput.
  function onImportModelFile(e) {
    const picked = Array.from(e.target.files || []) // copy before the input is cleared
    e.target.value = ''
    if (!picked.length) return
    withMenuClosed(async () => {
      const file = await modelFileFromInput(picked)
      const { kind, name } = await importModelAuto(file)
      setMsg(kind === 'character' ? `Imported "${name}" as a new character.` : `Imported "${name}" as an object.`)
    })
  }

  function onPickImportAudio() {
    setOpenMenu(null)
    audioInputRef.current?.click()
  }
  async function onImportAudioFile(e) {
    const file = e.target.files?.[0]
    e.target.value = ''
    if (!file) return
    try {
      const track = await importAudioFile(file)
      openAccordion('animate')
      setMsg(`Added “${track.name}”. Its settings and lip sync are under Animate.`)
    } catch (err) {
      setMsg(err.message || String(err))
    }
  }

  // BVH always targets the active character, using the same auto-guessed
  // bone mapping the Animate panel's mapping editor starts from (see
  // beginBVHImport/applyBVHRetarget in animation.js) — no manual mapping
  // step here, so this is best for a rig that already matches common bone
  // naming. For fine control over the mapping, use Animate > Import BVH.
  function onPickImportBVH() {
    setOpenMenu(null)
    bvhInputRef.current?.click()
  }
  function onImportBVHFile(e) {
    const file = e.target.files && e.target.files[0]
    e.target.value = ''
    if (!file) return
    withMenuClosed(async () => {
      const { name, matched, total } = await importBVHAuto(file)
      setMsg(`Imported "${name}" (${matched}/${total} bones auto-matched) and selected it as the active clip.`)
    })
  }

  // ---- File > Export ----

  const name = useStore.getState().modelInfo?.name || 'render'

  const onExportPNG = () =>
    withMenuClosed(async () => {
      setMsg(saveImagePNG(name).message)
    })

  const onExportModel = (format) =>
    withMenuClosed(async () => {
      const slow = MODEL_FORMATS.find((f) => f.value === format)?.needsBlender
      const result = await (slow ? saveSceneModel(format, name, { onStatus: setMsg }) : saveSceneModel(format, name))
      setMsg(result.message)
    })

  const onExportUnity = () =>
    withMenuClosed(async () => {
      const result = await saveUnityPackage(name, { onStatus: setMsg })
      setMsg(result.message)
    })

  const onExportBVH = () =>
    withMenuClosed(async () => {
      setMsg(saveBVH(name).message)
    })

  const onExportFrames = () =>
    withMenuClosed(async () => {
      const result = await saveFramesZip(name, (frame, total) => {
        setMsg(frame ? `Saving animation frames… ${frame} of ${total}` : `Preparing ${total} animation frames…`)
      })
      setMsg(result.message)
    })

  // Video follows the Export panel's saved settings (size, frame rate, quality, format, camera).
  const onExportVideo = (record) =>
    withMenuClosed(async () => {
      runExportShot({ record, name, onStatus: setMsg })
    })

  function onMoreExportOptions() {
    setOpenMenu(null)
    openAccordion('export')
  }

  // ---- Animation: loop, speed, clip list ----

  function onToggleLoop() {
    setOpenMenu(null)
    const next = !loop
    useStore.getState().setLoop(next)
    engineSetLoop(next)
  }

  function onSetSpeed(value) {
    useStore.getState().setSpeed(value)
    engineSetSpeed(value)
    setOpenMenu(null)
  }

  function onPickClip(clipName) {
    setOpenMenu(null)
    if (clipName == null) {
      switchToEditAnimation({ loop, speed })
      return
    }
    afterClipSaveGuard('switch to another clip', () => {
      const warning = switchToClip(clipName, { loop, speed })
      if (warning) setMsg(warning)
    })
  }

  function onManageClips() {
    setOpenMenu(null)
    openAccordion('animate')
    useStore.getState().setManageClipsRequested(true)
  }

  // File > Quit does what the window's X does: the main process asks the page first, so unsaved
  // work gets the same "Save changes?" box.
  function onQuit() {
    setOpenMenu(null)
    window.animare?.quit?.()
  }

  // ---- Edit: shared undo/redo history and mode-aware copy/paste. ----

  function onUndo() {
    setOpenMenu(null)
    performUndo(useStore.getState())
  }

  function onRedo() {
    setOpenMenu(null)
    performRedo(useStore.getState())
  }

  function onCopyPose() {
    setOpenMenu(null)
    setPoseClipboard(getPose())
    setMsg('Pose copied.')
  }

  function onPastePose() {
    setOpenMenu(null)
    if (!poseClipboard) return
    const { applied, missing } = applyPose(poseClipboard)
    setMsg(`Pasted ${applied} bone(s)` + (missing.length ? `, ${missing.length} skipped.` : '.'))
  }

  function onCutPose() {
    setOpenMenu(null)
    setPoseClipboard(getPose())
    resetPose()
    setMsg('Pose cut (copied, then reset to rest).')
  }

  function onCopyCurrentEdit() {
    setOpenMenu(null)
    const copied = copyCurrentEdit()
    if (copied) {
      const label = copied === 'pose'
        ? 'Pose'
        : copied === 'mesh'
          ? 'Mesh transform'
          : copied === 'character'
            ? 'Character'
            : copied === 'camera'
              ? 'Camera'
              : copied === 'light'
                ? 'Light'
                : 'Object'
      setMsg(`${label} copied.`)
    }
  }

  function onPasteCurrentEdit() {
    setOpenMenu(null)
    const pasted = pasteCurrentEdit()
    if (!pasted) return
    if (pasted.type === 'pose') {
      const { applied, missing } = pasted.result
      setMsg(`Pasted ${applied} bone(s)` + (missing.length ? `, ${missing.length} skipped.` : '.'))
    } else if (pasted.type === 'object') {
      setMsg(`Pasted "${pasted.result.name}".`)
    } else if (pasted.type === 'character') {
      setMsg(`Pasted "${pasted.result.name}".`)
    } else if (pasted.type === 'camera' || pasted.type === 'light') {
      setMsg(`Pasted "${pasted.result.name}".`)
    } else {
      setMsg('Mesh transform pasted.')
    }
  }

  function onAddLight() {
    setOpenMenu(null)
    addLightAndSelect()
  }

  function onAddCamera() {
    setOpenMenu(null)
    addCameraAndSelect()
  }

  function onAddParticles(preset) {
    setOpenMenu(null)
    addParticleEffect(preset)
    useStore.getState().setMode('object')
  }

  function onToggleAllVisibility() {
    setOpenMenu(null)
    const visible = anyObjectHidden
    for (const entry of sceneObjects) setObjectVisibleById(entry.id, visible)
  }

  const visibilityObject = sceneObjects.find((entry) => entry.id === selectedObjectId)
  const visibilityAvailable = mode === 'mesh'
    ? !!selectedMeshUuid
    : mode === 'object' && !!visibilityObject
  const currentVisible = mode === 'mesh'
    ? meshOverrides[selectedMeshUuid]?.visible !== false
    : visibilityObject?.visible !== false
  const anyObjectHidden = sceneObjects.some((entry) => entry.visible === false)
  const isolate = openMenu === 'edit' ? isolateItem(isolateTarget()) : null
  const editCopyAvailable = canCopyCurrentEdit()
  const editPasteAvailable = canPasteCurrentEdit()

  const poseToolsAvailable = hasCharacter && mode === 'bone'

  // Wraps a menu action so the menu closes first.
  const run = (fn) => () => {
    setOpenMenu(null)
    fn()
  }
  const transport = (action) => run(() => useStore.getState().requestTransport(action))

  const undoDomain = openMenu === 'edit' ? peekUndoHistory('undo') : null
  const redoDomain = openMenu === 'edit' ? peekUndoHistory('redo') : null

  const selectedObject = sceneObjects.find((entry) => entry.id === selectedObjectId)
  const copyLabel = mode === 'object' ? (selectedObject?.isCharacter ? 'Copy Character' : 'Copy Object') : mode === 'mesh' ? 'Copy Mesh Transform' : 'Copy'
  const pasteLabel = mode === 'object' ? 'Paste Object or Character' : mode === 'mesh' ? 'Paste Mesh Transform' : 'Paste'

  // Edit ▸ Selected …: the right-click menu's actions for whatever is selected (minus Copy / Paste, listed above).
  const selTarget = openMenu === 'edit' ? selectionTarget(useStore.getState()) : null
  const selectionItems = selTarget ? getContextMenuItems(selTarget).filter((it) => it.id !== 'copy' && it.id !== 'paste') : []
  const selectionLabel = selectionLabelFor(selTarget, useStore.getState())
  function onSelectionAction(actionId) {
    setOpenMenu(null)
    Promise.resolve(runContextMenuAction(actionId, selTarget)).catch((e) => setMsg(e?.message || String(e)))
  }

  function onMirror(region) {
    setOpenMenu(null)
    if (mirrorPose(region) < 0) setMsg(`Couldn't identify the ${region} body bones on this rig.`)
  }

  function setTransformTool(tool) {
    const s = useStore.getState()
    if (s.mode === 'mesh') s.setMeshGizmoMode(tool)
    else if (s.selectedCameraId != null) s.setCameraGizmoMode(tool)
    else s.setObjectMode(tool)
  }

  // Same as the F key: the selected camera or light, else the part / joint / object.
  function frameSelection() {
    const s = useStore.getState()
    if (s.selectedCameraId != null) setCameraToTarget('camera', s.selectedCameraId)
    else if (s.selectedLightId != null) setCameraToTarget('light', s.selectedLightId)
    else setCameraToSelection()
  }

  function onResetLayout() {
    resetAllPanelLayouts()
    resetSidebarWidth()
  }

  const allClipNames = [...(bakedClipNames || []), ...importedClipNames]

  const canSave = hasSceneContent || !!current
  shortcutsRef.current = {
    busy,
    native: nativeApp,
    canQuit,
    save: canSave ? onSave : null,
    saveAs: canSave ? onSaveAs : null,
    open: onOpen,
    newProject: canSave ? onNewProject : null,
    settings: () => onOpenSettings?.(),
    quit: onQuit,
  }

  // A top-level menu button (File, Edit, View, Animation, Tools).
  const menuButton = (id, label, disabled = false) => (
    <button
      className={'titlebar-menu-btn' + (openMenu === id ? ' active' : '')}
      onClick={() => toggleMenu(id)}
      // Once one menu is open, pointing at another opens it, like any menu bar.
      onMouseEnter={() => openMenu && openMenu !== id && !disabled && setOpenMenu(id)}
      data-menu={id}
      aria-haspopup="menu"
      aria-expanded={openMenu === id}
      disabled={disabled}
    >
      {label}
    </button>
  )

  return (
    <div className="titlebar" ref={rootRef}>
      <input ref={modelInputRef} type="file" accept={MODEL_ACCEPT} multiple style={{ display: 'none' }} onChange={onImportModelFile} />
      <input ref={modelFolderInputRef} type="file" webkitdirectory="" directory="" multiple style={{ display: 'none' }} onChange={onImportModelFile} />
      <input ref={audioInputRef} type="file" accept={AUDIO_ACCEPT} style={{ display: 'none' }} onChange={onImportAudioFile} />
      <input ref={bvhInputRef} type="file" accept=".bvh" style={{ display: 'none' }} onChange={onImportBVHFile} />

      <div className="titlebar-brand">
        <img src={`${import.meta.env.BASE_URL}logo.png`} alt="" className="titlebar-logo" />
      </div>

      <div className="titlebar-menu">
        <div className="titlebar-menu-item">
          {menuButton('file', 'File', busy)}
          {openMenu === 'file' && (
            <div className="titlebar-dropdown titlebar-dropdown-menu" role="menu" aria-label="File">
              <div className="mi-project" title={projectDirty ? 'This project has changes that are not saved yet' : undefined}>
                <span className="mi-project-name">{current?.name || 'Untitled project'}</span>
                {projectDirty && <span className="mi-project-dirty">unsaved changes</span>}
              </div>
              <MenuItem label="New Project" hint={nativeApp ? 'Ctrl+N' : undefined} onClick={onNewProject} disabled={busy} />
              <MenuItem label="Open Project…" hint="Ctrl+O" onClick={onOpen} />
              <SubMenu label="Open Recent" scroll disabled={recents.length === 0} title={recents.length ? undefined : 'Projects you open or save show up here'}>
                {recents.map((r) => (
                  <MenuItem
                    key={r.id}
                    label={r.name}
                    disabled={!r.handle}
                    title={r.handle ? r.name : `${r.name} — reopen via "Open Project…"`}
                    onClick={() => onOpenRecentFile(r)}
                  />
                ))}
              </SubMenu>
              <MenuSep />
              <MenuItem label="Save" hint="Ctrl+S" onClick={onSave} disabled={!hasSceneContent && !current} />
              <MenuItem label="Save As…" hint="Ctrl+Shift+S" onClick={onSaveAs} disabled={!hasSceneContent && !current} />
              <MenuSep />
              <SubMenu label="Import">
                <MenuItem
                  label="Model or character…"
                  onClick={onPickImportModel}
                  title="FBX, GLB / glTF, OBJ, DAE, STL, PLY, USDZ, BLEND, ZIP or RAR. Rigged files (with bones) come in as a new character; everything else as an object"
                />
                <MenuItem label="Model folder…" onClick={onPickImportModelFolder} title="Pick a model's folder — its textures and materials come along" />
                <MenuItem
                  label="Animation (.bvh)…"
                  onClick={onPickImportBVH}
                  disabled={!hasCharacter}
                  title={hasCharacter ? 'Applies to the active character, using the best-guess bone mapping' : 'Load a character first'}
                />
                <MenuItem label="Sound…" onClick={onPickImportAudio} title="WAV, MP3, OGG, M4A or FLAC. Plays with the animation, and can drive a character's mouth (Animate > Sound & lip sync)" />
                <MenuSep />
                <MenuItem label="Another project into this one…" onClick={onImportProject} title="Add another project's characters, objects and animations to this one" />
              </SubMenu>
              <SubMenu label="Export" disabled={!hasSceneContent} title={hasSceneContent ? undefined : 'Load something first'}>
                <MenuLabel>Video</MenuLabel>
                <MenuItem
                  label={`Record video (${videoFormat === 'mp4' ? '.mp4' : '.webm'})`}
                  onClick={() => onExportVideo(true)}
                  disabled={!canRecord}
                  title={canRecord ? 'Records the whole animation using the Export panel’s size, frame rate and quality' : 'Not supported in this browser'}
                />
                <MenuItem label="Preview video" onClick={() => onExportVideo(false)} title="Plays the animation exactly as the video would look — nothing is saved" />
                <MenuLabel>Image</MenuLabel>
                <MenuItem label="Current view (.png)" onClick={onExportPNG} />
                <MenuItem label="All animation frames (.zip)" onClick={onExportFrames} title="Every animation frame as a numbered PNG in one zip" />
                <MenuLabel>Animation &amp; 3D</MenuLabel>
                <MenuItem label="Animation (.bvh)" onClick={onExportBVH} disabled={!hasCharacter} />
                <SubMenu label="Scene model">
                  {MODEL_FORMATS.map((f) => (
                    <MenuItem
                      key={f.value}
                      label={`Scene model (.${f.ext})${f.value === 'glb' ? ' — recommended' : ''}`}
                      onClick={() => onExportModel(f.value)}
                      disabled={!!f.needsBlender && !canExportFbx()}
                      title={f.needsBlender && !canExportFbx() ? FBX_NEEDS_DESKTOP : f.hint}
                    />
                  ))}
                </SubMenu>
                <MenuItem
                  label="Unity package (.unitypackage)"
                  onClick={onExportUnity}
                  disabled={!canExportFbx()}
                  title={canExportFbx() ? 'Every character and object as .fbx, with clips and import settings ready for Unity' : FBX_NEEDS_DESKTOP}
                />
                <MenuSep />
                <MenuItem label="More export options…" onClick={onMoreExportOptions} title="Size, frame rate, quality, pose and material options live in the Export section of the side panel" />
              </SubMenu>
              <MenuSep />
              <MenuItem label="Settings…" hint="Ctrl+," onClick={run(() => onOpenSettings?.())} />
              {canQuit && (
                <>
                  <MenuSep />
                  <MenuItem label="Quit" hint="Ctrl+Q" onClick={onQuit} title="Close the app (asks to save first if there are unsaved changes)" />
                </>
              )}
            </div>
          )}
        </div>

        <div className="titlebar-menu-item">
          {menuButton('edit', 'Edit')}
          {openMenu === 'edit' && (
            <div className="titlebar-dropdown titlebar-dropdown-menu" role="menu" aria-label="Edit">
              <MenuItem label={undoDomain ? `Undo ${UNDO_NAMES[undoDomain] || 'last edit'}` : 'Undo'} hint="Ctrl+Z" onClick={onUndo} disabled={!undoDomain} />
              <MenuItem label={redoDomain ? `Redo ${UNDO_NAMES[redoDomain] || 'last edit'}` : 'Redo'} hint="Ctrl+Shift+Z" onClick={onRedo} disabled={!redoDomain} />
              <MenuSep />
              {poseToolsAvailable ? (
                <>
                  <MenuItem label="Cut Pose" hint="Ctrl+X" onClick={onCutPose} title="Copy the pose, then straighten the character back to its rest pose" />
                  <MenuItem label="Copy Pose" hint="Ctrl+C" onClick={onCopyPose} />
                  <MenuItem label="Paste Pose" hint="Ctrl+V" onClick={onPastePose} disabled={!poseClipboard} />
                </>
              ) : (
                <>
                  <MenuItem label={copyLabel} hint="Ctrl+C" onClick={onCopyCurrentEdit} disabled={!editCopyAvailable} />
                  <MenuItem label={pasteLabel} hint="Ctrl+V" onClick={onPasteCurrentEdit} disabled={!editPasteAvailable} />
                </>
              )}
              {selectionItems.length > 0 && (
                <SubMenu label={selectionLabel}>
                  <ContextItems items={selectionItems} onRun={onSelectionAction} />
                </SubMenu>
              )}
              <MenuSep />
              <SubMenu label="Pose" disabled={!hasCharacter} title={hasCharacter ? undefined : 'Load a character first'}>
                <MenuItem label="Reset to rest pose" onClick={run(() => resetPose())} title="Straighten every joint back to the rest pose" />
                <MenuLabel>Mirror</MenuLabel>
                <MenuItem label="Whole pose" onClick={() => onMirror('whole')} title="Swap the left and right sides of the pose" />
                <MenuItem label="Upper body" onClick={() => onMirror('upper')} title="Swap left and right above the hips" />
                <MenuItem label="Lower body" onClick={() => onMirror('lower')} title="Swap left and right below the hips" />
                <MenuLabel>Make symmetrical</MenuLabel>
                <MenuItem label="Copy left side to right" onClick={run(() => symmetrisePose('left'))} />
                <MenuItem label="Copy right side to left" onClick={run(() => symmetrisePose('right'))} />
                <MenuItem label="Meet in the middle" onClick={run(() => symmetrisePose('average'))} />
              </SubMenu>
              <SubMenu label="Show / Hide" disabled={!visibilityAvailable && sceneObjects.length === 0}>
                <MenuItem
                  label={currentVisible ? 'Hide selected' : 'Show selected'}
                  hint="H"
                  disabled={!visibilityAvailable}
                  title={visibilityAvailable ? undefined : 'Select an object (Object mode) or a part (Mesh mode) first'}
                  onClick={run(() => toggleCurrentVisibility())}
                />
                <MenuItem
                  label={isolate?.label || 'Hide everything else'}
                  hint="Shift+H"
                  disabled={!isolate}
                  title={isolate ? isolate.hint : 'Select an object (Object mode) or a part (Mesh mode) first'}
                  onClick={run(() => toggleIsolate())}
                />
                <MenuItem label={anyObjectHidden ? 'Show all objects' : 'Hide all objects'} onClick={onToggleAllVisibility} disabled={sceneObjects.length === 0} />
              </SubMenu>
              <SubMenu label="Add">
                <MenuItem label="Model or character…" onClick={onPickImportModel} title="Rigged files come in as a new character; everything else as an object" />
                <MenuItem label="Light" onClick={onAddLight} />
                <MenuItem label="Camera" onClick={onAddCamera} />
                <SubMenu label="Particles">
                  {PARTICLE_PRESETS.map((p) => (
                    <MenuItem key={p.id} label={p.label} title={p.hint} onClick={() => onAddParticles(p.id)} />
                  ))}
                </SubMenu>
              </SubMenu>
            </div>
          )}
        </div>

        <div className="titlebar-menu-item">
          {menuButton('view', 'View')}
          {openMenu === 'view' && (
            <div className="titlebar-dropdown titlebar-dropdown-menu" role="menu" aria-label="View">
              <MenuLabel>Mode</MenuLabel>
              {VIEW_MODES.map((m) => (
                <MenuItem
                  key={m.value}
                  label={m.label}
                  hint={m.key}
                  radio
                  checked={mode === m.value}
                  disabled={m.needsCharacter && !hasCharacter}
                  title={m.title}
                  onClick={run(() => useStore.getState().setMode(m.value))}
                />
              ))}
              <SubMenu label="Transform tool" disabled={mode !== 'object' && mode !== 'mesh'} title={mode === 'object' || mode === 'mesh' ? undefined : 'For Object and Mesh mode'}>
                {TRANSFORM_TOOLS.filter((t) => !(t.value === 'scale' && mode === 'object' && selectedCameraId != null)).map((t) => (
                  <MenuItem key={t.value} label={t.label} hint={t.key} radio checked={transformTool === t.value} onClick={run(() => setTransformTool(t.value))} />
                ))}
              </SubMenu>
              <MenuSep />
              <MenuItem label="Frame selected" hint="F" onClick={run(frameSelection)} disabled={!hasSceneContent} title="Move the view to centre on the selection" />
              <SubMenu label="Look through camera" scroll disabled={sceneCameras.length === 0} title={sceneCameras.length ? undefined : 'Add a camera first (Edit ▸ Add ▸ Camera)'}>
                <MenuItem label="Free view" hint="0" radio checked={viewCameraId == null} onClick={run(() => useStore.getState().setViewCameraId(null))} />
                <MenuSep />
                {sceneCameras.map((c) => (
                  <MenuItem key={c.id} label={c.name || 'Camera'} radio checked={viewCameraId === c.id} onClick={run(() => useStore.getState().setViewCameraId(c.id))} />
                ))}
              </SubMenu>
              <MenuItem label="Follow active character" checked={mainCameraFollows} onClick={run(() => useStore.getState().setMainCameraFollows(!mainCameraFollows))} title="The main camera (the free view) moves along with the active character as the animation moves" />
              <MenuSep />
              <MenuItem label="Side panel" hint="Ctrl+B" checked={!sidebarHidden} onClick={run(toggleSidebar)} />
              <MenuItem label="Timeline bar" checked={showTimelineBar} onClick={run(() => useStore.getState().setShowTimelineBar(!showTimelineBar))} />
              <MenuItem label="Grid" checked={showGrid} onClick={run(() => useStore.getState().setShowGrid(!showGrid))} />
              <MenuItem label="Ground" checked={showGround} onClick={run(() => useStore.getState().setShowGround(!showGround))} />
              <MenuItem label="Performance stats" checked={showStats} onClick={run(() => useStore.getState().setShowStats(!showStats))} />
              <MenuSep />
              <MenuItem label="Full screen" hint="F11" checked={fullscreen} onClick={run(toggleFullscreen)} disabled={!fullscreenSupported} />
              <MenuItem label="Reset panel layout" onClick={run(onResetLayout)} title="Put the side panel, Pose Library and tool windows back to their usual size and place" />
            </div>
          )}
        </div>

        <div className="titlebar-menu-item">
          {menuButton('animation', 'Animation')}
          {openMenu === 'animation' && (
            <div className="titlebar-dropdown titlebar-dropdown-menu" role="menu" aria-label="Animation">
              {playback === 'playing' ? (
                <MenuItem label="Pause" hint="Space" onClick={onPause} disabled={!hasCharacter} />
              ) : (
                <MenuItem label="Play" hint="Space" onClick={onPlay} disabled={!hasCharacter} />
              )}
              <MenuItem label="Stop" onClick={onStop} disabled={!hasCharacter} />
              <SubMenu label="Go to" disabled={!hasCharacter}>
                <MenuItem label="Start" hint="Home" onClick={transport('start')} />
                <MenuItem label="Previous frame" hint="←" onClick={transport('stepBack')} />
                <MenuItem label="Next frame" hint="→" onClick={transport('stepForward')} />
                <MenuItem label="End" hint="End" onClick={transport('end')} />
              </SubMenu>
              <MenuItem
                label="Key Position"
                hint="K"
                onClick={transport('keyPosition')}
                disabled={!hasCharacter || playback === 'playing'}
                title="Save the character's current pose, position and face at the current frame"
              />
              <MenuSep />
              <MenuItem label="Loop" checked={loop} onClick={onToggleLoop} disabled={!hasCharacter} />
              <SubMenu label={`Speed (${speed}×)`} disabled={!hasCharacter}>
                {SPEEDS.map((v) => (
                  <MenuItem key={v} label={`${v}×${v === 1 ? ' (normal)' : ''}`} radio checked={speed === v} onClick={() => onSetSpeed(v)} />
                ))}
              </SubMenu>
              <MenuSep />
              <SubMenu label="Clip" scroll disabled={!hasCharacter}>
                <MenuItem
                  label="Editable animation (keyframes)"
                  radio
                  checked={playbackSource === 'edit'}
                  onClick={() => onPickClip(null)}
                  title="The character's own keyframe animation, edited in the Animate section"
                />
                {allClipNames.length > 0 && <MenuLabel>Clips on this character</MenuLabel>}
                {allClipNames.map((clipName) => (
                  <MenuItem
                    key={clipName}
                    label={clipName}
                    radio
                    checked={playbackSource === 'clip' && activeClipName === clipName}
                    onClick={() => onPickClip(clipName)}
                    title={clipName}
                  />
                ))}
              </SubMenu>
              <MenuItem label="Manage clips…" onClick={onManageClips} disabled={!hasCharacter} title="Open the clip tools in the Animate section: rename, trim, mirror, combine, delete" />
              <MenuSep />
              <SubMenu label="Whole scene" disabled={!hasCharacter && !hasObjectAnimation}>
                <MenuItem label="Play all" onClick={onPlayAll} title="Play every character's clip and all object motion together" />
                <MenuItem label="Stop all" onClick={onStopAll} />
              </SubMenu>
              <SubMenu label="Motion capture">
                <MenuItem label="Import animation (.bvh)…" onClick={onPickImportBVH} disabled={!hasCharacter} title={hasCharacter ? 'Applies to the active character, using the best-guess bone mapping' : 'Load a character first'} />
                <MenuItem label="Export animation (.bvh)" onClick={onExportBVH} disabled={!hasCharacter} />
                <MenuSep />
                <MenuItem label="Video to motion (Pose Finder)…" onClick={run(() => onOpenPoseFinder?.())} />
                <MenuItem label="Webcam motion capture…" onClick={run(() => onOpenWebcamMocap?.())} />
                <MenuItem label="Clean up a clip (Tidy Poses)…" onClick={run(() => onOpenMotionTidy?.())} />
              </SubMenu>
            </div>
          )}
        </div>

        <div className="titlebar-menu-item">
          <button
            className={'titlebar-menu-btn' + (poseLibraryTab ? ' active' : '')}
            onClick={() => { setOpenMenu(null); if (poseLibraryTab) closePoseLibrary(); else openPoseLibrary(lastPoseLibraryTab) }}
          >
            Pose Library
          </button>
        </div>

        <div className="titlebar-menu-item">
          {menuButton('tools', 'Tools')}
          {openMenu === 'tools' && (
            <div className="titlebar-dropdown titlebar-dropdown-wide" role="menu">
              <div className="titlebar-dropdown-label">Rigging</div>
              <RichItem
                title="Rig a character…"
                desc={autoRigAvailable() ? 'Add a skeleton and skin weights to a model' : 'Add a skeleton and skin weights · desktop app + Blender needed'}
                onClick={() => { setOpenMenu(null); setAutoRiggerOpen(true) }}
              />
              <RichItem
                title="Face Rigger…"
                desc="Give a face shape keys for expressions (smile, blink, jaw…)"
                onClick={() => { setOpenMenu(null); setFaceRiggerOpen(true) }}
              />
              <div className="titlebar-dropdown-sep" />
              <div className="titlebar-dropdown-label">Motion</div>
              <RichItem
                title="Pose Finder…"
                desc={poseFinderAvailable ? 'Turn a video into a mocap clip' : 'Turn a video into a mocap clip · desktop app only'}
                onClick={() => { setOpenMenu(null); onOpenPoseFinder?.() }}
              />
              <RichItem
                title="Webcam motion capture…"
                desc="Drive the face or body live from your camera, and record it"
                onClick={() => { setOpenMenu(null); onOpenWebcamMocap?.() }}
              />
              <RichItem
                title="Tidy Poses…"
                desc="Fix foot sliding, jitter and clipping"
                onClick={() => { setOpenMenu(null); onOpenMotionTidy?.() }}
              />
            </div>
          )}
        </div>

      </div>

      {/* The open project's name (• when it has unsaved changes), centred in the drag strip like most desktop apps. */}
      <div className="titlebar-drag-fill">
        <span className="titlebar-doc" title={projectDirty ? 'Unsaved changes' : undefined}>
          {current?.name || (hasSceneContent ? 'Untitled project' : '')}
          {projectDirty && hasSceneContent && <span className="titlebar-doc-dirty" aria-label="unsaved changes"> •</span>}
        </span>
      </div>

      {/* Quick tools at the right end, just left of the window's minimise / maximise / close buttons. */}
      <div className="titlebar-actions" role="toolbar" aria-label="Quick tools" style={captionGap ? { marginRight: captionGap } : undefined}>
        <div className="titlebar-menu-item">
          <button
            className={'titlebar-icon-btn' + (openMenu === 'help' ? ' active' : '')}
            title="Help"
            aria-label="Help"
            data-menu="help"
            aria-haspopup="menu"
            aria-expanded={openMenu === 'help'}
            onClick={() => toggleMenu('help')}
          >
            <HelpIcon />
          </button>
          {openMenu === 'help' && (
            <div className="titlebar-dropdown titlebar-dropdown-right" role="menu">
              <button role="menuitem" onClick={() => { setOpenMenu(null); toggleHelp() }}>Help &amp; Shortcuts (?)</button>
              <button
                role="menuitem"
                onClick={() => { setOpenMenu(null); window.open(PRIVACY_POLICY_URL, '_blank', 'noopener,noreferrer') }}
              >
                Privacy Policy
              </button>
              <div className="titlebar-dropdown-sep" />
              <div className="titlebar-dropdown-label">Animare 3D Animator</div>
            </div>
          )}
        </div>
        <button className="titlebar-icon-btn" title="Settings" aria-label="Open settings" onClick={() => { setOpenMenu(null); onOpenSettings?.() }}>
          <GearIcon />
        </button>
        <button
          className={'titlebar-icon-btn' + (sidebarHidden ? '' : ' on')}
          title={sidebarHidden ? 'Show the side panel (Ctrl+B)' : 'Hide the side panel for a full-width 3D view (Ctrl+B)'}
          aria-label="Side panel"
          aria-pressed={!sidebarHidden}
          onClick={toggleSidebar}
        >
          <PanelIcon shown={!sidebarHidden} />
        </button>
      </div>

      {msg && <div className="titlebar-msg">{msg}</div>}
      <SaveErrorDialog error={saveError} onClose={() => setSaveError(null)} />
    </div>
  )
}