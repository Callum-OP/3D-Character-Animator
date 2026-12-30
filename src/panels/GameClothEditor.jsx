import { useEffect, useState } from 'react'
import { useStore } from '../store.js'
import { GAME_PRESETS, gameZoneValues, isGameZone, planGameCloth, zoneInOutfit } from '../three/gameCloth.js'
import { addGameCloth, removeGarment, setOutfitSettings, updateGarment } from '../three/gameClothActions.js'
import { listOutfits, readOutfitTag, wornOutfit } from '../three/outfits.js'
import { resetSoftCloth } from '../three/softcloth.js'
import { partDisplayName } from '../three/partNames.js'
import EditableValue from './EditableValue.jsx'
import { FxAlert, FxButtons, FxCheck, FxEditor, FxField, FxFooter, FxHelp, FxIntro, FxItem, FxItemActions, FxSection } from './FxCards.jsx'

const pct = (v) => `${Math.round(v * 100)}%`
const cm = (v) => `${(v * 100).toFixed(1)} cm`

const FEEL = [
  { key: 'amount', label: 'Amount', max: 1, format: pct, hint: 'How much of the motion you see. 0 = none.' },
  { key: 'range', label: 'Looseness', max: 1, step: 0.005, format: cm, hint: 'The furthest it may move from where the body puts it, on a person of normal height.' },
  { key: 'stiffness', label: 'Springiness', max: 1, format: pct, hint: 'How strongly it returns to its modelled shape. Low = floppy, high = stiff.' },
  { key: 'drag', label: 'Drag', max: 1, format: pct, hint: 'How quickly a swing dies down.' },
  { key: 'gravity', label: 'Gravity', max: 2, format: pct, hint: 'How much it hangs when the body leans. Standing upright it always keeps its modelled shape.' },
  { key: 'carry', label: 'Carried along', max: 1, format: pct, hint: 'How much it moves with the body. Low = trails behind a running character, high = stays with it.' },
  { key: 'together', label: 'One piece', max: 1, format: pct, hint: 'How much neighbouring cloth moves together. High = one sheet, low = separate locks.' },
  { key: 'locks', label: 'Separate locks', max: 1, format: pct, hint: 'Hair modelled as separate locks: each swings by itself. 0 = the hair moves as one mass.', when: (z) => z.hold === 'scalp' },
]
const FIT = [
  { key: 'holdTop', label: 'Held at the top', max: 0.9, format: pct, hint: 'How much of the garment, from its top, stays fixed to the body (a collar, a waistband).', when: (z) => z.hold === 'close' || z.hold === 'top' },
  { key: 'blend', label: 'Frees up over', min: 0.01, max: 1, format: cm, hint: 'How far from the held part it takes to move fully.' },
  { key: 'ends', label: 'Tight cuffs', max: 1, format: pct, hint: 'Holds the ends of long sleeves and trouser legs.' },
  { key: 'hem', label: 'Tight hem', max: 1, format: pct, hint: 'Holds the bottom edge of a top, like the waistband of a hoodie.' },
  { key: 'give', label: 'May press in', max: 1, format: pct, hint: 'How much of the space between cloth and skin it may use up. Lower it if skin shows through.' },
]

function Sliders({ list, zone, onChange }) {
  return list.filter((s) => !s.when || s.when(zone)).map(({ key, label, hint, min = 0, max, step = 0.01, format }) => (
    <label key={key} className="slider-row">
      <span className="slider-label" title={hint}>{label}</span>
      <input type="range" aria-label={label} min={min} max={max} step={step} value={zone[key] ?? 0} onChange={(e) => onChange({ [key]: Number(e.target.value) })} />
      <EditableValue value={zone[key] ?? 0} min={min} max={max} onChange={(v) => onChange({ [key]: v })} format={format} label={label} />
    </label>
  ))
}

function PresetOptions() {
  return [['clothes', 'Clothes'], ['body', 'Hair and body']].map(([kind, label]) => (
    <optgroup key={kind} label={label}>
      {Object.entries(GAME_PRESETS).filter(([, p]) => p.kind === kind).map(([id, p]) => <option key={id} value={id} title={p.hint}>{p.label}</option>)}
    </optgroup>
  ))
}

// Mesh > Mesh Physics > Game cloth. `meshes`: the selected parts; `siblings`: every part of the same character or prop.
export default function GameClothEditor({ meshes, siblings, clothOn = false }) {
  const overrides = useStore((s) => s.meshOverrides)
  const key = meshes.map((m) => m.uuid).join('|')
  const [preset, setPreset] = useState('tshirt')
  useEffect(() => {
    // offer what suits the part's name
    const guess = planGameCloth(meshes, { visible: () => true })[0]
    if (guess) setPreset(guess.preset === 'under' ? 'tshirt' : guess.preset)
  }, [key])

  const all = siblings?.length ? siblings : meshes
  // a part worn with more than one outfit can have settings of its own for the one that is on
  const tagged = all.map((mesh) => ({ uuid: mesh.uuid, ...readOutfitTag(mesh) }))
  const outfitCount = listOutfits(tagged, overrides).length
  const worn = outfitCount > 1 ? wornOutfit(tagged, overrides) : null
  const isShared = (parts) => worn != null && parts.some((mesh) => {
    const names = tagged.find((t) => t.uuid === mesh.uuid)?.outfits
    return !names || (names.length > 1 && names.includes(worn))
  })
  const zoneOf = (mesh) => (overrides[mesh.uuid]?.softZones || []).find(isGameZone)
  const garments = new Map()
  for (const mesh of meshes) {
    const zone = zoneOf(mesh)
    if (zone && !garments.has(zone.group)) garments.set(zone.group, { zone, parts: all.filter((m) => zoneOf(m)?.group === zone.group) })
  }
  const bare = meshes.filter((mesh) => !zoneOf(mesh))

  return (
    <FxEditor>
      <FxIntro eyebrow="GAME CLOTH" title="Clothes and hair that move like in a game" note="Runs during playback · paused or scrubbed frames show the clean pose">
        A few swinging points carry the whole garment and keep it off the body, so it stays quick on detailed models.
      </FxIntro>
      {clothOn && <FxAlert>The full cloth simulation is on for a selected part. Turn it off to use Game cloth here.</FxAlert>}

      {garments.size > 0 && (
        <FxSection title="On these parts" count={garments.size} label="Game cloth on these parts">
          {[...garments].map(([group, { zone: saved, parts }]) => {
            const shared = isShared(parts)
            const zone = zoneInOutfit(saved, shared ? worn : null)
            const change = (patch, discrete = false) => updateGarment(all, group, patch, discrete, shared ? worn : null)
            return (
              <FxItem key={group} title={GAME_PRESETS[zone.preset]?.label || zone.name} pills={[`${parts.length} part${parts.length === 1 ? '' : 's'}`]} disabled={zone.enabled === false} defaultOpen={garments.size === 1}>
                <FxItemActions left={<FxCheck checked={zone.enabled !== false} onChange={(on) => change({ enabled: on }, true)}>On</FxCheck>}>
                  <button className="btn secondary" onClick={() => parts.forEach((m) => resetSoftCloth(m))} title="Start again from the current pose">Reset</button>
                  <button className="btn secondary danger" onClick={() => removeGarment(all, group)} aria-label="Remove game cloth" title="Remove it from every part of this garment">×</button>
                </FxItemActions>
                <div className="fx-fields">
                  {shared && (
                    <FxCheck checked={!!saved.outfits?.[worn]} onChange={(on) => setOutfitSettings(all, group, worn, on)} title="On: the settings below only count while this outfit is worn. Off: they are the same in every outfit.">
                      Own settings in {worn}
                    </FxCheck>
                  )}
                  <FxField label="Preset" title={GAME_PRESETS[zone.preset]?.hint}>
                    <select value={zone.preset} onChange={(e) => change({ ...gameZoneValues(e.target.value), preset: e.target.value, name: GAME_PRESETS[e.target.value].label }, true)}>
                      <PresetOptions />
                    </select>
                  </FxField>
                  <Sliders list={FEEL} zone={zone} onChange={change} />
                  <Sliders list={FIT} zone={zone} onChange={change} />
                  {parts.length > 1 && <FxHelp>Moves as one with: {parts.map((m) => partDisplayName(overrides[m.uuid], m.name)).join(', ')}.</FxHelp>}
                </div>
              </FxItem>
            )
          })}
        </FxSection>
      )}

      {bare.length > 0 && (
        <FxSection title={bare.length > 1 ? `Add to ${bare.length} parts as one garment` : 'Add to this part'} label="Add game cloth">
          <FxField label="What is it?" title={GAME_PRESETS[preset].hint}>
            <select value={preset} onChange={(e) => setPreset(e.target.value)} disabled={clothOn}>
              <PresetOptions />
            </select>
          </FxField>
          <FxHelp>{GAME_PRESETS[preset].hint}.</FxHelp>
          <FxFooter>
            <FxButtons wide>
              <button className="btn" disabled={clothOn} onClick={() => addGameCloth(bare, preset)}>Add game cloth</button>
            </FxButtons>
          </FxFooter>
        </FxSection>
      )}
    </FxEditor>
  )
}
