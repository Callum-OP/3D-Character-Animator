import { partDisplayName } from '../three/partNames.js'
import { useStore } from '../store.js'
import { MATCHING_LOOKS, TEXTURE_LOOK_PRESETS } from '../three/textureLookOptions.js'
import EditableValue from './EditableValue.jsx'
import { setMeshVisibleByUuid } from '../three/scene.js'
import { recordOverrideEdit } from '../three/materialHistory.js'
import ShadowPanel, { NightPanel } from './ShadowPanel.jsx'
import { PRESET_SHADOW_STYLE, DEFAULT_SHADOW_STYLE } from '../three/shadowSettings.js'
import { DRAWN_LIGHT_INTENSITY } from '../three/drawnToon.js'

// Side-panel section: material mode + key-light controls.
// Unlit shows the raw base colours (no lighting), Toon looks like a flat 2D drawing
// (one shadow colour and one bright edge, see drawnToon.js), Cartoon adds stepped anime
// shading, Soft Anime adds a smooth painterly ramp + optional rim glow,
// Studio is PBR with soft, even fill lighting and Realistic is PBR with natural, filmic
// contrast. The light sliders only affect everything except Unlit, so they're disabled there.
export const MODES = [
  { value: 'unlit', label: 'Flat colour', hint: 'Exact colours, no lighting' },
  { value: 'drawn', label: 'Toon', hint: 'Like a 2D drawing: flat colour, one crisp shadow colour, one bright edge' },
  { value: 'toon', label: 'Cartoon', hint: 'Hard-edged anime cel shading' },
  { value: 'soft', label: 'Soft Anime', hint: 'Smooth, gentle anime shading' },
  { value: 'painted', label: 'Hand-Painted', hint: 'Like a painting: visible brush strokes, cool shadows, warm light' },
  { value: 'lowpoly', label: 'Low-Poly', hint: 'Big flat facets, like a low-poly game (your model is not changed)' },
  { value: 'standard', label: 'Studio', hint: 'Full 3D PBR lighting with soft, even studio fill' },
  { value: 'realistic', label: 'Realistic', hint: 'Full 3D PBR lighting with natural, filmic contrast' },
]

const TOON_STEP_OPTIONS = [2, 3, 4, 5]
const SHADING_OPTIONS = [
  { value: 'full', label: 'Full' },
  { value: 'soft', label: 'Soft' },
  { value: 'flat', label: 'Flat' },
]
// Tone mapping, in plain words. 'auto' is how the app has always looked.
const FILM_LOOK_OPTIONS = [
  { value: 'auto', label: 'Automatic', hint: 'Filmic in Realistic, untouched everywhere else.' },
  { value: 'aces', label: 'Punchy film', hint: 'Rich contrast and deep colours, like a movie.' },
  { value: 'agx', label: 'Gentle film', hint: 'Soft, natural highlights; bright lights never look burnt out.' },
  { value: 'neutral', label: 'True colours', hint: 'Keeps colours as they are and only tames the brightest spots.' },
  { value: 'off', label: 'None', hint: 'No film look at all, even in Realistic.' },
]

const GRADING_OPTIONS = [
  { value: 'none', label: 'Neutral' },
  { value: 'warm', label: 'Warm' },
  { value: 'cool', label: 'Cool' },
  { value: 'bleach', label: 'Black and white' },
  { value: 'cinematic', label: 'Cinematic' },
]

// Friendly one-click light directions (azimuth°, elevation°).
const LIGHT_PRESETS = [
  { label: 'Front', az: 0, el: 20 },
  { label: 'Side', az: 75, el: 30 },
  { label: 'Rim', az: 155, el: 45 },
  { label: 'Top', az: 15, el: 80 },
]

// ---------------------------------------------------------------------------
// Style presets — one-click bundles of material mode + lighting + outline +
// rim light, tuned for different model styles. These exist because the raw
// sliders are powerful but fiddly to combine well; picking a preset gets you
// most of the way there, and every field it sets is still a normal slider
// underneath, so it's just a starting point, not a locked-in look.
// Deliberately DON'T touch envLightingEnabled's off-by-default meaning for
// Unlit/Cartoon/Soft styles (it only matters in Realistic) or per-mesh
// overrides, so switching styles never clobbers a model-specific fix.
// ---------------------------------------------------------------------------
const HARD_ANIME = {
  materialMode: 'toon',
  colorGrading: 'none',
  toonSteps: 3,
  softenEnabled: false,
  outlineEnabled: true,
  outlineWidth: 0.0005,
  rimSoftEnabled: true,
  rimSoftIntensity: 0.4,
  rimSoftWidth: 0.6,
  rimHardEnabled: true,
  rimHardIntensity: 0.4,
  rimHardWidth: 0.2,
  rimSideOnly: true,
  rimLightColor: '#fff2d8',
  lightIntensity: 2.2,
  lightAzimuth: 35,
  lightElevation: 45,
}

const BASE_STYLE_PRESETS = [
  {
    label: 'Flat Colour',
    hint: 'Exact original colours, no shading at all.',
    config: {
      materialMode: 'unlit',
      colorGrading: 'none',
      outlineEnabled: false,
      softenEnabled: false,
      rimSoftEnabled: false,
      rimHardEnabled: false,
      rimSideOnly: false,
    },
  },
  {
    label: 'Toon',
    hint: 'Like a flat 2D drawing: one crisp shadow colour, a bright edge from the upper right and thin ink lines.',
    config: {
      materialMode: 'drawn',
      colorGrading: 'none',
      softenEnabled: false,
      outlineEnabled: true,
      outlineWidth: 0.001,
      rimSoftEnabled: false,
      rimHardEnabled: false,
      rimSideOnly: false,
      lightIntensity: DRAWN_LIGHT_INTENSITY,
      lightAzimuth: 78,
      lightElevation: 48,
    },
  },
  {
    label: 'Crisp Cel',
    hint: 'Bold 2–3 tone manga-style bands with a solid ink outline and a hard rim line.',
    config: {
      materialMode: 'toon',
      colorGrading: 'none',
      toonSteps: 2,
      softenEnabled: false,
      outlineEnabled: true,
      outlineWidth: 0.003,
      rimSoftEnabled: false,
      rimHardEnabled: true,
      rimHardIntensity: 0.5,
      rimHardWidth: 0.3,
      rimSideOnly: false,
      rimLightColor: '#ffffff',
      lightIntensity: 2.2,
      lightAzimuth: 35,
      lightElevation: 45,
    },
  },
  {
    label: 'Soft Anime',
    hint: 'Gentle, airbrushed shading with a soft glow at the edges — a good default for most anime-style models.',
    config: {
      materialMode: 'soft',
      colorGrading: 'none',
      softenEnabled: true,
      softenAmount: 0.3,
      outlineEnabled: false,
      outlineWidth: 0.0005,
      rimSoftEnabled: true,
      rimSoftIntensity: 0.5,
      rimSoftWidth: 0.5,
      rimHardEnabled: false,
      rimSideOnly: false,
      rimLightColor: '#fff2d8',
      lightIntensity: 1.8,
      lightAzimuth: 25,
      lightElevation: 55,
    },
  },
  {
    label: 'Hard Anime',
    hint: 'Clean cel shading with a hard rim line, soft edge glow, directional rim lighting, and a fine outline.',
    config: HARD_ANIME,
  },
  {
    label: '2D Anime',
    hint: 'Hard Anime\u2019s light, rim and fine outline over flat Toon shading, like a frame from a 2D anime.',
    config: { ...HARD_ANIME, materialMode: 'drawn' },
  },
  {
    label: 'Hand-Painted',
    hint: 'Like a painting: visible brush strokes, cool shadows and warm light, with no ink line.',
    config: {
      materialMode: 'painted',
      colorGrading: 'none',
      paintStrength: 0.6,
      paintSize: 1,
      softenEnabled: false,
      outlineEnabled: false,
      rimSoftEnabled: true,
      rimSoftIntensity: 0.2,
      rimSoftWidth: 0.5,
      rimHardEnabled: false,
      rimSideOnly: true,
      rimLightColor: '#ffe3b8',
      lightIntensity: 2,
      lightAzimuth: 40,
      lightElevation: 45,
    },
  },
  {
    label: 'Low-Poly',
    hint: 'Big flat facets, like a low-poly game. Only the look changes: your model keeps all its detail.',
    config: {
      materialMode: 'lowpoly',
      colorGrading: 'none',
      lowPolyDetail: 0.5,
      softenEnabled: false,
      outlineEnabled: false,
      rimSoftEnabled: false,
      rimHardEnabled: false,
      rimSideOnly: false,
      lightIntensity: 2,
      lightAzimuth: 40,
      lightElevation: 50,
    },
  },
  {
    label: 'Painterly',
    hint: 'Very soft, almost hand-painted shading with no hard outline — good for rounder, softer character designs.',
    config: {
      materialMode: 'soft',
      colorGrading: 'warm',
      softenEnabled: true,
      softenAmount: 0.55,
      outlineEnabled: false,
      rimSoftEnabled: true,
      rimSoftIntensity: 0.25,
      rimSoftWidth: 0.65,
      rimHardEnabled: false,
      rimSideOnly: false,
      rimLightColor: '#ffe9c7',
      lightIntensity: 1.5,
      lightAzimuth: 20,
      lightElevation: 50,
    },
  },
  {
    label: 'Realistic',
    hint: 'Natural daylight look: a strong key light, gentle sky fill, filmic contrast and realistic shadows. No outline.',
    config: {
      materialMode: 'realistic',
      colorGrading: 'none',
      envLightingEnabled: true,
      envLightingIntensity: 0.6,
      outlineEnabled: false,
      lightIntensity: 2.6,
      lightAzimuth: 40,
      lightElevation: 50,
    },
  },
  {
    label: 'Studio',
    hint: 'Softer key light plus all-round fill, so PBR/realistic models don\u2019t get harsh, uncanny shadows across the face.',
    config: {
      materialMode: 'standard',
      colorGrading: 'cool',
      envLightingEnabled: true,
      envLightingIntensity: 1.0,
      outlineEnabled: false,
      lightIntensity: 1.4,
      lightAzimuth: 30,
      lightElevation: 40,
    },
  },
  {
    label: 'Cinematic',
    hint: 'Moody single-source side lighting with strong falloff, for dramatic renders and screenshots.',
    config: {
      materialMode: 'standard',
      colorGrading: 'cinematic',
      envLightingEnabled: true,
      envLightingIntensity: 0.35,
      outlineEnabled: false,
      lightIntensity: 2.6,
      lightAzimuth: 110,
      lightElevation: 35,
    },
  },
  {
    label: 'Ink Outline',
    hint: 'Flat colour with a heavy ink line and zero shading \u2014 clean manga-panel look.',
    config: {
      materialMode: 'unlit',
      colorGrading: 'none',
      outlineEnabled: true,
      outlineWidth: 0.002,
      softenEnabled: false,
      rimSoftEnabled: false,
      rimHardEnabled: false,
      rimSideOnly: false,
    },
  },
  {
    label: 'Manga Panel',
    hint: 'High-contrast three-tone cel shading with a restrained ink line for comic-style poses.',
    config: {
      materialMode: 'toon',
      colorGrading: 'none',
      toonSteps: 3,
      softenEnabled: false,
      outlineEnabled: true,
      outlineWidth: 0.001,
      rimSoftEnabled: false,
      rimHardEnabled: false,
      rimSideOnly: false,
      lightIntensity: 2.4,
      lightAzimuth: 25,
      lightElevation: 55,
    },
  },
  {
    label: 'Pastel Glow',
    hint: 'Low-contrast painterly shading with a broad, warm edge glow and no ink line.',
    config: {
      materialMode: 'soft',
      colorGrading: 'none',
      softenEnabled: true,
      softenAmount: 0.65,
      outlineEnabled: false,
      rimSoftEnabled: true,
      rimSoftIntensity: 0.35,
      rimSoftWidth: 0.8,
      rimHardEnabled: false,
      rimSideOnly: false,
      rimLightColor: '#ffe8cf',
      lightIntensity: 1.5,
      lightAzimuth: 20,
      lightElevation: 50,
    },
  },
  {
    label: 'Noir Stage',
    hint: 'Deep, directional studio contrast with a subtle outline for dramatic character shots.',
    config: {
      materialMode: 'standard',
      colorGrading: 'bleach',
      envLightingEnabled: false,
      outlineEnabled: true,
      outlineWidth: 0.0015,
      lightIntensity: 2.8,
      lightAzimuth: 120,
      lightElevation: 30,
    },
  },
]

// Every style preset also names a shadow style (see shadowSettings.js), so switching look
// switches the shadows too. The style only sets light size / contact-hardening / darkness (the
// store applies it); they stay ordinary controls in Look > Shadows afterwards.
export const STYLE_PRESETS = BASE_STYLE_PRESETS.map((p) => ({
  ...p,
  config: { ...p.config, shadowStyle: PRESET_SHADOW_STYLE[p.label] || DEFAULT_SHADOW_STYLE },
}))

export default function MaterialPanel() {
  const modelInfo = useStore((s) => s.modelInfo)
  const materialMode = useStore((s) => s.materialMode)
  const toonSteps = useStore((s) => s.toonSteps)
  const lowPolyDetail = useStore((s) => s.lowPolyDetail)
  const paintStrength = useStore((s) => s.paintStrength)
  const paintSize = useStore((s) => s.paintSize)
  const colorGrading = useStore((s) => s.colorGrading)
  const ambientOcclusionStrength = useStore((s) => s.ambientOcclusionStrength)
  const backlightColor = useStore((s) => s.backlightColor)
  const backlightFalloff = useStore((s) => s.backlightFalloff)
  const lightIntensity = useStore((s) => s.lightIntensity)
  const lightAzimuth = useStore((s) => s.lightAzimuth)
  const lightElevation = useStore((s) => s.lightElevation)
  const defaultLightingEnabled = useStore((s) => s.defaultLightingEnabled)
  const setDefaultLightingEnabled = useStore((s) => s.setDefaultLightingEnabled)
  const envLightingEnabled = useStore((s) => s.envLightingEnabled)
  const envLightingIntensity = useStore((s) => s.envLightingIntensity)

  const outlineEnabled = useStore((s) => s.outlineEnabled)
  const outlineWidth = useStore((s) => s.outlineWidth)
  const outlineColor = useStore((s) => s.outlineColor)
  const outlineOpacity = useStore((s) => s.outlineOpacity)
  const softenEnabled = useStore((s) => s.softenEnabled)
  const softenAmount = useStore((s) => s.softenAmount)
  const meshOverrides = useStore((s) => s.meshOverrides)
  const rimLightColor = useStore((s) => s.rimLightColor)
  const rimSideOnly = useStore((s) => s.rimSideOnly)
  const rimSoftEnabled = useStore((s) => s.rimSoftEnabled)
  const rimSoftIntensity = useStore((s) => s.rimSoftIntensity)
  const rimSoftWidth = useStore((s) => s.rimSoftWidth)
  const rimHardEnabled = useStore((s) => s.rimHardEnabled)
  const rimHardIntensity = useStore((s) => s.rimHardIntensity)
  const rimHardWidth = useStore((s) => s.rimHardWidth)
  const skinGlow = useStore((s) => s.skinGlow)
  const setSkinGlow = useStore((s) => s.setSkinGlow)
  const rimFollowLight = useStore((s) => s.rimFollowLight)
  const rimFollowLightId = useStore((s) => s.rimFollowLightId)
  const sceneLights = useStore((s) => s.sceneLights)
  const lightLinks = useStore((s) => s.lightLinks)
  const characterOrder = useStore((s) => s.characterOrder)
  const characters = useStore((s) => s.characters)
  const activeCharacterId = useStore((s) => s.activeCharacterId)
  const followedLightName = sceneLights.find((lt) => lt.id === rimFollowLightId)?.name

  const setMaterialMode = useStore((s) => s.setMaterialMode)
  const materialLookPreset = useStore((s) => s.materialLook.preset)
  const applyMaterialLookPreset = useStore((s) => s.applyMaterialLookPreset)
  const setToonSteps = useStore((s) => s.setToonSteps)
  const setLowPolyDetail = useStore((s) => s.setLowPolyDetail)
  const setPaintStrength = useStore((s) => s.setPaintStrength)
  const setPaintSize = useStore((s) => s.setPaintSize)
  const setColorGrading = useStore((s) => s.setColorGrading)
  const setAmbientOcclusionStrength = useStore((s) => s.setAmbientOcclusionStrength)
  const setBacklightColor = useStore((s) => s.setBacklightColor)
  const setBacklightFalloff = useStore((s) => s.setBacklightFalloff)
  const setLightIntensity = useStore((s) => s.setLightIntensity)
  const setLightAzimuth = useStore((s) => s.setLightAzimuth)
  const setLightElevation = useStore((s) => s.setLightElevation)
  const setEnvLightingEnabled = useStore((s) => s.setEnvLightingEnabled)
  const setEnvLightingIntensity = useStore((s) => s.setEnvLightingIntensity)
  const setOutlineEnabled = useStore((s) => s.setOutlineEnabled)
  const setOutlineWidth = useStore((s) => s.setOutlineWidth)
  const setOutlineColor = useStore((s) => s.setOutlineColor)
  const setOutlineOpacity = useStore((s) => s.setOutlineOpacity)
  const setSoftenEnabled = useStore((s) => s.setSoftenEnabled)
  const setSoftenAmount = useStore((s) => s.setSoftenAmount)
  const setRimLightColor = useStore((s) => s.setRimLightColor)
  const setRimSideOnly = useStore((s) => s.setRimSideOnly)
  const setRimSoftEnabled = useStore((s) => s.setRimSoftEnabled)
  const setRimSoftIntensity = useStore((s) => s.setRimSoftIntensity)
  const setRimSoftWidth = useStore((s) => s.setRimSoftWidth)
  const setRimHardEnabled = useStore((s) => s.setRimHardEnabled)
  const setRimHardIntensity = useStore((s) => s.setRimHardIntensity)
  const setRimHardWidth = useStore((s) => s.setRimHardWidth)
  const setRimFollowLight = useStore((s) => s.setRimFollowLight)
  const setRimFollowLightId = useStore((s) => s.setRimFollowLightId)
  const setMeshOutline = useStore((s) => s.setMeshOutline)
  const setMeshShading = useStore((s) => s.setMeshShading)
  const setMeshOutlineWidth = useStore((s) => s.setMeshOutlineWidth)
  const setLightLink = useStore((s) => s.setLightLink)
  const applyStylePreset = useStore((s) => s.applyStylePreset)

  const lit = materialMode !== 'unlit' // lights only matter for toon/soft/standard
  const pbr = materialMode === 'standard' || materialMode === 'realistic'
  const rimCapable = !pbr && lit
  const meshes = modelInfo?.meshes || []

  function applyLightPreset(p) {
    setLightAzimuth(p.az)
    setLightElevation(p.el)
  }

  return (
    <div className="panel">
      <h2>Lighting</h2>
      <p className="panel-hint">Choose how the scene is lit, shaded and outlined. Textures and colours are in the Material tab.</p>

      <div className="field">
        <label className="field-label">Style presets</label>
        <div className="preset-row" style={{ flexWrap: 'wrap' }}>
          {STYLE_PRESETS.map((p) => (
            <button
              key={p.label}
              className="preset-btn"
              title={p.hint}
              onClick={() => applyStylePreset(p.config)}
            >
              {p.label}
            </button>
          ))}
        </div>
        <div className="radio-hint" style={{ marginTop: 2 }}>
          One-click starting points — every setting they change is still a normal
          control below, so feel free to tweak after picking one.
        </div>
        <Slider
          label="Skin glow"
          min={0}
          max={1}
          step={0.05}
          value={skinGlow}
          disabled={!lit}
          onChange={setSkinGlow}
          format={(v) => Math.round(v * 100) + '%'}
          toInput={(v) => Math.round(v * 100)}
          fromInput={(v) => v / 100}
        />
        <div className="radio-hint">
          {lit
            ? 'How strongly the edges of characters\u2019 skin light up, in every style. 0% = no glow.'
            : 'No effect in Flat colour.'}
        </div>
      </div>

      <div className="radio-group">
        {MODES.map((m) => (
          <label key={m.value} className="radio-row" title={m.hint}>
            <input
              type="radio"
              name="material-mode"
              checked={materialMode === m.value}
              onChange={() => setMaterialMode(m.value)}
            />
            <span className="radio-label">{m.label}</span>
            <span className="radio-hint">{m.hint}</span>
          </label>
        ))}
      </div>

      {MATCHING_LOOKS[materialMode] && (
        <div className="field">
          <label className="field-label">Matching material</label>
          <div className="preset-row" style={{ flexWrap: 'wrap' }}>
            {MATCHING_LOOKS[materialMode].map((id) => {
              const look = TEXTURE_LOOK_PRESETS.find((p) => p.id === id)
              const on = materialLookPreset === id
              return (
                <button
                  key={id}
                  className={'preset-btn' + (on ? ' active' : '')}
                  title={look.hint}
                  aria-pressed={on}
                  onClick={() => applyMaterialLookPreset(on ? 'original' : id)}
                >
                  {look.label} material
                </button>
              )
            })}
          </div>
          <div className="radio-hint">Also simplifies the surfaces to suit this style. Click again to undo; adjust it in the Material tab.</div>
        </div>
      )}

      {materialMode === 'toon' && (
        <div className="field">
          <label className="field-label">Shadow bands</label>
          <select
            className="select"
            value={toonSteps}
            onChange={(e) => setToonSteps(Number(e.target.value))}
          >
            {TOON_STEP_OPTIONS.map((n) => (
              <option key={n} value={n}>
                {n}-step
              </option>
            ))}
          </select>
        </div>
      )}

      {materialMode === 'lowpoly' && (
        <div className="field">
          <Slider
            label="Detail"
            min={0}
            max={1}
            step={0.05}
            value={lowPolyDetail}
            onChange={setLowPolyDetail}
            format={(v) => Math.round(v * 100) + '%'}
            toInput={(v) => Math.round(v * 100)}
            fromInput={(v) => v / 100}
          />
          <div className="radio-hint">Lower = fewer, bigger facets.</div>
        </div>
      )}

      {materialMode === 'painted' && (
        <div className="field">
          <Slider
            label="Brush strokes"
            min={0}
            max={1}
            step={0.05}
            value={paintStrength}
            onChange={setPaintStrength}
            format={(v) => Math.round(v * 100) + '%'}
            toInput={(v) => Math.round(v * 100)}
            fromInput={(v) => v / 100}
          />
          <Slider
            label="Brush size"
            min={0.3}
            max={3}
            step={0.1}
            value={paintSize}
            onChange={setPaintSize}
            format={(v) => v.toFixed(1)}
          />
        </div>
      )}

      <label className="field standalone-control">
        <span className="field-label">Colour grade</span>
        <select className="select" value={colorGrading} onChange={(e) => setColorGrading(e.target.value)}>
          {GRADING_OPTIONS.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
        </select>
        <span className="radio-hint">Use grading for a restrained shot mood without overpowering the original colours.</span>
      </label>

      <FilmLookControl disabled={materialMode === 'unlit'} />

      {sceneLights.length > 0 && characterOrder.length > 0 && (
        <div className="light-controls">
          <div className="field-label" style={{ marginTop: 0 }}>Light linking</div>
          <div className="radio-hint">Limit a placed light to selected characters. Clear every box to affect everyone.</div>
          {sceneLights.map((light) => {
            const linked = lightLinks[light.id] || []
            return (
              <div key={light.id} className="field" style={{ marginTop: 8 }}>
                <div className="field-label">{light.name}</div>
                {characterOrder.map((id) => {
                  const name = id === activeCharacterId ? modelInfo?.name : characters[id]?.modelInfo?.name
                  const checked = linked.includes(id)
                  return (
                    <label key={id} className="toggle-row" style={{ padding: 0 }}>
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() => setLightLink(light.id, checked ? linked.filter((cid) => cid !== id) : [...linked, id])}
                      />
                      {name || id}
                    </label>
                  )
                })}
              </div>
            )
          })}
        </div>
      )}

        <div className={'light-controls' + (rimCapable ? '' : ' disabled')}>
          <div className="field-label" style={{ marginTop: 0 }}>
            Rim light {rimCapable ? '' : '(no effect in Flat colour / Studio / Realistic)'}
          </div>

        <label className="toggle-row" style={{ padding: 0 }}>
          <input
            type="checkbox"
            checked={rimSoftEnabled}
            disabled={!rimCapable}
            onChange={(e) => setRimSoftEnabled(e.target.checked)}
          />
          Soft glow
        </label>
        <Slider
          label="Strength"
          min={0}
          max={1.5}
          step={0.05}
          value={rimSoftIntensity}
          disabled={!rimCapable || !rimSoftEnabled}
          onChange={setRimSoftIntensity}
          format={(v) => v.toFixed(2)}
        />
        <Slider
          label="Width"
          min={0}
          max={1}
          step={0.05}
          value={rimSoftWidth}
          disabled={!rimCapable || !rimSoftEnabled}
          onChange={setRimSoftWidth}
          format={(v) => Math.round(v * 100) + '%'}
          toInput={(v) => Math.round(v * 100)}
          fromInput={(v) => v / 100}
        />

        <label className="toggle-row" style={{ padding: 0, marginTop: 6 }}>
          <input
            type="checkbox"
            checked={rimHardEnabled}
            disabled={!rimCapable}
            onChange={(e) => setRimHardEnabled(e.target.checked)}
          />
          Hard line
        </label>
        <Slider
          label="Strength"
          min={0}
          max={1.5}
          step={0.05}
          value={rimHardIntensity}
          disabled={!rimCapable || !rimHardEnabled}
          onChange={setRimHardIntensity}
          format={(v) => v.toFixed(2)}
        />
        <Slider
          label="Width"
          min={0}
          max={1}
          step={0.05}
          value={rimHardWidth}
          disabled={!rimCapable || !rimHardEnabled}
          onChange={setRimHardWidth}
          format={(v) => Math.round(v * 100) + '%'}
          toInput={(v) => Math.round(v * 100)}
          fromInput={(v) => v / 100}
        />

        <label className="slider-row" style={{ marginTop: 6 }}>
          <span className="slider-label">Colour</span>
          <input
            type="color"
            value={rimLightColor}
            disabled={!rimCapable || (!rimSoftEnabled && !rimHardEnabled) || rimFollowLight}
            onChange={(e) => setRimLightColor(e.target.value)}
          />
        </label>
        {rimFollowLight && (
          <div className="radio-hint" style={{ marginTop: -2 }}>
            Following {followedLightName || 'a scene light'}'s colour + direction (set in the Lights
            panel).{' '}
            <button
              style={{
                background: 'none',
                border: 'none',
                padding: 0,
                color: 'var(--accent, #7dd3fc)',
                textDecoration: 'underline',
                cursor: 'pointer',
                font: 'inherit',
              }}
              onClick={() => {
                setRimFollowLight(false)
                setRimFollowLightId(null)
              }}
            >
              Stop following
            </button>
          </div>
        )}

        <label className="toggle-row" style={{ padding: 0, marginTop: 4 }}>
          <input
            type="checkbox"
            checked={rimSideOnly}
            disabled={!rimCapable || (!rimSoftEnabled && !rimHardEnabled)}
            onChange={(e) => setRimSideOnly(e.target.checked)}
          />
          Directional (light side only)
        </label>

        </div>
        <div className={'light-controls' + (lit ? '' : ' disabled')}>
          <div className="field-label" style={{ marginTop: 4 }}>
            Light {lit ? '' : '(no effect in Flat colour)'}
          </div>

        <label className="toggle-row" style={{ padding: 0, marginBottom: 4 }} title="Turn off the built-in key + ambient light, e.g. to light the scene only with placed lights or the studio environment map">
          <input
            type="checkbox"
            checked={defaultLightingEnabled}
            disabled={!lit}
            onChange={(e) => setDefaultLightingEnabled(e.target.checked)}
          />
          Enabled
        </label>

        <div className={defaultLightingEnabled ? '' : 'disabled'}>
        <div className="preset-row">
          {LIGHT_PRESETS.map((p) => (
            <button
              key={p.label}
              className="preset-btn"
              disabled={!lit || !defaultLightingEnabled}
              onClick={() => applyLightPreset(p)}
            >
              {p.label}
            </button>
          ))}
        </div>

        <Slider
          label="Brightness"
          min={0}
          max={5}
          step={0.1}
          value={lightIntensity}
          disabled={!lit || !defaultLightingEnabled}
          onChange={setLightIntensity}
          format={(v) => v.toFixed(1)}
        />
        <Slider
          label="Direction"
          min={-180}
          max={180}
          step={1}
          value={lightAzimuth}
          disabled={!lit || !defaultLightingEnabled}
          onChange={setLightAzimuth}
          format={(v) => v + '°'}
        />
        <Slider
          label="Height"
          min={0}
          max={90}
          step={1}
          value={lightElevation}
          disabled={!lit || !defaultLightingEnabled}
          onChange={setLightElevation}
          format={(v) => v + '°'}
        />
        </div>
        </div>
        <div className={'light-controls' + (pbr ? '' : ' disabled')}>
          <label className="toggle-row" style={{ padding: 0 }}>
          <input
            type="checkbox"
            checked={envLightingEnabled}
            disabled={!pbr}
            onChange={(e) => setEnvLightingEnabled(e.target.checked)}
          />
          Studio environment lighting
        </label>

        <Slider
          label="Strength"
          min={0}
          max={2}
          step={0.05}
          value={envLightingIntensity}
          disabled={!pbr || !envLightingEnabled}
          onChange={setEnvLightingIntensity}
          format={(v) => v.toFixed(2)}
        />
        <div className="radio-hint" style={{ marginTop: 2 }}>
          {pbr
            ? 'Soft all-round studio fill so the character reads well from every angle, even without extra lights.'
            : 'Only affects Studio and Realistic modes.'}
        </div>
        </div>

      <details className="look-disclosure">
        <summary>Shadows</summary>
        <ShadowPanel />
      </details>

      <details className="look-disclosure">
        <summary>Night mode</summary>
        <NightPanel />
      </details>

      <details className="look-disclosure">
        <summary>Depth &amp; edge light</summary>
        <div className="light-controls">
          <Slider label="Surface depth" min={0} max={1} step={0.05} value={ambientOcclusionStrength} onChange={setAmbientOcclusionStrength} format={(v) => Math.round(v * 100) + '%'} toInput={(v) => Math.round(v * 100)} fromInput={(v) => v / 100} />
          <label className="slider-row">
            <span className="slider-label">Backlight colour</span>
            <input type="color" value={backlightColor} onChange={(e) => setBacklightColor(e.target.value)} />
          </label>
          <Slider label="Edge light reach" min={0} max={1} step={0.05} value={backlightFalloff} onChange={setBacklightFalloff} format={(v) => Math.round(v * 100) + '%'} toInput={(v) => Math.round(v * 100)} fromInput={(v) => v / 100} />
          <div className="radio-hint">A restrained edge light separates silhouettes without washing out timing or pose reads.</div>
          <label className="toggle-row" style={{ padding: 0, marginTop: 8 }}>
            <input
              type="checkbox"
              checked={softenEnabled}
              onChange={(e) => setSoftenEnabled(e.target.checked)}
            />
            Soften shading
          </label>
          <Slider
            label="Softness amount"
            min={0}
            max={1}
            step={0.05}
            value={softenAmount}
            disabled={!softenEnabled}
            onChange={setSoftenAmount}
            format={(v) => Math.round(v * 100) + '%'}
            toInput={(v) => Math.round(v * 100)}
            fromInput={(v) => v / 100}
          />
          <div className="radio-hint">Lifts toon shadows and thins the outline everywhere.</div>
        </div>
      </details>

      <details className="look-disclosure">
        <summary>Outline</summary>
        <div className="light-controls">
          <label className="toggle-row" style={{ padding: 0 }}>
          <input
            type="checkbox"
            checked={outlineEnabled}
            onChange={(e) => setOutlineEnabled(e.target.checked)}
          />
          Outline
        </label>

        <Slider
          label="Width"
          min={0.0005}
          max={0.02}
          step={0.0005}
          value={outlineWidth}
          disabled={!outlineEnabled}
          onChange={setOutlineWidth}
          // Screen-space thickness; show a friendly 1-decimal number rather than
          // the raw fraction (0.003 -> "3.0"), and let typed values use the same
          // scale.
          format={(v) => (v * 1000).toFixed(1)}
          toInput={(v) => v * 1000}
          fromInput={(v) => v / 1000}
        />
        <label className="slider-row">
          <span className="slider-label">Ink colour</span>
          <input type="color" value={outlineColor} disabled={!outlineEnabled} onChange={(e) => setOutlineColor(e.target.value)} />
        </label>
        <Slider label="Opacity" min={0} max={1} step={0.05} value={outlineOpacity} disabled={!outlineEnabled} onChange={setOutlineOpacity} format={(v) => Math.round(v * 100) + '%'} toInput={(v) => Math.round(v * 100)} fromInput={(v) => v / 100} />
        </div>
      </details>

      {meshes.length > 0 && (
        <details className="look-disclosure">
          <summary>Mesh parts</summary>
          <div className="light-controls">
            <div className="field-label">Parts (hide, outline or flatten the face, etc.)</div>
          <div className="mesh-row mesh-head">
            <span>Part</span>
            <span title="Show / hide this part">Show</span>
            <span title="Outline this part">Line</span>
            <span title="Shading (Flat = no lighting)">Shade</span>
            <span title="Override this part's outline width">Width</span>
          </div>
          <div className="mesh-list">
            {meshes.map((m) => {
              const ov = meshOverrides[m.uuid] || {}
              const visible = ov.visible !== false
              const outlineOn = ov.outline !== false
              const shading = ov.shading || 'full'
              return (
                <div key={m.uuid} className={'mesh-row' + (visible ? '' : ' mesh-hidden')}>
                  <span className="mesh-name" title={partDisplayName(ov, m.name)}>
                    {partDisplayName(ov, m.name)}
                  </span>
                  <label className="mesh-cell" title="Show / hide this part">
                    <input
                      type="checkbox"
                      checked={visible}
                      onChange={(e) => setMeshVisibleByUuid(m.uuid, e.target.checked)}
                    />
                  </label>
                  <label className="mesh-cell" title="Draw an outline around this part">
                    <input
                      type="checkbox"
                      checked={outlineOn}
                      disabled={!visible}
                      onChange={(e) => recordOverrideEdit([m.uuid], () => setMeshOutline(m.uuid, e.target.checked))}
                    />
                  </label>
                  <select
                    className="select select-sm"
                    value={shading}
                    disabled={!visible}
                    title="Shading for this part (Flat = no lighting)"
                    onChange={(e) => recordOverrideEdit([m.uuid], () => setMeshShading(m.uuid, e.target.value))}
                  >
                    {SHADING_OPTIONS.map((o) => (
                      <option key={o.value} value={o.value}>
                        {o.label}
                      </option>
                    ))}
                  </select>
                  <input
                    type="range"
                    min={0.0005}
                    max={outlineWidth}
                    step={0.0005}
                    value={Math.min(ov.outlineWidth ?? outlineWidth, outlineWidth)}
                    disabled={!visible || !outlineOn}
                    title="Per-part outline width"
                    onChange={(e) => recordOverrideEdit([m.uuid], () => setMeshOutlineWidth(m.uuid, Number(e.target.value)))}
                  />
                </div>
              )
            })}
          </div>
          </div>
        </details>
      )}
    </div>
  )
}

// Tone mapping choice. Flat colour shows exact colours, so it is not offered there.
function FilmLookControl({ disabled }) {
  const toneMapping = useStore((s) => s.toneMapping)
  const setToneMapping = useStore((s) => s.setToneMapping)
  const current = FILM_LOOK_OPTIONS.find((o) => o.value === toneMapping) || FILM_LOOK_OPTIONS[0]
  return (
    <label className="field standalone-control" title="How bright and dark parts are turned into screen colours">
      <span className="field-label">Film look</span>
      <select className="select" value={current.value} disabled={disabled} onChange={(e) => setToneMapping(e.target.value)}>
        {FILM_LOOK_OPTIONS.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
      </select>
      <span className="radio-hint">{disabled ? 'Flat colour always shows the exact colours.' : current.hint}</span>
    </label>
  )
}

// A labelled range input with a click-to-edit numeric readout.
function Slider({ label, value, min, max, step, disabled, onChange, format, toInput, fromInput }) {
  return (
    <label className="slider-row">
      <span className="slider-label">{label}</span>
      <input
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        disabled={disabled}
        onChange={(e) => onChange(Number(e.target.value))}
      />
      <EditableValue
        value={value}
        min={min}
        max={max}
        disabled={disabled}
        onChange={onChange}
        format={format}
        toInput={toInput}
        fromInput={fromInput}
        label={label}
      />
    </label>
  )
}