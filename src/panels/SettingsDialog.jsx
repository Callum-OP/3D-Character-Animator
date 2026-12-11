import { useEffect, useRef, useState } from 'react'
import { useShallow } from 'zustand/react/shallow'
import { PRIVACY_POLICY_URL } from '../links.js'
import { useStore, UI_SCALE_MIN, UI_SCALE_MAX, clampUiScale, APP_SETTING_DEFAULTS } from '../store.js'
import { confirmDialog } from '../dialogs.js'
import { clearUndoHistory, hasUndoHistory } from '../three/undoHistory.js'
import {
  ACCESSIBILITY_KEYS,
  CUSTOM_COLORS,
  ACCENT_PRESETS,
  VIEWPORT_KEYS,
  defaultsFor,
  resetAccessibility,
  resetColors,
  basePalette,
  resolvePalette,
  contrastRatio,
} from '../appearance.js'
import { resetAllPanelLayouts } from './useFloatingPanel.js'
import ViewPanel from './ViewPanel.jsx'
import CloseIcon from './CloseIcon.jsx'

// Settings, in three tabs: Viewport (how the 3D view looks and performs), Accessibility (theme, contrast, text and
// control sizes, reading, motion, keyboard) and Customise (colours and panel layout). Each tab has its own Reset.

const TABS = [
  { id: 'viewport', icon: '🖥️', label: 'Viewport' },
  { id: 'accessibility', icon: '♿', label: 'Accessibility' },
  { id: 'customise', icon: '🎨', label: 'Customise' },
]

const pct = (v) => `${Math.round(v * 100)}%`

// A size setting: slider with − / + buttons either side (and the arrow keys on the slider), the value, and a
// "100%" button to go back to normal.
export function ScaleControl({ label, value, onChange, id }) {
  const step = 0.05
  return (
    <div className="scale-control">
      <button
        type="button"
        className="scale-step"
        aria-label={`Smaller ${label.toLowerCase()}`}
        title="Smaller"
        disabled={value <= UI_SCALE_MIN}
        onClick={() => onChange(clampUiScale(value - step))}
      >
        −
      </button>
      <input
        id={id}
        type="range"
        min={UI_SCALE_MIN}
        max={UI_SCALE_MAX}
        step={step}
        value={value}
        aria-valuetext={pct(value)}
        onChange={(e) => onChange(clampUiScale(e.target.value))}
      />
      <button
        type="button"
        className="scale-step"
        aria-label={`Larger ${label.toLowerCase()}`}
        title="Larger"
        disabled={value >= UI_SCALE_MAX}
        onClick={() => onChange(clampUiScale(value + step))}
      >
        +
      </button>
      <output htmlFor={id}>{pct(value)}</output>
      <button
        type="button"
        className="scale-step"
        style={{ width: 'auto', padding: '0 8px' }}
        title="Back to 100%"
        aria-label={`Reset ${label.toLowerCase()} to 100%`}
        disabled={value === 1}
        onClick={() => onChange(1)}
      >
        ⟲
      </button>
    </div>
  )
}

function Check({ checked, onChange, title, hint }) {
  return (
    <label className="settings-check">
      <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} />
      <span>
        <b>{title}</b>
        {hint && <small>{hint}</small>}
      </span>
    </label>
  )
}

function Segmented({ value, options, onChange, label }) {
  return (
    <div className="settings-seg seg" role="radiogroup" aria-label={label}>
      {options.map(([v, text]) => (
        <button
          key={v}
          type="button"
          role="radio"
          aria-checked={value === v}
          className={'seg-btn' + (value === v ? ' active' : '')}
          onClick={() => onChange(v)}
        >
          {text}
        </button>
      ))}
    </div>
  )
}

function PaneHead({ title, children, onReset, resetLabel }) {
  return (
    <div className="settings-pane-head">
      <div>
        <h3>{title}</h3>
        <p>{children}</p>
      </div>
      {onReset && (
        <button type="button" className="btn secondary settings-reset" onClick={onReset} title={resetLabel}>
          ⟲ {resetLabel}
        </button>
      )}
    </div>
  )
}

export function resetViewportSettings() {
  const s = useStore.getState()
  const defaults = defaultsFor(VIEWPORT_KEYS)
  useStore.setState(defaults)
  s.setUndoLimit(APP_SETTING_DEFAULTS.undoLimit)
  if (s.cameraIgnoresUndo !== APP_SETTING_DEFAULTS.cameraIgnoresUndo) {
    s.setCameraIgnoresUndo(APP_SETTING_DEFAULTS.cameraIgnoresUndo)
    clearUndoHistory() // steps recorded under the other camera setting must not be replayed (see ViewPanel)
  }
}

function ViewportPane() {
  const startWithSampleBaseModel = useStore((s) => s.startWithSampleBaseModel)
  const setStartWithSampleBaseModel = useStore((s) => s.setStartWithSampleBaseModel)
  function onReset() {
    const s = useStore.getState()
    const clearsHistory = s.cameraIgnoresUndo !== APP_SETTING_DEFAULTS.cameraIgnoresUndo && hasUndoHistory()
    const msg =
      'Put every viewport setting (grid, background, quality, performance, undo steps…) back to how the app starts?' +
      (clearsHistory ? ' This also clears your undo history, because the camera undo setting changes.' : '')
    if (confirmDialog(msg)) resetViewportSettings()
  }
  return (
    <>
      <PaneHead title="Viewport preferences" onReset={onReset} resetLabel="Reset viewport">
        How the 3D view looks and performs. These also affect exports.
      </PaneHead>
      <ViewPanel />
      <section className="settings-group" aria-labelledby="startup-settings">
        <h4 id="startup-settings">Startup</h4>
        <Check
          checked={startWithSampleBaseModel}
          onChange={setStartWithSampleBaseModel}
          title="Start with the sample base model"
          hint="Add the built-in character when Animare opens or you create a new project. Turn this off to begin with an empty scene."
        />
      </section>
    </>
  )
}

// Only the appearance settings (and their setters): the dialog must not re-render on every playback frame.
const SETTERS = [
  'setUiTheme', 'setUiHighContrast', 'setUiTextScale', 'setUiControlScale', 'setUiReduceMotion', 'setUiStrongFocus',
  'setUiEasySliders', 'setUiReadableFont', 'setUiTextSpacing', 'setUiUnderlineLinks',
]
const pickAppearance = (st) => Object.fromEntries([...ACCESSIBILITY_KEYS, ...SETTERS, 'uiColors'].map((k) => [k, st[k]]))

function AccessibilityPane() {
  const s = useStore(useShallow(pickAppearance))
  function onReset() {
    if (confirmDialog('Put the theme, contrast, text and control sizes, reading, motion and keyboard settings back to normal?')) {
      resetAccessibility()
    }
  }
  return (
    <>
      <PaneHead title="Accessibility" onReset={onReset} resetLabel="Reset accessibility">
        Make the app easier to see, read and use. Changes apply straight away and are kept for next time.
      </PaneHead>

      <section className="settings-group" aria-labelledby="a11y-look">
        <h4 id="a11y-look">Appearance</h4>
        <div className="settings-row">
          <span>Theme</span>
          <Segmented
            label="Theme"
            value={s.uiTheme}
            onChange={s.setUiTheme}
            options={[['dark', 'Dark'], ['light', 'Light'], ['system', 'Match system']]}
          />
        </div>
        <Check
          checked={s.uiHighContrast}
          onChange={s.setUiHighContrast}
          title="High contrast"
          hint="Pure black or white backgrounds, solid borders on every control, brighter text and a bold focus outline."
        />
      </section>

      <section className="settings-group" aria-labelledby="a11y-size">
        <h4 id="a11y-size">Size</h4>
        <div className="settings-row">
          <label htmlFor="ui-text-scale">
            Text size
            <small>All text in the panels, menus and pop-ups.</small>
          </label>
          <ScaleControl id="ui-text-scale" label="Text size" value={s.uiTextScale} onChange={s.setUiTextScale} />
        </div>
        <div className="settings-row">
          <label htmlFor="ui-control-scale">
            Button and control size
            <small>Buttons, fields, checkboxes and sliders: bigger is easier to hit.</small>
          </label>
          <ScaleControl id="ui-control-scale" label="Control size" value={s.uiControlScale} onChange={s.setUiControlScale} />
        </div>
        <div className="settings-preview" aria-hidden="true">
          Preview:
          <button type="button" className="btn" tabIndex={-1}>Button</button>
          <button type="button" className="btn secondary" tabIndex={-1}>Secondary</button>
          <input type="checkbox" checked readOnly tabIndex={-1} />
          <input type="range" defaultValue={60} tabIndex={-1} style={{ width: 110 }} />
        </div>
        <p className="settings-note">
          The side panel and pop-ups widen to fit bigger sizes. You can also drag the side panel’s left edge, or any pop-up’s
          edges, to make room.
        </p>
      </section>

      <section className="settings-group" aria-labelledby="a11y-read">
        <h4 id="a11y-read">Reading</h4>
        <Check
          checked={s.uiReadableFont}
          onChange={s.setUiReadableFont}
          title="Readable font"
          hint="A wide, clear font with a little extra space between letters. Can help with dyslexia and low vision."
        />
        <Check checked={s.uiTextSpacing} onChange={s.setUiTextSpacing} title="More line spacing" hint="More room between lines of hints and descriptions." />
        <Check checked={s.uiUnderlineLinks} onChange={s.setUiUnderlineLinks} title="Underline links" hint="So links don’t rely on colour alone." />
      </section>

      <section className="settings-group" aria-labelledby="a11y-motion">
        <h4 id="a11y-motion">Motion</h4>
        <div className="settings-row">
          <span>
            Reduce motion
            <small>Turns off interface animations and smooth scrolling. Your 3D animation still plays.</small>
          </span>
          <Segmented
            label="Reduce motion"
            value={s.uiReduceMotion}
            onChange={s.setUiReduceMotion}
            options={[['system', 'Match system'], ['on', 'On'], ['off', 'Off']]}
          />
        </div>
      </section>

      <section className="settings-group" aria-labelledby="a11y-keys">
        <h4 id="a11y-keys">Keyboard and sliders</h4>
        <Check
          checked={s.uiStrongFocus}
          onChange={s.setUiStrongFocus}
          title="Strong focus outline"
          hint="A thick, glowing outline around whatever the keyboard is on. (Always on in high contrast.)"
        />
        <Check
          checked={s.uiEasySliders}
          onChange={s.setUiEasySliders}
          title="Easier sliders"
          hint="Bigger slider handles and track. Shift + arrow keys jump in big steps, and the mouse wheel nudges a slider you've clicked or tabbed to."
        />
        <dl className="kbd-list">
          <dt><span className="kbd">Tab</span> / <span className="kbd">Shift</span>+<span className="kbd">Tab</span></dt>
          <dd>Move between buttons and controls. The first Tab offers “Skip to side panel”.</dd>
          <dt><span className="kbd">Enter</span> / <span className="kbd">Space</span></dt>
          <dd>Press a button, tick a box, open a section.</dd>
          <dt><span className="kbd">←</span> <span className="kbd">→</span> <span className="kbd">Home</span> <span className="kbd">End</span></dt>
          <dd>Change a focused slider (Page Up / Down for bigger steps).</dd>
          <dt><span className="kbd">↑</span> <span className="kbd">↓</span></dt>
          <dd>Move through an open title bar menu.</dd>
          <dt><span className="kbd">Esc</span></dt>
          <dd>Close a menu, pop-up or this window.</dd>
          <dt>3D view</dt>
          <dd>
            Tab to the view, then <span className="kbd">←</span> <span className="kbd">→</span> <span className="kbd">↑</span> <span className="kbd">↓</span> to pan,{' '}
            <span className="kbd">Shift</span> + arrows to orbit, <span className="kbd">+</span> / <span className="kbd">−</span> to zoom.
          </dd>
          <dt><span className="kbd">Ctrl</span>+<span className="kbd">B</span></dt>
          <dd>Hide or show the side panel (also the panel button at the right of the title bar).</dd>
          <dt>Side panel edge</dt>
          <dd>Tab to it, then <span className="kbd">←</span> / <span className="kbd">→</span> to resize, <span className="kbd">Enter</span> to reset.</dd>
        </dl>
      </section>
    </>
  )
}

function CustomisePane() {
  const state = useStore(useShallow(pickAppearance))
  const uiColors = state.uiColors
  const setUiColor = useStore((st) => st.setUiColor)
  const setUiColors = useStore((st) => st.setUiColors)
  const base = basePalette(state)
  const palette = resolvePalette(state)
  const [layoutsReset, setLayoutsReset] = useState(false)

  const activePreset = ACCENT_PRESETS.find((p) =>
    p.accent ? uiColors.accent === p.accent && uiColors['accent-2'] === p.accent2 : !uiColors.accent && !uiColors['accent-2'],
  )
  function pickPreset(p) {
    const next = { ...uiColors }
    if (p.accent) {
      next.accent = p.accent
      next['accent-2'] = p.accent2
    } else {
      delete next.accent
      delete next['accent-2']
    }
    setUiColors(next)
  }

  const lowText = contrastRatio(palette.text, palette['panel-bg']) < 4.5 || contrastRatio(palette.text, palette['sidebar-bg']) < 4.5
  const lowDim = contrastRatio(palette['text-dim'], palette['panel-bg']) < 3

  function onReset() {
    if (confirmDialog('Go back to the theme’s own colours and put every panel and pop-up back to its usual size and place?')) {
      resetColors()
      resetAllPanelLayouts()
      setLayoutsReset(true)
    }
  }

  return (
    <>
      <PaneHead title="Customise" onReset={onReset} resetLabel="Reset colours & layout">
        Your own colours on top of the theme (Accessibility &gt; Theme), and the size and place of panels.
      </PaneHead>

      <section className="settings-group" aria-labelledby="cust-accent">
        <div className="settings-group-head">
          <h4 id="cust-accent">Accent colour</h4>
        </div>
        <div className="accent-presets" role="group" aria-label="Accent colour presets">
          {ACCENT_PRESETS.map((p) => (
            <button key={p.name} type="button" className="accent-preset" aria-pressed={activePreset === p} onClick={() => pickPreset(p)}>
              <i style={{ background: `linear-gradient(135deg, ${p.accent || base.accent}, ${p.accent2 || base['accent-2']})` }} />
              {p.name}
            </button>
          ))}
        </div>
      </section>

      <section className="settings-group" aria-labelledby="cust-colours">
        <div className="settings-group-head">
          <h4 id="cust-colours">Colours</h4>
          <button
            type="button"
            className="btn secondary settings-reset"
            disabled={!Object.keys(uiColors).length}
            onClick={() => setUiColors({})}
          >
            ⟲ Theme colours
          </button>
        </div>
        <div className="color-grid">
          {CUSTOM_COLORS.map(({ key, label, hint }) => {
            const custom = !!uiColors[key]
            return (
              <div key={key} className={'color-row' + (custom ? ' custom' : '')}>
                <input
                  type="color"
                  aria-label={`${label} colour`}
                  value={palette[key]}
                  onChange={(e) => setUiColor(key, e.target.value)}
                />
                <span>
                  <b>{label}</b>
                  <small>{hint}</small>
                </span>
                <button
                  type="button"
                  className="color-reset"
                  title={`Back to the theme's ${label.toLowerCase()} colour`}
                  aria-label={`Reset ${label} colour`}
                  disabled={!custom}
                  onClick={() => setUiColor(key, null)}
                >
                  ⟲
                </button>
              </div>
            )
          })}
        </div>
        {(lowText || lowDim) && (
          <div className="settings-warn" role="status">
            {lowText ? 'Text may be hard to read on these backgrounds.' : 'Secondary text may be hard to read on these backgrounds.'}{' '}
            Try a lighter or darker colour, or reset it.
          </div>
        )}
      </section>

      <section className="settings-group" aria-labelledby="cust-layout">
        <div className="settings-group-head">
          <h4 id="cust-layout">Panel layout</h4>
          <button
            type="button"
            className="btn secondary settings-reset"
            onClick={() => {
              resetAllPanelLayouts()
              setLayoutsReset(true)
            }}
          >
            ⟲ Reset panel sizes
          </button>
        </div>
        <p className="settings-note">
          Drag the side panel’s left edge to make it wider or narrower. Drag the Pose Library or a tool window (Pose Finder, Tidy
          Poses, Auto Rigger) by its title to move it, and by any edge or corner to resize it. A new size lasts until you close the
          app; press 📌 to keep it for next time, or ⟲ to put it back.
        </p>
        {layoutsReset && <p className="settings-note" role="status">Every panel is back to its usual size and place.</p>}
      </section>
    </>
  )
}

export default function SettingsDialog({ onClose }) {
  const [tab, setTab] = useState('viewport')
  const dialogRef = useRef(null)
  const tabRefs = useRef({})

  // Focus moves into the dialog when it opens and back to whatever opened it when it closes.
  useEffect(() => {
    const opener = document.activeElement
    tabRefs.current.viewport?.focus()
    const onKey = (e) => {
      if (e.key === 'Escape') onClose()
      // Keep Tab inside the dialog.
      if (e.key === 'Tab' && dialogRef.current) {
        const items = [...dialogRef.current.querySelectorAll('button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])')].filter(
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
  }, [onClose])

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
    <div className="settings-backdrop" onClick={onClose}>
      <aside
        ref={dialogRef}
        className="settings-drawer settings-tabs-drawer"
        role="dialog"
        aria-modal="true"
        aria-labelledby="settings-title"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="drawer-header">
          <div>
            <span className="eyebrow">Preferences</span>
            <h2 id="settings-title">Settings</h2>
          </div>
          <button className="icon-btn danger" title="Close settings (Esc)" aria-label="Close settings" onClick={onClose}>
            <CloseIcon />
          </button>
        </div>
        <div className="settings-body">
          <nav className="settings-nav" role="tablist" aria-label="Settings sections" aria-orientation="vertical">
            {TABS.map((t) => (
              <button
                key={t.id}
                ref={(el) => (tabRefs.current[t.id] = el)}
                type="button"
                role="tab"
                id={`settings-tab-${t.id}`}
                aria-selected={tab === t.id}
                aria-controls={`settings-pane-${t.id}`}
                tabIndex={tab === t.id ? 0 : -1}
                onClick={() => setTab(t.id)}
                onKeyDown={onTabKey}
              >
                <span aria-hidden="true">{t.icon}</span>
                {t.label}
              </button>
            ))}
            <a className="settings-note" href={PRIVACY_POLICY_URL} target="_blank" rel="noopener noreferrer" style={{ marginTop: 'auto', padding: '8px 11px' }}>
              Privacy policy
            </a>
          </nav>
          <div className="settings-pane" role="tabpanel" id={`settings-pane-${tab}`} aria-labelledby={`settings-tab-${tab}`}>
            {tab === 'viewport' && <ViewportPane />}
            {tab === 'accessibility' && <AccessibilityPane />}
            {tab === 'customise' && <CustomisePane />}
          </div>
        </div>
      </aside>
    </div>
  )
}
