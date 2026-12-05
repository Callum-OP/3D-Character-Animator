import { PRIVACY_POLICY_URL } from './links.js'
import Viewport from './three/Viewport.jsx'
import TitleBar from './panels/TitleBar.jsx'
import MaterialPanel from './panels/MaterialPanel.jsx'
import MaterialLookPanel from './panels/MaterialLookPanel.jsx'
import BonePanel from './panels/BonePanel.jsx'
import MeshPanel from './panels/MeshPanel.jsx'
import AnimationPanel from './panels/AnimationPanel.jsx'
import ObjectsPanel from './panels/ObjectsPanel.jsx'
import CamerasPanel from './panels/CamerasPanel.jsx'
import LightsPanel from './panels/LightsPanel.jsx'
import ProjectPanel from './panels/ProjectPanel.jsx'
import ExportPanel from './panels/ExportPanel.jsx'
import ViewPanel from './panels/ViewPanel.jsx'
import HelpOverlay from './panels/HelpOverlay.jsx'
import AutoRiggerDialog from './panels/AutoRiggerDialog.jsx'
import PoseFinderPanel from './panels/PoseFinderPanel.jsx'
import MotionTidyPanel from './panels/MotionTidyPanel.jsx'
import CloseGuard from './panels/CloseGuard.jsx'
import PoseLibrary from './panels/PoseLibrary.jsx'
import Accordion from './panels/Accordion.jsx'
import TabGroup from './panels/TabGroup.jsx'
import { useStore } from './store.js'
import { useState, useEffect, Component } from 'react'

// Catches a render crash ANYWHERE in the app (outside the 3D viewport, which
// has its own narrower ViewportErrorBoundary in Viewport.jsx) and shows an
// actual error message + stack instead of a silent black screen — a crash
// here previously took the whole React tree down with nothing on screen and
// nothing to go on (see /areas/3d-character-animator.md's Sep 2026 black-
// screen reports after a title bar Save/reopen and after Clear). "Try again"
// just re-renders the same tree, which is fine for a one-off fluke but will
// immediately crash again if the crash was caused by bad app state (a stale
// selection pointing at something Clear/reload just removed, say) — "Reload"
// does a full page reload, which resets React AND the in-memory store to a
// clean slate and is the more reliable recovery for that case.
class AppErrorBoundary extends Component {
  constructor(props) {
    super(props)
    this.state = { error: null }
  }

  static getDerivedStateFromError(error) {
    return { error }
  }

  componentDidCatch(error, errorInfo) {
    console.error('App-level error boundary caught an exception:', error, errorInfo)
  }

  render() {
    if (this.state.error) {
      return (
        <div className="app-crash">
          <h2>Something went wrong</h2>
          <p>The app hit an error it couldn't recover from on its own. The details below are worth including if you report this.</p>
          <pre className="app-crash-details">{this.state.error?.stack || this.state.error?.message || String(this.state.error)}</pre>
          <div className="app-crash-actions">
            <button className="btn" onClick={() => this.setState({ error: null })}>Try again</button>
            <button className="btn secondary" onClick={() => window.location.reload()}>Reload</button>
          </div>
        </div>
      )
    }
    return this.props.children
  }
}

// Top-level layout: 3D viewport on the left, control sidebar on the right.
//
// The sidebar is organised as a short list of collapsible
// categories rather than one long stack of always-open panels — the goal is
// that a newcomer sees "Character", "Pose", "Animate", "Scene", "Look",
// "Export" and can ignore everything except the one they're in. Only
// "Character" and the contextual pose/mesh panel are open by default; the
// rest expand on demand and remember their open/closed state for the
// session.
function AppInner() {
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [poseFinderOpen, setPoseFinderOpen] = useState(false)
  const [motionTidyOpen, setMotionTidyOpen] = useState(false)
  const toggleHelp = useStore((s) => s.toggleHelp)
  const mode = useStore((s) => s.mode)
  const modelInfo = useStore((s) => s.modelInfo)
  const sceneObjects = useStore((s) => s.sceneObjects)
  const sceneCameras = useStore((s) => s.sceneCameras)
  const sceneLights = useStore((s) => s.sceneLights)

  // Esc closes the centred settings popup, same as the Help overlay.
  useEffect(() => {
    if (!settingsOpen) return undefined
    const onKey = (e) => { if (e.key === 'Escape') setSettingsOpen(false) }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [settingsOpen])

  return (
    <div className="app-shell">
      <CloseGuard />
      <TitleBar
        onOpenSettings={() => setSettingsOpen(true)}
        onOpenPoseFinder={() => setPoseFinderOpen(true)}
        onOpenMotionTidy={() => setMotionTidyOpen(true)}
      />
      <div className={'app' + (settingsOpen ? ' settings-is-open' : '')}>
        <Viewport />
      <aside className="sidebar">
        <div className="app-header">
          <div className="brand-lockup">
            <div className="brand-mark">
              <img src={`${import.meta.env.BASE_URL}logo.png`} alt="Animare logo" className="brand-mark-img" />
            </div>
            <div>
              <h1 className="app-title">Animare</h1>
              <div className="app-tagline">3D Animator</div>
            </div>
          </div>
          <div className="header-actions">
            <button
              className={'icon-btn' + (settingsOpen ? ' active' : '')}
              title="Open display and performance settings"
              aria-label="Open display and performance settings"
              aria-expanded={settingsOpen}
              onClick={() => setSettingsOpen((open) => !open)}
            >
              ⚙
            </button>
            <button className="icon-btn" title="Help & shortcuts (?)" aria-label="Help and shortcuts" onClick={toggleHelp}>
              ?
            </button>
          </div>
        </div>

        <div className="sidebar-intro">
          <span className="eyebrow">{modelInfo || sceneObjects.length ? 'Scene workspace' : 'Start here'}</span>
          <span className="intro-copy">
            {modelInfo || sceneObjects.length ? 'Pose, animate, and arrange your scene.' : 'Load any 3D model to get started.'}
          </span>
        </div>

        <Accordion id="character" icon="🧍" title="Character" subtitle="Load models and manage projects" defaultOpen>
          <ProjectPanel />
        </Accordion>

        {mode === 'bone' && (
          <Accordion id="pose" icon="🦴" title="Pose" subtitle="Shape your character's stance" defaultOpen>
            <BonePanel />
          </Accordion>
        )}
        {mode === 'mesh' && (
          <Accordion id="mesh" icon="🔺" title="Mesh" subtitle="Adjust character parts" defaultOpen>
            <MeshPanel />
          </Accordion>
        )}

        <Accordion id="animate" icon="🎬" title="Animate" subtitle="Create motion with keyframes">
          <AnimationPanel />
        </Accordion>

        <Accordion
          id="scene"
          icon="🗂️"
          title="Scene"
          subtitle="Arrange objects, cameras and lights"
          badge={(sceneObjects.length + sceneCameras.length + sceneLights.length) || null}
        >
          <TabGroup
            defaultTab="objects"
            tabs={[
              { key: 'objects', label: 'Objects', icon: '📦', render: () => <ObjectsPanel /> },
              { key: 'cameras', label: 'Cameras', icon: '🎥', render: () => <CamerasPanel /> },
              { key: 'lights', label: 'Lights', icon: '💡', render: () => <LightsPanel /> },
            ]}
          />
        </Accordion>

        <Accordion id="look" icon="🎨" title="Look" subtitle="Lighting, materials and viewport style">
          <TabGroup
            defaultTab="lighting"
            tabs={[
              { key: 'lighting', label: 'Lighting', icon: '💡', render: () => <MaterialPanel /> },
              { key: 'material', label: 'Material', icon: '🎨', render: () => <MaterialLookPanel /> },
            ]}
          />
        </Accordion>

        <Accordion id="export" icon="⬇️" title="Export" subtitle="Video, images, mocap and 3D models">
          <ExportPanel />
        </Accordion>
      </aside>
      {poseFinderOpen && <PoseFinderPanel onClose={() => setPoseFinderOpen(false)} />}
      {motionTidyOpen && <MotionTidyPanel onClose={() => setMotionTidyOpen(false)} />}
      {settingsOpen && (
        <div className="settings-backdrop" onClick={() => setSettingsOpen(false)}>
          <aside
            className="settings-drawer"
            role="dialog"
            aria-modal="true"
            aria-label="Display and performance settings"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="drawer-header">
              <div>
                <span className="eyebrow">Preferences</span>
                <h2>Viewport settings</h2>
              </div>
              <button className="icon-btn danger" title="Close settings (Esc)" aria-label="Close settings" onClick={() => setSettingsOpen(false)}>
                ×
              </button>
            </div>
            <p className="drawer-copy">Tune the stage around your scene. These choices affect the viewport and exports.</p>
            <ViewPanel />
            <p className="drawer-copy drawer-legal">
              <a href={PRIVACY_POLICY_URL} target="_blank" rel="noopener noreferrer">Privacy policy</a>
            </p>
          </aside>
        </div>
      )}
      <PoseLibrary onOpenPoseFinder={() => setPoseFinderOpen(true)} />
      <HelpOverlay />
      <AutoRiggerDialog />
      </div>
    </div>
  )
}

export default function App() {
  return (
    <AppErrorBoundary>
      <AppInner />
    </AppErrorBoundary>
  )
}