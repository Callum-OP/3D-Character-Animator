import { Fragment, useEffect, useMemo, useRef, useState } from 'react'
import { useStore } from '../store.js'
import { PRIVACY_POLICY_URL } from '../links.js'
import CloseIcon from './CloseIcon.jsx'
import { useFloatingPanel } from './useFloatingPanel.js'
import { FloatingFrame, PanelLayoutTools } from './PanelLayout.jsx'

// Help & shortcuts, styled like the other tool windows (Tidy Poses, Pose Finder): movable, resizable, with 📌 / ⟲.
// Explains, in plain language, what the app is for and how to drive it, for people who've never touched animation
// software. Opened by the ? key or Help ▸ Help & Shortcuts in the title bar.
// Keep this in step with the real UI: panel names (Character / Pose / Mesh / Animate / Scene / Look / Export),
// button labels and the key handlers in Viewport.jsx, AnimationPanel.jsx, App.jsx and three/scene.js.

const TABS = [
  { id: 'start', icon: '🚀', label: 'Getting started' },
  { id: 'shortcuts', icon: '⌨️', label: 'Shortcuts' },
  { id: 'tips', icon: '💡', label: 'Tips' },
]

const STEPS = [
  {
    title: 'Load a character',
    body: (
      <>
        Drag a <code>.glb</code>, <code>.gltf</code>, <code>.fbx</code> or <code>.usdz</code> file onto the view, or use{' '}
        <b>Load object or character</b> in the Character panel. Files with bones come in as a character; anything else as
        an object.
      </>
    ),
  },
  {
    title: 'Pose it',
    body: (
      <>
        In <b>Pose</b> mode, click a dot on the character (or a name in the Pose list), then drag the coloured ring, or
        the X/Y/Z sliders, to bend that joint. Shift or Ctrl-click more joints to rotate or move them together.{' '}
        <b>Mirror</b> swaps the left and right sides; choose the whole pose, upper body or lower body (the half-body
        choices leave the hips unchanged). Ready-made poses are in the <b>Pose Library</b>.
      </>
    ),
  },
  {
    title: 'Adjust its parts',
    optional: true,
    body: (
      <>
        In <b>Mesh</b> mode, click a part (eyes, hair, clothing) to move, rotate or resize just that piece, or set its
        shape keys (face expressions).
      </>
    ),
  },
  {
    title: 'Animate it',
    body: (
      <>
        In <b>Animate</b>, play a built-in clip, import motion capture (<code>.bvh</code>), or make your own: set the
        Duration, move the playhead and press <b>Key Position</b> to save the character's place, pose and shape keys at
        that moment. Tick <b>Motion path</b> to see outlines of the frames before and after. Open <b>Speed</b> to make a move start slowly, stop softly or bounce. Open <b>Sound &amp; lip sync</b> to add a voice or music and make a character's mouth follow it. Open <b>Clips ▸ Mix two clips</b> to go smoothly from one clip to another (walk to run), or play two at once (wave while walking). Open <b>Ragdoll, slice and explode</b> to drop something, blow it up, or draw lines across it to cut it where you like. For a character, <b>Limp pieces</b> keeps the joints working, so the pieces flop instead of falling stiffly. Sliding feet, jitter or floor clipping? <b>Tools ▸ Tidy Poses…</b> cleans a clip up and can make
        it loop seamlessly.
      </>
    ),
  },
  {
    title: 'Build the scene',
    optional: true,
    body: (
      <>
        In <b>Scene</b>, Objects adds props, backgrounds and particles (smoke, sparks, rain, magic, explosions), Cameras captures the current view (look through it with 📷
        and keyframe it to move, or tick <b>Main camera follows active character</b> to keep a walking character in view), and Lights places lights. Models with transparent textures get a{' '}
        <b>Transparency</b> checkbox: untick it if inner parts (like teeth) show through the skin.
      </>
    ),
  },
  {
    title: 'Style it',
    body: (
      <>
        In <b>Look</b>, pick Flat colour, Toon, Cartoon, Soft Anime, Hand-Painted, Low-Poly or Realistic (or a ready-made style), add an outline,
        tweak the light, and hide parts you don't want.
      </>
    ),
  },
  {
    title: 'Export it',
    body: (
      <>
        In <b>Export</b> (or File ▸ Export), save an image (PNG), preview or record a video (MP4 or WebM), or export
        the animation (<code>.bvh</code>) or the whole scene (<code>.glb</code> / <code>.gltf</code>). The desktop app can also write <code>.fbx</code> and a
        ready-made Unity package, using your own copy of Blender. Switch on <b>Add physics setup</b> to have cloth, hair and
        outfits work in Unity too.
      </>
    ),
  },
  {
    title: 'Save your work',
    body: (
      <>
        File ▸ <b>Save</b> (or the Character panel) keeps everything as a project file you can reopen later with{' '}
        <b>Open Project…</b>.
      </>
    ),
  },
]

// keys: each entry is one way to do it; within an entry, '+' joins keys pressed together.
const SHORTCUTS = [
  {
    group: 'Mouse',
    items: [
      { keys: ['Left-drag'], what: 'Orbit around the scene' },
      { keys: ['Right-drag'], what: 'Slide the view' },
      { keys: ['Scroll'], what: 'Zoom in / out' },
      { keys: ['Click a dot'], what: 'Select a joint to pose (Pose mode)' },
      { keys: ['Shift+drag'], what: 'Box-select several joints or parts (Pose / Mesh mode; Ctrl works too)' },
      { keys: ['Click a part'], what: 'Select it to move / resize; Shift / Ctrl-click for more (Mesh mode)' },
      { keys: ['Click an object'], what: 'Select a prop, camera or light; Shift / Ctrl-click for more (Object mode)' },
    ],
  },
  {
    group: 'Modes & tools',
    items: [
      { keys: ['1', '2', '3', '4'], what: 'View, Object, Pose or Mesh mode' },
      { keys: ['W', 'E', 'R'], what: 'Move, rotate or resize (Object & Mesh mode)' },
      { keys: ['F'], what: 'Frame the selected object, part or joint' },
      { keys: ['H'], what: 'Hide / show the selected object, character or mesh part' },
      { keys: ['Shift+H'], what: 'Hide everything except the selection (or the other parts, in Mesh mode); again to show it' },
      { keys: ['0'], what: 'Look through a camera / back to the free view' },
      { keys: ['Shift'], what: 'While rotating a joint: snap to 15° steps' },
    ],
  },
  {
    group: 'Editing',
    items: [
      { keys: ['Ctrl+Z'], what: 'Undo the latest edit across modes' },
      { keys: ['Ctrl+Shift+Z'], what: 'Redo (Ctrl+Y works too)' },
      { keys: ['Ctrl+C'], what: 'Copy the selected pose, object, character or mesh transform' },
      { keys: ['Ctrl+X'], what: 'Cut it' },
      { keys: ['Ctrl+V'], what: 'Paste into the current mode (Ctrl+P works too)' },
      { keys: ['Esc'], what: 'Leave the camera view, deselect, or close a window' },
    ],
  },
  {
    group: 'Playback',
    items: [
      { keys: ['Space'], what: 'Play / pause the animation' },
      { keys: ['←', '→'], what: 'Step one frame back / forward' },
      { keys: ['Home', 'End'], what: 'Jump to the start / end' },
      { keys: ['K'], what: 'Key Position: save the pose and place at this frame' },
    ],
  },
  {
    group: 'Files & app',
    items: [
      { keys: ['Ctrl+S'], what: 'Save the project' },
      { keys: ['Ctrl+Shift+S'], what: 'Save the project as a new file' },
      { keys: ['Ctrl+O'], what: 'Open a project' },
      { keys: ['Ctrl+,'], what: 'Open Settings' },
      { keys: ['F11'], what: 'Full screen' },
    ],
  },
  {
    group: 'Window & keyboard use',
    items: [
      { keys: ['?'], what: 'Open / close this help' },
      { keys: ['Ctrl+B'], what: 'Hide / show the side panel' },
      { keys: ['Tab'], what: 'Move between controls; the first Tab offers “Skip to side panel”' },
      { keys: ['Arrow keys'], what: 'With the 3D view focused: pan it (hold Shift to orbit)' },
      { keys: ['+', '−'], what: 'With the 3D view focused: zoom in / out' },
      { keys: ['Shift+Arrow'], what: 'On a slider: ten steps at a time (Page Up / Down too)' },
      { keys: ['←', '→'], what: 'On the side panel’s left edge: make it wider / narrower (Enter resets)' },
    ],
  },
]

const isMac = typeof navigator !== 'undefined' && /Mac/i.test(navigator.platform || '')
const keyLabel = (k) => (isMac ? k.replace(/^Ctrl$/, '⌘') : k)

function Keys({ keys }) {
  return keys.map((combo, i) => (
    <Fragment key={combo + i}>
      {i > 0 && <span className="help-or">/</span>}
      <span className="help-combo">
        {combo.split(/(?<=.)\+(?=.)/).map((k, j) => (
          <Fragment key={j}>
            {j > 0 && <span className="help-plus">+</span>}
            {/* Mouse actions read as words, keys as key caps. */}
            {/drag$|^Scroll$|^Click /.test(k) ? <span className="help-mouse">{k}</span> : <kbd className="kbd">{keyLabel(k)}</kbd>}
          </Fragment>
        ))}
      </span>
    </Fragment>
  ))
}

function StartPane() {
  return (
    <>
      <div className="mt-card help-hero">
        <h3>Welcome to Animare</h3>
        <p className="mt-dim">
          Load a 3D character, pose it, animate it and choose how it looks. It renders on a transparent background by
          default, ready to drop straight into your 2D artwork. Nothing you do here changes your original file.
        </p>
      </div>
      <ol className="help-steps">
        {STEPS.map((s, i) => (
          <li key={s.title} className="mt-card help-step">
            <span className="autorig-step" aria-hidden="true">{i + 1}</span>
            <div>
              <h3>
                {s.title}
                {s.optional && <span className="help-optional">optional</span>}
              </h3>
              <p className="mt-dim">{s.body}</p>
            </div>
          </li>
        ))}
      </ol>
    </>
  )
}

function ShortcutsPane() {
  const [query, setQuery] = useState('')
  const q = query.trim().toLowerCase()
  const groups = useMemo(
    () =>
      SHORTCUTS.map((g) => ({
        ...g,
        items: q ? g.items.filter((it) => `${g.group} ${it.what} ${it.keys.join(' ')}`.toLowerCase().includes(q)) : g.items,
      })).filter((g) => g.items.length),
    [q],
  )
  return (
    <>
      <input
        type="search"
        className="help-search"
        placeholder="Search shortcuts… (e.g. undo, zoom, frame)"
        aria-label="Search shortcuts"
        value={query}
        onChange={(e) => setQuery(e.target.value)}
      />
      {groups.length === 0 && <p className="mt-dim help-empty">No shortcuts match “{query}”.</p>}
      <div className="help-groups">
        {groups.map((g) => (
          <section key={g.group} className="mt-card help-group">
            <h3>{g.group}</h3>
            <dl className="help-keys">
              {g.items.map((it) => (
                <Fragment key={it.what}>
                  <dt>
                    <Keys keys={it.keys} />
                  </dt>
                  <dd>{it.what}</dd>
                </Fragment>
              ))}
            </dl>
          </section>
        ))}
      </div>
      {isMac && <p className="settings-note">On a Mac, ⌘ works wherever Ctrl is shown.</p>}
    </>
  )
}

function TipsPane({ onOpenSettings }) {
  return (
    <div className="help-tips">
      <section className="mt-card help-group">
        <h3>New to animation?</h3>
        <p className="mt-dim">
          Load a character and drag the rings: you can always undo (<Keys keys={['Ctrl+Z']} />) and your original file
          never changes. These do the hard parts for you:
        </p>
        <ul className="help-list">
          <li>
            <b>Pose Library</b> (title bar): ready-made body poses, hand poses and animations to start from.
          </li>
          <li>
            <b>Tools ▸ Rig a character…</b>: model has no skeleton? The Auto Rigger places joint markers for you to
            check, then adds a humanoid skeleton and skin weights so it can be posed and animated. Needs the desktop app
            and Blender 2.80+ (free from blender.org).
          </li>
          <li>
            <b>Tools ▸ Face Rigger…</b>: gives a face its expressions. It finds the face and suggests whether to keep the
            model’s own mouth, add teeth and a tongue, or replace what is there; check the markers, then build.
          </li>
          <li>
            <b>Tools ▸ Pose Finder…</b>: turn a video of someone moving into a motion-capture clip (desktop app).
          </li>
          <li>
            <b>Tools ▸ Webcam motion capture…</b>: your character copies your face, upper body or whole body live from a
            camera. Record it as a new clip, or add just the face to an animation you already have.
          </li>
          <li>
            <b>Tools ▸ Tidy Poses…</b>: fix foot sliding, jitter and floor clipping, or make a clip loop seamlessly.
          </li>
        </ul>
      </section>
      <section className="mt-card help-group">
        <h3>Make it yours</h3>
        <p className="mt-dim">Settings (⚙ at the top right) has three sections, each with its own reset button:</p>
        <ul className="help-list">
          <li>
            <b>Viewport</b>: display quality, performance and undo options.
          </li>
          <li>
            <b>Accessibility</b>: light mode, high contrast, text and button size, easier sliders, a stronger focus
            outline, a readable font and reduced motion.
          </li>
          <li>
            <b>Customise</b>: accent presets, your own colours for every part of the app, and resetting panel sizes.
          </li>
          <li>
            <b>Keyboard only?</b> Everything works with <Keys keys={['Tab']} />, the arrow keys and{' '}
            <Keys keys={['Enter']} />; the Shortcuts tab lists the rest.
          </li>
        </ul>
        {onOpenSettings && (
          <button type="button" className="btn help-inline-btn" onClick={onOpenSettings}>
            Open Settings
          </button>
        )}
      </section>
      <section className="mt-card help-group">
        <h3>Arrange your workspace</h3>
        <ul className="help-list">
          <li>Drag a window's title to move it, and its edges or corners to resize it.</li>
          <li>
            📌 keeps a window's place and size for next time; ⟲ puts it back.
          </li>
          <li>Drag the side panel's left edge to widen it (or focus it and use the arrow keys).</li>
          <li>
            Hide the side panel with the panel button at the top right (<Keys keys={['Ctrl+B']} />) for a full-width 3D
            view.
          </li>
        </ul>
      </section>
      <section className="mt-card help-group">
        <h3>Your data</h3>
        <ul className="help-list">
          <li>Your models, poses and projects stay on your device.</li>
          <li>The Auto Rigger, Pose Finder and webcam capture run on your own computer; nothing is uploaded.</li>
          <li>Save a project (File ▸ Save) to keep everything in one file you can reopen later.</li>
          <li>Exports (images, videos, mocap, models) are written only where you choose to save them.</li>
          <li>
            <a href={PRIVACY_POLICY_URL} target="_blank" rel="noopener noreferrer">
              Read the privacy policy
            </a>
          </li>
        </ul>
      </section>
    </div>
  )
}

export default function HelpOverlay({ onOpenSettings }) {
  const show = useStore((s) => s.showHelp)
  if (!show) return null
  return <HelpWindow onOpenSettings={onOpenSettings} />
}

function HelpWindow({ onOpenSettings }) {
  const setShow = useStore((s) => s.setShowHelp)
  const layout = useFloatingPanel('help')
  const [tab, setTab] = useState('start')
  const tabRefs = useRef({})
  const dialogRef = useRef(null)
  const close = () => setShow(false)

  // Focus moves into the window when it opens and back to whatever opened it when it closes; Tab stays inside.
  useEffect(() => {
    const opener = document.activeElement
    tabRefs.current.start?.focus()
    const onKey = (e) => {
      if (e.key === 'Escape') {
        // In the search box, Esc first clears it.
        if (e.target?.type === 'search' && e.target.value) return
        setShow(false)
      }
      if (e.key === 'Tab' && dialogRef.current) {
        const items = [...dialogRef.current.querySelectorAll('button, [href], input, [tabindex]:not([tabindex="-1"])')].filter(
          (el) => !el.disabled && el.offsetParent !== null && el.tabIndex !== -1,
        )
        if (!items.length) return
        const first = items[0]
        const last = items[items.length - 1]
        if (e.shiftKey && document.activeElement === first) {
          e.preventDefault()
          last.focus()
        } else if (!e.shiftKey && document.activeElement === last) {
          e.preventDefault()
          first.focus()
        }
      }
    }
    window.addEventListener('keydown', onKey)
    return () => {
      window.removeEventListener('keydown', onKey)
      if (opener && typeof opener.focus === 'function' && document.contains(opener)) opener.focus()
    }
  }, [setShow])

  function onTabKey(e) {
    const i = TABS.findIndex((t) => t.id === tab)
    const dir = { ArrowDown: 1, ArrowRight: 1, ArrowUp: -1, ArrowLeft: -1 }[e.key]
    let next = null
    if (dir) next = TABS[(i + dir + TABS.length) % TABS.length].id
    else if (e.key === 'Home') next = TABS[0].id
    else if (e.key === 'End') next = TABS[TABS.length - 1].id
    if (!next) return
    e.preventDefault()
    setTab(next)
    tabRefs.current[next]?.focus()
  }

  return (
    <div className="mt-backdrop" onClick={close}>
      <FloatingFrame layout={layout} maxWidth={1040}>
        <div className="mt-dialog help-dialog" role="dialog" aria-modal="true" aria-labelledby="help-title" ref={dialogRef}>
          <div className="mt-head drag-handle" onPointerDown={layout.onDragStart}>
            <div>
              <span className="mt-eyebrow">Help</span>
              <h2 id="help-title">Help &amp; Shortcuts</h2>
            </div>
            <div className="panel-layout-tools">
              <PanelLayoutTools layout={layout} name="window" />
              <button className="icon-btn danger" title="Close (Esc)" aria-label="Close help" onClick={close}>
                <CloseIcon />
              </button>
            </div>
          </div>

          <div className="settings-body help-body">
            <nav className="settings-nav" role="tablist" aria-label="Help sections" aria-orientation="vertical">
              {TABS.map((t) => (
                <button
                  key={t.id}
                  ref={(el) => (tabRefs.current[t.id] = el)}
                  type="button"
                  role="tab"
                  id={`help-tab-${t.id}`}
                  aria-selected={tab === t.id}
                  aria-controls={`help-pane-${t.id}`}
                  tabIndex={tab === t.id ? 0 : -1}
                  onClick={() => setTab(t.id)}
                  onKeyDown={onTabKey}
                >
                  <span aria-hidden="true">{t.icon}</span>
                  {t.label}
                </button>
              ))}
            </nav>
            <div className="settings-pane help-pane" role="tabpanel" id={`help-pane-${tab}`} aria-labelledby={`help-tab-${tab}`}>
              {tab === 'start' && <StartPane />}
              {tab === 'shortcuts' && <ShortcutsPane />}
              {tab === 'tips' && (
                <TipsPane
                  onOpenSettings={
                    onOpenSettings &&
                    (() => {
                      setShow(false)
                      onOpenSettings()
                    })
                  }
                />
              )}
            </div>
          </div>
        </div>
      </FloatingFrame>
    </div>
  )
}
