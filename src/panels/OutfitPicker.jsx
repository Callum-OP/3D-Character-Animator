import { FxField } from './FxCards.jsx'
import { useStore } from '../store.js'
import { listOutfits, wearOutfit } from '../three/outfits.js'

const NONE = ''
const MIXED = '\u0000mixed'

// "Outfit" dropdown for a model that came with outfits (see three/outfits.js). Nothing for any other model.
// `overrides` and `onPick(name | null)` are for a model that may not be the active character.
export default function OutfitPicker({ parts, overrides, onPick = (name) => wearOutfit(parts, name) }) {
  const meshOverrides = useStore((s) => s.meshOverrides)
  const outfits = listOutfits(parts, overrides || meshOverrides)
  if (!outfits.length) return null
  const worn = outfits.filter((o) => o.worn)
  const value = worn.length > 1 ? MIXED : worn.length ? 'o:' + worn[0].name : NONE
  return (
    <FxField label="Outfit" title="Put on one of the outfits this model came with; the others are hidden">
      <select value={value} onChange={(e) => onPick(e.target.value === NONE ? null : e.target.value.slice(2))}>
        {value === MIXED && (
          <option value={MIXED} disabled>
            Several at once
          </option>
        )}
        {outfits.map((o) => (
          <option key={o.name} value={'o:' + o.name}>
            {o.name}
          </option>
        ))}
        <option value={NONE}>None</option>
      </select>
    </FxField>
  )
}
