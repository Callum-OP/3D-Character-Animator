import { useStore, APP_SETTING_DEFAULTS } from './store.js'

// Appearance & accessibility: turns the ui* settings in the store into CSS custom properties and classes on <html>,
// which index.css reads. Nothing here touches the 3D scene.
//
//   --ui-text    text size multiplier (every font-size in the CSS is calc(Npx * var(--ui-text)))
//   --ui-ctl     control size multiplier (buttons, fields, checkboxes and sliders are zoomed by it)
//   --ui-layout  how much the side panel / floating panels widen to fit bigger text and controls
//   colour variables from the theme palette, with the user's own colours on top

// The colours a user can change in Settings > Customise, in the order shown there.
export const CUSTOM_COLORS = [
  { key: 'accent', label: 'Accent', hint: 'Main buttons, highlights, sliders and toggles' },
  { key: 'accent-2', label: 'Second accent', hint: 'The other end of gradients and badges' },
  { key: 'app-bg', label: 'App background', hint: 'Behind the panels and viewport' },
  { key: 'sidebar-bg', label: 'Side panel', hint: 'The panel on the right' },
  { key: 'panel-bg', label: 'Panels & dialogs', hint: 'Sections, pop-ups and the Pose Library' },
  { key: 'panel-bg-2', label: 'Cards', hint: 'Boxes inside panels' },
  { key: 'control-bg', label: 'Buttons & fields', hint: 'Secondary buttons, inputs and menus' },
  { key: 'panel-border', label: 'Borders', hint: 'Lines around panels, cards and fields' },
  { key: 'text', label: 'Text', hint: 'Main text' },
  { key: 'text-dim', label: 'Secondary text', hint: 'Hints, labels and descriptions' },
  { key: 'danger', label: 'Warning / delete', hint: 'Delete buttons and errors' },
  { key: 'focus-ring', label: 'Keyboard focus', hint: 'The outline around whatever has keyboard focus' },
]

const DARK = {
  'app-bg': '#15161a',
  'sidebar-bg': '#202127',
  'titlebar-bg': '#1e1e1e',
  'menu-bg': '#232323',
  'panel-bg': '#1e1f24',
  'panel-bg-2': '#26272e',
  'panel-border': '#34363f',
  'control-bg': '#30343d',
  'control-border': '#566071',
  text: '#e6e7ea',
  'text-dim': '#9a9ca6',
  accent: '#ff5a3c',
  'accent-2': '#e5397a',
  danger: '#c62828',
  'danger-strong': '#af2020',
  'viewport-bg': '#202127',
  'viewport-check': '#24252c',
  'focus-ring': '#ffb35f',
  'on-accent': '#ffffff',
  'edge-dark': '#000000',
  'tint-rgb': '255, 255, 255',
}

const LIGHT = {
  'app-bg': '#dfe1e6',
  'sidebar-bg': '#f4f5f7',
  'titlebar-bg': '#e9ebef',
  'menu-bg': '#ffffff',
  'panel-bg': '#fbfbfc',
  'panel-bg-2': '#eef0f3',
  'panel-border': '#cfd3db',
  'control-bg': '#ffffff',
  'control-border': '#aeb4c0',
  text: '#1b1d22',
  'text-dim': '#585d69',
  accent: '#e0452a',
  'accent-2': '#c92a66',
  danger: '#c62828',
  'danger-strong': '#a51f1f',
  'viewport-bg': '#d6d8de',
  'viewport-check': '#cdd0d6',
  'focus-ring': '#1a6fe0',
  'on-accent': '#ffffff',
  'edge-dark': '#b9bec8',
  'tint-rgb': '0, 0, 0',
}

const HC_DARK = {
  ...DARK,
  'app-bg': '#000000',
  'sidebar-bg': '#000000',
  'titlebar-bg': '#000000',
  'menu-bg': '#000000',
  'panel-bg': '#000000',
  'panel-bg-2': '#0d0d0d',
  'panel-border': '#ffffff',
  'control-bg': '#000000',
  'control-border': '#ffffff',
  text: '#ffffff',
  'text-dim': '#f0f0f0',
  accent: '#ff8a65',
  'accent-2': '#ff6fa8',
  danger: '#ff5c5c',
  'danger-strong': '#ff3b3b',
  'focus-ring': '#ffe600',
  'on-accent': '#000000',
  'edge-dark': '#ffffff',
}

const HC_LIGHT = {
  ...LIGHT,
  'app-bg': '#ffffff',
  'sidebar-bg': '#ffffff',
  'titlebar-bg': '#ffffff',
  'menu-bg': '#ffffff',
  'panel-bg': '#ffffff',
  'panel-bg-2': '#f2f2f2',
  'panel-border': '#000000',
  'control-bg': '#ffffff',
  'control-border': '#000000',
  text: '#000000',
  'text-dim': '#1a1a1a',
  accent: '#b3261e',
  'accent-2': '#8e1e57',
  danger: '#a30000',
  'danger-strong': '#800000',
  'focus-ring': '#0047ff',
  'on-accent': '#ffffff',
  'edge-dark': '#000000',
}

// Accent presets offered in Customise (each sets both accents).
export const ACCENT_PRESETS = [
  { name: 'Ember', accent: null, accent2: null }, // the theme's own
  { name: 'Ocean', accent: '#2f8cff', accent2: '#6a5cff' },
  { name: 'Forest', accent: '#2fae66', accent2: '#1f8a8a' },
  { name: 'Violet', accent: '#9b5cff', accent2: '#e04fd0' },
  { name: 'Gold', accent: '#e0a21a', accent2: '#e0602a' },
  { name: 'Rose', accent: '#e8487a', accent2: '#b03cd6' },
]

const HEX = /^#[0-9a-f]{6}$/i

function systemPrefersLight() {
  return typeof window !== 'undefined' && !!window.matchMedia?.('(prefers-color-scheme: light)').matches
}
function systemPrefersReducedMotion() {
  return typeof window !== 'undefined' && !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
}

// 'dark' or 'light', with 'system' resolved from the OS.
export function resolveTheme(uiTheme, prefersLight = systemPrefersLight()) {
  if (uiTheme === 'light') return 'light'
  if (uiTheme === 'system') return prefersLight ? 'light' : 'dark'
  return 'dark'
}

// The theme's palette for these settings, before the user's own colours.
export function basePalette(s, prefersLight) {
  const light = resolveTheme(s.uiTheme, prefersLight) === 'light'
  if (s.uiHighContrast) return light ? HC_LIGHT : HC_DARK
  return light ? LIGHT : DARK
}

// Every colour variable for these settings: the theme palette with valid user overrides on top.
export function resolvePalette(s, prefersLight) {
  const palette = { ...basePalette(s, prefersLight) }
  for (const [key, value] of Object.entries(s.uiColors || {})) {
    if (key in palette && HEX.test(String(value))) palette[key] = value
  }
  return palette
}

// How much panels widen for larger text / controls: halfway between the two sizes, never below 0.9.
export function layoutScale(textScale = 1, controlScale = 1) {
  return Math.max(0.9, Math.min(1.45, (Number(textScale || 1) + Number(controlScale || 1)) / 2))
}

// WCAG contrast ratio of two #rrggbb colours (1 to 21).
export function contrastRatio(a, b) {
  const lum = (hex) => {
    const n = parseInt(hex.slice(1), 16)
    const ch = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((c) => {
      const v = c / 255
      return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4
    })
    return 0.2126 * ch[0] + 0.7152 * ch[1] + 0.0722 * ch[2]
  }
  if (!HEX.test(a) || !HEX.test(b)) return 21
  const [l1, l2] = [lum(a), lum(b)].sort((x, y) => y - x)
  return (l1 + 0.05) / (l2 + 0.05)
}

export function applyAppearance(s = useStore.getState(), root = typeof document !== 'undefined' ? document.documentElement : null) {
  if (!root) return
  const palette = resolvePalette(s)
  for (const [key, value] of Object.entries(palette)) root.style.setProperty(`--${key}`, value)
  const text = Number(s.uiTextScale) || 1
  const ctl = Number(s.uiControlScale) || 1
  root.style.setProperty('--ui-text-base', String(text))
  root.style.setProperty('--ui-ctl', String(ctl))
  root.style.setProperty('--ui-layout', String(layoutScale(text, ctl)))
  const theme = resolveTheme(s.uiTheme)
  root.dataset.theme = theme
  root.style.colorScheme = theme
  const reduce = s.uiReduceMotion === 'on' || (s.uiReduceMotion === 'system' && systemPrefersReducedMotion())
  const classes = {
    'ui-high-contrast': !!s.uiHighContrast,
    'ui-strong-focus': !!s.uiStrongFocus || !!s.uiHighContrast,
    'ui-easy-sliders': !!s.uiEasySliders,
    'ui-readable-font': !!s.uiReadableFont,
    'ui-text-spacing': !!s.uiTextSpacing,
    'ui-underline-links': !!s.uiUnderlineLinks || !!s.uiHighContrast,
    'ui-reduce-motion': reduce,
  }
  for (const [name, on] of Object.entries(classes)) root.classList.toggle(name, on)
  // Desktop app: the native minimise / maximise / close buttons sit on our title bar, so they follow its colours.
  window.animare?.setTitleBarColors?.({ color: palette['titlebar-bg'], symbolColor: palette.text })
}

// Settings each Reset button puts back.
export const ACCESSIBILITY_KEYS = [
  'uiTheme', 'uiHighContrast', 'uiTextScale', 'uiControlScale', 'uiReduceMotion', 'uiStrongFocus',
  'uiEasySliders', 'uiReadableFont', 'uiTextSpacing', 'uiUnderlineLinks',
]
export const VIEWPORT_KEYS = [
  'transformOuterRing', 'showGrid', 'showGround', 'solidBackground', 'backgroundColor', 'dofEnabled', 'blurEnabled',
  'bloomEnabled', 'bloomStrength', 'shinyFloor', 'shinyFloorStrength',
  'showStats', 'showTimelineBar', 'performanceMode', 'performanceBackgroundObjects', 'performanceLowPoly',
  'performanceResolution', 'performanceEffects', 'autoDecimate', 'edgeSmoothing', 'importTextureLimit', 'qualityPreset',
]

export function defaultsFor(keys) {
  return Object.fromEntries(keys.map((k) => [k, APP_SETTING_DEFAULTS[k]]))
}

export function resetAccessibility() {
  useStore.setState(defaultsFor(ACCESSIBILITY_KEYS))
}

export function resetColors() {
  useStore.getState().setUiColors({})
}

// --- Slider helpers ------------------------------------------------------------
// Native sliders already move with the arrow keys, Page Up / Down, Home and End. With "Easier sliders" on, Shift +
// arrow jumps ten steps and the mouse wheel nudges a slider that has focus (clicked or tabbed to), so a value can be
// set without a steady hand.

const valueSetter = typeof HTMLInputElement !== 'undefined'
  ? Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
  : null

export function nudgeRange(el, steps) {
  const min = el.min === '' ? 0 : Number(el.min)
  const max = el.max === '' ? 100 : Number(el.max)
  const step = el.step === '' || el.step === 'any' ? (max - min) / 100 : Number(el.step) || 1
  const decimals = (String(step).split('.')[1] || '').length
  const next = Math.min(max, Math.max(min, Number(el.value) + steps * step))
  const value = Number(next.toFixed(Math.min(decimals + 1, 6)))
  if (value === Number(el.value)) return false
  // Through the native setter + an input event, so React's onChange sees it like a drag.
  if (valueSetter) valueSetter.call(el, String(value))
  else el.value = String(value)
  el.dispatchEvent(new Event('input', { bubbles: true }))
  el.dispatchEvent(new Event('change', { bubbles: true }))
  return true
}

function isRange(el) {
  return el instanceof HTMLInputElement && el.type === 'range' && !el.disabled
}

function onSliderKey(e) {
  if (!document.documentElement.classList.contains('ui-easy-sliders') || !e.shiftKey || !isRange(e.target)) return
  const dir = { ArrowRight: 1, ArrowUp: 1, ArrowLeft: -1, ArrowDown: -1 }[e.key]
  if (!dir) return
  e.preventDefault()
  e.stopPropagation()
  nudgeRange(e.target, dir * 10)
}

function onSliderWheel(e) {
  if (!document.documentElement.classList.contains('ui-easy-sliders')) return
  const el = e.target
  if (!isRange(el) || document.activeElement !== el) return
  e.preventDefault()
  nudgeRange(el, (e.deltaY < 0 ? 1 : -1) * (e.shiftKey ? 10 : 1))
}

let installed = false
// Apply the current settings now and whenever they (or the OS theme / motion preference) change.
export function installAppearance() {
  if (installed || typeof window === 'undefined') return
  installed = true
  applyAppearance()
  let last = null
  useStore.subscribe((s) => {
    const sig = [...ACCESSIBILITY_KEYS.map((k) => s[k]), JSON.stringify(s.uiColors)].join('|')
    if (sig === last) return
    last = sig
    applyAppearance(s)
  })
  for (const q of ['(prefers-color-scheme: light)', '(prefers-reduced-motion: reduce)']) {
    window.matchMedia?.(q)?.addEventListener?.('change', () => applyAppearance())
  }
  window.addEventListener('keydown', onSliderKey, true)
  window.addEventListener('wheel', onSliderWheel, { capture: true, passive: false })
}
